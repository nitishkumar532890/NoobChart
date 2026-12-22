import {readFile,writeFile,rename} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';

// 24 bounded slots per history type, validated on read. A collision only evicts an old chart.
// Never persist forming prices, tick sequences or session credentials here.
export function historyStore(dir){
  const pending=new Set();
  const file=k=>join(dir,'history-v31-'+(k.endsWith('|back')?'back-':'')+(createHash('sha256').update(k).digest()[0]%24)+'.json');
  return {
    async read(k){
      try{
        const d=JSON.parse(await readFile(file(k),'utf8'));
        if(d.k!==k||!Number.isFinite(d.at)||!Number.isFinite(d.end)||
           !Array.isArray(d.rows)||d.rows.length>5400||d.rows.length===0)return;
        const [symbol = '', tf = ''] = String(k || '').split('|');
        const isIntraday = !['D', 'W', 'M'].includes(tf);
        const isCrypto = /^(BTC|ETH|LTC|SOL|XRP|BCH|ADA|DOT|LINK|AVAX|DOGE)/i.test(symbol);
        let last=0;
        const cleanRows=[];
        for(const b of d.rows){
          if(!Number.isSafeInteger(b.time)||b.time<=last||b.time>d.end||
             ![b.open,b.high,b.low,b.close,b.volume].every(Number.isFinite)||
             b.low>Math.min(b.open,b.close)||b.high<Math.max(b.open,b.close))return;
          last=b.time;
          if(Number(b.volume||0)===0){
            const dow=new Date(b.time).getUTCDay();
            const rngPct=b.high>0?(b.high-b.low)/b.high:0;
            if(isIntraday && dow===6 && (!isCrypto || rngPct>0.10))continue;
            const prev=cleanRows.at(-1);
            if(prev && prev.close>0){
              const openJump=Math.abs(b.open-prev.close)/prev.close;
              const closeSnap=Math.abs(b.close-prev.close)/prev.close;
              // Strip corrupted open-glitch spikes on intraday, D, and W (e.g. USOIL Sat 45.98->81.85).
              if(tf!=='M' && (b.open===b.low||b.open===b.high) && openJump>0.25 && closeSnap<0.05)continue;
              if(isIntraday && (b.open===b.low||b.open===b.high) && openJump>0.20 && closeSnap<0.03)continue;
              // Strip isolated flat 2015/2016 Demo placeholder bars (e.g. NAS100 4338.9, SPX500 2066.68, US30 17791).
              const isFlat=b.open===b.close&&b.high===b.low&&b.open===b.high;
              if(tf!=='M' && isFlat && Math.abs(b.close-prev.close)/prev.close>0.20)continue;
            }
          }
          cleanRows.push(b);
        }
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
