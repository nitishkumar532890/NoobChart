import { DataUnavailableError } from '@luxalgo/vela/plugin';
import { showToast } from './toast.js';
import { cloudSync } from './supabase-sync.js';
import { scopedStorage as localStorage } from '../workspace-cloud.mjs';
import { computeSessionBarBucket, isContiguousSessionBar, alignContiguousBars } from './market-sessions.js';

export const CUSTOM_TF_STORAGE_KEY = 'noobchart_custom_tfs_v1';
export const DEFAULT_CUSTOM_TFS = ['1S', '5S', '15S', '30S', '2'];

const UNIT_MS = {
  S: 1000,
  M: 60_000,
  H: 3_600_000,
  D: 86_400_000,
  W: 604_800_000,
  MO: 2_592_000_000,
};

export function parseCustomTimeframe(raw) {
  const txt = String(raw ?? '').trim().toUpperCase();
  if (!txt) return null;
  if (txt === 'D' || txt === '1D') return { canonical: 'D', label: '1D', ms: UNIT_MS.D, unit: 'D', count: 1 };
  if (txt === 'W' || txt === '1W') return { canonical: 'W', label: '1W', ms: UNIT_MS.W, unit: 'W', count: 1 };
  const orig = String(raw ?? '').trim();
  const match = /^(\d*)\s*([a-zA-Z]*)$/.exec(orig);
  if (!match) return null;
  const num = match[1] ? parseInt(match[1], 10) : 1;
  if (!Number.isFinite(num) || num < 1) return null;
  const u = (match[2] || 'm');
  const uLow = u.toLowerCase();
  // Check Month BEFORE minute so uppercase 'M' / '1M' / '2M' never collapses to minutes.
  if (u === 'M' || uLow === 'mo' || uLow === 'mos' || uLow === 'mon' || uLow === 'month' || uLow === 'months') {
    return num === 1
      ? { canonical: 'M', label: '1M', ms: UNIT_MS.MO, unit: 'MO', count: 1 }
      : { canonical: `${num}M`, label: `${num}M`, ms: num * UNIT_MS.MO, unit: 'MO', count: num };
  }
  if (uLow === 's' || uLow === 'sec' || uLow === 'secs' || uLow === 'second' || uLow === 'seconds') {
    const clamped = Math.max(1, num);
    return { canonical: `${clamped}S`, label: `${clamped}s`, ms: clamped * 1000, unit: 'S', count: clamped };
  }
  if (u === '' || uLow === 'm' || uLow === 'min' || uLow === 'mins' || uLow === 'minute' || uLow === 'minutes') {
    if (num >= 1440 && num % 1440 === 0) {
      const days = num / 1440;
      return days === 1
        ? { canonical: 'D', label: '1D', ms: UNIT_MS.D, unit: 'D', count: 1 }
        : { canonical: `${num}`, label: `${days}D`, ms: days * UNIT_MS.D, unit: 'D', count: days };
    }
    return { canonical: `${num}`, label: `${num}m`, ms: num * 60_000, unit: 'M', count: num };
  }
  if (uLow === 'h' || uLow === 'hr' || uLow === 'hrs' || uLow === 'hour' || uLow === 'hours') {
    return { canonical: `${num * 60}`, label: `${num}h`, ms: num * UNIT_MS.H, unit: 'H', count: num };
  }
  if (uLow === 'd' || uLow === 'day' || uLow === 'days') {
    return num === 1
      ? { canonical: 'D', label: '1D', ms: UNIT_MS.D, unit: 'D', count: 1 }
      : { canonical: `${num * 1440}`, label: `${num}D`, ms: num * UNIT_MS.D, unit: 'D', count: num };
  }
  if (uLow === 'w' || uLow === 'wk' || uLow === 'wks' || uLow === 'week' || uLow === 'weeks') {
    return num === 1
      ? { canonical: 'W', label: '1W', ms: UNIT_MS.W, unit: 'W', count: 1 }
      : { canonical: `${num}W`, label: `${num}W`, ms: num * UNIT_MS.W, unit: 'W', count: num };
  }
  return null;
}

export function timeframeToMs(tf) {
  const s = String(tf ?? '').trim();
  if (!s) return 3_600_000;
  if (s === 'D') return UNIT_MS.D;
  if (s === 'W') return UNIT_MS.W;
  if (s === 'M') return UNIT_MS.MO;
  if (/^\d+S$/i.test(s)) return parseInt(s, 10) * 1000;
  if (/^\d+$/.test(s)) return parseInt(s, 10) * 60_000;
  const parsed = parseCustomTimeframe(s);
  return parsed?.ms || 3_600_000;
}

export function loadCustomTimeframes() {
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_TF_STORAGE_KEY) || 'null');
    if (Array.isArray(raw) && raw.length) {
      return [...new Set([...DEFAULT_CUSTOM_TFS, ...raw])];
    }
  } catch {}
  return [...DEFAULT_CUSTOM_TFS];
}

export function saveCustomTimeframes(list) {
  try {
    localStorage.setItem(CUSTOM_TF_STORAGE_KEY, JSON.stringify(list));
    cloudSync.scheduleSync('prefs', () => cloudSync.pushWorkspacePrefs(), 350);
  } catch {}
}

/** Sanitize single bar OHLC envelope. */
function normalizeAuthenticBar(bar) {
  if (!bar || !Number.isFinite(bar.time) || !Number.isFinite(bar.open) || !Number.isFinite(bar.close)) return bar;
  const ocMax = Math.max(bar.open, bar.close);
  const ocMin = Math.min(bar.open, bar.close);
  const high = Number.isFinite(bar.high) ? Math.max(bar.high, ocMax) : ocMax;
  const low = Number.isFinite(bar.low) ? Math.min(bar.low, ocMin) : ocMin;
  return high === bar.high && low === bar.low ? bar : { ...bar, high, low };
}

/**
 * Forward live bar updates while snapping contiguous intra-session candle opens to the
 * previous bar's close and preserving real session/weekend/overnight gaps.
 */
function createLiveContinuityEmitter(timeframe, getInitialTail, onBar, ticker = '', hintedType = '') {
  const intervalMs = timeframeToMs(timeframe);
  let curBar = null;

  return (raw) => {
    if (!raw || !Number.isFinite(raw.time) || !Number.isFinite(raw.close)) return;
    const seed = !curBar ? (typeof getInitialTail === 'function' ? getInitialTail() : getInitialTail) : null;
    if (!curBar && seed && Number.isFinite(seed.time) && seed.time === raw.time && Number.isFinite(seed.open)) {
      curBar = { ...seed };
    }
    if (curBar && raw.time < curBar.time) return;

    const clean = normalizeAuthenticBar(raw);
    if (!curBar || clean.time > curBar.time) {
      const prevBar = curBar || (seed && Number.isFinite(seed.time) && seed.time < clean.time ? seed : null);
      const canSnapOpen = Boolean(
        prevBar &&
        Number.isFinite(prevBar.close) &&
        isContiguousSessionBar(prevBar.time, clean.time, intervalMs, ticker, hintedType)
      );
      const open = canSnapOpen ? prevBar.close : clean.open;
      curBar = normalizeAuthenticBar({ ...clean, open });
      onBar({ ...curBar });
      return;
    }

    curBar = {
      ...clean,
      open: curBar.open,
      high: Math.max(curBar.high, clean.high, curBar.open, clean.close),
      low: Math.min(curBar.low, clean.low, curBar.open, clean.close),
      volume: Math.max(curBar.volume ?? 0, clean.volume ?? 0),
    };
    onBar({ ...curBar });
  };
}

