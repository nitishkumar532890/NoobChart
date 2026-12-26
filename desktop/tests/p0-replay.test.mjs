// Replay property tests for the P0 history-gaps, Replay and sync bugfix
// (.kiro/specs/p0-history-gaps-replay-sync, design.md Properties 6–9 and 15).
// One describe block per property. Properties are added by their tasks in tasks.md:
//   Property 7 (task 11.4): Replay request results never change the provider phase.
//   Property 6 (task 13.4): Replay forward loading retries and stops only on a definite end.
//   Property 8 (task 13.6): Lower-timeframe switch needs connected bars at the cut.
//   Property 9 (task 14.3): Replay cut round trips have zero drift on the FXCM grid.
// Unit tests:
//   Series hooks (task 11.7): __ncSeriesGap, __ncSeriesForwardEnd and __ncSeriesBarEnd (design section 10).
//   Vela endReplay tail reload (task 13.7): needTailReload from the live edge (design section 11).
//   Replay exit (task 14.4): the tv-replay.js atomic exit reloads the live tail exactly when needTail
//   holds and swaps the chart once (design section 12).
//   Replay notices (task 14.6): the chart-runtime.js `replay:forward-stalled` pill (fake DOM, as in
//   mac-runtime.test.mjs) and the chart/replay-bar.js handler (attachWorkspace extracted into vm).
//
// Rules: no test reads a key file or opens a network connection. The WebView FXCM provider runs in
// helpers/fxcm-harness.mjs (vm context, fake clock and timers, mocked native bridge); the harness
// blocks fetch, XMLHttpRequest, WebSocket and EventSource, and each case asserts that none was used.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import fc from 'fast-check';
import { createFxcmHarness, plain } from './helpers/fxcm-harness.mjs';
import {
  DAY_MS,
  FIXTURE_NOW,
  HOUR_MS,
  MINUTE_MS,
  NATIVE_TFS,
  NUM_RUNS,
  barTimes,
  dateOf,
  dayOf,
  expectedGapClass,
  isEraJump,
  iso,
  makeBars,
  priceBars,
  refMissingUnits,
  tradingDayOf,
  tradingDayStartMs,
  tradingMonthOf,
  tradingMonthStartMs,
  tradingWeekOf,
  tradingWeekStartMs,
} from './helpers/p0-fixtures.mjs';
import { bindMethods, createFakeReplayController, extractMethod, locateClass, patchedChunk, readVendoredChunk } from './helpers/vela-patch.mjs';
import { isDataUnavailableError, isVariableDurationTimeframe, timeframeToMs } from '../../node_modules/@luxalgo/vela/dist/chunk-HOHWIPZ6.js';
import { classifyBarGap, fxcmPeriodEnd } from '../fxcm/canonical-bars.mjs';
import * as legacy from './helpers/p0-legacy.mjs';

const roundTo = (x, digits) => Number(x.toFixed(digits));

// --- Property 7: scoped request phases (desktop/macos/fxcm-provider.js notePhase) ---

// Phases a live request (to = 0, anchor 'to') may set on the provider (design Property 7).
const PROVIDER_PHASES = Object.freeze(['unpaired', 'offline', 'keychain-error', 'session-failed', 'launch-failed', 'connecting', 'loading']);
// Request-level and other phases the native bridge can answer with.
const OTHER_PHASES = Object.freeze(['ready', 'timeout', 'invalid', 'rate-limited']);
const KNOWN_PHASES = new Set([...PROVIDER_PHASES, ...OTHER_PHASES]);

// FIXTURE_NOW is Tue 2026-12-22 16:30Z, inside every FXCM session.
const T0 = FIXTURE_NOW;
// The live chart is XAUUSD·FXCM 15m. Requests under test go to timeframes whose memo is empty, so
// every one reaches the native bridge: native 15m (scoped) and 5m (live), custom 10m on the 5m base.
const KINDS = Object.freeze({
  native: Object.freeze({ tf: '15', baseTf: '15', liveTf: '5', liveBaseTf: '5' }),
  custom: Object.freeze({ tf: '10', baseTf: '5', liveTf: '10', liveBaseTf: '5' }),
});
// The poll delay schedule() uses with Math.random = 0.5 (jitter factor 1) when one tick blip meets
// a provider that is not ready and has no fail streak (poll(): `phase!=='ready'?3500`).
const NOT_READY_POLL_MS = 3500;

// The chart cell DOM that status() writes the statusline into (same probe as E8a): `state` is the
// [data-fxcm-status] badge title ('Feed offline', 'Market Closed', ...), or '' without a badge.
function statusProbe(cell) {
  let badge = null;
  const icon = {
    dataset: {},
    style: { setProperty() {}, removeProperty() {} },
    after(el) {
      badge = el;
      el.remove = () => {
        if (badge === el) badge = null;
      };
    },
  };
  const host = { querySelector: sel => (sel === '.vela-sl-market' ? icon : sel === '[data-fxcm-status]' ? badge : null) };
  cell.renderer.wrapper = { closest: sel => (sel === '.vela-cell' ? host : null) };
  return {
    get state() {
      return badge?.title ?? '';
    },
  };
}

// The native answer for a result spec: {phase} or {phase, bars: []}, an object without a phase, or null.
function answerOf(result) {
  if (result.shape === 'null') return null;
  if (result.shape === 'missing') return {};
  return result.withBars ? { phase: result.phase, bars: [] } : { phase: result.phase };
}
const resultPhase = result => (result.shape === 'phase' ? result.phase : undefined);
const describeResult = result => (result.shape === 'phase' ? `{phase: ${JSON.stringify(result.phase)}${result.withBars ? ', bars: []' : ''}}` : result.shape === 'null' ? 'null' : '{}');

// One case: a live XAUUSD·FXCM 15m chart, a ready provider, then one bars request whose native
// answers all carry `result`. Measured before and after the request:
//   - the provider phase (window.__w2fxDebug.fxcm().phase);
//   - the live chart's statusline state;
//   - bar fallback: its gate in maybePollStalledBars is `phase === 'ready'` (`armed`), and after the
//     case a ready poll with a quote 13 s old must still send the fallback bars call {to: '0'};
//   - the next poll delay: the delay poll() schedules for one transient tick blip ({phase:
//     'offline'}), which a ready provider rides out with a 700 ms retry.
async function runPhaseCase({ kind, scoped, range, result }) {
  const k = KINDS[kind];
  const tf = scoped ? k.tf : k.liveTf;
  const baseTf = scoped ? k.baseTf : k.liveBaseTf;
  const rows15 = makeBars({ symbol: 'XAUUSD', tf: '15', to: T0 + 15 * MINUTE_MS, count: 300, seed: 81 });
  const rows5 = makeBars({ symbol: 'XAUUSD', tf: '5', to: T0 + 5 * MINUTE_MS, count: 600, seed: 82 });
  const h = await createFxcmHarness({
    now: T0 + MINUTE_MS,
    random: () => 0.5,
    series: { 'XAUUSD:15': rows15, 'XAUUSD:5': rows5 },
    cells: [{ symbol: 'FXCM:XAUUSD', timeframe: '15', bars: rows15 }],
  });
  try {
    const [cell] = h.cells;
    const status = statusProbe(cell);
    await h.provider.getBars('XAUUSD', '15', {});
    h.subscribeCell(cell);

    let bid = rows15.at(-1).close;
    const readyPoll = async () => {
      h.clock.advance(200);
      bid = roundTo(bid + 0.01, 2);
      h.ticks.push({ ticker: 'XAUUSD', bid });
      await h.timers.runPoll();
      await h.settle();
    };
    const blipPoll = async () => {
      h.clock.advance(200);
      h.native.respond('ticks', () => ({ phase: 'offline' }));
      try {
        await h.timers.runPoll();
      } finally {
        h.native.respond('ticks', null);
      }
      await h.settle();
      return { delay: h.timers.poll?.delay ?? null, phase: h.debug()?.phase };
    };
    // A ready poll with no new tick 13 s after the last one: the quote is stale, so
    // maybePollStalledBars sends its fallback bars call for the live 15m chart.
    const stalledPoll = async () => {
      h.clock.advance(13_000);
      const mark = h.native.ops('bars').length;
      await h.timers.runPoll();
      await h.settle();
      return h.native.ops('bars').slice(mark).filter(c => c.params.tf === '15' && c.params.to === '0').length;
    };
    const snapshot = () => {
      const phase = h.debug()?.phase;
      return { phase, statusline: status.state, armed: phase === 'ready' };
    };

    await readyPoll();
    const blipBefore = await blipPoll();
    await readyPoll();
    const before = snapshot();

    const requests = [];
    h.native.respond('bars', p => {
      if (p.symbol !== 'XAUUSD' || p.tf !== baseTf) return undefined;
      requests.push({ tf: p.tf, to: p.to, from: p.from, limit: p.limit, anchor: p.anchor });
      return answerOf(result);
    });
    let answer;
    try {
      answer = plain(await h.provider.getBars('XAUUSD', tf, range));
    } finally {
      h.native.respond('bars', null);
    }
    await h.settle();
    const after = snapshot();
    const blipAfter = await blipPoll();
    await readyPoll();
    const fallbackCalls = await stalledPoll();
    return {
      tf,
      baseTf,
      before,
      after,
      blipBefore,
      blipAfter,
      fallbackCalls,
      requests,
      answer: Array.isArray(answer) ? answer.length : answer,
      network: h.network.attempts.length,
    };
  } finally {
    for (const t of h.timers.pending()) h.timers.clearTimeout(t.id);
  }
}

// Result phases: every known phase, case variants and other strings, a missing phase and null.
const arbResult = fc.oneof(
  { weight: 6, arbitrary: fc.record({ shape: fc.constant('phase'), phase: fc.constantFrom(...PROVIDER_PHASES, ...OTHER_PHASES), withBars: fc.boolean() }) },
  {
    weight: 2,
    arbitrary: fc.record({
      shape: fc.constant('phase'),
      phase: fc.oneof(fc.constantFrom('READY', 'Offline', 'Loading', 'unknown', 'closed', ''), fc.string({ minLength: 1, maxLength: 12 })),
      withBars: fc.boolean(),
    }),
  },
  { weight: 1, arbitrary: fc.record({ shape: fc.constantFrom('missing', 'null') }) },
);

const arbDaysBack = fc.integer({ min: 1, max: 400 });
const arbMsOffset = fc.integer({ min: 0, max: DAY_MS - 1 });
const arbLimit = fc.integer({ min: 1, max: 2400 });

// Replay-scoped ranges: to > 0, or anchor 'from' (with or without an end).
const arbScopedRange = fc.oneof(
  fc.record({ days: arbDaysBack, off: arbMsOffset, limit: arbLimit }).map(r => ({ to: T0 - r.days * DAY_MS - r.off, limit: r.limit })),
  fc.record({ days: arbDaysBack, off: arbMsOffset, limit: arbLimit }).map(r => ({ from: T0 - r.days * DAY_MS - r.off + 1, limit: r.limit, anchor: 'from' })),
  fc.record({ days: arbDaysBack, span: fc.integer({ min: 1, max: 30 }), limit: arbLimit }).map(r => ({
    from: T0 - r.days * DAY_MS + 1,
    to: T0 - r.days * DAY_MS + r.span * DAY_MS,
    limit: r.limit,
    anchor: 'from',
  })),
  fc.record({ days: arbDaysBack, span: fc.integer({ min: 1, max: 30 }), limit: arbLimit }).map(r => ({
    to: T0 - r.days * DAY_MS,
    from: T0 - (r.days + r.span) * DAY_MS,
    limit: r.limit,
  })),
);
// Live ranges: to = 0 and anchor 'to': the live tail, with an optional limit or an open-ended `from`.
const arbLiveRange = fc.oneof(
  fc.constant({}),
  fc.integer({ min: 1, max: 300 }).map(limit => ({ limit })),
  fc.integer({ min: 1, max: 48 }).map(hours => ({ from: T0 - hours * HOUR_MS })),
);

const arbCase = fc.oneof(
  fc.record({ kind: fc.constantFrom('native', 'custom'), scoped: fc.constant(true), range: arbScopedRange, result: arbResult }),
  fc.record({ kind: fc.constantFrom('native', 'custom'), scoped: fc.constant(false), range: arbLiveRange, result: arbResult }),
);

// Every provider-level phase on a live request, native and custom, runs at least once.
const LIVE_PROVIDER_EXAMPLES = ['native', 'custom'].flatMap(kind =>
  PROVIDER_PHASES.map(phase => [{ kind, scoped: false, range: {}, result: { shape: 'phase', phase, withBars: false } }]),
);

describe('Property 7: Replay request results never change the provider phase', () => {
  // **Validates: Requirements 2.9**
  test('Property 7 provider: scoped bars results (to > 0 or anchor from) leave the phase, statusline, bar fallback and next poll delay unchanged; live results set only the provider-level phases', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, async c => {
        const r = await runPhaseCase(c);
        const label = `${c.scoped ? 'scoped' : 'live'} ${c.kind} ${r.tf} ${JSON.stringify(c.range)}, result ${describeResult(c.result)}`;

        // Preconditions: a ready provider with no statusline state, which rides out one tick blip.
        assert.equal(r.before.phase, 'ready', `${label}: the provider is ready before the request`);
        assert.equal(r.before.statusline, '', `${label}: the live chart shows no statusline state before the request`);
        assert.equal(r.blipBefore.phase, 'ready', `${label}: one tick blip keeps the ready provider ready`);
        assert.ok(r.requests.length >= 1, `${label}: the request reached the native bridge (${JSON.stringify(r.requests)})`);
        assert.equal(r.network, 0, `${label}: no network API was touched`);
        for (const q of r.requests) {
          const isScoped = Number(q.to) > 0 || q.anchor === 'from';
          assert.equal(isScoped, c.scoped, `${label}: native request ${JSON.stringify(q)} has the scope of the original request`);
        }

        const phase = resultPhase(c.result);
        const setsPhase = !c.scoped && PROVIDER_PHASES.includes(phase);
        const expectedPhase = setsPhase ? phase : r.before.phase;
        assert.equal(r.after.phase, expectedPhase, `${label}: provider phase after the request`);
        assert.equal(r.after.statusline, setsPhase ? 'Feed offline' : r.before.statusline, `${label}: live chart statusline after the request`);
        assert.equal(r.after.armed, !setsPhase, `${label}: bar fallback gate (phase ready) after the request`);
        if (setsPhase) {
          // The provider is not ready, so one tick blip takes it offline with the not-ready delay.
          assert.equal(r.blipAfter.phase, 'offline', `${label}: provider phase after one tick blip`);
          assert.equal(r.blipAfter.delay, NOT_READY_POLL_MS, `${label}: next poll delay after one tick blip`);
        } else {
          assert.equal(r.blipAfter.phase, r.blipBefore.phase, `${label}: provider phase after one tick blip`);
          assert.equal(r.blipAfter.delay, r.blipBefore.delay, `${label}: next poll delay after one tick blip`);
        }
        // Bar fallback still runs on the next ready poll with a stale quote.
        assert.ok(r.fallbackCalls >= 1, `${label}: bar fallback sends its bars call after the request (${r.fallbackCalls} calls)`);
        if (!KNOWN_PHASES.has(phase) && phase !== undefined) {
          assert.equal(r.after.phase, 'ready', `${label}: an unknown phase string never reaches the provider phase`);
        }
      }),
      { numRuns: NUM_RUNS, examples: LIVE_PROVIDER_EXAMPLES },
    );
  });
});

// --- Task 11.7: series hooks (desktop/macos/fxcm-provider.js installSeriesHooks, design section 10) ---
//
// Expected values come from design section 10 and design D1 (GAP_THRESHOLDS: intraday and D
// {suspect 2, hole 10} missing trading days, W {1, 2} weeks, M {1, 6} months) and from dates worked
// out by hand on the FXCM grid: the New York trading day starts at 17:00 New York (22:00Z in winter,
// 21:00Z in summer), 2H/4H buckets start at 17:00 New York, an FXCM month ends at 17:00 New York on
// its last calendar day, and the harness loads no __ncW2Calendar, so custom buckets use the
// provider's own New York grid.

const HOOK_NAMES = Object.freeze(['__ncSeriesGap', '__ncSeriesForwardEnd', '__ncSeriesBarEnd']);
const u = (...args) => Date.UTC(...args);
const isoOf = ms => (Number.isFinite(ms) ? new Date(ms).toISOString() : String(ms));

function hooksOf(h) {
  const w = h.window;
  return {
    gap: (key, a, b) => plain(w.__ncSeriesGap(key, a, b)),
    fwd: (key, after) => plain(w.__ncSeriesForwardEnd(key, after)),
    end: (key, time) => plain(w.__ncSeriesBarEnd(key, time)),
  };
}

// Earlier hooks for other providers, installed before the provider mounts. Each records its calls
// (key and arguments) and answers a value the FXCM hooks never produce.
function stubHooks(owner) {
  const calls = [];
  const make = (name, answer) => {
    const fn = function (key, ...args) {
      calls.push({ name, key, args });
      return answer;
    };
    if (owner) Object.defineProperty(fn, '__ncSeriesHookOwner', { value: owner });
    return fn;
  };
  return {
    calls,
    props: {
      __ncSeriesGap: make('__ncSeriesGap', 'stub-gap'),
      __ncSeriesForwardEnd: make('__ncSeriesForwardEnd', Object.freeze({ reason: 'stub-forward' })),
      __ncSeriesBarEnd: make('__ncSeriesBarEnd', 424242),
    },
  };
}

function stopTimers(h) {
  for (const t of h.timers.pending()) h.timers.clearTimeout(t.id);
}

// XAUUSD·FXCM 15m live tail: 300 bars whose newest bar starts at 2026-12-22T16:30Z.
const HEAD_15 = u(2026, 11, 22, 16, 30);
async function liveHarness(options = {}) {
  const rows15 = makeBars({ symbol: 'XAUUSD', tf: '15', to: T0 + 15 * MINUTE_MS, count: 300, seed: 91 });
  const h = await createFxcmHarness({ now: T0 + MINUTE_MS, series: { 'XAUUSD:15': rows15 }, ...options });
  return { h, rows15 };
}

// Keys of other providers (chart/providers.js ids and cTrader brokers), with FXCM tickers too.
const NON_FXCM_KEYS = Object.freeze([
  'ctrader|XAUUSD|15',
  'ctrader|EURUSD|D',
  'pepperstone|XAUUSD|60',
  'binance|BTCUSDT|15',
  'binance|ETHUSDT|W',
  'india|NIFTY|15',
  'india|RELIANCE|D|extended',
  'india|BANKNIFTY|M',
]);
// FXCM keys whose timeframe parseTf rejects: letters, zero, seconds, over 104 weeks, over 120 months, empty.
const UNPARSEABLE_FXCM_KEYS = Object.freeze(['fxcm|XAUUSD|abc', 'fxcm|XAUUSD|0', 'fxcm|XAUUSD|5s', 'fxcm|XAUUSD|200W', 'fxcm|XAUUSD|121M', 'fxcm|XAUUSD|']);

