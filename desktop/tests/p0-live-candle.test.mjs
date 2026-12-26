// Property 5 (design.md, .kiro/specs/p0-history-gaps-replay-sync): live candle invariants on every
// broker with a pure live path. Task 11.9.
//
// For any previous bar, bucket and stream of prices inside one bucket, the live path keeps the
// forming open fixed except when an official FXCM open replaces it, keeps high at least every
// streamed price and low at most every streamed price, never lowers volume, and ends with close =
// the last streamed price (the bid on FXCM). Every emitted bar also has low <= open, close <= high.
//
// "An official FXCM open" is the open reconcile() takes from FXCM data (fxcm-candle-sync-lag rule,
// kept by 3.5): the server bar's open when that bar is official (volume > 0, or any equity CFD bar),
// else the official previous close when the previous bar connects, else the open already shown.
//
// Paths under test:
// - FXCM pure helpers (window.__ncFxcmPure through fxcm-harness.mjs): startLiveBar, the push()
//   same-bucket tick rule and reconcileLiveBar with official and provisional server bars, with and
//   without opts.streamed.
// - The FXCM provider end to end in the harness: push() and reconcile() on native timeframes
//   (UTC grid 1m-15m and the New York 17:00 grid 2H/4H), push() and reconcileCustom() on custom
//   timeframes (10m, 45m, 180m), with bids arriving while the reconcile request is in flight.
// - The cTrader createBarSubscription (chart/broker-feeds.js) with a fake tick hub.
//
// No network, no key files: the provider runs in the vm harness and chart/broker-feeds.js gets
// stubbed browser globals only inside its suite (restored after).
//
// **Validates: Requirements 2.7, 3.5**
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { createFxcmHarness, deferred, plain, providerSource } from './helpers/fxcm-harness.mjs';
import { DAY_MS, dayOf, HOUR_MS, iso, makeBars, MINUTE_MS, NUM_RUNS, tradingDayStartMs } from './helpers/p0-fixtures.mjs';

const roundTo = (x, digits) => Number(x.toFixed(digits));
const arbTickOffset = () => fc.integer({ min: -6, max: 6 });
const MONDAY = dayOf('2026-01-05');

// Property 5 faults for one bucket. `steps` holds every bar the live path emitted for the bucket, in
// order, with the prices streamed into the bucket before that emit and the open the emit must carry.
// An emit before the first streamed price (the history head on subscribe) is checked for its open,
// valid OHLC and volume only.
function liveCandleFaults(label, steps) {
  const faults = [];
  let prevVolume = -Infinity;
  steps.forEach(({ bar, prices, open }, i) => {
    const at = `${label} emit ${i} after ${prices.length} price(s) [${prices.join(', ')}]: ${JSON.stringify(bar)}`;
    if (bar.open !== open) faults.push(`${at}: open ${bar.open}, expected ${open}`);
    if (!(bar.low <= Math.min(bar.open, bar.close) && Math.max(bar.open, bar.close) <= bar.high)) faults.push(`${at}: invalid OHLC`);
    if (prices.length) {
      const hi = Math.max(...prices);
      const lo = Math.min(...prices);
      if (!(bar.high >= hi)) faults.push(`${at}: high ${bar.high} is below the streamed price ${hi}`);
      if (!(bar.low <= lo)) faults.push(`${at}: low ${bar.low} is above the streamed price ${lo}`);
      if (bar.close !== prices.at(-1)) faults.push(`${at}: close ${bar.close}, expected the last streamed price ${prices.at(-1)}`);
    }
    const volume = Number(bar.volume || 0);
    if (volume < prevVolume) faults.push(`${at}: volume fell from ${prevVolume} to ${volume}`);
    prevVolume = volume;
  });
  return faults;
}

// The open reconcile() may move the forming bar to, written independently of chooseLiveOpen.
function officialLiveOpen({ latest, closedPrev, time, step, equity, shownOpen }) {
  const official = b => Boolean(b) && (equity || Number(b.volume || 0) > 0);
  const connects = closedPrev && closedPrev.time < time && (!(Number.isFinite(step) && step > 0) || time - closedPrev.time <= 2 * step);
  if (official(latest)) return latest.open;
  if (official(closedPrev) && connects) return closedPrev.close;
  return shownOpen;
}

