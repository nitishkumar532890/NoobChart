import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function setup(file) {
  const window = Object.assign(new EventTarget(), { __NC_DESKTOP__: {} });
  const document = Object.assign(new EventTarget(), { hidden: false });
  let seq = 0;
  const frames = new Map(), timers = new Map();
  vm.runInNewContext(readFileSync(new URL('../macos/'+file,import.meta.url),'utf8'), {
    window, document, Date:class extends Date {static now(){return window.clock?.()??Date.now()}}, location:{pathname:'/chart'}, performance:{now:()=>window.frameTime??performance.now()},
    requestAnimationFrame(fn){frames.set(++seq,fn);return seq;},
    cancelAnimationFrame(id){frames.delete(id);},
    setTimeout(fn){timers.set(++seq,fn);return seq;},
    clearTimeout(id){timers.delete(id);}
  });
  function drain(queue) {
    const copy = [...queue.values()];
    queue.clear();
    for(const fn of copy) fn();
  }
  return {window, document, frame:()=>drain(frames), timer:()=>drain(timers)};
}

function chartFixture() {
  const env = setup('chart-runtime.js');
  const {window,document} = env;
  const expected = {barSpacing:12.125,rightOffset:-400.5};
  let view = expected, indicators = 0, heals = 0;
  const r = {
    bars: Array(800), input:{el:new EventTarget()},
    coords: {getViewport:()=>view,width:1000},
    setBars(bars){this.bars=bars;view={barSpacing:10,rightOffset:10};},
    applyViewport(v){view={...v,rightOffset:Math.max(100-this.bars.length,v.rightOffset)};}
  };
  const o = {
    live:true,rawBars:[{time:Date.now()-62000}], lastHealAt:0,generation:1,barCause:'tick',
    startLive(){this.onVisible=()=>{heals++;};document.addEventListener('visibilitychange',this.onVisible);},
    stopLive(){document.removeEventListener('visibilitychange',this.onVisible);},
    barIntervalMs:()=>60000,canHeal:()=>true,healGap(){heals++;},
    notifySessionsBars(){indicators++;}
  };
  o.startLive();
  const c={renderer:r,market:{symbol:'A',timeframe:'1'},orchestrator:o,
    setMarket(next){Object.assign(this.market,next);r.setBars([]);}};
  window.__ncActiveWorkspace={cells:()=>[{chart:c}]};
  window.dispatchEvent(new Event('noobchart:workspace-mounted'));
  return {...env,c,o,r,expected,counts:()=>[indicators,heals],
    hide(hidden){document.hidden=hidden;document.dispatchEvent(new Event('visibilitychange'));}};
}
test('rapid A → B → C and short preview keep fractional spacing and offset',()=>{
  const {c,r,expected}=chartFixture();
  c.setMarket({symbol:'B'});c.setMarket({symbol:'C'});
  assert.ok(c.market.bars>500);
  r.setBars(Array(350));assert.equal(r.coords.getViewport().rightOffset,-250);
  r.setBars(Array(900));assert.deepEqual(r.coords.getViewport(),expected);
});
test('manual input cancels deferred restoration, replay opts out, and timeframe switch preserves zoom and scroll',()=>{
  const {c,r}=chartFixture();
  c.setMarket({symbol:'B'});r.setBars(Array(100));r.input.el.dispatchEvent(new Event('wheel'));
  r.setBars(Array(900));assert.equal(r.coords.getViewport().rightOffset,10);
  // TradingView parity: switching TF (e.g. 3m -> 1m) keeps exact zoom (barSpacing) & scroll (rightOffset).
  r.applyViewport({barSpacing:20,rightOffset:-55});
  c.setMarket({symbol:'C',timeframe:'5'});r.setBars(Array(900));
  assert.deepEqual(r.coords.getViewport(),{barSpacing:20,rightOffset:-55});
  // Replay still opts out of deferred restoration.
  r.applyViewport({barSpacing:21,rightOffset:-65});
  c.replay={state:{active:true}};c.setMarket({symbol:'D'});r.setBars(Array(900));assert.equal(r.coords.getViewport().rightOffset,10);
});

