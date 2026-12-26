// P0 history gaps, Replay and sync: integration tests (tasks 20.3–20.7, design "Integration Tests").
// One describe per task.
//
// Constraints shared by every suite here: no network, no key files, no real feed. The engine
// pieces are composed in-process from their exported factories, the WebView FXCM provider runs in
// fxcm-harness.mjs (fake clock and timers, network APIs stubbed), and Vela code is sliced from
// node_modules/@luxalgo/vela/dist/chunk-P5CV6FJE.js patched with vela-patches/*.mjs.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { recentCharts } from '../fxcm-feed.mjs';
import { canonicalizeBars, classifyBarGap } from '../fxcm/canonical-bars.mjs';
import { stageServer } from './helpers/stage-server.mjs';
import { historyReader } from '../fxcm/history-reader.mjs';
import { historyStore } from '../fxcm/history-store.mjs';
import { calendarHistory } from '../fxcm/calendar-history.mjs';
import { DAY_MS, FIXTURE_NOW, MINUTE_MS, dayOf, eraFixture, eraJumps, iso, isEraJump, makeBars, tradingDayStartMs } from './helpers/p0-fixtures.mjs';
import { createFxcmHarness } from './helpers/fxcm-harness.mjs';
import { bindMethods, countMatches, createFakeReplayController, createFakeTimers, createVelaContext, extractClass, extractMethod, loadClass, locateClass, patchedChunk, plain, readVendoredChunk } from './helpers/vela-patch.mjs';
import { isDataUnavailableError, isVariableDurationTimeframe } from '../../node_modules/@luxalgo/vela/dist/chunk-HOHWIPZ6.js';
import { readFileSync } from 'node:fs';
import { syncPillState } from '../../chart/sync-status.js';
import { GS_MASTER_KEY, GS_USER_KEY, TABS_PREFIX, bootChart, createHarness, readMountWiring, readVelaSyncPieces } from './helpers/sync-mount.mjs';

const VELA_P5 = 'chunk-P5CV6FJE.js';
const VELA_P5_MODULES = Object.freeze(['replay', 'series-guard']);

const span = rows => (rows?.length ? `${rows.length} bars ${iso(rows[0].time)}..${iso(rows.at(-1).time)}` : '0 bars');
const firstJump = rows => {
  const [j] = eraJumps(rows ?? []);
  return j ? `${span(rows)} with an era jump at row ${j.index}: ${iso(j.prevTime)} close ${rows[j.index - 1].close} -> ${iso(j.nextTime)} open ${rows[j.index].open}` : null;
};
// Real-time wait for the engine's own timers (history-reader lookAhead runs 15–60 ms after a page
// on real setTimeout, history-store writes on setImmediate). The injected clocks do not move.
const settleEngine = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms));

// Module-scope helpers the series guard injects next to `function symbolOf(key)`, plus the chunk's
// own key helpers (same discovery as p0-exploration.test.mjs and Property 4).
function velaScopeOf(src) {
  return {
    functions: [...[...src.matchAll(/^(?:async[ \t]+)?function[ \t]*\*?[ \t]*(nc[A-Z][\w$]*)[ \t]*\(/gm)].map(m => m[1]), 'symbolOf', 'seriesKey', 'parseSymbol', 'cacheKey'],
    vars: [...[...src.matchAll(/^(?:var|let|const)[ \t]+(nc[A-Z][\w$]*)[ \t]*=/gm)].map(m => m[1]), 'normName'],
  };
}

// --- Shared rig (20.3 and 20.4): engine, app window and chart backfill ---
//
// See the 20.3 header below for the composition and how it differs from createFeed.

// The Mac engine: createFeed's history composition, with the injected clock and a store in `dir`.
async function engineAt(dir, remote, now) {
  // createFeed stores snapshots next to the key file, a folder that exists; history-store does
  // not create it.
  await mkdir(dir, { recursive: true });
  const real = historyStore(dir);
  const saves = [];
  const store = {
    read: k => real.read(k),
    save(k, d) {
      saves.push({ k, end: d?.end, rows: d?.rows?.length ?? 0 });
      real.save(k, d);
    },
  };
  const history = historyReader(calendarHistory(remote, { store, now }), { now, store });
  const paired = (p, timeout) => history.page(p, timeout);
  const charts = recentCharts(paired, now, true, () => 0, (sym, tf, from, end, lim) => history.readForward(sym, tf, from, end, lim), null);
  // mac-engine.mjs hands the query string to the feed: every value is a string.
  const query = params => charts.query(Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])));
  return {
    dir,
    saves,
    history,
    charts,
    query,
    close() {
      charts.close();
      history.close();
    },
  };
}

// One app window: a WebView FXCM provider whose native `bars` calls reach the engine, and a Vela
// CachingDataFeed + BarStore whose vm context sees the provider's real __ncSeriesGap hook.
// `engineCalls` records each engine request and the gap fields of its answer.
async function windowAt({ src, scope }, engine, now) {
  const engineCalls = [];
  const h = await createFxcmHarness({
    now,
    native: async params => {
      if (params.op !== 'bars') return undefined;
      const call = { to: Number(params.to) || 0, limit: Number(params.limit) || 0, anchor: params.anchor ?? 'to' };
      engineCalls.push(call);
      const res = await engine.query(params);
      call.bars = res?.bars?.length ?? 0;
      call.noData = res?.noData;
      call.gapBefore = res?.gapBefore;
      call.gapFrom = res?.gapFrom;
      return res;
    },
  });
  const realHook = h.window.__ncSeriesGap;
  assert.equal(typeof realHook, 'function', 'the provider installs __ncSeriesGap');
  assert.equal(realHook.__ncSeriesHookOwner, 'fxcm', 'the hook is the FXCM provider hook');
  const hookAnswers = [];
  // Records the real hook's answers; the decision is the provider's own.
  const seriesGap = (key, a, b) => {
    const cls = realHook(key, a, b);
    hookAnswers.push({ key: String(key), a, b, cls });
    return cls;
  };
  const globals = { __ncSeriesGap: seriesGap, isVariableDurationTimeframe, isDataUnavailableError };
  const ctx = createVelaContext({ globals });
  const BarStore = loadClass(src, 'BarStore', { context: ctx, ...scope });
  const CachingDataFeed = loadClass(src, 'CachingDataFeed', { context: ctx, functions: ['dropForming', 'attachForming', 'estimateBars'], vars: ['PAGE_BARS', 'SINGLE_FETCH_BARS'] });
  const store = new BarStore();
  const inner = {
    async load(cfg) {
      return h.provider.getBars(String(cfg.symbol).split(':').pop(), cfg.timeframe, { limit: cfg.bars ?? 300 });
    },
    async loadRange(cfg, range) {
      try {
        return await h.provider.getBars(String(cfg.symbol).split(':').pop(), cfg.timeframe, range);
      } catch {
        return [];
      }
    },
  };
  const feed = new CachingDataFeed(inner, store);
  return {
    h,
    feed,
    store,
    globals,
    engineCalls,
    hookAnswers,
    close() {
      for (const t of h.timers.pending()) h.timers.clearTimeout(t.id);
    },
  };
}

// A chart on `win`: the live load, then the patched backfill toward `requested` bars.
async function backfillAt({ src, scope }, win, fx, requested) {
  const market = { symbol: `FXCM:${fx.symbol}`, timeframe: fx.tf, bars: requested };
  const initial = plain(await win.feed.loadRange({ ...market }, { limit: 300 }));
  assert.ok(initial.length >= 100, `the live load paints the chart (${span(initial)})`);
  const ctrl = createFakeReplayController({
    market,
    rawBars: initial,
    replayQueue: null,
    loadRange: (m, range) => win.feed.loadRange(m, range),
  });
  ctrl.marketUnavailable = (...args) => {
    ctrl.calls.push({ name: 'marketUnavailable', args: args.map(a => String(a)) });
  };
  bindMethods(ctrl, src, { names: ['backfillHistory'], functions: scope.functions, vars: [...scope.vars, 'CHUNK_BARS'], globals: win.globals });
  await ctrl.backfillHistory(ctrl.generation, requested);
  return { initial, ctrl };
}

// The chart stops at the newest era: rawBars are the newer era's bars from its first bar
// (gapBefore) to the live tail, no setBarSeries call ever holds an era jump, and history
// completes as genesis.
function assertStopsAtNewestEra(fx, ctrl, label) {
  const raw = plain(ctrl.rawBars);
  const newer = new Map(fx.newer.map(b => [b.time, b]));
  const sets = ctrl.callsOf('setBarSeries');
  const faults = [];
  sets.forEach(([bars], i) => {
    const jump = firstJump(bars);
    if (jump) faults.push(`setBarSeries call ${i} receives ${jump}`);
    if (bars.some(b => b.time <= fx.gapFrom)) faults.push(`setBarSeries call ${i} receives old-era bars (${span(bars.filter(b => b.time <= fx.gapFrom))})`);
  });
  const jump = firstJump(raw);
  if (jump) faults.push(`rawBars hold ${jump}`);
  const foreign = raw.filter(b => !newer.has(b.time) || newer.get(b.time).open !== b.open);
  if (foreign.length) faults.push(`rawBars hold ${foreign.length} bars that are not newer-era bars (${span(foreign)})`);
  assert.deepEqual(faults, [], `${label}: ${JSON.stringify({ rawBars: span(raw), loads: ctrl.feed.loadRange.calls.map(c => iso(c.range.to)) })}`);
  assert.equal(raw[0]?.time, fx.gapBefore, `${label}: the chart reaches back to the newest era's first bar ${iso(fx.gapBefore)}`);
  assert.equal(raw.at(-1)?.time, fx.newer.at(-1).time, `${label}: the chart still ends at the live tail`);
  assert.ok(sets.length > 0, `${label}: the backfill joined connected history`);
  for (const [, opts] of sets) assert.equal(opts?.preserveView, true, `${label}: every join keeps the viewport`);
  assert.deepEqual(ctrl.callsOf('completeHistory').map(a => a[0]), ['genesis'], `${label}: history completes once, as genesis at the hole`);
  assert.equal(ctrl.calls.filter(c => c.name === 'marketUnavailable').length, 0, `${label}: the market stays available`);
}

// Every snapshot file in the engine's temp dir holds one era (raw JSON, before history-store's
// read-time cut, so a holed file cannot hide behind the cut).
async function assertDiskHasNoHole(engine, fx, label) {
  await settleEngine();
  const names = (await readdir(engine.dir).catch(() => [])).filter(n => n.endsWith('.json'));
  assert.ok(names.length > 0 && engine.saves.length > 0, `${label}: the engine wrote snapshots (${names.join(', ')})`);
  for (const name of names) {
    const d = JSON.parse(await readFile(path.join(engine.dir, name), 'utf8'));
    assert.equal(firstJump(d.rows), null, `${label}: ${name} (${d.k}, end ${iso(d.end)}) spans no hole`);
    const lastRow = d.rows.at(-1)?.time;
    assert.ok(!(lastRow <= fx.gapFrom && d.end >= fx.gapBefore), `${label}: ${name} does not claim the hole as covered (rows end ${iso(lastRow)}, end ${iso(d.end)})`);
  }
}

