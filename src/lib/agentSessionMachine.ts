/**
 * Persistent Agent Session State Machine for NEXORA SKY.
 *
 * Pure, decoupled, DOM-free module governing the continuous lifecycle:
 *   IDLE -> LISTENING -> UNDERSTANDING -> PLANNING -> EXECUTING -> VERIFYING -> COMPLETED -> LISTENING
 *
 * Failure recovery path:
 *   EXECUTING -> RECOVERING -> VERIFYING -> COMPLETED | ERROR -> LISTENING
 *
 * Prevents repeated-command bugs via:
 * - Single persistent session ID across unlimited consecutive commands
 * - FIFO task queue (new commands never abort an active session by accident)
 * - Idempotency key & action ID deduplication within a configurable window
 * - Explicit action acknowledgement & timeout tracking
 * - Pause / Resume & explicit Emergency Stop cancellation
 * - Bounded diagnostic ring buffer for transparent troubleshooting
 */

export type AgentExecutionState =
  | 'idle'
  | 'starting'
  | 'wake_detected'
  | 'listening'
  | 'understanding'
  | 'planning'
  | 'executing'
  | 'verifying'
  | 'recovering'
  | 'speaking'
  | 'completed'
  | 'paused'
  | 'awaiting_confirmation'
  | 'error';

export interface AgentTaskItem {
  taskId: string;
  actionId: string;
  command: string;
  normalizedKey: string;
  enqueuedAt: number;
  startedAt: number | null;
  ackedAt: number | null;
  completedAt: number | null;
  attempts: number;
  maxAttempts: number;
  status: 'queued' | 'running' | 'verifying' | 'recovering' | 'completed' | 'failed' | 'canceled';
  lastError: string | null;
  verificationDetail: string | null;
}

export interface AgentDiagnosticEvent {
  at: number;
  kind:
    | 'state'
    | 'enqueue'
    | 'deduped'
    | 'ack'
    | 'verify'
    | 'recover'
    | 'complete'
    | 'fail'
    | 'cancel'
    | 'timeout'
    | 'reconnect';
  detail: string;
  taskId?: string;
}

export interface AgentSessionDiagnostics {
  sessionId: string | null;
  state: AgentExecutionState;
  activeTaskId: string | null;
  queueLength: number;
  completedCount: number;
  failedCount: number;
  recoveredCount: number;
  droppedDuplicates: number;
  ackCount: number;
  timeoutCount: number;
  reconnectCount: number;
  lastError: string | null;
  recentEvents: AgentDiagnosticEvent[];
}

export interface PlatformCapabilityRow {
  platform: string;
  backgroundWake: 'supported' | 'limited' | 'unsupported';
  floatingOverlay: 'supported' | 'limited' | 'unsupported';
  realCursorControl: 'supported' | 'limited' | 'unsupported';
  browserDomControl: 'supported' | 'limited' | 'unsupported';
  notes: string;
}

export interface AgentSessionMachineOptions {
  dedupeWindowMs?: number;
  maxRetries?: number;
  maxDiagnostics?: number;
  now?: () => number;
  onStateChange?: (state: AgentExecutionState, prev: AgentExecutionState) => void;
}

const VALID_TRANSITIONS: Record<AgentExecutionState, ReadonlySet<AgentExecutionState>> = {
  idle: new Set(['starting', 'wake_detected', 'listening', 'understanding', 'paused', 'error']),
  starting: new Set(['listening', 'wake_detected', 'paused', 'idle', 'error']),
  wake_detected: new Set(['listening', 'understanding', 'planning', 'speaking', 'paused', 'idle', 'error']),
  listening: new Set(['wake_detected', 'understanding', 'planning', 'executing', 'speaking', 'paused', 'idle', 'error', 'awaiting_confirmation']),
  understanding: new Set(['planning', 'executing', 'speaking', 'listening', 'awaiting_confirmation', 'paused', 'idle', 'error']),
  planning: new Set(['executing', 'speaking', 'listening', 'awaiting_confirmation', 'paused', 'idle', 'error']),
  executing: new Set(['verifying', 'recovering', 'speaking', 'awaiting_confirmation', 'completed', 'paused', 'idle', 'error']),
  verifying: new Set(['completed', 'recovering', 'speaking', 'listening', 'paused', 'idle', 'error']),
  recovering: new Set(['executing', 'verifying', 'error', 'listening', 'paused', 'idle']),
  speaking: new Set(['listening', 'wake_detected', 'verifying', 'completed', 'awaiting_confirmation', 'paused', 'idle', 'error', 'understanding']),
  completed: new Set(['listening', 'wake_detected', 'understanding', 'idle', 'paused', 'speaking']),
  awaiting_confirmation: new Set(['executing', 'listening', 'speaking', 'completed', 'paused', 'idle', 'error']),
  paused: new Set(['starting', 'listening', 'executing', 'idle', 'error']),
  error: new Set(['starting', 'listening', 'recovering', 'understanding', 'idle', 'paused']),
};