const liveTailCache = new Map();
function recordLiveTail(providerId, ticker, timeframe, bars) {
  if (!Array.isArray(bars) || !bars.length) return;
  const key = `${providerId}|${String(ticker).toUpperCase()}|${timeframe}`;
  liveTailCache.set(key, { ...bars[bars.length - 1] });
  if (liveTailCache.size > 48) {
    const oldest = liveTailCache.keys().next().value;
    if (oldest) liveTailCache.delete(oldest);
  }
}
function getLiveTail(providerId, ticker, timeframe) {
  return liveTailCache.get(`${providerId}|${String(ticker).toUpperCase()}|${timeframe}`) || null;
}

function alignSeriesBars(bars, intervalMs = 0, ticker = '', hintedType = '') {
  if (!Array.isArray(bars) || !bars.length) return bars;
  return alignContiguousBars(bars, intervalMs, ticker, hintedType);
}

/** TradingView `BarBuilder` session-aligned bucket start for custom intraday & daily intervals. */
export function computeTvBarBucket(ts, bucketMs, alignDailySession = false, ticker = '', hintedType = '') {
  if (ticker) {
    return computeSessionBarBucket(ts, bucketMs, ticker, hintedType);
  }
  if (alignDailySession && bucketMs < 86_400_000 && 86_400_000 % bucketMs !== 0) {
    const dayStart = Math.floor(ts / 86_400_000) * 86_400_000;
    return dayStart + Math.floor((ts - dayStart) / bucketMs) * bucketMs;
  }
  return Math.floor(ts / bucketMs) * bucketMs;
}

export function aggregateBarsToMs(bars, bucketMs, ticker = '', hintedType = '') {
  if (!Array.isArray(bars) || !bars.length) return [];
  const alignDaily = bucketMs >= 60_000 && bucketMs < 86_400_000 && 86_400_000 % bucketMs !== 0;
  const buckets = new Map();
  for (const b of bars) {
    if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.close)) continue;
    const key = computeTvBarBucket(b.time, bucketMs, alignDaily, ticker, hintedType);
    const cur = buckets.get(key);
    if (!cur) {
      buckets.set(key, {
        time: key,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume ?? 0,
      });
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume = (cur.volume ?? 0) + (b.volume ?? 0);
    }
  }
  return [...buckets.values()].sort((a, b) => a.time - b.time);
}

function aggregateCalendarMonths(bars, monthCount = 1) {
  if (!Array.isArray(bars) || !bars.length) return [];
  const buckets = new Map();
  for (const b of bars) {
    if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.close)) continue;
    const d = new Date(b.time);
    const mStart = Math.floor(d.getUTCMonth() / monthCount) * monthCount;
    const key = Date.UTC(d.getUTCFullYear(), mStart, 1);
    const cur = buckets.get(key);
    if (!cur) {
      buckets.set(key, { time: key, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 });
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume = (cur.volume ?? 0) + (b.volume ?? 0);
    }
  }
  return [...buckets.values()].sort((a, b) => a.time - b.time);
}

const BINANCE_INTERVAL_MS = {
  '1s': 1000,
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
};

async function fetchBinanceWindow(bases, apiSym, interval, limitBatch, endTime, startTime = null) {
  const params = new URLSearchParams({
    symbol: apiSym,
    interval,
    limit: String(limitBatch),
    endTime: String(Math.floor(endTime)),
  });
  if (startTime != null) params.set('startTime', String(Math.floor(startTime)));
  for (const baseUrl of bases) {
    try {
      const res = await fetch(`${baseUrl}?${params.toString()}`, {
        signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
      });
      if (!res.ok) continue;
      const json = await res.json();
      if (Array.isArray(json)) {
        return json.map((k) => ({
          time: Number(k[0]),
          open: Number(k[1]),
          high: Number(k[2]),
          low: Number(k[3]),
          close: Number(k[4]),
          volume: Number(k[5] || 0),
        }));
      }
    } catch {}
  }
  return null;
}

async function fetchBinanceKlinesPaged(symbol, interval, { from, to, limit = 350 } = {}) {
  const raw = String(symbol).toUpperCase();
  const isFutures = raw.endsWith('.P');
  if (isFutures && interval === '1s') {
    throw new DataUnavailableError({ reason: 'unsupported-timeframe', symbol, timeframe: '1S', finest: '1', default: '15' });
  }
  const apiSym = raw.replace(/\.P$/, '');
  const bases = isFutures
    ? ['https://fapi.binance.com/fapi/v1/klines']
    : ['https://api.binance.com/api/v3/klines', 'https://api.binance.us/api/v3/klines'];
  const safeLimit = Math.max(1, Number(limit) || 1000);
  const out = [];
  let cursorEnd = to != null ? Math.floor(to) : Date.now();
  let remaining = safeLimit;
  const fixedMs = BINANCE_INTERVAL_MS[interval];
  let guards = 0;

  while (remaining > 0 && guards < 250) {
    guards++;
    const canParallel = Boolean(fixedMs && remaining > 1000 && from == null);
    if (canParallel) {
      const waveCount = Math.min(5, Math.ceil(remaining / 1000));
      const reqs = [];
      for (let i = 0; i < waveCount; i++) {
        const wEnd = cursorEnd - i * 1000 * fixedMs;
        if (wEnd <= 0) break;
        reqs.push(fetchBinanceWindow(bases, apiSym, interval, 1000, wEnd, null));
      }
      const chunks = await Promise.all(reqs);
      let hitEnd = false;
      const valid = [];
      for (const parsed of chunks) {
        if (!Array.isArray(parsed) || !parsed.length) {
          hitEnd = true;
          break;
        }
        valid.push(...parsed);
        remaining -= parsed.length;
        if (parsed.length < 950) {
          hitEnd = true;
          break;
        }
      }
      if (!valid.length) break;
      out.unshift(...valid);
      let earliest = valid[0].time;
      for (const b of valid) if (b.time < earliest) earliest = b.time;
      if (hitEnd || earliest <= 0) break;
      cursorEnd = earliest - 1;
    } else {
      const batch = Math.min(1000, remaining);
      const startTime = from != null && guards === 1 && remaining <= 1000 ? from : null;
      const parsed = await fetchBinanceWindow(bases, apiSym, interval, batch, cursorEnd, startTime);
      if (!Array.isArray(parsed) || !parsed.length) break;
      out.unshift(...parsed);
      const earliest = parsed[0].time;
      if (parsed.length < batch) break;
      if (from != null && earliest <= from) break;
      cursorEnd = earliest - 1;
      remaining -= parsed.length;
    }
  }

  const byTime = new Map();
  for (const b of out) {
    if (from != null && b.time < from) continue;
    byTime.set(b.time, b);
  }
  const sorted = [...byTime.values()].sort((a, b) => a.time - b.time);
  return safeLimit && sorted.length > safeLimit ? sorted.slice(-safeLimit) : sorted;
}

function mergeSortedBars(existing, incoming) {
  const map = new Map();
  if (Array.isArray(existing)) for (const b of existing) map.set(b.time, b);
  if (Array.isArray(incoming)) for (const b of incoming) map.set(b.time, b);
  return [...map.values()].sort((a, b) => a.time - b.time);
}

const progressiveSeriesCache = new Map();
const PROG_CACHE_TTL_MS = 1_500;
const PROG_CACHE_MAX = 24;

function setProgressiveCache(key, bars) {
  if (progressiveSeriesCache.has(key)) progressiveSeriesCache.delete(key);
  progressiveSeriesCache.set(key, { bars: [...bars], at: Date.now() });
  if (progressiveSeriesCache.size > PROG_CACHE_MAX) {
    const oldest = progressiveSeriesCache.keys().next().value;
    if (oldest) progressiveSeriesCache.delete(oldest);
  }
}