// --- Task 20.3: unfixed-VPS simulation ---
//
// Requirements 2.3, 2.5, 3.13. The chain under test, outermost first, is the one a chart uses in
// the app:
//
//   Vela EngineOrchestrator.backfillHistory   patched chunk-P5CV6FJE.js (vela-patches/replay.mjs +
//                                             series-guard.mjs), bound to createFakeReplayController
//   Vela CachingDataFeed + BarStore           same patched chunk, one vm context per window
//   (ProviderDataFeed stand-in)               cfg.symbol 'FXCM:XAUUSD' -> provider.getBars(ticker,
//                                             tf, range), the call safeBars() makes after the
//                                             registry resolves the FXCM provider
//   WebView FXCM provider                     desktop/macos/fxcm-provider.js in fxcm-harness.mjs:
//                                             real getBars, gap marks, noDataMemo and the real
//                                             __ncSeriesGap hook, which the Vela contexts receive
//                                             as their globalThis.__ncSeriesGap
//   native `bars` call -> engine query        the harness native handler forwards the payload with
//                                             string values, as mac-engine.mjs forwards URL params
//                                             (`fxcm.query(Object.fromEntries(url.searchParams))`)
//   recentCharts -> loadHistory               desktop/fxcm-feed.mjs (exported recentCharts)
//   historyReader(calendarHistory(remote))    desktop/fxcm/history-reader.mjs with a temp-dir
//                                             historyStore, composed exactly as createFeed does
//   remote                                    a mocked unfixed VPS (below)
//
// Why createFeed is not used: createFeed(false) answers every bars request with {phase:
// 'offline'} (`paired` checks hasFeed()), and enabling it needs the key file and the network. The
// test therefore builds the same composition from the exported factories, with three differences
// from createFeed, all outside the gap path:
//   - the clock is injected (`now`) into recentCharts, historyReader and calendarHistory, so the
//     10-minute marker window runs on the harness clock; createFeed uses Date.now;
//   - feed.query/request are skipped. For cursor requests (to > 0) request() calls charts.query
//     unchanged, so nothing is lost there. For the live load (to = 0) the skipped part is the
//     stale-tail heal (healLive, rememberGoodLive), which never triggers on these fresh tails;
//   - quotePrice answers 0 and there is no tick stream (no quotes in the fixtures).
// The Vela initial chart load is CachingDataFeed.loadRange({limit: 300}) (open-ended, the same
// provider live-tail request) rather than load()/loadProgressive(); the backfill and every scroll
// cursor go through the real CachingDataFeed.loadRange.
//
// The mocked VPS behaves like today's unfixed server: for a cursor (or `now` on a live request) it
// returns the newest `depth` stored rows at or before it, whatever era they belong to, and never
// sends gap fields. Its store is one fixture series: both eras of xauusd-15m or usoil-15m.
//
// Not covered here (covered elsewhere): the fixed server (20.4, Property 2), the provider's live
// streaming and phases (Properties 5 and 7), Replay forward loading (20.5, Property 6), and the
// Swift bridge itself (no JS to run).
describe('P0 integration 20.3: unfixed VPS through recentCharts → historyReader → loadHistory → provider → Vela backfill', () => {
  let root;
  let dirSeq = 0;
  let src;
  let scope;
  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'nc-p0-int-'));
    src = patchedChunk(VELA_P5, VELA_P5_MODULES);
    scope = velaScopeOf(src);
    assert.notEqual(
      extractMethod(src, 'EngineOrchestrator', 'backfillHistory'),
      extractMethod(readVendoredChunk(VELA_P5), 'EngineOrchestrator', 'backfillHistory'),
      'the backfillHistory under test is the one patched by vela-patches/series-guard.mjs',
    );
    assert.match(extractMethod(src, 'BarStore', 'merge'), /ncKeepIncomingEra/, 'BarStore.merge under test carries the series guard');
  });
  after(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  // Today's unfixed VPS over `series`. Every bars request is recorded with the engine clock.
  function unfixedVps(series, now) {
    const calls = [];
    const remote = async p => {
      if (p?.op !== 'bars') return { phase: 'offline' };
      const to = Number(p.to) || 0;
      calls.push({ to, at: now(), forward: p.dir === 'forward', prefetch: Boolean(p.prefetch), depth: Number(p.depth) || 300 });
      const cut = to > 0 ? to : now();
      const rows = series.filter(b => b.time <= cut).slice(-(Number(p.depth) || 300)).map(b => ({ ...b }));
      return { phase: 'ready', count: rows.length, bars: rows };
    };
    return { remote, calls };
  }

  // The shared rig (module scope, also used by 20.4), bound to this suite's temp root and chunk.
  const engineOf = (remote, now) => engineAt(path.join(root, `engine-${++dirSeq}`), remote, now);
  const windowOf = (engine, now) => windowAt({ src, scope }, engine, now);
  const chartBackfill = (win, fx, requested) => backfillAt({ src, scope }, win, fx, requested);

  // Each case: the fixture, the engine clock at the live tail, and the backfill depth (past the
  // newer era, so the backfill must meet the hole).
  const CASES = [
    { name: 'xauusd-15m', now: f => Date.UTC(2026, 11, 22, 16, 30), minNewClose: 3000, maxOldClose: 2700 },
    { name: 'usoil-15m', now: f => f.newer.at(-1).time + 15 * MINUTE_MS + MINUTE_MS, minNewClose: 60, maxOldClose: 50 },
  ];

  for (const c of CASES) {
    test(`${c.name}: the chart stops at the newest era, a second scroll within 10 minutes makes no remote call, and a Replay date jump still reaches the old era`, async () => {
      const fx = eraFixture(c.name);
      assert.ok(isEraJump(fx.gapFrom, fx.gapBefore), 'the fixture eras are separated by an era jump');
      const t0 = c.now(fx);
      let t = t0;
      const now = () => t;
      const vps = unfixedVps(fx.bars, now);
      const engine = await engineOf(vps.remote, now);
      const wins = [];
      try {
        // --- First window: open the chart and scroll left through the whole newer era ---
        const w1 = await windowOf(engine, t0);
        wins.push(w1);
        assert.equal(w1.h.window.__ncSeriesGap(`fxcm|${fx.symbol}|${fx.tf}`, fx.gapFrom, fx.gapBefore), 'hole', 'the real provider hook classifies the era gap as a hole');
        const requested = fx.newer.length + 1000;
        const { ctrl: c1 } = await chartBackfill(w1, fx, requested);
        await settleEngine();
        assertStopsAtNewestEra(fx, c1, 'first scroll');
        // No 2,600 -> 4,100 (XAUUSD) or 40 -> 82 (USOIL) join: every bar on the chart is at the
        // newer era's price level.
        const closes = plain(c1.rawBars).map(b => b.close);
        assert.ok(Math.min(...closes) > c.minNewClose, `first scroll: lowest close ${Math.min(...closes)} stays above ${c.minNewClose}`);
        // The Vela cache holds one era.
        const cached = plain(w1.store.get(`fxcm|${fx.symbol}|${fx.tf}`) ?? []);
        assert.equal(firstJump(cached), null, `the Vela cache holds one era (${span(cached)})`);
        assert.ok(cached.every(b => b.time >= fx.gapBefore), `the Vela cache holds no old-era bar (${span(cached)})`);
        const firstHoleCalls = vps.calls.filter(x => x.to > 0 && x.to < fx.gapBefore && !x.forward);

        // --- Second scroll 9 minutes later, in a second window on the same engine ---
        // A fresh provider and Vela cache (a second app window), so only the engine can answer.
        t = t0 + 9 * MINUTE_MS;
        const callsBefore = vps.calls.length;
        const w2 = await windowOf(engine, t);
        wins.push(w2);
        const { ctrl: c2 } = await chartBackfill(w2, fx, requested);
        await settleEngine();
        assertStopsAtNewestEra(fx, c2, 'second scroll');
        const second = vps.calls.slice(callsBefore);
        const secondHole = second.filter(x => x.to > 0 && x.to < fx.gapBefore && !x.forward);
        assert.deepEqual(secondHole.map(x => iso(x.to)), [], `second scroll: no remote call for a cursor at or below the hole (first scroll made ${firstHoleCalls.length}; second made ${second.length} in all: ${JSON.stringify(second.map(x => iso(x.to)))})`);
        assert.ok(w2.engineCalls.some(x => x.to > 0 && x.to < fx.gapBefore), 'second scroll: the chart did ask the engine for a cursor in the hole');

        // The engine marker itself (not only the recentCharts caches): new cursors in the hole,
        // with request keys recentCharts has not seen, make no remote call within 10 minutes.
        const fresh = [fx.gapFrom + 1, fx.gapFrom + 40 * DAY_MS, fx.gapBefore - 1];
        for (const to of fresh) {
          const before = vps.calls.length;
          const res = await engine.query({ op: 'bars', symbol: fx.symbol, tf: fx.tf, to, limit: 777 });
          assert.equal(vps.calls.length - before, 0, `engine query to=${iso(to)} within 10 minutes makes no remote call`);
          assert.equal(res?.phase, 'ready');
          assert.equal(res.bars?.length ?? 0, 0, `engine query to=${iso(to)} answers no bars`);
          assert.equal(res.noData, true, `engine query to=${iso(to)} answers noData`);
          assert.equal(res.gapBefore, fx.gapBefore, `engine query to=${iso(to)} names gapBefore`);
          assert.equal(res.gapFrom, fx.gapFrom, `engine query to=${iso(to)} names gapFrom`);
        }

        // --- Replay date jump: a cursor at or before gapFrom still returns the old era ---
        const older = new Map(fx.older.map(b => [b.time, b]));
        for (const to of [fx.gapFrom, fx.gapFrom - 1, fx.older[fx.older.length - 400].time]) {
          const rows = plain(await w2.h.provider.getBars(fx.symbol, fx.tf, { to, limit: 300 }));
          const lastWant = fx.older.filter(b => b.time <= to).at(-1).time;
          assert.ok(rows.length > 0, `provider.getBars(to=${iso(to)}) returns old-era rows`);
          assert.equal(rows.at(-1).time, lastWant, `provider.getBars(to=${iso(to)}) ends at ${iso(lastWant)}`);
          assert.ok(rows.every(b => older.has(b.time) && older.get(b.time).close === b.close), `provider.getBars(to=${iso(to)}) holds only old-era rows (${span(rows)})`);
          assert.ok(Math.max(...rows.map(b => b.close)) < c.maxOldClose, `provider.getBars(to=${iso(to)}) is at the old era's price level`);
        }
        // Through the Vela cache of the first window (which holds the newer era): the jump is served
        // and the cache keeps one era (the real hook classifies the join as a hole).
        const jumpTo = fx.gapFrom;
        const viaVela = plain(await w1.feed.loadRange({ symbol: `FXCM:${fx.symbol}`, timeframe: fx.tf }, { to: jumpTo, limit: 300 }));
        assert.ok(viaVela.length > 0 && viaVela.at(-1).time === fx.gapFrom, `Vela loadRange(to=${iso(jumpTo)}) serves the old era up to gapFrom (${span(viaVela)})`);
        assert.equal(firstJump(viaVela), null, `Vela loadRange(to=${iso(jumpTo)}) serves one era`);
        const afterJump = plain(w1.store.get(`fxcm|${fx.symbol}|${fx.tf}`) ?? []);
        assert.equal(firstJump(afterJump), null, `the Vela cache still holds one era after the date jump (${span(afterJump)})`);
        assert.ok(
          w1.hookAnswers.some(a => a.cls === 'hole' && a.a <= fx.gapFrom && a.b >= fx.gapBefore),
          'the real provider hook answered hole for the era join in BarStore.merge',
        );

        // The marker lives 10 minutes on the injected clock from its last set. The second scroll
        // (at t0 + 9 min) may set it again when it re-reads the page at gapBefore, so wait 10
        // minutes past that: a new cursor in the hole then reaches the remote again (which still
        // answers old-era rows, and the engine cuts them).
        t = t0 + 19 * MINUTE_MS + 1;
        const beforeTtl = vps.calls.length;
        const late = await engine.query({ op: 'bars', symbol: fx.symbol, tf: fx.tf, to: fx.gapFrom + 41 * DAY_MS, limit: 778 });
        assert.ok(vps.calls.length - beforeTtl >= 1, 'after 10 minutes a cursor in the hole reaches the remote again');
        assert.equal(late.bars?.length ?? 0, 0, 'and the engine cut still answers no bars');
        assert.equal(late.noData, true);

        // Nothing on disk spans the hole.
        await assertDiskHasNoHole(engine, fx, c.name);
      } finally {
        for (const w of wins) w.close();
        engine.close();
        await settleEngine(20);
      }
    });
  }
});

// --- Task 20.4: fixed-VPS simulation ---
//
// Requirements 2.1, 2.2. The same chain as 20.3 (patched Vela backfill → provider getBars →
// recentCharts → loadHistory → historyReader(calendarHistory(remote)) with a temp-dir
// historyStore), but the remote is the fixed server:
//
//   Mac transport            createFeed's `page` (desktop/fxcm-feed.mjs): only op, symbol, tf, since,
//                            to and depth reach the server as URL strings, the body is JSON, and
//                            the bars are canonicalized on arrival (canonicalizeBars, refPrice 0: no
//                            quotes here).
//   /bars handler            azure-fxcm/server.mjs, reproduced from its source text (checked
//                            below): the `to` and `depth` parsing, `await loadBars(ticker, tf, to,
//                            depth)` and the body literal `{ phase, count: symbols.size, bars,
//                            ...meta }`, evaluated in vm with the handler's bindings.
//   loadBars                 the 15m branch of server.mjs loadBars (baseTf === tf): historical reads
//                            (to > 0) run the staged candle-db serveHistorical with the server's
//                            arguments (one createGapVerdicts cache for the server's lifetime,
//                            ready = true), live reads (to = 0) the hole-cut getConnectedBars with
//                            the gap fields as meta.
//   candle store             the staged candle-db (stageServer().openDb(), in memory) seeded with
//                            the holed eras, as the live VPS database holds them today.
//   FXCM (fetchRawResult)    a fake that answers like the ingestor: the newest min(1200, maxBars)
//                            bars at or before the cursor, complete: true. It HAS the hole's bars in
//                            the fill case and lacks them in the no-data case.
//
// Left out on purpose: respCache (it would only hide the db and verdict path the second request
// must take), the live refresh of liveServeMode / refreshRemote (the live windows here are fresh
// and longer than the request), auth, rate limits and the ingestor queue (covered by the 7.6
// fetchRawResult tests).
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OHLC = b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close });

// Source lines of server.mjs the fake /bars handler and loadBars reproduce.
const SERVER_LINES = Object.freeze([
  'const to = Math.max(0, Math.min(Date.now(), Math.trunc(Number(args.to) || 0)));',
  'const depth = Math.min(2400, Math.max(1, Math.trunc(Number(args.depth) || 300)));',
  'const { bars, meta } = await loadBars(ticker, tf, to, depth);',
  'const safeDepth = Math.min(2400, Math.max(1, Math.trunc(Number(depth) || 300)));',
  'const needBase = Math.min(2400, safeDepth * mult + mult);',
  'if (baseTf === tf) return baseRows.slice(-safeDepth);',
  'if (to > 0) {\n    const served = await serveHistorical({\n      db,\n      verdicts: gapVerdicts,\n      fetchRawResult,',
  '}, { symbol: ticker, tf: baseTf, to, need: needBase });',
  'const bars = finish(served.bars);',
  'const meta = { ...served.meta };',
  "if (Object.hasOwn(meta, 'noData')) meta.noData = bars.length === 0;",
  "const live = db.getConnectedBars(ticker, baseTf, to, needBase, { cut: 'hole' });",
  'const meta = gap ? { gapBefore: gap.nextTime, gapFrom: gap.prevTime } : {};',
  'return { bars: finish(baseRows), meta };',
  'const gapVerdicts = createGapVerdicts();',
]);
// Source lines of the Mac transport (createFeed `page`) the fake remote reproduces.
const TRANSPORT_LINES = Object.freeze([
  "for(const k of ['op','symbol','tf','since','to','depth'])if(p[k]!=null)params.set(k,p[k]);",
  'd.bars=canonicalizeBars(d.bars,p.tf,p.symbol,{refPrice:q?.bid||0});',
]);