test('TF switch skips reframeKeepZoom, passes preserveView:true, and keeps manualScale live for vertical pan',()=>{
  const env=setup('chart-runtime.js');
  const {window}=env;
  const makeBars=(base,amp,n=400)=>Array.from({length:n},(_,i)=>({time:1700000000000+i*60000,open:base,high:base+amp,low:base-amp,close:base+amp*0.3,volume:10}));
  let view={barSpacing:14,rightOffset:-35};
  let reframeCalls=0;
  const preserveFlags=[];
  let axisReposition=0;
  const pp={manualScale:{min:3640,max:3660},scale:{min:3640,max:3660},scaleTarget:{min:3640,max:3660},initialized:true};
  const r={
    bars:makeBars(3650,4),
    scene:{panes:new Map([['price',pp]])},
    input:{el:new EventTarget()},
    coords:{getViewport:()=>view,width:1000,spacingScale:1},
    axisScaleButtons:{reposition(){axisReposition++;}},
    scheduler:{invalidate(){}},
    reframeKeepZoom(){reframeCalls++;pp.manualScale=null;view={barSpacing:10,rightOffset:10};},
    computeScales(){
      const b=this.bars?.[0]?.open??0;
      const span=this.bars?.[0]?this.bars[0].high-this.bars[0].low:1;
      pp.scaleTarget={min:b-span,max:b+span};
    },
    easeScales(){pp.scale={...pp.scaleTarget};},
    setBars(bars,opts){
      preserveFlags.push(Boolean(opts?.preserveView));
      this.bars=bars;
      if(opts?.preserveView!==true)this.reframeKeepZoom();
    },
    applyViewport(v){view={...v};},
  };
  const c={renderer:r,market:{symbol:'FXCM:XAUUSD',timeframe:'15'},setMarket(next){Object.assign(this.market,next);r.setBars([]);}};
  window.__ncActiveWorkspace={cells:()=>[{chart:c}]};
  window.dispatchEvent(new Event('noobchart:workspace-mounted'));

  // 1. Same-symbol intraday TF switch (15m -> 5m): exact manualScale & viewport preserved, zero reframeKeepZoom!
  c.setMarket({timeframe:'5'});
  r.setBars(makeBars(3651,5));
  assert.equal(reframeCalls,0);
  assert.equal(preserveFlags.at(-1),true);
  assert.deepEqual({...view},{barSpacing:14,rightOffset:-35});
  assert.deepEqual({...pp.manualScale},{min:3640,max:3660});

  // 2. Same-symbol huge horizon switch (5m -> 1M, >12x span): scale re-fits cleanly AND manualScale stays armed!
  c.setMarket({timeframe:'M'});
  r.setBars(makeBars(3600,1500));
  assert.equal(reframeCalls,0);
  assert.deepEqual({...view},{barSpacing:14,rightOffset:-35});
  assert.deepEqual({...pp.manualScale},{min:3600-3000,max:3600+3000});

  // 3. Pair switch (XAUUSD -> EURUSD): scale re-based to ~1.07 AND manualScale stays armed for Up/Down pan!
  c.setMarket({symbol:'FXCM:EURUSD',timeframe:'5'});
  r.setBars(makeBars(1.07,0.005));
  assert.equal(reframeCalls,0);
  assert.deepEqual({...view},{barSpacing:14,rightOffset:-35});
  assert.ok(pp.manualScale && pp.manualScale.min<1.07 && pp.manualScale.max>1.07);
  assert.ok(axisReposition>=2);

  // 4. Modifier-only keydown (Shift/Meta/Alt/Control) does NOT cancel pending TF switch restoration.
  c.setMarket({symbol:'FXCM:EURUSD',timeframe:'15'});
  const modEv=new Event('keydown');Object.defineProperty(modEv,'key',{value:'Meta'});
  r.input.el.dispatchEvent(modEv);
  r.setBars(makeBars(1.072,0.006));
  assert.equal(reframeCalls,0);
  assert.deepEqual({...view},{barSpacing:14,rightOffset:-35});
});

