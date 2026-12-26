// Shared two-window sync mount harness (.kiro/specs/p0-history-gaps-replay-sync, design.md
// sections 14 and 15). Used by Property 11 (task 18.5, p0-ui-sync.test.mjs) and the sync
// integration test (task 20.7, p0-integration.test.mjs). Moved verbatim from p0-ui-sync.test.mjs;
// the only additions are the bridge getters (getGlobalSync, getLayoutDrawingsSync) and the
// noobchart:workspace-mounted dispatch that ends mountWorkspace, which nothing in Property 11
// listens to.
//
// The harness composes the real pieces the way market-chart.js does, one "chart" per fake Mac
// window (helpers/sync-env.mjs): chart/global-sync.js (a fresh instance per window boot),
// chart/drawings-sync-policy.js, the market-chart.js mountWorkspace sync statements, top-level
// noobchart:global-sync-changed handler and bridge entries (sliced and pinned by
// readMountWiring), and the patched chunk-4RHDE7YW.js sync methods (readVelaSyncPieces). See the
// Property 11 header in p0-ui-sync.test.mjs for the full description. No network, no key files.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createSyncEnv, importGlobalSync } from './sync-env.mjs';
import { extractMethod, patchedChunk, scanCode } from './vela-patch.mjs';
import * as syncSourcePatch from '../../../vela-patches/sync-source.mjs';
import {
  createDrawingsSyncPersistListener,
  initialLayoutSync,
  shouldForceLayoutSync,
} from '../../../chart/drawings-sync-policy.js';

export const MARKET_CHART_URL = new URL('../../../market-chart.js', import.meta.url);
export const GS_MASTER_KEY = 'nc_w2_global_drawings_v1';
export const GS_MIGRATION_KEY = 'nc_w2_enable_all_sync_v1';
export const GS_REPAIR_KEY = 'nc_w2_global_sync_repair_v1';
export const GS_USER_KEY = 'nc_w2_global_sync_user_v1';
export const LAYOUT_SYNC_OFF_KEY = 'noobchart_drawings_sync_off_v1';
export const TABS_PREFIX = 'noobchart_tabs_state_v1:';
export const DRAWINGS_SYNC_EVENT = 'noobchart:drawings-sync-changed';
export const WINDOW_SEARCH = Object.freeze({ main: '', w2: '?nc_win=w2' });
export const WIN_KEYS = Object.freeze(['main', 'w2']);

const lineOf = (src, i) => src.slice(0, i).split('\n').length;
const squash = s => s.replace(/\s+/g, '');

/** Index of the `}` that closes the `{` at `open`. */
function matchBrace(src, open) {
  assert.equal(src[open], '{', `expected { at line ${lineOf(src, open)}`);
  const end = scanCode(src, open, (i, c, depth) => c === '}' && depth === 0);
  assert.ok(end > open, `unbalanced { at line ${lineOf(src, open)}`);
  return end;
}

/** Index of the `;` that ends the statement starting at `start`. */
function statementEnd(src, start) {
  let parens = 0;
  const end = scanCode(src, start, (i, c, depth) => {
    if (c === '(' || c === '[') parens += 1;
    else if (c === ')' || c === ']') parens -= 1;
    return c === ';' && depth === 0 && parens === 0;
  });
  assert.ok(end > start, `no terminating ; for the statement at line ${lineOf(src, start)}`);
  return end;
}

function findIn(src, text, from, to, label) {
  const at = src.indexOf(text, from);
  assert.ok(at >= from && (to == null || at < to), `market-chart.js still contains ${label} (${JSON.stringify(text.slice(0, 80))})`);
  return at;
}

/** `function mountWorkspace(...) {...}`: start, body `{` and closing `}`. */
export function mountRange(src) {
  const start = findIn(src, 'function mountWorkspace(', 0, null, 'function mountWorkspace(');
  let parens = 0;
  let closed = false;
  const open = scanCode(src, start, (i, c) => {
    if (c === '(') parens += 1;
    else if (c === ')') {
      parens -= 1;
      if (parens === 0) closed = true;
    }
    return closed && parens === 0 && c === '{';
  });
  assert.ok(open > start, 'mountWorkspace has a body');
  return { start, open, end: matchBrace(src, open) };
}

