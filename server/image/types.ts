export type ImageProviderId = 'gemini' | 'huggingface' | 'pollinations' | 'openai' | 'compatible';

export type ImageAspectRatio = '1:1' | '16:9' | '9:16' | '4:3' | '3:4';

export type ImageQualityId = 'standard' | 'hd' | 'ultra';

export type ImageStyleId =
  | 'photorealistic'
  | 'cinematic'
  | '3d'
  | 'anime'
  | 'portrait'
  | 'product'
  | 'logo'
  | 'illustration'
  | 'watercolor'
  | 'poster';

export type ImageMode = 'generate' | 'edit' | 'variation' | 'enhance' | 'remove_bg';

export type ImageErrorKind =
  | 'quota_zero'
  | 'quota_exhausted'
  | 'rate_limit'
  | 'auth_error'
  | 'model_unavailable'
  | 'safety_blocked'
  | 'timeout'
  | 'invalid_request'
  | 'budget_limit'
  | 'paid_permission_required'
  | 'duplicate_request'
  | 'unconfigured'
  | 'upstream_error';

export interface ImageModelSpec {
  id: string;
  label: string;
  tier: 'standard' | 'hd' | 'pro';
  requiresPaidKey: boolean;
  estimatedCostUsd: number;
  supportsEdit: boolean;
  supportsBgRemoval?: boolean;
  maxSizeLabel: '1K' | '2K' | '4K';
}

export interface ImageProviderConfig {
  id: ImageProviderId;
  displayName: string;
  envVar: string;
  modelEnvVar: string;
  enabled: boolean;
  freeFirstEligible: boolean;
  priority: number;
  model: string;
  models: ImageModelSpec[];
}

export interface ImageQuotaInfo {
  remainingRequests: number | null;
  limitRequests: number | null;
  resetAt: string | null;
  source: 'provider_header' | 'observed_api_response' | 'unknown' | 'unavailable';
}

export interface ImageProviderRuntimeState {
  quotaZeroUntilMs: number;
  cooldownUntilMs: number;
  lastError: string | null;
  lastErrorKind: ImageErrorKind | null;
  lastErrorAt: string | null;
  lastSuccessAt: string | null;
  lastQuotaInfo: ImageQuotaInfo;
}

export interface ImageUsageCounters {
  dayKey: string;
  generatedToday: number;
  totalGenerated: number;
  estimatedSpendUsdToday: number;
  totalEstimatedSpendUsd: number;
}

export interface ImageGenerationRequest {
  prompt: string;
  rawPrompt?: string;
  style: ImageStyleId;
  aspectRatio: ImageAspectRatio;
  quality: ImageQualityId;
  mode: ImageMode;
  variations: number;
  provider?: ImageProviderId;
  model?: string;
  allowPaidModel?: boolean;
  userKey?: string;
  referenceImage?: {
    data: string;
    mimeType: string;
  };
  signal?: AbortSignal;
}

export interface GeneratedImageArtifact {
  data: string; // base64 without data URL prefix
  mimeType: string;
  width: number;
  height: number;
  provider: ImageProviderId;
  model: string;
  aspectRatio: ImageAspectRatio;
  quality: ImageQualityId;
  style: ImageStyleId;
  mode: ImageMode;
}

export interface ClassifiedImageError {
  kind: ImageErrorKind;
  httpStatus: number;
  retryable: boolean;
  needsPaidKey: boolean;
  message: string;
}

export interface StoredImageRecord {
  id: string;
  user_id: string;
  image_url: string;
  storage_path: string;
  prompt: string;
  provider: ImageProviderId;
  model: string;
  style: ImageStyleId;
  aspect_ratio: ImageAspectRatio;
  width: number;
  height: number;
  quality: ImageQualityId;
  mode: ImageMode;
  status: 'completed' | 'failed' | 'pending';
  error_message?: string | null;
  created_at: string;
}

export interface PublicImageProviderView {
  id: ImageProviderId;
  displayName: string;
  configured: boolean;
  enabled: boolean;
  freeFirstEligible: boolean;
  priority: number;
  model: string;
  models: ImageModelSpec[];
  status: 'ready' | 'available' | 'needs_paid_key' | 'cooldown' | 'unconfigured' | 'disabled' | 'error' | 'unknown';
  needsPaidKey: boolean;
  lastError: string | null;
  quotaInfo: ImageQuotaInfo;
}

export interface PublicImageStatus {
  activeProvider: ImageProviderId;
  activeModel: string;
  allowPaidFallback: boolean;
  dailyGenerationLimit: number | null;
  spendingLimitUsd: number | null;
  remainingToday: number | null;
  backgroundRemovalAvailable: boolean;
  usage: ImageUsageCounters;
  storageConfigured: boolean;
  providers: PublicImageProviderView[];
}

export interface AdminImageConfigSnapshot extends PublicImageStatus {
  checkedAt: string;
}
