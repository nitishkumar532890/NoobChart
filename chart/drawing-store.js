// Old windows and layout cells each owned a private document. Keep those
// originals intact and promote each revision once, including after a restart.
export function promoteDrawingScopes(store, guard, newId, now = Date.now()) {
  let changed = false;
  const groups = new Map();
  for (const [scope, entry] of Object.entries(store)) {
    if (!scope.includes('::') || !entry?.drawings?.length || entry.w2SharedAt) continue;
    const symbol = scope.split('::').at(-1).trim().toUpperCase();
    if (!symbol || !symbol.includes(':') || symbol.startsWith('MT5:')) continue;
    const shared = store[symbol];
    // A newer explicit clear outranks old tabs. Old cell caches also used
    // to be copied on symbol switches, so prefer a newer shared document.
    const privateTab = scope.startsWith('w:') || scope.startsWith('main-independent::');
    if (shared && shared.updatedAt >= entry.updatedAt && (!shared.drawings?.length || !privateTab)) continue;
    if (!groups.has(symbol)) groups.set(symbol, []);
    groups.get(symbol).push({scope,entry});
  }
  for (const [symbol, sources] of groups) {
    const current = store[symbol] || {version:1, drawings:[], updatedAt:0};
    if (!Array.isArray(current.drawings)) continue;
    const drawings = [...current.drawings];
    const ids = new Set(drawings.map(d=>d.id));
    const signatures = new Set(drawings.map(guard.drawingSig));
    // Older tabs reused dw-1, dw-2 etc., even for unrelated drawings.
    const identities = new Set(drawings.map(d=>d.id+'@'+d.createdAt));
    for (const {scope,entry} of sources.sort((a,b)=>b.entry.updatedAt-a.entry.updatedAt)) {
      for (const drawing of entry.drawings) {
        if (guard.isDrawingRejected(drawing,scope,entry.updatedAt,symbol) ||
            guard.isDrawingRejected(drawing,symbol,entry.updatedAt,symbol)) continue;
        const identity = drawing.id+'@'+drawing.createdAt;
        const signature = guard.drawingSig(drawing);
        if (signatures.has(signature) || (drawing.createdAt && identities.has(identity))) continue;
        const id = !drawing.id || ids.has(drawing.id) ? newId() : drawing.id;
        ids.add(id);
        identities.add(identity);
        signatures.add(signature);
        drawings.push({...drawing,id,props:{...drawing.props,ncSymbol:symbol}});
      }
      // This flag is dropped when an independent tab edits its document.
      store[scope] = {...entry,w2SharedAt:now};
      changed = true;
    }
    if (drawings.length > current.drawings.length) {
      store[symbol] = {...current,drawings,updatedAt:Math.max(Number(current.updatedAt || 0)+1,...sources.map(s=>Number(s.entry.updatedAt || 0)))};
    }
  }
  return changed;
}
