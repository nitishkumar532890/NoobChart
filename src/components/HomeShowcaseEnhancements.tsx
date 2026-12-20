import * as React from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight } from 'lucide-react';
import { AnimatedShinyText } from '@/components/ui/animated-shiny-text';
import { BorderBeam } from '@/components/ui/border-beam';
import { Skeleton } from '@/components/ui/skeleton';
import { LiveTickerNumber } from '@/components/LiveTickerNumber';
import { PlatformStudio } from '@/components/PlatformStudio';
import { BackQuantWheel } from '@/components/BackQuantWheel';
import { BackQuantApiShowcase } from '@/components/BackQuantApiShowcase';
import { MARKET_UNIVERSE, fetchLiveMarketQuotes } from '../../market-data-home.js';

interface PulseHighlight {
  symbol: string;
  label: string;
  chartSymbol: string;
  price: number | null;
  changePct: number | null;
  source: string;
  isLive: boolean;
  spark: number[];
}

function MiniSparkline({ values, positive }: { values: number[]; positive: boolean }) {
  if (!values.length) return null;
  const w = 72;
  const h = 24;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values
    .map((v, i) => {
      const x = 2 + (i / Math.max(1, values.length - 1)) * (w - 4);
      const y = h - 3 - ((v - min) / span) * (h - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const color = positive ? '#26A69A' : '#EF5350';
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} fill="none" aria-hidden="true">
      <polyline points={pts} stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Homepage Market Pulse highlight cards + Interactive Platform Studio.
 * Completely isolated from the `/chart` terminal bundle.
 */
export function HomeShowcaseEnhancements() {
  const [heroBadgeSlot, setHeroBadgeSlot] = React.useState<HTMLElement | null>(null);
  const [heroBeamSlot, setHeroBeamSlot] = React.useState<HTMLElement | null>(null);
  const [wheelSlot, setWheelSlot] = React.useState<HTMLElement | null>(null);
  const [insightSlot, setInsightSlot] = React.useState<HTMLElement | null>(null);
  const [studioSlot, setStudioSlot] = React.useState<HTMLElement | null>(null);
  const [apiSlot, setApiSlot] = React.useState<HTMLElement | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [cards, setCards] = React.useState<PulseHighlight[]>([
    { symbol: 'BTCUSDT', label: 'BTC / USDT', chartSymbol: 'BINANCE:BTCUSDT', price: null, changePct: null, source: 'Sample', isLive: false, spark: [] },
    { symbol: 'ETHUSDT', label: 'ETH / USDT', chartSymbol: 'BINANCE:ETHUSDT', price: null, changePct: null, source: 'Sample', isLive: false, spark: [] },
    { symbol: 'PAXGUSDT', label: 'GOLD / USDT', chartSymbol: 'BINANCE:PAXGUSDT', price: null, changePct: null, source: 'Sample', isLive: false, spark: [] },
    { symbol: 'EURUSD', label: 'EUR / USD', chartSymbol: 'KRAKEN:EURUSD', price: null, changePct: null, source: 'Sample', isLive: false, spark: [] },
  ]);

  React.useEffect(() => {
    setHeroBadgeSlot(document.querySelector<HTMLElement>('[data-nc-bq-hero-badge]'));
    setHeroBeamSlot(document.querySelector<HTMLElement>('[data-nc-bq-hero-beam]'));
    setWheelSlot(document.querySelector<HTMLElement>('[data-nc-bq-wheel]'));
    setInsightSlot(document.querySelector<HTMLElement>('[data-nc-live-insights]'));
    setStudioSlot(document.querySelector<HTMLElement>('[data-nc-platform-studio]'));
    setApiSlot(document.querySelector<HTMLElement>('[data-nc-bq-api]'));
  }, []);

  React.useEffect(() => {
    let active = true;
    const syncFromUniverse = () => {
      if (!active) return;
      const btc = MARKET_UNIVERSE.crypto.find((i) => i.symbol === 'BTCUSDT');
      const eth = MARKET_UNIVERSE.crypto.find((i) => i.symbol === 'ETHUSDT');
      const paxg = MARKET_UNIVERSE.crypto.find((i) => i.symbol === 'PAXGUSDT');
      const eur = MARKET_UNIVERSE.forex.find((i) => i.symbol === 'EURUSD');
      const mapRow = (
        row:
          | ((typeof MARKET_UNIVERSE.crypto)[number] & { isLive?: boolean })
          | ((typeof MARKET_UNIVERSE.forex)[number] & { isLive?: boolean })
          | undefined,
        fallbackLabel: string,
        fallbackChartSym: string
      ): PulseHighlight => ({
        symbol: row?.symbol || fallbackLabel,
        label: fallbackLabel,
        chartSymbol: fallbackChartSym,
        price: row ? row.price : null,
        changePct: row ? row.changePct : null,
        source: row?.isLive ? 'Live Feed' : 'Benchmark',
        isLive: Boolean(row?.isLive),
        spark: row?.spark || [],
      });

      setCards([
        mapRow(btc, 'BTC / USDT', 'BINANCE:BTCUSDT'),
        mapRow(eth, 'ETH / USDT', 'BINANCE:ETHUSDT'),
        mapRow(paxg, 'PAX Gold', 'BINANCE:PAXGUSDT'),
        mapRow(eur, 'EUR / USD', 'KRAKEN:EURUSD'),
      ]);
      setLoading(false);
    };

    const runFetch = async () => {
      try {
        await fetchLiveMarketQuotes();
      } catch {
        // Offline stays honestly marked Sample
      } finally {
        syncFromUniverse();
      }
    };

    void runFetch();
    const timer = window.setInterval(() => {
      if (!document.hidden) void runFetch();
    }, 10_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  return (
    <>
      {heroBadgeSlot &&
        createPortal(
          <AnimatedShinyText className="text-xs font-medium tracking-tight">
            Global Markets · Indian NSE · Bar Replay · Pine v5
          </AnimatedShinyText>,
          heroBadgeSlot
        )}

      {heroBeamSlot &&
        createPortal(
          <BorderBeam
            size={180}
            duration={10}
            borderWidth={1.25}
            colorFrom="#4D7CFF"
            colorTo="#089981"
          />,
          heroBeamSlot
        )}

      {wheelSlot && createPortal(<BackQuantWheel />, wheelSlot)}

      {insightSlot &&
        createPortal(
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {cards.map((q) => {
              const pos = (q.changePct ?? 0) >= 0;
              return (
                <a
                  key={q.symbol}
                  href={`/chart?symbol=${encodeURIComponent(q.chartSymbol)}`}
                  className="group flex flex-col justify-between rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 text-[var(--card-foreground)] no-underline transition-[border-color,transform] duration-150 hover:border-[#4D7CFF]/50 active:scale-[0.98]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold tracking-tight text-[var(--foreground)]">{q.label}</span>
                    <span
                      className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${
                        q.isLive
                          ? 'border-[#26A69A]/30 bg-[#26A69A]/10 text-[#26A69A]'
                          : 'border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]'
                      }`}
                    >
                      {q.source}
                    </span>
                  </div>

                  <div className="mt-3 flex items-end justify-between gap-2">
                    <div>
                      {loading && q.price === null ? (
                        <Skeleton className="h-6 w-24" />
                      ) : (
                        <LiveTickerNumber
                          value={q.price}
                          className="text-lg font-bold tracking-tight text-[var(--foreground)]"
                          throttleMs={2200}
                        />
                      )}
                      {loading && q.changePct === null ? (
                        <Skeleton className="mt-1 h-3.5 w-12" />
                      ) : (
                        <div
                          className={`mt-0.5 tabular-nums font-mono text-xs font-semibold ${
                            pos ? 'text-[#26A69A]' : 'text-[#EF5350]'
                          }`}
                        >
                          {pos ? '+' : ''}
                          {(q.changePct ?? 0).toFixed(2)}%
                        </div>
                      )}
                    </div>
                    <MiniSparkline values={q.spark} positive={pos} />
                  </div>

                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2 text-[11px] text-[var(--muted-foreground)] group-hover:text-[var(--foreground)]">
                    <span>Inspect chart</span>
                    <ArrowUpRight className="size-3.5" />
                  </div>
                </a>
              );
            })}
          </div>,
          insightSlot
        )}

      {studioSlot && createPortal(<PlatformStudio />, studioSlot)}

      {apiSlot && createPortal(<BackQuantApiShowcase />, apiSlot)}
    </>
  );
}
