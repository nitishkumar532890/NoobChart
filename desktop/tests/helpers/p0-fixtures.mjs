// Shared generators, closure shapes, gap arbitraries and era fixtures for the P0 history-gaps,
// Replay and sync bugfix tests (.kiro/specs/p0-history-gaps-replay-sync, design.md "Correctness
// Properties" and "Exploratory Bug Condition Checking").
//
// Everything here is synthetic and generated in code. Nothing reads a snapshot file, a key file
// or the network, and nothing imports production modules: the New York calendar, the FXCM bar
// grid and the D1 gap table are implemented again below, so a later change to
// desktop/fxcm/canonical-bars.mjs (classifyBarGap, missingTradingUnits, fxcmPeriodEnd) cannot make
// a test that compares against these fixtures pass by construction. p0-fixtures.test.mjs checks
// that the bars line up with the production bucketing (fxcmBucketTime, nyTradingDayIndex and
// friends), so a drift on either side fails that self-test instead.
//
// Units and shapes
//   - Times are UTC epoch milliseconds. Bars are {time, open, high, low, close, volume}, the shape
//     of FXCM PriceHistoryAPI rows in candle-db, the Mac engine and history-store snapshots.
//     Generated bars are official (volume >= 1) unless `volume` is passed.
//   - "day" means an epoch day number (Date.UTC(y, m, d) / DAY_MS). A trading day d is the New York
//     session from 17:00 New York on calendar day d - 1 to 17:00 New York on day d, the same
//     numbering as nyTradingDayIndex. The session that opens on Sunday evening is Monday's day.
//
// FXCM grid (bar start times)
//   - 1m to 1H and custom minutes with anchor 'utc': Math.floor(t / step) * step, the UTC grid
//     fxcmBucketTime uses for these timeframes and for numeric custom minutes.
//   - 2H and 4H, and custom minutes with anchor 'ny': trading-day start plus whole steps, the last
//     bucket cut short at the next trading-day start (only reachable on the two weekend trading
//     days with a US DST change, where only crypto CFDs trade). On every other day the 'ny' custom
//     grid equals the fallback grid of customBucketTime in desktop/macos/fxcm-provider.js (used
//     when window.__ncW2Calendar is absent, as in fxcm-harness). The session-anchored grid of
//     chart/market-sessions.js computeSessionBarBucket (18:00 for CFDs) is not modeled.
//   - D: trading-day start. W: start of the week's Sunday trading day (Saturday 17:00 New York).
//     M: start of the trading day on the 1st (17:00 New York on the last day of the prior month).
//   - An intraday bucket exists when it overlaps an open session window of the symbol. A W or M bar
//     exists when the week or month has at least one open session day.
//
// Sessions (New York wall clock, see SESSIONS)
//   - FX: 17:05 to 17:00 (5-minute break at the 17:00 rollover), Monday to Friday trading days.
//   - Metal, commodity, index and other CFDs: 18:00 to 17:00 (one-hour 17:00 break).
//   - Equity CFDs (.US and the other isEquitySymbol suffixes): 09:30 to 16:00 on the trading day.
//   - Crypto CFDs: 17:00 to 17:00, every calendar day including weekends.
//   - Non-crypto symbols are closed on Jan 1 and Dec 25 unless `holidays: false`. Other exchange
//     holidays exist only as explicit closures (`closed`, closure shapes).
//
// Gap counting (D1 table, design.md): refMissingUnits counts missing trading units strictly
// between the trading days (weeks, months) of two bars. A counted trading day is a Monday to
// Friday trading day that is not Jan 1 or Dec 25; crypto counts every calendar day. Equity
// off-session hours never count, because only whole days are counted.
//
// Era fixture numbers: in bugfix.md and design.md, "about 2,508–2,647", "about 4,100", "about 40",
// "about 82", "near 991" and "near 5,004" are prices (XAUUSD in USD per ounce, USOIL in USD per
// barrel), not bar counts. E1 reads "Newest served row is 2024-10-02 (about 2,647) next to the 2026
// window (about 4,100)", and back-11 cites close 991.2 and open 5004.68. Bar counts follow from the
// date ranges and the grid (XAUUSD 15m: 92 bars per full trading day). Era date ranges are UTC
// calendar dates of bar start times, inclusive, which is how the snapshot metadata was reported.
import fc from 'fast-check';

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
export const NUM_RUNS = 200;
// The fxcm-harness and vela-patch default clock (Tue 22 Dec 2026 16:30 UTC). bugfix.md calls this
// "today" (XAUUSD about 3,609).
export const FIXTURE_NOW = Date.UTC(2026, 11, 22, 16, 30);

export const NATIVE_TFS = Object.freeze(['1', '2', '3', '5', '15', '30', '60', '120', '240', 'D', 'W', 'M']);
export const CUSTOM_TFS = Object.freeze(['10', '45', '180']);
export const GRID_TFS = Object.freeze([...NATIVE_TFS, ...CUSTOM_TFS]);
const NY_GRID_NATIVE = new Set(['120', '240']);
const CALENDAR_TFS = new Set(['D', 'W', 'M']);

// --- Symbols and sessions ---

const spec = (cls, digits, price) => Object.freeze({ cls, digits, price });
// The six symbols the task names first, then extra catalog entries used by closure shapes.
export const FIXTURE_SYMBOLS = Object.freeze(['EURUSD', 'XAUUSD', 'USOIL', 'NAS100', 'AAPL.US', 'BTCUSD']);
export const SYMBOL_SPECS = Object.freeze({
  EURUSD: spec('fx', 5, 1.08),
  GBPUSD: spec('fx', 5, 1.27),
  XAUUSD: spec('metal', 2, 2600),
  XAGUSD: spec('metal', 3, 30),
  USOIL: spec('commodity', 3, 70),
  UKOIL: spec('commodity', 3, 74),
  NAS100: spec('index', 2, 18000),
  US30: spec('index', 2, 39000),
  GER30: spec('index', 2, 18000),
  UK100: spec('index', 2, 8000),
  HK33: spec('index', 2, 17000),
  'AAPL.US': spec('equity', 2, 190),
  'TSLA.US': spec('equity', 2, 240),
  BTCUSD: spec('crypto', 1, 46000),
  ETHUSD: spec('crypto', 2, 2500),
});

// Same patterns as isCryptoSymbol and isEquitySymbol in canonical-bars.mjs (the self-test checks
// that the catalog agrees with them).
const CRYPTO_RE = /^(BTC|ETH|LTC|SOL|XRP|BCH|ADA|DOT|LINK|AVAX|DOGE|BNB|UNI|XLM|MATIC)/i;
const EQUITY_RE = /\.(US|EXT|DE|FR|UK|AU|HK|IT|ES|NL|CH|CA)$/i;

