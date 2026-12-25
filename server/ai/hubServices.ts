import { decodeXmlEntities, describeWmoWeatherCode, parseRssItems } from './liveContext.ts';

const DEFAULT_TIMEOUT_MS = 6_000;

/* ----------------------------- Simple In-Memory TTL Cache ----------------------------- */
interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class TtlCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(ttlMs: number, maxEntries = 60) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  get(key: string, now = Date.now()): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key: string, value: T, now = Date.now()): void {
    if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, { value, expiresAt: now + this.ttlMs });
  }
}

/* ------------------------------ Per-IP Rate Limiter ----------------------------------- */
export function createIpRateLimiter(options: { windowMs: number; maxRequests: number }) {
  const buckets = new Map<string, number[]>();
  return {
    check(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
      const safeKey = key || 'unknown';
      const cutoff = now - options.windowMs;
      const list = (buckets.get(safeKey) || []).filter((ts) => ts > cutoff);
      if (list.length >= options.maxRequests) {
        const oldest = list[0];
        const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
        buckets.set(safeKey, list);
        return { allowed: false, retryAfterSec };
      }
      list.push(now);
      buckets.set(safeKey, list);
      if (buckets.size > 500) {
        for (const [k, vals] of buckets.entries()) {
          if (vals.every((ts) => ts <= cutoff)) buckets.delete(k);
        }
      }
      return { allowed: true, retryAfterSec: 0 };
    },
  };
}

async function fetchJsonSafe<T>(url: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; NEXORA-AI/1.0)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextSafe(url: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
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

/* ---------------------------------- Live Weather -------------------------------------- */
export interface WeatherDashboardData {
  location: {
    name: string;
    region: string;
    country: string;
    latitude: number;
    longitude: number;
    timezone: string;
  };
  current: {
    time: string;
    temperatureC: number;
    feelsLikeC: number;
    humidityPct: number;
    windKmh: number;
    rainProbabilityPct: number;
    weatherCode: number;
    condition: string;
  };
  hourly: Array<{
    time: string;
    temperatureC: number;
    rainProbabilityPct: number;
    weatherCode: number;
    condition: string;
  }>;
  daily: Array<{
    date: string;
    minC: number;
    maxC: number;
    rainProbabilityPct: number;
    weatherCode: number;
    condition: string;
    sunrise: string;
    sunset: string;
  }>;
  source: string;
  fetchedAt: string;
}

const weatherCache = new TtlCache<WeatherDashboardData>(5 * 60 * 1000, 40);

export async function fetchFullWeatherDashboard(cityQuery: string): Promise<WeatherDashboardData | null> {
  const cleanedCity = cityQuery.trim().slice(0, 80) || 'Hyderabad';
  const cacheKey = cleanedCity.toLowerCase();
  const cached = weatherCache.get(cacheKey);
  if (cached) return cached;

  const geo = await fetchJsonSafe<{
    results?: Array<{
      name: string;
      admin1?: string;
      country?: string;
      latitude: number;
      longitude: number;
      timezone?: string;
    }>;
  }>(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cleanedCity)}&count=1&format=json`);

  const loc = geo?.results?.[0];
  if (!loc) return null;

  const forecast = await fetchJsonSafe<{
    timezone?: string;
    current?: {
      time?: string;
      temperature_2m?: number;
      apparent_temperature?: number;
      relative_humidity_2m?: number;
      weather_code?: number;
      wind_speed_10m?: number;
      precipitation?: number;
    };
    hourly?: {
      time?: string[];
      temperature_2m?: number[];
      precipitation_probability?: number[];
      weather_code?: number[];
    };
    daily?: {
      time?: string[];
      temperature_2m_max?: number[];
      temperature_2m_min?: number[];
      precipitation_probability_max?: number[];
      weather_code?: number[];
      sunrise?: string[];
      sunset?: string[];
    };
  }>(
    `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}` +
      `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,precipitation` +
      `&hourly=temperature_2m,precipitation_probability,weather_code` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset` +
      `&timezone=auto&forecast_days=7`,
  );

  if (!forecast?.current) return null;

  const currentIso = forecast.current.time || '';
  const hourlyTimes = forecast.hourly?.time || [];
  let startIdx = hourlyTimes.findIndex((t) => t >= currentIso.slice(0, 13));
  if (startIdx < 0) startIdx = 0;

  const hourly = hourlyTimes.slice(startIdx, startIdx + 24).map((t, offset) => {
    const idx = startIdx + offset;
    const code = forecast.hourly?.weather_code?.[idx] ?? 0;
    return {
      time: t,
      temperatureC: Number((forecast.hourly?.temperature_2m?.[idx] ?? 0).toFixed(1)),
      rainProbabilityPct: Number(forecast.hourly?.precipitation_probability?.[idx] ?? 0),
      weatherCode: code,
      condition: describeWmoWeatherCode(code),
    };
  });

  const dailyTimes = forecast.daily?.time || [];
  const daily = dailyTimes.slice(0, 7).map((date, idx) => {
    const code = forecast.daily?.weather_code?.[idx] ?? 0;
    return {
      date,
      minC: Number((forecast.daily?.temperature_2m_min?.[idx] ?? 0).toFixed(1)),
      maxC: Number((forecast.daily?.temperature_2m_max?.[idx] ?? 0).toFixed(1)),
      rainProbabilityPct: Number(forecast.daily?.precipitation_probability_max?.[idx] ?? 0),
      weatherCode: code,
      condition: describeWmoWeatherCode(code),
      sunrise: forecast.daily?.sunrise?.[idx] || '',
      sunset: forecast.daily?.sunset?.[idx] || '',
    };
  });

  const curCode = forecast.current.weather_code ?? 0;
  const result: WeatherDashboardData = {
    location: {
      name: loc.name,
      region: loc.admin1 || '',
      country: loc.country || '',
      latitude: loc.latitude,
      longitude: loc.longitude,
      timezone: forecast.timezone || loc.timezone || 'UTC',
    },
    current: {
      time: currentIso,
      temperatureC: Number((forecast.current.temperature_2m ?? 0).toFixed(1)),
      feelsLikeC: Number((forecast.current.apparent_temperature ?? 0).toFixed(1)),
      humidityPct: Number(forecast.current.relative_humidity_2m ?? 0),
      windKmh: Number((forecast.current.wind_speed_10m ?? 0).toFixed(1)),
      rainProbabilityPct: Number(daily[0]?.rainProbabilityPct ?? hourly[0]?.rainProbabilityPct ?? 0),
      weatherCode: curCode,
      condition: describeWmoWeatherCode(curCode),
    },
    hourly,
    daily,
    source: 'Open-Meteo Real-Time Weather API',
    fetchedAt: new Date().toISOString(),
  };

  weatherCache.set(cacheKey, result);
  return result;
}

