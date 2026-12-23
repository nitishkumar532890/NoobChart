// One-off repair for the Azure FXCM candle store (fxcm-candle-sync-lag, Requirement 2.1).
//
// Before the fix, candle-db built live 2H/4H candles on the UTC grid, so it stored tick-built
// (volume-0) 2H/4H rows that FXCM never produces, such as the 4H 16:00 UTC winter bar between the
// official 14:00 and 18:00 bars. The official bars arrive under other times, so these rows are never
// overwritten. This script lists them and, with --apply, deletes them.
//
// A row is a candidate only when all of these hold:
//   - tf is '120' or '240' (stored as TEXT in the `bars` table)
//   - volume = 0. Official FXCM PriceHistoryAPI rows always have volume > 0 and are never touched
//     (Requirement 3.1).
//   - the symbol is not an equity CFD (isEquitySymbol). design.md does not say for the repair, so
//     the script uses the same exclusion as canonicalizeBars (Requirement 3.8).
//   - fxcmBucketTime(time, tf) !== time, i.e. the row is off the New York 17:00 session grid.
//
// Usage (on the VM, next to candle-db.mjs and canonical-bars.mjs):
//   node repair-candles.mjs [--db <path>] [--backup-dir <dir>] [--apply]
//
// Database path, first match wins:
//   1. --db <path>
//   2. CANDLE_DB_PATH (the variable server.mjs reads)
//   3. /var/lib/noobchart-fxcm/candles.db (the server.mjs default)
// The file must already exist; the script never creates a database. It reads no other environment
// variable, no key and no credential, and prints only file paths, row counts and bar times.
//
// Dry run (default): opens the database read-only (readOnly + PRAGMA query_only), prints the `bars`
// row count and the candidate counts per symbol and tf with their first and last bar time. Writes
// nothing.
//
// --apply:
//   1. BEGIN IMMEDIATE on a write connection. The write lock is held until the end, so the backup,
//      the counts and the delete all see the same rows.
//   2. Counts all rows and the candidates. No candidates: roll back, create no backup, exit 0.
//   3. VACUUM INTO '<backup dir>/<db file name>.backup-<UTC timestamp>.db' from a second, read-only
//      connection. The backup dir defaults to the database directory (--backup-dir overrides it and
//      must exist). The path is bound as an SQL parameter, so no quoting is needed. An existing file
//      is never overwritten: the script checks first and SQLite refuses a non-empty target.
//   4. Opens the backup read-only and checks that its `bars` row count and candidate count equal
//      the source. On a mismatch it rolls back, deletes nothing and exits 1.
//   5. Deletes the counted rows (each DELETE also requires volume = 0), checks that the deleted count
//      equals the counted rows and that the row count dropped by exactly that much, then COMMITs.
//      Any error rolls back and exits 1.
// The backup needs free disk space of about the database size.
//
// Exit codes: 0 success (including nothing to repair), 1 failure (nothing deleted), 2 bad arguments.
//
// Running next to the live server: candle-db opens the database in WAL mode with
// busy_timeout = 5000 ms. This script sets busy_timeout = 10000 ms on its own connections. The
// recommended procedure is to stop the service before --apply and start it afterwards (task 12.3
// decides). If the service keeps running, its writes wait on the write lock while the backup runs
// and fail with SQLITE_BUSY after 5 s. Run the repair only after the fixed candle-db.mjs is
// deployed and the service has restarted: a server on the old code keeps writing off-grid forming
// rows.
//
// Restoring deleted rows: attach the backup and copy them back, for example
//   ATTACH '<backup>' AS bk;
//   INSERT OR IGNORE INTO bars SELECT * FROM bk.bars WHERE tf IN ('120', '240') AND volume = 0;
// Never copy the backup over a live database whose -wal file still exists.
//
// Importing this module has no side effects. main() runs only when this file is the entry script.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { fxcmBucketTime, isEquitySymbol } from './canonical-bars.mjs';

export const DEFAULT_DB_PATH = '/var/lib/noobchart-fxcm/candles.db';
export const REPAIR_TFS = Object.freeze(['120', '240']);
const BUSY_TIMEOUT_MS = 10_000;

export const USAGE = [
  'usage: node repair-candles.mjs [--db <path>] [--backup-dir <dir>] [--apply]',
  `  --db <path>         candle database (default: $CANDLE_DB_PATH, then ${DEFAULT_DB_PATH})`,
  '  --backup-dir <dir>  where --apply writes the backup (default: the database directory)',
  '  --apply             back up the database, then delete the rows the dry run lists',
  '  -h, --help          show this help',
].join('\n');

// True for a stored row that the repair deletes: a non-equity, volume-0 2H/4H row whose time is
// not an FXCM bucket start.
export function isOffGridRow(row) {
  if (!row) return false;
  const tf = String(row.tf ?? '');
  if (!REPAIR_TFS.includes(tf)) return false;
  if (Number(row.volume) !== 0) return false;
  if (isEquitySymbol(row.symbol)) return false;
  const time = Number(row.time);
  if (!Number.isFinite(time)) return false;
  return fxcmBucketTime(time, tf) !== time;
}

