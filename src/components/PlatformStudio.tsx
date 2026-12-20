import * as React from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import {
  Activity,
  ArrowUpRight,
  CandlestickChart,
  Code2,
  Pause,
  PencilRuler,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

type StudioTab = 'charting' | 'replay' | 'pine' | 'drawings';

interface SampleCandle {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
}

const REPLAY_SAMPLE_BARS: SampleCandle[] = [
  { t: '09:00', o: 94120, h: 94340, l: 93980, c: 94280 },
  { t: '10:00', o: 94280, h: 94510, l: 94190, c: 94440 },
  { t: '11:00', o: 94440, h: 94620, l: 94290, c: 94350 },
  { t: '12:00', o: 94350, h: 94480, l: 94060, c: 94110 },
  { t: '13:00', o: 94110, h: 94390, l: 94010, c: 94320 },
  { t: '14:00', o: 94320, h: 94780, l: 94280, c: 94710 },
  { t: '15:00', o: 94710, h: 94940, l: 94590, c: 94860 },
  { t: '16:00', o: 94860, h: 94990, l: 94680, c: 94730 },
  { t: '17:00', o: 94730, h: 95180, l: 94690, c: 95110 },
  { t: '18:00', o: 95110, h: 95360, l: 95020, c: 95290 },
  { t: '19:00', o: 95290, h: 95520, l: 95160, c: 95470 },
  { t: '20:00', o: 95470, h: 95640, l: 95280, c: 95390 },
  { t: '21:00', o: 95390, h: 95820, l: 95340, c: 95760 },
  { t: '22:00', o: 95760, h: 96040, l: 95690, c: 95980 },
  { t: '23:00', o: 95980, h: 96190, l: 95850, c: 96120 },
  { t: '00:00', o: 96120, h: 96420, l: 96030, c: 96340 },
];

const PINE_EXAMPLES = [
  {
    id: 'ema',
    title: 'Dual EMA Structure',
    summary: 'Overlays fast 21 and slow 50 exponential moving averages directly on price candles to frame trend bias.',
    outputs: ['Fast EMA (21)', 'Slow EMA (50)', 'Configurable inputs'],
    code: [
      '//@version=5',
      'indicator("Structure EMA Cross", overlay=true)',
      'fastLen = input.int(21, "Fast EMA")',
      'slowLen = input.int(50, "Slow EMA")',
      'fast = ta.ema(close, fastLen)',
      'slow = ta.ema(close, slowLen)',
      'plot(fast, color=color.new(#4D7CFF, 0), title="EMA Fast")',
      'plot(slow, color=color.new(#089981, 0), title="EMA Slow")',
    ],
  },
  {
    id: 'rsi',
    title: 'RSI Momentum Band',
    summary: 'Evaluates 14-period relative strength in a dedicated lower pane with static 70 and 30 threshold guides.',
    outputs: ['RSI (14)', 'Upper / Lower guide lines', 'Lower oscillator pane'],
    code: [
      '//@version=5',
      'indicator("RSI Momentum Zone", overlay=false)',
      'len = input.int(14, "RSI Length")',
      'rsiVal = ta.rsi(close, len)',
      'plot(rsiVal, color=color.new(#4D7CFF, 0), title="RSI")',
      'hline(70, "Overbought", color=color.gray)',
      'hline(30, "Oversold", color=color.gray)',
    ],
  },
  {
    id: 'macd',
    title: 'MACD Signal Momentum',
    summary: 'Computes classic 12 / 26 / 9 MACD line, signal line, and histogram differential in an isolated sub-pane.',
    outputs: ['MACD Line', 'Signal (9)', 'Histogram delta'],
    code: [
      '//@version=5',
      'indicator("MACD Momentum", overlay=false)',
      '[macdLine, signalLine, histLine] = ta.macd(close, 12, 26, 9)',
      'plot(histLine, style=plot.style_columns, title="Histogram")',
      'plot(macdLine, color=color.new(#26A69A, 0), title="MACD")',
      'plot(signalLine, color=color.new(#EF5350, 0), title="Signal")',
    ],
  },
] as const;

type DrawingMode = 'trendline' | 'fibonacci' | 'channel' | 'riskbox';

const DRAWING_ITEMS: Array<{
  id: DrawingMode;
  label: string;
  desc: string;
  spec: string;
}> = [
  {
    id: 'trendline',
    label: 'Trendline',
    desc: 'Anchor diagonal rays cleanly across swing highs and lows with optional magnetic OHLC snap.',
    spec: '2-point ray · Magnetic snap',
  },
  {
    id: 'fibonacci',
    label: 'Fibonacci Retracement',
    desc: 'Project 0.236, 0.382, 0.500, 0.618, and 0.786 pullback zones directly across an impulse leg.',
    spec: 'Key ratios · Auto price labels',
  },
  {
    id: 'channel',
    label: 'Parallel Channel',
    desc: 'Track ascending or descending trend boundaries with balanced median centerline alignment.',
    spec: 'Parallel trend rails · Median line',
  },
  {
    id: 'riskbox',
    label: 'Long / Short Risk Box',
    desc: 'Measure entry, stop-loss, target zone, and planned Risk-to-Reward ratio directly on canvas.',
    spec: 'Entry · Stop · Target ratio',
  },
];

function ReplayPreviewPanel() {
  const [visibleCount, setVisibleCount] = React.useState(9);
  const [playing, setPlaying] = React.useState(false);
  const [speed, setSpeed] = React.useState<1 | 3>(1);

  React.useEffect(() => {
    if (!playing) return;
    const ms = speed === 3 ? 380 : 900;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      setVisibleCount((prev) => {
        if (prev >= REPLAY_SAMPLE_BARS.length) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, ms);
    return () => window.clearInterval(timer);
  }, [playing, speed]);

  const bars = REPLAY_SAMPLE_BARS.slice(0, visibleCount);
  const lastBar = bars[bars.length - 1];
  const minP = Math.min(...REPLAY_SAMPLE_BARS.map((b) => b.l)) - 120;
  const maxP = Math.max(...REPLAY_SAMPLE_BARS.map((b) => b.h)) + 120;
  const w = 560;
  const h = 230;
  const padX = 20;
  const padY = 18;
  const plotW = w - padX * 2;
  const plotH = h - padY * 2;
  const stepX = plotW / REPLAY_SAMPLE_BARS.length;
  const toY = (p: number) => padY + ((maxP - p) / (maxP - minP)) * plotH;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.75fr)] items-center">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-3.5 py-2.5">
          <div className="flex items-center gap-2 text-xs">
            <span className="font-mono font-semibold text-[var(--foreground)]">BTCUSDT · 1h</span>
            <span className="rounded border border-[var(--border)] bg-[var(--secondary)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--muted-foreground)]">
              SAMPLE DEMO
            </span>
          </div>
          <div className="font-mono text-xs tabular-nums text-[var(--muted-foreground)]">
            Bar <strong className="text-[var(--foreground)]">{visibleCount}</strong> / {REPLAY_SAMPLE_BARS.length} · Close{' '}
            <strong className="text-[#26A69A]">{lastBar.c.toLocaleString('en-US')}</strong>
          </div>
        </div>

        <div className="p-3">
          <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto" role="img" aria-label="Sample bar replay progression">
            {[0.2, 0.4, 0.6, 0.8].map((ratio) => (
              <line
                key={ratio}
                x1={padX}
                y1={padY + plotH * ratio}
                x2={w - padX}
                y2={padY + plotH * ratio}
                stroke="currentColor"
                strokeOpacity={0.07}
              />
            ))}
            {bars.map((bar, idx) => {
              const x = padX + (idx + 0.5) * stepX;
              const up = bar.c >= bar.o;
              const fill = up ? '#26A69A' : '#EF5350';
              const yH = toY(bar.h);
              const yL = toY(bar.l);
              const yO = toY(bar.o);
              const yC = toY(bar.c);
              const top = Math.min(yO, yC);
              const bodyH = Math.max(2, Math.abs(yC - yO));
              const bw = Math.max(8, stepX * 0.52);
              return (
                <g key={bar.t}>
                  <line x1={x} y1={yH} x2={x} y2={yL} stroke={fill} strokeWidth={1.5} />
                  <rect x={x - bw / 2} y={top} width={bw} height={bodyH} rx={1.5} fill={fill} />
                </g>
              );
            })}
            {/* Cut / Future Hidden Boundary */}
            <line
              x1={padX + visibleCount * stepX}
              y1={padY}
              x2={padX + visibleCount * stepX}
              y2={h - padY}
              stroke="#4D7CFF"
              strokeWidth={1.4}
              strokeDasharray="4 4"
            />
          </svg>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--card)] px-3.5 py-2.5">
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setPlaying(false);
                setVisibleCount((v) => Math.max(3, v - 1));
              }}
              aria-label="Step back one bar"
              className="h-8 gap-1 px-2.5 text-xs"
            >
              <SkipBack className="size-3.5" />
              Back
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                if (visibleCount >= REPLAY_SAMPLE_BARS.length) setVisibleCount(4);
                setPlaying((p) => !p);
              }}
              className="h-8 gap-1.5 bg-[#4D7CFF] px-3 text-xs font-semibold text-white hover:bg-[#628DFF]"
            >
              {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
              {playing ? 'Pause' : 'Play'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setPlaying(false);
                setVisibleCount((v) => Math.min(REPLAY_SAMPLE_BARS.length, v + 1));
              }}
              aria-label="Step forward one bar"
              className="h-8 gap-1 px-2.5 text-xs"
            >
              Step
              <SkipForward className="size-3.5" />
            </Button>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={speed === 3 ? 'secondary' : 'ghost'}
              onClick={() => setSpeed((s) => (s === 1 ? 3 : 1))}
              className="h-8 px-2.5 font-mono text-xs"
            >
              {speed}x
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setPlaying(false);
                setVisibleCount(7);
              }}
              aria-label="Reset sample replay"
              className="h-8 px-2 text-xs"
            >
              <RotateCcw className="size-3.5" />
            </Button>
          </div>
        </div>
      </div>

      <div className="space-y-4">
        <div className="inline-flex items-center gap-2 text-xs font-medium text-[#4D7CFF]">
          <Play className="size-3.5" />
          <span>Historical Bar Replay</span>
        </div>
        <h3 className="text-2xl font-bold tracking-tight text-[var(--foreground)]">
          Rehearse entries without future bias.
        </h3>
        <p className="text-sm leading-relaxed text-[var(--muted-foreground)]">
          Cut historical price action to any session point and step forward candle by candle. Switching timeframes keeps your replay anchor intact in the full terminal instead of jumping back to live candles.
        </p>
        <ul className="space-y-2 text-sm text-[var(--muted-foreground)]">
          <li className="flex items-center gap-2">
            <span className="size-1.5 rounded-full bg-[#4D7CFF]" />
            <span>Preserves replay position across timeframe switches</span>
          </li>
          <li className="flex items-center gap-2">
            <span className="size-1.5 rounded-full bg-[#4D7CFF]" />
            <span>Works seamlessly across Forex, Gold, Indices, Equities, and Crypto</span>
          </li>
        </ul>
        <div className="pt-2">
          <a
            href="/chart?replay=1"
            className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#4D7CFF] px-4 text-sm font-semibold text-white no-underline transition-colors hover:bg-[#628DFF]"
          >
            <span>Open Replay in Terminal</span>
            <ArrowUpRight className="size-4" />
          </a>
        </div>
      </div>
    </div>
  );
}

