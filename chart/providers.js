import { BinanceProvider } from '@luxalgo/vela/providers/binance';
import { CoinbaseProvider } from '@luxalgo/vela/providers/coinbase';
import { HyperliquidProvider } from '@luxalgo/vela/providers/hyperliquid';
import { ExnessCsvStore } from './exness-csv.js';
import { resolveSymbolSession, getMarketCalendarWindows } from './market-sessions.js';
import {
  createBlackBullProvider,
  createHybridExnessProvider,
  createIcMarketsProvider,
  createIndiaYahooProvider,
  createOandaProvider,
  createPepperstoneProvider,
} from './broker-feeds.js';

const MINUTE_MS = 60_000;
const TF_MINUTES = {
  '1': 1, '2': 2, '3': 3, '5': 5, '15': 15, '30': 30, '45': 45,
  '60': 60, '120': 120, '180': 180, '240': 240,
  D: 1440, '1D': 1440, W: 10080, '1W': 10080, M: 43200, '1M': 43200,
};

const KRAKEN_SYMBOLS = [
  { ticker: 'EURUSD', krakenPair: 'ZEURZUSD', wsPair: 'EUR/USD', description: 'Euro / US Dollar · Kraken Forex', type: 'forex' },
  { ticker: 'GBPUSD', krakenPair: 'ZGBPZUSD', wsPair: 'GBP/USD', description: 'British Pound / US Dollar · Kraken Forex', type: 'forex' },
  { ticker: 'USDJPY', krakenPair: 'ZUSDZJPY', wsPair: 'USD/JPY', description: 'US Dollar / Japanese Yen · Kraken Forex', type: 'forex' },
  { ticker: 'AUDUSD', krakenPair: 'AUDUSD', wsPair: 'AUD/USD', description: 'Australian Dollar / US Dollar · Kraken Forex', type: 'forex' },
  { ticker: 'PAXGUSD', krakenPair: 'PAXGUSD', wsPair: 'PAXG/USD', description: 'PAX Gold / US Dollar · Kraken Gold', type: 'commodity' },
  { ticker: 'BTCUSD', krakenPair: 'XXBTZUSD', wsPair: 'BTC/USD', description: 'Bitcoin / US Dollar · Kraken', type: 'crypto' },
  { ticker: 'ETHUSD', krakenPair: 'XETHZUSD', wsPair: 'ETH/USD', description: 'Ethereum / US Dollar · Kraken', type: 'crypto' },
];

const KRAKEN_BY_TICKER = new Map(KRAKEN_SYMBOLS.map((s) => [s.ticker, s]));
const KRAKEN_INTERVALS = { '1': 1, '5': 5, '15': 15, '30': 30, '60': 60, '240': 240, D: 1440, '1D': 1440, W: 10080, '1W': 10080 };

