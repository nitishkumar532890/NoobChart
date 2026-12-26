(function(){
  if (!window.__NC_DESKTOP__ || !location.pathname.startsWith('/chart') || window.__w2fx) return;
  window.__w2fx=true;
  // Pure bar helpers: no provider state, window, timers or DOM. Official bars come from PriceHistoryAPI
  // (volume > 0); provisional bars are tick-built (volume 0). Equity CFDs are never provisional, so
  // callers pass {equity:true} for them. `step` is the bar step in ms; a non-finite or non-positive
  // step (D/W/M) means consecutive bars always connect.
  const PURE_OHLC=['open','high','low','close'];
  const pureOfficial=(b,equity)=>Boolean(b)&&(equity||Number(b.volume||0)>0);
  const pureProvisional=(b,equity)=>Boolean(b)&&!equity&&Number(b.volume||0)===0;
  const pureContiguous=(prevTime,nextTime,step)=>Number.isFinite(prevTime)&&Number.isFinite(nextTime)&&nextTime>prevTime&&
    (!(Number.isFinite(step)&&step>0)||nextTime-prevTime<=2*step);
  // OHLC within halfTick, the same volume and identical other fields.
  function pureSameBar(a,b,halfTick){
    for(const k of new Set([...Object.keys(a),...Object.keys(b)])){
      if(PURE_OHLC.includes(k)){if(!(Math.abs(a[k]-b[k])<=halfTick))return false}
      else if(k==='volume'){if(Number(a.volume||0)!==Number(b.volume||0))return false}
      else if(a[k]!==b[k])return false;
    }
    return true;
  }
  function pureSorted(rows){
    const byTime=new Map();
    for(const b of Array.isArray(rows)?rows:[])if(Number.isFinite(b?.time))byTime.set(b.time,b);
    return [...byTime.values()].sort((a,b)=>a.time-b.time);
  }
  // Client-built live bar: opens at the previous close and includes the bid (provisional, volume 0).
  // Without a previous close it opens at the bid.
  function startLiveBar(prev,bid,time){
    if(!Number.isFinite(bid)||!Number.isFinite(time))return null;
    const open=Number.isFinite(prev?.close)?prev.close:bid;
    return {time,open,high:Math.max(open,bid),low:Math.min(open,bid),close:bid,volume:0};
  }
  // Open of the forming bar `cur` after a server read: the server bar's open only when it is official,
  // else the official previous close when it connects to `cur`, else the open already shown.
  function chooseLiveOpen(cur,latest,closedPrev,step,opts){
    const equity=Boolean(opts?.equity);
    if(pureOfficial(latest,equity)&&Number.isFinite(latest.open))return latest.open;
    if(pureOfficial(closedPrev,equity)&&Number.isFinite(closedPrev.close)&&pureContiguous(closedPrev.time,cur?.time,step))return closedPrev.close;
    return cur?.open;
  }
  // Forming bar merged with the server bar for the same time: open from chooseLiveOpen, the client
  // close kept, high and low widened to the server extremes, the larger volume. When the open moves
  // and `opts.streamed` holds the bids streamed into the bucket ({high, low}), the client side of
  // high and low comes from those bids, so an extreme that only the old open set is dropped while
  // every streamed bid stays covered. Without it the client high and low are kept.
  function reconcileLiveBar(cur,latest,closedPrev,step,opts){
    if(!cur)return latest?{...latest}:null;
    const open=chooseLiveOpen(cur,latest,closedPrev,step,opts);
    const moved=open!==cur.open,streamed=opts?.streamed;
    const useStreamed=moved&&Number.isFinite(streamed?.high)&&Number.isFinite(streamed?.low)&&streamed.high>=streamed.low;
    const curHigh=useStreamed?streamed.high:cur.high;
    const curLow=useStreamed?streamed.low:cur.low;
    const highs=[open,cur.close,curHigh,latest?.high].filter(v=>Number.isFinite(v));
    const lows=[open,cur.close,curLow,latest?.low].filter(v=>Number.isFinite(v));
    return {...(latest||cur),time:cur.time,open,high:Math.max(...highs),low:Math.min(...lows),close:cur.close,
      volume:Math.max(Number(cur.volume||0),Number(latest?.volume||0))};
  }
  // Writes official closed bars into a displayed series without changing its length or times.
  // A patch whose time is missing or not older than the last bar is ignored, and so is a patch within
  // half a tick of the shown bar. A provisional bar right after a patched bar (and not patched
  // itself) opens at the patched close. Returns a new array; the input is never mutated.
  function patchClosedBars(bars,patches,opts){
    const list=Array.isArray(bars)?bars:[];
    const out=list.slice();
    if(out.length<2||!Array.isArray(patches)||!patches.length)return {bars:out,changed:false};
    const halfTick=Number.isFinite(opts?.halfTick)&&opts.halfTick>0?opts.halfTick:0;
    const equity=Boolean(opts?.equity);
    const lastTime=out.at(-1)?.time;
    const byTime=new Map();
    for(const p of patches){
      if(p&&Number.isFinite(p.time)&&p.time<lastTime&&PURE_OHLC.every(k=>Number.isFinite(p[k])))byTime.set(p.time,p);
    }
    let changed=false;
    for(let i=0;i<out.length-1&&byTime.size;i++){
      const p=byTime.get(list[i]?.time);
      if(!p)continue;
      if(!pureSameBar(list[i],p,halfTick)){out[i]={...p};changed=true}
      const next=list[i+1];
      if(byTime.has(next?.time)||!pureProvisional(next,equity))continue;
      const anchor=out[i].close;
      const moved={...next,open:anchor,high:Math.max(next.high,anchor),low:Math.min(next.low,anchor)};
      if(!pureSameBar(next,moved,halfTick)){out[i+1]=moved;changed=true}
    }
    return {bars:out,changed};
  }
  // Joins a stale-heal window `fresh` to the loaded series. fresh bars win from fresh[0] on and
  // define the head. gapFn(prevTime,nextTime) is true when trading time is missing between them
  // (callers bind tf and symbol). Connected: the loaded bars older than fresh[0] are kept.
  // Disconnected: only fresh is kept and needOlderFrom is the cursor to reload older history from.
  function mergeHealedSeries(loaded,fresh,gapFn){
    const rows=pureSorted(fresh);
    if(!rows.length)return {bars:pureSorted(loaded),connected:true,needOlderFrom:null};
    const first=rows[0].time;
    const older=pureSorted(loaded).filter(b=>b.time<first);
    const tail=older.at(-1);
    const connected=!tail||!(typeof gapFn==='function'&&gapFn(tail.time,first));
    return connected
      ?{bars:older.concat(rows),connected:true,needOlderFrom:null}
      :{bars:rows,connected:false,needOlderFrom:first-1};
  }
  // New York session helpers, shared by the gap rule below and mountBackend. nyTradingMs shifts a
  // UTC time so that a New York 17:00 session start falls on a UTC midnight.
  const nyFmt=(()=>{try{return new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'})}catch{return null}})();
  const nyOffsetCache=new Map();
  function nyTradingMs(ms){
    const hr=Math.floor(ms/3600000);
    let offset=nyOffsetCache.get(hr);
    if(offset===undefined){
      if(!nyFmt)offset=2*3600000;
      else{
        const parts=nyFmt.formatToParts(new Date(hr*3600000));
        let y=0,m=0,d=0,h=0;
        for(const p of parts){
          if(p.type==='year')y=+p.value;
          else if(p.type==='month')m=+p.value;
          else if(p.type==='day')d=+p.value;
          else if(p.type==='hour')h=(+p.value)%24;
        }
        offset=Date.UTC(y,m-1,d,h)-hr*3600000+7*3600000;
      }
      if(nyOffsetCache.size>256)nyOffsetCache.delete(nyOffsetCache.keys().next().value);
      nyOffsetCache.set(hr,offset);
    }
    return ms+offset;
  }
  function isCryptoTicker(symbol=''){
    return /^(BTC|ETH|LTC|SOL|XRP|BCH|ADA|DOT|LINK|AVAX|DOGE|BNB|UNI|XLM|MATIC)/i.test(String(symbol||''));
  }
  // History gap rule: copies of missingTradingUnits, classifyBarGap and fxcmPeriodEnd in
  // desktop/fxcm/canonical-bars.mjs (P0 history gaps, design D1), which this classic script cannot
  // import. They accept the same tf inputs: native '1'..'240', 'D', 'W', 'M' and numeric custom
  // minutes; other strings give 0 units and `connected`. Missing units strictly between two bars:
  // New York trading days up to D (crypto every day, others Mon–Fri minus Jan 1 and Dec 25),
  // trading weeks on W, trading months on M. Not called per tick.
  const PURE_DAY_MS=86400000;
  const PURE_TF_MINUTES={'1':1,'2':2,'3':3,'5':5,'15':15,'30':30,'60':60,'120':120,'240':240,D:1440,W:10080,M:43200};
  const PURE_GAP_THRESHOLDS={intraday:{suspect:2,hole:10},D:{suspect:2,hole:10},W:{suspect:1,hole:2},M:{suspect:1,hole:6}};
  const pureTfMinutes=tfStr=>Object.prototype.hasOwnProperty.call(PURE_TF_MINUTES,tfStr)?PURE_TF_MINUTES[tfStr]:Number(tfStr);
  const pureTfStepMs=tf=>(PURE_TF_MINUTES[String(tf||'15')]||Number(tf)||15)*60000;
  const pureNyDayIdx=ms=>Math.floor(nyTradingMs(ms)/PURE_DAY_MS);
  const pureNyWeekIdx=ms=>Math.floor((pureNyDayIdx(ms)-3)/7);
  const pureNyMonthIdx=ms=>{const d=new Date(nyTradingMs(ms));return d.getUTCFullYear()*12+d.getUTCMonth()};
  function pureGapUnit(tf){
    const tfStr=String(tf??'');
    if(tfStr==='D'||tfStr==='W'||tfStr==='M')return tfStr;
    const mins=pureTfMinutes(tfStr);
    return tfStr!==''&&Number.isFinite(mins)&&mins>0?'intraday':'';
  }
  // Mon–Fri day indexes in [0, n); epoch day 0 is a Thursday.
  const PURE_WEEKDAY_PREFIX=[0,1,2,2,2,3,4];
  const pureWeekdaysBefore=n=>{const q=Math.floor(n/7);return q*5+PURE_WEEKDAY_PREFIX[n-q*7]};
  function pureTradingDaysBetween(lo,hi,crypto){
    if(!(hi>lo))return 0;
    if(crypto)return hi-lo;
    let n=pureWeekdaysBefore(hi)-pureWeekdaysBefore(lo);
    const y0=new Date(lo*PURE_DAY_MS).getUTCFullYear(),y1=new Date((hi-1)*PURE_DAY_MS).getUTCFullYear();
    for(let y=y0;y<=y1;y++){
      for(const d of [Date.UTC(y,0,1)/PURE_DAY_MS,Date.UTC(y,11,25)/PURE_DAY_MS]){
        if(d<lo||d>=hi)continue;
        const dow=new Date(d*PURE_DAY_MS).getUTCDay();
        if(dow!==0&&dow!==6)n-=1;
      }
    }
    return n;
  }
  function missingTradingUnits(prevMs,nextMs,tf,symbol=''){
    if(!Number.isFinite(prevMs)||!Number.isFinite(nextMs)||nextMs<=prevMs)return 0;
    const unit=pureGapUnit(tf);
    if(unit==='W')return Math.max(0,pureNyWeekIdx(nextMs)-pureNyWeekIdx(prevMs)-1);
    if(unit==='M')return Math.max(0,pureNyMonthIdx(nextMs)-pureNyMonthIdx(prevMs)-1);
    if(!unit)return 0;
    return pureTradingDaysBetween(pureNyDayIdx(prevMs)+1,pureNyDayIdx(nextMs),isCryptoTicker(symbol));
  }
  function classifyBarGap(prevMs,nextMs,tf,symbol=''){
    if(!Number.isFinite(prevMs)||!Number.isFinite(nextMs)||nextMs<=prevMs)return 'connected';
    const unit=pureGapUnit(tf);
    if(!unit)return 'connected';
    const t=PURE_GAP_THRESHOLDS[unit],n=missingTradingUnits(prevMs,nextMs,tf,symbol);
    return n>=t.hole?'hole':n>=t.suspect?'suspect':'connected';
  }
  function pureNyParts(ms){
    let y=0,m=0,d=0,h=0;
    for(const p of nyFmt.formatToParts(new Date(ms))){
      if(p.type==='year')y=+p.value;
      else if(p.type==='month')m=+p.value;
      else if(p.type==='day')d=+p.value;
      else if(p.type==='hour')h=(+p.value)%24;
    }
    return {y,m,d,h};
  }
  // UTC start (New York 17:00 of the previous calendar day) of New York trading day `dayIdx`.
  function pureNyDayStartUncached(dayIdx){
    const target=new Date(dayIdx*PURE_DAY_MS);
    const prevEveUtc=Date.UTC(target.getUTCFullYear(),target.getUTCMonth(),target.getUTCDate()-1,17,0,0);
    if(!nyFmt)return prevEveUtc+5*3600000;
    const p=pureNyParts(prevEveUtc);
    let exact=prevEveUtc+(prevEveUtc-Date.UTC(p.y,p.m-1,p.d,p.h));
    const p2=pureNyParts(exact);
    const diff=prevEveUtc-Date.UTC(p2.y,p2.m-1,p2.d,p2.h);
    if(diff)exact+=diff;
    return exact;
  }
  const pureNyDayStartCache=new Map();
  function pureNyDayStart(dayIdx){
    let start=pureNyDayStartCache.get(dayIdx);
    if(start===undefined){
      start=pureNyDayStartUncached(dayIdx);
      if(pureNyDayStartCache.size>512)pureNyDayStartCache.delete(pureNyDayStartCache.keys().next().value);
      pureNyDayStartCache.set(dayIdx,start);
    }
    return start;
  }
  // Start of the FXCM bucket containing `ms` (fxcmBucketTime in canonical-bars.mjs): New York
  // session calendar on D, W and M, New York 17:00 grid on 120 and 240, UTC grid otherwise.
  function pureFxcmBucketTime(ms,tfStr){
    if(tfStr==='D')return pureNyDayStart(pureNyDayIdx(ms));
    if(tfStr==='W')return pureNyDayStart(pureNyWeekIdx(ms)*7+3);
    if(tfStr==='M'){
      const idx=pureNyMonthIdx(ms);
      const prevLast=new Date(Date.UTC(Math.floor(idx/12),idx%12,0));
      return pureNyDayStart(Math.floor(prevLast.getTime()/PURE_DAY_MS)+1);
    }
    const mins=pureTfMinutes(tfStr);
    if(!Number.isFinite(mins)||!(mins>0))return ms;
    const step=mins*60000;
    if(tfStr==='120'||tfStr==='240'){
      const dayStart=pureNyDayStart(pureNyDayIdx(ms));
      return dayStart+Math.floor((ms-dayStart)/step)*step;
    }
    return Math.floor(ms/step)*step;
  }
  // End of the FXCM bar that contains `time`: the start of the next FXCM bucket (calendar months
  // on M, DST-aware). NaN for a time that is not finite.
  function fxcmPeriodEnd(time,tf){
    if(!Number.isFinite(time))return NaN;
    const tfStr=String(tf??'');
    const start=pureFxcmBucketTime(time,tfStr);
    if(tfStr==='W')return pureNyDayStart((pureNyWeekIdx(start)+1)*7+3);
    if(tfStr==='M'){
      const idx=pureNyMonthIdx(start)+1;
      return pureNyDayStart(Date.UTC(Math.floor(idx/12),idx%12,1)/PURE_DAY_MS);
    }
    if(tfStr==='D'||tfStr==='120'||tfStr==='240'){
      const nextDay=pureNyDayStart(pureNyDayIdx(start)+1);
      return tfStr==='D'?nextDay:Math.min(start+pureTfStepMs(tfStr),nextDay);
    }
    return start+pureTfStepMs(tfStr);
  }
  // Read-only for tests and diagnostics. A second load of this script returns at the guard above;
  // the own-property check also keeps a reset guard flag from throwing on the non-configurable slot.
  if(!Object.prototype.hasOwnProperty.call(window,'__ncFxcmPure')){
    try{
      Object.defineProperty(window,'__ncFxcmPure',{
        value:Object.freeze({startLiveBar,chooseLiveOpen,reconcileLiveBar,patchClosedBars,mergeHealedSeries,
          missingTradingUnits,classifyBarGap,fxcmPeriodEnd}),
        writable:false,configurable:false,enumerable:false,
      });
    }catch{}
  }
  let sharedBackendState=[
    {id:'fxcm',label:'FXCM',source:'Azure Central India',phase:'connecting'},
  ];
  function mountBackend(cfg){
  const tierCfg=()=>window.__ncDeviceTier?.config||null;
  const inflightBars=new Map(),opening=new Map();
  const rawCall=(op,p={})=>window.__ncNativeCall('fxcm',{op,...p},20000);
  const call=(op,p={})=>{
    if(op!=='bars')return rawCall(op,p);
    const k=JSON.stringify([p.symbol||'',p.tf||'',p.to||'',p.from||'',p.limit||'',p.anchor||'']);
    const hit=inflightBars.get(k);
    if(hit)return hit;
    const job=rawCall(op,p).finally(()=>inflightBars.delete(k));
    inflightBars.set(k,job);
    return job;
  };
  const jitter=ms=>{const v=Math.max(10,Math.round(ms));return Math.max(10,Math.round(v*(0.8+Math.random()*0.4)));};
  const escapeXml=s=>String(s||'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const catalog=new Map(), quotes=new Map(), subs=new Map(), heads=new Map(), delivered=new Map();
  const barMemo=new Map(), noDataMemo=new Map(), lastBarFallback=new Map(), liveReady=new Set(), keyEmitAt=new Map(), subscribedAt=new Map();
  // Bids streamed into the forming bar that a reconcile follows: subscription key -> {time, high, low}.
  // Kept apart from the bar so the provisional open never counts as a bid. Started by push() on a
  // client-built rollover, widened in O(1) per same-bucket tick, ignored when `time` differs from the
  // head, dropped with the subscription.
  const streamedRange=new Map();
  const noteStreamed=(key,time,bid,start)=>{
    const r=streamedRange.get(key);
    if(start){streamedRange.set(key,{time,high:bid,low:bid});return}
    if(!r||r.time!==time)return;
    if(bid>r.high)r.high=bid;
    if(bid<r.low)r.low=bid;
  };
  const streamedFor=(key,time)=>{const r=streamedRange.get(key);return r&&r.time===time?{high:r.high,low:r.low}:undefined};
  // Gap marks: 'SYMBOL:TF' of the FXCM base series -> {gapFrom, gapBefore, gapAfter, at}. FXCM has no
  // bar strictly between gapFrom and the resume time: gapBefore from to-anchored answers (oldest bar
  // that connects to newer history, or to + 1), gapAfter from forward answers (where data resumes).
  // For a forward hole with no prefix, gapFrom is from - 1. Custom timeframes share the mark of their
  // base series (spec.baseTf), because their requests and gap fields are on the base series.
  // Memory only, 10-minute TTL, at most 256 entries (oldest dropped). Pending answers are ignored.
  const GAP_MARK_TTL=600000, GAP_MARK_MAX=256, gapMarks=new Map();
  const gapNum=v=>{if(v==null||v==='')return undefined;const n=Number(v);return Number.isFinite(n)&&n>0?n:undefined;};
  const gapMarkEnd=m=>Math.max(m.gapBefore||0,m.gapAfter||0);
  function gapMarkKey(symbol,tf){
    const t=String(tf??'');
    const spec=nativeTfSet.has(t)?null:parseTf(t,String(symbol||'').toUpperCase());
    return String(symbol||'').toUpperCase()+':'+(spec?spec.baseTf:t);
  }
  // Live mark for a symbol and an FXCM timeframe (native or custom spec), or undefined.
  function gapMarkFor(symbol,tf){
    const k=gapMarkKey(symbol,tf),m=gapMarks.get(k);
    if(!m)return undefined;
    if(Date.now()-m.at>=GAP_MARK_TTL){gapMarks.delete(k);return undefined;}
    return {...m};
  }
  function noteGap(symbol,tf,res,anchor,fromNum){
    if(res?.phase!=='ready'||res.pending)return;
    const k=gapMarkKey(symbol,tf);
    let newest=0;
    const raw=Array.isArray(res.bars)?res.bars:[];
    const prev=gapMarkFor(symbol,tf);
    // Bars inside a marked range mean FXCM filled it: drop the mark.
    if(prev&&raw.some(b=>Number.isFinite(b?.time)&&b.time>prev.gapFrom&&b.time<gapMarkEnd(prev)))gapMarks.delete(k);
    let lo,before,after;
    if(anchor==='from'){
      after=gapNum(res.gapAfter);
      if(after==null)return;
      for(const b of raw)if(Number.isFinite(b?.time)&&b.time>newest)newest=b.time;
      lo=newest>0?newest:fromNum>0?fromNum-1:undefined;
    }else{
      before=gapNum(res.gapBefore);lo=gapNum(res.gapFrom);
      if(before==null)return;
    }
    if(lo==null||lo>=(before??after))return;
    const cur=gapMarks.get(k);
    const hi=before??after;
    const max=(a,b)=>a==null?b:b==null?a:Math.max(a,b);
    const mark=cur&&lo<gapMarkEnd(cur)&&cur.gapFrom<hi
      ?{gapFrom:Math.min(lo,cur.gapFrom),gapBefore:max(cur.gapBefore,before),gapAfter:max(cur.gapAfter,after),at:Date.now()}
      :{gapFrom:lo,gapBefore:before,gapAfter:after,at:Date.now()};
    gapMarks.delete(k);
    gapMarks.set(k,mark);
    while(gapMarks.size>GAP_MARK_MAX)gapMarks.delete(gapMarks.keys().next().value);
  }
  // Last forward answer per base series ('SYMBOL:TF', as gapMarkKey): kept only when it was noData
  // without gapAfter over a range that reached now (open end, or `to` within a minute of now), which
  // __ncSeriesForwardEnd reports as the live edge. Any other ready answer clears it. Memory only,
  // 2-minute TTL (new bars form at the live edge), at most 256 entries. Pending answers are ignored.
  const FWD_END_TTL=120000, fwdEnds=new Map();
  function noteForward(symbol,tf,res,fromNum,toNum){
    if(res?.phase!=='ready'||res.pending||!(fromNum>0))return;
    const k=gapMarkKey(symbol,tf);
    fwdEnds.delete(k);
    const empty=!(Array.isArray(res.bars)&&res.bars.length);
    if(!empty||!res.noData||gapNum(res.gapAfter)!=null)return;
    if(toNum>0&&toNum<Date.now()-60000)return;
    fwdEnds.set(k,{from:fromNum,at:Date.now()});
    while(fwdEnds.size>GAP_MARK_MAX)fwdEnds.delete(fwdEnds.keys().next().value);
  }
  // Series hooks for the Vela build patches and tv-replay.js (P0 design section 10). Keys are Vela
  // cache keys `provider|TICKER|tf[|session]`. Only this provider's keys are answered; any other key
  // goes to the hook that was installed before (or gets undefined). An FXCM key with a timeframe
  // parseTf rejects also gets undefined, so the patched code falls back to the vendored behavior.
  //   __ncSeriesGap(key, a, b)        -> 'connected' | 'suspect' | 'hole'
  //   __ncSeriesForwardEnd(key, after) -> {reason:'hole', resumeAt} | {reason:'live-edge'} | undefined
  //   __ncSeriesBarEnd(key, time)      -> period end in ms (start of the next bucket)
  // Custom specs use their unit: minutes as intraday, D, W and MO multiples as D, W and M. For a
  // multiple of more than one unit, the gap is measured from the end of the earlier bar, so adjacent
  // buckets stay connected. Each call is O(1) apart from cached New York calendar lookups.
  const seriesHookMemo=new Map();
  function seriesHookSpec(key,prov){
    const s=String(key??'');
    const hit=seriesHookMemo.get(s);
    if(hit)return hit;
    const parts=s.split('|');
    let out={own:false};
    if(parts.length>=3&&parts[0].toLowerCase()===prov){
      const ticker=String(parts[1]||'').trim().toUpperCase();
      const spec=ticker?parseTf(parts[2],ticker):null;
      out={own:true,spec:null};
      if(spec){
        const unitTf=spec.unit==='MO'?'M':spec.unit==='W'||spec.unit==='D'?spec.unit:spec.canonical;
        out={own:true,ticker,spec,custom:!spec.native,unitTf,multi:!spec.native&&spec.unit!=='M'&&spec.count>1,
          crypto:isCryptoTicker(ticker),headKey:ticker+':'+spec.canonical,baseHeadKey:ticker+':'+spec.baseTf};
      }
    }
    seriesHookMemo.set(s,out);
    if(seriesHookMemo.size>128)seriesHookMemo.delete(seriesHookMemo.keys().next().value);
    return out;
  }
  // End of the custom bar that contains `time`: the start of the next custom bucket. MO multiples end
  // where the group's last FXCM month ends. Other units take the smallest bucket start after the
  // bar's start that customBucketTime produces: probe one bucket plus a DST slack later, then step
  // back one bucket start at a time while an earlier one still follows the bar's start, so a short
  // last bucket of the New York day (100m, 420m) is not skipped. Without any later start in range,
  // the end is start + bucket. Intraday buckets of non-crypto symbols never end after the New York
  // 17:00 day end, so a bucket cut short by the session close ends there. At most 8 probes.
  function customPeriodEnd(time,h){
    const spec=h.spec;
    if(spec.unit==='MO'){
      const g=Math.floor(fxcmMonthIdx(time)/spec.count)*spec.count+spec.count;
      return pureNyDayStart(Date.UTC(Math.floor(g/12),g%12,1)/PURE_DAY_MS);
    }
    const start=customBucketTime(time,spec,h.ticker);
    if(!Number.isFinite(start))return NaN;
    const lenEnd=start+spec.bucketMs,slack=Math.min(3*3600000,spec.bucketMs/2);
    let end=lenEnd,next=customBucketTime(lenEnd+slack,spec,h.ticker);
    if(Number.isFinite(next)&&next>start&&next<=lenEnd+slack){
      for(let i=0;i<8;i++){
        const prev=customBucketTime(next-1,spec,h.ticker);
        if(!(Number.isFinite(prev)&&prev>start&&prev<next))break;
        next=prev;
      }
      end=next;
    }
    if(spec.unit==='M'&&!h.crypto)end=Math.min(end,pureNyDayStart(pureNyDayIdx(start)+1));
    return end>time?end:lenEnd;
  }
  function seriesBarEnd(h,time){
    return h.custom?customPeriodEnd(time,h):fxcmPeriodEnd(time,h.spec.canonical);
  }
  function seriesGap(h,a,b){
    let from=a;
    if(h.multi&&Number.isFinite(a)&&Number.isFinite(b)&&b>a){
      const end=customPeriodEnd(a,h);
      if(Number.isFinite(end)&&end>a)from=Math.min(end-1,b);
    }
    // Exact fast path without calendar lookups: under 47 h no two whole trading days can be missing,
    // under 6 days no whole week, under 27 days no whole month (DST moves the shift by at most 1 h).
    const span=b-from;
    if(span>=0&&span<(h.unitTf==='W'?6*PURE_DAY_MS:h.unitTf==='M'?27*PURE_DAY_MS:47*3600000))return 'connected';
    return classifyBarGap(from,b,h.unitTf,h.ticker);
  }
  function seriesForwardEnd(h,after){
    if(!Number.isFinite(after))return undefined;
    const mark=gapMarkFor(h.ticker,h.spec.canonical);
    if(mark){
      const resumeAt=gapMarkEnd(mark);
      if(resumeAt>after&&after>=mark.gapFrom)return {reason:'hole',resumeAt};
    }
    let headTime=heads.get(h.headKey)?.time;
    if(!Number.isFinite(headTime)&&h.custom){
      const base=heads.get(h.baseHeadKey)?.time;
      if(Number.isFinite(base))headTime=customBucketTime(base,h.spec,h.ticker);
    }
    if(Number.isFinite(headTime)&&after>=headTime)return {reason:'live-edge'};
    const k=gapMarkKey(h.ticker,h.spec.canonical),fwd=fwdEnds.get(k);
    if(fwd){
      if(Date.now()-fwd.at>=FWD_END_TTL)fwdEnds.delete(k);
      else if(fwd.from<=after+1)return {reason:'live-edge'};
    }
    return undefined;
  }
  // Installed once per window and provider: a second call (or a second load of this script) finds
  // its own flag on the current hook and keeps it.
  function installSeriesHooks(){
    const prov=cfg.prefix.slice(0,-1).toLowerCase();
    const make=(name,answer)=>{
      const prev=window[name];
      if(typeof prev==='function'&&prev.__ncSeriesHookOwner===prov)return;
      const chained=typeof prev==='function'?prev:null;
      const hook=function(key,...args){
        const h=seriesHookSpec(key,prov);
        if(!h.own)return chained?chained.call(this,key,...args):undefined;
        if(!h.spec)return undefined;
        try{return answer(h,...args)}catch{return undefined}
      };
      Object.defineProperty(hook,'__ncSeriesHookOwner',{value:prov});
      window[name]=hook;
    };
    make('__ncSeriesGap',(h,a,b)=>seriesGap(h,Number(a),Number(b)));
    make('__ncSeriesForwardEnd',(h,after)=>seriesForwardEnd(h,Number(after)));
    make('__ncSeriesBarEnd',(h,time)=>{
      const t=Number(time);
      if(!Number.isFinite(t))return undefined;
      const end=seriesBarEnd(h,t);
      return Number.isFinite(end)&&end>t?end:undefined;
    });
  }
  const dailyRefs=new Map(), dailyInflight=new Set();
  let barFallbackCount=0, warmTimer=0, warmQueue=[], warmKey='';
  const tfs=['1','2','3','5','15','30','60','120','240','D','W','M'];
  const nativeTfSet=new Set(tfs);
  const customRawMemo=new Map();
  let phase='connecting',seq=0,workspace,fetching,controller,timer,busy=false,prefetchedKey='',failStreak=0,lastPollAt=0,lastEmitAt=0;
  function parseTf(raw,symbol=''){
    const orig=String(raw??'').trim();
    if(!orig)return null;
    const upper=orig.toUpperCase();
    const isUsEq=symbol?hours?.resolveSymbolSession?.(symbol,sessionType(symbol))?.schedule==='us_equity'||/\.(US|EXT)$/i.test(symbol):false;
    const make=(canonical,unit,count,mins,bucketMs,native=false,baseTf=canonical,ratio=1)=>({canonical,unit,count,mins,bucketMs,native,baseTf,ratio});
    if(upper==='D'||upper==='1D')return make('D','D',1,1440,86400000,true,'D',1);
    if(upper==='W'||upper==='1W')return make('W','W',1,10080,604800000,true,'W',1);
    if(upper==='Y'||upper==='1Y')return make('12M','MO',12,518400,12*2592000000,false,'M',12);
    const m=/^(\d*)\s*([a-zA-Z]*)$/.exec(orig);
    if(!m)return null;
    const num=m[1]?parseInt(m[1],10):1;
    if(!Number.isFinite(num)||num<1)return null;
    const u=m[2]||'m',uLow=u.toLowerCase();
    // Check Month BEFORE minute so '3M' is 3 months while '3m' is 3 minutes.
    if(u==='M'||uLow==='mo'||uLow==='mos'||uLow==='mon'||uLow==='month'||uLow==='months'){
      if(num>120)return null;
      return num===1
        ?make('M','MO',1,43200,2592000000,true,'M',1)
        :make(num+'M','MO',num,num*43200,num*2592000000,false,'M',num);
    }
    if(uLow==='y'||uLow==='yr'||uLow==='yrs'||uLow==='year'||uLow==='years'){
      const months=num*12;if(months>120)return null;
      return make(months+'M','MO',months,months*43200,months*2592000000,false,'M',months);
    }
    if(uLow==='s'||uLow==='sec'||uLow==='secs'||uLow==='second'||uLow==='seconds')return null;
    if(uLow==='w'||uLow==='wk'||uLow==='wks'||uLow==='week'||uLow==='weeks'){
      if(num>104)return null;
      return num===1
        ?make('W','W',1,10080,604800000,true,'W',1)
        :make(num+'W','W',num,num*10080,num*604800000,false,'W',num);
    }
    let mins=0;
    if(u===''||uLow==='m'||uLow==='min'||uLow==='mins'||uLow==='minute'||uLow==='minutes')mins=num;
    else if(uLow==='h'||uLow==='hr'||uLow==='hrs'||uLow==='hour'||uLow==='hours')mins=num*60;
    else if(uLow==='d'||uLow==='day'||uLow==='days')mins=num*1440;
    else return null;
    if(mins<1||mins>432000)return null;
    const canon=String(mins);
    if(nativeTfSet.has(canon))return make(canon,'M',mins,mins,mins*60000,true,canon,1);
    if(mins===1440)return make('D','D',1,1440,86400000,true,'D',1);
    if(mins===10080)return make('W','W',1,10080,604800000,true,'W',1);
    if(mins>10080&&mins%10080===0){
      const wk=mins/10080;if(wk>104)return null;
      return make(wk+'W','W',wk,mins,wk*604800000,false,'W',wk);
    }
    if(mins>1440&&mins%1440===0){
      const dy=mins/1440;
      return make(canon,'D',dy,mins,dy*86400000,false,'D',dy);
    }
    const divisors=isUsEq?[30,15,5,3,2,1]:[60,30,15,5,3,2,1];
    const baseNum=divisors.find(d=>d<mins&&mins%d===0)||1;
    return make(canon,'M',mins,mins,mins*60000,false,String(baseNum),Math.max(1,Math.round(mins/baseNum)));
  }
  const tfName=t=>{
    const spec=parseTf(t);
    return spec?spec.canonical:String(t??'').trim();
  };
  const tfStepMs=tf=>{
    const spec=parseTf(tf);
    if(spec)return spec.bucketMs;
    return ({D:86400000,W:604800000,M:2592000000}[tf] || (Number(tf)||15)*60000);
  };
  function savedCustomTimeframes(){
    try{
      if(typeof localStorage==='undefined')return [];
      const raw=JSON.parse(localStorage.getItem('noobchart_custom_tfs_v1')||'[]');
      if(!Array.isArray(raw))return [];
      const out=[];
      for(const item of raw){
        const spec=parseTf(item);
        if(spec&&!out.includes(spec.canonical))out.push(spec.canonical);
      }
      return out;
    }catch{return [];}
  }
  const hours=window.__ncW2Calendar;
  // nyTradingMs is defined above the pure helpers' export (shared with the gap rule).
  const fxcmMonthIdx=ms=>{const d=new Date(nyTradingMs(ms));return d.getUTCFullYear()*12+d.getUTCMonth()};
  const fxcmDayIdx=ms=>Math.floor(nyTradingMs(ms)/86400000);
  const fxcmWeekIdx=ms=>Math.floor((nyTradingMs(ms)+86400000-345600000)/604800000);
  const brokerBarKey=(ms,tf)=>tf==='M'?fxcmMonthIdx(ms):tf==='W'?fxcmWeekIdx(ms):tf==='D'?fxcmDayIdx(ms):0;
  function customBucketTime(ms,spec,symbol=''){
    if(!spec||!Number.isFinite(ms))return ms;
    if(spec.unit==='MO'){
      const g=Math.floor(fxcmMonthIdx(ms)/spec.count)*spec.count;
      return Date.UTC(Math.floor(g/12),g%12,1);
    }
    if(hours?.computeSessionBarBucket){
      return hours.computeSessionBarBucket(ms,spec.bucketMs,symbol,sessionType(symbol));
    }
    if(spec.unit==='W'){
      const span=spec.count*604800000;
      return Math.floor((ms-345600000)/span)*span+345600000;
    }
    if(spec.unit==='D'){
      const dayIdx=fxcmDayIdx(ms);
      const grp=Math.floor(dayIdx/spec.count)*spec.count;
      return grp*86400000-2*3600000;
    }
    const tms=nyTradingMs(ms),dayStart=Math.floor(tms/86400000)*86400000,off=tms-ms;
    return dayStart+Math.floor((tms-dayStart)/spec.bucketMs)*spec.bucketMs-off;
  }
  function aggregateCustomBars(rawRows,spec,symbol,dropLeftPartial=false){
    const raw=cleanBars(rawRows,spec?.baseTf,symbol);
    if(!raw.length||!spec)return [];
    if(spec.native)return raw;
    // A bucket with a provisional (tick-built) base bar is unsettled until FXCM confirms every base
    // bar. The flag is set only when true; equity CFDs are never provisional.
    const equity=isEquityTicker(symbol);
    const buckets=new Map();
    for(const b of raw){
      const key=customBucketTime(b.time,spec,symbol);
      let cur=buckets.get(key);
      if(!cur){
        cur={time:key,open:b.open,high:b.high,low:b.low,close:b.close,volume:Number(b.volume||0)};
        buckets.set(key,cur);
      }else{
        cur.high=Math.max(cur.high,b.high);
        cur.low=Math.min(cur.low,b.low);
        cur.close=b.close;
        cur.volume+=Number(b.volume||0);
      }
      if(pureProvisional(b,equity))cur.unsettled=true;
    }
    const out=[...buckets.values()].sort((a,b)=>a.time-b.time);
    if(dropLeftPartial&&out.length>1&&out[0].time<raw[0].time)out.shift();
    return out;
  }
  function rememberCustomRaw(key,rows){
    if(!rows?.length)return;
    customRawMemo.delete(key);
    customRawMemo.set(key,{rows:rows.slice(-4500),at:Date.now()});
    if(customRawMemo.size>12)customRawMemo.delete(customRawMemo.keys().next().value);
  }
  function deriveBarsFrom1m(rows,mult){
    if(!Array.isArray(rows)||!rows.length||mult<=1)return [];
    const ms=mult*60000,out=[];
    for(const b of rows){
      const time=Math.floor(b.time/ms)*ms,last=out.at(-1);
      if(last?.time===time){
        last.high=Math.max(last.high,b.high);
        last.low=Math.min(last.low,b.low);
        last.close=b.close;
        last.volume=Number(last.volume||0)+Number(b.volume||0);
      }else out.push({...b,time});
    }
    if(out.length>1&&out[0].time<rows[0].time)out.shift();
    return out;
  }
  function mergeMissingMonths(monthly,daily){
    if(!Array.isArray(monthly)||!monthly.length||!Array.isArray(daily)||!daily.length)return monthly||[];
    const present=new Set(monthly.map(b=>fxcmMonthIdx(b.time)));
    const byMonth=new Map();
    for(const b of daily){
      const k=fxcmMonthIdx(b.time);
      if(present.has(k))continue;
      const g=byMonth.get(k);
      if(g)g.push(b);else byMonth.set(k,[b]);
    }
    if(!byMonth.size)return monthly;
    const minM=fxcmMonthIdx(monthly[0].time),maxM=fxcmMonthIdx(monthly.at(-1).time);
    const added=[];
    for(const [k,group] of byMonth){
      if(k<=minM||k>=maxM||!group.length)continue;
      group.sort((a,b)=>a.time-b.time);
      if(cfg.primary){
        const prev=daily.filter(b=>fxcmMonthIdx(b.time)===k-1).at(-1);
        const next=daily.find(b=>fxcmMonthIdx(b.time)===k+1);
        if(!prev||!next||group.length<12||
          [...group,next].some((b,i)=>b.time-(group[i-1]||prev).time>6*86400000))continue;
      }
      added.push({
        time:group[0].time,
        open:group[0].open,
        high:Math.max(...group.map(x=>x.high)),
        low:Math.min(...group.map(x=>x.low)),
        close:group.at(-1).close,
        volume:group.reduce((s,x)=>s+Number(x.volume||0),0),
      });
    }
    return added.length?cleanBars(monthly.concat(added)):monthly;
  }
  function recordDailyRef(ticker,rows){
    if(!Array.isArray(rows)||!rows.length)return;
    const last=rows.at(-1),prev=rows.length>=2?rows.at(-2):null;
    const prevClose=prev&&Number.isFinite(prev.close)&&prev.close>0?prev.close:Number.isFinite(last?.open)&&last.open>0?last.open:null;
    if(!prevClose)return;
    dailyRefs.set(ticker,{prevClose,at:Date.now()});
    const q=quotes.get(ticker);
    if(controller&&Number.isFinite(q?.bid)){
      const pct=((q.bid-prevClose)/prevClose)*100;
      controller._mergeQuotePrice?.(cfg.prefix+ticker,q.bid,pct,prevClose);
      controller.scheduleStreamEmit?.();
    }
  }
  function ensureDailyRef(ticker){
    if(!controller?.visible||!ticker||!catalog.has(ticker)||dailyInflight.size>=1||dailyInflight.has(ticker))return;
    const hit=dailyRefs.get(ticker);
    if(hit&&Date.now()-hit.at<900000)return;
    const dMemo=barMemo.get(ticker+':D:0');
    if(dMemo?.rows?.length){
      recordDailyRef(ticker,dMemo.rows);
      if(Date.now()-dMemo.at<600000)return;
    }
    dailyInflight.add(ticker);
    void call(cfg.primary?'warm':'bars',{symbol:ticker,tf:'D',to:'0',limit:'300'}).then(res=>{
      const rows=cleanBars(res?.bars||[]);
      if(rows.length){
        rememberMemo(ticker+':D:0',rows);
        recordDailyRef(ticker,rows);
      }
    }).catch(()=>{}).finally(()=>dailyInflight.delete(ticker));
  }
  async function repairMonthlyGaps(symbol,rows){
    if(!Array.isArray(rows)||rows.length<2)return rows;
    const nowIdx=fxcmMonthIdx(Date.now());
    let hasRecentGap=false;
    for(let i=1;i<rows.length;i++){
      const pm=fxcmMonthIdx(rows[i-1].time),nm=fxcmMonthIdx(rows[i].time);
      if(nm-pm>1&&nm>=nowIdx-16){hasRecentGap=true;break;}
    }
    if(!hasRecentGap)return rows;
    let dRows=barMemo.get(symbol+':D:0')?.rows;
    if(!dRows?.length){
      try{
        const res=await call('bars',{symbol,tf:'D',to:'0',limit:'300'});
        dRows=cleanBars(res?.bars||[]);
        if(dRows.length){rememberMemo(symbol+':D:0',dRows);recordDailyRef(symbol,dRows);}
      }catch{}
    }
    return dRows?.length?mergeMissingMonths(rows,dRows):rows;
  }

  function isPhantomStub(b){
    if(!b||!Number.isFinite(b.time)||!Number.isFinite(b.open)||!Number.isFinite(b.high)||!Number.isFinite(b.low)||!Number.isFinite(b.close))return false;
    if(Number(b.volume||0)>0)return false;
    if(!(b.high===b.low&&b.open===b.close&&b.open===b.high))return false;
    const d=new Date(b.time),dow=d.getUTCDay(),hr=d.getUTCHours(),min=d.getUTCMinutes();
    return (dow===5&&hr>=22)||dow===6||(dow===0&&(hr<21||(hr===21&&min<55)));
  }

  function isCorruptedClosedOrSpikeBar(b, tf='', symbol='', prev=null){
    if(!b||!Number.isFinite(b.time)||!Number.isFinite(b.open)||!Number.isFinite(b.high)||!Number.isFinite(b.low)||!Number.isFinite(b.close))return false;
    if(Number(b.volume||0)>0)return false;
    const tfStr=String(tf||'');
    const isIntraday=!['D','W','M'].includes(tfStr);
    const isCrypto=/^(BTC|ETH|LTC|SOL|XRP|BCH|ADA|DOT|LINK|AVAX|DOGE)/i.test(String(symbol||''));
    const d=new Date(b.time),dow=d.getUTCDay();
    if(isIntraday&&dow===6){
      const rngPct=b.high>0?(b.high-b.low)/b.high:0;
      if(!isCrypto||rngPct>0.10)return true;
    }
    if(prev&&Number.isFinite(prev.close)&&prev.close>0){
      const openJump=Math.abs(b.open-prev.close)/prev.close;
      const closeSnap=Math.abs(b.close-prev.close)/prev.close;
      if((b.open===b.low||b.open===b.high)&&openJump>0.25&&closeSnap<0.05)return true;
      if(isIntraday&&(b.open===b.low||b.open===b.high)&&openJump>0.20&&closeSnap<0.03)return true;
      const isFlat=b.open===b.close&&b.high===b.low&&b.open===b.high;
      if(isFlat&&Math.abs(b.close-prev.close)/prev.close>0.20)return true;
    }
    return false;
  }
  function isOutlierFlatBar(b,ref){
    if(!b||!(ref>0)||Number(b.volume||0)>0)return false;
    const isFlat=b.open===b.close&&b.high===b.low&&b.open===b.high;
    return isFlat&&Math.abs(b.close-ref)/ref>0.20;
  }

  function isEquityTicker(symbol=''){
    return /\.(US|EXT|DE|FR|UK|AU|HK|IT|ES|NL|CH|CA)$/i.test(String(symbol||''));
  }
  function isFlatZeroVolBar(b){
    return Boolean(b&&Number(b.volume||0)===0&&Number.isFinite(b.open)&&Number.isFinite(b.high)&&
      Number.isFinite(b.low)&&Number.isFinite(b.close)&&b.high===b.low&&b.open===b.close&&b.open===b.high);
  }
  function isWeekendClosedNow(ms=Date.now()){
    const d=new Date(ms),dow=d.getUTCDay(),hr=d.getUTCHours(),min=d.getUTCMinutes();
    return (dow===5&&hr>=22)||dow===6||(dow===0&&(hr<21||(hr===21&&min<55)));
  }
  // isCryptoTicker is defined above the pure helpers' export (shared with the gap rule).
  function missedWeekdayTradingMs(prevMs,nextMs){
    if(!Number.isFinite(prevMs)||!Number.isFinite(nextMs)||nextMs<=prevMs)return 0;
    let t=prevMs,missed=0;
    const cap=Math.min(nextMs,prevMs+14*86400000),STEP=900000;
    while(t<cap){
      const chunkEnd=Math.min(cap,t+STEP),d=new Date(t),dow=d.getUTCDay(),mod=d.getUTCHours()*60+d.getUTCMinutes();
      const wknd=(dow===5&&mod>=1305)||dow===6||(dow===0&&mod<1380);
      const roll=dow>=1&&dow<=4&&mod>=1305&&mod<1385;
      if(!wknd&&!roll)missed+=chunkEnd-t;
      t=chunkEnd;
    }
    return missed;
  }
  function hasMissingTradingGap(prevMs,nextMs,tf,symbol=''){
    if(!Number.isFinite(prevMs)||!Number.isFinite(nextMs)||nextMs<=prevMs)return false;
    const tfStr=String(tf||'');
    if(['D','W','M'].includes(tfStr)||isEquityTicker(symbol))return false;
    const step=tfStepMs(tfStr);
    const missed=isCryptoTicker(symbol)?(nextMs-prevMs):missedWeekdayTradingMs(prevMs,nextMs);
    return missed>Math.max(step*6,1800000);
  }
  const staleHealTimers=new Map(),staleHealTries=new Map();
  function scheduleStaleHeal(symbol,tf){
    const key=symbol+':'+tf;
    if(staleHealTimers.has(key)||!subs.has(key)||isAnyCellReplaying())return;
    const tries=staleHealTries.get(key)||0;
    if(tries>=8)return;
    staleHealTries.set(key,tries+1);
    const delay=Math.min(6000,1500+tries*750);
    // The timer key stays set until the heal ends, so ticks that still see the stale tail do not
    // schedule a second heal (and a second series commit) while this one loads.
    const tid=setTimeout(async()=>{
      let retry=false;
      try{
        if(!subs.has(key)||isAnyCellReplaying())return;
        retry=true;
        const res=await call('bars',{symbol,tf,to:'0',limit:'300'});
        if(!subs.has(key))return;
        const fresh=cleanBars(res?.bars||[],tf,symbol);
        const tail=fresh.at(-1);
        const cal=['D','W','M'].includes(tf);
        const healedOk=tail&&(cal?(!tail.partial&&currentPeriod(tail,tf,Date.now(),symbol)):(fresh.length>=20&&!hasMissingTradingGap(tail.time,Date.now(),tf,symbol)));
        if(healedOk){
          staleHealTries.delete(key);
          const done=await commitHeal(symbol,tf,fresh);
          retry=false;
          if(!done)return;
          const active=subs.get(key);
          if(active)for(const fn of active)try{fn({...tail})}catch{}
        }
      }catch{}finally{
        if(staleHealTimers.get(key)===tid)staleHealTimers.delete(key);
      }
      if(retry&&subs.has(key))scheduleStaleHeal(symbol,tf);
    },delay);
    staleHealTimers.set(key,tid);
  }
  // Joins a successful stale-heal window `fresh` to the live memo, the Vela cache store and every
  // live chart of symbol/tf. A series whose last bar before fresh[0] connects keeps its older bars
  // (mergeHealedSeries). For a chart that does not connect, up to min(1200, loaded - fresh) older
  // bars are first reloaded backward from needOlderFrom, and that chart joins older + fresh (older
  // loaded bars stay only when they connect to the reloaded bars); a failed or empty reload leaves
  // fresh alone. Charts commit through the patch applier: preserveView: true, one setBarSeries,
  // the history refresh deferred, queued during a gesture or a Vela gap heal. Returns false when the
  // last subscriber left during the reload.
  async function commitHeal(symbol,tf,fresh){
    const key=symbol+':'+tf,gap=(a,b)=>hasMissingTradingGap(a,b,tf,symbol);
    const targets=()=>(workspace?.cells?.()||[]).map(c=>[c?.chart,patchTarget(c?.chart,symbol,tf,true)]).filter(([,o])=>o);
    let need=0,olderFrom=null;
    for(const [,o] of targets()){
      const m=mergeHealedSeries(o.rawBars,fresh,gap);
      if(m.connected)continue;
      olderFrom=m.needOlderFrom;
      need=Math.max(need,Math.min(1200,Math.max(0,o.rawBars.length-fresh.length)));
    }
    let reloaded=fresh;
    if(need>0&&Number.isFinite(olderFrom)){
      try{
        const older=(await fetchBarSlice(symbol,tf,{to:olderFrom},need)).filter(b=>b.time<fresh[0].time);
        if(older.length)reloaded=older.concat(fresh);
      }catch{}
      if(!subs.has(key))return false;
    }
    const windowFor=rows=>mergeHealedSeries(rows,fresh,gap).connected?fresh:reloaded;
    const memo=barMemo.get(key+':0');
    rememberMemo(key+':0',memo?.rows?.length?healedBars(memo.rows,windowFor(memo.rows),symbol,tf):fresh,false);
    updateTail(key,fresh.at(-1));
    liveReady.add(key);
    healStoreSeries(symbol,tf,windowFor);
    for(const [chart,o] of targets())stageSeries(o,chart,symbol,tf,null,windowFor(o.rawBars));
    if(patchQueue.size)requestDeferredFlush();
    queueSettle(symbol,tf,settleSeries(symbol,tf,fresh));
    return true;
  }
  function cleanBars(rows,tf='',symbol=''){
    if(!Array.isArray(rows)||!rows.length)return [];
    const tfStr=String(tf||'');
    const isIntraday=!['D','W','M'].includes(tfStr);
    const step=tfStepMs(tfStr);
    const byTime=new Map();
    for(const b of rows){
      if(!b||!Number.isFinite(b.time)||!Number.isFinite(b.open)||!Number.isFinite(b.close))continue;
      const hi=Number.isFinite(b.high)?Math.max(b.high,b.open,b.close):Math.max(b.open,b.close);
      const lo=Number.isFinite(b.low)?Math.min(b.low,b.open,b.close):Math.min(b.open,b.close);
      byTime.set(b.time,hi===b.high&&lo===b.low?b:{...b,high:hi,low:lo});
    }
    const sorted=[...byTime.values()].sort((a,b)=>a.time-b.time);
    const out=[];
    const poisonedCloses=new Set();
    for(const b of sorted){
      if(isCorruptedClosedOrSpikeBar(b,tfStr,symbol,out.at(-1)||null)){
        if(Number.isFinite(b.close))poisonedCloses.add(b.close);
        continue;
      }
      // Strip flat zero-volume echo stubs inheriting a dropped spike close (e.g. USOIL 30m 81.850).
      if((isIntraday||tfStr==='D')&&isFlatZeroVolBar(b)&&poisonedCloses.has(b.close))continue;
      poisonedCloses.clear();
      out.push(b);
    }
    while(out.length>0&&isPhantomStub(out[out.length-1]))out.pop();
    if(isIntraday&&!isEquityTicker(symbol)&&out.length>1&&!isWeekendClosedNow()){
      const now=Date.now();
      while(out.length>1&&isFlatZeroVolBar(out[out.length-1])&&now-out[out.length-1].time>=step*2)out.pop();
    }
    return out;
  }

  function info(ticker){
    const sym=catalog.get(ticker),digits=sym?.digits??5;
    const type=/^(BTC|ETH|LTC|SOL|XRP|BCH|ADA|DOT|LINK|AVAX|DOGE)/.test(ticker)?'crypto':
      /\.(US|EXT|DE|FR|UK|AU|HK|IT|ES|NL|CH|CA)$/.test(ticker)?'stock':
      /^(XAU|XAG|USOIL|UKOIL|NGAS|COPPER)/.test(ticker)?'commodity':
      sym?.name.includes('/')?'forex':'cfd';
    const session=hours?.resolveSymbolSession(ticker,type==='crypto'?'fx_1700':type);
    return {ticker,description:(sym?.name||ticker)+' · '+cfg.label,digits,decimals:digits,mintick:10**(-digits),
      type,timezone:session?.timezone||'America/New_York',session:session?.session||'1700-1700',volume:true};
  }
  function brokerTag(){return cfg.tag;}
  // Request-scoped results (to>0 or from-anchored) never change the provider phase.
  // Live results set it only for provider-level phases; request-level ones (timeout, invalid) are ignored.
  const PROVIDER_PHASES=new Set(['unpaired','offline','keychain-error','session-failed','launch-failed','connecting','loading']);
  function notePhase(res,scoped){
    const next=res?.phase;
    if(scoped||!next||next==='ready'||!PROVIDER_PHASES.has(next))return;
    phase=next;attach();
  }
  let lastAttach=0;
  function attach(){
    lastAttach=Date.now();
    const ws=window.__ncActiveWorkspace;
    if(ws?.feed?.registerProvider&&ws!==workspace){
      workspace=ws;
      Promise.resolve(ws.feed.registerProvider(cfg.id,provider)).catch(()=>{workspace=null});
    }
    const ctrl=window.__ncWatchlistCtrl;
    if(ctrl&&catalog.size&&(controller!==ctrl||!ctrl.csvItems?.some(x=>x.feed===cfg.id))){
      controller=ctrl;
      const preferred=['EURUSD','GBPUSD','USDJPY','XAUUSD','BTCUSD','ETHUSD','NAS100','US30','SPX500'];
      const rank=k=>preferred.includes(k)?preferred.indexOf(k):preferred.length;
      const rows=[...catalog.keys()].sort((a,b)=>rank(a)-rank(b)||a.localeCompare(b)).map(k=>({symbol:cfg.prefix+k,name:info(k).description,tag:brokerTag(),feed:cfg.id,type:info(k).type}));
      ctrl.csvItems=rows.concat((ctrl.csvItems||[]).filter(x=>x.feed!==cfg.id));
      ctrl.emit?.();
    }
    if(cfg.primary&&window.__ncSymbolSearchOpen)installFilter();
    for(const {chart} of ws?.cells?.()||[]){if(cfg.primary)restoreLegacy(chart);status(chart)}
  }
  // The shared site can restore an archived desktop symbol. Migrate only a
  // matching instrument, leaving history and broker-specific drawing keys intact.
  function restoreLegacy(chart){
    const original=chart?.market?.symbol||'';
    if(!/^MT5:/i.test(original)||chart.replay?.state?.active||!catalog.size||migrating.has(chart))return;
    const ticker=original.slice(4).toUpperCase().replace(/\.SML$/,'');
    if(!catalog.has(ticker))return;
    migrating.add(chart);
    Promise.resolve(chart.setMarket({symbol:'FXCM:'+ticker})).catch(()=>{}).finally(()=>migrating.delete(chart));
  }
  const migrating=new WeakSet();
  const statusCache=new Map();
  function marketState(ticker,now){
    const old=statusCache.get(ticker);
    if(old&&old.until>now)return old.value;
    const value=hours?.computeCurrentMarketStatus(ticker,sessionType(ticker),now);
    statusCache.set(ticker,{until:now+10000,value});
    return value;
  }
  function sessionType(ticker){
    return info(ticker).type==='crypto'?'fx_1700':info(ticker).type;
  }
  function updateStatusAvatar(cell,symbol,enabled){
    const avatar=cell?.querySelector?.('.vela-sl-avatar');
    if(!avatar)return;
    const iconLib=window.__ncSymbolIcons;
    if(iconLib?.applyAvatar){
      if(enabled){
        const ticker=symbol.slice(cfg.prefix.length).toUpperCase();
        avatar.dataset.fxcmBadge=ticker;
        avatar.dataset.fxcmOwner=cfg.id;
      }else if(avatar.dataset.fxcmOwner===cfg.id){
        delete avatar.dataset.fxcmBadge;delete avatar.dataset.fxcmOwner;
      }
      iconLib.applyAvatar(avatar,symbol);
      return;
    }
    if(!enabled){
      if(avatar.dataset.fxcmBadge&&(!avatar.dataset.fxcmOwner||avatar.dataset.fxcmOwner===cfg.id)){
        avatar.innerHTML=avatar.dataset.fxcmOrigHtml||'';
        avatar.style.cssText=avatar.dataset.fxcmOrigStyle||'';
        delete avatar.dataset.fxcmBadge;delete avatar.dataset.fxcmOwner;delete avatar.dataset.fxcmOrigHtml;delete avatar.dataset.fxcmOrigStyle;
      }
      return;
    }
    const ticker=symbol.slice(cfg.prefix.length).toUpperCase();
    if(avatar.dataset.fxcmBadge===ticker&&avatar.dataset.fxcmOwner===cfg.id)return;
    if(!avatar.dataset.fxcmBadge){
      avatar.dataset.fxcmOrigHtml=avatar.innerHTML;
      avatar.dataset.fxcmOrigStyle=avatar.getAttribute('style')||'';
    }
    avatar.dataset.fxcmBadge=ticker;
    avatar.dataset.fxcmOwner=cfg.id;
    // Self-backed inline SVG fallback (circle baked inside SVG so CSS resets can never strip the fill).
    avatar.style.cssText='width:18px;height:18px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;flex:none;background:transparent;padding:0;overflow:hidden;';
    const short=escapeXml(ticker.replace(/(SPOT|USD|USDT|\.EXT|\.US)$/g,'').slice(0,2)||ticker.slice(0,2)||'FX');
    const bg=/^(XAU|GOLD|PAXG)/.test(ticker)?'#f59e0b':/^(XAG|SILVER)/.test(ticker)?'#64748b':/^BTC/.test(ticker)?'#F7931A':/^ETH/.test(ticker)?'#627EEA':'#2563EB';
    avatar.innerHTML='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" style="display:block"><circle cx="12" cy="12" r="11" fill="'+bg+'"/><text x="12" y="15.5" text-anchor="middle" fill="#fff" font-family="system-ui,sans-serif" font-size="9" font-weight="700">'+short+'</text></svg>';
  }
  function status(c){
    const renderer=c?.renderer?.renderer||c?.renderer;
    const cell=renderer?.wrapper?.closest?.('.vela-cell');
    const symbol=c.market?.symbol||'',upper=symbol.toUpperCase();
    const isFxcm=upper.startsWith(cfg.prefix),ticker=symbol.slice(cfg.prefix.length).toUpperCase();
    updateStatusAvatar(cell,symbol,isFxcm);
    const metaEl=cell?.querySelector?.('.vela-sl-meta');
    if(isFxcm&&metaEl&&/\bFXCM Demo\b/i.test(metaEl.textContent||'')){
      metaEl.textContent=metaEl.textContent.replace(/\bFXCM Demo\b/gi,'FXCM');
    }
    const icon=cell?.querySelector('.vela-sl-market');
    if(!icon)return;
    const enabled=isFxcm&&!c.replay?.state?.active;
    let alt=cell.querySelector('[data-fxcm-status]');
    if(!enabled&&alt&&alt.dataset.fxcmStatus&&alt.dataset.fxcmStatus!==cfg.id)return;
    const q=quotes.get(ticker),now=Date.now();
    const live=phase==='ready'&&q&&Math.abs(now-q.time)<15000;
    // The hosted chart treats all BTC pairs as 24/7. FXCM trades crypto CFDs in sessions.
    const closed=enabled&&!live&&['closed','holiday','pre','post'].includes(marketState(ticker,now));
    const partial=enabled&&heads.get(ticker+':'+tfName(c.market.timeframe))?.partial;
    const state=!enabled?'':phase!=='ready'?'Feed offline':closed?'Market Closed':q&&now-q.time>60000?'Delayed quote — live ticks stalled':partial?'Incomplete FXCM history · live bids only for the missing period':'';
    if(!state||(closed&&icon.dataset.status==='closed')){
      if(alt){alt.remove();icon.style.removeProperty('display')}
      return;
    }
    if(!alt){
      alt=document.createElement('span');alt.dataset.fxcmStatus=cfg.id;
      alt.style.cssText='display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;font:600 11px system-ui;cursor:help';
      icon.after(alt);
    }else alt.dataset.fxcmStatus=cfg.id;
    icon.style.setProperty('display','none','important');
    if(alt.title===state)return;
    alt.title=state;alt.setAttribute('aria-label',state);
    alt.style.color=closed?'#9ca3af':'#e3ad50';
    alt.style.background=closed?'#9ca3af33':'#e3ad5033';
    alt.innerHTML=closed?'<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>':'!';
  }
  // Use the existing React result list, keyboard selection and watchlist actions.
  function installFilter(){
    const input=document.querySelector('input[placeholder^="Symbol, description"]');
    if(!input)return false;
    const dialog=input.closest('[role="dialog"]')||input.parentElement.parentElement;
    const peer=[...dialog.querySelectorAll('button')].find(b=>b.textContent.trim()==='BlackBull');
    if(!peer)return false;
    const group=peer.parentElement,all=group.firstElementChild;
    const statusText=p=>p==='ready'?'Ready':p==='connecting'?'Connecting':p==='loading'?'Loading':p;
    const summary=sharedBackendState.map(b=>b.label+' ('+b.source+'): '+statusText(b.phase)).join(' | ');
    const found=group.querySelector('[data-fxcm]');
    const hint=phase==='ready'?cfg.label+' · '+catalog.size+' symbols · '+summary:phase==='unpaired'?'FXCM feed is not paired on this Mac':phase==='keychain-error'?'FXCM Keychain access denied':cfg.label+' · '+phase;
    if(found){if(found.title!==hint)found.title=hint;return true}
    const chip=peer.cloneNode(false);
    chip.dataset.fxcm='1';chip.textContent=cfg.label;chip.title=hint;
    const inactive=[...group.children].find(b=>b.className.includes('border-'))?.className;
    const active=[...group.children].find(b=>!b.className.includes('border-'))?.className;
    const selected=()=>/^FXCM:/i.test(input.value);
    function paint(){
      const on=selected();
      chip.className=on?active:inactive;
      chip.setAttribute('aria-pressed',String(on));
      if(on)all.className=inactive;
      else if(![...group.children].some(b=>b!==chip&&b.className===active))all.className=active;
    }
    function search(value){
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.focus();input.setSelectionRange(value.length,value.length);
      requestAnimationFrame(paint);
    }
    group.addEventListener('click',event=>{
      if(event.target!==chip&&selected())search(input.value.slice(5));
    },true);
    input.addEventListener('input',()=>requestAnimationFrame(paint));
    chip.addEventListener('click',()=>{
      const term=input.value.trim().replace(/^[^:]+:/,'').replaceAll('/','');
      all.click();search('FXCM:'+term);
    });
    // Start one likely chart load only after the pointer rests on a result.
    // Passing over a list while scrolling must not flood the SDK.
    let hover, lastPrefetch=0;
    dialog.addEventListener('pointerover',e=>{
      clearTimeout(hover);
      const row=e.target.closest?.('button');
      if(!row||!row.textContent.includes('· FXCM'))return;
      const symbol=(row.querySelector(':scope > div span.font-mono')||row.querySelector('span.font-mono'))?.textContent.trim().toUpperCase();
      if(!symbol||!catalog.has(symbol))return;
      hover=setTimeout(()=>{
        const market=workspace?.active?.chart?.market;
        const spec=parseTf(market?.timeframe,cfg.prefix+symbol);
        if(!row.isConnected||!row.matches(':hover')||document.hidden||
           !spec?.native||market.symbol===cfg.prefix+symbol||Date.now()-lastPrefetch<1800)return;
        lastPrefetch=Date.now();
        void call('bars',{symbol,tf:spec.canonical,to:'0'}).catch(()=>{});
      },220);
    });
    peer.after(chip);
    new MutationObserver(paint).observe(input.parentElement,{childList:true});
    paint();return true;
  }
  function updateCommands(){
    for(const label of document.querySelectorAll('[cmdk-item] span')){
      if(label.textContent.startsWith('24/7 Brokers (Exness'))label.textContent='Broker connections';
    }
  }
  if(cfg.primary){
    window.addEventListener('keydown',e=>{
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k')setTimeout(updateCommands,100);
    },true);
    window.addEventListener('click',e=>{
      if(e.target.closest?.('button')?.textContent?.includes('Search'))setTimeout(updateCommands,100);
    },true);
    window.addEventListener('noobchart:open-symbol-search',()=>{
      let attempts=0;
      function check(){if(!installFilter()&&++attempts<30)setTimeout(check,35)}
      setTimeout(check,0);
    });
  }
  async function list(){
    if(catalog.size)return;
    if(!fetching)fetching=(async()=>{
      const res=await call('symbols');
      phase=res?.phase||'offline';
      if(Array.isArray(res?.backends))sharedBackendState=res.backends;
      if(phase!=='ready')return;
      for(const s of res.symbols)catalog.set(s.ticker,s);
      workspace=null;
    })().finally(()=>fetching=null);
    await fetching;
  }
  function yieldHistoryBatch(){
    const r=workspace?.active?.chart?.renderer;
    if(!r||typeof performance==='undefined')return;
    const busy=performance.now()<((r?.renderer||r)?.__ncInteractionUntil||0);
    // A hidden WebView may suspend animation frames indefinitely.
    return new Promise(resolve=>setTimeout(resolve,busy?32:0));
  }
  function rememberMemo(key,rows,complete=false){
    if(!rows.length)return;
    const cap=tierCfg()?.maxBarMemo??32;
    barMemo.delete(key);
    barMemo.set(key,{rows,at:Date.now(),complete:Boolean(complete)});
    while(barMemo.size>cap)barMemo.delete(barMemo.keys().next().value);
  }
  function updateTail(key,bar){
    heads.set(key,bar);
    const memoKey=key+':0';
    const memo=barMemo.get(memoKey);
    if(!memo?.rows.length)return;
    const rows=memo.rows,last=rows.at(-1);
    if(last.time===bar.time)rows[rows.length-1]=bar;
    else if(last.time<bar.time){
      // A quote after sleep cannot certify all intervening minutes.
      const tf=key.split(':')[1];
      if(Number(tf)>0&&bar.time-last.time>tfStepMs(tf)){barMemo.delete(memoKey);return}
      rows.push(bar);
      if(rows.length>3600)rows.shift();
    }
    memo.at=Date.now();
  }
  // Refresh the broker open and extrema after the first tick, including after sleep.
  const refreshing=new Set();
  // Official closed-bar corrections. Vela's updateBar ignores bars older than the live head, so a
  // confirmed closed bar is written into the series in place with one setBarSeries (view kept).
  // While a pan or zoom is active (renderer.__ncInteractionUntil, performance.now() clock) a cell's
  // patches wait in patchQueue. Each orchestrator then gets one history refresh in notifyQueue,
  // never in the task that set the series. Both queues flush on an idle callback (1 s timeout) or
  // on the next poll, whichever comes first; without requestIdleCallback the poll alone flushes.
  // A stale-heal window uses the same queue entry (`heal`), so a heal and patches queued for one
  // orchestrator commit together with one setBarSeries.
  const patchQueue=new Map(),notifyQueue=new Map();
  let deferRound=0,idleHandle=0;
  const patchOpts=symbol=>({halfTick:0.5*10**-(catalog.get(symbol)?.digits??5),equity:isEquityTicker(symbol)});
  const hasIdle=()=>typeof window.requestIdleCallback==='function';
  function chartInteracting(chart){
    const r=chart?.renderer?.renderer||chart?.renderer;
    const until=Number(r?.__ncInteractionUntil)||0;
    return until>0&&typeof performance!=='undefined'&&performance.now()<until;
  }
  // The orchestrator of a live chart that shows symbol/tf. Replay, a market switch and a heal load
  // their own series, so those charts are left alone. A stale heal (`heal`) also targets a chart
  // whose Vela gap heal is running and waits for it, because that heal only appends bars after the
  // stale tail.
  function patchTarget(chart,symbol,tf,heal=false){
    const o=chart?.orchestrator;
    if(chart?.market?.symbol!==cfg.prefix+symbol||tfName(chart.market.timeframe)!==tf||chart.replay?.state?.active||
        !o?.live||o.replayQueue||(o.healing&&!heal)||o.switchingMarket||!o.canHeal?.()||
        typeof o.setBarSeries!=='function'||!Array.isArray(o.rawBars))return null;
    return o;
  }
  // Every patch is a closed bar, so in a cache it may also match the last row.
  function patchCachedRows(rows,patches,opts){
    const res=patchClosedBars(rows,patches,opts);
    const last=rows.at(-1),p=last&&patches.find(x=>x.time===last.time);
    if(p&&!pureSameBar(last,p,opts.halfTick)){res.bars[res.bars.length-1]={...p};res.changed=true}
    return res;
  }
  // Vela cache store keys are `fxcm|TICKER|tf` (plus an optional `|session`). Arrays are replaced.
  function storeSeriesFor(symbol,tf){
    const store=workspace?.feed?.cache?.store,series=store?.series,hits=[];
    if(typeof series?.entries!=='function'||typeof series.set!=='function')return {store,hits};
    const prov=cfg.prefix.slice(0,-1).toLowerCase();
    for(const [k,rows] of series.entries()){
      const [p,t,f]=String(k).split('|');
      if(p===prov&&String(t||'').toUpperCase()===symbol&&tfName(f)===tf&&Array.isArray(rows)&&rows.length)hits.push([k,rows]);
    }
    return {store,hits};
  }
  function patchStoreSeries(symbol,tf,patches,opts){
    const {store,hits}=storeSeriesFor(symbol,tf);
    for(const [k,rows] of hits){
      const res=patchCachedRows(rows,patches,opts);
      if(res.changed)store.series.set(k,res.bars);
    }
  }
  // `win` (a stale-heal window) joined to `loaded` by mergeHealedSeries. Bars at or after the last
  // window bar that `loaded` already holds arrived live after the heal fetch (a gesture or a Vela
  // gap heal can delay the commit), so they replace the window's copies.
  function healedBars(loaded,win,symbol,tf){
    const rows=Array.isArray(loaded)?loaded:[];
    const bars=mergeHealedSeries(rows,win,(a,b)=>hasMissingTradingGap(a,b,tf,symbol)).bars;
    const end=bars.at(-1)?.time;
    const live=pureSorted(rows.filter(b=>b?.time>=end));
    if(!live.length)return bars;
    return bars.filter(b=>b.time<live[0].time).concat(live);
  }
  // A disconnected heal drops older cached bars, so the cached range then starts at the window.
  function healStoreSeries(symbol,tf,windowFor){
    const {store,hits}=storeSeriesFor(symbol,tf);
    for(const [k,rows] of hits){
      const bars=healedBars(rows,windowFor(rows),symbol,tf);
      if(!bars.length)continue;
      store.series.set(k,bars);
      const from=store.coveredFrom?.get?.(k);
      if(Number.isFinite(from)&&from<bars[0].time)store.coveredFrom.set?.(k,bars[0].time);
    }
  }
  // The bar shown before the live head, from the live memo or a chart that ends at the head.
  function headPredecessor(key,symbol,tf,head){
    const rows=barMemo.get(key+':0')?.rows;
    if(rows?.length>1&&rows.at(-1).time===head.time)return rows.at(-2);
    for(const {chart} of workspace?.cells?.()||[]){
      const bars=chart?.orchestrator?.rawBars;
      if(chart?.market?.symbol===cfg.prefix+symbol&&tfName(chart.market.timeframe)===tf&&
          Array.isArray(bars)&&bars.length>1&&bars.at(-1)?.time===head.time)return bars.at(-2);
    }
    return null;
  }
  function requestDeferredFlush(){
    if(idleHandle||!hasIdle())return;
    try{idleHandle=window.requestIdleCallback(()=>{idleHandle=0;flushDeferred(true)},{timeout:1000})||-1}catch{idleHandle=0}
  }
  // A queued entry waits during a gesture; one with a heal window also waits for a Vela gap heal.
  const entryBusy=(o,entry)=>chartInteracting(entry.chart)||Boolean(entry.heal&&o.healing);
  // One setBarSeries for a queue entry: the heal window joined to the shown series, then the patches.
  function commitStaged(o,entry){
    let bars=o.rawBars,changed=false;
    if(entry.heal){bars=healedBars(bars,entry.heal,entry.symbol,entry.tf);changed=bars.length>0}
    if(entry.patches.size){
      const res=patchClosedBars(bars,[...entry.patches.values()],patchOpts(entry.symbol));
      bars=res.bars;changed=changed||res.changed;
    }
    if(!changed)return;
    try{o.setBarSeries(bars,{preserveView:true})}catch{return}
    notifyQueue.set(o,{chart:entry.chart,round:deferRound});
    requestDeferredFlush();
  }
  // Adds patches and/or a heal window to the orchestrator's entry, then commits the entry unless it
  // must wait. A heal window supersedes the patches queued before it from its first bar on.
  function stageSeries(o,chart,symbol,tf,patches,heal){
    let entry=patchQueue.get(o);
    if(entry&&(entry.chart!==chart||entry.symbol!==symbol||entry.tf!==tf)){patchQueue.delete(o);entry=null}
    if(!entry)entry={chart,symbol,tf,patches:new Map(),heal:null};
    if(heal?.length){
      for(const t of [...entry.patches.keys()])if(t>=heal[0].time)entry.patches.delete(t);
      entry.heal=heal;
    }
    for(const p of patches||[])entry.patches.set(p.time,p);
    if(entryBusy(o,entry)){patchQueue.set(o,entry);return}
    patchQueue.delete(o);
    commitStaged(o,entry);
  }
  function flushDeferred(fromIdle){
    if(!patchQueue.size&&!notifyQueue.size)return;
    deferRound++;
    const shown=new Set((workspace?.cells?.()||[]).map(c=>c?.chart));
    for(const [o,entry] of [...patchQueue]){
      if(!shown.has(entry.chart)||patchTarget(entry.chart,entry.symbol,entry.tf,Boolean(entry.heal))!==o){patchQueue.delete(o);continue}
      if(entryBusy(o,entry))continue;
      patchQueue.delete(o);
      commitStaged(o,entry);
    }
    if(fromIdle||!hasIdle()){
      for(const [o,n] of [...notifyQueue]){
        // A series set in this flush is refreshed by the next one.
        if(n.round>=deferRound||chartInteracting(n.chart))continue;
        notifyQueue.delete(o);
        if(!shown.has(n.chart)||n.chart.replay?.state?.active||o.replayQueue)continue;
        try{o.notifySessionsBars?.('history')}catch{}
      }
    }
    // An idle callback does not re-arm itself during a gesture; the next poll does.
    if(!fromIdle&&(patchQueue.size||notifyQueue.size))requestDeferredFlush();
  }
  // Writes official closed bars (volume > 0, settled; any equity CFD bar) into the provider caches,
  // the Vela cache store and every live chart that shows symbol/tf. A provisional successor opens
  // at the confirmed close. Subscribers keep receiving bars from the callers and from the head.
  function applyOfficial(symbol,tf,officialBars){
    const key=symbol+':'+tf,head=heads.get(key),opts=patchOpts(symbol);
    const patches=(Array.isArray(officialBars)?officialBars:[officialBars]).filter(b=>b&&Number.isFinite(b.time)&&
      PURE_OHLC.every(k=>Number.isFinite(b[k]))&&pureOfficial(b,opts.equity)&&!b.unsettled&&!(head&&b.time>=head.time));
    if(!patches.length)return;
    for(const [k,memo] of barMemo){
      if(!k.startsWith(key+':')||!memo?.rows?.length)continue;
      const res=patchCachedRows(memo.rows,patches,opts);
      if(res.changed)memo.rows=res.bars;
    }
    patchStoreSeries(symbol,tf,patches,opts);
    const pred=head&&pureProvisional(head,opts.equity)?headPredecessor(key,symbol,tf,head):null;
    if(pred&&Number.isFinite(pred.time)){
      const next=patchClosedBars([pred,head],patches,opts).bars[1];
      if(next!==head){
        updateTail(key,next);
        const set=subs.get(key);
        if(set)for(const fn of set)try{fn({...next})}catch{}
      }
    }
    for(const {chart} of workspace?.cells?.()||[]){
      const o=patchTarget(chart,symbol,tf);
      if(o)stageSeries(o,chart,symbol,tf,patches,null);
    }
    if(patchQueue.size)requestDeferredFlush();
  }
  // Settle queue. A provisional (volume 0) or unsettled closed bar among the last 8 shown bars is
  // requested again 3 s, 9 s and 25 s after its bucket closed; an overdue try waits at least the
  // gap to the previous try. Official results go through applyOfficial. poll() starts at most one
  // due request at a time and no timer is set here. An entry is dropped once settled, after the
  // third try, when its bar leaves the last 8 bars or on the last unsubscribe. Replay pauses the
  // queue without spending tries. Equity CFDs are never provisional, so they are never queued.
  const SETTLE_AFTER=[3000,9000,25000],SETTLE_WINDOW=8;
  const settleQueue=new Map();
  let settleBusy=false;
  const settlePaused=()=>(workspace?.cells?.()||[]).some(c=>Boolean(c?.chart?.replay?.state?.active||c?.chart?.orchestrator?.replayQueue));
  const settleOpen=b=>pureProvisional(b,false)||Boolean(b?.unsettled);
  // Trading-clock ms (NY 17:00 = midnight) back to UTC ms, also next to a DST change.
  function fromTradingMs(t){
    let ms=t-2*3600000;
    for(let i=0;i<3;i++)ms=t-(nyTradingMs(ms)-ms);
    return ms;
  }
  // When the bucket that starts at `time` closes: the next bucket start as the provider buckets bars.
  function bucketCloseAt(time,tf,symbol){
    const spec=parseTf(tf,symbol);
    if(!spec||!Number.isFinite(time))return NaN;
    const c=spec.canonical;
    if(spec.native&&!['D','W','M'].includes(c))return time+spec.bucketMs;
    if(c==='D')return fromTradingMs((fxcmDayIdx(time)+1)*86400000);
    if(c==='W')return fromTradingMs(((fxcmWeekIdx(time)+1)*7+3)*86400000);
    if(c==='M'||spec.unit==='MO'){
      const n=spec.native?1:spec.count,g=Math.floor(fxcmMonthIdx(time)/n)*n+n;
      return fromTradingMs(Date.UTC(Math.floor(g/12),g%12,1));
    }
    // Other custom buckets can end early at a session edge: find the first minute of a later bucket.
    let lo=time,hi=time+spec.bucketMs;
    if(customBucketTime(hi-1,spec,symbol)===time)return hi;
    while(hi-lo>60000){
      const mid=lo+Math.max(60000,Math.floor((hi-lo)/120000)*60000);
      if(mid>=hi)break;
      if(customBucketTime(mid,spec,symbol)===time)lo=mid;else hi=mid;
    }
    return hi;
  }
  // The series shown for symbol/tf: the live memo, else `fallback`, else a live chart's bars.
  function settleSeries(symbol,tf,fallback){
    const memo=barMemo.get(symbol+':'+tf+':0')?.rows;
    if(memo?.length)return memo;
    if(Array.isArray(fallback)&&fallback.length)return fallback;
    for(const {chart} of workspace?.cells?.()||[]){
      const bars=chart?.orchestrator?.rawBars;
      if(chart?.market?.symbol===cfg.prefix+symbol&&tfName(chart.market.timeframe)===tf&&!chart.replay?.state?.active&&
          Array.isArray(bars)&&bars.length)return bars;
    }
    return null;
  }
  // The last 8 bars of `rows`, ending at the live head when the head is newer.
  function lastShown(rows,head){
    const win=(Array.isArray(rows)?rows:[]).slice(-SETTLE_WINDOW).filter(b=>Number.isFinite(b?.time));
    if(Number.isFinite(head?.time)&&!(win.at(-1)?.time>=head.time))win.push(head);
    return win.slice(-SETTLE_WINDOW);
  }
  // Queues the open closed bars among the last 8 bars of `rows` (the forming bar is never queued)
  // and forgets bars that `rows` now shows as official.
  function queueSettle(symbol,tf,rows){
    const key=symbol+':'+tf;
    if(!subs.has(key)||isEquityTicker(symbol)||!Array.isArray(rows)||rows.length<2)return;
    const win=lastShown(rows,heads.get(key)),end=win.at(-1)?.time;
    let q=settleQueue.get(key);
    for(const b of win){
      if(!(b.time<end))continue;
      if(!settleOpen(b)){q?.delete(b.time);continue}
      if(q?.has(b.time))continue;
      const closeAt=bucketCloseAt(b.time,tf,symbol);
      if(!Number.isFinite(closeAt))continue;
      if(!q)settleQueue.set(key,q=new Map());
      q.set(b.time,{time:b.time,closeAt,tries:0,dueAt:closeAt+SETTLE_AFTER[0]});
    }
    if(q&&!q.size)settleQueue.delete(key);
  }
  // Starts the oldest due settle request (one at a time). Native timeframes request `bars` back to
  // the oldest pending bar plus 2 (at most 300); custom timeframes request ratio * (n + 2) base bars
  // (at most 1500) and aggregate them.
  function runSettle(){
    if(settleBusy||!settleQueue.size||settlePaused())return;
    const now=Date.now();
    let pick=null;
    for(const [key,q] of [...settleQueue]){
      if(!subs.has(key)){settleQueue.delete(key);continue}
      if(![...q.values()].some(e=>e.dueAt<=now))continue;
      const [symbol,tf]=key.split(':');
      const win=lastShown(settleSeries(symbol,tf),heads.get(key)),shown=new Map(win.map(b=>[b.time,b]));
      const first=win[0]?.time,last=win.at(-1)?.time;
      for(const e of [...q.values()]){
        const b=shown.get(e.time);
        if(!(e.time>=first&&e.time<last)||(b&&!settleOpen(b)))q.delete(e.time);
      }
      if(!q.size){settleQueue.delete(key);continue}
      for(const e of q.values()){
        if(e.dueAt<=now&&(!pick||e.dueAt<pick.dueAt))pick={key,symbol,tf,win,dueAt:e.dueAt};
      }
    }
    const spec=pick&&parseTf(pick.tf,pick.symbol);
    if(!spec){if(pick)settleQueue.delete(pick.key);return}
    const {key,symbol,tf,win}=pick;
    const oldest=Math.min(...settleQueue.get(key).keys());
    const back=Math.max(1,win.filter(b=>b.time>oldest).length);
    const set=subs.get(key);
    settleBusy=true;
    void (async()=>{
      let rows=[];
      try{
        if(spec.native){
          const res=await call('bars',{symbol,tf,to:'0',limit:String(Math.min(300,back+2))});
          rows=cleanBars(res?.bars||[],tf,symbol);
        }else{
          const need=Math.min(1500,spec.ratio*(back+2));
          const res=await call('bars',{symbol,tf:spec.baseTf,to:'0',limit:String(need)});
          let raw=cleanBars(res?.bars||[],spec.baseTf,symbol);
          if(spec.baseTf==='M'&&raw.length)raw=await repairMonthlyGaps(symbol,raw);
          rows=aggregateCustomBars(raw,spec,symbol,true);
        }
      }catch{rows=[]}
      try{
        if(subs.get(key)!==set)return;
        const end=Math.max(rows.at(-1)?.time??-Infinity,heads.get(key)?.time??-Infinity);
        const official=rows.filter(b=>b.time<end&&pureOfficial(b,false)&&!b.unsettled);
        if(official.length)applyOfficial(symbol,tf,official);
        const q=settleQueue.get(key);
        if(!q)return;
        const settled=new Set(official.map(b=>b.time)),paused=settlePaused();
        for(const e of [...q.values()]){
          if(settled.has(e.time)){q.delete(e.time);continue}
          if(paused||e.dueAt>now)continue;
          e.tries++;
          if(e.tries>=SETTLE_AFTER.length){q.delete(e.time);continue}
          e.dueAt=Math.max(e.closeAt+SETTLE_AFTER[e.tries],Date.now()+SETTLE_AFTER[e.tries]-SETTLE_AFTER[e.tries-1]);
        }
        if(!q.size)settleQueue.delete(key);
      }catch{}finally{settleBusy=false}
    })();
  }
  function reconcile(key,symbol,tf,time,attempt=0){
    const set=subs.get(key);
    if(!set||refreshing.has(key))return;
    refreshing.add(key);
    setTimeout(async()=>{
      let retry=false;
      try{
        if(subs.get(key)!==set||heads.get(key)?.time!==time)return;
        const res=await call('bars',{symbol,tf,to:'0',limit:'3'});
        const bars=cleanBars(res?.bars,tf,symbol),cur=heads.get(key),latest=bars.at(-1);
        if(subs.get(key)!==set||cur?.time!==time)return;
        if(latest?.time!==time){retry=true;return}
        if(Number(latest.volume||0)===0&&cur.close>0&&Math.abs(latest.close-cur.close)/cur.close>0.30){retry=true;return}
        // Keep bids received during the round trip. The open comes from the server bar only when FXCM
        // confirmed it (volume > 0), else from the official previous close.
        const step=['D','W','M'].includes(tf)?Infinity:tfStepMs(tf);
        const corrected=reconcileLiveBar(cur,latest,bars.at(-2),step,{equity:isEquityTicker(symbol),streamed:streamedFor(key,cur.time)});
        const memo=barMemo.get(key+':0');
        if(memo)rememberMemo(key+':0',cleanBars(memo.rows.concat(bars),tf,symbol),memo.complete);
        updateTail(key,corrected);
        if(['open','high','low','close','volume'].some(k=>cur[k]!==corrected[k])){
          for(const fn of set)try{fn({...corrected})}catch{}
        }
        applyOfficial(symbol,tf,[bars.at(-2)]);
        queueSettle(symbol,tf,settleSeries(symbol,tf,bars));
      }catch{retry=true}finally{
        refreshing.delete(key);
        if(retry&&attempt<2&&subs.get(key)===set)reconcile(key,symbol,tf,time,attempt+1);
      }
    },[50,450,1100][attempt]);
  }
  function reconcileCustom(key,symbol,spec,time,attempt=0){
    const set=subs.get(key);
    if(!set||refreshing.has(key))return;
    refreshing.add(key);
    setTimeout(async()=>{
      let retry=false;
      try{
        if(subs.get(key)!==set||heads.get(key)?.time!==time)return;
        const need=Math.min(1500,Math.max(60,spec.ratio*2+6));
        const res=await call('bars',{symbol,tf:spec.baseTf,to:'0',limit:String(need)});
        let raw=cleanBars(res?.bars||[],spec.baseTf,symbol);
        if(spec.baseTf==='M'&&raw.length)raw=await repairMonthlyGaps(symbol,raw);
        const bars=aggregateCustomBars(raw,spec,symbol,raw.length>=need&&spec.ratio>1);
        const cur=heads.get(key),latest=bars.at(-1);
        if(subs.get(key)!==set||cur?.time!==time)return;
        if(latest?.time!==time){retry=true;return}
        if(Number(latest.volume||0)===0&&cur.close>0&&Math.abs(latest.close-cur.close)/cur.close>0.30){retry=true;return}
        // Same open rule as reconcile(); day, week and month buckets always connect.
        const step=spec.unit==='M'?spec.bucketMs:Infinity;
        const corrected=reconcileLiveBar(cur,latest,bars.at(-2),step,{equity:isEquityTicker(symbol),streamed:streamedFor(key,cur.time)});
        const memo=barMemo.get(key+':0');
        if(memo)rememberMemo(key+':0',cleanBars(memo.rows.concat(bars),spec.canonical,symbol),memo.complete);
        updateTail(key,corrected);
        if(['open','high','low','close','volume'].some(k=>cur[k]!==corrected[k])){
          for(const fn of set)try{fn({...corrected})}catch{}
        }
        applyOfficial(symbol,spec.canonical,[bars.at(-2)]);
        queueSettle(symbol,spec.canonical,settleSeries(symbol,spec.canonical,bars));
      }catch{retry=true}finally{
        refreshing.delete(key);
        if(retry&&attempt<2&&subs.get(key)===set)reconcileCustom(key,symbol,spec,time,attempt+1);
      }
    },[150,700,1500][attempt]);
  }
  const rolling=new Map(),retryAfter=new Map();
  function currentPeriod(b,tf,now=Date.now(),symbol=''){
    if(!b)return false;
    const spec=parseTf(tf,symbol);
    if(!spec)return false;
    if(spec.native){
      if(['D','W','M'].includes(spec.canonical))return brokerBarKey(b.time,spec.canonical)===brokerBarKey(now,spec.canonical);
      return b.time<=now&&now-b.time<spec.bucketMs;
    }
    return customBucketTime(b.time,spec,symbol)===customBucketTime(now,spec,symbol);
  }
  // On startup, after gaps, and outside continuous M1 trading wait for the broker pair.
  const isAnyCellReplaying = () => (workspace?.cells?.() || []).some(c => Boolean(c?.chart?.replay?.state?.active));
  function confirmRollover(key,symbol,tf,q,set){
    const job=rolling.get(key);
    if(job){job.tick=q;return}
    if(Date.now()<(retryAfter.get(key)||0))return;
    const ctx={tick:q};
    rolling.set(key,ctx);
    const prev0=heads.get(key);
    const stepMs=tfStepMs(tf);
    const missed=prev0&&stepMs>0?Math.max(1,Math.floor((q.time-prev0.time)/stepMs)):1;
    // Fetch enough bars to backfill any candles skipped during a tick stall (never leave holes).
    const reqLimit=missed>1?String(Math.min(120,Math.max(6,missed+4))):'3';
    void call('bars',{symbol,tf,to:'0',limit:reqLimit}).then(res=>{
      if(rolling.get(key)!==ctx||subs.get(key)!==set)return;
      const rows=cleanBars(res?.bars,tf,symbol),last=rows.at(-1),prev=heads.get(key),tick=ctx.tick;
      if(!last||!prev)return;
      if(last.time<=prev.time||!currentPeriod(last,tf,tick.time,symbol)){
        if(hasMissingTradingGap(prev.time,tick.time,tf,symbol)){scheduleStaleHeal(symbol,tf);return;}
        const observed=observedBar(symbol,tf,tick,prev);
        if(!observed||last.time!==prev.time||res.phase!=='ready')return;
        updateTail(key,observed);
        delivered.set(key,tick.seq);keyEmitAt.set(key,Date.now());lastEmitAt=Date.now();
        for(const fn of set)try{fn({...observed})}catch{}
        queueSettle(symbol,tf,settleSeries(symbol,tf,[prev,observed]));
        return;
      }
      if(isOutlierFlatBar(last,prev.close))return;
      const closed=rows.find(b=>b.time===prev.time);
      if(closed&&['open','high','low','close'].some(k=>closed[k]!==prev[k])){
        updateTail(key,closed);
        for(const fn of set)try{fn({...closed})}catch{}
      }
      if(subs.get(key)!==set)return;
      const intermediate=rows.filter(b=>b.time>prev.time&&b.time<last.time);
      for(const mid of intermediate){
        updateTail(key,mid);
        for(const fn of set)try{fn({...mid})}catch{}
      }
      if(subs.get(key)!==set)return;
      const bar=tick.seq>q.seq?{...last,close:tick.bid,low:Math.min(last.low,tick.bid),high:Math.max(last.high,tick.bid)}:last;
      updateTail(key,bar);
      delivered.set(key,tick.seq);
      keyEmitAt.set(key,Date.now());lastEmitAt=Date.now();
      for(const fn of set)try{fn({...bar})}catch{}
      queueSettle(symbol,tf,settleSeries(symbol,tf,rows));
    }).catch(()=>{}).finally(()=>{
      if(rolling.get(key)===ctx){rolling.delete(key);retryAfter.set(key,Date.now()+150)}
    });
  }
  // On a delayed FXCM archive start at the first OBSERVED live bid.
  // Never stretch Friday's close through the weekend or invent missing bars.
  function observedBar(symbol,tf,q,prev){
    const now=Date.now();
    if(!cfg.primary||!prev||!q||!Number.isFinite(q.bid)||q.bid<=0||q.ticker!==symbol||
        !(q.time<=now+1000&&now-q.time<12000)||!nativeTfSet.has(tf)||tf==='M'||
        ['closed','holiday','pre','post'].includes(marketState(symbol,q.time)))return;
    const step=tfStepMs(tf),t=nyTradingMs(q.time),off=t-q.time;
    const start=tf==='W'?(fxcmWeekIdx(q.time)*7+3)*86400000-off:Math.floor(t/step)*step-off;
    if(start<=prev.time||start>q.time||currentPeriod(prev,tf,q.time,symbol))return;
    // Never fabricate a tiny floating flat dot (O=H=L=C=bid) hours/days into a D/W bar
    // when FXCM Demo returned a stale higher-TF tail; only allow right at period rollover (<=5m).
    if(tf==='W'&&q.time-(start+86400000)>300000)return;
    if(tf==='D'&&q.time-start>300000)return;
    // Opens at the previous close and includes the bid. Equity CFDs keep their real session gap
    // and open at the bid.
    const bar=startLiveBar(isEquityTicker(symbol)?null:prev,q.bid,start);
    return bar&&{...bar,partial:true};
  }
  function push(q,backlog=false){
    if(!Number.isFinite(q.bid)||q.bid<=0||q.time>Date.now()+10000||Date.now()-q.time>60000)return;
    for(const [key,set] of subs){
      const [symbol,tf]=key.split(':');
      if(symbol!==q.ticker||delivered.get(key)>=q.seq)continue;
      if(cfg.primary&&backlog&&q.time<subscribedAt.get(key))continue;
      const prev=heads.get(key);
      // Never emit a lone fabricated tick bar before history establishes the real forming candle.
      if(!liveReady.has(key)||!prev)continue;
      // Reject corrupted single-tick glitch spikes during open market hours on zero-volume FXCM series.
      if(Number(prev.volume||0)===0&&prev.close>0&&Math.abs(q.bid-prev.close)/prev.close>0.30&&Math.abs(Date.now()-prev.time)<300000)continue;
      // Skip stale weekend ticks that would open a flat phantom candle while market is closed.
      if(prev&&prev.close===q.bid&&Date.now()-q.time>15000&&['closed','holiday'].includes(marketState(symbol,q.time)))continue;
      const sameBar=currentPeriod(prev,tf,q.time,symbol);
      const spec=parseTf(tf,symbol);
      if(!spec)continue;
      if(!sameBar){
        const now=Date.now();
        if(q.time<=prev.time||q.time>now+1000||now-q.time>=15000)continue;
        // Never stitch floating live candles across a missing multi-hour/day weekday history cliff
        // (e.g. FXCM USOIL 1m returning Dec 18 21:44 then live Tue Dec 22 11:01 tick).
        if(hasMissingTradingGap(prev.time,q.time,tf,symbol)){scheduleStaleHeal(symbol,tf);continue;}
        if(!spec.native){
          const openMarket=!['closed','holiday'].includes(marketState(symbol,q.time));
          if(!openMarket)continue;
          const nextBucket=customBucketTime(q.time,spec,symbol);
          if(nextBucket<=prev.time)continue;
          // Opens at the previous close, also after a skipped bucket. Equity CFDs open at the bid
          // after a skipped bucket (their real session gap).
          const follows=nextBucket-prev.time===spec.bucketMs;
          const nextBar=startLiveBar(isEquityTicker(symbol)&&!follows?null:prev,q.bid,nextBucket);
          updateTail(key,nextBar);delivered.set(key,q.seq);lastEmitAt=now;keyEmitAt.set(key,now);
          noteStreamed(key,nextBucket,q.bid,true);
          reconcileCustom(key,symbol,spec,nextBucket);
          for(const fn of set)try{fn({...nextBar})}catch{}
          queueSettle(symbol,tf,settleSeries(symbol,tf,[prev,nextBar]));
          continue;
        }
        // Only advance one contiguous intraday candle on an actual fresh bid.
        // Works for NY-17:00-aligned 2h/4h bars too (never assumes UTC midnight % step === 0).
        // History confirms both prices asynchronously, never blocking the tick path.
        const step=spec.bucketMs;
        const isIntraday=['1','2','3','5','15','30','60','120','240'].includes(tf);
        const alignedPrev=tf==='120'||tf==='240'?(prev.time%3600000===0):(prev.time%step===0);
        const continuous=isIntraday&&alignedPrev&&q.time<prev.time+step*2&&
          now>=prev.time+step&&now-q.time<18000&&now-(keyEmitAt.get(key)||0)<Math.max(20000,step+15000)&&
          (keyEmitAt.get(key)||0)>0&&
          !rolling.has(key)&&!['closed','holiday'].includes(marketState(symbol,q.time));
        if(!continuous){confirmRollover(key,symbol,tf,q,set);continue}
      }
      const nextTime=sameBar?prev.time:prev.time+spec.bucketMs;
      const open=sameBar?prev.open:prev.close;
      const bar=sameBar
        ?{...prev,close:q.bid,high:Math.max(prev.high,q.bid),low:Math.min(prev.low,q.bid)}
        :{time:nextTime,open,high:Math.max(open,q.bid),low:Math.min(open,q.bid),close:q.bid,volume:0};
      updateTail(key,bar);delivered.set(key,q.seq);lastEmitAt=Date.now();keyEmitAt.set(key,lastEmitAt);
      noteStreamed(key,nextTime,q.bid,!sameBar);
      if(!sameBar)reconcile(key,symbol,tf,nextTime);
      for(const fn of set)try{fn({...bar})}catch{}
      if(!sameBar)queueSettle(symbol,tf,settleSeries(symbol,tf,[prev,bar]));
    }
  }
  function pumpWarmQueue(){
    if(document.hidden||isAnyCellReplaying()||failStreak>0||!warmQueue.length)return;
    if(inflightBars.size>0){warmTimer=setTimeout(pumpWarmQueue,300);return;}
    for(const k of subs.keys()){if(!liveReady.has(k)||!heads.has(k)){warmTimer=setTimeout(pumpWarmQueue,1200);return;}}
    const item=warmQueue.shift();
    if(!item||item.key!==warmKey||barMemo.has(item.symbol+':'+item.tf+':0')){
      if(warmQueue.length)warmTimer=setTimeout(pumpWarmQueue,50);
      return;
    }
    void call(cfg.primary?'warm':'bars',{symbol:item.symbol,tf:item.tf,to:'0',limit:'300'}).then(async res=>{
      let rows=cleanBars(res?.bars||[],item.tf,item.symbol);
      if(item.tf==='M'&&rows.length)rows=await repairMonthlyGaps(item.symbol,rows);
      if(rows.length&&(!cfg.primary||(!heads.has(item.symbol+':'+item.tf)&&!barMemo.has(item.symbol+':'+item.tf+':0')))){
        rememberMemo(item.symbol+':'+item.tf+':0',rows);
        if(item.tf==='D')recordDailyRef(item.symbol,rows);
      }
    }).catch(()=>{}).finally(()=>{
      if(warmQueue.length&&item.key===warmKey)warmTimer=setTimeout(pumpWarmQueue,cfg.primary?120:1000);
    });
  }
  function scheduleAdjacentPrefetch(symbol,activeTf){
    if(document.hidden||isAnyCellReplaying())return;
    const pk=symbol+':'+activeTf;
    if(prefetchedKey===pk)return;
    prefetchedKey=pk;
    const priority=cfg.primary?['1','5','15','60','120','240','30','D','M','W','2','3']:['1','5','15','30','60','240','D','W','M'];
    const maxAdj=tierCfg()?.adjacentPrefetchMax??priority.length;
    const order=priority.filter(x=>x!==activeTf&&!barMemo.has(symbol+':'+x+':0')).slice(0,maxAdj);
    warmKey=pk;warmQueue=order.map(tf=>({symbol,tf,key:pk}));
    clearTimeout(warmTimer);
    if(warmQueue.length)warmTimer=setTimeout(pumpWarmQueue,cfg.primary?(tierCfg()?.warmDelayMs??150):1200);
  }
  async function ensureCatalogReady(){
    await list();
    if(catalog.size)return true;
    // Fail fast for terminal offline states instead of stalling silently.
    const maxAttempts=['unpaired','keychain-error','session-failed','launch-failed'].includes(phase)?0:
      ['loading','connecting'].includes(phase)?60:2;
    for(let i=0;i<maxAttempts&&!catalog.size;i++){
      await new Promise(resolve=>setTimeout(resolve,phase==='connecting'?700:500));
      await list();
      if(['unpaired','keychain-error','session-failed','launch-failed'].includes(phase))break;
    }
    return catalog.size>0;
  }
  async function fetchBarSlice(symbol,tf,opts={},reqLimit=300){
    const toNum=opts.to!=null?Math.max(0,Math.trunc(Number(opts.to)||0)):0;
    const fromNum=opts.from!=null?Math.max(0,Math.trunc(Number(opts.from)||0)):0;
    const anchor=opts.anchor==='from'?'from':'to';
    const isOpenEnd=toNum===0&&anchor==='to';
    const liveTail=isOpenEnd&&fromNum===0;
    const memoKey=symbol+':'+tf+':'+toNum;
    if(cfg.primary&&isOpenEnd&&fromNum>0&&anchor==='to'){
      const memo=barMemo.get(memoKey),tail=memo?.rows.at(-1);
      if(memo&&Date.now()-memo.at<15000&&currentPeriod(tail,tf,Date.now(),symbol)&&memo.rows[0].time<=fromNum&&tail.time>=fromNum){
        const k=symbol+':'+tf;
        if(!heads.has(k)||heads.get(k).time<=tail.time)updateTail(k,tail);
        liveReady.add(k);
        return memo.rows.filter(b=>b.time>=fromNum).slice(-reqLimit);
      }
    }
    if(liveTail&&(reqLimit<=300||cfg.primary)){
      const hit=barMemo.get(memoKey);
      const hitTail=hit?.rows?.at(-1);
      const ttl=(tf==='D'||tf==='W'||tf==='M')?(hitTail?.partial?15000:600000):120000;
      if(hit&&(!cfg.primary||currentPeriod(hitTail,tf,Date.now(),symbol))&&(hit.rows.length>=reqLimit||hit.complete)&&Date.now()-hit.at<ttl){
        const slice=hit.rows.slice(-reqLimit);
        const key=symbol+':'+tf;
        if((!heads.has(key)||cfg.primary&&heads.get(key).time<slice.at(-1)?.time)&&slice.length)updateTail(key,slice.at(-1));
        if(slice.length)liveReady.add(key);
        return slice;
      }
    }
    // noDataMemo keys carry the anchor, so a forward noData never answers a to-anchored request.
    const noDataKey=memoKey+':'+anchor+':'+fromNum+':'+reqLimit;
    if((toNum>0&&fromNum===0&&anchor==='to')||(anchor==='from'&&fromNum>0)){
      const eAt=noDataMemo.get(noDataKey);
      if(eAt&&Date.now()-eAt<300000)return [];
    }
    const key=symbol+':'+tf;
    const beforeSeq=delivered.get(key)||0;
    const sentLimit=Math.min(1500,Math.max(1,reqLimit));
    const payload={symbol,tf,to:String(toNum),limit:String(sentLimit)};
    if(fromNum>0)payload.from=String(fromNum);
    if(anchor==='from')payload.anchor='from';
    if(liveTail&&cfg.primary){
      opening.set(symbol,(opening.get(symbol)||0)+1);
      if(!busy&&Date.now()-(quotes.get(symbol)?.time||0)>3000)schedule(0);
    }
    let res;
    try{res=await call('bars',payload)}
    finally{
      if(liveTail&&cfg.primary){
        const left=opening.get(symbol)-1;
        if(left)opening.set(symbol,left);else opening.delete(symbol);
      }
    }
    notePhase(res,toNum>0||anchor==='from');
    noteGap(symbol,tf,res,anchor,fromNum);
    if(anchor==='from')noteForward(symbol,tf,res,fromNum,toNum);
    let rows=cleanBars(res?.bars||[],tf,symbol);
    const liveQ=quotes.get(symbol);
    if(liveQ?.bid>0&&rows.length<=2){
      rows=rows.filter(b=>!isOutlierFlatBar(b,liveQ.bid));
    }
    if(tf==='M'&&rows.length)rows=await repairMonthlyGaps(symbol,rows);
    let tailIsStaleCliff=false;
    if(isOpenEnd&&rows.length&&cfg.primary&&liveQ?.ticker===symbol&&liveQ.bid>0&&
       liveQ.time<=Date.now()+1000&&Date.now()-liveQ.time<12000){
      const tail=rows.at(-1);
      if(currentPeriod(tail,tf,liveQ.time,symbol)){
        rows[rows.length-1]={...tail,high:Math.max(tail.high,liveQ.bid),low:Math.min(tail.low,liveQ.bid),close:liveQ.bid};
      }else if(hasMissingTradingGap(tail.time,liveQ.time,tf,symbol)){
        tailIsStaleCliff=true;
        scheduleStaleHeal(symbol,tf);
      }else{
        const observed=observedBar(symbol,tf,liveQ,tail);
        if(observed){
          const prior=heads.get(key)||barMemo.get(memoKey)?.rows?.at(-1);
          if(prior?.time===observed.time){
            rows.push({...prior,close:liveQ.bid,high:Math.max(prior.high,liveQ.bid),low:Math.min(prior.low,liveQ.bid)});
          }else rows.push(observed);
        }else if(['D','W','M'].includes(tf)&&!isEquityTicker(symbol)&&!isWeekendClosedNow()){
          tailIsStaleCliff=true;
          scheduleStaleHeal(symbol,tf);
        }
      }
    }
    if(isOpenEnd&&rows.length&&!tailIsStaleCliff){
      const calStale=['D','W','M'].includes(tf)&&!isEquityTicker(symbol)&&!isWeekendClosedNow()&&
        !currentPeriod(rows.at(-1),tf,Date.now(),symbol)&&!['closed','holiday','pre','post'].includes(marketState(symbol,Date.now()));
      if(calStale||hasMissingTradingGap(rows.at(-1).time,Date.now(),tf,symbol)){
        tailIsStaleCliff=true;
        scheduleStaleHeal(symbol,tf);
      }
    }
    if(tf==='D'&&liveTail&&rows.length)recordDailyRef(symbol,rows);
    // Forward noData is remembered only when it is definite: a hole (gapAfter) or a range that ended
    // more than a day ago. An open forward range near now may gain bars within minutes.
    const fwdNoDataFinal=anchor==='from'&&fromNum>0&&(gapNum(res?.gapAfter)!=null||(toNum>0&&toNum<Date.now()-86400000));
    if(res?.phase==='ready'&&res.noData&&!res.pending&&!rows.length&&((toNum>0&&!fromNum&&anchor==='to')||fwdNoDataFinal)){
      noDataMemo.set(noDataKey,Date.now());
      if(noDataMemo.size>48)noDataMemo.delete(noDataMemo.keys().next().value);
    }
    if(liveTail&&rows.length&&!tailIsStaleCliff){
      const existing=barMemo.get(memoKey);
      const existingLive=Boolean(existing?.rows?.length&&!hasMissingTradingGap(existing.rows.at(-1).time,Date.now(),tf,symbol));
      const rawLen=Array.isArray(res?.bars)?res.bars.length:0;
      const isIntraday=!['D','W','M'].includes(tf);
      // Never mark complete if broker cap truncated the request, cleanBars filtered weekend/outlier bars,
      // or an intraday slice returned >= 50 bars (prevents poisoning barMemo into a small stub).
      const isComplete=sentLimit>=100&&rawLen>0&&rawLen<sentLimit&&(!isIntraday||(rawLen===rows.length&&rawLen<50));
      if(!existingLive||!existing||rows.length>=existing.rows.length||rows.length>=sentLimit){
        rememberMemo(memoKey,rows,isComplete&&!res.moreHistory);
      }
    }
    if(isOpenEnd&&rows.length&&!tailIsStaleCliff)queueSettle(symbol,tf,rows);
    const prev=heads.get(key),last=rows.at(-1);
    const tickArrivedDuringFetch=(delivered.get(key)||0)>beforeSeq;
    // Also arm liveReady on open-ended {from: lastCached.time} tail refreshes from Vela's CachingDataFeed.
    if(cfg.primary&&isOpenEnd&&last&&prev&&last.time<prev.time&&currentPeriod(prev,tf,Date.now(),symbol)){
      if(rows.length&&last.time<prev.time)rows.push(prev);
      liveReady.add(key);
      return rows.slice(-reqLimit);
    }
    if(isOpenEnd&&last&&!tailIsStaleCliff){
      staleHealTries.delete(key);
      const sameLast=prev&&(tf==='M'||tf==='W'||tf==='D'?brokerBarKey(prev.time,tf)===brokerBarKey(last.time,tf):prev.time===last.time);
      const qFresh=Boolean(liveQ&&liveQ.ticker===symbol&&liveQ.bid>0&&Date.now()-liveQ.time<8000);
      if(sameLast&&(tickArrivedDuringFetch||prev.partial&&last.partial||tf==='M'&&keyEmitAt.has(key)||qFresh)){
        const close=tickArrivedDuringFetch?prev.close:qFresh?liveQ.bid:last.close;
        rows[rows.length-1]={
          ...last,
          open:prev.partial&&last.partial?prev.open:last.open,
          high:Math.max(last.high,prev.high,close),
          low:Math.min(last.low,prev.low,close),
          close,
          volume:Math.max(Number(last.volume||0),Number(prev.volume||0)),
        };
      }
      if(!prev||prev.time<=last.time||!tickArrivedDuringFetch)updateTail(key,rows.at(-1));
      else if(tf==='M'||tf==='W'||tf==='D'||prev.time-last.time===tfStepMs(tf))updateTail(key,prev);
      liveReady.add(key);
    }
    if((liveTail||cfg.primary&&isOpenEnd)&&rows.length)scheduleAdjacentPrefetch(symbol,tf);
    return anchor==='from'?rows.slice(0,reqLimit):rows.slice(-reqLimit);
  }
  async function fetchCustomBars(symbol,spec,opts={},reqLimit=300,onBatch=null,signal=null){
    const toNum=opts.to!=null?Math.max(0,Math.trunc(Number(opts.to)||0)):0;
    const fromNum=opts.from!=null?Math.max(0,Math.trunc(Number(opts.from)||0)):0;
    const anchor=opts.anchor==='from'?'from':'to';
    const isOpenEnd=toNum===0&&anchor==='to';
    const liveTail=isOpenEnd&&fromNum===0;
    const key=symbol+':'+spec.canonical;
    const memoKey=key+':'+toNum;
    const rawKey=symbol+':'+spec.baseTf;
    const beforeSeq=delivered.get(key)||0;
    const ttl=spec.unit==='MO'||spec.unit==='W'||spec.unit==='D'?600000:120000;
    if(liveTail){
      const hit=barMemo.get(memoKey);
      const liveQ=quotes.get(symbol);
      const qFresh=!cfg.primary||!liveQ||Date.now()-liveQ.time<8000;
      const hitFresh=Boolean(hit?.rows?.length&&currentPeriod(hit.rows.at(-1),spec.canonical,Date.now(),symbol)&&Date.now()-hit.at<12000&&qFresh);
      if(hitFresh){
        const snap=hit.rows.slice(-reqLimit);
        if(!heads.has(key)||heads.get(key).time<snap.at(-1).time)updateTail(key,snap.at(-1));
        liveReady.add(key);
        onBatch?.([...snap]);
        if(snap.length>=reqLimit||hit.complete)return snap;
      }
    }
    const maxRounds=onBatch?(spec.ratio>20?14:12):(spec.ratio>20?6:8);
    const chunkWant=Math.min(1500,Math.max(300,spec.ratio<=10?Math.min(1500,reqLimit*spec.ratio+spec.ratio):1500));
    const applyLiveHead=bars=>{
      if(!isOpenEnd||!bars.length)return bars;
      const prev=heads.get(key),last=bars.at(-1);
      const tickArrived=(delivered.get(key)||0)>beforeSeq;
      if(prev&&currentPeriod(prev,spec.canonical,Date.now(),symbol)&&last.time<prev.time){
        bars=bars.concat([prev]);
      }else if(tickArrived&&prev&&prev.time===last.time){
        bars[bars.length-1]={...last,high:Math.max(last.high,prev.high),low:Math.min(last.low,prev.low),close:prev.close};
      }
      if(!prev||prev.time<=bars.at(-1).time||!tickArrived)updateTail(key,bars.at(-1));
      liveReady.add(key);
      queueSettle(symbol,spec.canonical,bars);
      return bars;
    };
    if(anchor==='from'&&fromNum>0){
      let rawAll=[],cursorFrom=fromNum,endBound=toNum>0?toNum:0;
      for(let i=0;i<maxRounds&&!signal?.aborted;i++){
        const p={symbol,tf:spec.baseTf,from:String(cursorFrom),to:String(endBound),limit:'1500',anchor:'from'};
        const res=await call('bars',p);
        notePhase(res,toNum>0||anchor==='from');
        noteGap(symbol,spec.baseTf,res,'from',cursorFrom);
        noteForward(symbol,spec.baseTf,res,cursorFrom,endBound);
        let chunk=cleanBars(res?.bars||[],spec.baseTf,symbol);
        if(spec.baseTf==='M'&&chunk.length)chunk=await repairMonthlyGaps(symbol,chunk);
        if(!chunk.length)break;
        const prevLen=rawAll.length;
        rawAll=cleanBars(rawAll.concat(chunk),spec.baseTf,symbol);
        if(rawAll.length===prevLen)break;
        const agg=aggregateCustomBars(rawAll,spec,symbol,false).filter(b=>b.time>=fromNum&&(!endBound||b.time<=endBound));
        if(agg.length>=reqLimit||chunk.length<20)return agg.slice(0,reqLimit);
        const nextFrom=chunk.at(-1).time+1;
        if(nextFrom<=cursorFrom||(endBound>0&&nextFrom>=endBound))break;
        cursorFrom=nextFrom;
      }
      return aggregateCustomBars(rawAll,spec,symbol,false).filter(b=>b.time>=fromNum&&(!endBound||b.time<=endBound)).slice(0,reqLimit);
    }
    let rawAll=[],cursor=toNum,exhausted=false,lastBars=[];
    for(let i=0;i<maxRounds&&!signal?.aborted;i++){
      const p={symbol,tf:spec.baseTf,to:String(cursor),limit:String(chunkWant)};
      if(fromNum>0&&i===0)p.from=String(fromNum);
      const res=await call('bars',p);
      notePhase(res,toNum>0||anchor==='from');
      noteGap(symbol,spec.baseTf,res,'to',0);
      let chunk=cleanBars(res?.bars||[],spec.baseTf,symbol);
      if(spec.baseTf==='M'&&chunk.length)chunk=await repairMonthlyGaps(symbol,chunk);
      if(!chunk.length){exhausted=true;break;}
      const filtered=cursor>0?chunk.filter(b=>b.time<=cursor):chunk;
      if(!filtered.length){exhausted=true;break;}
      const prevLen=rawAll.length;
      rawAll=cleanBars(filtered.concat(rawAll),spec.baseTf,symbol);
      if(rawAll.length===prevLen){exhausted=true;break;}
      if(liveTail)rememberCustomRaw(rawKey,rawAll);
      let agg=aggregateCustomBars(rawAll,spec,symbol,!exhausted&&filtered.length>=20);
      if(fromNum>0)agg=agg.filter(b=>b.time>=fromNum);
      lastBars=agg.slice(-reqLimit);
      if(lastBars.length){
        lastBars=applyLiveHead(lastBars);
        if(liveTail)rememberMemo(memoKey,lastBars,exhausted);
        if(onBatch){
          if(i>0){
            await yieldHistoryBatch();
            if(signal?.aborted)break;
          }
          onBatch([...lastBars]);
        }
      }
      if(agg.length>=reqLimit||(fromNum>0&&rawAll[0].time<=fromNum)||filtered.length<20){
        if(filtered.length<20)exhausted=true;
        break;
      }
      const nextCursor=rawAll[0].time-1;
      if(cursor>0&&nextCursor>=cursor){exhausted=true;break;}
      cursor=nextCursor;
    }
    if(!lastBars.length&&rawAll.length){
      lastBars=aggregateCustomBars(rawAll,spec,symbol,false);
      if(fromNum>0)lastBars=lastBars.filter(b=>b.time>=fromNum);
      lastBars=applyLiveHead(lastBars.slice(-reqLimit));
      if(liveTail&&lastBars.length)rememberMemo(memoKey,lastBars,exhausted);
      if(onBatch&&lastBars.length)onBatch([...lastBars]);
    }
    return lastBars;
  }
  const provider={
    info:()=>({name:cfg.label,supportedTimeframes:[...new Set([...tfs,...savedCustomTimeframes()])]}),
    async listSymbols(){await list();return [...catalog.keys()].map(info)},
    async getSymbolInfo(t){await list();return info(t.toUpperCase())},
    async getCalendar(t,o={}){return hours?.getMarketCalendarWindows(t,{...o,type:sessionType(t)})||[]},
    async getBars(t,raw,opts={}){
      const symbol=t.toUpperCase(),spec=parseTf(raw,symbol);
      if(!spec)return [];
      if(!await ensureCatalogReady())return [];
      if(!catalog.has(symbol))return [];
      const reqLimit=Math.max(1,Math.min(2400,Number(opts.limit)||300));
      if(!spec.native)return fetchCustomBars(symbol,spec,opts,reqLimit);
      return fetchBarSlice(symbol,spec.canonical,opts,reqLimit);
    },
    async getBarsProgressive(t,raw,range,onBatch,opts){
      const symbol=t.toUpperCase(),spec=parseTf(raw,symbol);
      if(!spec)return [];
      if(!await ensureCatalogReady())return [];
      if(!catalog.has(symbol))return [];
      const target=Math.max(1,Math.min(3600,Number(range?.limit)||300));
      if(!spec.native)return fetchCustomBars(symbol,spec,range||{},target,onBatch,opts?.signal);
      const tf=spec.canonical;
      const isLiveTail=range?.from==null&&range?.to==null&&range?.anchor!=='from';
      // Paint the first 300 bars immediately (~1 fast FXCM page) and stream deeper
      // history (up to 1200+) seamlessly in the background so switching feels instant.
      const headLimit=range?.anchor==='from'?target:Math.min(target,300);
      const memoKey=symbol+':'+tf+':0';
      let bars=null, preview=null;
      // An older-page request can outlive several ticks or even a rollover.
      // Resolve the live tail after every await, including the WebKit paint yield.
      const followHead=()=>{
        if(!isLiveTail||!bars?.length)return;
        const head=heads.get(symbol+':'+tf);
        if(!head||!currentPeriod(head,tf,Date.now(),symbol))return;
        const last=bars.at(-1);
        if(head.time===last.time)bars[bars.length-1]=head;
        else if(head.time>last.time){
          const memo=barMemo.get(memoKey)?.rows;
          const seam=memo?.findIndex(b=>b.time===last.time)??-1;
          if(seam>=0&&memo.at(-1).time===head.time)bars=bars.slice(0,-1).concat(memo.slice(seam)).slice(-target);
        }
      };
      if(isLiveTail){
        // TradingView REA atomic load: only serve cached bars immediately when genuinely
        // fresh (< 12s) with a live quote (< 8s). Otherwise wait for fresh history + live bid
        // together so the chart NEVER flashes old history and jumps to live after a delay.
        const hit=barMemo.get(memoKey);
        const isIntraday=!['D','W','M'].includes(tf);
        const hitTail=hit?.rows?.at(-1);
        const nowMs=Date.now();
        const qNow=quotes.get(symbol);
        const qFresh=!cfg.primary||!isIntraday||isEquityTicker(symbol)||isWeekendClosedNow(nowMs)||
          Boolean(qNow&&nowMs-qNow.time<8000);
        const staleHitTail=isIntraday&&!isEquityTicker(symbol)&&!isWeekendClosedNow(nowMs)&&
          (!hitTail||nowMs-hitTail.time>=Math.max(tfStepMs(tf)*2,120000));
        const badFlatPreview=isIntraday&&!isEquityTicker(symbol)&&isFlatZeroVolBar(hitTail)&&nowMs-hitTail.time>=tfStepMs(tf);
        const atomicFreshMs=tf==='D'||tf==='W'||tf==='M'?60000:12000;
        if(hit?.rows?.length&&!badFlatPreview&&!hitTail?.partial&&!staleHitTail&&qFresh&&nowMs-hit.at<atomicFreshMs&&(!cfg.primary||currentPeriod(hitTail,tf,nowMs,symbol))){
          const snap=hit.rows.slice(-target);
          preview=snap;
          onBatch?.([...snap]);
          if(snap.length>=target||hit.complete){
            const key=symbol+':'+tf;
            if(!heads.has(key)||cfg.primary&&heads.get(key).time<snap.at(-1).time)updateTail(key,snap.at(-1));
            liveReady.add(key);
            return snap;
          }
          if(snap.length>=headLimit)bars=snap;
        }
      }
      if(!bars){
        // Fetch confirmed history AND fresh live quote in parallel so history + live tick
        // render at the exact same instant (zero stale preview flash / backward jump).
        const qNow=quotes.get(symbol);
        const needLiveTick=Boolean(cfg.primary&&isLiveTail&&(!qNow||Date.now()-qNow.time>4000));
        const tickReq=needLiveTick?rawCall('ticks',{symbol,since:'0'}).then(res=>{
          if(res?.phase==='ready'){
            if(Number.isFinite(res.seq)&&res.seq>seq)seq=res.seq;
            for(const qt of res.quotes||[]){
              if(qt?.ticker&&Number.isFinite(qt.bid)&&qt.bid>0)quotes.set(qt.ticker,qt);
            }
          }
        }).catch(()=>{}):Promise.resolve();
        const [barRows]=await Promise.all([fetchBarSlice(symbol,tf,range||{},headLimit),tickReq]);
        bars=barRows;
        // Re-apply freshly fetched live bid to forming tail BEFORE painting the first frame.
        if(isLiveTail&&bars?.length&&cfg.primary){
          const liveQ=quotes.get(symbol);
          const tail=bars.at(-1);
          if(liveQ?.ticker===symbol&&liveQ.bid>0&&Date.now()-liveQ.time<18000&&currentPeriod(tail,tf,liveQ.time,symbol)){
            const merged={...tail,high:Math.max(tail.high,liveQ.bid),low:Math.min(tail.low,liveQ.bid),close:liveQ.bid};
            bars=bars.slice(0,-1).concat([merged]);
            updateTail(symbol+':'+tf,merged);
          }
        }
      }
      if(opts?.signal?.aborted)return bars;
      // Join only on an actual shared timestamp. New broker data wins at the seam.
      if(preview&&preview!==bars&&bars.length&&preview.length>bars.length){
        const cut=preview.findIndex(row=>row.time===bars[0].time);
        if(cut>0){
          bars=preview.slice(0,cut).concat(bars).slice(-target);
          rememberMemo(memoKey,bars);
        }
      }
      followHead();
      if(bars.length&&preview!==bars)onBatch?.([...bars]);
      if(!bars.length||range?.anchor==='from'||target<=bars.length||
          (bars.length<Math.min(headLimit,cfg.primary?280:300)&&!(cfg.primary&&tf==='M'&&bars.length>=240))){
        return bars;
      }
      // Stream deeper pages backward without stalling first paint (TradingView request_more_data parity).
      for(let i=0;i<8&&bars.length<target&&!opts?.signal?.aborted;i++){
        const oldest=bars[0].time;
        const want=Math.min(cfg.primary?1200:600,target-bars.length);
        const chunk=await fetchBarSlice(symbol,tf,{to:oldest-1},want);
        if(opts?.signal?.aborted)break;
        followHead();
        const older=chunk.filter(b=>b.time<oldest);
        if(!older.length)break;
        bars=older.concat(bars);
        if(isLiveTail)rememberMemo(memoKey,bars);
        if(onBatch){
          await yieldHistoryBatch();
        }
        if(opts?.signal?.aborted)break;
        followHead();
        onBatch?.([...bars]);
        if(chunk.length<Math.min(20,want)||bars[0].time<=Date.UTC(2000,1,1))break;
      }
      followHead();
      return bars;
    },
    subscribe(t,raw,cb){
      const symbol=t.toUpperCase(),spec=parseTf(raw,symbol);
      if(!spec)return ()=>{};
      const tf=spec.canonical,key=symbol+':'+tf;
      if(!subs.has(key)){subs.set(key,new Set());delivered.delete(key);subscribedAt.set(key,Date.now());}
      subs.get(key).add(cb);
      if(!cfg.primary&&(!heads.has(key)||!liveReady.has(key))){
        for(const {chart} of workspace?.cells?.()||[]){
          const rawBars=chart?.orchestrator?.rawBars;
          if(chart?.market?.symbol===cfg.prefix+symbol&&tfName(chart.market.timeframe)===tf&&!chart.replay?.state?.active&&Array.isArray(rawBars)&&rawBars.length>=2){
            const tail=rawBars.at(-1);
            if(tail&&Number.isFinite(tail.time)&&Number.isFinite(tail.close)){
              heads.set(key,{...tail});
              liveReady.add(key);
              break;
            }
          }
        }
      }
      // The live load that precedes a subscription ran before subs had the key.
      queueSettle(symbol,tf,settleSeries(symbol,tf));
      schedule(0);
      return ()=>{
        const set=subs.get(key);set?.delete(cb);
        if(!set?.size){const st=staleHealTimers.get(key);if(st)clearTimeout(st);staleHealTimers.delete(key);staleHealTries.delete(key);rolling.delete(key);retryAfter.delete(key);subs.delete(key);liveReady.delete(key);heads.delete(key);streamedRange.delete(key);delivered.delete(key);keyEmitAt.delete(key);subscribedAt.delete(key);settleQueue.delete(key);}
      };
    }
  };
  function maybePollStalledBars(){
    if(barFallbackCount>=2||phase!=='ready'||!subs.size||isAnyCellReplaying())return;
    const now=Date.now();
    for(const [key,set] of subs){
      if(barFallbackCount>=2)break;
      if(!set.size)continue;
      const [symbol,tf]=key.split(':');
      if(!catalog.has(symbol))continue;
      if(cfg.primary&&rolling.has(key))continue;
      const needsSeed=!liveReady.has(key)||!heads.has(key);
      if(!needsSeed){
        const q=quotes.get(symbol);
        const emitStalled=now-(keyEmitAt.get(key)||0)>3000;
        if(q&&now-q.time<=12000&&!emitStalled)continue;
        if(['closed','holiday','pre','post'].includes(marketState(symbol,now)))continue;
        if(now-(lastBarFallback.get(key)||0)<1200)continue;
      }else if(now-(subscribedAt.get(key)||0)<250||now-(lastBarFallback.get(key)||0)<800){
        continue;
      }
      lastBarFallback.set(key,now);
      barFallbackCount++;
      const startedSet=set,startedSeq=delivered.get(key);
      const spec=parseTf(tf,symbol);
      if(!spec){barFallbackCount=Math.max(0,barFallbackCount-1);continue;}
      const reqTf=spec.native?tf:spec.baseTf;
      const reqLim=spec.native?'3':String(Math.min(1500,Math.max(60,spec.ratio+10)));
      void call('bars',{symbol,tf:reqTf,to:'0',limit:reqLim}).then(res=>{
        if(cfg.primary&&(subs.get(key)!==startedSet||startedSeq!==delivered.get(key)||rolling.has(key)))return;
        const rawRows=cleanBars(res?.bars||[],reqTf,symbol);
        const rows=spec.native?rawRows:aggregateCustomBars(rawRows,spec,symbol,false);
        if(!rows.length)return;
        // The first aggregated bucket of a short base window can be partial.
        const settleRows=spec.native?rows:rows.slice(1);
        const active=subs.get(key);
        if(!active?.size)return;
        const tail=rows.at(-1);
        // Keep Watchlist price & status fresh for coins/pairs whose BBO push stream stalls on FXCM Demo.
        if(tail&&Number.isFinite(tail.close)&&tail.close>0&&currentPeriod(tail,spec.canonical,Date.now(),symbol)){
          const oldQ=quotes.get(symbol);
          const barStamp=Date.now();
          if(!oldQ||barStamp-oldQ.time>4000){
            quotes.set(symbol,{ticker:symbol,bid:tail.close,ask:tail.close,time:barStamp,seq:oldQ?.seq||seq,fromBar:true});
            if(!document.hidden&&controller?.visible){
              const ref=dailyRefs.get(symbol)?.prevClose;
              const pct=ref>0?((tail.close-ref)/ref)*100:null;
              controller._mergeQuotePrice?.(cfg.prefix+symbol,tail.close,pct,ref||null);
              controller.scheduleStreamEmit?.();
            }
          }
        }
        if(!liveReady.has(key)||!heads.has(key)){
          if(hasMissingTradingGap(tail.time,Date.now(),spec.canonical,symbol)){scheduleStaleHeal(symbol,tf);return;}
          updateTail(key,tail);
          liveReady.add(key);
          for(const fn of active)try{fn({...tail})}catch{}
          keyEmitAt.set(key,Date.now());lastEmitAt=Date.now();
          queueSettle(symbol,tf,settleSeries(symbol,tf,settleRows));
          return;
        }
        const prev=heads.get(key);
        if(prev&&hasMissingTradingGap(prev.time,tail.time,spec.canonical,symbol)){
          scheduleStaleHeal(symbol,tf);
          return;
        }
        const start=prev?rows.findIndex(b=>b.time>=prev.time):rows.length-1;
        const updates=start>=0?rows.slice(start):[tail];
        for(const bar of updates){
          const cur=heads.get(key);
          if(cur&&bar.time<cur.time)continue;
          const q=quotes.get(symbol);
          if(cur&&cur.time===bar.time&&q&&Date.now()-q.time<8000&&currentPeriod(cur,tf,q.time,symbol)){
            const hi=Math.max(cur.high,bar.high),lo=Math.min(cur.low,bar.low),vol=Math.max(Number(cur.volume||0),Number(bar.volume||0));
            if(hi===cur.high&&lo===cur.low&&vol===Number(cur.volume||0))continue;
            const merged={...cur,high:hi,low:lo,volume:vol};
            updateTail(key,merged);
            keyEmitAt.set(key,Date.now());lastEmitAt=Date.now();
            for(const fn of active)try{fn({...merged})}catch{}
            continue;
          }
          if(cur&&bar.time===cur.time&&bar.open===cur.open&&bar.high===cur.high&&bar.low===cur.low&&bar.close===cur.close)continue;
          updateTail(key,bar);
          keyEmitAt.set(key,Date.now());lastEmitAt=Date.now();
          for(const fn of active)try{fn({...bar})}catch{}
        }
        queueSettle(symbol,tf,settleSeries(symbol,tf,settleRows));
      }).catch(()=>{}).finally(()=>{barFallbackCount=Math.max(0,barFallbackCount-1)});
    }
  }
  function schedule(ms){clearTimeout(timer);timer=setTimeout(poll,ms)}
  async function poll(){
    try{flushDeferred(false)}catch{}
    if(busy)return;
    busy=true;
    try{
      // Keep subscribed tabs polling in background so switching back never freezes or glitches.
      if(document.hidden&&!subs.size)return;
      if(!catalog.size)await list();
      const wanted=new Set([...subs.keys()].map(k=>k.split(':')[0]));
      for(const ticker of opening.keys())wanted.add(ticker);
      if(!document.hidden&&controller?.visible){
        for(const section of controller.state?.sections||[]){
          for(const item of section.items||[]){
            const key=String(item.symbol).toUpperCase();
            if(key.startsWith(cfg.prefix)&&catalog.has(key.slice(cfg.prefix.length))&&wanted.size<18)wanted.add(key.slice(cfg.prefix.length));
          }
        }
      }
      const symbol=[...wanted].join(',');
      if(!symbol){attach();return}
      const res=await call('ticks',{symbol,since:String(seq)});
      lastPollAt=Date.now();
      const nextPhase=res?.phase||'offline';
      if(nextPhase==='ready'){
        failStreak=0;
        phase='ready';
      }else if(phase==='ready'&&nextPhase==='offline'&&++failStreak<2){
        // Keep live state on a single transient timeout/blip and retry promptly.
      }else{
        phase=nextPhase;
      }
      if(res&&res.seq<seq){delivered.clear();seq=0;}
      if(res?.phase==='ready'){
        // Snapshots already include the tick backlog before first subscription.
        for(const q of res.ticks||[]){
          if(cfg.primary&&(!seq||q.time<Date.now()-15000))continue;
          push(q,true);
        }
        for(const q of res.quotes||[]){
          const old=quotes.get(q.ticker);
          quotes.set(q.ticker,q);push(q);
          if(!document.hidden&&controller?.visible){
            ensureDailyRef(q.ticker);
            const ref=dailyRefs.get(q.ticker)?.prevClose;
            const pct=ref>0&&Number.isFinite(q.bid)?((q.bid-ref)/ref)*100:null;
            const prevRef=old?.__ncPct;
            const pctChanged=pct!==null&&(prevRef===undefined||Math.abs(pct-prevRef)>0.0001);
            if(pct!==null)q.__ncPct=pct;
            if(q.bid!==old?.bid||pctChanged){
              controller._mergeQuotePrice?.(cfg.prefix+q.ticker,q.bid,pct,ref||null);
              controller.scheduleStreamEmit?.();
            }
          }
        }
        seq=res.seq;
        maybePollStalledBars();
        try{runSettle()}catch{}
      }
      // Keep the quote & drawing path hot. Throttle DOM status scans during steady ready state.
      if(!document.hidden&&(Date.now()-lastAttach>=2000||nextPhase!=='ready'))attach();
    }catch{
      if(phase==='ready'&&++failStreak<2){}else phase='offline';
      if(!document.hidden)attach();
    }finally{
      busy=false;
      const fresh=[...quotes.values()].some(q=>Date.now()-q.time<15000);
      const tc=tierCfg();
      const activePoll=tc?.tickPollMs??120;
      const hiddenPoll=tc?.tickPollHiddenMs??900;
      const backoff=failStreak>0?Math.min(5000,700*2**(Math.min(failStreak,3)-1)):0;
      // Same cadence at every second of the minute: no 10 ms burst around the 1m candle close.
      const base=document.hidden?(subs.size?hiddenPoll:5000):!subs.size?2200:failStreak>0?backoff:phase!=='ready'?3500:fresh?activePoll:2500;
      schedule(jitter(base));
    }
  }
  for(const ev of ['noobchart:workspace-mounted','noobchart:tabs-changed','DOMContentLoaded','noobchart:watchlist-mount'])
    window.addEventListener(ev,()=>{attach();schedule(60)});
  document.addEventListener('visibilitychange',()=>schedule(0));
  installSeriesHooks();
  window.__w2fxDebug=window.__w2fxDebug||{};
  window.__w2fxDebug[cfg.id]=()=>({phase,seq,failStreak,subs:[...subs.keys()],liveReady:[...liveReady],heads:[...heads.entries()].map(([k,b])=>[k,b.time,b.close]),lastPollAt,lastEmitAt});
  schedule(cfg.primary?100:600);
  }
  mountBackend({id:'fxcm',backend:'fxcm',prefix:'FXCM:',label:'FXCM',tag:'FXCM',primary:true});
})();
