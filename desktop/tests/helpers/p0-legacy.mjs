// The unfixed code of the P0 history-gaps / Replay / sync bugfix, for preservation comparisons
// (Properties 14-16, P-1..P-7 of .kiro/specs/p0-history-gaps-replay-sync/design.md).
//
// The copies live in desktop/tests/fixtures/p0-legacy/ and are listed with their source hashes in
// SOURCES.txt there. They were taken before any fix task and must never be edited. Their relative
// imports resolve to other copies only (desktop/tests/p0-legacy.test.mjs checks the import graph),
// so a later fix to a live module cannot change what these loaders return.
//
// Usage with node:test:
//   import * as legacy from './helpers/p0-legacy.mjs';
//   const engine = await legacy.loadLegacyEngine();          // { fxcmFeed, historyReader, ranges, ... }
//   const server = await legacy.loadLegacyServer();          // { candleDb, ..., openDb, closeAll }
//   after(() => server.closeAll());
//   const patches = await legacy.loadLegacyVelaPatches();    // { replay, 'series-guard', 'sync-source', applyPairs }
//   const src = await legacy.legacyPatchedChunk('chunk-P5CV6FJE.js', ['replay', 'series-guard']);
//   const { api } = legacy.loadLegacyTvReplay();             // window.__ncTvReplay of the unfixed tv-replay.js
//   const sync = await legacy.loadLegacyGlobalSync({ install: () => installEnv() });
//   legacy.legacyPillState({ globalSyncOn: false, cloud: 'Cloud synced' }).label; // 'Sync off'
//
// Module instances: ES modules are cached by URL, so every loader call returns the same instance
// unless `query` is passed. A query gives a fresh instance of the entry module only; its relative
// imports still resolve to the shared, unqueried copies.
//
// Safety: nothing here reads azure.key, FEED_KEY or any key file, opens a network connection,
// installs globals or imports azure-fxcm/server.mjs. desktop/fxcm/altare-feed.mjs and cloud-feed.mjs
// are in the snapshot for completeness but read credentials from the environment at import time,
// so importLegacy() refuses them.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const LEGACY_DIR_URL = new URL('../fixtures/p0-legacy/', import.meta.url);
export const LEGACY_DIR = fileURLToPath(LEGACY_DIR_URL);
export const SOURCES_URL = new URL('SOURCES.txt', LEGACY_DIR_URL);

/** URL of a snapshot file, from its path relative to the snapshot folder. */
export function legacyUrl(rel) {
  if (typeof rel !== 'string' || rel === '' || rel.startsWith('/') || rel.split('/').includes('..')) {
    throw new TypeError(`p0-legacy: invalid snapshot path ${JSON.stringify(rel)}`);
  }
  return new URL(rel, LEGACY_DIR_URL);
}

/** Absolute filesystem path of a snapshot file. */
export function legacyPath(rel) {
  return fileURLToPath(legacyUrl(rel));
}

/** Same value as `git hash-object <file>` (this repo has no .gitattributes filters). */
export function gitBlobHash(buf) {
  const data = typeof buf === 'string' ? Buffer.from(buf, 'utf8') : buf;
  return createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
}

/**
 * Parsed SOURCES.txt entries:
 * `{ kind: 'copy', snapshot, source, hash, status }` and
 * `{ kind: 'transcribed', snapshot: null, source, hash, status, lines }`.
 */
