import {historyRanges} from './ranges.mjs';
import {isLiveTailStale,settledPrefix} from './canonical-bars.mjs';

// Fetch full-price snapshots on the live path. For scrolling, serve exact
// countBack slices from the larger broker pages already downloaded.
export function historyReader(remote,{now=Date.now,store}={}){
  const ranges=historyRanges({now,budget:65000});
  const loaded=new Map(),next=new Map(),deepAt=new Map();
  let closed=false;
  // The current candle lives only for this process. A disk-only preview
  // is intentionally never offered as a live candle.
  const latest=new Map();
  async function ensureLoaded(k){
    if(!store||loaded.has(k))return loaded.get(k);
    const load=Promise.all([k,k+'|back'].map(async slot=>{
      const snapshot=await store.read(slot);
      if(!closed&&snapshot){
        ranges.put(k,snapshot.rows,snapshot.end,snapshot.at);
        if(slot===k&&snapshot.rows.length>=2100)deepAt.set(k,snapshot.at);
      }
    })).catch(()=>{});
    loaded.set(k,load);
    return load;
  }
  async function page(p,timeout=6500){
    if(p.op!=='bars')return remote(p,timeout);
    const to=Number(p.to)||0,k=p.symbol+'|'+p.tf;
    const step=({D:1440,W:10080,M:46080}[p.tf]||Number(p.tf))*60000;
    const historical=to>0&&to<now()-step;
    const depth=p.compact?300:2400;
    await ensureLoaded(k);
    // Refresh only the newest 300 bars when the older window is already here.
    const small=!to&&now()-(deepAt.get(k)??-Infinity)<900000;
    if(historical){
      const hit=ranges.read(k,to,p.compact?depth:4800);
      const wantMin=Math.min(depth,Math.max(300,p.want||300));
      // DemoFeed's SDK window has a January 2000 floor. Don't discard
      // the final partial page to issue another impossible countBack.
      if(p.tf==='M'&&hit.length&&hit[0].time<=Date.UTC(2000,1,1))return {phase:'ready',bars:hit.slice(-depth)};
      if(hit.length>=wantMin){
        if(!p.prefetch&&hit.length<(p.want||300)+2100)lookAhead(k,p,hit[0].time-1);
        return {phase:'ready',bars:hit.slice(-depth)};
      }
      // Reuse a partial cached window if it already fulfills the caller's request.
      if(hit.length>=(p.want||300)){
        return {phase:'ready',bars:hit.slice(-depth)};
      }
    }
    const reqTimeout=!to&&['D','W','M'].includes(p.tf)?Math.max(timeout,14500):timeout;
    const res=await remote({...p,depth:small?300:depth},reqTimeout);
    if(closed||res?.phase!=='ready'||!res.bars?.length)return res;
    const rows=res.bars;
    if(to&&rows.at(-1).time>to)return res;
    const staleLive=!to&&isLiveTailStale(rows,p.tf,now(),p.symbol);
    // A live page can carry provisional (tick-built, volume 0) closed rows before the forming
    // row. Store only the settled prefix as confirmed history, so a later read re-fetches those
    // bars once FXCM confirms them. The caller still receives every row. Equity CFDs keep
    // rows.slice(0,-1). Cursor pages are stored as before.
    const settled=to?null:settledPrefix(rows,p.tf,p.symbol);
    if(!staleLive){
      // settled.end is an inclusive, non-zero cursor: ranges.put must not re-slice the prefix.
      if(settled){if(settled.rows.length&&settled.end>0)ranges.put(k,settled.rows,settled.end)}
      else ranges.put(k,rows,historical?to:0);
    }
    if(!to&&!staleLive&&rows.length){
      latest.delete(k);
      latest.set(k,{bar:rows.at(-1),at:now()});
      if(latest.size>64)latest.delete(latest.keys().next().value);
    }
    if(!p.compact){
      const end=historical?to:settled?settled.end:rows.at(-1).time-1;
      const stash=ranges.read(k,end,5400);
      // Keep the newest confirmed window for instant chart restore. Never
      // refresh the expiry of old data by writing merged ranges back, and
      // never persist a truncated stale live tail (e.g. FXCM USOIL Dec 18 stub).
      // The size limits count stored rows (settled prefix), so without provisional
      // rows they equal the old rows.length>=100 and rows.length>2100 checks.
      if(settled&&!small&&!staleLive&&settled.rows.length>=99){
        store?.save(k,{end,rows:settled.rows,at:now()});
        if(settled.rows.length>=2100)deepAt.set(k,now());
      }
      if(historical&&rows.length>=300)store?.save(k+'|back',{end,rows,at:now()});
      if(stash.length<(to?3000:2400))lookAhead(k,p,(stash[0]||rows[0]).time-1);
    }
    // Stitch confirmed older RAM/disk bars onto a small live response (e.g. 300 bars on XAUUSD 2h)
    // so open & Replay TF switches paint 1200–2400 bars immediately without extra VPS round-trips.
    if(!to&&rows.length<depth&&rows[0]?.time>0){
      const older=ranges.read(k,rows[0].time-1,Math.min(depth,Math.max(rows.length,p.want||depth))-rows.length);
      if(older.length)return {...res,bars:older.concat(rows)};
    }
    return res;
  }
  // Only one speculative request per chart. Subsequent lookups share the
  // transport's pending promise. Never recursively prefetch a whole market.
  function lookAhead(k,p,to){
    if(closed||p.compact||p.prefetch||next.has(k)||next.size>=3||to<=0||
       ['D','W','M'].includes(p.tf))return;
    const timer=setTimeout(async()=>{
      try{await page({...p,to,prefetch:true,want:1200},12000)}catch{}finally{next.delete(k)}
    },p.to?15:60);
    timer.unref?.();
    next.set(k,timer);
  }
  async function preview(symbol,tf,limit=300){
    const snapshot=await store?.read(symbol+'|'+tf);
    if(!snapshot||closed||snapshot.at>now()||now()-snapshot.at>900000)return [];
    return snapshot.rows.slice(-Math.max(1,Math.min(2400,Number(limit)||300)));
  }
  async function currentSnapshot(symbol,tf,limit=300){
    const k=symbol+'|'+tf,last=latest.get(k);
    if(!last||now()-last.at>90000)return [];
    const count=Math.min(2400,Math.max(1,Number(limit)||300));
    const older=ranges.read(k,last.bar.time-1,count-1);
    if(older.length<Math.min(count-1,50))return [];
    return [...older,last.bar];
  }
  async function readForward(symbol,tf,from,end,limit=600){
    const k=symbol+'|'+tf;
    await ensureLoaded(k);
    return ranges.readForward(k,from,end,limit);
  }
  return {page,preview,currentSnapshot,readForward,close(){closed=true;latest.clear();for(const t of next.values())clearTimeout(t);next.clear();ranges.clear();loaded.clear();deepAt.clear()}};
}
