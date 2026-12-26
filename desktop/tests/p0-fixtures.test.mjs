// Self-test for desktop/tests/helpers/p0-fixtures.mjs (task 1.5 of
// .kiro/specs/p0-history-gaps-replay-sync). It checks that the synthetic bars line up with the
// production FXCM bucketing in desktop/fxcm/canonical-bars.mjs, that closure shapes produce the
// gaps they claim, that the era fixtures have the stated ranges, prices and counts, that isEraJump
// flips just above 30 calendar days and that the arbitraries stay inside their ranges.
//
// No test reads azure.key or a real snapshot file, or opens a network connection. The one disk
// write is the back-11 snapshot into a fresh temporary directory, read back through history-store.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import * as cb from '../fxcm/canonical-bars.mjs';
import { historyStore } from '../fxcm/history-store.mjs';
import {
  BTCUSD_WEEKEND_GAP,
  CLOSURE_RANGE,
  CLOSURE_SHAPES,
  CUSTOM_TFS,
  DAY_MS,
  ERA_FIXTURES,
  FIXTURE_NOW,
  FIXTURE_SYMBOLS,
  GRID_TFS,
  HOLE_RANGES,
  HOUR_MS,
  LUNAR_NEW_YEAR,
  MINUTE_MS,
  NUM_RUNS,
  SUSPECT_RANGES,
  SYMBOL_SPECS,
  arbClosureShape,
  arbClosureUnits,
  arbGappedSeries,
  arbHoleUnits,
  arbOptionalSuspect,
  arbSuspectUnits,
  back11Snapshot,
  barTimes,
  closureSeries,
  closureShape,
  dateOf,
  dayOf,
  easterSunday,
  eraFixture,
  eraJumps,
  expectedGapClass,
  gapUnitOf,
  iso,
  isoDate,
  isEraJump,
  isSessionDay,
  makeBars,
  nyOffsetMs,
  refMissingUnits,
  sessionWindow,
  tfFamily,
  tfMinutes,
  tradingDayOf,
  tradingDayStartMs,
  tradingMonthOf,
  tradingMonthStartMs,
  tradingWeekOf,
  tradingWeekStartMs,
} from './helpers/p0-fixtures.mjs';

const runs = { numRuns: NUM_RUNS };

function assertBarShape(bars, where) {
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const at = `${where} bar ${i} ${iso(b.time)}`;
    assert.ok(Number.isSafeInteger(b.time), `${at}: integer time`);
    if (i) assert.ok(b.time > bars[i - 1].time, `${at}: times strictly increase`);
    assert.ok([b.open, b.high, b.low, b.close, b.volume].every(Number.isFinite), `${at}: finite OHLCV`);
    assert.ok(b.low > 0 && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close), `${at}: valid OHLC`);
    assert.ok(b.volume >= 1, `${at}: official volume`);
  }
}

// A US DST change happens inside this trading day (only crypto CFDs trade on those weekend days).
const isDstChangeDay = day => nyOffsetMs(tradingDayStartMs(day)) !== nyOffsetMs(tradingDayStartMs(day + 1));

