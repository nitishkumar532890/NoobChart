const TABS_STORAGE_PREFIX = 'noobchart_tabs_state_v1:';
const GLOBAL_SYNC_PULSE_KEY = 'noobchart_global_sync_pulse_v1';
const CHANNEL_NAME = 'noobchart_global_sync_v1';

const WINDOW_INSTANCE_ID = (() => {
  try {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  } catch {
    return `w-${Math.random()}`;
  }
})();

function getUrlParams() {
  try {
    return new URLSearchParams(window.location.search);
  } catch {
    return new URLSearchParams();
  }
}

export function getWindowKey() {
  const params = getUrlParams();
  const win = (params.get('nc_win') || '').trim();
  return win || 'main';
}

export function isMainWindow() {
  return getWindowKey() === 'main';
}

// Desktop app uses one switch for the whole Mac, including tabs created later.
// Read once at boot so a restored window URL cannot override a newer choice.
const isDesktop = Boolean(globalThis.__ncSyncGuardInstalled);
const MASTER_KEY = 'nc_w2_global_drawings_v1';
const ENABLE_ALL_SYNC_MIGRATION = 'nc_w2_enable_all_sync_v1';
// One-time repair of installs whose master key a boot or restore event turned off (P0 1.14).
// The marker records that the repair ran; the user record holds the last explicit user choice.
const REPAIR_MARKER_KEY = 'nc_w2_global_sync_repair_v1';
const USER_RECORD_KEY = 'nc_w2_global_sync_user_v1';
let repairChecked = false;

function writeRepairMarker(changed) {
  try {
    window.localStorage.setItem(REPAIR_MARKER_KEY, JSON.stringify({ at: Date.now(), changed: Boolean(changed) }));
  } catch {}
  repairChecked = true;
}

// Turns Global Sync back on once when the master key is '0' and no user ever chose it.
// Runs at most once per install (marker) and once per module instance (repairChecked).
function repairGlobalSyncOnce() {
  if (repairChecked) return;
  try {
    if (window.localStorage.getItem(REPAIR_MARKER_KEY) !== null) { repairChecked = true; return; }
    let changed = false;
    if (window.localStorage.getItem(MASTER_KEY) === '0' && window.localStorage.getItem(USER_RECORD_KEY) === null) {
      window.localStorage.setItem(MASTER_KEY, '1');
      changed = true;
    }
    writeRepairMarker(changed);
  } catch {}
}

function defaultGlobalSyncForBoot() {
  if (isDesktop) {
    try {
      if (window.localStorage.getItem(ENABLE_ALL_SYNC_MIGRATION) !== '1') {
        window.localStorage.setItem(ENABLE_ALL_SYNC_MIGRATION, '1');
        window.localStorage.setItem(MASTER_KEY, '1');
        window.localStorage.setItem('noobchart_drawings_sync_off_v1', '0');
        // A fresh install starts on, so the repair has nothing left to do.
        if (window.localStorage.getItem(REPAIR_MARKER_KEY) === null) writeRepairMarker(false);
        return true;
      }
      repairGlobalSyncOnce();
      return window.localStorage.getItem(MASTER_KEY) !== '0';
    } catch { return true; }
  }
  const params = getUrlParams();
  const q = params.get('global_sync');
  if (q === '1' || q === 'true') return true;
  if (q === '0' || q === 'false') return false;
  return isMainWindow();
}

function readRawTabsState(winKey) {
  try {
    const raw = window.localStorage.getItem(TABS_STORAGE_PREFIX + winKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.tabs) && parsed.tabs.length > 0) {
        return parsed;
      }
    }
  } catch {}
  return null;
}

function createInitialTabsState(winKey) {
  const params = getUrlParams();
  const initialSymbol = (params.get('symbol') || '').trim() || 'BINANCE:BTCUSDT';
  const initialTf = (params.get('timeframe') || params.get('interval') || '').trim() || '15';
  const tabId = (params.get('nc_tab') || 'tab-1').trim() || 'tab-1';
  const seedPersist = (params.get('nc_persist') || '').trim();
  const persistKey = seedPersist || (winKey === 'main' && tabId === 'tab-1'
    ? 'noobchart_workspace_v2'
    : `noobchart_workspace_win_${winKey}_${tabId}_v1`);
  return {
    activeTabId: tabId,
    nextIndex: 2,
    tabs: [
      {
        id: tabId,
        title: 'Tab 1',
        symbol: initialSymbol,
        timeframe: initialTf,
        persistKey,
        globalSync: defaultGlobalSyncForBoot(),
      },
    ],
  };
}

