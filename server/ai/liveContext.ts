import {
  detectLiveQueryIntents,
  type NewsRegion,
} from '../../src/lib/liveQuery.ts';

const FETCH_TIMEOUT_MS = 3_500;

interface TimeZoneEntry {
  label: string;
  zone: string;
}

const WORLD_TIMEZONES: TimeZoneEntry[] = [
  { label: 'UTC', zone: 'UTC' },
  { label: 'India (IST)', zone: 'Asia/Kolkata' },
  { label: 'USA – New York / Eastern (ET)', zone: 'America/New_York' },
  { label: 'USA – Chicago / Central (CT)', zone: 'America/Chicago' },
  { label: 'USA – Denver / Mountain (MT)', zone: 'America/Denver' },
  { label: 'USA – Los Angeles / Pacific (PT)', zone: 'America/Los_Angeles' },
  { label: 'Canada – Toronto', zone: 'America/Toronto' },
  { label: 'UK – London', zone: 'Europe/London' },
  { label: 'Europe – Paris / Berlin', zone: 'Europe/Paris' },
  { label: 'UAE – Dubai', zone: 'Asia/Dubai' },
  { label: 'Singapore', zone: 'Asia/Singapore' },
  { label: 'China – Beijing / Shanghai', zone: 'Asia/Shanghai' },
  { label: 'Japan – Tokyo', zone: 'Asia/Tokyo' },
  { label: 'South Korea – Seoul', zone: 'Asia/Seoul' },
  { label: 'Australia – Sydney', zone: 'Australia/Sydney' },
];

const WMO_WEATHER_LABELS: Record<number, string> = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  56: 'Light freezing drizzle',
  57: 'Dense freezing drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  66: 'Light freezing rain',
  67: 'Heavy freezing rain',
  71: 'Slight snow',
  73: 'Moderate snow',
  75: 'Heavy snow',
  77: 'Snow grains',
  80: 'Slight rain showers',
  81: 'Moderate rain showers',
  82: 'Violent rain showers',
  85: 'Slight snow showers',
  86: 'Heavy snow showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with slight hail',
  99: 'Thunderstorm with heavy hail',
};

export function describeWmoWeatherCode(code: number | undefined): string {
  if (typeof code !== 'number' || !Number.isFinite(code)) return 'Unknown';
  return WMO_WEATHER_LABELS[code] || `Weather code ${code}`;
}

export function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .trim();
}

export function buildCurrentTimeContext(now = new Date()): string {
  const lines = ['LIVE WORLD CLOCK (authoritative server clock — use directly for all time/date questions):'];
  for (const entry of WORLD_TIMEZONES) {
    try {
      const formatted = new Intl.DateTimeFormat('en-US', {
        timeZone: entry.zone,
        weekday: 'short',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZoneName: 'short',
      }).format(now);
      lines.push(`- ${entry.label}: ${formatted}`);
    } catch {
      // Skip unsupported timezone entries
    }
  }
  lines.push('Note: Preserve exact AM/PM labels when translating time (12:xx PM = noon/మధ్యాహ్నం PM, 12:xx AM = midnight/అర్ధరాత్రి AM).');
  return lines.join('\n');
}

async function fetchJsonWithTimeout<T>(url: string): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'NEXORA-AI/1.0' },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextWithTimeout(url: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; NEXORA-AI/1.0)',
        Accept: 'application/rss+xml, application/xml, text/xml, */*',
      },
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface GeoResult {
  results?: Array<{
    name: string;
    admin1?: string;
    country?: string;
    latitude: number;
    longitude: number;
    timezone?: string;
  }>;
}

interface ForecastResult {
  timezone?: string;
  current?: {
    time?: string;
    temperature_2m?: number;
    apparent_temperature?: number;
    relative_humidity_2m?: number;
    weather_code?: number;
    wind_speed_10m?: number;
  };
  daily?: {
    time?: string[];
    temperature_2m_max?: number[];
    temperature_2m_min?: number[];
    precipitation_probability_max?: number[];
    weather_code?: number[];
  };
}