// Checks one bar time against the production grid and the fixture's own session model.
function assertOnGrid(t, { symbol, tf, anchor = 'utc' }, where) {
  const fam = tfFamily(tf, anchor);
  const step = tfMinutes(tf) * MINUTE_MS;
  const at = `${where} ${symbol} ${tf}${anchor === 'ny' ? ' (ny)' : ''} ${iso(t)}`;
  if (fam === 'utc' || !CUSTOM_TFS.includes(String(tf))) {
    // Native timeframes and UTC-anchored custom minutes: the production bucket start.
    assert.equal(iso(cb.fxcmBucketTime(t, tf)), iso(t), `${at}: fxcmBucketTime maps the bar to itself`);
  }
  if (fam === 'ny') {
    const day = tradingDayOf(t);
    assert.equal((t - tradingDayStartMs(day)) % step, 0, `${at}: whole steps after the 17:00 New York day start`);
    if (CUSTOM_TFS.includes(String(tf)) && !isDstChangeDay(day)) {
      // The fallback grid of customBucketTime in desktop/macos/fxcm-provider.js.
      assert.equal((cb.nyTradingMs(t) % DAY_MS) % step, 0, `${at}: on the WebView custom-bucket fallback grid`);
    }
  }
  if (fam === 'utc' || fam === 'ny') {
    // The bucket overlaps an open session (a UTC bucket can start in the previous trading day).
    const day = tradingDayOf(t);
    const open = [day, day + 1].some(d => {
      if (!isSessionDay(d, symbol)) return false;
      const [ws, we] = sessionWindow(d, symbol);
      return t < we && t + step > ws;
    });
    assert.ok(open, `${at}: bucket overlaps an open ${symbol} session`);
  } else {
    const day = tradingDayOf(t);
    if (fam === 'D') {
      assert.ok(isSessionDay(day, symbol), `${at}: D bar on a session day`);
      assert.equal(t, tradingDayStartMs(day), `${at}: D bar at the trading-day start`);
    } else if (fam === 'W') {
      assert.equal(t, tradingWeekStartMs(tradingWeekOf(day)), `${at}: W bar at the week start`);
    } else {
      assert.equal(t, tradingMonthStartMs(tradingMonthOf(day)), `${at}: M bar at the month start`);
    }
  }
}

