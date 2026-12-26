import { timeframeToMs, computeTvBarBucket } from './custom-tf-providers.js';
import { createExnessProvider } from './exness-csv.js';
import { resolveSymbolSession, getMarketCalendarWindows, computeSessionBarBucket } from './market-sessions.js';
import {
  normalizeBrokerBars,
  repairCtraderMonthlyGaps,
  shouldBlockIntradaySseGap,
  canSnapCtraderOpen,
} from './ctrader-canonical.js';

function createSseTickHub(streamUrl, brokerFilter = '') {
  let es = null;
  const listeners = new Map(); // upperSymbol -> Set<fn(tick)>
  const normBroker = String(brokerFilter || '').trim().toLowerCase();

  function ensureConnected() {
    if (es || typeof EventSource === 'undefined') return;
    es = new EventSource(streamUrl);
    es.addEventListener('tick', (ev) => {
      try {
        const tick = JSON.parse(ev.data);
        if (normBroker && tick.broker && String(tick.broker).trim().toLowerCase() !== normBroker) return;
        const key = String(tick.symbol || '').toUpperCase();
        const alt = key.endsWith('M') ? key.slice(0, -1) : `${key}M`;
        for (const k of [key, alt]) {
          const set = listeners.get(k);
          if (!set?.size) continue;
          for (const cb of set) {
            try { cb(tick); } catch {}
          }
        }
      } catch {}
    });
    es.addEventListener('error', () => {
      // Browser EventSource reconnects automatically.
    });
  }

  function closeIfIdle() {
    for (const set of listeners.values()) {
      if (set.size > 0) return;
    }
    if (es) {
      es.close();
      es = null;
    }
  }

  return {
    subscribe(symbol, cb) {
      const key = String(symbol || '').toUpperCase();
      let set = listeners.get(key);
      if (!set) {
        set = new Set();
        listeners.set(key, set);
      }
      set.add(cb);
      ensureConnected();
      return () => {
        set.delete(cb);
        if (!set.size) listeners.delete(key);
        closeIfIdle();
      };
    },
  };
}

export function createBarSubscription(hub, getBaseLastBar, ticker, timeframe, onBar, hintedType = '', updateBaseLastBar = null, bucketHintType = '') {
  const intervalMs = timeframeToMs(timeframe);
  let cur = null;
  const bucketType = bucketHintType || hintedType;
  return hub.subscribe(ticker, (tick) => {
    const t = Number(tick.time);
    const price = Number(tick.price);
    if (!Number.isFinite(t) || !Number.isFinite(price)) return;
    const bucket = computeSessionBarBucket(t, intervalMs, ticker, bucketType) ?? computeTvBarBucket(t, intervalMs, false, ticker, bucketType);
    const baseLast = getBaseLastBar?.();
    if (!cur || cur.time < bucket) {
      if (baseLast && Number.isFinite(baseLast.time) && baseLast.time === bucket) {
        cur = { ...baseLast };
      } else {
        const prevBar = (cur && cur.time < bucket)
          ? cur
          : (baseLast && Number.isFinite(baseLast.time) && baseLast.time < bucket ? baseLast : null);
        // Never emit a floating SSE candle across skipped open-market intraday bars
        // (e.g. stale disk-cached 1m bar under a fresh live tick).
        if (shouldBlockIntradaySseGap(prevBar, bucket, intervalMs, ticker, hintedType)) return;
        const open = canSnapCtraderOpen(prevBar, bucket, intervalMs, ticker, bucketType) ? prevBar.close : price;
        cur = { time: bucket, open, high: Math.max(open, price), low: Math.min(open, price), close: price, volume: 1 };
      }
    }
    if (cur.time === bucket) {
      if (price > cur.high) cur.high = price;
      if (price < cur.low) cur.low = price;
      cur.close = price;
      cur.volume = (cur.volume || 0) + 1;
      const snapshot = { ...cur };
      try { updateBaseLastBar?.(snapshot); } catch {}
      onBar(snapshot);
    }
  });
}