export function readLegacySources() {
  const entries = [];
  for (const raw of readFileSync(SOURCES_URL, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [kind, snapshot, source, hash, status, ...rest] = line.split(/\s+/);
    if (kind === 'copy') {
      entries.push({ kind, snapshot, source, hash, status });
    } else if (kind === 'transcribed') {
      const lines = (rest.find((f) => f.startsWith('lines=')) || 'lines=').slice('lines='.length);
      entries.push({ kind, snapshot: null, source, hash, status, lines });
    } else {
      throw new Error(`p0-legacy: unknown SOURCES.txt entry kind ${JSON.stringify(kind)}`);
    }
  }
  return entries;
}

// ---------------------------------------------------------------------------------------------
// Module loaders
// ---------------------------------------------------------------------------------------------

/** Mac engine modules (snapshot paths), keyed by the name loadLegacyEngine() returns. */
export const ENGINE_MODULES = Object.freeze({
  fxcmFeed: 'desktop/fxcm-feed.mjs',
  altareMonths: 'desktop/fxcm/altare-months.mjs',
  calendarHistory: 'desktop/fxcm/calendar-history.mjs',
  canonicalBars: 'desktop/fxcm/canonical-bars.mjs',
  historyCache: 'desktop/fxcm/history-cache.mjs',
  historyReader: 'desktop/fxcm/history-reader.mjs',
  historyStore: 'desktop/fxcm/history-store.mjs',
  ranges: 'desktop/fxcm/ranges.mjs',
  tickStream: 'desktop/fxcm/tick-stream.mjs',
});

/** Azure server modules, flat like the VM install and stage-server.mjs. */
export const SERVER_MODULES = Object.freeze({
  candleDb: 'azure-fxcm/candle-db.mjs',
  canonicalBars: 'azure-fxcm/canonical-bars.mjs',
  calendarHistory: 'azure-fxcm/calendar-history.mjs',
  altareMonths: 'azure-fxcm/altare-months.mjs',
});

/** Vela patch modules, keyed like vela-patch.mjs PATCH_MODULES (plus the shared apply step). */
export const VELA_PATCH_MODULES = Object.freeze({
  replay: 'vela-patches/replay.mjs',
  'series-guard': 'vela-patches/series-guard.mjs',
  'sync-source': 'vela-patches/sync-source.mjs',
  applyPairs: 'vela-patches/apply-pairs.mjs',
});

export const GLOBAL_SYNC_MODULE = 'chart/global-sync.js';
export const TV_REPLAY_SCRIPT = 'desktop/macos/tv-replay.js';

/** Snapshot files that read credentials from the environment at import time. Never imported. */
export const NON_IMPORTABLE = Object.freeze(['desktop/fxcm/altare-feed.mjs', 'desktop/fxcm/cloud-feed.mjs']);

/** Every snapshot module importLegacy() accepts. */
export const IMPORTABLE_MODULES = Object.freeze([
  ...Object.values(ENGINE_MODULES),
  ...Object.values(SERVER_MODULES),
  ...Object.values(VELA_PATCH_MODULES),
  GLOBAL_SYNC_MODULE,
]);

/**
 * Imports one snapshot module. `query` (string or number) gives a fresh instance of that module
 * only; its relative imports keep resolving to the shared copies.
 */
export function importLegacy(rel, { query } = {}) {
  if (NON_IMPORTABLE.includes(rel)) {
    throw new Error(`p0-legacy: ${rel} reads credentials at import time and is never imported`);
  }
  if (!IMPORTABLE_MODULES.includes(rel)) {
    throw new Error(`p0-legacy: ${JSON.stringify(rel)} is not an importable snapshot module`);
  }
  const url = legacyUrl(rel);
  if (query !== undefined && query !== null) url.search = new URLSearchParams({ legacy: String(query) }).toString();
  return import(url.href);
}

async function importAll(map, opts) {
  const names = Object.keys(map);
  const mods = await Promise.all(names.map((name) => importLegacy(map[name], opts)));
  return Object.fromEntries(names.map((name, i) => [name, mods[i]]));
}

/**
 * The unfixed Mac engine: `{ fxcmFeed, altareMonths, calendarHistory, canonicalBars, historyCache,
 * historyReader, historyStore, ranges, tickStream }`. `fxcmFeed` uses the other copies. Call
 * `fxcmFeed.createFeed` only with `enabled = false` (it reads azure.key otherwise).
 */
export function loadLegacyEngine() {
  return importAll(ENGINE_MODULES);
}

/**
 * The unfixed Azure candle store with its flat helpers: `{ candleDb, canonicalBars,
 * calendarHistory, altareMonths, openDb, closeAll }`. `openDb()` opens a ':memory:' store from the
 * legacy candle-db; `closeAll()` closes every store it opened. azure-fxcm/server.mjs is not part
 * of the snapshot (it spawns the ingestor at load time); test the serve rule through
 * `candleDb.liveServeMode` and `getBars`.
 */
export async function loadLegacyServer() {
  const mods = await importAll(SERVER_MODULES);
  const dbs = new Set();
  return {
    ...mods,
    openDb() {
      const db = mods.candleDb.createCandleDB(':memory:');
      dbs.add(db);
      return db;
    },
    closeAll() {
      for (const db of dbs) {
        try { db.close(); } catch {}
      }
      dbs.clear();
    },
  };
}

/**
 * The unfixed Vela patch modules: `{ replay, 'series-guard', 'sync-source', applyPairs }`.
 * The first three can be passed to vela-patch.mjs `patchedChunk(file, [module])`.
 */
export function loadLegacyVelaPatches() {
  return importAll(VELA_PATCH_MODULES);
}

/**
 * The vendored chunk with the unfixed patch modules applied in order. Each entry is a module
 * name ('replay', 'series-guard', 'sync-source') or a `[name, pairNames]` pair, as in
 * vela-patch.mjs `patchedChunk`. Only node_modules/@luxalgo/vela/dist is read.
 */
export async function legacyPatchedChunk(file, entries = []) {
  const patches = await loadLegacyVelaPatches();
  const resolve = (name) => {
    if (name === 'applyPairs' || !Object.hasOwn(patches, name)) {
      throw new Error(`p0-legacy: unknown Vela patch module ${JSON.stringify(name)}`);
    }
    return patches[name];
  };
  const { patchedChunk } = await import('./vela-patch.mjs');
  return patchedChunk(file, entries.map((e) => (Array.isArray(e) ? [resolve(e[0]), e[1]] : resolve(e))));
}

let globalSyncLoads = 0;

/**
 * Imports the unfixed chart/global-sync.js. The module reads `window`, `localStorage`,
 * `location`, `BroadcastChannel` and `globalThis.__ncSyncGuardInstalled` at import time, and this
 * loader installs none of them: pass `install` (for example the sync-env.mjs installer of
 * task 1.8) to set them up first. With `window` defined, set `BroadcastChannel = undefined` so no
 * channel keeps the process alive. Every call imports a fresh instance (cache-busting query
 * `?legacy=<query or a counter>`), because the module reads its boot state only once.
 * The module also sets `globalThis.__ncRunAsGlobalSyncApply` on import.
 */
export async function loadLegacyGlobalSync({ install, query } = {}) {
  if (typeof install === 'function') await install();
  return importLegacy(GLOBAL_SYNC_MODULE, { query: query ?? `gs-${++globalSyncLoads}` });
}

/**
 * Runs the unfixed desktop/macos/tv-replay.js in a new vm context, the same way
 * desktop/tests/tv-replay.test.mjs runs the live file. `windowProps` are assigned to the fake
 * window (for example `__ncActiveWorkspace`), `contextProps` override or extend the context
 * globals (for example fake `setTimeout`/`clearTimeout`). Returns
 * `{ api: window.__ncTvReplay, window, document, context }`.
 */
export function loadLegacyTvReplay({ windowProps = {}, contextProps = {} } = {}) {
  const window = Object.assign(new EventTarget(), { __ncActiveWorkspace: null }, windowProps);
  const document = Object.assign(new EventTarget(), {
    readyState: 'complete',
    querySelector: () => null,
  });
  const context = {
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
    ...contextProps,
  };
  vm.runInNewContext(readFileSync(legacyUrl(TV_REPLAY_SCRIPT), 'utf8'), context, {
    filename: legacyPath(TV_REPLAY_SCRIPT),
  });
  return { api: window.__ncTvReplay, window, document, context };
}

// ---------------------------------------------------------------------------------------------
// Sync pill (src/components/TerminalQuickBar.tsx, unfixed)
// ---------------------------------------------------------------------------------------------

/**
 * Source text of the unfixed pill expressions, whitespace-normalized (runs of whitespace become
 * one space). `label`, `dot` and `ariaLabel` are plain JS over `cloud` and `globalSyncOn`;
 * `tooltip` is JSX. `cloud` is `window.__ncDrawingCloudState?.() ?? ''` (TerminalQuickBar.tsx:32),
 * so '' on the web build.
 */
export const LEGACY_PILL_SOURCE = Object.freeze({
  file: 'src/components/TerminalQuickBar.tsx',
  hash: '409b3cda3feb3e4966892a5d6f4ab0a6fc800e7b',
  // :132  aria-label={`Global Sync (${globalSyncOn ? 'ON' : 'OFF'})`}
  ariaLabel: "`Global Sync (${globalSyncOn ? 'ON' : 'OFF'})`",
  // :137  <span className="hidden md:inline">{…}</span>
  label: "cloud ? (globalSyncOn ? 'Global Sync' : 'Sync off') : 'Sync'",
  // :139  className={`size-1.5 rounded-full ${…}`}
  dot: "cloud && cloud !== 'Cloud synced' ? 'bg-amber-500' : globalSyncOn ? 'bg-emerald-500' : 'bg-current opacity-40'",
  // :145-149  <TooltipContent side="bottom">{…}</TooltipContent>
  tooltip:
    "{cloud ? <><strong>{cloud}</strong><br/>{globalSyncOn ? 'Same symbol across all tabs, layouts and windows' : 'Drawings stay in this tab'}</> : globalSyncOn ? 'Global Sync ON — drawings sync across tabs & windows (click to isolate this chart)' : 'Global Sync OFF — independent chart (click to sync drawings globally)'}",
});

/** TerminalQuickBar.tsx:137 (git 409b3cda3feb3e4966892a5d6f4ab0a6fc800e7b), transcribed exactly. */
export function legacyPillLabel({ globalSyncOn, cloud }) {
  return cloud ? (globalSyncOn ? 'Global Sync' : 'Sync off') : 'Sync';
}

/** TerminalQuickBar.tsx:139, the dot class inside `size-1.5 rounded-full ${…}`. */
export function legacyPillDotClass({ globalSyncOn, cloud }) {
  return cloud && cloud !== 'Cloud synced' ? 'bg-amber-500' : globalSyncOn ? 'bg-emerald-500' : 'bg-current opacity-40';
}

/** TerminalQuickBar.tsx:132. */
export function legacyPillAriaLabel({ globalSyncOn }) {
  return `Global Sync (${globalSyncOn ? 'ON' : 'OFF'})`;
}

/**
 * TerminalQuickBar.tsx:145-149 as text lines. With a cloud state the JSX is
 * `<strong>{cloud}</strong><br/>{text}`, returned as `[cloud, text]`; otherwise `[text]`.
 */
export function legacyPillTooltip({ globalSyncOn, cloud }) {
  return cloud
    ? [cloud, globalSyncOn ? 'Same symbol across all tabs, layouts and windows' : 'Drawings stay in this tab']
    : [
        globalSyncOn
          ? 'Global Sync ON — drawings sync across tabs & windows (click to isolate this chart)'
          : 'Global Sync OFF — independent chart (click to sync drawings globally)',
      ];
}

const PILL_DOT_NAMES = Object.freeze({
  'bg-amber-500': 'amber',
  'bg-emerald-500': 'emerald',
  'bg-current opacity-40': 'dim',
});

/**
 * The unfixed pill in the shape of the fixed `syncPillState` (design section 15):
 * `{ label, dot, dotClass, tooltip, ariaLabel }`, where `dot` is 'amber', 'emerald' or 'dim'.
 */
export function legacyPillState({ globalSyncOn, cloud }) {
  const dotClass = legacyPillDotClass({ globalSyncOn, cloud });
  return {
    label: legacyPillLabel({ globalSyncOn, cloud }),
    dot: PILL_DOT_NAMES[dotClass],
    dotClass,
    tooltip: legacyPillTooltip({ globalSyncOn, cloud }),
    ariaLabel: legacyPillAriaLabel({ globalSyncOn }),
  };
}

// ---------------------------------------------------------------------------------------------
// Watchlist row text (src/components/WatchlistPanel.tsx and chart/watchlist.js, unfixed)
// ---------------------------------------------------------------------------------------------

/**
 * Source text of the unfixed watchlist row expressions, whitespace-normalized. `ticker`, `up`,
 * `chgClass` and `chgText` are plain JS over `it`, `quote`, `up` and `meta`; `price` and `tag`
 * are JSX. The tag is `findMeta(it.symbol).tag` (chart/watchlist.js:150, a SYMBOL_CATALOG
 * lookup), rendered verbatim, so it is an input here and not transcribed.
 */
export const LEGACY_WATCHLIST_SOURCE = Object.freeze({
  file: 'src/components/WatchlistPanel.tsx',
  hash: '6ab800c89f7780b41008625ec6e0c69a6f639dbf',
  // :388  const ticker = …;  (:155 uses the same rule for the active-symbol header)
  ticker: "it.symbol.split(':').slice(-1)[0] || it.symbol",
  // :390  const up = …;
  up: 'quote?.changePct != null ? quote.changePct >= 0 : true',
  // :439  ticker tag text
  tag: '{meta.tag}',
  // :444  price cell
  price: '{quote ? formatWatchPrice(quote.price) : <Skeleton className="ml-auto h-3 w-11" />}',
  // :449  Chg% class prefix, then :450-454 the conditional part
  chgClassPrefix: 'className={`group-hover/row:opacity-0 transition-opacity ${',
  chgClass: "quote?.changePct == null ? 'text-[var(--c-muted)]' : up ? 'text-[var(--c-up)]' : 'text-[var(--c-down)]'",
  // :457-459  Chg% text
  chgText: "quote?.changePct != null ? `${quote.changePct >= 0 ? '+' : ''}${quote.changePct.toFixed(2)}%` : meta.tag",
});

export const LEGACY_WATCH_PRICE_SOURCE = Object.freeze({
  file: 'chart/watchlist.js',
  hash: 'dac11cfa5ee5006cda03c7f11c375c8e038753a9',
  lines: '284-290',
});

/** WatchlistPanel.tsx:388 (git 6ab800c89f7780b41008625ec6e0c69a6f639dbf). */
export function legacyWatchTicker(symbol) {
  return symbol.split(':').slice(-1)[0] || symbol;
}

/** chart/watchlist.js:284-290 (git dac11cfa5ee5006cda03c7f11c375c8e038753a9), `formatWatchPrice`. */
export function legacyFormatWatchPrice(n) {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1000) return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n >= 10) return n.toFixed(2);
  if (n >= 1) return n.toFixed(4);
  return n.toFixed(5);
}

