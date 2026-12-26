// Tests for the Mac engine tick stream (desktop/fxcm/tick-stream.mjs, .kiro/specs/fxcm-candle-sync-lag
// design.md §7). The first block holds the focused examples for task 7.2, followed by
// Property 10 (SSE parsing round trip, task 7.4), Property 11 (local snapshots match the
// server `ticks` op, task 7.5) and the stream fallback / credential examples (task 7.6).
//
// No test reads azure.key or opens a network connection: the stream gets a fake `fetchImpl` and a
// fake key, and timers are mocked. Source checks read repository files as text only. Properties
// run with fast-check and numRuns: 200.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import fc from 'fast-check';
import { createSseParser, createTickBuffer, createTickStream } from '../fxcm/tick-stream.mjs';
import { recentCharts } from '../fxcm-feed.mjs';

const T0 = Date.UTC(2026, 11, 22, 18, 22, 0);
const FAKE_KEY = 'c0ffee'.repeat(10) + 'beef';
const frame = tick => `event: tick\ndata: ${JSON.stringify(tick)}\n\n`;
const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
};

describe('tick-stream examples', () => {
  test('parser yields the ticks of a chunked stream and skips comments and other events', () => {
    const a = { ticker: 'XAUUSD', time: T0, bid: 2652.5, ask: 2652.8, seq: 41 };
    const b = { ticker: 'EURUSD', time: T0 + 120, bid: 1.04215, ask: 1.04218, seq: 42, note: 'Zürich €' };
    const text =
      ': connected\n\n' +
      frame(a).replaceAll('\n', '\r\n') +
      ': ping\n\n' +
      'event: status\ndata: {"phase":"ready"}\n\n' +
      'event: tick\nid: 7\ndata: ' + JSON.stringify(b) + '\n\n';

    // String chunks split inside "\r\n", inside the field name and inside the JSON.
    const cuts = [3, 15, 27, text.indexOf('\r\n') + 1, text.indexOf('2652.5') + 3, text.length - 4];
    const parser = createSseParser();
    const got = [];
    let from = 0;
    for (const cut of [...new Set(cuts)].sort((x, y) => x - y)) {
      got.push(...parser.push(text.slice(from, cut)));
      from = cut;
    }
    got.push(...parser.push(text.slice(from)));
    assert.deepEqual(got, [a, b]);

    // The same stream as single bytes, which splits the multi-byte UTF-8 characters.
    const bytes = new TextEncoder().encode(text);
    const byteParser = createSseParser();
    const fromBytes = [];
    for (let i = 0; i < bytes.length; i++) fromBytes.push(...byteParser.push(bytes.subarray(i, i + 1)));
    assert.deepEqual(fromBytes, [a, b]);
  });

  test('buffer snapshot for one wanted ticker follows the server ticks op', () => {
    const buf = createTickBuffer({ ringMax: 240, ringKeep: 180, maxAgeMs: 60_000 });
    const now = T0 + 90_000;
    const ticks = [
      { ticker: 'XAUUSD', time: T0, bid: 2650.1, ask: 2650.4, seq: 100 }, // older than the 60 s cutoff
      { ticker: 'XAUUSD', time: T0 + 40_000, bid: 2650.6, ask: 2650.9, seq: 101 },
      { ticker: 'EURUSD', time: T0 + 41_000, bid: 1.0421, ask: 1.0422, seq: 102 },
      { ticker: 'XAUUSD', time: T0 + 80_000, bid: 2651.2, ask: 2651.5, seq: 103 },
      { ticker: 'EURUSD', time: T0 + 85_000, bid: 1.0423, ask: 1.0424, seq: 104 },
    ];
    for (const t of ticks) assert.ok(buf.push(t));
    assert.equal(buf.push(ticks[2]), null, 'a seq already held is ignored');
    assert.equal(buf.connectSeq, 100);

    assert.deepEqual(buf.snapshot({ wanted: ' xauusd ', since: 99, now }), {
      seq: 104,
      quotes: [ticks[3]],
      ticks: [ticks[1], ticks[3]],
    });
    assert.deepEqual(buf.snapshot({ wanted: 'XAUUSD', since: '101', now }).ticks, [ticks[3]]);
    assert.equal(buf.snapshot({ wanted: 'XAUUSD', since: 98, now }), null, 'since < connectSeq - 1');
    assert.equal(buf.snapshot({ wanted: 'XAUUSD,GBPUSD', since: 103, now }), null, 'GBPUSD has no quote');

    // An HTTPS quote is used only when its response was built at seq >= connectSeq - 1: from a
    // response built at seq 98, GBPUSD may have ticked again at seq 99, which the stream missed.
    const gbp = { ticker: 'GBPUSD', time: T0 + 70_000, bid: 1.2551, ask: 1.2553, seq: 98 };
    buf.seedQuotes([gbp], 98);
    assert.equal(buf.snapshot({ wanted: 'XAUUSD,GBPUSD', since: 103, now }), null, 'seeded before the connection');
    buf.seedQuotes([gbp], 104);
    assert.deepEqual(buf.snapshot({ wanted: 'XAUUSD,GBPUSD', since: 103, now }).quotes.map(q => q.ticker), [
      'XAUUSD',
      'GBPUSD',
    ]);

    // After a reconnect, a seq far below the last one means the server restarted.
    buf.beginConnection();
    assert.ok(buf.push({ ticker: 'XAUUSD', time: T0 + 89_000, bid: 2651.4, ask: 2651.7, seq: 3 }));
    assert.deepEqual({ lastSeq: buf.lastSeq, connectSeq: buf.connectSeq, resets: buf.resets }, {
      lastSeq: 3,
      connectSeq: 3,
      resets: 1,
    });
    assert.equal(buf.snapshot({ wanted: 'EURUSD', since: 3, now }), null, 'restart cleared old quotes');
  });

  test('stream answers while healthy, reconnects 1 s after the body ends and never exposes the key', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    let clock = T0;
    const calls = [];
    const bodies = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      let ctl;
      const body = new ReadableStream({ start: c => void (ctl = c) });
      bodies.push(ctl);
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'text/event-stream' }), body };
    };
    const stream = createTickStream({
      url: 'https://feed.example.test/api/fxcm/stream',
      key: FAKE_KEY,
      fetchImpl,
      now: () => clock,
    });
    try {
      await flush();
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, 'https://feed.example.test/api/fxcm/stream');
      assert.equal(calls[0].init.headers.Authorization, 'Bearer ' + FAKE_KEY);
      assert.equal(calls[0].init.redirect, 'error');

      const a = { ticker: 'XAUUSD', time: T0 - 400, bid: 2652.5, ask: 2652.8, seq: 204 };
      const b = { ticker: 'XAUUSD', time: T0 - 150, bid: 2652.6, ask: 2652.9, seq: 205 };
      const enc = new TextEncoder();
      bodies[0].enqueue(enc.encode(': connected\n\n'));
      const tail = frame(a) + ': ping\n\n' + frame(b);
      bodies[0].enqueue(enc.encode(tail.slice(0, tail.length - 30)));
      bodies[0].enqueue(enc.encode(tail.slice(tail.length - 30)));
      await flush();

      const meta = { phase: 'ready', count: 412 };
      const req = { op: 'ticks', symbol: 'XAUUSD', since: '203' };
      assert.deepEqual(stream.answer(req, meta), { phase: 'ready', count: 412, seq: 205, quotes: [b], ticks: [a, b] });
      assert.equal(stream.answer({ op: 'bars', symbol: 'XAUUSD', tf: '1' }, meta), null);
      assert.equal(stream.answer({ ...req, since: '206' }, meta), null, 'since ahead of the local seq');

      clock += 6_000;
      assert.equal(stream.answer(req, meta), null, 'no tick for 6 s');
      assert.equal(stream.status().healthy, false);

      bodies[0].close();
      await flush();
      const waiting = stream.status();
      assert.equal(waiting.state, 'waiting');
      assert.equal(waiting.retryInMs, 1_000);
      assert.equal(stream.answer(req, meta), null, 'disconnected');

      t.mock.timers.tick(999);
      await flush();
      assert.equal(calls.length, 1);
      t.mock.timers.tick(1);
      await flush();
      assert.equal(calls.length, 2);
      assert.equal(stream.status().state, 'open');

      const shown = JSON.stringify(stream.status());
      assert.ok(!shown.includes(FAKE_KEY) && !shown.includes('feed.example.test'), shown);
      assert.deepEqual(
        { ticks: stream.status().ticks, localAnswers: stream.status().localAnswers, connects: stream.status().connects },
        { ticks: 2, localAnswers: 1, connects: 2 },
      );
    } finally {
      stream.close();
    }
    assert.equal(stream.status().state, 'closed');
  });

  test('failed connects back off 1 s, 2 s, 4 s ... up to 30 s without leaking the key', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      throw new Error('connect failed https://feed.example.test/api/fxcm/stream?k=' + FAKE_KEY);
    };
    const stream = createTickStream({
      url: 'https://feed.example.test/api/fxcm/stream',
      key: FAKE_KEY,
      fetchImpl,
      now: () => T0,
    });
    try {
      const delays = [];
      for (let i = 0; i < 7; i++) {
        await flush();
        const s = stream.status();
        delays.push(s.retryInMs);
        assert.equal(s.lastError, 'network');
        assert.ok(!JSON.stringify(s).includes(FAKE_KEY));
        t.mock.timers.tick(s.retryInMs);
      }
      await flush();
      assert.deepEqual(delays, [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
      assert.equal(calls, 8);
    } finally {
      stream.close();
    }
  });
});

// --- Property 10: SSE parsing round trip ---

