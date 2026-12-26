import {test} from 'node:test';
import assert from 'node:assert/strict';
import {historyRanges} from '../fxcm/ranges.mjs';
const rows=(...times)=>times.map(time=>({time}));
test('countBack crosses overlapping or adjacent pages, never an uncovered range',()=>{
 const c=historyRanges();
 c.put('x',rows(10,20,30),39);
 c.put('x',rows(40,50,60),69);
 c.put('x',rows(80,90,100));
 assert.deepEqual(c.read('x',99,8),rows(80,90));
 assert.deepEqual(c.read('x',100,1),[]);
 c.put('x',rows(60,70),79);
 assert.deepEqual(c.read('x',99,8),rows(20,30,40,50,60,70,80,90));
 assert.deepEqual(c.read('x',45,2),rows(30,40));
 assert.deepEqual(c.read('y',45,2),[]);
});
test('bounded archive expires, isolates periods and skips forming bars',()=>{
 let t=10;
 const c=historyRanges({budget:3,now:()=>t,ttl:20});
 c.put('x|5',rows(1,2,3));
 c.put('x|1',rows(4,5,6));
 assert.deepEqual(c.read('x|5',2,1),[]);
 assert.deepEqual(c.read('x|1',6,1),[]);
 assert.deepEqual(c.read('x|1',5,1),rows(5));
 t+=21;
 assert.deepEqual(c.read('x|1',5,1),[]);
});
test('put splits a page at a trading hole; read and readForward never join the eras',()=>{
 const q=(iso,n)=>Array.from({length:n},(_,i)=>({time:Date.parse(iso)+i*900000}));
 const old=q('2024-10-01T00:00:00Z',192),recent=q('2026-10-19T00:00:00Z',8);
 const last=recent.at(-1).time,c=historyRanges();
 c.put('XAUUSD|15',[...old,...recent],last+899999);
 assert.deepEqual(c.read('XAUUSD|15',last,5000),recent);
 assert.deepEqual(c.read('XAUUSD|15',recent[0].time-1,300),[],'cursor inside the hole');
 assert.deepEqual(c.read('XAUUSD|15',old.at(-1).time,5000),old);
 assert.deepEqual(c.readForward('XAUUSD|15',old[0].time,last,5000),old);
 // A newest era that does not connect to its end claims coverage only to its last bar.
 const d=historyRanges();
 d.put('XAUUSD|15',old,Date.parse('2026-10-18T23:59:59.999Z'));
 assert.deepEqual(d.read('XAUUSD|15',Date.parse('2026-10-18T23:59:59.999Z'),300),[]);
 assert.deepEqual(d.read('XAUUSD|15',old.at(-1).time,5000),old);
 // A suspect gap (Fri 2024-10-04 -> Thu 2024-10-10, 3 missing trading days) stays one page.
 const a=q('2024-10-04T00:00:00Z',4),b=q('2024-10-10T00:00:00Z',4),e=historyRanges();
 e.put('XAUUSD|15',[...a,...b],b.at(-1).time);
 assert.deepEqual(e.read('XAUUSD|15',b.at(-1).time,100),[...a,...b]);
});
test('readForward never hops across a hole made of two suspect gaps in different pages',()=>{
 // Shrunk P3.3 counterexample (fast-check seed 599486833). Page 1 ends at Wed 2001-01-03 22:05
 // but claims coverage to Thu 2001-01-04 23:35 (connected). Page 2 holds Thu 2001-01-04
 // 05:30..23:35, then Thu 2001-01-18 22:05 after 9 missing trading days (suspect, one page).
 // 2001-01-03 22:05 -> 2001-01-18 22:05 misses 10 trading days: a hole.
 const M=300000,run=(a,b)=>{const o=[];for(let t=Date.parse(a);t<=Date.parse(b);t+=M)o.push({time:t,open:1,high:1,low:1,close:1,volume:1});return o};
 const now=Date.parse('2001-01-19T08:02:30Z'),c=historyRanges({now:()=>now});
 c.put('EURUSD|5',[...run('2001-01-04T05:30Z','2001-01-04T23:35Z'),...run('2001-01-18T22:05Z','2001-01-18T22:10Z')],0,now);
 c.put('EURUSD|5',[...run('2001-01-02T03:35Z','2001-01-02T10:40Z'),...run('2001-01-03T22:05Z','2001-01-03T22:05Z')],Date.parse('2001-01-04T23:35Z'),now);
 const got=c.readForward('EURUSD|5',Date.parse('2001-01-02T10:40Z')+1,Date.parse('2001-01-18T22:05Z'),5);
 assert.deepEqual(got.map(b=>new Date(b.time).toISOString()),['2001-01-03T22:05:00.000Z']);
 // A cursor inside page 2 still reads through its suspect gap, as before.
 assert.deepEqual(c.readForward('EURUSD|5',Date.parse('2001-01-04T23:35Z'),Date.parse('2001-01-18T22:05Z'),5).map(b=>new Date(b.time).toISOString()),['2001-01-04T23:35:00.000Z','2001-01-18T22:05:00.000Z']);
 // read from the newest bar walks back through page 2 only.
 assert.equal(c.read('EURUSD|5',Date.parse('2001-01-18T22:05Z'),5).at(-1).time,Date.parse('2001-01-18T22:05Z'));
});

