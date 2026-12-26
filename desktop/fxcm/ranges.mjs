import {classifyBarGap,splitAtHoles} from './canonical-bars.mjs';
// A completed page covers [first candle, requested end]. Walk only overlapping
// ranges or exact next cursors. Never infer missing candles across sessions.
// No stored page spans a trading hole (classifyBarGap 'hole'): put splits the rows into
// eras. Two hole-free pages can still meet across a hole when read or readForward hops from
// one page's claimed end into a page that holds rows on both sides of that cursor (two
// suspect gaps add up to a hole), so both readers also check the join between pages.
// Keys are SYMBOL|TF. Without a known timeframe classifyBarGap answers 'connected'.
function keyParts(key){
  const parts=String(key).split('|');
  return {tf:parts[1],symbol:parts[0]||''};
}
export function historyRanges({budget=90000,now=Date.now,ttl=6*3600000}={}){
  const pages=new Map();
  let used=0;
  function drop(k){
    used-=pages.get(k).rows.length;
    pages.delete(k);
  }
  function store(key,rows,end,at){
    const id=key+'|'+end+'|'+rows[0].time,old=pages.get(id);
    if(old)drop(id);
    pages.set(id,{key,rows,end,at});
    used+=rows.length;
    while(used>budget||pages.size>256)drop(pages.keys().next().value);
  }
  function put(key,rows,end=0,at=now(),{tf,symbol}={}){
    if(!rows?.length)return;
    // A live response can contain a forming candle. Only keep rows that
    // have a confirmed successor, unless the caller supplied a closed cursor.
    if(!end){
      end=rows.at(-1).time-1;
      rows=rows.slice(0,-1);
    }
    if(!rows.length||rows.at(-1).time>end||rows.length>budget||!Number.isFinite(end))return;
    const parts=keyParts(key);
    tf??=parts.tf;
    symbol??=parts.symbol;
    const eras=splitAtHoles(rows,tf,symbol);
    // Older eras first, so budget eviction drops them before the newest era. Each claims
    // coverage only up to its own last bar.
    for(let i=0;i<eras.length-1;i++)store(key,eras[i],eras[i].at(-1).time,at);
    // A connected page keeps the caller's array, as before.
    const newest=eras.length===1?rows:eras.at(-1),last=newest.at(-1).time;
    store(key,newest,classifyBarGap(last,end+1,tf,symbol)==='hole'?last:end,at);
  }
  function read(key,end,limit){
    if(!end||limit<=0)return [];
    let remaining=limit;
    const parts=[],t=now(),{tf,symbol}=keyParts(key);
    while(remaining>0){
      let best;
      for(const [id,p] of pages){
        if(t-p.at>ttl||t<p.at){drop(id);continue}
        if(p.key!==key||end>p.end||end<p.rows[0].time)continue;
        if(!best||p.at>=best.at)best=p;
      }
      if(!best)break;
      const rows=best.rows;
      let lo=0,hi=rows.length;
      while(lo<hi){
        const mid=(lo+hi)>>1;
        if(rows[mid].time<=end)lo=mid+1;else hi=mid;
      }
      const chunk=rows.slice(Math.max(0,lo-remaining),lo);
      // Stop where this page's newest row and the rows already read meet across a hole.
      if(parts.length&&classifyBarGap(chunk.at(-1).time,parts.at(-1)[0].time,tf,symbol)==='hole')break;
      parts.push(chunk);
      remaining-=chunk.length;
      end=chunk[0].time-1;
    }
    return parts.reverse().flat();
  }
  function readForward(key,from,end,limit){
    if(!from||!end||end<from||limit<=0)return [];
    const out=[];
    const seen=new Set();
    let cursor=from,t=now();
    const {tf,symbol}=keyParts(key);
    for(let hop=0;hop<12&&out.length<limit&&cursor<=end;hop++){
      let best;
      for(const [id,p] of pages){
        if(t-p.at>ttl||t<p.at){drop(id);continue}
        if(p.key!==key||p.end<cursor||p.rows[0].time>cursor)continue;
        if(!best||p.end>best.end||(p.end===best.end&&p.at>=best.at))best=p;
      }
      if(!best)break;
      const rows=best.rows;
      let added=0;
      for(const b of rows){
        if(b.time<cursor)continue;
        if(b.time>end)return out;
        // Rows inside one page are hole-free; stop where this page meets the rows already
        // read across a hole.
        if(!added&&out.length&&classifyBarGap(out.at(-1).time,b.time,tf,symbol)==='hole')return out;
        if(!seen.has(b.time)){seen.add(b.time);out.push(b);added++;}
        if(out.length>=limit)return out;
      }
      if(!added||best.end>=end)break;
      cursor=best.end+1;
    }
    return out;
  }
  return {put,read,readForward,clear(){pages.clear();used=0}};
}
