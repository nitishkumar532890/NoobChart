import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nc-worker2-test-'));
const ipc = path.join(root, 'MQL5/Files/noobchart');
const requests = [];
const last = Math.floor(Date.now()/60000)*60000;
let engine, timer, url, busy = false;
const write = async (file, obj) => {
  await fs.writeFile(path.join(ipc,file+'.tmp'), JSON.stringify(obj));
  await fs.rename(path.join(ipc,file+'.tmp'), path.join(ipc,file));
};
const heartbeat = (login=1) => write('status.json', {terminalConnected:true,server:'fixture',login});
const read = async target => (await fetch(url+target)).json();

// A deterministic imitation of the installed EA's text request / JSON reply protocol.
async function answer() {
  if (busy) return;
  busy = true;
  try {
    for (const name of await fs.readdir(path.join(ipc,'req'))) {
      if (!name.endsWith('.req')) continue;
      const file = path.join(ipc,'req',name);
      const [action,id,sym,tf,until,limit] = (await fs.readFile(file,'utf8')).split('|');
      await fs.unlink(file);
      assert.match(id,/^w2_/);
      if (action !== 'BARS') { await write('res/'+id+'.json',{ok:true}); continue; }
      const n = requests.filter(r=>r.sym === sym).length;
      requests.push({sym,tf,until:+until,limit:+limit});
      const step = tf === 'W' ? 604800000 : Number(tf)*60000;
      const end = +until ? last-Math.ceil((last-until*1000)/step)*step : last;
      const count = sym==='EMPTY' && !n ? 0 : Math.min(+limit,sym==='SHORT' ? 75 : 2500);
      const bars = Array.from({length:count},(_,i)=>[end-(count-1-i)*step,10,12,9,11,1]);
      if (sym==='DIRTY') bars.push(bars.at(-1), [null,'bad',0,0,0,0]);
      await write('res/'+id+'.json',{ok:true,bars,symbol:sym,digits:2});
    }
  } finally { busy=false; }
}

