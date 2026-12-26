// Shared, host-agnostic FXCM bar canonicalizer & stale-tail self-healer.
// Used identically across mac-engine / fxcm-feed / history-store / any future VPS host
// (Altare, Azure, Hetzner, Railway, Fly, local Mac) so moving hosts never reintroduces
// corrupted FXCM Demo candles, flat echo stubs (e.g. USOIL 81.850), or truncated tails.

export const TF_MINUTES = Object.freeze({
  '1': 1, '2': 2, '3': 3, '5': 5, '15': 15, '30': 30,
  '60': 60, '120': 120, '240': 240,
  D: 1440, W: 10080, M: 43200,
});

export const LOWER_HEAL_TF = Object.freeze({
  '2': '1',
  '3': '1',
  '5': '1',
  '15': '5',
  '30': '15',
  '60': '15',
  '120': '60',
  '240': '60',
});

// Ordered fallback chain so even if the immediate lower TF is transiently stale
// (e.g. both USOIL 60m/30m AND 15m stuck at Fri Dec 18), healing cascades cleanly to 5m/1m.
export const LOWER_HEAL_CHAIN = Object.freeze({
  '2': Object.freeze(['1']),
  '3': Object.freeze(['1']),
  '5': Object.freeze(['1']),
  '15': Object.freeze(['5', '1']),
  '30': Object.freeze(['15', '5', '1']),
  '60': Object.freeze(['15', '5', '1']),
  '120': Object.freeze(['60', '15', '5']),
  '240': Object.freeze(['60', '15', '5']),
});

export function isEquitySymbol(symbol = '') {
  return /\.(US|EXT|DE|FR|UK|AU|HK|IT|ES|NL|CH|CA)$/i.test(String(symbol || ''));
}

export function tfStepMs(tf) {
  const mins = TF_MINUTES[String(tf || '15')] || Number(tf) || 15;
  return mins * 60_000;
}

export function isCryptoSymbol(symbol = '') {
  return /^(BTC|ETH|LTC|SOL|XRP|BCH|ADA|DOT|LINK|AVAX|DOGE|BNB|UNI|XLM|MATIC)/i.test(String(symbol || ''));
}

export function isFlatZeroVolBar(b) {
  return Boolean(
    b &&
    Number(b.volume || 0) === 0 &&
    Number.isFinite(b.open) &&
    Number.isFinite(b.high) &&
    Number.isFinite(b.low) &&
    Number.isFinite(b.close) &&
    b.high === b.low &&
    b.open === b.close &&
    b.open === b.high
  );
}

export function isPhantomWeekendStub(b) {
  if (!isFlatZeroVolBar(b) || !Number.isFinite(b.time)) return false;
  const d = new Date(b.time);
  const dow = d.getUTCDay();
  const hr = d.getUTCHours();
  const min = d.getUTCMinutes();
  return (dow === 5 && hr >= 22) || dow === 6 || (dow === 0 && (hr < 21 || (hr === 21 && min < 55)));
}

export function isWeekendClosedUtc(ms = Date.now()) {
  const d = new Date(ms);
  const dow = d.getUTCDay();
  const hr = d.getUTCHours();
  const min = d.getUTCMinutes();
  return (dow === 5 && hr >= 22) || dow === 6 || (dow === 0 && (hr < 21 || (hr === 21 && min < 55)));
}

export function isCorruptedBar(b, tf = '', symbol = '', prev = null) {
  if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.open) || !Number.isFinite(b.high) || !Number.isFinite(b.low) || !Number.isFinite(b.close)) {
    return false;
  }
  if (Number(b.volume || 0) > 0) return false;
  const tfStr = String(tf || '');
  const isIntraday = !['D', 'W', 'M'].includes(tfStr);
  const isCrypto = isCryptoSymbol(symbol);
  const dow = new Date(b.time).getUTCDay();
  if (isIntraday && dow === 6) {
    const rngPct = b.high > 0 ? (b.high - b.low) / b.high : 0;
    if (!isCrypto || rngPct > 0.10) return true;
  }
  if (prev && Number.isFinite(prev.close) && prev.close > 0) {
    const openJump = Math.abs(b.open - prev.close) / prev.close;
    const closeSnap = Math.abs(b.close - prev.close) / prev.close;
    if ((b.open === b.low || b.open === b.high) && openJump > 0.25 && closeSnap < 0.05) return true;
    if (isIntraday && (b.open === b.low || b.open === b.high) && openJump > 0.20 && closeSnap < 0.03) return true;
    if (isFlatZeroVolBar(b) && Math.abs(b.close - prev.close) / prev.close > 0.20) return true;
    // Strip orphaned FXCM Demo echo stubs left after multi-month history jumps (e.g. NAS100/SPX500/US30 M
    // jumping from 2016-02 straight to a flat 2026-11-30 bar carrying the 2016-03 open price).
    if (tfStr === 'M' && isFlatZeroVolBar(b) && b.time - prev.time > 65 * 86_400_000) return true;
  }
  return false;
}

