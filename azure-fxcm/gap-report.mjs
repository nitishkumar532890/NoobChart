// Read-only gap report for a copy of the Azure FXCM candle store (P0 history gaps, design
// section 4, task 22.4 dry run).
//
// Usage (next to candle-db.mjs and canonical-bars.mjs, on a COPY of the database):
//   node gap-report.mjs --db <copy.db> [--symbols XAUUSD,USOIL] [--tfs 15,60,D]
//
// For each symbol and timeframe it prints the row count, the era count, the holes and suspect gaps
// (classifyBarGap, design D1), the largest hole (dates only), and what the fixed server read would
// serve: the live read at the newest cursor (to = 0, cut 'hole') and the historical read at one
// cursor inside each listed hole (to = the newer era's first bar - 1, cut 'suspect'), together
// with the rows today's unfixed read returns there and the serve plan (historicalServePlan).
// Without --symbols/--tfs it reports every series in the `bars` table (at most MAX_SERIES).
//
// Read-only guarantees:
//   - The database is opened with `readOnly: true`, `PRAGMA query_only = ON`, and the SQLite URI
//     parameter `immutable=1`, so SQLite takes no locks and creates no -wal or -shm file next to
//     the copy. A plain read-only open of a WAL-mode file (the candle store sets journal_mode = WAL)
//     creates both files and leaves them behind.
//   - `immutable=1` ignores a -wal file, so a database whose -wal file holds data (a live store or
//     a raw copy of one) is refused: make the copy with `sqlite3 <db> ".backup '<copy>'"`.
//   - createCandleDB is NOT used: it creates the database directory, sets journal_mode = WAL and
//     runs CREATE TABLE, which all write. The report instead runs getBars' own SELECT statements
//     on the read-only handle and reuses the exported pure helpers (reanchorProvisional,
//     connectedRunDesc, historicalServePlan), so it serves what getConnectedBars serves on a
//     freshly started server (no in-memory tick-built forming bar).
//
// It reads no environment variable, no key and no credential, and prints only the database path,
// symbols, timeframes, counts and dates. Importing this module has no side effects: main() runs
// only when this file is the entry script.
import { DatabaseSync } from 'node:sqlite';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { connectedRunDesc, historicalServePlan, reanchorProvisional } from './candle-db.mjs';
import { classifyBarGap, missingTradingUnits, nyTradingMonthIndex } from './canonical-bars.mjs';

// Rows a read needs: the server's default depth (loadBars depth 300, needBase 300).
export const DEFAULT_NEED = 300;
// Holes listed (and checked with a cursor) per series, newest first.
export const MAX_HOLES_LISTED = 10;
// Series reported without --symbols/--tfs.
export const MAX_SERIES = 1000;
export const MAX_SYMBOLS = 64;
// Native FXCM timeframes in report order.
export const TF_ORDER = Object.freeze(['1', '2', '3', '5', '15', '30', '60', '120', '240', 'D', 'W', 'M']);
const TICKER_RE = /^[A-Z0-9._-]{1,48}$/; // the server's /bars ticker rule (server.mjs)
const SCAN_PAGE = 20_000;

export const USAGE = [
  'usage: node gap-report.mjs --db <copy.db> [--symbols XAUUSD,USOIL] [--tfs 15,60,D]',
  '  --db <path>        a copy of the candle database (opened read-only, never written)',
  '  --symbols <list>   comma-separated tickers (default: every symbol in the database)',
  `  --tfs <list>       comma-separated timeframes from ${TF_ORDER.join(',')} (default: every timeframe)`,
  '  -h, --help         show this help',
].join('\n');

// Gap units by timeframe, as missingTradingUnits counts them.
function unitWord(tf) {
  if (tf === 'W') return 'weeks';
  if (tf === 'M') return 'months';
  return 'trading days';
}

export function isoDate(ms) {
  const d = new Date(Number(ms));
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : String(ms);
}

function tfRank(tf) {
  const i = TF_ORDER.indexOf(tf);
  return i >= 0 ? i : TF_ORDER.length;
}