function closeBraceAt(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

// The /bars body literal of server.mjs (same extraction as the 3.2 preservation test): the object
// passed to JSON.stringify after `await loadBars(ticker, tf, to, depth)` and before respCache.set.
function barsBodyLiteral(src) {
  const load = src.indexOf('await loadBars(ticker, tf, to, depth)');
  const cache = src.indexOf('respCache.set(cKey, { body', load);
  const at = src.indexOf('const body = JSON.stringify(', load);
  assert.ok(load > 0 && at > load && cache > at, 'server.mjs: the /bars body is built between loadBars and respCache.set');
  const open = src.indexOf('{', at);
  const end = closeBraceAt(src, open);
  assert.ok(end > open, 'server.mjs: the /bars body literal is balanced');
  return src.slice(open, end);
}

// The fake FXCM behind fetchRawResult. Each call records the cursor and the store around it at call
// time: `nextStored` is the stored row at to + 1 (the oldest row of the run the fill extends) and
// `prevStored` the newest stored row at or before the cursor.
function fakeFxcm({ db, series, lacks = null }) {
  const calls = [];
  async function fetchRawResult(ticker, tf, to, maxBars, req) {
    const above = db.getBars(ticker, tf, to + 1, 1).at(-1);
    const below = db.getBars(ticker, tf, to, 1).at(-1);
    const call = { to, maxBars, nextStored: above?.time === to + 1 ? above.time : null, prevStored: below?.time ?? null, rows: 0 };
    calls.push(call);
    req?.fills.push(call);
    let rows = series.filter(b => b.time <= to);
    // FXCM truly lacks the hole: nothing for a cursor inside it.
    if (lacks?.mode === 'empty' && to > lacks.gapFrom && to < lacks.gapBefore) rows = [];
    rows = rows.slice(-Math.min(1200, Math.max(1, maxBars))).map(b => ({ ...b }));
    call.rows = rows.length;
    call.oldest = rows[0]?.time ?? null;
    return { rows, complete: true };
  }
  return { calls, fetchRawResult };
}

// The fixed VPS over the staged store: /bars handler + loadBars (15m branch) + Mac transport.
function fixedVps({ staged, db, literal, fxcm, now }) {
  const verdicts = staged.candleDb.createGapVerdicts({ now });
  const symbols = new Map(['XAUUSD', 'USOIL', 'EURUSD', 'NAS100'].map(s => [s, { name: s }]));
  const phase = 'ready';
  const requests = [];

  async function loadBars(ticker, tf, to, depth, req) {
    assert.ok(!['2', '3'].includes(tf), 'the fake loadBars reproduces the baseTf === tf branch only');
    const safeDepth = Math.min(2400, Math.max(1, Math.trunc(Number(depth) || 300)));
    const baseTf = tf;
    const mult = 1;
    const needBase = Math.min(2400, safeDepth * mult + mult);
    const finish = baseRows => (baseRows.length ? baseRows.slice(-safeDepth) : []);
    if (to > 0) {
      const served = await staged.candleDb.serveHistorical({
        db,
        verdicts,
        fetchRawResult: (t, f, c, n) => fxcm.fetchRawResult(t, f, c, n, req),
        ready: () => true,
        refPrice: () => 0,
      }, { symbol: ticker, tf: baseTf, to, need: needBase });
      const bars = finish(served.bars);
      const meta = { ...served.meta };
      if (Object.hasOwn(meta, 'noData')) meta.noData = bars.length === 0;
      return { bars, meta };
    }
    const live = db.getConnectedBars(ticker, baseTf, to, needBase, { cut: 'hole' });
    const gap = live.gap;
    const meta = gap ? { gapBefore: gap.nextTime, gapFrom: gap.prevTime } : {};
    return { bars: finish(live.bars), meta };
  }

  // The /bars handler: argument parsing, loadBars, body.
  async function handle(args) {
    const ticker = String(args.symbol || '').toUpperCase();
    const tf = String(args.tf || '15');
    const to = Math.max(0, Math.min(now(), Math.trunc(Number(args.to) || 0)));
    const depth = Math.min(2400, Math.max(1, Math.trunc(Number(args.depth) || 300)));
    const req = { to, depth, at: now(), fills: [] };
    requests.push(req);
    const { bars, meta } = await loadBars(ticker, tf, to, depth, req);
    const body = JSON.stringify(vm.runInNewContext(`(${literal})`, { phase, symbols, bars, meta, Object, Array }));
    const d = JSON.parse(body);
    req.keys = Object.keys(d);
    req.bars = d.bars.length;
    req.firstBar = d.bars[0]?.time ?? null;
    req.lastBar = d.bars.at(-1)?.time ?? null;
    req.meta = Object.fromEntries(Object.entries(d).filter(([k]) => !['phase', 'count', 'bars'].includes(k)));
    req.count = d.count;
    return body;
  }

  // The Mac transport (createFeed page): URL params as strings, JSON, canonicalizeBars on arrival.
  const remote = async p => {
    if (p?.op !== 'bars') return { phase: 'offline' };
    const args = {};
    for (const k of ['op', 'symbol', 'tf', 'since', 'to', 'depth']) if (p[k] != null) args[k] = String(p[k]);
    const d = JSON.parse(await handle(args));
    if (d?.phase === 'ready' && Array.isArray(d.bars)) d.bars = canonicalizeBars(d.bars, p.tf, p.symbol, { refPrice: 0 });
    return d;
  };
  return { remote, handle, requests, verdicts, symbols };
}

// XAUUSD 15m on the FXCM grid from 2026-08-31 to FIXTURE_NOW, one continuous FXCM series. The
// store lacks the trading days from 2026-09-21 up to (not including) `holeTo` (at least 10
// weekdays, a hole by D1), the shape of the live VPS database: an older era and a newer era with
// nothing between them.
function filledHoleFixture(holeTo) {
  const symbol = 'XAUUSD';
  const tf = '15';
  const full = makeBars({ symbol, tf, from: '2026-08-31', to: FIXTURE_NOW, price: { start: 3420, end: 3609 }, seed: 404 });
  const lo = tradingDayStartMs(dayOf('2026-09-21'));
  const hi = tradingDayStartMs(dayOf(holeTo));
  const hole = full.filter(b => b.time >= lo && b.time < hi);
  const older = full.filter(b => b.time < lo);
  const newer = full.filter(b => b.time >= hi);
  return {
    name: `xauusd-15m-filled-to-${holeTo}`,
    symbol,
    tf,
    key: `${symbol}|${tf}`,
    full,
    hole,
    older,
    newer,
    stored: older.concat(newer),
    gapFrom: older.at(-1).time,
    gapBefore: newer[0].time,
  };
}

describe('P0 integration 20.4: fixed VPS (staged candle store + serveHistorical) through the same chain', () => {
  let root;
  let dirSeq = 0;
  let rig;
  let staged;
  let literal;
  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'nc-p0-int-fixed-'));
    const src = patchedChunk(VELA_P5, VELA_P5_MODULES);
    rig = { src, scope: velaScopeOf(src) };
    staged = await stageServer();
    assert.equal(typeof staged.candleDb.serveHistorical, 'function', 'the staged candle-db exports serveHistorical');
    const [serverSrc, feedSrc] = await Promise.all([
      readFile(path.join(REPO_ROOT, 'azure-fxcm/server.mjs'), 'utf8'),
      readFile(path.join(REPO_ROOT, 'desktop/fxcm-feed.mjs'), 'utf8'),
    ]);
    for (const line of SERVER_LINES) assert.ok(serverSrc.includes(line), `server.mjs still contains: ${line}`);
    for (const line of TRANSPORT_LINES) assert.ok(feedSrc.includes(line), `fxcm-feed.mjs still contains: ${line}`);
    literal = barsBodyLiteral(serverSrc);
    assert.equal(literal.replace(/\s+/g, ' '), '{ phase, count: symbols.size, bars, ...meta }', 'server.mjs builds the /bars body as { phase, count: symbols.size, bars, ...meta }');
  });
  after(async () => {
    await staged?.cleanup();
    if (root) await rm(root, { recursive: true, force: true });
  });
  const newEngine = (remote, now) => engineAt(path.join(root, `engine-${++dirSeq}`), remote, now);
  const inHole = (fx, to) => to > fx.gapFrom && to < fx.gapBefore;
  // A fill at the gap cursor: the cursor sits right before the oldest stored row of the run, and
  // the stored row before it (if any) does not connect to that run.
  // A fill at a gap cursor (historicalServePlan: gap.nextTime - 1): the newest stored row at or
  // before the cursor does not connect to cursor + 1, which is either the oldest stored row of the
  // run being extended or, for a cursor inside the hole, the cursor's own bound.
  const atGapCursor = (fx, c) => c.prevStored == null || classifyBarGap(c.prevStored, c.to + 1, fx.tf, fx.symbol) !== 'connected';

  // Hole shapes FXCM can fill:
  //   '2026-10-05'  10 weekdays, 920 bars: one 1200-bar fill at gapBefore - 1 reaches the older era.
  //   '2026-10-12'  15 weekdays, 1,380 bars: more than one fill (found in task 20.4). The 1200-bar
  //                 fill at gapBefore - 1 returns a full page that stops above the older era, so
  //                 the server records an open seam there. Without it, the 180 unfilled bars
  //                 (Mon 2026-09-21 22:00 .. Tue 09-22 19:45) are rated 'connected' (1 missing
  //                 trading day) and the older era is joined across them. With the seam, the next
  //                 fill runs at the seam cursor and reaches the older era (2.1).
  const FILL_CASES = [
    { holeTo: '2026-10-05', todo: false },
    { holeTo: '2026-10-12', todo: false },
  ];
  for (const fc of FILL_CASES) test(`FXCM has the hole (store lacks 2026-09-21 up to ${fc.holeTo}): scrolling across the former hole returns connected pages back to the series start, fills land in the store, and a second scroll makes no FXCM call for the hole`, { todo: fc.todo || undefined }, async () => {
    const fx = filledHoleFixture(fc.holeTo);
    assert.equal(classifyBarGap(fx.gapFrom, fx.gapBefore, fx.tf, fx.symbol), 'hole', `the stored eras ${iso(fx.gapFrom)} .. ${iso(fx.gapBefore)} are separated by a hole`);
    const db = staged.openDb();
    db.putBars(fx.symbol, fx.tf, fx.stored.map(b => ({ ...b })), { touchMeta: false });
    assert.equal(db.stats().bars, fx.stored.length, 'the staged store holds both eras and nothing in the hole');
    const t0 = FIXTURE_NOW;
    let t = t0;
    const now = () => t;
    const fxcm = fakeFxcm({ db, series: fx.full });
    const vps = fixedVps({ staged, db, literal, fxcm, now });
    const engines = [];
    const wins = [];
    try {
      // --- First scroll: the whole series ---
      const e1 = await newEngine(vps.remote, now);
      engines.push(e1);
      const w1 = await windowAt(rig, e1, t0);
      wins.push(w1);
      assert.equal(w1.h.window.__ncSeriesGap(`fxcm|${fx.symbol}|${fx.tf}`, fx.gapFrom, fx.gapBefore), 'hole', 'the real provider hook classifies the stored gap as a hole');
      const requested = fx.full.length + 500;
      const { ctrl: c1 } = await backfillAt(rig, w1, fx, requested);
      await settleEngine(150);

      const assertContinuous = (ctrl, label) => {
        const raw = plain(ctrl.rawBars);
        const holes = [];
        for (let i = 1; i < raw.length; i++) {
          const cls = classifyBarGap(raw[i - 1].time, raw[i].time, fx.tf, fx.symbol);
          if (cls !== 'connected') holes.push(`${iso(raw[i - 1].time)} -> ${iso(raw[i].time)} ${cls}`);
        }
        assert.deepEqual(holes, [], `${label}: every adjacent pair on the chart connects (${span(raw)})`);
        assert.equal(firstJump(raw), null, `${label}: no era jump`);
        assert.deepEqual(raw.map(OHLC), fx.full.map(OHLC), `${label}: the chart is the FXCM series from its first bar ${iso(fx.full[0].time)} to the live tail (${span(raw)}; want ${span(fx.full)})`);
        const sets = ctrl.callsOf('setBarSeries');
        assert.ok(sets.length > 1, `${label}: the backfill joined several pages`);
        sets.forEach(([bars, opts], i) => {
          assert.equal(firstJump(bars), null, `${label}: setBarSeries call ${i} holds no era jump`);
          assert.equal(opts?.preserveView, true, `${label}: setBarSeries call ${i} keeps the viewport`);
        });
        assert.deepEqual(ctrl.callsOf('completeHistory').map(a => a[0]), ['genesis'], `${label}: history completes once, at the series start`);
        assert.equal(ctrl.calls.filter(c => c.name === 'marketUnavailable').length, 0, `${label}: the market stays available`);
      };
      assertContinuous(c1, 'first scroll');

      // No hole marker blocks the chart: no engine answer carries gap fields, and noData comes only
      // for cursors before the series start.
      const gapAnswers = w1.engineCalls.filter(c => c.gapBefore != null || c.gapFrom != null);
      assert.deepEqual(gapAnswers, [], 'first scroll: no engine answer names a hole');
      const noData = w1.engineCalls.filter(c => c.noData && c.to >= fx.full[0].time);
      assert.deepEqual(noData, [], 'first scroll: noData only before the series start');
      assert.ok(vps.requests.every(r => !r.meta.gapBefore && !r.meta.gapFrom && !r.meta.pending), `first scroll: no server answer carries gap fields or pending (${JSON.stringify(vps.requests.filter(r => Object.keys(r.meta).length).map(r => ({ to: iso(r.to), meta: r.meta })))})`);
      const holeReqs = vps.requests.filter(r => inHole(fx, r.to));
      // One-fill hole: the first answer covers part of it, so the engine pages into it again. A
      // hole larger than one fill is filled by 2 fills in one request (the gap fill, then the
      // open-seam fill), whose answer crosses the whole hole (design Limitations), so one request
      // in the hole is enough there.
      const minHoleReqs = fx.hole.length > 1200 ? 1 : 2;
      assert.ok(holeReqs.length >= minHoleReqs, `first scroll: the engine asked the server for cursors in the former hole (${holeReqs.length}, want >= ${minHoleReqs})`);
      // No answer joins rows across an open seam or an unfilled range: every served page is a
      // contiguous slice of the FXCM series (all FXCM bars between its first and last bar).
      for (const r of vps.requests) {
        if (!r.bars) continue;
        const want = fx.full.filter(b => b.time >= r.firstBar && b.time <= r.lastBar).length;
        assert.equal(r.bars, want, `server answer to=${iso(r.to)}: ${r.bars} bars from ${iso(r.firstBar)} to ${iso(r.lastBar)}, FXCM has ${want} there (no join across a seam)`);
      }
      for (const r of holeReqs) {
        assert.deepEqual(r.keys, ['phase', 'count', 'bars'], `server answer to=${iso(r.to)}: a connected read keeps exactly phase, count and bars`);
        assert.equal(r.count, vps.symbols.size, `server answer to=${iso(r.to)}: count is the catalog size`);
        assert.ok(r.bars > 0, `server answer to=${iso(r.to)} carries bars`);
      }

      // FXCM was asked at the gap cursor: once at gapBefore - 1, every hole call at a gap cursor,
      // at most 2 fills per request; the other calls are before the series start (nothing stored
      // or served there).
      const calls = fxcm.calls;
      assert.ok(calls.length > 0, 'first scroll: the server asked FXCM');
      const holeCalls = calls.filter(c => inHole(fx, c.to));
      const otherCalls = calls.filter(c => !inHole(fx, c.to));
      assert.ok(holeCalls.some(c => c.to === fx.gapBefore - 1 && c.nextStored === fx.gapBefore), `FXCM was asked at the gap cursor gapBefore - 1 = ${iso(fx.gapBefore - 1)} (calls ${JSON.stringify(calls.map(c => iso(c.to)))})`);
      // Open-seam cursor (Property 2): the call directly follows, in the same request, a completed
      // full-page fill whose oldest row stopped above the previous stored row, and sits at that
      // oldest row - 1.
      const atSeamCursor = c => {
        const r = vps.requests.find(q => q.fills.includes(c));
        const p = r ? r.fills[r.fills.indexOf(c) - 1] : null;
        return Boolean(p && p.rows === p.maxBars && p.oldest != null && (p.prevStored == null || p.oldest > p.prevStored) && c.to === p.oldest - 1);
      };
      for (const c of holeCalls) assert.ok(atGapCursor(fx, c) || atSeamCursor(c), `FXCM call to=${iso(c.to)} is at a gap cursor or an open-seam cursor (next stored ${iso(c.nextStored)}, previous stored ${iso(c.prevStored)})`);
      if (fx.hole.length > 1200) {
        // The multi-fill shape: one request fills at gapBefore - 1 (a full page), then at the seam.
        const seamReq = vps.requests.find(r => r.fills.length === 2 && r.fills[0].to === fx.gapBefore - 1 && atSeamCursor(r.fills[1]));
        assert.ok(seamReq, `one request filled at gapBefore - 1 and then at the open seam (${JSON.stringify(vps.requests.filter(r => r.fills.length).map(r => r.fills.map(f => iso(f.to))))})`);
      }
      for (const c of otherCalls) assert.ok(c.to < fx.full[0].time && c.rows === 0, `FXCM call to=${iso(c.to)} outside the hole is before the series start`);
      for (const r of vps.requests) assert.ok(r.fills.length <= 2, `server request to=${iso(r.to)} made ${r.fills.length} FXCM calls (at most 2)`);

      // The filled rows are stored: the staged store now holds the whole FXCM series.
      assert.equal(db.stats().bars, fx.full.length, `the store holds ${db.stats().bars} rows, the FXCM series ${fx.full.length}`);
      const storedHole = db.getBars(fx.symbol, fx.tf, fx.gapBefore - 1, fx.hole.length);
      assert.deepEqual(storedHole.map(OHLC), fx.hole.map(OHLC), 'every bar of the former hole is stored with the FXCM OHLC');
      assert.equal(vps.verdicts.get(fx.symbol, fx.tf, fx.gapFrom, fx.gapBefore), null, 'no verdict for a gap FXCM filled');

      // --- Second scroll: a fresh engine and window on the same server ---
      t = t0 + MINUTE_MS;
      const callsBefore = calls.length;
      const reqBefore = vps.requests.length;
      const e2 = await newEngine(vps.remote, now);
      engines.push(e2);
      const w2 = await windowAt(rig, e2, t);
      wins.push(w2);
      const { ctrl: c2 } = await backfillAt(rig, w2, fx, requested);
      await settleEngine(150);
      assertContinuous(c2, 'second scroll');
      // The fresh engine has no RAM pages, snapshots or markers, so the former hole reaches the
      // server again: a request whose served page holds former-hole bars.
      const second = vps.requests.slice(reqBefore);
      const acrossHole = second.filter(r => r.bars > 0 && r.firstBar <= fx.hole.at(-1).time && r.lastBar >= fx.hole[0].time);
      assert.ok(acrossHole.length >= 1, `second scroll: the server served the former hole again (${JSON.stringify(second.map(r => ({ to: iso(r.to), bars: r.bars })))})`);
      for (const r of acrossHole) assert.equal(r.fills.length, 0, `second scroll: server request to=${iso(r.to)} is served from stored rows with no FXCM call`);
      const newHoleCalls = calls.slice(callsBefore).filter(c => inHole(fx, c.to));
      assert.deepEqual(newHoleCalls.map(c => iso(c.to)), [], 'second scroll: the server answers the former hole from stored rows, with no FXCM call');
      assert.equal(db.stats().bars, fx.full.length, 'second scroll: the store is unchanged');

      // The same request again, straight to the server: stored rows, no FXCM call.
      const direct = calls.length;
      const body = JSON.parse(await vps.handle({ op: 'bars', symbol: fx.symbol, tf: fx.tf, to: String(fx.gapBefore - 1), depth: '2400' }));
      assert.equal(calls.length, direct, 'a repeated request at gapBefore - 1 makes no FXCM call');
      assert.deepEqual(Object.keys(body), ['phase', 'count', 'bars']);
      assert.equal(body.bars.at(-1).time, fx.hole.at(-1).time, 'it ends at the last bar of the former hole');
      const wantPage = fx.full.filter(b => b.time < fx.gapBefore).slice(-2400);
      assert.ok(wantPage[0].time < fx.gapFrom, 'the page reaches into the older era');
      assert.deepEqual(body.bars.map(OHLC), wantPage.map(OHLC), `it serves the FXCM series across the former hole into the older era (${span(body.bars)})`);
    } finally {
      for (const w of wins) w.close();
      for (const e of engines) e.close();
      await settleEngine(20);
      db.close();
    }
  });

  // FXCM lacks the hole. 'empty': FXCM answers nothing for a cursor inside it (as asked in 20.4);
  // 'older-era': FXCM answers the newest bars at or before the cursor, which are the older era's.
  for (const mode of ['empty', 'older-era']) {
    test(`FXCM lacks the hole (${mode}): the server answers noData with the gap fields, the engine sets its marker, the chart stops at the newest era and the verdict cache answers a second request`, async () => {
      const fx = eraFixture('xauusd-15m');
      const db = staged.openDb();
      db.putBars(fx.symbol, fx.tf, fx.bars.map(b => ({ ...b })), { touchMeta: false });
      assert.equal(db.stats().bars, fx.bars.length);
      const t0 = FIXTURE_NOW;
      let t = t0;
      const now = () => t;
      const fxcm = fakeFxcm({ db, series: fx.bars, lacks: { mode, gapFrom: fx.gapFrom, gapBefore: fx.gapBefore } });
      const vps = fixedVps({ staged, db, literal, fxcm, now });
      const engines = [];
      const wins = [];
      try {
        const e1 = await newEngine(vps.remote, now);
        engines.push(e1);
        const w1 = await windowAt(rig, e1, t0);
        wins.push(w1);
        const requested = fx.newer.length + 1000;
        const { ctrl: c1 } = await backfillAt(rig, w1, fx, requested);
        await settleEngine(150);
        assertStopsAtNewestEra(fx, c1, `${mode} first scroll`);

        // FXCM was asked only inside the hole, at gap cursors, once at gapBefore - 1, at most twice
        // per request. loadHistory's parallel older page can also land a cursor inside the hole;
        // the server then fills at that cursor (its gap is gapFrom .. cursor + 1).
        const calls = fxcm.calls;
        const callList = JSON.stringify(calls.map(c => iso(c.to)));
        assert.ok(calls.length >= 1 && calls.length <= 2, `one or two FXCM calls (${callList})`);
        for (const c of calls) {
          assert.ok(inHole(fx, c.to), `FXCM call to=${iso(c.to)} is inside the hole`);
          assert.ok(atGapCursor(fx, c), `FXCM call to=${iso(c.to)} is at a gap cursor (previous stored ${iso(c.prevStored)})`);
          assert.equal(c.prevStored, fx.gapFrom, `FXCM call to=${iso(c.to)}: the stored row before it is the older era's newest bar`);
        }
        assert.ok(calls.some(c => c.to === fx.gapBefore - 1 && c.nextStored === fx.gapBefore), `FXCM was asked at gapBefore - 1 (${callList})`);
        for (const r of vps.requests) assert.ok(r.fills.length <= 2, `server request to=${iso(r.to)} made ${r.fills.length} FXCM calls (at most 2)`);
        assert.equal(vps.verdicts.get(fx.symbol, fx.tf, fx.gapFrom, fx.gapBefore), 'nodata', 'the server cached a nodata verdict for the hole');
        assert.equal(db.stats().bars, fx.bars.length, 'the store keeps every row and gains none');

        // The server's answers for cursors in the hole: no bars, noData and the gap fields; at
        // gapBefore - 1 they name the whole hole.
        const holeReqs = vps.requests.filter(r => inHole(fx, r.to));
        assert.ok(holeReqs.length >= 1, 'the engine asked the server for a cursor in the hole');
        for (const r of holeReqs) {
          assert.deepEqual(r.keys, ['phase', 'count', 'bars', 'noData', 'gapBefore', 'gapFrom'], `server answer to=${iso(r.to)} adds exactly the gap fields`);
          assert.equal(r.bars, 0, `server answer to=${iso(r.to)} serves no bars`);
          assert.equal(r.meta.noData, true);
          assert.equal(r.meta.gapFrom, fx.gapFrom, `server answer to=${iso(r.to)}: gapFrom is the older era's newest bar`);
          assert.ok(r.meta.gapBefore === fx.gapBefore || r.meta.gapBefore === r.to + 1, `server answer to=${iso(r.to)}: gapBefore ${iso(r.meta.gapBefore)} is the newer era's first bar or cursor + 1`);
        }
        const atEdge = holeReqs.find(r => r.to === fx.gapBefore - 1);
        assert.ok(atEdge, 'the server was asked at gapBefore - 1');
        assert.deepEqual(atEdge.meta, { noData: true, gapBefore: fx.gapBefore, gapFrom: fx.gapFrom }, 'the answer at gapBefore - 1 names the whole hole');
        assert.ok(w1.engineCalls.some(c => c.gapBefore === fx.gapBefore && c.gapFrom === fx.gapFrom), 'the gap fields reach the provider');

        // The engine marker: new cursors in the hole within 10 minutes make no server request.
        for (const to of [fx.gapFrom + 1, fx.gapFrom + 40 * DAY_MS, fx.gapBefore - 2]) {
          const before = vps.requests.length;
          const res = await e1.query({ op: 'bars', symbol: fx.symbol, tf: fx.tf, to, limit: 777 });
          assert.equal(vps.requests.length - before, 0, `engine query to=${iso(to)} is answered by the marker`);
          assert.equal(res?.phase, 'ready');
          assert.equal(res.bars?.length ?? 0, 0);
          assert.equal(res.noData, true);
          assert.equal(res.gapBefore, fx.gapBefore);
          assert.equal(res.gapFrom, fx.gapFrom);
        }
        await assertDiskHasNoHole(e1, fx, `${mode} first scroll`);

        // --- Second request: a fresh engine (no marker) reaches the server, which answers from the
        // verdict cache without asking FXCM ---
        t = t0 + MINUTE_MS;
        const reqBefore = vps.requests.length;
        const callsAfterFirst = calls.length;
        const e2 = await newEngine(vps.remote, now);
        engines.push(e2);
        const w2 = await windowAt(rig, e2, t);
        wins.push(w2);
        const { ctrl: c2 } = await backfillAt(rig, w2, fx, requested);
        await settleEngine(150);
        assertStopsAtNewestEra(fx, c2, `${mode} second scroll`);
        const secondHole = vps.requests.slice(reqBefore).filter(r => inHole(fx, r.to));
        assert.ok(secondHole.some(r => r.to === fx.gapBefore - 1), 'second scroll: the fresh engine asked the server at gapBefore - 1 again');
        for (const r of secondHole) {
          assert.equal(r.fills.length, 0, `second scroll: server request to=${iso(r.to)} makes no FXCM call`);
          assert.equal(r.meta.noData, true, `second scroll: server request to=${iso(r.to)} answers noData from the verdict`);
          assert.equal(r.meta.gapFrom, fx.gapFrom);
        }
        assert.equal(calls.length, callsAfterFirst, `second scroll: no new FXCM call (${JSON.stringify(calls.map(c => iso(c.to)))})`);
      } finally {
        for (const w of wins) w.close();
        for (const e of engines) e.close();
        await settleEngine(20);
        db.close();
      }
    });
  }
});

