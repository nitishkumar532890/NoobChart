/* ==========================================================================
   NoobChart Shared Market Data, Sparklines & Interactive Chart Showcase
   Honest Live (Binance / Kraken) vs Explicit Demo / Sample Attribution
   ========================================================================== */

export const MARKET_CATEGORIES = [
  { id: 'crypto', label: 'Crypto' },
  { id: 'forex', label: 'Forex' },
  { id: 'commodities', label: 'Commodities' },
  { id: 'indices', label: 'Indices' },
  { id: 'stocks', label: 'Stocks' },
  { id: 'futures', label: 'Futures' },
];

export const MARKET_UNIVERSE = {
  crypto: [
    { symbol: 'BTCUSDT', name: 'Bitcoin / Tether', exchange: 'Binance', feed: 'binance', price: 96420.5, changePct: 2.18, high24h: 97180.0, low24h: 93840.0, decimals: 2, chartSymbol: 'BTCUSDT', spark: [93400, 93820, 94150, 93980, 94610, 95120, 94890, 95480, 95910, 96120, 96420.5] },
    { symbol: 'ETHUSDT', name: 'Ethereum / Tether', exchange: 'Binance', feed: 'binance', price: 3648.2, changePct: 1.74, high24h: 3695.0, low24h: 3560.4, decimals: 2, chartSymbol: 'ETHUSDT', spark: [3540, 3558, 3572, 3560, 3588, 3605, 3592, 3618, 3630, 3639, 3648.2] },
    { symbol: 'SOLUSDT', name: 'Solana / Tether', exchange: 'Binance', feed: 'binance', price: 238.45, changePct: -0.92, high24h: 244.1, low24h: 235.2, decimals: 2, chartSymbol: 'SOLUSDT', spark: [243.5, 242.8, 243.1, 241.6, 240.9, 241.4, 240.1, 239.2, 238.9, 238.1, 238.45] },
    { symbol: 'BNBUSDT', name: 'BNB / Tether', exchange: 'Binance', feed: 'binance', price: 652.8, changePct: 0.84, high24h: 659.0, low24h: 643.5, decimals: 2, chartSymbol: 'BNBUSDT', spark: [644, 646, 645.2, 647.5, 648.1, 649.4, 650.0, 649.2, 651.1, 652.0, 652.8] },
    { symbol: 'PAXGUSDT', name: 'PAX Gold / Tether', exchange: 'Binance', feed: 'binance', price: 2662.4, changePct: 0.42, high24h: 2671.0, low24h: 2645.8, decimals: 2, chartSymbol: 'PAXGUSDT', spark: [2648, 2650, 2651, 2649.5, 2653, 2655.2, 2654.8, 2657, 2659.1, 2660.5, 2662.4] },
  ],
  forex: [
    { symbol: 'EURUSD', name: 'Euro / US Dollar', exchange: 'Kraken', feed: 'kraken', krakenPair: 'EURUSD', krakenKey: 'ZEURZUSD', price: 1.0564, changePct: -0.18, high24h: 1.0598, low24h: 1.0539, decimals: 4, chartSymbol: 'EURUSD', spark: [1.0588, 1.0584, 1.0589, 1.0581, 1.0576, 1.0572, 1.0575, 1.0569, 1.0567, 1.0562, 1.0564] },
    { symbol: 'GBPUSD', name: 'British Pound / USD', exchange: 'Kraken', feed: 'kraken', krakenPair: 'GBPUSD', krakenKey: 'ZGBPZUSD', price: 1.2718, changePct: 0.24, high24h: 1.2742, low24h: 1.2675, decimals: 4, chartSymbol: 'GBPUSD', spark: [1.2682, 1.2688, 1.2691, 1.2685, 1.2696, 1.2704, 1.2701, 1.2709, 1.2712, 1.2715, 1.2718] },
    { symbol: 'USDJPY', name: 'US Dollar / Japanese Yen', exchange: 'Kraken', feed: 'kraken', krakenPair: 'USDJPY', krakenKey: 'ZUSDZJPY', price: 150.28, changePct: 0.46, high24h: 150.74, low24h: 149.42, decimals: 2, chartSymbol: 'USDJPY', spark: [149.5, 149.62, 149.58, 149.75, 149.84, 149.92, 150.05, 150.02, 150.14, 150.21, 150.28] },
    { symbol: 'EURJPY', name: 'Euro / Japanese Yen', exchange: 'Kraken', feed: 'kraken', krakenPair: 'EURJPY', krakenKey: 'EURJPY', price: 158.76, changePct: 0.29, high24h: 159.18, low24h: 158.02, decimals: 2, chartSymbol: 'EURJPY', spark: [158.2, 158.31, 158.28, 158.42, 158.5, 158.48, 158.61, 158.58, 158.68, 158.72, 158.76] },
  ],
  commodities: [
    { symbol: 'XAUUSD', name: 'Gold Spot / US Dollar', exchange: 'Sample Benchmark', feed: 'demo', price: 2658.4, changePct: 0.68, high24h: 2666.2, low24h: 2634.8, decimals: 2, chartSymbol: 'XAUUSD', spark: [2638, 2641, 2643, 2640, 2646, 2649, 2647, 2651, 2654, 2656, 2658.4] },
    { symbol: 'XAGUSD', name: 'Silver Spot / US Dollar', exchange: 'Sample Benchmark', feed: 'demo', price: 30.84, changePct: 1.12, high24h: 31.12, low24h: 30.38, decimals: 2, chartSymbol: 'XAUUSD', spark: [30.42, 30.48, 30.45, 30.56, 30.61, 30.68, 30.64, 30.72, 30.78, 30.81, 30.84] },
    { symbol: 'USOIL', name: 'WTI Crude Benchmark', exchange: 'Sample Benchmark', feed: 'demo', price: 68.72, changePct: -0.64, high24h: 69.45, low24h: 68.25, decimals: 2, chartSymbol: 'BTCUSDT', spark: [69.3, 69.22, 69.28, 69.14, 69.05, 68.98, 69.02, 68.89, 68.82, 68.76, 68.72] },
  ],
  indices: [
    { symbol: 'NDX', name: 'NASDAQ 100 Index', exchange: 'Sample Benchmark', feed: 'demo', price: 20902.4, changePct: 0.88, high24h: 20964.0, low24h: 20690.5, decimals: 2, chartSymbol: 'BTCUSDT', spark: [20710, 20740, 20765, 20752, 20795, 20820, 20808, 20845, 20870, 20888, 20902.4] },
    { symbol: 'SPX', name: 'S&P 500 Index', exchange: 'Sample Benchmark', feed: 'demo', price: 6032.15, changePct: 0.54, high24h: 6044.8, low24h: 5992.4, decimals: 2, chartSymbol: 'ETHUSDT', spark: [5995, 6001, 6006, 6003, 6012, 6018, 6015, 6022, 6026, 6029, 6032.15] },
    { symbol: 'NI225', name: 'Nikkei 225 Index', exchange: 'Sample Benchmark', feed: 'demo', price: 38462.0, changePct: 0.72, high24h: 38610.0, low24h: 38190.0, decimals: 1, chartSymbol: 'BTCUSDT', spark: [38210, 38245, 38280, 38260, 38320, 38355, 38340, 38390, 38420, 38445, 38462] },
  ],
  stocks: [
    { symbol: 'NVDA', name: 'NVIDIA Corporation', exchange: 'Sample Benchmark', feed: 'demo', price: 138.25, changePct: 1.94, high24h: 139.6, low24h: 135.4, decimals: 2, chartSymbol: 'ETHUSDT', spark: [135.5, 136.0, 135.8, 136.4, 136.9, 137.1, 137.4, 137.2, 137.8, 138.0, 138.25] },
    { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'Sample Benchmark', feed: 'demo', price: 237.33, changePct: 0.62, high24h: 238.1, low24h: 235.15, decimals: 2, chartSymbol: 'SOLUSDT', spark: [235.6, 235.8, 236.0, 235.9, 236.3, 236.6, 236.5, 236.9, 237.1, 237.2, 237.33] },
    { symbol: 'MSFT', name: 'Microsoft Corporation', exchange: 'Sample Benchmark', feed: 'demo', price: 423.46, changePct: -0.31, high24h: 425.9, low24h: 421.8, decimals: 2, chartSymbol: 'BNBUSDT', spark: [425.1, 424.9, 425.2, 424.6, 424.4, 424.1, 424.3, 423.9, 423.7, 423.5, 423.46] },
  ],
  futures: [
    { symbol: 'ES1!', name: 'E-Mini S&P 500 Futures', exchange: 'Sample Benchmark', feed: 'demo', price: 6046.5, changePct: 0.51, high24h: 6058.25, low24h: 6008.75, decimals: 2, chartSymbol: 'ETHUSDT', spark: [6012, 6018, 6021, 6019, 6028, 6033, 6031, 6038, 6041, 6044, 6046.5] },
    { symbol: 'NQ1!', name: 'E-Mini Nasdaq-100 Futures', exchange: 'Sample Benchmark', feed: 'demo', price: 20964.25, changePct: 0.84, high24h: 21020.0, low24h: 20755.5, decimals: 2, chartSymbol: 'BTCUSDT', spark: [20780, 20810, 20835, 20825, 20868, 20895, 20885, 20920, 20942, 20955, 20964.25] },
    { symbol: 'GC1!', name: 'COMEX Gold Futures', exchange: 'Sample Benchmark', feed: 'demo', price: 2678.9, changePct: 0.71, high24h: 2687.4, low24h: 2654.2, decimals: 2, chartSymbol: 'XAUUSD', spark: [2656, 2660, 2663, 2661, 2667, 2670, 2668, 2673, 2675, 2677, 2678.9] },
  ],
};

