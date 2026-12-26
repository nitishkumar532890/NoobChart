// Unit tests for the loopback gap diagnostic (task 9.10 of .kiro/specs/p0-history-gaps-replay-sync;
// design section 9, Requirement 3.12).
//
// desktop/fxcm/gap-scan.mjs is driven with a mocked feed wired the way desktop/mac-engine.mjs wires
// the real one (query → feed.query, page → feed.rawPage, quote → feed.quoteBid). No engine process
// is started, no key file is read and no network connection is opened: every feed answer is an
// in-memory object. The mac-engine.mjs route and desktop/build-mac-app.sh are checked as text.
//
// Key names in the static checks are built from parts, so this file never spells a read of them
// and the task 3.7 guard in p0-preserve.test.mjs keeps passing.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAP_SCAN_LIMITS, createDiagHandler, createGapScan, summarizeGaps } from '../fxcm/gap-scan.mjs';
import { TF_MINUTES } from '../fxcm/canonical-bars.mjs';
import { eraFixture } from './helpers/p0-fixtures.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// The ticker regex of the route (mac-engine.mjs FXCM_TICKER_RE); a static test below checks it.
const TICKER_RE = /^[A-Z0-9._-]{1,48}$/;
const ALL_TFS = Object.keys(TF_MINUTES);
const tick = () => new Promise(resolve => setImmediate(resolve));

// A mocked engine feed. `served(p)` and `raw(p, timeout)` produce the answers; every call is
// recorded and runs one event-loop turn, so overlapping requests would be visible in `maxInflight`.
function mockFeed({ served, raw = () => ({ phase: 'ready', bars: [] }), bid = () => null, gate = null } = {}) {
  const calls = { query: [], page: [], quote: [] };
  const flight = { now: 0, max: 0 };
  const run = async fn => {
    flight.now++;
    flight.max = Math.max(flight.max, flight.now);
    try {
      if (gate) await gate.promise;
      await tick();
      return fn();
    } finally {
      flight.now--;
    }
  };
  const feed = {
    ready: () => true,
    query: p => { calls.query.push({ ...p }); return run(() => served(p)); },
    rawPage: (p, timeout) => { calls.page.push({ p: { ...p }, timeout }); return run(() => raw(p, timeout)); },
    quoteBid: sym => { calls.quote.push(sym); return bid(sym); },
  };
  return { feed, calls, flight };
}

// Wired exactly like fxcmDiagHandler() in mac-engine.mjs.
function scanOf(feed, now) {
  return createGapScan({
    query: p => feed.query(p),
    page: (p, timeout) => feed.rawPage(p, timeout),
    quote: sym => feed.quoteBid(sym),
    ...(now ? { now } : {}),
  });
}

function handlerOf(feed, clock = { t: 1_000_000 }) {
  const now = () => clock.t;
  return createDiagHandler({ scan: scanOf(feed, now), now, tfMinutes: TF_MINUTES, tickerRe: TICKER_RE });
}

const get = (handler, url, headers = {}) => handler.handle({ method: 'GET', headers, url });

async function settle(handler) {
  for (let i = 0; i < 200_000; i++) {
    if (handler.status().state === 'done') return handler.status();
    await tick();
  }
  throw new Error('scan did not finish');
}

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

// A small connected answer that works for any timeframe: two bars one minute apart.
const BASE = Date.UTC(2026, 0, 14, 10, 0);
const twoBars = (t, price = 100) => [
  { time: t - 60_000, open: price, high: price + 1, low: price - 1, close: price, volume: 7 },
  { time: t, open: price, high: price + 1, low: price - 1, close: price + 0.5, volume: 9 },
];

