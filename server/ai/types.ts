export type ProviderId = 'claude' | 'openai' | 'gemini';

export type ProviderHealth =
  | 'healthy'
  | 'degraded'
  | 'cooldown'
  | 'exhausted'
  | 'invalid_key'
  | 'permission_error'
  | 'unsupported_model'
  | 'unconfigured'
  | 'disabled';

export type ProviderErrorKind =
  | 'invalid_key'
  | 'permission_error'
  | 'unsupported_model'
  | 'billing_exhausted'
  | 'rate_limit'
  | 'transient'
  | 'timeout'
  | 'network'
  | 'bad_request'
  | 'unknown';

export interface ModelOption {
  id: string;
  label: string;
  inputCostPer1M: number;
  outputCostPer1M: number;
  supportsVision: boolean;
  supportsPdf: boolean;
}

export interface ProviderDefinition {
  id: ProviderId;
  displayName: string;
  envVar: string;
  modelEnvVar: string;
  baseUrl: string;
  defaultModel: string;
  optional: boolean;
  models: ModelOption[];
}

export interface IncomingAttachment {
  name: string;
  mimeType: string;
  data: string;
}

export interface UnifiedChatMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: IncomingAttachment[];
}

export interface RouterChatRequest {
  messages: UnifiedChatMessage[];
  systemInstruction: string;
  responseStyle: 'balanced' | 'concise' | 'detailed';
  signal?: AbortSignal;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderConfigState {
  id: ProviderId;
  enabled: boolean;
  priority: number;
  model: string;
  spendingLimitUsd: number | null;
}

export interface ProviderErrorLogEntry {
  id: string;
  timestamp: string;
  providerId: ProviderId;
  model: string;
  kind: ProviderErrorKind;
  status: number | null;
  message: string;
}

export interface ProviderMetricsState {
  requestCount: number;
  successCount: number;
  failureCount: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  lastErrorKind: ProviderErrorKind | null;
  consecutiveFailures: number;
  cooldownUntil: string | null;
  rateLimitUntil: string | null;
  lastProbeAt: string | null;
  lastProbeOk: boolean | null;
  health: ProviderHealth;
  quotaAlert: string | null;
}

export interface AdminProviderView {
  id: ProviderId;
  displayName: string;
  envVar: string;
  modelEnvVar: string;
  configured: boolean;
  maskedKey: string | null;
  credentialSource: 'env' | 'runtime_memory' | 'none';
  optional: boolean;
  enabled: boolean;
  priority: number;
  model: string;
  models: ModelOption[];
  spendingLimitUsd: number | null;
  metrics: ProviderMetricsState;
}

export interface RouterAdminSnapshot {
  autoSwitch: boolean;
  activeProviderId: ProviderId | null;
  lastSwitchAt: string | null;
  lastSwitchReason: string | null;
  healthCheckIntervalMinutes: number;
  lastHealthCheckAt: string | null;
  providers: AdminProviderView[];
  alerts: Array<{
    providerId: ProviderId;
    displayName: string;
    kind:
      | 'exhausted'
      | 'invalid_key'
      | 'permission_error'
      | 'unsupported_model'
      | 'spending_limit';
    message: string;
  }>;
  errorLogs: ProviderErrorLogEntry[];
  updatedAt: string;
}

export class ProviderRequestError extends Error {
  readonly status?: number;
  readonly kind: ProviderErrorKind;
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    opts: { status?: number; kind: ProviderErrorKind; retryAfterMs?: number },
  ) {
    super(message);
    this.name = 'ProviderRequestError';
    this.status = opts.status;
    this.kind = opts.kind;
    this.retryAfterMs = opts.retryAfterMs;
  }
}

