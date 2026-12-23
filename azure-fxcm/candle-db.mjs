// Persistent SQLite WAL Candle Store (Node 22 built-in node:sqlite) for NoobChart Azure FXCM VPS.
// Stores ONLY sanitized canonical candles (rejects Demo shard spikes/echo stubs before persisting),
// builds live candles in real time from ForexConnect Offers ticks, and serves timeframe/pair
// switches in < 2ms with zero upstream wait.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  canonicalizeBars,
  fxcmBucketTime,
  isContiguousBar,
  isEquitySymbol,
  isProvisionalBar,
  nyTradingDayIndex,
  nyTradingDayStartMs,
  nyTradingWeekIndex,
  nyTradingWeekStartMs,
  nyTradingMonthIndex,
} from './canonical-bars.mjs';

const STEP_MS = {
  '1': 60_000,
  '2': 120_000,
  '3': 180_000,
  '5': 300_000,
  '15': 900_000,
  '30': 1_800_000,
  '60': 3_600_000,
  '120': 7_200_000,
  '240': 14_400_000,
  D: 86_400_000,
  W: 604_800_000,
  M: 2_592_000_000,
};

const LIVE_TFS = ['1', '5', '15', '30', '60', '120', '240', 'D', 'W', 'M'];
const CAL_TFS = new Set(['D', 'W', 'M']);
const DAY_MS = 86_400_000;
// A symbol counts as ticking (for isFormingCurrent) when its last tick arrived within this window.
const FORMING_TICK_MS = 30_000;
// hasUnsettledClosed: a volume-0 closed row counts once its period ended this long ago.
const UNSETTLED_GRACE_MS = 2_000;
// hasUnsettledClosed looks at this many rows at the tail, the forming (last) row excluded.
const UNSETTLED_TAIL_ROWS = 5;

// Kept for compatibility. Every bucket comes from the shared FXCM grid in canonical-bars.mjs:
// 2H/4H on the New York 17:00 session grid, D/W/M on the session calendar (unchanged), 1m–1h on
// the UTC grid (unchanged).
export function bucketTimeForTf(ms, tf) {
  return fxcmBucketTime(ms, tf);
}

// End of the period that starts at `time` on `tf` (start of the next bucket).
function periodEndMs(time, tf) {
  if (tf === 'D') return nyTradingDayStartMs(nyTradingDayIndex(time) + 1);
  if (tf === 'W') return nyTradingWeekStartMs(nyTradingWeekIndex(time) + 1);
  if (tf === 'M') {
    const idx = nyTradingMonthIndex(time) + 1;
    return nyTradingDayStartMs(Date.UTC(Math.floor(idx / 12), idx % 12, 1) / DAY_MS);
  }
  return time + (STEP_MS[tf] || (Number(tf) > 0 ? Number(tf) * 60_000 : 60_000));
}

// Read-path re-anchoring of provisional (tick-built, volume-0) rows. FXCM opens a bar at the
// previous bar's close in almost every case, so a non-equity provisional row that directly follows
// its predecessor (isContiguousBar) is served with open = predecessor close and its high/low
// widened to include that open, until the official bar replaces it. Official rows, equity CFD rows,
// the first row and non-contiguous rows are returned unchanged (same objects). Rows are processed
// in order, so the predecessor is the already re-anchored row (its close never changes). Returns a
// new array and never mutates the input rows. Widening also includes the close, which equals
// max(high, open) / min(low, open) for any valid row.
export function reanchorProvisional(rows, tf, symbol = '') {
  if (!Array.isArray(rows)) return [];
  const out = rows.slice();
  if (out.length < 2 || isEquitySymbol(symbol)) return out;
  const tfStr = String(tf ?? '');
  for (let i = 1; i < out.length; i++) {
    const row = out[i];
    const prev = out[i - 1];
    if (!row || !isProvisionalBar(row, symbol)) continue;
    if (!Number.isFinite(prev?.close) || !isContiguousBar(prev, row, tfStr)) continue;
    const open = prev.close;
    const high = Math.max(row.high, open, row.close);
    const low = Math.min(row.low, open, row.close);
    if (open !== row.open || high !== row.high || low !== row.low) {
      out[i] = { ...row, open, high, low };
    }
  }
  return out;
}

// True when one of the last UNSETTLED_TAIL_ROWS rows, the last (forming) row excluded, is
// provisional (volume 0) and its period ended more than 2 s before `now`. Such a row still waits
// for the official FXCM bar, so the series must not be served from SQLite without a refresh.
// `symbol` is optional: when given, equity CFD rows are never unsettled (isProvisionalBar).
export function hasUnsettledClosed(rows, tf, now = Date.now(), symbol = '') {
  if (!Array.isArray(rows) || rows.length < 2) return false;
  const tfStr = String(tf ?? '');
  const last = rows.length - 1;
  for (let i = Math.max(0, rows.length - UNSETTLED_TAIL_ROWS); i < last; i++) {
    const b = rows[i];
    if (!b || !Number.isFinite(b.time) || !isProvisionalBar(b, symbol)) continue;
    if (now - periodEndMs(b.time, tfStr) > UNSETTLED_GRACE_MS) return true;
  }
  return false;
}

