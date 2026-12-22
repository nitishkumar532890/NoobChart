const BASE_CLOUD_KEYS = new Set([
  'noobchart_workspace_v2', 'noobchart_appearance_v1', 'noobchart_theme_v1',
  'chart_watchlist_custom_v1', 'noobchart_fav_tools_v1', 'noobchart_fav_indicators_v1',
  'noobchart_fav_tfs_v1', 'noobchart_fav_styles_v1', 'noobchart_custom_tfs_v1',
  'noobchart_custom_colors_v1', 'noobchart_saved_replay_v1', 'noobchart_pine_scripts_v1',
  'noobchart_drawing_templates_v1', 'noobchart_tool_templates_v1', 'noobchart_chart_templates_v1',
  'noobchart_ind_templates_v1', 'noobchart_appearance_templates_v1', 'noobchart_drawings_by_symbol_v1',
  'noobchart_profile_v1', 'noobchart_fav_pos_v1', 'noobchart_fav_open_v1',
  'noobchart_chart_palette_light', 'noobchart_chart_palette_dark',
  'noobchart_ind_name_off_v1', 'noobchart_vol_off_v1', 'noobchart_pre_tpl_purged_v1',
  'noobchart_drawings_sync_off_v1', 'noobchart_hide_all_drawings_v1', 'noobchart_lock_all_drawings_v1',
  'noobchart_alerts_v1', 'noobchart_session_breaks_v1',
]);
const PRIORITY_CLOUD_KEYS = new Set([
  'noobchart_appearance_v1',
  'noobchart_theme_v1',
  'noobchart_workspace_v2',
  'noobchart_drawing_templates_v1',
  'noobchart_tool_templates_v1',
  'noobchart_chart_templates_v1',
  'noobchart_ind_templates_v1',
  'noobchart_appearance_templates_v1',
  'noobchart_drawings_by_symbol_v1',
  'noobchart_fav_tfs_v1',
  'noobchart_fav_styles_v1',
  'noobchart_fav_tools_v1',
  'noobchart_custom_tfs_v1',
]);
const EXTRA_CLOUD_KEYS = [
  'noobchart_dpop_pos_v1', 'noobchart_fav_tools_default_empty_v2',
  'noobchart_marketplace_published_v1', 'noobchart_marketplace_likes_v1',
];
const keys = new Set([...BASE_CLOUD_KEYS, ...EXTRA_CLOUD_KEYS]);
const APPEARANCE_KEY = 'noobchart_appearance_v1';
const native = window.localStorage;
const isDesktop = Boolean(globalThis.__ncSyncGuardInstalled);
const DRAWINGS = 'noobchart_drawings_by_symbol_v1';
let drawingReadAt = 0;
let drawingError = false;
let drawingSentAt = 0;
let sendingDrawings = false;
function drawingState() {
  if (!accountId) return 'Local only';
  if (!navigator.onLine) return 'Offline';
  if (drawingError) return 'Retry pending';
  if (pending.has(DRAWINGS)) return 'Saving';
  return drawingSentAt || drawingReadAt ? 'Cloud synced' : 'Connecting';
}
function drawingChanged() {
  window.dispatchEvent(new CustomEvent('noobchart:drawings-hydrated'));
}
if (isDesktop) window.__ncDrawingCloudState = drawingState;
let accountId;
let accessToken = null;
let client;
let timer;
let mirrorTimer;
let inFlight = false;
let cloudInitialized = false;
let lastSyncAt = 0;
let lastRefreshAt = 0;
const pending = new Map();
const values = new Map();
let remoteEntries = [];
const endpoint = 'https://wpoqajgxanexuqryeoxa.supabase.co/functions/v1/noobchart-telegram-workspace';

