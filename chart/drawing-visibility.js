import { promoteDrawingScopes } from './drawing-store.js';
import { getNativeRenderer } from './perf-optimizer.js';
import { timeframeToMs } from './custom-tf-providers.js';
import { scopedStorage as localStorage } from '../workspace-cloud.mjs';
import {
  broadcastGlobalDrawingsUpdate,
  drawingsContentHash,
  getActiveTab,
  getTabScopeId,
  isApplyingGlobalSync,
  isGlobalSyncEnabled,
  markRemoteAppliedDoc,
  requestGlobalDrawingsSnapshot,
  runAsGlobalSyncApply,
  shouldIgnoreRemoteDoc,
  subscribeGlobalDrawingsSync,
} from './global-sync.js';

const DRAWINGS_BY_SYMBOL_KEY = 'noobchart_drawings_by_symbol_v1';
const HIDE_ALL_KEY = 'noobchart_hide_all_drawings_v1';
const LOCK_ALL_KEY = 'noobchart_lock_all_drawings_v1';
const MAX_STORED_SYMBOLS = 120;
const isDesktop = Boolean(globalThis.__ncSyncGuardInstalled);

function promoteSavedTabs(store) {
  const guard = globalThis.__ncSyncGuardApi;
  if (!guard || !isGlobalSyncEnabled()) return false;
  return promoteDrawingScopes(store,guard,()=>`dw-${crypto.randomUUID()}`);
}

const MULTI_CLICK_TOOLS = new Set(['path', 'polyline']);

const EYE_ON_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 12s3.5-6.2 9.8-6.2S21.8 12 21.8 12s-3.5 6.2-9.8 6.2S2.2 12 2.2 12Z"/><circle cx="12" cy="12" r="2.8"/></svg>`;
const EYE_OFF_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 3.5 20.5 20.5"/><path d="M10.4 6.1A9.8 9.8 0 0 1 12 5.8c6.3 0 9.8 6.2 9.8 6.2a16.8 16.8 0 0 1-3.2 4.1"/><path d="M6.7 7.6A16.5 16.5 0 0 0 2.2 12s3.5 6.2 9.8 6.2a9.9 9.9 0 0 0 4.6-1.1"/></svg>`;
const LOCK_ON_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`;
const LOCK_OFF_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.6-1.6"/></svg>`;

export function canonicalSymbolKey(symbol) {
  if (!symbol || typeof symbol !== 'string') return '';
  return symbol.trim().toUpperCase();
}

export function dedupeDrawingsList(list) {
  if (!Array.isArray(list) || list.length <= 1) return Array.isArray(list) ? list : [];
  const seen = new Set();
  const out = [];
  for (const d of list) {
    if (!d || typeof d !== 'object') continue;
    let sig;
    try {
      const a = Array.isArray(d.anchors) ? d.anchors.map((pt) => [Number(pt?.time) || 0, Number(pt?.price) || 0]) : [];
      const p = Array.isArray(d.points) ? d.points.map((pt) => [Number(pt?.time) || 0, Number(pt?.price) || 0]) : [];
      sig = `${d.type || ''}|${d.paneId || 'price'}|${JSON.stringify(a)}|${JSON.stringify(p)}|${JSON.stringify(d.style || null)}|${JSON.stringify(d.text ?? null)}|${d.visible !== false ? 1 : 0}|${d.locked ? 1 : 0}|${JSON.stringify(d.showOn ?? null)}|${JSON.stringify(d.visibility ?? null)}`;
    } catch {
      sig = String(d.id || out.length);
    }
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(d);
  }
  return out;
}

let symbolStoreCache = null;
let storeWriteTimer = 0;

function invalidateSymbolStoreCache() {
  symbolStoreCache = null;
}

function readSymbolStore() {
  if (symbolStoreCache && typeof symbolStoreCache === 'object') return symbolStoreCache;
  try {
    const raw = localStorage.getItem(DRAWINGS_BY_SYMBOL_KEY);
    if (!raw) {
      symbolStoreCache = {};
      return symbolStoreCache;
    }
    const parsed = JSON.parse(raw);
    const map = parsed && typeof parsed === 'object' ? parsed : {};
    let cleaned = false;
    for (const [k, entry] of Object.entries(map)) {
      if (entry && Array.isArray(entry.drawings) && entry.drawings.length > 1) {
        const deduped = dedupeDrawingsList(entry.drawings);
        if (deduped.length < entry.drawings.length) {
          map[k] = { ...entry, drawings: deduped };
          cleaned = true;
        }
      }
    }
    symbolStoreCache = map;
    if (promoteSavedTabs(map) || cleaned) {
      try { localStorage.setItem(DRAWINGS_BY_SYMBOL_KEY, JSON.stringify(map)); } catch {}
    }
    return symbolStoreCache;
  } catch {
    symbolStoreCache = {};
    return symbolStoreCache;
  }
}

function flushSymbolStoreNow() {
  if (storeWriteTimer) {
    window.clearTimeout(storeWriteTimer);
    storeWriteTimer = 0;
  }
  if (!symbolStoreCache || typeof symbolStoreCache !== 'object') return;
  try {
    localStorage.setItem(DRAWINGS_BY_SYMBOL_KEY, JSON.stringify(symbolStoreCache));
  } catch {}
}

function writeSymbolStore(map, { immediate = false } = {}) {
  try {
    const keys = Object.keys(map);
    if (!isDesktop && keys.length > MAX_STORED_SYMBOLS) {
      keys
        .sort((a, b) => (map[a]?.updatedAt || 0) - (map[b]?.updatedAt || 0))
        .slice(0, keys.length - MAX_STORED_SYMBOLS)
        .forEach((k) => {
          delete map[k];
        });
    }
    symbolStoreCache = map;
    if (immediate) {
      flushSymbolStoreNow();
      return;
    }
    if (!storeWriteTimer) {
      storeWriteTimer = window.setTimeout(() => {
        storeWriteTimer = 0;
        try {
          if (symbolStoreCache) localStorage.setItem(DRAWINGS_BY_SYMBOL_KEY, JSON.stringify(symbolStoreCache));
        } catch {}
      }, 150);
    }
  } catch {}
}

export function loadDrawingsForScope(scopeKey, legacySymbolKey = '', allowLegacyFallback = false) {
  if (!scopeKey) return { version: 1, drawings: [], updatedAt: 0, hasEntry: false };
  const map = readSymbolStore();
  const entry = map[scopeKey];
  if (entry && Array.isArray(entry.drawings)) {
    return {
      version: entry.version || 1,
      drawings: entry.drawings,
      updatedAt: Number(entry.updatedAt || 0),
      hasEntry: true,
    };
  }
  if (allowLegacyFallback && legacySymbolKey && legacySymbolKey !== scopeKey) {
    const legacy = map[legacySymbolKey];
    if (legacy && Array.isArray(legacy.drawings)) {
      return {
        version: legacy.version || 1,
        drawings: legacy.drawings,
        updatedAt: Number(legacy.updatedAt || 0),
        hasEntry: true,
      };
    }
  }
  return { version: 1, drawings: [], updatedAt: 0, hasEntry: false };
}

export function saveDrawingsForScope(scopeKey, doc, { immediate = false } = {}) {
  if (!scopeKey) return 0;
  const drawings = Array.isArray(doc?.drawings) ? doc.drawings : Array.isArray(doc) ? doc : [];
  const map = readSymbolStore();
  const prevTs = Number(map[scopeKey]?.updatedAt || 0);
  const nextTs = Math.max(Number(doc?.updatedAt || 0), Date.now(), prevTs + 1);
  map[scopeKey] = {
    version: doc?.version || 1,
    drawings,
    updatedAt: nextTs,
  };
  writeSymbolStore(map, { immediate });
  return nextTs;
}