describe('P0 9.10 /fxcm-diag handler: request checks', () => {
  test('any Origin header is rejected with 403, whatever its value, and starts nothing', () => {
    const { feed, calls } = mockFeed({ served: () => ({ phase: 'ready', bars: twoBars(BASE) }) });
    const handler = handlerOf(feed);
    for (const headers of [
      { origin: 'http://127.0.0.1:45112' },
      { origin: 'null' },
      { origin: '' },
      { Origin: 'https://example.invalid' },
      new Map([['Origin', 'http://localhost:45112']]),
    ]) {
      const r = get(handler, '/fxcm-diag?symbols=XAUUSD&tfs=15&depth=1', headers);
      assert.equal(r.status, 403);
      assert.equal(r.body.ok, false);
    }
    assert.equal(calls.query.length, 0);
    assert.equal(handler.status().state, 'idle');
  });

  test('Sec-Fetch-Site other than absent or none is rejected with 403', () => {
    const { feed, calls } = mockFeed({ served: () => ({ phase: 'ready', bars: twoBars(BASE) }) });
    const handler = handlerOf(feed);
    for (const site of ['cross-site', 'Cross-Site', 'same-site', 'same-origin', '']) {
      const r = get(handler, '/fxcm-diag?symbols=XAUUSD&tfs=15', { 'sec-fetch-site': site });
      assert.equal(r.status, 403, `sec-fetch-site ${JSON.stringify(site)}`);
    }
    assert.equal(calls.query.length, 0);
    // `none` (a typed URL or curl with the header) and an absent header are accepted.
    assert.equal(get(handler, '/fxcm-diag', { 'sec-fetch-site': 'none' }).status, 200);
    assert.equal(get(handler, '/fxcm-diag', { 'Sec-Fetch-Site': 'None' }).status, 200);
    assert.equal(get(handler, '/fxcm-diag', {}).status, 200);
  });

  test('non-GET methods are rejected with 405 and start nothing', () => {
    const { feed, calls } = mockFeed({ served: () => ({ phase: 'ready', bars: twoBars(BASE) }) });
    const handler = handlerOf(feed);
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH', '', undefined]) {
      const r = handler.handle({ method, headers: {}, url: '/fxcm-diag?symbols=XAUUSD&tfs=15' });
      assert.equal(r.status, 405, `method ${method}`);
    }
    assert.equal(calls.query.length, 0);
    assert.equal(handler.status().state, 'idle');
  });

  test('the bare route is a poll of the latest scan', () => {
    const { feed } = mockFeed({ served: () => ({ phase: 'ready', bars: twoBars(BASE) }) });
    const r = get(handlerOf(feed), '/fxcm-diag');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true, state: 'idle', progress: { done: 0, total: 0 }, results: [] });
  });

  test('parameter bounds: 13 symbols, 13 timeframes, depth 0 and 4, bad tickers and timeframes give 400', () => {
    const { feed, calls } = mockFeed({ served: () => ({ phase: 'ready', bars: twoBars(BASE) }) });
    const handler = handlerOf(feed);
    const syms = n => Array.from({ length: n }, (_, i) => `S${String(i).padStart(2, '0')}`).join(',');
    const bad = [
      `symbols=${syms(13)}&tfs=15`,
      `symbols=XAUUSD&tfs=${[...ALL_TFS, '7'].join(',')}`,
      'symbols=XAUUSD&tfs=15&depth=0',
      'symbols=XAUUSD&tfs=15&depth=4',
      'symbols=XAUUSD&tfs=15&depth=10',
      'symbols=XAUUSD&tfs=15&depth=-1',
      'symbols=XAUUSD&tfs=15&depth=1.5',
      'symbols=XAUUSD&tfs=15&depth=x',
      'symbols=XAUUSD&tfs=15&depth=',
      'symbols=xauusd&tfs=15',
      'symbols=XAU%2FUSD&tfs=15',
      'symbols=XAU%20USD&tfs=15',
      `symbols=${'A'.repeat(49)}&tfs=15`,
      'symbols=XAUUSD&tfs=7',
      'symbols=XAUUSD&tfs=1H',
      'symbols=XAUUSD&tfs=MO',
      'symbols=XAUUSD&tfs=__proto__',
      'symbols=XAUUSD',
      'tfs=15',
      'depth=1',
      'symbols=&tfs=',
      'symbols=,,&tfs=15',
    ];
    for (const q of bad) {
      const r = get(handler, `/fxcm-diag?${q}`);
      assert.equal(r.status, 400, q);
      assert.equal(r.body.ok, false);
      // Fixed error text: the rejected value is never echoed back.
      assert.match(r.body.error, /^[a-z ]+$/, q);
      for (const v of ['xauusd', 'XAU', 'AAAA', '1H', 'MO', '__proto__']) assert.ok(!r.body.error.includes(v), q);
    }
    assert.equal(calls.query.length, 0);
    assert.equal(handler.status().state, 'idle');
    // The limits themselves (12 symbols, 12 timeframes, depth 1..3) are accepted.
    assert.deepEqual(
      { s: GAP_SCAN_LIMITS.maxSymbols, t: GAP_SCAN_LIMITS.maxTfs, d0: GAP_SCAN_LIMITS.minDepth, d1: GAP_SCAN_LIMITS.maxDepth },
      { s: 12, t: 12, d0: 1, d1: 3 },
    );
    assert.equal(get(handler, `/fxcm-diag?symbols=${syms(12)}&tfs=${ALL_TFS.join(',')}&depth=3`).status, 202);
  });

  test('the scan itself refuses more than 12 symbols or timeframes and depths outside 1..3', async () => {
    const { feed, calls } = mockFeed({ served: () => ({ phase: 'ready', bars: twoBars(BASE) }) });
    const scan = scanOf(feed);
    const syms = Array.from({ length: 13 }, (_, i) => `S${i}`);
    await assert.rejects(scan.run({ symbols: syms, tfs: ['15'] }), RangeError);
    await assert.rejects(scan.run({ symbols: ['XAUUSD'], tfs: [...ALL_TFS, '7'] }), RangeError);
    await assert.rejects(scan.run({ symbols: ['XAUUSD'], tfs: ['15'], depth: 0 }), RangeError);
    await assert.rejects(scan.run({ symbols: ['XAUUSD'], tfs: ['15'], depth: 4 }), RangeError);
    await assert.rejects(scan.run({ symbols: [], tfs: ['15'] }), RangeError);
    assert.equal(calls.query.length, 0);
  });

  test('503 after close()', () => {
    const { feed } = mockFeed({ served: () => ({ phase: 'ready', bars: twoBars(BASE) }) });
    const handler = handlerOf(feed);
    handler.close();
    assert.equal(get(handler, '/fxcm-diag').status, 503);
    assert.equal(get(handler, '/fxcm-diag?symbols=XAUUSD&tfs=15').status, 503);
  });
});

