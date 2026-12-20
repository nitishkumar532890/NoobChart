import { getNativeRenderer } from './perf-optimizer.js';

const MIN_LEFT_TRIGGER_BARS = 550;
const MIN_REPLAY_TRIGGER_BARS = 420;
const MAX_LEFT_TRIGGER_BARS = 6000;
const MAX_AUTO_BACKFILL_BARS = 1_000_000;
const MAX_CUSTOM_LARGE_BACKFILL_BARS = 500_000;
const MAX_SECONDS_BACKFILL_BARS = 250_000;

export class ProgressiveHistoryController {
  constructor() {
    this.extending = new Set();
    this.silentCells = new Set();
    this.activeOps = new Map();
    this.opSeq = 0;
    this.cooldownUntil = new Map();
    this.emptyStreak = new Map();
    this.warmedAt = new Map();
    this.cellUnsub = new Map();
    this.lastGenesisReason = new Map();
  }

  isSilentLoading(cellId) {
    return this.silentCells.has(cellId);
  }

  stopCell(cellId) {
    this.extending.delete(cellId);
    this.silentCells.delete(cellId);
    this.activeOps.delete(cellId);
  }

  unbindCell(cellId) {
    this.stopCell(cellId);
    const u = this.cellUnsub.get(cellId);
    if (u) {
      try { u(); } catch {}
      this.cellUnsub.delete(cellId);
    }
  }

  isUserDrawing(nr) {
    const ud = nr?.userDrawings;
    if (!ud) return false;
    return Boolean(
      ud.activeTool != null ||
      ud.interaction?.isPlacing?.() ||
      ud.interaction?.isDragging?.()
    );
  }

  isReplayBusy(chart) {
    if (!chart) return false;
    if (chart.__ncReplayHoldView) return true;
    const orch = chart.orchestrator;
    if (orch && (orch.replayLoading != null || orch.replayCarrying != null || orch.switchingMarket || orch.healing)) {
      return true;
    }
    if (chart.replay?.state?.active) return true;
    if (typeof window !== 'undefined' && window.__ncActiveWorkspace?.replay?.state?.active) return true;
    return false;
  }

  seriesKey(chart) {
    return `${chart?.market?.symbol || ''}|${chart?.market?.timeframe || ''}`;
  }

  getTfClass(chart) {
    const tfStr = String(chart?.market?.timeframe || '');
    const isSeconds = /^\d+S$/i.test(tfStr);
    const isLargeCustom = /^\d+$/.test(tfStr) && parseInt(tfStr, 10) >= 90 && parseInt(tfStr, 10) % 60 !== 0;
    return { isSeconds, isLargeCustom };
  }

  getMaxBars(chart) {
    const { isSeconds, isLargeCustom } = this.getTfClass(chart);
    if (isSeconds) return MAX_SECONDS_BACKFILL_BARS;
    if (isLargeCustom) return MAX_CUSTOM_LARGE_BACKFILL_BARS;
    return MAX_AUTO_BACKFILL_BARS;
  }

  getLeftTriggerBuffer(nr, isReplayActive = false) {
    const vr = nr?.coords?.visibleLogicalRange?.();
    const visibleBars =
      vr && Number.isFinite(vr.from) && Number.isFinite(vr.to)
        ? Math.max(80, vr.to - vr.from)
        : 140;
    const total = nr?.bars?.length || 0;
    if (isReplayActive) {
      if (total > 0 && total < 420) return 420;
      return Math.min(3500, Math.max(MIN_REPLAY_TRIGGER_BARS, Math.round(visibleBars * 2.5)));
    }
    // Trigger early lookahead backfill BEFORE user nears bar 0 (keeping ~2.5 screens of left runway)
    return Math.min(MAX_LEFT_TRIGGER_BARS, Math.max(MIN_LEFT_TRIGGER_BARS, Math.round(visibleBars * 2.5)));
  }

