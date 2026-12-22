import test from 'node:test';
import assert from 'node:assert/strict';
import {calendarHistory,monthCandidates,monthlyPreview} from '../fxcm/calendar-history.mjs';
import {monthIndex} from '../fxcm/altare-months.mjs';
import {canonicalizeBars} from '../fxcm/canonical-bars.mjs';
import {loadHistory} from '../fxcm-feed.mjs';

const now=Date.UTC(2026,11,22,11);
const symbol='USOIL', request={op:'bars',symbol,tf:'M',to:0,depth:300};
const bar=(time,open=82.501,high=88.066,low=75.55,close=81.675)=>({time,open,high,low,close,volume:0});
const dec=Date.UTC(2026,10,30,22);
const bad=bar(dec,45.98,81.85,45.98,81.85);
const oct=bar(Date.UTC(2026,8,30,21));
const nov=bar(Date.UTC(2026,10,1,22));
const days=Array.from({length:51},(_,i)=>bar(nov.time+i*86400000)).filter(b=>new Date(b.time).getUTCDay()<5);
const ready=bars=>({phase:'ready',bars});

test('USOIL monthly gap and 45.98 spike recover from NY-session days, never from previous close',async()=>{
  const snapshots=new Map(),store={save:(k,d)=>snapshots.set(k,d),read:async k=>snapshots.get(k)};
  const raw=[oct,bad];
  const page=calendarHistory(async p=>ready(p.tf==='M'?raw:days),{store,now:()=>now});
  const out=await page(request);
  assert.deepEqual(out.bars,[oct,nov,bar(dec)]);
  assert.equal(raw[1].open,45.98);
  assert.deepEqual(snapshots.get(symbol+'|M|verified').rows,[nov]);
  snapshots.set(symbol+'|M',{rows:[oct,nov],end:dec-1,at:now});
  const q={ticker:symbol,time:now-100,bid:82.608};
  const preview=await monthlyPreview(store,symbol,q,300,now);
  assert.equal(preview.at(-1).open,82.501);
  assert.equal(preview.at(-1).close,82.608);
  assert.equal(preview.at(-1).partial,true);
  assert.deepEqual(await monthlyPreview(store,symbol,{...q,time:now-60000},300,now),[]);
  assert.deepEqual(await monthlyPreview(store,symbol,{...q,ticker:'XAUUSD'},300,now),[]);
});

test('no invented prices when a calendar page is incomplete, and no change to genuine gaps',async()=>{
  const page=calendarHistory(async p=>ready(p.tf==='M'?[nov,bad]:[]),{now:()=>now});
  assert.deepEqual((await page(request)).bars,[nov]);
  const genuine=bar(dec,92,101,83,94);
  const healthy=calendarHistory(async p=>{assert.equal(p.tf,'M');return ready([nov,genuine])},{now:()=>now});
  assert.deepEqual((await healthy(request)).bars,[nov,genuine]);
  const broken=days.filter(b=>b.time<nov.time+4*86400000||b.time>nov.time+17*86400000);
  assert.equal(monthCandidates(broken,'D',now).has(monthIndex(nov.time)),false);
  assert.equal(monthIndex(Date.UTC(2026,5,30,21)),monthIndex(Date.UTC(2026,6,1,0)));
});

test('daily flat echo following Saturday spike is dropped, later valid doji survives',()=>{
  const flat=bar(Date.UTC(2026,11,21,22),81.85,81.85,81.85,81.85);
  const day=bar(Date.UTC(2026,11,17,22));
  const poison={...bad,time:Date.UTC(2026,11,19,22)};
  const valid=bar(flat.time+86400000);
  const later={...flat,time:valid.time+86400000};
  assert.deepEqual(canonicalizeBars([day,poison,flat,valid,later],'D',symbol),[day,valid,later]);
});

test('partial first page starts rendering without an extra network round trip',async()=>{
  const list=Array.from({length:298},(_,i)=>bar(now-(298-i)*60000));
  let calls=0;
  const result=await loadHistory(async()=>{calls++;return ready(list)}, {...request,tf:'1',want:300},{now:()=>now});
  assert.equal(calls,1);
  assert.deepEqual(result.bars,list);
});
