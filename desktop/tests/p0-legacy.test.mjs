// Self-test of the P0 legacy snapshot (desktop/tests/fixtures/p0-legacy/) and its loader
// (desktop/tests/helpers/p0-legacy.mjs).
//
// Permanent checks compare against the copies and against fixed values, so they keep passing
// after the fix tasks change the live sources.
//
// Checks titled "LIVE-PARITY" compare the snapshot and the hand transcriptions with today's live
// files. They only prove that the snapshot was taken faithfully, so each one runs only while the
// live file still has the hash recorded in SOURCES.txt and is skipped (with a reason) once a fix
// task changes that file. Remove them, or replace them with fixed values, if they get in the way.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import module from 'node:module';
import vm from 'node:vm';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as legacy from './helpers/p0-legacy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Runtime import graph: every module resolved from a snapshot module. Registered before any
// snapshot module is imported in this process (p0-legacy.mjs imports none at load time).
const resolvedFromLegacy = [];
const hooks = module.registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context);
    if (context.parentURL?.startsWith(legacy.LEGACY_DIR_URL.href)) {
      resolvedFromLegacy.push({ parent: context.parentURL, specifier, url: result.url });
    }
    return result;
  },
});
after(() => hooks.deregister());

// The copy list of task 1.6, as it stood at snapshot time.
const EXPECTED_COPIES = Object.freeze([
  'desktop/fxcm-feed.mjs',
  'desktop/fxcm/altare-feed.mjs',
  'desktop/fxcm/altare-months.mjs',
  'desktop/fxcm/calendar-history.mjs',
  'desktop/fxcm/canonical-bars.mjs',
  'desktop/fxcm/cloud-feed.mjs',
  'desktop/fxcm/history-cache.mjs',
  'desktop/fxcm/history-reader.mjs',
  'desktop/fxcm/history-store.mjs',
  'desktop/fxcm/ranges.mjs',
  'desktop/fxcm/tick-stream.mjs',
  'desktop/macos/tv-replay.js',
  'azure-fxcm/candle-db.mjs',
  'azure-fxcm/canonical-bars.mjs',
  'azure-fxcm/calendar-history.mjs',
  'azure-fxcm/altare-months.mjs',
  'vela-patches/apply-pairs.mjs',
  'vela-patches/replay.mjs',
  'vela-patches/series-guard.mjs',
  'vela-patches/sync-source.mjs',
  'chart/global-sync.js',
]);

const sources = legacy.readLegacySources();
const copies = sources.filter((e) => e.kind === 'copy');
const transcribed = sources.filter((e) => e.kind === 'transcribed');

function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
    const abs = path.join(dir, ent.name);
    return ent.isDirectory() ? walk(abs, base) : [path.relative(base, abs).split(path.sep).join('/')];
  });
}

const normalize = (s) => s.replace(/\s+/g, ' ');

function liveHash(rel) {
  return legacy.gitBlobHash(readFileSync(path.join(ROOT, rel)));
}

// Skip reason for a LIVE-PARITY check, or false while every live file is unchanged.
function liveParitySkip(...files) {
  const changed = files.filter(({ file, hash }) => liveHash(file) !== hash).map(({ file }) => file);
  return changed.length
    ? `live ${changed.join(', ')} changed since the P0 snapshot (expected after a fix task); the legacy values stay pinned by the fixed-value tests`
    : false;
}

// ---------------------------------------------------------------------------------------------
// Snapshot contents
// ---------------------------------------------------------------------------------------------

