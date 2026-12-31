import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { WebSocket } from 'ws';
import {
  isSupabaseMemoryConfigured,
  resolveSupabaseBaseUrl,
} from '../memory/supabaseMemoryStore.ts';
import { resolveConnectorForActionType } from './actionRouter.ts';
import {
  checkActionPermission,
  defaultSkySettings,
  generatePairingToken,
  hashDeviceToken,
  sanitizeSkySettingsPatch,
  verifyDeviceToken,
} from './skySecurity.ts';
import type {
  SkyActionLogEntry,
  SkyActionStep,
  SkyConnectorStatuses,
  SkyConnectorTarget,
  SkyCursorEventKind,
  SkyDevicePlatform,
  SkyDeviceRecord,
  SkyDeviceView,
  SkyDiagnosticsSnapshot,
  SkyExecutionPhase,
  SkyPendingApproval,
  SkyScreenSource,
  SkySessionState,
  SkySettings,
  SkyStateSnapshot,
  SkyTaskRecord,
} from './skyTypes.ts';

interface PersistedSkyOwnerState {
  settings: SkySettings;
  devices: SkyDeviceRecord[];
  tasks: SkyTaskRecord[];
  logs: SkyActionLogEntry[];
}

interface PersistedSkyFile {
  owners: Record<string, PersistedSkyOwnerState>;
}

const MAX_TASKS_PER_OWNER = 40;
const MAX_LOGS_PER_OWNER = 120;
const MAX_FRAME_BYTES = 2_500_000;

const VALID_PLATFORMS: ReadonlySet<SkyDevicePlatform> = new Set([
  'windows',
  'macos',
  'linux',
  'chrome_extension',
  'android',
]);

const VALID_CURSOR_EVENTS: ReadonlySet<SkyCursorEventKind> = new Set([
  'move',
  'click',
  'double_click',
  'right_click',
  'drag',
  'scroll',
  'type',
  'highlight',
]);

function resolveSafeStorePath(baseDir: string, fileName: string): string {
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, fileName);
  if (!target.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid NEXORA SKY store path.');
  }
  return target;
}

function getSupabaseServerKey(): string {
  return (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    ''
  ).trim();
}

function toDeviceView(d: SkyDeviceRecord): SkyDeviceView {
  return {
    id: d.id,
    deviceName: d.deviceName,
    platform: d.platform,
    osVersion: d.osVersion,
    appVersion: d.appVersion,
    status: d.status,
    lastSeenAt: d.lastSeenAt,
    createdAt: d.createdAt,
  };
}

function createInitialSession(): SkySessionState {
  return {
    id: null,
    status: 'idle',
    executionPhase: 'idle',
    screenSource: 'none',
    companionConnected: false,
    chromeConnected: false,
    androidConnected: false,
    activeDeviceId: null,
    activeDeviceName: null,
    activeApp: null,
    activeUrl: null,
    activeTitle: null,
    startedAt: null,
    pausedAt: null,
    endedAt: null,
    currentTaskId: null,
    currentActionLabel: null,
    cursor: null,
    lastError: null,
  };
}

function isSocketOpen(entry?: { ws: WebSocket }): boolean {
  return Boolean(entry && entry.ws.readyState === 1);
}