test('installSmoothMotion restores direct gestures and respects later renderer settings',()=>{
  const {window}=setup('chart-runtime.js');
  const vals={animZoom:0,animPan:0,animScroll:0,animAutoscale:0,animLiveBar:80};
  const mkAnim=k=>({set(v){vals[k]=v;}});
  const r={
    animZoom:mkAnim('animZoom'),animPan:mkAnim('animPan'),animScroll:mkAnim('animScroll'),
    animAutoscale:mkAnim('animAutoscale'),animLiveBar:mkAnim('animLiveBar'),
    set(k,v){vals[k]=v;},
    bars:Array(20),coords:{dpr:2,width:1000,height:600,getViewport:()=>({barSpacing:10,rightOffset:0})},
  };
  const c={renderer:r,market:{symbol:'FXCM:XAUUSD',timeframe:'15'}};
  window.__ncActiveWorkspace={cells:()=>[{chart:c}]};
  window.dispatchEvent(new Event('noobchart:workspace-mounted'));
  assert.equal(vals.animZoom,0);
  assert.equal(vals.animPan,0);
  assert.equal(vals.animScroll,120);
  assert.equal(vals.animAutoscale,0);
  assert.equal(vals.animLiveBar,0);
  r.set('animZoom',32);r.set('animPan',0);r.set('animAutoscale',0);
  assert.equal(vals.animZoom,32);
  assert.equal(vals.animPan,0);
  assert.equal(vals.animAutoscale,0);
});

test('chart-runtime removes plot-to-price-axis and plot-to-time-axis divider lines without skipping tick strokes',()=>{
  const {window}=setup('chart-runtime.js');
  const strokes=[];
  const ctx={
    stroke(){strokes.push('stroke');},
  };
  const chrome={
    drawPriceAxes(c){c.stroke();c.stroke();},
    drawTimeAxis(c){c.stroke();c.stroke();},
  };
  const r={chrome,bars:Array(50),coords:{dpr:2,width:1000,height:600,getViewport:()=>({barSpacing:10,rightOffset:10})}};
  const chart={renderer:r,market:{symbol:'FXCM:XAUUSD',timeframe:'1'}};
  window.__ncActiveWorkspace={cells:()=>[{chart}]};
  window.dispatchEvent(new Event('noobchart:workspace-mounted'));
  chrome.drawPriceAxes(ctx);
  chrome.drawTimeAxis(ctx);
  // First border stroke suppressed in each function, subsequent strokes preserved.
  assert.equal(strokes.length,2);
});
test('only indicator ticks coalesce, one deferred gap check, stopLive clears pending work',()=>{
  const {o,hide,frame,timer,counts}=chartFixture();
  for(let i=0;i<200;i++)o.notifySessionsBars();
  frame();assert.deepEqual(counts(),[1,0]);
  hide(true);
  for(let i=0;i<200;i++)o.notifySessionsBars();
  frame();assert.deepEqual(counts(),[1,0]);
  hide(false);frame();assert.deepEqual(counts(),[2,0]);
  timer();assert.deepEqual(counts(),[2,1]);
  o.notifySessionsBars('complete');o.notifySessionsBars();o.stopLive();frame();
  assert.deepEqual(counts(),[3,1]);
});

test('sanitizeBars deduplicates out-of-order bars, fixes OHLC envelopes, and drops trailing closed-weekend stubs',()=>{
  const {r}=chartFixture();
  const fri1={time:Date.UTC(2026,11,18,14,0),open:10,high:9,low:11,close:10.5,volume:0};
  const fri2={time:Date.UTC(2026,11,18,15,0),open:10.5,high:11,low:10,close:10.8,volume:0};
  const satStub={time:Date.UTC(2026,11,19,23,0),open:10.8,high:10.8,low:10.8,close:10.8,volume:0};
  r.setBars([fri2,fri1,fri2,satStub]);
  assert.equal(r.bars.length,2);
  assert.equal(r.bars[0].time,fri1.time);
  assert.equal(r.bars[0].high,10.5);
  assert.equal(r.bars[0].low,10);
  assert.equal(r.bars[1].time,fri2.time);
});

