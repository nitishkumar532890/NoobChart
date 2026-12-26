// Self-test for desktop/tests/helpers/vela-patch.mjs.
// Reads the vendored Vela chunks (read-only), applies vela-patches/*.mjs in memory and runs
// extracted code in vm contexts. No network, no key files, no writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import * as replayPatches from '../../vela-patches/replay.mjs';
import {
  PATCH_CHUNKS,
  PATCH_MODULES,
  REPLAY_METHOD_NAMES,
  VELA_DIST_URL,
  bindMethods,
  countMatches,
  createFakeReplayController,
  createFakeTimers,
  createVelaContext,
  extractClass,
  extractFunction,
  extractMethod,
  extractVar,
  loadClass,
  locateClass,
  patchedChunk,
  plain,
  readVendoredChunk,
} from './helpers/vela-patch.mjs';

const P5 = 'chunk-P5CV6FJE.js';
const M15 = 15 * 60_000;
const H4 = 4 * 3_600_000;

function mkBars(start, stepMs, count, base = 4100) {
  return Array.from({ length: count }, (_, i) => {
    const o = base + i;
    return { time: start + i * stepMs, open: o, high: o + 2, low: o - 1, close: o + 0.5, volume: 10 + i };
  });
}

// Braces inside strings, nested template literals, a regex literal, comments and a string that
// looks like a class declaration.
const TRICKY_LINES = [
  'var Other = class {',
  '  m() { return "class Tricky {"; }',
  '};',
  'var Tricky = class _Tricky extends Base {',
  '  constructor() { super(); this.s = "}"; this.t = \'{\'; }',
  '  /* } { */ // } {',
  '  tpl(x) { return `a${x ? `b${"}"}c` : "{"}d}`; }',
  '  re(s) { return /\\{[}/]\\//.test(s) ? 1 : 2 / 3; }',
  '  get value() { return { a: { b: 1 } }; }',
  '  static async *gen() { yield "}"; }',
  '};',
  'function helper(a = { b: "}" }) { return `${a.b}}`; }',
  'var CONST = { x: [1, 2, { y: "};" }] };',
];
const TRICKY = TRICKY_LINES.join('\n');

test('scanner: skips braces in strings, template literals, regex literals and comments', async () => {
  const classStart = TRICKY.indexOf('class _Tricky');
  assert.equal(extractClass(TRICKY, 'Tricky'), TRICKY.slice(classStart, TRICKY.indexOf('\n};', classStart) + 2));
  assert.equal(extractClass(TRICKY, 'Other'), TRICKY_LINES.slice(0, 3).join('\n').slice('var Other = '.length, -1));
  assert.equal(extractMethod(TRICKY, 'Tricky', 'constructor'), TRICKY_LINES[4].trim());
  assert.equal(extractMethod(TRICKY, 'Tricky', 'tpl'), TRICKY_LINES[6].trim());
  assert.equal(extractMethod(TRICKY, 'Tricky', 're'), TRICKY_LINES[7].trim());
  assert.equal(extractMethod(TRICKY, 'Tricky', 'value'), TRICKY_LINES[8].trim());
  assert.equal(extractMethod(TRICKY, 'Tricky', 'gen'), TRICKY_LINES[9].trim());
  assert.throws(() => extractMethod(TRICKY, 'Tricky', 'm'), { message: 'method Tricky.m not found' });
  assert.equal(extractFunction(TRICKY, 'helper'), TRICKY_LINES[11]);
  assert.equal(extractVar(TRICKY, 'CONST'), TRICKY_LINES[12]);

  const Tricky = loadClass(TRICKY, 'Tricky', { scope: { Base: class {} } });
  const t = new Tricky();
  assert.equal(t.tpl(true), 'ab}cd}');
  assert.equal(t.tpl(false), 'a{d}');
  assert.equal(t.re('{}/'), 1);
  assert.equal(t.re('x'), 2 / 3);
  assert.equal(t.value.a.b, 1);
  assert.deepStrictEqual([t.s, t.t], ['}', '{']);
  assert.deepStrictEqual(plain(await Tricky.gen().next()), { value: '}', done: false });
});