function yieldPaintFrame() {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

/**
 * Paint initial ~300-350 newest candles (TradingView DEFAULT_NUMBARS parity) immediately,
 * then stream older chunks backward only if a deeper target (e.g. Replay switch) was requested.
 */
async function streamBarsProgressive(fetchBars, ticker, timeframe, range, onBatch, opts, providerId = 'prov') {
  const parsedTf = parseCustomTimeframe(timeframe);
  const tfStr = parsedTf?.canonical || String(timeframe || '15').trim();
  const rawTarget = Math.max(1, Number(range?.limit) || 350);
  const isCustomLargeMins = /^\d+$/.test(tfStr) && parseInt(tfStr, 10) >= 90 && parseInt(tfStr, 10) % 60 !== 0;
  const isSeconds = /^\d+S$/i.test(tfStr);
  const target = isSeconds ? Math.min(rawTarget, 2000) : rawTarget;
  const cacheKey = `${providerId}|${String(ticker).toUpperCase()}|${tfStr}`;
  const cached = progressiveSeriesCache.get(cacheKey);
  let bars = (cached && Date.now() - cached.at < PROG_CACHE_TTL_MS && cached.bars.length > 0 && range?.from == null && range?.to == null)
    ? [...cached.bars]
    : null;

  if (!bars) {
    const firstBatchSize = (range?.anchor === 'from') ? target : Math.min(target, 350);
    bars = await fetchBars(ticker, tfStr, {
      limit: firstBatchSize,
      from: range?.from,
      to: range?.to,
      anchor: range?.anchor,
      session: range?.session,
    });
    if (!Array.isArray(bars) || !bars.length || opts?.signal?.aborted) {
      return Array.isArray(bars) ? bars : [];
    }
    if (range?.from == null && range?.to == null) setProgressiveCache(cacheKey, bars);
    onBatch([...bars]);
    if (range?.anchor === 'from' || bars.length < firstBatchSize || target <= bars.length) {
      return bars;
    }
  } else {
    onBatch([...bars]);
    if (target <= bars.length) {
      return bars.slice(-target);
    }
  }

  const chunkSize = providerId === 'coinbase' ? 900 : isCustomLargeMins ? 900 : 3500;
  let guard = Math.ceil(target / chunkSize) + 6;
  while (bars.length < target && guard-- > 0 && !opts?.signal?.aborted) {
    const oldestTime = bars[0].time;
    const want = Math.min(chunkSize, target - bars.length);
    const chunk = await fetchBars(ticker, tfStr, {
      to: oldestTime - 1,
      limit: want,
      session: range?.session,
    });
    if (!Array.isArray(chunk) || !chunk.length || opts?.signal?.aborted) break;
    const head = chunk.filter((b) => b.time < oldestTime);
    if (!head.length) break;
    bars = mergeSortedBars(head, bars);
    setProgressiveCache(cacheKey, bars);
    await yieldPaintFrame();
    if (opts?.signal?.aborted) break;
    onBatch([...bars]);
    if (chunk.length < Math.min(20, want)) break;
  }
  return bars;
}

function wrapBinanceProvider(base) {
  if (!base) return base;
  const nativeMap = { '1': '1m', '3': '3m', '5': '5m', '15': '15m', '30': '30m', '60': '1h', '120': '2h', '240': '4h', D: '1d', W: '1w', M: '1M' };
  const aggHotCache = new Map();
  const getBars = async (ticker, timeframe, opts = {}) => {
    const parsedTf = parseCustomTimeframe(timeframe);
    const tfStr = parsedTf?.canonical || String(timeframe ?? '60').trim();
    const ms = timeframeToMs(tfStr);
    const limit = Math.max(1, Number(opts.limit) || 350);
    const isLiveTail = opts.from == null && opts.to == null;
    const isCustomOrSec = !nativeMap[tfStr] && tfStr !== '120';
    const hotKey = isLiveTail && isCustomOrSec ? `${String(ticker).toUpperCase()}:${tfStr}:${limit}` : '';
    if (hotKey) {
      const hit = aggHotCache.get(hotKey);
      if (hit && Date.now() - hit.at < 2_000) return hit.bars;
    }

    let result;
    const mMatch = /^(\d+)M$/.exec(tfStr);
    const wMatch = /^(\d+)W$/i.exec(tfStr);
    if (/^\d+S$/i.test(tfStr)) {
      const sec = Math.max(1, parseInt(tfStr, 10));
      const effectiveLimit = opts.from == null ? Math.min(Math.max(limit, 240), 400) : Math.min(limit, 1200);
      const need1s = Math.min(18_000, effectiveLimit * sec + sec);
      const bars1s = await fetchBinanceKlinesPaged(ticker, '1s', { ...opts, limit: need1s });
      result = (sec === 1 ? bars1s : aggregateBarsToMs(bars1s, sec * 1000)).slice(-effectiveLimit);
    } else if (mMatch) {
      const mult = Math.max(1, parseInt(mMatch[1], 10));
      const monBars = await fetchBinanceKlinesPaged(ticker, '1M', { ...opts, limit: Math.min(1000, limit * mult + mult) });
      result = aggregateCalendarMonths(monBars, mult).slice(-limit);
    } else if (wMatch) {
      const mult = Math.max(1, parseInt(wMatch[1], 10));
      const wBars = await fetchBinanceKlinesPaged(ticker, '1w', { ...opts, limit: Math.min(2000, limit * mult + mult) });
      result = aggregateBarsToMs(wBars, mult * 7 * 86_400_000).slice(-limit);
    } else if (tfStr === '120') {
      result = await fetchBinanceKlinesPaged(ticker, '2h', { ...opts, limit });
    } else if (nativeMap[tfStr]) {
      result = await base.getBars(ticker, tfStr, { ...opts, limit });
    } else if (/^\d+$/.test(tfStr)) {
      const mins = parseInt(tfStr, 10);
      if (mins >= 43200 && mins % 43200 === 0) {
        const mult = mins / 43200;
        const monBars = await fetchBinanceKlinesPaged(ticker, '1M', { ...opts, limit: Math.min(1000, limit * mult + mult) });
        result = aggregateCalendarMonths(monBars, mult).slice(-limit);
      } else if (mins >= 10080 && mins % 10080 === 0) {
        const mult = mins / 10080;
        const wBars = await fetchBinanceKlinesPaged(ticker, '1w', { ...opts, limit: Math.min(2000, limit * mult + mult) });
        result = aggregateBarsToMs(wBars, mult * 7 * 86_400_000).slice(-limit);
      } else if (mins % 1440 === 0) {
        const dBars = await fetchBinanceKlinesPaged(ticker, '1d', { ...opts, limit: Math.min(4000, limit * (mins / 1440) + 4) });
        result = aggregateBarsToMs(dBars, ms).slice(-limit);
      } else if (mins % 240 === 0) {
        const f4 = await fetchBinanceKlinesPaged(ticker, '4h', { ...opts, limit: Math.min(5000, limit * (mins / 240) + 4) });
        result = aggregateBarsToMs(f4, ms).slice(-limit);
      } else if (mins % 120 === 0) {
        const f2 = await fetchBinanceKlinesPaged(ticker, '2h', { ...opts, limit: Math.min(5000, limit * (mins / 120) + 4) });
        result = aggregateBarsToMs(f2, ms).slice(-limit);
      } else if (mins % 60 === 0) {
        const hBars = await fetchBinanceKlinesPaged(ticker, '1h', { ...opts, limit: Math.min(5000, limit * (mins / 60) + 4) });
        result = aggregateBarsToMs(hBars, ms).slice(-limit);
      } else if (mins % 30 === 0) {
        const m30 = await fetchBinanceKlinesPaged(ticker, '30m', { ...opts, limit: Math.min(10000, limit * (mins / 30) + 4) });
        result = aggregateBarsToMs(m30, ms).slice(-limit);
      } else if (mins % 15 === 0) {
        const m15 = await fetchBinanceKlinesPaged(ticker, '15m', { ...opts, limit: Math.min(12000, limit * (mins / 15) + 4) });
        result = aggregateBarsToMs(m15, ms).slice(-limit);
      } else if (mins % 5 === 0) {
        const fBars = await fetchBinanceKlinesPaged(ticker, '5m', { ...opts, limit: Math.min(15000, limit * (mins / 5) + 5) });
        result = aggregateBarsToMs(fBars, ms).slice(-limit);
      } else if (mins % 3 === 0) {
        const eff = Math.min(limit, 4000);
        const need3m = Math.min(60_000, eff * (mins / 3) + Math.ceil(mins / 3));
        const m3 = await fetchBinanceKlinesPaged(ticker, '3m', { ...opts, limit: need3m });
        result = aggregateBarsToMs(m3, ms).slice(-limit);
      } else {
        const eff = Math.min(limit, 4000);
        const need1m = Math.min(60_000, eff * mins + mins);
        const sub = await fetchBinanceKlinesPaged(ticker, '1m', { ...opts, limit: need1m });
        result = aggregateBarsToMs(sub, ms).slice(-limit);
      }
    } else {
      result = await base.getBars(ticker, tfStr, opts);
    }
    result = alignSeriesBars(result, ms, ticker, 'crypto');
    if (isLiveTail) recordLiveTail('binance', ticker, tfStr, result);
    if (hotKey && Array.isArray(result) && result.length) {
      aggHotCache.set(hotKey, { at: Date.now(), bars: result });
      if (aggHotCache.size > 24) aggHotCache.delete(aggHotCache.keys().next().value);
    }
    return result;
  };

  return {
    ...base,
    info() {
      const i = base.info();
      const extra = loadCustomTimeframes();
      return {
        ...i,
        supportedTimeframes: [...new Set([...(i.supportedTimeframes || []), ...extra, '1S', '5S', '15S', '30S', '2'])],
      };
    },
    async listSymbols() {
      return base.listSymbols ? base.listSymbols() : [];
    },
    async getSymbolInfo(ticker) {
      return base.getSymbolInfo ? base.getSymbolInfo(ticker) : null;
    },
    ...(typeof base.getCalendar === 'function'
      ? {
          getCalendar(ticker, opts) {
            return base.getCalendar(ticker, opts);
          },
        }
      : {}),
    resolveSymbolIcon(descriptor) {
      return buildSymbolIconDataUri(descriptor);
    },
    getBars,
    getBarsProgressive(ticker, timeframe, range, onBatch, opts) {
      return streamBarsProgressive(getBars, ticker, timeframe, range, onBatch, opts, 'binance');
    },
    subscribe(ticker, timeframe, onBar) {
      const tfStr = String(timeframe ?? '60').trim();
      const emit = createLiveContinuityEmitter(tfStr, () => getLiveTail('binance', ticker, tfStr), (bar) => {
        recordLiveTail('binance', ticker, tfStr, [bar]);
        onBar(bar);
      }, ticker, 'crypto');
      if (/^\d+S$/i.test(tfStr)) {
        const sec = Math.max(1, parseInt(tfStr, 10));
        const bucketMs = sec * 1000;
        const cleanSym = String(ticker).toLowerCase().replace(/\.p$/, '');
        let ws = null;
        let closed = false;
        let curBucket = null;
        try {
          ws = new WebSocket(`wss://stream.binance.com:9443/ws/${cleanSym}@kline_1s`);
          ws.addEventListener('message', (ev) => {
            if (closed) return;
            try {
              const msg = JSON.parse(ev.data);
              const k = msg?.k;
              if (!k) return;
              const bar = {
                time: Number(k.t),
                open: Number(k.o),
                high: Number(k.h),
                low: Number(k.l),
                close: Number(k.c),
                volume: Number(k.v || 0),
              };
              if (sec === 1) {
                emit(bar);
              } else {
                const key = Math.floor(bar.time / bucketMs) * bucketMs;
                if (!curBucket) {
                  const tail = getLiveTail('binance', ticker, tfStr);
                  if (tail && tail.time === key) curBucket = { ...tail };
                }
                if (!curBucket || curBucket.time !== key) {
                  const open = curBucket && isContiguousSessionBar(curBucket.time, key, bucketMs, ticker, 'crypto')
                    ? curBucket.close
                    : bar.open;
                  curBucket = normalizeAuthenticBar({ time: key, open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume });
                } else {
                  curBucket.high = Math.max(curBucket.high, bar.high);
                  curBucket.low = Math.min(curBucket.low, bar.low);
                  curBucket.close = bar.close;
                  curBucket.volume += bar.volume;
                }
                emit({ ...curBucket });
              }
            } catch {}
          });
        } catch {}
        return () => {
          closed = true;
          try { ws?.close(); } catch {}
        };
      }
      // Custom minute aggregation live stream over 1m klines (e.g. 2m, 4m, 276m)
      const nativeSet = new Set(['1', '3', '5', '15', '30', '60', '120', '240', 'D', 'W', 'M']);
      if (/^\d+$/.test(tfStr) && !nativeSet.has(tfStr) && base.subscribe) {
        const bucketMs = parseInt(tfStr, 10) * 60_000;
        const alignDaily = bucketMs >= 60_000 && bucketMs < 86_400_000 && 86_400_000 % bucketMs !== 0;
        let curBucket = null;
        return base.subscribe(ticker, '1', (b) => {
          const key = computeTvBarBucket(b.time, bucketMs, alignDaily);
          if (!curBucket) {
            const tail = getLiveTail('binance', ticker, tfStr);
            if (tail && tail.time === key) curBucket = { ...tail };
          }
          if (!curBucket || curBucket.time !== key) {
            const open = curBucket && isContiguousSessionBar(curBucket.time, key, bucketMs, ticker, 'crypto')
              ? curBucket.close
              : b.open;
            curBucket = normalizeAuthenticBar({ time: key, open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 });
          } else {
            curBucket.high = Math.max(curBucket.high, b.high);
            curBucket.low = Math.min(curBucket.low, b.low);
            curBucket.close = b.close;
            curBucket.volume += b.volume ?? 0;
          }
          emit({ ...curBucket });
        });
      }
      return base.subscribe ? base.subscribe(ticker, tfStr, emit) : () => {};
    },
  };
}

const SERVER_CUSTOM_TF_PROVIDERS = new Set([
  'pepperstone',
  'icmarkets',
  'blackbull',
  'exness',
  'mt5',
  'oanda',
  'india',
  'broker',
]);

function wrapGenericSubMinuteOrCustom(base, providerId = 'generic') {
  if (!base) return base;
  let krakenLastReqAt = 0;
  let krakenQueue = Promise.resolve();
  const krakenTailCache = new Map();
  const fetchBaseWithRetry = async (ticker, tf, opts) => {
    if (providerId !== 'kraken') return base.getBars(ticker, tf, opts);
    const cacheKey = opts?.from == null && opts?.to == null ? `${String(ticker).toUpperCase()}:${tf}` : '';
    const wantLim = Math.min(Number(opts?.limit) || 350, 720);
    if (cacheKey) {
      const hit = krakenTailCache.get(cacheKey);
      if (hit && Date.now() - hit.at < 15_000 && hit.bars.length >= Math.min(wantLim, hit.requested || wantLim)) {
        return hit.bars.slice(-wantLim);
      }
    }
    const runTask = async () => {
      if (cacheKey) {
        const hit = krakenTailCache.get(cacheKey);
        if (hit && Date.now() - hit.at < 15_000 && hit.bars.length >= Math.min(wantLim, hit.requested || wantLim)) {
          return hit.bars.slice(-wantLim);
        }
      }
      const wait = Math.max(0, 320 - (Date.now() - krakenLastReqAt));
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      let lastErr;
      for (let attempt = 0; attempt < 4; attempt++) {
        krakenLastReqAt = Date.now();
        try {
          const out = await base.getBars(ticker, tf, opts);
          if (cacheKey && Array.isArray(out) && out.length) {
            krakenTailCache.set(cacheKey, { at: Date.now(), bars: out, requested: wantLim });
            if (krakenTailCache.size > 32) krakenTailCache.delete(krakenTailCache.keys().next().value);
          }
          return out;
        } catch (err) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
        }
      }
      throw lastErr;
    };
    const next = krakenQueue.then(runTask, runTask);
    krakenQueue = next.catch(() => {});
    return next;
  };

  const fetchPagedBase = async (ticker, tf, opts, totalNeeded) => {
    const cap = providerId === 'kraken' ? Math.min(totalNeeded, 720) : totalNeeded;
    if (cap <= 3500 || opts.from != null) {
      return fetchBaseWithRetry(ticker, tf, { ...opts, limit: cap });
    }
    let acc = [];
    let cursor = opts.to;
    let remaining = Math.min(totalNeeded, 250_000);
    const pageMax = providerId === 'coinbase' ? 900 : 3500;
    let guards = Math.ceil(remaining / Math.max(900, pageMax - 500)) + 8;
    while (remaining > 0 && guards-- > 0) {
      const want = Math.min(remaining, pageMax);
      const chunk = await fetchBaseWithRetry(ticker, tf, { ...opts, to: cursor, limit: want });
      if (!Array.isArray(chunk) || !chunk.length) break;
      const head = cursor != null ? chunk.filter((b) => b.time <= cursor) : chunk;
      if (!head.length) break;
      const prevLen = acc.length;
      acc = mergeSortedBars(head, acc);
      if (acc.length === prevLen) break;
      remaining -= head.length;
      cursor = acc[0].time - 1;
      if (chunk.length < Math.min(50, want)) break;
    }
    return acc.slice(-totalNeeded);
  };

  const getBarsRaw = async (ticker, rawTfStr, rawOpts) => {
    const tfStr = parseCustomTimeframe(rawTfStr)?.canonical || String(rawTfStr ?? '60').trim();
    let opts = rawOpts || {};
    if (providerId === 'coinbase' && opts.from == null && opts.to == null) {
      if (tfStr === 'M') opts = { ...opts, limit: Math.min(opts.limit || 120, 120) };
      else if (tfStr === 'W') opts = { ...opts, limit: Math.min(opts.limit || 200, 200) };
    }
    const baseTfs = new Set([...(base.info?.().supportedTimeframes || []), '1', '5', '15', '30', '60', '240', 'D', 'W', 'M']);
    const hasServerCustom = SERVER_CUSTOM_TF_PROVIDERS.has(providerId);
    if (hasServerCustom && (baseTfs.has(tfStr) || /^\d+[MWD]?$/i.test(tfStr))) {
      if (providerId === 'india' && /^\d+S$/i.test(tfStr)) {
        throw new DataUnavailableError({ reason: 'unsupported-timeframe', symbol: ticker, timeframe: tfStr, finest: '1', default: '15' });
      }
      if (opts.limit != null && opts.limit > 25_000 && opts.from == null) {
        return fetchPagedBase(ticker, tfStr, opts, opts.limit);
      }
      return fetchBaseWithRetry(ticker, tfStr, opts);
    }

    if (!baseTfs.has(tfStr)) {
      const ms = timeframeToMs(tfStr);
      if (ms < 60_000) {
        // Never fabricate fake Math.sin bars: try native second bars from server-backed providers only
        if (hasServerCustom) {
          try {
            const direct = await fetchBaseWithRetry(ticker, tfStr, opts);
            if (Array.isArray(direct) && direct.length) return direct;
          } catch {}
        }
        throw new DataUnavailableError({ reason: 'unsupported-timeframe', symbol: ticker, timeframe: tfStr, finest: '1', default: '15' });
      }

      const limit = opts.limit || 260;
      const mMatch = /^(\d+)M$/.exec(tfStr);
      if (mMatch) {
        const mult = Math.max(1, parseInt(mMatch[1], 10));
        const baseTf = baseTfs.has('M') ? 'M' : 'D';
        const factor = baseTf === 'M' ? mult : mult * 22;
        const srcLimit = providerId === 'coinbase' && baseTf === 'D' ? Math.min(1800, limit * factor + factor) : Math.min(250_000, limit * factor + factor);
        const srcBars = await fetchPagedBase(ticker, baseTf, opts, srcLimit);
        return aggregateCalendarMonths(srcBars, mult).slice(-limit);
      }
      const wMatch = /^(\d+)W$/i.exec(tfStr);
      if (wMatch) {
        const mult = Math.max(1, parseInt(wMatch[1], 10));
        const baseTf = baseTfs.has('W') ? 'W' : 'D';
        const factor = baseTf === 'W' ? mult : mult * 7;
        const srcLimit = providerId === 'coinbase' && baseTf === 'D' ? Math.min(1800, limit * factor + factor) : Math.min(250_000, limit * factor + factor);
        const srcBars = await fetchPagedBase(ticker, baseTf, opts, srcLimit);
        return aggregateBarsToMs(srcBars, ms, ticker).slice(-limit);
      }

      const mins = Math.max(2, Math.round(ms / 60_000));
      if (mins >= 43200 && mins % 43200 === 0) {
        const mult = mins / 43200;
        const baseTf = baseTfs.has('M') ? 'M' : 'D';
        const factor = baseTf === 'M' ? mult : mult * 22;
        const srcLimit = providerId === 'coinbase' && baseTf === 'D' ? Math.min(1800, limit * factor + factor) : Math.min(250_000, limit * factor + factor);
        const srcBars = await fetchPagedBase(ticker, baseTf, opts, srcLimit);
        return aggregateCalendarMonths(srcBars, mult).slice(-limit);
      }
      if (mins >= 10080 && mins % 10080 === 0) {
        const mult = mins / 10080;
        const baseTf = baseTfs.has('W') ? 'W' : 'D';
        const factor = baseTf === 'W' ? mult : mult * 7;
        const srcLimit = providerId === 'coinbase' && baseTf === 'D' ? Math.min(1800, limit * factor + factor) : Math.min(250_000, limit * factor + factor);
        const srcBars = await fetchPagedBase(ticker, baseTf, opts, srcLimit);
        return aggregateBarsToMs(srcBars, mult * 7 * 86_400_000, ticker).slice(-limit);
      }
      let baseTf = '1';
      if (mins % 1440 === 0 && baseTfs.has('D')) baseTf = 'D';
      else if (mins % 240 === 0 && baseTfs.has('240')) baseTf = '240';
      else if (mins % 60 === 0 && baseTfs.has('60')) baseTf = '60';
      else if (mins % 30 === 0 && baseTfs.has('30')) baseTf = '30';
      else if (mins % 15 === 0 && baseTfs.has('15')) baseTf = '15';
      else if (mins % 5 === 0 && baseTfs.has('5')) baseTf = '5';
      else if (mins % 3 === 0 && baseTfs.has('3')) baseTf = '3';
      else if (mins % 2 === 0 && baseTfs.has('2')) baseTf = '2';
      const baseMs = timeframeToMs(baseTf);
      const ratio = Math.max(1, Math.round(ms / baseMs));
      const effLimit = Math.min(limit, 25_000);
      const mBars = await fetchPagedBase(ticker, baseTf, opts, Math.min(250_000, effLimit * ratio + ratio));
      return aggregateBarsToMs(mBars, ms, ticker).slice(-limit);
    }

    // Support backward chunk pagination when single-request providers (e.g. Hyperliquid 5000 cap) receive >3500 bars
    const limit = opts.limit;
    if (limit != null && limit > 3500 && opts.from == null) {
      return fetchPagedBase(ticker, tfStr, opts, limit);
    }

    return fetchBaseWithRetry(ticker, tfStr, opts);
  };

  const getBars = async (ticker, timeframe, opts = {}) => {
    const tfStr = parseCustomTimeframe(timeframe)?.canonical || String(timeframe ?? '60').trim();
    const stepMs = timeframeToMs(tfStr);
    const res = alignSeriesBars(await getBarsRaw(ticker, tfStr, opts), stepMs, ticker);
    if (res.length && ((opts.to == null && opts.from == null) || res[res.length - 1].time >= Date.now() - Math.max(stepMs * 4, 300_000))) {
      recordLiveTail(providerId, ticker, tfStr, res);
    }
    return res;
  };

  return {
    ...base,
    info() {
      const i = base.info();
      const extra = loadCustomTimeframes();
      return {
        ...i,
        supportedTimeframes: [...new Set([...(i.supportedTimeframes || []), ...extra, '1', '2', '3', '5', '15', '30', '60', '240', 'D', 'W', 'M'])],
      };
    },
    async listSymbols() {
      return base.listSymbols ? base.listSymbols() : [];
    },
    async getSymbolInfo(ticker) {
      return base.getSymbolInfo ? base.getSymbolInfo(ticker) : null;
    },
    ...(typeof base.getCalendar === 'function'
      ? {
          getCalendar(ticker, opts) {
            return base.getCalendar(ticker, opts);
          },
        }
      : {}),
    resolveSymbolIcon(descriptor) {
      return buildSymbolIconDataUri(descriptor);
    },
    getBars,
    getBarsProgressive(ticker, timeframe, range, onBatch, opts) {
      return streamBarsProgressive(getBars, ticker, timeframe, range, onBatch, opts, providerId);
    },
    subscribe(ticker, timeframe, onBar) {
      const tfStr = String(timeframe ?? '60').trim();
      const emit = createLiveContinuityEmitter(tfStr, () => getLiveTail(providerId, ticker, tfStr), (bar) => {
        recordLiveTail(providerId, ticker, tfStr, [bar]);
        onBar(bar);
      }, ticker);
      const baseTfs = new Set([...(base.info?.().supportedTimeframes || []), '1', '5', '15', '30', '60', '240', 'D', 'W', 'M']);
      const hasServerCustom = SERVER_CUSTOM_TF_PROVIDERS.has(providerId);
      if (!hasServerCustom && !baseTfs.has(tfStr) && base.subscribe) {
        const ms = timeframeToMs(tfStr);
        const mMatch = /^(\d+)M$/.exec(tfStr);
        const subTf = ms < 60_000 ? tfStr : '1';
        let cur = null;
        return base.subscribe(ticker, subTf, (b) => {
          let nowBucket;
          if (mMatch) {
            const mult = Math.max(1, parseInt(mMatch[1], 10));
            const d = new Date(b.time);
            nowBucket = Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / mult) * mult, 1);
          } else {
            nowBucket = computeTvBarBucket(b.time, ms, ms >= 60_000 && ms < 86_400_000 && 86_400_000 % ms !== 0, ticker);
          }
          if (!cur) {
            const tail = getLiveTail(providerId, ticker, tfStr);
            if (tail && tail.time === nowBucket) cur = { ...tail };
          }
          const bOpen = Number.isFinite(b.open) ? b.open : b.close;
          const bHigh = Number.isFinite(b.high) ? Math.max(b.high, bOpen, b.close) : Math.max(bOpen, b.close);
          const bLow = Number.isFinite(b.low) ? Math.min(b.low, bOpen, b.close) : Math.min(bOpen, b.close);
          if (!cur || cur.time < nowBucket) {
            const open = cur && isContiguousSessionBar(cur.time, nowBucket, ms, ticker)
              ? cur.close
              : bOpen;
            cur = normalizeAuthenticBar({ time: nowBucket, open, high: bHigh, low: bLow, close: b.close, volume: b.volume ?? 0 });
          } else if (cur.time === nowBucket) {
            cur.high = Math.max(cur.high, bHigh);
            cur.low = Math.min(cur.low, bLow);
            cur.close = b.close;
            cur.volume = (cur.volume ?? 0) + (b.volume ?? 0);
          } else {
            return;
          }
          emit({ ...cur });
        });
      }
      return base.subscribe ? base.subscribe(ticker, tfStr, emit) : () => {};
    },
  };
}