// --- Task 20.5: Replay stepping integration ---
//
// Requirements 2.8, 2.10. Replay on XAUUSD·FXCM 4H switches to 15m, steps and autoplays past the
// queued bars through one transient failed forward chunk, stalls after four failed chunks in a
// row, shows the chart-runtime notice, and resumes from its Retry button.
//
// Real code:
//   Vela EngineOrchestrator       patched chunk-P5CV6FJE.js (vela-patches/replay.mjs +
//                                 series-guard.mjs): every method vela-patches adds
//                                 (canChangeReplayResolution, loadReplayWindowAt, replayLoadForward,
//                                 replayForwardStall, replayAwaitForward, replayRetryForward,
//                                 replayTapeAtLiveEdge, ...) and the vendored or patched playback
//                                 methods replayStart, replayStep, replayPlay, replayPause,
//                                 scheduleReplayStep, replayAdvance, clearReplayTimer,
//                                 completeReveal, prefetchTicks, settleFormingBar, dropTickFetches,
//                                 endReplay and replayState, bound to createFakeReplayController.
//   Vela ReplayControl            the facade chart.replay (patched: retryForward()), over the same
//                                 controller.
//   Vela CachingDataFeed+BarStore same patched chunk plus the build.mjs inline pair that passes
//                                 anchor 'from' requests through to the provider (checked below).
//   WebView FXCM provider         fxcm-provider.js in fxcm-harness.mjs: real getBars (to- and
//                                 from-anchored), notePhase, gap marks and the real __ncSeriesGap,
//                                 __ncSeriesForwardEnd and __ncSeriesBarEnd hooks, which the Vela
//                                 code receives as its globals.
//   Mac engine                    recentCharts -> loadHistory (anchor 'from' runs
//                                 loadForwardHistory) -> historyReader(calendarHistory(remote))
//                                 with a temp-dir historyStore (engineAt, as in 20.3).
//   Stall notice                  desktop/macos/chart-runtime.js in vm with a small fake DOM, its
//                                 listeners attached to the controller's events; Retry is the
//                                 notice's own button.
//
// Faked or emulated:
//   - The VPS: one continuous FXCM series per timeframe (no holes); a cursor request returns the
//     newest `depth` rows at or before the cursor. During an outage window it answers every
//     non-prefetch forward probe with {phase: 'timeout'} or {phase: 'offline'}. The window is
//     opened for exactly the Vela forward requests listed in the plan (the test decides which
//     chunks the VPS fails); background prefetches are always served.
//   - The timeframe switch: setMarket and loadMarketInner (renderer, indicators, live
//     subscription) do not run. Their Replay steps are run in order instead: the patched
//     canChangeReplayResolution, endReplay(null, {restore: false, resume: false}), the timeframe
//     change, loadReplayWindowAt(revealedEnd) (the build.mjs loadMarketInner carry), setBarSeries
//     and the carried replayStart({from: revealedEnd - 15m}). tv-replay.js, which wraps these in
//     the app (anchor and window size, a 320-bar forward prefetch), is covered by Property 9 and
//     the 14.x tests and is not loaded here.
//   - canHeal() is false, so replayStart starts no backward replayLoadMore (backfill is 20.3/20.4).
//   - Clocks: the Vela fake timers are the master clock; the engine reads it, and the harness clock
//     is set to it before every provider request. loadForwardHistory's 17.5 s deadline and the
//     history-reader lookAhead timers run on the real clock. Each beat advances the fake clock by
//     one play interval and then waits for the forward request in flight, so every answer lands at
//     the fake time it was asked and the retry delays are exact.
const RS_SYMBOL = 'XAUUSD';
const RS_INTERVAL_MS = 50;
const RS_RETRY_DELAYS = Object.freeze([600, 1500, 4000]);
// build.mjs inline pair on CachingDataFeed.loadRange (not part of vela-patches/*.mjs).
const RS_FEED_FROM = '  async loadRange(cfg, range) {\n    if (!this.inner.loadRange) return this.inner.load(cfg);';
const RS_FEED_TO = '  async loadRange(cfg, range) {\n    if (!this.inner.loadRange) return this.inner.load(cfg);\n    if (range?.anchor === "from") return this.inner.loadRange(cfg, range);';
const RS_PLAYBACK_METHODS = Object.freeze(['replayStart', 'replayStep', 'replayPlay', 'replayPause', 'scheduleReplayStep', 'replayAdvance', 'clearReplayTimer', 'completeReveal', 'prefetchTicks', 'settleFormingBar', 'dropTickFetches', 'endReplay', 'replayState']);
const RS_ERROR_TEXT = 'Replay paused · the next bars did not load';

function rsMemberNames(src) {
  const { bodyStart, end } = locateClass(src, 'EngineOrchestrator');
  const names = new Set();
  for (const m of src.slice(bodyStart, end).matchAll(/^ {2}(?:static\s+)?(?:async\s+)?(?:\*\s*)?(?:(?:get|set)\s+)?([A-Za-z_$][\w$]*)\s*\(/gm)) names.add(m[1]);
  for (const kw of ['if', 'for', 'while', 'switch', 'catch', 'function', 'return']) names.delete(kw);
  return names;
}

// Methods vela-patches adds to EngineOrchestrator (patched class minus vendored class).
function rsAddedMethods(patched, vendored) {
  const before = rsMemberNames(vendored);
  return [...rsMemberNames(patched)].filter(n => {
    if (before.has(n)) return false;
    try {
      extractMethod(patched, 'EngineOrchestrator', n);
      return true;
    } catch {
      return false;
    }
  });
}

// The VPS over one continuous series per timeframe, with an outage switch for forward probes.
function connectedVps(seriesByTf, now) {
  const calls = [];
  const outage = { phase: null };
  const remote = async p => {
    if (p?.op !== 'bars') return { phase: 'offline' };
    const call = { to: Number(p.to) || 0, tf: String(p.tf), forward: p.dir === 'forward', prefetch: Boolean(p.prefetch), depth: Number(p.depth) || 300, at: now() };
    calls.push(call);
    if (call.forward && !call.prefetch && outage.phase) {
      call.failed = outage.phase;
      return { phase: outage.phase };
    }
    const cut = call.to > 0 ? call.to : now();
    const rows = (seriesByTf[call.tf] ?? []).filter(b => b.time <= cut).slice(-call.depth).map(b => ({ ...b }));
    call.bars = rows.length;
    return { phase: 'ready', count: rows.length, bars: rows };
  };
  return { remote, calls, outage };
}

// chart-runtime.js in a fresh vm context with a small fake DOM (as in the 14.6 notice tests). Its
// chart.on listeners receive every event the controller emits; chart.replay is the Vela facade.
class RsElement {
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

async function rsLoadChartRuntime(ctrl, replay) {
  const code = await readFile(path.join(REPO_ROOT, 'desktop/macos/chart-runtime.js'), 'utf8');
  const host = {
    children: [],
    querySelector(sel) {
      return sel === ':scope > [data-nc-w2-pill]' ? (this.children.find(ch => ch.dataset?.ncW2Pill === '1') ?? null) : null;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
  };
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    head: { appendChild: el => el },
    createElement: tag => new RsElement(tag),
  });
  const window = Object.assign(new EventTarget(), { __NC_DESKTOP__: true });
  vm.runInNewContext(code, {
    window, document, location: { pathname: '/chart' }, performance,
    requestAnimationFrame() { return 1; }, cancelAnimationFrame() {},
    // chart-runtime's own timers (pill fades, watchdogs) are recorded and never fire.
    setTimeout() { return 1; }, clearTimeout() {},
  }, { filename: 'chart-runtime.js' });
  const listeners = new Map();
  const setMarketCalls = [];
  const chart = {
    renderer: { wrapper: { closest: () => host }, bars: Array(50), coords: { dpr: 2, width: 1000, height: 600, getViewport: () => ({ barSpacing: 10, rightOffset: 10 }) } },
    get market() { return ctrl.config.market; },
    replay,
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
      return () => listeners.set(ev, listeners.get(ev).filter(x => x !== fn));
    },
    setMarket(arg) { setMarketCalls.push({ ...arg }); },
  };
  window.__ncActiveWorkspace = { cells: () => [{ chart }] };
  window.dispatchEvent(new Event('noobchart:workspace-mounted'));
  assert.ok(listeners.get('replay:forward-stalled')?.length, 'chart-runtime registers a replay:forward-stalled listener');
  const pills = () => host.children.filter(ch => ch.dataset?.ncW2Pill === '1');
  const descendants = el => el.children.flatMap(ch => [ch, ...descendants(ch)]);
  return {
    setMarketCalls,
    dispatch(name, payload) {
      for (const fn of listeners.get(name) ?? []) fn(payload);
    },
    pills,
    visible: () => pills().filter(p => !p.hidden),
    text: el => el.children.map(ch => ch.textContent).join(' '),
    buttons: el => descendants(el).filter(ch => ch.tagName === 'BUTTON'),
  };
}

