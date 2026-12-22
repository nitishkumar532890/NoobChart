import { computeSessionBarBucket, isContiguousSessionBar, resolveSymbolSession } from './market-sessions.js';

export function missedCtraderTradingMs(prevMs, nextMs) {
  if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs) || nextMs <= prevMs) return 0;
  let t = prevMs;
  const cap = Math.min(nextMs, prevMs + 14 * 86_400_000);
  const STEP = 15 * 60_000;
  let missed = 0;
  while (t < cap) {
    const chunkEnd = Math.min(cap, t + STEP);
    const d = new Date(t);
    const dow = d.getUTCDay();
    const mod = d.getUTCHours() * 60 + d.getUTCMinutes();
    const isWknd = (dow === 5 && mod >= 21 * 60 + 45) || dow === 6 || (dow === 0 && mod < 23 * 60);
    const isRoll = dow >= 1 && dow <= 4 && mod >= 21 * 60 + 45 && mod < 23 * 60 + 5;
    if (!isWknd && !isRoll) missed += chunkEnd - t;
    t = chunkEnd;
  }
  return missed;
}

export function normalizeBrokerBars(bars) {
  if (!Array.isArray(bars) || !bars.length) return [];
  const byTime = new Map();
  for (const b of bars) {
    if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.open) || !Number.isFinite(b.close)) continue;
    const hi = Number.isFinite(b.high) ? Math.max(b.high, b.open, b.close) : Math.max(b.open, b.close);
    const lo = Number.isFinite(b.low) ? Math.min(b.low, b.open, b.close) : Math.min(b.open, b.close);
    byTime.set(b.time, hi === b.high && lo === b.low ? b : { ...b, high: hi, low: lo });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

export function fxMonthKey(utcMs) {
  const d = new Date(utcMs + 4 * 3_600_000);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
}

export function foldMonthBars(rows, ticker) {
  if (!Array.isArray(rows) || !rows.length) return null;
  let high = -Infinity;
  let low = Infinity;
  let volume = 0;
  for (const r of rows) {
    if (r.high > high) high = r.high;
    if (r.low < low) low = r.low;
    volume += Number(r.volume || 0);
  }
  const time = computeSessionBarBucket(rows[0].time, 30 * 86_400_000, ticker, 'fx_1700');
  return {
    time,
    open: rows[0].open,
    high: Math.max(high, rows[0].open, rows[rows.length - 1].close),
    low: Math.min(low, rows[0].open, rows[rows.length - 1].close),
    close: rows[rows.length - 1].close,
    volume,
  };
}

const monthlyRepairCache = new Map();

export async function repairCtraderMonthlyGaps(brokerKey, ticker, bars, fetchSubBars) {
  const clean = normalizeBrokerBars(bars);
  if (clean.length < 2 || typeof fetchSubBars !== 'function') return clean;
  const byKey = new Map();
  for (const b of clean) byKey.set(fxMonthKey(b.time), b);
  const keys = [...byKey.keys()].sort((a, b) => a - b);
  const missing = [];
  for (let i = 1; i < keys.length; i++) {
    if (keys[i] - keys[i - 1] > 1) {
      for (let k = keys[i - 1] + 1; k < keys[i]; k++) missing.push(k);
    }
  }
  if (!missing.length) return clean;
  const cKey = `${brokerKey}:${String(ticker).toUpperCase()}`;
  const cached = monthlyRepairCache.get(cKey);
  if (cached && Date.now() - cached.at < 600_000) {
    let changed = false;
    for (const k of missing) {
      const rep = cached.map.get(k);
      if (rep && !byKey.has(k)) { byKey.set(k, rep); changed = true; }
    }
    return changed ? [...byKey.values()].sort((a, b) => a.time - b.time) : clean;
  }
  const repaired = new Map();
  try {
    // One single D1 call (limit=3500) covers ~13.5 years of exact original broker sessions.
    const d1 = normalizeBrokerBars(await fetchSubBars('D', null, null, 3500));
    const groupedD1 = new Map();
    for (const r of d1) {
      const k = fxMonthKey(r.time);
      let list = groupedD1.get(k);
      if (!list) { list = []; groupedD1.set(k, list); }
      list.push(r);
    }
    for (const k of missing) {
      const rows = groupedD1.get(k);
      if (rows?.length >= 10) {
        const folded = foldMonthBars(rows, ticker);
        if (folded) { byKey.set(k, folded); repaired.set(k, folded); }
      }
    }
    // For up to 3 recent months still missing after D1 (e.g. BlackBull USOIL 2026-02),
    // fall back to exact original H4 bars for that month window only.
    const stillMissing = missing.filter((k) => !byKey.has(k) && Math.floor(k / 12) >= 2018).slice(-3);
    if (stillMissing.length) {
      await Promise.all(stillMissing.map(async (k) => {
        const y = Math.floor(k / 12);
        const m = k % 12;
        const from = Date.UTC(y, m, 1) - 2 * 86_400_000;
        const to = Date.UTC(y, m + 1, 1) + 2 * 86_400_000;
        const h4 = normalizeBrokerBars(await fetchSubBars('240', from, to, 280).catch(() => []));
        const rows = h4.filter((r) => fxMonthKey(r.time) === k);
        if (rows.length >= 20) {
          const folded = foldMonthBars(rows, ticker);
          if (folded) { byKey.set(k, folded); repaired.set(k, folded); }
        }
      }));
    }
  } catch {}
  if (monthlyRepairCache.size > 64) monthlyRepairCache.delete(monthlyRepairCache.keys().next().value);
  monthlyRepairCache.set(cKey, { at: Date.now(), map: repaired });
  return [...byKey.values()].sort((a, b) => a.time - b.time);
}

export function shouldBlockIntradaySseGap(prevBar, bucketMs, intervalMs, ticker, hintedType = '') {
  if (!prevBar || !Number.isFinite(prevBar.time) || !Number.isFinite(bucketMs) || intervalMs >= 86_400_000) {
    return false;
  }
  const isCrypto = resolveSymbolSession(ticker, hintedType).schedule === 'crypto_24x7';
  const missed = isCrypto ? (bucketMs - prevBar.time) : missedCtraderTradingMs(prevBar.time, bucketMs);
  return missed > Math.max(intervalMs * 4, 15 * 60_000);
}

export function canSnapCtraderOpen(prevBar, bucketMs, intervalMs, ticker, bucketType) {
  return Boolean(
    prevBar &&
    Number.isFinite(prevBar.close) &&
    isContiguousSessionBar(prevBar.time, bucketMs, intervalMs, ticker, bucketType)
  );
}
