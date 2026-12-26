import { isValidNavigationUrl, normalizeAppId } from './skySecurity.ts';

export type SkyVoiceIntentKind =
  | 'stop_task'
  | 'send_message'
  | 'delete_data'
  | 'purchase'
  | 'read_messages'
  | 'generate_image'
  | 'create_document'
  | 'remember'
  | 'search_conversations'
  | 'manage_tasks'
  | 'autonomous_task'
  | 'open_website'
  | 'open_app'
  | 'search_web'
  | 'conversation';

export interface ClassifiedVoiceCommand {
  intent: SkyVoiceIntentKind;
  taskName: string;
  toolUsed: string;
  language: string;
  targetUrl?: string;
  targetSiteName?: string;
  targetAppId?: string;
  targetAppLabel?: string;
  query?: string;
  memoryText?: string;
  recipient?: string;
  messageText?: string;
  sensitive: boolean;
  sensitiveReason?: string;
}

const KNOWN_SITES: Array<{ keys: string[]; name: string; url: string }> = [
  { keys: ['youtube', 'యూట్యూబ్', 'यूट्यूब'], name: 'YouTube', url: 'https://www.youtube.com' },
  { keys: ['google', 'గూగుల్', 'गूगल'], name: 'Google', url: 'https://www.google.com' },
  { keys: ['gmail', 'జీమెయిల్', 'जीमेल'], name: 'Gmail', url: 'https://mail.google.com' },
  { keys: ['whatsapp', 'వాట్సాప్', 'व्हाट्सएप'], name: 'WhatsApp Web', url: 'https://web.whatsapp.com' },
  { keys: ['google maps', 'maps', 'మ్యాప్స్'], name: 'Google Maps', url: 'https://maps.google.com' },
  { keys: ['github', 'గిట్ హబ్', 'గిట్‌హబ్'], name: 'GitHub', url: 'https://github.com' },
  { keys: ['wikipedia', 'వికీపీడియా'], name: 'Wikipedia', url: 'https://www.wikipedia.org' },
  { keys: ['instagram', 'ఇన్‌స్టాగ్రామ్', 'इंस्टाग्राम'], name: 'Instagram', url: 'https://www.instagram.com' },
  { keys: ['linkedin', 'లింక్డ్ఇన్'], name: 'LinkedIn', url: 'https://www.linkedin.com' },
  { keys: ['twitter', 'x.com'], name: 'X', url: 'https://x.com' },
  { keys: ['spotify', 'స్పాటిఫై'], name: 'Spotify', url: 'https://open.spotify.com' },
  { keys: ['netflix', 'నెట్‌ఫ్లిక్స్'], name: 'Netflix', url: 'https://www.netflix.com' },
  { keys: ['amazon', 'అమెజాన్', 'अमेज़न'], name: 'Amazon', url: 'https://www.amazon.in' },
  { keys: ['flipkart', 'ఫ్లిప్‌కార్ట్'], name: 'Flipkart', url: 'https://www.flipkart.com' },
  { keys: ['chatgpt'], name: 'ChatGPT', url: 'https://chatgpt.com' },
];

export function detectLanguageFromText(text: string): string {
  const value = (text || '').trim();
  if (/[\u0C00-\u0C7F]/.test(value)) return 'te-IN'; // Telugu
  if (/[\u0900-\u097F]/.test(value)) return 'hi-IN'; // Hindi / Devanagari
  if (/[\u0B80-\u0BFF]/.test(value)) return 'ta-IN'; // Tamil
  if (/[\u0D00-\u0D7F]/.test(value)) return 'ml-IN'; // Malayalam
  if (/[\u0C80-\u0CFF]/.test(value)) return 'kn-IN'; // Kannada
  return 'en-US';
}

export function resolveSiteFromText(text: string): { name: string; url: string } | null {
  const trimmed = (text || '').trim();
  const explicitUrlMatch = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
  if (explicitUrlMatch && isValidNavigationUrl(explicitUrlMatch[0])) {
    try {
      const u = new URL(explicitUrlMatch[0]);
      return { name: u.hostname, url: u.toString() };
    } catch {
      return null;
    }
  }
  const lower = trimmed.toLowerCase();
  for (const site of KNOWN_SITES) {
    if (site.keys.some((k) => lower.includes(k))) {
      return { name: site.name, url: site.url };
    }
  }
  const domainMatch = lower.match(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|in|io|ai|gov|edu))\b/);
  if (domainMatch) {
    const candidate = `https://${domainMatch[1]}`;
    if (isValidNavigationUrl(candidate)) {
      return { name: domainMatch[1], url: candidate };
    }
  }
  return null;
}

