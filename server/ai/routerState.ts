import {
  DEFAULT_PROVIDER_ORDER,
  PROVIDER_DEFINITIONS,
  isConfigurationErrorKind,
  type AdminProviderView,
  type ProviderConfigState,
  type ProviderErrorKind,
  type ProviderErrorLogEntry,
  type ProviderId,
  type ProviderMetricsState,
  type RouterAdminSnapshot,
  type TokenUsage,
} from './types.ts';

const MAX_ERROR_LOGS = 30;
const DEFAULT_MIN_RESTORE_DWELL_MS = 60_000;
const DEFAULT_HEALTH_CHECK_INTERVAL_MINUTES = 5;

export function redactSecrets(input: string): string {
  return input
    .replace(/AIza[0-9A-Za-z\-_*]+/g, '[redacted]')
    .replace(/sk-(?:ant-|proj-)?[0-9A-Za-z\-_*]{8,}/g, '[redacted]')
    .replace(/Bearer\s+[0-9A-Za-z\-_.*]+/gi, 'Bearer [redacted]')
    .replace(/x-api-key[:=]\s*[^\s,;]+/gi, 'x-api-key: [redacted]')
    .slice(0, 260);
}

/** Strips accidental surrounding quotes, newlines/whitespace, or leading "Bearer " from env secrets. */
export function normalizeProviderApiKey(raw: string | undefined | null): string {
  if (!raw) return '';
  let key = String(raw).trim();
  for (let i = 0; i < 2; i++) {
    if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
      key = key.slice(1, -1).trim();
    }
    if (/^bearer\s+/i.test(key)) {
      key = key.replace(/^bearer\s+/i, '').trim();
    }
  }
  // Remove embedded CR/LF/tabs or stray spaces introduced during paste
  return key.replace(/\s+/g, '');
}

/** Returns a safe masked preview of an API key (last 4 chars only, never the prefix or full secret). */
export function maskApiKey(raw: string | undefined | null): string | null {
  const key = normalizeProviderApiKey(raw);
  if (!key) return null;
  if (key.length < 8) return '••••••••';
  return `••••${key.slice(-4)}`;
}

export function sanitizeNexoraPublicError(raw: unknown): string {
  const text = raw instanceof Error ? raw.message : String(raw ?? '');
  if (!text) return "I'm having a little trouble responding. Please try again in a moment. 😊";
  if (
    /api[_\s-]?key|unauthorized|authentication|permission|forbidden|billing|credit|quota|rate[_\s-]?limit|429|401|402|403|404|500|502|503|504|529|http\s*\d{3}|econn|enotfound|fetch failed|network|socket|timeout|timed out|supabase|pollinations|hugging\s*face|cloudflare|vertex|provider|edge function|settings\s*>\s*secrets|could not respond right now|cloud is not responding/i.test(
      text,
    )
  ) {
    if (/image|vision|analyze\s+that\s+image/i.test(text)) {
      return "I couldn't analyze that image properly. Could you try uploading it again?";
    }
    if (/fetch failed|econn|enotfound|network|socket|reach|timeout|timed out/i.test(text)) {
      return "Your message couldn't be processed right now. Please try again.";
    }
    return "I'm having a little trouble responding. Please try again in a moment. 😊";
  }
  return redactSecrets(text)
    .replace(
      /\b(openai|chatgpt|gpt-?\d[\w.\-]*|anthropic|claude[\w.\-]*|gemini[\w.\-]*|google\s*ai|google|vertex|supabase|pollinations|hugging\s*face|huggingface|cloudflare|hf_token)\b/gi,
      'NEXORA AI',
    )
    .slice(0, 220);
}

export function parseRetryAfterMs(headerValue: string | null | undefined): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, 10 * 60 * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(delta, 10 * 60 * 1000);
  }
  return undefined;
}