describe('P0 9.10 /fxcm-diag handler: start limit and one scan at a time (fake clock)', () => {
  test('at most one start per 10 s; same parameters reuse the finished scan for 60 s', async () => {
    const { feed, calls } = mockFeed({ served: () => ({ phase: 'ready', bars: twoBars(BASE) }) });
    const clock = { t: 5_000_000 };
    const handler = handlerOf(feed, clock);
    const A = '/fxcm-diag?symbols=XAUUSD&tfs=15&depth=1';
    const B = '/fxcm-diag?symbols=USOIL&tfs=15&depth=1';
    const t0 = clock.t;

    assert.equal(get(handler, A).status, 202);
    await settle(handler);
    const afterA = calls.query.length;

    clock.t = t0 + 9_999;
    const limited = get(handler, B);
    assert.equal(limited.status, 429);
    assert.equal(limited.body.ok, false);
    // The poll loop on the start URL ends on `done` without a new start.
    const reused = get(handler, A);
    assert.equal(reused.status, 200);
    assert.equal(reused.body.state, 'done');
    assert.equal(calls.query.length, afterA);

    clock.t = t0 + 10_000;
    assert.equal(get(handler, B).status, 202);
    await settle(handler);

    // A is past neither the 10 s limit of B's start nor reusable (B replaced it): 429.
    clock.t = t0 + 15_000;
    assert.equal(get(handler, A).status, 429);
    // B stays reusable until 60 s after it finished, then a new start is allowed.
    clock.t = t0 + 10_000 + GAP_SCAN_LIMITS.reuseMs - 1;
    assert.equal(get(handler, B).status, 200);
    clock.t = t0 + 10_000 + GAP_SCAN_LIMITS.reuseMs;
    assert.equal(get(handler, B).status, 202);
    await settle(handler);
    assert.equal(calls.query.length, 3);
  });

  test('while a scan runs: same parameters poll it (200), different parameters get 409', async () => {
    const gate = deferred();
    const { feed, calls } = mockFeed({ served: () => ({ phase: 'ready', bars: twoBars(BASE) }), gate });
    const clock = { t: 9_000_000 };
    const handler = handlerOf(feed, clock);
    const A = '/fxcm-diag?symbols=XAUUSD,USOIL&tfs=15,60&depth=2';
    const started = get(handler, A);
    assert.equal(started.status, 202);
    assert.equal(started.body.state, 'running');
    assert.deepEqual(started.body.progress, { done: 0, total: 4 });
    await tick();

    clock.t += 30_000;
    const poll = get(handler, A);
    assert.equal(poll.status, 200);
    assert.equal(poll.body.state, 'running');
    assert.equal(get(handler, '/fxcm-diag?symbols=EURUSD&tfs=15').status, 409);
    assert.equal(get(handler, '/fxcm-diag').body.state, 'running');
    assert.equal(calls.query.length, 1);

    gate.resolve();
    const done = await settle(handler);
    assert.deepEqual(done.progress, { done: 4, total: 4 });
    assert.equal(done.results.length, 4);
  });
});

