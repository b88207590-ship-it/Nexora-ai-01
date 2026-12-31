import { DEFAULT_ADAPTERS, type ProviderAdapter } from './adapters.ts';
import {
  ProviderRegistryState,
  classifyProviderError,
  isTransientRetryableKind,
  sanitizeNexoraPublicError,
  shouldFailoverOnError,
} from './routerState.ts';
import {
  PROVIDER_DEFINITIONS,
  ProviderRequestError,
  type ProviderId,
  type RouterChatRequest,
} from './types.ts';
import {
  hasImageAttachments,
  isModelVisionCapable,
} from '../vision/visualResponseEngine.ts';

export interface RouteStreamCallbacks {
  onDelta: (text: string) => void;
}

export interface RouteStreamOutcome {
  ok: true;
  providerId: ProviderId;
  model: string;
  attempted: ProviderId[];
  failedOver: boolean;
}

export interface RouteStreamFailure {
  ok: false;
  code: 'all_unavailable' | 'stream_interrupted' | 'aborted';
  message: string;
  canRetry: boolean;
  attempted: ProviderId[];
}

export interface RecoveryCheckResult {
  checked: Array<{
    providerId: ProviderId;
    ok: boolean;
    restoredAsActive?: boolean;
    detail?: string;
    error?: string;
  }>;
  checkedAt: string;
}

/**
 * Centralized NEXORA AI Multi-Provider Auto Router.
 * - Default priority: 1. Anthropic Claude -> 2. OpenAI (ChatGPT) -> 3. Google Gemini.
 * - Automatically fails over on quota/billing exhaustion, rate limits, invalid keys,
 *   permission errors, unsupported models, HTTP 5xx, network errors, or timeouts BEFORE
 *   any output bytes reach the user.
 * - Performs one safe retry across transiently-failed providers if all candidates fail
 *   on transient/network/timeout errors (never retries config errors or billing exhaustion).
 * - Automatically recovers and restores higher-priority providers after confirmed probes
 *   while honoring an anti-flapping dwell window.
 * - NEVER duplicates output if a stream breaks mid-response.
 */
export class MultiBrainRouter {
  readonly state: ProviderRegistryState;
  private readonly adapters: Record<ProviderId, ProviderAdapter>;
  private recoveryTimer: ReturnType<typeof setInterval> | null = null;
  private recoveryInFlight = false;

  constructor(
    state = new ProviderRegistryState(),
    adapters: Record<ProviderId, ProviderAdapter> = DEFAULT_ADAPTERS,
  ) {
    this.state = state;
    this.adapters = adapters;
  }

  async routeChatStream(
    request: RouterChatRequest,
    callbacks: RouteStreamCallbacks,
  ): Promise<RouteStreamOutcome | RouteStreamFailure> {
    const requiresVision = hasImageAttachments(request.messages);
    const allCandidates = this.state.getCandidateOrder();
    const candidates = requiresVision
      ? allCandidates.filter((providerId) => {
          const cfg = this.state.getConfig(providerId);
          const modelMeta = PROVIDER_DEFINITIONS[providerId].models.find((m) => m.id === cfg.model);
          return isModelVisionCapable(providerId, cfg.model, modelMeta?.supportsVision);
        })
      : allCandidates;
    const attempted: ProviderId[] = [];
    const transientFailures: ProviderId[] = [];

    if (candidates.length === 0) {
      return {
        ok: false,
        code: 'all_unavailable',
        canRetry: true,
        attempted,
        message: requiresVision
          ? "I couldn't analyze that image properly. Could you try uploading it again?"
          : "I'm having a little trouble responding. Please try again in a moment. 😊",
      };
    }

    const attemptProvider = async (
      providerId: ProviderId,
      isRetryPass: boolean,
    ): Promise<
      | { status: 'success'; outcome: RouteStreamOutcome }
      | { status: 'abort' }
      | { status: 'interrupted' }
      | { status: 'stop'; message: string }
      | { status: 'continue'; transient: boolean }
    > => {
      if (request.signal?.aborted) {
        return { status: 'abort' };
      }

      const config = this.state.getConfig(providerId);
      const apiKey = this.state.getApiKey(providerId);
      if (!apiKey) return { status: 'continue', transient: false };

      const adapter = this.adapters[providerId];
      if (!adapter) return { status: 'continue', transient: false };

      const previousActive = this.state.getActiveProviderId();
      attempted.push(providerId);
      let hasEmittedDelta = false;

      try {
        const result = await adapter.streamChat(
          {
            apiKey,
            model: config.model,
            request,
          },
          {
            onDelta: (chunk) => {
              if (!chunk) return;
              hasEmittedDelta = true;
              callbacks.onDelta(chunk);
            },
          },
        );

        const switchReason = isRetryPass
          ? `Recovered via retry on ${PROVIDER_DEFINITIONS[providerId].displayName}`
          : previousActive && previousActive !== providerId
            ? `Switched from ${PROVIDER_DEFINITIONS[previousActive].displayName} to ${PROVIDER_DEFINITIONS[providerId].displayName}`
            : `Serving on ${PROVIDER_DEFINITIONS[providerId].displayName}`;

        this.state.recordSuccess(providerId, config.model, result.usage, Date.now(), switchReason);

        return {
          status: 'success',
          outcome: {
            ok: true,
            providerId,
            model: config.model,
            attempted,
            failedOver: attempted.length > 1,
          },
        };
      } catch (err) {
        if (request.signal?.aborted) {
          return { status: 'abort' };
        }

        const providerErr =
          err instanceof ProviderRequestError
            ? err
            : new ProviderRequestError(err instanceof Error ? err.message : String(err), {
                kind: classifyProviderError(
                  undefined,
                  err instanceof Error ? err.message : String(err),
                ),
              });

        this.state.recordFailure(
          providerId,
          providerErr.kind,
          providerErr.message,
          providerErr.retryAfterMs,
          Date.now(),
          providerErr.status,
        );

        // CRITICAL: Never silently retry and duplicate content if bytes already reached the client
        if (hasEmittedDelta) {
          return { status: 'interrupted' };
        }

        if (!this.state.getAutoSwitch() || !shouldFailoverOnError(providerErr.kind)) {
          return { status: 'stop', message: sanitizeNexoraPublicError(providerErr.message) };
        }

        return {
          status: 'continue',
          transient: isTransientRetryableKind(providerErr.kind),
        };
      }
    };

    for (const providerId of candidates) {
      const res = await attemptProvider(providerId, false);
      if (res.status === 'success') return res.outcome;
      if (res.status === 'abort') {
        return {
          ok: false,
          code: 'aborted',
          canRetry: false,
          attempted,
          message: 'Response stopped.',
        };
      }
      if (res.status === 'interrupted') {
        return {
          ok: false,
          code: 'stream_interrupted',
          canRetry: true,
          attempted,
          message:
            "I lost track halfway through that reply. Please tap Retry and I'll try again! 😊",
        };
      }
      if (res.status === 'stop') {
        return {
          ok: false,
          code: 'all_unavailable',
          canRetry: true,
          attempted,
          message: res.message,
        };
      }
      if (res.transient) {
        transientFailures.push(providerId);
      }
    }

    // If all candidates including Gemini failed with transient/network/timeout errors,
    // allow one single fast retry pass on the first eligible transiently-failed provider
    // (never retrying 401/403/404 config errors or exhausted billing).
    if (this.state.getAutoSwitch() && transientFailures.length > 0 && !request.signal?.aborted) {
      for (const retryId of transientFailures) {
        const res = await attemptProvider(retryId, true);
        if (res.status === 'success') return res.outcome;
        if (res.status === 'abort') {
          return {
            ok: false,
            code: 'aborted',
            canRetry: false,
            attempted,
            message: 'Response stopped.',
          };
        }
        if (res.status === 'interrupted') {
          return {
            ok: false,
            code: 'stream_interrupted',
            canRetry: true,
            attempted,
            message:
              "I lost track halfway through that reply. Please tap Retry and I'll try again! 😊",
          };
        }
      }
    }

    return {
      ok: false,
      code: 'all_unavailable',
      canRetry: true,
      attempted,
      message: "I'm having a little trouble responding. Please try again in a moment. 😊",
    };
  }

