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
   if(p.op==='bars')return {bars:[{time:minute,open:2,close:2,low:2,high:2,volume:1}]};
   if(p.op==='ticks')return {phase:'ready',ticks:stream,seq,quotes:stream.slice(-1)};
   throw Error('not read-only');
  }});
 vm.runInNewContext(readFileSync(new URL('../macos/fxcm-provider.js',import.meta.url),'utf8'),
 {window,Date:class extends Date {static now(){return now}},document:doc,location:{pathname:'/chart'},setTimeout(cb){poll=cb;return 1},clearTimeout(){}});
 await poll();
 assert.equal((await provider.listSymbols())[0].ticker,'EURUSD');
 await provider.getBars('EURUSD','1',{});
 const bars=[];
 const stop=provider.subscribe('EURUSD','1',b=>bars.push(b));
 const quote=(time,bid)=>({ticker:'EURUSD',time,bid,seq:++seq});
 stream=[quote(now-900000,75)];await poll();assert.equal(bars.length,0);
 stream=[quote(now-2000,99),quote(now,3),quote(now,5)];await poll();await poll();
 assert.equal(bars.length,2);assert.equal(bars.at(-1).close,5);assert.equal(bars.at(-1).time,minute);
 assert.equal(bars[0].open,2);
 assert.equal(bars[0].low,2);
 assert.equal((await provider.getBars('EURUSD','1',{limit:1})).at(-1).close,5);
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

test('FXCM strips closed-weekend phantom stubs and pages back for real Friday bars, preserving weekday dojis',async()=>{
  const {isPhantomWeekendStub}=await import('../fxcm-feed.mjs');
  const satStub={time:Date.UTC(2026,11,19,23,0),open:17791,high:17791,low:17791,close:17791,volume:0};
  const friDoji={time:Date.UTC(2026,11,18,15,0),open:17791,high:17791,low:17791,close:17791,volume:0};
  const friReal={time:Date.UTC(2026,11,18,21,30),open:17790,high:17795,low:17788,close:17791,volume:0};
  assert.equal(isPhantomWeekendStub(satStub),true);
  assert.equal(isPhantomWeekendStub(friDoji),false);
  const cursors=[];
  const res=await loadHistory(async p=>{
    cursors.push(p.to);
    if(p.to===0)return {phase:'ready',bars:[satStub]};
    return {phase:'ready',bars:[friDoji,friReal].filter(b=>b.time<=p.to)};
  },{op:'bars',symbol:'US30',tf:'15',to:0});
  assert.deepEqual(cursors,[0,satStub.time-1,friDoji.time-1]);
  assert.deepEqual(res.bars,[friDoji,friReal]);
});

test('FXCM forward replay fetch pulls back across overshoot and returns ascending bars starting at from',async()=>{
  const t0=Date.UTC(2026,11,1,0,0);
  const step=15*60000;
  const all=Array.from({length:600},(_,i)=>({time:t0+i*step,open:1,high:2,low:0.5,close:1.5,volume:1}));
  const seen=[];
  const res=await loadHistory(async p=>{
    seen.push(p.to);
    return {phase:'ready',bars:all.filter(b=>b.time<=p.to).slice(-300)};
  },{op:'bars',symbol:'EURUSD',tf:'15',to:t0+599*step},{from:t0,limit:450,anchor:'from',now:()=>t0+1000*step});
  assert.ok(seen.length>=1);
  assert.equal(res.bars[0].time,t0);
  assert.ok(res.bars.length>=260);
  for(let i=1;i<res.bars.length;i++)assert.ok(res.bars[i].time>res.bars[i-1].time);
});

test('FXCM falls back to polling forming bars when live ticks stall during open market hours',async()=>{
 let provider,poll,barCalls=0;
 const now=Date.UTC(2026,11,21,6,10,0),minute=Math.floor(now/60000)*60000;
 const doc=Object.assign(new EventTarget(),{hidden:false,querySelector:()=>null});
 const ws={feed:{registerProvider(id,p){assert.equal(id,'fxcm');provider=p}},cells:()=>[],replay:{state:{active:false}}};
 const window=Object.assign(new EventTarget(),{__NC_DESKTOP__:true,__ncActiveWorkspace:ws,
  async __ncNativeCall(channel,p){
   if(p.op==='symbols')return {phase:'ready',symbols:[{ticker:'XAUUSD',digits:2,name:'XAU/USD'}]};
   if(p.op==='bars'){
     barCalls++;
     return {phase:'ready',bars:barCalls===1
       ?[{time:minute-60000,open:3650,high:3651,low:3649,close:3650.5,volume:10}]
       :[{time:minute-60000,open:3650,high:3651,low:3649,close:3650.5,volume:10},
         {time:minute,open:3650.5,high:3653,low:3650,close:3652.25,volume:12}]};
   }
   if(p.op==='ticks')return {phase:'ready',seq:1,ticks:[],quotes:[{ticker:'XAUUSD',time:now-120000,bid:3649,seq:1}]};
   throw Error('unexpected '+p.op);
  }});
 const origNow=Date.now;Date.now=()=>now;
 try{
   vm.runInNewContext(readFileSync(new URL('../macos/fxcm-provider.js',import.meta.url),'utf8'),
     {window,document:doc,location:{pathname:'/chart'},Date,setTimeout(cb){poll=cb;return 1},clearTimeout(){}});
   await poll();
   await provider.getBars('XAUUSD','1',{});
   const bars=[];
   const stop=provider.subscribe('XAUUSD','1',b=>bars.push(b));
   await poll();
   await new Promise(r=>setImmediate(r));
   assert.equal(barCalls,2);
   assert.equal(bars.length,1);
   assert.equal(bars[0].time,minute);
   assert.equal(bars[0].close,3652.25);
   stop();
 }finally{Date.now=origNow;}
});

