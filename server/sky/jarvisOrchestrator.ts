/**
 * Central NEXORA AI SKY (JARVIS Mode) orchestration logic.
 * Pure, decoupled, Node 22 strip-only compatible TypeScript.
 *
 * Responsibilities:
 * - Natural wake-word-only responses (English, Telugu, Hindi)
 * - Master halt detection ("Stop everything")
 * - Multi-turn slot filling (e.g., "Send an email to my business partner" -> asks what it should say)
 * - Compound command decomposition with parallel waves & honest capability flags
 * - Zero fake completions, zero hardcoded secrets, zero shell escapes
 */

import {
  isTanglishNextSong,
  isTanglishPrevSong,
  isTanglishStopMusic,
  isTanglishVolumeDown,
  isTanglishVolumeUp,
  parseMusicIntent,
} from './teluguMusic.ts';

export type JarvisExecutionTarget =
  | 'backend_ai'
  | 'browser_api'
  | 'gmail_oauth'
  | 'whatsapp_draft'
  | 'play_store'
  | 'chrome_extension'
  | 'desktop_companion'
  | 'android_companion';

export type JarvisStepCapability =
  | 'implemented'
  | 'requires_permission'
  | 'requires_companion';

export type JarvisStepStatus =
  | 'pending'
  | 'running'
  | 'awaiting_confirmation'
  | 'completed'
  | 'failed'
  | 'canceled';

export interface JarvisTaskStep {
  id: string;
  title: string;
  kind:
    | 'open_website'
    | 'open_app'
    | 'close_app'
    | 'switch_app'
    | 'search_website'
    | 'play_store_search'
    | 'read_page'
    | 'switch_tab'
    | 'close_tab'
    | 'open_downloads'
    | 'open_recent_files'
    | 'media_control'
    | 'scroll'
    | 'go_back'
    | 'reel_nav'
    | 'type_text'
    | 'instagram_action'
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
    | 'stop_all'
    | 'conversation';
  target: JarvisExecutionTarget;
  deviceLabel: string;
  capability: JarvisStepCapability;
  parallelGroup: number;
  status: JarvisStepStatus;
  requiresConfirmation: boolean;
  confirmationReason?: string;
  url?: string;
  appId?: string;
  query?: string;
  contactName?: string;
  emailTo?: string;
  emailSubject?: string;
  messageBody?: string;
  resultIndex?: number;
  preferTelugu?: boolean;
  service?: 'youtube' | 'youtube_music' | 'spotify';
  detail?: string;
}

export interface JarvisSessionContext {
  activeApp?: string | null;
  previousApp?: string | null;
  lastSearchSite?: string | null;
  lastSearchQuery?: string | null;
  lastMediaApp?: string | null;
  lastMediaQuery?: string | null;
  lastContact?: string | null;
  lastContactApp?: 'whatsapp' | 'gmail' | null;
}

export interface JarvisPendingSlot {
  kind: 'email_body' | 'whatsapp_body';
  recipient: string;
  emailTo?: string;
  subject?: string;
  promptedAt: string;
}

export interface JarvisConnectorInfo {
  chromeExtension: 'connected' | 'disconnected';
  windowsAgent: 'connected' | 'disconnected';
  androidAgent: 'connected' | 'disconnected';
}

export interface JarvisTurnResult {
  kind: 'wake_greeting' | 'stop_all' | 'ask_followup' | 'task_plan' | 'conversation';
  language: string;
  spokenText: string;
  islandState: 'idle' | 'listening' | 'thinking' | 'executing' | 'speaking' | 'completed';
  steps: JarvisTaskStep[];
  pendingSlot?: JarvisPendingSlot | null;
  openGmail?: boolean;
  gmailQuery?: string;
  openUrl?: string;
  openLabel?: string;
  clientAction?: 'open_nexora_ai' | 'open_nexora_sky';
  sessionContext?: JarvisSessionContext;
}