// The server's bar for the forming bucket at the moment it was read: it holds the first `seen`
// streamed prices (later ticks reach only the client), opens at `open` and may hold server-only
// extremes `widen` ticks beyond them.
function serverFormingBar({ time, open, seen, widen: [up, down], tick, digits, official, volume }) {
  return {
    time,
    open,
    high: roundTo(Math.max(open, ...seen) + up * tick, digits),
    low: roundTo(Math.min(open, ...seen) - down * tick, digits),
    close: seen.at(-1),
    volume: official ? volume : 0,
  };
}

// fxcm-provider.js push(), same-bucket branch: the per-tick update rule.
const FXCM_TICK_RULE_SRC = '?{...prev,close:q.bid,high:Math.max(prev.high,q.bid),low:Math.min(prev.low,q.bid)}';
const fxcmTickRule = (prev, bid) => ({ ...prev, close: bid, high: Math.max(prev.high, bid), low: Math.min(prev.low, bid) });

const FXCM_PRICES = Object.freeze({
  XAUUSD: Object.freeze({ digits: 2, base: 2600 }),
  EURUSD: Object.freeze({ digits: 5, base: 1.08 }),
  USOIL: Object.freeze({ digits: 3, base: 70 }),
  'AAPL.US': Object.freeze({ digits: 2, base: 190 }),
});

// --- FXCM pure helpers ---

const PURE_T = Date.UTC(2026, 5, 10, 14, 0); // Wed 10 Jun 2026 14:00 UTC
// reconcile() passes Infinity for D/W/M; reconcileCustom() passes the bucket for minute buckets.
const PURE_STEPS = Object.freeze({
  1: MINUTE_MS, 5: 5 * MINUTE_MS, 15: 15 * MINUTE_MS, 60: HOUR_MS, 120: 2 * HOUR_MS, 240: 4 * HOUR_MS,
  10: 10 * MINUTE_MS, 45: 45 * MINUTE_MS, 180: 3 * HOUR_MS, D: Infinity, W: Infinity, M: Infinity,
});
const PURE_SPAN = Object.freeze({ D: DAY_MS, W: 7 * DAY_MS, M: 30 * DAY_MS });

// One forming bucket through the pure helpers: startLiveBar from the shown previous bar, the tick
// rule for the next prices, reconcileLiveBar with the server bar once `beforeReconcile` prices are in
// (the server saw the first `serverSaw` of them), then the tick rule again. `streamed` passes the
// bid range the provider records ({high, low} of the prices so far) as opts.streamed.
const arbPureLiveCase = fc.record({
  symbol: fc.constantFrom(...Object.keys(FXCM_PRICES)),
  tf: fc.constantFrom(...Object.keys(PURE_STEPS)),
  shownPrev: fc.boolean(),
  shownPrevOff: arbTickOffset(),
  ticks: fc.array(arbTickOffset(), { minLength: 1, maxLength: 12 }),
  beforeReconcile: fc.nat({ max: 1000 }),
  serverSaw: fc.nat({ max: 1000 }),
  latestKind: fc.constantFrom('official', 'provisional'),
  latestOpen: fc.constantFrom('first-price', 'official-prev-close', 'shown-open'),
  latestVolume: fc.integer({ min: 1, max: 500 }),
  widen: fc.tuple(fc.integer({ min: 0, max: 2 }), fc.integer({ min: 0, max: 2 })),
  closedKind: fc.constantFrom('official', 'provisional'),
  closedRevision: fc.integer({ min: -3, max: 3 }),
  closedConnects: fc.boolean(),
  streamed: fc.boolean(),
});

// E6 pure counterexample (unfixed reconcileLiveBar): XAUUSD 1m opens at the shown previous close
// 2600.01, bids 2600.00, 2600.01, 2600.00 reach the client, and the official server bar saw only the
// first one (open = high = low = close = 2600.00, volume 1). Unfixed result: high 2600.00, below the
// streamed bid 2600.01. Pinned with and without opts.streamed.
const E6_PURE_COUNTEREXAMPLE = Object.freeze({
  symbol: 'XAUUSD',
  tf: '1',
  shownPrev: true,
  shownPrevOff: 1,
  ticks: [0, 1, 0],
  beforeReconcile: 2,
  serverSaw: 0,
  latestKind: 'official',
  latestOpen: 'first-price',
  latestVolume: 1,
  widen: [0, 0],
  closedKind: 'official',
  closedRevision: 0,
  closedConnects: true,
  streamed: false,
});

