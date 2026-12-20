import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';

function setup(file) {
  const window = Object.assign(new EventTarget(), { __NC_DESKTOP__: {} });
  const document = Object.assign(new EventTarget(), { hidden: false });
  let seq = 0;
  const frames = new Map(), timers = new Map();
  vm.runInNewContext(readFileSync(new URL('../macos/'+file,import.meta.url),'utf8'), {
    window, document, location:{pathname:'/chart'}, performance,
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
test('manual input cancels deferred restoration, replay and timeframe changes opt out',()=>{
  const {c,r}=chartFixture();
  c.setMarket({symbol:'B'});r.setBars(Array(100));r.input.el.dispatchEvent(new Event('wheel'));
  r.setBars(Array(900));assert.equal(r.coords.getViewport().rightOffset,10);
  r.applyViewport({barSpacing:20,rightOffset:-55});
  c.setMarket({symbol:'C',timeframe:'5'});r.setBars(Array(900));assert.equal(r.coords.getViewport().rightOffset,10);
  r.applyViewport({barSpacing:21,rightOffset:-65});
  c.replay={state:{active:true}};c.setMarket({symbol:'D'});r.setBars(Array(900));assert.equal(r.coords.getViewport().rightOffset,10);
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
test('same MT5 candle in two cells counts each tick once, history never rewinds live prices',async()=>{
  const {window}=setup('mt5-provider.js');
  let provider, calls=0;
  const t=Date.UTC(2026,4,9,10,0);
  window.__ncNativeCall=async (action,p)=>{
    if(action==='mt5Bars')return {bars:[{time:p.to ?? t,open:1,high:3,low:1,close:2,volume:15}]};
    if(action==='mt5Symbols'){calls++;return {symbols:[]};}
  };
  window.__ncActiveWorkspace={feed:{registerProvider(_,p){provider=p;void p.listSymbols();}}};
  await delay(1);assert.equal(calls,1);
  await provider.getBars('A','1',{limit:1});
  await provider.getBars('A','1',{to:t-60000});
  const seen=[];
  const a=provider.subscribe('A','1',bar=>seen.push(bar));
  const b=provider.subscribe('A','1',bar=>seen.push(bar));
  window.__ncMt5PushTicks([{symbol:'A',time:t+1,price:4},{symbol:'A',time:t+60000,price:5}]);
  assert.deepEqual(seen.map(v=>v.volume),[16,16,1,1]);
  assert.equal(seen.at(-1).open,5);
  a();b();
});

test('M1 recovers an early tick, rolls to the next minute, and rejects old, duplicated or future prices',async()=>{
  const {window}=setup('mt5-provider.js');
  let provider;
  const now=Math.max(Date.now(),Math.floor(Date.now()/60000)*60000+2),minute=Math.floor(now/60000)*60000;
  window.__ncNativeCall=async action=>action==='mt5Bars'?{bars:[{time:minute-60000,open:4,high:5,low:1,close:3,volume:2}]}:{symbols:[]};
  window.__ncActiveWorkspace={feed:{registerProvider(_,p){provider=p;}}};
  await provider.getBars('BTCUSD','1m',{limit:2});
  const seen=[];
  const tick=(time,price)=>({symbol:'BTCUSD',time,price,ask:price+1});
  window.__ncMt5PushTicks([tick(now-1,12)]);
  const end=provider.subscribe('BTCUSD','1m',bar=>seen.push(bar));
  await delay(0);
  window.__ncMt5PushTicks([tick(now,15),tick(now,15),tick(now-60000,88),tick(now+3600000,120)]);
  assert.equal(seen.length,2);
  assert.equal(seen.at(-1).time,minute);
  assert.equal(seen.at(-1).close,15);
  end();
});

test('stale quote never makes candles, recovery uses real MT5 bars once per series',async()=>{
  const {window,timer}=setup('mt5-provider.js');
  const t=Math.floor(Date.now()/60000)*60000;
  const seen=[];
  let provider,requests=0;
  const bar=(time,close)=>({time,open:2,high:11,low:1,close,volume:3});
  window.__ncNativeCall=async(action,p)=>{
    if(action==='mt5Bars') {
      requests++;
      return {bars:requests===1?[bar(t-60000,3)]:[bar(t-60000,3),bar(t,7)]};
    }
    if(action==='mt5Quotes')return {quotes:[{symbol:'BTCUSD',time:t-3600000,price:100}]};
    if(action==='mt5Symbols')return {symbols:[{ticker:'BTCUSD'}],connected:true};
  };
  window.__ncActiveWorkspace={feed:{registerProvider(_,p){provider=p;}},cells:()=>[]};
  window.__ncMt5UpdateStatus({connected:true});
  await delay(1);
  await provider.getBars('BTCUSD','1',{limit:1});
  const end=[1,2].map(()=>provider.subscribe('BTCUSD','1',b=>seen.push(b.close)));
  timer();await delay(5);
  assert.deepEqual(seen,[7,7]);
  assert.equal(requests,2);
  timer();await delay(5);
  assert.equal(requests,2);
  end.forEach(f=>f());
});

test('restoring an MT5 pane repairs missing live subscription and leaves replay and subscribed panes alone',async()=>{
  const {window,timer}=setup('mt5-provider.js');
  let provider;
  const forced=[],watched=[];
  const pane=(symbol,live=true,replay=false)=>({chart:{
    market:{symbol},orchestrator:{live,rawBars:[{}]},replay:{state:{active:replay}},
    setMarket({force}){if(force)forced.push(symbol);}
  }});
  const cells=[pane('MT5:XAUUSD.sml'),pane('MT5:BTCUSD'),pane('MT5:REPLAY',false,true),pane('OTHER')];
  window.__ncNativeCall=async(action,p)=>{
    if(action==='mt5Watch'){watched.push(p.symbols.join(','));return {ok:true};}
    if(action==='mt5Symbols')return {connected:true,symbols:[{ticker:'BTCUSD'},{ticker:'XAUUSD.sml'}]};
  };
  window.__ncActiveWorkspace={feed:{registerProvider(_,p){provider=p;}},cells:()=>cells};
  window.__ncMt5UpdateStatus({connected:true});
  await delay(1);
  const end=provider.subscribe('BTCUSD','1',()=>{});
  await delay(1); // The broker has acknowledged BTCUSD before the tab returns.
  window.dispatchEvent(new Event('focus'));timer();await delay(5);
  assert.deepEqual(forced,['MT5:XAUUSD.sml']);
  assert.equal(watched.at(-1),'XAUUSD.sml');
  window.dispatchEvent(new Event('focus'));timer();await delay(5);
  assert.equal(forced.length,1);
  end();
});

test('defer broker history refresh during zoom without blocking fresh live ticks',async()=>{
  const {window,timer}=setup('mt5-provider.js');
  let provider,reads=0;
  const r={__ncInteractionUntil:performance.now()+4000},t=Date.now();
  window.__ncNativeCall=async action=>{
    if(action==='mt5Bars'){reads++;return {bars:[{time:t-60000,open:1,high:1,low:1,close:1,volume:1}]};}
    if(action==='mt5Symbols')return {symbols:[{ticker:'BTCUSD'}],connected:true};
    if(action==='mt5Watch')return {ok:true};
    return {quotes:[]};
  };
  window.__ncActiveWorkspace={feed:{registerProvider(_,p){provider=p;}},cells:()=>[{chart:{renderer:r}}]};
  window.__ncMt5UpdateStatus({connected:true});
  await delay(2);
  await provider.getBars('BTCUSD','1',{limit:3});
  const seen=[];
  const end=provider.subscribe('BTCUSD','1',b=>seen.push(b.close));
  timer();await delay(2);
  assert.equal(reads,1);
  window.__ncMt5PushTicks([{symbol:'BTCUSD',price:4,time:t}]);
  assert.deepEqual(seen,[4]);
  end();
});

test('MT5 BTCUSD 4h resumes at broker midnight after the weekend and updates the same bar',async()=>{
  const {window}=setup('mt5-provider.js');
  const first=Date.parse('2026-12-20T22:00:00Z');
  const seen=[];
  let provider;
  window.__ncNativeCall=async action=>{
    if(action==='mt5Bars')return {bars:[{time:next-52*3600000,open:1,high:3,low:1,close:2,volume:8}]};
    if(action==='mt5Symbols')return {symbols:[{ticker:'BTCUSD'}],connected:true};
    if(action==='mt5Watch')return {ok:true};
  };
  window.__ncActiveWorkspace={feed:{registerProvider(_,p){provider=p;}},cells:()=>[]};
  window.__ncMt5UpdateStatus({connected:true,serverOffsetSec:7200});
  await delay(1);
  // Align the fixture to an elapsed Sunday, even on a machine with an earlier clock.
  const next=first-Math.max(0,Math.ceil((first+14400001-Date.now())/604800000))*604800000;
  await provider.getBars('BTCUSD','240',{limit:1});
  const end=provider.subscribe('BTCUSD','240',b=>seen.push([b.time,b.open,b.close,b.volume]));
  const tick=(time,price)=>({symbol:'BTCUSD',time,price,ask:price+1});
  window.__ncMt5PushTicks([tick(next+100,3),tick(next+60000,4),tick(next+14400000,6)]);
  assert.deepEqual(seen,[[next,3,3,1],[next,3,4,2],[next+14400000,6,6,1]]);
  end();
});