const NUM_RUNS = 200;
const ENC = new TextEncoder();
const T_MIN = Date.UTC(2015, 0, 1);
const T_MAX = Date.UTC(2030, 11, 31, 23, 59, 59, 999);
// FXCM symbols, including equity CFDs.
const TICKERS = [
  'XAUUSD', 'XAGUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'USOIL', 'NAS100', 'US30', 'GER30', 'BTCUSD',
  'AAPL.US', 'TSLA.US', 'NVDA.EXT', 'SAP.DE', 'BP.UK',
];

// SSE lines end at CR or LF. JSON.stringify escapes both inside strings, so only raw text placed
// on a line (comments) needs them removed.
const noBreaks = s => s.replace(/[\r\n]/g, '');
// Printable Unicode graphemes: accents, CJK, emoji (4-byte UTF-8 and surrogate pairs).
const textArb = fc.string({ unit: 'grapheme', maxLength: 12 });
const priceArb = fc.oneof(
  fc.integer({ min: 1, max: 30_000_000 }).map(n => n / 100_000), // 5-decimal FX / CFD quote
  fc.integer({ min: 1, max: 999_999_999 }).map(n => n / 1_000),
  fc.double({ min: 1e-9, max: 1e7, noNaN: true }), // full double precision, exponent forms
);
const tickPartsArb = fc.record({
  ticker: fc.constantFrom(...TICKERS),
  time: fc.integer({ min: T_MIN, max: T_MAX }),
  bid: priceArb,
  spreadPoints: fc.integer({ min: 0, max: 5_000 }),
  seqGap: fc.integer({ min: 1, max: 3 }),
  note: fc.option(textArb, { nil: undefined }), // extra JSON field with non-ASCII text
});
const toTick = (p, seq) => {
  const t = { ticker: p.ticker, time: p.time, bid: p.bid, ask: p.bid + p.spreadPoints / 100_000, seq };
  if (p.note !== undefined) t.note = p.note;
  return t;
};

// Lines inside a tick frame that must not change it: comments, id, retry and unknown fields
// (field names are case-sensitive, so `Event` and `Data` are unknown fields).
const innerLineArb = fc.oneof(
  fc.constantFrom(': ping', ':', ': connected', 'retry: 3000', 'retry:15000', 'id:', 'foo: bar', 'foo', 'x:y',
    'Event: other', 'Data: {}'),
  fc.integer({ min: 0, max: 2 ** 31 }).map(n => 'id: ' + n),
  textArb.map(s => ': ' + noBreaks(s)),
);
const layoutArb = fc.record({
  pretty: fc.boolean(), // JSON spread over several `data:` lines, joined with "\n" by the parser
  eventSpace: fc.boolean(), // "event: tick" or "event:tick"
  dataSpace: fc.boolean(), // "data: {...}" or "data:{...}"
  eventAt: fc.nat(), // event line before, between or after the data lines
  extras: fc.array(fc.record({ line: innerLineArb, at: fc.nat() }), { maxLength: 3 }),
});
// Whole blocks between tick frames that yield nothing: comment blocks, other event types, the
// default `message` type, frames without data and `tick` frames whose data is not a JSON object.
const noiseBlockArb = fc.oneof(
  fc.constantFrom(
    [': ping'], [': connected'], [':'], ['id: 7'], ['retry: 3000'], ['foo: bar'], ['event: tick'],
    ['event: status', 'data: {"phase":"ready","count":412}'],
    ['event: tick', 'data: [1,2,3]'], ['event: tick', 'data: null'], ['event: tick', 'data: 42'],
    ['event: tick', 'data: "XAUUSD"'], ['event: tick', 'data: not json'], ['event: tick', 'data: {"ticker":'],
  ),
  textArb.map(s => [': ' + noBreaks(s)]),
  fc
    .tuple(fc.constantFrom('event: other', 'event: ticks', 'event: Tick', 'Event: tick', null), tickPartsArb, fc.nat())
    .map(([ev, p, seq]) => [...(ev ? [ev] : []), 'data: ' + JSON.stringify(toTick(p, seq + 1))]),
);
const chunkingArb = fc.oneof(
  fc.record({ kind: fc.constant('cuts'), cuts: fc.array(fc.nat(), { maxLength: 40, size: 'max' }) }),
  fc.record({ kind: fc.constant('every'), size: fc.integer({ min: 1, max: 8 }) }),
);
const streamArb = fc.record({
  connected: fc.boolean(), // the server's ": connected" greeting
  ticks: fc.array(fc.record({ parts: tickPartsArb, layout: layoutArb }), { maxLength: 50, size: 'max' }),
  firstSeq: fc.integer({ min: 1, max: 2 ** 40 }),
  noise: fc.array(fc.record({ block: noiseBlockArb, at: fc.nat() }), { maxLength: 20 }),
  crlf: fc.array(fc.boolean(), { minLength: 1, maxLength: 64 }), // line ending per line: CRLF or LF
  chunking: chunkingArb,
  byteKind: fc.constantFrom('view', 'buffer', 'arraybuffer'),
});

function tickBlock(tick, l) {
  const json = l.pretty ? JSON.stringify(tick, null, 1) : JSON.stringify(tick);
  const lines = json.split('\n').map(x => 'data:' + (l.dataSpace ? ' ' : '') + x);
  lines.splice(l.eventAt % (lines.length + 1), 0, 'event:' + (l.eventSpace ? ' ' : '') + 'tick');
  for (const e of l.extras) lines.splice(e.at % (lines.length + 1), 0, e.line);
  return lines;
}

// Encodes the stream. `ends[i]` is the char and byte offset just after the blank line that
// completes tick frame i.
function encodeStream(s) {
  const ticks = [];
  let seq = s.firstSeq;
  const blocks = s.ticks.map(({ parts, layout }, i) => {
    if (i) seq += parts.seqGap;
    const tick = toTick(parts, seq);
    ticks.push(tick);
    return { lines: tickBlock(tick, layout), tick: true, pretty: layout.pretty, extras: layout.extras.length };
  });
  for (const n of s.noise) blocks.splice(n.at % (blocks.length + 1), 0, { lines: n.block, tick: false });
  if (s.connected) blocks.unshift({ lines: [': connected'], tick: false });
  let text = '';
  let bytes = 0;
  let line = 0;
  const ends = [];
  for (const b of blocks) {
    for (const l of [...b.lines, '']) {
      const piece = l + (s.crlf[line++ % s.crlf.length] ? '\r\n' : '\n');
      text += piece;
      bytes += ENC.encode(piece).length;
    }
    if (b.tick) ends.push({ char: text.length, byte: bytes });
  }
  return { text, ticks, ends, blocks };
}

function cutPoints(len, c) {
  if (c.kind === 'every') {
    const pts = [];
    for (let p = c.size; p < len; p += c.size) pts.push(p);
    return pts;
  }
  return [...new Set(c.cuts.map(x => x % (len + 1)))].sort((a, b) => a - b);
}

// Pushes the chunks in order. After each chunk, the parser must have yielded exactly the ticks
// whose frames are complete in the text pushed so far; at the end, exactly the encoded ticks.
function runChunks(chunks, ends, expected, where) {
  const parser = createSseParser();
  const got = [];
  let complete = 0;
  for (const { chunk, end } of chunks) {
    const out = parser.push(chunk);
    assert.ok(Array.isArray(out), `${where}: push returns an array`);
    got.push(...out);
    while (complete < ends.length && ends[complete] <= end) complete++;
    assert.equal(got.length, complete, `${where}: ticks yielded once ${end} units are pushed`);
  }
  assert.deepEqual(got, expected, `${where}: yields exactly the encoded ticks in order`);
}

