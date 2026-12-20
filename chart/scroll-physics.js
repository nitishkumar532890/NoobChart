import { getNativeRenderer, applyImmediatePan } from './perf-optimizer.js';

const PRICE_AXIS_GUARD_PX = 76;
const TIME_AXIS_GUARD_PX = 34;
const WHEEL_PRICE_DRAG_PX = 0.25;
const MIN_BAR_SPACING = 1.0;
const MIN_VISIBLE_BARS = 14;
const MAX_BAR_SPACING_CAP = 96;
// TradingView v1.4 Direct 1:1 Fast-Zoom Physics (based strictly on v1.3):
// - Be + Ve: 100ms reset, 3x orthogonal axis lock, deltaMode scaling
// - Direct 1:1 VSync wheel zoom tuned to TradingView (~14% per notch, 0.135 gain, zero runaway tail, zero Y-axis bounce)
// - Direct mouse drag stop (kineticScroll: { mouse: false, touch: true }) so mouse never jumps past release
// - Large-screen max barSpacing cap (<= 96px) + _calculateMinBarSpacing (1.0) & zero blank left void
const WHEEL_ZOOM_STEP_GAIN = 0.088;
const WHEEL_ZOOM_MAX_STEP_LOG = 0.36;
const MOUSE_FLING_ENABLED = true;
const MOUSE_FLING_DECAY = 0.018;
const MOUSE_FLING_MIN_SPEED = 0.14;
const MOUSE_FLING_STALE_MS = 65;
const MOUSE_FLING_EMA_PREV = 0.55;
const TOUCH_FLING_MIN_SPEED = 0.2;
const TOUCH_FLING_MAX_SPEED = 7.0;
const TOUCH_FLING_DAMP = 0.997;
const TOUCH_FLING_MIN_DELTA_PX = 15;

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

export const TAKEPROFIT_SCROLL_CONFIG = Object.freeze({
  id: 'tradingview_v1_4_direct',
  label: 'TradingView v1.4 Direct 1:1',
  wheelPanPx: 130,
  pinchScaleGain: 2.05,
  priceAxisGain: 0.22,
  rightBarStaysOnScroll: true,
  animations: Object.freeze({ zoom: 0, pan: 0, scroll: 120, autoscale: 0, liveBar: 0, intro: false }),
});

export function resolveScrollMode() {
  return TAKEPROFIT_SCROLL_CONFIG;
}

export function getRendererAnimations(isReducedMotion) {
  if (isReducedMotion) return false;
  return { ...TAKEPROFIT_SCROLL_CONFIG.animations, liveBar: 0, intro: false };
}

