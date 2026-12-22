import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

function createEnv({ globalSync = true, search = '', fetchImpl = null } = {}) {
  const store = new Map();
  class Storage {
    get length() { return store.size; }
    key(i) { return [...store.keys()][i] ?? null; }
    getItem(k) { return store.has(k) ? store.get(k) : null; }
    setItem(k, v) { store.set(k, String(v)); }
    removeItem(k) { store.delete(k); }
  }
  const localStorage = new Storage();
  if (!globalSync) {
    localStorage.setItem('noobchart_tabs_state_v1:w2', JSON.stringify({
      activeTabId: 'tab-1',
      tabs: [{ id: 'tab-1', globalSync: false }],
    }));
  }
  const sent = [];
  const listeners = new Map();
  class MockBC {
    constructor(name) { this.name = name; }
    postMessage(data) { sent.push(data); }
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      listeners.set(type, arr.filter((x) => x !== fn));
    }
    emit(type, ev) {
      for (const fn of listeners.get(type) || []) fn(ev);
    }
  }
  const doc = Object.assign(new EventTarget(), { readyState: 'complete' });
  const win = Object.assign(new EventTarget(), {
    __NC_DESKTOP__: true,
    localStorage,
    BroadcastChannel: MockBC,
    fetch: fetchImpl || (async () => new Response('{}', { status: 200 })),
    __ncChartBridge: { getGlobalSync: () => globalSync },
    __ncFlushDrawingStores: new Set(),
  });
  const src = readFileSync(new URL('../macos/sync-guard.js', import.meta.url), 'utf8');
  const ctx = {
    window: win,
    globalThis: win,
    document: doc,
    Storage,
    BroadcastChannel: MockBC,
    Response,
    URL,
    URLSearchParams,
    location: { pathname: '/chart', origin: 'https://www.noobchart.com', search },
    queueMicrotask,
    setInterval: () => 1,
    clearInterval() {},
  };
  win.window = win;
  vm.runInNewContext(src, ctx);
  return { api: win.__ncSyncGuardApi, win, localStorage, store, sent, MockBC };
}

test('deleted drawing is tombstoned and stale cloud hydrate/reload cannot resurrect it', () => {
  const { api, localStorage } = createEnv();
  api.setActiveAcctPrefix('nc-account:u1:');
  const d1 = { id: 'd1', type: 'trendline', anchors: [{ time: 1000, price: 3650 }, { time: 2000, price: 3660 }], props: { ncSymbol: 'FXCM:XAUUSD' } };
  const t0 = Date.now() - 20_000;
  localStorage.setItem('nc-account:u1:noobchart_drawings_by_symbol_v1', JSON.stringify({
    'FXCM:XAUUSD': { version: 1, drawings: [d1], updatedAt: t0 },
  }));

  // Delete d1 (last drawing -> clearedAt = t1)
  const t1 = t0 + 5000;
  api.recordDeleted('FXCM:XAUUSD', [d1], { cleared: true, mirrorSymbol: true, ts: t1 });
  localStorage.setItem('nc-account:u1:noobchart_drawings_by_symbol_v1', JSON.stringify({
    'FXCM:XAUUSD': { version: 1, drawings: [], updatedAt: t1 },
  }));

  // Stale remote snapshot still carries d1
  const staleRemote = JSON.stringify({
    'FXCM:XAUUSD': { version: 1, drawings: [d1], updatedAt: t0 },
  });
  const merged = JSON.parse(api.mergeDrawingsMaps(
    localStorage.getItem('nc-account:u1:noobchart_drawings_by_symbol_v1'),
    staleRemote,
  ));
  assert.deepEqual(merged['FXCM:XAUUSD'].drawings, []);
  assert.ok(merged['FXCM:XAUUSD']._tombstones?.clearedAt >= t1);

  // Concurrent edit: Window 2 adds d2 at t2 > t1 while still holding old d1 (ncCreatedAt = t0)
  const d1Stamped = { ...d1, props: { ...d1.props, ncCreatedAt: t0 } };
  const d2New = { id: 'd2', type: 'hline', anchors: [{ time: 3000, price: 3670 }], props: { ncSymbol: 'FXCM:XAUUSD', ncCreatedAt: t1 + 3000 } };
  const concurrentRemote = JSON.stringify({
    'FXCM:XAUUSD': { version: 1, drawings: [d1Stamped, d2New], updatedAt: t1 + 3000 },
  });
  const mergedConcurrent = JSON.parse(api.mergeDrawingsMaps(
    localStorage.getItem('nc-account:u1:noobchart_drawings_by_symbol_v1'),
    concurrentRemote,
  ));
  assert.deepEqual([...mergedConcurrent['FXCM:XAUUSD'].drawings.map((x) => x.id)], ['d2']);

  // Even writing stale doc directly to localStorage strips d1
  localStorage.setItem('nc-account:u1:noobchart_drawings_by_symbol_v1', staleRemote);
  const reread = JSON.parse(localStorage.getItem('nc-account:u1:noobchart_drawings_by_symbol_v1'));
  assert.deepEqual(reread['FXCM:XAUUSD'].drawings, []);
});

