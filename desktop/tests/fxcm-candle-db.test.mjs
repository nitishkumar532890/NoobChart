// Example tests for the Azure candle store helpers added by the FXCM candle sync bugfix
// (.kiro/specs/fxcm-candle-sync-lag, task 6.1): reanchorProvisional, hasUnsettledClosed,
// isFormingCurrent, the liveServeMode decision table, and the rollover write in onTick (a closed
// forming bar is stored with its last tick even when the 1.5 s flush has not run yet). Task 6.6
// adds the full liveServeMode decision table and the azure-fxcm/repair-candles.mjs tests (dry run,
// --apply with backup, a second --apply, the CLI). Property 3 lives in fxcm-sync-fix.test.mjs.
//
// candle-db is staged into a temp directory (VM layout) and uses ':memory:' databases, or a file
// database inside a temp directory where a test reopens it. The repair tests use file databases
// under os.tmpdir() only, never /var/lib. No test reads azure.key or opens a network connection.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stageServer } from './helpers/stage-server.mjs';

const SERVER_SRC = new URL('../../azure-fxcm/server.mjs', import.meta.url);

const M = 60_000;
const H = 3_600_000;
// Tuesday 22 Dec 2026, winter: the FXCM trading day started Mon 21 Dec 22:00 UTC.
const utc = (h, m = 0, s = 0) => Date.UTC(2026, 11, 22, h, m, s);
const plain = b => b && ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
const hm = ms => new Date(ms).toISOString().slice(11, 16);