// Candidate rows as { symbol, tf, time }, sorted by symbol, tf and time.
export function findOffGridRows(db) {
  const rows = db.prepare(`
    SELECT symbol, tf, time, volume FROM bars
    WHERE tf IN ('120', '240') AND volume = 0
    ORDER BY symbol, tf, time
  `).all();
  const out = [];
  for (const r of rows) {
    if (isOffGridRow(r)) out.push({ symbol: r.symbol, tf: r.tf, time: Number(r.time) });
  }
  return out;
}

// { total, bySeries: [{ symbol, tf, count, first, last }] } with first/last as bar times (ms).
export function summarizeRows(rows) {
  const bySeries = new Map();
  for (const r of rows) {
    const key = `${r.symbol}\u0000${r.tf}`;
    const s = bySeries.get(key);
    if (!s) bySeries.set(key, { symbol: r.symbol, tf: r.tf, count: 1, first: r.time, last: r.time });
    else {
      s.count += 1;
      if (r.time < s.first) s.first = r.time;
      if (r.time > s.last) s.last = r.time;
    }
  }
  const list = [...bySeries.values()].sort((a, b) =>
    a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : Number(a.tf) - Number(b.tf));
  return { total: rows.length, bySeries: list };
}

export function countOffGrid(db) {
  return summarizeRows(findOffGridRows(db));
}

function countBars(db) {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM bars').get()?.n || 0);
}

// Refuses to run when the New York time zone data is missing or wrong: without it fxcmBucketTime
// falls back to fixed offsets and would mark on-grid rows as off-grid.
export function checkGrid() {
  const cases = [
    // Winter (EST): 4H buckets at 22, 02, 06, 10, 14, 18 UTC.
    [Date.UTC(2026, 0, 6, 16, 30), '240', Date.UTC(2026, 0, 6, 14)],
    // Summer (EDT): 4H buckets at 21, 01, 05, 09, 13, 17 UTC; 2H at odd UTC hours.
    [Date.UTC(2026, 6, 7, 16, 30), '240', Date.UTC(2026, 6, 7, 13)],
    [Date.UTC(2026, 6, 7, 16, 30), '120', Date.UTC(2026, 6, 7, 15)],
  ];
  for (const [ms, tf, want] of cases) {
    if (fxcmBucketTime(ms, tf) !== want) {
      throw new Error('fxcmBucketTime self-check failed (America/New_York time zone data missing?)');
    }
  }
}