function runPureLiveCase(pure, c) {
  const { digits, base } = FXCM_PRICES[c.symbol];
  const tick = 10 ** -digits;
  const px = off => roundTo(base + off * tick, digits);
  const equity = /\.US$/.test(c.symbol);
  const step = PURE_STEPS[c.tf];
  const span = Number.isFinite(step) ? step : PURE_SPAN[c.tf];
  const time = PURE_T;
  const prices = c.ticks.map(px);
  const m = 1 + (c.beforeReconcile % prices.length);
  const k = 1 + (c.serverSaw % m);
  const prevClose = px(c.shownPrevOff);
  const shownPrev = c.shownPrev ? { time: time - span, open: prevClose, high: prevClose, low: prevClose, close: prevClose, volume: 0 } : null;

  const steps = [];
  let bar = plain(pure.startLiveBar(shownPrev, prices[0], time));
  const shownOpen = bar.open;
  steps.push({ bar, prices: prices.slice(0, 1), open: shownOpen });
  for (let i = 1; i < m; i++) {
    bar = fxcmTickRule(bar, prices[i]);
    steps.push({ bar, prices: prices.slice(0, i + 1), open: shownOpen });
  }

  const closedClose = roundTo((shownPrev ? prevClose : prices[0]) + c.closedRevision * tick, digits);
  const closedPrev = {
    time: c.closedConnects ? time - span : time - 3 * span,
    open: closedClose,
    high: closedClose,
    low: closedClose,
    close: closedClose,
    volume: c.closedKind === 'official' ? 25 : 0,
  };
  const latestOpen = c.latestOpen === 'first-price' ? prices[0] : c.latestOpen === 'official-prev-close' ? closedPrev.close : shownOpen;
  const latest = serverFormingBar({ time, open: latestOpen, seen: prices.slice(0, k), widen: c.widen, tick, digits, official: c.latestKind === 'official', volume: c.latestVolume });
  const open = officialLiveOpen({ latest, closedPrev, time, step, equity, shownOpen });
  const seen = prices.slice(0, m);
  const opts = c.streamed ? { equity, streamed: { high: Math.max(...seen), low: Math.min(...seen) } } : { equity };
  const cur = bar;
  bar = plain(pure.reconcileLiveBar(cur, latest, closedPrev, step, opts));
  steps.push({ bar, prices: seen, open });
  for (let i = m; i < prices.length; i++) {
    bar = fxcmTickRule(bar, prices[i]);
    steps.push({ bar, prices: prices.slice(0, i + 1), open });
  }

  return {
    faults: liveCandleFaults(`${c.symbol} ${c.tf}`, steps),
    detail: { symbol: c.symbol, tf: c.tf, equity, shownPrev, prices, beforeReconcile: m, serverSaw: k, streamed: opts.streamed ?? null, cur, latest, closedPrev, reconciled: steps[m].bar },
  };
}

// --- FXCM provider end to end ---

// Native timeframes on the UTC grid (1m-15m) and the New York 17:00 grid (2H, 4H), and custom
// timeframes with the base timeframe parseTf() picks for a non-equity symbol (10m -> 5m x 2,
// 45m -> 15m x 3, 180m -> 1H x 3). reconcileCustom() asks for 60 base bars for these ratios.
const PROVIDER_TFS = Object.freeze({
  1: Object.freeze({ step: MINUTE_MS, grid: 'utc', custom: false }),
  5: Object.freeze({ step: 5 * MINUTE_MS, grid: 'utc', custom: false }),
  15: Object.freeze({ step: 15 * MINUTE_MS, grid: 'utc', custom: false }),
  120: Object.freeze({ step: 2 * HOUR_MS, grid: 'ny', custom: false }),
  240: Object.freeze({ step: 4 * HOUR_MS, grid: 'ny', custom: false }),
  10: Object.freeze({ step: 10 * MINUTE_MS, grid: 'ny', custom: true, baseTf: '5', ratio: 2, need: '60' }),
  45: Object.freeze({ step: 45 * MINUTE_MS, grid: 'ny', custom: true, baseTf: '15', ratio: 3, need: '60' }),
  180: Object.freeze({ step: 3 * HOUR_MS, grid: 'ny', custom: true, baseTf: '60', ratio: 3, need: '60' }),
});

