import {historyRanges} from './ranges.mjs';
import {historyCache} from './history-cache.mjs';
import {canonicalizeBars,isLiveTailStale} from './canonical-bars.mjs';
import {gzipSync} from 'node:zlib';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {join} from 'node:path';

const key=process.env.FEED_KEY, username=process.env.FXCM_USER, pass=process.env.FXCM_PASSWORD;
if(!key||key.length<32||!username||!pass||/[\r\n]/.test(username+pass))throw Error('Missing or invalid feed configuration');
const auth=Buffer.from('Bearer '+key);
const demo=Buffer.from(username+'\n'+pass+'\n');
delete process.env.FEED_KEY;
delete process.env.FXCM_USER;
delete process.env.FXCM_PASSWORD;
const seeds=['EURUSD','XAUUSD','BTCUSD'];
const steps={'1':1,'2':2,'3':3,'5':5,'15':15,'30':30,'60':60,'120':120,'240':240,D:1440,W:10080,M:43200};
import {repairMonths,monthIndex} from './altare-months.mjs';
export function createFeed(enabled=false) {
 const symbols=new Map(), quotes=new Map(), watches=new Set(), requests=new Map(), liveBySymbol=new Map();
 const cache=historyCache({
   fetchPage,
   expireOnRollover:true,
   quote:s=>watches.has(s)&&quotes.get(s),
   isStaleLive:(rows,tf,ticker,ts)=>isLiveTailStale(rows,tf,ts,ticker),
 });
 const archive=historyRanges({budget:130000});
 // Serve adjacent historical ranges even when a new candle has shifted the cursor.
 async function page(ticker,tf,to,depth=300,interactive=false){
   const k=ticker+'|'+tf;
   const closed=to>0&&to<Date.now()-(tf==='M'?32*86400000:steps[tf]*60000);
   if(closed){
     const hit=archive.read(k,to,depth);
     if(hit.length>=300)return hit;
   }
   // Intraday SDK responses stop at 300 candles. Fetch the adjacent
   // windows concurrently for a deep scroll, keeping live SDK slots free.
   // The cursors are hints only. Archive reads below require coverage
   // right up to the preceding timestamp, including across market breaks.
   const first=cache.page(ticker,tf,to);
   if(interactive&&closed&&depth>=600&&Number(tf)<=60&&requests.size<=4){
     const jobs=[];
     for(let i=1;i<=3&&i*300<depth;i++){
       const cursor=to-i*300*steps[tf]*60000;
       if(cursor<=0||archive.read(k,cursor,300).length>=300)continue;
       jobs.push(cache.page(ticker,tf,cursor));
     }
     if(jobs.length){
       let timer;
       await first;
       await Promise.race([Promise.all(jobs),new Promise(done=>{timer=setTimeout(done,300)})]);
       clearTimeout(timer);
     }
   }
   const rows=await first;
   if(!rows.length)return rows;
   if(rows.length>=depth)return rows;
   const older=archive.read(k,rows[0].time-1,depth-rows.length);
   return older.concat(rows);
 }
 let warming;
 let child, phase='offline', seq=0, id=0, closing=false, failures=0, retry, watchdog, lastClientTickPoll=0, lastSnapSent=0, lastPushTick=0, snapTimer, activeSymbols=new Set();
 const lastSymSnap=new Map();
 const isWeekendClosed=ms=>{
   const d=new Date(ms),dow=d.getUTCDay(),hr=d.getUTCHours(),min=d.getUTCMinutes();
   return (dow===5&&hr>=22)||dow===6||(dow===0&&(hr<21||(hr===21&&min<55)));
 };
 function maybeSnapQuotes(urgentSymbols=null){
   if(closing||!child||phase!=='ready'||!watches.size)return;
   const now=Date.now();
   if(isWeekendClosed(now))return;
   const idle=now-lastClientTickPoll>6000;
   const hasUrgent=Array.isArray(urgentSymbols)&&urgentSymbols.length>0;
   // Poll batched SNAPSHOT quotes immediately for newly watched symbols (coins/pairs with no push tick yet)
   // and every 500ms rotating fairly across active symbols stalled >0.8s so no pair ever freezes.
   if(!hasUrgent&&now-lastSnapSent<(idle?4000:500))return;
   lastSnapSent=now;
   const src=hasUrgent?urgentSymbols:idle?seeds:activeSymbols.size?[...activeSymbols]:[...watches].slice(-24);
   const names=src.filter(t=>{
     if(!watches.has(t)||!symbols.has(t))return false;
     if(now-(lastSymSnap.get(t)||0)<550)return false;
     return now-(quotes.get(t)?.time||0)>=800;
   }).sort((a,b)=>(lastSymSnap.get(a)||0)-(lastSymSnap.get(b)||0)).slice(0,12);
   if(names.length){
     for(const t of names)lastSymSnap.set(t,now);
     child.stdin.write('snap '+names.map(t=>symbols.get(t).name).join(' ')+'\n');
   }
 }
 const key=s=>s.replaceAll('/','').toUpperCase();
 function watch(ticker) {
   if(!symbols.has(ticker)||phase!=='ready')return;
   if(watches.delete(ticker)){watches.add(ticker);return}
   if(watches.size>=50){
     let oldest=null;
     for(const cand of watches){
       if(!activeSymbols.has(cand)){oldest=cand;break;}
     }
     if(!oldest)oldest=watches.values().next().value;
     watches.delete(oldest);
     child.stdin.write('unwatch '+symbols.get(oldest).name+'\n');
   }
   watches.add(ticker);
   child.stdin.write('watch '+symbols.get(ticker).name+'\n');
 }
 function finish(k,complete=false){
   const job=requests.get(k);if(!job)return;
   clearTimeout(job.timer);requests.delete(k);
   // Only the SDK end marker confirms that this window is complete.
   const rawRows=complete?[...job.rows.values()].filter(b=>!job.to||b.time<=job.to).sort((a,b)=>a.time-b.time):[];
   const rows=canonicalizeBars(rawRows,job.tf,job.ticker,{stripStaleFlatTail:job.to===0});
   const staleLive=job.to===0&&isLiveTailStale(rows,job.tf,Date.now(),job.ticker);
   const safe=job.to>0&&job.to<Date.now()-(job.tf==='M'?32*86400000:steps[job.tf]*60000);
   if(!staleLive)archive.put(job.ticker+'|'+job.tf,rows,safe?job.to:0);
   if(job.to===0&&rows.length){
     const lastBar=rows.at(-1),now=Date.now(),prevQ=quotes.get(job.ticker);
     if(lastBar&&Number.isFinite(lastBar.close)&&lastBar.close>0&&now-lastBar.time<120_000&&(!prevQ||now-prevQ.time>6_000)){
       const synth={ticker:job.ticker,time:now,bid:lastBar.close,ask:lastBar.close,seq:++seq,fromBar:true};
       quotes.set(job.ticker,synth);
       let ring=liveBySymbol.get(job.ticker);
       if(!ring){ring=[];liveBySymbol.set(job.ticker,ring);}
       ring.push(synth);
       if(ring.length>200)ring.splice(0,ring.length-160);
     }
   }
   job.resolve(rows);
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
     let ring=liveBySymbol.get(ticker);
     if(!ring){ring=[];liveBySymbol.set(ticker,ring);}
     ring.push(tick);
     if(ring.length>200)ring.splice(0,ring.length-160);
   }
   if(type==='bar'&&requests.has(s)){
     const [time,open,high,low,close,volume]=v.map(Number);
     if(time>0&&time<=Date.now()+2500&&low>0&&low<=Math.min(open,close)&&high>=Math.max(open,close))
       requests.get(s).rows.set(time,{time,open,high,low,close,volume:Math.max(0,volume||0)});
   }
   if(type==='end')finish(s,true);
 }
 function start(){
   if(!enabled||closing||child)return;
   phase='connecting';watches.clear();liveBySymbol.clear();quotes.clear();symbols.clear();cache.clear();
   child=spawn(process.env.JAVA_BIN,['-Djava.awt.headless=true','-Duser.timezone=UTC','-Xms32m','-Xmx192m','-XX:+UseG1GC','-cp','lib:lib/*','DemoFeed'],{stdio:['pipe','pipe','ignore'],env:{HOME:'/tmp',PATH:'/usr/bin:/bin'}});
   child.stdin.write(demo);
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
 const pendingBarQueue=[];
 function drainBarQueue(){
   while(requests.size<12 && pendingBarQueue.length && child && phase==='ready'){
     const item=pendingBarQueue.shift();
     item.start();
   }
 }
 function fetchPage(ticker,tf,to){
   if(!child || phase!=='ready')return Promise.resolve([]);
   const dispatch=(resolve)=>{
     const n=String(++id);
     requests.set(n,{ticker,tf,to,resolve:rows=>{resolve(rows);drainBarQueue()},rows:new Map(),timer:setTimeout(()=>{finish(n);drainBarQueue()},16000)});
     child.stdin.write(['bars',symbols.get(ticker).name,tf,to,n].join(' ')+'\n');
   };
   if(requests.size>=12){
     if(pendingBarQueue.length>=24)return Promise.resolve([]);
     return new Promise(resolve=>{
       pendingBarQueue.push({
         start(){if(!child||phase!=='ready'){resolve([]);return;}dispatch(resolve);}
       });
     });
   }
   return new Promise(dispatch);
 }
 // Warm one SDK request at a time. Only a foreground read can extend
 // the lookahead beyond the startup budget, never a speculative read.
 let queue=[],running=false;
 function enqueue(symbol,tf,to,left,priority){
   if(left<=0||queue.length>=48||!symbols.has(symbol))return;
   const k=symbol+'|'+tf;
   if(to){
     const cached=archive.read(k,to,left);
     if(cached.length>=left)return;
     if(cached.length){to=cached[0].time-1;left-=cached.length}
   }
   if(queue.some(x=>x.k===k&&x.to===to))return;
   queue[priority?'unshift':'push']({symbol,tf,to,left,k});
   if(!running){running=true;warming=setTimeout(next,160)}
 }
 async function next(){
   if(closing||phase!=='ready'){running=false;return}
   if(!requests.size&&queue.length){
     const current=child,{symbol,tf,to,left}=queue.shift();
     const rows=await page(symbol,tf,to,Math.min(6000,left));
     if(current!==child)return;
     if(rows.length&&(!to||rows[0].time<=to))enqueue(symbol,tf,rows[0].time-1,left-rows.length,false);
   }
   if(queue.length)warming=setTimeout(next,250);
   else running=false;
 }
 function prime(){
   clearTimeout(warming);queue=[];running=false;
   for(const tf of ['1','15','D','5','60','240','30','M','W','120']){
     for(const symbol of ['XAUUSD','EURUSD','BTCUSD']){
       enqueue(symbol,tf,0,['M','W','D'].includes(tf)?300:symbol==='XAUUSD'?2700:1200,false);
     }
   }
 }
 const dailyWindows=new Map();
 async function monthSource(ticker){
   const t=Date.now(),old=dailyWindows.get(ticker);
   if(old&&old.child===child&&t-old.at<600000&&monthIndex(old.at)===monthIndex(t))return old.rows;
   const current=child,rows=await page(ticker,'D',0,300);
   if(rows.length&&current===child){
     if(dailyWindows.size>=24)dailyWindows.delete(dailyWindows.keys().next().value);
     dailyWindows.set(ticker,{rows,at:t,child});
   }
   return rows;
 }
 async function query(p){
   const ticker=String(p.symbol||'').toUpperCase();
   const status={phase,count:symbols.size};
   if(p.op==='symbols')return {...status,symbols:[...symbols.values()]};
   if(p.op==='ticks'){
     lastClientTickPoll=Date.now();
     const wanted=new Set(String(p.symbol||'').split(',').slice(0,24).filter(Boolean));
     if(wanted.size)activeSymbols=wanted;
     const urgent=[];
     for(const t of wanted){
       watch(t);
       const q=quotes.get(t);
       if(!q||Date.now()-q.time>=6000)urgent.push(t);
     }
     maybeSnapQuotes(urgent.length?urgent:null);
     const since=Number.isFinite(Number(p.since))?Math.max(0,Number(p.since)):0;
     const cutoff=Date.now()-60000;
     const ticks=[];
     for(const t of wanted){
       const ring=liveBySymbol.get(t);
       if(!ring)continue;
       for(let i=ring.length-1;i>=0;i--){
         const q=ring[i];
         if(q.seq<=since||q.time<=cutoff)break;
         ticks.push(q);
       }
     }
     ticks.sort((a,b)=>a.seq-b.seq);
     return {...status,seq,quotes:[...wanted].map(t=>quotes.get(t)).filter(Boolean),ticks};
   }
   if(p.op!=='bars'||phase!=='ready'||!symbols.has(ticker)||!Object.hasOwn(steps,p.tf))return status;
   watch(ticker);
   const base=['2','3'].includes(p.tf)?'1':p.tf;
   const to=Math.max(0,Math.min(Date.now(),Math.trunc(Number(p.to)||0)));
   const depth=Math.min(2400,Math.max(300,Math.trunc(Number(p.depth)||300)));
   const mult=base===p.tf?1:Number(p.tf);
   // Start independent daily and monthly requests together, with a shared
   // daily window that only expires on a new trading day or reconnect.
   const daily=p.tf==='M'&&!to?monthSource(ticker):null;
   let rows=await page(ticker,base,to,depth*mult+mult-1,true);
   // FXCM Demo randomly routes CFD commodities/indices (USOIL, UKOIL, NAS100) to a
   // stale rollover node on to=0; rescue with alternate end cursors before returning.
   if(!to&&!['D','W','M'].includes(p.tf)&&isLiveTailStale(rows,base,Date.now(),ticker)&&requests.size<9){
     for(const offMs of [1500,65000,185000]){
       const alt=await page(ticker,base,Date.now()-offMs,depth*mult+mult-1,true);
       if(alt.length>=20&&!isLiveTailStale(alt,base,Date.now(),ticker)){rows=alt;break;}
       if(alt.length>0&&(alt.at(-1).time>(rows.at(-1)?.time||0)))rows=alt;
     }
   }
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
   if(rows.length&&depth>300&&p.tf!=='M'&&p.tf!=='W'){
     // Prioritize the active chart over idle warmups. A batch remains
     // bounded even when the user scrolls through years of history.
     enqueue(ticker,base,rows[0].time-1,to?2400:['1','5','15'].includes(base)?3600:1200,true);
   }
   const bars=[];
   for(const b of rows){
     if(to&&b.time>to)continue;
     if(base===p.tf){bars.push(b);continue}
     const ms=steps[p.tf]*60000,time=Math.floor(b.time/ms)*ms,last=bars.at(-1);
     if(last?.time===time){last.high=Math.max(last.high,b.high);last.low=Math.min(last.low,b.low);last.close=b.close;last.volume+=b.volume}
     else bars.push({...b,time});
   }
   // An incomplete leftmost aggregate must not replace a full M2/M3 candle.
   if(mult>1&&bars.length>1&&bars[0].time<rows[0].time)bars.shift();
   let out=bars.slice(-depth);
   if(daily&&out.length>=2)out=repairMonths(out,await daily).slice(-depth);
   return {...status,bars:out};
 }
 start();
 return {query,health:()=>({phase,quotes:[quotes.get('XAUUSD')]}),close(){closing=true;clearTimeout(warming);clearInterval(snapTimer);clearTimeout(retry);clearTimeout(watchdog);child?.stdin.end('quit\n')}};
}

