import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';

const endpoint='https://my-feed.noobchart.com/api/fxcm/market';
const keyPath=join(homedir(),'Library/Application Support/NoobChart-Worker2/FXCM/cloud.key');

// The WebView receives only quotes and bars. The VM credential stays in this process.
export function createFeed(enabled=false) {
  let key='';
  if(enabled)try{key=readFileSync(keyPath,'utf8').trim()}catch{}
  const pending=new Map();
  async function page(p,timeout=6500){
    if(!/^[a-f0-9]{64}$/.test(key))return {phase:enabled?'unpaired':'offline'};
    if(!['symbols','ticks','bars'].includes(p.op))return {phase:'invalid'};
    const params=new URLSearchParams();
    for(const k of ['op','symbol','tf','since','to'])if(p[k]!=null)params.set(k,p[k]);
    const url=endpoint+'?'+params;
    if(pending.has(url))return pending.get(url);
    const request=fetch(url,{
      headers:{Authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(timeout)
    }).then(r=>r.ok?r.json():{phase:r.status===403?'unpaired':'offline'})
      .catch(()=>({phase:'offline'})).finally(()=>pending.delete(url));
    pending.set(url,request);
    return request;
  }
  function query(p){
    return p.op==='bars'?loadHistory(page,p):page(p);
  }
  return {query,close(){key='';pending.clear()}};
}

// FXCM sometimes returns only the final weekend segment. Request earlier
// snapshots within the native deadline, retaining the newest copy of overlaps.
export async function loadHistory(page,args){
  const deadline=Date.now()+17500;
  const first=await page(args,17000);
  if(!first.bars?.length||first.bars.length>=300)return first;
  let bars=first.bars;
  for(let i=0;i<3&&bars.length<300;i++){
    const remaining=deadline-Date.now();
    if(remaining<600)break;
    const to=bars[0].time-1;
    const older=await page({...args,to},Math.min(remaining,5500));
    const rows=older.bars?.filter(row=>row.time<=to);
    if(!rows?.length)break;
    bars=rows.concat(bars).slice(-300);
  }
  return {...first,bars};
}