// One live FXCM chart through the real provider: bids inside the forming bucket B0 (push()
// same-bucket rule), the first bid of B1 (push() rollover: the continuous native rollover, or the
// custom startLiveBar branch), more B1 bids before the reconcile request, B1 bids while the request
// is in flight, the server answer for reconcile() / reconcileCustom(), then more B1 bids.
const arbProviderCase = tfs => fc.record({
  symbol: fc.constantFrom('XAUUSD', 'EURUSD', 'USOIL'),
  tf: fc.constantFrom(...tfs),
  week: fc.integer({ min: 1, max: 45 }),
  weekday: fc.integer({ min: 1, max: 3 }), // Tuesday to Thursday
  slot: fc.nat({ max: 10_000 }),
  seed: fc.integer({ min: 1, max: 1_000_000 }),
  b0: fc.array(arbTickOffset(), { minLength: 1, maxLength: 3 }),
  b1Pre: fc.array(arbTickOffset(), { minLength: 1, maxLength: 3 }),
  b1Trip: fc.array(arbTickOffset(), { maxLength: 4 }),
  b1Post: fc.array(arbTickOffset(), { maxLength: 3 }),
  serverSaw: fc.nat({ max: 1000 }),
  latestKind: fc.constantFrom('official', 'provisional'),
  latestOpen: fc.constantFrom('first-price', 'official-prev-close', 'shown-open'),
  latestVolume: fc.integer({ min: 1, max: 500 }),
  widen: fc.tuple(fc.integer({ min: 0, max: 2 }), fc.integer({ min: 0, max: 2 })),
  closedKind: fc.constantFrom('official', 'provisional'),
  closedRevision: fc.integer({ min: -3, max: 3 }),
});

// E6 provider counterexample (fast-check seed 1639114488, shrunk, unfixed reconcile()): XAUUSD 1m,
// the last B0 bid is 2599.98, so the rollover opens B1 at 2599.98 on bid 2599.97; the official B1
// bar saw only that bid (OHLC 2599.97, volume 1); bids 2599.98 and 2599.97 arrive during the round
// trip. Unfixed result: OHLC 2599.97, so high 2599.97 is below the streamed bid 2599.98.
const E6_PROVIDER_COUNTEREXAMPLE = Object.freeze({
  symbol: 'XAUUSD',
  tf: '1',
  week: 1,
  weekday: 1,
  slot: 0,
  seed: 1,
  b0: [1],
  b1Pre: [0],
  b1Trip: [1, 0],
  b1Post: [],
  serverSaw: 0,
  latestKind: 'official',
  latestOpen: 'first-price',
  latestVolume: 1,
  widen: [0, 0],
  closedKind: 'official',
  closedRevision: 0,
});

// Start of the forming bucket B0 for a case: 01:00-19:00 UTC on the UTC grid; on the New York grid
// a bucket that starts at least 1 h after 17:00 New York (inside every FXCM session) and whose next
// bucket B1 still lies in the same trading day.
function formingBucket(c, { step, grid }) {
  const day = MONDAY + 7 * c.week + c.weekday;
  if (grid === 'utc') return day * DAY_MS + HOUR_MS + (c.slot % Math.floor((18 * HOUR_MS) / step)) * step;
  const first = Math.ceil(HOUR_MS / step);
  const span = DAY_MS / step - first - 1;
  return tradingDayStartMs(day) + (first + (c.slot % span)) * step;
}