  async testProvider(providerId: ProviderId) {
    const apiKey = this.state.getApiKey(providerId);
    const config = this.state.getConfig(providerId);
    const def = PROVIDER_DEFINITIONS[providerId];
    if (!apiKey) {
      return {
        ok: false as const,
        error: `No API key configured. Set ${def.envVar} in server secrets.`,
      };
    }

    const adapter = this.adapters[providerId];
    const outcome = await adapter.testConnection({ apiKey, model: config.model });
    if (outcome.ok) {
      const recovery = this.state.recordProbeSuccess(providerId);
      return { ...outcome, restoredAsActive: recovery.restoredAsActive };
    }

    this.state.recordProbeFailure(providerId, outcome.kind, outcome.error, outcome.status);
    return {
      ok: false as const,
      error: outcome.error,
      kind: outcome.kind,
      status: outcome.status,
    };
  }

  /**
   * Probes only providers eligible for automatic recovery (cooldown/exhausted/degraded whose
   * cooldown elapsed) unless `forceAll` is true. Never wastes calls on healthy, disabled,
   * unconfigured, or 401/403/404 configuration-error providers during background runs.
   */
  async runRecoveryHealthChecks(forceAll = false, nowMs = Date.now()): Promise<RecoveryCheckResult> {
    if (this.recoveryInFlight) {
      return { checked: [], checkedAt: new Date(nowMs).toISOString() };
    }
    this.recoveryInFlight = true;
    const checked: RecoveryCheckResult['checked'] = [];
    try {
      const targets = this.state.getRecoverableProvidersForProbe(nowMs, forceAll);
      for (const providerId of targets) {
        const apiKey = this.state.getApiKey(providerId);
        if (!apiKey) continue;
        const cfg = this.state.getConfig(providerId);
        const adapter = this.adapters[providerId];
        if (!adapter) continue;

        const outcome = await adapter.testConnection({ apiKey, model: cfg.model });
        if (outcome.ok) {
          const { restoredAsActive } = this.state.recordProbeSuccess(providerId, nowMs);
          checked.push({
            providerId,
            ok: true,
            restoredAsActive,
            detail: outcome.detail,
          });
        } else {
          this.state.recordProbeFailure(
            providerId,
            outcome.kind,
            outcome.error,
            outcome.status,
            undefined,
            nowMs,
          );
          checked.push({
            providerId,
            ok: false,
            error: outcome.error,
          });
        }
      }
      this.state.markHealthCheckRun(nowMs);
      return { checked, checkedAt: new Date(nowMs).toISOString() };
    } finally {
      this.recoveryInFlight = false;
    }
  }

  startBackgroundRecoveryScheduler(intervalMs = 5 * 60 * 1000): void {
    if (this.recoveryTimer) return;
    const safeInterval = Math.max(60_000, intervalMs);
    this.recoveryTimer = setInterval(() => {
      void this.runRecoveryHealthChecks(false);
    }, safeInterval);
    // Do not prevent clean Node process shutdown
    this.recoveryTimer.unref?.();
  }

  stopBackgroundRecoveryScheduler(): void {
    if (this.recoveryTimer) {
      clearInterval(this.recoveryTimer);
      this.recoveryTimer = null;
    }
  }
}

export const sharedRouter = new MultiBrainRouter();
