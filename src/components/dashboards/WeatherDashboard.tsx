import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Cloud,
  CloudDrizzle,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Droplets,
  RefreshCw,
  Search,
  Sun,
  Sunrise,
  Sunset,
  Wind,
} from 'lucide-react';

interface WeatherResponse {
  location: {
    name: string;
    region: string;
    country: string;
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

const QUICK_CITIES = [
  'Hyderabad',
  'Vijayawada',
  'Visakhapatnam',
  'Bengaluru',
  'Mumbai',
  'New Delhi',
  'New York',
  'London',
];

function WeatherIcon({ code, className }: { code: number; className?: string }) {
  if (code === 0 || code === 1) return <Sun className={className} />;
  if (code === 2) return <CloudSun className={className} />;
  if (code === 3 || code === 45 || code === 48) return <Cloud className={className} />;
  if (code >= 51 && code <= 57) return <CloudDrizzle className={className} />;
  if (code >= 71 && code <= 86) return <CloudSnow className={className} />;
  if (code >= 95) return <CloudLightning className={className} />;
  return <CloudRain className={className} />;
}

function formatHourLabel(iso: string): string {
  const part = iso.split('T')[1];
  if (!part) return iso;
  const h = Number(part.slice(0, 2));
  if (!Number.isFinite(h)) return part.slice(0, 5);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12} ${ampm}`;
}

function formatDayLabel(dateStr: string, idx: number): string {
  if (idx === 0) return 'Today';
  const dt = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return dateStr;
  return dt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

export function WeatherDashboard() {
  const [searchInput, setSearchInput] = useState('Hyderabad');
  const [activeCity, setActiveCity] = useState('Hyderabad');
  const [data, setData] = useState<WeatherResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadWeather = useCallback(async (city: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/weather?city=${encodeURIComponent(city)}`);
      const json = (await res.json().catch(() => ({}))) as WeatherResponse & { error?: string };
      if (!res.ok || !json.current) {
        setError(json.error || 'Unable to load weather for that location.');
        return;
      }
      setData(json);
      setActiveCity(city);
    } catch {
      setError('Could not connect to the live weather service.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWeather('Hyderabad');
  }, [loadWeather]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = searchInput.trim();
    if (!cleaned) return;
    void loadWeather(cleaned);
  };

  return (
    <div className="nexora-scroll flex-1 overflow-y-auto px-4 sm:px-6 pt-20 pb-10">
      <div className="mx-auto w-full max-w-4xl space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1
              className="text-2xl font-semibold tracking-wide text-[#F1DDE0]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Live Weather
            </h1>
            <p className="mt-1 text-sm text-[#D28B96]">
              Real-time conditions, 24-hour forecast, and 7-day outlook.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadWeather(activeCity)}
            disabled={loading}
            className="nexora-glass-pill inline-flex min-h-[38px] items-center gap-2 rounded-full px-3.5 text-xs font-medium text-[#F1DDE0] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#D28B96] ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#D28B96]" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search any city worldwide…"
              aria-label="Search city for weather"
              className="nexora-input w-full rounded-2xl py-2.5 pl-10 pr-4 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="nexora-accent-button shrink-0 rounded-2xl px-5 text-sm font-semibold disabled:opacity-60"
          >
            Check
          </button>
        </form>

        <div className="flex flex-wrap gap-1.5">
          {QUICK_CITIES.map((city) => (
            <button
              key={city}
              type="button"
              onClick={() => {
                setSearchInput(city);
                void loadWeather(city);
              }}
              className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                activeCity.toLowerCase() === city.toLowerCase()
                  ? 'nexora-accent-button'
                  : 'border border-[#D28B96]/25 bg-[#421B29]/50 text-[#D28B96] hover:text-[#F1DDE0]'
              }`}
            >
              {city}
            </button>
          ))}
        </div>

        {error && (
          <div className="nexora-glass-card rounded-2xl border-[#A64C61]/55 px-4 py-3 text-sm text-[#F1DDE0]">
            {error}
          </div>
        )}

        {loading && !data && (
          <div className="nexora-shimmer h-48 rounded-3xl border border-[#D28B96]/20" />
        )}

        {data && (
          <>
            {/* Hero Current Conditions */}
            <div className="nexora-glass-card rounded-3xl p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <p className="text-xs font-medium uppercase tracking-[0.14em] text-[#D28B96]">
                    {[data.location.region, data.location.country].filter(Boolean).join(', ')}
                  </p>
                  <h2
                    className="text-2xl sm:text-3xl font-semibold text-[#F1DDE0]"
                    style={{ fontFamily: 'var(--font-display)' }}
                  >
                    {data.location.name}
                  </h2>
                  <p className="text-sm text-[#D28B96]">
                    {data.current.condition} · Feels like {data.current.feelsLikeC}°C
                  </p>
                </div>
                <div className="flex items-center gap-3.5">
                  <WeatherIcon code={data.current.weatherCode} className="h-11 w-11 text-[#D28B96]" />
                  <span
                    className="text-4xl sm:text-5xl font-semibold tabular-nums text-[#F1DDE0]"
                    style={{ fontFamily: 'var(--font-display)' }}
                  >
                    {data.current.temperatureC}°
                  </span>
                </div>
              </div>

              <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4 border-t border-[#D28B96]/20 pt-4">
                <div className="flex items-center gap-2.5">
                  <Droplets className="h-4 w-4 text-[#D28B96] shrink-0" />
                  <div>
                    <p className="text-[11px] text-[#D28B96]">Humidity</p>
                    <p className="text-sm font-semibold tabular-nums text-[#F1DDE0]">
                      {data.current.humidityPct}%
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2.5">
                  <Wind className="h-4 w-4 text-[#D28B96] shrink-0" />
                  <div>
                    <p className="text-[11px] text-[#D28B96]">Wind Speed</p>
                    <p className="text-sm font-semibold tabular-nums text-[#F1DDE0]">
                      {data.current.windKmh} km/h
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2.5">
                  <CloudRain className="h-4 w-4 text-[#D28B96] shrink-0" />
                  <div>
                    <p className="text-[11px] text-[#D28B96]">Rain Chance</p>
                    <p className="text-sm font-semibold tabular-nums text-[#F1DDE0]">
                      {data.current.rainProbabilityPct}%
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2.5">
                  <Sunrise className="h-4 w-4 text-[#D28B96] shrink-0" />
                  <div>
                    <p className="text-[11px] text-[#D28B96]">Sunrise / Sunset</p>
                    <p className="text-xs font-semibold tabular-nums text-[#F1DDE0] flex items-center gap-1">
                      <span>{data.daily[0]?.sunrise?.split('T')[1]?.slice(0, 5) || '--'}</span>
                      <Sunset className="h-3 w-3 text-[#D28B96]" />
                      <span>{data.daily[0]?.sunset?.split('T')[1]?.slice(0, 5) || '--'}</span>
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Hourly Forecast Strip */}
            <div className="nexora-glass-card rounded-3xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#D28B96]">
                  24-Hour Forecast
                </h3>
                <span className="text-[11px] text-[#D28B96]/80">{data.location.timezone}</span>
              </div>
              <div className="nexora-scroll flex gap-2.5 overflow-x-auto pb-2">
                {data.hourly.map((h) => (
                  <div
                    key={h.time}
                    className="flex min-w-[74px] flex-col items-center gap-1.5 rounded-2xl border border-[#D28B96]/20 bg-[#1D1015]/45 px-2.5 py-3 text-center"
                  >
                    <span className="text-[11px] text-[#D28B96] tabular-nums">
                      {formatHourLabel(h.time)}
                    </span>
                    <WeatherIcon code={h.weatherCode} className="h-4.5 w-4.5 text-[#F1DDE0]" />
                    <span className="text-sm font-semibold tabular-nums text-[#F1DDE0]">
                      {h.temperatureC}°
                    </span>
                    <span className="text-[10px] text-[#D28B96] tabular-nums">
                      {h.rainProbabilityPct}% rain
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* 7-Day Forecast */}
            <div className="nexora-glass-card rounded-3xl p-4 sm:p-5 space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#D28B96]">
                7-Day Forecast
              </h3>
              <div className="divide-y divide-[#D28B96]/15">
                {data.daily.map((d, idx) => (
                  <div
                    key={d.date}
                    className="flex items-center justify-between gap-3 py-2.5 text-sm"
                  >
                    <div className="flex min-w-[130px] items-center gap-2.5">
                      <WeatherIcon code={d.weatherCode} className="h-4.5 w-4.5 text-[#D28B96] shrink-0" />
                      <span className="font-medium text-[#F1DDE0]">{formatDayLabel(d.date, idx)}</span>
                    </div>
                    <span className="hidden sm:inline text-xs text-[#D28B96] truncate flex-1">
                      {d.condition}
                    </span>
                    <span className="text-xs text-[#D28B96] tabular-nums w-16 text-right">
                      {d.rainProbabilityPct}% rain
                    </span>
                    <div className="flex items-center gap-2 tabular-nums w-24 justify-end">
                      <span className="text-xs text-[#D28B96]">{d.minC}°</span>
                      <span className="h-1 w-8 rounded-full bg-[#702B40] overflow-hidden">
                        <span className="block h-full w-3/4 rounded-full bg-[#D28B96]" />
                      </span>
                      <span className="text-xs font-semibold text-[#F1DDE0]">{d.maxC}°</span>
                    </div>
                  </div>
                ))}
              </div>
              <p className="pt-1 text-[11px] text-[#D28B96]/75">
                Source: {data.source} · Updated {new Date(data.fetchedAt).toLocaleTimeString()}
              </p>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
