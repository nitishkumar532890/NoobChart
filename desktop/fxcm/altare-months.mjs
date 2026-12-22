// A New York 17:00 session belongs to the following trading date, even
// across a DST change. Keep the original broker timestamp for all existing bars.
const ny=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});
export function monthIndex(time){
  const t={};
  for(const {type,value} of ny.formatToParts(time))if(type!=='literal')t[type]=Number(value);
  const date=new Date(Date.UTC(t.year,t.month-1,t.day,t.hour%24+7));
  return date.getUTCFullYear()*12+date.getUTCMonth();
}
export function repairMonths(monthly,daily){
  if(!daily?.length||monthly.length<2)return monthly;
  const index=new Map(monthly.map(b=>[monthIndex(b.time),b]));
  const groups=new Map();
  for(const b of daily){
    const k=monthIndex(b.time);
    if(!groups.has(k))groups.set(k,[]);
    groups.get(k).push(b);
  }
  const min=monthIndex(monthly[0].time),max=monthIndex(monthly.at(-1).time);
  for(const [k,days] of groups){
    // Don't use partial months at either edge or across incomplete daily pages.
    if(k<min||k>=max||!groups.has(k-1)||!groups.has(k+1)||days.length<12)continue;
    const prev=groups.get(k-1).at(-1),next=groups.get(k+1)[0];
    if([...days,next].some((b,i)=>b.time-(days[i-1]||prev).time>6*86400000))continue;
    const orig=index.get(k),first=days[0],last=days.at(-1);
    const high=Math.max(...days.map(b=>b.high)),low=Math.min(...days.map(b=>b.low));
    if(orig&&orig.open===first.open&&orig.close===last.close&&orig.high===high&&orig.low===low)continue;
    index.set(k,{time:orig?.time??first.time,open:first.open,high,low,close:last.close,
      volume:days.reduce((n,b)=>n+(b.volume||0),0)});
  }
  return [...index.values()].sort((a,b)=>a.time-b.time);
}
