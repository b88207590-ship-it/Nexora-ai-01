import type { ProviderId } from '../ai/types.ts';

export const KNOWLEDGE_CATEGORIES = [
  'AI',
  'Technology',
  'Programming',
  'Robotics',
  'Science',
  'Mathematics',
  'Languages',
  'Communication',
  'Business',
  'Productivity',
  'Cybersecurity',
  'Automation',
] as const;

export type KnowledgeCategory = (typeof KNOWLEDGE_CATEGORIES)[number];

export type KnowledgeKind =
  | 'personal_memory'
  | 'project_memory'
  | 'general_knowledge'
  | 'verified_technical'
  | 'temporary_research'
  | 'owner_instruction';

export type KnowledgeVerificationStatus =
  | 'verified'
  | 'partially_verified'
  | 'uncertain'
  | 'owner_approved';

export interface KnowledgeSourceRecord {
  id: string;
  sourceTitle: string;
  sourceUrl: string | null;
  providerId: ProviderId | 'web_search' | 'owner' | null;
  sourceType: 'ai_provider' | 'documentation' | 'web_search' | 'owner_input';
  verifiedAt: string;
}

export interface LearningKnowledgeEntry {
  id: string;
  title: string;
  content: string;
  category: KnowledgeCategory;
  knowledgeKind: KnowledgeKind;
  verificationStatus: KnowledgeVerificationStatus;
  confidenceScore: number;
  providersConsulted: ProviderId[];
  disagreements: string[];
  sources: KnowledgeSourceRecord[];
  contentHash: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CouncilProviderResponse {
  providerId: ProviderId;
  providerName: string;
  model: string;
  consulted: boolean;
  answer: string;
  error?: string;
  latencyMs: number;
}

export interface LearningSessionRecord {
  id: string;
  topic: string;
  category: KnowledgeCategory;
  triggerMode: 'manual' | 'scheduled' | 'council';
  status: 'running' | 'completed' | 'skipped' | 'failed';
  providersConsulted: ProviderId[];
  providersUnavailable: Array<{ providerId: ProviderId; reason: string }>;
  providerResponses: CouncilProviderResponse[];
  disagreements: string[];
  entriesSaved: number;
  duplicatesSkipped: number;
  confidenceScore: number;
  summary: string;
  errorDetail: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface LearningQueueItem {
  id: string;
  topic: string;
  category: KnowledgeCategory;
  priority: number;
  status: 'queued' | 'in_progress' | 'completed' | 'paused' | 'failed';
  authorizedByOwner: boolean;
  notes: string;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SkillRegistryItem {
  id: string;
  name: string;
  description: string;
  category: KnowledgeCategory;
  version: number;
  status: 'sandbox' | 'pending_approval' | 'approved' | 'rejected' | 'rolled_back';
  instructions: string;
  safetyPassed: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ProposalChangeScope =
  | 'production_code'
  | 'dependency'
  | 'database_schema'
  | 'authentication'
  | 'api_provider'
  | 'external_integration'
  | 'spending'
  | 'sensitive_data'
  | 'computer_control'
  | 'prompt_or_skill';

export interface ImprovementProposalRecord {
  id: string;
  title: string;
  changeScope: ProposalChangeScope;
  problemIdentified: string;
  proposedSolution: string;
  expectedBenefits: string;
  risks: string;
  requiredResources: string;
  estimatedCost: string;
  implementationPlan: string[];
  testResults: string;
  status: 'pending' | 'approved' | 'rejected' | 'rolled_back';
  ownerNote: string | null;
  previousSnapshot: { status: string; title: string; proposedSolution: string } | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExperimentResultRecord {
  id: string;
  proposalId: string | null;
  title: string;
  experimentType: 'prompt' | 'skill' | 'workflow' | 'code_check' | 'retrieval' | 'automation';
  candidateContent: string;
  baselineScore: number;
  candidateScore: number;
  safetyPassed: boolean;
  safetyFindings: string[];
  summary: string;
  version: number;
  status: 'passed' | 'failed' | 'blocked';
  createdAt: string;
}

export interface RollbackHistoryEntry {
  id: string;
  proposalId: string;
  proposalTitle: string;
  fromStatus: string;
  toStatus: string;
  note: string;
  at: string;
}

export type FeatureImplementationStatus =
  | 'operational'
  | 'partial'
  | 'requires_credentials'
  | 'requires_agent'
  | 'removed'
  | 'unavailable';

export interface FeatureRegistryRecord {
  featureKey: string;
  featureName: string;
  description: string;
  implementationStatus: FeatureImplementationStatus;
  frontendAvailable: boolean;
  backendAvailable: boolean;
  requiredPermissions: string[];
  requiredApiConnections: string[];
  knownLimitations: string[];
  lastSuccessfulTest: string | null;
  operationalSummary: string;
  updatedAt: string;
}

export interface UserFeedbackRecord {
  id: string;
  ownerKey: string;
  category: 'incorrect_answer' | 'missing_capability' | 'failed_task' | 'feature_request' | 'praise' | 'general';
  message: string;
  relatedFeature: string | null;
  rating: number | null;
  createdAt: string;
}

export type AdaptiveToneMode =
  | 'auto'
  | 'happy'
  | 'friendly'
  | 'professional'
  | 'serious'
  | 'supportive'
  | 'calm'
  | 'excited'
  | 'educational'
  | 'technical';

export interface TonePreferenceRecord {
  ownerKey: string;
  overrideMode: AdaptiveToneMode;
  allowPreferenceLearning: boolean;
  learnedNotes: string[];
  updatedAt: string;
}

export interface LearningSchedulerSettings {
  enabled: boolean;
  dailyLimit: number;
  intervalMinutes: number;
  useWebVerification: boolean;
  lastRunAt: string | null;
  lastOutcome: string | null;
  runsToday: number;
  runsDate: string;
}

export interface SkyDiagnosticReport {
  operational: boolean;
  windowsAgentConnected: boolean;
  androidAgentConnected: boolean;
  chromeExtensionConnected: boolean;
  aiProviderReady: boolean;
  workingItems: string[];
  failingItems: string[];
  rootCause: string;
  repairSuggestion: string;
  requiresApprovalFor: string[];
  checkedAt: string;
}

export interface LearningBrainStateSnapshot {
  knowledge: LearningKnowledgeEntry[];
  sessions: LearningSessionRecord[];
  queue: LearningQueueItem[];
  skills: SkillRegistryItem[];
  proposals: ImprovementProposalRecord[];
  experiments: ExperimentResultRecord[];
  rollbacks: RollbackHistoryEntry[];
  feedback: UserFeedbackRecord[];
  tonePreferences: Record<string, TonePreferenceRecord>;
  scheduler: LearningSchedulerSettings;
  lastUpdatedAt: string;
}