describe('Property 10: SSE parsing round trip', () => {
  // For every list of ticks encoded as SSE frames (`event: tick`, `data: <json>`, blank line),
  // mixed with comment lines and other frames, with `\r\n` or `\n` line endings, and split into
  // arbitrary chunks (strings, or bytes split anywhere including inside multi-byte UTF-8), the
  // stateful parser yields exactly the encoded ticks in order.
  // **Validates: Requirements 2.12**
  test('the parser yields exactly the encoded ticks for any chunking', () => {
    const seen = { cases: 0, ticks: 0, maxTicks: 0, pretty: 0, extras: 0, noise: 0, crlfSplit: 0, utf8Split: 0 };
    fc.assert(
      fc.property(streamArb, s => {
        const { text, ticks, ends, blocks } = encodeStream(s);
        // Compare through JSON so numbers and strings are exactly what JSON.parse produces.
        const expected = JSON.parse(JSON.stringify(ticks));
        const where = `${ticks.length} ticks, ${blocks.length} blocks, ${text.length} chars, ${s.chunking.kind}`;

        const strPts = cutPoints(text.length, s.chunking);
        const strBounds = [0, ...strPts, text.length];
        const strChunks = strBounds.slice(1).map((end, i) => ({ chunk: text.slice(strBounds[i], end), end }));
        runChunks(strChunks, ends.map(e => e.char), expected, `string chunks (${where})`);

        const bytes = ENC.encode(text);
        const bytePts = cutPoints(bytes.length, s.chunking);
        const byteBounds = [0, ...bytePts, bytes.length];
        const asChunk = (a, b) =>
          s.byteKind === 'view'
            ? bytes.subarray(a, b)
            : s.byteKind === 'buffer'
              ? Buffer.from(bytes.subarray(a, b))
              : bytes.slice(a, b).buffer;
        const byteChunks = byteBounds.slice(1).map((end, i) => ({ chunk: asChunk(byteBounds[i], end), end }));
        runChunks(byteChunks, ends.map(e => e.byte), expected, `${s.byteKind} byte chunks (${where})`);

        seen.cases++;
        seen.ticks += ticks.length;
        seen.maxTicks = Math.max(seen.maxTicks, ticks.length);
        for (const b of blocks) {
          if (b.pretty) seen.pretty++;
          if (b.extras) seen.extras++;
          if (!b.tick) seen.noise++;
        }
        if (strPts.some(p => text[p - 1] === '\r' && text[p] === '\n')) seen.crlfSplit++;
        if (bytePts.some(p => p < bytes.length && (bytes[p] & 0xc0) === 0x80)) seen.utf8Split++;
      }),
      { numRuns: NUM_RUNS },
    );
    // The generators exercised every feature the property is about, so it is not vacuous.
    assert.equal(seen.cases, NUM_RUNS);
    assert.ok(seen.maxTicks >= 30, `long tick lists generated (max ${seen.maxTicks})`);
    for (const k of ['ticks', 'pretty', 'extras', 'noise', 'crlfSplit', 'utf8Split']) {
      assert.ok(seen[k] > 0, `coverage ${k}: ${JSON.stringify(seen)}`);
    }
  });

  test('an oversize frame is dropped whole and the next frame still parses', () => {
    const LIMIT = 1 << 20; // createSseParser's default maxBuffer, the one createTickStream uses
    const a = { ticker: 'XAUUSD', time: T0, bid: 2652.5, ask: 2652.8, seq: 1 };
    const big = { ticker: 'XAUUSD', time: T0 + 100, bid: 2652.6, ask: 2652.9, seq: 2 };
    const c = { ticker: 'EURUSD', time: T0 + 200, bid: 1.04215, ask: 1.04218, seq: 3 };
    // Longer than the limit plus one 64 KiB chunk, so in 64 KiB chunks the buffered, unfinished
    // line passes the limit before its line end arrives (the "line that never ends" path), while
    // in one chunk the complete line goes through the data-length check.
    const pad = 'x'.repeat(LIMIT + 96 * 1024);
    const half = 'y'.repeat(LIMIT / 2 + 64);
    const oversize = {
      'one data line over the limit': frame({ ...big, pad }),
      'data lines that add up past the limit':
        `event: tick\ndata: {"ticker":"XAUUSD","seq":2,\ndata: "a":"${half}",\ndata: "b":"${half}"}\n\n`,
      'a complete JSON line followed by an overlong data line': `event: tick\ndata: ${JSON.stringify(big)}\ndata: ${pad}\n\n`,
    };
    for (const [name, middle] of Object.entries(oversize)) {
      const text = frame(a) + middle + frame(c);
      for (const size of [text.length, 64 * 1024]) {
        const parser = createSseParser();
        const got = [];
        for (let i = 0; i < text.length; i += size) got.push(...parser.push(text.slice(i, i + size)));
        assert.deepEqual(got, [a, c], `${name}, ${size === text.length ? 'one chunk' : '64 KiB chunks'}`);
        // The parser keeps working after the dropped frame.
        assert.deepEqual(parser.push(frame({ ...c, seq: 4 })), [{ ...c, seq: 4 }], `${name}: next push`);
      }
    }
  });
});

// --- Property 11: Local tick snapshots match the server ---

// FROZEN reference copy of the server's tick state and `ticks` op from azure-fxcm/server.mjs at
// HEAD b7b90ff (the tick code is unchanged in the v.1.1.1.67 working tree): `normKey` (working
// tree line 54, HEAD 48), `pushTick` (lines 56-76, HEAD 50-70), the `tick` branch of `receive`
// (lines 301-307, HEAD 267-273) and the `ticks` op (lines 448-470, HEAD 401-423). Do not edit it
// to follow later server changes: a server change that breaks this property must be made on both
// sides on purpose. Adaptations are marked `// ref:`. The server clock (`Date.now()`) is injected,
// `lastPushAt` and `db.onTick` are left out because they are not tick state, the SSE write goes to
// one `write(payload)` callback (`streaming` stands in for `sseClients.size`), and the op takes
// `(args, now)` and returns the parsed JSON body instead of calling `res.end`.
function createServerReference(names) {
  const normKey = (s) => String(s || '').replaceAll('/', '').toUpperCase();
  const symbols = new Map(names.map((s) => [normKey(s), { ticker: normKey(s), name: s, digits: 5 }])); // ref: from `symbol` lines
  const quotes = new Map();
  const liveRings = new Map();
  const phase = 'ready'; // ref: set by the ingestor's `ready` line
  let seq = 0;
  let clock = 0; // ref: Date.now()
  let streaming = false; // ref: sseClients.size
  let write = null; // ref: for (const res of sseClients) res.write(payload)

  function pushTick(ticker, time, bid, ask) {
    const prev = quotes.get(ticker);
    if (prev && (time < prev.time || (time === prev.time && bid === prev.bid && ask === prev.ask))) return;
    const tick = { ticker, time, bid, ask, seq: ++seq };
    quotes.set(ticker, tick);
    // ref: lastPushAt = Date.now(); db.onTick(ticker, time, bid);
    let ring = liveRings.get(ticker);
    if (!ring) {
      ring = [];
      liveRings.set(ticker, ring);
    }
    ring.push(tick);
    if (ring.length > 240) ring.splice(0, ring.length - 180);
    if (streaming) {
      const payload = `event: tick\ndata: ${JSON.stringify(tick)}\n\n`;
      write(payload);
    }
  }

  // ref: the `tick` branch of receive(line)
  function receive(line) {
    const [type, s, ...v] = line.trim().split(' ');
    if (type === 'tick') {
      const ticker = normKey(s);
      const [ts, bid, ask] = v.map(Number);
      if (symbols.has(ticker) && ts > 0 && ts <= clock + 5000 && bid > 0 && ask >= bid) {
        pushTick(ticker, ts, bid, ask);
      }
    }
  }

  // ref: `if (args.op === 'ticks') { ... }` in the request handler
  function ticksOp(args, now) {
    const wanted = new Set(String(args.symbol || '').split(',').slice(0, 24).map((x) => x.trim().toUpperCase()).filter(Boolean));
    const since = Math.max(0, Number(args.since) || 0);
    const cutoff = now - 60_000; // ref: Date.now() - 60_000
    const ticks = [];
    for (const t of wanted) {
      const ring = liveRings.get(t);
      if (!ring) continue;
      for (let i = ring.length - 1; i >= 0; i--) {
        const q = ring[i];
        if (q.seq <= since || q.time <= cutoff) break;
        ticks.push(q);
      }
    }
    ticks.sort((a, b) => a.seq - b.seq);
    return JSON.parse(JSON.stringify({ // ref: return res.end(JSON.stringify({ ... }))
      phase,
      count: symbols.size,
      seq,
      quotes: [...wanted].map((t) => quotes.get(t)).filter(Boolean),
      ticks,
    }));
  }

  return {
    receive,
    ticksOp,
    setClock: (t) => void (clock = t),
    // A Mac engine stream connects: every later accepted tick is written to it.
    connect: (fn) => void ((streaming = true), (write = fn)),
    get seq() {
      return seq;
    },
  };
}

// FXCM ForexConnect instrument names as the ingestor prints them (slashes, lower-case equity
// suffixes); the server's normKey turns them into tickers such as XAUUSD, USOIL and AAPL.US.
const P11_NAMES = [
  'XAU/USD', 'EUR/USD', 'GBP/USD', 'USD/JPY', 'XAG/USD', 'AUD/USD', 'USD/CAD', 'USD/CHF', 'EUR/JPY', 'GBP/JPY',
  'USOil', 'UKOil', 'NGAS', 'Copper', 'NAS100', 'SPX500', 'US30', 'GER30', 'UK100', 'JPN225',
  'BTC/USD', 'ETH/USD', 'XRP/USD', 'AAPL.us', 'TSLA.us', 'NVDA.us', 'AMZN.us', 'MSFT.ext', 'SAP.de', 'BP.uk',
];
const P11_UNKNOWN = ['FOO', 'XAU-USD', 'EURUSDX', 'NAS1000'];
const P11_T0 = Date.UTC(2026, 11, 22, 18, 0, 0);
const P11_RING_KEEP = 180; // the server trims a ring to its newest 180 ticks, so it always holds at least those
const p11Key = (s) => String(s || '').replaceAll('/', '').toUpperCase(); // the server's normKey
// The server's `wanted` parsing; `limit` is only widened for the first-24 coverage check.
const p11Wanted = (symbol, limit = 24) =>
  new Set(String(symbol || '').split(',').slice(0, limit).map((x) => x.trim().toUpperCase()).filter(Boolean));
// The request as fxcm-feed's page() encodes it (URLSearchParams) and the server decodes it
// (Object.fromEntries(url.searchParams)).
const p11Args = (symbol, since) =>
  Object.fromEntries(
    new URL('http://localhost/api/fxcm/market?' + new URLSearchParams({ op: 'ticks', symbol, since: String(since) }))
      .searchParams,
  );