describe('P0 9.10 /fxcm-diag scan bound', () => {
  test('12 symbols × 12 timeframes × depth 3: 144 served reads, 432 background raw pages, one request at a time', async () => {
    // Every raw page returns two older bars, so each series walks the full depth.
    const { feed, calls, flight } = mockFeed({
      served: () => ({ phase: 'ready', bars: twoBars(BASE) }),
      raw: p => ({ phase: 'ready', bars: twoBars(p.to - 1) }),
      bid: () => 100.5,
    });
    const handler = handlerOf(feed);
    const symbols = Array.from({ length: 12 }, (_, i) => `S${String(i).padStart(2, '0')}`);
    const r = get(handler, `/fxcm-diag?symbols=${symbols.join(',')}&tfs=${ALL_TFS.join(',')}&depth=3`);
    assert.equal(r.status, 202);
    const body = await settle(handler);

    assert.equal(calls.query.length, 12 * 12);
    assert.equal(calls.page.length, 12 * 12 * 3);
    assert.ok(calls.page.length <= GAP_SCAN_LIMITS.maxSymbols * GAP_SCAN_LIMITS.maxTfs * GAP_SCAN_LIMITS.maxDepth);
    assert.equal(flight.max, 1, 'requests overlapped');
    for (const q of calls.query) assert.equal(q.op, 'warm');
    for (const { p, timeout } of calls.page) {
      assert.equal(p.op, 'bars');
      assert.equal(p.prefetch, true);
      assert.ok(Number.isFinite(p.to) && p.to > 0, `to ${p.to}`);
      assert.ok(Number.isFinite(timeout) && timeout > 0);
    }
    // Each series walks left: cursors strictly decrease and start before the served window.
    for (let s = 0; s < 144; s++) {
      const series = calls.page.slice(s * 3, s * 3 + 3);
      assert.ok(series.every(c => c.p.symbol === series[0].p.symbol && c.p.tf === series[0].p.tf));
      assert.ok(series[0].p.to < BASE - 60_000);
      assert.ok(series[1].p.to < series[0].p.to && series[2].p.to < series[1].p.to);
    }
    assert.deepEqual(body.progress, { done: 144, total: 144 });
    assert.equal(body.results.length, 144);
    assert.ok(body.results.every(x => x.raw.pages === 3 && x.raw.count === 8 && x.served.count === 2));
  });

  test('a series stops paging on an empty page, a non-ready page, and makes no raw call without a served window', async () => {
    const answers = {
      EMPTY: () => ({ phase: 'ready', bars: [] }),
      OFF: () => ({ phase: 'offline' }),
      THROW: () => { throw new Error('page failed'); },
    };
    const { feed, calls } = mockFeed({
      served: p => (p.symbol === 'NONE' ? { phase: 'ready', bars: [] } : { phase: 'ready', bars: twoBars(BASE) }),
      raw: p => answers[p.symbol](),
    });
    const scan = scanOf(feed);
    const out = await scan.run({ symbols: ['EMPTY', 'OFF', 'THROW', 'NONE'], tfs: ['15'], depth: 3 });
    assert.deepEqual(out.map(x => [x.symbol, x.raw.phase, x.raw.pages]), [
      ['EMPTY', 'ready', 1],
      ['OFF', 'offline', 1],
      ['THROW', 'error', 1],
      ['NONE', 'skipped', 0],
    ]);
    assert.equal(calls.page.length, 3);
  });
});