// The patched chunk and the methods the Replay suites bind (shared by 20.5 and 20.6): `src` is
// chunk-P5CV6FJE.js with vela-patches/replay.mjs + series-guard.mjs, `feedSrc` adds the build.mjs
// CachingDataFeed pair, `names` are the methods vela-patches adds plus the playback methods.
async function rsPrepare() {
  const vendored = readVendoredChunk(VELA_P5);
  const src = patchedChunk(VELA_P5, VELA_P5_MODULES);
  const scope = velaScopeOf(src);
  // The build.mjs CachingDataFeed pair, applied as build.mjs applies it (first match).
  const buildSrc = await readFile(path.join(REPO_ROOT, 'build.mjs'), 'utf8');
  const asTemplate = s => s.replace(/\n/g, '\\n');
  assert.ok(buildSrc.includes(asTemplate(RS_FEED_FROM)) && buildSrc.includes(asTemplate(RS_FEED_TO)), 'build.mjs still passes anchor "from" requests through CachingDataFeed.loadRange');
  assert.ok(countMatches(src, RS_FEED_FROM) >= 1, 'the CachingDataFeed.loadRange head is in the chunk');
  const feedSrc = src.replace(RS_FEED_FROM, RS_FEED_TO);
  assert.match(extractMethod(feedSrc, 'CachingDataFeed', 'loadRange'), /if \(range\?\.anchor === "from"\) return this\.inner\.loadRange\(cfg, range\);/, 'the pair lands in CachingDataFeed.loadRange');
  const added = rsAddedMethods(src, vendored);
  for (const n of ['canChangeReplayResolution', 'loadReplayWindowAt', 'replayLoadForward', 'replayForwardStall', 'replayAwaitForward', 'replayRetryForward', 'replayTapeAtLiveEdge']) {
    assert.ok(added.includes(n), `vela-patches adds ${n} (added: ${added.join(', ')})`);
  }
  for (const n of ['replayStep', 'completeReveal', 'endReplay', 'replayState', 'replayStart']) {
    assert.notEqual(extractMethod(src, 'EngineOrchestrator', n), extractMethod(vendored, 'EngineOrchestrator', n), `${n} under test is the one patched by vela-patches/replay.mjs`);
  }
  assert.match(extractClass(src, 'ReplayControl'), /retryForward\(\) \{\s*return this\.ctrl\.replayRetryForward\(\);/, 'the ReplayControl facade under test has retryForward()');
  const names = [...new Set([...added, ...RS_PLAYBACK_METHODS])];
  return { vendored, src, feedSrc, scope, names };
}

describe('P0 integration 20.5: Replay 4H → 15m on XAUUSD·FXCM stepping through the real forward chain', () => {
  let root;
  let src;
  let feedSrc;
  let scope;
  let names;
  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'nc-p0-int-replay-'));
    ({ src, feedSrc, scope, names } = await rsPrepare());
  });
  after(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  test('the 15m switch is allowed with the real hooks; stepping and autoplay run past the queued bars through one failed forward chunk; four failures in a row stall with the notice, and Retry resumes playback with the next bars; the provider stays ready', async () => {
    const T0 = FIXTURE_NOW;
    const T = createFakeTimers({ now: T0 });
    const now = () => T.now();
    const m15 = makeBars({ symbol: RS_SYMBOL, tf: '15', from: '2026-08-03', to: FIXTURE_NOW, price: { start: 3400, end: 3650 }, seed: 505 });
    const h4 = makeBars({ symbol: RS_SYMBOL, tf: '240', from: '2026-08-03', to: FIXTURE_NOW, price: { start: 3400, end: 3650 }, seed: 506 });
    const vps = connectedVps({ 15: m15, 240: h4 }, now);
    const engine = await engineAt(path.join(root, 'engine'), vps.remote, now);
    let win = null;
    try {
      win = await windowAt({ src: feedSrc, scope }, engine, T0);
      const h = win.h;
      const phase = () => h.debug()?.phase;
      assert.equal(phase(), 'ready', 'the provider is ready before Replay');

      // Every provider request: the harness clock follows the Vela clock, and each Vela forward
      // request (anchor 'from') after `tracking` is recorded with the outage the plan assigns it.
      const inner = win.feed.inner;
      const innerLoad = inner.loadRange;
      const fwd = [];
      let plan = null;
      let tracking = false;
      let ctrl = null;
      inner.loadRange = async function (cfg, range) {
        h.clock.set(T.now());
        const forward = range?.anchor === 'from';
        const outagePhase = forward && tracking && plan?.length ? plan.shift() : null;
        const rec = forward && tracking ? { at: T.now(), from: range.from, to: range.to, limit: range.limit, outage: outagePhase, queue: ctrl.replayQueue?.length ?? null, revealed: ctrl.rawBars.length, remoteFrom: vps.calls.length, engineFrom: win.engineCalls.length } : null;
        if (rec) fwd.push(rec);
        vps.outage.phase = outagePhase;
        try {
          const bars = await innerLoad.call(this, cfg, range);
          if (rec) {
            rec.bars = plain(bars ?? []);
            rec.phase = phase();
            rec.remote = vps.calls.slice(rec.remoteFrom);
            rec.engine = win.engineCalls.slice(rec.engineFrom);
          }
          return bars;
        } finally {
          vps.outage.phase = null;
        }
      };

      // The real provider hooks, as the Vela globals; forward-end answers are recorded.
      const real = { gap: h.window.__ncSeriesGap, fwdEnd: h.window.__ncSeriesForwardEnd, barEnd: h.window.__ncSeriesBarEnd };
      for (const [k, fn] of Object.entries(real)) assert.equal(fn?.__ncSeriesHookOwner, 'fxcm', `the ${k} hook is the FXCM provider hook`);
      const fwdEndAnswers = [];
      const globals = {
        __ncSeriesGap: (k, a, b) => real.gap(k, a, b),
        __ncSeriesForwardEnd: (k, after) => {
          const answer = real.fwdEnd(k, after);
          fwdEndAnswers.push({ key: String(k), after, answer: plain(answer) });
          return answer;
        },
        __ncSeriesBarEnd: (k, t) => real.barEnd(k, t),
        isDataUnavailableError,
        isVariableDurationTimeframe,
      };

      // Replay is active on 4H: 300 revealed bars before 2026-10-14 12:00Z, 60 queued.
      const cutAt = Date.UTC(2026, 9, 14, 12);
      const h4Revealed = h4.filter(b => b.time < cutAt).slice(-300);
      const h4Queue = h4.filter(b => b.time >= cutAt).slice(0, 60);
      ctrl = createFakeReplayController({
        timers: T,
        market: { provider: 'fxcm', symbol: `FXCM:${RS_SYMBOL}`, timeframe: '240', bars: 300 },
        rawBars: h4Revealed,
        replayQueue: h4Queue,
        canHeal: false,
      });
      ctrl.feed = win.feed;
      ctrl.replayTickFetches = new Map();
      ctrl.replayTickSource = null;
      ctrl.replayTimer = null;
      for (const n of ['restartNativeIndicators', 'restartChartTypeEngine']) ctrl[n] = () => {};
      bindMethods(ctrl, src, { names, functions: scope.functions, vars: scope.vars, globals });
      const ReplayControl = loadClass(src, 'ReplayControl');
      const replay = new ReplayControl(ctrl);
      const ui = await rsLoadChartRuntime(ctrl, replay);
      // Every controller event, with the fake time, also reaches the chart-runtime listeners.
      const events = [];
      const recordEmit = ctrl.events.emit;
      ctrl.events.emit = function (name, payload) {
        recordEmit.call(this, name, payload);
        events.push({ t: T.now(), name, payload: plain(payload) });
        ui.dispatch(name, payload);
      };
      const eventsOf = name => events.filter(e => e.name === name);
      const fwdLog = () => JSON.stringify(fwd.map(f => ({ at: iso(f.at), from: iso(f.from), outage: f.outage, queue: f.queue, bars: f.bars?.length })));

      // Beats: one play interval of fake time, then wait for the forward request in flight.
      const settleForward = async () => {
        for (let i = 0; i < 50 && ctrl.replayForwardInflight; i++) {
          await ctrl.replayForwardInflight;
          await T.flush();
        }
        assert.equal(ctrl.replayForwardInflight, null, 'the forward request settles');
      };
      const beat = async () => {
        await T.advance(RS_INTERVAL_MS);
        await settleForward();
      };
      const runUntil = async (pred, max, label) => {
        for (let i = 0; i < max; i++) {
          if (pred()) return i;
          await beat();
        }
        assert.fail(`${label}: not reached after ${max} beats (queue ${ctrl.replayQueue?.length}, playing ${ctrl.replayPlaying}, forward ${fwdLog()})`);
      };
      // The tape (revealed + queued) is a contiguous slice of the FXCM 15m series.
      const assertTape = label => {
        const tape = [...plain(ctrl.rawBars), ...plain(ctrl.replayQueue ?? [])];
        const want = m15.filter(b => b.time >= tape[0].time && b.time <= tape.at(-1).time);
        assert.deepEqual(tape.map(OHLC), want.map(OHLC), `${label}: the tape (${span(tape)}) is the FXCM 15m series with no gap or duplicate`);
        return tape;
      };
      const nextAfter = t => m15.find(b => b.time > t);

      // --- 4H → 15m switch (Requirement 2.10) ---
      const key4 = `fxcm|${RS_SYMBOL}|240`;
      const revealedEnd = real.barEnd(key4, h4Revealed.at(-1).time);
      assert.ok(Number.isFinite(revealedEnd) && revealedEnd > h4Revealed.at(-1).time, `the real __ncSeriesBarEnd gives the 4H bar end (${iso(revealedEnd)})`);
      const engineBeforeSwitch = win.engineCalls.length;
      const allowed = await ctrl.canChangeReplayResolution('15');
      assert.equal(allowed, true, 'canChangeReplayResolution allows 15m: its bars connect to the cut');
      assert.deepEqual(eventsOf('replay:tf-unavailable'), [], 'no replay:tf-unavailable');
      assert.deepEqual(ui.visible(), [], 'no chart-runtime notice for the switch');
      const check = win.engineCalls.slice(engineBeforeSwitch);
      assert.ok(check.some(c => c.anchor === 'to' && c.to === revealedEnd - 1 && c.limit === 38 && c.bars >= 30), `the 38-bar 15m check reached the engine at ${iso(revealedEnd - 1)} (${JSON.stringify(check)})`);

      // The carry, in the order setMarket and the patched loadMarketInner run it.
      ctrl.endReplay(null, { restore: false, resume: false });
      assert.equal(ctrl.replayQueue, null, 'the 4H Replay ends silently for the switch');
      ctrl.config.market.timeframe = '15';
      ctrl.generation += 1;
      const winBars = await ctrl.loadReplayWindowAt(revealedEnd, ctrl.generation);
      assert.ok(Array.isArray(winBars) && winBars.length > 0, 'loadReplayWindowAt loads the 15m window');
      ctrl.setBarSeries(winBars);
      await ctrl.replayStart({ from: revealedEnd - 15 * MINUTE_MS });
      assert.ok(ctrl.replayQueue?.length > 160, `the 15m Replay holds a queue (${ctrl.replayQueue?.length})`);
      assert.equal(ctrl.rawBars.at(-1).time, m15.filter(b => b.time < revealedEnd).at(-1).time, 'the cut reveals every 15m bar that closed by the 4H bar end');
      assert.equal(ctrl.replayForwardExhausted, false, 'forward history is not exhausted far from the live edge');
      assertTape('after the switch');
      const tapeEnd0 = ctrl.replayQueue.at(-1).time;
      assert.ok(win.engineCalls.some(c => c.anchor === 'from'), 'the window load used the engine forward path');
      assert.equal(phase(), 'ready');

      // --- Stepping, then autoplay through one failed forward chunk ---
      tracking = true;
      const firstStepFrom = ctrl.rawBars.length;
      for (let i = 0; i < 3; i++) assert.equal(replay.step(), true, `chart.replay.step() ${i + 1} reveals a bar`);
      assert.equal(ctrl.rawBars.length, firstStepFrom + 3, 'three manual steps reveal three bars');
      assertTape('after manual steps');
      plan = ['timeout'];
      replay.play(RS_INTERVAL_MS);
      assert.equal(ctrl.replayPlaying, true, 'autoplay starts');
      await runUntil(() => fwd.length >= 2 && fwd[1].bars !== undefined, 1500, 'the retried forward chunk');
      const [f0, f1] = fwd;
      assert.equal(f0.queue, 160, `the first forward request leaves at 160 queued bars (${fwdLog()})`);
      assert.equal(f0.from, tapeEnd0 + 1, 'it asks from the tape end');
      assert.equal(f0.outage, 'timeout');
      assert.deepEqual(f0.bars, [], 'the failed chunk is empty');
      assert.ok(f0.engine.some(c => c.anchor === 'from'), 'the failed chunk went provider → engine as a from-anchored request');
      assert.ok(f0.remote.some(c => c.forward && !c.prefetch && c.failed === 'timeout'), `the engine forward probe met the VPS timeout (${JSON.stringify(f0.remote)})`);
      assert.equal(f0.phase, 'ready', 'the provider stays ready after the timeout');
      assert.equal(f1.at - f0.at, RS_RETRY_DELAYS[0], 'the retry runs 600 ms after the failure');
      assert.equal(f1.from, f0.from, 'the retry asks from the same tape end');
      assert.equal(f1.outage, null);
      assert.ok(f1.bars.length > 0, 'the retried chunk carries bars');
      assert.equal(f1.bars[0].time, nextAfter(tapeEnd0).time, 'the chunk starts at the next FXCM bar after the tape');
      assert.ok(f1.engine.some(c => c.anchor === 'from' && c.bars > 0), 'the bars came through the engine forward path');
      assert.equal(f1.phase, 'ready');
      assert.ok(f1.revealed - f0.revealed >= RS_RETRY_DELAYS[0] / RS_INTERVAL_MS - 1, `playback kept stepping during the retry wait (${f1.revealed - f0.revealed} bars)`);
      assert.deepEqual(eventsOf('replay:pause'), [], 'playback never paused for the transient failure');
      assert.deepEqual(eventsOf('replay:forward-stalled'), [], 'no stall notice for the transient failure');
      assert.deepEqual(ui.visible(), [], 'no chart-runtime notice for the transient failure');
      assert.equal(ctrl.replayPlaying, true);
      assert.equal(ctrl.replayForwardExhausted, false);
      assertTape('after the retried chunk');
      assert.ok(fwdEndAnswers.some(a => a.key === `fxcm|${RS_SYMBOL}|15` && a.after === tapeEnd0 && a.answer === undefined), 'the provider gave no definite end for the failed chunk');
      await runUntil(() => ctrl.rawBars.at(-1).time > tapeEnd0, 400, 'autoplay past the first tape end');
      assert.ok(ctrl.rawBars.some(b => b.time === f1.bars[0].time), 'autoplay revealed the appended bars');

      // --- Four failed chunks in a row: stall, notice ---
      plan = ['offline', 'timeout', 'offline', 'timeout'];
      await runUntil(() => eventsOf('replay:forward-stalled').length > 0, 3000, 'the forward stall');
      assert.equal(fwd.length, 6, `four forward requests after the recovery (${fwdLog()})`);
      const fails = fwd.slice(2);
      const stallCursor = fails[0].from - 1;
      assert.equal(fails[0].queue, 160, 'the next forward load starts at 160 queued bars');
      assert.equal(stallCursor, f1.bars.at(-1).time, 'it asks from the end of the recovered chunk');
      assert.deepEqual(fails.map(f => f.outage), ['offline', 'timeout', 'offline', 'timeout']);
      for (const [i, f] of fails.entries()) {
        assert.equal(f.from, fails[0].from, `failure ${i + 1} asks from the same tape end`);
        assert.deepEqual(f.bars, [], `failure ${i + 1} is an empty chunk`);
        assert.ok(f.remote.some(c => c.forward && !c.prefetch && c.failed === f.outage), `failure ${i + 1} met the VPS ${f.outage} on the engine forward path`);
        assert.equal(f.phase, 'ready', `the provider stays ready after the scoped ${f.outage} answer ${i + 1}`);
      }
      assert.deepEqual(fails.slice(1).map((f, i) => f.at - fails[i].at), RS_RETRY_DELAYS, 'retries after 600, 1500 and 4000 ms');
      const stalls = eventsOf('replay:forward-stalled');
      assert.equal(stalls.length, 1, 'one stall notice');
      assert.deepEqual(stalls[0].payload, { reason: 'error', cursorTime: stallCursor, resumeAt: null }, 'the stall names the tape end');
      assert.equal(stalls[0].t, fails[3].at, 'the stall follows the fourth failure at once');
      const stallIdx = events.indexOf(stalls[0]);
      assert.equal(events[stallIdx - 1]?.name, 'replay:pause', 'playback pauses right before the notice');
      assert.equal(ctrl.replayPlaying, false, 'playback is paused');
      assert.ok(ctrl.replayQueue.length > 0, `bars are still queued at the stall (${ctrl.replayQueue.length})`);
      assert.equal(fwdEndAnswers.filter(a => a.after === stallCursor && a.answer === undefined).length, fails.length, 'the provider gave no definite end for any of the four failed chunks');
      assert.deepEqual(eventsOf('replay:end'), [], 'Replay did not end');
      const shown = ui.visible();
      assert.equal(shown.length, 1, 'one chart-runtime notice');
      assert.equal(ui.text(shown[0]), `${RS_ERROR_TEXT} Retry`, 'the error notice with Retry');
      const buttons = ui.buttons(shown[0]);
      assert.equal(buttons.length, 1);
      assert.equal(buttons[0].textContent, 'Retry');
      // Nothing moves while stalled: no automatic request, no step.
      const revealedAtStall = ctrl.rawBars.length;
      const queuedAtStall = ctrl.replayQueue.length;
      await T.advance(10_000);
      await settleForward();
      assert.equal(fwd.length, 6, 'no forward request without Retry');
      assert.equal(ctrl.rawBars.length, revealedAtStall, 'no step while stalled');
      assert.equal(eventsOf('replay:forward-stalled').length, 1, 'still one stall notice');
      assert.equal(phase(), 'ready');

      // --- Retry: the notice's button → chart.replay.retryForward() ---
      plan = null;
      buttons[0].onclick();
      assert.deepEqual(ui.visible(), [], 'Retry hides the notice');
      assert.deepEqual(ui.setMarketCalls, [], 'Retry does not reload the market');
      assert.equal(ctrl.replayPlaying, true, 'Retry resumes playback at once');
      assert.equal(fwd.length, 7, 'Retry asks for the next chunk at once');
      const fr = fwd[6];
      assert.equal(fr.at, T.now());
      assert.equal(fr.from, stallCursor + 1, 'it asks from the stalled tape end');
      await settleForward();
      assert.ok(fr.bars.length > 0, 'the chunk after Retry carries bars');
      assert.equal(fr.bars[0].time, nextAfter(stallCursor).time, 'it starts at the next FXCM bar after the tape');
      assert.ok(fr.engine.some(c => c.anchor === 'from' && c.bars > 0), 'through the engine forward path');
      assert.equal(ctrl.replayQueue.length, queuedAtStall + fr.bars.length, 'the bars are appended to the queue');
      assert.ok(eventsOf('replay:queue').some(e => e.t === fr.at && e.payload.remaining === ctrl.replayQueue.length), 'replay:queue announces them');
      assertTape('after Retry');
      await runUntil(() => ctrl.rawBars.at(-1).time > stallCursor, 200, 'playback past the stalled tape end');
      assert.equal(ctrl.rawBars.at(-1).time > stallCursor, true);
      assert.ok(ctrl.rawBars.some(b => b.time === fr.bars[0].time), 'playback revealed the bars loaded by Retry');
      assert.equal(ctrl.replayPlaying, true, 'playback continues');
      assertTape('at the end');
      assert.deepEqual(ui.visible(), [], 'no notice after the recovery');
      assert.equal(eventsOf('replay:forward-stalled').length, 1, 'no second stall');
      assert.deepEqual(eventsOf('replay:end'), [], 'Replay is still running');
      assert.equal(ctrl.replayForwardExhausted, false);
      assert.equal(phase(), 'ready', 'the provider phase stays ready throughout');
      assert.ok(fwd.every(f => f.phase === 'ready'), 'ready after every forward chunk');
      assert.equal(h.network.attempts.length, 0, 'no network API was touched');
      ctrl.endReplay('stopped', { restore: false, resume: false });
    } finally {
      win?.close();
      engine.close();
      await settleEngine(30);
    }
  });
});