const DAY_MS = 86_400_000;
const NY_DTF = (() => {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
    });
  } catch { return null; }
})();
const nyOffsetCache = new Map();

function nyParts(ms) {
  let y = 0, m = 0, d = 0, h = 0;
  for (const p of NY_DTF.formatToParts(new Date(ms))) {
    if (p.type === 'year') y = +p.value;
    else if (p.type === 'month') m = +p.value;
    else if (p.type === 'day') d = +p.value;
    else if (p.type === 'hour') h = (+p.value) % 24;
  }
  return { y, m, d, h };
}

export function nyTradingMs(ms) {
  const hr = Math.floor(ms / 3_600_000);
  let offset = nyOffsetCache.get(hr);
  if (offset === undefined) {
    if (!NY_DTF) offset = 2 * 3_600_000;
    else {
      const { y, m, d, h } = nyParts(hr * 3_600_000);
      offset = Date.UTC(y, m - 1, d, h) - hr * 3_600_000 + 7 * 3_600_000;
    }
    if (nyOffsetCache.size > 512) nyOffsetCache.delete(nyOffsetCache.keys().next().value);
    nyOffsetCache.set(hr, offset);
  }
  return ms + offset;
}

export function nyTradingDayIndex(ms) {
  return Math.floor(nyTradingMs(ms) / DAY_MS);
}

export function nyTradingWeekIndex(ms) {
  // 1970-01-04 (Sun) is epoch day 3; aligns with FXCM Sat 17:00 NY (Sat 22:00 UTC EST / 21:00 EDT) weekly bars.
  return Math.floor((nyTradingDayIndex(ms) - 3) / 7);
}

export function nyTradingMonthIndex(ms) {
  const d = new Date(nyTradingMs(ms));
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
}

function nyTradingDayStartUtcMs(dayIdx) {
  const target = new Date(dayIdx * DAY_MS);
  const y = target.getUTCFullYear();
  const m = target.getUTCMonth() + 1;
  const d = target.getUTCDate();
  const prevEveUtc = Date.UTC(y, m - 1, d - 1, 17, 0, 0);
  if (!NY_DTF) return prevEveUtc + 5 * 3_600_000;
  const p = nyParts(prevEveUtc);
  let exact = prevEveUtc + (prevEveUtc - Date.UTC(p.y, p.m - 1, p.d, p.h));
  const p2 = nyParts(exact);
  const diff = prevEveUtc - Date.UTC(p2.y, p2.m - 1, p2.d, p2.h);
  if (diff) exact += diff;
  return exact;
}

export function nyTradingDayStartMs(dayIdx) {
  return nyTradingDayStartUtcMs(dayIdx);
}

export function nyTradingWeekStartMs(weekIdx) {
  return nyTradingDayStartUtcMs(weekIdx * 7 + 3);
}

// Memoized trading-day start for the 2H/4H grid. nyTradingDayStartUtcMs formats two dates per call,
// and the server buckets every tick and every stored 2H/4H row through fxcmBucketTime.
const nyDayStartCache = new Map();
function cachedNyTradingDayStartMs(dayIdx) {
  let start = nyDayStartCache.get(dayIdx);
  if (start === undefined) {
    start = nyTradingDayStartUtcMs(dayIdx);
    if (nyDayStartCache.size > 512) nyDayStartCache.delete(nyDayStartCache.keys().next().value);
    nyDayStartCache.set(dayIdx, start);
  }
  return start;
}

