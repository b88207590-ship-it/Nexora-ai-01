import crypto from 'node:crypto';
import { isValidNavigationUrl, normalizeAppId, validateActionStep } from './skySecurity.ts';
import type {
  SkyActionStep,
  SkyActionType,
  SkyConnectorStatuses,
  SkyConnectorTarget,
} from './skyTypes.ts';

export interface RoutedSkyPlan {
  detectedLanguage: string;
  target: SkyConnectorTarget;
  summary: string;
  steps: SkyActionStep[];
  requiresConnector: boolean;
  missingConnectorMessage?: string;
}

const SITE_MAP: Array<{ keys: string[]; name: string; url: string }> = [
  { keys: ['google ai studio', 'ai studio', 'aistudio'], name: 'Google AI Studio', url: 'https://aistudio.google.com' },
  { keys: ['youtube', 'యూట్యూబ్', 'यूट्यूब'], name: 'YouTube', url: 'https://www.youtube.com' },
  { keys: ['google', 'గూగుల్', 'गूगल'], name: 'Google', url: 'https://www.google.com' },
  { keys: ['gmail', 'జీమెయిల్', 'जीमेल'], name: 'Gmail', url: 'https://mail.google.com' },
  { keys: ['whatsapp', 'వాట్సాప్', 'व्हाट्सएप'], name: 'WhatsApp Web', url: 'https://web.whatsapp.com' },
  { keys: ['github', 'గిట్‌హబ్'], name: 'GitHub', url: 'https://github.com' },
  { keys: ['wikipedia', 'వికీపీడియా'], name: 'Wikipedia', url: 'https://www.wikipedia.org' },
  { keys: ['instagram', 'ఇన్‌స్టాగ్రామ్'], name: 'Instagram', url: 'https://www.instagram.com' },
  { keys: ['spotify', 'స్పాటిఫై'], name: 'Spotify', url: 'https://open.spotify.com' },
  { keys: ['maps', 'మ్యాప్స్'], name: 'Google Maps', url: 'https://maps.google.com' },
];

function makeStepId(idx: number): string {
  return `step_${idx + 1}_${crypto.randomBytes(3).toString('hex')}`;
}

function detectLanguage(text: string): string {
  if (/[\u0C00-\u0C7F]/.test(text)) return 'te-IN';
  if (/[\u0900-\u097F]/.test(text)) return 'hi-IN';
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta-IN';
  return 'en-US';
}