test('re-drawing at the same coordinates after delete is preserved (ncCreatedAt > deletedAt)', () => {
  const { api } = createEnv();
  const d1 = { id: 'd1', type: 'trendline', anchors: [{ time: 1000, price: 3650 }, { time: 2000, price: 3660 }], props: { ncSymbol: 'FXCM:XAUUSD' } };
  const t1 = Date.now() - 2000;
  api.recordDeleted('FXCM:XAUUSD', [d1], { cleared: true, ts: t1 });
  assert.equal(api.isDrawingRejected(d1, 'FXCM:XAUUSD', t1 - 500), true);

  const d2 = { ...d1, id: 'd2', props: { ncSymbol: 'FXCM:XAUUSD', ncCreatedAt: t1 + 1500, ncUpdatedAt: t1 + 1500 } };
  api.clearTombstoneForDrawing('FXCM:XAUUSD', d2);
  assert.equal(api.isDrawingRejected(d2, 'FXCM:XAUUSD', t1 + 1500), false);
});

test('cross-symbol drawings are stripped from storage, workspace_v2, and fromJSON', () => {
  const { api, localStorage } = createEnv();
  const foreign = { id: 'f1', type: 'hline', anchors: [{ time: 1000, price: 3650 }], props: { ncSymbol: 'PEPPERSTONE:XAUUSD' } };
  const own = { id: 'o1', type: 'hline', anchors: [{ time: 1000, price: 3650 }], props: { ncSymbol: 'FXCM:XAUUSD' } };

  const res = api.filterDrawingsForScope('FXCM:XAUUSD', [foreign, own], Date.now());
  assert.deepEqual([...res.drawings.map((d) => d.id)], ['o1']);
  assert.equal(res.stripped, true);

  localStorage.setItem('noobchart_workspace_v2', JSON.stringify({
    cells: [{ id: '0', symbol: 'FXCM:XAUUSD', drawings: [foreign, own] }],
  }));
  const ws = JSON.parse(localStorage.getItem('noobchart_workspace_v2'));
  assert.deepEqual(ws.cells[0].drawings.map((d) => d.id), ['o1']);
});