const SYMBOL_ICON_CACHE = new Map();

const FX_ICON_PALETTE = {
  EUR: { bg: '#003399', fg: '#FFCC00', code: 'EU' },
  USD: { bg: '#1E3A8A', fg: '#FFFFFF', code: 'US' },
  GBP: { bg: '#991B1B', fg: '#FFFFFF', code: 'UK' },
  JPY: { bg: '#FFFFFF', fg: '#BC002D', code: 'JP' },
  AUD: { bg: '#0F172A', fg: '#38BDF8', code: 'AU' },
  CAD: { bg: '#DC2626', fg: '#FFFFFF', code: 'CA' },
  CHF: { bg: '#B91C1C', fg: '#FFFFFF', code: 'CH' },
  NZD: { bg: '#1E293B', fg: '#F8FAFC', code: 'NZ' },
  INR: { bg: '#15803D', fg: '#FF9933', code: 'IN' },
};

const EQUITY_ICON_PALETTE = {
  RELIANCE: { bg: '#1D4ED8', label: 'R' },
  TCS: { bg: '#0284C7', label: 'TCS' },
  HDFCBANK: { bg: '#1E3A8A', label: 'HB' },
  ICICIBANK: { bg: '#C2410C', label: 'IC' },
  SBIN: { bg: '#0369A1', label: 'SBI' },
  INFY: { bg: '#0EA5E9', label: 'IN' },
  BHARTIARTL: { bg: '#DC2626', label: 'AT' },
  TSLA: { bg: '#DC2626', label: 'T' },
  NVDA: { bg: '#16A34A', label: 'NV' },
  AAPL: { bg: '#1F2937', label: 'AA' },
  MSFT: { bg: '#2563EB', label: 'MS' },
  AMZN: { bg: '#D97706', label: 'AM' },
  GOOG: { bg: '#2563EB', label: 'G' },
  META: { bg: '#2563EB', label: 'M' },
};