describe('p0-fixtures', () => {
  describe('calendar and grid', () => {
    test('the symbol catalog agrees with the production crypto and equity patterns', () => {
      for (const [symbol, sp] of Object.entries(SYMBOL_SPECS)) {
        assert.equal(sp.cls === 'crypto', cb.isCryptoSymbol(symbol), `${symbol}: crypto class`);
        assert.equal(sp.cls === 'equity', cb.isEquitySymbol(symbol), `${symbol}: equity class`);
      }
      for (const s of FIXTURE_SYMBOLS) assert.ok(Object.hasOwn(SYMBOL_SPECS, s), `${s} is in the catalog`);
    });

    test('the independent New York calendar matches canonical-bars (property)', () => {
      const anyMs = fc.integer({ min: Date.UTC(1999, 0, 1), max: Date.UTC(2036, 11, 31) });
      fc.assert(
        fc.property(anyMs, ms => {
          const day = tradingDayOf(ms);
          assert.equal(day, cb.nyTradingDayIndex(ms), `${iso(ms)}: trading day`);
          assert.equal(iso(tradingDayStartMs(day)), iso(cb.nyTradingDayStartMs(day)), `${iso(ms)}: day start`);
          assert.equal(tradingWeekOf(day), cb.nyTradingWeekIndex(ms), `${iso(ms)}: week`);
          assert.equal(iso(tradingWeekStartMs(tradingWeekOf(day))), iso(cb.nyTradingWeekStartMs(cb.nyTradingWeekIndex(ms))), `${iso(ms)}: week start`);
          assert.equal(tradingMonthOf(day), cb.nyTradingMonthIndex(ms), `${iso(ms)}: month`);
        }),
        runs,
      );
    });

    // Windows that contain the US DST change of Sun 8 Mar 2026 (W: both changes of the 2025/26 winter).
    const WINDOWS = { D: ['2026-02-01', '2026-04-30'], W: ['2025-09-01', '2026-04-30'], M: ['2024-01-01', '2026-12-31'] };
    for (const symbol of FIXTURE_SYMBOLS) {
      test(`${symbol} bars land on the FXCM grid on every timeframe across a DST change`, () => {
        for (const tf of GRID_TFS) {
          const [from, to] = WINDOWS[tf] ?? ['2026-03-04', '2026-03-11'];
          for (const anchor of CUSTOM_TFS.includes(tf) ? ['utc', 'ny'] : ['utc']) {
            const bars = makeBars({ symbol, tf, from, to, anchor });
            assert.ok(bars.length > 0, `${symbol} ${tf}: bars generated`);
            assertBarShape(bars, `${symbol} ${tf}`);
            for (const b of bars) assertOnGrid(b.time, { symbol, tf, anchor }, 'window');
          }
        }
      });
    }

    test('session hours, the 17:00 break and DST shifts match the FXCM calendar', () => {
      const first = (symbol, tf, from, opts = {}) => barTimes({ symbol, tf, from, count: 1, ...opts })[0];
      const dayBars = (symbol, tf, date, opts = {}) => {
        const d = dayOf(date);
        return barTimes({ symbol, tf, from: tradingDayStartMs(d), to: tradingDayStartMs(d + 1), ...opts });
      };
      // XAUUSD opens Sunday 18:00 New York: 23:00 UTC in winter, 22:00 UTC after the DST change.
      assert.equal(iso(first('XAUUSD', '60', Date.UTC(2026, 2, 1))), iso(Date.UTC(2026, 2, 1, 23)));
      assert.equal(iso(first('XAUUSD', '60', Date.UTC(2026, 2, 7))), iso(Date.UTC(2026, 2, 8, 22)));
      // 4H on the New York grid: Sunday 22:00 UTC (winter) and 21:00 UTC (summer); Friday's last at 18:00 / 17:00.
      assert.equal(iso(first('XAUUSD', '240', Date.UTC(2026, 2, 1))), iso(Date.UTC(2026, 2, 1, 22)));
      assert.equal(iso(first('XAUUSD', '240', Date.UTC(2026, 2, 7))), iso(Date.UTC(2026, 2, 8, 21)));
      assert.equal(iso(dayBars('XAUUSD', '240', '2026-03-06').at(-1)), iso(Date.UTC(2026, 2, 6, 18)));
      assert.equal(iso(dayBars('XAUUSD', '240', '2026-03-13').at(-1)), iso(Date.UTC(2026, 2, 13, 17)));
      // XAUUSD 15m: 92 bars per trading day and none in the 17:00–18:00 New York break (21:00–22:00 UTC, EDT).
      const xau = dayBars('XAUUSD', '15', '2026-03-10');
      assert.equal(xau.length, 92);
      assert.equal(iso(xau[0]), iso(Date.UTC(2026, 2, 9, 22)));
      assert.equal(iso(xau.at(-1)), iso(Date.UTC(2026, 2, 10, 20, 45)));
      // EURUSD 1m: 17:05 to 17:00 New York, 1,435 bars, nothing in 17:00–17:04.
      const eur = dayBars('EURUSD', '1', '2026-03-10');
      assert.equal(eur.length, 1435);
      assert.equal(iso(eur[0]), iso(Date.UTC(2026, 2, 9, 21, 5)));
      assert.equal(iso(eur.at(-1)), iso(Date.UTC(2026, 2, 10, 20, 59)));
      // AAPL.US 15m: 09:30 to 16:00 New York, 26 bars.
      const aapl = dayBars('AAPL.US', '15', '2026-03-10');
      assert.equal(aapl.length, 26);
      assert.equal(iso(aapl[0]), iso(Date.UTC(2026, 2, 10, 13, 30)));
      assert.equal(iso(aapl.at(-1)), iso(Date.UTC(2026, 2, 10, 19, 45)));
      // BTCUSD trades the whole Saturday; FX does not.
      assert.equal(dayBars('BTCUSD', '60', '2026-03-14').length, 24);
      assert.equal(dayBars('EURUSD', '60', '2026-03-14').length, 0);
      // Jan 1 and Dec 25 are closed for non-crypto symbols unless holidays: false.
      assert.equal(dayBars('EURUSD', '60', '2025-12-25').length, 0);
      assert.equal(dayBars('EURUSD', '60', '2025-12-25', { holidays: false }).length, 24);
      assert.equal(dayBars('BTCUSD', '60', '2025-12-25').length, 24);
      // D, W and M on the New York session calendar.
      const d = barTimes({ symbol: 'XAUUSD', tf: 'D', from: '2026-03-01', to: '2026-03-14' }).map(iso);
      assert.deepEqual(d, [
        ...[1, 2, 3, 4, 5].map(n => iso(Date.UTC(2026, 2, n, 22))),
        ...[8, 9, 10, 11, 12].map(n => iso(Date.UTC(2026, 2, n, 21))),
      ]);
      assert.equal(iso(first('XAUUSD', 'W', Date.UTC(2026, 2, 7))), iso(Date.UTC(2026, 2, 7, 22)));
      assert.equal(iso(first('XAUUSD', 'M', Date.UTC(2026, 1, 15))), iso(Date.UTC(2026, 1, 28, 22)));
      // Custom 180 at the Sunday 18:00 EST open (23:00 UTC): the New York anchor's bucket starts at
      // 17:00 New York (22:00 UTC); the UTC-grid bucket starts at 21:00 UTC, inside Sunday's
      // trading day, because 22:00 UTC is not a multiple of 3 hours.
      assert.equal(iso(first('XAUUSD', '180', Date.UTC(2026, 2, 1), { anchor: 'ny' })), iso(Date.UTC(2026, 2, 1, 22)));
      assert.equal(iso(first('XAUUSD', '180', Date.UTC(2026, 2, 1), { anchor: 'utc' })), iso(Date.UTC(2026, 2, 1, 21)));
      assert.equal(dateOf(tradingDayOf(Date.UTC(2026, 2, 1, 21))), '2026-03-01');
      assert.equal(dayBars('XAUUSD', '180', '2026-03-10', { anchor: 'ny' }).length, 8);
    });

    test('from+to, from+count and to+count select the same bars', () => {
      const all = barTimes({ symbol: 'USOIL', tf: '30', from: '2026-03-02', to: '2026-03-13' });
      assert.deepEqual(barTimes({ symbol: 'USOIL', tf: '30', from: '2026-03-02', count: 50 }), all.slice(0, 50));
      assert.deepEqual(barTimes({ symbol: 'USOIL', tf: '30', to: '2026-03-13', count: 50 }), all.slice(-50));
      assert.throws(() => barTimes({ symbol: 'USOIL', tf: '30', from: '2026-03-02', to: '2026-03-13', count: 5 }));
    });
  });

  describe('closure shapes', () => {
    function assertClosure(series, where) {
      const { shape, symbol, tf, bars, prev, next, index } = series;
      assertBarShape(bars, where);
      assert.equal(bars[index], next, `${where}: index points at next`);
      assert.equal(bars[index - 1], prev, `${where}: prev precedes next`);
      assert.equal(dateOf(tradingDayOf(prev.time)), shape.beforeDate, `${where}: prev on the day before the closure`);
      assert.equal(dateOf(tradingDayOf(next.time)), shape.afterDate, `${where}: next on the day after the closure`);
      for (const b of bars) {
        const day = tradingDayOf(b.time);
        assert.ok(!shape.closed.some(([lo, hi]) => day >= lo && day <= hi), `${where}: no bar inside the closure (${iso(b.time)})`);
      }
      const missing = refMissingUnits(prev.time, next.time, tf, symbol);
      assert.equal(missing, shape.missingTradingDays, `${where}: missing trading days between ${iso(prev.time)} and ${iso(next.time)}`);
      assert.equal(expectedGapClass(tf, missing), shape.cls, `${where}: D1 class`);
      assert.ok(missing <= 4 && shape.cls !== 'hole', `${where}: a scheduled closure is never a hole`);
    }

    const CLAIMS = {
      weekend: 0,
      'daily-break': 0,
      'new-year': 0,
      christmas: 0,
      easter: 2,
      'christmas-3day': 2,
      'lunar-new-year': 3,
      'sept-2001': 4,
      'crypto-weekend': 2,
      'equity-overnight': 0,
    };
    for (const name of CLOSURE_SHAPES) {
      test(`${name} (defaults) produces the gap it claims on 15m and D`, () => {
        const shape = closureShape(name);
        assert.equal(shape.missingTradingDays, CLAIMS[name], `${name}: claimed missing trading days`);
        for (const tf of ['15', 'D']) assertClosure(closureSeries(shape, { tf }), `${name} ${tf}`);
      });
    }

    test('closure gaps have the expected clock times and prices', () => {
      const gapMs = (name, params, tf) => {
        const s = closureSeries(closureShape(name, params), { tf });
        return s.next.time - s.prev.time;
      };
      // 16:45 → 18:00 New York for XAUUSD, 16:59 → 17:05 for EURUSD.
      assert.equal(gapMs('daily-break', {}, '15'), 75 * MINUTE_MS);
      assert.equal(gapMs('daily-break', { symbol: 'EURUSD' }, '1'), 6 * MINUTE_MS);
      // 15:45 → 09:30 New York for an equity CFD.
      assert.equal(gapMs('equity-overnight', {}, '15'), 17 * HOUR_MS + 45 * MINUTE_MS);
      // Fri 6 Mar 2026 16:45 EST → Sun 8 Mar 17:00 EDT bucket (session opens 17:05 EDT).
      const wk = closureSeries(closureShape('weekend'), { tf: '15' });
      assert.equal(iso(wk.prev.time), iso(Date.UTC(2026, 2, 6, 21, 45)));
      assert.equal(iso(wk.next.time), iso(Date.UTC(2026, 2, 8, 21)));
      const btc = closureSeries(closureShape('crypto-weekend'), { tf: '60' });
      assert.equal(btc.prev.close, BTCUSD_WEEKEND_GAP.beforeClose);
      assert.equal(btc.next.open, BTCUSD_WEEKEND_GAP.afterOpen);
      assert.equal(closureShape('crypto-weekend', { days: 'sat' }).missingTradingDays, 1);
      assert.equal(closureShape('lunar-new-year', { year: 2025, days: 4 }).missingTradingDays, 4);
      assert.deepEqual(closureShape('lunar-new-year', { year: 2025, days: 4 }).closedDates, [['2025-01-29', '2025-02-03']]);
      assert.deepEqual(closureShape('sept-2001').closedDates, [['2001-09-11', '2001-09-14']]);
      assert.throws(() => closureShape('weekend', { symbol: 'BTCUSD' }));
      assert.throws(() => closureShape('christmas-3day', { year: 2026 }));
    });

    test('arbitrary closure shapes produce the gaps they claim (property)', () => {
      fc.assert(
        fc.property(arbClosureShape(), fc.constantFrom('1', '15', '60', '240', 'D'), (shape, tf) => {
          assertClosure(closureSeries(shape, { tf, barsEachSide: 3 }), `${shape.name} ${shape.symbol} ${shape.label} ${tf}`);
        }),
        runs,
      );
    });

    test('Easter and Lunar New Year dates are right', () => {
      const easter = { 2001: '2001-04-15', 2008: '2008-03-23', 2009: '2009-04-12', 2011: '2011-04-24', 2019: '2019-04-21', 2024: '2024-03-31', 2025: '2025-04-20', 2026: '2026-04-05' };
      for (const [y, date] of Object.entries(easter)) assert.equal(dateOf(easterSunday(Number(y))), date, `Easter ${y}`);
      const chinese = new Intl.DateTimeFormat('en-US-u-ca-chinese', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' });
      const md = ms => {
        const parts = chinese.formatToParts(new Date(ms));
        return `${parts.find(p => p.type === 'month')?.value}/${parts.find(p => p.type === 'day')?.value}`;
      };
      if (chinese.resolvedOptions().calendar !== 'chinese') return;
      // ICU's astronomical approximation is one day off where the new moon falls within minutes of
      // midnight in Beijing (published: 2027-02-06 and 2030-02-03; ICU: Feb 7 and Feb 2).
      const ICU_NEAR_MIDNIGHT = new Set([2027, 2030]);
      for (const [y, date] of Object.entries(LUNAR_NEW_YEAR)) {
        const noon = dayOf(date) * DAY_MS + 4 * HOUR_MS; // 12:00 in Shanghai
        if (ICU_NEAR_MIDNIGHT.has(Number(y))) {
          assert.ok([noon - DAY_MS, noon, noon + DAY_MS].some(t => md(t) === '1/1'), `Lunar New Year ${y} within a day of ${date}`);
          continue;
        }
        assert.equal(md(noon), '1/1', `Lunar New Year ${y} on ${date}`);
        assert.notEqual(md(noon - DAY_MS), '1/1', `Lunar New Year ${y} starts on ${date}`);
      }
    });
  });

  describe('era fixtures', () => {
    // Expected counts, by hand from the session model (UTC calendar dates, inclusive):
    //   XAUUSD 15m 2024-08-27..2024-10-02 (EDT): 27 weekdays x 84 bars (00:00–21:00 UTC) + 27 Sun–Thu
    //     evenings x 8 bars (22:00–24:00 UTC) = 2,484.
    //   XAUUSD 15m 2026-10-19..16:30 UTC 2026-12-22: 46 full trading days x 92 - 8 (Sunday 18 Oct
    //     evening) + 70 (Mon 21 Dec 23:00 UTC .. Tue 22 Dec 16:15 UTC) = 4,294.
    //   USOIL 15m 2020-02-10..2020-03-17 (DST on 8 Mar): 20 EST weekdays x 88 + 7 EDT weekdays x 84
    //     + 19 EST evenings x 4 + 8 EDT evenings x 8 = 2,488.
    //   USOIL 15m 2026-08-03..2026-08-31: 21 x 84 + 21 x 8 = 1,932.
    //   XAUUSD 2H 2009-02-24..2009-09-09: 9 EST weekdays x 11 + 8 EST evenings x 1 + 133 EDT weekdays
    //     x 10 + 134 EDT evenings x 2 = 1,705; 2026-03-16..2026-03-18: 3 x 10 + 3 x 2 = 36.
    const EXPECT = {
      'xauusd-15m': {
        dates: [['2024-08-27', '2024-10-02'], ['2026-10-19', '2026-12-22']],
        counts: [2484, 4294],
        prices: [[2508, 2647], [4100, 3609]],
        missing: [500, 540], // design.md: about 520 trading days
      },
      'usoil-15m': {
        dates: [['2020-02-10', '2020-03-17'], ['2026-08-03', '2026-08-31']],
        counts: [2488, 1932],
        prices: [[40, 40], [82, 82]],
        missing: [1500, 1700], // about 6 years
      },
      'xauusd-2h-back-11': {
        dates: [['2009-02-24', '2009-09-09'], ['2026-03-16', '2026-03-18']],
        counts: [1705, 36],
        prices: [[960, 991.2], [5004.68, 5010]],
        missing: [4200, 4350], // about 16.5 years
      },
    };
    const near = (value, target, tol, msg) => assert.ok(Math.abs(value - target) <= target * tol, `${msg}: ${value} is within ${tol * 100}% of ${target}`);

    for (const name of Object.keys(ERA_FIXTURES)) {
      test(`${name} has the stated date ranges, prices, counts and one era jump`, () => {
        const f = eraFixture(name);
        const exp = EXPECT[name];
        assert.equal(f.key, `${f.symbol}|${f.tf}`);
        f.eras.forEach((e, i) => {
          const where = `${name} era ${i}`;
          assertBarShape(e.bars, where);
          for (const b of e.bars) assertOnGrid(b.time, { symbol: f.symbol, tf: f.tf }, where);
          assert.deepEqual([isoDate(e.first.time), isoDate(e.last.time)], exp.dates[i], `${where}: first and last UTC dates`);
          assert.equal(e.count, exp.counts[i], `${where}: bar count`);
          near(e.first.open, exp.prices[i][0], 0.005, `${where}: first open`);
          near(e.last.close, exp.prices[i][1], 0.005, `${where}: last close`);
          for (const b of e.bars) {
            assert.ok(b.low >= Math.min(...exp.prices[i]) * 0.99 && b.high <= Math.max(...exp.prices[i]) * 1.01, `${where}: ${iso(b.time)} inside the era's price band`);
            assert.ok(b.time < FIXTURE_NOW, `${where}: ${iso(b.time)} starts before FIXTURE_NOW`);
          }
          assert.deepEqual(eraJumps(e.bars), [], `${where}: no era jump inside an era`);
        });
        assert.deepEqual(eraJumps(f.bars), [{ index: f.older.length, prevTime: f.gapFrom, nextTime: f.gapBefore }], `${name}: exactly one era jump`);
        assert.equal(f.cursorInHole, f.gapBefore - 1);
        const missing = refMissingUnits(f.gapFrom, f.gapBefore, f.tf, f.symbol);
        assert.ok(missing >= exp.missing[0] && missing <= exp.missing[1], `${name}: ${missing} missing trading days`);
        assert.equal(expectedGapClass(f.tf, missing), 'hole');
        // Fresh objects per call.
        const again = eraFixture(name);
        assert.notEqual(again.bars[0], f.bars[0]);
        assert.deepEqual(again.bars, f.bars);
      });
    }

    test('the XAUUSD 2H boundary is close 991.2 then open 5004.68', () => {
      const f = eraFixture('xauusd-2h-back-11');
      assert.equal(f.older.at(-1).close, 991.2);
      assert.equal(f.newer[0].open, 5004.68);
    });

    test('back11Snapshot is a valid history-store snapshot', async () => {
      const snap = back11Snapshot({ at: Date.UTC(2026, 2, 18, 22) });
      const f = eraFixture('xauusd-2h-back-11');
      assert.equal(snap.k, 'XAUUSD|120|back');
      assert.ok(snap.rows.length > 0 && snap.rows.length <= 5400, 'within the 5,400-row limit');
      assert.ok(snap.rows.every(b => b.time <= snap.end), 'every row at or before end');
      assert.equal(snap.end, f.bars.at(-1).time + 2 * HOUR_MS - 1);
      const dir = await mkdtemp(path.join(tmpdir(), 'p0-fixtures-'));
      try {
        const store = historyStore(dir);
        const { k, ...data } = snap;
        store.save(k, data);
        let got;
        for (let i = 0; i < 100 && !got; i++) {
          await new Promise(resolve => setTimeout(resolve, 5));
          got = await store.read(k);
        }
        // The store accepts the snapshot. Its newest rows are the newer era both before the fix
        // (whole file served) and after it (on-read cut to the connected suffix).
        assert.ok(got, 'history-store reads the snapshot back');
        assert.equal(got.k, k);
        assert.deepEqual(got.rows.slice(-f.newer.length), f.newer);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe('isEraJump', () => {
    test('flips just above 30 calendar days', () => {
      const t = Date.UTC(2026, 0, 5);
      assert.equal(isEraJump(t, t + 30 * DAY_MS), false);
      assert.equal(isEraJump(t, t + 30 * DAY_MS - 1), false);
      assert.equal(isEraJump(t, t + 30 * DAY_MS + 1), true);
      assert.equal(isEraJump(t + 30 * DAY_MS + 1, t), true);
      assert.equal(isEraJump(t, t), false);
      assert.equal(isEraJump(NaN, t), false);
      assert.equal(isEraJump(t, undefined), false);
    });

    test('is false at or below 30 days and true above (property)', () => {
      const base = fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2030, 0, 1) });
      fc.assert(
        fc.property(base, fc.integer({ min: 0, max: 30 * DAY_MS }), fc.integer({ min: 30 * DAY_MS + 1, max: 9000 * DAY_MS }), (t, short, long) => {
          assert.equal(isEraJump(t, t + short), false);
          assert.equal(isEraJump(t, t + long), true);
        }),
        runs,
      );
    });
  });

  describe('arbitraries', () => {
    test('hole, suspect and closure sizes stay inside their D1 ranges (property)', () => {
      const arb = fc
        .constantFrom(...GRID_TFS)
        .chain(tf => fc.tuple(fc.constant(tf), arbHoleUnits(tf), arbSuspectUnits(tf), arbOptionalSuspect(tf), arbClosureUnits()));
      fc.assert(
        fc.property(arb, ([tf, hole, suspect, maybe, closure]) => {
          const unit = gapUnitOf(tf);
          const inRange = (v, [lo, hi]) => Number.isInteger(v) && v >= lo && v <= hi;
          assert.ok(inRange(hole, HOLE_RANGES[unit]), `${tf}: hole ${hole}`);
          assert.ok(inRange(suspect, SUSPECT_RANGES[unit]), `${tf}: suspect ${suspect}`);
          assert.ok(maybe === null || inRange(maybe, SUSPECT_RANGES[unit]), `${tf}: optional suspect ${maybe}`);
          assert.ok(inRange(closure, CLOSURE_RANGE), `closure ${closure}`);
          assert.equal(expectedGapClass(tf, hole), 'hole');
          assert.equal(expectedGapClass(tf, suspect), 'suspect');
          // One unit below the smallest hole is still suspect (9 days, 1 week, 5 months).
          assert.equal(expectedGapClass(tf, HOLE_RANGES[unit][0] - 1), 'suspect');
        }),
        runs,
      );
      // Stated bounds (bugfix.md "Trading hole", design.md D1).
      assert.deepEqual(HOLE_RANGES, { day: [10, 6000], week: [2, 300], month: [6, 150] });
      assert.deepEqual(SUSPECT_RANGES, { day: [2, 9], week: [1, 1], month: [1, 5] });
      for (const tf of ['1', '15', '240', '45', 'D']) {
        assert.deepEqual([1, 2, 9, 10].map(n => expectedGapClass(tf, n)), ['connected', 'suspect', 'suspect', 'hole']);
      }
      assert.deepEqual([0, 1, 2].map(n => expectedGapClass('W', n)), ['connected', 'suspect', 'hole']);
      assert.deepEqual([0, 1, 5, 6].map(n => expectedGapClass('M', n)), ['connected', 'suspect', 'suspect', 'hole']);
    });

    test('gapped series sit on the grid and every gap has the claimed size (property)', () => {
      fc.assert(
        fc.property(arbGappedSeries(), s => {
          const where = `${s.symbol} ${s.tf} ${s.anchor}`;
          assertBarShape(s.bars, where);
          for (const b of s.bars) assertOnGrid(b.time, s, where);
          assert.equal(s.eras.length, s.gaps.length + 1);
          const gapAt = new Map(s.gaps.map(g => [g.index, g]));
          for (let i = 1; i < s.bars.length; i++) {
            const missing = refMissingUnits(s.bars[i - 1].time, s.bars[i].time, s.tf, s.symbol);
            const g = gapAt.get(i);
            if (!g) {
              assert.equal(missing, 0, `${where}: no missing units between ${iso(s.bars[i - 1].time)} and ${iso(s.bars[i].time)}`);
              continue;
            }
            assert.equal(g.prevTime, s.bars[i - 1].time);
            assert.equal(g.nextTime, s.bars[i].time);
            assert.equal(missing, g.units, `${where}: ${g.kind} of ${g.units} between ${iso(g.prevTime)} and ${iso(g.nextTime)}`);
            assert.equal(g.cls, expectedGapClass(s.tf, g.units));
            if (g.kind === 'hole') assert.equal(g.cls, 'hole');
            if (g.kind === 'suspect') assert.equal(g.cls, 'suspect');
            if (g.kind === 'closure') assert.notEqual(g.cls, 'hole');
            for (const b of s.bars) {
              const day = tradingDayOf(b.time);
              assert.ok(day < g.closed[0] || day > g.closed[1], `${where}: ${iso(b.time)} outside the closed days`);
            }
          }
        }),
        runs,
      );
    });
  });
});