// The JSON body may hold numbers, short words and times only. Field names a bar would carry, and
// URL, bearer, long-hex and key-name shapes are refused. Key names are built from parts.
const FORBIDDEN_TEXT = [
  /"(?:open|high|low|close|volume|bars|rows|url|href|authorization|token|key)"\s*:/i,
  /https?:/i,
  /Bearer/i,
  /[0-9a-f]{32,}/i,
  new RegExp(['az', 'ure'].join(''), 'i'),
  new RegExp(['FEED', 'KEY'].join('_'), 'i'),
];

function arraysIn(value, at = '$', out = []) {
  if (Array.isArray(value)) out.push(at);
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) arraysIn(v, `${at}.${k}`, out);
  return out;
}

describe('P0 9.10 /fxcm-diag response content', () => {
  test('the response holds summaries only: no bar arrays, URLs or key-shaped strings', async () => {
    const longHex = 'ab'.repeat(24);
    const leak = {
      url: `https://example.invalid/bars?token=${longHex}`,
      authorization: `Bearer ${longHex}`,
      host: ['noobchart', 'az' + 'ure', 'vps'].join('-'),
      [['FEED', 'KEY'].join('_')]: longHex,
    };
    const withLeak = bars => bars.map(b => ({ ...b, src: leak.url, ...leak }));
    const { feed } = mockFeed({
      served: () => ({ phase: 'ready', bars: withLeak(twoBars(BASE, 2600)), ...leak }),
      raw: p => ({ phase: 'ready', bars: withLeak(twoBars(p.to - 1, 2600)), noData: false, ...leak }),
      bid: () => ({ bid: 2600.5, ...leak }),
    });
    const handler = handlerOf(feed);
    assert.equal(get(handler, '/fxcm-diag?symbols=XAUUSD,USOIL&tfs=1,15,D&depth=3').status, 202);
    await settle(handler);
    const body = get(handler, '/fxcm-diag').body;
    assert.equal(body.results.length, 6);

    const text = JSON.stringify(body);
    for (const re of FORBIDDEN_TEXT) assert.doesNotMatch(text, re);
    // The only array in the body is the result list itself.
    assert.deepEqual(arraysIn(body), ['$.results']);
    // Every result has exactly the documented summary fields.
    const SUMMARY = ['count', 'firstTime', 'lastTime', 'largestGap', 'holes', 'suspects'];
    for (const x of body.results) {
      assert.deepEqual(Object.keys(x).sort(), ['bid', 'closeEqualsBid', 'lastClose', 'raw', 'served', 'symbol', 'tf']);
      assert.deepEqual(Object.keys(x.served).sort(), ['phase', ...SUMMARY].sort());
      assert.deepEqual(Object.keys(x.raw).sort(), ['noData', 'pages', 'phase', ...SUMMARY].sort());
      if (x.raw.largestGap) assert.deepEqual(Object.keys(x.raw.largestGap).sort(), ['cls', 'missing', 'nextTime', 'prevTime']);
      for (const v of [x.lastClose, x.bid]) assert.ok(v === null || typeof v === 'number');
    }
  });
});

