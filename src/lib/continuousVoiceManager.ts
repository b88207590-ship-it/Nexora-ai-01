/**
 * Persistent Continuous Voice Recognition Manager for NEXORA SKY.
 *
 * Guarantees the continuous loop:
 *   LISTEN -> UNDERSTAND -> EXECUTE -> VERIFY -> LISTEN AGAIN
 *
 * Key invariants:
 * - Single active SpeechRecognition instance lock (never spawns duplicates).
 * - Uses continuous = true and interimResults = true.
 * - Tracks lastProcessedResultIndex + short duplicate suppression window so
 *   repeated browser re-emissions never double-fire while distinct commands
 *   always fire immediately.
 * - Auto-restarts on unexpected onend and recoverable onerror (no-speech,
 *   aborted, network, audio-capture) with capped exponential backoff.
 * - Never silently loops when permission is denied (not-allowed /
 *   service-not-allowed immediately halts retries and reports fatal error).
 * - stop() (SKY OFF) immediately overrides everything: cancels timers, aborts
 *   recognition, clears state, and guarantees zero future callbacks.
 */

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart?: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export interface TimerAdapter {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export interface ContinuousVoiceManagerOptions {
  createRecognition: () => SpeechRecognitionLike | null;
  getLanguage: () => string;
  onFinalCommand: (transcript: string) => void;
  onInterim?: (transcript: string) => void;
  onListeningChange?: (active: boolean) => void;
  onRecoverableError?: (error: string, nextRetryMs: number) => void;
  onFatalError?: (error: string, message: string) => void;
  dedupeWindowMs?: number;
  restartDelayMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
  timers?: TimerAdapter;
}

const FATAL_ERRORS = new Set(['not-allowed', 'service-not-allowed']);

export class ContinuousVoiceManager {
  private readonly opts: Required<
    Pick<
      ContinuousVoiceManagerOptions,
      'dedupeWindowMs' | 'restartDelayMs' | 'baseBackoffMs' | 'maxBackoffMs' | 'now' | 'timers'
    >
  > &
    ContinuousVoiceManagerOptions;

  private enabled = false;
  private pausedForTts = false;
  private fatalError = false;
  private starting = false;
  private listening = false;
  private instanceSeq = 0;
  private activeInstanceId = 0;
  private recognition: SpeechRecognitionLike | null = null;
  private restartTimer: unknown = null;
  private retryAttempt = 0;
  private lastProcessedIndex = -1;
  private lastFinalNormalized = '';
  private lastFinalAt = 0;
  private lastErrorCode: string | null = null;

  constructor(options: ContinuousVoiceManagerOptions) {
    this.opts = {
      ...options,
      dedupeWindowMs: options.dedupeWindowMs ?? 2500,
      restartDelayMs: options.restartDelayMs ?? 180,
      baseBackoffMs: options.baseBackoffMs ?? 250,
      maxBackoffMs: options.maxBackoffMs ?? 4000,
      now: options.now ?? (() => Date.now()),
      timers: options.timers ?? {
        setTimeout: (fn, ms) => window.setTimeout(fn, ms),
        clearTimeout: (handle) => window.clearTimeout(handle as number),
      },
    };
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public isListening(): boolean {
    return this.listening;
  }

  public isPausedForTts(): boolean {
    return this.pausedForTts;
  }

  public getActiveInstanceId(): number {
    return this.activeInstanceId;
  }

  public getRetryAttempt(): number {
    return this.retryAttempt;
  }

  /**
   * Enable continuous voice listening (SKY ON). Safe to call idempotently.
   */
  public start(): boolean {
    this.enabled = true;
    this.pausedForTts = false;
    this.fatalError = false;
    this.lastErrorCode = null;
    this.retryAttempt = 0;
    return this.ensureAlive();
  }

  /**
   * Immediately halt everything (SKY OFF override).
   * Cancels all pending restart/backoff timers, aborts recognition, and
   * guarantees no stale callbacks fire.
   */
  public stop(): void {
    this.enabled = false;
    this.pausedForTts = false;
    this.fatalError = false;
    this.retryAttempt = 0;
    this.lastErrorCode = null;
    this.lastProcessedIndex = -1;
    this.lastFinalNormalized = '';
    this.lastFinalAt = 0;
    this.clearRestartTimer();
    this.teardownRecognition(true);
    this.setListening(false);
    this.opts.onInterim?.('');
  }

  /**
   * Temporarily pause microphone recognition while SKY speaks via TTS
   * to prevent acoustic self-triggering. Does NOT turn SKY OFF.
   */
  public pauseForTts(): void {
    if (!this.enabled) return;
    this.pausedForTts = true;
    this.clearRestartTimer();
    this.teardownRecognition(true);
    this.setListening(false);
    this.opts.onInterim?.('');
  }

  /**
   * Resume continuous listening immediately after TTS playback ends or fails.
   */
  public resumeAfterTts(): void {
    this.pausedForTts = false;
    if (!this.enabled || this.fatalError) return;
    this.clearRestartTimer();
    this.ensureAlive();
  }

  /**
   * Recover recognition if it ended unexpectedly (e.g. after switching tabs,
   * opening YouTube/Instagram, losing window focus, or completing a command).
   */
  public ensureAlive(): boolean {
    if (!this.enabled || this.pausedForTts || this.fatalError) {
      return false;
    }
    if (this.recognition || this.starting) {
      return true;
    }
    this.clearRestartTimer();
    return this.startSession();
  }

  /**
   * Explicitly mark a command cycle finished and verify listener health.
   */
  public markCycleComplete(): void {
    if (!this.enabled || this.fatalError) return;
    if (this.pausedForTts) {
      this.pausedForTts = false;
    }
    if (!this.recognition && !this.starting && this.restartTimer === null) {
      this.scheduleRestart(this.opts.restartDelayMs);
    }
  }

  /**
   * Update recognition language cleanly on next restart (or immediately if desired).
   */
  public updateLanguage(): void {
    if (!this.enabled || this.pausedForTts || this.fatalError) return;
    if (this.recognition) {
      try {
        this.recognition.lang = this.opts.getLanguage();
      } catch {
        // Ignore if active engine forbids live mutation; next restart picks it up.
      }
    }
  }

  private startSession(): boolean {
    if (!this.enabled || this.pausedForTts || this.fatalError) return false;
    if (this.recognition || this.starting) return true;

    const rec = this.opts.createRecognition();
    if (!rec) {
      this.fatalError = true;
      this.enabled = false;
      this.setListening(false);
      this.opts.onFatalError?.(
        'unsupported',
        'Voice recognition is unavailable in this browser. Use Chrome, Edge, or Safari.',
      );
      return false;
    }

    this.starting = true;
    this.instanceSeq += 1;
    const myId = this.instanceSeq;
    this.activeInstanceId = myId;
    this.lastProcessedIndex = -1;
    this.lastErrorCode = null;

    rec.lang = this.opts.getLanguage();
    rec.continuous = true;
    rec.interimResults = true;

    rec.onstart = () => {
      if (!this.isCurrentSession(myId)) return;
      this.setListening(true);
    };

    rec.onresult = (event) => {
      if (!this.isCurrentSession(myId)) return;
      // Receiving speech confirms healthy mic stream; reset retry backoff.
      this.retryAttempt = 0;
      this.lastErrorCode = null;

      let interim = '';
      const startIdx = Math.max(0, event.resultIndex || 0);
      const len = event.results?.length ?? 0;

      for (let i = startIdx; i < len; i += 1) {
        const res = event.results[i];
        const txt = res?.[0]?.transcript || '';
        if (!txt) continue;

        if (res.isFinal) {
          if (i <= this.lastProcessedIndex) continue;
          this.lastProcessedIndex = i;
          const cleaned = txt.trim();
          if (cleaned && !this.isDuplicateFinal(cleaned)) {
            this.recordFinal(cleaned);
            this.opts.onInterim?.('');
            this.opts.onFinalCommand(cleaned);
          }
        } else {
          interim += ` ${txt}`;
        }
      }

      if (interim.trim()) {
        this.opts.onInterim?.(interim.trim());
      }
    };

    rec.onerror = (event) => {
      if (!this.isCurrentSession(myId)) return;
      const err = (event?.error || 'unknown').toLowerCase();
      this.lastErrorCode = err;

      if (FATAL_ERRORS.has(err)) {
        this.enabled = false;
        this.fatalError = true;
        this.clearRestartTimer();
        this.teardownRecognition(true);
        this.setListening(false);
        this.opts.onInterim?.('');
        this.opts.onFatalError?.(
          err,
          'Microphone permission denied. Allow microphone access and tap SKY ON again.',
        );
        return;
      }

      // Recoverable errors (no-speech, aborted, network, audio-capture, etc.)
      const delayMs = this.computeRetryDelayMs(err);
      this.opts.onRecoverableError?.(err, delayMs);
    };

    rec.onend = () => {
      // Ignore stale callbacks from stopped or replaced sessions.
      if (myId !== this.activeInstanceId) return;
      this.recognition = null;
      this.starting = false;
      this.setListening(false);
      this.opts.onInterim?.('');

      if (!this.enabled || this.pausedForTts || this.fatalError) {
        return;
      }

      const delayMs =
        this.lastErrorCode && this.lastErrorCode !== 'no-speech'
          ? this.computeRetryDelayMs(this.lastErrorCode)
          : this.opts.restartDelayMs;
      this.lastErrorCode = null;
      this.scheduleRestart(delayMs);
    };

    this.recognition = rec;

    try {
      rec.start();
      this.starting = false;
      this.setListening(true);
      return true;
    } catch {
      this.starting = false;
      if (this.recognition === rec) {
        this.detachHandlers(rec);
        this.recognition = null;
      }
      this.setListening(false);
      const delayMs = this.computeRetryDelayMs('start-failed');
      this.scheduleRestart(delayMs);
      return false;
    }
  }

  private isCurrentSession(instanceId: number): boolean {
    return (
      instanceId === this.activeInstanceId &&
      this.enabled &&
      !this.pausedForTts &&
      !this.fatalError
    );
  }

  private isDuplicateFinal(text: string): boolean {
    const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!normalized) return true;
    const elapsed = this.opts.now() - this.lastFinalAt;
    return normalized === this.lastFinalNormalized && elapsed >= 0 && elapsed < this.opts.dedupeWindowMs;
  }

  private recordFinal(text: string): void {
    this.lastFinalNormalized = text.toLowerCase().replace(/\s+/g, ' ').trim();
    this.lastFinalAt = this.opts.now();
  }

  private computeRetryDelayMs(errorCode: string): number {
    if (errorCode === 'no-speech') {
      return this.opts.restartDelayMs;
    }
    const exp = Math.min(this.retryAttempt, 5);
    this.retryAttempt += 1;
    return Math.min(this.opts.maxBackoffMs, this.opts.baseBackoffMs * Math.pow(2, exp));
  }

  private scheduleRestart(delayMs: number): void {
    if (!this.enabled || this.pausedForTts || this.fatalError) return;
    if (this.restartTimer !== null) return;
    this.restartTimer = this.opts.timers.setTimeout(() => {
      this.restartTimer = null;
      if (!this.enabled || this.pausedForTts || this.fatalError) return;
      if (this.recognition || this.starting) return;
      this.startSession();
    }, delayMs);
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== null) {
      this.opts.timers.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private teardownRecognition(abortActive: boolean): void {
    const rec = this.recognition;
    this.recognition = null;
    this.starting = false;
    this.activeInstanceId += 1; // Invalidate any late async callbacks immediately.
    if (!rec) return;
    this.detachHandlers(rec);
    if (abortActive) {
      try {
        rec.abort();
      } catch {
        try {
          rec.stop();
        } catch {
          // Ignore
        }
      }
    }
  }

  private detachHandlers(rec: SpeechRecognitionLike): void {
    rec.onstart = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
  }

  private setListening(next: boolean): void {
    if (this.listening === next) return;
    this.listening = next;
    this.opts.onListeningChange?.(next);
  }
}

export function getBrowserSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}