test('p0-legacy: SOURCES.txt lists exactly the task 1.6 copies, and every copy matches its recorded hash', () => {
  assert.deepEqual(copies.map((e) => e.snapshot).sort(), [...EXPECTED_COPIES].sort());
  const files = walk(legacy.LEGACY_DIR).sort();
  assert.deepEqual(files, ['SOURCES.txt', ...EXPECTED_COPIES].sort(), 'no stray or missing files in the snapshot');
  assert.ok(!files.some((f) => f.endsWith('.test.mjs')), 'the snapshot holds no test files');
  for (const e of copies) {
    assert.match(e.hash, /^[0-9a-f]{40}$/, `${e.snapshot}: hash`);
    assert.ok(['clean', 'untracked'].includes(e.status), `${e.snapshot}: status ${e.status}`);
    assert.equal(legacy.gitBlobHash(readFileSync(legacy.legacyUrl(e.snapshot))), e.hash, `${e.snapshot} was edited after the snapshot`);
  }
  // Flat server helpers are copies of the engine modules, like stage-server.mjs stages them.
  for (const name of ['canonical-bars', 'calendar-history', 'altare-months']) {
    const server = copies.find((e) => e.snapshot === `azure-fxcm/${name}.mjs`);
    assert.equal(server.source, `desktop/fxcm/${name}.mjs`);
    assert.equal(server.hash, copies.find((e) => e.snapshot === `desktop/fxcm/${name}.mjs`).hash);
  }
});

test('p0-legacy: transcribed sources record the file hash that the helper constants cite', () => {
  const byFile = Object.fromEntries(transcribed.map((e) => [e.source, e]));
  assert.deepEqual(Object.keys(byFile).sort(), ['chart/watchlist.js', 'src/components/TerminalQuickBar.tsx', 'src/components/WatchlistPanel.tsx']);
  assert.equal(byFile[legacy.LEGACY_PILL_SOURCE.file].hash, legacy.LEGACY_PILL_SOURCE.hash);
  assert.equal(byFile[legacy.LEGACY_WATCHLIST_SOURCE.file].hash, legacy.LEGACY_WATCHLIST_SOURCE.hash);
  assert.equal(byFile[legacy.LEGACY_WATCH_PRICE_SOURCE.file].hash, legacy.LEGACY_WATCH_PRICE_SOURCE.hash);
  assert.equal(byFile[legacy.LEGACY_WATCH_PRICE_SOURCE.file].lines, legacy.LEGACY_WATCH_PRICE_SOURCE.lines);
  for (const e of transcribed) assert.ok(e.lines.length > 0, `${e.source}: lines`);
});