function PinePreviewPanel() {
  const [selectedId, setSelectedId] = React.useState<'ema' | 'rsi' | 'macd'>('ema');
  const current = PINE_EXAMPLES.find((item) => item.id === selectedId) || PINE_EXAMPLES[0];

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] items-center">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-3.5 py-2.5">
          <div className="flex flex-wrap gap-1.5">
            {PINE_EXAMPLES.map((ex) => (
              <button
                key={ex.id}
                type="button"
                onClick={() => setSelectedId(ex.id)}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  selectedId === ex.id
                    ? 'border-[#4D7CFF]/50 bg-[#4D7CFF]/15 text-[var(--foreground)]'
                    : 'border-transparent bg-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                }`}
              >
                {ex.title}
              </button>
            ))}
          </div>
          <span className="font-mono text-[11px] text-[var(--muted-foreground)]">PineTS Runtime</span>
        </div>

        <pre className="m-0 overflow-x-auto p-4 font-mono text-[12.5px] leading-6 text-[var(--foreground)]">
          <code>
            {current.code.map((line, i) => (
              <div key={line} className="flex gap-4">
                <span className="select-none text-right text-[var(--muted-foreground)]/55 w-4 tabular-nums">
                  {i + 1}
                </span>
                <span
                  className={
                    line.startsWith('//')
                      ? 'text-[var(--muted-foreground)]'
                      : line.includes('plot(') || line.includes('hline(')
                      ? 'text-[#089981]'
                      : line.includes('indicator(')
                      ? 'text-[#4D7CFF]'
                      : 'text-[var(--foreground)]'
                  }
                >
                  {line}
                </span>
              </div>
            ))}
          </code>
        </pre>

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] bg-[var(--card)] px-4 py-2.5">
          {current.outputs.map((out) => (
            <span
              key={out}
              className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)]"
            >
              {out}
            </span>
          ))}
        </div>
      </div>

      <div className="space-y-4">
        <div className="inline-flex items-center gap-2 text-xs font-medium text-[#4D7CFF]">
          <Code2 className="size-3.5" />
          <span>Client-Side Pine Scripting</span>
        </div>
        <h3 className="text-2xl font-bold tracking-tight text-[var(--foreground)]">
          Write indicators beside live price action.
        </h3>
        <p className="text-sm leading-relaxed text-[var(--muted-foreground)]">{current.summary}</p>
        <p className="text-sm leading-relaxed text-[var(--muted-foreground)]">
          Edit scripts inside the terminal sidebar, save reusable indicator templates, and sync custom scripts across signed-in sessions.
        </p>
        <div className="pt-2">
          <a
            href="/chart"
            className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#4D7CFF] px-4 text-sm font-semibold text-white no-underline transition-colors hover:bg-[#628DFF]"
          >
            <span>Launch Script Editor</span>
            <ArrowUpRight className="size-4" />
          </a>
        </div>
      </div>
    </div>
  );
}