// Start time of the FXCM candle that contains `ms`. Shared by the Azure server (candle-db) and the
// Mac engine so live, healed and stored candles get the same timestamps as FXCM PriceHistoryAPI.
//   D, W, M:   New York 17:00 session calendar (moved unchanged from candle-db bucketTimeForTf).
//   120, 240:  New York 17:00 session grid: the trading-day start plus whole steps. 4H buckets
//              start at 22, 02, 06, 10, 14, 18 UTC in winter and 21, 01, 05, 09, 13, 17 UTC in
//              summer; 2H uses the same anchor. On the two weekend trading days that contain a US
//              DST change, the last bucket is cut short at the next trading-day start, so every
//              bucket start maps to itself.
//   1–60:      UTC grid, Math.floor(ms / step) * step (unchanged). Numeric custom minute
//              timeframes use the same UTC grid. Unknown timeframes return `ms`, as candle-db did.
export function fxcmBucketTime(ms, tf) {
  const tfStr = String(tf ?? '');
  if (tfStr === 'D') return nyTradingDayStartMs(nyTradingDayIndex(ms));
  if (tfStr === 'W') return nyTradingWeekStartMs(nyTradingWeekIndex(ms));
  if (tfStr === 'M') {
    const idx = nyTradingMonthIndex(ms);
    const y = Math.floor(idx / 12);
    const m = idx % 12;
    const prevLast = new Date(Date.UTC(y, m, 0));
    return nyTradingDayStartMs(Math.floor(prevLast.getTime() / 86_400_000) + 1);
  }
  const mins = Object.hasOwn(TF_MINUTES, tfStr) ? TF_MINUTES[tfStr] : Number(tfStr);
  if (!Number.isFinite(mins) || !(mins > 0)) return ms;
  const step = mins * 60_000;
  if ((tfStr === '120' || tfStr === '240') && Number.isFinite(ms)) {
    const dayStart = cachedNyTradingDayStartMs(nyTradingDayIndex(ms));
    return dayStart + Math.floor((ms - dayStart) / step) * step;
  }
  return Math.floor(ms / step) * step;
}

// Official FXCM PriceHistoryAPI bars always carry volume > 0. Bars built from live ticks (the
// server's forming bars and the client's live bars) carry volume 0 until FXCM confirms them.
// Equity CFDs are never provisional, so they keep today's handling (Requirement 3.8).
export function isProvisionalBar(b, symbol = '') {
  return !isEquitySymbol(symbol) && Number(b?.volume || 0) === 0;
}

// Whether `next` directly follows `prev` on `tf`, with the rule candle-db.onTick uses to roll a
// forming bar: intraday within two steps, D and W always, M on the next trading month. `next`
// must be strictly later than `prev`.
export function isContiguousBar(prev, next, tf) {
  if (!Number.isFinite(prev?.time) || !Number.isFinite(next?.time) || next.time <= prev.time) return false;
  const tfStr = String(tf ?? '');
  if (tfStr === 'D' || tfStr === 'W') return true;
  if (tfStr === 'M') return nyTradingMonthIndex(next.time) === nyTradingMonthIndex(prev.time) + 1;
  return next.time - prev.time <= 2 * tfStepMs(tfStr);
}

// The part of an open-ended (live) response that may be stored as confirmed history: every row
// before the first provisional row, never the last (forming) row. `end` is the cursor just before
// the first row left out (historyRanges page semantics). Equity symbols keep today's
// rows.slice(0, -1). `tf` is accepted so callers pass the same arguments as the other helpers;
// provisional status depends only on volume and symbol.
export function settledPrefix(rows, tf, symbol = '') {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return { rows: [], end: 0 };
  let n = list.length - 1;
  for (let i = 0; i < n; i++) {
    if (isProvisionalBar(list[i], symbol)) {
      n = i;
      break;
    }
  }
  return { rows: list.slice(0, n), end: list[n].time - 1 };
}

export function isGlobalFxHolidayDay(dayIdx) {
  const dt = new Date(dayIdx * DAY_MS);
  const m = dt.getUTCMonth() + 1;
  const d = dt.getUTCDate();
  return (m === 1 && d === 1) || (m === 12 && d === 25);
}

export function expectedLiveDayIndex(now = Date.now()) {
  const nyMs = nyTradingMs(now);
  let dIdx = Math.floor(nyMs / DAY_MS);
  const msIntoDay = nyMs - dIdx * DAY_MS;
  const dow = new Date(dIdx * DAY_MS).getUTCDay();
  // Allow 2h rollover grace after 17:00 NY (19:00 NY / 00:00 UTC) so CFD commodities/indices opening at 18:00 NY are not falsely flagged.
  if (dow === 6) dIdx -= 1;
  else if (dow === 0) dIdx -= 2;
  else if (msIntoDay < 2 * 3_600_000) dIdx -= dow === 1 ? 3 : 1;
  for (let i = 0; i < 6; i++) {
    const curDow = new Date(dIdx * DAY_MS).getUTCDay();
    if (curDow === 0 || curDow === 6 || isGlobalFxHolidayDay(dIdx)) dIdx -= 1;
    else break;
  }
  return dIdx;
}

