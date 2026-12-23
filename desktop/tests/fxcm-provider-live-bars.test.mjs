// Example tests for live bars in desktop/macos/fxcm-provider.js (.kiro/specs/fxcm-candle-sync-lag).
// Task 9.2 (Requirements 2.4 and 3.8):
// - a client-built custom bar opens at the previous close, also after a skipped bucket;
// - a custom bucket that contains a provisional (volume 0) base bar is marked `unsettled: true`.
// Equity CFDs keep today's behavior in both cases.
// Task 9.3 (Requirements 2.5, 2.11 and 3.6), closed-bar patch applier:
// - a correction that arrives during a pan or zoom is applied once after the gesture, through the
//   idle callback or the next poll, and the history refresh follows in a later idle callback/poll;
// - replay, market-switch and healing charts are not touched, while the cache store is patched.
// Task 9.4 (Requirements 2.7 and 3.8), settle queue:
// - a provisional 1m closed bar is requested again 3 s after it closed and patched in place once the
//   response is official;
// - an equity CFD volume-0 closed bar is never queued.
// Task 9.5 (Requirements 2.8 and 3.10), stale heal:
// - a heal window that does not connect to the loaded bars reloads min(1200, loaded - fresh) older
//   bars backward from fresh[0] and commits older + fresh once with preserveView: true (the Vela
//   cache store follows);
// - a heal that lands during a gesture is committed once after it ends and keeps the live bar.
// Task 9.10 (Requirements 2.7, 2.10, 2.11 and 3.6):
// - poll delays at 0.5 s, 30 s and 59.7 s into the minute stay within the jitter bounds of the tier
//   cadence, with real Math.random draws (no 10 ms burst at the 1m candle close);
// - two corrections during a gesture cause one setBarSeries after it ends, then one deferred
//   history refresh;
// - the settle queue retries a bar still provisional at 3 s at 9 s and patches it, stops after the
//   third try, and pauses during replay without spending tries or touching the replay chart.
//
// The provider runs in the vm harness: no network, no key files, fake timers.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createFxcmHarness, DEFAULT_SYMBOLS, deferred, plain } from './helpers/fxcm-harness.mjs';

const M = 60_000;
// Tuesday 22 Dec 2026 (winter, market open).
const utc = (h, m, s = 0) => Date.UTC(2026, 11, 22, h, m, s);
const hhmm = ms => new Date(ms).toISOString().slice(11, 16);
const SYMBOLS = [...DEFAULT_SYMBOLS, { ticker: 'AAPL.US', name: 'Apple', digits: 2 }];

// Continuous official bars (default 5m) ending at `end`; each bar opens at the previous close.
function fiveMinute(end, count, start, step = 5 * M) {
  let close = start;
  return Array.from({ length: count }, (_, i) => {
    const open = close;
    close = Math.round((open + (i % 2 ? -0.3 : 0.4)) * 100) / 100;
    return {
      time: end - (count - 1 - i) * step,
      open,
      high: Math.round((Math.max(open, close) + 0.1) * 100) / 100,
      low: Math.round((Math.min(open, close) - 0.1) * 100) / 100,
      close,
      volume: 10,
    };
  });
}

