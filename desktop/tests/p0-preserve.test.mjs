// Preservation property tests for the P0 history-gaps, Replay and sync bugfix
// (.kiro/specs/p0-history-gaps-replay-sync, tasks.md task 3, design.md "Preservation Checking",
// Properties 14–16).
//
// Observation-first: every property here was written by running the UNFIXED code (v.1.1.1.67) on
// inputs where the bug condition does not hold and recording what it returns. The tests pass on the
// unfixed code and must keep passing after the fix (task 20.2 re-runs this file unchanged). Each
// comparison runs the live module next to its verbatim unfixed copy from fixtures/p0-legacy
// (helpers/p0-legacy.mjs) on the same generated input, and also asserts the observed invariants
// directly, so a test cannot pass only because both sides changed together.
//
// One describe block per sub-task of task 3 (3.1 connected history, then 3.2–3.7).
//
// Rules: no test reads azure.key, FEED_KEY or any key file, and no test opens a network
// connection: remotes and pages are in-memory mocks that answer like the VPS. azure-fxcm/server.mjs
// is never imported (it spawns the ingestor at load time); server modules come from
// helpers/stage-server.mjs. Temporary files live under os.tmpdir() and are removed after the suite.
//
// Task 4 baseline (checkpoint on the UNFIXED code, 2026-12-24, v.1.1.1.67, HEAD 64b79e9 plus the
// uncommitted task 1-3 tooling, Node v24.22.1). Later checkpoints compare against these numbers.
//   npm run build: succeeds, scroll-physics lock passes, `git diff --quiet chart/scroll-physics.js` clean.
//   node --test desktop/tests/*.test.mjs (30 files): 353 tests in 57 suites, 329 pass, 24 fail,
//     0 cancelled, 0 skipped, 0 todo, about 37 s. Breakdown: 227 pre-existing tests (22 files) pass;
//     77 tooling self-tests (p0-fixtures, p0-legacy, sync-env, vela-patch-helper, watchlist-layout,
//     broker-feeds-export) pass; 23 preservation tests (this file) pass; p0-exploration has 26 tests,
//     2 pass (E6 cTrader, E10 intraday round trip) and 24 fail, exactly the task 2.14 list. No other
//     test fails.
//   npm run lint: 0 errors, 7 warnings, all pre-existing no-unused-vars: chart/settings-modal.js:288
//     isDarkHex (x2 rules), market-chart.js:129 triggerShake (x2), market-chart.js:427 helpModal (x2),
//     src/components/AlertDialog.tsx:23 openUnifiedSymbolSearch.
//   npm run typecheck (tsc --noEmit): clean, exit 0.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fc from 'fast-check';
import { stageServer } from './helpers/stage-server.mjs';
import * as legacy from './helpers/p0-legacy.mjs';
import { historyRanges } from '../fxcm/ranges.mjs';
import { historyStore } from '../fxcm/history-store.mjs';
import { historyReader } from '../fxcm/history-reader.mjs';
import { loadHistory } from '../fxcm-feed.mjs';
import {
  arbClosureShape,
  arbClosureUnits,
  arbGappedSeries,
  arbSuspectUnits,
  BTCUSD_WEEKEND_GAP,
  buildGappedSeries,
  closureSeries,
  closureShape,
  dayOf,
  FIXTURE_NOW,
  FIXTURE_SYMBOLS,
  gapUnitOf,
  HOUR_MS,
  isEraJump,
  iso,
  MINUTE_MS,
  NATIVE_TFS,
  NUM_RUNS,
} from './helpers/p0-fixtures.mjs';
import { createVelaContext, loadClass, patchedChunk, plain, readVendoredChunk } from './helpers/vela-patch.mjs';
import { bindMethods, createFakeReplayController, extractMethod, locateClass } from './helpers/vela-patch.mjs';
import { createFxcmHarness } from './helpers/fxcm-harness.mjs';
import { makeBars } from './helpers/p0-fixtures.mjs';
import { createSyncEnv, importGlobalSync, importLegacyGlobalSync } from './helpers/sync-env.mjs';
import { fakeElement, fakePrevSibling, fakeQuerySelector, jsxReadTag } from './helpers/jsx-fake-dom.mjs';
import { isDataUnavailableError, isVariableDurationTimeframe } from '../../node_modules/@luxalgo/vela/dist/chunk-HOHWIPZ6.js';

// --- Shared helpers ---

// Engine and server answers reach the WebView as JSON, so outputs are compared in that form.
const json = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const OHLCV = b => ({ time: b?.time, open: b?.open, high: b?.high, low: b?.low, close: b?.close, volume: b?.volume });
const copyBars = bars => bars.map(b => ({ ...b }));
const span = bars => (Array.isArray(bars) && bars.length ? `${bars.length} rows ${iso(bars[0].time)}..${iso(bars.at(-1).time)}` : '0 rows');

// Index in [min, n - 1] from a fraction in [0, 1).
const pickIndex = (x, n, min = 0) => Math.min(n - 1, min + Math.floor(x * (n - min)));

// A `to` cursor that connects to the series: a bar's start (mode 0) or 1 ms before the next bar
// (mode 1, the scroll-left cursor "oldest loaded bar − 1").
function cursorAt(S, x, mode) {
  const i = pickIndex(x, S.length);
  return mode === 1 && i + 1 < S.length ? S[i + 1].time - 1 : S[i].time;
}

// A `from` cursor: a bar's start (mode 0) or 1 ms after the previous bar (mode 1).
function fromAt(S, x, mode) {
  const i = pickIndex(x, S.length);
  return mode === 1 && i > 0 ? S[i - 1].time + 1 : S[i].time;
}

// An honest coverage end for a page whose newest row is S[b]: from that bar's start up to 1 ms
// before the next bar (1 minute past the last bar of the series).
function pageEnd(S, b, x) {
  const limit = b + 1 < S.length ? S[b + 1].time - 1 : S[b].time + MINUTE_MS;
  return S[b].time + Math.floor(x * (limit - S[b].time));
}

// `out` must be a run of consecutive stored bars with unchanged OHLCV. Consecutive means that the
// bars on either side of a weekend, the 17:00 break, a holiday or a closure stay adjacent.
function sliceFaults(label, out, c) {
  if (!Array.isArray(out)) return [`${label}: no bar array (${typeof out})`];
  const { bars: S, index } = c;
  let prev = -1;
  for (let j = 0; j < out.length; j++) {
    const i = index.get(out[j]?.time);
    if (i === undefined) return [`${label}: row ${j} at ${iso(out[j]?.time)} is not a stored bar`];
    if (!isDeepStrictEqual(OHLCV(out[j]), OHLCV(S[i]))) {
      return [`${label}: row ${j} at ${iso(S[i].time)} changed OHLCV ${JSON.stringify(OHLCV(S[i]))} -> ${JSON.stringify(OHLCV(out[j]))}`];
    }
    if (j > 0 && i !== prev + 1) return [`${label}: rows ${j - 1}..${j} skip stored bars (${iso(out[j - 1].time)} -> ${iso(out[j].time)})`];
    prev = i;
  }
  return [];
}