export function classifyProviderError(
  status: number | undefined,
  rawMessage: string,
): ProviderErrorKind {
  const msg = rawMessage.toLowerCase();

  // Explicit billing/quota exhaustion must be recognized before generic 403/429 rules
  if (
    status === 402 ||
    /insufficient[_\s-]?quota|credit balance|exceeded your current quota|billing[_\s-]?hard[_\s-]?limit|billing[_\s-]?not[_\s-]?active|payment[_\s-]?required|quota exceeded.*per day|free_tier.*limit:\s*0|limit:\s*0|out of credits|no credits/i.test(
      msg,
    )
  ) {
    return 'billing_exhausted';
  }

  // Unsupported / deprecated / nonexistent model errors
  if (
    status === 404 ||
    /model[_\s-]?not[_\s-]?found|unknown model|unsupported model|model .* does not exist|not a valid model|deprecated model/i.test(
      msg,
    )
  ) {
    return 'unsupported_model';
  }

  // HTTP 401 — invalid/missing API key (configuration error, NOT quota exhaustion)
  if (
    status === 401 ||
    /api[_\s-]?key[_\s-]?(invalid|expired|missing|not valid)|invalid[_\s-]?api[_\s-]?key|incorrect api key|authentication[_\s-]?error|unauthorized/i.test(
      msg,
    )
  ) {
    return 'invalid_key';
  }

  // HTTP 403 — permission/scope/access denied (configuration error, NOT quota exhaustion)
  if (
    status === 403 ||
    /permission[_\s-]?denied|forbidden|access denied|not authorized|insufficient permissions|organization.*disabled/i.test(
      msg,
    )
  ) {
    return 'permission_error';
  }

  // Recoverable rate limits
  if (
    status === 429 ||
    /rate[_\s-]?limit|too many requests|resource_exhausted|requests per minute|tokens per minute/i.test(
      msg,
    )
  ) {
    return 'rate_limit';
  }

  if (status === 400 || status === 422) {
    return 'bad_request';
  }

  if (status === 500 || status === 502 || status === 503 || status === 504 || status === 529) {
    return 'transient';
  }

  if (/timeout|timed out|aborted|etimedout/i.test(msg)) {
    return 'timeout';
  }

  if (/fetch failed|econnrefused|econnreset|enotfound|network|socket hang up/i.test(msg)) {
    return 'network';
  }

  return 'unknown';
}

export function shouldFailoverOnError(kind: ProviderErrorKind): boolean {
  return (
    kind === 'invalid_key' ||
    kind === 'permission_error' ||
    kind === 'unsupported_model' ||
    kind === 'billing_exhausted' ||
    kind === 'rate_limit' ||
    kind === 'transient' ||
    kind === 'timeout' ||
    kind === 'network' ||
    kind === 'bad_request' ||
    kind === 'unknown'
  );
}

export function isTransientRetryableKind(kind: ProviderErrorKind): boolean {
  return kind === 'transient' || kind === 'timeout' || kind === 'network';
}

export function computeCooldownMs(
  kind: ProviderErrorKind,
  consecutiveFailures: number,
  retryAfterMs?: number,
): number {
  const exponent = Math.max(0, Math.min(consecutiveFailures - 1, 5));
  switch (kind) {
    case 'invalid_key':
    case 'permission_error':
    case 'unsupported_model':
      // Long pause — admin must fix credentials/permissions/model (no background auto-probe)
      return 60 * 60 * 1000;
    case 'billing_exhausted':
      return 60 * 60 * 1000; // 60 minutes before checking if credits were replenished
    case 'rate_limit': {
      const base = Math.min(15_000 * 2 ** exponent, 5 * 60 * 1000);
      return retryAfterMs ? Math.max(retryAfterMs, base) : base;
    }
    case 'transient':
    case 'timeout':
    case 'network':
      return Math.min(10_000 * 2 ** exponent, 2 * 60 * 1000);
    case 'bad_request':
      return 0; // Do not cool down provider on single malformed/unsupported-modality request
    case 'unknown':
    default:
      return Math.min(10_000 * 2 ** exponent, 60 * 1000);
  }
}

