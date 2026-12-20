(function() {
  if (!window.__NC_DESKTOP__ || !location.pathname.startsWith('/chart') || window.__ncMt5Installed) return;
  window.__ncMt5Installed = true;

  const mt5State = {
    status: { connected: false, installed: true, symbolCount: 0, server: "", login: null, company: "" },
    symbols: [],
    symMap: new Map(),
    quotes: new Map(),
    subs: new Map(),
    lastBarBySeries: new Map(),
    lastTick: new Map(),
    symbolsLoadedAt: 0,
    inflightSymbols: null,
    epoch: 0,
    connecting: false,
    popoverOpen: false,
  };

  function callMt5(action, payload, timeoutMs) {
    if (typeof window.__ncNativeCall !== "function") return Promise.resolve(null);
    return window.__ncNativeCall(action, payload || {}, timeoutMs || 8000);
  }

  // A connected terminal and a fresh instrument quote are independent.
  // Track the instrument actually visible in each pane. No substitute feed or
  // synthetic candles while the broker has not supplied a new price.
  const lastRecovery = new Map();
  let recoveryTimer, inRecovery=false;
  const freshQuote = q => q && Number.isFinite(q.time) && q.time<=Date.now()+2000 &&
    Date.now()-q.time<=10000 && Number(q.price ?? q.bid)>0;
  const nyClock = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',
    hourCycle:'h23',weekday:'short',hour:'2-digit',minute:'2-digit'});
  function outsideGoldHours(key) {
    if (!/oanda/i.test(mt5State.status.server) || stripSuffix(key)!=='XAUUSD') return false;
    const p=Object.fromEntries(nyClock.formatToParts(Date.now()).map(x=>[x.type,x.value]));
    const m=60*Number(p.hour)+Number(p.minute);
    return p.weekday==='Sat' || (p.weekday==='Fri' && m>=1019) ||
           (p.weekday==='Sun' && m<1085) || (m>=1019 && m<1085);
  }

  let lastChart, dockOpen=false, syncBusy=false, serviceTimer;
  // Keep the watchdog independent of subscribe(). When a page is restored
  // from cache a chart can already have bars even if subscribe never ran.
  function checkSubscriptions() {
    serviceTimer=undefined;
    if (document.hidden || !document.body) return;
    tradeControls();
    if (!mt5State.status.connected || syncBusy) return;
    const missing=(window.__ncActiveWorkspace?.cells?.() || []).some(({chart:c})=>{
      const name=c?.market?.symbol;
      return /^MT5:/i.test(name) && !c.replay?.state?.active && !c.orchestrator?.switchingMarket &&
          c.orchestrator?.rawBars?.length && (!c.orchestrator.live || !mt5State.subs.has(name.slice(4).toUpperCase()))
          && Date.now()>(retryAfter.get(c)||0);
    });
    if(missing)void rearm(false);
  }
  const activeSymbol=()=>{
    const c=window.__ncActiveWorkspace?.active?.chart;
    const name=c?.market?.symbol || '';
    return !c?.replay?.state?.active && /^MT5:/i.test(name) ? name.slice(4) : '';
  };
  window.__ncW2TradeState=open=>{
    dockOpen=!!open;
    document.querySelector('[data-w2-trade]')?.setAttribute('aria-pressed',String(dockOpen));
  };
  function tradeControls() {
    if (!document.body || document.hidden) return;
    if (!serviceTimer) serviceTimer=setTimeout(checkSubscriptions,3500);
    const host=document.querySelector('.nc-tab-strip-host');
    const chart=window.__ncActiveWorkspace?.active?.chart;
    if (!host || !chart) return;
    let buttons=document.querySelector('[data-w2-controls]');
    if (!buttons) {
      const style=document.createElement('style');
      style.textContent=
        '.vela-cell:has([data-w2-feed]) .vela-sl-market{display:none!important}'+
        '.nc-tab-strip-host{padding-right:288px!important;box-sizing:border-box}'+
        '[data-w2-controls]{position:fixed;display:flex;top:3px;right:8px;gap:6px;z-index:60}'+
        '[data-w2-controls] button{display:flex;align-items:center;justify-content:center;gap:6px;height:25px;border-radius:6px;cursor:pointer;font:600 12px -apple-system,sans-serif;border:1px solid #384257;background:#1b2432;color:#d4dfef;padding:0 10px}'+
        '[data-w2-controls] button:hover{filter:brightness(1.2)}'+
        '[data-w2-controls] [data-w2-trade]{background:#2865e6;border-color:#427eff;color:white}'+
        '[data-w2-controls] button:disabled{opacity:.7}'+
        '@media(max-width:700px){.nc-tab-strip-host{padding-right:208px!important}[data-w2-sync] span{display:none}}';
      document.head.appendChild(style);
      buttons=document.createElement('div');
      buttons.dataset.w2Controls='1';
      buttons.innerHTML='<button type="button" data-w2-sync aria-label="Sync MT5" title="Reconnect MT5 and refresh chart subscriptions"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.5"><path d="M14 2v4h-4M2 14v-4h4M14 6A6.2 6.2 0 0 0 2 7m0 3a6.2 6.2 0 0 0 12-1"/></svg><span>Sync MT5</span></button><button type="button" data-w2-trade title="Show or hide Trade (⇧⌘T)"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"><path d="M4.5 13V2M1.5 5l3-3 3 3m4-2v11m-3-3 3 3 3-3"/></svg>Trade</button>';
      buttons.querySelector('[data-w2-trade]').onclick=()=>void callMt5('toggleTrade',{symbol:activeSymbol()});
      buttons.querySelector('[data-w2-sync]').onclick=()=>void window.__ncW2SyncNow();
      document.body.appendChild(buttons);
      window.__ncW2TradeState(dockOpen);
    }
    const symbol=activeSymbol();
    if (symbol!==lastChart) {
      lastChart=symbol;
      void callMt5('chartInstrument',{symbol});
    }
  }

  // Re-arm visible charts, including panes with history but no live subscriber.
  // A healthy chart keeps its viewport and continues consuming the same stream.
  const retryAfter=new WeakMap(), watchedAt=new Map();
  async function watchSymbols(symbols) {
    const epoch=mt5State.epoch, sent=Date.now();
    const ack=await callMt5('mt5Watch',{symbols},5000);
    if(epoch!==mt5State.epoch || !ack?.ok) return false;
    for(const name of symbols)watchedAt.set(name.toUpperCase(),sent);
    return true;
  }
  function interacting() {
    for (const cell of window.__ncActiveWorkspace?.cells?.() || []) {
      const r=cell.chart?.renderer?.renderer || cell.chart?.renderer;
      if ((r?.__ncInteractionUntil || 0)>performance.now()) return true;
    }
    return false;
  }
  async function rearm(force) {
    if(document.hidden || !mt5State.status.connected) return false;
    const symbols=new Set();
    for(const cell of window.__ncActiveWorkspace?.cells?.() || []) {
      const c=cell.chart, name=c?.market?.symbol;
      if(!/^MT5:/i.test(name) || c.replay?.state?.active || c.orchestrator?.switchingMarket) continue;
      const key=name.slice(4).toUpperCase();
      const ticker=mt5State.symMap.get(key)?.ticker || name.slice(4);
      if (force || Date.now()-(watchedAt.get(key)||0)>15000) symbols.add(ticker);
      if(c.orchestrator?.rawBars?.length && (!c.orchestrator.live || !mt5State.subs.has(key))
          && (force || Date.now()>(retryAfter.get(c)||0))) {
        retryAfter.set(c,Date.now()+30000);
        void c.setMarket({force:true});
      }
    }
    if(symbols.size) {
      if (!await watchSymbols([...symbols])) {scheduleRecovery(1000);return false;}
      if (force) {
        lastRecovery.clear();
        checkedMinute.clear();
      }
      await recover();
    }
    return true;
  }
  window.__ncW2SyncNow=async function(connect=true) {
    if(syncBusy) return;
    syncBusy=true;
    let synced=false;
    const button=document.querySelector('[data-w2-sync]');
    const label=button?.querySelector('span');
    if(button){button.disabled=true;label.textContent='Syncing…';}
    try {
      if(connect) await window.__ncMt5Connect();
      else await bootMt5Sync();
      synced=await rearm(true);
      showFeed();
    } finally {
      syncBusy=false;
      if(button){
        button.disabled=false;
        const key=activeSymbol().toUpperCase();
        label.textContent=synced ? (key && !freshQuote(mt5State.quotes.get(key)) ? 'No new tick':'Synced') :
          mt5State.status.connected?'Retry sync':'Offline';
        setTimeout(()=>{if(!syncBusy)label.textContent='Sync MT5';},1800);
      }
    }
  };
  let resumeTimer;
  function resumeCharts(){
    clearTimeout(resumeTimer);
    if(!document.hidden) resumeTimer=setTimeout(()=>{tradeControls();void rearm(false);},400);
  }
  window.addEventListener('focus',resumeCharts);
  document.addEventListener('visibilitychange',resumeCharts);
  window.addEventListener('noobchart:tabs-changed',resumeCharts);
  window.addEventListener('noobchart:workspace-mounted',resumeCharts);

  function showFeed() {
    tradeControls();
    if (document.hidden || !document.body) return;
    for (const cell of window.__ncActiveWorkspace?.cells?.() || []) {
      const chart=cell.chart, renderer=chart?.renderer?.renderer || chart?.renderer;
      const host=renderer?.wrapper?.closest?.('.vela-cell');
      const icon=host?.querySelector('.vela-sl-market');
      if (!icon) continue;
      const market=chart.market?.symbol || '';
      let badge=host.querySelector('[data-w2-feed]');
      if (!/^MT5:/i.test(market) || chart.replay?.state?.active) {
        if (badge) {badge.remove(); icon.style.removeProperty('display');}
        continue;
      }
      if (!badge) {
        badge=document.createElement('span');
        badge.dataset.w2Feed='1';
        badge.style.cssText='font-size:11px;font-weight:500;white-space:nowrap;font-variant-numeric:tabular-nums;pointer-events:auto';
        icon.after(badge);
      }
      // The hosted session icon can be re-created on a timeframe change.
      // A scheduled-open icon is misleading while this account has no ticks.
      if (icon.style.display!=='none') icon.style.setProperty('display','none','important');
      const key=market.slice(4).toUpperCase();
      const q=mt5State.quotes.get(key);
      const live=mt5State.status.connected && freshQuote(q);
      const label=!mt5State.status.connected ? 'Offline' : live ? 'Live' : outsideGoldHours(key) ? 'Market closed' : q?.time ? 'No fresh tick' : 'Waiting for ticks';
      const bar=renderer.bars?.at(-1);
      const useBid=q?.time && q.time>=bar?.time && q?.bid>0;
      const last=useBid ? q.bid : bar?.close ?? q?.price;
      const price=Number.isFinite(last) ? last.toFixed(inferMt5Digits(key,q?.digits)) : '';
      const text=live ? '● Live' : '● '+label+(price ? (useBid?' · Last bid ':' · Close ')+price : '');
      if (badge.textContent!==text) {
        badge.textContent=text;
        badge.style.color=live ? '#26a69a':'#d69c35';
      }
      badge.title=key+' · '+(q?.time ? 'Last MT5 tick '+new Date(q.time).toISOString() : 'Waiting for an MT5 quote');
    }
  }
  function scheduleRecovery(ms=2500) {
    clearTimeout(recoveryTimer);
    if (!document.hidden && mt5State.subs.size) recoveryTimer=setTimeout(recover,ms);
  }
  // Only broker-sourced bars can repair a missed minute. Do not create bars
  // from the wall clock. Batch identical pane requests and reject late replies.
  const checkedMinute=new Map();
  async function repairHead(key,epoch) {
    // Defer history reads during a gesture. The event stream and snapshot
    // fallback still deliver new ticks while the viewport is moving.
    if (freshQuote(mt5State.quotes.get(key))) return;
    if (interacting()) {lastRecovery.delete(key);return;}
    const set=mt5State.subs.get(key);
    if(!set) return;
    for(const {seriesKey,tfStr,symbol} of set) {
      if(!seriesKey || tfToMs(tfStr)<60000) continue;
      const minute=Math.floor(Date.now()/60000);
      const prev=mt5State.lastBarBySeries.get(seriesKey);
      if(!prev || checkedMinute.get(seriesKey)===minute) continue;
      checkedMinute.set(seriesKey,minute);
      const res=await callMt5("mt5Bars",{symbol,tf:tfStr,limit:3},6500);
      if(epoch!==mt5State.epoch || !mt5State.status.connected || document.hidden ||
         mt5State.subs.get(key)!==set || mt5State.lastBarBySeries.get(seriesKey)!==prev ||
         freshQuote(mt5State.quotes.get(key))) continue;
      for(const bar of res?.bars || []) {
        const current=mt5State.lastBarBySeries.get(seriesKey);
        if(!Number.isFinite(bar.time) || !Number.isFinite(bar.close) || bar.time>Date.now()+5000 ||
           bar.time<current.time || (bar.time===current.time && !(bar.volume>current.volume))) continue;
        mt5State.lastBarBySeries.set(seriesKey,bar);
        for (const h of set) if(h.seriesKey===seriesKey) {
          try { h.acceptBar({...bar}); } catch {}
        }
      }
    }
  }
  async function recover() {
    if (inRecovery || document.hidden) return;
    inRecovery=true;
    const epoch=mt5State.epoch, now=Date.now();
    try {
      showFeed();
      const wanted=[...mt5State.subs.keys()].filter(key=>{
        const q=mt5State.quotes.get(key);
        return !freshQuote(q) && now-(lastRecovery.get(key)||0)>(q?.time ? 30000:5000);
      }).slice(0,24);
      if (!wanted.length || !mt5State.status.connected) return;
      for (const key of wanted) lastRecovery.set(key,now);
      const res=await callMt5("mt5Quotes",{symbols:wanted.map(k=>mt5State.symMap.get(k)?.ticker || k)},5000);
      if(epoch!==mt5State.epoch || !mt5State.status.connected) return;
      for (const q of res?.quotes || []) {
        const key=q.symbol.toUpperCase(), prev=mt5State.quotes.get(key);
        if (!q.time || q.time<=(prev?.time || 0) || !mt5State.subs.has(key)) continue;
        if(freshQuote(q)) window.__ncMt5PushTicks([q]);
        else mt5State.quotes.set(key,q);
      }
      showFeed();
      await Promise.allSettled(wanted.map(key=>repairHead(key,epoch)));
    } finally {inRecovery=false;scheduleRecovery();}
  }
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden) {
      for(const [key,time] of lastRecovery)if(Date.now()-time>5000)lastRecovery.delete(key);
    }
    scheduleRecovery(100);
  });

  function stripSuffix(ticker) {
    return String(ticker || "")
      .toUpperCase()
      .replace(/_CFD\.[A-Z0-9]+$/i, "")
      .replace(/\.(SML|PRO|RAW|ECN|STD|CENT|M|C)$/i, "");
  }

  function resolveMt5Session(ticker, hintedType) {
    const clean = stripSuffix(ticker);
    const kind = String(hintedType || "").toLowerCase();
    if (kind === "crypto" || /^(BTC|ETH|SOL|XRP|BNB|ADA|DOGE|AVAX|DOT|LINK|LTC|BCH|UNI|ATOM|AAVE|MATIC|ARBI|INJ|PYTH|RNDR)/.test(clean)) {
      return { type: "crypto", timezone: "Etc/UTC", session: "24x7" };
    }
    if (kind === "stock" || /_CFD\./i.test(String(ticker || ""))) {
      return { type: "stock", timezone: "America/New_York", session: "0930-1600" };
    }
    if (kind === "commodity" || kind === "index" || /XAU|XAG|GOLD|SILVER|COPPER|OIL|GAS|CORN|WHEAT|SUGAR|SOY|US30|US500|US100|US2000|NAS|SPX|DE40|DE30|UK100|JP225|HK50|CN50|CHINAH|AU200|CH20|ES35|EU50|FR40|NL25|SG30/.test(clean)) {
      const isIdx = kind === "index" || /US30|US500|US100|US2000|NAS|SPX|DE40|DE30|UK100|JP225|HK50|CN50|CHINAH|AU200|CH20|ES35|EU50|FR40|NL25|SG30/.test(clean);
      return { type: isIdx ? "index" : "commodity", timezone: "America/New_York", session: "1800-1700" };
    }
    return { type: "forex", timezone: "America/New_York", session: "1700-1700" };
  }

  function inferMt5Digits(ticker, metaDigits) {
    if (Number.isFinite(Number(metaDigits))) return Math.max(0, Math.min(8, Number(metaDigits)));
    const k = stripSuffix(ticker);
    if (/JPY/.test(k)) return 3;
    if (/XAU|XAG|BTC|ETH|US30|US500|US100|DE40|UK100|JP225|HK50|_CFD/.test(String(ticker || "").toUpperCase())) return 2;
    return 5;
  }

  function tfToMs(raw) {
    const original=String(raw || "15").trim();
    if (/^\d+m$/.test(original)) return parseInt(original,10)*60000;
    const s = original.toUpperCase();
    if (/^\d+H$/.test(s)) return parseInt(s,10)*3600000;
    if (/^\d+D$/.test(s)) return parseInt(s,10)*86400000;
    if (s === "D" || s === "1D" || s === "1440") return 86400000;
    if (s === "W" || s === "1W" || s === "10080") return 604800000;
    if (s === "M" || s === "1MO" || s === "MN1" || s === "43200") return 2592000000;
    if (/^\d+S$/.test(s)) return Math.max(1, parseInt(s, 10)) * 1000;
    if (/^\d+W$/.test(s)) return Math.max(1, parseInt(s, 10)) * 604800000;
    if (/^\d+M$/.test(s)) return Math.max(1, parseInt(s, 10)) * 2592000000;
    const mins = parseInt(s, 10);
    return (Number.isFinite(mins) && mins > 0 ? mins : 15) * 60000;
  }

  function mt5TickBucket(utcMs, tf) {
    const step = tfToMs(tf);
    const offset = (Number(mt5State.status.serverOffsetSec) || 0) * 1000;
    const shifted = utcMs + offset;
    if (/^\d*M$/.test(tf)) {
      const date = new Date(shifted);
      const months = date.getUTCFullYear() * 12 + date.getUTCMonth();
      const start = months - months % (parseInt(tf, 10) || 1);
      return Date.UTC(Math.floor(start / 12), start % 12, 1) - offset;
    }
    const anchor = tf.endsWith("W") ? 4 * 86400000 : 0;
    return Math.floor((shifted - anchor) / step) * step + anchor - offset;
  }

  async function fetchMt5Symbols(forceRefresh) {
    if (!forceRefresh && Date.now() - mt5State.symbolsLoadedAt < 10000) {
      return mt5State.symbols;
    }
    if (mt5State.inflightSymbols) return mt5State.inflightSymbols;
    const epoch = mt5State.epoch;
    mt5State.inflightSymbols = callMt5("mt5Symbols", { refresh: Boolean(forceRefresh) }, 9000)
      .then(function(res) {
        mt5State.inflightSymbols = null;
        if (epoch !== mt5State.epoch) return fetchMt5Symbols(false);
        if (res && Array.isArray(res.symbols)) {
          mt5State.symbols = res.symbols;
          mt5State.symbolsLoadedAt = Date.now();
          mt5State.symMap.clear();
          for (const s of res.symbols) {
            const up = String(s.ticker || "").toUpperCase();
            if (!up) continue;
            mt5State.symMap.set(up, s);
            if (s.lastClose != null && Number(s.lastClose) > 0 && !mt5State.quotes.has(up)) {
              mt5State.quotes.set(up, { symbol: s.ticker, price: Number(s.lastClose), digits: s.digits });
            }
          }
          if (res.server || res.login) {
            mt5State.status = Object.assign({}, mt5State.status, {
              connected: Boolean(res.connected),
              server: res.server || mt5State.status.server,
              login: res.login || mt5State.status.login,
              company: res.company || mt5State.status.company,
              symbolCount: res.symbols.length || mt5State.status.symbolCount,
            });
          }
          syncMt5IntoWatchlist();
          if (res.symbols.length) refreshWorkspaceMt5Descriptors();
          renderMt5Ui();
        }
        return mt5State.symbols;
      })
      .catch(function() {
        mt5State.inflightSymbols = null;
        return mt5State.symbols;
      });
    return mt5State.inflightSymbols;
  }

  function buildMt5Provider() {
    return {
      info: function() {
        return {
          name: "MetaTrader 5 (Live Broker)",
          supportedTimeframes: ["1", "2", "3", "5", "15", "30", "60", "120", "240", "D", "W", "M"],
        };
      },
      listSymbols: async function() {
        const list = await fetchMt5Symbols(false);
        return list.map(function(s) {
          return {
            ticker: s.ticker,
            description: s.description || (s.ticker + " · MT5"),
            type: s.type || "forex",
            digits: inferMt5Digits(s.ticker, s.digits),
          };
        });
      },
      getSymbolInfo: async function(ticker) {
        if (!mt5State.symMap.size) await fetchMt5Symbols(false);
        const key = String(ticker || "").toUpperCase();
        const meta = mt5State.symMap.get(key);
        const digits = inferMt5Digits(key, meta && meta.digits);
        const mintick = Number((Math.pow(10, -digits)).toFixed(digits));
        const sess = resolveMt5Session(key, meta && meta.type);
        const srvTag = mt5State.status.server ? (" · " + mt5State.status.server) : " · MT5";
        return {
          ticker: (meta && meta.ticker) || String(ticker || ""),
          description: (meta && meta.description) || (ticker + srvTag),
          type: sess.type,
          timezone: sess.timezone,
          session: sess.session,
          volume: true,
          mintick: mintick,
          decimals: digits,
        };
      },
      getCalendar: async function(ticker, opts) {
        const o = opts || {};
        const from = Number.isFinite(o.from) ? o.from : Date.now() - 4 * 86400000;
        const to = Number.isFinite(o.to) ? o.to : Date.now() + 10 * 86400000;
        return [[from, to]];
      },
      async getBarsProgressive(ticker, timeframe, range, onBatch, options) {
        const epoch = mt5State.epoch;
        const requested = range.limit || 350;
        if (requested <= 600) return this.getBars(ticker, timeframe, range);
        const newest = await this.getBars(ticker, timeframe, { limit: 350 });
        if (!newest.length || options?.signal?.aborted) return newest;
        onBatch(newest);
        // The renderer can append ticks to a preview while the IPC request is in flight.
        // Include those updates in each later paint, including new candle boundaries.
        let all = newest;
        while (all.length < requested && !options?.signal?.aborted) {
          const to = all[0].time - 1;
          const limit = Math.min(2500, requested - all.length);
          const older = await this.getBars(ticker, timeframe, { limit, to });
          if (epoch !== mt5State.epoch) return [];
          if (!older.length || older.at(-1).time > to) break;
          all = older.concat(all);
          if (all.length < requested && !options?.signal?.aborted) onBatch(all);
          if (older.length < limit) break;
        }
        return all;
      },
      getBars: async function(ticker, timeframe, opts) {
        const o = opts || {};
        const key = String(ticker || "").toUpperCase();
        const epoch = mt5State.epoch;
        const sk = key + ":" + String(timeframe || "15");
        const priorTick = mt5State.lastTick.get(sk);
        const res = await callMt5("mt5Bars", {
          symbol: mt5State.symMap.get(key)?.ticker || String(ticker || ""),
          tf: String(timeframe || "15"),
          limit: Number(o.limit || 350),
          from: o.from != null ? Number(o.from) : null,
          to: o.to != null ? Number(o.to) : null,
        }, 25000);
        if (epoch !== mt5State.epoch || !Array.isArray(res?.bars)) return [];
        const bars = res.bars;
        if (bars.length && o.to == null) {
          const last = bars.at(-1);
          const prev = mt5State.lastBarBySeries.get(sk);
          if (prev && last.time === prev.time && priorTick !== mt5State.lastTick.get(sk)) {
            bars[bars.length - 1] = { ...last, close: prev.close, high: Math.max(last.high, prev.high),
              low: Math.min(last.low, prev.low), volume: Math.max(last.volume, prev.volume) };
          }
          if (!prev || last.time >= prev.time) mt5State.lastBarBySeries.set(sk, bars.at(-1));
        }
        return bars;
      },
      subscribe: function(ticker, timeframe, onBar) {
        const key = String(ticker || "").toUpperCase();
        const tfStr = String(timeframe || "15").trim();
        const seriesKey = key + ":" + tfStr;
        const symbol = mt5State.symMap.get(key)?.ticker || String(ticker || "");
        if (!mt5State.subs.has(key)) void watchSymbols([symbol]);
        const handler = function(tick) {
          const time = Number(tick.time);
          const price = Number(tick.price);
          if (!Number.isFinite(time) || !Number.isFinite(price) || price <= 0) return;
          const previous = mt5State.lastBarBySeries.get(seriesKey);
          const bucket = mt5TickBucket(time, tfStr);
          if (previous && previous.time > bucket) return;
          let bar = previous;
          // Multiple charts may subscribe to one series. Count a tick once.
          if (mt5State.lastTick.get(seriesKey) !== tick) {
            bar = previous && previous.time === bucket
              ? { ...previous, high: Math.max(previous.high, price), low: Math.min(previous.low, price),
                  close: price, volume: (previous.volume || 0) + 1 }
              : { time: bucket, open: price, high: price, low: price, close: price, volume: 1 };
            mt5State.lastTick.set(seriesKey, tick);
            mt5State.lastBarBySeries.set(seriesKey, bar);
          }
          onBar(bar);
        };
        Object.assign(handler,{seriesKey,tfStr,symbol,acceptBar:onBar});
        let set = mt5State.subs.get(key);
        if (!set) {
          set = new Set();
          mt5State.subs.set(key, set);
        }
        set.add(handler);
        scheduleRecovery(100);
        setTimeout(tradeControls,50);
        // A tick may have arrived while history was in flight, before subscribe.
        const latest=mt5State.quotes.get(key);
        if (freshQuote(latest)) Promise.resolve().then(()=>{
          if(set.has(handler) && mt5State.quotes.get(key)===latest &&
             mt5State.lastTick.get(seriesKey)!==latest) handler(latest);
        });
        return function() {
          set.delete(handler);
          if (!set.size) {
            mt5State.subs.delete(key);
            lastRecovery.delete(key);
            setTimeout(showFeed,60);
            if (!mt5State.subs.size) clearTimeout(recoveryTimer);
          }
        };
      },
    };
  }

  const mt5Provider = buildMt5Provider();

  function registerMt5OnWorkspace(ws) {
    if (!ws || !ws.feed || typeof ws.feed.registerProvider !== "function") return;
    try {
      if (!ws.__ncMt5Registered) {
        ws.__ncMt5Registered = true;
        void ws.feed.registerProvider("mt5", mt5Provider);
      }
    } catch (e) {}
  }

  function refreshWorkspaceMt5Descriptors() {
    const ws = window.__ncActiveWorkspace;
    if (!ws || ws.destroyed || !ws.feed || typeof ws.feed.registerProvider !== "function") return;
    try {
      void ws.feed.registerProvider("mt5", mt5Provider);
    } catch (e) {}
  }

  function buildMt5CatalogRows() {
    const srv = mt5State.status.server || "MT5";
    return mt5State.symbols.map(function(s) {
      const up = String(s.ticker || "").toUpperCase();
      const q = mt5State.quotes.get(up);
      return {
        symbol: "MT5:" + s.ticker,
        name: (s.description || s.ticker) + " · " + srv,
        tag: "MT5",
        feed: "mt5",
        type: s.type || "forex",
        lastClose: q ? q.price : (s.lastClose != null ? s.lastClose : null),
      };
    });
  }

  function syncMt5IntoWatchlist() {
    const ctrl = window.__ncWatchlistCtrl;
    if (!ctrl) return;
    try {
      const mt5Rows = buildMt5CatalogRows();
      const existing = Array.isArray(ctrl.csvItems) ? ctrl.csvItems : [];
      const others = existing.filter(function(it) {
        return String(it.feed || "").toLowerCase() !== "mt5" && !/^MT5:/i.test(String(it.symbol || ""));
      });
      ctrl.csvItems = mt5Rows.length ? mt5Rows.concat(others) : others;
      for (const q of mt5State.quotes.values()) {
        const symKey = "MT5:" + String(q.symbol || "").toUpperCase();
        const prev = ctrl.quotes && ctrl.quotes.get ? ctrl.quotes.get(symKey) : null;
        if (ctrl.quotes && ctrl.quotes.set) {
          ctrl.quotes.set(symKey, {
            price: q.price,
            changePct: prev ? prev.changePct : null,
            sessionClose: prev ? prev.sessionClose : null,
          });
        }
      }
      ctrl.emit && ctrl.emit();
    } catch (e) {}
  }

  async function refreshMt5WatchlistQuotes(ctrl) {
    if (!ctrl || !ctrl.state || !Array.isArray(ctrl.state.sections)) return;
    const syms = [];
    for (const sec of ctrl.state.sections) {
      for (const it of (sec.items || [])) {
        const raw = String(it.symbol || "");
        if (/^MT5:/i.test(raw)) syms.push(raw.slice(4));
      }
    }
    if (!syms.length || !mt5State.status.connected || document.hidden) return;
    const unique = [...new Set(syms.map(s => mt5State.symMap.get(s.toUpperCase())?.ticker || s))];
    const quotes = [];
    for (let i = 0; i < unique.length; i += 24) {
      const res = await callMt5("mt5Quotes", { symbols: unique.slice(i,i+24) }, 5000);
      if (Array.isArray(res?.quotes)) quotes.push(...res.quotes);
    }
    if (!quotes.length) return;
    for (const q of quotes) {
      const up = String(q.symbol || "").toUpperCase();
      if (!up || !Number.isFinite(Number(q.price))) continue;
      if(freshQuote(q) && mt5State.subs.has(up)) window.__ncMt5PushTicks([q]);
      else if(q.time>(mt5State.quotes.get(up)?.time || 0)) mt5State.quotes.set(up, q);
      if (ctrl.quotes && ctrl.quotes.set) {
        const prev = ctrl.quotes.get("MT5:" + up);
        ctrl.quotes.set("MT5:" + up, {
          price: Number(q.price),
          changePct: prev ? prev.changePct : null,
          sessionClose: prev ? prev.sessionClose : null,
        });
      }
    }
    ctrl.emit && ctrl.emit();
  }

  function patchWatchlistCtrl(ctrl) {
    if (!ctrl || ctrl.__ncMt5Patched) return;
    ctrl.__ncMt5Patched = true;
    if (typeof ctrl.renderList === "function") {
      const origRender = ctrl.renderList.bind(ctrl);
      ctrl.renderList = async function() {
        const out = await origRender();
        syncMt5IntoWatchlist();
        return out;
      };
    }
    if (typeof ctrl.refreshQuotes === "function") {
      const origRefresh = ctrl.refreshQuotes.bind(ctrl);
      ctrl.refreshQuotes = async function() {
        await Promise.allSettled([origRefresh(), refreshMt5WatchlistQuotes(ctrl)]);
      };
    }
    syncMt5IntoWatchlist();
  }

  // Synchronously intercept __ncActiveWorkspace and __ncWatchlistCtrl on assignment
  try {
    let _wsVal = window.__ncActiveWorkspace;
    if (_wsVal) registerMt5OnWorkspace(_wsVal);
    Object.defineProperty(window, "__ncActiveWorkspace", {
      configurable: true,
      enumerable: true,
      get: function() { return _wsVal; },
      set: function(next) {
        _wsVal = next;
        registerMt5OnWorkspace(next);
      }
    });
  } catch (e) {}

  try {
    let _wlVal = window.__ncWatchlistCtrl;
    if (_wlVal) patchWatchlistCtrl(_wlVal);
    Object.defineProperty(window, "__ncWatchlistCtrl", {
      configurable: true,
      enumerable: true,
      get: function() { return _wlVal; },
      set: function(next) {
        _wlVal = next;
        patchWatchlistCtrl(next);
      }
    });
  } catch (e) {}

  window.__ncMt5PushTicks = function(ticks) {
    if (!Array.isArray(ticks) || !ticks.length) return;
    const ctrl = window.__ncWatchlistCtrl;
    let touchedWatchlist = false;
    for (const tick of ticks) {
      const symUp = String(tick.symbol || "").toUpperCase();
      const price = Number(tick.price);
      if (!symUp || !Number.isFinite(price)) continue;
      const prior=mt5State.quotes.get(symUp);
      if(!Number.isFinite(tick.time) || tick.time<=0 || tick.time>Date.now()+5000 ||
         (prior?.time && (prior.time>tick.time ||
          (prior.time===tick.time && prior.price===price && prior.ask===tick.ask))))continue;
      mt5State.quotes.set(symUp, tick);
      if (!freshQuote(prior) && freshQuote(tick) && mt5State.subs.has(symUp)) requestAnimationFrame(showFeed);
      const handlers = mt5State.subs.get(symUp);
      if (handlers && handlers.size) {
        for (const fn of handlers) {
          try { fn(tick); } catch (e) {}
        }
      }
      if (ctrl && ctrl.quotes && ctrl.quotes.set) {
        const wKey = "MT5:" + symUp;
        const prev = ctrl.quotes.get(wKey);
        ctrl.quotes.set(wKey, {
          price: price,
          changePct: prev ? prev.changePct : null,
          sessionClose: prev ? prev.sessionClose : null,
        });
        touchedWatchlist = true;
      }
    }
    if (!document.hidden && touchedWatchlist && ctrl && ctrl.visible && typeof ctrl.scheduleStreamEmit === "function") {
      ctrl.scheduleStreamEmit();
    }
  };

  window.__ncMt5UpdateStatus = function(nextStatus) {
    if (!nextStatus || typeof nextStatus !== "object") return;
    const wasConnected = Boolean(mt5State.status.connected);
    const nowConnected = Boolean(nextStatus.connected);
    const prev = mt5State.status;
    const changed = !!prev.server && !!nextStatus.server && (prev.server !== nextStatus.server ||
      prev.login !== nextStatus.login || (prev.serverOffsetSec != null && prev.serverOffsetSec !== nextStatus.serverOffsetSec));
    if (changed) {
      mt5State.epoch++;
      // Vela shares history across workspaces. Drop only the old broker series.
      const feed = window.__ncActiveWorkspace?.feed;
      const store = feed?.cache?.store;
      for (const key of store?.series?.keys?.() || []) {
        if (/^mt5\|/i.test(key)) {
          store.series.delete(key);
          store.coveredFrom?.delete(key);
        }
      }
      for (const key of feed?.symInfoCache?.keys?.() || []) {
        if (/^mt5\|/i.test(key)) feed.symInfoCache.delete(key);
      }
      mt5State.lastBarBySeries.clear();
      mt5State.lastTick.clear();
      mt5State.quotes.clear();
      checkedMinute.clear();
      lastRecovery.clear();
      mt5State.symbols = [];
      mt5State.symMap.clear();
      mt5State.symbolsLoadedAt = 0;
    }
    mt5State.status = Object.assign({}, prev, nextStatus);
    if(nowConnected && (!wasConnected || changed)) {
      watchedAt.clear();
      lastRecovery.clear();
      scheduleRecovery(100);
      resumeCharts();
    }
    showFeed();
    if (nowConnected && (changed || !wasConnected || !mt5State.symbols.length ||
          nextStatus.symbolCount !== prev.symbolCount)) {
      mt5State.symbolsLoadedAt = 0;
      void fetchMt5Symbols(false).then(() => {
        const ws = window.__ncActiveWorkspace;
        for (const cell of ws?.cells?.() || []) {
          const chart = cell.chart;
          if (!/^MT5:/i.test(chart?.market?.symbol) || chart.replay?.state?.active ||
              chart.orchestrator?.switchingMarket) continue;
          if (changed || !chart.orchestrator?.rawBars?.length) {
            void chart.setMarket({ force: true });
          } else if (!wasConnected) {
            const o = chart.orchestrator;
            if (!o.healing && o.canHeal?.()) void o.healGap(o.rawBars.at(-1).time);
          }
        }
      });
    }
    renderMt5Ui();
  };

  function setReactInputValue(input, val) {
    if (!input) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (setter) setter.call(input, val);
    else input.value = val;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  window.__ncMt5OpenSearch = function(filterText) {
    const q = filterText != null ? String(filterText) : "MT5:";
    if (mt5State.symbols.length) syncMt5IntoWatchlist();
    window.dispatchEvent(new CustomEvent("noobchart:open-symbol-search", {
      detail: { mode: "chart", initialQuery: q }
    }));
  };

  window.__ncMt5Connect = async function(opts) {
    const o = opts || {};
    if (mt5State.connecting) return;
    mt5State.connecting = true;
    renderMt5Ui();
    try {
      const res = await callMt5("mt5Connect", {}, 35000);
      if (res && res.ok) {
        window.__ncMt5UpdateStatus({ ...res.status, connected: true });
        await fetchMt5Symbols(false);
        if (o.openSearch) window.__ncMt5OpenSearch("MT5:");
      } else {
        if (res && res.status) mt5State.status = Object.assign({}, mt5State.status, res.status);
        alert((res && res.error) || "Could not connect to MetaTrader 5. Please make sure MetaTrader 5.app is installed and logged in.");
      }
    } finally {
      mt5State.connecting = false;
      renderMt5Ui();
    }
  };

  window.__ncMt5ConnectAndOpenSearch = function() {
    return window.__ncMt5Connect({ openSearch: true });
  };

  window.__ncMt5RefreshSymbols = function() {
    return fetchMt5Symbols(true);
  };

  window.__ncMt5AddSelectedToWatchlist = function() {
    const ctrl = window.__ncWatchlistCtrl;
    if (!ctrl || !mt5State.symbols.length) return;
    let targets = mt5State.symbols.filter(function(s) { return Boolean(s.selected); });
    if (!targets.length) {
      targets = mt5State.symbols.filter(function(s) {
        return /^(XAUUSD|EURUSD|GBPUSD|USDJPY|BTCUSD|ETHUSD|US500|US100|US30)/i.test(s.ticker);
      });
    }
    if (!targets.length) targets = mt5State.symbols.slice(0, 12);
    const itemsToAdd = targets.slice(0, 25).map(function(s) { return "MT5:" + s.ticker; });
    const hasMt5Sec = ctrl.state.sections.find(function(s) { return s.id === "mt5_pairs"; });
    let secId = hasMt5Sec ? hasMt5Sec.id : null;
    if (!secId && typeof ctrl.addSection === "function") {
      secId = ctrl.addSection("MetaTrader 5 (" + (mt5State.status.server || "Live") + ")");
    }
    for (let i = itemsToAdd.length - 1; i >= 0; i--) {
      ctrl.addSymbol(itemsToAdd[i], secId, { loadOnChart: i === 0 });
    }
    mt5State.popoverOpen = false;
    renderMt5Ui();
  };

  function ensureMt5Styles() {
    if (document.getElementById("nc-mt5-mac-style")) return;
    const st = document.createElement("style");
    st.id = "nc-mt5-mac-style";
    st.textContent = `
      .nc-mt5-wrap { position: relative; display: inline-flex; align-items: center; margin-right: 4px; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; }
      .nc-mt5-pill { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 9px; border-radius: 6px; border: 1px solid var(--c-border, rgba(148,163,184,0.28)); background: transparent; color: var(--c-text, currentColor); font-size: 11px; font-weight: 600; cursor: pointer; white-space: nowrap; transition: background 0.12s ease, border-color 0.12s ease; }
      .nc-mt5-pill:hover { background: var(--c-surface-2, rgba(148,163,184,0.14)); }
      .nc-mt5-pill.is-idle { color: #d69c35; border-color: rgba(214,156,53,.35); }
      .nc-mt5-pill.is-live { border-color: rgba(16,185,129,0.45); background: rgba(16,185,129,0.10); color: #10b981; }
      .nc-mt5-dot { width: 6px; height: 6px; border-radius: 999px; background: currentColor; opacity: 0.45; }
      .nc-mt5-pill.is-live .nc-mt5-dot { opacity: 1; background: #10b981; }
      .nc-mt5-pop { position: absolute; top: calc(100% + 6px); right: 0; width: 296px; border-radius: 12px; border: 1px solid var(--c-border, rgba(148,163,184,0.24)); background: var(--c-surface, #111318); color: var(--c-text, #f8fafc); box-shadow: 0 18px 42px rgba(0,0,0,0.42); padding: 12px; z-index: 2147483200; }
      .nc-mt5-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .nc-mt5-meta { margin-top: 8px; padding: 8px 10px; border-radius: 8px; background: var(--c-surface-2, rgba(148,163,184,0.08)); font-size: 11px; line-height: 1.5; }
      .nc-mt5-btn { width: 100%; height: 30px; margin-top: 8px; border-radius: 7px; border: 1px solid var(--c-border, rgba(148,163,184,0.25)); background: transparent; color: var(--c-text, inherit); font-size: 11.5px; font-weight: 600; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; }
      .nc-mt5-btn:hover { background: var(--c-surface-2, rgba(148,163,184,0.14)); }
      .nc-mt5-btn.primary { background: #10b981; border-color: #10b981; color: #052e16; }
      .nc-mt5-btn.primary:hover { filter: brightness(1.06); }
      .nc-mt5-search-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 20px; border-bottom: 1px solid var(--border, rgba(148,163,184,0.18)); background: rgba(16,185,129,0.06); font-size: 11.5px; }
      .nc-mt5-search-btn { border-radius: 999px; border: 1px solid rgba(16,185,129,0.45); background: rgba(16,185,129,0.14); color: #10b981; padding: 3px 10px; font-size: 11px; font-weight: 600; cursor: pointer; }
      .nc-mt5-search-btn:hover { background: rgba(16,185,129,0.24); }
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  function renderMt5Ui() {
    if (!document.body) return;
    tradeControls();
    ensureMt5Styles();
    const rightBar = document.querySelector(".vela-topbar-right");
    if (rightBar) {
      let wrap = rightBar.querySelector("[data-nc-mt5-wrap]");
      if (!wrap) {
        wrap = document.createElement("div");
        wrap.dataset.ncMt5Wrap = "1";
        wrap.className = "nc-mt5-wrap";
        rightBar.prepend(wrap);
      }
      const s = mt5State.status;
      const cnt = mt5State.symbols.length || s.symbolCount || 0;
      const active=window.__ncActiveWorkspace?.active?.chart?.market?.symbol || "";
      const focus=/^MT5:/i.test(active) ? active.slice(4).toUpperCase() : "";
      const fresh = s.connected && (focus ? freshQuote(mt5State.quotes.get(focus)) : s.lastTickAt && Math.abs(Date.now() - s.lastTickAt)<15000);
      const label = mt5State.connecting
        ? "MT5…"
        : (s.connected ? ("MT5" + (cnt ? " · " + cnt : "")) : "MT5");
      wrap.innerHTML = "";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.ncMt5Pill = "1";
      btn.className = "nc-mt5-pill" + (s.connected ? (fresh ? " is-live":" is-idle") : "");
      btn.title = s.connected ? ("MetaTrader 5 Connected: " + (s.server || "") + " (" + cnt + " pairs)") : "Connect MetaTrader 5";
      btn.innerHTML = '<span class="nc-mt5-dot"></span><span></span>';
      btn.querySelector("span:last-child").textContent = label;
      btn.onclick = function(ev) {
        ev.stopPropagation();
        mt5State.popoverOpen = !mt5State.popoverOpen;
        renderMt5Ui();
      };
      wrap.appendChild(btn);

      if (mt5State.popoverOpen) {
        const pop = document.createElement("div");
        pop.className = "nc-mt5-pop";
        pop.onclick = function(e) { e.stopPropagation(); };

        const hdr = document.createElement("div");
        hdr.className = "nc-mt5-row";
        const ttl = document.createElement("span");
        ttl.style.fontSize = "12px";
        ttl.style.fontWeight = "700";
        ttl.textContent = "MetaTrader 5 Bridge";
        const badge = document.createElement("span");
        badge.style.fontSize = "10.5px";
        badge.style.fontWeight = "700";
        badge.style.color = s.connected ? (fresh ? "#10b981":"#d69c35") : "#94a3b8";
        badge.textContent = mt5State.connecting ? "Connecting…" : (s.connected ? (fresh ? "Receiving ticks":"No recent ticks") : "Offline");
        hdr.appendChild(ttl);
        hdr.appendChild(badge);
        pop.appendChild(hdr);

        const meta = document.createElement("div");
        meta.className = "nc-mt5-meta";
        if (s.connected) {
          meta.textContent = (s.server || "MT5 Server") + " · •••" + String(s.login || "").slice(-4) + " · " + cnt + " pairs";
        } else {
          meta.textContent = "Connect your logged-in MetaTrader 5 terminal to stream all broker pairs, history & live quotes directly in NoobChart.";
        }
        if (focus && s.connected) {
          const q=mt5State.quotes.get(focus);
          const line=document.createElement("div");
          line.textContent=focus+" · "+(q?.time ? "Last tick "+new Date(q.time).toLocaleString() : "Waiting for broker quote");
          meta.appendChild(line);
        }
        pop.appendChild(meta);

        const sync = document.createElement("button");
        sync.type = "button";
        sync.className = "nc-mt5-btn primary";
        sync.textContent = "Sync accounts & trade";
        sync.onclick = () => {
          void callMt5("tradePanel",{symbol:activeSymbol()});
          void window.__ncW2SyncNow();
          mt5State.popoverOpen = false;
          renderMt5Ui();
        };
        pop.appendChild(sync);
        const connBtn = document.createElement("button");
        connBtn.type = "button";
        connBtn.className = "nc-mt5-btn";
        connBtn.disabled = mt5State.connecting;
        connBtn.textContent = mt5State.connecting
          ? "Connecting to MetaTrader 5…"
          : (s.connected ? "Refresh All Pairs (" + cnt + ")" : "Connect MetaTrader 5");
        connBtn.onclick = function() {
          if (s.connected) {
            void fetchMt5Symbols(true);
          } else {
            void window.__ncMt5Connect({ openSearch: true });
          }
        };
        pop.appendChild(connBtn);

        if (s.connected && cnt > 0) {
          const browseBtn = document.createElement("button");
          browseBtn.type = "button";
          browseBtn.className = "nc-mt5-btn";
          browseBtn.textContent = "Browse All MT5 Pairs (" + cnt + ")";
          browseBtn.onclick = function() {
            mt5State.popoverOpen = false;
            renderMt5Ui();
            window.__ncMt5OpenSearch("MT5:");
          };
          pop.appendChild(browseBtn);

          const wlBtn = document.createElement("button");
          wlBtn.type = "button";
          wlBtn.className = "nc-mt5-btn";
          wlBtn.textContent = "Add MarketWatch Pairs to Watchlist";
          wlBtn.onclick = function() {
            window.__ncMt5AddSelectedToWatchlist();
          };
          pop.appendChild(wlBtn);
        }
        wrap.appendChild(pop);
      }
    }
    injectMt5SearchBar();
  }

  function injectMt5SearchBar() {
    const dialogs = document.querySelectorAll('[role="dialog"]');
    for (const dlg of dialogs) {
      const titleEl = dlg.querySelector("h2, [data-slot='dialog-title']");
      const titleTxt = titleEl ? (titleEl.textContent || "") : "";
      if (!/Symbol Search|Add Symbol to Watchlist/i.test(titleTxt)) continue;
      const inp = dlg.querySelector("input");
      if (!inp) continue;
      if (dlg.querySelector("[data-nc-mt5-search-bar]")) continue;
      const bar = document.createElement("div");
      bar.dataset.ncMt5SearchBar = "1";
      bar.className = "nc-mt5-search-bar";
      const infoSpan = document.createElement("span");
      const s = mt5State.status;
      const cnt = mt5State.symbols.length || s.symbolCount || 0;
      infoSpan.textContent = s.connected
        ? ("MT5 Live: " + (s.server || "Connected") + " (" + cnt + " pairs)")
        : "MetaTrader 5: Click Connect to load all your MT5 pairs";
      const actBtn = document.createElement("button");
      actBtn.type = "button";
      actBtn.className = "nc-mt5-search-btn";
      actBtn.textContent = s.connected ? ("Show All MT5 (" + cnt + ")") : "Connect MT5";
      actBtn.onclick = function() {
        if (!mt5State.status.connected) {
          void window.__ncMt5Connect({ openSearch: true });
          return;
        }
        syncMt5IntoWatchlist();
        const isMt5Query = /^mt5:/i.test(inp.value || "");
        setReactInputValue(inp, isMt5Query ? "" : "MT5:");
        inp.focus();
      };
      bar.appendChild(infoSpan);
      bar.appendChild(actBtn);
      const inpRow = inp.closest("div.flex.items-center");
      if (inpRow && inpRow.parentElement === dlg) {
        inpRow.after(bar);
      } else {
        dlg.insertBefore(bar, dlg.children[2] || null);
      }
    }
  }

  document.addEventListener("click", function(ev) {
    if (mt5State.popoverOpen && !ev.target.closest("[data-nc-mt5-wrap]")) {
      mt5State.popoverOpen = false;
      renderMt5Ui();
    }
  });

  async function bootMt5Sync() {
    const st = await callMt5("mt5Status", {}, 5000);
    if (st && st.ok) {
      window.__ncMt5UpdateStatus(st);
      return;
    }
    renderMt5Ui();
  }

  window.addEventListener("noobchart:workspace-mounted", function() {
    registerMt5OnWorkspace(window.__ncActiveWorkspace);
    if (window.__ncWatchlistCtrl) patchWatchlistCtrl(window.__ncWatchlistCtrl);
    setTimeout(renderMt5Ui, 60);
  });
  window.addEventListener("noobchart:tabs-changed", function() {
    registerMt5OnWorkspace(window.__ncActiveWorkspace);
    setTimeout(renderMt5Ui, 60);
  });
  window.addEventListener("noobchart:open-symbol-search", function() {
    setTimeout(injectMt5SearchBar, 30);
    setTimeout(injectMt5SearchBar, 150);
  });
  window.addEventListener("noobchart:watchlist-mount", function() {
    if (window.__ncWatchlistCtrl) patchWatchlistCtrl(window.__ncWatchlistCtrl);
  });
  window.addEventListener("DOMContentLoaded", function() {
    renderMt5Ui();
    void bootMt5Sync();
  });
})();
