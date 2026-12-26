import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

function loadTvReplay() {
  const window = Object.assign(new EventTarget(), { __ncActiveWorkspace: null });
  const document = Object.assign(new EventTarget(), {
    readyState: 'complete',
    querySelector: () => null,
  });
  vm.runInNewContext(readFileSync(new URL('../macos/tv-replay.js', import.meta.url), 'utf8'), {
    window,
    document,
    setTimeout,
    clearTimeout,
    Map,
    Set,
    Date,
    Math,
    Number,
    String,
    Array,
    Boolean,
  });
  return { api: window.__ncTvReplay, window, document };
}

function mkBars(start, stepMs, count, base = 3600) {
  return Array.from({ length: count }, (_, i) => {
    const o = base + i;
    return { time: start + i * stepMs, open: o, high: o + 2, low: o - 1, close: o + 0.5, volume: 10 };
  });
}

function agg(bars, tfMs, start) {
  const map = new Map();
  for (const b of bars) {
    const k = start + Math.floor((b.time - start) / tfMs) * tfMs;
    const cur = map.get(k);
    if (!cur) map.set(k, { time: k, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
    else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
    }
  }
  return [...map.values()].sort((a, b) => a.time - b.time);
}

test('TradingView Replay cut has zero backward drift across 15m <-> 5m <-> 1m <-> 3m <-> 1h round-trips', () => {
  const { api } = loadTvReplay();
  const base = Date.UTC(2026, 11, 22, 8, 0, 0);
  const m1 = mkBars(base, 60_000, 240, 3600);
  const m3 = agg(m1, 3 * 60_000, base);
  const m5 = agg(m1, 5 * 60_000, base);
  const m15 = agg(m1, 15 * 60_000, base);
  const h1 = agg(m1, 60 * 60_000, base);

  // User cuts on 15m bar 10:00 (closes at 10:15).
  const cut15Time = base + 120 * 60_000;
  const anchorEnd = cut15Time + 15 * 60_000; // 10:15

  const c5 = api.computeTvReplayCut(m5, anchorEnd, 5 * 60_000, m15.slice(0, 9), 15 * 60_000);
  assert.equal(c5.cursorTime, base + 130 * 60_000); // 10:10 (last 5m bar closing at 10:15)
  assert.equal(c5.partial, false);

  const c1 = api.computeTvReplayCut(m1, c5.anchorEnd, 60_000, c5.visible, 5 * 60_000);
  assert.equal(c1.cursorTime, base + 134 * 60_000); // 10:14 (last 1m bar closing at 10:15)

  const c3 = api.computeTvReplayCut(m3, c1.anchorEnd, 3 * 60_000, c1.visible, 60_000);
  assert.equal(c3.cursorTime, base + 132 * 60_000); // 10:12 (last 3m bar closing at 10:15)

  // Switching UP to 1h mid-bar (10:15 is 15m into the 10:00-11:00 hour) MUST show developing 10:00 bar with ZERO future peek!
  const c60 = api.computeTvReplayCut(h1, c3.anchorEnd, 60 * 60_000, c1.visible, 60_000);
  assert.equal(c60.partial, true);
  assert.equal(c60.cursorTime, base + 120 * 60_000); // 10:00 developing bar, NOT 09:00!
  const devBar = c60.visible.at(-1);
  // 10:00..10:14 are indices 120..134 -> open=3720, close=3734.5, high=3736 (NOT 3781 from 10:59!)
  assert.equal(devBar.open, 3720);
  assert.equal(devBar.close, 3734.5);
  assert.equal(devBar.high, 3736);
  // Real full 10:00 bar sits at queue[0] so the next Step completes it cleanly!
  assert.equal(c60.queue[0].time, devBar.time);
  assert.equal(c60.queue[0].high, 3781);

  // Switching BACK down to 15m and 1m returns to the EXACT same 10:00 (15m) and 10:14 (1m) bar — ZERO drift!
  const back15 = api.computeTvReplayCut(m15, c60.anchorEnd, 15 * 60_000, c1.visible, 60_000);
  assert.equal(back15.cursorTime, cut15Time);
  assert.equal(back15.partial, false);
  const back1 = api.computeTvReplayCut(m1, back15.anchorEnd, 60_000, back15.visible, 15 * 60_000);
  assert.equal(back1.cursorTime, base + 134 * 60_000);
});

test('TradingView Replay handles FXCM daily rollover break (21:45 -> 23:00) without jumping back', () => {
  const { api } = loadTvReplay();
  const t2100 = Date.UTC(2026, 11, 21, 21, 0, 0);
  const t2145 = Date.UTC(2026, 11, 21, 21, 45, 0);
  const t2300 = Date.UTC(2026, 11, 21, 23, 0, 0);
  const m15 = [
    { time: t2100, open: 100, high: 101, low: 99, close: 100.5, volume: 0 },
    { time: t2145, open: 100.5, high: 102, low: 100, close: 101.2, volume: 0 },
    { time: t2300, open: 101.2, high: 103, low: 101, close: 102.4, volume: 0 },
  ];
  const h1 = [
    { time: t2100, open: 100, high: 102, low: 99, close: 101.2, volume: 0 },
    { time: t2300, open: 101.2, high: 105, low: 100, close: 104.0, volume: 0 },
  ];
  // User is on 15m bar 23:00 (anchorEnd = 23:15).
  const c60 = api.computeTvReplayCut(h1, t2300 + 15 * 60_000, 60 * 60_000, m15, 15 * 60_000);
  assert.equal(c60.cursorTime, t2300); // Developing 23:00 hour bar, NOT jumped back to 21:00!
  assert.equal(c60.partial, true);
  assert.equal(c60.visible.at(-1).close, 102.4);
  assert.equal(c60.visible.at(-1).high, 103); // Future 105 from 23:15-23:59 NOT leaked!
});

test('fmtTfBadge renders custom and native timeframes cleanly', () => {
  const { api } = loadTvReplay();
  assert.equal(api.fmtTfBadge('1'), '1m');
  assert.equal(api.fmtTfBadge('90'), '90m');
  assert.equal(api.fmtTfBadge('120'), '2h');
  assert.equal(api.fmtTfBadge('287'), '287m');
  assert.equal(api.fmtTfBadge('D'), 'D');
});

test('Replay preserves barSpacing, rightOffset, manualScale and free Up/Down pan across TF and pair switches', async () => {
  const { api } = loadTvReplay();
  const base = Date.UTC(2026, 11, 22, 8, 0, 0);
  const m15 = mkBars(base, 15 * 60_000, 40, 3600);
  const m5 = mkBars(base, 5 * 60_000, 120, 3600);
  const eur = mkBars(base, 5 * 60_000, 120, 1.07);
  let vp = { barSpacing: 13.5, rightOffset: 24 };
  const pp = {
    manualScale: { min: 3580, max: 3680 },
    scale: { min: 3580, max: 3680 },
    scaleTarget: { min: 3580, max: 3680 },
    initialized: true,
  };
  const listeners = new Map();
  const inputEl = {
    addEventListener(ev, fn) { listeners.set(ev, fn); },
  };
  const r = {
    bars: m15.slice(0, 20),
    input: { el: inputEl },
    coords: {
      width: 1200,
      spacingScale: 1,
      getViewport: () => ({ ...vp }),
      setViewport(next) { vp = { ...next }; },
    },
    scene: { panes: new Map([['price', pp]]) },
    applyViewport(next) { vp = { barSpacing: next.barSpacing, rightOffset: next.rightOffset }; },
    reframeKeepZoom() { vp = { barSpacing: 8, rightOffset: 12 }; pp.manualScale = null; },
    computeScales() {
      const b = r.bars;
      const lo = Math.min(...b.map(x => x.low));
      const hi = Math.max(...b.map(x => x.high));
      pp.scaleTarget = { min: lo, max: hi };
    },
    easeScales() {},
    setBars(next) { r.bars = next; },
    scheduler: { invalidate() {} },
    emitViewportChange() {},
  };
  const chart = {
    market: { symbol: 'FXCM:XAUUSD', timeframe: '15' },
    renderer: {
      renderer: r,
      set(k, v) { if (k === 'autoScale' && v === true) pp.manualScale = null; },
    },
    orchestrator: {
      config: { market: { symbol: 'FXCM:XAUUSD', timeframe: '15' } },
      rawBars: m15.slice(0, 20),
      replayQueue: m15.slice(20),
      events: { emit() {} },
      barIntervalMs() { return api.tfToMs(this.config.market.timeframe); },
      setBarSeries(next) { this.rawBars = next; r.setBars(next); },
      async replayStart() {},
      async setMarket(next) {
        if (next.symbol) { this.config.market.symbol = next.symbol; chart.market.symbol = next.symbol; }
        if (next.timeframe) { this.config.market.timeframe = next.timeframe; chart.market.timeframe = next.timeframe; }
        if (next.timeframe === '5' && chart.market.symbol === 'FXCM:XAUUSD') {
          this.rawBars = m5;
          r.reframeKeepZoom();
          pp.manualScale = null;
          await this.replayStart({});
        } else {
          this.replayQueue = null;
          r.reframeKeepZoom();
          r.setBars(eur);
        }
      },
    },
  };
  api.installTvReplayOnChart(chart);
  // 1. Replay TF switch 15m -> 5m: exact zoom, scroll, and manualScale preserved even after Vela's reframeKeepZoom!
  await chart.orchestrator.setMarket({ timeframe: '5' });
  await new Promise(z => setTimeout(z, 20));
  assert.equal(vp.barSpacing, 13.5);
  assert.equal(vp.rightOffset, 24);
  assert.deepEqual({ ...pp.manualScale }, { min: 3580, max: 3680 });

  // 2. Replay pair switch XAUUSD -> EURUSD: exact zoom & scroll preserved, free Up/Down pan re-armed on EURUSD price range!
  chart.orchestrator.replayQueue = m5.slice(60);
  await chart.orchestrator.setMarket({ symbol: 'FXCM:EURUSD' });
  await new Promise(z => setTimeout(z, 20));
  assert.equal(vp.barSpacing, 13.5);
  assert.equal(vp.rightOffset, 24);
  assert.ok(pp.manualScale && pp.manualScale.min < 5 && pp.manualScale.max > 1);
});

test('Atomic exit-replay skips stale intermediate swap, replaces partial bars cleanly, and refreshes exact cache key', async () => {
  const { api } = loadTvReplay();
  const base = Date.UTC(2026, 10, 1, 0, 0, 0); // Nov 1
  const liveBase = Date.UTC(2026, 11, 20, 0, 0, 0); // Dec 20
  const stalePast = mkBars(base, 15 * 60_000, 40, 3300);
  const staleQueue = mkBars(base + 40 * 15 * 60_000, 15 * 60_000, 30, 3420);
  const freshLive = mkBars(liveBase, 15 * 60_000, 400, 3600);

  let vp = { barSpacing: 12.5, rightOffset: 24 };
  const pp = {
    manualScale: { min: 3290, max: 3360 },
    scale: { min: 3290, max: 3360 },
    scaleTarget: { min: 3290, max: 3360 },
    initialized: true,
  };
  const log = [];
  const storeSeries = new Map([
    ['fxcm|XAUUSD|15', stalePast.concat(freshLive.slice(-20))],
    ['fxcm|XAUUSD|1', mkBars(liveBase, 60_000, 10, 3600)],
  ]);
  const coveredFrom = new Map([['fxcm|XAUUSD|15', stalePast[0].time]]);
  let resolveFetch;
  const r = {
    bars: stalePast,
    input: { el: { addEventListener() {} } },
    coords: {
      width: 1280,
      spacingScale: 1,
      getViewport: () => ({ ...vp }),
      setViewport(next) { vp = { ...next }; },
    },
    scene: { panes: new Map([['price', pp]]), style: { margins: { right: 10 } } },
    applyViewport(next) { vp = { ...next }; },
    reframeKeepZoom() { log.push('reframeKeepZoom'); vp = { barSpacing: 8, rightOffset: 10 }; },
    computeScales() {
      const lo = Math.min(...r.bars.map(x => x.low));
      const hi = Math.max(...r.bars.map(x => x.high));
      pp.scaleTarget = { min: lo, max: hi };
    },
    easeScales() {},
    setBars(next) { r.bars = next; },
    axisScaleButtons: { reposition() {} },
    scheduler: { invalidate() {} },
    emitViewportChange() {},
  };
  const chart = {
    market: { symbol: 'FXCM:XAUUSD', timeframe: '15' },
    renderer: { renderer: r, set() {} },
    orchestrator: {
      generation: 1,
      config: { market: { symbol: 'FXCM:XAUUSD', timeframe: '15', bars: 500 }, live: true },
      rawBars: stalePast.slice(),
      replayQueue: staleQueue.slice(),
      replayDepth: { bars: 500 },
      replayForwardExhausted: false,
      replayForming: null,
      feed: {
        store: { series: storeSeries, coveredFrom },
        inner: {
          loadRange(_m, opts) {
            log.push({ ev: 'innerLoad', limit: opts.limit });
            return new Promise((res) => { resolveFetch = res; });
          },
        },
        loadRange() { throw new Error('must bypass holey CachingDataFeed store'); },
      },
      events: { emit(ev, p) { log.push({ ev, reason: p?.reason }); } },
      barIntervalMs() { return 15 * 60_000; },
      clearReplayTimer() { log.push('clearReplayTimer'); },
      dropTickFetches() {},
      setBarSeries(next) { log.push({ ev: 'setBarSeries', n: next.length, last: next.at(-1)?.time }); this.rawBars = next; r.setBars(next); },
      restartBarConsumers(a) { log.push({ ev: 'restartBarConsumers', blank: a?.blank }); },
      startLive() { log.push('startLive'); },
      stopLive() { log.push('stopLive'); },
      loadLiveTailAfterReplay() { log.push('legacyTailReload'); },
      endReplay() { log.push('legacyEndReplay'); },
    },
  };
  api.installTvReplayOnChart(chart);

  // 1. Deep-past exit: replayQueue clears synchronously, NO stale intermediate swap, NO reframeKeepZoom, NO early startLive!
  chart.orchestrator.endReplay('stopped', { restore: true, resume: true });
  assert.equal(chart.orchestrator.replayQueue, null);
  assert.equal(chart.__ncTvReplayState.exiting, true);
  assert.equal(log.filter(x => x?.ev === 'setBarSeries').length, 0);
  assert.equal(log.filter(x => x === 'startLive').length, 0);
  assert.equal(log.filter(x => x === 'legacyEndReplay').length, 0);
  assert.equal(log.filter(x => x === 'legacyTailReload').length, 0);

  // Resolve fresh live bars -> EXACTLY 1 atomic setBarSeries, 1 restartBarConsumers, 1 startLive, 0 reframeKeepZoom!
  resolveFetch(freshLive);
  await new Promise(z => setTimeout(z, 20));
  assert.equal(chart.__ncTvReplayState.exiting, false);
  const swaps = log.filter(x => x?.ev === 'setBarSeries');
  assert.equal(swaps.length, 1);
  assert.equal(swaps[0].n, freshLive.length);
  assert.equal(swaps[0].last, freshLive.at(-1).time);
  assert.equal(log.filter(x => x === 'reframeKeepZoom').length, 0);
  assert.equal(log.filter(x => x?.ev === 'restartBarConsumers').length, 1);
  assert.equal(log.filter(x => x === 'startLive').length, 1);
  assert.equal(vp.barSpacing, 12.5);
  assert.equal(vp.rightOffset, 10);
  assert.equal(pp.manualScale, null);
  assert.ok(pp.scale.min >= 3599 && pp.scale.max > 3999);
  assert.equal(storeSeries.get('fxcm|XAUUSD|15').length, freshLive.length - 1);
  assert.equal(storeSeries.get('fxcm|XAUUSD|1').length, 10); // Must NOT touch other TF keys!
  assert.ok(log.findIndex(x => x?.ev === 'replay:end') > log.findIndex(x => x?.ev === 'setBarSeries'));

  // 2. Mid-bar partial exit (forwardExhausted === true): real queue[0] replaces synthetic partial bar (zero duplicate timestamp)!
  // The tape reaches the live edge (its last bar is at or after Date.now() - 1 h on 15m), so the
  // exit restores the tape without a tail fetch (task 14.2: a tape short of the live edge reloads
  // the live tail whatever replayForwardExhausted says).
  const t1 = Math.floor(Date.now() / 3600_000) * 3600_000;
  const t0 = t1 - 3600_000;
  const partialBar = { time: t1, open: 3600, high: 3602, low: 3599, close: 3601, volume: 0 };
  const realFullBar = { time: t1, open: 3600, high: 3615, low: 3595, close: 3612, volume: 5 };
  log.length = 0;
  chart.orchestrator.rawBars = [{ time: t0, open: 3598, high: 3601, low: 3597, close: 3600, volume: 1 }, partialBar];
  chart.orchestrator.replayQueue = [realFullBar];
  chart.orchestrator.replayForwardExhausted = true;
  chart.__ncTvReplayState.partial = true;
  chart.orchestrator.endReplay('stopped', { restore: true, resume: true });
  const times = [...chart.orchestrator.rawBars.map(b => b.time)];
  assert.deepEqual(times, [t0, t1]);
  assert.equal(chart.orchestrator.rawBars[1].high, 3615);
  assert.equal(log.filter(x => x?.ev === 'setBarSeries').length, 1);

  // 3. Rapid market switch cancels in-flight exit fetch so stale tail never overwrites new symbol!
  log.length = 0;
  chart.orchestrator.rawBars = stalePast.slice();
  chart.orchestrator.replayQueue = staleQueue.slice();
  chart.orchestrator.replayForwardExhausted = false;
  chart.orchestrator.endReplay('stopped', { restore: true, resume: true });
  const staleResolver = resolveFetch;
  chart.orchestrator.setMarket = undefined;
  chart.orchestrator.generation += 1;
  staleResolver(freshLive);
  await new Promise(z => setTimeout(z, 20));
  assert.equal(log.filter(x => x?.ev === 'setBarSeries').length, 0);

  // 4. Empty/failed tail fetch falls back cleanly to deduplicated tape (never blanks chart)!
  log.length = 0;
  chart.orchestrator.rawBars = stalePast.slice();
  chart.orchestrator.replayQueue = staleQueue.slice();
  chart.orchestrator.replayForwardExhausted = false;
  chart.orchestrator.endReplay('stopped', { restore: true, resume: true });
  resolveFetch([]);
  await new Promise(z => setTimeout(z, 20));
  const fb = log.filter(x => x?.ev === 'setBarSeries');
  assert.equal(fb.length, 1);
  assert.equal(fb[0].n, stalePast.length + staleQueue.length);
});

test('fxcm-provider does not poison barMemo complete=true when cleanBars drops weekend bars', async () => {
  const src = readFileSync(new URL('../macos/fxcm-provider.js', import.meta.url), 'utf8');
  assert.match(src, /const isComplete=sentLimit>=100&&rawLen>0&&rawLen<sentLimit&&\(!isIntraday\|\|\(rawLen===rows\.length&&rawLen<50\)\);/);
  assert.match(src, /const sentLimit=Math\.min\(1500,Math\.max\(1,reqLimit\)\);/);
});
