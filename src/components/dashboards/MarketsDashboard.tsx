import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  MessageSquare,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react';

interface MarketQuote {
  symbol: string;
  label: string;
  group:
    | 'india_index'
    | 'global_index'
    | 'india_stock'
    | 'us_stock'
    | 'commodity_fx'
    | 'crypto'
    | 'custom';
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

interface MarketsResponse {
  quotes: MarketQuote[];
  delayNotice: string;
  source: string;
  fetchedAt: string;
}

type MarketTab = 'all' | 'india' | 'us' | 'trading';

const MARKET_TABS: Array<{ id: MarketTab; label: string }> = [
  { id: 'all', label: 'All Markets' },
  { id: 'india', label: 'India Market' },
  { id: 'us', label: 'US Market' },
  { id: 'trading', label: 'Trading · FX & Crypto' },
];

const FINANCIAL_AI_PROMPTS = [
  'Compare Indian NIFTY 50 vs US S&P 500 performance right now',
  'Explain Gold, Silver, Crude Oil & USD/INR trading basics safely',
  'Create a balanced monthly 50/30/20 budget example for India',
  'How should beginners manage risk in stocks and crypto trading?',
];

function Sparkline({ values, isPositive }: { values: number[]; isPositive: boolean }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const width = 100;
  const height = 30;
  const points = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * width;
      const y = height - ((v - min) / range) * (height - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-8 w-24 shrink-0" aria-hidden="true">
      <polyline
        fill="none"
        stroke={isPositive ? '#F1DDE0' : '#A64C61'}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
}

function formatPrice(val: number, currency: string): string {
  const formatted = val.toLocaleString('en-IN', {
    minimumFractionDigits: val >= 1000 ? 1 : 2,
    maximumFractionDigits: 2,
  });
  return currency === 'INR' ? `₹${formatted}` : currency === 'USD' ? `$${formatted}` : `${formatted} ${currency}`;
}

export function MarketsDashboard({
  onAskFinancialAi,
}: {
  onAskFinancialAi: (prompt: string) => void;
}) {
  const [data, setData] = useState<MarketsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<MarketTab>('all');
  const [symbolInput, setSymbolInput] = useState('');
  const [customQuotes, setCustomQuotes] = useState<MarketQuote[]>([]);
  const [searchingSymbol, setSearchingSymbol] = useState(false);

  const loadMarkets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/markets');
      const json = (await res.json().catch(() => ({}))) as MarketsResponse & { error?: string };
      if (!res.ok || !Array.isArray(json.quotes)) {
        setError(json.error || 'Unable to load market quotes right now.');
        return;
      }
      setData(json);
    } catch {
      setError('Could not connect to the market data feed.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMarkets();
  }, [loadMarkets]);

  const handleLookupSymbol = async (e: FormEvent) => {
    e.preventDefault();
    const sym = symbolInput.trim().toUpperCase();
    if (!sym) return;
    setSearchingSymbol(true);
    setError(null);
    try {
      const res = await fetch(`/api/markets?symbols=${encodeURIComponent(sym)}`);
      const json = (await res.json().catch(() => ({}))) as MarketsResponse;
      if (!res.ok || !json.quotes?.length) {
        setError(`Ticker "${sym}" not found. For NSE use .NS (e.g. TATAMOTORS.NS), for BSE use .BO.`);
        return;
      }
      setCustomQuotes((prev) => {
        const filtered = prev.filter((q) => q.symbol !== json.quotes[0].symbol);
        return [json.quotes[0], ...filtered].slice(0, 6);
      });
      setSymbolInput('');
    } catch {
      setError('Failed to fetch ticker quote.');
    } finally {
      setSearchingSymbol(false);
    }
  };

  const renderGroup = (title: string, items: MarketQuote[]) => {
    if (items.length === 0) return null;
    return (
      <section className="space-y-2.5">
        <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#D28B96]">
          {title}
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((q) => {
            const positive = q.change >= 0;
            return (
              <div key={q.symbol} className="nexora-glass-card rounded-2xl p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-[#F1DDE0]">{q.label}</p>
                    <p className="text-[11px] text-[#D28B96]">
                      {q.symbol} · {q.exchange} · {q.delayLabel}
                    </p>
                  </div>
                  <span
                    className={`inline-flex items-center gap-0.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                      positive
                        ? 'border-[#D28B96]/45 bg-[#702B40]/60 text-[#F1DDE0]'
                        : 'border-[#A64C61]/55 bg-[#1D1015]/75 text-[#D28B96]'
                    }`}
                  >
                    {positive ? (
                      <ArrowUpRight className="h-3 w-3" />
                    ) : (
                      <ArrowDownRight className="h-3 w-3" />
                    )}
                    {positive ? '+' : ''}
                    {q.changePercent.toFixed(2)}%
                  </span>
                </div>

                <div className="flex items-end justify-between gap-2">
                  <div>
                    <p
                      className="text-xl font-semibold tabular-nums text-[#F1DDE0]"
                      style={{ fontFamily: 'var(--font-display)' }}
                    >
                      {formatPrice(q.price, q.currency)}
                    </p>
                    <p className="text-[11px] text-[#D28B96] tabular-nums">
                      {positive ? '+' : ''}
                      {q.change.toFixed(2)} vs prev close
                    </p>
                  </div>
                  <Sparkline values={q.sparkline} isPositive={positive} />
                </div>

                <p className="text-[10px] text-[#D28B96]/70 tabular-nums">
                  Quote time: {new Date(q.marketTime).toLocaleString()}
                </p>
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  const quotes = data?.quotes || [];

  return (
    <div className="nexora-scroll flex-1 overflow-y-auto px-4 sm:px-6 pt-20 pb-10">
      <div className="mx-auto w-full max-w-5xl space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1
              className="text-2xl font-semibold tracking-wide text-[#F1DDE0]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Markets &amp; Live Trading
            </h1>
            <p className="mt-1 text-sm text-[#D28B96]">
              Indian Stock Market (NSE/BSE), US Stock Market (NYSE/NASDAQ), Gold, Crude Oil, Forex &amp; Crypto.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadMarkets()}
            disabled={loading}
            className="nexora-glass-pill inline-flex min-h-[38px] items-center gap-2 rounded-full px-3.5 text-xs font-medium text-[#F1DDE0] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#D28B96] ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {/* Delayed Data Disclaimer Banner */}
        <div className="nexora-glass-card flex items-start gap-2.5 rounded-2xl border-[#D28B96]/35 px-4 py-3 text-xs text-[#D28B96]">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#F1DDE0]" />
          <p className="leading-relaxed">
            <strong className="text-[#F1DDE0]">Delayed Exchange Data:</strong>{' '}
            {data?.delayNotice ||
              'Public quotes are delayed (typically 15 min) or reflect the last session close. Educational only — returns are never guaranteed.'}
          </p>
        </div>

        <form onSubmit={(e) => void handleLookupSymbol(e)} className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#D28B96]" />
            <input
              type="text"
              value={symbolInput}
              onChange={(e) => setSymbolInput(e.target.value)}
              placeholder="Lookup ticker (e.g. TATAMOTORS.NS, AAPL, MSFT)…"
              aria-label="Lookup stock ticker"
              className="nexora-input w-full rounded-2xl py-2.5 pl-10 pr-4 text-sm uppercase placeholder:normal-case"
            />
          </div>
          <button
            type="submit"
            disabled={searchingSymbol}
            className="nexora-accent-button shrink-0 rounded-2xl px-5 text-sm font-semibold disabled:opacity-60"
          >
            {searchingSymbol ? '…' : 'Lookup'}
          </button>
        </form>

        {error && (
          <div className="nexora-glass-card rounded-2xl border-[#A64C61]/55 px-4 py-3 text-sm text-[#F1DDE0]">
            {error}
          </div>
        )}

        {loading && quotes.length === 0 && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="nexora-shimmer h-32 rounded-2xl border border-[#D28B96]/15" />
            ))}
          </div>
        )}

        <div className="flex gap-2 overflow-x-auto pb-1">
          {MARKET_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`shrink-0 rounded-full border px-3.5 py-2 text-xs font-medium transition-colors ${
                  active
                    ? 'border-[#A64C61]/80 bg-[#702B40]/80 text-[#F1DDE0]'
                    : 'border-[#D28B96]/25 bg-[#421B29]/45 text-[#D28B96] hover:border-[#D28B96]/55 hover:text-[#F1DDE0]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {customQuotes.length > 0 && renderGroup('Custom Ticker Lookup', customQuotes)}
        {(activeTab === 'all' || activeTab === 'india') &&
          renderGroup(
            'Indian Stock Market Indices (NSE / BSE)',
            quotes.filter((q) => q.group === 'india_index'),
          )}
        {(activeTab === 'all' || activeTab === 'us') &&
          renderGroup(
            'US Stock Market Indices (NYSE / NASDAQ)',
            quotes.filter((q) => q.group === 'global_index'),
          )}
        {(activeTab === 'all' || activeTab === 'india') &&
          renderGroup(
            'Major Indian Equities (NSE)',
            quotes.filter((q) => q.group === 'india_stock'),
          )}
        {(activeTab === 'all' || activeTab === 'us') &&
          renderGroup(
            'Major US Stocks (NASDAQ)',
            quotes.filter((q) => q.group === 'us_stock'),
          )}
        {(activeTab === 'all' || activeTab === 'trading') &&
          renderGroup(
            'Live Financial Trading — Commodities & Forex',
            quotes.filter((q) => q.group === 'commodity_fx'),
          )}
        {(activeTab === 'all' || activeTab === 'trading') &&
          renderGroup(
            'Live Crypto Trading',
            quotes.filter((q) => q.group === 'crypto'),
          )}

        {/* Financial AI Educational Prompts */}
        <section className="nexora-glass-card rounded-3xl p-4 sm:p-5 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F1DDE0]">Ask NEXORA Financial AI</h2>
            <p className="mt-0.5 text-xs text-[#D28B96]">
              Explore education, budgeting, company fundamentals, and risk concepts. Returns are never guaranteed.
            </p>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {FINANCIAL_AI_PROMPTS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => onAskFinancialAi(p)}
                className="flex items-start gap-2.5 rounded-2xl border border-[#D28B96]/25 bg-[#1D1015]/45 px-3.5 py-3 text-left text-xs font-medium text-[#F1DDE0] hover:border-[#D28B96]/55 hover:bg-[#702B40]/35 transition-colors"
              >
                <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D28B96]" />
                <span>{p}</span>
              </button>
            ))}
          </div>
        </section>

        {data && (
          <p className="text-center text-[11px] text-[#D28B96]/75">
            Source: {data.source} · Fetched {new Date(data.fetchedAt).toLocaleTimeString()}
          </p>
        )}
      </div>
    </div>
  );
}