const KNOWN_SITES: Array<{ keys: string[]; label: string; url: string; searchUrl?: (q: string) => string; appId: string }> = [
  {
    keys: ['youtube', 'you tube', 'yutube', 'యూట్యూబ్', 'యూ ట్యూబ్', 'यूट्यूब'],
    label: 'YouTube',
    url: 'https://www.youtube.com',
    searchUrl: (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
    appId: 'youtube',
  },
  {
    keys: ['instagram', 'insta', 'ఇన్‌స్టాగ్రామ్', 'ఇన్స్టాగ్రామ్', 'ఇన్‌స్టా', 'इंस्टाग्राम'],
    label: 'Instagram',
    url: 'https://www.instagram.com',
    appId: 'instagram',
  },
  {
    keys: ['whatsapp', 'whats app', 'వాట్సాప్', 'వాట్సప్', 'व्हाट्सएप'],
    label: 'WhatsApp',
    url: 'https://web.whatsapp.com',
    appId: 'whatsapp',
  },
  {
    keys: ['telegram', 'టెలిగ్రామ్', 'टेलीग्राम'],
    label: 'Telegram',
    url: 'https://web.telegram.org',
    appId: 'telegram',
  },
  {
    keys: ['gmail', 'g mail', 'జీమెయిల్', 'జిమెయిల్', 'जीमेल'],
    label: 'Gmail',
    url: 'https://mail.google.com',
    searchUrl: (q) => `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(q)}`,
    appId: 'gmail',
  },
  {
    keys: ['google', 'గూగుల్', 'గూగల్', 'गूगल'],
    label: 'Google',
    url: 'https://www.google.com',
    searchUrl: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
    appId: 'google',
  },
  {
    keys: ['spotify', 'స్పాటిఫై', 'स्पॉटिफाई'],
    label: 'Spotify',
    url: 'https://open.spotify.com',
    searchUrl: (q) => `https://open.spotify.com/search/${encodeURIComponent(q)}`,
    appId: 'spotify',
  },
  {
    keys: ['maps', 'google maps', 'మ్యాప్స్', 'मैप्स'],
    label: 'Google Maps',
    url: 'https://maps.google.com',
    searchUrl: (q) => `https://www.google.com/maps/search/${encodeURIComponent(q)}`,
    appId: 'maps',
  },
  {
    keys: ['amazon', 'అమెజాన్', 'अमेज़न'],
    label: 'Amazon',
    url: 'https://www.amazon.in',
    searchUrl: (q) => `https://www.amazon.in/s?k=${encodeURIComponent(q)}`,
    appId: 'amazon',
  },
  {
    keys: ['flipkart', 'ఫ్లిప్‌కార్ట్', 'ఫ్లిప్కార్ట్'],
    label: 'Flipkart',
    url: 'https://www.flipkart.com',
    searchUrl: (q) => `https://www.flipkart.com/search?q=${encodeURIComponent(q)}`,
    appId: 'flipkart',
  },
  {
    keys: ['facebook', 'ఫేస్‌బుక్', 'ఫేస్బుక్', 'फेसबुक'],
    label: 'Facebook',
    url: 'https://www.facebook.com',
    appId: 'facebook',
  },
  {
    keys: ['twitter', 'ట్విట్టర్'],
    label: 'X',
    url: 'https://x.com',
    appId: 'twitter',
  },
  {
    keys: ['netflix', 'నెట్‌ఫ్లిక్స్', 'నెట్ఫ్లిక్స్'],
    label: 'Netflix',
    url: 'https://www.netflix.com',
    appId: 'netflix',
  },
  {
    keys: ['wikipedia', 'wiki', 'వికీపీడియా'],
    label: 'Wikipedia',
    url: 'https://en.wikipedia.org',
    searchUrl: (q) => `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(q)}`,
    appId: 'wikipedia',
  },
  {
    keys: ['linkedin', 'లింక్డ్‌ఇన్'],
    label: 'LinkedIn',
    url: 'https://www.linkedin.com',
    appId: 'linkedin',
  },
  {
    keys: ['github', 'గిట్‌హబ్'],
    label: 'GitHub',
    url: 'https://github.com',
    appId: 'github',
  },
];

let idSeq = 1;
function nextStepId(): string {
  idSeq += 1;
  return `jstep_${Date.now().toString(36)}_${idSeq.toString(36)}`;
}

export function detectJarvisLanguage(text: string, hint?: string): string {
  if (/[\u0C00-\u0C7F]/.test(text)) return 'te-IN';
  if (/[\u0900-\u097F]/.test(text)) return 'hi-IN';
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta-IN';
  if (hint && /^[a-z]{2}-[A-Z]{2}$/.test(hint)) return hint;
  return 'en-IN';
}

export function stripWakePhraseForBackend(text: string): { hadWake: boolean; remainder: string } {
  const raw = (text || '').trim();
  const patterns = [
    /^(?:hey|ok|okay|hi|hay|he|ey|a)\s+(?:nexora|nexara|nexura|next\s*aura|nex\s*aura|next\s*ora|next\s*hora|neck\s*sora|neksora|naxora|lexora|nakshora)(?:\s+sky|\s+ai)?[,.:;!?\s-]*/i,
    /^(?:nexora|nexara|nexura|neksora)(?:\s+sky|\s+ai)?[,.:;!?\s-]*/i,
    /^(?:హే|హాయ్|ఓకే)?\s*(?:నెక్సోరా|నెక్సొర|నెక్సోర|నెక్సా|నెక్షోరా)(?:\s+స్కై|\s+ఏఐ)?[,.:;!?\s-]*/i,
    /^(?:हे|हाय|ओके)?\s*(?:नेक्सोरा|नेक्सारा|नेक्सा)(?:\s+स्काई|\s+एआई)?[,.:;!?\s-]*/i,
  ];
  for (const p of patterns) {
    if (p.test(raw)) {
      return { hadWake: true, remainder: raw.replace(p, '').trim() };
    }
  }
  return { hadWake: false, remainder: raw };
}

export function buildWakeGreeting(language: string): string {
  if (language.startsWith('te')) return 'చెప్పండి, నేను వింటున్నాను.';
  if (language.startsWith('hi')) return 'हाँ, मैं सुन रहा हूँ।';
  return "Yes, I'm listening.";
}

export function redactSecretsFromText(text: string): string {
  return (text || '')
    .replace(/\b(?:password|passwd|pwd|passcode|pin|otp|cvv|secret|api[_\s-]?key)\s*(?:is|:|=)\s*\S+/gi, '[REDACTED_SECRET]')
    .replace(/\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/g, '[REDACTED_CARD]');
}

export function isDuplicateJarvisCommand(
  command: string,
  lastCommand: string | null,
  lastTimestampMs: number,
  nowMs: number,
  windowMs = 2200,
): boolean {
  if (!lastCommand) return false;
  if (nowMs - lastTimestampMs > windowMs) return false;
  const a = command.trim().toLowerCase().replace(/\s+/g, ' ');
  const b = lastCommand.trim().toLowerCase().replace(/\s+/g, ' ');
  return Boolean(a && a === b);
}

function labelForTarget(target: JarvisExecutionTarget): string {
  if (target === 'chrome_extension') return 'Chrome';
  if (target === 'desktop_companion') return 'Windows';
  if (target === 'android_companion') return 'Android';
  if (target === 'gmail_oauth') return 'Gmail';
  if (target === 'whatsapp_draft') return 'WhatsApp';
  if (target === 'play_store') return 'Play Store';
  if (target === 'browser_api') return 'Web';
  return 'AI Brain';
}

export function isMasterStopCommand(text: string): boolean {
  const cleaned = (text || '').trim().toLowerCase();
  if (/^stop\s+(?:the\s+)?(?:music|song|video|playback|audio|track)\b/.test(cleaned)) {
    return false;
  }
  return (
    /^(?:stop(?:\s+everything|\s+all|\s+now|\s+it|\s+talking|\s+listening)?|cancel\s+everything|halt(?:\s+everything)?|abort(?:\s+all)?)\b/.test(
      cleaned,
    ) ||
    /(?:అన్నీ\s+ఆపేయ్|అన్నీ\s+ఆపండి|మొత్తం\s+ఆపు|ఆపేయ్|ఆపండి)/.test(text) ||
    /(?:सब\s+कुछ\s+रोको|सब\s+बंद\s+करो|रुको)/.test(text)
  );
}

function buildWhatsAppDraftUrl(messageBody: string): string {
  return `https://wa.me/?text=${encodeURIComponent(messageBody.trim().slice(0, 1000))}`;
}

function buildPlayStoreUrl(appName: string): string {
  return `https://play.google.com/store/search?q=${encodeURIComponent(appName.trim().slice(0, 80))}&c=apps`;
}

function extractEmailAddress(text: string): string | undefined {
  const m = text.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  return m ? m[1] : undefined;
}

function extractRecipient(text: string): string {
  const m =
    text.match(/\bfind\s+(?:my\s+friend\s+|contact\s+)?([A-Za-z][A-Za-z0-9\s]{1,28}?)(?:\s*(?:,|and|prepare|send|saying|to\b)|$)/i) ||
    text.match(/\b(?:to|for)\s+(?:my\s+)?(?:friend\s+|contact\s+)?([A-Za-z][A-Za-z0-9\s]{1,32}?)(?:\s+(?:on whatsapp|saying|that|about|:|-|,|and check)|$)/i);
  const raw = m?.[1]?.trim() || 'your contact';
  return raw.replace(/\s+(?:on\s+whatsapp|via\s+gmail)$/i, '').replace(/^(?:friend|contact)\s+/i, '').trim() || 'your contact';
}

function extractMessageBody(text: string): string {
  const m = text.match(/\b(?:saying|that|with\s+message|message\s*[:\-])\s+["']?(.+?)["']?$/i);
  return (m?.[1] || '')
    .replace(/\s+and\s+(?:send|check|open|tell)\b.*$/i, '')
    .trim();
}

function cleanSearchNoise(raw: string, siteKeys: string[]): string {
  let q = raw.trim();
  for (const k of siteKeys) {
    q = q.replace(new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ');
  }
  q = q
    .replace(/\b(?:open|launch|go to|navigate to|visit|search|find|look up|for|on|in|and|then|please|bro|google|youtube|amazon|flipkart|spotify|maps|cheyi|cheyyi|chesi|chey|chudu|chupinchu|vethuku|lo|gurinchi|ani|naaku)\b/gi, ' ')
    .replace(/(?:ఓపెన్|తెరవండి|తెరువు|తెరవ|చేసి|చేయి|చెయ్యి|చేయండి|వెతుకు|వెతకండి|సెర్చ్|గురించి|చూపించు|నాకు|లో|पर|खोलो|खोलकर|खोजो|सर्च|करो|के\s+लिए)/g, ' ')
    .replace(/^[,.:;!?\-\s]+|[,.:;!?\-\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return q;
}

function extractSearchQueryForSite(text: string, siteKeys: string[]): string | null {
  const trimmed = (text || '').trim();
  const hasSearchVerb =
    /\b(?:search|find|look\s+up|play|vethuku)\b/i.test(trimmed) ||
    /(?:వెతుకు|వెతక|సెర్చ్|గురించి|చూపించు|खोजो|सर्च)/.test(trimmed);
  if (!hasSearchVerb) return null;

  // 1. English: "open youtube and search for AI technology" / "search AI on youtube"
  const eng =
    trimmed.match(/\b(?:search|look\s+up)\s+(?:for\s+)?(.+?)(?:\s+on\s+(?:youtube|google|maps|amazon|flipkart|spotify|wikipedia)|$)/i) ||
    trimmed.match(/\b(?:open\s+[\w\s]+?\s+(?:and\s+)?(?:search|find|play)\s+(?:for\s+)?)(.+)$/i);
  if (eng?.[1]) {
    const cleaned = cleanSearchNoise(eng[1], siteKeys);
    if (cleaned) return cleaned;
  }

  // 2. Telugu / Tanglish / Hindi: "<site> open chesi <query> search cheyi" or "<site> lo <query> gurinchi vethuku"
  const cleanedAll = cleanSearchNoise(trimmed, siteKeys);
  if (cleanedAll && cleanedAll.length >= 2) {
    return cleanedAll;
  }
  return null;
}

function parseOrdinalIndex(text: string): number | undefined {
  const lower = text.toLowerCase();
  if (/\b(first|1st|one)\b/.test(lower)) return 0;
  if (/\b(second|2nd|two)\b/.test(lower)) return 1;
  if (/\b(third|3rd|three)\b/.test(lower)) return 2;
  if (/\b(fourth|4th|four)\b/.test(lower)) return 3;
  if (/\b(fifth|5th|five)\b/.test(lower)) return 4;
  return undefined;
}

function transitionActiveApp(ctx: JarvisSessionContext, nextApp: string | null | undefined): JarvisSessionContext {
  const cleaned = (nextApp || '').trim().toLowerCase() || null;
  if (!cleaned) return ctx;
  if (ctx.activeApp === cleaned) return ctx;
  return {
    ...ctx,
    previousApp: ctx.activeApp || ctx.previousApp || null,
    activeApp: cleaned,
  };
}

function findSiteByAppId(appId: string | null | undefined) {
  if (!appId) return null;
  return KNOWN_SITES.find((s) => s.appId === appId.toLowerCase()) || null;
}

export function orchestrateJarvisTurn(params: {
  rawCommand: string;
  languageHint?: string;
  connectors: JarvisConnectorInfo;
  pendingSlot?: JarvisPendingSlot | null;
  sessionContext?: JarvisSessionContext | null;
}): JarvisTurnResult {
  const trimmed = (params.rawCommand || '').trim();
  const language = detectJarvisLanguage(trimmed, params.languageHint);
  const wake = stripWakePhraseForBackend(trimmed);
  const effective = wake.remainder;
  let sessionContext: JarvisSessionContext = { ...(params.sessionContext || {}) };

  // 1. Wake word only -> crisp JARVIS greeting
  if (wake.hadWake && !effective) {
    return {
      kind: 'wake_greeting',
      language,
      spokenText: buildWakeGreeting(language),
      islandState: 'listening',
      steps: [],
      pendingSlot: params.pendingSlot ?? null,
      sessionContext,
    };
  }

  // 2. Master halt ("Stop everything")
  if (isMasterStopCommand(effective)) {
    return {
      kind: 'stop_all',
      language,
      spokenText: language.startsWith('te')
        ? 'యాక్టివ్ టాస్కులన్నీ ఆపేశాను.'
        : language.startsWith('hi')
          ? 'सक्रिय टास्क रोक दिए गए हैं।'
          : 'Stopping active tasks.',
      islandState: 'completed',
      steps: [
        {
          id: nextStepId(),
          title: 'Stop all active tasks',
          kind: 'stop_all',
          target: 'backend_ai',
          deviceLabel: 'AI Brain',
          capability: 'implemented',
          parallelGroup: 0,
          status: 'completed',
          requiresConfirmation: false,
        },
      ],
      pendingSlot: null,
      sessionContext,
    };
  }

  // 3. Complete a pending conversational slot (e.g. answering "What would you like the email to say?")
  if (params.pendingSlot && effective) {
    const slot = params.pendingSlot;
    if (slot.kind === 'email_body') {
      const steps: JarvisTaskStep[] = [
        {
          id: nextStepId(),
          title: `Prepare email draft for ${slot.recipient}`,
          kind: 'gmail_draft',
          target: 'gmail_oauth',
          deviceLabel: 'Gmail',
          capability: 'requires_permission',
          parallelGroup: 0,
          status: 'completed',
          requiresConfirmation: false,
          emailTo: slot.emailTo,
          emailSubject: slot.subject || 'Message from NEXORA SKY',
          messageBody: effective,
        },
        {
          id: nextStepId(),
          title: `Confirm & send email to ${slot.recipient}`,
          kind: 'gmail_send',
          target: 'gmail_oauth',
          deviceLabel: 'Gmail',
          capability: 'requires_permission',
          parallelGroup: 1,
          status: 'awaiting_confirmation',
          requiresConfirmation: true,
          confirmationReason: 'Sending an email requires your explicit confirmation.',
          emailTo: slot.emailTo,
          emailSubject: slot.subject || 'Message from NEXORA SKY',
          messageBody: effective,
        },
      ];
      return {
        kind: 'task_plan',
        language,
        spokenText: `I drafted your email to ${slot.recipient}. Review and confirm inside Gmail to send it.`,
        islandState: 'thinking',
        steps,
        pendingSlot: null,
        openGmail: true,
      };
    }
    if (slot.kind === 'whatsapp_body') {
      const draftUrl = buildWhatsAppDraftUrl(effective);
      const steps: JarvisTaskStep[] = [
        {
          id: nextStepId(),
          title: `Prepare WhatsApp draft for ${slot.recipient}`,
          kind: 'whatsapp_prepare',
          target: 'whatsapp_draft',
          deviceLabel: 'WhatsApp',
          capability: 'implemented',
          parallelGroup: 0,
          status: 'completed',
          requiresConfirmation: false,
          contactName: slot.recipient,
          messageBody: effective,
          url: draftUrl,
        },
        {
          id: nextStepId(),
          title: `Confirm & open WhatsApp draft for ${slot.recipient}`,
          kind: 'whatsapp_send',
          target: 'whatsapp_draft',
          deviceLabel: 'WhatsApp',
          capability: 'implemented',
          parallelGroup: 1,
          status: 'awaiting_confirmation',
          requiresConfirmation: true,
          confirmationReason: `Confirm before opening WhatsApp to send to ${slot.recipient}.`,
          contactName: slot.recipient,
          messageBody: effective,
          url: draftUrl,
        },
      ];
      return {
        kind: 'task_plan',
        language,
        spokenText: `Prepared your WhatsApp message for ${slot.recipient}: "${effective}". Please confirm before sending.`,
        islandState: 'thinking',
        steps,
        pendingSlot: null,
        sessionContext: {
          ...transitionActiveApp(sessionContext, 'whatsapp'),
          lastContact: slot.recipient,
          lastContactApp: 'whatsapp',
        },
      };
    }
  }

  const lower = effective.toLowerCase();
  const normalizedAlias = lower
    .replace(/\bcrome\b|\bkrome\b|\bgrome\b|\bcrom\b/g, 'chrome')
    .replace(/\byou\s*tube\b|\byutube\b|\byoutub\b/g, 'youtube')
    .replace(/\binsta\s*gram\b|\binstgram\b|\binsta\b/g, 'instagram')
    .replace(/\bnex\s*aura\b|\bnext\s*aura\b|\bnaxora\b|\bneksora\b/g, 'nexora');
  const steps: JarvisTaskStep[] = [];
  let group = 0;
  let openGmail = false;
  let gmailQuery: string | undefined;

  // 3b. Native in-app navigation: "Open NEXORA AI", "Switch to NEXORA AI", "Open NEXORA Sky", "Go back to NEXORA Sky"
  const wantsNexoraSky =
    /\b(?:open|switch\s+to|go\s+(?:back\s+)?to|launch|show|return\s+to)\s+(?:the\s+)?nexora\s+sky\b/i.test(normalizedAlias) ||
    /నెక్సోరా\s*స్కై/.test(effective) ||
    /नेक्सोरा\s*स्काई/.test(effective);
  const wantsNexoraAi =
    !wantsNexoraSky &&
    (/\b(?:open|switch\s+to|go\s+(?:back\s+)?to|launch|show|return\s+to)\s+(?:the\s+)?nexora(?:\s+ai|\s+chat)?\b/i.test(normalizedAlias) ||
      /\bback\s+to\s+chat\b/i.test(normalizedAlias) ||
      /నెక్సోరా\s*(?:ఏఐ|చాట్)/.test(effective) ||
      /नेक्सोरा\s*(?:एआई|चैट)/.test(effective));

  if (wantsNexoraSky) {
    return {
      kind: 'task_plan',
      language,
      spokenText: language.startsWith('te')
        ? 'NEXORA SKY యాక్టివ్‌లో ఉంది.'
        : language.startsWith('hi')
          ? 'NEXORA SKY सक्रिय है।'
          : 'NEXORA SKY is active and listening.',
      islandState: 'listening',
      clientAction: 'open_nexora_sky',
      steps: [
        {
          id: nextStepId(),
          title: 'Open NEXORA SKY',
          kind: 'switch_app',
          target: 'browser_api',
          deviceLabel: 'NEXORA',
          capability: 'implemented',
          parallelGroup: 0,
          status: 'pending',
          requiresConfirmation: false,
          appId: 'nexora_sky',
        },
      ],
      pendingSlot: null,
      sessionContext: transitionActiveApp(sessionContext, 'nexora_sky'),
    };
  }

  if (wantsNexoraAi) {
    return {
      kind: 'task_plan',
      language,
      spokenText: language.startsWith('te')
        ? 'NEXORA AI చాట్ ఓపెన్ చేస్తున్నాను.'
        : language.startsWith('hi')
          ? 'NEXORA AI चैट खोल रहा हूँ।'
          : 'Opening NEXORA AI chat.',
      islandState: 'completed',
      clientAction: 'open_nexora_ai',
      steps: [
        {
          id: nextStepId(),
          title: 'Open NEXORA AI',
          kind: 'switch_app',
          target: 'browser_api',
          deviceLabel: 'NEXORA',
          capability: 'implemented',
          parallelGroup: 0,
          status: 'pending',
          requiresConfirmation: false,
          appId: 'nexora_ai',
        },
      ],
      pendingSlot: null,
      sessionContext: transitionActiveApp(sessionContext, 'nexora_ai'),
    };
  }

  const mentionsWhatsApp = /\bwhatsapp\b/i.test(lower) || /(వాట్సాప్|व्हाट्सएप)/.test(effective);
  const mentionsEmail =
    /\b(gmail|email|emails|inbox|mail)\b/i.test(lower) || /(ఈమెయిల్|జీమెయిల్|మెయిల్|ईमेल|मेल)/.test(effective);
  const wantsWhatsAppMsg =
    mentionsWhatsApp &&
    (/\b(send|prepare|message|msg|text|find|contact|reply|draft)\b/i.test(lower) ||
      /(మెసేజ్|పంపు|తయారు|మैसेज|भेज)/.test(effective));

  // 4. Incomplete email/WhatsApp request -> natural JARVIS follow-up question
  const wantsSendEmailOnly =
    mentionsEmail &&
    !mentionsWhatsApp &&
    /\b(send|write|compose)\b/i.test(lower) &&
    !/\b(check|read|summarize|important|search|find)\b/i.test(lower) &&
    !extractMessageBody(effective);

  if (wantsSendEmailOnly) {
    const emailTo = extractEmailAddress(effective);
    const recipient = emailTo || extractRecipient(effective);
    return {
      kind: 'ask_followup',
      language,
      spokenText: language.startsWith('te')
        ? 'తప్పకుండా. ఈమెయిల్‌లో ఏమి రాయాలో చెప్పండి?'
        : language.startsWith('hi')
          ? 'ज़रूर। आप ईमेल में क्या लिखना चाहते हैं?'
          : 'Sure. What would you like the email to say?',
      islandState: 'listening',
      steps: [],
      pendingSlot: {
        kind: 'email_body',
        recipient,
        emailTo,
        subject: 'Message from NEXORA SKY',
        promptedAt: new Date().toISOString(),
      },
      sessionContext: {
        ...transitionActiveApp(sessionContext, 'gmail'),
        lastContact: recipient,
        lastContactApp: 'gmail',
      },
    };
  }

  // 4b. Multi-turn WhatsApp message follow-up when user omits message body
  // e.g. "Send a message to my friend Rahul" -> asks what to say!
  const mentionsImplicitWhatsApp =
    !mentionsWhatsApp &&
    !mentionsEmail &&
    sessionContext.activeApp === 'whatsapp' &&
    /\b(send|write|message|msg|text)\b/i.test(lower);

  if ((wantsWhatsAppMsg || mentionsImplicitWhatsApp) && !extractMessageBody(effective) && /\b(send|write|message|msg|text)\b/i.test(lower) && !/\b(check|gmail|email|read|summarize)\b/i.test(lower)) {
    const recipient = extractRecipient(effective);
    const resolvedRecipient = recipient !== 'your contact' ? recipient : (sessionContext.lastContact || 'your friend');
    return {
      kind: 'ask_followup',
      language,
      spokenText: language.startsWith('te')
        ? `${resolvedRecipient} కి ఏమి మెసేజ్ పంపాలో చెప్పండి?`
        : language.startsWith('hi')
          ? `${resolvedRecipient} को क्या संदेश भेजना है?`
          : `Sure. What message would you like to send to ${resolvedRecipient}?`,
      islandState: 'listening',
      steps: [],
      pendingSlot: {
        kind: 'whatsapp_body',
        recipient: resolvedRecipient,
        promptedAt: new Date().toISOString(),
      },
      sessionContext: {
        ...transitionActiveApp(sessionContext, 'whatsapp'),
        lastContact: resolvedRecipient,
        lastContactApp: 'whatsapp',
      },
    };
  }

  // 5. Compound WhatsApp branch
  if (wantsWhatsAppMsg) {
    const contactName = extractRecipient(effective);
    const body = extractMessageBody(effective);
    const wantsSend = /\bsend\b/i.test(lower) || /(పంపు|भेज)/.test(effective);
    const draftUrl = buildWhatsAppDraftUrl(body || `Hi ${contactName},`);
    steps.push({
      id: nextStepId(),
      title: 'Open WhatsApp',
      kind: 'open_app',
      target: params.connectors.androidAgent === 'connected' ? 'android_companion' : 'whatsapp_draft',
      deviceLabel: params.connectors.androidAgent === 'connected' ? 'Android' : 'WhatsApp',
      capability: 'implemented',
      parallelGroup: group,
      status: 'pending',
      requiresConfirmation: false,
      appId: 'whatsapp',
      url: 'https://web.whatsapp.com',
    });
    steps.push({
      id: nextStepId(),
      title: `Find contact: ${contactName}`,
      kind: 'whatsapp_find_contact',
      target: 'whatsapp_draft',
      deviceLabel: 'WhatsApp',
      capability: 'implemented',
      parallelGroup: group + 1,
      status: 'pending',
      requiresConfirmation: false,
      contactName,
    });
    steps.push({
      id: nextStepId(),
      title: 'Prepare WhatsApp message draft',
      kind: 'whatsapp_prepare',
      target: 'whatsapp_draft',
      deviceLabel: 'WhatsApp',
      capability: 'implemented',
      parallelGroup: group + 2,
      status: 'pending',
      requiresConfirmation: false,
      contactName,
      messageBody: body || `Hi ${contactName},`,
      url: draftUrl,
      detail: body ? `"${body}"` : 'Ready for you to edit before sending.',
    });
    if (wantsSend) {
      steps.push({
        id: nextStepId(),
        title: `Confirm & send to ${contactName}`,
        kind: 'whatsapp_send',
        target: 'whatsapp_draft',
        deviceLabel: 'WhatsApp',
        capability: 'implemented',
        parallelGroup: group + 3,
        status: 'pending',
        requiresConfirmation: true,
        confirmationReason: `Sending this WhatsApp message to ${contactName} requires your explicit confirmation.`,
        contactName,
        messageBody: body || `Hi ${contactName},`,
        url: draftUrl,
      });
    }
    sessionContext = {
      ...transitionActiveApp(sessionContext, 'whatsapp'),
      lastContact: contactName,
      lastContactApp: 'whatsapp',
    };
    group += 1;
  }

  // 6. Gmail branch (can run concurrently in parallelGroup 0 with WhatsApp prepare!)
  if (mentionsEmail) {
    openGmail = true;
    const wantsSummarize = /\b(summarize|summary|important)\b/i.test(lower) || /(సారాంశం|ముఖ్యమైన|सारांश)/.test(effective);
    const wantsOrganize = /\b(organize|archive|clean up|label)\b/i.test(lower);
    const wantsDraft = /\b(draft|compose|prepare|write|reply)\b/i.test(lower) && !/\b(check my gmail|read my email)\b/i.test(lower);
    const wantsSend = /\bsend\b/i.test(lower) && /\b(email|gmail|mail)\b/i.test(lower);
    const emailTo = extractEmailAddress(effective);

    if (/\b(check|read|important|summarize|summary|search|find|latest|unread)\b/i.test(lower)) {
      gmailQuery = /\bunread\b/i.test(lower) ? 'is:unread' : '';
      steps.push({
        id: nextStepId(),
        title: 'Check Gmail inbox',
        kind: wantsSummarize ? 'gmail_read' : 'gmail_search',
        target: 'gmail_oauth',
        deviceLabel: 'Gmail',
        capability: 'requires_permission',
        parallelGroup: 0,
        status: 'pending',
        requiresConfirmation: false,
        query: gmailQuery,
      });
    }
    if (wantsSummarize) {
      steps.push({
        id: nextStepId(),
        title: 'Summarize important emails',
        kind: 'gmail_summarize',
        target: 'backend_ai',
        deviceLabel: 'AI Brain',
        capability: 'requires_permission',
        parallelGroup: 1,
        status: 'pending',
        requiresConfirmation: false,
      });
    }
    if (wantsOrganize) {
      steps.push({
        id: nextStepId(),
        title: 'Organize Gmail inbox',
        kind: 'gmail_organize',
        target: 'gmail_oauth',
        deviceLabel: 'Gmail',
        capability: 'requires_permission',
        parallelGroup: 1,
        status: 'pending',
        requiresConfirmation: true,
        confirmationReason: 'Archiving or labeling Gmail messages requires confirmation.',
      });
    }
    if (wantsDraft || wantsSend) {
      const body = extractMessageBody(effective);
      steps.push({
        id: nextStepId(),
        title: 'Prepare Gmail draft',
        kind: 'gmail_draft',
        target: 'gmail_oauth',
        deviceLabel: 'Gmail',
        capability: 'requires_permission',
        parallelGroup: 1,
        status: 'pending',
        requiresConfirmation: false,
        emailTo,
        messageBody: body,
      });
      if (wantsSend) {
        steps.push({
          id: nextStepId(),
          title: `Confirm & send email${emailTo ? ` to ${emailTo}` : ''}`,
          kind: 'gmail_send',
          target: 'gmail_oauth',
          deviceLabel: 'Gmail',
          capability: 'requires_permission',
          parallelGroup: 2,
          status: 'pending',
          requiresConfirmation: true,
          confirmationReason: 'Sending an email requires your explicit confirmation.',
          emailTo,
          messageBody: body,
        });
      }
    }
  }

  // 7. Play Store app discovery ("Download Telegram")
  const downloadedIds = new Set<string>();
  const dlMatch = effective.match(
    /\b(?:download|install|get)\s+(?:the\s+)?(?:app\s+)?([A-Za-z][A-Za-z0-9\s]{1,28}?)(?:\s+app|\s+from\s+play\s+store|\s+and\b|,|$)/i,
  );
  if (dlMatch) {
    const appName = dlMatch[1].trim();
    downloadedIds.add(appName.toLowerCase());
    steps.push({
      id: nextStepId(),
      title: `Find ${appName} on Play Store`,
      kind: 'play_store_search',
      target: params.connectors.androidAgent === 'connected' ? 'android_companion' : 'play_store',
      deviceLabel: params.connectors.androidAgent === 'connected' ? 'Android' : 'Play Store',
      capability: 'implemented',
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      appId: appName.toLowerCase(),
      url: buildPlayStoreUrl(appName),
    });
  }

  // 7b. Chrome Extension natural commands: read/explain page, switch tab, close tab
  const chromeTarget: JarvisExecutionTarget = 'chrome_extension';
  const chromeCap: JarvisStepCapability =
    params.connectors.chromeExtension === 'connected' ? 'implemented' : 'requires_companion';

  if (/\b(read|explain|summarize)\s+(?:this\s+|the\s+|active\s+)?(?:web\s*page|page|tab|article|document)\b/i.test(lower)) {
    steps.push({
      id: nextStepId(),
      title: 'Read & explain active webpage',
      kind: 'read_page',
      target: chromeTarget,
      deviceLabel: 'Chrome',
      capability: chromeCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      detail:
        chromeCap === 'requires_companion'
          ? 'Pair the Chrome Extension (MV3) to read the active browser tab.'
          : 'Reading visible content from the active Chrome tab.',
    });
  }

  if (/\b(previous|prev|next|switch)\s+tab\b/i.test(lower)) {
    const dir = /\b(previous|prev)\b/i.test(lower) ? 'previous' : 'next';
    steps.push({
      id: nextStepId(),
      title: `Switch to ${dir} tab`,
      kind: 'switch_tab',
      target: chromeTarget,
      deviceLabel: 'Chrome',
      capability: chromeCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      query: dir,
      detail: chromeCap === 'requires_companion' ? 'Requires paired Chrome Extension.' : undefined,
    });
  }

  if (/\bclose\s+(?:this|the|current)\s+tab\b/i.test(lower)) {
    steps.push({
      id: nextStepId(),
      title: 'Close current browser tab',
      kind: 'close_tab',
      target: chromeTarget,
      deviceLabel: 'Chrome',
      capability: chromeCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: true,
      confirmationReason: 'Closing an active browser tab requires confirmation.',
    });
  }

  // 7b-2. Scroll down / up, Go back, Reels navigation, Type text
  if (/\bscroll\s+(down|up)\b/i.test(lower) || /(?:కిందకు|పైకి)\s*స్క్రోల్/.test(effective)) {
    const dir = /\bup\b/i.test(lower) || /పైకి/.test(effective) ? 'up' : 'down';
    const scrollTarget: JarvisExecutionTarget =
      params.connectors.chromeExtension === 'connected'
        ? 'chrome_extension'
        : params.connectors.androidAgent === 'connected'
          ? 'android_companion'
          : 'desktop_companion';
    const scrollCap: JarvisStepCapability =
      params.connectors.chromeExtension === 'connected' ||
      params.connectors.androidAgent === 'connected' ||
      params.connectors.windowsAgent === 'connected'
        ? 'implemented'
        : 'requires_companion';
    steps.push({
      id: nextStepId(),
      title: `Scroll ${dir}`,
      kind: 'scroll',
      target: scrollTarget,
      deviceLabel: labelForTarget(scrollTarget),
      capability: scrollCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      query: dir,
      detail:
        scrollCap === 'requires_companion'
          ? 'Pair the Chrome Extension, Windows, or Android companion to scroll other apps.'
          : undefined,
    });
  }

  if (/\b(go|navigate)\s+back\b/i.test(lower) || /(?:వెనక్కి\s*వెళ్ళు|వెనక్కి)/.test(effective)) {
    const backTarget: JarvisExecutionTarget =
      params.connectors.chromeExtension === 'connected'
        ? 'chrome_extension'
        : params.connectors.androidAgent === 'connected'
          ? 'android_companion'
          : 'chrome_extension';
    const backCap: JarvisStepCapability =
      params.connectors.chromeExtension === 'connected' ||
      params.connectors.androidAgent === 'connected'
        ? 'implemented'
        : 'requires_companion';
    steps.push({
      id: nextStepId(),
      title: 'Go back to previous page',
      kind: 'go_back',
      target: backTarget,
      deviceLabel: labelForTarget(backTarget),
      capability: backCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      detail:
        backCap === 'requires_companion'
          ? 'Pair the Chrome Extension or Android companion to navigate back.'
          : undefined,
    });
  }

  if (/\b(next|previous|prev)\s+reel\b/i.test(lower) || /\bgo\s+to\s+the\s+next\s+reel\b/i.test(lower)) {
    const dir = /\b(previous|prev)\b/i.test(lower) ? 'previous' : 'next';
    const reelTarget: JarvisExecutionTarget =
      params.connectors.androidAgent === 'connected' ? 'android_companion' : 'chrome_extension';
    const reelCap: JarvisStepCapability =
      params.connectors.androidAgent === 'connected' || params.connectors.chromeExtension === 'connected'
        ? 'implemented'
        : 'requires_companion';
    steps.push({
      id: nextStepId(),
      title: `Go to ${dir} Instagram reel`,
      kind: 'reel_nav',
      target: reelTarget,
      deviceLabel: labelForTarget(reelTarget),
      capability: reelCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      query: dir,
      detail:
        reelCap === 'requires_companion'
          ? 'Pair the Chrome Extension or Android companion to switch Instagram Reels.'
          : undefined,
    });
  }

  const mentionsInstagramAction =
    (/\binstagram\b/i.test(lower) || /\binsta\b/i.test(lower) || /\bdm\b/i.test(lower)) &&
    /\b(send|reply|dm|post|publish|comment|delete|upload)\b/i.test(lower);
  if (mentionsInstagramAction) {
    const isDestructive = /\b(delete|remove)\b/i.test(lower);
    const igTarget: JarvisExecutionTarget =
      params.connectors.androidAgent === 'connected' ? 'android_companion' : 'chrome_extension';
    const igCap: JarvisStepCapability =
      params.connectors.androidAgent === 'connected' || params.connectors.chromeExtension === 'connected'
        ? 'implemented'
        : 'requires_companion';
    steps.push({
      id: nextStepId(),
      title: isDestructive ? 'Confirm Instagram deletion' : 'Confirm Instagram action',
      kind: 'instagram_action',
      target: igTarget,
      deviceLabel: 'Instagram',
      capability: igCap,
      parallelGroup: 0,
      status: 'awaiting_confirmation',
      requiresConfirmation: true,
      confirmationReason: isDestructive
        ? 'Deleting Instagram content requires your explicit confirmation.'
        : 'Sending messages, posting, or commenting on Instagram requires your explicit confirmation.',
      detail:
        igCap === 'requires_companion'
          ? 'Confirmation required. Pair the Chrome Extension or Android companion to run inside Instagram.'
          : undefined,
    });
  }

  const typeMatch = effective.match(/\btype\s+(?:this(?:\s+message)?[:,\s]+)?(.+)$/i);
  if (typeMatch?.[1] && !wantsWhatsAppMsg) {
    const textToType = typeMatch[1].trim().replace(/^["']|["']$/g, '').slice(0, 400);
    if (textToType) {
      const typeTarget: JarvisExecutionTarget =
        params.connectors.windowsAgent === 'connected'
          ? 'desktop_companion'
          : params.connectors.chromeExtension === 'connected'
            ? 'chrome_extension'
            : 'desktop_companion';
      const typeCap: JarvisStepCapability =
        params.connectors.windowsAgent === 'connected' ||
        params.connectors.chromeExtension === 'connected'
          ? 'implemented'
          : 'requires_companion';
      steps.push({
        id: nextStepId(),
        title: `Type "${textToType.slice(0, 40)}${textToType.length > 40 ? '…' : ''}"`,
        kind: 'type_text',
        target: typeTarget,
        deviceLabel: labelForTarget(typeTarget),
        capability: typeCap,
        parallelGroup: 0,
        status: 'pending',
        requiresConfirmation: false,
        messageBody: textToType,
        detail:
          typeCap === 'requires_companion'
            ? 'Pair the Chrome Extension or Windows companion to type into external apps.'
            : undefined,
      });
    }
  }

  // 7c. Windows / Desktop natural commands: downloads, recent files, Chrome/Settings, media playback
  const winCap: JarvisStepCapability =
    params.connectors.windowsAgent === 'connected' ? 'implemented' : 'requires_companion';

  if (/\bopen\s+(?:my\s+)?downloads?\b/i.test(lower)) {
    steps.push({
      id: nextStepId(),
      title: 'Open Downloads folder',
      kind: 'open_downloads',
      target: 'desktop_companion',
      deviceLabel: 'Windows',
      capability: winCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      detail: winCap === 'requires_companion' ? 'Requires paired Windows companion.' : undefined,
    });
  }

  if (/\bopen\s+(?:my\s+)?recent\s+files?\b/i.test(lower)) {
    steps.push({
      id: nextStepId(),
      title: 'Open Recent Files',
      kind: 'open_recent_files',
      target: 'desktop_companion',
      deviceLabel: 'Windows',
      capability: winCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      detail: winCap === 'requires_companion' ? 'Requires paired Windows companion.' : undefined,
    });
  }

  // 7c-0. Switch back / return to previous app
  if (
    /\b(?:switch\s+back|return\s+to\s+(?:the\s+)?previous\s+app|go\s+back\s+to\s+(?:the\s+)?previous\s+app|previous\s+app)\b/i.test(
      lower,
    ) ||
    /(?:ముందు\s*యాప్|మునుపటి\s*యాప్)/.test(effective)
  ) {
    const targetApp = sessionContext.previousApp || null;
    const prevSite = findSiteByAppId(targetApp);
    const switchTarget: JarvisExecutionTarget =
      params.connectors.windowsAgent === 'connected'
        ? 'desktop_companion'
        : params.connectors.androidAgent === 'connected'
          ? 'android_companion'
          : params.connectors.chromeExtension === 'connected'
            ? 'chrome_extension'
            : 'browser_api';
    const switchCap: JarvisStepCapability =
      prevSite ||
      params.connectors.windowsAgent === 'connected' ||
      params.connectors.androidAgent === 'connected' ||
      params.connectors.chromeExtension === 'connected'
        ? 'implemented'
        : 'requires_companion';
    const label = prevSite?.label || (targetApp ? targetApp.toUpperCase() : 'previous app');
    steps.push({
      id: nextStepId(),
      title: targetApp ? `Switch back to ${label}` : 'Switch to previous app',
      kind: 'switch_app',
      target: switchTarget,
      deviceLabel: labelForTarget(switchTarget),
      capability: switchCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      appId: targetApp || undefined,
      url: prevSite?.url,
      detail:
        switchCap === 'requires_companion'
          ? 'Pair the Windows or Android companion to switch between native apps.'
          : undefined,
    });
    if (targetApp) {
      sessionContext = transitionActiveApp(sessionContext, targetApp);
    }
  }

  // 7c-1. Close [app] command (confirmation-gated for safety)
  const closeAppMatch = effective.match(/\bclose\s+(?:the\s+|app\s+)?(chrome|edge|firefox|youtube|whatsapp|instagram|spotify|vscode|notepad|calculator|explorer|paint)\b/i);
  if (closeAppMatch?.[1]) {
    const appToClose = closeAppMatch[1].toLowerCase();
    const closeTarget: JarvisExecutionTarget =
      params.connectors.windowsAgent === 'connected'
        ? 'desktop_companion'
        : params.connectors.androidAgent === 'connected'
          ? 'android_companion'
          : 'desktop_companion';
    const closeCap: JarvisStepCapability =
      params.connectors.windowsAgent === 'connected' || params.connectors.androidAgent === 'connected'
        ? 'implemented'
        : 'requires_companion';
    steps.push({
      id: nextStepId(),
      title: `Close ${closeAppMatch[1]}`,
      kind: 'close_app',
      target: closeTarget,
      deviceLabel: labelForTarget(closeTarget),
      capability: closeCap,
      parallelGroup: 0,
      status: 'awaiting_confirmation',
      requiresConfirmation: true,
      confirmationReason: `Closing ${closeAppMatch[1]} requires your explicit confirmation.`,
      appId: appToClose,
      detail:
        closeCap === 'requires_companion'
          ? 'Pair the Windows or Android companion to close native applications.'
          : undefined,
    });
  }

  // 7c-2. Volume & full media controls (Play, Pause, Resume, Next, Previous, Stop, Volume up/down, Mute, Play Nth result)
  const mediaTarget: JarvisExecutionTarget =
    params.connectors.chromeExtension === 'connected' && sessionContext.activeApp === 'youtube'
      ? 'chrome_extension'
      : params.connectors.windowsAgent === 'connected'
        ? 'desktop_companion'
        : params.connectors.chromeExtension === 'connected'
          ? 'chrome_extension'
          : params.connectors.androidAgent === 'connected'
            ? 'android_companion'
            : 'desktop_companion';
  const mediaCap: JarvisStepCapability =
    params.connectors.windowsAgent === 'connected' ||
    params.connectors.chromeExtension === 'connected' ||
    params.connectors.androidAgent === 'connected'
      ? 'implemented'
      : 'requires_companion';

  if (isTanglishVolumeUp(effective)) {
    steps.push({
      id: nextStepId(),
      title: 'Increase volume',
      kind: 'media_control',
      target: params.connectors.windowsAgent === 'connected' ? 'desktop_companion' : mediaTarget,
      deviceLabel: labelForTarget(params.connectors.windowsAgent === 'connected' ? 'desktop_companion' : mediaTarget),
      capability: mediaCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      query: 'volume_up',
      detail: mediaCap === 'requires_companion' ? 'Pair Windows, Android, or Chrome companion to adjust volume.' : undefined,
    });
  } else if (isTanglishVolumeDown(effective)) {
    steps.push({
      id: nextStepId(),
      title: 'Decrease volume',
      kind: 'media_control',
      target: params.connectors.windowsAgent === 'connected' ? 'desktop_companion' : mediaTarget,
      deviceLabel: labelForTarget(params.connectors.windowsAgent === 'connected' ? 'desktop_companion' : mediaTarget),
      capability: mediaCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      query: 'volume_down',
      detail: mediaCap === 'requires_companion' ? 'Pair Windows, Android, or Chrome companion to adjust volume.' : undefined,
    });
  } else if (/\bmute(?:\s+(?:volume|audio|sound|music))?\b/i.test(lower)) {
    steps.push({
      id: nextStepId(),
      title: 'Mute audio',
      kind: 'media_control',
      target: params.connectors.windowsAgent === 'connected' ? 'desktop_companion' : mediaTarget,
      deviceLabel: labelForTarget(params.connectors.windowsAgent === 'connected' ? 'desktop_companion' : mediaTarget),
      capability: mediaCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      query: 'mute',
    });
  } else if (isTanglishStopMusic(effective)) {
    steps.push({
      id: nextStepId(),
      title: 'Stop playback',
      kind: 'media_control',
      target: mediaTarget,
      deviceLabel: labelForTarget(mediaTarget),
      capability: mediaCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      query: 'stop',
      detail: mediaCap === 'requires_companion' ? 'Pair Chrome Extension or Windows companion to stop playback.' : undefined,
    });
  } else if (/\b(?:pause|resume)\s+(?:the\s+)?(?:music|media|video|song|playback)\b/i.test(lower) || /^(?:pause|resume)$/i.test(lower.trim())) {
    const isPause = /\bpause\b/i.test(lower);
    steps.push({
      id: nextStepId(),
      title: isPause ? 'Pause playback' : 'Resume playback',
      kind: 'media_control',
      target: mediaTarget,
      deviceLabel: labelForTarget(mediaTarget),
      capability: mediaCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      query: isPause ? 'pause' : 'resume',
      detail: mediaCap === 'requires_companion' ? 'Pair Chrome Extension or Windows companion to control playback.' : undefined,
    });
  } else if (/\bplay\s+(?:music|media|video|playback)\b/i.test(lower)) {
    steps.push({
      id: nextStepId(),
      title: 'Toggle media playback',
      kind: 'media_control',
      target: mediaTarget,
      deviceLabel: labelForTarget(mediaTarget),
      capability: mediaCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      query: 'play_pause',
      detail: mediaCap === 'requires_companion' ? 'Pair Chrome Extension or Windows companion to control playback.' : undefined,
    });
  } else if (isTanglishNextSong(effective)) {
    steps.push({
      id: nextStepId(),
      title: 'Skip to next track',
      kind: 'media_control',
      target: mediaTarget,
      deviceLabel: labelForTarget(mediaTarget),
      capability: mediaCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      query: 'next',
    });
  } else if (isTanglishPrevSong(effective)) {
    steps.push({
      id: nextStepId(),
      title: 'Go to previous track',
      kind: 'media_control',
      target: mediaTarget,
      deviceLabel: labelForTarget(mediaTarget),
      capability: mediaCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      query: 'previous',
    });
  }

  // 7c-3. Play contextual song/result ("Play this song", "Play the second result", "Play Naa Songs")
  const playThisMatch = /\bplay\s+(?:this|the\s+first|the\s+second|the\s+third|the\s+fourth|the\s+fifth|first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)(?:\s+(?:one|song|video|result|track))?\b/i.test(lower);
  if (playThisMatch && !steps.some((s) => s.kind === 'media_control')) {
    const resultIndex = parseOrdinalIndex(lower) ?? 0;
    const ytTarget: JarvisExecutionTarget =
      params.connectors.chromeExtension === 'connected' ? 'chrome_extension' : mediaTarget;
    const ytCap: JarvisStepCapability =
      params.connectors.chromeExtension === 'connected' || params.connectors.windowsAgent === 'connected'
        ? 'implemented'
        : 'requires_companion';
    steps.push({
      id: nextStepId(),
      title: `Play result #${resultIndex + 1}${sessionContext.lastSearchQuery ? ` (${sessionContext.lastSearchQuery})` : ''}`,
      kind: 'media_control',
      target: ytTarget,
      deviceLabel: labelForTarget(ytTarget),
      capability: ytCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      query: 'play_result',
      resultIndex,
      appId: sessionContext.lastMediaApp || sessionContext.lastSearchSite || 'youtube',
      detail:
        ytCap === 'requires_companion'
          ? 'Open the video directly, or pair the Chrome Extension to start and verify playback automatically.'
          : 'Will click the requested result and verify playback started.',
    });
  }

  if (/\b(?:open|launch|start)\s+(?:google\s+)?chrome\b/i.test(normalizedAlias) || /క్రోమ్\s*(?:ఓపెన్|తెరువు)/.test(effective)) {
    steps.push({
      id: nextStepId(),
      title: 'Open Google Chrome',
      kind: 'open_app',
      target: 'desktop_companion',
      deviceLabel: 'Windows',
      capability: winCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      appId: 'chrome',
      detail: winCap === 'requires_companion' ? 'Pair the Windows companion to launch and verify Chrome.' : undefined,
    });
    sessionContext = transitionActiveApp(sessionContext, 'chrome');
  }

  if (/\bopen\s+settings\b/i.test(lower)) {
    const settingsTarget: JarvisExecutionTarget =
      params.connectors.androidAgent === 'connected' ? 'android_companion' : 'desktop_companion';
    const settingsCap: JarvisStepCapability =
      params.connectors.androidAgent === 'connected' || params.connectors.windowsAgent === 'connected'
        ? 'implemented'
        : 'requires_companion';
    steps.push({
      id: nextStepId(),
      title: 'Open device Settings',
      kind: 'open_app',
      target: settingsTarget,
      deviceLabel: labelForTarget(settingsTarget),
      capability: settingsCap,
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      appId: 'settings',
      detail: settingsCap === 'requires_companion' ? 'Requires paired Windows or Android companion.' : undefined,
    });
  }

  // 8. Browser / Website navigation & search (English, Telugu, Tanglish, Hindi)
  const mentionsOpenOrSearch =
    /\b(open|launch|go to|navigate to|visit|search|find|play|cheyi|cheyyi|chesi|vethuku|theruvu)\b/i.test(lower) ||
    /(ఓపెన్|తెరవ|తెరువు|వెతుకు|వెతక|సెర్చ్|చూపించు|చేయి|చెయ్యి|खोलो|खोजो|सर्च)/.test(effective);

  let firstOpenUrl: string | undefined;
  let firstOpenLabel: string | undefined;

  if (mentionsOpenOrSearch) {
    for (const site of KNOWN_SITES) {
      if (site.appId === 'whatsapp' && wantsWhatsAppMsg) continue;
      if (site.appId === 'gmail' && steps.some((s) => s.kind.startsWith('gmail_'))) continue;
      if (downloadedIds.has(site.appId)) continue;
      if (!site.keys.some((k) => normalizedAlias.includes(k) || lower.includes(k))) continue;

      const searchQ = site.searchUrl ? extractSearchQueryForSite(effective, site.keys) : null;
      const targetUrl = searchQ && site.searchUrl ? site.searchUrl(searchQ) : site.url;
      const title = searchQ ? `Open ${site.label} and search "${searchQ}"` : `Open ${site.label}`;
      if (!firstOpenUrl) {
        firstOpenUrl = targetUrl;
        firstOpenLabel = searchQ ? `${site.label} (${searchQ})` : site.label;
      }
      const navTarget: JarvisExecutionTarget =
        params.connectors.chromeExtension === 'connected' ? 'chrome_extension' : 'browser_api';
      steps.push({
        id: nextStepId(),
        title,
        kind: searchQ ? 'search_website' : 'open_website',
        target: navTarget,
        deviceLabel: labelForTarget(navTarget),
        capability: 'implemented',
        parallelGroup: 0,
        status: 'pending',
        requiresConfirmation: false,
        appId: site.appId,
        query: searchQ || undefined,
        url: targetUrl,
      });
      sessionContext = {
        ...transitionActiveApp(sessionContext, site.appId),
        lastSearchSite: site.searchUrl ? site.appId : sessionContext.lastSearchSite ?? null,
        lastSearchQuery: searchQ || sessionContext.lastSearchQuery || null,
        lastMediaApp: site.appId === 'youtube' || site.appId === 'spotify' ? site.appId : sessionContext.lastMediaApp ?? null,
        lastMediaQuery:
          (site.appId === 'youtube' || site.appId === 'spotify') && searchQ
            ? searchQ
            : sessionContext.lastMediaQuery ?? null,
      };
    }
  }

  // 8b. Telugu / English / Tanglish music search & strict autoplay planning
  const musicIntent = parseMusicIntent(effective, {
    defaultService: sessionContext.lastMediaApp === 'spotify' ? 'spotify' : 'youtube',
  });
  if (musicIntent && !steps.some((s) => s.kind === 'search_website' || s.kind === 'media_control')) {
    const serviceLabel =
      musicIntent.service === 'youtube_music'
        ? 'YouTube Music'
        : musicIntent.service === 'spotify'
          ? 'Spotify'
          : 'YouTube';
    firstOpenUrl = firstOpenUrl || musicIntent.searchUrl;
    firstOpenLabel = firstOpenLabel || `${serviceLabel} (${musicIntent.searchQuery})`;
    const navTarget: JarvisExecutionTarget =
      params.connectors.chromeExtension === 'connected' ? 'chrome_extension' : 'browser_api';
    steps.push({
      id: nextStepId(),
      title: `Search ${serviceLabel} for "${musicIntent.searchQuery}"`,
      kind: 'search_website',
      target: navTarget,
      deviceLabel: labelForTarget(navTarget),
      capability: 'implemented',
      parallelGroup: 0,
      status: 'pending',
      requiresConfirmation: false,
      appId: musicIntent.service,
      query: musicIntent.searchQuery,
      url: musicIntent.searchUrl,
      preferTelugu: musicIntent.preferTelugu,
      service: musicIntent.service,
    });
    if (musicIntent.action === 'play') {
      steps.push({
        id: nextStepId(),
        title: musicIntent.preferTelugu
          ? `Play verified Telugu match for "${musicIntent.cleanedQuery}"`
          : `Play top result for "${musicIntent.cleanedQuery}"`,
        kind: 'media_control',
        target: params.connectors.chromeExtension === 'connected' ? 'chrome_extension' : mediaTarget,
        deviceLabel: labelForTarget(params.connectors.chromeExtension === 'connected' ? 'chrome_extension' : mediaTarget),
        capability:
          params.connectors.chromeExtension === 'connected'
            ? 'implemented'
            : 'requires_companion',
        parallelGroup: 1,
        status: 'pending',
        requiresConfirmation: false,
        query: 'play_result',
        resultIndex: 0,
        appId: musicIntent.service,
        preferTelugu: musicIntent.preferTelugu,
        service: musicIntent.service,
        detail:
          params.connectors.chromeExtension === 'connected'
            ? 'Will prioritize Telugu results and verify playback started.'
            : 'Opened search results. Pair the Chrome Extension to auto-select the Telugu result and verify playback.',
      });
    }
    sessionContext = {
      ...transitionActiveApp(sessionContext, musicIntent.service),
      lastSearchSite: musicIntent.service,
      lastSearchQuery: musicIntent.searchQuery,
      lastMediaApp: musicIntent.service,
      lastMediaQuery: musicIntent.searchQuery,
    };
  }

  // 8c. Play named song/video fallback (kept only when musicIntent didn't trigger)
  const playNamedMatch = effective.match(/\bplay\s+(?!this\b|that\b|music\b|media\b|video\b|playback\b|the\s+(?:first|second|third|fourth|fifth)\b)(.+)$/i);
  if (
    playNamedMatch?.[1] &&
    !steps.some((s) => s.kind === 'search_website' || s.kind === 'media_control')
  ) {
    const songQuery = cleanSearchNoise(playNamedMatch[1], ['on youtube', 'youtube', 'spotify', 'song', 'video']);
    const effectiveQuery = songQuery || playNamedMatch[1].trim();
    if (effectiveQuery) {
      const targetSite =
        sessionContext.lastMediaApp === 'spotify'
          ? findSiteByAppId('spotify')!
          : findSiteByAppId('youtube')!;
      const targetUrl = targetSite.searchUrl!(effectiveQuery);
      firstOpenUrl = firstOpenUrl || targetUrl;
      firstOpenLabel = firstOpenLabel || `${targetSite.label} (${effectiveQuery})`;
      const navTarget: JarvisExecutionTarget =
        params.connectors.chromeExtension === 'connected' ? 'chrome_extension' : 'browser_api';
      steps.push({
        id: nextStepId(),
        title: `Search ${targetSite.label} for "${effectiveQuery}"`,
        kind: 'search_website',
        target: navTarget,
        deviceLabel: labelForTarget(navTarget),
        capability: 'implemented',
        parallelGroup: 0,
        status: 'pending',
        requiresConfirmation: false,
        appId: targetSite.appId,
        query: effectiveQuery,
        url: targetUrl,
      });
      steps.push({
        id: nextStepId(),
        title: `Play top result for "${effectiveQuery}"`,
        kind: 'media_control',
        target: params.connectors.chromeExtension === 'connected' ? 'chrome_extension' : mediaTarget,
        deviceLabel: labelForTarget(params.connectors.chromeExtension === 'connected' ? 'chrome_extension' : mediaTarget),
        capability:
          params.connectors.chromeExtension === 'connected'
            ? 'implemented'
            : 'requires_companion',
        parallelGroup: 1,
        status: 'pending',
        requiresConfirmation: false,
        query: 'play_result',
        resultIndex: 0,
        appId: targetSite.appId,
        detail:
          params.connectors.chromeExtension === 'connected'
            ? 'Will click the top result and verify playback started.'
            : 'Opened search results. Pair the Chrome Extension to auto-play and verify.',
      });
      sessionContext = {
        ...transitionActiveApp(sessionContext, targetSite.appId),
        lastSearchSite: targetSite.appId,
        lastSearchQuery: effectiveQuery,
        lastMediaApp: targetSite.appId,
        lastMediaQuery: effectiveQuery,
      };
    }
  }

  // 9. Context-aware standalone search (uses active/last search site like YouTube if active!)
  const isStandaloneSearch =
    /\b(search(?:\s+for)?|look\s+up|vethuku)\b/i.test(lower) ||
    /(వెతుకు|వెతకండి|సెర్చ్|ఖోజో|खोजो|सर्च)/.test(effective);
  if (!steps.some((s) => s.kind === 'search_website') && isStandaloneSearch) {
    const q = cleanSearchNoise(effective, ['google', 'గూగుల్', 'గూగల్', 'गूगल']).replace(
      /,?\s+and\s+(?:summarize|prepare|draft|send|read|open)\b.*$/i,
      '',
    ).trim();
    if (q) {
      const explicitGoogle = /\bgoogle\b/i.test(lower) || /(గూగుల్|గూగల్|गूगल)/.test(effective);
      const contextSite =
        !explicitGoogle && sessionContext.activeApp
          ? findSiteByAppId(sessionContext.activeApp)
          : !explicitGoogle && sessionContext.lastSearchSite
            ? findSiteByAppId(sessionContext.lastSearchSite)
            : null;
      const searchSite = contextSite?.searchUrl ? contextSite : findSiteByAppId('google')!;
      const url = searchSite.searchUrl!(q);
      firstOpenUrl = url;
      firstOpenLabel = `${searchSite.label} (${q})`;
      const searchTarget: JarvisExecutionTarget =
        params.connectors.chromeExtension === 'connected' ? 'chrome_extension' : 'browser_api';
      steps.push({
        id: nextStepId(),
        title: `Search ${searchSite.label} for "${q}"`,
        kind: 'search_website',
        target: searchTarget,
        deviceLabel: labelForTarget(searchTarget),
        capability: 'implemented',
        parallelGroup: 0,
        status: 'pending',
        requiresConfirmation: false,
        appId: searchSite.appId,
        query: q,
        url,
      });
      sessionContext = {
        ...transitionActiveApp(sessionContext, searchSite.appId),
        lastSearchSite: searchSite.appId,
        lastSearchQuery: q,
        lastMediaApp: searchSite.appId === 'youtube' || searchSite.appId === 'spotify' ? searchSite.appId : sessionContext.lastMediaApp ?? null,
        lastMediaQuery:
          searchSite.appId === 'youtube' || searchSite.appId === 'spotify'
            ? q
            : sessionContext.lastMediaQuery ?? null,
      };
    }
  }

  if (steps.length > 0) {
    let spoken: string;
    if (steps.length === 1) {
      if (steps[0].kind === 'search_website' && steps[0].query) {
        spoken = language.startsWith('te')
          ? `${firstOpenLabel || steps[0].query} ఓపెన్ చేస్తున్నాను.`
          : language.startsWith('hi')
            ? `${firstOpenLabel || steps[0].query} खोल रहा हूँ।`
            : `Opening ${firstOpenLabel || 'your search'}.`;
      } else if (steps[0].kind === 'open_website') {
        spoken = language.startsWith('te')
          ? `${firstOpenLabel || steps[0].title} ఓపెన్ చేస్తున్నాను.`
          : language.startsWith('hi')
            ? `${firstOpenLabel || steps[0].title} खोल रहा हूँ।`
            : `${steps[0].title}.`;
      } else {
        spoken = `${steps[0].title}.`;
      }
    } else {
      spoken = language.startsWith('te')
        ? `${steps.length} టాస్కులు చేస్తున్నాను.`
        : `Working on ${steps.length} tasks.`;
    }
    return {
      kind: 'task_plan',
      language,
      spokenText: spoken,
      islandState: 'executing',
      steps,
      pendingSlot: null,
      openGmail,
      gmailQuery,
      openUrl: firstOpenUrl,
      openLabel: firstOpenLabel,
      sessionContext,
    };
  }

  // 10. Fall back to central NEXORA AI conversational reply
  return {
    kind: 'conversation',
    language,
    spokenText: '',
    islandState: 'thinking',
    steps: [],
    pendingSlot: null,
    sessionContext,
  };
}