/** WatchlistPanel.tsx:444. `null` stands for the `<Skeleton>` shown without a quote. */
export function legacyWatchPriceText(quote) {
  return quote ? legacyFormatWatchPrice(quote.price) : null;
}

/** WatchlistPanel.tsx:390. */
export function legacyWatchUp(quote) {
  return quote?.changePct != null ? quote.changePct >= 0 : true;
}

/** WatchlistPanel.tsx:449-455, the full class string of the Chg% span. */
export function legacyWatchChgClass(quote) {
  const up = legacyWatchUp(quote);
  return `group-hover/row:opacity-0 transition-opacity ${
    quote?.changePct == null ? 'text-[var(--c-muted)]' : up ? 'text-[var(--c-up)]' : 'text-[var(--c-down)]'
  }`;
}

/** WatchlistPanel.tsx:457-459. `tag` is `findMeta(it.symbol).tag`. */
export function legacyWatchChgText(quote, tag) {
  return quote?.changePct != null ? `${quote.changePct >= 0 ? '+' : ''}${quote.changePct.toFixed(2)}%` : tag;
}

/** One unfixed row's text: `{ ticker, tag, price, up, chgText, chgClass }` (price null = Skeleton). */
export function legacyWatchRow({ symbol, quote = null, tag }) {
  return {
    ticker: legacyWatchTicker(symbol),
    tag,
    price: legacyWatchPriceText(quote),
    up: legacyWatchUp(quote),
    chgText: legacyWatchChgText(quote, tag),
    chgClass: legacyWatchChgClass(quote),
  };
}
