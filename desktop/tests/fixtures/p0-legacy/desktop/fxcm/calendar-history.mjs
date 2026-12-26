import {monthIndex} from './altare-months.mjs';
import {
  canonicalizeBars,
  isFlatZeroVolBar,
  isEquitySymbol,
  isWeekendClosedUtc,
  nyTradingDayIndex,
  nyTradingWeekIndex,
  nyTradingDayStartMs,
  nyTradingWeekStartMs,
  expectedLiveDayIndex,
  expectedLiveWeekIndex,
} from './canonical-bars.mjs';

const day=86400000;
const start=k=>Date.UTC(Math.floor(k/12),k%12,1);
const sessionDay=t=>nyTradingDayIndex(t);
const week=t=>nyTradingWeekIndex(t);
const spike=b=>b && !b.volume && b.open>0 && b.high>b.low &&
  ((b.open===b.low && b.close===b.high)||(b.open===b.high && b.close===b.low)) &&
  Math.abs(b.close-b.open)>b.open*.25;
const flatOutlier=(b,prev)=>Boolean(
  prev && Number.isFinite(prev.close) && prev.close>0 &&
  isFlatZeroVolBar(b) && Math.abs(b.close-prev.close)/prev.close>0.20
);

function fold(rows,time){
  return {time,open:rows[0].open,high:Math.max(...rows.map(b=>b.high)),
    low:Math.min(...rows.map(b=>b.low)),close:rows.at(-1).close,
    volume:rows.reduce((n,b)=>n+(b.volume||0),0)};
}

// Never bridge an incomplete archive by using a previous close as an open.
// The opening and closing sessions and interior coverage must all be present.
export function monthCandidates(rows,tf,now){
  const groups=new Map(),current=monthIndex(now);
  for(const b of rows){
    const k=monthIndex(b.time);
    if(!groups.has(k))groups.set(k,[]);
    groups.get(k).push(b);
  }
  const result=new Map();
  for(const [k,list] of groups){
    const first=list[0],last=list.at(-1);
    if(k>current || first.time-start(k)>4*day || list.some((b,i)=>i&&b.time-list[i-1].time>5*day))continue;
    if(tf==='D'&&k<current){
      // A truncated D1 archive may start or end in mid-week.
      const d0=new Date(start(k)).getUTCDay(),dn=new Date(start(k+1)-day).getUTCDay();
      const firstDay=start(k)/day+(d0===6?2:d0===0?1:0);
      const lastDay=start(k+1)/day-1-(dn===0?2:dn===6?1:0);
      if(sessionDay(first.time)>firstDay+1||sessionDay(last.time)<lastDay-1)continue;
    }
    if(k===current){
      if(tf!=='D'||now-last.time>5*day)continue;
    }else if(start(k+1)-last.time>5*day || list.length<({D:14,240:80,60:320}[tf]))continue;
    result.set(k,fold(list,first.time));
  }
  return result;
}

// Restore the verified month as soon as a fresh bid is available. Only
// closed daily sessions live on disk. Never persist the quote or live bar.
export async function monthlyPreview(store,symbol,quote,limit,now=Date.now()){
  if(!quote||quote.ticker!==symbol||!(quote.bid>0)||!(quote.time<=now+1000&&now-quote.time<12000))return [];
  const [months,days]=await Promise.all([store.read(symbol+'|M'),store.read(symbol+'|D|month')]);
  if(!months||!days||[months,days].some(d=>d.at>now||now-d.at>day))return [];
  const k=monthIndex(now),prior=months.rows.at(-1);
  if(monthIndex(quote.time)!==k||monthIndex(prior.time)!==k-1)return [];
  const b=monthCandidates(days.rows,'D',now).get(k);
  if(!b||b.time!==months.end+1||months.rows.some((bar,i,all)=>i&&monthIndex(bar.time)!==monthIndex(all[i-1].time)+1))return [];
  const bar={...b,high:Math.max(b.high,quote.bid),low:Math.min(b.low,quote.bid),close:quote.bid,partial:true};
  return [...months.rows,bar].slice(-Math.min(2400,Math.max(1,Number(limit)||300)));
}