export function applyScrollModeToChart(chart, isReducedMotion) {
  const native = getNativeRenderer(chart);
  if (native) native.__scrollMode = isReducedMotion ? null : TAKEPROFIT_SCROLL_CONFIG;
  const r = chart?.renderer;
  if (!r?.set) return;
  const anim = getRendererAnimations(isReducedMotion);
  if (anim === false) {
    r.set('animZoom', 0);
    r.set('animPan', 0);
    r.set('animScroll', 0);
    r.set('animAutoscale', 0);
    r.set('animLiveBar', 0);
    return;
  }
  r.set('animZoom', anim.zoom);
  r.set('animPan', anim.pan);
  r.set('animScroll', anim.scroll);
  r.set('animAutoscale', anim.autoscale);
  r.set('animLiveBar', 0);
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

/** TradingView `Ve` + `Be`: 100ms rolling 3x orthogonal axis lock & deltaMode scaling. */
function createTvWheelNormalizer() {
  let totalDeltaX = 0;
  let totalDeltaY = 0;
  let prevWheelTime = 0;

  return {
    reset() {
      totalDeltaX = 0;
      totalDeltaY = 0;
      prevWheelTime = 0;
    },
    process(event, shiftHeld) {
      const ts = event.timeStamp || performance.now();
      if (ts - prevWheelTime > 100) {
        totalDeltaX = 0;
        totalDeltaY = 0;
      }
      const swap = !isMac && shiftHeld;
      let dx = swap ? -event.deltaY : event.deltaX;
      let dy = swap ? event.deltaX : event.deltaY;
      totalDeltaX += dx;
      totalDeltaY += dy;
      prevWheelTime = ts;

      if (totalDeltaX !== 0 && totalDeltaY !== 0) {
        if (Math.abs(totalDeltaX) >= 3 * Math.abs(totalDeltaY)) dy = 0;
        if (Math.abs(totalDeltaY) >= 3 * Math.abs(totalDeltaX)) dx = 0;
      }

      dx /= 100;
      dy /= 100;
      switch (event.deltaMode) {
        case WheelEvent.DOM_DELTA_PAGE:
          dx *= 120;
          dy *= 120;
          break;
        case WheelEvent.DOM_DELTA_LINE:
          dx *= 32;
          dy *= 32;
          break;
      }
      return { deltaX: dx, deltaY: dy };
    },
  };
}

/**
 * TradingView `Se` (mouse) / `ts` (touch) fling velocity tracker & zero-overhead rAF controller.
 */
export function createTvDragFlingController(r, getReducedMotion) {
  let samples = [];
  let speed = null;
  let lastSample = null;
  let flingRaf = 0;
  let isTouchDrag = false;
  let maxSpeed = 1.2;

  function stopFling() {
    if (flingRaf) {
      cancelAnimationFrame(flingRaf);
      flingRaf = 0;
    }
    r.__ncIsAnimating = false;
  }

  return {
    stop: stopFling,
    begin(event, touchFlag) {
      stopFling();
      isTouchDrag = Boolean(touchFlag);
      samples = [];
      speed = null;
      lastSample = { x: event.clientX, t: event.timeStamp || performance.now() };
      const width = r.coords?.width || 1200;
      maxSpeed = isTouchDrag ? TOUCH_FLING_MAX_SPEED : Math.min(3, width / 1000);
      samples.push(lastSample);
    },
    addMove(event) {
      const x = event.clientX;
      const t = event.timeStamp || performance.now();
      if (!lastSample) {
        lastSample = { x, t };
        return;
      }
      if (isTouchDrag && Math.abs(x - lastSample.x) < TOUCH_FLING_MIN_DELTA_PX && t !== lastSample.t) return;
      const dt = Math.max(8, t - lastSample.t);
      const inst = clamp((x - lastSample.x) / dt, -maxSpeed, maxSpeed);
      speed = speed === null ? inst : MOUSE_FLING_EMA_PREV * speed + (1 - MOUSE_FLING_EMA_PREV) * inst;
      lastSample = { x, t };
      samples.push(lastSample);
      if (samples.length > 10) samples.shift();
    },
    release(event) {
      stopFling();
      if (!isTouchDrag && !MOUSE_FLING_ENABLED) {
        samples = [];
        return;
      }
      if (getReducedMotion?.() || !r.coords || !r.coords.width || r.coords.barCount === 0) {
        samples = [];
        return;
      }
      const nowT = event.timeStamp || performance.now();
      if (!lastSample || nowT - lastSample.t > MOUSE_FLING_STALE_MS) {
        samples = [];
        return;
      }
      if (isTouchDrag && samples.length < 2) {
        samples = [];
        return;
      }

      const v0 = speed ?? 0;
      const minV = isTouchDrag ? TOUCH_FLING_MIN_SPEED : MOUSE_FLING_MIN_SPEED;
      const decay = isTouchDrag ? -Math.log(TOUCH_FLING_DAMP) : MOUSE_FLING_DECAY;
      if (Math.abs(v0) < minV) {
        samples = [];
        return;
      }

      const startT = performance.now();
      const duration = Math.log(Math.abs(v0) / minV) / decay;
      const startVp = r.coords.getViewport();
      const pitch = startVp.barSpacing * (r.coords.spacingScale || 1);
      if (!(pitch > 0) || !(duration > 4)) {
        if (samples.length) r.emitViewportChange?.();
        samples = [];
        return;
      }

      const startRO = startVp.rightOffset;
      let prevT = startT;
      r.__ncIsAnimating = true;
      const step = (now) => {
        const dtMs = Math.max(0, now - prevT);
        prevT = now;
        const elapsed = Math.min(duration, Math.max(0, now - startT));
        const dispPx = v0 * (1 - Math.exp(-decay * elapsed)) / decay;
        const targetRO = startRO - dispPx / pitch;
        const active = elapsed < duration;
        if (!active) r.__ncIsAnimating = false;
        applyImmediatePan(
          r,
          { barSpacing: r.coords.getViewport().barSpacing, rightOffset: targetRO },
          { skipAnimator: active, dtMs: dtMs || 16.67 }
        );
        if (active) {
          flingRaf = requestAnimationFrame(step);
        } else {
          flingRaf = 0;
          r.emitViewportChange?.();
        }
      };
      flingRaf = requestAnimationFrame(step);
    },
  };
}

/**
 * Attach TradingView v1.1 Lite wheel zoom, orthogonal pan lock, pinch zoom, and drag fling.
 */
export function attachChartScrollPhysics(host, {
  getWorkspace,
  isChartLoaded,
}) {
  const ac = new AbortController();
  const { signal } = ac;
  const normalizer = createTvWheelNormalizer();
  let isShiftDown = false;
  let isAltDown = false;
  let isCtrlDown = false;
  let isMetaDown = false;

  const rectCache = new WeakMap();
  let rectEpoch = 1;
  const bumpEpoch = () => {
    rectEpoch += 1;
  };
  window.addEventListener('resize', bumpEpoch, { passive: true, signal });
  window.addEventListener('scroll', bumpEpoch, { capture: true, passive: true, signal });

  function getCanvasRect(canvas) {
    const now = performance.now();
    const hit = rectCache.get(canvas);
    if (hit && hit.epoch === rectEpoch && now - hit.at < 350) return hit.rect;
    const rect = canvas.getBoundingClientRect();
    rectCache.set(canvas, { rect, epoch: rectEpoch, at: now });
    return rect;
  }

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Shift' || event.shiftKey) isShiftDown = true;
    if (event.key === 'Alt' || event.altKey) isAltDown = true;
    if (event.key === 'Control' || event.ctrlKey) isCtrlDown = true;
    if (event.key === 'Meta' || event.metaKey) isMetaDown = true;
  }, { capture: true, passive: true, signal });

  window.addEventListener('keyup', (event) => {
    if (event.key === 'Shift' || !event.shiftKey) isShiftDown = false;
    if (event.key === 'Alt' || !event.altKey) isAltDown = false;
    if (event.key === 'Control' || !event.ctrlKey) isCtrlDown = false;
    if (event.key === 'Meta' || !event.metaKey) isMetaDown = false;
  }, { capture: true, passive: true, signal });

  window.addEventListener('blur', () => {
    isShiftDown = false;
    isAltDown = false;
    isCtrlDown = false;
    isMetaDown = false;
    normalizer.reset();
  }, { passive: true, signal });

  let pendingZoomR = null;
  let pendingZoomLog = 0;
  let pendingZoomPoint = 0;
  let pendingZoomAnchor = false;
  let zoomRaf = 0;
  let pendingPanR = null;
  let pendingPanDx = 0;
  let panRaf = 0;

  function stopZoomAnim() {
    if (zoomRaf) {
      cancelAnimationFrame(zoomRaf);
      zoomRaf = 0;
    }
    if (pendingZoomR) pendingZoomR.__ncIsAnimating = false;
    pendingZoomR = null;
    pendingZoomLog = 0;
  }

  function stopAllChartMotion(r) {
    stopZoomAnim();
    if (r) r.__ncIsAnimating = false;
    r?.__ncFlingCtrl?.stop?.();
  }

  function minBarSpacingFor(r) {
    const w = r.coords?.width || 1200;
    const scale = r.coords?.spacingScale || 1;
    const n = Math.max(1, r.coords?.barCount || 1);
    if (n >= 20 && w > 0) {
      const ro = Math.max(0, Math.min(12, r.coords?.getViewport?.()?.rightOffset ?? 10));
      const voidFloor = Math.min(18, w / (Math.max(1, n - 1 + ro) * scale));
      return Math.max(MIN_BAR_SPACING, voidFloor);
    }
    return MIN_BAR_SPACING;
  }

  function maxBarSpacingFor(r) {
    const w = r.coords?.width || 1200;
    const scale = r.coords?.spacingScale || 1;
    // Proportional large-screen ceiling so wide monitors stay crisp without huge jumpy candle steps
    return Math.max(minBarSpacingFor(r), Math.min(MAX_BAR_SPACING_CAP, w / (MIN_VISIBLE_BARS * scale)));
  }

  function flushWheelZoom() {
    zoomRaf = 0;
    const r = pendingZoomR;
    const logDelta = pendingZoomLog;
    const zoomPoint = pendingZoomPoint;
    const useCursorAnchor = pendingZoomAnchor;
    pendingZoomR = null;
    pendingZoomLog = 0;
    if (!r?.coords || !r.coords.width || r.coords.barCount === 0 || logDelta === 0) return;

    const w = r.coords.width;
    const scale = r.coords.spacingScale || 1;
    const vp = r.coords.getViewport();
    const curBS = vp.barSpacing;
    const clampedLog = clamp(logDelta, -WHEEL_ZOOM_MAX_STEP_LOG, WHEEL_ZOOM_MAX_STEP_LOG);
    const rawTarget = clamp(curBS * Math.exp(clampedLog), minBarSpacingFor(r), maxBarSpacingFor(r));
    const anchorLogical = useCursorAnchor ? r.coords.xToLogical(zoomPoint) : NaN;
    const nextBS = r.clampViewport(rawTarget, vp.rightOffset).barSpacing;

    let nextRO = vp.rightOffset;
    const pitch = nextBS * scale;
    if (useCursorAnchor && Number.isFinite(anchorLogical) && pitch > 0) {
      nextRO = anchorLogical + (w - zoomPoint) / pitch - (r.coords.barCount - 1);
    }

    if (pendingPanR === r && pendingPanDx !== 0 && pitch > 0) {
      nextRO += (pendingPanDx * TAKEPROFIT_SCROLL_CONFIG.wheelPanPx) / pitch;
      pendingPanR = null;
      pendingPanDx = 0;
      if (panRaf) {
        cancelAnimationFrame(panRaf);
        panRaf = 0;
      }
    }

    r.__ncIsAnimating = false;
    applyImmediatePan(
      r,
      { barSpacing: nextBS, rightOffset: nextRO },
      { skipAnimator: false, dtMs: 16.67 }
    );
  }

  function addWheelZoomStep(r, scaleStep, localX, forceFocusedZoom) {
    if (!r?.coords || !r.coords.width || r.coords.barCount === 0 || scaleStep === 0) return;
    r.__ncFlingCtrl?.stop?.();
    r.userDrawings?.clearTransient?.();

    const w = r.coords.width;
    const zoomPoint = clamp(localX, 1, Math.max(1, w - 2));
    const useCursorAnchor = Boolean(forceFocusedZoom);

    if (pendingZoomR && pendingZoomR !== r) {
      pendingZoomLog = 0;
    }
    pendingZoomR = r;
    pendingZoomPoint = zoomPoint;
    pendingZoomAnchor = useCursorAnchor;
    pendingZoomLog += scaleStep * WHEEL_ZOOM_STEP_GAIN;

    if (r.__scrollMode === null) {
      if (zoomRaf) {
        cancelAnimationFrame(zoomRaf);
        zoomRaf = 0;
      }
      flushWheelZoom();
      return;
    }

    if (!zoomRaf) {
      zoomRaf = requestAnimationFrame(flushWheelZoom);
    }
  }

  let pendingPriceR = null;
  let pendingPriceDy = 0;
  let pendingPriceX = 0;
  let pendingPriceY = 0;
  let priceRaf = 0;

  function flushPriceWheel() {
    priceRaf = 0;
    const r = pendingPriceR;
    const dy = pendingPriceDy;
    const lx = pendingPriceX;
    const ly = pendingPriceY;
    pendingPriceR = null;
    pendingPriceDy = 0;
    if (!r || dy === 0) return;
    r.beginPriceScale?.(lx, ly);
    r.priceScaleBy?.(dy * WHEEL_PRICE_DRAG_PX);
    r.paintData?.();
    r.renderCrosshairLayer?.();
  }

  function flushWheelPan() {
    panRaf = 0;
    const r = pendingPanR;
    const dx = pendingPanDx;
    pendingPanR = null;
    pendingPanDx = 0;
    if (!r || !r.coords || dx === 0) return;
    const vp = r.coords.getViewport();
    const pitch = vp.barSpacing * (r.coords.spacingScale || 1);
    if (!(pitch > 0)) return;
    const panPx = dx * TAKEPROFIT_SCROLL_CONFIG.wheelPanPx;
    applyImmediatePan(
      r,
      { barSpacing: vp.barSpacing, rightOffset: vp.rightOffset + panPx / pitch },
      { skipAnimator: false }
    );
  }

  host.addEventListener('pointerdown', (event) => {
    const canvas = event.target;
    if (!(canvas instanceof HTMLCanvasElement)) return;
    const id = canvas.closest('[data-cell-id]')?.dataset.cellId;
    const chart = id ? getWorkspace()?.cell(id)?.chart : null;
    const r = chart ? getNativeRenderer(chart) : null;
    if (r) stopAllChartMotion(r);
  }, { capture: true, passive: true, signal });

  let gestureScale = 1;
  let gestureChart = null;
  let gestureCanvas = null;

  host.addEventListener('gesturestart', (event) => {
    const canvas = event.target;
    if (!(canvas instanceof HTMLCanvasElement)) return;
    const id = canvas.closest('[data-cell-id]')?.dataset.cellId;
    const chart = id ? getWorkspace()?.cell(id)?.chart : null;
    if (!chart) return;
    event.preventDefault();
    stopAllChartMotion(getNativeRenderer(chart));
    gestureScale = event.scale || 1;
    gestureChart = chart;
    gestureCanvas = canvas;
  }, { capture: true, passive: false, signal });

  host.addEventListener('gesturechange', (event) => {
    if (!gestureChart || !gestureCanvas) return;
    event.preventDefault();
    const nextScale = event.scale || 1;
    const deltaScale = 10 * (nextScale - gestureScale);
    gestureScale = nextScale;
    if (!Number.isFinite(deltaScale) || Math.abs(deltaScale) < 1e-4) return;
    const r = getNativeRenderer(gestureChart);
    if (!r?.coords || !r.coords.width || r.coords.barCount === 0) return;
    const rect = getCanvasRect(gestureCanvas);
    const localX = clamp((event.clientX ?? (rect.left + rect.width * 0.5)) - rect.left, 1, r.coords.width);
    addWheelZoomStep(r, clamp(deltaScale, -1.8, 1.8), localX, true);
  }, { capture: true, passive: false, signal });

  host.addEventListener('gestureend', () => {
    gestureScale = 1;
    gestureChart = null;
    gestureCanvas = null;
  }, { capture: true, passive: true, signal });

  host.addEventListener('wheel', (event) => {
    const canvas = event.target;
    if (!(canvas instanceof HTMLCanvasElement) || !event.cancelable) return;
    const cellEl = canvas.closest('[data-cell-id]');
    const id = cellEl?.dataset.cellId;
    if (!id) return;
    const chart = getWorkspace()?.cell(id)?.chart;
    if (!chart) return;
    if (!isChartLoaded(id) && !(chart?.inspect?.()?.bars?.length > 0)) return;

    const r = getNativeRenderer(chart);
    if (!r?.coords || !r.coords.width || r.coords.barCount === 0) return;

    const rect = getCanvasRect(canvas);
    if (!rect.width) return;
    const localX = event.clientX - rect.left;
    const localY = event.clientY - rect.top;
    const ctrlHeld = Boolean(event.ctrlKey || isCtrlDown);
    const metaHeld = Boolean(event.metaKey || isMetaDown);
    const altHeld = Boolean(event.altKey || isAltDown);
    const shiftHeld = Boolean(event.shiftKey || isShiftDown) && !(ctrlHeld || metaHeld);

    if (rect.width - localX <= PRICE_AXIS_GUARD_PX && rect.height - localY > TIME_AXIS_GUARD_PX) {
      const dyNorm = normalizer.process(event, false).deltaY;
      if (dyNorm !== 0) {
        event.preventDefault();
        event.stopPropagation();
        pendingPriceR = r;
        pendingPriceX = localX;
        pendingPriceY = localY;
        pendingPriceDy = clamp(pendingPriceDy + dyNorm * 100, -140, 140);
        if (!priceRaf) priceRaf = requestAnimationFrame(flushPriceWheel);
      }
      return;
    }

    // Trackpad pinch fires ctrlKey without physical Control keydown; physical Ctrl/Meta/Alt+wheel uses normal zoom rate + cursor anchor
    if (event.ctrlKey && !isCtrlDown && !isMetaDown) {
      if (event.deltaY !== 0) {
        event.preventDefault();
        event.stopPropagation();
        r.__ncSetPointerForCrosshair?.(localX, localY);
        const dyPinch = (event.deltaY / 100) * TAKEPROFIT_SCROLL_CONFIG.pinchScaleGain;
        const step = Math.sign(-dyPinch) * Math.min(2.2, Math.abs(-dyPinch));
        addWheelZoomStep(r, step, localX, true);
      }
      return;
    }

    const { deltaX, deltaY } = normalizer.process(event, shiftHeld);
    if (deltaX === 0 && deltaY === 0) return;

    event.preventDefault();
    event.stopPropagation();
    r.__ncSetPointerForCrosshair?.(localX, localY);

    if (deltaY !== 0) {
      const s = -deltaY;
      const scaleStep = Math.sign(s) * Math.min(2.2, Math.abs(s));
      const modHeld = Boolean(ctrlHeld || metaHeld || altHeld);
      addWheelZoomStep(r, scaleStep, localX, modHeld);
    }

    if (deltaX !== 0) {
      r.__ncFlingCtrl?.stop?.();
      r.userDrawings?.clearTransient?.();
      pendingPanR = r;
      pendingPanDx += deltaX;
      if (!zoomRaf && !panRaf) panRaf = requestAnimationFrame(flushWheelPan);
    }
  }, { capture: true, passive: false, signal });

  return () => {
    stopZoomAnim();
    if (priceRaf) cancelAnimationFrame(priceRaf);
    if (panRaf) cancelAnimationFrame(panRaf);
    ac.abort();
  };
}