  getStepSize(chart, triggerBuffer = MIN_LEFT_TRIGGER_BARS, isReplayActive = false) {
    const { isSeconds, isLargeCustom } = this.getTfClass(chart);
    if (isSeconds) return 1500;
    if (isLargeCustom) return 1600;
    if (isReplayActive) return Math.min(3500, Math.max(2800, Math.round(triggerBuffer * 1.25)));
    // Keep each chunk <= 3500 so cTrader fulfills it in 1 single RPC call (~2.5yr on 4h / 14yr on 1D)
    return Math.min(3500, Math.max(2800, Math.round(triggerBuffer * 1.25)));
  }

  isPaused(sKey) {
    const until = this.cooldownUntil.get(sKey) || 0;
    return until > Date.now();
  }

  clearSeriesPause(sKey) {
    this.cooldownUntil.delete(sKey);
    this.emptyStreak.delete(sKey);
  }

  isNearLeftEdge(nr, isReplayActive = false) {
    const vr = nr?.coords?.visibleLogicalRange?.();
    if (!vr || !Number.isFinite(vr.from)) return false;
    const total = nr?.bars?.length || 0;
    if (total === 0) return false;
    const buffer = this.getLeftTriggerBuffer(nr, isReplayActive);
    return vr.from <= buffer;
  }

  async stepBackfill(cell, targetBars, opts = {}) {
    const chart = cell?.chart;
    const id = cell?.id;
    if (!chart || !id || this.extending.has(id)) return;

    const sKey = this.seriesKey(chart);
    if (!opts.ignorePause && this.isPaused(sKey)) return;

    const nr = getNativeRenderer(chart);
    if (this.isUserDrawing(nr)) return;

    const curCount = nr?.bars?.length || 0;
    const isReplayActive = Boolean(chart.replay?.state?.active);
    if (!isReplayActive && (this.isReplayBusy(chart) || chart.orchestrator?.historyState === 'backfill')) return;
    const maxBars = this.getMaxBars(chart);
    if (curCount === 0 || (!isReplayActive && (curCount >= maxBars || curCount >= targetBars))) return;

    const clampedTarget = isReplayActive ? targetBars : Math.min(maxBars, targetBars);
    const opToken = ++this.opSeq;
    this.activeOps.set(id, opToken);
    this.extending.add(id);
    this.silentCells.add(id);
    try {
      let replayResult = null;
      if (isReplayActive && typeof chart.replay?.loadMore === 'function') {
        const wantMore = Math.max(600, clampedTarget - curCount);
        replayResult = await chart.replay.loadMore(wantMore);
      } else {
        const done = chart.setMarket?.({ bars: clampedTarget });
        if (done && typeof done.then === 'function') await done;
        if (typeof chart.historyComplete === 'function') {
          await chart.historyComplete();
        }
      }
      if (this.seriesKey(chart) !== sKey) return;
      if (isReplayActive && replayResult?.notReady) {
        window.setTimeout(() => {
          if (this.seriesKey(chart) === sKey && !this.isPaused(sKey)) {
            void this.stepBackfill(cell, Math.max(clampedTarget, (nr?.bars?.length || 0) + 800));
          }
        }, 220);
        return;
      }
      const nextCount = nr?.bars?.length || 0;
      const reason = this.lastGenesisReason.get(sKey);
      if (nextCount > curCount) {
        this.clearSeriesPause(sKey);
      }
      const hitGenesis = isReplayActive
        ? Boolean(replayResult?.genesis && !replayResult?.notReady && !replayResult?.transient && (replayResult?.added || 0) === 0 && nextCount <= curCount)
        : Boolean(reason === 'genesis' && nextCount <= curCount);

      if (hitGenesis) {
        const streak = (this.emptyStreak.get(sKey) || 0) + 1;
        this.emptyStreak.set(sKey, streak);
        const backoffMs = isReplayActive
          ? (streak >= 2 ? 12_000 : 4_000)
          : (streak >= 2 ? 45_000 : 8_000);
        this.cooldownUntil.set(sKey, Date.now() + backoffMs);
      } else if (reason === 'aborted' && nextCount <= curCount) {
        this.cooldownUntil.set(sKey, Date.now() + 1200);
      } else if (nextCount > curCount && this.isNearLeftEdge(nr, Boolean(chart.replay?.state?.active)) && !this.isUserDrawing(nr)) {
        window.setTimeout(() => {
          if (this.seriesKey(chart) === sKey && !this.isPaused(sKey)) {
            const latestCount = nr?.bars?.length || 0;
            const repAfter = Boolean(chart.replay?.state?.active);
            const buffer = this.getLeftTriggerBuffer(nr, repAfter);
            const step = this.getStepSize(chart, buffer, repAfter);
            void this.stepBackfill(cell, latestCount + step);
          }
        }, 32);
      }
    } catch {
      // Transient error: brief cooldown so user panning can seamlessly retry
      this.cooldownUntil.set(sKey, Date.now() + 2500);
    } finally {
      if (this.activeOps.get(id) === opToken) {
        this.activeOps.delete(id);
        this.extending.delete(id);
        this.silentCells.delete(id);
      }
    }
  }

