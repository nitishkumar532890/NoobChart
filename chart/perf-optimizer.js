import { createTvDragFlingController } from './scroll-physics.js';

const OPTIMIZED = Symbol('chartPerfOptimized');

export function getNativeRenderer(chart) {
  const rc = chart?.renderer;
  return rc?.renderer || rc || null;
}

/**
 * Apply viewport change once per animation frame with smooth Y-axis autoscale easing
 * (preventing horizontal gridlines from snapping) and throttled DOM legend updates.
 */
export function applyImmediatePan(r, vp, opts = {}) {
  if (!r?.coords) return;
  const nowPan = performance.now();
  r.__lastViewportWriteAt = nowPan;
  r.__ncInteractionUntil = nowPan + 180;
  r.panVelocity = 0;
  const clamped = r.clampViewport(vp.barSpacing, vp.rightOffset);
  r.coords.setViewport(clamped);
  r.targetBarSpacing = clamped.barSpacing;
  r.computeScales?.();
  if (r.animAutoscale?.on && opts.dtMs !== 0 && !opts.snapScale) {
    const moving = r.easeScales?.(10000);
    if (!moving) r.animator?.stop?.();
  } else {
    r.easeScales?.(10000);
    r.animator?.stop?.();
  }
  r.paintData?.();
  r.__ncOnFastViewportMove?.();
  // Always update crosshair position, snapped bar/price, synced sibling crosshairs, and cursor canvas on scroll/pan/zoom
  r.__ncRefreshCrosshairAtPointer?.(opts);
  const now = performance.now();
  if (!opts.skipAnimator && (r.scene?.indicators?.size ?? 0) > 0 && (!r.__lastLegendAt || now - r.__lastLegendAt > 140)) {
    r.__lastLegendAt = now;
    r.updateLegendValues?.();
  }
  r.scheduler?.destroy?.();
  if (!opts.skipAnimator) {
    r.emitViewportChange?.();
  } else {
    const lastResetCheck = r.__ncLastResetCheckAt || 0;
    if (now - lastResetCheck > 180) {
      r.__ncLastResetCheckAt = now;
      const chartRef = r.__ncChartRef;
      const nextAtReset = chartRef ? isChartAtResetPosition(chartRef) : r.__ncLastAtReset;
      if (nextAtReset !== r.__ncLastAtReset) {
        r.__ncLastAtReset = nextAtReset;
        r.__ncNotifyResetSync?.();
      }
    }
  }
}

export function computeResetViewport(chart) {
  const r = getNativeRenderer(chart);
  if (!r?.coords) return null;
  const n = r.coords.barCount;
  const w = r.coords.width;
  if (n <= 0 || w <= 0) return null;
  const targetBars = Math.max(68, Math.min(125, Math.floor((w - 20) / 8.0)));
  const visibleBars = Math.min(n, targetBars);
  const rightOffset = Math.max(8, r.scene?.style?.margins?.right ?? 10);
  const rawSpacing = w / ((visibleBars + rightOffset) * (r.coords.spacingScale || 1));
  return r.clampViewport(rawSpacing, rightOffset);
}

export function isChartDetachedFromLive(chart) {
  if (!chart || chart.replay?.state?.active || chart.__ncReplayHoldView) return false;
  const orch = chart.orchestrator;
  if (!orch) return false;
  if (orch.live === false) return true;
  const raw = orch.rawBars;
  if (!Array.isArray(raw) || !raw.length) return false;
  const lastTime = Number(raw[raw.length - 1]?.time || 0);
  if (!(lastTime > 0)) return false;
  const tf = String(chart.market?.timeframe || '15').toUpperCase();
  const isMonth = tf === 'M' || tf === '1M';
  const isWeek = tf === 'W' || tf === '1W';
  const maxStaleMs = isMonth ? 45 * 86_400_000 : isWeek ? 14 * 86_400_000 : 7 * 86_400_000;
  return Date.now() - lastTime > maxStaleMs;
}

export function isChartAtResetPosition(chart) {
  const r = getNativeRenderer(chart);
  if (!r?.coords || !r.coords.barCount) return true;
  if (isChartDetachedFromLive(chart)) return false;
  const anchor = r.__ncResetAnchor || computeResetViewport(chart);
  if (!anchor) return true;
  const vp = r.coords.getViewport();
  const atTime =
    Math.abs(vp.rightOffset - anchor.rightOffset) <= 0.5 &&
    Math.abs(vp.barSpacing - anchor.barSpacing) / Math.max(0.5, anchor.barSpacing) <= 0.03;
  if (!atTime) return false;
  if (r.autoScale === false) return false;
  const panes = r.scene?.panes;
  if (panes) {
    for (const p of panes.values()) {
      if (p?.manualScale != null) return false;
    }
  }
  return true;
}

/**
 * Frame a clean, readable ~110-125 bar TradingView-proportioned window when Reset View
 * (`fresh`) or initial `fitContent` runs, instead of cramming 200-500+ tiny bars.
 */
export function frameReadableView(chart) {
  const r = getNativeRenderer(chart);
  if (!r?.coords) return false;
  const n = r.coords.barCount;
  const w = r.coords.width;
  if (n <= 0 || w <= 0) return false;
  r.__ncFlingCtrl?.stop?.();
  r.animator?.stop?.();
  r.panVelocity = 0;

  chart.renderer?.set?.('autoScale', true);
  for (const pane of r.scene?.panes?.values?.() || []) pane.manualScale = null;
  for (const sl of r.scene?.indicatorScales?.values?.() || []) sl.manualScale = null;

  const targetBars = Math.max(68, Math.min(125, Math.floor((w - 20) / 8.0)));
  const visibleBars = Math.min(n, targetBars);
  const rightOffset = Math.max(8, r.scene?.style?.margins?.right ?? 10);
  const rawSpacing = w / ((visibleBars + rightOffset) * (r.coords.spacingScale || 1));

  let appliedVp;
  if (typeof r.applyViewport === 'function') {
    r.applyViewport({ barSpacing: rawSpacing, rightOffset });
    appliedVp = r.coords.getViewport();
  } else {
    appliedVp = r.clampViewport(rawSpacing, rightOffset);
    r.coords.setViewport(appliedVp);
    r.targetBarSpacing = appliedVp.barSpacing;
    r.scheduler?.invalidate?.(4);
    r.emitViewportChange?.();
  }
  r.__ncResetAnchor = {
    barSpacing: appliedVp.barSpacing,
    rightOffset: appliedVp.rightOffset,
  };
  r.__ncResetMarketKey = `${chart?.market?.symbol || ''}|${chart?.market?.timeframe || ''}`;
  r.__ncNotifyResetSync?.();
  return true;
}