function DrawingToolsPreviewPanel() {
  const [tool, setTool] = React.useState<DrawingMode>('fibonacci');
  const active = DRAWING_ITEMS.find((d) => d.id === tool) || DRAWING_ITEMS[0];

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] items-center">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-3.5 py-2.5">
          <div className="flex flex-wrap gap-1.5">
            {DRAWING_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTool(item.id)}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  tool === item.id
                    ? 'border-[#4D7CFF]/50 bg-[#4D7CFF]/15 text-[var(--foreground)]'
                    : 'border-transparent bg-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <span className="font-mono text-[11px] text-[var(--muted-foreground)]">{active.spec}</span>
        </div>

        <div className="p-4">
          <svg viewBox="0 0 560 220" className="w-full h-auto" role="img" aria-label={`${active.label} diagram`}>
            {[40, 88, 136, 184].map((y) => (
              <line key={y} x1={16} y1={y} x2={544} y2={y} stroke="currentColor" strokeOpacity={0.07} />
            ))}
            {/* Reference Price Action Structure */}
            <path
              d="M28 170 L84 146 L128 158 L194 94 L242 112 L316 48 L368 88 L428 118 L516 56"
              fill="none"
              stroke="currentColor"
              strokeOpacity={0.42}
              strokeWidth={2}
              strokeLinejoin="round"
            />
            {tool === 'trendline' && (
              <g>
                <line x1={28} y1={174} x2={520} y2={42} stroke="#4D7CFF" strokeWidth={2} />
                <circle cx={28} cy={174} r={4.5} fill="#4D7CFF" />
                <circle cx={316} cy={96} r={4.5} fill="#4D7CFF" />
              </g>
            )}
            {tool === 'fibonacci' && (
              <g fontFamily="IBM Plex Mono, monospace" fontSize="11">
                {[
                  { y: 48, label: '0.000', col: '#9B9EA6' },
                  { y: 95, label: '0.382', col: '#089981' },
                  { y: 118, label: '0.500', col: '#4D7CFF' },
                  { y: 141, label: '0.618', col: '#089981' },
                  { y: 174, label: '1.000', col: '#9B9EA6' },
                ].map((lvl) => (
                  <g key={lvl.label}>
                    <line x1={96} y1={lvl.y} x2={492} y2={lvl.y} stroke={lvl.col} strokeWidth={1.3} strokeDasharray="4 3" />
                    <text x={500} y={lvl.y + 4} fill={lvl.col}>
                      {lvl.label}
                    </text>
                  </g>
                ))}
              </g>
            )}
            {tool === 'channel' && (
              <g>
                <polygon points="48,140 508,32 508,108 48,216" fill="#4D7CFF" fillOpacity={0.08} />
                <line x1={48} y1={140} x2={508} y2={32} stroke="#4D7CFF" strokeWidth={1.8} />
                <line x1={48} y1={178} x2={508} y2={70} stroke="#4D7CFF" strokeOpacity={0.55} strokeDasharray="5 4" />
                <line x1={48} y1={216} x2={508} y2={108} stroke="#4D7CFF" strokeWidth={1.8} />
              </g>
            )}
            {tool === 'riskbox' && (
              <g fontFamily="IBM Plex Mono, monospace" fontSize="11">
                <rect x={368} y={44} width={144} height={44} fill="#089981" fillOpacity={0.2} stroke="#089981" />
                <rect x={368} y={88} width={144} height={36} fill="#F23645" fillOpacity={0.2} stroke="#F23645" />
                <text x={378} y={69} fill="#089981">
                  Target (+2.8R)
                </text>
                <text x={378} y={110} fill="#F23645">
                  Stop Loss (-1.0R)
                </text>
              </g>
            )}
          </svg>
        </div>
      </div>

      <div className="space-y-4">
        <div className="inline-flex items-center gap-2 text-xs font-medium text-[#4D7CFF]">
          <PencilRuler className="size-3.5" />
          <span>Precision Geometry</span>
        </div>
        <h3 className="text-2xl font-bold tracking-tight text-[var(--foreground)]">
          Annotation tools that stay out of your way.
        </h3>
        <p className="text-sm leading-relaxed text-[var(--muted-foreground)]">{active.desc}</p>
        <p className="text-sm leading-relaxed text-[var(--muted-foreground)]">
          Save custom tool color presets and templates, dock favorite tools, and restore drawings across signed-in sessions.
        </p>
        <div className="pt-2">
          <a
            href="/chart"
            className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#4D7CFF] px-4 text-sm font-semibold text-white no-underline transition-colors hover:bg-[#628DFF]"
          >
            <span>Try Drawing Tools</span>
            <ArrowUpRight className="size-4" />
          </a>
        </div>
      </div>
    </div>
  );
}