export function symbolClass(symbol) {
  const s = String(symbol ?? '');
  if (Object.hasOwn(SYMBOL_SPECS, s)) return SYMBOL_SPECS[s].cls;
  if (CRYPTO_RE.test(s)) return 'crypto';
  if (EQUITY_RE.test(s)) return 'equity';
  if (/^(XAU|XAG|XPT|XPD)/i.test(s)) return 'metal';
  if (/^[A-Z]{6}$/.test(s)) return 'fx';
  return 'cfd';
}

export function symbolSpec(symbol) {
  const s = String(symbol ?? '');
  if (Object.hasOwn(SYMBOL_SPECS, s)) return SYMBOL_SPECS[s];
  const cls = symbolClass(s);
  return spec(cls, cls === 'fx' ? 5 : 2, cls === 'fx' ? 1 : 100);
}

// Session window of trading day d, in New York wall-clock minutes relative to 00:00 of calendar
// day d (negative values fall on the evening before). `days`: 'weekdays' (Monday to Friday trading
// days) or 'all' (every calendar day).
const CFD_SESSION = Object.freeze({ days: 'weekdays', open: -6 * 60, close: 17 * 60 });
export const SESSIONS = Object.freeze({
  fx: Object.freeze({ days: 'weekdays', open: -7 * 60 + 5, close: 17 * 60 }),
  metal: CFD_SESSION,
  commodity: CFD_SESSION,
  index: CFD_SESSION,
  cfd: CFD_SESSION,
  equity: Object.freeze({ days: 'weekdays', open: 9 * 60 + 30, close: 16 * 60 }),
  crypto: Object.freeze({ days: 'all', open: -7 * 60, close: 17 * 60 }),
});

// --- Timeframes ---

export function tfMinutes(tf) {
  const s = String(tf);
  if (s === 'D') return 1440;
  if (s === 'W') return 10080;
  if (s === 'M') return 43200;
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0 || n >= 1440) throw new Error(`p0-fixtures: unsupported timeframe ${tf}`);
  return n;
}

// 'utc', 'ny', 'D', 'W' or 'M'. Native 1m–1H always use the UTC grid and 2H/4H the NY grid; the
// anchor only applies to custom minute timeframes.
export function tfFamily(tf, anchor = 'utc') {
  const s = String(tf);
  if (CALENDAR_TFS.has(s)) return s;
  if (NY_GRID_NATIVE.has(s)) return 'ny';
  const mins = tfMinutes(s);
  if (NATIVE_TFS.includes(s) || anchor === 'utc') return 'utc';
  if (anchor !== 'ny') throw new Error(`p0-fixtures: unknown anchor ${anchor}`);
  if (1440 % mins) throw new Error(`p0-fixtures: anchor 'ny' needs a step that divides the day, got ${tf}`);
  return 'ny';
}

// Gap unit of the D1 table: 'day' (1m to 4H, custom intraday, D), 'week' (W) or 'month' (M).
export function gapUnitOf(tf) {
  const s = String(tf);
  if (s === 'W') return 'week';
  if (s === 'M') return 'month';
  tfMinutes(s);
  return 'day';
}

// --- Calendar (independent of canonical-bars.mjs) ---

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const dateOf = day => new Date(day * DAY_MS).toISOString().slice(0, 10);
export const isoDate = ms => new Date(ms).toISOString().slice(0, 10);
export const iso = ms => (Number.isFinite(ms) ? new Date(ms).toISOString() : String(ms));

// Epoch day of a 'YYYY-MM-DD' date.
export function dayOf(date) {
  const m = DATE_RE.exec(String(date));
  const day = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS : NaN;
  if (!m || dateOf(day) !== date) throw new Error(`p0-fixtures: expected a YYYY-MM-DD date, got ${date}`);
  return day;
}

// 0 = Sunday … 6 = Saturday. Epoch day 0 (1970-01-01) is a Thursday.
export const weekdayOf = day => (((day + 4) % 7) + 7) % 7;

export function isHolidayDay(day) {
  const d = new Date(day * DAY_MS);
  const m = d.getUTCMonth();
  const dd = d.getUTCDate();
  return (m === 0 && dd === 1) || (m === 11 && dd === 25);
}

// A trading day that counts toward a gap (D1): crypto every day, others Monday to Friday except
// Jan 1 and Dec 25.
export function isCountedTradingDay(day, symbol) {
  if (symbolClass(symbol) === 'crypto') return true;
  const wd = weekdayOf(day);
  return wd >= 1 && wd <= 5 && !isHolidayDay(day);
}

// UTC offset of New York at `ms` (-5 h or -4 h), read from Intl 'longOffset'. US DST changes
// happen on whole UTC hours, so a per-hour cache is exact.
const NY_OFFSET_FMT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'longOffset' });
const offsetByHour = new Map();
export function nyOffsetMs(ms) {
  const hr = Math.floor(ms / HOUR_MS);
  let off = offsetByHour.get(hr);
  if (off === undefined) {
    const name = NY_OFFSET_FMT.formatToParts(new Date(hr * HOUR_MS)).find(p => p.type === 'timeZoneName')?.value ?? '';
    const m = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name);
    if (!m) throw new Error(`p0-fixtures: unexpected New York offset "${name}" at ${iso(ms)}`);
    off = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * HOUR_MS + Number(m[3]) * MINUTE_MS);
    if (offsetByHour.size > 16_384) offsetByHour.clear();
    offsetByHour.set(hr, off);
  }
  return off;
}

// UTC time of New York wall clock `minutes` after 00:00 on calendar day `day`. Session edges
// (09:30, 16:00, 17:00, 17:05, 18:00) never fall in the 02:00 DST hour, so the result is unique.
export function nyWallToUtcMs(day, minutes = 0) {
  const wall = day * DAY_MS + minutes * MINUTE_MS;
  const first = wall - nyOffsetMs(wall + 5 * HOUR_MS);
  const second = wall - nyOffsetMs(first);
  return second;
}

// Trading day that contains `ms`: 17:00 New York and later belongs to the next calendar day.
export function tradingDayOf(ms) {
  return Math.floor((ms + nyOffsetMs(ms) + 7 * HOUR_MS) / DAY_MS);
}

const dayStartCache = new Map();
// 17:00 New York on the evening before calendar day `day`.
export function tradingDayStartMs(day) {
  let t = dayStartCache.get(day);
  if (t === undefined) {
    t = nyWallToUtcMs(day, -7 * 60);
    if (dayStartCache.size > 16_384) dayStartCache.clear();
    dayStartCache.set(day, t);
  }
  return t;
}

// Week index: 1970-01-04 (Sunday, epoch day 3) starts week 0, so a week runs Sunday to Saturday
// trading days and its W bar starts at Saturday 17:00 New York.
export const tradingWeekOf = day => Math.floor((day - 3) / 7);
export const tradingWeekStartMs = week => tradingDayStartMs(week * 7 + 3);
export function tradingMonthOf(day) {
  const d = new Date(day * DAY_MS);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
}
export const monthFirstDay = month => Date.UTC(Math.floor(month / 12), month % 12, 1) / DAY_MS;
export const tradingMonthStartMs = month => tradingDayStartMs(monthFirstDay(month));