/* ----------------------------------- Live News ---------------------------------------- */
export type NewsCategory = 'world' | 'india' | 'telugu' | 'technology' | 'business' | 'sports';

export interface NewsArticleItem {
  id: string;
  title: string;
  source: string;
  publishedAt: string;
  url: string;
  category: string;
}

export interface NewsFeedResponse {
  category: string;
  query: string;
  articles: NewsArticleItem[];
  source: string;
  fetchedAt: string;
  cached: boolean;
}

const newsCache = new TtlCache<NewsFeedResponse>(5 * 60 * 1000, 30);

function getNewsUrlsForCategory(category: NewsCategory, query: string): string[] {
  if (query.trim()) {
    const q = encodeURIComponent(query.trim().slice(0, 100));
    return [
      `https://news.google.com/rss/search?q=${q}&hl=en-IN&gl=IN&ceid=IN:en`,
      `https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`,
    ];
  }
  switch (category) {
    case 'world':
      return ['https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-US&gl=US&ceid=US:en'];
    case 'india':
      return [
        'https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en',
        'https://news.google.com/rss/search?q=India+breaking+news&hl=en-IN&gl=IN&ceid=IN:en',
      ];
    case 'telugu':
      return ['https://news.google.com/rss?hl=te&gl=IN&ceid=IN:te'];
    case 'technology':
      return [
        'https://news.google.com/rss/search?q=technology+AI+news+today&hl=en-US&gl=US&ceid=US:en',
        'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=en-US&gl=US&ceid=US:en',
      ];
    case 'business':
      return [
        'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-IN&gl=IN&ceid=IN:en',
        'https://news.google.com/rss/search?q=stock+market+business+economy+India&hl=en-IN&gl=IN&ceid=IN:en',
      ];
    case 'sports':
      return [
        'https://news.google.com/rss/headlines/section/topic/SPORTS?hl=en-IN&gl=IN&ceid=IN:en',
        'https://news.google.com/rss/search?q=cricket+sports+news+today&hl=en-IN&gl=IN&ceid=IN:en',
      ];
  }
}

