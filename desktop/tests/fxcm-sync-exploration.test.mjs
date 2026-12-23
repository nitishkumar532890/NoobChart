// Bug condition exploration tests for the FXCM candle sync and chart lag bugfix
// (.kiro/specs/fxcm-candle-sync-lag). Each test encodes the EXPECTED behavior from design.md,
// so it fails on the unfixed code (confirming the defect) and passes once the fix lands.
//
//   E1  1.1 / 2.1   server 4H forming bar stays on the NY 17:00 grid
//   E2  1.2 / 2.2   server provisional bar opens at the revised previous close
//   E3  1.3 / 2.3   engine heal aggregation uses the NY grid and drops partial leading buckets
//   E7  1.7 / 2.7   engine never stores a provisional closed row as confirmed history
//   E12 1.12 / 2.12 engine answers tick polls from the local stream buffer
//   E4  1.4 / 2.4   client live bar from an observed bid opens at the previous close
//   E5  1.5 / 2.5   client patches a confirmed 5m closed bar in place (no healGap)
//   E6  1.6 / 2.6   client reconcile takes the open from the official previous close
//   E8  1.8 / 2.8   client stale heal keeps loaded history and the viewport
//   E10 1.10 / 2.10 client poll cadence has no 10 ms burst at the minute edge
//   E11 1.11 / 2.11 client defers a closed-bar correction during pan or zoom
//   E9  1.9 / 2.9   device tier: Low Power Mode keeps the hardware foreground quality
//
// Server modules are staged into a temp directory (VM layout) and use ':memory:' databases.
// Engine modules are imported from the repo; `fxcm-feed.mjs` has no load-time side effects
// beyond reading NC_FXCM_FEED_URL (createFeed is never called here).
// The WebView provider runs in the vm harness (fake clock, timers, native bridge and chart cells).
// The device tier script runs in a vm sandbox with a fake native profile, as in device-tier.test.mjs.
// No test reads azure.key, prints secrets or opens a network connection.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { stageServer } from './helpers/stage-server.mjs';
import { createFxcmHarness } from './helpers/fxcm-harness.mjs';
import { aggregateBarsIntoTf } from '../fxcm/canonical-bars.mjs';
import { historyReader } from '../fxcm/history-reader.mjs';
import { recentCharts } from '../fxcm-feed.mjs';

const iso = ms => new Date(ms).toISOString();
// node:sqlite returns null-prototype rows and vm bars may carry extra flags (`partial`);
// compare OHLCV fields as plain objects. Missing bars stay undefined.
const plain = b => b && ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });

// Tuesday 22 Dec 2026, winter: the FXCM trading day starts at 17:00 New York = 22:00 UTC, so the
// official 4H bars start at 22, 02, 06, 10, 14 and 18 UTC.
const utc = (h, m = 0, s = 0) => Date.UTC(2026, 11, 22, h, m, s);