// [open, close) of the symbol's session on trading day `day`, in UTC ms.
export function sessionWindow(day, symbol) {
  const s = SESSIONS[symbolClass(symbol)];
  return [nyWallToUtcMs(day, s.open), nyWallToUtcMs(day, s.close)];
}

// Closures are inclusive day ranges. Items may be an epoch day, a 'YYYY-MM-DD' date or a pair.
export function normalizeClosed(closed = []) {
  const toDay = v => (typeof v === 'string' ? dayOf(v) : v);
  return closed.map(item => {
    const [a, b] = Array.isArray(item) ? item : [item, item];
    const lo = toDay(a);
    const hi = toDay(b);
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || hi < lo) throw new Error(`p0-fixtures: bad closure ${JSON.stringify(item)}`);
    return [lo, hi];
  });
}

const inClosed = (day, closed) => closed.some(([lo, hi]) => day >= lo && day <= hi);

export function isSessionDay(day, symbol, { closed = [], holidays = true } = {}) {
  const ranges = normalizeClosed(closed);
  return sessionDayIn(day, symbol, ranges, holidays);
}

function sessionDayIn(day, symbol, ranges, holidays) {
  if (inClosed(day, ranges)) return false;
  if (SESSIONS[symbolClass(symbol)].days === 'all') return true;
  const wd = weekdayOf(day);
  if (wd === 0 || wd === 6) return false;
  return !(holidays && isHolidayDay(day));
}

// --- Bar times on the FXCM grid ---

const MAX_WALK_DAYS = 25_000;

function dayBuckets(day, fam, step, [ws, we]) {
  const out = [];
  if (fam === 'utc') {
    for (let t = Math.floor(ws / step) * step; t < we; t += step) out.push(t);
    return out;
  }
  const ds = tradingDayStartMs(day);
  const nds = tradingDayStartMs(day + 1);
  for (let t = ds; t < nds; t += step) {
    if (t < we && Math.min(t + step, nds) > ws) out.push(t);
  }
  return out;
}

// Bar times walking from `startDay` in direction `dir` (+1 or -1), strictly monotone.
function* walkTimes(ctx, startDay, dir) {
  const { symbol, fam, step, closed, holidays } = ctx;
  let last = dir > 0 ? -Infinity : Infinity;
  let lastKey = null;
  for (let i = 0, d = startDay; i < MAX_WALK_DAYS; i++, d += dir) {
    if (!sessionDayIn(d, symbol, closed, holidays)) continue;
    let times;
    if (fam === 'W' || fam === 'M') {
      const key = fam === 'W' ? tradingWeekOf(d) : tradingMonthOf(d);
      if (key === lastKey) continue;
      lastKey = key;
      times = [fam === 'W' ? tradingWeekStartMs(key) : tradingMonthStartMs(key)];
    } else if (fam === 'D') {
      times = [tradingDayStartMs(d)];
    } else {
      times = dayBuckets(d, fam, step, sessionWindow(d, symbol));
      if (dir < 0) times.reverse();
    }
    for (const t of times) {
      if (dir > 0 ? t > last : t < last) {
        last = t;
        yield t;
      }
    }
  }
}

function context({ symbol, tf, closed = [], holidays = true, anchor = 'utc' }) {
  if (!symbol) throw new Error('p0-fixtures: symbol is required');
  const fam = tfFamily(tf, anchor);
  return { symbol: String(symbol), tf: String(tf), fam, step: tfMinutes(tf) * MINUTE_MS, closed: normalizeClosed(closed), holidays };
}

// `from` is inclusive and `to` exclusive when given in ms; a 'YYYY-MM-DD' string names a whole UTC
// calendar day (inclusive at both ends).
const fromMsOf = v => (typeof v === 'string' ? dayOf(v) * DAY_MS : v);
const toMsOf = v => (typeof v === 'string' ? (dayOf(v) + 1) * DAY_MS : v);

/**
 * Bar start times on the FXCM grid for one symbol and timeframe.
 *   {symbol, tf, from, to}       every bar with from <= time < to
 *   {symbol, tf, from, count}    the first `count` bars at or after `from`
 *   {symbol, tf, to, count}      the newest `count` bars before `to`
 * Options: closed (closure day ranges), holidays (default true: Jan 1 and Dec 25 closed for
 * non-crypto), anchor ('utc' or 'ny', custom minute timeframes only).
 */
export function barTimes(opts = {}) {
  const ctx = context(opts);
  const { from, to, count } = opts;
  const fromMs = from === undefined ? undefined : fromMsOf(from);
  const toMs = to === undefined ? undefined : toMsOf(to);
  if (fromMs !== undefined && toMs !== undefined) {
    if (count !== undefined) throw new Error('p0-fixtures: pass from+to or a count, not both');
    const out = [];
    for (const t of walkTimes(ctx, tradingDayOf(fromMs) - 1, 1)) {
      if (t >= toMs) break;
      if (t >= fromMs) out.push(t);
    }
    return out;
  }
  if (!Number.isInteger(count) || count <= 0) throw new Error('p0-fixtures: count must be a positive integer');
  const out = [];
  if (fromMs !== undefined) {
    for (const t of walkTimes(ctx, tradingDayOf(fromMs) - 1, 1)) {
      if (t < fromMs) continue;
      out.push(t);
      if (out.length === count) return out;
    }
  } else if (toMs !== undefined) {
    for (const t of walkTimes(ctx, tradingDayOf(toMs - 1) + 1, -1)) {
      if (t >= toMs) continue;
      out.push(t);
      if (out.length === count) return out.reverse();
    }
  } else {
    throw new Error('p0-fixtures: pass from, to or both');
  }
  throw new Error(`p0-fixtures: only ${out.length} of ${count} ${ctx.symbol} ${ctx.tf} bars within ${MAX_WALK_DAYS} days`);
}

// --- Prices ---

// Deterministic PRNG (mulberry32), so every fixture is reproducible from its seed.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function defaultVolatility(tf) {
  const s = String(tf);
  if (s === 'D') return 0.006;
  if (s === 'W') return 0.015;
  if (s === 'M') return 0.03;
  return Math.min(0.004, 0.0004 * Math.sqrt(tfMinutes(s) / 15));
}

/**
 * OHLCV bars for the given times. The close follows a straight line from price.start to price.end
 * (default: the catalog price) plus noise of ±volatility; each open equals the previous close.
 * firstOpen and lastClose pin the first open and the last close (era boundaries such as
 * 991.2 → 5004.68). volume: a number, a function (index, time) or default 1–5000 (official bars).
 */