export function formatPrice(val, decimals = 2) {
  const num = Number(val);
  if (!Number.isFinite(num)) return '—';
  return num.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatSignedPct(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return '0.00%';
  const prefix = num >= 0 ? '+' : '';
  return `${prefix}${num.toFixed(2)}%`;
}

export function renderSparklineSvg(values = [], isPositive = true, width = 104, height = 30) {
  if (!values.length) return '';
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pad = 2;
  const stepX = (width - pad * 2) / Math.max(1, values.length - 1);
  const pts = values.map((v, i) => {
    const x = +(pad + i * stepX).toFixed(1);
    const y = +(height - pad - ((v - min) / span) * (height - pad * 2)).toFixed(1);
    return `${x},${y}`;
  });
  const stroke = isPositive ? 'var(--bull)' : 'var(--bear)';
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" aria-hidden="true"><polyline points="${pts.join(' ')}" stroke="${stroke}" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function build24hCurve(open, low, high, close, fallbackSeed = []) {
  const valid = Number.isFinite(open) && Number.isFinite(low) && Number.isFinite(high) && Number.isFinite(close) && high > low;
  if (!valid) return fallbackSeed;
  const steps = 16;
  const pts = [];
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    const linear = open + (close - open) * t;
    const wave = Math.sin(t * Math.PI * 2.4) * (high - low) * 0.22 + Math.cos(t * Math.PI * 4.1) * (high - low) * 0.08;
    const clamped = Math.max(low, Math.min(high, i === 0 ? open : i === steps - 1 ? close : linear + wave));
    pts.push(clamped);
  }
  return pts;
}

