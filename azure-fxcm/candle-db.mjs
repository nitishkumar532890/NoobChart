// Persistent SQLite WAL Candle Store (Node 22 built-in node:sqlite) for NoobChart Azure FXCM VPS.
// Stores ONLY sanitized canonical candles (rejects Demo shard spikes/echo stubs before persisting),
// builds live candles in real time from ForexConnect Offers ticks, and serves timeframe/pair
// switches in < 2ms with zero upstream wait.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  canonicalizeBars,
  classifyBarGap,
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

// True when a gap of class `cls` breaks a run at cut level `cut`: 'hole' breaks only at holes,
// 'suspect' (the default, used for historical reads) at suspect gaps and holes.
function breaksAtCut(cls, cut) {
  if (cut === 'hole') return cls === 'hole';
  return cls === 'suspect' || cls === 'hole';
}

// Newest connected run of `rowsDesc` (rows sorted newest first, as readToStmt returns them).
// Returns {run, gap}: `run` ascending, `gap` the first break walking back, or null.
//   - When `to > 0`, the cursor connection comes first: the newest row must connect to `to + 1`
//     (the oldest bar the client holds, or the requested time). A break there gives run = [] and
//     gap = {prevTime: rowsDesc[0].time, nextTime: to + 1, cls}.
//   - Otherwise the run walks back while rowsDesc[i + 1] connects to rowsDesc[i]; a break gives
//     gap = {prevTime: rowsDesc[i + 1].time, nextTime: rowsDesc[i].time, cls}.
// A gap breaks the run when classifyBarGap reaches the cut level and verdictOf(prevTime, nextTime)
// is not 'closure' (a suspect range FXCM confirmed empty). A pair whose verdict is 'seam' (an open
// seam below a full-page fill, FXCM may hold more bars there) always breaks the run, whatever its
// class, and is reported as gap.cls === 'seam'. The cursor check looks the seam up by the exact
// pair (rowsDesc[0].time, to + 1).
export function connectedRunDesc(rowsDesc, { to = 0, tf, symbol = '', cut = 'suspect', verdictOf = () => null } = {}) {
  const rows = Array.isArray(rowsDesc) ? rowsDesc : [];
  if (!rows.length) return { run: [], gap: null };
  const verdict = typeof verdictOf === 'function' ? verdictOf : () => null;
  const tfStr = String(tf ?? '');
  const breakOf = (prevTime, nextTime) => {
    const v = verdict(prevTime, nextTime);
    if (v === 'seam') return { prevTime, nextTime, cls: 'seam' };
    const cls = classifyBarGap(prevTime, nextTime, tfStr, symbol);
    if (!breaksAtCut(cls, cut) || v === 'closure') return null;
    return { prevTime, nextTime, cls };
  };
  const cursor = Number(to);
  if (cursor > 0) {
    const gap = breakOf(rows[0].time, cursor + 1);
    if (gap) return { run: [], gap };
  }
  let i = 0;
  let gap = null;
  for (; i + 1 < rows.length; i++) {
    gap = breakOf(rows[i + 1].time, rows[i].time);
    if (gap) break;
  }
  return { run: rows.slice(0, i + 1).reverse(), gap };
}

// Pure serve plan for a historical read (to > 0), first matching row wins:
//   gap.cls === 'seam', ready, fills < 2 -> {plan: 'fill', cursor: gap.nextTime - 1}  (open seam)
//   gap.cls === 'seam'                  -> {plan: 'answer', pending: true}  (run up to the seam,
//                                          no gap fields)
//   runCount >= min(need, 250)          -> {plan: 'db'}
//   gap and verdict === 'nodata'        -> {plan: 'answer', noData: true}  (answer with the gap fields)
//   not ready, or fills >= 2            -> {plan: 'answer', pending: Boolean(gap)}
//   otherwise                           -> {plan: 'fill', cursor}  (gap ? gap.nextTime - 1 : to)
// `runCount` is the connected run length (connectedRunDesc), `gap` its first break, `verdict` the
// cached verdict for that gap, `ready` the ingestor state and `fills` the FXCM fills already made
// for this request. `to` is the request cursor, used as the fill cursor when there is no gap.
export function historicalServePlan({ runCount = 0, need = 0, gap = null, verdict = null, ready = false, fills = 0, to = 0 } = {}) {
  const count = Number(runCount) || 0;
  const want = Number(need) || 0;
  // An open seam comes before 'db': a long run above a partly filled hole must not be served as
  // complete while FXCM may still hold the seam's bars.
  if (gap && gap.cls === 'seam') {
    if (ready && (Number(fills) || 0) < 2) return { plan: 'fill', cursor: gap.nextTime - 1 };
    return { plan: 'answer', pending: true };
  }
  if (count >= Math.min(want, 250)) return { plan: 'db' };
  if (gap && verdict === 'nodata') return { plan: 'answer', noData: true };
  if (!ready || (Number(fills) || 0) >= 2) return { plan: 'answer', pending: Boolean(gap) };
  return { plan: 'fill', cursor: gap ? gap.nextTime - 1 : Number(to) || 0 };
}