function createKrakenProvider() {
  const earliestBySeries = new Map();
  return {
    info() {
      return {
        name: 'Kraken Public Forex & Gold',
        supportedTimeframes: ['1', '5', '15', '30', '60', '240', 'D', 'W'],
      };
    },
    async listSymbols() {
      return KRAKEN_SYMBOLS.map(({ ticker, description, type }) => ({ ticker, description, type }));
    },
    async getSymbolInfo(ticker) {
      const meta = KRAKEN_BY_TICKER.get(ticker.toUpperCase());
      const sess = resolveSymbolSession(ticker, meta?.type);
      return {
        ticker: ticker.toUpperCase(),
        description: meta?.description || `${ticker} · Kraken`,
        type: sess.type,
        timezone: sess.timezone,
        session: sess.session,
        volume: true,
      };
    },
    async getCalendar(ticker, opts = {}) {
      const meta = KRAKEN_BY_TICKER.get(String(ticker).toUpperCase());
      return getMarketCalendarWindows(ticker, { ...opts, type: meta?.type });
    },
    async getBars(ticker, timeframe, { from, to, limit = 400 } = {}) {
      const clean = ticker.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const meta = KRAKEN_BY_TICKER.get(clean);
      const pairParam = meta ? meta.krakenPair : clean;
      const interval = KRAKEN_INTERVALS[timeframe] || 60;
      const seriesKey = `${clean}:${interval}`;
      const earliestKnown = earliestBySeries.get(seriesKey);
      // Kraken /0/public/OHLC only retains the most recent 720 bars per interval.
      if (from == null && to != null && earliestKnown != null && to <= earliestKnown) {
        return [];
      }
      const endMs = to ?? Date.now();
      const reqBars = from != null ? Math.min(limit, 720) : Math.max(Math.min(limit, 720), interval >= 1440 ? 720 : Math.min(limit, 720));
      const sinceSec = from != null
        ? Math.floor(from / 1000)
        : Math.max(0, Math.floor((endMs - reqBars * interval * MINUTE_MS) / 1000));
      const url = `https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(pairParam)}&interval=${interval}&since=${sinceSec}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Kraken HTTP ${res.status}`);
      const json = await res.json();
      if (json.error?.length) throw new Error(json.error.join(', '));
      const resultKeys = Object.keys(json.result || {}).filter((k) => k !== 'last');
      if (!resultKeys.length) return [];
      const rows = json.result[resultKeys[0]] || [];
      const bars = rows.map((r) => ({
        time: Number(r[0]) * 1000,
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[6]),
      })).filter((b) => Number.isFinite(b.time) && Number.isFinite(b.close));
      if (bars.length) {
        const minT = bars[0].time;
        if (earliestKnown == null || minT < earliestKnown) earliestBySeries.set(seriesKey, minT);
      }
      const filtered = to != null ? bars.filter((b) => b.time <= to) : bars;
      return filtered.slice(-Math.max(limit, 1));
    },
    subscribe(ticker, timeframe, onBar) {
      const clean = ticker.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const meta = KRAKEN_BY_TICKER.get(clean);
      const interval = KRAKEN_INTERVALS[timeframe] || 60;
      if (!meta?.wsPair || typeof WebSocket === 'undefined') return () => {};
      let closed = false;
      let ws = null;
      try {
        ws = new WebSocket('wss://ws.kraken.com/v2');
        ws.addEventListener('open', () => {
          if (closed) return;
          ws.send(JSON.stringify({
            method: 'subscribe',
            params: { channel: 'ohlc', symbol: [meta.wsPair], interval },
          }));
        });
        ws.addEventListener('message', (ev) => {
          if (closed) return;
          try {
            const msg = JSON.parse(ev.data);
            if (msg.channel === 'ohlc' && Array.isArray(msg.data)) {
              for (const row of msg.data) {
                const time = Date.parse(row.interval_begin);
                if (!Number.isFinite(time)) continue;
                onBar({
                  time,
                  open: Number(row.open),
                  high: Number(row.high),
                  low: Number(row.low),
                  close: Number(row.close),
                  volume: Number(row.volume || 0),
                });
              }
            }
          } catch {
            // Ignore heartbeat / malformed frames.
          }
        });
      } catch {
        // Fallback polling handled by Vela DataFeed automatically.
      }
      return () => {
        closed = true;
        try { ws?.close(); } catch {}
      };
    },
  };
}

const SAMPLE_SYMBOLS = {
  XAUUSD: { ticker: 'XAUUSD', description: 'Gold / US Dollar · Simulated', type: 'forex', base: 3668, amp: 14, digits: 2 },
  EURUSD: { ticker: 'EURUSD', description: 'Euro / US Dollar · Simulated', type: 'forex', base: 1.1185, amp: 0.0045, digits: 5 },
  NIFTY50: { ticker: 'NIFTY50', description: 'Nifty 50 Index · Simulated', type: 'index', base: 25607, amp: 120, digits: 2 },
  USOIL: { ticker: 'USOIL', description: 'WTI Crude Oil · Simulated', type: 'commodity', base: 71.40, amp: 1.35, digits: 2 },
};

