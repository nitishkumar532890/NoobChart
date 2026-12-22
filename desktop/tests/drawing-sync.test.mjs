import test from 'node:test';
import assert from 'node:assert/strict';
import { promoteDrawingScopes } from '../../chart/drawing-store.js';

function browser() {
  const store = new Map();
  const localStorage = {
    get length() { return store.size; },
    key(i) { return [...store.keys()][i]; },
    setItem(k,v) { store.set(k,String(v)); },
    getItem(k) { return store.get(k) ?? null; },
    removeItem(k) { store.delete(k); },
  };
  globalThis.__ncSyncGuardInstalled = true;
  globalThis.BroadcastChannel = undefined;
  globalThis.window = Object.assign(new EventTarget(), {
    location:{search:'?nc_win=other&global_sync=0'},localStorage,
    setInterval() {}, requestIdleCallback() {},
  });
  globalThis.document = new EventTarget();
  Object.defineProperty(navigator,'onLine',{value:true,configurable:true});
  return localStorage;
}

test('NoobChart desktop restores all tabs with one switch and new tabs inherit it', async()=>{
  const storage=browser();
  storage.setItem('noobchart_tabs_state_v1:other', JSON.stringify({
    activeTabId:'first', tabs:[{id:'first',globalSync:false},{id:'second',globalSync:false}],
  }));
  const sync=await import('../../chart/global-sync.js');
  assert.ok(sync.getTabsState().tabs.every(t=>t.globalSync));
  assert.ok(sync.createNewTabState().globalSync);
  sync.setGlobalSyncEnabled(false);
  assert.equal(sync.createNewTabState().globalSync,false);
  assert.ok(sync.getTabsState().tabs.every(t=>!t.globalSync));
  const restarted=await import('../../chart/global-sync.js?reload');
  assert.equal(restarted.isGlobalSyncEnabled(),false);
  restarted.setGlobalSyncEnabled(true);
  assert.ok(restarted.getTabsState().tabs.every(t=>t.globalSync));
});

test('tab recovery preserves drawings with colliding IDs, skips duplicates and respects deletions',()=>{
  const first={id:'dw-1',price:100};
  const sym='FXCM:XAUUSD';
  const store={
    [sym]:{drawings:[first],updatedAt:10},
    ['tab::'+sym]:{drawings:[first,{...first,price:110},{...first,price:120}],updatedAt:30},
    'PEPPERSTONE:XAUUSD':{drawings:[],updatedAt:40},
    'old::PEPPERSTONE:XAUUSD':{drawings:[first],updatedAt:10},
  };
  const guard={drawingSig:d=>String(d.price),isDrawingRejected:d=>d.price===120};
  const promote=()=>promoteDrawingScopes(store,guard,()=>'new',50);
  assert.ok(promote());
  assert.deepEqual(store[sym].drawings.map(d=>d.id),['dw-1','new']);
  assert.equal(store['PEPPERSTONE:XAUUSD'].drawings.length,0);
  assert.equal(store['tab::'+sym].drawings.length,3);
  store[sym].drawings=[];
  assert.equal(promote(),false);
  assert.deepEqual(store[sym].drawings,[]);
});

test('offline drawings retry on reconnect and an in-flight save cannot clear a later edit',async()=>{
  const storage=browser(), key='noobchart_drawings_by_symbol_v1';
  const dirty='nc-account:test:pending:'+key;
  const first=JSON.stringify({A:{drawings:[{id:'1'}],updatedAt:10}});
  const edit=JSON.stringify({A:{drawings:[{id:'2'}],updatedAt:20}});
  const remote=JSON.stringify({B:{drawings:[{id:'3'}],updatedAt:15}});
  const cloud=await import('../../workspace-cloud.mjs');
  const session={user:{id:'test'},access_token:'test'};
  let attempts=0, uploaded;
  globalThis.fetch=async(url,init)=>{
    if(init.method==='PUT'){
      attempts++;
      if(attempts===1)return new Response('',{status:503});
      if(attempts===2)cloud.scopedStorage.setItem(key,edit);
      uploaded=JSON.parse(init.body.slice(1));
      return Response.json({ok:true});
    }
    return Response.json(url.searchParams.has('key')?{found:true,contents:remote}:{entries:[{entry_key:key}]});
  };
  await cloud.startWorkspaceCloud({auth:{getSession:async()=>({data:{session}}),onAuthStateChange(){}}});
  const save=()=>cloud.flushWorkspaceCloudNow();
  cloud.scopedStorage.setItem(key,first);
  await save();
  assert.equal(window.__ncDrawingCloudState(),'Retry pending');
  assert.ok(storage.getItem(dirty));
  await save();
  assert.equal(JSON.parse(JSON.parse(storage.getItem(dirty))).A.drawings[0].id,'2');
  await save();
  assert.equal(storage.getItem(dirty),null);
  assert.equal(uploaded.A.drawings[0].id,'2');
  assert.equal(uploaded.B.drawings[0].id,'3');
  assert.equal(window.__ncDrawingCloudState(),'Cloud synced');
});