export async function fetchNewsFeed(
  rawCategory: string,
  rawQuery = '',
): Promise<NewsFeedResponse> {
  const allowedCategories = new Set<NewsCategory>([
    'world',
    'india',
    'telugu',
    'technology',
    'business',
    'sports',
  ]);
  const category: NewsCategory = allowedCategories.has(rawCategory as NewsCategory)
    ? (rawCategory as NewsCategory)
    : 'world';
  const query = rawQuery.trim().slice(0, 100);
  const cacheKey = `${category}:${query.toLowerCase()}`;
  const cached = newsCache.get(cacheKey);
  if (cached) {
    return { ...cached, cached: true };
  }

  const urls = getNewsUrlsForCategory(category, query);
  let articles: NewsArticleItem[] = [];

  for (const url of urls) {
    const xml = await fetchTextSafe(url, 5_500);
    if (!xml) continue;
    const parsed = parseRssItems(xml, 18);
    if (parsed.length > 0) {
      articles = parsed.map((item, idx) => ({
        id: `${category}-${idx}-${item.link.slice(-12)}`,
        title: item.title,
        source: item.source || 'News Feed',
        publishedAt: item.pubDate || '',
        url: item.link,
        category: query ? 'search' : category,
      }));
      break;
    }
  }

  const response: NewsFeedResponse = {
    category,
    query,
    articles,
    source: 'Google News Live RSS',
    fetchedAt: new Date().toISOString(),
    cached: false,
  };

  if (articles.length > 0) {
    newsCache.set(cacheKey, response);
  }
  return response;
}

/* ------------------------------- Live Stock Market ------------------------------------ */
export interface MarketSymbolMeta {
  symbol: string;
  label: string;
  group:
    | 'india_index'
    | 'global_index'
    | 'india_stock'
    | 'us_stock'
    | 'commodity_fx'
    | 'crypto';
  exchangeLabel: string;
}

export const DEFAULT_MARKET_WATCHLIST: MarketSymbolMeta[] = [
  // Indian Stock Market Indices
  { symbol: '^NSEI', label: 'NIFTY 50', group: 'india_index', exchangeLabel: 'NSE' },
  { symbol: '^BSESN', label: 'SENSEX', group: 'india_index', exchangeLabel: 'BSE' },
  { symbol: '^NSEBANK', label: 'BANK NIFTY', group: 'india_index', exchangeLabel: 'NSE' },
  // US Stock Market Indices
  { symbol: '^GSPC', label: 'S&P 500', group: 'global_index', exchangeLabel: 'US' },
  { symbol: '^IXIC', label: 'NASDAQ', group: 'global_index', exchangeLabel: 'US' },
  { symbol: '^DJI', label: 'Dow Jones', group: 'global_index', exchangeLabel: 'US' },
  // Major Indian Equities
  { symbol: 'RELIANCE.NS', label: 'Reliance Industries', group: 'india_stock', exchangeLabel: 'NSE' },
  { symbol: 'TCS.NS', label: 'TCS', group: 'india_stock', exchangeLabel: 'NSE' },
  { symbol: 'INFY.NS', label: 'Infosys', group: 'india_stock', exchangeLabel: 'NSE' },
  { symbol: 'HDFCBANK.NS', label: 'HDFC Bank', group: 'india_stock', exchangeLabel: 'NSE' },
  // Major US Equities
  { symbol: 'AAPL', label: 'Apple', group: 'us_stock', exchangeLabel: 'NASDAQ' },
  { symbol: 'NVDA', label: 'NVIDIA', group: 'us_stock', exchangeLabel: 'NASDAQ' },
  { symbol: 'MSFT', label: 'Microsoft', group: 'us_stock', exchangeLabel: 'NASDAQ' },
  // Live Financial Trading: Commodities & Forex
  { symbol: 'GC=F', label: 'Gold Futures', group: 'commodity_fx', exchangeLabel: 'COMEX' },
  { symbol: 'SI=F', label: 'Silver Futures', group: 'commodity_fx', exchangeLabel: 'COMEX' },
  { symbol: 'CL=F', label: 'Crude Oil WTI', group: 'commodity_fx', exchangeLabel: 'NYMEX' },
  { symbol: 'INR=X', label: 'USD / INR', group: 'commodity_fx', exchangeLabel: 'FX' },
  { symbol: 'EURUSD=X', label: 'EUR / USD', group: 'commodity_fx', exchangeLabel: 'FX' },
  // Live Financial Trading: Crypto
  { symbol: 'BTC-USD', label: 'Bitcoin', group: 'crypto', exchangeLabel: 'CRYPTO' },
  { symbol: 'ETH-USD', label: 'Ethereum', group: 'crypto', exchangeLabel: 'CRYPTO' },
];