const feed=createFeed(true);
// Shared pre-serialized / pre-gzipped response cache so 1,000 concurrent users
// polling the same symbol/timeframe share a single serialization & compression pass.
const respCache=new Map();
const respInflight=new Map();
const MAX_RESP_CACHE=160;
const rateBuckets=new Map();
function allowClientIp(ip){
 const now=Date.now();
 let b=rateBuckets.get(ip);
 if(!b||now-b.start>=10000){
  if(rateBuckets.size>4096){for(const [k,v] of rateBuckets){if(now-v.start>=10000)rateBuckets.delete(k);}}
  b={start:now,count:0};rateBuckets.set(ip,b);
 }
 b.count++;
 return b.count<=120;
}
function putRespCache(k,entry){
 respCache.delete(k);respCache.set(k,entry);
 if(respCache.size>MAX_RESP_CACHE)respCache.delete(respCache.keys().next().value);
}
const server=createServer(async(req,res)=>{
 res.setHeader('Cache-Control','private, no-store');
 res.setHeader('Content-Type','application/json');
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('X-Frame-Options','DENY');
 res.setHeader('Referrer-Policy','no-referrer');
 if(req.method==='GET'&&req.url==='/healthz'){
   const state=feed.health();
   const quote=state.quotes[0];
   return res.end(JSON.stringify({phase:state.phase,ageSeconds:quote?Math.round((Date.now()-quote.time)/1000):null}));
 }
 const token=Buffer.from(req.headers.authorization||'');
 if(req.method!=='GET'||token.length!==auth.length||!timingSafeEqual(token,auth)){
   res.writeHead(403);return res.end('{}');
 }
 const ip=String(req.headers['cf-connecting-ip']||req.socket.remoteAddress||'unknown').slice(0,64);
 if(!allowClientIp(ip)){
   res.setHeader('Retry-After','2');
   res.writeHead(429);return res.end('{"phase":"rate-limited"}');
 }
 try{
   const url=new URL(req.url,'http://localhost');
   if(url.pathname!=='/api/fxcm/market'||url.search.length>1000)throw Error();
   const args=Object.fromEntries(url.searchParams);
   if(!['symbols','ticks','bars'].includes(args.op))throw Error();
   if(args.symbol&&!/^[A-Za-z0-9.,_-]{1,220}$/.test(args.symbol))throw Error();
   if(args.tf&&!Object.hasOwn(steps,args.tf))throw Error();
   if(args.since&&!/^\d{1,16}$/.test(args.since))throw Error();
   if(args.to&&!/^\d{1,16}$/.test(args.to))throw Error();
   if(args.depth&&!/^\d{1,5}$/.test(args.depth))throw Error();
   const wantsGzip=/\bgzip\b/.test(req.headers['accept-encoding']||'');
   const canCache=args.op==='symbols'||args.op==='bars';
   const cacheKey=canCache?`${args.op}|${args.symbol||''}|${args.tf||''}|${args.to||'0'}|${args.depth||'300'}`:'';
   const now=Date.now();
   if(canCache){
     const hit=respCache.get(cacheKey);
     if(hit&&now<hit.expires){
       if(wantsGzip&&hit.gz){res.setHeader('Content-Encoding','gzip');return res.end(hit.gz);}
       return res.end(hit.body);
     }
   }
   let job=canCache?respInflight.get(cacheKey):null;
   if(!job){
     job=(async()=>{
       const payload=await feed.query(args);
       const body=JSON.stringify(payload);
       const gz=body.length>1500?gzipSync(body,{level:1}):null;
       if(canCache&&payload?.phase==='ready'){
         const toNum=Number(args.to)||0;
         const ttl=args.op==='symbols'?60_000:(toNum>0&&toNum<Date.now()-86400000?300_000:1_200);
         putRespCache(cacheKey,{body,gz,expires:Date.now()+ttl});
       }
       return {body,gz};
     })().finally(()=>{if(canCache)respInflight.delete(cacheKey);});
     if(canCache)respInflight.set(cacheKey,job);
   }
   const {body,gz}=await job;
   if(wantsGzip&&gz){
     res.setHeader('Content-Encoding','gzip');
     return res.end(gz);
   }
   res.end(body);
 }catch{res.writeHead(400);res.end('{}')}
});
server.headersTimeout=10_000;
server.requestTimeout=20_000;
server.keepAliveTimeout=65_000;
server.listen(Number(process.env.PORT||8080),'0.0.0.0');
process.once('SIGTERM',()=>{feed.close();server.close();setTimeout(()=>process.exit(),1500).unref()});
