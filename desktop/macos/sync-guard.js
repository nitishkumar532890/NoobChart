// Mac-only runtime sync guard for NoobChart Worker 2.
// Injected at document start before hosted workspace-cloud.mjs & market-chart.js.
// Fixes:
//  1) Deleted drawings resurrecting from stale localStorage, Telegram GET, legacy nc_chart_drawings,
//     Vela noobchart_workspace_v2 cell caches, or peer-pane union merges (syncAllCellsFromMainLayout).
//  2) Ghost / auto drawings leaking across symbols or into Global-Sync-OFF windows/tabs.
//  3) Cross-pane/cross-device delete consistency via per-drawing tombstones (id + contentSig + clearedAt)
//     embedded into noobchart_drawings_by_symbol_v1 for Telegram cloud sync.
(() => {
  if (!window.__NC_DESKTOP__ || !location.pathname.startsWith('/chart')) return;
  if (window.__ncSyncGuardInstalled) return;
  window.__ncSyncGuardInstalled = true;

  const DRAWINGS_KEY = 'noobchart_drawings_by_symbol_v1';
  const TOMBSTONE_KEY = 'nc_w2_drawing_tombstones_v1';
  const CHANNEL_NAME = 'noobchart_global_sync_v1';
  const PULSE_KEY = 'noobchart_global_sync_pulse_v1';
  const TABS_PREFIX = 'noobchart_tabs_state_v1:';
  const MAX_SCOPES = 120;
  const MAX_TOMB_ENTRIES = 400;
  const MAX_CLOUD_TOMB_ENTRIES = 60;
  const TOMB_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  const CLOUD_TOMB_TTL_MS = 14 * 24 * 60 * 60 * 1000;

  const nativeStorage = window.localStorage;
  const rawGet = Storage.prototype.getItem;
  const rawSet = Storage.prototype.setItem;
  const rawRemove = Storage.prototype.removeItem;
  const safeRawGet = (k) => {
    try { return rawGet.call(nativeStorage, k); } catch { return null; }
  };
  const safeRawSet = (k, v) => {
    try { rawSet.call(nativeStorage, k, v); } catch {}
  };

  let activeAcctPrefix = '';
  let tombCache = null;
  let tombCacheKey = '';

  const canonSym = (s) => (typeof s === 'string' ? s.trim().toUpperCase() : '');

  const extractAcctPrefix = (key) => {
    if (typeof key !== 'string' || !key.startsWith('nc-account:')) return '';
    const idx = key.indexOf(':', 'nc-account:'.length);
    return idx > 0 ? key.slice(0, idx + 1) : '';
  };

  const baseKeyOf = (key) => {
    if (typeof key !== 'string') return '';
    const p = extractAcctPrefix(key);
    if (!p) return key;
    const rest = key.slice(p.length);
    return rest.startsWith('pending:') ? rest.slice('pending:'.length) : rest;
  };

  const isDrawingsKey = (key) => typeof key === 'string' && key.includes(DRAWINGS_KEY) && (
    key === DRAWINGS_KEY ||
    baseKeyOf(key) === DRAWINGS_KEY
  );

  const isPendingDrawingsKey = (key) => typeof key === 'string' && key.startsWith('nc-account:') && key.endsWith(':pending:' + DRAWINGS_KEY);

  const isWorkspaceKey = (key) => {
    if (typeof key !== 'string') return false;
    const base = baseKeyOf(key);
    return base === 'noobchart_workspace_v2' || base.startsWith('noobchart_workspace_win_');
  };

  const scopeSymbolOf = (scopeKey) => {
    if (!scopeKey || typeof scopeKey !== 'string') return '';
    const parts = scopeKey.split('::');
    return canonSym(parts[parts.length - 1]);
  };

  const detectAcctPrefix = () => {
    if (activeAcctPrefix) return activeAcctPrefix;
    try {
      const rawAuth = safeRawGet('noobchart_sb_auth_v1');
      if (rawAuth) {
        const parsed = JSON.parse(rawAuth);
        const uid = parsed?.user?.id || parsed?.currentSession?.user?.id;
        if (uid) {
          activeAcctPrefix = `nc-account:${uid}:`;
          return activeAcctPrefix;
        }
      }
    } catch {}
    return '';
  };

  const tombStorageKey = () => {
    const p = detectAcctPrefix();
    return p ? `${p}${TOMBSTONE_KEY}` : TOMBSTONE_KEY;
  };

  const roundNum = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 1e6) / 1e6;
  };

  const drawingSig = (d) => {
    if (!d || typeof d !== 'object') return '';
    try {
      const a = Array.isArray(d.anchors) ? d.anchors.map((pt) => [roundNum(pt?.time), roundNum(pt?.price)]) : [];
      const p = Array.isArray(d.points) ? d.points.map((pt) => [roundNum(pt?.time), roundNum(pt?.price)]) : [];
      return `${d.type || ''}|${d.paneId || 'price'}|${JSON.stringify(a)}|${JSON.stringify(p)}|${JSON.stringify(d.style || null)}|${JSON.stringify(d.text ?? null)}|${d.visible !== false ? 1 : 0}|${d.locked ? 1 : 0}|${JSON.stringify(d.showOn ?? null)}|${JSON.stringify(d.visibility ?? null)}`;
    } catch {
      return String(d.id || '');
    }
  };

  const drawingGeomSig = (d) => {
    if (!d || typeof d !== 'object') return '';
    try {
      const a = Array.isArray(d.anchors) ? d.anchors.map((pt) => [roundNum(pt?.time), roundNum(pt?.price)]) : [];
      const p = Array.isArray(d.points) ? d.points.map((pt) => [roundNum(pt?.time), roundNum(pt?.price)]) : [];
      if (!a.length && !p.length) return '';
      return `g:${d.type || ''}|${d.paneId || 'price'}|${JSON.stringify(a)}|${JSON.stringify(p)}`;
    } catch {
      return '';
    }
  };

  const emptyBucket = () => ({ ids: {}, sigs: {}, clearedAt: 0, lastWriteAt: 0 });

  const pruneRecord = (rec, maxEntries, cutoff) => {
    if (!rec || typeof rec !== 'object') return {};
    const kept = [];
    for (const [k, v] of Object.entries(rec)) {
      const ts = Number(v || 0);
      if (ts > cutoff) kept.push([k, ts]);
    }
    kept.sort((a, b) => b[1] - a[1]);
    const out = {};
    for (let i = 0; i < Math.min(kept.length, maxEntries); i++) {
      out[kept[i][0]] = kept[i][1];
    }
    return out;
  };

  const loadTombstones = () => {
    const key = tombStorageKey();
    if (tombCache && tombCacheKey === key) return tombCache;
    tombCacheKey = key;
    try {
      const raw = safeRawGet(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && parsed.scopes && typeof parsed.scopes === 'object') {
          tombCache = { version: 1, scopes: parsed.scopes };
          return tombCache;
        }
      }
    } catch {}
    tombCache = { version: 1, scopes: {} };
    return tombCache;
  };

  // Avoid parsing and filtering a whole signed-in drawing store on repeated
  // reads. Deletions also change the result even when the source is identical.
  const sanitizedReads = new Map();
  window.addEventListener('storage', event => {
    if (!event.key || event.key.includes(TOMBSTONE_KEY)) {
      sanitizedReads.clear();
      tombCache = null;
      tombCacheKey = '';
    }
  });
  const saveTombstones = () => {
    sanitizedReads.clear();
    const store = loadTombstones();
    const now = Date.now();
    const cutoff = now - TOMB_TTL_MS;
    const keys = Object.keys(store.scopes);
    if (keys.length > MAX_SCOPES) {
      keys.sort((a, b) => (Number(store.scopes[a]?.lastWriteAt || 0) - Number(store.scopes[b]?.lastWriteAt || 0)));
      for (let i = 0; i < keys.length - MAX_SCOPES; i++) delete store.scopes[keys[i]];
    }
    for (const [sk, b] of Object.entries(store.scopes)) {
      if (!b || typeof b !== 'object') { delete store.scopes[sk]; continue; }
      b.ids = pruneRecord(b.ids, MAX_TOMB_ENTRIES, cutoff);
      b.sigs = pruneRecord(b.sigs, MAX_TOMB_ENTRIES, cutoff);
      if (Number(b.clearedAt || 0) < cutoff) b.clearedAt = 0;
      if (!Object.keys(b.ids).length && !Object.keys(b.sigs).length && !b.clearedAt) {
        delete store.scopes[sk];
      }
    }
    safeRawSet(tombStorageKey(), JSON.stringify(store));
  };

  const getBucket = (scopeKey, create = false) => {
    if (!scopeKey) return null;
    const store = loadTombstones();
    let b = store.scopes[scopeKey];
    if (!b || typeof b !== 'object') {
      if (!create) return null;
      b = emptyBucket();
      store.scopes[scopeKey] = b;
    }
    if (!b.ids || typeof b.ids !== 'object') b.ids = {};
    if (!b.sigs || typeof b.sigs !== 'object') b.sigs = {};
    return b;
  };

  const mergeBucketData = (scopeKey, remoteTomb) => {
    if (!scopeKey || !remoteTomb || typeof remoteTomb !== 'object') return false;
    const b = getBucket(scopeKey, true);
    let changed = false;
    const rCleared = Number(remoteTomb.clearedAt || 0);
    if (rCleared > Number(b.clearedAt || 0)) { b.clearedAt = rCleared; changed = true; }
    if (remoteTomb.ids && typeof remoteTomb.ids === 'object') {
      for (const [id, ts] of Object.entries(remoteTomb.ids)) {
        const n = Number(ts || 0);
        if (n > Number(b.ids[id] || 0)) { b.ids[id] = n; changed = true; }
      }
    }
    if (remoteTomb.sigs && typeof remoteTomb.sigs === 'object') {
      for (const [sig, ts] of Object.entries(remoteTomb.sigs)) {
        const n = Number(ts || 0);
        if (n > Number(b.sigs[sig] || 0)) { b.sigs[sig] = n; changed = true; }
      }
    }
    if (changed) {
      b.lastWriteAt = Math.max(Number(b.lastWriteAt || 0), Date.now());
      saveTombstones();
    }
    return changed;
  };

  const exportCloudTombstones = (scopeKey) => {
    const b = getBucket(scopeKey, false);
    if (!b) return null;
    const cutoff = Date.now() - CLOUD_TOMB_TTL_MS;
    const ids = pruneRecord(b.ids, MAX_CLOUD_TOMB_ENTRIES, cutoff);
    const sigs = pruneRecord(b.sigs, MAX_CLOUD_TOMB_ENTRIES, cutoff);
    const clearedAt = Number(b.clearedAt || 0) > cutoff ? Number(b.clearedAt) : 0;
    if (!Object.keys(ids).length && !Object.keys(sigs).length && !clearedAt) return null;
    return { ids, sigs, clearedAt };
  };

  const getTabContext = () => {
    let winKey = 'main';
    let globalSync = true;
    let tabId = 'tab-1';
    try {
      const p = new URLSearchParams(location.search);
      winKey = (p.get('nc_win') || '').trim() || 'main';
      const gs = p.get('global_sync');
      if (gs === '1' || gs === 'true') globalSync = true;
      else if (gs === '0' || gs === 'false') globalSync = false;
      else globalSync = safeRawGet('nc_w2_global_drawings_v1') !== '0';
      const rawTabs = safeRawGet(TABS_PREFIX + winKey);
      if (rawTabs) {
        const parsed = JSON.parse(rawTabs);
        const active = parsed?.tabs?.find?.((t) => t.id === parsed.activeTabId) || parsed?.tabs?.[0];
        if (active) {
          tabId = active.id || tabId;
          if (typeof active.globalSync === 'boolean' && !p.has('global_sync')) globalSync = active.globalSync;
        }
      }
    } catch {}
    const tabScope = (winKey === 'main' && tabId === 'tab-1') ? '' : `w:${winKey}:t:${tabId}`;
    const master = safeRawGet('nc_w2_global_drawings_v1');
    if (master !== null) globalSync = master !== '0';
    return { winKey, tabId, tabScope, globalSync };
  };

  const isGlobalSyncActiveNow = () => {
    try {
      if (typeof window.__ncChartBridge?.getGlobalSync === 'function') {
        return Boolean(window.__ncChartBridge.getGlobalSync());
      }
    } catch {}
    return getTabContext().globalSync;
  };

  const isDrawingsSyncOn = (ws = window.__ncActiveWorkspace) => Boolean(ws?.syncOpts?.drawings ?? ws?.sync?.get?.('drawings'));

  const isPrimaryCell = (cellId, ws = window.__ncActiveWorkspace) => {
    const firstId = ws?.order?.[0] ?? ws?.cells?.()?.[0]?.id;
    if (firstId != null) return String(firstId) === String(cellId);
    return String(cellId) === '0' || String(cellId) === 'cell-0';
  };

  const scopeKeyForCell = (cell, symKey, ws = window.__ncActiveWorkspace) => {
    const sym = canonSym(symKey);
    if (!sym) return '';
    const ctx = getTabContext();
    const gOn = isGlobalSyncActiveNow();
    const cellId = String(cell?.id ?? '0');
    if (!gOn) {
      const indPrefix = ctx.tabScope || 'main-independent';
      return isDrawingsSyncOn(ws) ? `${indPrefix}::${sym}` : `${indPrefix}::${cellId}::${sym}`;
    }
    if (isDrawingsSyncOn(ws) || isPrimaryCell(cellId, ws)) return sym;
    return ctx.tabScope ? `${ctx.tabScope}::${cellId}::${sym}` : `${cellId}::${sym}`;
  };

  const recordDeleted = (scopeKey, drawings, { cleared = false, mirrorSymbol = false, ts = 0 } = {}) => {
    if (!scopeKey) return;
    const now = ts > 0 ? ts : Date.now();
    const targets = new Set([scopeKey]);
    if (mirrorSymbol) {
      const sym = scopeSymbolOf(scopeKey);
      if (sym) targets.add(sym);
    }
    for (const sk of targets) {
      const b = getBucket(sk, true);
      if (Array.isArray(drawings)) {
        for (const d of drawings) {
          if (!d || typeof d !== 'object') continue;
          if (d.id != null && String(d.id)) b.ids[String(d.id)] = Math.max(Number(b.ids[String(d.id)] || 0), now);
          const s = drawingSig(d);
          if (s) b.sigs[s] = Math.max(Number(b.sigs[s] || 0), now);
          const g = drawingGeomSig(d);
          if (g) b.sigs[g] = Math.max(Number(b.sigs[g] || 0), now);
        }
      }
      if (cleared) b.clearedAt = Math.max(Number(b.clearedAt || 0), now);
      b.lastWriteAt = Math.max(Number(b.lastWriteAt || 0), now);
    }
    saveTombstones();
  };

  const clearTombstoneForDrawing = (scopeKey, d, { mirrorSymbol = false } = {}) => {
    if (!scopeKey || !d) return;
    const targets = new Set([scopeKey]);
    if (mirrorSymbol) {
      const sym = scopeSymbolOf(scopeKey);
      if (sym) targets.add(sym);
    }
    let changed = false;
    const s = drawingSig(d);
    const g = drawingGeomSig(d);
    const id = d.id != null ? String(d.id) : '';
    for (const sk of targets) {
      const b = getBucket(sk, false);
      if (!b) continue;
      if (id && id in b.ids) { delete b.ids[id]; changed = true; }
      if (s && s in b.sigs) { delete b.sigs[s]; changed = true; }
      if (g && g in b.sigs) { delete b.sigs[g]; changed = true; }
    }
    if (changed) saveTombstones();
  };

  const isDrawingRejected = (d, scopeKey, docUpdatedAt = 0, expectedSym = '') => {
    if (!d || typeof d !== 'object') return true;
    const sym = canonSym(expectedSym || scopeSymbolOf(scopeKey));
    const ownerSym = canonSym(d.props?.ncSymbol || '');
    if (sym && ownerSym && ownerSym !== sym) return true;

    const b = getBucket(scopeKey, false);
    if (!b) return false;

    const createdTs = Number(d.props?.ncCreatedAt || 0);
    const updatedTs = Number(d.props?.ncUpdatedAt || 0);
    const explicitTs = Math.max(createdTs, updatedTs);
    const docTs = Number(docUpdatedAt || 0);
    // When a drawing carries its own creation/edit timestamp, a newer sibling edit's
    // document updatedAt must NOT resurrect it after it was tombstoned.
    const effectiveTs = explicitTs > 0 ? explicitTs : docTs;

    const clearedAt = Number(b.clearedAt || 0);
    if (clearedAt > 0 && effectiveTs <= clearedAt) return true;

    const id = d.id != null ? String(d.id) : '';
    if (id) {
      const delIdTs = Number(b.ids[id] || 0);
      if (delIdTs > 0 && effectiveTs <= delIdTs) return true;
    }

    const s = drawingSig(d);
    if (s) {
      const delSigTs = Number(b.sigs[s] || 0);
      if (delSigTs > 0 && effectiveTs <= delSigTs) return true;
    }

    const g = drawingGeomSig(d);
    if (g) {
      const delGeomTs = Number(b.sigs[g] || 0);
      if (delGeomTs > 0 && effectiveTs <= delGeomTs) return true;
    }

    return false;
  };

  const filterDrawingsForScope = (scopeKey, list, docUpdatedAt = 0, expectedSym = '') => {
    if (!Array.isArray(list)) return { drawings: [], stripped: false };
    const out = [];
    let stripped = false;
    for (const d of list) {
      if (isDrawingRejected(d, scopeKey, docUpdatedAt, expectedSym)) {
        stripped = true;
        continue;
      }
      out.push(d);
    }
    return { drawings: out, stripped };
  };

  const sanitizeDrawingsMapObj = (mapObj, { attachTombstones = false, mergeRemoteTombs = false } = {}) => {
    if (!mapObj || typeof mapObj !== 'object' || Array.isArray(mapObj)) return { map: mapObj, changed: false };
    let changed = false;
    const out = {};
    for (const [sk, entry] of Object.entries(mapObj)) {
      if (!entry || typeof entry !== 'object' || !Array.isArray(entry.drawings)) {
        out[sk] = entry;
        continue;
      }
      if (mergeRemoteTombs && entry._tombstones) {
        mergeBucketData(sk, entry._tombstones);
      }
      const entryTs = Number(entry.updatedAt || 0);
      const { drawings, stripped } = filterDrawingsForScope(sk, entry.drawings, entryTs);
      if (stripped) changed = true;
      const nextEntry = stripped ? { ...entry, drawings } : { ...entry };
      if (attachTombstones) {
        const t = exportCloudTombstones(sk);
        if (t) {
          if (JSON.stringify(nextEntry._tombstones || null) !== JSON.stringify(t)) {
            nextEntry._tombstones = t;
            changed = true;
          }
        } else if (nextEntry._tombstones) {
          delete nextEntry._tombstones;
          changed = true;
        }
      }
      out[sk] = nextEntry;
    }
    return { map: changed ? out : mapObj, changed };
  };

  const mergeDrawingsMaps = (localRaw, remoteRaw) => {
    let localMap = null;
    let remoteMap = null;
    try { localMap = localRaw ? JSON.parse(localRaw) : {}; } catch { localMap = {}; }
    try { remoteMap = remoteRaw ? JSON.parse(remoteRaw) : {}; } catch { return localRaw || remoteRaw; }
    if (!remoteMap || typeof remoteMap !== 'object' || Array.isArray(remoteMap)) return localRaw || remoteRaw;

    // 1) Pull any remote tombstones first so cross-device deletes apply immediately.
    for (const [sk, rEntry] of Object.entries(remoteMap)) {
      if (rEntry && typeof rEntry === 'object' && rEntry._tombstones) {
        mergeBucketData(sk, rEntry._tombstones);
      }
    }

    const merged = {};
    const allKeys = new Set([...Object.keys(localMap || {}), ...Object.keys(remoteMap)]);
    for (const sk of allKeys) {
      const lEntry = localMap?.[sk];
      const rEntry = remoteMap[sk];
      if (!rEntry || !Array.isArray(rEntry.drawings)) {
        if (lEntry && Array.isArray(lEntry.drawings)) {
          const { drawings } = filterDrawingsForScope(sk, lEntry.drawings, Number(lEntry.updatedAt || 0));
          merged[sk] = { ...lEntry, drawings };
        }
        continue;
      }
      if (!lEntry || !Array.isArray(lEntry.drawings)) {
        const rTs = Number(rEntry.updatedAt || 0);
        const b = getBucket(sk, false);
        if (b && Number(b.clearedAt || 0) >= rTs) {
          merged[sk] = { version: rEntry.version || 1, drawings: [], updatedAt: Math.max(rTs, Number(b.clearedAt || 0)) };
        } else {
          const { drawings } = filterDrawingsForScope(sk, rEntry.drawings, rTs);
          merged[sk] = { ...rEntry, drawings };
        }
        continue;
      }
      const lTs = Number(lEntry.updatedAt || 0);
      const rTs = Number(rEntry.updatedAt || 0);
      const b = getBucket(sk, false);
      const clearedAt = Number(b?.clearedAt || 0);

      // Local delete/edit wins whenever newer OR whenever local clearedAt >= remoteTs.
      const pickLocal = (lTs > rTs) || (clearedAt > 0 && rTs <= clearedAt && lEntry.drawings.length === 0);
      const chosen = pickLocal ? lEntry : rEntry;
      const chosenTs = Number(chosen.updatedAt || 0);
      const { drawings } = filterDrawingsForScope(sk, chosen.drawings, chosenTs);
      const next = { ...chosen, drawings, updatedAt: Math.max(lTs, rTs, clearedAt) };
      if (lTs === rTs && lEntry.w2SharedAt) next.w2SharedAt = lEntry.w2SharedAt;
      const t = exportCloudTombstones(sk);
      if (t) next._tombstones = t;
      else delete next._tombstones;
      merged[sk] = next;
    }
    return JSON.stringify(merged);
  };

  const sanitizeWorkspaceJson = (raw, ctx = getTabContext()) => {
    if (typeof raw !== 'string' || !raw.includes('drawings')) return raw;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return raw;
      let changed = false;
      const cleanCells = (cells) => {
        if (!Array.isArray(cells)) return;
        for (const c of cells) {
          if (!c || typeof c !== 'object') continue;
          const sym = canonSym(c.symbol || c.market?.symbol || '');
          const cellId = String(c.id ?? '0');
          const sks = [sym];
          if (ctx.tabScope) {
            sks.push(`${ctx.tabScope}::${sym}`, `${ctx.tabScope}::${cellId}::${sym}`);
          }
          const checkList = (arr) => {
            if (!Array.isArray(arr) || !arr.length) return arr;
            const out = arr.filter((d) => {
              if (!d || typeof d !== 'object') return false;
              const ownerSym = canonSym(d.props?.ncSymbol || '');
              if (sym && ownerSym && ownerSym !== sym) return false;
              for (const sk of sks) {
                if (sk && isDrawingRejected(d, sk, Number(c.updatedAt || parsed.updatedAt || 0), sym)) return false;
              }
              return true;
            });
            if (out.length !== arr.length) changed = true;
            return out;
          };
          if (Array.isArray(c.drawings)) {
            c.drawings = checkList(c.drawings);
          } else if (c.drawings && Array.isArray(c.drawings.drawings)) {
            c.drawings = { ...c.drawings, drawings: checkList(c.drawings.drawings) };
          }
        }
      };
      if (Array.isArray(parsed.cells)) cleanCells(parsed.cells);
      if (Array.isArray(parsed.charts)) cleanCells(parsed.charts);
      if (parsed.layout && Array.isArray(parsed.layout.cells)) cleanCells(parsed.layout.cells);
      return changed ? JSON.stringify(parsed) : raw;
    } catch {
      return raw;
    }
  };

  // --- Layer 1: Storage.prototype interception (localStorage) ---
  Storage.prototype.getItem = function getItem(key) {
    const val = rawGet.call(this, key);
    if (this !== nativeStorage || typeof val !== 'string' || !key) return val;
    if (key.includes(TOMBSTONE_KEY)) return val;
    const drawings = isDrawingsKey(key);
    if (!drawings && (!isWorkspaceKey(key) || !val.includes('drawings'))) return val;
    const prefix = extractAcctPrefix(key);
    if (prefix) activeAcctPrefix = prefix;
    const account = tombStorageKey();
    const ctx = drawings ? null : getTabContext();
    const hit = sanitizedReads.get(key);
    if (hit && hit.account === account && hit.scope === ctx?.tabScope && hit.source === val) return hit.result;
    let result = val;
    if (drawings) {
      try {
        const pending = isPendingDrawingsKey(key);
        const parsed = pending ? JSON.parse(JSON.parse(val)) : JSON.parse(val);
        const { map, changed } = sanitizeDrawingsMapObj(parsed, { mergeRemoteTombs: true });
        if (changed) result = pending ? JSON.stringify(JSON.stringify(map)) : JSON.stringify(map);
      } catch { return val; }
    } else result = sanitizeWorkspaceJson(val, ctx);
    if (val.length < 2000000) {
      sanitizedReads.set(key, { source: val, account, scope: ctx?.tabScope, result });
      if (sanitizedReads.size > 4) sanitizedReads.delete(sanitizedReads.keys().next().value);
    }
    return result;
  };

  Storage.prototype.setItem = function setItem(key, value) {
    if (this !== nativeStorage || !key || key.includes(TOMBSTONE_KEY)) {
      return rawSet.call(this, key, value);
    }
    if (isDrawingsKey(key) || isPendingDrawingsKey(key)) {
      const p = extractAcctPrefix(key);
      if (p) activeAcctPrefix = p;
      try {
        const isPending = isPendingDrawingsKey(key);
        const str = String(value);
        const incomingRaw = isPending ? JSON.parse(str) : str;
        if (typeof incomingRaw !== 'string') return rawSet.call(this, key, value);
        const existingVal = rawGet.call(this, key);
        const existingRaw = existingVal ? (isPending ? JSON.parse(existingVal) : existingVal) : null;
        const mergedStr = existingRaw && typeof existingRaw === 'string'
          ? mergeDrawingsMaps(existingRaw, incomingRaw)
          : (() => {
              const obj = JSON.parse(incomingRaw);
              const { map } = sanitizeDrawingsMapObj(obj, { attachTombstones: true, mergeRemoteTombs: true });
              return JSON.stringify(map);
            })();
        return rawSet.call(this, key, isPending ? JSON.stringify(mergedStr) : mergedStr);
      } catch {
        return rawSet.call(this, key, value);
      }
    }
    if (key === PULSE_KEY) {
      try {
        const msg = JSON.parse(String(value));
        const clean = sanitizeBroadcastPayload(msg);
        if (!clean) return;
        return rawSet.call(this, key, JSON.stringify(clean));
      } catch {
        return rawSet.call(this, key, value);
      }
    }
    if (isWorkspaceKey(key)) {
      return rawSet.call(this, key, sanitizeWorkspaceJson(String(value)));
    }
    return rawSet.call(this, key, value);
  };

  Storage.prototype.removeItem = function removeItem(key) {
    return rawRemove.call(this, key);
  };

  // --- Layer 2: fetch interception (Telegram cloud sync + legacy Supabase nc_chart_drawings) ---
  const hasTelegramDrawingsStore = () => {
    const p = detectAcctPrefix();
    return Boolean(p && safeRawGet(`${p}${DRAWINGS_KEY}`));
  };

  if (typeof window.fetch === 'function') {
    const origFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : (input?.url || input?.href || '');
      const isTg = urlStr.includes('noobchart-telegram-workspace');
      const isLegacyDrawings = urlStr.includes('/rest/v1/nc_chart_drawings');
      if (!isTg && !isLegacyDrawings) return origFetch(input, init);

      if (isLegacyDrawings) {
        const method = String(init?.method || (typeof input !== 'string' ? input?.method : '') || 'GET').toUpperCase();
        if (method === 'GET') {
          let symParam = '';
          try {
            const u = new URL(urlStr, location.origin);
            const rawSym = u.searchParams.get('symbol') || '';
            symParam = rawSym.replace(/^eq\./i, '');
          } catch {}
          const b = symParam ? getBucket(symParam, false) : null;
          if (hasTelegramDrawingsStore() || (b && (b.clearedAt > 0 || Object.keys(b.ids).length || Object.keys(b.sigs).length))) {
            return new Response(JSON.stringify(null), { status: 200, headers: { 'content-type': 'application/json' } });
          }
        }
        return origFetch(input, init);
      }

      let entryKey = '';
      try { entryKey = new URL(urlStr, location.origin).searchParams.get('key') || ''; } catch {}
      const method = String(init?.method || (typeof input !== 'string' ? input?.method : '') || 'GET').toUpperCase();

      if (entryKey === DRAWINGS_KEY && method === 'PUT' && typeof init?.body === 'string' && init.body.startsWith('1')) {
        try {
          const parsed = JSON.parse(init.body.slice(1));
          const { map } = sanitizeDrawingsMapObj(parsed, { attachTombstones: true, mergeRemoteTombs: true });
          const nextInit = { ...init, body: '1' + JSON.stringify(map) };
          return origFetch(input, nextInit);
        } catch {}
      }

      const res = await origFetch(input, init);
      if (method !== 'GET' || !res.ok) return res;

      if (entryKey === DRAWINGS_KEY) {
        try {
          const json = await res.clone().json();
          if (json?.found && typeof json.contents === 'string') {
            const p = detectAcctPrefix();
            const localRaw = safeRawGet(p + DRAWINGS_KEY);
            const merged = mergeDrawingsMaps(localRaw, json.contents);
            const nextBody = JSON.stringify({ ...json, contents: merged });
            return new Response(nextBody, { status: res.status, statusText: res.statusText, headers: { 'content-type': 'application/json' } });
          }
        } catch {}
      } else if (entryKey === 'noobchart_workspace_v2') {
        try {
          const json = await res.clone().json();
          if (json?.found && typeof json.contents === 'string') {
            const clean = sanitizeWorkspaceJson(json.contents);
            if (clean !== json.contents) {
              return new Response(JSON.stringify({ ...json, contents: clean }), { status: res.status, statusText: res.statusText, headers: { 'content-type': 'application/json' } });
            }
          }
        } catch {}
      }
      return res;
    };
  }

  // --- Layer 3: BroadcastChannel sanitization (global-sync) ---
  const sanitizeBroadcastPayload = (msg) => {
    if (!msg || typeof msg !== 'object') return msg;
    if (msg.type !== 'drawings:update' || !msg.doc || typeof msg.doc !== 'object') return msg;
    const sym = canonSym(msg.symbolKey || '');
    if (!sym) return null;
    if (msg.doc._tombstones) {
      mergeBucketData(sym, msg.doc._tombstones);
    }
    const { drawings } = filterDrawingsForScope(sym, msg.doc.drawings || [], Number(msg.doc.updatedAt || msg.ts || 0), sym);
    const t = exportCloudTombstones(sym);
    const nextDoc = { ...msg.doc, drawings };
    if (t) nextDoc._tombstones = t;
    return { ...msg, doc: nextDoc };
  };

  if (typeof globalThis.BroadcastChannel === 'function') {
    const OrigBC = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = class GuardedBroadcastChannel extends OrigBC {
      constructor(name) {
        super(name);
        this.__ncIsSync = name === CHANNEL_NAME;
        this.__ncWrappedListeners = new WeakMap();
      }
      postMessage(data) {
        if (!this.__ncIsSync) return super.postMessage(data);
        const clean = sanitizeBroadcastPayload(data);
        if (!clean) return;
        return super.postMessage(clean);
      }
      addEventListener(type, listener, options) {
        if (!this.__ncIsSync || type !== 'message' || typeof listener !== 'function') {
          return super.addEventListener(type, listener, options);
        }
        const wrapped = (ev) => {
          const d = ev?.data;
          if (d?.type === 'drawings:update' && !isGlobalSyncActiveNow()) return;
          const clean = sanitizeBroadcastPayload(d);
          if (!clean) return;
          const synthetic = {
            data: clean,
            type: 'message',
            origin: ev?.origin ?? '',
            lastEventId: ev?.lastEventId ?? '',
            source: ev?.source ?? null,
            ports: ev?.ports ?? [],
            target: this,
            currentTarget: this,
          };
          return listener.call(this, synthetic);
        };
        this.__ncWrappedListeners.set(listener, wrapped);
        return super.addEventListener(type, wrapped, options);
      }
      removeEventListener(type, listener, options) {
        if (this.__ncIsSync && type === 'message' && this.__ncWrappedListeners?.has(listener)) {
          return super.removeEventListener(type, this.__ncWrappedListeners.get(listener), options);
        }
        return super.removeEventListener(type, listener, options);
      }
    };
  }

  // --- Layer 4: Chart & Workspace hooks ---
  const attachedCharts = new WeakSet();
  const attachedWorkspaces = new WeakSet();
  let suppressTombstoneDepth = 0;

  const flushDrawingStoresNow = () => {
    try {
      const reg = window.__ncFlushDrawingStores;
      if (reg) for (const fn of reg) { try { fn(); } catch {} }
    } catch {}
  };

  const attachChart = (cell, ws) => {
    const chart = cell?.chart;
    if (!chart?.drawings || attachedCharts.has(chart)) return;
    attachedCharts.add(chart);

    const cellId = String(cell?.id ?? '0');
    let lastSym = canonSym(chart.market?.symbol || cell.symbol);
    let swappingUntil = 0;
    const liveMap = new Map();

    const getLiveDrawings = () => {
      const ud = (chart?.renderer?.renderer || chart?.renderer)?.userDrawings;
      if (Array.isArray(ud?.drawings)) return ud.drawings;
      return chart.drawings?.all?.() || [];
    };

    const snapshotLive = () => {
      liveMap.clear();
      const all = getLiveDrawings();
      for (const d of all) {
        if (!d || d.id == null) continue;
        liveMap.set(String(d.id), {
          id: d.id,
          type: d.type,
          paneId: d.paneId,
          anchors: d.anchors,
          points: d.points,
          style: d.style,
          text: d.text,
          visible: d.visible,
          locked: d.locked,
          showOn: d.showOn,
          visibility: d.visibility,
          props: d.props ? { ...d.props } : {},
        });
      }
    };
    snapshotLive();

    const canRecordUserDelete = (removedDoc) => {
      if (suppressTombstoneDepth > 0 || ws?.drawingSyncBusy) return false;
      if (Date.now() < swappingUntil) return false;
      const curSym = canonSym(chart.market?.symbol || cell.symbol);
      if (!curSym || (lastSym && curSym !== lastSym)) return false;
      const ownerSym = canonSym(removedDoc?.props?.ncSymbol || '');
      if (ownerSym && ownerSym !== curSym) return false;
      return true;
    };

    const propagatePeerDelete = (removedDocs, symKey) => {
      if (!ws?.cells || !isDrawingsSyncOn(ws)) return;
      const sigs = new Set(removedDocs.map(drawingSig).filter(Boolean));
      const geomSigs = new Set(removedDocs.map(drawingGeomSig).filter(Boolean));
      if (!sigs.size && !geomSigs.size) return;
      const prevBusy = ws.drawingSyncBusy;
      ws.drawingSyncBusy = true;
      suppressTombstoneDepth++;
      try {
        for (const peer of ws.cells()) {
          if (!peer || String(peer.id) === cellId) continue;
          const peerSym = canonSym(peer.chart?.market?.symbol || peer.symbol);
          if (peerSym !== symKey) continue;
          const peerAll = [...(peer.chart?.drawings?.all?.() || [])];
          for (const d of peerAll) {
            if (sigs.has(drawingSig(d)) || geomSigs.has(drawingGeomSig(d))) {
              try { peer.chart.drawings.remove(d.id); } catch {}
            }
          }
        }
      } finally {
        suppressTombstoneDepth = Math.max(0, suppressTombstoneDepth - 1);
        ws.drawingSyncBusy = prevBusy;
      }
    };

    if (typeof chart.drawings.fromJSON === 'function') {
      const origFromJSON = chart.drawings.fromJSON.bind(chart.drawings);
      chart.drawings.fromJSON = (doc) => {
        const curSym = canonSym(chart.market?.symbol || cell.symbol);
        const sk = scopeKeyForCell(cell, curSym, ws);
        let nextDoc = doc;
        if (doc && Array.isArray(doc.drawings)) {
          const { drawings, stripped } = filterDrawingsForScope(sk, doc.drawings, Number(doc.updatedAt || 0), curSym);
          if (stripped) nextDoc = { ...doc, drawings };
        }
        suppressTombstoneDepth++;
        try {
          const res = origFromJSON(nextDoc);
          lastSym = curSym;
          snapshotLive();
          return res;
        } finally {
          suppressTombstoneDepth = Math.max(0, suppressTombstoneDepth - 1);
        }
      };
    }

    if (typeof chart.drawings.add === 'function') {
      const origAdd = chart.drawings.add.bind(chart.drawings);
      chart.drawings.add = (type, opts, ...rest) => {
        const curSym = canonSym(chart.market?.symbol || cell.symbol);
        const ownerSym = canonSym(opts?.props?.ncSymbol || '');
        if (curSym && ownerSym && ownerSym !== curSym) return null;
        if (suppressTombstoneDepth > 0 || ws?.drawingSyncBusy) {
          const candidate = { type, ...(opts || {}) };
          const sk = scopeKeyForCell(cell, curSym, ws);
          if (isDrawingRejected(candidate, sk, 0, curSym)) return null;
        }
        return origAdd(type, opts, ...rest);
      };
    }

    chart.on?.('load:start', (ev = {}) => {
      const incoming = canonSym(ev?.symbol || chart.market?.symbol || cell.symbol);
      if (incoming && lastSym && incoming !== lastSym) {
        swappingUntil = Date.now() + 900;
        lastSym = incoming;
      }
    });
    chart.on?.('load:end', (ev = {}) => {
      const loaded = canonSym(ev?.symbol || chart.market?.symbol || cell.symbol);
      if (loaded) lastSym = loaded;
      swappingUntil = 0;
      snapshotLive();
    });

    chart.on?.('drawing:created', ({ id } = {}) => {
      const curSym = canonSym(chart.market?.symbol || cell.symbol);
      const sk = scopeKeyForCell(cell, curSym, ws);
      const all = getLiveDrawings();
      const created = id != null ? all.find((d) => d && d.id === id) : all[all.length - 1];
      if (created && !ws?.drawingSyncBusy && suppressTombstoneDepth === 0) {
        if (!created.props || typeof created.props !== 'object') created.props = {};
        const now = Date.now();
        created.props.ncCreatedAt = now;
        created.props.ncUpdatedAt = now;
        if (curSym) created.props.ncSymbol = curSym;
        clearTombstoneForDrawing(sk, created, { mirrorSymbol: isGlobalSyncActiveNow() && (isDrawingsSyncOn(ws) || isPrimaryCell(cellId, ws)) });
      }
      snapshotLive();
    });

    chart.on?.('drawing:edited', ({ id } = {}) => {
      const curSym = canonSym(chart.market?.symbol || cell.symbol);
      const sk = scopeKeyForCell(cell, curSym, ws);
      const all = getLiveDrawings();
      const edited = id != null ? all.find((d) => d && d.id === id) : null;
      if (edited && !ws?.drawingSyncBusy && suppressTombstoneDepth === 0) {
        if (!edited.props || typeof edited.props !== 'object') edited.props = {};
        edited.props.ncUpdatedAt = Date.now();
        clearTombstoneForDrawing(sk, edited, { mirrorSymbol: isGlobalSyncActiveNow() && (isDrawingsSyncOn(ws) || isPrimaryCell(cellId, ws)) });
      }
      snapshotLive();
    });

    chart.on?.('drawing:removed', ({ id } = {}) => {
      const prev = id != null ? liveMap.get(String(id)) : null;
      const curSym = canonSym(chart.market?.symbol || cell.symbol);
      const remaining = chart.drawings?.all?.() || [];
      if (prev && canRecordUserDelete(prev)) {
        const sk = scopeKeyForCell(cell, curSym, ws);
        const mirrorSymbol = isGlobalSyncActiveNow() && (isDrawingsSyncOn(ws) || isPrimaryCell(cellId, ws));
        const now = Date.now();
        recordDeleted(sk, [prev], { cleared: remaining.length === 0, mirrorSymbol, ts: now });
        if (isDrawingsSyncOn(ws)) propagatePeerDelete([prev], curSym);
        queueMicrotask(flushDrawingStoresNow);
      }
      snapshotLive();
    });

    chart.on?.('drawing:history', () => {
      const curSym = canonSym(chart.market?.symbol || cell.symbol);
      if (!curSym || ws?.drawingSyncBusy || suppressTombstoneDepth > 0 || Date.now() < swappingUntil) {
        snapshotLive();
        return;
      }
      const all = getLiveDrawings();
      const curIds = new Set(all.filter((d) => d && d.id != null).map((d) => String(d.id)));
      const removed = [];
      for (const [k, prev] of liveMap) {
        if (!curIds.has(k) && canRecordUserDelete(prev)) removed.push(prev);
      }
      const added = all.filter((d) => d && d.id != null && !liveMap.has(String(d.id)));
      const sk = scopeKeyForCell(cell, curSym, ws);
      const mirrorSymbol = isGlobalSyncActiveNow() && (isDrawingsSyncOn(ws) || isPrimaryCell(cellId, ws));
      if (added.length) {
        const now = Date.now();
        for (const d of added) {
          if (!d.props || typeof d.props !== 'object') d.props = {};
          d.props.ncCreatedAt = now;
          d.props.ncUpdatedAt = now;
          clearTombstoneForDrawing(sk, d, { mirrorSymbol });
        }
      }
      if (removed.length) {
        recordDeleted(sk, removed, { cleared: all.length === 0, mirrorSymbol, ts: Date.now() });
        if (isDrawingsSyncOn(ws)) propagatePeerDelete(removed, curSym);
        queueMicrotask(flushDrawingStoresNow);
      }
      snapshotLive();
    });
  };

  const scrubCellBeforeSync = (cell, ws) => {
    const curSym = canonSym(cell?.chart?.market?.symbol || cell?.symbol);
    if (!curSym || !cell?.chart?.drawings?.all) return;
    const sk = scopeKeyForCell(cell, curSym, ws);
    const all = [...cell.chart.drawings.all()];
    const toDrop = all.filter((d) => isDrawingRejected(d, sk, 0, curSym));
    if (!toDrop.length) return;
    const prevBusy = ws.drawingSyncBusy;
    ws.drawingSyncBusy = true;
    suppressTombstoneDepth++;
    try {
      for (const d of toDrop) {
        try { cell.chart.drawings.remove(d.id); } catch {}
      }
    } finally {
      suppressTombstoneDepth = Math.max(0, suppressTombstoneDepth - 1);
      ws.drawingSyncBusy = prevBusy;
    }
  };

  const attachWorkspace = (ws) => {
    if (!ws || attachedWorkspaces.has(ws)) return;
    attachedWorkspaces.add(ws);
    for (const c of ws.cells?.() || []) attachChart(c, ws);
    ws.on?.('cell:created', (c) => attachChart(c?.chart ? c : ws.cell?.(c?.id), ws));
    ws.on?.('layout:changed', () => {
      for (const c of ws.cells?.() || []) attachChart(c, ws);
    });
    if (typeof ws.syncAllCellsFromMainLayout === 'function') {
      const origSyncAll = ws.syncAllCellsFromMainLayout.bind(ws);
      ws.syncAllCellsFromMainLayout = () => {
        for (const c of ws.cells?.() || []) scrubCellBeforeSync(c, ws);
        return origSyncAll();
      };
    }
  };

  const poll = () => {
    const ws = window.__ncActiveWorkspace;
    if (ws && !ws.destroyed) attachWorkspace(ws);
  };
  window.addEventListener('noobchart:workspace-mounted', poll);
  window.addEventListener('noobchart:tabs-changed', () => queueMicrotask(poll));
  document.addEventListener('DOMContentLoaded', poll, { once: true });
  window.addEventListener('load', poll, { once: true });
  window.addEventListener('noobchart:cloud-hydrated', poll);

  window.__ncSyncGuardApi = {
    canonSym,
    drawingSig,
    drawingGeomSig,
    recordDeleted,
    clearTombstoneForDrawing,
    isDrawingRejected,
    filterDrawingsForScope,
    sanitizeDrawingsMapObj,
    mergeDrawingsMaps,
    sanitizeWorkspaceJson,
    sanitizeBroadcastPayload,
    exportCloudTombstones,
    mergeBucketData,
    loadTombstones,
    attachWorkspace,
    attachChart,
    tombStorageKey,
    setActiveAcctPrefix: (p) => { sanitizedReads.clear(); activeAcctPrefix = p || ''; tombCache = null; tombCacheKey = ''; },
    resetForTest: () => { sanitizedReads.clear(); activeAcctPrefix = ''; tombCache = null; tombCacheKey = ''; },
  };
})();
