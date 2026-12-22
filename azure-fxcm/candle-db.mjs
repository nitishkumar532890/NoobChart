// Persistent SQLite WAL Candle Store (Node 22 built-in node:sqlite) for NoobChart Azure FXCM VPS.
// Stores ONLY sanitized canonical candles (rejects Demo shard spikes/echo stubs before persisting),
// builds live candles in real time from ForexConnect Offers ticks, and serves timeframe/pair
// switches in < 2ms with zero upstream wait.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  canonicalizeBars,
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

export function bucketTimeForTf(ms, tf) {
  if (tf === 'D') return nyTradingDayStartMs(nyTradingDayIndex(ms));
  if (tf === 'W') return nyTradingWeekStartMs(nyTradingWeekIndex(ms));
  if (tf === 'M') {
    const idx = nyTradingMonthIndex(ms);
    const y = Math.floor(idx / 12);
    const m = idx % 12;
    const prevLast = new Date(Date.UTC(y, m, 0));
    return nyTradingDayStartMs(Math.floor(prevLast.getTime() / 86_400_000) + 1);
  }
  const step = STEP_MS[tf];
  return step ? Math.floor(ms / step) * step : ms;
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

  function flushForming() {
    flushTimer = null;
    if (!dirtyForming.size) return;
    const keys = [...dirtyForming];
    dirtyForming.clear();
    db.exec('BEGIN');
    try {
      for (const fk of keys) {
        const bar = forming.get(fk);
        if (!bar) continue;
        const sep = fk.indexOf('|');
        const symbol = fk.slice(0, sep);
        const tf = fk.slice(sep + 1);
        upsertStmt.run(symbol, tf, Math.trunc(bar.time), bar.open, bar.high, bar.low, bar.close, Math.max(0, Number(bar.volume || 0)));
      }
      db.exec('COMMIT');
    } catch {
      try { db.exec('ROLLBACK'); } catch {}
    }
  }

  function onTick(symbol, time, bid) {
    if (!(bid > 0) || !(time > 0)) return;
    lastTickAtBySym.set(symbol, Date.now());
    for (const tf of LIVE_TFS) {
      const fk = `${symbol}|${tf}`;
      const cur = forming.get(fk);
      // Only maintain forming bars for series that have been hydrated at least once
      if (!cur) continue;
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
          const open = cur.close;
          forming.set(fk, { time: bucket, open, high: Math.max(open, bid), low: Math.min(open, bid), close: bid, volume: 0 });
          dirtyForming.add(fk);
        }
      }
    }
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
    // Deduplicate same calendar month (e.g. DST 10-31T21:00 vs 11-01T22:00) on Monthly reads.
    if (tf === 'M' && rows.length > 1) {
      const byM = new Map();
      for (const r of rows) byM.set(nyTradingMonthIndex(r.time), r);
      const deduped = [...byM.values()];
      return deduped.slice(-cap);
    }
    return rows.slice(-cap);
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

  return { putBars, getBars, getUpdatedAt, onTick, stats, close };
}