export function expectedLiveWeekIndex(now = Date.now()) {
  const dIdx = expectedLiveDayIndex(now);
  return Math.floor((dIdx - 3) / 7);
}

export function expectedLiveMonthIndex(now = Date.now()) {
  const dt = new Date(expectedLiveDayIndex(now) * DAY_MS);
  return dt.getUTCFullYear() * 12 + dt.getUTCMonth();
}

export function medianClose(rows) {
  const vals = (Array.isArray(rows) ? rows : []).map((b) => b?.close).filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!vals.length) return 0;
  return vals[vals.length >> 1];
}

export function stripOutlierStubsAgainstRef(bars, refClose) {
  if (!Array.isArray(bars) || !bars.length || !(refClose > 0)) return bars;
  return bars.filter((b) => !(isFlatZeroVolBar(b) && Math.abs(b.close - refClose) / refClose > 0.20));
}

export function canonicalizeBars(rows, tf = '', symbol = '', { now = Date.now(), refPrice = 0, stripStaleFlatTail = true } = {}) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const tfStr = String(tf || '');
  const isIntraday = !['D', 'W', 'M'].includes(tfStr);
  const step = tfStepMs(tfStr);
  // FXCM never produces 2H/4H bars off the New York 17:00 grid. A priced volume-0 (tick-built) row
  // there, such as the server's old 4H 16:00 UTC forming bar, is dropped. Official rows, equity
  // CFDs and rows without prices (which no filter here judges) are kept as they are.
  const dropOffGrid = (tfStr === '120' || tfStr === '240') && !isEquitySymbol(symbol);
  const byTime = new Map();
  for (const row of rows) {
    if (!row || !Number.isFinite(row.time)) continue;
    if (Number.isFinite(row.open) && Number.isFinite(row.close)) {
      if (dropOffGrid && isProvisionalBar(row, symbol) && fxcmBucketTime(row.time, tfStr) !== row.time) continue;
      const ocMax = Math.max(row.open, row.close);
      const ocMin = Math.min(row.open, row.close);
      const high = Number.isFinite(row.high) ? Math.max(row.high, ocMax) : ocMax;
      const low = Number.isFinite(row.low) ? Math.min(row.low, ocMin) : ocMin;
      byTime.set(row.time, high === row.high && low === row.low ? row : { ...row, high, low });
    } else {
      byTime.set(row.time, row);
    }
  }
  const sorted = [...byTime.values()].sort((a, b) => a.time - b.time);
  const out = [];
  const poisonedCloses = new Set();
  for (const b of sorted) {
    if (isCorruptedBar(b, tfStr, symbol, out.at(-1) || null)) {
      if (Number.isFinite(b.close)) poisonedCloses.add(b.close);
      continue;
    }
    // Strip flat zero-volume echo stubs that inherit a just-dropped corrupted spike close
    // (e.g. FXCM USOIL 30m: Sat 45.98->81.85 dropped, leaving Mon 23:00 flat 81.85 echo!).
    if ((isIntraday || tfStr === 'D') && isFlatZeroVolBar(b) && poisonedCloses.has(b.close)) {
      continue;
    }
    poisonedCloses.clear();
    out.push(b);
  }
  while (out.length > 0 && isPhantomWeekendStub(out[out.length - 1])) {
    out.pop();
  }
  if (stripStaleFlatTail && isIntraday && !isEquitySymbol(symbol) && out.length > 1 && !isWeekendClosedUtc(now)) {
    while (out.length > 1 && isFlatZeroVolBar(out[out.length - 1]) && now - out[out.length - 1].time >= step * 2) {
      out.pop();
    }
  }
  if (refPrice > 0) {
    if (out.length <= 2) return stripOutlierStubsAgainstRef(out, refPrice);
    while (out.length > 0 && isFlatZeroVolBar(out[out.length - 1]) && Math.abs(out[out.length - 1].close - refPrice) / refPrice > 0.20) {
      out.pop();
    }
  }
  return out;
}

