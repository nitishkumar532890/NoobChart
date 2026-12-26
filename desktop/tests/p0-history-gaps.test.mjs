// History gap rule tests for .kiro/specs/p0-history-gaps-replay-sync (design D1 and Fix
// Implementation section 1). This file starts with the task 5.3 unit tests; later tasks add
// Properties 1–4 and 14 as further describe blocks (one per topic). Property 2 (task 7.5) runs the
// staged server modules (helpers/stage-server.mjs, ':memory:' stores) with a fake fetchRawResult.
//
// Expected values come from the D1 table and from hand-computed New York calendar dates, or from
// the independent oracles in helpers/p0-fixtures.mjs (refMissingUnits, expectedGapClass, the
// fixture calendar and grid). They are never read back from canonical-bars.mjs.
//
// Nothing here reads a key file, a real snapshot or the network.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import vm from 'node:vm';
import fc from 'fast-check';
import {
  GAP_THRESHOLDS,
  classifyBarGap,
  connectedPrefix,
  connectedSuffix,
  fxcmPeriodEnd,
  isGlobalFxHolidayDay,
  missingTradingUnits,
  splitAtHoles,
} from '../fxcm/canonical-bars.mjs';
import {
  DAY_MS,
  FIXTURE_NOW,
  FIXTURE_SYMBOLS,
  GRID_TFS,
  HOUR_MS,
  MINUTE_MS,
  NUM_RUNS,
  arbClosureShape,
  arbClosureUnits,
  arbGappedSeries,
  arbGridTf,
  arbFixtureSymbol,
  back11Snapshot,
  barTimes,
  buildGappedSeries,
  closureSeries,
  closureShape,
  dateOf,
  dayOf,
  eraFixture,
  expectedGapClass,
  gapUnitOf,
  iso,
  isoDate,
  makeBars,
  monthFirstDay,
  refMissingUnits,
  SYMBOL_SPECS,
  tfMinutes,
  tradingDayOf,
  tradingDayStartMs,
  tradingMonthStartMs,
  tradingWeekStartMs,
} from './helpers/p0-fixtures.mjs';
import { createFxcmHarness } from './helpers/fxcm-harness.mjs';
import { stageServer } from './helpers/stage-server.mjs';
import { historyRanges } from '../fxcm/ranges.mjs';
import { historyReader } from '../fxcm/history-reader.mjs';
import { historyStore } from '../fxcm/history-store.mjs';
import { loadHistory } from '../fxcm-feed.mjs';
import { bindMethods, createFakeReplayController, createVelaContext, extractMethod, loadClass, patchedChunk, plain, readVendoredChunk } from './helpers/vela-patch.mjs';
import { isDataUnavailableError, isVariableDurationTimeframe } from '../../node_modules/@luxalgo/vela/dist/chunk-HOHWIPZ6.js';

const Z = s => Date.parse(s);
const gap = (prev, next, tf, symbol) => ({ units: missingTradingUnits(prev, next, tf, symbol), cls: classifyBarGap(prev, next, tf, symbol) });

// --- D1 table ---

describe('P0 gap rule 5.3: D1 thresholds', () => {
  test('GAP_THRESHOLDS equals the D1 table and is frozen', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(GAP_THRESHOLDS)), {
      intraday: { suspect: 2, hole: 10 },
      D: { suspect: 2, hole: 10 },
      W: { suspect: 1, hole: 2 },
      M: { suspect: 1, hole: 6 },
    });
    assert.ok(Object.isFrozen(GAP_THRESHOLDS));
    for (const k of Object.keys(GAP_THRESHOLDS)) assert.ok(Object.isFrozen(GAP_THRESHOLDS[k]), k);
  });

  test('isGlobalFxHolidayDay is true on Jan 1 and Dec 25 only', () => {
    assert.equal(isGlobalFxHolidayDay(dayOf('2026-01-01')), true);
    assert.equal(isGlobalFxHolidayDay(dayOf('2025-12-25')), true);
    assert.equal(isGlobalFxHolidayDay(dayOf('2025-12-24')), false);
    assert.equal(isGlobalFxHolidayDay(dayOf('2025-12-26')), false);
    assert.equal(isGlobalFxHolidayDay(dayOf('2026-01-02')), false);
  });

  test('bad input never cuts: reversed, equal and non-finite times are connected with 0 units', () => {
    const a = Z('2026-03-02T12:00:00Z');
    const b = a + 400 * DAY_MS;
    for (const [p, n] of [[b, a], [a, a], [NaN, b], [a, NaN], [a, Infinity], [undefined, b]]) {
      assert.equal(classifyBarGap(p, n, '15', 'EURUSD'), 'connected', `${p} → ${n}`);
      assert.equal(missingTradingUnits(p, n, '15', 'EURUSD'), 0, `${p} → ${n}`);
    }
    assert.equal(classifyBarGap(a, b, 'bogus', 'EURUSD'), 'connected', 'unknown timeframe');
  });
});

// --- Threshold edges ---

describe('P0 gap rule 5.3: threshold edges', () => {
  // Hand-computed. March 2026 is EST until Sun Mar 8 02:00, EDT after. A trading day d runs from
  // 17:00 New York on d - 1 to 17:00 New York on d.
  test('day edges 1/2 and 9/10 on D (EURUSD), hand-computed dates', () => {
    const mon2 = Z('2026-03-01T22:00:00Z'); // D bar of trading day Mon Mar 2 (Sun 17:00 EST)
    const cases = [
      ['2026-03-03T22:00:00Z', 1, 'connected'], // Wed Mar 4: missing Tue Mar 3
      ['2026-03-04T22:00:00Z', 2, 'suspect'], // Thu Mar 5: missing Tue, Wed
      ['2026-03-15T21:00:00Z', 9, 'suspect'], // Mon Mar 16 (Sun 17:00 EDT): missing Mar 3–6, 9–13
      ['2026-03-16T21:00:00Z', 10, 'hole'], // Tue Mar 17: plus Mon Mar 16
    ];
    for (const [next, units, cls] of cases) assert.deepEqual(gap(mon2, Z(next), 'D', 'EURUSD'), { units, cls }, next);
    // The fixture calendar agrees on the bar times used above.
    assert.equal(tradingDayStartMs(dayOf('2026-03-02')), mon2);
    assert.equal(tradingDayStartMs(dayOf('2026-03-16')), Z('2026-03-15T21:00:00Z'));
  });

  test('the 17:00 New York rollover decides the trading day on intraday timeframes', () => {
    const prev = Z('2026-03-02T21:45:00Z'); // 16:45 EST Mon: trading day Mon Mar 2
    assert.deepEqual(gap(prev, Z('2026-03-04T21:45:00Z'), '15', 'EURUSD'), { units: 1, cls: 'connected' }); // Wed 16:45: day Wed
    assert.deepEqual(gap(prev, Z('2026-03-04T22:00:00Z'), '15', 'EURUSD'), { units: 2, cls: 'suspect' }); // Wed 17:00: day Thu
  });

  test('Jan 1 and Dec 25 never count; crypto counts every calendar day', () => {
    const wed24 = Z('2025-12-23T22:00:00Z'); // D bar of trading day Wed Dec 24, 2025
    const mon5 = Z('2026-01-04T22:00:00Z'); // D bar of trading day Mon Jan 5, 2026
    // EURUSD: Dec 26, 29, 30, 31 and Jan 2 (Dec 25 and Jan 1 are holidays, weekends never count).
    assert.deepEqual(gap(wed24, mon5, 'D', 'EURUSD'), { units: 5, cls: 'suspect' });
    // BTCUSD: every day Dec 25 .. Jan 4.
    assert.deepEqual(gap(wed24, mon5, 'D', 'BTCUSD'), { units: 11, cls: 'hole' });
    // Only Dec 25 between two EURUSD bars: no missing day.
    assert.deepEqual(gap(wed24, Z('2025-12-25T22:00:00Z'), 'D', 'EURUSD'), { units: 0, cls: 'connected' });
  });

  test('day edges 1, 2, 9 and 10 on every symbol class and day-unit timeframe (fixture series)', () => {
    const symbols = ['EURUSD', 'XAUUSD', 'USOIL', 'NAS100', 'AAPL.US', 'BTCUSD'];
    const tfs = [['1', 'utc'], ['15', 'utc'], ['60', 'utc'], ['240', 'utc'], ['45', 'ny'], ['180', 'utc'], ['D', 'utc']];
    const literal = { 1: 'connected', 2: 'suspect', 9: 'suspect', 10: 'hole' };
    for (const symbol of symbols) {
      for (const [tf, anchor] of tfs) {
        for (const units of [1, 2, 9, 10]) {
          const s = buildGappedSeries({ symbol, tf, anchor, startDay: dayOf('2023-11-20'), eras: [3, 3], gaps: [{ kind: 'suspect', units }], seed: units });
          const { prevTime, nextTime } = s.gaps[0];
          const label = `${symbol} ${tf} ${units}: ${iso(prevTime)} → ${iso(nextTime)}`;
          assert.equal(refMissingUnits(prevTime, nextTime, tf, symbol), units, `oracle ${label}`);
          assert.equal(expectedGapClass(tf, units), literal[units], `D1 ${label}`);
          assert.deepEqual(gap(prevTime, nextTime, tf, symbol), { units, cls: literal[units] }, label);
        }
      }
    }
  });

  test('week edges 0/1/2 on W, hand-computed across the March DST switch', () => {
    const w0 = Z('2026-03-07T22:00:00Z'); // Sat 17:00 EST
    const cases = [
      ['2026-03-14T21:00:00Z', 0, 'connected'], // Sat 17:00 EDT, the next week
      ['2026-03-21T21:00:00Z', 1, 'suspect'],
      ['2026-03-28T21:00:00Z', 2, 'hole'],
    ];
    for (const [next, units, cls] of cases) assert.deepEqual(gap(w0, Z(next), 'W', 'EURUSD'), { units, cls }, next);
    const week = Math.floor((dayOf('2026-03-08') - 3) / 7);
    assert.equal(tradingWeekStartMs(week), w0);
    assert.equal(tradingWeekStartMs(week + 3), Z('2026-03-28T21:00:00Z'));
  });

  test('week edges 0/1/2 on W for every symbol class (fixture series)', () => {
    for (const symbol of ['EURUSD', 'NAS100', 'AAPL.US', 'BTCUSD']) {
      const adj = makeBars({ symbol, tf: 'W', from: '2019-06-03', count: 3 });
      assert.deepEqual(gap(adj[0].time, adj[1].time, 'W', symbol), { units: 0, cls: 'connected' }, `${symbol} adjacent`);
      for (const [units, cls] of [[1, 'suspect'], [2, 'hole']]) {
        const s = buildGappedSeries({ symbol, tf: 'W', startDay: dayOf('2019-06-03'), eras: [2, 2], gaps: [{ kind: 'gap', units }] });
        const { prevTime, nextTime } = s.gaps[0];
        assert.equal(refMissingUnits(prevTime, nextTime, 'W', symbol), units);
        assert.deepEqual(gap(prevTime, nextTime, 'W', symbol), { units, cls }, `${symbol} W ${units}`);
      }
    }
  });

  test('month edges 0/1/5/6 on M, hand-computed', () => {
    const jan = Z('2025-12-31T22:00:00Z'); // Jan 2026 bar: 17:00 EST Dec 31
    const cases = [
      ['2026-01-31T22:00:00Z', 0, 'connected'], // Feb
      ['2026-02-28T22:00:00Z', 1, 'suspect'], // Mar: Feb missing
      ['2026-06-30T21:00:00Z', 5, 'suspect'], // Jul (EDT): Feb–Jun missing
      ['2026-07-31T21:00:00Z', 6, 'hole'], // Aug: Feb–Jul missing
    ];
    for (const [next, units, cls] of cases) assert.deepEqual(gap(jan, Z(next), 'M', 'XAUUSD'), { units, cls }, next);
    assert.equal(tradingMonthStartMs(2026 * 12), jan);
    assert.equal(tradingMonthStartMs(2026 * 12 + 7), Z('2026-07-31T21:00:00Z'));
  });

  test('month edges 0/1/5/6 on M for every symbol class (fixture series)', () => {
    for (const symbol of ['EURUSD', 'USOIL', 'AAPL.US', 'BTCUSD']) {
      const adj = makeBars({ symbol, tf: 'M', from: '2015-01-05', count: 3 });
      assert.deepEqual(gap(adj[0].time, adj[1].time, 'M', symbol), { units: 0, cls: 'connected' }, `${symbol} adjacent`);
      for (const [units, cls] of [[1, 'suspect'], [5, 'suspect'], [6, 'hole']]) {
        const s = buildGappedSeries({ symbol, tf: 'M', startDay: dayOf('2015-01-05'), eras: [2, 2], gaps: [{ kind: 'gap', units }] });
        const { prevTime, nextTime } = s.gaps[0];
        assert.equal(refMissingUnits(prevTime, nextTime, 'M', symbol), units);
        assert.deepEqual(gap(prevTime, nextTime, 'M', symbol), { units, cls }, `${symbol} M ${units}`);
      }
    }
  });
});

// --- Closure shapes ---

describe('P0 gap rule 5.3: scheduled closures are never holes', () => {
  // [shape name, params, expected missing trading days, expected class]. Counts are from the
  // shape definitions: Good Friday + Easter Monday = 2; Dec 24–26 = 2 (Dec 25 never counts);
  // Lunar New Year 3 or 4 weekdays; Sep 11–14 2001 = 4; a crypto weekend day counts.
  const SHAPES = [
    ['weekend', {}, 0, 'connected'],
    ['daily-break', {}, 0, 'connected'],
    ['daily-break', { symbol: 'EURUSD' }, 0, 'connected'],
    ['new-year', {}, 0, 'connected'],
    ['christmas', {}, 0, 'connected'],
    ['easter', { symbol: 'GER30', year: 2024 }, 2, 'suspect'],
    ['easter', { symbol: 'UK100', year: 2025 }, 2, 'suspect'],
    ['easter', { symbol: 'NAS100', year: 2001 }, 2, 'suspect'],
    ['christmas-3day', { symbol: 'UK100', year: 2024 }, 2, 'suspect'],
    ['christmas-3day', { symbol: 'GER30', year: 2030 }, 2, 'suspect'],
    ['lunar-new-year', { year: 2023, days: 3 }, 3, 'suspect'],
    ['lunar-new-year', { year: 2024, days: 4 }, 4, 'suspect'],
    ['lunar-new-year', { year: 2026, days: 4 }, 4, 'suspect'],
    ['sept-2001', { symbol: 'NAS100' }, 4, 'suspect'],
    ['sept-2001', { symbol: 'US30' }, 4, 'suspect'],
    ['crypto-weekend', { days: 'sat' }, 1, 'connected'],
    ['crypto-weekend', { days: 'sun' }, 1, 'connected'],
    ['crypto-weekend', { days: 'both' }, 2, 'suspect'],
    ['crypto-weekend', { symbol: 'ETHUSD', saturday: '2026-03-07', days: 'both' }, 2, 'suspect'],
    ['equity-overnight', {}, 0, 'connected'],
    ['equity-overnight', { symbol: 'TSLA.US', day: '2026-11-02' }, 0, 'connected'],
  ];
  const TFS = [['1', 'utc'], ['15', 'utc'], ['240', 'utc'], ['45', 'ny'], ['D', 'utc']];

  for (const [name, params, units, cls] of SHAPES) {
    test(`${name} ${JSON.stringify(params)}: ${units} missing trading days, ${cls}`, () => {
      const shape = closureShape(name, params);
      assert.equal(shape.missingTradingDays, units, 'shape claim');
      for (const [tf, anchor] of TFS) {
        const s = closureSeries(shape, { tf, anchor, barsEachSide: 4 });
        const label = `${shape.label} ${tf}: ${iso(s.prev.time)} → ${iso(s.next.time)}`;
        assert.equal(refMissingUnits(s.prev.time, s.next.time, tf, shape.symbol), units, `oracle ${label}`);
        assert.deepEqual(gap(s.prev.time, s.next.time, tf, shape.symbol), { units, cls }, label);
        for (let i = 1; i < s.bars.length; i++) {
          assert.notEqual(classifyBarGap(s.bars[i - 1].time, s.bars[i].time, tf, shape.symbol), 'hole', `${label} pair ${i}`);
        }
        // The Mac cut keeps the whole series.
        assert.equal(splitAtHoles(s.bars, tf, shape.symbol).length, 1, label);
        const suf = connectedSuffix(s.bars, { tf, symbol: shape.symbol });
        assert.equal(suf.rows, s.bars, label);
        assert.equal(suf.gap, null, label);
      }
      // On W and M a closure never removes a whole week or month.
      const a = tradingDayStartMs(shape.beforeDay);
      const b = tradingDayStartMs(shape.afterDay);
      for (const tf of ['W', 'M']) assert.equal(classifyBarGap(a, b, tf, shape.symbol), 'connected', `${shape.label} ${tf}`);
    });
  }

  test('BTCUSD weekend keeps FXCM price gap 45963.6 → 46356.3 untouched by the cut', () => {
    const s = closureSeries(closureShape('crypto-weekend', { days: 'both' }), { tf: '15' });
    assert.equal(s.prev.close, 45963.6);
    assert.equal(s.next.open, 46356.3);
    assert.equal(connectedSuffix(s.bars, { tf: '15', symbol: 'BTCUSD' }).rows, s.bars);
  });

  test('equity CFD off-session hours never count, even over a weekend', () => {
    // AAPL.US: Fri Mar 6 2026 15:45 EST → Mon Mar 9 09:30 EDT.
    assert.deepEqual(gap(Z('2026-03-06T20:45:00Z'), Z('2026-03-09T13:30:00Z'), '15', 'AAPL.US'), { units: 0, cls: 'connected' });
  });
});

// --- 17-year hole performance ---

describe('P0 gap rule 5.3: 17-year XAUUSD hole', () => {
  test('is a hole, matches the oracle and classifies in under 1 ms per call', () => {
    const f = eraFixture('xauusd-2h-back-11');
    const units = refMissingUnits(f.gapFrom, f.gapBefore, '120', 'XAUUSD');
    assert.ok(units > 4000 && units < 4500, `about 16.5 years of trading days, got ${units}`);
    assert.deepEqual(gap(f.gapFrom, f.gapBefore, '120', 'XAUUSD'), { units, cls: 'hole' });

    // Varied pairs across both eras so the New York offset cache (512 hours) keeps missing.
    const olds = f.older;
    const news = f.newer;
    const pairs = Array.from({ length: 4000 }, (_, i) => [olds[(i * 37) % olds.length].time, news[(i * 11) % news.length].time]);
    for (let i = 0; i < 500; i++) classifyBarGap(pairs[i][0], pairs[i][1], '120', 'XAUUSD');
    let holes = 0;
    const t0 = performance.now();
    for (const [p, n] of pairs) if (classifyBarGap(p, n, '120', 'XAUUSD') === 'hole') holes++;
    const avg = (performance.now() - t0) / pairs.length;
    assert.equal(holes, pairs.length);
    assert.ok(avg < 1, `average ${avg.toFixed(4)} ms per call`);
  });
});

// --- Era cuts ---

describe('P0 gap rule 5.3: connectedSuffix and connectedPrefix on the era fixtures', () => {
  for (const name of ['xauusd-15m', 'usoil-15m']) {
    test(`${name}: suffix keeps the newer era and reports the hole`, () => {
      const f = eraFixture(name);
      const step = 15 * MINUTE_MS;
      const opts = { tf: f.tf, symbol: f.symbol };
      assert.equal(classifyBarGap(f.gapFrom, f.gapBefore, f.tf, f.symbol), 'hole');
      const hole = { gapFrom: f.gapFrom, gapBefore: f.gapBefore, cls: 'hole' };

      for (const end of [0, f.newer.at(-1).time + step - 1]) {
        const r = connectedSuffix(f.bars, { ...opts, end });
        assert.deepEqual(r.rows, f.newer, `end ${end}`);
        assert.equal(r.end, end);
        assert.deepEqual(r.gap, hole);
      }
      assert.deepEqual(splitAtHoles(f.bars, f.tf, f.symbol), [f.older, f.newer]);

      // Connected rows come back as the same array with no gap.
      const clean = connectedSuffix(f.newer, { ...opts, end: f.newer.at(-1).time + step - 1 });
      assert.equal(clean.rows, f.newer);
      assert.equal(clean.gap, null);
    });

    test(`${name}: cursor inside the hole lowers end and marks (gapFrom, to + 1)`, () => {
      const f = eraFixture(name);
      // What today's server returns for to = gapBefore - 1: the newest rows at or before it.
      const r = connectedSuffix(f.older, { tf: f.tf, symbol: f.symbol, end: f.cursorInHole });
      assert.deepEqual(r.rows, f.older);
      assert.equal(r.end, f.gapFrom);
      assert.deepEqual(r.gap, { gapFrom: f.gapFrom, gapBefore: f.cursorInHole + 1, cls: 'hole' });
      assert.equal(r.gap.gapBefore, f.gapBefore);
    });

    test(`${name}: prefix stops before the hole and reports where data resumes`, () => {
      const f = eraFixture(name);
      const opts = { tf: f.tf, symbol: f.symbol };
      assert.deepEqual(connectedPrefix(f.bars, { ...opts, from: f.older[0].time }), { rows: f.older, gapAfter: f.gapBefore });
      const mid = Math.floor(f.older.length / 2);
      assert.deepEqual(connectedPrefix(f.bars, { ...opts, from: f.older[mid].time - 1 }), { rows: f.older.slice(mid), gapAfter: f.gapBefore });
      // `from` inside the hole: the first row at or after it does not connect.
      assert.deepEqual(connectedPrefix(f.bars, { ...opts, from: f.gapFrom + 1 }), { rows: [], gapAfter: f.gapBefore });
      assert.deepEqual(connectedPrefix(f.bars, { ...opts, from: f.cursorInHole }), { rows: f.newer, gapAfter: null });
      assert.deepEqual(connectedPrefix(f.bars, { ...opts, from: f.newer.at(-1).time + 1 }), { rows: [], gapAfter: null });
    });
  }

  test('usoil-15m: a cursor hole is the first hole met walking back', () => {
    const f = eraFixture('usoil-15m');
    const end = f.newer.at(-1).time + 30 * DAY_MS; // about 21 trading days after the newest bar
    assert.equal(refMissingUnits(f.newer.at(-1).time, end + 1, '15', 'USOIL') >= 10, true);
    const r = connectedSuffix(f.bars, { tf: '15', symbol: 'USOIL', end });
    assert.deepEqual(r.rows, f.newer);
    assert.equal(r.end, f.newer.at(-1).time);
    assert.deepEqual(r.gap, { gapFrom: f.newer.at(-1).time, gapBefore: end + 1, cls: 'hole' });
  });

  test('back-11 snapshot: only 2026-03-16..2026-03-18 survives the cut', () => {
    const snap = back11Snapshot();
    const r = connectedSuffix(snap.rows, { end: snap.end, tf: '120', symbol: 'XAUUSD' });
    assert.ok(r.rows.length > 0 && r.rows.length < snap.rows.length);
    assert.equal(isoDate(r.rows[0].time), '2026-03-16');
    assert.equal(isoDate(r.rows.at(-1).time), '2026-03-18');
    assert.equal(r.rows[0].open, 5004.68);
    assert.equal(r.end, snap.end);
    const oldLast = snap.rows[snap.rows.length - r.rows.length - 1];
    assert.equal(isoDate(oldLast.time), '2009-09-09');
    assert.equal(oldLast.close, 991.2);
    assert.deepEqual(r.gap, { gapFrom: oldLast.time, gapBefore: r.rows[0].time, cls: 'hole' });

    const p = connectedPrefix(snap.rows, { from: Z('2009-09-01T00:00:00Z'), tf: '120', symbol: 'XAUUSD' });
    assert.equal(isoDate(p.rows[0].time), '2009-09-01');
    assert.equal(p.rows.at(-1), oldLast);
    assert.equal(p.gapAfter, r.rows[0].time);
  });
});

// --- Period ends ---

