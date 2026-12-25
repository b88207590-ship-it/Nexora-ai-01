export interface DetectedLanguage {
  code: string;
  label: string;
}

const SCRIPT_RULES: Array<{ regex: RegExp; code: string; label: string }> = [
  { regex: /[\u0C00-\u0C7F]/g, code: 'te-IN', label: 'తెలుగు' },
  { regex: /[\u0900-\u097F]/g, code: 'hi-IN', label: 'हिन्दी' },
  { regex: /[\u0B80-\u0BFF]/g, code: 'ta-IN', label: 'தமிழ்' },
  { regex: /[\u0D00-\u0D7F]/g, code: 'ml-IN', label: 'മലയാളം' },
  { regex: /[\u0C80-\u0CFF]/g, code: 'kn-IN', label: 'ಕನ್ನಡ' },
  { regex: /[\u0980-\u09FF]/g, code: 'bn-IN', label: 'বাংলা' },
  { regex: /[\u0A80-\u0AFF]/g, code: 'gu-IN', label: 'ગુજરાતી' },
  { regex: /[\u0A00-\u0A7F]/g, code: 'pa-IN', label: 'ਪੰਜਾਬੀ' },
  { regex: /[\u0B00-\u0B7F]/g, code: 'or-IN', label: 'ଓଡ଼ିଆ' },
  { regex: /[\u0600-\u06FF]/g, code: 'ar', label: 'العربية' },
  { regex: /[\u0400-\u04FF]/g, code: 'ru', label: 'Русский' },
  { regex: /[\u3040-\u30FF]/g, code: 'ja', label: '日本語' },
  { regex: /[\uAC00-\uD7AF]/g, code: 'ko', label: '한국어' },
  { regex: /[\u4E00-\u9FFF]/g, code: 'zh', label: '中文' },
  { regex: /[A-Za-z]/g, code: 'en-US', label: 'English' },
];

/**
 * Automatically detects the dominant spoken script/language from a live
 * transcript chunk so the UI language badge updates immediately during speech
 * and mid-sentence language switches (e.g. Telugu <-> English <-> Hindi).
 */
export function detectLanguageFromText(text: string): DetectedLanguage | null {
  const cleaned = text.trim();
  if (!cleaned) return null;

  let best: DetectedLanguage | null = null;
  let bestCount = 0;

  for (const rule of SCRIPT_RULES) {
    const matches = cleaned.match(rule.regex);
    const count = matches ? matches.length : 0;
    if (count > bestCount) {
      bestCount = count;
      best = { code: rule.code, label: rule.label };
    }
  }

  return bestCount > 0 ? best : null;
}

/**
 * Joins existing user text, finalized voice chunks, and the active interim
 * utterance cleanly without double spacing or dropped characters.
 */
export function joinTranscriptParts(
  baseText: string,
  committed: string,
  interim: string,
): string {
  const parts: string[] = [];
  const trimmedBase = baseText.trimEnd();
  if (trimmedBase) parts.push(trimmedBase);
  const trimmedCommitted = committed.trim();
  if (trimmedCommitted) parts.push(trimmedCommitted);
  const trimmedInterim = interim.trim();
  if (trimmedInterim) parts.push(trimmedInterim);
  return parts.join(' ');
}
