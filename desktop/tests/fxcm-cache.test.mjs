import {test} from 'node:test';
import assert from 'node:assert/strict';
import {historyCache} from '../fxcm/history-cache.mjs';

test('history combines overlapping loads, caches quiet weekends, refreshes stalled weekdays and never reuses empty pages',async()=>{
 let now=Date.UTC(2026,11,19,12,0,0), tick=Date.UTC(2026,11,18,21,0,0), calls=0;
 const {page}=historyCache({now:()=>now,quote:()=>({time:tick}),fetchPage:async s=>{
   calls++;return s==='empty'?[]:[{time:tick,close:calls}];
 }});
 const read=()=>page('EURUSD','1',0);
 const a=read();now+=10000;assert.equal(a,read());await a;
 now+=120000;await read();assert.equal(calls,1);
 tick=now;await read();assert.equal(calls,2);
 await page('empty','1',0);await page('empty','1',0);assert.equal(calls,4);
 // Weekday open hours: stale tick (>90s) must NOT freeze live bars for 15 minutes.
 let wNow=Date.UTC(2026,11,21,6,0,0), wTick=wNow-120000, wCalls=0;
 const wk=historyCache({now:()=>wNow,quote:()=>({time:wTick}),fetchPage:async()=>{
   wCalls++;return [{time:wTick,close:wCalls}];
 }});
 await wk.page('XAUUSD','1',0);assert.equal(wCalls,1);
 wNow+=10000;await wk.page('XAUUSD','1',0);assert.equal(wCalls,1);
 wNow+=10000;await wk.page('XAUUSD','1',0);assert.equal(wCalls,2);
});

test('old in-flight pages cannot repopulate the cache across an FXCM reconnect',async()=>{
 let n=0;
 const cache=historyCache({fetchPage:async()=>[{time:++n}],quote:()=>null});
 const old=cache.page('BTCUSD','1',0);
 cache.clear();await old;
 assert.equal((await cache.page('BTCUSD','1',0))[0].time,2);
});

test('real broker bids extend the current bar, rollover forces a new snapshot',async()=>{
  let now=120000, q, loads=0;
  const cache=historyCache({now:()=>now,quote:()=>q,fetchPage:async()=>{
    loads++;return [{time:Math.floor(now/60000)*60000,open:10,high:12,low:9,close:11,volume:80}];
  }});
  await cache.page('EURUSD','1',0);
  for(const bid of [15,8,14]){
    now+=15000;
    cache.onTick(q={ticker:'EURUSD',time:now,seq:now,bid});
  }
  assert.deepEqual(await cache.page('EURUSD','1',0),[{time:120000,open:10,high:15,low:8,close:14,volume:80}]);
  assert.equal(loads,1);
  now=180001;
  cache.onTick(q={ticker:'EURUSD',time:now,seq:now,bid:17});
  assert.equal((await cache.page('EURUSD','1',0))[0].time,180000);
  assert.equal(loads,2);
});

import {recentCharts} from '../fxcm-feed.mjs';
test('Mac memoizes complete history by symbol, timeframe and cursor, never ticks',async()=>{
  let time=1800000000,bars=0,ticks=0;
  const cache=recentCharts(async p=>{
    if(p.op==='ticks'){
      ticks++;
      return {phase:'ready',quotes:[{ticker:'BTCUSD',time}]};
    }
    bars++;
    return {phase:'ready',bars:Array.from({length:300},(_,i)=>({time:i+1}))};
  },()=>time);
  const request={op:'bars',symbol:'BTCUSD',tf:'240',to:0};
  await Promise.all([cache.query(request),cache.query(request)]);
  time+=8000;
  await cache.query(request);
  assert.equal(bars,1);
  await cache.query({...request,symbol:'EURUSD'});
  await cache.query({...request,tf:'60'});
  await cache.query({...request,to:300000});
  assert.equal(bars,4);
  await cache.query({op:'ticks'});await cache.query({op:'ticks'});
  await cache.query(request);
  assert.equal(ticks,2);assert.equal(bars,5);
  cache.close();
  assert.equal((await cache.query(request)).phase,'offline');
});

test('Altare expires a snapshot taken 100ms before the new minute only on a fresh broker tick', async()=>{
  let time=179900, tick=time;
  const cache=historyCache({now:()=>time,expireOnRollover:true,quote:()=>({time:tick}),
    fetchPage:async()=>[{time:Math.floor(time/60000)*60000}]});
  const read=async()=>(await cache.page('XAUUSD','1',0))[0].time;
  assert.equal(await read(),120000);
  time=180050;
  assert.equal(await read(),120000);
  tick=time;
  assert.equal(await read(),180000);
});
