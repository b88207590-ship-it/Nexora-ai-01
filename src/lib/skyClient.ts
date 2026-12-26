export type SkyCursorMode = 'ai' | 'user' | 'both';

export type SkyCursorEventKind =
  | 'move'
  | 'click'
  | 'double_click'
  | 'right_click'
  | 'drag'
  | 'scroll'
  | 'type'
  | 'highlight';

export type SkyDevicePlatform =
  | 'windows'
  | 'macos'
  | 'linux'
  | 'chrome_extension'
  | 'android';

export interface SkySettings {
  enabled: boolean;
  autoStartOnOpen: boolean;
  chromeConnectorEnabled: boolean;
  desktopCompanionEnabled: boolean;
  androidCompanionEnabled: boolean;
  liveMouseCursor: boolean;
  cursorAnimation: boolean;
  cursorMode: SkyCursorMode;
  liveScreenUnderstanding: boolean;
  voiceControl: boolean;
  mouseControl: boolean;
  keyboardControl: boolean;
  browserAutomation: boolean;
  fileManagement: boolean;
  desktopAppControl: boolean;
  mobileAppControl: boolean;
  liveActionVisualization: boolean;
  askBeforeSensitiveActions: boolean;
  retainScreenFrames: boolean;
  retainVoiceAudio: boolean;
}

export interface SkyCursorState {
  x: number;
  y: number;
  active: boolean;
  label: string;
  event: SkyCursorEventKind;
  targetRect?: { x: number; y: number; width: number; height: number } | null;
  monitorIndex?: number;
  scaleFactor?: number;
  seq: number;
  updatedAt: string;
}

export interface SkyConnectorStatuses {
  chromeExtension: 'connected' | 'disconnected';
  windowsAgent: 'connected' | 'disconnected';
  androidAgent: 'connected' | 'disconnected';
  aiBackend: 'connected' | 'disconnected';
}

export interface SkyDeviceView {
  id: string;
  deviceName: string;
  platform: SkyDevicePlatform;
  osVersion: string | null;
  appVersion: string | null;
  status: 'online' | 'offline' | 'revoked';
  lastSeenAt: string | null;
  createdAt: string;
}

export interface SkyActionStep {
  id: string;
  type: string;
  label: string;
  target?: 'chrome_extension' | 'desktop_companion' | 'android_companion' | 'backend_ai';
  app?: string;
  url?: string;
  path?: string;
  targetPath?: string;
  text?: string;
  sensitive: boolean;
  sensitiveReason?: string;
  status: 'pending' | 'awaiting_approval' | 'awaiting_companion' | 'running' | 'completed' | 'failed' | 'blocked' | 'skipped';
  error?: string;
  result?: string;
}

export interface SkySessionState {
  id: string | null;
  status: 'idle' | 'active' | 'paused' | 'stopped' | 'emergency_stopped';
  screenSource: 'none' | 'companion' | 'browser_share' | 'android';
  companionConnected: boolean;
  chromeConnected: boolean;
  androidConnected: boolean;
  activeDeviceId: string | null;
  activeDeviceName: string | null;
  activeApp: string | null;
  activeUrl: string | null;
  activeTitle: string | null;
  startedAt: string | null;
  pausedAt: string | null;
  endedAt: string | null;
  currentTaskId: string | null;
  currentActionLabel: string | null;
  cursor: SkyCursorState | null;
  lastError: string | null;
}