// One ingestor line per op: [kind roll, ticker pick, time step, pause roll, bid step, spread, clock lag].
const p11OpArb = fc.tuple(
  fc.integer({ min: 0, max: 99 }), // < 90 tick; 90-93 repeat the ticker's last line; 94-95 older time; 96 too far ahead; 97 unknown symbol; 98-99 ask < bid
  fc.nat({ max: 9_999 }), // % 100 < hotPct: the hot ticker; otherwise ticker floor(pick / 100) % n
  fc.integer({ min: 0, max: 1_000 }), // time step in thousandths of the case pace
  fc.integer({ min: 0, max: 999 }), // < pausePermille: a 20-70 s pause instead
  fc.integer({ min: -40, max: 40 }), // bid step in 0.00001
  fc.integer({ min: 0, max: 30 }), // spread in 0.00001
  fc.integer({ min: 0, max: 300 }), // server clock lag behind the tick time, ms
);
const p11EntryArb = fc.record({
  kind: fc.oneof(
    { weight: 10, arbitrary: fc.constant('known') }, // a ticker the buffer got a tick or seeded quote for
    { weight: 3, arbitrary: fc.constant('any') }, // any catalog ticker, possibly ticked only before the connection
    { weight: 1, arbitrary: fc.constant('unknown') },
    { weight: 1, arbitrary: fc.constant('empty') },
    { weight: 1, arbitrary: fc.constant('name') }, // the ingestor name, e.g. "XAU/USD" (no ticker) or "AAPL.us"
  ),
  idx: fc.nat({ max: 999 }),
  letters: fc.constantFrom('upper', 'lower', 'mixed'),
  left: fc.constantFrom('', '', ' ', '  ', '\t'),
  right: fc.constantFrom('', '', ' ', '\t '),
});
const p11WantedArb = fc.record({
  mode: fc.constantFrom('known', 'mixed'), // 'known': the first 24 entries all name known tickers
  entries: fc.array(p11EntryArb, { maxLength: 30, size: 'max' }),
});
const p11SinceArb = fc.record({
  kind: fc.oneof(
    { weight: 3, arbitrary: fc.constant('connect') }, // connectSeq - 1, the oldest since the buffer can answer
    { weight: 4, arbitrary: fc.constant('between') },
    { weight: 3, arbitrary: fc.constant('last') },
    { weight: 1, arbitrary: fc.constant('ahead') },
    { weight: 1, arbitrary: fc.constant('below') },
    { weight: 1, arbitrary: fc.constant('zero') },
    { weight: 1, arbitrary: fc.constant('junk') },
  ),
  k: fc.nat({ max: 100_000 }),
  asNumber: fc.boolean(),
});
const p11NowArb = fc.record({
  kind: fc.oneof(
    { weight: 4, arbitrary: fc.constant('fresh') },
    { weight: 3, arbitrary: fc.constant('edge') }, // the 60 s cutoff on a tick time, or 1 ms either side
    { weight: 1, arbitrary: fc.constant('late') },
    { weight: 1, arbitrary: fc.constant('any') },
  ),
  k: fc.nat({ max: 100_000 }),
  d: fc.integer({ min: -1, max: 1 }),
  off: fc.integer({ min: 0, max: 150_000 }),
});
const p11QueryArb = fc.record({
  at: fc.oneof({ weight: 1, arbitrary: fc.constant(0) }, { weight: 6, arbitrary: fc.nat() }), // after `at % (post + 1)` stream ops
  wanted: p11WantedArb,
  since: p11SinceArb,
  now: p11NowArb,
});
// An HTTPS `ticks` response, built by the server after `at` ops (before or after the stream
// connects) and seeded into the buffer `delay` ops later, as fxcm-feed's page() does.
const p11SeedArb = fc.record({
  at: fc.nat(),
  delay: fc.nat({ max: 60 }),
  picks: fc.array(fc.nat({ max: 999 }), { minLength: 1, maxLength: 8 }),
});
const p11CaseArb = (withSeeds) =>
  fc.record({
    nSymbols: fc.integer({ min: 1, max: 30 }),
    rotate: fc.nat({ max: P11_NAMES.length - 1 }),
    hotPct: fc.constantFrom(0, 40, 75, 95),
    pace: fc.constantFrom(10, 60, 400), // largest normal time step, ms
    pausePermille: fc.constantFrom(0, 3, 20),
    pre: fc.array(p11OpArb, { maxLength: 200, size: 'max' }), // ticks the server took before the Mac connected
    post: fc.array(p11OpArb, { maxLength: 600, size: 'max' }), // ticks on the one stream connection
    queries: fc.array(p11QueryArb, { minLength: 1, maxLength: 5 }),
    seeds: withSeeds ? fc.array(p11SeedArb, { minLength: 1, maxLength: 5 }) : fc.constant([]),
  });

const p11Summary = (s) =>
  `seq ${s.seq}, quotes [${s.quotes.map((q) => `${q.ticker}@${q.seq}`).join(' ')}], ${s.ticks.length} ticks` +
  (s.ticks.length ? ` (seq ${s.ticks[0].seq}..${s.ticks.at(-1).seq})` : '');

// Replays one case: the server takes `pre` ingestor lines, the Mac engine connects (the buffer gets
// every later accepted tick through the real SSE payload and parser), and between ops the engine
// may seed HTTPS quotes and the WebView may poll. Each poll compares the local snapshot with the
// server's `ticks` op at the same moment.
function runP11Case(c, stats) {
  const names = [...P11_NAMES.slice(c.rotate), ...P11_NAMES.slice(0, c.rotate)].slice(0, c.nSymbols);
  const tickers = names.map(p11Key);
  const server = createServerReference(names);
  const buf = createTickBuffer({ ringMax: 240, ringKeep: 180, maxAgeMs: 60_000 });
  const parser = createSseParser();
  const forwarded = []; // ticks the stream delivered, in order
  const forwardedTickers = new Set();
  const known = []; // tickers the buffer got a tick or a seeded quote for, first-seen order
  const addKnown = (t) => void (known.includes(t) || known.push(t));
  const applied = []; // HTTPS responses seeded into the buffer
  const pending = [];
  const times = []; // accepted tick times, for cutoff edges
  const state = tickers.map((_, i) => ({ price: 1_000_000 + i * 3_700_000, line: null, time: null }));
  const ops = [...c.pre, ...c.post];
  const connectAt = c.pre.length;
  const queries = c.queries.map((q) => ({ ...q, pos: connectAt + (q.at % (c.post.length + 1)) }));
  const seeds = c.seeds.map((s) => {
    const at = s.at % (ops.length + 1);
    return { ...s, computeAt: at, applyAt: Math.min(ops.length, at + s.delay) };
  });
  let time = P11_T0;
  let clock = P11_T0;

  function step([kindRoll, pick, dtRaw, pauseRoll, dBid, spread, lag]) {
    time += pauseRoll < c.pausePermille ? 20_000 + dtRaw * 50 : Math.round((dtRaw * c.pace) / 1_000);
    clock = time + lag;
    server.setClock(clock);
    const i = pick % 100 < c.hotPct ? 0 : Math.floor(pick / 100) % names.length;
    const s = state[i];
    let line;
    if (kindRoll >= 90 && kindRoll < 94 && s.line) {
      line = s.line; // an exact repeat, which the server drops
    } else {
      s.price = Math.max(1, s.price + dBid);
      const bid = s.price / 100_000;
      let ask = (s.price + spread) / 100_000;
      let ts = time;
      let name = names[i];
      if (kindRoll >= 94 && kindRoll < 96 && s.time !== null) ts = s.time - 1 - (dtRaw % 1_000);
      else if (kindRoll === 96) ts = clock + 5_001 + dtRaw;
      else if (kindRoll === 97) name = 'FOO/BAR';
      else if (kindRoll >= 98) ask = (s.price - 1) / 100_000;
      line = `tick ${name} ${ts} ${bid} ${ask}`;
    }
    const before = server.seq;
    server.receive(line);
    if (server.seq !== before) {
      s.line = line;
      s.time = Number(line.split(' ')[2]);
      times.push(s.time);
    }
  }

  function resolveWanted(w) {
    return w.entries
      .map((e, i) => {
        const kind = w.mode === 'known' && i < 24 ? 'known' : e.kind;
        let s = '';
        if (kind === 'known') s = known.length ? known[e.idx % known.length] : tickers[e.idx % tickers.length];
        else if (kind === 'any') s = tickers[e.idx % tickers.length];
        else if (kind === 'name') s = names[e.idx % names.length];
        else if (kind === 'unknown') s = P11_UNKNOWN[e.idx % P11_UNKNOWN.length];
        if (e.letters === 'lower') s = s.toLowerCase();
        else if (e.letters === 'mixed') s = [...s].map((ch, j) => (j % 2 ? ch.toLowerCase() : ch)).join('');
        return e.left + s + e.right;
      })
      .join(',');
  }

  function resolveSince(s, C, L) {
    let v;
    if (s.kind === 'connect') v = C - 1;
    else if (s.kind === 'between') v = C - 1 + (s.k % (L - C + 2));
    else if (s.kind === 'last') v = L;
    else if (s.kind === 'ahead') v = L + 1 + (s.k % 5);
    else if (s.kind === 'below') v = Math.max(0, C - 2 - (s.k % Math.max(1, C - 1)));
    else if (s.kind === 'zero') v = 0;
    else return ['', 'abc', '-5', ' ', 'NaN', '1e999'][s.k % 6];
    return s.asNumber ? v : String(v);
  }

  function resolveNow(n) {
    if (n.kind === 'fresh') return clock + (n.off % 3_000);
    if (n.kind === 'edge') {
      if (!times.length) return clock + n.d;
      return times[times.length - 1 - (n.k % Math.min(times.length, 300))] + 60_000 + n.d;
    }
    if (n.kind === 'late') return clock + 60_000 + (n.off % 60_000);
    return clock - 60_000 + n.off;
  }

  // The buffer holds a provably current quote for `t` when `t` ticked on this connection, or when
  // an HTTPS response built at server seq >= connectSeq - 1 carried it (every later tick of `t`
  // then reached the stream). A response built earlier may predate a tick the stream never saw.
  const isCurrent = (t, C) => forwardedTickers.has(t) || applied.some((r) => r.seq >= C - 1 && r.quotes.some((q) => q.ticker === t));

  function checkQuery(q, pos) {
    const C = forwarded.length ? forwarded[0].seq : server.seq + 1;
    const L = forwarded.length ? forwarded.at(-1).seq : server.seq;
    const since = resolveSince(q.since, C, L);
    const now = resolveNow(q.now);
    const wanted = resolveWanted(q.wanted);
    const local = buf.snapshot({ wanted, since, now });
    const ref = server.ticksOp(p11Args(wanted, since), now);
    const where =
      `poll after ${pos - connectAt} stream ops: wanted=${JSON.stringify(wanted)} since=${JSON.stringify(since)} ` +
      `now=T0+${now - P11_T0} connectSeq=${C} lastSeq=${L}`;

    // The local answer, when there is one, is the server's `ticks` body without `phase` and
    // `count` (answer() copies those from the latest HTTPS response).
    if (local !== null) {
      const expected = { seq: ref.seq, quotes: ref.quotes, ticks: ref.ticks };
      if (!isDeepStrictEqual(local, expected)) {
        assert.fail(`local snapshot differs from the server (${where}): local ${p11Summary(local)}; server ${p11Summary(expected)}`);
      }
    }

    // The buffer answers null exactly when it cannot prove it holds what the server would return.
    // The server itself still answers in these cases (a wanted ticker without a quote is left out
    // of `quotes`); the engine then polls it over HTTPS and gets that body.
    const from = Math.max(0, Number(since) || 0);
    const want = p11Wanted(wanted);
    const cutoff = now - 60_000;
    const reasons = [];
    if (!forwarded.length) reasons.push('no tick on this connection yet');
    else {
      if (from < C - 1) reasons.push(`since ${from} < connectSeq - 1`);
      for (const t of want) {
        if (!isCurrent(t, C)) reasons.push(`no current quote for ${t}`);
        // The server keeps at least the newest 180 ticks of a ticker, but how many more depends on
        // ticks from before the connection, so 180 or more matching ticks cannot be answered.
        const recent = forwarded.filter((x) => x.ticker === t && x.seq > from && x.time > cutoff).length;
        if (recent >= P11_RING_KEEP) reasons.push(`${recent} ticks of ${t} after since`);
      }
    }
    assert.equal(
      local === null,
      reasons.length > 0,
      `${where}: local ${local === null ? 'null' : 'answered'}, expected ${reasons.length ? 'null (' + reasons.join('; ') + ')' : 'an answer'}`,
    );

    stats.queries++;
    if (local === null) {
      if (!forwarded.length) stats.nullNoTick++;
      else if (from < C - 1) stats.nullGap++;
      else if (reasons.some((r) => r.startsWith('no current quote'))) {
        stats.nullQuote++;
        if ([...want].some((t) => !isCurrent(t, C) && applied.some((r) => r.quotes.some((x) => x.ticker === t)))) stats.staleSeed++;
      } else stats.nullRing++;
      return;
    }
    stats.answered++;
    if (local.ticks.length) stats.withTicks++;
    if (local.ticks.length && C > 1 && from === C - 1) stats.preHistory++;
    const wantedTicks = forwarded.filter((x) => want.has(x.ticker) && x.seq > from);
    if (wantedTicks.some((x) => x.time <= cutoff)) stats.cutoffCut++;
    if (wantedTicks.some((x) => x.time === cutoff)) stats.edgeHit++;
    if ([...p11Wanted(wanted, Infinity)].some((t) => !want.has(t) && !isCurrent(t, C))) stats.first24++;
    const listed = String(wanted).split(',').slice(0, 24).map((x) => x.trim()).filter(Boolean);
    if (listed.length > want.size) stats.dupes++;
    if ([...want].some((t) => !forwardedTickers.has(t))) stats.seededAnswer++;
  }

  for (let pos = 0; pos <= ops.length; pos++) {
    if (pos === connectAt) {
      buf.beginConnection();
      server.connect((payload) => {
        for (const t of parser.push(payload)) {
          assert.ok(buf.push(t), `the buffer accepts streamed tick seq ${t.seq}`);
          forwarded.push(t);
          forwardedTickers.add(t.ticker);
          addKnown(t.ticker);
        }
      });
    }
    for (const s of seeds) {
      if (s.computeAt !== pos) continue;
      const symbol = s.picks.map((i) => tickers[i % tickers.length]).join(',');
      pending.push({ applyAt: s.applyAt, resp: server.ticksOp(p11Args(symbol, 0), clock) });
    }
    for (let i = 0; i < pending.length; ) {
      if (pending[i].applyAt !== pos) {
        i++;
        continue;
      }
      const { resp } = pending.splice(i, 1)[0];
      // fxcm-feed's page(): seed with the quotes of a ready `ticks` response and the server seq
      // the response was built at.
      buf.seedQuotes(resp.quotes, resp.seq);
      applied.push(resp);
      for (const x of resp.quotes) addKnown(x.ticker);
    }
    for (const q of queries) if (q.pos === pos) checkQuery(q, pos);
    if (pos < ops.length) step(ops[pos]);
  }
  stats.cases++;
  const perTicker = new Map();
  for (const t of forwarded) perTicker.set(t.ticker, (perTicker.get(t.ticker) || 0) + 1);
  if ([...perTicker.values()].some((n) => n > 240)) stats.trimmed++;
  stats.maxForwarded = Math.max(stats.maxForwarded, forwarded.length);
}