function safeSend(ws: WebSocket, payload: Record<string, unknown>): boolean {
  if (ws.readyState !== 1) return false;
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export class NexoraSkyEngine {
  private readonly storePath: string;
  private owners: Map<string, PersistedSkyOwnerState> = new Map();
  private sessions: Map<string, SkySessionState> = new Map();
  private approvals: Map<string, SkyPendingApproval[]> = new Map();
  private companionSockets: Map<string, { ws: WebSocket; deviceId: string }> = new Map();
  private chromeSockets: Map<string, { ws: WebSocket; deviceId: string }> = new Map();
  private androidSockets: Map<string, { ws: WebSocket; deviceId: string }> = new Map();
  private browserSockets: Map<string, Set<WebSocket>> = new Map();
  private cursorSeq: Map<string, number> = new Map();
  private lastAiConfigured = false;
  private processedActionResults: Map<string, Set<string>> = new Map();
  private ackStats: Map<string, { ackCount: number; droppedDuplicates: number; lastAckAt: string | null }> = new Map();
  // Ephemeral latest frame kept strictly in memory ONLY during an active session (never persisted).
  private ephemeralFrames: Map<string, { dataUrl: string; mimeType: string; updatedAt: string }> = new Map();

  constructor(options?: { baseDir?: string; fileName?: string }) {
    const baseDir = options?.baseDir || path.resolve(process.cwd(), '.nexora-data');
    const fileName = options?.fileName || 'sky-state.json';
    this.storePath = resolveSafeStorePath(baseDir, fileName);
    this.loadFromDisk();
  }

  private getSocketMapForPlatform(
    platform: SkyDevicePlatform,
  ): Map<string, { ws: WebSocket; deviceId: string }> {
    if (platform === 'chrome_extension') return this.chromeSockets;
    if (platform === 'android') return this.androidSockets;
    return this.companionSockets;
  }

  private getSocketEntryForTarget(
    ownerKey: string,
    target: SkyConnectorTarget,
  ): { ws: WebSocket; deviceId: string } | undefined {
    if (target === 'chrome_extension') return this.chromeSockets.get(ownerKey);
    if (target === 'android_companion') return this.androidSockets.get(ownerKey);
    if (target === 'desktop_companion') return this.companionSockets.get(ownerKey);
    return undefined;
  }

  private nextCursorSeq(ownerKey: string): number {
    const next = (this.cursorSeq.get(ownerKey) || 0) + 1;
    this.cursorSeq.set(ownerKey, next);
    return next;
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.storePath)) return;
      const raw = fs.readFileSync(this.storePath, 'utf8');
      const parsed = JSON.parse(raw) as PersistedSkyFile;
      if (!parsed?.owners || typeof parsed.owners !== 'object') return;
      for (const [ownerKey, state] of Object.entries(parsed.owners)) {
        const devices = Array.isArray(state.devices)
          ? state.devices.map((d) => ({
              ...d,
              status: d.status === 'revoked' ? ('revoked' as const) : ('offline' as const),
            }))
          : [];
        this.owners.set(ownerKey, {
          settings: sanitizeSkySettingsPatch(defaultSkySettings(), state.settings),
          devices,
          tasks: Array.isArray(state.tasks) ? state.tasks.slice(0, MAX_TASKS_PER_OWNER) : [],
          logs: Array.isArray(state.logs) ? state.logs.slice(0, MAX_LOGS_PER_OWNER) : [],
        });
      }
    } catch {
      // Fresh state on parse failure
    }
  }

  private persistToDisk(): void {
    try {
      const dir = path.dirname(this.storePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const ownersObj: Record<string, PersistedSkyOwnerState> = {};
      for (const [key, val] of this.owners.entries()) {
        ownersObj[key] = val;
      }
      const tmpPath = `${this.storePath}.tmp-${process.pid}`;
      fs.writeFileSync(tmpPath, JSON.stringify({ owners: ownersObj }, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.storePath);
    } catch {
      // Non-fatal in read-only runtimes
    }
  }

  private ensureOwner(ownerKey: string): PersistedSkyOwnerState {
    let state = this.owners.get(ownerKey);
    if (!state) {
      state = {
        settings: defaultSkySettings(),
        devices: [],
        tasks: [],
        logs: [],
      };
      this.owners.set(ownerKey, state);
    }
    return state;
  }

  getConnectorStatuses(ownerKey: string, aiConfigured?: boolean): SkyConnectorStatuses {
    if (typeof aiConfigured === 'boolean') {
      this.lastAiConfigured = aiConfigured;
    }
    return {
      chromeExtension: isSocketOpen(this.chromeSockets.get(ownerKey)) ? 'connected' : 'disconnected',
      windowsAgent: isSocketOpen(this.companionSockets.get(ownerKey)) ? 'connected' : 'disconnected',
      androidAgent: isSocketOpen(this.androidSockets.get(ownerKey)) ? 'connected' : 'disconnected',
      aiBackend: this.lastAiConfigured ? 'connected' : 'disconnected',
    };
  }

  private ensureSession(ownerKey: string): SkySessionState {
    let session = this.sessions.get(ownerKey);
    if (!session) {
      session = createInitialSession();
      this.sessions.set(ownerKey, session);
    }
    session.companionConnected = isSocketOpen(this.companionSockets.get(ownerKey));
    session.chromeConnected = isSocketOpen(this.chromeSockets.get(ownerKey));
    session.androidConnected = isSocketOpen(this.androidSockets.get(ownerKey));
    return session;
  }

  private appendLog(
    ownerKey: string,
    entry: Omit<SkyActionLogEntry, 'id' | 'ownerKey' | 'createdAt'>,
  ): SkyActionLogEntry {
    const owner = this.ensureOwner(ownerKey);
    const full: SkyActionLogEntry = {
      id: `log_${crypto.randomUUID()}`,
      ownerKey,
      createdAt: new Date().toISOString(),
      ...entry,
    };
    owner.logs.unshift(full);
    if (owner.logs.length > MAX_LOGS_PER_OWNER) {
      owner.logs.length = MAX_LOGS_PER_OWNER;
    }
    this.persistToDisk();
    this.broadcastToBrowsers(ownerKey, { type: 'sky:log', log: full });
    void this.syncSupabaseRowBestEffort('nexora_sky_action_logs', ownerKey, {
      action_type: full.actionType,
      target_label: full.targetLabel.slice(0, 180),
      sensitive: full.sensitive,
      approval_status: full.approvalStatus,
      execution_status: full.executionStatus,
      message: full.message.slice(0, 400),
      cursor_x: full.cursorX,
      cursor_y: full.cursorY,
    });
    return full;
  }

  private async syncSupabaseRowBestEffort(
    table: string,
    ownerKey: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!ownerKey.startsWith('user:')) return;
    const userId = ownerKey.slice(5);
    const srvKey = getSupabaseServerKey();
    const baseUrl = resolveSupabaseBaseUrl();
    if (!isSupabaseMemoryConfigured() || !srvKey || !baseUrl || !/^[0-9a-f-]{36}$/i.test(userId)) {
      return;
    }
    try {
      const conflict =
        table === 'nexora_sky_settings' || table === 'nexora_sky_permissions'
          ? '?on_conflict=user_id'
          : '';
      await fetch(`${baseUrl}/rest/v1/${table}${conflict}`, {
        method: 'POST',
        headers: {
          apikey: srvKey,
          Authorization: `Bearer ${srvKey}`,
          'Content-Type': 'application/json',
          Prefer: conflict
            ? 'resolution=merge-duplicates,return=minimal'
            : 'return=minimal',
        },
        body: JSON.stringify({ user_id: userId, ...payload }),
        signal: AbortSignal.timeout(4_000),
      });
    } catch {
      // Best-effort sync
    }
  }

  getSnapshot(ownerKey: string, aiConfigured: boolean): SkyStateSnapshot {
    const owner = this.ensureOwner(ownerKey);
    const session = this.ensureSession(ownerKey);
    const connectors = this.getConnectorStatuses(ownerKey, aiConfigured);
    return {
      settings: { ...owner.settings },
      session: { ...session, cursor: session.cursor ? { ...session.cursor } : null },
      connectors,
      devices: owner.devices.map(toDeviceView),
      tasks: owner.tasks.slice(0, 20),
      logs: owner.logs.slice(0, 40),
      pendingApprovals: [...(this.approvals.get(ownerKey) || [])],
      aiConfigured,
      supabaseConfigured: isSupabaseMemoryConfigured(),
    };
  }

  getStatusSummary(
    ownerKey: string,
    aiConfigured: boolean,
  ): { connectors: SkyConnectorStatuses; session: SkySessionState; settings: SkySettings } {
    const owner = this.ensureOwner(ownerKey);
    const session = this.ensureSession(ownerKey);
    const connectors = this.getConnectorStatuses(ownerKey, aiConfigured);
    return {
      connectors,
      session: { ...session, cursor: session.cursor ? { ...session.cursor } : null },
      settings: { ...owner.settings },
    };
  }

  private getAckBucket(ownerKey: string): { ackCount: number; droppedDuplicates: number; lastAckAt: string | null } {
    let bucket = this.ackStats.get(ownerKey);
    if (!bucket) {
      bucket = { ackCount: 0, droppedDuplicates: 0, lastAckAt: null };
      this.ackStats.set(ownerKey, bucket);
    }
    return bucket;
  }

  private recordProcessedActionKey(ownerKey: string, key: string): boolean {
    let set = this.processedActionResults.get(ownerKey);
    if (!set) {
      set = new Set();
      this.processedActionResults.set(ownerKey, set);
    }
    if (set.has(key)) return false;
    set.add(key);
    if (set.size > 400) {
      const oldest = set.values().next().value;
      if (oldest) set.delete(oldest);
    }
    return true;
  }

  getDiagnostics(ownerKey: string, aiConfigured?: boolean): SkyDiagnosticsSnapshot {
    const owner = this.ensureOwner(ownerKey);
    const session = this.ensureSession(ownerKey);
    const bucket = this.getAckBucket(ownerKey);
    return {
      sessionId: session.id,
      status: session.status,
      executionPhase: (session.executionPhase || 'idle') as SkyExecutionPhase,
      activeTaskId: session.currentTaskId,
      totalTasks: owner.tasks.length,
      completedTasks: owner.tasks.filter((t) => t.status === 'completed').length,
      failedTasks: owner.tasks.filter((t) => t.status === 'failed').length,
      ackCount: bucket.ackCount,
      droppedDuplicates: bucket.droppedDuplicates,
      lastAckAt: bucket.lastAckAt,
      lastError: session.lastError,
      connectors: this.getConnectorStatuses(ownerKey, aiConfigured),
    };
  }

  recordClientDuplicateDrop(ownerKey: string): void {
    this.getAckBucket(ownerKey).droppedDuplicates += 1;
  }

  updateSettings(ownerKey: string, patch: unknown): SkySettings {
    const owner = this.ensureOwner(ownerKey);
    const next = sanitizeSkySettingsPatch(owner.settings, patch);
    owner.settings = next;
    if (!next.enabled) {
      this.stopSession(ownerKey, 'stopped', 'NEXORA SKY was disabled in Settings.');
    } else {
      // Push live cursor mode/preferences to connected Chrome extension & Desktop Companion.
      this.broadcastControlToConnectors(ownerKey, {
        type: 'settings_update',
        settings: {
          liveMouseCursor: next.liveMouseCursor,
          cursorAnimation: next.cursorAnimation,
          cursorMode: next.cursorMode,
          liveScreenUnderstanding: next.liveScreenUnderstanding,
          chromeConnectorEnabled: next.chromeConnectorEnabled,
          desktopCompanionEnabled: next.desktopCompanionEnabled,
          androidCompanionEnabled: next.androidCompanionEnabled,
        },
      });
    }
    this.persistToDisk();
    void this.syncSupabaseRowBestEffort('nexora_sky_settings', ownerKey, {
      enabled: next.enabled,
      auto_start_on_open: next.autoStartOnOpen,
      live_action_visualization: next.liveActionVisualization,
      retain_screen_frames: false,
      retain_voice_audio: false,
      updated_at: new Date().toISOString(),
    });
    void this.syncSupabaseRowBestEffort('nexora_sky_permissions', ownerKey, {
      voice_control: next.voiceControl,
      screen_understanding: next.liveScreenUnderstanding,
      mouse_control: next.mouseControl,
      keyboard_control: next.keyboardControl,
      browser_automation: next.browserAutomation,
      file_management: next.fileManagement,
      desktop_app_control: next.desktopAppControl,
      ask_before_sensitive: next.askBeforeSensitiveActions,
      updated_at: new Date().toISOString(),
    });
    this.broadcastState(ownerKey);
    return { ...next };
  }

  pairDevice(
    ownerKey: string,
    params: { deviceName: string; platform?: SkyDevicePlatform },
  ): { device: SkyDeviceView; pairingToken: string } {
    const owner = this.ensureOwner(ownerKey);
    const platform: SkyDevicePlatform =
      params.platform && VALID_PLATFORMS.has(params.platform) ? params.platform : 'windows';
    const defaultName =
      platform === 'chrome_extension'
        ? 'Chrome Extension'
        : platform === 'android'
          ? 'Android Phone'
          : 'My Windows PC';
    const cleanName = (params.deviceName || defaultName).trim().slice(0, 120);
    const pairingToken = generatePairingToken();
    const record: SkyDeviceRecord = {
      id: `dev_${crypto.randomUUID()}`,
      ownerKey,
      deviceName: cleanName,
      platform,
      osVersion: null,
      appVersion: null,
      tokenHash: hashDeviceToken(pairingToken),
      status: 'offline',
      lastSeenAt: null,
      createdAt: new Date().toISOString(),
    };
    owner.devices.unshift(record);
    this.persistToDisk();
    this.appendLog(ownerKey, {
      sessionId: this.ensureSession(ownerKey).id,
      taskId: null,
      actionType: 'session',
      targetLabel: cleanName,
      sensitive: false,
      approvalStatus: 'auto_allowed',
      executionStatus: 'completed',
      message: `Created pairing credentials for ${cleanName} (${platform}).`,
      cursorX: null,
      cursorY: null,
    });
    this.broadcastState(ownerKey);
    return { device: toDeviceView(record), pairingToken };
  }

  revokeDevice(ownerKey: string, deviceId: string): boolean {
    const owner = this.ensureOwner(ownerKey);
    const idx = owner.devices.findIndex((d) => d.id === deviceId);
    if (idx < 0) return false;
    const [removed] = owner.devices.splice(idx, 1);

    for (const socketMap of [this.companionSockets, this.chromeSockets, this.androidSockets]) {
      const entry = socketMap.get(ownerKey);
      if (entry && entry.deviceId === deviceId) {
        try {
          entry.ws.close(1008, 'Device revoked');
        } catch {
          // Ignore close error
        }
        socketMap.delete(ownerKey);
      }
    }

    const session = this.ensureSession(ownerKey);
    if (session.activeDeviceId === deviceId) {
      session.activeDeviceId = null;
      session.activeDeviceName = null;
      if (session.screenSource === 'companion' || session.screenSource === 'android') {
        session.screenSource = 'none';
      }
    }
    this.persistToDisk();
    this.appendLog(ownerKey, {
      sessionId: session.id,
      taskId: null,
      actionType: 'session',
      targetLabel: removed.deviceName,
      sensitive: false,
      approvalStatus: 'auto_allowed',
      executionStatus: 'completed',
      message: `Removed paired device ${removed.deviceName} (${removed.platform}).`,
      cursorX: null,
      cursorY: null,
    });
    this.broadcastState(ownerKey);
    return true;
  }

  authenticateCompanionToken(rawToken: string): { ownerKey: string; device: SkyDeviceRecord } | null {
    const clean = (rawToken || '').trim();
    if (!clean.startsWith('nsky_')) return null;
    for (const [ownerKey, owner] of this.owners.entries()) {
      for (const device of owner.devices) {
        if (device.status !== 'revoked' && verifyDeviceToken(clean, device.tokenHash)) {
          return { ownerKey, device };
        }
      }
    }
    return null;
  }

  attachBrowserSocket(ownerKey: string, ws: WebSocket, aiConfigured: boolean): void {
    let set = this.browserSockets.get(ownerKey);
    if (!set) {
      set = new Set();
      this.browserSockets.set(ownerKey, set);
    }
    set.add(ws);
    safeSend(ws, { type: 'sky:init', state: this.getSnapshot(ownerKey, aiConfigured) });
    const latestFrame = this.ephemeralFrames.get(ownerKey);
    if (latestFrame && this.ensureSession(ownerKey).status === 'active') {
      safeSend(ws, {
        type: 'sky:frame',
        dataUrl: latestFrame.dataUrl,
        mimeType: latestFrame.mimeType,
        updatedAt: latestFrame.updatedAt,
      });
    }
    ws.on('close', () => {
      const current = this.browserSockets.get(ownerKey);
      if (current) {
        current.delete(ws);
        if (current.size === 0) this.browserSockets.delete(ownerKey);
      }
    });
  }

  attachCompanionSocket(
    ownerKey: string,
    device: SkyDeviceRecord,
    ws: WebSocket,
    meta?: { osVersion?: string; appVersion?: string; role?: string },
  ): void {
    const socketMap = this.getSocketMapForPlatform(device.platform);
    const existing = socketMap.get(ownerKey);
    if (existing && existing.ws !== ws) {
      try {
        existing.ws.close(1000, 'Replaced by newer connector connection');
      } catch {
        // Ignore
      }
    }
    device.status = 'online';
    device.lastSeenAt = new Date().toISOString();
    if (meta?.osVersion) device.osVersion = meta.osVersion.slice(0, 80);
    if (meta?.appVersion) device.appVersion = meta.appVersion.slice(0, 40);
    socketMap.set(ownerKey, { ws, deviceId: device.id });

    const owner = this.ensureOwner(ownerKey);
    const session = this.ensureSession(ownerKey);
    if (device.platform !== 'chrome_extension') {
      session.activeDeviceId = device.id;
      session.activeDeviceName = device.deviceName;
      if (session.status === 'active') {
        session.screenSource = device.platform === 'android' ? 'android' : 'companion';
      }
    } else if (!session.activeDeviceName) {
      session.activeDeviceId = device.id;
      session.activeDeviceName = device.deviceName;
    }

    // Push current settings snapshot immediately upon connector handshake.
    safeSend(ws, {
      type: 'settings_update',
      settings: {
        enabled: owner.settings.enabled,
        liveMouseCursor: owner.settings.liveMouseCursor,
        cursorAnimation: owner.settings.cursorAnimation,
        cursorMode: owner.settings.cursorMode,
        liveScreenUnderstanding: owner.settings.liveScreenUnderstanding,
        chromeConnectorEnabled: owner.settings.chromeConnectorEnabled,
        desktopCompanionEnabled: owner.settings.desktopCompanionEnabled,
        androidCompanionEnabled: owner.settings.androidCompanionEnabled,
      },
      sessionStatus: session.status,
      sessionId: session.id,
    });

    const friendlyRole =
      device.platform === 'chrome_extension'
        ? 'Chrome Extension (NEXORA SKY CONNECTOR)'
        : device.platform === 'android'
          ? 'Android Companion'
          : 'Desktop Companion';

    this.persistToDisk();
    this.appendLog(ownerKey, {
      sessionId: session.id,
      taskId: null,
      actionType: 'session',
      targetLabel: device.deviceName,
      sensitive: false,
      approvalStatus: 'auto_allowed',
      executionStatus: 'completed',
      message: `${friendlyRole} connected from ${device.deviceName}.`,
      cursorX: null,
      cursorY: null,
    });
    this.broadcastState(ownerKey);

    ws.on('message', (raw) => {
      this.handleCompanionMessage(ownerKey, device, raw.toString());
    });
    ws.on('close', () => {
      const current = socketMap.get(ownerKey);
      if (current?.ws === ws) {
        socketMap.delete(ownerKey);
      }
      device.status = 'offline';
      device.lastSeenAt = new Date().toISOString();
      const s = this.ensureSession(ownerKey);
      if (device.platform === 'android' && s.screenSource === 'android') {
        s.screenSource = 'none';
        this.ephemeralFrames.delete(ownerKey);
      } else if (
        device.platform !== 'chrome_extension' &&
        device.platform !== 'android' &&
        s.screenSource === 'companion'
      ) {
        s.screenSource = 'none';
        this.ephemeralFrames.delete(ownerKey);
      }
      this.persistToDisk();
      this.broadcastState(ownerKey);
    });
  }

  private handleCompanionMessage(ownerKey: string, device: SkyDeviceRecord, rawText: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return;
    }
    device.lastSeenAt = new Date().toISOString();
    const session = this.ensureSession(ownerKey);
    const owner = this.ensureOwner(ownerKey);

    if (msg.type === 'ping') {
      const map = this.getSocketMapForPlatform(device.platform);
      const entry = map.get(ownerKey);
      if (entry) safeSend(entry.ws, { type: 'pong', ts: Date.now() });
      return;
    }

    if (
      msg.type === 'frame' &&
      session.status === 'active' &&
      owner.settings.enabled &&
      owner.settings.liveScreenUnderstanding
    ) {
      const base64 = typeof msg.data === 'string' ? msg.data : '';
      const mimeType = typeof msg.mimeType === 'string' ? msg.mimeType : 'image/jpeg';
      if (!base64 || base64.length > MAX_FRAME_BYTES || !/^image\/(jpeg|png|webp)$/.test(mimeType)) {
        return;
      }
      const dataUrl = `data:${mimeType};base64,${base64}`;
      const updatedAt = new Date().toISOString();
      // Stored strictly in volatile RAM during the active session only (zero disk recording).
      this.ephemeralFrames.set(ownerKey, { dataUrl, mimeType, updatedAt });
      session.screenSource = device.platform === 'android' ? 'android' : 'companion';
      this.broadcastToBrowsers(ownerKey, { type: 'sky:frame', dataUrl, mimeType, updatedAt });
      return;
    }

    if (msg.type === 'active_context') {
      if (typeof msg.activeApp === 'string') {
        session.activeApp = msg.activeApp.trim().slice(0, 100) || null;
      }
      if (typeof msg.activeUrl === 'string') {
        const cleanUrl = msg.activeUrl.trim().slice(0, 500);
        session.activeUrl = /^https?:\/\//i.test(cleanUrl) ? cleanUrl : null;
      }
      if (typeof msg.activeTitle === 'string') {
        session.activeTitle = msg.activeTitle.trim().slice(0, 160) || null;
      }
      this.broadcastState(ownerKey);
      return;
    }

    if (msg.type === 'cursor') {
      const x = typeof msg.x === 'number' && Number.isFinite(msg.x) ? Math.max(0, Math.min(1, msg.x)) : 0;
      const y = typeof msg.y === 'number' && Number.isFinite(msg.y) ? Math.max(0, Math.min(1, msg.y)) : 0;
      const label = typeof msg.label === 'string' ? msg.label.slice(0, 100) : '';
      const rawEvent = typeof msg.event === 'string' ? msg.event : 'move';
      const event: SkyCursorEventKind = VALID_CURSOR_EVENTS.has(rawEvent as SkyCursorEventKind)
        ? (rawEvent as SkyCursorEventKind)
        : 'move';

      let targetRect: { x: number; y: number; width: number; height: number } | null = null;
      if (msg.targetRect && typeof msg.targetRect === 'object') {
        const r = msg.targetRect as Record<string, unknown>;
        if (
          typeof r.x === 'number' &&
          typeof r.y === 'number' &&
          typeof r.width === 'number' &&
          typeof r.height === 'number'
        ) {
          targetRect = {
            x: Math.max(0, Math.min(1, r.x)),
            y: Math.max(0, Math.min(1, r.y)),
            width: Math.max(0, Math.min(1, r.width)),
            height: Math.max(0, Math.min(1, r.height)),
          };
        }
      }

      session.cursor = {
        x,
        y,
        active: msg.active !== false,
        label,
        event,
        targetRect,
        monitorIndex: typeof msg.monitorIndex === 'number' ? msg.monitorIndex : 0,
        scaleFactor: typeof msg.scaleFactor === 'number' && msg.scaleFactor > 0 ? msg.scaleFactor : 1,
        seq: this.nextCursorSeq(ownerKey),
        updatedAt: new Date().toISOString(),
      };
      if (label) {
        session.currentActionLabel = label;
      }
      this.broadcastToBrowsers(ownerKey, { type: 'sky:cursor', cursor: session.cursor });
      // Relay cursor events from Desktop Companion to Chrome Extension so in-tab overlay stays synchronized.
      if (device.platform !== 'chrome_extension') {
        const chromeEntry = this.chromeSockets.get(ownerKey);
        if (chromeEntry && isSocketOpen(chromeEntry)) {
          safeSend(chromeEntry.ws, {
            type: 'cursor_relay',
            cursor: session.cursor,
            cursorMode: owner.settings.cursorMode,
            liveMouseCursor: owner.settings.liveMouseCursor,
            cursorAnimation: owner.settings.cursorAnimation,
          });
        }
      }
      return;
    }

    if (msg.type === 'voice_command') {
      const command = typeof msg.command === 'string' ? msg.command.trim().slice(0, 600) : '';
      const language = typeof msg.language === 'string' ? msg.language.slice(0, 20) : 'en-IN';
      if (command && session.status === 'active') {
        session.currentActionLabel = `Voice: ${command.slice(0, 80)}`;
        this.broadcastToBrowsers(ownerKey, {
          type: 'sky:voice_command',
          command,
          language,
          source: device.platform,
        });
      }
      return;
    }

    if (msg.type === 'manual_input') {
      // User manual mouse/keyboard input ALWAYS takes priority over the AI agent.
      if (session.status === 'active') {
        this.pauseSession(ownerKey, 'Paused automatically because you moved your mouse or typed.');
      }
      return;
    }

    if (msg.type === 'action_ack') {
      const taskId = typeof msg.taskId === 'string' ? msg.taskId : '';
      const stepId = typeof msg.stepId === 'string' ? msg.stepId : '';
      const bucket = this.getAckBucket(ownerKey);
      bucket.ackCount += 1;
      bucket.lastAckAt = new Date().toISOString();
      session.executionPhase = msg.phase === 'verifying' ? 'verifying' : 'executing';
      if (typeof msg.message === 'string' && msg.message.trim()) {
        session.currentActionLabel = msg.message.trim().slice(0, 140);
      }
      this.broadcastToBrowsers(ownerKey, {
        type: 'sky:action_ack',
        taskId,
        stepId,
        phase: session.executionPhase,
        ackAt: bucket.lastAckAt,
        message: typeof msg.message === 'string' ? msg.message.slice(0, 160) : '',
      });
      return;
    }

    if (msg.type === 'action_result') {
      const taskId = typeof msg.taskId === 'string' ? msg.taskId : '';
      const stepId = typeof msg.stepId === 'string' ? msg.stepId : '';
      const actionId = typeof msg.actionId === 'string' && msg.actionId ? msg.actionId : `${taskId}:${stepId}`;
      if (taskId && stepId && !this.recordProcessedActionKey(ownerKey, actionId)) {
        this.getAckBucket(ownerKey).droppedDuplicates += 1;
        return;
      }
      const ok = Boolean(msg.ok);
      const resultText = typeof msg.message === 'string' ? msg.message.slice(0, 320) : '';
      if (typeof msg.activeUrl === 'string' && /^https?:\/\//i.test(msg.activeUrl)) {
        session.activeUrl = msg.activeUrl.slice(0, 500);
      }
      if (typeof msg.activeTitle === 'string') {
        session.activeTitle = msg.activeTitle.slice(0, 160);
      }
      if (typeof msg.activeApp === 'string') {
        session.activeApp = msg.activeApp.slice(0, 100);
      }

      const task = owner.tasks.find((t) => t.id === taskId);
      const step = task?.steps.find((s) => s.id === stepId);
      if (step) {
        step.status = ok ? 'completed' : 'failed';
        step.result = ok ? resultText || 'Completed' : undefined;
        step.error = ok ? undefined : resultText || 'Action failed on connected device.';
      }
      if (task) {
        const allDone = task.steps.every((s) =>
          s.status === 'completed' || s.status === 'skipped' || s.status === 'blocked',
        );
        const anyFailed = task.steps.some((s) => s.status === 'failed');
        if (anyFailed) {
          task.status = 'failed';
          task.errorMessage = resultText || 'One or more steps failed.';
          task.resultSummary = task.errorMessage;
        } else if (allDone) {
          task.status = 'completed';
          task.resultSummary = resultText || 'All permitted actions completed.';
        }
        task.updatedAt = new Date().toISOString();
        if (allDone || anyFailed) {
          // Keep the session alive and return to listening immediately!
          session.currentTaskId = null;
          session.executionPhase = session.status === 'active' ? 'listening' : 'idle';
        }
      }
      if (ok && resultText) {
        session.currentActionLabel = resultText;
      } else if (!ok && resultText) {
        session.lastError = resultText;
      }

      this.appendLog(ownerKey, {
        sessionId: session.id,
        taskId: taskId || null,
        actionType: step?.type || 'session',
        targetLabel: step?.label || device.deviceName,
        sensitive: Boolean(step?.sensitive),
        approvalStatus: step?.sensitive ? 'approved' : 'auto_allowed',
        executionStatus: ok ? 'completed' : 'failed',
        message: resultText || (ok ? `Action completed on ${device.deviceName}.` : `Action failed on ${device.deviceName}.`),
        cursorX: step?.x ?? session.cursor?.x ?? null,
        cursorY: step?.y ?? session.cursor?.y ?? null,
      });
      this.persistToDisk();
      this.broadcastState(ownerKey);
    }
  }

  startSession(ownerKey: string, screenSource: SkyScreenSource = 'none'): SkySessionState {
    const owner = this.ensureOwner(ownerKey);
    if (!owner.settings.enabled) {
      throw new Error('Enable NEXORA SKY in Settings before starting a session.');
    }
    const session = this.ensureSession(ownerKey);
    session.id = `sess_${crypto.randomUUID()}`;
    session.status = 'active';
    session.executionPhase = 'listening';
    session.screenSource = session.companionConnected
      ? 'companion'
      : session.androidConnected
        ? 'android'
        : screenSource === 'browser_share'
          ? 'browser_share'
          : 'none';
    session.startedAt = new Date().toISOString();
    session.pausedAt = null;
    session.endedAt = null;
    session.lastError = null;
    const anyLive = session.companionConnected || session.chromeConnected || session.androidConnected;
    session.currentActionLabel = anyLive
      ? 'Live session active — ready for voice or text commands'
      : 'Session active — connect Chrome Extension or Desktop Companion for live control';

    this.broadcastControlToConnectors(ownerKey, { type: 'session_start', sessionId: session.id });

    this.appendLog(ownerKey, {
      sessionId: session.id,
      taskId: null,
      actionType: 'session',
      targetLabel: session.activeDeviceName || 'Browser session',
      sensitive: false,
      approvalStatus: 'auto_allowed',
      executionStatus: 'completed',
      message: anyLive
        ? `Session started (Chrome: ${session.chromeConnected ? 'connected' : 'offline'}, Windows: ${session.companionConnected ? 'connected' : 'offline'}, Android: ${session.androidConnected ? 'connected' : 'offline'}).`
        : 'Session started (no device connector connected yet; OS/browser actions will queue as disconnected).',
      cursorX: null,
      cursorY: null,
    });
    this.broadcastState(ownerKey);
    return { ...session };
  }

  pauseSession(ownerKey: string, reason = 'Session paused.'): SkySessionState {
    const session = this.ensureSession(ownerKey);
    if (session.status !== 'active') return { ...session };
    session.status = 'paused';
    session.executionPhase = 'paused';
    session.pausedAt = new Date().toISOString();
    session.currentActionLabel = reason;
    this.broadcastControlToConnectors(ownerKey, { type: 'session_pause', sessionId: session.id });
    this.appendLog(ownerKey, {
      sessionId: session.id,
      taskId: session.currentTaskId,
      actionType: 'session',
      targetLabel: 'Session',
      sensitive: false,
      approvalStatus: 'auto_allowed',
      executionStatus: 'completed',
      message: reason,
      cursorX: null,
      cursorY: null,
    });
    this.broadcastState(ownerKey);
    return { ...session };
  }

  resumeSession(ownerKey: string): SkySessionState {
    const owner = this.ensureOwner(ownerKey);
    if (!owner.settings.enabled) {
      throw new Error('Enable NEXORA SKY in Settings first.');
    }
    const session = this.ensureSession(ownerKey);
    if (session.status !== 'paused') return { ...session };
    session.status = 'active';
    session.executionPhase = 'listening';
    session.pausedAt = null;
    session.currentActionLabel = 'Resumed — ready for instructions';
    this.broadcastControlToConnectors(ownerKey, { type: 'session_resume', sessionId: session.id });
    this.appendLog(ownerKey, {
      sessionId: session.id,
      taskId: session.currentTaskId,
      actionType: 'session',
      targetLabel: 'Session',
      sensitive: false,
      approvalStatus: 'auto_allowed',
      executionStatus: 'completed',
      message: 'Session resumed.',
      cursorX: null,
      cursorY: null,
    });
    this.broadcastState(ownerKey);
    return { ...session };
  }

  stopSession(
    ownerKey: string,
    mode: 'stopped' | 'emergency_stopped' = 'stopped',
    reason?: string,
  ): SkySessionState {
    const session = this.ensureSession(ownerKey);
    const prevId = session.id;
    session.status = mode;
    session.executionPhase = 'idle';
    session.currentTaskId = null;
    session.endedAt = new Date().toISOString();
    session.pausedAt = null;
    session.screenSource = 'none';
    session.cursor = null;
    session.currentActionLabel =
      reason || (mode === 'emergency_stopped' ? 'Emergency stop activated.' : 'Session stopped.');
    // Immediately purge any volatile frame from memory on stop.
    this.ephemeralFrames.delete(ownerKey);
    this.approvals.set(ownerKey, []);

    const owner = this.ensureOwner(ownerKey);
    for (const task of owner.tasks) {
      if (task.status === 'running' || task.status === 'awaiting_approval' || task.status === 'paused') {
        task.status = 'canceled';
        task.updatedAt = new Date().toISOString();
      }
    }

    this.broadcastControlToConnectors(ownerKey, {
      type: mode === 'emergency_stopped' ? 'emergency_stop' : 'session_stop',
      sessionId: prevId,
    });

    this.appendLog(ownerKey, {
      sessionId: prevId,
      taskId: session.currentTaskId,
      actionType: mode === 'emergency_stopped' ? 'emergency_stop' : 'session',
      targetLabel: mode === 'emergency_stopped' ? 'Emergency Stop' : 'Session',
      sensitive: false,
      approvalStatus: 'auto_allowed',
      executionStatus: 'completed',
      message:
        reason ||
        (mode === 'emergency_stopped'
          ? 'Emergency Stop executed. All pending actions canceled immediately.'
          : 'Session stopped and temporary screen frames cleared.'),
      cursorX: null,
      cursorY: null,
    });
    this.broadcastToBrowsers(ownerKey, { type: 'sky:frame_clear' });
    this.broadcastState(ownerKey);
    return { ...session };
  }

  private resolveStepTarget(step: SkyActionStep): SkyConnectorTarget {
    if (step.target) return step.target;
    return resolveConnectorForActionType(step.type);
  }

  private getMissingConnectorError(target: SkyConnectorTarget): string {
    if (target === 'chrome_extension') {
      return 'Chrome Extension (NEXORA SKY CONNECTOR) is not connected. Load chrome-extension/ and pair it to control tabs and web pages.';
    }
    if (target === 'android_companion') {
      return 'Android Companion is not connected. Install android-companion/ and grant Accessibility permissions.';
    }
    return 'Install and connect the Windows Desktop Companion to run this action.';
  }

  private isConnectorEnabled(target: SkyConnectorTarget, settings: SkySettings): boolean {
    if (target === 'chrome_extension') return settings.chromeConnectorEnabled;
    if (target === 'android_companion') return settings.androidCompanionEnabled && settings.mobileAppControl;
    if (target === 'desktop_companion') return settings.desktopCompanionEnabled;
    return true;
  }

  recordPlannedTask(
    ownerKey: string,
    params: {
      commandText: string;
      sourceModality: 'text' | 'voice';
      detectedLanguage: string;
      summary: string;
      steps: SkyActionStep[];
    },
  ): SkyTaskRecord {
    const owner = this.ensureOwner(ownerKey);
    const session = this.ensureSession(ownerKey);
    if (!owner.settings.enabled) {
      throw new Error('NEXORA SKY is turned OFF in Settings.');
    }
    if (session.status !== 'active') {
      throw new Error('Start a NEXORA SKY session before executing commands.');
    }

    const taskId = `task_${crypto.randomUUID()}`;
    const pendingList = this.approvals.get(ownerKey) || [];
    let needsApproval = false;
    let needsCompanion = false;

    const evaluatedSteps: SkyActionStep[] = params.steps.map((rawStep) => {
      const target = this.resolveStepTarget(rawStep);
      const step: SkyActionStep = { ...rawStep, target };
      if (step.status === 'blocked') {
        return step;
      }
      const perm = checkActionPermission(step.type, owner.settings);
      if (!perm.allowed) {
        return { ...step, status: 'blocked', error: perm.reason };
      }
      if (target !== 'backend_ai' && !this.isConnectorEnabled(target, owner.settings)) {
        return {
          ...step,
          status: 'blocked',
          error: `${target.replace(/_/g, ' ')} is turned OFF in Settings.`,
        };
      }
      if (step.type === 'explain_screen') {
        return { ...step, status: 'completed', result: params.summary };
      }
      if (step.sensitive && owner.settings.askBeforeSensitiveActions) {
        needsApproval = true;
        pendingList.push({
          id: `appr_${crypto.randomUUID()}`,
          taskId,
          stepId: step.id,
          action: step,
          reason: step.sensitiveReason || 'This action requires your explicit confirmation.',
          createdAt: new Date().toISOString(),
        });
        return { ...step, status: 'awaiting_approval' };
      }
      const socketEntry = this.getSocketEntryForTarget(ownerKey, target);
      if (!isSocketOpen(socketEntry)) {
        needsCompanion = true;
        return {
          ...step,
          status: 'awaiting_companion',
          error: this.getMissingConnectorError(target),
        };
      }
      return { ...step, status: 'running' };
    });

    this.approvals.set(ownerKey, pendingList);

    const status = needsApproval
      ? 'awaiting_approval'
      : evaluatedSteps.every((s) => s.status === 'completed')
        ? 'completed'
        : needsCompanion
          ? 'awaiting_companion'
          : evaluatedSteps.every((s) => s.status === 'blocked')
            ? 'failed'
            : 'running';

    const firstAwaiting = evaluatedSteps.find((s) => s.status === 'awaiting_companion');
    const task: SkyTaskRecord = {
      id: taskId,
      ownerKey,
      sessionId: session.id,
      commandText: params.commandText.slice(0, 2000),
      sourceModality: params.sourceModality,
      detectedLanguage: params.detectedLanguage,
      status,
      steps: evaluatedSteps,
      resultSummary:
        status === 'awaiting_companion'
          ? firstAwaiting?.error || 'Connector offline. Connect the required agent to execute this action.'
          : status === 'awaiting_approval'
            ? 'Paused for your confirmation before executing a sensitive action.'
            : params.summary,
      errorMessage: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    owner.tasks.unshift(task);
    if (owner.tasks.length > MAX_TASKS_PER_OWNER) {
      owner.tasks.length = MAX_TASKS_PER_OWNER;
    }
    session.currentTaskId = task.id;
    session.currentActionLabel = evaluatedSteps[0]?.label || params.summary;

    // Dispatch each approved, validated step strictly to its matching live connector.
    for (const step of evaluatedSteps) {
      if (step.status !== 'running') continue;
      const target = this.resolveStepTarget(step);
      const entry = this.getSocketEntryForTarget(ownerKey, target);
      if (entry && isSocketOpen(entry)) {
        safeSend(entry.ws, {
          type: 'execute_action',
          sessionId: session.id,
          taskId: task.id,
          step,
          cursorMode: owner.settings.cursorMode,
          liveMouseCursor: owner.settings.liveMouseCursor,
          cursorAnimation: owner.settings.cursorAnimation,
        });
      }
    }

    this.appendLog(ownerKey, {
      sessionId: session.id,
      taskId: task.id,
      actionType: evaluatedSteps[0]?.type || 'session',
      targetLabel: params.commandText.slice(0, 90),
      sensitive: needsApproval,
      approvalStatus: needsApproval ? 'pending' : 'auto_allowed',
      executionStatus:
        status === 'awaiting_companion'
          ? 'queued'
          : status === 'failed'
            ? 'blocked'
            : status === 'completed'
              ? 'completed'
              : 'sent',
      message: task.resultSummary || params.summary,
      cursorX: null,
      cursorY: null,
    });
    this.persistToDisk();
    this.broadcastState(ownerKey);
    return task;
  }

  resolveApproval(
    ownerKey: string,
    approvalId: string,
    approved: boolean,
  ): SkyTaskRecord | null {
    const list = this.approvals.get(ownerKey) || [];
    const idx = list.findIndex((a) => a.id === approvalId);
    if (idx < 0) return null;
    const [item] = list.splice(idx, 1);
    this.approvals.set(ownerKey, list);

    const owner = this.ensureOwner(ownerKey);
    const session = this.ensureSession(ownerKey);
    const task = owner.tasks.find((t) => t.id === item.taskId) || null;
    const step = task?.steps.find((s) => s.id === item.stepId);

    if (!approved) {
      if (step) {
        step.status = 'skipped';
        step.error = 'Denied by user.';
      }
      if (task) {
        task.status = 'canceled';
        task.resultSummary = 'Sensitive action denied by user.';
        task.updatedAt = new Date().toISOString();
      }
      this.appendLog(ownerKey, {
        sessionId: session.id,
        taskId: item.taskId,
        actionType: 'approval',
        targetLabel: item.action.label,
        sensitive: true,
        approvalStatus: 'denied',
        executionStatus: 'skipped',
        message: 'User denied sensitive action.',
        cursorX: null,
        cursorY: null,
      });
      this.persistToDisk();
      this.broadcastState(ownerKey);
      return task;
    }

    const target = this.resolveStepTarget(item.action);
    const entry = this.getSocketEntryForTarget(ownerKey, target);
    const sent = Boolean(entry && isSocketOpen(entry));
    if (!sent) {
      const msg = this.getMissingConnectorError(target);
      if (step) {
        step.status = 'awaiting_companion';
        step.error = `Approved. ${msg}`;
      }
      if (task) {
        task.status = 'awaiting_companion';
        task.resultSummary = `Approved. ${msg}`;
        task.updatedAt = new Date().toISOString();
      }
    } else if (entry) {
      if (step) {
        step.status = 'running';
        safeSend(entry.ws, {
          type: 'execute_action',
          sessionId: session.id,
          taskId: item.taskId,
          step,
          cursorMode: owner.settings.cursorMode,
          liveMouseCursor: owner.settings.liveMouseCursor,
          cursorAnimation: owner.settings.cursorAnimation,
        });
      }
      if (task) {
        task.status = 'running';
        task.resultSummary = `Approved and sent to ${target.replace(/_/g, ' ')}.`;
        task.updatedAt = new Date().toISOString();
      }
    }

    this.appendLog(ownerKey, {
      sessionId: session.id,
      taskId: item.taskId,
      actionType: 'approval',
      targetLabel: item.action.label,
      sensitive: true,
      approvalStatus: 'approved',
      executionStatus: sent ? 'sent' : 'queued',
      message: 'User approved sensitive action.',
      cursorX: null,
      cursorY: null,
    });
    this.persistToDisk();
    this.broadcastState(ownerKey);
    return task;
  }

  getLatestFrame(ownerKey: string): { base64: string; mimeType: string } | null {
    const frame = this.ephemeralFrames.get(ownerKey);
    if (!frame) return null;
    const comma = frame.dataUrl.indexOf(',');
    if (comma < 0) return null;
    return {
      base64: frame.dataUrl.slice(comma + 1),
      mimeType: frame.mimeType,
    };
  }

  private broadcastControlToConnectors(ownerKey: string, payload: Record<string, unknown>): void {
    for (const socketMap of [this.companionSockets, this.chromeSockets, this.androidSockets]) {
      const entry = socketMap.get(ownerKey);
      if (entry && isSocketOpen(entry)) {
        safeSend(entry.ws, payload);
      }
    }
  }

  private broadcastState(ownerKey: string): void {
    const session = this.ensureSession(ownerKey);
    const owner = this.ensureOwner(ownerKey);
    const connectors = this.getConnectorStatuses(ownerKey);
    this.broadcastToBrowsers(ownerKey, {
      type: 'sky:state',
      settings: owner.settings,
      session,
      connectors,
      devices: owner.devices.map(toDeviceView),
      tasks: owner.tasks.slice(0, 20),
      pendingApprovals: this.approvals.get(ownerKey) || [],
    });
  }

  public broadcastJarvisEvent(ownerKey: string, payload: Record<string, unknown>): void {
    this.broadcastToBrowsers(ownerKey, payload);
  }

  private broadcastToBrowsers(ownerKey: string, payload: Record<string, unknown>): void {
    const sockets = this.browserSockets.get(ownerKey);
    if (!sockets || sockets.size === 0) return;
    const raw = JSON.stringify(payload);
    for (const ws of sockets) {
      if (ws.readyState === 1) {
        try {
          ws.send(raw);
        } catch {
          // Ignore broken pipe
        }
      }
    }
  }
}