let cachedState = null;

export function getTabsState() {
  const winKey = getWindowKey();
  if (!cachedState) {
    cachedState = readRawTabsState(winKey) || createInitialTabsState(winKey);
    const params = getUrlParams();
    if (isDesktop) {
      const active = defaultGlobalSyncForBoot();
      try {
        if (window.localStorage.getItem(MASTER_KEY) === null) window.localStorage.setItem(MASTER_KEY,'1');
      } catch {}
      for (const tab of cachedState.tabs) tab.globalSync = active;
    } else if (params.has('global_sync')) {
      const active = cachedState.tabs.find((t) => t.id === cachedState.activeTabId) || cachedState.tabs[0];
      if (active) active.globalSync = defaultGlobalSyncForBoot();
    }
    saveTabsState(cachedState, false);
  }
  return cachedState;
}

export function saveTabsState(next, emit = true) {
  cachedState = next;
  try {
    window.localStorage.setItem(TABS_STORAGE_PREFIX + getWindowKey(), JSON.stringify(next));
  } catch {}
  if (emit) {
    try {
      window.dispatchEvent(new CustomEvent('noobchart:tabs-changed', { detail: next }));
    } catch {}
  }
}

export function getActiveTab() {
  const st = getTabsState();
  return st.tabs.find((t) => t.id === st.activeTabId) || st.tabs[0];
}

export function getActivePersistKey() {
  return getActiveTab()?.persistKey || 'noobchart_workspace_v2';
}

export function getTabScopeId() {
  const winKey = getWindowKey();
  const tab = getActiveTab();
  if (winKey === 'main' && tab?.id === 'tab-1') return '';
  return `w:${winKey}:t:${tab?.id || 'tab-1'}`;
}

export function isGlobalSyncEnabled() {
  return Boolean(getActiveTab()?.globalSync);
}

// `source` is 'user' only for an explicit Global Sync toggle; only that records the user choice.
// The `storage` mirror from another window (local = false) never writes the record.
export function setGlobalSyncEnabled(enabled, local = true, source = 'api') {
  const st = getTabsState();
  const nextVal = Boolean(enabled);
  if (isDesktop && local) {
    try { window.localStorage.setItem(MASTER_KEY, nextVal ? '1' : '0'); } catch {}
    if (source === 'user') {
      try { window.localStorage.setItem(USER_RECORD_KEY, nextVal ? '1' : '0'); } catch {}
    }
  }
  const nextTabs = st.tabs.map((t) => (isDesktop || t.id === st.activeTabId ? { ...t, globalSync: nextVal } : t));
  saveTabsState({ ...st, tabs: nextTabs }, true);
  try {
    window.dispatchEvent(new CustomEvent('noobchart:global-sync-changed', { detail: { active: nextVal, tabId: st.activeTabId } }));
  } catch {}
  return nextVal;
}

// Stores the user's layout drawings sync choice ('on' | 'off') in the active tab entry.
// Returns the stored choice, or null for an invalid value.
export function setActiveTabDrawingsSync(choice) {
  if (choice !== 'on' && choice !== 'off') return null;
  const st = getTabsState();
  let changed = false;
  const nextTabs = st.tabs.map((t) => {
    if (t.id !== st.activeTabId || t.drawingsSync === choice) return t;
    changed = true;
    return { ...t, drawingsSync: choice };
  });
  if (changed) saveTabsState({ ...st, tabs: nextTabs }, true);
  return choice;
}