describe('Series hooks (task 11.7): __ncSeriesGap, __ncSeriesForwardEnd and __ncSeriesBarEnd', () => {
  // Requirements 1.16, 2.8, 2.11, 3.8

  test('hooks: non-FXCM keys (cTrader, Binance, India) answer undefined when no earlier hook exists', async () => {
    const { h } = await liveHarness();
    try {
      await h.provider.getBars('XAUUSD', '15', {});
      for (const name of HOOK_NAMES) {
        assert.equal(typeof h.window[name], 'function', `${name} is installed`);
        assert.equal(h.window[name].__ncSeriesHookOwner, 'fxcm', `${name} is owned by the FXCM provider`);
      }
      const k = hooksOf(h);
      for (const key of NON_FXCM_KEYS) {
        // A two-year hole, the FXCM head time and a bar time: FXCM would answer each of them.
        assert.equal(k.gap(key, u(2024, 5, 3, 15), u(2026, 5, 1, 15)), undefined, `${key}: gap`);
        assert.equal(k.fwd(key, HEAD_15), undefined, `${key}: forward end at the FXCM head`);
        assert.equal(k.end(key, u(2026, 11, 22, 14)), undefined, `${key}: bar end`);
      }
      assert.equal(h.network.attempts.length, 0, 'no network API was touched');
    } finally {
      stopTimers(h);
    }
  });

  test('hooks: non-FXCM keys chain to the hooks installed before the provider; FXCM keys never do', async () => {
    const stubs = stubHooks();
    const { h } = await liveHarness({ windowProps: stubs.props });
    try {
      for (const name of HOOK_NAMES) {
        assert.notEqual(h.window[name], stubs.props[name], `${name} is wrapped by the FXCM hook`);
        assert.equal(h.window[name].__ncSeriesHookOwner, 'fxcm');
      }
      const k = hooksOf(h);
      assert.equal(k.gap('ctrader|XAUUSD|15', 1000, 2000), 'stub-gap');
      assert.deepEqual(k.fwd('binance|BTCUSDT|60', 3000), { reason: 'stub-forward' });
      assert.equal(k.end('india|NIFTY|D|extended', 4000), 424242);
      assert.deepEqual(plain(stubs.calls), [
        { name: '__ncSeriesGap', key: 'ctrader|XAUUSD|15', args: [1000, 2000] },
        { name: '__ncSeriesForwardEnd', key: 'binance|BTCUSDT|60', args: [3000] },
        { name: '__ncSeriesBarEnd', key: 'india|NIFTY|D|extended', args: [4000] },
      ]);

      stubs.calls.length = 0;
      // FXCM keys (any case of the prefix) are answered by the FXCM hook alone.
      assert.equal(k.gap('fxcm|XAUUSD|15', u(2026, 11, 22, 16), u(2026, 11, 22, 16, 15)), 'connected');
      assert.equal(k.gap('FXCM|XAUUSD|15', u(2026, 11, 22, 16), u(2026, 11, 22, 16, 15)), 'connected');
      assert.equal(k.end('fxcm|XAUUSD|60', u(2026, 11, 22, 16)), u(2026, 11, 22, 17));
      assert.equal(k.fwd('fxcm|XAUUSD|15', u(2026, 11, 22, 10)), undefined);
      // An FXCM key with an unparseable timeframe answers undefined and does not chain either.
      for (const key of UNPARSEABLE_FXCM_KEYS) {
        assert.equal(k.gap(key, 1000, 2000), undefined, `${key}: gap`);
        assert.equal(k.fwd(key, 1000), undefined, `${key}: forward end`);
        assert.equal(k.end(key, 1000), undefined, `${key}: bar end`);
      }
      assert.deepEqual(plain(stubs.calls), [], 'no FXCM key reached the earlier hooks');
    } finally {
      stopTimers(h);
    }
  });

  test('hooks: an unparseable FXCM timeframe answers undefined without an earlier hook', async () => {
    const { h } = await liveHarness();
    try {
      const k = hooksOf(h);
      for (const key of UNPARSEABLE_FXCM_KEYS) {
        assert.equal(k.gap(key, u(2024, 5, 3, 15), u(2026, 5, 1, 15)), undefined, `${key}: gap`);
        assert.equal(k.fwd(key, u(2026, 11, 22, 10)), undefined, `${key}: forward end`);
        assert.equal(k.end(key, u(2026, 11, 22, 10)), undefined, `${key}: bar end`);
      }
    } finally {
      stopTimers(h);
    }
  });

  test('hooks: a second install keeps the existing hooks', async () => {
    // An FXCM hook that is already on the window (an earlier load of this provider) stays.
    const own = stubHooks('fxcm');
    const first = await liveHarness({ windowProps: own.props });
    try {
      for (const name of HOOK_NAMES) assert.equal(first.h.window[name], own.props[name], `${name}: the existing FXCM hook is kept`);
    } finally {
      stopTimers(first.h);
    }

    // A second load of the provider script in the same window (load guard cleared) keeps the
    // hooks of the first load, which still answer from the first provider's state.
    const { h } = await liveHarness();
    try {
      await h.provider.getBars('XAUUSD', '15', {});
      const before = Object.fromEntries(HOOK_NAMES.map(name => [name, h.window[name]]));
      const pollsScheduled = () => h.timers.log.filter(t => t.name === 'poll').length;
      const pollsBefore = pollsScheduled();
      h.window.__w2fx = false;
      vm.runInContext(h.source, h.context, { filename: 'fxcm-provider.js#2' });
      assert.equal(h.window.__w2fx, true, 'the second load ran past its load guard');
      assert.ok(pollsScheduled() > pollsBefore, 'the second load mounted a backend (it scheduled its first poll)');
      for (const name of HOOK_NAMES) assert.equal(h.window[name], before[name], `${name}: the first hook is kept`);
      assert.deepEqual(hooksOf(h).fwd('fxcm|XAUUSD|15', HEAD_15), { reason: 'live-edge' }, 'the kept hook answers from the first provider');
    } finally {
      stopTimers(h);
    }
  });

  test('__ncSeriesBarEnd equals canonical fxcmPeriodEnd on every native timeframe', async () => {
    const { h } = await liveHarness();
    try {
      const k = hooksOf(h);
      // Winter and summer, both New York DST switches, a weekend, month and year ends.
      const times = [
        u(2026, 11, 22, 16, 31, 7), u(2026, 11, 21, 21, 59), u(2026, 11, 21, 22, 0), u(2024, 6, 16, 13, 5),
        u(2024, 2, 10, 6, 30), u(2024, 2, 8, 23, 59), u(2024, 10, 3, 5, 45), u(2024, 10, 1, 21, 30),
        u(2026, 0, 2, 10), u(2025, 11, 31, 22, 0), u(2020, 2, 16, 0, 15), u(2009, 1, 24, 12),
      ];
      for (const tf of NATIVE_TFS) {
        for (const t of times) {
          assert.equal(k.end(`fxcm|XAUUSD|${tf}`, t), fxcmPeriodEnd(t, tf), `${tf} at ${isoOf(t)}`);
        }
      }
      // Hand-computed ends on the FXCM grid.
      assert.equal(k.end('fxcm|XAUUSD|1', u(2026, 11, 22, 16, 31, 7)), u(2026, 11, 22, 16, 32));
      assert.equal(k.end('fxcm|XAUUSD|60', u(2026, 11, 22, 16, 31)), u(2026, 11, 22, 17));
      assert.equal(k.end('fxcm|XAUUSD|240', u(2026, 11, 22, 14)), u(2026, 11, 22, 18), '4H winter: 22, 02, 06, 10, 14, 18Z');
      assert.equal(k.end('fxcm|XAUUSD|240', u(2024, 6, 16, 13)), u(2024, 6, 16, 17), '4H summer: 21, 01, 05, 09, 13, 17Z');
      assert.equal(k.end('fxcm|XAUUSD|D', u(2026, 11, 22, 10)), u(2026, 11, 22, 22), 'D ends at 17:00 New York');
      assert.equal(k.end('fxcm|XAUUSD|W', u(2026, 11, 22, 10)), u(2026, 11, 26, 22), 'W ends Saturday 17:00 New York');
      assert.equal(k.end('fxcm|XAUUSD|M', u(2024, 0, 15)), u(2024, 0, 31, 22), 'M January 2024 (EST)');
      assert.equal(k.end('fxcm|XAUUSD|M', u(2024, 6, 15)), u(2024, 6, 31, 21), 'M July 2024 (EDT)');
      // Aliases parse to the same native timeframe.
      assert.equal(k.end('fxcm|XAUUSD|1D', u(2026, 11, 22, 10)), u(2026, 11, 22, 22));
      assert.equal(k.end('fxcm|XAUUSD|1h', u(2026, 11, 22, 16, 31)), u(2026, 11, 22, 17));
      // A time that is not finite has no end.
      assert.equal(k.end('fxcm|XAUUSD|15', NaN), undefined);
      assert.equal(k.end('fxcm|XAUUSD|15', 'not a time'), undefined);
    } finally {
      stopTimers(h);
    }
  });

  test('__ncSeriesBarEnd gives the custom bucket end: MO multiples at the group month end, minutes on the New York grid', async () => {
    const { h } = await liveHarness();
    try {
      const k = hooksOf(h);
      const cases = [
        // 3M: Jan–Mar 2024 ends with March, 17:00 EDT on March 31; Apr–Jun ends June 30.
        ['3M', u(2024, 0, 1), u(2024, 2, 31, 21)],
        ['3M', u(2024, 1, 14, 9), u(2024, 2, 31, 21)],
        ['3M', u(2024, 3, 1), u(2024, 5, 30, 21)],
        // 12M: the year 2024 ends 17:00 EST on December 31.
        ['12M', u(2024, 0, 1), u(2024, 11, 31, 22)],
        ['Y', u(2024, 6, 1), u(2024, 11, 31, 22)],
        // 45m in December: the day starts 22:00Z and has exactly 32 buckets of 45 minutes.
        ['45', u(2026, 11, 22, 16), u(2026, 11, 22, 16, 45)],
        ['45', u(2026, 11, 22, 16, 30), u(2026, 11, 22, 16, 45)],
        ['45', u(2026, 11, 22, 21, 15), u(2026, 11, 22, 22)],
        ['45', u(2026, 11, 22, 22), u(2026, 11, 22, 22, 45)],
        // 180m: 22, 01, 04, ..., 19Z in winter; 21, 00, 03, ..., 18Z in summer (EDT).
        ['180', u(2026, 11, 22, 19), u(2026, 11, 22, 22)],
        ['180', u(2026, 11, 22, 1, 30), u(2026, 11, 22, 4)],
        ['180', u(2024, 6, 16, 18), u(2024, 6, 16, 21)],
        ['180', u(2024, 6, 16, 0), u(2024, 6, 16, 3)],
        ['3h', u(2024, 6, 16, 0), u(2024, 6, 16, 3)],
        // 100m: 14 whole buckets from 22:00Z; the 15th starts 21:20Z and is cut at the 17:00 New York close.
        ['100', u(2026, 11, 22, 21, 20), u(2026, 11, 22, 22)],
        ['100', u(2026, 11, 22, 18), u(2026, 11, 22, 19, 40)],
        // 100m in summer: the day starts 21:00Z; the bucket 17:00Z ends at 18:40Z.
        ['100', u(2024, 6, 16, 18), u(2024, 6, 16, 18, 40)],
      ];
      for (const [tf, time, expected] of cases) {
        assert.equal(isoOf(k.end(`fxcm|XAUUSD|${tf}`, time)), isoOf(expected), `${tf} at ${isoOf(time)}`);
      }
    } finally {
      stopTimers(h);
    }
  });

  // Found by task 11.7: when the last bucket of the New York day was shorter than the slack
  // customPeriodEnd allows (min(3 h, bucket / 2)), the bucket before it reported the day end and
  // skipped the short bucket. 100m: 1440 mod 100 = 40 min < 50 min slack; 420m: 1440 mod 420 =
  // 180 min <= 180 min slack. Observed before the fix: 100m 19:40Z -> 22:00Z, 420m 12:00Z -> 22:00Z,
  // 100m July 18:40Z -> 21:00Z.
  test('__ncSeriesBarEnd: the bucket before a short last bucket of the day ends where the short bucket starts', async () => {
    const { h } = await liveHarness();
    try {
      const k = hooksOf(h);
      const cases = [
        ['100', u(2026, 11, 22, 19, 40), u(2026, 11, 22, 21, 20)],
        ['420', u(2026, 11, 22, 12), u(2026, 11, 22, 19)],
        ['100', u(2024, 6, 16, 18, 40), u(2024, 6, 16, 20, 20)],
      ];
      for (const [tf, time, expected] of cases) {
        assert.equal(isoOf(k.end(`fxcm|XAUUSD|${tf}`, time)), isoOf(expected), `${tf} at ${isoOf(time)}`);
      }
    } finally {
      stopTimers(h);
    }
  });

  // Every bucket of one New York trading day ends at the next bucket's start, and the last one at
  // the day end (17:00 New York). Expected buckets are dayStart + k * bucket while before dayEnd.
  // Winter and summer run on the provider's own grid (no calendar) and with the app's calendar
  // (chart/market-sessions.js, installed as __ncW2Calendar by desktop/build-mac-app.sh:38). The DST
  // switch days run with the calendar only: there the day is 23 h or 25 h of real time. The
  // provider's fallback grid works on New York wall-clock offsets, so on those days its bucket
  // labels are not a floor of time and "the next bucket's start" has no single value.
  test('__ncSeriesBarEnd: every bucket of a full New York day ends at the next bucket start (100m, 420m, 45m, 180m)', async () => {
    const sessions = await import('../../chart/market-sessions.js');
    const calendar = { resolveSymbolSession: sessions.resolveSymbolSession, computeSessionBarBucket: sessions.computeSessionBarBucket };
    const days = [
      { label: 'winter', start: u(2026, 11, 21, 22), end: u(2026, 11, 22, 22), calendarOnly: false },
      { label: 'summer', start: u(2024, 6, 15, 21), end: u(2024, 6, 16, 21), calendarOnly: false },
      { label: 'spring DST switch (23 h)', start: u(2024, 2, 9, 22), end: u(2024, 2, 10, 21), calendarOnly: true },
      { label: 'fall DST switch (25 h)', start: u(2024, 10, 2, 21), end: u(2024, 10, 3, 22), calendarOnly: true },
    ];
    const tfs = [100, 420, 45, 180];
    for (const withCalendar of [false, true]) {
      // EURUSD has the 17:00 New York session the provider's day cap uses (XAUUSD opens at 18:00 in the calendar).
      const ticker = withCalendar ? 'EURUSD' : 'XAUUSD';
      const { h } = await liveHarness(withCalendar ? { windowProps: { __ncW2Calendar: calendar } } : {});
      try {
        const k = hooksOf(h);
        for (const day of days) {
          if (day.calendarOnly && !withCalendar) continue;
          for (const mins of tfs) {
            const step = mins * MINUTE_MS;
            const starts = [];
            for (let t = day.start; t < day.end; t += step) starts.push(t);
            starts.forEach((s, i) => {
              const expected = i + 1 < starts.length ? starts[i + 1] : day.end;
              const where = `${ticker} ${mins}m ${day.label}${withCalendar ? ' (calendar)' : ''}, bucket ${isoOf(s)}`;
              assert.equal(isoOf(k.end(`fxcm|${ticker}|${mins}`, s)), isoOf(expected), where);
              // A time inside the bucket has the same end.
              const inside = s + Math.floor((expected - s) / 2);
              assert.equal(isoOf(k.end(`fxcm|${ticker}|${mins}`, inside)), isoOf(expected), `${where}, inside at ${isoOf(inside)}`);
            });
          }
        }
      } finally {
        stopTimers(h);
      }
    }
  });

  test('__ncSeriesGap: custom specs use their unit (minutes intraday, D, W and MO multiples as D, W and M)', async () => {
    const { h } = await liveHarness();
    try {
      const k = hooksOf(h);
      // 45m is intraday: closures connect, 3 missing trading days are suspect, two years are a hole.
      assert.equal(k.gap('fxcm|XAUUSD|45', u(2026, 11, 22, 16), u(2026, 11, 22, 16, 45)), 'connected', '45m adjacent');
      assert.equal(k.gap('fxcm|XAUUSD|45', u(2026, 11, 18, 21, 15), u(2026, 11, 20, 22)), 'connected', '45m over a weekend');
      assert.equal(k.gap('fxcm|XAUUSD|45', u(2026, 2, 2, 15), u(2026, 2, 6, 15)), 'suspect', '45m Mon → Fri: Tue, Wed, Thu missing');
      assert.equal(k.gap('fxcm|XAUUSD|45', u(2026, 2, 2, 15), u(2026, 2, 17, 15)), 'hole', '45m: 10 missing trading days');
      assert.equal(k.gap('fxcm|XAUUSD|45', u(2024, 5, 3, 15), u(2026, 5, 1, 15)), 'hole', '45m: two years');

      // 20D (D unit, 20 calendar days a bar): adjacent bars connect although 13+ trading days lie
      // between their starts; skipping one bar is a hole. Native D calls that same span a hole.
      const a20 = u(2026, 0, 12, 12);
      const b20 = k.end('fxcm|XAUUSD|20D', a20);
      const c20 = k.end('fxcm|XAUUSD|20D', b20);
      assert.ok(b20 > a20 && b20 - a20 <= 20 * DAY_MS, `20D end ${isoOf(b20)} is within 20 days of ${isoOf(a20)}`);
      assert.equal(c20 - b20, 20 * DAY_MS, '20D bar length in January');
      assert.equal(k.gap('fxcm|XAUUSD|20D', b20, c20), 'connected', '20D adjacent bars');
      assert.equal(k.gap('fxcm|XAUUSD|20D', a20, c20), 'hole', '20D with one bar skipped');
      assert.equal(k.gap('fxcm|XAUUSD|D', b20, c20), 'hole', 'native D over the same 20 days');

      // 3W (W unit): adjacent connect, one skipped bar (3 weeks) is a hole; native W calls 21 days a hole.
      const a3w = u(2026, 1, 11, 12);
      const b3w = k.end('fxcm|XAUUSD|3W', a3w);
      const c3w = k.end('fxcm|XAUUSD|3W', b3w);
      assert.ok(b3w > a3w && b3w - a3w <= 21 * DAY_MS, `3W end ${isoOf(b3w)} is within 21 days of ${isoOf(a3w)}`);
      assert.equal(c3w - b3w, 21 * DAY_MS, '3W bar length outside a DST switch');
      assert.equal(k.gap('fxcm|XAUUSD|3W', b3w, c3w), 'connected', '3W adjacent bars');
      assert.equal(k.gap('fxcm|XAUUSD|3W', a3w, c3w), 'hole', '3W with one bar skipped');
      assert.equal(k.gap('fxcm|XAUUSD|W', b3w, c3w), 'hole', 'native W over the same 21 days');
      assert.equal(k.gap('fxcm|XAUUSD|W', u(2026, 1, 9, 12), u(2026, 1, 16, 12)), 'connected', 'native W adjacent weeks');
      assert.equal(k.gap('fxcm|XAUUSD|W', u(2026, 1, 9, 12), u(2026, 1, 23, 12)), 'suspect', 'native W: one missing week');

      // MO multiples (M unit), bars stamped at the first of the month as FXCM months.
      assert.equal(k.gap('fxcm|XAUUSD|12M', u(2024, 0, 1), u(2025, 0, 1)), 'connected', '12M adjacent years');
      assert.equal(k.gap('fxcm|XAUUSD|12M', u(2024, 0, 1), u(2026, 0, 1)), 'hole', '12M: 12 missing months');
      assert.equal(k.gap('fxcm|XAUUSD|3M', u(2024, 0, 1), u(2024, 3, 1)), 'connected', '3M adjacent quarters');
      assert.equal(k.gap('fxcm|XAUUSD|3M', u(2024, 0, 1), u(2024, 6, 1)), 'suspect', '3M: 3 missing months');
      assert.equal(k.gap('fxcm|XAUUSD|3M', u(2024, 0, 1), u(2025, 0, 1)), 'hole', '3M: 9 missing months');
      assert.equal(k.gap('fxcm|XAUUSD|M', u(2024, 0, 1), u(2024, 2, 1)), 'suspect', 'native M: February missing');
      assert.equal(k.gap('fxcm|XAUUSD|M', u(2024, 0, 1), u(2025, 0, 1)), 'hole', 'native M over a 12M bar');
      // Bars out of order or not finite are connected (the rule never cuts on them).
      assert.equal(k.gap('fxcm|XAUUSD|15', u(2026, 5, 1), u(2024, 5, 3)), 'connected');
      assert.equal(k.gap('fxcm|XAUUSD|15', NaN, u(2024, 5, 3)), 'connected');
    } finally {
      stopTimers(h);
    }
  });

  test('__ncSeriesForwardEnd: live-edge at or past the newest heads bar (custom specs: the base head bucket)', async () => {
    const { h, rows15 } = await liveHarness();
    try {
      assert.equal(rows15.at(-1).time, HEAD_15, 'fixture: the live tail ends at 16:30Z');
      const k = hooksOf(h);
      // Before the live tail loads there is no head, so no live edge.
      assert.equal(k.fwd('fxcm|XAUUSD|15', HEAD_15), undefined, 'no head yet');
      await h.provider.getBars('XAUUSD', '15', {});
      assert.ok(h.debug().heads.some(([key, time]) => key === 'XAUUSD:15' && time === HEAD_15), 'precondition: the 15m head is the 16:30Z bar');

      assert.deepEqual(k.fwd('fxcm|XAUUSD|15', HEAD_15), { reason: 'live-edge' }, 'at the head');
      assert.deepEqual(k.fwd('fxcm|XAUUSD|15', HEAD_15 + 1), { reason: 'live-edge' }, 'just past the head');
      assert.deepEqual(k.fwd('fxcm|XAUUSD|15', HEAD_15 + 3 * DAY_MS), { reason: 'live-edge' }, 'far past the head');
      assert.equal(k.fwd('fxcm|XAUUSD|15', HEAD_15 - 1), undefined, 'just before the head');
      assert.equal(k.fwd('fxcm|XAUUSD|15', HEAD_15 - 900 * DAY_MS), undefined, 'deep history');
      // 45m runs on the 15m base: the head 16:30Z lies in the 45m bucket 16:00–16:45Z.
      assert.deepEqual(k.fwd('fxcm|XAUUSD|45', u(2026, 11, 22, 16)), { reason: 'live-edge' }, '45m at the base head bucket');
      assert.equal(k.fwd('fxcm|XAUUSD|45', u(2026, 11, 22, 16) - 1), undefined, '45m before the base head bucket');
      // Other series of the symbol and other symbols have no head.
      assert.equal(k.fwd('fxcm|XAUUSD|5', HEAD_15), undefined, '5m has no head');
      assert.equal(k.fwd('fxcm|EURUSD|15', HEAD_15), undefined, 'EURUSD has no head');
    } finally {
      stopTimers(h);
    }
  });

  test('__ncSeriesForwardEnd: hole with resumeAt from gap marks of to-anchored and forward answers; marks expire after 10 minutes', async () => {
    const h = await createFxcmHarness({ now: T0 + MINUTE_MS });
    try {
      const k = hooksOf(h);
      // To-anchored answer across the XAUUSD 15m hole: the old era ends 2024-10-02 20:45Z, the
      // connected history resumes at 2026-10-19 00:00Z.
      const GAP_FROM = u(2024, 9, 2, 20, 45);
      const GAP_BEFORE = u(2026, 9, 19, 0, 0);
      h.native.respond('bars', p => {
        if (p.symbol === 'XAUUSD' && p.tf === '15' && Number(p.to) > 0 && p.anchor !== 'from') {
          return { phase: 'ready', bars: [], noData: true, gapFrom: GAP_FROM, gapBefore: GAP_BEFORE };
        }
        return undefined;
      });
      assert.equal(k.fwd('fxcm|XAUUSD|15', GAP_FROM), undefined, 'no mark before the answer');
      await h.provider.getBars('XAUUSD', '15', { to: GAP_BEFORE - 1, limit: 300 });
      h.native.respond('bars', null);
      assert.ok(h.native.ops('bars').some(c => c.params.tf === '15' && Number(c.params.to) === GAP_BEFORE - 1), 'the request reached the bridge');

      const hole = { reason: 'hole', resumeAt: GAP_BEFORE };
      assert.deepEqual(k.fwd('fxcm|XAUUSD|15', GAP_FROM), hole, 'at the last old-era bar');
      assert.deepEqual(k.fwd('fxcm|XAUUSD|15', u(2025, 5, 2, 10)), hole, 'inside the hole');
      assert.deepEqual(k.fwd('fxcm|XAUUSD|15', GAP_BEFORE - 1), hole, 'just before history resumes');
      assert.equal(k.fwd('fxcm|XAUUSD|15', GAP_FROM - 1), undefined, 'before the mark');
      assert.equal(k.fwd('fxcm|XAUUSD|15', GAP_BEFORE), undefined, 'where history resumes');
      // Custom specs share the mark of their base series; other bases do not.
      assert.deepEqual(k.fwd('fxcm|XAUUSD|45', u(2025, 5, 2, 10)), hole, '45m on the 15m base');
      assert.equal(k.fwd('fxcm|XAUUSD|5', u(2025, 5, 2, 10)), undefined, '5m has its own base');
      assert.equal(k.fwd('ctrader|XAUUSD|15', u(2025, 5, 2, 10)), undefined, 'cTrader key');

      // Forward answer with gapAfter: USOIL 15m from 2020-03-16 has a 3-bar prefix, then FXCM has
      // no bar until 2026-08-03 00:00Z.
      const prefix = makeBars({ symbol: 'USOIL', tf: '15', from: u(2020, 2, 16, 0), count: 3, seed: 92 });
      const FROM = prefix[0].time;
      const LAST = prefix.at(-1).time;
      const GAP_AFTER = u(2026, 7, 3, 0, 0);
      h.native.respond('bars', p => {
        if (p.symbol === 'USOIL' && p.tf === '15' && p.anchor === 'from') return { phase: 'ready', bars: prefix, gapAfter: GAP_AFTER };
        return undefined;
      });
      await h.provider.getBars('USOIL', '15', { from: FROM, anchor: 'from', limit: 300 });
      h.native.respond('bars', null);
      assert.deepEqual(k.fwd('fxcm|USOIL|15', LAST), { reason: 'hole', resumeAt: GAP_AFTER }, 'at the last prefix bar');
      assert.deepEqual(k.fwd('fxcm|USOIL|15', u(2023, 0, 10)), { reason: 'hole', resumeAt: GAP_AFTER }, 'inside the forward hole');
      assert.equal(k.fwd('fxcm|USOIL|15', LAST - 1), undefined, 'inside the prefix');
      assert.equal(k.fwd('fxcm|USOIL|15', GAP_AFTER), undefined, 'where data resumes');

      // Both marks were recorded at T0 + 1 min; the TTL is 10 minutes on the harness clock.
      h.clock.advance(10 * MINUTE_MS - 1);
      assert.deepEqual(k.fwd('fxcm|XAUUSD|15', u(2025, 5, 2, 10)), hole, 'still marked 1 ms before the TTL');
      assert.deepEqual(k.fwd('fxcm|USOIL|15', u(2023, 0, 10)), { reason: 'hole', resumeAt: GAP_AFTER });
      h.clock.advance(1);
      assert.equal(k.fwd('fxcm|XAUUSD|15', u(2025, 5, 2, 10)), undefined, 'the to-anchored mark expired');
      assert.equal(k.fwd('fxcm|XAUUSD|45', u(2025, 5, 2, 10)), undefined, 'the shared mark expired');
      assert.equal(k.fwd('fxcm|USOIL|15', u(2023, 0, 10)), undefined, 'the forward mark expired');
      assert.equal(h.network.attempts.length, 0, 'no network API was touched');
    } finally {
      stopTimers(h);
    }
  });

  test('__ncSeriesForwardEnd: live-edge after an empty forward noData answer that reached now (2-minute TTL)', async () => {
    const h = await createFxcmHarness({ now: T0 + MINUTE_MS });
    try {
      const k = hooksOf(h);
      const FROM = T0 - HOUR_MS;
      h.native.respond('bars', p => {
        if (p.symbol === 'EURUSD' && p.tf === '15' && p.anchor === 'from') return { phase: 'ready', bars: [], noData: true };
        return undefined;
      });
      await h.provider.getBars('EURUSD', '15', { from: FROM, anchor: 'from', limit: 300 });
      h.native.respond('bars', null);
      assert.deepEqual(k.fwd('fxcm|EURUSD|15', FROM - 1), { reason: 'live-edge' }, 'the forward load asked from after + 1');
      assert.deepEqual(k.fwd('fxcm|EURUSD|15', FROM + 5 * MINUTE_MS), { reason: 'live-edge' });
      assert.equal(k.fwd('fxcm|EURUSD|15', FROM - 2), undefined, 'a cursor the answer did not cover');
      h.clock.advance(2 * MINUTE_MS);
      assert.equal(k.fwd('fxcm|EURUSD|15', FROM - 1), undefined, 'the answer is forgotten after 2 minutes');
    } finally {
      stopTimers(h);
    }
  });
});