export function classifyVoiceCommand(rawText: string, hintLanguage?: string): ClassifiedVoiceCommand {
  const text = (rawText || '').trim();
  const lower = text.toLowerCase();
  const detectedLang = detectLanguageFromText(text);
  const language =
    detectedLang !== 'en-US'
      ? detectedLang
      : hintLanguage && /^[a-z]{2}-[A-Z]{2}$/.test(hintLanguage)
        ? hintLanguage
        : 'en-US';

  // 1. Stop current task
  if (
    /^(?:stop|stop it|stop now|cancel task|stop the task|stop current task|halt)\b/i.test(text) ||
    /^(?:ఆపు|ఆపేయ్|ఆపండి|టాస్క్ ఆపు|रोको|बंद करो)/i.test(text) ||
    /\b(stop the current task|cancel the current task|stop this task)\b/i.test(lower)
  ) {
    return {
      intent: 'stop_task',
      taskName: 'Stop active task',
      toolUsed: 'task_controller',
      language,
      sensitive: false,
    };
  }

  // 2. Sensitive actions: send message / email
  if (
    /\b(send (?:a |an |the )?(?:message|msg|text|whatsapp|sms|email|mail))\b/i.test(lower) ||
    /(మెసేజ్ పంప|సందేశం పంప|మెయిల్ పంప|संदेश भेज|मैसेज भेज)/i.test(text)
  ) {
    const toMatch = text.match(/\bto\s+([a-zA-Z0-9._@+\s-]{1,40}?)(?:\s+(?:saying|that|:|-)|$)/i);
    const bodyMatch = text.match(/\b(?:saying|that)\s+(.+)$/i);
    return {
      intent: 'send_message',
      taskName: 'Prepare message (approval required)',
      toolUsed: 'messaging',
      language,
      recipient: toMatch ? toMatch[1].trim() : undefined,
      messageText: bodyMatch ? bodyMatch[1].trim() : undefined,
      sensitive: true,
      sensitiveReason: 'Sending a message or email requires your explicit confirmation.',
    };
  }

  // 3. Sensitive actions: purchases / payments
  if (
    /\b(buy|purchase|order|checkout|pay\s+|transfer money|send money|upi)\b/i.test(lower) ||
    /(కొనుగోలు|పేమెంట్|డబ్బు పంప|खरीद|पेमेंट)/i.test(text)
  ) {
    return {
      intent: 'purchase',
      taskName: 'Purchase / payment request (approval required)',
      toolUsed: 'payments',
      language,
      sensitive: true,
      sensitiveReason: 'Purchases and financial transactions always require your explicit confirmation.',
    };
  }

  // 4. Sensitive actions: delete data
  if (
    /\b(delete all|permanently delete|clear all history|erase my|wipe my|delete my account|delete my)\b/i.test(lower) ||
    /(అన్నీ డిలీట్|మొత్తం తొలగించు|सब डिलीट)/i.test(text)
  ) {
    return {
      intent: 'delete_data',
      taskName: 'Delete data request (approval required)',
      toolUsed: 'data_control',
      language,
      sensitive: true,
      sensitiveReason: 'Deleting personal data requires your explicit confirmation.',
    };
  }

  // 5. Generate image
  if (
    /\b(generate (?:an? )?(?:image|picture|photo|logo|poster|illustration)|create (?:an? )?(?:image|picture|photo|logo|poster)|draw (?:a |an )?)\b/i.test(lower) ||
    /(చిత్రం తయారు|ఇమేజ్ తయారు|ఫోటో క్రియేట్|इमेज बना|चित्र बना)/i.test(text)
  ) {
    return {
      intent: 'generate_image',
      taskName: 'Generate AI image',
      toolUsed: 'image_generator',
      language,
      query: text,
      sensitive: false,
    };
  }

  // 6. Create a document
  if (
    /\b(create (?:a |an )?(?:document|doc|note|report|letter|resume|article|summary)|write (?:a |an )?(?:document|report|letter|email draft|article|proposal))\b/i.test(lower) ||
    /(డాక్యుమెంట్ తయారు|నోట్ తయారు|लेटर लिख|डॉक्यूमेंट बना)/i.test(text)
  ) {
    return {
      intent: 'create_document',
      taskName: 'Create document',
      toolUsed: 'document_builder',
      language,
      query: text,
      sensitive: false,
    };
  }

  // 7. Read messages
  if (
    /\b(read (?:my )?(?:messages|emails|inbox|mails|notifications)|check (?:my )?(?:messages|emails|inbox))\b/i.test(lower) ||
    /(నా మెసేజ్|నా మెయిల్స్ చదువు|मेरे मैसेज पढ़)/i.test(text)
  ) {
    return {
      intent: 'read_messages',
      taskName: 'Read messages',
      toolUsed: 'messaging',
      language,
      sensitive: false,
    };
  }

  // 8. Remember something
  if (
    /\b(remember (?:that|this)?|save to memory|don't forget)\b/i.test(lower) ||
    /(గుర్తుపెట్టుకో|గుర్తుంచుకో|మెమరీలో సేవ్|याद रख)/i.test(text)
  ) {
    const clean = text
      .replace(/^(?:please\s+)?(?:remember(?:\s+that|\s+this)?|save to memory|don't forget)\s*[:,-]?\s*/i, '')
      .replace(/(?:గుర్తుపెట్టుకో|గుర్తుంచుకో|మెమరీలో సేవ్ చేయి|మెమరీలో సేవ్|याद रखो|याद रखना)\s*$/i, '')
      .trim();
    return {
      intent: 'remember',
      taskName: 'Save to memory',
      toolUsed: 'memory_engine',
      language,
      memoryText: clean || text,
      sensitive: false,
    };
  }

  // 9. Search previous conversations / history
  if (
    /\b(search (?:my )?(?:previous |past |old )?(?:conversations|chats|history|voice history)|find (?:in )?(?:my )?(?:history|previous chats|past conversations)|what did (?:i|we) talk about)\b/i.test(lower) ||
    /(పాత చాట్|గత సంభాషణ|నా హిస్టరీ|पुरानी चैट|पिछली बातचीत)/i.test(text)
  ) {
    const q = text
      .replace(/^.*?\b(?:about|for)\s+/i, '')
      .trim();
    return {
      intent: 'search_conversations',
      taskName: 'Search previous conversations',
      toolUsed: 'history_search',
      language,
      query: q === text ? '' : q,
      sensitive: false,
    };
  }

  // 10. Start autonomous background task
  if (
    /\b(start (?:an? )?(?:autonomous |background )?task|run (?:an? )?(?:autonomous |background )?task|automate|work in background)\b/i.test(lower) ||
    /(ఆటోమేటిక్ టాస్క్|బ్యాక్ గ్రౌండ్ టాస్క్|बैकग्राउंड टास्क)/i.test(text)
  ) {
    return {
      intent: 'autonomous_task',
      taskName: 'Start autonomous background task',
      toolUsed: 'background_worker',
      language,
      query: text,
      sensitive: false,
    };
  }

  // 11. Manage tasks
  if (
    /\b(my tasks|list tasks|show tasks|manage (?:my )?tasks|pending tasks|add (?:a )?task|create (?:a )?task)\b/i.test(lower) ||
    /(నా టాస్కులు|టాస్క్ లిస్ట్|मेरे टास्क)/i.test(text)
  ) {
    return {
      intent: 'manage_tasks',
      taskName: 'Manage tasks',
      toolUsed: 'background_worker',
      language,
      query: text,
      sensitive: false,
    };
  }

  // 12. Open website or known web app
  const isOpenIntent =
    /\b(open|launch|go to|navigate to|visit)\b/i.test(lower) ||
    /(తెరవ|ఓపెన్ చేయి|ఓపెన్|खोलो|ओपन करो)/i.test(text);

  if (isOpenIntent) {
    const site = resolveSiteFromText(text);
    if (site) {
      return {
        intent: 'open_website',
        taskName: `Open ${site.name}`,
        toolUsed: 'browser_launcher',
        language,
        targetUrl: site.url,
        targetSiteName: site.name,
        sensitive: false,
      };
    }

    const appId = normalizeAppId(text);
    const knownApps = new Map<string, string>([
      ['chrome', 'Google Chrome'],
      ['edge', 'Microsoft Edge'],
      ['firefox', 'Firefox'],
      ['vscode', 'VS Code'],
      ['explorer', 'File Explorer'],
      ['notepad', 'Notepad'],
      ['calculator', 'Calculator'],
      ['settings', 'System Settings'],
      ['word', 'Microsoft Word'],
      ['excel', 'Microsoft Excel'],
      ['powerpoint', 'PowerPoint'],
      ['teams', 'Microsoft Teams'],
      ['slack', 'Slack'],
      ['spotify', 'Spotify'],
      ['vlc', 'VLC Player'],
      ['paint', 'Paint'],
    ]);
    if (knownApps.has(appId)) {
      const label = knownApps.get(appId)!;
      return {
        intent: 'open_app',
        taskName: `Open ${label}`,
        toolUsed: 'device_launcher',
        language,
        targetAppId: appId,
        targetAppLabel: label,
        sensitive: false,
      };
    }

    // Generic "open my application" request
    if (/\b(my app|application|app)\b/i.test(lower)) {
      return {
        intent: 'open_app',
        taskName: 'Open application',
        toolUsed: 'device_launcher',
        language,
        targetAppLabel: 'application',
        sensitive: false,
      };
    }
  }

  // 13. Search web / find information
  if (
    /\b(search (?:for )?|look up|find (?:information |info )?(?:about|on)|google )\b/i.test(lower) ||
    /(వెతుకు|సెర్చ్|సమాచారం|खोजो|सर्च करो)/i.test(text)
  ) {
    const cleanQuery = text
      .replace(/^(?:please\s+)?(?:search(?:\s+for)?|look\s+up|find(?:\s+information|\s+info)?(?:\s+about|\s+on)?|google)\s+/i, '')
      .trim();
    return {
      intent: 'search_web',
      taskName: `Search: ${(cleanQuery || text).slice(0, 60)}`,
      toolUsed: 'web_search',
      language,
      query: cleanQuery || text,
      sensitive: false,
    };
  }

  // 14. Natural conversation / Q&A
  return {
    intent: 'conversation',
    taskName: text.slice(0, 60) || 'Voice conversation',
    toolUsed: 'nexora_ai',
    language,
    query: text,
    sensitive: false,
  };
}

export function buildDocumentFilename(title: string): string {
  const safe = (title || 'nexora-document')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${safe || 'nexora-document'}.md`;
}