test('FXCM countBack > 300 pages backward seamlessly with no duplicate timestamps',async()=>{
  const base=Date.UTC(2026,11,10,0,0);
  const step=60*60000;
  const all=Array.from({length:900},(_,i)=>({time:base+i*step,open:1,high:2,low:0.5,close:1.5,volume:1}));
  const res=await loadHistory(async p=>{
    const end=p.to||Infinity;
    return {phase:'ready',bars:all.filter(b=>b.time<=end).slice(-300)};
  },{op:'bars',symbol:'EURUSD',tf:'60',to:0},{limit:600});
  assert.equal(res.bars.length,600);
  assert.equal(res.bars[0].time,all[300].time);
  assert.equal(res.bars.at(-1).time,all[899].time);
  for(let i=1;i<res.bars.length;i++)assert.ok(res.bars[i].time>res.bars[i-1].time);
});

test('minute rollover reconciles a missed closing bid and preserves an actual broker gap',async()=>{
 const now=Date.now(),minute=now-now%60000;
 const prev={time:minute-60000,open:1,close:2,high:2,low:1,volume:1};
 const timers=new Map(),healed=[],seen=[];
 let provider;
 const chart={market:{symbol:'FXCM:EURUSD',timeframe:'1'},orchestrator:{
   live:true,canHeal:()=>true,rawBars:[prev,{}],healGap:t=>healed.push(t)}};
 const window=Object.assign(new EventTarget(),{__NC_DESKTOP__:true,
  __ncActiveWorkspace:{feed:{registerProvider(_,p){provider=p}},cells:()=>[{chart}]},
  async __ncNativeCall(_,p){
   if(p.op==='symbols')return {phase:'ready',symbols:[{ticker:'EURUSD',name:'EUR/USD',digits:5}]};
   if(p.op==='ticks')return {phase:'ready',seq:1,quotes:[{ticker:'EURUSD',seq:1,bid:5,time:now}]};
  if(p.limit==='3')return {bars:[{...prev,close:3,high:3},{...prev,time:minute,open:4,high:5,low:4,close:5}]};
  return {bars:[prev]};
  }});
 vm.runInNewContext(readFileSync(new URL('../macos/fxcm-provider.js',import.meta.url),'utf8'),
 {window,document:Object.assign(new EventTarget(),{hidden:false}),location:{pathname:'/chart'},
 setTimeout(cb,ms){timers.set(ms,cb);return ms},clearTimeout(ms){timers.delete(ms)}});
 await timers.get(100)();
 await provider.getBars('EURUSD','1',{});
 provider.subscribe('EURUSD','1',b=>seen.push(b));
 await timers.get(0)();
 await new Promise(r=>setImmediate(r));
 assert.equal(seen.length,2);
 assert.equal(seen[0].time,prev.time);
 assert.equal(seen[0].close,3);
 assert.equal(seen[1].time,minute);
 assert.equal(seen[1].open,4);
 assert.equal(seen.at(-1).open,4);
 assert.deepEqual(healed,[]);
});

test('progressive history skips a stale preview and takes the complete current page',async()=>{
 let provider,poll;
 const fixture=n=>({time:n*60000,open:1,high:3,low:1,close:2,volume:5});
 const window=Object.assign(new EventTarget(),{__NC_DESKTOP__:true,
   __ncActiveWorkspace:{feed:{registerProvider(_,p){provider=p}},cells:()=>[]},
   async __ncNativeCall(_,p){
     if(p.op==='symbols')return {phase:'ready',symbols:[{ticker:'XAUUSD',name:'XAU/USD',digits:2}]};
     if(p.op==='preview')return {bars:Array.from({length:600},(_,i)=>fixture(i+1))};
     if(p.op==='bars'){
       await new Promise(r=>setImmediate(r));
       return {phase:'ready',bars:Array.from({length:300},(_,i)=>({...fixture(i+(p.to==='0'?302:2)),close:3}))};
     }
   }});
 vm.runInNewContext(readFileSync(new URL('../macos/fxcm-provider.js',import.meta.url),'utf8'),
 {window,document:Object.assign(new EventTarget(),{hidden:false}),location:{pathname:'/chart'},
 setTimeout(cb){poll=cb;return 1},clearTimeout(){}});
 await poll();
 const seen=[];
 const result=await provider.getBarsProgressive('XAUUSD','1',{limit:600},b=>seen.push(b.length));
 assert.deepEqual(seen,[300,600]);
 assert.equal(result[0].time,120000);
 assert.equal(result[300].close,3);
 assert.equal(result.at(-1).time,601*60000);
});