// Deterministic order: symbol ascending (code points), then TF_ORDER, then unknown timeframes by
// string.
export function compareSeries(a, b) {
  if (a.symbol !== b.symbol) return a.symbol < b.symbol ? -1 : 1;
  const ra = tfRank(a.tf);
  const rb = tfRank(b.tf);
  if (ra !== rb) return ra - rb;
  return a.tf < b.tf ? -1 : a.tf > b.tf ? 1 : 0;
}

function splitList(raw) {
  return String(raw).split(',').map(s => s.trim()).filter(Boolean);
}

// Parses CLI arguments; throws with a readable message. No environment variable is read.
export function parseCliArgs(argv = []) {
  const { values } = parseArgs({
    args: argv,
    options: {
      db: { type: 'string' },
      symbols: { type: 'string' },
      tfs: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) return { help: true, dbPath: '', symbols: null, tfs: null };
  if (values.db === undefined || !values.db.trim()) throw new Error('--db <path> is required');
  let symbols = null;
  if (values.symbols !== undefined) {
    symbols = [...new Set(splitList(values.symbols).map(s => s.toUpperCase()))];
    if (!symbols.length) throw new Error('--symbols needs at least one ticker');
    if (symbols.length > MAX_SYMBOLS) throw new Error(`--symbols accepts at most ${MAX_SYMBOLS} tickers`);
    const bad = symbols.find(s => !TICKER_RE.test(s));
    if (bad) throw new Error(`--symbols: invalid ticker ${JSON.stringify(bad.slice(0, 48))}`);
    symbols.sort();
  }
  let tfs = null;
  if (values.tfs !== undefined) {
    tfs = [...new Set(splitList(values.tfs).map(t => (/^[dwm]$/.test(t) ? t.toUpperCase() : t)))];
    if (!tfs.length) throw new Error('--tfs needs at least one timeframe');
    const bad = tfs.find(t => !TF_ORDER.includes(t));
    if (bad) throw new Error(`--tfs: unknown timeframe ${JSON.stringify(bad.slice(0, 8))} (use ${TF_ORDER.join(',')})`);
    tfs.sort((a, b) => tfRank(a) - tfRank(b));
  }
  return { help: false, dbPath: values.db, symbols, tfs };
}

// Opens `file` read-only without side effects (see the header). Throws a readable error for a
// missing, non-file or unreadable path, and for a database whose -wal file holds data.
export function openReadOnly(file) {
  const abs = path.resolve(String(file));
  let st;
  try {
    st = statSync(abs);
  } catch {
    throw new Error(`database not found: ${abs}`);
  }
  if (!st.isFile()) throw new Error(`database is not a file: ${abs}`);
  let walSize = 0;
  try {
    walSize = statSync(`${abs}-wal`).size;
  } catch {}
  if (walSize > 0) {
    throw new Error(`${abs}-wal holds data (live database or raw copy); report on a copy made with sqlite3 ".backup"`);
  }
  const url = pathToFileURL(abs);
  url.searchParams.set('immutable', '1');
  let db;
  try {
    db = new DatabaseSync(url, { readOnly: true });
  } catch (err) {
    throw new Error(`cannot open database ${abs}: ${err.message}`);
  }
  try {
    // query_only also guards against a Node version that ignores the readOnly option.
    db.exec('PRAGMA query_only = ON');
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bars'").get()
      ?? (() => { throw new Error('no `bars` table'); })();
  } catch (err) {
    try { db.close(); } catch {}
    throw new Error(`cannot read database ${abs}: ${err.message}`);
  }
  return { db, path: abs };
}

// Read-only access to the `bars` table. getBars runs the same SELECT statements, ordering and
// post-processing as candle-db getBars (reverse, reanchorProvisional, the M month dedup, the cap),
// without the server's in-memory forming bar. getConnectedBars then applies connectedRunDesc
// exactly like the candle-db method.
export function createReadOnlyReader(db) {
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
  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM bars WHERE symbol = ? AND tf = ?');
  const totalStmt = db.prepare('SELECT COUNT(*) AS n FROM bars');
  const firstSeriesStmt = db.prepare('SELECT symbol, tf FROM bars ORDER BY symbol, tf LIMIT 1');
  const nextSeriesStmt = db.prepare('SELECT symbol, tf FROM bars WHERE (symbol, tf) > (?, ?) ORDER BY symbol, tf LIMIT 1');
  const timesStmt = db.prepare(`
    SELECT time FROM bars WHERE symbol = ? AND tf = ? AND time > ?
    ORDER BY time LIMIT ${SCAN_PAGE}
  `);

  function getBars(symbol, tf, to = 0, limit = DEFAULT_NEED) {
    const cap = Math.max(1, Math.min(5000, Math.trunc(Number(limit) || 300)));
    const rows = to > 0
      ? readToStmt.all(symbol, tf, Math.trunc(to), cap)
      : readLatestStmt.all(symbol, tf, cap);
    if (!rows.length) return [];
    rows.reverse();
    const served = reanchorProvisional(rows, tf, symbol);
    if (tf === 'M' && served.length > 1) {
      const byM = new Map();
      for (const r of served) byM.set(nyTradingMonthIndex(r.time), r);
      return [...byM.values()].slice(-cap);
    }
    return served.slice(-cap);
  }

  function getConnectedBars(symbol, tf, to = 0, limit = DEFAULT_NEED, { cut = 'suspect', verdictOf } = {}) {
    const rows = getBars(symbol, tf, to, limit);
    const { run, gap } = connectedRunDesc(rows.slice().reverse(), { to, tf, symbol, cut, verdictOf });
    return { bars: run, gap };
  }

  // Every distinct (symbol, tf) in key order, at most `max`, by skip-scanning the primary key.
  function listSeries(max = MAX_SERIES) {
    const out = [];
    let row = firstSeriesStmt.get();
    while (row && out.length < max) {
      out.push({ symbol: String(row.symbol), tf: String(row.tf) });
      row = nextSeriesStmt.get(row.symbol, row.tf);
    }
    return { series: out, truncated: Boolean(row) };
  }

  // Calls fn(prevTime, nextTime) for every adjacent pair of stored bar times, ascending, in pages.
  function forEachGap(symbol, tf, fn) {
    let after = -Infinity;
    let prev = null;
    for (;;) {
      const page = timesStmt.all(symbol, tf, after === -Infinity ? Number.MIN_SAFE_INTEGER : after);
      for (const r of page) {
        const t = Number(r.time);
        if (prev !== null) fn(prev, t);
        prev = t;
      }
      if (page.length < SCAN_PAGE) break;
      after = prev;
    }
  }

  return {
    getBars,
    getConnectedBars,
    listSeries,
    forEachGap,
    countRows: (symbol, tf) => Number(countStmt.get(symbol, tf)?.n || 0),
    totalRows: () => Number(totalStmt.get()?.n || 0),
  };
}

// Report for one series. Times are bar times in ms; the formatter prints dates only.
//   { symbol, tf, rows, first, last, eras, holeCount, suspectCount, largestHole, holes,
//     newest: {count, first, last, gap}, inHoles: [{hole, cursor, count, first, last, gap,
//     legacyCount, legacyLast, plan}] }
// `holes` lists at most `maxHoles`, newest first; holeCount and largestHole cover all of them.
export function analyzeSeries(reader, symbol, tf, { need = DEFAULT_NEED, maxHoles = MAX_HOLES_LISTED } = {}) {
  const rows = reader.countRows(symbol, tf);
  const base = { symbol, tf, rows, first: null, last: null, eras: 0, holeCount: 0, suspectCount: 0, largestHole: null, holes: [], newest: null, inHoles: [] };
  if (!rows) return base;
  let holeCount = 0;
  let suspectCount = 0;
  let largestHole = null;
  let first = null;
  const recent = []; // newest `maxHoles` holes, oldest first while scanning
  reader.forEachGap(symbol, tf, (prevTime, nextTime) => {
    if (first === null) first = prevTime;
    const cls = classifyBarGap(prevTime, nextTime, tf, symbol);
    if (cls === 'suspect') suspectCount += 1;
    if (cls !== 'hole') return;
    holeCount += 1;
    const hole = { prevTime, nextTime, units: missingTradingUnits(prevTime, nextTime, tf, symbol) };
    // Ties keep the newer hole.
    if (!largestHole || hole.units >= largestHole.units) largestHole = hole;
    recent.push(hole);
    if (recent.length > maxHoles) recent.shift();
  });
  const holes = recent.reverse();
  const newestRow = reader.getBars(symbol, tf, 0, 1);
  const last = newestRow.length ? newestRow[0].time : null;
  // A single-row series has no adjacent pair, so its first time is its only time.
  if (first === null) first = last;
  const newestRead = reader.getConnectedBars(symbol, tf, 0, need, { cut: 'hole' });
  const summary = (bars, gap) => ({
    count: bars.length,
    first: bars.length ? bars[0].time : null,
    last: bars.length ? bars.at(-1).time : null,
    gap,
  });
  const inHoles = holes.map(hole => {
    const cursor = hole.nextTime - 1;
    const read = reader.getConnectedBars(symbol, tf, cursor, need, { cut: 'suspect' });
    const legacy = reader.getBars(symbol, tf, cursor, need);
    const plan = historicalServePlan({ runCount: read.bars.length, need, gap: read.gap, verdict: null, ready: true, fills: 0, to: cursor });
    return {
      hole,
      cursor,
      ...summary(read.bars, read.gap),
      legacyCount: legacy.length,
      legacyLast: legacy.length ? legacy.at(-1).time : null,
      plan,
    };
  });
  return {
    ...base,
    first,
    last,
    eras: holeCount + 1,
    holeCount,
    suspectCount,
    largestHole,
    holes,
    newest: summary(newestRead.bars, newestRead.gap),
    inHoles,
  };
}

// Reports for the requested series (all series in the store when both lists are null). Returns
// { totalRows, series: [report], truncated }.
export function buildReport(reader, { symbols = null, tfs = null, need = DEFAULT_NEED, maxHoles = MAX_HOLES_LISTED, maxSeries = MAX_SERIES } = {}) {
  let list;
  let truncated = false;
  if (symbols) {
    // Every requested symbol gets a block: with --tfs each requested timeframe, else the
    // timeframes it has in the store ('-' and "no rows" when it has none).
    const { series: present } = reader.listSeries(Number.MAX_SAFE_INTEGER);
    list = [];
    for (const symbol of symbols) {
      const own = tfs ?? [...new Set(present.filter(s => s.symbol === symbol).map(s => s.tf))];
      if (!own.length) list.push({ symbol, tf: '-' });
      for (const tf of own) list.push({ symbol, tf });
    }
  } else if (tfs) {
    // --tfs alone: the stored series on those timeframes.
    const { series: present } = reader.listSeries(Number.MAX_SAFE_INTEGER);
    list = present.filter(s => tfs.includes(s.tf));
  } else {
    ({ series: list, truncated } = reader.listSeries(maxSeries));
  }
  list = [...list].sort(compareSeries);
  if (list.length > maxSeries) {
    list = list.slice(0, maxSeries);
    truncated = true;
  }
  return {
    totalRows: reader.totalRows(),
    series: list.map(s => analyzeSeries(reader, s.symbol, s.tf, { need, maxHoles })),
    truncated,
  };
}

function gapText(gap) {
  if (!gap) return 'no gap';
  return `${gap.cls} ${isoDate(gap.prevTime)} .. ${isoDate(gap.nextTime)}`;
}

function rangeText(r) {
  return r.count ? `${r.count} bars ${isoDate(r.first)} .. ${isoDate(r.last)}` : '0 bars';
}

function planText(r) {
  const p = r.plan;
  if (p.plan === 'db') return 'plan db (served from the store)';
  if (p.plan === 'fill') {
    const tail = r.gap && r.gap.cls === 'hole'
      ? `; if FXCM has no bars there: noData, gapBefore ${isoDate(r.gap.nextTime)}, gapFrom ${isoDate(r.gap.prevTime)}`
      : r.gap ? '; if FXCM has no bars there: closure verdict, the run continues' : '';
    return `plan fill from FXCM at ${isoDate(p.cursor)}${tail}`;
  }
  return p.noData ? 'plan answer noData' : `plan answer${p.pending ? ' pending' : ''}`;
}

// Plain-text block for one series report.
export function formatSeries(r) {
  const lines = [`${r.symbol} ${r.tf}`];
  if (!r.rows) {
    lines.push('  no rows');
    return lines.join('\n');
  }
  const unit = unitWord(r.tf);
  lines.push(`  rows ${r.rows}, eras ${r.eras}, holes ${r.holeCount}, suspect gaps ${r.suspectCount}`);
  lines.push(`  range ${isoDate(r.first)} .. ${isoDate(r.last)}`);
  lines.push(r.largestHole
    ? `  largest hole ${isoDate(r.largestHole.prevTime)} .. ${isoDate(r.largestHole.nextTime)} (${r.largestHole.units} ${unit} missing)`
    : '  largest hole none');
  r.holes.forEach((h, i) => {
    lines.push(`  hole ${i + 1}: ${isoDate(h.prevTime)} .. ${isoDate(h.nextTime)} (${h.units} ${unit} missing)`);
  });
  if (r.holeCount > r.holes.length) lines.push(`  ... ${r.holeCount - r.holes.length} older holes not listed`);
  lines.push(`  serves at newest cursor (live, cut hole): ${rangeText(r.newest)}, ${gapText(r.newest.gap)}`);
  r.inHoles.forEach((h, i) => {
    lines.push(`  serves in hole ${i + 1}, cursor ${isoDate(h.cursor)} (historical, cut suspect): ${rangeText(h)}, ${gapText(h.gap)}`);
    lines.push(`    unfixed read there: ${h.legacyCount} rows${h.legacyCount ? ` ending ${isoDate(h.legacyLast)}` : ''}; ${planText(h)}`);
  });
  return lines.join('\n');
}

// Full plain-text report.
export function formatReport(report, { dbPath = '', need = DEFAULT_NEED } = {}) {
  const head = [
    `gap-report: database ${dbPath} (read-only)`,
    `gap-report: bars rows ${report.totalRows}, series reported ${report.series.length}, need ${need} bars per read`,
  ];
  if (report.truncated) head.push(`gap-report: series list truncated at ${report.series.length}; pass --symbols/--tfs`);
  return [head.join('\n'), ...report.series.map(formatSeries)].join('\n\n');
}

// Returns the exit code: 0 success, 1 failure (database missing or unreadable), 2 bad arguments.
// No environment variable is read.
export function main(argv = process.argv.slice(2), { log = console.log, error = console.error } = {}) {
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    error(`gap-report: ${err.message}`);
    error(USAGE);
    return 2;
  }
  if (opts.help) {
    log(USAGE);
    return 0;
  }
  let handle;
  try {
    handle = openReadOnly(opts.dbPath);
  } catch (err) {
    error(`gap-report: ${err.message}`);
    return 1;
  }
  try {
    const reader = createReadOnlyReader(handle.db);
    handle.db.exec('BEGIN');
    let report;
    try {
      report = buildReport(reader, { symbols: opts.symbols, tfs: opts.tfs });
    } finally {
      try { handle.db.exec('ROLLBACK'); } catch {}
    }
    log(formatReport(report, { dbPath: handle.path }));
    return 0;
  } catch (err) {
    error(`gap-report: failed: ${err.message}`);
    return 1;
  } finally {
    try { handle.db.close(); } catch {}
  }
}

function isEntryScript() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(path.resolve(entry)) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryScript()) process.exitCode = main();
