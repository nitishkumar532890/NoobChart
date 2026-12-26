// Example tests for the pure bar helpers in desktop/macos/fxcm-provider.js, exposed read-only as
// window.__ncFxcmPure (.kiro/specs/fxcm-candle-sync-lag, design.md section 8 and Properties 5, 6, 8).
// The property tests for Properties 5, 6 and 8 live in fxcm-sync-fix.test.mjs.
//
// The provider runs in the vm harness: no network, no key files, fake timers.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createFxcmHarness, plain } from './helpers/fxcm-harness.mjs';

const M = 60_000;
const T0 = Date.UTC(2026, 11, 22, 18, 20);
const bar = (time, open, high, low, close, volume) => ({ time, open, high, low, close, volume });

describe('fxcm-provider pure helpers', () => {
  let h, pure;
  before(async () => {
    h = await createFxcmHarness({ now: T0 + 30_000 });
    pure = h.pure;
  });

  test('window.__ncFxcmPure is frozen, read-only and survives a second script load', async () => {
    assert.deepEqual(Object.keys(pure).sort(), ['chooseLiveOpen', 'classifyBarGap', 'fxcmPeriodEnd', 'mergeHealedSeries', 'missingTradingUnits', 'patchClosedBars', 'reconcileLiveBar', 'startLiveBar']);
    assert.ok(Object.values(pure).every(fn => typeof fn === 'function'));
    assert.ok(Object.isFrozen(pure));
    const desc = Object.getOwnPropertyDescriptor(h.window, '__ncFxcmPure');
    assert.equal(desc.writable, false);
    assert.equal(desc.configurable, false);
    // Page code cannot replace the object or its functions (strict-mode assignments throw).
    assert.throws(() => { h.window.__ncFxcmPure = {}; });
    assert.throws(() => { pure.startLiveBar = () => null; });
    assert.equal(h.window.__ncFxcmPure, pure);
    assert.equal(typeof pure.startLiveBar(null, 1, 0), 'object');

    // A second load returns at the guard; a reset guard flag must not throw on redefinition.
    const r = await createFxcmHarness({ now: T0 + 30_000 });
    const first = r.pure;
    assert.doesNotThrow(() => vm.runInContext(r.source, r.context));
    r.window.__w2fx = false;
    assert.doesNotThrow(() => vm.runInContext(r.source, r.context));
    assert.equal(r.window.__ncFxcmPure, first);
  });

  test('startLiveBar opens at the previous close and includes the bid', () => {
    const prev = bar(T0, 82.57, 82.6, 82.55, 82.58, 12);
    assert.deepEqual(plain(pure.startLiveBar(prev, 82.62, T0 + M)), bar(T0 + M, 82.58, 82.62, 82.58, 82.62, 0));
    assert.deepEqual(plain(pure.startLiveBar(prev, 82.5, T0 + M)), bar(T0 + M, 82.58, 82.58, 82.5, 82.5, 0));
    // Without a previous bar the bar opens at the bid.
    assert.deepEqual(plain(pure.startLiveBar(null, 82.5, T0 + M)), bar(T0 + M, 82.5, 82.5, 82.5, 82.5, 0));
    assert.equal(pure.startLiveBar(prev, NaN, T0 + M), null);
    assert.deepEqual(plain(prev), bar(T0, 82.57, 82.6, 82.55, 82.58, 12), 'prev is not mutated');
  });

  test('chooseLiveOpen: official server open, else the contiguous official previous close, else the shown open', () => {
    const closedPrev = bar(T0, 82.57, 82.6, 82.55, 82.585, 40);
    const cur = bar(T0 + M, 82.59, 82.6, 82.588, 82.598, 0);
    const provisional = bar(T0 + M, 82.838, 82.838, 82.585, 82.597, 0);
    const official = { ...provisional, open: 82.586, volume: 7 };
    // E6: a provisional server bar 0.3% away does not decide the open.
    assert.equal(pure.chooseLiveOpen(cur, provisional, closedPrev, M), 82.585);
    assert.equal(pure.chooseLiveOpen(cur, official, closedPrev, M), 82.586);
    assert.equal(pure.chooseLiveOpen(cur, null, closedPrev, M), 82.585);
    assert.equal(pure.chooseLiveOpen(cur, provisional, { ...closedPrev, volume: 0 }, M), 82.59, 'provisional previous bar');
    assert.equal(pure.chooseLiveOpen(cur, provisional, { ...closedPrev, time: T0 - 2 * M }, M), 82.59, 'previous bar not contiguous');
    assert.equal(pure.chooseLiveOpen(cur, provisional, { ...closedPrev, time: cur.time }, M), 82.59, 'previous bar not older');
    // Calendar timeframes (step not finite) always connect, for example Friday -> Monday on D.
    assert.equal(pure.chooseLiveOpen(cur, provisional, { ...closedPrev, time: T0 - 3 * 86_400_000 }, Infinity), 82.585);
    // Equity CFDs are never provisional, so the server open wins.
    assert.equal(pure.chooseLiveOpen(cur, provisional, closedPrev, M, { equity: true }), 82.838);
  });

  test('reconcileLiveBar keeps the client close, widens to the server extremes and drops an extreme set only by the old open', () => {
    const closedPrev = bar(T0, 82.57, 82.6, 82.55, 82.585, 40);
    // The client opened at its own bid 82.59, which is also the low.
    const cur = bar(T0 + M, 82.59, 82.6, 82.59, 82.598, 0);
    const provisional = bar(T0 + M, 82.838, 82.838, 82.587, 82.597, 0);
    assert.deepEqual(plain(pure.reconcileLiveBar(cur, provisional, closedPrev, M)), bar(T0 + M, 82.585, 82.838, 82.585, 82.598, 0));
    // An official server bar: its open and volume win.
    const official = { ...provisional, open: 82.586, high: 82.601, low: 82.586, volume: 9 };
    assert.deepEqual(plain(pure.reconcileLiveBar(cur, official, closedPrev, M)), bar(T0 + M, 82.586, 82.601, 82.586, 82.598, 9));
    // The open stays: the client extremes stay too.
    const kept = pure.reconcileLiveBar(cur, provisional, { ...closedPrev, volume: 0 }, M);
    assert.deepEqual(plain(kept), bar(T0 + M, 82.59, 82.838, 82.587, 82.598, 0));
    assert.deepEqual(plain(cur), bar(T0 + M, 82.59, 82.6, 82.59, 82.598, 0), 'cur is not mutated');
  });

  test('patchClosedBars replaces closed bars in place and re-anchors only a provisional successor', () => {
    const bars = [
      bar(T0, 10, 11, 9, 10.5, 30),
      bar(T0 + M, 10.5, 11.2, 10.4, 11, 0),
      bar(T0 + 2 * M, 11.3, 11.4, 11.1, 11.2, 0),
    ];
    const snapshot = structuredClone(bars);
    const patch = bar(T0 + M, 10.5, 11.3, 10.4, 11.1, 25);
    const res = plain(pure.patchClosedBars(bars, [patch]));
    assert.equal(res.changed, true);
    assert.deepEqual(res.bars, [bars[0], patch, bar(T0 + 2 * M, 11.1, 11.4, 11.1, 11.2, 0)]);
    assert.deepEqual(bars, snapshot, 'input is not mutated');

    // An official successor keeps its open.
    const officialNext = bars.slice(0, 2).concat([{ ...bars[2], volume: 4 }]);
    assert.deepEqual(plain(pure.patchClosedBars(officialNext, [patch]).bars).at(-1), officialNext[2]);
    // Equity CFDs are never provisional.
    assert.deepEqual(plain(pure.patchClosedBars(bars, [patch], { equity: true }).bars).at(-1), bars[2]);
    // Patches for the last bar or for unknown times are ignored.
    const ignored = plain(pure.patchClosedBars(bars, [{ ...bars[2], close: 12, volume: 9 }, { ...patch, time: T0 + 30_000 }]));
    assert.deepEqual(ignored, { bars, changed: false });
    // Differences within half a tick are ignored; a volume change is a real change.
    const tiny = { ...bars[0], close: 10.504 };
    assert.equal(pure.patchClosedBars(bars, [tiny], { halfTick: 0.005 }).changed, false);
    assert.equal(pure.patchClosedBars(bars, [{ ...bars[0], volume: 31 }], { halfTick: 0.005 }).changed, true);
  });

  test('mergeHealedSeries keeps connected history and drops a disconnected stale part', () => {
    const minutes = (from, count) => Array.from({ length: count }, (_, i) => bar(T0 + (from + i) * M, 1, 2, 0.5, 1.5, 3));
    const loaded = minutes(0, 10); // 0..9
    const fresh = minutes(6, 8).map(b => ({ ...b, close: 1.6 })); // 6..13 replaces the overlap
    const gapAfter = limit => (a, b) => b - a > limit;

    const joined = plain(pure.mergeHealedSeries(loaded, fresh, gapAfter(5 * M)));
    assert.deepEqual(joined, { bars: loaded.slice(0, 6).concat(fresh), connected: true, needOlderFrom: null });

    const stale = minutes(-30, 10); // ends 21 minutes before fresh[0]
    const cut = plain(pure.mergeHealedSeries(stale, fresh, gapAfter(5 * M)));
    assert.deepEqual(cut, { bars: fresh, connected: false, needOlderFrom: fresh[0].time - 1 });

    // Nothing older than the fresh window: the fresh window is the series.
    assert.deepEqual(plain(pure.mergeHealedSeries(minutes(8, 3), fresh, gapAfter(5 * M))), { bars: fresh, connected: true, needOlderFrom: null });
  });
});