let wiringMemo = null;
/** The market-chart.js slices the harness runs, with the checks that pin them. */
export function readMountWiring() {
  if (wiringMemo) return wiringMemo;
  const src = readFileSync(MARKET_CHART_URL, 'utf8');
  const fn = mountRange(src);
  const at = {};
  const slice = {};

  // shouldForceActiveLayoutSync (top level, before mountWorkspace).
  at.f1 = findIn(src, 'function shouldForceActiveLayoutSync() {', 0, fn.start, 'function shouldForceActiveLayoutSync() before mountWorkspace');
  slice.f1 = src.slice(at.f1, matchBrace(src, src.indexOf('{', at.f1)) + 1);
  assert.ok(squash(slice.f1).includes(squash("return shouldForceLayoutSync({ desktop: Boolean(window.__ncSyncGuardInstalled), globalSync: isGlobalSyncEnabled(), layoutChoice: getActiveTab()?.drawingsSync, });")),
    'shouldForceActiveLayoutSync passes desktop, Global Sync and the active tab choice to shouldForceLayoutSync');

  // mountWorkspace: initialLayoutSync, listener removal, constructor, forced sync-all, listener.
  at.m1 = findIn(src, 'const initialDrawingsSync = initialLayoutSync({', fn.open, fn.end, 'the initialLayoutSync call in mountWorkspace');
  slice.m1 = src.slice(at.m1, statementEnd(src, at.m1) + 1);
  assert.ok(squash(slice.m1).includes(squash("desktop: Boolean(window.__ncSyncGuardInstalled), globalSync: isGlobalSyncEnabled(), layoutChoice: getActiveTab()?.drawingsSync, legacyOff: localStorage.getItem('noobchart_drawings_sync_off_v1'),")),
    'initialLayoutSync gets desktop, Global Sync, the active tab choice and the legacy key');
  at.m2 = findIn(src, 'if (window.__ncDrawingsSyncPersistListener) {', at.m1, fn.end, 'the previous-listener removal after initialLayoutSync');
  slice.m2 = src.slice(at.m2, matchBrace(src, src.indexOf('{', at.m2)) + 1);
  assert.match(slice.m2, /window\.removeEventListener\(\s*'noobchart:drawings-sync-changed'\s*,\s*window\.__ncDrawingsSyncPersistListener\s*\)/, 'the removal block removes the previous listener');
  at.ctor = findIn(src, 'workspace = new VelaWorkspace(host, {', at.m2, fn.end, 'new VelaWorkspace( after the removal');
  const ctorEnd = statementEnd(src, at.ctor);
  const ctor = src.slice(at.ctor, ctorEnd + 1);
  assert.ok(squash(ctor).includes(squash('sync: { crosshair: true, drawings: initialDrawingsSync, timeframe: false },')), 'the workspace gets sync.drawings = initialDrawingsSync');
  assert.equal([...src.slice(fn.open, fn.end).matchAll(/new VelaWorkspace\(/g)].length, 1, 'mountWorkspace builds one workspace');
  assert.ok(!/sync/i.test(src.slice(at.m2 + slice.m2.length, at.ctor)), 'no sync code between the listener removal and new VelaWorkspace(');
  at.m3 = findIn(src, 'if (shouldForceActiveLayoutSync()) {', ctorEnd, fn.end, 'the forced sync-all block after new VelaWorkspace(');
  assert.equal(squash(src.slice(ctorEnd + 1, at.m3)), 'window.__ncActiveWorkspace=workspace;', 'only window.__ncActiveWorkspace = workspace sits between the constructor and the sync-all block');
  slice.m3 = src.slice(at.m3, matchBrace(src, src.indexOf('{', at.m3)) + 1);
  assert.ok(squash(slice.m3).includes(squash("if (localStorage.getItem('noobchart_drawings_sync_off_v1') === '1') localStorage.setItem('noobchart_drawings_sync_off_v1','0');")), 'the sync-all block clears the legacy key');
  assert.ok(squash(slice.m3).includes(squash("if (workspace.sync.get('drawings') !== true) workspace.sync.set('drawings',true);")), 'the sync-all block forces layout drawings sync on');
  at.m4 = findIn(src, 'window.__ncDrawingsSyncPersistListener = createDrawingsSyncPersistListener({', at.m3, fn.end, 'the policy listener after the sync-all block');
  const m4End = statementEnd(src, at.m4);
  slice.m4 = src.slice(at.m4, m4End + 1);
  assert.ok(squash(slice.m4).includes(squash('recordLayoutChoice: setActiveTabDrawingsSync,')), 'the listener records the choice with setActiveTabDrawingsSync');
  assert.ok(squash(slice.m4).includes(squash("try { localStorage.setItem('noobchart_drawings_sync_off_v1', value); } catch {}")), 'the listener writes the legacy key');
  assert.equal(src.slice(at.m3 + slice.m3.length, at.m4).replace(/\/\/[^\n]*/g, '').trim(), '', 'only a comment sits between the sync-all block and the listener');
  slice.m5 = "window.addEventListener('noobchart:drawings-sync-changed', window.__ncDrawingsSyncPersistListener);";
  at.m5 = findIn(src, slice.m5, m4End, fn.end, 'the listener attach');
  assert.equal(src.slice(m4End + 1, at.m5).trim(), '', 'the listener is attached right after it is created');

  // layout:changed handler: its first statement is the guarded forced sync.
  const onLayout = "workspace.on('layout:changed', () => {";
  at.m6Handler = findIn(src, onLayout, at.m5, fn.end, 'the layout:changed handler');
  const hOpen = at.m6Handler + onLayout.length - 1;
  const hEnd = matchBrace(src, hOpen);
  const firstStmt = hOpen + 1 + (src.slice(hOpen + 1).length - src.slice(hOpen + 1).trimStart().length);
  assert.ok(src.startsWith("if (shouldForceActiveLayoutSync() && workspace.sync.get('drawings')!==true)", firstStmt), 'the layout:changed handler starts with the guarded forced sync');
  slice.m6 = src.slice(firstStmt, statementEnd(src, firstStmt) + 1);
  assert.match(slice.m6, /workspace\.sync\.set\('drawings',\s*true\);$/, 'the layout:changed forced sync calls workspace.sync.set(drawings, true)');
  assert.equal(src.slice(hOpen, hEnd).split('sync.set(').length - 1, 1, 'the layout:changed handler has one sync.set call');

  // Top-level noobchart:global-sync-changed handler.
  at.g1 = findIn(src, "window.addEventListener('noobchart:global-sync-changed', ({detail}) => {", fn.end, null, 'the noobchart:global-sync-changed handler');
  slice.g1 = src.slice(at.g1, statementEnd(src, at.g1) + 1);
  assert.ok(squash(slice.g1).includes(squash("if (shouldForceActiveLayoutSync() && workspace.sync.get('drawings')!==true) workspace.sync.set('drawings',true);")), 'the global-sync-changed handler forces through shouldForceActiveLayoutSync');

  // Bridge.
  slice.b1 = "setGlobalSync: (on) => setGlobalSyncEnabled(Boolean(on), true, 'user'),";
  at.b1 = findIn(src, slice.b1, fn.end, null, "the bridge's setGlobalSync with source 'user'");

  // No other writer of Global Sync or the legacy layout key, and no other forced sync.
  const mountBody = src.slice(fn.open, fn.end);
  assert.ok(!mountBody.includes('setGlobalSyncEnabled'), 'mountWorkspace never calls setGlobalSyncEnabled');
  assert.equal(src.split('setGlobalSyncEnabled(').length - 1, 1, "market-chart.js calls setGlobalSyncEnabled( only in the bridge's setGlobalSync");
  assert.ok(!src.includes(GS_MASTER_KEY), 'market-chart.js never names the master key');
  assert.equal(src.split('sync.set(').length - 1, 3, 'market-chart.js calls sync.set( only at the three forced-sync sites');
  assert.equal([...src.matchAll(/setItem\(\s*'noobchart_drawings_sync_off_v1'/g)].length, 2, 'the legacy key is written only by the sync-all block and the listener');
  assert.ok(src.includes('setActiveTabDrawingsSync,') && src.split('setActiveTabDrawingsSync').length - 1 === 2, 'setActiveTabDrawingsSync is imported and used only by the listener');

  // Bridge getters the sync pill reads (TerminalQuickBar.tsx syncGridState, task 20.7).
  slice.b2 = 'getGlobalSync: () => isGlobalSyncEnabled(),';
  at.b2 = findIn(src, slice.b2, fn.end, null, "the bridge's getGlobalSync");
  slice.b3 = "getLayoutDrawingsSync: () => workspace?.sync?.get?.('drawings') === true,";
  at.b3 = findIn(src, slice.b3, fn.end, null, "the bridge's getLayoutDrawingsSync");
  assert.ok(Math.max(at.b1, at.b2, at.b3) - Math.min(at.b1, at.b2, at.b3) < 400, 'getGlobalSync, setGlobalSync and getLayoutDrawingsSync sit together in the bridge');

  // The last statement of mountWorkspace announces the mount (the pill re-reads the bridge).
  slice.m7 = "try { window.dispatchEvent(new CustomEvent('noobchart:workspace-mounted')); } catch {}";
  at.m7 = findIn(src, slice.m7, at.m6Handler, fn.end, 'the noobchart:workspace-mounted dispatch in mountWorkspace');
  assert.equal(src.slice(at.m7 + slice.m7.length, fn.end).trim(), '', 'the workspace-mounted dispatch is the last statement of mountWorkspace');

  const topLevel = `${slice.f1}\n${slice.g1}\n`;
  const factory = `(function (__newWorkspace, __phase) {
  return {
    mount() {
${slice.m1}
${slice.m2}
      workspace = __newWorkspace(initialDrawingsSync);
      __phase('force');
${slice.m3}
      __phase(null);
${slice.m4}
${slice.m5}
      workspace.on('layout:changed', () => {
${slice.m6}
      });
${slice.m7}
    },
    bridge: ({
${slice.b2}
${slice.b1}
${slice.b3}
    }),
  };
})`;
  const lines = Object.fromEntries(Object.entries(at).map(([k, v]) => [k, lineOf(src, v)]));
  wiringMemo = { topLevel, factory, lines };
  return wiringMemo;
}

let velaMemo = null;
/** The patched chunk-4RHDE7YW.js pieces the harness runs. */
export function readVelaSyncPieces() {
  if (velaMemo) return velaMemo;
  const patched = patchedChunk('chunk-4RHDE7YW.js', ['sync-source']);
  const count = text => patched.split(text).length - 1;
  const applySrc = extractMethod(patched, 'VelaWorkspace', 'applySyncSetting');
  assert.ok(applySrc.includes('applySyncSetting(kind, setting, align = false, source = "api")'), 'the patched applySyncSetting takes a source (default "api")');
  assert.ok(applySrc.includes('detail: { active: !!this.syncOpts.drawings, align: !!align, source }'), 'the patched applySyncSetting dispatches {active, align, source}');
  const bootSync = '    const sync = boot?.sync ?? opts.sync;\n';
  const bootLine = syncSourcePatch.bootSyncSource[1];
  assert.equal(count(bootSync + bootLine), 1, 'the constructor applies `boot?.sync ?? opts.sync` with source "boot"');
  const restoreLine = syncSourcePatch.restoreSyncSource[1];
  assert.equal(count(restoreLine), 1, 'applyState applies the layout sync with source "restore"');
  const toggle = syncSourcePatch.layoutToggleUserSource[1];
  assert.equal(count(toggle), 2, 'both layout dropdowns toggle with source "user"');
  const toolbar = syncSourcePatch.toolbarDrawingsSyncUserSource[1];
  assert.equal(count(toolbar), 1, 'the toolbar toggles with source "user"');
  const surfaceStart = '    this.sync = {\n      set: (kind, setting) => this.applySyncSetting(kind, setting === false ? void 0 : setting, true),\n';
  const sAt = patched.indexOf(surfaceStart);
  assert.ok(sAt >= 0 && count(surfaceStart) === 1, 'the sync control surface calls applySyncSetting without a source ("api")');
  const sEnd = patched.indexOf('\n    };', sAt);
  const surface = patched.slice(sAt, sEnd + '\n    };'.length);
  assert.ok(surface.includes('get: (kind) => this.syncOpts[kind],'), 'sync.get reads syncOpts');
  const code = `({
  Holder: (class VelaWorkspace {\n${applySrc}\n}),
  bootSync: function (boot, opts) { const SYNC_KINDS = ["drawings"];\n${bootSync}${bootLine} },
  restoreSync: function (st) { const SYNC_KINDS = ["drawings"];\n${restoreLine} },
  syncSurface: function () {\n${surface}\n },
  userSites: function () { return ({\n${toggle}\n${toolbar}\n}); },
})`;
  velaMemo = { code };
  return velaMemo;
}

// ------------------------------------------------------------------------------ harness

export function watchStorage(h, win, winKey) {
  const storage = win.localStorage;
  const setItem = storage.setItem.bind(storage);
  storage.setItem = (...args) => {
    const key = String(args[0]);
    const before = storage.getItem(key);
    setItem(...args);
    const after = storage.getItem(key);
    if (before !== after && (key === GS_MASTER_KEY || key === LAYOUT_SYNC_OFF_KEY)) {
      const snap = h.forceSnapshot;
      h.log.push({ winKey, key, before, after, phase: h.phase, bootIndex: h.bootIndex, forceOk: Boolean(snap && snap.globalSync && snap.choice !== 'off') });
    }
  };
}

/** A fake VelaWorkspace: the patched sync methods bound to the fields they touch. */
export function newWorkspace(h, chart, initialDrawingsSync) {
  const pk = chart.gs.getActivePersistKey();
  const ws = {
    syncOpts: {},
    cellsById: new Map(),
    drawingRemovalsOwed: new Set(),
    drawingsSettled: new Map(),
    drawToolbar: null,
    topbar: null,
    def: null,
    destroyed: false,
    persistKey: pk,
    handlers: new Map(),
    chartSymbolOf: () => '',
    relinkIdenticalDrawings() {},
    syncAllCellsFromMainLayout() {},
    refocusActive() {},
    persistNow() {},
    markStateDirty() {
      if (!this.destroyed) h.saved.set(pk, { ...this.syncOpts });
    },
    on(name, fn) {
      if (!this.handlers.has(name)) this.handlers.set(name, []);
      this.handlers.get(name).push(fn);
    },
    emit(name) {
      for (const fn of this.handlers.get(name) || []) fn();
    },
  };
  const desc = Object.getOwnPropertyDescriptor(chart.vela.Holder.prototype, 'applySyncSetting');
  Object.defineProperty(ws, 'applySyncSetting', { ...desc, enumerable: false });
  chart.vela.syncSurface.call(ws);
  // Every sync.set call outside an API action comes from one of market-chart.js's forced sites.
  const set = ws.sync.set;
  ws.sync.set = (kind, setting) => {
    if (!h.apiCall) {
      h.forced.push({ winKey: chart.winKey, kind, setting, globalSync: chart.gs.isGlobalSyncEnabled(), choice: chart.gs.getActiveTab()?.drawingsSync ?? null });
    }
    return set(kind, setting);
  };
  chart.user = chart.vela.userSites.call(ws);
  // VelaWorkspace constructor: the persisted layout's sync wins over opts.sync (source "boot").
  const boot = h.saved.has(pk) ? { sync: h.saved.get(pk) } : null;
  chart.vela.bootSync.call(ws, boot, { sync: { crosshair: true, drawings: initialDrawingsSync, timeframe: false } });
  return ws;
}

/** Boots (or reloads) the chart page of one window: a fresh global-sync.js instance and a mount. */
export async function bootChart(h, winKey) {
  const old = h.charts.get(winKey);
  if (old) {
    if (old.ctx.workspace) old.ctx.workspace.destroyed = true;
    h.env.closeWindow(old.win);
  }
  const win = h.env.openWindow({ search: WINDOW_SEARCH[winKey] });
  watchStorage(h, win, winKey);
  const gs = await importGlobalSync(h.env, { window: win });
  assert.equal(gs.getWindowKey(), winKey, 'the window key comes from the URL');
  const chart = { winKey, win, gs, user: null };
  h.bootIndex = h.boots++;
  h.phase = 'gs-boot';
  try { gs.getTabsState(); } finally { h.phase = null; }
  const velaCtx = vm.createContext({ dispatchEvent: ev => win.dispatchEvent(ev), CustomEvent: win.CustomEvent, console });
  chart.vela = vm.runInContext(readVelaSyncPieces().code, velaCtx, { filename: 'chunk-4RHDE7YW.js (patched sync pieces)' });
  const wiring = readMountWiring();
  chart.ctx = vm.createContext({
    window: win,
    localStorage: win.localStorage,
    queueMicrotask: fn => win.queueMicrotask(fn),
    CustomEvent: win.CustomEvent,
    isGlobalSyncEnabled: gs.isGlobalSyncEnabled,
    getActiveTab: gs.getActiveTab,
    setActiveTabDrawingsSync: gs.setActiveTabDrawingsSync,
    setGlobalSyncEnabled: gs.setGlobalSyncEnabled,
    initialLayoutSync,
    shouldForceLayoutSync,
    createDrawingsSyncPersistListener,
    workspace: null,
  });
  vm.runInContext(wiring.topLevel, chart.ctx, { filename: 'market-chart.js (top-level sync slices)' });
  const make = vm.runInContext(wiring.factory, chart.ctx, { filename: 'market-chart.js (mountWorkspace sync slices)' });
  chart.mc = make(
    initial => newWorkspace(h, chart, initial),
    phase => {
      h.phase = phase;
      h.forceSnapshot = phase === 'force'
        ? { globalSync: gs.isGlobalSyncEnabled(), choice: gs.getActiveTab()?.drawingsSync ?? null }
        : null;
    },
  );
  h.charts.set(winKey, chart);
  chart.mc.mount();
  return chart;
}

export function persistKeyOf(winKey, tabId) {
  return winKey === 'main' && tabId === 'tab-1' ? 'noobchart_workspace_v2' : `noobchart_workspace_win_${winKey}_${tabId}_v1`;
}

/** Seeded storage, saved layouts and layout-choice model for a generated initial state. */
export function seedFor(init) {
  const storage = {
    [GS_MIGRATION_KEY]: init.migration,
    [GS_MASTER_KEY]: init.master,
    [GS_REPAIR_KEY]: init.marker ? JSON.stringify({ at: 1, changed: false }) : null,
    [GS_USER_KEY]: init.user,
    [LAYOUT_SYNC_OFF_KEY]: init.legacy,
  };
  const saved = new Map();
  const choices = new Map(WIN_KEYS.map(k => [k, new Map()]));
  for (const winKey of WIN_KEYS) {
    const tabsInit = init[winKey];
    if (!tabsInit) continue;
    const tabs = tabsInit.tabs.map((t, i) => {
      const id = `tab-${i + 1}`;
      const persistKey = persistKeyOf(winKey, id);
      if (t.saved !== 'none') saved.set(persistKey, t.saved === 'on' ? { drawings: true } : {});
      if (t.choice) choices.get(winKey).set(id, t.choice);
      return { id, title: `Tab ${i + 1}`, symbol: 'FXCM:XAUUSD', timeframe: '15', persistKey, globalSync: t.globalSync, ...(t.choice ? { drawingsSync: t.choice } : {}) };
    });
    storage[TABS_PREFIX + winKey] = JSON.stringify({ activeTabId: tabs[tabsInit.active % tabs.length].id, nextIndex: tabs.length + 1, tabs });
  }
  return { storage, saved, choices };
}

/** The master key after the first boot: fresh-install migration, one-time repair, or absent -> '1'. */
export function expectedInitialMaster(init) {
  if (init.migration !== '1') return '1';
  if (!init.marker && init.master === '0' && init.user == null) return '1';
  return init.master ?? '1';
}

export function createHarness(init) {
  const { storage, saved, choices } = seedFor(init);
  const env = createSyncEnv({ storage, windows: [] });
  return {
    env, saved, choices,
    charts: new Map(),
    log: [], forced: [],
    phase: null, forceSnapshot: null, bootIndex: -1, boots: 0,
    apiCall: false, expectLayout: null,
    lastUser: null,
    initialMaster: expectedInitialMaster(init),
  };
}