import {historyReader} from '../fxcm/history-reader.mjs';
import {recentCharts} from '../fxcm-feed.mjs';
test('one deep response supplies three different backward cursors, never replaces ticks or live prices',async()=>{
 const now=()=>1800000000000,step=60000;
 const list=Array.from({length:2400},(_,i)=>({time:now()-(2399-i)*step,open:1,close:2,low:1,high:2,volume:12}));
 let requests=0,snapshot;
 const remote=async p=>{
   requests++;
   if(p.op==='ticks')return {phase:'ready',quotes:[]};
   assert.equal(p.depth,requests===1?2400:300);
   return {phase:'ready',bars:list.slice(-p.depth)};
 };
 const store={read:async k=>k.endsWith('|back')?null:snapshot,save:(k,d)=>{snapshot=d}};
 const reader=historyReader(remote,{now,store});
 const feed=recentCharts(reader.page,now);
 const req={op:'bars',symbol:'XAUUSD',tf:'1'};
 let bars=(await feed.query(req)).bars;
 assert.deepEqual(bars,list.slice(-300));
 for(let i=1;i<=3;i++){
   bars=(await feed.query({...req,to:bars[0].time-1,limit:600})).bars;
   assert.deepEqual(bars,list.slice(-300-600*i,-300-600*(i-1)));
 }
 assert.equal(requests,1);
 assert.equal((await reader.preview('XAUUSD','1')).at(-1).time,now()-step);
 await feed.query({op:'ticks'});assert.equal(requests,2);
 reader.close();feed.close();
 const restored=historyReader(remote,{store,now});
 const past=await restored.page({...req,to:list[2000].time-1,want:600});
 assert.deepEqual(past.bars.slice(-600),list.slice(1400,2000));
 assert.equal(requests,2);
 await restored.page(req);assert.equal(requests,3);
 restored.close();
});
test('stale saved history is not a chart preview',async()=>{
 const reader=historyReader(async()=>({}),{now:()=>1800000,store:{read:async()=>({at:0,rows:rows(1,2,3)})}});
 assert.deepEqual(await reader.preview('X','1'),[]);
 reader.close();
});
test('small live refresh on the same minute retains the earlier part of the deep snapshot',()=>{
 const c=historyRanges();
 c.put('x',rows(10,20,30,40,50,60));
 c.put('x',[{time:40,close:7},{time:50,close:8},{time:60,close:9}]);
 assert.deepEqual(c.read('x',59,6),[...rows(10,20,30),{time:40,close:7},{time:50,close:8}]);
});

import {repairMonths} from '../fxcm/altare-months.mjs';
test('Altare corrects incomplete monthly OHLC and keeps genuine daily session gaps',()=>{
 const day=(month,n,open,close)=>({time:Date.UTC(2026,month,n,5),open,close,high:Math.max(open,close)+1,low:Math.min(open,close)-1,volume:2});
 const full=Array.from({length:31},(_,i)=>day(2,i+1,20+i,21+i));
 const d=[day(1,28,14,15),...full,day(3,1,56,60)];
 const input=[d[0],full[0],d.at(-1)];
 const m=repairMonths(input,d);
 assert.equal(m[1].open,20);assert.equal(m[1].close,51);assert.equal(m[1].low,19);assert.equal(m[1].high,52);
 assert.equal(m[2].open,56);
 assert.deepEqual(repairMonths([input[0],input[2]],d),m);
 assert.deepEqual(repairMonths(input,d.filter((_,i)=>i<10||i>23)),input);
});