function createSampleProvider() {
  return {
    info() {
      return { name: 'Sample Offline Markets', supportedTimeframes: ['1', '2', '5', '15', '30', '60', '240', 'D', 'W'] };
    },
    async listSymbols() {
      return Object.values(SAMPLE_SYMBOLS).map(({ ticker, description, type }) => ({ ticker, description, type }));
    },
    async getSymbolInfo(ticker) {
      const cfg = SAMPLE_SYMBOLS[ticker.toUpperCase()] || SAMPLE_SYMBOLS.XAUUSD;
      return { ticker: cfg.ticker, description: cfg.description, type: cfg.type, timezone: 'Etc/UTC', session: '24x7', volume: true };
    },
    async getBars(ticker, timeframe, { from, to = Date.now(), limit = 260 } = {}) {
      const cfg = SAMPLE_SYMBOLS[ticker.toUpperCase()];
      if (!cfg) return [];
      const mins = TF_MINUTES[timeframe] || Number(timeframe) || 60;
      const interval = mins * MINUTE_MS;
      const last = Math.floor(to / interval);
      const first = Math.max(from == null ? -Infinity : Math.ceil(from / interval), last - Math.min(limit, 50_000) + 1);
      const seed = cfg.ticker.charCodeAt(0) * 1.7;
      const priceAt = (i) =>
        cfg.base +
        cfg.amp * (0.55 * Math.sin((i + seed) / 47) + 0.32 * Math.sin((i + seed) / 19) + 0.14 * Math.cos((i + seed) / 7) + 0.06 * Math.sin(i * 2.1));
      const bars = [];
      for (let idx = first; idx <= last; idx++) {
        const open = priceAt(idx - 1);
        const close = priceAt(idx);
        const wick = cfg.amp * (0.04 + Math.abs(Math.sin(idx * 1.3)) * 0.08);
        bars.push({
          time: idx * interval,
          open,
          close,
          high: Math.max(open, close) + wick,
          low: Math.min(open, close) - wick * 0.85,
          volume: Math.round(800 + Math.abs(Math.sin(idx)) * 2200),
        });
      }
      return bars;
    },
  };
}

export const exnessStore = new ExnessCsvStore();
export const exnessProvider = createHybridExnessProvider(exnessStore);
export const oandaProvider = createOandaProvider();
export const pepperstoneProvider = createPepperstoneProvider();
export const icmarketsProvider = createIcMarketsProvider();
export const blackbullProvider = createBlackBullProvider();
export const indiaProvider = createIndiaYahooProvider();

const LIVE_BAR_CACHE_TTL_MS = 6_000;
const LIVE_BAR_STALE_MS = 30_000;
const BAR_CACHE_TTL_MS = 180_000;
const BAR_CACHE_STALE_MS = 600_000;
const MAX_CACHE_ENTRIES = 96;
const MAX_CACHED_BARS = 120_000;
const DESKTOP_DISK_TTL_MS = 24 * 60 * 60 * 1000;
const DESKTOP_DISK_LIVE_TTL_MS = 30_000;
const L1_SYMS_PREFIX = 'nc_l1_syms_v1_';
const L1_SYMS_TTL_MS = 86_400_000;
const barCache = new Map();
const desktopLastWrite = new Map();
const infoCache = new Map();
const symListCache = new Map();
const inflightBars = new Map();
const inflightInfo = new Map();
const inflightSyms = new Map();
let cachedBarCountTotal = 0;
let prefetchTimers = [];
let watchlistPrefetchTimers = [];

// Keep machine localStorage lite: purge any heavy legacy local bar cache entries on boot.
try {
  if (typeof window !== 'undefined' && window.localStorage) {
    for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
      const k = window.localStorage.key(i);
      if (k && (k.startsWith('nc_l1_bars_v1_') || k === 'nc_l1_bars_idx_v1')) {
        window.localStorage.removeItem(k);
      }
    }
  }
} catch {}

function readL1Syms(providerId) {
  try {
    const raw = window.localStorage?.getItem(L1_SYMS_PREFIX + providerId);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.list) && parsed.list.length) return parsed;
  } catch {}
  return null;
}

function writeL1Syms(providerId, list) {
  if (!window.localStorage || !Array.isArray(list) || !list.length) return;
  const persist = () => {
    try {
      window.localStorage.setItem(L1_SYMS_PREFIX + providerId, JSON.stringify({ at: Date.now(), list: list.slice(0, 1500) }));
    } catch {}
  };
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(persist, { timeout: 1200 });
  } else {
    window.setTimeout(persist, 120);
  }
}

function deleteCacheKey(k) {
  const existing = barCache.get(k);
  if (existing) {
    cachedBarCountTotal = Math.max(0, cachedBarCountTotal - (existing.bars?.length || 0));
    barCache.delete(k);
  }
}

function touchCache(key, entry) {
  deleteCacheKey(key);
  const len = entry?.bars?.length || 0;
  cachedBarCountTotal += len;
  barCache.set(key, entry);
  while (barCache.size > MAX_CACHE_ENTRIES || (cachedBarCountTotal > MAX_CACHED_BARS && barCache.size > 1)) {
    const oldest = barCache.keys().next().value;
    if (!oldest) break;
    deleteCacheKey(oldest);
  }
}