// Pure serve policy for loadBars in server.mjs. Returns
//   'db'   answer from SQLite, no PriceHistoryAPI refresh
//   'swr'  answer from SQLite and refresh from PriceHistoryAPI in the background
//   'sync' refresh from PriceHistoryAPI first, then answer from SQLite
// Live reads (to = 0), first matching row wins:
//   not enough cached rows, or tail stale                      -> sync
//   fresh by today's rule and no unsettled closed row          -> db
//   forming bar current and tail not stale (any age)           -> swr
//   today's swrEligible rule                                   -> swr
//   otherwise                                                  -> sync
// Historical reads (to > 0) keep today's rule: enough cached rows -> db, otherwise sync.
// Inputs (all facts gathered by server.mjs):
//   to              request cursor, 0 for live reads
//   tf              base timeframe read from SQLite (D/W/M use the calendar thresholds)
//   cachedCount     rows db.getBars returned for the request
//   needBase        rows the request needs
//   staleTail       isLiveTailStale(cached, tf, now, symbol) (live reads)
//   ageMs           now - db.getUpdatedAt(symbol, tf)
//   ticksFlowing    any tick arrived within 30 s
//   formingCurrent  db.isFormingCurrent(symbol, tf, now)
//   unsettledClosed hasUnsettledClosed(cached, tf, now, symbol)
// The ingestor phase is not an input: server.mjs only refreshes while the ingestor is ready.
export function liveServeMode({
  to = 0,
  tf = '',
  cachedCount = 0,
  needBase = 300,
  staleTail = false,
  ageMs = Infinity,
  ticksFlowing = false,
  formingCurrent = false,
  unsettledClosed = false,
} = {}) {
  const count = Number(cachedCount) || 0;
  const need = Number(needBase) || 0;
  if (Number(to) > 0) return count >= Math.min(need, 250) ? 'db' : 'sync';
  const isCal = CAL_TFS.has(String(tf ?? ''));
  const hasEnough = count >= Math.min(need, isCal ? 120 : 250) && !staleTail;
  if (!hasEnough) return 'sync';
  const age = Number(ageMs);
  if (age < (isCal ? 90_000 : 12_000) && !unsettledClosed) return 'db';
  if (formingCurrent) return 'swr';
  if (age < (isCal ? 600_000 : (ticksFlowing ? 180_000 : 45_000))) return 'swr';
  return 'sync';
}

// Gate for the background PriceHistoryAPI refresh that server.mjs starts in 'swr' mode. A refresh
// starts only when none is in flight for the series (bgRefreshSet), fewer than `maxQueued`
// snapshot requests wait in the ingestor queue, and the last refresh of the series started or
// finished at least `minIntervalMs` ago. A `lastAt` in the future (wall clock moved back) does not
// block the refresh.
export function bgRefreshAllowed({
  inflight = false,
  queued = 0,
  lastAt = 0,
  now = Date.now(),
  minIntervalMs = 2_000,
  maxQueued = 8,
} = {}) {
  if (inflight) return false;
  if (!(Number(queued) < maxQueued)) return false;
  const since = Number(now) - (Number(lastAt) || 0);
  return !(Number(lastAt) > 0 && since >= 0 && since < minIntervalMs);
}