export function priceBars(times, { symbol, tf = '15', price = {}, firstOpen, lastClose, seed = 1, volatility, volume, digits } = {}) {
  const sp = symbolSpec(symbol);
  const dg = digits ?? sp.digits;
  const round = x => Number(x.toFixed(dg));
  const start = price.start ?? sp.price;
  const end = price.end ?? start;
  const vol = volatility ?? defaultVolatility(tf);
  const rnd = mulberry32(seed);
  const n = times.length;
  const bars = new Array(n);
  let prevClose;
  for (let i = 0; i < n; i++) {
    const base = n > 1 ? start + ((end - start) * i) / (n - 1) : start;
    const open = i === 0 ? firstOpen ?? round(base * (1 + vol * (rnd() * 2 - 1))) : prevClose;
    const close = i === n - 1 && lastClose !== undefined ? lastClose : round(base * (1 + vol * (rnd() * 2 - 1)));
    const high = Math.max(round(Math.max(open, close) * (1 + vol * rnd())), open, close);
    const low = Math.min(round(Math.min(open, close) * (1 - vol * rnd())), open, close);
    const v = typeof volume === 'function' ? volume(i, times[i]) : volume ?? 1 + Math.floor(rnd() * 5000);
    bars[i] = { time: times[i], open, high, low, close, volume: v };
    prevClose = close;
  }
  return bars;
}

/** barTimes(opts) priced with priceBars(times, opts). */
export function makeBars(opts = {}) {
  return priceBars(barTimes(opts), opts);
}

// --- D1 gap table and the test oracle ---

export const D1_GAP_TABLE = Object.freeze({
  day: Object.freeze({ suspect: 2, hole: 10 }),
  week: Object.freeze({ suspect: 1, hole: 2 }),
  month: Object.freeze({ suspect: 1, hole: 6 }),
});
// Ranges the arbitraries draw from (inclusive).
export const HOLE_RANGES = Object.freeze({ day: Object.freeze([10, 6000]), week: Object.freeze([2, 300]), month: Object.freeze([6, 150]) });
export const SUSPECT_RANGES = Object.freeze({ day: Object.freeze([2, 9]), week: Object.freeze([1, 1]), month: Object.freeze([1, 5]) });
// Scheduled closures of 1–4 weekdays (Easter, Christmas, Lunar New Year, September 2001 shapes).
export const CLOSURE_RANGE = Object.freeze([1, 4]);

export function expectedGapClass(tf, units) {
  const t = D1_GAP_TABLE[gapUnitOf(tf)];
  return units >= t.hole ? 'hole' : units >= t.suspect ? 'suspect' : 'connected';
}

/**
 * Missing trading units strictly between the bars at prevMs and nextMs (D1): counted trading days
 * for 1m–4H, custom intraday and D; trading weeks for W; trading months for M. Counted by plain
 * iteration, so it is slow but obviously right; use it as the oracle, not in hot paths.
 */
export function refMissingUnits(prevMs, nextMs, tf, symbol = '') {
  if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs) || nextMs <= prevMs) return 0;
  const a = tradingDayOf(prevMs);
  const b = tradingDayOf(nextMs);
  const unit = gapUnitOf(tf);
  if (unit === 'week') return Math.max(0, tradingWeekOf(b) - tradingWeekOf(a) - 1);
  if (unit === 'month') return Math.max(0, tradingMonthOf(b) - tradingMonthOf(a) - 1);
  let n = 0;
  for (let d = a + 1; d < b; d++) if (isCountedTradingDay(d, symbol)) n++;
  return n;
}

// --- Holiday dates ---

// Easter Sunday (Gregorian, anonymous algorithm of Meeus/Jones/Butcher), as an epoch day.
export function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

// Lunar New Year (first day of the first Chinese month), Gregorian dates as published by the
// Hong Kong Observatory. The self-test checks them against Intl's Chinese calendar when the
// runtime has it. ICU puts 2027 on Feb 7 and 2030 on Feb 2: in both years the new moon falls
// within minutes of midnight in Beijing, and the published dates are Feb 6, 2027 and Feb 3, 2030.
export const LUNAR_NEW_YEAR = Object.freeze({
  2009: '2009-01-26', 2010: '2010-02-14', 2011: '2011-02-03', 2012: '2012-01-23', 2013: '2013-02-10',
  2014: '2014-01-31', 2015: '2015-02-19', 2016: '2016-02-08', 2017: '2017-01-28', 2018: '2018-02-16',
  2019: '2019-02-05', 2020: '2020-01-25', 2021: '2021-02-12', 2022: '2022-02-01', 2023: '2023-01-22',
  2024: '2024-02-10', 2025: '2025-01-29', 2026: '2026-02-17', 2027: '2027-02-06', 2028: '2028-01-26',
  2029: '2029-02-13', 2030: '2030-02-03',
});

// --- Closure shapes ---

export const CLOSURE_SHAPES = Object.freeze([
  'weekend',
  'daily-break',
  'new-year',
  'christmas',
  'easter',
  'christmas-3day',
  'lunar-new-year',
  'sept-2001',
  'crypto-weekend',
  'equity-overnight',
]);

// The BTCUSD weekend price gap FXCM reports (design.md, Requirement 3.1).
export const BTCUSD_WEEKEND_GAP = Object.freeze({ beforeClose: 45963.6, afterOpen: 46356.3 });

function prevSessionDay(day, symbol, closed) {
  for (let d = day - 1, i = 0; i < 60; d--, i++) if (sessionDayIn(d, symbol, closed, true)) return d;
  throw new Error(`p0-fixtures: no ${symbol} session before ${dateOf(day)}`);
}
function nextSessionDay(day, symbol, closed) {
  for (let d = day + 1, i = 0; i < 60; d++, i++) if (sessionDayIn(d, symbol, closed, true)) return d;
  throw new Error(`p0-fixtures: no ${symbol} session after ${dateOf(day)}`);
}

const need = (ok, msg) => {
  if (!ok) throw new Error(`p0-fixtures: ${msg}`);
};

function finishShape({ name, symbol, closed, beforeDay, afterDay, missingTradingDays, label, prices }) {
  const ranges = normalizeClosed(closed);
  need(sessionDayIn(beforeDay, symbol, ranges, true), `${name}: ${symbol} has no session on ${dateOf(beforeDay)}`);
  need(sessionDayIn(afterDay, symbol, ranges, true), `${name}: ${symbol} has no session on ${dateOf(afterDay)}`);
  for (let d = beforeDay + 1; d < afterDay; d++) {
    need(!sessionDayIn(d, symbol, ranges, true), `${name}: ${symbol} trades on ${dateOf(d)} inside the closure`);
  }
  return Object.freeze({
    name,
    symbol,
    label,
    closed: Object.freeze(ranges.map(r => Object.freeze(r))),
    closedDates: Object.freeze(ranges.map(([lo, hi]) => Object.freeze([dateOf(lo), dateOf(hi)]))),
    beforeDay,
    afterDay,
    beforeDate: dateOf(beforeDay),
    afterDate: dateOf(afterDay),
    missingTradingDays,
    cls: expectedGapClass('D', missingTradingDays),
    prices: prices ? Object.freeze({ ...prices }) : null,
  });
}