if (typeof window !== 'undefined') {
  window.setInterval(() => {
    const now = Date.now();
    for (const [k, v] of barCache) {
      if (!v || now - (v.at || 0) > BAR_CACHE_STALE_MS) {
        deleteCacheKey(k);
      }
    }
    if (desktopLastWrite.size > 64) desktopLastWrite.clear();
  }, 60_000);
}

function tfStepMsForKey(tf) {
  const s = String(tf || '15').trim();
  const sec = /^(\d+)\s*S$/i.exec(s);
  if (sec) return Math.max(1000, Number(sec[1]) * 1000);
  if (/^\d+$/.test(s)) return Math.max(60_000, Number(s) * 60_000);
  const up = s.toUpperCase();
  if (up === 'D' || up === '1D') return 86_400_000;
  if (up === 'W' || up === '1W') return 604_800_000;
  if (up === 'M' || up === '1M') return 2_592_000_000;
  return 60_000;
}

function makeBarsKey(providerId, ticker, timeframe, opts = {}) {
  if (opts.from == null && opts.to == null) {
    return `b3:${providerId}:${String(ticker).toUpperCase()}:${timeframe}:latest`;
  }
  const step = Math.max(1000, tfStepMsForKey(timeframe));
  const from = opts.from != null ? Math.floor(opts.from / step) : '';
  const to = opts.to != null ? Math.floor(opts.to / step) : '';
  return `b3:${providerId}:${String(ticker).toUpperCase()}:${timeframe}:${opts.limit || 350}:${from}:${to}:${opts.anchor || ''}`;
}

function waitForBootBeforeCatalog() {
  if (typeof window === 'undefined' || window.__ncBootPainted !== false || window.__ncSymbolSearchOpen) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener('noobchart:boot-painted', finish);
      window.removeEventListener('noobchart:open-symbol-search', finish);
      resolve();
    };
    const timer = window.setTimeout(finish, 2400);
    window.addEventListener('noobchart:boot-painted', finish, { once: true });
    window.addEventListener('noobchart:open-symbol-search', finish, { once: true });
  });
}