export function calendarHistory(remote,{store,now=Date.now}={}){
  const known=new Map(),attempts=new Map();
  return async function page(p,timeout=9000){
    if(p.op!=='bars'||!['M','W','D'].includes(p.tf))return remote(p,timeout);
    const live=!Number(p.to),slot=p.symbol+'|M|verified';
    let background=false;
    const deadline=Date.now()+Math.min(14500,timeout);

    const get=async(tf,to=0,depth=300)=>{
      const left=background?7000:Math.min(deadline-Date.now(),7000);
      if(left<300)return [];
      const r=await remote({...p,tf,to,depth,prefetch:background||p.prefetch},left).catch(()=>null);
      return r?.phase==='ready'?r.bars||[]:[];
    };
    const fetchIntradayCovering=async(targetStartMs,minDayIdx)=>{
      let best=[];
      for(const tf of ['240','120','60']){
        const chunk=canonicalizeBars(await get(tf,0),tf,p.symbol,{now:now()});
        if(!chunk.length)continue;
        let combined=chunk;
        const firstDay=sessionDay(combined[0].time);
        const lastDay=sessionDay(combined.at(-1).time);
        if(lastDay<minDayIdx){
          const alt=canonicalizeBars(await get(tf,now()-1500),tf,p.symbol,{now:now()});
          if(alt.length&&sessionDay(alt.at(-1).time)>lastDay)combined=canonicalizeBars(combined.concat(alt),tf,p.symbol,{now:now()});
        }
        // If to=0 started mid-week/mid-day (e.g. USOIL 60m starting Mon 13:00 while 240/120 have Sun 22:00),
        // fetch one overlapping older slice to capture the exact true open/low/high.
        if(combined[0].time>targetStartMs+2*3600000){
          const earlier=canonicalizeBars(await get(tf,combined[0].time-1),tf,p.symbol,{now:now()});
          if(earlier.length){
            combined=canonicalizeBars(earlier.concat(combined),tf,p.symbol,{now:now()});
          }
        }
        if(sessionDay(combined.at(-1).time)>=minDayIdx&&now()-combined.at(-1).time<=Math.max(4*3600000,Number(tf)*60000*2)){
          if(combined[0].time<=targetStartMs+2*3600000)return combined;
          if(!best.length||combined[0].time<best[0].time)best=combined;
        }else if(!best.length||combined.at(-1).time>best.at(-1).time){
          best=combined;
        }
        if(firstDay>expectedLiveDayIndex(now()))break;
      }
      return best;
    };
    const raw=remote(p,timeout);
    const saved=p.tf==='M'?(known.get(slot)||await store?.read(slot)):null;
    const cache=saved&&saved.at<=now()&&now()-saved.at<7*day?saved.rows:[];
    // Start the live daily snapshot alongside a known broken monthly endpoint.
    const daily=p.tf==='M'&&live&&cache.length?get('D'):null;
    const res=await raw;
    if(res?.phase!=='ready')return res;
    const isTinyFlatShard=Boolean(res.bars?.length&&res.bars.length<=2&&isFlatZeroVolBar(res.bars.at(-1)));
    if(!res.bars?.length||isTinyFlatShard){
      if(!live||!['D','W','M'].includes(p.tf)||isEquitySymbol(p.symbol)||isWeekendClosedUtc(now()))return res;
      const alt=await remote({...p,to:now()-1500},Math.min(Math.max(deadline-Date.now(),1000),7000)).catch(()=>null);
      if(alt?.phase==='ready'&&alt.bars?.length&&!(alt.bars.length<=2&&isFlatZeroVolBar(alt.bars.at(-1)))){
        res.bars=alt.bars;
      }else if(!res.bars?.length){
        return res;
      }
    }
    const rows=res.bars,tail=rows.at(-1),prevTail=rows.at(-2);
    const curTime=now(),expDay=expectedLiveDayIndex(curTime),expWeek=expectedLiveWeekIndex(curTime);
    const canHealLive=live&&!isEquitySymbol(p.symbol)&&!isWeekendClosedUtc(curTime);

    if(p.tf==='D'){
      if(!canHealLive)return res;
      const tailDay=sessionDay(tail.time);
      const badTail=spike(tail)||flatOutlier(tail,prevTail);
      if(!badTail&&tailDay>=expDay)return res;
      const base=badTail?rows.slice(0,-1):rows;
      const baseLastDay=base.length?sessionDay(base.at(-1).time):tailDay-1;
      const missingStartMs=nyTradingDayStartMs(baseLastDay+1);
      const intra=await fetchIntradayCovering(missingStartMs,expDay);
      if(!intra.length)return badTail?{...res,bars:base}:res;
      const groups=new Map();
      for(const b of intra){
        if(isFlatZeroVolBar(b)||spike(b))continue;
        const dIdx=sessionDay(b.time);
        if(dIdx<=baseLastDay||dIdx>expDay)continue;
        let g=groups.get(dIdx);
        if(!g){g=[];groups.set(dIdx,g);}
        g.push(b);
      }
      if(!groups.size)return badTail?{...res,bars:base}:res;
      const added=[...groups.entries()].sort((a,b)=>a[0]-b[0]).map(([dIdx,g])=>{
        g.sort((a,b)=>a.time-b.time);
        const bar=fold(g,nyTradingDayStartMs(dIdx));
        if(g[0].time-nyTradingDayStartMs(dIdx)>4*3600000)bar.partial=true;
        return bar;
      });
      return {...res,bars:[...base,...added]};
    }

    if(p.tf==='W'){
      const tailWeek=week(tail.time);
      const badTail=live&&(spike(tail)||flatOutlier(tail,prevTail));
      const staleTail=canHealLive&&tailWeek<expWeek;
      const partialTail=canHealLive&&Boolean(tail.partial);
      if(!badTail&&!staleTail&&!partialTail)return res;
      const base=badTail||partialTail?rows.slice(0,-1):rows;
      const targetWeek=staleTail?expWeek:tailWeek;
      const targetStartMs=nyTradingWeekStartMs(targetWeek)+day; // Sun 17:00 NY session open
      const [older,daysRaw]=await Promise.all([
        badTail&&rows.length===1?get('W',tail.time-1):base,
        get('D',p.to),
      ]);
      const days=canonicalizeBars(daysRaw,'D',p.symbol,{now:curTime,stripStaleFlatTail:false});
      const dayGroups=new Map();
      for(const b of days){
        if(week(b.time)!==targetWeek||isFlatZeroVolBar(b)||spike(b))continue;
        dayGroups.set(sessionDay(b.time),b);
      }
      // Check if D covers today (when healing current week); if D is stale (e.g. USOIL D stuck at Dec 18,
      // NAS100 D stuck at Dec 21) or W itself was a corrupted spike for the current week, fill from 240 -> 120 -> 60.
      const maxD=dayGroups.size?Math.max(...dayGroups.keys()):-Infinity;
      const expectedStartDay=targetWeek*7+4; // Monday NY trading day (Sun 17:00 NY open)
      const healingCurrent=staleTail||(badTail&&targetWeek===expWeek);
      const needIntra=(healingCurrent||partialTail)&&canHealLive&&(!dayGroups.size||maxD<expDay||!dayGroups.has(expectedStartDay));
      let intraParts=[];
      if(needIntra){
        const intraStart=!dayGroups.has(expectedStartDay)?targetStartMs:nyTradingDayStartMs(maxD+1);
        const intra=await fetchIntradayCovering(intraStart,expDay);
        const byDay=new Map();
        for(const b of intra){
          if(week(b.time)!==targetWeek||isFlatZeroVolBar(b)||spike(b))continue;
          const dIdx=sessionDay(b.time);
          if(dayGroups.has(dIdx)||dIdx>expDay)continue;
          let g=byDay.get(dIdx);
          if(!g){g=[];byDay.set(dIdx,g);}
          g.push(b);
        }
        intraParts=[...byDay.entries()].sort((a,b)=>a[0]-b[0]).map(([,g])=>{
          g.sort((a,b)=>a.time-b.time);
          return fold(g,g[0].time);
        });
      }
      const part=[...dayGroups.values(),...intraParts].sort((a,b)=>a.time-b.time);
      const stamp=staleTail?nyTradingWeekStartMs(targetWeek):tail.time;
      if(part.length&&(healingCurrent?part[0].time<=targetStartMs+2*day:part[0].time-tail.time<=2*day)){
        const folded=fold(part,stamp);
        if(healingCurrent&&part[0].time-targetStartMs>6*3600000)folded.partial=true;
        return {...res,bars:[...older,folded]};
      }
      return {...res,bars:badTail?older:rows};
    }

    const index=new Map(rows.map(b=>[monthIndex(b.time),b]));
    const head=monthIndex(rows[0].time),current=monthIndex(curTime);
    const end=live?current:Math.min(current,monthIndex(Number(p.to))-1);
    // The monthly SDK can return a truncated pre-2016 page for a recent
    // historical cursor. Reuse confirmed months only up to that cursor.
    const past=!live&&cache.length?await store?.read(p.symbol+'|M'):null;
    const confirmed=past&&past.at<=curTime&&curTime-past.at<7*day?past.rows:[];
    for(const b of [...cache,...confirmed]){
      const k=monthIndex(b.time);
      if(k>=head&&k<=end&&!index.has(k))index.set(k,b);
    }
    const missing=()=>{
      const keys=[];
      for(let k=Math.max(head+1,end-359);k<=end;k++)if(!index.has(k))keys.push(k);
      return keys;
    };
    const orphanFlatTail=Boolean(tail&&prevTail&&isFlatZeroVolBar(tail)&&tail.time-prevTail.time>65*day);
    const suspect=live&&(spike(tail)||flatOutlier(tail,prevTail)||orphanFlatTail);
    const currentPartial=canHealLive&&Boolean(tail.partial)&&monthIndex(tail.time)===current;
    const holes=missing();
    if(!suspect&&!currentPartial&&!holes.length&&!cache.length)return res;
    const lastProbe=attempts.get(slot);
    const currentMissing=live&&!index.has(current);
    const probe=live&&(!lastProbe||curTime-lastProbe>(currentMissing?15000:900000));
    if(probe&&holes.length){
      if(attempts.size>=64)attempts.delete(attempts.keys().next().value);
      attempts.set(slot,curTime);
    }
    const repaired=new Map(cache.map(b=>[monthIndex(b.time),b]));
    function apply(bars,tf){
      const candidates=monthCandidates(canonicalizeBars(bars,tf,p.symbol,{stripStaleFlatTail:false}),tf,curTime);
      for(const [k,b] of candidates){
        if(k<head||k>end)continue;
        const old=index.get(k);
        const oldIsOrphan=Boolean(old&&old===tail&&orphanFlatTail);
        if(old&&!oldIsOrphan&&!spike(old)&&!flatOutlier(old,index.get(k-1)||rows[rows.indexOf(old)-1]))continue;
        const value=old?{...b,time:old.time}:b;
        if(k===current&&curTime-bars.at(-1).time>2*day)value.partial=true;
        index.set(k,value);
        if(k<current)repaired.set(k,value);
      }
    }
    function saveRepairs(){
      if(repaired.size<=cache.length)return;
      const closed=[...repaired.values()].sort((a,b)=>a.time-b.time).slice(-360);
      const snap={at:curTime,end:closed.at(-1).time,rows:closed};
      if(known.size>=24)known.delete(known.keys().next().value);
      known.set(slot,snap);
      store?.save(slot,snap);
    }
    if(suspect||currentPartial||(holes.length&&probe)){
      const deep=missing().length>14;
      const far=holes.length&&holes.at(-1)<current-12;
      if(suspect||!far){
        let days=await (daily||get('D',Number(p.to)||0,deep?2400:300));
        // FXCM Demo can return just n=1 for D to=0 on index CFDs (NAS100/SPX500/US30);
        // step back once so the full current month's daily sessions are available.
        if(days.length&&days.length<20&&live){
          const earlierD=await get('D',days[0].time-1,300);
          if(earlierD.length)days=canonicalizeBars(earlierD.concat(days),'D',p.symbol,{now:curTime,stripStaleFlatTail:false});
        }
        apply(days,'D');
        if(live&&suspect&&index.get(current)!==tail&&store){
          const closed=days.filter(b=>monthIndex(b.time)===current&&sessionDay(b.time)<sessionDay(curTime-3600000));
          if(closed.length)store.save(p.symbol+'|D|month',{at:curTime,end:closed.at(-1).time,rows:closed});
        }
        if(suspect&&index.get(monthIndex(tail.time))===tail&&live)apply(await get('D',curTime-1000),'D');
        // If current month is still missing today's sessions (e.g. USOIL D stuck at Dec 18),
        // fold fresh intraday bars into the forming month's high/low/close without altering its open.
        const curBar=index.get(current);
        const daysMax=days.length?sessionDay(days.at(-1).time):-Infinity;
        if(canHealLive&&curBar&&daysMax<expDay&&!spike(curBar)&&!flatOutlier(curBar,index.get(current-1))){
          const intraStart=days.length?nyTradingDayStartMs(daysMax+1):start(current);
          const intra=await fetchIntradayCovering(intraStart,expDay);
          const extra=intra.filter(b=>monthIndex(b.time)===current&&sessionDay(b.time)>daysMax&&!isFlatZeroVolBar(b)&&!spike(b));
          if(extra.length){
            index.set(current,{
              ...curBar,
              high:Math.max(curBar.high,...extra.map(b=>b.high)),
              low:Math.min(curBar.low,...extra.map(b=>b.low)),
              close:extra.at(-1).close,
              volume:(curBar.volume||0)+extra.reduce((n,b)=>n+(b.volume||0),0),
            });
          }
        }
      }
      // Some SDK monthly pages skip years. Overlap daily pages at year
      // boundaries. Only descend to H4/H1 where D1 itself has a hole.
      const fetchWindows=async(tf,width,max)=>{
        const cursors=[];
        for(const k of missing().reverse()){
          if(k>=current)continue;
          if(!cursors.length||cursors.at(-1)-k>=width)cursors.push(k);
          if(cursors.length>=max)break;
        }
        const times=cursors.map(k=>start(k+1)-1);
        const pages=await Promise.all(times.map(t=>get(tf,t)));
        apply(pages.flat(),tf);
      };
      const backfill=async()=>{
        if(deep||far)await fetchWindows('D',12,10);
        if(missing().length&&missing().length<=12)await fetchWindows('240',2,6);
        if(missing().length&&missing().length<=3){
          // Different SDK resolutions have independent retention breaks. Join
          // overlapping H2/H1 pages at an exact bar boundary, never across feeds.
          await Promise.all(missing().filter(k=>k<current).map(async k=>{
            const end=start(k+1);
            const [early,...rest]=await Promise.all([get('120',start(k)+15*day-1),
              ...[0,11,22].map(n=>get('60',end-n*day-1))]);
            const hours=canonicalizeBars(rest.flat(),'60',p.symbol);
            const joins=new Set(early.map(b=>b.time+7200000));
            const cut=hours.find(b=>monthIndex(b.time)===k&&joins.has(b.time))?.time;
            const prefix=early.filter(b=>monthIndex(b.time)===k&&b.time+7200000<=cut);
            if(prefix.length&&prefix.at(-1).time+7200000===cut){
              apply(prefix.concat(hours.filter(b=>b.time>=cut)),'60');
            }else apply(hours,'60');
          }));
        }
        saveRepairs();
      };
      if(probe&&holes.length){
        // Never block the live chart on huge multi-year SDK holes (e.g. NAS100/SPX500/US30 2016->2026);
        // current-month repair already ran above, so multi-year backfills run in the background.
        background=(far&&!suspect&&holes.length<=2)||holes.length>14;
        if(background)void backfill().catch(()=>{});
        else await backfill();
      }
    }
    if(suspect&&index.get(monthIndex(tail.time))===tail){
      const prev=rows.at(-2);
      if(!prev||Math.abs(prev.close-tail.close)<.05*prev.close)index.delete(monthIndex(tail.time));
    }
    const bars=[...index.values()].sort((a,b)=>a.time-b.time);
    return {...res,bars};
  };
}
