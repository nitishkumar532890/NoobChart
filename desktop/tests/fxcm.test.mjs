import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createFeed,loadHistory} from '../fxcm-feed.mjs';

test('no launch without explicit FXCM opt-in',async()=>{
 const feed=createFeed(false);
 assert.equal((await feed.query({op:'symbols'})).phase,'offline');
 feed.close();
});
test('FXCM instrument registration, last price, live bars, unsubscribe and order isolation',async()=>{
 let provider,poll,stream=[],seq=0;
 const steps=[],now=Date.now(),minute=Math.floor(now/60000)*60000;
 const doc=Object.assign(new EventTarget(),{hidden:false,querySelector:()=>null});
 const ws={feed:{registerProvider(id,p){assert.equal(id,'fxcm');provider=p}},cells:()=>[]};
 const window=Object.assign(new EventTarget(),{__NC_DESKTOP__:true,__ncActiveWorkspace:ws,
  async __ncNativeCall(channel,p){
   assert.equal(channel,'fxcm');steps.push(p.op);
   if(p.op==='symbols')return {phase:'ready',symbols:[{ticker:'EURUSD',digits:5,name:'EUR/USD'}]};
   if(p.op==='bars')return {bars:[{time:minute-60000,open:1,close:2,low:1,high:2,volume:1}]};
   if(p.op==='ticks')return {phase:'ready',ticks:stream,seq,quotes:stream.slice(-1)};
   throw Error('not read-only');
  }});
 vm.runInNewContext(readFileSync(new URL('../macos/fxcm-provider.js',import.meta.url),'utf8'),
 {window,document:doc,location:{pathname:'/chart'},setTimeout(cb){poll=cb;return 1},clearTimeout(){}});
 await poll();
 assert.equal((await provider.listSymbols())[0].ticker,'EURUSD');
 await provider.getBars('EURUSD','1',{});
 const bars=[];
 const stop=provider.subscribe('EURUSD','1',b=>bars.push(b));
 const quote=(time,bid)=>({ticker:'EURUSD',time,bid,seq:++seq});
 stream=[quote(now-900000,75)];await poll();assert.equal(bars.length,0);
 stream=[quote(now-1,3),quote(now,5)];await poll();await poll();
 assert.equal(bars.length,2);assert.equal(bars.at(-1).close,5);assert.equal(bars.at(-1).time,minute);
 stop();stream=[quote(now,6)];await poll();assert.equal(bars.length,2);
 assert.ok(steps.every(op=>['symbols','bars','ticks'].includes(op)));
});

test('short FXCM session responses page backward without duplicates or runaway retries',async()=>{
  const cursors=[];
  const data=await loadHistory(async p=>{
    cursors.push(p.to);
    return {bars:(p.to?[5,10,15]:[15]).map(time=>({time}))};
  },{op:'bars',to:0});
  assert.deepEqual(cursors,[0,14,4]);
  assert.deepEqual(data.bars.map(b=>b.time),[5,10,15]);
});

test('FXCM crypto CFD follows the broker weekend instead of the spot crypto calendar',async()=>{
  const hours=await import('../../chart/market-sessions.js');
  const sat=Date.UTC(2026,11,19,18);
  const mon=Date.UTC(2026,11,21,18);
  assert.equal(hours.computeCurrentMarketStatus('BTCUSD','fx_1700',sat),'closed');
  assert.equal(hours.computeCurrentMarketStatus('BTCUSD','fx_1700',mon),'open');
});