// Memory-only LRU of gap verdicts keyed by symbol|tf|prevTime|nextTime: 'closure' (a suspect range
// FXCM confirmed empty), 'nodata' (a hole FXCM confirmed empty) or 'seam' (an open seam below a
// full-page fill, not yet filled). A pair holds one verdict; a later set replaces it. At most `max`
// entries of all kinds; an entry expires `ttlMs` after it was set. Lost on restart.
export function createGapVerdicts({ max = 2048, ttlMs = 6 * 3_600_000, now = Date.now } = {}) {
  const cap = Math.max(1, Math.trunc(Number(max)) || 2048);
  const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : 6 * 3_600_000;
  const clock = typeof now === 'function' ? now : Date.now;
  const map = new Map(); // key -> {verdict, until}
  const keyOf = (symbol, tf, prevTime, nextTime) => `${symbol}|${tf}|${Math.trunc(Number(prevTime))}|${Math.trunc(Number(nextTime))}`;

  function get(symbol, tf, prevTime, nextTime) {
    const k = keyOf(symbol, tf, prevTime, nextTime);
    const e = map.get(k);
    if (!e) return null;
    if (clock() >= e.until) {
      map.delete(k);
      return null;
    }
    map.delete(k);
    map.set(k, e);
    return e.verdict;
  }

  function set(symbol, tf, prevTime, nextTime, verdict) {
    if (verdict !== 'closure' && verdict !== 'nodata' && verdict !== 'seam') return false;
    const k = keyOf(symbol, tf, prevTime, nextTime);
    map.delete(k);
    map.set(k, { verdict, until: clock() + ttl });
    while (map.size > cap) map.delete(map.keys().next().value);
    return true;
  }

  function del(symbol, tf, prevTime, nextTime) {
    return map.delete(keyOf(symbol, tf, prevTime, nextTime));
  }

  return {
    get,
    set,
    delete: del,
    get size() { return map.size; },
    clear() { map.clear(); },
  };
}