// 20261223T142100Z
export function utcStamp(now = Date.now()) {
  return `${new Date(now).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
}

export function backupPathFor(dbPath, now = Date.now(), backupDir = '') {
  const abs = path.resolve(String(dbPath));
  const dir = backupDir ? path.resolve(String(backupDir)) : path.dirname(abs);
  return path.join(dir, `${path.basename(abs)}.backup-${utcStamp(now)}.db`);
}

function openDb(file, { readOnly = false, queryOnly = false } = {}) {
  const db = new DatabaseSync(file, { readOnly });
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    // query_only also guards against a Node version that ignores the readOnly option.
    if (queryOnly) db.exec('PRAGMA query_only = ON');
  } catch (err) {
    try { db.close(); } catch {}
    throw err;
  }
  return db;
}

function isoTime(ms) {
  const d = new Date(ms);
  return Number.isFinite(d.getTime()) ? d.toISOString().replace('.000Z', 'Z') : String(ms);
}

function printSummary(log, totalRows, offGrid) {
  log(`repair-candles: bars rows ${totalRows}`);
  log(`repair-candles: off-grid volume-0 rows on 120/240 (equity CFDs excluded): ${offGrid.total}`);
  const width = Math.max(6, ...offGrid.bySeries.map(s => s.symbol.length));
  for (const s of offGrid.bySeries) {
    log(`  ${s.symbol.padEnd(width)}  ${s.tf.padStart(3)}  ${String(s.count).padStart(6)}  ${isoTime(s.first)} .. ${isoTime(s.last)}`);
  }
}

function dryRun(dbPath, log) {
  const db = openDb(dbPath, { readOnly: true, queryOnly: true });
  try {
    db.exec('BEGIN');
    let totalRows;
    let offGrid;
    try {
      totalRows = countBars(db);
      offGrid = countOffGrid(db);
    } finally {
      try { db.exec('ROLLBACK'); } catch {}
    }
    printSummary(log, totalRows, offGrid);
    log('repair-candles: dry run, nothing deleted. Re-run with --apply to back up and delete these rows.');
    return { dbPath, apply: false, totalRows, offGrid, backupPath: null, backupRows: null, deleted: 0, remainingRows: totalRows };
  } finally {
    db.close();
  }
}

function applyRepair(dbPath, { now, backupDir, log }) {
  const backupPath = backupPathFor(dbPath, now, backupDir);
  const dir = path.dirname(backupPath);
  if (!isDirectory(dir)) throw new Error(`backup directory not found: ${dir}`);
  if (existsSync(backupPath)) throw new Error(`backup file already exists: ${backupPath}`);

  const db = openDb(dbPath);
  let inTxn = false;
  let backupMade = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    inTxn = true;
    const totalRows = countBars(db);
    const rows = findOffGridRows(db);
    const offGrid = summarizeRows(rows);
    printSummary(log, totalRows, offGrid);
    if (!rows.length) {
      db.exec('ROLLBACK');
      inTxn = false;
      log('repair-candles: nothing to delete, no backup created.');
      return { dbPath, apply: true, totalRows, offGrid, backupPath: null, backupRows: null, deleted: 0, remainingRows: totalRows };
    }

    // A second connection reads the same committed rows while this one holds the write lock.
    const src = openDb(dbPath, { readOnly: true });
    try {
      backupMade = true;
      src.prepare('VACUUM INTO ?').run(backupPath);
    } finally {
      src.close();
    }
    const bk = openDb(backupPath, { readOnly: true, queryOnly: true });
    let backupRows;
    let backupOffGrid;
    try {
      backupRows = countBars(bk);
      backupOffGrid = findOffGridRows(bk).length;
    } finally {
      bk.close();
    }
    log(`repair-candles: backup ${backupPath} (bars rows ${backupRows})`);
    if (backupRows !== totalRows || backupOffGrid !== rows.length) {
      throw new Error(`backup check failed: backup has ${backupRows} rows and ${backupOffGrid} off-grid rows, source has ${totalRows} and ${rows.length}`);
    }

    const del = db.prepare('DELETE FROM bars WHERE symbol = ? AND tf = ? AND time = ? AND volume = 0');
    let deleted = 0;
    for (const r of rows) deleted += Number(del.run(r.symbol, r.tf, r.time).changes || 0);
    if (deleted !== rows.length) throw new Error(`deleted ${deleted} rows, expected ${rows.length}`);
    const remainingRows = countBars(db);
    if (remainingRows !== totalRows - deleted) {
      throw new Error(`row count after delete is ${remainingRows}, expected ${totalRows - deleted}`);
    }
    db.exec('COMMIT');
    inTxn = false;
    log(`repair-candles: deleted ${deleted} rows (bars rows ${totalRows} -> ${remainingRows})`);
    return { dbPath, apply: true, totalRows, offGrid, backupPath, backupRows, deleted, remainingRows };
  } catch (err) {
    if (inTxn) {
      try { db.exec('ROLLBACK'); } catch {}
    }
    if (backupMade && existsSync(backupPath)) err.message += ` (backup left at ${backupPath})`;
    throw err;
  } finally {
    db.close();
  }
}

function isDirectory(dir) {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

// Lists (dry run) or deletes (apply) the off-grid rows. Returns
//   { dbPath, apply, totalRows, offGrid: { total, bySeries }, backupPath, backupRows, deleted, remainingRows }
// and throws on any failure, after rolling back (nothing deleted).
export function repair(dbPath, { apply = false, now = Date.now(), backupDir = '', log = console.log } = {}) {
  if (!dbPath || !String(dbPath).trim()) throw new Error('no database path');
  const file = path.resolve(String(dbPath));
  let st;
  try {
    st = statSync(file);
  } catch {
    throw new Error(`database not found: ${file}`);
  }
  if (!st.isFile()) throw new Error(`database is not a file: ${file}`);
  checkGrid();
  log(`repair-candles: database ${file}`);
  log(`repair-candles: mode ${apply ? 'apply' : 'dry run (read-only)'}`);
  return apply ? applyRepair(file, { now, backupDir, log }) : dryRun(file, log);
}

// Parses CLI arguments. Only CANDLE_DB_PATH is read from `env`.
export function parseCliArgs(argv = [], env = {}) {
  const { values } = parseArgs({
    args: argv,
    options: {
      db: { type: 'string' },
      'backup-dir': { type: 'string' },
      apply: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.db !== undefined && !values.db.trim()) throw new Error('--db needs a path');
  if (values['backup-dir'] !== undefined && !values['backup-dir'].trim()) throw new Error('--backup-dir needs a path');
  const envPath = String(env?.CANDLE_DB_PATH || '').trim();
  return {
    dbPath: values.db || envPath || DEFAULT_DB_PATH,
    backupDir: values['backup-dir'] || '',
    apply: values.apply,
    help: values.help,
  };
}

// Returns the exit code: 0 success, 1 failure (nothing deleted), 2 bad arguments.
export function main(argv = process.argv.slice(2), env = process.env, { log = console.log, error = console.error, now = Date.now() } = {}) {
  let opts;
  try {
    opts = parseCliArgs(argv, env);
  } catch (err) {
    error(`repair-candles: ${err.message}`);
    error(USAGE);
    return 2;
  }
  if (opts.help) {
    log(USAGE);
    return 0;
  }
  try {
    repair(opts.dbPath, { apply: opts.apply, backupDir: opts.backupDir, now, log });
    return 0;
  } catch (err) {
    error(`repair-candles: failed: ${err.message}`);
    error('repair-candles: nothing was deleted');
    return 1;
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