// Number of bars of the sorted series S at or before time t.
function countAtOrBefore(S, t) {
  let lo = 0;
  let hi = S.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (S[mid].time <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
const newestAtOrBefore = (S, t) => S[countAtOrBefore(S, t) - 1];
const firstAtOrAfter = (S, t) => S[countAtOrBefore(S, t - 1)];

// --- Connected history generators ---
//
// A spec is small (it shrinks and prints well); buildCase turns it into bars. Every gap in a spec
// is `connected`, or `suspect` where the layer allows it (D1 table, design.md):
//   server  the historical read cuts at `suspect` (and verifies the range with FXCM), so server
//           series hold weekends, the 17:00 break, Jan 1 / Dec 25 and 1-day closures only. Closure
//           shapes of 2–4 trading days (Easter, Christmas Dec 24–26, Lunar New Year, September 2001,
//           a two-day crypto weekend) are suspect and are read live only (the live read cuts at
//           `hole`).
//   engine  the Mac engine and the chart cut at `hole` only, so its series may also hold closures
//           of 1–4 weekdays and suspect gaps (2–9 trading days, 1 week on W, 1–5 months on M).
// No spec holds a hole.

// Timeframes the VPS stores (candle-db LIVE_TFS); 2m and 3m are aggregated from 1m in server.mjs.
const SERVER_TFS = Object.freeze(['1', '5', '15', '30', '60', '120', '240', 'D', 'W', 'M']);
const ENGINE_TFS = NATIVE_TFS;
const MAX_CAL_BARS = 150;

function arbGapSpec(tf, server) {
  const unit = gapUnitOf(tf);
  if (server) return unit === 'day' ? fc.constant({ kind: 'closure', units: 1 }) : null;
  if (unit === 'week') return fc.constant({ kind: 'suspect', units: 1 });
  if (unit === 'month') return arbSuspectUnits(tf).map(units => ({ kind: 'suspect', units }));
  return fc.oneof(
    arbClosureUnits().map(units => ({ kind: 'closure', units })),
    arbSuspectUnits(tf).map(units => ({ kind: 'suspect', units })),
  );
}

function arbSeriesSpec({ tfs, server, maxBars }) {
  return fc.record({ symbol: fc.constantFrom(...FIXTURE_SYMBOLS), tf: fc.constantFrom(...tfs) }).chain(({ symbol, tf }) => {
    const gap = arbGapSpec(tf, server);
    const cap = gapUnitOf(tf) === 'day' ? maxBars : MAX_CAL_BARS;
    return fc.record({
      kind: fc.constant('series'),
      symbol: fc.constant(symbol),
      tf: fc.constant(tf),
      startDay: fc.integer({ min: dayOf('2001-01-01'), max: dayOf('2010-12-31') }),
      gaps: gap ? fc.array(gap, { maxLength: 3 }) : fc.constant([]),
      eras: fc.array(fc.integer({ min: 2, max: cap }), { minLength: 4, maxLength: 4 }),
      seed: fc.integer({ min: 1, max: 0x7fffffff }),
    });
  });
}

function arbClosureSpec({ tfs, maxEach = 300 }) {
  return fc.record({
    kind: fc.constant('closure'),
    shape: arbClosureShape(),
    tf: fc.constantFrom(...tfs.filter(tf => gapUnitOf(tf) === 'day')),
    each: fc.integer({ min: 2, max: maxEach }),
    seed: fc.integer({ min: 1, max: 0x7fffffff }),
  });
}

const arbServerSpec = () =>
  fc.oneof(
    { weight: 3, arbitrary: arbSeriesSpec({ tfs: SERVER_TFS, server: true, maxBars: 900 }) },
    { weight: 2, arbitrary: arbClosureSpec({ tfs: SERVER_TFS }) },
  );
const arbEngineSpec = ({ maxBars = 1500 } = {}) =>
  fc.oneof(
    { weight: 3, arbitrary: arbSeriesSpec({ tfs: ENGINE_TFS, server: false, maxBars }) },
    { weight: 2, arbitrary: arbClosureSpec({ tfs: ENGINE_TFS }) },
  );

// {label, symbol, tf, bars, index, gaps, suspect, closure}. `suspect` is true when a gap is suspect
// by D1; `closure` names the closure shape and the bars on either side of it.
function buildCase(spec) {
  let symbol;
  let tf;
  let bars;
  let gaps;
  let closure = null;
  if (spec.kind === 'closure') {
    const cs = closureSeries(spec.shape, { tf: spec.tf, barsEachSide: spec.each, seed: spec.seed });
    ({ symbol, tf, bars } = cs);
    closure = { name: spec.shape.name, label: spec.shape.label, prevTime: cs.prev.time, nextTime: cs.next.time };
    gaps = [{ kind: 'closure', units: spec.shape.missingTradingDays, cls: spec.shape.cls, prevTime: cs.prev.time, nextTime: cs.next.time }];
  } else {
    ({ symbol, tf } = spec);
    const k = spec.gaps.length + 1;
    const eras = spec.eras.slice(0, k).map(w => Math.max(2, Math.floor(w / k)));
    const s = buildGappedSeries({ symbol, tf, startDay: spec.startDay, eras, gaps: spec.gaps, seed: spec.seed });
    bars = s.bars;
    gaps = s.gaps.map(g => ({ kind: g.kind, units: g.units, cls: g.cls, prevTime: g.prevTime, nextTime: g.nextTime }));
  }
  assert.ok(!gaps.some(g => g.cls === 'hole'), 'generator precondition: connected history holds no hole');
  const index = new Map(bars.map((b, i) => [b.time, i]));
  const label =
    `${spec.kind} ${symbol} ${tf}: ${span(bars)}` +
    (closure ? `, closure ${closure.name} (${closure.label}, ${iso(closure.prevTime)} -> ${iso(closure.nextTime)})` : '') +
    `, gaps ${JSON.stringify(gaps.map(g => `${g.kind}:${g.units}:${g.cls}@${iso(g.nextTime)}`))}`;
  return { label, symbol, tf, bars, index, gaps, suspect: gaps.some(g => g.cls !== 'connected'), closure };
}

// A fraction in [0, 1). Integer-based, because fc.double is biased toward 0 and tiny values, which
// would make most windows one bar wide.
const unit01 = () => fc.integer({ min: 0, max: 999_999 }).map(i => i / 1_000_000);

// A mocked VPS `bars` answer in the {phase, count, bars} format: the newest `depth` rows at or
// before a cursor `to > 0`, or the newest rows for a live read. For connected history the unfixed
// and the fixed VPS answer the same (the fixed one adds gap fields only at a hole).
function vpsAnswer(S, to, depth) {
  const pool = to > 0 ? S.slice(0, countAtOrBefore(S, to)) : S;
  const bars = copyBars(pool.slice(-depth));
  return { phase: 'ready', count: bars.length, bars };
}

// history-store.save writes on setImmediate (tmp file, then rename). Waits until the snapshot file
// exists and no tmp file is left (bounded at about 2 s).
async function settleStoreWrite(dir) {
  for (let i = 0; i < 400; i++) {
    const names = await readdir(dir);
    if (!names.some(n => n.endsWith('.tmp')) && names.some(n => n.endsWith('.json'))) return true;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return false;
}

// --- Task 3.1 layer runners ---
//
// Each runner feeds one connected case to the live module and to its unfixed copy, and returns
// {faults, outputs}: `faults` lists every difference from the unfixed output and every broken
// observed invariant, `outputs` the live module's bar arrays (for the BTCUSD price gap check).

// Server: candle-db putBars + getBars (staged), getConnectedBars once it exists, and the live serve
// decision fed with the served count.
function serverRun(c, p, { curDb, oldDb }) {
  const S = c.bars;
  const n = S.length;
  const faults = [];
  const outputs = [];
  const cuts = [...new Set(p.cuts.map(x => pickIndex(x, n)))].filter(i => i > 0).sort((a, b) => a - b);
  const chunks = [];
  let a = 0;
  for (const i of [...cuts, n]) {
    if (i > a) chunks.push(S.slice(a, i));
    a = i;
  }
  // The VPS stores a series in several putBars calls (recent window, then deep pages).
  if (p.newestFirst) chunks.reverse();
  const cur = curDb.createCandleDB(':memory:');
  const old = oldDb.createCandleDB(':memory:');
  try {
    for (const db of [cur, old]) for (const ch of chunks) db.putBars(c.symbol, c.tf, copyBars(ch));
    const reads = [{ label: 'live', to: 0, limit: p.liveLimit, cut: 'hole' }];
    // Historical reads cut at `suspect` on the fixed server, so they run on connected cases only.
    if (!c.suspect) p.hist.forEach((h, j) => reads.push({ label: `historical ${j}`, to: cursorAt(S, h.x, h.mode), limit: h.limit, cut: 'suspect' }));
    for (const r of reads) {
      const label = `${r.label} getBars(to=${r.to ? iso(r.to) : 0}, limit=${r.limit})`;
      const want = json(old.getBars(c.symbol, c.tf, r.to, r.limit));
      const got = json(cur.getBars(c.symbol, c.tf, r.to, r.limit));
      if (!isDeepStrictEqual(got, want)) faults.push(`${label}: serves ${span(got)}, the unfixed getBars ${span(want)}`);
      // Observed: the served rows are the newest `limit` stored rows at or before the cursor, with the
      // OHLCV that putBars received (official FXCM bars pass canonicalizeBars unchanged).
      const stored = (r.to > 0 ? S.slice(0, countAtOrBefore(S, r.to)) : S).slice(-r.limit);
      if (!isDeepStrictEqual(got.map(OHLCV), stored.map(OHLCV))) faults.push(`${label}: serves ${span(got)}, not the stored ${span(stored)}`);
      faults.push(...sliceFaults(label, got, c));
      let count = got.length;
      if (typeof cur.getConnectedBars === 'function') {
        const answer = cur.getConnectedBars(c.symbol, c.tf, r.to, r.limit, { cut: r.cut });
        const bars = json(answer?.bars ?? null);
        if (!isDeepStrictEqual(bars, want)) faults.push(`${label}: getConnectedBars(cut=${r.cut}) serves ${span(bars)}, the unfixed getBars ${span(want)}`);
        if (answer?.gap != null) faults.push(`${label}: getConnectedBars reports a gap ${JSON.stringify(answer.gap)} on connected history`);
        if (answer?.noData) faults.push(`${label}: getConnectedBars reports noData on connected history`);
        count = Array.isArray(bars) ? bars.length : 0;
      }
      if (r.to === 0) {
        // server.mjs loadBars passes the served count to liveServeMode; on a connected live window
        // the decision stays the unfixed one.
        const inputs = { to: 0, tf: c.tf, needBase: p.need, ageMs: p.ageMs, ticksFlowing: p.ticks, formingCurrent: p.forming };
        const mode = curDb.liveServeMode({ ...inputs, cachedCount: count });
        const oldMode = oldDb.liveServeMode({ ...inputs, cachedCount: want.length });
        if (mode !== oldMode) faults.push(`${label}: live serve mode ${mode}, unfixed ${oldMode} (${JSON.stringify({ ...inputs, cachedCount: count })})`);
      }
      outputs.push({ label: `server ${label}`, bars: got });
    }
  } finally {
    cur.close();
    old.close();
  }
  return { faults, outputs };
}

// Mac engine: ranges.put / read / readForward on honest pages of a connected series. The pages
// tile a window of the series the way history-reader stores scroll-left pages (each page ends 1 ms
// before the next page's first bar), the newest page may be in the live form (end 0: ranges drops
// the forming row), and an optional extra page overlaps them. Reads target the window.
function rangesRun(c, p, { curRanges, oldRanges }) {
  const S = c.bars;
  const n = S.length;
  const key = `${c.symbol}|${c.tf}`;
  const now = FIXTURE_NOW;
  let a = pickIndex(p.win.start, n);
  let b = Math.min(n - 1, a + Math.floor(p.win.len * (n - a)));
  if (p.win.focus && c.gaps.length) {
    // A window around one closure or suspect gap, so pages and reads cross it.
    const gi = c.index.get(c.gaps[Math.floor(p.win.start * c.gaps.length)].nextTime);
    a = gi - 1 - Math.floor(p.win.len * (gi - 1));
    b = Math.min(n - 1, gi + Math.floor(p.win.len * (n - gi)));
  }
  const width = b - a + 1;
  const starts = [...new Set([a, ...p.cuts.map(x => a + Math.floor(x * width))])].sort((x, y) => x - y);
  const ageOf = j => now - Math.floor(p.ages[j % p.ages.length] * 3 * HOUR_MS);
  const pages = starts.map((s, j) => {
    const last = j + 1 < starts.length ? starts[j + 1] - 1 : b;
    const end = j + 1 < starts.length ? S[last + 1].time - 1 : p.live ? 0 : pageEnd(S, last, p.end);
    return { rows: S.slice(s, last + 1), end, at: ageOf(j) };
  });
  if (p.extra) {
    const ea = a + Math.floor(p.extra.start * width);
    const eb = Math.min(b, ea + Math.floor(p.extra.len * (b - ea + 1)));
    pages.push({ rows: S.slice(ea, eb + 1), end: pageEnd(S, eb, p.extra.end), at: ageOf(pages.length) });
  }
  // Cursors inside the window: a bar's start, or 1 ms before the next bar.
  const at = (x, mode) => {
    const i = a + Math.min(width - 1, Math.floor(x * width));
    return mode === 1 && i + 1 < n ? S[i + 1].time - 1 : S[i].time;
  };
  const reads = p.reads.map(r => {
    if (!r.forward) return { op: 'read', end: at(r.x, r.mode), limit: r.limit };
    const from = at(r.x, 0) + (r.mode === 1 ? 1 : 0);
    return { op: 'readForward', from, end: Math.max(from, at(r.y, r.mode)), limit: r.limit };
  });
  const run = factory => {
    const ranges = factory({ now: () => now });
    for (const pg of pages) ranges.put(key, copyBars(pg.rows), pg.end, pg.at);
    return reads.map(rd => json(rd.op === 'read' ? ranges.read(key, rd.end, rd.limit) : ranges.readForward(key, rd.from, rd.end, rd.limit)));
  };
  const got = run(curRanges);
  const want = run(oldRanges);
  const faults = [];
  const outputs = [];
  reads.forEach((rd, j) => {
    const label = rd.op === 'read' ? `ranges.read(end=${iso(rd.end)}, limit=${rd.limit})` : `ranges.readForward(from=${iso(rd.from)}, end=${iso(rd.end)}, limit=${rd.limit})`;
    if (!isDeepStrictEqual(got[j], want[j])) faults.push(`${label}: returns ${span(got[j])}, the unfixed ranges ${span(want[j])}`);
    faults.push(...sliceFaults(label, got[j], c));
    // Observed: a non-empty read ends at the newest stored bar at or before `end`, and a non-empty
    // readForward starts at the first stored bar at or after `from`.
    if (got[j]?.length && rd.op === 'read' && got[j].at(-1).time !== newestAtOrBefore(S, rd.end)?.time) faults.push(`${label}: ends at ${iso(got[j].at(-1).time)}, not at the newest bar at or before end`);
    if (got[j]?.length && rd.op === 'readForward' && got[j][0].time !== firstAtOrAfter(S, rd.from)?.time) faults.push(`${label}: starts at ${iso(got[j][0].time)}, not at the first bar at or after from`);
    if (got[j]?.length > rd.limit) faults.push(`${label}: returns ${got[j].length} rows, more than the limit`);
    outputs.push({ label, bars: got[j] });
  });
  return { faults, outputs };
}

// Mac engine: history-store.read of a connected snapshot written in the v.1.1.1.67 format (the
// unfixed save), read back by the live and the unfixed store.
async function storeRun(c, p, { root, curStore, oldStore }) {
  const S = c.bars;
  const n = S.length;
  const a = pickIndex(p.start, n);
  const room = Math.min(400, n - a);
  const b = a + Math.min(room - 1, Math.floor(p.len * room));
  const rows = S.slice(a, b + 1);
  const end = pageEnd(S, b, p.end);
  const at = FIXTURE_NOW - Math.floor(p.age * HOUR_MS);
  const k = `${c.symbol}|${c.tf}${p.back ? '|back' : ''}`;
  const label = `historyStore.read('${k}') of ${span(rows)} end ${iso(end)}`;
  const faults = [];
  const dir = await mkdtemp(path.join(root, 'store-'));
  try {
    oldStore(dir).save(k, { end, rows: copyBars(rows), at });
    if (!(await settleStoreWrite(dir))) return { faults: [`${label}: the snapshot was not written`], outputs: [] };
    const want = json(await oldStore(dir).read(k));
    const got = json(await curStore(dir).read(k));
    if (!isDeepStrictEqual(got, want)) faults.push(`${label}: returns ${got ? `end ${iso(got.end)} ${span(got.rows)}` : got}, the unfixed read ${want ? `end ${iso(want.end)} ${span(want.rows)}` : want}`);
    // Observed: the unfixed read returns the snapshot as saved ({k, end, rows, at}, rows unchanged).
    if (!got) faults.push(`${label}: returns nothing`);
    else {
      if (got.k !== k || got.end !== end || got.at !== at) faults.push(`${label}: returns k ${got.k}, end ${iso(got.end)}, at ${iso(got.at)} instead of the saved values`);
      if (!isDeepStrictEqual(got.rows?.map(OHLCV), rows.map(OHLCV))) faults.push(`${label}: returns ${span(got.rows)} instead of the saved rows`);
    }
    return { faults, outputs: [{ label, bars: got?.rows ?? [] }] };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Mac engine: history-reader.page over a mocked VPS, with an in-memory store that can hold a
// connected snapshot from an earlier run (ensureLoaded) and records every save.
async function readerRun(c, p, { curReader, oldReader }) {
  const S = c.bars;
  const n = S.length;
  const now = S.at(-1).time + MINUTE_MS;
  const k = `${c.symbol}|${c.tf}`;
  let snap = null;
  if (p.snap) {
    const j = pickIndex(p.snap.x, n);
    const slot = p.snap.back ? `${k}|back` : k;
    snap = { slot, data: { k: slot, at: now - 5 * MINUTE_MS, end: pageEnd(S, j, p.snap.end), rows: S.slice(0, j + 1) } };
  }
  const requests = [
    { op: 'bars', symbol: c.symbol, tf: c.tf, to: 0, want: p.liveWant, compact: p.liveWant <= 120 },
    ...p.hist.map(h => ({ op: 'bars', symbol: c.symbol, tf: c.tf, to: cursorAt(S, h.x, h.mode), want: h.want, compact: h.want <= 120 })),
  ];
  const run = async factory => {
    const calls = [];
    const saves = [];
    const remote = async q => {
      const to = Number(q?.to) || 0;
      const depth = Number(q?.depth) || 300;
      calls.push({ to, depth });
      return vpsAnswer(S, to, depth);
    };
    const store = {
      async read(slot) {
        return snap && slot === snap.slot ? json(snap.data) : undefined;
      },
      save(slot, d) {
        saves.push(json({ k: slot, ...d }));
      },
    };
    const reader = factory(remote, { now: () => now, store });
    const outs = [];
    try {
      // Every await below settles in microtasks, so no lookAhead timer fires before close().
      for (const q of requests) outs.push(json(await reader.page({ ...q })));
    } finally {
      reader.close();
    }
    return { outs, calls, saves };
  };
  const got = await run(curReader);
  const want = await run(oldReader);
  const faults = [];
  const outputs = [];
  if (!isDeepStrictEqual(got.calls, want.calls)) faults.push(`history-reader remote calls ${JSON.stringify(got.calls)}, unfixed ${JSON.stringify(want.calls)}`);
  requests.forEach((q, j) => {
    const label = `history-reader.page(to=${q.to ? iso(q.to) : 0}, want=${q.want}${q.compact ? ', compact' : ''})`;
    const res = got.outs[j];
    if (!isDeepStrictEqual(res, want.outs[j])) faults.push(`${label}: returns ${res?.phase} ${span(res?.bars)}, unfixed ${want.outs[j]?.phase} ${span(want.outs[j]?.bars)}`);
    if (res?.phase !== 'ready') faults.push(`${label}: phase ${res?.phase}`);
    faults.push(...sliceFaults(label, res?.bars, c));
    // Observed: the newest served bar is the newest bar at or before the cursor (the newest bar on
    // a live read).
    const newest = q.to > 0 ? newestAtOrBefore(S, q.to) : S.at(-1);
    if (res?.bars?.length && res.bars.at(-1).time !== newest.time) faults.push(`${label}: newest bar ${iso(res.bars.at(-1).time)}, expected ${iso(newest.time)}`);
    outputs.push({ label, bars: res?.bars ?? [] });
  });
  if (!isDeepStrictEqual(got.saves, want.saves)) faults.push(`history-reader saves ${JSON.stringify(got.saves.map(s => `${s.k} end=${iso(s.end)} ${span(s.rows)}`))}, unfixed ${JSON.stringify(want.saves.map(s => `${s.k} end=${iso(s.end)} ${span(s.rows)}`))}`);
  for (const s of got.saves) faults.push(...sliceFaults(`history-reader save '${s.k}'`, s.rows, c));
  return { faults, outputs };
}

// Mac engine: loadHistory with anchor 'to' over a mocked VPS page.
async function loadToRun(c, p, { curLoad, oldLoad }) {
  const S = c.bars;
  const now = S.at(-1).time + MINUTE_MS;
  const to = p.live ? 0 : cursorAt(S, p.x, p.mode);
  const args = { op: 'bars', symbol: c.symbol, tf: c.tf, to, want: p.limit, compact: p.limit <= 120 };
  const run = async fn => {
    const calls = [];
    const page = async q => {
      const t = Number(q?.to) || 0;
      calls.push(t);
      return vpsAnswer(S, t, p.depth);
    };
    const res = json(await fn(page, { ...args }, { limit: p.limit, anchor: 'to', now: () => now }));
    return { res, calls };
  };
  const got = await run(curLoad);
  const want = await run(oldLoad);
  const label = `loadHistory(to=${to ? iso(to) : 0}, limit=${p.limit}, page depth ${p.depth})`;
  const faults = [];
  if (!isDeepStrictEqual(got.res, want.res)) faults.push(`${label}: returns ${got.res?.phase} ${span(got.res?.bars)}, unfixed ${want.res?.phase} ${span(want.res?.bars)}`);
  // No extra page call: the same cursors in the same order as the unfixed paging.
  if (!isDeepStrictEqual(got.calls, want.calls)) faults.push(`${label}: page cursors ${JSON.stringify(got.calls.map(iso))}, unfixed ${JSON.stringify(want.calls.map(iso))}`);
  const bars = got.res?.bars;
  faults.push(...sliceFaults(label, bars, c));
  // Observed: phase ready, at most `limit` bars, ending at the newest bar at or before the cursor.
  if (got.res?.phase !== 'ready') faults.push(`${label}: phase ${got.res?.phase}`);
  const newest = to > 0 ? newestAtOrBefore(S, to) : S.at(-1);
  if (!bars?.length || bars.at(-1).time !== newest.time) faults.push(`${label}: ends at ${iso(bars?.at(-1)?.time)}, expected ${iso(newest.time)}`);
  if (bars?.length > p.limit) faults.push(`${label}: returns ${bars.length} bars, more than the limit`);
  return { faults, outputs: [{ label, bars: bars ?? [] }] };
}

// Mac engine: the forward path of loadHistory (anchor 'from', loadForwardHistory) over a mocked VPS
// page of 2400 rows, the depth history-reader asks for on non-compact (from-anchored) loads.
async function loadForwardRun(c, p, { curLoad, oldLoad }) {
  const S = c.bars;
  const now = S.at(-1).time + MINUTE_MS;
  const from = fromAt(S, p.x, p.mode);
  const args = { op: 'bars', symbol: c.symbol, tf: c.tf, to: now, want: p.limit, compact: false };
  const run = async fn => {
    const calls = [];
    const page = async q => {
      const t = Number(q?.to) || 0;
      calls.push(t);
      return vpsAnswer(S, t, 2400);
    };
    const res = json(await fn(page, { ...args }, { from, limit: p.limit, anchor: 'from', now: () => now }));
    return { res, calls };
  };
  const got = await run(curLoad);
  const want = await run(oldLoad);
  const label = `loadHistory(from=${iso(from)}, limit=${p.limit}, anchor 'from')`;
  const faults = [];
  if (!isDeepStrictEqual(got.res, want.res)) faults.push(`${label}: returns ${got.res?.phase} ${span(got.res?.bars)}, unfixed ${want.res?.phase} ${span(want.res?.bars)}`);
  if (!isDeepStrictEqual(got.calls, want.calls)) faults.push(`${label}: probe cursors ${JSON.stringify(got.calls.map(iso))}, unfixed ${JSON.stringify(want.calls.map(iso))}`);
  const bars = got.res?.bars;
  faults.push(...sliceFaults(label, bars, c));
  // Observed: phase ready and a non-empty prefix of the bars at or after `from`, starting at the
  // first one. After multi-day closures it can stop short of `limit` (94 of 600 probe cases); that
  // is today's behavior and is preserved, not asserted away.
  if (got.res?.phase !== 'ready') faults.push(`${label}: phase ${got.res?.phase}`);
  const first = firstAtOrAfter(S, from);
  if (!bars?.length || bars[0].time !== first.time) faults.push(`${label}: starts at ${iso(bars?.[0]?.time)}, expected ${iso(first.time)}`);
  if (bars?.length > p.limit) faults.push(`${label}: returns ${bars.length} bars, more than the limit`);
  if (got.res?.noData !== (bars?.length === 0)) faults.push(`${label}: noData ${got.res?.noData} with ${span(bars)}`);
  return { faults, outputs: [{ label, bars: bars ?? [] }] };
}

// --- Parameter arbitraries ---

const arbServerParams = () =>
  fc.record({
    cuts: fc.array(unit01(), { maxLength: 2 }),
    newestFirst: fc.boolean(),
    liveLimit: fc.integer({ min: 1, max: 600 }),
    hist: fc.array(fc.record({ x: unit01(), mode: fc.constantFrom(0, 1), limit: fc.integer({ min: 1, max: 600 }) }), { minLength: 1, maxLength: 2 }),
    need: fc.integer({ min: 1, max: 2400 }),
    ageMs: fc.oneof(fc.integer({ min: 0, max: 900_000 }), fc.constant(Infinity)),
    ticks: fc.boolean(),
    forming: fc.boolean(),
  });
const arbRangesParams = () =>
  fc.record({
    win: fc.record({ start: unit01(), len: unit01(), focus: fc.boolean() }),
    cuts: fc.array(unit01(), { maxLength: 5 }),
    live: fc.boolean(),
    end: unit01(),
    ages: fc.array(unit01(), { minLength: 7, maxLength: 7 }),
    extra: fc.option(fc.record({ start: unit01(), len: unit01(), end: unit01() }), { nil: null }),
    reads: fc.array(fc.record({ forward: fc.boolean(), x: unit01(), y: unit01(), mode: fc.constantFrom(0, 1), limit: fc.integer({ min: 1, max: 400 }) }), { minLength: 1, maxLength: 4 }),
  });
const arbStoreParams = () => fc.record({ start: unit01(), len: unit01(), end: unit01(), age: unit01(), back: fc.boolean() });
const arbReaderParams = () =>
  fc.record({
    liveWant: fc.integer({ min: 1, max: 600 }),
    hist: fc.array(fc.record({ x: unit01(), mode: fc.constantFrom(0, 1), want: fc.integer({ min: 1, max: 600 }) }), { minLength: 1, maxLength: 2 }),
    snap: fc.option(fc.record({ x: unit01(), end: unit01(), back: fc.boolean() }), { nil: null }),
  });
const arbLoadToParams = () =>
  fc.record({
    live: fc.boolean(),
    x: unit01(),
    mode: fc.constantFrom(0, 1),
    limit: fc.integer({ min: 1, max: 700 }),
    depth: fc.constantFrom(100, 300, 2400),
  });
const arbForwardParams = () => fc.record({ x: unit01(), mode: fc.constantFrom(0, 1), limit: fc.integer({ min: 1, max: 1200 }) });

const failText = (c, faults) => `${c.label}\n  ${faults.join('\n  ')}`;

// --- Task 3.1: connected history ---
//
// Observed on the unfixed code (Node v24.22.1) for connected series built by the generators above:
//   server  getBars live (to = 0) serves the newest `limit` stored rows and a historical cursor the
//           newest `limit` rows at or before it, with the OHLCV putBars received, whatever the order
//           of the putBars chunks. liveServeMode (to = 0) follows its decision table (examples below).
//   ranges  read returns consecutive stored rows ending at the newest bar at or before `end`;
//           readForward returns consecutive stored rows starting at the first bar at or after `from`.
//   store   history-store.read returns a connected snapshot exactly as saved ({k, at, end, rows}).
//   reader  history-reader.page answers ready with consecutive stored rows whose newest bar is the
//           newest at or before the cursor; 3 page calls cost 1–2 remote calls.
//   paging  loadHistory (anchor 'to') answers ready with at most `limit` consecutive bars ending at
//           the newest bar at or before the cursor (short of `limit` only when 100-row pages run out
//           of extra page calls). The forward path (anchor 'from', 2400-row pages) answers ready with
//           a non-empty prefix from the first bar at or after `from`, sometimes short of `limit`
//           after multi-day closures; with 100-row pages it can also time out (not a production
//           shape, so not generated).
//   Weekends, the 17:00 break, Jan 1 / Dec 25, 1–4-day closures, equity overnights and crypto
//   weekend closures stay adjacent everywhere, and the BTCUSD weekend price gap 45963.6 -> 46356.3
//   is served as FXCM reported it.
describe('P0 preservation 3.1: connected history is served, stored and drawn as before (Property 14)', () => {
  let staged;
  let legacyServer;
  let legacyEngine;
  let root;
  let deps;

  before(async () => {
    [staged, legacyServer, legacyEngine] = await Promise.all([stageServer(), legacy.loadLegacyServer(), legacy.loadLegacyEngine()]);
    root = await mkdtemp(path.join(tmpdir(), 'nc-p0-preserve-'));
    deps = {
      curDb: staged.candleDb,
      oldDb: legacyServer.candleDb,
      curRanges: historyRanges,
      oldRanges: legacyEngine.ranges.historyRanges,
      root,
      curStore: historyStore,
      oldStore: legacyEngine.historyStore.historyStore,
      curReader: historyReader,
      oldReader: legacyEngine.historyReader.historyReader,
      curLoad: loadHistory,
      oldLoad: legacyEngine.fxcmFeed.loadHistory,
    };
  });
  after(async () => {
    legacyServer?.closeAll();
    await staged?.cleanup();
    if (root) await rm(root, { recursive: true, force: true });
  });

  /**
   * Property 14: Preservation - Connected history is served, stored and drawn as before
   * **Validates: Requirements 3.1, 3.2, 3.4**
   */
  test('P14 server: getBars (and getConnectedBars once exported) on connected history equals the unfixed getBars, serves the stored OHLCV and keeps the live serve mode', () => {
    fc.assert(
      fc.property(arbServerSpec(), arbServerParams(), (spec, p) => {
        const c = buildCase(spec);
        const { faults } = serverRun(c, p, deps);
        assert.deepEqual(faults, [], failText(c, faults));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Observed decision table of the unfixed liveServeMode for live reads (to = 0).
  const LIVE_TABLE = [
    [{ tf: '15', cachedCount: 100, needBase: 300 }, 'sync'],
    [{ tf: '15', cachedCount: 300, needBase: 300, staleTail: true, ageMs: 0 }, 'sync'],
    [{ tf: '15', cachedCount: 300, needBase: 300, ageMs: 5000 }, 'db'],
    [{ tf: '15', cachedCount: 300, needBase: 300, ageMs: 5000, unsettledClosed: true }, 'swr'],
    [{ tf: '15', cachedCount: 300, needBase: 300, ageMs: 30_000 }, 'swr'],
    [{ tf: '15', cachedCount: 300, needBase: 300, ageMs: 100_000, ticksFlowing: true }, 'swr'],
    [{ tf: '15', cachedCount: 300, needBase: 300, ageMs: 100_000 }, 'sync'],
    [{ tf: '15', cachedCount: 300, needBase: 300, ageMs: Infinity, formingCurrent: true }, 'swr'],
    [{ tf: '15', cachedCount: 250, needBase: 2400, ageMs: 0 }, 'db'],
    [{ tf: '15', cachedCount: 249, needBase: 2400, ageMs: 0 }, 'sync'],
    [{ tf: 'D', cachedCount: 120, needBase: 300, ageMs: 60_000 }, 'db'],
    [{ tf: 'D', cachedCount: 119, needBase: 300, ageMs: 0 }, 'sync'],
    [{ tf: 'D', cachedCount: 120, needBase: 300, ageMs: 500_000 }, 'swr'],
    [{ tf: 'D', cachedCount: 120, needBase: 300, ageMs: 700_000 }, 'sync'],
  ];

  /**
   * Property 14: Preservation - Connected history is served, stored and drawn as before
   * **Validates: Requirements 3.4**
   */
  test('P14 server: the live serve decision (to = 0) equals the unfixed liveServeMode', () => {
    const mode = staged.candleDb.liveServeMode;
    const oldMode = legacyServer.candleDb.liveServeMode;
    for (const [inputs, expected] of LIVE_TABLE) {
      assert.equal(oldMode({ to: 0, ...inputs }), expected, `unfixed table row ${JSON.stringify(inputs)}`);
      assert.equal(mode({ to: 0, ...inputs }), expected, `table row ${JSON.stringify(inputs)}`);
    }
    fc.assert(
      fc.property(
        fc.record({
          tf: fc.constantFrom(...SERVER_TFS),
          cachedCount: fc.integer({ min: 0, max: 400 }),
          needBase: fc.integer({ min: 0, max: 2400 }),
          staleTail: fc.boolean(),
          ageMs: fc.oneof(fc.integer({ min: 0, max: 900_000 }), fc.constantFrom(Infinity, 11_999, 12_000, 44_999, 45_000, 89_999, 90_000, 179_999, 180_000, 599_999, 600_000)),
          ticksFlowing: fc.boolean(),
          formingCurrent: fc.boolean(),
          unsettledClosed: fc.boolean(),
        }),
        inputs => {
          assert.equal(mode({ to: 0, ...inputs }), oldMode({ to: 0, ...inputs }), JSON.stringify(inputs));
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * Property 14: Preservation - Connected history is served, stored and drawn as before
   * **Validates: Requirements 3.1, 3.2**
   */
  test('P14 engine: ranges.put, read and readForward on connected pages equal the unfixed ranges and return consecutive stored rows', () => {
    fc.assert(
      fc.property(arbEngineSpec({ maxBars: 900 }), arbRangesParams(), (spec, p) => {
        const c = buildCase(spec);
        const { faults } = rangesRun(c, p, deps);
        assert.deepEqual(faults, [], failText(c, faults));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * Property 14: Preservation - Connected history is served, stored and drawn as before
   * **Validates: Requirements 3.1, 3.2**
   */
  test('P14 engine: history-store.read of a connected snapshot equals the unfixed read and returns it as saved', async () => {
    await fc.assert(
      fc.asyncProperty(arbEngineSpec({ maxBars: 600 }), arbStoreParams(), async (spec, p) => {
        const c = buildCase(spec);
        const { faults } = await storeRun(c, p, deps);
        assert.deepEqual(faults, [], failText(c, faults));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * Property 14: Preservation - Connected history is served, stored and drawn as before
   * **Validates: Requirements 3.1, 3.2**
   */
  test('P14 engine: history-reader.page on connected history equals the unfixed reader, with the same remote calls and saves', async () => {
    await fc.assert(
      fc.asyncProperty(arbEngineSpec(), arbReaderParams(), async (spec, p) => {
        const c = buildCase(spec);
        const { faults } = await readerRun(c, p, deps);
        assert.deepEqual(faults, [], failText(c, faults));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * Property 14: Preservation - Connected history is served, stored and drawn as before
   * **Validates: Requirements 3.1, 3.2**
   */
  test("P14 engine: loadHistory (anchor 'to') on connected history equals the unfixed paging, with no extra page call", async () => {
    await fc.assert(
      fc.asyncProperty(arbEngineSpec(), arbLoadToParams(), async (spec, p) => {
        const c = buildCase(spec);
        const { faults } = await loadToRun(c, p, deps);
        assert.deepEqual(faults, [], failText(c, faults));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * Property 14: Preservation - Connected history is served, stored and drawn as before
   * **Validates: Requirements 3.1, 3.2**
   */
  test("P14 engine: the forward path of loadHistory (anchor 'from') on connected history equals the unfixed probe, with the same probe cursors", async () => {
    await fc.assert(
      fc.asyncProperty(arbEngineSpec(), arbForwardParams(), async (spec, p) => {
        const c = buildCase(spec);
        const { faults } = await loadForwardRun(c, p, deps);
        assert.deepEqual(faults, [], failText(c, faults));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  // Requirement 3.1 names this gap: FXCM's BTCUSD crypto CFD reopens after a weekend closure at a
  // different price (45963.6 -> 46356.3), and every layer must keep the two candles adjacent with
  // those prices. 'sat' closes one calendar day (connected); 'both' closes two (suspect, so the
  // server reads it live only).
  test('P14: the BTCUSD weekend price gap 45963.6 -> 46356.3 stays adjacent with its prices on every layer', async () => {
    const all = 0.999999;
    for (const days of ['sat', 'both']) {
      const shape = closureShape('crypto-weekend', { symbol: 'BTCUSD', saturday: '2024-01-06', days });
      const c = buildCase({ kind: 'closure', shape, tf: '15', each: 40, seed: 11 });
      assert.equal(c.suspect, days === 'both', `${days}: the closure class is ${shape.cls}`);
      const runs = {
        server: serverRun(c, { cuts: [0.5], newestFirst: true, liveLimit: 600, hist: [{ x: all, mode: 0, limit: 600 }], need: 300, ageMs: 5000, ticks: true, forming: false }, deps),
        ranges: rangesRun(
          c,
          {
            win: { start: 0, len: all, focus: false },
            cuts: [0.5],
            live: false,
            end: 0.5,
            ages: [0, 0.1, 0, 0, 0, 0, 0],
            extra: null,
            reads: [{ forward: false, x: all, mode: 0, limit: 400 }, { forward: true, x: 0, y: all, mode: 0, limit: 400 }],
          },
          deps,
        ),
        store: await storeRun(c, { start: 0, len: all, end: 0.5, age: 0, back: false }, deps),
        reader: await readerRun(c, { liveWant: 300, hist: [{ x: all, mode: 0, want: 300 }], snap: null }, deps),
        loadTo: await loadToRun(c, { live: false, x: all, mode: 0, limit: 700, depth: 300 }, deps),
        loadFrom: await loadForwardRun(c, { x: 0, mode: 0, limit: 1200 }, deps),
      };
      for (const [layer, { faults, outputs }] of Object.entries(runs)) {
        assert.deepEqual(faults, [], `${days} ${layer}: ${failText(c, faults)}`);
        let spanned = 0;
        for (const { label, bars } of outputs) {
          const j = bars.findIndex(b => b.time === c.closure.nextTime);
          if (j <= 0) continue;
          spanned++;
          assert.equal(bars[j - 1].time, c.closure.prevTime, `${days} ${label}: the bar before the reopen is the last bar before the closure`);
          assert.equal(bars[j - 1].close, BTCUSD_WEEKEND_GAP.beforeClose, `${days} ${label}: close before the closure`);
          assert.equal(bars[j].open, BTCUSD_WEEKEND_GAP.afterOpen, `${days} ${label}: open after the closure`);
        }
        assert.ok(spanned > 0, `${days} ${layer}: at least one output spans the closure`);
      }
    }
  });
});

// --- Task 3.2: storage and the response format ---

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ALL_ROWS_TO = Number.MAX_SAFE_INTEGER;

// Every CREATE statement in a candle-db source that targets the `bars` or `meta` table, with
// whitespace collapsed.
function storageDdl(src) {
  const out = [];
  for (const m of src.matchAll(/CREATE\s+[^;]*/gi)) {
    const stmt = m[0].replace(/\s+/g, ' ').trim();
    if (/\b(?:TABLE|INDEX)\b(?:\s+IF\s+NOT\s+EXISTS)?\s+(?:\w+\s+ON\s+)?(?:bars|meta)\b/i.test(stmt)) out.push(stmt);
  }
  return out;
}

// Index just past the brace that closes the one at `open`, skipping strings and template literals.
function closeBrace(src, open) {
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

// Top-level entries of an object literal source `{ a, b: x.y, ...c }`.
function literalEntries(literal) {
  const body = literal.slice(1, -1);
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of body) {
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.map(e => (e.startsWith('...') ? { spread: e.slice(3).trim() } : { key: e.split(':')[0].trim(), expr: e.includes(':') ? e.slice(e.indexOf(':') + 1).trim() : e }));
}

// The `/bars` response body of azure-fxcm/server.mjs, read as text (the module is never imported):
// the object literal passed to JSON.stringify after `await loadBars(ticker, tf, to, depth)` and
// before that body goes into respCache.
function barsResponseLiteral(src) {
  const load = src.indexOf('await loadBars(ticker, tf, to, depth)');
  assert.ok(load > 0, 'server.mjs: the /bars handler calls await loadBars(ticker, tf, to, depth)');
  const cache = src.indexOf('respCache.set(cKey, { body', load);
  assert.ok(cache > load, 'server.mjs: the /bars handler caches the body it built');
  const at = src.indexOf('const body = JSON.stringify(', load);
  assert.ok(at > load && at < cache, 'server.mjs: the /bars body is built with const body = JSON.stringify({...}) between loadBars and respCache');
  const open = src.indexOf('{', at);
  const end = closeBrace(src, open);
  assert.ok(end > open, 'server.mjs: the /bars body literal is balanced');
  return src.slice(open, end);
}

// Builds the /bars body the way server.mjs does, by evaluating its literal with the handler's
// bindings: the server phase, the symbol catalog, the served bars and (after the fix) the gap
// fields, which are empty for a connected read.
function buildBarsBody(literal, { phase, symbols, bars, meta }) {
  const value = vm.runInNewContext(`(${literal})`, { phase, symbols, bars, meta, Object, Array });
  return JSON.stringify(value);
}

function arbPutPlan() {
  return fc.record({
    specs: fc.array(arbServerSpec(), { minLength: 1, maxLength: 3 }),
    cuts: fc.array(fc.array(unit01(), { maxLength: 3 }), { minLength: 3, maxLength: 3 }),
    reputs: fc.array(fc.record({ series: fc.nat(2), a: unit01(), b: unit01() }), { maxLength: 3 }),
    order: fc.array(unit01(), { minLength: 16, maxLength: 16 }),
    touchMeta: fc.array(fc.boolean(), { minLength: 16, maxLength: 16 }),
  });
}

// One putBars plan: each series in chunks (any order, interleaved with the other series) plus
// re-puts of overlapping sub-slices, the shape of the VPS live window, deep pages and refreshes.
function putPlan(p) {
  const seen = new Set();
  const cases = [];
  for (const spec of p.specs) {
    const c = buildCase(spec);
    const key = `${c.symbol}|${c.tf}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cases.push({ ...c, key });
  }
  const ops = [];
  cases.forEach((c, ci) => {
    const n = c.bars.length;
    const cuts = [...new Set(p.cuts[ci].map(x => pickIndex(x, n)))].filter(i => i > 0).sort((a, b) => a - b);
    let a = 0;
    for (const i of [...cuts, n]) {
      if (i > a) ops.push({ ci, rows: c.bars.slice(a, i), label: `chunk ${a}..${i - 1}` });
      a = i;
    }
  });
  for (const r of p.reputs) {
    const ci = r.series % cases.length;
    const n = cases[ci].bars.length;
    const lo = pickIndex(Math.min(r.a, r.b), n);
    const hi = pickIndex(Math.max(r.a, r.b), n);
    ops.push({ ci, rows: cases[ci].bars.slice(lo, hi + 1), label: `re-put ${lo}..${hi}` });
  }
  const keyed = ops.map((op, i) => ({ ...op, sort: p.order[i % p.order.length] + i * 1e-9, touchMeta: p.touchMeta[i % p.touchMeta.length] }));
  keyed.sort((x, y) => x.sort - y.sort);
  return { cases, ops: keyed };
}

// Observed on the unfixed code (Node v24.22.1):
//   putBars  every valid connected row it receives is stored once per (symbol, tf, time). Row
//            counts per symbol and timeframe never fall, equal the number of distinct bar times put
//            so far, and add up to stats().bars whatever the chunk order, the overlapping re-puts
//            and touchMeta; other series never change. After every put, the stored rows read back
//            with the OHLCV that putBars received, the same as the unfixed store.
//   DDL      candle-db creates exactly two tables, `bars` (symbol, tf, time, open, high, low, close,
//            volume DEFAULT 0, PRIMARY KEY (symbol, tf, time), WITHOUT ROWID) and `meta` (symbol, tf,
//            updated_at, PRIMARY KEY (symbol, tf), WITHOUT ROWID), and no index on them.
//   response the /bars handler of server.mjs builds `JSON.stringify({ phase, count: symbols.size,
//            bars })`: exactly the keys phase, count and bars in that order, where phase is the
//            ingestor phase, count the size of the symbol catalog (not the bar count) and bars the
//            served rows. For a connected read the bars equal the unfixed getBars.
describe('P0 preservation 3.2: storage and the response format are unchanged (Property 14)', () => {
  let staged;
  let legacyServer;

  before(async () => {
    [staged, legacyServer] = await Promise.all([stageServer(), legacy.loadLegacyServer()]);
  });
  after(async () => {
    legacyServer?.closeAll();
    await staged?.cleanup();
  });

  /**
   * Property 14: Preservation - Connected history is served, stored and drawn as before
   * (storage and response format)
   * **Validates: Requirements 3.3**
   */
  test('P14 storage: putBars keeps every row, with the same per-series row counts as the unfixed store before and after each put', () => {
    fc.assert(
      fc.property(arbPutPlan(), p => {
        const { cases, ops } = putPlan(p);
        const cur = staged.candleDb.createCandleDB(':memory:');
        const old = legacyServer.candleDb.createCandleDB(':memory:');
        const label = cases.map(c => c.label).join('\n  ');
        try {
          const putTimes = cases.map(() => new Set());
          let before = cases.map(() => 0);
          for (const [step, op] of ops.entries()) {
            const c = cases[op.ci];
            const where = `step ${step} ${c.key} ${op.label} (touchMeta ${op.touchMeta})`;
            for (const db of [cur, old]) db.putBars(c.symbol, c.tf, copyBars(op.rows), { touchMeta: op.touchMeta });
            for (const b of op.rows) putTimes[op.ci].add(b.time);
            const after = cases.map(k => cur.getBars(k.symbol, k.tf, ALL_ROWS_TO, 5000).length);
            const oldAfter = cases.map(k => old.getBars(k.symbol, k.tf, ALL_ROWS_TO, 5000).length);
            assert.deepEqual(after, oldAfter, `${where}: row counts ${after}, unfixed ${oldAfter}\n  ${label}`);
            cases.forEach((k, i) => {
              assert.ok(after[i] >= before[i], `${where}: ${k.key} fell from ${before[i]} to ${after[i]} rows\n  ${label}`);
              assert.equal(after[i], putTimes[i].size, `${where}: ${k.key} holds ${after[i]} rows, ${putTimes[i].size} distinct bars were put\n  ${label}`);
            });
            const total = after.reduce((s, n) => s + n, 0);
            assert.equal(cur.stats().bars, total, `${where}: stats().bars ${cur.stats().bars}, per-series sum ${total}`);
            assert.equal(old.stats().bars, total, `${where}: unfixed stats().bars ${old.stats().bars}, per-series sum ${total}`);
            before = after;
          }
          for (const [i, c] of cases.entries()) {
            const got = json(cur.getBars(c.symbol, c.tf, ALL_ROWS_TO, 5000));
            const want = json(old.getBars(c.symbol, c.tf, ALL_ROWS_TO, 5000));
            assert.deepEqual(got, want, `${c.key}: stored rows differ from the unfixed store\n  ${label}`);
            assert.equal(got.length, c.bars.length, `${c.key}: ${got.length} of ${c.bars.length} rows stored`);
            assert.deepEqual(got.map(OHLCV), c.bars.map(OHLCV), `${c.key}: stored OHLCV differs from the rows put (series ${i})`);
          }
        } finally {
          cur.close();
          old.close();
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * Property 14: Preservation - Connected history is served, stored and drawn as before
   * (storage and response format)
   * **Validates: Requirements 3.3**
   */
  test('P14 storage: the bars and meta DDL in candle-db.mjs equals the unfixed copy', async () => {
    const [src, oldSrc] = await Promise.all([
      readFile(path.join(REPO_ROOT, 'azure-fxcm/candle-db.mjs'), 'utf8'),
      readFile(legacy.legacyPath('azure-fxcm/candle-db.mjs'), 'utf8'),
    ]);
    const ddl = storageDdl(src);
    const oldDdl = storageDdl(oldSrc);
    assert.deepEqual(
      oldDdl.map(s => s.split('(')[0].trim()),
      ['CREATE TABLE IF NOT EXISTS bars', 'CREATE TABLE IF NOT EXISTS meta'],
      'the unfixed candle-db creates exactly the bars and meta tables',
    );
    assert.match(oldDdl[0], /PRIMARY KEY \(symbol, tf, time\) \) WITHOUT ROWID$/);
    assert.match(oldDdl[1], /PRIMARY KEY \(symbol, tf\) \) WITHOUT ROWID$/);
    assert.deepEqual(ddl, oldDdl, 'the bars and meta DDL text is unchanged');
  });

  /**
   * Property 14: Preservation - Connected history is served, stored and drawn as before
   * (storage and response format)
   * **Validates: Requirements 3.6**
   */
  test('P14 response: a /bars response for a connected read has exactly the keys phase, count and bars', async () => {
    const src = await readFile(path.join(REPO_ROOT, 'azure-fxcm/server.mjs'), 'utf8');
    const literal = barsResponseLiteral(src);
    const entries = literalEntries(literal);
    const named = entries.filter(e => e.key);
    assert.deepEqual(named.map(e => e.key), ['phase', 'count', 'bars'], `server.mjs /bars body ${literal}: named keys`);
    assert.equal(named[1].expr, 'symbols.size', `server.mjs /bars body ${literal}: count is the symbol catalog size`);
    // After the fix the gap fields may be spread in (`...meta`); they are empty for connected reads.
    for (const e of entries) if (e.spread) assert.match(e.spread, /^\w+$/, `server.mjs /bars body ${literal}: spread ${e.spread}`);

    const cdb = staged.candleDb;
    const serveHistorical = typeof cdb.serveHistorical === 'function' ? cdb.serveHistorical : null;
    const verdicts = typeof cdb.createGapVerdicts === 'function' ? cdb.createGapVerdicts({}) : null;

    await fc.assert(
      fc.asyncProperty(
        arbServerSpec(),
        fc.record({
          live: fc.boolean(),
          x: unit01(),
          mode: fc.constantFrom(0, 1),
          limit: fc.integer({ min: 1, max: 600 }),
          catalog: fc.integer({ min: 1, max: 400 }),
          phase: fc.constantFrom('ready', 'loading', 'disconnected'),
        }),
        async (spec, p) => {
          const c = buildCase(spec);
          const S = c.bars;
          const cur = staged.candleDb.createCandleDB(':memory:');
          const old = legacyServer.candleDb.createCandleDB(':memory:');
          try {
            for (const db of [cur, old]) db.putBars(c.symbol, c.tf, copyBars(S));
            // Historical reads cut at `suspect` on the fixed server, so a historical read is
            // generated only on a case with connected gaps.
            const to = p.live || c.suspect ? 0 : cursorAt(S, p.x, p.mode);
            const limit = to > 0 ? Math.min(p.limit, countAtOrBefore(S, to)) : p.limit;
            const want = json(old.getBars(c.symbol, c.tf, to, limit));
            let bars;
            let meta = {};
            const fills = [];
            if (to > 0 && serveHistorical) {
              const res = await serveHistorical(
                { db: cur, verdicts, ready: true, fetchRawResult: async (...args) => (fills.push(args), { rows: [], complete: true }) },
                { symbol: c.symbol, tf: c.tf, to, need: limit },
              );
              bars = res?.bars;
              meta = res?.meta ?? {};
            } else if (typeof cur.getConnectedBars === 'function') {
              const res = cur.getConnectedBars(c.symbol, c.tf, to, limit, { cut: to > 0 ? 'suspect' : 'hole' });
              bars = res?.bars;
              assert.equal(res?.gap ?? null, null, `${c.label}: getConnectedBars reports a gap on a connected read`);
            } else {
              bars = cur.getBars(c.symbol, c.tf, to, limit);
            }
            const where = `${c.label}\n  read to=${to ? iso(to) : 0} limit=${limit}`;
            assert.deepEqual(fills, [], `${where}: a connected read asked FXCM`);
            const symbols = new Map(Array.from({ length: p.catalog }, (_, i) => [`S${i}`, { symbol: `S${i}` }]));
            const body = JSON.parse(buildBarsBody(literal, { phase: p.phase, symbols, bars, meta }));
            assert.deepEqual(Object.keys(body), ['phase', 'count', 'bars'], `${where}: response keys`);
            assert.equal(body.phase, p.phase, `${where}: phase`);
            assert.equal(body.count, p.catalog, `${where}: count is the symbol catalog size`);
            assert.deepEqual(body.bars, want, `${where}: served ${span(body.bars)}, the unfixed getBars ${span(want)}`);
          } finally {
            cur.close();
            old.close();
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});

// --- 3.3: non-FXCM keys keep the vendored BarStore.merge (Property 14, Requirement 3.8) ---
//
// Observed on the unfixed code: chunk-P5CV6FJE.js patched with the current vela-patches modules
// (replay, series-guard, in build order) leaves BarStore untouched, so its merge equals the vendored
// merge for every key: dedup by time, the incoming bar wins, sorted ascending, no continuity check,
// so pages with holes and era jumps are joined as they arrive. The fix (design section 11, D4) may
// cut only fxcm| keys, and only through the __ncSeriesGap hook; for every other key the hook
// answers undefined and the patched merge must keep the vendored result. The keys use the provider
// ids the chart registers (chart/providers.js providerSingletons: binance, hyperliquid, coinbase,
// kraken, the cTrader brokers pepperstone, icmarkets and blackbull, and india), plus ctrader and the
// empty provider that CachingDataFeed's cacheKey yields for a bare ticker.

const VELA_P5_CHUNK = 'chunk-P5CV6FJE.js';
const VELA_P5_PATCHES = Object.freeze(['replay', 'series-guard']);
const NON_FXCM_PROVIDERS = Object.freeze(['binance', 'hyperliquid', 'coinbase', 'kraken', 'pepperstone', 'icmarkets', 'blackbull', 'india', 'ctrader', '']);
const INDIA_TICKERS = Object.freeze(['NIFTY', 'BANKNIFTY', 'RELIANCE']);

// Module-scope declarations BarStore may reference: the chunk's key helpers and any nc* helper the
// series-guard fix injects next to `function symbolOf(key)` (none exist on the unfixed chunk).
function barStoreScope(src) {
  const ncFns = [...src.matchAll(/^(?:async[ \t]+)?function[ \t]*\*?[ \t]*(nc[A-Z][\w$]*)[ \t]*\(/gm)].map(m => m[1]);
  const ncVars = [...src.matchAll(/^(?:var|let|const)[ \t]+(nc[A-Z][\w$]*)[ \t]*=/gm)].map(m => m[1]);
  return { functions: [...ncFns, 'seriesKey', 'symbolOf', 'parseSymbol', 'cacheKey'], vars: [...ncVars, 'normName'] };
}

// The Vela series key format (chunk-P5CV6FJE.js seriesKey): provider|ticker|timeframe[|session].
const nonFxcmKey = (provider, ticker, tf, session) => `${provider}|${ticker}|${tf}${session ? `|${session}` : ''}`;

const arbNonFxcmCase = () =>
  fc.record({
    series: arbGappedSeries({ maxEraBars: 30 }),
    keys: fc.array(
      fc.record({
        provider: fc.constantFrom(...NON_FXCM_PROVIDERS),
        india: fc.integer({ min: 0, max: INDIA_TICKERS.length - 1 }),
        session: fc.constantFrom(undefined, 'extended'),
      }),
      { minLength: 1, maxLength: 2 },
    ),
    ops: fc.array(
      fc.record({ key: fc.nat(1), a: unit01(), b: unit01(), revise: fc.boolean(), cover: fc.boolean(), get: fc.boolean() }),
      { minLength: 1, maxLength: 8 },
    ),
  });

describe('P0 preservation 3.3: BarStore.merge is unchanged for non-FXCM keys (Property 14)', () => {
  const hookCalls = [];
  // Design section 10: the FXCM provider answers fxcm| keys and returns undefined for every other key.
  const seriesGap = (key, prevTime, nextTime) => {
    hookCalls.push(String(key));
    if (!String(key).startsWith('fxcm|')) return undefined;
    return isEraJump(prevTime, nextTime) ? 'hole' : 'connected';
  };
  let savedHook;
  let Vendored;
  let PatchedNoHook;
  let PatchedHook;
  let hookCtx;

  before(() => {
    savedHook = Object.getOwnPropertyDescriptor(globalThis, '__ncSeriesGap');
    globalThis.__ncSeriesGap = seriesGap;
    const vendoredSrc = readVendoredChunk(VELA_P5_CHUNK);
    const patchedSrc = patchedChunk(VELA_P5_CHUNK, VELA_P5_PATCHES);
    Vendored = loadClass(vendoredSrc, 'BarStore', { ...barStoreScope(vendoredSrc) });
    PatchedNoHook = loadClass(patchedSrc, 'BarStore', { ...barStoreScope(patchedSrc) });
    hookCtx = createVelaContext({ globals: { __ncSeriesGap: seriesGap } });
    PatchedHook = loadClass(patchedSrc, 'BarStore', { context: hookCtx, ...barStoreScope(patchedSrc) });
  });
  after(() => {
    if (savedHook) Object.defineProperty(globalThis, '__ncSeriesGap', savedHook);
    else delete globalThis.__ncSeriesGap;
  });

  // Observed (unfixed): for generated pages of series with closures, suspect gaps and holes on every
  // grid timeframe, merged in any order into one or two non-FXCM keys, every merge return value,
  // get() result and coveredFromOf() value of the patched BarStore (with and without the hook)
  // deep-equals the vendored BarStore's, and a page from each side of a hole is joined into one
  // series that keeps both eras.
  test('P14 vela: patched BarStore.merge deep-equals the vendored merge for non-fxcm| keys, with no hook and with a hook that answers undefined', () => {
    assert.equal(vm.runInContext('typeof globalThis.__ncSeriesGap', hookCtx), 'function', 'the hook is the vm global of the hook context');
    let joinedHoles = 0;
    fc.assert(
      fc.property(arbNonFxcmCase(), ({ series, keys, ops }) => {
        const S = series.bars;
        const keyList = keys.map(k => nonFxcmKey(k.provider, k.provider === 'india' ? INDIA_TICKERS[k.india] : series.symbol, series.tf, k.session));
        const stores = { vendored: new Vendored(), noHook: new PatchedNoHook(), hook: new PatchedHook() };
        const hookBefore = hookCalls.length;
        const label = `${series.symbol} ${series.tf} ${span(S)} gaps=${JSON.stringify(series.gaps.map(g => [g.kind, g.units]))} keys=${JSON.stringify(keyList)}`;
        ops.forEach((op, i) => {
          const key = keyList[op.key % keyList.length];
          const lo = pickIndex(Math.min(op.a, op.b), S.length + 1);
          const hi = Math.max(lo, pickIndex(Math.max(op.a, op.b), S.length + 1));
          // A revised page changes volume, so the incoming-wins rule is visible in the result.
          const page = S.slice(lo, hi).map(b => (op.revise ? { ...b, volume: (b.volume ?? 0) + i + 1 } : { ...b }));
          const where = `${label}\n  op ${i}: merge(${key}, ${span(page)})`;
          const out = {};
          for (const [name, store] of Object.entries(stores)) {
            out[name] = { merged: plain(store.merge(key, page.map(b => ({ ...b })))) };
            if (op.cover && page.length) store.markCovered(key, page[0].time);
            out[name].covered = store.coveredFromOf(key) ?? null;
            if (op.get) out[name].got = plain(store.get(key) ?? []);
          }
          assert.deepStrictEqual(out.noHook, out.vendored, `${where}: patched (no hook) differs from vendored`);
          assert.deepStrictEqual(out.hook, out.vendored, `${where}: patched (hook answers undefined) differs from vendored`);
        });
        for (const key of new Set(keyList)) {
          const want = plain(stores.vendored.get(key) ?? []);
          assert.deepStrictEqual(plain(stores.noHook.get(key) ?? []), want, `${label}: final ${key} (no hook)`);
          assert.deepStrictEqual(plain(stores.hook.get(key) ?? []), want, `${label}: final ${key} (hook)`);
          // Observed invariant: the vendored merge is a sorted, time-deduplicated union, never cut.
          for (let j = 1; j < want.length; j++) assert.ok(want[j - 1].time < want[j].time, `${label}: ${key} sorted at row ${j}`);
          if (series.gaps.some(g => g.kind === 'hole' && want.some(b => b.time === g.prevTime) && want.some(b => b.time === g.nextTime))) joinedHoles += 1;
        }
        for (const k of hookCalls.slice(hookBefore)) assert.ok(!k.startsWith('fxcm|'), `${label}: hook consulted for ${k}`);
      }),
      { numRuns: NUM_RUNS },
    );
    assert.ok(joinedHoles > 0, 'some generated cases join pages from both sides of a hole into one non-FXCM series');
  });
});

// --- 3.4: Replay on connected history and live streaming (Property 15, Requirements 3.5, 3.7, 3.8) ---
//
// Three layers, each run on connected FXCM history only (no hole, forward chunks that always come
// back with bars far from the live edge, lower-timeframe switches whose bars reach the cut, and
// intraday timeframes on the UTC grid where time + tfMs is the FXCM period end):
//   vela      the Replay methods that vela-patches/replay.mjs adds to EngineOrchestrator
//             (replayLoadForward, replayLoadMore, canChangeReplayResolution, ...) plus the patched
//             replayStep and completeReveal, bound to the fake controller of helpers/vela-patch.mjs
//             in the chunk patched with the current modules, next to the same methods from the
//             unfixed modules (helpers/p0-legacy.mjs legacyPatchedChunk), autoplaying the queue.
//   wrapper   desktop/macos/tv-replay.js in vm next to its unfixed copy, on a fake orchestrator that
//             models the Vela carry like E10 and the atomic exit like E8c: user start, steps,
//             timeframe switches without a step and the user exit.
//   provider  desktop/macos/fxcm-provider.js in helpers/fxcm-harness.mjs with one chart in Replay
//             and one live chart: live patches, reconciles (confirmations) and heals during Replay.
// The series hooks the fix consults are installed in the form the fixed provider answers them for
// connected history (design sections 10–12): __ncSeriesGap 'connected', __ncSeriesForwardEnd
// undefined (no definite end), __ncSeriesBarEnd the UTC-grid period end; undefined for other keys.

const REPLAY_TFS = Object.freeze(['1', '5', '15', '30', '60']);
const replayTfMs = tf => Number(tf) * MINUTE_MS;
const REPLAY_HOOK_NAMES = Object.freeze(['__ncSeriesGap', '__ncSeriesForwardEnd', '__ncSeriesBarEnd']);
const REPLAY_HOOKS = Object.freeze({
  __ncSeriesGap(key, prevTime, nextTime) {
    if (!String(key).startsWith('fxcm|')) return undefined;
    return isEraJump(prevTime, nextTime) ? 'hole' : 'connected';
  },
  __ncSeriesForwardEnd() {
    return undefined;
  },
  __ncSeriesBarEnd(key, time) {
    const [provider, , tf] = String(key).split('|');
    if (provider !== 'fxcm' || !REPLAY_TFS.includes(tf) || !Number.isFinite(time)) return undefined;
    const step = replayTfMs(tf);
    return Math.floor(time / step) * step + step;
  },
});

// Member names declared directly in the EngineOrchestrator class body, and the methods the
// vela-patches modules add to it (the same discovery as E7, so the fixed controller binds too).
function orchestratorMembers(src) {
  const { bodyStart, end } = locateClass(src, 'EngineOrchestrator');
  const names = new Set();
  for (const m of src.slice(bodyStart, end).matchAll(/^ {2}(?:static\s+)?(?:async\s+)?(?:\*\s*)?(?:(?:get|set)\s+)?([A-Za-z_$][\w$]*)\s*\(/gm)) names.add(m[1]);
  for (const kw of ['if', 'for', 'while', 'switch', 'catch', 'function', 'return']) names.delete(kw);
  return names;
}
function addedReplayMethods(patched, vendored) {
  const before = orchestratorMembers(vendored);
  return [...orchestratorMembers(patched)].filter(n => {
    if (before.has(n)) return false;
    try {
      extractMethod(patched, 'EngineOrchestrator', n);
      return true;
    } catch {
      return false;
    }
  });
}
// Module-scope helpers the patched methods may reference (as velaScopeOf in E4/E7).
function replayScopeOf(src) {
  return {
    functions: [...[...src.matchAll(/^(?:async[ \t]+)?function[ \t]*\*?[ \t]*(nc[A-Z][\w$]*)[ \t]*\(/gm)].map(m => m[1]), 'symbolOf', 'seriesKey', 'parseSymbol', 'cacheKey'],
    vars: [...[...src.matchAll(/^(?:var|let|const)[ \t]+(nc[A-Z][\w$]*)[ \t]*=/gm)].map(m => m[1]), 'normName'],
  };
}

// A provider range answer over the sorted pool: anchor 'from' gives the first `limit` bars in
// [from, to]; otherwise the newest `limit` bars in [from, to]. Other timeframes (the lower-timeframe
// check) get FXCM-grid bars that end at the requested `to`, so they connect to the cut.
function replayRangeAnswer(pool, tf, symbol) {
  return (market, range = {}) => {
    const mtf = String(market?.timeframe);
    if (mtf !== tf) {
      const to = Number.isFinite(range.to) ? range.to + 1 : FIXTURE_NOW;
      return makeBars({ symbol, tf: mtf, to, count: Math.max(1, Math.min(range.limit ?? 300, 300)), seed: 17 });
    }
    const lo = Number.isFinite(range.from) ? countAtOrBefore(pool, range.from - 1) : 0;
    const hi = countAtOrBefore(pool, Number.isFinite(range.to) ? range.to : Infinity);
    if (range.anchor === 'from') return copyBars(pool.slice(lo, Math.min(hi, lo + (range.limit ?? Infinity))));
    return copyBars(pool.slice(Math.max(lo, range.limit != null ? hi - range.limit : 0), hi));
  };
}

const VELA_REPLAY_BEAT_MS = 50;
const VELA_POOL_BARS = 4500;
const VELA_POOL_TO = Date.UTC(2026, 10, 20);

// Autoplay one connected case on one patched chunk: one replayStep per beat on the fake clock (as
// replayAdvance steps a bar without ticks), with an optional replayLoadMore (Replay backfill) and an
// optional canChangeReplayResolution at given beats. Returns everything the controller recorded.
// The methods are extracted from the chunk and compiled once per source (bindMethods on a
// template), and copied onto each new fake controller. The vm context's timers and clock delegate
// to the fake timers of the controller that runs, so every run starts on its own fresh clock.
// `hooks` are the vm globals for the series hooks (default REPLAY_HOOKS; {} installs none).
function compileReplayMethods(src, vendored, hooks = REPLAY_HOOKS) {
  const names = [...new Set([...addedReplayMethods(src, vendored), 'replayStep', 'completeReveal'])];
  const scope = replayScopeOf(src);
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
  const { context } = bindMethods(template, src, {
    names,
    functions: scope.functions,
    vars: scope.vars,
    timers,
    globals: { ...hooks, isDataUnavailableError, isVariableDurationTimeframe },
  });
  const descriptors = Object.fromEntries(names.map(n => [n, Object.getOwnPropertyDescriptor(template, n)]));
  return {
    names,
    context,
    bind(ctrl) {
      active.timers = ctrl.timers;
      context.__logs.length = 0;
      Object.defineProperties(ctrl, descriptors);
    },
  };
}

async function velaReplayRun(methods, c) {
  const ctrl = createFakeReplayController({
    market: { symbol: `FXCM:${c.symbol}`, timeframe: c.tf, bars: c.revealed.length },
    rawBars: copyBars(c.revealed),
    replayQueue: copyBars(c.queue),
    replayPlaying: true,
    loadRange: replayRangeAnswer(c.pool, c.tf, c.symbol),
  });
  ctrl.replayTickFetches = new Map();
  ctrl.replayTickSource = null;
  methods.bind(ctrl);
  const { context } = methods;
  const trace = [];
  const results = [];
  for (let beat = 1; beat <= c.beats && ctrl.replayQueue; beat++) {
    if (beat === c.loadMoreAt) results.push({ beat, loadMore: plain(await ctrl.replayLoadMore(c.loadMoreBars)) });
    if (beat === c.checkAt) results.push({ beat, check: plain(await ctrl.canChangeReplayResolution(c.checkTf)) });
    ctrl.replayStep();
    await ctrl.timers.advance(VELA_REPLAY_BEAT_MS);
    trace.push([ctrl.rawBars.length, ctrl.rawBars.at(-1)?.time ?? null, ctrl.replayQueue?.length ?? null, ctrl.replayForwardExhausted]);
  }
  await ctrl.timers.advance(10_000);
  return {
    trace,
    results,
    rawBars: plain(ctrl.rawBars),
    queue: ctrl.replayQueue ? plain(ctrl.replayQueue) : null,
    exhausted: ctrl.replayForwardExhausted,
    calls: ctrl.calls,
    events: ctrl.events.emitted,
    loads: ctrl.feed.loadRange.calls,
    pendingTimers: ctrl.timers.pending().length,
    logs: context.__logs.map(l => `${l.level}: ${l.args.join(' ')}`),
  };
}

// The path of the first difference between two values, with both values there.
function firstDiff(a, b, at = '') {
  if (isDeepStrictEqual(a, b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) {
      const i = a.findIndex((x, j) => !isDeepStrictEqual(x, b[j]));
      if (i < 0 || i >= Math.min(a.length, b.length)) return { at: `${at}.length`, got: a.length, want: b.length };
    }
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const d = firstDiff(a[k], b[k], `${at}${Array.isArray(a) ? `[${k}]` : `.${k}`}`);
      if (d) return d;
    }
  }
  return { at: at || '(value)', got: a, want: b };
}

// Field-by-field differences of two runs, each with the path of its first difference.
function replayRunDiff(got, want, fields) {
  const out = [];
  for (const f of fields) {
    const d = firstDiff(got[f], want[f], f);
    if (d) out.push(`${d.at}: ${JSON.stringify(d.got)?.slice(0, 300)} vs unfixed ${JSON.stringify(d.want)?.slice(0, 300)}`);
  }
  return out;
}

const arbVelaReplaySpec = () =>
  fc.record({
    tf: fc.constantFrom(...REPLAY_TFS),
    start: unit01(),
    revealed: fc.integer({ min: 30, max: 300 }),
    queue: fc.integer({ min: 20, max: 260 }),
    extra: fc.integer({ min: 0, max: 200 }),
    loadMore: fc.option(fc.record({ at: unit01(), bars: fc.integer({ min: 200, max: 1400 }) }), { nil: null }),
    check: fc.option(fc.record({ at: unit01(), tf: fc.constantFrom(...REPLAY_TFS) }), { nil: null }),
  });

// tv-replay.js in vm with a fixed clock, tracked real timers and the series hooks as context
// globals and window properties (as E10 loads it). One api per source; every test chart is new.
function loadTvReplaySource(text, filename, { now, timers }) {
  class ClockDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(now);
      else super(...args);
    }
    static now() {
      return now;
    }
  }
  const window = Object.assign(new EventTarget(), { __ncActiveWorkspace: null, ...REPLAY_HOOKS });
  const document = Object.assign(new EventTarget(), { readyState: 'complete', querySelector: () => null });
  vm.runInNewContext(text, { window, document, setTimeout: timers.set, clearTimeout: timers.clear, Map, Set, Date: ClockDate, Math, Number, String, Array, Boolean, ...REPLAY_HOOKS }, { filename });
  return window.__ncTvReplay;
}

function createTrackedTimers() {
  const handles = new Set();
  return {
    set(fn, ms, ...args) {
      const h = setTimeout(() => {
        handles.delete(h);
        fn(...args);
      }, ms);
      handles.add(h);
      return h;
    },
    clear(h) {
      handles.delete(h);
      clearTimeout(h);
    },
    clearAll() {
      for (const h of handles) clearTimeout(h);
      handles.clear();
    },
    get size() {
      return handles.size;
    },
  };
}

const settleReplayVm = async () => {
  await new Promise(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve));
};
const replayBar = b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });

// One Replay chart for tv-replay.js: a fake XAUUSD·FXCM orchestrator whose feed answers every range
// from `pools[timeframe]` (bounded like the provider), whose setMarket and replayStart model the
// Vela carry (E10), whose replayStep reveals the queue head like the vendored step, and which has
// the members the atomic exit uses (E8c). `log` records everything the wrapper makes it do.
function tvReplayChart(api, c) {
  const symbol = `FXCM:${c.symbol}`;
  const pool = tf => c.pools[String(tf)] ?? [];
  const log = [];
  const loads = [];
  let vp = { barSpacing: 9, rightOffset: 6 };
  const pp = { manualScale: null, scale: { min: 0, max: 1 }, scaleTarget: { min: 0, max: 1 }, initialized: true };
  const r = {
    bars: [],
    input: { el: { addEventListener() {} } },
    coords: { width: 1280, spacingScale: 1, getViewport: () => ({ ...vp }), setViewport(next) { vp = { ...next }; } },
    scene: { panes: new Map([['price', pp]]), style: { margins: { right: 10 } } },
    applyViewport(next) { vp = { ...next }; },
    computeScales() {
      let lo = Infinity;
      let hi = -Infinity;
      for (const b of r.bars) {
        if (b.low < lo) lo = b.low;
        if (b.high > hi) hi = b.high;
      }
      pp.scaleTarget = { min: lo, max: hi };
    },
    easeScales() {},
    setBars(next) { r.bars = next; },
    axisScaleButtons: { reposition() {} },
    scheduler: { invalidate() {} },
    emitViewportChange() {},
  };
  const chart = { market: { symbol, timeframe: c.startTf }, renderer: { renderer: r, set() {} } };
  const o = {
    generation: 1,
    config: { market: { symbol, timeframe: c.startTf, bars: 500 }, live: true },
    rawBars: copyBars(c.window),
    replayQueue: null,
    replayLoading: null,
    replayCarrying: null,
    replayDepth: null,
    replayForming: null,
    replayForwardExhausted: false,
    feed: {
      loadRange(market, range = {}) {
        const all = pool(market?.timeframe);
        const lo = Number.isFinite(range.from) ? countAtOrBefore(all, range.from - 1) : 0;
        const hi = countAtOrBefore(all, Number.isFinite(range.to) ? range.to : Infinity);
        const rows = range.anchor === 'from' ? all.slice(lo, Math.min(hi, lo + (range.limit ?? Infinity))) : all.slice(Math.max(lo, range.limit != null ? hi - range.limit : 0), hi);
        loads.push({ timeframe: String(market?.timeframe), range: { ...range }, answered: span(rows) });
        return Promise.resolve(rows.map(replayBar));
      },
    },
    events: {
      emit(ev, p) {
        log.push({ ev, tf: o.config.market.timeframe, reason: p?.reason, cursorTime: p?.cursorTime, anchorEnd: p?.anchorEnd, partial: p?.partial, remaining: p?.remaining });
      },
    },
    barIntervalMs() {
      return replayTfMs(this.config.market.timeframe ?? '60');
    },
    setBarSeries(next, opts) {
      log.push({ ev: 'setBarSeries', n: next.length, first: next[0]?.time ?? null, last: next.at(-1)?.time ?? null, preserveView: opts?.preserveView ?? null });
      this.rawBars = next;
      r.setBars(next);
    },
    prefetchTicks() {
      log.push({ ev: 'prefetchTicks' });
    },
    replayLoadForward() {
      log.push({ ev: 'replayLoadForward', queue: this.replayQueue?.length ?? null });
      return Promise.resolve(0);
    },
    clearReplayTimer() {
      log.push({ ev: 'clearReplayTimer' });
    },
    dropTickFetches() {},
    restartBarConsumers() {
      log.push({ ev: 'restartBarConsumers' });
    },
    startLive() {
      log.push({ ev: 'startLive' });
    },
    stopLive() {
      log.push({ ev: 'stopLive' });
    },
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
    // The vendored step without ticks: the queue head completes a developing bar or is appended.
    replayStep() {
      if (!this.replayQueue?.length) return false;
      const bar = this.replayQueue.shift();
      const last = this.rawBars.at(-1);
      this.setBarSeries(last && last.time === bar.time ? [...this.rawBars.slice(0, -1), bar] : [...this.rawBars, bar]);
      this.events.emit('replay:step', { cursorTime: bar.time, remaining: this.replayQueue.length });
      return true;
    },
    endReplay(reason) {
      log.push({ ev: 'vendoredEndReplay', reason });
      this.replayQueue = null;
    },
    async loadReplayWindowAt() {
      return null;
    },
    // Vela setMarket + loadMarketInner for a Replay timeframe switch (E10 model).
    async setMarket(next = {}) {
      const revealedEnd = this.replayQueue && this.rawBars.length > 0 ? this.rawBars[this.rawBars.length - 1].time + this.barIntervalMs() : null;
      if (revealedEnd != null) this.endReplay(null, { restore: false, resume: false });
      this.generation += 1;
      const gen = this.generation;
      if (next.timeframe !== undefined) {
        this.config.market.timeframe = next.timeframe;
        chart.market.timeframe = next.timeframe;
      }
      if (revealedEnd == null) {
        this.rawBars = copyBars(pool(this.config.market.timeframe));
        return;
      }
      const win = await this.loadReplayWindowAt(revealedEnd, gen);
      if (this.generation !== gen) return;
      if (Array.isArray(win) && win.length > 0) this.setBarSeries(win);
      const carryFrom = revealedEnd - this.barIntervalMs();
      if (this.rawBars.length > 0 && carryFrom >= this.rawBars[0].time) await this.replayStart({ from: carryFrom });
    },
  };
  chart.orchestrator = o;
  r.bars = o.rawBars;
  api.installTvReplayOnChart(chart);
  const snap = label => {
    const st = chart.__ncTvReplayState;
    return {
      label,
      tf: String(o.config.market.timeframe),
      anchorEnd: st.anchorEnd,
      partial: st.partial,
      carrying: st.carrying,
      exiting: st.exiting,
      revealed: (o.rawBars ?? []).map(replayBar),
      queueHead: o.replayQueue?.[0]?.time ?? null,
      queueLength: o.replayQueue?.length ?? null,
      queueTail: o.replayQueue?.at(-1)?.time ?? null,
      forwardExhausted: o.replayForwardExhausted,
    };
  };
  return { chart, o, log, loads, snap };
}

// Start Replay at the user cut, apply the ops (steps and timeframe switches without a step), then
// optionally exit. Returns the snapshots, the wrapper's log and every range request.
async function tvReplayRun(api, c, timers) {
  const run = tvReplayChart(api, c);
  const { o, snap } = run;
  const steps = [];
  try {
    await o.replayStart({ from: c.cutTime });
    await settleReplayVm();
    steps.push({ op: 'start', ...snap(`start ${c.startTf}`) });
    for (const op of c.ops) {
      const before = steps.at(-1);
      if (op.kind === 'step') {
        for (let k = 0; k < op.n; k++) o.replayStep();
        await settleReplayVm();
        steps.push({ op: 'step', n: op.n, before: before.anchorEnd, ...snap(`step ×${op.n} on ${before.tf}`) });
      } else {
        if (op.tf === String(o.config.market.timeframe)) continue;
        await o.setMarket({ timeframe: op.tf });
        await settleReplayVm();
        steps.push({ op: 'switch', before: before.anchorEnd, ...snap(`switch ${before.tf} -> ${op.tf}`) });
      }
    }
    if (c.exit) {
      o.endReplay('stopped', { restore: true, resume: true });
      await settleReplayVm();
      await settleReplayVm();
      steps.push({ op: 'exit', ...snap('exit') });
    }
  } finally {
    timers.clearAll();
  }
  // Arrays built inside each vm context carry that context's prototypes; compare them as JSON.
  return json({ steps, log: run.log, loads: run.loads });
}

// Cut bars for the wrapper: mid-session on Tue–Thu (03:00–18:59Z, far from the New York 17:00
// break and the weekend), where every intraday timeframe has the bar that ends at the anchor.
const TV_CUT_DAYS = Object.freeze([2, 3, 8, 9, 10]);
const TV_POOL_RANGE = Object.freeze({ '1': ['2026-11-30', '2026-12-12'], other: ['2026-10-01', '2026-12-12'] });

const arbTvReplaySpec = () =>
  fc.record({
    startTf: fc.constantFrom(...REPLAY_TFS),
    day: fc.constantFrom(...TV_CUT_DAYS),
    minute: fc.integer({ min: 3 * 60, max: 18 * 60 + 59 }),
    ops: fc.array(
      fc.oneof(
        fc.record({ kind: fc.constant('step'), n: fc.integer({ min: 1, max: 4 }) }),
        fc.record({ kind: fc.constant('switch'), tf: fc.constantFrom(...REPLAY_TFS) }),
      ),
      { maxLength: 5 },
    ),
    exit: fc.boolean(),
  });

// Observed invariants of the unfixed wrapper on these cases, returned as fault strings.
function tvReplayFaults(c, run) {
  const faults = [];
  for (const s of run.steps) {
    if (s.op === 'exit') continue;
    if (!Number.isFinite(s.anchorEnd)) {
      faults.push(`${s.label}: anchorEnd ${s.anchorEnd}`);
      continue;
    }
    // No future peek: no revealed bar opens at or after the anchor.
    const late = s.revealed.filter(b => b.time >= s.anchorEnd);
    if (late.length) faults.push(`${s.label}: ${late.length} revealed bar(s) open at or after anchorEnd ${iso(s.anchorEnd)}`);
    // A switch without a step keeps the anchor; a step moves it to the end of the newest revealed bar.
    if (s.op === 'switch' && s.anchorEnd !== s.before) faults.push(`${s.label}: anchorEnd ${iso(s.anchorEnd)}, was ${iso(s.before)} (no step was taken)`);
    if (s.op === 'step' && s.revealed.length && s.anchorEnd !== s.revealed.at(-1).time + replayTfMs(s.tf)) faults.push(`${s.label}: anchorEnd ${iso(s.anchorEnd)}, not the end of the newest revealed bar`);
    if (s.op === 'start' && (s.revealed.at(-1)?.time !== c.cutTime || s.anchorEnd !== c.cutTime + replayTfMs(c.startTf))) faults.push(`${s.label}: the user cut reveals up to ${iso(s.revealed.at(-1)?.time)} with anchorEnd ${iso(s.anchorEnd)}, expected the cut bar ${iso(c.cutTime)}`);
  }
  if (c.exit) {
    const exitAt = run.log.findIndex(x => x.ev === 'clearReplayTimer');
    const after = exitAt < 0 ? [] : run.log.slice(exitAt);
    const tail = run.loads.filter(l => l.range.to === undefined && l.range.from === undefined);
    const swaps = after.filter(x => x.ev === 'setBarSeries');
    const live = c.pools[String(run.steps.at(-2)?.tf ?? c.startTf)];
    if (tail.length !== 1) faults.push(`exit: ${tail.length} live-tail fetches, expected 1`);
    if (swaps.length !== 1 || swaps[0].last !== live.at(-1).time) faults.push(`exit: ${swaps.length} setBarSeries after the exit (${JSON.stringify(swaps)}), expected one with the live tail ending ${iso(live.at(-1).time)}`);
    const startLive = after.findIndex(x => x.ev === 'startLive');
    if (startLive < 0 || startLive < after.findIndex(x => x.ev === 'setBarSeries')) faults.push('exit: startLive does not follow the swap');
    if (!after.some(x => x.ev === 'replay:end')) faults.push('exit: no replay:end');
    if (run.steps.at(-1).queueLength !== null) faults.push(`exit: the queue is ${run.steps.at(-1).queueLength}, not cleared`);
  }
  return faults;
}

// Provider part: XAUUSD·FXCM 5m, 300 official bars with the forming bar at 16:30Z. Two charts: one in
// Replay (an old slice of the series revealed, the rest queued) and one live chart that applies the
// live bars like Vela; Vela ignores live bars on the Replay chart.
const PROVIDER_REPLAY_FORMING = Date.UTC(2026, 11, 22, 16, 30);
const r2 = v => Math.round(v * 100) / 100;

const arbProviderReplaySpec = () =>
  fc.record({
    seed: fc.integer({ min: 1, max: 0x7fffffff }),
    revealed: fc.integer({ min: 20, max: 280 }),
    events: fc.array(
      fc.record({
        dt: fc.integer({ min: 100, max: 90_000 }),
        bid: fc.integer({ min: -30, max: 30 }),
        confirm: fc.option(fc.record({ close: fc.integer({ min: -40, max: 40 }), volume: fc.integer({ min: 1, max: 80 }) }), { nil: null }),
        timers: fc.boolean(),
      }),
      { minLength: 1, maxLength: 8 },
    ),
  });

async function providerReplayRun(p) {
  const rows = makeBars({ symbol: 'XAUUSD', tf: '5', to: PROVIDER_REPLAY_FORMING + 5 * MINUTE_MS, count: 300, seed: p.seed });
  const h = await createFxcmHarness({
    now: PROVIDER_REPLAY_FORMING + 5 * MINUTE_MS - 20_000,
    random: () => 0.5,
    series: { 'XAUUSD:5': rows },
    cells: [
      { symbol: 'FXCM:XAUUSD', timeframe: '5', bars: rows, replay: true, id: 'replay' },
      { symbol: 'FXCM:XAUUSD', timeframe: '5', bars: rows, id: 'live' },
    ],
  });
  const [replayCell, liveCell] = h.cells;
  h.store.seed('XAUUSD', '5', rows);
  await h.provider.getBars('XAUUSD', '5', {});
  // The Replay chart shows an old slice and holds the rest of the tape in its queue.
  const revealed = rows.slice(0, p.revealed);
  const queue = rows.slice(p.revealed);
  replayCell.orchestrator.rawBars = copyBars(revealed);
  replayCell.orchestrator.replayQueue = copyBars(queue);
  replayCell.clearSpies();
  const sub = h.subscribe('XAUUSD', '5', { onBar: b => liveCell.applyBar(b) });
  let bid = rows.at(-1).close;
  let confirmations = 0;
  for (const e of p.events) {
    bid = r2(bid + e.bid * 0.05);
    h.clock.advance(e.dt);
    h.ticks.push({ ticker: 'XAUUSD', bid, time: h.clock.now() - 50 });
    await h.timers.runPoll();
    await h.settle();
    const live = liveCell.bars;
    if (e.confirm && live.length >= 3 && h.timers.others(50).length) {
      // The reconcile after a rollover is answered with an official closed bar (a confirmation
      // that differs from the client bar) and the official forming bar.
      const closed = live.at(-2);
      const close = r2(closed.close + e.confirm.close * 0.05);
      const official = { ...closed, high: Math.max(closed.high, close), low: Math.min(closed.low, close), close, volume: Number(closed.volume || 0) + e.confirm.volume };
      const forming = live.at(-1);
      const next = { time: forming.time, open: close, high: Math.max(close, bid), low: Math.min(close, bid), close: bid, volume: 3 };
      h.native.respond('bars', q => (q.tf === '5' && q.limit === '3' ? { phase: 'ready', bars: [live.at(-3), official, next] } : undefined));
      await h.timers.runOthers(50);
      await h.settle();
      h.native.respond('bars', null);
      confirmations += 1;
    }
    if (e.timers) {
      // Every other pending timer once: reconciles, settle tries, stale heals and warm queue.
      await h.timers.runOthers();
      await h.settle();
    }
    await h.idle.flush();
    await h.settle();
  }
  return { h, rows, replayCell, liveCell, sub, revealed, queue, confirmations };
}

describe('P0 preservation 3.4: Replay on connected history and live streaming are unchanged (Property 15)', () => {
  const saved = new Map();
  const timers = createTrackedTimers();
  let curMethods;
  let oldMethods;
  let velaPools;
  let tvPools;
  let tvCur;
  let tvOld;

  before(async () => {
    for (const name of REPLAY_HOOK_NAMES) {
      saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      globalThis[name] = REPLAY_HOOKS[name];
    }
    const vendoredSrc = readVendoredChunk(VELA_P5_CHUNK);
    curMethods = compileReplayMethods(patchedChunk(VELA_P5_CHUNK, VELA_P5_PATCHES), vendoredSrc);
    oldMethods = compileReplayMethods(await legacy.legacyPatchedChunk(VELA_P5_CHUNK, [...VELA_P5_PATCHES]), vendoredSrc);
    velaPools = Object.fromEntries(REPLAY_TFS.map((tf, i) => [tf, makeBars({ symbol: 'XAUUSD', tf, to: VELA_POOL_TO, count: VELA_POOL_BARS, seed: 151 + i })]));
    tvPools = Object.fromEntries(
      REPLAY_TFS.map((tf, i) => {
        const [from, to] = TV_POOL_RANGE[tf] ?? TV_POOL_RANGE.other;
        return [tf, makeBars({ symbol: 'XAUUSD', tf, from, to, seed: 161 + i })];
      }),
    );
    const tvLive = new URL('../macos/tv-replay.js', import.meta.url);
    const [curText, oldText] = await Promise.all([readFile(tvLive, 'utf8'), readFile(legacy.legacyPath(legacy.TV_REPLAY_SCRIPT), 'utf8')]);
    tvCur = loadTvReplaySource(curText, fileURLToPath(tvLive), { now: FIXTURE_NOW, timers });
    tvOld = loadTvReplaySource(oldText, legacy.legacyPath(legacy.TV_REPLAY_SCRIPT), { now: FIXTURE_NOW, timers });
  });
  after(() => {
    timers.clearAll();
    for (const [name, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  });

  // Observed on the unfixed code: autoplay over the queue of a connected XAUUSD·FXCM intraday tape
  // reveals one bar per beat; once 160 or fewer bars are queued, replayLoadForward requests
  // {from: queue tail + 1, to: now, limit: 1200, anchor: 'from'}, the chunk comes back with bars far
  // from the live edge, is appended (replay:queue) and forward loading stays open
  // (replayForwardExhausted false), so Replay never ends, pauses or stalls and no timer is left.
  // replayLoadMore prepends the older connected bars once (setBarSeries preserveView +
  // notifySessionsBars('backfill') + history:progress) and returns {added, genesis: false}.
  // canChangeReplayResolution answers true for a higher timeframe and for a lower one whose 38 bars
  // reach the cut, with no replay:tf-unavailable. The current patched methods match the unfixed
  // ones call for call.
  /**
   * Property 15: Preservation - Replay on connected history and live streaming are unchanged
   * **Validates: Requirements 3.7, 3.8**
   */
  test('P15 vela: Replay autoplay, forward loading, backfill and the timeframe check on connected history equal the unfixed patched methods', async () => {
    const tfOrder = tf => REPLAY_TFS.indexOf(tf);
    let forwardLoads = 0;
    let lowerChecks = 0;
    await fc.assert(
      fc.asyncProperty(arbVelaReplaySpec(), async p => {
        const pool = velaPools[p.tf];
        const maxStart = VELA_POOL_BARS - p.queue - 1300;
        const s = 1800 + Math.floor(p.start * (maxStart - 1800));
        const beats = p.queue + p.extra;
        const c = {
          symbol: 'XAUUSD',
          tf: p.tf,
          pool,
          revealed: pool.slice(s - p.revealed, s),
          queue: pool.slice(s, s + p.queue),
          beats,
          loadMoreAt: p.loadMore ? 1 + Math.floor(p.loadMore.at * beats) : 0,
          loadMoreBars: p.loadMore?.bars ?? 0,
          checkAt: p.check ? 1 + Math.floor(p.check.at * beats) : 0,
          checkTf: p.check?.tf ?? null,
        };
        const label = `XAUUSD ${p.tf}: revealed ${span(c.revealed)}, queue ${span(c.queue)}, ${beats} beats, loadMore ${JSON.stringify(p.loadMore)}, check ${JSON.stringify(p.check)}`;
        const got = await velaReplayRun(curMethods, c);
        const want = await velaReplayRun(oldMethods, c);
        const faults = replayRunDiff(got, want, ['trace', 'results', 'rawBars', 'queue', 'exhausted', 'calls', 'events', 'loads', 'pendingTimers']);
        // Observed invariants.
        const names = got.calls.map(x => x.name);
        for (const n of ['endReplay', 'replayPause']) if (names.includes(n)) faults.push(`${n} called on connected history: ${JSON.stringify(got.calls.filter(x => x.name === n).map(x => x.args))}`);
        if (got.events.some(e => e.name === 'replay:forward-stalled' || e.name === 'replay:tf-unavailable')) faults.push(`unexpected events ${JSON.stringify(got.events.filter(e => /stalled|unavailable/.test(e.name)))}`);
        if (got.exhausted !== false) faults.push(`replayForwardExhausted ${got.exhausted} far from the live edge`);
        if (!got.queue?.length) faults.push(`the queue drained (${got.queue?.length ?? null})`);
        if (got.pendingTimers !== 0) faults.push(`${got.pendingTimers} fake timer(s) left`);
        const last = got.rawBars.at(-1);
        if (last?.time !== pool[s + beats - 1].time) faults.push(`the newest revealed bar is ${iso(last?.time)}, expected ${iso(pool[s + beats - 1].time)} after ${beats} beats`);
        const i0 = countAtOrBefore(pool, got.rawBars[0].time) - 1;
        if (!isDeepStrictEqual(got.rawBars.map(OHLCV), pool.slice(i0, i0 + got.rawBars.length).map(OHLCV))) faults.push(`the revealed bars ${span(got.rawBars)} are not a run of the stored series`);
        for (const r of got.results) {
          if ('check' in r && r.check !== true) faults.push(`canChangeReplayResolution('${c.checkTf}') at beat ${r.beat} answered ${r.check}`);
          if ('loadMore' in r && (r.loadMore?.genesis !== false || !(r.loadMore?.added > 0))) faults.push(`replayLoadMore at beat ${r.beat} answered ${JSON.stringify(r.loadMore)}`);
        }
        forwardLoads += got.loads.filter(l => l.range?.anchor === 'from').length;
        if (p.check && tfOrder(p.check.tf) < tfOrder(p.tf)) lowerChecks += 1;
        assert.deepEqual(faults, [], `${label}\n  ${faults.join('\n  ')}`);
      }),
      { numRuns: NUM_RUNS },
    );
    assert.ok(forwardLoads > 0, 'some cases load forward chunks during autoplay');
    assert.ok(lowerChecks > 0, 'some cases check a switch to a lower timeframe');
  });

  // Observed on the unfixed code: on intraday timeframes of a connected XAUUSD·FXCM series with the
  // user cut mid-session (Tue–Thu 03:00–18:59Z), the start reveals through the cut bar with anchorEnd
  // = its end; a step moves anchorEnd to the end of the newest revealed bar; a switch without a step
  // keeps anchorEnd (a coarser timeframe shows a developing bar, partial = true) and reveals no bar
  // that opens at or after it; the user exit with forward history open and the tape days before the
  // live edge fetches the live tail once ({limit} only), swaps it in with one setBarSeries, then
  // startLive and replay:end. The current wrapper matches the unfixed copy snapshot for snapshot.
  /**
   * Property 15: Preservation - Replay on connected history and live streaming are unchanged
   * **Validates: Requirements 3.7, 3.8**
   */
  test('P15 wrapper: tv-replay.js start, step, intraday switches and exit on connected history equal the unfixed copy', async () => {
    let switches = 0;
    let exits = 0;
    await fc.assert(
      fc.asyncProperty(arbTvReplaySpec(), async p => {
        const step = replayTfMs(p.startTf) / MINUTE_MS;
        const cutTime = Date.UTC(2026, 11, p.day, 0, Math.floor(p.minute / step) * step);
        const pool = tvPools[p.startTf];
        const at = countAtOrBefore(pool, cutTime) - 1;
        assert.equal(pool[at]?.time, cutTime, `precondition: the ${p.startTf} pool has the cut bar ${iso(cutTime)}`);
        const c = { symbol: 'XAUUSD', pools: tvPools, startTf: p.startTf, cutTime, window: pool.slice(Math.max(0, at - 500), at + 400), ops: p.ops, exit: p.exit };
        const label = `XAUUSD ${p.startTf} cut ${iso(cutTime)}, ops ${JSON.stringify(p.ops)}, exit ${p.exit}`;
        const got = await tvReplayRun(tvCur, c, timers);
        const want = await tvReplayRun(tvOld, c, timers);
        const faults = replayRunDiff(got, want, ['steps', 'log', 'loads']);
        faults.push(...tvReplayFaults(c, got));
        switches += got.steps.filter(s => s.op === 'switch').length;
        if (p.exit) exits += 1;
        assert.deepEqual(faults, [], `${label}\n  ${faults.join('\n  ')}`);
      }),
      { numRuns: NUM_RUNS },
    );
    assert.ok(switches > 0 && exits > 0, `the cases include switches (${switches}) and exits (${exits})`);
  });

  // Observed on the unfixed code: while one XAUUSD·FXCM 5m chart is in Replay, live bids, rollovers,
  // reconcile confirmations that differ from the client bar, settle tries and heals reach the live
  // chart, the subscribers and the Vela cache store, and never the Replay chart: no setBarSeries, no
  // notifySessionsBars, no healGap, and its revealed bars and queue stay as they were.
  /**
   * Property 15: Preservation - Replay on connected history and live streaming are unchanged
   * **Validates: Requirements 3.5, 3.7**
   */
  test('P15 provider: live patches, confirmations and heals during Replay leave the Replay series untouched', async () => {
    let confirmed = 0;
    let received = 0;
    await fc.assert(
      fc.asyncProperty(arbProviderReplaySpec(), async p => {
        const { h, replayCell, sub, revealed, queue, confirmations } = await providerReplayRun(p);
        const label = `seed ${p.seed}, revealed ${p.revealed}, events ${JSON.stringify(p.events)}`;
        assert.deepEqual(
          { setBarSeries: replayCell.setBarSeriesCalls.length, notify: replayCell.notifyCalls.length, healGap: replayCell.healGapCalls.length },
          { setBarSeries: 0, notify: 0, healGap: 0 },
          `${label}: the Replay chart was touched`,
        );
        assert.deepEqual(replayCell.bars, revealed, `${label}: the revealed Replay bars changed`);
        assert.deepEqual(hPlainQueue(replayCell), queue, `${label}: the Replay queue changed`);
        assert.ok(sub.received.length > 0, `${label}: the live path ran (subscribers received live bars)`);
        assert.equal(h.network.attempts?.length ?? 0, 0, `${label}: no network API was touched`);
        confirmed += confirmations;
        received += sub.received.length;
      }),
      { numRuns: NUM_RUNS },
    );
    assert.ok(confirmed > 0 && received > 0, `the cases include confirmations (${confirmed}) and live bars (${received})`);
  });
});

function hPlainQueue(cell) {
  return JSON.parse(JSON.stringify(cell.orchestrator.replayQueue ?? null));
}

// --- 3.5: watchlist interactions (Property 16, watchlist part) ---
// WatchlistPanel.tsx is TSX and is never bundled for these tests: its row expressions are read from
// the source text and run in vm, and the row markup is rebuilt from the JSX into a small element
// tree. Only behavior that the task 16 layout fix keeps is checked; grid, ticker and tag class
// strings are deliberately not asserted.
const WATCHLIST_TSX = 'src/components/WatchlistPanel.tsx';
const WATCHLIST_JS = 'chart/watchlist.js';
const SYMBOL_ICONS_TSX = 'src/lib/symbol-icons.tsx';
const SYMBOL_ICONS_JS = 'desktop/macos/symbol-icons.js';
const normWs = s => s.replace(/\s+/g, ' ');

// The JSX reader and fake element tree live in helpers/jsx-fake-dom.mjs.
// Expressions of the row, read from the TSX text. Every one must be found.
function watchlistRowExpressions(src) {
  const rowAt = src.indexOf('visibleItems.map(');
  assert.ok(rowAt > 0, `${WATCHLIST_TSX}: the rows are rendered with visibleItems.map(`);
  const row = src.slice(rowAt);
  const grab = (name, re) => {
    const m = re.exec(row);
    assert.ok(m, `${WATCHLIST_TSX}: the row ${name} expression is present (${re})`);
    return m[1].trim();
  };
  return {
    ticker: grab('ticker', /const ticker = ([^;]+);/),
    up: grab('up', /const up = ([^;]+);/),
    price: grab('price', /\{(quote \? formatWatchPrice\(quote\.price\)) : <Skeleton\b/),
    chgColor: grab('Chg% color', /(quote\?\.changePct == null\s*\?\s*'[^']*'\s*:\s*up\s*\?\s*'[^']*'\s*:\s*'[^']*')/),
    chgText: grab('Chg% text', /(quote\?\.changePct != null\s*\?\s*`[^`]*`\s*:\s*meta\.tag)/),
  };
}
function formatWatchPriceSource(src) {
  const at = src.indexOf('export function formatWatchPrice(n) {');
  assert.ok(at >= 0, `${WATCHLIST_JS}: export function formatWatchPrice(n) is present`);
  const open = src.indexOf('{', at);
  return src.slice(at + 'export '.length, closeBrace(src, open));
}
// Compiles the row expressions into one vm function: (symbol, quote, tag) -> row text.
function compileWatchRow(exprs, formatSrc) {
  const code = `${formatSrc}
    (function row(symbol, quote, tag) {
      const it = { symbol }, meta = { tag };
      const ticker = ${exprs.ticker};
      const up = ${exprs.up};
      const price = ${exprs.price.replace(/ : .*$/, '')} : null;
      return { ticker, up, price, chgColor: ${exprs.chgColor}, chgText: ${exprs.chgText} };
    })`;
  return vm.runInNewContext(code, {}, { filename: 'watchlist-row.vm.js' });
}

const arbWatchSymbol = () =>
  fc.oneof(
    fc.constantFrom('FXCM:XAUUSD', 'FXCM:USOIL', 'BINANCE:BTCUSDT', 'EURUSD', 'NSE:RELIANCE', 'CTRADER:US30', '', 'A:', ':B', 'X:Y:Z'),
    fc.tuple(fc.stringMatching(/^[A-Z]{0,8}$/), fc.stringMatching(/^[A-Z0-9.]{0,10}$/)).map(([b, t]) => (b ? `${b}:${t}` : t)),
  );
const arbWatchPrice = () =>
  fc.oneof(
    fc.double(),
    fc.double({ min: 0, max: 1e7, noNaN: true }),
    fc.double({ min: 0, max: 20, noNaN: true }),
    fc.constantFrom(0, -0, 0.5, 1, 9.99995, 10, 999.995, 1000, 1234567.891, -5, -1500.5, NaN, Infinity, -Infinity),
  );
const arbWatchChg = () =>
  fc.oneof(
    fc.constant(null),
    fc.constant(undefined),
    fc.double(),
    fc.double({ min: -50, max: 50, noNaN: true }),
    fc.constantFrom(0, -0, -0.004, -0.005, 0.005, 0.0049, 99.999, NaN),
  );
const arbWatchQuote = () => fc.option(fc.record({ price: arbWatchPrice(), changePct: arbWatchChg() }), { nil: undefined });
const arbWatchTag = () => fc.oneof(fc.constantFrom('FXCM', 'BINANCE', 'CTRADER', 'NSE', 'CFD', ''), fc.string({ maxLength: 8 }));

describe('P0 preservation 3.5: watchlist interactions, values and colors are unchanged (Property 16)', () => {
  let tsx;
  let norm;
  let watchJs;
  before(async () => {
    tsx = await readFile(path.join(REPO_ROOT, WATCHLIST_TSX), 'utf8');
    norm = normWs(tsx);
    watchJs = await readFile(path.join(REPO_ROOT, WATCHLIST_JS), 'utf8');
  });

  // Observed on the unfixed code (git 6ab800c8): each handler, menu entry, sort rule and highlight
  // below is present in WatchlistPanel.tsx with this exact text (whitespace-normalized).
  /**
   * Property 16: Preservation - Watchlist interactions and explicit sync toggles are unchanged
   * **Validates: Requirements 3.9**
   */
  test('P16 static: row selection, flags, remove, context menu, sorting, highlight and value cells are present', () => {
    const has = (what, text) => assert.ok(norm.includes(normWs(text)), `${WATCHLIST_TSX}: ${what}: ${text}`);
    // Row selection by click, Enter and Space.
    has('row is a focusable button', 'role="button" tabIndex={0} data-symbol={it.symbol}');
    has('row click selects', 'onClick={() => ctrl.selectSymbol(it.symbol)}');
    has('Enter and Space select', "onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ctrl.selectSymbol(it.symbol); } }}");
    // Flag cycling.
    has('flag button', 'data-flag={it.flag}');
    has('flag click cycles without selecting the row', "e.stopPropagation(); const order: FlagColor[] = ['none', 'red', 'blue', 'green', 'orange', 'purple']; const next = order[(order.indexOf(it.flag) + 1) % order.length]; ctrl.setFlag(sec.id, it.symbol, next);");
    has('flag colors', "const FLAG_HEX: Record<FlagColor, string> = { none: 'transparent', red: '#ef5350', blue: '#2962ff', green: '#26a69a', orange: '#ff9800', purple: '#ab47bc', };");
    // Hover remove button.
    has('remove button', 'data-wl-remove={it.symbol}');
    has('remove click removes without selecting the row', 'onClick={(e) => { e.stopPropagation(); ctrl.removeSymbol(it.symbol, sec.id); }}');
    has('remove label', 'aria-label={`Remove ${ticker}`}');
    const removeAt = tsx.indexOf('data-wl-remove={it.symbol}');
    const removeTag = jsxReadTag(tsx, tsx.lastIndexOf('<button', removeAt));
    const removeClass = String(removeTag.attrs.get('className') ?? '');
    assert.match(removeClass, /(?:^|[\s"])opacity-0(?=[\s"])/, 'the remove button is hidden until hover');
    assert.match(removeClass, /group-hover\/row:opacity-100/, 'the remove button shows on row hover');
    const rowTag = jsxReadTag(tsx, tsx.lastIndexOf('<div', tsx.indexOf('data-symbol={it.symbol}')));
    assert.match(String(rowTag.attrs.get('className') ?? ''), /(?:^|[\s"`])group\/row(?=[\s"`])/, 'the row is the group/row hover group');
    // Context menu.
    has('context menu per row', '<ContextMenu key={`${sec.id}:${it.symbol}`}> <ContextMenuTrigger asChild>');
    has('menu: open on chart', 'onSelect={() => ctrl.selectSymbol(it.symbol)}');
    has('menu: add alert', 'onSelect={() => ctrl.onAddAlert?.(it.symbol, quote?.price ?? null)}');
    has('menu: flag color', 'onSelect={() => ctrl.setFlag(sec.id, it.symbol, fl.id)}');
    has('menu: move to section', 'onSelect={() => ctrl.moveSymbolToSection(it.symbol, sec.id, other.id)}');
    has('menu: move up', 'onSelect={() => ctrl.reorderSymbol(sec.id, it.symbol, -1)}');
    has('menu: move down', 'onSelect={() => ctrl.reorderSymbol(sec.id, it.symbol, 1)}');
    has('menu: copy symbol', 'await navigator.clipboard.writeText(it.symbol);');
    has('menu: remove', 'onSelect={() => ctrl.removeSymbol(it.symbol, sec.id)}');
    // Column sorting.
    for (const col of ['symbol', 'price', 'chg']) has(`header sorts by ${col}`, `onClick={() => toggleSort('${col}')}`);
    has('symbol sort cycle', "if (col === 'symbol') ctrl.setSortBy(sortBy === 'symbol-asc' ? 'symbol-desc' : sortBy === 'symbol-desc' ? 'custom' : 'symbol-asc');");
    has('price sort cycle', "else if (col === 'price') ctrl.setSortBy(sortBy === 'price-desc' ? 'custom' : 'price-desc');");
    has('chg sort cycle', "else ctrl.setSortBy(sortBy === 'chg-desc' ? 'chg-asc' : sortBy === 'chg-asc' ? 'custom' : 'chg-desc');");
    for (const rule of [
      "if (sortBy === 'custom') return arr;",
      "if (sortBy === 'symbol-asc') return a.symbol.localeCompare(b.symbol);",
      "if (sortBy === 'symbol-desc') return b.symbol.localeCompare(a.symbol);",
      "if (sortBy === 'price-desc') return (qb?.price ?? -Infinity) - (qa?.price ?? -Infinity);",
      "if (sortBy === 'chg-desc') return (qb?.changePct ?? -Infinity) - (qa?.changePct ?? -Infinity);",
      "if (sortBy === 'chg-asc') return (qa?.changePct ?? Infinity) - (qb?.changePct ?? Infinity);",
      "if (sortBy === 'flag') return (a.flag === 'none' ? 1 : 0) - (b.flag === 'none' ? 1 : 0);",
    ]) has('sort rule', rule);
    has('rows are sorted', 'const visibleItems = sortItems(sec.items)');
    // Active highlight.
    has('active row', 'const isActive = it.symbol.toUpperCase() === ctrl.activeSymbol;');
    has('active highlight classes', "isActive ? 'is-active border-[#2bb693]/40 bg-[var(--c-accent-soft)]' : 'border-transparent hover:bg-[var(--c-surface-2)]'");
    // Price and Chg% cells (expressions checked by value in the next test).
    has('price formatter import', "import { findMeta, formatWatchPrice } from '../../chart/watchlist.js';");
    has('price cell', '{quote ? formatWatchPrice(quote.price) : <Skeleton className="ml-auto h-3 w-11" />}');
    const priceAt = tsx.indexOf('{quote ? formatWatchPrice(quote.price)');
    const priceCell = jsxReadTag(tsx, tsx.lastIndexOf('<div', priceAt));
    assert.match(String(priceCell.attrs.get('className')), /\btabular-nums\b/, 'the price cell uses tabular-nums');
    const chgAt = tsx.search(/quote\?\.changePct == null\s*\?\s*'text-\[var\(--c-muted\)\]'/);
    assert.ok(chgAt > 0, 'the Chg% color expression is present');
    const chgCell = jsxReadTag(tsx, tsx.lastIndexOf('<div', chgAt));
    assert.match(String(chgCell.attrs.get('className')), /\btabular-nums\b/, 'the Chg% cell uses tabular-nums');
  });

  // Observed on the unfixed code: for any symbol, quote (missing, any price incl. NaN/±Infinity/
  // negatives, changePct null/undefined/NaN/±0/any double) and tag, the row shows the same ticker,
  // price string (null = Skeleton), up flag, Chg% text and color class as the transcribed legacy
  // functions and the transcribed legacy expressions run in vm.
  /**
   * Property 16: Preservation - Watchlist interactions and explicit sync toggles are unchanged
   * **Validates: Requirements 3.9**
   */
  test('P16 values: price and Chg% strings and colors equal the unfixed copy for generated quotes', () => {
    const cur = compileWatchRow(watchlistRowExpressions(tsx), formatWatchPriceSource(watchJs));
    const L = legacy.LEGACY_WATCHLIST_SOURCE;
    const legacyFormatSrc = `function formatWatchPrice(n) ${legacy.legacyFormatWatchPrice.toString().replace(/^[^{]*/, '')}`;
    const old = compileWatchRow(
      { ticker: L.ticker, up: L.up, price: 'quote ? formatWatchPrice(quote.price)', chgColor: L.chgClass, chgText: L.chgText },
      legacyFormatSrc,
    );
    // While the sources are unchanged, the transcriptions must match them exactly.
    if (legacy.gitBlobHash(tsx) === L.hash) {
      for (const k of ['ticker', 'up', 'chgClass', 'chgText']) assert.ok(norm.includes(L[k]), `legacy transcription ${k} matches ${WATCHLIST_TSX}`);
    }
    if (legacy.gitBlobHash(watchJs) === legacy.LEGACY_WATCH_PRICE_SOURCE.hash) {
      assert.equal(normWs(formatWatchPriceSource(watchJs)), normWs(legacyFormatSrc), 'legacy formatWatchPrice transcription matches chart/watchlist.js');
    }
    const colorOf = q => legacy.legacyWatchChgClass(q).replace('group-hover/row:opacity-0 transition-opacity ', '');
    let quoted = 0;
    let nullChg = 0;
    let down = 0;
    fc.assert(
      fc.property(arbWatchSymbol(), arbWatchQuote(), arbWatchTag(), (symbol, quote, tag) => {
        const got = { ...cur(symbol, quote, tag) };
        const want = { ...old(symbol, quote, tag) };
        const ref = legacy.legacyWatchRow({ symbol, quote, tag });
        const fromFns = { ticker: ref.ticker, up: ref.up, price: ref.price, chgColor: colorOf(quote), chgText: ref.chgText };
        const label = `symbol ${JSON.stringify(symbol)}, quote ${quote ? `{price: ${quote.price}, changePct: ${quote.changePct}}` : 'none'}, tag ${JSON.stringify(tag)}`;
        assert.deepEqual(want, fromFns, `${label}: legacy expressions and legacy functions agree`);
        assert.deepEqual(got, want, `${label}: current row text equals the unfixed row`);
        if (quote) quoted++;
        if (quote && quote.changePct == null) nullChg++;
        if (got.chgColor === 'text-[var(--c-down)]') down++;
      }),
      { numRuns: NUM_RUNS },
    );
    assert.ok(quoted > 0 && nullChg > 0 && down > 0, `the cases cover quotes (${quoted}), missing Chg% (${nullChg}) and down moves (${down})`);
  });

  // Observed on the unfixed code: the row markup is div[data-symbol] > div > [button[data-flag],
  // SymbolLogoBadge (root <span> in every branch), span ticker, span tag]; the symbol-icons.js
  // selector `button[data-flag] + span` therefore finds the logo span.
  /**
   * Property 16: Preservation - Watchlist interactions and explicit sync toggles are unchanged
   * **Validates: Requirements 3.9**
   */
  test('P16 markup: a row built from the current markup answers the symbol-icons selector with the logo span', async () => {
    const icons = await readFile(path.join(REPO_ROOT, SYMBOL_ICONS_JS), 'utf8');
    const sel = /document\.querySelectorAll\('\[data-symbol\]'\)[\s\S]{0,400}?row\.querySelector\('([^']*data-flag[^']*)'\)/.exec(icons);
    assert.ok(sel, `${SYMBOL_ICONS_JS}: the watchlist row badge selector is present`);
    assert.equal(sel[1], 'button[data-flag] + span', 'the selector the fake DOM implements');

    // SymbolLogoBadge renders a <span> root in every branch.
    const lib = await readFile(path.join(REPO_ROOT, SYMBOL_ICONS_TSX), 'utf8');
    const fnAt = lib.indexOf('export function SymbolLogoBadge(');
    assert.ok(fnAt >= 0, `${SYMBOL_ICONS_TSX}: SymbolLogoBadge is present`);
    const body = lib.slice(fnAt, closeBrace(lib, lib.indexOf('{', lib.indexOf(')', fnAt))));
    const roots = [...body.matchAll(/return\s*\(?\s*(<\w+|[^\s(;]+)/g)].map(m => m[1]);
    assert.ok(roots.length > 0, 'SymbolLogoBadge has return statements');
    assert.deepEqual([...new Set(roots)], ['<span'], `SymbolLogoBadge roots: ${roots.join(', ')}`);

    const rowStart = tsx.lastIndexOf('<div', tsx.indexOf('data-symbol={it.symbol}'));
    const rowTag = jsxReadTag(tsx, rowStart);
    assert.ok(rowTag.attrs.has('data-symbol'), 'the row element carries data-symbol');
    const row = fakeElement(tsx, rowTag, { SymbolLogoBadge: 'span' });
    const flat = [];
    const walk = el => { flat.push(el); el.children.forEach(walk); };
    walk(row);
    const flag = flat.find(el => el.tagName === 'button' && el.attrs.has('data-flag'));
    const logo = flat.find(el => el.component === 'SymbolLogoBadge');
    assert.ok(flag && logo, 'the row holds the flag button and SymbolLogoBadge');
    const hit = fakeQuerySelector(row, sel[1]);
    assert.ok(hit, `${sel[1]} matches inside the row`);
    assert.equal(hit, logo, `${sel[1]} answers the SymbolLogoBadge span (got <${hit.tagName}> ${hit.component ?? [...hit.attrs.keys()].join(' ')})`);
    assert.equal(fakePrevSibling(hit), flag, 'the logo span directly follows the flag button');
  });
});

// ---------------------------------------------------------------------------------------------
// 3.6 Explicit sync toggles (Property 16, sync part; Requirements 3.10)
//
// Observed on the unfixed code (chart/global-sync.js equal to fixtures/p0-legacy/chart/global-sync.js,
// market-chart.js:1268-1273), with two Mac windows of one origin (sync-env, BroadcastChannel =
// undefined, __ncSyncGuardInstalled = true):
// - setGlobalSyncEnabled(x, true) in either window writes nc_w2_global_drawings_v1 = '1' or '0',
//   sets globalSync = x on every tab of that window, and dispatches noobchart:global-sync-changed
//   {active: x}. The `storage` event in the other window mirrors it (setGlobalSyncEnabled(x, false),
//   one noobchart:global-sync-changed {active: x}) only when the value changed there; it never writes
//   the master key. A window opened later boots with the last value.
// - A user layout drawings-sync toggle (noobchart:drawings-sync-changed {active, align: true,
//   source: 'user'}) writes noobchart_drawings_sync_off_v1 = active ? '0' : '1'. With Global Sync
//   off (or the web build) the listener leaves Global Sync alone.
//
// Valid after the sync fix (task 18): the boot setups are ones the one-time repair leaves alone
// (master key absent or '1', or master '0' with a user record or a repair marker already present),
// the tests read only the master key, isGlobalSyncEnabled(), tab globalSync flags, the layout key
// and the `active` field of events, and they never assert that the new keys are absent. Layout
// toggles run with Global Sync off, because the unfixed listener turns Global Sync off on a layout
// "off" event while Global Sync is on, which is the bug condition C12 the fix removes.
// The fixed listener lives in chart/drawings-sync-policy.js (task 18.2); when it exists, it is
// driven with a writeLegacyOff that stores its argument ('1' = off; a boolean means `off`).
// ---------------------------------------------------------------------------------------------

const GS_MASTER = 'nc_w2_global_drawings_v1';
const GS_MIGRATION = 'nc_w2_enable_all_sync_v1';
const GS_REPAIR_MARKER = 'nc_w2_global_sync_repair_v1';
const GS_USER_RECORD = 'nc_w2_global_sync_user_v1';
const LAYOUT_OFF_KEY = 'noobchart_drawings_sync_off_v1';
const GS_CHANGED = 'noobchart:global-sync-changed';
const DRAWINGS_SYNC_CHANGED = 'noobchart:drawings-sync-changed';
const MARKET_CHART_JS = 'market-chart.js';
const DRAWINGS_SYNC_POLICY = 'chart/drawings-sync-policy.js';

// Boot storages the repair (design.md section 14) would not change, and the observed boot value.
const TOGGLE_BOOTS = Object.freeze({
  fresh: { storage: {}, on: true },
  'master-absent': { storage: { [GS_MIGRATION]: '1' }, on: true },
  'master-1': { storage: { [GS_MIGRATION]: '1', [GS_MASTER]: '1' }, on: true },
  'master-0-user': { storage: { [GS_MIGRATION]: '1', [GS_MASTER]: '0', [GS_USER_RECORD]: '0' }, on: false },
  'master-0-marker': { storage: { [GS_MIGRATION]: '1', [GS_MASTER]: '0', [GS_REPAIR_MARKER]: JSON.stringify({ at: FIXTURE_NOW, changed: false }) }, on: false },
});

const arbToggleCase = () =>
  fc.record({
    boot: fc.constantFrom(...Object.keys(TOGGLE_BOOTS)),
    steps: fc.array(
      fc.record({ win: fc.integer({ min: 0, max: 1 }), on: fc.boolean(), user: fc.boolean() }),
      { minLength: 1, maxLength: 8 },
    ),
  });

// Runs one toggle case in a fresh env (live or legacy module) and returns the observed trace.
async function runToggleCase(c, { live }) {
  const env = createSyncEnv({ storage: TOGGLE_BOOTS[c.boot].storage, windows: [{}, { search: '?nc_win=w2' }] });
  try {
    const wins = env.windows;
    const load = w => (live ? importGlobalSync(env, { window: w }) : importLegacyGlobalSync(env, { window: w }));
    const mods = [];
    for (const w of wins) mods.push(await load(w));
    const events = wins.map(w => env.recordEvents(w, GS_CHANGED));
    const seen = [0, 0];
    const tabsOn = m => [...new Set(m.getTabsState().tabs.map(t => Boolean(t.globalSync)))];
    const stored = label => {
      const raw = wins[0].localStorage.getItem(`noobchart_tabs_state_v1:${label}`);
      return raw ? [...new Set(JSON.parse(raw).tabs.map(t => Boolean(t.globalSync)))] : null;
    };
    const snap = () => {
      const out = {
        master: wins[0].localStorage.getItem(GS_MASTER),
        on: mods.map(m => m.isGlobalSyncEnabled()),
        tabs: mods.map(tabsOn),
        stored: [stored('main'), stored('w2')],
        events: events.map((list, i) => list.slice(seen[i]).map(e => e.detail?.active)),
      };
      events.forEach((list, i) => { seen[i] = list.length; });
      return out;
    };
    mods.forEach(m => m.isGlobalSyncEnabled());
    env.flush();
    const trace = [{ step: 'boot', ...snap() }];
    for (const s of c.steps) {
      const args = s.user ? [s.on, true, 'user'] : [s.on, true];
      mods[s.win].setGlobalSyncEnabled(...args);
      env.flush();
      trace.push({ step: `w${s.win}:${s.on}${s.user ? ':user' : ''}`, ...snap() });
    }
    const third = env.openWindow({ search: '?nc_win=w3' });
    const late = await load(third);
    const lateOn = late.isGlobalSyncEnabled();
    env.flush();
    trace.push({ step: 'late-window', master: wins[0].localStorage.getItem(GS_MASTER), on: [lateOn] });
    return trace;
  } finally {
    env.dispose();
  }
}

function toggleFaults(c, trace) {
  const faults = [];
  const bool = v => (v ? '1' : '0');
  const boot = trace[0];
  const bootOn = TOGGLE_BOOTS[c.boot].on;
  if (boot.master !== bool(bootOn)) faults.push(`boot: master ${boot.master}, expected ${bool(bootOn)}`);
  if (!boot.on.every(v => v === bootOn)) faults.push(`boot: isGlobalSyncEnabled ${boot.on}, expected ${bootOn}`);
  let prev = bootOn;
  c.steps.forEach((s, i) => {
    const t = trace[i + 1];
    const other = 1 - s.win;
    if (t.master !== bool(s.on)) faults.push(`${t.step}: master ${t.master}, expected ${bool(s.on)}`);
    if (!t.on.every(v => v === s.on)) faults.push(`${t.step}: isGlobalSyncEnabled ${t.on}`);
    if (!t.tabs.every(v => isDeepStrictEqual(v, [s.on]))) faults.push(`${t.step}: tab globalSync ${JSON.stringify(t.tabs)}`);
    if (!t.stored.every(v => isDeepStrictEqual(v, [s.on]))) faults.push(`${t.step}: stored tab globalSync ${JSON.stringify(t.stored)}`);
    if (!isDeepStrictEqual(t.events[s.win], [s.on])) faults.push(`${t.step}: writer events ${JSON.stringify(t.events[s.win])}`);
    const mirrored = prev !== s.on ? [s.on] : [];
    if (!isDeepStrictEqual(t.events[other], mirrored)) faults.push(`${t.step}: mirror events ${JSON.stringify(t.events[other])}, expected ${JSON.stringify(mirrored)}`);
    prev = s.on;
  });
  const late = trace.at(-1);
  if (late.on[0] !== prev || late.master !== bool(prev)) faults.push(`late window: ${JSON.stringify(late)}, expected ${prev}`);
  return faults;
}

// The persist listener: the policy listener when chart/drawings-sync-policy.js exists, else a vm copy
// of today's `window.__ncDrawingsSyncPersistListener = (ev) => {...};` statement of market-chart.js.
async function layoutPersistListener(win, gs) {
  const policyPath = path.join(REPO_ROOT, DRAWINGS_SYNC_POLICY);
  let policy = null;
  try {
    await readFile(policyPath);
    policy = await import(new URL(`../../${DRAWINGS_SYNC_POLICY}`, import.meta.url).href);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (policy) {
    const write = v => win.localStorage.setItem(LAYOUT_OFF_KEY, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
    return { via: DRAWINGS_SYNC_POLICY, listener: policy.createDrawingsSyncPersistListener({ recordLayoutChoice: () => {}, writeLegacyOff: write }) };
  }
  const src = await readFile(path.join(REPO_ROOT, MARKET_CHART_JS), 'utf8');
  const head = 'window.__ncDrawingsSyncPersistListener = (ev) => {';
  const at = src.indexOf(head);
  assert.ok(at >= 0 && src.indexOf(head, at + 1) < 0, `${MARKET_CHART_JS} assigns the persist listener once`);
  const end = closeBrace(src, at + head.length - 1);
  assert.ok(end > at, 'the listener body closes');
  const ctx = vm.createContext({
    window: win,
    localStorage: win.localStorage,
    isGlobalSyncEnabled: gs.isGlobalSyncEnabled,
    setGlobalSyncEnabled: gs.setGlobalSyncEnabled,
  });
  vm.runInContext(`${src.slice(at, end)};`, ctx, { filename: MARKET_CHART_JS });
  return { via: `vm copy of ${MARKET_CHART_JS}`, listener: win.__ncDrawingsSyncPersistListener };
}

// Statements and literals that fix the key names and value formats, per source file.
const SYNC_KEY_FORMATS = Object.freeze([
  { file: 'chart/global-sync.js', legacy: true, patterns: [
    /const MASTER_KEY = 'nc_w2_global_drawings_v1';/,
    /localStorage\.setItem\(MASTER_KEY,\s*\w+\s*\?\s*'1'\s*:\s*'0'\)/,
    /ev\.key === MASTER_KEY/,
    /ev\.newValue !== '0'/,
  ] },
  { file: 'desktop/macos/sync-guard.js', patterns: [
    /const TOMBSTONE_KEY = 'nc_w2_drawing_tombstones_v1';/,
    /return p \? `\$\{p\}\$\{TOMBSTONE_KEY\}` : TOMBSTONE_KEY;/,
    /tombCache = \{ version: 1, scopes: parsed\.scopes \};/,
    /tombCache = \{ version: 1, scopes: \{\} \};/,
    /const emptyBucket = \(\) => \(\{ ids: \{\}, sigs: \{\}, clearedAt: 0, lastWriteAt: 0 \}\);/,
    /safeRawSet\(tombStorageKey\(\), JSON\.stringify\(store\)\);/,
    /safeRawGet\('nc_w2_global_drawings_v1'\) !== '0'/,
  ] },
  { file: 'workspace-cloud.mjs', patterns: [
    /drawingSentAt = Date\.now\(\);/,
    /native\.setItem\(cacheKey\('w2-drawing-upload-at'\),String\(drawingSentAt\)\);/,
  ] },
]);
const SYNC_KEY_SCAN = Object.freeze(['chart', 'desktop/macos', 'src', 'market-chart.js', 'workspace-cloud.mjs', 'account-menu.mjs', 'account-page.mjs']);

describe('P0 preservation 3.6: explicit sync toggles apply, save and propagate (Property 16)', () => {
  test('explicit Global Sync toggles write the master key, mirror to the other window and persist like the unfixed code', async () => {
    let runs = 0;
    await fc.assert(
      fc.asyncProperty(arbToggleCase(), async c => {
        runs += 1;
        const cur = await runToggleCase(c, { live: true });
        const old = await runToggleCase(c, { live: false });
        const faults = toggleFaults(c, cur);
        assert.deepEqual(faults, [], `${c.boot} ${JSON.stringify(c.steps)}\n  ${faults.join('\n  ')}`);
        assert.deepEqual(cur, old, `${c.boot}: live trace equals the unfixed copy`);
      }),
      { numRuns: NUM_RUNS },
    );
    assert.equal(runs, NUM_RUNS);
  });

  test('a user layout drawings-sync toggle writes noobchart_drawings_sync_off_v1 and leaves Global Sync alone', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), async (guard, toggles) => {
        const storage = { [GS_MIGRATION]: '1', [GS_MASTER]: '0', [GS_USER_RECORD]: '0', [GS_REPAIR_MARKER]: JSON.stringify({ at: FIXTURE_NOW, changed: false }) };
        const env = createSyncEnv({ storage, syncGuard: guard });
        try {
          const [win] = env.windows;
          const gs = await importGlobalSync(env, { window: win });
          const before = { master: win.localStorage.getItem(GS_MASTER), on: gs.isGlobalSyncEnabled() };
          env.flush();
          // Mac: master '0' boots off. Web build: the main window boots on, and the listener only
          // touches Global Sync when the guard is installed.
          assert.equal(before.on, !guard, 'precondition: Global Sync is off on the Mac, on in the main web window');
          const { via, listener } = await layoutPersistListener(win, gs);
          win.addEventListener(DRAWINGS_SYNC_CHANGED, listener);
          const gsEvents = env.recordEvents(win, GS_CHANGED);
          for (const active of toggles) {
            win.dispatchEvent(new win.CustomEvent(DRAWINGS_SYNC_CHANGED, { detail: { active, align: true, source: 'user' } }));
            env.flush();
            assert.equal(win.localStorage.getItem(LAYOUT_OFF_KEY), active ? '0' : '1', `${via}: layout key after active=${active}`);
          }
          assert.deepEqual(
            { master: win.localStorage.getItem(GS_MASTER), on: gs.isGlobalSyncEnabled(), events: gsEvents.length },
            { ...before, events: 0 },
            `${via}: Global Sync unchanged by layout toggles`,
          );
        } finally {
          env.dispose();
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  test('nc_w2_global_drawings_v1, nc_w2_drawing_tombstones_v1 and w2-drawing-upload-at keep their names and value formats', async () => {
    for (const { file, legacy: hasLegacy, patterns } of SYNC_KEY_FORMATS) {
      const src = await readFile(path.join(REPO_ROOT, file), 'utf8');
      const copies = [[file, src]];
      if (hasLegacy) copies.push([`p0-legacy/${file}`, await readFile(legacy.legacyPath(file), 'utf8')]);
      for (const [label, text] of copies) {
        for (const re of patterns) assert.match(text, re, `${label} keeps ${re}`);
      }
    }
    // No source renames or versions the keys: every spelling of them is the v1 / upload-at name.
    const files = [];
    for (const entry of SYNC_KEY_SCAN) {
      const abs = path.join(REPO_ROOT, entry);
      if (/\.\w+$/.test(entry)) { files.push(abs); continue; }
      for (const rel of await readdir(abs, { recursive: true })) {
        if (/\.(?:m?js|tsx?)$/.test(rel)) files.push(path.join(abs, rel));
      }
    }
    const found = new Map();
    for (const abs of files) {
      const text = await readFile(abs, 'utf8');
      for (const m of text.matchAll(/nc_w2_global_drawings_v\w*|nc_w2_drawing_tombstones_v\w*|w2-drawing-upload[\w-]*/g)) {
        found.set(m[0], (found.get(m[0]) || new Set()).add(path.relative(REPO_ROOT, abs)));
      }
    }
    assert.deepEqual(
      [...found.keys()].sort(),
      ['nc_w2_drawing_tombstones_v1', 'nc_w2_global_drawings_v1', 'w2-drawing-upload-at'],
      `key spellings in sources: ${JSON.stringify(Object.fromEntries([...found].map(([k, v]) => [k, [...v]])))}`,
    );
  });
});
// --- Task 3.7: static guards ---
// The key names are built from parts so this guard's own source never spells a read of them.
const KEY_FILE_RE = ['azure', 'key'].join('\\.');
const KEY_ENV = ['FEED', 'KEY'].join('_');
const KEY_NAME_RE = `(?:${KEY_FILE_RE}|\\b${KEY_ENV}\\b)`;
// Read-access shapes only. Comments that name the keys and regex literals that search for them
// (`azure\.key` with an escaped dot) do not match.
const KEY_READ_PATTERNS = Object.freeze([
  // The key file name as a string literal (a path to read).
  ['key file path literal', new RegExp(`(['"\`])[^'"\`\\n]*${KEY_FILE_RE}[^'"\`\\n]*\\1`)],
  // The feed key env var read by property, by bracket, or by destructuring process.env.
  ['env read', new RegExp(`process\\.env\\s*(?:\\.\\s*${KEY_ENV}\\b|\\[\\s*['"\`]${KEY_ENV}['"\`]\\s*\\])`)],
  ['env destructure', new RegExp(`\\{[^}]*\\b${KEY_ENV}\\b[^}]*\\}\\s*=\\s*process\\.env\\b`)],
  // An fs call whose arguments on the same line name the key.
  ['fs call', new RegExp(`\\b(?:readFile|readFileSync|createReadStream|open|openSync|access|accessSync|existsSync|stat|statSync)\\s*\\([^)\\n]*${KEY_NAME_RE}`)],
  // Modules that read the key env var at load time.
  ['key module import', /(?:\bfrom\s*|\bimport\s*\(\s*)['"`][^'"`]*\/(?:altare-feed|cloud-feed)(?:\.mjs)?['"`]/],
  // createFeed reads the key file unless it is called with enabled = false.
  ['createFeed enabled', /(?<!function\s)\bcreateFeed\s*\(\s*(?!false\s*[,)])[^)\s]/],
]);
function keyReadHits(text) {
  const hits = [];
  text.split('\n').forEach((line, i) => {
    for (const [name, re] of KEY_READ_PATTERNS) if (re.test(line)) hits.push({ line: i + 1, name, text: line.trim().slice(0, 160) });
  });
  return hits;
}

describe('P0 preservation 3.7: static guards (scroll physics lock, no key reads in tests)', () => {
  test('chart/scroll-physics.js is unmodified and matches the build.mjs SHA-256 lock', async () => {
    // Throws (non-zero exit) when the working tree differs from HEAD for this file.
    execFileSync('git', ['diff', '--quiet', '--', 'chart/scroll-physics.js'], { cwd: REPO_ROOT, stdio: 'ignore' });
    const buildText = await readFile(path.join(REPO_ROOT, 'build.mjs'), 'utf8');
    const m = buildText.match(/const\s+LOCKED_SCROLL_PHYSICS_SHA256\s*=\s*['"]([0-9a-f]{64})['"]/);
    assert.ok(m, 'LOCKED_SCROLL_PHYSICS_SHA256 not found in build.mjs');
    const actual = createHash('sha256').update(await readFile(path.join(REPO_ROOT, 'chart/scroll-physics.js'))).digest('hex');
    assert.equal(actual, m[1]);
  });

  test('no file under desktop/tests reads the FXCM key file or the feed key env var', async () => {
    // The guard is not vacuous: each pattern catches a synthetic read built from parts.
    const q = "'";
    const samples = [
      `readFileSync(join(dir, ${q}${['azure', 'key'].join('.')}${q}))`,
      `const k = process.env.${KEY_ENV};`,
      `const k = process.env[${q}${KEY_ENV}${q}];`,
      `const { ${KEY_ENV} } = process.env;`,
      `existsSync(${KEY_ENV})`,
      `import x from ${q}../fxcm/${['altare', 'feed'].join('-')}.mjs${q};`,
      `const feed = ${'create'}Feed(true);`,
    ];
    for (const s of samples) assert.ok(keyReadHits(s).length > 0, `guard misses: ${s}`);
    for (const s of [`// No test reads ${['azure', 'key'].join('.')} or ${KEY_ENV}.`, 'assert.doesNotMatch(src, /azure\\.key|FEED_KEY|readFile/);',
      "feed.indexOf('export function createFeed(')", 'const feed=createFeed(false);']) {
      assert.deepEqual(keyReadHits(s), [], `guard flags a non-read: ${s}`);
    }
    // desktop/tests/fixtures/p0-legacy holds verbatim production copies (task 1.6). They are
    // production code, so they keep their key handling; the import rule above keeps tests from
    // loading the two copies that read the key env var.
    const testsDir = path.join(REPO_ROOT, 'desktop/tests');
    const files = (await readdir(testsDir, { recursive: true }))
      .filter((rel) => /\.(?:m?js|cjs)$/.test(rel) && !rel.split(path.sep).join('/').startsWith('fixtures/p0-legacy/'));
    assert.ok(files.length > 20, `scanned ${files.length} files`);
    const found = [];
    for (const rel of files) {
      for (const hit of keyReadHits(await readFile(path.join(testsDir, rel), 'utf8'))) found.push({ file: rel, ...hit });
    }
    assert.deepEqual(found, []);
  });
});

// --- Property 15 / Requirement 3.8 extension (task 13.3 follow-up): Replay forward loading on
// non-FXCM series keeps the unfixed behavior ---
//
// The forward fix of task 13.3 (prefix check, retries, stall pause and notice, the drained-queue
// wait, _ncFwdEnd) runs only for a series the hooks answer for (vela-patches/series-guard.mjs
// ncSeriesManaged). For every other key, with no hook installed, with hooks that answer undefined
// for every key, or with the FXCM-only hooks, the patched replayLoadForward and the step pairs must
// run exactly like the unfixed build (vendored chunk + the task 1.6 copies of vela-patches).
// replayRetryForward is called where the unfixed run calls replayLoadForward, since it must only
// trigger one forward load on these keys.

const NON_FXCM_REPLAY_SYMBOLS = Object.freeze(['CTRADER:EURUSD', 'PEPPERSTONE:XAUUSD', 'ICMARKETS:US30', 'BLACKBULL:GBPUSD', 'BINANCE:BTCUSDT', 'HYPERLIQUID:ETH', 'INDIA:NIFTY', 'INDIA:RELIANCE', 'EURUSD']);
const FORWARD_SCENARIOS = Object.freeze(['weekend', 'far-empty', 'error', 'bars']);
const UNDEFINED_HOOKS = Object.freeze({ __ncSeriesGap: () => undefined, __ncSeriesForwardEnd: () => undefined, __ncSeriesBarEnd: () => undefined });
const FORWARD_HOOK_SETS = Object.freeze({ none: {}, undefined: UNDEFINED_HOOKS, 'fxcm-only': REPLAY_HOOKS });
// Friday 2026-12-18 21:00Z: FX close; the weekend clock is Saturday 2026-12-19 12:00Z.
const WEEKEND_TAPE_END = Date.UTC(2026, 11, 18, 21);
const WEEKEND_NOW = Date.UTC(2026, 11, 19, 12);
const FAR_NOW = Date.UTC(2026, 11, 22, 16, 30);

function forwardCase(spec) {
  const tfMs = replayTfMs(spec.tf);
  const weekend = spec.scenario === 'weekend';
  const now = weekend ? WEEKEND_NOW : FAR_NOW;
  const extra = spec.scenario === 'bars' ? spec.extra : 0;
  // The tape ends at Friday's close, or 20–60 days before the clock (far from the live edge).
  const tapeEnd = weekend ? WEEKEND_TAPE_END : FAR_NOW - spec.daysBack * 24 * HOUR_MS;
  const pool = makeBars({ symbol: 'EURUSD', tf: spec.tf, to: tapeEnd, count: spec.revealed + spec.queue + extra, seed: 200 + spec.seed });
  return { ...spec, tfMs, now, pool, revealed: pool.slice(0, spec.revealed), queued: pool.slice(spec.revealed, spec.revealed + spec.queue) };
}

async function forwardRun(methods, c, { retryName }) {
  const pool = c.pool;
  const ctrl = createFakeReplayController({
    now: c.now,
    market: { symbol: c.symbol, timeframe: c.tf, bars: c.revealed.length },
    rawBars: copyBars(c.revealed),
    replayQueue: copyBars(c.queued),
    replayPlaying: true,
    loadRange: (market, range = {}) => {
      if (range.anchor === 'from' && c.scenario === 'error') return new Error('provider offline');
      const lo = Number.isFinite(range.from) ? countAtOrBefore(pool, range.from - 1) : 0;
      const hi = countAtOrBefore(pool, Number.isFinite(range.to) ? range.to : Infinity);
      if (range.anchor === 'from') return copyBars(pool.slice(lo, Math.min(hi, lo + (range.limit ?? Infinity))));
      return copyBars(pool.slice(Math.max(lo, range.limit != null ? hi - range.limit : 0), hi));
    },
  });
  ctrl.replayTickFetches = new Map();
  ctrl.replayTickSource = null;
  methods.bind(ctrl);
  const trace = [];
  const retries = [];
  for (let beat = 1; beat <= c.queued.length + 20 && ctrl.replayQueue; beat++) {
    if (beat === c.retryAt) retries.push(plain(await ctrl[retryName]()));
    ctrl.replayStep();
    await ctrl.timers.advance(VELA_REPLAY_BEAT_MS);
    trace.push([ctrl.rawBars.length, ctrl.rawBars.at(-1)?.time ?? null, ctrl.replayQueue?.length ?? null, ctrl.replayForwardExhausted]);
  }
  await ctrl.timers.advance(10_000);
  return {
    trace,
    retries,
    rawBars: plain(ctrl.rawBars),
    queue: ctrl.replayQueue ? plain(ctrl.replayQueue) : null,
    exhausted: ctrl.replayForwardExhausted,
    calls: ctrl.calls,
    events: ctrl.events.emitted,
    loads: ctrl.feed.loadRange.calls,
    pendingTimers: ctrl.timers.pending().length,
    logs: methods.context.__logs.map(l => `${l.level}: ${l.args.join(' ')}`),
  };
}

describe('P0 preservation 3.8 (Property 15 extension): Replay forward loading on non-FXCM keys equals the unfixed build', () => {
  const methods = {};
  before(async () => {
    const vendoredSrc = readVendoredChunk(VELA_P5_CHUNK);
    const curSrc = patchedChunk(VELA_P5_CHUNK, VELA_P5_PATCHES);
    const oldSrc = await legacy.legacyPatchedChunk(VELA_P5_CHUNK, [...VELA_P5_PATCHES]);
    assert.ok(curSrc.includes('function ncSeriesManaged('), 'the patched chunk defines the ncSeriesManaged gate');
    for (const [name, hooks] of Object.entries(FORWARD_HOOK_SETS)) {
      methods[name] = { cur: compileReplayMethods(curSrc, vendoredSrc, hooks), old: compileReplayMethods(oldSrc, vendoredSrc, hooks) };
    }
    assert.ok(methods.none.cur.names.includes('replayRetryForward'), 'the patched chunk adds replayRetryForward');
  });

  // Observed on the unfixed build: on a weekend (tape ending at Friday's 21:00Z close, clock Saturday
  // 12:00Z) and on a tape 20–60 days old, an empty forward chunk sets replayForwardExhausted = true
  // and the drained queue calls endReplay('finished') once, with no pause, no replay:forward-stalled
  // notice and no timer left. A failed chunk leaves forward loading open; each later step at 160 or
  // fewer bars asks again, and the drained queue ends Replay as finished after one more empty try.
  /**
   * Property 15: Preservation - Replay on connected history and live streaming are unchanged
   * **Validates: Requirements 3.7, 3.8**
   */
  test('P15 vela: on ctrader/broker, binance and india keys an empty or failed forward chunk behaves like the unfixed build (no hook, undefined hooks, FXCM-only hooks)', async () => {
    const seen = { finished: 0, exhaustedEmpty: 0 };
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          symbol: fc.constantFrom(...NON_FXCM_REPLAY_SYMBOLS),
          tf: fc.constantFrom('1', '5', '15', '60'),
          hooks: fc.constantFrom(...Object.keys(FORWARD_HOOK_SETS)),
          scenario: fc.constantFrom(...FORWARD_SCENARIOS),
          revealed: fc.integer({ min: 30, max: 120 }),
          queue: fc.integer({ min: 20, max: 260 }),
          extra: fc.integer({ min: 1, max: 200 }),
          daysBack: fc.integer({ min: 20, max: 60 }),
          retryAt: fc.option(fc.integer({ min: 1, max: 280 }), { nil: 0 }),
          seed: fc.nat(50),
        }),
        async spec => {
          const c = forwardCase(spec);
          const m = methods[spec.hooks];
          const got = await forwardRun(m.cur, c, { retryName: 'replayRetryForward' });
          const want = await forwardRun(m.old, c, { retryName: 'replayLoadForward' });
          const label = `${spec.symbol} ${spec.tf} hooks=${spec.hooks} ${spec.scenario} tape ${span(c.pool)} now ${iso(c.now)} queue=${spec.queue} retryAt=${spec.retryAt}`;
          const diff = replayRunDiff(got, want, ['trace', 'retries', 'rawBars', 'queue', 'exhausted', 'calls', 'events', 'loads', 'pendingTimers', 'logs']);
          assert.deepEqual(diff, [], `${label}: differs from the unfixed build`);
          assert.equal(got.events.filter(e => e.name === 'replay:forward-stalled').length, 0, `${label}: no stall notice`);
          assert.equal(got.calls.filter(x => x.name === 'replayPause').length, 0, `${label}: no pause`);
          assert.equal(got.pendingTimers, 0, `${label}: no retry timer`);
          if (spec.scenario !== 'bars' && spec.scenario !== 'error') {
            const ends = got.calls.filter(x => x.name === 'endReplay').map(x => x.args[0]);
            assert.deepEqual(ends, ['finished'], `${label}: the drained queue ends Replay as finished once`);
            seen.finished += 1;
            if (got.loads.some(l => l.range.anchor === 'from')) {
              assert.equal(got.exhausted, true, `${label}: the empty forward chunk exhausts forward loading`);
              seen.exhaustedEmpty += 1;
            }
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
    assert.ok(seen.finished > 0 && seen.exhaustedEmpty > 0, `the generated cases include empty forward chunks that end Replay as finished (${JSON.stringify(seen)})`);
  });
});
