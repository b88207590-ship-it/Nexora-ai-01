/**
 * Telugu / English / Tanglish Music Intent Parser & Strict Telugu Result Ranker.
 * Pure, decoupled, Node 22 strip-only compatible TypeScript.
 *
 * Guarantees:
 * - Understands English, Telugu script, and mixed Telugu-English commands.
 * - Always appends "Telugu" when Telugu music is requested so search APIs and
 *   YouTube / YouTube Music surface Telugu tracks first.
 * - Strictly penalizes Hindi / Tamil / Kannada / Malayalam / dubbed versions
 *   when Telugu music is requested.
 */

export type MusicServiceId = 'youtube' | 'youtube_music' | 'spotify';

export interface MusicIntent {
  isMusicCommand: boolean;
  action: 'play' | 'search';
  service: MusicServiceId;
  rawQuery: string;
  cleanedQuery: string;
  searchQuery: string;
  preferTelugu: boolean;
  artist?: string;
  movie?: string;
  songName?: string;
  searchUrl: string;
}

export interface MusicCandidate {
  title: string;
  channel?: string;
  url: string;
  durationSec?: number;
}

export interface RankedMusicCandidate extends MusicCandidate {
  score: number;
  isTeluguMatch: boolean;
  reason: string;
}

const TELUGU_SCRIPT_RE = /[\u0C00-\u0C7F]/;

// Well-known Telugu singers, composers, and songs so even bare English commands
// like "Play Naa Roja Nuvve" or "Play Sid Sriram songs" automatically prefer Telugu.
const KNOWN_TELUGU_ARTISTS = [
  'sid sriram',
  'anirudh',
  'devi sri prasad',
  'dsp',
  'thaman',
  'ss thaman',
  'keeravani',
  'mm keeravani',
  'arm',
  'ilayaraja',
  'spb',
  'sp balasubrahmanyam',
  'chitra',
  'ks chitra',
  'sunitha',
  'geetha madhuri',
  'armaan malik',
  'ram miriyala',
  'mangli',
  'hesam',
  'hesham abdul wahab',
  'shreya ghoshal',
  'pradeep kumar',
  'kala bhairava',
  'raghu kunche',
];

const KNOWN_TELUGU_SONGS = [
  'naa roja nuvve',
  'samajavaragamana',
  'సామజవరగమన',
  'butta bomma',
  'buttabomma',
  'srivalli',
  'oo antava',
  'saami saami',
  'naatu naatu',
  'inko inko',
  'inkem inkem',
  'ramuloo ramulaa',
  'ala vaikunthapurramuloo',
  'pushpa',
  'devara',
  'chuttamalle',
  'kalki',
  'kurchi madathapetti',
  'aradhya',
  'kushi',
  'inji idupazhaga',
  'nuvvunte naa jathagaa',
  'yedho yedho',
  'undiporaadhey',
  'nee kallalona',
  'priyathama',
  'adiga adiga',
  'kannuladha',
  'telugu songs',
  'telugu song',
  'తెలుగు పాట',
  'తెలుగు సాంగ్',
];

const KNOWN_TELUGU_CHANNELS = [
  'aditya music',
  'lahari music',
  't-series telugu',
  'mango music',
  'saregama telugu',
  'sony music south',
  'think music',
  'zee music south',
  'times music south',
  'jungle music telugu',
  'volga video',
  'svcc',
  'mythri movie makers',
  'geetha arts',
  'sithara entertainments',
];

const OTHER_LANG_PENALTIES = [
  'hindi',
  'hindi version',
  'in hindi',
  'bollywood',
  'tamil',
  'tamil version',
  'malayalam',
  'kannada',
  'bhojpuri',
  'punjabi',
  'dubbed',
  'bengali',
  'marathi',
  'gujarati',
];

