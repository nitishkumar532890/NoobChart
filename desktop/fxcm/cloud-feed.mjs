import {historyCache} from './history-cache.mjs';
import {gzipSync} from 'node:zlib';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {join} from 'node:path';

const credential=name=>readFileSync(join(process.env.CREDENTIALS_DIRECTORY,name));
const auth=Buffer.from('Bearer '+credential('key').toString().trim());
const seeds=['EURUSD','XAUUSD','BTCUSD'];
const steps={'1':1,'2':2,'3':3,'5':5,'15':15,'30':30,'60':60,'120':120,'240':240,D:1440,W:10080,M:43200};
const nyMonthFmt=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});
function fxcmMonthIdx(ms){
 const parts=nyMonthFmt.formatToParts(new Date(ms));
 let y=0,m=0,d=0,h=0;
 for(const p of parts){if(p.type==='year')y=+p.value;else if(p.type==='month')m=+p.value;else if(p.type==='day')d=+p.value;else if(p.type==='hour')h=(+p.value)%24;}
 const dt=new Date(Date.UTC(y,m-1,d,h)+7*3600000);
 return dt.getUTCFullYear()*12+dt.getUTCMonth();
}
function mergeMissingMonths(monthly,daily){
 if(!monthly.length||!daily.length)return monthly;
 const present=new Set(monthly.map(b=>fxcmMonthIdx(b.time)));
 const minM=fxcmMonthIdx(monthly[0].time),maxM=fxcmMonthIdx(monthly.at(-1).time);
 const byMonth=new Map();
 for(const b of daily){
  const k=fxcmMonthIdx(b.time);
  if(present.has(k)||k<=minM||k>=maxM)continue;
  const g=byMonth.get(k);if(g)g.push(b);else byMonth.set(k,[b]);
 }
 if(!byMonth.size)return monthly;
 const added=[...byMonth.values()].map(g=>{
  g.sort((a,b)=>a.time-b.time);
  return {time:g[0].time,open:g[0].open,high:Math.max(...g.map(x=>x.high)),low:Math.min(...g.map(x=>x.low)),close:g.at(-1).close,volume:g.reduce((s,x)=>s+Number(x.volume||0),0)};
 });
 return monthly.concat(added).sort((a,b)=>a.time-b.time);
}
export function createFeed(enabled=false) {
 const symbols=new Map(), quotes=new Map(), watches=new Set(), requests=new Map(), live=[];
 const cache=historyCache({fetchPage,quote:s=>watches.has(s)&&quotes.get(s)});
 const {page}=cache;
 let warming;
 let child, phase='offline', seq=0, id=0, closing=false, failures=0, retry, watchdog, lastClientTickPoll=0, lastSnapSent=0, lastPushTick=0, snapTimer, activeSymbols=new Set();
 const isWeekendClosed=ms=>{
   const d=new Date(ms),dow=d.getUTCDay(),hr=d.getUTCHours(),min=d.getUTCMinutes();
   return (dow===5&&hr>=22)||dow===6||(dow===0&&(hr<21||(hr===21&&min<55)));
 };
 function maybeSnapQuotes(){
   if(closing||!child||phase!=='ready'||!watches.size)return;
   const now=Date.now();
   if(now-lastClientTickPoll>6000||isWeekendClosed(now))return;
   // Only poll batched SNAPSHOT quotes while push ticks are quiet (>1.2s since last fresh tick).
   if(now-lastPushTick<1200||now-lastSnapSent<1100)return;
   lastSnapSent=now;
   const src=activeSymbols.size?[...activeSymbols]:[...watches].slice(-12);
   const names=src.filter(t=>watches.has(t)&&symbols.has(t)).slice(0,12).map(t=>symbols.get(t).name);
   if(names.length)child.stdin.write('snap '+names.join(' ')+'\n');
 }
 const key=s=>s.replaceAll('/','').toUpperCase();
 function watch(ticker) {
   if(!symbols.has(ticker)||phase!=='ready')return;
   if(watches.delete(ticker)){watches.add(ticker);return}
   if(watches.size>=50){
     const oldest=watches.values().next().value;
     watches.delete(oldest);
     child.stdin.write('unwatch '+symbols.get(oldest).name+'\n');
   }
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
     prime();
     clearInterval(snapTimer);
     snapTimer=setInterval(maybeSnapQuotes,500);
   }
   if(type==='disconnected' && phase==='ready'){phase='disconnected';child.stdin.end('quit\n');}
   if(type==='error')phase='session-failed';
   if(type==='unavailable'||type==='watch-notice')watches.delete(key(s));
   if(type==='tick'){
     const ticker=key(s),[time,bid,ask]=v.map(Number),prev=quotes.get(ticker);
     if(!symbols.has(ticker)||!(time>0&&time<=Date.now()+2500&&bid>0&&ask>=bid)||
          (prev&&(time<prev.time||(time===prev.time&&bid===prev.bid&&ask===prev.ask))))return;
     const tick={ticker,time,bid,ask,seq:++seq};
     if(Date.now()-time<10000)lastPushTick=Date.now();
     quotes.set(ticker,tick);cache.onTick(tick);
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
   if(!enabled||closing||child)return;
   phase='connecting';watches.clear();live.length=0;quotes.clear();symbols.clear();cache.clear();
   child=spawn('runtime/bin/java',['-Djava.awt.headless=true','-Duser.timezone=UTC','-Xms12m','-Xmx80m','-XX:+UseSerialGC','-cp','lib:lib/*','DemoFeed'],{stdio:['pipe','pipe','ignore'],env:{HOME:'/tmp',PATH:'/usr/bin:/bin'}});
   child.stdin.write(credential('demo'));
   child.stdin.on('error',()=>{});
   child.on('error',()=>{phase='launch-failed'});
   createInterface({input:child.stdout}).on('line',receive);
   watchdog=setTimeout(()=>child?.kill(),65000);
   child.once('close',()=>{
     clearTimeout(watchdog);clearTimeout(warming);clearInterval(snapTimer);child=null;
     for(const k of requests.keys())finish(k);
     if(closing)return;
     if(phase==='session-failed'){retry=setTimeout(start,900000);return;}
     phase='disconnected';
     failures++;retry=setTimeout(start,Math.min(120000,5000*2**failures));
   });
 }
 function fetchPage(ticker,tf,to){
   if(requests.size>=12 || !child || phase!=='ready')return Promise.resolve([]);
   const n=String(++id);
   return new Promise(resolve=>{
     requests.set(n,{resolve,rows:new Map(),timer:setTimeout(()=>finish(n),16000)});
     child.stdin.write(['bars',symbols.get(ticker).name,tf,to,n].join(' ')+'\n');
   });
 }
 // Prime frequently used charts with a single low-priority request at a time.
 // Yield to foreground history requests. No extra streaming subscriptions.
 function prime(){
   clearTimeout(warming);
   const queue=['240','1','15','60','5','D'].flatMap(tf=>seeds.map(symbol=>[symbol,tf,0,0]));
   const current=child;
   async function next(){
     if(closing||current!==child||phase!=='ready'||!queue.length)return;
     if(!requests.size){
       const [symbol,tf,to,depth]=queue.shift();
       const rows=await page(symbol,tf,to);
       if(current!==child)return;
       // Keep enough M1 history for exact two- and three-minute aggregation.
       if(rows.length&&tf==='1'&&depth<3)queue.push([symbol,tf,rows[0].time-1,depth+1]);
     }
     if(queue.length)warming=setTimeout(next,400);
   }
   warming=setTimeout(next,350);
 }
 async function query(p){
   const ticker=String(p.symbol||'').toUpperCase();
   const status={phase,count:symbols.size};
   if(p.op==='symbols')return {...status,symbols:[...symbols.values()]};
   if(p.op==='ticks'){
     lastClientTickPoll=Date.now();
     const wanted=new Set(String(p.symbol||'').split(',').slice(0,12).filter(Boolean));
     if(wanted.size)activeSymbols=wanted;
     for(const t of wanted)watch(t);
     maybeSnapQuotes();
     const since=Number(p.since)||0;
     return {...status,seq,quotes:[...wanted].map(t=>quotes.get(t)).filter(Boolean),
       ticks:live.filter(q=>q.seq>since&&wanted.has(q.ticker)&&q.time>Date.now()-60000)};
   }
   if(p.op!=='bars'||phase!=='ready'||!symbols.has(ticker)||!Object.hasOwn(steps,p.tf))return status;
   watch(ticker);
   const base=['2','3'].includes(p.tf)?'1':p.tf;
   const to=Math.max(0,Math.min(Date.now(),Math.trunc(Number(p.to)||0)));
   let rows=await page(ticker,base,to);
   // Fetch with the exact raw cursor, then aggregate once across page boundaries.
   // This shares the M1 cache with M2/M3 and avoids truncating a candle at a seam.
   if(base!==p.tf&&rows.length){
     const cutoff=Date.now()+9000;
     for(let i=0;i<Number(p.tf)&&Date.now()<cutoff;i++){
       if(rows.length>=Number(p.tf)*300+Number(p.tf)-1)break;
       const cursor=rows[0].time-1;
       const earlier=(await page(ticker,base,cursor)).filter(b=>b.time<=cursor);
       if(!earlier.length)break;
       rows=earlier.concat(rows);
     }
   }
   const bars=[];
   for(const b of rows){
     if(to&&b.time>to)continue;
     if(base===p.tf){bars.push(b);continue}
     const ms=steps[p.tf]*60000,time=Math.floor(b.time/ms)*ms,last=bars.at(-1);
     if(last?.time===time){last.high=Math.max(last.high,b.high);last.low=Math.min(last.low,b.low);last.close=b.close;last.volume+=b.volume}
     else bars.push({...b,time});
   }
   let out=bars.slice(-300);
   if(p.tf==='M'&&out.length>=2){
     const nowIdx=fxcmMonthIdx(Date.now());
     const missingRecent=out.some((b,i)=>i>0&&fxcmMonthIdx(b.time)-fxcmMonthIdx(out[i-1].time)>1&&fxcmMonthIdx(b.time)>=nowIdx-16);
     if(missingRecent){
       const daily=await page(ticker,'D',0);
       if(daily.length)out=mergeMissingMonths(out,daily).slice(-300);
     }
   }
   return {...status,bars:out};
 }
 start();
 return {query,close(){closing=true;clearTimeout(warming);clearInterval(snapTimer);clearTimeout(retry);clearTimeout(watchdog);child?.stdin.end('quit\n')}};
}

const feed=createFeed(true);
const server=createServer(async(req,res)=>{
 res.setHeader('Cache-Control','private, no-store');
 res.setHeader('Content-Type','application/json');
 const token=Buffer.from(req.headers.authorization||'');
 if(req.method!=='GET'||token.length!==auth.length||!timingSafeEqual(token,auth)){
   res.writeHead(403);return res.end('{}');
 }
 try{
   const url=new URL(req.url,'http://localhost');
   if(url.pathname!=='/api/fxcm/market'||url.search.length>1000)throw Error();
   const args=Object.fromEntries(url.searchParams);
   if(!['symbols','ticks','bars'].includes(args.op))throw Error();
   const body=JSON.stringify(await feed.query(args));
   if(body.length>1500&&/\bgzip\b/.test(req.headers['accept-encoding']||'')){
     res.setHeader('Content-Encoding','gzip');
     return res.end(gzipSync(body,{level:1}));
   }
   res.end(body);
 }catch{res.writeHead(400);res.end('{}')}
});
server.listen(45124,'127.0.0.1');
process.once('SIGTERM',()=>{feed.close();server.close();setTimeout(()=>process.exit(),1500).unref()});
