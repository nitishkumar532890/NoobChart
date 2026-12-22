import {readFileSync,writeFileSync} from 'node:fs';
import {historyReader} from './fxcm/history-reader.mjs';
import {historyStore} from './fxcm/history-store.mjs';
import {join,dirname} from 'node:path';
import {homedir} from 'node:os';

const endpoint='https://noobchart-fxcm.go.altare.global/api/fxcm/market';
const fxcmDir=join(homedir(),'Library/Application Support/NoobChart-Worker2/FXCM');
const keyPath=join(fxcmDir,'cloud.key');

const TF_MINUTES = {
  '1': 1, '2': 2, '3': 3, '5': 5, '15': 15, '30': 30,
  '60': 60, '120': 120, '240': 240,
  D: 1440, W: 10080, M: 43200,
};

function tfStepMs(tf) {
  const mins = TF_MINUTES[String(tf || '15')] || Number(tf) || 15;
  return mins * 60_000;
}

// Detect FXCM closed-weekend rollover echo bars (e.g. Sat 22:00/23:00 UTC flat O=H=L=C, vol=0).
// Never drops real open-session dojis or partial bars missing OHLC fields.
export function isPhantomWeekendStub(b) {
  if (!b || !Number.isFinite(b.time)) return false;
  if (!Number.isFinite(b.open) || !Number.isFinite(b.high) || !Number.isFinite(b.low) || !Number.isFinite(b.close)) {
    return false;
  }
  if (Number(b.volume || 0) > 0) return false;
  if (!(b.high === b.low && b.open === b.close && b.open === b.high)) return false;
  const d = new Date(b.time);
  const dow = d.getUTCDay();
  const hr = d.getUTCHours();
  const min = d.getUTCMinutes();
  return (dow === 5 && hr >= 22) || dow === 6 || (dow === 0 && (hr < 21 || (hr === 21 && min < 55)));
}

function isCorruptedClosedOrSpikeBar(b, tf = '', symbol = '', prev = null) {
  if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.open) || !Number.isFinite(b.high) || !Number.isFinite(b.low) || !Number.isFinite(b.close)) {
    return false;
  }
  if (Number(b.volume || 0) > 0) return false;
  const tfStr = String(tf || '');
  const isIntraday = !['D', 'W', 'M'].includes(tfStr);
  const isCrypto = /^(BTC|ETH|LTC|SOL|XRP|BCH|ADA|DOT|LINK|AVAX|DOGE)/i.test(String(symbol || ''));
  const dow = new Date(b.time).getUTCDay();
  if (isIntraday && dow === 6) {
    const rngPct = b.high > 0 ? (b.high - b.low) / b.high : 0;
    if (!isCrypto || rngPct > 0.10) return true;
  }
  if (prev && Number.isFinite(prev.close) && prev.close > 0) {
    const openJump = Math.abs(b.open - prev.close) / prev.close;
    const closeSnap = Math.abs(b.close - prev.close) / prev.close;
    // Strip corrupted open-glitch spikes on intraday, D, and W (e.g. USOIL Sat 45.98->81.85).
    if (tfStr !== 'M' && (b.open === b.low || b.open === b.high) && openJump > 0.25 && closeSnap < 0.05) return true;
    if (isIntraday && (b.open === b.low || b.open === b.high) && openJump > 0.20 && closeSnap < 0.03) return true;
    // Strip isolated flat 2015/2016 Demo placeholder bars (e.g. NAS100 4338.9, SPX500 2066.68, US30 17791).
    const isFlat = b.open === b.close && b.high === b.low && b.open === b.high;
    if (tfStr !== 'M' && isFlat && Math.abs(b.close - prev.close) / prev.close > 0.20) return true;
  }
  return false;
}

function isFlatBar(b) {
  return Boolean(b && Number(b.volume || 0) === 0 && Number.isFinite(b.close) &&
    b.open === b.close && b.high === b.low && b.open === b.high);
}

function medianClose(rows) {
  const vals = rows.map(b => b?.close).filter(v => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!vals.length) return 0;
  return vals[vals.length >> 1];
}

function stripOutlierStubsAgainstRef(bars, refClose) {
  if (!Array.isArray(bars) || !bars.length || !(refClose > 0)) return bars;
  return bars.filter(b => !(isFlatBar(b) && Math.abs(b.close - refClose) / refClose > 0.20));
}

