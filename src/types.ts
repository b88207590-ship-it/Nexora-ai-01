export type MessageRole = 'user' | 'assistant';

export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  /** Base64 payload without data URL prefix (kept in-session / guest only, never stored in Firestore). */
  data: string;
  /** Object or data URL used strictly for inline image/video preview. */
  previewUrl?: string;
  /** Raw File reference retained in-session for large binary video uploads (never persisted). */
  rawFile?: File;
}

export interface VideoEditJobPayload {
  jobId: string;
  uploadId: string;
  originalName: string;
  status: 'uploading' | 'planning' | 'queued' | 'processing' | 'completed' | 'failed';
  progress: number;
  plannerUsed?: string;
  plannerLabel?: string;
  plannerNote?: string;
  planTitle?: string;
  planExplanation?: string;
  operations?: string[];
  outputSizeBytes?: number;
  downloadUrl?: string;
  previewUrl?: string;
  error?: string;
}

export type SelectedAiProvider = 'auto' | 'gemini' | 'claude' | 'openai';

export interface MultiBrainMessageMeta {
  mode: 'single' | 'routed' | 'multi_brain';
  route: string;
  primaryProvider: 'nexora' | 'claude' | 'openai' | 'gemini';
  synthesized: boolean;
  fanOutSkippedReason?: string;
  synthesizerProvider?: 'claude' | 'openai' | 'gemini';
  contributors: Array<{
    providerId: 'claude' | 'openai' | 'gemini';
    label: string;
    status: 'ok' | 'unconfigured' | 'disabled' | 'failed';
    latencyMs: number;
    preview?: string;
    error?: string;
  }>;
  totalLatencyMs: number;
  estimatedCostUsd: number;
}

export type ImageAspectRatio = '1:1' | '16:9' | '9:16' | '4:3' | '3:4';

export type ImageStylePreset =
  | 'photorealistic'
  | 'cinematic'
  | 'anime'
  | '3d'
  | 'portrait'
  | 'product'
  | 'illustration'
  | 'logo'
  | 'watercolor'
  | 'poster';

export interface GeneratedImagePayload {
  id: string;
  dataUrl: string;
  mimeType: string;
  prompt: string;
  style: ImageStylePreset;
  aspectRatio: ImageAspectRatio;
  mode: 'generate' | 'edit' | 'variation';
  createdAt: string;
  width?: number;
  height?: number;
  model?: string;
  provider?: string;
  source?: string | null;
  license?: string | null;
  photoUrl?: string | null;
  fallbackFrom?: string | null;
  fallbackNotice?: string | null;
  isReferenceFallback?: boolean;
}

export interface SpeechLanguageOption {
  code: string;
  label: string;
  shortLabel: string;
}

export const SPEECH_LANGUAGES: SpeechLanguageOption[] = [
  { code: 'en-US', label: 'English', shortLabel: 'EN' },
  { code: 'te-IN', label: 'Telugu (తెలుగు)', shortLabel: 'తె' },
  { code: 'hi-IN', label: 'Hindi (हिन्दी)', shortLabel: 'हि' },
  { code: 'ta-IN', label: 'Tamil (தமிழ்)', shortLabel: 'த' },
  { code: 'ml-IN', label: 'Malayalam (മലയാളം)', shortLabel: 'മ' },
  { code: 'kn-IN', label: 'Kannada (ಕನ್ನಡ)', shortLabel: 'ಕ' },
];

export interface ReferenceVisualPayload {
  url: string;
  title: string;
  source: string;
  license?: string;
  notice?: string;
  width?: number;
  height?: number;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: MessageRole;
  content: string;
  createdAt: string;
  attachments?: Attachment[];
  generatedImage?: GeneratedImagePayload;
  isGeneratingImage?: boolean;
  imagePrompt?: string;
  videoEditJob?: VideoEditJobPayload;
  multiBrainMeta?: MultiBrainMessageMeta;
  referenceVisuals?: ReferenceVisualPayload[];
  responseMood?: string;
  isStreaming?: boolean;
  error?: string;
}

export interface Conversation {
  id: string;
  ownerId: string;
  title: string;
  lastMessagePreview: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export type ResponseStyle = 'balanced' | 'concise' | 'detailed';

export type VoiceName = 'Zephyr' | 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Aoede';

export interface UserPreferences {
  displayName: string;
  responseStyle: ResponseStyle;
  customInstructions: string;
  voiceName: VoiceName;
}

export interface McpServerConfig {
  id: string;
  ownerId: string;
  name: string;
  url: string;
  createdAt: string;
  updatedAt: string;
}

export type McpProbeState =
  | { status: 'unchecked' }
  | { status: 'checking' }
  | { status: 'connected'; latencyMs: number; serverName?: string }
  | { status: 'error'; message: string };

export type AppView =
  | 'chat'
  | 'weather'
  | 'news'
  | 'markets';

export type SidebarSection =
  | 'history'
  | 'search'
  | 'sky'
  | 'account'
  | 'settings'
  | 'about';

export type LiveConnectionState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'muted'
  | 'ended'
  | 'error';

export interface ConfirmDialogState {
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void | Promise<void>;
}

export interface GmailSummary {
  id: string;
  subject: string;
  from: string;
  date: string;
  snippet: string;
}

export interface CalendarEventSummary {
  id: string;
  summary: string;
  start: string;
  end: string;
  location?: string;
}

export interface DriveFileSummary {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  webViewLink?: string;
}

export interface TaskItemSummary {
  id: string;
  title: string;
  status: string;
  due?: string;
  listTitle?: string;
}

export interface ContactSummary {
  id: string;
  name: string;
  email?: string;
  phone?: string;
}

export type WorkspacePluginId =
  | 'gmail'
  | 'calendar'
  | 'drive'
  | 'docs'
  | 'sheets'
  | 'tasks'
  | 'contacts';

export interface PluginPreviewLine {
  id: string;
  primary: string;
  secondary?: string;
}

export interface WorkspacePluginView {
  id: WorkspacePluginId;
  name: string;
  description: string;
  connectedLabel: string;
  connected: boolean;
  busy: boolean;
  error: string | null;
  emptyText: string;
  items: PluginPreviewLine[];
}

export const VOICE_OPTIONS: Array<{ id: VoiceName; label: string; tone: string }> = [
  { id: 'Zephyr', label: 'Zephyr', tone: 'Warm and articulate' },
  { id: 'Aoede', label: 'Aoede', tone: 'Calm and resonant' },
  { id: 'Kore', label: 'Kore', tone: 'Crisp and poised' },
  { id: 'Puck', label: 'Puck', tone: 'Bright and conversational' },
  { id: 'Charon', label: 'Charon', tone: 'Deep and measured' },
  { id: 'Fenrir', label: 'Fenrir', tone: 'Focused and grounded' },
];

export const DEFAULT_PREFERENCES: UserPreferences = {
  displayName: 'Guest',
  responseStyle: 'balanced',
  customInstructions: '',
  voiceName: 'Zephyr',
};