// --- Property 6: Replay forward loading (vela-patches/replay.mjs on chunk-P5CV6FJE.js) ---
//
// The code under test is the patched EngineOrchestrator: every method vela-patches adds to it
// (replayLoadForward, replayForwardStall, replayAwaitForward, replayRetryForward,
// loadLiveTailAfterReplay, ...) plus the patched replayStep (stepLoadForward pair), completeReveal
// (stepQueueDrained pair) and endReplay (endReplayTailReload and endReplayCancelForward pairs),
// bound to the fake controller of helpers/vela-patch.mjs as in E7. The methods are compiled once
// per suite; the vm clock and timers delegate to the fake timers of the run in progress.
//
// Each run is an XAUUSD, EURUSD or USOIL·FXCM 60m or 240m tape far from the live edge, autoplayed
// one step per 50 ms beat. Forward requests (anchor 'from') consume a generated list of chunk
// outcomes, and the provider's __ncSeriesForwardEnd answers consume a generated list of hook
// answers. The test hooks are installed for fxcm| keys only: __ncSeriesGap answers 'hole' across
// more than 30 calendar days (isEraJump) and 'connected' otherwise.

const P6_CHUNK = 'chunk-P5CV6FJE.js';
const P6_MODULES = Object.freeze(['replay', 'series-guard']);
// Retry delays of design section 11 (about 0.6 s, 1.5 s and 4 s). The fake timers fire exactly on
// time, so the test expects these exact offsets after the failed chunk.
const P6_DELAYS = Object.freeze([600, 1500, 4000]);
const P6_BEAT_MS = 50;
const P6_REVEALED = 40;
// Connected FXCM bars after the tape. The generated outcomes consume at most about 260 of them, and
// a 'live' chunk returns the rest (fewer than the 1,200-bar limit), up to the newest bar.
const P6_AFTER_TAPE = 1100;
const P6_HOLE_DAYS = 31;
const P6_HOOK_RESUME_MS = 40 * DAY_MS;
const P6_MAX_BEATS = 4000;

function p6MemberNames(src) {
  const { bodyStart, end } = locateClass(src, 'EngineOrchestrator');
  const names = new Set();
  for (const m of src.slice(bodyStart, end).matchAll(/^ {2}(?:static\s+)?(?:async\s+)?(?:\*\s*)?(?:(?:get|set)\s+)?([A-Za-z_$][\w$]*)\s*\(/gm)) names.add(m[1]);
  for (const kw of ['if', 'for', 'while', 'switch', 'catch', 'function', 'return']) names.delete(kw);
  return names;
}

// Methods the vela-patches modules add to EngineOrchestrator (diff of the patched and vendored class).
function p6AddedMethods(patched, vendored) {
  const before = p6MemberNames(vendored);
  return [...p6MemberNames(patched)].filter(n => {
    if (before.has(n)) return false;
    try {
      extractMethod(patched, 'EngineOrchestrator', n);
      return true;
    } catch {
      return false;
    }
  });
}

// Module-scope helpers the patched methods reference (ncSeriesKeyOf, ncGap, ncSeriesManaged, ...).
function p6Scope(src) {
  return {
    functions: [...[...src.matchAll(/^(?:async[ \t]+)?function[ \t]*\*?[ \t]*(nc[A-Z][\w$]*)[ \t]*\(/gm)].map(m => m[1]), 'symbolOf', 'seriesKey', 'parseSymbol', 'cacheKey'],
    vars: [...[...src.matchAll(/^(?:var|let|const)[ \t]+(nc[A-Z][\w$]*)[ \t]*=/gm)].map(m => m[1]), 'normName'],
  };
}

function compileForwardMethods() {
  const vendored = readVendoredChunk(P6_CHUNK);
  const src = patchedChunk(P6_CHUNK, P6_MODULES);
  const added = p6AddedMethods(src, vendored);
  const names = [...new Set([...added, 'replayStep', 'completeReveal', 'endReplay'])];
  for (const n of ['replayStep', 'completeReveal', 'endReplay']) {
    assert.notEqual(extractMethod(src, 'EngineOrchestrator', n), extractMethod(vendored, 'EngineOrchestrator', n), `${n} under test is the one patched by vela-patches/replay.mjs`);
  }
  const active = { timers: null, forwardEnd: () => undefined };
  class DelegatingDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(active.timers.now());
      else super(...args);
    }
    static now() {
      return active.timers.now();
    }
  }
  const timers = {
    setTimeout: (...args) => active.timers.setTimeout(...args),
    clearTimeout: id => active.timers.clearTimeout(id),
    Date: DelegatingDate,
  };
  const scope = p6Scope(src);
  const template = {};
  const { context } = bindMethods(template, src, {
    names,
    functions: scope.functions,
    vars: scope.vars,
    timers,
    globals: {
      // Test hooks for fxcm| keys only (design section 10); undefined for every other key.
      __ncSeriesGap: (key, a, b) => (String(key).startsWith('fxcm|') ? (isEraJump(a, b) ? 'hole' : 'connected') : undefined),
      __ncSeriesForwardEnd: (key, after) => (String(key).startsWith('fxcm|') ? active.forwardEnd(key, after) : undefined),
      __ncSeriesBarEnd: () => undefined,
      isDataUnavailableError,
      isVariableDurationTimeframe,
    },
  });
  const descriptors = Object.fromEntries(names.map(n => [n, Object.getOwnPropertyDescriptor(template, n)]));
  return {
    names,
    added,
    context,
    bind(ctrl, forwardEnd) {
      active.timers = ctrl.timers;
      active.forwardEnd = forwardEnd;
      context.__logs.length = 0;
      Object.defineProperties(ctrl, descriptors);
    },
  };
}