export function isLiveTailStale(bars, tf, now = Date.now(), symbol = '') {
  if (!Array.isArray(bars) || !bars.length) return false;
  const tfStr = String(tf || '');
  if (!Object.hasOwn(TF_MINUTES, tfStr)) return false;
  // Equities trade regular hours only; never synthesize overnight equity candles.
  if (isEquitySymbol(symbol)) return false;
  if (isWeekendClosedUtc(now)) return false;
  const last = bars[bars.length - 1];
  if (!last || !Number.isFinite(last.time)) return true;
  if (tfStr === 'W') return nyTradingWeekIndex(last.time) < expectedLiveWeekIndex(now);
  if (tfStr === 'D') return nyTradingDayIndex(last.time) < expectedLiveDayIndex(now);
  if (tfStr === 'M') return nyTradingMonthIndex(last.time) < expectedLiveMonthIndex(now);
  const step = tfStepMs(tfStr);
  return (now - last.time) >= Math.max(step * 2, 120_000);
}

// Counts approximate open FXCM weekday trading milliseconds between prevMs and nextMs,
// excluding weekend closure (Fri 21:45 -> Sun 23:00 UTC) and daily rollover break
// (21:45 -> 23:05 UTC). Used to block floating live tick candles across missing-history cliffs
// like USOIL 1m jumping directly from Fri Dec 18 21:44 (81.675) to Tue Dec 22 11:01 (82.594).
export function missedWeekdayTradingMs(prevMs, nextMs) {
  if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs) || nextMs <= prevMs) return 0;
  let t = prevMs;
  const cap = Math.min(nextMs, prevMs + 14 * 86_400_000);
  let missed = 0;
  const STEP = 15 * 60_000;
  while (t < cap) {
    const chunkEnd = Math.min(cap, t + STEP);
    const d = new Date(t);
    const dow = d.getUTCDay();
    const minOfDay = d.getUTCHours() * 60 + d.getUTCMinutes();
    const isWeekend = (dow === 5 && minOfDay >= 21 * 60 + 45) || dow === 6 || (dow === 0 && minOfDay < 23 * 60);
    const isRollover = dow >= 1 && dow <= 4 && minOfDay >= 21 * 60 + 45 && minOfDay < 23 * 60 + 5;
    if (!isWeekend && !isRollover) missed += chunkEnd - t;
    t = chunkEnd;
  }
  return missed;
}

export function hasMissingTradingGap(prevMs, nextMs, tf, symbol = '') {
  if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs) || nextMs <= prevMs) return false;
  const tfStr = String(tf || '');
  if (!Object.hasOwn(TF_MINUTES, tfStr) || ['D', 'W', 'M'].includes(tfStr)) return false;
  if (isEquitySymbol(symbol)) return false;
  const step = tfStepMs(tfStr);
  // Crypto trades weekends too, so raw delta above threshold is a missing cliff only for non-crypto via weekday count.
  const missed = isCryptoSymbol(symbol) ? (nextMs - prevMs) : missedWeekdayTradingMs(prevMs, nextMs);
  return missed > Math.max(step * 6, 30 * 60_000);
}

// History gap rule (P0 history gaps, design D1). Missing trading units strictly between two bars:
// New York trading days on 1m–4H, numeric custom minutes and D; trading weeks on W; trading
// months on M. Weekends, the 17:00 break, Jan 1 and Dec 25 never count; crypto CFDs count every
// calendar day. `connected` up to the suspect threshold, `suspect` below the hole threshold,
// `hole` at or above it. The server verifies suspect gaps with FXCM; the Mac and the chart cut
// only at holes. hasMissingTradingGap above stays the live-tail heal rule.
export const GAP_THRESHOLDS = Object.freeze({
  intraday: Object.freeze({ suspect: 2, hole: 10 }),
  D: Object.freeze({ suspect: 2, hole: 10 }),
  W: Object.freeze({ suspect: 1, hole: 2 }),
  M: Object.freeze({ suspect: 1, hole: 6 }),
});

// 'D', 'W', 'M', 'intraday' (native minute timeframes and numeric custom minutes) or '' when the
// timeframe is unknown.
function gapUnitOf(tf) {
  const tfStr = String(tf ?? '');
  if (tfStr === 'D' || tfStr === 'W' || tfStr === 'M') return tfStr;
  const mins = Object.hasOwn(TF_MINUTES, tfStr) ? TF_MINUTES[tfStr] : Number(tfStr);
  return tfStr !== '' && Number.isFinite(mins) && mins > 0 ? 'intraday' : '';
}