// --- Task 20.6: Replay exit after a forward stall ---
//
// Requirements 2.9, 2.17 (and clause 1.15). Replay on XAUUSD·FXCM 15m stalls, then the user exits
// through chart.replay.stop(). The exit must keep the provider ready, reload the live tail once
// through the real provider -> engine live path, swap it in with one setBarSeries holding live bars
// only, restart live once, clear the stall notice on replay:end and leave no retry timer behind.
//
// Real code, as in 20.5 (same patched chunk, engine composition, provider harness and chart-runtime
// notice), plus:
//   tv-replay.js                  desktop/macos/tv-replay.js in vm, installed with
//                                 installTvReplayOnChart({orchestrator: ctrl, ...}) on the same
//                                 controller AFTER the Vela methods are bound, so it wraps the
//                                 patched loadReplayWindowAt, replayStart, replayStep, replayStop and
//                                 endReplay exactly as in the app (its replayStep wrapper also starts
//                                 the forward load at 320 queued bars). Its vm context gets the Vela
//                                 fake clock (setTimeout, clearTimeout, Date), the real provider
//                                 series hooks as globals, and the Vela context's Map, so
//                                 refreshStoreAfterExit's `store.series instanceof Map` holds as it
//                                 does in the single-realm WebView.
//   Vela replayStop               the vendored method, bound like the other playback methods; the
//                                 ReplayControl facade's stop() calls it, it calls this.endReplay,
//                                 which is the tv-replay.js atomic exit.
//   Live tail                     the atomic exit's fetchFreshLiveTail calls feed.inner.loadRange
//                                 (market, {limit}): the provider's live getBars (to = 0), the
//                                 engine's recentCharts live query, history-reader and the VPS mock.
//
// Faked or emulated:
//   - The VPS: connectedVps (newest `depth` rows at or before the cursor, outage switch for forward
//     probes). Case 'no-data' gives it a series with a 10-trading-day hole, which it serves like
//     today's unfixed VPS (old-era rows for cursors in the hole, no gap fields); the engine cut
//     (loadForwardHistory, connectedPrefix) finds the hole.
//   - Replay start: the app's date pick (replay-bar.js -> chart.replay.start, which deepens the
//     chart through setMarket) is replaced by the tv-replay.js window load at the cut
//     (loadReplayWindowAt), setBarSeries and chart.replay.start({from}). setMarket and
//     loadMarketInner do not run.
//   - Renderer, live subscription and indicator consumers: recorders (setBarSeries, stopLive,
//     startLive, restartBarConsumers) and a small fake renderer for tv-replay.js's viewport snap.
//     tv-replay.js and chart-runtime.js each see their own `chart` object over the same controller.
//   - The tv-replay.js live-tail timeout (6 s) runs on the fake clock and is never reached.
// Not covered: the Swift bridge, the real renderer frame (no canvas), indicator re-execution,
// replay-bar.js (task 14.6), and the live tick stream after startLive (Property 5).
async function rsLoadTvReplay(T, hooks, MapCtor) {
  const code = await readFile(path.join(REPO_ROOT, 'desktop/macos/tv-replay.js'), 'utf8');
  const window = Object.assign(new EventTarget(), { __ncActiveWorkspace: null, ...hooks });
  const document = Object.assign(new EventTarget(), { readyState: 'complete', querySelector: () => null });
  vm.runInNewContext(code, { window, document, setTimeout: T.setTimeout, clearTimeout: T.clearTimeout, Date: T.Date, Map: MapCtor, ...hooks }, { filename: 'tv-replay.js' });
  assert.equal(typeof window.__ncTvReplay?.installTvReplayOnChart, 'function', 'tv-replay.js exposes installTvReplayOnChart');
  return window.__ncTvReplay;
}

// The renderer surface tv-replay.js touches on exit (viewport snap, price pane), as in E8c.
function rsExitRenderer() {
  let vp = { barSpacing: 9, rightOffset: 6 };
  const pp = { manualScale: null, scale: { min: 0, max: 1 }, scaleTarget: { min: 0, max: 1 }, initialized: true };
  const r = {
    bars: [],
    input: { el: { addEventListener() {} } },
    coords: { width: 1280, spacingScale: 1, getViewport: () => ({ ...vp }), setViewport(next) { vp = { ...next }; } },
    scene: { panes: new Map([['price', pp]]), style: { margins: { right: 10 } } },
    applyViewport(next) { vp = { ...next }; },
    computeScales() {},
    easeScales() {},
    setBars(next) { r.bars = next; },
    axisScaleButtons: { reposition() {} },
    scheduler: { invalidate() {} },
    emitViewportChange() {},
  };
  return r;
}

// One Replay chart for 20.6: engine + provider window + patched controller + facade + chart-runtime
// notice + tv-replay.js, on the Vela fake clock T. `rig.plan` assigns VPS outages to the tracked
// forward requests (as in 20.5). Every provider request is in `reqs` ({kind: 'forward' | 'cursor' |
// 'tail', range, outage, bars, phase, engine, remote}); `seq` orders the recorded controller calls
// and events.
async function rsExitRig({ src, feedSrc, scope, names }, dir, seriesByTf, T) {
  const now = () => T.now();
  const vps = connectedVps(seriesByTf, now);
  const engine = await engineAt(dir, vps.remote, now);
  let win = null;
  try {
    win = await windowAt({ src: feedSrc, scope }, engine, T.now());
  } catch (err) {
    engine.close();
    throw err;
  }
  const h = win.h;
  const phase = () => h.debug()?.phase;
  const phases = [];
  const rig = { plan: null, tracking: false };

  const reqs = [];
  const inner = win.feed.inner;
  const innerLoad = inner.loadRange;
  inner.loadRange = async function (cfg, range) {
    h.clock.set(T.now());
    const kind = range?.anchor === 'from' ? 'forward' : Number(range?.to) > 0 ? 'cursor' : 'tail';
    const outagePhase = kind === 'forward' && rig.tracking && rig.plan?.length ? rig.plan.shift() : null;
    const rec = { at: T.now(), kind, range: plain(range ?? null), outage: outagePhase, tracked: rig.tracking, remoteFrom: vps.calls.length, engineFrom: win.engineCalls.length };
    reqs.push(rec);
    vps.outage.phase = outagePhase;
    try {
      const bars = await innerLoad.call(this, cfg, range);
      rec.bars = plain(bars ?? []);
      return bars;
    } finally {
      vps.outage.phase = null;
      rec.phase = phase();
      rec.remote = vps.calls.slice(rec.remoteFrom);
      rec.engine = win.engineCalls.slice(rec.engineFrom);
      phases.push(rec.phase);
    }
  };

  const real = { gap: h.window.__ncSeriesGap, fwdEnd: h.window.__ncSeriesForwardEnd, barEnd: h.window.__ncSeriesBarEnd };
  for (const [k, fn] of Object.entries(real)) assert.equal(fn?.__ncSeriesHookOwner, 'fxcm', `the ${k} hook is the FXCM provider hook`);
  const fwdEndAnswers = [];
  const hooks = {
    __ncSeriesGap: (k, a, b) => real.gap(k, a, b),
    __ncSeriesForwardEnd: (k, after) => {
      const answer = real.fwdEnd(k, after);
      fwdEndAnswers.push({ at: T.now(), key: String(k), after, answer: plain(answer) });
      return answer;
    },
    __ncSeriesBarEnd: (k, t) => real.barEnd(k, t),
  };

  const ctrl = createFakeReplayController({
    timers: T,
    market: { provider: 'fxcm', symbol: `FXCM:${RS_SYMBOL}`, timeframe: '15', bars: 300 },
    rawBars: [],
    replayQueue: null,
    canHeal: false,
  });
  ctrl.feed = win.feed;
  ctrl.replayTickFetches = new Map();
  ctrl.replayTickSource = null;
  ctrl.replayTimer = null;
  for (const n of ['restartNativeIndicators', 'restartChartTypeEngine']) ctrl[n] = () => {};
  bindMethods(ctrl, src, { names: [...new Set([...names, 'replayStop', 'abandonReplayLoad'])], functions: scope.functions, vars: scope.vars, globals: { ...hooks, isDataUnavailableError, isVariableDurationTimeframe } });

  const seq = [];
  const baseSet = ctrl.setBarSeries;
  ctrl.setBarSeries = function (bars, opts) {
    seq.push({ t: T.now(), name: 'setBarSeries', bars: plain(bars), opts: plain(opts ?? null) });
    return baseSet.call(this, bars, opts);
  };
  for (const n of ['startLive', 'stopLive', 'restartBarConsumers']) {
    const base = ctrl[n];
    ctrl[n] = function (...args) {
      seq.push({ t: T.now(), name: n });
      return base.apply(this, args);
    };
  }

  const ReplayControl = loadClass(src, 'ReplayControl');
  const replay = new ReplayControl(ctrl);
  const ui = await rsLoadChartRuntime(ctrl, replay);
  const events = [];
  const recordEmit = ctrl.events.emit;
  ctrl.events.emit = function (name, payload) {
    recordEmit.call(this, name, payload);
    const e = { t: T.now(), name, payload: plain(payload) };
    // The notice state each replay:end finds, before chart-runtime handles it.
    if (name === 'replay:end') e.noticesBefore = ui.visible().map(p => ui.text(p));
    events.push(e);
    seq.push({ t: e.t, name: `event:${name}`, payload: e.payload });
    ui.dispatch(name, payload);
  };

  // tv-replay.js on top of the bound controller, as mount() installs it on every chart cell.
  const tv = await rsLoadTvReplay(T, hooks, win.store.series.constructor);
  const wrapped = ['loadReplayWindowAt', 'replayStart', 'replayStep', 'replayStop', 'endReplay'];
  const boundBefore = Object.fromEntries(wrapped.map(n => [n, ctrl[n]]));
  const renderer = rsExitRenderer();
  const chart = { get market() { return ctrl.config.market; }, renderer: { renderer, set() {} }, orchestrator: ctrl };
  tv.installTvReplayOnChart(chart);
  assert.equal(ctrl.__ncTvReplayInstalled, true, 'tv-replay.js is installed on the controller');
  for (const n of wrapped) assert.notEqual(ctrl[n], boundBefore[n], `tv-replay.js wraps the bound ${n}`);
  assert.match(String(ctrl.endReplay), /isAtomicExit/, 'ctrl.endReplay is the tv-replay.js atomic exit');

  const settleForward = async () => {
    for (let i = 0; i < 50 && ctrl.replayForwardInflight; i++) {
      await ctrl.replayForwardInflight;
      await T.flush();
    }
    assert.equal(ctrl.replayForwardInflight, null, 'the forward request settles');
  };
  const beat = async () => {
    await T.advance(RS_INTERVAL_MS);
    await settleForward();
    phases.push(phase());
  };
  const eventsOf = name => events.filter(e => e.name === name);
  const fwdOf = () => reqs.filter(q => q.kind === 'forward' && q.tracked);
  const fwdLog = () => JSON.stringify(fwdOf().map(f => ({ at: iso(f.at), from: iso(f.range.from), outage: f.outage, bars: f.bars?.length })));
  const runUntil = async (pred, max, label) => {
    for (let i = 0; i < max; i++) {
      if (pred()) return i;
      await beat();
    }
    assert.fail(`${label}: not reached after ${max} beats (queue ${ctrl.replayQueue?.length}, playing ${ctrl.replayPlaying}, forward ${fwdLog()})`);
  };

  return Object.assign(rig, {
    T, vps, engine, win, h, ctrl, replay, ui, tv, seq, reqs, events, phases, fwdEndAnswers,
    phase, beat, settleForward, runUntil, eventsOf, fwdOf, fwdLog,
    // Replay at `cutAt`: the tv-replay.js window load, then chart.replay.start at the last bar
    // before the cut.
    async start(cutAt) {
      const winBars = await ctrl.loadReplayWindowAt(cutAt, ctrl.generation);
      assert.ok(Array.isArray(winBars) && winBars.length > 0, `the tv-replay.js window load at ${iso(cutAt)} returns bars`);
      ctrl.setBarSeries(winBars);
      const from = winBars.filter(b => b.time < cutAt).at(-1).time;
      await replay.start({ from });
      assert.ok(ctrl.replayQueue?.length > 0, `Replay started at ${iso(from)} with a queue (${ctrl.replayQueue?.length})`);
      assert.equal(ctrl.rawBars.at(-1).time, from, 'the cut reveals bars up to the start bar');
      return winBars;
    },
    // The user exit: chart.replay.stop(), then wait (real time, fake clock frozen) for replay:end.
    async exit() {
      const mark = { seq: seq.length, reqs: reqs.length, events: events.length, engine: win.engineCalls.length, fwdEnd: fwdEndAnswers.length };
      replay.stop();
      const sync = {
        notices: ui.visible().map(p => ui.text(p)),
        queue: ctrl.replayQueue,
        fwdTimer: ctrl._ncFwdTimer,
        reqs: reqs.length - mark.reqs,
        pending: T.pending(),
        seq: seq.slice(mark.seq).map(s => s.name),
      };
      for (let i = 0; i < 400 && !events.slice(mark.events).some(e => e.name === 'replay:end'); i++) {
        await T.flush();
        await settleEngine(5);
      }
      await settleEngine(30);
      await T.flush();
      return { mark, sync };
    },
    close() {
      win.close();
      engine.close();
    },
  });
}