async function runProviderLiveCase(c) {
  const { symbol, tf } = c;
  const spec = PROVIDER_TFS[tf];
  const { step } = spec;
  const { digits } = FXCM_PRICES[symbol];
  const tick = 10 ** -digits;
  const B0 = formingBucket(c, spec);
  const B1 = B0 + step;
  const seriesTf = spec.custom ? spec.baseTf : tf;
  const history = makeBars({ symbol, tf: seriesTf, to: B1, count: 300, seed: c.seed });

  const h = await createFxcmHarness({
    now: B1 - 20_000,
    random: () => 0.5,
    series: { [`${symbol}:${seriesTf}`]: history },
  });
  const loaded = plain(Array.from(await h.provider.getBars(symbol, tf, {})));
  const forming = loaded.at(-1);
  assert.equal(forming?.time, B0, `precondition: the loaded ${tf} series ends with the forming bar B0 ${iso(B0)}`);
  const cell = h.addCell({ symbol: `FXCM:${symbol}`, timeframe: tf, bars: loaded });
  const sub = h.subscribeCell(cell);
  const px = off => roundTo(forming.close + off * tick, digits);

  const streamed = new Map([[B0, []], [B1, []]]);
  const log = new Map([[B0, []], [B1, []]]);
  const stray = [];
  let stage = 'pre';
  let seen = 0;
  const collect = () => {
    for (; seen < sub.received.length; seen++) {
      const bar = sub.received[seen];
      if (!log.has(bar.time)) stray.push(bar);
      else log.get(bar.time).push({ bar, prices: streamed.get(bar.time).slice(), stage });
    }
  };
  collect();
  const send = async (bucket, bid, at) => {
    h.clock.set(at);
    h.ticks.push({ ticker: symbol, bid, time: at - 20 });
    streamed.get(bucket).push(bid);
    await h.timers.runPoll();
    await h.settle();
    collect();
  };

  let at = B1 - 20_000;
  for (const off of c.b0) await send(B0, px(off), (at += 200));
  at = B1 + 400;
  await send(B1, px(c.b1Pre[0]), at);
  const reconcileDelay = spec.custom ? 150 : 50;
  assert.equal(h.timers.others(reconcileDelay).length, 1, `precondition: the rollover scheduled ${spec.custom ? 'reconcileCustom' : 'reconcile'}()`);
  for (const off of c.b1Pre.slice(1)) await send(B1, px(off), (at += 20));

  const limit = spec.custom ? spec.need : '3';
  const isReconcile = p => p.symbol === symbol && p.tf === seriesTf && p.limit === limit;
  const gate = deferred();
  h.native.respond('bars', p => (isReconcile(p) ? gate.promise : undefined));
  const reconciling = h.timers.runOther(reconcileDelay);
  await h.settle();
  assert.ok(h.native.ops('bars').some(r => isReconcile(r.params)), 'precondition: the reconcile request is in flight');
  for (const off of c.b1Trip) await send(B1, px(off), (at += 150));

  const b0Prices = streamed.get(B0);
  const b1Prices = streamed.get(B1);
  const closedClose = roundTo(b0Prices.at(-1) + c.closedRevision * tick, digits);
  const officialClosed = c.closedKind === 'official';
  const k = 1 + (c.serverSaw % b1Prices.length);
  const shownOpen = log.get(B1)[0]?.bar.open;
  const latestOpen = c.latestOpen === 'first-price' ? b1Prices[0] : c.latestOpen === 'official-prev-close' ? closedClose : shownOpen;
  const latest = serverFormingBar({ time: B1, open: latestOpen, seen: b1Prices.slice(0, k), widen: c.widen, tick, digits, official: c.latestKind === 'official', volume: c.latestVolume });

  let answer;
  let closedPrev;
  if (!spec.custom) {
    closedPrev = {
      time: B0,
      open: forming.open,
      high: Math.max(forming.high, ...b0Prices, closedClose),
      low: Math.min(forming.low, ...b0Prices, closedClose),
      close: closedClose,
      volume: officialClosed ? forming.volume + 7 : 0,
    };
    answer = [history.at(-2), closedPrev, latest];
  } else {
    // Base bars: the closed B0 bucket gets the revised close and the streamed B0 bids (all its base
    // bars provisional when the closed bucket is provisional); B1 has one base bar, `latest`.
    const b0Base = history.filter(b => b.time >= B0 && b.time < B1);
    assert.equal(b0Base.length, spec.ratio, 'precondition: the history holds every base bar of B0');
    const last = b0Base.length - 1;
    const closedBase = b0Base.map((b, i) => ({
      ...b,
      ...(i === last ? { close: closedClose, high: Math.max(b.high, ...b0Prices, closedClose), low: Math.min(b.low, ...b0Prices, closedClose) } : {}),
      volume: officialClosed ? b.volume + (i === last ? 7 : 0) : 0,
    }));
    closedPrev = { time: B0, open: closedBase[0].open, close: closedClose, volume: closedBase.reduce((s, b) => s + b.volume, 0) };
    answer = history.filter(b => b.time < B0).slice(-60).concat(closedBase, latest);
  }
  const cur = plain(log.get(B1).at(-1)?.bar);
  gate.resolve({ phase: 'ready', bars: answer });
  await reconciling;
  await h.settle();
  await h.idle.flush();
  await h.settle();
  stage = 'post';
  collect();
  h.native.respond('bars', null);
  for (const off of c.b1Post) await send(B1, px(off), (at += 150));

  const open = officialLiveOpen({ latest, closedPrev, time: B1, step, equity: false, shownOpen });
  const faults = [
    ...liveCandleFaults(`${symbol} ${tf} B0 ${iso(B0)}`, log.get(B0).map(e => ({ ...e, open: forming.open }))),
    ...liveCandleFaults(`${symbol} ${tf} B1 ${iso(B1)}`, log.get(B1).map(e => ({ ...e, open: e.stage === 'pre' ? shownOpen : open }))),
    ...stray.map(b => `emit for an unexpected bucket ${iso(b.time)}: ${JSON.stringify(b)}`),
  ];
  const shown = cell.bars.at(-1);
  const lastB1 = log.get(B1).at(-1)?.bar;
  if (!lastB1) faults.push('no B1 bar was emitted');
  else if (JSON.stringify(shown) !== JSON.stringify(lastB1)) faults.push(`the chart shows ${JSON.stringify(shown)}, the last emitted B1 bar is ${JSON.stringify(lastB1)}`);
  if (shown?.close !== b1Prices.at(-1)) faults.push(`price badge (last bar close) ${shown?.close}, latest bid ${b1Prices.at(-1)}`);
  sub.stop();
  return {
    faults,
    detail: {
      symbol,
      tf,
      B0: iso(B0),
      forming,
      b0Prices,
      b1Pre: b1Prices.slice(0, c.b1Pre.length),
      b1Trip: b1Prices.slice(c.b1Pre.length, c.b1Pre.length + c.b1Trip.length),
      b1Post: b1Prices.slice(c.b1Pre.length + c.b1Trip.length),
      serverSaw: k,
      cur,
      latest,
      closedPrev,
      emittedB1: log.get(B1).map(e => ({ stage: e.stage, ...e.bar })),
    },
  };
}

