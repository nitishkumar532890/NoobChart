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
    const type=/^(BTC|ETH|LTC|SOL|XRP|BCH|ADA|DOT|LINK|AVAX|DOGE)/.test(ticker)?'crypto':
      /\.(US|EXT|DE|FR|UK|AU|HK|IT|ES|NL|CH|CA)$/.test(ticker)?'stock':
      /^(XAU|XAG|USOIL|UKOIL|NGAS|COPPER)/.test(ticker)?'commodity':
      sym?.name.includes('/')?'forex':'cfd';
    const session=hours?.resolveSymbolSession(ticker,type==='crypto'?'fx_1700':type);
    return {ticker,description:(sym?.name||ticker)+' · FXCM Demo',digits,decimals:digits,mintick:10**(-digits),
      type,timezone:session?.timezone||'America/New_York',session:session?.session||'1700-1700',volume:true};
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
      const preferred=['EURUSD','GBPUSD','USDJPY','XAUUSD','BTCUSD','ETHUSD','NAS100','US30','SPX500'];
      const rank=k=>preferred.includes(k)?preferred.indexOf(k):preferred.length;
      const rows=[...catalog.keys()].sort((a,b)=>rank(a)-rank(b)||a.localeCompare(b)).map(k=>({symbol:'FXCM:'+k,name:info(k).description,tag:'FXCM',feed:'fxcm',type:info(k).type}));
      ctrl.csvItems=rows.concat((ctrl.csvItems||[]).filter(x=>x.feed!=='fxcm'));
      ctrl.emit?.();
    }
    if(window.__ncSymbolSearchOpen)installFilter();
    for(const {chart} of ws?.cells?.()||[]){restoreLegacy(chart);status(chart)}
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
  const hours=window.__ncW2Calendar;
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
  function status(c){
    const renderer=c?.renderer?.renderer||c?.renderer;
    const cell=renderer?.wrapper?.closest?.('.vela-cell');
    const icon=cell?.querySelector('.vela-sl-market');
    if(!icon)return;
    const symbol=c.market?.symbol||'',ticker=symbol.slice(5).toUpperCase();
    const enabled=/^FXCM:/i.test(symbol)&&!c.replay?.state?.active;
    let alt=cell.querySelector('[data-fxcm-status]');
    const q=quotes.get(ticker),now=Date.now();
    const live=phase==='ready'&&q&&Math.abs(now-q.time)<15000;
    // The hosted chart treats all BTC pairs as 24/7. FXCM trades crypto CFDs in sessions.
    const closed=enabled&&!live&&['closed','holiday'].includes(marketState(ticker,now));
    const state=!enabled?'':phase!=='ready'?'Feed offline':closed?'Market Closed':q&&now-q.time>60000?'Delayed quote':'';
    if(!state||(closed&&icon.dataset.status==='closed')){
      if(alt){alt.remove();icon.style.removeProperty('display')}
      return;
    }
    if(!alt){
      alt=document.createElement('span');alt.dataset.fxcmStatus='1';
      alt.style.cssText='display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;font:600 11px system-ui;cursor:help';
      icon.after(alt);
    }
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
    const found=group.querySelector('[data-fxcm]');
    const hint=phase==='ready'?'FXCM Demo · '+catalog.size+' symbols':phase==='unpaired'?'FXCM feed is not paired on this Mac':'FXCM · '+phase;
    if(found){if(found.title!==hint)found.title=hint;return true}
    const chip=peer.cloneNode(false);
    chip.dataset.fxcm='1';chip.textContent='FXCM';chip.title=hint;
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
    peer.after(chip);
    new MutationObserver(paint).observe(input.parentElement,{childList:true});
    paint();return true;
  }
  function updateCommands(){
    for(const label of document.querySelectorAll('[cmdk-item] span')){
      if(label.textContent.startsWith('24/7 Brokers (Exness'))label.textContent='Broker connections';
    }
  }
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
      const prev=heads.get(key);
      // Preserve the broker's opening-time offset (e.g. H4 bars anchored at 22:00 UTC).
      const period=({D:1440,W:10080}[tf]||Number(tf))*60000;
      const time=prev&&period?prev.time+Math.floor((q.time-prev.time)/period)*period:bucket(q.time,tf);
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
    async getCalendar(t,o={}){return hours?.getMarketCalendarWindows(t,{...o,type:sessionType(t)})||[]},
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
      if(last&&(!opts.to||!prev||last.time>=prev.time)){
        if(prev?.time===last.time&&delivered.has(key))rows[rows.length-1]={...last,high:Math.max(last.high,prev.high),low:Math.min(last.low,prev.low),close:prev.close};
        if(!prev||prev.time<=last.time)heads.set(key,rows.at(-1));
      }
      return rows;
    },
    subscribe(t,raw,cb){
      const key=t.toUpperCase()+':'+tfName(raw);
      if(!subs.has(key)){subs.set(key,new Set());delivered.delete(key)}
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
      const wanted=new Set([...subs.keys()].map(k=>k.split(':')[0]));
      if(controller?.visible){
        for(const section of controller.state?.sections||[]){
          for(const item of section.items||[]){
            const key=String(item.symbol).toUpperCase();
            if(key.startsWith('FXCM:')&&catalog.has(key.slice(5))&&wanted.size<12)wanted.add(key.slice(5));
          }
        }
      }
      const symbol=[...wanted].join(',');
      if(!symbol){attach();return}
      const res=await call('ticks',{symbol,since:String(seq)});
      phase=res?.phase||'offline';
      if(res&&res.seq<seq){delivered.clear();seq=0;}
      if(res?.phase==='ready'){
        for(const q of res.ticks||[])push(q);
        for(const q of res.quotes||[]){
          const old=quotes.get(q.ticker);
          quotes.set(q.ticker,q);push(q);
          if(controller?.visible&&q.bid!==old?.bid){
            controller._mergeQuotePrice?.('FXCM:'+q.ticker,q.bid);
            controller.scheduleStreamEmit?.();
          }
        }
        seq=res.seq;
      }
      attach();
    }catch{phase='offline';attach()}finally{
      busy=false;
      const fresh=[...quotes.values()].some(q=>Date.now()-q.time<15000);
      schedule(document.hidden?5000:!subs.size?2200:phase!=='ready'?3500:fresh?100:2500);
    }
  }
  for(const ev of ['noobchart:workspace-mounted','noobchart:tabs-changed','DOMContentLoaded','noobchart:watchlist-mount'])
    window.addEventListener(ev,()=>{attach();schedule(60)});
  document.addEventListener('visibilitychange',()=>schedule(0));
  schedule(100);
})();
