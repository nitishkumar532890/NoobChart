import test from 'node:test';
import assert from 'node:assert/strict';
import {calendarHistory,monthCandidates,monthlyPreview} from '../fxcm/calendar-history.mjs';
import {monthIndex} from '../fxcm/altare-months.mjs';
import {canonicalizeBars,isLiveTailStale,nyTradingWeekStartMs,nyTradingWeekIndex,nyTradingDayStartMs,nyTradingDayIndex} from '../fxcm/canonical-bars.mjs';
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


test('stale weekly USOIL bar rebuilds from real intraday sessions when D is also stale',async()=>{
  const tue=Date.UTC(2026,11,22,15,35);
  const wPrev=Date.UTC(2026,11,12,22,0); // Sat Dec 12 17:00 EST (week Dec 13-18)
  const wCur=Date.UTC(2026,11,19,22,0);  // Sat Dec 19 17:00 EST (week Dec 20-25)
  const dFri=Date.UTC(2026,11,17,22,0);  // Fri Dec 18 session
  const h4Early=[
    {time:Date.UTC(2026,11,20,22,0),open:81.65,high:81.95,low:80.486,close:81.106,volume:10},
    {time:Date.UTC(2026,11,21,2,0),open:81.106,high:81.5,low:80.8,close:81.2,volume:10},
  ];
  const h4Late=[
    {time:Date.UTC(2026,11,21,14,0),open:81.2,high:82.1,low:81.0,close:81.78,volume:10},
    {time:Date.UTC(2026,11,22,12,0),open:81.78,high:85.05,low:81.5,close:84.45,volume:10},
  ];
  const page=calendarHistory(async p=>{
    if(p.tf==='W')return ready([bar(wPrev,76.914,82.106,75.55,81.675)]);
    if(p.tf==='D')return ready([bar(dFri,81.184,82.106,80.3,81.675)]);
    if(p.tf==='240')return ready(p.to>0?h4Early:h4Late);
    return ready([]);
  },{now:()=>tue});
  const out=await page({op:'bars',symbol:'USOIL',tf:'W',to:0,depth:300});
  assert.equal(out.bars.length,2);
  assert.equal(out.bars[1].time,wCur);
  assert.equal(out.bars[1].open,81.65);
  assert.equal(out.bars[1].high,85.05);
  assert.equal(out.bars[1].low,80.486);
  assert.equal(out.bars[1].close,84.45);
  assert.equal(out.bars[1].partial,undefined);
});

test('stale weekly NAS100 folds official Mon daily bar + Tue intraday bars into current week',async()=>{
  const tue=Date.UTC(2026,11,22,15,35);
  const wPrev=Date.UTC(2026,11,12,22,0);
  const wCur=Date.UTC(2026,11,19,22,0);
  const dMon=Date.UTC(2026,11,20,22,0);
  const h4=[
    {time:Date.UTC(2026,11,20,22,0),open:27838.65,high:28074.37,low:27706.52,close:27903.2,volume:5},
    {time:Date.UTC(2026,11,22,12,0),open:27903.2,high:27950,low:27404.3,close:27505.7,volume:5},
  ];
  const page=calendarHistory(async p=>{
    if(p.tf==='W')return ready([bar(wPrev,26320.11,27877.45,25537.68,27838.65)]);
    if(p.tf==='D')return ready([bar(dMon,27838.65,28074.37,27706.52,27903.2)]);
    if(p.tf==='240')return ready(h4);
    return ready([]);
  },{now:()=>tue});
  const out=await page({op:'bars',symbol:'NAS100',tf:'W',to:0,depth:300});
  assert.equal(out.bars.length,2);
  assert.equal(out.bars[1].time,wCur);
  assert.equal(out.bars[1].open,27838.65);
  assert.equal(out.bars[1].high,28074.37);
  assert.equal(out.bars[1].low,27404.3);
  assert.equal(out.bars[1].close,27505.7);
});

