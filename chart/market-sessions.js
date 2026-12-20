const DAY_MS = 86_400_000;

// Major fixed/observed holidays (YYYY-MM-DD in exchange timezone)
const US_HOLIDAYS = new Set([
  '2025-01-01', '2025-01-20', '2025-02-17', '2025-04-18', '2025-05-26',
  '2025-06-19', '2025-07-04', '2025-09-01', '2025-11-27', '2025-12-25',
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
  '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31',
  '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]);

const GLOBAL_FX_HOLIDAYS = new Set([
  '2025-01-01', '2025-12-25',
  '2026-01-01', '2026-12-25',
  '2027-01-01', '2027-12-25',
]);

const INDIA_NSE_HOLIDAYS = new Set([
  '2025-02-26', '2025-03-14', '2025-03-31', '2025-04-10', '2025-04-14',
  '2025-04-18', '2025-05-01', '2025-08-15', '2025-08-27', '2025-10-02',
  '2025-10-21', '2025-10-22', '2025-11-05', '2025-12-25',
  '2026-01-26', '2026-03-03', '2026-03-26', '2026-03-31', '2026-04-03',
  '2026-04-14', '2026-05-01', '2026-05-28', '2026-06-26', '2026-09-14',
  '2026-10-02', '2026-10-20', '2026-11-10', '2026-11-24', '2026-12-25',
]);

const dtfCache = new Map();
function getDtf(timeZone) {
  let dtf = dtfCache.get(timeZone);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    dtfCache.set(timeZone, dtf);
  }
  return dtf;
}

function tzPartsAt(utcMs, timeZone) {
  const parts = getDtf(timeZone).formatToParts(utcMs);
  const out = {};
  for (const p of parts) {
    if (p.type !== 'literal') out[p.type] = p.value;
  }
  const dayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: Number(out.year),
    month: Number(out.month),
    day: Number(out.day),
    hour: Number(out.hour),
    minute: Number(out.minute),
    second: Number(out.second),
    weekday: dayMap[out.weekday] ?? 0,
    dateStr: `${out.year}-${out.month}-${out.day}`,
  };
}

/** Convert local wall-clock YYYY-MM-DD HH:MM inside `timeZone` to exact UTC epoch ms (DST-accurate). */
function zonedTimeToUtcMs(year, month, day, hour, minute, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const p = tzPartsAt(guess, timeZone);
  const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
  const diff = guess - localAsUtc;
  let exact = guess + diff;
  const p2 = tzPartsAt(exact, timeZone);
  const localAsUtc2 = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, 0, 0);
  if (localAsUtc2 !== guess) {
    exact += guess - localAsUtc2;
  }
  return exact;
}

