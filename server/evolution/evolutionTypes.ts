export const EVOLUTION_DOMAINS = [
  'ai_research',
  'coding',
  'creative',
  'communication',
  'tech_radar',
  'bug_detection',
  'self_improvement',
] as const;

export type EvolutionDomain = (typeof EVOLUTION_DOMAINS)[number];

export const EVOLUTION_SOURCE_DOMAINS = [
  'ai_research',
  'coding',
  'creative',
  'communication',
  'tech_radar',
  'security',
] as const;

export type EvolutionSourceDomain = (typeof EVOLUTION_SOURCE_DOMAINS)[number];

export type EvolutionJobType =
  | 'source_research'
  | 'ai_radar'
  | 'coding_intelligence'
  | 'creative_intelligence'
  | 'communication_intelligence'
  | 'bug_scan'
  | 'self_improvement';

export type EvolutionJobStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'canceled';

export interface EvolutionConfig {
  learningEnabled: boolean;
  schedulerEnabled: boolean;
  bugMonitoringEnabled: boolean;
  radarEnabled: boolean;
  dailyJobLimit: number;
  intervalMinutes: number;
  updatedBy: string | null;
  updatedAt: string;
}

export interface EvolutionSourceRecord {
  id: string;
  name: string;
  domain: EvolutionSourceDomain;
  url: string;
  sourceType:
    | 'official_docs'
    | 'changelog'
    | 'research'
    | 'rss'
    | 'security_advisory'
    | 'owner_reference';
  scheduleHours: number;
  enabled: boolean;
  lastCheckedAt: string | null;
  lastStatus: 'never_run' | 'ok' | 'unchanged' | 'failed' | 'blocked';
  lastContentHash: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EvolutionJobRecord {
  id: string;
  jobType: EvolutionJobType;
  domain: EvolutionDomain;
  payload: Record<string, unknown>;
  dedupeKey: string;
  priority: number;
  status: EvolutionJobStatus;
  attemptCount: number;
  maxAttempts: number;
  scheduledFor: string;
  lockedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
  resultSummary: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface EvolutionHistoryRecord {
  id: string;
  jobId: string | null;
  sessionId: string | null;
  domain: EvolutionDomain;
  title: string;
  summary: string;
  sourceUrl: string | null;
  verificationStatus: 'verified' | 'partially_verified' | 'uncertain' | 'owner_approved';
  confidenceScore: number;
  status: 'completed' | 'unchanged' | 'skipped' | 'failed';
  durationMs: number;
  createdAt: string;
}

export interface EvolutionAiUpdateRecord {
  id: string;
  domain: EvolutionSourceDomain;
  providerName: string;
  title: string;
  summary: string;
  sourceUrl: string;
  contentHash: string;
  verificationStatus: 'verified' | 'partially_verified' | 'uncertain' | 'owner_approved';
  confidenceScore: number;
  publishedAt: string | null;
  discoveredAt: string;
}

export type BugSeverity = 'low' | 'medium' | 'high' | 'critical';
export type BugStagingStatus = 'pending' | 'passed_static' | 'blocked_unsafe' | 'skipped';
export type BugReportStatus =
  | 'open'
  | 'acknowledged'
  | 'proposal_created'
  | 'resolved'
  | 'ignored';

export interface EvolutionBugReportRecord {
  id: string;
  fingerprint: string;
  source: string;
  severity: BugSeverity;
  title: string;
  routeOrModule: string;
  rootCause: string;
  redactedStackTrace: string;
  candidateFix: string;
  stagingTestStatus: BugStagingStatus;
  stagingTestSummary: string;
  status: BugReportStatus;
  proposalId: string | null;
  occurrenceCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface EvolutionAuditLogRecord {
  id: string;
  actor: 'owner' | 'scheduler' | 'edge_worker' | 'system';
  actorEmail: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  outcome: 'ok' | 'blocked' | 'failed' | 'denied';
  detail: string;
  createdAt: string;
}

export interface SupabaseEvolutionSyncStatus {
  configured: boolean;
  serviceKeyPresent: boolean;
  tablesReady: boolean;
  missingTables: string[];
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface EvolutionStateSnapshot {
  config: EvolutionConfig;
  sources: EvolutionSourceRecord[];
  jobs: EvolutionJobRecord[];
  history: EvolutionHistoryRecord[];
  updates: EvolutionAiUpdateRecord[];
  bugs: EvolutionBugReportRecord[];
  auditLogs: EvolutionAuditLogRecord[];
  jobsRunToday: number;
  jobsRunDate: string;
  lastSuccessfulRunAt: string | null;
  lastUpdatedAt: string;
}

export interface EvolutionStatusSummary {
  executionMode: 'backend_only';
  config: Pick<
    EvolutionConfig,
    'learningEnabled' | 'schedulerEnabled' | 'bugMonitoringEnabled' | 'radarEnabled' | 'dailyJobLimit' | 'intervalMinutes'
  >;
  schedulerTimerActive: boolean;
  jobsRunToday: number;
  queuedJobs: number;
  completedJobs: number;
  failedJobs: number;
  totalUpdates: number;
  openBugs: number;
  pendingProposals: number;
  totalSourcesEnabled: number;
  lastSuccessfulRunAt: string | null;
  supabaseSync: SupabaseEvolutionSyncStatus;
  domains: Array<{
    domain: EvolutionDomain;
    label: string;
    enabled: boolean;
    sourcesCount: number;
    updatesCount: number;
    lastRunAt: string | null;
  }>;
  health: 'healthy' | 'degraded' | 'paused';
  cronSecretConfigured: boolean;
}
