// Mac-only adapter. WebKit injects this before the hosted workspace mounts.
(() => {
  if (!window.__NC_DESKTOP__ || !location.pathname.startsWith('/chart')) return;
  const attached = new WeakSet();
  const workspaces = new WeakSet();

  // The in-page tab strip rebuilds its workspace. Retain only recent,
  // small histories in Vela's existing store. The forming bar is refetched.
  const tabViews = new Map();
  const owner = {};
  const activeTab = () => window.__ncChartBridge?.getTabsState?.()?.activeTabId;
  function rememberTab(ws) {
    const id = activeTab();
    if (!id || ws.destroyed) return;
    const views = new Map();
    for (const cell of ws.cells()) {
      const c = cell.chart;
      const r = c?.renderer?.renderer || c?.renderer;
      if (!r?.bars?.length || c.replay?.state?.active || c.market.offline) continue;
      views.set(cell.id, { symbol: c.market.symbol, tf: c.market.timeframe, view: { ...r.coords.getViewport() },
        ticker: ws.feed?.resolveSymbol?.(c.market.symbol)?.ticker });
    }
    tabViews.delete(id);
    tabViews.set(id, views);
    while (tabViews.size > 4) tabViews.delete(tabViews.keys().next().value);
    const store = ws.feed?.cache?.store;
    if (store?.retain && store.series instanceof Map) {
      const sizes = new Map();
      for (const [key, bars] of store.series) {
        const ticker = key.split('|')[1];
        sizes.set(ticker, (sizes.get(ticker) || 0) + bars.length);
      }
      const keep = new Set();
      let remaining = 12000;
      for (const tab of [...tabViews.values()].reverse()) {
        for (const { ticker } of tab.values()) {
          const count = sizes.get(ticker);
          if (!count || count > 6000 || count > remaining || keep.has(ticker)) continue;
          keep.add(ticker);
          remaining -= count;
        }
      }
      store.retain(keep, owner);
    }
  }

  function preserveViewport(chart, renderer, initial) {
    const r = renderer;
    if (!r.coords?.getViewport || !r.applyViewport || !r.setBars || !chart.setMarket) return;
    const setMarket = chart.setMarket.bind(chart);
    const setBars = r.setBars.bind(r);
    let pending = initial?.symbol === chart.market.symbol && initial?.tf === chart.market.timeframe
      ? initial : null;
    const cancel = () => { pending = null; };
    const replay = () => chart.replay?.state?.active || chart.__ncReplayHoldView ||
      chart.orchestrator?.replayLoading || chart.orchestrator?.replayCarrying;
    // A manual pan, zoom or reset during progressive loading always wins.
    for (const event of ['wheel', 'pointerdown', 'keydown', 'touchstart']) {
      r.input?.el?.addEventListener(event, cancel, { capture: true, passive: true });
    }
    for (const name of ['resetView', 'panToRealtime']) {
      if (typeof r[name] !== 'function') continue;
      const original = r[name].bind(r);
      r[name] = (...args) => { cancel(); return original(...args); };
    }
    chart.setMarket = next => {
      const old = chart.market;
      if (replay() || next.data || next.visibleRange ||
          (next.timeframe != null && next.timeframe !== old.timeframe)) {
        cancel();
      } else if (next.symbol && next.symbol !== old.symbol) {
        r.__ncFlingCtrl?.stop?.();
        const view = pending?.view ?? (r.bars?.length && r.coords.getViewport());
        if (view && Number.isFinite(view.rightOffset) && view.barSpacing > 0) {
          pending = { symbol: next.symbol, tf: old.timeframe,
            view: { barSpacing: view.barSpacing, rightOffset: view.rightOffset } };
          // Limit a switch after hours of backfill to the depth actually on screen.
          const pitch = view.barSpacing * (r.coords.spacingScale || 1);
          const needed = Math.ceil(r.coords.width / pitch + Math.max(0, -view.rightOffset)) + 64;
          if (next.bars == null && Number.isFinite(needed)) {
            next = { ...next, bars: Math.max(350, needed) };
          }
        }
      }
      return setMarket(next);
    };
    r.setBars = (bars, options) => {
      const result = setBars(bars, options);
      if (!pending || !bars?.length) return result;
      const { symbol, tf, view } = pending;
      if (replay() || chart.market.symbol !== symbol || chart.market.timeframe !== tf) {
        cancel();
        return result;
      }
      // Let Vela establish its default reset anchor and the new instrument's
      // price scale first. Reapply before the scheduled canvas frame.
      r.applyViewport(view);
      r.computeScales?.();
      r.easeScales?.(10000);
      r.__ncNotifyResetSync?.();
      const actual = r.coords.getViewport();
      if (Math.abs(actual.rightOffset - view.rightOffset) < 0.001 &&
          Math.abs(actual.barSpacing - view.barSpacing) < 0.001) cancel();
      return result;
    };
  }

  function scheduleLiveUpdates(chart, r) {
    const o = chart.orchestrator;
    if (!o?.notifySessionsBars || !o.stopLive || !o.startLive || !o.healGap || !o.canHeal) return;
    const notify = o.notifySessionsBars.bind(o);
    const startLive = o.startLive.bind(o);
    const stopLive = o.stopLive.bind(o);
    let frame = 0, timer = 0, hiddenAt = document.hidden ? Date.now() : 0;
    // Keep the orchestrator and price alerts on every tick. Only combine
    // repeated indicator recalculations for the same forming candle.
    let dirty = false;
    const flush = () => {
      frame = 0;
      if (!dirty || document.hidden) return;
      dirty = false;
      notify();
    };
    o.notifySessionsBars = reason => {
      if (reason || o.barCause !== 'tick' || o.replayQueue || o.activeEngineStyle) {
        dirty = false;
        return notify(reason);
      }
      dirty = true;
      if (!frame && !document.hidden) frame = requestAnimationFrame(flush);
    };
    function onVisibility() {
      clearTimeout(timer);
      if (document.hidden) {
        r.__ncFlingCtrl?.stop?.();
        hiddenAt = Date.now();
        cancelAnimationFrame(frame);
        frame = 0;
        return;
      }
      const away = Date.now() - hiddenAt;
      hiddenAt = 0;
      if (dirty && !frame) frame = requestAnimationFrame(flush);
      // Do not block the first interaction on a network gap check. The
      // normal live onBar path still detects and heals actual gaps immediately.
      const generation = o.generation;
      const check = () => {
        if (document.hidden || generation !== o.generation || o.healing ||
            o.replayQueue || o.switchingMarket || !o.live || !o.canHeal()) return;
        if (performance.now() < (r.__ncInteractionUntil || 0)) {
          timer = setTimeout(check, 200);
          return;
        }
        const last = o.rawBars?.at(-1);
        if (!last || Date.now() - o.lastHealAt < 3000) return;
        if (away >= 5000 || Date.now() - last.time >= o.barIntervalMs()) void o.healGap(last.time);
      };
      timer = setTimeout(check, 240);
    }
    function installVisibility() {
      if (!o.onVisible || o.onVisible === onVisibility) return;
      document.removeEventListener('visibilitychange', o.onVisible);
      o.onVisible = onVisibility;
      document.addEventListener('visibilitychange', onVisibility);
    }
    o.stopLive = (...args) => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      frame = 0;
      dirty = false;
      return stopLive(...args);
    };
    o.startLive = (...args) => {
      const result = startLive(...args);
      installVisibility();
      return result;
    };
    installVisibility();
  }

  // During continuous gestures the seven Retina layers are fill-rate bound.
  // Use the renderer's own resize logic so hit tests remain in CSS pixels.
  // Limit the DPR override to the synchronous sizing call, never a whole frame.
  const gestures = new WeakMap();
  for (const name of ['wheel','pointermove','gesturechange']) {
    window.addEventListener(name, event => {
      if (name === 'pointermove' && !(event.buttons & 1)) return;
      for (const node of event.composedPath()) {
        const handler = gestures.get(node);
        if (handler) return handler();
      }
    }, {capture:true, passive:true});
  }
  function gestureResolution(r) {
    const el = r.wrapper;
    if (!el?.addEventListener || !r.dataCanvas || !r.syncSize || !r.plot) return;
    let reduced = false, idle, direct = false, unsupported = false;
    // The common chart has three consecutive 2D passes and no intervening
    // layers. During a gesture, paint them into one surface. Only that frame's
    // first full clear is needed. Keep cursor, drawings and indicators separate.
    const grid=r.backdropRenderer, axes=r.chrome, data=r.backend;
    if (grid?.ctx && axes?.ctx && data?.ctx && r.paintData && r.chromeCanvas && r.backdropCanvas) {
      const paint=r.paintData.bind(r);
      let merged=false;
      const visibility=[r.backdropCanvas.style.visibility,r.chromeCanvas.style.visibility];
      function merge(on) {
        if(merged===on) return;
        merged=on;
        if ('_ncBackdropSig' in grid) grid._ncBackdropSig='';
        if ('_ncChromeInit' in axes) axes._ncChromeInit=false;
        r.backdropCanvas.style.visibility=on?'hidden':visibility[0];
        r.chromeCanvas.style.visibility=on?'hidden':visibility[1];
      }
      r.paintData=(...args)=>{
        const ctx=data.ctx;
        if(!reduced || unsupported || r.coords.dpr!==1 || !ctx || r.extLayers?.length ||
           (r.volumeActive && !r.volumeHidden) || (r.vpvrActive && !r.vpvrHidden) ||
           Object.hasOwn(ctx,'clearRect') || !Object.isExtensible(ctx)) {
          merge(false);
          if(direct) { restore(); return; }
          return paint(...args);
        }
        merge(true);
        const gridCtx=grid.ctx, axisCtx=axes.ctx, clear=ctx.clearRect;
        const gc=grid.canvas, ac=axes.canvas;
        let passes=0;
        ctx.save();
        try {
          // These optimizations normally reuse the last layer's pixels.
          // The shared surface needs a complete pass, even on repeated ranges.
          if ('_ncBackdropSig' in grid) grid._ncBackdropSig='';
          if ('_ncChromeInit' in axes) axes._ncChromeInit=false;
          grid.ctx=axes.ctx=ctx;
          grid.canvas=axes.canvas=ctx.canvas;
          ctx.clearRect=function(x,y,w,h){
            if(x!==0 || y!==0 || w!==ctx.canvas.width || h!==ctx.canvas.height)
              return clear.call(ctx,x,y,w,h);
            if(++passes===1) return clear.call(ctx,x,y,w,h);
            ctx.restore();
            ctx.save();
            ctx.setTransform(1,0,0,1,0,0);
          };
          paint(...args);
        } catch {
          passes=-1;
        } finally {
          ctx.restore();
          grid.canvas=gc; axes.canvas=ac;
          grid.ctx=gridCtx;
          axes.ctx=axisCtx;
          delete ctx.clearRect;
        }
        // A new hosted renderer might no longer use the same pass layout.
        if(passes!==3) {
          unsupported=true;
          merge(false);
          if(direct) { restore(); return; }
          return paint(...args);
        }
      };
    }
    function restore() {
      if (!reduced) return;
      direct = reduced = false;
      if (r.plot.isConnected) r.syncSize();
    }
    function interact() {
      r.__ncInteractionUntil = performance.now() + 400;
      if (!reduced) {
        if (window.devicePixelRatio < 1.5 || r.dataCanvas.width * r.dataCanvas.height < 1500000) return;
        // The inactive layers keep their backing stores. Restrict this path to
        // flat charts without drawings or additional panes.
        if(!unsupported && grid?.ctx && axes?.ctx && data?.ctx && r.cursorCanvas && r.coords?.setSize &&
           r.paintData && r.renderCrosshairLayer && r.chromeCanvas && r.backdropCanvas &&
           !r.extLayers?.length && !r.volumeActive && !r.vpvrActive &&
           !r.userDrawings?.drawings?.length && !r.userDrawings?.activeTool &&
           r.drawingsCanvas?.style.display==='none' && r.coords.dpr===2) {
          direct = reduced = true;
          idle=setTimeout(restore,320);
          for (const c of [r.dataCanvas,r.cursorCanvas]) {
            c.width=Math.round(c.width/2);
            c.height=Math.round(c.height/2);
          }
          r.coords.setSize(r.coords.width,r.coords.height,1);
          r.paintData();
          r.renderCrosshairLayer();
          return;
        }
        const descriptor = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
        if (descriptor && !descriptor.configurable) return;
        try {
          Object.defineProperty(window, 'devicePixelRatio', {value:1, configurable:true});
          reduced = true;
          r.syncSize();
        } finally {
          if (descriptor) Object.defineProperty(window, 'devicePixelRatio', descriptor);
          else delete window.devicePixelRatio;
          idle = setTimeout(restore, 320);
        }
      }
      clearTimeout(idle);
      idle = setTimeout(restore, 320);
    }
    gestures.set(el, interact);
  }

  function attach(cell, initial) {
    const chart = cell?.chart;
    const r = chart?.renderer?.renderer || chart?.renderer;
    if (!r || attached.has(chart)) return;
    attached.add(chart);
    preserveViewport(chart, r, initial);
    scheduleLiveUpdates(chart, r);
    gestureResolution(r);
  }
  function mount() {
    const ws = window.__ncActiveWorkspace;
    if (!ws || ws.destroyed || workspaces.has(ws)) return;
    workspaces.add(ws);
    const previous = tabViews.get(activeTab());
    for (const cell of ws.cells?.() || []) attach(cell, previous?.get(cell.id));
    if (typeof ws.destroy === 'function') {
      const destroy = ws.destroy.bind(ws);
      ws.destroy = (...args) => {
        try { rememberTab(ws); } catch { /* The hosted renderer may change independently. */ }
        return destroy(...args);
      };
    }
    ws.on?.('cell:created', ({ id }) => attach(ws.cell(id)));
    ws.on?.('layout:changed', () => { for (const cell of ws.cells()) attach(cell); });
  }
  window.addEventListener('noobchart:workspace-mounted', mount);
  window.addEventListener('noobchart:tabs-changed', () => {
    const bridge = window.__ncChartBridge;
    const tabs = bridge?.getTabsState?.()?.tabs;
    if (tabs) for (const key of tabViews.keys()) {
      if (!tabs.some(t => t.id === key)) tabViews.delete(key);
    }
    mount();
  });
  // The bridge itself is assigned by the module after the initial mount.
  window.addEventListener('load', () => {
      const bridge = window.__ncChartBridge;
      if (!bridge?.switchTab) return;
      const change = bridge.switchTab.bind(bridge);
      bridge.switchTab = id => {
        const state = bridge.getTabsState();
        const target = state.tabs.find(tab => tab.id === id);
        return !target || state.activeTabId === id ? target : change(id);
      };
  }, { once: true });
})();