test('stale daily USOIL appends Mon and Tue sessions from 240m without dropping week open',async()=>{
  const tue=Date.UTC(2026,11,22,15,35);
  const dFri=Date.UTC(2026,11,17,22,0);
  const h4=[
    {time:Date.UTC(2026,11,20,22,0),open:81.6,high:81.956,low:80.486,close:81.781,volume:10},
    {time:Date.UTC(2026,11,21,22,0),open:81.781,high:85.05,low:81.159,close:84.44,volume:10},
    {time:Date.UTC(2026,11,22,12,0),open:84.44,high:84.9,low:83.7,close:84.45,volume:10},
  ];
  const page=calendarHistory(async p=>{
    if(p.tf==='D')return ready([bar(dFri,81.184,82.106,80.3,81.675)]);
    if(p.tf==='240')return ready(h4);
    return ready([]);
  },{now:()=>tue});
  const out=await page({op:'bars',symbol:'USOIL',tf:'D',to:0,depth:300});
  assert.equal(out.bars.length,3);
  assert.equal(out.bars[1].time,Date.UTC(2026,11,20,22,0));
  assert.equal(out.bars[1].open,81.6);
  assert.equal(out.bars[1].low,80.486);
  assert.equal(out.bars[2].time,Date.UTC(2026,11,21,22,0));
  assert.equal(out.bars[2].high,85.05);
  assert.equal(out.bars[2].close,84.45);
});

test('monthly flat zero-volume crash stubs (NAS100 4338.9, SPX500 2066.68, US30 17791) are stripped and rebuilt',async()=>{
  const tue=Date.UTC(2026,11,22,15,35);
  const novM=bar(Date.UTC(2026,10,1,22,0),26500,27500,26000,27044.73);
  const badM=bar(Date.UTC(2026,10,30,22,0),4338.9,4338.9,4338.9,4338.9);
  assert.deepEqual(canonicalizeBars([novM,badM],'M','NAS100',{now:tue}),[novM]);
  assert.equal(
    canonicalizeBars([bar(Date.UTC(2026,10,1,22,0),7100,7400,7050,7349.12),bar(Date.UTC(2026,10,30,22,0),2066.68,2066.68,2066.68,2066.68)],'M','SPX500',{now:tue}).length,
    1
  );
  assert.equal(
    canonicalizeBars([bar(Date.UTC(2026,10,1,22,0),49500,51200,49000,50884.74),bar(Date.UTC(2026,10,30,22,0),17791,17791,17791,17791)],'M','US30',{now:tue}).length,
    1
  );
  const dDec=Array.from({length:21},(_,i)=>bar(Date.UTC(2026,10,30+i,22,0),27044.73,28074.37,25537.68,27903.2))
    .filter(b=>new Date(b.time).getUTCDay()<5);
  const page=calendarHistory(async p=>{
    if(p.tf==='M')return ready([novM,badM]);
    if(p.tf==='D')return ready(dDec);
    return ready([]);
  },{now:()=>tue});
  const out=await page({op:'bars',symbol:'NAS100',tf:'M',to:0,depth:300});
  assert.equal(out.bars.length,2);
  assert.equal(out.bars[1].open,27044.73);
  assert.equal(out.bars[1].high,28074.37);
  assert.equal(out.bars[1].close,27903.2);
});

test('isLiveTailStale flags stale D/W/M on open weekdays and allows current-period & weekend tails',()=>{
  const tue=Date.UTC(2026,11,22,15,35);
  const sat=Date.UTC(2026,11,19,12,0);
  assert.equal(isLiveTailStale([bar(Date.UTC(2026,11,12,22,0))],'W',tue,'USOIL'),true);
  assert.equal(isLiveTailStale([bar(Date.UTC(2026,11,19,22,0))],'W',tue,'USOIL'),false);
  assert.equal(isLiveTailStale([bar(Date.UTC(2026,11,12,22,0))],'W',sat,'USOIL'),false);
  assert.equal(isLiveTailStale([bar(Date.UTC(2026,11,17,22,0))],'D',tue,'USOIL'),true);
  assert.equal(isLiveTailStale([bar(Date.UTC(2026,11,20,22,0))],'D',tue,'NAS100'),true);
  assert.equal(isLiveTailStale([bar(Date.UTC(2026,11,21,22,0))],'D',tue,'XAUUSD'),false);
  assert.equal(isLiveTailStale([bar(Date.UTC(2026,10,1,22,0))],'M',tue,'NAS100'),true);
  assert.equal(isLiveTailStale([bar(Date.UTC(2026,10,30,22,0))],'M',tue,'NAS100'),false);
  assert.equal(nyTradingWeekStartMs(nyTradingWeekIndex(tue)),Date.UTC(2026,11,19,22,0));
  assert.equal(nyTradingDayStartMs(nyTradingDayIndex(tue)),Date.UTC(2026,11,21,22,0));
});