// Real esbuild output: regex literals, divisions and template literals across 96 classes must not
// derail the scanner. (Braces inside these chunks' literals happen to balance, so the unbalanced
// literal cases are covered by the synthetic source above.)
test('scanner: every top-level `var X = class` in the patched vendored chunks ends at its own `};`', () => {
  for (const file of new Set(Object.values(PATCH_CHUNKS))) {
    const src = readVendoredChunk(file);
    const decls = [...src.matchAll(/^var ([\w$]+) = class\b/gm)].map((m) => ({ name: m[1], at: m.index }));
    assert.ok(decls.length > 20, `${file}: ${decls.length} class declarations`);
    decls.forEach(({ name }, i) => {
      const { end } = locateClass(src, name);
      assert.equal(src[end], ';', `${file}: ${name} ends at ${end}`);
      if (i + 1 < decls.length) assert.ok(end <= decls[i + 1].at, `${file}: ${name} runs into ${decls[i + 1].name}`);
    });
  }
});

for (const name of Object.keys(PATCH_MODULES)) {
  test(`${name}: every pair matches the vendored ${PATCH_CHUNKS[name]} with its expected count`, () => {
    const mod = PATCH_MODULES[name];
    assert.deepStrictEqual([...mod.ORDER].sort(), Object.keys(mod.PAIRS).sort());
    const vendored = readVendoredChunk(PATCH_CHUNKS[name]);
    let text = vendored;
    for (const pairName of mod.ORDER) {
      const [from, to, expected] = mod.PAIRS[pairName];
      assert.equal(countMatches(text, from), expected, `${pairName}: matches before apply`);
      text = mod.apply(text, [pairName]);
      assert.ok(countMatches(text, to) >= expected, `${pairName}: replacement present after apply`);
    }
    assert.notEqual(text, vendored);
    assert.equal(mod.apply(vendored), text);
    assert.equal(patchedChunk(PATCH_CHUNKS[name], [name]), text);
  });
}

// Task 13.8: build match guards.
const isTriple = (x) => Array.isArray(x) && x.length === 3 && typeof x[0] === 'string' && typeof x[1] === 'string' && Number.isInteger(x[2]);
const moduleFile = (name) => `vela-patches/${name}.mjs`;
// Breaks every occurrence of `from` by inserting a marker in its middle, so the text no longer matches.
const drift = (text, from) => text.split(from).join(`${from.slice(0, from.length >> 1)}/*nc-drift*/${from.slice(from.length >> 1)}`);
const guardMessage = (name, pairName, matched, expected) => `${moduleFile(name)}: ${pairName} matched ${matched}, expected ${expected}`;

for (const name of Object.keys(PATCH_MODULES)) {
  test(`${name}: every exported triple is in PAIRS and ORDER and matches the raw vendored ${PATCH_CHUNKS[name]} exactly expectedCount times`, () => {
    const mod = PATCH_MODULES[name];
    const triples = Object.entries(mod).filter(([, x]) => isTriple(x));
    assert.ok(triples.length > 0);
    assert.deepStrictEqual(triples.map(([k]) => k).sort(), Object.keys(mod.PAIRS).sort());
    assert.equal(new Set(mod.ORDER).size, mod.ORDER.length, 'ORDER has no duplicates');
    const vendored = readVendoredChunk(PATCH_CHUNKS[name]);
    for (const [pairName, triple] of triples) {
      assert.equal(mod.PAIRS[pairName], triple, `${pairName}: PAIRS holds the exported triple`);
      assert.ok(Object.isFrozen(triple), `${pairName}: frozen`);
      assert.ok(triple[0].length > 0 && triple[2] >= 1, `${pairName}: non-empty from, count >= 1`);
      assert.equal(countMatches(vendored, triple[0]), triple[2], `${pairName}: raw vendored count`);
    }
  });

  test(`${name}: apply throws with the pair's name and counts when a from no longer matches or matches too often`, () => {
    const mod = PATCH_MODULES[name];
    const vendored = readVendoredChunk(PATCH_CHUNKS[name]);
    let text = vendored;
    mod.ORDER.forEach((pairName, i) => {
      const [from, , expected] = mod.PAIRS[pairName];
      const rest = mod.ORDER.slice(i);
      // At the pair's chain position: drifted text matches 0 times, an extra copy matches expected + 1.
      const missing = drift(text, from);
      assert.equal(countMatches(missing, from), 0);
      assert.throws(() => mod.apply(missing, rest), { message: guardMessage(name, pairName, 0, expected) });
      assert.throws(() => mod.apply(`${text}\n${from}`, rest), { message: guardMessage(name, pairName, expected + 1, expected) });
      // The same drift in the raw vendored text fails the full apply() on this pair.
      assert.throws(() => mod.apply(drift(vendored, from)), { message: guardMessage(name, pairName, 0, expected) });
      text = mod.apply(text, [pairName]);
    });
  });
}