describe('fxcm sync exploration', () => {
  describe('Azure candle store (candle-db)', () => {
    let staged;
    before(async () => { staged = await stageServer(); });
    after(() => staged?.cleanup());

    test('E1: 4H forming bar stays on the NY grid (no 16:00 UTC bar)', () => {
      const { nyTradingDayIndex, nyTradingDayStartMs } = staged.canonicalBars;
      // Precondition: the chosen date is a winter weekday whose session starts at 22:00 UTC.
      assert.equal(new Date(utc(16, 30)).getUTCDay(), 2);
      assert.equal(iso(nyTradingDayStartMs(nyTradingDayIndex(utc(16, 30)))), '2026-12-21T22:00:00.000Z');

      const db = staged.openDb();
      const official = [
        { time: utc(10), open: 2640.1, high: 2648.5, low: 2638.2, close: 2645.3, volume: 5321 },
        { time: utc(14), open: 2645.3, high: 2651.0, low: 2643.0, close: 2649.8, volume: 6100 },
      ];
      db.putBars('XAUUSD', '240', official);

      // 16:30 UTC is inside the official 14:00–18:00 bar.
      const bid = 2652.6;
      db.onTick('XAUUSD', utc(16, 30), bid);

      const bars = db.getBars('XAUUSD', '240').map(plain);
      assert.deepEqual(
        bars.map(b => iso(b.time)),
        [iso(utc(10)), iso(utc(14))],
        'the tick must update the official 14:00 bar, not start an off-grid 16:00 bar',
      );
      assert.deepEqual(bars.at(-1), {
        time: utc(14),
        open: 2645.3,
        high: bid,
        low: 2643.0,
        close: bid,
        volume: 6100,
      });
    });

    test('E2: provisional 1m bar opens at the revised previous close', () => {
      const db = staged.openDb();
      // PriceHistoryAPI snapshot: two closed bars and a partial 18:21 bar.
      db.putBars('USOIL', '1', [
        { time: utc(18, 19), open: 82.56, high: 82.575, low: 82.55, close: 82.57, volume: 41 },
        { time: utc(18, 20), open: 82.57, high: 82.59, low: 82.565, close: 82.585, volume: 37 },
        { time: utc(18, 21), open: 82.585, high: 82.596, low: 82.58, close: 82.592, volume: 12 },
      ]);

      // Ticks finish 18:21 at 82.595 and roll a provisional 18:22 bar (open = tick close 82.595).
      db.onTick('USOIL', utc(18, 21, 40), 82.595);
      db.onTick('USOIL', utc(18, 22, 3), 82.598);
      db.onTick('USOIL', utc(18, 22, 20), 82.593);

      // FXCM then confirms 18:21 with a different close (0.005 below the tick close).
      const revised = { time: utc(18, 21), open: 82.585, high: 82.596, low: 82.58, close: 82.59, volume: 29 };
      db.putBars('USOIL', '1', [
        { time: utc(18, 20), open: 82.57, high: 82.59, low: 82.565, close: 82.585, volume: 37 },
        revised,
      ]);

      const bars = db.getBars('USOIL', '1').map(plain);
      assert.deepEqual(bars.slice(-2).map(b => iso(b.time)), [iso(utc(18, 21)), iso(utc(18, 22))]);
      assert.deepEqual(bars.at(-2), revised, 'the official revision is served unchanged');

      const prov = bars.at(-1);
      assert.equal(prov.volume, 0, 'the 18:22 bar is provisional');
      assert.equal(prov.open, revised.close, 'provisional open must equal the revised previous close');
      assert.deepEqual(prov, {
        time: utc(18, 22),
        open: revised.close,
        high: Math.max(82.598, revised.close),
        low: Math.min(82.593, revised.close),
        close: 82.593,
        volume: 0,
      });
    });
  });

  describe('Mac engine', () => {
    const H = 3_600_000;
    const M = 60_000;
    // First open, max high, min low, last close, summed volume.
    const fold = (time, rows) => ({
      time,
      open: rows[0].open,
      high: Math.max(...rows.map(b => b.high)),
      low: Math.min(...rows.map(b => b.low)),
      close: rows.at(-1).close,
      volume: rows.reduce((s, b) => s + b.volume, 0),
    });

    test('E3: 4H heal aggregation uses the NY grid and starts at a full period', () => {
      // Official 1h bars for the full Tuesday session: Mon 21 Dec 22:00 UTC to Tue 22 Dec 21:00 UTC.
      const sessionStart = Date.UTC(2026, 11, 21, 22);
      let close = 2640;
      const lower = Array.from({ length: 24 }, (_, i) => {
        const open = close;
        close = Math.round((open + ((i % 3) - 1) * 0.7) * 100) / 100;
        return {
          time: sessionStart + i * H,
          open,
          high: Math.max(open, close) + 0.4,
          low: Math.min(open, close) - 0.3,
          close,
          volume: 100 + i,
        };
      });
      const starts = [sessionStart, utc(2), utc(6), utc(10), utc(14), utc(18)];
      const expected = starts.map(t => fold(t, lower.filter(b => b.time >= t && b.time < t + 4 * H)));

      const agg = aggregateBarsIntoTf(lower, '240');
      assert.deepEqual(
        agg.map(b => iso(b.time)),
        starts.map(iso),
        '4H buckets must start at 22, 02, 06, 10, 14 and 18 UTC (winter NY 17:00 grid)',
      );
      assert.ok(!agg.some(b => new Date(b.time).getUTCHours() === 16), 'no 16:00 UTC 4H bucket');
      assert.deepEqual(agg.map(plain), expected);

      // A window starting one hour into the 22:00 period covers it only partially, so it is dropped.
      const partial = aggregateBarsIntoTf(lower.slice(1), '240');
      assert.ok(partial.every(b => b.time >= lower[1].time), 'no bucket starts before lower[0].time');
      assert.deepEqual(partial.map(plain), expected.slice(1));
    });

    test('E7: a provisional closed row from a live page is not served as history', async () => {
      const symbol = 'USOIL';
      const formingTime = utc(18, 22);
      const provTime = utc(18, 21);
      const now = () => utc(18, 22, 30);

      // FXCM PriceHistoryAPI truth: 600 official 1m bars ending at 18:21.
      let close = 82.0;
      const official = Array.from({ length: 600 }, (_, i) => {
        const open = close;
        close = Math.round((open + ((i % 5) - 2) * 0.003) * 1000) / 1000;
        return {
          time: provTime - (599 - i) * M,
          open,
          high: Math.round((Math.max(open, close) + 0.004) * 1000) / 1000,
          low: Math.round((Math.min(open, close) - 0.002) * 1000) / 1000,
          close,
          volume: 20 + (i % 13),
        };
      });
      const officialProv = official.at(-1);
      // The live page carries 18:21 before FXCM confirmed it (tick-built, volume 0, different close),
      // followed by the forming 18:22 bar.
      const prevClose = official.at(-2).close;
      const provisional = { time: provTime, open: prevClose, high: prevClose + 0.011, low: prevClose - 0.001, close: prevClose + 0.009, volume: 0 };
      const forming = { time: formingTime, open: provisional.close, high: provisional.close + 0.003, low: provisional.close, close: provisional.close + 0.002, volume: 0 };
      const livePage = [...official.slice(-400, -1), provisional, forming];

      const remote = async p => {
        if (p.op !== 'bars') return { phase: 'ready', quotes: [], ticks: [] };
        const to = Number(p.to) || 0;
        if (!to) return { phase: 'ready', bars: livePage.map(b => ({ ...b })) };
        // Historical cursors get the official FXCM rows (what a re-request returns after the fix).
        return { phase: 'ready', bars: official.filter(b => b.time <= to).slice(-(p.depth || 300)).map(b => ({ ...b })) };
      };
      // In-memory history store with the historyStore read/save contract.
      const disk = new Map();
      const memStore = slots => ({
        read: async k => (slots.has(k) ? structuredClone(slots.get(k)) : undefined),
        save: (k, d) => { slots.set(k, structuredClone(d)); },
      });

      const req = { op: 'bars', symbol, tf: '1' };
      const scroll = { ...req, to: provTime, want: 300 };
      const readerA = historyReader(remote, { now, store: memStore(disk) });
      let ram, restored;
      try {
        const live = await readerA.page({ ...req, to: 0 });
        assert.equal(live.bars.at(-1).time, formingTime);
        // Snapshot the disk state written by the live read, before any later request can add to it.
        const diskAfterLive = new Map([...disk].map(([k, v]) => [k, structuredClone(v)]));
        // Later historical read in the same process (RAM ranges).
        ram = await readerA.page(scroll);
        // Later historical read after a restart (disk snapshot only).
        const readerB = historyReader(remote, { now, store: memStore(diskAfterLive) });
        try { restored = await readerB.page(scroll); } finally { readerB.close(); }
      } finally {
        readerA.close();
      }

      const at18_21 = res => {
        const b = res?.bars?.find(x => x.time === provTime);
        return b && plain(b);
      };
      assert.deepEqual(
        { ram: at18_21(ram), disk: at18_21(restored) },
        { ram: officialProv, disk: officialProv },
        'the 18:21 bar must be the official FXCM bar, not the provisional row stored from the live page',
      );
      assert.deepEqual(ram.bars.filter(b => b.volume === 0).map(b => iso(b.time)), []);
      assert.deepEqual(restored.bars.filter(b => b.volume === 0).map(b => iso(b.time)), []);
    });

    test('E12: tick polls are answered from the local tick buffer while the stream is healthy', async () => {
      // Interface for task 7.3: recentCharts(page, now, altare, quotePrice, readForward, localTicks).
      // `localTicks(p)` is a function (sync or async) that returns a response in the existing
      // `ticks` format ({ phase, count, seq, quotes, ticks }) or null when the stream is unhealthy
      // or cannot answer; null falls back to page(p) over HTTPS. createFeed passes a closure such as
      // `p => tickStream.answer(p, meta)`.
      const now = () => utc(18, 22, 30);
      const httpsTicks = [];
      const page = async p => {
        if (p.op === 'ticks') {
          httpsTicks.push(p);
          return { phase: 'ready', count: 412, seq: 190, quotes: [], ticks: [] };
        }
        return { phase: 'offline' };
      };
      const quote = { ticker: 'XAUUSD', time: now() - 150, bid: 2652.6, ask: 2652.9, seq: 205 };
      const snapshot = {
        phase: 'ready',
        count: 412,
        seq: 205,
        quotes: [quote],
        ticks: [{ ticker: 'XAUUSD', time: now() - 420, bid: 2652.5, ask: 2652.8, seq: 204 }, quote],
      };
      const localCalls = [];
      const localTicks = p => {
        localCalls.push(p);
        return structuredClone(snapshot);
      };

      const charts = recentCharts(page, now, true, null, null, localTicks);
      try {
        const req = { op: 'ticks', symbol: 'XAUUSD', since: 200 };
        const res = await charts.query(req);
        assert.deepEqual(
          { httpsTickCalls: httpsTicks.length, localCalls: localCalls.length },
          { httpsTickCalls: 0, localCalls: 1 },
          'a healthy local snapshot must answer the poll without an HTTPS round trip',
        );
        assert.deepEqual(localCalls[0], req);
        assert.deepEqual(res, snapshot);
      } finally {
        charts.close();
      }
    });
  });

  describe('WebView provider (fxcm-provider.js)', () => {
    const M = 60_000;
    const round = digits => v => Math.round(v * 10 ** digits) / 10 ** digits;
    const r2 = round(2);
    const r3 = round(3);

    // Contiguous official FXCM bars (volume > 0) ending at `end`, on a deterministic price walk.
    function officialBars({ end, step, count, open, digits, tick }) {
      const r = round(digits);
      let close = open;
      return Array.from({ length: count }, (_, i) => {
        const o = close;
        close = r(o + ((i % 5) - 2) * tick);
        return {
          time: end - (count - 1 - i) * step,
          open: o,
          high: r(Math.max(o, close) + tick),
          low: r(Math.min(o, close) - tick),
          close,
          volume: 20 + (i % 13),
        };
      });
    }

    // Loads `rows` (last row = official forming bar) into one live chart cell, sends one bid inside
    // the forming bar, then the first bid of the next bar. That second bid takes the continuous
    // native rollover in push(): the client opens the next bar at its own previous close and
    // reconcile() waits 50 ms before requesting `bars` with limit '3'.
    async function liveRollover({ ticker, tf, rows, firstBid, nextBid }) {
      const step = Number(tf) * M;
      const forming = rows.at(-1);
      const h = await createFxcmHarness({
        now: forming.time + step - 20_000,
        random: () => 0.5,
        series: { [`${ticker}:${tf}`]: rows },
        cells: [{ symbol: `FXCM:${ticker}`, timeframe: tf, bars: rows }],
      });
      const [cell] = h.cells;
      await h.provider.getBars(ticker, tf, {});
      const sub = h.subscribeCell(cell);
      h.ticks.push({ ticker, bid: firstBid });
      await h.timers.runPoll();
      await h.settle();

      const liveTime = forming.time + step;
      h.clock.set(liveTime + 400);
      h.ticks.push({ ticker, bid: nextBid, time: liveTime + 300 });
      await h.timers.runPoll();
      await h.settle();

      // Preconditions: the forming bar shows the client bid, the next bar was started locally and
      // its reconcile is pending.
      assert.equal(cell.bars.at(-2).time, forming.time);
      assert.equal(cell.bars.at(-2).close, firstBid);
      assert.equal(cell.bars.at(-1).time, liveTime);
      assert.equal(cell.bars.at(-1).open, firstBid);
      assert.equal(h.timers.others(50).length, 1, 'reconcile timer is pending');
      cell.clearSpies();
      return { h, cell, sub, closedTime: forming.time, liveTime };
    }

    // Answers the reconcile request (`bars`, limit '3') with `rows`, runs the reconcile timer and
    // drains follow-up work (microtasks, macrotasks and idle callbacks).
    async function runReconcile(h, tf, rows) {
      h.native.respond('bars', p => (p.tf === tf && p.limit === '3' ? { phase: 'ready', bars: rows } : undefined));
      await h.timers.runOther(50);
      await h.settle();
      await h.idle.flush();
      await h.settle();
    }

    test('E4: a live bar started from an observed bid opens at the previous close', async () => {
      const step = 5 * M;
      const bid = 2652.6;
      const expectedFrom = prev => ({
        time: utc(16, 30),
        open: prev.close,
        high: Math.max(prev.close, bid),
        low: Math.min(prev.close, bid),
        close: bid,
        volume: 0,
      });

      // Case A (fetchBarSlice): the 5m history tail is still the closed 16:25 bar at 16:31:10,
      // while a fresh bid is known. The provider appends an observed 16:30 bar.
      const closedTail = officialBars({ end: utc(16, 25), step, count: 300, open: 2649.8, digits: 2, tick: 0.1 });
      const a = await createFxcmHarness({ now: utc(16, 31, 10), series: { 'XAUUSD:5': closedTail } });
      a.subscribe('XAUUSD', '5');
      a.ticks.push({ ticker: 'XAUUSD', bid });
      await a.timers.runPoll();
      await a.settle();
      const loaded = await a.provider.getBars('XAUUSD', '5', {});
      assert.equal(loaded.at(-2).time, closedTail.at(-1).time, 'precondition: history tail is the closed 16:25 bar');

      // Case B (confirmRollover): the forming 16:25 bar is loaded, the first 16:30 bid arrives and
      // the rollover `bars` response is still delayed (it ends at 16:25).
      const formingTail = officialBars({ end: utc(16, 25), step, count: 300, open: 2649.8, digits: 2, tick: 0.1 });
      const b = await createFxcmHarness({ now: utc(16, 29, 30), series: { 'XAUUSD:5': formingTail } });
      await b.provider.getBars('XAUUSD', '5', {});
      const sub = b.subscribe('XAUUSD', '5');
      b.clock.set(utc(16, 30, 2));
      b.ticks.push({ ticker: 'XAUUSD', bid });
      await b.timers.runPoll();
      await b.settle();
      assert.ok(b.native.ops('bars').some(c => c.params.limit === '3'), 'precondition: rollover requested bars');

      assert.deepEqual(
        {
          observedOnLoad: plain(loaded.at(-1)),
          observedOnRollover: plain(sub.received.filter(x => x.time === utc(16, 30)).at(-1)),
        },
        {
          observedOnLoad: expectedFrom(closedTail.at(-1)),
          observedOnRollover: expectedFrom(formingTail.at(-1)),
        },
        'a client-built bar must open at the previous close and include the bid in high and low',
      );
    });

    test('E5: a confirmed 5m closed bar is patched in place without healGap', async () => {
      const rows = officialBars({ end: utc(16, 30), step: 5 * M, count: 300, open: 2645.3, digits: 2, tick: 0.1 });
      const forming = rows.at(-1);
      const firstBid = r2(forming.close + 0.5);
      const nextBid = r2(firstBid + 0.1);
      const { h, cell, closedTime } = await liveRollover({ ticker: 'XAUUSD', tf: '5', rows, firstBid, nextBid });

      // FXCM confirms 16:30 with a close 0.2 below the last client bid.
      const official = {
        time: closedTime,
        open: forming.open,
        high: Math.max(forming.high, r2(firstBid - 0.1)),
        low: forming.low,
        close: r2(firstBid - 0.2),
        volume: forming.volume + 40,
      };
      const next = { time: utc(16, 35), open: official.close, high: r2(nextBid + 0.1), low: official.close, close: nextBid, volume: 3 };
      await runReconcile(h, '5', [rows.at(-2), official, next]);

      assert.deepEqual(
        {
          healGapCalls: cell.healGapCalls.map(c => iso(c.time)),
          setBarSeries: cell.setBarSeriesCalls.map(c => ({
            preserveView: c.opts?.preserveView ?? null,
            closed: plain(c.bars.find(x => x.time === closedTime)),
          })),
          displayed: plain(cell.bars.at(-2)),
        },
        {
          healGapCalls: [],
          setBarSeries: [{ preserveView: true, closed: official }],
          displayed: official,
        },
        'the official 16:30 bar must replace the displayed one in place with preserveView: true',
      );
    });

    test('E6: reconcile with a provisional server bar opens at the official previous close', async () => {
      const rows = officialBars({ end: utc(18, 21), step: M, count: 300, open: 82.57, digits: 3, tick: 0.003 });
      const forming = rows.at(-1);
      const firstBid = r3(forming.close + 0.005);
      const nextBid = r3(firstBid + 0.003);
      const { h, cell, sub, closedTime, liveTime } = await liveRollover({ ticker: 'USOIL', tf: '1', rows, firstBid, nextBid });
      const curOpen = firstBid;

      // Official 18:21 closes 0.005 below the client close. The server's 18:22 bar is still
      // provisional (volume 0) and its open is 0.3% away from the client open.
      const official = {
        time: closedTime,
        open: forming.open,
        high: Math.max(forming.high, firstBid),
        low: forming.low,
        close: r3(firstBid - 0.005),
        volume: forming.volume + 17,
      };
      const provOpen = r3(curOpen * 1.003);
      assert.ok(Math.abs(provOpen - curOpen) / curOpen > 0.0025 && Math.abs(provOpen - curOpen) / curOpen < 0.005);
      const provisional = { time: liveTime, open: provOpen, high: provOpen, low: official.close, close: r3(nextBid - 0.001), volume: 0 };
      await runReconcile(h, '1', [rows.at(-2), official, provisional]);

      assert.deepEqual(
        {
          displayed: { time: iso(cell.bars.at(-1).time), open: cell.bars.at(-1).open },
          emittedOpen: sub.received.filter(x => x.time === liveTime).at(-1)?.open,
        },
        {
          displayed: { time: iso(liveTime), open: official.close },
          emittedOpen: official.close,
        },
        'the live 18:22 open must be the official 18:21 close, not the client open or the provisional open',
      );
    });

    test('E8: a stale-heal success keeps loaded history and the viewport', async () => {
      // Truth: 1020 official 1m bars up to the current minute. The chart loaded 900 of them, but the
      // server tail stopped at 14:30 (2 h stale), which schedules the stale heal.
      const now = utc(16, 30, 5);
      const truth = officialBars({ end: utc(16, 30), step: M, count: 1020, open: 2640, digits: 2, tick: 0.1 });
      const loaded = truth.slice(0, 900);
      assert.equal(loaded.at(-1).time, utc(14, 30));
      const h = await createFxcmHarness({
        now,
        random: () => 0.5,
        series: { 'XAUUSD:1': loaded },
        cells: [{ symbol: 'FXCM:XAUUSD', timeframe: '1', bars: loaded }],
      });
      const [cell] = h.cells;
      h.subscribeCell(cell);
      const shown = await h.provider.getBars('XAUUSD', '1', { limit: 900 });
      assert.equal(shown.length, 900);
      assert.equal(h.timers.others(1500).length, 1, 'precondition: stale heal is scheduled');

      // The server catches up; the heal request (limit 300) returns the latest 300 bars.
      h.series.set('XAUUSD', '1', truth);
      const fresh = truth.slice(-300);
      await h.tick(1600);
      await h.settle();
      await h.idle.flush();
      await h.settle();
      assert.ok(h.native.ops('bars').some(c => c.params.limit === '300'), 'precondition: heal requested bars');

      // fresh[0] is 11:31; the loaded bar at 11:30 connects to it, so every loaded bar before
      // 11:31 is kept and the fresh window replaces the stale part.
      const expected = loaded.filter(b => b.time < fresh[0].time).concat(fresh);
      assert.equal(expected.length, 1020);
      assert.deepEqual(
        {
          preserveView: cell.setBarSeriesCalls.map(c => c.opts?.preserveView ?? null),
          length: cell.bars.length,
          oldest: iso(cell.bars[0].time),
          newest: iso(cell.bars.at(-1).time),
        },
        {
          preserveView: [true],
          length: expected.length,
          oldest: iso(loaded[0].time),
          newest: iso(fresh.at(-1).time),
        },
        'the heal must merge the fresh bars into the 900 loaded bars and keep the viewport',
      );
      assert.deepEqual(cell.bars.map(plain), expected);
    });

    test('E10: the 1m poll cadence has no 10 ms burst around the minute edge', async () => {
      // Jitter factor 1.0 (Math.random = 0.5), no device tier: the active cadence is 120 ms.
      const rows = officialBars({ end: utc(16, 29), step: M, count: 300, open: 2645.3, digits: 2, tick: 0.1 });
      const h = await createFxcmHarness({
        now: utc(16, 29, 5),
        random: () => 0.5,
        series: { 'XAUUSD:1': rows },
        cells: [{ symbol: 'FXCM:XAUUSD', timeframe: '1', bars: rows }],
      });
      await h.provider.getBars('XAUUSD', '1', {});
      h.subscribeCell(h.cells[0]);

      const delays = {};
      let bid = rows.at(-1).close;
      for (const [label, at] of [['30.0s', utc(16, 29, 30)], ['59.7s', utc(16, 29, 59) + 700], ['00.5s', utc(16, 30) + 500]]) {
        h.clock.set(at);
        bid = r2(bid + 0.1);
        h.ticks.push({ ticker: 'XAUUSD', bid });
        await h.timers.runPoll();
        delays[label] = h.timers.poll?.delay ?? null;
        await h.settle();
      }

      assert.deepEqual(
        delays,
        { '30.0s': 120, '59.7s': 120, '00.5s': 120 },
        'the next poll delay must be the normal cadence at every second of the minute',
      );
    });

    test('E11: a 1m correction during pan or zoom is deferred', async () => {
      const rows = officialBars({ end: utc(16, 29), step: M, count: 300, open: 2645.3, digits: 2, tick: 0.1 });
      const forming = rows.at(-1);
      const firstBid = r2(forming.close + 0.4);
      const nextBid = r2(firstBid + 0.1);
      const { h, cell, closedTime, liveTime } = await liveRollover({ ticker: 'XAUUSD', tf: '1', rows, firstBid, nextBid });

      // The user is panning: the interaction window stays open for the whole check (the clock
      // does not move while the reconcile and idle callbacks run).
      cell.interact(5000);
      const official = {
        time: closedTime,
        open: forming.open,
        high: Math.max(forming.high, firstBid),
        low: forming.low,
        close: r2(firstBid - 0.3),
        volume: forming.volume + 9,
      };
      const next = { time: liveTime, open: official.close, high: r2(nextBid + 0.1), low: official.close, close: nextBid, volume: 4 };
      await runReconcile(h, '1', [rows.at(-2), official, next]);
      assert.equal(cell.interacting, true, 'precondition: still inside the interaction window');

      assert.deepEqual(
        {
          reconcileRequested: h.native.ops('bars').some(c => c.params.tf === '1' && c.params.limit === '3'),
          setBarSeriesWhileInteracting: cell.setBarSeriesCalls
            .filter(c => c.interacting)
            .map(c => ({ preserveView: c.opts?.preserveView ?? null, closed: plain(c.bars.find(x => x.time === closedTime)) })),
          historyNotifyWhileInteracting: cell.notifyCalls.filter(c => c.interacting && c.cause === 'history').map(c => c.cause),
        },
        { reconcileRequested: true, setBarSeriesWhileInteracting: [], historyNotifyWhileInteracting: [] },
        'no series reset and no history indicator refresh while a pan or zoom gesture is active',
      );
    });
  });

  describe('Device tier (device-tier.js)', () => {
    const source = readFileSync(new URL('../macos/device-tier.js', import.meta.url), 'utf8');
    // The Swift bridge sets window.__NC_DEVICE_PROFILE__ before device-tier.js runs at
    // document_start. A native profile skips the canvas probe, so no canvas stub is needed.
    function loadDeviceTier(nativeProfile) {
      const dataset = {};
      const CustomEvent = class CustomEvent extends Event {
        constructor(type, init = {}) { super(type); this.detail = init.detail; }
      };
      const window = Object.assign(new EventTarget(), {
        devicePixelRatio: nativeProfile.backingScale,
        __NC_DEVICE_PROFILE__: nativeProfile,
        CustomEvent,
      });
      const document = Object.assign(new EventTarget(), { readyState: 'complete', documentElement: { dataset } });
      vm.runInNewContext(source, { window, document, navigator: {}, performance: { now: () => 0 }, CustomEvent });
      return { api: window.__ncDeviceTier, dataset };
    }
    // Foreground keys from design.md; copied into a plain object because the vm config lives in
    // another realm.
    const FOREGROUND_KEYS = ['maxDpr', 'tickPollMs', 'smoothMotion', 'indicatorFlushMs'];
    const foreground = cfg => Object.fromEntries(FOREGROUND_KEYS.map(k => [k, cfg[k]]));

    test('E9: Low Power Mode keeps the hardware tier foreground quality', () => {
      // This Mac: MacBookPro16,1 (i7-9750H, 12 logical cores, 16 GB, 2x Retina) on AC power.
      const hardware = { source: 'native', ramGB: 16, cores: 12, arch: 'x86_64', lowPower: false, thermal: 'nominal', backingScale: 2 };

      // Hardware tier value: the same script with Low Power Mode off.
      const base = loadDeviceTier(hardware);
      assert.equal(base.api.tier, 'ultra', 'precondition: 16 GB / 12 cores is ultra hardware');
      const hw = foreground(base.api.config);
      assert.deepEqual(hw, { maxDpr: 2, tickPollMs: 120, smoothMotion: true, indicatorFlushMs: 0 }, 'precondition: ultra foreground values');

      // Low Power Mode on: tier and dataset.ncTier keep reporting the pressure tier.
      const lpm = loadDeviceTier({ ...hardware, lowPower: true });
      assert.equal(lpm.api.tier, 'lite', 'precondition: Low Power Mode is detected as pressure');
      assert.equal(lpm.dataset.ncTier, 'lite');

      assert.deepEqual(
        foreground(lpm.api.config),
        { maxDpr: 2, tickPollMs: hw.tickPollMs, smoothMotion: true, indicatorFlushMs: hw.indicatorFlushMs },
        'Low Power Mode may reduce background budgets only: DPR, tick cadence, smooth scroll and indicator flush stay at the hardware tier',
      );
    });
  });
});