export function estimateTokensFromText(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function calculateEstimatedCostUsd(
  providerId: ProviderId,
  modelId: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const def = PROVIDER_DEFINITIONS[providerId];
  const model = def.models.find((m) => m.id === modelId) || def.models[0];
  const inputCost = (Math.max(0, inputTokens) / 1_000_000) * model.inputCostPer1M;
  const outputCost = (Math.max(0, outputTokens) / 1_000_000) * model.outputCostPer1M;
  return Number((inputCost + outputCost).toFixed(6));
}

function resolveDefaultModel(id: ProviderId): string {
  const def = PROVIDER_DEFINITIONS[id];
  const envOverride = (process.env[def.modelEnvVar] || '').trim();
  if (envOverride && def.models.some((m) => m.id === envOverride)) {
    return envOverride;
  }
  return def.defaultModel;
}

function createInitialMetrics(): ProviderMetricsState {
  return {
    requestCount: 0,
    successCount: 0,
    failureCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    estimatedCostUsd: 0,
    lastSuccessAt: null,
    lastErrorAt: null,
    lastError: null,
    lastErrorKind: null,
    consecutiveFailures: 0,
    cooldownUntil: null,
    rateLimitUntil: null,
    lastProbeAt: null,
    lastProbeOk: null,
    health: 'healthy',
    quotaAlert: null,
  };
}

export interface RegistryOptions {
  minRestoreDwellMs?: number;
  healthCheckIntervalMinutes?: number;
}

export class ProviderRegistryState {
  private autoSwitch = true;
  private configs = new Map<ProviderId, ProviderConfigState>();
  private metrics = new Map<ProviderId, ProviderMetricsState>();
  // Ephemeral in-memory credential overrides set by verified admin (never persisted or echoed)
  private memoryKeys = new Map<ProviderId, string>();
  private errorLogs: ProviderErrorLogEntry[] = [];
  private activeProviderId: ProviderId | null = null;
  private lastSwitchAt: string | null = null;
  private lastSwitchReason: string | null = null;
  private lastHealthCheckAt: string | null = null;
  private readonly minRestoreDwellMs: number;
  private readonly healthCheckIntervalMinutes: number;
  private logCounter = 0;
  private updatedAt = new Date().toISOString();

  constructor(options?: RegistryOptions) {
    this.minRestoreDwellMs =
      typeof options?.minRestoreDwellMs === 'number' && options.minRestoreDwellMs >= 0
        ? options.minRestoreDwellMs
        : DEFAULT_MIN_RESTORE_DWELL_MS;
    this.healthCheckIntervalMinutes =
      typeof options?.healthCheckIntervalMinutes === 'number' &&
      options.healthCheckIntervalMinutes >= 1
        ? Math.floor(options.healthCheckIntervalMinutes)
        : DEFAULT_HEALTH_CHECK_INTERVAL_MINUTES;

    DEFAULT_PROVIDER_ORDER.forEach((id, idx) => {
      this.configs.set(id, {
        id,
        enabled: true,
        priority: idx + 1,
        model: resolveDefaultModel(id),
        spendingLimitUsd: null,
      });
      this.metrics.set(id, createInitialMetrics());
    });
  }

  getAutoSwitch(): boolean {
    return this.autoSwitch;
  }

  setAutoSwitch(enabled: boolean): void {
    this.autoSwitch = Boolean(enabled);
    this.touch();
  }

  getConfig(id: ProviderId): ProviderConfigState {
    const cfg = this.configs.get(id);
    if (!cfg) {
      throw new Error(`Unknown provider: ${id}`);
    }
    return { ...cfg };
  }

  updateConfig(
    id: ProviderId,
    patch: Partial<Pick<ProviderConfigState, 'enabled' | 'priority' | 'model' | 'spendingLimitUsd'>>,
  ): ProviderConfigState {
    const current = this.getConfig(id);
    const def = PROVIDER_DEFINITIONS[id];
    const modelChanged =
      typeof patch.model === 'string' &&
      patch.model !== current.model &&
      def.models.some((m) => m.id === patch.model);

    const next: ProviderConfigState = {
      ...current,
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
      priority:
        typeof patch.priority === 'number' && Number.isFinite(patch.priority)
          ? Math.max(1, Math.min(20, Math.floor(patch.priority)))
          : current.priority,
      model: modelChanged ? (patch.model as string) : current.model,
      spendingLimitUsd:
        patch.spendingLimitUsd === null
          ? null
          : typeof patch.spendingLimitUsd === 'number' &&
              Number.isFinite(patch.spendingLimitUsd) &&
              patch.spendingLimitUsd >= 0
            ? Number(patch.spendingLimitUsd.toFixed(4))
            : current.spendingLimitUsd,
    };
    this.configs.set(id, next);

    // Changing model clears an unsupported_model error so admin can test immediately
    if (modelChanged) {
      const m = this.metrics.get(id);
      if (m && m.lastErrorKind === 'unsupported_model') {
        this.resetErrorState(id);
      }
    }
    if (!next.enabled && this.activeProviderId === id) {
      this.activeProviderId = this.getHighestPriorityHealthyId(Date.now());
      this.lastSwitchAt = new Date().toISOString();
      this.lastSwitchReason = `${def.displayName} disabled by admin`;
    }
    this.touch();
    return { ...next };
  }

  setPriorityOrder(order: ProviderId[]): void {
    const seen = new Set<ProviderId>();
    const clean: ProviderId[] = [];
    for (const id of order) {
      if (this.configs.has(id) && !seen.has(id)) {
        seen.add(id);
        clean.push(id);
      }
    }
    for (const id of DEFAULT_PROVIDER_ORDER) {
      if (!seen.has(id)) clean.push(id);
    }
    clean.forEach((id, idx) => {
      const cfg = this.configs.get(id)!;
      this.configs.set(id, { ...cfg, priority: idx + 1 });
    });
    this.touch();
  }

  /** Stores an admin-supplied credential ONLY in server process memory. Never written to disk/DB/logs. */
  setMemoryKey(id: ProviderId, key: string): void {
    const trimmed = normalizeProviderApiKey(key);
    if (!trimmed) {
      this.memoryKeys.delete(id);
    } else {
      this.memoryKeys.set(id, trimmed);
    }
    this.resetErrorState(id);
    this.touch();
  }

  /** Removes an ephemeral runtime key override without touching server env secrets. */
  removeMemoryKey(id: ProviderId): { removedMemoryKey: boolean; envKeyStillPresent: boolean } {
    const removedMemoryKey = this.memoryKeys.delete(id);
    const envVar = PROVIDER_DEFINITIONS[id].envVar;
    const envKeyStillPresent = normalizeProviderApiKey(process.env[envVar]).length > 0;
    this.resetErrorState(id);
    this.touch();
    return { removedMemoryKey, envKeyStillPresent };
  }

  private resetErrorState(id: ProviderId): void {
    const m = this.metrics.get(id);
    if (!m) return;
    m.cooldownUntil = null;
    m.rateLimitUntil = null;
    m.consecutiveFailures = 0;
    m.lastErrorKind = null;
    m.lastError = null;
    m.quotaAlert = null;
    m.health = 'healthy';
  }

  getApiKey(id: ProviderId): string {
    const memKey = this.memoryKeys.get(id);
    if (memKey) return normalizeProviderApiKey(memKey);
    const envVar = PROVIDER_DEFINITIONS[id].envVar;
    return normalizeProviderApiKey(process.env[envVar]);
  }

  getCredentialSource(id: ProviderId): 'env' | 'runtime_memory' | 'none' {
    if (this.memoryKeys.get(id)) return 'runtime_memory';
    const envVar = PROVIDER_DEFINITIONS[id].envVar;
    return normalizeProviderApiKey(process.env[envVar]) ? 'env' : 'none';
  }

  isConfigured(id: ProviderId): boolean {
    return this.getApiKey(id).length > 0;
  }

  isInCooldown(id: ProviderId, nowMs = Date.now()): boolean {
    const m = this.metrics.get(id);
    if (!m?.cooldownUntil) return false;
    const untilMs = Date.parse(m.cooldownUntil);
    if (!Number.isFinite(untilMs)) return false;
    return untilMs > nowMs;
  }

  isOverSpendingLimit(id: ProviderId): boolean {
    const cfg = this.configs.get(id);
    const m = this.metrics.get(id);
    if (!cfg || !m || cfg.spendingLimitUsd === null) return false;
    return m.estimatedCostUsd >= cfg.spendingLimitUsd;
  }

  getEffectiveHealth(id: ProviderId, nowMs = Date.now()): ProviderMetricsState['health'] {
    const cfg = this.configs.get(id)!;
    const m = this.metrics.get(id)!;
    if (!cfg.enabled) return 'disabled';
    if (!this.isConfigured(id)) return 'unconfigured';
    if (m.lastErrorKind === 'invalid_key') return 'invalid_key';
    if (m.lastErrorKind === 'permission_error') return 'permission_error';
    if (m.lastErrorKind === 'unsupported_model') return 'unsupported_model';
    if (this.isInCooldown(id, nowMs)) {
      if (m.lastErrorKind === 'billing_exhausted') return 'exhausted';
      return 'cooldown';
    }
    if (m.lastErrorKind === 'billing_exhausted') return 'exhausted';
    if (m.consecutiveFailures > 0) return 'degraded';
    return 'healthy';
  }

  private getOrderedConfiguredIds(): ProviderId[] {
    return Array.from(this.configs.values())
      .sort((a, b) => a.priority - b.priority)
      .filter((cfg) => cfg.enabled && this.isConfigured(cfg.id))
      .map((cfg) => cfg.id);
  }

  private getHighestPriorityHealthyId(nowMs: number): ProviderId | null {
    for (const id of this.getOrderedConfiguredIds()) {
      if (this.isOverSpendingLimit(id)) continue;
      const health = this.getEffectiveHealth(id, nowMs);
      if (health === 'healthy') return id;
    }
    return null;
  }

  getActiveProviderId(nowMs = Date.now()): ProviderId | null {
    if (this.activeProviderId) {
      const cfg = this.configs.get(this.activeProviderId);
      const health = this.getEffectiveHealth(this.activeProviderId, nowMs);
      if (
        cfg?.enabled &&
        this.isConfigured(this.activeProviderId) &&
        !this.isOverSpendingLimit(this.activeProviderId) &&
        (health === 'healthy' || health === 'degraded')
      ) {
        return this.activeProviderId;
      }
    }
    return this.getHighestPriorityHealthyId(nowMs);
  }

  /**
   * Returns ordered candidate providers for a live request.
   * Respects anti-flapping dwell window: if a lower-priority provider is currently
   * active and healthy, and the last switch was within `minRestoreDwellMs`, keep it
   * first so traffic does not ping-pong back and forth.
   */
  getCandidateOrder(nowMs = Date.now()): ProviderId[] {
    const ordered = this.getOrderedConfiguredIds()
      .filter((id) => !this.isOverSpendingLimit(id))
      .filter((id) => {
        const m = this.metrics.get(id)!;
        // Never send live traffic automatically to providers with hard config errors
        if (isConfigurationErrorKind(m.lastErrorKind)) return false;
        return !this.isInCooldown(id, nowMs);
      });

    if (ordered.length > 1 && this.activeProviderId && ordered.includes(this.activeProviderId)) {
      const switchAtMs = this.lastSwitchAt ? Date.parse(this.lastSwitchAt) : 0;
      const dwellActive =
        Number.isFinite(switchAtMs) &&
        switchAtMs > 0 &&
        nowMs - switchAtMs < this.minRestoreDwellMs;
      if (dwellActive && ordered[0] !== this.activeProviderId) {
        // Keep current active provider at the head during anti-flapping dwell window
        const withoutActive = ordered.filter((id) => id !== this.activeProviderId);
        ordered.splice(0, ordered.length, this.activeProviderId, ...withoutActive);
      }
    }

    if (!this.autoSwitch && ordered.length > 1) {
      return [ordered[0]];
    }
    return ordered;
  }

  /**
   * Returns providers eligible for low-cost background recovery probes.
   * Only checks enabled, configured providers currently in cooldown/exhausted/degraded
   * whose cooldown has elapsed — never probes healthy, disabled, unconfigured, or
   * invalid_key/permission_error/unsupported_model providers.
   */
  getRecoverableProvidersForProbe(nowMs = Date.now(), forceAll = false): ProviderId[] {
    return this.getOrderedConfiguredIds().filter((id) => {
      const m = this.metrics.get(id)!;
      if (this.isOverSpendingLimit(id)) return false;
      if (forceAll) return true;
      if (isConfigurationErrorKind(m.lastErrorKind)) return false;
      const isRecovering =
        m.lastErrorKind === 'rate_limit' ||
        m.lastErrorKind === 'billing_exhausted' ||
        m.lastErrorKind === 'transient' ||
        m.lastErrorKind === 'timeout' ||
        m.lastErrorKind === 'network' ||
        m.lastErrorKind === 'unknown' ||
        m.consecutiveFailures > 0;
      if (!isRecovering) return false;
      // Only probe once cooldown has elapsed
      return !this.isInCooldown(id, nowMs);
    });
  }

  private pushErrorLog(
    id: ProviderId,
    model: string,
    kind: ProviderErrorKind,
    status: number | undefined,
    rawError: string,
    nowMs: number,
  ): void {
    this.logCounter += 1;
    const entry: ProviderErrorLogEntry = {
      id: `err-${nowMs}-${this.logCounter}`,
      timestamp: new Date(nowMs).toISOString(),
      providerId: id,
      model,
      kind,
      status: typeof status === 'number' ? status : null,
      message: redactSecrets(rawError),
    };
    this.errorLogs.unshift(entry);
    if (this.errorLogs.length > MAX_ERROR_LOGS) {
      this.errorLogs.length = MAX_ERROR_LOGS;
    }
  }

  recordSwitch(fromId: ProviderId | null, toId: ProviderId, reason: string, nowMs = Date.now()): void {
    if (this.activeProviderId === toId && fromId === toId) return;
    this.activeProviderId = toId;
    this.lastSwitchAt = new Date(nowMs).toISOString();
    this.lastSwitchReason = reason.slice(0, 180);
    this.touch();
  }

  recordSuccess(
    id: ProviderId,
    modelId: string,
    usage: TokenUsage,
    nowMs = Date.now(),
    switchReason?: string,
  ): void {
    const m = this.metrics.get(id);
    if (!m) return;
    const previousActive = this.activeProviderId;
    const cost = calculateEstimatedCostUsd(id, modelId, usage.inputTokens, usage.outputTokens);
    m.requestCount += 1;
    m.successCount += 1;
    m.inputTokens += Math.max(0, Math.round(usage.inputTokens));
    m.outputTokens += Math.max(0, Math.round(usage.outputTokens));
    m.estimatedCostUsd = Number((m.estimatedCostUsd + cost).toFixed(6));
    m.lastSuccessAt = new Date(nowMs).toISOString();
    m.consecutiveFailures = 0;
    m.cooldownUntil = null;
    m.rateLimitUntil = null;
    m.lastErrorKind = null;
    m.lastError = null;
    m.quotaAlert = null;
    m.health = 'healthy';

    if (previousActive !== id) {
      const def = PROVIDER_DEFINITIONS[id];
      const reason =
        switchReason ||
        (previousActive
          ? `Switched from ${PROVIDER_DEFINITIONS[previousActive].displayName} to ${def.displayName}`
          : `Active on ${def.displayName}`);
      this.recordSwitch(previousActive, id, reason, nowMs);
    } else {
      this.touch();
    }
  }

  recordProbeSuccess(id: ProviderId, nowMs = Date.now()): { restoredAsActive: boolean } {
    const m = this.metrics.get(id);
    if (!m) return { restoredAsActive: false };

    const hadError =
      m.lastErrorKind !== null ||
      m.cooldownUntil !== null ||
      m.consecutiveFailures > 0;
    m.lastProbeAt = new Date(nowMs).toISOString();
    m.lastProbeOk = true;
    m.lastSuccessAt = m.lastProbeAt;
    m.consecutiveFailures = 0;
    m.cooldownUntil = null;
    m.rateLimitUntil = null;
    m.lastErrorKind = null;
    m.lastError = null;
    m.quotaAlert = null;
    m.health = 'healthy';

    let restoredAsActive = false;
    const currentActive = this.getActiveProviderId(nowMs);
    const probeCfg = this.getConfig(id);
    const activeCfg = currentActive ? this.getConfig(currentActive) : null;

    if (!currentActive || !activeCfg) {
      this.recordSwitch(null, id, `${PROVIDER_DEFINITIONS[id].displayName} recovered and restored`, nowMs);
      restoredAsActive = true;
    } else if (probeCfg.priority < activeCfg.priority) {
      const switchAtMs = this.lastSwitchAt ? Date.parse(this.lastSwitchAt) : 0;
      const dwellElapsed =
        !switchAtMs || !Number.isFinite(switchAtMs) || nowMs - switchAtMs >= this.minRestoreDwellMs;
      if (dwellElapsed || hadError) {
        if (dwellElapsed) {
          this.recordSwitch(
            currentActive,
            id,
            `${PROVIDER_DEFINITIONS[id].displayName} confirmed healthy and restored as primary`,
            nowMs,
          );
          restoredAsActive = true;
        }
      }
    }

    this.touch();
    return { restoredAsActive };
  }

  recordProbeFailure(
    id: ProviderId,
    kind: ProviderErrorKind,
    rawError: string,
    status?: number,
    retryAfterMs?: number,
    nowMs = Date.now(),
  ): void {
    const m = this.metrics.get(id);
    if (!m) return;
    m.lastProbeAt = new Date(nowMs).toISOString();
    m.lastProbeOk = false;
    this.recordFailure(id, kind, rawError, retryAfterMs, nowMs, status);
  }

  markHealthCheckRun(nowMs = Date.now()): void {
    this.lastHealthCheckAt = new Date(nowMs).toISOString();
    this.touch();
  }

  recordFailure(
    id: ProviderId,
    kind: ProviderErrorKind,
    rawError: string,
    retryAfterMs?: number,
    nowMs = Date.now(),
    status?: number,
  ): void {
    const m = this.metrics.get(id);
    if (!m) return;
    const cfg = this.configs.get(id)!;
    const def = PROVIDER_DEFINITIONS[id];

    m.requestCount += 1;
    m.failureCount += 1;
    m.lastErrorAt = new Date(nowMs).toISOString();
    m.lastErrorKind = kind;
    m.lastError = redactSecrets(rawError);

    this.pushErrorLog(id, cfg.model, kind, status, rawError, nowMs);

    if (kind !== 'bad_request') {
      m.consecutiveFailures += 1;
    }

    const cooldownMs = computeCooldownMs(kind, m.consecutiveFailures, retryAfterMs);
    if (cooldownMs > 0) {
      const untilIso = new Date(nowMs + cooldownMs).toISOString();
      m.cooldownUntil = untilIso;
      if (kind === 'rate_limit') {
        m.rateLimitUntil = untilIso;
      }
    }

    if (kind === 'billing_exhausted') {
      m.health = 'exhausted';
      m.quotaAlert = `${def.displayName} quota or billing credits appear exhausted.`;
    } else if (kind === 'invalid_key') {
      m.health = 'invalid_key';
      m.quotaAlert = `${def.displayName} API key was rejected (HTTP 401). Update ${def.envVar} — this is a configuration error, not quota.`;
    } else if (kind === 'permission_error') {
      m.health = 'permission_error';
      m.quotaAlert = `${def.displayName} denied access (HTTP 403). Check API key permissions for ${def.envVar}.`;
    } else if (kind === 'unsupported_model') {
      m.health = 'unsupported_model';
      m.quotaAlert = `${def.displayName} model "${cfg.model}" is unsupported or unavailable. Select a valid model.`;
    } else if (cooldownMs > 0) {
      m.health = 'cooldown';
    } else {
      m.health = 'degraded';
    }

    if (this.activeProviderId === id) {
      this.activeProviderId = this.getHighestPriorityHealthyId(nowMs);
    }
    this.touch();
  }

  clearCooldown(id: ProviderId): void {
    this.resetErrorState(id);
    this.touch();
  }

  getSnapshot(nowMs = Date.now()): RouterAdminSnapshot {
    const providers: AdminProviderView[] = Array.from(this.configs.values())
      .sort((a, b) => a.priority - b.priority)
      .map((cfg) => {
        const def = PROVIDER_DEFINITIONS[cfg.id];
        const m = this.metrics.get(cfg.id)!;
        const effectiveHealth = this.getEffectiveHealth(cfg.id, nowMs);
        const activeCooldown = this.isInCooldown(cfg.id, nowMs) ? m.cooldownUntil : null;
        const activeRateLimit =
          m.rateLimitUntil && Date.parse(m.rateLimitUntil) > nowMs ? m.rateLimitUntil : null;
        return {
          id: cfg.id,
          displayName: def.displayName,
          envVar: def.envVar,
          modelEnvVar: def.modelEnvVar,
          configured: this.isConfigured(cfg.id),
          maskedKey: maskApiKey(this.getApiKey(cfg.id)),
          credentialSource: this.getCredentialSource(cfg.id),
          optional: def.optional,
          enabled: cfg.enabled,
          priority: cfg.priority,
          model: cfg.model,
          models: def.models,
          spendingLimitUsd: cfg.spendingLimitUsd,
          metrics: {
            ...m,
            cooldownUntil: activeCooldown,
            rateLimitUntil: activeRateLimit,
            health: effectiveHealth,
          },
        };
      });

    const alerts: RouterAdminSnapshot['alerts'] = [];
    for (const p of providers) {
      if (p.metrics.health === 'exhausted') {
        alerts.push({
          providerId: p.id,
          displayName: p.displayName,
          kind: 'exhausted',
          message:
            p.metrics.quotaAlert || `${p.displayName} quota or billing credits appear exhausted.`,
        });
      } else if (p.metrics.health === 'invalid_key') {
        alerts.push({
          providerId: p.id,
          displayName: p.displayName,
          kind: 'invalid_key',
          message:
            p.metrics.quotaAlert ||
            `${p.displayName} API key is invalid (HTTP 401). Check ${p.envVar} in server secrets.`,
        });
      } else if (p.metrics.health === 'permission_error') {
        alerts.push({
          providerId: p.id,
          displayName: p.displayName,
          kind: 'permission_error',
          message:
            p.metrics.quotaAlert ||
            `${p.displayName} access denied (HTTP 403). Check permissions on ${p.envVar}.`,
        });
      } else if (p.metrics.health === 'unsupported_model') {
        alerts.push({
          providerId: p.id,
          displayName: p.displayName,
          kind: 'unsupported_model',
          message:
            p.metrics.quotaAlert ||
            `${p.displayName} model "${p.model}" is unsupported or unavailable.`,
        });
      }
      if (
        p.enabled &&
        p.spendingLimitUsd !== null &&
        p.metrics.estimatedCostUsd >= p.spendingLimitUsd
      ) {
        alerts.push({
          providerId: p.id,
          displayName: p.displayName,
          kind: 'spending_limit',
          message: `${p.displayName} reached its configured spending limit ($${p.spendingLimitUsd.toFixed(2)}).`,
        });
      }
    }

    return {
      autoSwitch: this.autoSwitch,
      activeProviderId: this.getActiveProviderId(nowMs),
      lastSwitchAt: this.lastSwitchAt,
      lastSwitchReason: this.lastSwitchReason,
      healthCheckIntervalMinutes: this.healthCheckIntervalMinutes,
      lastHealthCheckAt: this.lastHealthCheckAt,
      providers,
      alerts,
      errorLogs: [...this.errorLogs],
      updatedAt: this.updatedAt,
    };
  }

  private touch(): void {
    this.updatedAt = new Date().toISOString();
  }
}