describe('Property 11: Local tick snapshots match the server', () => {
  // For every tick sequence with increasing seq, every wanted set, every since >= connectSeq - 1
  // and every now, the local buffer snapshot equals a reference model of the server `ticks` op
  // (per-ticker ring of 240 trimmed to 180, 60 s cutoff, seq > since, sorted by seq, latest quote
  // per wanted ticker). The server here holds ticks from before the connection too, and on one
  // connection the stream carries every later accepted tick with consecutive seqs (pushTick writes
  // each one to every SSE client). Where the buffer cannot prove the server's answer it returns
  // null, and the null cases are checked to be exactly those.
  // **Validates: Requirements 2.12, 3.9**
  const newStats = () => ({
    cases: 0, queries: 0, answered: 0, withTicks: 0, preHistory: 0, cutoffCut: 0, edgeHit: 0, first24: 0,
    dupes: 0, seededAnswer: 0, nullNoTick: 0, nullGap: 0, nullQuote: 0, nullRing: 0, staleSeed: 0, trimmed: 0,
    maxForwarded: 0,
  });

  // A case replays up to 800 ingestor lines, so shrinking a failure can run for many minutes. After
  // P11_TIME_LIMIT_MS fast-check skips the remaining shrink steps (or runs, which then fail the
  // `cases === NUM_RUNS` check) and reports the counterexample reached so far.
  const P11_TIME_LIMIT_MS = 30_000;

  // A pinned case for the two rarest branches of the stream-only run. Random cases reach the
  // ring-limit null (180 or more matching ticks of a ticker after `since`, nullRing) in about
  // 96% of 200-run seeds and a tick exactly on the 60 s cutoff (edgeHit) in nearly all, so the
  // coverage check failed now and then. fast-check runs `examples` first and counts them in
  // numRuns, so 199 random cases still run and every assertion is unchanged.
  // One hot ticker (XAU/USD) takes 260 accepted ticks 5 ms apart on the connection (seq 1..260):
  //   - since connectSeq - 1 = 0, now fresh: 260 matching ticks, so the buffer answers null (nullRing);
  //   - since 160, now = tick 210's time + 60 s: answered with 50 ticks and tick 210 on the cutoff (edgeHit).
  const P11_KNOWN_FIRST = { mode: 'known', entries: [{ kind: 'known', idx: 0, letters: 'upper', left: '', right: '' }] };
  const P11_PINNED_RING_CASE = {
    nSymbols: 1,
    rotate: 0,
    hotPct: 95,
    pace: 10,
    pausePermille: 0,
    pre: [],
    post: Array.from({ length: 260 }, () => [0, 0, 500, 999, 1, 5, 0]),
    queries: [
      { at: 260, wanted: P11_KNOWN_FIRST, since: { kind: 'connect', k: 0, asNumber: true }, now: { kind: 'fresh', k: 0, d: 0, off: 0 } },
      { at: 260, wanted: P11_KNOWN_FIRST, since: { kind: 'between', k: 160, asNumber: true }, now: { kind: 'edge', k: 50, d: 0, off: 0 } },
    ],
    seeds: [],
  };

  test('stream ticks only: snapshots equal the server ticks op', () => {
    const stats = newStats();
    fc.assert(
      fc.property(p11CaseArb(false), (c) => runP11Case(c, stats)),
      { numRuns: NUM_RUNS, skipAllAfterTimeLimit: P11_TIME_LIMIT_MS, examples: [[P11_PINNED_RING_CASE]] },
    );
    assert.equal(stats.cases, NUM_RUNS);
    assert.ok(stats.maxForwarded >= 400, `long streams generated: ${JSON.stringify(stats)}`);
    for (const k of ['answered', 'withTicks', 'preHistory', 'cutoffCut', 'edgeHit', 'first24', 'dupes', 'nullNoTick',
      'nullGap', 'nullQuote', 'nullRing', 'trimmed']) {
      assert.ok(stats[k] > 0, `coverage ${k}: ${JSON.stringify(stats)}`);
    }
  });

  test('with HTTPS quotes seeded before or after the connection: snapshots equal the server ticks op', () => {
    const stats = newStats();
    fc.assert(
      fc.property(p11CaseArb(true), (c) => runP11Case(c, stats)),
      { numRuns: NUM_RUNS, skipAllAfterTimeLimit: P11_TIME_LIMIT_MS },
    );
    assert.equal(stats.cases, NUM_RUNS);
    for (const k of ['answered', 'withTicks', 'seededAnswer', 'nullQuote', 'staleSeed']) {
      assert.ok(stats[k] > 0, `coverage ${k}: ${JSON.stringify(stats)}`);
    }
  });
});