test('short gestures keep full Retina DPR, snap axis text to physical pixels, and enforce TradingView contrast',()=>{
  const window = Object.assign(new EventTarget(), { __NC_DESKTOP__: {}, devicePixelRatio: 2 });
  const document = Object.assign(new EventTarget(), { hidden: false });
  vm.runInNewContext(readFileSync(new URL('../macos/chart-runtime.js',import.meta.url),'utf8'), {
    window, document, location:{pathname:'/chart'}, performance,
    requestAnimationFrame(){return 1;}, cancelAnimationFrame(){},
    setTimeout(){return 1;}, clearTimeout(){}
  });
  const drawn=[];
  const wrapper=new EventTarget();
  let syncCalls=0;
  const ctx={fillText(txt,x,y){drawn.push({txt,x,y});}};
  const dataCanvas={width:2636,height:1508};
  const cursorCanvas={width:2636,height:1508,getContext:()=>({fillText(){}})};
  const r={
    wrapper, dataCanvas, cursorCanvas, bars:Array(100),
    input:{el:new EventTarget()},
    coords:{dpr:2,width:1318,height:754,getViewport:()=>({barSpacing:10,rightOffset:10})},
    theme:{background:'#dad6c9',textColor:'#787b86',fontFamily:"'Inter', sans-serif",ui:{font:"'Inter', sans-serif"}},
    scene:{style:{crosshair:{labelBackground:'#595959'}}},
    chrome:{ctx,render(sc,co,th,su){return {th,su};}},
    axisSurface:()=>({background:'#dad6c9',textColor:'#888888'}),
    syncSize(){syncCalls++;}
  };
  const c={renderer:r,market:{symbol:'FXCM:XAUUSD',timeframe:'1'},setMarket(){}};
  window.__ncActiveWorkspace={cells:()=>[{chart:c}]};
  window.dispatchEvent(new Event('noobchart:workspace-mounted'));
  wrapper.dispatchEvent(new Event('wheel'));
  assert.equal(r.coords.dpr,2);
  assert.equal(dataCanvas.width,2636);
  assert.equal(cursorCanvas.width,2636);
  assert.equal(syncCalls,0);
  assert.equal(r.scene.style.crosshair.labelBackground,'#131722');
  assert.equal(r.theme.textColor,'#131722');
  assert.ok(r.theme.fontFamily.includes('Trebuchet MS'));
  assert.equal(r.axisSurface().textColor,'#000000');
  r.axisSurface=()=>({background:'#0b0e14',textColor:'#64748b'});
  // Re-attach check is for initial wrap; verify fillText snapping directly at DPR=2.
  ctx.fillText('3651.47',46.44,710.86);
  assert.deepEqual(drawn[0],{txt:'3651.47',x:46.5,y:711});
  const res=r.chrome.render(r.scene,r.coords,r.theme,{background:'#0b0e14',textColor:'#64748b'});
  assert.equal(res.su.textColor,'#f8fafc');
});

test('loading pills for timeframe switch and older bars are suppressed while real errors remain',()=>{
  const listeners=new Map();
  const pill={hidden:true,className:'',children:[],replaceChildren(){this.children=[];},appendChild(c){this.children.push(c);}};
  const host={querySelector:()=>pill,appendChild(){}};
  const doc=Object.assign(new EventTarget(),{
    hidden:false,head:{appendChild(){}},createElement:()=>({id:'',textContent:'',className:'',onclick:null})
  });
  const window=Object.assign(new EventTarget(),{__NC_DESKTOP__:true});
  vm.runInNewContext(readFileSync(new URL('../macos/chart-runtime.js',import.meta.url),'utf8'),{
    window,document:doc,location:{pathname:'/chart'},performance,
    requestAnimationFrame(){return 1;},cancelAnimationFrame(){},
    setTimeout(cb){cb();return 1;},clearTimeout(){}
  });
  const r={wrapper:{closest:()=>host},bars:Array(50),coords:{dpr:2,width:1000,height:600,getViewport:()=>({barSpacing:10,rightOffset:10})}};
  const c={renderer:r,market:{symbol:'FXCM:ZINCSPOT',timeframe:'240'},on(ev,fn){listeners.set(ev,fn);},setMarket(){}};
  window.__ncActiveWorkspace={cells:()=>[{chart:c}]};
  window.dispatchEvent(new Event('noobchart:workspace-mounted'));
  listeners.get('load:start')({symbol:'FXCM:ZINCSPOT',timeframe:'240'});
  listeners.get('history:progress')({loaded:300,target:900});
  listeners.get('history:complete')({reason:'genesis',oldestTime:Date.UTC(2020,0,1)});
  assert.equal(pill.hidden,true);
  listeners.get('data:unavailable')({symbol:'FXCM:ZINCSPOT',timeframe:'240'});
  assert.equal(pill.hidden,false);
  assert.ok(pill.children.some(ch=>String(ch.textContent||'').includes('unavailable')));
});