export function loadDrawingsForSymbol(symbol) {
  return loadDrawingsForScope(canonicalSymbolKey(symbol));
}

export function saveDrawingsForSymbol(symbol, doc) {
  return saveDrawingsForScope(canonicalSymbolKey(symbol), doc);
}

export function getHideAllDrawings() {
  try {
    return localStorage.getItem(HIDE_ALL_KEY) === '1';
  } catch {
    return false;
  }
}

export function setHideAllDrawingsPref(hidden) {
  try {
    localStorage.setItem(HIDE_ALL_KEY, hidden ? '1' : '0');
  } catch {}
}

export function getLockAllDrawings() {
  try {
    return localStorage.getItem(LOCK_ALL_KEY) === '1';
  } catch {
    return false;
  }
}

export function setLockAllDrawingsPref(locked) {
  try {
    localStorage.setItem(LOCK_ALL_KEY, locked ? '1' : '0');
  } catch {}
}

function resolveChartBarMs(chart, nr) {
  const tf = chart?.market?.timeframe;
  if (tf) {
    const ms = timeframeToMs(tf);
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  const raw = nr?.coords?.barInterval;
  if (Number.isFinite(raw) && raw > 0) return raw;
  return 0;
}

const BAND_RULES = [
  { key: 's', fromMs: 0 },
  { key: '1', fromMs: 60_000 },
  { key: '5', fromMs: 5 * 60_000 },
  { key: '15', fromMs: 15 * 60_000 },
  { key: '60', fromMs: 60 * 60_000 },
  { key: '240', fromMs: 240 * 60_000 },
  { key: 'D', fromMs: 24 * 60 * 60_000 },
  { key: 'W', fromMs: 7 * 24 * 60 * 60_000 },
  { key: 'M', fromMs: 28 * 24 * 60 * 60_000 },
];

export const TV_VISIBILITY_UNITS = [
  { key: 'seconds', label: 'Seconds', minBound: 1, maxBound: 59 },
  { key: 'minutes', label: 'Minutes', minBound: 1, maxBound: 59 },
  { key: 'hours', label: 'Hours', minBound: 1, maxBound: 24 },
  { key: 'days', label: 'Days', minBound: 1, maxBound: 366 },
  { key: 'weeks', label: 'Weeks', minBound: 1, maxBound: 52 },
  { key: 'months', label: 'Months', minBound: 1, maxBound: 12 },
];

export function defaultTvVisibility() {
  return {
    ticks: true,
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
    ranges: true,
  };
}

export function sanitizeTvVisibility(v) {
  if (!v || typeof v !== 'object') return undefined;
  const out = defaultTvVisibility();
  if (typeof v.ticks === 'boolean') out.ticks = v.ticks;
  if (typeof v.ranges === 'boolean') out.ranges = v.ranges;
  for (const u of TV_VISIBILITY_UNITS) {
    const raw = v[u.key];
    if (raw && typeof raw === 'object') {
      const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : true;
      const rMin = Number.isFinite(Number(raw.min)) ? Math.max(u.minBound, Math.min(u.maxBound, Math.round(Number(raw.min)))) : u.minBound;
      const rMax = Number.isFinite(Number(raw.max)) ? Math.max(u.minBound, Math.min(u.maxBound, Math.round(Number(raw.max)))) : u.maxBound;
      out[u.key] = { enabled, min: Math.min(rMin, rMax), max: Math.max(rMin, rMax) };
    }
  }
  return out;
}

export function shownOnTvVisibility(visibility, barMs, timeframeStr = '') {
  if (!visibility || typeof visibility !== 'object') return true;
  const v = (
    typeof visibility.ticks === 'boolean' &&
    typeof visibility.ranges === 'boolean' &&
    visibility.seconds && visibility.minutes && visibility.hours && visibility.days && visibility.weeks && visibility.months
  ) ? visibility : sanitizeTvVisibility(visibility);
  if (!v) return true;
  const tf = String(timeframeStr || '').trim().toUpperCase();
  if (tf.endsWith('T') || (!(barMs > 0) && !tf.endsWith('R'))) {
    return v.ticks !== false;
  }
  if (tf.endsWith('R')) {
    return v.ranges !== false;
  }
  if (barMs < 60_000) {
    const sec = Math.max(1, Math.min(59, Math.round(barMs / 1000)));
    return Boolean(v.seconds.enabled && sec >= v.seconds.min && sec <= v.seconds.max);
  }
  if (barMs < 3_600_000) {
    const mins = Math.max(1, Math.min(59, Math.round(barMs / 60_000)));
    return Boolean(v.minutes.enabled && mins >= v.minutes.min && mins <= v.minutes.max);
  }
  if (barMs < 86_400_000) {
    const hrs = barMs / 3_600_000;
    return Boolean(v.hours.enabled && hrs >= v.hours.min && hrs <= v.hours.max);
  }
  if (barMs < 7 * 86_400_000) {
    const days = Math.max(1, Math.min(366, Math.round(barMs / 86_400_000)));
    return Boolean(v.days.enabled && days >= v.days.min && days <= v.days.max);
  }
  if (barMs < 28 * 86_400_000) {
    const weeks = Math.max(1, Math.min(52, Math.round(barMs / (7 * 86_400_000))));
    return Boolean(v.weeks.enabled && weeks >= v.weeks.min && weeks <= v.weeks.max);
  }
  const months = Math.max(1, Math.min(12, Math.round(barMs / (30 * 86_400_000))));
  return Boolean(v.months.enabled && months >= v.months.min && months <= v.months.max);
}

function bandForBarMs(barMs) {
  if (!(barMs > 0)) return null;
  let match = null;
  for (const band of BAND_RULES) {
    if (barMs >= band.fromMs) match = band.key;
  }
  return match;
}

/**
 * Check TradingView-style timeframe + visibility + symbol scoping rules.
 */
export function isDrawingVisibleForState(d, { barMs = 0, timeframeStr = '', hideAll = false, symbolKey = '', cellId = '', syncDrawings = false } = {}) {
  if (!d) return false;
  if (hideAll) return false;
  if (d.visible === false) return false;

  const ownerSym = d.props?.ncSymbol;
  if (ownerSym && symbolKey && canonicalSymbolKey(ownerSym) !== symbolKey) {
    return false;
  }
  if (!syncDrawings && d.props?.ncCellId && cellId && String(d.props.ncCellId) !== String(cellId)) {
    return false;
  }

  if (d.visibility && typeof d.visibility === 'object') {
    return shownOnTvVisibility(d.visibility, barMs, timeframeStr);
  }
  if (Array.isArray(d.showOn)) {
    if (d.showOn.length === 0) return false;
    const band = bandForBarMs(barMs);
    if (band !== null && !d.showOn.includes(band)) return false;
  }
  return true;
}

function dedupTrailingAnchors(anchors, proj, paneId) {
  if (!Array.isArray(anchors) || anchors.length < 2) return;
  while (anchors.length > 2) {
    const a = anchors[anchors.length - 1];
    const b = anchors[anchors.length - 2];
    if (!a || !b) break;
    if (a.time === b.time && a.price === b.price) {
      anchors.pop();
      continue;
    }
    if (proj) {
      const ax = proj.xOf(a.time);
      const bx = proj.xOf(b.time);
      const ay = proj.yOf(a.price, paneId);
      const by = proj.yOf(b.price, paneId);
      if (Number.isFinite(ax) && Number.isFinite(bx) && Number.isFinite(ay) && Number.isFinite(by)) {
        if (Math.hypot(ax - bx, ay - by) <= 4) {
          anchors.pop();
          continue;
        }
      }
    }
    break;
  }
}

/**
 * Install complete TradingView-accurate drawing visibility rules, per-symbol drawing isolation,
 * Hide All / Lock All toolbar controls, and Path/Polyline double-click & right-click exit.
 */
export function installDrawingRules(cell, { cloudSync, onSyncDrawingsCanvas, isDrawingsSyncActive, isPrimaryCell, isSilentLoading } = {}) {
  const chart = cell?.chart;
  const r = getNativeRenderer(chart);
  const ud = r?.userDrawings;
  if (!chart || !r || !ud || ud.__ncVisibilityInstalled) return;
  ud.__ncVisibilityInstalled = true;

  const cellId = String(cell.id || '0');
  const allowLegacyFallback = Boolean(isPrimaryCell?.() ?? (cellId === '0' || cellId === 'cell-0'));
  const ownerTabId = getActiveTab()?.id || 'tab-1';
  const boundTabScope = getTabScopeId();
  let boundGlobalSync = isGlobalSyncEnabled();
  let destroyed = false;
  let activeSymbolKey = canonicalSymbolKey(chart.market?.symbol || cell.symbol);
  let hideAll = getHideAllDrawings();
  let lockAll = getLockAllDrawings();
  let isSwappingSymbol = false;
  let isApplyingRemoteSync = false;
  let awaitingDataLoad = !(Array.isArray(r.bars) && r.bars.length > 0);
  let saveTimer = 0;
  let lastMultiFinishAt = 0;
  let hadLiveDrawings = (chart.drawings?.toJSON?.()?.drawings?.length || 0) > 0;
  let lastSymbolEditTs = 0;
  let pendingSymbolSwap = '';
  let loadSequence = 0;
  let globalToggleWaitTimer = 0;
  ud._ncIsLockAll = () => lockAll;

  const syncActive = () => Boolean(isDrawingsSyncActive?.());
  const globalOn = () => boundGlobalSync;
  const isPrimaryNow = () => {
    const ws = window.__ncActiveWorkspace;
    const firstId = ws?.order?.[0] ?? ws?.cells?.()?.[0]?.id;
    if (firstId != null) return String(firstId) === cellId;
    return allowLegacyFallback;
  };
  const scopeKeyFor = (symKey = activeSymbolKey) => {
    if (!symKey) return '';
    if (!globalOn()) {
      const indPrefix = boundTabScope || 'main-independent';
      return syncActive() ? `${indPrefix}::${symKey}` : `${indPrefix}::${cellId}::${symKey}`;
    }
    if (syncActive() || isPrimaryNow()) return symKey;
    return boundTabScope ? `${boundTabScope}::${cellId}::${symKey}` : `${cellId}::${symKey}`;
  };
  const stampLiveDrawings = (symKey = activeSymbolKey) => {
    if (!Array.isArray(ud.drawings)) return;
    for (const d of ud.drawings) {
      if (!d) continue;
      if (!d.props || typeof d.props !== 'object') d.props = {};
      if (!d.props.ncSymbol && symKey) d.props.ncSymbol = symKey;
      if (!d.props.ncCellId) d.props.ncCellId = cellId;
    }
  };

  const clearDrawingsCanvasNow = () => {
    try {
      if (ud.ctx && r.drawingsCanvas) {
        ud.ctx.clearRect(0, 0, r.drawingsCanvas.width, r.drawingsCanvas.height);
      }
      if (r.drawingsCanvas) r.drawingsCanvas.style.display = 'none';
    } catch {}
  };

  const syncCanvasVis = () => {
    onSyncDrawingsCanvas?.();
    if (r.drawingsCanvas) {
      const hasBars = Array.isArray(r.bars) && r.bars.length > 0;
      if (awaitingDataLoad || isSwappingSymbol || !hasBars) {
        clearDrawingsCanvasNow();
        return;
      }
      const visibleCount = typeof ud.onScreen === 'function' ? ud.onScreen().length : 0;
      const needDraw =
        visibleCount > 0 ||
        ud.activeTool != null ||
        ud.measureMode ||
        ud.eraserMode ||
        ud.externalGhost != null ||
        Boolean(ud.interaction?.isPlacing?.());
      r.drawingsCanvas.style.display = needDraw ? '' : 'none';
    }
  };

  const reconcileSelectionWithVisibility = () => {
    const shown = ud.onScreen();
    const shownIds = new Set(shown.map((d) => d.id));
    if (ud.hoveredId != null && !shownIds.has(ud.hoveredId)) {
      ud.hoveredId = null;
    }
    if (ud.textEditor && !shownIds.has(ud.textEditor.id)) {
      try { ud.finishTextEditor(true); } catch {}
    }
    const curSel = [...(ud.selectedIds || [])];
    const hiddenSelected = curSel.filter((id) => !shownIds.has(id));
    if (hiddenSelected.length > 0) {
      const nextSel = curSel.filter((id) => shownIds.has(id));
      const settingsOpen = Boolean(ud.popup?.panel?.isOpen?.() || ud.popup?.isPanelOpen?.());
      if (!settingsOpen) {
        try { ud.popup?.close?.(); } catch {}
      }
      try {
        chart.drawings?.select?.(nextSel);
      } catch {}
    }
  };

  // Patch onScreen so EVERY render, hover, hitTest, marquee select, and cursor query obeys TV + per-chart isolation rules
  const origOnScreen = typeof ud.onScreen === 'function' ? ud.onScreen.bind(ud) : () => ud.drawings || [];
  let cachedBase = null;
  let cachedStateKey = '';
  let cachedVisible = [];
  let onScreenRev = 0;
  ud.__ncInvalidateOnScreen = () => {
    onScreenRev += 1;
  };
  ud.onScreen = () => {
    if (awaitingDataLoad || isSwappingSymbol || hideAll) return [];
    const barMs = resolveChartBarMs(chart, r);
    const timeframeStr = chart?.market?.timeframe || '';
    const base = origOnScreen();
    if (!base.length) return base;
    const isSync = syncActive();
    const stateKey = `${onScreenRev}|${base.length}|${barMs}|${timeframeStr}|${activeSymbolKey}|${cellId}|${isSync ? 1 : 0}`;
    if (base === cachedBase && stateKey === cachedStateKey) return cachedVisible;
    cachedBase = base;
    cachedStateKey = stateKey;
    cachedVisible = base.filter((d) =>
      isDrawingVisibleForState(d, {
        barMs,
        timeframeStr,
        hideAll,
        symbolKey: activeSymbolKey,
        cellId,
        syncDrawings: isSync,
      })
    );
    return cachedVisible;
  };

  // Ensure syncDrawings stamps symbol + cell metadata & reconciles visibility/lock
  const origSyncDrawings = typeof ud.syncDrawings === 'function' ? ud.syncDrawings.bind(ud) : null;
  if (origSyncDrawings) {
    ud.syncDrawings = (docs) => {
      const res = origSyncDrawings(docs);
      if (Array.isArray(ud.drawings)) {
        for (const d of ud.drawings) {
          if (!d) continue;
          if (!d.props || typeof d.props !== 'object') d.props = {};
          if (activeSymbolKey && !d.props.ncSymbol) d.props.ncSymbol = activeSymbolKey;
          d.props.ncCellId = cellId;
          if (lockAll) d.locked = true;
        }
      }
      ud.__ncInvalidateOnScreen?.();
      reconcileSelectionWithVisibility();
      syncCanvasVis();
      return res;
    };
  }

  // Synchronously tag finished placements before the next paint frame
  if (ud.interaction && typeof ud.interaction.finalize === 'function') {
    const origFinalize = ud.interaction.finalize.bind(ud.interaction);
    ud.interaction.finalize = (...args) => {
      const res = origFinalize(...args);
      stampLiveDrawings(activeSymbolKey);
      return res;
    };
  }

  // Enforce TradingView background pass-through whenever Lock All mode is active
  if (ud.interaction) {
    const origHitAt = typeof ud.interaction.hitAt === 'function' ? ud.interaction.hitAt.bind(ud.interaction) : null;
    if (origHitAt) {
      ud.interaction.hitAt = (x, y, ignoreLocked = false) => {
        if (lockAll && ignoreLocked) return null;
        const hit = origHitAt(x, y, ignoreLocked);
        if (ignoreLocked && hit?.locked) return null;
        return hit;
      };
    }
    const origClaim = typeof ud.interaction.claim === 'function' ? ud.interaction.claim.bind(ud.interaction) : null;
    if (origClaim) {
      ud.interaction.claim = (x, y) => {
        if (ud.activeTool == null && ud.interaction.state?.kind === 'idle' && lockAll) return false;
        return origClaim(x, y);
      };
    }
    const origCursorAt = typeof ud.interaction.cursorAt === 'function' ? ud.interaction.cursorAt.bind(ud.interaction) : null;
    if (origCursorAt) {
      ud.interaction.cursorAt = (x, y) => {
        if (ud.activeTool == null && lockAll) return null;
        return origCursorAt(x, y);
      };
    }
  }

  // Per-TradingView rule: drawing/arming while Hide All is ON automatically shows drawings again
  const unhideOnDrawStart = () => {
    if (!hideAll) return;
    setHideAllState(false);
  };

  const origSetActiveTool = typeof ud.setActiveTool === 'function' ? ud.setActiveTool.bind(ud) : null;
  if (origSetActiveTool) {
    ud.setActiveTool = (type, style, defaults) => {
      if (type != null && hideAll) unhideOnDrawStart();
      return origSetActiveTool(type, style, defaults);
    };
  }

  // Exit Path / Polyline on Double-Click OR Right-Click cleanly
  const isPlacingMultiClick = () => {
    const st = ud.interaction?.state;
    if (!st || st.kind !== 'placing') return false;
    const type = st.draft?.type;
    if (MULTI_CLICK_TOOLS.has(type)) return true;
    const sch = st.draft?.anchorSchema?.();
    return Boolean(st.draft?.placementMode?.() === 'click' && sch && sch.max > sch.min);
  };

  const exitToolToCursor = () => {
    lastMultiFinishAt = performance.now();
    try { ud.interaction.snapAt = null; } catch {}
    try { ud.setActiveTool?.(null); } catch {}
    try { chart.drawings?.setTool?.(null); } catch {}
    try { ud.emit?.({ kind: 'arm', type: null }); } catch {}
    if (r.input?.el) r.input.el.style.cursor = '';
    ud.hoveredId = null;
    syncCanvasVis();
    ud.render();
  };

  const finishMultiClickTool = (dropLast) => {
    const st = ud.interaction?.state;
    if (!st || st.kind !== 'placing') return false;
    const draft = st.draft;
    const minPts = draft?.anchorSchema?.()?.min ?? 2;
    if (dropLast && Array.isArray(draft?.anchors)) {
      const proj = ud.deps?.projector?.();
      dedupTrailingAnchors(draft.anchors, proj, draft.paneId);
      if (draft.anchors.length > minPts && draft.anchors.length > 2) {
        // Also drop the extra single click emitted right before dblclick when cursor didn't move much
      }
    }
    if (draft?.anchors?.length >= minPts) {
      ud.interaction.finalize();
    } else {
      ud.interaction.cancel();
    }
    exitToolToCursor();
    return true;
  };

  const origCancelPlacement = typeof ud.cancelPlacement === 'function' ? ud.cancelPlacement.bind(ud) : null;
  ud.cancelPlacement = () => {
    if (isPlacingMultiClick()) {
      return finishMultiClickTool(false);
    }
    if (MULTI_CLICK_TOOLS.has(ud.activeTool)) {
      exitToolToCursor();
      return true;
    }
    return origCancelPlacement ? origCancelPlacement() : false;
  };

  const origDblClick = typeof ud.dblClick === 'function' ? ud.dblClick.bind(ud) : null;
  ud.dblClick = (x, y) => {
    if (isPlacingMultiClick()) {
      return finishMultiClickTool(true);
    }
    if (performance.now() - lastMultiFinishAt < 180) {
      return true;
    }
    return origDblClick ? origDblClick(x, y) : false;
  };

  // Prevent pane maximize double-click right after exiting path/polyline
  if (r.input && typeof r.input.doubleActivate === 'function') {
    const origDoubleActivate = r.input.doubleActivate.bind(r.input);
    r.input.doubleActivate = (x, y) => {
      if (performance.now() - lastMultiFinishAt < 180) return;
      return origDoubleActivate(x, y);
    };
  }

  // Persist current chart/symbol drawings & restore when switching symbols
  const persistCurrentSymbolDrawings = (symKey = activeSymbolKey, { immediateBroadcast = false, forceBroadcast = false } = {}) => {
    if (!symKey || isSwappingSymbol || (isApplyingGlobalSync() && !forceBroadcast)) return;
    if (isDesktop && (pendingSymbolSwap || symKey !== activeSymbolKey)) return;
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = 0;
    }
    try {
      stampLiveDrawings(symKey);
      const snap = chart.drawings?.toJSON?.();
      if (!snap || !Array.isArray(snap.drawings)) return;
      const isSync = syncActive();
      const filtered = snap.drawings.filter((d) => {
        const ownerSym = d?.props?.ncSymbol;
        if (ownerSym && canonicalSymbolKey(ownerSym) !== symKey) return false;
        if (!isSync && d?.props?.ncCellId && String(d.props.ncCellId) !== cellId) return false;
        return true;
      });
      const metadata = isDesktop ? new Map((ud.drawings || []).map(d=>[d.id,d.props])) : null;
      const stamped = {
        version: snap.version || 1,
        drawings: filtered.map((d) => ({
          ...d,
          props: { ...(d.props || {}), ncSymbol: d.props?.ncSymbol || symKey, ncCellId: d.props?.ncCellId || cellId,
            ...(metadata?.get(d.id)?.ncCreatedAt ? {ncCreatedAt:metadata.get(d.id).ncCreatedAt} : {}),
            ...(metadata?.get(d.id)?.ncUpdatedAt ? {ncUpdatedAt:metadata.get(d.id).ncUpdatedAt} : {}),
          },
        })),
      };
      const sk = scopeKeyFor(symKey);
      if (isDesktop) {
        const previous = loadDrawingsForScope(sk);
        // A workspace that is still mounting, switching markets or being
        // destroyed cannot author a deletion. Only a user edit can clear it.
        if (!stamped.drawings.length && !hadLiveDrawings && !immediateBroadcast) return;
        if (!stamped.drawings.length && filtered.length !== snap.drawings.length) return;
        if (!immediateBroadcast && (destroyed || awaitingDataLoad)) return;
        if (!forceBroadcast && previous.hasEntry &&
            drawingsContentHash(previous.drawings) === drawingsContentHash(stamped.drawings)) return;
      }
      const ws = window.__ncActiveWorkspace;
      if (isSync && stamped.drawings.length === 0 && !hadLiveDrawings) {
        const peerHasAny = ws?.cells?.()?.some?.((peer) => {
          if (!peer || String(peer.id) === cellId) return false;
          const peerSym = canonicalSymbolKey(peer.chart?.market?.symbol || peer.symbol);
          return peerSym === symKey && (peer.chart?.drawings?.all?.()?.length || 0) > 0;
        });
        if (peerHasAny) return;
      }
      hadLiveDrawings = stamped.drawings.length > 0;
      const savedTs = saveDrawingsForScope(sk, stamped, { immediate: forceBroadcast || (isDesktop && immediateBroadcast) });
      lastSymbolEditTs = Math.max(lastSymbolEditTs, savedTs || Date.now());
      stamped.updatedAt = savedTs;
      if (globalOn() && (syncActive() || isPrimaryNow()) && (!isApplyingRemoteSync && (!isApplyingGlobalSync() || forceBroadcast)) && sk === symKey) {
        broadcastGlobalDrawingsUpdate(symKey, stamped, { immediate: immediateBroadcast || forceBroadcast, force: forceBroadcast });
      }
      if (stamped.drawings.length === 0 && allowLegacyFallback && globalOn() && sk !== symKey) {
        const store = readSymbolStore();
        if (store[symKey] && Array.isArray(store[symKey].drawings) && store[symKey].drawings.length > 0) {
          const emptyDoc = { version: stamped.version, drawings: [], updatedAt: savedTs };
          saveDrawingsForScope(symKey, emptyDoc, { immediate: forceBroadcast });
          if (!isApplyingRemoteSync && (!isApplyingGlobalSync() || forceBroadcast)) {
            broadcastGlobalDrawingsUpdate(symKey, emptyDoc, { immediate: immediateBroadcast || forceBroadcast, force: forceBroadcast });
          }
          cloudSync?.scheduleSync?.(`drawings:${symKey}`, () => cloudSync.pushDrawings(symKey, []), 450);
        }
      }
      cloudSync?.scheduleSync?.(`drawings:${sk}`, () => cloudSync.pushDrawings(sk, stamped.drawings), 450);
    } catch {}
  };

  const loadSymbolDrawingsIntoChart = async (symKey) => {
    if (!symKey) return;
    const sequence = ++loadSequence;
    isSwappingSymbol = true;
    try {
      try { ud.popup?.close?.(); } catch {}
      try { ud.finishTextEditor?.(false); } catch {}
      try { ud.interaction?.cancel?.(); } catch {}
      ud.hoveredId = null;
      clearDrawingsCanvasNow();

      const sk = scopeKeyFor(symKey);
      const canFallbackGlobal = globalOn() && (allowLegacyFallback || syncActive() || isPrimaryNow());
      let doc = loadDrawingsForScope(sk, symKey, canFallbackGlobal);
      if (!doc.hasEntry && (!doc.drawings || doc.drawings.length === 0) && cloudSync?.user && typeof cloudSync.pullDrawings === 'function') {
        try {
          let remote = await cloudSync.pullDrawings(sk);
          if ((!remote || remote.length === 0) && canFallbackGlobal && sk !== symKey) {
            remote = await cloudSync.pullDrawings(symKey);
          }
          if (destroyed || sequence !== loadSequence || canonicalSymbolKey(chart.market?.symbol || cell.symbol) !== symKey) return;
          if (isDesktop && loadDrawingsForScope(sk).hasEntry) return;
          if (Array.isArray(remote) && remote.length > 0) {
            doc = { version: 1, drawings: remote, hasEntry: true };
            saveDrawingsForScope(sk, doc);
          }
        } catch {}
      }
      const isSync = syncActive();
      const ws = window.__ncActiveWorkspace;
      const peerDrawings = isSync && ws?.cells
        ? ws.cells().find((peer) => {
            if (!peer || String(peer.id) === cellId) return false;
            const peerSym = canonicalSymbolKey(peer.chart?.market?.symbol || peer.symbol);
            return peerSym === symKey && (peer.chart?.drawings?.all?.()?.length || 0) > 0;
          })?.chart?.drawings?.toJSON?.()?.drawings
        : null;
      if ((!isDesktop || !doc.hasEntry) && isSync && Array.isArray(peerDrawings) && peerDrawings.length > 0 && (!doc.drawings || doc.drawings.length === 0)) {
        doc = { version: 1, drawings: peerDrawings, hasEntry: true };
      }
      const currentInChart = chart.drawings?.toJSON?.()?.drawings || [];
      if (!isDesktop && isSync && (!doc.drawings || doc.drawings.length === 0) && currentInChart.length > 0) {
        const hasSyncedCopy = currentInChart.some((d) => !d?.props?.ncSymbol || canonicalSymbolKey(d.props.ncSymbol) === symKey);
        if (hasSyncedCopy) {
          stampLiveDrawings(symKey);
          return;
        }
      }
      const cleanDocs = dedupeDrawingsList(
        (doc.drawings || [])
          .filter((d) => !d?.props?.ncSymbol || canonicalSymbolKey(d.props.ncSymbol) === symKey)
          .map((d) => ({
            ...d,
            props: { ...(d.props || {}), ncSymbol: symKey, ncCellId: cellId },
          }))
      );
      doc = { version: doc.version || 1, drawings: cleanDocs, updatedAt: doc.updatedAt };
      chart.drawings?.fromJSON?.(doc);
      hadLiveDrawings = cleanDocs.length > 0;
      stampLiveDrawings(symKey);
    } finally {
      if (sequence !== loadSequence || destroyed) return;
      isSwappingSymbol = false;
      ud.__ncInvalidateOnScreen?.();
      reconcileSelectionWithVisibility();
      syncCanvasVis();
      ud.render();
      if (syncActive()) {
        runAsGlobalSyncApply(() => {
          try { window.__ncActiveWorkspace?.syncAllCellsFromMainLayout?.(); } catch {}
        });
      }
    }
  };

  // Seed initial symbol: isolate drawings cleanly per chart & symbol so unrelated Gold/symbol panes never leak
  if (activeSymbolKey) {
    const sk = scopeKeyFor(activeSymbolKey);
    const canFallback = globalOn() && (allowLegacyFallback || syncActive() || isPrimaryNow());
    const localForSym = loadDrawingsForScope(sk, activeSymbolKey, canFallback);
    const inChart = chart.drawings?.toJSON?.()?.drawings || [];
    const isSync = syncActive();
    const foreignInChart = inChart.some((d) => {
      const s = d?.props?.ncSymbol;
      if (s && canonicalSymbolKey(s) !== activeSymbolKey) return true;
      if (!isSync && d?.props?.ncCellId && String(d.props.ncCellId) !== cellId) return true;
      return false;
    });
    if (localForSym.hasEntry) {
      const sameIds =
        localForSym.drawings.length === inChart.length &&
        localForSym.drawings.every((d, idx) => Boolean(d?.id) && inChart[idx]?.id === d.id);
      if (!sameIds || foreignInChart || (isDesktop && drawingsContentHash(inChart)!==drawingsContentHash(localForSym.drawings))) {
        if (isDesktop || !(isSync && localForSym.drawings.length === 0 && !allowLegacyFallback)) {
          void loadSymbolDrawingsIntoChart(activeSymbolKey);
        }
      } else {
        stampLiveDrawings(activeSymbolKey);
      }
    } else if ((!allowLegacyFallback || !globalOn()) && inChart.length > 0 && !isDesktop) {
      // Secondary chart cell or independent Global Sync OFF tab/window with no scoped drawings yet must stay isolated
      void loadSymbolDrawingsIntoChart(activeSymbolKey);
    } else if (inChart.length > 0) {
      persistCurrentSymbolDrawings(activeSymbolKey);
    }
  }

  const schedulePersist = () => {
    if (isSwappingSymbol || !activeSymbolKey) return;
    stampLiveDrawings(activeSymbolKey);
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = 0;
      persistCurrentSymbolDrawings(activeSymbolKey);
    }, 180);
  };

  const flushPendingDrawings = () => {
    if (!isSwappingSymbol && activeSymbolKey && saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = 0;
      persistCurrentSymbolDrawings(activeSymbolKey);
    }
    if (!isDesktop || storeWriteTimer) flushSymbolStoreNow();
  };
  const flushRegistry = (window.__ncFlushDrawingStores ??= new Set());
  flushRegistry.add(flushPendingDrawings);

  chart.on('drawing:created', ({ id } = {}) => {
    if (id != null && Array.isArray(ud.drawings)) {
      const created = ud.drawings.find((d) => d && d.id === id);
      if (created) {
        if (!created.props || typeof created.props !== 'object') created.props = {};
        if (activeSymbolKey) created.props.ncSymbol = activeSymbolKey;
        created.props.ncCellId = cellId;
        if (isDesktop && !isSwappingSymbol && !isApplyingGlobalSync() && !window.__ncActiveWorkspace?.drawingSyncBusy) {
          created.props.ncCreatedAt = created.props.ncUpdatedAt = Date.now();
        }
      }
    }
    ud.__ncInvalidateOnScreen?.();
    stampLiveDrawings(activeSymbolKey);
    reconcileSelectionWithVisibility();
    syncCanvasVis();
    ud.render();
    if (!isApplyingGlobalSync() && !window.__ncActiveWorkspace?.drawingSyncBusy) {
      persistCurrentSymbolDrawings(activeSymbolKey, { immediateBroadcast: true });
    }
  });
  chart.on('drawing:edited', ({ id } = {}) => {
    if (isDesktop && !isSwappingSymbol && !isApplyingGlobalSync() && !window.__ncActiveWorkspace?.drawingSyncBusy) {
      const edited = ud.drawings?.find(d => d.id === id);
      if (edited) (edited.props ??= {}).ncUpdatedAt = Date.now();
    }
    ud.__ncInvalidateOnScreen?.();
    stampLiveDrawings(activeSymbolKey);
    reconcileSelectionWithVisibility();
    syncCanvasVis();
    ud.render();
    if (!isApplyingGlobalSync() && !window.__ncActiveWorkspace?.drawingSyncBusy) {
      persistCurrentSymbolDrawings(activeSymbolKey, { immediateBroadcast: true });
    }
  });
  chart.on('drawing:removed', () => {
    ud.__ncInvalidateOnScreen?.();
    if (!isApplyingGlobalSync() && !window.__ncActiveWorkspace?.drawingSyncBusy) {
      persistCurrentSymbolDrawings(activeSymbolKey, { immediateBroadcast: true });
    }
  });
  chart.on('drawing:replaced', () => {
    ud.__ncInvalidateOnScreen?.();
    stampLiveDrawings(activeSymbolKey);
    reconcileSelectionWithVisibility();
    syncCanvasVis();
    ud.render();
    if (!isApplyingGlobalSync() && !window.__ncActiveWorkspace?.drawingSyncBusy) {
      persistCurrentSymbolDrawings(activeSymbolKey, { immediateBroadcast: true });
    }
  });
  chart.on('drawing:history', () => {
    if (isSwappingSymbol || !activeSymbolKey) return;
    ud.__ncInvalidateOnScreen?.();
    stampLiveDrawings(activeSymbolKey);
    reconcileSelectionWithVisibility();
    syncCanvasVis();
    if (!isApplyingGlobalSync() && !window.__ncActiveWorkspace?.drawingSyncBusy) {
      persistCurrentSymbolDrawings(activeSymbolKey, { immediateBroadcast: true });
    }
    try { window.__ncActiveWorkspace?.markStateDirty?.(); } catch {}
    ud.render();
  });

  chart.on('load:start', (ev = {}) => {
    const incomingKey = canonicalSymbolKey(ev?.symbol || chart.market?.symbol || cell.symbol);
    if (incomingKey && activeSymbolKey && incomingKey !== activeSymbolKey) {
      persistCurrentSymbolDrawings(activeSymbolKey);
      if (!isDesktop) activeSymbolKey = incomingKey;
      else { loadSequence++; isSwappingSymbol = false; }
      pendingSymbolSwap = incomingKey;
    }
    if (isSilentLoading?.() && !pendingSymbolSwap) return;
    // Keep same-symbol TF switches flicker-free unless bars are missing or Replay is active
    const replayActive = Boolean(chart.replay?.state?.active);
    const hasBarsNow = Array.isArray(r.bars) && r.bars.length > 0;
    if (!pendingSymbolSwap && !replayActive && hasBarsNow) {
      return;
    }
    awaitingDataLoad = true;
    try { ud.popup?.close?.(); } catch {}
    try { ud.finishTextEditor?.(false); } catch {}
    ud.hoveredId = null;
    clearDrawingsCanvasNow();
  });

  chart.on('load:end', ({ symbol, bars } = {}) => {
    const loadedKey = canonicalSymbolKey(symbol || chart.market?.symbol || cell.symbol);
    const hasBars = Boolean(bars > 0 || (Array.isArray(r.bars) && r.bars.length > 0));
    awaitingDataLoad = !hasBars;
    if (isDesktop && pendingSymbolSwap && loadedKey !== pendingSymbolSwap && loadedKey !== canonicalSymbolKey(chart.market?.symbol)) return;
    if (loadedKey && (pendingSymbolSwap === loadedKey || (activeSymbolKey && loadedKey !== activeSymbolKey))) {
      if (activeSymbolKey && loadedKey !== activeSymbolKey) {
        persistCurrentSymbolDrawings(activeSymbolKey);
      }
      pendingSymbolSwap = '';
      activeSymbolKey = loadedKey;
      lastSymbolEditTs = 0;
      void loadSymbolDrawingsIntoChart(loadedKey);
      return;
    }
    pendingSymbolSwap = '';
    if (hasBars) {
      stampLiveDrawings(activeSymbolKey);
      if (syncActive()) {
        try {
          window.__ncActiveWorkspace?.onCellMarketLanded?.(cell);
          window.__ncActiveWorkspace?.syncAllCellsFromMainLayout?.();
        } catch {}
      }
    }
    reconcileSelectionWithVisibility();
    syncCanvasVis();
    ud.render();
  });

  chart.on('market:changed', ({ prev, next, symbol } = {}) => {
    const prevKey = canonicalSymbolKey(prev?.symbol || activeSymbolKey);
    const nextKey = canonicalSymbolKey(next?.symbol || symbol || chart.market?.symbol || cell.symbol);
    const hasBars = Array.isArray(r.bars) && r.bars.length > 0;
    awaitingDataLoad = !hasBars;
    if (nextKey && prevKey && nextKey !== prevKey) {
      if (!pendingSymbolSwap && prevKey !== activeSymbolKey) {
        persistCurrentSymbolDrawings(prevKey);
      }
      pendingSymbolSwap = '';
      activeSymbolKey = nextKey;
      lastSymbolEditTs = 0;
      void loadSymbolDrawingsIntoChart(nextKey);
      return;
    }
    if (nextKey) activeSymbolKey = nextKey;
    reconcileSelectionWithVisibility();
    syncCanvasVis();
    ud.render();
  });

  const refreshDrawingsAfterReplayChange = () => {
    if (Array.isArray(r.bars) && r.bars.length > 0) {
      awaitingDataLoad = false;
      reconcileSelectionWithVisibility();
      syncCanvasVis();
      ud.render();
    }
  };
  chart.on('replay:start', refreshDrawingsAfterReplayChange);
  chart.on('replay:step', refreshDrawingsAfterReplayChange);
  chart.on('replay:end', refreshDrawingsAfterReplayChange);

  // Left-Toolbar Eye (Hide All Drawings) & Lock All controls
  let hideBtn = null;
  let lockBtn = null;

  const paintToolbarToggles = () => {
    if (hideBtn) {
      hideBtn.innerHTML = `<span class="vela-dtb-hit" style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:6px;${hideAll ? 'color:var(--c-accent,#ef4444);background:rgba(239,68,68,0.14);' : ''}">${hideAll ? EYE_OFF_SVG : EYE_ON_SVG}</span>`;
      const lbl = hideAll ? 'Show All Drawings (Ctrl+Shift+H)' : 'Hide All Drawings (Ctrl+Shift+H)';
      hideBtn.title = lbl;
      hideBtn.setAttribute('aria-label', lbl);
      hideBtn.setAttribute('aria-pressed', String(hideAll));
    }
    if (lockBtn) {
      lockBtn.innerHTML = `<span class="vela-dtb-hit" style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:6px;${lockAll ? 'color:var(--c-accent,#ef4444);background:rgba(239,68,68,0.14);' : ''}">${lockAll ? LOCK_ON_SVG : LOCK_OFF_SVG}</span>`;
      const lbl = lockAll ? 'Unlock All Drawings' : 'Lock All Drawings';
      lockBtn.title = lbl;
      lockBtn.setAttribute('aria-label', lbl);
      lockBtn.setAttribute('aria-pressed', String(lockAll));
    }
  };

  function setHideAllState(nextHidden) {
    hideAll = Boolean(nextHidden);
    setHideAllDrawingsPref(hideAll);
    if (hideAll) {
      try { ud.popup?.close?.(); } catch {}
      try { chart.drawings?.select?.([]); } catch {}
      ud.hoveredId = null;
    }
    paintToolbarToggles();
    reconcileSelectionWithVisibility();
    syncCanvasVis();
    ud.render();
  }

  function setLockAllState(nextLocked) {
    lockAll = Boolean(nextLocked);
    setLockAllDrawingsPref(lockAll);
    const docs = chart.drawings?.toJSON?.()?.drawings || [];
    for (const d of docs) {
      try {
        if (typeof ud.setLocked === 'function') ud.setLocked(d.id, lockAll);
        else chart.drawings?.update?.(d.id, { locked: lockAll });
      } catch {}
    }
    if (lockAll) {
      try { ud.interaction?.cancel?.(); } catch {}
      try { ud.popup?.close?.(); } catch {}
      try { chart.drawings?.select?.([]); } catch {}
      ud.hoveredId = null;
    }
    paintToolbarToggles();
    persistCurrentSymbolDrawings(activeSymbolKey, { immediateBroadcast: true });
    syncCanvasVis();
    ud.render();
  }

  const resolveToolbarRoot = () => {
    const allCollapses = [...document.querySelectorAll('.vela-dtb-collapse')];
    const visibleCollapse = allCollapses.find((el) => {
      const bar = el.closest('.vela-dtb');
      return bar && bar.style.display !== 'none' && el.getBoundingClientRect().width > 0;
    });
    if (visibleCollapse?.parentElement) return visibleCollapse.parentElement;
    if (allCollapses[0]?.parentElement) return allCollapses[0].parentElement;
    return ud.toolbar?.root || null;
  };

  const mountToolbarButtons = () => {
    const tbRoot = resolveToolbarRoot();
    if (!tbRoot) return;
    if (tbRoot.querySelector('[data-nc-hide-all]')) {
      hideBtn = tbRoot.querySelector('[data-nc-hide-all]');
      lockBtn = tbRoot.querySelector('[data-nc-lock-all]');
      paintToolbarToggles();
      return;
    }
    const collapseBtn = tbRoot.querySelector('.vela-dtb-collapse');
    lockBtn = document.createElement('button');
    lockBtn.type = 'button';
    lockBtn.className = 'vela-dtb-btn nc-dtb-extra';
    lockBtn.setAttribute('data-nc-lock-all', '1');
    lockBtn.addEventListener('click', () => setLockAllState(!lockAll));

    hideBtn = document.createElement('button');
    hideBtn.type = 'button';
    hideBtn.className = 'vela-dtb-btn nc-dtb-extra';
    hideBtn.setAttribute('data-nc-hide-all', '1');
    hideBtn.addEventListener('click', () => setHideAllState(!hideAll));

    if (collapseBtn) {
      tbRoot.insertBefore(lockBtn, collapseBtn);
      tbRoot.insertBefore(hideBtn, collapseBtn);
    } else {
      tbRoot.appendChild(lockBtn);
      tbRoot.appendChild(hideBtn);
    }
    paintToolbarToggles();
    if (!tbRoot.__ncObserved) {
      tbRoot.__ncObserved = true;
      const obs = new MutationObserver(() => {
        if (!tbRoot.querySelector('[data-nc-hide-all]')) mountToolbarButtons();
      });
      obs.observe(tbRoot, { childList: true });
      ud.__ncTbObs = obs;
    }
  };

  mountToolbarButtons();
  chart.on('load:end', mountToolbarButtons);
  window.setTimeout(mountToolbarButtons, 150);
  window.setTimeout(mountToolbarButtons, 700);

  // Re-attach custom buttons whenever Vela rebuilds toolbar (setTheme/relocalize/setDefinition)
  if (ud.toolbar && typeof ud.toolbar.rebuild === 'function') {
    const origRebuild = ud.toolbar.rebuild.bind(ud.toolbar);
    ud.toolbar.rebuild = (...args) => {
      const res = origRebuild(...args);
      mountToolbarButtons();
      return res;
    };
  }

  // Keyboard shortcut: Alt+H or Ctrl/Cmd+Shift+H -> Toggle Hide All Drawings
  const onKeyDown = (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'h') {
      e.preventDefault();
      setHideAllState(!hideAll);
    }
  };
  window.addEventListener('keydown', onKeyDown);

  const onCloudHydrated = () => {
    if (isDesktop && storeWriteTimer) flushSymbolStoreNow();
    invalidateSymbolStoreCache();
    hideAll = getHideAllDrawings();
    lockAll = getLockAllDrawings();
    paintToolbarToggles?.();
    if (!activeSymbolKey) return;
    if (saveTimer) {
      flushPendingDrawings();
      return;
    }
    const sk = scopeKeyFor(activeSymbolKey);
    const canFallback = globalOn() && (allowLegacyFallback || syncActive() || isPrimaryNow());
    const localForSym = loadDrawingsForScope(sk, activeSymbolKey, canFallback);
    if (!localForSym.hasEntry) return;
    if (localForSym.updatedAt > 0 && lastSymbolEditTs > 0 && localForSym.updatedAt < lastSymbolEditTs) return;
    const inChart = chart.drawings?.toJSON?.()?.drawings || [];
    if (drawingsContentHash(localForSym.drawings) === drawingsContentHash(inChart)) return;
    runAsGlobalSyncApply(() => {
      void loadSymbolDrawingsIntoChart(activeSymbolKey);
    });
  };
  window.addEventListener('noobchart:cloud-hydrated', onCloudHydrated);
  window.addEventListener('noobchart:drawings-hydrated', onCloudHydrated);

  const onDrawingsSyncChanged = (ev) => {
    ud.__ncInvalidateOnScreen?.();
    stampLiveDrawings(activeSymbolKey);
    if (ev?.detail?.active && activeSymbolKey) {
      const ws = window.__ncActiveWorkspace;
      const primaryId = String(ws?.order?.[0] ?? ws?.cells?.()[0]?.id ?? '');
      const liveCount = Array.isArray(ud.drawings) ? ud.drawings.length : 0;
      if ((primaryId && primaryId === cellId) || (liveCount > 0 && ws?.active?.id === cell.id)) {
        persistCurrentSymbolDrawings(activeSymbolKey, { immediateBroadcast: true, forceBroadcast: true });
      }
    }
    reconcileSelectionWithVisibility();
    syncCanvasVis();
    ud.render();
  };
  window.addEventListener('noobchart:drawings-sync-changed', onDrawingsSyncChanged);

  const applyIncomingGlobalDoc = (incomingDoc, senderTs = 0) => {
    if (!activeSymbolKey || isSwappingSymbol) return false;
    if (shouldIgnoreRemoteDoc(activeSymbolKey, incomingDoc, senderTs, cellId)) return false;
    const incomingTs = Number(incomingDoc?.updatedAt || senderTs || 0);
    if (incomingTs > 0 && lastSymbolEditTs > 0 && incomingTs < lastSymbolEditTs) return false;
    isSwappingSymbol = true;
    isApplyingRemoteSync = true;
    try {
      const cleanDocs = dedupeDrawingsList(
        (incomingDoc?.drawings || [])
          .filter((d) => !d?.props?.ncSymbol || canonicalSymbolKey(d.props.ncSymbol) === activeSymbolKey)
          .map((d) => ({
            ...d,
            props: { ...(d.props || {}), ncSymbol: activeSymbolKey, ncCellId: cellId },
          }))
      );
      const nextTs = incomingTs > 0 ? incomingTs : Date.now();
      const nextDoc = {
        version: incomingDoc?.version || 1,
        drawings: cleanDocs,
        updatedAt: nextTs,
      };
      markRemoteAppliedDoc(activeSymbolKey, nextDoc, cellId);
      const currentInChart = chart.drawings?.toJSON?.()?.drawings || [];
      if (drawingsContentHash(currentInChart) === drawingsContentHash(cleanDocs)) {
        saveDrawingsForScope(activeSymbolKey, nextDoc);
        lastSymbolEditTs = Math.max(lastSymbolEditTs, nextTs);
        return false;
      }
      saveDrawingsForScope(activeSymbolKey, nextDoc);
      lastSymbolEditTs = Math.max(lastSymbolEditTs, nextTs);
      runAsGlobalSyncApply(() => {
        const ws = window.__ncActiveWorkspace;
        if (ws?.forgetDrawingLinks && ws?.drawingMarketOf) {
          try { ws.forgetDrawingLinks(ws.drawingMarketOf(cell), cell.id); } catch {}
        }
        chart.drawings?.fromJSON?.(nextDoc);
        hadLiveDrawings = cleanDocs.length > 0;
        stampLiveDrawings(activeSymbolKey);
        ud.__ncInvalidateOnScreen?.();
        reconcileSelectionWithVisibility();
        syncCanvasVis();
        ud.render();
        if (syncActive()) {
          try { ws?.relinkIdenticalDrawings?.(); } catch {}
        }
      });
      return true;
    } finally {
      isApplyingRemoteSync = false;
      isSwappingSymbol = false;
    }
  };

  let receivedPeerSnapshot = false;
  const unsubGlobalSync = subscribeGlobalDrawingsSync((msg) => {
    if (destroyed || !globalOn() || !activeSymbolKey) return;
    if (canonicalSymbolKey(msg?.symbolKey) !== activeSymbolKey) return;
    if (!syncActive() && !isPrimaryNow()) return;
    if (msg?.type === 'drawings:request') {
      const ws = window.__ncActiveWorkspace;
      const responderId = ws?.active?.id != null ? String(ws.active.id) : null;
      const shouldRespond = responderId ? responderId === cellId : isPrimaryNow();
      if (!shouldRespond) return;
      const snap = chart.drawings?.toJSON?.();
      const liveDocs = Array.isArray(snap?.drawings) ? snap.drawings : [];
      const existing = loadDrawingsForScope(activeSymbolKey);
      if (liveDocs.length > 0 || existing.hasEntry || lastSymbolEditTs > 0) {
        const stamped = {
          version: snap?.version || 1,
          drawings: liveDocs.map((d) => ({
            ...d,
            props: { ...(d.props || {}), ncSymbol: d.props?.ncSymbol || activeSymbolKey, ncCellId: d.props?.ncCellId || cellId },
          })),
          updatedAt: Math.max(lastSymbolEditTs, existing.updatedAt || 0, Date.now()),
        };
        broadcastGlobalDrawingsUpdate(activeSymbolKey, stamped, { immediate: true, force: true });
      }
      return;
    }
    receivedPeerSnapshot = true;
    if (globalToggleWaitTimer) {
      window.clearTimeout(globalToggleWaitTimer);
      globalToggleWaitTimer = 0;
    }
    applyIncomingGlobalDoc(msg.doc, msg.ts);
  });

  const onGlobalSyncToggled = (ev) => {
    if (destroyed) return;
    if (ev?.detail?.tabId && ev.detail.tabId !== ownerTabId) return;
    const active = Boolean(ev?.detail?.active);
    boundGlobalSync = active;
    ud.__ncInvalidateOnScreen?.();
    if (!activeSymbolKey) return;
    if (globalToggleWaitTimer) {
      window.clearTimeout(globalToggleWaitTimer);
      globalToggleWaitTimer = 0;
    }
    const ws = window.__ncActiveWorkspace;
    const isActiveCell = ws?.active?.id === cell.id || isPrimaryNow();
    if (isDesktop) {
      if (active) {
        const store = readSymbolStore();
        if (promoteSavedTabs(store)) writeSymbolStore(store,{immediate:true});
        void loadSymbolDrawingsIntoChart(activeSymbolKey);
      } else {
        // Isolate a copy instead of making the visible work disappear.
        persistCurrentSymbolDrawings(activeSymbolKey, { immediateBroadcast:true, forceBroadcast:true });
      }
      return;
    }
    if (active) {
      if (isActiveCell) {
        const currentDocs = chart.drawings?.toJSON?.()?.drawings || [];
        if (currentDocs.length > 0) {
          persistCurrentSymbolDrawings(activeSymbolKey, { immediateBroadcast: true, forceBroadcast: true });
          if (syncActive()) {
            runAsGlobalSyncApply(() => {
              try { ws?.syncAllCellsFromMainLayout?.(); } catch {}
            });
          }
        } else {
          receivedPeerSnapshot = false;
          requestGlobalDrawingsSnapshot(activeSymbolKey, { force: true });
          globalToggleWaitTimer = window.setTimeout(() => {
            globalToggleWaitTimer = 0;
            if (!destroyed && !receivedPeerSnapshot && globalOn() && (chart.drawings?.toJSON?.()?.drawings?.length || 0) === 0) {
              void loadSymbolDrawingsIntoChart(activeSymbolKey);
            }
          }, 110);
        }
      } else if (syncActive()) {
        receivedPeerSnapshot = false;
        requestGlobalDrawingsSnapshot(activeSymbolKey);
        globalToggleWaitTimer = window.setTimeout(() => {
          globalToggleWaitTimer = 0;
          if (!destroyed && !receivedPeerSnapshot && globalOn() && syncActive()) {
            void loadSymbolDrawingsIntoChart(activeSymbolKey);
          }
        }, 110);
      }
    } else {
      void loadSymbolDrawingsIntoChart(activeSymbolKey);
    }
  };
  window.addEventListener('noobchart:global-sync-changed', onGlobalSyncToggled);

  const origDestroy = typeof ud.destroy === 'function' ? ud.destroy.bind(ud) : null;
  ud.destroy = () => {
    if (destroyed) return;
    destroyed = true;
    flushRegistry.delete(flushPendingDrawings);
    unsubGlobalSync?.();
    window.removeEventListener('noobchart:global-sync-changed', onGlobalSyncToggled);
    window.removeEventListener('noobchart:drawings-sync-changed', onDrawingsSyncChanged);
    window.removeEventListener('noobchart:cloud-hydrated', onCloudHydrated);
    window.removeEventListener('noobchart:drawings-hydrated', onCloudHydrated);
    window.removeEventListener('keydown', onKeyDown);
    if (ud.__ncTbObs) {
      ud.__ncTbObs.disconnect();
      ud.__ncTbObs = null;
    }
    if (globalToggleWaitTimer) window.clearTimeout(globalToggleWaitTimer);
    if (saveTimer) window.clearTimeout(saveTimer);
    if (!isDesktop || saveTimer) persistCurrentSymbolDrawings(activeSymbolKey);
    if (!isDesktop || storeWriteTimer) flushSymbolStoreNow();
    origDestroy?.();
  };
}