async function telegramWorkspace(query = {}, options = {}) {
  let token = options.syncToken ? accessToken : null;
  if (!token) {
    const { data } = await client.auth.getSession();
    const session = data.session;
    if (session?.user?.id !== accountId) throw new Error('Workspace session changed');
    token = session.access_token;
    accessToken = token;
  }
  if (!token) throw new Error('Workspace session missing');
  const url = new URL(endpoint);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const bodySize = typeof options.body === 'string' ? new Blob([options.body]).size : 0;
  const useKeepalive = Boolean(options.keepalive && bodySize > 0 && bodySize < 60_000);
  const fetchOpts = {
    ...options,
    headers: { authorization: 'Bearer ' + token, ...(options.headers ?? {}) },
  };
  delete fetchOpts.syncToken;
  if (useKeepalive) {
    fetchOpts.keepalive = true;
  } else {
    delete fetchOpts.keepalive;
    const timeoutMs = Number(options.timeoutMs) || (options.method === 'PUT' ? 40_000 : 12_000);
    fetchOpts.signal = AbortSignal.timeout(timeoutMs);
  }
  delete fetchOpts.timeoutMs;
  const result = await fetch(url, fetchOpts);
  if (result.status === 401 && !options._retriedAuth && client?.auth?.refreshSession) {
    accessToken = null;
    try {
      const { data: refreshed } = await client.auth.refreshSession();
      if (refreshed?.session?.access_token && (!isDesktop || refreshed.session.user?.id === accountId)) {
        accessToken = refreshed.session.access_token;
        return telegramWorkspace(query, { ...options, _retriedAuth: true, syncToken: true });
      }
    } catch {}
  }
  if (!result.ok) {
    const err = new Error(`Cloud workspace request failed (${result.status})`);
    err.status = result.status;
    throw err;
  }
  return result.json();
}

async function readIndex(timeoutMs = 10_000) {
  const rows = [];
  let after;
  for (;;) {
    const { entries } = await telegramWorkspace(after ? { after } : {}, { timeoutMs, syncToken: Boolean(accessToken) });
    rows.push(...entries);
    if (entries.length < 100) return rows;
    after = entries.at(-1).entry_key;
  }
}

