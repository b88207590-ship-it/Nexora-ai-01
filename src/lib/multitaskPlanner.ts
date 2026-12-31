/**
 * Multitasking Personal Agent Planner for NEXORA AI SKY.
 *
 * Breaks compound natural-language commands into structured, trackable steps
 * supporting:
 * - Safe concurrent execution grouping (parallelGroup)
 * - Mandatory user confirmation gates for sensitive actions (WhatsApp send,
 *   Gmail send/reply, deletes, purchases)
 * - Honest platform routing (web links, Gmail API, Play Store discovery links,
 *   authorized WhatsApp handoff, or companion device actions)
 * - Retry and cancellation state transitions
 */

export type MultiTaskStepKind =
  | 'open_app'
  | 'open_website'
  | 'play_store_search'
  | 'whatsapp_find_contact'
  | 'whatsapp_prepare'
  | 'whatsapp_send'
  | 'gmail_read'
  | 'gmail_search'
  | 'gmail_summarize'
  | 'gmail_draft'
  | 'gmail_send'
  | 'gmail_reply'
  | 'gmail_organize'
  | 'search_web'
  | 'scroll'
  | 'go_back'
  | 'type_text'
  | 'click'
  | 'generic_voice';

export type MultiTaskStepStatus =
  | 'pending'
  | 'running'
  | 'awaiting_confirmation'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'skipped';

export interface MultiTaskStep {
  id: string;
  title: string;
  kind: MultiTaskStepKind;
  status: MultiTaskStepStatus;
  parallelGroup: number;
  requiresConfirmation: boolean;
  confirmationReason?: string;
  detail?: string;
  url?: string;
  appId?: string;
  contactName?: string;
  messageBody?: string;
  emailTo?: string;
  emailSubject?: string;
  query?: string;
  attempts: number;
  maxAttempts: number;
  error?: string;
}

export interface MultiTaskPlan {
  id: string;
  originalCommand: string;
  language: string;
  status: 'queued' | 'running' | 'awaiting_confirmation' | 'completed' | 'failed' | 'canceled';
  steps: MultiTaskStep[];
  createdAt: string;
  updatedAt: string;
}

const APP_STORE_MAP = new Map<string, string>([
  ['telegram', 'Telegram'],
  ['whatsapp', 'WhatsApp'],
  ['instagram', 'Instagram'],
  ['youtube', 'YouTube'],
  ['spotify', 'Spotify'],
  ['netflix', 'Netflix'],
  ['snapchat', 'Snapchat'],
  ['signal', 'Signal'],
  ['discord', 'Discord'],
  ['zoom', 'Zoom'],
  ['slack', 'Slack'],
  ['linkedin', 'LinkedIn'],
  ['x', 'X'],
  ['twitter', 'Twitter'],
  ['chrome', 'Google Chrome'],
  ['gmail', 'Gmail'],
  ['maps', 'Google Maps'],
]);

const SITE_URLS: Array<{ keys: string[]; label: string; url: string; appId: string }> = [
  { keys: ['youtube', 'యూట్యూబ్', 'यूट्यूब'], label: 'YouTube', url: 'https://www.youtube.com', appId: 'youtube' },
  { keys: ['instagram', 'ఇన్‌స్టాగ్రామ్', 'इंस्टाग्राम'], label: 'Instagram', url: 'https://www.instagram.com', appId: 'instagram' },
  { keys: ['whatsapp', 'వాట్సాప్', 'व्हाट्सएप'], label: 'WhatsApp', url: 'https://web.whatsapp.com', appId: 'whatsapp' },
  { keys: ['telegram', 'టెలిగ్రామ్', 'टेलीग्राम'], label: 'Telegram', url: 'https://web.telegram.org', appId: 'telegram' },
  { keys: ['gmail', 'జీమెయిల్', 'जीमेल'], label: 'Gmail', url: 'https://mail.google.com', appId: 'gmail' },
  { keys: ['google', 'గూగుల్', 'गूगल'], label: 'Google', url: 'https://www.google.com', appId: 'google' },
  { keys: ['spotify', 'స్పాటిఫై'], label: 'Spotify', url: 'https://open.spotify.com', appId: 'spotify' },
  { keys: ['maps', 'మ్యాప్స్'], label: 'Google Maps', url: 'https://maps.google.com', appId: 'maps' },
  { keys: ['settings', 'సెట్టింగ్స్', 'सेटिंग्स'], label: 'Settings', url: '', appId: 'settings' },
  { keys: ['chrome', 'క్రోమ్', 'क्रोम'], label: 'Chrome', url: 'https://www.google.com', appId: 'chrome' },
];

let planCounter = 1;

