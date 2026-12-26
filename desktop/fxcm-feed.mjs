import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {monthIndex} from './fxcm/altare-months.mjs';
import {calendarHistory,monthlyPreview} from './fxcm/calendar-history.mjs';
import {historyReader} from './fxcm/history-reader.mjs';
import {historyStore} from './fxcm/history-store.mjs';
import {createTickStream} from './fxcm/tick-stream.mjs';
import {
  TF_MINUTES,
  tfStepMs,
  isPhantomWeekendStub,
  isFlatZeroVolBar as isFlatBar,
  medianClose,
  stripOutlierStubsAgainstRef,
  canonicalizeBars,
  isLiveTailStale,
  healStaleLiveTail,
  resolveFeedEndpoint,
  describeFeedHost,
  nyTradingDayIndex,
  nyTradingWeekIndex,
  nyTradingMonthIndex,
  classifyBarGap,
  connectedSuffix,
  connectedPrefix,
  fxcmBucketTime,
  fxcmPeriodEnd,
} from './fxcm/canonical-bars.mjs';
import {join,dirname} from 'node:path';
import {homedir} from 'node:os';

export { isPhantomWeekendStub };

// Azure Central India ForexConnect C++ + SQLite WAL VPS is the default backend.
// An explicit NC_FXCM_FEED_URL env var may still override it for testing or custom private hosts.
const DEFAULT_AZURE_ENDPOINT='https://20.219.188.206.nip.io/api/fxcm/market';
const customEndpoint=String(process.env.NC_FXCM_FEED_URL||'').trim();
const endpoint=resolveFeedEndpoint(customEndpoint,DEFAULT_AZURE_ENDPOINT);
const fxcmDir=join(homedir(),'Library/Application Support/NoobChart/FXCM');
const keyPath=join(fxcmDir,'azure.key');
const metaPath=join(fxcmDir,'azure.symbols-v1');

function sanitizeAndSortBars(rows, tf = '', symbol = '') {
  return canonicalizeBars(rows, tf, symbol);
}

// The server's SSE tick route sits next to the market route on the same scheme, host and port.
// Any other endpoint shape has no known stream, so it returns '' and the feed keeps HTTPS polling.
const MARKET_PATH='/api/fxcm/market', STREAM_PATH='/api/fxcm/stream';
export function streamEndpointFor(marketEndpoint){
  try{
    const u=new URL(String(marketEndpoint||''));
    if(!u.pathname.endsWith(MARKET_PATH))return '';
    u.pathname=u.pathname.slice(0,-MARKET_PATH.length)+STREAM_PATH;
    u.search='';u.hash='';
    return u.toString();
  }catch{return ''}
}