function addDaysYmd(year, month, day, deltaDays) {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const dd = d.getUTCDate();
  return {
    year: y,
    month: m,
    day: dd,
    weekday: d.getUTCDay(),
    dateStr: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`,
  };
}

const US_EQUITY_TICKERS = new Set(['NVDA', 'TSLA', 'AAPL', 'MSFT', 'AMZN', 'META', 'GOOGL', 'GOOG', 'NFLX', 'AMD', 'SPY', 'QQQ']);
const CRYPTO_RE = /(?:^|:)(?:BTC|ETH|SOL|XRP|BNB|ADA|DOGE|AVAX|DOT|LINK|LTC|BCH|SHIB|UNI|ATOM|SUI|TON|NEAR|ARB|OP|MATIC|PEPE|PAXG)(?:USD|USDT|USDC|BTC|ETH)?$/i;
const METALS_CFD_RE = /XAU|XAG|GOLD|SILVER|XPT|XPD|WTI|BRENT|XTI|XBR|OIL|NATGAS|XNG|NAS100|USTEC|US500|SPX|US30|DOW|GER40|DAX|DE30|DE40|UK100|FTSE|JP225|HK50|FRA40|AUS200/i;
const INDIA_RE = /^INDIA:|NIFTY|BANKNIFTY|FINNIFTY|SENSEX|INDIAVIX|RELIANCE|TCS|HDFCBANK|ICICIBANK|SBIN|INFY/i;

export function resolveSymbolSession(ticker, hintedType = '') {
  const raw = String(ticker || '').trim().toUpperCase();
  const clean = raw.includes(':') ? raw.split(':').pop() : raw;
  const kind = String(hintedType || '').toLowerCase();

  if (kind === 'fx_1700') {
    return { schedule: 'fx_1700_1700', type: 'forex', timezone: 'America/New_York', session: '1700-1700' };
  }
  if (kind === 'crypto' || CRYPTO_RE.test(clean)) {
    return { schedule: 'crypto_24x7', type: 'crypto', timezone: 'Etc/UTC', session: '24x7' };
  }
  if (INDIA_RE.test(raw)) {
    return { schedule: 'india_nse', type: /NIFTY|SENSEX|VIX/.test(clean) ? 'index' : 'stock', timezone: 'Asia/Kolkata', session: '0915-1530' };
  }
  if (kind === 'stock' || US_EQUITY_TICKERS.has(clean)) {
    return { schedule: 'us_equity', type: 'stock', timezone: 'America/New_York', session: '0930-1600' };
  }
  if (kind === 'commodity' || kind === 'index' || METALS_CFD_RE.test(clean)) {
    return { schedule: 'cfd_1800_1700', type: /NAS|USTEC|US500|US30|GER|DE30|UK100|SPX|JP225|HK50/.test(clean) ? 'index' : 'commodity', timezone: 'America/New_York', session: '1800-1700' };
  }
  return { schedule: 'fx_1700_1700', type: 'forex', timezone: 'America/New_York', session: '1700-1700' };
}

/**
 * Generate TradingView-compatible calendar intervals `[openUtcMs, closeUtcMs]`
 * matching regular and extended hours across Crypto, Forex, Metals/Indices CFDs, US Equities, and India NSE.
 */
export function getMarketCalendarWindows(ticker, { from, to, session = 'regular', type = '' } = {}) {
  const spec = resolveSymbolSession(ticker, type);
  const fromMs = Number.isFinite(from) ? from : Date.now() - 4 * DAY_MS;
  const toMs = Number.isFinite(to) ? to : Date.now() + 10 * DAY_MS;
  if (spec.schedule === 'crypto_24x7') {
    return [[fromMs, toMs]];
  }

  const tz = spec.timezone;
  const startParts = tzPartsAt(fromMs - 2 * DAY_MS, tz);
  const totalDays = Math.ceil((toMs - fromMs) / DAY_MS) + 6;
  const windows = [];

  for (let i = 0; i <= totalDays; i++) {
    const cur = addDaysYmd(startParts.year, startParts.month, startParts.day, i);
    const wd = cur.weekday; // 0=Sun, 1=Mon..5=Fri, 6=Sat
    const next = addDaysYmd(cur.year, cur.month, cur.day, 1);

    if (spec.schedule === 'india_nse') {
      if (wd === 0 || wd === 6 || INDIA_NSE_HOLIDAYS.has(cur.dateStr)) continue;
      const startH = session === 'extended' ? 9 : 9;
      const startM = session === 'extended' ? 0 : 15;
      const sMs = zonedTimeToUtcMs(cur.year, cur.month, cur.day, startH, startM, tz);
      const eMs = zonedTimeToUtcMs(cur.year, cur.month, cur.day, 15, 30, tz);
      if (eMs > fromMs && sMs < toMs) windows.push([sMs, eMs]);
      continue;
    }

    if (spec.schedule === 'us_equity') {
      if (wd === 0 || wd === 6 || US_HOLIDAYS.has(cur.dateStr)) continue;
      const sMs = session === 'extended'
        ? zonedTimeToUtcMs(cur.year, cur.month, cur.day, 4, 0, tz)
        : zonedTimeToUtcMs(cur.year, cur.month, cur.day, 9, 30, tz);
      const eMs = session === 'extended'
        ? zonedTimeToUtcMs(cur.year, cur.month, cur.day, 20, 0, tz)
        : zonedTimeToUtcMs(cur.year, cur.month, cur.day, 16, 0, tz);
      if (eMs > fromMs && sMs < toMs) windows.push([sMs, eMs]);
      continue;
    }

    if (spec.schedule === 'fx_1700_1700') {
      // Sun..Thu 17:00 ET -> next day 17:00 ET (closed Fri 17:00 ET -> Sun 17:00 ET, and Jan 1 / Dec 25)
      if (wd === 5 || wd === 6) continue;
      if (GLOBAL_FX_HOLIDAYS.has(cur.dateStr) && wd !== 0) continue;
      const sMs = zonedTimeToUtcMs(cur.year, cur.month, cur.day, 17, 0, tz);
      const eMs = zonedTimeToUtcMs(next.year, next.month, next.day, 17, 0, tz);
      if (eMs > fromMs && sMs < toMs) windows.push([sMs, eMs]);
      continue;
    }

    if (spec.schedule === 'cfd_1800_1700') {
      // Sun..Thu 18:00 ET -> next day 17:00 ET (daily break 17:00-18:00 ET; closed Fri 17:00 ET -> Sun 18:00 ET)
      if (wd === 5 || wd === 6) continue;
      if (GLOBAL_FX_HOLIDAYS.has(cur.dateStr) && wd !== 0) continue;
      const sMs = zonedTimeToUtcMs(cur.year, cur.month, cur.day, 18, 0, tz);
      const eMs = zonedTimeToUtcMs(next.year, next.month, next.day, 17, 0, tz);
      if (eMs > fromMs && sMs < toMs) windows.push([sMs, eMs]);
    }
  }

  return windows;
}

/**
 * Synchronously compute TradingView-compatible market status (`open` | `pre` | `post` | `closed` | `holiday`)
 * for immediate statusline accuracy before async metadata/symbolInfo resolves.
 */
export function computeCurrentMarketStatus(ticker, hintedType = '', nowMs = Date.now()) {
  const spec = resolveSymbolSession(ticker, hintedType);
  if (spec.schedule === 'crypto_24x7') return 'open';

  const tz = spec.timezone;
  const nowParts = tzPartsAt(nowMs, tz);
  const wd = nowParts.weekday;

  if (spec.schedule === 'india_nse') {
    if (wd === 0 || wd === 6) return 'closed';
    if (INDIA_NSE_HOLIDAYS.has(nowParts.dateStr)) return 'holiday';
  } else if (spec.schedule === 'us_equity') {
    if (wd === 0 || wd === 6) return 'closed';
    if (US_HOLIDAYS.has(nowParts.dateStr)) return 'holiday';
  } else if (wd !== 0 && wd !== 6 && GLOBAL_FX_HOLIDAYS.has(nowParts.dateStr)) {
    return 'holiday';
  }

  const regWindows = getMarketCalendarWindows(ticker, {
    from: nowMs - 3 * DAY_MS,
    to: nowMs + 3 * DAY_MS,
    session: 'regular',
    type: hintedType,
  });
  for (const [s, e] of regWindows) {
    if (nowMs >= s && nowMs < e) return 'open';
  }

  if (spec.schedule === 'us_equity') {
    const preStart = zonedTimeToUtcMs(nowParts.year, nowParts.month, nowParts.day, 4, 0, tz);
    const regStart = zonedTimeToUtcMs(nowParts.year, nowParts.month, nowParts.day, 9, 30, tz);
    const regEnd = zonedTimeToUtcMs(nowParts.year, nowParts.month, nowParts.day, 16, 0, tz);
    const postEnd = zonedTimeToUtcMs(nowParts.year, nowParts.month, nowParts.day, 20, 0, tz);
    if (nowMs >= preStart && nowMs < regStart) return 'pre';
    if (nowMs >= regEnd && nowMs < postEnd) return 'post';
  }

  return 'closed';
}

const sessionAnchorCache = new Map();
let lastSessionWin = null; // { key, start, end }

function getAnchoredTzDayStart(utcMs, tz, openHour, openMinute, cacheKeyPrefix) {
  if (lastSessionWin && lastSessionWin.key === cacheKeyPrefix && utcMs >= lastSessionWin.start && utcMs < lastSessionWin.end) {
    return lastSessionWin.start;
  }
  const p = tzPartsAt(utcMs, tz);
  const afterOpen = p.hour > openHour || (p.hour === openHour && p.minute >= openMinute);
  const sessDay = afterOpen
    ? { year: p.year, month: p.month, day: p.day, dateStr: p.dateStr }
    : addDaysYmd(p.year, p.month, p.day, -1);
  const fullKey = `${cacheKeyPrefix}|${sessDay.dateStr}`;
  let anchor = sessionAnchorCache.get(fullKey);
  if (anchor === undefined) {
    anchor = zonedTimeToUtcMs(sessDay.year, sessDay.month, sessDay.day, openHour, openMinute, tz);
    sessionAnchorCache.set(fullKey, anchor);
    if (sessionAnchorCache.size > 512) {
      const oldest = sessionAnchorCache.keys().next().value;
      if (oldest) sessionAnchorCache.delete(oldest);
    }
  }
  const nextDay = addDaysYmd(sessDay.year, sessDay.month, sessDay.day, 1);
  const nextKey = `${cacheKeyPrefix}|${nextDay.dateStr}`;
  let nextAnchor = sessionAnchorCache.get(nextKey);
  if (nextAnchor === undefined) {
    nextAnchor = zonedTimeToUtcMs(nextDay.year, nextDay.month, nextDay.day, openHour, openMinute, tz);
    sessionAnchorCache.set(nextKey, nextAnchor);
  }
  lastSessionWin = { key: cacheKeyPrefix, start: anchor, end: nextAnchor };
  return anchor;
}

/**
 * Compute exact TradingView exchange-session start UTC ms for the trading day containing `utcMs`.
 */
export function getSessionAnchorUtcMs(utcMs, ticker = '', hintedType = '') {
  const spec = resolveSymbolSession(ticker, hintedType);
  if (spec.schedule === 'crypto_24x7') {
    return Math.floor(utcMs / DAY_MS) * DAY_MS;
  }
  if (spec.schedule === 'cfd_1800_1700') {
    return getAnchoredTzDayStart(utcMs, 'America/New_York', 18, 0, 'cfd_1800');
  }
  if (spec.schedule === 'fx_1700_1700') {
    return getAnchoredTzDayStart(utcMs, 'America/New_York', 17, 0, 'fx_1700');
  }
  if (spec.schedule === 'us_equity') {
    return getAnchoredTzDayStart(utcMs, 'America/New_York', 9, 30, 'us_eq');
  }
  if (spec.schedule === 'india_nse') {
    return getAnchoredTzDayStart(utcMs, 'Asia/Kolkata', 9, 15, 'in_nse');
  }
  return Math.floor(utcMs / DAY_MS) * DAY_MS;
}

/**
 * Compute the TradingView-aligned candle bucket start UTC ms for `utcMs` and interval `bucketMs`.
 */
export function computeSessionBarBucket(utcMs, bucketMs, ticker = '', hintedType = '') {
  if (!Number.isFinite(utcMs) || !Number.isFinite(bucketMs) || bucketMs <= 0) return utcMs;
  const spec = resolveSymbolSession(ticker, hintedType);
  if (bucketMs >= 28 * DAY_MS) {
    const months = Math.max(1, Math.round(bucketMs / (30 * DAY_MS)));
    if (spec.schedule === 'crypto_24x7') {
      const d = new Date(utcMs);
      const mBucket = Math.floor(d.getUTCMonth() / months) * months;
      return Date.UTC(d.getUTCFullYear(), mBucket, 1, 0, 0, 0, 0);
    }
    if (spec.schedule === 'fx_1700_1700' || spec.schedule === 'cfd_1800_1700') {
      const openH = spec.schedule === 'cfd_1800_1700' ? 18 : 17;
      const p = tzPartsAt(utcMs, 'America/New_York');
      const td = p.hour >= openH ? addDaysYmd(p.year, p.month, p.day, 1) : { year: p.year, month: p.month, day: p.day };
      const mBucket = Math.floor((td.month - 1) / months) * months + 1;
      const prevEve = addDaysYmd(td.year, mBucket, 1, -1);
      return zonedTimeToUtcMs(prevEve.year, prevEve.month, prevEve.day, openH, 0, 'America/New_York');
    }
    const tz = spec.schedule === 'india_nse' ? 'Asia/Kolkata' : 'America/New_York';
    const openH = 9;
    const openM = spec.schedule === 'india_nse' ? 15 : 30;
    const p = tzPartsAt(utcMs, tz);
    const mBucket = Math.floor((p.month - 1) / months) * months + 1;
    return zonedTimeToUtcMs(p.year, mBucket, 1, openH, openM, tz);
  }
  if (bucketMs >= 7 * DAY_MS) {
    const weeks = Math.max(1, Math.round(bucketMs / (7 * DAY_MS)));
    if (spec.schedule === 'crypto_24x7') {
      const d = new Date(utcMs);
      const monDiff = (d.getUTCDay() + 6) % 7;
      const monUtc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - monDiff, 0, 0, 0, 0);
      if (weeks === 1) return monUtc;
      const epochMon = Date.UTC(1970, 0, 5, 0, 0, 0, 0);
      const wkIdx = Math.floor((monUtc - epochMon) / (7 * DAY_MS));
      return epochMon + Math.floor(wkIdx / weeks) * weeks * 7 * DAY_MS;
    }
    if (spec.schedule === 'fx_1700_1700' || spec.schedule === 'cfd_1800_1700') {
      const openH = spec.schedule === 'cfd_1800_1700' ? 18 : 17;
      const p = tzPartsAt(utcMs, 'America/New_York');
      const td = p.hour >= openH
        ? addDaysYmd(p.year, p.month, p.day, 1)
        : { year: p.year, month: p.month, day: p.day, weekday: p.weekday };
      const sun = addDaysYmd(td.year, td.month, td.day, -td.weekday);
      const sunAnchor = zonedTimeToUtcMs(sun.year, sun.month, sun.day, openH, 0, 'America/New_York');
      if (weeks === 1) return sunAnchor;
      const wkIdx = Math.floor((Date.UTC(sun.year, sun.month - 1, sun.day) - Date.UTC(1970, 0, 4)) / (7 * DAY_MS));
      const baseSun = new Date(Date.UTC(1970, 0, 4) + Math.floor(wkIdx / weeks) * weeks * 7 * DAY_MS);
      return zonedTimeToUtcMs(baseSun.getUTCFullYear(), baseSun.getUTCMonth() + 1, baseSun.getUTCDate(), openH, 0, 'America/New_York');
    }
    const tz = spec.schedule === 'india_nse' ? 'Asia/Kolkata' : 'America/New_York';
    const openH = 9;
    const openM = spec.schedule === 'india_nse' ? 15 : 30;
    const p = tzPartsAt(utcMs, tz);
    const mon = addDaysYmd(p.year, p.month, p.day, -((p.weekday + 6) % 7));
    return zonedTimeToUtcMs(mon.year, mon.month, mon.day, openH, openM, tz);
  }
  if (bucketMs >= DAY_MS) {
    if (spec.schedule === 'crypto_24x7') return Math.floor(utcMs / bucketMs) * bucketMs;
    const dayAnchor = getSessionAnchorUtcMs(utcMs, ticker, hintedType);
    if (bucketMs === DAY_MS) return dayAnchor;
    const days = Math.max(2, Math.round(bucketMs / DAY_MS));
    const dayIdx = Math.floor((dayAnchor + 12 * 3_600_000) / DAY_MS);
    const groupDay = Math.floor(dayIdx / days) * days;
    return getSessionAnchorUtcMs(groupDay * DAY_MS + 12 * 3_600_000, ticker, hintedType);
  }
  if (spec.schedule === 'crypto_24x7') {
    if (DAY_MS % bucketMs === 0) return Math.floor(utcMs / bucketMs) * bucketMs;
    const dayStart = Math.floor(utcMs / DAY_MS) * DAY_MS;
    return dayStart + Math.floor((utcMs - dayStart) / bucketMs) * bucketMs;
  }
  if (spec.schedule === 'cfd_1800_1700' || spec.schedule === 'fx_1700_1700') {
    if (bucketMs <= 3_600_000 && 3_600_000 % bucketMs === 0) {
      return Math.floor(utcMs / bucketMs) * bucketMs;
    }
    const anchor = getSessionAnchorUtcMs(utcMs, ticker, hintedType);
    return anchor + Math.floor(Math.max(0, utcMs - anchor) / bucketMs) * bucketMs;
  }
  if (spec.schedule === 'india_nse') {
    if (bucketMs <= 900_000 && 900_000 % bucketMs === 0) {
      return Math.floor(utcMs / bucketMs) * bucketMs;
    }
    const anchor = getSessionAnchorUtcMs(utcMs, ticker, hintedType);
    return anchor + Math.floor(Math.max(0, utcMs - anchor) / bucketMs) * bucketMs;
  }
  if (spec.schedule === 'us_equity') {
    if (bucketMs <= 1_800_000 && 1_800_000 % bucketMs === 0) {
      return Math.floor(utcMs / bucketMs) * bucketMs;
    }
    const anchor = getSessionAnchorUtcMs(utcMs, ticker, hintedType);
    return anchor + Math.floor(Math.max(0, utcMs - anchor) / bucketMs) * bucketMs;
  }
  return Math.floor(utcMs / bucketMs) * bucketMs;
}

/**
 * Return true when `prevTime` and `nextTime` are consecutive intra-session bars
 * (same trading session, no market-close/weekend/daily-break gap).
 */
export function isContiguousSessionBar(prevTime, nextTime, intervalMs, ticker = '', hintedType = '') {
  if (!Number.isFinite(prevTime) || !Number.isFinite(nextTime) || !Number.isFinite(intervalMs) || intervalMs <= 0) {
    return false;
  }
  if (nextTime <= prevTime) return false;
  const spec = resolveSymbolSession(ticker, hintedType);
  if (intervalMs > DAY_MS) {
    return spec.schedule === 'crypto_24x7' && nextTime - prevTime <= intervalMs * 1.6;
  }
  if (intervalMs === DAY_MS) {
    if (spec.schedule === 'crypto_24x7') return nextTime - prevTime <= DAY_MS * 1.5;
    if (spec.schedule === 'fx_1700_1700') {
      // Mid-week FX rollover days (Sun->Mon..Thu, <=28h apart) are continuous; Fri->Sun (72h) preserves real weekend gaps.
      if (nextTime - prevTime <= 28 * 3_600_000) {
        const nextP = tzPartsAt(nextTime, 'America/New_York');
        return !GLOBAL_FX_HOLIDAYS.has(nextP.dateStr);
      }
    }
    return false;
  }
  const maxGapMs = intervalMs < 60_000
    ? Math.max(intervalMs * 4, 60_000)
    : intervalMs * 1.5;
  if (nextTime - prevTime > maxGapMs) return false;
  if (spec.schedule === 'crypto_24x7') return true;
  if (!ticker && !hintedType) return true;
  const prevAnchor = getSessionAnchorUtcMs(prevTime, ticker, hintedType);
  const nextAnchor = getSessionAnchorUtcMs(nextTime, ticker, hintedType);
  if (prevAnchor === nextAnchor) return true;
  if (spec.schedule === 'fx_1700_1700') {
    // FX is continuous Mon-Thu across the 17:00 ET rollover; only Fri->Sun weekends and Jan 1 / Dec 25 break continuity.
    if (nextAnchor - prevAnchor <= 26 * 3_600_000) {
      const nextP = tzPartsAt(nextTime, 'America/New_York');
      if (!GLOBAL_FX_HOLIDAYS.has(nextP.dateStr)) return true;
    }
    return false;
  }
  return false;
}

/**
 * Ensure every contiguous intra-session bar opens at the previous bar's close
 * while preserving genuine session/overnight/weekend gaps and clamping H/L.
 */
export function alignContiguousBars(bars, intervalMs, ticker = '', hintedType = '') {
  if (!Array.isArray(bars) || !bars.length) return bars;
  const out = new Array(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.open) || !Number.isFinite(b.close)) {
      out[i] = b;
      continue;
    }
    const prev = i > 0 ? out[i - 1] : null;
    let open = b.open;
    if (prev && Number.isFinite(prev.close) && isContiguousSessionBar(prev.time, b.time, intervalMs, ticker, hintedType)) {
      open = prev.close;
    }
    const ocMax = Math.max(open, b.close);
    const ocMin = Math.min(open, b.close);
    const high = Number.isFinite(b.high) ? Math.max(b.high, ocMax) : ocMax;
    const low = Number.isFinite(b.low) ? Math.min(b.low, ocMin) : ocMin;
    out[i] = (open === b.open && high === b.high && low === b.low)
      ? b
      : { ...b, open, high, low };
  }
  return out;
}