/**
 * A named closure between two session days of one symbol. Returns a frozen
 * {name, symbol, label, closed, closedDates, beforeDay, afterDay, beforeDate, afterDate,
 * missingTradingDays, cls, prices}: `closed` lists the closed day ranges, `beforeDay`/`afterDay`
 * are the session days on either side, `missingTradingDays` is the D1 count between a bar on
 * beforeDay and a bar on afterDay (the claim the self-test checks), `cls` its D1 class.
 *
 *   weekend          {symbol = 'EURUSD', friday = '2026-03-06'} (a US DST weekend), any non-crypto symbol
 *   daily-break      {symbol = 'XAUUSD', day = '2026-03-10'} Mon–Thu; 17:00–18:00 CFD, 17:00–17:05 FX
 *   new-year         {symbol = 'EURUSD', year = 2026} Jan 1 on a weekday
 *   christmas        {symbol = 'EURUSD', year = 2025} Dec 25 on a weekday
 *   easter           {symbol = 'GER30', year = 2024} Good Friday + Easter Monday, 2 missing days
 *   christmas-3day   {symbol = 'UK100', year = 2024} Dec 24–26 on weekdays, 2 missing (Dec 25 never counts)
 *   lunar-new-year   {symbol = 'HK33', year = 2023, days = 3} the first 3 or 4 weekdays from Lunar New Year
 *   sept-2001        {symbol = 'NAS100'} US markets closed Tue 11 – Fri 14 Sep 2001, 4 missing days
 *   crypto-weekend   {symbol = 'BTCUSD', saturday = '2024-01-06', days = 'both'|'sat'|'sun'} 1 or 2 days,
 *                    with the BTCUSD price gap 45963.6 → 46356.3
 *   equity-overnight {symbol = 'AAPL.US', day = '2026-03-10'} Mon–Thu, 16:00 → 09:30 New York
 */
export function closureShape(name, params = {}) {
  const nonCrypto = s => need(symbolClass(s) !== 'crypto', `${name} needs a non-crypto symbol, got ${s}`);
  switch (name) {
    case 'weekend': {
      const symbol = params.symbol ?? 'EURUSD';
      nonCrypto(symbol);
      const friday = dayOf(params.friday ?? '2026-03-06');
      need(weekdayOf(friday) === 5, `weekend: ${dateOf(friday)} is not a Friday`);
      return finishShape({ name, symbol, closed: [], beforeDay: friday, afterDay: friday + 3, missingTradingDays: 0, label: `weekend after ${dateOf(friday)}` });
    }
    case 'daily-break': {
      const symbol = params.symbol ?? 'XAUUSD';
      const cls = symbolClass(symbol);
      need(cls !== 'crypto' && cls !== 'equity', `daily-break needs an FX or CFD symbol, got ${symbol}`);
      const day = dayOf(params.day ?? '2026-03-10');
      need(weekdayOf(day) >= 1 && weekdayOf(day) <= 4, `daily-break: ${dateOf(day)} is not Monday to Thursday`);
      return finishShape({ name, symbol, closed: [], beforeDay: day, afterDay: day + 1, missingTradingDays: 0, label: `17:00 New York break after ${dateOf(day)}` });
    }
    case 'new-year':
    case 'christmas': {
      const symbol = params.symbol ?? 'EURUSD';
      nonCrypto(symbol);
      const year = params.year ?? (name === 'new-year' ? 2026 : 2025);
      const day = name === 'new-year' ? Date.UTC(year, 0, 1) / DAY_MS : Date.UTC(year, 11, 25) / DAY_MS;
      need(weekdayOf(day) >= 1 && weekdayOf(day) <= 5, `${name}: ${dateOf(day)} is not a weekday`);
      const closed = normalizeClosed([day]);
      return finishShape({
        name,
        symbol,
        closed,
        beforeDay: prevSessionDay(day, symbol, closed),
        afterDay: nextSessionDay(day, symbol, closed),
        missingTradingDays: 0,
        label: `${name === 'new-year' ? 'Jan 1' : 'Dec 25'} ${year}`,
      });
    }
    case 'easter': {
      const symbol = params.symbol ?? 'GER30';
      nonCrypto(symbol);
      const year = params.year ?? 2024;
      const sunday = easterSunday(year);
      const friday = sunday - 2;
      const monday = sunday + 1;
      return finishShape({
        name,
        symbol,
        closed: [[friday, monday]],
        beforeDay: friday - 1,
        afterDay: monday + 1,
        missingTradingDays: 2,
        label: `Good Friday ${dateOf(friday)} + Easter Monday ${dateOf(monday)}`,
      });
    }
    case 'christmas-3day': {
      const symbol = params.symbol ?? 'UK100';
      nonCrypto(symbol);
      const year = params.year ?? 2024;
      const dec24 = Date.UTC(year, 11, 24) / DAY_MS;
      need([1, 2, 3].includes(weekdayOf(dec24)), `christmas-3day: Dec 24–26 ${year} are not all weekdays`);
      const closed = normalizeClosed([[dec24, dec24 + 2]]);
      return finishShape({
        name,
        symbol,
        closed,
        beforeDay: prevSessionDay(dec24, symbol, closed),
        afterDay: nextSessionDay(dec24 + 2, symbol, closed),
        missingTradingDays: 2,
        label: `Dec 24–26 ${year}`,
      });
    }
    case 'lunar-new-year': {
      const symbol = params.symbol ?? 'HK33';
      nonCrypto(symbol);
      const year = params.year ?? 2023;
      const days = params.days ?? 3;
      need(days === 3 || days === 4, `lunar-new-year: days must be 3 or 4, got ${days}`);
      need(Object.hasOwn(LUNAR_NEW_YEAR, year), `lunar-new-year: no date for ${year}`);
      let d = dayOf(LUNAR_NEW_YEAR[year]);
      const weekdays = [];
      for (; weekdays.length < days; d++) if (weekdayOf(d) >= 1 && weekdayOf(d) <= 5) weekdays.push(d);
      const closed = normalizeClosed([[weekdays[0], weekdays.at(-1)]]);
      return finishShape({
        name,
        symbol,
        closed,
        beforeDay: prevSessionDay(weekdays[0], symbol, closed),
        afterDay: nextSessionDay(weekdays.at(-1), symbol, closed),
        missingTradingDays: days,
        label: `Lunar New Year ${year}: ${dateOf(weekdays[0])}..${dateOf(weekdays.at(-1))}`,
      });
    }
    case 'sept-2001': {
      const symbol = params.symbol ?? 'NAS100';
      nonCrypto(symbol);
      return finishShape({
        name,
        symbol,
        closed: [['2001-09-11', '2001-09-14']],
        beforeDay: dayOf('2001-09-10'),
        afterDay: dayOf('2001-09-17'),
        missingTradingDays: 4,
        label: 'US markets closed 2001-09-11..2001-09-14',
      });
    }
    case 'crypto-weekend': {
      const symbol = params.symbol ?? 'BTCUSD';
      need(symbolClass(symbol) === 'crypto', `crypto-weekend needs a crypto symbol, got ${symbol}`);
      const saturday = dayOf(params.saturday ?? '2024-01-06');
      need(weekdayOf(saturday) === 6, `crypto-weekend: ${dateOf(saturday)} is not a Saturday`);
      const which = params.days ?? 'both';
      const range = { sat: [saturday, saturday], sun: [saturday + 1, saturday + 1], both: [saturday, saturday + 1] }[which];
      need(range, `crypto-weekend: days must be 'sat', 'sun' or 'both', got ${which}`);
      return finishShape({
        name,
        symbol,
        closed: [range],
        beforeDay: range[0] - 1,
        afterDay: range[1] + 1,
        missingTradingDays: range[1] - range[0] + 1,
        label: `${symbol} closed ${dateOf(range[0])}..${dateOf(range[1])}`,
        prices: BTCUSD_WEEKEND_GAP,
      });
    }
    case 'equity-overnight': {
      const symbol = params.symbol ?? 'AAPL.US';
      need(symbolClass(symbol) === 'equity', `equity-overnight needs an equity CFD, got ${symbol}`);
      const day = dayOf(params.day ?? '2026-03-10');
      need(weekdayOf(day) >= 1 && weekdayOf(day) <= 4, `equity-overnight: ${dateOf(day)} is not Monday to Thursday`);
      return finishShape({ name, symbol, closed: [], beforeDay: day, afterDay: day + 1, missingTradingDays: 0, label: `overnight after ${dateOf(day)}` });
    }
    default:
      throw new Error(`p0-fixtures: unknown closure shape ${name}`);
  }
}