test('apply guards: errors are one short line that never contains chunk text; bad input and unknown pairs are named', () => {
  for (const [name, mod] of Object.entries(PATCH_MODULES)) {
    const [first] = mod.ORDER;
    const [from] = mod.PAIRS[first];
    let err;
    try { mod.apply(drift(readVendoredChunk(PATCH_CHUNKS[name]), from)); } catch (e) { err = e; }
    assert.ok(err instanceof Error);
    assert.ok(!err.message.includes('\n') && err.message.length < 120, err.message);
    assert.ok(!err.message.includes(from.slice(0, 24)));
    assert.throws(() => mod.apply(null), { message: `${moduleFile(name)}: source is null, expected a string` });
    assert.throws(() => mod.apply(undefined), { message: `${moduleFile(name)}: source is undefined, expected a string` });
    assert.throws(() => mod.apply('', ['noSuchPair']), { message: `${moduleFile(name)}: unknown pair noSuchPair` });
    assert.throws(() => mod.apply('', ['toString']), { message: `${moduleFile(name)}: unknown pair toString` });
    assert.throws(() => mod.apply(''), { message: guardMessage(name, first, 0, mod.PAIRS[first][2]) });
  }
});

test('build.mjs: the chunk-P5CV6FJE.js guard requires the series and Replay forward markers, which only the patched chunk holds', () => {
  const build = readFileSync(new URL('../../build.mjs', import.meta.url), 'utf8');
  const list = build.match(/const ncSeriesPatchMarkers = \[([^\]]*)\];/);
  assert.ok(list, 'ncSeriesPatchMarkers list present');
  const markers = [...list[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  for (const required of ['__ncSeriesGap', 'replay:forward-stalled', 'retryForward(']) assert.ok(markers.includes(required), required);
  assert.match(build, /if \(ncMissingSeriesMarkers\.length\) \{\n\s+throw new Error\(`chunk-P5CV6FJE\.js guard: vela-patches output is missing \$\{ncMissingSeriesMarkers\.join\(', '\)\}`\);/);
  // The marker guard sits inside the chunk-P5CV6FJE.js onLoad, before the existing template/flyout guard.
  const onLoad = build.indexOf("filter: /@luxalgo\\/vela\\/dist\\/chunk-P5CV6FJE\\.js$/");
  const guard = build.indexOf('const ncSeriesPatchMarkers');
  const flyout = build.indexOf("throw new Error('Template/flyout patch failed to match chunk-P5CV6FJE.js')");
  assert.ok(onLoad > 0 && onLoad < guard && guard < flyout, `${onLoad} < ${guard} < ${flyout}`);
  const vendored = readVendoredChunk(P5);
  const patched = patchedChunk(P5, ['replay', 'series-guard']);
  for (const m of markers) {
    assert.equal(countMatches(vendored, m), 0, `${m}: absent from the vendored chunk`);
    assert.ok(countMatches(patched, m) > 0, `${m}: present in the patched chunk`);
  }
});

test('replay and series-guard compose on chunk-P5CV6FJE.js in module order and in the build.mjs chain order', () => {
  const moduleOrder = patchedChunk(P5, ['replay', 'series-guard']);
  const chainOrder = patchedChunk(P5, [['replay', replayPatches.MARKET_PAIRS], 'vela-patches/series-guard.mjs', ['replay', replayPatches.STEP_PAIRS]]);
  assert.equal(chainOrder, moduleOrder);
  assert.deepStrictEqual(replayPatches.ORDER, [...replayPatches.MARKET_PAIRS, ...replayPatches.STEP_PAIRS]);
  // A second application finds the first pair already replaced, and the guard names it.
  assert.throws(() => patchedChunk(P5, ['replay', 'replay']), { message: 'vela-patches/replay.mjs: facadeLoadMore matched 0, expected 1' });
});

test('BarStore: the class sliced from the vendored and the patched chunk merges pages exactly like the vendored class', async () => {
  // Oracle: the real BarStore export of the vendored ES module (imported, not sliced).
  const { BarStore: VendoredBarStore } = await import(new URL(P5, VELA_DIST_URL).href);
  // Classes under test: sliced from the text and run in vm. `symbolOf` is the module-scope
  // helper that purgeOutside references, sliced from the same text.
  const SlicedVendored = loadClass(readVendoredChunk(P5), 'BarStore', { functions: ['symbolOf'] });
  const SlicedPatched = loadClass(patchedChunk(P5, ['replay', 'series-guard']), 'BarStore', { functions: ['symbolOf'] });

  const KEY = 'fxcm|XAUUSD|15';
  const T0 = Date.UTC(2026, 9, 19, 21, 0);
  const bar = (i, close) => ({ time: T0 + i * M15, open: 4100 + i, high: 4102 + i, low: 4099 + i, close, volume: 10 + i });
  const cached = [bar(3, 4103.5), bar(4, 4104.5), bar(5, 4105.5), bar(6, 4106.5)];
  // Older page, unsorted, overlapping the cached bar at index 3 with a different close.
  const incoming = [bar(2, 4102.5), bar(0, 4100.5), bar(3, 9999), bar(1, 4101.5)];
  const exercise = (Store) => {
    const s = new Store();
    const first = plain(s.merge(KEY, cached));
    const second = plain(s.merge(KEY, incoming));
    const got = plain(s.get(KEY));
    const emptyKeepsSeries = s.merge(KEY, []) === s.get(KEY);
    const emptyUnknown = plain(s.merge('fxcm|EURUSD|15', []));
    s.markCovered(KEY, T0 + 2 * M15);
    s.markCovered(KEY, T0);
    const covered = s.coveredFromOf(KEY);
    s.retainSymbol('EURUSD');
    const purged = s.get(KEY) === undefined && s.coveredFromOf(KEY) === undefined;
    return { first, second, got, emptyKeepsSeries, emptyUnknown, covered, purged };
  };

  const oracle = exercise(VendoredBarStore);
  // Hand-computed from BarStore.merge (chunk-P5CV6FJE.js:714-722): dedup by time with the
  // incoming bar winning, sorted by time; an empty page returns the stored series unchanged.
  const merged = [bar(0, 4100.5), bar(1, 4101.5), bar(2, 4102.5), bar(3, 9999), bar(4, 4104.5), bar(5, 4105.5), bar(6, 4106.5)];
  assert.deepStrictEqual(oracle, { first: cached, second: merged, got: merged, emptyKeepsSeries: true, emptyUnknown: [], covered: T0, purged: true });
  // No pair in these modules touches BarStore today, so the patched slice equals the vendored
  // one; the patched check keeps the no-hook behavior pinned once series-guard patches merge.
  assert.deepStrictEqual(exercise(SlicedVendored), oracle);
  assert.deepStrictEqual(exercise(SlicedPatched), oracle);
});

test('replayMethods: the pair\'s methods are sliced from the patched chunk with exact boundaries', () => {
  const vendored = readVendoredChunk(P5);
  const patched = patchedChunk(P5, ['replay']);
  for (const n of REPLAY_METHOD_NAMES) {
    assert.throws(() => extractMethod(vendored, 'EngineOrchestrator', n), { message: `method EngineOrchestrator.${n} not found` });
  }
  const sources = REPLAY_METHOD_NAMES.map((n) => extractMethod(patched, 'EngineOrchestrator', n));
  // The pair's replacement is its methods (REPLAY_METHOD_NAMES), each indented by two spaces, then the original comment.
  const [from, to] = replayPatches.replayMethods;
  assert.equal(`${sources.map((s) => `  ${s}`).join('\n')}\n${from}`, to);
});

test('replayMethods: canChangeReplayResolution runs on the fake controller with the vendored timeframeToMs', async () => {
  const rawBars = mkBars(Date.UTC(2026, 11, 1, 0), H4, 40);
  const last = rawBars.at(-1).time;
  const revealedEnd = last + H4;
  const ctrl = createFakeReplayController({ market: { timeframe: '240' }, rawBars, replayQueue: mkBars(revealedEnd, H4, 20) });
  bindMethods(ctrl, patchedChunk(P5, ['replay']));
  ctrl.feed.loadRange.respond(mkBars(revealedEnd - 38 * M15, M15, 38), mkBars(revealedEnd - 10 * M15, M15, 10));

  assert.equal(await ctrl.canChangeReplayResolution('15'), true);
  assert.deepStrictEqual(ctrl.feed.loadRange.calls[0], { market: { ...ctrl.config.market, timeframe: '15' }, range: { to: revealedEnd - 1, limit: 38 } });
  assert.deepStrictEqual(ctrl.events.of('replay:tf-unavailable'), []);

  assert.equal(await ctrl.canChangeReplayResolution('15'), false);
  assert.deepStrictEqual(ctrl.events.of('replay:tf-unavailable'), [{ timeframe: '15', cursorTime: last, available: 10 }]);

  // A higher timeframe needs no load.
  assert.equal(await ctrl.canChangeReplayResolution('D'), true);
  assert.equal(ctrl.feed.loadRange.calls.length, 2);
});

test('replayMethods: replayLoadMore and replayLoadForward run on the fake controller with the vendored isNewerBar and the fake clock', async () => {
  const start = Date.UTC(2026, 10, 2, 0);
  const rawBars = mkBars(start, M15, 60);
  const queue = mkBars(start + 60 * M15, M15, 20);
  const ctrl = createFakeReplayController({ market: { timeframe: '15' }, rawBars, replayQueue: queue });
  const { context } = bindMethods(ctrl, patchedChunk(P5, ['replay']));
  assert.equal(vm.runInContext('Date.now()', context), ctrl.timers.now());

  // Backfill: the page overlaps the oldest bar by one, as the feed returns it.
  const older = mkBars(start - 50 * M15, M15, 51, 4000);
  ctrl.feed.loadRange.respond(older);
  assert.deepStrictEqual(plain(await ctrl.replayLoadMore(900)), { added: 50, genesis: false });
  assert.deepStrictEqual(ctrl.feed.loadRange.calls[0].range, { to: start, limit: 901 });
  assert.deepStrictEqual(ctrl.callsOf('setBarSeries'), [[[...older.slice(0, 50), ...rawBars], { preserveView: true }]]);
  assert.deepStrictEqual(ctrl.callsOf('notifySessionsBars'), [['backfill']]);
  assert.deepStrictEqual(ctrl.events.of('history:progress'), [{ loaded: 110, target: 110 }]);
  assert.equal(ctrl.rawBars.length, 110);
  assert.equal(ctrl.replayBackfillInflight, null);

  // Forward: a chunk far from the live edge is appended and does not exhaust forward loading.
  const lastKnown = queue.at(-1).time;
  const fresh = mkBars(lastKnown + M15, M15, 100);
  ctrl.feed.loadRange.respond(fresh);
  assert.equal(await ctrl.replayLoadForward(), 100);
  assert.deepStrictEqual(ctrl.feed.loadRange.calls[1].range, { from: lastKnown + 1, to: ctrl.timers.now(), limit: 1200, anchor: 'from' });
  assert.equal(ctrl.replayQueue.length, 120);
  assert.deepStrictEqual(ctrl.events.of('replay:queue'), [{ remaining: 120 }]);
  assert.equal(ctrl.replayForwardExhausted, false);
  assert.equal(ctrl.replayForwardInflight, null);
});

test('fake timers: advance runs due timers in time order and drives Date in a vm context', async () => {
  const timers = createFakeTimers({ now: 1_000 });
  const order = [];
  timers.setTimeout(() => order.push('b'), 200);
  timers.setTimeout(() => {
    order.push('a');
    timers.setTimeout(() => order.push('c'), 50);
  }, 100);
  timers.clearTimeout(timers.setTimeout(() => order.push('x'), 120));
  await timers.advance(150);
  assert.deepStrictEqual(order, ['a', 'c']);
  assert.equal(timers.now(), 1_150);
  assert.deepStrictEqual(timers.pending().map((t) => t.remaining), [50]);
  await timers.advance(100);
  assert.deepStrictEqual(order, ['a', 'c', 'b']);
  assert.deepStrictEqual(timers.pending(), []);

  const context = createVelaContext({ timers });
  assert.equal(vm.runInContext('Date.now()', context), 1_250);
  assert.equal(vm.runInContext('new Date().getTime()', context), 1_250);
  assert.equal(vm.runInContext('typeof process + typeof require', context), 'undefinedundefined');
});