describe('P0 gap rule 5.3: fxcmPeriodEnd', () => {
  test('M uses calendar months, leap February and the New York offset of the month end', () => {
    const cases = [
      // [time inside the bar, expected end = 17:00 New York on the month's last day]
      ['2023-12-31T22:00:00Z', '2024-01-31T22:00:00Z'], // Jan 2024 bar start, 31 days
      ['2024-02-15T12:00:00Z', '2024-02-29T22:00:00Z'], // leap February
      ['2024-02-29T21:59:00Z', '2024-02-29T22:00:00Z'], // last minute of February
      ['2024-02-29T22:00:00Z', '2024-03-31T21:00:00Z'], // March bar starts EST, ends EDT
      ['2025-02-10T00:00:00Z', '2025-02-28T22:00:00Z'], // non-leap February
      ['2024-07-04T15:00:00Z', '2024-07-31T21:00:00Z'], // summer, EDT
      ['2024-10-15T00:00:00Z', '2024-10-31T21:00:00Z'], // ends before the Nov 3 switch
      ['2024-11-15T00:00:00Z', '2024-11-30T22:00:00Z'], // November bar starts EDT, ends EST
      ['2024-12-20T00:00:00Z', '2024-12-31T22:00:00Z'], // year rollover
    ];
    for (const [t, end] of cases) assert.equal(iso(fxcmPeriodEnd(Z(t), 'M')), iso(Z(end)), t);
    assert.equal(fxcmPeriodEnd(Z('2024-01-10T00:00:00Z'), 'M') - Z('2023-12-31T22:00:00Z'), 31 * DAY_MS);
  });

  test('M equals the next month bar start of the fixture calendar, 2000–2030', () => {
    for (let month = 2000 * 12; month < 2031 * 12; month++) {
      const start = tradingMonthStartMs(month);
      const mid = tradingDayStartMs(monthFirstDay(month) + 14);
      for (const t of [start, mid, tradingMonthStartMs(month + 1) - 1]) {
        assert.equal(fxcmPeriodEnd(t, 'M'), tradingMonthStartMs(month + 1), `${iso(t)}`);
      }
    }
  });

  test('4H across the March and November 2026 New York DST switches, hand-computed', () => {
    const cases = [
      ['2026-03-06T18:00:00Z', '2026-03-06T22:00:00Z'], // Fri before the switch, EST grid
      ['2026-03-07T22:00:00Z', '2026-03-08T02:00:00Z'], // Sun Mar 8 trading day opens 22:00 UTC
      ['2026-03-08T18:00:00Z', '2026-03-08T21:00:00Z'], // last bucket cut at 17:00 EDT
      ['2026-03-08T20:59:00Z', '2026-03-08T21:00:00Z'],
      ['2026-03-08T21:00:00Z', '2026-03-09T01:00:00Z'], // Mon trading day, EDT grid
      ['2026-03-10T17:30:00Z', '2026-03-10T21:00:00Z'],
      ['2026-10-30T17:00:00Z', '2026-10-30T21:00:00Z'], // Fri before the switch, EDT grid
      ['2026-11-01T17:00:00Z', '2026-11-01T21:00:00Z'], // Sun Nov 1 trading day, 25 hours
      ['2026-11-01T21:30:00Z', '2026-11-01T22:00:00Z'], // seventh bucket cut at 17:00 EST
      ['2026-11-01T22:00:00Z', '2026-11-02T02:00:00Z'], // Mon trading day, EST grid
      ['2026-11-02T18:00:00Z', '2026-11-02T22:00:00Z'],
    ];
    for (const [t, end] of cases) assert.equal(iso(fxcmPeriodEnd(Z(t), '240')), iso(Z(end)), t);
  });

  test('4H period end is the next bucket start of the fixture grid through both DST weeks', () => {
    // BTCUSD trades every calendar day, so consecutive fixture 4H buckets are adjacent.
    for (const [from, to] of [['2026-03-05', '2026-03-11'], ['2026-10-29', '2026-11-04']]) {
      const times = barTimes({ symbol: 'BTCUSD', tf: '240', from, to });
      assert.ok(times.length > 30);
      for (let i = 1; i < times.length; i++) {
        assert.equal(fxcmPeriodEnd(times[i - 1], '240'), times[i], iso(times[i - 1]));
        // A time inside the bucket (the cut buckets are 3 h and 1 h long).
        const inside = times[i - 1] + Math.min(HOUR_MS, (times[i] - times[i - 1]) / 2);
        assert.equal(fxcmPeriodEnd(inside, '240'), times[i], `${iso(inside)}`);
      }
    }
  });

  test('UTC-grid timeframes end one step later; non-finite times give NaN', () => {
    const t = Z('2026-03-08T06:37:00Z');
    assert.equal(fxcmPeriodEnd(t, '15'), Z('2026-03-08T06:45:00Z'));
    assert.equal(fxcmPeriodEnd(t, '60'), Z('2026-03-08T07:00:00Z'));
    assert.equal(fxcmPeriodEnd(t, '45'), Math.floor(t / (45 * MINUTE_MS)) * 45 * MINUTE_MS + 45 * MINUTE_MS);
    assert.ok(Number.isNaN(fxcmPeriodEnd(NaN, 'M')));
  });
});

// --- Property 1 ---

// Feature: p0-history-gaps-replay-sync, Property 1: Bug Condition - Session-aware gap classification
// **Validates: Requirements 2.6, 3.2**
// The WebView parity half (window.__ncFxcmPure) is task 11.2.
describe('P0 gap rule Property 1: session-aware gap classification', () => {
  const RANK = { connected: 0, suspect: 1, hole: 2 };
  const PROP = { numRuns: NUM_RUNS };
  const START = Date.UTC(2000, 0, 1);
  const END = Date.UTC(2030, 11, 31);
  // Day-unit timeframes (1m to 4H, custom 10/45/180 minutes, D) for the closure properties.
  const DAY_UNIT_TFS = GRID_TFS.filter(tf => gapUnitOf(tf) === 'day');
  const CUSTOM = new Set(['10', '45', '180']);

  // Spans from a few hours to about 17 years, weighted toward the 1/2, 9/10 (days), 0/1/2 (weeks)
  // and 0/1/5/6 (months) edges.
  const arbSpan = () =>
    fc.oneof(
      fc.integer({ min: 0, max: 3 * DAY_MS }),
      fc.integer({ min: 0, max: 20 * DAY_MS }),
      fc.integer({ min: 20 * DAY_MS, max: 400 * DAY_MS }),
      fc.integer({ min: 0, max: 6100 * DAY_MS }),
    );
  // Arbitrary (not grid-aligned) times: the rule must not depend on bar alignment. Symbols cover
  // FX, metal, commodity, index, equity CFD (.US) and crypto; timeframes include custom minutes.
  const arbPair = () =>
    fc
      .record({ symbol: arbFixtureSymbol(), tf: arbGridTf(), prev: fc.integer({ min: START, max: END }), span: arbSpan() })
      .map(p => ({ ...p, next: p.prev + p.span }));

  const label = (prev, next, tf, symbol) => `${symbol} ${tf}: ${iso(prev)} → ${iso(next)}`;

  test('class follows the D1 table for missingTradingUnits, which matches the oracle (arbitrary times)', () => {
    fc.assert(
      fc.property(arbPair(), ({ symbol, tf, prev, next }) => {
        const units = missingTradingUnits(prev, next, tf, symbol);
        const at = label(prev, next, tf, symbol);
        assert.equal(units, refMissingUnits(prev, next, tf, symbol), `units ${at}`);
        assert.equal(classifyBarGap(prev, next, tf, symbol), expectedGapClass(tf, units), `class ${at}`);
      }),
      PROP,
    );
  });

  test('class follows the D1 table on generated FXCM series with closures, suspect gaps and holes', () => {
    fc.assert(
      fc.property(arbGappedSeries(), s => {
        const { symbol, tf, bars } = s;
        for (let i = 1; i < bars.length; i++) {
          const prev = bars[i - 1].time;
          const next = bars[i].time;
          const units = missingTradingUnits(prev, next, tf, symbol);
          const at = `${label(prev, next, tf, symbol)} (${s.anchor})`;
          assert.equal(units, refMissingUnits(prev, next, tf, symbol), `units ${at}`);
          assert.equal(classifyBarGap(prev, next, tf, symbol), expectedGapClass(tf, units), `class ${at}`);
        }
        // Each generated gap gets exactly its size and its D1 class.
        for (const g of s.gaps) {
          const at = `${g.kind} ${g.units} ${label(g.prevTime, g.nextTime, tf, symbol)}`;
          assert.equal(missingTradingUnits(g.prevTime, g.nextTime, tf, symbol), g.units, at);
          assert.equal(classifyBarGap(g.prevTime, g.nextTime, tf, symbol), g.cls, at);
        }
      }),
      PROP,
    );
  });

  test('class and units never decrease as next moves later (fixed prev)', () => {
    fc.assert(
      fc.property(
        fc.record({ symbol: arbFixtureSymbol(), tf: arbGridTf(), prev: fc.integer({ min: START, max: END }), a: arbSpan(), b: arbSpan() }),
        ({ symbol, tf, prev, a, b }) => {
          const n1 = prev + Math.min(a, b);
          const n2 = prev + Math.max(a, b);
          const at = `${symbol} ${tf}: ${iso(prev)} → ${iso(n1)} ≤ ${iso(n2)}`;
          assert.ok(missingTradingUnits(prev, n1, tf, symbol) <= missingTradingUnits(prev, n2, tf, symbol), `units ${at}`);
          assert.ok(RANK[classifyBarGap(prev, n1, tf, symbol)] <= RANK[classifyBarGap(prev, n2, tf, symbol)], `class ${at}`);
        },
      ),
      PROP,
    );
  });

  test('scheduled closures (every closure shape, random dates and symbols) are never holes', () => {
    fc.assert(
      fc.property(arbClosureShape(), fc.constantFrom(...DAY_UNIT_TFS), fc.boolean(), (shape, tf, ny) => {
        assert.ok(shape.missingTradingDays <= 4, shape.label);
        const anchor = CUSTOM.has(tf) && ny ? 'ny' : 'utc';
        const s = closureSeries(shape, { tf, anchor, barsEachSide: 3 });
        const at = `${shape.label} ${tf}/${anchor}: ${iso(s.prev.time)} → ${iso(s.next.time)}`;
        assert.equal(missingTradingUnits(s.prev.time, s.next.time, tf, shape.symbol), shape.missingTradingDays, at);
        for (let i = 1; i < s.bars.length; i++) {
          assert.notEqual(classifyBarGap(s.bars[i - 1].time, s.bars[i].time, tf, shape.symbol), 'hole', `${at} pair ${i}`);
        }
        // On W and M the same closure never removes a whole week or month.
        const a = tradingDayStartMs(shape.beforeDay);
        const b = tradingDayStartMs(shape.afterDay);
        for (const cal of ['W', 'M']) assert.equal(classifyBarGap(a, b, cal, shape.symbol), 'connected', `${at} ${cal}`);
      }),
      PROP,
    );
  });

  test('a closure of 1–4 trading days on any symbol class and day-unit timeframe is never a hole', () => {
    fc.assert(
      fc.property(
        fc.record({
          symbol: fc.constantFrom(...FIXTURE_SYMBOLS),
          tf: fc.constantFrom(...DAY_UNIT_TFS),
          ny: fc.boolean(),
          startDay: fc.integer({ min: dayOf('2001-01-01'), max: dayOf('2030-12-01') }),
          units: arbClosureUnits(),
          eras: fc.tuple(fc.integer({ min: 2, max: 20 }), fc.integer({ min: 2, max: 20 })),
          seed: fc.integer({ min: 1, max: 0x7fffffff }),
        }),
        ({ symbol, tf, ny, startDay, units, eras, seed }) => {
          const anchor = CUSTOM.has(tf) && ny ? 'ny' : 'utc';
          const s = buildGappedSeries({ symbol, tf, anchor, startDay, eras, gaps: [{ kind: 'closure', units }], seed });
          const { prevTime, nextTime } = s.gaps[0];
          const at = `${units}-day closure ${label(prevTime, nextTime, tf, symbol)} (${anchor})`;
          // buildGappedSeries closes exactly `units` counted trading days.
          assert.equal(missingTradingUnits(prevTime, nextTime, tf, symbol), units, at);
          assert.notEqual(classifyBarGap(prevTime, nextTime, tf, symbol), 'hole', at);
          assert.equal(splitAtHoles(s.bars, tf, symbol).length, 1, at);
        },
      ),
      PROP,
    );
  });
});

// --- Property 1: WebView parity ---

// Feature: p0-history-gaps-replay-sync, Property 1: Bug Condition - Session-aware gap classification (WebView parity)
// **Validates: Requirements 2.6, 3.2**
// window.__ncFxcmPure in desktop/macos/fxcm-provider.js (loaded once through fxcm-harness.mjs)
// must return the same values as canonical-bars.mjs for every input, valid or not.
describe('P0 gap rule Property 1: WebView parity of window.__ncFxcmPure', () => {
  const PROP = { numRuns: NUM_RUNS };
  const START = Date.UTC(2000, 0, 1);
  const END = Date.UTC(2030, 11, 31);
  let h = null;
  let pure = null;

  before(async () => {
    h = await createFxcmHarness({ now: FIXTURE_NOW, boot: false });
    pure = h.pure;
  });
  after(() => {
    for (const t of h?.timers.pending() ?? []) h.timers.clearTimeout(t.id);
    h = null;
    pure = null;
  });

  // Symbol classes: FX, metal, commodity, index, equity CFD (.US), crypto, plus the empty symbol
  // and lower-case spellings (both sides match the patterns case-insensitively).
  const arbSymbol = () => fc.constantFrom(...Object.keys(SYMBOL_SPECS), '', 'btcusd', 'tsla.us');
  const INVALID_TFS = ['', 'bogus', '0', '-15', 'Infinity', 'NaN', 'd', 'H1'];
  const arbTf = () =>
    fc.oneof({ weight: 6, arbitrary: arbGridTf() }, { weight: 1, arbitrary: fc.constantFrom(...INVALID_TFS) });
  const arbTime = () => fc.integer({ min: START, max: END });
  // Up to 4 h either side of a trading-day, week or month start, so pairs straddle the 17:00
  // New York rollover.
  const arbJitter = () => fc.integer({ min: -4 * HOUR_MS, max: 4 * HOUR_MS });

  // `next` k trading days, weeks or months after `prev`, with k around the D1 edges (1/2 and 9/10
  // days, 0/1/2 weeks, 0/1/5/6 months). Each edge kind mostly runs on a timeframe of its own unit
  // (day edges on 1m–4H, custom minutes and D), so the thresholds are hit often; any timeframe
  // (invalid strings included) stays possible.
  const DAY_TFS = GRID_TFS.filter(tf => gapUnitOf(tf) === 'day');
  const tfFor = own => fc.oneof({ weight: 4, arbitrary: own }, { weight: 1, arbitrary: arbTf() });
  const arbEdgeCase = () =>
    fc.oneof(
      fc.record({ prev: arbTime(), k: fc.integer({ min: 0, max: 16 }), j: arbJitter(), tf: tfFor(fc.constantFrom(...DAY_TFS)) })
        .map(({ prev, k, j, tf }) => ({ tf, prev, next: tradingDayStartMs(tradingDayOf(prev) + k) + j })),
      fc.record({ prev: arbTime(), k: fc.integer({ min: 0, max: 4 }), j: arbJitter(), tf: tfFor(fc.constant('W')) })
        .map(({ prev, k, j, tf }) => ({ tf, prev, next: tradingWeekStartMs(Math.floor((tradingDayOf(prev) - 3) / 7) + k) + j })),
      fc.record({ prev: arbTime(), k: fc.integer({ min: 0, max: 8 }), j: arbJitter(), tf: tfFor(fc.constant('M')) })
        .map(({ prev, k, j, tf }) => {
          const d = new Date(tradingDayOf(prev) * DAY_MS);
          return { tf, prev, next: tradingMonthStartMs(d.getUTCFullYear() * 12 + d.getUTCMonth() + k) + j };
        }),
    );
  // Independent times (reversed and equal pairs included) and spans up to about 17 years.
  const arbFreePair = () =>
    fc.oneof(
      fc.record({ prev: arbTime(), next: arbTime() }),
      fc.record({ prev: arbTime(), span: fc.integer({ min: 0, max: 6100 * DAY_MS }) }).map(({ prev, span }) => ({ prev, next: prev + span })),
      arbTime().map(t => ({ prev: t, next: t })),
    );

  const sameGap = (prev, next, tf, symbol) => {
    const at = `${JSON.stringify(symbol)} ${JSON.stringify(tf)}: ${iso(prev)} → ${iso(next)}`;
    assert.equal(pure.missingTradingUnits(prev, next, tf, symbol), missingTradingUnits(prev, next, tf, symbol), `units ${at}`);
    assert.equal(pure.classifyBarGap(prev, next, tf, symbol), classifyBarGap(prev, next, tf, symbol), `class ${at}`);
  };
  const samePeriodEnd = (t, tf) => {
    // assert.equal is Object.is here, so NaN matches NaN.
    assert.equal(pure.fxcmPeriodEnd(t, tf), fxcmPeriodEnd(t, tf), `period end ${JSON.stringify(tf)} ${iso(t)}`);
  };

  // New York DST switch day (UTC day index) for `year`: second Sunday of March and first Sunday
  // of November from 2007, first Sunday of April and last Sunday of October before.
  const nthSunday = (year, month, n) => {
    const first = Date.UTC(year, month, 1) / DAY_MS;
    return first + ((7 - new Date(first * DAY_MS).getUTCDay()) % 7) + (n - 1) * 7;
  };
  const lastSunday = (year, month) => {
    const last = Date.UTC(year, month + 1, 0) / DAY_MS;
    return last - new Date(last * DAY_MS).getUTCDay();
  };
  const dstSwitchDay = (year, spring) =>
    year >= 2007 ? (spring ? nthSunday(year, 2, 2) : nthSunday(year, 10, 1)) : (spring ? nthSunday(year, 3, 1) : lastSunday(year, 9));
  const arbDstWeekTime = () =>
    fc.record({ year: fc.integer({ min: 2000, max: 2030 }), spring: fc.boolean(), off: fc.integer({ min: -4 * DAY_MS, max: 4 * DAY_MS }) })
      .map(({ year, spring, off }) => dstSwitchDay(year, spring) * DAY_MS + off);

  test('the provider exposes the three functions on the frozen __ncFxcmPure object', () => {
    assert.ok(pure, 'window.__ncFxcmPure is defined');
    assert.ok(Object.isFrozen(pure));
    for (const name of ['missingTradingUnits', 'classifyBarGap', 'fxcmPeriodEnd']) assert.equal(typeof pure[name], 'function', name);
    // The DST-week generator hits real switch days.
    assert.equal(new Date(dstSwitchDay(2026, true) * DAY_MS).toISOString().slice(0, 10), '2026-03-08');
    assert.equal(new Date(dstSwitchDay(2026, false) * DAY_MS).toISOString().slice(0, 10), '2026-11-01');
    assert.equal(new Date(dstSwitchDay(2005, true) * DAY_MS).toISOString().slice(0, 10), '2005-04-03');
    assert.equal(new Date(dstSwitchDay(2005, false) * DAY_MS).toISOString().slice(0, 10), '2005-10-30');
  });

  test('classifyBarGap and missingTradingUnits match canonical-bars.mjs near the D1 edges', () => {
    fc.assert(
      fc.property(arbEdgeCase(), arbSymbol(), ({ prev, next, tf }, symbol) => sameGap(prev, next, tf, symbol)),
      PROP,
    );
  });

  test('classifyBarGap and missingTradingUnits match canonical-bars.mjs for free, reversed and equal pairs', () => {
    fc.assert(
      fc.property(arbFreePair(), arbTf(), arbSymbol(), ({ prev, next }, tf, symbol) => sameGap(prev, next, tf, symbol)),
      PROP,
    );
  });

  test('fxcmPeriodEnd matches canonical-bars.mjs at random times, DST-switch weeks and bucket edges', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.tuple(arbTime(), arbTf()),
          // DST weeks on the New York session timeframes, where 2H/4H buckets are cut at the
          // 23- or 25-hour trading day's start.
          fc.tuple(arbDstWeekTime(), fc.oneof({ weight: 3, arbitrary: fc.constantFrom('120', '240', 'D', 'W', 'M') }, { weight: 1, arbitrary: arbTf() })),
        ),
        ([t, tf]) => {
        samePeriodEnd(t, tf);
        // The exact bucket boundary and the last millisecond before it.
        const end = fxcmPeriodEnd(t, tf);
        if (Number.isFinite(end)) {
          samePeriodEnd(end, tf);
          samePeriodEnd(end - 1, tf);
        }
      }),
      PROP,
    );
  });

  test('bad input gives the same values: NaN, Infinity, undefined, equal and reversed times', () => {
    const a = Date.UTC(2026, 2, 8, 6, 30);
    const b = a + 400 * DAY_MS;
    const bad = [NaN, Infinity, -Infinity, undefined, null];
    const tfs = [...GRID_TFS, ...INVALID_TFS, undefined, null];
    const symbols = ['EURUSD', 'XAUUSD', 'AAPL.US', 'BTCUSD', '', undefined];
    for (const tf of tfs) {
      for (const symbol of symbols) {
        for (const [p, n] of [[a, a], [b, a], [a, b], ...bad.flatMap(x => [[x, b], [a, x], [x, x]])]) sameGap(p, n, tf, symbol);
      }
      for (const t of [...bad, a, b]) samePeriodEnd(t, tf);
    }
    // The safe side of bad input on both sides: connected, 0 units, NaN period end.
    for (const fn of [pure.classifyBarGap, classifyBarGap]) {
      assert.equal(fn(b, a, '15', 'EURUSD'), 'connected');
      assert.equal(fn(NaN, b, 'D', 'EURUSD'), 'connected');
      assert.equal(fn(a, b, 'bogus', 'EURUSD'), 'connected');
    }
    assert.ok(Number.isNaN(pure.fxcmPeriodEnd(NaN, 'M')));
    assert.equal(pure.missingTradingUnits(a, Infinity, 'D', 'EURUSD'), 0);
  });
});

// --- Property 2: server read ---