/**
 * Bars around a closure: the newest `barsEachSide` bars that start before the end of beforeDay
 * and the first `barsEachSide` bars that start at or after afterDay's start. Intraday and D only.
 * Returns {shape, symbol, tf, bars, prev, next, index}: `prev` and `next` are the bars on either
 * side of the closure and `index` is next's position in `bars`. Crypto-weekend prices carry the
 * BTCUSD gap 45963.6 → 46356.3; other shapes continue at the previous close.
 */
export function closureSeries(shape, { tf = '15', barsEachSide = 6, anchor = 'utc', seed = 7 } = {}) {
  need(gapUnitOf(tf) === 'day', `closureSeries: ${tf} is not an intraday or D timeframe`);
  const opts = { symbol: shape.symbol, tf, closed: shape.closed, holidays: true, anchor };
  const beforeTimes = barTimes({ ...opts, to: tradingDayStartMs(shape.beforeDay + 1), count: barsEachSide });
  const afterTimes = barTimes({ ...opts, from: tradingDayStartMs(shape.afterDay), count: barsEachSide });
  const before = priceBars(beforeTimes, { symbol: shape.symbol, tf, seed, lastClose: shape.prices?.beforeClose });
  const after = priceBars(afterTimes, {
    symbol: shape.symbol,
    tf,
    seed: seed + 1,
    firstOpen: shape.prices?.afterOpen ?? before.at(-1).close,
  });
  const bars = before.concat(after);
  return { shape, symbol: shape.symbol, tf: String(tf), bars, prev: before.at(-1), next: after[0], index: before.length };
}

// --- Gapped series ---

/**
 * Deterministic series of eras separated by gaps.
 *   symbol, tf, anchor ('utc' | 'ny', custom minutes only)
 *   startDay: epoch day where the first era starts (its first session day at or after it)
 *   eras: bar counts per era; gaps: [{kind: 'closure' | 'suspect' | 'hole', units}], one fewer
 *   seed, holidays (default true), jump (price factor applied after each hole, default 1.55)
 * A gap of `units` closes exactly that many counted trading days (W: whole weeks, M: whole months)
 * after the trading day (week, month) of the era's last bar; the next era starts at the first
 * session at or after the following day.
 * Returns {symbol, tf, anchor, bars, eras: [{start, end}] (index ranges, end exclusive),
 * gaps: [{kind, units, cls, index, prevTime, nextTime, closed}]}, where `index` is the position of
 * the first bar after the gap and `cls` the D1 class of `units`.
 */
export function buildGappedSeries({ symbol, tf, anchor = 'utc', startDay, eras, gaps = [], seed = 1, holidays = true, jump = 1.55 }) {
  need(Array.isArray(eras) && eras.length === gaps.length + 1, 'buildGappedSeries: eras must have one more entry than gaps');
  const unit = gapUnitOf(tf);
  const sp = symbolSpec(symbol);
  const closed = [];
  const bars = [];
  const eraOut = [];
  const gapOut = [];
  let fromMs = tradingDayStartMs(startDay);
  let level = sp.price;
  for (let i = 0; i < eras.length; i++) {
    const times = barTimes({ symbol, tf, anchor, from: fromMs, count: eras[i], closed, holidays });
    const prevGap = gapOut.at(-1);
    const continueOpen = prevGap && prevGap.kind !== 'hole' ? bars.at(-1).close : undefined;
    const era = priceBars(times, { symbol, tf, seed: seed + i, price: { start: level, end: level * 1.01 }, firstOpen: continueOpen });
    if (prevGap) prevGap.nextTime = era[0].time;
    eraOut.push({ start: bars.length, end: bars.length + era.length });
    bars.push(...era);
    if (i === gaps.length) break;
    const { kind, units } = gaps[i];
    need(Number.isInteger(units) && units >= 1, `buildGappedSeries: gap units must be a positive integer, got ${units}`);
    const lastTime = era.at(-1).time;
    const lastDay = tradingDayOf(lastTime);
    let range;
    let resume;
    if (unit === 'week') {
      const w = tradingWeekOf(lastDay);
      range = [(w + 1) * 7 + 3, (w + units) * 7 + 9];
      resume = (w + units + 1) * 7 + 3;
    } else if (unit === 'month') {
      const m = tradingMonthOf(lastDay);
      range = [monthFirstDay(m + 1), monthFirstDay(m + units + 1) - 1];
      resume = monthFirstDay(m + units + 1);
    } else {
      let d = lastDay;
      for (let n = 0; n < units; ) if (isCountedTradingDay(++d, symbol)) n++;
      range = [lastDay + 1, d];
      resume = d + 1;
    }
    closed.push(range);
    gapOut.push({ kind, units, cls: expectedGapClass(tf, units), index: bars.length, prevTime: lastTime, nextTime: NaN, closed: range });
    if (kind === 'hole') level *= jump;
    fromMs = tradingDayStartMs(resume);
  }
  return { symbol, tf: String(tf), anchor, bars, eras: eraOut, gaps: gapOut };
}

