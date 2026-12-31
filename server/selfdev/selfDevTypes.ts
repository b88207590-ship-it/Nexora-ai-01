export type DiscoveryCategory =
  | 'ai_feature'
  | 'api_integration'
  | 'automation'
  | 'coding'
  | 'ui_ux'
  | 'creative_ai'
  | 'productivity'
  | 'security';

export interface FeatureDiscoveryRecord {
  id: string;
  providerName: string;
  capabilityCategory: DiscoveryCategory;
  title: string;
  summary: string;
  sourceUrl: string;
  contentHash: string;
  verificationStatus: 'verified' | 'partially_verified' | 'uncertain' | 'owner_approved';
  confidenceScore: number;
  analyzed: boolean;
  discoveredAt: string;
}

export type FeatureProposalStatus =
  | 'draft'
  | 'analyzing'
  | 'in_development'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'changes_requested'
  | 'deployed'
  | 'rolled_back';

export type RestrictedScope =
  | 'production_code'
  | 'database_schema'
  | 'security_policy'
  | 'paid_api_subscription'
  | 'public_release'
  | 'play_store_release'
  | 'owner_permissions';

export interface FeatureProposalRecord {
  id: string;
  discoveryId: string | null;
  dedupeKey: string;
  title: string;
  description: string;
  howItWorks: string;
  whyNexoraNeedsIt: string;
  userBenefits: string;
  nexoraCompatibility: string;
  requiredApis: string[];
  developmentEffort: 'low' | 'medium' | 'high';
  estimatedRecurringCost: string;
  securityAssessment: string;
  restrictedScopes: RestrictedScope[];
  meaningfulValue: boolean;
  status: FeatureProposalStatus;
  createdAt: string;
  updatedAt: string;
}

export type DevTaskStage =
  | 'design'
  | 'code_generation'
  | 'migration'
  | 'backend'
  | 'frontend'
  | 'testing'
  | 'security_scan'
  | 'build_candidate';

export interface DevelopmentTaskRecord {
  id: string;
  proposalId: string;
  stage: DevTaskStage;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'skipped';
  attemptCount: number;
  maxAttempts: number;
  logSummary: string;
  errorDetail: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface CodeVersionRecord {
  id: string;
  proposalId: string | null;
  versionTag: string;
  baseVersion: string;
  artifactSha256: string;
  stagingDir: string;
  changedFiles: string[];
  developmentSummary: string;
  backendChanges: string;
  frontendChanges: string;
  migrationDraft: string;
  securityScanStatus: 'pending' | 'passed_static' | 'blocked_unsafe';
  securityFindings: string[];
  createdBy: string;
  createdAt: string;
}

export interface BuildHistoryRecord {
  id: string;
  codeVersionId: string | null;
  versionTag: string;
  target: 'web' | 'android_check';
  status: 'queued' | 'running' | 'passed' | 'failed' | 'blocked';
  lintPassed: boolean | null;
  testsPassed: boolean | null;
  buildPassed: boolean | null;
  artifactSha256: string | null;
  summary: string;
  outputTail: string;
  durationMs: number;
  startedAt: string;
  finishedAt: string | null;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'changes_requested';

export interface ApprovalRequestRecord {
  id: string;
  proposalId: string;
  codeVersionId: string | null;
  buildId: string | null;
  featureName: string;
  description: string;
  whyNexoraNeedsIt: string;
  userBenefits: string;
  previewNote: string;
  developmentSummary: string;
  codeChangeSummary: string;
  backendChanges: string;
  apiRequirements: string[];
  estimatedRecurringCost: string;
  securityAssessment: string;
  testingResults: string;
  buildVersion: string;
  artifactSha256: string;
  rollbackPlan: string;
  status: ApprovalStatus;
  ownerEmail: string | null;
  ownerNote: string | null;
  unread: boolean;
  decidedAt: string | null;
  createdAt: string;
}

export interface DeploymentHistoryRecord {
  id: string;
  approvalId: string | null;
  codeVersionId: string | null;
  buildId: string | null;
  versionTag: string;
  previousVersionTag: string;
  backupSha256: string;
  verifiedArtifactSha256: string;
  deploymentMode: 'ci_cd_webhook' | 'verified_staging_only';
  status: 'verified_ready' | 'deployed' | 'failed' | 'blocked';
  verificationChecks: string[];
  logSummary: string;
  deployedBy: string;
  deployedAt: string;
}

export interface RollbackHistoryRecord {
  id: string;
  deploymentId: string | null;
  fromVersionTag: string;
  toVersionTag: string;
  backupSha256: string;
  reason: string;
  triggeredBy: string;
  status: 'completed' | 'failed';
  createdAt: string;
}

export interface DevelopmentKnowledgeRecord {
  id: string;
  topic: string;
  category: string;
  summary: string;
  patternGuidance: string;
  sourceUrl: string | null;
  contentHash: string;
  verificationStatus: 'verified' | 'partially_verified' | 'uncertain' | 'owner_approved';
  confidenceScore: number;
  createdAt: string;
}

export interface SelfDevConfig {
  autoDiscoverEnabled: boolean;
  autoDevelopStagingEnabled: boolean;
  dailyTaskLimit: number;
  intervalMinutes: number;
  currentVersion: string;
  updatedBy: string | null;
  updatedAt: string;
}

export interface AndroidPackagingReadiness {
  ready: boolean;
  hasCapacitor: boolean;
  hasAndroidDir: boolean;
  hasGradle: boolean;
  hasAndroidSdkEnv: boolean;
  missing: string[];
  note: string;
}

export interface SelfDevSupabaseSync {
  configured: boolean;
  serviceKeyPresent: boolean;
  tablesReady: boolean;
  missingTables: string[];
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface SelfDevStateSnapshot {
  config: SelfDevConfig;
  discoveries: FeatureDiscoveryRecord[];
  proposals: FeatureProposalRecord[];
  tasks: DevelopmentTaskRecord[];
  versions: CodeVersionRecord[];
  builds: BuildHistoryRecord[];
  approvals: ApprovalRequestRecord[];
  deployments: DeploymentHistoryRecord[];
  rollbacks: RollbackHistoryRecord[];
  knowledge: DevelopmentKnowledgeRecord[];
  tasksRunToday: number;
  tasksRunDate: string;
  lastUpdatedAt: string;
}