export interface SkyTaskRecord {
  id: string;
  commandText: string;
  sourceModality: 'text' | 'voice';
  detectedLanguage: string | null;
  status: 'planned' | 'awaiting_approval' | 'awaiting_companion' | 'running' | 'paused' | 'completed' | 'failed' | 'canceled';
  steps: SkyActionStep[];
  resultSummary: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SkyActionLogEntry {
  id: string;
  actionType: string;
  targetLabel: string;
  sensitive: boolean;
  approvalStatus: string;
  executionStatus: string;
  message: string;
  createdAt: string;
}

export interface SkyPendingApproval {
  id: string;
  taskId: string;
  stepId: string;
  action: SkyActionStep;
  reason: string;
  createdAt: string;
}

export interface SkyStateSnapshot {
  settings: SkySettings;
  session: SkySessionState;
  connectors: SkyConnectorStatuses;
  devices: SkyDeviceView[];
  tasks: SkyTaskRecord[];
  logs: SkyActionLogEntry[];
  pendingApprovals: SkyPendingApproval[];
  aiConfigured: boolean;
  supabaseConfigured: boolean;
}

export type VoiceHistoryStatus =
  | 'running'
  | 'awaiting_confirmation'
  | 'completed'
  | 'stopped'
  | 'failed';

export interface VoiceExecutionStep {
  label: string;
  status: 'pending' | 'running' | 'completed' | 'skipped' | 'failed';
  detail?: string;
}

export interface SkyVoiceHistoryItem {
  id: string;
  userId: string | null;
  commandText: string;
  recognizedSpeech: string;
  aiResponse: string;
  taskName: string;
  executionSteps: VoiceExecutionStep[];
  toolUsed: string;
  language: string;
  startedAt: string;
  completedAt: string | null;
  status: VoiceHistoryStatus;
  errorMessage: string | null;
  resultSummary: string | null;
  platformInfo: string | null;
  audioStored: false;
  pendingAction?: {
    kind: 'send_message' | 'delete_data' | 'purchase';
    description: string;
    recipient?: string;
    messageText?: string;
  } | null;
  createdAt: string;
}

export interface SkyVoiceCommandResponse {
  record: SkyVoiceHistoryItem;
  spokenText: string;
  openUrl?: string;
  openLabel?: string;
  document?: { title: string; filename: string; content: string };
  triggerImagePrompt?: string;
  agentTask?: { id: string; goal: string; status: string };
}

function buildHeaders(token?: string | null, hasJson = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (hasJson) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function handleJson<T>(res: Response, fallbackMsg: string): Promise<T> {
  const raw = await res.text().catch(() => '');
  let data: { error?: string } & T = {} as { error?: string } & T;
  if (raw) {
    try {
      data = JSON.parse(raw) as { error?: string } & T;
    } catch {
      // Non-JSON response body (e.g. proxy error page)
    }
  }
  if (!res.ok) {
    throw new Error(data.error || `${fallbackMsg} (HTTP ${res.status})`);
  }
  return data;
}

export async function fetchSkyState(token?: string | null): Promise<SkyStateSnapshot> {
  const res = await fetch('/api/sky/state', {
    credentials: 'same-origin',
    headers: buildHeaders(token),
  });
  return handleJson<SkyStateSnapshot>(res, 'Unable to load NEXORA SKY state.');
}

export async function fetchSkyStatus(
  token?: string | null,
): Promise<{ connectors: SkyConnectorStatuses; session: SkySessionState; settings: SkySettings }> {
  const res = await fetch('/api/sky/status', {
    credentials: 'same-origin',
    headers: buildHeaders(token),
  });
  return handleJson(res, 'Unable to load NEXORA SKY status.');
}

export async function updateSkySettings(
  patch: Partial<SkySettings>,
  token?: string | null,
): Promise<SkySettings> {
  const res = await fetch('/api/sky/settings', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: buildHeaders(token, true),
    body: JSON.stringify(patch),
  });
  const data = await handleJson<{ settings: SkySettings }>(res, 'Unable to update NEXORA SKY settings.');
  return data.settings;
}

export async function pairSkyDevice(
  deviceName: string,
  platform: SkyDevicePlatform,
  token?: string | null,
): Promise<{ device: SkyDeviceView; pairingToken: string }> {
  const res = await fetch('/api/sky/devices/pair', {
    method: 'POST',
    credentials: 'same-origin',
    headers: buildHeaders(token, true),
    body: JSON.stringify({ deviceName, platform }),
  });
  return handleJson(res, 'Unable to create device pairing token.');
}

export async function revokeSkyDevice(id: string, token?: string | null): Promise<void> {
  const encodedId = encodeURIComponent(id);
  const res = await fetch(`/api/sky/devices/${encodedId}/revoke`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: buildHeaders(token, true),
    body: JSON.stringify({}),
  });
  await handleJson(res, 'Unable to remove device.');
}