async function fetchBrokerBarsWithRetry(url, opts = {}, timeoutMs = 20_000) {
  const isLiveTail = opts.from == null && opts.to == null;
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status}`);
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw lastErr;
        if (attempt < 2) await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
        continue;
      }
      const json = await res.json();
      const bars = Array.isArray(json.bars) ? json.bars : [];
      if (!bars.length && isLiveTail && attempt < 2) {
        await new Promise((r) => setTimeout(r, 550 * (attempt + 1)));
        continue;
      }
      return normalizeBrokerBars(bars);
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
    }
  }
  if (lastErr) throw lastErr;
  return [];
}

const MT5_CORE_FALLBACK = [
  { ticker: 'XAUUSD', description: 'Gold / US Dollar · Exness MT5 Live', type: 'commodity', digits: 2 },
  { ticker: 'EURUSD', description: 'Euro / US Dollar · Exness MT5 Live', type: 'forex', digits: 5 },
  { ticker: 'GBPUSD', description: 'British Pound / US Dollar · Exness MT5 Live', type: 'forex', digits: 5 },
  { ticker: 'USDJPY', description: 'US Dollar / Japanese Yen · Exness MT5 Live', type: 'forex', digits: 3 },
  { ticker: 'GBPJPY', description: 'British Pound / Japanese Yen · Exness MT5 Live', type: 'forex', digits: 3 },
  { ticker: 'BTCUSD', description: 'Bitcoin / US Dollar · Exness MT5 Live', type: 'crypto', digits: 2 },
  { ticker: 'ETHUSD', description: 'Ethereum / US Dollar · Exness MT5 Live', type: 'crypto', digits: 2 },
  { ticker: 'USTEC', description: 'US Tech 100 · Exness MT5 Live', type: 'index', digits: 2 },
  { ticker: 'US500', description: 'US 500 · Exness MT5 Live', type: 'index', digits: 2 },
  { ticker: 'USOIL', description: 'WTI Crude Oil · Exness MT5 Live', type: 'commodity', digits: 2 },
  { ticker: 'AAPL', description: 'Apple Inc · Exness MT5 Live', type: 'stock', digits: 2 },
  { ticker: 'NVDA', description: 'NVIDIA Corp · Exness MT5 Live', type: 'stock', digits: 2 },
];

function inferDigits(sym, fallbackDigits) {
  if (Number.isFinite(Number(fallbackDigits))) return Math.max(0, Math.min(8, Number(fallbackDigits)));
  const k = String(sym || '').toUpperCase();
  if (/JPY/i.test(k)) return 3;
  if (/XAU|XAG|OIL|BTC|ETH|US30|US500|USTEC|UK100|DE30|AAPL|NVDA|TSLA|MSFT|AMZN|GOOG|META/i.test(k)) return 2;
  return 5;
}

import { apiUrl } from './feed-origin.js';

export function createHybridExnessProvider(csvStore) {
  const csvProvider = createExnessProvider(csvStore);
  const hub = createSseTickHub(apiUrl('/api/mt5/stream'));
  const lastBarBySeries = new Map();
  const mt5SymbolMeta = new Map(MT5_CORE_FALLBACK.map((s) => [s.ticker, s]));
  let cachedMt5Symbols = { at: 0, list: null, inflight: null };

  async function fetchMt5SymbolList() {
    if (cachedMt5Symbols.list && Date.now() - cachedMt5Symbols.at < 15_000) {
      return cachedMt5Symbols.list;
    }
    if (cachedMt5Symbols.inflight) return cachedMt5Symbols.inflight;
    cachedMt5Symbols.inflight = fetch(apiUrl('/api/mt5/symbols'), { signal: AbortSignal.timeout(15_000) })
      .then(async (res) => {
        if (!res.ok) return cachedMt5Symbols.list || MT5_CORE_FALLBACK;
        const json = await res.json();
        const list = (json.symbols || []).map((s) => {
          const item = {
            ticker: s.ticker,
            description: s.description,
            type: s.type || 'forex',
            digits: inferDigits(s.ticker, s.digits),
          };
          mt5SymbolMeta.set(String(s.ticker).toUpperCase(), item);
          return item;
        });
        cachedMt5Symbols = { at: Date.now(), list, inflight: null };
        return list;
      })
      .catch(() => {
        cachedMt5Symbols.inflight = null;
        return cachedMt5Symbols.list || MT5_CORE_FALLBACK;
      });
    return cachedMt5Symbols.inflight;
  }

  return {
    info() {
      return {
        name: 'Exness MT5 (24/7 Live) & Local CSV',
        supportedTimeframes: ['1S', '5S', '15S', '30S', '1', '2', '3', '5', '15', '30', '60', '240', 'D', 'W'],
      };
    },
    async listSymbols() {
      const out = [];
      const seen = new Set();
      for (const s of await fetchMt5SymbolList()) {
        const k = String(s.ticker).toUpperCase();
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(s);
      }
      for (const s of MT5_CORE_FALLBACK) {
        if (!seen.has(s.ticker)) {
          seen.add(s.ticker);
          out.push(s);
        }
      }
      const csvList = await csvProvider.listSymbols();
      for (const s of csvList) {
        const k = String(s.ticker).toUpperCase();
        if (!seen.has(k)) {
          seen.add(k);
          out.push(s);
        }
      }
      return out;
    },
    async getSymbolInfo(ticker) {
      await csvStore.readyPromise;
      const csvDs = csvStore.getDataset(ticker);
      if (csvDs) return csvProvider.getSymbolInfo(ticker);
      const key = String(ticker).toUpperCase();
      if (!mt5SymbolMeta.has(key)) void fetchMt5SymbolList();
      const meta = mt5SymbolMeta.get(key);
      const digits = inferDigits(key, meta?.digits);
      const mintick = Number((10 ** -digits).toFixed(digits));
      const sess = resolveSymbolSession(key, meta?.type);
      return {
        ticker: key,
        description: meta?.description || `${ticker} · Exness MT5 Live`,
        type: sess.type,
        timezone: sess.timezone,
        session: sess.session,
        volume: true,
        mintick,
        decimals: digits,
      };
    },
    async getCalendar(ticker, opts = {}) {
      const meta = mt5SymbolMeta.get(String(ticker).toUpperCase());
      return getMarketCalendarWindows(ticker, { ...opts, type: meta?.type });
    },
    async getBars(ticker, timeframe, opts = {}) {
      await csvStore.readyPromise;
      if (csvStore.getDataset(ticker)) {
        const bars = await csvProvider.getBars(ticker, timeframe, opts);
        if (bars.length) return bars;
      }
      const qs = new URLSearchParams({
        symbol: ticker,
        tf: String(timeframe || '15'),
        limit: String(opts.limit || 1000),
      });
      if (opts.from != null) qs.set('from', String(opts.from));
      if (opts.to != null) qs.set('to', String(opts.to));
      const url = apiUrl(`/api/mt5/bars?${qs.toString()}`);
      const bars = await fetchBrokerBarsWithRetry(url, opts, Number(opts.limit) > 10_000 ? 45_000 : 25_000);
      if (bars.length && (opts.to == null || bars[bars.length - 1].time >= Date.now() - 12 * 3_600_000)) {
        const k = `${String(ticker).toUpperCase()}:${timeframe}`;
        const prev = lastBarBySeries.get(k);
        const newest = bars[bars.length - 1];
        if (!prev || opts.to == null || newest.time >= prev.time) lastBarBySeries.set(k, newest);
      }
      return normalizeBrokerBars(bars);
    },
    subscribe(ticker, timeframe, onBar) {
      const seriesKey = `${String(ticker).toUpperCase()}:${timeframe}`;
      const meta = mt5SymbolMeta.get(String(ticker).toUpperCase());
      return createBarSubscription(
        hub,
        () => lastBarBySeries.get(seriesKey) || null,
        ticker,
        timeframe,
        onBar,
        meta?.type || ''
      );
    },
    getTicksForBar(ticker, bar, end) {
      return csvProvider.getTicksForBar?.(ticker, bar, end) ?? null;
    },
  };
}

export function createOandaProvider() {
  const hub = createSseTickHub(apiUrl('/api/oanda/stream'));
  const lastBarBySeries = new Map();

  return {
    info() {
      return {
        name: 'OANDA v20 Live & Historical',
        supportedTimeframes: ['5S', '15S', '30S', '1', '2', '5', '15', '30', '60', '240', 'D', 'W'],
      };
    },
    async listSymbols() {
      try {
        const res = await fetch(apiUrl('/api/oanda/symbols'), { signal: AbortSignal.timeout(12_000) });
        if (!res.ok) return [];
        const json = await res.json();
        return json.symbols || [];
      } catch {
        return [];
      }
    },
    async getSymbolInfo(ticker) {
      const k = String(ticker).toUpperCase();
      const digits = /JPY/i.test(k) ? 3 : /XAU|XAG|NAS|US30|SPX|WTI|BCO/i.test(k) ? 2 : 5;
      const hinted = /XAU|XAG|BCO|WTICO/i.test(ticker) ? 'commodity' : /NAS|US30|SPX/i.test(ticker) ? 'index' : 'forex';
      const sess = resolveSymbolSession(k, hinted);
      return {
        ticker: k,
        description: `${ticker} · OANDA v20`,
        type: sess.type,
        timezone: sess.timezone,
        session: sess.session,
        volume: true,
        mintick: Number((10 ** -digits).toFixed(digits)),
        decimals: digits,
      };
    },
    async getCalendar(ticker, opts = {}) {
      return getMarketCalendarWindows(ticker, opts);
    },
    async getBars(ticker, timeframe, opts = {}) {
      const qs = new URLSearchParams({
        symbol: ticker,
        tf: String(timeframe || '15'),
        limit: String(opts.limit || 1000),
      });
      if (opts.from != null) qs.set('from', String(opts.from));
      if (opts.to != null) qs.set('to', String(opts.to));
      const bars = await fetchBrokerBarsWithRetry(apiUrl(`/api/oanda/bars?${qs.toString()}`), opts, 15_000);
      if (bars.length && (opts.to == null || bars[bars.length - 1].time >= Date.now() - 12 * 3_600_000)) {
        const k = `${String(ticker).toUpperCase()}:${timeframe}`;
        const prev = lastBarBySeries.get(k);
        const newest = bars[bars.length - 1];
        if (!prev || newest.time >= prev.time) lastBarBySeries.set(k, newest);
      }
      return normalizeBrokerBars(bars);
    },
    subscribe(ticker, timeframe, onBar) {
      const seriesKey = `${String(ticker).toUpperCase()}:${timeframe}`;
      return createBarSubscription(
        hub,
        () => lastBarBySeries.get(seriesKey) || null,
        ticker,
        timeframe,
        onBar,
        ''
      );
    },
  };
}

const PEPPERSTONE_CORE_FALLBACK = [
  { ticker: 'XAUUSD', description: 'Gold vs US Dollar · Pepperstone', type: 'commodity', digits: 2 },
  { ticker: 'EURUSD', description: 'Euro vs US Dollar · Pepperstone', type: 'forex', digits: 5 },
  { ticker: 'GBPUSD', description: 'British Pound vs US Dollar · Pepperstone', type: 'forex', digits: 5 },
  { ticker: 'USDJPY', description: 'US Dollar vs Japanese Yen · Pepperstone', type: 'forex', digits: 3 },
  { ticker: 'GBPJPY', description: 'British Pound vs Japanese Yen · Pepperstone', type: 'forex', digits: 3 },
  { ticker: 'AUDUSD', description: 'Australian Dollar vs US Dollar · Pepperstone', type: 'forex', digits: 5 },
  { ticker: 'NAS100', description: 'US Tech 100 Index · Pepperstone', type: 'index', digits: 2 },
  { ticker: 'US500', description: 'US 500 Index · Pepperstone', type: 'index', digits: 2 },
  { ticker: 'US30', description: 'US Wall Street 30 · Pepperstone', type: 'index', digits: 2 },
  { ticker: 'BTCUSD', description: 'Bitcoin vs US Dollar · Pepperstone', type: 'crypto', digits: 2 },
  { ticker: 'ETHUSD', description: 'Ethereum vs US Dollar · Pepperstone', type: 'crypto', digits: 2 },
  { ticker: 'XAGUSD', description: 'Silver vs US Dollar · Pepperstone', type: 'commodity', digits: 3 },
  { ticker: 'XTIUSD', description: 'WTI Crude Oil · Pepperstone', type: 'commodity', digits: 2 },
];

const sharedCtraderSymbolCaches = new Map();

export function createCtraderProvider(brokerKey = 'pepperstone', displayName = 'Pepperstone') {
  const hub = createSseTickHub(apiUrl(`/api/ctrader/stream?broker=${encodeURIComponent(brokerKey)}`), brokerKey);
  const lastBarBySeries = new Map();
  const symbolMeta = new Map(PEPPERSTONE_CORE_FALLBACK.map((s) => [s.ticker, { ...s, description: `${s.ticker} · ${displayName}` }]));
  if (!sharedCtraderSymbolCaches.has(brokerKey)) {
    let diskList = null;
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(`nc_syms_v1:ctrader:${brokerKey}`) : null;
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && Array.isArray(parsed.list) && parsed.list.length && Date.now() - (parsed.at || 0) < 900_000) {
        diskList = parsed.list;
      }
    } catch {}
    sharedCtraderSymbolCaches.set(brokerKey, { at: diskList ? Date.now() : 0, list: diskList, inflight: null });
  }
  const cachedSymbols = sharedCtraderSymbolCaches.get(brokerKey);
  if (Array.isArray(cachedSymbols.list)) {
    for (const item of cachedSymbols.list) {
      if (item?.ticker) symbolMeta.set(String(item.ticker).toUpperCase(), item);
    }
  }

  async function fetchSymbolList() {
    if (cachedSymbols.list && Date.now() - cachedSymbols.at < 120_000) {
      return cachedSymbols.list;
    }
    if (cachedSymbols.inflight) return cachedSymbols.inflight;
    cachedSymbols.inflight = fetch(apiUrl(`/api/ctrader/symbols?broker=${encodeURIComponent(brokerKey)}`), { signal: AbortSignal.timeout(15_000) })
      .then(async (res) => {
        if (!res.ok) return cachedSymbols.list || PEPPERSTONE_CORE_FALLBACK;
        const json = await res.json();
        const list = (json.symbols || []).map((s) => {
          const item = {
            ticker: s.ticker,
            description: s.description || `${s.ticker} · ${displayName}`,
            type: s.type || 'forex',
            digits: inferDigits(s.ticker, s.digits),
          };
          symbolMeta.set(String(s.ticker).toUpperCase(), item);
          return item;
        });
        if (list.length) {
          cachedSymbols.at = Date.now();
          cachedSymbols.list = list;
          try { localStorage?.setItem(`nc_syms_v1:ctrader:${brokerKey}`, JSON.stringify({ at: cachedSymbols.at, list })); } catch {}
        }
        cachedSymbols.inflight = null;
        return list.length ? list : PEPPERSTONE_CORE_FALLBACK;
      })
      .catch(() => {
        cachedSymbols.inflight = null;
        return cachedSymbols.list || PEPPERSTONE_CORE_FALLBACK;
      });
    return cachedSymbols.inflight;
  }

  return {
    info() {
      return {
        name: `${displayName} cTrader (Live & Historical)`,
        supportedTimeframes: ['1S', '5S', '15S', '30S', '1', '2', '3', '5', '10', '15', '30', '60', '240', '720', 'D', 'W', 'M'],
      };
    },
    async listSymbols() {
      const list = await fetchSymbolList();
      return list.length ? list : PEPPERSTONE_CORE_FALLBACK;
    },
    async getSymbolInfo(ticker) {
      const key = String(ticker).toUpperCase();
      if (!symbolMeta.has(key)) void fetchSymbolList();
      const meta = symbolMeta.get(key);
      const digits = inferDigits(key, meta?.digits);
      const sess = resolveSymbolSession(key, meta?.type);
      return {
        ticker: key,
        description: meta?.description || `${ticker} · ${displayName} cTrader`,
        type: sess.type,
        timezone: sess.timezone,
        session: sess.session,
        volume: true,
        mintick: Number((10 ** -digits).toFixed(digits)),
        decimals: digits,
      };
    },
    async getCalendar(ticker, opts = {}) {
      const meta = symbolMeta.get(String(ticker).toUpperCase());
      return getMarketCalendarWindows(ticker, { ...opts, type: meta?.type });
    },
    async getBars(ticker, timeframe, opts = {}) {
      const qs = new URLSearchParams({
        broker: brokerKey,
        symbol: ticker,
        tf: String(timeframe || '15'),
        limit: String(opts.limit || 350),
      });
      if (opts.from != null) qs.set('from', String(opts.from));
      if (opts.to != null) qs.set('to', String(opts.to));
      if (opts.anchor) qs.set('anchor', String(opts.anchor));
      const url = apiUrl(`/api/ctrader/bars?${qs.toString()}`);
      let bars = await fetchBrokerBarsWithRetry(url, opts, Number(opts.limit) > 10_000 ? 45_000 : 25_000);
      const tfCanon = String(timeframe || '15').trim();
      if ((tfCanon === 'M' || tfCanon === '1M') && bars.length >= 2 && opts.anchor !== 'from') {
        const limitNum = Math.max(1, Number(opts.limit) || 350);
        bars = await repairCtraderMonthlyGaps(brokerKey, ticker, bars, async (subTf, from, to, lim) => {
          const sqs = new URLSearchParams({ broker: brokerKey, symbol: ticker, tf: subTf, limit: String(lim) });
          if (from != null) sqs.set('from', String(from));
          if (to != null) sqs.set('to', String(to));
          return fetchBrokerBarsWithRetry(apiUrl(`/api/ctrader/bars?${sqs.toString()}`), { from, to }, 20_000);
        });
        if (bars.length > limitNum) bars = bars.slice(-limitNum);
      }
      if (bars.length && (opts.to == null || bars[bars.length - 1].time >= Date.now() - 12 * 3_600_000)) {
        const k = `${String(ticker).toUpperCase()}:${timeframe}`;
        const prev = lastBarBySeries.get(k);
        const newest = bars[bars.length - 1];
        if (!prev || opts.to == null || newest.time >= prev.time) lastBarBySeries.set(k, newest);
      }
      return normalizeBrokerBars(bars);
    },
    subscribe(ticker, timeframe, onBar) {
      const seriesKey = `${String(ticker).toUpperCase()}:${timeframe}`;
      const meta = symbolMeta.get(String(ticker).toUpperCase());
      const rawType = meta?.type || '';
      const tfCanon = String(timeframe || '').trim();
      const minsNum = /^\d+$/.test(tfCanon) ? parseInt(tfCanon, 10) : 0;
      const isNativeHigherFamily = tfCanon === '240' || tfCanon === '720' || tfCanon === 'D' || tfCanon === '1D' || tfCanon === 'W' || tfCanon === '1W' || tfCanon === 'M' || tfCanon === '1M' || /^\d+[DWM]$/i.test(tfCanon) || (minsNum >= 240 && minsNum % 240 === 0);
      const subBucketType = isNativeHigherFamily ? 'fx_1700' : rawType;
      return createBarSubscription(
        hub,
        () => lastBarBySeries.get(seriesKey) || null,
        ticker,
        timeframe,
        onBar,
        rawType,
        (bar) => {
          const prev = lastBarBySeries.get(seriesKey);
          if (!prev || bar.time >= prev.time) lastBarBySeries.set(seriesKey, bar);
        },
        subBucketType
      );
    },
  };
}

export function createPepperstoneProvider() {
  return createCtraderProvider('pepperstone', 'Pepperstone');
}

export function createIcMarketsProvider() {
  return createCtraderProvider('icmarkets', 'IC Markets');
}

export function createBlackBullProvider() {
  return createCtraderProvider('blackbull', 'BlackBull');
}

const INDIA_CORE_FALLBACK = [
  { ticker: 'BANKNIFTY', description: 'Nifty Bank Index (NSE)', type: 'index', digits: 2, live: true },
  { ticker: 'NIFTY50', description: 'Nifty 50 Index (NSE)', type: 'index', digits: 2, live: true },
  { ticker: 'FINNIFTY', description: 'Nifty Financial Services (NSE)', type: 'index', digits: 2, live: true },
  { ticker: 'SENSEX', description: 'S&P BSE Sensex Index', type: 'index', digits: 2, live: true },
  { ticker: 'INDIAVIX', description: 'India VIX Volatility Index', type: 'index', digits: 2, live: true },
  { ticker: 'RELIANCE', description: 'Reliance Industries Ltd (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'TCS', description: 'Tata Consultancy Services (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'HDFCBANK', description: 'HDFC Bank Ltd (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'ICICIBANK', description: 'ICICI Bank Ltd (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'SBIN', description: 'State Bank of India (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'INFY', description: 'Infosys Ltd (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'BHARTIARTL', description: 'Bharti Airtel Ltd (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'ITC', description: 'ITC Ltd (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'LT', description: 'Larsen & Toubro Ltd (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'KOTAKBANK', description: 'Kotak Mahindra Bank (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'AXISBANK', description: 'Axis Bank Ltd (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'BAJFINANCE', description: 'Bajaj Finance Ltd (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'MARUTI', description: 'Maruti Suzuki India (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'SUNPHARMA', description: 'Sun Pharmaceutical (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'TITAN', description: 'Titan Company Ltd (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'TATASTEEL', description: 'Tata Steel Ltd (NSE)', type: 'stock', digits: 2, live: true },
  { ticker: 'WIPRO', description: 'Wipro Ltd (NSE)', type: 'stock', digits: 2, live: true },
];

export function createIndiaYahooProvider() {
  const hub = createSseTickHub(apiUrl('/api/india/stream'));
  const lastBarBySeries = new Map();
  if (!sharedCtraderSymbolCaches.has('__india__')) {
    let diskList = null;
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('nc_syms_v1:india') : null;
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && Array.isArray(parsed.list) && parsed.list.length && Date.now() - (parsed.at || 0) < 900_000) {
        diskList = parsed.list;
      }
    } catch {}
    sharedCtraderSymbolCaches.set('__india__', { at: diskList ? Date.now() : 0, list: diskList, inflight: null });
  }
  const cached = sharedCtraderSymbolCaches.get('__india__');

  return {
    info() {
      return {
        name: 'NSE / BSE India (Yahoo Finance)',
        supportedTimeframes: ['1', '2', '3', '5', '10', '15', '30', '45', '60', '120', '180', '240', 'D', 'W', 'M'],
      };
    },
    async listSymbols() {
      if (cached.list?.length && Date.now() - cached.at < 120_000) return cached.list;
      if (cached.inflight) return cached.inflight;
      const loadOnce = async () => {
        const res = await fetch(apiUrl('/api/india/symbols'), { signal: AbortSignal.timeout(12_000) });
        if (!res.ok) return [];
        const json = await res.json();
        return Array.isArray(json.symbols) ? json.symbols : [];
      };
      cached.inflight = loadOnce()
        .then((list) => (list.length ? list : loadOnce()))
        .then((list) => {
          if (list.length) {
            cached.at = Date.now();
            cached.list = list;
            try { localStorage?.setItem('nc_syms_v1:india', JSON.stringify({ at: cached.at, list })); } catch {}
            return list;
          }
          return cached.list?.length ? cached.list : INDIA_CORE_FALLBACK;
        })
        .catch(() => (cached.list?.length ? cached.list : INDIA_CORE_FALLBACK))
        .finally(() => { cached.inflight = null; });
      return cached.inflight;
    },
    async getSymbolInfo(ticker) {
      const k = String(ticker).toUpperCase();
      return {
        ticker: k,
        description: `${k} · NSE India`,
        type: /NIFTY|SENSEX|VIX/i.test(k) ? 'index' : 'stock',
        timezone: 'Asia/Kolkata',
        session: '0915-1530',
        volume: true,
        mintick: 0.05,
        decimals: 2,
      };
    },
    async getCalendar(ticker, opts = {}) {
      return getMarketCalendarWindows(`INDIA:${ticker}`, opts);
    },
    async getBars(ticker, timeframe, opts = {}) {
      const qs = new URLSearchParams({
        symbol: ticker,
        tf: String(timeframe || '15'),
        limit: String(opts.limit || 350),
      });
      if (opts.from != null) qs.set('from', String(opts.from));
      if (opts.to != null) qs.set('to', String(opts.to));
      if (opts.anchor) qs.set('anchor', String(opts.anchor));
      const bars = await fetchBrokerBarsWithRetry(apiUrl(`/api/india/bars?${qs.toString()}`), opts, 15_000);
      if (bars.length && (opts.to == null || bars[bars.length - 1].time >= Date.now() - 12 * 3_600_000)) {
        const k = `${String(ticker).toUpperCase()}:${timeframe}`;
        const prev = lastBarBySeries.get(k);
        const newest = bars[bars.length - 1];
        if (!prev || newest.time >= prev.time) lastBarBySeries.set(k, newest);
      }
      return normalizeBrokerBars(bars);
    },
    subscribe(ticker, timeframe, onBar) {
      const clean = String(ticker || '').toUpperCase();
      const seriesKey = `${clean}:${timeframe}`;
      const type = /NIFTY|SENSEX|VIX/i.test(clean) ? 'index' : 'stock';
      // Always tag with INDIA: prefix so NSE 09:15–15:30 IST session boundaries apply
      // (without it, stocks like RELIANCE/TCS wrongly fell back to 24x5 fx_1700!).
      return createBarSubscription(hub, () => lastBarBySeries.get(seriesKey) || null, `INDIA:${clean}`, timeframe, onBar, type, (bar) => {
        const prev = lastBarBySeries.get(seriesKey);
        if (!prev || bar.time >= prev.time) lastBarBySeries.set(seriesKey, bar);
      }, type);
    },
  };
}
