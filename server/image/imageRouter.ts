import crypto from 'node:crypto';
import {
  classifyImageError,
  DEFAULT_IMAGE_MODELS,
  estimateImageUnitCostUsd,
  evaluateImageLimits,
  isTeluguText,
  sanitizeImageModelId,
} from './imageEngine.ts';
import { DEFAULT_IMAGE_ADAPTERS, type ImageProviderAdapter } from './imageProviders.ts';
import type {
  AdminImageConfigSnapshot,
  ClassifiedImageError,
  GeneratedImageArtifact,
  ImageGenerationRequest,
  ImageProviderConfig,
  ImageProviderId,
  ImageProviderRuntimeState,
  ImageQuotaInfo,
  ImageUsageCounters,
  PublicImageProviderView,
  PublicImageStatus,
} from './types.ts';

const ZERO_QUOTA_COOLDOWN_MS = 5 * 60 * 1000;
const TRANSIENT_COOLDOWN_MS = 30 * 1000;
const AUTH_ERROR_COOLDOWN_MS = 10 * 60 * 1000;
const TRANSIENT_RETRY_DELAY_MS = 700;
const DUPLICATE_WINDOW_MS = 15_000;
const BURST_WINDOW_MS = 60_000;
const BURST_MAX_REQUESTS = 8;

const ALL_PROVIDER_IDS: ImageProviderId[] = ['gemini', 'huggingface', 'pollinations', 'openai', 'compatible'];

function getUtcDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function unknownQuota(): ImageQuotaInfo {
  return { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' };
}

function parseOptionalPositiveNumber(raw: string | undefined): number | null {
  if (!raw || !raw.trim()) return null;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function isValidImageProviderId(raw: unknown): raw is ImageProviderId {
  return (
    raw === 'gemini' ||
    raw === 'huggingface' ||
    raw === 'pollinations' ||
    raw === 'openai' ||
    raw === 'compatible'
  );
}

export class ImageGenerationRouter {
  private readonly adapters: Record<ImageProviderId, ImageProviderAdapter>;
  private readonly configs: Record<ImageProviderId, ImageProviderConfig>;
  private readonly runtime: Record<ImageProviderId, ImageProviderRuntimeState>;
  private readonly recentRequestHashes = new Map<string, number>();
  private readonly recentUserHits = new Map<string, number[]>();
  private activeProvider: ImageProviderId;
  private allowPaidFallback = false;
  private dailyGenerationLimit: number | null;
  private spendingLimitUsd: number | null;
  private usage: ImageUsageCounters;

  constructor(adapters: Record<ImageProviderId, ImageProviderAdapter> = DEFAULT_IMAGE_ADAPTERS) {
    this.adapters = adapters;

    const envProvider = (process.env.NEXORA_IMAGE_PROVIDER || 'gemini').trim().toLowerCase();
    this.activeProvider = isValidImageProviderId(envProvider) ? envProvider : 'gemini';

    // NEVER invent a default daily free allowance (like 5). Leave null unless explicitly configured.
    this.dailyGenerationLimit = parseOptionalPositiveNumber(process.env.NEXORA_IMAGE_DAILY_LIMIT);
    this.spendingLimitUsd = parseOptionalPositiveNumber(process.env.NEXORA_IMAGE_SPENDING_LIMIT_USD);

    this.configs = {
      gemini: {
        id: 'gemini',
        displayName: 'NEXORA Studio (Primary)',
        envVar: 'GEMINI_API_KEY',
        modelEnvVar: 'GEMINI_IMAGE_MODEL',
        enabled: true,
        freeFirstEligible: true,
        priority: 1,
        model: sanitizeImageModelId(process.env.GEMINI_IMAGE_MODEL, 'gemini'),
        models: DEFAULT_IMAGE_MODELS.gemini,
      },
      huggingface: {
        id: 'huggingface',
        displayName: 'NEXORA Studio (Fallback)',
        envVar: 'HF_TOKEN',
        modelEnvVar: 'HF_IMAGE_MODEL',
        enabled: true,
        freeFirstEligible: true,
        priority: 2,
        model: sanitizeImageModelId(process.env.HF_IMAGE_MODEL, 'huggingface'),
        models: DEFAULT_IMAGE_MODELS.huggingface,
      },
      pollinations: {
        id: 'pollinations',
        displayName: 'NEXORA Free Image',
        envVar: '',
        modelEnvVar: '',
        enabled: true,
        freeFirstEligible: true,
        priority: 3,
        model: 'default-free',
        models: DEFAULT_IMAGE_MODELS.pollinations,
      },
      openai: {
        id: 'openai',
        displayName: 'OpenAI (Paid Opt-In)',
        envVar: 'OPENAI_API_KEY',
        modelEnvVar: 'OPENAI_IMAGE_MODEL',
        enabled: false,
        freeFirstEligible: false,
        priority: 4,
        model: sanitizeImageModelId(process.env.OPENAI_IMAGE_MODEL, 'openai'),
        models: DEFAULT_IMAGE_MODELS.openai,
      },
      compatible: {
        id: 'compatible',
        displayName: 'Compatible Provider',
        envVar: 'COMPATIBLE_IMAGE_API_KEY',
        modelEnvVar: 'COMPATIBLE_IMAGE_MODEL',
        enabled: false,
        freeFirstEligible: false,
        priority: 5,
        model: sanitizeImageModelId(process.env.COMPATIBLE_IMAGE_MODEL, 'compatible'),
        models: DEFAULT_IMAGE_MODELS.compatible,
      },
    };

    const makeRuntime = (): ImageProviderRuntimeState => ({
      quotaZeroUntilMs: 0,
      cooldownUntilMs: 0,
      lastError: null,
      lastErrorKind: null,
      lastErrorAt: null,
      lastSuccessAt: null,
      lastQuotaInfo: unknownQuota(),
    });
    this.runtime = {
      gemini: makeRuntime(),
      huggingface: makeRuntime(),
      pollinations: makeRuntime(),
      openai: makeRuntime(),
      compatible: makeRuntime(),
    };

    this.usage = {
      dayKey: getUtcDayKey(),
      generatedToday: 0,
      totalGenerated: 0,
      estimatedSpendUsdToday: 0,
      totalEstimatedSpendUsd: 0,
    };
  }

  private rolloverDayIfNeeded(): void {
    const today = getUtcDayKey();
    if (this.usage.dayKey !== today) {
      this.usage.dayKey = today;
      this.usage.generatedToday = 0;
      this.usage.estimatedSpendUsdToday = 0;
    }
  }

  private pruneGuards(now: number): void {
    for (const [hash, ts] of this.recentRequestHashes) {
      if (now - ts > DUPLICATE_WINDOW_MS) this.recentRequestHashes.delete(hash);
    }
    for (const [key, list] of this.recentUserHits) {
      const kept = list.filter((ts) => now - ts < BURST_WINDOW_MS);
      if (kept.length === 0) this.recentUserHits.delete(key);
      else this.recentUserHits.set(key, kept);
    }
  }

  getRemainingToday(): number | null {
    this.rolloverDayIfNeeded();
    if (this.dailyGenerationLimit === null) return null;
    return Math.max(0, this.dailyGenerationLimit - this.usage.generatedToday);
  }

  getPublicStatus(storageConfigured: boolean): PublicImageStatus {
    this.rolloverDayIfNeeded();
    const now = Date.now();
    const providers: PublicImageProviderView[] = ALL_PROVIDER_IDS.map((id) => {
      const cfg = this.configs[id];
      const rt = this.runtime[id];
      const configured = this.adapters[id].isConfigured();
      let status: PublicImageProviderView['status'] = 'unknown';
      if (!cfg.enabled) status = 'disabled';
      else if (!configured) status = 'unconfigured';
      else if (rt.quotaZeroUntilMs > now) status = 'needs_paid_key';
      else if (rt.cooldownUntilMs > now) status = 'cooldown';
      else if (rt.lastErrorKind === 'auth_error' || rt.lastErrorKind === 'model_unavailable') status = 'error';
      else if (rt.lastSuccessAt) status = 'available';

      return {
        id,
        displayName: cfg.displayName,
        configured,
        enabled: cfg.enabled,
        freeFirstEligible: cfg.freeFirstEligible,
        priority: cfg.priority,
        model: sanitizeImageModelId(cfg.model, id),
        models: cfg.models,
        status,
        needsPaidKey: rt.quotaZeroUntilMs > now || rt.lastErrorKind === 'quota_zero',
        lastError: rt.lastError,
        quotaInfo: rt.lastQuotaInfo,
      };
    });

    const activeCfg = this.configs[this.activeProvider];
    const bgRemovalAvailable =
      this.configs.huggingface.enabled && this.adapters.huggingface.isConfigured();

    return {
      activeProvider: this.activeProvider,
      activeModel: sanitizeImageModelId(activeCfg.model, this.activeProvider),
      allowPaidFallback: this.allowPaidFallback,
      dailyGenerationLimit: this.dailyGenerationLimit,
      spendingLimitUsd: this.spendingLimitUsd,
      remainingToday: this.getRemainingToday(),
      backgroundRemovalAvailable: bgRemovalAvailable,
      usage: { ...this.usage },
      storageConfigured,
      providers,
    };
  }

  getAdminSnapshot(storageConfigured: boolean): AdminImageConfigSnapshot {
    return {
      ...this.getPublicStatus(storageConfigured),
      checkedAt: new Date().toISOString(),
    };
  }

  updateAdminConfig(patch: {
    activeProvider?: unknown;
    allowPaidFallback?: unknown;
    dailyGenerationLimit?: unknown;
    spendingLimitUsd?: unknown;
    provider?: {
      id?: unknown;
      enabled?: unknown;
      model?: unknown;
      priority?: unknown;
      freeFirstEligible?: unknown;
    };
  }): void {
    if (isValidImageProviderId(patch.activeProvider)) {
      this.activeProvider = patch.activeProvider;
    }
    if (typeof patch.allowPaidFallback === 'boolean') {
      this.allowPaidFallback = patch.allowPaidFallback;
    }
    if (patch.dailyGenerationLimit === null) {
      this.dailyGenerationLimit = null;
    } else if (
      typeof patch.dailyGenerationLimit === 'number' &&
      Number.isFinite(patch.dailyGenerationLimit) &&
      patch.dailyGenerationLimit >= 0
    ) {
      this.dailyGenerationLimit =
        patch.dailyGenerationLimit === 0 ? null : Math.floor(patch.dailyGenerationLimit);
    }
    if (patch.spendingLimitUsd === null) {
      this.spendingLimitUsd = null;
    } else if (
      typeof patch.spendingLimitUsd === 'number' &&
      Number.isFinite(patch.spendingLimitUsd) &&
      patch.spendingLimitUsd >= 0
    ) {
      this.spendingLimitUsd =
        patch.spendingLimitUsd === 0 ? null : Number(patch.spendingLimitUsd.toFixed(2));
    }

    if (patch.provider && isValidImageProviderId(patch.provider.id)) {
      const id = patch.provider.id;
      if (typeof patch.provider.enabled === 'boolean') {
        this.configs[id].enabled = patch.provider.enabled;
      }
      if (typeof patch.provider.freeFirstEligible === 'boolean') {
        this.configs[id].freeFirstEligible = patch.provider.freeFirstEligible;
      }
      if (
        typeof patch.provider.priority === 'number' &&
        Number.isFinite(patch.provider.priority) &&
        patch.provider.priority >= 1 &&
        patch.provider.priority <= 100
      ) {
        this.configs[id].priority = Math.floor(patch.provider.priority);
      }
      if (typeof patch.provider.model === 'string' && patch.provider.model.trim()) {
        this.configs[id].model = sanitizeImageModelId(patch.provider.model, id);
        this.runtime[id].quotaZeroUntilMs = 0;
        this.runtime[id].cooldownUntilMs = 0;
        this.runtime[id].lastError = null;
        this.runtime[id].lastErrorKind = null;
      }
    }
  }

  resetCooldown(providerId?: ImageProviderId): void {
    const targets: ImageProviderId[] = providerId ? [providerId] : ALL_PROVIDER_IDS;
    for (const id of targets) {
      this.runtime[id].quotaZeroUntilMs = 0;
      this.runtime[id].cooldownUntilMs = 0;
      this.runtime[id].lastError = null;
      this.runtime[id].lastErrorKind = null;
    }
  }

  async generateImages(request: ImageGenerationRequest): Promise<
    | {
        ok: true;
        images: GeneratedImageArtifact[];
        provider: ImageProviderId;
        model: string;
        estimatedCostUsd: number;
        quotaInfo: ImageQuotaInfo;
        remainingToday: number | null;
        dailyLimit: number | null;
      }
    | {
        ok: false;
        error: ClassifiedImageError;
        remainingToday: number | null;
        dailyLimit: number | null;
      }
  > {
    this.rolloverDayIfNeeded();
    const now = Date.now();
    this.pruneGuards(now);
    const teluguPrompt = isTeluguText(request.rawPrompt || request.prompt);

    if (request.mode === 'remove_bg' && !request.referenceImage) {
      return {
        ok: false,
        error: {
          kind: 'invalid_request',
          httpStatus: 400,
          retryable: false,
          needsPaidKey: false,
          message: 'Please upload a reference image first to remove its background.',
        },
        remainingToday: this.getRemainingToday(),
        dailyLimit: this.dailyGenerationLimit,
      };
    }

    // Per-user burst rate limit
    const userKey = (request.userKey || 'anon').slice(0, 80);
    const userHits = this.recentUserHits.get(userKey) || [];
    if (userHits.length >= BURST_MAX_REQUESTS) {
      return {
        ok: false,
        error: {
          kind: 'rate_limit',
          httpStatus: 429,
          retryable: true,
          needsPaidKey: false,
          message: 'Too many image requests in a short time. Please wait a moment and try again.',
        },
        remainingToday: this.getRemainingToday(),
        dailyLimit: this.dailyGenerationLimit,
      };
    }

    // Duplicate-request prevention inside short window (avoids double-charges/double-quota burn)
    const reqHash = crypto
      .createHash('sha256')
      .update(
        `${userKey}|${request.mode}|${request.aspectRatio}|${request.style}|${request.quality}|${request.variations}|${(request.rawPrompt || request.prompt).trim().toLowerCase()}`,
      )
      .digest('hex');
    const prevHashTs = this.recentRequestHashes.get(reqHash);
    if (prevHashTs && now - prevHashTs < DUPLICATE_WINDOW_MS) {
      return {
        ok: false,
        error: {
          kind: 'duplicate_request',
          httpStatus: 429,
          retryable: false,
          needsPaidKey: false,
          message: 'Duplicate request detected. Please wait a few seconds before sending the same prompt again.',
        },
        remainingToday: this.getRemainingToday(),
        dailyLimit: this.dailyGenerationLimit,
      };
    }

    const requestedProvider = isValidImageProviderId(request.provider) ? request.provider : null;
    const initialProviderId = requestedProvider || this.activeProvider;
    const initialModel = request.model
      ? sanitizeImageModelId(request.model, initialProviderId)
      : sanitizeImageModelId(this.configs[initialProviderId].model, initialProviderId);

    const isUpgradeToPaid =
      initialProviderId === 'gemini' &&
      (!request.model || sanitizeImageModelId(request.model, 'gemini') === 'gemini-3.1-flash-lite-image') &&
      (request.quality === 'hd' || request.quality === 'ultra') &&
      initialModel === 'gemini-3.1-flash-lite-image';

    const checkModelSpec =
      this.configs[initialProviderId].models.find(
        (m) => m.id === (isUpgradeToPaid ? 'gemini-nano-banana-3' : initialModel),
      ) || {
        id: initialModel,
        label: initialModel,
        tier: 'standard' as const,
        requiresPaidKey: !this.configs[initialProviderId].freeFirstEligible,
        estimatedCostUsd: estimateImageUnitCostUsd(initialProviderId, initialModel, request.quality),
        supportsEdit: true,
        maxSizeLabel: '1K' as const,
      };

    const limitCheck = evaluateImageLimits({
      model: checkModelSpec,
      requestedCount: request.variations,
      estimatedUnitCostUsd: estimateImageUnitCostUsd(
        initialProviderId,
        checkModelSpec.id,
        request.quality,
      ),
      generatedToday: this.usage.generatedToday,
      estimatedSpendUsdToday: this.usage.estimatedSpendUsdToday,
      dailyGenerationLimit: this.dailyGenerationLimit,
      spendingLimitUsd: this.spendingLimitUsd,
      allowPaidModel: Boolean(request.allowPaidModel || this.allowPaidFallback),
      isUpgradeToPaid,
      isTelugu: teluguPrompt,
    });

    if (!limitCheck.allowed) {
      return {
        ok: false,
        error: {
          kind: limitCheck.kind,
          httpStatus: limitCheck.status,
          retryable: false,
          needsPaidKey: limitCheck.kind === 'paid_permission_required',
          message: limitCheck.message,
        },
        remainingToday: this.getRemainingToday(),
        dailyLimit: this.dailyGenerationLimit,
      };
    }

    // Build free-first ordered candidate list:
    // - Background removal requires a compatible configured provider (huggingface RMBG).
    // - If user explicitly selected a provider: honor it only if enabled/configured (never silently switch to a paid provider!).
    // - Otherwise sort eligible free-first enabled & configured providers by priority.
    let candidates: ImageProviderId[];
    if (request.mode === 'remove_bg') {
      candidates =
        this.configs.huggingface.enabled && this.adapters.huggingface.isConfigured()
          ? ['huggingface']
          : [];
    } else if (requestedProvider) {
      const reqCfg = this.configs[requestedProvider];
      if (!reqCfg.freeFirstEligible && !request.allowPaidModel && !this.allowPaidFallback) {
        return {
          ok: false,
          error: {
            kind: 'paid_permission_required',
            httpStatus: 403,
            retryable: false,
            needsPaidKey: true,
            message:
              'This provider is not marked as free-first. Confirm paid provider usage explicitly before calling it.',
          },
          remainingToday: this.getRemainingToday(),
          dailyLimit: this.dailyGenerationLimit,
        };
      }
      candidates = [requestedProvider];
    } else {
      const freeEligible = ALL_PROVIDER_IDS.filter((id) => {
        if (!this.configs[id].enabled || !this.configs[id].freeFirstEligible) return false;
        if (!this.adapters[id].isConfigured()) return false;
        // Keyless free fallback supports text-to-image only (skip when user uploaded a photo to edit)
        if (id === 'pollinations' && request.referenceImage && request.mode === 'edit') return false;
        return true;
      }).sort((a, b) => this.configs[a].priority - this.configs[b].priority);
      candidates = freeEligible;
    }

    if (candidates.length === 0) {
      const msg =
        request.mode === 'remove_bg'
          ? 'Background removal is unavailable because no compatible provider (HF_TOKEN) is configured.'
          : teluguPrompt
            ? 'ప్రస్తుతం ఏ ఫ్రీ-ఫస్ట్ ఇమేజ్ ప్రొవైడర్ కాన్ఫిగర్ కాలేదు. దయచేసి Supabase Secrets లేదా Settings > Secrets లో GEMINI_API_KEY లేదా HF_TOKEN యాడ్ చేయండి.'
            : 'No free-first image provider is currently configured. Add GEMINI_API_KEY or HF_TOKEN in Settings > Secrets.';
      return {
        ok: false,
        error: {
          kind: 'unconfigured',
          httpStatus: 503,
          retryable: false,
          needsPaidKey: false,
          message: msg,
        },
        remainingToday: this.getRemainingToday(),
        dailyLimit: this.dailyGenerationLimit,
      };
    }

    // Track burst hit and duplicate hash now that request passed pre-flight checks
    this.recentUserHits.set(userKey, [...userHits, now]);
    this.recentRequestHashes.set(reqHash, now);

    const timeoutMs = request.quality === 'ultra' ? 75_000 : request.quality === 'hd' ? 60_000 : 45_000;
    const count = Math.min(4, Math.max(1, request.variations));
    const allErrors: ClassifiedImageError[] = [];

    for (const providerId of candidates) {
      const cfg = this.configs[providerId];
      const rt = this.runtime[providerId];
      const adapter = this.adapters[providerId];

      if (!cfg.enabled) {
        allErrors.push({
          kind: 'unconfigured',
          httpStatus: 503,
          retryable: false,
          needsPaidKey: false,
          message: `${cfg.displayName} is disabled by configuration.`,
        });
        continue;
      }

      if (!adapter.isConfigured()) {
        allErrors.push({
          kind: 'unconfigured',
          httpStatus: 503,
          retryable: false,
          needsPaidKey: false,
          message: `${cfg.displayName} is not configured (${cfg.envVar} missing).`,
        });
        continue;
      }

      // Skip providers currently in cooldown / zero-quota circuit breaker
      if (rt.quotaZeroUntilMs > now) {
        allErrors.push({
          kind: 'quota_zero',
          httpStatus: 429,
          retryable: false,
          needsPaidKey: true,
          message:
            rt.lastError ||
            'Free quota is currently exhausted (0 quota observed) for this provider account.',
        });
        continue;
      }
      if (rt.cooldownUntilMs > now && rt.lastErrorKind === 'auth_error') {
        allErrors.push({
          kind: 'auth_error',
          httpStatus: 401,
          retryable: false,
          needsPaidKey: false,
          message: rt.lastError || 'Provider API key was rejected.',
        });
        continue;
      }

      // Model candidate list for this provider (fallback to another compatible model on 404)
      const primaryModel =
        requestedProvider === providerId && request.model
          ? sanitizeImageModelId(request.model, providerId)
          : sanitizeImageModelId(cfg.model, providerId);

      let modelCandidates: string[] = [primaryModel];
      if (request.mode === 'remove_bg' && providerId === 'huggingface') {
        modelCandidates = ['briaai/RMBG-1.4'];
      } else if (
        providerId === 'gemini' &&
        isUpgradeToPaid &&
        Boolean(request.allowPaidModel || this.allowPaidFallback)
      ) {
        modelCandidates = ['gemini-nano-banana-3', primaryModel];
      } else if (providerId === 'huggingface') {
        const alt = cfg.models
          .filter((m) => !m.supportsBgRemoval && m.id !== primaryModel)
          .map((m) => m.id);
        modelCandidates = [primaryModel, ...alt];
      }

      for (const selectedModel of modelCandidates) {
        const collected: GeneratedImageArtifact[] = [];
        let latestQuota: ImageQuotaInfo = unknownQuota();
        let modelError: ClassifiedImageError | null = null;
        const effectiveCount = providerId === 'pollinations' ? 1 : count;

        for (let i = 0; i < effectiveCount; i++) {
          let attempt = 0;
          let succeeded = false;
          while (attempt < 2 && !succeeded) {
            attempt++;
            try {
              const result = await adapter.generate({
                request: { ...request, variations: effectiveCount },
                model: selectedModel,
                timeoutMs,
                variationIndex: i,
              });
              collected.push(...result.images);
              if (result.quotaInfo.source === 'provider_header') {
                latestQuota = result.quotaInfo;
                rt.lastQuotaInfo = result.quotaInfo;
              } else {
                rt.lastQuotaInfo = {
                  remainingRequests: null,
                  limitRequests: null,
                  resetAt: null,
                  source: 'observed_api_response',
                };
              }
              rt.lastSuccessAt = new Date().toISOString();
              rt.lastError = null;
              rt.lastErrorKind = null;
              rt.quotaZeroUntilMs = 0;
              rt.cooldownUntilMs = 0;
              succeeded = true;
            } catch (err) {
              const classified = classifyImageError(err);
              modelError = classified;
              rt.lastError = classified.message;
              rt.lastErrorKind = classified.kind;
              rt.lastErrorAt = new Date().toISOString();
              rt.lastQuotaInfo = {
                remainingRequests: null,
                limitRequests: null,
                resetAt: null,
                source: 'observed_api_response',
              };

              if (classified.kind === 'quota_zero') {
                rt.quotaZeroUntilMs = Date.now() + ZERO_QUOTA_COOLDOWN_MS;
                break;
              }
              if (classified.kind === 'auth_error') {
                rt.cooldownUntilMs = Date.now() + AUTH_ERROR_COOLDOWN_MS;
                break;
              }
              if (!classified.retryable || attempt >= 2 || request.signal?.aborted) {
                if (classified.kind === 'rate_limit') {
                  rt.cooldownUntilMs = Date.now() + TRANSIENT_COOLDOWN_MS;
                }
                break;
              }
              await new Promise((r) => setTimeout(r, TRANSIENT_RETRY_DELAY_MS));
            }
          }

          if (!succeeded && (collected.length === 0 || (modelError && !modelError.retryable))) {
            break;
          }
        }

        if (collected.length > 0) {
          const unitCost = estimateImageUnitCostUsd(providerId, selectedModel, request.quality);
          const totalCost = Number((unitCost * collected.length).toFixed(4));
          this.usage.generatedToday += collected.length;
          this.usage.totalGenerated += collected.length;
          this.usage.estimatedSpendUsdToday = Number(
            (this.usage.estimatedSpendUsdToday + totalCost).toFixed(4),
          );
          this.usage.totalEstimatedSpendUsd = Number(
            (this.usage.totalEstimatedSpendUsd + totalCost).toFixed(4),
          );

          return {
            ok: true,
            images: collected,
            provider: providerId,
            model: selectedModel,
            estimatedCostUsd: totalCost,
            quotaInfo: latestQuota,
            remainingToday: this.getRemainingToday(),
            dailyLimit: this.dailyGenerationLimit,
          };
        }

        if (modelError) {
          allErrors.push(modelError);
          if (
            modelError.kind === 'safety_blocked' ||
            modelError.kind === 'invalid_request' ||
            request.signal?.aborted
          ) {
            return {
              ok: false,
              error: modelError,
              remainingToday: this.getRemainingToday(),
              dailyLimit: this.dailyGenerationLimit,
            };
          }
          // Only try another model within the same provider on 404 model_unavailable
          if (modelError.kind !== 'model_unavailable') {
            break;
          }
        }
      }
    }

    const quotaErr = allErrors.find((e) => e.kind === 'quota_zero' || e.kind === 'quota_exhausted');
    const rateErr = allErrors.find((e) => e.kind === 'rate_limit');
    const chosen = rateErr || quotaErr || allErrors[allErrors.length - 1] || {
      kind: 'upstream_error' as const,
      httpStatus: 503,
      retryable: false,
      needsPaidKey: false,
      message: 'All configured free-first image providers are currently unavailable.',
    };

    const message =
      teluguPrompt && chosen.kind === 'rate_limit'
        ? 'ఉచిత ఇమేజ్ జనరేటర్ కాసేపు కూల్‌డౌన్‌లో ఉంది (45 సెకన్లకు ఒక ఇమేజ్). దయచేసి కొన్ని సెకన్లు ఆగి మళ్లీ ప్రయత్నించండి.'
        : teluguPrompt && (chosen.kind === 'quota_zero' || chosen.kind === 'quota_exhausted' || chosen.kind === 'auth_error')
          ? 'ప్రస్తుతం కాన్ఫిగర్ చేసిన ఫ్రీ-ఫస్ట్ ఇమేజ్ ప్రొవైడర్లకు ఉచిత కోటా లేదు లేదా కీ చెల్లదు. Settings > Secrets లో చెల్లుబాటు అయ్యే GEMINI_API_KEY (బిల్లింగ్/కోటాతో) లేదా HF_TOKEN యాడ్ చేయండి.'
          : chosen.message;

    return {
      ok: false,
      error: { ...chosen, message },
      remainingToday: this.getRemainingToday(),
      dailyLimit: this.dailyGenerationLimit,
    };
  }
}

export const sharedImageRouter = new ImageGenerationRouter();