// Shared exit checks. `tapeEnd` is the newest replay-tape bar (revealed or queued) at the exit,
// `series` the VPS series the live tail must come from.
function rsAssertExit(rig, run, { label, tapeEnd, series, stallText }) {
  const { ctrl, ui, win, T } = rig;
  const { mark, sync } = run;
  const after = rig.seq.slice(mark.seq);
  const exitReqs = rig.reqs.slice(mark.reqs);
  const exitEvents = rig.events.slice(mark.events);

  // Synchronous part of stop(): Replay is off, the forward retry state is closed, live is stopped
  // and the one tail request is in flight; the notice is still up until replay:end.
  assert.equal(sync.queue, null, `${label}: stop() clears the replay queue at once`);
  assert.ok(sync.fwdTimer == null, `${label}: stop() clears the forward retry timer (${sync.fwdTimer})`);
  assert.deepEqual(sync.seq, ['stopLive'], `${label}: stop() only stops live before the tail arrives`);
  assert.equal(sync.reqs, 1, `${label}: stop() sends one provider request at once`);
  assert.deepEqual(sync.pending.map(p => p.delay), [6000], `${label}: the only timer during the exit is the 6 s live-tail timeout (${JSON.stringify(sync.pending)})`);
  if (stallText) assert.deepEqual(sync.notices, [stallText], `${label}: the stall notice stays up while the live tail loads`);

  // One provider request, the live tail, through the provider's live path to the engine.
  assert.equal(exitReqs.length, 1, `${label}: one provider request during the exit (${JSON.stringify(exitReqs.map(q => ({ kind: q.kind, range: q.range })))})`);
  const [tail] = exitReqs;
  assert.equal(tail.kind, 'tail', `${label}: it is a live-tail request`);
  assert.deepEqual(Object.keys(tail.range ?? {}), ['limit'], `${label}: the tail request carries only a limit (${JSON.stringify(tail.range)})`);
  assert.ok(tail.bars.length > 0, `${label}: the live tail carries bars`);
  assert.ok(tail.engine.length >= 1 && tail.engine.every(c => c.to === 0 && c.anchor === 'to'), `${label}: the provider asked the engine for the live window only (${JSON.stringify(tail.engine)})`);
  assert.ok(tail.engine.some(c => c.bars > 0), `${label}: the engine answered with bars`);
  assert.equal(win.engineCalls.length - mark.engine, tail.engine.length, `${label}: no other engine request during the exit`);
  assert.equal(tail.phase, 'ready', `${label}: the provider is ready after the tail request`);
  const byTime = new Map(series.map(b => [b.time, b]));
  const foreign = tail.bars.filter(b => !byTime.has(b.time) || JSON.stringify(OHLC(byTime.get(b.time))) !== JSON.stringify(OHLC(b)));
  assert.deepEqual(foreign.map(b => iso(b.time)), [], `${label}: every tail bar is an FXCM bar of the live series`);
  assert.equal(tail.bars.at(-1).time, series.at(-1).time, `${label}: the tail ends at the newest FXCM bar ${iso(series.at(-1).time)}`);
  assert.ok(tail.bars[0].time > tapeEnd, `${label}: the live tail (${span(tail.bars)}) starts after the replay tape end ${iso(tapeEnd)}`);

  // One swap with live bars only, then live restarts once.
  const sets = after.filter(s => s.name === 'setBarSeries');
  assert.equal(sets.length, 1, `${label}: one setBarSeries during the exit`);
  assert.deepEqual(sets[0].opts, { preserveView: true }, `${label}: the swap keeps the viewport`);
  assert.deepEqual(sets[0].bars.map(OHLC), tail.bars.map(OHLC), `${label}: the swap holds the fetched live tail exactly (no replay-tape bar, no mixed frame)`);
  assert.ok(sets[0].bars.every(b => b.time > tapeEnd), `${label}: no bar at or before the tape end`);
  assert.deepEqual(after.map(s => s.name), ['stopLive', 'setBarSeries', 'restartBarConsumers', 'startLive', 'event:replay:end'], `${label}: the exit order`);
  assert.equal(after.filter(s => s.name === 'startLive').length, 1, `${label}: startLive once`);
  const ends = exitEvents.filter(e => e.name === 'replay:end');
  assert.equal(ends.length, 1, `${label}: one replay:end`);
  assert.deepEqual(ends[0].payload, { reason: 'stopped' });
  assert.deepEqual(exitEvents.map(e => e.name), ['replay:end'], `${label}: no other event during the exit`);

  // The stall notice is up until replay:end and gone after it.
  if (stallText) assert.deepEqual(ends[0].noticesBefore, [stallText], `${label}: replay:end finds the stall notice`);
  assert.deepEqual(ui.visible(), [], `${label}: no notice after replay:end`);
  assert.deepEqual(ui.setMarketCalls, [], `${label}: the exit never reloads the market`);

  // Controller state after the exit.
  assert.equal(ctrl.replayQueue, null);
  assert.equal(ctrl.replayPlaying, false, `${label}: playback is off`);
  assert.deepEqual(plain(ctrl.rawBars).map(b => b.time), tail.bars.map(b => b.time), `${label}: the chart holds the live tail`);
  assert.equal(ctrl._ncFwdTimer, null);
  assert.equal(ctrl._ncFwdEnd, null, `${label}: no forward end carried into the next Replay`);
  assert.equal(ctrl._ncFwdStalled, false);
  assert.equal(ctrl._ncFwdTries, 0);
  const stored = win.store.get(`fxcm|${RS_SYMBOL}|15`);
  assert.deepEqual(plain(stored ?? []).map(b => b.time), tail.bars.slice(0, -1).map(b => b.time), `${label}: the Vela cache holds the closed live bars, not the replay tape`);
  assert.equal(T.pending().length, 0, `${label}: no timer is left on the Replay clock (${JSON.stringify(T.pending())})`);
  assert.equal(rig.phase(), 'ready', `${label}: the provider stays ready`);
}

// After the exit nothing Replay-related runs: no retry timer fires, no forward request, no step.
async function rsAssertQuietAfterExit(rig, label) {
  const mark = { seq: rig.seq.length, reqs: rig.reqs.length, events: rig.events.length, raw: rig.ctrl.rawBars.length };
  for (let i = 0; i < 10; i++) {
    await rig.T.advance(2000);
    await settleEngine(2);
  }
  assert.deepEqual(rig.reqs.slice(mark.reqs).map(q => ({ kind: q.kind, at: iso(q.at) })), [], `${label}: no provider request in the 20 s after the exit`);
  assert.deepEqual(rig.events.slice(mark.events).map(e => e.name), [], `${label}: no Replay event after the exit`);
  assert.deepEqual(rig.seq.slice(mark.seq).map(s => s.name), [], `${label}: no controller call after the exit`);
  assert.equal(rig.ctrl.rawBars.length, mark.raw, `${label}: the live chart is unchanged`);
  assert.deepEqual(rig.ui.visible(), [], `${label}: no notice comes back`);
  assert.equal(rig.phase(), 'ready', `${label}: the provider stays ready`);
}

describe('P0 integration 20.6: Replay exit after a forward stall through tv-replay.js and the real live-tail chain', () => {
  let root;
  let prep;
  let dirSeq = 0;
  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'nc-p0-int-exit-'));
    prep = await rsPrepare();
  });
  after(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });
  const dirOf = () => path.join(root, `engine-${++dirSeq}`);

  test("error stall: four failed forward chunks stall Replay with forward loading still open; the user exit reloads the live tail once, swaps in live bars only, restarts live once and clears the notice", async () => {
    const T = createFakeTimers({ now: FIXTURE_NOW });
    const m15 = makeBars({ symbol: RS_SYMBOL, tf: '15', from: '2026-08-03', to: FIXTURE_NOW, price: { start: 3400, end: 3650 }, seed: 601 });
    const rig = await rsExitRig(prep, dirOf(), { 15: m15 }, T);
    try {
      await rig.start(Date.UTC(2026, 9, 14, 12));
      const { ctrl, replay, ui } = rig;
      assert.equal(ctrl.replayForwardExhausted, false, 'forward history is open far from the live edge');
      assert.equal(rig.phase(), 'ready');

      rig.tracking = true;
      rig.plan = ['timeout', 'offline', 'timeout', 'offline'];
      replay.play(RS_INTERVAL_MS);
      await rig.runUntil(() => rig.eventsOf('replay:forward-stalled').length > 0, 3000, 'the forward stall');
      const fails = rig.fwdOf();
      assert.equal(fails.length, 4, `four forward requests (${rig.fwdLog()})`);
      assert.deepEqual(fails.map(f => f.outage), ['timeout', 'offline', 'timeout', 'offline']);
      for (const [i, f] of fails.entries()) {
        assert.equal(f.range.from, fails[0].range.from, `failure ${i + 1} asks from the same tape end`);
        assert.deepEqual(f.bars, [], `failure ${i + 1} is an empty chunk`);
        assert.ok(f.remote.some(c => c.forward && !c.prefetch && c.failed === f.outage), `failure ${i + 1} met the VPS ${f.outage} on the engine forward path`);
        assert.equal(f.phase, 'ready', `the provider stays ready after failure ${i + 1}`);
      }
      assert.deepEqual(fails.slice(1).map((f, i) => f.at - fails[i].at), RS_RETRY_DELAYS, 'retries after 600, 1500 and 4000 ms');
      const tapeEnd = ctrl.replayQueue.at(-1).time;
      const [stall] = rig.eventsOf('replay:forward-stalled');
      assert.deepEqual(stall.payload, { reason: 'error', cursorTime: tapeEnd, resumeAt: null }, 'the stall names the tape end');
      assert.equal(fails[0].range.from, tapeEnd + 1);
      assert.equal(ctrl.replayPlaying, false, 'playback is paused');
      assert.ok(ctrl.replayQueue.length > 0, `bars are still queued (${ctrl.replayQueue.length})`);
      assert.equal(ctrl.replayForwardExhausted, false, 'an error stall leaves forward loading open');
      assert.equal(ctrl._ncFwdEnd, 'error');
      assert.ok(tapeEnd < FIXTURE_NOW - 30 * DAY_MS, `the tape ends ${iso(tapeEnd)}, weeks before the live edge`);
      assert.deepEqual(ui.visible().map(p => ui.text(p)), [`${RS_ERROR_TEXT} Retry`], 'the error notice with Retry is up');
      assert.deepEqual(rig.T.pending(), [], 'nothing is scheduled while stalled');

      const run = await rig.exit();
      rsAssertExit(rig, run, { label: 'error stall', tapeEnd, series: m15, stallText: `${RS_ERROR_TEXT} Retry` });
      await rsAssertQuietAfterExit(rig, 'error stall');
      assert.ok(rig.phases.length > 0 && rig.phases.every(p => p === 'ready'), `the provider phase is ready at every sample (${[...new Set(rig.phases)].join(', ')})`);
      assert.equal(rig.h.network.attempts.length, 0, 'no network API was touched');
    } finally {
      rig.close();
      await settleEngine(30);
    }
  });

  test('exit during a pending retry: after one failed forward chunk the 600 ms retry timer is pending; the exit cancels it, reloads the live tail once and no forward request follows', async () => {
    const T = createFakeTimers({ now: FIXTURE_NOW });
    const m15 = makeBars({ symbol: RS_SYMBOL, tf: '15', from: '2026-08-03', to: FIXTURE_NOW, price: { start: 3400, end: 3650 }, seed: 602 });
    const rig = await rsExitRig(prep, dirOf(), { 15: m15 }, T);
    try {
      await rig.start(Date.UTC(2026, 9, 14, 12));
      const { ctrl, replay } = rig;
      rig.tracking = true;
      rig.plan = ['timeout'];
      replay.play(RS_INTERVAL_MS);
      await rig.runUntil(() => rig.fwdOf().length >= 1 && rig.fwdOf()[0].bars !== undefined, 2000, 'the first failed forward chunk');
      const [f0] = rig.fwdOf();
      assert.equal(f0.outage, 'timeout');
      assert.deepEqual(f0.bars, []);
      assert.equal(f0.phase, 'ready');
      assert.equal(ctrl.replayPlaying, true, 'playback continues through the transient failure');
      const retryId = ctrl._ncFwdTimer;
      assert.ok(retryId != null, 'a forward retry timer is pending');
      const retry = rig.T.pending().find(p => p.id === retryId);
      assert.ok(retry && retry.delay === RS_RETRY_DELAYS[0] && retry.remaining > 0, `the pending retry is the 600 ms one (${JSON.stringify(rig.T.pending())})`);
      assert.deepEqual(rig.eventsOf('replay:forward-stalled'), [], 'no stall yet');
      const tapeEnd = ctrl.replayQueue.at(-1).time;

      const run = await rig.exit();
      assert.ok(!run.sync.pending.some(p => p.id === retryId), 'stop() cancels the pending retry timer');
      rsAssertExit(rig, run, { label: 'pending retry', tapeEnd, series: m15, stallText: null });
      await rsAssertQuietAfterExit(rig, 'pending retry');
      assert.equal(rig.fwdOf().length, 1, 'the cancelled retry never sent its forward request');
    } finally {
      rig.close();
      await settleEngine(30);
    }
  });

  test('no-data stall (clause 1.15): the forward load meets a hole, Replay stalls with forward history exhausted and the tape weeks before the live edge; the user exit still reloads the live tail once and swaps in live bars only', async () => {
    const T = createFakeTimers({ now: FIXTURE_NOW });
    const older = makeBars({ symbol: RS_SYMBOL, tf: '15', from: '2026-08-03', to: '2026-10-02', price: { start: 3400, end: 3500 }, seed: 603 });
    const newer = makeBars({ symbol: RS_SYMBOL, tf: '15', from: '2026-10-19', to: FIXTURE_NOW, price: { start: 3500, end: 3650 }, seed: 604 });
    assert.equal(classifyBarGap(older.at(-1).time, newer[0].time, '15', RS_SYMBOL), 'hole', `precondition: ${iso(older.at(-1).time)} -> ${iso(newer[0].time)} is a hole`);
    const series = older.concat(newer);
    const rig = await rsExitRig(prep, dirOf(), { 15: series }, T);
    try {
      await rig.start(Date.UTC(2026, 9, 1, 12));
      const { ctrl, replay, ui } = rig;
      const tape = [...plain(ctrl.rawBars), ...plain(ctrl.replayQueue)];
      assert.equal(tape.at(-1).time, older.at(-1).time, `the Replay window stops at the hole (${span(tape)})`);
      assert.equal(firstJump(tape), null, 'the tape spans no hole');

      rig.tracking = true;
      replay.play(RS_INTERVAL_MS);
      await rig.runUntil(() => rig.eventsOf('replay:forward-stalled').length > 0, 400, 'the no-data stall');
      const tapeEnd = ctrl.replayQueue.at(-1).time;
      assert.equal(tapeEnd, older.at(-1).time, 'the tape still ends at the older era');
      const [stall] = rig.eventsOf('replay:forward-stalled');
      assert.deepEqual(stall.payload, { reason: 'no-data', cursorTime: tapeEnd, resumeAt: newer[0].time }, 'the stall names the hole and where FXCM data resumes');
      const fwd = rig.fwdOf();
      assert.ok(fwd.length >= 1 && fwd.every(f => f.range.from === tapeEnd + 1 && f.bars.length === 0 && f.phase === 'ready'), `the forward load asked from the tape end and got no bars, provider ready (${rig.fwdLog()})`);
      assert.ok(rig.fwdEndAnswers.some(a => a.after === tapeEnd && a.answer?.reason === 'hole' && a.answer.resumeAt === newer[0].time), 'the provider answered the forward end as a hole');
      assert.equal(ctrl.replayPlaying, false, 'playback is paused');
      assert.equal(ctrl.replayForwardExhausted, true, 'precondition for 1.15: forward history is marked exhausted');
      assert.equal(ctrl._ncFwdEnd, 'hole');
      assert.ok(tapeEnd < FIXTURE_NOW - 60 * DAY_MS, `precondition for 1.15: the tape ends ${iso(tapeEnd)}, weeks before the live edge`);
      const notices = ui.visible();
      assert.equal(notices.length, 1, 'one notice');
      const stallText = ui.text(notices[0]);
      assert.match(stallText, /^No FXCM data after .+ · Replay paused$/, 'the no-data notice');
      assert.deepEqual(ui.buttons(notices[0]), [], 'the no-data notice has no Retry');
      assert.deepEqual(rig.T.pending(), [], 'no retry is scheduled after a hole');

      const run = await rig.exit();
      rsAssertExit(rig, run, { label: 'no-data stall', tapeEnd, series, stallText });
      const exitAnswers = rig.fwdEndAnswers.slice(run.mark.fwdEnd);
      assert.ok(exitAnswers.some(a => a.after === tapeEnd && a.answer?.reason === 'hole'), `the exit's live-edge check asked the provider about the tape end and got a hole, not the live edge (${JSON.stringify(exitAnswers)})`);
      const swap = rig.seq.slice(run.mark.seq).find(s => s.name === 'setBarSeries');
      assert.ok(swap.bars.every(b => b.time >= newer[0].time), 'the swap holds newer-era live bars only');
      await rsAssertQuietAfterExit(rig, 'no-data stall');
      assert.ok(rig.phases.every(p => p === 'ready'), `the provider phase is ready at every sample (${[...new Set(rig.phases)].join(', ')})`);
      assert.equal(rig.h.network.attempts.length, 0, 'no network API was touched');
    } finally {
      rig.close();
      await settleEngine(30);
    }
  });
});