export function createCandleDB(dbPath = '/var/lib/noobchart-fxcm/candles.db') {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA cache_size = -16384;
    PRAGMA temp_store = MEMORY;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS bars (
      symbol TEXT NOT NULL,
      tf TEXT NOT NULL,
      time INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (symbol, tf, time)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS meta (
      symbol TEXT NOT NULL,
      tf TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (symbol, tf)
    ) WITHOUT ROWID;
  `);

  const upsertStmt = db.prepare(`
    INSERT INTO bars (symbol, tf, time, open, high, low, close, volume)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(symbol, tf, time) DO UPDATE SET
      open = excluded.open,
      high = excluded.high,
      low = excluded.low,
      close = excluded.close,
      volume = excluded.volume
  `);
  const upsertMetaStmt = db.prepare(`
    INSERT INTO meta (symbol, tf, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(symbol, tf) DO UPDATE SET updated_at = excluded.updated_at
  `);
  const readToStmt = db.prepare(`
    SELECT time, open, high, low, close, volume FROM bars
    WHERE symbol = ? AND tf = ? AND time <= ?
    ORDER BY time DESC LIMIT ?
  `);
  const readLatestStmt = db.prepare(`
    SELECT time, open, high, low, close, volume FROM bars
    WHERE symbol = ? AND tf = ?
    ORDER BY time DESC LIMIT ?
  `);
  const metaStmt = db.prepare(`SELECT updated_at FROM meta WHERE symbol = ? AND tf = ?`);
  const countStmt = db.prepare(`SELECT COUNT(*) AS n FROM bars`);
  let flushTimer = null;

  const forming = new Map(); // "SYM|TF" -> bar
  const dirtyForming = new Set();
  const lastTickAtBySym = new Map();

  function putBars(symbol, tf, rows, { refPrice = 0, touchMeta = true, fetchedAt = 0 } = {}) {
    if (!Array.isArray(rows) || !rows.length) return 0;
    const clean = canonicalizeBars(rows, tf, symbol, { refPrice, stripStaleFlatTail: false });
    if (!clean.length) return 0;
    const fk = `${symbol}|${tf}`;
    const cur = forming.get(fk);
    const tail = clean[clean.length - 1];
    const lastTickAt = lastTickAtBySym.get(symbol) || 0;
    // Never let an older PriceHistoryAPI snapshot rewind a newer tick-driven forming candle.
    let mergedTail = tail;
    if (cur && tail.time === cur.time) {
      const tickNewer = fetchedAt > 0 && lastTickAt >= fetchedAt;
      const hi = Math.max(cur.high, tail.high, tickNewer ? cur.close : tail.close);
      const lo = Math.min(cur.low, tail.low, tickNewer ? cur.close : tail.close);
      mergedTail = {
        time: tail.time,
        open: tail.open,
        high: hi,
        low: lo,
        close: tickNewer ? cur.close : tail.close,
        volume: Math.max(Number(cur.volume || 0), Number(tail.volume || 0)),
      };
    }
    db.exec('BEGIN');
    try {
      for (let i = 0; i < clean.length; i++) {
        const b = i === clean.length - 1 ? mergedTail : clean[i];
        if (!Number.isFinite(b.time) || !Number.isFinite(b.open) || !Number.isFinite(b.high) || !Number.isFinite(b.low) || !Number.isFinite(b.close)) continue;
        if (b.low <= 0 || b.high < Math.max(b.open, b.close) || b.low > Math.min(b.open, b.close)) continue;
        // Skip overwriting a newer live forming bar with an older bar timestamp.
        if (cur && b.time === cur.time && cur.time > tail.time) continue;
        upsertStmt.run(symbol, tf, Math.trunc(b.time), b.open, b.high, b.low, b.close, Math.max(0, Number(b.volume || 0)));
      }
      if (touchMeta) upsertMetaStmt.run(symbol, tf, Date.now());
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch {}
      throw err;
    }
    if (!cur || mergedTail.time > cur.time || mergedTail.time === cur.time) {
      forming.set(fk, { ...mergedTail });
    }
    return clean.length;
  }

  // Writes forming bar states ([symbol, tf, bar] entries) in one transaction, with the same upsert
  // as before. A forming bar never replaces an official row with a tick-built one: putBars merges
  // an official row for the forming bucket into the forming bar (official open and volume) or
  // replaces the forming bar with a newer official tail, so a volume-0 forming bar never shares its
  // time with an official row. A failed write (for example after close()) is rolled back and
  // ignored, so it never throws into the tick handler or the flush timer.
  function writeFormingBars(entries) {
    if (!entries.length) return;
    try {
      db.exec('BEGIN');
      for (const [symbol, tf, bar] of entries) {
        upsertStmt.run(symbol, tf, Math.trunc(bar.time), bar.open, bar.high, bar.low, bar.close, Math.max(0, Number(bar.volume || 0)));
      }
      db.exec('COMMIT');
    } catch {
      try { db.exec('ROLLBACK'); } catch {}
    }
  }

  function flushForming() {
    flushTimer = null;
    if (!dirtyForming.size) return;
    const entries = [];
    for (const fk of dirtyForming) {
      const bar = forming.get(fk);
      if (!bar) continue;
      const sep = fk.indexOf('|');
      entries.push([fk.slice(0, sep), fk.slice(sep + 1), bar]);
    }
    dirtyForming.clear();
    writeFormingBars(entries);
  }

  function onTick(symbol, time, bid) {
    if (!(bid > 0) || !(time > 0)) return;
    lastTickAtBySym.set(symbol, Date.now());
    // Forming bars this tick closed while they still had unflushed ticks.
    let closed = null;
    for (const tf of LIVE_TFS) {
      const fk = `${symbol}|${tf}`;
      const cur = forming.get(fk);
      // Only maintain forming bars for series that have been hydrated at least once
      if (!cur) continue;
      // FXCM grid: a 16:30 UTC winter tick on 4H updates the official 14:00 bar (no 16:00 bar).
      const bucket = bucketTimeForTf(time, tf);
      if (bucket < cur.time) continue;
      if (bucket === cur.time) {
        if (bid > cur.high) cur.high = bid;
        if (bid < cur.low) cur.low = bid;
        cur.close = bid;
        dirtyForming.add(fk);
      } else {
        // Only roll seamlessly on contiguous period transitions
        const step = STEP_MS[tf] || 60_000;
        const contiguous = tf === 'M'
          ? nyTradingMonthIndex(bucket) === nyTradingMonthIndex(cur.time) + 1
          : (['D', 'W'].includes(tf) || bucket - cur.time <= step * 2);
        if (contiguous) {
          // The 1.5 s flush only writes the current forming bar, so ticks applied to this bar
          // since the last flush would be lost once it is replaced. Store its final state now
          // (at most once per series and bucket, all rolls of this tick in one transaction).
          if (dirtyForming.has(fk)) (closed ??= []).push([symbol, tf, cur]);
          const open = cur.close;
          forming.set(fk, { time: bucket, open, high: Math.max(open, bid), low: Math.min(open, bid), close: bid, volume: 0 });
          dirtyForming.add(fk);
        }
      }
    }
    if (closed) writeFormingBars(closed);
    if (!flushTimer && dirtyForming.size) {
      flushTimer = setTimeout(flushForming, 1500);
      flushTimer.unref?.();
    }
  }

  function getBars(symbol, tf, to = 0, limit = 300) {
    const cap = Math.max(1, Math.min(5000, Math.trunc(Number(limit) || 300)));
    const rows = to > 0
      ? readToStmt.all(symbol, tf, Math.trunc(to), cap)
      : readLatestStmt.all(symbol, tf, cap);
    if (!rows.length) return [];
    rows.reverse();
    if (!to) {
      const cur = forming.get(`${symbol}|${tf}`);
      if (cur && rows.at(-1).time === cur.time) {
        const last = rows[rows.length - 1];
        rows[rows.length - 1] = {
          ...last,
          high: Math.max(last.high, cur.high),
          low: Math.min(last.low, cur.low),
          close: cur.close,
          volume: Math.max(Number(last.volume || 0), Number(cur.volume || 0)),
        };
      } else if (cur && cur.time > rows.at(-1).time) {
        rows.push({ ...cur });
      }
    }
    // Serve provisional rows opened at the previous close (stored rows are not changed).
    const served = reanchorProvisional(rows, tf, symbol);
    // Deduplicate same calendar month (e.g. DST 10-31T21:00 vs 11-01T22:00) on Monthly reads.
    if (tf === 'M' && served.length > 1) {
      const byM = new Map();
      for (const r of served) byM.set(nyTradingMonthIndex(r.time), r);
      const deduped = [...byM.values()];
      return deduped.slice(-cap);
    }
    return served.slice(-cap);
  }

  // True when the series has a tick-maintained forming bar for the current period (the FXCM bucket
  // of `now` on 1m–4H, the current trading day, week or month on D/W/M) and the symbol ticked
  // within 30 s. Live ticks then keep the series current even when PriceHistoryAPI has not
  // refreshed it recently.
  function isFormingCurrent(symbol, tf, now = Date.now()) {
    const tfStr = String(tf ?? '');
    const cur = forming.get(`${symbol}|${tfStr}`);
    if (!cur || !Number.isFinite(cur.time) || !Number.isFinite(now)) return false;
    const lastTickAt = lastTickAtBySym.get(symbol) || 0;
    if (!(lastTickAt > 0) || now - lastTickAt >= FORMING_TICK_MS) return false;
    if (tfStr === 'D') return nyTradingDayIndex(cur.time) === nyTradingDayIndex(now);
    if (tfStr === 'W') return nyTradingWeekIndex(cur.time) === nyTradingWeekIndex(now);
    if (tfStr === 'M') return nyTradingMonthIndex(cur.time) === nyTradingMonthIndex(now);
    return cur.time === fxcmBucketTime(now, tfStr);
  }

  function getUpdatedAt(symbol, tf) {
    return Number(metaStmt.get(symbol, tf)?.updated_at || 0);
  }

  function stats() {
    return { bars: Number(countStmt.get()?.n || 0), formingSeries: forming.size };
  }

  function close() {
    if (flushTimer) clearTimeout(flushTimer);
    flushForming();
    try { db.close(); } catch {}
  }

  return { putBars, getBars, getUpdatedAt, onTick, isFormingCurrent, stats, close };
}