function nextId(prefix: string): string {
  planCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${planCounter.toString(36)}`;
}

function makeStep(
  partial: Omit<MultiTaskStep, 'id' | 'status' | 'attempts' | 'maxAttempts'> & {
    maxAttempts?: number;
  },
): MultiTaskStep {
  return {
    id: nextId('step'),
    status: 'pending',
    attempts: 0,
    maxAttempts: partial.maxAttempts ?? 2,
    ...partial,
  };
}

export function buildPlayStoreSearchUrl(appName: string): string {
  const clean = appName.trim().slice(0, 80);
  return `https://play.google.com/store/search?q=${encodeURIComponent(clean)}&c=apps`;
}

export function buildWhatsAppPrepareUrl(messageBody: string, phoneDigits?: string): string {
  const digits = (phoneDigits || '').replace(/[^0-9]/g, '').slice(0, 18);
  const text = encodeURIComponent((messageBody || '').trim().slice(0, 1000));
  return digits ? `https://wa.me/${digits}?text=${text}` : `https://wa.me/?text=${text}`;
}

export function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function extractEmailRecipient(text: string): string | undefined {
  const emailMatch = text.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  return emailMatch ? emailMatch[1] : undefined;
}

function detectLanguage(text: string): string {
  if (/[\u0C00-\u0C7F]/.test(text)) return 'te-IN';
  if (/[\u0900-\u097F]/.test(text)) return 'hi-IN';
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta-IN';
  return 'en-IN';
}

function extractWhatsAppContact(text: string): string {
  const explicit =
    text.match(/\bfind\s+(?:my\s+friend\s+|contact\s+)?([A-Za-z][A-Za-z0-9\s]{1,30}?)(?:\s*(?:,|and|prepare|send|saying|to\b)|$)/i) ||
    text.match(/\bmessage\s+(?:to\s+)?([A-Za-z][A-Za-z0-9\s]{1,30}?)(?:\s+(?:saying|that|:|-)|$)/i) ||
    text.match(/\bto\s+([A-Za-z][A-Za-z0-9\s]{1,30}?)(?:\s+(?:on whatsapp|saying|that|:|-)|$)/i);
  const raw = explicit?.[1]?.trim() || 'my friend';
  return raw.replace(/\s+on\s+whatsapp$/i, '').trim() || 'contact';
}

