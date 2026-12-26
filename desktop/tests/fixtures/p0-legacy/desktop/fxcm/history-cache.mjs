// Share broker work between foreground requests, chart backfill and idle warming.
// Keep in-flight jobs separate so LRU eviction and slow FXCM responses cannot
// issue a second copy of the same SDK request.
function isWeekendClosed(ms){
  const d=new Date(ms),dow=d.getUTCDay(),hr=d.getUTCHours(),min=d.getUTCMinutes();
  return (dow===5&&hr>=22)||dow===6||(dow===0&&(hr<21||(hr===21&&min<55)));
}
export function historyCache({fetchPage,quote,now=Date.now,limit=104,expireOnRollover=false,isStaleLive=null}) {
  const pending=new Map(),saved=new Map();
  let generation=0;
  function page(ticker,tf,to) {
    const key=[ticker,tf,to].join('|');
    if(pending.has(key))return pending.get(key);
    const old=saved.get(key);
    if(old){
      const ts=now();
      const age=ts-old.time;
      const q=quote(ticker);
      const quiet=q && ts-q.time>90000 && q.time<=old.time && ts-old.lastBar>90000;
      const streamed=q && old.seq===q.seq && ts-q.time<10000 && ts<old.end;
      // Only cache quiet bars for 15 minutes during the closed weekend window.
      // On weekdays cap quiet caching to 15s so live bars never freeze if ticks stall.
      const quietTtl=isWeekendClosed(ts) ? 900000 : 15000;
      const ttl=to&&to<ts-86400000 ? 1800000 : quiet ? quietTtl : streamed ? 60000 : 4000;
      saved.delete(key);
      // An SDK snapshot fetched just before the boundary must expire on
      // the first tick of the next candle, even within the normal 4s TTL.
      const rolled=expireOnRollover&&!to&&q?.time>=old.end&&ts-q.time<10000;
      if(!rolled&&age>=0&&age<ttl){
        saved.set(key,old);
        return Promise.resolve(old.rows);
      }
    }
    const epoch=generation;
    const job=fetchPage(ticker,tf,to).then(rows=>{
      const stale=!to&&typeof isStaleLive==='function'&&isStaleLive(rows,tf,ticker,now());
      if(epoch===generation&&rows.length&&!stale){
        const lastBar=rows.at(-1).time;
        const duration=({D:1440,W:10080,M:43200}[tf]||Number(tf)||15)*60000;
        saved.set(key,{time:now(),rows,lastBar,end:lastBar+duration});
        if(saved.size>limit)saved.delete(saved.keys().next().value);
      }
      return rows;
    }).finally(()=>{if(pending.get(key)===job)pending.delete(key)});
    pending.set(key,job);
    return job;
  }
  function onTick(q){
    if(now()-q.time>10000)return;
    for(const tf of ['1','2','3','5','15','30','60','120','240','D','W','M']){
      const hit=saved.get([q.ticker,tf,0].join('|'));
      if(!hit||q.time<Math.floor(hit.time/1000)*1000||q.time<hit.lastBar||q.time>=hit.end||now()-hit.time>=60000)continue;
      // Use actual bids only. Keep reported volume until the next SDK snapshot.
      const last=hit.rows.at(-1);
      hit.rows[hit.rows.length-1]={...last,high:Math.max(last.high,q.bid),low:Math.min(last.low,q.bid),close:q.bid};
      hit.seq=q.seq;
    }
  }
  return {page,onTick,clear(){generation++;pending.clear();saved.clear()}};
}