export function PlatformStudio() {
  const [tab, setTab] = React.useState<StudioTab>('charting');

  return (
    <MotionConfig reducedMotion="user">
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 sm:p-6">
        <Tabs value={tab} onValueChange={(v) => setTab(v as StudioTab)} className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
            <TabsList className="grid grid-cols-2 sm:inline-flex !h-auto w-full sm:w-fit gap-1 bg-[var(--background)] p-1 border border-[var(--border)]">
              <TabsTrigger value="charting" className="h-8 gap-1.5 px-2.5 sm:px-3 text-xs sm:text-sm">
                <CandlestickChart className="size-3.5 shrink-0" />
                <span>Charting</span>
              </TabsTrigger>
              <TabsTrigger value="replay" className="h-8 gap-1.5 px-2.5 sm:px-3 text-xs sm:text-sm">
                <Play className="size-3.5 shrink-0" />
                <span>Bar Replay</span>
              </TabsTrigger>
              <TabsTrigger value="pine" className="h-8 gap-1.5 px-2.5 sm:px-3 text-xs sm:text-sm">
                <Code2 className="size-3.5 shrink-0" />
                <span>Indicators</span>
              </TabsTrigger>
              <TabsTrigger value="drawings" className="h-8 gap-1.5 px-2.5 sm:px-3 text-xs sm:text-sm">
                <PencilRuler className="size-3.5 shrink-0" />
                <span>Drawings</span>
              </TabsTrigger>
            </TabsList>

            <span className="inline-flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
              <Activity className="size-3.5 text-[#089981]" />
              Forex · Metals · Indices · India NSE · Crypto
            </span>
          </div>

          <div className="min-h-[340px]">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div
                key={tab}
                initial={{ opacity: 0, transform: 'translateY(6px)' }}
                animate={{ opacity: 1, transform: 'translateY(0px)' }}
                exit={{ opacity: 0, transform: 'translateY(-4px)' }}
                transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
              >
                {tab === 'charting' && (
                  <div className="grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.75fr)] items-center">
                    <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] overflow-hidden">
                      <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--card)] px-4 py-2.5">
                        <span className="text-xs font-semibold text-[var(--foreground)]">Streaming Market Classes</span>
                        <span className="font-mono text-[11px] text-[var(--muted-foreground)]">Seconds to Quarterly</span>
                      </div>
                      <div className="divide-y divide-[var(--border)]">
                        {[
                          { feed: 'Gold & Precious Metals', pair: 'XAUUSD', mode: 'Real-Time Ticks', sym: 'PEPPERSTONE:XAUUSD', live: true },
                          { feed: 'Global FX Majors', pair: 'EURUSD · GBPUSD', mode: 'Sub-ms Feed', sym: 'PEPPERSTONE:EURUSD', live: true },
                          { feed: 'Indian Equity Index', pair: 'INDIA:BANKNIFTY', mode: 'Live Session', sym: 'INDIA:BANKNIFTY', live: true },
                          { feed: 'US Tech Index', pair: 'NAS100', mode: 'Continuous CFD', sym: 'PEPPERSTONE:NAS100', live: true },
                          { feed: 'Digital Assets Spot', pair: 'BTCUSDT · ETHUSDT', mode: '24/7 Orderflow', sym: 'BINANCE:BTCUSDT', live: true },
                        ].map((row) => (
                          <a
                            key={row.feed}
                            href={`/chart?symbol=${encodeURIComponent(row.sym)}`}
                            className="flex items-center justify-between gap-3 px-4 py-2.5 text-left no-underline transition-colors hover:bg-[var(--card)]"
                          >
                            <div className="min-w-0">
                              <div className="text-sm font-medium text-[var(--foreground)]">{row.feed}</div>
                              <div className="font-mono text-xs text-[var(--muted-foreground)] truncate">{row.pair}</div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="hidden sm:inline font-mono text-[11px] text-[var(--muted-foreground)]">{row.mode}</span>
                              <ArrowUpRight className="size-3.5 text-[var(--muted-foreground)]" />
                            </div>
                          </a>
                        ))}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--card)] px-4 py-2.5 text-xs text-[var(--muted-foreground)]">
                        <span>Candles · Line · Area · Heikin Ashi · Baseline</span>
                        <span className="font-mono">1s · 1m · 5m · 15m · 1h · 4h · 1D</span>
                      </div>
                    </div>

                    <div className="space-y-4">
                      <div className="inline-flex items-center gap-2 text-xs font-medium text-[#4D7CFF]">
                        <CandlestickChart className="size-3.5" />
                        <span>Multi-Asset Terminal</span>
                      </div>
                      <h3 className="text-2xl font-bold tracking-tight text-[var(--foreground)]">
                        Built to keep price structure first.
                      </h3>
                      <p className="text-sm leading-relaxed text-[var(--muted-foreground)]">
                        High-DPI WebGL charting with cursor-anchored zoom, deep historical backfill on scroll, custom timeframes, and zero subscription upsells.
                      </p>
                      <dl className="m-0 grid grid-cols-2 gap-3 border-t border-[var(--border)] pt-3 text-xs">
                        <div>
                          <dt className="text-[var(--muted-foreground)]">Initial Load</dt>
                          <dd className="m-0 mt-0.5 font-mono font-semibold text-[var(--foreground)]">600 Candles + Backfill</dd>
                        </div>
                        <div>
                          <dt className="text-[var(--muted-foreground)]">Chart Modes</dt>
                          <dd className="m-0 mt-0.5 font-mono font-semibold text-[var(--foreground)]">Candles · Line · Heikin Ashi</dd>
                        </div>
                      </dl>
                      <div className="pt-1">
                        <a
                          href="/chart"
                          className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#4D7CFF] px-4 text-sm font-semibold text-white no-underline transition-colors hover:bg-[#628DFF]"
                        >
                          <span>Start free</span>
                          <ArrowUpRight className="size-4" />
                        </a>
                      </div>
                    </div>
                  </div>
                )}

                {tab === 'replay' && <ReplayPreviewPanel />}
                {tab === 'pine' && <PinePreviewPanel />}
                {tab === 'drawings' && <DrawingToolsPreviewPanel />}
              </motion.div>
            </AnimatePresence>
          </div>
        </Tabs>
      </div>
    </MotionConfig>
  );
}