function wrapWithFastCache(providerId, factory) {
  let inner = null;
  const getInner = () => {
    if (!inner) inner = factory();
    return inner;
  };
  return () => {
    const base = getInner();
    return {
      info() {
        return base.info();
      },
      async listSymbols() {
        const mem = symListCache.get(providerId);
        if (mem && Date.now() - mem.at < L1_SYMS_TTL_MS) return mem.list;
        const l1 = readL1Syms(providerId);
        const refreshSyms = () => {
          if (inflightSyms.has(providerId)) return inflightSyms.get(providerId);
          const p = Promise.resolve(base.listSymbols ? base.listSymbols() : [])
            .then((list) => {
              const out = Array.isArray(list) ? list : [];
              if (out.length) {
                symListCache.set(providerId, { at: Date.now(), list: out });
                writeL1Syms(providerId, out);
              }
              inflightSyms.delete(providerId);
              return out;
            })
            .catch(() => {
              inflightSyms.delete(providerId);
              return mem?.list || l1?.list || [];
            });
          inflightSyms.set(providerId, p);
          return p;
        };
        if (l1?.list?.length) {
          symListCache.set(providerId, l1);
          if (Date.now() - l1.at > L1_SYMS_TTL_MS) {
            void waitForBootBeforeCatalog().then(() => refreshSyms());
          }
          return l1.list;
        }
        await waitForBootBeforeCatalog();
        return refreshSyms();
      },
      async getSymbolInfo(ticker) {
        const key = `${providerId}:${String(ticker).toUpperCase()}`;
        if (infoCache.has(key)) return infoCache.get(key);
        if (inflightInfo.has(key)) return inflightInfo.get(key);
        const p = Promise.resolve(base.getSymbolInfo?.(ticker))
          .then((res) => {
            if (res) infoCache.set(key, res);
            inflightInfo.delete(key);
            return res;
          })
          .catch((err) => {
            inflightInfo.delete(key);
            throw err;
          });
        inflightInfo.set(key, p);
        return p;
      },
      async getBars(ticker, timeframe, opts = {}) {
        const key = makeBarsKey(providerId, ticker, timeframe, opts);
        const isLiveTail = opts.from == null && opts.to == null;
        const reqLimit = Number(opts.limit) || 350;
        let hit = barCache.get(key);
        const age = hit ? Date.now() - hit.at : Infinity;
        const hasEnough = Boolean(hit && (opts.from != null || hit.bars.length >= reqLimit));
        const maxFreshAge = isLiveTail ? LIVE_BAR_CACHE_TTL_MS : BAR_CACHE_TTL_MS;
        if (hasEnough && age < maxFreshAge) {
          if (opts.from == null && opts.to == null) return hit.bars.slice(-reqLimit);
          if (opts.anchor === 'from') return hit.bars.slice(0, reqLimit);
          return hit.bars;
        }
        const fetchFresh = () => {
          const inflightKey = `${key}:${reqLimit}`;
          if (inflightBars.has(inflightKey)) return inflightBars.get(inflightKey);
          const p = Promise.resolve(base.getBars(ticker, timeframe, opts))
            .then((bars) => {
              if (Array.isArray(bars) && bars.length > 0) {
                touchCache(key, { bars, at: Date.now() });
                try {
                  const desk = globalThis.__ncDesktopCache;
                  if (desk?.putBars) {
                    const lastT = bars[bars.length - 1]?.time || 0;
                    const sig = `${bars.length}:${lastT}`;
                    if (desktopLastWrite.get(key) !== sig) {
                      desktopLastWrite.set(key, sig);
                      desk.putBars(key, bars);
                    }
                  }
                } catch {}
              }
              inflightBars.delete(inflightKey);
              return bars;
            })
            .catch((err) => {
              inflightBars.delete(inflightKey);
              throw err;
            });
          inflightBars.set(inflightKey, p);
          return p;
        };
        if (isLiveTail && hit && hasEnough && age < LIVE_BAR_STALE_MS) {
          void fetchFresh().catch(() => {});
          return hit.bars.slice(-reqLimit);
        }
        if (!isLiveTail && hit && hasEnough && age < BAR_CACHE_STALE_MS && opts.from == null) {
          void fetchFresh().catch(() => {});
          return hit.bars.slice(-reqLimit);
        }
        const deskCache = globalThis.__ncDesktopCache;
        if (!hit && opts.from == null && typeof deskCache?.getBars === 'function') {
          try {
            const diskHit = await Promise.race([
              Promise.resolve(deskCache.getBars(key, reqLimit)),
              new Promise((r) => setTimeout(() => r(null), 180)),
            ]);
            const diskMaxAge = isLiveTail ? DESKTOP_DISK_LIVE_TTL_MS : DESKTOP_DISK_TTL_MS;
            if (diskHit?.bars?.length >= reqLimit && Date.now() - (diskHit.at || 0) < diskMaxAge) {
              touchCache(key, { bars: diskHit.bars, at: diskHit.at });
              void fetchFresh().catch(() => {});
              return isLiveTail ? diskHit.bars.slice(-reqLimit) : diskHit.bars;
            }
          } catch {}
        }
        return fetchFresh();
      },
      subscribe(ticker, timeframe, onBar) {
        return base.subscribe ? base.subscribe(ticker, timeframe, onBar) : () => {};
      },
      ...(typeof base.getBarsProgressive === 'function'
        ? {
            async getBarsProgressive(ticker, timeframe, range, onBatch, opts) {
              const target = Math.max(1, Number(range?.limit) || 350);
              const isLiveTail = range?.from == null && range?.to == null;
              const key = makeBarsKey(providerId, ticker, timeframe, range || {});
              const hit = isLiveTail ? barCache.get(key) : null;
              const age = hit ? Date.now() - hit.at : Infinity;
              // TradingView REA atomic load: only paint cached live-tail bars immediately
              // when truly fresh (<= 6s). Older RAM/disk snapshots never flash ahead of fresh broker data.
              const cachedBars = hit && age < LIVE_BAR_CACHE_TTL_MS ? hit.bars : null;
              let paintedInitial = false;
              if (cachedBars?.length) {
                paintedInitial = true;
                onBatch?.([...cachedBars.slice(-target)]);
                if (cachedBars.length >= target) {
                  return cachedBars.slice(-target);
                }
              } else if (isLiveTail && range?.from == null && typeof globalThis.__ncDesktopCache?.getBars === 'function') {
                try {
                  const diskHit = await Promise.race([
                    Promise.resolve(globalThis.__ncDesktopCache.getBars(key, target)),
                    new Promise((r) => setTimeout(() => r(null), 180)),
                  ]);
                  if (diskHit?.bars?.length && Date.now() - (diskHit.at || 0) < LIVE_BAR_CACHE_TTL_MS) {
                    paintedInitial = true;
                    touchCache(key, { bars: diskHit.bars, at: diskHit.at });
                    onBatch?.([...diskHit.bars.slice(-target)]);
                  }
                } catch {}
              }
              let latest = cachedBars || [];
              const res = await base.getBarsProgressive(
                ticker,
                timeframe,
                range,
                (batch) => {
                  if (Array.isArray(batch) && batch.length) {
                    latest = batch;
                    touchCache(key, { bars: batch, at: Date.now() });
                  }
                  if (!paintedInitial || (Array.isArray(batch) && batch.length >= (latest?.length || 0))) {
                    onBatch?.(batch);
                  }
                },
                opts
              );
              if (Array.isArray(res) && res.length) {
                touchCache(key, { bars: res, at: Date.now() });
                try {
                  const desk = globalThis.__ncDesktopCache;
                  if (desk?.putBars) {
                    const lastT = res[res.length - 1]?.time || 0;
                    const sig = `${res.length}:${lastT}`;
                    if (desktopLastWrite.get(key) !== sig) {
                      desktopLastWrite.set(key, sig);
                      desk.putBars(key, res);
                    }
                  }
                } catch {}
                return res;
              }
              return paintedInitial && latest.length ? latest : res;
            },
          }
        : {}),
      ...(typeof base.getCalendar === 'function'
        ? {
            getCalendar(ticker, opts) {
              return base.getCalendar(ticker, opts);
            },
          }
        : {}),
    };
  };
}