function sanitizeAndSortBars(rows, tf = '', symbol = '') {
  if (!Array.isArray(rows) || !rows.length) return [];
  const byTime = new Map();
  for (const row of rows) {
    if (!row || !Number.isFinite(row.time)) continue;
    if (Number.isFinite(row.open) && Number.isFinite(row.close)) {
      const ocMax = Math.max(row.open, row.close);
      const ocMin = Math.min(row.open, row.close);
      const high = Number.isFinite(row.high) ? Math.max(row.high, ocMax) : ocMax;
      const low = Number.isFinite(row.low) ? Math.min(row.low, ocMin) : ocMin;
      byTime.set(row.time, high === row.high && low === row.low ? row : {...row, high, low});
    } else {
      byTime.set(row.time, row);
    }
  }
  const sorted = [...byTime.values()].sort((a, b) => a.time - b.time);
  const out = [];
  for (const b of sorted) {
    if (isCorruptedClosedOrSpikeBar(b, tf, symbol, out.at(-1) || null)) continue;
    out.push(b);
  }
  while (out.length > 0 && isPhantomWeekendStub(out[out.length - 1])) {
    out.pop();
  }
  return out;
}

// The WebView receives only quotes and bars. The VM credential stays in this process.
export function createFeed(enabled=false) {
  let key='';
  if(enabled)try{key=readFileSync(keyPath,'utf8').trim()}catch{}
  const pending=new Map(), lastQuotes=new Map();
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
      for(const qt of data.quotes||[]){
        if(qt?.ticker&&Number.isFinite(qt.bid)&&qt.bid>0)lastQuotes.set(qt.ticker,qt);
      }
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
          d.bars=sanitizeAndSortBars(d.bars,p.tf,p.symbol);
          const q=lastQuotes.get(p.symbol);
          if(q&&d.bars.length<=2){
            d.bars=stripOutlierStubsAgainstRef(d.bars,q.bid);
          }
          if(!d.bars.length&&origLen>0&&origLen<=2&&Number.isFinite(origFirst))d.droppedStubTime=origFirst;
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
  const history=historyReader(page,{store:historyStore(dirname(keyPath))});
  const charts=recentCharts(paired,Date.now,true,sym=>lastQuotes.get(sym)?.bid||0,(sym,tf,from,end,lim)=>history.readForward(sym,tf,from,end,lim));
  function paired(p,timeout){
    if(!/^[a-f0-9]{64}$/.test(key))return Promise.resolve({phase:enabled?'unpaired':'offline'});
    return history.page(p,timeout);
  }
  const metaPath=keyPath+'.symbols-v29';
  let meta;
  const backends=()=>[
    {id:'fxcm',label:'FXCM',source:'Altare Amsterdam',phase:/^[a-f0-9]{64}$/.test(key)?'ready':'unpaired'},
  ];
  async function query(p){
    if(p.op==='backends')return {phase:key?'ready':'offline',backends:backends()};
    // Speculative requests share foreground work, but never change the saved chart.
    if(p.op==='warm'&&Object.hasOwn(TF_MINUTES,p.tf)&&/^[A-Z0-9._-]{1,48}$/.test(p.symbol))
      return charts.query({op:'bars',symbol:p.symbol,tf:p.tf,to:0,limit:300,warm:true});
    if(p.op==='preview'&&key&&Object.hasOwn(TF_MINUTES,p.tf)&&/^[A-Z0-9._-]{1,48}$/.test(p.symbol)){
      return {bars:await history.currentSnapshot(p.symbol,p.tf,p.limit)};
    }
    if(p.op==='symbols'&&key&&meta&&Date.now()-meta.at<86400000)return {...meta.data,backends:backends()};
    if(p.op==='bars'&&!Number(p.to)&&!Number(p.from)&&meta&&
        Object.hasOwn(TF_MINUTES,p.tf)&&meta.data.symbols.some(s=>s.ticker===p.symbol)&&
        (meta.symbol!==p.symbol||meta.tf!==p.tf)&&Number(p.limit||300)>=100){
      meta.symbol=p.symbol;meta.tf=p.tf;
      try{writeFileSync(metaPath,JSON.stringify(meta),{mode:0o600})}catch{}
    }
    if(p.op==='bars'&&!Number(p.to)&&!Number(p.from)&&p.limit==='3'&&Object.hasOwn(TF_MINUTES,p.tf)){
      // A rollover must bypass the 2.5s response cache for this timeframe.
      const d=await paired({op:'bars',symbol:p.symbol,tf:p.tf,to:0,compact:true},5200);
      return {...d,bars:d.bars?.slice(-3)};
    }
    const res=await charts.query(p);
    return p.op==='symbols'?{...res,backends:backends()}:res;
  }
  // Establish the connection and fetch metadata while WebKit loads the chart.
  if(enabled&&key){
    // Persist only the instrument list and last chart selection. Always request fresh prices.
    try{
      const m=JSON.parse(readFileSync(metaPath,'utf8'));
      if(m.at<=Date.now()&&Date.now()-m.at<86400000&&m.data?.symbols?.length&&
         Object.hasOwn(TF_MINUTES,m.tf)&&m.data.symbols.some(s=>s.ticker===m.symbol))meta=m;
    }catch{}
    void charts.query({op:'symbols'}).then(data=>{
      if(!key||data.phase!=='ready'||!data.symbols?.length)return;
      meta={at:Date.now(),data,symbol:meta?.symbol||'XAUUSD',tf:meta?.tf||'1'};
      try{writeFileSync(metaPath,JSON.stringify(meta),{mode:0o600})}catch{}
    });
    const symbol=meta?.symbol||'XAUUSD',active=meta?.tf||'1';
    void charts.query({op:'bars',symbol,tf:active,to:0});
    // Use WebKit startup time for the most frequently selected intraday views.
    // Only one extra request in flight, reusing the native page cache.
    void (async()=>{
      for(const tf of ['1','5','15']){
        if(!key||meta?.symbol&&meta.symbol!==symbol)break;
        if(tf!==active)await charts.query({op:'bars',symbol,tf,to:0});
      }
    })().catch(()=>{});
  }
  return {query,status:()=>({backends:backends(),telemetry}),close(){key='';pending.clear();lastQuotes.clear();fgQueue.length=0;bgQueue.length=0;history.close();charts.close()}};
}