test('neutral FXCM has pure black wicks and borders without leaking to other brokers',()=>{
 const {window}=setup('chart-runtime.js');
 let ink;
 const candle={wickDownColor:'#404040',borderUpColor:'#404040'};
 const backend={drawCandles(ctx,s){ink=s.style.candle}};
 const renderer={theme:{background:'#d7d3c8'},backend,revealCandle(){return null}};
 const c={market:{symbol:'FXCM:XAUUSD'},renderer};
 window.__ncActiveWorkspace={cells:()=>[{chart:c}]};
 window.dispatchEvent(new Event('noobchart:workspace-mounted'));
 const scene={style:{candle}};
 backend.drawCandles({},scene);
 assert.equal(ink.wickDownColor,'#000000');assert.equal(ink.borderUpColor,'#000000');
 assert.equal(candle.wickDownColor,'#404040');
 assert.equal(renderer.revealCandle(123),123);
 c.market.symbol='PEPPERSTONE:XAUUSD';backend.drawCandles({},scene);
 assert.equal(ink.wickDownColor,'#404040');assert.equal(renderer.revealCandle(123),null);
});

test('live M1 gives an on-time visual guide, paints a flat tick, and never writes synthetic OHLC',()=>{
 for(const provider of ['PEPPERSTONE','ICMARKETS','BLACKBULL','FXCM','BINANCE','COINBASE','KRAKEN','HYPERLIQUID','INDIA']){
  const {window,document,timer}=setup('chart-runtime.js');
  const end=Date.UTC(2026,11,21,11,45), prev={time:end-60000,open:12,close:11,high:12,low:10};
  const bars=[prev], ink=[];
  let status='open', frames=0;
  window.__ncW2Calendar={computeCurrentMarketStatus:()=>status};
  const backend={drawCandles(){}};
  const renderer={bars,backend,scheduler:{invalidate(){},flushNow(level){assert.equal(level,4);frames++}}};
  const o={rawBars:bars,live:true,onBar(b){if(b.time===bars.at(-1).time)bars[bars.length-1]=b;else bars.push(b)}};
  const chart={orchestrator:o,renderer,market:{symbol:provider+':TEST',timeframe:'1'}};
  window.__ncActiveWorkspace={cells:()=>[{chart}]};
  window.dispatchEvent(new Event('noobchart:workspace-mounted'));
  const draw=()=>{
    ink.length=0;
    backend.drawCandles({save(){},restore(){},fillRect(x){ink.push([x,this.globalAlpha])}},
      {style:{candle:{bodyVisible:true}}},bars,0,bars.length-1,
      {dpr:2,bodySpacing:()=>10,logicalToX:i=>10+i*10,priceToY:v=>v},{},{upColor:'blue'});
  };
  let now=end-450;
  window.clock=()=>now;
  o.onBar(prev);draw();assert.equal(ink.length,0);
  now=end;timer();draw();
  assert.equal(frames,1,provider);
  assert.deepEqual(bars,[prev]);
  assert.ok(ink.length>0&&ink.every(([x,a])=>x>10&&a<1));
  const first={time:end,open:11,high:11,low:11,close:11,volume:1};
  o.onBar(first);draw();assert.equal(ink.length,1);assert.equal(ink[0][1],1);
  assert.deepEqual(bars,[prev,first]);assert.equal(frames,2);
  o.onBar({...first,high:12,close:12});draw();assert.equal(ink.length,0);assert.equal(frames,2);
  now=end+59900;o.onBar(bars.at(-1));status='closed';now+=100;timer();draw();assert.equal(ink.length,0);
  document.hidden=true;status='open';o.onBar({...first,time:now});now+=60000;timer();draw();assert.equal(ink.length,0);
 }
});

function historyFixture(loadRange) {
  const env = setup('chart-runtime.js');
  const market = {symbol:'pepperstone:XAUUSD', timeframe:'1'};
  const cache = {inner:{loadRange},loadRange(){throw Error('Unexpected live cache write')}};
  const o = {
    feed:{cache,loadRange:(m,q)=>cache.loadRange(m,q)},config:{market},
    rawBars:[{time:600000000}],generation:1,replayQueue:null,
    backfillHistory(){},completeHistory(why){this.reason=why;},
    setBarSeries(rows,opts){assert.equal(opts.preserveView,true);this.rawBars=rows;},
    notifySessionsBars(){}
  };
  const renderer={bars:o.rawBars};
  const chart={market,orchestrator:o,renderer};
  env.window.__ncActiveWorkspace={cells:()=>[{chart}]};
  env.window.dispatchEvent(new Event('noobchart:workspace-mounted'));
  return {o,renderer,...env};
}