// --- cTrader ---

// cTrader (Pepperstone, IC Markets, BlackBull): createBarSubscription wired the way
// createCtraderProvider.subscribe wires it (lastBarBySeries as the base bar, updated by every
// snapshot; 'fx_1700' buckets for 4H), fed by a fake tick hub.
const CTRADER = Object.freeze([
  Object.freeze({ symbol: 'EURUSD', type: 'forex', digits: 5, base: 1.08 }),
  Object.freeze({ symbol: 'XAUUSD', type: 'commodity', digits: 2, base: 2600 }),
  Object.freeze({ symbol: 'NAS100', type: 'index', digits: 2, base: 18000 }),
  Object.freeze({ symbol: 'BTCUSD', type: 'crypto', digits: 1, base: 46000 }),
]);

const arbCtraderLiveCase = fc.record({
  inst: fc.constantFrom(...CTRADER),
  tf: fc.constantFrom('1', '5', '15', '60', '240'),
  week: fc.integer({ min: 1, max: 45 }),
  weekday: fc.integer({ min: 1, max: 3 }), // Tuesday to Thursday
  minute: fc.integer({ min: 60, max: 19 * 60 }),
  prevKind: fc.constantFrom('none', 'previous-bar', 'same-bucket-bar', 'previous-tick'),
  prevOff: arbTickOffset(),
  baseBar: fc.record({ open: arbTickOffset(), close: arbTickOffset(), up: fc.nat({ max: 4 }), down: fc.nat({ max: 4 }), volume: fc.integer({ min: 1, max: 900 }) }),
  ticks: fc.array(fc.record({ off: arbTickOffset(), at: fc.nat({ max: 9999 }) }), { minLength: 1, maxLength: 15 }),
});

function fakeTickHub() {
  const subs = new Map();
  return {
    subs,
    subscribe(symbol, cb) {
      subs.set(symbol, cb);
      return () => subs.delete(symbol);
    },
    emit(symbol, t) {
      subs.get(symbol)?.(t);
    },
  };
}