// Mon–Fri day indexes in [0, n) (epoch day 0 is a Thursday). Prefix counts for a partial week
// starting on Thursday: Thu, Fri count, Sat, Sun do not, Mon, Tue, Wed count.
const WEEKDAY_PREFIX = [0, 1, 2, 2, 2, 3, 4];
function weekdaysBefore(n) {
  const q = Math.floor(n / 7);
  return q * 5 + WEEKDAY_PREFIX[n - q * 7];
}

// Counted trading days with index in [lo, hi): every day for crypto CFDs, else Mon–Fri minus
// Jan 1 and Dec 25. Closed form over weeks, then one holiday check per year in range.
function tradingDaysBetween(lo, hi, crypto) {
  if (!(hi > lo)) return 0;
  if (crypto) return hi - lo;
  let n = weekdaysBefore(hi) - weekdaysBefore(lo);
  const y0 = new Date(lo * DAY_MS).getUTCFullYear();
  const y1 = new Date((hi - 1) * DAY_MS).getUTCFullYear();
  for (let y = y0; y <= y1; y++) {
    for (const d of [Date.UTC(y, 0, 1) / DAY_MS, Date.UTC(y, 11, 25) / DAY_MS]) {
      if (d < lo || d >= hi) continue;
      const dow = new Date(d * DAY_MS).getUTCDay();
      if (dow !== 0 && dow !== 6) n -= 1;
    }
  }
  return n;
}

export function missingTradingUnits(prevMs, nextMs, tf, symbol = '') {
  if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs) || nextMs <= prevMs) return 0;
  const unit = gapUnitOf(tf);
  if (unit === 'W') return Math.max(0, nyTradingWeekIndex(nextMs) - nyTradingWeekIndex(prevMs) - 1);
  if (unit === 'M') return Math.max(0, nyTradingMonthIndex(nextMs) - nyTradingMonthIndex(prevMs) - 1);
  if (!unit) return 0;
  return tradingDaysBetween(nyTradingDayIndex(prevMs) + 1, nyTradingDayIndex(nextMs), isCryptoSymbol(symbol));
}

export function classifyBarGap(prevMs, nextMs, tf, symbol = '') {
  if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs) || nextMs <= prevMs) return 'connected';
  const unit = gapUnitOf(tf);
  if (!unit) return 'connected';
  const t = GAP_THRESHOLDS[unit];
  const n = missingTradingUnits(prevMs, nextMs, tf, symbol);
  return n >= t.hole ? 'hole' : n >= t.suspect ? 'suspect' : 'connected';
}

// Era helpers (design section 1). They expect rows sorted by time. classifyBarGap returns
// `connected` for times that are not increasing or not finite, so bad input never cuts.
// The Mac engine and the chart cut only at `hole`; suspect gaps stay joined.

// Ascending rows split into eras at every `hole` between adjacent bars. [] for no rows.
export function splitAtHoles(rows, tf, symbol = '') {
  const list = Array.isArray(rows) ? rows : [];
  const eras = [];
  let start = 0;
  for (let i = 1; i < list.length; i++) {
    if (classifyBarGap(list[i - 1]?.time, list[i]?.time, tf, symbol) === 'hole') {
      eras.push(list.slice(start, i));
      start = i;
    }
  }
  if (list.length) eras.push(list.slice(start));
  return eras;
}

// The newest era of `rows`. When `end > 0` and the newest row does not connect to `end + 1`,
// `end` is lowered to the newest row's time. `gap` describes the first hole met walking back from
// the cursor: {gapFrom: newest bar time of the older side, gapBefore: first time of the kept era,
// or end + 1 when nothing connects to the cursor, cls: 'hole'}, else null. `rows` is the input
// array itself when nothing is cut.
export function connectedSuffix(rows, { end = 0, tf, symbol = '' } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return { rows: list, end, gap: null };
  let gap = null;
  let outEnd = end;
  const newest = list[list.length - 1]?.time;
  if (end > 0 && classifyBarGap(newest, end + 1, tf, symbol) === 'hole') {
    gap = { gapFrom: newest, gapBefore: end + 1, cls: 'hole' };
    outEnd = newest;
  }
  let i = list.length - 1;
  while (i > 0 && classifyBarGap(list[i - 1]?.time, list[i]?.time, tf, symbol) !== 'hole') i--;
  if (i > 0 && !gap) gap = { gapFrom: list[i - 1].time, gapBefore: list[i].time, cls: 'hole' };
  return { rows: i > 0 ? list.slice(i) : list, end: outEnd, gap };
}

