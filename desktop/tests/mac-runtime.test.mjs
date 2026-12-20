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