// --- Stream fallback and credentials (task 7.6) ---

const FB_STREAM_HOST = 'feed.example.test';
const FB_STREAM_URL = `https://${FB_STREAM_HOST}/api/fxcm/stream`;
const FB_BODY_FIELDS = ['phase:string', 'count:number', 'seq:number', 'quotes:array', 'ticks:array'];
const FB_TICK_FIELDS = ['ticker:string', 'time:number', 'bid:number', 'ask:number', 'seq:number'];
const fbType = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
// Keys in order with their value types, e.g. ['phase:string', 'count:number', ...].
const fbFields = (o) => Object.keys(o).map((k) => `${k}:${fbType(o[k])}`);
const FB_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const fbRead = (rel) => readFileSync(join(FB_ROOT, rel), 'utf8');

// Contiguous official 1m bars (volume > 0) ending at `to`, for the bars probe below.
function fbMinuteBars(to, n = 300) {
  const end = Math.floor(to / 60_000) * 60_000;
  const bars = [];
  let close = 2648;
  for (let i = 0; i < n; i++) {
    const open = close;
    close = Math.round((open + (i % 7 < 4 ? 0.12 : -0.09)) * 100) / 100;
    bars.push({
      time: end - (n - 1 - i) * 60_000,
      open,
      high: Math.max(open, close) + 0.05,
      low: Math.min(open, close) - 0.05,
      close,
      volume: 40 + (i % 13),
    });
  }
  return bars;
}

// One Mac engine against the server reference from Property 11. The server writes every accepted
// tick to the open SSE body of a real createTickStream (fake fetchImpl, no network), and the fake
// HTTPS `page` answers `ticks` with the server's `ticks` op at the same moment. `page` and
// `localTicks` repeat createFeed's wiring (checked against fxcm-feed.mjs in a source test below):
// a ready `ticks` response sets `tickMeta` and seeds its quotes; `localTicks` asks the stream with
// that meta. createFeed itself is not used because it reads azure.key.
function createFallbackRig({ key = FAKE_KEY } = {}) {
  const enc = new TextEncoder();
  const server = createServerReference(['XAU/USD', 'EUR/USD', 'GBP/USD']);
  const rig = { clock: T0, key, stream: null, ticksCalls: [], barsCalls: 0, lastHttps: null, fetchCalls: [], onTicks: [] };
  rig.nextFetch = null; // optional one-shot replacement for the next connect
  server.setClock(rig.clock);
  let socket = null; // controller of the open SSE body
  let held = null; // payloads the stalled connection has not delivered yet
  server.connect((payload) => {
    if (held) held.push(payload);
    else socket?.enqueue(enc.encode(payload));
  });

  rig.advance = (ms) => {
    rig.clock += ms;
    server.setClock(rig.clock);
  };
  rig.tick = (name, bid) => {
    const before = server.seq;
    server.receive(`tick ${name} ${rig.clock} ${bid} ${bid + 0.0003}`);
    assert.equal(server.seq, before + 1, `the server accepts the ${name} tick`);
    return server.seq;
  };
  rig.ping = () => socket?.enqueue(enc.encode(': ping\n\n'));
  rig.stall = () => void (held ??= []);
  rig.resume = () => {
    const payloads = held || [];
    held = null;
    for (const x of payloads) socket?.enqueue(enc.encode(x));
  };
  rig.drop = (mode) => {
    const s = socket;
    socket = null;
    held = null;
    if (mode === 'errors') s.error(new Error(`socket reset ${FB_STREAM_URL} Bearer ${key}`));
    else s.close();
  };
  rig.serverTicks = (p) => server.ticksOp(p11Args(p.symbol, p.since), rig.clock);

  const fetchImpl = async (url, init) => {
    rig.fetchCalls.push({ url, init });
    if (rig.nextFetch) {
      const next = rig.nextFetch;
      rig.nextFetch = null;
      return next(url, init);
    }
    let ctl;
    const body = new ReadableStream({ start: (c) => void (ctl = c) });
    socket = ctl;
    return { ok: true, status: 200, headers: new Headers({ 'content-type': 'text/event-stream' }), body };
  };
  rig.start = () => {
    rig.stream = createTickStream({ url: FB_STREAM_URL, key, fetchImpl, now: () => rig.clock, onTick: (t) => rig.onTicks.push(t) });
  };

  let tickMeta = null;
  rig.page = async (p) => {
    if (p.op === 'ticks') {
      rig.ticksCalls.push({ ...p });
      const d = rig.serverTicks(p);
      if (rig.stream) {
        tickMeta = { phase: d?.phase, count: d?.count };
        if (d?.phase === 'ready') rig.stream.seedQuotes(d.quotes, d.seq);
      }
      rig.lastHttps = structuredClone(d);
      return d;
    }
    if (p.op === 'bars') {
      rig.barsCalls++;
      return { phase: 'ready', bars: fbMinuteBars(Number(p.to)) };
    }
    return { phase: 'invalid' };
  };
  rig.localTicks = (p) => (rig.stream ? rig.stream.answer(p, tickMeta) : null);
  rig.charts = recentCharts(rig.page, () => rig.clock, true, null, null, rig.localTicks);
  rig.close = () => {
    rig.charts.close();
    rig.stream?.close();
  };
  return rig;
}

// Connects the stream, makes the first poll (HTTPS, because no server meta is held yet) and a
// second poll that the stream answers. Returns that local answer.
async function fbWarmUp(rig) {
  rig.start();
  await flush();
  assert.equal(rig.stream.status().state, 'open');
  rig.tick('XAU/USD', 2650.1);
  rig.tick('EUR/USD', 1.0421);
  rig.advance(150);
  rig.tick('XAU/USD', 2650.2);
  await flush();
  const first = await rig.charts.query({ op: 'ticks', symbol: 'XAUUSD', since: '0' });
  assert.equal(rig.ticksCalls.length, 1, 'the first poll uses HTTPS');
  assert.equal(rig.stream.status().lastFallback, 'meta');
  assert.deepStrictEqual(first, rig.lastHttps);

  rig.advance(250);
  rig.tick('XAU/USD', 2650.35);
  await flush();
  const p = { op: 'ticks', symbol: 'XAUUSD', since: String(first.seq) };
  const expected = rig.serverTicks(p);
  const local = await rig.charts.query(p);
  assert.equal(rig.ticksCalls.length, 1, 'the second poll is answered from the local buffer');
  assert.deepStrictEqual(local, expected, 'the local answer equals the server ticks body');
  assert.deepEqual(fbFields(local), FB_BODY_FIELDS);
  assert.ok(local.ticks.length > 0);
  for (const x of [...local.quotes, ...local.ticks]) assert.deepEqual(fbFields(x), FB_TICK_FIELDS);
  return local;
}

// Polls `p` through a new recentCharts instance and reports whether the poll marked `symbol` in
// recentCharts' internal `fresh` map. `fresh` is not exported, so it is observed through the bars
// cache it controls: a historical page whose last bar is over 1 h old is kept 30 s while the
// symbol is quiet, but only 2.5 s after a ticks poll returned a quote for it newer than 60 s.
async function fbPollAndProbe(rig, p, symbol = 'XAUUSD') {
  const charts = recentCharts(rig.page, () => rig.clock, true, null, null, rig.localTicks);
  try {
    const bars = { op: 'bars', symbol, tf: '1', to: rig.clock - 2 * 3_600_000, limit: 120 };
    const loaded = await charts.query(bars);
    assert.equal(loaded.phase, 'ready');
    assert.equal(loaded.bars.length, 120, 'the probe page loads');
    const before = rig.barsCalls;
    const res = await charts.query(p);
    rig.advance(3_000);
    await charts.query(bars);
    return { res, marked: rig.barsCalls > before };
  } finally {
    charts.close();
  }
}

function fbAssertSameShape(res, local, where) {
  assert.deepEqual(fbFields(res), fbFields(local), `${where}: same keys and types as the local answer`);
  assert.ok(res.quotes.length > 0, `${where}: the body has quotes`);
  for (const x of [...res.quotes, ...res.ticks]) {
    assert.deepEqual(fbFields(x), fbFields(local.quotes[0]), `${where}: quote and tick fields`);
  }
}

// One poll that the stream must refuse for `reason`: exactly one HTTPS request with the poll's
// params, the caller gets that body unchanged, and `fresh` is marked as on the local path.
async function fbExpectHttps(rig, p, local, reason, where) {
  const calls = rig.ticksCalls.length;
  const fallbacks = rig.stream.status().fallbacks;
  const { res, marked } = await fbPollAndProbe(rig, p);
  assert.equal(rig.ticksCalls.length, calls + 1, `${where}: one HTTPS ticks request`);
  assert.deepEqual(rig.ticksCalls.at(-1), p, `${where}: the HTTPS request has the poll params`);
  const s = rig.stream.status();
  assert.deepEqual({ fallbacks: s.fallbacks, lastFallback: s.lastFallback }, { fallbacks: fallbacks + 1, lastFallback: reason }, where);
  assert.deepStrictEqual(res, rig.lastHttps, `${where}: the caller gets the HTTPS body`);
  fbAssertSameShape(res, local, where);
  assert.equal(marked, true, `${where}: fresh is marked`);
  return res;
}

// Files under `rel` whose names match `keep`, skipping node_modules and the `skip` directories.
function fbWalk(rel, keep, skip = new Set()) {
  const out = [];
  for (const ent of readdirSync(join(FB_ROOT, rel), { withFileTypes: true })) {
    const child = `${rel}/${ent.name}`;
    if (ent.isDirectory()) {
      if (ent.name !== 'node_modules' && !skip.has(child)) out.push(...fbWalk(child, keep, skip));
    } else if (keep.test(ent.name)) {
      out.push(child);
    }
  }
  return out.sort();
}
const fbCount = (src, re) => [...src.matchAll(re)].length;