describe('fxcm-provider custom live bars', () => {
  test('a custom bucket with a provisional base bar is unsettled; official buckets and equity CFDs are not', async () => {
    const end = utc(16, 25);
    // The closed 16:05 base bar and the forming 16:25 base bar are still tick-built (volume 0).
    const withProvisional = rows => rows.map(b => (b.time === utc(16, 5) || b.time === end ? { ...b, volume: 0 } : b));
    const h = await createFxcmHarness({
      now: utc(16, 28),
      symbols: SYMBOLS,
      series: { 'XAUUSD:5': withProvisional(fiveMinute(end, 40, 2650)), 'AAPL.US:5': withProvisional(fiveMinute(end, 40, 190)) },
    });
    // Array.from builds the result in this realm (the provider returns vm-realm arrays).
    const flags = bars => Array.from(bars.slice(-4), b => [hhmm(b.time), b.unsettled ?? null]);

    const fx = await h.provider.getBars('XAUUSD', '10', { limit: 10 });
    const eq = await h.provider.getBars('AAPL.US', '10', { limit: 10 });

    assert.deepEqual(flags(fx), [['15:50', null], ['16:00', true], ['16:10', null], ['16:20', true]]);
    assert.deepEqual(flags(eq), [['15:50', null], ['16:00', null], ['16:10', null], ['16:20', null]]);
    assert.ok(fx.every(b => b.unsettled !== false), 'the flag is only set when true');
  });

  test('a custom live bar after a skipped bucket opens at the previous close; an equity CFD keeps the bid', async () => {
    const end = utc(16, 25);
    const h = await createFxcmHarness({
      now: utc(16, 28),
      symbols: SYMBOLS,
      series: { 'XAUUSD:5': fiveMinute(end, 40, 2650), 'AAPL.US:5': fiveMinute(end, 40, 190) },
    });
    const charts = {};
    for (const [ticker, bid] of [['XAUUSD', 2652.6], ['AAPL.US', 191.3]]) {
      const loaded = await h.provider.getBars(ticker, '10', { limit: 10 });
      assert.equal(loaded.at(-1).time, utc(16, 20), 'precondition: the forming 10m bucket is 16:20');
      charts[ticker] = { prevClose: loaded.at(-1).close, bid, sub: h.subscribe(ticker, '10') };
    }

    // The first bid after 16:30 arrives at 16:41, so the 16:30 bucket is skipped.
    h.clock.set(utc(16, 41));
    for (const [ticker, { bid }] of Object.entries(charts)) h.ticks.push({ ticker, bid });
    await h.timers.runPoll();
    await h.settle();

    const started = ticker => {
      const b = charts[ticker].sub.received.find(x => x.time === utc(16, 40));
      return b && { open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
    };
    const fx = charts.XAUUSD;
    const eq = charts['AAPL.US'];
    assert.deepEqual(
      { fx: started('XAUUSD'), eq: started('AAPL.US') },
      {
        fx: { open: fx.prevClose, high: Math.max(fx.prevClose, fx.bid), low: Math.min(fx.prevClose, fx.bid), close: fx.bid, volume: 0 },
        eq: { open: eq.bid, high: eq.bid, low: eq.bid, close: eq.bid, volume: 0 },
      },
    );
  });
});

describe('fxcm-provider closed-bar patch applier', () => {
  const r2 = v => Math.round(v * 100) / 100;
  const series = (cell, time) => cell.setBarSeriesCalls.map(c => ({
    preserveView: c.opts?.preserveView ?? null,
    closed: plain(c.bars.find(x => x.time === time)),
  }));
  const history = cell => cell.notifyCalls.filter(c => c.cause === 'history').length;

  // 300 official 5m bars (forming bar 16:30) in the Vela cache store and in every cell. A bid inside
  // 16:30 and the first 16:35 bid start the next bar locally; its reconcile (50 ms timer) is pending
  // and will receive an official 16:30 bar whose close is 0.2 below the last client bid.
  // `attach` lists the cells that apply live bars like Vela.
  async function rolledOver({ cells, attach = [0], idle = true }) {
    const rows = fiveMinute(utc(16, 30), 300, 2645.3);
    const forming = rows.at(-1);
    const h = await createFxcmHarness({
      now: forming.time + 5 * M - 20_000,
      random: () => 0.5,
      idle,
      series: { 'XAUUSD:5': rows },
      cells: cells.map(c => ({ symbol: 'FXCM:XAUUSD', timeframe: '5', bars: rows, ...c })),
    });
    h.store.seed('XAUUSD', '5', rows);
    await h.provider.getBars('XAUUSD', '5', {});
    const sub = h.subscribe('XAUUSD', '5', { onBar: b => { for (const i of attach) h.cells[i].applyBar(b); } });
    const firstBid = r2(forming.close + 0.5);
    h.ticks.push({ ticker: 'XAUUSD', bid: firstBid });
    await h.timers.runPoll();
    await h.settle();
    const liveTime = forming.time + 5 * M;
    const nextBid = r2(firstBid + 0.1);
    h.clock.set(liveTime + 400);
    h.ticks.push({ ticker: 'XAUUSD', bid: nextBid, time: liveTime + 300 });
    await h.timers.runPoll();
    await h.settle();
    assert.equal(h.timers.others(50).length, 1, 'precondition: reconcile is pending');

    const official = {
      time: forming.time,
      open: forming.open,
      high: Math.max(forming.high, firstBid),
      low: forming.low,
      close: r2(firstBid - 0.2),
      volume: forming.volume + 40,
    };
    const next = { time: liveTime, open: official.close, high: r2(nextBid + 0.1), low: official.close, close: nextBid, volume: 3 };
    h.native.respond('bars', p => (p.tf === '5' && p.limit === '3' ? { phase: 'ready', bars: [rows.at(-2), official, next] } : undefined));
    for (const cell of h.cells) cell.clearSpies();
    return { h, rows, sub, official, liveTime };
  }

  test('a correction during a gesture is applied once on idle after it ends; the history refresh follows', async () => {
    const { h, official } = await rolledOver({ cells: [{}] });
    const [cell] = h.cells;
    cell.interact(5000);
    await h.timers.runOther(50);
    await h.settle();
    assert.equal(cell.setBarSeriesCalls.length, 0, 'no series reset during the gesture');
    assert.deepEqual(h.idle.pending.map(x => x.opts), [{ timeout: 1000 }]);

    cell.endInteraction();
    await h.idle.flush();
    await h.settle();
    assert.deepEqual(series(cell, official.time), [{ preserveView: true, closed: official }]);
    assert.deepEqual(cell.bars.at(-2), official);
    assert.equal(history(cell), 0, 'the history refresh never runs in the task that set the series');

    await h.idle.flush();
    await h.settle();
    assert.equal(history(cell), 1);
    assert.equal(cell.setBarSeriesCalls.length, 1);
    assert.deepEqual(cell.healGapCalls, []);
  });

  test('without requestIdleCallback the next polls apply the patch, then the history refresh', async () => {
    const { h, official } = await rolledOver({ cells: [{}], idle: false });
    const [cell] = h.cells;
    cell.interact(5000);
    await h.timers.runOther(50);
    await h.settle();
    await h.timers.runPoll();
    await h.settle();
    assert.equal(cell.setBarSeriesCalls.length, 0, 'a poll inside the gesture keeps the patch queued');

    cell.endInteraction();
    await h.timers.runPoll();
    await h.settle();
    assert.deepEqual(series(cell, official.time), [{ preserveView: true, closed: official }]);
    assert.equal(history(cell), 0);

    await h.timers.runPoll();
    await h.settle();
    assert.equal(history(cell), 1);
    assert.equal(cell.setBarSeriesCalls.length, 1);
  });

  test('two corrections during a gesture cause one setBarSeries after it ends, then one deferred history refresh', async () => {
    // 300 official 1m bars (forming 16:29). While the user pans, bids roll the chart over to 16:30
    // and then to 16:31. Each rollover's reconcile returns the closed bar 0.2 below the client
    // close and an official forming bar.
    const rows = fiveMinute(utc(16, 29), 300, 2645.3, M);
    const h = await createFxcmHarness({
      now: utc(16, 29, 40),
      random: () => 0.5,
      series: { 'XAUUSD:1': rows },
      cells: [{ symbol: 'FXCM:XAUUSD', timeframe: '1', bars: rows }],
    });
    const [cell] = h.cells;
    await h.provider.getBars('XAUUSD', '1', {});
    h.subscribeCell(cell);
    cell.interact(10 * M);
    let bid = r2(rows.at(-1).close + 0.5);
    const poll = async at => {
      h.clock.set(at);
      h.ticks.push({ ticker: 'XAUUSD', bid, time: at - 100 });
      await h.timers.runPoll();
      await h.settle();
    };
    await poll(utc(16, 29, 40));
    const corrections = [];
    let prevOfficial = rows.at(-2);
    const rollOver = async liveTime => {
      const closed = cell.bars.at(-1);
      bid = r2(bid + 0.1);
      await poll(liveTime + 400);
      assert.equal(cell.bars.at(-1).time, liveTime, 'precondition: the client rolled over');
      assert.equal(h.timers.others(50).length, 1, 'precondition: reconcile is pending');
      const close = r2(closed.close - 0.2);
      const official = { ...closed, low: Math.min(closed.low, close), close, volume: Number(closed.volume || 0) + 20 };
      const next = { time: liveTime, open: close, high: Math.max(close, bid), low: Math.min(close, bid), close: bid, volume: 3 };
      const answer = [prevOfficial, official, next];
      h.native.respond('bars', p => (p.tf === '1' && p.limit === '3' ? { phase: 'ready', bars: answer } : undefined));
      await h.timers.runOther(50);
      await h.settle();
      corrections.push(official);
      prevOfficial = official;
    };
    await rollOver(utc(16, 30));
    await rollOver(utc(16, 31));
    assert.equal(h.native.ops('bars').filter(c => c.params.limit === '3').length, 2, 'precondition: both reconciles ran');
    assert.ok(cell.interacting, 'precondition: still inside the interaction window');
    assert.deepEqual({ setBarSeries: cell.setBarSeriesCalls.length, history: history(cell) }, { setBarSeries: 0, history: 0 });
    assert.deepEqual(h.idle.pending.map(x => x.opts), [{ timeout: 1000 }], 'one idle flush is requested');

    // An idle callback and a poll inside the gesture keep both patches queued.
    await h.idle.flush();
    await h.settle();
    await poll(utc(16, 31, 1));
    assert.deepEqual({ setBarSeries: cell.setBarSeriesCalls.length, history: history(cell) }, { setBarSeries: 0, history: 0 });

    cell.endInteraction();
    await h.idle.flush();
    await h.settle();
    const [c29, c30] = corrections;
    assert.deepEqual(
      cell.setBarSeriesCalls.map(c => ({
        preserveView: c.opts?.preserveView ?? null,
        closed: [plain(c.bars.find(x => x.time === c29.time)), plain(c.bars.find(x => x.time === c30.time))],
      })),
      [{ preserveView: true, closed: [c29, c30] }],
      'one setBarSeries carries both corrections',
    );
    assert.deepEqual([cell.bars.at(-3), cell.bars.at(-2)], [c29, c30]);
    assert.equal(cell.bars.at(-1).time, utc(16, 31));
    assert.equal(history(cell), 0, 'the history refresh never runs in the task that set the series');

    await h.idle.flush();
    await h.settle();
    assert.equal(history(cell), 1);
    await poll(utc(16, 31, 2));
    await h.idle.flush();
    await h.settle();
    assert.deepEqual({ setBarSeries: cell.setBarSeriesCalls.length, history: history(cell) }, { setBarSeries: 1, history: 1 });
    assert.deepEqual(cell.healGapCalls, []);
  });

  test('replay, market-switch and healing charts are left alone while the cache store is patched', async () => {
    const { h, rows, sub, official, liveTime } = await rolledOver({
      cells: [{ replay: true }, { switchingMarket: true }, { healing: true }],
      attach: [],
    });
    await h.timers.runOther(50);
    await h.settle();
    await h.idle.flush();
    await h.timers.runPoll();
    await h.settle();
    await h.idle.flush();
    await h.settle();

    for (const cell of h.cells) {
      assert.deepEqual(
        { setBarSeries: cell.setBarSeriesCalls.length, notify: cell.notifyCalls.length, healGap: cell.healGapCalls.length },
        { setBarSeries: 0, notify: 0, healGap: 0 },
      );
      assert.deepEqual(cell.bars, rows);
    }
    assert.deepEqual(h.store.get('XAUUSD', '5').find(b => b.time === official.time), official);
    const live = sub.received.at(-1);
    assert.deepEqual({ time: live.time, open: live.open }, { time: liveTime, open: official.close });
  });
});

describe('fxcm-provider settle queue', () => {
  const r2 = v => Math.round(v * 100) / 100;
  // `bars` requests made at or after `since`, as [ms after `since`, tf, limit].
  const barsSince = (h, since) => h.native.ops('bars').filter(c => c.at >= since).map(c => [c.at - since, c.params.tf, c.params.limit]);

  // setBarSeries calls as { preserveView, the bar at `time` }.
  const patched = (cell, time) => cell.setBarSeriesCalls.map(c => ({ preserveView: c.opts?.preserveView ?? null, closed: plain(c.bars.find(x => x.time === time)) }));

  // 300 official 1m bars; FXCM has not confirmed the forming 16:29 bar yet (volume 0). A bid at
  // 16:29:50 and the first 16:30 bid roll the chart over, so 16:29 is a provisional closed bar that
  // closed at 16:30. The Vela cache store holds the server series. Live bars reach the cell like
  // Vela, which ignores them while the chart replays. `poll(at, bid)` pushes a bid 100 ms before `at`
  // and runs one poll. `confirm()` makes the server return 16:29 as `official` (close 0.2 below the
  // last 16:29 client bid) and a provisional 16:30 bar.
  async function provisionalClosed() {
    const rows = fiveMinute(utc(16, 29), 300, 2645.3, M);
    const provisional = { ...rows.at(-1), volume: 0 };
    const server = rows.slice(0, -1).concat(provisional);
    const h = await createFxcmHarness({
      now: utc(16, 29, 50),
      random: () => 0.5,
      series: { 'XAUUSD:1': server },
      cells: [{ symbol: 'FXCM:XAUUSD', timeframe: '1', bars: server }],
    });
    const [cell] = h.cells;
    h.store.seed('XAUUSD', '1', server);
    await h.provider.getBars('XAUUSD', '1', {});
    const sub = h.subscribe('XAUUSD', '1', { onBar: b => { if (!cell.chart.replay.state.active) cell.applyBar(b); } });
    const s = { h, cell, sub, rows, provisional, bid: r2(provisional.close + 0.3) };
    s.poll = async (at, bid = s.bid) => {
      s.bid = bid;
      h.clock.set(at);
      h.ticks.push({ ticker: 'XAUUSD', bid, time: at - 100 });
      await h.timers.runPoll();
      await h.settle();
    };
    await s.poll(utc(16, 29, 50));
    const clientClose = s.bid;
    await s.poll(utc(16, 30) + 400, r2(clientClose + 0.1));
    assert.deepEqual(
      [cell.bars.at(-2).time, cell.bars.at(-2).volume, cell.bars.at(-1).time],
      [utc(16, 29), 0, utc(16, 30)],
      'precondition: the client rolled over to 16:30',
    );
    const close = r2(clientClose - 0.2);
    s.official = { ...provisional, high: Math.max(provisional.high, clientClose), low: Math.min(provisional.low, close), close, volume: 37 };
    s.confirm = () => {
      const forming = { time: utc(16, 30), open: close, high: Math.max(close, s.bid), low: Math.min(close, s.bid), close: s.bid, volume: 0 };
      h.series.set('XAUUSD', '1', rows.slice(0, -1).concat(s.official, forming));
    };
    return s;
  }

  test('a provisional 1m closed bar is requested again 3 s after it closed and patched when FXCM confirms it', async () => {
    const s = await provisionalClosed();
    const { h, cell, official } = s;
    await s.poll(utc(16, 30, 2) + 900);
    assert.deepEqual(barsSince(h, utc(16, 30)), [], 'nothing is requested before 3 s');

    s.confirm();
    cell.clearSpies();
    await s.poll(utc(16, 30, 3));
    await h.idle.flush();
    await h.settle();

    assert.deepEqual(barsSince(h, utc(16, 30)), [[3000, '1', '3']]);
    assert.deepEqual(patched(cell, official.time), [{ preserveView: true, closed: official }]);
    assert.deepEqual(cell.bars.at(-2), official);
    assert.equal(cell.bars.at(-1).open, official.close, 'the provisional 16:30 bar opens at the confirmed close');

    // Settled: the 9 s and 25 s tries are not made.
    await s.poll(utc(16, 30, 10));
    await s.poll(utc(16, 30, 26));
    assert.deepEqual(barsSince(h, utc(16, 30)), [[3000, '1', '3']]);
  });

  test('a bar still provisional at 3 s is requested again at 9 s and patched once FXCM confirms it', async () => {
    const s = await provisionalClosed();
    const { h, cell, official } = s;
    const shown = cell.bars.at(-2);
    cell.clearSpies();
    await s.poll(utc(16, 30, 3));
    await s.poll(utc(16, 30, 8) + 900);
    assert.deepEqual(barsSince(h, utc(16, 30)), [[3000, '1', '3']], 'the next try waits for 9 s');
    assert.deepEqual({ setBarSeries: cell.setBarSeriesCalls.length, closed: cell.bars.at(-2) }, { setBarSeries: 0, closed: shown });

    s.confirm();
    await s.poll(utc(16, 30, 9));
    await h.idle.flush();
    await h.settle();
    assert.deepEqual(barsSince(h, utc(16, 30)), [[3000, '1', '3'], [9000, '1', '3']]);
    assert.deepEqual(patched(cell, official.time), [{ preserveView: true, closed: official }]);
    assert.deepEqual(cell.bars.at(-2), official);
    assert.equal(cell.bars.at(-1).open, official.close, 'the provisional 16:30 bar opens at the confirmed close');

    // Settled: the 25 s try is not made.
    await s.poll(utc(16, 30, 26));
    await s.poll(utc(16, 30, 45));
    assert.equal(barsSince(h, utc(16, 30)).length, 2);
    assert.equal(cell.setBarSeriesCalls.length, 1);
  });

  test('a bar that stays provisional is requested at 3 s, 9 s and 25 s and then dropped', async () => {
    const s = await provisionalClosed();
    const { h, cell } = s;
    const shown = cell.bars.at(-2);
    cell.clearSpies();
    for (const sec of [3, 8, 9, 24, 25, 26, 35, 45, 55, 59]) await s.poll(utc(16, 30, sec));
    await h.idle.flush();
    await h.settle();

    assert.deepEqual(barsSince(h, utc(16, 30)), [[3000, '1', '3'], [9000, '1', '3'], [25000, '1', '3']]);
    assert.deepEqual({ setBarSeries: cell.setBarSeriesCalls.length, closed: cell.bars.at(-2) }, { setBarSeries: 0, closed: shown });
  });

  test('replay pauses the settle queue without spending tries and leaves the replay series alone', async () => {
    const s = await provisionalClosed();
    const { h, cell, sub, rows, official } = s;
    // At 16:30:01 the chart enters replay and shows 120 old bars; Vela ignores live bars meanwhile.
    const live = cell.bars;
    const replayBars = rows.slice(0, 120);
    cell.setReplay(true);
    cell.orchestrator.rawBars = plain(replayBars);
    cell.clearSpies();
    const before = sub.received.length;
    const bids = [];
    for (const sec of [3, 9, 25, 30]) {
      bids.push(r2(s.bid + 0.05));
      await s.poll(utc(16, 30, sec), bids.at(-1));
    }
    await h.idle.flush();
    await h.settle();
    assert.deepEqual(barsSince(h, utc(16, 30)), [], 'no settle request during replay');
    assert.deepEqual({ setBarSeries: cell.setBarSeriesCalls.length, notify: cell.notifyCalls.length }, { setBarSeries: 0, notify: 0 });
    assert.deepEqual(cell.bars, replayBars, 'the replay series is unchanged');
    assert.deepEqual(
      sub.received.slice(before).map(b => [b.time, b.close]),
      bids.map(bid => [utc(16, 30), bid]),
      'subscribers still receive the live bar',
    );

    // Replay ends at 16:30:40 and Vela shows the live series again. No try was spent, so the first
    // try runs on the next poll; the answer is still provisional, so the second try waits 6 s.
    cell.setReplay(false);
    cell.orchestrator.rawBars = live.slice(0, -1).concat(sub.received.at(-1));
    await s.poll(utc(16, 30, 40));
    assert.deepEqual(barsSince(h, utc(16, 30)), [[40000, '1', '3']]);
    s.confirm();
    await s.poll(utc(16, 30, 45) + 900);
    assert.equal(barsSince(h, utc(16, 30)).length, 1, 'an overdue retry waits the 6 s gap after the previous try');
    await s.poll(utc(16, 30, 46));
    await h.idle.flush();
    await h.settle();
    assert.deepEqual(barsSince(h, utc(16, 30)), [[40000, '1', '3'], [46000, '1', '3']]);
    assert.deepEqual(patched(cell, official.time), [{ preserveView: true, closed: official }]);
    assert.deepEqual(cell.bars.at(-2), official);
  });

  test('a settle answer that lands during replay patches the cache and the live bar but not the replay chart', async () => {
    const s = await provisionalClosed();
    const { h, cell, sub, rows, official } = s;
    s.confirm();
    // The 3 s request is answered only after the chart entered replay.
    const answer = deferred();
    h.native.respond('bars', p => (p.limit === '3' ? answer.promise.then(() => undefined) : undefined));
    await s.poll(utc(16, 30, 3));
    assert.deepEqual(barsSince(h, utc(16, 30)), [[3000, '1', '3']], 'precondition: the request is in flight');
    const live = cell.bars;
    const replayBars = rows.slice(0, 120);
    cell.setReplay(true);
    cell.orchestrator.rawBars = plain(replayBars);
    cell.clearSpies();
    const before = sub.received.length;

    answer.resolve();
    await h.settle();
    await s.poll(utc(16, 30, 4));
    await h.idle.flush();
    await h.settle();
    assert.deepEqual(
      { setBarSeries: cell.setBarSeriesCalls.length, notify: cell.notifyCalls.length, healGap: cell.healGapCalls.length },
      { setBarSeries: 0, notify: 0, healGap: 0 },
    );
    assert.deepEqual(cell.bars, replayBars, 'the replay series is unchanged');
    assert.deepEqual(h.store.get('XAUUSD', '1').find(b => b.time === official.time), official, 'the Vela cache store is patched');
    const [reanchored] = sub.received.slice(before);
    assert.deepEqual(
      { time: reanchored.time, open: reanchored.open, close: reanchored.close },
      { time: utc(16, 30), open: official.close, close: s.bid },
      'subscribers receive the live bar opened at the confirmed close',
    );

    // The bar settled while paused: no try is left after replay ends.
    cell.setReplay(false);
    cell.orchestrator.rawBars = live.slice(0, -1).concat(sub.received.at(-1));
    for (const sec of [10, 26]) await s.poll(utc(16, 30, sec));
    assert.deepEqual(barsSince(h, utc(16, 30)), [[3000, '1', '3']]);
  });

  test('an equity CFD volume-0 closed bar is never queued, while the same FXCM CFD bar is', async () => {
    // 40 1m bars up to the forming 16:29 bar; the closed 16:28 bar has volume 0 for both symbols.
    const build = start => fiveMinute(utc(16, 29), 40, start, M).map(b => (b.time === utc(16, 28) ? { ...b, volume: 0 } : b));
    const h = await createFxcmHarness({
      now: utc(16, 29, 5),
      symbols: SYMBOLS,
      series: { 'XAUUSD:1': build(2650), 'AAPL.US:1': build(190) },
    });
    const bids = {};
    for (const ticker of ['XAUUSD', 'AAPL.US']) {
      bids[ticker] = (await h.provider.getBars(ticker, '1', {})).at(-1).close;
      h.subscribe(ticker, '1');
    }
    h.native.clear();
    for (const s of [5, 12, 30]) {
      h.clock.set(utc(16, 29, s));
      for (const [ticker, bid] of Object.entries(bids)) h.ticks.push({ ticker, bid });
      await h.timers.runPoll();
      await h.settle();
    }

    const requested = ticker => h.native.ops('bars').filter(c => c.params.symbol === ticker).map(c => [c.params.tf, c.params.limit]);
    assert.deepEqual(requested('AAPL.US'), [], 'an equity CFD bar is never provisional');
    assert.ok(requested('XAUUSD').length > 0, 'the FXCM CFD bar is requested again');
    assert.ok(requested('XAUUSD').every(([tf, limit]) => tf === '1' && limit === '3'));
  });
});

describe('fxcm-provider stale heal', () => {
  const r2 = v => Math.round(v * 100) / 100;
  const views = cell => cell.setBarSeriesCalls.map(c => ({ preserveView: c.opts?.preserveView ?? null, interacting: c.interacting }));

  // One live 1m chart with `loaded`; the server tail is stale at 16:30:05, so the provider schedules
  // the stale heal (1500 ms). The server then catches up to `truth`.
  async function staleChart(loaded, truth) {
    const h = await createFxcmHarness({
      now: utc(16, 30, 5),
      random: () => 0.5,
      series: { 'XAUUSD:1': loaded },
      cells: [{ symbol: 'FXCM:XAUUSD', timeframe: '1', bars: loaded }],
    });
    const [cell] = h.cells;
    h.store.seed('XAUUSD', '1', loaded);
    h.subscribeCell(cell);
    assert.equal((await h.provider.getBars('XAUUSD', '1', { limit: loaded.length })).length, loaded.length);
    assert.equal(h.timers.others(1500).length, 1, 'precondition: stale heal is scheduled');
    h.series.set('XAUUSD', '1', truth);
    h.native.clear();
    return { h, cell };
  }

  test('a disconnected heal reloads older bars from fresh[0] and commits older + fresh with the view kept', async () => {
    // Official 1m bars from Mon 21 Dec 09:01 to Tue 22 Dec 16:30. The chart holds the 900 bars up to
    // 00:00. The heal window starts at 11:31 and the 600 reloaded bars at 01:31; the loaded tail
    // connects to neither, so no loaded bar is kept.
    const truth = fiveMinute(utc(16, 30), 1890, 2645.3, M);
    const loaded = truth.filter(b => b.time <= utc(0, 0));
    assert.equal(loaded.length, 900);
    const { h, cell } = await staleChart(loaded, truth);

    await h.tick(1600);
    await h.settle();
    await h.idle.flush();
    await h.settle();

    const expected = truth.slice(-900);
    assert.equal(expected[0].time, utc(1, 31));
    assert.deepEqual(
      h.native.ops('bars').map(c => [c.params.to, c.params.limit]),
      [['0', '300'], [String(utc(11, 31) - 1), '600']],
      'the reload ends at needOlderFrom with limit min(1200, 900 - 300)',
    );
    assert.deepEqual(views(cell), [{ preserveView: true, interacting: false }]);
    assert.deepEqual(cell.bars, expected);
    assert.deepEqual(h.store.get('XAUUSD', '1'), expected, 'the Vela cache store gets the same series');
    assert.equal(h.store.raw.coveredFrom.get(h.store.key('XAUUSD', '1')), expected[0].time);
  });

  test('a heal that lands during a gesture is committed once after it ends and keeps the live bar', async () => {
    // 420 official 1m bars up to 16:30; the chart holds the first 300 (up to 14:30). The heal window
    // (11:31-16:30) connects at 11:30, so every loaded bar before 11:31 stays.
    const truth = fiveMinute(utc(16, 30), 420, 2645.3, M);
    const loaded = truth.slice(0, 300);
    const { h, cell } = await staleChart(loaded, truth);

    cell.interact(5000);
    await h.tick(1600);
    await h.settle();
    assert.equal(cell.setBarSeriesCalls.length, 0, 'no series reset during the gesture');
    assert.deepEqual(h.idle.pending.map(x => x.opts), [{ timeout: 1000 }]);

    // A bid during the gesture updates the live 16:30 bar; a poll inside the gesture keeps the heal queued.
    const forming = truth.at(-1);
    const bid = r2(forming.close + 0.3);
    h.ticks.push({ ticker: 'XAUUSD', bid });
    await h.timers.runPoll();
    await h.settle();
    assert.equal(cell.setBarSeriesCalls.length, 0);

    cell.endInteraction();
    await h.idle.flush();
    await h.settle();
    const live = { ...forming, high: Math.max(forming.high, bid), low: Math.min(forming.low, bid), close: bid };
    assert.deepEqual(views(cell), [{ preserveView: true, interacting: false }]);
    assert.deepEqual(cell.bars, truth.slice(0, -1).concat(live));
    assert.equal(cell.notifyCalls.filter(c => c.cause === 'history').length, 0, 'the history refresh is deferred');

    await h.idle.flush();
    await h.settle();
    assert.equal(cell.notifyCalls.filter(c => c.cause === 'history').length, 1);
    assert.equal(cell.setBarSeriesCalls.length, 1);
  });
});

describe('fxcm-provider poll cadence', () => {
  // jitter() in fxcm-provider.js: v = max(10, round(base)), delay = max(10, round(v * (0.8 + r * 0.4)))
  // with Math.random() = r in [0, 1). While a chart is subscribed and quotes are fresh, base is the
  // device tier tickPollMs (120 ms without a device tier).
  const jitterBounds = base => {
    const v = Math.max(10, Math.round(base));
    return [Math.max(10, Math.round(v * 0.8)), Math.max(10, Math.round(v * 1.2))];
  };
  const R_MAX = 1 - 2 ** -53; // the largest Math.random() value

  for (const [label, tierConfig, base] of [
    ['no device tier', null, 120],
    ['tier tickPollMs 120', { tickPollMs: 120 }, 120],
    ['tier tickPollMs 500', { tickPollMs: 500 }, 500],
  ]) {
    test(`${label}: polls at 0.5 s, 30 s and 59.7 s into the minute stay within the ${base} ms jitter bounds`, async () => {
      const [lo, hi] = jitterBounds(base);
      // Real Math.random draws, except the values queued in `forced`.
      const forced = [];
      const rows = fiveMinute(utc(16, 29), 300, 2645.3, M);
      const h = await createFxcmHarness({
        now: utc(16, 29, 5),
        tierConfig,
        random: () => (forced.length ? forced.shift() : Math.random()),
        series: { 'XAUUSD:1': rows },
        cells: [{ symbol: 'FXCM:XAUUSD', timeframe: '1', bars: rows }],
      });
      await h.provider.getBars('XAUUSD', '1', {});
      h.subscribeCell(h.cells[0]);

      let bid = rows.at(-1).close;
      const samples = [];
      // `count` consecutive polls from `start`, each at its scheduled time and after a fresh bid.
      const run = async (start, count) => {
        h.clock.set(start);
        for (let i = 0; i < count; i++) {
          if (i > 0) h.clock.set(h.timers.poll.dueAt);
          bid = Math.round((bid + 0.01) * 100) / 100;
          h.ticks.push({ ticker: 'XAUUSD', bid, time: h.clock.now() - 20 });
          const at = h.clock.msIntoMinute();
          await h.timers.runPoll();
          samples.push({ at, delay: h.timers.poll?.delay ?? null });
          await h.settle();
        }
      };
      await run(utc(16, 29, 30), 8);
      // The extremes of Math.random() at the 1m candle close give the exact bounds.
      const edgeStart = samples.length;
      forced.push(0, R_MAX);
      await run(utc(16, 29, 59) + 700, 8);
      await run(utc(16, 31) + 500, 8);

      assert.deepEqual(
        [30_000, 59_700, 500].map(at => samples.some(x => x.at === at)),
        [true, true, true],
        'precondition: polls ran at 30 s, 59.7 s and 0.5 s into the minute',
      );
      assert.ok(samples.some(x => x.at < 1000) && samples.some(x => x.at >= 59_000), 'precondition: polls ran on both sides of the minute edge');
      const outside = samples.filter(x => !(x.delay >= lo && x.delay <= hi) || x.delay === 10);
      assert.deepEqual(outside, [], `every delay is within [${lo}, ${hi}] ms`);
      const edge = samples.slice(edgeStart, edgeStart + 2).map(x => x.delay);
      assert.deepEqual(edge, [lo, hi], 'Math.random() 0 and its largest value give the bounds');
    });
  }
});