  scheduleProgressive(cell) {
    const id = cell?.id;
    const chart = cell?.chart;
    if (!id || !chart) return;

    const nr = getNativeRenderer(chart);
    if (this.cellUnsub.has(id)) return;

    let edgeTimer = 0;
    let warmTimer = 0;
    let lastEdgeCheckAt = 0;

    const uComplete = chart.on?.('history:complete', ({ reason }) => {
      const k = this.seriesKey(chart);
      if (reason) this.lastGenesisReason.set(k, reason);
    });

    const runEdgeCheck = () => {
      edgeTimer = 0;
      lastEdgeCheckAt = performance.now();
      const bars = nr?.bars;
      if (!bars?.length || this.isUserDrawing(nr)) return;
      const curKey = this.seriesKey(chart);
      const isRep = Boolean(chart.replay?.state?.active);
      if (!isRep && (this.isReplayBusy(chart) || chart.orchestrator?.historyState === 'backfill')) return;
      if (this.isPaused(curKey) || this.extending.has(id)) return;
      const triggerBuffer = this.getLeftTriggerBuffer(nr, isRep);
      if (this.isNearLeftEdge(nr, isRep)) {
        const curBars = bars.length;
        const maxBars = this.getMaxBars(chart);
        if (!isRep && curBars >= maxBars) return;
        const step = this.getStepSize(chart, triggerBuffer, isRep);
        void this.stepBackfill(cell, curBars + step);
      }
    };

    // Leading-edge trigger: starts loading IMMEDIATELY while user pans/scrolls, never waiting for stop
    const checkEdgeFast = () => {
      const bars = nr?.bars;
      if (!bars?.length || this.extending.has(id) || this.isUserDrawing(nr)) return;
      const now = performance.now();
      if (now - lastEdgeCheckAt >= 32) {
        if (edgeTimer) {
          window.clearTimeout(edgeTimer);
          edgeTimer = 0;
        }
        runEdgeCheck();
      } else if (!edgeTimer) {
        edgeTimer = window.setTimeout(runEdgeCheck, 32);
      }
    };

    // Quietly pre-build a deep left buffer after initial load paints so zooming out or panning left starts warm
    const scheduleInitialWarmup = () => {
      const curKey = this.seriesKey(chart);
      if (!curKey || curKey === '|' || this.isReplayBusy(chart)) return;
      const warmKey = `${id}:${curKey}`;
      const lastWarm = this.warmedAt.get(warmKey) || 0;
      if (Date.now() - lastWarm < 4_000) return;
      this.warmedAt.set(warmKey, Date.now());
      if (this.warmedAt.size > 64) {
        const first = this.warmedAt.keys().next().value;
        if (first) this.warmedAt.delete(first);
      }
      const activeId = typeof window !== 'undefined' ? window.__ncActiveWorkspace?.activeId : null;
      const delay = !activeId || activeId === id ? 380 : 1250;
      window.clearTimeout(warmTimer);
      warmTimer = window.setTimeout(() => {
        warmTimer = 0;
        if (this.seriesKey(chart) !== curKey || this.isReplayBusy(chart) || chart.orchestrator?.historyState === 'backfill' || this.extending.has(id)) return;
        if (this.isPaused(curKey) || this.isUserDrawing(nr)) return;
        const curBars = nr?.bars?.length || 0;
        const { isSeconds, isLargeCustom } = this.getTfClass(chart);
        const warmTarget = isSeconds ? 1000 : isLargeCustom ? 900 : Math.max(1800, this.getLeftTriggerBuffer(nr, false) + 800);
        if (curBars > 0 && curBars < warmTarget) {
          void this.stepBackfill(cell, warmTarget);
        }
      }, delay);
    };

    if (nr) nr.__ncOnFastViewportMove = checkEdgeFast;
    const uVp = typeof nr?.onViewportChange === 'function'
      ? nr.onViewportChange(checkEdgeFast)
      : chart.on?.('viewport:changed', checkEdgeFast);
    const uChartVp = chart.on?.('viewport:changed', checkEdgeFast);
    const uLoadStart = chart.on?.('load:start', () => {
      window.clearTimeout(warmTimer);
      warmTimer = 0;
      window.clearTimeout(edgeTimer);
      edgeTimer = 0;
      if (!this.isSilentLoading(id)) {
        this.stopCell(id);
      }
    });
    const uLoadEnd = chart.on?.('load:end', ({ bars } = {}) => {
      if (bars > 0 && !this.isSilentLoading(id)) {
        this.clearSeriesPause(this.seriesKey(chart));
        scheduleInitialWarmup();
      }
    });
    const inputEl = nr?.input?.el;
    const onWheel = () => checkEdgeFast();
    const onPointerUp = () => window.setTimeout(checkEdgeFast, 20);
    inputEl?.addEventListener('wheel', onWheel, { passive: true });
    inputEl?.addEventListener('pointerup', onPointerUp, { passive: true });
    inputEl?.addEventListener('touchend', onPointerUp, { passive: true });

    const uReplayStart = chart.on?.('replay:start', () => {
      window.clearTimeout(warmTimer);
      warmTimer = 0;
      this.clearSeriesPause(this.seriesKey(chart));
      window.setTimeout(checkEdgeFast, 40);
    });
    const uReplayEnd = chart.on?.('replay:end', ({ reason } = {}) => {
      if (reason !== 'market') {
        this.clearSeriesPause(this.seriesKey(chart));
        window.setTimeout(checkEdgeFast, 650);
      }
    });

    if ((nr?.bars?.length || 0) > 0 && !this.isReplayBusy(chart)) {
      scheduleInitialWarmup();
    }

    this.cellUnsub.set(id, () => {
      window.clearTimeout(edgeTimer);
      window.clearTimeout(warmTimer);
      if (nr && nr.__ncOnFastViewportMove === checkEdgeFast) nr.__ncOnFastViewportMove = null;
      inputEl?.removeEventListener('wheel', onWheel);
      inputEl?.removeEventListener('pointerup', onPointerUp);
      inputEl?.removeEventListener('touchend', onPointerUp);
      try { uVp?.(); } catch {}
      try { uChartVp?.(); } catch {}
      try { uLoadStart?.(); } catch {}
      try { uLoadEnd?.(); } catch {}
      try { uComplete?.(); } catch {}
      try { uReplayStart?.(); } catch {}
      try { uReplayEnd?.(); } catch {}
    });
  }
}