test('FXCM suppresses premature tick bars on first open until real history loads',async()=>{
 let provider,poll;
 const now=Date.now(),minute=Math.floor(now/60000)*60000;
 const window=Object.assign(new EventTarget(),{__NC_DESKTOP__:true,
   __ncActiveWorkspace:{feed:{registerProvider(_,p){provider=p}},cells:()=>[]},
   async __ncNativeCall(_,p){
     if(p.op==='symbols')return {phase:'ready',symbols:[{ticker:'ZINCSPOT',name:'ZINC/SPOT',digits:2}]};
     if(p.op==='ticks')return {phase:'ready',seq:1,ticks:[{ticker:'ZINCSPOT',time:now,bid:3565,seq:1}],quotes:[{ticker:'ZINCSPOT',time:now,bid:3565,seq:1}]};
     if(p.op==='bars')return {phase:'ready',bars:[{time:minute-60000,open:3558,high:3560,low:3557,close:3559,volume:1},{time:minute,open:3559,high:3561,low:3558.5,close:3560,volume:1}]};
   }});
 vm.runInNewContext(readFileSync(new URL('../macos/fxcm-provider.js',import.meta.url),'utf8'),
   {window,document:Object.assign(new EventTarget(),{hidden:false}),location:{pathname:'/chart'},
   setTimeout(cb,ms){if(ms!==1800&&ms!==400&&ms!==150)poll=cb;return 1},clearTimeout(){}});
 await poll();
 const emitted=[];
 const stop=provider.subscribe('ZINCSPOT','1',b=>emitted.push(b));
 await poll();
 assert.equal(emitted.length,0);
 await provider.getBars('ZINCSPOT','1',{});
 await poll();
 assert.equal(emitted.length,1);
 assert.equal(emitted[0].open,3559);
 assert.equal(emitted[0].high,3565);
 assert.equal(emitted[0].close,3565);
 stop();
});