export const arbFixtureSymbol = () => fc.constantFrom(...FIXTURE_SYMBOLS);
export const arbGridTf = () => fc.constantFrom(...GRID_TFS);

/** Hole size in the tf's D1 unit: 10–6,000 trading days, 2–300 weeks (W), 6–150 months (M). */
export function arbHoleUnits(tf) {
  const [min, max] = HOLE_RANGES[gapUnitOf(tf)];
  // Weighted toward the threshold so the 9/10, 1/2 and 5/6 edges are hit often.
  return fc.oneof({ arbitrary: fc.integer({ min, max: Math.min(max, min + 10) }), weight: 1 }, { arbitrary: fc.integer({ min, max }), weight: 2 });
}

/** Suspect size: 2–9 trading days, exactly 1 week (W), 1–5 months (M). */
export function arbSuspectUnits(tf) {
  const [min, max] = SUSPECT_RANGES[gapUnitOf(tf)];
  return fc.integer({ min, max });
}

/** null (no suspect gap) or a suspect size. */
export function arbOptionalSuspect(tf) {
  return fc.option(arbSuspectUnits(tf), { nil: null });
}

/** Scheduled closure size in weekdays (1–4); day-unit timeframes only. */
export function arbClosureUnits() {
  return fc.integer({ min: CLOSURE_RANGE[0], max: CLOSURE_RANGE[1] });
}

const PERMUTATIONS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

/**
 * Arbitrary buildGappedSeries result: a fixture symbol and grid timeframe (custom minutes on
 * either anchor), up to one scheduled closure of 1–4 weekdays (day-unit timeframes), an optional
 * suspect gap and an optional hole, in random order, with 2–maxEraBars bars per era. Eras start
 * between fromYear and toYear, so a 6,000-day hole still ends before about 2035.
 */
export function arbGappedSeries({
  symbols = FIXTURE_SYMBOLS,
  tfs = GRID_TFS,
  closure = true,
  suspect = true,
  hole = true,
  minEraBars = 2,
  maxEraBars = 40,
  fromYear = 2001,
  toYear = 2010,
} = {}) {
  return fc.record({ symbol: fc.constantFrom(...symbols), tf: fc.constantFrom(...tfs) }).chain(({ symbol, tf }) => {
    const unit = gapUnitOf(tf);
    return fc
      .record({
        anchor: CUSTOM_TFS.includes(String(tf)) ? fc.constantFrom('utc', 'ny') : fc.constant('utc'),
        startDay: fc.integer({ min: dayOf(`${fromYear}-01-01`), max: dayOf(`${toYear}-12-31`) }),
        closure: closure && unit === 'day' ? fc.option(arbClosureUnits(), { nil: null }) : fc.constant(null),
        suspect: suspect ? arbOptionalSuspect(tf) : fc.constant(null),
        hole: hole ? fc.option(arbHoleUnits(tf), { nil: null }) : fc.constant(null),
        order: fc.integer({ min: 0, max: 5 }),
        eras: fc.array(fc.integer({ min: minEraBars, max: maxEraBars }), { minLength: 4, maxLength: 4 }),
        seed: fc.integer({ min: 1, max: 0x7fffffff }),
      })
      .map(p => {
        const present = [['closure', p.closure], ['suspect', p.suspect], ['hole', p.hole]];
        const gaps = PERMUTATIONS[p.order]
          .map(i => present[i])
          .filter(([, units]) => units !== null)
          .map(([kind, units]) => ({ kind, units }));
        return buildGappedSeries({ symbol, tf, anchor: p.anchor, startDay: p.startDay, eras: p.eras.slice(0, gaps.length + 1), gaps, seed: p.seed });
      });
  });
}

// --- Closure shape arbitrary ---

const arbDayBetween = (fromDate, toDate) => fc.integer({ min: dayOf(fromDate), max: dayOf(toDate) });
// The first day with weekday `wd` on or after the drawn day.
const arbWeekdayBetween = (wd, fromDate, toDate) => arbDayBetween(fromDate, toDate).map(d => d + ((wd - weekdayOf(d) + 7) % 7));
const clearOfHolidays = (...days) => days.every(d => !isHolidayDay(d));
const NON_CRYPTO = ['EURUSD', 'XAUUSD', 'USOIL', 'NAS100', 'AAPL.US'];
const BREAK_SYMBOLS = ['EURUSD', 'XAUUSD', 'USOIL', 'NAS100'];
const yearsWhere = (from, to, ok) => Array.from({ length: to - from + 1 }, (_, i) => from + i).filter(ok);
const weekdayYear = (month, day) => y => {
  const wd = weekdayOf(Date.UTC(y, month, day) / DAY_MS);
  return wd >= 1 && wd <= 5;
};

/** Arbitrary closureShape over every name in CLOSURE_SHAPES, with random symbols and dates. */
export function arbClosureShape() {
  return fc.oneof(
    fc
      .record({ symbol: fc.constantFrom(...NON_CRYPTO), friday: arbWeekdayBetween(5, '2005-01-03', '2030-12-20') })
      .filter(({ friday }) => clearOfHolidays(friday, friday + 3))
      .map(({ symbol, friday }) => closureShape('weekend', { symbol, friday: dateOf(friday) })),
    fc
      .record({ symbol: fc.constantFrom(...BREAK_SYMBOLS), day: arbDayBetween('2005-01-03', '2030-12-20') })
      .filter(({ day }) => weekdayOf(day) >= 1 && weekdayOf(day) <= 4 && clearOfHolidays(day, day + 1))
      .map(({ symbol, day }) => closureShape('daily-break', { symbol, day: dateOf(day) })),
    fc
      .record({ symbol: fc.constantFrom(...NON_CRYPTO), year: fc.constantFrom(...yearsWhere(2005, 2030, weekdayYear(0, 1))) })
      .map(p => closureShape('new-year', p)),
    fc
      .record({ symbol: fc.constantFrom(...NON_CRYPTO), year: fc.constantFrom(...yearsWhere(2005, 2030, weekdayYear(11, 25))) })
      .map(p => closureShape('christmas', p)),
    fc.record({ symbol: fc.constantFrom('GER30', 'UK100', 'NAS100'), year: fc.integer({ min: 2001, max: 2030 }) }).map(p => closureShape('easter', p)),
    fc
      .record({
        symbol: fc.constantFrom('UK100', 'GER30'),
        year: fc.constantFrom(...yearsWhere(2005, 2030, y => [1, 2, 3].includes(weekdayOf(Date.UTC(y, 11, 24) / DAY_MS)))),
      })
      .map(p => closureShape('christmas-3day', p)),
    fc
      .record({ year: fc.constantFrom(...Object.keys(LUNAR_NEW_YEAR).map(Number)), days: fc.constantFrom(3, 4) })
      .map(p => closureShape('lunar-new-year', { symbol: 'HK33', ...p })),
    fc.constantFrom('NAS100', 'US30').map(symbol => closureShape('sept-2001', { symbol })),
    fc
      .record({
        symbol: fc.constantFrom('BTCUSD', 'ETHUSD'),
        saturday: arbWeekdayBetween(6, '2018-01-01', '2030-12-20'),
        days: fc.constantFrom('sat', 'sun', 'both'),
      })
      .map(({ symbol, saturday, days }) => closureShape('crypto-weekend', { symbol, saturday: dateOf(saturday), days })),
    fc
      .record({ symbol: fc.constantFrom('AAPL.US', 'TSLA.US'), day: arbDayBetween('2015-01-05', '2030-12-20') })
      .filter(({ day }) => weekdayOf(day) >= 1 && weekdayOf(day) <= 4 && clearOfHolidays(day, day + 1))
      .map(({ symbol, day }) => closureShape('equity-overnight', { symbol, day: dateOf(day) })),
  );
}