async function fetchCityWeatherLine(city: string): Promise<string | null> {
  const geo = await fetchJsonWithTimeout<GeoResult>(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&format=json`,
  );
  const loc = geo?.results?.[0];
  if (!loc) return null;

  const forecast = await fetchJsonWithTimeout<ForecastResult>(
    `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}` +
      `&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
      `&timezone=auto&forecast_days=2`,
  );
  const cur = forecast?.current;
  if (!cur) return null;

  const placeLabel = [loc.name, loc.admin1, loc.country].filter(Boolean).join(', ');
  const condition = describeWmoWeatherCode(cur.weather_code);
  const todayMax = forecast?.daily?.temperature_2m_max?.[0];
  const todayMin = forecast?.daily?.temperature_2m_min?.[0];
  const rainChance = forecast?.daily?.precipitation_probability_max?.[0];
  const tmrMax = forecast?.daily?.temperature_2m_max?.[1];
  const tmrMin = forecast?.daily?.temperature_2m_min?.[1];
  const tmrCond = describeWmoWeatherCode(forecast?.daily?.weather_code?.[1]);

  const parts = [
    `${placeLabel} (local obs: ${cur.time || 'now'} ${forecast?.timezone || ''}):`,
    `${cur.temperature_2m ?? '?'}°C (feels like ${cur.apparent_temperature ?? '?'}°C), ${condition},`,
    `humidity ${cur.relative_humidity_2m ?? '?'}%, wind ${cur.wind_speed_10m ?? '?'} km/h.`,
  ];
  if (typeof todayMin === 'number' && typeof todayMax === 'number') {
    parts.push(`Today range: ${todayMin}°C to ${todayMax}°C${typeof rainChance === 'number' ? `, rain chance ${rainChance}%` : ''}.`);
  }
  if (typeof tmrMin === 'number' && typeof tmrMax === 'number') {
    parts.push(`Tomorrow: ${tmrCond}, ${tmrMin}°C to ${tmrMax}°C.`);
  }
  return `- ${parts.join(' ')}`;
}

export async function fetchLiveWeatherContext(city: string | null): Promise<string | null> {
  const cities = city ? [city] : ['Hyderabad', 'New Delhi', 'Mumbai', 'London', 'New York'];
  const lines = (await Promise.all(cities.map((c) => fetchCityWeatherLine(c)))).filter(
    (l): l is string => Boolean(l),
  );
  if (lines.length === 0) return null;
  const header = city
    ? 'LIVE WEATHER REPORT (source: Open-Meteo real-time API):'
    : 'LIVE WEATHER SNAPSHOT (no specific city requested — source: Open-Meteo real-time API; offer to check any exact city):';
  return [header, ...lines].join('\n');
}

export interface RssNewsItem {
  title: string;
  link: string;
  pubDate: string;
  source: string;
}

export function parseRssItems(xml: string, limit = 6): RssNewsItem[] {
  const items: RssNewsItem[] = [];
  const itemMatches = xml.matchAll(/<item>([\s\S]*?)<\/item>/g);
  for (const match of itemMatches) {
    const block = match[1];
    const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/);
    const linkMatch = block.match(/<link>([\s\S]*?)<\/link>/);
    const dateMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
    const sourceMatch = block.match(/<source[^>]*>([\s\S]*?)<\/source>/);

    const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : '';
    const link = linkMatch ? decodeXmlEntities(linkMatch[1]) : '';
    const pubDate = dateMatch ? decodeXmlEntities(dateMatch[1]) : '';
    const source = sourceMatch ? decodeXmlEntities(sourceMatch[1]) : '';

    if (title && /^https?:\/\//i.test(link)) {
      items.push({ title, link, pubDate, source });
      if (items.length >= limit) break;
    }
  }
  return items;
}