describe('candle-db serve helpers', () => {
  let staged;
  before(async () => { staged = await stageServer(); });
  after(() => staged?.cleanup());

  test('reanchorProvisional opens contiguous provisional rows at the previous close', () => {
    const { reanchorProvisional } = staged.candleDb;
    const rows = [
      { time: utc(18, 20), open: 82.57, high: 82.59, low: 82.565, close: 82.585, volume: 37 },
      { time: utc(18, 21), open: 82.585, high: 82.596, low: 82.58, close: 82.59, volume: 29 },
      { time: utc(18, 22), open: 82.595, high: 82.598, low: 82.593, close: 82.593, volume: 0 },
    ];
    const input = structuredClone(rows);
    const out = reanchorProvisional(rows, '1', 'USOIL');
    assert.deepEqual(rows, input, 'input rows are not mutated');
    assert.notEqual(out, rows, 'a new array is returned');
    assert.equal(out[0], rows[0], 'official rows are returned as they are');
    assert.equal(out[1], rows[1]);
    assert.deepEqual(plain(out[2]), { time: utc(18, 22), open: 82.59, high: 82.598, low: 82.59, close: 82.593, volume: 0 });

    // A provisional row after a gap longer than two steps keeps its open.
    const gap = [rows[1], { ...rows[2], time: utc(18, 24) }];
    assert.deepEqual(reanchorProvisional(gap, '1', 'USOIL'), gap);
    // Equity CFDs keep today's behavior.
    assert.deepEqual(reanchorProvisional(rows, '1', 'AAPL.US'), rows);
    // 4H: the provisional 18:00 bar follows the official 14:00 bar on the NY grid.
    const h4 = [
      { time: utc(14), open: 2645.3, high: 2651.0, low: 2643.0, close: 2649.8, volume: 6100 },
      { time: utc(18), open: 2652.6, high: 2653.1, low: 2652.0, close: 2652.4, volume: 0 },
    ];
    assert.deepEqual(plain(reanchorProvisional(h4, '240', 'XAUUSD')[1]), { time: utc(18), open: 2649.8, high: 2653.1, low: 2649.8, close: 2652.4, volume: 0 });
  });

  test('hasUnsettledClosed flags a volume-0 closed row whose period ended more than 2 s ago', () => {
    const { hasUnsettledClosed } = staged.candleDb;
    const bar = (time, volume) => ({ time, open: 1.1, high: 1.1002, low: 1.0998, close: 1.1001, volume });
    const rows = [bar(utc(18, 18), 9), bar(utc(18, 19), 8), bar(utc(18, 20), 7), bar(utc(18, 21), 0), bar(utc(18, 22), 0)];
    // 18:21 ended at 18:22:00.
    assert.equal(hasUnsettledClosed(rows, '1', utc(18, 22, 2)), false, 'within the 2 s grace');
    assert.equal(hasUnsettledClosed(rows, '1', utc(18, 22, 3)), true);
    assert.equal(hasUnsettledClosed(rows, '1', utc(18, 22, 3), 'EURUSD'), true);
    assert.equal(hasUnsettledClosed(rows, '1', utc(18, 22, 3), 'AAPL.US'), false, 'equity rows are never unsettled');
    // Only the forming (last) row is volume 0.
    const settled = [...rows.slice(0, 3), bar(utc(18, 21), 6), bar(utc(18, 22), 0)];
    assert.equal(hasUnsettledClosed(settled, '1', utc(18, 23)), false);
    // A volume-0 row outside the last 5 rows is not looked at.
    const old = [bar(utc(18, 16), 0), bar(utc(18, 17), 5), ...settled];
    assert.equal(hasUnsettledClosed(old, '1', utc(18, 23)), false);
    assert.equal(hasUnsettledClosed([], '1', utc(18, 23)), false);
  });

  test('isFormingCurrent needs a forming bar in the current FXCM bucket and a tick within 30 s', t => {
    const db = staged.openDb();
    let wall = utc(16, 30);
    t.mock.method(Date, 'now', () => wall);
    db.putBars('XAUUSD', '240', [
      { time: utc(10), open: 2640.1, high: 2648.5, low: 2638.2, close: 2645.3, volume: 5321 },
      { time: utc(14), open: 2645.3, high: 2651.0, low: 2643.0, close: 2649.8, volume: 6100 },
    ]);
    db.putBars('XAUUSD', 'D', [
      { time: Date.UTC(2026, 11, 20, 22), open: 2630, high: 2650, low: 2625, close: 2640.1, volume: 90_000 },
      { time: Date.UTC(2026, 11, 21, 22), open: 2640.1, high: 2651, low: 2638.2, close: 2649.8, volume: 70_000 },
    ]);
    assert.equal(db.isFormingCurrent('XAUUSD', '240', utc(16, 30, 5)), false, 'no tick yet');

    db.onTick('XAUUSD', utc(16, 30), 2652.6);
    assert.equal(db.isFormingCurrent('XAUUSD', '240', utc(16, 30, 5)), true, 'the 14:00 bar is the current 4H bucket');
    assert.equal(db.isFormingCurrent('XAUUSD', 'D', utc(16, 30, 5)), true, 'the 21 Dec 22:00 bar is the current trading day');
    assert.equal(db.isFormingCurrent('XAUUSD', '240', utc(16, 31)), false, 'last tick 60 s ago');
    assert.equal(db.isFormingCurrent('XAUUSD', '60', utc(16, 30, 5)), false, 'series never hydrated');

    wall = utc(17, 59, 50);
    db.onTick('XAUUSD', utc(17, 59, 50), 2652.7);
    assert.equal(db.isFormingCurrent('XAUUSD', '240', utc(18, 0, 5)), false, 'the 18:00 bucket has no forming bar yet');

    wall = utc(18, 0, 1);
    db.onTick('XAUUSD', utc(18, 0, 1), 2652.9);
    assert.equal(db.isFormingCurrent('XAUUSD', '240', utc(18, 0, 5)), true, 'the tick rolled the 18:00 bar');
    assert.deepEqual(db.getBars('XAUUSD', '240').map(b => b.time), [utc(10), utc(14), utc(18)]);
    db.close();
  });

  // The 1.5 s flush writes only the current forming bar. In these tests the last ticks of a bucket
  // land less than 1.5 s before the tick that rolls the series, so the flush is still pending at
  // the roll. node:test mock timers drive Date.now and candle-db's flush timer.
  test('a 1m roll stores the closed bar with its last tick while the flush is pending; official rows win; close() flushes the forming bar', t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: utc(10, 0, 30) });
    const file = path.join(staged.dir, 'roll-1m.db');
    const db = staged.candleDb.createCandleDB(file);
    const SYMBOLS = ['XAUUSD', 'AAPL.US'];
    const show = (store, symbol) => store.getBars(symbol, '1').map(b => [hm(b.time), b.open, b.high, b.low, b.close, b.volume]);
    const tickAt = (ms, bid) => {
      t.mock.timers.tick(ms - Date.now());
      for (const s of SYMBOLS) db.onTick(s, ms, bid);
    };
    try {
      const hydrated = [
        { time: utc(9, 59), open: 2648, high: 2650, low: 2647.5, close: 2649, volume: 31 },
        { time: utc(10, 0), open: 2649, high: 2651, low: 2648.5, close: 2650, volume: 28 },
      ];
      for (const s of SYMBOLS) db.putBars(s, '1', hydrated);

      tickAt(utc(10, 1, 10), 2650.5); // rolls 10:00 -> 10:01
      tickAt(utc(10, 1, 30), 2652); // the 10:01:11.5 flush stored 10:01 at 2650.5
      tickAt(utc(10, 1, 59), 2655); // the 10:01:31.5 flush stored 10:01 at 2652; next flush at 10:02:00.5
      tickAt(utc(10, 2, 0), 2654); // rolls 10:01 -> 10:02 before that flush
      const rolled = [
        ['09:59', 2648, 2650, 2647.5, 2649, 31],
        ['10:00', 2649, 2651, 2648.5, 2650, 28],
        ['10:01', 2650, 2655, 2650, 2655, 0],
        ['10:02', 2655, 2655, 2654, 2654, 0],
      ];
      for (const s of SYMBOLS) assert.deepEqual(show(db, s), rolled, `${s}: 10:01 closes at its last tick (2655) and 10:02 opens there`);
      t.mock.timers.tick(2_000); // the pending flush writes the 10:02 bar only
      for (const s of SYMBOLS) assert.deepEqual(show(db, s), rolled, `${s}: unchanged after the pending flush`);

      // A PriceHistoryAPI snapshot replaces the tick-built 10:01 row with the official one and
      // merges the official open and volume into the forming 10:02 bar.
      for (const s of SYMBOLS) {
        db.putBars(s, '1', [
          hydrated[1],
          { time: utc(10, 1), open: 2650, high: 2655.2, low: 2649.8, close: 2654.6, volume: 41 },
          { time: utc(10, 2), open: 2654.6, high: 2655.1, low: 2653.9, close: 2654.2, volume: 12 },
        ]);
      }
      tickAt(utc(10, 2, 59) + 500, 2656); // next flush at 10:03:01.0
      tickAt(utc(10, 3, 0), 2657); // rolls 10:02 -> 10:03 before that flush
      const settled = [
        ['09:59', 2648, 2650, 2647.5, 2649, 31],
        ['10:00', 2649, 2651, 2648.5, 2650, 28],
        ['10:01', 2650, 2655.2, 2649.8, 2654.6, 41],
        ['10:02', 2654.6, 2656, 2653.9, 2656, 12],
        ['10:03', 2656, 2657, 2656, 2657, 0],
      ];
      for (const s of SYMBOLS) assert.deepEqual(show(db, s), settled, `${s}: the roll keeps the official 10:01 row and the official open and volume of 10:02`);

      // Shutdown: close() still flushes the forming 10:03 bar, so a new store reads the same rows.
      db.close();
      const reopened = staged.candleDb.createCandleDB(file);
      try {
        for (const s of SYMBOLS) assert.deepEqual(show(reopened, s), settled, `${s}: rows after close() and reopen`);
      } finally {
        reopened.close();
      }
    } finally {
      db.close();
    }
  });

  test('a 4H roll on the New York grid stores the closed 14:00 bar with its last tick, together with the 1h roll from the same tick', t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: utc(16, 29, 59) });
    const db = staged.openDb();
    const show = tf => db.getBars('XAUUSD', tf).map(b => [hm(b.time), b.open, b.high, b.low, b.close, b.volume]);
    const tickAt = (ms, bid) => {
      t.mock.timers.tick(ms - Date.now());
      db.onTick('XAUUSD', ms, bid);
    };
    try {
      // Winter 4H grid: 22, 02, 06, 10, 14, 18 UTC.
      db.putBars('XAUUSD', '240', [
        { time: utc(10), open: 2650, high: 2655, low: 2648, close: 2652, volume: 1200 },
        { time: utc(14), open: 2652, high: 2654, low: 2650.5, close: 2653, volume: 900 },
      ]);
      tickAt(utc(16, 30), 2655.5); // updates the 14:00 bar, no 16:00 bar
      t.mock.timers.tick(utc(17, 10) - Date.now());
      db.putBars('XAUUSD', '60', [
        { time: utc(16), open: 2653.2, high: 2655.6, low: 2652.8, close: 2653.5, volume: 300 },
        { time: utc(17), open: 2653.5, high: 2655, low: 2653, close: 2654, volume: 280 },
      ]);
      tickAt(utc(17, 30), 2651);
      tickAt(utc(17, 59, 59), 2649.9); // the 17:30:01.5 flush ran; next flush at 18:00:00.5
      tickAt(utc(18), 2650.4); // rolls 4H 14:00 -> 18:00 and 1h 17:00 -> 18:00 before that flush
      assert.deepEqual(show('240'), [
        ['10:00', 2650, 2655, 2648, 2652, 1200],
        ['14:00', 2652, 2655.5, 2649.9, 2649.9, 900],
        ['18:00', 2649.9, 2650.4, 2649.9, 2650.4, 0],
      ]);
      assert.deepEqual(show('60'), [
        ['16:00', 2653.2, 2655.6, 2652.8, 2653.5, 300],
        ['17:00', 2653.5, 2655, 2649.9, 2649.9, 280],
        ['18:00', 2649.9, 2650.4, 2649.9, 2650.4, 0],
      ]);
    } finally {
      db.close();
    }
  });

  // design.md, "2. Azure candle store", liveServeMode table. Each live case names the design row it
  // exercises and takes its expected mode from that row, so a case cannot disagree with the design.
  // The first matching row wins. Thresholds of "today's rule" (server.mjs at git HEAD): enough rows
  // = min(needBase, 250), or 120 on D/W/M; fresh = age < 12 s, or 90 s on D/W/M; swrEligible = not
  // fresh and age < 180 s with ticks flowing, 45 s without, 600 s on D/W/M.
  //
  // Ambiguous row: "today's swrEligible rule" contains `!freshEnough`. Read literally, a fresh
  // series with an unsettled closed row and no current forming bar skips row 2, fails swrEligible
  // and lands on "otherwise" (sync, the read waits for PriceHistoryAPI). candle-db reads
  // `!freshEnough` as the old guard that kept the swr branch apart from the db branch, which the
  // row order now does, and answers swr. The cases marked "(ambiguous)" pin that reading.
  test('liveServeMode decision table', () => {
    const { liveServeMode } = staged.candleDb;
    const ROWS = {
      R1: ['not enough cached rows, or tail stale', 'sync'],
      R2: ["fresh by today's rule and no unsettled closed row", 'db'],
      R3: ['forming current and tail not stale (any age)', 'swr'],
      R4: ["today's swrEligible rule", 'swr'],
      R5: ['otherwise', 'sync'],
    };
    const live = { to: 0, tf: '1', cachedCount: 300, needBase: 300, staleTail: false, ageMs: 5_000, ticksFlowing: true, formingCurrent: true, unsettledClosed: false };
    const notForming = { formingCurrent: false };
    const cal = { tf: 'D', cachedCount: 120 };
    const cases = [
      ['R1', 'cold cache: no cached rows, never refreshed', { cachedCount: 0, ageMs: Infinity }],
      ['R1', 'cached 249 of needBase 300', { cachedCount: 249 }],
      ['R1', 'cached 59 of needBase 60', { needBase: 60, cachedCount: 59 }],
      ['R1', 'D: cached 119, calendar minimum 120', { ...cal, cachedCount: 119 }],
      ['R1', 'tail stale, fresh, forming current', { staleTail: true, ageMs: 1_000 }],
      ['R1', 'tail stale, unsettled closed row near the tail', { staleTail: true, unsettledClosed: true }],
      ['R2', 'fresh at 5 s, settled', {}],
      ['R2', 'fresh at 11.999 s, forming not current, ticks not flowing', { ...notForming, ticksFlowing: false, ageMs: 11_999 }],
      ['R2', 'needBase 2400 (2m chart): 250 cached is enough', { needBase: 2400, cachedCount: 250 }],
      ['R2', 'needBase 60: 60 cached is enough', { needBase: 60, cachedCount: 60 }],
      ['R2', 'D: fresh at 89.999 s', { ...cal, ageMs: 89_999 }],
      ['R3', 'unsettled closed row near the tail, fresh at 5 s', { unsettledClosed: true }],
      ['R3', 'age 12 s, just past fresh', { ageMs: 12_000 }],
      ['R3', 'after 180 s: age exactly 180 s, ticks flowing (bug condition C13)', { ageMs: 180_000 }],
      ['R3', 'after 180 s: age 10 min, ticks flowing', { ageMs: 600_000 }],
      ['R3', 'after 180 s: unsettled closed row near the tail, age 1 h', { tf: '240', unsettledClosed: true, ageMs: 3_600_000 }],
      ['R3', 'never refreshed', { ageMs: Infinity }],
      ['R3', 'D: age 2 h', { ...cal, ageMs: 7_200_000 }],
      ['R4', 'ticks flowing, age 12 s', { ...notForming, ageMs: 12_000 }],
      ['R4', 'ticks flowing, age 179.999 s', { ...notForming, ageMs: 179_999 }],
      ['R4', 'ticks not flowing, age 44.999 s', { ...notForming, ticksFlowing: false, ageMs: 44_999 }],
      ['R4', 'D: age 599.999 s', { ...cal, ...notForming, ageMs: 599_999 }],
      ['R4', 'unsettled closed row near the tail, age 100 s', { ...notForming, unsettledClosed: true, ageMs: 100_000 }],
      ['R4', '(ambiguous) fresh at 5 s with an unsettled closed row near the tail', { ...notForming, unsettledClosed: true }],
      ['R4', '(ambiguous) D: fresh at 60 s with an unsettled closed row', { ...cal, ...notForming, unsettledClosed: true, ageMs: 60_000 }],
      ['R5', 'ticks flowing, age 180 s', { ...notForming, ageMs: 180_000 }],
      ['R5', 'ticks not flowing, age 45 s', { ...notForming, ticksFlowing: false, ageMs: 45_000 }],
      ['R5', 'unsettled closed row near the tail, age 200 s', { ...notForming, unsettledClosed: true, ageMs: 200_000 }],
      ['R5', 'never refreshed', { ...notForming, ageMs: Infinity }],
      ['R5', 'D: age 600 s', { ...cal, ...notForming, ageMs: 600_000 }],
    ];
    for (const id of Object.keys(ROWS)) {
      assert.ok(cases.some(([row]) => row === id), `a case covers design row "${ROWS[id][0]}"`);
    }
    for (const [row, detail, over] of cases) {
      const [design, mode] = ROWS[row];
      assert.equal(liveServeMode({ ...live, ...over }), mode, `${design}: ${detail}`);
    }

    // to > 0 keeps today's behavior: enough cached rows (min(needBase, 250), also on D/W/M) -> db,
    // otherwise sync. Staleness, age, ticks, the forming bar and unsettled rows play no part.
    const historical = [
      ['enough rows while every live trigger is set', { ageMs: Infinity, staleTail: true, unsettledClosed: true, ticksFlowing: false, formingCurrent: false }, 'db'],
      ['cached 249 of 300 while fresh and forming current', { cachedCount: 249 }, 'sync'],
      ['D: cached 120 of 300 (the 250 rule, not the calendar 120)', { tf: 'D', cachedCount: 120 }, 'sync'],
      ['needBase 60: 60 cached', { needBase: 60, cachedCount: 60, ageMs: 200_000, formingCurrent: false }, 'db'],
      ['cold cache', { cachedCount: 0, ageMs: Infinity }, 'sync'],
    ];
    for (const [detail, over, mode] of historical) {
      assert.equal(liveServeMode({ ...live, to: utc(12), ...over }), mode, `to > 0 keeps today's behavior: ${detail}`);
    }
  });

  // Reference copy of the serve rule in azure-fxcm/server.mjs before the fix (git HEAD, loadBars),
  // with the ingestor ready: swrEligible -> background refresh ('swr'), !freshEnough -> refresh
  // first ('sync'), otherwise SQLite only ('db'). `staleTail` is the server's `staleLive`.
  function legacyServeMode({ to, tf, cachedCount, needBase, staleTail, ageMs, ticksFlowing }) {
    const isCal = ['D', 'W', 'M'].includes(tf);
    const minLiveCount = Math.min(needBase, isCal ? 120 : 250);
    const hasEnough = to > 0 ? cachedCount >= Math.min(needBase, 250) : (cachedCount >= minLiveCount && !staleTail);
    const freshEnough = to > 0 ? hasEnough : (hasEnough && ageMs < (isCal ? 90_000 : 12_000));
    const swrEligible = !to && !freshEnough && hasEnough && ageMs < (isCal ? 600_000 : (ticksFlowing ? 180_000 : 45_000));
    if (swrEligible) return 'swr';
    return freshEnough ? 'db' : 'sync';
  }

  test('liveServeMode keeps today\'s rule for every to > 0 combination and for live reads without the new facts', () => {
    const { liveServeMode } = staged.candleDb;
    const domain = {
      to: [0, 1, utc(12)],
      tf: ['1', '240', 'D'],
      cachedCount: [0, 59, 60, 119, 120, 249, 250, 300],
      needBase: [60, 300, 2400],
      staleTail: [false, true],
      ageMs: [0, 11_999, 12_000, 44_999, 45_000, 89_999, 90_000, 179_999, 180_000, 599_999, 600_000, Infinity],
      ticksFlowing: [false, true],
      formingCurrent: [false, true],
      unsettledClosed: [false, true],
    };
    let combos = [{}];
    for (const [key, values] of Object.entries(domain)) {
      combos = combos.flatMap(c => values.map(v => ({ ...c, [key]: v })));
    }
    let historical = 0;
    for (const input of combos) {
      const mode = liveServeMode(input);
      const legacy = legacyServeMode(input);
      const label = JSON.stringify(input);
      if (input.to > 0) {
        historical++;
        assert.equal(mode, legacy, `to > 0 keeps today's behavior: ${label}`);
        continue;
      }
      if (!input.formingCurrent && !input.unsettledClosed) assert.equal(mode, legacy, `live read without the new facts: ${label}`);
      // The new rows only add background refreshes: a read that did not wait before never waits
      // now, and SQLite-only answers need a settled tail.
      if (legacy !== 'sync') assert.notEqual(mode, 'sync', `no new synchronous refresh: ${label}`);
      if (mode === 'db') assert.ok(legacy === 'db' && !input.unsettledClosed, `db only when today's rule is fresh and the tail is settled: ${label}`);
    }
    assert.equal(historical, combos.length * 2 / 3);
  });

  test('bgRefreshAllowed dedupes per series, needs a short queue and waits 2 s per series', () => {
    const { bgRefreshAllowed } = staged.candleDb;
    const now = utc(18, 22, 5);
    const base = { inflight: false, queued: 0, lastAt: 0, now };
    assert.equal(bgRefreshAllowed(base), true, 'never refreshed');
    assert.equal(bgRefreshAllowed({ ...base, inflight: true }), false, 'already in flight');
    assert.equal(bgRefreshAllowed({ ...base, queued: 7 }), true);
    assert.equal(bgRefreshAllowed({ ...base, queued: 8 }), false, 'queue of 8 or more');
    assert.equal(bgRefreshAllowed({ ...base, lastAt: now - 1_999 }), false, 'within 2 s of the last refresh');
    assert.equal(bgRefreshAllowed({ ...base, lastAt: now - 2_000 }), true);
    assert.equal(bgRefreshAllowed({ ...base, lastAt: now + 60_000 }), true, 'clock moved back');
  });

  test('server.mjs wires the serve policy, background gate and SSE ping', async () => {
    const src = await readFile(SERVER_SRC, 'utf8');
    const loadBars = src.slice(src.indexOf('async function loadBars('), src.indexOf('function scheduleWarm('));
    assert.match(loadBars, /const mode = liveServeMode\(\{/);
    assert.match(loadBars, /unsettledClosed: !to && hasUnsettledClosed\(cached, baseTf, now, ticker\)/);
    assert.match(loadBars, /if \(!closing && phase === 'ready' && bgRefreshAllowed\(\{/);
    assert.match(loadBars, /void refreshRemote\(\)\.catch\(\(\) => \{\}\)\.finally\(\(\) => bgRefreshSet\.delete\(rk\)\)/);
    assert.match(loadBars, /\} else if \(mode === 'sync' && phase === 'ready'\) \{\n\s+await refreshRemote\(\);/);
    assert.doesNotMatch(loadBars, /swrEligible|freshEnough/, 'the old inline policy is gone');
    // SSE: 15 s comment ping, unref'd, cleared on shutdown; tick frames unchanged.
    assert.match(src, /const SSE_PING_MS = 15_000;/);
    assert.match(src, /res\.write\(': ping\\n\\n'\)/);
    assert.match(src, /ssePingTimer\.unref\(\);/);
    const shutdown = src.slice(src.indexOf('const shutdown = () => {'));
    assert.match(shutdown, /clearInterval\(ssePingTimer\);/);
    assert.match(src, /const payload = `event: tick\\ndata: \$\{JSON\.stringify\(tick\)\}\\n\\n`;/);
    // The key is never logged.
    assert.doesNotMatch(src, /console\.\w+\([^)]*FEED_KEY/);
  });
});

// azure-fxcm/repair-candles.mjs (task 6.3) on file databases under os.tmpdir(). Each test seeds its
// own database: the schema comes from the staged createCandleDB, the rows are inserted with plain
// SQL because putBars would drop the off-grid volume-0 rows these tests need.
describe('repair-candles', () => {
  // Tue 22 Dec 2026 (EST): 4H grid 22, 02, 06, 10, 14, 18 UTC; 2H at even UTC hours.
  const W = (h, m = 0) => Date.UTC(2026, 11, 22, h, m);
  // Tue 7 Jul 2026 (EDT): 4H grid 21, 01, 05, 09, 13, 17 UTC; 2H at odd UTC hours.
  const S = (h, m = 0) => Date.UTC(2026, 6, 7, h, m);
  // [symbol, tf, time, open, high, low, close, volume, deleted by --apply]
  const SEED = [
    ['XAUUSD', '240', W(10), 2640.1, 2648.5, 2638.2, 2645.3, 5321, false],
    ['XAUUSD', '240', W(12), 2645.3, 2647, 2644.1, 2646.2, 812, false], // off the grid but official
    ['XAUUSD', '240', W(14), 2645.3, 2651, 2643, 2649.8, 6100, false],
    ['XAUUSD', '240', W(16), 2649.6, 2652.9, 2647.7, 2652.6, 0, true], // the fake 16:00 UTC bar
    ['XAUUSD', '240', W(18), 2652.6, 2653.1, 2652, 2652.4, 0, false], // forming bar on the grid
    ['EURUSD', '240', S(13), 1.1702, 1.1731, 1.1695, 1.172, 4210, false],
    ['EURUSD', '240', S(16), 1.1719, 1.1726, 1.1711, 1.1723, 0, true], // UTC 4h grid, off the summer grid
    ['EURUSD', '240', S(17), 1.1723, 1.1729, 1.1718, 1.1725, 0, false],
    ['USOIL', '120', W(14), 82.41, 82.66, 82.3, 82.57, 0, false],
    ['USOIL', '120', W(15), 82.57, 82.61, 82.48, 82.55, 0, true],
    ['USOIL', '120', S(15), 74.1, 74.35, 74.02, 74.3, 980, false],
    ['USOIL', '120', S(16), 74.3, 74.41, 74.22, 74.38, 0, true],
    ['USOIL', '120', S(17), 74.38, 74.44, 74.31, 74.4, 0, false],
    // Other timeframes at times that look off a 2H/4H grid.
    ['XAUUSD', '60', W(16), 2649.6, 2650.8, 2648.9, 2650.2, 0, false],
    ['XAUUSD', '1', W(16, 30) + 30_000, 2652.1, 2652.3, 2652, 2652.2, 0, false],
    ['XAUUSD', 'D', W(16), 2640.1, 2653.1, 2638.2, 2652.4, 0, false],
    // Equity CFDs are excluded.
    ['AAPL.US', '240', W(16), 251.2, 252, 250.9, 251.7, 0, false],
    ['AAPL.US', '120', S(16), 249.8, 250.3, 249.5, 250.1, 0, false],
  ];
  const rowKey = r => `${r.symbol}|${r.tf}|${r.time}`;
  const DELETED = SEED.filter(r => r[8]).map(([symbol, tf, time]) => rowKey({ symbol, tf, time })).sort();
  const OFF_GRID = {
    total: 4,
    bySeries: [
      { symbol: 'EURUSD', tf: '240', count: 1, first: S(16), last: S(16) },
      { symbol: 'USOIL', tf: '120', count: 2, first: S(16), last: W(15) },
      { symbol: 'XAUUSD', tf: '240', count: 1, first: W(16), last: W(16) },
    ],
  };
  const quiet = () => {};

  let staged;
  let tmp;
  before(async () => {
    staged = await stageServer();
    assert.ok(staged.repair, 'repair-candles.mjs is staged');
    tmp = await mkdtemp(path.join(tmpdir(), 'nc-repair-'));
  });
  after(async () => {
    await staged?.cleanup();
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  function seedDb(name) {
    const file = path.join(tmp, name, 'candles.db');
    staged.candleDb.createCandleDB(file).close();
    const db = new DatabaseSync(file);
    try {
      const ins = db.prepare('INSERT INTO bars (symbol, tf, time, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const [symbol, tf, time, open, high, low, close, volume] of SEED) ins.run(symbol, tf, time, open, high, low, close, volume);
      db.prepare('INSERT INTO meta (symbol, tf, updated_at) VALUES (?, ?, ?)').run('XAUUSD', '240', W(18));
    } finally {
      db.close();
    }
    return file;
  }

  function readTables(file) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return {
        bars: db.prepare('SELECT * FROM bars ORDER BY symbol, tf, time').all().map(r => ({ ...r })),
        meta: db.prepare('SELECT * FROM meta ORDER BY symbol, tf').all().map(r => ({ ...r })),
      };
    } finally {
      db.close();
    }
  }

  const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
  const backupFiles = dir => readdirSync(dir).filter(n => n.includes('.backup-')).sort();

  test('dry run counts off-grid volume-0 2H/4H rows per symbol and tf and changes nothing', () => {
    const file = seedDb('dry');
    const before = readTables(file);
    assert.equal(before.bars.length, SEED.length);
    const hash = sha256(file);
    const lines = [];
    const res = staged.repair.repair(file, { log: l => lines.push(l) });
    assert.equal(res.apply, false);
    assert.equal(res.totalRows, SEED.length);
    assert.deepEqual(res.offGrid, OFF_GRID);
    assert.equal(res.deleted, 0);
    assert.equal(res.backupPath, null);
    assert.equal(res.remainingRows, SEED.length);
    assert.equal(sha256(file), hash, 'database file unchanged');
    assert.deepEqual(readTables(file), before, 'rows unchanged');
    assert.deepEqual(backupFiles(path.dirname(file)), [], 'no backup file');
    assert.ok(lines.includes(`repair-candles: bars rows ${SEED.length}`), lines.join('\n'));
    assert.ok(lines.some(l => l.includes('dry run, nothing deleted')));
  });

  test('--apply backs up the database, then deletes only the off-grid volume-0 2H/4H non-equity rows', () => {
    const file = seedDb('apply');
    const dir = path.dirname(file);
    const before = readTables(file);
    const res = staged.repair.repair(file, { apply: true, now: Date.UTC(2027, 0, 2, 3, 4, 5), log: quiet });
    const backup = path.join(dir, 'candles.db.backup-20270102T030405Z.db');
    assert.equal(res.backupPath, backup);
    assert.deepEqual(backupFiles(dir), [path.basename(backup)]);
    assert.equal(res.backupRows, SEED.length);
    assert.deepEqual(readTables(backup), before, 'the backup opens and holds every original row');
    assert.deepEqual(res.offGrid, OFF_GRID);
    assert.equal(res.totalRows, SEED.length);
    assert.equal(res.deleted, DELETED.length);
    assert.equal(res.remainingRows, SEED.length - DELETED.length);

    const afterApply = readTables(file);
    const kept = new Set(afterApply.bars.map(rowKey));
    assert.deepEqual(before.bars.filter(r => !kept.has(rowKey(r))).map(rowKey).sort(), DELETED, 'exactly the off-grid rows are gone');
    assert.deepEqual(afterApply, {
      bars: before.bars.filter(r => !DELETED.includes(rowKey(r))),
      meta: before.meta,
    }, 'every other row is unchanged in every column');
  });

  test('a second --apply deletes nothing and creates no backup', () => {
    const file = seedDb('again');
    const dir = path.dirname(file);
    staged.repair.repair(file, { apply: true, now: Date.UTC(2027, 0, 2, 3, 4, 5), log: quiet });
    const once = readTables(file);
    const backups = backupFiles(dir);
    assert.equal(backups.length, 1);

    const res = staged.repair.repair(file, { apply: true, now: Date.UTC(2027, 0, 2, 3, 9, 0), log: quiet });
    assert.equal(res.deleted, 0);
    assert.equal(res.backupPath, null);
    assert.deepEqual(res.offGrid, { total: 0, bySeries: [] });
    assert.equal(res.totalRows, SEED.length - DELETED.length);
    assert.deepEqual(backupFiles(dir), backups, 'no new backup file');
    assert.deepEqual(readTables(file), once, 'rows unchanged');
  });

  test('CLI: dry run and --apply exit 0 and print no key-like strings; the script reads only CANDLE_DB_PATH', () => {
    const file = seedDb('cli');
    const dir = path.dirname(file);
    // No CANDLE_DB_PATH; a fake key-like variable checks that nothing from the environment is printed.
    const canary = 'nc-test-canary-7f3a9c';
    const env = { NC_TEST_CANARY_KEY: canary };
    // execFileSync throws on a non-zero exit code; status 0 means it returned.
    const run = args => {
      try {
        const stdout = execFileSync(process.execPath, [staged.repairPath, ...args], { cwd: tmp, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
        return { status: 0, stdout, stderr: '' };
      } catch (err) {
        return { status: err.status ?? -1, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') };
      }
    };

    const dry = run(['--db', file]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, new RegExp(`bars rows ${SEED.length}\\n`));
    assert.match(dry.stdout, /\(equity CFDs excluded\): 4\n/);
    assert.match(dry.stdout, /dry run, nothing deleted/);
    assert.deepEqual(backupFiles(dir), []);
    assert.equal(readTables(file).bars.length, SEED.length);

    const applied = run(['--db', file, '--apply']);
    assert.equal(applied.status, 0, applied.stderr);
    assert.match(applied.stdout, new RegExp(`deleted 4 rows \\(bars rows ${SEED.length} -> ${SEED.length - 4}\\)`));
    assert.equal(backupFiles(dir).length, 1);
    assert.equal(readTables(file).bars.length, SEED.length - 4);

    for (const [label, out] of [['dry run', dry.stdout], ['--apply', applied.stdout]]) {
      const text = out.split(dir).join('<dir>'); // file paths are expected output
      assert.ok(!text.includes(canary), `${label}: no environment value printed`);
      assert.doesNotMatch(text, /azure\.key|bearer|authorization|api[_-]?key|secret|token|password/i, label);
      assert.doesNotMatch(text, /[A-Za-z0-9+/=_-]{32,}/, `${label}: no long opaque token`);
    }

    // The script reads one environment variable and no key file.
    const src = readFileSync(staged.repairPath, 'utf8');
    assert.deepEqual([...new Set(src.match(/\benv\??\.[A-Za-z_]\w*/g))], ['env?.CANDLE_DB_PATH']);
    assert.doesNotMatch(src, /azure\.key|FEED_KEY|readFile|fetch\(|node:https?|node:net/);
    // Path resolution and exit codes, without opening anything outside the temp directory.
    const { parseCliArgs, main, DEFAULT_DB_PATH } = staged.repair;
    const other = path.join(tmp, 'other.db');
    assert.equal(DEFAULT_DB_PATH, '/var/lib/noobchart-fxcm/candles.db');
    assert.equal(parseCliArgs([], {}).dbPath, DEFAULT_DB_PATH);
    assert.equal(parseCliArgs([], { CANDLE_DB_PATH: file }).dbPath, file);
    assert.equal(parseCliArgs(['--db', other], { CANDLE_DB_PATH: file }).dbPath, other);
    assert.equal(main(['--apply', '--bogus'], {}, { log: quiet, error: quiet }), 2, 'bad arguments');
    assert.equal(main(['--db', other], {}, { log: quiet, error: quiet }), 1, 'missing database');
  });
});