function encodeSvgDataUri(innerSvg) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${innerSvg}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function buildSymbolIconDataUri(descriptor) {
  const raw = typeof descriptor === 'string' ? descriptor : (descriptor?.ticker || descriptor?.symbol || '');
  const clean = (raw.includes(':') ? raw.split(':').pop() : raw).toUpperCase().replace(/[^A-Z0-9.-]/g, '');
  if (!clean) return undefined;
  if (SYMBOL_ICON_CACHE.has(clean)) return SYMBOL_ICON_CACHE.get(clean);

  let inner;
  if (/^(XAU|GOLD|PAXG)/.test(clean)) {
    inner = `<circle cx="16" cy="16" r="15" fill="#F59E0B"/><g stroke="#FFFFFF" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="13.5" r="5"/><path d="M18.09 10.37A6 6 0 1 1 10.34 18"/><path d="M13 12v3"/><path d="M19 16v3"/></g>`;
  } else if (/^(XAG|SILVER)/.test(clean)) {
    inner = `<circle cx="16" cy="16" r="15" fill="#64748B"/><circle cx="16" cy="16" r="6" fill="none" stroke="#FFFFFF" stroke-width="2.2"/>`;
  } else if (/^(XTI|XBR|USOIL|UKOIL|WTI|BRENT)/.test(clean)) {
    inner = `<circle cx="16" cy="16" r="15" fill="#92400E"/><path d="M16 7.5s5.5 6.3 5.5 10.1a5.5 5.5 0 1 1-11 0C10.5 13.8 16 7.5 16 7.5Z" fill="none" stroke="#FEF3C7" stroke-width="2"/>`;
  } else if (/BANKNIFTY/.test(clean)) {
    inner = `<circle cx="16" cy="16" r="15" fill="#1E3A8A"/><g stroke="#FFFFFF" stroke-width="1.9" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="9" y1="22.5" x2="23" y2="22.5"/><line x1="11.5" y1="19" x2="11.5" y2="14.5"/><line x1="14.5" y1="19" x2="14.5" y2="14.5"/><line x1="17.5" y1="19" x2="17.5" y2="14.5"/><line x1="20.5" y1="19" x2="20.5" y2="14.5"/><polygon points="16 8.5 23 12.2 9 12.2" fill="#FFFFFF" stroke="none"/></g>`;
  } else if (/NIFTY|SENSEX/.test(clean)) {
    const lbl = /SENSEX/.test(clean) ? 'SE' : /FIN/.test(clean) ? 'FN' : '50';
    inner = `<circle cx="16" cy="16" r="15" fill="#1E3A8A"/><text x="16" y="20" text-anchor="middle" fill="#FFFFFF" font-family="ui-monospace,SFMono-Regular,Menlo,sans-serif" font-weight="700" font-size="11.5">${lbl}</text>`;
  } else if (/VIX/.test(clean)) {
    inner = `<circle cx="16" cy="16" r="15" fill="#BE123C"/><polyline points="7 16 11 16 13.5 10 18.5 22 21 16 25 16" fill="none" stroke="#FFFFFF" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>`;
  } else if (/^BTC/.test(clean)) {
    inner = `<circle cx="16" cy="16" r="15" fill="#F7931A"/><text x="16" y="21.5" text-anchor="middle" fill="#FFFFFF" font-family="Inter,Arial,sans-serif" font-weight="800" font-size="17">₿</text>`;
  } else if (/^ETH/.test(clean)) {
    inner = `<circle cx="16" cy="16" r="15" fill="#627EEA"/><path d="M16 6.5L10 16.2L16 19.8L22 16.2L16 6.5ZM16 21.1L10 17.6L16 25.5L22 17.6L16 21.1Z" fill="#FFFFFF"/>`;
  } else if (/^SOL/.test(clean)) {
    inner = `<circle cx="16" cy="16" r="14.5" fill="#111827" stroke="#34D399" stroke-opacity="0.55" stroke-width="1.2"/><text x="16" y="19.5" text-anchor="middle" fill="#14F195" font-family="ui-monospace,SFMono-Regular,Menlo,sans-serif" font-weight="700" font-size="10">SOL</text>`;
  } else {
    const cleanFx = clean.replace(/[^A-Z]/g, '');
    const fxA = cleanFx.length === 6 ? FX_ICON_PALETTE[cleanFx.slice(0, 3)] : null;
    const fxB = cleanFx.length === 6 ? FX_ICON_PALETTE[cleanFx.slice(3, 6)] : null;
    if (fxA && fxB) {
      inner = `<g><circle cx="11" cy="11.5" r="9.5" fill="${fxA.bg}" stroke="#09090B" stroke-opacity="0.35" stroke-width="1.2"/><text x="11" y="14.2" text-anchor="middle" fill="${fxA.fg}" font-family="ui-monospace,SFMono-Regular,Menlo,sans-serif" font-weight="700" font-size="8.2">${fxA.code}</text><circle cx="21" cy="20.5" r="9.5" fill="${fxB.bg}" stroke="#09090B" stroke-opacity="0.35" stroke-width="1.2"/><text x="21" y="23.2" text-anchor="middle" fill="${fxB.fg}" font-family="ui-monospace,SFMono-Regular,Menlo,sans-serif" font-weight="700" font-size="8.2">${fxB.code}</text></g>`;
    } else if (/^(NAS100|USTEC|US100|NDX)/.test(clean)) {
      inner = `<circle cx="16" cy="16" r="15" fill="#2563EB"/><text x="16" y="19.5" text-anchor="middle" fill="#FFFFFF" font-family="ui-monospace,SFMono-Regular,Menlo,sans-serif" font-weight="700" font-size="10">100</text>`;
    } else if (/^(US500|SPX|SP500)/.test(clean)) {
      inner = `<circle cx="16" cy="16" r="15" fill="#DC2626"/><text x="16" y="19.5" text-anchor="middle" fill="#FFFFFF" font-family="ui-monospace,SFMono-Regular,Menlo,sans-serif" font-weight="700" font-size="10">500</text>`;
    } else if (/^(US30|DJ30|WS30)/.test(clean)) {
      inner = `<circle cx="16" cy="16" r="15" fill="#0F766E"/><text x="16" y="19.8" text-anchor="middle" fill="#FFFFFF" font-family="ui-monospace,SFMono-Regular,Menlo,sans-serif" font-weight="700" font-size="11.5">30</text>`;
    } else if (/^(GER40|DE40|DE30)/.test(clean)) {
      inner = `<circle cx="16" cy="16" r="15" fill="#334155"/><text x="16" y="19.8" text-anchor="middle" fill="#FCD34D" font-family="ui-monospace,SFMono-Regular,Menlo,sans-serif" font-weight="700" font-size="11.5">40</text>`;
    } else if (EQUITY_ICON_PALETTE[clean]) {
      const eq = EQUITY_ICON_PALETTE[clean];
      const fsz = eq.label.length > 2 ? 9.5 : 11.5;
      inner = `<circle cx="16" cy="16" r="15" fill="${eq.bg}"/><text x="16" y="19.8" text-anchor="middle" fill="#FFFFFF" font-family="ui-monospace,SFMono-Regular,Menlo,sans-serif" font-weight="700" font-size="${fsz}">${eq.label}</text>`;
    } else {
      const short = clean.replace(/(USDT|USD|PERP|\.NS)$/g, '').slice(0, 2) || clean.slice(0, 2) || '?';
      const palette = ['#2563EB', '#0D9488', '#7C3AED', '#DB2777', '#D97706', '#059669'];
      const hash = short.charCodeAt(0) + (short.charCodeAt(1) || 0);
      const bg = palette[hash % palette.length];
      inner = `<circle cx="16" cy="16" r="15" fill="${bg}"/><text x="16" y="19.8" text-anchor="middle" fill="#FFFFFF" font-family="ui-monospace,SFMono-Regular,Menlo,sans-serif" font-weight="700" font-size="11.5">${short}</text>`;
    }
  }
  const uri = encodeSvgDataUri(inner);
  SYMBOL_ICON_CACHE.set(clean, uri);
  return uri;
}