// One generated run. Returns the time-ordered log of forward requests, retries, stalls, pauses,
// plays, endReplay calls and queue drains, the exhausted-flag snapshots and the run summary.
async function runForwardCase(m, spec) {
  const tfMs = timeframeToMs(spec.tf);
  const pool = makeBars({ symbol: spec.symbol, tf: spec.tf, from: '2025-03-03', count: P6_REVEALED + spec.queue + P6_AFTER_TAPE, seed: spec.seed });
  const now = pool.at(-1).time + tfMs;
  const liveEdge = now - Math.max(4 * tfMs, 240_000);
  const log = [];
  let ctrl = null;
  let seq = 0;
  const push = e => {
    const entry = { seq: seq++, t: ctrl.timers.now(), ...e };
    log.push(entry);
    return entry;
  };
  const firstAtOrAfter = time => {
    let lo = 0;
    let hi = pool.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pool[mid].time < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  let outIdx = 0;
  let tailUsed = 0;
  let ansIdx = 0;
  let lastReq = null;
  const loadRange = (market, range = {}) => {
    if (range.anchor !== 'from') {
      // The live-tail reload after a user exit (loadLiveTailAfterReplay): the newest bars.
      return pool.slice(-(range.limit ?? 350)).map(b => ({ ...b }));
    }
    let o = spec.outcomes[outIdx++];
    if (!o) o = spec.tail === 'bars' && tailUsed++ < 3 ? { kind: 'bars', n: 20, overlap: 0 } : { kind: 'empty' };
    const lo = firstAtOrAfter(range.from);
    let rows = [];
    let fresh = [];
    let holeAt = null;
    if (o.kind === 'bars' || o.kind === 'partial') {
      rows = pool.slice(Math.max(0, lo - o.overlap), lo + o.n);
      fresh = pool.slice(lo, lo + o.n);
    } else if (o.kind === 'live') {
      rows = pool.slice(lo, lo + (range.limit ?? 1200));
      fresh = rows;
    } else if (o.kind === 'hole') {
      // k connected bars after the tape, then FXCM bars that resume more than 30 days later.
      const prefix = pool.slice(lo, lo + o.k);
      const base = prefix.at(-1)?.time ?? range.from - 1;
      const j = firstAtOrAfter(base + P6_HOLE_DAYS * DAY_MS + 1);
      assert.ok(j < pool.length, 'the pool holds bars after the hole');
      rows = [...prefix, ...pool.slice(j, j + 20)];
      fresh = prefix;
      holeAt = pool[j].time;
    }
    lastReq = push({
      kind: 'req',
      outcome: o.kind,
      from: range.from,
      limit: range.limit,
      fresh: fresh.length,
      freshNewest: fresh.at(-1)?.time ?? null,
      reachesLive: fresh.length > 0 && fresh.at(-1).time >= liveEdge,
      holeAt,
      answer: null,
      hookAfter: null,
    });
    if (o.kind === 'error') return new Error('FXCM forward chunk failed');
    return rows.map(b => ({ ...b }));
  };
  const forwardEnd = (key, after) => {
    const a = spec.answers[ansIdx++] ?? 'none';
    if (lastReq) Object.assign(lastReq, { answer: a, hookAfter: after, hookKey: String(key) });
    if (a === 'live-edge') return { reason: 'live-edge' };
    if (a === 'hole') return { reason: 'hole', resumeAt: after + P6_HOOK_RESUME_MS };
    return undefined;
  };

  ctrl = createFakeReplayController({
    now,
    market: { symbol: `FXCM:${spec.symbol}`, timeframe: spec.tf, bars: P6_REVEALED },
    rawBars: pool.slice(0, P6_REVEALED),
    replayQueue: pool.slice(P6_REVEALED, P6_REVEALED + spec.queue),
    replayPlaying: true,
    loadRange,
  });
  ctrl.replayTickFetches = new Map();
  ctrl.replayTickSource = null;
  // Vendored collaborators of the patched endReplay and of replayPlay/replayPause, reduced to the
  // state the forward code reads (replayPlaying).
  ctrl.clearReplayTimer = function () {
    this.replayPlaying = false;
  };
  for (const n of ['settleFormingBar', 'dropTickFetches', 'restartNativeIndicators', 'restartChartTypeEngine']) ctrl[n] = () => {};
  ctrl.replayPlay = function () {
    ctrl.calls.push({ name: 'replayPlay', args: [] });
    if (!this.replayQueue) return;
    push({ kind: 'play', queue: this.replayQueue.length });
    this.replayPlaying = true;
  };
  m.bind(ctrl, forwardEnd);
  const pause = ctrl.replayPause;
  ctrl.replayPause = function () {
    push({ kind: 'pause', queue: this.replayQueue?.length ?? null });
    return pause.call(this);
  };
  const patchedEnd = ctrl.endReplay;
  Object.defineProperty(ctrl, 'endReplay', {
    configurable: true,
    value(reason, opts) {
      ctrl.calls.push({ name: 'endReplay', args: [reason, opts] });
      push({ kind: 'end', reason, queue: this.replayQueue?.length ?? null });
      return patchedEnd.call(this, reason, opts);
    },
  });
  // The queue drains when the last queued bar is revealed; logged before the patched completeReveal
  // runs its drained-queue rule.
  const patchedReveal = ctrl.completeReveal;
  Object.defineProperty(ctrl, 'completeReveal', {
    configurable: true,
    value(bar) {
      if (this.replayQueue && this.replayQueue.length === 0) push({ kind: 'drained' });
      return patchedReveal.call(this, bar);
    },
  });
  const emit = ctrl.events.emit;
  ctrl.events.emit = function (name, payload) {
    emit.call(this, name, payload);
    if (name === 'replay:forward-stalled') push({ kind: 'stall', payload: plain(payload), queue: ctrl.replayQueue?.length ?? null });
  };

  const definiteSoFar = () => log.some(e => e.kind === 'req' && (e.reachesLive || e.holeAt != null || e.answer === 'live-edge' || e.answer === 'hole'));
  const snapshots = [];
  const snap = label => {
    if (ctrl.replayQueue) snapshots.push({ t: ctrl.timers.now(), label, exhausted: ctrl.replayForwardExhausted, definite: definiteSoFar() });
  };
  let retries = 0;
  let retryAt = null;
  let playAt = null;
  let played = false;
  let handledStalls = 0;
  let userEnd = null;
  snap('start');
  for (let beat = 0; beat < P6_MAX_BEATS && ctrl.replayQueue; beat++) {
    const stalls = log.filter(e => e.kind === 'stall');
    if (stalls.length > handledStalls) {
      handledStalls = stalls.length;
      if (stalls.at(-1).payload.reason === 'error' && spec.retryAfterMs != null && retries < 2) retryAt = stalls.at(-1).t + spec.retryAfterMs;
      if (spec.playAfterStallMs != null && !played) playAt = stalls.at(-1).t + spec.playAfterStallMs;
    }
    if (playAt != null && ctrl.timers.now() >= playAt) {
      // The user presses Play on the stalled tape (no Retry): the queue drains and the stall
      // pauses again without a second notice.
      playAt = null;
      played = true;
      push({ kind: 'userPlay', queue: ctrl.replayQueue.length });
      ctrl.replayPlay();
      continue;
    }
    if (retryAt != null && ctrl.timers.now() >= retryAt) {
      // The Retry button of the stall notice: chart.replay.retryForward() → replayRetryForward().
      retryAt = null;
      retries += 1;
      const entry = push({ kind: 'retry', queue: ctrl.replayQueue.length });
      await ctrl.replayRetryForward();
      await ctrl.timers.flush();
      entry.after = { playing: ctrl.replayPlaying, queue: ctrl.replayQueue?.length ?? null };
      snap('retry');
      continue;
    }
    if (spec.endOnRetry && ctrl.timers.pending().length > 0) {
      // The user leaves Replay while a forward retry is pending.
      ctrl.endReplay('user', { restore: true, resume: true });
      userEnd = { t: ctrl.timers.now(), pendingAfter: ctrl.timers.pending().length };
      await ctrl.timers.advance(10_000);
      break;
    }
    if (ctrl.replayPlaying && ctrl.replayQueue.length > 0) {
      const q = ctrl.replayQueue.length;
      const idle = ctrl.timers.pending().length === 0 && !ctrl.replayForwardInflight;
      // Autoplay; skip ahead while nothing about forward loading can change (queue above the
      // 160-bar load threshold, or forward loading already ended).
      const steps = idle && ctrl.replayForwardExhausted ? Math.max(1, q) : idle && q > 161 ? q - 160 : 1;
      for (let i = 0; i < steps && ctrl.replayQueue && ctrl.replayPlaying; i++) ctrl.replayStep();
      // Let a forward chunk requested by the steps resolve at the request time, so retry delays are
      // measured from the failed answer (fake timers only drain microtasks after the clock moves).
      await ctrl.timers.flush();
      await ctrl.timers.advance(P6_BEAT_MS);
    } else {
      // Paused (or playing with nothing queued): jump to the next retry timer or the planned Retry or
      // Play click; stop when nothing is pending.
      const next = Math.min(ctrl.timers.pending()[0]?.at ?? Infinity, retryAt ?? Infinity, playAt ?? Infinity);
      if (!Number.isFinite(next)) break;
      await ctrl.timers.advance(Math.max(0, next - ctrl.timers.now()));
    }
    snap('beat');
  }
  return {
    log,
    snapshots,
    userEnd,
    runEnd: ctrl.timers.now(),
    liveEdge,
    pendingAtEnd: ctrl.timers.pending().length,
    ended: ctrl.replayQueue === null,
    logs: m.context.__logs.map(l => `${l.level}: ${l.args.join(' ')}`),
  };
}

// Check every clause of design Property 6 on one run. Returns [faults, coverage].
function checkForwardRun(run) {
  const { log } = run;
  const faults = [];
  const cover = { errorStall: 0, retry: 0, resumed: 0, resetThenFail: 0, finishedLive: 0, finishedHook: 0, holeStall: 0, holeStallDrained: 0, userEndCancel: 0, quietRestall: 0 };
  const idxOf = e => log.indexOf(e);
  const isDefiniteLive = e => e.kind === 'req' && (e.reachesLive || e.answer === 'live-edge');

  // Clause "replayForwardExhausted only when the newest appended bar reaches the live edge or the
  // provider reports live-edge or hole": at every observation while Replay runs, the flag is set
  // exactly when such a definite end has happened (a chunk with an internal hole is the provider
  // reporting a hole inside the chunk).
  for (const s of run.snapshots) {
    if (s.exhausted !== s.definite) faults.push(`exhausted=${s.exhausted} with definite end=${s.definite} at ${iso(s.t)} (${s.label})`);
  }

  let streak = 0;
  let succeededSinceFail = false;
  for (let i = 0; i < log.length; i++) {
    const e = log[i];
    if (e.kind === 'retry') {
      streak = 0;
      continue;
    }
    if (e.kind !== 'req') continue;
    const rest = log.slice(i + 1);
    const next = rest.find(x => x.kind === 'req');
    const boundary = rest.find(x => x.kind === 'retry' || x.kind === 'end');
    const boundaryFirst = boundary && (!next || boundary.seq < next.seq);
    if (e.fresh > 0) {
      // Clause "resetting the count after any success".
      if (streak > 0) succeededSinceFail = true;
      streak = 0;
      if (e.holeAt != null) {
        // Hole inside the chunk: the connected prefix is queued, no bar after the hole, and the
        // stall waits until the queue drains (one no-data notice then).
        const drained = rest.find(x => x.kind === 'drained');
        const stalls = rest.filter(x => x.kind === 'stall');
        if (drained) {
          const s = stalls[0];
          if (stalls.length !== 1 || s.payload.reason !== 'no-data' || s.seq < drained.seq) faults.push(`hole after ${e.fresh} bars at ${iso(e.holeAt)}: expected one no-data stall after the queue drained, got ${JSON.stringify(stalls.map(x => x.payload))}`);
          else if (s.payload.cursorTime !== e.freshNewest || s.payload.resumeAt !== e.holeAt) faults.push(`hole stall payload ${JSON.stringify(s.payload)}, expected cursorTime ${e.freshNewest} and resumeAt ${e.holeAt}`);
          else cover.holeStallDrained += 1;
        } else if (stalls.length > 0) {
          faults.push(`hole after ${e.fresh} bars: stall emitted while ${stalls[0].queue} bars were still queued`);
        }
      }
      continue;
    }
    if (e.holeAt != null || e.answer === 'live-edge' || e.answer === 'hole') {
      // A definite end on an empty chunk: no retry and no further forward request.
      if (next) faults.push(`forward request at ${iso(next.t)} after a definite end (${e.holeAt != null ? 'hole in chunk' : e.answer}) at ${iso(e.t)}`);
      if (e.holeAt != null || e.answer === 'hole') {
        // Clause "replayPause and replay:forward-stalled exactly once per stall ... on a hole answer".
        const k = idxOf(e);
        const stall = log.slice(k + 1).find(x => x.kind === 'stall');
        const resumeAt = e.holeAt ?? e.hookAfter + P6_HOOK_RESUME_MS;
        if (!stall || stall.t !== e.t || stall.payload.reason !== 'no-data') faults.push(`no immediate no-data stall after the hole answer at ${iso(e.t)}: ${JSON.stringify(stall ?? null)}`);
        else if (stall.payload.cursorTime !== e.from - 1 || stall.payload.resumeAt !== resumeAt) faults.push(`no-data stall payload ${JSON.stringify(stall.payload)}, expected cursorTime ${e.from - 1} and resumeAt ${resumeAt}`);
        else cover.holeStall += 1;
      }
      continue;
    }
    // An empty or failed chunk with no definite provider answer.
    streak += 1;
    if (streak === 1 && succeededSinceFail) cover.resetThenFail += 1;
    // Clause "retry an empty or failed chunk at most 3 times".
    if (streak > 4) faults.push(`failed forward request ${streak} in a row at ${iso(e.t)}: more than 3 retries`);
    if (streak <= 3) {
      // Clause "after about 0.6 s, 1.5 s and 4 s".
      const due = e.t + P6_DELAYS[streak - 1];
      const stall = rest.find(x => x.kind === 'stall');
      if (stall && (!next || stall.seq < next.seq) && !(boundaryFirst && boundary.seq < stall.seq)) faults.push(`stall after failure ${streak} of 4 at ${iso(e.t)} (only after the third retry)`);
      if (boundaryFirst && boundary.t <= due) {
        // The user retried or left Replay before the timer: checked by the retry and end clauses.
      } else if (run.runEnd >= due && (!next || next.t !== due)) {
        faults.push(`retry ${streak} after the failure at ${iso(e.t)}: expected after ${P6_DELAYS[streak - 1]} ms, got ${next ? `${next.t - e.t} ms` : 'none'}`);
      }
    } else if (streak === 4) {
      // Clause "replayPause and replay:forward-stalled exactly once per stall after the last retry".
      const k = idxOf(e);
      const stall = log.slice(k + 1).find(x => x.kind === 'stall');
      if (!stall || stall.t !== e.t || stall.payload.reason !== 'error' || (next && next.seq < stall.seq)) faults.push(`no error stall right after the third retry failed at ${iso(e.t)}: ${JSON.stringify(stall ?? null)}`);
      else if (stall.payload.cursorTime !== e.from - 1 || stall.payload.resumeAt !== null) faults.push(`error stall payload ${JSON.stringify(stall.payload)}, expected cursorTime ${e.from - 1} and resumeAt null`);
      else cover.errorStall += 1;
      // No further forward request until retryForward() (no automatic retry after the stall).
      if (next && !(boundaryFirst && boundary.kind === 'retry')) faults.push(`forward request at ${iso(next.t)} after the error stall without retryForward()`);
    }
  }

  // Clause "exactly once per stall": every notice is one of the stalls found above, each comes with
  // a replayPause, and there is no other notice.
  const stalls = log.filter(x => x.kind === 'stall');
  const expected = cover.errorStall + cover.holeStall + cover.holeStallDrained;
  if (stalls.length !== expected) faults.push(`${stalls.length} replay:forward-stalled notices, expected ${expected}: ${JSON.stringify(stalls.map(s => ({ t: iso(s.t), ...s.payload })))}`);
  for (const s of stalls) {
    if (log[idxOf(s) - 1]?.kind !== 'pause') faults.push(`replay:forward-stalled at ${iso(s.t)} without replayPause first`);
  }
  // A Play on a stalled tape that drains the queue pauses again (no second notice: counted above).
  for (const p of log.filter(x => x.kind === 'userPlay')) {
    const later = log.slice(idxOf(p) + 1);
    const drained = later.findIndex(x => x.kind === 'drained');
    if (drained >= 0 && later[drained + 1]?.kind === 'pause' && !later.slice(0, drained).some(x => x.kind === 'retry' || x.kind === 'req')) cover.quietRestall += 1;
  }

  // Clause "SHALL end Replay as finished only at the live edge".
  for (const end of log.filter(x => x.kind === 'end' && x.reason === 'finished')) {
    const before = log.slice(0, idxOf(end));
    const viaChunk = before.some(x => x.kind === 'req' && x.reachesLive);
    const viaHook = before.some(x => x.kind === 'req' && x.answer === 'live-edge');
    if (!viaChunk && !viaHook) faults.push(`endReplay('finished') at ${iso(end.t)} with no bar at the live edge ${iso(run.liveEdge)} and no live-edge answer`);
    else if (end.queue !== 0) faults.push(`endReplay('finished') with ${end.queue} bars still queued`);
    else if (viaChunk) cover.finishedLive += 1;
    else cover.finishedHook += 1;
    if (!before.some(isDefiniteLive)) faults.push('finished without a definite live end');
  }

  // endReplay cancels a pending retry: no timer is left and no forward request follows.
  if (run.userEnd) {
    const end = log.find(x => x.kind === 'end' && x.reason === 'user');
    const after = end ? log.slice(idxOf(end) + 1).filter(x => x.kind === 'req') : [];
    if (run.userEnd.pendingAfter !== 0) faults.push(`${run.userEnd.pendingAfter} timer(s) still pending right after endReplay('user')`);
    if (after.length > 0) faults.push(`forward request at ${iso(after[0].t)} after endReplay('user') at ${iso(run.userEnd.t)}`);
    if (run.pendingAtEnd !== 0) faults.push(`${run.pendingAtEnd} timer(s) pending 10 s after endReplay('user')`);
    if (run.userEnd.pendingAfter === 0 && after.length === 0) cover.userEndCancel += 1;
  }

  // retryForward() after an error stall restarts forward loading at once and resumes playback when
  // bars are queued.
  for (const r of log.filter(x => x.kind === 'retry')) {
    const next = log.slice(idxOf(r) + 1).find(x => x.kind === 'req');
    if (!next || next.t !== r.t) faults.push(`retryForward() at ${iso(r.t)} did not request a forward chunk at once (next: ${next ? iso(next.t) : 'none'})`);
    else cover.retry += 1;
    // (A retried chunk that ends in a new stall, for example a hole answer, pauses again.)
    const restalled = log.slice(idxOf(r) + 1).some(x => x.kind === 'stall' && x.t === r.t);
    if (r.after.queue > 0 && !r.after.playing && !restalled) faults.push(`retryForward() at ${iso(r.t)} left playback paused with ${r.after.queue} bars queued`);
    else if (r.after.playing) cover.resumed += 1;
  }
  return [faults, cover];
}

const p6Outcome = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('bars'), n: fc.integer({ min: 4, max: 25 }), overlap: fc.integer({ min: 0, max: 2 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('partial'), n: fc.integer({ min: 1, max: 3 }), overlap: fc.constant(0) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('empty') }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('error') }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('live') }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('hole'), k: fc.integer({ min: 0, max: 10 }) }) },
);
const p6Spec = fc.record({
  symbol: fc.constantFrom('XAUUSD', 'EURUSD', 'USOIL'),
  tf: fc.constantFrom('60', '240'),
  queue: fc.integer({ min: 161, max: 230 }),
  outcomes: fc.array(p6Outcome, { minLength: 1, maxLength: 8 }),
  tail: fc.constantFrom('bars', 'empty'),
  answers: fc.array(fc.constantFrom('none', 'none', 'none', 'none', 'live-edge', 'hole'), { maxLength: 8 }),
  retryAfterMs: fc.option(fc.integer({ min: 100, max: 3000 }), { nil: null }),
  endOnRetry: fc.constantFrom(false, false, false, true),
  playAfterStallMs: fc.option(fc.integer({ min: 50, max: 2000 }), { nil: null }),
  seed: fc.nat(40),
});

describe('Property 6: Replay forward loading retries and stops only on a definite end', () => {
  let methods;
  before(() => {
    methods = compileForwardMethods();
    for (const n of ['replayLoadForward', 'replayRetryForward', 'replayForwardStall', 'replayAwaitForward']) {
      assert.ok(methods.added.includes(n), `vela-patches/replay.mjs defines ${n} (added methods: ${methods.added.join(', ')})`);
    }
  });

  /**
   * Property 6: Bug Condition - Replay forward loading retries and stops only on a definite end
   * **Validates: Requirements 2.8**
   */
  test('P6 vela: exhausted only on a definite end, at most 3 retries at 0.6/1.5/4 s, one stall notice per stall, finished only at the live edge, endReplay cancels retries, retryForward restarts', async () => {
    const total = { runs: 0, errorStall: 0, retry: 0, resumed: 0, resetThenFail: 0, finishedLive: 0, finishedHook: 0, holeStall: 0, holeStallDrained: 0, userEndCancel: 0, quietRestall: 0 };
    await fc.assert(
      fc.asyncProperty(p6Spec, async spec => {
        const run = await runForwardCase(methods, spec);
        const [faults, cover] = checkForwardRun(run);
        const brief = run.log.map(e => (e.kind === 'req' ? `req@${e.t - run.log[0].t}:${e.outcome}/${e.fresh}${e.answer ? `/${e.answer}` : ''}` : e.kind === 'stall' ? `stall@${e.t - run.log[0].t}:${e.payload.reason}` : `${e.kind}@${e.t - run.log[0].t}${e.reason ? `:${e.reason}` : ''}`));
        assert.deepEqual(faults, [], `${spec.symbol}·FXCM ${spec.tf}: ${JSON.stringify({ spec, log: brief, logs: run.logs })}`);
        total.runs += 1;
        for (const k of Object.keys(cover)) total[k] += cover[k];
      }),
      { numRuns: NUM_RUNS },
    );
    // The generated runs reach every clause.
    for (const k of Object.keys(total)) assert.ok(total[k] > 0, `coverage: ${k} reached in no run (${JSON.stringify(total)})`);
  });
});

// --- Property 8: lower-timeframe switch during Replay (vela-patches/replay.mjs canChangeReplayResolution) ---
//
// The code under test is the patched canChangeReplayResolution (design section 11), compiled once
// from chunk-P5CV6FJE patched with the current modules in build order and bound to a fresh
// createFakeReplayController per case. Each case is a Replay on a higher timeframe asked whether it
// may switch to a lower one; the loader answers the method's one range request with a generated
// result. Three hook modes:
//   - 'fxcm': fxcm| key, test hooks installed. __ncSeriesGap answers with the shipped rule
//     (classifyBarGap of desktop/fxcm/canonical-bars.mjs, which the WebView hook mirrors by parity,
//     Property 1) and __ncSeriesBarEnd with fxcmPeriodEnd. The oracle is the fixtures' independent
//     D1 counter: expectedGapClass(tf, refMissingUnits(...)) !== 'hole'.
//   - 'other': ctrader| key, the same hooks installed; they answer undefined for this key.
//   - 'none': no hooks in the context (fxcm| or ctrader| key).
//   For 'other' and 'none' the oracle is the provider-agnostic bound of Property 8: two bars connect
//   when they are at most 7 days (intraday), 10 days (D), 35 days (W) or 100 days (M) apart.

// Timeframes in order of bar length: native and the custom 10, 45 and 180 minutes.
const P8_TFS = Object.freeze(['1', '3', '5', '10', '15', '30', '45', '60', '120', '180', '240', 'D', 'W', 'M']);
const P8_CUSTOM = new Set(['10', '45', '180']);
const P8_PAIRS = Object.freeze(P8_TFS.flatMap(cur => P8_TFS.filter(next => timeframeToMs(next) < timeframeToMs(cur)).map(next => Object.freeze({ cur, next }))));
const P8_SYMBOLS = Object.freeze(['XAUUSD', 'EURUSD', 'USOIL', 'NAS100', 'AAPL.US', 'BTCUSD']);
const P8_LIMIT = 38;
const P8_REVEALED = 40;
const P8_QUEUED = 8;

// Unit of a generated offset: trading days for intraday and D, weeks on W, months on M.
const p8UnitMs = tf => (tf === 'W' ? 7 * DAY_MS : tf === 'M' ? 30 * DAY_MS : DAY_MS);
// minRequired of design section 11 (Property 8): 6 bars on W and M, 15 on D, 30 intraday.
const p8MinRequired = tf => (tf === 'W' || tf === 'M' ? 6 : tf === 'D' ? 15 : 30);
// The provider-agnostic bound of Property 8. 2 × the bar length never exceeds it for these timeframes.
const p8WindowMs = tf => (tf === 'M' ? 100 : tf === 'W' ? 35 : tf === 'D' ? 10 : 7) * DAY_MS;

// Test hooks for fxcm| keys (design section 10); undefined for every other key.
function p8TfOfKey(key) {
  const [provider, ticker, tf] = String(key).split('|');
  return provider === 'fxcm' && P8_TFS.includes(tf) ? { ticker, tf } : null;
}
const P8_HOOKS = Object.freeze({
  __ncSeriesGap(key, a, b) {
    const k = p8TfOfKey(key);
    return k ? classifyBarGap(a, b, k.tf, k.ticker) : undefined;
  },
  __ncSeriesBarEnd(key, time) {
    const k = p8TfOfKey(key);
    return k ? fxcmPeriodEnd(time, k.tf) : undefined;
  },
});

function compileTfSwitchMethod() {
  const vendored = readVendoredChunk(P6_CHUNK);
  const src = patchedChunk(P6_CHUNK, P6_MODULES);
  const added = p6AddedMethods(src, vendored);
  assert.ok(added.includes('canChangeReplayResolution'), `vela-patches/replay.mjs defines canChangeReplayResolution (added methods: ${added.join(', ')})`);
  const scope = p6Scope(src);
  const template = {};
  const { context } = bindMethods(template, src, {
    names: ['canChangeReplayResolution'],
    functions: scope.functions,
    vars: scope.vars,
    timers: null,
    globals: { ...P8_HOOKS, isDataUnavailableError, isVariableDurationTimeframe },
  });
  const descriptor = Object.getOwnPropertyDescriptor(template, 'canChangeReplayResolution');
  return {
    context,
    bind(ctrl, hooks) {
      for (const [name, fn] of Object.entries(P8_HOOKS)) {
        if (hooks === 'none') delete context[name];
        else context[name] = fn;
      }
      context.__logs.length = 0;
      Object.defineProperty(ctrl, 'canChangeReplayResolution', descriptor);
    },
  };
}

// Bars of `tf` on the FXCM grid with the given start times.
const p8Bars = (symbol, tf, times, seed) => priceBars(times, { symbol, tf, seed });

// The loader result for one case, ascending, before any filtering by the method.
function p8LoaderBars(spec, cut) {
  const { symbol, pair: { next } } = spec;
  const l = spec.loader;
  const unit = p8UnitMs(next);
  const times = (to, count) => barTimes({ symbol, tf: next, to, count });
  let out;
  if (l.kind === 'reach') out = times(cut, l.count);
  else if (l.kind === 'before') out = times(cut - l.units * unit, l.count);
  else if (l.kind === 'hole') {
    const recent = times(cut, l.recent);
    out = times(recent[0] - l.units * unit, P8_LIMIT - l.recent).concat(recent);
  } else out = [];
  // A loader that overshoots `to` and also returns bars at or after the cut.
  if (spec.overshoot > 0 && out.length > 0) out = out.concat(barTimes({ symbol, tf: next, from: cut, count: spec.overshoot }));
  return p8Bars(symbol, next, out, spec.seed + 7);
}

// Independent oracle for "connects" (see the header of this section).
function p8Connects(spec, a, b) {
  const { next } = spec.pair;
  if (spec.hooks === 'fxcm') return expectedGapClass(next, refMissingUnits(a, b, next, spec.symbol)) !== 'hole';
  return b - a <= p8WindowMs(next);
}