test('backfill retries the exact boundary, sorts just the new page and keeps ticks during a drag',async()=>{
  const seen=[];
  const {o,renderer,timer}=historyFixture(async(_,q)=>{
    seen.push(q.to);
    return seen.length===1?[]:[{time:599940000},{time:599880000},{time:599940000}];
  });
  renderer.__ncInteractionUntil=performance.now()+1000;
  const done=o.backfillHistory(1,3);
  await new Promise(resolve=>setImmediate(resolve));
  o.rawBars.push({time:600060000});
  timer();await done;
  assert.deepEqual(seen,[599999999,599999999]);
  assert.deepEqual(Array.from(o.rawBars,b=>b.time),[599880000,599940000,600000000,600060000]);
  assert.equal(o.reason,'depth');
});

test('replay and live pages cannot overwrite each other on an in-flight seek',async()=>{
  let resolve;
  const {o}=historyFixture(()=>new Promise(r=>{resolve=r;}));
  const done=o.backfillHistory(1,2);
  o.replayQueue=[];
  resolve([{time:599940000}]);await done;
  assert.equal(o.reason,'aborted');
  assert.equal(o.rawBars.length,1);
  const more=o.replayLoadMore();
  assert.equal(o.replayLoadMore(),more);
  o.generation++;o.replayQueue=null;
  resolve([{time:599940000}]);
  assert.equal((await more).notReady,true);
  assert.equal(o.rawBars.length,1);
});

test('adjacent replay seeks reuse pages without sharing across symbols or sessions',async()=>{
  let calls=0;
  const {o}=historyFixture(async(_,q)=>{
    calls++;
    return Array.from({length:q.limit},(_,i)=>({time:q.to-(q.limit-1-i)*60000}));
  });
  const market=o.config.market, q={to:600000000,limit:460};
  const [a,b]=await Promise.all([o.feed.loadRange(market,q),o.feed.loadRange(market,q)]);
  assert.equal(a.length,460);assert.equal(b.at(-1).time,q.to);
  assert.equal(calls,1);
  assert.equal((await o.feed.loadRange(market,{...q,to:q.to+60000})).at(-1).time,q.to+60000);
  assert.equal(calls,1);
  await o.feed.loadRange({...market,session:'extended'},q);
  await o.feed.loadRange({...market,symbol:'icmarkets:XAUUSD'},q);
  assert.equal(calls,3);
});

test('crypto retains a flat weekend minute without animating historical OHLC',()=>{
  const {c,r}=chartFixture();
  c.market.symbol='BINANCE:BTCUSDT';
  r.introPlayed=false;
  const last={time:Date.UTC(2026,11,19,23),open:4,close:4,high:4,low:4,volume:0};
  r.setBars([{...last,time:last.time-60000},last]);
  assert.equal(r.bars.length,2);
  assert.equal(r.introPlayed,true);
});

test('depth warmup cannot cancel a pending replay seek',async()=>{
  const {c,o,r}=chartFixture();
  o.replayLoading={seek:true};
  await c.setMarket({bars:1800});
  assert.equal(r.bars.length,800);
  assert.equal(c.market.bars,undefined);
  await c.setMarket({symbol:'NEW'});
  assert.equal(c.market.symbol,'NEW');
});

test('sustained slow gestures preserve every Retina backing store through idle',()=>{
  const {window,frame,timer}=setup('chart-runtime.js');
  window.devicePixelRatio=2;
  const layer=()=>({width:2600,height:1600});
  const wrapper=new EventTarget();
  const r={
    wrapper,plot:{isConnected:true},dataCanvas:layer(),backdropCanvas:layer(),
    cursorCanvas:layer(),chromeCanvas:layer(),vpvrCanvas:layer(),volumeCanvas:layer(),drawingsCanvas:layer(),
    coords:{dpr:2,width:1200,height:760,setSize(w,h,dpr){this.dpr=dpr;}},
    chrome:{},backdropRenderer:{},scheduler:{flushNow(){}},syncSize(){this.coords.dpr=2;}
  };
  const chart={renderer:r,market:{symbol:'FXCM:XAUUSD'}};
  window.__ncActiveWorkspace={cells:()=>[{chart}]};
  window.dispatchEvent(new Event('noobchart:workspace-mounted'));
  const wheel=()=>{
    const event=new Event('wheel');
    event.composedPath=()=>[wrapper];
    window.dispatchEvent(event);frame();
  };
  window.frameTime=1000;
  wheel();assert.equal(r.coords.dpr,2);
  window.frameTime+=16;wheel();assert.equal(r.coords.dpr,2);
  window.frameTime+=30;wheel();assert.equal(r.coords.dpr,2);
  window.frameTime+=30;wheel();assert.equal(r.coords.dpr,2);
  for(const layer of [r.dataCanvas,r.backdropCanvas,r.cursorCanvas,r.volumeCanvas,r.chromeCanvas,r.drawingsCanvas,r.vpvrCanvas])assert.equal(layer.width,2600);assert.equal(window.devicePixelRatio,2);
  timer();assert.equal(r.coords.dpr,2);
});

