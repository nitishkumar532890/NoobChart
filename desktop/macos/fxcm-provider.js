(function(){
  if (!window.__NC_DESKTOP__ || !location.pathname.startsWith('/chart') || window.__w2fx) return;
  window.__w2fx=true;
  const call=(op,p={})=>window.__ncNativeCall('fxcm',{op,...p},20000);
  const catalog=new Map(), quotes=new Map(), subs=new Map(), heads=new Map(), delivered=new Map();
  const tfs=['1','2','3','5','15','30','60','120','240','D','W','M'];
  let phase='connecting',seq=0,workspace,fetching,controller,timer,busy=false;
  const tfName=t=>({ '1D':'D','1W':'W','1M':'M','1h':'60','2h':'120','4h':'240' }[t] || String(t).replace(/m$/,''));
  function info(ticker){
    const sym=catalog.get(ticker),digits=sym?.digits??5;
    const type=/^(BTC|ETH|LTC|SOL|XRP)/.test(ticker)?'crypto':/^X(AU|AG)/.test(ticker)?'commodity':
      sym?.name.includes('/')?'forex':'cfd';
    return {ticker,description:(sym?.name||ticker)+' · FXCM Demo',digits,decimals:digits,mintick:10**(-digits),
      type,timezone:'Etc/UTC',session:'24x7',volume:false};
  }
  function attach(){
    const ws=window.__ncActiveWorkspace;
    if(ws?.feed?.registerProvider&&ws!==workspace){
      workspace=ws;
      Promise.resolve(ws.feed.registerProvider('fxcm',provider)).catch(()=>{workspace=null});
    }
    const ctrl=window.__ncWatchlistCtrl;
    if(ctrl&&catalog.size&&(controller!==ctrl||!ctrl.csvItems?.some(x=>x.feed==='fxcm'))){
      controller=ctrl;
      const rows=[...catalog.keys()].map(k=>({symbol:'FXCM:'+k,name:info(k).description,tag:'FXCM',feed:'fxcm',type:info(k).type}));
      ctrl.csvItems=rows.concat((ctrl.csvItems||[]).filter(x=>x.feed!=='fxcm'));
      ctrl.emit?.();
    }
    const host=document.querySelector('[data-w2-controls]');
    if(host){
      let button=host.querySelector('[data-fxcm]');
      if(!button){
        button=document.createElement('button');button.type='button';button.dataset.fxcm='1';
        button.addEventListener('click',()=>window.__ncMt5OpenSearch?.('FXCM:'));
        host.prepend(button);
      }
      button.textContent=phase==='ready'?'FXCM':'FXCM…';
      button.style.color=phase==='ready'?'#95beff':'#e3b665';
      button.title='FXCM Demo · '+phase+' · '+catalog.size+' symbols · Chart data only';
    }
    for(const {chart:c} of ws?.cells?.()||[]){
      const r=c?.renderer?.renderer||c?.renderer,cell=r?.wrapper?.closest?.('.vela-cell');
      const icon=cell?.querySelector('.vela-sl-market');
      if(!icon)continue;
      let label=cell.querySelector('[data-fxcm-status]');
      const market=c.market?.symbol||'';
      if(!/^FXCM:/i.test(market)||c.replay?.state?.active){
        if(label){label.remove();if(!/^MT5:/i.test(market))icon.style.removeProperty('display');}
        continue;
      }
      if(!label){label=document.createElement('span');label.dataset.fxcmStatus='1';icon.after(label);}
      icon.style.setProperty('display','none','important');
      const q=quotes.get(market.slice(5).toUpperCase()),live=phase==='ready'&&q&&Math.abs(Date.now()-q.time)<10000;
      label.style.cssText='font:500 11px -apple-system;white-space:nowrap;color:'+(live?'#24c99b':'#e3ad50');
      label.textContent='● FXCM Demo · '+(phase!=='ready'?phase:live?'Live':q?'Last bid '+q.bid+' · Waiting for ticks':'Waiting for ticks');
      label.title=q?'Last FXCM quote '+new Date(q.time).toLocaleString():'Read-only FXCM feed';
    }
  }
  async function list(){
    if(catalog.size)return;
    if(!fetching)fetching=(async()=>{
      const res=await call('symbols');
      phase=res?.phase||'offline';
      if(phase!=='ready')return;
      for(const s of res.symbols)catalog.set(s.ticker,s);
      workspace=null;
    })().finally(()=>fetching=null);
    await fetching;
  }
  function bucket(t,tf){
    if(tf==='M'){const d=new Date(t);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1)}
    const interval=({W:10080,D:1440}[tf]||Number(tf))*60000;
    const anchor=tf==='W'?345600000:0;
    return Math.floor((t-anchor)/interval)*interval+anchor;
  }
  function push(q){
    if(!Number.isFinite(q.bid)||q.bid<=0||q.time>Date.now()+2500||Date.now()-q.time>60000)return;
    for(const [key,set] of subs){
      const [symbol,tf]=key.split(':');
      if(symbol!==q.ticker||delivered.get(key)>=q.seq)continue;
      const prev=heads.get(key),time=bucket(q.time,tf);
      if(!Number.isFinite(time)||prev?.time>time)continue;
      const bar=prev?.time===time?{...prev,close:q.bid,high:Math.max(prev.high,q.bid),low:Math.min(prev.low,q.bid)}:
        {time,open:q.bid,high:q.bid,low:q.bid,close:q.bid,volume:0};
      heads.set(key,bar);delivered.set(key,q.seq);
      for(const fn of set)try{fn({...bar})}catch{}
    }
  }
  const provider={
    info:()=>({name:'FXCM Demo',supportedTimeframes:tfs}),
    async listSymbols(){await list();return [...catalog.keys()].map(info)},
    async getSymbolInfo(t){await list();return info(t.toUpperCase())},
    async getCalendar(t,o={}){return [[o.from??Date.now()-86400000*7,o.to??Date.now()+86400000*7]]},
    async getBars(t,raw,opts={}){
      const tf=tfName(raw),symbol=t.toUpperCase(),key=symbol+':'+tf;
      if(!tfs.includes(tf))return [];
      await list();
      for(let i=0;i<32&&['loading','connecting'].includes(phase);i++){
        await new Promise(resolve=>setTimeout(resolve,800));await list();
      }
      if(!catalog.has(symbol))return [];
      const res=await call('bars',{symbol,tf,to:String(opts.to||0)});
      const rows=(res?.bars||[]).filter(b=>opts.from==null||b.time>=opts.from).slice(-(opts.limit||300));
      const prev=heads.get(key),last=rows.at(-1);
      if(!opts.to&&last){
        if(prev?.time===last.time&&delivered.has(key))rows[rows.length-1]={...last,high:Math.max(last.high,prev.high),low:Math.min(last.low,prev.low),close:prev.close};
        if(!prev||prev.time<=last.time)heads.set(key,rows.at(-1));
      }
      return rows;
    },
    subscribe(t,raw,cb){
      const key=t.toUpperCase()+':'+tfName(raw);
      if(!subs.has(key))subs.set(key,new Set());
      subs.get(key).add(cb);schedule(0);
      return ()=>{const set=subs.get(key);set?.delete(cb);if(!set?.size)subs.delete(key)};
    }
  };
  function schedule(ms){clearTimeout(timer);timer=setTimeout(poll,ms)}
  async function poll(){
    if(busy)return;
    busy=true;
    try{
      if(document.hidden)return;
      if(!catalog.size)await list();
      const symbol=[...new Set([...subs.keys()].map(k=>k.split(':')[0]))].join(',');
      const res=await call('ticks',{symbol,since:String(seq)});
      phase=res?.phase||'offline';
      if(res&&res.seq<seq){delivered.clear();seq=0;}
      if(res?.phase==='ready'){
        for(const q of res.ticks||[])push(q);
        for(const q of res.quotes||[]){quotes.set(q.ticker,q);push(q)}
        seq=res.seq;
      }
      attach();
    }finally{
      busy=false;
      schedule(document.hidden?5000:!subs.size?2200:phase==='ready'&&[...quotes.values()].some(q=>Date.now()-q.time<15000)?120:1100);
    }
  }
  for(const ev of ['noobchart:workspace-mounted','noobchart:tabs-changed','DOMContentLoaded','noobchart:watchlist-mount'])
    window.addEventListener(ev,()=>{attach();schedule(60)});
  document.addEventListener('visibilitychange',()=>schedule(0));
  schedule(100);
})();
