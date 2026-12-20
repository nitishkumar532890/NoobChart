import * as React from 'react';
import {
  Activity,
  ArrowUpRight,
  CandlestickChart,
  Clock,
  Code2,
  Compass,
  Layers,
  PencilRuler,
  Play,
  Search,
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';

interface WheelItem {
  code: string;
  label: string;
  detail: string;
  href: string;
}

interface WheelDomain {
  id: string;
  label: string;
  count: string;
  summary: string;
  Icon: React.ComponentType<{ className?: string }>;
  items: WheelItem[];
}

const WHEEL_DOMAINS: WheelDomain[] = [
  {
    id: 'global',
    label: 'Global FX',
    count: '4,400+',
    summary: 'Spot Gold, G10 & minor FX crosses, US indices, and commodities on live feeds.',
    Icon: CandlestickChart,
    items: [
      { code: 'XAUUSD', label: 'Spot Gold / US Dollar', detail: 'Precious metals stream with 1s–3M precision.', href: '/chart?symbol=PEPPERSTONE:XAUUSD' },
      { code: 'NAS100', label: 'US Tech 100 Index', detail: 'Cash & index tick telemetry.', href: '/chart?symbol=ICMARKETS:USTEC' },
      { code: 'EURUSD', label: 'Euro / US Dollar', detail: 'Low-latency G10 currency benchmark.', href: '/chart?symbol=PEPPERSTONE:EURUSD' },
      { code: 'US500', label: 'S&P 500 Cash Index', detail: 'US large-cap benchmark price feed.', href: '/chart?symbol=PEPPERSTONE:US500' },
      { code: 'GBPUSD', label: 'British Pound / USD', detail: 'London & New York session FX stream.', href: '/chart?symbol=PEPPERSTONE:GBPUSD' },
    ],
  },
  {
    id: 'india',
    label: 'India NSE',
    count: '30+',
    summary: 'Bank Nifty, Nifty 50, FinNifty & Indian blue-chip equities with zero login friction.',
    Icon: Compass,
    items: [
      { code: 'BANKNIFTY', label: 'Nifty Bank Index', detail: 'Live Indian banking index session bars.', href: '/chart?symbol=INDIA:BANKNIFTY' },
      { code: 'NIFTY 50', label: 'NSE Benchmark Index', detail: 'Headline Indian equity breadth gauge.', href: '/chart?symbol=INDIA:NIFTY50' },
      { code: 'FINNIFTY', label: 'Nifty Financial', detail: 'Banking & financial sector structure.', href: '/chart?symbol=INDIA:FINNIFTY' },
      { code: 'RELIANCE', label: 'Reliance Industries', detail: 'Large-cap equity quote & history.', href: '/chart?symbol=INDIA:RELIANCE' },
      { code: 'HDFCBANK', label: 'HDFC Bank Ltd', detail: 'Heavyweight banking sector leader.', href: '/chart?symbol=INDIA:HDFCBANK' },
    ],
  },
  {
    id: 'timeframes',
    label: 'Intervals',
    count: '1s–3M',
    summary: 'Standard timeframes alongside custom aggregated buckets like 7m, 2h, and 3M.',
    Icon: Clock,
    items: [
      { code: '1S · 15S', label: 'Sub-minute Resolution', detail: 'Microstructure timing in Replay & Live.', href: '/chart?symbol=BINANCE:BTCUSDT' },
      { code: '7M CUSTOM', label: '7-Minute Aggregation', detail: 'Custom minute buckets aligned to session open.', href: '/chart?symbol=PEPPERSTONE:XAUUSD' },
      { code: '2H CUSTOM', label: '2-Hour Swing Bucket', detail: 'Multi-hour structural swing aggregation.', href: '/chart?symbol=PEPPERSTONE:NAS100' },
      { code: '1D · 1W', label: 'Macro Trend Frames', detail: 'Multi-year swing history with fluid zoom.', href: '/chart?symbol=PEPPERSTONE:EURUSD' },
      { code: '3M MACRO', label: 'Quarterly Structure', detail: '3-month secular trend candle blocks.', href: '/chart?symbol=INDIA:NIFTY50' },
    ],
  },
  {
    id: 'replay',
    label: 'Bar Replay',
    count: '10×',
    summary: 'Step backward to any historical candle and rehearse entries bar-by-bar.',
    Icon: Play,
    items: [
      { code: 'CUT BAR', label: 'Select Historical Cut', detail: 'Click any bar on the canvas to rewind cleanly.', href: '/chart?symbol=PEPPERSTONE:XAUUSD' },
      { code: 'STEP >>', label: 'Single Bar Advance', detail: 'Step one candle forward with zero lookahead.', href: '/chart' },
      { code: '1X – 10X', label: 'Variable Playback', detail: 'Accelerate quiet consolidations up to 10×.', href: '/chart' },
      { code: 'MULTI-TF', label: 'Synced Timeframes', detail: 'Scrubbing preserves anchor across timeframe flips.', href: '/chart' },
      { code: 'RESUME', label: 'Save Replay Point', detail: 'Resume active replay sessions across reloads.', href: '/chart' },
    ],
  },
  {
    id: 'drawings',
    label: 'Drawings',
    count: '16',
    summary: 'Precision trendlines, Fibonacci levels, regression channels, and saved templates.',
    Icon: PencilRuler,
    items: [
      { code: 'TRENDLINE', label: 'Magnet Trendline', detail: 'OHLC magnet snapping with exact angle lock.', href: '/chart' },
      { code: 'FIB RETRACE', label: 'Fibonacci Levels', detail: '0.382 / 0.618 / 0.786 ratios with templates.', href: '/chart' },
      { code: 'RISK BOX', label: 'Long / Short Tool', detail: 'Instant stop distance and R-multiple readout.', href: '/chart' },
      { code: 'CHANNEL', label: 'Parallel Channels', detail: 'Equidistant upper and lower trend bounds.', href: '/chart' },
      { code: 'TEMPLATES', label: 'Style Presets', detail: 'Reusable color & stroke styles synced cleanly.', href: '/chart' },
    ],
  },
  {
    id: 'pine',
    label: 'Pine v5',
    count: '12+',
    summary: 'Run custom technical studies and Pine v5 indicators inside an isolated worker.',
    Icon: Code2,
    items: [
      { code: 'EMA 21/50', label: 'Exponential Averages', detail: 'Crisp multi-period overlays on price.', href: '/chart' },
      { code: 'RSI (14)', label: 'Momentum Oscillator', detail: 'Separate oscillator pane with threshold lines.', href: '/chart' },
      { code: 'MACD', label: 'Signal & Histogram', detail: 'Convergence-divergence impulse visualization.', href: '/chart' },
      { code: 'VWAP', label: 'Session VWAP', detail: 'Volume-weighted institutional equilibrium.', href: '/chart' },
      { code: 'WORKER', label: 'Pine Script v5 Engine', detail: 'Sandboxed compilation right in your browser.', href: '/chart' },
    ],
  },
  {
    id: 'crypto',
    label: 'Digital Assets',
    count: '24/7',
    summary: 'Continuous round-the-clock spot & perpetual cryptocurrency liquidity streams.',
    Icon: Activity,
    items: [
      { code: 'BTCUSDT', label: 'Bitcoin / TetherUS', detail: 'Real-time tick stream and 24h range.', href: '/chart?symbol=BINANCE:BTCUSDT' },
      { code: 'ETHUSDT', label: 'Ethereum / TetherUS', detail: 'Multi-timeframe depth & momentum.', href: '/chart?symbol=BINANCE:ETHUSDT' },
      { code: 'SOLUSDT', label: 'Solana / TetherUS', detail: 'High-beta intraday rotation tracking.', href: '/chart?symbol=BINANCE:SOLUSDT' },
      { code: 'PAXGUSDT', label: 'Tokenized Gold', detail: '24/7 digital precious-metal benchmark.', href: '/chart?symbol=BINANCE:PAXGUSDT' },
    ],
  },
  {
    id: 'workspace',
    label: 'Workspace',
    count: '2×2',
    summary: 'Multi-pane split grids, adaptive color contrast, alerts, and encrypted cloud sync.',
    Icon: Layers,
    items: [
      { code: '1X1 – 2X2', label: 'Multi-Chart Grids', detail: 'Track FX, NSE & Crypto in parallel panes.', href: '/chart' },
      { code: 'CLOUD SYNC', label: 'Workspace Persistence', detail: 'Restore layouts, colors & templates anywhere.', href: '/chart' },
      { code: 'ALERTS', label: 'Price Level Alerts', detail: 'Monitor key structural levels in real time.', href: '/chart' },
      { code: 'CONTRAST', label: 'Adaptive Theme Engine', detail: 'Auto-adjusting legibility on any backdrop.', href: '/chart' },
    ],
  },
];

export function BackQuantWheel() {
  const [activeDomainIdx, setActiveDomainIdx] = React.useState(0);
  const [hoveredItemIdx, setHoveredItemIdx] = React.useState<number | null>(null);
  const [isHovering, setIsHovering] = React.useState(false);
  const [query, setQuery] = React.useState('');

  React.useEffect(() => {
    if (isHovering || query.trim().length > 0) return undefined;
    const timer = window.setInterval(() => {
      setActiveDomainIdx((prev) => (prev + 1) % WHEEL_DOMAINS.length);
      setHoveredItemIdx(null);
    }, 2600);
    return () => window.clearInterval(timer);
  }, [isHovering, query]);

  const domain = WHEEL_DOMAINS[activeDomainIdx];
  const selectedItem =
    hoveredItemIdx !== null && domain.items[hoveredItemIdx] ? domain.items[hoveredItemIdx] : domain.items[0];
  const ActiveIcon = domain.Icon;

  const filteredItems = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const matches: Array<WheelItem & { domain: string }> = [];
    for (const d of WHEEL_DOMAINS) {
      for (const item of d.items) {
        if (
          item.code.toLowerCase().includes(q) ||
          item.label.toLowerCase().includes(q) ||
          item.detail.toLowerCase().includes(q) ||
          d.label.toLowerCase().includes(q)
        ) {
          matches.push({ ...item, domain: d.label });
        }
      }
    }
    return matches.slice(0, 8);
  }, [query]);

  // Expanded geometry on 640x640 canvas so zero outer pills, spokes, or hub overlap
  const size = 640;
  const cx = 320;
  const cy = 320;
  const ringR = 216;
  const spokeR = 160;
  const outerLabelR = 278;
  const total = WHEEL_DOMAINS.length;
  const stepDeg = 360 / total;
  const startOffset = -90;
  const activeStartDeg = startOffset + activeDomainIdx * stepDeg - stepDeg * 0.42;
  const activeEndDeg = startOffset + activeDomainIdx * stepDeg + stepDeg * 0.42;

  const polar = (deg: number, r: number) => {
    const rad = (deg * Math.PI) / 180;
    return { x: cx + Math.cos(rad) * r, y: cy + Math.sin(rad) * r };
  };

  const arcStart = polar(activeStartDeg, ringR);
  const arcEnd = polar(activeEndDeg, ringR);
  const activeArcPath = `M ${arcStart.x.toFixed(1)} ${arcStart.y.toFixed(1)} A ${ringR} ${ringR} 0 0 1 ${arcEnd.x.toFixed(1)} ${arcEnd.y.toFixed(1)}`;

  return (
    <div className="nc-bq-explorer">
      <div className="nc-bq-explorer-head">
        <h2 className="nc-bq-h2 nc-shiny-heading">
          Every market and tool,
          <br />
          orbiting one canvas.
        </h2>
        <p className="nc-bq-lead">
          Hover over the orbital ring to pause motion and inspect live instruments, Bar Replay tools, custom intervals, and scripting workflows.
        </p>
      </div>

      {/* Desktop Orbital Radial Wheel (zero text collision) */}
      <div className="nc-wheel-stage">
        <div
          className={`nc-wheel-wrap ${isHovering ? 'is-revealed' : 'is-orbiting'}`}
          onMouseEnter={() => setIsHovering(true)}
          onMouseLeave={() => {
            setIsHovering(false);
            setHoveredItemIdx(null);
          }}
          onFocusCapture={() => setIsHovering(true)}
          onBlurCapture={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsHovering(false);
            }
          }}
        >
          <svg viewBox={`0 0 ${size} ${size}`} className="nc-wheel-svg" aria-hidden="true">
            <circle cx={cx} cy={cy} r={ringR} className="nc-wheel-ring" />
            <circle cx={cx} cy={cy} r={116} className="nc-wheel-inner-ring" />

            <g className="nc-wheel-orbit-spin">
              <circle cx={cx} cy={cy} r={ringR + 18} className="nc-wheel-dash-orbit" />
              <circle cx={cx + ringR + 18} cy={cy} r={4} className="nc-wheel-orbit-dot" />
              <circle cx={cx - ringR - 18} cy={cy} r={3} className="nc-wheel-orbit-dot is-muted" />
            </g>
            <g className="nc-wheel-orbit-spin-rev">
              <circle cx={cx} cy={cy} r={126} className="nc-wheel-dash-inner" />
            </g>

            {Array.from({ length: 72 }).map((_, i) => {
              const deg = i * 5;
              const p1 = polar(deg, ringR - (i % 9 === 0 ? 10 : 5));
              const p2 = polar(deg, ringR);
              return (
                <line
                  key={i}
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  className={i % 9 === 0 ? 'nc-wheel-tick is-major' : 'nc-wheel-tick'}
                />
              );
            })}

            {domain.items.map((item, i) => {
              const count = domain.items.length;
              const arcSpan = Math.min(165, count * 30);
              const spokeDeg =
                count === 1
                  ? startOffset + activeDomainIdx * stepDeg
                  : startOffset + activeDomainIdx * stepDeg - arcSpan / 2 + (i / (count - 1)) * arcSpan;
              const spokePos = polar(spokeDeg, spokeR);
              const hubEdge = polar(spokeDeg, 108);
              const isSelected = hoveredItemIdx === i || (hoveredItemIdx === null && i === 0);
              return (
                <path
                  key={`arc-${item.code}`}
                  d={`M ${hubEdge.x.toFixed(1)} ${hubEdge.y.toFixed(1)} Q ${cx} ${cy} ${spokePos.x.toFixed(1)} ${spokePos.y.toFixed(1)}`}
                  className={`nc-wheel-link-arc ${isSelected ? 'is-active' : ''}`}
                />
              );
            })}

            <path d={activeArcPath} className="nc-wheel-active-arc" />
          </svg>

          {/* Outer orbital domain pills placed cleanly outside the outer track */}
          {WHEEL_DOMAINS.map((d, idx) => {
            const deg = startOffset + idx * stepDeg;
            const pos = polar(deg, outerLabelR);
            const leftPct = (pos.x / size) * 100;
            const topPct = (pos.y / size) * 100;
            const isActive = idx === activeDomainIdx;
            return (
              <button
                key={d.id}
                type="button"
                className={`nc-wheel-cat ${isActive ? 'is-active' : ''}`}
                style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                onMouseEnter={() => {
                  setIsHovering(true);
                  setActiveDomainIdx(idx);
                  setHoveredItemIdx(0);
                }}
                onClick={() => {
                  setIsHovering(true);
                  setActiveDomainIdx(idx);
                  setHoveredItemIdx(0);
                }}
              >
                <span>{d.label}</span>
                <sup>{d.count}</sup>
              </button>
            );
          })}

          {/* Inner radial spokes — cleanly separated from center hub & outer ring */}
          {domain.items.map((item, i) => {
            const count = domain.items.length;
            const arcSpan = Math.min(165, count * 30);
            const spokeDeg =
              count === 1
                ? startOffset + activeDomainIdx * stepDeg
                : startOffset + activeDomainIdx * stepDeg - arcSpan / 2 + (i / (count - 1)) * arcSpan;
            const pos = polar(spokeDeg, spokeR);
            const leftPct = (pos.x / size) * 100;
            const topPct = (pos.y / size) * 100;
            const activeSpoke = hoveredItemIdx === i || (hoveredItemIdx === null && i === 0);
            return (
              <a
                key={item.code}
                href={item.href}
                onMouseEnter={() => {
                  setIsHovering(true);
                  setHoveredItemIdx(i);
                }}
                className={`nc-wheel-spoke ${activeSpoke ? 'is-active' : ''}`}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  transitionDelay: isHovering ? `${i * 22}ms` : '0ms',
                }}
              >
                {item.code}
              </a>
            );
          })}

          {/* Center hub */}
          <div className="nc-wheel-hub">
            <div className="nc-wheel-hub-icon">
              <ActiveIcon className="size-4 text-[#4D7CFF]" />
            </div>
            <h3 className="nc-wheel-hub-title">{domain.label}</h3>
            {isHovering ? (
              <>
                <p className="nc-wheel-hub-desc">
                  {selectedItem ? selectedItem.detail : domain.summary}
                </p>
                <div className="nc-wheel-hub-meta">
                  <span className="font-mono text-[11px] font-semibold text-[#4D7CFF]">{selectedItem.code}</span>
                  <span className="text-[11px] text-[var(--text-muted)]">· {selectedItem.label}</span>
                </div>
                <Button asChild size="sm" variant="secondary" className="mt-2 h-7 rounded-md text-xs font-medium">
                  <a href={selectedItem.href} className="no-underline">
                    Start with {selectedItem.code}
                    <ArrowUpRight className="size-3" />
                  </a>
                </Button>
              </>
            ) : (
              <>
                <p className="nc-wheel-hub-desc">{domain.summary}</p>
                <span className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                  <span className="size-1.5 rounded-full bg-[#4D7CFF] animate-pulse" />
                  Hover to reveal tools
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Mobile / Tablet compact domain tabs */}
      <div className="nc-wheel-mobile">
        <div className="nc-wheel-mobile-tabs" role="tablist" aria-label="Workspace domains">
          {WHEEL_DOMAINS.map((d, idx) => (
            <button
              key={d.id}
              type="button"
              role="tab"
              aria-selected={idx === activeDomainIdx}
              onClick={() => {
                setActiveDomainIdx(idx);
                setHoveredItemIdx(0);
              }}
              className={`nc-market-tab ${idx === activeDomainIdx ? 'is-active' : ''}`}
            >
              {d.label} <span className="opacity-60 font-mono text-[10px]">{d.count}</span>
            </button>
          ))}
        </div>
        <div className="nc-wheel-mobile-card">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold">{domain.label}</span>
            <span className="font-mono text-xs text-[#4D7CFF]">{domain.count} items</span>
          </div>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">{domain.summary}</p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {domain.items.map((item) => (
              <a
                key={item.code}
                href={item.href}
                className="rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] no-underline hover:border-[#4D7CFF]/60"
              >
                {item.code}
              </a>
            ))}
          </div>
        </div>
      </div>

      {/* BackQuant Signature Centered Underline Search (Only place search lives on Homepage) */}
      <div className="nc-wheel-search-wrap">
        <div className="nc-wheel-search-row">
          <Search className="size-4 text-[var(--text-muted)] shrink-0" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type to search symbols, timeframes, or tools (e.g. BANKNIFTY, 7m, XAUUSD)..."
            aria-label="Search commands or symbols"
            className="h-10 border-0 bg-transparent px-0 text-sm shadow-none focus-visible:ring-0"
          />
          <span className="font-mono text-[11px] text-[var(--text-muted)]">38 tools</span>
        </div>

        {filteredItems.length > 0 && (
          <div className="nc-wheel-search-results">
            {filteredItems.map((m) => (
              <a
                key={`${m.domain}-${m.code}`}
                href={m.href}
                className="nc-wheel-search-hit"
              >
                <span className="font-mono text-xs font-semibold text-[#4D7CFF]">{m.code}</span>
                <span className="text-xs font-medium text-[var(--text-primary)] truncate">{m.label}</span>
                <span className="ml-auto font-mono text-[10px] text-[var(--text-muted)]">{m.domain}</span>
              </a>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