function wrapFactory(entry, wrapFn) {
  if (!entry) return entry;
  if (typeof entry !== 'function') return wrapFn(entry);
  let singleton = null;
  return () => singleton || (singleton = wrapFn(entry()));
}

export function enhanceWorkspaceProviders(providersMap) {
  const out = { ...providersMap };
  if (out.binance) out.binance = wrapFactory(out.binance, wrapBinanceProvider);
  if (out.kraken) out.kraken = wrapFactory(out.kraken, (b) => wrapGenericSubMinuteOrCustom(b, 'kraken'));
  if (out.hyperliquid) out.hyperliquid = wrapFactory(out.hyperliquid, (b) => wrapGenericSubMinuteOrCustom(b, 'hyperliquid'));
  if (out.coinbase) out.coinbase = wrapFactory(out.coinbase, (b) => wrapGenericSubMinuteOrCustom(b, 'coinbase'));
  if (out.pepperstone) out.pepperstone = wrapFactory(out.pepperstone, (b) => wrapGenericSubMinuteOrCustom(b, 'pepperstone'));
  if (out.icmarkets) out.icmarkets = wrapFactory(out.icmarkets, (b) => wrapGenericSubMinuteOrCustom(b, 'icmarkets'));
  if (out.blackbull) out.blackbull = wrapFactory(out.blackbull, (b) => wrapGenericSubMinuteOrCustom(b, 'blackbull'));
  if (out.india) out.india = wrapFactory(out.india, (b) => wrapGenericSubMinuteOrCustom(b, 'india'));
  delete out.exness;
  delete out.oanda;
  delete out.sample;
  return out;
}