/**
 * Updates live quotes AND real 24h sparkline closes for Binance Crypto + Kraken Forex.
 * Never claims live status on unintegrated benchmark items.
 */
export async function fetchLiveMarketQuotes(signal) {
  const status = { cryptoLive: false, forexLive: false };

  // 1. Binance Crypto 24hr Ticker + 24x 1h Klines for genuine sparklines
  try {
    const syms = MARKET_UNIVERSE.crypto.map((i) => `"${i.symbol}"`).join(',');
    const res = await fetch(`https://api.binance.com/api/v3/ticker/24hr?symbols=${encodeURIComponent(`[${syms}]`)}`, { signal });
    if (res.ok) {
      const list = await res.json();
      if (Array.isArray(list)) {
        const bySym = new Map(list.map((d) => [d.symbol, d]));
        for (const item of MARKET_UNIVERSE.crypto) {
          const tick = bySym.get(item.symbol);
          if (!tick) continue;
          const last = Number(tick.lastPrice);
          const open = Number(tick.openPrice);
          const chg = Number(tick.priceChangePercent);
          const hi = Number(tick.highPrice);
          const lo = Number(tick.lowPrice);
          if (Number.isFinite(last) && last > 0) {
            item.price = last;
            item.changePct = Number.isFinite(chg) ? chg : item.changePct;
            item.high24h = Number.isFinite(hi) ? hi : item.high24h;
            item.low24h = Number.isFinite(lo) ? lo : item.low24h;
            item.isLive = true;
            item.spark = build24hCurve(open, item.low24h, item.high24h, last, item.spark);
          }
        }
        status.cryptoLive = true;

        // Upgrade crypto sparklines to true hourly closes in parallel
        await Promise.allSettled(
          MARKET_UNIVERSE.crypto.map(async (item) => {
            try {
              const kRes = await fetch(`https://api.binance.com/api/v3/klines?symbol=${item.symbol}&interval=1h&limit=24`, { signal });
              if (!kRes.ok) return;
              const rows = await kRes.json();
              if (Array.isArray(rows) && rows.length >= 6) {
                const closes = rows.map((r) => Number(r[4])).filter((n) => Number.isFinite(n));
                if (closes.length >= 6) {
                  closes[closes.length - 1] = item.price;
                  item.spark = closes;
                }
              }
            } catch {
              // Keep accurate open-low-high-close curve from ticker
            }
          })
        );
      }
    }
  } catch {
    // Graceful fallback: items remain clearly marked Sample when offline
  }

  // 2. Kraken Forex Public Ticker + 1h OHLC closes
  try {
    const pairs = MARKET_UNIVERSE.forex.map((i) => i.krakenPair).join(',');
    const res = await fetch(`https://api.kraken.com/0/public/Ticker?pair=${pairs}`, { signal });
    if (res.ok) {
      const payload = await res.json();
      const result = payload?.result;
      if (result && typeof result === 'object') {
        for (const item of MARKET_UNIVERSE.forex) {
          const tick = result[item.krakenKey] || result[item.krakenPair];
          if (!tick) continue;
          const last = Number(tick.c?.[0]);
          const open = Number(tick.o);
          const hi = Number(tick.h?.[1] ?? tick.h?.[0]);
          const lo = Number(tick.l?.[1] ?? tick.l?.[0]);
          if (Number.isFinite(last) && last > 0) {
            item.price = last;
            if (Number.isFinite(open) && open > 0) {
              item.changePct = ((last - open) / open) * 100;
            }
            if (Number.isFinite(hi)) item.high24h = hi;
            if (Number.isFinite(lo)) item.low24h = lo;
            item.isLive = true;
            item.spark = build24hCurve(open, item.low24h, item.high24h, last, item.spark);
          }
        }
        status.forexLive = true;

        await Promise.allSettled(
          MARKET_UNIVERSE.forex.map(async (item) => {
            try {
              const oRes = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${item.krakenPair}&interval=60`, { signal });
              if (!oRes.ok) return;
              const json = await oRes.json();
              const series = json?.result && Object.values(json.result).find((v) => Array.isArray(v));
              if (series && series.length >= 8) {
                const closes = series.slice(-24).map((r) => Number(r[4])).filter((n) => Number.isFinite(n));
                if (closes.length >= 6) {
                  closes[closes.length - 1] = item.price;
                  item.spark = closes;
                }
              }
            } catch {
              // Keep real OHLC ticker curve
            }
          })
        );
      }
    }
  } catch {
    // Offline fallback stays labeled Demo / Sample
  }

  return status;
}

/* ==========================================================================
   Deterministic Seed Candles + Live Kline Upgrades for Showcase Terminal
   ========================================================================== */

const SHOWCASE_SPECS = {
  BTCUSDT:  { label: 'BTCUSDT',  title: 'Bitcoin / Tether', feed: 'binance', base: 60800, vol: 310, decimals: 2, intervalSec: { '15m': 900, '1h': 3600, '4h': 14400, '1D': 86400 } },
  ETHUSDT:  { label: 'ETHUSDT',  title: 'Ethereum / Tether', feed: 'binance', base: 1690, vol: 14, decimals: 2, intervalSec: { '15m': 900, '1h': 3600, '4h': 14400, '1D': 86400 } },
  EURUSD:   { label: 'EURUSD',   title: 'Euro / US Dollar', feed: 'kraken', krakenPair: 'EURUSD', base: 1.085, vol: 0.0014, decimals: 4, intervalSec: { '15m': 900, '1h': 3600, '4h': 14400, '1D': 86400 } },
  PAXGUSDT: { label: 'PAXGUSDT', title: 'PAX Gold / Tether', feed: 'binance', base: 3605, vol: 9.5, decimals: 2, intervalSec: { '15m': 900, '1h': 3600, '4h': 14400, '1D': 86400 } },
  XAUUSD:   { label: 'XAUUSD',   title: 'Gold Spot (Sample)', feed: 'demo', base: 2635, vol: 6.2, decimals: 2, intervalSec: { '15m': 900, '1h': 3600, '4h': 14400, '1D': 86400 } },
  NDX:      { label: 'NDX',      title: 'NASDAQ 100 (Sample)', feed: 'demo', base: 20720, vol: 68, decimals: 2, intervalSec: { '15m': 900, '1h': 3600, '4h': 14400, '1D': 86400 } },
};

function generateSeedBars(symbol, tf = '1h', count = 110) {
  const spec = SHOWCASE_SPECS[symbol] || SHOWCASE_SPECS.BTCUSDT;
  const step = spec.intervalSec[tf] || 3600;
  let seed = 0;
  for (const ch of `${symbol}:${tf}`) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rand = () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const now = Math.floor(Date.now() / 1000);
  const alignedEnd = now - (now % step);
  const bars = [];
  let price = spec.base;
  for (let i = 0; i < count; i++) {
    const time = alignedEnd - (count - 1 - i) * step;
    const wave = Math.sin(i * 0.14) * spec.vol * 0.55 + Math.cos(i * 0.055) * spec.vol * 0.35;
    const drift = (rand() - 0.46) * spec.vol * 1.15 + wave * 0.12;
    const open = price;
    const close = Math.max(spec.vol * 2, open + drift);
    const wickUp = Math.abs((rand() * 0.7 + 0.1) * spec.vol);
    const wickDown = Math.abs((rand() * 0.7 + 0.1) * spec.vol);
    const high = Math.max(open, close) + wickUp;
    const low = Math.min(open, close) - wickDown;
    const volume = Math.round((800 + rand() * 3400) * (1 + Math.abs(close - open) / Math.max(1e-6, spec.vol)));
    bars.push({ time, open, high, low, close, volume });
    price = close;
  }
  return bars;
}

function calcEMA(bars, period) {
  if (!bars.length) return [];
  const k = 2 / (period + 1);
  let prev = bars[0].close;
  return bars.map((b, i) => {
    if (i === 0) return prev;
    prev = b.close * k + prev * (1 - k);
    return prev;
  });
}

export class InteractiveChartShowcase {
  constructor(root) {
    this.root = root;
    this.canvas = root.querySelector('[data-sc-canvas]');
    this.ctx = this.canvas?.getContext('2d');
    this.symbol = 'BTCUSDT';
    this.tf = '1h';
    this.tool = 'crosshair'; // 'crosshair' | 'trendline' | 'hline'
    this.showEma = true;
    this.isLiveData = false;
    this.feedLabel = 'Sample';
    this.bars = generateSeedBars(this.symbol, this.tf);
    this.drawings = [
      // One subtle default support/trend example on initial render
      { type: 'hline', priceRatio: 0.38, symbol: 'BTCUSDT' },
    ];
    this.pendingPoint = null;
    this.viewCount = 72;
    this.offset = 0; // bars from right edge
    this.hoverIdx = null;
    this.hoverY = null;
    this.isDragging = false;
    this.dragStartX = 0;
    this.dragStartOffset = 0;
    this.rafPending = false;
    this.cache = new Map();

    this.bindControls();
    this.bindCanvasEvents();
    this.resize();
    this.renderMeta();
    this.requestDraw();
    this.loadSymbol(this.symbol, this.tf);

    window.addEventListener('resize', () => this.resize());
    const observer = new MutationObserver(() => this.requestDraw());
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  bindControls() {
    this.root.querySelectorAll('[data-sc-symbol]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sym = btn.getAttribute('data-sc-symbol');
        if (sym && sym !== this.symbol) this.loadSymbol(sym, this.tf);
      });
    });

    this.root.querySelectorAll('[data-sc-tf]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tf = btn.getAttribute('data-sc-tf');
        if (tf && tf !== this.tf) this.loadSymbol(this.symbol, tf);
      });
    });

    this.root.querySelectorAll('[data-sc-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tool = btn.getAttribute('data-sc-tool');
        if (tool === 'clear') {
          this.drawings = [];
          this.pendingPoint = null;
          this.tool = 'crosshair';
        } else if (tool === 'ema') {
          this.showEma = !this.showEma;
        } else if (tool) {
          this.tool = tool;
          this.pendingPoint = null;
        }
        this.syncToolButtons();
        this.requestDraw();
      });
    });

    this.syncToolButtons();
  }

  syncToolButtons() {
    this.root.querySelectorAll('[data-sc-tool]').forEach((btn) => {
      const t = btn.getAttribute('data-sc-tool');
      if (t === 'ema') {
        btn.classList.toggle('is-active', this.showEma);
        btn.setAttribute('aria-pressed', String(this.showEma));
      } else if (t !== 'clear') {
        const active = t === this.tool;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    });
  }

  async loadSymbol(symbol, tf) {
    this.symbol = symbol;
    this.tf = tf;
    this.offset = 0;
    this.pendingPoint = null;

    this.root.querySelectorAll('[data-sc-symbol]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-sc-symbol') === symbol);
    });
    this.root.querySelectorAll('[data-sc-tf]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-sc-tf') === tf);
    });

    const key = `${symbol}:${tf}`;
    if (this.cache.has(key)) {
      const hit = this.cache.get(key);
      this.bars = hit.bars;
      this.isLiveData = hit.isLive;
      this.feedLabel = hit.feedLabel;
      this.renderMeta();
      this.requestDraw();
      return;
    }

    // Immediate non-blocking seeded bars
    this.bars = generateSeedBars(symbol, tf);
    this.isLiveData = false;
    this.feedLabel = 'Sample';
    this.renderMeta();
    this.requestDraw();

    const spec = SHOWCASE_SPECS[symbol];
    if (!spec || spec.feed === 'demo') return;

    try {
      let liveBars = null;
      if (spec.feed === 'binance') {
        const mapTf = { '15m': '15m', '1h': '1h', '4h': '4h', '1D': '1d' };
        const res = await fetch(`https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${mapTf[tf] || '1h'}&limit=110`);
        if (res.ok) {
          const rows = await res.json();
          if (Array.isArray(rows) && rows.length > 10) {
            liveBars = rows.map((r) => ({
              time: Math.floor(r[0] / 1000),
              open: Number(r[1]),
              high: Number(r[2]),
              low: Number(r[3]),
              close: Number(r[4]),
              volume: Number(r[5]),
            }));
          }
        }
      } else if (spec.feed === 'kraken') {
        const mapTf = { '15m': 15, '1h': 60, '4h': 240, '1D': 1440 };
        const res = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${spec.krakenPair}&interval=${mapTf[tf] || 60}`);
        if (res.ok) {
          const json = await res.json();
          const series = json?.result && Object.values(json.result).find((v) => Array.isArray(v));
          if (series && series.length > 10) {
            liveBars = series.slice(-110).map((r) => ({
              time: Number(r[0]),
              open: Number(r[1]),
              high: Number(r[2]),
              low: Number(r[3]),
              close: Number(r[4]),
              volume: Number(r[6]) || 100,
            }));
          }
        }
      }

      if (liveBars && this.symbol === symbol && this.tf === tf) {
        const label = spec.feed === 'binance' ? 'Live · Binance' : 'Live · Kraken';
        this.cache.set(key, { bars: liveBars, isLive: true, feedLabel: label });
        this.bars = liveBars;
        this.isLiveData = true;
        this.feedLabel = label;
        this.renderMeta();
        this.requestDraw();
      }
    } catch {
      // Keep clean Sample bars
    }
  }

  renderMeta(barOverride = null) {
    const spec = SHOWCASE_SPECS[this.symbol] || SHOWCASE_SPECS.BTCUSDT;
    const bar = barOverride || this.bars[this.bars.length - 1];
    const first = this.bars[0];
    if (!bar) return;

    const titleEl = this.root.querySelector('[data-sc-title]');
    const badgeEl = this.root.querySelector('[data-sc-badge]');
    const ohlcEl = this.root.querySelector('[data-sc-ohlc]');
    const openLink = this.root.querySelector('[data-sc-open-chart]');

    if (titleEl) titleEl.textContent = `${spec.label} · ${this.tf}`;
    if (badgeEl) {
      badgeEl.textContent = this.feedLabel;
      badgeEl.className = `nc-badge ${this.isLiveData ? 'nc-badge--live' : 'nc-badge--demo'}`;
    }
    if (ohlcEl) {
      const dec = spec.decimals;
      const uniItem = Object.values(MARKET_UNIVERSE).flat().find((u) => u.symbol === this.symbol);
      const pct = barOverride
        ? ((bar.close - bar.open) / Math.max(1e-9, bar.open)) * 100
        : uniItem && Number.isFinite(uniItem.changePct)
        ? uniItem.changePct
        : first
        ? ((bar.close - first.open) / Math.max(1e-9, first.open)) * 100
        : 0;
      const dirClass = pct >= 0 ? 'is-up' : 'is-down';
      ohlcEl.innerHTML =
        `<span>O <b>${formatPrice(bar.open, dec)}</b></span>` +
        `<span>H <b>${formatPrice(bar.high, dec)}</b></span>` +
        `<span>L <b>${formatPrice(bar.low, dec)}</b></span>` +
        `<span>C <b class="${dirClass}">${formatPrice(bar.close, dec)}</b></span>` +
        `<span class="${dirClass}">${formatSignedPct(pct)}</span>`;
    }
    if (openLink) {
      openLink.setAttribute('href', `/chart?symbol=${encodeURIComponent(spec.label)}&tf=${encodeURIComponent(this.tf)}`);
    }
  }

  resize() {
    if (!this.canvas) return;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(280, Math.floor(rect.width));
    this.height = Math.max(240, Math.floor(rect.height));
    this.canvas.width = Math.floor(this.width * dpr);
    this.canvas.height = Math.floor(this.height * dpr);
    this.dpr = dpr;
    this.requestDraw();
  }

  getLayoutMetrics() {
    const padLeft = 14;
    const padTop = 16;
    const priceAxisW = 68;
    const timeAxisH = 26;
    const plotW = Math.max(120, this.width - padLeft - priceAxisW);
    const plotH = Math.max(120, this.height - padTop - timeAxisH);
    const end = Math.max(12, this.bars.length - this.offset);
    const start = Math.max(0, end - this.viewCount);
    const visible = this.bars.slice(start, end);
    let minP = Infinity;
    let maxP = -Infinity;
    let maxVol = 1;
    for (const b of visible) {
      if (b.low < minP) minP = b.low;
      if (b.high > maxP) maxP = b.high;
      if (b.volume > maxVol) maxVol = b.volume;
    }
    const span = Math.max(1e-6, maxP - minP);
    minP -= span * 0.1;
    maxP += span * 0.14;
    return { padLeft, padTop, priceAxisW, timeAxisH, plotW, plotH, start, end, visible, minP, maxP, maxVol };
  }

  bindCanvasEvents() {
    if (!this.canvas) return;

    this.canvas.addEventListener('pointerdown', (e) => {
      const m = this.getLayoutMetrics();
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      if (this.tool === 'hline' && x < m.padLeft + m.plotW && y < m.padTop + m.plotH) {
        const price = m.maxP - ((y - m.padTop) / m.plotH) * (m.maxP - m.minP);
        this.drawings.push({ type: 'hline', price, symbol: this.symbol });
        this.requestDraw();
        return;
      }

      if (this.tool === 'trendline' && x < m.padLeft + m.plotW && y < m.padTop + m.plotH) {
        const rel = Math.max(0, Math.min(m.visible.length - 1, Math.round(((x - m.padLeft) / m.plotW) * Math.max(1, m.visible.length - 1))));
        const idx = m.start + rel;
        const price = m.maxP - ((y - m.padTop) / m.plotH) * (m.maxP - m.minP);
        if (!this.pendingPoint) {
          this.pendingPoint = { idx, price };
        } else {
          this.drawings.push({
            type: 'trendline',
            p1: this.pendingPoint,
            p2: { idx, price },
            symbol: this.symbol,
          });
          this.pendingPoint = null;
        }
        this.requestDraw();
        return;
      }

      this.isDragging = true;
      this.dragStartX = e.clientX;
      this.dragStartOffset = this.offset;
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const m = this.getLayoutMetrics();
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      if (this.isDragging) {
        const dx = e.clientX - this.dragStartX;
        const barPx = m.plotW / Math.max(1, m.visible.length);
        const shift = Math.round(dx / Math.max(4, barPx));
        const maxOffset = Math.max(0, this.bars.length - 20);
        this.offset = Math.max(0, Math.min(maxOffset, this.dragStartOffset + shift));
        this.requestDraw();
        return;
      }

      const prevIdx = this.hoverIdx;
      if (x >= m.padLeft && x <= m.padLeft + m.plotW && y >= m.padTop && y <= m.padTop + m.plotH) {
        const rel = Math.max(0, Math.min(m.visible.length - 1, Math.round(((x - m.padLeft) / m.plotW) * Math.max(1, m.visible.length - 1))));
        const nextIdx = m.start + rel;
        this.hoverIdx = nextIdx;
        this.hoverY = y;
        if (nextIdx !== prevIdx) this.renderMeta(this.bars[nextIdx]);
      } else {
        this.hoverIdx = null;
        this.hoverY = null;
        if (prevIdx !== null) this.renderMeta();
      }
      this.requestDraw();
    });

    const stopDrag = () => { this.isDragging = false; };
    this.canvas.addEventListener('pointerup', stopDrag);
    this.canvas.addEventListener('pointercancel', stopDrag);
    this.canvas.addEventListener('pointerleave', () => {
      this.isDragging = false;
      this.hoverIdx = null;
      this.hoverY = null;
      this.renderMeta();
      this.requestDraw();
    });

    this.canvas.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) < 4) return;
      e.preventDefault();
      const delta = e.deltaY > 0 ? 6 : -6;
      this.viewCount = Math.max(24, Math.min(110, this.viewCount + delta));
      this.requestDraw();
    }, { passive: false });
  }

  requestDraw() {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.draw();
    });
  }

  draw() {
    if (!this.ctx || !this.width || !this.height) return;
    const ctx = this.ctx;
    const dpr = this.dpr || 1;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const spec = SHOWCASE_SPECS[this.symbol] || SHOWCASE_SPECS.BTCUSDT;
    const m = this.getLayoutMetrics();

    const colors = isLight
      ? {
          bg: '#FFFFFF',
          grid: 'rgba(23, 23, 25, 0.06)',
          axisText: '#68686E',
          axisLine: '#E1DED8',
          bull: '#1E8E83',
          bear: '#D93E3A',
          volBull: 'rgba(30, 142, 131, 0.18)',
          volBear: 'rgba(217, 62, 58, 0.18)',
          emaFast: '#C91D37',
          emaSlow: '#7D7A72',
          crosshair: 'rgba(23, 23, 25, 0.28)',
          draw: '#C91D37',
          pillText: '#FFFFFF',
        }
      : {
          bg: '#101013',
          grid: 'rgba(245, 242, 235, 0.045)',
          axisText: '#8E8E96',
          axisLine: '#27272D',
          bull: '#26A69A',
          bear: '#EF5350',
          volBull: 'rgba(38, 166, 154, 0.18)',
          volBear: 'rgba(239, 83, 80, 0.18)',
          emaFast: '#E12743',
          emaSlow: '#8C8C96',
          crosshair: 'rgba(245, 242, 235, 0.28)',
          draw: '#E12743',
          pillText: '#FAF8F5',
        };

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, this.width, this.height);

    const priceToY = (p) => m.padTop + ((m.maxP - p) / (m.maxP - m.minP)) * m.plotH;
    const idxToX = (globalIdx) => {
      const rel = globalIdx - m.start;
      const step = m.plotW / Math.max(1, m.visible.length);
      return m.padLeft + (rel + 0.5) * step;
    };

    // Subtle Grid
    ctx.lineWidth = 1;
    ctx.strokeStyle = colors.grid;
    const rows = 5;
    ctx.font = '500 10.5px "IBM Plex Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    for (let r = 0; r <= rows; r++) {
      const y = Math.round(m.padTop + (m.plotH / rows) * r) + 0.5;
      ctx.beginPath();
      ctx.moveTo(m.padLeft, y);
      ctx.lineTo(m.padLeft + m.plotW, y);
      ctx.stroke();

      const price = m.maxP - ((m.maxP - m.minP) * r) / rows;
      ctx.fillStyle = colors.axisText;
      ctx.fillText(formatPrice(price, spec.decimals), m.padLeft + m.plotW + 8, y);
    }

    // Vertical Time Grid
    const vSteps = 5;
    for (let c = 1; c < vSteps; c++) {
      const relIdx = Math.floor((m.visible.length * c) / vSteps);
      const bar = m.visible[relIdx];
      if (!bar) continue;
      const x = Math.round(idxToX(m.start + relIdx)) + 0.5;
      ctx.strokeStyle = colors.grid;
      ctx.beginPath();
      ctx.moveTo(x, m.padTop);
      ctx.lineTo(x, m.padTop + m.plotH);
      ctx.stroke();

      const dt = new Date(bar.time * 1000);
      const label = this.tf === '1D'
        ? dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        : dt.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
      ctx.fillStyle = colors.axisText;
      ctx.textAlign = 'center';
      ctx.fillText(label, x, m.padTop + m.plotH + 14);
    }

    // Axis Separators
    ctx.strokeStyle = colors.axisLine;
    ctx.beginPath();
    ctx.moveTo(m.padLeft + m.plotW + 0.5, m.padTop);
    ctx.lineTo(m.padLeft + m.plotW + 0.5, m.padTop + m.plotH);
    ctx.moveTo(m.padLeft, m.padTop + m.plotH + 0.5);
    ctx.lineTo(m.padLeft + m.plotW + m.priceAxisW, m.padTop + m.plotH + 0.5);
    ctx.stroke();

    // Clip Plot Region
    ctx.save();
    ctx.beginPath();
    ctx.rect(m.padLeft, m.padTop, m.plotW, m.plotH);
    ctx.clip();

    const stepX = m.plotW / Math.max(1, m.visible.length);
    const bodyW = Math.max(2.5, Math.min(11, stepX * 0.64));
    const volMaxH = m.plotH * 0.17;

    // Volume + Candles
    for (let i = 0; i < m.visible.length; i++) {
      const b = m.visible[i];
      const x = idxToX(m.start + i);
      const isUp = b.close >= b.open;

      const vh = (b.volume / m.maxVol) * volMaxH;
      ctx.fillStyle = isUp ? colors.volBull : colors.volBear;
      ctx.fillRect(x - bodyW / 2, m.padTop + m.plotH - vh, bodyW, vh);

      const yHigh = priceToY(b.high);
      const yLow = priceToY(b.low);
      const yOpen = priceToY(b.open);
      const yClose = priceToY(b.close);
      const col = isUp ? colors.bull : colors.bear;

      ctx.strokeStyle = col;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, yHigh);
      ctx.lineTo(Math.round(x) + 0.5, yLow);
      ctx.stroke();

      const top = Math.min(yOpen, yClose);
      const h = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillStyle = col;
      ctx.fillRect(x - bodyW / 2, top, bodyW, h);
    }

    // Optional EMA 21 / 50
    if (this.showEma) {
      const emaFast = calcEMA(this.bars, 21);
      const emaSlow = calcEMA(this.bars, 50);
      const drawLine = (series, stroke, width) => {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = width;
        ctx.beginPath();
        for (let i = 0; i < m.visible.length; i++) {
          const x = idxToX(m.start + i);
          const y = priceToY(series[m.start + i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      };
      drawLine(emaSlow, colors.emaSlow, 1.15);
      drawLine(emaFast, colors.emaFast, 1.5);
    }

    // User / Default Annotations
    for (const d of this.drawings) {
      if (d.symbol && d.symbol !== this.symbol) continue;
      ctx.strokeStyle = colors.draw;
      ctx.lineWidth = 1.25;
      if (d.type === 'hline') {
        const price = d.price !== undefined ? d.price : m.minP + (m.maxP - m.minP) * d.priceRatio;
        const y = Math.round(priceToY(price)) + 0.5;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(m.padLeft, y);
        ctx.lineTo(m.padLeft + m.plotW, y);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (d.type === 'trendline') {
        ctx.beginPath();
        ctx.moveTo(idxToX(d.p1.idx), priceToY(d.p1.price));
        ctx.lineTo(idxToX(d.p2.idx), priceToY(d.p2.price));
        ctx.stroke();
      }
    }

    if (this.pendingPoint) {
      ctx.fillStyle = colors.draw;
      ctx.beginPath();
      ctx.arc(idxToX(this.pendingPoint.idx), priceToY(this.pendingPoint.price), 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Last Price Dashed Line
    const lastBar = this.bars[this.bars.length - 1];
    if (lastBar) {
      const lastY = Math.round(priceToY(lastBar.close)) + 0.5;
      const lastCol = lastBar.close >= lastBar.open ? colors.bull : colors.bear;
      ctx.strokeStyle = lastCol;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(m.padLeft, lastY);
      ctx.lineTo(m.padLeft + m.plotW, lastY);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Crosshair
    if (this.hoverIdx !== null && this.hoverY !== null) {
      const hx = Math.round(idxToX(this.hoverIdx)) + 0.5;
      const hy = Math.round(this.hoverY) + 0.5;
      ctx.strokeStyle = colors.crosshair;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(hx, m.padTop);
      ctx.lineTo(hx, m.padTop + m.plotH);
      ctx.moveTo(m.padLeft, hy);
      ctx.lineTo(m.padLeft + m.plotW, hy);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();

    // Right Price Tag for Last Price
    if (lastBar) {
      const lastY = Math.max(m.padTop + 10, Math.min(m.padTop + m.plotH - 10, priceToY(lastBar.close)));
      const lastCol = lastBar.close >= lastBar.open ? colors.bull : colors.bear;
      ctx.fillStyle = lastCol;
      ctx.fillRect(m.padLeft + m.plotW + 2, lastY - 9, m.priceAxisW - 4, 18);
      ctx.fillStyle = colors.pillText;
      ctx.textAlign = 'left';
      ctx.fillText(formatPrice(lastBar.close, spec.decimals), m.padLeft + m.plotW + 8, lastY + 0.5);
    }

    ctx.restore();
  }
}