test('Retina crosshair clears previous strips and resets to full for external crosshairs',()=>{
  const {window}=setup('chart-runtime.js');
  window.devicePixelRatio=2;
  window.frameTime=1200;
  const calls=[];
  const ctx=Object.create({clearRect(...args){calls.push(args)}});
  ctx.canvas={width:2200,height:1200};
  const layer={ctx,render(){ctx.clearRect(0,0,1100,600);}};
  const r={crosshairLayer:layer,wrapper:new EventTarget(),coords:{
    dpr:2,width:1000,height:570,xToLogical:x=>x/10,logicalToX:l=>l*10
  }};
  const chart={renderer:r,market:{symbol:'FXCM:XAUUSD'}};
  window.__ncActiveWorkspace={cells:()=>[{chart}]};
  window.dispatchEvent(new Event('noobchart:workspace-mounted'));
  r.__ncInteractionUntil=1500;
  const move=(x,external=null)=>layer.render({crosshair:{x,y:135},style:{crosshair:{width:1}}},r.coords,{},null,external);
  move(144);
  assert.deepEqual(calls.pop(),[0,0,1100,600]);
  move(340);
  assert.equal(calls.length,4);
  assert.ok(calls[0][0]<140 && calls[0][0]+calls[0][2]>140);
  assert.equal(Object.hasOwn(ctx,'clearRect'),false);
  move(501,{x:555});
  assert.deepEqual(calls.pop(),[0,0,1100,600]);
  move(666);
  assert.deepEqual(calls.pop(),[0,0,1100,600]);
  window.frameTime=1800;
  move(705);
  assert.deepEqual(calls.pop(),[0,0,1100,600]);
});

test('gesture grid pass paints under candles and preserves normal layer ordering for overlays',()=>{
  const {window}=setup('chart-runtime.js');
  window.frameTime=1200;
  const calls=[],canvas={width:2200,height:1200};
  const ctx=Object.create({clearRect(){calls.push('clear')}});
  Object.assign(ctx,{canvas,save(){},restore(){}});
  const backdropRenderer={canvas:{...canvas},ctx:{save(){},restore(){},setTransform(){},clearRect(){calls.push('reset')}},
    _ncHasBackdrop:true,render(){calls.push('separate')},drawGrid(){calls.push('grid')}};
  const backend={ctx,render(){ctx.clearRect(0,0,1100,600);calls.push('price')}};
  const r={wrapper:new EventTarget(),coords:{barCount:10,width:1000},dataCanvas:canvas,backend,backdropRenderer};
  const chart={renderer:r,market:{symbol:'FXCM:XAUUSD'}};
  window.__ncActiveWorkspace={cells:()=>[{chart}]};
  window.dispatchEvent(new Event('noobchart:workspace-mounted'));
  const scene={panes:new Set(['price']),showGrid:true,indicators:new Set()};
  const paint=()=>{backdropRenderer.render(scene,r.coords,{},1);backend.render(scene,r.coords,{});return calls.splice(0)};
  r.__ncInteractionUntil=1500;
  assert.deepEqual(paint(),['reset','clear','grid','price']);
  assert.deepEqual(paint(),['clear','grid','price']);
  assert.equal(Object.hasOwn(ctx,'clearRect'),false);
  scene.indicators.add('overlay');
  assert.deepEqual(paint(),['separate','clear','price']);
  scene.indicators.clear();
  window.frameTime=1600;
  assert.deepEqual(paint(),['separate','clear','price']);
});
