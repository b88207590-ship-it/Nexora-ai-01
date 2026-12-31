export type SkyActionType =
  | 'open_app'
  | 'close_app'
  | 'switch_window'
  | 'move_mouse'
  | 'click'
  | 'double_click'
  | 'right_click'
  | 'drag'
  | 'scroll'
  | 'type_text'
  | 'hotkey'
  | 'go_back'
  | 'select_element'
  | 'navigate_url'
  | 'new_tab'
  | 'switch_tab'
  | 'close_tab'
  | 'get_active_tab'
  | 'search_google'
  | 'click_element'
  | 'fill_input'
  | 'search_files'
  | 'create_folder'
  | 'rename_file'
  | 'move_file'
  | 'copy_file'
  | 'open_document'
  | 'explain_screen';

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

export type SkyConnectorTarget =
  | 'chrome_extension'
  | 'desktop_companion'
  | 'android_companion'
  | 'backend_ai';

export type SkyDevicePlatform =
  | 'windows'
  | 'macos'
  | 'linux'
  | 'chrome_extension'
  | 'android';

export type SkySessionStatus =
  | 'idle'
  | 'active'
  | 'paused'
  | 'stopped'
  | 'emergency_stopped';

export type SkyTaskStatus =
  | 'planned'
  | 'awaiting_approval'
  | 'awaiting_companion'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'canceled';

export type SkyScreenSource = 'none' | 'companion' | 'browser_share' | 'android';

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

export interface SkyDeviceRecord {
  id: string;
  ownerKey: string;
  deviceName: string;
  platform: SkyDevicePlatform;
  osVersion: string | null;
  appVersion: string | null;
  tokenHash: string;
  status: 'online' | 'offline' | 'revoked';
  lastSeenAt: string | null;
  createdAt: string;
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
  type: SkyActionType;
  label: string;
  target?: SkyConnectorTarget;
  app?: string;
  url?: string;
  selector?: string;
  tabId?: number;
  tabQuery?: string;
  path?: string;
  targetPath?: string;
  text?: string;
  keys?: string[];
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  deltaY?: number;
  sensitive: boolean;
  sensitiveReason?: string;
  status: 'pending' | 'awaiting_approval' | 'awaiting_companion' | 'running' | 'completed' | 'failed' | 'blocked' | 'skipped';
  error?: string;
  result?: string;
}

export type SkyExecutionPhase =
  | 'idle'
  | 'listening'
  | 'understanding'
  | 'planning'
  | 'executing'
  | 'verifying'
  | 'recovering'
  | 'completed'
  | 'paused'
  | 'error';

export interface SkyDiagnosticsSnapshot {
  sessionId: string | null;
  status: SkySessionStatus;
  executionPhase: SkyExecutionPhase;
  activeTaskId: string | null;
  totalTasks: number;
  completedTasks: number;
  failedTasks: number;
  ackCount: number;
  droppedDuplicates: number;
  lastAckAt: string | null;
  lastError: string | null;
  connectors: SkyConnectorStatuses;
}

export interface SkySessionState {
  id: string | null;
  status: SkySessionStatus;
  executionPhase?: SkyExecutionPhase;
  screenSource: SkyScreenSource;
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
  ownerKey: string;
  sessionId: string | null;
  commandText: string;
  sourceModality: 'text' | 'voice';
  detectedLanguage: string | null;
  status: SkyTaskStatus;
  steps: SkyActionStep[];
  resultSummary: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SkyActionLogEntry {
  id: string;
  ownerKey: string;
  sessionId: string | null;
  taskId: string | null;
  actionType: SkyActionType | 'session' | 'screen' | 'approval' | 'emergency_stop';
  targetLabel: string;
  sensitive: boolean;
  approvalStatus: 'auto_allowed' | 'pending' | 'approved' | 'denied' | 'blocked';
  executionStatus: 'queued' | 'sent' | 'completed' | 'failed' | 'skipped' | 'blocked';
  message: string;
  cursorX: number | null;
  cursorY: number | null;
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