/**
 * Eliminate extra-frame latency, forced layout reads, unused canvas layers,
 * and redundant DOM rebuilds across crosshair, pan/zoom, drawings, and statusline.
 */
export function optimizeChartInstance(cell, { isDrawingsSyncActive }) {
  const chart = cell?.chart;
  const r = getNativeRenderer(chart);
  if (!r || r[OPTIMIZED]) return;
  r[OPTIMIZED] = true;
  r.__ncChartRef = chart;

  // Keep live candle ticks snappy with full-contrast opaque rendering and match charting.com bar spacing ratio (0.60 / 0.70)
  r.candleBodyScale = 0.857;
  r.candleBodyAlpha = 1;
  r.candleStructureAlpha = 1;
  r.modelAlpha = 1;
  if (r.intro && typeof r.intro === 'object') {
    r.intro = { style: false, duration: 0 };
  }
  if (r.animLiveBar && typeof r.animLiveBar === 'object') {
    if (typeof r.animLiveBar.set === 'function') r.animLiveBar.set(0);
    else r.animLiveBar.ms = 0;
  }

  // Enforce TradingView TimeScale _calculateMinBarSpacing (1.0), maxBarSpacing (w/2), & correctBarSpacing
  if (typeof r.clampViewport === 'function') {
    const origClampViewport = r.clampViewport.bind(r);
    r.clampViewport = (barSpacing, rightOffset) => {
      const n = Math.max(1, r.coords?.barCount || 1);
      const w = r.coords?.width || 1200;
      const scale = r.coords?.spacingScale || 1;
      const inReplay = Boolean(chart?.replay?.state?.active || chart?.__ncReplayHoldView);
      const roSafe = Math.max(0, Math.min(12, rightOffset ?? 10));
      const minBs = !inReplay && n >= 20 && w > 0
        ? Math.max(1.0, Math.min(18, w / (Math.max(1, n - 1 + roSafe) * scale)))
        : 1.0;
      const minVisible = Math.min(inReplay ? 4 : 14, n);
      const maxBs = Math.max(minBs, Math.min(96, w / (minVisible * scale)));
      const safeBs = Number.isFinite(barSpacing) ? Math.min(maxBs, Math.max(minBs, barSpacing)) : minBs;
      const res = origClampViewport(safeBs, rightOffset);
      const clampedBs = Math.min(maxBs, Math.max(minBs, res.barSpacing));
      // Allow smooth left-edge panning with at most ~12% margin past bar 0 so void never traps users
      const pitch = clampedBs * scale;
      const fillFloorRo = pitch > 0 ? (w * 0.88) / pitch - (n - 1) : 2 - n;
      const minRo = !inReplay && n >= 24 ? Math.max(2 - n, Math.min(0, fillFloorRo)) : 2 - n;
      const maxRo = pitch > 0 ? Math.max(8, w / pitch - minVisible) : res.rightOffset;
      const clampedRo = Math.max(minRo, Math.min(maxRo, res.rightOffset));
      return clampedBs === res.barSpacing && clampedRo === res.rightOffset
        ? res
        : { ...res, barSpacing: clampedBs, rightOffset: clampedRo };
    };
  }

  // Eliminate vertical candle jump/glitch on initial load, symbol switch, TF switch, and malformed spikes
  if (typeof r.setBars === 'function') {
    const origSetBars = r.setBars.bind(r);
    r.setBars = (bars, opts) => {
      let cleanBars = [];
      if (Array.isArray(bars) && bars.length > 0) {
        let dirty = false;
        for (let i = 0; i < bars.length; i++) {
          const b = bars[i];
          if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.open) || !Number.isFinite(b.close)) {
            dirty = true;
            break;
          }
          const ocMax = Math.max(b.open, b.close);
          const ocMin = Math.min(b.open, b.close);
          if (!Number.isFinite(b.high) || b.high < ocMax || !Number.isFinite(b.low) || b.low > ocMin) {
            dirty = true;
            break;
          }
        }
        if (!dirty) {
          cleanBars = bars;
        } else {
          cleanBars = new Array(bars.length);
          let count = 0;
          for (let i = 0; i < bars.length; i++) {
            const b = bars[i];
            if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.open) || !Number.isFinite(b.close)) continue;
            const ocMax = Math.max(b.open, b.close);
            const ocMin = Math.min(b.open, b.close);
            const high = Number.isFinite(b.high) ? Math.max(ocMax, b.high) : ocMax;
            const low = Number.isFinite(b.low) ? Math.min(ocMin, b.low) : ocMin;
            cleanBars[count++] = high === b.high && low === b.low ? b : { ...b, high, low };
          }
          cleanBars.length = count;
        }
      }
      const pricePaneBefore = r.scene?.panes?.get?.('price');
      const hadInit = Boolean(pricePaneBefore?.initialized);
      const prevScale = pricePaneBefore?.scale ? { ...pricePaneBefore.scale } : null;
      const res = origSetBars(cleanBars, opts);
      try {
        r.liveEaseTime = 0;
        r.computeScales?.();
        const pricePaneAfter = r.scene?.panes?.get?.('price');
        if (pricePaneAfter) {
          const target = pricePaneAfter.scaleTarget;
          const bigJump =
            !hadInit ||
            !opts?.preserveView ||
            !prevScale ||
            !(prevScale.max > prevScale.min) ||
            target.min > prevScale.max ||
            target.max < prevScale.min;
          if (bigJump && target && Number.isFinite(target.min) && Number.isFinite(target.max) && target.max > target.min) {
            for (const pane of r.scene?.panes?.values?.() || []) {
              if (pane.scaleTarget && Number.isFinite(pane.scaleTarget.min) && Number.isFinite(pane.scaleTarget.max)) {
                pane.scale = { ...pane.scaleTarget };
                pane.initialized = true;
              }
            }
          }
        }
        const marketKey = `${chart?.market?.symbol || ''}|${chart?.market?.timeframe || ''}`;
        if (cleanBars.length === 0) {
          r.__ncResetAnchor = null;
          r.__ncResetMarketKey = '';
          r.__ncNotifyResetSync?.();
        } else if (!hadInit || !r.__ncResetAnchor || r.__ncResetMarketKey !== marketKey) {
          // Synchronously frame readable bars on initial load OR symbol/timeframe change, or when bars fill < 45% of plot (never override Replay cuts!)
          const inReplay = Boolean(chart?.replay?.state?.active || chart?.__ncReplayHoldView);
          const curVp = r.coords?.getViewport?.();
          const curW = r.coords?.width || 1200;
          const curPitch = (curVp?.barSpacing || 0) * (r.coords?.spacingScale || 1);
          const underfilled = Boolean(!inReplay && curVp && cleanBars.length >= 20 && curPitch * cleanBars.length < curW * 0.45);
          if (!inReplay && ((!opts?.preserveView && (!hadInit || r.__ncResetMarketKey !== marketKey)) || underfilled)) {
            frameReadableView(chart);
          } else {
            // Never save a scrolled-back viewport as the reset anchor; keep the real TradingView default framing.
            const defAnchor = computeResetViewport(chart);
            if (defAnchor) r.__ncResetAnchor = { barSpacing: defAnchor.barSpacing, rightOffset: defAnchor.rightOffset };
            r.__ncResetMarketKey = marketKey;
            r.__ncNotifyResetSync?.();
          }
        }
      } catch {}
      return res;
    };
  }

  if (typeof r.updateBar === 'function') {
    const origUpdateBar = r.updateBar.bind(r);
    r.updateBar = (bar) => {
      if (!bar || !Number.isFinite(bar.open) || !Number.isFinite(bar.close) || !Number.isFinite(bar.time)) return;
      const ocMax = Math.max(bar.open, bar.close);
      const ocMin = Math.min(bar.open, bar.close);
      const high = Number.isFinite(bar.high) ? Math.max(ocMax, bar.high) : ocMax;
      const low = Number.isFinite(bar.low) ? Math.min(ocMin, bar.low) : ocMin;
      const safeBar = high === bar.high && low === bar.low ? bar : { ...bar, high, low };
      const last = r.bars?.[r.bars.length - 1];
      if (
        last &&
        last.time === safeBar.time &&
        last.open === safeBar.open &&
        last.high === safeBar.high &&
        last.low === safeBar.low &&
        last.close === safeBar.close &&
        last.volume === safeBar.volume
      ) {
        return;
      }
      const res = origUpdateBar(safeBar);
      if (r.liveEaseTime !== safeBar.time) {
        r.liveEaseTime = safeBar.time;
        r.liveEaseHigh = safeBar.high;
        r.liveEaseLow = safeBar.low;
        r.liveEaseClose = safeBar.close;
      }
      return res;
    };
  }

  // 1. Replace cramped 200-500 bar Reset/fitContent framing with ~115-125 readable candles
  if (typeof r.fitContent === 'function') {
    const origFit = r.fitContent.bind(r);
    r.fitContent = () => {
      if (!frameReadableView(chart)) origFit();
    };
  }
  if (typeof r.resetView === 'function') {
    const origReset = r.resetView.bind(r);
    r.resetView = () => {
      if (!frameReadableView(chart)) origReset();
    };
  }
  if (cell && typeof cell.resetView === 'function') {
    cell.resetView = () => {
      frameReadableView(chart);
    };
  }

  // 2. Cache DOMRect on input.el, r.plot, r.dataCanvas, and cell.host so 120Hz pointermove/wheel never forces layout
  const ac = new AbortController();
  const { signal } = ac;
  const cachedRects = new WeakMap();
  let rectEpoch = 1;
  const invalidateRect = () => {
    rectEpoch += 1;
  };

  const getCachedRect = (el, origFn) => {
    const now = performance.now();
    const hit = cachedRects.get(el);
    if (hit && hit.epoch === rectEpoch && now - hit.at < 350) return hit.rect;
    const rect = origFn.call(el);
    cachedRects.set(el, { rect, epoch: rectEpoch, at: now });
    return rect;
  };

  const hookRectCache = (el) => {
    if (!el || el.__ncRectCached) return;
    el.__ncRectCached = true;
    const origRect = el.getBoundingClientRect.bind(el);
    el.getBoundingClientRect = () => getCachedRect(el, origRect);
  };

  hookRectCache(r.input?.el);
  hookRectCache(r.plot);
  hookRectCache(r.dataCanvas);
  hookRectCache(cell?.host);

  if (r.input && typeof r.input.local === 'function') {
    const origLocal = r.input.local.bind(r.input);
    r.input.local = (e) => {
      const el = r.input.el;
      if (!el) return origLocal(e);
      const rect = el.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    if (r.dataCanvas) {
      r.dataCanvas.addEventListener('pointerenter', invalidateRect, { passive: true, signal });
      r.dataCanvas.addEventListener('pointerdown', invalidateRect, { passive: true, signal });
    }
    window.addEventListener('resize', invalidateRect, { passive: true, signal });
    window.addEventListener('scroll', invalidateRect, { capture: true, passive: true, signal });

    if (typeof r.syncSize === 'function') {
      const origSyncSize = r.syncSize.bind(r);
      r.syncSize = () => {
        invalidateRect();
        return origSyncSize();
      };
    }
  }

  // 2.5 Use crisp Retina DPR (capped at 2x so 4x fill-rate stays buttery-smooth during scroll/pan)
  if (r.coords && typeof r.coords.setSize === 'function') {
    const origCoordsSetSize = r.coords.setSize.bind(r.coords);
    r.coords.setSize = (w, h, rawDpr) => {
      const targetDpr = Math.max(1, Math.min(rawDpr || window.devicePixelRatio || 1, 2.0));
      if (r.dataCanvas && targetDpr !== rawDpr) {
        const pw = parseFloat(r.dataCanvas.style.width) || r.plot?.clientWidth || w;
        const ph = parseFloat(r.dataCanvas.style.height) || r.plot?.clientHeight || h;
        const bw = Math.max(1, Math.round(pw * targetDpr));
        const bh = Math.max(1, Math.round(ph * targetDpr));
        for (const c of [r.dataCanvas, r.backdropCanvas, r.volumeCanvas, r.vpvrCanvas, r.chromeCanvas, r.drawingsCanvas, r.cursorCanvas]) {
          if (c) {
            c.width = bw;
            c.height = bh;
          }
        }
        for (const l of r.extLayers || []) {
          if (l?.canvas) {
            l.canvas.width = bw;
            l.canvas.height = bh;
          }
        }
      }
      return origCoordsSetSize(w, h, targetDpr);
    };
    const nativeDpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2.0));
    if (Math.abs((r.coords.dpr || 1) - nativeDpr) > 0.05 && typeof r.syncSize === 'function') {
      r.syncSize();
    }
    try {
      const mql = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      mql?.addEventListener?.('change', () => r.syncSize?.(), { signal });
    } catch {}
  }

  // 2.6 Cache ctx.measureText widths on chrome, cursor, backdrop, and drawings 2D contexts (zero string concat GC)
  const installMeasureCache = (ctx) => {
    if (!ctx || ctx.__ncMeasureCached || typeof ctx.measureText !== 'function') return;
    ctx.__ncMeasureCached = true;
    const origMeasure = ctx.measureText.bind(ctx);
    const byFont = new Map();
    let totalEntries = 0;
    let lastFont = '';
    let lastFontMap = null;
    ctx.__ncClearMeasureCache = () => {
      byFont.clear();
      totalEntries = 0;
      lastFont = '';
      lastFontMap = null;
    };
    ctx.measureText = (text) => {
      const font = ctx.font || '';
      const str = typeof text === 'string' ? text : String(text);
      let fontMap;
      if (font === lastFont && lastFontMap) {
        fontMap = lastFontMap;
      } else {
        fontMap = byFont.get(font);
        if (!fontMap) {
          fontMap = new Map();
          byFont.set(font, fontMap);
        }
        lastFont = font;
        lastFontMap = fontMap;
      }
      const hit = fontMap.get(str);
      if (hit !== undefined) return hit;
      const res = origMeasure(str);
      if (totalEntries > 4000) {
        byFont.clear();
        totalEntries = 0;
        fontMap = new Map();
        byFont.set(font, fontMap);
        lastFont = font;
        lastFontMap = fontMap;
      }
      fontMap.set(str, res);
      totalEntries += 1;
      return res;
    };
  };
  installMeasureCache(r.chrome?.ctx);
  installMeasureCache(r.cursor?.ctx);
  installMeasureCache(r.userDrawings?.ctx);
  installMeasureCache(r.crosshairLayer?.ctx);
  installMeasureCache(r.backdropRenderer?.ctx);

  // Stop pointermove bubbling from dataCanvas up to cell.host (CellControls.onHostMove getBoundingClientRect) while dragging
  if (r.input?.el) {
    r.input.el.addEventListener(
      'pointermove',
      (e) => {
        if (r.input?.dragging) e.stopPropagation();
      },
      { passive: true, signal }
    );
  }

  // 3. Hide empty overlay canvases (vpvrCanvas, volumeCanvas, drawingsCanvas) from the GPU compositor
  const syncCanvasVisibility = () => {
    if (r.vpvrCanvas) {
      const showVpvr = Boolean(r.vpvrActive && !r.vpvrHidden);
      r.vpvrCanvas.style.display = showVpvr ? '' : 'none';
    }
    if (r.volumeCanvas) {
      const showVol = Boolean(r.volumeActive && !r.volumeHidden);
      r.volumeCanvas.style.display = showVol ? '' : 'none';
    }
    if (r.drawingsCanvas && r.userDrawings) {
      const udRef = r.userDrawings;
      const hasBars = Array.isArray(r.bars) && r.bars.length > 0;
      const shownCount = hasBars
        ? (typeof udRef.onScreen === 'function' ? udRef.onScreen().length : udRef.drawings.length)
        : 0;
      const needDraw =
        (hasBars && shownCount > 0) ||
        (hasBars && udRef.activeTool != null) ||
        udRef.measureMode ||
        udRef.eraserMode ||
        udRef.externalGhost != null ||
        Boolean(udRef.interaction?.isPlacing?.());
      r.drawingsCanvas.style.display = needDraw ? '' : 'none';
    }
  };

  let lastDispatchedReset = r.__ncLastAtReset;
  let resetNotifyTimer = 0;
  const dispatchResetNow = (nextAtReset) => {
    if (nextAtReset === lastDispatchedReset) return;
    lastDispatchedReset = nextAtReset;
    window.dispatchEvent(new CustomEvent('noobchart:nav-reset-sync', { detail: chart }));
  };
  r.__ncNotifyResetSync = (force = false) => {
    try {
      const now = performance.now();
      const nextAtReset = isChartAtResetPosition(chart);
      r.__ncLastAtReset = nextAtReset;
      if (force) {
        if (resetNotifyTimer) {
          clearTimeout(resetNotifyTimer);
          resetNotifyTimer = 0;
        }
        lastDispatchedReset = !nextAtReset;
        dispatchResetNow(nextAtReset);
        return;
      }
      if (nextAtReset === lastDispatchedReset) {
        if (resetNotifyTimer) {
          clearTimeout(resetNotifyTimer);
          resetNotifyTimer = 0;
        }
        return;
      }
      if (r.__ncInteractionUntil && now < r.__ncInteractionUntil) {
        if (!resetNotifyTimer) {
          resetNotifyTimer = setTimeout(() => {
            resetNotifyTimer = 0;
            if (signal.aborted) return;
            const curReset = isChartAtResetPosition(chart);
            r.__ncLastAtReset = curReset;
            dispatchResetNow(curReset);
          }, 140);
        }
        return;
      }
      dispatchResetNow(nextAtReset);
    } catch {}
  };
  signal.addEventListener('abort', () => {
    if (resetNotifyTimer) {
      clearTimeout(resetNotifyTimer);
      resetNotifyTimer = 0;
    }
  }, { once: true });

  if (r.coords && typeof r.coords.setViewport === 'function') {
    const origCoordsSetVp = r.coords.setViewport.bind(r.coords);
    r.coords.setViewport = (...args) => {
      const res = origCoordsSetVp(...args);
      if (r.__ncIsAnimating || r.input?.dragging) return res;
      r.__ncNotifyResetSync?.();
      return res;
    };
  }

  if (typeof r.set === 'function') {
    const origSet = r.set.bind(r);
    r.set = (k, v) => {
      const res = origSet(k, v);
      if (k === 'volume' || k === 'vpvr') syncCanvasVisibility();
      if (k === 'autoScale') r.__ncNotifyResetSync?.();
      return res;
    };
  }

  for (const fnName of ['beginPriceScale', 'priceScaleBy']) {
    if (typeof r[fnName] === 'function') {
      const origScaleFn = r[fnName].bind(r);
      r[fnName] = (...args) => {
        const res = origScaleFn(...args);
        r.__ncNotifyResetSync?.();
        return res;
      };
    }
  }

  // 4. Debounce emitViewportChange() (which triggers workspace dehydrate/localStorage)
  // while keeping the scroll-to-latest & reset button state responsive.
  let vpTimer = 0;
  if (typeof r.emitViewportChange === 'function') {
    const origEmitVp = r.emitViewportChange.bind(r);
    r.emitViewportChange = () => {
      r.updateScrollToRealtimeButton?.();
      r.__ncNotifyResetSync?.();
      r.__ncOnFastViewportMove?.();
      if (vpTimer) clearTimeout(vpTimer);
      vpTimer = setTimeout(() => {
        vpTimer = 0;
        origEmitVp();
      }, 360);
    };
  }

  // 5. Single-rAF crosshair move: coalesce burst pointermoves AND keep crosshair synced after scroll/pan/zoom
  let crossRaf = 0;
  let pendingCrossX = null;
  let pendingCrossY = null;
  let lastCrossSyncAt = 0;
  const origDestroyRenderer = typeof r.destroy === 'function' ? r.destroy.bind(r) : () => {};

  const resolveCrossCoords = () => {
    const inp = r.input;
    const lp = r.lastPointer || r.scene?.crosshair;
    if (inp && Number.isFinite(inp.cursorX) && Number.isFinite(inp.cursorY)) {
      return { x: inp.cursorX, y: inp.cursorY };
    }
    if (lp && Number.isFinite(lp.x) && Number.isFinite(lp.y)) {
      return { x: lp.x, y: lp.y };
    }
    return null;
  };

  r.__ncSetPointerForCrosshair = (x, y) => {
    if (!r.coords || !Number.isFinite(x) || !Number.isFinite(y)) return;
    if (r.input) {
      r.input.cursorX = x;
      r.input.cursorY = y;
    }
    const inData = x >= 0 && y >= 0 && x <= r.coords.width && y <= r.coords.height;
    if (inData) {
      r.scene.crosshair = { x, y };
      r.lastPointer = { x, y };
    } else if (!r.input?.dragging) {
      r.scene.crosshair = null;
      r.lastPointer = null;
    }
  };

  r.__ncRefreshCrosshairAtPointer = (opts = {}) => {
    if (!r.coords || r.coords.barCount === 0) {
      if (r.externalCross) r.renderCrosshairLayer?.();
      return;
    }
    const ptr = resolveCrossCoords();
    if (!ptr) {
      if (r.externalCross) r.renderCrosshairLayer?.();
      return;
    }
    const { x, y } = ptr;
    const inData = x >= 0 && y >= 0 && x <= r.coords.width && y <= r.coords.height;
    if (inData) {
      r.scene.crosshair = { x, y };
      r.lastPointer = { x, y };
    } else if (!r.input?.dragging) {
      r.scene.crosshair = null;
    }
    r.renderCrosshairLayer?.();

    // Update hoverLogical & emit crosshairCbs so time/price/OHLC & multi-pane synced crosshairs move to the scrolled bar
    const now = performance.now();
    const shouldEmit = !opts.skipAnimator || now - lastCrossSyncAt >= 32;
    if (inData && shouldEmit) {
      lastCrossSyncAt = now;
      const logical = Math.round(r.coords.xToLogical(x));
      const onBar = logical >= 0 && logical < r.coords.barCount;
      const time = onBar ? r.coords.logicalToTime(logical) : null;
      const pane = r.paneNodeAtY?.(y) ?? null;
      const price = pane ? r.coords.yToPrice(y, pane.scale, pane.bounds) : null;
      r.hoverLogical = onBar ? logical : null;
      if (r.crosshairCbs && r.crosshairCbs.size > 0) {
        const bar = onBar ? r.bars?.[logical] : void 0;
        const ohlc = bar ? { time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume } : null;
        const ev = { time, price, paneKind: pane?.kind ?? null, paneId: pane?.id ?? null, values: new Map(), ohlc };
        for (const cb of r.crosshairCbs) {
          try { cb(ev); } catch {}
        }
      }
    } else if (!inData && !opts.skipAnimator) {
      r.hoverLogical = null;
    }
  };

  if (typeof r.handlePointerMove === 'function') {
    const origCrossMove = r.handlePointerMove.bind(r);

    r.handlePointerMove = (x, y) => {
      if (x === null || y === null) {
        if (crossRaf) {
          cancelAnimationFrame(crossRaf);
          crossRaf = 0;
        }
        pendingCrossX = pendingCrossY = null;
        return origCrossMove(x, y);
      }
      // During active data drag-pan, update crosshair coordinates AND paint cursor canvas cleanly on VSync
      if (r.input?.dragging && r.input?.region === 'data') {
        const inData = r.coords ? (x >= 0 && y >= 0 && x <= r.coords.width && y <= r.coords.height) : true;
        r.scene.crosshair = inData ? { x, y } : null;
        r.lastPointer = inData ? { x, y } : null;
        if (!dragRaf) {
          r.renderCrosshairLayer?.();
        }
        return;
      }
      pendingCrossX = x;
      pendingCrossY = y;
      if (!crossRaf) {
        crossRaf = requestAnimationFrame(() => {
          crossRaf = 0;
          const px = pendingCrossX;
          const py = pendingCrossY;
          pendingCrossX = pendingCrossY = null;
          if (px !== null && py !== null) {
            origCrossMove(px, py);
            // Flush crosshair/chrome immediately inside this rAF so it never waits an extra VSync frame
            if (
              r.scheduler &&
              r.scheduler.handle !== null &&
              typeof r.scheduler.flushNow === 'function' &&
              (!r.animator?.active || r.scheduler.level <= 2)
            ) {
              r.scheduler.flushNow(0);
            }
          }
        });
      }
    };
  }

  // 6. Deduplicate & rate-limit Statusline OHLC DOM rebuilds (avoiding forced scrollWidth reflows on hover)
  const sl = cell?.statusline;
  if (sl && typeof sl.render === 'function') {
    const origSlRender = sl.render.bind(sl);
    const origSlFit = typeof sl.fit === 'function' ? sl.fit.bind(sl) : null;
    let lastSlKey = '';
    let lastSlRenderAt = 0;
    let slTrailingTimer = 0;
    const resetSlKey = () => {
      lastSlKey = '';
    };

    if (origSlFit) {
      let lastFitKey = '';
      let lastFitAt = 0;
      let deferredFitTimer = 0;
      sl.fit = () => {
        const now = performance.now();
        if (r.input?.dragging || (r.__ncInteractionUntil && now < r.__ncInteractionUntil)) {
          sl.fitKey = typeof sl.widthKey === 'function' ? sl.widthKey() : sl.fitKey;
          if (typeof sl.renderValues === 'function') sl.renderValues();
          if (!deferredFitTimer) {
            deferredFitTimer = setTimeout(() => {
              deferredFitTimer = 0;
              if (!signal.aborted) sl.fit();
            }, 200);
          }
          return;
        }
        const wKey = typeof sl.widthKey === 'function' ? String(sl.widthKey()) : '';
        if (sl._ncLastFitAt !== 0 && wKey && wKey === lastFitKey && now - lastFitAt < 250) {
          if (typeof sl.renderValues === 'function') sl.renderValues();
          else origSlRender();
          return;
        }
        lastFitKey = wKey;
        lastFitAt = now;
        origSlFit();
      };
      signal.addEventListener('abort', () => {
        if (deferredFitTimer) {
          clearTimeout(deferredFitTimer);
          deferredFitTimer = 0;
        }
      }, { once: true });
    }

    const flushSl = () => {
      slTrailingTimer = 0;
      if (r.input?.dragging && r.input?.region === 'data') return;
      const bar = sl.hoverBar ?? sl.lastBar;
      const hidden = sl.menuHooks ? !sl.menuHooks.chartVisible() : sl.chartHidden;
      const key = bar
        ? `${bar.time}|${bar.open}|${bar.high}|${bar.low}|${bar.close}|${hidden ? 1 : 0}|${sl.layout?.level || ''}|${sl.readout || ''}`
        : `empty|${hidden ? 1 : 0}|${sl.readout || ''}`;
      if (key === lastSlKey && sl.ohlcEl?.childElementCount > 0) return;
      lastSlKey = key;
      lastSlRenderAt = performance.now();
      if (sl.fitKey != null && typeof sl.renderValues === 'function') {
        if (sl.menuHooks && typeof sl.setChartHidden === 'function') {
          sl.setChartHidden(!sl.menuHooks.chartVisible());
        }
        sl.renderValues();
      } else {
        origSlRender();
      }
    };

    sl.render = () => {
      if (r.input?.dragging && r.input?.region === 'data') return;
      const now = performance.now();
      const interacting = Boolean(r.__ncInteractionUntil && now < r.__ncInteractionUntil);
      const minGap = interacting ? 105 : 48;
      if (now - lastSlRenderAt >= minGap) {
        if (slTrailingTimer) {
          clearTimeout(slTrailingTimer);
          slTrailingTimer = 0;
        }
        flushSl();
      } else if (!slTrailingTimer) {
        slTrailingTimer = setTimeout(flushSl, interacting ? 110 : 50);
      }
    };

    signal.addEventListener('abort', () => {
      if (slTrailingTimer) {
        clearTimeout(slTrailingTimer);
        slTrailingTimer = 0;
      }
    });

    for (const fnName of ['setSymbol', 'setDirectionColors', 'setPartVisible', 'setMeta', 'setPriceTick', 'setLayoutMode', 'setReplaying']) {
      if (typeof sl[fnName] === 'function') {
        const origFn = sl[fnName].bind(sl);
        sl[fnName] = (...args) => {
          resetSlKey();
          return origFn(...args);
        };
      }
    }
  }

  // 7. Optimize userDrawings layer: O(1) idle bypass, 1x/rAF placing move + immediate flush
  const ud = r.userDrawings;
  let cancelUdRaf = () => {};

  if (ud && !ud[OPTIMIZED]) {
    ud[OPTIMIZED] = true;

    // Render all user drawings on the lightweight 2D overlay canvas instead of
    // interleaving them into WebGL slices (which would call prepareSlices +
    // gl.texImage2D on a full-plot canvas every zoom/pan frame).
    ud.sliceCache?.clear?.();
    ud.sliced?.clear?.();
    ud.isInterleaved = () => false;
    ud.prepareSlices = () => new Map();

    const origRender = ud.render.bind(ud);
    const origPointerMove = ud.pointerMove.bind(ud);
    const origPointerDown = ud.pointerDown.bind(ud);
    const origPointerUp = ud.pointerUp.bind(ud);
    const origClearHover = ud.clearHover.bind(ud);
    const origUpdateHover = ud.updateHover.bind(ud);
    const origCursorAt = ud.cursorAt.bind(ud);
    const origEmitDraft = ud.emitDraft.bind(ud);
    const origSetActiveTool = ud.setActiveTool?.bind(ud);
    const origSyncDrawings = ud.syncDrawings?.bind(ud);
    const origDestroyUd = ud.destroy.bind(ud);

    let inFlush = false;
    let moveRaf = 0;
    let pendingMoveArgs = null;
    let renderDirty = false;

    let lastHoverAt = 0;
    let lastHoverX = NaN;
    let lastHoverY = NaN;
    let lastHoverMod = false;
    let lastCursorX = NaN;
    let lastCursorY = NaN;
    let lastCursorAt = 0;
    let lastCursorVal = null;

    const flushPendingMove = () => {
      if (moveRaf) {
        cancelAnimationFrame(moveRaf);
        moveRaf = 0;
      }
      if (pendingMoveArgs) {
        const args = pendingMoveArgs;
        pendingMoveArgs = null;
        inFlush = true;
        renderDirty = false;
        try {
          origPointerMove(...args);
        } finally {
          inFlush = false;
        }
        if (renderDirty) {
          renderDirty = false;
          syncCanvasVisibility();
          origRender();
        }
      }
    };

    cancelUdRaf = () => {
      if (moveRaf) {
        cancelAnimationFrame(moveRaf);
        moveRaf = 0;
      }
      pendingMoveArgs = null;
      renderDirty = false;
    };

    ud.render = () => {
      if (inFlush) {
        renderDirty = true;
        return;
      }
      syncCanvasVisibility();
      if (r.drawingsCanvas && r.drawingsCanvas.style.display === 'none') {
        if (ud.__ncClearedEmpty) return;
        ud.__ncClearedEmpty = true;
        origRender();
        return;
      }
      ud.__ncClearedEmpty = false;
      origRender();
    };

    if (origSetActiveTool) {
      ud.setActiveTool = (...args) => {
        const res = origSetActiveTool(...args);
        syncCanvasVisibility();
        return res;
      };
    }

    if (origSyncDrawings) {
      ud.syncDrawings = (...args) => {
        const res = origSyncDrawings(...args);
        syncCanvasVisibility();
        return res;
      };
    }

    ud.emitDraft = (ghost) => {
      if (!isDrawingsSyncActive?.()) {
        if (!ghost && ud.lastDraftKey != null) {
          ud.lastDraftKey = null;
          ud.intentCb?.({ kind: 'draft', doc: null });
        }
        return;
      }
      origEmitDraft(ghost);
    };

    ud.cursorAt = (x, y) => {
      if (ud.eraserMode) return 'pointer';
      if (ud.activeTool != null || ud.drawings.length === 0 || (r.input?.dragging && r.input?.region !== 'drawing')) return null;
      const now = performance.now();
      if (now - lastCursorAt < 28 && Math.abs(x - lastCursorX) < 3 && Math.abs(y - lastCursorY) < 3) {
        return lastCursorVal;
      }
      lastCursorAt = now;
      lastCursorX = x;
      lastCursorY = y;
      lastCursorVal = origCursorAt(x, y);
      return lastCursorVal;
    };

    ud.updateHover = (x, y, mod = false) => {
      if (ud.drawings.length === 0 && ud.hoveredId == null) return;
      const now = performance.now();
      const movedFast = Math.abs(x - lastHoverX) + Math.abs(y - lastHoverY);
      if (mod === lastHoverMod && now - lastHoverAt < 28 && movedFast < 20) return;
      lastHoverAt = now;
      lastHoverX = x;
      lastHoverY = y;
      lastHoverMod = mod;
      origUpdateHover(x, y, mod);
    };

    ud.pointerMove = (x, y, snap, shiftKey, mod) => {
      // Fast O(1) bypass when canvas has zero drawings and no tool/mode is armed,
      // or while the user is actively dragging the chart viewport itself.
      if (
        (r.input?.dragging && r.input?.region !== 'drawing') ||
        (ud.activeTool == null &&
        ud.hoveredId == null &&
        ud.drawings.length === 0 &&
        !ud.eraserMode &&
        !ud.measureMode &&
        !ud.interaction?.isPlacing?.() &&
        !ud.interaction?.isDragging?.())
      ) {
        return;
      }

      pendingMoveArgs = [x, y, snap, shiftKey, mod];
      if (!moveRaf) {
        moveRaf = requestAnimationFrame(() => {
          moveRaf = 0;
          flushPendingMove();
        });
      }
    };

    ud.pointerDown = (...args) => {
      cancelUdRaf();
      lastCursorAt = 0;
      syncCanvasVisibility();
      return origPointerDown(...args);
    };

    ud.pointerUp = (...args) => {
      flushPendingMove();
      lastCursorAt = 0;
      const res = origPointerUp(...args);
      syncCanvasVisibility();
      return res;
    };

    ud.clearHover = () => {
      cancelUdRaf();
      lastHoverAt = 0;
      lastHoverX = NaN;
      lastHoverY = NaN;
      lastCursorAt = 0;
      lastCursorVal = null;
      origClearHover();
    };

    ud.destroy = () => {
      cancelUdRaf();
      origDestroyUd();
    };
  }

  // 8. Smooth VSync 1x/rAF pointer drag-pan + TradingView scaleTo time-axis + capture-phase Se/ts kinetic fling
  let dragRaf = 0;
  let pendingDragVp = null;
  if (r.input?.deps && typeof r.input.deps.apply === 'function') {
    const origDepsApply = r.input.deps.apply;
    const cancelDragRaf = () => {
      if (dragRaf) {
        cancelAnimationFrame(dragRaf);
        dragRaf = 0;
      }
      pendingDragVp = null;
    };

    r.input.deps.apply = (vp) => {
      const inp = r.input;
      if (!inp.dragging || !inp.moved || (inp.region !== 'data' && inp.region !== 'time')) {
        cancelDragRaf();
        return origDepsApply(vp);
      }
      // Exact TradingView TimeScale.scaleTo proportional anchor on horizontal time-axis drag
      let nextVp = vp;
      if (inp.region === 'time' && Number.isFinite(inp.cursorX) && Number.isFinite(inp.startX) && Number.isFinite(inp.startBarSpacing)) {
        const w = r.coords?.width || 1200;
        const t = Math.max(12, Math.min(w, w - inp.cursorX));
        const i = Math.max(12, Math.min(w, w - inp.startX));
        nextVp = { barSpacing: inp.startBarSpacing * (t / i), rightOffset: inp.startRightOffset };
      }
      pendingDragVp = nextVp;
      if (!dragRaf) {
        dragRaf = requestAnimationFrame(() => {
          dragRaf = 0;
          const next = pendingDragVp;
          pendingDragVp = null;
          if (next) applyImmediatePan(r, next, { skipAnimator: true });
        });
      }
    };

    const dragTarget = r.input.el || r.dataCanvas;
    if (dragTarget) {
      const flingCtrl = createTvDragFlingController(r, () => r.__scrollMode === null);
      r.__ncFlingCtrl = flingCtrl;
      let trackingDrag = false;
      let sawMove = false;
      dragTarget.addEventListener(
        'pointerdown',
        (e) => {
          flingCtrl.stop();
          trackingDrag = false;
          sawMove = false;
          // Run right after Vela's onDown updates region OR inspect coords directly in capture?
          // Use queueMicrotask / capture check on move so capture pointerup still sees trackingDrag!
          queueMicrotask(() => {
            if (r.input?.dragging && r.input?.region === 'data') {
              trackingDrag = true;
              flingCtrl.begin(e, e.pointerType === 'touch');
            }
          });
        },
        { capture: true, passive: true, signal }
      );
      dragTarget.addEventListener(
        'pointermove',
        (e) => {
          if (!r.input?.dragging || r.input?.region !== 'data') return;
          if (!trackingDrag) {
            trackingDrag = true;
            flingCtrl.begin(e, e.pointerType === 'touch');
          }
          if (r.input.moved) sawMove = true;
          flingCtrl.addMove(e);
        },
        { capture: true, passive: true, signal }
      );
      dragTarget.addEventListener(
        'pointerup',
        (e) => {
          const inp = r.input;
          const wasData = trackingDrag && inp?.region === 'data' && (sawMove || inp.moved);
          const wasTouch = e.pointerType === 'touch';
          trackingDrag = false;
          sawMove = false;
          if (wasData && wasTouch && inp) {
            // Prevent Vela's internal touch vx fling from racing TradingView ts kinetic fling
            inp.vx = 0;
          }
          if (pendingDragVp) {
            const next = pendingDragVp;
            cancelDragRaf();
            applyImmediatePan(r, next);
          } else if (wasData) {
            r.__ncRefreshCrosshairAtPointer?.();
            r.emitViewportChange?.();
          }
          r.updateLegendValues?.();
          if (wasData && r.animPan?.on) {
            queueMicrotask(() => flingCtrl.release(e));
          }
        },
        { capture: true, passive: true, signal }
      );
      dragTarget.addEventListener('pointercancel', () => {
        trackingDrag = false;
        sawMove = false;
        flingCtrl.stop();
        cancelDragRaf();
      }, { capture: true, passive: true, signal });
    }
  }

  r.destroy = () => {
    ac.abort();
    r.__ncFlingCtrl?.stop?.();
    r.__ncFlingCtrl = null;
    r.__ncChartRef = null;
    r.__ncNotifyResetSync = null;
    r.__ncSetPointerForCrosshair = null;
    r.__ncRefreshCrosshairAtPointer = null;
    r.__ncOnFastViewportMove = null;
    r.chrome?.ctx?.__ncClearMeasureCache?.();
    r.cursor?.ctx?.__ncClearMeasureCache?.();
    r.userDrawings?.ctx?.__ncClearMeasureCache?.();
    r.crosshairLayer?.ctx?.__ncClearMeasureCache?.();
    r.backdropRenderer?.ctx?.__ncClearMeasureCache?.();
    if (dragRaf) {
      cancelAnimationFrame(dragRaf);
      dragRaf = 0;
    }
    pendingDragVp = null;
    if (crossRaf) {
      cancelAnimationFrame(crossRaf);
      crossRaf = 0;
    }
    if (vpTimer) {
      clearTimeout(vpTimer);
      vpTimer = 0;
    }
    cancelUdRaf();
    origDestroyRenderer();
  };

  syncCanvasVisibility();

  // 8.5 Bold main round price numbers only — preserve 100% uniform Vela price ticks so horizontal gridlines & labels NEVER flash or jump
  if (typeof chart?.renderer?.set === 'function') {
    const pBuf = [];
    const dBuf = [];
    let lastDefaultsRef = null;
    let lastTicksOut = null;
    chart.renderer.set('priceAxisTicks', ({ defaults }) => {
      if (!Array.isArray(defaults) || defaults.length < 3) return defaults;
      if (defaults === lastDefaultsRef && lastTicksOut) return lastTicksOut;
      pBuf.length = 0;
      for (let i = 0; i < defaults.length; i += 1) {
        const p = defaults[i]?.price;
        if (Number.isFinite(p)) pBuf.push(p);
      }
      if (pBuf.length < 3) return defaults;
      pBuf.sort((a, b) => a - b);
      dBuf.length = 0;
      for (let i = 1; i < pBuf.length; i += 1) {
        const d = pBuf[i] - pBuf[i - 1];
        if (d > 0) dBuf.push(d);
      }
      if (!dBuf.length) return defaults;
      dBuf.sort((a, b) => a - b);
      const step = dBuf[dBuf.length >> 1];
      const mag = Math.pow(10, Math.floor(Math.log10(step)));
      const norm = step / mag;
      // 1 -> 5x (e.g. 0.01 -> 0.05), 2 -> 5x (0.02 -> 0.10), 5 -> 2x (0.05 -> 0.10)
      const majorStep = norm <= 2.5 ? step * 5 : step * 2;
      const tol = majorStep * 1e-4;
      const out = new Array(defaults.length);
      for (let i = 0; i < defaults.length; i += 1) {
        const t = defaults[i];
        const nearest = Math.round(t.price / majorStep) * majorStep;
        const maj = Math.abs(t.price - nearest) <= tol ? true : undefined;
        out[i] = t.major === maj ? t : { ...t, major: maj };
      }
      lastDefaultsRef = defaults;
      lastTicksOut = out;
      return out;
    });
  }
}