export function normalizeCommandKey(raw: string): string {
  return (raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

let seq = 1;
function makeId(prefix: string): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq.toString(36)}`;
}

export class AgentSessionMachine {
  private readonly dedupeWindowMs: number;
  private readonly maxRetries: number;
  private readonly maxDiagnostics: number;
  private readonly now: () => number;
  private readonly onStateChange?: (state: AgentExecutionState, prev: AgentExecutionState) => void;

  private sessionId: string | null = null;
  private sessionActive = false;
  private state: AgentExecutionState = 'idle';
  private queue: AgentTaskItem[] = [];
  private activeTask: AgentTaskItem | null = null;
  private recentCommands = new Map<string, number>();
  private seenActionIds = new Set<string>();
  private events: AgentDiagnosticEvent[] = [];

  private completedCount = 0;
  private failedCount = 0;
  private recoveredCount = 0;
  private droppedDuplicates = 0;
  private ackCount = 0;
  private timeoutCount = 0;
  private reconnectCount = 0;
  private lastError: string | null = null;

  constructor(options?: AgentSessionMachineOptions) {
    this.dedupeWindowMs = options?.dedupeWindowMs ?? 2200;
    this.maxRetries = options?.maxRetries ?? 1;
    this.maxDiagnostics = options?.maxDiagnostics ?? 24;
    this.now = options?.now ?? (() => Date.now());
    this.onStateChange = options?.onStateChange;
  }

  public startSession(existingSessionId?: string): string {
    if (this.sessionActive && this.sessionId) {
      if (this.state === 'idle' || this.state === 'paused' || this.state === 'completed') {
        this.transition('listening', 'Session active and listening');
      }
      return this.sessionId;
    }
    this.sessionId = existingSessionId || makeId('ag_sess');
    this.sessionActive = true;
    this.lastError = null;
    this.transition('listening', `Started session ${this.sessionId}`);
    return this.sessionId;
  }

  public stopSession(reason = 'Stopped by user'): void {
    this.sessionActive = false;
    this.cancelAll(reason);
    this.sessionId = null;
    this.transition('idle', reason, true);
  }

  public isSessionActive(): boolean {
    return this.sessionActive;
  }

  public getState(): AgentExecutionState {
    return this.state;
  }

  public getActiveTask(): AgentTaskItem | null {
    return this.activeTask ? { ...this.activeTask } : null;
  }

  public getQueueLength(): number {
    return this.queue.length;
  }

  public transition(next: AgentExecutionState, detail?: string, force = false): boolean {
    const prev = this.state;
    if (prev === next) return true;
    if (!force && !VALID_TRANSITIONS[prev].has(next)) {
      return false;
    }
    this.state = next;
    this.pushEvent('state', detail || `${prev} -> ${next}`, this.activeTask?.taskId);
    this.onStateChange?.(next, prev);
    return true;
  }

  public enqueueCommand(
    command: string,
    opts?: { bypassDedupe?: boolean; actionId?: string; maxAttempts?: number },
  ): { accepted: boolean; reason?: 'empty' | 'duplicate' | 'paused'; task?: AgentTaskItem } {
    const cleaned = (command || '').trim();
    if (!cleaned) {
      return { accepted: false, reason: 'empty' };
    }
    if (this.state === 'paused') {
      return { accepted: false, reason: 'paused' };
    }

    const nowMs = this.now();
    this.pruneRecentCommands(nowMs);

    const normalizedKey = normalizeCommandKey(cleaned);
    const actionId = opts?.actionId || makeId('act');

    if (this.seenActionIds.has(actionId)) {
      this.droppedDuplicates += 1;
      this.pushEvent('deduped', `Duplicate actionId ignored: ${actionId}`);
      return { accepted: false, reason: 'duplicate' };
    }

    if (!opts?.bypassDedupe) {
      const prevAt = this.recentCommands.get(normalizedKey);
      if (typeof prevAt === 'number' && nowMs - prevAt < this.dedupeWindowMs) {
        this.droppedDuplicates += 1;
        this.pushEvent('deduped', `Duplicate command suppressed: "${cleaned.slice(0, 48)}"`);
        return { accepted: false, reason: 'duplicate' };
      }
    }

    this.recentCommands.set(normalizedKey, nowMs);
    this.seenActionIds.add(actionId);
    if (this.seenActionIds.size > 200) {
      const first = this.seenActionIds.values().next().value;
      if (first) this.seenActionIds.delete(first);
    }

    const task: AgentTaskItem = {
      taskId: makeId('task'),
      actionId,
      command: cleaned,
      normalizedKey,
      enqueuedAt: nowMs,
      startedAt: null,
      ackedAt: null,
      completedAt: null,
      attempts: 0,
      maxAttempts: opts?.maxAttempts ?? (this.maxRetries + 1),
      status: 'queued',
      lastError: null,
      verificationDetail: null,
    };

    this.queue.push(task);
    this.pushEvent('enqueue', `Queued: "${cleaned.slice(0, 56)}"`, task.taskId);
    return { accepted: true, task: { ...task } };
  }

  public startNextTask(): AgentTaskItem | null {
    if (this.activeTask || this.state === 'paused') return null;
    const next = this.queue.shift();
    if (!next) return null;
    next.status = 'running';
    next.startedAt = this.now();
    next.attempts += 1;
    this.activeTask = next;
    this.lastError = null;
    this.transition('understanding', `Understanding: "${next.command.slice(0, 48)}"`, true);
    return { ...next };
  }

  public markStarting(detail = 'Starting NEXORA SKY'): void {
    this.transition('starting', detail, true);
  }

  public markWakeDetected(phrase = 'Hey NEXORA'): void {
    this.transition('wake_detected', `Wake phrase detected: ${phrase}`);
  }

  public markPlanning(detail?: string): void {
    this.transition('planning', detail || 'Planning execution steps');
  }

  public markExecuting(detail?: string): void {
    if (this.activeTask) this.activeTask.status = 'running';
    this.transition('executing', detail || 'Executing action');
  }

  public acknowledgeAction(actionId: string, detail?: string): boolean {
    if (!this.activeTask || this.activeTask.actionId !== actionId) return false;
    this.activeTask.ackedAt = this.now();
    this.ackCount += 1;
    this.pushEvent('ack', detail || `ACK received for ${actionId}`, this.activeTask.taskId);
    return true;
  }

  public beginVerifying(detail?: string): void {
    if (this.activeTask) this.activeTask.status = 'verifying';
    this.transition('verifying', detail || 'Verifying action outcome');
    this.pushEvent('verify', detail || 'Checking fresh state', this.activeTask?.taskId);
  }

  public attemptRecovery(errorMessage: string): { shouldRetry: boolean; attempt: number } {
    this.lastError = errorMessage;
    if (!this.activeTask) {
      this.transition('error', errorMessage);
      return { shouldRetry: false, attempt: 0 };
    }
    if (this.activeTask.attempts < this.activeTask.maxAttempts) {
      this.activeTask.attempts += 1;
      this.activeTask.status = 'recovering';
      this.activeTask.lastError = errorMessage;
      this.recoveredCount += 1;
      this.transition('recovering', `Recovering (attempt ${this.activeTask.attempts}): ${errorMessage}`);
      this.pushEvent('recover', `Retry #${this.activeTask.attempts}: ${errorMessage}`, this.activeTask.taskId);
      return { shouldRetry: true, attempt: this.activeTask.attempts };
    }
    return { shouldRetry: false, attempt: this.activeTask.attempts };
  }

  public markTimedOut(detail = 'Action timed out waiting for confirmation'): boolean {
    this.timeoutCount += 1;
    this.pushEvent('timeout', detail, this.activeTask?.taskId);
    const recovery = this.attemptRecovery(detail);
    return recovery.shouldRetry;
  }

  public completeActiveTask(verificationDetail?: string): AgentTaskItem | null {
    const done = this.activeTask;
    if (!done) return null;
    done.status = 'completed';
    done.completedAt = this.now();
    done.verificationDetail = verificationDetail || 'Verified';
    this.completedCount += 1;
    this.activeTask = null;
    this.pushEvent('complete', verificationDetail || `Completed: "${done.command.slice(0, 48)}"`, done.taskId);
    this.transition('completed', verificationDetail || 'Completed', true);
    if (this.sessionActive && this.queue.length === 0) {
      this.transition('listening', 'Returned to listening automatically');
    }
    return { ...done };
  }

  public failActiveTask(errorMessage: string): AgentTaskItem | null {
    const failed = this.activeTask;
    this.lastError = errorMessage;
    if (!failed) return null;
    failed.status = 'failed';
    failed.completedAt = this.now();
    failed.lastError = errorMessage;
    this.failedCount += 1;
    this.activeTask = null;
    this.pushEvent('fail', errorMessage, failed.taskId);
    this.transition('error', errorMessage, true);
    if (this.sessionActive && this.queue.length === 0) {
      this.transition('listening', 'Session stayed active — listening for next command');
    }
    return { ...failed };
  }

  public pause(reason = 'Paused by user'): void {
    this.transition('paused', reason, true);
  }

  public resume(reason = 'Resumed'): void {
    if (!this.sessionActive) {
      this.startSession();
      return;
    }
    this.transition('listening', reason, true);
  }

  public cancelAll(reason = 'Canceled'): number {
    const count = this.queue.length + (this.activeTask ? 1 : 0);
    if (this.activeTask) {
      this.activeTask.status = 'canceled';
      this.activeTask = null;
    }
    this.queue = [];
    if (count > 0) {
      this.pushEvent('cancel', `${reason} (${count} task${count === 1 ? '' : 's'})`);
    }
    if (this.sessionActive) {
      this.transition('listening', 'Ready after cancel', true);
    }
    return count;
  }

  public recordReconnect(detail = 'Socket reconnected'): void {
    this.reconnectCount += 1;
    this.pushEvent('reconnect', detail);
  }

  public getDiagnostics(): AgentSessionDiagnostics {
    return {
      sessionId: this.sessionId,
      state: this.state,
      activeTaskId: this.activeTask?.taskId ?? null,
      queueLength: this.queue.length,
      completedCount: this.completedCount,
      failedCount: this.failedCount,
      recoveredCount: this.recoveredCount,
      droppedDuplicates: this.droppedDuplicates,
      ackCount: this.ackCount,
      timeoutCount: this.timeoutCount,
      reconnectCount: this.reconnectCount,
      lastError: this.lastError,
      recentEvents: [...this.events],
    };
  }

  private pruneRecentCommands(nowMs: number): void {
    for (const [key, at] of this.recentCommands.entries()) {
      if (nowMs - at >= this.dedupeWindowMs) {
        this.recentCommands.delete(key);
      }
    }
  }

  private pushEvent(kind: AgentDiagnosticEvent['kind'], detail: string, taskId?: string): void {
    this.events.unshift({ at: this.now(), kind, detail, taskId });
    if (this.events.length > this.maxDiagnostics) {
      this.events.length = this.maxDiagnostics;
    }
  }
}