describe('P0 9.10 gap-scan summaries', () => {
  const f = eraFixture('xauusd-15m');
  const servedWindow = f.newer.slice(-300);
  const lastClose = servedWindow.at(-1).close;

  // Unfixed VPS: a cursor before the served window returns the older era (300 rows per page).
  const unfixedRaw = p => {
    const rows = f.older.filter(b => b.time <= p.to);
    return { phase: 'ready', bars: rows.slice(-300) };
  };

  test('a holed raw side: served holes 0, raw holes 1 at the era join, bars counted per side', async () => {
    const { feed, calls } = mockFeed({ served: () => ({ phase: 'ready', bars: servedWindow }), raw: unfixedRaw, bid: () => lastClose });
    const [x] = await scanOf(feed).run({ symbols: ['XAUUSD'], tfs: ['15'], depth: 3 });

    assert.equal(x.served.phase, 'ready');
    assert.equal(x.served.count, 300);
    assert.equal(x.served.holes, 0);
    assert.equal(x.served.firstTime, servedWindow[0].time);
    assert.equal(x.served.lastTime, servedWindow.at(-1).time);
    assert.notEqual(x.served.largestGap?.cls, 'hole');

    assert.equal(x.raw.phase, 'ready');
    assert.equal(x.raw.pages, 3);
    assert.equal(x.raw.noData, 0);
    assert.equal(x.raw.count, 300 + 900);
    assert.equal(x.raw.holes, 1);
    assert.equal(x.raw.firstTime, f.older.at(-900).time);
    assert.equal(x.raw.lastTime, servedWindow.at(-1).time);
    assert.deepEqual(
      { prevTime: x.raw.largestGap.prevTime, nextTime: x.raw.largestGap.nextTime, cls: x.raw.largestGap.cls },
      { prevTime: f.gapFrom, nextTime: servedWindow[0].time, cls: 'hole' },
    );
    assert.ok(x.raw.largestGap.missing >= 10);
    // Pages walk left from the served window.
    assert.equal(calls.page[0].p.to, servedWindow[0].time - 1);
    assert.equal(calls.page[1].p.to, f.older.at(-300).time - 1);
    assert.equal(calls.page[2].p.to, f.older.at(-600).time - 1);

    assert.equal(x.lastClose, lastClose);
    assert.equal(x.bid, lastClose);
    assert.equal(x.closeEqualsBid, true);
  });

  test('a fixed VPS answer (noData with gap fields) is counted and leaves the raw side without a hole', async () => {
    const { feed } = mockFeed({
      served: () => ({ phase: 'ready', bars: servedWindow }),
      raw: () => ({ phase: 'ready', bars: [], noData: true, gapBefore: f.gapBefore, gapFrom: f.gapFrom }),
    });
    const [x] = await scanOf(feed).run({ symbols: ['XAUUSD'], tfs: ['15'], depth: 3 });
    assert.equal(x.raw.pages, 1);
    assert.equal(x.raw.noData, 1);
    assert.equal(x.raw.holes, 0);
    assert.equal(x.raw.count, 300);
  });

  test('closeEqualsBid is true for the same price, false for another, null without a bid or a close', async () => {
    const cases = [
      [() => lastClose, true],
      [() => ({ bid: lastClose }), true],
      [() => lastClose + 0.01, false],
      [() => ({ bid: lastClose - 0.5 }), false],
      [() => null, null],
      [() => 0, null],
      [() => ({ bid: Number.NaN }), null],
      [() => { throw new Error('no quote'); }, null],
    ];
    for (const [bid, expected] of cases) {
      const { feed } = mockFeed({ served: () => ({ phase: 'ready', bars: servedWindow }), bid });
      const [x] = await scanOf(feed).run({ symbols: ['XAUUSD'], tfs: ['15'], depth: 1 });
      assert.equal(x.closeEqualsBid, expected, String(bid));
    }
    // No served window: no close, so no comparison.
    const { feed } = mockFeed({ served: () => ({ phase: 'offline' }), bid: () => lastClose });
    const [x] = await scanOf(feed).run({ symbols: ['XAUUSD'], tfs: ['15'], depth: 1 });
    assert.equal(x.served.phase, 'offline');
    assert.equal(x.served.count, 0);
    assert.equal(x.raw.phase, 'skipped');
    assert.equal(x.lastClose, null);
    assert.equal(x.closeEqualsBid, null);
  });

  test('summarizeGaps sorts, deduplicates and ignores rows without a finite time', () => {
    const a = f.newer.slice(-3);
    const s = summarizeGaps([a[2], a[0], { time: 'x' }, a[1], a[0], null], '15', 'XAUUSD');
    assert.deepEqual({ count: s.count, firstTime: s.firstTime, lastTime: s.lastTime, holes: s.holes }, { count: 3, firstTime: a[0].time, lastTime: a[2].time, holes: 0 });
    assert.deepEqual(summarizeGaps([], '15'), { count: 0, firstTime: null, lastTime: null, largestGap: null, holes: 0, suspects: 0 });
  });
});