export interface MarketQuote {
  symbol: string;
  label: string;
  group: MarketSymbolMeta['group'] | 'custom';
  exchange: string;
  currency: string;
  price: number;
  previousClose: number;
  change: number;
  changePercent: number;
  dayHigh: number | null;
  dayLow: number | null;
  marketTime: string;
  delayLabel: string;
  sparkline: number[];
}

export interface MarketSnapshotResponse {
  quotes: MarketQuote[];
  delayNotice: string;
  source: string;
  fetchedAt: string;
}

const marketCache = new TtlCache<MarketQuote>(60 * 1000, 50);

const SYMBOL_RE = /^[A-Za-z0-9^.=_-]{1,18}$/;

export function isValidMarketSymbol(raw: string): boolean {
  return SYMBOL_RE.test(raw.trim());
}

export function computeQuoteDelta(price: number, prevClose: number): {
  change: number;
  changePercent: number;
} {
  if (!Number.isFinite(price) || !Number.isFinite(prevClose) || prevClose === 0) {
    return { change: 0, changePercent: 0 };
  }
  const change = price - prevClose;
  const changePercent = (change / prevClose) * 100;
  return {
    change: Number(change.toFixed(2)),
    changePercent: Number(changePercent.toFixed(2)),
  };
}

async function fetchSingleMarketQuote(meta: MarketSymbolMeta | { symbol: string; label?: string; group?: MarketQuote['group']; exchangeLabel?: string }): Promise<MarketQuote | null> {
  const sym = meta.symbol.trim().toUpperCase();
  if (!isValidMarketSymbol(sym)) return null;

  const cached = marketCache.get(sym);
  if (cached) return cached;

  const json = await fetchJsonSafe<{
    chart?: {
      result?: Array<{
        meta?: {
          symbol?: string;
          shortName?: string;
          longName?: string;
          exchangeName?: string;
          currency?: string;
          regularMarketPrice?: number;
          chartPreviousClose?: number;
          previousClose?: number;
          regularMarketDayHigh?: number;
          regularMarketDayLow?: number;
          regularMarketTime?: number;
          exchangeDataDelayedBy?: number;
        };
        indicators?: {
          quote?: Array<{ close?: Array<number | null> }>;
        };
      }>;
    };
  }>(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=5m&range=1d`);

  const result = json?.chart?.result?.[0];
  const m = result?.meta;
  if (!m || typeof m.regularMarketPrice !== 'number' || !Number.isFinite(m.regularMarketPrice)) {
    return null;
  }

  const price = Number(m.regularMarketPrice.toFixed(2));
  const previousClose = Number(
    (m.chartPreviousClose ?? m.previousClose ?? m.regularMarketPrice).toFixed(2),
  );
  const { change, changePercent } = computeQuoteDelta(price, previousClose);

  const rawSeries = result?.indicators?.quote?.[0]?.close || [];
  const validPoints = rawSeries.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  // Downsample sparkline cleanly to <= 36 points for crisp mobile SVG rendering
  const stride = Math.max(1, Math.floor(validPoints.length / 36));
  const sparkline = validPoints.filter((_v, idx) => idx % stride === 0).slice(-36).map((n) => Number(n.toFixed(2)));
  if (sparkline.length === 0) sparkline.push(previousClose, price);

  const delayMinutes = typeof m.exchangeDataDelayedBy === 'number' ? m.exchangeDataDelayedBy : 15;
  const quote: MarketQuote = {
    symbol: m.symbol || sym,
    label: meta.label || m.shortName || m.longName || sym,
    group: meta.group || 'custom',
    exchange: meta.exchangeLabel || m.exchangeName || 'Exchange',
    currency: m.currency || 'USD',
    price,
    previousClose,
    change,
    changePercent,
    dayHigh: typeof m.regularMarketDayHigh === 'number' ? Number(m.regularMarketDayHigh.toFixed(2)) : null,
    dayLow: typeof m.regularMarketDayLow === 'number' ? Number(m.regularMarketDayLow.toFixed(2)) : null,
    marketTime: m.regularMarketTime
      ? new Date(m.regularMarketTime * 1000).toISOString()
      : new Date().toISOString(),
    delayLabel:
      delayMinutes > 0 ? `Delayed ~${delayMinutes}m` : 'Exchange feed',
    sparkline,
  };

  marketCache.set(sym, quote);
  return quote;
}

export async function fetchMarketSnapshot(customSymbols?: string[]): Promise<MarketSnapshotResponse> {
  const targets =
    customSymbols && customSymbols.length > 0
      ? customSymbols
          .slice(0, 20)
          .filter(isValidMarketSymbol)
          .map((s) => {
            const preset = DEFAULT_MARKET_WATCHLIST.find(
              (item) => item.symbol.toUpperCase() === s.trim().toUpperCase(),
            );
            return preset || { symbol: s.trim().toUpperCase(), group: 'custom' as const };
          })
      : DEFAULT_MARKET_WATCHLIST;

  const quotes = (await Promise.all(targets.map((t) => fetchSingleMarketQuote(t)))).filter(
    (q): q is MarketQuote => Boolean(q),
  );

  return {
    quotes,
    delayNotice:
      'Exchange quotes are delayed (typically 15 min) or reflect the last session close. Educational & informational only — not investment advice.',
    source: 'Public Market Data Feed (Yahoo Finance Chart API)',
    fetchedAt: new Date().toISOString(),
  };
}

export async function fetchCompactMarketContext(
  region: 'all' | 'india' | 'us' | 'trading' = 'all',
  customSymbol?: string,
): Promise<string | null> {
  let symbols: string[];
  if (customSymbol && isValidMarketSymbol(customSymbol)) {
    symbols = [customSymbol.trim().toUpperCase()];
  } else if (region === 'india') {
    symbols = ['^NSEI', '^BSESN', '^NSEBANK', 'RELIANCE.NS', 'TCS.NS', 'INFY.NS', 'HDFCBANK.NS'];
  } else if (region === 'us') {
    symbols = ['^GSPC', '^IXIC', '^DJI', 'AAPL', 'NVDA', 'MSFT'];
  } else if (region === 'trading') {
    symbols = ['GC=F', 'SI=F', 'CL=F', 'INR=X', 'EURUSD=X', 'BTC-USD', 'ETH-USD'];
  } else {
    symbols = ['^NSEI', '^BSESN', '^NSEBANK', '^GSPC', '^IXIC', '^DJI', 'GC=F', 'CL=F', 'INR=X', 'BTC-USD'];
  }

  const snapshot = await fetchMarketSnapshot(symbols);
  if (snapshot.quotes.length === 0) return null;
  const lines = [
    'LIVE MARKET & TRADING QUOTES (delayed exchange feed — always state "delayed quote" & timestamp, never guarantee returns):',
  ];
  for (const q of snapshot.quotes) {
    const sign = q.change >= 0 ? '+' : '';
    lines.push(
      `- ${q.label} (${q.symbol}, ${q.exchange}): ${q.price} ${q.currency} (${sign}${q.change}, ${sign}${q.changePercent}%) | ${q.delayLabel} | Timestamp: ${q.marketTime}`,
    );
  }
  return lines.join('\n');
}

/* ------------------------------- Live Web Search -------------------------------------- */
export interface WebSearchResultItem {
  title: string;
  snippet: string;
  url: string;
  source: string;
  publishedAt?: string;
  kind: 'news' | 'reference';
}

export interface WebSearchResponse {
  query: string;
  results: WebSearchResultItem[];
  note: string;
  fetchedAt: string;
}

export async function performLiveWebSearch(rawQuery: string): Promise<WebSearchResponse> {
  const query = rawQuery.trim().slice(0, 140);
  if (!query) {
    return {
      query: '',
      results: [],
      note: 'Enter a search query.',
      fetchedAt: new Date().toISOString(),
    };
  }

  const [newsXml, wikiJson] = await Promise.all([
    fetchTextSafe(
      `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`,
      5_000,
    ),
    fetchJsonSafe<{
      query?: {
        search?: Array<{ title: string; snippet: string; pageid: number; timestamp?: string }>;
      };
    }>(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=4&format=json&origin=*`,
      5_000,
    ),
  ]);

  const results: WebSearchResultItem[] = [];

  if (newsXml) {
    const items = parseRssItems(newsXml, 6);
    for (const item of items) {
      results.push({
        title: item.title,
        snippet: item.source ? `Reported by ${item.source}` : 'Live news report',
        url: item.link,
        source: item.source || 'News',
        publishedAt: item.pubDate || undefined,
        kind: 'news',
      });
    }
  }

  for (const w of wikiJson?.query?.search || []) {
    const cleanSnippet = decodeXmlEntities(w.snippet.replace(/<[^>]+>/g, '')).slice(0, 220);
    results.push({
      title: w.title,
      snippet: cleanSnippet,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(w.title.replace(/\s+/g, '_'))}`,
      source: 'Wikipedia',
      publishedAt: w.timestamp,
      kind: 'reference',
    });
  }

  return {
    query,
    results,
    note: 'Live results from Google News RSS and Wikipedia reference search.',
    fetchedAt: new Date().toISOString(),
  };
}