// Import and export-from clauses: `import a, {b as c} from '…'`, `import * as x from '…'`,
// `export {a} from '…'`, `export * from '…'`, side-effect `import '…'` and `import('…')`.
const IMPORT_FROM = /\bimport\s*(?:\{[^}]*\}|\*\s*as\s+[\w$]+|[\w$]+(?:\s*,\s*(?:\{[^}]*\}|\*\s*as\s+[\w$]+))?)\s*from\s*(['"])([^'"\n]+)\1/g;
const EXPORT_FROM = /\bexport\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(['"])([^'"\n]+)\1/g;
const IMPORT_BARE = /(?:^|[;\n])\s*import\s*(['"])([^'"\n]+)\1/g;
const IMPORT_CALL = /\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g;

function importSpecifiers(src) {
  return [IMPORT_FROM, EXPORT_FROM, IMPORT_BARE, IMPORT_CALL].flatMap((re) => [...src.matchAll(re)].map((m) => m[2]));
}

test('p0-legacy: the static import graph of every copy stays inside the snapshot', () => {
  const listed = new Set(copies.map((e) => legacy.legacyUrl(e.snapshot).href));
  // Scanner sanity check: the known relative imports of fxcm-feed.mjs are all found.
  const feedSpecs = importSpecifiers(readFileSync(legacy.legacyUrl('desktop/fxcm-feed.mjs'), 'utf8'));
  assert.deepEqual(feedSpecs.filter((s) => s.startsWith('.')).sort(), [
    './fxcm/altare-months.mjs',
    './fxcm/calendar-history.mjs',
    './fxcm/canonical-bars.mjs',
    './fxcm/history-reader.mjs',
    './fxcm/history-store.mjs',
    './fxcm/tick-stream.mjs',
  ]);
  for (const e of copies) {
    const url = legacy.legacyUrl(e.snapshot);
    const src = readFileSync(url, 'utf8');
    const dynamic = [...src.matchAll(/\bimport\s*\(\s*([^)]*)\)/g)].map((m) => m[1].trim());
    for (const arg of dynamic) assert.match(arg, /^(['"])[^'"]+\1$/, `${e.snapshot}: non-literal import(${arg})`);
    for (const spec of importSpecifiers(src)) {
      if (spec.startsWith('node:')) continue;
      assert.ok(spec.startsWith('./') || spec.startsWith('../'), `${e.snapshot}: unexpected package import ${spec}`);
      const target = new URL(spec, url).href;
      assert.ok(listed.has(target), `${e.snapshot}: ${spec} resolves outside the snapshot copies`);
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Module loaders
// ---------------------------------------------------------------------------------------------

test('p0-legacy: engine, server and Vela patch loaders import only snapshot files', async () => {
  const engine = await legacy.loadLegacyEngine();
  assert.deepEqual(Object.keys(engine).sort(), Object.keys(legacy.ENGINE_MODULES).sort());
  assert.equal(typeof engine.fxcmFeed.loadHistory, 'function');
  assert.equal(typeof engine.fxcmFeed.createFeed, 'function');
  assert.equal(typeof engine.historyReader.historyReader, 'function');
  assert.equal(typeof engine.historyStore.historyStore, 'function');
  assert.equal(typeof engine.ranges.historyRanges, 'function');
  assert.equal(typeof engine.canonicalBars.canonicalizeBars, 'function');
  assert.equal(engine.canonicalBars.classifyBarGap, undefined, 'the unfixed gap rule has no classifyBarGap');

  const server = await legacy.loadLegacyServer();
  try {
    assert.equal(typeof server.candleDb.liveServeMode, 'function');
    assert.notEqual(server.canonicalBars, engine.canonicalBars, 'server helpers are their own flat copies');
    const db = server.openDb();
    assert.deepEqual(db.getBars('EURUSD', '15', 0, 10), []);
  } finally {
    server.closeAll();
  }

  const patches = await legacy.loadLegacyVelaPatches();
  for (const name of ['replay', 'series-guard', 'sync-source']) assert.equal(typeof patches[name].apply, 'function', name);
  assert.equal(typeof patches.applyPairs.applyPairs, 'function');

  const fresh = await legacy.importLegacy(legacy.ENGINE_MODULES.ranges, { query: 'fresh-1' });
  assert.notEqual(fresh, engine.ranges, 'a query gives a fresh instance');

  for (const rel of legacy.NON_IMPORTABLE) {
    assert.throws(() => legacy.importLegacy(rel), /reads credentials at import time/);
  }
  assert.throws(() => legacy.importLegacy('desktop/macos/tv-replay.js'), /not an importable snapshot module/);
  assert.throws(() => legacy.legacyUrl('../helpers/p0-legacy.mjs'), /invalid snapshot path/);

  assert.ok(resolvedFromLegacy.length > 0, 'the resolve hook saw the snapshot imports');
  for (const r of resolvedFromLegacy) {
    assert.ok(r.url.startsWith('node:') || r.url.startsWith(legacy.LEGACY_DIR_URL.href), `${r.parent} -> ${r.specifier} resolved to ${r.url}`);
  }
  const edge = (from, to) => resolvedFromLegacy.some((r) => r.parent.startsWith(legacy.legacyUrl(from).href) && r.url === legacy.legacyUrl(to).href);
  assert.ok(edge('desktop/fxcm-feed.mjs', 'desktop/fxcm/history-reader.mjs'));
  assert.ok(edge('desktop/fxcm/history-reader.mjs', 'desktop/fxcm/ranges.mjs'));
  assert.ok(edge('azure-fxcm/candle-db.mjs', 'azure-fxcm/canonical-bars.mjs'));
  assert.ok(edge('vela-patches/replay.mjs', 'vela-patches/apply-pairs.mjs'));
});

test('p0-legacy: legacy Vela patches apply to the vendored chunks with their expected counts', async () => {
  const p5 = await legacy.legacyPatchedChunk('chunk-P5CV6FJE.js', ['replay', 'series-guard']);
  assert.ok(p5.includes('replayForwardExhausted'));
  const r4 = await legacy.legacyPatchedChunk('chunk-4RHDE7YW.js', ['sync-source']);
  assert.ok(r4.includes('noobchart:drawings-sync-changed'));
  await assert.rejects(() => legacy.legacyPatchedChunk('chunk-P5CV6FJE.js', ['applyPairs']), /unknown Vela patch module/);
});

const VELA_LIVE = copies
  .filter((e) => e.snapshot.startsWith('vela-patches/'))
  .map((e) => ({ file: e.source, hash: e.hash }));

test('p0-legacy: LIVE-PARITY legacy Vela patches produce the same chunk text as the live modules', { skip: liveParitySkip(...VELA_LIVE) }, async () => {
  const vp = await import('./helpers/vela-patch.mjs');
  assert.equal(await legacy.legacyPatchedChunk('chunk-P5CV6FJE.js', ['replay', 'series-guard']), vp.patchedChunk('chunk-P5CV6FJE.js', ['replay', 'series-guard']));
  assert.equal(await legacy.legacyPatchedChunk('chunk-4RHDE7YW.js', ['sync-source']), vp.patchedChunk('chunk-4RHDE7YW.js', ['sync-source']));
});

test('p0-legacy: loadLegacyTvReplay runs the snapshot in its own vm context', () => {
  const a = legacy.loadLegacyTvReplay();
  const b = legacy.loadLegacyTvReplay({ windowProps: { __ncTest: 1 } });
  assert.notEqual(a.api, b.api);
  assert.equal(b.window.__ncTest, 1);
  for (const fn of ['tfToMs', 'fmtTfBadge', 'aggregatePartialBar', 'computeTvReplayCut', 'installTvReplayOnChart', 'mount']) {
    assert.equal(typeof a.api[fn], 'function', fn);
  }
  const step = 15 * 60_000;
  const base = Date.UTC(2026, 11, 22, 8, 0, 0);
  const bars = Array.from({ length: 20 }, (_, i) => ({ time: base + i * step, open: 1 + i, high: 2 + i, low: i, close: 1.5 + i, volume: 1 }));
  const cut = a.api.computeTvReplayCut(bars, bars[9].time + step, step, bars.slice(0, 10), step);
  assert.equal(cut.cursorTime, bars[9].time);
  assert.equal(cut.partial, false);
  assert.equal(cut.anchorEnd, bars[9].time + step);
});

test('p0-legacy: loadLegacyGlobalSync runs install first and imports a fresh instance each time', async () => {
  const saved = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    guard: Object.getOwnPropertyDescriptor(globalThis, '__ncSyncGuardInstalled'),
    channel: Object.getOwnPropertyDescriptor(globalThis, 'BroadcastChannel'),
    apply: Object.getOwnPropertyDescriptor(globalThis, '__ncRunAsGlobalSyncApply'),
  };
  const install = (store) => () => {
    const map = new Map(Object.entries(store));
    globalThis.__ncSyncGuardInstalled = true;
    globalThis.BroadcastChannel = undefined;
    globalThis.window = Object.assign(new EventTarget(), {
      location: { search: '' },
      localStorage: {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
      },
    });
  };
  try {
    // E15 shape on the unfixed module: master '0' with the migration done stays off.
    const off = await legacy.loadLegacyGlobalSync({ install: install({ nc_w2_enable_all_sync_v1: '1', nc_w2_global_drawings_v1: '0' }) });
    assert.equal(off.isGlobalSyncEnabled(), false);
    const on = await legacy.loadLegacyGlobalSync({ install: install({ nc_w2_enable_all_sync_v1: '1', nc_w2_global_drawings_v1: '1' }) });
    assert.notEqual(on, off);
    assert.equal(on.isGlobalSyncEnabled(), true);
    assert.equal(off.isGlobalSyncEnabled(), false, 'the earlier instance keeps its own boot state');
  } finally {
    for (const [key, name] of [['window', 'window'], ['guard', '__ncSyncGuardInstalled'], ['channel', 'BroadcastChannel'], ['apply', '__ncRunAsGlobalSyncApply']]) {
      if (saved[key]) Object.defineProperty(globalThis, name, saved[key]);
      else delete globalThis[name];
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Sync pill
// ---------------------------------------------------------------------------------------------

const CLOUD_STATES = ['', undefined, 'Local only', 'Connecting', 'Saving', 'Retry pending', 'Offline', 'Cloud synced'];

test('p0-legacy: unfixed pill state, fixed values', () => {
  const st = (globalSyncOn, cloud) => legacy.legacyPillState({ globalSyncOn, cloud });
  assert.deepEqual(st(false, 'Cloud synced'), {
    label: 'Sync off',
    dot: 'dim',
    dotClass: 'bg-current opacity-40',
    tooltip: ['Cloud synced', 'Drawings stay in this tab'],
    ariaLabel: 'Global Sync (OFF)',
  });
  assert.deepEqual(st(true, 'Cloud synced'), {
    label: 'Global Sync',
    dot: 'emerald',
    dotClass: 'bg-emerald-500',
    tooltip: ['Cloud synced', 'Same symbol across all tabs, layouts and windows'],
    ariaLabel: 'Global Sync (ON)',
  });
  assert.deepEqual(st(true, ''), {
    label: 'Sync',
    dot: 'emerald',
    dotClass: 'bg-emerald-500',
    tooltip: ['Global Sync ON — drawings sync across tabs & windows (click to isolate this chart)'],
    ariaLabel: 'Global Sync (ON)',
  });
  assert.deepEqual(st(false, ''), {
    label: 'Sync',
    dot: 'dim',
    dotClass: 'bg-current opacity-40',
    tooltip: ['Global Sync OFF — independent chart (click to sync drawings globally)'],
    ariaLabel: 'Global Sync (OFF)',
  });
  assert.equal(st(false, 'Local only').label, 'Sync off');
  assert.equal(st(false, 'Saving').dot, 'amber');
  assert.equal(st(true, 'Offline').dot, 'amber');
  assert.equal(st(true, 'Retry pending').label, 'Global Sync');
});

test('p0-legacy: LIVE-PARITY transcribed pill matches TerminalQuickBar.tsx', { skip: liveParitySkip(legacy.LEGACY_PILL_SOURCE) }, () => {
  const live = normalize(readFileSync(path.join(ROOT, legacy.LEGACY_PILL_SOURCE.file), 'utf8'));
  for (const key of ['ariaLabel', 'label', 'dot', 'tooltip']) {
    assert.ok(live.includes(legacy.LEGACY_PILL_SOURCE[key]), `${key} snippet is in the live file`);
  }
  for (const globalSyncOn of [true, false]) {
    for (const cloud of CLOUD_STATES) {
      const ctx = { globalSyncOn, cloud };
      assert.equal(vm.runInNewContext(`(${legacy.LEGACY_PILL_SOURCE.label})`, { ...ctx }), legacy.legacyPillLabel(ctx));
      assert.equal(vm.runInNewContext(`(${legacy.LEGACY_PILL_SOURCE.dot})`, { ...ctx }), legacy.legacyPillDotClass(ctx));
      assert.equal(vm.runInNewContext(`(${legacy.LEGACY_PILL_SOURCE.ariaLabel})`, { ...ctx }), legacy.legacyPillAriaLabel(ctx));
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Watchlist row text
// ---------------------------------------------------------------------------------------------

const QUOTES = [
  null,
  { price: Number.NaN, changePct: null },
  { price: 2650.126, changePct: 0.1234 },
  { price: 1.083215, changePct: -0.5 },
  { price: 0.0123456, changePct: 0 },
  { price: 12.3456, changePct: -0.004 },
  { price: 1000, changePct: 12.345 },
  { price: Infinity, changePct: undefined },
];
const SYMBOLS = ['FXCM:XAUUSD', 'XAUUSD', 'BINANCE:BTCUSDT', 'A:B:C', 'A:'];

test('p0-legacy: unfixed watchlist row text, fixed values', () => {
  assert.deepEqual(legacy.legacyWatchRow({ symbol: 'FXCM:XAUUSD', quote: { price: 2650.126, changePct: 0.1234 }, tag: 'FXCM' }), {
    ticker: 'XAUUSD',
    tag: 'FXCM',
    price: '2,650.13',
    up: true,
    chgText: '+0.12%',
    chgClass: 'group-hover/row:opacity-0 transition-opacity text-[var(--c-up)]',
  });
  assert.deepEqual(legacy.legacyWatchRow({ symbol: 'EURUSD', quote: { price: 1.083215, changePct: -0.5 }, tag: 'FX' }), {
    ticker: 'EURUSD',
    tag: 'FX',
    price: '1.0832',
    up: false,
    chgText: '-0.50%',
    chgClass: 'group-hover/row:opacity-0 transition-opacity text-[var(--c-down)]',
  });
  assert.deepEqual(legacy.legacyWatchRow({ symbol: 'BINANCE:BTCUSDT', quote: null, tag: 'SPOT' }), {
    ticker: 'BTCUSDT',
    tag: 'SPOT',
    price: null,
    up: true,
    chgText: 'SPOT',
    chgClass: 'group-hover/row:opacity-0 transition-opacity text-[var(--c-muted)]',
  });
  assert.equal(legacy.legacyWatchChgText({ price: 1, changePct: 0 }, 'X'), '+0.00%');
  assert.equal(legacy.legacyWatchChgText({ price: 1, changePct: null }, 'X'), 'X');
  assert.equal(legacy.legacyWatchTicker('A:'), 'A:');
  assert.equal(legacy.legacyWatchTicker('A:B:C'), 'C');
  assert.equal(legacy.legacyFormatWatchPrice(0.0123456), '0.01235');
  assert.equal(legacy.legacyFormatWatchPrice(12.3456), '12.35');
  assert.equal(legacy.legacyFormatWatchPrice(1000), '1,000.00');
  assert.equal(legacy.legacyFormatWatchPrice(Number.NaN), '—');
  assert.equal(legacy.legacyFormatWatchPrice(Infinity), '—');
});

test('p0-legacy: LIVE-PARITY transcribed watchlist text matches WatchlistPanel.tsx and chart/watchlist.js', { skip: liveParitySkip(legacy.LEGACY_WATCHLIST_SOURCE, legacy.LEGACY_WATCH_PRICE_SOURCE) }, () => {
  const S = legacy.LEGACY_WATCHLIST_SOURCE;
  const live = normalize(readFileSync(path.join(ROOT, S.file), 'utf8'));
  for (const key of ['ticker', 'up', 'tag', 'price', 'chgClassPrefix', 'chgClass', 'chgText']) {
    assert.ok(live.includes(S[key]), `${key} snippet is in the live file`);
  }
  const priceSrc = readFileSync(path.join(ROOT, legacy.LEGACY_WATCH_PRICE_SOURCE.file), 'utf8');
  const m = priceSrc.match(/^export function formatWatchPrice\(n\) \{[\s\S]*?\n\}/m);
  assert.ok(m, 'formatWatchPrice is in chart/watchlist.js');
  assert.equal(priceSrc.slice(0, m.index).split('\n').length, 284, 'formatWatchPrice starts at line 284');
  const liveFormat = vm.runInNewContext(`(${m[0].replace(/^export /, '')})`, {});
  for (const q of QUOTES) {
    if (q) assert.equal(liveFormat(q.price), legacy.legacyFormatWatchPrice(q.price), `price ${q.price}`);
    const up = vm.runInNewContext(`(${S.up})`, { quote: q });
    assert.equal(up, legacy.legacyWatchUp(q));
    assert.equal(`group-hover/row:opacity-0 transition-opacity ${vm.runInNewContext(`(${S.chgClass})`, { quote: q, up })}`, legacy.legacyWatchChgClass(q));
    assert.equal(vm.runInNewContext(`(${S.chgText})`, { quote: q, meta: { tag: 'FXCM' } }), legacy.legacyWatchChgText(q, 'FXCM'));
  }
  for (const symbol of SYMBOLS) {
    assert.equal(vm.runInNewContext(`(${S.ticker})`, { it: { symbol } }), legacy.legacyWatchTicker(symbol), symbol);
  }
});
