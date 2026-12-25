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

export interface AgentTaskStep {
  id: string;
  taskId: string;
  stepIndex: number;
  title: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  requiresApproval: boolean;
  permissionScope: 'read' | 'memory_write' | 'external_action';
  status: AgentStepStatus;
  outputSummary: string | null;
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
  permissionScope: 'memory_write' | 'external_action';
  proposedPayload: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected';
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

export interface AgentTask {
  id: string;
  goal: string;
  status: AgentTaskStatus;
  providerUsed: string | null;
  modelUsed: string | null;
  currentStepIndex: number;
  totalSteps: number;
  resultSummary: string | null;
  errorMessage: string | null;
  attempts: number;
  steps: AgentTaskStep[];
  approvals: AgentApproval[];
  logs: AgentLogEntry[];
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentStatusResponse {
  persistenceMode: 'supabase_postgres' | 'server_file_journal';
  supabaseConfigured: boolean;
  workerRunning: boolean;
  activeProviders: string[];
  availableTools: Array<{
    name: string;
    permissionScope: 'read' | 'memory_write' | 'external_action';
    requiresApproval: boolean;
    description: string;
  }>;
}

export async function fetchAgentStatus(): Promise<AgentStatusResponse> {
  const res = await fetch('/api/agent/status');
  if (!res.ok) throw new Error('Could not load autonomous agent status.');
  return (await res.json()) as AgentStatusResponse;
}

export async function listAgentTasks(): Promise<AgentTask[]> {
  const res = await fetch('/api/agent/tasks', { credentials: 'include' });
  if (!res.ok) return [];
  const json = (await res.json().catch(() => ({}))) as { tasks?: AgentTask[] };
  return Array.isArray(json.tasks) ? json.tasks : [];
}

export async function createAgentTask(goal: string): Promise<AgentTask> {
  const res = await fetch('/api/agent/tasks', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ goal }),
  });
  const json = (await res.json().catch(() => ({}))) as { task?: AgentTask; error?: string };
  if (!res.ok || !json.task) {
    throw new Error(json.error || 'Could not start agent task.');
  }
  return json.task;
}

export async function submitAgentApproval(params: {
  taskId: string;
  stepId: string;
  decision: 'approve' | 'reject';
  note?: string;
}): Promise<AgentTask> {
  const res = await fetch(`/api/agent/tasks/${encodeURIComponent(params.taskId)}/approve`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      stepId: params.stepId,
      decision: params.decision,
      note: params.note,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as { task?: AgentTask; error?: string };
  if (!res.ok || !json.task) {
    throw new Error(json.error || 'Could not record approval decision.');
  }
  return json.task;
}

export async function cancelAgentTask(taskId: string): Promise<AgentTask> {
  const res = await fetch(`/api/agent/tasks/${encodeURIComponent(taskId)}/cancel`, {
    method: 'POST',
    credentials: 'include',
  });
  const json = (await res.json().catch(() => ({}))) as { task?: AgentTask; error?: string };
  if (!res.ok || !json.task) {
    throw new Error(json.error || 'Could not cancel agent task.');
  }
  return json.task;
}

export async function resumeAgentTask(taskId: string): Promise<AgentTask> {
  const res = await fetch(`/api/agent/tasks/${encodeURIComponent(taskId)}/resume`, {
    method: 'POST',
    credentials: 'include',
  });
  const json = (await res.json().catch(() => ({}))) as { task?: AgentTask; error?: string };
  if (!res.ok || !json.task) {
    throw new Error(json.error || 'Could not resume agent task.');
  }
  return json.task;
}

export async function deleteAgentTask(taskId: string): Promise<void> {
  const res = await fetch(`/api/agent/tasks/${encodeURIComponent(taskId)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error || 'Could not delete agent task.');
  }
}