export function updateActiveTabMeta({ symbol, timeframe } = {}) {
  const st = getTabsState();
  let changed = false;
  const nextTabs = st.tabs.map((t) => {
    if (t.id !== st.activeTabId) return t;
    const nextSym = symbol || t.symbol;
    const nextTf = timeframe || t.timeframe;
    if (nextSym === t.symbol && nextTf === t.timeframe) return t;
    changed = true;
    return { ...t, symbol: nextSym, timeframe: nextTf };
  });
  if (changed) saveTabsState({ ...st, tabs: nextTabs }, true);
}

export function createNewTabState({ symbol = 'BINANCE:BTCUSDT', timeframe = '15' } = {}) {
  const st = getTabsState();
  const idx = Math.max(2, Number(st.nextIndex) || st.tabs.length + 1);
  const id = `tab-${idx}-${Math.random().toString(36).slice(2, 6)}`;
  const winKey = getWindowKey();
  const tab = {
    id,
    title: `Tab ${idx}`,
    symbol,
    timeframe,
    persistKey: `noobchart_workspace_win_${winKey}_${id}_v1`,
    globalSync: isDesktop && isGlobalSyncEnabled(),
  };
  const next = {
    activeTabId: id,
    nextIndex: idx + 1,
    tabs: [...st.tabs, tab],
  };
  saveTabsState(next, true);
  return tab;
}

export function switchActiveTabState(tabId) {
  const st = getTabsState();
  const target = st.tabs.find((t) => t.id === tabId);
  if (!target) return null;
  if (st.activeTabId === target.id) return target;
  saveTabsState({ ...st, activeTabId: target.id }, true);
  return target;
}

export function closeTabState(tabId) {
  const st = getTabsState();
  if (st.tabs.length <= 1) return null;
  const idx = st.tabs.findIndex((t) => t.id === tabId);
  if (idx < 0) return null;
  const remaining = st.tabs.filter((t) => t.id !== tabId);
  const nextActive = st.activeTabId === tabId
    ? (remaining[Math.max(0, idx - 1)] || remaining[0]).id
    : st.activeTabId;
  saveTabsState({ ...st, activeTabId: nextActive, tabs: remaining }, true);
  return remaining.find((t) => t.id === nextActive) || remaining[0];
}