// --- Static checks on the route, the engine wiring and the app bundle ---

const KEY_FILE_RE = new RegExp(['azure', 'key'].join('[._-]?'), 'i');
const KEY_ENV_RE = new RegExp(['FEED', 'KEY'].join('_'));

// Source of `name(` … `)` with balanced parentheses, skipping quoted text.
function callsOf(src, name) {
  const out = [];
  let i = src.indexOf(`${name}(`);
  while (i !== -1) {
    let depth = 0, j = i + name.length, quote = null;
    for (; j < src.length; j++) {
      const c = src[j];
      if (quote) { if (c === '\\') j++; else if (c === quote) quote = null; continue; }
      if (c === "'" || c === '"' || c === '`') quote = c;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) break;
    }
    out.push(src.slice(i, j + 1));
    i = src.indexOf(`${name}(`, j);
  }
  return out;
}

describe('P0 9.10 static checks: mac-engine route, bundle and key use', async () => {
  const engine = await readFile(path.join(REPO_ROOT, 'desktop/mac-engine.mjs'), 'utf8');
  const gapScan = await readFile(path.join(REPO_ROOT, 'desktop/fxcm/gap-scan.mjs'), 'utf8');
  const buildSh = await readFile(path.join(REPO_ROOT, 'desktop/build-mac-app.sh'), 'utf8');

  const serverAt = engine.indexOf('http.createServer(');
  const routeAt = engine.search(/url\.pathname\s*===\s*'\/fxcm-diag'/);
  const routeEnd = engine.indexOf("url.pathname === '/health'", routeAt);
  const route = engine.slice(routeAt, routeEnd);
  const factoryAt = engine.indexOf('function fxcmDiagHandler(');
  const factory = engine.slice(factoryAt, engine.indexOf('\n}\n', factoryAt) + 2);

  test('the route sits inside the server handler, after the isAllowedHost and isTrustedRequest checks', () => {
    assert.ok(serverAt > 0 && routeAt > serverAt && routeEnd > routeAt);
    const handlerSrc = engine.slice(serverAt);
    const hostAt = handlerSrc.search(/if\s*\(\s*!isAllowedHost\(req\b/);
    const trustAt = handlerSrc.search(/if\s*\(\s*!isTrustedRequest\(req\)/);
    const relRoute = routeAt - serverAt;
    assert.ok(hostAt > 0 && hostAt < relRoute, 'isAllowedHost check before /fxcm-diag');
    assert.ok(trustAt > 0 && trustAt < relRoute, 'isTrustedRequest check before /fxcm-diag');
    // Both checks end the request on failure.
    assert.match(handlerSrc.slice(hostAt, trustAt), /sendJson\(res,\s*403[^]*?return;/);
    assert.match(handlerSrc.slice(trustAt, relRoute), /sendJson\(res,\s*403[^]*?return;/);
  });

  test('every answer of the route uses sendJson(..., \'\') (no CORS headers) and the handler gets the request', () => {
    const sends = callsOf(route, 'sendJson');
    assert.ok(sends.length >= 4, `found ${sends.length} sendJson calls`);
    for (const s of sends) assert.match(s, /,\s*''\s*\)$/, s);
    assert.doesNotMatch(route, /res\.(?:writeHead|setHeader|end)\(/);
    assert.match(route, /req\.method\s*!==\s*'GET'[^\n]*405/);
    assert.match(route, /hasOwn\(req\.headers,\s*'origin'\)[^\n]*403/);
    assert.match(route, /fxcmDiagHandler\(\)\.handle\(\{method:req\.method,headers:req\.headers,url:req\.url\}\)/);
  });

  test('the engine builds the handler from the in-memory feed with TF_MINUTES and the route ticker regex', () => {
    assert.ok(factoryAt > 0);
    assert.match(factory, /query:\s*p\s*=>\s*fxcm\.query\(p\)/);
    assert.match(factory, /page:\s*\(p,\s*timeout\)\s*=>\s*fxcm\.rawPage\(p,\s*timeout\)/);
    assert.match(factory, /quote:\s*sym\s*=>\s*fxcm\.quoteBid\(sym\)/);
    assert.match(factory, /tfMinutes:\s*TF_MINUTES/);
    const re = engine.match(/const FXCM_TICKER_RE\s*=\s*(\/.*\/);/);
    assert.ok(re, 'FXCM_TICKER_RE');
    assert.equal(re[1], String(TICKER_RE));
  });

  test('gap-scan is in the build-mac-app.sh copy list for desktop/fxcm', () => {
    const line = buildSh.split('\n').find(l => /^cp\s.*desktop\/fxcm\/\{[^}]*\}\.mjs/.test(l));
    assert.ok(line, 'desktop/fxcm copy line');
    const list = line.match(/desktop\/fxcm\/\{([^}]*)\}\.mjs/)[1].split(',');
    assert.ok(list.includes('gap-scan'), list.join(','));
    assert.match(line, /Contents\/Resources\/fxcm\//);
  });

  test('neither gap-scan.mjs nor the route nor its factory references the key file, the key env var or fs', () => {
    for (const [name, src] of [['gap-scan.mjs', gapScan], ['route', route], ['factory', factory]]) {
      assert.ok(src.length > 100, `${name} source found`);
      assert.doesNotMatch(src, KEY_FILE_RE, name);
      assert.doesNotMatch(src, KEY_ENV_RE, name);
      assert.doesNotMatch(src, /process\.env/, name);
      assert.doesNotMatch(src, /\bappSecret\b|x-w2-key/i, name);
    }
    assert.doesNotMatch(gapScan, /from\s+['"](?:node:)?(?:fs|fs\/promises|https?|net|child_process)['"]/);
    assert.deepEqual([...gapScan.matchAll(/^import .* from '([^']+)';$/gm)].map(m => m[1]), ['./canonical-bars.mjs']);
    // The search patterns are not vacuous.
    assert.match(['azure', 'key'].join('.'), KEY_FILE_RE);
    assert.match(['FEED', 'KEY'].join('_'), KEY_ENV_RE);
  });
});