// **Property 2: Bug Condition** - Server serves connected history, fills gaps and marks holes
// **Validates: Requirements 2.1, 2.2, 3.3, 3.6**
//
// Model. `T` is a generated FXCM series (arbGappedSeries: eras separated by scheduled closures,
// suspect gaps and holes, which are ranges where FXCM itself has no bars). FXCM's view `F` is T,
// optionally minus some lost ranges (bars the VPS store still holds but FXCM no longer returns).
// The staged candle store starts with T minus some removed ranges (bars FXCM has and the store
// lacks). The fake fetchRawResult answers like fxcm_ingestor.cpp createRequest: the newest
// `maxBars` bars of F at or before the cursor, {complete: true}; or, per generated outcome, it
// reports {rows: [], complete: false} (timeout, full queue) or throws. Each case runs 1–3
// requests on the same store and verdict cache (scroll-left and Replay date-jump cursors).
//
// Open seams (design section 3, glossary "Open seam"). A completed fill that returns a full page
// (as many rows as requested) and stops above the older side of the gap it filled leaves a range
// between its oldest row and the next older stored row where FXCM may hold more bars. The server
// records a 'seam' verdict there; the seam breaks the run whatever its gap class, is filled next
// at its cursor (oldest filled row - 1) while the 2-fill budget allows, and is answered with
// pending: true and no gap fields when the budget runs out. A fill at a seam consumes it.
//
// Every expectation comes from an independent model: the store contents and the verdict cache are
// tracked here (the verdict model follows the set and delete calls the server makes on a logging
// wrapper around the real createGapVerdicts, and is checked against the real cache after every
// request), and gap classes come from the oracle in p0-fixtures (refMissingUnits + the D1 table),
// never from canonical-bars.mjs or candle-db.mjs.
//
// Regression (task 7.2 reopen): seed 1364152239 (path below) is XAUUSD D with an almost empty
// store. Request 1 (need 1) fills at the cursor gap with 300 bars and gets a full page whose oldest
// row 2001-01-04 stops above the gap's older side 2001-01-02, so the server opens a seam on that
// pair although its class is 'connected' (one Jan 3 2001 trading day missing). The pre-seam model
// rejected it ("verdict seam for a connected range 2001-01-02 → 2001-01-04"); the seam is valid.
describe('P0 server Property 2: serves connected history, fills gaps and marks holes', () => {
  // Timeframes the server stores (WARM_TFS in server.mjs; 2m and 3m are served from 1m rows).
  const SERVER_TFS = ['1', '5', '15', '30', '60', '120', '240', 'D', 'W', 'M'];
  const META_KEYS = new Set(['noData', 'gapBefore', 'gapFrom', 'pending']);
  const VERDICT_KINDS = new Set(['closure', 'nodata', 'seam']);
  const ALL_TIME = 8_000_000_000_000_000;
  const OHLCV = b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
  const vkey = (a, b) => `${a}|${b}`;
  const REGRESSION = {
    seed: 1364152239,
    path: '195:2:1:1:1:0:4:1:22:22:25:0:0:1:1:1:0:23:0:0:1:0:2:24:0:1:0:0:25:31:25:30:23:0:22:23:4:17:0:1:18:16:17:17:28:16:0:22:27:22:26:22:22:22:22:28:23:25:22:29:22:26:38:25:22:29:22:25:26:22:23:31:23:25:27:22:22:28:25:40:25:22:27:25:29:22:22:22:28:37:37:47:39:41:40:40:41:41:41:41:41:41:41',
  };
  // Regression (reach-past seam): a completed full-page fill that went past the older side of the
  // gap it started from and stopped inside another range the store lacked opened no seam, so the
  // next request joined the older stored row to the page's oldest row across bars FXCM has.
  //   REACH_PAST_MAIN (main property, arbMain): EURUSD 5m, request 1 (scroll) served 2001-01-01
  //     22:05 next to 2001-01-02 00:55 (the oldest row of a full-page fill) across 33 FXCM bars.
  //   REACH_PAST_WALK (eventual completeness, arbHoleWalk): EURUSD 5m, 1 older bar, a 1,989-bar
  //     store hole, FXCM lacks bars 953–1739 of it (a suspect closure), need 1201. Fill 2 crossed
  //     that closure down to the hole's 2nd bar 2003-01-06 00:10; request 1 then served 00:00 next
  //     to 00:10, skipping the FXCM bar 00:05.
  const REACH_PAST_MAIN = {
    seed: 170321769,
    path: '183:1:2:0:2:1:5:2:1:2:1:1:1:2:1:1:1:1:2:3:2:7:3:3:3:5:5:6:12:12:12',
  };
  const REACH_PAST_WALK = {
    seed: -1022914332,
    path: '16:0:0:2:4:3:16:0:0:0:0:0:4:0:3:5:0:0:5:0:0:0:0:1:3:1:7:0:0:4:1:0:0:0:1:8:2:7:7',
  };

  let staged;
  before(async () => {
    staged = await stageServer();
  });
  after(() => staged?.cleanup());

  const newSeen = () => ({
    full: 0, pending: 0, noData: 0, noDataEmpty: 0, shortNoGap: 0, filled: 0, closure: 0, nodata: 0, incomplete: 0, twoCalls: 0,
    seam: 0, seamClosed: 0, seamFill: 0, pendingSeam: 0,
  });

  // Index of the first element of the ascending array `xs` greater than `x`.
  function upper(xs, x) {
    let lo = 0;
    let hi = xs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] <= x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // One series, one staged store and one verdict cache shared by every request of a case.
  //   model     what the bars table holds (initial rows plus every row FXCM returned)
  //   vmodel    pair -> verdict, from the set and delete calls on the logging wrapper
  //   seamSrc   seam pair -> {req, call}: the fill that opened it
  //   edges     oldest row of every completed full-page fill that the store did not hold before
  //             the fill (FXCM may hold bars between it and the next older stored row)
  function createWorld({ symbol, tf, T, F, stored }) {
    const db = staged.openDb();
    const official = new Map(T.map(b => [b.time, OHLCV(b)]));
    const fTimes = F.map(b => b.time);
    const model = new Map(stored.map(b => [b.time, OHLCV(b)]));
    if (model.size) db.putBars(symbol, tf, [...model.values()].map(OHLCV), { touchMeta: false });
    const real = staged.candleDb.createGapVerdicts({ now: () => FIXTURE_NOW });
    const w = {
      symbol, tf, T, F, db, official, model, real,
      vmodel: new Map(),
      seamSrc: new Map(),
      edges: new Set(),
      log: [],
      req: -1,
      call: -1,
    };
    w.oracleClass = (a, b) => expectedGapClass(tf, refMissingUnits(a, b, tf, symbol));
    w.vOf = (a, b) => w.vmodel.get(vkey(a, b)) ?? null;
    w.fCountBetween = (a, b) => Math.max(0, upper(fTimes, b - 1) - upper(fTimes, a));
    w.fHasBetween = (a, b) => w.fCountBetween(a, b) > 0;
    w.modelBetween = (a, b) => [...model.keys()].some(t => t > a && t < b);
    w.prevStored = x => {
      let best = null;
      for (const t of model.keys()) if (t < x && (best === null || t > best)) best = t;
      return best;
    };
    w.modelRows = () => [...model.values()].sort((a, b) => a.time - b.time);
    // getBars caps a read at 5000 rows, so the whole store is read in pages.
    w.storeRows = () => {
      const out = [];
      let to = ALL_TIME;
      for (;;) {
        const page = db.getBars(symbol, tf, to, 5000).map(OHLCV);
        out.unshift(...page);
        if (page.length < 5000) return out;
        to = page[0].time - 1;
      }
    };
    w.verdicts = {
      get: (...a) => real.get(...a),
      set: (s, t, a, b, v) => {
        w.log.push({ type: 'set', s, t, a, b, v, hasA: model.has(a), hasB: model.has(b), between: w.modelBetween(a, b) });
        if (v === 'seam') w.seamSrc.set(vkey(a, b), { req: w.req, call: w.call });
        w.vmodel.set(vkey(a, b), v);
        return real.set(s, t, a, b, v);
      },
      delete: (s, t, a, b) => {
        w.log.push({ type: 'delete', s, t, a, b, was: w.vOf(a, b) });
        w.vmodel.delete(vkey(a, b));
        return real.delete(s, t, a, b);
      },
    };
    return w;
  }

  // Oracle of the connected read (design section 2, connectedRunDesc over getBars): the newest
  // `want` store rows at or before `to`, cut at the first open seam (whatever its class) or the
  // first suspect gap or hole without a closure verdict, the cursor connection to `to + 1` checked
  // first.
  function oracleRun(w, to, want) {
    const rowsDesc = [...w.model.values()].filter(b => b.time <= to).sort((a, b) => a.time - b.time).slice(-want).reverse();
    const brk = (a, b) => {
      const v = w.vOf(a, b);
      if (v === 'seam') return { prevTime: a, nextTime: b, cls: 'seam' };
      const cls = w.oracleClass(a, b);
      return (cls === 'suspect' || cls === 'hole') && v !== 'closure' ? { prevTime: a, nextTime: b, cls } : null;
    };
    if (!rowsDesc.length) return { run: [], gap: null };
    let gap = brk(rowsDesc[0].time, to + 1);
    if (gap) return { run: [], gap };
    let i = 0;
    for (; i + 1 < rowsDesc.length; i++) {
      gap = brk(rowsDesc[i + 1].time, rowsDesc[i].time);
      if (gap) break;
    }
    return { run: rowsDesc.slice(0, i + 1).reverse(), gap };
  }

  // One historical request through serveHistorical, with every per-request clause of Property 2
  // checked against the model. rq = {k, label, to, need, ready, outcomeAt(i)}.
  async function serveChecked(w, rq, seen) {
    const { symbol, tf, model, F } = w;
    const { to } = rq;
    const want = Math.max(1, Math.min(5000, Math.trunc(rq.need)));
    const needCut = Math.min(want, 250);
    const at = `${symbol} ${tf} request ${rq.k} (${rq.label}) to=${iso(to)} need=${want} ready=${rq.ready}`;
    const log = [];
    w.log = log;
    w.req = rq.k;
    w.call = -1;
    const e0 = new Set(model.keys());
    let calls = 0;
    const fetchRawResult = async (s, t, cursor, maxBars) => {
      const o = oracleRun(w, to, want);
      const outcome = rq.outcomeAt(calls) ?? 'ok';
      const ev = { type: 'call', idx: calls, s, t, cursor, maxBars, outcome, o, verdict: o.gap ? w.vOf(o.gap.prevTime, o.gap.nextTime) : null, fill: null };
      w.call = calls;
      calls += 1;
      log.push(ev);
      if (outcome === 'throw') throw new Error('fake ingestor failure');
      if (outcome === 'incomplete') return { rows: [], complete: false };
      const rows = F.filter(b => b.time <= cursor).slice(-maxBars).map(OHLCV);
      const oldest = rows.length ? rows[0].time : null;
      const hadOldest = oldest !== null && model.has(oldest);
      for (const r of rows) model.set(r.time, OHLCV(r));
      ev.fill = { rows: rows.length, oldest, prev: oldest === null ? null : w.prevStored(oldest) };
      if (rows.length === maxBars && !hadOldest) w.edges.add(oldest);
      return { rows, complete: true };
    };

    const res = await staged.candleDb.serveHistorical({ db: w.db, verdicts: w.verdicts, fetchRawResult, ready: rq.ready }, { symbol, tf, to, need: rq.need });
    const { bars, meta } = res;
    const callEv = log.filter(e => e.type === 'call');

    // 3.6: the result is {bars, meta}; the HTTP body is {phase, count: bars.length, bars,
    // ...meta}, so meta holds only the optional gap fields, each set only when it has a value.
    assert.ok(Array.isArray(bars), `${at}: bars is an array`);
    assert.ok(meta && typeof meta === 'object', `${at}: meta is an object`);
    for (const [key, v] of Object.entries(meta)) {
      assert.ok(META_KEYS.has(key), `${at}: unexpected meta key ${key}`);
      assert.notEqual(v, undefined, `${at}: meta.${key} is set without a value`);
    }
    if ('noData' in meta) assert.equal(typeof meta.noData, 'boolean', `${at}: noData`);
    if ('pending' in meta) assert.equal(meta.pending, true, `${at}: pending`);
    for (const key of ['gapBefore', 'gapFrom']) if (key in meta) assert.ok(Number.isFinite(meta[key]), `${at}: ${key}`);

    // Served rows: ascending, at or before the cursor, at most `need`, with FXCM's official
    // OHLCV (3.1 via 3.6: same meaning of `bars`).
    assert.ok(bars.length <= want, `${at}: ${bars.length} bars for need ${want}`);
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      assert.ok(b.time <= to, `${at}: bar ${iso(b.time)} after the cursor`);
      if (i) assert.ok(b.time > bars[i - 1].time, `${at}: bars not ascending at ${i}`);
      assert.deepEqual(OHLCV(b), w.official.get(b.time), `${at}: bar ${iso(b.time)} is not FXCM's bar`);
    }

    // Clause: only rows connected at the suspect cut level (verdicts applied). Every adjacent
    // served pair is connected, or a suspect range with a 'closure' verdict, and never an open
    // seam, whatever its class.
    const connectedOk = (a, b) => {
      if (w.vOf(a, b) === 'seam') return false;
      const cls = w.oracleClass(a, b);
      return cls === 'connected' || (cls === 'suspect' && w.vOf(a, b) === 'closure');
    };
    const pairName = (a, b) => `${iso(a)} → ${iso(b)} (${w.vOf(a, b) === 'seam' ? 'open seam' : w.oracleClass(a, b)})`;
    for (let i = 1; i < bars.length; i++) {
      assert.ok(connectedOk(bars[i - 1].time, bars[i].time), `${at}: served gap ${pairName(bars[i - 1].time, bars[i].time)}`);
    }
    // Clause: the newest served row connects to to + 1.
    if (bars.length) assert.ok(connectedOk(bars.at(-1).time, to + 1), `${at}: newest bar does not connect to the cursor: ${pairName(bars.at(-1).time, to + 1)}`);
    // Together: the served rows are exactly the newest connected run of the store.
    const fin = oracleRun(w, to, want);
    assert.deepEqual(bars.map(OHLCV), fin.run, `${at}: served rows differ from the newest connected run of the store`);
    // Clause: never join rows across an open seam. Below the oldest row of a completed full-page
    // fill, FXCM may hold more bars; a served pair (or the cursor pair) that ends on such a row
    // never spans bars FXCM has, whatever its gap class. A page that ends on a row the store
    // already held leaves the pair below it as it was (a connected store gap the server does not
    // verify, design Limitations), so only rows the fill added count.
    const seq = [...bars.map(b => b.time), to + 1];
    for (let i = 1; i < seq.length; i++) {
      if (!w.edges.has(seq[i])) continue;
      const n = w.fCountBetween(seq[i - 1], seq[i]);
      assert.equal(n, 0, `${at}: served ${iso(seq[i - 1])} next to ${iso(seq[i])} (the oldest row of a full-page fill) across ${n} bars FXCM has`);
    }

    // Clause: at most 2 FXCM calls per request, only when the ingestor is ready, never for a hole
    // already marked nodata, for min(1200, max(300, need - run)) bars, each either
    //   - a gap fill, only while the connected run is shorter than min(need, 250), at the gap
    //     cursor (gap.nextTime - 1; `to` for a cursor gap) or, with no gap, just before the run
    //     (the cursor when the run is empty); or
    //   - an open-seam fill, whatever the run length, at the seam cursor (the seam's newer row - 1).
    //     A seam opened in this request was opened by the call right before it, a completed
    //     full-page fill whose oldest row is newer than the next older stored row (as in the 20.4
    //     integration test), and the cursor is that fill's oldest row - 1.
    assert.ok(callEv.length <= 2, `${at}: ${callEv.length} FXCM calls`);
    for (const e of callEv) {
      assert.ok(rq.ready, `${at}: FXCM called while the ingestor is not ready`);
      assert.equal(e.s, symbol, `${at}: call symbol`);
      assert.equal(e.t, tf, `${at}: call timeframe`);
      assert.notEqual(e.verdict, 'nodata', `${at}: FXCM called for a hole already marked nodata`);
      const g = e.o.gap;
      if (g && g.cls === 'seam') {
        const src = w.seamSrc.get(vkey(g.prevTime, g.nextTime));
        assert.ok(src, `${at}: seam fill at ${iso(g.prevTime)} → ${iso(g.nextTime)}, which no fill opened`);
        if (src.req === rq.k) {
          assert.equal(src.call, e.idx - 1, `${at}: seam fill ${e.idx} does not directly follow the fill that opened the seam (${src.call})`);
          const p = callEv[e.idx - 1];
          assert.equal(p.outcome, 'ok', `${at}: seam opened by a call that did not complete`);
          assert.equal(p.fill.rows, p.maxBars, `${at}: seam opened by a short page`);
          assert.ok(p.fill.prev !== null && p.fill.oldest > p.fill.prev, `${at}: seam opened by a fill with no older stored row below it`);
          assert.equal(e.cursor, p.fill.oldest - 1, `${at}: seam fill cursor ${iso(e.cursor)}, expected the previous fill's oldest row - 1 ${iso(p.fill.oldest - 1)}`);
        }
        assert.equal(e.cursor, g.nextTime - 1, `${at}: seam fill cursor ${iso(e.cursor)}, expected ${iso(g.nextTime - 1)}`);
        seen.seamFill++;
      } else {
        assert.ok(e.o.run.length < needCut, `${at}: FXCM called with a connected run of ${e.o.run.length} >= ${needCut} and no open seam`);
        const expectCursor = g ? g.nextTime - 1 : e.o.run.length ? e.o.run[0].time - 1 : to;
        assert.equal(e.cursor, expectCursor, `${at}: fill cursor ${iso(e.cursor)}, expected ${iso(expectCursor)} (gap ${g ? `${iso(g.prevTime)} → ${iso(g.nextTime)}` : 'none'})`);
      }
      assert.equal(e.maxBars, Math.min(1200, Math.max(300, want - e.o.run.length)), `${at}: fill size`);
    }

    // Verdict operations, grouped by the call they follow.
    const segs = [];
    for (const e of log) {
      if (e.type === 'call') segs.push({ call: e, ops: [] });
      else {
        assert.ok(segs.length, `${at}: verdict ${e.type} ${iso(e.a)} → ${iso(e.b)} without an FXCM call`);
        segs.at(-1).ops.push(e);
      }
    }
    for (const { call, ops } of segs) {
      const range = e => `${iso(e.a)} → ${iso(e.b)}`;
      // Clause: no verdict (and the open seam kept) after a call that did not complete.
      if (call.outcome !== 'ok') {
        assert.deepEqual(ops.map(e => `${e.type} ${e.v ?? ''} ${range(e)}`), [], `${at}: verdict operations after a call that did not complete`);
        continue;
      }
      for (const e of ops) {
        assert.equal(e.s, symbol, `${at}: verdict symbol`);
        assert.equal(e.t, tf, `${at}: verdict timeframe`);
      }
      const dels = ops.filter(e => e.type === 'delete');
      const sets = ops.filter(e => e.type === 'set');
      const g = call.o.gap;
      // Clause: a completed fill consumes the seam it started from, and deletes nothing else.
      if (g && g.cls === 'seam') {
        assert.deepEqual(dels.map(e => [e.a, e.b, e.was]), [[g.prevTime, g.nextTime, 'seam']], `${at}: the fill at the seam ${iso(g.prevTime)} → ${iso(g.nextTime)} did not consume it`);
      } else {
        assert.deepEqual(dels.map(range), [], `${at}: verdict deleted by a fill that did not start from a seam`);
      }
      for (const e of sets) assert.ok(VERDICT_KINDS.has(e.v), `${at}: unknown verdict ${e.v}`);
      const seamSets = sets.filter(e => e.v === 'seam');
      const gapSets = sets.filter(e => e.v !== 'seam');
      // At most one seam (below the page) and one closure or nodata (the range FXCM confirmed
      // empty) per call.
      assert.ok(seamSets.length <= 1 && gapSets.length <= 1, `${at}: verdicts for one call: ${sets.map(e => `${e.v} ${range(e)}`).join(', ')}`);
      // Clause: a 'seam' verdict only below a completed full page, between its oldest row and the
      // next older stored row (design section 3: the page is full and its oldest row is newer than
      // that row). It is required when the page stopped above the older side of the gap it filled
      // (the multi-fill case of task 20.4). A full page that reached past that side may also leave
      // an open seam; whether or not it records one, the no-join clause above holds the server to
      // never joining rows across bars FXCM has below the page.
      const f = call.fill;
      const reach = g ? g.prevTime : f.prev;
      const mayOpenSeam = f.rows === call.maxBars && f.prev !== null && f.oldest > f.prev;
      const opensSeam = mayOpenSeam && f.oldest > reach;
      if (opensSeam) assert.equal(seamSets.length, 1, `${at}: a full page that stopped at ${iso(f.oldest)}, above the older side ${iso(reach)}, opened no seam`);
      if (seamSets.length) {
        const e = seamSets[0];
        const why = f.rows < call.maxBars ? 'a short page' : 'a full page with no older stored row';
        assert.ok(mayOpenSeam, `${at}: seam ${range(e)} after ${why}`);
        assert.deepEqual([e.a, e.b], [f.prev, f.oldest], `${at}: seam ${range(e)}, expected ${iso(f.prev)} → ${iso(f.oldest)}`);
        assert.ok(e.hasA && e.hasB && !e.between, `${at}: seam ${range(e)} is not a store gap`);
        seen.seam++;
      } else if (g && g.cls === 'seam') {
        seen.seamClosed++;
      }
      // Clauses: a 'closure' verdict only for a suspect range FXCM returned empty, a 'nodata'
      // verdict only for a hole FXCM returned empty, never for the open seam below a full page
      // that stopped above its gap's older side.
      if (opensSeam) assert.deepEqual(gapSets.map(e => `${e.v} ${range(e)}`), [], `${at}: closure or nodata below a full page that stopped above its gap's older side`);
      for (const e of gapSets) {
        const cls = w.oracleClass(e.a, e.b);
        assert.ok(cls === 'suspect' || cls === 'hole', `${at}: verdict ${e.v} for a ${cls} range ${range(e)}`);
        assert.equal(e.v, cls === 'hole' ? 'nodata' : 'closure', `${at}: verdict ${e.v} for a ${cls} range ${range(e)}`);
        assert.ok(!w.fHasBetween(e.a, e.b), `${at}: verdict ${e.v} ${range(e)} although FXCM has ${w.fCountBetween(e.a, e.b)} bars there`);
        assert.ok(e.hasA && (e.b === to + 1 || e.hasB), `${at}: verdict ${range(e)} is not a store gap`);
        assert.ok(!e.between, `${at}: verdict ${range(e)} spans stored rows`);
      }
    }
    // The verdict model is the real cache: same pairs, same verdicts.
    assert.equal(w.real.size, w.vmodel.size, `${at}: verdict cache size`);
    for (const [k, v] of w.vmodel) {
      const [a, b] = k.split('|').map(Number);
      assert.equal(w.real.get(symbol, tf, a, b), v, `${at}: cached verdict for ${iso(a)} → ${iso(b)}`);
    }

    // Answer kinds.
    const short = bars.length < needCut;
    const incomplete = callEv.some(e => e.outcome !== 'ok');
    const b0 = bars.length ? bars[0].time : to + 1;
    const seamOpen = Boolean(fin.gap && fin.gap.cls === 'seam');
    if (incomplete) {
      // Clause: pending: true and no verdict when the FXCM call did not complete. The answer
      // follows that call at once.
      assert.deepEqual(meta, { pending: true }, `${at}: answer after an incomplete call`);
      assert.notEqual(callEv.at(-1).outcome, 'ok', `${at}: FXCM called again after an incomplete call`);
    } else if (seamOpen) {
      // Clause: the connected run up to an open seam with pending: true and no gap fields, only
      // when FXCM could not be asked (not ready) or both fills were used.
      assert.ok(!rq.ready || callEv.length === 2, `${at}: stopped at the open seam ${iso(fin.gap.prevTime)} → ${iso(fin.gap.nextTime)} after ${callEv.length} calls (ready)`);
      assert.deepEqual(meta, { pending: true }, `${at}: answer at an open seam`);
      seen.pendingSeam++;
    } else if (!short) {
      // Enough connected rows and no open seam: served from the store as today, no gap fields.
      assert.deepEqual(meta, {}, `${at}: gap fields on a full connected answer`);
    } else if (fin.gap && w.vOf(fin.gap.prevTime, fin.gap.nextTime) === 'nodata') {
      // Clause: a hole FXCM confirmed empty is answered with noData = (bars.length === 0),
      // gapBefore = the oldest connected bar time (or to + 1) and gapFrom = the older era's
      // newest time.
      const newestOlder = w.prevStored(b0) ?? NaN;
      assert.deepEqual(meta, { noData: bars.length === 0, gapBefore: b0, gapFrom: newestOlder }, `${at}: no-data fields`);
      assert.equal(w.oracleClass(meta.gapFrom, meta.gapBefore), 'hole', `${at}: no-data answer for a non-hole`);
      assert.ok(!w.fHasBetween(meta.gapFrom, meta.gapBefore), `${at}: no-data answer although FXCM has bars in the hole`);
    } else if (fin.gap) {
      // An unverified gap remains only when FXCM could not be asked (not ready) or both fills
      // were used; the answer is then pending, so the client never treats it as an end.
      assert.ok(!rq.ready || callEv.length === 2, `${at}: stopped at an unverified gap after ${callEv.length} calls (ready)`);
      assert.deepEqual(meta, { pending: true }, `${at}: unverified gap without pending`);
    } else {
      // No gap: the store holds nothing older at or before the cursor. When ready, FXCM was
      // asked for the bars before the run with both fills (the second one finds nothing new or
      // the fill budget ran out).
      assert.equal(w.prevStored(b0), null, `${at}: short run with older stored rows and no gap`);
      assert.ok(!rq.ready || callEv.length === 2, `${at}: short run served without asking FXCM (${callEv.length} calls)`);
      assert.deepEqual(meta, {}, `${at}: gap fields without a gap`);
    }
    // Clause: no served row at or before gapFrom.
    if ('gapFrom' in meta) for (const b of bars) assert.ok(b.time > meta.gapFrom, `${at}: served ${iso(b.time)} at or before gapFrom ${iso(meta.gapFrom)}`);
    // 2.2: a short connected run with a ready ingestor is never served without asking FXCM,
    // unless the hole is already known to be empty.
    if (short && rq.ready && !callEv.length) {
      assert.ok(fin.gap && w.vOf(fin.gap.prevTime, fin.gap.nextTime) === 'nodata', `${at}: short run served without an FXCM call`);
    }

    // 3.3: the bars table keeps every row it held and only adds FXCM's rows.
    assert.deepEqual(w.storeRows(), w.modelRows(), `${at}: store rows differ from the held rows plus FXCM's rows`);
    assert.equal(w.db.stats().bars, model.size, `${at}: store row count`);

    if (!short) seen.full++;
    if (meta.pending) seen.pending++;
    if ('noData' in meta) seen.noData++;
    if (meta.noData === true) seen.noDataEmpty++;
    if (short && !Object.keys(meta).length) seen.shortNoGap++;
    if (incomplete) seen.incomplete++;
    if (callEv.length === 2) seen.twoCalls++;
    // A fill that FXCM answered with bars the store lacked and that the answer serves.
    if (callEv.some(e => e.outcome === 'ok') && bars.some(b => !e0.has(b.time))) seen.filled++;
    for (const e of log) if (e.type === 'set' && e.v !== 'seam') seen[e.v]++;
    return { bars, meta, callEv, seamOpen };
  }

  // Index ranges [start, start + len) from per-mille fractions of the series length.
  function indexSet(removals, n) {
    const out = new Set();
    for (const { start, len } of removals) {
      const s = Math.floor((start / 1000) * n);
      const e = Math.min(n, s + Math.floor((len / 1000) * n));
      for (let i = s; i < e; i++) out.add(i);
    }
    return out;
  }

  function cursorOf(c, T, gaps, prev) {
    const n = T.length;
    const idx = f => Math.min(n - 1, Math.floor((f / 1001) * n));
    switch (c.kind) {
      case 'at':
        return T[idx(c.at)].time;
      case 'gap':
        if (gaps.length) {
          const g = gaps[Math.min(gaps.length - 1, Math.floor((c.at / 1001) * gaps.length))];
          return g.prevTime + 1 + Math.floor((c.within / 1000) * Math.max(0, g.nextTime - g.prevTime - 2));
        }
        return T[idx(c.at)].time - 1;
      case 'after':
        return T[n - 1].time + c.at;
      case 'scroll':
        // Scroll left from the previous answer: past a marked hole the client jumps to the older
        // era (cursor = gapFrom, a Replay date jump), else it asks for the bars before its oldest.
        if (!prev) return T[n - 1].time;
        if (prev.meta.gapFrom !== undefined) return prev.meta.gapFrom;
        return (prev.bars.length ? prev.bars[0].time : prev.to + 1) - 1;
      default:
        return T[idx(c.at)].time - 1;
    }
  }

  const arbFrac = () => fc.integer({ min: 0, max: 1000 });
  const arbRemovals = maxLength => fc.array(fc.record({ start: arbFrac(), len: fc.integer({ min: 0, max: 600 }) }), { maxLength });
  const arbOutcome = () =>
    fc.oneof(
      { arbitrary: fc.constant('ok'), weight: 6 },
      { arbitrary: fc.constant('incomplete'), weight: 1 },
      { arbitrary: fc.constant('throw'), weight: 1 },
    );
  const arbRequest = () =>
    fc.record({
      cursor: fc.oneof(
        fc.record({ kind: fc.constant('before'), at: arbFrac() }),
        fc.record({ kind: fc.constant('at'), at: arbFrac() }),
        fc.record({ kind: fc.constant('gap'), at: arbFrac(), within: arbFrac() }),
        fc.record({ kind: fc.constant('after'), at: fc.integer({ min: 1, max: 5 * DAY_MS }) }),
        fc.record({ kind: fc.constant('scroll') }),
      ),
      need: fc.oneof(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max: 400 }), fc.constant(300)),
      ready: fc.oneof({ arbitrary: fc.constant(true), weight: 9 }, { arbitrary: fc.constant(false), weight: 1 }),
      outcomes: fc.tuple(arbOutcome(), arbOutcome()),
    });
  // Kept unchanged so the pinned regression path still names the same case.
  const arbCase = () =>
    fc.record({
      series: arbGappedSeries({ tfs: SERVER_TFS, maxEraBars: 120 }),
      storeMissing: arbRemovals(3),
      fxcmMissing: fc.oneof({ arbitrary: fc.constant([]), weight: 3 }, { arbitrary: arbRemovals(2), weight: 1 }),
      requests: fc.array(arbRequest(), { minLength: 1, maxLength: 3 }),
    });

  // Longer eras and deeper requests, so fills return full pages that stop above the older side
  // of their gap and open seams (arbCase reaches that only rarely, as in the pinned seed).
  const arbSeamRequest = () =>
    fc.record({
      cursor: fc.oneof(
        fc.record({ kind: fc.constant('at'), at: arbFrac() }),
        fc.record({ kind: fc.constant('gap'), at: arbFrac(), within: arbFrac() }),
        fc.record({ kind: fc.constant('after'), at: fc.integer({ min: 1, max: 5 * DAY_MS }) }),
        fc.record({ kind: fc.constant('scroll') }),
        fc.record({ kind: fc.constant('scroll') }),
        fc.record({ kind: fc.constant('scroll') }),
      ),
      need: fc.oneof(fc.integer({ min: 1, max: 400 }), fc.integer({ min: 300, max: 1500 }), fc.constant(300)),
      ready: fc.oneof({ arbitrary: fc.constant(true), weight: 3 }, { arbitrary: fc.constant(false), weight: 1 }),
      outcomes: fc.tuple(arbOutcome(), arbOutcome()),
    });
  const arbSeamCase = () =>
    fc.record({
      series: arbGappedSeries({ tfs: ['5', '15', '30', '60', '240', 'D', 'W', 'M'], minEraBars: 200, maxEraBars: 500 }),
      storeMissing: fc.array(fc.record({ start: arbFrac(), len: fc.integer({ min: 200, max: 900 }) }), { minLength: 1, maxLength: 2 }),
      fxcmMissing: fc.oneof({ arbitrary: fc.constant([]), weight: 3 }, { arbitrary: arbRemovals(2), weight: 1 }),
      requests: fc.array(arbSeamRequest(), { minLength: 1, maxLength: 4 }),
    });

  // The main property's arbitrary; kept unchanged so REACH_PAST_MAIN still names the same case.
  const arbMain = () => fc.oneof({ arbitrary: arbCase(), weight: 3 }, { arbitrary: arbSeamCase(), weight: 1 });

  // The per-request property over one generated case: 1–3 requests on one store and cache.
  async function runCase(c, seen) {
    const { symbol, tf, bars: T } = c.series;
    const n = T.length;
    const removed = indexSet(c.storeMissing, n);
    const lost = indexSet(c.fxcmMissing, n);
    const F = T.filter((_, i) => !lost.has(i));
    const w = createWorld({ symbol, tf, T, F, stored: T.filter((_, i) => !removed.has(i)) });
    try {
      assert.deepEqual(w.storeRows(), w.modelRows(), 'the staged store holds the initial rows unchanged');
      let prev = null;
      for (const [k, rq] of c.requests.entries()) {
        const to = cursorOf(rq.cursor, T, c.series.gaps, prev);
        const r = await serveChecked(w, { k, label: rq.cursor.kind, to, need: rq.need, ready: rq.ready, outcomeAt: i => rq.outcomes[i] }, seen);
        prev = { to, bars: r.bars, meta: r.meta };
      }
    } finally {
      w.db.close();
    }
  }

  test('serveHistorical serves connected rows, fills at the gap or open-seam cursor, records verdicts and marks holes', async t => {
    // How often each answer kind and verdict was reached (checked after the run, so the generators
    // cannot silently stop exercising a clause).
    const seen = newSeen();
    await fc.assert(fc.asyncProperty(arbMain(), c => runCase(c, seen)), { numRuns: NUM_RUNS });
    t.diagnostic(`answer kinds and verdicts reached: ${JSON.stringify(seen)}`);
    // Seams open here (arbSeamCase), but a later request rarely comes back to fill or close one,
    // or finds it open with no fill budget; the walk test below requires those kinds.
    const WALK_KINDS = new Set(['seamClosed', 'seamFill', 'pendingSeam']);
    for (const [kind, count] of Object.entries(seen)) if (!WALK_KINDS.has(kind)) assert.ok(count > 0, `the generated cases never reached '${kind}'`);
  });

  test('regression seed 1364152239: a full page above a connected gap opens a seam (XAUUSD D)', async () => {
    const seen = newSeen();
    const cases = [];
    await fc.assert(
      fc.asyncProperty(arbCase(), c => {
        cases.push(`${c.series.symbol} ${c.series.tf}`);
        return runCase(c, seen);
      }),
      { seed: REGRESSION.seed, path: REGRESSION.path, numRuns: 1 },
    );
    assert.deepEqual(cases, ['XAUUSD D'], 'the pinned path replays the XAUUSD D case');
    assert.ok(seen.seam >= 1, `the pinned case opens a seam (${JSON.stringify(seen)})`);
  });

  test('regression seed 170321769: a full page that reached past its gap opens a seam below it (EURUSD 5m)', async () => {
    // A path replay that passes also runs the later shrink siblings of the pinned value; they must
    // pass too, but only the pinned (first) case is named and counted.
    const seen = newSeen();
    const cases = [];
    await fc.assert(
      fc.asyncProperty(arbMain(), c => {
        cases.push(`${c.series.symbol} ${c.series.tf}`);
        return runCase(c, cases.length === 1 ? seen : newSeen());
      }),
      { seed: REACH_PAST_MAIN.seed, path: REACH_PAST_MAIN.path, numRuns: 1, endOnFailure: true },
    );
    assert.equal(cases[0], 'EURUSD 5', 'the pinned path replays the EURUSD 5m case');
    assert.ok(seen.seam >= 1, `the pinned case opens a seam (${JSON.stringify(seen)})`);
  });

  // Eventual completeness (Property 2, holes larger than one fill). The FXCM series T is one
  // contiguous run of grid bars: an older era O (stored), the former hole H (the store lacks
  // 1,201–6,000 bars, a suspect gap or a hole by class) and a newer era N (stored; the client holds
  // it). FXCM holds all of H, part of it (a lost sub-range L) or none of it. The client pages left
  // from N with one shared verdict cache: the first cursor is N[0] - 1, then the oldest served bar
  // - 1 each time (the same cursor again after an empty pending answer).
  //
  // Each answer passes every per-request clause above and, because the store starts contiguous
  // apart from H, a stronger no-silent-join check: no served pair, and not the cursor pair, spans
  // a bar FXCM has. The walk ends when an answer reaches O (the former hole is crossed) or carries
  // gap fields, which must then name a hole FXCM lacks. Every FXCM bar of H newer than that point
  // was served.
  //
  // Request bound when every fill completes: ceil(missing / (2 × fillSize)) + 1, fillSize the
  // smallest fill size used. Two fills in one request need the seam inside the answer window, so
  // the bound applies to need > 1200 (the engine sends depth 2400). With need ≤ 1200 the window
  // ends at the first fill's oldest row, each request fills once at the seam cursor, and the bound
  // is ceil(missing / max(need, 300)) + 1. Each fill that did not complete, and each request that
  // found the ingestor not ready, may cost one request.
  const WALK_TFS = ['5', '15', '30'];
  const arbHoleWalk = () =>
    fc.record({
      symbol: fc.constantFrom(...FIXTURE_SYMBOLS),
      tf: fc.constantFrom(...WALK_TFS),
      start: fc.integer({ min: dayOf('2003-01-06'), max: dayOf('2024-06-03') }),
      older: fc.integer({ min: 1, max: 1500 }),
      missing: fc.integer({ min: 1201, max: 6000 }),
      newer: fc.integer({ min: 1, max: 400 }),
      fxcm: fc.oneof(
        { arbitrary: fc.constant({ kind: 'all' }), weight: 3 },
        { arbitrary: fc.record({ kind: fc.constant('part'), start: arbFrac(), len: fc.integer({ min: 1, max: 1000 }) }), weight: 2 },
        { arbitrary: fc.constant({ kind: 'none' }), weight: 1 },
      ),
      need: fc.oneof(
        { arbitrary: fc.constant(2400), weight: 2 },
        { arbitrary: fc.integer({ min: 1201, max: 2400 }), weight: 2 },
        { arbitrary: fc.integer({ min: 300, max: 1200 }), weight: 1 },
      ),
      outcomes: fc.oneof(
        { arbitrary: fc.constant([]), weight: 3 },
        { arbitrary: fc.array(fc.constantFrom('ok', 'ok', 'incomplete', 'throw'), { maxLength: 4 }), weight: 1 },
      ),
      // Requests that find the ingestor not ready (the answer is pending without a call).
      notReady: fc.oneof(
        { arbitrary: fc.constant([]), weight: 3 },
        { arbitrary: fc.array(fc.boolean(), { maxLength: 6 }), weight: 1 },
      ),
      seed: fc.integer({ min: 1, max: 0x7fffffff }),
    });

  const newWalk = () => ({ all: 0, part: 0, none: 0, crossed: 0, marked: 0, strictBound: 0, multiFillRequests: 0, maxRequests: 0 });

  // One walk across the former hole, every clause checked; counters go to `seen` and `walk`.
  async function runWalk(c, seen, walk) {
        const { symbol, tf, older, missing, newer, need } = c;
        const T = makeBars({ symbol, tf, from: dateOf(c.start), count: older + missing + newer, seed: c.seed });
        const O = T.slice(0, older);
        const H = T.slice(older, older + missing);
        const N = T.slice(older + missing);
        const holeCls = expectedGapClass(tf, refMissingUnits(O.at(-1).time, N[0].time, tf, symbol));
        fc.pre(holeCls !== 'connected');
        const lost = new Set();
        if (c.fxcm.kind === 'none') for (const b of H) lost.add(b.time);
        if (c.fxcm.kind === 'part') {
          const s = Math.floor((c.fxcm.start / 1001) * missing);
          const e = Math.min(missing, s + Math.max(1, Math.floor((c.fxcm.len / 1000) * missing)));
          for (let i = s; i < e; i++) lost.add(H[i].time);
        }
        const F = T.filter(b => !lost.has(b.time));
        const FH = H.filter(b => !lost.has(b.time));
        const w = createWorld({ symbol, tf, T, F, stored: [...O, ...N] });
        const label = `${symbol} ${tf} ${c.fxcm.kind} hole ${holeCls} ${missing} bars ${iso(H[0].time)} .. ${iso(H.at(-1).time)} (FXCM ${FH.length}), need ${need}`;
        let callNo = 0;
        const outcomeAt = () => c.outcomes[callNo++] ?? 'ok';
        try {
          let to = N[0].time - 1;
          const served = new Map();
          let requests = 0;
          let failures = 0;
          let fsMin = Infinity;
          let marked = null;
          let crossed = false;
          const cap = Math.ceil(missing / 300) + 10 + c.outcomes.length + c.notReady.length;
          while (requests < cap) {
            const ready = !c.notReady[requests];
            const r = await serveChecked(w, { k: requests, label: `walk ${c.fxcm.kind}`, to, need, ready, outcomeAt }, seen);
            const at = `${label}: request ${requests} to=${iso(to)} ready=${ready}`;
            requests++;
            const failed = r.callEv.filter(e => e.outcome !== 'ok').length + (ready ? 0 : 1);
            failures += failed;
            for (const e of r.callEv) fsMin = Math.min(fsMin, e.maxBars);
            if (r.callEv.length === 2 && !failed) walk.multiFillRequests++;
            // No silent join: every served pair and the cursor pair are adjacent in FXCM's series.
            const seq = [...r.bars.map(b => b.time), to + 1];
            for (let i = 1; i < seq.length; i++) {
              const n = w.fCountBetween(seq[i - 1], seq[i]);
              assert.equal(n, 0, `${at}: served ${iso(seq[i - 1])} next to ${iso(seq[i])} across ${n} bars FXCM has`);
            }
            for (const b of r.bars) served.set(b.time, b);
            // A pending answer with a ready ingestor and complete fills stops at an open seam or
            // used both fills.
            if (r.meta.pending && !failed) {
              const b0 = r.bars.length ? r.bars[0].time : to + 1;
              assert.ok(r.seamOpen || r.callEv.length === 2, `${at}: pending after ${r.callEv.length} complete fills without an open seam`);
            }
            if (r.meta.pending && r.seamOpen) {
              const b0 = r.bars.length ? r.bars[0].time : to + 1;
              assert.equal(w.vOf(w.prevStored(b0), b0), 'seam', `${at}: pending at a seam that is not right below the oldest served bar`);
            }
            if ('gapFrom' in r.meta || 'gapBefore' in r.meta) {
              // Gap fields only for a hole FXCM lacks.
              assert.equal(w.oracleClass(r.meta.gapFrom, r.meta.gapBefore), 'hole', `${at}: gap fields for a non-hole`);
              assert.equal(w.fCountBetween(r.meta.gapFrom, r.meta.gapBefore), 0, `${at}: gap fields ${iso(r.meta.gapFrom)} → ${iso(r.meta.gapBefore)} for a range FXCM has bars in`);
              marked = r.meta;
              break;
            }
            if (r.bars.length && r.bars[0].time < H[0].time) {
              crossed = true;
              break;
            }
            if (r.bars.length) to = r.bars[0].time - 1;
            else assert.equal(r.meta.pending, true, `${at}: empty answer without gap fields or pending`);
          }
          assert.ok(crossed || marked, `${label}: neither crossed the former hole nor met gap fields within ${requests} requests`);
          // Every FXCM bar of the former hole newer than the marked range was served.
          const floor = marked ? marked.gapBefore : -Infinity;
          const unserved = FH.filter(b => b.time >= floor && !served.has(b.time));
          assert.deepEqual(unserved.slice(0, 3).map(b => iso(b.time)), [], `${label}: ${unserved.length} FXCM bars of the former hole never served`);
          // Every fill landed in the store: the store holds every FXCM bar of H newer than the mark.
          for (const b of FH) if (b.time >= floor) assert.ok(w.model.has(b.time), `${label}: FXCM bar ${iso(b.time)} not stored`);
          // Request bound.
          const fs = Number.isFinite(fsMin) ? fsMin : 1200;
          const bound = need > 1200 ? Math.ceil(missing / (2 * fs)) + 1 : Math.ceil(missing / Math.max(need, 300)) + 1;
          assert.ok(requests <= bound + failures, `${label}: ${requests} requests (bound ${bound}, fill size ${fs}, ${failures} incomplete fills or not-ready requests)`);
          if (!failures && need > 1200) walk.strictBound++;
          walk[c.fxcm.kind]++;
          if (crossed) walk.crossed++;
          if (marked) walk.marked++;
          walk.maxRequests = Math.max(walk.maxRequests, requests);
        } finally {
          w.db.close();
        }
  }

  test('eventual completeness: paging across a hole larger than one fill serves every FXCM bar in it, within the request bound', async t => {
    const seen = newSeen();
    const walk = newWalk();
    await fc.assert(fc.asyncProperty(arbHoleWalk(), c => runWalk(c, seen, walk)), { numRuns: NUM_RUNS });
    t.diagnostic(`walks: ${JSON.stringify(walk)}; answer kinds and verdicts: ${JSON.stringify(seen)}`);
    for (const kind of ['all', 'part', 'none', 'crossed', 'marked', 'strictBound', 'multiFillRequests']) assert.ok(walk[kind] > 0, `the generated walks never reached '${kind}'`);
    for (const kind of ['seam', 'seamClosed', 'seamFill', 'pendingSeam', 'nodata']) assert.ok(seen[kind] > 0, `the generated walks never reached '${kind}'`);
  });

  test('regression seed -1022914332: a fill that crossed a suspect closure to the hole\'s 2nd bar opens a seam below it (EURUSD 5m walk)', async () => {
    // Only the pinned (first) case is named and counted; later shrink siblings must pass too.
    const seen = newSeen();
    const walk = newWalk();
    const cases = [];
    await fc.assert(
      fc.asyncProperty(arbHoleWalk(), c => {
        cases.push(`${c.symbol} ${c.tf} ${c.fxcm.kind} older ${c.older} missing ${c.missing} need ${c.need}`);
        return cases.length === 1 ? runWalk(c, seen, walk) : runWalk(c, newSeen(), newWalk());
      }),
      { seed: REACH_PAST_WALK.seed, path: REACH_PAST_WALK.path, numRuns: 1, endOnFailure: true },
    );
    assert.equal(cases[0], 'EURUSD 5 part older 1 missing 1989 need 1201', 'the pinned path replays the EURUSD 5m walk');
    assert.equal(walk.crossed + walk.marked, 1, `the pinned walk ends (${JSON.stringify(walk)})`);
    assert.ok(seen.seam >= 2, `the pinned walk opens the reach-past seam (${JSON.stringify(seen)})`);
  });
});