// --- Era fixtures ---

const era = e => Object.freeze({ ...e, price: Object.freeze({ ...e.price }) });

/**
 * Disconnected eras of one series, modeled on the evidence in bugfix.md and design.md.
 *   xauusd-15m         XAUUSD 15m: 2024-08-27..2024-10-02 rising 2,508 → 2,647, then
 *                      2026-10-19..FIXTURE_NOW falling 4,100 → 3,609 (Nov 17 lands near 3,870)
 *   usoil-15m          USOIL 15m: 2020-02-10..2020-03-17 near 40, then 2026-08-03..2026-08-31 near 82
 *   xauusd-2h-back-11  XAUUSD 2H shaped like history-v33-back-11.json: 2009-02-24..2009-09-09 ending
 *                      at close 991.2, then 2026-03-16..2026-03-18 opening at 5004.68
 * `from` and string `to` are inclusive UTC dates; a numeric `to` is an exclusive UTC ms bound.
 */
export const ERA_FIXTURES = Object.freeze({
  'xauusd-15m': Object.freeze({
    symbol: 'XAUUSD',
    tf: '15',
    eras: Object.freeze([
      era({ from: '2024-08-27', to: '2024-10-02', price: { start: 2508, end: 2647 }, seed: 101 }),
      era({ from: '2026-10-19', to: FIXTURE_NOW, price: { start: 4100, end: 3609 }, seed: 102 }),
    ]),
  }),
  'usoil-15m': Object.freeze({
    symbol: 'USOIL',
    tf: '15',
    eras: Object.freeze([
      era({ from: '2020-02-10', to: '2020-03-17', price: { start: 40, end: 40 }, seed: 201 }),
      era({ from: '2026-08-03', to: '2026-08-31', price: { start: 82, end: 82 }, seed: 202 }),
    ]),
  }),
  'xauusd-2h-back-11': Object.freeze({
    symbol: 'XAUUSD',
    tf: '120',
    snapshotKey: 'XAUUSD|120|back',
    eras: Object.freeze([
      era({ from: '2009-02-24', to: '2009-09-09', price: { start: 960, end: 991.2 }, lastClose: 991.2, seed: 301 }),
      era({ from: '2026-03-16', to: '2026-03-18', price: { start: 5004.68, end: 5010 }, firstOpen: 5004.68, seed: 302 }),
    ]),
  }),
});

const eraCache = new Map();

/**
 * Builds an ERA_FIXTURES entry (cached; fresh bar objects on every call). Returns
 * {name, symbol, tf, key, eras: [{from, to, bars, first, last, count}], older, newer, bars,
 * gapFrom, gapBefore, cursorInHole}: `gapFrom` is the older era's newest bar time, `gapBefore` the
 * newer era's oldest bar time and `cursorInHole` the scroll-left cursor gapBefore - 1 (E1).
 */
export function eraFixture(name) {
  const fx = ERA_FIXTURES[name];
  need(fx, `unknown era fixture ${name}`);
  let built = eraCache.get(name);
  if (!built) {
    built = fx.eras.map(e => makeBars({ symbol: fx.symbol, tf: fx.tf, from: e.from, to: e.to, price: e.price, firstOpen: e.firstOpen, lastClose: e.lastClose, seed: e.seed }));
    eraCache.set(name, built);
  }
  const eras = built.map((rows, i) => {
    const bars = rows.map(b => ({ ...b }));
    return { from: fx.eras[i].from, to: fx.eras[i].to, bars, first: bars[0], last: bars.at(-1), count: bars.length };
  });
  const [older, newer] = eras;
  return {
    name,
    symbol: fx.symbol,
    tf: fx.tf,
    key: `${fx.symbol}|${fx.tf}`,
    eras,
    older: older.bars,
    newer: newer.bars,
    bars: older.bars.concat(newer.bars),
    gapFrom: older.last.time,
    gapBefore: newer.first.time,
    cursorInHole: newer.first.time - 1,
  };
}

/**
 * A history-store snapshot shaped like history-v33-back-11.json: {k: 'XAUUSD|120|back', at, end,
 * rows}, rows = both eras of xauusd-2h-back-11 (about 1,700, under history-store's 5,400 limit).
 * `end` defaults to the cursor just before the next 2H bar. Write it to a temporary directory in
 * the test; never to the real FXCM folder.
 */
export function back11Snapshot({ at = FIXTURE_NOW, end } = {}) {
  const f = eraFixture('xauusd-2h-back-11');
  return { k: ERA_FIXTURES['xauusd-2h-back-11'].snapshotKey, at, end: end ?? f.bars.at(-1).time + 2 * HOUR_MS - 1, rows: f.bars };
}

// --- Era-jump oracle ---

export const ERA_JUMP_DAYS = 30;

/**
 * Test-only oracle for exploration tests on the unfixed code (before classifyBarGap exists): two
 * adjacent bars more than 30 calendar days apart belong to different eras. Exactly 30 days is not
 * a jump. Meant for intraday and D series: adjacent W bars are 7 days apart, but adjacent M bars
 * can be 31 days apart, so do not use it on M.
 */
export function isEraJump(prevTime, nextTime) {
  if (!Number.isFinite(prevTime) || !Number.isFinite(nextTime)) return false;
  return Math.abs(nextTime - prevTime) > ERA_JUMP_DAYS * DAY_MS;
}

/** Every adjacent pair of `bars` that isEraJump flags: [{index, prevTime, nextTime}], index = next bar. */
export function eraJumps(bars) {
  const out = [];
  for (let i = 1; i < (bars?.length ?? 0); i++) {
    if (isEraJump(bars[i - 1].time, bars[i].time)) out.push({ index: i, prevTime: bars[i - 1].time, nextTime: bars[i].time });
  }
  return out;
}