test('Telegram GET/PUT fetch wrapper merges tombstones and blocks legacy nc_chart_drawings resurrection', async () => {
  const d1 = { id: 'd1', type: 'trendline', anchors: [{ time: 1, price: 100 }, { time: 2, price: 105 }], props: { ncSymbol: 'FXCM:XAUUSD' } };
  let capturedPutBody = null;
  const t0 = Date.now() - 20_000;
  const fetchImpl = async (url, init) => {
    const s = String(url);
    if (s.includes('/rest/v1/nc_chart_drawings')) {
      return new Response(JSON.stringify({ drawings: [d1] }), { status: 200 });
    }
    if (s.includes('noobchart-telegram-workspace') && init?.method === 'PUT') {
      capturedPutBody = init.body;
      return new Response('{"ok":true}', { status: 200 });
    }
    if (s.includes('noobchart-telegram-workspace')) {
      return new Response(JSON.stringify({
        found: true,
        contents: JSON.stringify({ 'FXCM:XAUUSD': { version: 1, drawings: [d1], updatedAt: t0 } }),
      }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  };
  const { api, win, localStorage } = createEnv({ fetchImpl });
  api.setActiveAcctPrefix('nc-account:u1:');
  api.recordDeleted('FXCM:XAUUSD', [d1], { cleared: true, ts: t0 + 10_000 });
  localStorage.setItem('nc-account:u1:noobchart_drawings_by_symbol_v1', JSON.stringify({
    'FXCM:XAUUSD': { version: 1, drawings: [], updatedAt: t0 + 10_000 },
  }));

  const legacyRes = await win.fetch('https://wpoqajgxanexuqryeoxa.supabase.co/rest/v1/nc_chart_drawings?symbol=eq.FXCM%3AXAUUSD');
  assert.equal(await legacyRes.json(), null);

  const tgGet = await win.fetch('https://wpoqajgxanexuqryeoxa.supabase.co/functions/v1/noobchart-telegram-workspace?key=noobchart_drawings_by_symbol_v1');
  const tgJson = await tgGet.json();
  assert.deepEqual(JSON.parse(tgJson.contents)['FXCM:XAUUSD'].drawings, []);

  await win.fetch('https://wpoqajgxanexuqryeoxa.supabase.co/functions/v1/noobchart-telegram-workspace?key=noobchart_drawings_by_symbol_v1', {
    method: 'PUT',
    body: '1' + JSON.stringify({ 'FXCM:XAUUSD': { version: 1, drawings: [d1], updatedAt: t0 } }),
  });
  const sentObj = JSON.parse(capturedPutBody.slice(1));
  assert.deepEqual(sentObj['FXCM:XAUUSD'].drawings, []);
  assert.ok(sentObj['FXCM:XAUUSD']._tombstones?.clearedAt === t0 + 10_000);
});

test('BroadcastChannel ignores remote drawing updates when Global Sync is OFF and propagates tombstones when ON', () => {
  const d1 = { id: 'd1', type: 'trendline', anchors: [{ time: 1, price: 2 }, { time: 2, price: 3 }], props: { ncSymbol: 'FXCM:XAUUSD' } };
  const offEnv = createEnv({ globalSync: false, search: '?nc_win=w2&global_sync=0' });
  const offBC = new offEnv.win.BroadcastChannel('noobchart_global_sync_v1');
  let offReceived = 0;
  offBC.addEventListener('message', () => { offReceived++; });
  offBC.emit('message', { data: { type: 'drawings:update', symbolKey: 'FXCM:XAUUSD', doc: { drawings: [d1], updatedAt: Date.now() } } });
  assert.equal(offReceived, 0);

  const onEnv = createEnv({ globalSync: true });
  const onBC = new onEnv.win.BroadcastChannel('noobchart_global_sync_v1');
  let onMsg = null;
  onBC.addEventListener('message', (ev) => { onMsg = ev.data; });
  const now = Date.now();
  onBC.emit('message', {
    data: {
      type: 'drawings:update',
      symbolKey: 'FXCM:XAUUSD',
      doc: { drawings: [d1], updatedAt: now - 5000, _tombstones: { ids: { d1: now - 1000 }, sigs: {}, clearedAt: 0 } },
    },
  });
  assert.deepEqual([...onMsg.doc.drawings], []);
});

test('chart deletion tombstones drawing, propagates to synced peer, and blocks syncAllCellsFromMainLayout resurrection', () => {
  const { api } = createEnv();
  const makeChart = (sym, initial) => {
    const handlers = {};
    const list = [...initial];
    const chart = {
      market: { symbol: sym, timeframe: '15' },
      on(ev, fn) { (handlers[ev] ||= []).push(fn); },
      emit(ev, p) { for (const fn of handlers[ev] || []) fn(p); },
      drawings: {
        all: () => list,
        toJSON: () => ({ version: 1, drawings: list }),
        add(type, opts) {
          const item = { id: 'new-' + Math.random().toString(36).slice(2, 6), type, ...(opts || {}) };
          list.push(item);
          return item;
        },
        remove(id) {
          const idx = list.findIndex((x) => x.id === id);
          if (idx >= 0) {
            list.splice(idx, 1);
            chart.emit('drawing:removed', { id });
          }
        },
        fromJSON(doc) {
          list.length = 0;
          list.push(...(doc?.drawings || []));
        },
      },
    };
    return chart;
  };

  const d1 = { id: 'd1', type: 'trendline', anchors: [{ time: 10, price: 3650 }, { time: 20, price: 3660 }], props: { ncSymbol: 'FXCM:XAUUSD' } };
  const c1 = { id: '0', symbol: 'FXCM:XAUUSD', chart: makeChart('FXCM:XAUUSD', [d1]) };
  const c2 = { id: '1', symbol: 'FXCM:XAUUSD', chart: makeChart('FXCM:XAUUSD', [{ ...d1, id: 'd2' }]) };
  const ws = {
    order: ['0', '1'],
    syncOpts: { drawings: true },
    drawingSyncBusy: false,
    cells: () => [c1, c2],
    on() {},
    syncAllCellsFromMainLayout() {
      // Simulate naive peer-union merge that used to resurrect deleted drawings
      if (c1.chart.drawings.all().length === 0 && c2.chart.drawings.all().length > 0) {
        c1.chart.drawings.add(c2.chart.drawings.all()[0].type, c2.chart.drawings.all()[0]);
      }
    },
  };
  api.attachWorkspace(ws);

  // User deletes d1 in pane 0
  c1.chart.drawings.remove('d1');
  assert.equal(c1.chart.drawings.all().length, 0);
  assert.equal(c2.chart.drawings.all().length, 0);

  // Even if a stale copy somehow sneaks into pane 1, syncAllCellsFromMainLayout scrubs it first
  c2.chart.drawings.fromJSON({ version: 1, drawings: [{ ...d1, id: 'ghost' }], updatedAt: 100 });
  assert.equal(c2.chart.drawings.all().length, 0);

  ws.syncAllCellsFromMainLayout();
  assert.equal(c1.chart.drawings.all().length, 0);
  assert.equal(c2.chart.drawings.all().length, 0);
});

test('unchanged local documents are refiltered after deletion, account switch and cross-window updates',()=>{
  const {api,win,store,localStorage}=createEnv();
  const name='noobchart_drawings_by_symbol_v1';
  const key='nc-account:alpha:'+name;
  const sym='FXCM:XAUUSD', d={id:'one',type:'trendline',props:{ncSymbol:sym}};
  const raw=JSON.stringify({[sym]:{drawings:[d],updatedAt:1}});
  const count=k=>JSON.parse(localStorage.getItem(k))[sym].drawings.length;
  store.set(key,raw);store.set('nc-account:beta:'+name,raw);
  assert.equal(count(key),1);assert.equal(count(key),1);
  api.recordDeleted(sym,[d],{cleared:true,ts:Date.now()});
  assert.equal(count(key),0);
  assert.equal(count('nc-account:beta:'+name),1);
  assert.equal(count(key),0);
  const tombKey=api.tombStorageKey();
  store.delete(tombKey);
  win.dispatchEvent(Object.assign(new Event('storage'),{key:tombKey}));
  assert.equal(count(key),1);
});
