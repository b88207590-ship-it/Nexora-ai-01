export type ResponseReaction = 'like' | 'dislike' | null;

export type ReportReasonId =
  | 'inaccurate'
  | 'incomplete'
  | 'harmful'
  | 'language'
  | 'other';

export interface ReportReasonOption {
  id: ReportReasonId;
  label: string;
}

export const REPORT_REASONS: ReportReasonOption[] = [
  { id: 'inaccurate', label: 'Inaccurate or misleading' },
  { id: 'incomplete', label: 'Incomplete or unhelpful' },
  { id: 'language', label: 'Wrong language or formatting' },
  { id: 'harmful', label: 'Unsafe or inappropriate content' },
  { id: 'other', label: 'Other issue' },
];

export interface ResponseReportRecord {
  id: string;
  messageId: string;
  reason: ReportReasonId;
  note?: string;
  excerpt: string;
  createdAt: string;
}

const REACTIONS_STORAGE_KEY = 'nexora_response_reactions_v1';
const REPORTS_STORAGE_KEY = 'nexora_response_reports_v1';
const MAX_STORED_REPORTS = 50;

export function toggleResponseReaction(
  current: ResponseReaction,
  clicked: 'like' | 'dislike',
): ResponseReaction {
  return current === clicked ? null : clicked;
}

export function stripMarkdownForSpeech(rawText: string): string {
  return rawText
    .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^)]+)\)/g, '$1')
    .replace(/[#*_`>~|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectSpeechLang(text: string): string {
  if (/[\u0C00-\u0C7F]/.test(text)) return 'te-IN';
  if (/[\u0900-\u097F]/.test(text)) return 'hi-IN';
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta-IN';
  if (/[\u0C80-\u0CFF]/.test(text)) return 'kn-IN';
  if (/[\u0D00-\u0D7F]/.test(text)) return 'ml-IN';
  return 'en-US';
}

export function loadResponseReactions(): Record<string, 'like' | 'dislike'> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(REACTIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, 'like' | 'dislike'> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === 'like' || v === 'dislike') clean[k] = v;
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveResponseReactions(reactions: Record<string, 'like' | 'dislike'>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(REACTIONS_STORAGE_KEY, JSON.stringify(reactions));
  } catch {
    // Storage quota or privacy mode
  }
}

export function buildResponseReport(params: {
  messageId: string;
  content: string;
  reason: ReportReasonId;
  note?: string;
}): ResponseReportRecord {
  const now = new Date().toISOString();
  const id = `rpt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  return {
    id,
    messageId: params.messageId,
    reason: params.reason,
    note: params.note?.trim().slice(0, 400) || undefined,
    excerpt: params.content.trim().slice(0, 240),
    createdAt: now,
  };
}

export function saveResponseReport(record: ResponseReportRecord): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(REPORTS_STORAGE_KEY);
    const prev = raw ? (JSON.parse(raw) as unknown) : [];
    const list = Array.isArray(prev) ? prev : [];
    const next = [record, ...list].slice(0, MAX_STORED_REPORTS);
    window.localStorage.setItem(REPORTS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable
  }
}