// --- Task 20.7: sync integration (boot, tab switch, restore, hydrate, pill toggle, mirror) ---
//
// Requirements 2.13, 2.14, 2.15. Two fake Mac windows (main and w2, helpers/sync-env.mjs: one
// shared localStorage, cross-window `storage` events delivered on env.flush(), with microtasks)
// run the shared mount harness of helpers/sync-mount.mjs, the same composition as Property 11:
// chart/global-sync.js (one instance per window), chart/drawings-sync-policy.js, the
// market-chart.js mountWorkspace sync statements, its noobchart:global-sync-changed handler and
// bridge entries (getGlobalSync, setGlobalSync, getLayoutDrawingsSync), and the patched
// chunk-4RHDE7YW.js applySyncSetting with its boot, restore, API and user call sites.
//
// The pill: TerminalQuickBar.tsx is React with a portal, so it is modelled here (pillModel) with
// the same state, handlers and listener list. The static test below pins the model to the TSX:
// the exact (event, handler) list, the handler bodies, the initial state, the syncPillState
// call and the click block. The model re-reads its inputs only on those events, so a missing
// event would leave the label stale; every step also compares it with syncPillState over the
// live inputs (module Global Sync, bridge layout sync, fake __ncDrawingCloudState()).
//
// Steps the bridge performs that are not modelled, all outside sync state: flushAllBeforeLeave,
// updateActiveTabMeta and workspace.destroy() on a tab switch (the fake workspace is marked
// destroyed instead), and the appearance and badge work of the cloud-hydrated handler.

const SYNC_TSX = new URL('../../src/components/TerminalQuickBar.tsx', import.meta.url);
// TerminalQuickBar's listeners in source order: [event, handler].
const PILL_LISTENERS = Object.freeze([
  ['noobchart:cloud-state', 'refresh'],
  ['storage', 'refresh'],
  ['noobchart:workspace-mounted', 'onWorkspaceOrTab'],
  ['noobchart:tabs-changed', 'onWorkspaceOrTab'],
  ['noobchart:appearance-changed', 'syncGridState'],
  ['noobchart:cloud-hydrated', 'syncGridState'],
  ['noobchart:global-sync-changed', 'syncGridState'],
  ['noobchart:drawings-sync-changed', 'onDrawingsSync'],
  ['storage', 'syncGridState'],
]);
// Design section 15: the six events the pill re-reads its inputs on.
const PILL_EVENTS = Object.freeze([
  'noobchart:global-sync-changed',
  'noobchart:drawings-sync-changed',
  'noobchart:cloud-state',
  'noobchart:tabs-changed',
  'noobchart:workspace-mounted',
  'storage',
]);

/** TerminalQuickBar's pill state and handlers on a fake window (see the header above). */
function pillModel(win) {
  const readCloud = () => win.__ncDrawingCloudState?.() ?? '';
  const st = { globalSyncOn: true, layoutSyncOn: false, cloud: readCloud() };
  const handlers = {
    refresh: () => { st.cloud = readCloud(); },
    syncGridState: () => {
      const b = win.__ncChartBridge;
      if (!b) return;
      if (typeof b.getGlobalSync === 'function') st.globalSyncOn = Boolean(b.getGlobalSync());
      if (typeof b.getLayoutDrawingsSync === 'function') st.layoutSyncOn = b.getLayoutDrawingsSync() === true;
    },
    onWorkspaceOrTab: () => handlers.syncGridState(),
    onDrawingsSync: e => {
      const active = e?.detail?.active;
      if (typeof active === 'boolean') st.layoutSyncOn = active;
      else handlers.syncGridState();
    },
  };
  // First effect: refresh(); second effect: syncGridState() before its listeners.
  for (const [ev, name] of PILL_LISTENERS.slice(0, 2)) win.addEventListener(ev, handlers[name]);
  handlers.refresh();
  handlers.syncGridState();
  for (const [ev, name] of PILL_LISTENERS.slice(2)) win.addEventListener(ev, handlers[name]);
  return {
    state: () => syncPillState({ globalSync: st.globalSyncOn, layoutSync: st.layoutSyncOn, cloud: st.cloud }),
    click() { // onClick: const next = !globalSyncOn; setGlobalSyncOn(next); bridge.setGlobalSync(next)
      const next = !st.globalSyncOn;
      st.globalSyncOn = next;
      win.__ncChartBridge?.setGlobalSync?.(next);
    },
    dispose() {
      for (const [ev, name] of PILL_LISTENERS) win.removeEventListener(ev, handlers[name]);
    },
  };
}

// Main window: Tab 4 active with a recorded 'off' and a saved layout with drawings sync off; Tab 2
// has a recorded 'on'; Tabs 1 and 3 have no choice. w2: one tab, no choice. Global Sync on, the
// migration done and the repair marker present, so no boot writes the master key.
const S20_INIT = Object.freeze({
  migration: '1', master: '1', marker: true, user: null, legacy: '0',
  main: {
    tabs: [
      { choice: undefined, saved: 'on', globalSync: true },
      { choice: 'on', saved: 'on', globalSync: true },
      { choice: undefined, saved: 'none', globalSync: true },
      { choice: 'off', saved: 'off', globalSync: true },
    ],
    active: 3,
  },
  w2: { tabs: [{ choice: undefined, saved: 'none', globalSync: true }], active: 0 },
});
// The recorded layout choice of every tab entry, which no step may change.
const S20_CHOICES = Object.freeze({ main: [null, 'on', null, 'off'], w2: [null] });

const sq = s => s.replace(/\s+/g, '');

describe('Task 20.7: sync integration - Tab 4 stays off, the pill follows each step, only the pill toggle changes Global Sync', () => {
  test('20.7 precondition: TerminalQuickBar.tsx has the listeners, handlers and click the pill model reproduces', () => {
    const src = readFileSync(SYNC_TSX, 'utf8');
    const pairs = method => [...src.matchAll(new RegExp(`window\\.${method}\\(\\s*'([^']+)'\\s*,\\s*([A-Za-z_$][\\w$]*)\\s*\\)`, 'g'))].map(m => [m[1], m[2]]);
    assert.deepEqual(pairs('addEventListener'), PILL_LISTENERS.map(p => [...p]), 'the TSX adds exactly the modelled (event, handler) pairs, in this order');
    assert.deepEqual(pairs('removeEventListener'), PILL_LISTENERS.map(p => [...p]), 'and removes the same pairs');
    for (const ev of PILL_EVENTS) assert.ok(PILL_LISTENERS.some(([e]) => e === ev), `the pill listens for ${ev}`);
    const flat = sq(src);
    const has = (label, text) => assert.ok(flat.includes(sq(text)), `TerminalQuickBar.tsx still has the ${label}: ${text}`);
    has('Global Sync initial state', 'const [globalSyncOn, setGlobalSyncOn] = React.useState(true);');
    has('layout sync initial state', 'const [layoutSyncOn, setLayoutSyncOn] = React.useState(false);');
    has('cloud reader', "const readCloud = () => (window as Window & {__ncDrawingCloudState?: () => string}).__ncDrawingCloudState?.() ?? '';");
    has('cloud refresh', 'const refresh = () => setCloud(readCloud());');
    has('cloud effect', "window.addEventListener('noobchart:cloud-state', refresh); window.addEventListener('storage', refresh); refresh();");
    has('bridge read', 'const b = window.__ncChartBridge; if (!b) return;');
    has('Global Sync read', "if (typeof b.getGlobalSync === 'function') { const gs = Boolean(b.getGlobalSync()); setGlobalSyncOn((prev) => (prev === gs ? prev : gs)); }");
    has('layout sync read', "if (typeof b.getLayoutDrawingsSync === 'function') { const ls = b.getLayoutDrawingsSync() === true; setLayoutSyncOn((prev) => (prev === ls ? prev : ls)); }");
    has('effect start', 'React.useEffect(() => { syncGridState();');
    has('workspace or tab handler', 'const onWorkspaceOrTab = () => { ensureAttached(); syncGridState(); };');
    has('drawings-sync handler', "const onDrawingsSync = (e: Event) => { const active = (e as CustomEvent<{ active?: unknown } | null>).detail?.active; if (typeof active === 'boolean') setLayoutSyncOn((prev) => (prev === active ? prev : active)); else syncGridState(); };");
    has('pill state', 'const pill = syncPillState({ globalSync: globalSyncOn, layoutSync: layoutSyncOn, cloud });');
    has('pill click', 'onClick={() => { const next = !globalSyncOn; setGlobalSyncOn(next); window.__ncChartBridge?.setGlobalSync?.(next); }}');
    // The harness slices (market-chart.js and the patched Vela chunk) are pinned by these readers.
    readMountWiring();
    readVelaSyncPieces();
  });

  /**
   * **Validates: Requirements 2.13, 2.14, 2.15**
   */
  test('20.7 boot with Tab 4 off, switch tabs, restore, hydrate, then toggle Global Sync from the pill and mirror it in w2', async () => {
    const h = createHarness(S20_INIT);
    const cloud = { main: 'Connecting', w2: 'Connecting' };
    const pills = new Map();
    const trace = [];
    try {
      for (const w of ['main', 'w2']) {
        const chart = await bootChart(h, w);
        chart.win.__ncDrawingCloudState = () => cloud[w];
        chart.win.__ncChartBridge = chart.mc.bridge;
        pills.set(w, pillModel(chart.win));
      }
      h.env.flush();
      const chartOf = w => h.charts.get(w);
      const tabIds = w => chartOf(w).gs.getTabsState().tabs.map(t => t.id);
      const setCloud = (value, wins = ['main', 'w2']) => {
        for (const w of wins) {
          cloud[w] = value;
          const { win } = chartOf(w);
          win.dispatchEvent(new win.CustomEvent('noobchart:cloud-state', { detail: value }));
        }
      };
      // The bridge's switchTab, sync part: destroy, switchActiveTabState, mountWorkspace.
      const switchTab = (w, index) => {
        const c = chartOf(w);
        c.ctx.workspace.destroyed = true;
        c.ctx.workspace = null;
        assert.ok(c.gs.switchActiveTabState(tabIds(w)[index]), `tab ${index + 1} exists`);
        c.mc.mount();
      };

      /** Checks every window after a step: pill label, dot, inputs, choices and the master key. */
      const check = (label, want, { masterWrites = [] } = {}) => {
        const ls = h.env.snapshot();
        trace.push(`${label}: ${['main', 'w2'].map(w => `${w} "${pills.get(w).state().label}"`).join(', ')} master ${ls[GS_MASTER_KEY]}`);
        assert.equal(ls[GS_MASTER_KEY], want.master, `${label}: master key`);
        const writes = h.log.filter(e => e.key === GS_MASTER_KEY).map(e => `${e.winKey}:${e.before}->${e.after}`);
        assert.deepEqual(writes, masterWrites, `${label}: master key writes`);
        const forcedOff = h.forced.filter(x => x.choice === 'off');
        assert.deepEqual(forcedOff, [], `${label}: no forced layout sync on a layout with a recorded off`);
        for (const w of ['main', 'w2']) {
          const c = chartOf(w);
          const exp = want[w];
          const pill = pills.get(w).state();
          assert.equal(pill.label, exp.label, `${label}: ${w} pill label`);
          assert.equal(pill.dot, exp.dot, `${label}: ${w} pill dot`);
          const layoutSync = c.mc.bridge.getLayoutDrawingsSync();
          assert.equal(c.gs.isGlobalSyncEnabled(), exp.globalSync, `${label}: ${w} Global Sync`);
          assert.equal(layoutSync, exp.layout, `${label}: ${w} layout drawings sync`);
          assert.equal(c.gs.getActiveTab().id, tabIds(w)[exp.tab], `${label}: ${w} active tab`);
          // The event-driven pill equals the pill computed from the live inputs.
          assert.deepEqual(pill, syncPillState({ globalSync: c.gs.isGlobalSyncEnabled(), layoutSync, cloud: c.win.__ncDrawingCloudState() }), `${label}: ${w} pill is current`);
          // Recorded layout choices: stored and in memory, never changed by any step.
          const stored = JSON.parse(ls[TABS_PREFIX + w]).tabs;
          assert.deepEqual(stored.map(t => t.drawingsSync ?? null), S20_CHOICES[w], `${label}: ${w} stored layout choices`);
          assert.deepEqual(c.gs.getTabsState().tabs.map(t => t.drawingsSync ?? null), S20_CHOICES[w], `${label}: ${w} layout choices in memory`);
          assert.ok(stored.every(t => t.globalSync === exp.globalSync), `${label}: ${w} every stored tab mirrors Global Sync ${exp.globalSync}`);
        }
        h.log.length = 0;
        h.forced.length = 0;
      };
      const GS = (dot, layout, tab) => ({ label: 'Global Sync', dot, globalSync: true, layout, tab });

      // 1. Boot: Tab 4's recorded 'off' wins over Global Sync; w2 (no choice) gets layout sync on.
      check('boot', { master: '1', main: GS('amber', false, 3), w2: GS('amber', true, 0) });

      // 2. Switch tabs: Tab 2 (recorded 'on'), then back to Tab 4, which is not forced back on.
      switchTab('main', 1);
      h.env.flush();
      check('switch to Tab 2', { master: '1', main: GS('amber', true, 1), w2: GS('amber', true, 0) });
      switchTab('main', 3);
      h.env.flush();
      check('switch back to Tab 4', { master: '1', main: GS('amber', false, 3), w2: GS('amber', true, 0) });

      // 3. Restore: applyState with the layout's own state (drawings off, source "restore"), then
      // layout:changed, whose forced sync is guarded by the recorded 'off'.
      const main = chartOf('main');
      main.vela.restoreSync.call(main.ctx.workspace, { sync: {} });
      main.ctx.workspace.emit('layout:changed');
      h.env.flush();
      check('restore', { master: '1', main: GS('amber', false, 3), w2: GS('amber', true, 0) });

      // 4. Hydrate: the cloud copy of Tab 4 (drawings off) replaces the persisted layout and is
      // applied with applyState; the cloud module announces cloud-hydrated and its new state.
      const ws = main.ctx.workspace;
      h.saved.set(ws.persistKey, {});
      main.vela.restoreSync.call(ws, { sync: {} });
      ws.emit('layout:changed');
      main.win.dispatchEvent(new main.win.CustomEvent('noobchart:cloud-hydrated'));
      setCloud('Cloud synced');
      h.env.flush();
      check('hydrate', { master: '1', main: GS('emerald', false, 3), w2: GS('emerald', true, 0) });

      // 5. Pill toggle off in main: only this writes the master key; w2 mirrors it on `storage`.
      pills.get('main').click();
      assert.equal(h.env.snapshot()[GS_USER_KEY], '0', 'the pill toggle is recorded as the user choice');
      check('pill off in main (before delivery)', {
        master: '0',
        main: { label: 'Cloud Sync', dot: 'emerald', globalSync: false, layout: false, tab: 3 },
        w2: GS('emerald', true, 0),
      }, { masterWrites: ['main:1->0'] });
      h.env.flush();
      check('pill off in main (w2 mirrored)', {
        master: '0',
        main: { label: 'Cloud Sync', dot: 'emerald', globalSync: false, layout: false, tab: 3 },
        w2: { label: 'Layout Sync', dot: 'emerald', globalSync: false, layout: true, tab: 0 },
      });

      // 6. Signed out: the cloud reports Local only; with both syncs off main reads Sync off.
      setCloud('Local only');
      h.env.flush();
      check('signed out', {
        master: '0',
        main: { label: 'Sync off', dot: 'dim', globalSync: false, layout: false, tab: 3 },
        w2: { label: 'Layout Sync', dot: 'emerald', globalSync: false, layout: true, tab: 0 },
      });

      // 7. Pill toggle on in w2: mirrored into main, whose global-sync-changed handler does not
      // force Tab 4 back on.
      pills.get('w2').click();
      check('pill on in w2 (before delivery)', {
        master: '1',
        main: { label: 'Sync off', dot: 'dim', globalSync: false, layout: false, tab: 3 },
        w2: GS('emerald', true, 0),
      }, { masterWrites: ['w2:0->1'] });
      h.env.flush();
      check('pill on in w2 (main mirrored)', { master: '1', main: GS('emerald', false, 3), w2: GS('emerald', true, 0) });

      assert.equal(h.env.snapshot()[GS_USER_KEY], '1', 'the last pill toggle is the user choice');
      assert.equal(h.forced.length, 0);
    } catch (err) {
      err.message += `\ntrace:\n  ${trace.join('\n  ')}`;
      throw err;
    } finally {
      for (const p of pills.values()) p.dispose();
      h.env.dispose();
    }
  });
});