before(async () => {
  for (const d of ['req','res','inbox']) await fs.mkdir(path.join(ipc,d),{recursive:true});
  await heartbeat();
  const socket = net.createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(done=>socket.close(done));
  url='http://127.0.0.1:'+port;
  engine=spawn(process.execPath,[fileURLToPath(new URL('../mac-engine.mjs',import.meta.url))],
    { env:{...process.env, NC_W2_KEY:'fixture-key',NC_MAC_ENGINE_PORT:String(port),NC_MAC_CACHE_DIR:path.join(root,'cache'), NC_MT5_DIR:root},
      stdio:['ignore','pipe','inherit'] });
  await once(engine.stdout,'data');
  timer=setInterval(answer,5);
});
after(async () => {
  clearInterval(timer);
  if(engine?.exitCode===null) {engine.kill();await once(engine,'exit');}
  await fs.rm(root,{recursive:true,force:true});
});
test('10,001 bars across the EA cap, simultaneous requests share pages',async()=>{
  const target='/mt5/bars?symbol=EURUSD&tf=1&limit=10001';
  const [a,b]=await Promise.all([read(target),read(target)]);
  assert.equal(a.bars.length,10001);
  assert.deepEqual(a,b);
  assert.equal(requests.filter(r=>r.sym==='EURUSD').length,5);
  a.bars.forEach((bar,i)=>assert.equal(bar.time,last-(10000-i)*60000));
});
test('temporarily empty history is retried and a short response is continued',async()=>{
  for(const symbol of ['EMPTY','SHORT','DIRTY']) {
    const {bars}=await read('/mt5/bars?tf=1&limit=350&symbol='+symbol);
    assert.equal(bars.length,350);
    assert.equal(bars[0].time,last-349*60000);
  }
});
test('weekly initial count capped at 350, then earlier history', async()=>{
  const {bars}=await read('/mt5/bars?tf=W&limit=450&symbol=GOLD');
  assert.equal(bars.length,450);
  assert.deepEqual(requests.filter(r=>r.sym==='GOLD').map(r=>r.limit),[350,100]);
});
test('paging cursor and inclusive lower/upper date bounds', async()=>{
  const from=last-62*60000, to=last-1;
  const {bars}=await read('/mt5/bars?tf=1&limit=500&symbol=A&from='+from+'&to='+to);
  assert.equal(bars.length,62);
  assert.equal(bars.at(-1).time,last-60000);
  assert.equal(bars[0].time,from);
});
test('custom 7-minute candle aggregation uses M1 history',async()=>{
  const {bars}=await read('/mt5/bars?tf=7&limit=500&symbol=CUSTOM');
  assert.equal(bars.length,500);
  assert.equal(bars[0].volume,7);
  assert.equal(bars[1].time-bars[0].time,420000);
  assert.ok(requests.filter(r=>r.sym==='CUSTOM').every(r=>r.tf==='1'));
});
test('broker change invalidates the historical page',async()=>{
  const target='/mt5/bars?tf=1&limit=10&symbol=ACCOUNT&to='+last;
  await read(target); await heartbeat(2); await read(target);
  assert.equal(requests.filter(r=>r.sym==='ACCOUNT').length,2);
});
test('non-destructive inbox reader and ordered tick batches without drops', async()=>{
  const ticks=Array.from({length:620},(_,i)=>({symbol:'BTC',timeMs:last+i,bid:i+1,ask:i+2}));
  await write('inbox/ticks_0000000001.json',{type:'batch_ticks',ticks});
  let a;
  for(let i=0;i<40;i++){
    a=await read('/mt5/poll-ticks?since=0');
    if(a.ticks.length) break;
    await wait(25);
  }
  assert.equal(a.seq,500);
  const b=await read('/mt5/poll-ticks?since='+a.seq);
  assert.equal(b.ticks.length,120);
  assert.equal(b.ticks.at(-1).price,620);
  await fs.access(path.join(ipc,'inbox/ticks_0000000001.json'));
});
test('Worker 2 browser handoff is single use and requires the correct native key and origin',async()=>{
  const nonce='a'.repeat(32), tokens={nonce,access_token:'test-access',refresh_token:'test-refresh'};
  const native={'x-w2-key':'fixture-key'};
  const post=(route,headers= native,body={nonce})=>fetch(url+'/auth-'+route,{method:'POST',headers,body:JSON.stringify(body)});
  assert.equal((await post('start',{})).status,403);
  assert.equal((await post('start')).status,204);
  assert.equal((await fetch(url+'/login')).status,200);
  const js=await (await fetch(url+'/auth-page.js')).text();
  assert.doesNotMatch(js,/45110|noobchart:\/\/auth/);
  assert.match(js,/auth-handoff/);
  assert.equal((await post('handoff',{origin:'https://www.noobchart.com'},tokens)).status,403);
  assert.equal((await post('handoff',{origin:url},{...tokens,nonce:'b'.repeat(32)})).status,410);
  assert.equal((await post('handoff',{origin:url},tokens)).status,204);
  assert.equal((await post('take',{origin:url})).status,403);
  assert.deepEqual(await (await post('take')).json(),tokens);
  assert.equal((await post('take')).status,410);
  assert.equal((await fetch(url+'/login')).status,410);
});
test('an idle long poll wakes immediately on a new tick',async()=>{
  const {seq}=await read('/mt5/poll-ticks?since=100000');
  const start=Date.now();
  const poll=read('/mt5/poll-ticks?wait=1&since='+seq);
  await wait(80);
  await write('inbox/ticks_999999.json',{type:'tick',symbol:'WAKE',time:Date.now(),bid:2,ask:3,price:2});
  const r=await poll;
  assert.equal(r.ticks.at(-1)?.symbol,'WAKE');
  assert.ok(Date.now()-start<750);
});

test('watch returns the bridge acknowledgement and rejects malformed names',async()=>{
  const watch=async symbols=>(await fetch(url+'/mt5/watch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbols})})).json();
  assert.deepEqual(await watch(['BTCUSD','XAUUSD.sml']),{ok:true,watched:2});
  assert.equal((await watch(['bad|name'])).ok,false);
  assert.equal((await watch(['ABC,XYZ'])).watched,0);
});
