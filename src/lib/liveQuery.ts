export type NewsRegion = 'world' | 'india' | 'telugu' | 'search';

export interface LiveQueryIntents {
  time: boolean;
  weather: boolean;
  weatherCity: string | null;
  news: boolean;
  newsRegion: NewsRegion;
  newsQuery: string | null;
  currency: boolean;
  market: boolean;
  prefersTelugu: boolean;
}

const TELUGU_SCRIPT_RE = /[\u0C00-\u0C7F]/;

const TIME_PATTERNS = [
  /\b(time|clock|timezone|time\s*zone|date|day\s+is\s+it|what\s+day|today'?s\s+date|current\s+time|local\s+time|live\s+time|right\s+now\s+in)\b/i,
  /\b(am|pm)\s+in\b/i,
  /(టైం|టైమ్|సమయం|తేదీ|తారీఖు|డేట్|ఏ\s*రోజు|ఇప్పుడు.*ఎంత|గంటలు)/,
  /\b(samayam|taim|date\s*entha|eeroju\s*date)\b/i,
];

const WEATHER_PATTERNS = [
  /\b(weather|temperature|temp|forecast|rain|raining|rainfall|humidity|wind|climate|heatwave|monsoon|storm|cyclone|sunny|cloudy|snow|degrees|celsius|fahrenheit)\b/i,
  /(వాతావరణం|వాతావరణ|వెదర్|వర్షం|ఉష్ణోగ్రత|చలి|ఎండ|గాలి|తుఫాను|మబ్బులు)/,
  /\b(vaatavaranam|vatavaranam|varsham|vedhar)\b/i,
];

const NEWS_PATTERNS = [
  /\b(news|headlines?|breaking|latest|current\s+events?|what\s+happened|happening\s+now|worldwide|world\s+news|global\s+news|top\s+stories|updates?\s+today|today'?s\s+(news|updates?|score|match)|live\s+(news|updates?|score|match)|cricket\s+score|match\s+score|ipl|stock\s+market|sensex|nifty|gold\s+(price|rate)|silver\s+(price|rate)|bitcoin|crypto\s+price|election)\b/i,
  /(వార్తలు|వార్త|న్యూస్|తాజా|ఏమైంది|ఏం\s*జరిగింది|ఏమి\s*జరిగింది|ప్రపంచ|వరల్డ్|లైవ్\s*న్యూస్|బ్రేకింగ్|స్కోర్|మ్యాచ్|బంగారం\s*ధర|ధర)/,
  /\b(varthalu|taaza\s*varthalu|em\s*jarigindi|emaindhi)\b/i,
];

const CURRENCY_PATTERNS = [
  /\b(exchange\s+rate|currency\s+rate|dollar\s+(to|in)\s+rupee|usd\s*(to|\/|\s+)\s*inr|eur\s*(to|\/|\s+)\s*inr|gbp\s*(to|\/|\s+)\s*inr|forex|rupee\s+rate|dollar\s+rate)\b/i,
  /(డాలర్.*రూపాయి|రూపాయి.*విలువ|కరెన్సీ|ఎక్స్చేంజ్\s*రేట్|డాలర్\s*రేట్)/,
];

const MARKET_PATTERNS = [
  /\b(nifty|sensex|bank\s*nifty|nse|bse|stock\s*market|us\s*market|indian\s*market|share\s*price|nasdaq|s&p\s*500|dow\s*jones|nyse|wall\s*street|reliance|tcs|infosys|hdfc|apple\s+stock|nvidia\s+stock|microsoft\s+stock|aapl|nvda|msft|equity\s+market|trading|gold\s+(price|rate|futures)|silver\s+(price|rate|futures)|crude\s*oil|oil\s+price|bitcoin|btc|ethereum|eth|crypto\s*(market|price|rate)?|eur\s*\/?\s*usd|market\s+today|index\s+price)\b/i,
  /(నిఫ్టీ|సెన్సెక్స్|బ్యాంక్\s*నిఫ్టీ|షేర్\s*మార్కెట్|స్టాక్\s*మార్కెట్|షేర్\s*ధర|ట్రేడింగ్|ఫైనాన్షియల్|బంగారం|వెండి|క్రూడ్\s*ఆయిల్|బిట్\s*కాయిన్|క్రిప్టో|అమెరికా\s*స్టాక్|ఇండియన్\s*స్టాక్|నాస్‌డాక్)/,
];

const CITY_ALIASES: Array<[RegExp, string]> = [
  [/హైదరాబాద్|హైద్రాబాద్|\bhyderabad\b|\bhyd\b/i, 'Hyderabad'],
  [/విజయవాడ|\bvijayawada\b|\bbza\b/i, 'Vijayawada'],
  [/విశాఖపట్నం|విశాఖ|వైజాగ్|\bvisakhapatnam\b|\bvizag\b/i, 'Visakhapatnam'],
  [/తిరుపతి|\btirupati\b/i, 'Tirupati'],
  [/వరంగల్|\bwarangal\b/i, 'Warangal'],
  [/గుంటూరు|\bguntur\b/i, 'Guntur'],
  [/నెల్లూరు|\bnellore\b/i, 'Nellore'],
  [/కర్నూలు|\bkurnool\b/i, 'Kurnool'],
  [/రాజమండ్రి|\brajahmundry\b/i, 'Rajahmundry'],
  [/కాకినాడ|\bkakinada\b/i, 'Kakinada'],
  [/కడప|\bkadapa\b/i, 'Kadapa'],
  [/అనంతపూర్|\banantapur\b/i, 'Anantapur'],
  [/నిజామాబాద్|\bnizamabad\b/i, 'Nizamabad'],
  [/కరీంనగర్|\bkarimnagar\b/i, 'Karimnagar'],
  [/ఖమ్మం|\bkhammam\b/i, 'Khammam'],
  [/చెన్నై|\bchennai\b/i, 'Chennai'],
  [/బెంగళూరు|బెంగుళూరు|\bbengaluru\b|\bbangalore\b/i, 'Bengaluru'],
  [/ముంబై|\bmumbai\b|\bbombay\b/i, 'Mumbai'],
  [/ఢిల్లీ|\bnew\s+delhi\b|\bdelhi\b/i, 'New Delhi'],
  [/కోల్‌కతా|కోల్కతా|\bkolkata\b/i, 'Kolkata'],
  [/పూణే|\bpune\b/i, 'Pune'],
  [/అహ్మదాబాద్|\bahmedabad\b/i, 'Ahmedabad'],
  [/జైపూర్|\bjaipur\b/i, 'Jaipur'],
  [/కొచ్చి|\bkochi\b/i, 'Kochi'],
  [/గోవా|\bgoa\b/i, 'Panaji'],
  [/న్యూయార్క్|\bnew\s+york\b|\bnyc\b/i, 'New York'],
  [/లాస్\s*ఏంజిల్స్|\blos\s+angeles\b|\bcalifornia\b/i, 'Los Angeles'],
  [/చికాగో|\bchicago\b/i, 'Chicago'],
  [/శాన్\s*ఫ్రాన్సిస్కో|\bsan\s+francisco\b/i, 'San Francisco'],
  [/సియాటిల్|\bseattle\b/i, 'Seattle'],
  [/హ్యూస్టన్|\bhouston\b/i, 'Houston'],
  [/డల్లాస్|\bdallas\b/i, 'Dallas'],
  [/మయామి|\bmiami\b/i, 'Miami'],
  [/అమెరికా|\busa\b|\bunited\s+states\b|\bamerica\b/i, 'New York'],
  [/లండన్|\blondon\b/i, 'London'],
  [/పారిస్|\bparis\b/i, 'Paris'],
  [/బెర్లిన్|\bberlin\b/i, 'Berlin'],
  [/దుబాయ్|\bdubai\b/i, 'Dubai'],
  [/సింగపూర్|\bsingapore\b/i, 'Singapore'],
  [/టోక్యో|\btokyo\b/i, 'Tokyo'],
  [/సిడ్నీ|\bsydney\b/i, 'Sydney'],
  [/టొరంటో|\btoronto\b/i, 'Toronto'],
  [/సియోల్|\bseoul\b/i, 'Seoul'],
  [/బీజింగ్|\bbeijing\b/i, 'Beijing'],
  [/బ్యాంకాక్|\bbangkok\b/i, 'Bangkok'],
  [/మాస్కో|\bmoscow\b/i, 'Moscow'],
];

const WEATHER_FILLER_WORDS = new Set([
  'what', 'whats', "what's", 'is', 'the', 'a', 'an', 'of', 'in', 'at', 'for', 'to', 'on', 'by',
  'how', 'tell', 'me', 'give', 'show', 'check', 'get', 'please', 'can', 'you', 'could', 'want',
  'need', 'about', 'weather', 'report', 'forecast', 'temperature', 'temp', 'rain', 'raining',
  'climate', 'humidity', 'wind', 'today', 'todays', "today's", 'tomorrow', 'now', 'right', 'live',
  'current', 'currently', 'like', 'there', 'here', 'update', 'updates', 'degrees', 'outside',
  'will', 'it', 'be', 'my', 'city', 'place', 'area', 'location', 'world', 'global', 'hello', 'hi',
  'hey', 'nexora', 'ai', 'and', 'or', 'also',
]);

export function extractWeatherCity(text: string): string | null {
  for (const [pattern, canonical] of CITY_ALIASES) {
    if (pattern.test(text)) {
      return canonical;
    }
  }

  // English fallback: look for "in/at/for <City>"
  const prepMatch = text.match(/\b(?:in|at|for|of)\s+([A-Za-z][A-Za-z\s.'-]{1,35})(?:\?|$|,|\.|!|\b(?:today|tomorrow|now|live|right|please|weather|report|forecast)\b)/i);
  if (prepMatch?.[1]) {
    const cleaned = prepMatch[1]
      .trim()
      .split(/\s+/)
      .filter((w) => w && !WEATHER_FILLER_WORDS.has(w.toLowerCase()))
      .slice(0, 3)
      .join(' ');
    if (cleaned.length >= 2) {
      return cleaned;
    }
  }

  return null;
}

const NEWS_GENERIC_STOPWORDS = new Set([
  'what', 'whats', "what's", 'is', 'are', 'the', 'a', 'an', 'in', 'on', 'at', 'for', 'of', 'to',
  'from', 'about', 'tell', 'me', 'give', 'show', 'latest', 'breaking', 'live', 'current', 'today',
  'todays', "today's", 'now', 'news', 'headlines', 'headline', 'updates', 'update', 'world',
  'worldwide', 'global', 'international', 'happened', 'happening', 'going', 'where', 'please',
  'can', 'you', 'report', 'top', 'stories', 'big', 'major', 'all', 'around', 'earth', 'everything',
  'and', 'with', 'any', 'some',
]);

export function extractNewsRouting(
  text: string,
  prefersTelugu: boolean,
): { region: NewsRegion; query: string | null } {
  const lower = text.toLowerCase();
  const asksWorld =
    /\b(world|worldwide|global|international|all\s+over)\b/i.test(lower) ||
    /(ప్రపంచ|వరల్డ్|అన్ని\s*దేశాల)/.test(text);
  const asksIndia =
    /\b(india|indian|bharat|telangana|andhra|hyderabad|ap|ts)\b/i.test(lower) ||
    /(భారత్|ఇండియా|తెలంగాణ|ఆంధ్ర|తెలుగు|హైదరాబాద్)/.test(text);

  // Extract potential specific topic search words (ASCII words outside generic stopwords)
  const topicWords = lower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !NEWS_GENERIC_STOPWORDS.has(w));

  if (asksWorld && topicWords.length === 0) {
    return { region: 'world', query: null };
  }

  if (
    topicWords.length > 0 &&
    !asksWorld &&
    !(topicWords.length === 1 && ['india', 'telugu', 'andhra', 'telangana'].includes(topicWords[0]))
  ) {
    return { region: 'search', query: topicWords.slice(0, 5).join(' ') };
  }

  if (asksIndia) {
    return { region: prefersTelugu ? 'telugu' : 'india', query: null };
  }

  if (asksWorld) {
    return { region: 'world', query: null };
  }

  return { region: prefersTelugu ? 'telugu' : 'world', query: null };
}

export function detectLiveQueryIntents(text: string): LiveQueryIntents {
  const trimmed = (text || '').trim();
  const prefersTelugu = TELUGU_SCRIPT_RE.test(trimmed);
  const time = TIME_PATTERNS.some((re) => re.test(trimmed));
  const weather = WEATHER_PATTERNS.some((re) => re.test(trimmed));
  const news = NEWS_PATTERNS.some((re) => re.test(trimmed));
  const currency = CURRENCY_PATTERNS.some((re) => re.test(trimmed));
  const market = MARKET_PATTERNS.some((re) => re.test(trimmed));

  const weatherCity = weather ? extractWeatherCity(trimmed) : null;
  const { region: newsRegion, query: newsQuery } = news
    ? extractNewsRouting(trimmed, prefersTelugu)
    : { region: 'world' as NewsRegion, query: null };

  return {
    time,
    weather,
    weatherCity,
    news,
    newsRegion,
    newsQuery,
    currency,
    market,
    prefersTelugu,
  };
}

/**
 * True when the user's message asks for live real-time data (current time,
 * weather, breaking/world news, market quotes, or live currency rates) that
 * should be grounded by the local server's live data feeds.
 */
export function needsRealtimeLocalData(text: string): boolean {
  const intents = detectLiveQueryIntents(text);
  return intents.time || intents.weather || intents.news || intents.currency || intents.market;
}