describe('stream fallback and credentials', () => {
  test('healthy stream: polls are answered locally and mark fresh like HTTPS answers', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const rig = createFallbackRig();
    try {
      const local = await fbWarmUp(rig);
      rig.advance(200);
      rig.tick('XAU/USD', 2650.4);
      await flush();
      const p = { op: 'ticks', symbol: 'XAUUSD', since: String(local.seq) };
      const expected = rig.serverTicks(p);
      const { res, marked } = await fbPollAndProbe(rig, p);
      assert.equal(rig.ticksCalls.length, 1, 'no HTTPS request');
      assert.deepStrictEqual(res, expected);
      assert.equal(marked, true, 'a local answer marks fresh');

      // Control: a poll that returns no XAUUSD quote leaves XAUUSD unmarked, so the probe can tell.
      rig.tick('EUR/USD', 1.0422);
      await flush();
      const control = await fbPollAndProbe(rig, { op: 'ticks', symbol: 'EURUSD', since: String(res.seq) });
      assert.deepEqual(control.res.quotes.map((q) => q.ticker), ['EURUSD']);
      assert.equal(control.marked, false);
    } finally {
      rig.close();
    }
  });

  test('silent stream: no tick for 6 s falls back to HTTPS, with or without pings', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const rig = createFallbackRig();
    try {
      const local = await fbWarmUp(rig);
      // The connection stalls: the server takes a tick that the Mac has not received yet.
      rig.stall();
      rig.advance(1_000);
      rig.tick('XAU/USD', 2650.6);
      rig.advance(5_000);
      const s = rig.stream.status();
      assert.deepEqual({ state: s.state, healthy: s.healthy }, { state: 'open', healthy: false });
      assert.ok(s.lastTickAgeMs >= 6_000 && s.lastEventAgeMs < 20_000, JSON.stringify(s));
      const p = { op: 'ticks', symbol: 'XAUUSD', since: String(local.seq) };
      const res = await fbExpectHttps(rig, p, local, 'unhealthy', 'stalled for 6 s');
      assert.ok(res.ticks.length > 0 && res.seq > rig.stream.status().lastSeq, 'HTTPS has the tick the stream has not delivered');

      // The stalled tick arrives: the stream answers again.
      rig.resume();
      await flush();
      const p2 = { ...p, since: String(res.seq) };
      const expected = rig.serverTicks(p2);
      const back = await rig.charts.query(p2);
      assert.equal(rig.ticksCalls.length, 2, 'answered locally after the stall');
      assert.deepStrictEqual(back, expected);

      // Market quiet: pings keep the connection alive, but no tick arrives for 6 s.
      for (let i = 0; i < 6; i++) {
        rig.advance(1_000);
        rig.ping();
        await flush();
      }
      const quiet = rig.stream.status();
      assert.ok(quiet.connected && quiet.lastEventAgeMs < 1_000 && quiet.lastTickAgeMs >= 6_000, JSON.stringify(quiet));
      await fbExpectHttps(rig, { ...p, since: String(back.seq) }, local, 'unhealthy', 'pings only for 6 s');
    } finally {
      rig.close();
    }
  });

  for (const mode of ['ends', 'errors']) {
    test(`disconnect (the body ${mode}): HTTPS until the new connection delivers a tick`, async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
      const rig = createFallbackRig();
      try {
        const local = await fbWarmUp(rig);
        rig.drop(mode);
        await flush();
        const s = rig.stream.status();
        assert.deepEqual(
          { state: s.state, lastError: s.lastError, retryInMs: s.retryInMs },
          { state: 'waiting', lastError: mode === 'ends' ? 'ended' : 'network', retryInMs: 1_000 },
        );
        // The server keeps ticking; nothing reaches the Mac.
        rig.advance(300);
        rig.tick('XAU/USD', 2650.7);
        const p = { op: 'ticks', symbol: 'XAUUSD', since: String(local.seq) };
        const res = await fbExpectHttps(rig, p, local, 'unhealthy', 'disconnected');

        rig.tick('XAU/USD', 2650.75);
        t.mock.timers.tick(1_000);
        await flush();
        assert.equal(rig.stream.status().state, 'open');
        assert.equal(rig.fetchCalls.length, 2);
        const p2 = { ...p, since: String(res.seq) };
        const res2 = await fbExpectHttps(rig, p2, local, 'unhealthy', 'reconnected, no tick yet');

        // The first tick on the new connection. Ticks were missed, so connectSeq moves to it and
        // the stream answers from connectSeq - 1 on.
        rig.tick('XAU/USD', 2650.8);
        await flush();
        const after = rig.stream.status();
        assert.equal(after.connectSeq, after.lastSeq);
        const p3 = { ...p, since: String(res2.seq) };
        const expected = rig.serverTicks(p3);
        const calls = rig.ticksCalls.length;
        assert.deepStrictEqual(await rig.charts.query(p3), expected);
        assert.equal(rig.ticksCalls.length, calls, 'answered locally after the reconnect');
      } finally {
        rig.close();
      }
    });
  }

  test('missing quote: a wanted ticker without a current local quote falls back to HTTPS', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const rig = createFallbackRig();
    try {
      rig.tick('GBP/USD', 1.2551); // seq 1, before the Mac connects: the buffer never sees it
      const local = await fbWarmUp(rig);
      rig.advance(200);
      rig.tick('XAU/USD', 2650.5);
      await flush();
      const p = { op: 'ticks', symbol: 'XAUUSD,GBPUSD', since: String(local.seq) };
      const res = await fbExpectHttps(rig, p, local, 'incomplete', 'GBPUSD has no local quote');
      assert.deepEqual(res.quotes.map((q) => q.ticker), ['XAUUSD', 'GBPUSD']);
      assert.ok(res.ticks.length > 0);

      // That HTTPS body seeded GBPUSD as current through its seq, so the next poll is local.
      rig.tick('XAU/USD', 2650.55);
      await flush();
      const p2 = { ...p, since: String(res.seq) };
      const expected = rig.serverTicks(p2);
      const calls = rig.ticksCalls.length;
      assert.deepStrictEqual(await rig.charts.query(p2), expected);
      assert.equal(rig.ticksCalls.length, calls, 'answered locally once the quote is seeded');
    } finally {
      rig.close();
    }
  });

  test('since < connectSeq - 1 falls back to HTTPS, which returns the ticks before the connection', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const rig = createFallbackRig();
    try {
      rig.tick('XAU/USD', 2649.9); // seq 1-3 reach the server before the Mac connects
      rig.tick('EUR/USD', 1.042);
      rig.tick('XAU/USD', 2650.0);
      const local = await fbWarmUp(rig);
      assert.equal(rig.stream.status().connectSeq, 4);
      rig.advance(200);
      rig.tick('XAU/USD', 2650.45);
      await flush();
      const p = { op: 'ticks', symbol: 'XAUUSD', since: '1' };
      const res = await fbExpectHttps(rig, p, local, 'gap', 'since 1 < connectSeq - 1');
      assert.ok(res.ticks.some((x) => x.seq === 3), 'the HTTPS body has seq 3, which the stream never carried');

      // connectSeq - 1 is the oldest since the stream answers.
      const p2 = { ...p, since: '3' };
      const expected = rig.serverTicks(p2);
      const calls = rig.ticksCalls.length;
      assert.deepStrictEqual(await rig.charts.query(p2), expected);
      assert.equal(rig.ticksCalls.length, calls);
    } finally {
      rig.close();
    }
  });

  test('status, local answers and tick callbacks never contain the key, after traffic, errors and close', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const CANARY = 'test-key-canary-4b1d9e7f20c6';
    const rig = createFallbackRig({ key: CANARY });
    const checked = [];
    const noSecret = (label, value) => {
      const text = JSON.stringify(value) ?? String(value);
      assert.ok(!text.includes(CANARY), `${label} contains the key`);
      assert.ok(!text.includes(FB_STREAM_HOST), `${label} contains the stream host`);
      checked.push(label);
    };
    try {
      const local = await fbWarmUp(rig);
      const [call] = rig.fetchCalls;
      assert.equal(call.url, FB_STREAM_URL);
      assert.equal(call.init.headers.Authorization, 'Bearer ' + CANARY, 'the key is sent in the Authorization header');
      const { Authorization, ...headers } = call.init.headers;
      assert.ok(!JSON.stringify({ ...call.init, headers, signal: null }).includes(CANARY), 'the key is only in that header');
      noSecret('a local answer', local);
      noSecret('status while healthy', rig.stream.status());
      noSecret('onTick ticks', rig.onTicks);
      assert.ok(rig.onTicks.length > 0);

      // The body fails with an error whose message has the URL and the key.
      rig.drop('errors');
      await flush();
      assert.equal(rig.stream.status().lastError, 'network');
      noSecret('status after a stream error', rig.stream.status());
      noSecret('an answer while disconnected', rig.stream.answer({ op: 'ticks', symbol: 'XAUUSD', since: String(local.seq) }, { phase: 'ready', count: 3 }));

      // A reconnect fails like undici: TypeError('fetch failed') with a coded cause.
      rig.nextFetch = () => {
        throw new TypeError(`fetch failed ${FB_STREAM_URL}`, {
          cause: Object.assign(new Error(`connect ECONNREFUSED Bearer ${CANARY}`), { code: 'ECONNREFUSED' }),
        });
      };
      t.mock.timers.tick(rig.stream.status().retryInMs);
      await flush();
      assert.equal(rig.stream.status().lastError, 'ECONNREFUSED');
      noSecret('status after a failed connect', rig.stream.status());

      rig.nextFetch = () => ({ ok: false, status: 401, headers: new Headers({ 'content-type': 'application/json' }), body: null });
      t.mock.timers.tick(rig.stream.status().retryInMs);
      await flush();
      assert.equal(rig.stream.status().lastError, 'http-401');
      noSecret('status after a 401', rig.stream.status());

      // Connected again with no missed tick: local answers resume.
      t.mock.timers.tick(rig.stream.status().retryInMs);
      await flush();
      rig.tick('XAU/USD', 2651);
      await flush();
      const calls = rig.ticksCalls.length;
      const again = await rig.charts.query({ op: 'ticks', symbol: 'XAUUSD', since: String(rig.stream.status().lastSeq - 1) });
      assert.equal(rig.ticksCalls.length, calls, 'answered locally after reconnecting');
      assert.equal(again.ticks.length, 1);
      noSecret('a local answer after reconnecting', again);
      noSecret('status after reconnecting', rig.stream.status());
      assert.equal(rig.fetchCalls.length, 4);
      for (const c of rig.fetchCalls) assert.equal(c.url, FB_STREAM_URL);
    } finally {
      rig.close();
    }
    assert.equal(rig.stream.status().state, 'closed');
    noSecret('status after close', rig.stream.status());
    assert.equal(checked.length, 10);
  });

  test('the fallback rig repeats the createFeed wiring in fxcm-feed.mjs', () => {
    const feed = fbRead('desktop/fxcm-feed.mjs');
    for (const snippet of [
      'let tickStream=null, tickMeta=null;', // no meta before the first HTTPS ticks response
      "if(p.op==='ticks'&&tickStream){",
      'tickMeta={phase:d?.phase,count:d?.count};',
      "if(d?.phase==='ready')tickStream.seedQuotes(d.quotes,d.seq);",
      'tickStream.answer(p,tickMeta)',
      'try{res=await localTicks(p)}catch{res=null}',
      'res??=await page(p);',
    ]) {
      assert.ok(feed.includes(snippet), `fxcm-feed.mjs has ${snippet}`);
    }
    assert.match(feed, /recentCharts\(paired,Date\.now,true,[^\n]*,localTicks\);/);
  });

  test('only fxcm-feed.mjs reads the Azure key, and only the stream and the HTTPS header get it', () => {
    // Every engine and WebView script under desktop/, without tests and build output.
    const files = fbWalk('desktop', /\.(?:mjs|js)$/, new Set(['desktop/tests', 'desktop/build']));
    assert.ok(files.includes('desktop/fxcm/tick-stream.mjs') && files.includes('desktop/macos/fxcm-provider.js'));
    const matching = (re) => files.filter((f) => re.test(fbRead(f)));
    const feed = fbRead('desktop/fxcm-feed.mjs');
    const streamSrc = fbRead('desktop/fxcm/tick-stream.mjs');

    assert.deepEqual(matching(/azure\.key/), ['desktop/fxcm-feed.mjs'], 'the key file name');
    assert.deepEqual(matching(/\bkeyPath\b/), ['desktop/fxcm-feed.mjs'], 'the key path variable');
    assert.equal(fbCount(feed, /readFileSync\(\s*keyPath\b/g), 1, 'one read of the key file');
    assert.deepEqual(matching(/\bcreateTickStream\s*\(/), ['desktop/fxcm-feed.mjs', 'desktop/fxcm/tick-stream.mjs']);
    assert.equal(fbCount(feed, /\bcreateTickStream\s*\(/g), 1, 'fxcm-feed.mjs creates one stream');
    assert.equal(fbCount(streamSrc, /\bcreateTickStream\s*\(/g), 1, 'tick-stream.mjs only defines it');
    assert.match(streamSrc, /export function createTickStream\(\{/);
    // tick-stream.mjs gets the key as an argument: no imports, no files, no env, no logging.
    assert.doesNotMatch(streamSrc, /^\s*import\b|\bimport\(|process\.env|readFile|homedir|azure\.key|console\./m);

    // Inside createFeed, `key` is read, tested, sent as the bearer header, passed to the stream
    // and cleared. Nothing else uses it.
    const createFeedSrc = feed
      .slice(feed.indexOf('export function createFeed('), feed.indexOf('export function recentCharts('))
      .replace(/^\s*\/\/.*$/gm, '');
    const allowed = [
      "let key='';",
      "key=readFileSync(keyPath,'utf8').trim()",
      '.test(key)',
      "headers:{Authorization:'Bearer '+key}",
      'createTickStream({url:streamUrl,key,onTick:rememberQuote})',
      "key='';",
    ];
    let rest = createFeedSrc;
    for (const a of allowed) {
      assert.ok(rest.includes(a), `createFeed has ${a}`);
      rest = rest.split(a).join('');
    }
    assert.deepEqual(rest.match(/\bkey\b.{0,40}/g) ?? [], [], 'no other use of the key in createFeed');

    // The modules the Mac app bundles (build-mac-app.sh copy list) hold no other credential source.
    // FEED_KEY / FXCM_PASSWORD (desktop/fxcm/altare-feed.mjs) and CREDENTIALS_DIRECTORY
    // (desktop/fxcm/cloud-feed.mjs) belong to standalone server feeds that are neither bundled nor
    // imported.
    const build = fbRead('desktop/build-mac-app.sh');
    const fxcmNames = /"\$ROOT"\/desktop\/fxcm\/\{([^}]+)\}\.mjs/.exec(build)[1].split(',');
    assert.ok(fxcmNames.includes('tick-stream'));
    assert.ok(!fxcmNames.includes('altare-feed') && !fxcmNames.includes('cloud-feed'));
    assert.ok(build.includes('"$ROOT/desktop/fxcm-feed.mjs"') && build.includes('"$ROOT/desktop/mac-engine.mjs"'));
    const bundled = [
      ...fxcmNames.map((n) => `desktop/fxcm/${n}.mjs`),
      'desktop/fxcm-feed.mjs',
      'desktop/mac-engine.mjs',
      ...fbWalk('desktop/macos', /\.js$/),
    ];
    for (const f of bundled) {
      assert.doesNotMatch(fbRead(f), /\bFEED_KEY\b|\bFXCM_PASSWORD\b|CREDENTIALS_DIRECTORY|altare-feed|cloud-feed/, f);
    }
  });

  test('the WebView code never references the FXCM stream, the tick stream module or the key', () => {
    const swift = fbRead('desktop/macos/NoobChartApp.swift');
    const build = fbRead('desktop/build-mac-app.sh');
    const feed = fbRead('desktop/fxcm-feed.mjs');
    // Scripts the app injects into every chart WebView (WKUserScript list in NoobChartApp.swift).
    const names = /runtimeScripts\s*=\s*\[([^\]]*)\]/.exec(swift)[1].match(/"([^"]+)"/g).map((s) => s.slice(1, -1));
    assert.ok(names.includes('fxcm-provider') && names.includes('chart-runtime'), names.join(','));
    const injected = names.map((n) => {
      if (existsSync(join(FB_ROOT, `desktop/macos/${n}.js`))) return `desktop/macos/${n}.js`;
      // market-sessions.js is generated from chart/market-sessions.js by build-mac-app.sh.
      assert.ok(build.includes(`"$ROOT/chart/${n}.js"`), `${n}.js comes from chart/`);
      return `chart/${n}.js`;
    });
    const bridge = /static var bridgeScript: String \{[\s\S]*?return """([\s\S]*?)\n\s*"""/.exec(swift)[1];
    assert.ok(bridge.includes('__NC_DESKTOP__'));
    // The page the WebView loads: the web shell built from public/, its chart/ sources and the login pages.
    const pages = [
      ...fbWalk('public', /\.(?:mjs|js|html)$/),
      ...fbWalk('chart', /\.js$/),
      ...fbWalk('desktop/login-assets', /\.(?:js|html)$/),
      'desktop/login-callback.js',
    ];
    assert.ok(pages.includes('public/chart.html') && pages.includes('public/market-chart.js'));
    const BRIDGE = 'NoobChartApp.swift bridgeScript';
    const runtime = new Set([...injected, ...fbWalk('desktop/macos', /\.js$/), BRIDGE]);
    const sources = [...new Set([...runtime, ...pages])].filter((f) => f !== BRIDGE).map((f) => [f, fbRead(f)]);
    sources.push([BRIDGE, bridge]);

    const azureHost = new URL(/DEFAULT_AZURE_ENDPOINT='([^']+)'/.exec(feed)[1]).hostname;
    const forbidden = [
      /\/api\/fxcm\//i, // neither the stream nor the market route: the WebView only talks to the engine
      /fxcm\/stream/i,
      /tick-stream/,
      /createTickStream/,
      /azure\.key/,
      new RegExp(azureHost.replaceAll('.', '\\.')),
    ];
    for (const [f, src] of sources) {
      for (const re of forbidden) assert.doesNotMatch(src, re, f);
    }
    // The injected scripts and the bridge open no EventSource and send no bearer header at all.
    for (const [f, src] of sources.filter(([f]) => runtime.has(f))) {
      assert.doesNotMatch(src, /EventSource|\bBearer\b|Authorization/, f);
    }
    // The page's own EventSources (MT5, OANDA, cTrader, India streams) are not FXCM.
    let eventSources = 0;
    for (const [f, src] of sources) {
      for (const m of src.matchAll(/EventSource/g)) {
        eventSources++;
        assert.doesNotMatch(src.slice(Math.max(0, m.index - 400), m.index + 400), /fxcm/i, `${f} @${m.index}`);
      }
    }
    assert.ok(eventSources > 0, 'the scan saw the page EventSources');
  });
});