function dedupeCloudDrawingsList(list) {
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

function mergeDrawingsMapJson(localRaw, remoteRaw) {
  if (!localRaw) return remoteRaw;
  if (!remoteRaw) return localRaw;
  if (isDesktop && window.__ncSyncGuardApi) return window.__ncSyncGuardApi.mergeDrawingsMaps(localRaw,remoteRaw);
  try {
    const localMap = JSON.parse(localRaw);
    const remoteMap = JSON.parse(remoteRaw);
    if (!localMap || typeof localMap !== 'object' || !remoteMap || typeof remoteMap !== 'object') {
      return remoteRaw;
    }
    const merged = { ...remoteMap };
    let changed = false;
    for (const [symKey, localEntry] of Object.entries(localMap)) {
      const remoteEntry = merged[symKey];
      const localTs = Number(localEntry?.updatedAt || 0);
      const remoteTs = Number(remoteEntry?.updatedAt || 0);
      if (!remoteEntry || (localTs > 0 && localTs > remoteTs)) {
        merged[symKey] = localEntry;
        changed = true;
      }
    }
    for (const [symKey, entry] of Object.entries(merged)) {
      if (entry && Array.isArray(entry.drawings) && entry.drawings.length > 1) {
        const clean = dedupeCloudDrawingsList(entry.drawings);
        if (clean.length < entry.drawings.length) {
          merged[symKey] = { ...entry, drawings: clean };
          changed = true;
        }
      }
    }
    return changed ? JSON.stringify(merged) : remoteRaw;
  } catch {
    return remoteRaw;
  }
}

async function readEntries(entries, consume, concurrency = 12) {
  let failed = false;
  for (let start = 0; start < entries.length; start += concurrency) {
    await Promise.all(entries.slice(start, start + concurrency).map(async ({ entry_key, updated_at }) => {
      if (pending.has(entry_key)) return;
      try {
        const stamp = cacheKey('revision:' + entry_key);
        const reusable = keys.has(entry_key) && typeof updated_at === 'string';
        if (reusable && native.getItem(stamp) === updated_at && native.getItem(cacheKey(entry_key)) !== null) {
          if (entry_key === DRAWINGS) drawingReadAt = Date.now();
          return;
        }
        const value = await telegramWorkspace({ key: entry_key }, { syncToken: Boolean(accessToken), timeoutMs: 8_000 });
        if (value.found && !pending.has(entry_key)) {
          let nextContents = value.contents;
          if (entry_key === DRAWINGS) {
            drawingReadAt = Date.now();
            const currentLocal = values.get(entry_key) ?? native.getItem(cacheKey(entry_key));
            nextContents = mergeDrawingsMapJson(currentLocal, value.contents);
          }
          consume(entry_key, nextContents);
          if (reusable && native.getItem(cacheKey(entry_key)) === value.contents) {
            try { native.setItem(stamp, updated_at); } catch {}
          }
        }
      } catch { failed = true; }
    }));
  }
  if (failed) report('Some workspace items could not load. Reload to retry.');
}

const maxBytes = 8_000_000;
function bootstrapAccountId() {
  if (accountId) return accountId;
  try {
    const raw = native.getItem('noobchart_sb_auth_v1');
    if (!raw) return undefined;
    const parsed = JSON.parse(raw);
    const uid = parsed?.user?.id || parsed?.currentSession?.user?.id;
    if (typeof uid === 'string' && uid.length > 0) return uid;
  } catch {}
  return undefined;
}
const prefix = () => `nc-account:${accountId || bootstrapAccountId()}:`;
const cacheKey = key => prefix() + key;

function cache(key, contents) {
  try {
    native.removeItem(cacheKey('revision:' + key));
    if (contents === null) native.removeItem(cacheKey(key));
    else native.setItem(cacheKey(key), contents);
  } catch {}
}
function emitCloudState() {
  window.dispatchEvent(new CustomEvent('noobchart:cloud-state', { detail: getWorkspaceCloudStatus() }));
}
function report(message) {
  window.dispatchEvent(new CustomEvent('noobchart:cloud-status', { detail: message }));
  emitCloudState();
}
function queue(key, contents) {
  if (contents !== null && new Blob([contents]).size > maxBytes) {
    report('This workspace item exceeds the 8 MB cloud sync limit. It is still available locally.');
    return;
  }
  pending.set(key, contents);
  if (isDesktop && key === DRAWINGS) emitCloudState();
  try { native.setItem(cacheKey('pending:' + key), JSON.stringify(contents)); } catch {}
  schedule(150);
}

function syncAppearanceMirrorNow() {
  if (!accountId) return;
  try {
    const rawApp = scopedStorage.getItem(APPEARANCE_KEY);
    const appObj = rawApp ? JSON.parse(rawApp) : {};
    const safeApp = appObj && typeof appObj === 'object' && !Array.isArray(appObj) ? { ...appObj } : {};
    const curBag = safeApp._ncSyncBag && typeof safeApp._ncSyncBag === 'object' ? { ...safeApp._ncSyncBag } : {};
    const nextExtra = {};
    let hasAny = false;
    for (const ek of EXTRA_CLOUD_KEYS) {
      const val = scopedStorage.getItem(ek);
      if (typeof val === 'string' && val.length > 0) {
        nextExtra[ek] = val;
        hasAny = true;
      }
    }
    if (!hasAny && !curBag.extra) return;
    if (JSON.stringify(curBag.extra || null) === JSON.stringify(hasAny ? nextExtra : null)) return;
    if (hasAny) curBag.extra = nextExtra;
    else delete curBag.extra;
    safeApp._ncSyncBag = curBag;
    const serialized = JSON.stringify(safeApp);
    if (new Blob([serialized]).size <= maxBytes && values.get(APPEARANCE_KEY) !== serialized) {
      values.set(APPEARANCE_KEY, serialized);
      cache(APPEARANCE_KEY, serialized);
      queue(APPEARANCE_KEY, serialized);
    }
  } catch {}
}

let mirrorDirty = false;
function scheduleAppearanceMirror() {
  if (!accountId) return;
  mirrorDirty = true;
  clearTimeout(mirrorTimer);
  mirrorTimer = setTimeout(() => {
    mirrorTimer = 0;
    mirrorDirty = false;
    syncAppearanceMirrorNow();
  }, 120);
}

function hydrateExtraFromAppearance(indexed) {
  if (mirrorTimer || mirrorDirty || pending.has(APPEARANCE_KEY)) return false;
  try {
    const rawApp = values.get(APPEARANCE_KEY) ?? native.getItem(cacheKey(APPEARANCE_KEY));
    if (!rawApp) return false;
    const parsed = JSON.parse(rawApp);
    const extra = parsed?._ncSyncBag?.extra;
    if (!extra || typeof extra !== 'object') return false;
    let changed = false;
    for (const [ek, val] of Object.entries(extra)) {
      if (!keys.has(ek) || typeof val !== 'string') continue;
      if (pending.has(ek)) continue;
      if (indexed && indexed.has(ek)) continue;
      if (values.has(ek) && values.get(ek) !== null && values.get(ek) !== undefined) continue;
      values.set(ek, val);
      cache(ek, val);
      if (BASE_CLOUD_KEYS.has(ek) && indexed) queue(ek, val);
      changed = true;
    }
    return changed;
  } catch {
    return false;
  }
}

function queueMissingLocalKeys(indexed) {
  if (!accountId) return false;
  let queued = false;
  let needsMirror = false;
  for (const key of keys) {
    if (pending.has(key) || (indexed && indexed.has(key))) continue;
    const localVal = values.get(key) ?? native.getItem(cacheKey(key));
    if (localVal === null || localVal === undefined) continue;
    values.set(key, localVal);
    if (BASE_CLOUD_KEYS.has(key)) {
      queue(key, localVal);
      queued = true;
    } else {
      needsMirror = true;
    }
  }
  if (needsMirror) {
    scheduleAppearanceMirror();
    queued = true;
  }
  return queued;
}

function schedule(delay) {
  clearTimeout(timer);
  timer = setTimeout(() => { void flush(); }, delay);
}

async function flush({ keepalive = false } = {}) {
  if (mirrorTimer || mirrorDirty) {
    clearTimeout(mirrorTimer);
    mirrorTimer = 0;
    mirrorDirty = false;
    syncAppearanceMirrorNow();
  }
  if (!accountId || !client || !pending.size) return;
  if (inFlight && !keepalive) return;
  if (!keepalive) inFlight = true;
  let retry = false;
  try {
    let token = accessToken;
    if (!keepalive || !token) {
      const { data } = await client.auth.getSession();
      if (data.session?.user?.id !== accountId) return;
      token = data.session.access_token;
      accessToken = token;
    }
    const pushEntry = async ([key, contents]) => {
      const drawings = isDesktop && key === DRAWINGS;
      if (drawings && sendingDrawings) return;
      if (drawings) sendingDrawings = true;
      try {
        let pendingAtSend = drawings ? native.getItem(cacheKey('pending:' + key)) : null;
        if (drawings) {
          // After a restart (or a long offline session), reconcile the server
          // copy before pushing an entire map. Re-merge and upload immediately so
          // a refresh right after drawing never drops the upload.
          if (!drawingReadAt || Date.now()-drawingReadAt > 45000) {
            const latest = await telegramWorkspace({key},{timeoutMs:10000});
            drawingReadAt = Date.now();
            if (pending.get(key) !== contents) return;
            if (latest.found && typeof latest.contents === 'string') {
              const merged = mergeDrawingsMapJson(contents,latest.contents);
              if (merged !== contents) {
                values.set(key, merged);
                cache(key, merged);
                pending.set(key, merged);
                contents = merged;
                pendingAtSend = JSON.stringify(merged);
                try { native.setItem(cacheKey('pending:' + key), pendingAtSend); } catch {}
                drawingChanged();
              }
            }
          }
          if (pending.get(key) !== contents) return;
        }
        const payload = drawings && pendingAtSend && contents
          ? mergeDrawingsMapJson(contents,JSON.parse(pendingAtSend)) : contents;
        await telegramWorkspace({ key }, {
          method: 'PUT',
          headers: { 'content-type': 'text/plain;charset=UTF-8' },
          body: payload === null ? '0' : '1' + payload,
          keepalive,
          syncToken: keepalive,
        });
        if (drawings) {
          drawingSentAt = Date.now();
          drawingError = false;
          try { native.setItem(cacheKey('w2-drawing-upload-at'),String(drawingSentAt)); } catch {}
        }
        if (pending.get(key) === contents) {
          pending.delete(key);
          lastSyncAt = Date.now();
          try {
            const stored = native.getItem(cacheKey('pending:' + key));
            if (!drawings || stored === pendingAtSend) native.removeItem(cacheKey('pending:' + key));
          } catch {}
        }
      } catch (err) {
        if (drawings) {
          drawingError = true;
          retry = true;
        } else if (err?.status >= 400 && err?.status < 500 && err.status !== 401 && err.status !== 408 && err.status !== 429) {
          console.warn(`[noobchart] Dropping rejected sync key "${key}" (${err.status})`);
          pending.delete(key);
          try { native.removeItem(cacheKey('pending:' + key)); } catch {}
        } else {
          retry = true;
        }
      } finally {
        if (drawings) { sendingDrawings = false; emitCloudState(); }
      }
    };
    const entriesToSend = [...pending];
    if (keepalive) {
      await Promise.allSettled(entriesToSend.map(pushEntry));
    } else {
      const BATCH_SIZE = 4;
      for (let i = 0; i < entriesToSend.length; i += BATCH_SIZE) {
        await Promise.all(entriesToSend.slice(i, i + BATCH_SIZE).map(pushEntry));
      }
    }
    if (retry && !keepalive) report('Cloud sync could not finish. NoobChart will retry.');
  } catch {
    retry = true;
    if (!keepalive) report('Cloud sync could not finish. NoobChart will retry.');
  } finally {
    if (!keepalive) {
      inFlight = false;
      emitCloudState();
    }
    if (pending.size && !keepalive) schedule(retry ? 10_000 : 1200);
  }
}

export function flushWorkspaceCloudNow({ keepalive = false } = {}) {
  clearTimeout(timer);
  if (mirrorTimer || mirrorDirty) {
    clearTimeout(mirrorTimer);
    mirrorTimer = 0;
    mirrorDirty = false;
    syncAppearanceMirrorNow();
  }
  return flush({ keepalive });
}

function parseJsonArraySafe(raw) {
  if (typeof raw !== 'string' || !raw.length) return null;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function parseJsonObjectSafe(raw) {
  if (typeof raw !== 'string' || !raw.length) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function migratePreExistingFavorites(indexed = null) {
  if (!accountId) return false;
  let changed = false;
  try {
    const stylesKey = 'noobchart_fav_styles_v1';
    const stylesInCloud = Boolean(indexed && indexed.has(stylesKey));
    const scopedStyles = parseJsonArraySafe(scopedStorage.getItem(stylesKey));
    const guestStyles = parseJsonArraySafe(native.getItem(stylesKey));
    if (!stylesInCloud && (!scopedStyles || scopedStyles.length === 0) && guestStyles && guestStyles.length > 0) {
      scopedStorage.setItem(stylesKey, JSON.stringify(guestStyles));
      changed = true;
    }

    const tfsKey = 'noobchart_fav_tfs_v1';
    const wsKey = 'noobchart_workspace_v2';
    const tfsInCloud = Boolean(indexed && indexed.has(tfsKey));
    const scopedTfs = parseJsonArraySafe(scopedStorage.getItem(tfsKey));
    const guestTfs = parseJsonArraySafe(native.getItem(tfsKey));
    const wsObj = parseJsonObjectSafe(scopedStorage.getItem(wsKey));
    const guestWsObj = parseJsonObjectSafe(native.getItem(wsKey));
    const wsTfs = wsObj && Array.isArray(wsObj.timeframeFavorites) ? wsObj.timeframeFavorites.filter(f => typeof f === 'string') : null;
    const guestWsTfs = guestWsObj && Array.isArray(guestWsObj.timeframeFavorites) ? guestWsObj.timeframeFavorites.filter(f => typeof f === 'string') : null;

    if (!tfsInCloud) {
      const seed = (wsTfs && wsTfs.length > 0 ? wsTfs : null)
        ?? (scopedTfs && scopedTfs.length > 0 ? scopedTfs : null)
        ?? (guestTfs && guestTfs.length > 0 ? guestTfs : null)
        ?? (guestWsTfs && guestWsTfs.length > 0 ? guestWsTfs : null)
        ?? (wsTfs && wsTfs.length === 0 ? [] : null);
      if (seed && scopedTfs === null) {
        scopedStorage.setItem(tfsKey, JSON.stringify(seed));
        changed = true;
      }
      const effectiveTfs = seed ?? scopedTfs;
      if (effectiveTfs && effectiveTfs.length > 0 && wsObj && !Array.isArray(wsObj.timeframeFavorites) && !pending.has(wsKey)) {
        wsObj.timeframeFavorites = [...effectiveTfs];
        scopedStorage.setItem(wsKey, JSON.stringify(wsObj));
        changed = true;
      }
    } else if (Array.isArray(scopedTfs) && wsObj && !pending.has(wsKey) && !pending.has(tfsKey)) {
      if (JSON.stringify(wsObj.timeframeFavorites ?? null) !== JSON.stringify(scopedTfs)) {
        wsObj.timeframeFavorites = [...scopedTfs];
        scopedStorage.setItem(wsKey, JSON.stringify(wsObj));
        changed = true;
      }
    }
  } catch {}
  return changed;
}

export async function syncAllWorkspaceToCloudNow() {
  if (!accountId || !client) return false;
  importGuestWorkspace();
  const indexed = new Set(remoteEntries.map(row => row.entry_key));
  migratePreExistingFavorites(indexed);
  queueMissingLocalKeys(indexed);
  clearTimeout(mirrorTimer);
  mirrorTimer = 0;
  mirrorDirty = false;
  syncAppearanceMirrorNow();
  await flushWorkspaceCloudNow();
  emitCloudState();
  return true;
}

export function getWorkspaceCloudStatus() {
  return {
    active: Boolean(accountId),
    initialized: cloudInitialized,
    syncedCount: remoteEntries.length,
    pendingCount: pending.size,
    syncing: inFlight || pending.size > 0,
    lastSyncAt,
  };
}

export async function refreshWorkspaceCloudNow({ force = false } = {}) {
  if (!accountId || !client) return false;
  if (!force && Date.now() - lastRefreshAt < 15_000) return false;
  lastRefreshAt = Date.now();
  try {
    remoteEntries = await readIndex();
    cloudInitialized = remoteEntries.length > 0 || cloudInitialized;
    let changed = false;
    await readEntries(remoteEntries.filter(row => keys.has(row.entry_key)), (key, contents) => {
      if (values.get(key) !== contents) changed = true;
      values.set(key, contents);
      cache(key, contents);
    });
    if (hydrateExtraFromAppearance(new Set(remoteEntries.map(r => r.entry_key)))) changed = true;
    if (changed) window.dispatchEvent(new CustomEvent('noobchart:cloud-hydrated'));
    emitCloudState();
    return changed;
  } catch {
    return false;
  }
}

export const scopedStorage = {
  get length() { return native.length; },
  key(index) { return native.key(index); },
  getItem(key) {
    const uid = accountId || bootstrapAccountId();
    if (!uid || !keys.has(key)) return native.getItem(key);
    if (accountId && values.has(key)) return values.get(key);
    return native.getItem(`nc-account:${uid}:` + key);
  },
  setItem(key, value) {
    const uid = accountId || bootstrapAccountId();
    if (!uid || !keys.has(key)) return native.setItem(key, value);
    if (!accountId) {
      const k = `nc-account:${uid}:` + key;
      const cur = native.getItem(k);
      const contents = isDesktop && key === DRAWINGS ? mergeDrawingsMapJson(cur, String(value)) : String(value);
      if (cur === contents) return;
      native.setItem(k, contents);
      if (BASE_CLOUD_KEYS.has(key)) try { native.setItem(`nc-account:${uid}:pending:` + key, JSON.stringify(contents)); } catch {}
      return;
    }
    const contents = isDesktop && key === DRAWINGS
      ? mergeDrawingsMapJson(this.getItem(key),String(value)) : String(value);
    if (this.getItem(key) === contents) return;
    values.set(key, contents);
    cache(key, contents);
    if (BASE_CLOUD_KEYS.has(key)) queue(key, contents);
    else scheduleAppearanceMirror();
  },
  removeItem(key) {
    if (!accountId || !keys.has(key)) return native.removeItem(key);
    if (this.getItem(key) === null) return;
    values.set(key, null);
    cache(key, null);
    if (BASE_CLOUD_KEYS.has(key)) queue(key, null);
    else scheduleAppearanceMirror();
  },
};
globalThis.__ncCloudStorage = scopedStorage;

export async function startWorkspaceCloud(supabase) {
  client = supabase;
  const { data, error: sessionError } = await client.auth.getSession();
  if (sessionError) report("Could not check your cloud session.");
  accountId = data.session?.user?.id;
  accessToken = data.session?.access_token || null;
  client.auth.onAuthStateChange((event, session) => {
    if (isDesktop && session?.user?.id !== accountId) {
      accessToken = null;
    } else if (session?.access_token) accessToken = session.access_token;
    if (event !== 'INITIAL_SESSION' && session?.user?.id !== accountId) setTimeout(() => location.reload());
  });
  if (!accountId) return;
  const pendingPrefix = cacheKey('pending:');
  for (let i = native.length - 1; i >= 0; i--) {
    const k = native.key(i);
    if (k && k.startsWith(pendingPrefix)) {
      const entryKey = k.slice(pendingPrefix.length);
      if (!keys.has(entryKey) && !entryKey.startsWith('csv:')) {
        try { native.removeItem(k); } catch {}
      }
    }
  }
  let hadPendingExtra = false;
  for (const key of keys) {
    const dirty = native.getItem(cacheKey('pending:' + key));
    if (dirty !== null) {
      try {
        const value = JSON.parse(dirty);
        values.set(key, value);
        if (BASE_CLOUD_KEYS.has(key)) {
          pending.set(key, value);
        } else {
          hadPendingExtra = true;
          try { native.removeItem(cacheKey('pending:' + key)); } catch {}
        }
      } catch {}
    } else {
      const localCached = native.getItem(cacheKey(key));
      if (localCached !== null) values.set(key, localCached);
    }
  }
  if (hadPendingExtra) syncAppearanceMirrorNow();
  hydrateExtraFromAppearance(null);
  if (values.size > 0) {
    emitCloudState();
    window.dispatchEvent(new CustomEvent('noobchart:cloud-hydrated'));
  }
  try {
    remoteEntries = await readIndex(5_000);
    const indexed = new Set(remoteEntries.map(row => row.entry_key));
    cloudInitialized = indexed.size > 0;
    if (isDesktop && !indexed.has(DRAWINGS) && !values.has(DRAWINGS)) drawingReadAt = Date.now();
    const knownEntries = remoteEntries.filter(row => keys.has(row.entry_key));
    const priorityEntries = knownEntries.filter(row => PRIORITY_CLOUD_KEYS.has(row.entry_key));
    const deferredEntries = knownEntries.filter(row => !PRIORITY_CLOUD_KEYS.has(row.entry_key));

    let priorityChanged = false;
    await readEntries(priorityEntries, (key, contents) => {
      if (values.get(key) !== contents) priorityChanged = true;
      values.set(key, contents);
      cache(key, contents);
    }, 16);
    if (hydrateExtraFromAppearance(indexed)) priorityChanged = true;
    lastSyncAt = Date.now();
    lastRefreshAt = lastSyncAt;
    emitCloudState();
    if (priorityChanged) {
      window.dispatchEvent(new CustomEvent('noobchart:cloud-hydrated'));
    }

    const finalizeDeferred = async () => {
      try {
        let restChanged = false;
        if (deferredEntries.length > 0) {
          await readEntries(deferredEntries, (key, contents) => {
            if (values.get(key) !== contents) restChanged = true;
            values.set(key, contents);
            cache(key, contents);
          }, 8);
        }
        if (!indexed.size) {
          try {
            const { data: legacyRows, error } = await client.from('nc_cloud_workspace')
              .select('entry_key,contents').eq('user_id', accountId)
              .not('entry_key','like','csv:%').abortSignal(AbortSignal.timeout(3000));
            if (!error && Array.isArray(legacyRows)) {
              for (const { entry_key: key, contents } of legacyRows) {
                if (!keys.has(key) || indexed.has(key) || pending.has(key)) continue;
                values.set(key, contents);
                cache(key, contents);
                if (BASE_CLOUD_KEYS.has(key)) queue(key, contents);
                restChanged = true;
              }
              if (legacyRows.length > 0) cloudInitialized = true;
            }
          } catch {}
        }
        importGuestWorkspace();
        if (migratePreExistingFavorites(indexed)) restChanged = true;
        queueMissingLocalKeys(indexed);
        if (restChanged) {
          emitCloudState();
          window.dispatchEvent(new CustomEvent('noobchart:cloud-hydrated'));
        }
        if (pending.size || mirrorDirty) schedule(450);
      } catch {}
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => { void finalizeDeferred(); }, { timeout: 650 });
    } else {
      window.setTimeout(() => { void finalizeDeferred(); }, 120);
    }
  } catch {
    cloudInitialized = false;
    importGuestWorkspace();
    migratePreExistingFavorites(null);
    report('Cloud workspace could not load. Local account data is available.');
  }
  if (pending.size || mirrorDirty) schedule(200);
  window.addEventListener('storage', (ev) => {
    if (!accountId || !ev.key || !ev.key.startsWith(prefix())) return;
    const rawKey = ev.key.slice(prefix().length);
    if (!keys.has(rawKey)) return;
    if (values.get(rawKey) === ev.newValue) return;
    values.set(rawKey, ev.newValue);
    if (rawKey === DRAWINGS) {
      if (isDesktop) drawingChanged();
      return;
    }
    window.dispatchEvent(new CustomEvent('noobchart:cloud-hydrated'));
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refreshWorkspaceCloudNow();
    else if (document.visibilityState === 'hidden') void flushWorkspaceCloudNow({ keepalive: true });
  });
  window.addEventListener('online', () => schedule(100));
  if (isDesktop) {
    // Only poll the index while visible. A matching revision avoids
    // downloading history, and an edit in progress always takes precedence.
    let checking = false;
    const check = async () => {
      if (checking || !navigator.onLine || document.hidden || pending.has(DRAWINGS) || sendingDrawings ||
          Date.now()-Math.max(lastRefreshAt,drawingReadAt,drawingSentAt)<20000) return;
      checking = true;
      try {
        const index = await readIndex();
        await readEntries(index.filter(x=>x.entry_key===DRAWINGS), (key,contents)=>{
          if (values.get(key) === contents) return;
          values.set(key,contents);
          cache(key,contents);
          drawingChanged();
        });
      } catch { /* the next visible check retries */ }
      finally { checking=false; emitCloudState(); }
    };
    window.setInterval(check,45000);
    window.addEventListener('focus',check);
    window.addEventListener('online',emitCloudState);
    window.addEventListener('offline',emitCloudState);
  }
  window.addEventListener('beforeunload', () => { void flushWorkspaceCloudNow({ keepalive: true }); });
  window.addEventListener('pagehide', () => { void flushWorkspaceCloudNow({ keepalive: true }); });
}

export function useLegacySync() {
  return Boolean(accountId) && !cloudInitialized;
}

export function accountDatasetDatabase(base) {
  return accountId ? `${base}:${accountId}` : base;
}

export async function loadAccountDatasets() {
  if (!accountId) return [];
  const result = [];
  const indexed = new Set(remoteEntries.map(row => row.entry_key));
  let cursor = 'csv:';
  // Migrate stored CSV records in bounded, one-record responses.
  for (;;) {
    try {
      const { data, error } = await client.from('nc_cloud_workspace').select('entry_key,contents')
        .eq('user_id', accountId).like('entry_key', 'csv:%').gt('entry_key', cursor)
        .order('entry_key').limit(1).maybeSingle().abortSignal(AbortSignal.timeout(6000));
      if (error || !data) break;
      cursor = data.entry_key;
      if (indexed.has(cursor) || pending.has(cursor) || data.contents === null) continue;
      result.push(JSON.parse(data.contents));
      queue(cursor, data.contents);
    } catch { break; }
  }
  await readEntries(remoteEntries.filter(row => row.entry_key.startsWith('csv:')), (_key, contents) => {
    if (contents === null) return;
    try { result.push(JSON.parse(contents)); } catch {}
  });
  return result;
}

export async function syncAccountDataset(dataset, localSaved) {
  if (!accountId) return;
  const key = 'csv:' + dataset.ticker;
  const contents = JSON.stringify(dataset);
  if (key.length > 100 || new Blob([contents]).size > maxBytes) {
    report(localSaved ? 'This CSV exceeds the cloud sync limit and was saved on this device.' :
      'This CSV exceeds the cloud sync limit and could not be saved on this device.');
    return;
  }
  queue(key, contents);
}

export function importGuestWorkspace() {
  if (!accountId) return false;
  let copied = false;
  for (const key of keys) {
    const guest = native.getItem(key);
    if (guest === null || scopedStorage.getItem(key) !== null) continue;
    scopedStorage.setItem(key, guest);
    copied = true;
  }
  return copied;
}
