/**
 * Local-only "Hey NEXORA" wake-word detector with Telugu-accented English
 * phonetic normalization, bounded fuzzy matching, and confidence scoring.
 *
 * Operates strictly on locally recognized transcript text without streaming raw
 * microphone audio to cloud servers for wake-word gating.
 */

export type WakeMatchKind = 'exact' | 'phonetic' | 'fuzzy' | 'script' | 'none';

export interface WakeWordResult {
  matched: boolean;
  wakePhrase: string | null;
  commandText: string;
  confidence: number;
  matchKind: WakeMatchKind;
  reason: string;
}

export interface WakeWordOptions {
  /** Minimum confidence score (0..1) required to trigger wake. Default: 0.72. */
  minConfidence?: number;
  /** When true (interim speech), allows slightly looser prefix matches. */
  interim?: boolean;
}

const DEFAULT_MIN_CONFIDENCE = 0.72;

const WAKE_TRIGGERS = new Set([
  'hey',
  'hi',
  'hay',
  'he',
  'ey',
  'a',
  'ok',
  'okay',
  'hello',
  'yo',
  'oy',
  'oye',
]);

// Hard blocklist prevents false triggers on unrelated wake words.
const BLOCKED_NAMES = new Set([
  'alexa',
  'siri',
  'cortana',
  'bixby',
  'google',
  'jarvis',
  'gemini',
  'chatgpt',
  'copilot',
  'aurora',
  'flora',
  'fedora',
]);

const EXACT_PATTERNS: Array<{ label: string; kind: WakeMatchKind; confidence: number; regex: RegExp }> = [
  {
    label: 'Hey NEXORA',
    kind: 'exact',
    confidence: 0.99,
    regex: /\b(?:hey|hi|hay|ok|okay|hello)\s+(?:nexora|nexara|nexura)(?:\s+sky|\s+ai)?\b[,:;.!?\s]*/i,
  },
  {
    label: 'Hey NEXORA',
    kind: 'phonetic',
    confidence: 0.9,
    regex: /\b(?:hey|hi|hay|he|ey|a|ok|okay|hello)\s+(?:next\s*aura|nex\s*aura|next\s*ora|next\s*hora|nexo\s*ra|nek\s*sora|nak\s*shora|nakshora|naxora|lexora|nexorra|nixora|nexoa|nexor|nexa|nexo)(?:\s+sky|\s+ai)?\b[,:;.!?\s]*/i,
  },
  {
    label: 'NEXORA',
    kind: 'exact',
    confidence: 0.88,
    regex: /^(?:nexora|nexara|nexura|neksora)(?:\s+sky|\s+ai)?\b[,:;.!?\s]*/i,
  },
  {
    label: 'హే నెక్సోరా',
    kind: 'script',
    confidence: 0.98,
    regex: /(?:హే|హాయ్|ఓకే)?\s*(?:నెక్సోరా|నెక్సొర|నెక్సోర|నెక్సా|నెక్షోరా)(?:\s+స్కై|\s+ఏఐ)?[,:;.!?\s]*/i,
  },
  {
    label: 'हे नेक्सोरा',
    kind: 'script',
    confidence: 0.98,
    regex: /(?:हे|हाय|ओके)?\s*(?:नेक्सोरा|नेक्सारा|नेक्सोड़ा|नेक्सा)(?:\s+स्काई|\s+एआई)?[,:;.!?\s]*/i,
  },
];

function stripPunctuationToken(token: string): string {
  return token.toLowerCase().replace(/^[^a-z0-9\u0C00-\u0C7F\u0900-\u097F]+|[^a-z0-9\u0C00-\u0C7F\u0900-\u097F]+$/g, '');
}

function normalizePhonetic(word: string): string {
  return word
    .toLowerCase()
    .replace(/ph/g, 'f')
    .replace(/sh/g, 's')
    .replace(/x/g, 'ks')
    .replace(/k/g, 'c')
    .replace(/aa/g, 'a')
    .replace(/oo/g, 'o')
    .replace(/au|aw/g, 'o')
    .replace(/h(?=[aeiou])/g, '')
    .replace(/(.)\1+/g, '$1');
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j += 1) prev[j] = curr[j];
  }
  return prev[n];
}

function similarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshtein(a, b) / maxLen;
}

const TARGET_RAW = 'nexora';
const TARGET_PHONETIC = normalizePhonetic('nexora'); // "necsora"