// Historical serve loop (design section 3), for reads with `to > 0`. It lives here instead of in
// server.mjs loadBars so tests can run it against a staged store; loadBars calls it with the real
// fetchRawResult.
//   deps.db              a createCandleDB store (getConnectedBars, putBars)
//   deps.verdicts        a createGapVerdicts cache, or null (no verdicts kept)
//   deps.fetchRawResult  (ticker, tf, to, maxBars) -> Promise<{rows, complete}>; `complete` is true
//                        only when the ingestor finished the request
//   deps.ready           boolean, or a function read before every fill (the ingestor state)
//   deps.refPrice        optional number or function, passed to putBars as today
//   req                  {symbol, tf, to, need}; `need` is the rows the request needs
// Loop: read the connected run (cut 'suspect', verdicts applied) and ask historicalServePlan.
//   'db'      serve the run.
//   'fill'    ask FXCM at the gap cursor (the open-seam cursor for a seam, or before the run when
//             there is no gap) for min(1200, max(300, need - run.length)) bars, store them with
//             putBars (touchMeta: false) and re-read. A fill consumes the seam it started from.
//             When the call completed:
//               - a full page (rows.length === requested) whose oldest row is newer than the next
//                 older stored row records a 'seam' verdict for that pair, whatever its gap class,
//                 and no closure or nodata;
//               - otherwise (short page, the fill reached the stored row, or no older stored row),
//                 a suspect gap or hole left right below the filled rows (the same pair when the
//                 fill returned nothing inside it) gets 'closure' (the run continues through it)
//                 or 'nodata'; and a full page that went past that side and stopped on a row the
//                 store did not hold (inside another range the store lacks) also records a 'seam'
//                 for (next older stored row, its oldest row).
//             A call that did not complete ends the loop with pending: true and no verdict, and
//             keeps any open seam. At most 2 fills per request.
//   'answer'  serve the run; with a 'nodata' hole, meta = {noData, gapBefore, gapFrom}; with an
//             unverified gap or a seam still open after 2 fills, meta = {pending: true}.
// Returns {bars, meta}; `bars` ascending, `meta` holds only keys that are set (empty for connected
// reads), so the response keeps {phase, count, bars} plus the optional gap fields.
export async function serveHistorical({ db, verdicts = null, fetchRawResult, ready = false, refPrice = 0 } = {}, { symbol, tf, to, need = 300 } = {}) {
  const tfStr = String(tf ?? '');
  const cursor = Math.trunc(Number(to) || 0);
  const want = Math.max(1, Math.min(5000, Math.trunc(Number(need) || 300)));
  const isReady = () => Boolean(typeof ready === 'function' ? ready() : ready);
  const refOf = () => {
    const v = Number(typeof refPrice === 'function' ? refPrice() : refPrice);
    return v > 0 ? v : 0;
  };
  const verdictOf = verdicts
    ? (prevTime, nextTime) => verdicts.get(symbol, tfStr, prevTime, nextTime)
    : () => null;
  const read = () => db.getConnectedBars(symbol, tfStr, cursor, want, { cut: 'suspect', verdictOf });
  const sameGap = (a, b) => Boolean(a && b && a.prevTime === b.prevTime && a.nextTime === b.nextTime);

  let { bars, gap } = read();
  let fills = 0;
  for (;;) {
    const verdict = gap ? verdictOf(gap.prevTime, gap.nextTime) : null;
    const plan = historicalServePlan({ runCount: bars.length, need: want, gap, verdict, ready: isReady(), fills, to: cursor });
    if (plan.plan === 'db') return { bars, meta: {} };
    if (plan.plan === 'answer') {
      if (plan.noData && gap) return { bars, meta: { noData: bars.length === 0, gapBefore: gap.nextTime, gapFrom: gap.prevTime } };
      return { bars, meta: plan.pending ? { pending: true } : {} };
    }
    // 'fill': without a gap the run is short because the store holds too few rows, so ask for the
    // bars before the run (the request cursor when the run is empty).
    const at = gap ? plan.cursor : (bars.length ? bars[0].time - 1 : cursor);
    const maxBars = Math.min(1200, Math.max(300, want - bars.length));
    fills += 1;
    let res = null;
    try {
      res = await fetchRawResult(symbol, tfStr, at, maxBars);
    } catch {
      res = null;
    }
    const rows = Array.isArray(res?.rows) ? res.rows : [];
    const ref = refOf();
    // `oldest` is the oldest filled row as stored (putBars canonicalizes the same way); whether the
    // store held it before the fill decides the reach-past seam below.
    const filled = verdicts && rows.length ? canonicalizeBars(rows, tfStr, symbol, { refPrice: ref, stripStaleFlatTail: false }) : [];
    const oldest = filled.length ? filled[0].time : null;
    const oldestWasStored = oldest != null && db.getBars(symbol, tfStr, oldest, 1).at(-1)?.time === oldest;
    if (rows.length) db.putBars(symbol, tfStr, rows, { refPrice: ref, touchMeta: false });
    const before = gap;
    // An incomplete fill keeps any open seam and records no verdict.
    if (res?.complete !== true) {
      ({ bars, gap } = read());
      return { bars, meta: { pending: true } };
    }
    if (verdicts) {
      // Open-seam rule. `prev` is the next older stored row below `oldest` after the store.
      const prev = oldest != null ? db.getBars(symbol, tfStr, oldest - 1, 1).at(-1) ?? null : null;
      // The stored row the fill had to reach: the older side of the gap it filled, else `prev`.
      const reachTo = before ? before.prevTime : prev?.time;
      const fullPage = rows.length >= maxBars;
      // The fill consumes the seam it started from, whatever the outcome below.
      if (before?.cls === 'seam') verdicts.delete?.(symbol, tfStr, before.prevTime, before.nextTime);
      if (fullPage && prev && oldest > prev.time && oldest > reachTo) {
        // A full page stops short of the older stored row: FXCM may hold more bars before
        // `oldest`, so the pair (prev, oldest) is an open seam whatever its gap class. No closure
        // or nodata for it; the loop fills it next while the fill budget allows.
        verdicts.set(symbol, tfStr, prev.time, oldest, 'seam');
      } else {
        // A short fill (FXCM has nothing older), a fill that reached the stored row, or no older
        // stored row: the seam it started from is closed. A suspect gap or hole left right below
        // the filled rows (the same pair when the fill returned nothing inside it) is a range FXCM
        // confirmed empty.
        // Reach-past seam: a full page that went past the older side of its gap and stopped on a
        // row the store did not hold lies inside another range the store lacks, so FXCM may hold
        // more bars between `prev` and `oldest`. That pair is an open seam whatever its class
        // (recorded first, so the read below never rates it as a closure); the gap the fill
        // covered still gets its closure or nodata. A page that ends on a row the store already
        // held leaves the pair below it as it was, so a walk where FXCM lacks the bars still ends.
        if (fullPage && prev && oldest > prev.time && !oldestWasStored) {
          verdicts.set(symbol, tfStr, prev.time, oldest, 'seam');
        }
        ({ bars, gap } = read());
        const below = gap && (sameGap(before, gap) || (oldest != null && gap.nextTime === oldest));
        if (below && (gap.cls === 'hole' || gap.cls === 'suspect')) {
          verdicts.set(symbol, tfStr, gap.prevTime, gap.nextTime, gap.cls === 'hole' ? 'nodata' : 'closure');
        }
      }
    }
    // A closure lets the run continue through the gap; a nodata verdict and an open seam are
    // handled by the plan on the next turn.
    ({ bars, gap } = read());
  }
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

  // getBars (unchanged, forming-bar merge and reanchorProvisional included) followed by
  // connectedRunDesc. Returns {bars, gap}: `bars` the newest connected run (ascending), `gap` its
  // first break or null. Server historical reads use cut 'suspect', live reads cut 'hole'.
  function getConnectedBars(symbol, tf, to = 0, limit = 300, { cut = 'suspect', verdictOf } = {}) {
    const rows = getBars(symbol, tf, to, limit);
    const { run, gap } = connectedRunDesc(rows.slice().reverse(), { to, tf, symbol, cut, verdictOf });
    return { bars: run, gap };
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

  return { putBars, getBars, getConnectedBars, getUpdatedAt, onTick, isFormingCurrent, stats, close };
}