function extractMessageBody(text: string): string {
  const m =
    text.match(/\b(?:saying|that|message\s*[:\-]|text\s*[:\-])\s+["']?(.+?)["']?$/i) ||
    text.match(/\bprepare\s+(?:a\s+)?message\s+["']?(.+?)["']?(?:\s+and\s+send(?:\s+it)?)?$/i);
  const candidate = (m?.[1] || '').replace(/\s+and\s+send(?:\s+it)?$/i, '').trim();
  return candidate;
}

/**
 * Plan a single or compound voice command into an executable task queue.
 */
export function buildMultiTaskPlan(rawCommand: string, languageHint?: string): MultiTaskPlan {
  const text = (rawCommand || '').trim();
  const lower = text.toLowerCase();
  const now = new Date().toISOString();
  const detectedLang = detectLanguage(text);
  const language =
    detectedLang !== 'en-IN'
      ? detectedLang
      : languageHint && /^[a-z]{2}-[A-Z]{2}$/.test(languageHint)
        ? languageHint
        : 'en-IN';

  const steps: MultiTaskStep[] = [];
  let group = 0;

  // 1. Compound WhatsApp assistant workflow
  const mentionsWhatsApp = /\bwhatsapp\b/i.test(lower) || /వాట్సాప్|व्हाट्सएप/i.test(text);
  const wantsSendOrPrepare =
    /\b(send|prepare|message|msg|text|find|contact|reply|draft)\b/i.test(lower) ||
    /(మెసేజ్|పంపు|తయారు|వెతుకు|मैसेज|भेज)/i.test(text);

  if (mentionsWhatsApp && wantsSendOrPrepare) {
    const contactName = extractWhatsAppContact(text);
    const messageBody = extractMessageBody(text);
    const wantsSend = /\bsend\b/i.test(lower) || /(పంపు|भेज)/i.test(text);

    steps.push(
      makeStep({
        title: 'Open WhatsApp',
        kind: 'open_app',
        parallelGroup: group++,
        requiresConfirmation: false,
        appId: 'whatsapp',
        url: 'https://web.whatsapp.com',
        detail: 'Opens WhatsApp Web or Android WhatsApp via authorized intent.',
      }),
    );
    steps.push(
      makeStep({
        title: `Find contact: ${contactName}`,
        kind: 'whatsapp_find_contact',
        parallelGroup: group++,
        requiresConfirmation: false,
        contactName,
        detail: 'Locate the intended recipient safely using authorized interaction.',
      }),
    );
    steps.push(
      makeStep({
        title: 'Prepare message draft',
        kind: 'whatsapp_prepare',
        parallelGroup: group++,
        requiresConfirmation: false,
        contactName,
        messageBody: messageBody || `Hi ${contactName}, `,
        url: buildWhatsAppPrepareUrl(messageBody || `Hi ${contactName},`),
        detail: messageBody ? `"${messageBody}"` : 'Ready for you to review or edit before sending.',
      }),
    );
    if (wantsSend) {
      steps.push(
        makeStep({
          title: `Confirm & send to ${contactName}`,
          kind: 'whatsapp_send',
          parallelGroup: group++,
          requiresConfirmation: true,
          confirmationReason: `Sending this WhatsApp message to ${contactName} requires your explicit confirmation.`,
          contactName,
          messageBody: messageBody || '',
          url: buildWhatsAppPrepareUrl(messageBody || ''),
        }),
      );
    }
  }

  // 2. Gmail assistant workflow (read / search / summarize / draft / reply / organize / send)
  const mentionsEmail =
    /\b(gmail|email|emails|inbox|mail|mails)\b/i.test(lower) ||
    /(ఈమెయిల్|మెయిల్|జీమెయిల్|ईमेल|मेल)/i.test(text);

  if (mentionsEmail) {
    const emailTo = extractEmailRecipient(text);
    const wantsSummarize = /\b(summarize|summary|important)\b/i.test(lower) || /(సారాంశం|सारांश)/i.test(text);
    const wantsSearch = /\b(search|find|from|about)\b/i.test(lower) && !/\b(send|draft|compose|reply)\b/i.test(lower);
    const wantsReply = /\breply\b/i.test(lower);
    const wantsDraft = /\b(draft|compose|prepare|write)\b/i.test(lower);
    const wantsOrganize = /\b(organize|archive|mark read|label|clean up)\b/i.test(lower);
    const wantsSend = /\bsend\b/i.test(lower) && !/\b(only draft|just draft)\b/i.test(lower);

    if (wantsSearch) {
      const q = text.replace(/^.*?(?:search|find)\s+(?:my\s+)?(?:emails?|gmail|inbox|mails?)\s*(?:for|from|about)?\s*/i, '').trim();
      steps.push(
        makeStep({
          title: q ? `Search Gmail for "${q.slice(0, 40)}"` : 'Search Gmail inbox',
          kind: 'gmail_search',
          parallelGroup: group++,
          requiresConfirmation: false,
          query: q || 'is:inbox',
        }),
      );
    } else if (wantsReadOnlyEmail(lower, wantsSummarize, wantsReply, wantsDraft, wantsOrganize, wantsSend)) {
      steps.push(
        makeStep({
          title: 'Read recent Gmail messages',
          kind: 'gmail_read',
          parallelGroup: group++,
          requiresConfirmation: false,
        }),
      );
    }

    if (wantsSummarize) {
      steps.push(
        makeStep({
          title: 'Summarize important emails',
          kind: 'gmail_summarize',
          parallelGroup: group++,
          requiresConfirmation: false,
        }),
      );
    }

    if (wantsOrganize) {
      steps.push(
        makeStep({
          title: 'Organize emails (review labels)',
          kind: 'gmail_organize',
          parallelGroup: group++,
          requiresConfirmation: true,
          confirmationReason: 'Organizing or archiving emails modifies your Gmail inbox.',
        }),
      );
    }

    if (wantsDraft || wantsReply || wantsSend) {
      const body = extractMessageBody(text);
      const subjectMatch = text.match(/\bsubject\s+["']?([^"',]+)["']?/i);
      steps.push(
        makeStep({
          title: wantsReply ? 'Prepare email reply draft' : 'Prepare email draft',
          kind: 'gmail_draft',
          parallelGroup: group++,
          requiresConfirmation: false,
          emailTo,
          emailSubject: subjectMatch?.[1]?.trim() || 'Message from NEXORA SKY',
          messageBody: body,
        }),
      );
    }

    if (wantsSend || wantsReply) {
      steps.push(
        makeStep({
          title: wantsReply ? 'Confirm & send email reply' : `Confirm & send email${emailTo ? ` to ${emailTo}` : ''}`,
          kind: wantsReply ? 'gmail_reply' : 'gmail_send',
          parallelGroup: group++,
          requiresConfirmation: true,
          confirmationReason: 'Sending an email via Gmail always requires your explicit confirmation.',
          emailTo,
          messageBody: extractMessageBody(text),
        }),
      );
    }
  }

  // 3. Play Store app download / discovery (Android normal user approval!)
  const downloadedAppIds = new Set<string>();
  const downloadMatch = text.match(
    /\b(?:download|install|get)\s+(?:the\s+)?(?:app\s+)?([A-Za-z][A-Za-z0-9\s]{1,28}?)(?:\s+app|\s+from\s+play\s+store|\s+and\b|,|$)/i,
  );
  if (downloadMatch) {
    const candidate = downloadMatch[1].trim();
    const displayName = APP_STORE_MAP.get(candidate.toLowerCase()) || candidate;
    downloadedAppIds.add(candidate.toLowerCase());
    steps.push(
      makeStep({
        title: `Find ${displayName} on Play Store`,
        kind: 'play_store_search',
        parallelGroup: group++,
        requiresConfirmation: false,
        appId: candidate.toLowerCase(),
        url: buildPlayStoreSearchUrl(displayName),
        detail: 'Opens Google Play Store so you can review and approve installation normally.',
      }),
    );
  }

  // 4. Independent app / website launches (can run concurrently in the same parallelGroup!)
  const launchGroup = group;
  let addedLaunch = false;
  const mentionsOpenVerb =
    /\b(open|launch|go to|navigate to|visit)\b/i.test(lower) ||
    /(ఓపెన్|తెరవ|వెళ్ళు|खोलो|ओपन)/i.test(text);

  if (mentionsOpenVerb) {
    for (const site of SITE_URLS) {
      // Skip duplicate WhatsApp/Gmail/Play Store target if already queued above
      if (site.appId === 'whatsapp' && mentionsWhatsApp && wantsSendOrPrepare) continue;
      if (site.appId === 'gmail' && mentionsEmail) continue;
      if (downloadedAppIds.has(site.appId)) continue;
      if (site.keys.some((k) => lower.includes(k))) {
        steps.push(
          makeStep({
            title: `Open ${site.label}`,
            kind: site.url ? 'open_website' : 'open_app',
            parallelGroup: launchGroup,
            requiresConfirmation: false,
            appId: site.appId,
            url: site.url || undefined,
            detail: site.url ? `Opens ${site.label} cleanly.` : `Uses authorized device launcher for ${site.label}.`,
          }),
        );
        addedLaunch = true;
      }
    }
  }
  if (addedLaunch) group += 1;

  // 5. Fallback single generic voice step so every command is tracked honestly
  if (steps.length === 0) {
    steps.push(
      makeStep({
        title: text.slice(0, 64) || 'Voice command',
        kind: 'generic_voice',
        parallelGroup: 0,
        requiresConfirmation: false,
        query: text,
      }),
    );
  }

  const hasGate = steps.some((s) => s.requiresConfirmation);
  return {
    id: nextId('plan'),
    originalCommand: text,
    language,
    status: hasGate ? 'queued' : 'queued',
    steps,
    createdAt: now,
    updatedAt: now,
  };
}

function wantsReadOnlyEmail(
  lower: string,
  wantsSummarize: boolean,
  wantsReply: boolean,
  wantsDraft: boolean,
  wantsOrganize: boolean,
  wantsSend: boolean,
): boolean {
  if (/\b(read|check|show|list|fetch|latest|recent|unread|new)\b/i.test(lower)) return true;
  if (wantsSummarize) return true;
  if (!wantsReply && !wantsDraft && !wantsOrganize && !wantsSend) return true;
  return false;
}

export function groupStepsByParallelWave(steps: MultiTaskStep[]): MultiTaskStep[][] {
  const map = new Map<number, MultiTaskStep[]>();
  for (const step of steps) {
    const existing = map.get(step.parallelGroup) || [];
    existing.push(step);
    map.set(step.parallelGroup, existing);
  }
  return Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, group]) => group);
}

export function computePlanProgress(plan: MultiTaskPlan): {
  completed: number;
  total: number;
  percent: number;
} {
  const total = Math.max(1, plan.steps.length);
  const completed = plan.steps.filter((s) => s.status === 'completed').length;
  return {
    completed,
    total: plan.steps.length,
    percent: Math.round((completed / total) * 100),
  };
}

export function canRetryStep(step: MultiTaskStep): boolean {
  return step.status === 'failed' && step.attempts < step.maxAttempts;
}

export function cancelMultiTaskPlan(plan: MultiTaskPlan): MultiTaskPlan {
  const now = new Date().toISOString();
  return {
    ...plan,
    status: 'canceled',
    updatedAt: now,
    steps: plan.steps.map((s) =>
      s.status === 'completed' || s.status === 'failed' ? s : { ...s, status: 'canceled' },
    ),
  };
}