const NOISE_WORDS_RE =
  /\b(?:hey|hi|ok|okay|nexora|sky|please|play|search|find|listen|to|for|on|in|me|a|an|the|youtube\s+music|yt\s+music|youtube|spotify|chey|cheyi|cheyyi|chesi|cheyandi|pettu|pettandi|vinipinchu|paata|paatalu|song|songs|music|audio|track|lo)\b/gi;

const TELUGU_NOISE_RE =
  /(?:హే|హాయ్|ఓకే|నెక్సోరా|స్కై|తెలుగులో|యూట్యూబ్\s*మ్యూజిక్|యూట్యూబ్|లో|ప్లే|చేయి|చెయ్యి|చేయండి|పెట్టు|పెట్టండి|వినిపించు|పాటలు|పాట|సాంగ్స్|సాంగ్|వెతుకు|సెర్చ్|కోసం)/g;

export function buildMusicSearchUrl(service: MusicServiceId, searchQuery: string): string {
  const encoded = encodeURIComponent(searchQuery.trim());
  if (service === 'youtube_music') {
    return `https://music.youtube.com/search?q=${encoded}`;
  }
  if (service === 'spotify') {
    return `https://open.spotify.com/search/${encoded}`;
  }
  return `https://www.youtube.com/results?search_query=${encoded}`;
}

export function isTanglishVolumeUp(text: string): boolean {
  const lower = (text || '').toLowerCase();
  return (
    /\bvolume\s+(?:increase|up|high|loud|penchu|ekkuva)(?:\s+chey|\s+cheyi|\s+cheyyi|\s+chesi)?\b/i.test(lower) ||
    /\b(?:increase|raise|boost|turn\s+up)\s+(?:the\s+)?(?:volume|sound)\b/i.test(lower) ||
    /(?:వాల్యూమ్|సౌండ్)\s*(?:పెంచు|ఎక్కువ\s*చేయ్|పెంచండి)/.test(text)
  );
}

export function isTanglishVolumeDown(text: string): boolean {
  const lower = (text || '').toLowerCase();
  return (
    /\bvolume\s+(?:decrease|down|low|reduce|thagginchu|thakkuva)(?:\s+chey|\s+cheyi|\s+cheyyi|\s+chesi)?\b/i.test(lower) ||
    /\b(?:decrease|lower|reduce|turn\s+down)\s+(?:the\s+)?(?:volume|sound)\b/i.test(lower) ||
    /(?:వాల్యూమ్|సౌండ్)\s*(?:తగ్గించు|తక్కువ\s*చేయ్|తగ్గించండి)/.test(text)
  );
}

export function isTanglishNextSong(text: string): boolean {
  const lower = (text || '').toLowerCase();
  return (
    /\b(?:next|skip)\s+(?:song|track|paata|video)\b/i.test(lower) ||
    /(?:తరువాతి|నెక్స్ట్)\s*(?:పాట|సాంగ్)/.test(text)
  );
}

export function isTanglishPrevSong(text: string): boolean {
  const lower = (text || '').toLowerCase();
  return (
    /\b(?:previous|prev|last)\s+(?:song|track|paata|video)\b/i.test(lower) ||
    /(?:ముందు|మునుపటి|ప్రీవియస్)\s*(?:పాట|సాంగ్)/.test(text)
  );
}

export function isTanglishStopMusic(text: string): boolean {
  const lower = (text || '').toLowerCase();
  return (
    /\b(?:paata|song|songs|music|audio|video)\s+(?:aapu|stop|aapey|band\s+chey)\b/i.test(lower) ||
    /\bstop\s+(?:the\s+)?(?:music|song|songs|video|playback|audio|paata)\b/i.test(lower) ||
    /(?:పాట|మ్యూజిక్|సాంగ్)\s*(?:ఆపు|ఆపేయ్|ఆపండి)/.test(text)
  );
}