export async function controlSkySession(
  action: 'start' | 'pause' | 'resume' | 'stop' | 'emergency-stop',
  token?: string | null,
  body?: Record<string, unknown>,
): Promise<SkySessionState> {
  const res = await fetch(`/api/sky/sessions/${action}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: buildHeaders(token, true),
    body: JSON.stringify(body || {}),
  });
  const data = await handleJson<{ session: SkySessionState }>(res, `Could not ${action} session.`);
  return data.session;
}

export async function sendSkyCommand(
  command: string,
  modality: 'text' | 'voice' = 'text',
  token?: string | null,
): Promise<{ task: SkyTaskRecord; routedBy?: string }> {
  const res = await fetch('/api/sky/commands', {
    method: 'POST',
    credentials: 'same-origin',
    headers: buildHeaders(token, true),
    body: JSON.stringify({ command, modality }),
  });
  return handleJson(res, 'Unable to run command.');
}

export async function resolveSkyApproval(
  approvalId: string,
  approved: boolean,
  token?: string | null,
): Promise<{ task: SkyTaskRecord }> {
  const res = await fetch(`/api/sky/approvals/${encodeURIComponent(approvalId)}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: buildHeaders(token, true),
    body: JSON.stringify({ approved }),
  });
  return handleJson(res, 'Unable to handle approval.');
}

export async function sendSkyVoiceCommand(
  params: { command: string; language?: string; platform?: string },
  token?: string | null,
  signal?: AbortSignal,
): Promise<SkyVoiceCommandResponse> {
  const res = await fetch('/api/sky/voice/command', {
    method: 'POST',
    credentials: 'same-origin',
    headers: buildHeaders(token, true),
    body: JSON.stringify(params),
    signal,
  });
  return handleJson<SkyVoiceCommandResponse>(res, 'Unable to execute voice command.');
}

export async function confirmSkyVoiceAction(
  id: string,
  approved: boolean,
  token?: string | null,
): Promise<{ record: SkyVoiceHistoryItem; spokenText: string }> {
  const res = await fetch('/api/sky/voice/confirm', {
    method: 'POST',
    credentials: 'same-origin',
    headers: buildHeaders(token, true),
    body: JSON.stringify({ id, approved }),
  });
  return handleJson(res, 'Unable to process confirmation.');
}

export async function stopSkyVoiceTask(token?: string | null): Promise<void> {
  const res = await fetch('/api/sky/voice/stop', {
    method: 'POST',
    credentials: 'same-origin',
    headers: buildHeaders(token, true),
    body: JSON.stringify({}),
  });
  await handleJson(res, 'Unable to stop task.');
}

export async function fetchSkyVoiceHistory(
  query = '',
  token?: string | null,
  limit = 50,
): Promise<{ items: SkyVoiceHistoryItem[]; supabaseConfigured: boolean }> {
  const qs = new URLSearchParams({ q: query, limit: String(limit) });
  const res = await fetch(`/api/sky/voice/history?${qs.toString()}`, {
    credentials: 'same-origin',
    headers: buildHeaders(token),
  });
  return handleJson(res, 'Unable to load voice history.');
}

export async function deleteSkyVoiceHistoryItem(id: string, token?: string | null): Promise<void> {
  const res = await fetch(`/api/sky/voice/history/${encodeURIComponent(id)}/delete`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: buildHeaders(token, true),
    body: JSON.stringify({}),
  });
  await handleJson(res, 'Unable to delete voice history entry.');
}