function runCtraderLiveCase(lib, c) {
  const { createBarSubscription, computeSessionBarBucket, computeTvBarBucket, timeframeToMs } = lib;
  const { symbol, type, digits, base } = c.inst;
  const tick = 10 ** -digits;
  const px = off => roundTo(base + off * tick, digits);
  const ms = timeframeToMs(c.tf);
  const bucketType = c.tf === '240' ? 'fx_1700' : type;
  const bucketOf = t => computeSessionBarBucket(t, ms, symbol, bucketType) ?? computeTvBarBucket(t, ms, false, symbol, bucketType);
  const day = MONDAY + 7 * c.week + c.weekday;
  const bucket = bucketOf(day * DAY_MS + c.minute * MINUTE_MS);
  const offsets = c.ticks.map(t => t.at).sort((a, b) => a - b);
  const stream = c.ticks.map((t, i) => ({ time: bucket + Math.floor((offsets[i] / 10_000) * ms), price: px(t.off) }));
  fc.pre(stream.every(s => bucketOf(s.time) === bucket));

  const prevBucket = bucketOf(bucket - 1);
  const prevClose = px(c.prevOff);
  const bb = c.baseBar;
  let lastBar = null;
  if (c.prevKind === 'previous-bar') lastBar = { time: prevBucket, open: prevClose, high: px(c.prevOff + 2), low: px(c.prevOff - 2), close: prevClose, volume: 60 };
  if (c.prevKind === 'same-bucket-bar') {
    lastBar = { time: bucket, open: px(bb.open), high: px(Math.max(bb.open, bb.close) + bb.up), low: px(Math.min(bb.open, bb.close) - bb.down), close: px(bb.close), volume: bb.volume };
  }
  const baseBar = lastBar ? { ...lastBar } : null;

  const hub = fakeTickHub();
  const snaps = [];
  const unsubscribe = createBarSubscription(hub, () => lastBar, symbol, c.tf, bar => snaps.push(bar), type, bar => {
    if (!lastBar || bar.time >= lastBar.time) lastBar = bar;
  }, bucketType);
  const faults = [];
  if (c.prevKind === 'previous-tick') {
    hub.emit(symbol, { time: bucket - 1, price: prevClose });
    if (snaps.length !== 1 || snaps[0].time !== prevBucket) faults.push(`a tick at ${iso(bucket - 1)} emitted ${JSON.stringify(snaps)}`);
  }

  const steps = [];
  const prices = [];
  for (const s of stream) {
    const before = snaps.length;
    hub.emit(symbol, s);
    prices.push(s.price);
    const fresh = snaps.slice(before);
    if (fresh.length !== 1 || fresh[0].time !== bucket) faults.push(`tick ${JSON.stringify(s)} emitted ${JSON.stringify(fresh)}, expected one bar at ${iso(bucket)}`);
    for (const bar of fresh) steps.push({ bar: { ...bar }, prices: prices.slice() });
  }
  unsubscribe();

  const open = c.prevKind === 'same-bucket-bar' ? baseBar.open : steps[0]?.bar.open;
  faults.push(...liveCandleFaults(`${symbol} ${c.tf} ${iso(bucket)}`, steps.map(s => ({ ...s, open }))));
  if (baseBar && c.prevKind === 'same-bucket-bar') {
    for (const [i, { bar }] of steps.entries()) {
      if (!(bar.high >= baseBar.high && bar.low <= baseBar.low)) faults.push(`emit ${i} ${JSON.stringify(bar)} does not cover the history bar ${JSON.stringify(baseBar)}`);
    }
  }
  return { faults, detail: { symbol, type, tf: c.tf, bucket: iso(bucket), prevKind: c.prevKind, baseBar, stream: stream.map(s => ({ time: iso(s.time), price: s.price })), emitted: steps.map(s => s.bar) } };
}

// --- Tests ---

describe('Property 5: live candle invariants (FXCM pure helpers)', () => {
  let pure;
  before(async () => {
    const h = await createFxcmHarness({ now: PURE_T + 30_000 });
    pure = h.pure;
  });

  test('the modeled tick rule is the one in push(), and the pure helpers are exposed', () => {
    assert.ok(providerSource().includes(FXCM_TICK_RULE_SRC), 'fxcm-provider.js push() still updates a same-bucket bar with the tick rule modeled here');
    assert.equal(typeof pure?.startLiveBar, 'function');
    assert.equal(typeof pure?.reconcileLiveBar, 'function');
  });

  test('startLiveBar, the tick rule and reconcileLiveBar (official and provisional bars, with and without opts.streamed) keep the invariants', () => {
    fc.assert(
      fc.property(arbPureLiveCase, c => {
        const { faults, detail } = runPureLiveCase(pure, c);
        assert.deepEqual(faults, [], `live candle invariants: ${JSON.stringify(detail)}`);
      }),
      { numRuns: NUM_RUNS, examples: [[E6_PURE_COUNTEREXAMPLE], [{ ...E6_PURE_COUNTEREXAMPLE, streamed: true }]] },
    );
  });

  test('when the official open replaces the shown open, opts.streamed drops an extreme only the old open set; without it the client extreme is kept', () => {
    // Shown previous close 2600.05, so startLiveBar opens at 2600.05; bids 2600.00 and 2600.01; the
    // official server bar opens at 2600.00 and saw only that bid.
    const t = PURE_T;
    let cur = plain(pure.startLiveBar({ time: t - MINUTE_MS, open: 2600.05, high: 2600.05, low: 2600.05, close: 2600.05, volume: 0 }, 2600.0, t));
    cur = fxcmTickRule(cur, 2600.01);
    const latest = { time: t, open: 2600.0, high: 2600.0, low: 2600.0, close: 2600.0, volume: 3 };
    const closedPrev = { time: t - MINUTE_MS, open: 2600.05, high: 2600.05, low: 2600.05, close: 2600.05, volume: 9 };
    const withRange = plain(pure.reconcileLiveBar(cur, latest, closedPrev, MINUTE_MS, { streamed: { high: 2600.01, low: 2600.0 } }));
    const without = plain(pure.reconcileLiveBar(cur, latest, closedPrev, MINUTE_MS, {}));
    assert.deepEqual(withRange, { time: t, open: 2600.0, high: 2600.01, low: 2600.0, close: 2600.01, volume: 3 });
    assert.deepEqual(without, { time: t, open: 2600.0, high: 2600.05, low: 2600.0, close: 2600.01, volume: 3 });
  });
});