// Per-engine cache shared by app windows. No session keys or quotes on disk.
// Current prices always come through the uncached tick channel.
export function recentCharts(page,now=Date.now,altare=false,quotePrice=null,readForward=null){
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
      const res=await page(p);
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
      if(closed)return data;
      if(data.phase==='ready'){
        if(data.bars?.length){
          remember(key,{data,at:now(),last:data.bars.at(-1).time});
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
  for(let attempt=0;attempt<10&&Date.now()+700<deadline;attempt++){
    const res=await page({...args,to:probeTo},Math.min(deadline-Date.now(),7000));
    if(res?.phase&&res.phase!=='ready')return res;
    firstMeta??=res;
    const pageRows=sanitizeAndSortBars(res?.bars||[],args.tf,args.symbol).filter(b=>b.time<=probeTo);
    rows=sanitizeAndSortBars(pageRows.concat(rows),args.tf,args.symbol).filter(b=>b.time>=from&&b.time<=endBound);
    // A full page after a long closure may start too late. Walk its leading
    // edge back until we have the first available bars on or after the cursor.
    if(pageRows.length&&pageRows[0].time>from+step&&rows.length){
      probeTo=pageRows[0].time-1;
      rewind=true;
      continue;
    }
    if(rows.length>=limit||probeTo===endBound||(rewind&&rows.length>=Math.min(limit,300))){
      return {...(firstMeta||{phase:'ready'}),bars:rows.slice(0,limit),noData:!rows.length};
    }
    if(rewind&&rows.length){
      const need=limit-rows.length;
      const nextTo=Math.min(endBound,rows.at(-1).time+Math.max(span,step*(need+120)));
      if(nextTo<=probeTo)return {...(firstMeta||{phase:'ready'}),bars:rows.slice(0,limit),noData:false};
      probeTo=nextTo;
      rewind=false;
      continue;
    }
    if(rows.length){
      const need=limit-rows.length;
      const nextTo=Math.min(endBound,rows.at(-1).time+Math.max(span,step*(need+120)));
      if(nextTo<=probeTo)return {...(firstMeta||{phase:'ready'}),bars:rows.slice(0,limit),noData:false};
      probeTo=nextTo;
      continue;
    }
    stride*=3;
    probeTo=Math.min(endBound,probeTo+stride);
  }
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
  // 1-bar 2015/2016 rollover stubs on to=0 (e.g. NAS100 4338.9, SPX500 2066.68, US30 17791).
  // Nudge `to` slightly to bypass the poisoned cache slot without touching phantom weekend stubs.
  const isOnlyWeekendStub=rawFirst.length===1&&isPhantomWeekendStub(rawFirst[0]);
  const stubTime=Number.isFinite(first?.droppedStubTime)?first.droppedStubTime:(rawFirst.length&&rawFirst.length<=2&&bars.length===0&&Number.isFinite(rawFirst[0]?.time)?rawFirst[0].time:0);
  const stubCursor=stubTime>0?stubTime-1:0;
  if(first?.phase==='ready'&&!isOnlyWeekendStub&&args.to===0&&bars.length===0&&Date.now()+1200<deadline){
    const candidates=[Math.max(1,now()-1500),Math.max(1,now()-60000)];
    if(stubCursor>0)candidates.push(stubCursor);
    for(const retryTo of candidates){
      if(Date.now()+1200>=deadline)break;
      const retry=await page({...args,to:retryTo},Math.min(deadline-Date.now(),6000));
      const rRaw=Array.isArray(retry?.bars)?retry.bars:[];
      const rBars=sanitizeAndSortBars(rRaw,args.tf,args.symbol);
      const checked=refBid>0&&rBars.length<=2?stripOutlierStubsAgainstRef(rBars,refBid):rBars;
      if(checked.length>0){
        first=retry;
        rawFirst=rRaw;
        bars=checked;
        break;
      }
      const nextStub=Number.isFinite(retry?.droppedStubTime)?retry.droppedStubTime:(rRaw.length&&rRaw.length<=2&&Number.isFinite(rRaw[0]?.time)?rRaw[0].time:0);
      if(stubCursor===0&&nextStub>0&&nextStub-1<retryTo&&candidates.length<5){
        candidates.push(nextStub-1);
      }
    }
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
  // A nearly full monthly page already covers decades. Do not stall the
  // first paint while waiting for one extra bar from a separate SDK call.
  if(firstMonth&&bars.length>=240)return {...first,bars:bars.slice(-target),noData:false};
  const rawEarliest=rawFirst.reduce((min,b)=>b&&Number.isFinite(b.time)&&b.time<min?b.time:min,Infinity);
  const safeEarliest=Number.isFinite(rawEarliest)?rawEarliest:0;
  const maxExtra=Math.min(6,Math.max(3,Math.ceil(target/250)+1));
  if(bars.length>=target&&rawFirst.length>=300){
    const filtered=from>0?bars.filter(b=>b.time>=from):bars;
    return {...first,bars:filtered.slice(-target),noData:filtered.length===0};
  }
  let cursor=bars.length?bars[0].time-1:(safeEarliest?safeEarliest-1:0);
  // Only page backward when either we got fewer than target (e.g. weekend stub or countBack > 300).
  const shouldPage=Boolean(cursor>0&&(rawFirst.length>0||bars.length>0)&&(bars.length<target||rawFirst.length<300));
  if(shouldPage){
    for(let i=0;i<maxExtra&&bars.length<target;i++){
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
        // Only merge p2 immediately when it overlaps or touches `rows[0]` (never leave a hole).
        // Non-overlapping p2 bars stay cached in historyRanges for the next iteration.
        if(p2Rows.length&&(!rows.length||p2Rows.at(-1).time>=rows[0].time-step)){
          rows=sanitizeAndSortBars(p2Rows.concat(rows),args.tf,args.symbol);
        }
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
      const cleanCombined=med>0?combined.filter(b=>!(bars.includes(b)&&bars.length<=2&&isFlatBar(b)&&Math.abs(b.close-med)/med>0.20)):combined;
      bars=sanitizeAndSortBars(cleanCombined,args.tf,args.symbol);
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
    noData:rawFirst.length===0&&out.length===0,
  };
}