const p8Units = fc.oneof(fc.integer({ min: 0, max: 12 }), fc.integer({ min: 13, max: 400 }));
const p8Count = fc.oneof({ weight: 3, arbitrary: fc.constant(P8_LIMIT) }, { weight: 2, arbitrary: fc.integer({ min: 1, max: P8_LIMIT - 1 }) });
const p8Loader = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('reach'), count: p8Count }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('before'), units: p8Units, count: p8Count }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('hole'), recent: fc.integer({ min: 1, max: P8_LIMIT - 1 }), units: p8Units }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('empty') }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('error') }) },
);
const p8Spec = fc.record({
  pair: fc.constantFrom(...P8_PAIRS),
  symbol: fc.constantFrom(...P8_SYMBOLS),
  hooks: fc.constantFrom('fxcm', 'fxcm', 'other', 'none'),
  noneProvider: fc.constantFrom('fxcm', 'ctrader'),
  // Revealed end: the end of the last revealed bar before a day between 2014-01-02 and 2026-11-30.
  endDay: fc.integer({ min: dayOf('2014-01-02'), max: dayOf('2026-11-30') }),
  endHour: fc.integer({ min: 0, max: 23 }),
  state: fc.constantFrom('queue', 'queue', 'queue', 'carry'),
  loader: p8Loader,
  overshoot: fc.constantFrom(0, 0, 0, 1, 2),
  seed: fc.nat(1000),
});

async function runTfSwitchCase(m, spec) {
  const { cur, next } = spec.pair;
  const curMs = timeframeToMs(cur);
  const provider = spec.hooks === 'other' ? 'ctrader' : spec.hooks === 'none' ? spec.noneProvider : 'fxcm';
  const market = { provider, symbol: `${provider.toUpperCase()}:${spec.symbol}`, timeframe: cur, bars: P8_REVEALED };
  const series = makeBars({ symbol: spec.symbol, tf: cur, to: spec.endDay * DAY_MS + spec.endHour * HOUR_MS, count: P8_REVEALED, seed: spec.seed });
  const last = series.at(-1).time;
  const queue = p8Bars(spec.symbol, cur, barTimes({ symbol: spec.symbol, tf: cur, from: last + 1, count: P8_QUEUED }), spec.seed + 3);
  // The cut: __ncSeriesBarEnd (fxcmPeriodEnd) for fxcm| keys with the hooks, else time + bar length.
  const hookEnd = spec.hooks === 'fxcm' ? fxcmPeriodEnd(last, cur) : undefined;
  const cut = Number.isFinite(hookEnd) && hookEnd > last ? hookEnd : last + curMs;
  const carry = spec.state === 'carry';
  const answer = p8LoaderBars(spec, cut);
  const ctrl = createFakeReplayController({
    market,
    rawBars: carry ? [] : series,
    replayQueue: carry ? null : queue,
    replayCarrying: carry ? { revealedEnd: cut, playing: false, cancelled: false, prevTimeframe: cur } : null,
    loadRange: () => (spec.loader.kind === 'error' ? new Error('loader failed') : answer),
  });
  m.bind(ctrl, spec.hooks);
  const snapshot = () => structuredClone({
    market: ctrl.config.market,
    rawBars: ctrl.rawBars,
    replayQueue: ctrl.replayQueue,
    replayCarrying: ctrl.replayCarrying,
    replayPlaying: ctrl.replayPlaying,
    replayLoading: ctrl.replayLoading,
    replayForwardExhausted: ctrl.replayForwardExhausted,
    generation: ctrl.generation,
  });
  const before = snapshot();
  const result = await ctrl.canChangeReplayResolution(next);
  await ctrl.timers.flush();
  return { ctrl, result, before, after: snapshot(), cut, cursorTime: carry ? Math.max(0, cut - curMs) : last, answer, logs: [...m.context.__logs] };
}

// Check every clause of design Property 8 on one case. Returns [faults, coverage].
function checkTfSwitchCase(spec, run) {
  const { next } = spec.pair;
  const faults = [];
  const minRequired = p8MinRequired(next);
  // Oracle: the bars the loader returned before the cut, the connected run back from the newest
  // one (0 when it does not connect to the cut), and the expected answer.
  const past = spec.loader.kind === 'error' ? [] : run.answer.filter(b => b.time < run.cut).sort((a, b) => a.time - b.time);
  let connectedRun = 0;
  if (past.length > 0 && p8Connects(spec, past.at(-1).time, run.cut)) {
    connectedRun = 1;
    for (let i = past.length - 1; i > 0 && p8Connects(spec, past[i - 1].time, past[i].time); i--) connectedRun++;
  }
  const expected = past.length >= minRequired && connectedRun >= minRequired;

  // The check asks the loader once, for the lower timeframe, for the 38 bars before the cut.
  const calls = run.ctrl.feed.loadRange.calls;
  if (calls.length !== 1) faults.push(`loader called ${calls.length} times, expected once`);
  else {
    if (String(calls[0].market.timeframe) !== next || calls[0].market.symbol !== run.before.market.symbol) faults.push(`loader asked for ${calls[0].market.symbol} ${calls[0].market.timeframe}, expected ${run.before.market.symbol} ${next}`);
    if (calls[0].range.to !== run.cut - 1 || calls[0].range.limit !== P8_LIMIT) faults.push(`loader range ${JSON.stringify(calls[0].range)}, expected {to: ${iso(run.cut - 1)}, limit: ${P8_LIMIT}}`);
  }
  // Clause "returns true exactly when the newest returned bar before the cut connects to the cut
  // and the connected run back from it holds at least minRequired bars".
  if (run.result !== expected) faults.push(`returned ${JSON.stringify(run.result)}, expected ${expected} (bars before the cut ${past.length}, connected run ${connectedRun}, minRequired ${minRequired})`);
  const notices = run.ctrl.events.of('replay:tf-unavailable');
  if (expected) {
    // On true: no notice.
    if (notices.length !== 0) faults.push(`replay:tf-unavailable emitted ${JSON.stringify(notices)} on an allowed switch`);
  } else {
    // Clause "when it returns false it SHALL emit replay:tf-unavailable": exactly once, naming the
    // lower timeframe, the current cursor and the usable bar count (the bars before the cut when
    // they are too few, else the connected run).
    const available = past.length < minRequired ? past.length : connectedRun;
    const want = { timeframe: next, cursorTime: run.cursorTime, available };
    if (notices.length !== 1) faults.push(`replay:tf-unavailable emitted ${notices.length} times, expected once`);
    else if (JSON.stringify(notices[0]) !== JSON.stringify(want)) faults.push(`replay:tf-unavailable payload ${JSON.stringify(notices[0])}, expected ${JSON.stringify(want)}`);
  }
  // No other event either way.
  const others = run.ctrl.events.emitted.filter(e => e.name !== 'replay:tf-unavailable');
  if (others.length) faults.push(`other events emitted: ${JSON.stringify(others.map(e => e.name))}`);
  // Clause "leave the timeframe, the cut and the queue unchanged" (and the revealed bars, the
  // carried cut and the playback state). The check also has no side effect when it allows the
  // switch: the switch itself is setMarket's job.
  for (const k of Object.keys(run.before)) {
    if (JSON.stringify(run.before[k]) !== JSON.stringify(run.after[k])) faults.push(`${k} changed`);
  }
  if (run.ctrl.calls.length) faults.push(`controller calls: ${JSON.stringify(run.ctrl.calls.map(c => c.name))}`);
  if (run.logs.some(l => l.level === 'error')) faults.push(`console errors: ${JSON.stringify(run.logs)}`);

  const cover = {
    allowed: expected ? 1 : 0,
    tooFew: !expected && past.length < minRequired ? 1 : 0,
    cutNotConnected: !expected && past.length >= minRequired && connectedRun === 0 ? 1 : 0,
    shortRun: !expected && past.length >= minRequired && connectedRun > 0 ? 1 : 0,
    allowedHook: expected && spec.hooks === 'fxcm' ? 1 : 0,
    refusedHook: !expected && spec.hooks === 'fxcm' && past.length >= minRequired ? 1 : 0,
    allowedNoHook: expected && spec.hooks !== 'fxcm' ? 1 : 0,
    refusedNoHook: !expected && spec.hooks !== 'fxcm' && past.length >= minRequired ? 1 : 0,
    custom: P8_CUSTOM.has(spec.pair.cur) || P8_CUSTOM.has(spec.pair.next) ? 1 : 0,
    calendar: ['D', 'W', 'M'].includes(next) ? 1 : 0,
    carry: spec.state === 'carry' ? 1 : 0,
    overshoot: spec.overshoot > 0 && past.length > 0 ? 1 : 0,
  };
  return [faults, cover];
}

describe('Property 8: Lower-timeframe switch needs connected bars at the cut', () => {
  let method;
  before(() => {
    method = compileTfSwitchMethod();
  });

  /**
   * Property 8: Bug Condition - Lower-timeframe switch needs connected bars at the cut
   * **Validates: Requirements 2.10**
   */
  test('P8 vela: canChangeReplayResolution allows a lower timeframe exactly when its bars connect to the cut in a long enough run, else one replay:tf-unavailable and nothing changes', async () => {
    const total = { runs: 0, allowed: 0, tooFew: 0, cutNotConnected: 0, shortRun: 0, allowedHook: 0, refusedHook: 0, allowedNoHook: 0, refusedNoHook: 0, custom: 0, calendar: 0, carry: 0, overshoot: 0 };
    await fc.assert(
      fc.asyncProperty(p8Spec, async spec => {
        const run = await runTfSwitchCase(method, spec);
        const [faults, cover] = checkTfSwitchCase(spec, run);
        const brief = { cut: iso(run.cut), answer: run.answer.length ? `${run.answer.length} bars ${iso(run.answer[0].time)}..${iso(run.answer.at(-1).time)}` : '[]', result: run.result, notices: run.ctrl.events.of('replay:tf-unavailable') };
        assert.deepEqual(faults, [], `${spec.symbol} ${spec.pair.cur} → ${spec.pair.next} (${spec.hooks}): ${JSON.stringify({ spec, ...brief })}`);
        total.runs += 1;
        for (const k of Object.keys(cover)) total[k] += cover[k];
      }),
      { numRuns: NUM_RUNS },
    );
    // The generated cases reach every clause.
    for (const k of Object.keys(total)) assert.ok(total[k] > 0, `coverage: ${k} reached in no case (${JSON.stringify(total)})`);
  });
});

// --- Vela endReplay tail reload (task 13.7, design section 11; Requirements 1.15, 2.9, 2.17) ---
//
// The patched endReplay (endReplayTailReload, endReplayCancelForward and endReplayResume pairs of
// vela-patches/replay.mjs) and every method vela-patches adds to EngineOrchestrator, bound to the
// fake controller. For a series the hooks answer for (FXCM keys here), needTailReload follows the
// live-edge rule replayTapeAtLiveEdge shared with the forward code of task 13.3, whatever
// replayForwardExhausted says: a user or finished exit with the tape before the live edge reloads
// the live tail once and replaces the series with it (no healGap across the gap); a tape at the live
// edge heals from its last bar and fetches no tail. Every other key equals the unfixed build (the
// task 1.6 copies of vela-patches on the vendored chunk).

const TR_CHUNK = 'chunk-P5CV6FJE.js';
const TR_MODULES = Object.freeze(['replay', 'series-guard']);
const TR_TF = '60';
const TR_TF_MS = HOUR_MS;
const TR_HOOKS = Object.freeze({
  __ncSeriesGap: (key, a, b) => (String(key).startsWith('fxcm|') ? (isEraJump(a, b) ? 'hole' : 'connected') : undefined),
  __ncSeriesForwardEnd: () => undefined,
  __ncSeriesBarEnd: () => undefined,
});

function compileEndReplay(src, vendored, hooks) {
  const names = [...new Set([...p6AddedMethods(src, vendored), 'endReplay'])];
  const scope = p6Scope(src);
  const active = { timers: null };
  class DelegatingDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(active.timers.now());
      else super(...args);
    }
    static now() {
      return active.timers.now();
    }
  }
  const timers = {
    setTimeout: (...args) => active.timers.setTimeout(...args),
    clearTimeout: id => active.timers.clearTimeout(id),
    Date: DelegatingDate,
  };
  const template = {};
  bindMethods(template, src, { names, functions: scope.functions, vars: scope.vars, timers, globals: { ...hooks, isDataUnavailableError, isVariableDurationTimeframe } });
  const descriptors = Object.fromEntries(names.map(n => [n, Object.getOwnPropertyDescriptor(template, n)]));
  return {
    names,
    bind(ctrl) {
      active.timers = ctrl.timers;
      Object.defineProperties(ctrl, descriptors);
    },
  };
}

// One exit. `edge`: 'at' (the tape ends one bar before the clock), 'before' (20 days before) or
// 'hole' (60 days before, with the forward code's hole end recorded).
async function runExit(m, c) {
  const now = FIXTURE_NOW;
  const ticker = c.symbol.split(':').at(-1).replace(/USDT$/, 'USD');
  const barsSymbol = ['EURUSD', 'XAUUSD', 'BTCUSD'].includes(ticker) ? ticker : 'EURUSD';
  const tapeTo = c.edge === 'at' ? now - TR_TF_MS : now - (c.edge === 'hole' ? 60 : 20) * DAY_MS;
  const tape = makeBars({ symbol: barsSymbol, tf: TR_TF, to: tapeTo, count: 80, seed: 3 });
  const live = makeBars({ symbol: barsSymbol, tf: TR_TF, to: now - TR_TF_MS, count: 400, seed: 7 });
  const ctrl = createFakeReplayController({
    now,
    market: { symbol: c.symbol, timeframe: TR_TF, bars: 50 },
    rawBars: tape.slice(0, 50),
    replayQueue: tape.slice(50),
    replayForwardExhausted: c.exhausted,
    loadRange: (market, range = {}) => (range.anchor === 'from' || range.from != null ? [] : live.slice(-(range.limit ?? 350))),
  });
  for (const n of ['clearReplayTimer', 'settleFormingBar', 'dropTickFetches', 'restartNativeIndicators', 'restartChartTypeEngine']) ctrl[n] = () => {};
  if (c.edge === 'hole') {
    ctrl._ncFwdEnd = 'hole';
    ctrl._ncFwdHole = { cursorTime: tape.at(-1).time, resumeAt: now - 10 * DAY_MS };
  }
  m.bind(ctrl);
  ctrl.endReplay(c.reason, { restore: true, resume: true });
  await ctrl.timers.flush();
  return {
    tape,
    live,
    loads: ctrl.feed.loadRange.calls.map(x => x.range),
    calls: ctrl.calls.map(x => ({ name: x.name, args: x.args })),
    rawBars: plain(ctrl.rawBars),
    events: ctrl.events.emitted,
    queue: ctrl.replayQueue,
    exhausted: ctrl.replayForwardExhausted,
    pendingTimers: ctrl.timers.pending().length,
  };
}

describe('Vela endReplay tail reload (task 13.7): needTailReload from the live edge', () => {
  let cur;
  const old = {};
  const curByHooks = {};
  before(async () => {
    const vendored = readVendoredChunk(TR_CHUNK);
    const src = patchedChunk(TR_CHUNK, TR_MODULES);
    assert.notEqual(extractMethod(src, 'EngineOrchestrator', 'endReplay'), extractMethod(vendored, 'EngineOrchestrator', 'endReplay'), 'endReplay under test is the patched one');
    assert.ok(extractMethod(src, 'EngineOrchestrator', 'endReplay').includes('this.replayTapeAtLiveEdge('), 'endReplay uses the shared live-edge rule');
    assert.ok(extractMethod(src, 'EngineOrchestrator', 'completeReveal').includes('this.replayTapeAtLiveEdge(bar.time)'), 'the drained-queue step uses the same rule');
    assert.ok(extractMethod(src, 'EngineOrchestrator', 'replayLoadForward').includes('this.replayTapeAtLiveEdge('), 'the forward code uses the same rule');
    cur = compileEndReplay(src, vendored, TR_HOOKS);
    const oldSrc = await legacy.legacyPatchedChunk(TR_CHUNK, [...TR_MODULES]);
    for (const [name, hooks] of Object.entries({ none: {}, 'fxcm-only': TR_HOOKS })) {
      old[name] = compileEndReplay(oldSrc, vendored, hooks);
      curByHooks[name] = compileEndReplay(src, vendored, hooks);
    }
  });

  test('FXCM key: exhausted true/false × tape at/before the live edge; the tail reload follows the live edge only', async () => {
    for (const reason of ['stopped', 'finished']) {
      for (const exhausted of [true, false]) {
        for (const edge of ['at', 'before', 'hole']) {
          const label = `FXCM:XAUUSD ${reason} exhausted=${exhausted} tape ${edge} the live edge`;
          const r = await runExit(cur, { symbol: 'FXCM:XAUUSD', reason, exhausted, edge });
          const heals = r.calls.filter(x => x.name === 'healGap');
          const tailLoads = r.loads.filter(x => x.anchor === undefined && x.from === undefined);
          assert.equal(r.loads.length, tailLoads.length, `${label}: no forward or heal request (${JSON.stringify(r.loads)})`);
          if (edge === 'at') {
            assert.equal(tailLoads.length, 0, `${label}: no tail reload`);
            assert.deepEqual(heals.map(x => x.args[0]), [r.tape.at(-1).time], `${label}: heals from the tape's last bar`);
            assert.deepEqual(r.rawBars, plain(r.tape), `${label}: the restored tape stays`);
          } else {
            assert.deepEqual(tailLoads, [{ limit: 350 }], `${label}: one live-tail reload`);
            assert.equal(heals.length, 0, `${label}: no healGap across the gap`);
            const swaps = r.calls.filter(x => x.name === 'setBarSeries');
            assert.deepEqual(swaps.at(-1).args[0], plain(r.live.slice(-350)), `${label}: the series is replaced by the live tail`);
            assert.deepEqual(r.rawBars, plain(r.live.slice(-350)), `${label}: no tape bar is joined to the live tail`);
            assert.ok(r.calls.filter(x => x.name === 'startLive').length >= 1, `${label}: live restarts`);
          }
          assert.deepEqual(r.events.filter(e => e.name === 'replay:end').map(e => e.payload), [{ reason }], `${label}: one replay:end`);
          assert.equal(r.queue, null, `${label}: the queue is cleared`);
          assert.equal(r.exhausted, true, `${label}: forward loading closed after the exit`);
          assert.equal(r.pendingTimers, 0, `${label}: no timer left`);
        }
      }
    }
  });

  test('FXCM key: a market exit (resume false) never reloads or heals', async () => {
    for (const edge of ['at', 'before']) {
      const r = await runExit({ bind: ctrl => {
        cur.bind(ctrl);
        const end = ctrl.endReplay;
        Object.defineProperty(ctrl, 'endReplay', { configurable: true, value(reason) { return end.call(this, reason, { restore: true, resume: false }); } });
      } }, { symbol: 'FXCM:XAUUSD', reason: 'market', exhausted: false, edge });
      assert.deepEqual(r.loads, [], `market exit, tape ${edge}: no request`);
      assert.equal(r.calls.filter(x => x.name === 'healGap' || x.name === 'startLive').length, 0, `market exit, tape ${edge}: no heal, no live restart`);
    }
  });

  test('non-FXCM keys: endReplay equals the unfixed build (no hook, FXCM-only hooks)', async () => {
    let reloads = 0;
    let heals = 0;
    for (const symbol of ['CTRADER:EURUSD', 'BINANCE:BTCUSDT', 'INDIA:NIFTY', 'PEPPERSTONE:XAUUSD']) {
      for (const hooks of ['none', 'fxcm-only']) {
        for (const reason of ['stopped', 'finished']) {
          for (const exhausted of [true, false]) {
            for (const edge of ['at', 'before']) {
              const c = { symbol, reason, exhausted, edge };
              const got = await runExit(curByHooks[hooks], c);
              const want = await runExit(old[hooks], c);
              assert.deepEqual(got, want, `${symbol} hooks=${hooks} ${reason} exhausted=${exhausted} tape ${edge}: differs from the unfixed build`);
              const tail = got.loads.filter(x => x.anchor === undefined && x.from === undefined).length;
              // The unfixed rule: reload only for a non-finished exit with forward loading open.
              assert.equal(tail, reason !== 'finished' && !exhausted ? 1 : 0, `${symbol} ${reason} exhausted=${exhausted}: pre-fix tail rule`);
              reloads += tail;
              heals += got.calls.filter(x => x.name === 'healGap').length;
            }
          }
        }
      }
    }
    assert.ok(reloads > 0 && heals > 0, `cases include tail reloads (${reloads}) and heals (${heals})`);
  });
});