export const PROVIDER_DEFINITIONS: Record<ProviderId, ProviderDefinition> = {
  claude: {
    id: 'claude',
    displayName: 'Anthropic Claude',
    envVar: 'ANTHROPIC_API_KEY',
    modelEnvVar: 'CLAUDE_MODEL',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-5-6',
    optional: false,
    models: [
      {
        id: 'claude-sonnet-5-6',
        label: 'Claude Sonnet 5.6 (Default)',
        inputCostPer1M: 3.0,
        outputCostPer1M: 15.0,
        supportsVision: true,
        supportsPdf: true,
      },
      {
        id: 'claude-opus-5-6',
        label: 'Claude Opus 5.6',
        inputCostPer1M: 15.0,
        outputCostPer1M: 75.0,
        supportsVision: true,
        supportsPdf: true,
      },
      {
        id: 'claude-haiku-5-5',
        label: 'Claude Haiku 5.5 (Fast)',
        inputCostPer1M: 0.8,
        outputCostPer1M: 4.0,
        supportsVision: true,
        supportsPdf: true,
      },
      {
        id: 'claude-sonnet-4-6',
        label: 'Claude Sonnet 4.6 (Previous)',
        inputCostPer1M: 3.0,
        outputCostPer1M: 15.0,
        supportsVision: true,
        supportsPdf: true,
      },
    ],
  },
  openai: {
    id: 'openai',
    displayName: 'OpenAI (ChatGPT)',
    envVar: 'OPENAI_API_KEY',
    modelEnvVar: 'OPENAI_MODEL',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6.2-sol',
    optional: false,
    models: [
      {
        id: 'gpt-6.2-sol',
        label: 'GPT-6.2 Sol (Default)',
        inputCostPer1M: 2.0,
        outputCostPer1M: 10.0,
        supportsVision: true,
        supportsPdf: false,
      },
      {
        id: 'gpt-6.3-astra',
        label: 'GPT-6.3 Astra (Flagship)',
        inputCostPer1M: 8.0,
        outputCostPer1M: 40.0,
        supportsVision: true,
        supportsPdf: false,
      },
      {
        id: 'gpt-6-luna',
        label: 'GPT-6 Luna (Fast / Low-cost)',
        inputCostPer1M: 0.1,
        outputCostPer1M: 0.5,
        supportsVision: true,
        supportsPdf: false,
      },
      {
        id: 'gpt-5.4',
        label: 'GPT-5.4 (Previous)',
        inputCostPer1M: 2.5,
        outputCostPer1M: 15.0,
        supportsVision: true,
        supportsPdf: false,
      },
    ],
  },
  gemini: {
    id: 'gemini',
    displayName: 'Google Gemini',
    envVar: 'GEMINI_API_KEY',
    modelEnvVar: 'GEMINI_MODEL',
    baseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-3.5-flash-lite',
    optional: false,
    models: [
      {
        id: 'gemini-3.5-flash-lite',
        label: 'Gemini 3.5 Flash-Lite (Default)',
        inputCostPer1M: 0.1,
        outputCostPer1M: 0.4,
        supportsVision: true,
        supportsPdf: true,
      },
      {
        id: 'gemini-3.5-flash',
        label: 'Gemini 3.5 Flash',
        inputCostPer1M: 0.3,
        outputCostPer1M: 2.5,
        supportsVision: true,
        supportsPdf: true,
      },
      {
        id: 'gemini-2.5-pro',
        label: 'Gemini 2.5 Pro',
        inputCostPer1M: 1.25,
        outputCostPer1M: 10.0,
        supportsVision: true,
        supportsPdf: true,
      },
    ],
  },
};

export const DEFAULT_PROVIDER_ORDER: ProviderId[] = ['claude', 'openai', 'gemini'];

export const ALL_PROVIDER_IDS: ProviderId[] = [...DEFAULT_PROVIDER_ORDER];

export function isValidProviderId(value: string): value is ProviderId {
  return value in PROVIDER_DEFINITIONS;
}

export function isConfigurationErrorKind(kind: ProviderErrorKind | null): boolean {
  return kind === 'invalid_key' || kind === 'permission_error' || kind === 'unsupported_model';
}
