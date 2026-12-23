import {readFile,writeFile,rename} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {canonicalizeBars} from './canonical-bars.mjs';

// 24 bounded slots per history type, validated on read. A collision only evicts an old chart.
// Never persist forming prices, tick sequences or session credentials here.
export function historyStore(dir){
  const pending=new Set();
  const file=k=>{
    const prefix=k.endsWith('|verified')?'verified-v2-':k.endsWith('|month')?'month-days-v1-':
      /\|[DWM](?:\||$)/.test(k)?'history-v36-':'history-v33-';
    return join(dir,prefix+(k.endsWith('|back')?'back-':'')+(createHash('sha256').update(k).digest()[0]%24)+'.json');
  };
  return {
    async read(k){
      try{
        const d=JSON.parse(await readFile(file(k),'utf8'));
        if(d.k!==k||!Number.isFinite(d.at)||!Number.isFinite(d.end)||
           !Array.isArray(d.rows)||d.rows.length>5400||d.rows.length===0)return;
        const [symbol = '', tf = ''] = String(k || '').split('|');
        let last=0;
        for(const b of d.rows){
          if(!Number.isSafeInteger(b.time)||b.time<=last||b.time>d.end||
             ![b.open,b.high,b.low,b.close,b.volume].every(Number.isFinite)||
             b.low>Math.min(b.open,b.close)||b.high<Math.max(b.open,b.close))return;
          last=b.time;
        }
        const cleanRows=canonicalizeBars(d.rows,tf,symbol,{stripStaleFlatTail:false});
        return cleanRows.length ? { ...d, rows: cleanRows } : undefined;
      }catch{}
    },
    save(k,d){
      const path=file(k);
      if(pending.has(path))return;
      pending.add(path);
      const tmp=path+'.'+process.pid+'.tmp';
      setImmediate(async()=>{
        try{
          await writeFile(tmp,JSON.stringify({k,...d}),{mode:0o600});
          await rename(tmp,path);
        }catch{}finally{pending.delete(path)}
      });
    }
  };
}