// --- Task 7.6: server helper unit tests ---
//
// Decision tables of connectedRunDesc, historicalServePlan and createGapVerdicts (design section
// 2), run on the staged candle-db, and fetchRawResult (design section 3) from the `nc:raw-queue`
// block of azure-fxcm/server.mjs.
//
// server.mjs is never imported (it spawns the ingestor and opens the HTTP port at load time). The
// test reads it as text, slices the block between the `// nc:raw-queue:start` and
// `// nc:raw-queue:end` markers and runs it in a vm context that holds fakes for every free name
// of the block. Any other free name would throw a ReferenceError here.
//
// Reply delivery: the ingestor's stdout handler `receive()` lives outside the block. For a `bar`
// line it stores the row with `requests.get(s).rows.set(time, row)`, and for an `end` line it calls
// `finishReq(s, true)`; the child `close` handler calls `finishReq(id, false)`. The tests drive
// those two entry points directly on the vm context (`ingestBar`, `ingestEnd` below), and a
// static check pins the three `receive()`/close lines so the model stays tied to the real code.
describe('P0 server 7.6: helper decision tables and fetchRawResult', () => {
  let staged;
  before(async () => {
    staged = await stageServer();
  });
  after(() => staged?.cleanup());

  // Hourly EURUSD bars. New York is on EST (UTC-5) for every date here.
  const TF = '60';
  const SYM = 'EURUSD';
  const MAR4 = [Z('2024-03-04T10:00:00Z'), Z('2024-03-04T11:00:00Z'), Z('2024-03-04T12:00:00Z')];
  const FEB26 = [Z('2024-02-26T11:00:00Z'), Z('2024-02-26T12:00:00Z')]; // 4 missing trading days to Mar 4: suspect
  const JAN15 = [Z('2024-01-15T11:00:00Z'), Z('2024-01-15T12:00:00Z')]; // 34 missing trading days to Mar 4: hole
  const row = t => ({ time: t, open: 1.08, high: 1.081, low: 1.079, close: 1.0805, volume: 10 });
  const desc = times => [...times].sort((a, b) => b - a).map(row);
  const timesOf = rows => rows.map(r => r.time);

  test('fixture preconditions: Feb 26 → Mar 4 is suspect (4 days), Jan 15 → Mar 4 and Jan 15 → Feb 26 are holes', () => {
    // Hand count of the weekdays strictly between the New York trading days.
    assert.deepEqual(gap(FEB26[1], MAR4[0], TF, SYM), { units: 4, cls: 'suspect' }); // Feb 27, 28, 29, Mar 1
    assert.deepEqual(gap(JAN15[1], MAR4[0], TF, SYM), { units: 34, cls: 'hole' }); // Jan 16 .. Mar 1
    assert.deepEqual(gap(JAN15[1], FEB26[1], TF, SYM), { units: 29, cls: 'hole' }); // Jan 16 .. Feb 23
    assert.equal(classifyBarGap(MAR4[0], MAR4[1], TF, SYM), 'connected');
  });

  describe('connectedRunDesc', () => {
    const run = (rowsDesc, opts) => staged.candleDb.connectedRunDesc(rowsDesc, { tf: TF, symbol: SYM, ...opts });

    test('empty or missing rows give an empty run and no gap', () => {
      assert.deepEqual(run([], {}), { run: [], gap: null });
      assert.deepEqual(run(undefined, { to: MAR4[0] }), { run: [], gap: null });
    });

    test('connected rows: the whole input, ascending, no gap; the input is not mutated', () => {
      const rows = desc(MAR4);
      const copy = structuredClone(rows);
      const res = run(rows, {});
      assert.deepEqual(timesOf(res.run), MAR4);
      assert.equal(res.gap, null);
      assert.deepEqual(rows, copy);
    });

    test('internal suspect gap: breaks at cut suspect (the default), not at cut hole', () => {
      const rows = desc([...FEB26, ...MAR4]);
      for (const opts of [{}, { cut: 'suspect' }]) {
        const res = run(rows, opts);
        assert.deepEqual(timesOf(res.run), MAR4);
        assert.deepEqual(res.gap, { prevTime: FEB26[1], nextTime: MAR4[0], cls: 'suspect' });
      }
      const res = run(rows, { cut: 'hole' });
      assert.deepEqual(timesOf(res.run), [...FEB26, ...MAR4]);
      assert.equal(res.gap, null);
    });

    test('internal hole: breaks at both cut levels', () => {
      const rows = desc([...JAN15, ...MAR4]);
      for (const cut of ['suspect', 'hole']) {
        const res = run(rows, { cut });
        assert.deepEqual(timesOf(res.run), MAR4, cut);
        assert.deepEqual(res.gap, { prevTime: JAN15[1], nextTime: MAR4[0], cls: 'hole' }, cut);
      }
    });

    test('a closure verdict on a suspect gap continues the run to the next break', () => {
      // JAN15[0] sits past the break, so the walk must not reach the pair (JAN15[0], JAN15[1]).
      // The cursor connects to the newest row (to + 1 is the next hourly bar).
      const rows = desc([JAN15[0], JAN15[1], FEB26[1], ...MAR4]);
      const to = MAR4[2] + HOUR_MS - 1;
      const calls = [];
      const verdictOf = (a, b) => {
        calls.push([a, b]);
        return a === FEB26[1] && b === MAR4[0] ? 'closure' : null;
      };
      const res = run(rows, { to, verdictOf });
      assert.deepEqual(timesOf(res.run), [FEB26[1], ...MAR4]);
      assert.deepEqual(res.gap, { prevTime: JAN15[1], nextTime: FEB26[1], cls: 'hole' });
      // Design section 2: a seam verdict can break any pair whatever its class, so verdictOf is
      // asked for the cursor pair (rowsDesc[0].time, to + 1) first, then for every adjacent pair the
      // walk reaches, newest first, up to and including the break, and for no other pair.
      assert.deepEqual(
        calls,
        [[MAR4[2], to + 1], [MAR4[1], MAR4[2]], [MAR4[0], MAR4[1]], [FEB26[1], MAR4[0]], [JAN15[1], FEB26[1]]],
        'verdictOf is asked for the cursor pair and every walked pair, and only those',
      );
    });

    test('a seam verdict breaks a connected pair at both cut levels and is reported as cls seam', () => {
      const rows = desc(MAR4);
      const verdictOf = (a, b) => (a === MAR4[0] && b === MAR4[1] ? 'seam' : null);
      for (const cut of ['suspect', 'hole']) {
        const res = run(rows, { cut, verdictOf });
        assert.deepEqual(timesOf(res.run), [MAR4[1], MAR4[2]], cut);
        assert.deepEqual(res.gap, { prevTime: MAR4[0], nextTime: MAR4[1], cls: 'seam' }, cut);
      }
    });

    test('a seam verdict breaks a suspect gap that cut hole would join, reported as seam, not suspect', () => {
      const rows = desc([...FEB26, ...MAR4]);
      const verdictOf = (a, b) => (a === FEB26[1] && b === MAR4[0] ? 'seam' : null);
      const res = run(rows, { cut: 'hole', verdictOf });
      assert.deepEqual(timesOf(res.run), MAR4);
      assert.deepEqual(res.gap, { prevTime: FEB26[1], nextTime: MAR4[0], cls: 'seam' });
    });

    test('a seam at the cursor pair gives an empty run; the lookup uses the exact pair (rowsDesc[0].time, to + 1)', () => {
      const rows = desc(MAR4);
      const to = MAR4[2] + HOUR_MS - 1; // connected cursor
      const seamAt = (p, n) => (a, b) => (a === p && b === n ? 'seam' : null);
      assert.deepEqual(run(rows, { to, verdictOf: seamAt(MAR4[2], to + 1) }), { run: [], gap: { prevTime: MAR4[2], nextTime: to + 1, cls: 'seam' } });
      for (const cut of ['suspect', 'hole']) {
        assert.deepEqual(run(rows, { to, cut, verdictOf: seamAt(MAR4[2], to + 1) }).gap?.cls, 'seam', cut);
      }
      // A seam stored for a neighbouring cursor does not match.
      for (const next of [to, to + 2]) {
        const res = run(rows, { to, verdictOf: seamAt(MAR4[2], next) });
        assert.deepEqual(timesOf(res.run), MAR4, `seam at ${next - to - 1} ms off the cursor`);
        assert.equal(res.gap, null);
      }
    });

    test('a nodata verdict never continues the run', () => {
      const res = run(desc([...JAN15, ...MAR4]), { verdictOf: () => 'nodata' });
      assert.deepEqual(timesOf(res.run), MAR4);
      assert.equal(res.gap.cls, 'hole');
    });

    test('cursor break: the newest row must connect to to + 1', () => {
      // Suspect gap between the newest row (Feb 26 12:00) and the cursor (Mar 4 10:00).
      const sus = desc(FEB26);
      const to = MAR4[0] - 1;
      assert.deepEqual(run(sus, { to }), { run: [], gap: { prevTime: FEB26[1], nextTime: MAR4[0], cls: 'suspect' } });
      assert.deepEqual(timesOf(run(sus, { to, cut: 'hole' }).run), FEB26, 'cut hole ignores a suspect cursor gap');
      assert.deepEqual(timesOf(run(sus, { to, verdictOf: () => 'closure' }).run), FEB26, 'closure continues past the cursor gap');
      // Hole between the newest row (Jan 15 12:00) and the cursor.
      const old = desc(JAN15);
      for (const cut of ['suspect', 'hole']) {
        assert.deepEqual(run(old, { to, cut }), { run: [], gap: { prevTime: JAN15[1], nextTime: MAR4[0], cls: 'hole' } }, cut);
      }
      // A connected cursor, and to = 0 (live read), skip the break.
      assert.deepEqual(timesOf(run(old, { to: JAN15[1] + HOUR_MS - 1 }).run), JAN15);
      assert.deepEqual(timesOf(run(old, { to: 0 }).run), JAN15);
    });

    test('the cursor check runs before the internal walk', () => {
      // Cursor hole and an internal hole: the cursor gap is reported, not the internal one.
      const res = run(desc([...JAN15, ...MAR4]), { to: Z('2026-01-05T10:00:00Z') });
      assert.deepEqual(res.run, []);
      assert.equal(res.gap.prevTime, MAR4[2]);
      assert.equal(res.gap.cls, 'hole');
    });
  });

  describe('historicalServePlan', () => {
    const plan = p => staged.candleDb.historicalServePlan(p);
    const G = { prevTime: FEB26[1], nextTime: MAR4[0], cls: 'suspect' };
    // An open seam on a connected pair (design section 2: a seam breaks the run whatever its class).
    const S = { prevTime: MAR4[0], nextTime: MAR4[1], cls: 'seam' };
    const TO = MAR4[2] + 1;

    // [name, input, expected]; rows in table order (design section 2), first match wins.
    const TABLE = [
      // Open-seam rows come first, before db.
      ['open seam, ready, no fill yet', { runCount: 5, need: 300, gap: S, ready: true, fills: 0, to: TO }, { plan: 'fill', cursor: S.nextTime - 1 }],
      ['open seam, ready, one fill made', { runCount: 5, need: 300, gap: S, ready: true, fills: 1, to: TO }, { plan: 'fill', cursor: S.nextTime - 1 }],
      ['open seam wins over db (run reaches need)', { runCount: 300, need: 300, gap: S, ready: true, fills: 0, to: TO }, { plan: 'fill', cursor: S.nextTime - 1 }],
      ['open seam after two fills', { runCount: 5, need: 300, gap: S, ready: true, fills: 2, to: TO }, { plan: 'answer', pending: true }],
      ['open seam after two fills wins over db', { runCount: 300, need: 300, gap: S, ready: true, fills: 2, to: TO }, { plan: 'answer', pending: true }],
      ['open seam, not ready', { runCount: 5, need: 300, gap: S, ready: false, fills: 0, to: TO }, { plan: 'answer', pending: true }],
      ['open seam, not ready, run reaches need', { runCount: 300, need: 300, gap: S, ready: false, to: TO }, { plan: 'answer', pending: true }],
      ['run reaches need (need < 250)', { runCount: 120, need: 120, gap: G, ready: true, to: TO }, { plan: 'db' }],
      ['run reaches the 250 cap (need 600)', { runCount: 250, need: 600, gap: G, ready: true, to: TO }, { plan: 'db' }],
      ['db wins over a nodata verdict', { runCount: 300, need: 300, gap: G, verdict: 'nodata', ready: false, fills: 2, to: TO }, { plan: 'db' }],
      ['249 of 250 is short', { runCount: 249, need: 600, gap: G, ready: true, to: TO }, { plan: 'fill', cursor: G.nextTime - 1 }],
      ['gap with a nodata verdict', { runCount: 5, need: 300, gap: G, verdict: 'nodata', ready: true, to: TO }, { plan: 'answer', noData: true }],
      ['nodata wins over not ready', { runCount: 5, need: 300, gap: G, verdict: 'nodata', ready: false, to: TO }, { plan: 'answer', noData: true }],
      ['nodata verdict without a gap is ignored', { runCount: 5, need: 300, gap: null, verdict: 'nodata', ready: true, to: TO }, { plan: 'fill', cursor: TO }],
      ['not ready with a gap', { runCount: 5, need: 300, gap: G, ready: false, to: TO }, { plan: 'answer', pending: true }],
      ['not ready without a gap', { runCount: 5, need: 300, gap: null, ready: false, to: TO }, { plan: 'answer', pending: false }],
      ['two fills made, gap left', { runCount: 5, need: 300, gap: G, ready: true, fills: 2, to: TO }, { plan: 'answer', pending: true }],
      ['two fills made, no gap', { runCount: 5, need: 300, gap: null, ready: true, fills: 2, to: TO }, { plan: 'answer', pending: false }],
      ['fill at the gap cursor', { runCount: 5, need: 300, gap: G, ready: true, fills: 0, to: TO }, { plan: 'fill', cursor: G.nextTime - 1 }],
      ['second fill allowed', { runCount: 5, need: 300, gap: G, ready: true, fills: 1, to: TO }, { plan: 'fill', cursor: G.nextTime - 1 }],
      ['a closure verdict does not answer', { runCount: 5, need: 300, gap: G, verdict: 'closure', ready: true, to: TO }, { plan: 'fill', cursor: G.nextTime - 1 }],
      ['fill at the request cursor without a gap', { runCount: 0, need: 300, gap: null, ready: true, to: TO }, { plan: 'fill', cursor: TO }],
    ];
    for (const [name, input, expected] of TABLE) {
      test(name, () => assert.deepEqual(plan(input), expected));
    }
  });

  describe('createGapVerdicts', () => {
    const SIX_H = 6 * HOUR_MS;
    const clock = (t = Z('2026-01-13T00:00:00Z')) => {
      const c = { t, now: () => c.t };
      return c;
    };

    test('set and get by symbol, timeframe and range; unknown ranges give null', () => {
      const v = staged.candleDb.createGapVerdicts({ now: clock().now });
      assert.equal(v.set('XAUUSD', '15', 1000, 2000, 'closure'), true);
      assert.equal(v.set('XAUUSD', '15', 3000, 9000, 'nodata'), true);
      assert.equal(v.get('XAUUSD', '15', 1000, 2000), 'closure');
      assert.equal(v.get('XAUUSD', '15', 3000, 9000), 'nodata');
      assert.equal(v.get('XAUUSD', '60', 1000, 2000), null);
      assert.equal(v.get('USOIL', '15', 1000, 2000), null);
      assert.equal(v.get('XAUUSD', '15', 1000, 2001), null);
      assert.equal(v.size, 2);
      v.clear();
      assert.equal(v.size, 0);
      assert.equal(v.get('XAUUSD', '15', 1000, 2000), null);
    });

    test('only closure and nodata are stored', () => {
      const v = staged.candleDb.createGapVerdicts({ now: clock().now });
      for (const bad of ['CLOSURE', 'hole', 'suspect', '', null, undefined, true, 1]) {
        assert.equal(v.set('XAUUSD', '15', 1000, 2000, bad), false, String(bad));
      }
      assert.equal(v.size, 0);
      assert.equal(v.get('XAUUSD', '15', 1000, 2000), null);
      // A rejected value does not overwrite a stored verdict.
      v.set('XAUUSD', '15', 1000, 2000, 'closure');
      v.set('XAUUSD', '15', 1000, 2000, 'bogus');
      assert.equal(v.get('XAUUSD', '15', 1000, 2000), 'closure');
    });

    test('default TTL is 6 hours from the last set', () => {
      const c = clock();
      const v = staged.candleDb.createGapVerdicts({ now: c.now });
      v.set('XAUUSD', '15', 1000, 2000, 'nodata');
      c.t += SIX_H - 1;
      assert.equal(v.get('XAUUSD', '15', 1000, 2000), 'nodata', 'alive 1 ms before 6 h');
      // A get does not extend the TTL; a new set does.
      c.t += 1;
      assert.equal(v.get('XAUUSD', '15', 1000, 2000), null, 'expired at 6 h');
      assert.equal(v.size, 0, 'expired entry removed');
      v.set('XAUUSD', '15', 1000, 2000, 'closure');
      c.t += SIX_H - 1;
      v.set('XAUUSD', '15', 1000, 2000, 'closure');
      c.t += SIX_H - 1;
      assert.equal(v.get('XAUUSD', '15', 1000, 2000), 'closure', 're-set restarts the TTL');
    });

    test('default size limit is 2048 with least-recently-used eviction', () => {
      const v = staged.candleDb.createGapVerdicts({ now: clock().now });
      for (let i = 0; i < 2048; i++) v.set('XAUUSD', '15', i, i + 1, 'closure');
      assert.equal(v.size, 2048);
      // Touch range 0 so range 1 becomes the oldest.
      assert.equal(v.get('XAUUSD', '15', 0, 1), 'closure');
      v.set('XAUUSD', '15', 5000, 5001, 'nodata');
      assert.equal(v.size, 2048);
      assert.equal(v.get('XAUUSD', '15', 1, 2), null, 'least recently used entry evicted');
      assert.equal(v.get('XAUUSD', '15', 0, 1), 'closure', 'recently read entry kept');
      assert.equal(v.get('XAUUSD', '15', 5000, 5001), 'nodata');
      // Re-setting an existing key moves it to the newest position without growing the map.
      v.set('XAUUSD', '15', 2, 3, 'closure');
      v.set('XAUUSD', '15', 6000, 6001, 'closure');
      assert.equal(v.size, 2048);
      assert.equal(v.get('XAUUSD', '15', 3, 4), null, 'next oldest evicted');
      assert.equal(v.get('XAUUSD', '15', 2, 3), 'closure');
    });

    test('seam is stored with the same key format; a later set on a pair replaces its verdict', () => {
      const v = staged.candleDb.createGapVerdicts({ now: clock().now });
      assert.equal(v.set('XAUUSD', '15', 1000, 2000, 'seam'), true);
      assert.equal(v.get('XAUUSD', '15', 1000, 2000), 'seam');
      assert.equal(v.get('XAUUSD', '15', 1000, 2001), null);
      for (const next of ['closure', 'nodata', 'seam']) {
        v.set('XAUUSD', '15', 1000, 2000, next);
        assert.equal(v.get('XAUUSD', '15', 1000, 2000), next);
        assert.equal(v.size, 1, 'one verdict per pair');
      }
    });

    test('seam entries count toward the 2048 limit together with closure and nodata', () => {
      const v = staged.candleDb.createGapVerdicts({ now: clock().now });
      for (let i = 0; i < 2048; i++) v.set('XAUUSD', '15', i, i + 1, i % 2 ? 'seam' : 'closure');
      assert.equal(v.size, 2048);
      // A new seam evicts the least recently used entry (range 0, a closure) ...
      v.set('XAUUSD', '15', 9000, 9001, 'seam');
      assert.equal(v.size, 2048);
      assert.equal(v.get('XAUUSD', '15', 0, 1), null);
      // ... and a new nodata evicts the next one (range 1, a seam).
      v.set('XAUUSD', '15', 9002, 9003, 'nodata');
      assert.equal(v.size, 2048);
      assert.equal(v.get('XAUUSD', '15', 1, 2), null, 'a seam is evicted like any other verdict');
      assert.equal(v.get('XAUUSD', '15', 9000, 9001), 'seam');
      assert.equal(v.get('XAUUSD', '15', 3, 4), 'seam');
    });

    test('seam entries expire 6 hours after they were set', () => {
      const c = clock();
      const v = staged.candleDb.createGapVerdicts({ now: c.now });
      v.set('XAUUSD', '15', 1000, 2000, 'seam');
      c.t += SIX_H - 1;
      assert.equal(v.get('XAUUSD', '15', 1000, 2000), 'seam', 'alive 1 ms before 6 h');
      c.t += 1;
      assert.equal(v.get('XAUUSD', '15', 1000, 2000), null, 'expired at 6 h');
      assert.equal(v.size, 0);
    });

    test('delete removes only the exact symbol, timeframe and range', () => {
      const v = staged.candleDb.createGapVerdicts({ now: clock().now });
      const keys = [
        ['XAUUSD', '15', 1000, 2000],
        ['USOIL', '15', 1000, 2000],
        ['XAUUSD', '60', 1000, 2000],
        ['XAUUSD', '15', 999, 2000],
        ['XAUUSD', '15', 1000, 2001],
      ];
      for (const k of keys) v.set(...k, 'seam');
      v.set('XAUUSD', '15', 3000, 4000, 'closure');
      v.delete('XAUUSD', '15', 1000, 2000);
      assert.equal(v.get('XAUUSD', '15', 1000, 2000), null);
      for (const k of keys.slice(1)) assert.equal(v.get(...k), 'seam', k.join('|'));
      assert.equal(v.get('XAUUSD', '15', 3000, 4000), 'closure');
      assert.equal(v.size, 5);
      // Deleting a key that is not stored changes nothing.
      v.delete('XAUUSD', '15', 1000, 2000);
      v.delete('EURUSD', '15', 3000, 4000);
      assert.equal(v.size, 5);
    });
  });

  // Open-seam rule of serveHistorical (design section 3), on the staged store with a fake
  // fetchRawResult that answers from a fixed FXCM series: the newest `maxBars` bars at or before
  // the cursor (fxcm_ingestor.cpp createRequest), complete unless the case says otherwise.
  // XAUUSD 15m on the fixture grid (92 bars per full trading day). Indexes into F name the bars;
  // H0 is the first bar after the older stored era. Gap classes come from the fixture oracle.
  describe('serveHistorical open seams', () => {
    const SYMX = 'XAUUSD';
    const TFX = '15';
    const F = makeBars({ symbol: SYMX, tf: TFX, from: '2024-03-04', to: '2024-08-30', seed: 76 });
    const T = F.map(b => b.time);
    const H0 = 2000;
    const copy = b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
    const oracle = (a, b) => expectedGapClass(TFX, refMissingUnits(a, b, TFX, SYMX));
    const span = (a, b) => T.slice(a, b);

    function setup({ stored, fx = F, outcome = 'ok', preset = [] }) {
      const db = staged.openDb();
      db.putBars(SYMX, TFX, stored.map(copy), { touchMeta: false });
      const verdicts = staged.candleDb.createGapVerdicts({ now: () => FIXTURE_NOW });
      for (const [a, b, v] of preset) verdicts.set(SYMX, TFX, a, b, v);
      const calls = [];
      const fetchRawResult = async (s, t, cursor, maxBars) => {
        calls.push({ s, t, cursor, maxBars });
        if (outcome === 'incomplete') return { rows: [], complete: false };
        return { rows: fx.filter(b => b.time <= cursor).slice(-maxBars).map(copy), complete: true };
      };
      const serve = (to, need) => staged.candleDb.serveHistorical({ db, verdicts, fetchRawResult, ready: true }, { symbol: SYMX, tf: TFX, to, need });
      const storedTimes = () => db.getBars(SYMX, TFX, T.at(-1), 5000).map(b => b.time);
      const seam = (a, b) => verdicts.get(SYMX, TFX, a, b);
      return { db, verdicts, calls, serve, storedTimes, seam };
    }
    const call = (cursor, maxBars) => ({ s: SYMX, t: TFX, cursor, maxBars });

    test('fixture preconditions', () => {
      assert.ok(F.length > H0 + 3010, `${F.length} bars`);
      for (let i = 1; i < F.length; i++) assert.equal(oracle(T[i - 1], T[i]), 'connected', `F is one connected era at ${iso(T[i])}`);
      // Holes after H0 of 1,380, 2,000 and 3,000 missing bars, and the remainders used below.
      assert.equal(oracle(T[H0 - 1], T[H0 + 1380]), 'hole');
      assert.equal(oracle(T[H0 - 1], T[H0 + 1380 - 300]), 'hole');
      assert.equal(oracle(T[H0 - 1], T[H0 + 2000 - 400]), 'hole');
      assert.equal(oracle(T[H0 - 1], T[H0 + 3000]), 'hole');
      // The seam left after two 1,200-bar fills spans 6 missing days: suspect, still a break as a seam.
      assert.equal(oracle(T[H0 - 1], T[H0 + 3000 - 2400]), 'suspect');
      // 50 missing bars (half a trading day): connected.
      assert.equal(oracle(T[H0 - 1], T[H0 + 50]), 'connected');
    });

    test('a completed full-page fill that stops above the older stored row records a seam, no closure or nodata', async () => {
      const h1 = H0 + 1380;
      const c = setup({ stored: [...F.slice(H0 - 20, H0), ...F.slice(h1, h1 + 5)] });
      const { bars, meta } = await c.serve(T[h1 + 4], 300);
      // Run of 5 rows below a hole: one fill at the gap cursor for max(300, 300 - 5) = 300 bars.
      assert.deepEqual(c.calls, [call(T[h1] - 1, 300)]);
      // The 300 filled rows connect to the newer era; the 300-row window is then full, so db.
      assert.deepEqual(bars.map(b => b.time), span(h1 + 5 - 300, h1 + 5));
      assert.deepEqual(meta, {});
      // FXCM may hold more bars below the oldest filled row: seam (older era's newest, oldest filled).
      assert.equal(c.seam(T[H0 - 1], T[h1 - 300]), 'seam');
      assert.equal(c.seam(T[H0 - 1], T[h1]), null, 'no verdict for the original hole pair');
      assert.equal(c.verdicts.size, 1);
      assert.deepEqual(c.storedTimes(), [...span(H0 - 20, H0), ...span(h1 - 300, h1 + 5)]);
    });

    test('a seam still open after 2 fills: the run up to the seam with pending and no gap fields', async () => {
      const h1 = H0 + 3000;
      const c = setup({ stored: [...F.slice(H0 - 20, H0), ...F.slice(h1, h1 + 5)] });
      const { bars, meta } = await c.serve(T[h1 + 4], 5000);
      // Fill size min(1200, max(300, need - run)) = 1200 both times; the second fill starts at the
      // open seam left by the first (oldest filled row - 1).
      assert.deepEqual(c.calls, [call(T[h1] - 1, 1200), call(T[h1 - 1200] - 1, 1200)]);
      assert.deepEqual(bars.map(b => b.time), span(h1 - 2400, h1 + 5));
      assert.deepEqual(meta, { pending: true });
      // The second fill consumed the first seam and opened a new one below its own rows.
      assert.equal(c.seam(T[H0 - 1], T[h1 - 1200]), null);
      assert.equal(c.seam(T[H0 - 1], T[h1 - 2400]), 'seam');
      assert.equal(c.verdicts.size, 1);
    });

    test('a seam at the cursor pair is filled at once; a short fill closes it and the hole left below gets nodata', async () => {
      const h1 = H0 + 2000;
      // FXCM holds only the newest 400 bars of the hole; an earlier full fill left the seam.
      const c = setup({
        stored: [...F.slice(H0 - 20, H0), ...F.slice(h1 - 300, h1 + 5)],
        fx: F.slice(h1 - 400),
        preset: [[T[H0 - 1], T[h1 - 300], 'seam']],
      });
      // Paging from the seam: to + 1 is the seam's nextTime, so the cursor check breaks.
      const { bars, meta } = await c.serve(T[h1 - 300] - 1, 300);
      assert.deepEqual(c.calls, [call(T[h1 - 300] - 1, 300)]);
      assert.deepEqual(bars.map(b => b.time), span(h1 - 400, h1 - 300));
      assert.deepEqual(meta, { noData: false, gapBefore: T[h1 - 400], gapFrom: T[H0 - 1] });
      assert.equal(c.seam(T[H0 - 1], T[h1 - 300]), null, 'the short fill closed the seam');
      assert.equal(c.seam(T[H0 - 1], T[h1 - 400]), 'nodata');
      assert.equal(c.verdicts.size, 1);
    });

    test('a fill that reaches the older stored row closes the seam and records nothing', async () => {
      const h1 = H0 + 1380;
      // 200 older stored rows, so a stored row exists below the oldest filled row.
      const c = setup({
        stored: [...F.slice(H0 - 200, H0), ...F.slice(h1 - 300, h1 + 5)],
        preset: [[T[H0 - 1], T[h1 - 300], 'seam']],
      });
      const { bars, meta } = await c.serve(T[h1 - 300] - 1, 1200);
      // 1,200 bars from the seam cursor cover the 1,080 missing bars and 120 stored rows.
      assert.deepEqual(c.calls, [call(T[h1 - 300] - 1, 1200)]);
      assert.deepEqual(bars.map(b => b.time), span(h1 - 1500, h1 - 300));
      assert.deepEqual(meta, {});
      assert.equal(c.verdicts.size, 0, 'seam deleted, no new seam, closure or nodata');
      assert.deepEqual(c.storedTimes(), span(H0 - 200, h1 + 5), 'the store is one connected era');
    });

    test('an incomplete fill keeps the seam, records nothing and answers pending', async () => {
      const h1 = H0 + 1380;
      const stored = [...F.slice(H0 - 20, H0), ...F.slice(h1 - 300, h1 + 5)];
      const c = setup({ stored, outcome: 'incomplete', preset: [[T[H0 - 1], T[h1 - 300], 'seam']] });
      const { bars, meta } = await c.serve(T[h1 - 300] - 1, 300);
      assert.deepEqual(c.calls, [call(T[h1 - 300] - 1, 300)]);
      assert.deepEqual(bars, []);
      assert.deepEqual(meta, { pending: true });
      assert.equal(c.seam(T[H0 - 1], T[h1 - 300]), 'seam');
      assert.equal(c.verdicts.size, 1);
      assert.deepEqual(c.storedTimes(), stored.map(b => b.time));
    });

    test('a seam on a connected pair breaks the run and is filled; the filled store is joined', async () => {
      // 50 missing bars: connected by class, so without the seam the run would join both sides.
      const c = setup({
        stored: [...F.slice(H0 - 20, H0), ...F.slice(H0 + 50, H0 + 60)],
        preset: [[T[H0 - 1], T[H0 + 50], 'seam']],
      });
      const { bars, meta } = await c.serve(T[H0 + 59], 300);
      // Run of 10 rows up to the seam; fill at the seam cursor for max(300, 290) = 300 bars.
      assert.deepEqual(c.calls, [call(T[H0 + 50] - 1, 300)]);
      assert.deepEqual(bars.map(b => b.time), span(H0 - 240, H0 + 60));
      assert.deepEqual(meta, {});
      assert.equal(c.verdicts.size, 0, 'the fill reached the older stored row and closed the seam');
    });
  });

  describe('fetchRawResult (nc:raw-queue block in vm)', () => {
    const SERVER_SRC = readFileSync(new URL('../../azure-fxcm/server.mjs', import.meta.url), 'utf8');
    const START = '// nc:raw-queue:start';
    const END = '// nc:raw-queue:end';
    const count = (s, sub) => s.split(sub).length - 1;
    const BLOCK = SERVER_SRC.slice(SERVER_SRC.indexOf(START), SERVER_SRC.indexOf(END));
    const TO = Z('2026-01-13T12:00:00Z');
    const M15 = 15 * MINUTE_MS;
    // Values created in the vm realm have that realm's prototypes; compare them as plain JSON.
    const plain = x => JSON.parse(JSON.stringify(x));

    // A vm context with fakes for every free name of the block, and manual timers.
    function loadQueue({ phase = 'ready', withChild = true, writeThrows = false } = {}) {
      const timers = new Map();
      let timerSeq = 0;
      const writes = [];
      const puts = [];
      const canon = [];
      const ctx = {
        requests: new Map(),
        pendingQueue: [],
        inflightRemote: new Map(),
        child: withChild
          ? {
              stdin: {
                write(line) {
                  if (writeThrows) throw new Error('EPIPE');
                  writes.push(line);
                  return true;
                },
              },
            }
          : null,
        phase,
        symbols: new Map([
          ['XAUUSD', { ticker: 'XAUUSD', name: 'XAU/USD', digits: 2 }],
          ['USOIL', { ticker: 'USOIL', name: 'USOil', digits: 2 }],
        ]),
        quotes: new Map([['XAUUSD', { bid: 4100.5 }]]),
        db: { putBars: (...args) => puts.push(plain(args)) },
        canonicalizeBars: (raw, tf, ticker, opts) => {
          canon.push(plain({ raw, tf, ticker, opts }));
          return raw.map(b => ({ ...b }));
        },
        reqSeq: 0,
        setTimeout: (fn, ms) => {
          const id = ++timerSeq;
          timers.set(id, { fn, ms });
          return id;
        },
        clearTimeout: id => timers.delete(id),
      };
      vm.createContext(ctx);
      vm.runInContext(BLOCK, ctx, { filename: 'azure-fxcm/server.mjs#nc:raw-queue' });
      const q = {
        ctx,
        writes,
        puts,
        canon,
        timers,
        // What receive() does for `bar <id> time open high low close volume` (server.mjs, outside the block).
        ingestBar: (id, b) => ctx.requests.get(id).rows.set(b.time, { ...b }),
        // What receive() does for `end <id>`.
        ingestEnd: id => ctx.finishReq(id, true),
        fire: ms => {
          for (const [id, t] of [...timers]) {
            if (t.ms === ms) {
              timers.delete(id);
              t.fn();
            }
          }
        },
      };
      return q;
    }
    const bar15 = (i, base = TO) => ({ time: base - i * M15, open: 4100, high: 4101, low: 4099, close: 4100.5, volume: 7 });
    const isSettled = async p => {
      const mark = Symbol('pending');
      return (await Promise.race([p, new Promise(r => setImmediate(() => r(mark)))])) !== mark;
    };

    test('the block markers exist exactly once each, in order', () => {
      assert.equal(count(SERVER_SRC, START), 1);
      assert.equal(count(SERVER_SRC, END), 1);
      assert.ok(SERVER_SRC.indexOf(START) < SERVER_SRC.indexOf(END));
      for (const fn of ['finishReq', 'drainQueue', 'fetchRawResult', 'fetchRaw']) {
        assert.match(BLOCK, new RegExp(`function ${fn}\\(`), fn);
      }
    });

    test('reply delivery outside the block matches the model used here', () => {
      const outside = SERVER_SRC.slice(0, SERVER_SRC.indexOf(START)) + SERVER_SRC.slice(SERVER_SRC.indexOf(END));
      assert.match(outside, /if \(type === 'bar' && requests\.has\(s\)\)/);
      assert.match(outside, /requests\.get\(s\)\.rows\.set\(time, \{ time, open, high: hi, low: lo, close, volume: /);
      assert.match(outside, /if \(type === 'end'\) finishReq\(s, true\);/);
      assert.match(outside, /for \(const id of \[\.\.\.requests\.keys\(\)\]\) finishReq\(id, false\);/);
    });

    test('complete: true on end; rows at or before the cursor, ascending, stored without touching meta', async () => {
      const q = loadQueue();
      const p = q.ctx.fetchRawResult('XAUUSD', '15', TO, 300);
      assert.deepEqual(q.writes, [`bars XAU/USD 15 ${TO} 300 1\n`]);
      assert.equal(q.ctx.requests.size, 1);
      assert.deepEqual([...q.timers.values()].map(t => t.ms), [18_000]);
      q.ingestBar('1', bar15(0));
      q.ingestBar('1', bar15(-1)); // after the cursor: dropped
      q.ingestBar('1', bar15(2));
      q.ingestBar('1', bar15(1));
      q.ingestEnd('1');
      const res = plain(await p);
      assert.equal(res.complete, true);
      assert.deepEqual(timesOf(res.rows), [bar15(2).time, bar15(1).time, bar15(0).time]);
      assert.equal(q.puts.length, 1);
      assert.equal(q.puts[0][0], 'XAUUSD');
      assert.equal(q.puts[0][1], '15');
      assert.equal(q.puts[0][3].touchMeta, false, 'historical fills never touch meta');
      assert.equal(q.puts[0][3].refPrice, 4100.5);
      assert.equal(q.canon[0].opts.stripStaleFlatTail, false);
      assert.equal(q.timers.size, 0, 'timeout cleared');
      assert.equal(q.ctx.requests.size, 0);
      assert.equal(q.ctx.inflightRemote.size, 0);
    });

    test('complete: true with no rows when FXCM ends the request empty', async () => {
      const q = loadQueue();
      const p = q.ctx.fetchRawResult('XAUUSD', '15', TO, 300);
      q.ingestEnd('1');
      const res = plain(await p);
      assert.deepEqual(res, { rows: [], complete: true });
      assert.equal(q.puts.length, 0);
    });

    test('complete: false on the 18 s timeout; partial rows are discarded and a late end is ignored', async () => {
      const q = loadQueue();
      const p = q.ctx.fetchRawResult('XAUUSD', '15', TO, 300);
      q.ingestBar('1', bar15(0));
      q.fire(17_999);
      assert.equal(await isSettled(p), false, 'nothing fires before 18 s');
      q.fire(18_000);
      const res = plain(await p);
      assert.deepEqual(res, { rows: [], complete: false });
      assert.equal(q.puts.length, 0);
      assert.equal(q.ctx.requests.size, 0);
      q.ingestEnd('1'); // finishReq on an unknown id is a no-op
      assert.equal(q.puts.length, 0);
    });

    test('complete: false on a full queue (64 waiting), without writing to the ingestor', async () => {
      const q = loadQueue();
      const first = q.ctx.fetchRawResult('XAUUSD', '15', TO, 300);
      const queued = [];
      for (let i = 1; i <= 64; i++) queued.push(q.ctx.fetchRawResult('XAUUSD', '15', TO - i * M15, 300));
      assert.equal(q.ctx.pendingQueue.length, 64);
      assert.equal(q.writes.length, 1, 'strictly one request in flight');
      const overflow = q.ctx.fetchRawResult('XAUUSD', '15', TO - 65 * M15, 300);
      assert.deepEqual(plain(await overflow), { rows: [], complete: false });
      assert.equal(q.ctx.pendingQueue.length, 64);
      assert.equal(q.writes.length, 1);
      // Finishing the head drains the next queued request.
      q.ingestEnd('1');
      assert.equal((await first).complete, true);
      assert.equal(q.writes.length, 2);
      assert.equal(q.writes[1], `bars XAU/USD 15 ${TO - M15} 300 2\n`);
      assert.equal(q.ctx.pendingQueue.length, 63);
      q.ingestEnd('2');
      assert.equal((await queued[0]).complete, true);
    });

    test('complete: false when the ingestor is not ready, absent or the symbol is unknown', async () => {
      for (const ph of ['connecting', 'loading', 'disconnected', 'session-failed']) {
        const q = loadQueue({ phase: ph });
        assert.deepEqual(plain(await q.ctx.fetchRawResult('XAUUSD', '15', TO, 300)), { rows: [], complete: false }, ph);
        assert.equal(q.writes.length, 0, ph);
        assert.equal(q.ctx.requests.size, 0, ph);
        assert.equal(q.ctx.inflightRemote.size, 0, ph);
      }
      const noChild = loadQueue({ withChild: false });
      assert.deepEqual(plain(await noChild.ctx.fetchRawResult('XAUUSD', '15', TO, 300)), { rows: [], complete: false });
      const unknown = loadQueue();
      assert.deepEqual(plain(await unknown.ctx.fetchRawResult('NOPE', '15', TO, 300)), { rows: [], complete: false });
      assert.equal(unknown.writes.length, 0);
    });

    test('complete: false when the write to the ingestor fails', async () => {
      const q = loadQueue({ writeThrows: true });
      assert.deepEqual(plain(await q.ctx.fetchRawResult('XAUUSD', '15', TO, 300)), { rows: [], complete: false });
      assert.equal(q.ctx.requests.size, 0);
      assert.equal(q.timers.size, 0);
    });

    test('identical in-flight requests share one ingestor call; maxBars is clamped to 1..1200', async () => {
      const q = loadQueue();
      const a = q.ctx.fetchRawResult('XAUUSD', '15', TO, 5000);
      const b = q.ctx.fetchRawResult('XAUUSD', '15', TO, 5000);
      assert.equal(a, b);
      assert.deepEqual(q.writes, [`bars XAU/USD 15 ${TO} 1200 1\n`]);
      q.ingestEnd('1');
      await a;
      q.ctx.fetchRawResult('XAUUSD', '15', TO, 0);
      assert.equal(q.writes[1], `bars XAU/USD 15 ${TO} 1 2\n`);
    });

    test('fetchRaw resolves the rows only', async () => {
      const q = loadQueue();
      const p = q.ctx.fetchRaw('XAUUSD', '15', TO, 300);
      q.ingestBar('1', bar15(0));
      q.ingestEnd('1');
      const rows = plain(await p);
      assert.ok(Array.isArray(rows));
      assert.deepEqual(timesOf(rows), [TO]);
      const off = loadQueue({ phase: 'loading' });
      assert.deepEqual(plain(await off.ctx.fetchRaw('XAUUSD', '15', TO, 300)), []);
    });
  });
});

// --- Property 3 (task 9.6): the Mac engine cuts every page and snapshot it merges or stores ---
//
// Design Property 3 clauses, numbered as in the assertion comments below:
//   P3.1 connectedSuffix(rows, {end}) returns a suffix of the input with no internal hole that
//        either connects to end + 1 or reports `end` lowered to its last bar.
//   P3.2 connectedPrefix(rows, {from}) returns a prefix that starts at the first bar at or after
//        `from`, connects to `from` and stops before the first hole.
//   P3.3 after any sequence of ranges.put calls, every ranges.read and ranges.readForward result is
//        connected and made only of stored rows.
//   P3.4 history-store.read returns a connected suffix of the file's rows.
//   P3.5 history-reader.page answers a cursor in (gapFrom, gapBefore) with noData and no remote call
//        while the marker lives, and still serves the older era for a cursor at or before gapFrom.
//   P3.6 loadHistory results are connected.
//   P3.7 loadForwardHistory (loadHistory with anchor 'from') returns phase 'ready' with the
//        connected prefix and gapAfter instead of 'timeout' when the pages after `from` hold a hole.
// The composed test drives loadHistory through historyReader with a temp-dir historyStore, as
// recentCharts does in production, and then checks what reached ranges (through readForward) and
// the snapshot files (every save, and historyStore.read of every slot).
//
// "Connected" uses the independent oracle (expectedGapClass of refMissingUnits): the Mac cuts only
// at `hole`, so suspect gaps and closures stay joined. Series come from arbGappedSeries (at most
// one hole, one suspect gap and one closure per series). Two mocked VPS behaviors:
//   unfixed  today's server: the newest rows at or before the cursor, no gap fields;
//   fixed    the connected run back from the cursor (cut at the newest hole) with gapBefore and
//            gapFrom, or noData with gapBefore = to + 1 when the cursor itself sits in a hole.
// Both cap to-anchored pages at a generated size so loadHistory pages several times. Forward
// probes get full pages: loadForwardHistory bounds its probes (10 attempts), which is a deadline
// rule, not a hole rule, and the series here are at most 1,440 bars.
describe('P0 engine Property 3: Mac engine cuts every page and snapshot it merges or stores', () => {
  let root;
  let dirSeq = 0;
  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'nc-p0-p3-'));
  });
  after(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });
  const freshDir = async () => {
    const d = path.join(root, `c${dirSeq++}`);
    await mkdir(d);
    return d;
  };

  // history-store.save writes on setImmediate (tmp file, then rename). Wait until no tmp file is
  // left and at least `files` snapshot files exist (bounded at about 1 s).
  async function settleWrites(dir, files) {
    for (let i = 0; i < 400; i++) {
      const names = await readdir(dir);
      if (!names.some(n => n.endsWith('.tmp')) && names.filter(n => n.endsWith('.json')).length >= files) return;
      await new Promise(resolve => setTimeout(resolve, 2));
    }
  }

  // Memoized oracle per series.
  function oracleFor(tf, symbol) {
    const memo = new Map();
    const cls = (a, b) => {
      const k = `${a}:${b}`;
      let c = memo.get(k);
      if (c === undefined) {
        c = expectedGapClass(tf, refMissingUnits(a, b, tf, symbol));
        memo.set(k, c);
      }
      return c;
    };
    const isHole = (a, b) => cls(a, b) === 'hole';
    const firstHole = rows => {
      for (let i = 1; i < rows.length; i++) if (isHole(rows[i - 1].time, rows[i].time)) return i;
      return -1;
    };
    // Oracle of connectedPrefix (P3.2): rows at or after `from` up to the first hole.
    const prefix = (rows, from) => {
      const i = rows.findIndex(b => b.time >= from);
      if (i < 0) return { rows: [], gapAfter: null };
      if (isHole(from - 1, rows[i].time)) return { rows: [], gapAfter: rows[i].time };
      let j = i + 1;
      while (j < rows.length && !isHole(rows[j - 1].time, rows[j].time)) j++;
      return { rows: rows.slice(i, j), gapAfter: j < rows.length ? rows[j].time : null };
    };
    return { cls, isHole, firstHole, prefix };
  }

  const times = rows => (rows ?? []).map(b => b.time);
  const OHLCV_KEYS = ['open', 'high', 'low', 'close', 'volume'];

  // Faults of a row list the engine stores or returns: strictly increasing, every row a series row
  // with the same OHLCV ("made only of stored rows"), and no internal hole ("connected").
  function rowFaults(label, rows, byTime, O) {
    const out = [];
    if (!Array.isArray(rows)) return [`${label}: rows is not an array`];
    for (let i = 0; i < rows.length; i++) {
      const b = rows[i];
      if (i && !(b.time > rows[i - 1].time)) out.push(`${label}: row ${i} at ${iso(b.time)} is not after ${iso(rows[i - 1].time)}`);
      const s = byTime.get(b.time);
      if (!s) out.push(`${label}: row ${i} at ${iso(b.time)} is not a stored row`);
      else if (OHLCV_KEYS.some(k => s[k] !== b[k])) out.push(`${label}: row ${i} at ${iso(b.time)} differs from the stored row`);
    }
    const h = O.firstHole(rows);
    if (h > 0) out.push(`${label}: hole inside ${rows.length} rows between ${iso(rows[h - 1].time)} and ${iso(rows[h].time)}`);
    return out;
  }
  const span = rows => (rows?.length ? `${rows.length} rows ${iso(rows[0].time)}..${iso(rows.at(-1).time)}` : '0 rows');

  // Small series (2–40 bars per era) for paging and markers; large ones (120–360 bars per era) so
  // that |back snapshots (300 rows or more) and live snapshots (99 or more) are written. Series
  // end before today minus 60 days: loadHistory retries an empty to-anchored answer after a real
  // 200 ms sleep when the cursor is within 30 days of Date.now() (or in the future), which would
  // only slow the run.
  const notFuture = s => s.bars.at(-1).time < Date.now() - 60 * DAY_MS;
  const arbSeries = () =>
    fc.oneof(
      { arbitrary: arbGappedSeries({ maxEraBars: 40 }).filter(notFuture), weight: 3 },
      { arbitrary: arbGappedSeries({ minEraBars: 120, maxEraBars: 360 }).filter(notFuture), weight: 1 },
    );
  const arbFrac = () => fc.integer({ min: 0, max: 1000 });
  const pick = (n, f) => Math.min(n - 1, Math.floor((f / 1001) * n));
  // A time strictly inside a generated gap, else just before a bar.
  const inGap = (s, at, within) => {
    if (!s.gaps.length) return s.bars[pick(s.bars.length, at)].time - 1;
    const g = s.gaps[pick(s.gaps.length, at)];
    return g.prevTime + 1 + Math.floor((within / 1000) * Math.max(0, g.nextTime - g.prevTime - 2));
  };
  const holeOf = s => s.gaps.find(g => g.kind === 'hole') ?? null;
  // The engine's clock: halfway through the newest bar, so the newest bar is the forming one.
  const nowFor = s => s.bars.at(-1).time + Math.floor((tfMinutes(s.tf) * MINUTE_MS) / 2);

  test('P3.1, P3.2: connectedSuffix and connectedPrefix keep exactly the connected era', () => {
    const arbEnd = () => fc.record({ kind: fc.constantFrom('zero', 'last', 'nextMinus1', 'later'), later: fc.integer({ min: 1, max: 400 * DAY_MS }) });
    const arbFrom = () =>
      fc.record({ kind: fc.constantFrom('bar', 'barMinus1', 'gap', 'before', 'after'), at: arbFrac(), within: arbFrac(), later: fc.integer({ min: 1, max: 400 * DAY_MS }) });
    let cut = 0;
    let lowered = 0;
    let prefixHole = 0;
    fc.assert(
      fc.property(arbSeries(), arbFrac(), arbFrac(), arbEnd(), arbFrom(), (s, fi, fj, e, f) => {
        const { symbol, tf, bars: T } = s;
        const O = oracleFor(tf, symbol);
        const n = T.length;
        const i = pick(n, fi);
        const j = i + 1 + Math.floor((fj / 1001) * (n - i));
        const rows = T.slice(i, j);
        const end =
          e.kind === 'zero' ? 0 : e.kind === 'last' ? rows.at(-1).time : e.kind === 'nextMinus1' ? (j < n ? T[j].time - 1 : rows.at(-1).time) : rows.at(-1).time + e.later;

        // P3.1: a suffix of the input ...
        const out = connectedSuffix(rows, { end, tf, symbol });
        const k = rows.length - out.rows.length;
        assert.ok(k >= 0 && out.rows.length > 0, 'P3.1: the newest era is never empty');
        assert.deepEqual(times(out.rows), times(rows.slice(k)), 'P3.1: connectedSuffix returns a suffix of the input');
        // ... with no internal hole ...
        assert.equal(O.firstHole(out.rows), -1, `P3.1: no hole inside ${span(out.rows)}`);
        // ... and it is the whole newest era: the row before it is across a hole.
        if (k > 0) {
          cut++;
          assert.ok(O.isHole(rows[k - 1].time, out.rows[0].time), 'P3.1: the cut is at a hole');
        }
        // ... that connects to end + 1, or reports `end` lowered to its last bar.
        const last = out.rows.at(-1).time;
        if (end > 0 && O.isHole(last, end + 1)) {
          lowered++;
          assert.equal(out.end, last, `P3.1: end ${iso(end)} is lowered to the last bar ${iso(last)}`);
        } else {
          assert.equal(out.end, end, 'P3.1: end stays when the last bar connects to end + 1');
        }

        // P3.2: the prefix starts at the first bar at or after `from`, connects to `from` and stops
        // before the first hole (exact oracle, including gapAfter).
        const from =
          f.kind === 'bar'
            ? rows[pick(rows.length, f.at)].time
            : f.kind === 'barMinus1'
              ? rows[pick(rows.length, f.at)].time - 1
              : f.kind === 'gap'
                ? inGap(s, f.at, f.within)
                : f.kind === 'before'
                  ? rows[0].time - f.later
                  : rows.at(-1).time + 1;
        const pre = connectedPrefix(rows, { from, tf, symbol });
        const want = O.prefix(rows, from);
        assert.deepEqual(times(pre.rows), times(want.rows), `P3.2: connectedPrefix(from=${iso(from)})`);
        assert.equal(pre.gapAfter, want.gapAfter, 'P3.2: gapAfter is where data resumes after the hole');
        if (want.gapAfter != null) prefixHole++;
      }),
      { numRuns: NUM_RUNS },
    );
    assert.ok(cut > 0 && lowered > 0 && prefixHole > 0, `the generators reach every branch (cut ${cut}, lowered ${lowered}, prefix hole ${prefixHole})`);
  });

  test('P3.3: after any ranges.put sequence, ranges.read and ranges.readForward never cross a hole', () => {
    const arbPut = () =>
      fc.record({
        at: arbFrac(),
        len: fc.integer({ min: 1, max: 400 }),
        end: fc.constantFrom('zero', 'last', 'nextMinus1', 'later'),
        later: fc.integer({ min: 1, max: 400 * DAY_MS }),
      });
    const arbRead = () =>
      fc.record({
        forward: fc.boolean(),
        at: arbFrac(),
        to: arbFrac(),
        off: fc.constantFrom(-1, 0, 1),
        gap: fc.boolean(),
        within: arbFrac(),
        limit: fc.constantFrom(5, 60, 5400),
      });
    let nonEmpty = 0;
    let holed = 0;
    fc.assert(
      fc.property(arbSeries(), fc.array(arbPut(), { minLength: 1, maxLength: 6 }), fc.array(arbRead(), { minLength: 1, maxLength: 8 }), (s, puts, reads) => {
        const { symbol, tf, bars: T } = s;
        const O = oracleFor(tf, symbol);
        const NOW = nowFor(s);
        const n = T.length;
        const key = `${symbol}|${tf}`;
        const ranges = historyRanges({ now: () => NOW });
        const stored = new Map();
        for (const p of puts) {
          const i = pick(n, p.at);
          const j = Math.min(n, i + p.len);
          const rows = T.slice(i, j).map(b => ({ ...b }));
          if (O.firstHole(rows) > 0) holed++;
          const end = p.end === 'zero' ? 0 : p.end === 'last' ? rows.at(-1).time : p.end === 'nextMinus1' ? (j < n ? T[j].time - 1 : rows.at(-1).time) : rows.at(-1).time + p.later;
          for (const b of rows) stored.set(b.time, b);
          ranges.put(key, rows, end, NOW);
        }
        for (const r of reads) {
          const base = r.gap ? inGap(s, r.at, r.within) : T[pick(n, r.at)].time + r.off;
          if (r.forward) {
            const end = Math.max(base, T[pick(n, r.to)].time);
            const got = ranges.readForward(key, base, end, r.limit);
            if (got.length) nonEmpty++;
            // P3.3: connected and made only of stored rows, inside [from, end] and the limit.
            assert.deepEqual(rowFaults(`readForward(${iso(base)}, ${iso(end)}, ${r.limit})`, got, stored, O), []);
            assert.ok(got.length <= r.limit && got.every(b => b.time >= base && b.time <= end), 'P3.3: readForward stays inside [from, end]');
          } else {
            const got = ranges.read(key, base, r.limit);
            if (got.length) nonEmpty++;
            // P3.3: connected and made only of stored rows, at or before end and within the limit.
            assert.deepEqual(rowFaults(`read(${iso(base)}, ${r.limit})`, got, stored, O), []);
            assert.ok(got.length <= r.limit && got.every(b => b.time <= base), 'P3.3: read stays at or before end');
          }
        }
      }),
      { numRuns: NUM_RUNS },
    );
    assert.ok(nonEmpty > 0 && holed > 0, `reads return rows (${nonEmpty}) and puts span holes (${holed})`);
  });

  test('P3.4: history-store.read returns the connected newest era of a holed snapshot, and ensureLoaded replays only that era', async () => {
    let cut = 0;
    let lowered = 0;
    await fc.assert(
      fc.asyncProperty(
        arbSeries(),
        fc.record({ at: arbFrac(), len: fc.integer({ min: 1, max: 5400 }), end: fc.constantFrom('last', 'nextMinus1', 'later'), later: fc.integer({ min: 1, max: 400 * DAY_MS }), back: fc.boolean() }),
        async (s, c) => {
          const { symbol, tf, bars: T } = s;
          const O = oracleFor(tf, symbol);
          const NOW = nowFor(s);
          const n = T.length;
          const i = pick(n, c.at);
          const j = Math.min(n, i + c.len);
          const rows = T.slice(i, j).map(b => ({ ...b }));
          const end = c.end === 'last' ? rows.at(-1).time : c.end === 'nextMinus1' ? (j < n ? T[j].time - 1 : rows.at(-1).time) : rows.at(-1).time + c.later;
          const k = `${symbol}|${tf}` + (c.back ? '|back' : '');
          const dir = await freshDir();
          // A snapshot as v.1.1.1.67 and earlier wrote it: save does not cut.
          historyStore(dir).save(k, { end, rows, at: NOW });
          await settleWrites(dir, 1);
          const got = await historyStore(dir).read(k);
          assert.ok(got, `historyStore.read('${k}') returns the snapshot`);

          // P3.4: a connected suffix of the file's rows: the whole newest era (exact oracle) ...
          const h = (() => {
            for (let x = rows.length - 1; x > 0; x--) if (O.isHole(rows[x - 1].time, rows[x].time)) return x;
            return 0;
          })();
          if (h > 0) cut++;
          assert.deepEqual(times(got.rows), times(rows.slice(h)), `P3.4: read keeps the newest era of ${span(rows)}`);
          const byTime = new Map(rows.map(b => [b.time, b]));
          assert.deepEqual(rowFaults(`read('${k}')`, got.rows, byTime, O), []);
          // ... with `end` lowered to its last bar when that bar does not connect to end + 1.
          const last = got.rows.at(-1).time;
          if (O.isHole(last, end + 1)) {
            lowered++;
            assert.equal(got.end, last, 'P3.4: end is lowered to the last bar');
          } else assert.equal(got.end, end, 'P3.4: end stays');

          // After a restart, ensureLoaded replays the slot into ranges: readForward from the first
          // file row and from the first kept row returns only kept rows (no dropped era in RAM).
          const reader = historyReader(async () => ({ phase: 'offline' }), { now: () => NOW, store: historyStore(dir) });
          try {
            const kept = new Map(got.rows.map(b => [b.time, b]));
            for (const from of [rows[0].time, got.rows[0].time]) {
              const fwd = await reader.readForward(symbol, tf, from, NOW, 5400);
              assert.deepEqual(rowFaults(`readForward after restart from ${iso(from)}`, fwd, kept, O), []);
            }
          } finally {
            reader.close();
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
    assert.ok(cut > 0 && lowered > 0, `holed snapshots were cut (${cut}) and ends lowered (${lowered})`);
  });

  // A mocked VPS over the series T (the FXCM truth). Records every bars call.
  function vpsRemote(T, { fixed, cap, now, O }) {
    const calls = [];
    const remote = async p => {
      if (p?.op !== 'bars') return { phase: 'ready' };
      const to = Number(p.to) || 0;
      calls.push({ to, forward: p.dir === 'forward', prefetch: Boolean(p.prefetch), probe: p.probe ?? null });
      const size = Math.max(1, Math.min(Number(p.depth) || 300, p.dir === 'forward' ? 2400 : cap));
      const limit = to > 0 ? to : now;
      const pool = T.filter(b => b.time <= limit);
      const page = pool.slice(-size).map(b => ({ ...b }));
      if (!fixed || !page.length) return { phase: 'ready', count: page.length, bars: page };
      if (to > 0 && O.isHole(page.at(-1).time, to + 1)) {
        return { phase: 'ready', count: 0, bars: [], noData: true, gapBefore: to + 1, gapFrom: page.at(-1).time };
      }
      for (let x = page.length - 1; x > 0; x--) {
        if (O.isHole(page[x - 1].time, page[x].time)) {
          return { phase: 'ready', count: page.length - x, bars: page.slice(x), gapBefore: page[x].time, gapFrom: page[x - 1].time };
        }
      }
      return { phase: 'ready', count: page.length, bars: page };
    };
    return { remote, calls };
  }

  test('P3.5, P3.6, P3.7: loadHistory through historyReader and a temp-dir historyStore serves, stores and snapshots only connected eras', async () => {
    const seen = { unfixed: 0, fixed: 0, gapAnswers: 0, markerProbes: 0, olderEra: 0, fwdHole: 0, fwdHoleRows: 0, fwdGapAfter: 0, fwdFollowUp: 0, backSaves: 0, liveSaves: 0, readForwardRows: 0 };
    const arbReq = () =>
      fc.record({
        kind: fc.constantFrom('live', 'bar', 'barMinus1', 'gap', 'scroll', 'scroll', 'jump'),
        at: arbFrac(),
        within: arbFrac(),
        limit: fc.constantFrom(300, 600, 1200),
      });
    const arbCase = () =>
      fc.record({
        series: arbSeries(),
        fixed: fc.boolean(),
        cap: fc.oneof(fc.constant(2400), fc.integer({ min: 6, max: 60 })),
        requests: fc.array(arbReq(), { minLength: 1, maxLength: 4 }),
        probe: fc.record({ kind: fc.constantFrom('hole', 'hole', 'afterHole', 'gap', 'bar'), at: arbFrac(), within: arbFrac(), inside: arbFrac() }),
        fwd: fc.record({ kind: fc.constantFrom('bar', 'barMinus1', 'gap', 'before', 'olderEra', 'olderEra'), at: arbFrac(), within: arbFrac(), limit: fc.constantFrom(20, 300, 1200) }),
      });

    await fc.assert(
      fc.asyncProperty(arbCase(), async c => {
        const s = c.series;
        const { symbol, tf, bars: T } = s;
        const O = oracleFor(tf, symbol);
        const NOW = nowFor(s);
        const n = T.length;
        const byTime = new Map(T.map(b => [b.time, b]));
        const hole = holeOf(s);
        seen[c.fixed ? 'fixed' : 'unfixed']++;
        const dir = await freshDir();
        const real = historyStore(dir);
        const saves = [];
        const store = {
          read: k => real.read(k),
          save(k, d) {
            saves.push({ k, end: d?.end, rows: (d?.rows ?? []).map(b => ({ ...b })) });
            real.save(k, d);
          },
        };
        const { remote, calls } = vpsRemote(T, { fixed: c.fixed, cap: c.cap, now: NOW, O });
        const reader = historyReader(remote, { now: () => NOW, store });
        const log = [];
        try {
          // --- P3.6: to-anchored loadHistory, as recentCharts calls it ---
          let prev = null;
          for (const rq of c.requests) {
            const bar = T[pick(n, rq.at)];
            const to =
              rq.kind === 'live'
                ? 0
                : rq.kind === 'bar'
                  ? bar.time
                  : rq.kind === 'barMinus1'
                    ? bar.time - 1
                    : rq.kind === 'gap'
                      ? inGap(s, rq.at, rq.within)
                      : rq.kind === 'scroll'
                        ? prev
                          ? prev.res.bars?.length
                            ? prev.res.bars[0].time - 1
                            : Math.max(1, prev.to)
                          : T.at(-1).time
                        : (prev?.res.gapFrom ?? bar.time);
            const args = { op: 'bars', symbol, tf, to, want: rq.limit, compact: false };
            const res = await loadHistory(reader.page, args, { limit: rq.limit, anchor: 'to', now: () => NOW });
            log.push({ to: iso(to), limit: rq.limit, phase: res?.phase, bars: span(res?.bars), gapFrom: res?.gapFrom, gapBefore: res?.gapBefore, noData: res?.noData });
            const label = `loadHistory(to=${iso(to)}, limit=${rq.limit})`;
            assert.equal(res?.phase, 'ready', `${label} answers ready`);
            // P3.6: the result is connected and made only of series rows.
            assert.deepEqual(rowFaults(label, res.bars, byTime, O), []);
            if (to > 0 && res.bars.length) {
              // P3.6 with P3.1: rows at or before the cursor, the newest connecting to it.
              assert.ok(res.bars.at(-1).time <= to, `${label}: rows at or before the cursor`);
              assert.ok(!O.isHole(res.bars.at(-1).time, to + 1), `${label}: newest row ${iso(res.bars.at(-1).time)} connects to the cursor`);
            }
            if (res.gapFrom != null || res.gapBefore != null) {
              seen.gapAnswers++;
              // The reported hole: gapFrom before gapBefore, and no served row at or before gapFrom.
              assert.ok(Number(res.gapFrom) < Number(res.gapBefore), `${label}: gapFrom ${iso(res.gapFrom)} < gapBefore ${iso(res.gapBefore)}`);
              assert.ok(res.bars.every(b => b.time > res.gapFrom), `${label}: no row at or before gapFrom`);
            }
            prev = { to, res };
          }

          // --- P3.5: markers ---
          const pr = c.probe;
          const cursorA =
            pr.kind === 'hole' && hole
              ? hole.prevTime + 1 + Math.floor((pr.within / 1000) * (hole.nextTime - hole.prevTime - 2))
              : pr.kind === 'afterHole' && hole
                ? T[Math.min(n - 1, hole.index + pick(Math.max(1, n - hole.index), pr.at))].time - 1
                : pr.kind === 'gap'
                  ? inGap(s, pr.at, pr.within)
                  : T[pick(n, pr.at)].time - 1;
          const r1 = await reader.page({ op: 'bars', symbol, tf, to: cursorA, want: 300 });
          if (r1?.phase === 'ready' && !r1.pending && Number.isFinite(r1.gapFrom) && Number.isFinite(r1.gapBefore)) {
            seen.markerProbes++;
            const gf = r1.gapFrom;
            const gb = r1.gapBefore;
            assert.ok(gb - gf >= 2, `marker (${iso(gf)}, ${iso(gb)}) has room for a cursor`);
            const inside = gf + 1 + Math.floor((pr.inside / 1000) * (gb - gf - 2));
            const r2 = await reader.page({ op: 'bars', symbol, tf, to: inside, want: 300, probe: 'inside' });
            // P3.5: a cursor strictly inside (gapFrom, gapBefore) gets noData with no remote call.
            assert.equal(r2?.noData, true, `P3.5: page(to=${iso(inside)}) inside (${iso(gf)}, ${iso(gb)}) answers noData`);
            assert.equal(r2.bars?.length ?? 0, 0, 'P3.5: no bars for a cursor inside the marker');
            assert.equal(calls.filter(x => x.probe === 'inside').length, 0, 'P3.5: no remote call while the marker lives');
            // P3.5: a cursor at gapFrom (Replay date jump) still reaches the older era.
            const r3 = await reader.page({ op: 'bars', symbol, tf, to: gf, want: 300 });
            assert.equal(r3?.phase, 'ready', 'P3.5: page(to=gapFrom) answers ready');
            assert.ok(r3.bars?.length > 0 && r3.bars.at(-1).time === gf, `P3.5: page(to=gapFrom=${iso(gf)}) serves the older era ending at gapFrom, got ${span(r3.bars)}`);
            assert.deepEqual(rowFaults(`page(to=gapFrom=${iso(gf)})`, r3.bars, byTime, O), []);
            seen.olderEra++;
          }

          // --- P3.7: forward history (Replay), with readForward from the engine's ranges ---
          const f = c.fwd;
          const fb = T[pick(n, f.at)];
          const from =
            f.kind === 'bar'
              ? fb.time
              : f.kind === 'barMinus1'
                ? fb.time - 1
                : f.kind === 'gap'
                  ? inGap(s, f.at, f.within)
                  : f.kind === 'olderEra' && hole
                    ? T[pick(hole.index, f.at)].time
                    : T[0].time - 1 - Math.floor((f.within / 1000) * 30 * DAY_MS);
          const fres = await loadHistory(reader.page, { op: 'bars', symbol, tf, to: 0, want: f.limit, compact: false }, { from, limit: f.limit, anchor: 'from', now: () => NOW, readForward: reader.readForward });
          const want = O.prefix(T, from);
          const flabel = `loadHistory(from=${iso(from)}, limit=${f.limit}, anchor 'from')`;
          log.push({ from: iso(from), limit: f.limit, phase: fres?.phase, bars: span(fres?.bars), gapAfter: fres?.gapAfter, noData: fres?.noData, want: span(want.rows), wantGapAfter: want.gapAfter });
          if (want.gapAfter != null && want.rows.length < f.limit) {
            seen.fwdHole++;
            if (want.rows.length) seen.fwdHoleRows++;
            // P3.7 follows Replay's forward loading: each load starts at the last bar + 1 of the
            // previous one. A load whose probe window ends before the far side of the hole returns
            // the rows it found (the pre-existing short-window return in loadForwardHistory), and
            // the hole is reported once a page shows it (design section 8). Every answer in the
            // chain is 'ready' (never 'timeout'), never crosses the hole, and the chain ends with
            // the whole connected prefix and gapAfter where data resumes.
            let res = fres;
            let curFrom = from;
            const got = [];
            for (let hop = 0; ; hop++) {
              const label = hop ? `follow-up ${hop} loadHistory(from=${iso(curFrom)}, limit=${f.limit}, anchor 'from')` : flabel;
              assert.equal(res?.phase, 'ready', `P3.7: ${label} answers ready before the hole at ${iso(want.gapAfter)}`);
              got.push(...res.bars);
              assert.deepEqual(times(got), times(want.rows.slice(0, got.length)), `P3.7: ${label} keeps to the connected prefix ${span(want.rows)}, got ${span(got)}`);
              if (res.gapAfter != null) {
                // P3.7: the connected prefix and gapAfter where data resumes.
                assert.deepEqual(times(got), times(want.rows), `P3.7: ${label} returns the whole connected prefix ${span(want.rows)} before gapAfter, got ${span(got)}`);
                assert.equal(res.gapAfter, want.gapAfter, `P3.7: ${label} reports gapAfter ${iso(want.gapAfter)}`);
                assert.equal(res.noData, res.bars.length === 0, `P3.7: ${label} noData`);
                seen[hop ? 'fwdFollowUp' : 'fwdGapAfter']++;
                break;
              }
              assert.ok(res.bars.length > 0 && hop < 6, `P3.7: ${label} returns neither rows nor gapAfter before the hole at ${iso(want.gapAfter)} (after ${hop} follow-ups)`);
              curFrom = res.bars.at(-1).time + 1;
              res = await loadHistory(reader.page, { op: 'bars', symbol, tf, to: 0, want: f.limit, compact: false }, { from: curFrom, limit: f.limit, anchor: 'from', now: () => NOW, readForward: reader.readForward });
              log.push({ from: iso(curFrom), limit: f.limit, phase: res?.phase, bars: span(res?.bars), gapAfter: res?.gapAfter, noData: res?.noData });
            }
          } else if (fres?.phase === 'ready') {
            // Without a hole in reach: whatever is returned is the connected prefix's head.
            assert.deepEqual(times(fres.bars), times(want.rows.slice(0, fres.bars.length)), `${flabel} returns the head of ${span(want.rows)}, got ${span(fres.bars)}`);
          }
          assert.deepEqual(rowFaults(flabel, fres?.bars ?? [], byTime, O), []);

          // --- P3.3 inside the composed engine: what reached ranges ---
          const froms = [T[0].time, ...s.eras.map(e => T[e.start].time), from];
          for (const x of froms) {
            const got = await reader.readForward(symbol, tf, x, NOW, 5400);
            seen.readForwardRows += got.length;
            assert.deepEqual(rowFaults(`ranges.readForward(${iso(x)}) after the run`, got, byTime, O), []);
          }
        } catch (err) {
          err.message += `\n  case: ${symbol} ${tf} ${c.fixed ? 'fixed' : 'unfixed'} VPS, cap ${c.cap}, ${span(T)}, gaps ${JSON.stringify(s.gaps.map(g => ({ kind: g.kind, units: g.units, prev: iso(g.prevTime), next: iso(g.nextTime) })))}\n  log: ${JSON.stringify(log)}`;
          throw err;
        } finally {
          reader.close();
        }

        // --- Snapshots: every save, and every slot read back (P3.1 end rule, P3.4) ---
        const slots = [...new Set(saves.map(x => x.k))];
        await settleWrites(dir, slots.length);
        for (const sv of saves) {
          const label = `store.save('${sv.k}', end=${iso(sv.end)})`;
          if (sv.k.endsWith('|back')) seen.backSaves++;
          else seen.liveSaves++;
          assert.deepEqual(rowFaults(label, sv.rows, byTime, O), []);
          const last = sv.rows.at(-1).time;
          if (sv.k.endsWith('|back')) {
            // |back holds only the connected newest era: no hole inside, and it connects to its cursor.
            assert.ok(!O.isHole(last, sv.end + 1), `${label}: the |back rows ${span(sv.rows)} connect to end + 1`);
          } else {
            assert.ok(sv.end === last || !O.isHole(last, sv.end + 1), `${label}: the rows ${span(sv.rows)} connect to end + 1`);
          }
        }
        for (const k of slots) {
          const got = await historyStore(dir).read(k);
          if (!got) continue;
          assert.deepEqual(rowFaults(`historyStore.read('${k}')`, got.rows, byTime, O), []);
          const last = got.rows.at(-1).time;
          assert.ok(got.end === last || !O.isHole(last, got.end + 1), `historyStore.read('${k}'): ${span(got.rows)} connects to end + 1`);
        }
      }),
      { numRuns: NUM_RUNS },
    );
    for (const [k, v] of Object.entries(seen)) assert.ok(v > 0, `the generators reach ${k} (${JSON.stringify(seen)})`);
  });
});

// --- Task 9.5 regression: a forward load from a bar time keeps that bar ---
//
// Found by Property 3 (P3.7, fast-check seed 475474696): XAUUSD 180m, fixed VPS, 51-row pages.
// The forward probe lands in the hole, the VPS names gapFrom 2001-03-23T09:00Z, and the page at
// gapFrom starts at 06:00, one bar after `from` = 03:00. The `from + step` tolerance took that page
// as proof that no bar lies in [03:00, 06:00), and the load returned 20 bars from 06:00.
describe('P0 engine 9.5: forward load from a bar time behind a row-capped page', () => {
  test('loadHistory(anchor from) starts at the bar at `from` when the page at gapFrom starts one bar later', async () => {
    const STEP = 3 * HOUR_MS;
    const T0 = Date.parse('2001-03-12T00:00:00Z');
    const FRI_CLOSE = Date.parse('2001-03-16T21:00:00Z'); // last 180m bucket before the weekend (EST)
    const SUN_OPEN = Date.parse('2001-03-18T21:00:00Z'); // first 180m bucket after it
    const GAP_FROM = Date.parse('2001-03-23T09:00:00Z');
    const FROM = Date.parse('2001-03-15T03:00:00Z');
    const bar = (time, i) => ({ time, open: 1000 + i, high: 1001 + i, low: 999 + i, close: 1000.5 + i, volume: 10 });
    const T = [];
    for (let t = T0; t <= GAP_FROM; t += STEP) if (t <= FRI_CLOSE || t >= SUN_OPEN) T.push(bar(t, T.length));
    for (let t = Date.parse('2003-01-06T00:00:00Z'); t < Date.parse('2003-01-08T00:00:00Z'); t += STEP) T.push(bar(t, T.length));
    const NOW = T.at(-1).time + HOUR_MS;
    const isHole = (a, b) => classifyBarGap(a, b, '180', 'XAUUSD') === 'hole';
    assert.ok(isHole(GAP_FROM, Date.parse('2003-01-06T00:00:00Z')), 'the fixture has a hole after 2001-03-23T09:00Z');
    // Row cap so that the page at gapFrom starts exactly one bar after `from`.
    const CAP = T.filter(b => b.time >= FROM + STEP && b.time <= GAP_FROM).length;
    const calls = [];
    // The fixed VPS: the newest CAP rows at or before the cursor, a hole at the cursor answered with
    // noData and gapFrom, a hole inside the page cut with gapBefore and gapFrom.
    const page = async p => {
      const to = Number(p.to) || 0;
      calls.push(to);
      const rows = T.filter(b => b.time <= (to > 0 ? to : NOW)).slice(-CAP).map(b => ({ ...b }));
      if (!rows.length) return { phase: 'ready', count: 0, bars: [] };
      if (to > 0 && isHole(rows.at(-1).time, to + 1)) return { phase: 'ready', count: 0, bars: [], noData: true, gapBefore: to + 1, gapFrom: rows.at(-1).time };
      for (let x = rows.length - 1; x > 0; x--) {
        if (isHole(rows[x - 1].time, rows[x].time)) return { phase: 'ready', count: rows.length - x, bars: rows.slice(x), gapBefore: rows[x].time, gapFrom: rows[x - 1].time };
      }
      return { phase: 'ready', count: rows.length, bars: rows };
    };
    const atGapFrom = await page({ to: GAP_FROM });
    assert.equal(atGapFrom.bars[0].time, FROM + STEP, 'setup: the page at gapFrom starts at 06:00, one bar after `from`');
    calls.length = 0;

    const res = await loadHistory(page, { op: 'bars', symbol: 'XAUUSD', tf: '180', to: 0, want: 20, compact: false }, { from: FROM, limit: 20, anchor: 'from', now: () => NOW });
    const want = T.filter(b => b.time >= FROM).slice(0, 20).map(b => b.time);
    assert.equal(res.phase, 'ready');
    assert.equal(iso(res.bars[0]?.time), '2001-03-15T03:00:00.000Z', `starts at the bar at from; probes ${JSON.stringify(calls.map(iso))}`);
    assert.deepEqual(res.bars.map(b => b.time), want, 'returns the 20 bars from 03:00');
    assert.ok(calls.includes(GAP_FROM), 'the load fetched the older era at gapFrom');
  });

  test('a page that starts in the bucket after a mid-bucket `from` is accepted without a rewind probe', async () => {
    const STEP = 3 * HOUR_MS;
    const start = Date.parse('2001-03-12T00:00:00Z');
    const T = Array.from({ length: 20 }, (_, i) => ({ time: start + i * STEP, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 }));
    const NOW = T.at(-1).time + HOUR_MS;
    const from = T[10].time - STEP + 1; // inside the bucket of T[9]: the first bar at or after it is T[10]
    const calls = [];
    const page = async p => {
      const to = Number(p.to) || 0;
      calls.push(to);
      const rows = T.filter(b => b.time <= to && b.time >= T[10].time).map(b => ({ ...b }));
      return { phase: 'ready', count: rows.length, bars: rows };
    };
    const res = await loadHistory(page, { op: 'bars', symbol: 'XAUUSD', tf: '180', to: 0, want: 5, compact: false }, { from, limit: 5, anchor: 'from', now: () => NOW });
    assert.deepEqual(res.bars.map(b => b.time), T.slice(10, 15).map(b => b.time));
    assert.equal(calls.length, 1, `one probe, no rewind: ${JSON.stringify(calls.map(iso))}`);
  });
});

// --- Task 9.7: engine markers (history-reader) ---
//
// Unit tests for the per-series no-data marker of design section 7: SYMBOL|TF -> {gapFrom,
// gapBefore, until}, 256 entries at most, 10-minute TTL on the injected clock, memory only,
// cleared by close(). The mocked VPS behaves like today's unfixed server (the newest rows at or
// before the cursor, no gap fields) or answers with the fixed server's gap fields. Every remote
// call carries a `tag`, so a test counts only the calls of the request it is checking.
describe('P0 engine 9.7: history-reader markers', () => {
  const TTL = 10 * 60_000;
  let root;
  let dirSeq = 0;
  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'nc-p0-markers-'));
  });
  after(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  // A mocked remote. `answer(p)` builds the response; calls are recorded with their tag.
  function mockRemote(answer) {
    const calls = [];
    const remote = async p => {
      if (p?.op !== 'bars') return { phase: 'ready' };
      calls.push({ tag: p.tag ?? null, to: Number(p.to) || 0, forward: p.dir === 'forward' });
      return answer(p);
    };
    return { remote, calls, count: tag => calls.filter(c => c.tag === tag).length };
  }
  // Today's unfixed VPS over the series T: the newest `depth` rows at or before the cursor (or
  // before `now` for a live request), with no gap fields.
  const unfixed = (T, now) => p => {
    const to = Number(p.to) || 0;
    const limit = to > 0 ? to : now();
    const page = T.filter(b => b.time <= limit).slice(-(Number(p.depth) || 300)).map(b => ({ ...b }));
    return { phase: 'ready', count: page.length, bars: page };
  };
  const bars = (symbol, tf, to, tag, extra = {}) => ({ op: 'bars', symbol, tf, to, want: 300, compact: true, tag, ...extra });

  // The XAUUSD 15m eras: gapFrom 2024-10-02T23:45Z, gapBefore 2026-10-19T00:00Z.
  function xau() {
    const f = eraFixture('xauusd-15m');
    let t = FIXTURE_NOW;
    const clock = { now: () => t, set: v => (t = v) };
    const m = mockRemote(unfixed(f.bars, clock.now));
    const reader = historyReader(m.remote, { now: clock.now });
    const inside = f.gapFrom + 5 * DAY_MS;
    return { f, clock, m, reader, inside };
  }
  // A to-anchored cursor inside the hole: today's VPS answers older-era rows, so the engine's own
  // cut answers noData and sets the marker (gapFrom, to + 1).
  async function setEngineMarker({ f, reader, m }, tag = 'set') {
    const res = await reader.page(bars(f.symbol, f.tf, f.cursorInHole, tag));
    assert.equal(m.count(tag), 1, 'the first cursor in the hole reaches the remote');
    assert.deepEqual(res, { phase: 'ready', bars: [], noData: true, gapBefore: f.gapBefore, gapFrom: f.gapFrom }, 'the engine cut answers noData with the hole');
    return res;
  }
  const markerAnswer = (f, gapFrom = f.gapFrom, gapBefore = f.gapBefore) => ({ phase: 'ready', bars: [], noData: true, gapBefore, gapFrom });

  test('a marker from the engine cut answers a cursor inside the hole with no remote call', async () => {
    const x = xau();
    try {
      await setEngineMarker(x);
      for (const [tag, to] of [
        ['in-a', x.inside],
        ['in-b', x.f.gapFrom + 1],
        ['in-c', x.f.gapBefore - 1],
      ]) {
        const res = await x.reader.page(bars(x.f.symbol, x.f.tf, to, tag));
        assert.deepEqual(res, markerAnswer(x.f), `page(to=${iso(to)}) inside the marker`);
        assert.equal(x.m.count(tag), 0, `page(to=${iso(to)}) makes no remote call`);
      }
    } finally {
      x.reader.close();
    }
  });

  test('a marker expires after 10 minutes on the injected clock', async () => {
    const x = xau();
    try {
      const t0 = x.clock.now();
      await setEngineMarker(x);
      x.clock.set(t0 + TTL - 1);
      assert.deepEqual(await x.reader.page(bars(x.f.symbol, x.f.tf, x.inside, 'before-ttl')), markerAnswer(x.f), 'still active at 10 min - 1 ms');
      assert.equal(x.m.count('before-ttl'), 0, 'no remote call at 10 min - 1 ms');
      // The lookup above does not refresh the marker.
      x.clock.set(t0 + TTL);
      await x.reader.page(bars(x.f.symbol, x.f.tf, x.inside, 'at-ttl'));
      assert.equal(x.m.count('at-ttl'), 1, 'at 10 min the next request reaches the remote');
    } finally {
      x.reader.close();
    }
  });

  test('close() clears markers', async () => {
    const x = xau();
    await setEngineMarker(x);
    x.reader.close();
    const res = await x.reader.page(bars(x.f.symbol, x.f.tf, x.inside, 'after-close'));
    assert.equal(x.m.count('after-close'), 1, 'after close() the cursor inside the hole reaches the remote');
    assert.notEqual(res?.noData, true, 'the answer is the remote one, not the marker one');
    assert.ok(res.bars.length > 0 && res.bars.every(b => b.time <= x.f.gapFrom), 'the remote answer passes through');
  });

  test('a cursor at or before gapFrom (Replay date jump) still returns the older era', async () => {
    const x = xau();
    try {
      await setEngineMarker(x);
      const older = new Map(x.f.older.map(b => [b.time, b]));
      for (const to of [x.f.gapFrom, x.f.gapFrom - 1, x.f.older[x.f.older.length - 200].time]) {
        const res = await x.reader.page(bars(x.f.symbol, x.f.tf, to, `jump-${to}`));
        assert.equal(res?.phase, 'ready');
        assert.notEqual(res.noData, true, `page(to=${iso(to)}) is not answered by the marker`);
        const lastWant = x.f.older.filter(b => b.time <= to).at(-1).time;
        assert.ok(res.bars.length > 0, `page(to=${iso(to)}) returns rows`);
        assert.equal(res.bars.at(-1).time, lastWant, `page(to=${iso(to)}) ends at the older era's bar ${iso(lastWant)}`);
        assert.ok(
          res.bars.every(b => older.has(b.time) && older.get(b.time).close === b.close),
          `page(to=${iso(to)}) holds only older-era rows`,
        );
      }
      // The date jump leaves the marker in place.
      assert.deepEqual(await x.reader.page(bars(x.f.symbol, x.f.tf, x.inside, 'still')), markerAnswer(x.f));
      assert.equal(x.m.count('still'), 0);
    } finally {
      x.reader.close();
    }
  });

  test('server gap fields set a marker on rows that connect (no engine cut)', async () => {
    const f = eraFixture('xauusd-15m');
    const NOW = FIXTURE_NOW;
    // The fixed VPS for a cursor in the newer era: the connected run plus the hole it stops at.
    const m = mockRemote(p => {
      const to = Number(p.to) || 0;
      const page = f.newer.filter(b => b.time <= to).slice(-(Number(p.depth) || 300)).map(b => ({ ...b }));
      return { phase: 'ready', count: page.length, bars: page, gapBefore: f.gapBefore, gapFrom: f.gapFrom };
    });
    const reader = historyReader(m.remote, { now: () => NOW });
    try {
      // 200 rows only: the server's run reaches the oldest newer-era bar.
      const to = f.newer[200].time - 1;
      const res = await reader.page(bars(f.symbol, f.tf, to, 'server'));
      assert.equal(m.count('server'), 1);
      assert.deepEqual(res.bars.map(b => b.time), f.newer.slice(0, 200).map(b => b.time), 'the connected rows are served unchanged');
      assert.equal(classifyBarGap(res.bars.at(-1).time, to + 1, f.tf, f.symbol), 'connected', 'the rows connect to the cursor, so the engine itself cuts nothing');
      const inside = f.gapFrom + 40 * DAY_MS;
      assert.deepEqual(await reader.page(bars(f.symbol, f.tf, inside, 'inside')), markerAnswer(f), 'the server marker answers a cursor in the hole');
      assert.equal(m.count('inside'), 0);
    } finally {
      reader.close();
    }
  });

  test('the 256-entry limit evicts the oldest marker', async () => {
    const G0 = Z('2024-10-02T23:45:00Z');
    const G1 = Z('2026-10-19T00:00:00Z');
    const inside = G0 + 30 * DAY_MS;
    // The fixed VPS answering every cursor in the hole with noData and the gap fields.
    const m = mockRemote(() => ({ phase: 'ready', count: 0, bars: [], noData: true, gapBefore: G1, gapFrom: G0 }));
    const reader = historyReader(m.remote, { now: () => FIXTURE_NOW });
    const sym = i => `S${i}`;
    try {
      for (let i = 0; i <= 256; i++) await reader.page(bars(sym(i), '15', inside, `set-${i}`));
      assert.equal(m.calls.length, 257, 'each series asked the remote once');
      // 257 markers set: the newest 256 remain. Check the survivors before S0, because S0's remote
      // answer sets its marker again and evicts the then-oldest one.
      for (const i of [1, 2, 128, 255, 256]) {
        const res = await reader.page(bars(sym(i), '15', inside, `check-${i}`));
        assert.deepEqual(res, { phase: 'ready', bars: [], noData: true, gapBefore: G1, gapFrom: G0 }, `${sym(i)} keeps its marker`);
        assert.equal(m.count(`check-${i}`), 0, `${sym(i)} makes no remote call`);
      }
      await reader.page(bars(sym(0), '15', inside, 'check-0'));
      assert.equal(m.count('check-0'), 1, 'S0, the oldest marker, was evicted and its cursor reaches the remote');
      // S0's answer set its marker again, which evicted S1, now the oldest.
      await reader.page(bars(sym(1), '15', inside, 'recheck-1'));
      assert.equal(m.count('recheck-1'), 1, 'resetting S0 evicted S1');
    } finally {
      reader.close();
    }
  });

  test('a forward probe is not short-circuited by a marker', async () => {
    const x = xau();
    try {
      await setEngineMarker(x);
      const res = await x.reader.page(bars(x.f.symbol, x.f.tf, x.inside, 'forward', { dir: 'forward' }));
      assert.equal(x.m.count('forward'), 1, 'the forward probe reaches the remote');
      assert.notEqual(res.noData, true, 'the forward probe gets the remote rows');
      assert.deepEqual(res.bars.map(b => b.time), x.f.older.slice(-300).map(b => b.time), 'forward probes get rows uncut');
    } finally {
      x.reader.close();
    }
  });

  test('a pending answer sets no marker and is passed through', async () => {
    const f = eraFixture('xauusd-15m');
    let pending = true;
    const base = unfixed(f.bars, () => FIXTURE_NOW);
    // The fixed VPS could not verify the range: older-era rows, the gap fields and pending. Both
    // would set a marker on a settled answer.
    const answers = [];
    const m = mockRemote(p => {
      const r = base(p);
      const out = pending ? { ...r, pending: true, gapBefore: f.gapBefore, gapFrom: f.gapFrom } : r;
      answers.push(out);
      return out;
    });
    const reader = historyReader(m.remote, { now: () => FIXTURE_NOW });
    try {
      const res = await reader.page(bars(f.symbol, f.tf, f.cursorInHole, 'pending'));
      assert.equal(res, answers.at(-1), 'the pending answer is returned untouched');
      assert.equal(res.pending, true);
      const again = await reader.page(bars(f.symbol, f.tf, f.gapFrom + 5 * DAY_MS, 'pending-inside'));
      assert.equal(m.count('pending-inside'), 1, 'no marker: a cursor inside the hole reaches the remote');
      assert.equal(again.pending, true);
      // Nothing from the pending answers was cached: a cursor at gapFrom also reaches the remote.
      await reader.page(bars(f.symbol, f.tf, f.gapFrom, 'pending-jump'));
      assert.equal(m.count('pending-jump'), 1, 'the pending rows were not stored in RAM');
      // Once the answer settles, the engine cut sets the marker as usual.
      pending = false;
      const settled = await reader.page(bars(f.symbol, f.tf, f.cursorInHole, 'settled'));
      assert.deepEqual(settled, markerAnswer(f), 'the settled answer is cut by the engine');
      assert.deepEqual(await reader.page(bars(f.symbol, f.tf, f.gapFrom + 5 * DAY_MS, 'inside')), markerAnswer(f));
      assert.equal(m.count('inside'), 0, 'the settled answer set the marker');
    } finally {
      reader.close();
    }
  });

  test('markers never reach store.save or disk', async () => {
    const f = eraFixture('usoil-15m');
    const dir = path.join(root, `m${dirSeq++}`);
    await mkdir(dir);
    // The engine's clock: halfway through the newest bar of the newer era.
    const NOW = f.newer.at(-1).time + 7.5 * MINUTE_MS;
    const real = historyStore(dir);
    const saves = [];
    const store = {
      read: k => real.read(k),
      save(k, d) {
        saves.push({ k, d: JSON.parse(JSON.stringify(d)) });
        real.save(k, d);
      },
    };
    const m = mockRemote(unfixed(f.bars, () => NOW));
    const reader = historyReader(m.remote, { now: () => NOW, store });
    const markerWords = ['gapFrom', 'gapBefore', 'gapAfter', 'until', 'noData', 'marker'];
    const barKeys = Object.keys(f.newer[0]).sort();
    try {
      // 1. A historical cursor in the newer era: today's VPS answers 1,500 newer rows plus 900
      //    older ones. The engine cut keeps the newer era, sets the marker and saves |back.
      const to = f.newer[1500].time - 1;
      const r1 = await reader.page({ op: 'bars', symbol: f.symbol, tf: f.tf, to, want: 300, compact: false, tag: 'back' });
      assert.deepEqual(r1.bars.map(b => b.time), f.newer.slice(0, 1500).map(b => b.time));
      assert.equal(r1.gapFrom, f.gapFrom);
      assert.equal(r1.gapBefore, f.gapBefore);
      // 2. A live request: the 2,400-row page reaches into the older era and is cut as well.
      const r2 = await reader.page({ op: 'bars', symbol: f.symbol, tf: f.tf, to: 0, want: 2400, compact: false, tag: 'live' });
      assert.ok(r2.bars.length > 0 && r2.bars.every(b => b.time >= f.gapBefore), 'the live page holds only the newer era');
      // 3. The marker is live in memory.
      const inside = await reader.page({ op: 'bars', symbol: f.symbol, tf: f.tf, to: f.gapFrom + 5 * DAY_MS, want: 300, compact: false, tag: 'inside' });
      assert.deepEqual(inside, markerAnswer(f));
      assert.equal(m.count('inside'), 0);

      assert.ok(saves.some(s => s.k === `${f.symbol}|${f.tf}|back`), `a |back snapshot was saved (saves: ${saves.map(s => s.k).join(', ')})`);
      for (const { k, d } of saves) {
        assert.deepEqual(Object.keys(d).sort(), ['at', 'end', 'rows'], `store.save('${k}') receives only end, rows and at`);
        assert.ok(d.rows.every(b => Object.keys(b).sort().join() === barKeys.join()), `store.save('${k}') rows are plain bars`);
        assert.ok(d.rows.every(b => b.time >= f.gapBefore), `store.save('${k}') holds only the newer era`);
        const text = JSON.stringify(d);
        for (const w of markerWords) assert.ok(!text.includes(w), `store.save('${k}') does not mention ${w}`);
      }
    } finally {
      reader.close();
    }
    // history-store writes on setImmediate (tmp file, then rename): wait until every slot exists.
    const slots = new Set(saves.map(s => s.k)).size;
    for (let i = 0; i < 400; i++) {
      const names = await readdir(dir);
      if (!names.some(n => n.endsWith('.tmp')) && names.filter(n => n.endsWith('.json')).length >= slots) break;
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    const names = await readdir(dir);
    assert.equal(names.length, slots, `one file per saved slot (${names.join(', ')})`);
    for (const name of names) {
      assert.match(name, /^history-v33-(back-)?\d+\.json$/, `${name} is a history snapshot`);
      const text = readFileSync(path.join(dir, name), 'utf8');
      for (const w of markerWords) assert.ok(!text.includes(w), `${name} does not mention ${w}`);
      const d = JSON.parse(text);
      assert.deepEqual(Object.keys(d).sort(), ['at', 'end', 'k', 'rows'], `${name} holds only k, end, rows and at`);
      assert.ok(d.rows.every(b => b.time >= f.gapBefore), `${name} holds only the newer era`);
    }
  });
});

