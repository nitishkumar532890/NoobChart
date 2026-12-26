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
  const tierCfg = () => window.__ncDeviceTier?.config || null;
  function rememberTab(ws) {
    const id = activeTab();
    if (!id || ws.destroyed) return;
    const views = new Map();
    for (const cell of ws.cells()) {
      const c = cell.chart;
      const r = c?.renderer?.renderer || c?.renderer;
      if (!r?.bars?.length || c.replay?.state?.active || c.market.offline) continue;
      const pp = r.scene?.panes?.get?.('price');
      const m = pp?.manualScale;
      const manualScale = m && Number.isFinite(m.min) && Number.isFinite(m.max) && m.max > m.min ? { min: m.min, max: m.max } : null;
      views.set(cell.id, { symbol: c.market.symbol, tf: c.market.timeframe, view: { ...r.coords.getViewport() },
        hadManualScale: Boolean(manualScale), manualScale,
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
      let remaining = tierCfg()?.maxRetainBars ?? 12000;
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
    const origReframeKeepZoom = typeof r.reframeKeepZoom === 'function' ? r.reframeKeepZoom.bind(r) : null;
    let loadedMarket=null;
    let pending = initial?.symbol === chart.market.symbol && initial?.tf === chart.market.timeframe
      ? {
          ...initial,
          originSymbol: initial.symbol,
          sameSymbol: true,
          hadManualScale: Boolean(initial.hadManualScale),
          manualScale: initial.manualScale && Number.isFinite(initial.manualScale.min) && Number.isFinite(initial.manualScale.max) && initial.manualScale.max > initial.manualScale.min
            ? { min: initial.manualScale.min, max: initial.manualScale.max } : null,
        } : null;
    const cancel = () => { pending = null; };
    const replay = () => chart.replay?.state?.active || chart.__ncReplayHoldView ||
      chart.orchestrator?.replayLoading || chart.orchestrator?.replayCarrying;
    const validManual = m => m && Number.isFinite(m.min) && Number.isFinite(m.max) && m.max > m.min
      ? { min: m.min, max: m.max } : null;
    const visibleBarsOverlap = (bars, manual) => {
      if (!manual || !Array.isArray(bars) || !bars.length) return false;
      const vp = r.coords?.getViewport?.();
      const pitch = (vp?.barSpacing || 8) * (r.coords?.spacingScale || 1);
      const count = r.coords?.width > 0 && pitch > 0 ? Math.ceil(r.coords.width / pitch) + 4 : 200;
      const endIdx = Math.min(bars.length - 1, Math.max(0, bars.length - 1 + Math.round(vp?.rightOffset || 0)));
      const startIdx = Math.max(0, endIdx - count);
      let lo = Infinity, hi = -Infinity;
      for (let i = startIdx; i <= endIdx; i++) {
        const b = bars[i];
        if (!b || !Number.isFinite(b.low) || !Number.isFinite(b.high)) continue;
        if (b.low < lo) lo = b.low;
        if (b.high > hi) hi = b.high;
      }
      if (!(hi > lo)) return false;
      const mSpan = manual.max - manual.min;
      const bSpan = hi - lo;
      // Re-fit when switching to a vastly different horizon (e.g. 1m -> 1M).
      if (bSpan > mSpan * 12 || mSpan > bSpan * 12) return false;
      return hi >= manual.min && lo <= manual.max;
    };
    const isPhantomWeekendStub = b => {
      if (/^(BINANCE|COINBASE|KRAKEN|HYPERLIQUID):/i.test(chart.market?.symbol || '')) return false;
      if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.open) || !Number.isFinite(b.high) || !Number.isFinite(b.low) || !Number.isFinite(b.close)) return false;
      if (Number(b.volume || 0) > 0) return false;
      if (!(b.high === b.low && b.open === b.close && b.open === b.high)) return false;
      const d = new Date(b.time), dow = d.getUTCDay(), hr = d.getUTCHours(), min = d.getUTCMinutes();
      return (dow === 5 && hr >= 22) || dow === 6 || (dow === 0 && (hr < 21 || (hr === 21 && min < 55)));
    };
    const sanitizeBars = bars => {
      if (!Array.isArray(bars) || !bars.length) return bars;
      // Preserve sparse / non-object mock arrays used by isolated runtime tests.
      if (!bars[0] || typeof bars[0] !== 'object' || !Number.isFinite(bars[0].time)) return bars;
      let dirty = false;
      for (let i = 0; i < bars.length; i++) {
        const b = bars[i];
        if (!b || !Number.isFinite(b.time) || (i > 0 && b.time <= bars[i - 1].time)) { dirty = true; break; }
        if (Number.isFinite(b.open) && Number.isFinite(b.close) &&
            ((Number.isFinite(b.high) && b.high < Math.max(b.open, b.close)) ||
             (Number.isFinite(b.low) && b.low > Math.min(b.open, b.close)))) { dirty = true; break; }
      }
      if (!dirty && !isPhantomWeekendStub(bars[bars.length - 1])) return bars;
      const byTime = new Map();
      for (const b of bars) {
        if (!b || !Number.isFinite(b.time)) continue;
        if (Number.isFinite(b.open) && Number.isFinite(b.close)) {
          const hi = Number.isFinite(b.high) ? Math.max(b.high, b.open, b.close) : Math.max(b.open, b.close);
          const lo = Number.isFinite(b.low) ? Math.min(b.low, b.open, b.close) : Math.min(b.open, b.close);
          byTime.set(b.time, hi === b.high && lo === b.low ? b : { ...b, high: hi, low: lo });
        } else byTime.set(b.time, b);
      }
      const clean = [...byTime.values()].sort((a, b) => a.time - b.time);
      while (clean.length > 1 && isPhantomWeekendStub(clean[clean.length - 1])) clean.pop();
      return clean;
    };
    // A manual pan, zoom or reset during progressive loading always wins.
    // Ignore pure modifier keys (Cmd/Ctrl/Alt/Shift) so shortcuts don't cancel TF-switch restoration.
    const cancelOnEvent = e => {
      if (e?.type === 'keydown' && ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return;
      cancel();
    };
    for (const event of ['wheel', 'pointerdown', 'keydown', 'touchstart']) {
      r.input?.el?.addEventListener(event, cancelOnEvent, { capture: true, passive: true });
    }
    for (const name of ['resetView', 'panToRealtime']) {
      if (typeof r[name] !== 'function') continue;
      const original = r[name].bind(r);
      r[name] = (...args) => { cancel(); return original(...args); };
    }
    if (origReframeKeepZoom) {
      r.reframeKeepZoom = (...args) => {
        // TradingView parity: never jump rightOffset to margins.right or wipe manualScale
        // (which kills Up/Down panning) while switching timeframe or symbol.
        if (pending && !replay()) {
          r.animator?.stop?.();
          r.panVelocity = 0;
          return;
        }
        return origReframeKeepZoom(...args);
      };
    }
    chart.setMarket = next => {
      // Background depth warmup must not cancel a pending user replay seek.
      if (chart.orchestrator?.replayLoading && next.bars != null && Object.keys(next).length === 1) return Promise.resolve();
      const old = chart.market;
      if (replay() || next.data || next.visibleRange) {
        cancel();
      } else {
        const nextSym = next.symbol || old.symbol;
        const nextTf = next.timeframe != null ? next.timeframe : old.timeframe;
        const symChanged = nextSym !== old.symbol;
        const tfChanged = nextTf !== old.timeframe;
        if (symChanged || tfChanged) {
          r.__ncFlingCtrl?.stop?.();
          r.animator?.stop?.();
          r.panVelocity = 0;
          const pp = r.scene?.panes?.get?.('price');
          const currentManual = validManual(pp?.manualScale);
          const view = pending?.view ?? (r.bars?.length && r.coords.getViewport());
          if (view && Number.isFinite(view.rightOffset) && view.barSpacing > 0) {
            const originSymbol = pending?.originSymbol || old.symbol;
            const sameSymbol = originSymbol === nextSym;
            const hadManualScale = pending ? pending.hadManualScale : Boolean(currentManual);
            const manualScale = pending?.manualScale ?? currentManual;
            pending = {
              symbol: nextSym,
              originSymbol,
              tf: nextTf,
              sameSymbol,
              hadManualScale,
              manualScale: sameSymbol ? manualScale : null,
              view: { barSpacing: view.barSpacing, rightOffset: view.rightOffset },
            };
            // Limit a switch after hours of backfill to the depth actually on screen.
            const pitch = view.barSpacing * (r.coords.spacingScale || 1);
            const needed = Math.ceil(r.coords.width / pitch + Math.max(0, -view.rightOffset)) + 64;
            if (next.bars == null && Number.isFinite(needed)) {
              next = { ...next, bars: Math.max(350, Math.min(2400, needed)) };
            }
          }
        }
      }
      return setMarket(next);
    };
    r.setBars = (bars, options) => {
      const prevLen = Array.isArray(r.bars) ? r.bars.length : 0;
      let clean = sanitizeBars(bars);
      const activePending = pending && !replay() &&
        chart.market.symbol === pending.symbol &&
        chart.market.timeframe === pending.tf ? pending : null;
      // Pass preserveView: true so Vela never calls reframeKeepZoom() mid-switch
      // (eliminates the rightOffset->10 flash and keeps manualScale alive).
      if (clean && clean.length && isAltare(chart) && String(chart.market?.timeframe||'') !== 'M') {
        const tfStr = String(chart.market?.timeframe || '');
        const isIntraday = !['D','W','M'].includes(tfStr);
        const ticker = String(chart.market?.symbol || '').slice(5);
        const isCrypto = /^(BTC|ETH|LTC|SOL|XRP|BCH|ADA|DOT|LINK|AVAX|DOGE)/i.test(ticker);
        const filtered = [];
        for (const b of clean) {
          if (b && Number(b.volume || 0) === 0) {
            const dow = new Date(b.time).getUTCDay();
            const rngPct = b.high > 0 ? (b.high - b.low) / b.high : 0;
            if (isIntraday && dow === 6 && (!isCrypto || rngPct > 0.10)) continue;
            const prev = filtered.at(-1);
            if (prev && prev.close > 0) {
              const openJump = Math.abs(b.open - prev.close) / prev.close;
              const closeSnap = Math.abs(b.close - prev.close) / prev.close;
              if ((b.open === b.low || b.open === b.high) && openJump > 0.25 && closeSnap < 0.05) continue;
              if (isIntraday && (b.open === b.low || b.open === b.high) && openJump > 0.20 && closeSnap < 0.03) continue;
              const isFlat = b.open === b.close && b.high === b.low && b.open === b.high;
              if (isFlat && Math.abs(b.close - prev.close) / prev.close > 0.20) continue;
            }
          }
          filtered.push(b);
        }
        clean = filtered;
      }
      const nextOpts = activePending ? { ...(options || {}), preserveView: true } : options;
      // The settle intro redraws every historical candle with interpolated
      // prices while a market is opening. Paint the first snapshot directly.
      if (clean?.length && 'introPlayed' in r) r.introPlayed = true;
      const result = setBars(clean, nextOpts);
      const altare=isAltare(chart)&&!replay();
      const series=chart.market.symbol+'|'+chart.market.timeframe;
      const changed=altare&&loadedMarket!==series;
      if(clean?.length)loadedMarket=series;
      if(altare&&clean?.length)r.syncLiveEase?.(clean.at(-1));
      if (activePending && Array.isArray(clean) && clean.length > 0) {
        const { view, sameSymbol, hadManualScale, manualScale } = activePending;
        // Apply horizontal viewport FIRST, then fit/restore vertical scale (single atomic jump-free pass).
        r.applyViewport(view);
        const pp = r.scene?.panes?.get?.('price');
        if (sameSymbol && manualScale && pp && visibleBarsOverlap(clean, manualScale)) {
          pp.manualScale = { ...manualScale };
          pp.scale = { ...manualScale };
          pp.scaleTarget = { ...manualScale };
          pp.initialized = true;
          r.axisScaleButtons?.reposition?.();
          r.scheduler?.invalidate?.(4);
        } else {
          if (pp) pp.manualScale = null;
          if (!altare) r.liveEaseTime = 0;
          r.computeScales?.();
          r.easeScales?.(10000);
          if (pp?.scaleTarget && Number.isFinite(pp.scaleTarget.min) && Number.isFinite(pp.scaleTarget.max) && pp.scaleTarget.max > pp.scaleTarget.min) {
            pp.scale = { ...pp.scaleTarget };
            pp.initialized = true;
            if (hadManualScale) {
              // Keep free Up/Down vertical dragging live on the new TF or pair.
              pp.manualScale = { ...pp.scaleTarget };
              r.axisScaleButtons?.reposition?.();
            }
          }
        }
        r.__ncNotifyResetSync?.();
        const actual = r.coords.getViewport();
        if (Math.abs(actual.rightOffset - view.rightOffset) < 0.001 &&
            Math.abs(actual.barSpacing - view.barSpacing) < 0.001) cancel();
        return result;
      }
      if (pending && bars?.length && !activePending) {
        cancel();
      }
      if ((prevLen === 0||changed) && Array.isArray(clean) && clean.length > 0 && !replay()) {
        // Snap scale immediately on first open / TF switch so candles never bounce vertically.
        const pp = r.scene?.panes?.get?.('price');
        const keepManual = validManual(pp?.manualScale);
        if(!altare)r.liveEaseTime = 0;
        r.computeScales?.();
        r.easeScales?.(10000);
        if (pp) {
          if (keepManual && visibleBarsOverlap(clean, keepManual)) {
            pp.manualScale = { ...keepManual };
            pp.scale = { ...keepManual };
            pp.scaleTarget = { ...keepManual };
            pp.initialized = true;
          } else if (pp.scaleTarget && Number.isFinite(pp.scaleTarget.min) && Number.isFinite(pp.scaleTarget.max) && pp.scaleTarget.max > pp.scaleTarget.min) {
            pp.scale = { ...pp.scaleTarget };
            pp.initialized = true;
            if (keepManual) {
              pp.manualScale = { ...pp.scaleTarget };
              r.axisScaleButtons?.reposition?.();
            }
          }
        }
      }
      return result;
    };
  }

  function scheduleLiveUpdates(chart, r) {
    const o = chart.orchestrator;
    if (!o?.notifySessionsBars || !o.stopLive || !o.startLive || !o.healGap || !o.canHeal) return;
    const notify = o.notifySessionsBars.bind(o);
    const startLive = o.startLive.bind(o);
    const stopLive = o.stopLive.bind(o);
    let frame = 0, timer = 0, throttleTimer = 0, hiddenAt = document.hidden ? Date.now() : 0;
    // Keep the orchestrator and price alerts on every tick. Only combine
    // repeated indicator recalculations for the same forming candle.
    let dirty = false;
    const flush = () => {
      frame = 0;
      throttleTimer = 0;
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
      if (document.hidden) return;
      const waitMs = tierCfg()?.indicatorFlushMs || 0;
      if (waitMs > 0) {
        if (!throttleTimer && !frame) throttleTimer = setTimeout(flush, waitMs);
      } else if (!frame) {
        frame = requestAnimationFrame(flush);
      }
    };
    function onVisibility() {
      clearTimeout(timer);
      if (document.hidden) {
        r.__ncFlingCtrl?.stop?.();
        hiddenAt = Date.now();
        cancelAnimationFrame(frame);
        clearTimeout(throttleTimer);
        frame = 0;
        throttleTimer = 0;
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
        if (Date.now() - last.time >= o.barIntervalMs()) void o.healGap(last.time);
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
      clearTimeout(throttleTimer);
      frame = 0;
      throttleTimer = 0;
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

  // Keep the native display scale throughout each gesture.
  const TV_FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif";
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
  function parseColorRgb(raw) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    const m3 = s.match(/^#([0-9a-f]{3})$/i);
    if (m3) return { r: parseInt(m3[1][0] + m3[1][0], 16), g: parseInt(m3[1][1] + m3[1][1], 16), b: parseInt(m3[1][2] + m3[1][2], 16) };
    const m6 = s.match(/^#([0-9a-f]{6})/i);
    if (m6) return { r: parseInt(m6[1].slice(0, 2), 16), g: parseInt(m6[1].slice(2, 4), 16), b: parseInt(m6[1].slice(4, 6), 16) };
    const rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (rgb) return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]) };
    return null;
  }
  function luminance(rgb) {
    if (!rgb) return 0.05;
    const c = [rgb.r, rgb.g, rgb.b].map(n => {
      const v = Math.max(0, Math.min(255, n)) / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function contrastOf(a, b) {
    const la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  function sharpenAxisColor(bgRaw, fgRaw) {
    const bg = parseColorRgb(bgRaw);
    if (!bg) return fgRaw;
    const light = luminance(bg) >= 0.24;
    const target = light ? '#131722' : '#f8fafc';
    const minRatio = light ? 7.5 : 8.5;
    const fg = parseColorRgb(fgRaw);
    if (!fg || contrastOf(fg, bg) < minRatio) return target;
    return fgRaw;
  }
  function snapFillText(ctx, r) {
    if (!ctx || ctx.__ncW2TextSnapped || typeof ctx.fillText !== 'function') return;
    ctx.__ncW2TextSnapped = true;
    const origFillText = ctx.fillText.bind(ctx);
    ctx.fillText = (text, x, y, maxWidth) => {
      const dpr = r.coords?.dpr || window.devicePixelRatio || 1;
      const sx = Number.isFinite(x) ? Math.round(x * dpr) / dpr : x;
      const sy = Number.isFinite(y) ? Math.round(y * dpr) / dpr : y;
      return maxWidth === undefined ? origFillText(text, sx, sy) : origFillText(text, sx, sy, maxWidth);
    };
  }
  // A plain pane can paint its grid directly behind the price series. During
  // gestures this saves a second full-size Retina texture upload per frame.
  // Keep the normal layer ordering for highlights, volume and indicator panes.
  function installGridPass(r) {
    const bg=r.backdropRenderer, data=r.backend, ctx=data?.ctx;
    if (!bg?.render || !bg.ctx || !bg.canvas || !bg.drawGrid || !data?.render ||
        !ctx?.canvas || ctx.canvas!==r.dataCanvas || !Object.isExtensible(ctx) ||
        Object.hasOwn(ctx,'clearRect')) return;
    const backdrop=bg.render, render=data.render, clear=ctx.clearRect;
    let deferred;
    bg.render=function(scene,coords,theme,alpha) {
      deferred=null;
      if (performance.now()<r.__ncInteractionUntil && scene.panes?.size===1 &&
          !r.extLayers?.length && !r.volumeActive && !r.vpvrActive && !scene.indicators?.size &&
          !scene.highlights?.length && !scene.sessionHighlightBands?.()?.length && data.ctx===ctx &&
          this.canvas.width===ctx.canvas.width && this.canvas.height===ctx.canvas.height &&
          coords.barCount>0 && typeof this._ncHasBackdrop==='boolean') {
        if (this._ncHasBackdrop) {
          this.ctx.save();
          this.ctx.setTransform(1,0,0,1,0,0);
          this.ctx.clearRect(0,0,this.canvas.width,this.canvas.height);
          this.ctx.restore();
          this._ncHasBackdrop=false;
          this._ncBackdropSig='';
        }
        if (scene.showGrid) deferred={scene,coords,theme,alpha};
        return;
      }
      return backdrop.apply(this,arguments);
    };
    data.render=function(scene,coords,theme) {
      const grid=deferred;
      deferred=null;
      if (!grid || grid.scene!==scene || grid.coords!==coords) return render.apply(this,arguments);
      // The 2D renderer begins each pass by clearing the plot. Insert the
      // grid just after that clear and before any candle, using its own state.
      ctx.clearRect=function(...args) {
        delete ctx.clearRect;
        clear.apply(this,args);
        ctx.save();
        try { bg.drawGrid(ctx,scene,coords,grid.theme,coords.width,grid.alpha); }
        finally { ctx.restore(); }
      };
      try {return render.apply(this,arguments);}
      finally { delete ctx.clearRect; }
    };
  }

  // The cursor canvas is transparent. During wheel/drag the previous crosshair
  // occupies two thin strips plus the axis labels, not the whole Retina plot.
  function installCursorDamage(r) {
    const layer=r.crosshairLayer, ctx=layer?.ctx;
    if (!ctx?.canvas || !layer.render || !Object.isExtensible(ctx) || Object.hasOwn(ctx,'clearRect')) return;
    const render=layer.render;
    let last;
    layer.render=function(scene,coords,theme,separator,external){
      const cursor=scene?.crosshair;
      const dpr=coords.dpr, w=coords.width, h=coords.height;
      const ordinary=cursor && cursor.x>=0 && cursor.y>=0 && cursor.x<=w && cursor.y<=h &&
        !external && separator===null && !scene.crosshairOverride?.shadeRight &&
        (scene.crosshairOverride?.width ?? scene.style.crosshair.width ?? 1)<=4;
      const old=last;
      last=ordinary ? { x:coords.logicalToX(Math.round(coords.xToLogical(cursor.x))),y:cursor.y,w,h,dpr } : null;
      if (!last || !old || !Number.isFinite(old.x) || old.w!==w || old.h!==h || old.dpr!==dpr ||
          performance.now()>=(r.__ncInteractionUntil||0)) return render.apply(this,arguments);
      const clear=ctx.clearRect;
      ctx.clearRect=function(x,y,width,height){
        if(x!==0 || y!==0 || width!==ctx.canvas.width/dpr || height!==ctx.canvas.height/dpr)
          return clear.call(this,x,y,width,height);
        clear.call(this,Math.floor(old.x)-5,0,11,height);
        clear.call(this,0,Math.floor(old.y)-5,width,11);
        clear.call(this,w-4,0,width-w+4,height);
        clear.call(this,0,h-4,width,height-h+4);
      };
      try { return render.apply(this,arguments); }
      finally { delete ctx.clearRect; }
    };
  }

  // While the viewport moves, draw settled objects directly after the axes.
  // These two Retina layers share dimensions and stacking order. A standalone
  // drawing edit or chrome refresh must separate them again before painting.
  function installDrawingPass(r) {
    const u=r.userDrawings, axis=r.chrome, ctx=axis?.ctx;
    if (!u?.painter?.paintAll || !u.ctx || !u.render || !u.deps?.projector ||
        !axis?.render || !ctx?.canvas || ctx.canvas!==r.chromeCanvas || !r.paintData ||
        !r.axisSurface || !u.canvas || u.canvas!==r.drawingsCanvas) return;
    const paint=r.paintData, render=axis.render, original=u.render;
    function overlay(...args) { u.__ncOverlayBlank=false; return original.apply(u,args); }
    let inFrame=false, ready=false, combined=false, sepTimer=0;
    const separateNow=()=>{
      clearTimeout(sepTimer); sepTimer=0;
      if(!combined)return;
      combined=false;
      axis._ncChromeInit=false;
      render.call(axis,r.scene,r.coords,r.theme,r.axisSurface());
      overlay.call(u);
    };
    r.paintData=function(){
      inFrame=true;
      ready=false;
      try { return paint.apply(this,arguments); }
      finally { inFrame=ready=false; }
    };
    axis.render=function(){
      clearTimeout(sepTimer); sepTimer=0;
      const wasCombined=combined;
      if(wasCombined) axis._ncChromeInit=false;
      combined=false;
      const result=render.apply(this,arguments);
      ready=inFrame;
      if(wasCombined && !inFrame) overlay.call(u);
      return result;
    };
    // One input can finish a placement, change selection and echo a synced
    // drawing synchronously. Paint the settled state once before returning.
    let batch=0, dirty=false;
    for(const method of ['pointerDown','pointerUp','syncDrawings']){
      const fn=u[method];
      if(typeof fn!=='function')continue;
      u[method]=function(...args){
        batch++;
        try{return fn.apply(this,args)}
        finally{
          if(!--batch&&dirty){dirty=false;u.render()}
        }
      };
    }
    u.render=function(){
      if(batch&&!inFrame){dirty=true;return}
      dirty=false;
      if(combined){
        clearTimeout(sepTimer); sepTimer=0;
        // Standalone hover, selection or drag. Remove the previous image
        // synchronously so a moving handle never leaves an old copy behind.
        combined=false;
        axis._ncChromeInit=false;
        render.call(axis,r.scene,r.coords,r.theme,r.axisSurface());
      }
      const gesture=ready && performance.now()<r.__ncInteractionUntil;
      ready=false;
      if(!gesture || !u.drawings?.length || u.activeTool || u.externalGhost || u.textEditor ||
         u.measureMode || u.measure?.isActive?.() || u.eraserMode || u.interaction?.isDragging?.() ||
         u.interaction?.isPlacing?.() || u.interaction?.marqueeRect?.() || u.interaction?.snapMarker?.() ||
         u.canvas.width!==ctx.canvas.width || u.canvas.height!==ctx.canvas.height ||
         axis.ctx!==ctx || u.canvas.style.display==='none' || u.canvas.style.visibility==='hidden' ||
         !r.bars?.length || !u.onScreen) return overlay.apply(this,arguments);
      const shown=u.onScreen();
      if(!shown.length) return overlay.apply(this,arguments);
      if(!u.__ncOverlayBlank){
        const c=u.ctx;
        c.save();
        c.setTransform(1,0,0,1,0,0);
        c.clearRect(0,0,u.canvas.width,u.canvas.height);
        c.restore();
        u.__ncOverlayBlank=true;
      }
      const p=u.painter;
      ctx.save();
      try {
        ctx.setTransform(r.coords.dpr,0,0,r.coords.dpr,0,0);
        ctx.direction='ltr';
        ctx.globalAlpha=1;
        ctx.setLineDash([]);
        ctx.lineWidth=1;
        ctx.textAlign='start';
        ctx.textBaseline='alphabetic';
        p.seriesLook=u.deps.seriesLook();
        p.i18n=u.i18n();
        p.paintAll(ctx,shown,u.deps.projector(),u.deps.theme(),{
          selected:u.selectedIds, hovered:u.hoveredId, dragged:null, mutedLabel:null
        });
        combined=true;
        // Separate layers quietly once the gesture settles so the very first hover/draw
        // click never pays a synchronous Retina axis redraw stall.
        clearTimeout(sepTimer);
        sepTimer=setTimeout(separateNow,240);
      } finally { ctx.restore(); }
    };
  }

  function keepRetinaSharpness(r) {
    const el = r.wrapper;
    if (!el?.addEventListener) return;
    // Resizing seven backing stores during a wheel event reset pixel rounding,
    // font metrics and the apparent candle width. Only the viewport moves.
    let lastGestureAt = 0;
    gestures.set(el, () => {
      const now = performance.now();
      if (lastGestureAt > 0 && now - lastGestureAt < 250) {
        window.__ncDeviceTier?.recordFrameMs?.(now - lastGestureAt);
      }
      lastGestureAt = now;
      r.__ncInteractionUntil = now + 300;
    });
    const maxCap = () => tierCfg()?.maxDpr ?? 2.0;
    const nativeDpr = () => Math.max(1, Math.min(window.devicePixelRatio || 1, maxCap()));
    if (r.coords && Math.abs((r.coords.dpr || 1) - nativeDpr()) > 0.05 && typeof r.syncSize === 'function') {
      r.syncSize();
    }
    try {
      const mql = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      mql?.addEventListener?.('change', () => r.syncSize?.());
    } catch {}
    window.__ncDeviceTier?.subscribe?.(() => {
      if (r.coords && Math.abs((r.coords.dpr || 1) - nativeDpr()) > 0.05 && typeof r.syncSize === 'function') {
        r.syncSize();
      }
    });
  }
  const isAltare=chart=>/^FXCM:/i.test(chart.market?.symbol||'');
  function neutralPaper(chart,r,color=r.theme?.background){
    if(!isAltare(chart))return false;
    const bg=parseColorRgb(color);
    return bg&&Math.abs(bg.r-215)<=5&&Math.abs(bg.g-211)<=5&&Math.abs(bg.b-200)<=5;
  }
  // Paint on a local scene copy so switching providers never changes saved styles.
  function installAltarePaint(chart,r){
    const backend=r.backend;
    if(backend?.drawCandles){
      const draw=backend.drawCandles;
      backend.drawCandles=function(ctx,scene,bars,i0,i1,coords,pane,theme,colors){
        if(!neutralPaper(chart,r)||!scene?.style?.candle)return draw.apply(this,arguments);
        const original=this.candleBodyScale,alpha=this.candleStructureAlpha;
        const neutral=value=>{
          const rgb=parseColorRgb(value);
          return rgb&&Math.max(rgb.r,rgb.g,rgb.b)<=72&&Math.max(rgb.r,rgb.g,rgb.b)-Math.min(rgb.r,rgb.g,rgb.b)<10?'#000000':value;
        };
        const ink=c=>({...c,wickUpColor:neutral(c.wickUpColor),wickDownColor:neutral(c.wickDownColor),
          borderUpColor:neutral(c.borderUpColor),borderDownColor:neutral(c.borderDownColor)});
        const style={...scene.style,candle:ink(scene.style.candle)};
        const override=scene.candleOverride;
        const local={style,candleOverride:override?.candle?{...override,candle:ink(override.candle)}:override};
        try{
          this.candleStructureAlpha=1;
          this.candleBodyScale=1;
          return draw.call(this,ctx,local,bars,i0,i1,coords,pane,theme,colors);
        }finally{this.candleBodyScale=original;this.candleStructureAlpha=alpha}
      };
    }
    if(r.revealCandle){
      const reveal=r.revealCandle;
      r.revealCandle=function(bar,...args){return isAltare(chart)?bar:reveal.call(this,bar,...args)};
    }
    if(r.updateBar){
      const update=r.updateBar;
      r.updateBar=function(bar,...args){
        const last=this.bars?.at(-1);
        const fxcm=isAltare(chart);
        const snap=bar&&(fxcm||!last||bar.time!==last.time||bar.open!==last.open);
        const result=update.call(this,bar,...args);
        if(snap&&this.bars?.at(-1)?.time===bar.time)this.syncLiveEase?.(this.bars.at(-1));
        return result;
      };
    }
  }
  // A flat first quote is still a real candle. Vela's standard candle paths
  // skip high === low, which otherwise hides it until the next price change.
  function installMinuteStart(chart, r) {
    const o = chart.orchestrator, backend = r.backend;
    if (!o?.onBar || !backend?.drawCandles || !r.scheduler?.invalidate) return;
    const minute = 60000;
    const enabled = () => !document.hidden && o.live && !o.healing && !o.switchingMarket &&
      !o.replayQueue && !o.replayLoading && !o.replayCarrying && !chart.replay?.state?.active &&
      !chart.market.data && !o.barTransform && !o.activeEngineStyle &&
      /^(1|1m)$/.test(String(chart.market.timeframe));
    const tail = () => o.rawBars?.at(-1);
    let timer = 0, start = 0, lastTick = 0, pending = false, symbol, generation;
    function reset() {
      clearTimeout(timer);
      timer = start = lastTick = 0;
      pending = false;
    }
    function valid() {
      return enabled() && generation === o.generation && symbol === chart.market.symbol &&
        tail()?.time === start - minute && Date.now() - lastTick < 12000;
    }
    function paintNow() {
      // Cancel the normal queued frame before committing the same work now.
      if (r.scheduler.flushNow) r.scheduler.flushNow(4);
      else { r.scheduler.invalidate(4); r.scheduler.flush?.(); }
    }
    function boundary() {
      if (!valid() || Date.now() >= start + 6000) { reset(); return; }
      if (Date.now() < start) { timer = setTimeout(boundary, start - Date.now()); return; }
      const calendar = window.__ncW2Calendar;
      const kind = /^FXCM:(BTC|ETH|SOL|LTC|XRP)/i.test(symbol) ? 'fx_1700' : '';
      if (calendar?.computeCurrentMarketStatus(symbol, kind, start) !== 'open') { reset(); return; }
      // Paint a dashed reference at the last close only. No synthetic bars
      // enter the feed, replay, indicators, price alerts or OHLC readout.
      pending = true;
      paintNow();
      timer = setTimeout(() => { reset(); r.scheduler.invalidate(4); },
        Math.max(1, Math.min(start + 6000, lastTick + 12000) - Date.now()));
    }
    const onBar = o.onBar;
    o.onBar = function(bar, ...args) {
      const previousTime = tail()?.time;
      const result = onBar.call(this, bar, ...args);
      if (!enabled() || !bar || tail()?.time !== bar.time) return result;
      const now = Date.now(), next = bar.time + minute;
      if (bar.time > now + 1000 || next <= now || !Number.isFinite(bar.close)) return result;
      if (next !== start || symbol !== chart.market.symbol || generation !== o.generation) {
        reset();
        symbol = chart.market.symbol;
        generation = o.generation;
        start = next;
        timer = setTimeout(boundary, next - now);
      }
      lastTick = now;
      // Commit one immediate frame per minute. All subsequent ticks remain
      // coalesced by the renderer at the display refresh rate.
      if (bar.time === previousTime + minute) paintNow();
      return result;
    };
    if (o.stopLive) {
      const stop = o.stopLive;
      o.stopLive = function(...args) { reset(); return stop.apply(this, args); };
    }
    const draw = backend.drawCandles;
    backend.drawCandles = function(ctx, scene, bars, i0, i1, coords, pane, theme, colors) {
      const result = draw.apply(this, arguments);
      const last = bars?.[i1], style = scene?.style?.candle;
      if (!last || !style || (!style.bodyVisible && !style.borderVisible && !style.wickVisible) ||
          !enabled() || last.time !== tail()?.time || last.time !== r.bars?.at(-1)?.time) return result;
      const flat = last.high === last.low && last.open === last.close && last.close === last.low;
      const guide = pending && valid() && Date.now() < start + 6000;
      if (!flat && !guide) return result;
      const dpr = coords.dpr || 1, width = Math.max(1, Math.floor(coords.bodySpacing() * 0.7));
      const y = Math.round(coords.priceToY(last.close, pane.scale, pane.bounds) * dpr) / dpr;
      if (!Number.isFinite(y)) return result;
      ctx.save();
      try {
        const neutral = neutralPaper(chart, r);
        const ink = style.borderVisible && style.borderUpColor || colors?.get(last.time) || theme.upColor;
        ctx.fillStyle = neutral && /^#404040$/i.test(ink) ? '#000000' : ink;
        const left = i => Math.round((coords.logicalToX(i) - width / 2) * dpr) / dpr;
        ctx.globalAlpha = 1;
        if (flat) ctx.fillRect(left(i1), y, width, 1);
        if (guide) {
          ctx.globalAlpha = 0.65;
          const x = left(i1 + 1);
          for (let j = 0; j < width; j += 4) ctx.fillRect(x + j, y, Math.min(2, width - j), 1);
        }
      } finally { ctx.restore(); }
      return result;
    };
  }

  function installCrispRendering(chart, r) {
    // Keep candles fully opaque and crisp (zero translucent washout during live updates/gestures).
    r.candleBodyAlpha = 1;
    r.candleStructureAlpha = 1;
    r.modelAlpha = 1;
    if (!Number.isFinite(r.candleBodyScale) || r.candleBodyScale < 0.8) r.candleBodyScale = 0.857;
    if (r.scene?.style?.crosshair?.labelBackground === '#595959') {
      r.scene.style.crosshair.labelBackground = '#131722';
    }
    const applyThemeCrisp = () => {
      if (!r.theme || typeof r.theme !== 'object') return;
      let fontChanged = false;
      if (r.theme.fontFamily !== TV_FONT_STACK) {
        r.theme.fontFamily = TV_FONT_STACK;
        fontChanged = true;
      }
      if (r.theme.ui && typeof r.theme.ui === 'object' && r.theme.ui.font !== TV_FONT_STACK) {
        r.theme.ui.font = TV_FONT_STACK;
        fontChanged = true;
      }
      if (r.theme.background) {
        const sharp = sharpenAxisColor(r.theme.background, r.theme.textColor);
        if (sharp && sharp !== r.theme.textColor) r.theme.textColor = sharp;
      }
      if (fontChanged) {
        r.chrome?.drawScene?.widthCache?.clear?.();
        r.chrome?.ctx?.__ncClearMeasureCache?.();
        r.backdropRenderer?.ctx?.__ncClearMeasureCache?.();
        r.cursor?.ctx?.__ncClearMeasureCache?.();
        r.crosshairLayer?.ctx?.__ncClearMeasureCache?.();
        if (r.chrome && '_ncChromeInit' in r.chrome) r.chrome._ncChromeInit = false;
      }
    };
    applyThemeCrisp();
    if (typeof r.axisSurface === 'function' && !r.__ncW2AxisCrisp) {
      r.__ncW2AxisCrisp = true;
      const origAxisSurface = r.axisSurface.bind(r);
      r.axisSurface = () => {
        const s = origAxisSurface();
        if (!s || typeof s !== 'object') return s;
        const bg = s.background || r.theme?.background;
        const fg = neutralPaper(chart,r,bg)?'#000000':sharpenAxisColor(bg, s.textColor || r.theme?.textColor);
        return fg === s.textColor ? s : { ...s, textColor: fg };
      };
    }
    if (r.chrome && !r.chrome.__ncW2NoAxisBorder) {
      r.chrome.__ncW2NoAxisBorder = true;
      // Suppress ONLY the single 1px plot-to-price-axis and plot-to-time-axis divider lines
      // (TradingView clean canvas parity — zero impact on ticks, labels, crosshair, or pane separators).
      const skipFirstStroke = (ctx, fn) => {
        if (!ctx || typeof ctx.stroke !== 'function') return fn();
        const origStroke = ctx.stroke;
        let skipped = false;
        ctx.stroke = function() {
          if (!skipped) { skipped = true; return; }
          return origStroke.apply(this, arguments);
        };
        try { return fn(); }
        finally { ctx.stroke = origStroke; }
      };
      if (typeof r.chrome.drawPriceAxes === 'function') {
        const origPA = r.chrome.drawPriceAxes.bind(r.chrome);
        r.chrome.drawPriceAxes = (ctx, ...rest) => skipFirstStroke(ctx, () => origPA(ctx, ...rest));
      }
      if (typeof r.chrome.drawTimeAxis === 'function') {
        const origTA = r.chrome.drawTimeAxis.bind(r.chrome);
        r.chrome.drawTimeAxis = (ctx, ...rest) => skipFirstStroke(ctx, () => origTA(ctx, ...rest));
      }
    }
    if (r.chrome && typeof r.chrome.render === 'function' && !r.chrome.__ncW2Crisp) {
      r.chrome.__ncW2Crisp = true;
      const origChromeRender = r.chrome.render.bind(r.chrome);
      r.chrome.render = (scene, coords, theme, surface, ...rest) => {
        applyThemeCrisp();
        if (theme && typeof theme === 'object' && theme.fontFamily !== TV_FONT_STACK) {
          theme = { ...theme, fontFamily: TV_FONT_STACK };
        }
        if (surface && typeof surface === 'object') {
          const bg = surface.background || theme?.background;
          const fg = neutralPaper(chart,r,bg)?'#000000':sharpenAxisColor(bg, surface.textColor || theme?.textColor);
          if (fg !== surface.textColor) surface = { ...surface, textColor: fg };
        }
        return origChromeRender(scene, coords, theme, surface, ...rest);
      };
    }
    // Snap canvas text baselines & horizontal anchors to exact physical Retina pixels.
    snapFillText(r.chrome?.ctx, r);
    snapFillText(r.crosshairLayer?.ctx, r);
    snapFillText(r.backdropRenderer?.ctx, r);
    try { snapFillText(r.cursorCanvas?.getContext?.('2d'), r); } catch {}
    const themeHost = typeof chart?.renderer?.set === 'function' && chart.renderer !== r ? chart.renderer : (typeof r.set === 'function' ? r : null);
    if (themeHost && !themeHost.__ncW2SetCrisp) {
      themeHost.__ncW2SetCrisp = true;
      const origSet = themeHost.set.bind(themeHost);
      themeHost.set = (k, v) => {
        const out = origSet(k, v);
        if (k === 'theme' || k === 'style') {
          applyThemeCrisp();
          if (r.scene?.style?.crosshair?.labelBackground === '#595959') {
            r.scene.style.crosshair.labelBackground = '#131722';
          }
          if (r.chrome && '_ncChromeInit' in r.chrome) r.chrome._ncChromeInit = false;
        }
        return out;
      };
    }
  }

  function installSmoothMotion(chart, r) {
    // Match direct input mode. Never intercept subsequent renderer settings.
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    const allowScrollAnim = !reduced && (tierCfg()?.smoothMotion !== false);
    for (const key of ['animZoom', 'animPan', 'animAutoscale', 'animLiveBar']) r[key]?.set?.(0);
    r.animScroll?.set?.(allowScrollAnim ? 120 : 0);
  }

  // A closed historical page is not proof that the intervening live range is
  // covered. Keep independent pages, never stitch distant seeks into the live cache.
  const historyCaches = new WeakSet();
  function isolateHistory(cache) {
    if (!cache?.inner?.loadRange || !cache.loadRange || historyCaches.has(cache)) return;
    historyCaches.add(cache);
    const original = cache.loadRange.bind(cache);
    const pages = [], pending = new Map();
    cache.loadRange = async (market, range) => {
      const { from, to, limit, anchor } = range || {};
      const forward = anchor === 'from';
      if (!to || !Number.isInteger(limit) || limit < 1 || market.data?.length || range.signal ||
          (forward ? !from : from != null || to >= Date.now())) return original(market, range);
      const key = JSON.stringify([market.symbol, market.timeframe, market.session, forward]);
      const now = Date.now();
      for (const page of pages) {
        if (page.key !== key || page.expires <= now) continue;
        const { rows } = page;
        if (forward ? from < page.from || from > rows.at(-1).time : to > page.to || to < rows[0].time) continue;
        const part = rows.filter(b => b.time <= to && (from == null || b.time >= from));
        // Replay streams the rest from the last returned timestamp. Reuse a
        // shorter contiguous piece instead of downloading the whole page again.
        if (part.length >= limit || (from === page.from && to === page.to && limit === page.limit) ||
            ((range.replayPage || forward) && part.length >= 300)) {
          return forward ? part.slice(0, limit) : part.slice(-limit);
        }
      }
      // Fetch enough for the adjacent scroll/Replay runway in one round-trip.
      const large = /^(fxcm|pepperstone|icmarkets|blackbull|binance):/i.test(market.symbol);
      const isFxcm = /^fxcm:/i.test(market.symbol);
      const batch = /^binance:/i.test(market.symbol) ? 1000 : (isFxcm && (range.replayPage || forward) ? 2400 : 1200);
      const size = !forward && large && limit >= 300 ? Math.max(limit, batch) : (isFxcm && forward ? Math.max(limit, 900) : limit);
      const step = Number(market.timeframe) * 60000;
      // The seek preview and committed replay differ by one bar.
      const bound = !forward && size > limit && !range.replayPage && step > 0 && to + step < now - 60000 ? to + step : to;
      const id = JSON.stringify([key, from, bound, size]);
      let task = pending.get(id);
      if (!task) {
        task = (async () => {
          const request = { ...range, limit: size, to: bound };
          delete request.replayPage;
          const data = await cache.inner.loadRange(market, request);
          const rows = orderedBars(data, from, bound);
          const closedBefore = Date.now() - (step > 0 ? step : 32 * 86400000);
          if (rows.length && rows.length <= 3600 && rows.at(-1).time < closedBefore) {
            pages.unshift({ key, from, to: bound, limit, rows, expires: Date.now() + 600000 });
            if (pages.length > 24) pages.pop();
          }
          return rows;
        })().finally(() => pending.delete(id));
        pending.set(id, task);
      }
      const received = await task;
      const rows = bound === to ? received : received.filter(b => b.time <= to);
      return forward ? rows.slice(0, limit) : rows.slice(-limit);
    };
  }

  function orderedBars(data, from, to) {
    if (!Array.isArray(data)) return [];
    const bars = data.filter(b => Number.isFinite(b?.time) && (from == null || b.time >= from) && b.time <= to);
    if (!bars.some((b, i) => i && b.time <= bars[i-1].time)) return bars;
    return Array.from(new Map(bars.map(b => [b.time, b])).values()).sort((a,b) => a.time-b.time);
  }

  function installSafeBackfill(chart) {
    const o = chart?.orchestrator;
    if (!o || o.__ncW2SafeBackfill || typeof o.backfillHistory !== 'function' || !o.feed?.loadRange) return;
    o.__ncW2SafeBackfill = true;
    isolateHistory(o.feed.cache);
    async function prepend(gen, count, target) {
      const oldest = o.rawBars[0]?.time, queue = o.replayQueue;
      const valid = () => o.generation === gen && o.replayQueue === queue && (queue || !o.replayLoading) && o.rawBars[0]?.time === oldest;
      const cancelled = { added: 0, genesis: false, notReady: true };
      if (!Number.isFinite(oldest) || !valid()) return cancelled;
      let head, failed = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          // Count back from the same boundary on retry, even across weekends.
          const rows = await o.feed.loadRange(o.config.market, { to: oldest - 1, limit: count, ...(queue ? { replayPage: true } : {}) });
          head = orderedBars(rows, null, oldest - 1).slice(-count);
        } catch { failed = true; }
        if (!valid()) return cancelled;
        if (head?.length) break;
      }
      if (!head?.length) return { added: 0, genesis: !failed, transient: failed };
      const r = chart.renderer?.renderer || chart.renderer;
      if (performance.now() < (r?.__ncInteractionUntil || 0)) {
        await new Promise(resolve => setTimeout(resolve, 48));
        if (!valid()) return cancelled;
      }
      // Read the tail after yielding so ticks arriving during a drag survive.
      o.setBarSeries(head.concat(o.rawBars), { preserveView: true });
      o.notifySessionsBars('backfill');
      o.events?.emit?.('history:progress', { loaded: o.rawBars.length, target: target ?? o.rawBars.length });
      return { added: head.length, genesis: false };
    }
    o.backfillHistory = async function(gen, requested) {
      try {
        while (this.generation === gen && !this.replayQueue && !this.replayLoading && this.rawBars.length && this.rawBars.length < requested) {
          const result = await prepend(gen, Math.min(1200, requested - this.rawBars.length), requested);
          if (this.generation !== gen) return;
          if (this.replayQueue || this.replayLoading) return this.completeHistory('aborted');
          if (!result.added) return this.completeHistory(result.genesis ? 'genesis' : 'aborted');
        }
        if (this.generation === gen) this.completeHistory(this.replayQueue || this.replayLoading ? 'aborted' : 'depth');
      } catch {
        if (this.generation === gen) this.completeHistory('aborted');
      }
    };
    o.replayLoadMore = function(requested = 900) {
      if (!this.replayQueue) return Promise.resolve({ added: 0, genesis: false, notReady: true });
      if (this.replayBackfillInflight) return this.replayBackfillInflight;
      const count = Math.max(200, Math.min(3600, Math.round(requested) || 900));
      const job = prepend(this.generation, count).finally(() => {
        if (this.replayBackfillInflight === job) this.replayBackfillInflight = null;
      });
      return this.replayBackfillInflight = job;
    };
  }

  // Non-blocking TradingView-style status pill: zero flicker for fast loads,
  // clear feedback for slow loads, history pagination, replay unavailability, and empty states.
  let statusStylesReady = false;
  function ensureStatusStyles() {
    if (statusStylesReady || typeof document === 'undefined' || !document.head) return;
    statusStylesReady = true;
    const st = document.createElement('style');
    st.id = 'nc-w2-load-style';
    st.textContent = `
      .nc-w2-pill{position:absolute;top:40px;left:50%;transform:translateX(-50%);z-index:48;display:inline-flex;align-items:center;gap:7px;padding:5px 11px;border-radius:999px;font:500 11.5px/1.2 -apple-system,BlinkMacSystemFont,"Inter",sans-serif;background:rgba(15,18,24,.88);color:#f1f5f9;border:1px solid rgba(148,163,184,.28);box-shadow:0 6px 20px rgba(0,0,0,.28);pointer-events:none;white-space:nowrap;transition:opacity .16s ease}
      .nc-w2-pill.is-subtle{top:auto;bottom:34px;left:12px;transform:none;padding:4px 9px;font-size:11px;opacity:.92}
      .nc-w2-pill.is-warn{background:rgba(38,24,10,.94);color:#fde68a;border-color:rgba(245,158,11,.42);pointer-events:auto}
      .nc-w2-pill.is-empty{top:50%;transform:translate(-50%,-50%);padding:10px 14px;border-radius:10px;pointer-events:auto;gap:10px;font-size:12.5px}
      .nc-w2-spin{width:11px;height:11px;border-radius:50%;border:1.8px solid rgba(148,163,184,.32);border-top-color:#60a5fa;animation:ncW2Spin .65s linear infinite}
      .nc-w2-retry{border:1px solid rgba(96,165,250,.48);background:rgba(59,130,246,.18);color:#bfdbfe;border-radius:6px;padding:3px 9px;font:600 11px/1.2 -apple-system,sans-serif;cursor:pointer}
      @keyframes ncW2Spin{to{transform:rotate(360deg)}}
      .vela-cell,.vela-sl,.vela-sl *{font-family:-apple-system,BlinkMacSystemFont,'Trebuchet MS',Roboto,Ubuntu,sans-serif!important}
      .vela-sl,.vela-sl span{font-variant-numeric:tabular-nums;letter-spacing:-0.01em}
      html[data-canvas-tone="light"] .vela-sl{color:#131722!important;-webkit-font-smoothing:subpixel-antialiased}
      html[data-canvas-tone="dark"] .vela-sl{color:#f8fafc!important;-webkit-font-smoothing:antialiased}
      .vela-cell canvas{image-rendering:auto;filter:none!important}
    `;
    document.head.appendChild(st);
  }
  const fmtTf = raw => {
    const s = String(raw || '');
    return /^\d+$/.test(s) ? (Number(s) % 60 === 0 && Number(s) >= 60 ? Number(s) / 60 + 'h' : s + 'm') : s;
  };
  const fmtShortDate = ms => {
    try { return new Date(ms).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }); }
    catch { return ''; }
  };
  // Day-precision variant of fmtShortDate (same en-US / UTC convention), e.g. "Mar 18, 2026".
  const fmtDayDate = ms => {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    try { return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); }
    catch { return ''; }
  };
  function installLoadingStatus(chart, r) {
    if (!chart?.on || typeof document === 'undefined' || !r?.wrapper?.closest) return;
    ensureStatusStyles();
    let showTimer = 0, fadeTimer = 0, watchdog = 0, genesisKey = '';
    // True while the pill shows the Replay forward-stall notice, so only that notice is
    // dismissed when bars resume (replay:queue) or Replay ends.
    let stallShown = false;
    const hostOf = () => r.wrapper.closest('.vela-cell') || r.wrapper.parentElement;
    function getPill() {
      const host = hostOf();
      if (!host) return null;
      let el = host.querySelector(':scope > [data-nc-w2-pill]');
      if (!el) {
        el = document.createElement('div');
        el.dataset.ncW2Pill = '1';
        el.className = 'nc-w2-pill';
        el.hidden = true;
        host.appendChild(el);
      }
      return el;
    }
    function hide() {
      clearTimeout(showTimer); clearTimeout(fadeTimer); clearTimeout(watchdog);
      stallShown = false;
      const el = getPill();
      if (el) el.hidden = true;
    }
    function show({ text, spin = false, subtle = false, warn = false, empty = false, retry = false, autoMs = 0, onRetry = null }) {
      clearTimeout(fadeTimer);
      stallShown = false;
      const el = getPill();
      if (!el) return;
      el.className = 'nc-w2-pill' + (subtle ? ' is-subtle' : '') + (warn ? ' is-warn' : '') + (empty ? ' is-empty' : '');
      el.replaceChildren();
      if (spin) {
        const sp = document.createElement('span');
        sp.className = 'nc-w2-spin';
        el.appendChild(sp);
      }
      const txt = document.createElement('span');
      txt.textContent = text;
      el.appendChild(txt);
      if (retry) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'nc-w2-retry';
        btn.textContent = 'Retry';
        btn.onclick = () => {
          hide();
          if (typeof onRetry === 'function') onRetry();
          else void chart.setMarket?.({ force: true, symbol: chart.market?.symbol, timeframe: chart.market?.timeframe });
        };
        el.appendChild(btn);
      }
      el.hidden = false;
      if (autoMs > 0) fadeTimer = setTimeout(hide, autoMs);
    }
    chart.on('load:start', () => {
      hide();
    });
    chart.on('load:end', ({ bars, symbol, timeframe } = {}) => {
      clearTimeout(showTimer); clearTimeout(watchdog);
      const count = Number.isFinite(bars) ? bars : (r.bars?.length || 0);
      if (count > 0) {
        hide();
        // If replay cut left only 1 bar after a timeframe switch, try one immediate backfill before giving up.
        if (count === 1 && chart.replay?.state?.active && typeof chart.replay?.loadMore === 'function') {
          void chart.replay.loadMore(300).then(res => {
            if ((r.bars?.length || 0) <= 1 && res?.genesis) {
              show({ text: 'Limited historical data at this date — try a higher timeframe', warn: true, autoMs: 3600 });
            }
          }).catch(() => {});
        }
      } else {
        const sym = symbol || chart.market?.symbol || '';
        const name = sym.split(':').pop() || 'symbol';
        show({ text: 'No data available for ' + name + ' · ' + fmtTf(timeframe || chart.market?.timeframe), warn: true, empty: true, retry: true });
      }
    });
    chart.on('history:progress', () => {});
    chart.on('history:complete', () => {});
    chart.on('data:unavailable', ({ symbol, timeframe } = {}) => {
      clearTimeout(showTimer); clearTimeout(watchdog);
      const name = (symbol || '').split(':').pop() || 'symbol';
      show({ text: name + ' · ' + fmtTf(timeframe) + ' is unavailable from this feed', warn: true, empty: true, retry: true });
    });
    chart.on('replay:tf-unavailable', ({ timeframe } = {}) => {
      show({ text: 'Lower timeframe (' + fmtTf(timeframe) + ') unavailable at this replay date', warn: true, autoMs: 3800 });
    });
    chart.on('replay:unavailable', () => {
      show({ text: 'Historical data unavailable at that date', warn: true, autoMs: 3400 });
    });
    // Replay forward loading paused (FXCM keys; emitted once per stall). Static notice, no
    // animation; it replaces any earlier pill content, so stalls never stack.
    chart.on('replay:forward-stalled', ({ reason, cursorTime } = {}) => {
      if (reason === 'no-data') {
        const date = fmtDayDate(Number(cursorTime));
        show({ text: (date ? 'No FXCM data after ' + date : 'No FXCM data ahead') + ' · Replay paused', warn: true });
      } else {
        show({
          text: 'Replay paused · the next bars did not load',
          warn: true,
          retry: true,
          onRetry: () => {
            try { void Promise.resolve(chart.replay?.retryForward?.()).catch(() => {}); } catch {}
          },
        });
      }
      stallShown = true;
    });
    const clearStall = () => { if (stallShown) hide(); };
    chart.on('replay:queue', clearStall);
    chart.on('replay:start', clearStall);
    chart.on('replay:end', clearStall);
  }

  // Runtime TradingView session-breaks polish: eliminates Weekly/Daily double lines
  // (when coords.barInterval === 0 on variableDuration TFs) and boosts opacity to match TV.
  function installSessionBreaksPatch(chart, r) {
    if (!r || r.__ncW2SbPatched || typeof r.paintData !== 'function') return;
    r.__ncW2SbPatched = true;
    const origPaint = r.paintData.bind(r);
    let lastSbSig = '';
    const redrawBreaks = () => {
      if (!globalThis.__ncSessionBreaks?.isEnabled?.()) return;
      const plot = r.wrapper?.closest?.('.vela-cell')?.querySelector?.('.nc-session-breaks-canvas');
      const coords = r.coords;
      if (!plot || !coords) return;
      const plotW = Math.max(0, Math.round(coords.width || 0));
      const plotH = Math.max(0, Math.round(coords.dataHeight || coords.height || r.scene?.orderedPanes?.()?.[0]?.bounds?.height || 0));
      if (!plotW || !plotH) return;
      const tfRaw = String(chart.market?.timeframe || '').toUpperCase();
      const barMs = Number(coords.barInterval || 0);
      const calcMs = Number(chart.orchestrator?.barIntervalMs?.() || 0);
      const isDailyOrHigher = barMs >= 86_400_000 || calcMs >= 86_400_000 ||
        ['D', 'W', 'M', '1D', '1W', '1M'].includes(tfRaw) || /^\d+[DWM]$/i.test(tfRaw);
      const ctx = plot.getContext?.('2d');
      if (!ctx) return;
      if (isDailyOrHigher) {
        const s = `hi:${plotW}:${plotH}:${tfRaw}:${coords.barCount}`;
        if (lastSbSig !== s) {
          lastSbSig = s;
          ctx.clearRect(0, 0, plot.width, plot.height);
        }
        return;
      }
      const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
      const isLight = document.documentElement.dataset.theme === 'light' && document.documentElement.dataset.canvasTone !== 'dark';
      const symbol = String(chart.market?.symbol || '');
      const vp = coords.getViewport?.() || {};
      const sig = `w2:${plotW}:${plotH}:${vp.barSpacing}:${vp.rightOffset}:${coords.barCount}:${barMs}:${symbol}:${isLight ? 'l' : 'd'}:${dpr}`;
      if (lastSbSig === sig) return;
      lastSbSig = sig;
      const tw = Math.round(plotW * dpr), th = Math.round(plotH * dpr);
      if (plot.width !== tw || plot.height !== th) { plot.width = tw; plot.height = th; }
      plot.style.width = `${plotW}px`;
      plot.style.height = `${plotH}px`;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, plotW, plotH);
      const anchorFn = window.__ncW2Calendar?.computeSessionBarBucket
        ? (ms) => window.__ncW2Calendar.computeSessionBarBucket(ms, 86_400_000, symbol)
        : (ms) => Math.floor(ms / 86_400_000) * 86_400_000;
      const barCount = Number(coords.barCount || 0);
      if (barCount >= 2 && typeof coords.xToLogical === 'function' && typeof coords.logicalToTime === 'function' && typeof coords.logicalToX === 'function') {
        const startIdx = Math.max(1, Math.floor(coords.xToLogical(0)) - 1);
        const endIdx = Math.min(barCount - 1, Math.ceil(coords.xToLogical(plotW)) + 1);
        ctx.strokeStyle = isLight ? 'rgba(73, 133, 231, 0.72)' : 'rgba(91, 148, 245, 0.74)';
        ctx.lineWidth = 1;
        ctx.lineCap = 'butt';
        ctx.setLineDash([4, 4]);
        ctx.lineDashOffset = 0;
        ctx.beginPath();
        let prevAnchor = anchorFn(coords.logicalToTime(startIdx - 1));
        let lastDrawnAnchor = prevAnchor;
        let lastDrawnX = -999;
        for (let i = startIdx; i <= endIdx; i++) {
          const curTime = coords.logicalToTime(i);
          if (!Number.isFinite(curTime)) continue;
          const curAnchor = anchorFn(curTime);
          if (curAnchor > prevAnchor && curAnchor !== lastDrawnAnchor) {
            const rawX = coords.logicalToX(i);
            if (Number.isFinite(rawX) && rawX >= 0 && rawX <= plotW) {
              const x = (Math.round(rawX * dpr) + 0.5) / dpr;
              if (Math.abs(x - lastDrawnX) >= 8) {
                ctx.moveTo(x, 0);
                ctx.lineTo(x, plotH);
                lastDrawnX = x;
                lastDrawnAnchor = curAnchor;
              }
            }
          }
          prevAnchor = curAnchor;
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    };
    r.paintData = (...args) => {
      const res = origPaint(...args);
      redrawBreaks();
      return res;
    };
    setTimeout(redrawBreaks, 120);
  }

  function attach(cell, initial) {
    const chart = cell?.chart;
    const r = chart?.renderer?.renderer || chart?.renderer;
    if (!r || attached.has(chart)) return;
    attached.add(chart);
    preserveViewport(chart, r, initial);
    scheduleLiveUpdates(chart, r);
    keepRetinaSharpness(r);
    installGridPass(r);
    installDrawingPass(r);
    installCursorDamage(r);
    installCrispRendering(chart, r);
    installSmoothMotion(chart, r);
    installAltarePaint(chart,r);
    installMinuteStart(chart,r);
    installSafeBackfill(chart);
    installLoadingStatus(chart, r);
    installSessionBreaksPatch(chart, r);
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