function wrapHyperliquidWithSessions() {
  const base = new HyperliquidProvider();
  const origInfo = typeof base.getSymbolInfo === 'function' ? base.getSymbolInfo.bind(base) : null;
  base.getSymbolInfo = async (ticker) => {
    const info = origInfo ? await origInfo(ticker).catch(() => null) : null;
    const raw = String(ticker || '').toUpperCase();
    if (raw.startsWith('XYZ:')) {
      const sym = raw.slice(4);
      const sess = resolveSymbolSession(sym);
      return { ...(info || { ticker }), ticker: raw, type: sess.type, timezone: sess.timezone, session: sess.session };
    }
    return info || { ticker, type: 'crypto', timezone: 'Etc/UTC', session: '24x7' };
  };
  base.getCalendar = async (ticker, opts = {}) => {
    const raw = String(ticker || '').toUpperCase();
    if (raw.startsWith('XYZ:')) {
      return getMarketCalendarWindows(raw.slice(4), opts);
    }
    const from = Number.isFinite(opts.from) ? opts.from : Date.now() - 4 * 86_400_000;
    const to = Number.isFinite(opts.to) ? opts.to : Date.now() + 10 * 86_400_000;
    return [[from, to]];
  };
  return base;
}

const providerSingletons = {
  binance: wrapWithFastCache('binance', () => new BinanceProvider()),
  hyperliquid: wrapWithFastCache('hyperliquid', wrapHyperliquidWithSessions),
  coinbase: wrapWithFastCache('coinbase', () => new CoinbaseProvider()),
  kraken: wrapWithFastCache('kraken', () => createKrakenProvider()),
  pepperstone: wrapWithFastCache('pepperstone', () => pepperstoneProvider),
  icmarkets: wrapWithFastCache('icmarkets', () => icmarketsProvider),
  blackbull: wrapWithFastCache('blackbull', () => blackbullProvider),
  india: wrapWithFastCache('india', () => indiaProvider),
};

export function prefetchSymbolTimeframes(symbol, activeTf = '15') {
  for (const t of prefetchTimers) window.clearTimeout(t);
  prefetchTimers = [];
  if (typeof document !== 'undefined' && document.hidden) return;
  if (typeof window !== 'undefined' && window.__ncActiveWorkspace?.replay?.state?.active) return;
  if (typeof navigator !== 'undefined' && navigator.connection?.saveData) return;
  if (!symbol || !symbol.includes(':')) return;
  const idx = symbol.indexOf(':');
  const provId = symbol.slice(0, idx).toLowerCase();
  const ticker = symbol.slice(idx + 1);
  const make = providerSingletons[provId];
  if (!make || provId === 'sample' || provId === 'coinbase') return;
  const prov = make();
  const ordered = ['15', '5', '60', '1'];
  const isDesktop = typeof globalThis.__NC_DESKTOP__ === 'object' && globalThis.__NC_DESKTOP__ !== null;
  const maxTfs = isDesktop ? 3 : 2;
  const targets = ordered.filter((tf) => tf !== String(activeTf)).slice(0, maxTfs);
  targets.forEach((tf, i) => {
    const k = makeBarsKey(provId, ticker, tf, {});
    const mem = barCache.get(k);
    if (mem && Date.now() - mem.at < 35_000) return;
    const t = window.setTimeout(() => {
      if (document.hidden || window.__ncActiveWorkspace?.replay?.state?.active) return;
      const run = () => { void prov.getBars(ticker, tf, { limit: 350 }).catch(() => {}); };
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 2500 });
      else run();
    }, 1400 + i * 950);
    prefetchTimers.push(t);
  });
}

