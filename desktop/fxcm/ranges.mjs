// A completed page covers [first candle, requested end]. Walk only overlapping
// ranges or exact next cursors. Never infer missing candles across sessions.
export function historyRanges({budget=90000,now=Date.now,ttl=6*3600000}={}){
  const pages=new Map();
  let used=0;
  function drop(k){
    used-=pages.get(k).rows.length;
    pages.delete(k);
  }
  function put(key,rows,end=0,at=now()){
    if(!rows?.length)return;
    // A live response can contain a forming candle. Only keep rows that
    // have a confirmed successor, unless the caller supplied a closed cursor.
    if(!end){
      end=rows.at(-1).time-1;
      rows=rows.slice(0,-1);
    }
    if(!rows.length||rows.at(-1).time>end||rows.length>budget||!Number.isFinite(end))return;
    const id=key+'|'+end+'|'+rows[0].time,old=pages.get(id);
    if(old)drop(id);
    pages.set(id,{key,rows,end,at});
    used+=rows.length;
    while(used>budget||pages.size>256)drop(pages.keys().next().value);
  }
  function read(key,end,limit){
    if(!end||limit<=0)return [];
    let remaining=limit;
    const parts=[],t=now();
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