// The WebView receives only quotes and bars. FXCM credentials stay strictly on the Azure VPS.
export function createFeed(enabled=false) {
  let key='';
  if(enabled)try{key=readFileSync(keyPath,'utf8').trim()}catch{}
  const pending=new Map(), lastQuotes=new Map(), lastGoodLive=new Map();
  // Same rule for HTTPS quotes and stream ticks: a valid bid that is not older than the held quote.
  const rememberQuote=qt=>{
    if(qt?.ticker&&Number.isFinite(qt.bid)&&qt.bid>0&&qt.time>=(lastQuotes.get(qt.ticker)?.time||0))lastQuotes.set(qt.ticker,qt);
  };
  // Tick stream (design.md §7): `tickMeta` is { phase, count } from the latest HTTPS `ticks`
  // response. Until one arrives the stream answers nothing, so the first poll always uses HTTPS.
  let tickStream=null, tickMeta=null;
  const rememberGoodLive=(symbol,tf,bars)=>{
    if(!Array.isArray(bars)||bars.length<20||isLiveTailStale(bars,tf,Date.now(),symbol))return;
    const k=symbol+'|'+tf;
    lastGoodLive.delete(k);
    lastGoodLive.set(k,{bars,at:Date.now()});
    if(lastGoodLive.size>64)lastGoodLive.delete(lastGoodLive.keys().next().value);
  };
  const readGoodLive=(symbol,tf,maxAgeMs=120_000)=>{
    const hit=lastGoodLive.get(symbol+'|'+tf);
    if(!hit||Date.now()-hit.at>maxAgeMs||isLiveTailStale(hit.bars,tf,Date.now(),symbol))return null;
    return hit.bars;
  };
  // Priority semaphore for Altare bar calls so bursts never hit Altare's requests.size>=12 silent drop cliff.
  let activeFg=0, activeBg=0;
  const fgQueue=[], bgQueue=[];
  function pumpBars(){
    while(activeFg<5 && fgQueue.length){
      const job=fgQueue.shift();
      activeFg++;
      job.run().finally(()=>{activeFg--;pumpBars()});
    }
    while(activeBg<1 && activeFg<3 && fgQueue.length===0 && bgQueue.length){
      const job=bgQueue.shift();
      activeBg++;
      job.run().finally(()=>{activeBg--;pumpBars()});
    }
  }
  function scheduleBar(isBg, fn){
    return new Promise((resolve,reject)=>{
      const job={run:()=>fn().then(resolve,reject)};
      (isBg?bgQueue:fgQueue).push(job);
      pumpBars();
    });
  }
  const telemetry={
    fxcm:{lastOp:'',lastAt:0,lastMs:0,lastPhase:'init',lastSeq:0,lastQuoteAgeSec:null,ok:0,err:0},
  };
  function note(slot,op,ms,data){
    const s=telemetry[slot];if(!s)return;
    s.lastOp=op;s.lastAt=Date.now();s.lastMs=ms;
    s.lastPhase=data?.phase||'offline';
    if(data?.phase==='ready'){
      s.ok++;
      if(Number.isFinite(data.seq))s.lastSeq=data.seq;
      const q=(data.quotes||[])[0];
      if(q?.time)s.lastQuoteAgeSec=Math.round((Date.now()-q.time)/1000);
      for(const qt of data.quotes||[])rememberQuote(qt);
    }else s.err++;
  }
  async function page(p,timeout=9500){
    if(!/^[a-f0-9]{64}$/.test(key))return {phase:enabled?'unpaired':'offline'};
    if(!['symbols','ticks','bars'].includes(p.op))return {phase:'invalid'};
    const params=new URLSearchParams();
    for(const k of ['op','symbol','tf','since','to','depth'])if(p[k]!=null)params.set(k,p[k]);
    const url=endpoint+'?'+params;
    if(pending.has(url))return pending.get(url);
    const exec=async()=>{
      const t0=Date.now();
      try{
        const r=await fetch(url,{
          headers:{Authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(timeout)
        });
        const d=r.ok?await r.json():{phase:r.status===403?'unpaired':'offline'};
        if(p.op==='bars'&&d?.phase==='ready'&&Array.isArray(d.bars)){
          const origLen=d.bars.length, origFirst=d.bars[0]?.time;
          const q=lastQuotes.get(p.symbol);
          d.bars=canonicalizeBars(d.bars,p.tf,p.symbol,{refPrice:q?.bid||0});
          if(!d.bars.length&&origLen>0&&origLen<=2&&Number.isFinite(origFirst))d.droppedStubTime=origFirst;
        }
        if(p.op==='ticks'&&tickStream){
          tickMeta={phase:d?.phase,count:d?.count};
          if(d?.phase==='ready')tickStream.seedQuotes(d.quotes,d.seq);
        }
        note('fxcm',p.op,Date.now()-t0,d);
        return d;
      }catch{
        const d={phase:'offline'};note('fxcm',p.op,Date.now()-t0,d);return d;
      }
    };
    const isBg=p.op==='bars'&&Boolean(p.prefetch||p.warm);
    const request=(p.op==='bars'?scheduleBar(isBg,exec):exec()).finally(()=>pending.delete(url));
    pending.set(url,request);
    return request;
  }
  const hasFeed=()=>enabled&&/^[a-f0-9]{64}$/.test(key);
  // Only the engine opens the stream, with the same bearer key as the HTTPS feed.
  const streamUrl=hasFeed()?streamEndpointFor(endpoint):'';
  if(streamUrl){
    try{tickStream=createTickStream({url:streamUrl,key,onTick:rememberQuote})}catch{tickStream=null}
  }
  const localTicks=tickStream?p=>hasFeed()?tickStream.answer(p,tickMeta):null:undefined;
  const store=historyStore(dirname(keyPath));
  const history=historyReader(calendarHistory(page,{store}),{store});
  const charts=recentCharts(paired,Date.now,true,sym=>lastQuotes.get(sym)?.bid||0,(sym,tf,from,end,lim)=>history.readForward(sym,tf,from,end,lim),localTicks);
  function paired(p,timeout){
    if(!hasFeed())return Promise.resolve({phase:enabled?'unpaired':'offline'});
    return history.page(p,timeout);
  }
  let meta;
  const backends=()=>[
    {
      id:'fxcm',
      label:'FXCM',
      source:describeFeedHost(endpoint),
      phase:/^[a-f0-9]{64}$/.test(key)?'ready':'unpaired',
    },
  ];
  async function healLive(bars,tf,symbol,limit){
    // A stale SDK page can trigger four serial lower-TF calls. Request the
    // smallest and next lower page together, sharing pending chart loads.
    const fastMinute=Number(tf)>=15&&isLiveTailStale(bars,tf,Date.now(),symbol)
      ?charts.query({op:'bars',symbol,tf:'1',to:0,limit:300}).catch(()=>null):null;
    const healed=await healStaleLiveTail(bars,tf,symbol,async(helperTf,neededLimit=300)=>{
      const lr=helperTf==='1'&&fastMinute?await fastMinute:await charts.query({op:'bars',symbol,tf:helperTf,to:0,limit:neededLimit});
      const rows=Array.isArray(lr?.bars)?lr.bars:[];
      if(rows.length&&!isLiveTailStale(rows,helperTf,Date.now(),symbol)){
        rememberGoodLive(symbol,helperTf,rows);
        return rows;
      }
      // FXCM Demo flaps individual TFs back to Dec 18 between calls; reuse a recent (<120s)
      // verified live snapshot of helperTf so higher TFs never collapse back to Dec 18.
      return readGoodLive(symbol,helperTf)||rows;
    },{limit});
    return healed;
  }
  // Re-read the live bid after *all* awaits, including disk previews,
  // rollover probes and open-ended cache refreshes. Never mutate history.
  async function query(p){
    const result=await request(p);
    if(!['M','W','D'].includes(p.tf)||!['bars','preview','warm'].includes(p.op)||Number(p.to)||p.anchor==='from')return result;
    const q=lastQuotes.get(p.symbol),tail=result?.bars?.at(-1);
    if(!tail||!q||!(q.time<=Date.now()+1000&&Date.now()-q.time<18000))return result;
    const same=p.tf==='M'?nyTradingMonthIndex(q.time)===nyTradingMonthIndex(tail.time)
      :p.tf==='W'?nyTradingWeekIndex(q.time)===nyTradingWeekIndex(tail.time)
      :nyTradingDayIndex(q.time)===nyTradingDayIndex(tail.time);
    if(!same)return result;
    const bar={...tail,close:q.bid,high:Math.max(tail.high,q.bid),low:Math.min(tail.low,q.bid)};
    return {...result,bars:[...result.bars.slice(0,-1),bar]};
  }
  async function request(p){
    if(p.op==='backends')return {phase:hasFeed()?'ready':'offline',backends:backends()};
    // Speculative requests share foreground work, but never change the saved chart.
    if(p.op==='warm'&&Object.hasOwn(TF_MINUTES,p.tf)&&/^[A-Z0-9._-]{1,48}$/.test(p.symbol))
      return charts.query({op:'bars',symbol:p.symbol,tf:p.tf,to:0,limit:300,warm:true});
    if(p.op==='preview'&&hasFeed()&&Object.hasOwn(TF_MINUTES,p.tf)&&/^[A-Z0-9._-]{1,48}$/.test(p.symbol)){
      const snap=await history.currentSnapshot(p.symbol,p.tf,p.limit);
      if(!snap.length&&p.tf==='M'){
        const quote=lastQuotes.get(p.symbol);
        if(!quote||Date.now()-quote.time>=12000)await page({op:'ticks',symbol:p.symbol,since:0},1800);
        return {bars:await monthlyPreview(store,p.symbol,lastQuotes.get(p.symbol),p.limit)};
      }
      if(!snap.length||isLiveTailStale(snap,p.tf,Date.now(),p.symbol))return {bars:[]};
      return {bars:snap};
    }
    if(p.op==='symbols'&&hasFeed()&&meta&&Date.now()-meta.at<86400000)return {...meta.data,backends:backends()};
    if(p.op==='bars'&&!Number(p.to)&&!Number(p.from)&&meta&&
        Object.hasOwn(TF_MINUTES,p.tf)&&meta.data.symbols.some(s=>s.ticker===p.symbol)&&
        (meta.symbol!==p.symbol||meta.tf!==p.tf)&&Number(p.limit||300)>=100){
      meta.symbol=p.symbol;meta.tf=p.tf;
      try{writeFileSync(metaPath,JSON.stringify(meta),{mode:0o600})}catch{}
    }
    if(p.op==='bars'&&!Number(p.to)&&!Number(p.from)&&p.limit==='3'&&Object.hasOwn(TF_MINUTES,p.tf)){
      // A rollover must bypass the 2.5s response cache for this timeframe.
      const d=await paired({op:'bars',symbol:p.symbol,tf:p.tf,to:0,compact:true},5200);
      if(d?.phase==='ready'&&Array.isArray(d.bars)&&d.bars.length){
        const healed=await healLive(d.bars,p.tf,p.symbol,300);
        return {...d,bars:healed.slice(-3),...(healed!==d.bars?{healedFromLower:true}:{})};
      }
      return {...d,bars:d.bars?.slice(-3)};
    }
    const res=await charts.query(p);
    if(p.op==='bars'&&!Number(p.to)&&!Number(p.from)&&p.anchor!=='from'&&res?.phase==='ready'&&Array.isArray(res.bars)&&res.bars.length&&Object.hasOwn(TF_MINUTES,p.tf)){
      const lim=Math.max(1,Math.min(2400,Math.trunc(Number(p.limit)||300)));
      if(!isLiveTailStale(res.bars,p.tf,Date.now(),p.symbol)){
        rememberGoodLive(p.symbol,p.tf,res.bars);
      }else{
        const recent=readGoodLive(p.symbol,p.tf);
        if(recent)return {...res,bars:recent.slice(-lim),reusedLive:true};
      }
      const healed=await healLive(res.bars,p.tf,p.symbol,lim);
      if(healed!==res.bars){
        rememberGoodLive(p.symbol,p.tf,healed);
        return {...res,bars:healed,healedFromLower:true};
      }
    }
    return p.op==='symbols'?{...res,backends:backends()}:res;
  }
  // Establish the connection and fetch metadata while WebKit loads the chart.
  if(enabled&&hasFeed()){
    // Persist only the instrument list and last chart selection. Always request fresh prices.
    try{
      const m=JSON.parse(readFileSync(metaPath,'utf8'));
      if(m.at<=Date.now()&&Date.now()-m.at<86400000&&m.data?.symbols?.length&&
         Object.hasOwn(TF_MINUTES,m.tf)&&m.data.symbols.some(s=>s.ticker===m.symbol))meta=m;
    }catch{}
    void charts.query({op:'symbols'}).then(data=>{
      if(!hasFeed()||data.phase!=='ready'||!data.symbols?.length)return;
      meta={at:Date.now(),data,symbol:meta?.symbol||'XAUUSD',tf:meta?.tf||'1'};
      try{writeFileSync(metaPath,JSON.stringify(meta),{mode:0o600})}catch{}
    });
    const symbol=meta?.symbol||'XAUUSD',active=meta?.tf||'1';
    void charts.query({op:'bars',symbol,tf:active,to:0});
    void (async()=>{
      for(const tf of ['1','5','15']){
        if(!hasFeed()||meta?.symbol&&meta.symbol!==symbol)break;
        if(tf!==active)await charts.query({op:'bars',symbol,tf,to:0});
      }
    })().catch(()=>{});
  }
  // Loopback gap diagnostic (/fxcm-diag, design section 9). `rawPage` is the HTTPS bars read
  // before calendar repair and the history-reader cut, always on the background bar queue.
  // `quoteBid` is the latest held bid. Neither exposes the credential, the endpoint or a URL.
  const rawPage=(p,timeout=9500)=>p?.op==='bars'&&hasFeed()
    ?page({op:'bars',symbol:p.symbol,tf:p.tf,to:p.to,prefetch:true},timeout)
    :Promise.resolve({phase:p?.op!=='bars'?'invalid':enabled?'unpaired':'offline'});
  const quoteBid=sym=>{const bid=lastQuotes.get(sym)?.bid;return Number.isFinite(bid)&&bid>0?bid:null};
  return {query,ready:()=>hasFeed(),rawPage,quoteBid,status:()=>({backends:backends(),telemetry,...(tickStream?{stream:tickStream.status()}:{})}),close(){tickStream?.close();tickMeta=null;key='';pending.clear();lastQuotes.clear();lastGoodLive.clear();fgQueue.length=0;bgQueue.length=0;history.close();charts.close()}};
}

// Per-engine cache shared by app windows. No session keys or quotes on disk.
// Current prices always come through the uncached tick channel.
// `localTicks(p)` (optional, sync or async) answers `ticks` polls from the engine's stream buffer
// in the same response format; null or an error falls back to page(p) over HTTPS.
export function recentCharts(page,now=Date.now,altare=false,quotePrice=null,readForward=null,localTicks=null){
  const saved=new Map(),pending=new Map(),fresh=new Map(),emptyHist=new Map();
  let catalog,closed=false;
  const remember=(k,data)=>{
    saved.delete(k);
    saved.set(k,data);
    if(saved.size>128)saved.delete(saved.keys().next().value);
  };
  const rememberEmpty=(k,data)=>{
    emptyHist.delete(k);
    emptyHist.set(k,{data,at:now()});
    if(emptyHist.size>64)emptyHist.delete(emptyHist.keys().next().value);
  };
  async function query(p){
    if(closed)return {phase:'offline'};
    if(p.op==='ticks'){
      let res=null;
      if(typeof localTicks==='function'){
        try{res=await localTicks(p)}catch{res=null}
        if(!res||typeof res!=='object')res=null;
      }
      res??=await page(p);
      for(const q of res.quotes||[]){
        if(now()-q.time<60000)fresh.set(q.ticker,now());
      }
      return res;
    }
    if(p.op==='symbols'){
      if(catalog&&now()-catalog.at<600000)return catalog.data;
      const data=await page({op:'symbols'});
      if(data.phase==='ready'&&data.symbols?.length)catalog={data,at:now()};
      return data;
    }
    if(p.op!=='bars')return {phase:'invalid'};
    const to=Math.max(0,Math.trunc(Number(p.to)||0));
    const from=Math.max(0,Math.trunc(Number(p.from)||0));
    const limit=Math.max(1,Math.min(2400,Math.trunc(Number(p.limit)||300)));
    const anchor=p.anchor==='from'?'from':'to';
    const key=JSON.stringify(
      from===0&&limit===300&&anchor==='to'
        ?[p.symbol,p.tf,to]
        :[p.symbol,p.tf,to,from,limit,anchor]
    );
    const hit=saved.get(key);
    if(hit){
      const age=now()-hit.at;
      const backfill=to>0&&to<now()-86400000;
      const histWindow=to>0&&to<now()-6*3600000;
      const quiet=hit.last<now()-3600000 && (fresh.get(p.symbol)||0)<now()-60000;
      const ttl=backfill?3600000:histWindow?1800000:quiet?30000:2500;
      if(age>=0&&age<ttl){
        remember(key,hit);
        return hit.data;
      }
    }
    if(to>0&&to<now()-86400000){
      const emptyHit=emptyHist.get(key);
      if(emptyHit&&now()-emptyHit.at<600000)return emptyHit.data;
    }
    if(pending.has(key))return pending.get(key);
    // Request full depth=2400 on Replay forward loads too so one round-trip populates
    // the entire playback runway in RAM & disk instead of stopping at 127–300 bars.
    const remoteArgs={op:'bars',symbol:p.symbol,tf:p.tf,to,want:limit,compact:anchor!=='from'&&limit<=120,...(p.warm?{warm:true}:{})};
    const firstMonth=altare&&p.tf==='M'&&!to&&!from&&anchor==='to'&&limit<=300;
    const job=loadHistory(page,remoteArgs,{from,limit,anchor,now,firstMonth,quotePrice,readForward}).then(data=>{
      // A pending answer (the server could not verify a range this time) is never cached, so the
      // next request asks again; in particular it is never remembered as no data.
      if(closed||data?.pending)return data;
      if(data.phase==='ready'){
        if(data.bars?.length){
          const liveTicks=(fresh.get(p.symbol)||0)>=now()-60000;
          const staleLive=!to&&!from&&liveTicks&&isLiveTailStale(data.bars,p.tf,now(),p.symbol);
          if(!staleLive)remember(key,{data,at:now(),last:data.bars.at(-1).time});
        }else if(to>0&&to<now()-86400000&&data.noData){
          rememberEmpty(key,data);
        }
      }
      return data;
    }).finally(()=>pending.delete(key));
    pending.set(key,job);
    return job;
  }
  return {query,close(){closed=true;catalog=null;pending.clear();saved.clear();fresh.clear();emptyHist.clear()}};
}

// Forward-anchored replay fetch: ensures the returned ascending slice starts AT `from`
// instead of silently returning the last 300 bars ending far in the future.
async function loadForwardHistory(page,args,from,limit,deadline,nowFn,readForward=null){
  const toLimit=Number(args.to)||0;
  const endBound=toLimit>0?Math.min(nowFn(),toLimit):nowFn();
  if(endBound<=from)return {phase:'ready',bars:[],noData:true};
  // Serve Replay forward windows straight from RAM/disk historyRanges in <2ms!
  if(typeof readForward==='function'){
    const cached=await readForward(args.symbol,args.tf,from,endBound,limit).catch(()=>[]);
    // readForward starts inside a stored page that covers `from`, so cached[0] is the first bar
    // at or after it. Stored pages never span a hole; the cut is a guard for the joins between them.
    const cut=cached.length?connectedPrefix(cached,{from,tf:args.tf,symbol:args.symbol}):null;
    if(cut&&cut.gapAfter!=null&&cut.rows.length<limit){
      return {phase:'ready',bars:cut.rows,noData:cut.rows.length===0,gapAfter:cut.gapAfter};
    }
    if(cached.length>=limit){
      return {phase:'ready',bars:cached.slice(0,limit),noData:false};
    }
  }
  const step=tfStepMs(args.tf);
  // Request a wider forward window (up to 1200 bars per probe) so Replay jumps past
  // weekends/closures and fills the full requested runway in 1–2 calls instead of 4–10.
  const span=step*Math.min(2400,Math.max(299,limit+300));
  let probeTo=Math.min(endBound,from+span),stride=span;
  let firstMeta,rows=[],rewind=false;
  // Trading holes (design section 8). Every probe is a to-anchored read (the newest bars at or
  // before probeTo), so a page that reaches back to `from` holds every stored bar in
  // [from, probeTo]. Two facts follow from such pages:
  //   - lo: no bar exists in [from, lo] (pages that held nothing at or after `from`);
  //   - after a page that does not have to rewind, rows[0] is the first bar at or after `from`.
  // connectedPrefix runs only then, so a page that starts late after a closure is never mistaken
  // for a hole. When the empty range [from, lo] already spans a hole, the prefix is empty, and
  // the probe searches for where data resumes (gapAfter) instead of walking back page by page.
  // Pending server answers (range not verified) prove nothing and are passed through.
  let lo=from-1,hi=Infinity,holeKnown=false,pending=false;
  const tf=args.tf,symbol=args.symbol;
  const meta=()=>{
    const m={...(firstMeta||{phase:'ready'})};
    delete m.gapBefore;delete m.gapFrom;delete m.gapAfter;delete m.pending;
    return m;
  };
  const withPending=out=>pending?{...out,noData:false,pending:true}:out;
  const holeAnswer=(prefix,gapAfter)=>{
    if(prefix.length>=limit)return withPending({...meta(),bars:prefix.slice(0,limit),noData:false});
    const out={phase:'ready',bars:prefix.slice(0,limit),noData:prefix.length===0,gapAfter};
    return pending?{...out,noData:false,pending:true}:out;
  };
  const maxAttempts=()=>holeKnown?24:10;
  // True when no FXCM bucket starts in [from, first): a bar at or after `from` cannot precede it.
  const fromBucket=fxcmBucketTime(from,tf);
  const startsAtFirstBar=first=>first<=from||(fromBucket<from&&fxcmPeriodEnd(from,tf)>=first);
  for(let attempt=0;attempt<maxAttempts()&&Date.now()+700<deadline;attempt++){
    const res=await page({...args,to:probeTo,dir:'forward'},Math.min(deadline-Date.now(),7000));
    if(res?.phase&&res.phase!=='ready')return res;
    firstMeta??=res;
    const sure=!res?.pending;
    if(!sure)pending=true;
    const pageRows=sanitizeAndSortBars(res?.bars||[],args.tf,args.symbol).filter(b=>b.time<=probeTo);
    rows=sanitizeAndSortBars(pageRows.concat(rows),args.tf,args.symbol).filter(b=>b.time>=from&&b.time<=endBound);
    // The fixed server cuts a page at the newest hole and names the older era's newest bar
    // (gapFrom). When that bar is at or after `from` and not held yet, bars exist up to gapFrom
    // that this page did not carry, so neither it, an empty answer nor a gap in the rows held so
    // far proves a hole before gapFrom: fetch the older era with a cursor at gapFrom first.
    const gapFromAt=res?.gapFrom==null?NaN:Number(res.gapFrom);
    if(Number.isFinite(gapFromAt)&&gapFromAt>=from&&gapFromAt<probeTo&&!rows.some(b=>b.time===gapFromAt)){
      probeTo=gapFromAt;
      rewind=true;
      continue;
    }
    if(sure&&!rows.length){
      // Nothing at or after `from` up to probeTo.
      if(probeTo>lo)lo=probeTo;
      if(!holeKnown&&classifyBarGap(from-1,lo+1,tf,symbol)==='hole')holeKnown=true;
    }else if(sure&&probeTo>lo&&probeTo<rows[0].time&&!pageRows.some(b=>b.time>=from)){
      // A rewind page with nothing in [from, probeTo]: no bar exists in [from, probeTo] either,
      // so the leading edge rows[0] is proven and is never rewound to again.
      lo=probeTo;
    }
    if(holeKnown&&rows.length){
      // The first bar at or after `from` lies after lo, across a hole; rows[0] is the earliest
      // one seen so far. A page that holds bars on both sides of `from` shows the exact one;
      // otherwise bisect (lo, rows[0].time] until a page does.
      const after=pageRows.length&&pageRows.at(-1).time>=from;
      if(sure&&after&&pageRows[0].time<from){
        const cut=connectedPrefix(rows,{from,tf,symbol});
        return holeAnswer(cut.rows,cut.gapAfter??rows[0].time);
      }
      if(sure&&!after&&probeTo>lo)lo=probeTo;
      hi=rows[0].time;
      const mid=lo+Math.floor((hi-lo)/2);
      if(mid<=lo||mid>=hi)return holeAnswer([],hi);
      probeTo=mid;
      continue;
    }
    // A full page after a long closure may start too late. Walk its leading
    // edge back until we have the first available bars on or after the cursor.
    // A page that starts after `from` proves "no bar in [from, pageRows[0].time)" only when no
    // FXCM bucket starts in that range (`from` inside a bucket whose end is at or after the page
    // start). A page starting exactly one bar after a bucket-aligned `from` may just be cut by its
    // row count, so it is walked back too (lo stops the walk once a page proves the range empty).
    if(pageRows.length&&(pageRows[0].time>from+step||!startsAtFirstBar(pageRows[0].time))&&pageRows[0].time>lo+1&&rows.length){
      probeTo=pageRows[0].time-1;
      rewind=true;
      continue;
    }
    if(sure&&rows.length){
      // rows[0] is the first bar at or after `from`: cut at the first hole.
      const cut=connectedPrefix(rows,{from,tf,symbol});
      if(cut.gapAfter!=null)return holeAnswer(cut.rows,cut.gapAfter);
    }
    if(rows.length>=limit||probeTo===endBound||(rewind&&rows.length>=Math.min(limit,300))){
      return withPending({...meta(),bars:rows.slice(0,limit),noData:!rows.length});
    }
    if(rewind&&rows.length){
      const need=limit-rows.length;
      const nextTo=Math.min(endBound,rows.at(-1).time+Math.max(span,step*(need+120)));
      if(nextTo<=probeTo)return withPending({...meta(),bars:rows.slice(0,limit),noData:false});
      probeTo=nextTo;
      rewind=false;
      continue;
    }
    if(rows.length){
      const need=limit-rows.length;
      const nextTo=Math.min(endBound,rows.at(-1).time+Math.max(span,step*(need+120)));
      if(nextTo<=probeTo)return withPending({...meta(),bars:rows.slice(0,limit),noData:false});
      probeTo=nextTo;
      continue;
    }
    stride*=3;
    probeTo=Math.min(endBound,probeTo+stride);
  }
  // The empty range after `from` spans a hole and some bar after it was seen, but the search for
  // the exact resume point ran out of time: that bar is the latest point where data resumes.
  if(holeKnown&&Number.isFinite(hi))return holeAnswer([],hi);
  // A timeout is retryable. Never publish a partial page separated by a hole.
  return {phase:'timeout',bars:[],noData:false};
}

// FXCM sometimes returns only a single closed-weekend stub or final session segment.
// Strip phantom weekend stubs and page backward smoothly to fulfill `limit` (TradingView countBack parity).
export async function loadHistory(page,args,{from=0,limit=300,anchor='to',now=Date.now,firstMonth=false,quotePrice=null,readForward=null}={}){
  const target=Math.max(1,Math.min(2400,Math.trunc(Number(limit)||300)));
  const deadline=Date.now()+17500;
  if(anchor==='from'&&from>0){
    return loadForwardHistory(page,args,from,target,deadline,now,readForward);
  }
  const refBid=typeof quotePrice==='function'?Number(quotePrice(args.symbol)||0):0;
  let first=await page(args,17000);
  let rawFirst=Array.isArray(first?.bars)?first.bars:[];
  let bars=sanitizeAndSortBars(rawFirst,args.tf,args.symbol);
  if(refBid>0&&bars.length<=2)bars=stripOutlierStubsAgainstRef(bars,refBid);
  // Altare silently returns n=0 when overloaded, and FXCM Demo randomly returns
  // corrupted rollover stubs (e.g. USOIL 81.85 / UKOIL 86.74 / NAS100 4338.9 / SPX500 2066.68 / US30 17791)
  // OR truncated Dec-18 tails on to=0 while alternate cursors hit the live node.
  const isOnlyWeekendStub=rawFirst.length===1&&isPhantomWeekendStub(rawFirst[0]);
  const stubTime=Number.isFinite(first?.droppedStubTime)?first.droppedStubTime:(rawFirst.length&&rawFirst.length<=2&&bars.length===0&&Number.isFinite(rawFirst[0]?.time)?rawFirst[0].time:0);
  const stubCursor=stubTime>0?stubTime-1:0;
  const staleInitial=bars.length>0&&!args.warm&&Number.isFinite(bars.at(-1)?.close)&&isLiveTailStale(bars,args.tf,now(),args.symbol);
  if(first?.phase==='ready'&&!isOnlyWeekendStub&&args.to===0&&(bars.length===0||staleInitial)&&Date.now()+1200<deadline){
    const step=tfStepMs(args.tf);
    const isCal=['D','W','M'].includes(String(args.tf||''));
    const acceptAgeMs=isCal?0:Math.max(step*5,300_000);
    const isFreshEnough=list=>list.length>=Math.min(20,target)&&(!isLiveTailStale(list,args.tf,now(),args.symbol)||(!isCal&&now()-list.at(-1).time<=acceptAgeMs));
    let best={res:first,raw:rawFirst,bars};
    const wave1=[Math.max(1,now()-1500),Math.max(1,now()-65000)];
    const wave2=[Math.max(1,now()-185000),Math.max(1,now()-300000)];
    if(stubCursor>0&&bars.length===0)wave1.unshift(stubCursor);
    for(const wave of [wave1,wave2]){
      if(Date.now()+1200>=deadline)break;
      const results=await Promise.all(wave.slice(0,3).map(async retryTo=>{
        try{
          const retry=await page({...args,to:retryTo},Math.min(deadline-Date.now(),6000));
          const rRaw=Array.isArray(retry?.bars)?retry.bars:[];
          const rBars=sanitizeAndSortBars(rRaw,args.tf,args.symbol);
          const checked=refBid>0&&rBars.length<=2?stripOutlierStubsAgainstRef(rBars,refBid):rBars;
          return {retry,rRaw,checked,retryTo};
        }catch{return null;}
      }));
      let won=false;
      for(const item of results){
        if(!item||!item.checked.length)continue;
        const fresh=isFreshEnough(item.checked);
        const curLast=best.bars.at(-1)?.time||0;
        const candLast=item.checked.at(-1)?.time||0;
        const bestFresh=best.bars.length>0&&isFreshEnough(best.bars);
        if((fresh&&!bestFresh)||(fresh===bestFresh&&(candLast>curLast||(candLast===curLast&&item.checked.length>best.bars.length)))){
          best={res:item.retry,raw:item.rRaw,bars:item.checked};
        }
        if(fresh&&item.checked.length>=Math.min(20,target))won=true;
      }
      if(won||(best.bars.length>0&&!staleInitial))break;
    }
    first=best.res;
    rawFirst=best.raw;
    bars=best.bars;
  }
  // Retry once on transient empty historical responses (Altare burst drop cliff).
  if(first?.phase==='ready'&&args.to>0&&rawFirst.length===0&&Date.now()-args.to<30*86400000&&Date.now()+1500<deadline){
    await new Promise(r=>setTimeout(r,200));
    const retry=await page(args,Math.min(deadline-Date.now(),5500));
    if(Array.isArray(retry?.bars)&&retry.bars.length){
      first=retry;
      rawFirst=retry.bars;
      bars=sanitizeAndSortBars(rawFirst,args.tf,args.symbol);
    }
  }
  // Trading holes (design section 8). The series stops at the first hole met walking back:
  // `hole` holds {gapBefore, gapFrom} for the result and ends the paging. The first page is
  // cut by history-reader, which marks a cut with the gap fields; older pages are checked at
  // the join below. Connected pages are untouched.
  let hole=null;
  const stopAt=(gapBefore,gapFrom)=>{
    if(!hole&&Number.isFinite(gapBefore)&&Number.isFinite(gapFrom))hole={gapBefore,gapFrom};
  };
  const gapNum=v=>v==null?NaN:Number(v);
  if(first?.phase==='ready')stopAt(gapNum(first.gapBefore),gapNum(first.gapFrom));
  const gapOut=()=>hole?{gapBefore:hole.gapBefore,gapFrom:hole.gapFrom}:{};
  // Return almost-full live pages immediately. The progressive loader
  // continues counting back from the first timestamp after first paint.
  if(!args.to&&!from&&anchor==='to'&&target===300&&args.want===300&&bars.length>=(firstMonth?240:280))
    return {...first,bars:bars.slice(-target),noData:false,moreHistory:!hole&&bars.length<target,...gapOut()};
  const rawEarliest=rawFirst.reduce((min,b)=>b&&Number.isFinite(b.time)&&b.time<min?b.time:min,Infinity);
  const safeEarliest=Number.isFinite(rawEarliest)?rawEarliest:0;
  const maxExtra=Math.min(6,Math.max(3,Math.ceil(target/250)+1));
  if(bars.length>=target&&rawFirst.length>=300){
    const filtered=from>0?bars.filter(b=>b.time>=from):bars;
    return {...first,bars:filtered.slice(-target),noData:filtered.length===0,...gapOut()};
  }
  let cursor=bars.length?bars[0].time-1:(safeEarliest?safeEarliest-1:0);
  // Only page backward when either we got fewer than target (e.g. weekend stub or countBack > 300).
  const shouldPage=Boolean(!hole&&cursor>0&&(rawFirst.length>0||bars.length>0)&&(bars.length<target||rawFirst.length<300));
  if(shouldPage){
    for(let i=0;i<maxExtra&&bars.length<target;i++){
      if(args.tf==='M'&&bars[0]?.time<=Date.UTC(2000,1,1))break;
      if(from>0&&bars.length>0&&bars[0].time<=from)break;
      const remaining=deadline-Date.now();
      if(remaining<600)break;
      const need=target-bars.length;
      const step=tfStepMs(args.tf);
      // When >= 2 cold pages are still needed, fetch the adjacent cursor in parallel
      // (stays safely inside the max-5 priority semaphore — ~2.5x faster Replay seeks).
      let older, prefetchPromise=null;
      if(need>350&&!['D','W','M'].includes(String(args.tf||''))&&cursor>step*320&&i===0&&!args.warm){
        const p2Cursor=cursor-step*300;
        prefetchPromise=page({...args,to:p2Cursor},Math.min(remaining,5500)).catch(()=>null);
        older=await page({...args,to:cursor},Math.min(remaining,5500));
      }else{
        older=await page({...args,to:cursor},Math.min(remaining,5500));
      }
      const rawOlder=Array.isArray(older?.bars)?older.bars:[];
      let rows=sanitizeAndSortBars(rawOlder,args.tf,args.symbol).filter(row=>row.time<=cursor);
      if(prefetchPromise){
        const p2=await prefetchPromise;
        const p2Rows=sanitizeAndSortBars(Array.isArray(p2?.bars)?p2.bars:[],args.tf,args.symbol).filter(row=>row.time<=cursor);
        // Only merge p2 immediately when it overlaps or touches `rows[0]` (never leave a hole)
        // and connects to it (never join across a trading hole).
        // Non-overlapping p2 bars stay cached in historyRanges for the next iteration.
        if(p2Rows.length&&(!rows.length||(p2Rows.at(-1).time>=rows[0].time-step&&classifyBarGap(p2Rows.at(-1).time,rows[0].time,args.tf,args.symbol)!=='hole'))){
          rows=sanitizeAndSortBars(p2Rows.concat(rows),args.tf,args.symbol);
        }
      }
      // The page answers the cursor with a hole (engine marker or fixed server): stop here.
      const olderGap=older?.phase==='ready'?{gapBefore:gapNum(older.gapBefore),gapFrom:gapNum(older.gapFrom)}:null;
      if(older?.noData&&!rows.length&&olderGap&&Number.isFinite(olderGap.gapBefore)){
        stopAt(olderGap.gapBefore,olderGap.gapFrom);
        break;
      }
      if(rows.length){
        // Join an older page only when its newest bar connects to the oldest bar already held.
        if(bars.length&&classifyBarGap(rows.at(-1).time,bars[0].time,args.tf,args.symbol)==='hole'){
          stopAt(bars[0].time,rows.at(-1).time);
          break;
        }
        // A page that still holds an internal hole keeps only its newest era. A page that
        // history-reader cut at a hole carries the gap fields. Either way the join below is
        // the last one.
        const cut=connectedSuffix(rows,{tf:args.tf,symbol:args.symbol});
        if(cut.gap){
          rows=cut.rows;
          stopAt(cut.gap.gapBefore,cut.gap.gapFrom);
        }
        if(olderGap)stopAt(olderGap.gapBefore,olderGap.gapFrom);
      }
      if(!rows.length){
        // Step past weekend stubs OR stripped corrupted bars (e.g. USOIL 5m 12-19T22:00 45.98).
        const dropT=Number.isFinite(older?.droppedStubTime)?older.droppedStubTime:(rawOlder.length&&Number.isFinite(rawOlder[0]?.time)?rawOlder[0].time:0);
        if(dropT>0&&dropT<cursor){
          cursor=dropT-1;
          continue;
        }
        break;
      }
      const combined=rows.concat(bars);
      const med=rows.length>=5?medianClose(rows):refBid;
      const cleanCombined=med>0?combined.filter(b=>!(bars.length<=2&&bars.includes(b)&&isFlatBar(b)&&Math.abs(b.close-med)/med>0.20)):combined;
      bars=sanitizeAndSortBars(cleanCombined,args.tf,args.symbol);
      if(hole)break;
      const nextCursor=rows[0].time-1;
      if(nextCursor>=cursor)break;
      cursor=nextCursor;
    }
  }
  const filtered=from>0?bars.filter(b=>b.time>=from):bars;
  const out=filtered.slice(-target);
  return {
    ...(first||{}),
    bars:out,
    noData:(rawFirst.length===0||Boolean(hole))&&out.length===0,
    ...gapOut(),
  };
}
