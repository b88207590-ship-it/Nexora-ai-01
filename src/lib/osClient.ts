export type MissionStatus =
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'canceled';

export interface PublicMissionView {
  id: string;
  goal: string;
  status: MissionStatus;
  progressPercent: number;
  steps: Array<{
    label: string;
    status: 'pending' | 'running' | 'completed' | 'skipped' | 'awaiting_approval' | 'failed';
  }>;
  pendingApproval: {
    id: string;
    reason: string;
    preview: string;
  } | null;
  answer: string | null;
  verificationNote: string | null;
  citations: Array<{ title: string; url: string; snippet: string }>;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

function buildAuthHeaders(supabaseAccessToken?: string | null): HeadersInit {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (supabaseAccessToken) {
    headers.Authorization = `Bearer ${supabaseAccessToken}`;
  }
  return headers;
}

export async function fetchActiveMissions(
  supabaseAccessToken?: string | null,
): Promise<PublicMissionView[]> {
  try {
    const res = await fetch('/api/os/missions?limit=5', {
      credentials: 'include',
      headers: buildAuthHeaders(supabaseAccessToken),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { missions?: PublicMissionView[] };
    return Array.isArray(data.missions) ? data.missions : [];
  } catch {
    return [];
  }
}

export async function decideMissionApproval(
  missionId: string,
  decision: 'approve' | 'deny',
  supabaseAccessToken?: string | null,
): Promise<PublicMissionView | null> {
  const res = await fetch(`/api/os/missions/${encodeURIComponent(missionId)}/approval`, {
    method: 'POST',
    credentials: 'include',
    headers: buildAuthHeaders(supabaseAccessToken),
    body: JSON.stringify({ decision }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { mission?: PublicMissionView };
  return data.mission ?? null;
}

export async function cancelMissionRequest(
  missionId: string,
  supabaseAccessToken?: string | null,
): Promise<PublicMissionView | null> {
  const res = await fetch(`/api/os/missions/${encodeURIComponent(missionId)}/cancel`, {
    method: 'POST',
    credentials: 'include',
    headers: buildAuthHeaders(supabaseAccessToken),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { mission?: PublicMissionView };
  return data.mission ?? null;
}
