import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';

const path=join(homedir(),'Library/Application Support/NoobChart-Worker2/FXCM/FXSession');
const seeds=['EURUSD','XAUUSD','BTCUSD'];
const steps={'1':1,'2':2,'3':3,'5':5,'15':15,'30':30,'60':60,'120':120,'240':240,D:1440,W:10080,M:43200};
export function createFeed(enabled=false) {
 const symbols=new Map(), quotes=new Map(), watches=new Set(), requests=new Map(), cache=new Map(), live=[];
 let child, phase='offline', seq=0, id=0, closing=false, failures=0, retry, watchdog;
 const key=s=>s.replaceAll('/','').toUpperCase();
 function watch(ticker) {
   if(!symbols.has(ticker)||watches.has(ticker)||watches.size>=50||phase!=='ready')return;
   watches.add(ticker);
   child.stdin.write('watch '+symbols.get(ticker).name+'\n');
 }
 function finish(k){
   const job=requests.get(k);if(!job)return;
   clearTimeout(job.timer);requests.delete(k);
   job.resolve([...job.rows.values()].sort((a,b)=>a.time-b.time));
 }
 function receive(line) {
   const [type,s,...v]=line.trim().split(' ');
   if(type==='authorized')phase='loading';
   if(type==='symbol' && /^[a-z0-9./_-]+$/i.test(s)){
     const ticker=key(s);
     symbols.set(ticker,{ticker,name:s,digits:Math.min(10,Math.max(0,Number(v[0])||0))});
   }
   if(type==='ready'){
     phase='ready';failures=0;clearTimeout(watchdog);
     for(const ticker of seeds)watch(ticker);
   }
   if(type==='disconnected' && phase==='ready'){phase='disconnected';child.stdin.end('quit\n');}
   if(type==='keychain-error')phase='keychain-error';
   if(type==='error')phase='session-failed';
   if(type==='unavailable')watches.delete(key(s));
   if(type==='tick'){
     const ticker=key(s),[time,bid,ask]=v.map(Number),prev=quotes.get(ticker);
     if(!symbols.has(ticker)||!(time>0&&time<=Date.now()+2500&&bid>0&&ask>=bid)||
          (prev&&(time<prev.time||(time===prev.time&&bid===prev.bid&&ask===prev.ask))))return;
     const tick={ticker,time,bid,ask,seq:++seq};
     quotes.set(ticker,tick);
     live.push(tick);if(live.length>3000)live.splice(0,500);
   }
   if(type==='bar'&&requests.has(s)){
     const [time,open,high,low,close,volume]=v.map(Number);
     if(time>0&&time<=Date.now()+2500&&low>0&&low<=Math.min(open,close)&&high>=Math.max(open,close))
       requests.get(s).rows.set(time,{time,open,high,low,close,volume:Math.max(0,volume||0)});
   }
   if(type==='end')finish(s);
 }
 function start(){
   if(!enabled||closing||child||!existsSync(path))return;
   phase='connecting';watches.clear();symbols.clear();cache.clear();
   child=spawn(path,[],{stdio:['pipe','pipe','ignore'],env:{HOME:homedir(),PATH:'/usr/bin:/bin'}});
   child.stdin.on('error',()=>{});
   child.on('error',()=>{phase='launch-failed'});
   createInterface({input:child.stdout}).on('line',receive);
   watchdog=setTimeout(()=>child?.stdin.end('quit\n'),65000);
   child.once('close',()=>{
     clearTimeout(watchdog);child=null;
     for(const k of requests.keys())finish(k);
     if(phase==='keychain-error'||phase==='session-failed'||closing)return;
     phase='disconnected';
     if(++failures<=4)retry=setTimeout(start,Math.min(120000,5000*2**failures));
   });
 }
 function page(ticker,tf,to){
   const k=[ticker,tf,to].join('|'),old=cache.get(k);
   if(old&&Date.now()-old.at<(to?120000:5000))return old.promise;
   if(requests.size>=12 || !child)return Promise.resolve([]);
   const n=String(++id);
   const promise=new Promise(resolve=>{
     requests.set(n,{resolve,rows:new Map(),timer:setTimeout(()=>finish(n),16000)});
     child.stdin.write(['bars',symbols.get(ticker).name,tf,to,n].join(' ')+'\n');
   });
   cache.set(k,{promise,at:Date.now()});
   if(cache.size>55)cache.delete(cache.keys().next().value);
   return promise;
 }
 async function query(p){
   const ticker=String(p.symbol||'').toUpperCase();
   const status={phase,count:symbols.size};
   if(p.op==='symbols')return {...status,symbols:[...symbols.values()]};
   if(p.op==='ticks'){
     const wanted=new Set(String(p.symbol||'').split(',').slice(0,12));
     for(const t of wanted)watch(t);
     const since=Number(p.since)||0;
     return {...status,seq,quotes:[...wanted].map(t=>quotes.get(t)).filter(Boolean),
       ticks:live.filter(q=>q.seq>since&&wanted.has(q.ticker)&&q.time>Date.now()-60000)};
   }
   if(p.op!=='bars'||phase!=='ready'||!symbols.has(ticker)||!Object.hasOwn(steps,p.tf))return status;
   watch(ticker);
   const base=['2','3'].includes(p.tf)?'1':p.tf;
   const to=Math.max(0,Math.min(Date.now(),Math.trunc(Number(p.to)||0)));
   const rows=await page(ticker,base,to),bars=[];
   for(const b of rows){
     if(to&&b.time>to)continue;
     if(base===p.tf){bars.push(b);continue}
     const ms=steps[p.tf]*60000,time=Math.floor(b.time/ms)*ms,last=bars.at(-1);
     if(last?.time===time){last.high=Math.max(last.high,b.high);last.low=Math.min(last.low,b.low);last.close=b.close;last.volume+=b.volume}
     else bars.push({...b,time});
   }
   return {...status,bars};
 }
 start();
 return {query,close(){closing=true;clearTimeout(retry);clearTimeout(watchdog);child?.stdin.end('quit\n')}};
}
