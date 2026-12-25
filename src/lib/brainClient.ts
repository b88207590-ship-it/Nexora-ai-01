export interface BrainProject {
  id: string;
  title: string;
  summary: string;
  status: 'active' | 'paused' | 'completed';
  nextSteps: string[];
  createdAt: string;
  updatedAt: string;
}

export type KnowledgeTrustTag = 'user_provided' | 'verified' | 'uncertain';

export interface BrainKnowledgeEntry {
  id: string;
  title: string;
  content: string;
  category: string;
  verificationStatus: KnowledgeTrustTag;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface BrainSkillVersion {
  version: number;
  workflowSteps: string[];
  changeNote: string;
  createdAt: string;
}

export interface BrainSkill {
  id: string;
  name: string;
  triggerPattern: string;
  description: string;
  workflowSteps: string[];
  currentVersion: number;
  versions: BrainSkillVersion[];
  usageCount: number;
  successCount: number;
  failureCount: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BrainSummaryResponse {
  projects: BrainProject[];
  knowledge: BrainKnowledgeEntry[];
  skills: BrainSkill[];
}

function buildHeaders(accessToken?: string | null, includeJson = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJson) headers['Content-Type'] = 'application/json';
  if (accessToken?.trim()) headers.Authorization = `Bearer ${accessToken.trim()}`;
  return headers;
}

export async function fetchBrainSummary(accessToken?: string | null): Promise<BrainSummaryResponse> {
  const res = await fetch('/api/brain/summary', {
    credentials: 'include',
    headers: buildHeaders(accessToken),
  });
  if (!res.ok) return { projects: [], knowledge: [], skills: [] };
  const json = (await res.json().catch(() => ({}))) as Partial<BrainSummaryResponse>;
  return {
    projects: Array.isArray(json.projects) ? json.projects : [],
    knowledge: Array.isArray(json.knowledge) ? json.knowledge : [],
    skills: Array.isArray(json.skills) ? json.skills : [],
  };
}

export async function saveBrainProject(
  payload: {
    id?: string;
    title: string;
    summary: string;
    status?: 'active' | 'paused' | 'completed';
    nextSteps?: string[];
  },
  accessToken?: string | null,
): Promise<BrainProject> {
  const res = await fetch('/api/brain/projects', {
    method: 'POST',
    credentials: 'include',
    headers: buildHeaders(accessToken, true),
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as { project?: BrainProject; error?: string };
  if (!res.ok || !json.project) {
    throw new Error(json.error || 'Could not save project.');
  }
  return json.project;
}

export async function deleteBrainProject(id: string, accessToken?: string | null): Promise<void> {
  const res = await fetch(`/api/brain/projects/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: buildHeaders(accessToken),
  });
  if (!res.ok) throw new Error('Could not delete project.');
}

export async function saveBrainKnowledge(
  payload: {
    title: string;
    content: string;
    category?: string;
    verificationStatus?: KnowledgeTrustTag;
    tags?: string[];
  },
  accessToken?: string | null,
): Promise<BrainKnowledgeEntry> {
  const res = await fetch('/api/brain/knowledge', {
    method: 'POST',
    credentials: 'include',
    headers: buildHeaders(accessToken, true),
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as { entry?: BrainKnowledgeEntry; error?: string };
  if (!res.ok || !json.entry) {
    throw new Error(json.error || 'Could not save knowledge note.');
  }
  return json.entry;
}

export async function deleteBrainKnowledge(id: string, accessToken?: string | null): Promise<void> {
  const res = await fetch(`/api/brain/knowledge/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: buildHeaders(accessToken),
  });
  if (!res.ok) throw new Error('Could not delete knowledge note.');
}

export async function saveBrainSkill(
  payload: {
    id?: string;
    name: string;
    triggerPattern?: string;
    description?: string;
    workflowSteps: string[];
    changeNote?: string;
  },
  accessToken?: string | null,
): Promise<BrainSkill> {
  const res = await fetch('/api/brain/skills', {
    method: 'POST',
    credentials: 'include',
    headers: buildHeaders(accessToken, true),
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as { skill?: BrainSkill; error?: string };
  if (!res.ok || !json.skill) {
    throw new Error(json.error || 'Could not save skill.');
  }
  return json.skill;
}

export async function deleteBrainSkill(id: string, accessToken?: string | null): Promise<void> {
  const res = await fetch(`/api/brain/skills/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: buildHeaders(accessToken),
  });
  if (!res.ok) throw new Error('Could not delete skill.');
}