// Rows at or after `from` up to the first hole. When the first such row does not connect to
// `from - 1`, the prefix is empty and `gapAfter` is that row's time; when a later hole stops the
// prefix, `gapAfter` is the first time after it (where data resumes); else null. Without a
// positive finite `from` the prefix starts at the first row.
export function connectedPrefix(rows, { from, tf, symbol = '' } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const checkFrom = Number.isFinite(from) && from > 0;
  let i = 0;
  if (checkFrom) while (i < list.length && !(list[i]?.time >= from)) i++;
  if (i >= list.length) return { rows: [], gapAfter: null };
  if (checkFrom && classifyBarGap(from - 1, list[i].time, tf, symbol) === 'hole') return { rows: [], gapAfter: list[i].time };
  let j = i + 1;
  while (j < list.length && classifyBarGap(list[j - 1]?.time, list[j]?.time, tf, symbol) !== 'hole') j++;
  return { rows: list.slice(i, j), gapAfter: j < list.length ? list[j].time : null };
}

// Start of the FXCM bucket after the one starting at `start` on a New York session timeframe
// (120, 240, D, W, M). 2H/4H buckets never cross a trading-day start (see fxcmBucketTime).
function nextNyBucketStart(start, tfStr) {
  if (tfStr === 'W') return cachedNyTradingDayStartMs((nyTradingWeekIndex(start) + 1) * 7 + 3);
  if (tfStr === 'M') {
    const idx = nyTradingMonthIndex(start) + 1;
    return cachedNyTradingDayStartMs(Date.UTC(Math.floor(idx / 12), idx % 12, 1) / DAY_MS);
  }
  const nextDay = cachedNyTradingDayStartMs(nyTradingDayIndex(start) + 1);
  return tfStr === 'D' ? nextDay : Math.min(start + tfStepMs(tfStr), nextDay);
}

// End of the FXCM bar that contains `time`: the start of the next FXCM bucket. New York session
// calendar for 120, 240, D, W and M (calendar months on M, DST-aware), UTC grid plus one step
// otherwise (1m–1H and numeric custom minutes). NaN for a time that is not finite.
export function fxcmPeriodEnd(time, tf) {
  if (!Number.isFinite(time)) return NaN;
  const tfStr = String(tf ?? '');
  const start = fxcmBucketTime(time, tfStr);
  if (['120', '240', 'D', 'W', 'M'].includes(tfStr)) return nextNyBucketStart(start, tfStr);
  return start + tfStepMs(tfStr);
}

// Bucket-start function for one aggregation pass, equal to fxcmBucketTime(ms, tf). On the New
// York session timeframes it reuses the current bucket while rows stay inside it, so the
// New York calendar lookup runs once per bucket instead of once per row. Timeframes
// fxcmBucketTime does not know keep the legacy UTC floor on tfStepMs.
function aggregationBucketKey(tf) {
  const tfStr = String(tf ?? '');
  if (!['120', '240', 'D', 'W', 'M'].includes(tfStr)) {
    // UTC grid: the same Math.floor(ms / step) * step that fxcmBucketTime returns for 1m–1h and
    // numeric custom minutes, and the legacy fallback for timeframes it does not know.
    const step = tfStepMs(tf);
    return (ms) => Math.floor(ms / step) * step;
  }
  let lo = NaN;
  let hi = NaN;
  return (ms) => {
    if (ms >= lo && ms < hi) return lo;
    const start = fxcmBucketTime(ms, tfStr);
    const end = nextNyBucketStart(start, tfStr);
    if (ms >= start && ms < end) {
      lo = start;
      hi = end;
    } else {
      lo = NaN;
      hi = NaN;
    }
    return start;
  };
}

// Folds lower-timeframe bars into FXCM buckets (fxcmBucketTime: 2H/4H on the New York 17:00 grid,
// D/W/M on the session calendar, other intraday on the UTC grid): first open, max high, min low,
// last close, summed volume. A leading bucket that starts before the first lower bar is dropped,
// because the window covers its period only partially and its open would be wrong.
export function aggregateBarsIntoTf(lowerBars, targetTf) {
  if (!Array.isArray(lowerBars) || !lowerBars.length) return [];
  const keyOf = aggregationBucketKey(targetTf);
  const buckets = new Map();
  let firstTime = Infinity;
  for (const b of lowerBars) {
    if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.open) || !Number.isFinite(b.close)) continue;
    if (b.time < firstTime) firstTime = b.time;
    const key = keyOf(b.time);
    const cur = buckets.get(key);
    if (!cur) {
      buckets.set(key, {
        time: key,
        open: b.open,
        high: Number.isFinite(b.high) ? Math.max(b.high, b.open, b.close) : Math.max(b.open, b.close),
        low: Number.isFinite(b.low) ? Math.min(b.low, b.open, b.close) : Math.min(b.open, b.close),
        close: b.close,
        volume: Number(b.volume || 0),
      });
    } else {
      cur.high = Math.max(cur.high, b.high, b.open, b.close);
      cur.low = Math.min(cur.low, b.low, b.open, b.close);
      cur.close = b.close;
      cur.volume += Number(b.volume || 0);
    }
  }
  const out = [...buckets.values()].sort((a, b) => a.time - b.time);
  let skip = 0;
  while (skip < out.length && out[skip].time < firstTime) skip++;
  return skip ? out.slice(skip) : out;
}