// --- Property 9: Replay cut round trips (desktop/macos/tv-replay.js, design section 12) ---
//
// The code under test is desktop/macos/tv-replay.js run in vm (loaded once for the suite; each case
// installs it on a new chart, so the Replay state is per case): the replayStart wrapper that sets
// st.anchorEnd at a user start from the bar's period end (barEndOf), the setMarket wrapper that
// keeps st.anchorEnd across a timeframe switch, the loadReplayWindowAt override, the carried cut
// computeTvReplayCut(…, barEnd) and refinePartialIfNeeded. The fake orchestrator models what Vela
// does around them on a Replay timeframe switch, as in E10 (p0-exploration.test.mjs), and the
// model check below asserts that the cited Vela and build.mjs text still says so.
//
// Series: one XAUUSD·FXCM 1m series on the FXCM grid (helpers/p0-fixtures.mjs, 2025-12-01 to
// 2026-05-15: Dec 25 and Jan 1 closed, the 17:00 break, weekends, the US DST change of 2026-03-08),
// aggregated to every timeframe of the property, so the bars of all timeframes are consistent:
//   - 1m, 5m, 15m, 1H: UTC grid;
//   - 4H and custom 10, 45, 180 minutes: New York 17:00 grid, a bucket cut at the next trading-day
//     start (the provider's customBucketTime fallback grid for custom minutes, fxcm-provider.js);
//   - D: New York trading day; W: Saturday 17:00 New York; M: 17:00 New York before the 1st.
// The oracle below computes bucket starts and ends from the fixture calendar only; the test hooks
// answer with fxcmPeriodEnd from canonical-bars.mjs (native) and the provider's custom grid
// (custom minutes), and a precondition checks both against the oracle and the real provider hook.

const TV_REPLAY_SRC = new URL('../macos/tv-replay.js', import.meta.url);
const P9_TICKER = 'XAUUSD';
const P9_SYMBOL = `FXCM:${P9_TICKER}`;
// Timeframes of Property 9 (1W, D, 4H, 1H, 15m, 5m, 1m, custom 10, 45, 180) plus M (the M clause).
const P9_TFS = Object.freeze(['W', 'D', '240', '60', '15', '5', '1', '10', '45', '180', 'M']);
const P9_CUSTOM = new Set(['10', '45', '180']);
const P9_UTC = new Set(['1', '5', '15', '60']);
const P9_UP_TO_D = new Set(['D', '240', '180', '60', '45', '15', '10', '5', '1']);
// Anchors lie on bar ends in this range, so every timeframe has whole bars before the anchor and
// bars after it (the queue) inside the fixture series.
const P9_ANCHOR_MIN = Date.UTC(2026, 0, 2);
const P9_ANCHOR_MAX = Date.UTC(2026, 3, 30, 23);

// Oracle: FXCM bucket start of `t` on `tf`, from the fixture calendar.
function p9BucketStart(tf, t) {
  if (tf === 'M') return tradingMonthStartMs(tradingMonthOf(tradingDayOf(t)));
  if (tf === 'W') return tradingWeekStartMs(tradingWeekOf(tradingDayOf(t)));
  const ds = tradingDayStartMs(tradingDayOf(t));
  if (tf === 'D') return ds;
  const step = Number(tf) * MINUTE_MS;
  if (P9_UTC.has(tf)) return Math.floor(t / step) * step;
  return ds + Math.floor((t - ds) / step) * step;
}

// Oracle: the period end of the bar that starts at `start`, the start of the next FXCM bucket
// (calendar months on M).
function p9BucketEnd(tf, start) {
  if (tf === 'M') return tradingMonthStartMs(tradingMonthOf(tradingDayOf(start)) + 1);
  if (tf === 'W') return tradingWeekStartMs(tradingWeekOf(tradingDayOf(start)) + 1);
  const nextDay = tradingDayStartMs(tradingDayOf(start) + 1);
  if (tf === 'D') return nextDay;
  const step = Number(tf) * MINUTE_MS;
  if (P9_UTC.has(tf)) return start + step;
  return Math.min(start + step, nextDay);
}

function p9Aggregate(m1, tf) {
  if (tf === '1') return m1.map(b => ({ ...b }));
  const out = [];
  let cur = null;
  for (const b of m1) {
    const key = p9BucketStart(tf, b.time);
    if (!cur || cur.time !== key) {
      cur = { time: key, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
      out.push(cur);
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
    }
  }
  return out;
}

const p9TfOfKey = key => {
  const [prov, ticker, tf] = String(key).split('|');
  if (prov !== 'fxcm') return null;
  return { ticker, tf: String(tf ?? '').replace(/^1(?=[DWM]$)/, '') };
};

// Test series hooks (design section 10), for fxcm| keys only.
const P9_HOOKS = Object.freeze({
  __ncSeriesBarEnd(key, time) {
    const k = p9TfOfKey(key);
    if (!k || !Number.isFinite(time)) return undefined;
    let end;
    if (P9_CUSTOM.has(k.tf)) {
      // Provider rule for custom minutes: New York 17:00 grid, cut at the trading-day end.
      const ds = tradingDayStartMs(tradingDayOf(time));
      const step = Number(k.tf) * MINUTE_MS;
      end = Math.min(ds + Math.floor((time - ds) / step) * step + step, tradingDayStartMs(tradingDayOf(time) + 1));
    } else {
      end = fxcmPeriodEnd(time, k.tf);
    }
    return Number.isFinite(end) && end > time ? end : undefined;
  },
  __ncSeriesGap(key, a, b) {
    const k = p9TfOfKey(key);
    return k ? classifyBarGap(a, b, k.tf, k.ticker) : undefined;
  },
});

const p9Bar = b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
const p9Iso = ms => (ms == null ? null : iso(ms));
const p9Span = bars => (bars.length ? `${bars.length} bars ${iso(bars[0].time)}..${iso(bars.at(-1).time)}` : '0 bars');

// First index with time >= t (lower) or time > t (upper).
function p9Lower(arr, t) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].time < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function p9Upper(arr, t) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].time <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// The provider's range semantics (as E10): to-anchored ranges give the newest `limit` bars at or
// before `to`; from-anchored ranges the first `limit` bars in [from, to].
function p9Range(pool, range = {}) {
  if (range.anchor === 'from') {
    const i = p9Lower(pool, range.from ?? -Infinity);
    const j = p9Upper(pool, range.to ?? Infinity);
    return pool.slice(i, Math.min(j, i + (range.limit ?? Infinity)));
  }
  const j = p9Upper(pool, range.to ?? Infinity);
  const i0 = range.from == null ? 0 : p9Lower(pool, range.from);
  const i = range.limit != null ? Math.max(i0, j - range.limit) : i0;
  return pool.slice(i, j);
}

async function p9LoadTvReplay(timerGlobals) {
  const now = FIXTURE_NOW;
  class ClockDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(now);
      else super(...args);
    }
    static now() {
      return now;
    }
  }
  const window = Object.assign(new EventTarget(), { __ncActiveWorkspace: null, ...P9_HOOKS });
  const document = Object.assign(new EventTarget(), { readyState: 'complete', querySelector: () => null });
  vm.runInNewContext(await readFile(TV_REPLAY_SRC, 'utf8'), {
    window,
    document,
    Map,
    Set,
    Date: ClockDate,
    Math,
    Number,
    String,
    Array,
    Boolean,
    ...timerGlobals,
    ...P9_HOOKS,
  });
  return window.__ncTvReplay;
}

// One Replay chart: tv-replay.js installed on a fake XAUUSD·FXCM orchestrator (the E10 model) whose
// feed answers every range from `series[timeframe]`. The chart starts with a window of 900 bars at
// or before the start bar and 1,200 after it.
function p9Chart(api, series, startTf, startIdx) {
  const pool = tf => series[String(tf)] ?? [];
  const loads = [];
  const events = [];
  const chart = { market: { symbol: P9_SYMBOL, timeframe: startTf } };
  const first = pool(startTf);
  const o = {
    generation: 1,
    config: { market: { symbol: P9_SYMBOL, timeframe: startTf, bars: 500 }, live: true },
    rawBars: first.slice(Math.max(0, startIdx - 900), startIdx + 1200).map(p9Bar),
    replayQueue: null,
    replayLoading: null,
    replayCarrying: null,
    replayForwardExhausted: true,
    feed: {
      loadRange(market, range = {}) {
        const rows = p9Range(pool(market?.timeframe), range);
        loads.push({ timeframe: String(market?.timeframe), anchor: range.anchor ?? 'to', from: p9Iso(range.from), to: p9Iso(range.to), limit: range.limit, answered: p9Span(rows) });
        return Promise.resolve(rows.map(p9Bar));
      },
    },
    events: {
      emit(ev, p) {
        events.push({ ev, tf: o.config.market.timeframe, cursorTime: p9Iso(p?.cursorTime), partial: p?.partial });
      },
    },
    barIntervalMs() {
      return timeframeToMs(String(this.config.market.timeframe ?? '60'));
    },
    setBarSeries(next) {
      this.rawBars = next;
    },
    prefetchTicks() {},
    // The vendored startReplay cut: reveal every bar at or before opts.from.
    async replayStart(opts = {}) {
      const tape = this.replayQueue ? [...this.rawBars, ...this.replayQueue] : this.rawBars;
      let cut = 0;
      while (cut < tape.length && tape[cut].time <= opts.from) cut += 1;
      cut = Math.max(1, cut);
      this.replayQueue = tape.slice(cut);
      this.setBarSeries(tape.slice(0, cut));
      this.events.emit('replay:start', { cursorTime: tape[cut - 1].time, remaining: this.replayQueue.length });
    },
    endReplay() {
      this.replayQueue = null;
    },
    // Replaced by the tv-replay.js override.
    async loadReplayWindowAt() {
      return null;
    },
    // Vela setMarket + loadMarketInner for a Replay timeframe switch (see the E10 section comment),
    // with the patched carry of vela-patches/replay.mjs (task 13.5): revealedEnd is
    // __ncSeriesBarEnd(key of the current market, last revealed bar) when it answers a later time,
    // else time + barIntervalMs(); a carry whose carryFrom lies before the loaded window emits
    // replay:tf-unavailable and does not restart Replay.
    async setMarket(next = {}) {
      let revealedEnd = null;
      if (this.replayQueue && this.rawBars.length > 0) {
        const t = this.rawBars[this.rawBars.length - 1].time;
        const e = P9_HOOKS.__ncSeriesBarEnd(`fxcm|${P9_TICKER}|${this.config.market.timeframe}`, t);
        revealedEnd = Number.isFinite(e) && e > t ? e : t + this.barIntervalMs();
      }
      if (revealedEnd != null) this.endReplay(null, { restore: false, resume: false });
      this.generation += 1;
      const gen = this.generation;
      if (next.timeframe !== undefined) {
        this.config.market.timeframe = next.timeframe;
        chart.market.timeframe = next.timeframe;
      }
      if (revealedEnd == null) {
        this.rawBars = pool(this.config.market.timeframe).map(p9Bar);
        return;
      }
      const win = await this.loadReplayWindowAt(revealedEnd, gen);
      if (this.generation !== gen) return;
      if (Array.isArray(win) && win.length > 0) this.setBarSeries(win);
      const carryFrom = revealedEnd - this.barIntervalMs();
      if (this.rawBars.length > 0 && carryFrom >= this.rawBars[0].time) await this.replayStart({ from: carryFrom });
      else this.events.emit('replay:tf-unavailable', { cursorTime: carryFrom });
    },
  };
  chart.orchestrator = o;
  api.installTvReplayOnChart(chart);
  const snap = label => {
    const st = chart.__ncTvReplayState;
    return {
      label,
      tf: String(o.config.market.timeframe),
      anchorEnd: st.anchorEnd,
      partial: st.partial,
      unavailable: events.filter(e => e.ev === 'replay:tf-unavailable').length,
      revealed: (o.rawBars ?? []).map(p9Bar),
      queueHead: o.replayQueue?.[0]?.time ?? null,
    };
  };
  return { o, loads, events, snap };
}

// Consecutive duplicates removed (a switch to the current timeframe is not a switch), and the
// sequence ends on the starting timeframe (the round trip).
function p9Switches(startTf, raw) {
  const out = [];
  let cur = startTf;
  for (const tf of raw) {
    if (tf === cur) continue;
    out.push(tf);
    cur = tf;
  }
  if (cur !== startTf) out.push(startTf);
  return out;
}

async function p9Run(api, series, { startTf, startIdx, switches }) {
  const r = p9Chart(api, series, startTf, startIdx);
  await r.o.replayStart({ from: series[startTf][startIdx].time });
  const steps = [r.snap(`start ${startTf}`)];
  for (const tf of switches) {
    await r.o.setMarket({ timeframe: tf });
    // Let refinePartialIfNeeded (a floating promise on resolved feed answers) finish.
    await new Promise(resolve => setImmediate(resolve));
    steps.push(r.snap(`switch to ${tf}`));
  }
  return { ...r, steps };
}

// Faults of one step against Property 9 for the canonical anchor `anchor` (empty when it holds).
function p9StepFaults(step, start, { series, m1, anchor, startTf }) {
  const faults = [];
  const { tf, label } = step;
  const pool = series[tf];
  // Clause 1: anchorEnd stays unchanged on every timeframe switch without a step.
  if (step.anchorEnd !== anchor) faults.push(`${label}: anchorEnd ${p9Iso(step.anchorEnd)}, expected ${iso(anchor)} (no step was taken)`);
  // Index of the newest bar whose FXCM period end (oracle) is at or before the anchor, and the bar
  // that covers the anchor (opens before it and ends after it), if any.
  // Period ends grow with bar times, so only the newest bar at or before the anchor can end after it.
  const atOrBefore = p9Upper(pool, anchor);
  const k = atOrBefore > 0 && p9BucketEnd(tf, pool[atOrBefore - 1].time) > anchor ? atOrBefore - 2 : atOrBefore - 1;
  const nextBar = pool[k + 1] ?? null;
  const covering = nextBar && nextBar.time < anchor ? nextBar : null;
  if (k < 0) return [`${label}: no ${tf} bar ends at or before ${iso(anchor)} (fixture)`];
  // Clause 5: fxcmPeriodEnd (and the custom hook) equals the start of the next FXCM bucket for the
  // last whole bar and the covering bar.
  for (const b of [pool[k], covering].filter(Boolean)) {
    const hook = P9_HOOKS.__ncSeriesBarEnd(`fxcm|${P9_TICKER}|${tf}`, b.time);
    if (hook !== p9BucketEnd(tf, b.time)) faults.push(`${label}: the ${tf} period end of ${iso(b.time)} is ${p9Iso(hook)}, expected the next FXCM bucket start ${iso(p9BucketEnd(tf, b.time))}`);
  }
  let whole = step.revealed;
  let partialBar = null;
  if (covering && whole.length && whole.at(-1).time === covering.time) {
    partialBar = whole.at(-1);
    whole = whole.slice(0, -1);
  }
  // Clause 2: no revealed bar opens at or after anchorEnd.
  const late = step.revealed.filter(b => b.time >= anchor);
  if (late.length) faults.push(`${label}: ${late.length} revealed ${tf} bar(s) open at or after the anchor ${iso(anchor)}: ${late.slice(0, 3).map(b => iso(b.time)).join(', ')}`);
  // Clause 2: the whole revealed bars are exactly the series bars whose period end is at or before
  // anchorEnd: a run of the series that ends at pool[k], with official OHLCV (no developing bar).
  if (!whole.length) {
    faults.push(`${label}: no whole ${tf} bar revealed, expected a run ending ${iso(pool[k].time)}`);
  } else {
    const i0 = p9Lower(pool, whole[0].time);
    const want = pool.slice(i0, k + 1).map(p9Bar);
    if (JSON.stringify(whole) !== JSON.stringify(want)) {
      const last = whole.at(-1);
      faults.push(`${label}: the whole revealed ${tf} bars (${p9Span(whole)}, last ${JSON.stringify({ ...last, time: iso(last.time) })}) are not the series bars ${p9Span(want)} that end at or before ${iso(anchor)} (last ${JSON.stringify({ ...want.at(-1), time: iso(want.at(-1).time) })})`);
    }
  }
  // Clause 2: a partial bar only when anchorEnd falls inside a bar. It is the covering bar's
  // developing candle built from bars before the anchor only: its close is a 1m close before the
  // anchor, and its high and low stay inside the 1m range of [open time, anchor).
  if (partialBar) {
    const m = m1.slice(p9Lower(m1, covering.time), p9Lower(m1, anchor));
    const hi = Math.max(...m.map(b => b.high));
    const lo = Math.min(...m.map(b => b.low));
    if (!m.length) faults.push(`${label}: a partial ${tf} bar at ${iso(covering.time)} without any 1m bar before the anchor`);
    else if (partialBar.high > hi || partialBar.low < lo || !m.some(b => b.close === partialBar.close)) {
      faults.push(`${label}: the partial ${tf} bar ${JSON.stringify({ ...partialBar, time: iso(partialBar.time) })} uses data after the anchor ${iso(anchor)} (1m range before the anchor: high ${hi}, low ${lo}; whole bar ${JSON.stringify({ ...p9Bar(covering), time: iso(covering.time) })})`);
    }
    if (!step.partial) faults.push(`${label}: a developing ${tf} bar is shown but st.partial is false`);
  } else if (step.partial) {
    faults.push(`${label}: st.partial is true without a developing ${tf} bar${covering ? '' : ` (the anchor ${iso(anchor)} is on a ${tf} bar end)`}`);
  }
  // The carried cut happened: no switch fell back with replay:tf-unavailable.
  if (step.unavailable > 0) faults.push(`${label}: the carry emitted replay:tf-unavailable ${step.unavailable} time(s), so Replay did not restart on ${tf}`);
  // The queue starts at the first bar that ends after the anchor (the covering bar or the next bar).
  if (step.queueHead !== (nextBar?.time ?? null)) faults.push(`${label}: the queue starts ${p9Iso(step.queueHead)}, expected ${p9Iso(nextBar?.time)}`);
  // Clause 4: on timeframes up to D, the last revealed bar lies in trading day
  // nyTradingDayIndex(anchorEnd − 1) when that day has bars before the anchor.
  if (P9_UP_TO_D.has(tf)) {
    const day = tradingDayOf(anchor - 1);
    const dayHasBars = pool.slice(Math.max(0, k - 2000), p9Lower(pool, anchor)).some(b => tradingDayOf(b.time) === day);
    const last = step.revealed.at(-1);
    if (dayHasBars && (!last || tradingDayOf(last.time) !== day)) {
      faults.push(`${label}: the last revealed ${tf} bar ${p9Iso(last?.time)} is in trading day ${last ? dateOf(tradingDayOf(last.time)) : null}, expected ${dateOf(day)} (the day of anchorEnd − 1)`);
    }
  }
  // Clause 3: back on the starting timeframe the same bars are revealed as at the start.
  if (step !== start && tf === startTf) {
    const n = Math.min(step.revealed.length, start.revealed.length);
    if (n === 0 || JSON.stringify(step.revealed.slice(-n)) !== JSON.stringify(start.revealed.slice(-n)) || step.partial !== start.partial) {
      faults.push(`${label}: back on ${tf} the revealed bars ${p9Span(step.revealed)} (partial ${step.partial}) differ from the start ${p9Span(start.revealed)} (partial ${start.partial})`);
    }
  }
  return faults;
}

const p9Observed = run => ({
  steps: run.steps.map(s => ({
    label: s.label,
    anchorEnd: p9Iso(s.anchorEnd),
    partial: s.partial,
    revealed: p9Span(s.revealed),
    last: s.revealed.at(-1) ? { ...s.revealed.at(-1), time: iso(s.revealed.at(-1).time) } : null,
    queueHead: p9Iso(s.queueHead),
  })),
  loads: run.loads.length,
});