function tryFuzzyWakeMatch(rawTranscript: string): WakeWordResult | null {
  const rawTokens = rawTranscript.split(/\s+/).filter(Boolean);
  if (rawTokens.length === 0) return null;

  for (let i = 0; i < rawTokens.length; i += 1) {
    const first = stripPunctuationToken(rawTokens[i]);
    const hasTrigger = WAKE_TRIGGERS.has(first);
    if (!hasTrigger) continue;

    // Test 1-token ("nexora") and 2-token merged ("next aura", "nex ora", "neck sora")
    const candidates: Array<{ endIdx: number; joined: string }> = [];
    if (i + 1 < rawTokens.length) {
      const t1 = stripPunctuationToken(rawTokens[i + 1]);
      if (t1) candidates.push({ endIdx: i + 1, joined: t1 });
      if (i + 2 < rawTokens.length) {
        const t2 = stripPunctuationToken(rawTokens[i + 2]);
        if (t2 && t1.length <= 5 && t2.length <= 5) {
          candidates.push({ endIdx: i + 2, joined: `${t1}${t2}` });
        }
      }
    }

    for (const cand of candidates) {
      if (BLOCKED_NAMES.has(cand.joined)) continue;
      if (cand.joined.length < 4 || cand.joined.length > 10) continue;

      const rawScore = similarity(cand.joined, TARGET_RAW);
      const phonScore = similarity(normalizePhonetic(cand.joined), TARGET_PHONETIC);
      const score = Math.max(rawScore, phonScore);

      // Guard against short generic words ("next", "extra", "more")
      const startsRight = /^[nml]/.test(cand.joined);
      const hasXOrR = /[xkrzs]/.test(cand.joined) && /[ra]/.test(cand.joined);
      if (score >= 0.72 && startsRight && hasXOrR) {
        let nextIdx = cand.endIdx + 1;
        if (nextIdx < rawTokens.length) {
          const optSuffix = stripPunctuationToken(rawTokens[nextIdx]);
          if (optSuffix === 'sky' || optSuffix === 'ai') nextIdx += 1;
        }
        const remainder = rawTokens.slice(nextIdx).join(' ').replace(/^[,:;.!?\s-]+/, '').trim();
        // Slight boost when paired with a strong trigger ("hey", "ok", "okay", "hi")
        const triggerBoost = ['hey', 'hi', 'ok', 'okay'].includes(first) ? 0.04 : 0;
        const confidence = Math.min(0.95, Number((score + triggerBoost).toFixed(3)));
        return {
          matched: true,
          wakePhrase: 'Hey NEXORA',
          commandText: remainder,
          confidence,
          matchKind: 'fuzzy',
          reason: `Matched phonetic variant "${first} ${cand.joined}" (${confidence})`,
        };
      }
    }
  }
  return null;
}

export function detectWakeWord(rawTranscript: string, options: WakeWordOptions = {}): WakeWordResult {
  const minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const text = (rawTranscript || '').trim();
  if (!text) {
    return {
      matched: false,
      wakePhrase: null,
      commandText: '',
      confidence: 0,
      matchKind: 'none',
      reason: 'Empty transcript',
    };
  }

  for (const pattern of EXACT_PATTERNS) {
    const match = pattern.regex.exec(text);
    if (!match) continue;
    // When standalone "NEXORA" is matched inside a sentence like "Tell me about Nexora",
    // our regex already anchors to ^, so mid-sentence mentions won't false-trigger.
    if (pattern.confidence < minConfidence) continue;
    const afterIndex = match.index + match[0].length;
    const remainder = text.slice(afterIndex).trim();
    return {
      matched: true,
      wakePhrase: pattern.label,
      commandText: remainder,
      confidence: pattern.confidence,
      matchKind: pattern.kind,
      reason: `Matched ${pattern.kind} wake phrase "${pattern.label}"`,
    };
  }

  const fuzzy = tryFuzzyWakeMatch(text);
  if (fuzzy && fuzzy.confidence >= minConfidence) {
    return fuzzy;
  }

  return {
    matched: false,
    wakePhrase: null,
    commandText: text,
    confidence: fuzzy ? fuzzy.confidence : 0,
    matchKind: 'none',
    reason: fuzzy
      ? `Low confidence (${fuzzy.confidence} < ${minConfidence})`
      : 'No wake phrase detected',
  };
}

/**
 * Fast wake-word check optimized for interim SpeechRecognition transcripts.
 * Triggers early on first utterance so users never have to repeat "Hey Nexora".
 */
export function detectWakeWordInterim(
  interimTranscript: string,
  minConfidence = 0.72,
): WakeWordResult {
  return detectWakeWord(interimTranscript, { minConfidence, interim: true });
}

export function isWakeWordOnly(rawTranscript: string): boolean {
  const result = detectWakeWord(rawTranscript);
  return result.matched && result.commandText.length === 0;
}