export function prefetchInitialMarket(symbol, timeframe = '15') {
  if (!symbol || !symbol.includes(':')) return;
  const idx = symbol.indexOf(':');
  const provId = symbol.slice(0, idx).toLowerCase();
  const ticker = symbol.slice(idx + 1);
  const make = providerSingletons[provId];
  if (!make || provId === 'sample' || provId === 'coinbase') return;
  const prov = make();
  void prov.getSymbolInfo?.(ticker)?.catch?.(() => {});
  void prov.getBars?.(ticker, timeframe || '15', { limit: 350 })?.catch?.(() => {});
}

export function prefetchWatchlistPairs(symbols = [], activeSymbol = '', activeTf = '15') {
  for (const t of watchlistPrefetchTimers) window.clearTimeout(t);
  watchlistPrefetchTimers = [];
  if (typeof document !== 'undefined' && document.hidden) return;
  if (typeof window !== 'undefined' && window.__ncActiveWorkspace?.replay?.state?.active) return;
  const isDesktop = typeof globalThis.__NC_DESKTOP__ === 'object' && globalThis.__NC_DESKTOP__ !== null;
  if (typeof navigator !== 'undefined' && (navigator.connection?.saveData || (!isDesktop && navigator.deviceMemory && navigator.deviceMemory <= 2))) return;
  const activeUp = String(activeSymbol || '').toUpperCase();
  const safeTf = ['1', '5', '15', '30', '60'].includes(String(activeTf)) ? String(activeTf) : '15';
  const targets = [...new Set(symbols)]
    .filter((s) => typeof s === 'string' && s.includes(':') && s.toUpperCase() !== activeUp)
    .slice(0, isDesktop ? 2 : 1);
  targets.forEach((sym, i) => {
    const t = window.setTimeout(() => {
      if (document.hidden || window.__ncActiveWorkspace?.replay?.state?.active) return;
      const run = () => {
        const idx = sym.indexOf(':');
        const provId = sym.slice(0, idx).toLowerCase();
        const ticker = sym.slice(idx + 1);
        const make = providerSingletons[provId];
        if (!make || provId === 'sample' || provId === 'coinbase') return;
        const prov = make();
        void prov.getSymbolInfo?.(ticker)?.catch?.(() => {});
        void prov.getBars(ticker, safeTf, { limit: 320 }).catch(() => {});
      };
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 2500 });
      else run();
    }, 6500 + i * 1600);
    watchlistPrefetchTimers.push(t);
  });
}

export async function getSharedProviderSymbols(providerId) {
  const id = String(providerId || '').toLowerCase();
  const make = providerSingletons[id];
  if (!make) return [];
  try {
    const list = await make().listSymbols?.();
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function buildWorkspaceProviders() {
  return { ...providerSingletons };
}

/**
 * Generate synthetic intrabar ticks for any bar when real tick data is absent,
 * giving smooth TradingView/TakeProfit-style candle formation during Tick Replay.
 */
export function syntheticBarTicks(bar, steps = 12) {
  const out = [];
  const bull = bar.close >= bar.open;
  const p1 = bull ? bar.low : bar.high;
  const p2 = bull ? bar.high : bar.low;
  const checkpoints = [bar.open, (bar.open + p1) / 2, p1, (p1 + p2) / 2, p2, (p2 + bar.close) / 2, bar.close];
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    const scaled = t * (checkpoints.length - 1);
    const idx = Math.min(checkpoints.length - 2, Math.floor(scaled));
    const frac = scaled - idx;
    const price = checkpoints[idx] + (checkpoints[idx + 1] - checkpoints[idx]) * frac;
    out.push({ price, volume: (bar.volume || 120) / steps });
  }
  return out;
}