export function parseMusicIntent(
  rawText: string,
  options?: { defaultService?: MusicServiceId; defaultPreferTelugu?: boolean },
): MusicIntent | null {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  // Do not hijack plain playback/volume transport controls.
  if (
    isTanglishVolumeUp(trimmed) ||
    isTanglishVolumeDown(trimmed) ||
    isTanglishNextSong(trimmed) ||
    isTanglishPrevSong(trimmed) ||
    isTanglishStopMusic(trimmed) ||
    /^(?:pause|resume|mute|unmute)(?:\s+(?:music|song|video|audio|playback))?$/i.test(lower) ||
    /\bplay\s+(?:this|that|music|media|video|playback|the\s+(?:first|second|third|fourth|fifth)|first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\b/i.test(
      lower,
    )
  ) {
    return null;
  }

  const hasMusicVerb =
    /\b(?:play|listen|put\s+on)\b/i.test(lower) ||
    /\b(?:songs?|paata|paatalu|music|album|lyrical)\b/i.test(lower) ||
    /(?:ప్లే|పాట|పాటలు|సాంగ్|సాంగ్స్|మ్యూజిక్|వినిపించు|పెట్టు)/.test(trimmed) ||
    /\bplay\s+chey(?:i|yi|andi)?\b/i.test(lower);

  if (!hasMusicVerb) return null;

  const isSearchOnly =
    /\b(?:search|find|look\s+up)\b/i.test(lower) &&
    !/\b(?:play|pettu|vinipinchu)\b/i.test(lower) &&
    !/(?:ప్లే|పెట్టు|వినిపించు)/.test(trimmed);

  const service: MusicServiceId =
    /\b(?:youtube\s+music|yt\s+music)\b/i.test(lower) || /యూట్యూబ్\s*మ్యూజిక్/.test(trimmed)
      ? 'youtube_music'
      : /\bspotify\b/i.test(lower) || /స్పాటిఫై/.test(trimmed)
        ? 'spotify'
        : options?.defaultService || 'youtube';

  const explicitNonTelugu = OTHER_LANG_PENALTIES.some(
    (lang) => new RegExp(`\\b${lang}\\b`, 'i').test(lower),
  );
  const mentionsTelugu =
    /\btelugu\b|\btollywood\b|\btelugulo\b/i.test(lower) ||
    TELUGU_SCRIPT_RE.test(trimmed) ||
    KNOWN_TELUGU_ARTISTS.some((a) => lower.includes(a)) ||
    KNOWN_TELUGU_SONGS.some((s) => lower.includes(s.toLowerCase()));

  const preferTelugu = explicitNonTelugu
    ? false
    : Boolean(mentionsTelugu || options?.defaultPreferTelugu);

  const matchedArtist = KNOWN_TELUGU_ARTISTS.find((a) => lower.includes(a));

  let cleaned = trimmed
    .replace(TELUGU_NOISE_RE, ' ')
    .replace(NOISE_WORDS_RE, ' ')
    .replace(/\btelugu\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[,.:;!?\-\s]+|[,.:;!?\-\s]+$/g, '')
    .trim();

  // Generic "Telugu songs play chey" -> "latest Telugu hit songs"
  let searchQuery = cleaned;
  let songName: string | undefined;
  let movie: string | undefined;

  if (!cleaned) {
    searchQuery = preferTelugu ? 'latest telugu hit songs lyrical' : 'trending songs';
  } else {
    if (/\b(?:pushpa|devara|kalki|rrr|bahubali|kushi|hi\s+nanna|guntur\s+kaaram|salaar)\b/i.test(cleaned)) {
      movie = cleaned;
    } else if (!matchedArtist) {
      songName = cleaned;
    }
    if (preferTelugu && !/telugu|తెలుగు/i.test(searchQuery)) {
      searchQuery = `${cleaned} telugu song`.trim();
    } else if (preferTelugu && !/song|songs|పాట/i.test(searchQuery)) {
      searchQuery = `${cleaned} song`.trim();
    }
  }

  return {
    isMusicCommand: true,
    action: isSearchOnly ? 'search' : 'play',
    service,
    rawQuery: trimmed,
    cleanedQuery: cleaned || 'Telugu songs',
    searchQuery: searchQuery.trim(),
    preferTelugu,
    artist: matchedArtist,
    movie,
    songName,
    searchUrl: buildMusicSearchUrl(service, searchQuery.trim()),
  };
}

/**
 * Strictly scores and ranks music search candidates so Telugu songs win
 * over Hindi / Tamil / dubbed uploads whenever Telugu music is requested.
 */
export function rankMusicResults(
  candidates: MusicCandidate[],
  intent: Pick<MusicIntent, 'cleanedQuery' | 'preferTelugu' | 'artist' | 'songName' | 'movie'>,
): RankedMusicCandidate[] {
  const queryTokens = (intent.cleanedQuery || '')
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2 && t !== 'song' && t !== 'songs' && t !== 'telugu');

  return candidates
    .map((c) => {
      const titleLower = (c.title || '').toLowerCase();
      const channelLower = (c.channel || '').toLowerCase();
      const combined = `${titleLower} ${channelLower}`;
      let score = 0;
      const reasons: string[] = [];

      // Query token overlap
      let matchedTokens = 0;
      for (const tok of queryTokens) {
        if (combined.includes(tok)) {
          matchedTokens += 1;
          score += 18;
        }
      }
      if (queryTokens.length > 0 && matchedTokens === queryTokens.length) {
        score += 24;
        reasons.push('exact query match');
      }

      if (intent.artist && combined.includes(intent.artist.toLowerCase())) {
        score += 25;
        reasons.push(`artist: ${intent.artist}`);
      }

      const hasTeluguScript = TELUGU_SCRIPT_RE.test(c.title || '') || TELUGU_SCRIPT_RE.test(c.channel || '');
      const hasTeluguWord = /\btelugu\b|\btollywood\b/i.test(combined);
      const isTrustedTeluguChannel = KNOWN_TELUGU_CHANNELS.some((ch) => channelLower.includes(ch));
      const hasOtherLang = OTHER_LANG_PENALTIES.some((lang) =>
        new RegExp(`\\b${lang}\\b`, 'i').test(combined),
      );

      let isTeluguMatch = hasTeluguScript || hasTeluguWord || isTrustedTeluguChannel;

      if (intent.preferTelugu) {
        if (hasTeluguWord) {
          score += 45;
          reasons.push('Telugu tagged');
        }
        if (hasTeluguScript) {
          score += 38;
          reasons.push('Telugu script');
        }
        if (isTrustedTeluguChannel) {
          score += 30;
          reasons.push('official Telugu label');
        }
        if (/\blyrical\b|\bofficial\b|\bvideo\s+song\b|\bfull\s+song\b/i.test(titleLower)) {
          score += 10;
        }
        if (/\bshorts\b|\breaction\b|\bcover\b|\bkaraoke\b|\bringtone\b/i.test(titleLower)) {
          score -= 32;
          reasons.push('non-original demoted');
        }
        if (hasOtherLang && !hasTeluguWord && !hasTeluguScript) {
          score -= 120;
          isTeluguMatch = false;
          reasons.push('non-Telugu version penalized');
        } else if (hasOtherLang) {
          score -= 35;
          reasons.push('mixed-language penalized');
        }
      }

      // Duration sanity check (prefer full songs over 15s shorts/teasers)
      if (typeof c.durationSec === 'number') {
        if (c.durationSec >= 90 && c.durationSec <= 600) score += 8;
        else if (c.durationSec > 0 && c.durationSec < 50) score -= 25;
      }

      return {
        ...c,
        score,
        isTeluguMatch,
        reason: reasons.join(', ') || 'ranked match',
      };
    })
    .sort((a, b) => b.score - a.score);
}