async function fetchRssFeed(label: string, url: string, limit: number): Promise<string[]> {
  const xml = await fetchTextWithTimeout(url);
  if (!xml) return [];
  const items = parseRssItems(xml, limit);
  if (items.length === 0) return [];
  const lines = [`[${label}]`];
  for (const item of items) {
    const meta = [item.source, item.pubDate].filter(Boolean).join(' • ');
    lines.push(`- ${item.title}${meta ? ` (${meta})` : ''} — ${item.link}`);
  }
  return lines;
}

export async function fetchLiveNewsContext(
  region: NewsRegion,
  query: string | null,
  prefersTelugu: boolean,
): Promise<string | null> {
  const tasks: Array<Promise<string[]>> = [];

  if (region === 'search' && query) {
    tasks.push(
      fetchRssFeed(
        `Live Search Results: ${query}`,
        `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`,
        6,
      ),
    );
  } else if (region === 'telugu') {
    tasks.push(
      fetchRssFeed(
        'Telugu & Regional Live Headlines',
        'https://news.google.com/rss?hl=te&gl=IN&ceid=IN:te',
        5,
      ),
    );
    tasks.push(
      fetchRssFeed(
        'Worldwide Breaking Headlines',
        'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-US&gl=US&ceid=US:en',
        5,
      ),
    );
  } else if (region === 'india') {
    tasks.push(
      fetchRssFeed(
        'India Live Headlines',
        'https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en',
        5,
      ),
    );
    tasks.push(
      fetchRssFeed(
        'Worldwide Breaking Headlines',
        'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-US&gl=US&ceid=US:en',
        5,
      ),
    );
  } else {
    tasks.push(
      fetchRssFeed(
        'Worldwide Breaking Headlines',
        'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-US&gl=US&ceid=US:en',
        7,
      ),
    );
    if (prefersTelugu) {
      tasks.push(
        fetchRssFeed(
          'India & Telugu Live Headlines',
          'https://news.google.com/rss?hl=te&gl=IN&ceid=IN:te',
          4,
        ),
      );
    }
  }

  const sections = (await Promise.all(tasks)).filter((s) => s.length > 0);
  if (sections.length === 0) return null;

  return [
    'LIVE NEWS HEADLINES (real-time Google News RSS feed — cite exact headlines, mention where events happened, and include markdown links):',
    ...sections.flat(),
  ].join('\n');
}

interface FxResponse {
  date?: string;
  base?: string;
  rates?: Record<string, number>;
}

export async function fetchLiveCurrencyContext(): Promise<string | null> {
  const fx = await fetchJsonWithTimeout<FxResponse>(
    'https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR,EUR,GBP,AED,JPY,AUD,CAD,SGD',
  );
  if (!fx?.rates) return null;
  const pairs = Object.entries(fx.rates)
    .map(([code, rate]) => `1 USD = ${rate} ${code}`)
    .join(' | ');
  return `LIVE CURRENCY EXCHANGE RATES (date: ${fx.date || 'today'}, source: Frankfurter):\n- ${pairs}`;
}

export async function buildLiveContextBlock(
  lastUserMessage: string,
  now = new Date(),
): Promise<string> {
  const intents = detectLiveQueryIntents(lastUserMessage);
  const sections: string[] = [buildCurrentTimeContext(now)];

  const asyncTasks: Array<Promise<string | null>> = [];
  if (intents.weather) {
    asyncTasks.push(fetchLiveWeatherContext(intents.weatherCity));
  }
  if (intents.news) {
    asyncTasks.push(
      fetchLiveNewsContext(intents.newsRegion, intents.newsQuery, intents.prefersTelugu),
    );
  }
  if (intents.currency) {
    asyncTasks.push(fetchLiveCurrencyContext());
  }

  if (asyncTasks.length > 0) {
    const resolved = await Promise.all(asyncTasks);
    for (const block of resolved) {
      if (block) sections.push(block);
    }
  }

  return sections.join('\n\n');
}
