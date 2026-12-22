import {monthIndex} from './altare-months.mjs';
import {canonicalizeBars,isFlatZeroVolBar} from './canonical-bars.mjs';

const day=86400000;
const start=k=>Date.UTC(Math.floor(k/12),k%12,1);
const sessionDay=t=>Math.floor((t+3*3600000)/day); // D1 opens at 21/22 UTC
const week=t=>Math.floor((sessionDay(t)-3)/7);
const spike=b=>b && !b.volume && b.open>0 && b.high>b.low &&
  ((b.open===b.low && b.close===b.high)||(b.open===b.high && b.close===b.low)) &&
  Math.abs(b.close-b.open)>b.open*.25;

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
    if(p.op!=='bars'||!['M','W'].includes(p.tf))return remote(p,timeout);
    const live=!Number(p.to),slot=p.symbol+'|M|verified';
    let background=false;
    const deadline=Date.now()+Math.min(14500,timeout);

    const get=async(tf,to=0,depth=300)=>{
      const left=background?7000:Math.min(deadline-Date.now(),7000);
      if(left<300)return [];
      const r=await remote({...p,tf,to,depth,prefetch:background||p.prefetch},left).catch(()=>null);
      return r?.phase==='ready'?r.bars||[]:[];
    };
    const raw=remote(p,timeout);
    const saved=p.tf==='M'?(known.get(slot)||await store?.read(slot)):null;
    const cache=saved&&saved.at<=now()&&now()-saved.at<7*day?saved.rows:[];
    // Start the live daily snapshot alongside a known broken monthly endpoint.
    const daily=live&&cache.length?get('D'):null;
    const res=await raw;
    if(res?.phase!=='ready'||!res.bars?.length)return res;
    const rows=res.bars,tail=rows.at(-1);
    if(p.tf==='W'){
      if(!live||!spike(tail))return res;
      const [older,days]=await Promise.all([rows.length===1?get('W',tail.time-1):rows.slice(0,-1),get('D',p.to)]);
      const part=days.filter(b=>week(b.time)===week(tail.time)&&!isFlatZeroVolBar(b)&&!spike(b));
      if(part.length&&part[0].time-tail.time<=2*day)return {...res,bars:[...older,fold(part,tail.time)]};
      return {...res,bars:older};
    }
    const index=new Map(rows.map(b=>[monthIndex(b.time),b]));
    const head=monthIndex(rows[0].time),current=monthIndex(now());
    const end=live?current:Math.min(current,monthIndex(Number(p.to))-1);
    // The monthly SDK can return a truncated pre-2016 page for a recent
    // historical cursor. Reuse confirmed months only up to that cursor.
    const past=!live&&cache.length?await store?.read(p.symbol+'|M'):null;
    const confirmed=past&&past.at<=now()&&now()-past.at<7*day?past.rows:[];
    for(const b of [...cache,...confirmed]){
      const k=monthIndex(b.time);
      if(k>=head&&k<=end&&!index.has(k))index.set(k,b);
    }
    const missing=()=>{
      const keys=[];
      for(let k=Math.max(head+1,end-359);k<=end;k++)if(!index.has(k))keys.push(k);
      return keys;
    };
    const suspect=spike(tail)&&live;
    const holes=missing();
    if(!suspect&&!holes.length&&!cache.length)return res;
    const lastProbe=attempts.get(slot);
    const probe=live&&(!lastProbe||now()-lastProbe>900000);
    if(probe&&holes.length){
      if(attempts.size>=64)attempts.delete(attempts.keys().next().value);
      attempts.set(slot,now());
    }
    const repaired=new Map(cache.map(b=>[monthIndex(b.time),b]));
    function apply(bars,tf){
      const candidates=monthCandidates(canonicalizeBars(bars,tf,p.symbol,{stripStaleFlatTail:false}),tf,now());
      for(const [k,b] of candidates){
        if(k<head||k>end)continue;
        const old=index.get(k);
        if(old&&!spike(old))continue;
        const value=old?{...b,time:old.time}:b;
        if(k===current&&now()-bars.at(-1).time>2*day)value.partial=true;
        index.set(k,value);
        if(k<current)repaired.set(k,value);
      }
    }
    function saveRepairs(){
      if(repaired.size<=cache.length)return;
      const closed=[...repaired.values()].sort((a,b)=>a.time-b.time).slice(-360);
      const snap={at:now(),end:closed.at(-1).time,rows:closed};
      if(known.size>=24)known.delete(known.keys().next().value);
      known.set(slot,snap);
      store?.save(slot,snap);
    }
    if(suspect||(holes.length&&probe)){
      const deep=missing().length>14;
      const far=holes.length&&holes.at(-1)<current-12;
      if(suspect||!far){
        const days=await (daily||get('D',Number(p.to)||0,deep?2400:300));
        apply(days,'D');
        if(live&&suspect&&index.get(current)!==tail&&store){
          const closed=days.filter(b=>monthIndex(b.time)===current&&sessionDay(b.time)<sessionDay(now()-3600000));
          if(closed.length)store.save(p.symbol+'|D|month',{at:now(),end:closed.at(-1).time,rows:closed});
        }
        if(suspect&&index.get(monthIndex(tail.time))===tail&&live)apply(await get('D',now()-1000),'D');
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
        // A single missing decade-old month must not block the live chart.
        background=far&&!suspect&&holes.length<=2;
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