test('FXCM removes Demo label, fixes missing Nov 2026 month bar, prevents 1M/1W/1D stub rollover, and computes watchlist Chg%',async()=>{
  let provider,poll,dCalls=0,mCalls=0;
  const timers=new Map(),merges=[];
  const oct=Date.UTC(2026,8,30,21,0),nov1=Date.UTC(2026,10,1,22,0),nov29=Date.UTC(2026,10,29,22,0),dec=Date.UTC(2026,10,30,22,0);
  const now=Date.UTC(2026,11,21,8,15,0);
  const src=readFileSync(new URL('../macos/fxcm-provider.js',import.meta.url),'utf8');
  assert.equal(/['"·]\s*FXCM Demo|FXCM Demo\s*['"·]/i.test(src),false);
  const ctrl={visible:true,state:{sections:[{items:[{symbol:'FXCM:XAUUSD'}]}]},_mergeQuotePrice:(...a)=>merges.push(a),scheduleStreamEmit(){},emit(){}};
  const avatar={dataset:{},style:{cssText:''},innerHTML:'',textContent:'',getAttribute(){return this.style.cssText}};
  const metaEl={textContent:'FXCM Demo · 1M'};
  const cell={querySelector:s=>s==='.vela-sl-avatar'?avatar:s==='.vela-sl-meta'?metaEl:null};
  const chart={market:{symbol:'FXCM:XAUUSD',timeframe:'M'},renderer:{wrapper:{closest:()=>cell}}};
  const window=Object.assign(new EventTarget(),{__NC_DESKTOP__:true,__ncWatchlistCtrl:ctrl,
    __ncActiveWorkspace:{feed:{registerProvider(_,p){provider=p}},cells:()=>[{chart}]},
    async __ncNativeCall(_,p){
      if(p.op==='symbols')return {phase:'ready',symbols:[{ticker:'XAUUSD',name:'XAU/USD',digits:2}]};
      if(p.op==='ticks')return {phase:'ready',seq:1,ticks:[{ticker:'XAUUSD',time:now,bid:3644.76,seq:1}],quotes:[{ticker:'XAUUSD',time:now,bid:3644.76,seq:1}]};
      if(p.op==='bars'||p.op==='warm'){
        if(p.tf==='M'){
          mCalls++;
          return {phase:'ready',bars:[
            {time:oct,open:4156.81,high:4225.52,low:3870.03,close:3872.86,volume:100},
            {time:dec,open:3627.38,high:3854.22,low:3570.69,close:3646.96,volume:50},
          ]};
        }
        if(p.tf==='D'){
          dCalls++;
          return {phase:'ready',bars:[
            {time:Date.UTC(2026,9,29,21,0),open:4020.88,high:4030,low:3870,close:3872.86,volume:10},
            {time:nov1,open:3872.86,high:4148.51,low:3850,close:3946.27,volume:10},
            ...Array.from({length:27},(_,i)=>nov1+(i+1)*86400000).filter(t=>new Date(t).getUTCDay()<5)
              .map(time=>({time,open:3800,high:3900,low:3700,close:3801,volume:5})),
            {time:nov29,open:3652.86,high:3660,low:3426.21,close:3627.38,volume:10},
            {time:dec,open:3627.38,high:3854.22,low:3570.69,close:3655.78,volume:10},
            {time:Date.UTC(2026,11,20,22,0),open:3655.78,high:3660,low:3640,close:3644.76,volume:10},
          ]};
        }
        if(p.tf==='W'){
          return {phase:'ready',bars:[{time:Date.UTC(2026,11,19,22,0),open:3655.78,high:3660,low:3640,close:3644.76,volume:10}]};
        }
      }
      return {phase:'ready',bars:[]};
    }});
  const origNow=Date.now;Date.now=()=>now;
  try{
    vm.runInNewContext(src,{window,document:Object.assign(new EventTarget(),{hidden:false}),location:{pathname:'/chart'},Date,Intl,
      setTimeout(cb,ms){timers.set(ms,cb);if(ms===100||ms===0||ms===2500)poll=cb;return ms},clearTimeout(){}});
    await timers.get(100)();
    assert.equal(avatar.dataset.fxcmBadge,'XAUUSD');
    assert.ok(avatar.innerHTML.includes('<svg'));
    assert.equal(metaEl.textContent,'FXCM · 1M');
    const mBars=await provider.getBars('XAUUSD','M',{});
    assert.equal(mBars.length,3);
    assert.equal(mBars[1].time,nov1);
    assert.equal(mBars[1].open,3872.86);
    assert.equal(mBars[1].high,4148.51);
    assert.equal(mBars[1].low,3426.21);
    assert.equal(mBars[1].close,3627.38);
    await provider.getBars('XAUUSD','M',{});
    assert.equal(mCalls,1);
    const mTicks=[];
    provider.subscribe('XAUUSD','M',b=>mTicks.push(b));
    await poll();
    assert.equal(mTicks.length,1);
    assert.equal(mTicks[0].time,dec);
    assert.equal(mTicks[0].open,3627.38);
    assert.equal(mTicks[0].close,3644.76);
    const lastMerge=merges.at(-1);
    assert.equal(lastMerge[0],'FXCM:XAUUSD');
    assert.ok(Math.abs(lastMerge[2]-((3644.76-3655.78)/3655.78*100))<0.001);
    assert.equal(lastMerge[3],3655.78);
    assert.equal(dCalls,1);
    const wBars=await provider.getBars('XAUUSD','W',{});
    assert.equal(wBars[0].time,Date.UTC(2026,11,19,22,0));
    const info=await provider.getSymbolInfo('XAUUSD');
    assert.equal(info.description,'XAU/USD · FXCM');
  }finally{Date.now=origNow;}
});

test('FXCM exposes only the single Altare FXCM backend (no FXCM 2 or FXCM 3)',async()=>{
  const providers=new Map(),seenCalls=[];
  const timers=new Map();
  const ctrl={visible:false,state:{sections:[]},csvItems:[],emit(){}};
  const window=Object.assign(new EventTarget(),{__NC_DESKTOP__:true,__ncWatchlistCtrl:ctrl,
    __ncActiveWorkspace:{feed:{registerProvider(id,p){providers.set(id,p)}},cells:()=>[]},
    async __ncNativeCall(_,p){
      seenCalls.push(p);
      if(p.op==='symbols'){
        return {phase:'ready',symbols:[{ticker:'XAUUSD',name:'XAU/USD',digits:2}],
          backends:[{id:'fxcm',label:'FXCM',source:'Altare Amsterdam',phase:'ready'}]};
      }
      if(p.op==='bars')return {phase:'ready',bars:[{time:Date.UTC(2026,11,21,8,0),open:3640,high:3645,low:3639,close:3644,volume:5}]};
      return {phase:'ready',seq:1,ticks:[],quotes:[]};
    }});
  const src=readFileSync(new URL('../macos/fxcm-provider.js',import.meta.url),'utf8');
  assert.equal(/fxcm2|fxcm3|FXCM 1|FXCM 2|FXCM 3/i.test(src),false);
  vm.runInNewContext(src,
    {window,document:Object.assign(new EventTarget(),{hidden:false}),location:{pathname:'/chart'},Date,Intl,
      setTimeout(cb,ms){timers.set(ms,cb);return ms},clearTimeout(){}});
  await timers.get(100)();
  assert.deepEqual([...providers.keys()],['fxcm']);
  assert.equal(providers.get('fxcm').info().name,'FXCM');
  assert.equal((await providers.get('fxcm').getSymbolInfo('XAUUSD')).description,'XAU/USD · FXCM');
  assert.ok(ctrl.csvItems.some(x=>x.symbol==='FXCM:XAUUSD'&&x.tag==='FXCM'));
  assert.ok(ctrl.csvItems.every(x=>!/FXCM[123]/.test(x.tag)));
  await providers.get('fxcm').getBars('XAUUSD','1',{});
  assert.ok(seenCalls.every(c=>!c.backend));
});

test('FXCM keeps live candles ticking after 1m→5m→1m CachingDataFeed from-tail load and recovers missing liveReady',async()=>{
  let provider,poll,seq=10;
  const now=Date.now(),minute=Math.floor(now/60000)*60000;
  const bar0={time:minute-60000,open:3640,high:3641,low:3639,close:3640.5,volume:1};
  const bar1={time:minute,open:3640.5,high:3641.2,low:3640.1,close:3640.8,volume:1};
  const window=Object.assign(new EventTarget(),{__NC_DESKTOP__:true,
    __ncActiveWorkspace:{feed:{registerProvider(_,p){provider=p}},cells:()=>[]},
    async __ncNativeCall(_,p){
      if(p.op==='symbols')return {phase:'ready',symbols:[{ticker:'XAUUSD',name:'XAU/USD',digits:2}]};
      if(p.op==='bars')return {phase:'ready',bars:p.from?[bar1]:[bar0,bar1]};
      if(p.op==='ticks'){seq++;return {phase:'ready',seq,ticks:[{ticker:'XAUUSD',time:now,bid:3640.8+(seq-10)*0.2,seq}],quotes:[{ticker:'XAUUSD',time:now,bid:3640.8+(seq-10)*0.2,seq}]};}
    }});
  vm.runInNewContext(readFileSync(new URL('../macos/fxcm-provider.js',import.meta.url),'utf8'),
    {window,document:Object.assign(new EventTarget(),{hidden:false}),location:{pathname:'/chart'},Date,Intl,
      setTimeout(cb,ms){if(ms!==1800&&ms!==1200)poll=cb;return 1},clearTimeout(){}});
  await poll();
  // Step 1: load 1m and unsubscribe (simulating 1m -> 5m switch).
  await provider.getBars('XAUUSD','1',{});
  const stop1=provider.subscribe('XAUUSD','1',()=>{});
  stop1();
  // Step 2: simulate Vela CachingDataFeed returning to 1m with { from: lastCached.time }.
  const emitted=[];
  await provider.getBars('XAUUSD','1',{from:bar1.time});
  const stop2=provider.subscribe('XAUUSD','1',b=>emitted.push(b));
  await poll();
  assert.equal(emitted.length,1);
  assert.equal(emitted[0].time,minute);
  assert.equal(emitted[0].close,3641);
  stop2();
  // Step 3: even if subscribe runs with NO prior getBars (e.g. preview-only / failed fetch),
  // maybePollStalledBars self-seeds liveReady + heads after 1.5s so candles never stay frozen.
  const origNow=Date.now;let fakeNow=origNow();Date.now=()=>fakeNow;
  const recovered=[];
  const stop3=provider.subscribe('XAUUSD','1',b=>recovered.push(b));
  await poll();
  assert.equal(recovered.length,0);
  fakeNow+=2000;
  await poll();
  await new Promise(r=>setImmediate(r));
  Date.now=origNow;
  assert.ok(recovered.length>=1);
  stop3();
});

test('continuous FXCM M1 publishes on first bid while history is pending and corrects both candles',async()=>{
 const next=Date.UTC(2026,11,21,11,45), prev={time:next-60000,open:2,high:3,low:2,close:3,volume:9};
 let now=next-300,seq=0,provider,finish,poll;
 const timers=new Map(), seen=[];
 const o={live:true,canHeal:()=>true,rawBars:[prev],setBarSeries(bars){this.rawBars=bars}};
 const chart={market:{symbol:'FXCM:XAUUSD',timeframe:'1'},orchestrator:o};
 const window=Object.assign(new EventTarget(),{__NC_DESKTOP__:true,
  __ncActiveWorkspace:{cells:()=>[{chart}],feed:{registerProvider(_,p){provider=p}}},
  async __ncNativeCall(_,p){
    if(p.op==='symbols')return {phase:'ready',symbols:[{ticker:'XAUUSD',name:'XAU/USD',digits:2}]};
    if(p.op==='ticks')return {phase:'ready',seq:++seq,quotes:[{ticker:'XAUUSD',seq,bid:seq+2,time:now}]};
    if(p.limit==='3')return new Promise(resolve=>{finish=resolve});
    return {bars:[prev]};
  }});
 vm.runInNewContext(readFileSync(new URL('../macos/fxcm-provider.js',import.meta.url),'utf8'),
 {window,Date:class extends Date{static now(){return now}},document:Object.assign(new EventTarget(),{hidden:false}),
  location:{pathname:'/chart'},setTimeout(cb,ms){timers.set(ms,cb);if(cb.name==='poll')poll=cb;return ms},clearTimeout(id){timers.delete(id)}});
 await timers.get(100)();
 await provider.getBars('XAUUSD','1',{});
 provider.subscribe('XAUUSD','1',b=>{
   seen.push(b);
   if(o.rawBars.at(-1).time===b.time)o.rawBars[o.rawBars.length-1]=b;else o.rawBars.push(b);
 });
 await timers.get(0)();
 now=next+20;await poll();
 assert.equal(seen.length,2);
 assert.equal(seen[1].time,next);assert.equal(seen[1].open,3);assert.equal(seen[1].close,4);
 const confirmation=timers.get(50)();
 now+=100;await poll();
 assert.equal(seen.at(-1).close,5);
 finish({bars:[{...prev,close:3.4,high:3.4},{time:next,open:3.5,low:3.5,high:4,close:4,volume:2}]});
 await confirmation;
 assert.equal(o.rawBars.length,2);assert.equal(o.rawBars[0].close,3.4);
 assert.deepEqual({...o.rawBars[1]},{time:next,open:3.5,high:5,low:3.5,close:5,volume:2});
});

test('FXCM custom timeframes (50m, 287m, 3h, 6h, 2D, 2W, 3M) aggregate cleanly with live ticks, rollover, replay, and reject sub-minute',async()=>{
 let provider,poll,seq=0,now=Date.UTC(2026,11,21,10,0,0);
 const calls=[],timers=new Map();
 // Build deterministic 1m/5m/60m/D/W/M bars across a 17:00 NY trading session (22:00 UTC in winter).
 const sessStart=Date.UTC(2026,11,20,22,0,0);
 const mkSeries=(start,stepMs,count,base=3600)=>Array.from({length:count},(_,i)=>({
  time:start+i*stepMs,open:base+i,high:base+i+2,low:base+i-1,close:base+i+0.5,volume:10
 }));
 const m5=mkSeries(sessStart,5*60000,150,3600);
 const m1=mkSeries(Date.UTC(2026,11,20,22,0,0),60000,720,3600); // covers 2.5 buckets of 287m across 720 1m bars
 const h1=mkSeries(sessStart,60*60000,24,3600);
 const d1=mkSeries(sessStart-10*86400000,86400000,12,3600);
 const w1=mkSeries(sessStart-12*604800000,604800000,12,3600);
 const mo1=Array.from({length:12},(_,i)=>({time:Date.UTC(2026,i,1),open:3000+i*10,high:3020+i*10,low:2990+i*10,close:3010+i*10,volume:100}));
 let tickList=[],lastQuote=null;
 const window=Object.assign(new EventTarget(),{__NC_DESKTOP__:true,
  __ncActiveWorkspace:{cells:()=>[],feed:{registerProvider(_,p){provider=p}}},
  async __ncNativeCall(_,p){
   calls.push(p);
   if(p.op==='symbols')return {phase:'ready',symbols:[{ticker:'XAUUSD',name:'XAU/USD',digits:2},{ticker:'AAPL.US',name:'Apple',digits:2}]};
   if(p.op==='ticks')return {phase:'ready',seq,ticks:tickList,quotes:lastQuote?[lastQuote]:[]};
   if(p.op==='bars'){
    assert.ok(['1','2','3','5','15','30','60','120','240','D','W','M'].includes(p.tf),'never send custom tf '+p.tf+' to Altare');
    const src=p.tf==='5'?m5:p.tf==='1'?m1:p.tf==='60'?h1:p.tf==='D'?d1:p.tf==='W'?w1:p.tf==='M'?mo1:[];
    const to=Number(p.to)||0,from=Number(p.from)||0,lim=Number(p.limit)||300;
    let out=src;
    if(to>0)out=out.filter(b=>b.time<=to);
    if(from>0&&p.anchor==='from')return {phase:'ready',bars:out.filter(b=>b.time>=from).slice(0,lim)};
    if(from>0)out=out.filter(b=>b.time>=from);
    return {phase:'ready',bars:out.slice(-lim)};
   }
   return {phase:'ready',bars:[]};
  }});
 vm.runInNewContext(readFileSync(new URL('../macos/fxcm-provider.js',import.meta.url),'utf8'),
  {window,Date:class extends Date{static now(){return now}},document:Object.assign(new EventTarget(),{hidden:false}),
   location:{pathname:'/chart'},Intl,setTimeout(cb,ms){timers.set(ms,cb);return ms},clearTimeout(){}});
 await timers.get(100)();

 // Sub-minute rejected cleanly (no fake bars).
 assert.equal((await provider.getBars('XAUUSD','1S',{limit:10})).length,0);
 assert.equal((await provider.getBars('XAUUSD','15S',{limit:10})).length,0);

 // 50m picks 5m base TF (ratio 10) and aggregates exact OHLCV.
 const b50=await provider.getBars('XAUUSD','50m',{limit:10});
 assert.ok(calls.some(c=>c.op==='bars'&&c.tf==='5'));
 assert.equal(calls.some(c=>c.tf==='50'),false);
 assert.equal(b50.length,10);
 // Check bar spans exactly 50 minutes and volume sums 10 x 10 = 100.
 assert.equal(b50[1].time-b50[0].time,50*60000);
 assert.equal(b50[5].volume,100);
 assert.equal(b50[5].high-b50[5].open,11); // 10 bars incrementing by +1, last bar high = open+9+2

 // Forward replay (anchor:'from') on 50m returns ascending aggregated bars starting at from.
 const replay50=await provider.getBars('XAUUSD','50',{from:sessStart+50*60000,limit:3,anchor:'from'});
 assert.equal(replay50.length,3);
 assert.equal(replay50[0].time,sessStart+50*60000);
 assert.equal(replay50[2].time-replay50[0].time,100*60000);

 // 287m (prime!) picks 1m base TF, streams via getBarsProgressive, drops partial seam bar, and ticks live.
 const batches=[];
 const p287=await provider.getBarsProgressive('XAUUSD','287',{limit:20},b=>batches.push(b));
 assert.ok(batches.length>=1);
 assert.ok(calls.some(c=>c.op==='bars'&&c.tf==='1'));
 assert.equal(calls.some(c=>c.tf==='287'),false);
 assert.equal(p287.length,3); // 720 1m bars -> 2 full 287m (574m) + 1 forming (146m)
 assert.equal(p287[0].time,sessStart);
 assert.equal(p287[1].time,sessStart+287*60000);
 assert.equal(p287[2].time,sessStart+574*60000);
 assert.equal(p287[0].volume,2870);

 // Live tick inside current 287m bucket updates forming bar; rollover into next 287m bucket opens cleanly & reconciles via tf='1'.
 const seen=[];
 now=sessStart+719*60000+30000;
 provider.subscribe('XAUUSD','287',b=>seen.push(b));
 seq=1;lastQuote={ticker:'XAUUSD',time:now,bid:4999.5,seq};tickList=[lastQuote];
 await timers.get(0)();
 assert.equal(seen.length,1);
 assert.equal(seen[0].time,sessStart+574*60000);
 assert.equal(seen[0].close,4999.5);
 now=sessStart+861*60000+5000; // 3 * 287 = 861m -> next 287m candle!
 seq=2;lastQuote={ticker:'XAUUSD',time:now,bid:5005,seq};tickList=[lastQuote];
 await timers.get(100)();
 assert.equal(seen.length,2);
 assert.equal(seen[1].time,sessStart+861*60000);
 assert.equal(seen[1].open,4999.5);
 assert.equal(seen[1].close,5005);
 assert.equal(calls.some(c=>c.tf==='287'),false);

 // 3h (180), 6h (360) use 60m; 2D (2880) uses D; 2W uses W; 3M uses M.
 calls.length=0;
 await provider.getBars('XAUUSD','3h',{limit:4});
 assert.ok(calls.some(c=>c.op==='bars'&&c.tf==='60'));
 calls.length=0;
 await provider.getBars('XAUUSD','2D',{limit:3});
 assert.ok(calls.some(c=>c.op==='bars'&&c.tf==='D'));
 calls.length=0;
 await provider.getBars('XAUUSD','2W',{limit:3});
 assert.ok(calls.some(c=>c.op==='bars'&&c.tf==='W'));
 calls.length=0;
 const q3=await provider.getBars('XAUUSD','3M',{limit:4});
 assert.ok(calls.some(c=>c.op==='bars'&&c.tf==='M'));
 assert.equal(q3.length,4);
 // 90m on US equity uses 30m (09:30 NY open), never 60m.
 calls.length=0;
 await provider.getBars('AAPL.US','90m',{limit:2});
 assert.ok(calls.some(c=>c.op==='bars'&&c.tf==='30'));
});

test('FXCM replay crosses a weekend even when all early probes repeat Friday prices',async()=>{
  const step=60000, fri=Date.UTC(2026,11,18,21,59), mon=Date.UTC(2026,11,20,23);
  const rows=[fri,...Array.from({length:1800},(_,i)=>mon+i*step)]
    .map(time=>({time,open:1,high:3,low:1,close:2,volume:1}));
  let calls=0;
  const result=await loadHistory(async p=>{
    calls++;
    return {phase:'ready',bars:rows.filter(b=>b.time<=p.to).slice(-300)};
  },{op:'bars',symbol:'XAUUSD',tf:'1',to:mon+1800*step},
    {from:fri+1,limit:900,anchor:'from',now:()=>mon+1800*step});
  assert.equal(result.bars[0].time,mon);
  assert.ok(calls<=10 && result.bars.length>=300);
  result.bars.forEach((b,i)=>assert.equal(b.time,mon+i*step));
});

test('FXCM strips corrupted Saturday USOIL 45.98 spike bar and keeps polling live in background tabs',async()=>{
  const fri=Date.UTC(2026,11,18,19,35);
  const satSpike=Date.UTC(2026,11,19,22,0); // Exact corrupted USOIL bar from Altare Demo
  const mon=Date.UTC(2026,11,21,10,0);
  let now=mon+60000+7000, seq=0, provider, poll, pollCalls=0, lastBarCall=0;
  const timers=new Map(), seen=[];
  const chart={market:{symbol:'FXCM:USOIL',timeframe:'1'},orchestrator:{live:true,canHeal:()=>true,rawBars:[],setBarSeries(b){this.rawBars=b}}};
  const doc=Object.assign(new EventTarget(),{hidden:false});
  const window=Object.assign(new EventTarget(),{__NC_DESKTOP__:true,
    __ncActiveWorkspace:{cells:()=>[chart].map(c=>({chart:c})),feed:{registerProvider(_,p){provider=p}}},
    async __ncNativeCall(_,p){
      if(p.op==='symbols')return {phase:'ready',symbols:[{ticker:'USOIL',name:'USOIL',digits:3}]};
      if(p.op==='bars'){
        lastBarCall++;
        // The real Friday and Monday bars are official PriceHistoryAPI bars (volume > 0); only the
        // corrupted Saturday spike has volume 0. A volume-0 closed bar would be re-requested by the
        // settle queue, which is not what this test counts.
        return {phase:'ready',bars:[
          {time:fri,open:81.185,high:81.231,low:81.169,close:81.21,volume:14},
          {time:satSpike,open:45.98,high:81.85,low:45.98,close:81.85,volume:0},
          {time:mon,open:81.21,high:81.30,low:81.18,close:81.25,volume:9},
        ]};
      }
      if(p.op==='ticks'){
        pollCalls++;
        return {phase:'ready',seq:++seq,quotes:[{ticker:'USOIL',seq,bid:81.40+seq*0.01,time:now-7000}]};
      }
      return {phase:'ready',bars:[]};
    }});
  let lastTimer=null, lastDelay=0;
  vm.runInNewContext(readFileSync(new URL('../macos/fxcm-provider.js',import.meta.url),'utf8'),
    {window,Date:class extends Date{static now(){return now}},document:doc,
     location:{pathname:'/chart'},setTimeout(cb,ms){timers.set(ms,cb);if(cb.name==='poll')poll=cb;lastTimer=cb;lastDelay=ms;return ms},clearTimeout(id){timers.delete(id)}});
  await timers.get(100)();
  const got=await provider.getBars('USOIL','1',{});
  assert.deepEqual([...got.map(b=>b.time)],[fri,mon]); // Saturday 45.98 spike stripped!
  assert.equal(got.some(b=>b.low<50),false);

  // Subscribe, receive a tick inside `mon`, then verify a 7s-aged tick at `mon+60000`
  // still rolls over continuously (no 2s confirmRollover stall).
  now=mon+59500;
  provider.subscribe('USOIL','1',b=>seen.push(b));
  await timers.get(0)();
  const barsBeforeRoll=lastBarCall;
  now=mon+60000+7000;
  await poll();
  assert.ok(seen.length>=2);
  assert.equal(seen.at(-1).time,mon+60000);
  assert.equal(lastBarCall,barsBeforeRoll); // No blocking confirmRollover round-trip!

  // Switch tab to hidden -> background tab MUST keep polling ticks (jittered around 900ms)!
  doc.hidden=true;
  const pollsBeforeHidden=pollCalls;
  now+=5000;
  const bgPoll=lastTimer;
  assert.ok(bgPoll);
  await bgPoll();
  assert.equal(pollCalls,pollsBeforeHidden+1);
  assert.ok(lastDelay>=720&&lastDelay<=1080,'hidden subscribed tab schedules jittered ~900ms background poll');
});

test('FXCM rescues Altare burst n=0 drops, strips D/W 45.98 & flat 2016 stubs (NAS100 4338.9), and backfills stalled candles',async()=>{
  // 1. Burst n=0 drop on to=0 retries with nudged `to` and returns full series.
  const now=Date.UTC(2026,11,22,8,45,0);
  const realNas=[
    {time:now-120000,open:27630,high:27640,low:27625,close:27635,volume:0},
    {time:now-60000,open:27635,high:27642,low:27631,close:27636,volume:0},
  ];
  const seenTo=[];
  const burstRes=await loadHistory(async p=>{
    seenTo.push(p.to);
    return p.to===0?{phase:'ready',bars:[]}:{phase:'ready',bars:realNas};
  },{op:'bars',symbol:'NAS100',tf:'1',to:0},{limit:300,now:()=>now,quotePrice:()=>27636});
  assert.equal(seenTo[0],0);
  assert.ok(seenTo[1]>0);
  assert.equal(burstRes.bars.length,2);
  assert.equal(burstRes.bars.at(-1).close,27636);

  // 2. Corrupted 1-bar 2016 stub (NAS100 4338.9) vs live quote 27636 is rejected & rescued via nudged `to`.
  const badStub={time:Date.UTC(2026,11,21,23,0),open:4338.9,high:4338.9,low:4338.9,close:4338.9,volume:0};
  const rescued=await loadHistory(async p=>
    p.to===0?{phase:'ready',bars:[badStub]}:{phase:'ready',bars:realNas},
    {op:'bars',symbol:'NAS100',tf:'1',to:0},{limit:300,now:()=>now,quotePrice:()=>27636});
  assert.equal(rescued.bars.length,2);
  assert.equal(rescued.bars.some(b=>b.close<10000),false);

  // 3. Even WITHOUT a live quote, a flat 2016 stub (4338.9) is NOT stitched onto real history (27636).
  const noQuoteHist=Array.from({length:10},(_,i)=>({
    time:badStub.time-(11-i)*60000,open:27630+i,high:27640+i,low:27625+i,close:27635+i,volume:0
  }));
  const noQuoteRes=await loadHistory(async p=>
    p.to===0?{phase:'ready',bars:[badStub]}:{phase:'ready',bars:noQuoteHist},
    {op:'bars',symbol:'NAS100',tf:'1',to:0},{limit:300,now:()=>now});
  assert.equal(noQuoteRes.bars.some(b=>b.close<10000),false);
  assert.equal(noQuoteRes.bars.length,10);

  // 4. USOIL D & W corrupted 12-19T22:00 45.98->81.85 spike is stripped (genuine Dec 2025 $55 untouched).
  const dBars=[
    {time:Date.UTC(2025,11,15,22,0),open:56.66,high:56.67,low:54.96,close:55.17,volume:0},
    {time:Date.UTC(2026,11,17,22,0),open:81.18,high:82.11,low:80.30,close:81.68,volume:0},
    {time:Date.UTC(2026,11,19,22,0),open:45.98,high:81.85,low:45.98,close:81.85,volume:0},
    {time:Date.UTC(2026,11,21,22,0),open:81.85,high:82.58,low:81.16,close:82.36,volume:0},
  ];
  const dRes=await loadHistory(async()=>({phase:'ready',bars:dBars}),
    {op:'bars',symbol:'USOIL',tf:'D',to:0},{limit:300,now:()=>now});
  assert.equal(dRes.bars.length,3);
  assert.equal(dRes.bars.some(b=>b.open===45.98),false);
  assert.equal(dRes.bars[0].low,54.96); // Genuine Dec 2025 price preserved!

  // 5. confirmRollover backfills missed intermediate candles after a tick stall (never drops candles).
  const t0=Date.UTC(2026,11,22,8,30,0);
  let curNow=t0+5*60000+2000, seq=0, provider;
  const timers=new Map(), emitted=[];
  const window=Object.assign(new EventTarget(),{__NC_DESKTOP__:true,
    __ncActiveWorkspace:{cells:()=>[],feed:{registerProvider(_,p){provider=p}}},
    async __ncNativeCall(_,p){
      if(p.op==='symbols')return {phase:'ready',symbols:[{ticker:'EURUSD',name:'EUR/USD',digits:5}]};
      if(p.op==='ticks')return {phase:'ready',seq:++seq,quotes:[{ticker:'EURUSD',seq,bid:1.0705,time:curNow}]};
      if(p.op==='bars'){
        if(Number(p.limit)>=6&&Number(p.limit)<100){
          return {phase:'ready',bars:[0,1,2,3,4,5].map(i=>({
            time:t0+i*60000,open:1.07+i*0.0001,high:1.0708,low:1.0699,close:1.0701+i*0.0001,volume:0
          }))};
        }
        return {phase:'ready',bars:[{time:t0,open:1.07,high:1.0702,low:1.0699,close:1.0701,volume:0}]};
      }
      return {phase:'ready',bars:[]};
    }});
  vm.runInNewContext(readFileSync(new URL('../macos/fxcm-provider.js',import.meta.url),'utf8'),
    {window,Date:class extends Date{static now(){return curNow}},document:Object.assign(new EventTarget(),{hidden:false}),
     location:{pathname:'/chart'},setTimeout(cb,ms){timers.set(ms,cb);return ms},clearTimeout(id){timers.delete(id)}});
  await timers.get(100)();
  await provider.getBars('EURUSD','1',{});
  provider.subscribe('EURUSD','1',b=>emitted.push(b));
  await timers.get(0)();
  await new Promise(r=>setImmediate(r));
  // Closed bar t0 (corrected high) + all 5 missed bars (t0+1m .. t0+5m) must be emitted in ascending order!
  assert.deepEqual(emitted.map(b=>b.time),[0,1,2,3,4,5].map(i=>t0+i*60000));
});