export function openNewNoobChartWindow({ url, seedTab = null } = {}) {
  const winId = `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const origin = window.location.origin;
  const target = new URL(`${origin}/chart`);
  target.searchParams.set('nc_win', winId);
  if (seedTab) {
    if (seedTab.symbol) target.searchParams.set('symbol', seedTab.symbol);
    if (seedTab.timeframe) target.searchParams.set('timeframe', seedTab.timeframe);
    if (seedTab.persistKey) target.searchParams.set('nc_persist', seedTab.persistKey);
    target.searchParams.set('nc_tab', seedTab.id || 'tab-1');
    target.searchParams.set('global_sync', seedTab.globalSync ? '1' : '0');
  } else {
    if (!isDesktop) target.searchParams.set('global_sync', '0');
  }
  const finalUrl = url || target.toString();
  const macHandler = window.webkit?.messageHandlers?.ncDesktop;
  if (macHandler && typeof macHandler.postMessage === 'function') {
    try {
      macHandler.postMessage({ action: 'newWindow', id: 0, payload: { url: finalUrl } });
      return finalUrl;
    } catch {}
  }
  if (typeof window.__ncDesktopNewWindow === 'function') {
    try {
      window.__ncDesktopNewWindow(finalUrl);
      return finalUrl;
    } catch {}
  }
  const opened = window.open(finalUrl, `noobchart_${winId}`, 'noopener,noreferrer,width=1440,height=900');
  if (!opened) {
    window.open(finalUrl, '_blank', 'noopener');
  }
  return finalUrl;
}

let bc = null;
const subscribers = new Set();
const seenMsgIds = [];
const seenMsgSet = new Set();
let msgSeq = 0;
let applyingGlobalSyncDepth = 0;
let pendingBroadcastTimers = new Map();
let lastBroadcastHashBySym = new Map();
const lastRequestAtBySym = new Map();
const lastRemoteHashBySym = new Map();
const lastRemoteTsBySym = new Map();

export function isApplyingGlobalSync() {
  return applyingGlobalSyncDepth > 0;
}

export function runAsGlobalSyncApply(fn) {
  applyingGlobalSyncDepth += 1;
  try {
    return fn();
  } finally {
    applyingGlobalSyncDepth = Math.max(0, applyingGlobalSyncDepth - 1);
  }
}

try {
  globalThis.__ncRunAsGlobalSyncApply = runAsGlobalSyncApply;
} catch {}

export function markRemoteAppliedDoc(symbolKey, doc, scopeId = '') {
  if (!symbolKey) return;
  const sym = String(symbolKey).trim().toUpperCase();
  const key = scopeId ? `${scopeId}::${sym}` : sym;
  const hash = drawingsContentHash(doc?.drawings);
  lastRemoteHashBySym.set(key, hash);
  lastBroadcastHashBySym.set(sym, hash);
  const ts = Number(doc?.updatedAt || 0);
  if (ts > 0) {
    lastRemoteTsBySym.set(key, ts);
    lastRemoteTsBySym.set(sym, Math.max(lastRemoteTsBySym.get(sym) || 0, ts));
  }
}

export function shouldIgnoreRemoteDoc(symbolKey, doc, senderTs = 0, scopeId = '') {
  if (!symbolKey) return true;
  const sym = String(symbolKey).trim().toUpperCase();
  const key = scopeId ? `${scopeId}::${sym}` : sym;
  const hash = drawingsContentHash(doc?.drawings);
  const docTs = Number(doc?.updatedAt || senderTs || 0);
  const scopeKnownTs = lastRemoteTsBySym.get(key) || 0;
  const globalKnownTs = lastRemoteTsBySym.get(sym) || 0;
  const knownTs = Math.max(scopeKnownTs, globalKnownTs);
  if (docTs > 0 && knownTs > 0 && docTs < knownTs) return true;
  if (lastRemoteHashBySym.get(key) === hash && docTs <= scopeKnownTs) return true;
  return false;
}

export function drawingsContentHash(drawings) {
  if (!Array.isArray(drawings) || drawings.length === 0) return '0';
  try {
    const norm = drawings
      .filter(Boolean)
      .map((d) => ({
        t: d.type || '',
        a: Array.isArray(d.anchors) ? d.anchors.map((pt) => [Number(pt?.time) || 0, Number(pt?.price) || 0]) : [],
        p: Array.isArray(d.points) ? d.points.map((pt) => [Number(pt?.time) || 0, Number(pt?.price) || 0]) : [],
        s: d.style || null,
        tx: d.text ?? null,
        // Risk, labels and tool-specific settings must travel with geometry.
        props: d.props && Object.fromEntries(Object.entries(d.props).filter(([k]) =>
          !['ncCellId', 'ncSymbol', 'ncCreatedAt', 'ncUpdatedAt'].includes(k))),
        v: d.visible !== false,
        l: Boolean(d.locked),
        sh: d.showOn ?? null,
        vis: d.visibility ?? null,
      }));
    return `${norm.length}:${JSON.stringify(norm)}`;
  } catch {
    return `${drawings.length}:${Date.now()}`;
  }
}

function rememberMsgId(id) {
  if (!id || seenMsgSet.has(id)) return false;
  seenMsgSet.add(id);
  seenMsgIds.push(id);
  if (seenMsgIds.length > 128) {
    const oldest = seenMsgIds.shift();
    if (oldest) seenMsgSet.delete(oldest);
  }
  return true;
}

function handleIncomingPayload(msg) {
  if (!msg || msg.senderWin === WINDOW_INSTANCE_ID) return;
  if (msg.msgId && !rememberMsgId(msg.msgId)) return;
  if (msg.type === 'drawings:update' || msg.type === 'drawings:request') {
    runAsGlobalSyncApply(() => {
      for (const cb of subscribers) {
        try { cb(msg); } catch {}
      }
    });
  }
}

function ensureChannel() {
  if (bc || typeof BroadcastChannel !== 'function') return bc;
  try {
    bc = new BroadcastChannel(CHANNEL_NAME);
    bc.addEventListener('message', (ev) => {
      handleIncomingPayload(ev?.data);
    });
  } catch {}
  return bc;
}

if (typeof window !== 'undefined') {
  ensureChannel();
  window.addEventListener('storage', (ev) => {
    if (isDesktop && ev.key === MASTER_KEY) {
      if (isGlobalSyncEnabled() !== (ev.newValue !== '0')) setGlobalSyncEnabled(ev.newValue !== '0', false);
      return;
    }
    if (ev.key !== GLOBAL_SYNC_PULSE_KEY || !ev.newValue) return;
    try {
      handleIncomingPayload(JSON.parse(ev.newValue));
    } catch {}
  });
}

export function subscribeGlobalDrawingsSync(cb) {
  ensureChannel();
  subscribers.add(cb);
  return () => subscribers.delete(cb);
}

export function broadcastGlobalDrawingsUpdate(symbolKey, doc, { immediate = false, force = false } = {}) {
  if (!symbolKey || (isApplyingGlobalSync() && !force)) return;
  const sym = String(symbolKey).trim().toUpperCase();
  const hash = drawingsContentHash(doc?.drawings);
  if (!force && lastBroadcastHashBySym.get(sym) === hash) return;
  const preTs = Math.max(Number(doc?.updatedAt || 0), Date.now());
  lastRemoteTsBySym.set(sym, Math.max(lastRemoteTsBySym.get(sym) || 0, preTs));

  const dispatchNow = () => {
    pendingBroadcastTimers.delete(sym);
    if (isApplyingGlobalSync() && !force) return;
    const now = Date.now();
    const docWithTs = doc && typeof doc === 'object'
      ? { ...doc, updatedAt: Math.max(Number(doc.updatedAt || 0), now) }
      : { version: 1, drawings: [], updatedAt: now };
    lastBroadcastHashBySym.set(sym, hash);
    lastRemoteHashBySym.set(sym, hash);
    lastRemoteTsBySym.set(sym, Math.max(lastRemoteTsBySym.get(sym) || 0, docWithTs.updatedAt));
    if (lastBroadcastHashBySym.size > 64) {
      const oldest = lastBroadcastHashBySym.keys().next().value;
      if (oldest) lastBroadcastHashBySym.delete(oldest);
    }
    const payload = {
      type: 'drawings:update',
      msgId: `${WINDOW_INSTANCE_ID}:${++msgSeq}`,
      senderWin: WINDOW_INSTANCE_ID,
      senderWinKey: getWindowKey(),
      senderTabId: getActiveTab()?.id || 'tab-1',
      symbolKey: sym,
      doc: docWithTs,
      ts: docWithTs.updatedAt,
    };
    const ch = ensureChannel();
    if (ch) {
      try {
        ch.postMessage(payload);
        return;
      } catch {}
    }
    // Only fall back to localStorage pulse when BroadcastChannel is unavailable.
    queueMicrotask(() => {
      try {
        window.localStorage.setItem(GLOBAL_SYNC_PULSE_KEY, JSON.stringify(payload));
      } catch {}
    });
  };

  const prevTimer = pendingBroadcastTimers.get(sym);
  if (prevTimer) window.clearTimeout(prevTimer);
  if (immediate || force) {
    dispatchNow();
  } else {
    pendingBroadcastTimers.set(sym, window.setTimeout(dispatchNow, 24));
  }
}

export function requestGlobalDrawingsSnapshot(symbolKey, { force = false } = {}) {
  if (!symbolKey) return;
  const sym = String(symbolKey).trim().toUpperCase();
  const now = Date.now();
  const prevAt = lastRequestAtBySym.get(sym) || 0;
  if (!force && now - prevAt < 250) return;
  lastRequestAtBySym.set(sym, now);
  const payload = {
    type: 'drawings:request',
    msgId: `${WINDOW_INSTANCE_ID}:${++msgSeq}`,
    senderWin: WINDOW_INSTANCE_ID,
    senderWinKey: getWindowKey(),
    senderTabId: getActiveTab()?.id || 'tab-1',
    symbolKey: sym,
    ts: now,
  };
  const ch = ensureChannel();
  if (ch) {
    try {
      ch.postMessage(payload);
      return;
    } catch {}
  }
  try {
    window.localStorage.setItem(GLOBAL_SYNC_PULSE_KEY, JSON.stringify(payload));
  } catch {}
}