/**
 * Honest platform capability matrix — never claims unsupported background wake-word,
 * overlays, or system-wide cursor control on restricted operating systems.
 */
export function getPlatformCapabilities(): PlatformCapabilityRow[] {
  return [
    {
      platform: 'Windows (Companion)',
      backgroundWake: 'supported',
      floatingOverlay: 'supported',
      realCursorControl: 'supported',
      browserDomControl: 'supported',
      notes: 'Runs independently of the browser tab with UI Automation, real mouse/keyboard, tray icon, and top-most SKY Dynamic Island.',
    },
    {
      platform: 'macOS (Companion)',
      backgroundWake: 'limited',
      floatingOverlay: 'supported',
      realCursorControl: 'supported',
      browserDomControl: 'supported',
      notes: 'Requires Screen Recording and Accessibility permissions; floating NSPanel SKY panel and CGEvent cursor control.',
    },
    {
      platform: 'Chrome Extension (MV3)',
      backgroundWake: 'unsupported',
      floatingOverlay: 'limited',
      realCursorControl: 'limited',
      browserDomControl: 'supported',
      notes: 'Controls open http/https tabs, DOM click/fill, search, and read_page. Pair with desktop companion for OS cursor.',
    },
    {
      platform: 'Android (Companion)',
      backgroundWake: 'limited',
      floatingOverlay: 'supported',
      realCursorControl: 'limited',
      browserDomControl: 'limited',
      notes: 'Foreground service with persistent notification, overlay SKY Dynamic Island, app intents, and Accessibility actions where permitted.',
    },
    {
      platform: 'iPhone / iOS',
      backgroundWake: 'unsupported',
      floatingOverlay: 'limited',
      realCursorControl: 'unsupported',
      browserDomControl: 'unsupported',
      notes: 'Supports App Intents, Shortcuts, URL schemes, and Live Activities / Dynamic Island. No permanent overlay or extensions.',
    },
    {
      platform: 'Web Browser Only',
      backgroundWake: 'unsupported',
      floatingOverlay: 'limited',
      realCursorControl: 'unsupported',
      browserDomControl: 'limited',
      notes: 'Voice & central AI work while tab stays open. Browser popups may require tapping Open; closed tabs cannot listen.',
    },
  ];
}