// Host-agnostic cascading self-heal: when FXCM serves a stale higher intraday series
// (e.g. USOIL 30m/60m stuck at Dec 18 21:30 — even if 15m is transiently stale too),
// walk LOWER_HEAL_CHAIN (e.g. 15m -> 5m -> 1m) and merge exact aggregated candles
// BEFORE painting the first frame. Both the cliff path and the merge path use
// aggregateBarsIntoTf, so healed candles sit on the FXCM grid and start at a full period.
export async function healStaleLiveTail(bars, tf, symbol, fetchLower, { now = Date.now(), limit = 300 } = {}) {
  const tfStr = String(tf || '');
  if (!isLiveTailStale(bars, tfStr, now, symbol) || typeof fetchLower !== 'function') {
    return bars;
  }
  const chain = LOWER_HEAL_CHAIN[tfStr];
  if (!chain || !chain.length) return bars;
  let cur = bars;
  let changed = false;
  for (const helperTf of chain) {
    if (!isLiveTailStale(cur, tfStr, now, symbol)) break;
    const lastKnownTime = cur.at(-1)?.time || 0;
    try {
      // Keep helper fetches strictly at limit=300 so they share the exact
      // recentCharts cache key [symbol, helperTf, 0] and never trigger multi-page
      // upstream bursts (which caused Altare's concurrency cliff and 45s stalls).
      const lowerRaw = await fetchLower(helperTf, 300);
      const lower = canonicalizeBars(lowerRaw, helperTf, symbol, { now });
      if (!lower.length) continue;
      const agg = aggregateBarsIntoTf(lower, tfStr);
      if (!agg.length) continue;
      const lastAgg = agg[agg.length - 1];
      // Only apply synthesized candles when the lower TF is genuinely fresher than cur!
      if (lastAgg.time <= lastKnownTime) continue;
      const newer = agg.filter((b) => b.time > lastKnownTime);
      if (!newer.length) continue;
      // Avoid stitching a huge weekday missing-session cliff (e.g. Dec 18 -> Dec 21 09:30).
      // When the lower TF window starts far after cur, return the clean contiguous live window instead.
      const hasCliff = hasMissingTradingGap(lastKnownTime, newer[0].time, tfStr, symbol);
      if (hasCliff && agg.length >= 20) {
        cur = limit > 0 && agg.length > limit ? agg.slice(-limit) : agg;
        changed = true;
        continue;
      }
      if (hasCliff) continue;
      const merged = canonicalizeBars(cur.concat(newer), tfStr, symbol, { now });
      cur = limit > 0 && merged.length > limit ? merged.slice(-limit) : merged;
      changed = true;
    } catch {
      // Try next lower TF in chain.
    }
  }
  return changed ? cur : bars;
}

export function resolveFeedEndpoint(raw, fallback = 'https://20.219.188.206.nip.io/api/fxcm/market') {
  const candidate = String(raw || '').trim();
  if (!candidate) return fallback;
  try {
    const u = new URL(candidate);
    const host = u.hostname.toLowerCase();
    const isLocal = u.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost');
    if (u.protocol === 'https:' || isLocal) return u.toString();
  } catch {}
  return fallback;
}

export function describeFeedHost(rawEndpoint) {
  try {
    const host = new URL(String(rawEndpoint || '')).hostname.toLowerCase();
    if (!host) return 'FXCM Cloud';
    if (host === '20.219.188.206.nip.io') return 'Azure Central India';
    if (host.endsWith('altare.global')) return 'Altare Amsterdam';
    if (host === '127.0.0.1' || host === 'localhost') return 'Localhost';
    return host;
  } catch {
    return 'FXCM Cloud';
  }
}
