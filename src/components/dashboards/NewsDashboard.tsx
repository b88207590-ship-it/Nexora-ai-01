import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ExternalLink, Newspaper, RefreshCw, Search } from 'lucide-react';

type NewsCategory = 'world' | 'india' | 'telugu' | 'technology' | 'business' | 'sports';

interface ArticleItem {
  id: string;
  title: string;
  source: string;
  publishedAt: string;
  url: string;
  category: string;
}

interface NewsResponse {
  category: string;
  query: string;
  articles: ArticleItem[];
  source: string;
  fetchedAt: string;
  cached: boolean;
  error?: string;
}

const CATEGORIES: Array<{ id: NewsCategory; label: string }> = [
  { id: 'world', label: 'Breaking / World' },
  { id: 'india', label: 'India' },
  { id: 'telugu', label: 'తెలుగు (Telugu)' },
  { id: 'technology', label: 'Technology' },
  { id: 'business', label: 'Business' },
  { id: 'sports', label: 'Sports' },
];

function formatPublished(raw: string): string {
  if (!raw) return '';
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) return raw;
  return dt.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function NewsDashboard() {
  const [category, setCategory] = useState<NewsCategory>('world');
  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [data, setData] = useState<NewsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadNews = useCallback(async (cat: NewsCategory, q: string) => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ category: cat });
      if (q.trim()) qs.set('q', q.trim());
      const res = await fetch(`/api/news?${qs.toString()}`);
      const json = (await res.json().catch(() => ({}))) as NewsResponse;
      if (!res.ok || !Array.isArray(json.articles) || json.articles.length === 0) {
        setError(json.error || 'No live articles returned right now. Please try again.');
        setData(null);
        return;
      }
      setData(json);
    } catch {
      setError('Could not connect to the live news service.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadNews(category, activeQuery);
  }, [category, activeQuery, loadNews]);

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    setActiveQuery(queryInput.trim());
  };

  return (
    <div className="nexora-scroll flex-1 overflow-y-auto px-4 sm:px-6 pt-20 pb-10">
      <div className="mx-auto w-full max-w-4xl space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1
              className="text-2xl font-semibold tracking-wide text-[#F1DDE0]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Live News
            </h1>
            <p className="mt-1 text-sm text-[#D28B96]">
              Worldwide, India, Telugu, technology, business, and sports headlines with verified sources.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadNews(category, activeQuery)}
            disabled={loading}
            className="nexora-glass-pill inline-flex min-h-[38px] items-center gap-2 rounded-full px-3.5 text-xs font-medium text-[#F1DDE0] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#D28B96] ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        <form onSubmit={handleSearch} className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#D28B96]" />
            <input
              type="search"
              value={queryInput}
              onChange={(e) => {
                setQueryInput(e.target.value);
                if (!e.target.value.trim() && activeQuery) setActiveQuery('');
              }}
              placeholder="Search live news topics…"
              aria-label="Search live news"
              className="nexora-input w-full rounded-2xl py-2.5 pl-10 pr-4 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="nexora-accent-button shrink-0 rounded-2xl px-5 text-sm font-semibold disabled:opacity-60"
          >
            Search
          </button>
        </form>

        <div className="nexora-scroll flex gap-1.5 overflow-x-auto pb-1">
          {CATEGORIES.map((cat) => {
            const active = !activeQuery && category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setActiveQuery('');
                  setQueryInput('');
                  setCategory(cat.id);
                }}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'nexora-accent-button'
                    : 'border border-[#D28B96]/25 bg-[#421B29]/50 text-[#D28B96] hover:text-[#F1DDE0]'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>

        {error && (
          <div className="nexora-glass-card rounded-2xl border-[#A64C61]/55 px-4 py-3 text-sm text-[#F1DDE0]">
            {error}
          </div>
        )}

        {loading && (
          <div className="space-y-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="nexora-shimmer h-20 rounded-2xl border border-[#D28B96]/15" />
            ))}
          </div>
        )}

        {!loading && data && (
          <div className="space-y-2.5">
            {data.articles.map((article) => (
              <a
                key={article.id}
                href={article.url}
                target="_blank"
                rel="noopener noreferrer"
                className="nexora-glass-card group flex items-start justify-between gap-3 rounded-2xl p-4 transition-colors hover:border-[#D28B96]/50"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <p className="text-sm font-medium leading-snug text-[#F1DDE0] group-hover:underline">
                    {article.title}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#D28B96]">
                    <span className="inline-flex items-center gap-1">
                      <Newspaper className="h-3 w-3" />
                      {article.source}
                    </span>
                    {article.publishedAt && (
                      <span className="text-[#D28B96]/75">
                        · {formatPublished(article.publishedAt)}
                      </span>
                    )}
                  </div>
                </div>
                <ExternalLink className="mt-0.5 h-4 w-4 shrink-0 text-[#D28B96] opacity-75 group-hover:opacity-100" />
              </a>
            ))}
            <p className="pt-2 text-center text-[11px] text-[#D28B96]/75">
              Source: {data.source} · Updated {new Date(data.fetchedAt).toLocaleTimeString()}
              {data.cached ? ' (cached)' : ''}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