function resolveTargetSite(text: string): { name: string; url: string } | null {
  const urlMatch = text.match(/https?:\/\/[^\s"'<>]+/i);
  if (urlMatch && isValidNavigationUrl(urlMatch[0])) {
    try {
      const parsed = new URL(urlMatch[0]);
      return { name: parsed.hostname, url: parsed.toString() };
    } catch {
      return null;
    }
  }
  const lower = text.toLowerCase();
  for (const site of SITE_MAP) {
    if (site.keys.some((k) => lower.includes(k))) {
      return { name: site.name, url: site.url };
    }
  }
  return null;
}

export function resolveConnectorForActionType(
  actionType: SkyActionType,
  hint?: { preferAndroid?: boolean; preferChrome?: boolean },
): SkyConnectorTarget {
  if (
    actionType === 'new_tab' ||
    actionType === 'switch_tab' ||
    actionType === 'close_tab' ||
    actionType === 'get_active_tab' ||
    actionType === 'search_google' ||
    actionType === 'click_element' ||
    actionType === 'fill_input' ||
    actionType === 'go_back'
  ) {
    return 'chrome_extension';
  }
  if (actionType === 'navigate_url') {
    return hint?.preferChrome !== false ? 'chrome_extension' : 'desktop_companion';
  }
  if (actionType === 'explain_screen') {
    return 'backend_ai';
  }
  if (
    actionType === 'search_files' ||
    actionType === 'create_folder' ||
    actionType === 'rename_file' ||
    actionType === 'move_file' ||
    actionType === 'copy_file' ||
    actionType === 'open_document'
  ) {
    return 'desktop_companion';
  }
  if (
    hint?.preferAndroid &&
    (actionType === 'open_app' || actionType === 'switch_window' || actionType === 'scroll' || actionType === 'type_text')
  ) {
    return 'android_companion';
  }
  return 'desktop_companion';
}

export function checkConnectorAvailability(
  target: SkyConnectorTarget,
  connectors: SkyConnectorStatuses,
): { available: boolean; message?: string } {
  if (target === 'backend_ai') {
    return connectors.aiBackend === 'connected'
      ? { available: true }
      : { available: false, message: 'AI Backend is not configured.' };
  }
  if (target === 'chrome_extension') {
    return connectors.chromeExtension === 'connected'
      ? { available: true }
      : {
          available: false,
          message:
            'Chrome Extension (NEXORA SKY CONNECTOR) is disconnected. Install and pair chrome-extension/ to automate Chrome tabs and web pages.',
        };
  }
  if (target === 'android_companion') {
    return connectors.androidAgent === 'connected'
      ? { available: true }
      : {
          available: false,
          message:
            'Android Agent is disconnected. Install the Android Companion app and grant Accessibility & MediaProjection permissions first.',
        };
  }
  return connectors.windowsAgent === 'connected'
    ? { available: true }
    : {
        available: false,
        message:
          'Windows Desktop Companion is disconnected. Install and pair desktop-companion/ on your PC for real OS mouse, keyboard, file, and app control.',
      };
}

/**
 * Deterministic Unified Action Router for Telugu, English, and Hindi computer commands.
 * Guarantees each action routes strictly to the correct connector without shell execution.
 */
export function routeNaturalSkyCommand(
  rawCommand: string,
  connectors: SkyConnectorStatuses,
): RoutedSkyPlan | null {
  const text = (rawCommand || '').trim();
  const lower = text.toLowerCase();
  const lang = detectLanguage(text);

  // Explicit Android intent
  const mentionsAndroid = /\b(android|on my phone|mobile app|on phone|ఫోన్‌లో)\b/i.test(text);

  // 1. New Chrome tab + navigate (e.g., "కొత్త ట్యాబ్ ఓపెన్ చేసి Google AI Studioకి వెళ్ళు" / "Create a new tab and open Google AI Studio")
  if (
    /\b(new tab|open a tab|create a new tab)\b/i.test(lower) ||
    /(కొత్త ట్యాబ్|న్యూ ట్యాబ్)/i.test(text)
  ) {
    const site = resolveTargetSite(text);
    const step: SkyActionStep = {
      id: makeStepId(0),
      type: 'new_tab',
      target: 'chrome_extension',
      label: site ? `Open new tab → ${site.name}` : 'Open new Chrome tab',
      url: site?.url || 'https://www.google.com',
      sensitive: false,
      status: 'pending',
    };
    const check = validateActionStep(step);
    const avail = checkConnectorAvailability('chrome_extension', connectors);
    return {
      detectedLanguage: lang,
      target: 'chrome_extension',
      summary: step.label,
      steps: [check.normalized],
      requiresConnector: true,
      missingConnectorMessage: avail.available ? undefined : avail.message,
    };
  }

  // 2. Active tab inspection
  if (/\b(active tab|current tab|what tab|what url|read (?:this |current )?page)\b/i.test(lower)) {
    const step: SkyActionStep = {
      id: makeStepId(0),
      type: 'get_active_tab',
      target: 'chrome_extension',
      label: 'Read active Chrome tab',
      sensitive: false,
      status: 'pending',
    };
    const avail = checkConnectorAvailability('chrome_extension', connectors);
    return {
      detectedLanguage: lang,
      target: 'chrome_extension',
      summary: 'Inspect active Chrome tab',
      steps: [step],
      requiresConnector: true,
      missingConnectorMessage: avail.available ? undefined : avail.message,
    };
  }

  // 3. Switch tab
  if (/\b(switch tab|next tab|previous tab|go to tab)\b/i.test(lower)) {
    const step: SkyActionStep = {
      id: makeStepId(0),
      type: 'switch_tab',
      target: 'chrome_extension',
      label: 'Switch Chrome tab',
      tabQuery: text,
      sensitive: false,
      status: 'pending',
    };
    const avail = checkConnectorAvailability('chrome_extension', connectors);
    return {
      detectedLanguage: lang,
      target: 'chrome_extension',
      summary: 'Switch Chrome tab',
      steps: [step],
      requiresConnector: true,
      missingConnectorMessage: avail.available ? undefined : avail.message,
    };
  }

  // 4. Close tab (confirmation required)
  if (/\b(close (?:this |the |current )?tab)\b/i.test(lower)) {
    const step: SkyActionStep = {
      id: makeStepId(0),
      type: 'close_tab',
      target: 'chrome_extension',
      label: 'Close active Chrome tab',
      sensitive: true,
      sensitiveReason: 'Closing a tab requires confirmation so you do not lose unsaved work.',
      status: 'pending',
    };
    const avail = checkConnectorAvailability('chrome_extension', connectors);
    return {
      detectedLanguage: lang,
      target: 'chrome_extension',
      summary: 'Close Chrome tab (confirmation required)',
      steps: [step],
      requiresConnector: true,
      missingConnectorMessage: avail.available ? undefined : avail.message,
    };
  }

  // 5. Scroll down / up
  if (/\b(scroll down|scroll up|page down|page up)\b/i.test(lower) || /(కిందకు స్క్రోల్|పైకి స్క్రోల్)/i.test(text)) {
    const isUp = /\b(scroll up|page up)\b/i.test(lower) || /పైకి/.test(text);
    const preferredTarget: SkyConnectorTarget = mentionsAndroid
      ? 'android_companion'
      : connectors.chromeExtension === 'connected'
        ? 'chrome_extension'
        : 'desktop_companion';
    const step: SkyActionStep = {
      id: makeStepId(0),
      type: 'scroll',
      target: preferredTarget,
      label: isUp ? 'Scroll up' : 'Scroll down',
      deltaY: isUp ? -500 : 500,
      sensitive: false,
      status: 'pending',
    };
    const avail = checkConnectorAvailability(preferredTarget, connectors);
    return {
      detectedLanguage: lang,
      target: preferredTarget,
      summary: step.label,
      steps: [step],
      requiresConnector: true,
      missingConnectorMessage: avail.available ? undefined : avail.message,
    };
  }

  // 6. Search Google
  if (/\b(search google for|google search|search for)\b/i.test(lower)) {
    const q = text.replace(/^.*?(?:search google for|google search|search for)\s+/i, '').trim();
    const step: SkyActionStep = {
      id: makeStepId(0),
      type: 'search_google',
      target: 'chrome_extension',
      label: `Search Google for "${q.slice(0, 60)}"`,
      text: q,
      url: `https://www.google.com/search?q=${encodeURIComponent(q)}`,
      sensitive: false,
      status: 'pending',
    };
    const avail = checkConnectorAvailability('chrome_extension', connectors);
    return {
      detectedLanguage: lang,
      target: 'chrome_extension',
      summary: step.label,
      steps: [step],
      requiresConnector: true,
      missingConnectorMessage: avail.available ? undefined : avail.message,
    };
  }

  // 6b. Go back (Chrome / Android / Desktop)
  if (/\b(go back|back page|navigate back|previous page)\b/i.test(lower) || /(వెనక్కి వెళ్ళు|బ్యాక్ వెళ్ళు|पीछे जाओ)/i.test(text)) {
    const preferredTarget: SkyConnectorTarget = mentionsAndroid
      ? 'android_companion'
      : connectors.chromeExtension === 'connected'
        ? 'chrome_extension'
        : 'desktop_companion';
    const step: SkyActionStep = {
      id: makeStepId(0),
      type: 'go_back',
      target: preferredTarget,
      label: 'Go back',
      sensitive: false,
      status: 'pending',
    };
    const avail = checkConnectorAvailability(preferredTarget, connectors);
    return {
      detectedLanguage: lang,
      target: preferredTarget,
      summary: 'Go back',
      steps: [step],
      requiresConnector: true,
      missingConnectorMessage: avail.available ? undefined : avail.message,
    };
  }

  // 6c. Click first video / element
  if (/\b(click (?:the )?first video|open (?:the )?first video|play (?:the )?first video)\b/i.test(lower)) {
    const step: SkyActionStep = {
      id: makeStepId(0),
      type: 'click_element',
      target: 'chrome_extension',
      selector: 'ytd-video-renderer a#video-title, a#thumbnail',
      label: 'Click first video',
      sensitive: false,
      status: 'pending',
    };
    const avail = checkConnectorAvailability('chrome_extension', connectors);
    return {
      detectedLanguage: lang,
      target: 'chrome_extension',
      summary: 'Click first video',
      steps: [step],
      requiresConnector: true,
      missingConnectorMessage: avail.available ? undefined : avail.message,
    };
  }

  // 6c2. Click this / click here element interaction
  if (
    /\b(click (?:this|here|that|it|the button|the link))\b/i.test(lower) ||
    /(ఇక్కడ క్లిక్|దీన్ని క్లిక్|క్లిక్ చేయి|यहाँ क्लिक|इसे क्लिक)/i.test(text)
  ) {
    const preferredTarget: SkyConnectorTarget = mentionsAndroid
      ? 'android_companion'
      : connectors.chromeExtension === 'connected'
        ? 'chrome_extension'
        : 'desktop_companion';
    const step: SkyActionStep = {
      id: makeStepId(0),
      type: preferredTarget === 'desktop_companion' ? 'click' : 'click_element',
      target: preferredTarget,
      selector: 'a, button, [role="button"]',
      label: 'Click target element',
      sensitive: false,
      status: 'pending',
    };
    const avail = checkConnectorAvailability(preferredTarget, connectors);
    return {
      detectedLanguage: lang,
      target: preferredTarget,
      summary: 'Click target element',
      steps: [step],
      requiresConnector: true,
      missingConnectorMessage: avail.available ? undefined : avail.message,
    };
  }

  // 6d. Type text (strictly requires confirmation if flagged sensitive)
  if (/^(?:type|write)\s+(?:this\s+message[:\s]*)?(.+)/i.test(text)) {
    const typed = text.replace(/^(?:type|write)\s+(?:this\s+message[:\s]*)?/i, '').trim();
    const step: SkyActionStep = {
      id: makeStepId(0),
      type: 'type_text',
      target: connectors.windowsAgent === 'connected' ? 'desktop_companion' : 'chrome_extension',
      text: typed.slice(0, 500),
      label: `Type "${typed.slice(0, 40)}"`,
      sensitive: false,
      status: 'pending',
    };
    const check = validateActionStep(step);
    const chosenTarget = check.normalized.target || 'desktop_companion';
    const avail = checkConnectorAvailability(chosenTarget, connectors);
    return {
      detectedLanguage: lang,
      target: chosenTarget,
      summary: check.normalized.label,
      steps: [check.normalized],
      requiresConnector: true,
      missingConnectorMessage: avail.available ? undefined : avail.message,
    };
  }

  // 7. Open website (prefer Chrome Extension; fallback to Windows Companion)
  const isOpen =
    /\b(open|launch|go to|navigate to|visit)\b/i.test(lower) ||
    /(తెరవ|ఓపెన్ చేయి|ఓపెన్|खोलो|ओपन करो|వెళ్ళు)/i.test(text);

  if (isOpen) {
    const site = resolveTargetSite(text);
    const appId = normalizeAppId(text);

    // Explicit desktop apps take priority over websites when named
    const desktopOnlyApps = new Set(['chrome', 'edge', 'firefox', 'vscode', 'notepad', 'calculator', 'explorer', 'paint', 'settings', 'word', 'excel', 'powerpoint', 'vlc']);
    if (desktopOnlyApps.has(appId) && !mentionsAndroid) {
      const step: SkyActionStep = {
        id: makeStepId(0),
        type: 'open_app',
        target: 'desktop_companion',
        app: appId,
        label: `Open ${appId}`,
        sensitive: false,
        status: 'pending',
      };
      const check = validateActionStep(step);
      const avail = checkConnectorAvailability('desktop_companion', connectors);
      return {
        detectedLanguage: lang,
        target: 'desktop_companion',
        summary: `Open ${appId} on Windows`,
        steps: [check.normalized],
        requiresConnector: true,
        missingConnectorMessage: avail.available ? undefined : avail.message,
      };
    }

    if (mentionsAndroid && appId) {
      const step: SkyActionStep = {
        id: makeStepId(0),
        type: 'open_app',
        target: 'android_companion',
        app: appId,
        label: `Open ${appId} on Android`,
        sensitive: false,
        status: 'pending',
      };
      const check = validateActionStep(step);
      const avail = checkConnectorAvailability('android_companion', connectors);
      return {
        detectedLanguage: lang,
        target: 'android_companion',
        summary: `Open ${appId} on Android`,
        steps: [check.normalized],
        requiresConnector: true,
        missingConnectorMessage: avail.available ? undefined : avail.message,
      };
    }

    if (site) {
      const chosenTarget: SkyConnectorTarget =
        connectors.chromeExtension === 'connected'
          ? 'chrome_extension'
          : connectors.windowsAgent === 'connected'
            ? 'desktop_companion'
            : 'chrome_extension';
      const step: SkyActionStep = {
        id: makeStepId(0),
        type: 'navigate_url',
        target: chosenTarget,
        url: site.url,
        label: `Open ${site.name}`,
        sensitive: false,
        status: 'pending',
      };
      const check = validateActionStep(step);
      const avail = checkConnectorAvailability(chosenTarget, connectors);
      return {
        detectedLanguage: lang,
        target: chosenTarget,
        summary: `Open ${site.name}`,
        steps: [check.normalized],
        requiresConnector: true,
        missingConnectorMessage: avail.available ? undefined : avail.message,
      };
    }
  }

  // 8. Create folder on desktop/documents (Windows Companion)
  if (/\b(create (?:a )?folder|new folder)\b/i.test(lower)) {
    const folderMatch = text.match(/folder\s+(?:named|called)?\s*["']?([a-zA-Z0-9 _-]{1,48})/i);
    const folderName = (folderMatch?.[1] || 'New Folder').trim();
    const onDesktop = /\bdesktop\b/i.test(lower);
    const relPath = onDesktop ? `Desktop/${folderName}` : `Documents/${folderName}`;
    const step: SkyActionStep = {
      id: makeStepId(0),
      type: 'create_folder',
      target: 'desktop_companion',
      path: relPath,
      label: `Create folder ${folderName}`,
      sensitive: false,
      status: 'pending',
    };
    const check = validateActionStep(step);
    const avail = checkConnectorAvailability('desktop_companion', connectors);
    return {
      detectedLanguage: lang,
      target: 'desktop_companion',
      summary: step.label,
      steps: [check.normalized],
      requiresConnector: true,
      missingConnectorMessage: avail.available ? undefined : avail.message,
    };
  }

  return null;
}