describe('Property 9: Replay cut round trips have zero drift on the FXCM grid', () => {
  // **Validates: Requirements 2.11**
  let api;
  let m1;
  const series = {};
  const eligible = {};
  const timers = new Set();
  const timerGlobals = {
    setTimeout(fn, ms, ...args) {
      const h = setTimeout(() => {
        timers.delete(h);
        fn(...args);
      }, ms);
      timers.add(h);
      return h;
    },
    clearTimeout(h) {
      timers.delete(h);
      clearTimeout(h);
    },
  };

  before(async () => {
    m1 = makeBars({ symbol: P9_TICKER, tf: '1', from: '2025-12-01', to: '2026-05-15', price: { start: 4200, end: 3900 }, seed: 909 });
    for (const tf of P9_TFS) {
      series[tf] = p9Aggregate(m1, tf);
      // Start bars: their period end lies in the anchor range and a bar follows them.
      eligible[tf] = [];
      series[tf].forEach((b, i) => {
        const end = p9BucketEnd(tf, b.time);
        if (i > 0 && i + 1 < series[tf].length && end >= P9_ANCHOR_MIN && end <= P9_ANCHOR_MAX) eligible[tf].push(i);
      });
    }
    api = await p9LoadTvReplay(timerGlobals);
  });
  after(() => {
    for (const h of timers) clearTimeout(h);
    timers.clear();
  });

  test('model and fixtures: the Vela carry model, the FXCM grid of every timeframe and the period-end hooks', async () => {
    // The fake orchestrator's Vela parts still match the Vela sources (as in E10).
    const vendored = readVendoredChunk(P6_CHUNK);
    const patched = patchedChunk(P6_CHUNK, P6_MODULES);
    const buildSrc = await readFile(new URL('../../build.mjs', import.meta.url), 'utf8');
    assert.match(vendored, /barIntervalMs\(\) \{\s*return timeframeToMs\(this\.config\.market\.timeframe \?\? "60"\);/, 'Vela barIntervalMs() is still timeframeToMs(timeframe)');
    assert.match(vendored, /while \(cut < tape\.length && tape\[cut\]\.time <= opts\.from\) cut \+= 1;/, 'the vendored startReplay still reveals every bar at or before opts.from');
    assert.match(vendored, /this\.replayStart\(\{ from: carryFrom \}\)/, 'loadMarketInner still restarts a carried Replay with replayStart({from: carryFrom})');
    assert.match(vendored, /const carryFrom = carry \? carry\.revealedEnd - this\.barIntervalMs\(\) : 0;/, 'carryFrom is still revealedEnd − barIntervalMs()');
    assert.match(patched, /this\.endReplay\(null, \{ restore: false, resume: false \}\);/, 'the patched setMarket still ends the old Replay with endReplay(null) on a carry');
    assert.ok(
      patched.includes('revealedEnd: ((t) => { let e; try { e = typeof globalThis.__ncSeriesBarEnd === "function" ? globalThis.__ncSeriesBarEnd(typeof ncSeriesKeyOf === "function" ? ncSeriesKeyOf(m) : "", t) : void 0; } catch { e = void 0; } return Number.isFinite(e) && e > t ? e : t + this.barIntervalMs(); })(this.rawBars[this.rawBars.length - 1].time)'),
      'the patched carry still takes revealedEnd from __ncSeriesBarEnd of the current market',
    );
    assert.match(patched, /const carryNow = carry != null && this\.rawBars\.length > 0 && carryFrom >= this\.rawBars\[0\]\.time;\s*if \(carry && !carryNow\) \{/, 'the patched loadMarketInner still refuses a carry whose carryFrom lies before the window');
    assert.match(buildSrc, /const winBars = await this\.loadReplayWindowAt\(pendingReplayEnd, gen\);/, 'the patched loadMarketInner still loads the Replay window before the carried replayStart');

    // The aggregated bars sit on the fixture's FXCM grid (custom minutes on the New York grid).
    for (const tf of P9_TFS) {
      const anchor = P9_CUSTOM.has(tf) ? 'ny' : 'utc';
      const times = barTimes({ symbol: P9_TICKER, tf, from: '2025-12-01', to: '2026-05-15', anchor });
      // barTimes keeps bars that open on or after 2025-12-01 00:00Z; the aggregate also holds the
      // bar (4H, D, W, M, custom) whose bucket opened the evening before and holds the first 1m bars.
      const got = series[tf].map(b => b.time).filter(t => t >= Date.UTC(2025, 11, 1));
      const want = times;
      assert.deepEqual(got.map(iso), want.map(iso), `${tf}: the aggregated bars are on the FXCM grid of p0-fixtures`);
      assert.ok(eligible[tf].length > 0, `${tf}: start bars exist in the anchor range`);
    }
    // Clause 5: fxcmPeriodEnd (native) and the custom hook equal the start of the next FXCM bucket
    // for every bar (calendar months on M, the DST change on 4H and the custom grids).
    for (const tf of P9_TFS) {
      for (const b of series[tf]) {
        const want = p9BucketEnd(tf, b.time);
        const got = P9_HOOKS.__ncSeriesBarEnd(`fxcm|${P9_TICKER}|${tf}`, b.time);
        if (got !== want) assert.fail(`${tf} bar ${iso(b.time)}: period end ${p9Iso(got)}, expected ${iso(want)}`);
      }
    }
    assert.equal(iso(p9BucketEnd('M', series.M.find(b => iso(b.time) === '2026-01-31T22:00:00.000Z').time)), '2026-02-28T22:00:00.000Z', 'the February 2026 M bar ends Feb 28 17:00 New York');
    // The test hook agrees with the real provider hook (fxcm-provider.js in the harness) on every
    // bar from 2026-02-23 to 2026-03-14 (across the DST change), 1m sampled.
    const { h } = await liveHarness();
    try {
      const real = hooksOf(h);
      const from = Date.UTC(2026, 1, 23);
      const to = Date.UTC(2026, 2, 14);
      for (const tf of P9_TFS) {
        const bars = series[tf].filter(b => b.time >= from && b.time < to);
        for (const [i, b] of bars.entries()) {
          if (tf === '1' && i % 37 !== 0) continue;
          const key = `fxcm|${P9_TICKER}|${tf}`;
          const got = real.end(key, b.time);
          if (got !== P9_HOOKS.__ncSeriesBarEnd(key, b.time)) assert.fail(`${tf} bar ${iso(b.time)}: the provider hook answers ${p9Iso(got)}, the test hook ${p9Iso(P9_HOOKS.__ncSeriesBarEnd(key, b.time))}`);
        }
      }
    } finally {
      stopTimers(h);
    }
  });

  test('Property 9: switches over 1W, D, 4H, 1H, 15m, 5m, 1m, M and custom 10, 45, 180 minutes keep anchorEnd and the revealed bars', async () => {
    const arb = fc
      .record({
        startTf: fc.constantFrom(...P9_TFS),
        pick: fc.nat(),
        raw: fc.array(fc.constantFrom(...P9_TFS), { minLength: 1, maxLength: 6 }),
      })
      .map(({ startTf, pick, raw }) => ({ startTf, startIdx: eligible[startTf][pick % eligible[startTf].length], switches: p9Switches(startTf, raw) }));
    await fc.assert(
      fc.asyncProperty(arb, async c => {
        const startBar = series[c.startTf][c.startIdx];
        // The canonical anchor: the period end of the start bar (an anchor on a bar end).
        const anchor = p9BucketEnd(c.startTf, startBar.time);
        const run = await p9Run(api, series, c);
        const [start] = run.steps;
        const faults = [];
        for (const step of run.steps) faults.push(...p9StepFaults(step, start, { series, m1, anchor, startTf: c.startTf }));
        assert.deepEqual(faults, [], `start ${c.startTf} at ${iso(startBar.time)} (anchor ${iso(anchor)}), switches ${c.switches.join(' → ')}: ${JSON.stringify(p9Observed(run))}`);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // The M clause: a cut on the M bar end reveals D through the month's last trading day and no bar
  // of the next month, on every timeframe of the round trip.
  test('Property 9 on M: every M cut from January to April 2026 reveals D through the last trading day of the month and nothing of the next month', async () => {
    const months = series.M.filter(b => p9BucketEnd('M', b.time) >= P9_ANCHOR_MIN && p9BucketEnd('M', b.time) <= P9_ANCHOR_MAX);
    assert.equal(months.length, 4, `four M cuts (${months.map(b => iso(b.time)).join(', ')})`);
    for (const mBar of months) {
      const anchor = p9BucketEnd('M', mBar.time);
      const month = tradingMonthOf(tradingDayOf(mBar.time));
      const lastDay = Math.max(...series.D.filter(b => tradingMonthOf(tradingDayOf(b.time)) === month).map(b => tradingDayOf(b.time)));
      for (const switches of [['D', 'M'], ['1', 'D', '240', 'W', 'M']]) {
        const run = await p9Run(api, series, { startTf: 'M', startIdx: series.M.indexOf(mBar), switches });
        const faults = [];
        for (const step of run.steps) {
          faults.push(...p9StepFaults(step, run.steps[0], { series, m1, anchor, startTf: 'M' }));
          // No revealed bar of the next month on any timeframe.
          const next = step.revealed.filter(b => tradingMonthOf(tradingDayOf(b.time)) > month);
          if (next.length) faults.push(`${step.label}: ${next.length} ${step.tf} bar(s) of the next month revealed: ${next.slice(0, 3).map(b => iso(b.time)).join(', ')}`);
          // On D, the last revealed bar is the month's last trading day.
          if (step.tf === 'D') {
            const got = step.revealed.at(-1) ? tradingDayOf(step.revealed.at(-1).time) : null;
            if (got !== lastDay) faults.push(`${step.label}: the last revealed D bar is trading day ${got == null ? null : dateOf(got)}, expected ${dateOf(lastDay)}`);
          }
        }
        assert.deepEqual(faults, [], `M cut ${iso(mBar.time)} (anchor ${iso(anchor)}), switches ${switches.join(' → ')}: ${JSON.stringify(p9Observed(run))}`);
      }
    }
  });
});

// --- Replay exit (task 14.4, design section 12; Requirements 2.9, 2.17) ---
//
// The code under test is the atomic exit of desktop/macos/tv-replay.js (the endReplay override with
// {restore: true, resume: true}), loaded in vm with a fixed clock (FIXTURE_NOW, Tue 2026-12-22
// 16:30Z) and a fake orchestrator as in E8c. The oracle for needTail (task 14.2):
//   needTail = reason !== 'finished' && a loadRange exists && (
//     replayForwardExhausted === false                               (today's rule, every key)
//     || (FXCM key && the tape does not reach the live edge))
// where the tape reaches the live edge when its last bar is at or after
// now − max(4 × bar ms, 240 s), or with the market closed when _ncFwdEnd === 'live-edge' or
// __ncSeriesForwardEnd(key, lastTime) answers {reason: 'live-edge'}. Non-FXCM keys keep today's rule.
// Tape and live bars carry a `src` tag, so a frame that mixes them is visible even when their times
// overlap (a tape at the live edge).

const EX_TF_MS = 15 * MINUTE_MS;
const EX_LIVE_EDGE = FIXTURE_NOW - Math.max(4 * EX_TF_MS, 240_000);
const EX_OLD_TAPE_END = Date.UTC(2026, 11, 10, 12, 0);
const EX_KEYS = Object.freeze({
  fxcm: Object.freeze({ symbol: 'FXCM:XAUUSD', ticker: 'XAUUSD', key: 'fxcm|XAUUSD|15', fxcm: true }),
  ctrader: Object.freeze({ symbol: 'CTRADER:EURUSD', ticker: 'EURUSD', key: 'ctrader|EURUSD|15', fxcm: false }),
});
// edge: the tape ends inside the live window; behind: days old with no live-edge answer;
// closed-hook: days old and __ncSeriesForwardEnd answers live-edge (market closed);
// closed-fwd-end: days old and the forward code recorded _ncFwdEnd = 'live-edge'.
const EX_TAPES = Object.freeze(['edge', 'behind', 'closed-hook', 'closed-fwd-end']);
const EX_REVEALED = 300;

// Per-case answer of the __ncSeriesForwardEnd test hook. In the closed-hook case it answers every
// key, so a non-FXCM key that still reloaded would show that its rule depends on the hook.
const exEnv = { forwardEnd: null, forwardCalls: [] };
const EX_HOOKS = Object.freeze({
  __ncSeriesGap(key, a, b) {
    return String(key).startsWith('fxcm|') ? classifyBarGap(a, b, '15', 'XAUUSD') : undefined;
  },
  __ncSeriesForwardEnd(key, after) {
    exEnv.forwardCalls.push({ key, after });
    return exEnv.forwardEnd ?? undefined;
  },
});

async function exLoadTvReplay() {
  const now = FIXTURE_NOW;
  class ClockDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(now);
      else super(...args);
    }
    static now() {
      return now;
    }
  }
  const window = Object.assign(new EventTarget(), { __ncActiveWorkspace: null, ...EX_HOOKS });
  const document = Object.assign(new EventTarget(), { readyState: 'complete', querySelector: () => null });
  vm.runInNewContext(await readFile(TV_REPLAY_SRC, 'utf8'), {
    window,
    document,
    setTimeout,
    clearTimeout,
    Map,
    Set,
    Date: ClockDate,
    Math,
    Number,
    String,
    Array,
    Boolean,
    ...EX_HOOKS,
  });
  return window.__ncTvReplay;
}

const exTag = (bars, src) => bars.map(b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, src }));
const exSpan = bars => (bars.length ? `${bars.length} bars ${iso(bars[0].time)}..${iso(bars.at(-1).time)}` : '0 bars');
const exSources = bars => [...new Set(bars.map(b => b.src))].sort().join('+') || 'none';

function exFixtures() {
  const out = {};
  for (const [name, k] of Object.entries(EX_KEYS)) {
    out[name] = {
      edge: exTag(makeBars({ symbol: k.ticker, tf: '15', to: FIXTURE_NOW, count: 500, seed: name === 'fxcm' ? 141 : 142 }), 'tape'),
      old: exTag(makeBars({ symbol: k.ticker, tf: '15', to: EX_OLD_TAPE_END, count: 500, seed: name === 'fxcm' ? 143 : 144 }), 'tape'),
      live: exTag(makeBars({ symbol: k.ticker, tf: '15', to: FIXTURE_NOW + EX_TF_MS, count: 500, seed: name === 'fxcm' ? 145 : 146 }), 'live'),
    };
  }
  return out;
}

const exNeedTail = c => c.reason !== 'finished' && (!c.exhausted || (EX_KEYS[c.key].fxcm && c.tape === 'behind'));

async function exRun(api, fx, c) {
  const k = EX_KEYS[c.key];
  const tape = c.tape === 'edge' ? fx[c.key].edge : fx[c.key].old;
  const revealed = tape.slice(0, EX_REVEALED);
  const queue = tape.slice(EX_REVEALED);
  const liveRows = c.fresh === 'empty' ? [] : fx[c.key].live;
  exEnv.forwardEnd = c.tape === 'closed-hook' ? { reason: 'live-edge' } : null;
  exEnv.forwardCalls = [];

  const log = [];
  const fetches = [];
  const frames = [];
  const loadRangeSpy = via => (market, range) => {
    fetches.push({ via, symbol: market?.symbol, timeframe: market?.timeframe, range: plain(range ?? null) });
    return Promise.resolve(liveRows.map(b => ({ ...b })));
  };
  let vp = { barSpacing: 9, rightOffset: 6 };
  const pp = { manualScale: null, scale: { min: 0, max: 1 }, scaleTarget: { min: 0, max: 1 }, initialized: true };
  const r = {
    bars: revealed.slice(),
    input: { el: { addEventListener() {} } },
    coords: { width: 1280, spacingScale: 1, getViewport: () => ({ ...vp }), setViewport(next) { vp = { ...next }; } },
    scene: { panes: new Map([['price', pp]]), style: { margins: { right: 10 } } },
    applyViewport(next) { vp = { ...next }; },
    computeScales() {
      pp.scaleTarget = { min: Math.min(...r.bars.map(b => b.low)), max: Math.max(...r.bars.map(b => b.high)) };
    },
    easeScales() {},
    setBars(next) {
      frames.push(next.map(b => ({ ...b })));
      r.bars = next;
    },
    axisScaleButtons: { reposition() {} },
    scheduler: { invalidate() {} },
    emitViewportChange() {},
  };
  const store = { series: new Map([[k.key, revealed.slice()]]), coveredFrom: new Map([[k.key, revealed[0].time]]) };
  const storeBefore = store.series.get(k.key);
  let retryFired = 0;
  const o = {
    generation: 1,
    config: { market: { symbol: k.symbol, timeframe: '15', bars: 500 }, live: true },
    rawBars: revealed.slice(),
    replayQueue: queue.slice(),
    replayDepth: { bars: 500 },
    replayForwardExhausted: c.exhausted,
    replayForwardInflight: null,
    replayForming: null,
    // Forward retry state of vela-patches/replay.mjs, as left by a stall (task 13.3).
    _ncFwdTimer: setTimeout(() => { retryFired += 1; }, 5),
    _ncFwdTries: 2,
    _ncFwdEnd: c.tape === 'closed-fwd-end' ? 'live-edge' : 'error',
    _ncFwdHole: c.tape === 'closed-fwd-end' ? null : { gapFrom: tape.at(-1).time, resumeAt: tape.at(-1).time + 40 * DAY_MS },
    _ncFwdStalled: true,
    _ncFwdResume: true,
    feed: { inner: { loadRange: loadRangeSpy('feed.inner.loadRange') }, loadRange: loadRangeSpy('feed.loadRange'), store },
    events: { emit(ev, p) { log.push({ ev, reason: p?.reason }); } },
    barIntervalMs() { return EX_TF_MS; },
    clearReplayTimer() {},
    dropTickFetches() {},
    setBarSeries(next, opts) {
      log.push({ ev: 'setBarSeries', bars: next.map(b => ({ ...b })), opts: plain(opts ?? null) });
      this.rawBars = next;
      r.setBars(next);
    },
    restartBarConsumers() { log.push({ ev: 'restartBarConsumers' }); },
    startLive() { log.push({ ev: 'startLive' }); },
    stopLive() { log.push({ ev: 'stopLive' }); },
    loadLiveTailAfterReplay() { log.push({ ev: 'legacyTailReload' }); },
    endReplay(reason) { log.push({ ev: 'vendoredEndReplay', reason }); },
  };
  const chart = { market: { symbol: k.symbol, timeframe: '15' }, renderer: { renderer: r, set() {} }, orchestrator: o };
  api.installTvReplayOnChart(chart);

  o.endReplay(c.reason, { restore: true, resume: true });
  await new Promise(resolve => setTimeout(resolve, 20));
  await new Promise(resolve => setImmediate(resolve));
  return { o, k, tape, liveRows, log, fetches, frames, store, storeBefore, retryFired };
}

function exFaults(c, run) {
  const { o, k, tape, liveRows, log, fetches, frames, store, storeBefore, retryFired } = run;
  const needTail = exNeedTail(c);
  const faults = [];
  // One live-tail fetch exactly when needTail holds (through feed.inner.loadRange, no range bounds).
  const tailFetches = fetches.filter(f => f.via === 'feed.inner.loadRange' && f.symbol === k.symbol && String(f.timeframe) === '15' && !(Number(f.range?.to) > 0) && !(Number(f.range?.from) > 0));
  if (fetches.length !== (needTail ? 1 : 0) || tailFetches.length !== fetches.length) faults.push(`${fetches.length} fetch(es) (${tailFetches.length} live-tail), expected ${needTail ? 1 : 0}: ${JSON.stringify(fetches)}`);
  if (log.some(x => x.ev === 'legacyTailReload' || x.ev === 'vendoredEndReplay')) faults.push('the exit fell through to the vendored endReplay or the legacy tail reload');
  // One setBarSeries call: the live tail when it was fetched and is not empty, else the tape.
  const swaps = log.filter(x => x.ev === 'setBarSeries');
  const want = needTail && liveRows.length > 0 ? liveRows : tape;
  if (swaps.length !== 1) faults.push(`setBarSeries called ${swaps.length} time(s), expected once`);
  for (const [i, s] of swaps.entries()) {
    if (JSON.stringify(s.bars) !== JSON.stringify(want)) faults.push(`setBarSeries call ${i} receives ${exSpan(s.bars)} (${exSources(s.bars)}), expected ${exSpan(want)} (${exSources(want)})`);
    if (s.opts?.preserveView !== true) faults.push(`setBarSeries call ${i} has options ${JSON.stringify(s.opts)}, expected preserveView: true`);
  }
  // No frame mixes replay and live bars, and no replay frame follows a live one.
  let sawLive = false;
  for (const [i, f] of frames.entries()) {
    const src = exSources(f);
    if (src.includes('+')) faults.push(`frame ${i} mixes ${src} bars (${exSpan(f)})`);
    if (src === 'live') sawLive = true;
    else if (sawLive && src.includes('tape')) faults.push(`frame ${i} shows replay bars after live bars`);
  }
  // One restartBarConsumers and one startLive after the swap; stopLive only on the tail path, before
  // the fetch; one replay:end with the exit reason.
  const idx = ev => log.map((x, i) => (x.ev === ev ? i : -1)).filter(i => i >= 0);
  const [swapAt] = idx('setBarSeries');
  const starts = idx('startLive');
  if (starts.length !== 1 || !(starts[0] > swapAt)) faults.push(`startLive called ${starts.length} time(s) at ${starts.join(',')}, expected once after the swap at ${swapAt}`);
  const stops = idx('stopLive');
  if (stops.length !== (needTail ? 1 : 0) || (stops.length && !(stops[0] < swapAt))) faults.push(`stopLive called ${stops.length} time(s), expected ${needTail ? 'once before the swap' : 'never'}`);
  if (idx('restartBarConsumers').length !== 1) faults.push(`restartBarConsumers called ${idx('restartBarConsumers').length} time(s), expected once`);
  const ends = log.filter(x => x.ev === 'replay:end');
  if (ends.length !== 1 || ends[0].reason !== c.reason) faults.push(`replay:end emitted ${JSON.stringify(ends)}, expected once with reason ${c.reason}`);
  // The Vela cache holds live bars only after a fresh tail, else it is left alone.
  const cached = store.series.get(k.key);
  if (needTail && liveRows.length > 0) {
    if (!cached || exSources(cached) !== 'live' || cached.length !== liveRows.length - 1) faults.push(`the store holds ${exSpan(cached ?? [])} (${exSources(cached ?? [])}), expected the ${liveRows.length - 1} closed live bars`);
  } else if (cached !== storeBefore) {
    faults.push(`the store was rewritten to ${exSpan(cached ?? [])} (${exSources(cached ?? [])}) without a fresh tail`);
  }
  // Replay and forward retry state are cleared; the pending retry never fires.
  const fwd = { timer: o._ncFwdTimer, tries: o._ncFwdTries, end: o._ncFwdEnd, hole: o._ncFwdHole, stalled: o._ncFwdStalled, resume: o._ncFwdResume };
  if (fwd.timer !== null || fwd.tries !== 0 || fwd.end !== null || fwd.hole !== null || fwd.stalled !== false || fwd.resume !== false) faults.push(`forward retry state after the exit ${JSON.stringify(fwd)}, expected cleared`);
  if (retryFired !== 0) faults.push(`the pending forward retry fired ${retryFired} time(s) after the exit`);
  if (o.replayQueue !== null || o.replayDepth !== null || o.replayForwardExhausted !== true || o.replayForwardInflight !== null) faults.push(`replay state after the exit ${JSON.stringify({ queue: o.replayQueue?.length ?? o.replayQueue, depth: o.replayDepth, exhausted: o.replayForwardExhausted, inflight: o.replayForwardInflight })}`);
  if (o.config.market.bars !== 500) faults.push(`config.market.bars is ${o.config.market.bars}, expected the restored depth 500`);
  return faults;
}

describe('Replay exit (task 14.4): the atomic exit reloads the live tail exactly when needTail holds', () => {
  // Requirements 2.9, 2.17
  let api;
  let fx;
  before(async () => {
    api = await exLoadTvReplay();
    fx = exFixtures();
  });

  test('fixtures: tapes at and before the live edge on the fixed clock', () => {
    for (const name of Object.keys(EX_KEYS)) {
      const { edge, old, live } = fx[name];
      assert.ok(edge.at(-1).time >= EX_LIVE_EDGE && edge.at(-1).time <= FIXTURE_NOW, `${name}: the edge tape ends ${iso(edge.at(-1).time)}, inside the live window from ${iso(EX_LIVE_EDGE)}`);
      assert.ok(old.at(-1).time < EX_LIVE_EDGE - 7 * DAY_MS, `${name}: the old tape ends ${iso(old.at(-1).time)}, days before the live edge`);
      assert.ok(live.at(-1).time >= EX_LIVE_EDGE, `${name}: the live tail reaches the live edge`);
      assert.ok(old.at(-1).time < live[0].time, `${name}: the old tape and the live tail do not overlap`);
      assert.equal(edge.length, 500);
      assert.equal(old.length, 500);
    }
    // The hooks see the FXCM key as FXCM and the cTrader key as not.
    assert.equal(typeof EX_HOOKS.__ncSeriesGap(EX_KEYS.fxcm.key, 1, 2), 'string');
    assert.equal(EX_HOOKS.__ncSeriesGap(EX_KEYS.ctrader.key, 1, 2), undefined);
  });

  for (const key of Object.keys(EX_KEYS)) {
    for (const reason of ['stopped', 'finished']) {
      const rule = reason === 'finished'
        ? 'a finished Replay never reloads the tail'
        : EX_KEYS[key].fxcm ? 'tail while forward loading is open or the tape stops short of the live edge' : "today's rule: tail only while forward loading is open";
      test(`${key} key, reason ${reason}: ${rule}; one swap, live restart, tape fallback only for an empty tail, retry state cleared`, async () => {
        const failures = [];
        let tails = 0;
        for (const exhausted of [true, false]) {
          for (const tape of EX_TAPES) {
            for (const fresh of ['bars', 'empty']) {
              const c = { key, reason, exhausted, tape, fresh };
              if (exNeedTail(c)) tails += 1;
              const run = await exRun(api, fx, c);
              const faults = exFaults(c, run);
              if (faults.length) failures.push({ case: c, needTail: exNeedTail(c), faults });
            }
          }
        }
        assert.deepEqual(failures, [], JSON.stringify(failures, null, 1));
        // The matrix exercises both sides of needTail where the reason allows a tail.
        if (reason === 'finished') assert.equal(tails, 0);
        else assert.equal(tails, EX_KEYS[key].fxcm ? 10 : 8);
      });
    }
  }

  test('market closed: with the tape days old, only a live-edge answer keeps an exhausted FXCM exit on the tape', async () => {
    const base = { key: 'fxcm', reason: 'stopped', exhausted: true, fresh: 'bars' };
    const hook = await exRun(api, fx, { ...base, tape: 'closed-hook' });
    assert.equal(hook.fetches.length, 0, 'no tail fetch when __ncSeriesForwardEnd answers live-edge');
    assert.ok(exEnv.forwardCalls.some(x => x.key === EX_KEYS.fxcm.key && x.after === hook.tape.at(-1).time), `__ncSeriesForwardEnd asked with the tape's last bar: ${JSON.stringify(exEnv.forwardCalls)}`);
    const fwdEnd = await exRun(api, fx, { ...base, tape: 'closed-fwd-end' });
    assert.equal(fwdEnd.fetches.length, 0, "no tail fetch when the forward code recorded _ncFwdEnd = 'live-edge'");
    const behind = await exRun(api, fx, { ...base, tape: 'behind' });
    assert.equal(behind.fetches.length, 1, 'one tail fetch when nothing says the tape is at the live edge');
    assert.equal(exSources(behind.log.find(x => x.ev === 'setBarSeries').bars), 'live');
  });
});

// ---------------------------------------------------------------------------------------------
// Replay notices (task 14.6)
//
// chart-runtime.js runs in a fresh vm context per case with a small fake DOM (the approach of the
// "loading pills" test in mac-runtime.test.mjs), with one host cell so the pill element can be
// counted. Timers are recorded and never fire on their own. chart/replay-bar.js imports Vela,
// providers and workspace-cloud.mjs, so only its ReplayController.attachWorkspace method is
// extracted and compiled in vm with stubs for the module-scope helpers it uses.

const NT_CHART_RUNTIME = new URL('../macos/chart-runtime.js', import.meta.url);
const NT_REPLAY_BAR = new URL('../../chart/replay-bar.js', import.meta.url);
const NT_PILL_SELECTOR = ':scope > [data-nc-w2-pill]';
const NT_ERROR_TEXT = 'Replay paused · the next bars did not load';
const NT_FALLBACK_TEXT = 'No FXCM data ahead · Replay paused';
// Allowed pill classes for a stall notice: the base pill and the warn style. No spinner, no
// motion classes.
const NT_STALL_CLASSES = Object.freeze(['nc-w2-pill', 'is-warn']);
const NT_MOTION_RE = /anim|transition|fade|slide|motion|spin|pulse|shake/i;

class NtElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.className = '';
    this.hidden = false;
    this.textContent = '';
    this.onclick = null;
    this.type = '';
    this.id = '';
    this.attributes = {};
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  replaceChildren(...children) {
    this.children = [...children];
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
}

const ntDescendants = el => el.children.flatMap(ch => [ch, ...ntDescendants(ch)]);
const ntText = el => el.children.map(ch => ch.textContent).join(' ');
const ntButtons = el => ntDescendants(el).filter(ch => ch.tagName === 'BUTTON');
const ntClasses = el => String(el.className || '').split(/\s+/).filter(Boolean);

async function ntLoadRuntime() {
  const code = await readFile(NT_CHART_RUNTIME, 'utf8');
  const styles = [];
  const timers = new Map();
  let seq = 0;
  const host = {
    children: [],
    selectors: [],
    querySelector(sel) {
      this.selectors.push(sel);
      return sel === NT_PILL_SELECTOR ? (this.children.find(ch => ch.dataset?.ncW2Pill === '1') ?? null) : null;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
  };
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    head: { appendChild(el) { styles.push(el); return el; } },
    createElement: tag => new NtElement(tag),
  });
  const window = Object.assign(new EventTarget(), { __NC_DESKTOP__: true });
  vm.runInNewContext(code, {
    window, document, location: { pathname: '/chart' }, performance,
    requestAnimationFrame() { return 1; }, cancelAnimationFrame() {},
    setTimeout(fn, ms) { timers.set(++seq, { fn, ms }); return seq; },
    clearTimeout(id) { timers.delete(id); },
  }, { filename: 'chart-runtime.js' });

  const listeners = new Map();
  const calls = { setMarket: [], retryForward: 0 };
  const replay = { state: { active: true }, retryForward() { calls.retryForward += 1; return Promise.resolve(); } };
  const r = { wrapper: { closest: () => host }, bars: Array(50), coords: { dpr: 2, width: 1000, height: 600, getViewport: () => ({ barSpacing: 10, rightOffset: 10 }) } };
  const chart = {
    renderer: r,
    market: { symbol: 'FXCM:XAUUSD', timeframe: '15' },
    replay,
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
      return () => listeners.set(ev, listeners.get(ev).filter(x => x !== fn));
    },
    // Copied into this realm: the argument is built inside the vm context.
    setMarket(arg) { calls.setMarket.push({ ...arg }); },
  };
  window.__ncActiveWorkspace = { cells: () => [{ chart }] };
  window.dispatchEvent(new Event('noobchart:workspace-mounted'));
  assert.ok(listeners.get('replay:forward-stalled')?.length, 'chart-runtime registers a replay:forward-stalled listener');
  const emit = (ev, payload) => { for (const fn of listeners.get(ev) || []) fn(payload); };
  const pills = () => host.children.filter(ch => ch.dataset?.ncW2Pill === '1');
  const pill = () => {
    const all = pills();
    assert.equal(all.length, 1, `exactly one pill element in the cell, found ${all.length}`);
    return all[0];
  };
  const runTimers = () => {
    const copy = [...timers.values()];
    timers.clear();
    for (const t of copy) t.fn();
  };
  return { chart, replay, calls, emit, host, pills, pill, styles, timers, runTimers };
}

function ntAssertStatic(env, label) {
  const el = env.pill();
  const classes = ntClasses(el);
  assert.ok(classes.every(c => NT_STALL_CLASSES.includes(c)), `${label}: pill classes ${JSON.stringify(classes)} are limited to ${JSON.stringify(NT_STALL_CLASSES)}`);
  assert.ok(classes.includes('is-warn'), `${label}: warn style`);
  for (const node of [el, ...ntDescendants(el)]) {
    const cls = ntClasses(node);
    assert.ok(!cls.some(c => NT_MOTION_RE.test(c)), `${label}: no animation or transition class on ${node.tagName}: ${JSON.stringify(cls)}`);
    assert.deepEqual(Object.keys(node.style), [], `${label}: no inline style on ${node.tagName}`);
    assert.equal(node.attributes?.style, undefined, `${label}: no style attribute on ${node.tagName}`);
  }
}

describe('Replay notices (task 14.6): the forward-stall pill and the replay bar handler', () => {
  // Requirements 2.8
  test('error stall: warn notice with Retry; Retry hides it and calls chart.replay.retryForward(), not setMarket', async () => {
    const env = await ntLoadRuntime();
    env.emit('replay:forward-stalled', { reason: 'error', cursorTime: Date.UTC(2026, 2, 18, 21), resumeAt: null });
    const el = env.pill();
    assert.equal(el.hidden, false);
    assert.equal(ntText(el), `${NT_ERROR_TEXT} Retry`);
    const buttons = ntButtons(el);
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].textContent, 'Retry');
    assert.equal(buttons[0].type, 'button');
    buttons[0].onclick();
    assert.equal(env.calls.retryForward, 1);
    assert.deepEqual(env.calls.setMarket, []);
    assert.equal(env.pill().hidden, true, 'Retry hides the notice');
  });

  test('error stall Retry swallows a throwing, rejecting or missing retryForward', async () => {
    const env = await ntLoadRuntime();
    const variants = [
      () => { env.replay.retryForward = () => { throw new Error('boom'); }; },
      () => { env.replay.retryForward = () => Promise.reject(new Error('boom')); },
      () => { delete env.replay.retryForward; },
      () => { env.chart.replay = undefined; },
    ];
    for (const set of variants) {
      set();
      env.emit('replay:forward-stalled', { reason: 'error' });
      assert.doesNotThrow(() => ntButtons(env.pill())[0].onclick());
      assert.equal(env.pill().hidden, true);
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(env.calls.setMarket, [], 'no fallback to setMarket');
  });

  test('no-data stall: no Retry and the cursor date in en-US / UTC, with a fallback for an unusable cursorTime', async () => {
    const env = await ntLoadRuntime();
    // 2026-03-18 21:00Z, the 17:00 New York close of that day.
    env.emit('replay:forward-stalled', { reason: 'no-data', cursorTime: Date.UTC(2026, 2, 18, 21), resumeAt: null });
    let el = env.pill();
    assert.equal(el.hidden, false);
    assert.equal(ntText(el), 'No FXCM data after Mar 18, 2026 · Replay paused');
    assert.equal(ntButtons(el).length, 0);
    // UTC, not local time: 23:30Z on Dec 31 is still Dec 31.
    env.emit('replay:forward-stalled', { reason: 'no-data', cursorTime: Date.UTC(2025, 11, 31, 23, 30) });
    assert.equal(ntText(env.pill()), 'No FXCM data after Dec 31, 2025 · Replay paused');
    for (const cursorTime of [undefined, null, NaN, Infinity, 0, -5, 'abc', {}]) {
      env.emit('replay:forward-stalled', { reason: 'no-data', cursorTime });
      el = env.pill();
      assert.equal(el.hidden, false);
      assert.equal(ntText(el), NT_FALLBACK_TEXT, `cursorTime ${String(cursorTime)}`);
      assert.equal(ntButtons(el).length, 0);
    }
    env.emit('replay:forward-stalled', { reason: 'no-data' });
    assert.equal(ntText(env.pill()), NT_FALLBACK_TEXT);
  });

  test('no animation: only the base and warn classes, no spinner, no inline styles, no new stylesheet, no fade timer', async () => {
    const env = await ntLoadRuntime();
    const stylesBefore = env.styles.length;
    const timersBefore = env.timers.size;
    for (const payload of [{ reason: 'error' }, { reason: 'no-data', cursorTime: Date.UTC(2026, 2, 18, 21) }, { reason: 'no-data' }]) {
      env.emit('replay:forward-stalled', payload);
      ntAssertStatic(env, payload.reason);
    }
    assert.equal(env.styles.length, stylesBefore, 'no stylesheet added for the stall notice');
    assert.equal(env.timers.size, timersBefore, 'a stall notice schedules no timer');
    env.runTimers();
    assert.equal(env.pill().hidden, false, 'the notice stays until bars resume or Replay ends');
  });

  test('one notice per stall: a second event replaces the first and never stacks', async () => {
    const env = await ntLoadRuntime();
    env.emit('replay:forward-stalled', { reason: 'error' });
    env.emit('replay:forward-stalled', { reason: 'error' });
    let el = env.pill();
    assert.equal(el.children.length, 2, 'one text span and one Retry button');
    assert.equal(ntText(el), `${NT_ERROR_TEXT} Retry`);
    env.emit('replay:forward-stalled', { reason: 'no-data', cursorTime: Date.UTC(2026, 2, 18, 21) });
    el = env.pill();
    assert.equal(el.children.length, 1, 'only the text span');
    assert.equal(ntButtons(el).length, 0, 'the Retry of the earlier error notice is gone');
    env.emit('replay:forward-stalled', { reason: 'error' });
    assert.equal(env.pills().length, 1);
    assert.equal(ntButtons(env.pill()).length, 1);
  });

  for (const ev of ['replay:queue', 'replay:start', 'replay:end']) {
    test(`${ev} clears the stall notice, and a later stall shows again`, async () => {
      const env = await ntLoadRuntime();
      for (const reason of ['error', 'no-data']) {
        env.emit('replay:forward-stalled', { reason, cursorTime: Date.UTC(2026, 2, 18, 21) });
        assert.equal(env.pill().hidden, false);
        env.emit(ev, {});
        assert.equal(env.pill().hidden, true, `${ev} hides the ${reason} notice`);
      }
      env.emit('replay:forward-stalled', { reason: 'error' });
      assert.equal(env.pill().hidden, false);
      assert.equal(env.pills().length, 1);
    });
  }

  test('replay events leave a non-stall notice alone', async () => {
    const env = await ntLoadRuntime();
    env.emit('data:unavailable', { symbol: 'FXCM:XAUUSD', timeframe: '15' });
    for (const ev of ['replay:queue', 'replay:start', 'replay:end']) {
      env.emit(ev, {});
      assert.equal(env.pill().hidden, false, `${ev} keeps the data-unavailable notice`);
    }
    // A stall followed by another notice: the replay events no longer target that notice.
    env.emit('replay:forward-stalled', { reason: 'error' });
    env.emit('data:unavailable', { symbol: 'FXCM:XAUUSD', timeframe: '15' });
    env.emit('replay:queue', {});
    assert.equal(env.pill().hidden, false);
  });

  test('callers of show() without onRetry keep the setMarket({force: true, ...}) Retry', async () => {
    const env = await ntLoadRuntime();
    const expected = { force: true, symbol: 'FXCM:XAUUSD', timeframe: '15' };
    env.emit('data:unavailable', { symbol: 'FXCM:XAUUSD', timeframe: '15' });
    let buttons = ntButtons(env.pill());
    assert.equal(buttons.length, 1);
    buttons[0].onclick();
    assert.deepEqual(env.calls.setMarket, [expected]);
    assert.equal(env.calls.retryForward, 0);
    // After an error stall, the next default Retry still goes to setMarket.
    env.emit('replay:forward-stalled', { reason: 'error' });
    env.emit('load:end', { bars: 0, symbol: 'FXCM:XAUUSD', timeframe: '15' });
    assert.match(ntText(env.pill()), /^No data available for XAUUSD · 15m/);
    buttons = ntButtons(env.pill());
    assert.equal(buttons.length, 1);
    buttons[0].onclick();
    assert.deepEqual(env.calls.setMarket, [expected, expected]);
    assert.equal(env.calls.retryForward, 0);
  });

  test('replay bar: replay:forward-stalled calls syncUi() once per event and shows no toast or shake', async () => {
    const src = await readFile(NT_REPLAY_BAR, 'utf8');
    const method = extractMethod(src, 'ReplayController', 'attachWorkspace');
    const toasts = [];
    let shakes = 0;
    const Holder = vm.runInNewContext(`"use strict";(class ReplayController {\n${method}\n})`, {
      showToast: (...args) => { toasts.push(args); },
      triggerShake: () => { shakes += 1; },
      timeframeToMs: () => 15 * MINUTE_MS,
      getChartBars: () => [],
      getNativeRenderer: () => null,
      clearSavedReplay() {},
      window: { setTimeout() { return 0; }, setInterval() { return 0; } },
      clearTimeout() {}, clearInterval() {},
    }, { filename: 'replay-bar.js#attachWorkspace' });
    const listeners = new Map();
    const on = (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
      return () => listeners.set(ev, listeners.get(ev).filter(x => x !== fn));
    };
    const emit = (ev, payload) => { for (const fn of listeners.get(ev) || []) fn(payload); };
    const ch = { market: { symbol: 'FXCM:XAUUSD', timeframe: '15' }, replay: { state: { active: true } }, on };
    const cell = { chart: ch };
    const ws = { cells: () => [cell], cell: () => cell, on: () => () => {}, active: { chart: ch }, replay: { state: { active: true }, on: () => () => {} } };
    let syncs = 0;
    const ctl = {
      boundChartListeners: [],
      syncUi() { syncs += 1; },
      persistIfActive() {}, applyTickSource() {}, setOpen() {}, stop() {}, alignViewportAfterCut() {},
      barEl: {},
    };
    Holder.prototype.attachWorkspace.call(ctl, ws);
    assert.equal(listeners.get('replay:forward-stalled')?.length, 1, 'one replay:forward-stalled listener per chart');
    const base = syncs;
    emit('replay:forward-stalled', { reason: 'error', cursorTime: Date.UTC(2026, 2, 18, 21) });
    assert.equal(syncs, base + 1);
    emit('replay:forward-stalled', { reason: 'no-data', cursorTime: Date.UTC(2026, 2, 18, 21) });
    assert.equal(syncs, base + 2);
    assert.deepEqual(toasts, [], 'no toast for a stall');
    assert.equal(shakes, 0, 'no shake for a stall');
    // Detaching removes the listener with the other chart listeners.
    Holder.prototype.attachWorkspace.call(ctl, null);
    assert.equal(listeners.get('replay:forward-stalled').length, 0);
    emit('replay:forward-stalled', { reason: 'error' });
    assert.equal(syncs, base + 2);
  });
});