export function installCustomTimeframeMenuHook(hostEl, { getWorkspace, onApplyCustomTf }) {
  const attachToMenu = (menuEl) => {
    if (!menuEl) return;
    // Detect timeframe dropdown reliably by exact menuitem labels (textContent on siblings concatenates without spaces!)
    const itemTexts = [...menuEl.querySelectorAll('[role="menuitem"], [role="menuitemradio"], .vela-menu-item, button')]
      .map((el) => el.textContent?.trim());
    if (!(itemTexts.includes('15m') && itemTexts.includes('1h'))) return;
    menuEl.classList.add('nc-tf-menu-fixed');
    if (menuEl.querySelector('.nc-tf-custom-bar')) return;

    const wrap = document.createElement('div');
    wrap.className = 'nc-tf-custom-bar';
    wrap.innerHTML = `
      <div class="nc-tf-custom-title">Custom Timeframe (1s+)</div>
      <div class="nc-tf-custom-chips" data-ct-chips></div>
      <form class="nc-tf-custom-form" data-ct-form>
        <input type="number" min="1" max="999" value="1" class="tp-input nc-tf-custom-num" data-ct-num aria-label="Interval number">
        <select class="tp-select nc-tf-custom-unit" data-ct-unit aria-label="Interval unit">
          <option value="s">Seconds</option>
          <option value="m" selected>Minutes</option>
          <option value="h">Hours</option>
          <option value="d">Days</option>
          <option value="w">Weeks</option>
          <option value="M">Months</option>
        </select>
        <button type="submit" class="tp-btn tp-btn-primary" style="padding:4px 9px;font-size:11.5px;">Add</button>
      </form>
    `;

    const chipsEl = wrap.querySelector('[data-ct-chips]');
    const renderChips = () => {
      const list = loadCustomTimeframes();
      chipsEl.innerHTML = list.map((tf) => {
        const parsed = parseCustomTimeframe(tf);
        const lbl = parsed?.label || tf;
        return `<button type="button" class="nc-tf-custom-chip" data-ct-apply="${tf}">${lbl}</button>`;
      }).join('');
    };
    renderChips();

    wrap.addEventListener('pointerdown', (e) => e.stopPropagation());
    wrap.addEventListener('keydown', (e) => e.stopPropagation());
    wrap.addEventListener('click', (e) => {
      e.stopPropagation();
      const chip = e.target.closest('[data-ct-apply]');
      if (!chip) return;
      const tf = chip.dataset.ctApply;
      onApplyCustomTf?.(tf);
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    wrap.querySelector('[data-ct-form]').addEventListener('submit', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const n = Math.max(1, parseInt(wrap.querySelector('[data-ct-num]').value || '1', 10));
      const u = wrap.querySelector('[data-ct-unit]').value || 'm';
      const parsed = parseCustomTimeframe(`${n}${u}`);
      if (!parsed) return;
      const list = loadCustomTimeframes();
      if (!list.includes(parsed.canonical)) {
        list.push(parsed.canonical);
        saveCustomTimeframes(list);
      }
      renderChips();
      onApplyCustomTf?.(parsed.canonical);
      showToast(`Applied custom timeframe ${parsed.label}`, 'success', 1600);
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    menuEl.appendChild(wrap);
  };

  const scanMenus = () => {
    for (const m of document.querySelectorAll('[data-slot~="dropdown-menu-content"], .vela-menu, [role="menu"]')) {
      attachToMenu(m);
    }
  };
  let menuRaf = 0;
  const MENU_SEL = '[data-slot~="dropdown-menu-content"], .vela-menu, [role="menu"]';
  const scheduleScanMenus = (mutations) => {
    if (Array.isArray(mutations)) {
      let relevant = false;
      for (const m of mutations) {
        if (m.target instanceof Element && m.target.closest?.('[data-cell-id], .vela-sl, .nc-alert-layer')) {
          continue;
        }
        if (m.type === 'attributes') {
          if (m.target instanceof Element && (m.target.matches(MENU_SEL) || m.target.closest?.(MENU_SEL))) {
            relevant = true;
            break;
          }
          continue;
        }
        if (m.target instanceof Element && m.target.closest?.(MENU_SEL)) {
          relevant = true;
          break;
        }
        for (const n of m.addedNodes) {
          if (n instanceof Element && n.tagName !== 'SPAN' && n.tagName !== 'CANVAS' && (n.matches(MENU_SEL) || n.querySelector?.(MENU_SEL))) {
            relevant = true;
            break;
          }
        }
        if (relevant) break;
      }
      if (!relevant) return;
    }
    if (!menuRaf) {
      menuRaf = window.requestAnimationFrame(() => {
        menuRaf = 0;
        scanMenus();
      });
    }
  };
  const mo = new MutationObserver(scheduleScanMenus);
  let moStopTimer = 0;
  const startMenuWatch = () => {
    if (moStopTimer) clearTimeout(moStopTimer);
    else mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state', 'hidden'] });
    moStopTimer = setTimeout(() => {
      moStopTimer = 0;
      mo.disconnect();
    }, 1500);
  };
  const onDocClick = (e) => {
    if (e.target.closest('.vela-widget-tf-caret, .vela-widget-tf, [data-action-id="timeframes"]')) {
      startMenuWatch();
      queueMicrotask(scanMenus);
      requestAnimationFrame(scanMenus);
      setTimeout(scanMenus, 20);
      setTimeout(scanMenus, 60);
    }
  };
  document.addEventListener('pointerdown', onDocClick, true);
  document.addEventListener('click', onDocClick, true);
  scanMenus();
  return () => {
    if (menuRaf) window.cancelAnimationFrame(menuRaf);
    if (moStopTimer) clearTimeout(moStopTimer);
    mo.disconnect();
    document.removeEventListener('pointerdown', onDocClick, true);
    document.removeEventListener('click', onDocClick, true);
  };
}
