export type AgentTaskStatus =
  | 'pending'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'canceled';

export type AgentStepStatus =
  | 'pending'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'rejected'
  | 'failed'
  | 'skipped';

export type AgentToolName =
  | 'web_search'
  | 'weather_lookup'
  | 'news_digest'
  | 'market_snapshot'
  | 'synthesize'
  | 'save_memory'
  | 'external_action';

export type AgentPermissionScope = 'read' | 'memory_write' | 'external_action';

export type AgentApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface AgentPlannedStep {
  title: string;
  toolName: AgentToolName;
  toolInput: Record<string, unknown>;
  requiresApproval: boolean;
  permissionScope: AgentPermissionScope;
}

export interface AgentTaskStep {
  id: string;
  taskId: string;
  stepIndex: number;
  title: string;
  toolName: AgentToolName;
  toolInput: Record<string, unknown>;
  requiresApproval: boolean;
  permissionScope: AgentPermissionScope;
  status: AgentStepStatus;
  outputSummary: string | null;
  outputData: Record<string, unknown> | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface AgentApproval {
  id: string;
  taskId: string;
  stepId: string;
  actionTitle: string;
  permissionScope: Exclude<AgentPermissionScope, 'read'>;
  proposedPayload: Record<string, unknown>;
  status: AgentApprovalStatus;
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface AgentLogEntry {
  id: string;
  taskId: string;
  stepId: string | null;
  level: 'info' | 'warn' | 'error';
  message: string;
  createdAt: string;
}

export interface AgentTaskRecord {
  id: string;
  ownerKey: string;
  goal: string;
  status: AgentTaskStatus;
  providerUsed: string | null;
  modelUsed: string | null;
  currentStepIndex: number;
  totalSteps: number;
  resultSummary: string | null;
  errorMessage: string | null;
  attempts: number;
  maxAttempts: number;
  steps: AgentTaskStep[];
  approvals: AgentApproval[];
  logs: AgentLogEntry[];
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type PublicAgentTask = Omit<AgentTaskRecord, 'ownerKey'>;

export type AgentPersistenceMode = 'supabase_postgres' | 'server_file_journal';

export interface AgentSystemStatus {
  persistenceMode: AgentPersistenceMode;
  supabaseConfigured: boolean;
  availableTools: Array<{
    name: AgentToolName;
    permissionScope: AgentPermissionScope;
    requiresApproval: boolean;
    description: string;
  }>;
  workerRunning: boolean;
  activeProviders: string[];
}

export function isSensitiveTool(toolName: AgentToolName): boolean {
  return toolName === 'save_memory' || toolName === 'external_action';
}

export function permissionScopeForTool(toolName: AgentToolName): AgentPermissionScope {
  if (toolName === 'save_memory') return 'memory_write';
  if (toolName === 'external_action') return 'external_action';
  return 'read';
}

export function toPublicAgentTask(task: AgentTaskRecord): PublicAgentTask {
  const { ownerKey: _omit, ...rest } = task;
  return rest;
}