// --- Property 4 (task 13.2): chart joins and the Vela cache keep one era ---
//
// Property 4 (design): for any cached series and incoming page on an FXCM key with the gap hook
// installed,
//   [M1] the patched BarStore.merge returns one era
//   [M2]   that contains the newest incoming bar,
//   [M3]   with coveredFrom reset to that era's first bar when an older era was dropped;
//   [J1] the patched backfill, replayLoadMore and mergeHistoryIntoReplay never call setBarSeries or
//        push to the Replay queue with a series that has a hole,
//   [J2]   stop at the hole (history complete for that series),
//   [J3]   and keep rawBars and the viewport unchanged when they stop.
// The code under test is chunk-P5CV6FJE.js patched with vela-patches/replay.mjs and
// series-guard.mjs (build order), sliced with helpers/vela-patch.mjs and compiled once per suite in
// vm contexts whose globalThis.__ncSeriesGap is the test hook. The hook answers fxcm| keys with the
// fixture oracle (expectedGapClass(tf, refMissingUnits(...)), the D1 rule the provider uses) and
// undefined for any other key.
//
// The viewport: these methods change it only through setBarSeries, and only when they call it
// without {preserveView: true} (Vela resets the view then). [J3] is therefore checked as "no
// setBarSeries and no notifySessionsBars call when the method stops at the hole, rawBars deep-equal
// before and after, and every join uses preserveView: true".
//
// Scope note on coveredFrom: [M3] is a postcondition of BarStore.merge. CachingDataFeed.loadRange
// calls store.markCovered(key, firstFetchedTime) after its merge (keeping the minimum), so a page
// that spans a hole can lower coveredFrom again below the kept era; that caller behavior is not a
// clause of Property 4 and is not asserted here. The merge test calls markCovered after each merge
// the way the callers do, so [M3] is checked against a realistic earlier coveredFrom.
describe('P0 Vela Property 4: chart joins and the Vela cache keep one era', () => {
  const P5 = 'chunk-P5CV6FJE.js';
  const MODULES = Object.freeze(['replay', 'series-guard']);
  const METHODS = Object.freeze(['backfillHistory', 'replayLoadMore', 'mergeHistoryIntoReplay']);

  // The hook of design section 10, answered with the fixture oracle (memoized).
  const memo = new Map();
  const hookStats = { calls: 0, holes: 0, other: 0 };
  const seriesGap = (key, a, b) => {
    hookStats.calls++;
    const [provider, symbol, tf] = String(key).split('|');
    if (provider !== 'fxcm') {
      hookStats.other++;
      return undefined;
    }
    const k = `${symbol}|${tf}|${a}|${b}`;
    let cls = memo.get(k);
    if (cls === undefined) {
      if (memo.size > 200_000) memo.clear();
      cls = expectedGapClass(tf, refMissingUnits(a, b, tf, symbol));
      memo.set(k, cls);
    }
    if (cls === 'hole') hookStats.holes++;
    return cls;
  };
  const isHole = (s, a, b) => expectedGapClass(s.tf, refMissingUnits(a, b, s.tf, s.symbol)) === 'hole';
  const firstHole = (s, rows) => {
    for (let i = 1; i < rows.length; i++) if (isHole(s, rows[i - 1].time, rows[i].time)) return i;
    return -1;
  };
  // Eras of a sorted bar list: maximal runs with no hole between adjacent bars (oracle).
  const erasOf = (s, rows) => {
    const out = [];
    let start = 0;
    for (let i = 1; i < rows.length; i++) {
      if (isHole(s, rows[i - 1].time, rows[i].time)) {
        out.push({ start, end: i });
        start = i;
      }
    }
    if (rows.length) out.push({ start, end: rows.length });
    return out;
  };
  const span = rows => (rows?.length ? `${rows.length} bars ${iso(rows[0].time)}..${iso(rows.at(-1).time)}` : '0 bars');
  const holeMsg = (s, rows) => {
    const h = firstHole(s, rows);
    return h < 0 ? 'no hole' : `${span(rows)} with a hole ${iso(rows[h - 1].time)} -> ${iso(rows[h].time)}`;
  };
  const arbFrac = () => fc.integer({ min: 0, max: 1000 });
  const pick = (n, f) => Math.min(n - 1, Math.floor((f / 1001) * n));

  let src;
  let BarStore;
  let methodHolder;
  before(() => {
    src = patchedChunk(P5, MODULES);
    // replayLoadMore exists only in the patched chunk (vela-patches/replay.mjs adds it).
    for (const name of ['backfillHistory', 'mergeHistoryIntoReplay']) {
      assert.notEqual(extractMethod(src, 'EngineOrchestrator', name), extractMethod(readVendoredChunk(P5), 'EngineOrchestrator', name), `${name} under test is the patched one`);
    }
    assert.match(extractMethod(src, 'EngineOrchestrator', 'replayLoadMore'), /ncKeepIncomingEra/, 'replayLoadMore under test carries the series guard');
    const functions = [...[...src.matchAll(/^(?:async[ \t]+)?function[ \t]*\*?[ \t]*(nc[A-Z][\w$]*)[ \t]*\(/gm)].map(m => m[1]), 'symbolOf', 'seriesKey', 'parseSymbol', 'cacheKey'];
    const vars = [...[...src.matchAll(/^(?:var|let|const)[ \t]+(nc[A-Z][\w$]*)[ \t]*=/gm)].map(m => m[1]), 'normName'];
    for (const f of ['ncSeriesKeyOf', 'ncStepOf', 'ncGap', 'ncKeepIncomingEra']) assert.ok(functions.includes(f), `the patched chunk defines ${f}`);
    const ctx = createVelaContext({ globals: { __ncSeriesGap: seriesGap } });
    BarStore = loadClass(src, 'BarStore', { context: ctx, functions, vars });
    assert.equal(vm.runInContext('typeof ncKeepIncomingEra', ctx), 'function');
    assert.equal(vm.runInContext('globalThis.__ncSeriesGap', ctx), seriesGap, 'the hook is the vm global of the BarStore context');
    // Compile the three orchestrator methods once and copy them onto each fake controller.
    methodHolder = {};
    const { context } = bindMethods(methodHolder, src, {
      names: METHODS,
      functions,
      vars: [...vars, 'CHUNK_BARS'],
      globals: { __ncSeriesGap: seriesGap, isDataUnavailableError, isVariableDurationTimeframe },
      timers: null,
    });
    assert.equal(vm.runInContext('typeof ncGap + typeof ncSeriesKeyOf + typeof ncKeepIncomingEra', context), 'functionfunctionfunction', 'replayLoadMore sees the guard helpers');
    assert.equal(vm.runInContext('globalThis.__ncSeriesGap', context), seriesGap, 'the hook is the vm global of the method context');
  });

  // A fake EngineOrchestrator on the FXCM chart market of series `s` with the compiled methods.
  function controller(s, raw, queue, loader) {
    const ctrl = createFakeReplayController({
      market: { symbol: `FXCM:${s.symbol}`, timeframe: s.tf, bars: raw.length },
      rawBars: raw.map(b => ({ ...b })),
      replayQueue: queue ? queue.map(b => ({ ...b })) : null,
      loadRange: loader,
    });
    ctrl.marketUnavailable = (...args) => {
      ctrl.calls.push({ name: 'marketUnavailable', args: args.map(a => String(a)) });
    };
    for (const name of METHODS) Object.defineProperty(ctrl, name, Object.getOwnPropertyDescriptor(methodHolder, name));
    return ctrl;
  }

  // Loaders: 'vps' is today's unfixed VPS (the newest bars at or before `to`, across holes);
  // 'cut' is the Mac engine after its cut (design section 7): a cursor inside a hole gets nothing,
  // any other cursor gets only the era it falls in.
  function loaderOf(kind, s, eras) {
    if (kind === 'vps') {
      return (market, range) => {
        let rows = s.bars.filter(b => b.time <= range.to);
        if (range.limit != null) rows = rows.slice(-range.limit);
        return rows;
      };
    }
    return (market, range) => {
      let j = -1;
      for (let k = 0; k < eras.length; k++) if (s.bars[eras[k].start].time <= range.to) j = k;
      if (j < 0) return [];
      const e = eras[j];
      if (range.to > s.bars[e.end - 1].time && j < eras.length - 1) return [];
      let rows = s.bars.slice(e.start, e.end).filter(b => b.time <= range.to);
      if (range.limit != null) rows = rows.slice(-range.limit);
      return rows;
    };
  }

  // rawBars: a slice [i0, i1] inside one era E of the series (the chart shows connected bars).
  const arbChart = () =>
    fc.record({
      s: arbGappedSeries(),
      era: arbFrac(),
      f0: arbFrac(),
      f1: arbFrac(),
      kind: fc.constantFrom('vps', 'cut'),
    });
  function chartOf({ s, era, f0, f1 }) {
    const eras = erasOf(s, s.bars);
    const E = eras[pick(eras.length, era)];
    const len = E.end - E.start;
    let i0 = E.start + pick(len, f0);
    let i1 = E.start + pick(len, f1);
    if (i0 > i1) [i0, i1] = [i1, i0];
    return { eras, E, i0, i1, holeBefore: eras.indexOf(E) > 0 };
  }

  test('P4 [M1–M3]: the patched BarStore.merge keeps one era that holds the newest incoming bar', () => {
    let olderDrops = 0;
    let newerDrops = 0;
    fc.assert(
      fc.property(arbGappedSeries(), fc.array(fc.tuple(arbFrac(), arbFrac()), { minLength: 1, maxLength: 6 }), (s, pages) => {
        const key = `fxcm|${s.symbol}|${s.tf}`;
        const store = new BarStore();
        let model = [];
        for (const [fa, fb] of pages) {
          const n = s.bars.length;
          let a = pick(n, fa);
          let b = pick(n, fb);
          if (a > b) [a, b] = [b, a];
          const page = s.bars.slice(a, b + 1).map(x => ({ ...x }));
          const byTime = new Map(model.map(x => [x.time, x]));
          for (const x of page) byTime.set(x.time, x);
          const union = [...byTime.values()].sort((x, y) => x.time - y.time);
          const newestIn = page.at(-1).time;
          const era = erasOf(s, union).find(e => union[e.start].time <= newestIn && newestIn <= union[e.end - 1].time);
          const expected = union.slice(era.start, era.end);
          const olderDropped = era.start > 0;
          if (olderDropped) olderDrops++;
          if (era.end < union.length) newerDrops++;

          const result = plain(store.merge(key, page));
          // [M1] one era: no hole between adjacent bars of the merged result.
          assert.equal(firstHole(s, result), -1, `merge(${span(page)}) returns ${holeMsg(s, result)}`);
          // [M2] the era contains the newest incoming bar.
          assert.ok(result.some(x => x.time === newestIn), `merge(${span(page)}) keeps the newest incoming bar ${iso(newestIn)}`);
          // [M1, M2] it is that bar's whole era of the merged set, and the store holds exactly it.
          assert.deepEqual(result, plain(expected), `merge(${span(page)}) returns the era ${span(expected)}`);
          assert.deepEqual(plain(store.get(key)), plain(expected), 'the store holds the returned era');
          // [M3] coveredFrom is reset to the kept era's first bar when an older era was dropped.
          if (olderDropped) assert.equal(store.coveredFromOf(key), expected[0].time, `coveredFrom after dropping ${span(union.slice(0, era.start))}`);
          // The callers (CachingDataFeed) mark coverage after each merge.
          store.markCovered(key, page[0].time);
          model = expected;
        }
      }),
      { numRuns: NUM_RUNS },
    );
    assert.ok(olderDrops > 0 && newerDrops > 0, `the generator drops older (${olderDrops}) and newer (${newerDrops}) eras`);
  });

  test('P4 [J1–J3]: the patched backfillHistory joins only the connected era and stops at the hole', async () => {
    let stops = 0;
    let cuts = 0;
    await fc.assert(
      fc.asyncProperty(arbChart(), fc.integer({ min: 1, max: 120 }), async (g, extra) => {
        const { s, kind } = g;
        const { eras, E, i0, i1, holeBefore } = chartOf(g);
        const raw = s.bars.slice(i0, i1 + 1);
        const requested = raw.length + extra;
        const ctrl = controller(s, raw, null, loaderOf(kind, s, eras));
        const rawBefore = plain(ctrl.rawBars);
        await ctrl.backfillHistory(ctrl.generation, requested);

        const sets = ctrl.callsOf('setBarSeries');
        for (const [bars, opts] of sets) {
          // [J1] no setBarSeries call with a holed series.
          assert.equal(firstHole(s, bars), -1, `setBarSeries receives ${holeMsg(s, bars)}`);
          // [J3] every join keeps the viewport.
          assert.equal(opts?.preserveView, true, 'setBarSeries keeps the viewport');
        }
        assert.equal(ctrl.callsOf('notifySessionsBars').length, sets.length, 'one sessions notice per join, none on a stop');
        // [J2] the backfill ends with the connected bars of era E back to its first bar (or the
        // requested depth), and history is complete: genesis when it stopped short of the depth.
        const avail = s.bars.slice(E.start, i1 + 1);
        const expected = avail.slice(-Math.min(requested, avail.length));
        assert.deepEqual(plain(ctrl.rawBars), plain(expected), `rawBars after the backfill (${kind} loader, loads ${JSON.stringify(ctrl.feed.loadRange.calls.map(c => iso(c.range.to)))})`);
        const done = ctrl.callsOf('completeHistory');
        assert.deepEqual(done.map(a => a[0]), [ctrl.rawBars.length >= requested ? 'depth' : 'genesis'], 'history completes once');
        if (holeBefore && expected.length < requested) cuts++;
        // [J3] a stop at the hole with nothing to join changes nothing.
        if (i0 === E.start) {
          if (holeBefore) stops++;
          assert.equal(sets.length, 0, 'no setBarSeries at a stop');
          assert.equal(ctrl.callsOf('notifySessionsBars').length, 0, 'no notifySessionsBars at a stop');
          assert.deepEqual(plain(ctrl.rawBars), rawBefore, 'rawBars unchanged at a stop');
        }
      }),
      { numRuns: NUM_RUNS },
    );
    assert.ok(stops > 0 && cuts > 0, `the generator reaches stops at a hole (${stops}) and joins cut at a hole (${cuts})`);
  });

  test('P4 [J1–J3]: the patched replayLoadMore joins only the connected era and reports genesis at the hole', async () => {
    let stops = 0;
    await fc.assert(
      fc.asyncProperty(arbChart(), fc.integer({ min: 1, max: 4000 }), arbFrac(), async (g, additional, fq) => {
        const { s, kind } = g;
        const { eras, E, i0, i1, holeBefore } = chartOf(g);
        const raw = s.bars.slice(i0, i1 + 1);
        const queue = s.bars.slice(i1 + 1, i1 + 1 + Math.floor((fq / 1000) * (E.end - i1 - 1)));
        const ctrl = controller(s, raw, queue, loaderOf(kind, s, eras));
        const queueBefore = plain(ctrl.replayQueue);
        const results = [];
        for (let c = 0; c < 20; c++) {
          const setsBefore = ctrl.callsOf('setBarSeries').length;
          const notesBefore = ctrl.callsOf('notifySessionsBars').length;
          const rawBefore = plain(ctrl.rawBars);
          const res = plain(await ctrl.replayLoadMore(additional));
          results.push(res);
          if (res.added === 0) {
            // [J3] a call that adds nothing (the stop at the hole) changes nothing.
            if (res.genesis && holeBefore) stops++;
            assert.equal(ctrl.callsOf('setBarSeries').length, setsBefore, 'no setBarSeries at a stop');
            assert.equal(ctrl.callsOf('notifySessionsBars').length, notesBefore, 'no notifySessionsBars at a stop');
            assert.deepEqual(plain(ctrl.rawBars), rawBefore, 'rawBars unchanged at a stop');
          }
          if (res.genesis || res.added === 0) break;
        }
        for (const [bars, opts] of ctrl.callsOf('setBarSeries')) {
          // [J1] no setBarSeries call with a holed series.
          assert.equal(firstHole(s, bars), -1, `setBarSeries receives ${holeMsg(s, bars)}`);
          // [J3] every join keeps the viewport.
          assert.equal(opts?.preserveView, true, 'setBarSeries keeps the viewport');
        }
        assert.equal(ctrl.callsOf('notifySessionsBars').length, ctrl.callsOf('setBarSeries').length, 'one sessions notice per join');
        // [J1] the Replay queue is untouched and the tape (rawBars + queue) has no hole.
        assert.deepEqual(plain(ctrl.replayQueue), queueBefore, 'replayLoadMore leaves the queue alone');
        const tape = [...ctrl.rawBars, ...ctrl.replayQueue];
        assert.equal(firstHole(s, tape), -1, `the Replay tape holds ${holeMsg(s, tape)}`);
        // [J2] history is complete for the series (genesis) with era E loaded back to its first bar.
        assert.equal(results.at(-1).genesis, true, `the last replayLoadMore result reports genesis: ${JSON.stringify(results)}`);
        assert.deepEqual(plain(ctrl.rawBars), plain(s.bars.slice(E.start, i1 + 1)), `rawBars after replayLoadMore (${kind} loader)`);
      }),
      { numRuns: NUM_RUNS },
    );
    assert.ok(stops > 0, `the generator reaches stops at a hole (${stops})`);
  });

  test('P4 [J1–J3]: the patched mergeHistoryIntoReplay joins either side only up to the first hole', () => {
    let olderCut = 0;
    let newerCut = 0;
    let stops = 0;
    fc.assert(
      fc.property(arbChart(), arbFrac(), arbFrac(), arbFrac(), (g, fq, fi, fj) => {
        const { s } = g;
        const { E, i0, i1 } = chartOf(g);
        const n = s.bars.length;
        const tailEnd = i1 + 1 + Math.floor((fq / 1000) * (E.end - i1 - 1));
        const raw = s.bars.slice(i0, i1 + 1);
        const queue = s.bars.slice(i1 + 1, tailEnd);
        // The incoming bars: one page from the provider that reaches back before the revealed head
        // and forward past the queue tail, possibly across holes on either side.
        const i = pick(i0 + 1, fi);
        const j = tailEnd + pick(n - tailEnd + 1, fj);
        const incoming = s.bars.slice(i, j).map(b => ({ ...b }));
        const ctrl = controller(s, raw, queue, null);
        const rawBefore = plain(ctrl.rawBars);
        ctrl.mergeHistoryIntoReplay(incoming);

        const olderFrom = Math.max(i, E.start);
        const newerTo = Math.min(j, E.end);
        if (i < E.start) olderCut++;
        if (j > E.end) newerCut++;
        const sets = ctrl.callsOf('setBarSeries');
        for (const [bars, opts] of sets) {
          // [J1] no setBarSeries call with a holed series.
          assert.equal(firstHole(s, bars), -1, `setBarSeries receives ${holeMsg(s, bars)}`);
          // [J3] the join keeps the viewport.
          assert.equal(opts?.preserveView, true, 'setBarSeries keeps the viewport');
        }
        assert.equal(ctrl.callsOf('notifySessionsBars').length, sets.length, 'one sessions notice per join');
        // [J1] nothing across a hole is pushed to the queue: the tape has no hole.
        const tape = [...ctrl.rawBars, ...ctrl.replayQueue];
        assert.equal(firstHole(s, tape), -1, `the Replay tape holds ${holeMsg(s, tape)}`);
        // [J2] each side stops at its first hole: exactly the connected bars of era E are joined.
        assert.deepEqual(plain(ctrl.replayQueue), plain([...queue, ...s.bars.slice(tailEnd, newerTo)]), 'the queue gains only the connected newer bars');
        assert.deepEqual(plain(ctrl.rawBars), plain(s.bars.slice(olderFrom, i1 + 1)), 'rawBars gain only the connected older bars');
        // [J3] with no connected older bar to join, nothing is set and rawBars stay unchanged.
        if (olderFrom === i0) {
          if (i < E.start) stops++;
          assert.equal(sets.length, 0, 'no setBarSeries at a stop');
          assert.equal(ctrl.callsOf('notifySessionsBars').length, 0, 'no notifySessionsBars at a stop');
          assert.deepEqual(plain(ctrl.rawBars), rawBefore, 'rawBars unchanged at a stop');
        }
      }),
      { numRuns: NUM_RUNS },
    );
    assert.ok(olderCut > 0 && newerCut > 0 && stops > 0, `the generator cuts older (${olderCut}) and newer (${newerCut}) sides and stops at a hole (${stops})`);
  });

  test('P4: the hook was consulted and answered hole for the generated FXCM series', () => {
    assert.ok(hookStats.calls > 0 && hookStats.holes > 0, `hook calls ${JSON.stringify(hookStats)}`);
    assert.equal(hookStats.other, 0, 'only fxcm| keys reach the hook');
  });
});