describe('Property 5: live candle invariants (FXCM provider push() and reconcile())', () => {
  test('native timeframes (UTC grid 1m-15m, New York grid 2H/4H) with bids during the reconcile round trip keep the invariants', async () => {
    await fc.assert(
      fc.asyncProperty(arbProviderCase(['1', '5', '15', '120', '240']), async c => {
        const { faults, detail } = await runProviderLiveCase(c);
        assert.deepEqual(faults, [], `live candle invariants: ${JSON.stringify(detail)}`);
      }),
      { numRuns: NUM_RUNS, examples: [[E6_PROVIDER_COUNTEREXAMPLE], [{ ...E6_PROVIDER_COUNTEREXAMPLE, tf: '240' }]] },
    );
  });

  test('custom timeframes (10m, 45m, 180m) through reconcileCustom() with bids during the round trip keep the invariants', async () => {
    await fc.assert(
      fc.asyncProperty(arbProviderCase(['10', '45', '180']), async c => {
        const { faults, detail } = await runProviderLiveCase(c);
        assert.deepEqual(faults, [], `live candle invariants: ${JSON.stringify(detail)}`);
      }),
      { numRuns: NUM_RUNS, examples: [[{ ...E6_PROVIDER_COUNTEREXAMPLE, tf: '10' }]] },
    );
  });
});

describe('Property 5: live candle invariants (cTrader createBarSubscription)', () => {
  // chart/broker-feeds.js pulls in workspace-cloud.mjs (reads window.localStorage at load) and
  // supabase-sync.js (binds document listeners unless window.__ncAutoRefreshWakeBound is set).
  // Only those browser globals are stubbed, network APIs throw, and everything is restored after.
  const saved = new Map();
  const network = [];
  let lib;

  before(async () => {
    const mem = new Map();
    const storage = {
      getItem: k => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => { mem.set(k, String(v)); },
      removeItem: k => { mem.delete(k); },
      clear: () => { mem.clear(); },
      key: i => [...mem.keys()][i] ?? null,
      get length() { return mem.size; },
    };
    const stubs = {
      window: { localStorage: storage, __ncAutoRefreshWakeBound: true },
      fetch: async () => { network.push('fetch'); throw new Error('network blocked in tests'); },
      WebSocket: class { constructor() { network.push('WebSocket'); throw new Error('network blocked in tests'); } },
      EventSource: class { constructor() { network.push('EventSource'); throw new Error('network blocked in tests'); } },
    };
    for (const [name, value] of Object.entries(stubs)) {
      saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      globalThis[name] = value;
    }
    const { createBarSubscription } = await import('../../chart/broker-feeds.js');
    const { computeSessionBarBucket } = await import('../../chart/market-sessions.js');
    const { computeTvBarBucket, timeframeToMs } = await import('../../chart/custom-tf-providers.js');
    lib = { createBarSubscription, computeSessionBarBucket, computeTvBarBucket, timeframeToMs };
  });
  after(() => {
    for (const [name, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  });

  test('createBarSubscription with a fake tick hub keeps the forming open, covers every price, never lowers volume and closes at the last price', () => {
    assert.equal(typeof lib.createBarSubscription, 'function', 'chart/broker-feeds.js exports createBarSubscription');
    fc.assert(
      fc.property(arbCtraderLiveCase, c => {
        const { faults, detail } = runCtraderLiveCase(lib, c);
        assert.deepEqual(faults, [], `live candle invariants: ${JSON.stringify(detail)}`);
      }),
      { numRuns: NUM_RUNS },
    );
    assert.deepEqual(network, [], 'no network API was touched');
  });
});
