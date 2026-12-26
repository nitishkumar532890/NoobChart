(() => {
  'use strict';

  const TV_TF_MS = {
    '1': 60_000, '2': 120_000, '3': 180_000, '5': 300_000, '15': 900_000,
    '30': 1_800_000, '60': 3_600_000, '120': 7_200_000, '240': 14_400_000,
    D: 86_400_000, '1D': 86_400_000, W: 604_800_000, '1W': 604_800_000,
    M: 2_592_000_000, '1M': 2_592_000_000,
  };

  function tfToMs(raw) {
    const s = String(raw ?? '60').trim();
    if (TV_TF_MS[s]) return TV_TF_MS[s];
    const up = s.toUpperCase();
    if (TV_TF_MS[up]) return TV_TF_MS[up];
    const m = /^(\d+)\s*([a-zA-Z]*)$/.exec(s);
    if (!m) return 3_600_000;
    const n = Number(m[1]) || 1;
    const u = m[2] || 'm';
    if (u === 'M' || u.toLowerCase() === 'mo') return n * 2_592_000_000;
    const ul = u.toLowerCase();
    if (ul === 's') return n * 1000;
    if (ul === 'h') return n * 3_600_000;
    if (ul === 'd') return n * 86_400_000;
    if (ul === 'w') return n * 604_800_000;
    return n * 60_000;
  }

  function fmtTfBadge(raw) {
    const s = String(raw ?? '').trim();
    if (/^\d+$/.test(s)) {
      const n = Number(s);
      if (n >= 60 && n % 60 === 0) return `${n / 60}h`;
      return `${n}m`;
    }
    return s;
  }

  function aggregatePartialBar(openTime, sourceBars, anchorEnd, sourceTfMs = 60_000) {
    if (!Array.isArray(sourceBars) || !sourceBars.length) return null;
    // Include ONLY lower-TF bars fully revealed before anchorEnd (zero future lookahead).
    const slice = [];
    for (const b of sourceBars) {
      if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.close)) continue;
      if (b.time >= openTime && b.time < anchorEnd && b.time + sourceTfMs <= anchorEnd + 1) {
        slice.push(b);
      }
    }
    if (!slice.length) return null;
    slice.sort((a, b) => a.time - b.time);
    let high = -Infinity;
    let low = Infinity;
    let volume = 0;
    for (const b of slice) {
      if (Number.isFinite(b.high) && b.high > high) high = b.high;
      if (Number.isFinite(b.low) && b.low < low) low = b.low;
      volume += Number(b.volume || 0);
    }
    const open = slice[0].open;
    const close = slice[slice.length - 1].close;
    high = Math.max(high, open, close);
    low = Math.min(low, open, close);
    return { time: openTime, open, high, low, close, volume };
  }

  // TradingView canonical replay cut:
  // - Never shrinks anchorEnd on timeframe switches (zero ratchet-backward drift).
  // - Higher TF -> Lower TF: reveals every lower bar closing <= anchorEnd.
  // - Lower TF -> Higher TF mid-bar: builds an exact developing bar from revealed sourceBars
  //   (zero future peek) and keeps the real bar at queue[0] so the next Step completes it.
  // `barEnd(bar)` (optional) returns the bar's period end; without it the end is time + tfMs.
  function computeTvReplayCut(tape, anchorEnd, tfMs, sourceBars = null, sourceTfMs = 60_000, barEnd = null) {
    if (!Array.isArray(tape) || !tape.length || !Number.isFinite(anchorEnd)) {
      return null;
    }
    let lastClosedIdx = -1;
    let coveringIdx = -1;
    for (let i = 0; i < tape.length; i++) {
      const b = tape[i];
      if (!b || !Number.isFinite(b.time)) continue;
      if (b.time >= anchorEnd) break;
      let periodEnd = b.time + tfMs;
      if (typeof barEnd === 'function') {
        const e = barEnd(b);
        if (Number.isFinite(e) && e > b.time) periodEnd = e;
      }
      const closeAt = i + 1 < tape.length ? Math.min(tape[i + 1].time, periodEnd) : periodEnd;
      if (closeAt <= anchorEnd) {
        lastClosedIdx = i;
      } else {
        coveringIdx = i;
        break;
      }
    }
    // Check if the anchor falls strictly inside `coveringIdx` (mid-bar on higher TF).
    if (coveringIdx >= 0) {
      const openBar = tape[coveringIdx];
      const partial = aggregatePartialBar(openBar.time, sourceBars, anchorEnd, sourceTfMs);
      if (partial) {
        const visible = tape.slice(0, coveringIdx).concat([partial]);
        // Keep the real full `openBar` at queue[0] so the very next Step completes it in place.
        const queue = tape.slice(coveringIdx);
        return {
          visible,
          queue,
          cursorTime: openBar.time,
          partial: true,
          anchorEnd,
          needsPartialRefinement:
            !Array.isArray(sourceBars) ||
            !sourceBars.length ||
            sourceBars[0].time > openBar.time,
          coveringOpenTime: openBar.time,
        };
      }
      // No lower-TF source bars in memory yet: fall back to last completed bar WITHOUT
      // shrinking anchorEnd (so switching back down still restores the exact bar!).
      // Still queue `openBar` and flag needsPartialRefinement so caller can paint it cleanly.
      if (lastClosedIdx >= 0) {
        return {
          visible: tape.slice(0, lastClosedIdx + 1),
          queue: tape.slice(lastClosedIdx + 1),
          cursorTime: tape[lastClosedIdx].time,
          partial: false,
          anchorEnd,
          needsPartialRefinement: true,
          coveringOpenTime: openBar.time,
        };
      }
    }
    const cutIdx = Math.max(0, lastClosedIdx);
    const visible = tape.slice(0, cutIdx + 1);
    const queue = tape.slice(cutIdx + 1);
    return {
      visible,
      queue,
      cursorTime: visible[visible.length - 1].time,
      partial: false,
      anchorEnd,
      needsPartialRefinement: false,
      coveringOpenTime: null,
    };
  }

  function mergeBarsSorted(...lists) {
    const map = new Map();
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      for (const b of list) {
        if (b && Number.isFinite(b.time)) map.set(b.time, b);
      }
    }
    return [...map.values()].sort((a, b) => a.time - b.time);
  }

  // Vela BarStore key `provider|ticker|timeframe[|session]` (the same rule as refreshStoreAfterExit).
  function seriesKeyOf(market) {
    const sym = String(market?.symbol || '');
    const tf = String(market?.timeframe || '60');
    const sess = String(market?.session || '');
    const colonIdx = sym.indexOf(':');
    const prov = colonIdx >= 0 ? sym.slice(0, colonIdx).toLowerCase() : '';
    const ticker = colonIdx >= 0 ? sym.slice(colonIdx + 1) : sym;
    const suffix = sess && sess !== 'regular' ? `|${sess}` : '';
    return `${prov}|${ticker}|${tf}${suffix}`;
  }

  // Series hooks installed by the FXCM provider (__ncSeriesBarEnd, __ncSeriesGap). They answer
  // `undefined` for keys they do not manage; a missing or throwing hook also gives `undefined`.
  function callSeriesHook(name, ...args) {
    let fn = typeof globalThis !== 'undefined' ? globalThis[name] : undefined;
    if (typeof fn !== 'function' && typeof window !== 'undefined') fn = window[name];
    if (typeof fn !== 'function') return undefined;
    try {
      return fn(...args);
    } catch {
      return undefined;
    }
  }

  const ctrlMarket = (ctrl) => ctrl?.config?.market || null;
  const ctrlTfMs = (ctrl) => Math.max(1000, ctrl?.barIntervalMs?.() || tfToMs(ctrlMarket(ctrl)?.timeframe));

  // Period end of `bar` on the controller's series: the provider's answer (FXCM grid: calendar
  // months on M, New York sessions on D/W, 17:00 grid on 2H/4H), else today's time + tfMs.
  function barEndOf(ctrl, bar, tfMs = ctrlTfMs(ctrl)) {
    const t = bar?.time;
    if (!Number.isFinite(t)) return NaN;
    const e = callSeriesHook('__ncSeriesBarEnd', seriesKeyOf(ctrlMarket(ctrl)), t);
    return Number.isFinite(e) && e > t ? e : t + tfMs;
  }

  // Join the Replay window's past and future pages only where they connect: future bars newer than
  // the newest past bar are kept up to the first `hole` answer of __ncSeriesGap. When the hook does
  // not answer (non-FXCM keys, web build) the pages are joined as before.
  function joinConnectedWindow(key, past, future) {
    const pastSorted = mergeBarsSorted(past);
    if (!pastSorted.length || !Array.isArray(future) || !future.length) return mergeBarsSorted(pastSorted, future);
    const pastEnd = pastSorted[pastSorted.length - 1].time;
    const newer = mergeBarsSorted(future.filter((b) => b && b.time > pastEnd));
    let keep = 0;
    for (let prev = pastEnd; keep < newer.length; keep++) {
      if (callSeriesHook('__ncSeriesGap', key, prev, newer[keep].time) === 'hole') break;
      prev = newer[keep].time;
    }
    if (keep === newer.length) return mergeBarsSorted(pastSorted, future);
    return mergeBarsSorted(pastSorted, future.filter((b) => b && b.time <= pastEnd), newer.slice(0, keep));
  }

  // Exit tail rule (task 14.2, Requirements 1.15, 2.9, 2.17). FXCM series (`fxcm|` keys, or any key
  // __ncSeriesGap answers with a gap class) reload the live tail on exit when the tape stops short
  // of the live edge, whatever replayForwardExhausted says. Every other key keeps the pre-fix rule
  // (reload only while forward loading is open), as the Vela endReplay patch does (3.8).
  function exitReloadsShortTape(ctrl) {
    const key = seriesKeyOf(ctrlMarket(ctrl));
    if (key.startsWith('fxcm|')) return true;
    const cls = callSeriesHook('__ncSeriesGap', key, 1578268800000, 1578268800001);
    return cls === 'connected' || cls === 'suspect' || cls === 'hole';
  }

  // The tape reaches the live edge when its last bar is at or after Date.now() − max(4 bars, 240 s),
  // or, with the market closed, when the provider says nothing newer exists: the forward code
  // recorded a live-edge end, or __ncSeriesForwardEnd(key, lastTime) answers {reason: 'live-edge'}.
  function tapeAtLiveEdge(ctrl, lastTime) {
    if (!Number.isFinite(lastTime)) return false;
    if (lastTime >= Date.now() - Math.max(4 * ctrlTfMs(ctrl), 24e4)) return true;
    if (ctrl?._ncFwdEnd === 'live-edge') return true;
    return callSeriesHook('__ncSeriesForwardEnd', seriesKeyOf(ctrlMarket(ctrl)), lastTime)?.reason === 'live-edge';
  }

  function installTvReplayOnChart(chart) {
    const o = chart?.orchestrator;
    if (!o || o.__ncTvReplayInstalled) return;
    o.__ncTvReplayInstalled = true;

    const st = {
      anchorEnd: null,
      sourceBars: null,
      sourceTfMs: 60_000,
      sourceSymbol: null,
      carrying: false,
      carryingTimer: 0,
      partial: false,
      exiting: false,
      exitSeq: 0,
      savedView: null,
      restoreTimer: 0,
      restoreRaf: 0,
      lastTimeframe: String(chart.market?.timeframe || ''),
      lastSymbol: String(chart.market?.symbol || ''),
    };
    chart.__ncTvReplayState = st;

    const getRenderer = () => chart?.renderer?.renderer || chart?.renderer || null;
    const validManual = (m) => (
      m && Number.isFinite(m.min) && Number.isFinite(m.max) && m.max > m.min
        ? { min: m.min, max: m.max }
        : null
    );
    const visibleBarsOverlap = (r, bars, manual) => {
      if (!manual || !Array.isArray(bars) || !bars.length || !r?.coords) return false;
      const vp = r.coords.getViewport?.();
      const pitch = (vp?.barSpacing || 8) * (r.coords.spacingScale || 1);
      const count = r.coords.width > 0 && pitch > 0 ? Math.ceil(r.coords.width / pitch) + 4 : 200;
      const endIdx = Math.min(bars.length - 1, Math.max(0, bars.length - 1 + Math.round(vp?.rightOffset || 0)));
      const startIdx = Math.max(0, endIdx - count);
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = startIdx; i <= endIdx; i++) {
        const b = bars[i];
        if (!b || !Number.isFinite(b.low) || !Number.isFinite(b.high)) continue;
        if (b.low < lo) lo = b.low;
        if (b.high > hi) hi = b.high;
      }
      if (!(hi > lo)) return false;
      const mSpan = manual.max - manual.min;
      const bSpan = hi - lo;
      if (bSpan > mSpan * 12 || mSpan > bSpan * 12) return false;
      return hi >= manual.min && lo <= manual.max;
    };
    const clearSavedView = () => {
      clearTimeout(st.restoreTimer);
      st.restoreTimer = 0;
      if (st.restoreRaf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(st.restoreRaf);
      }
      st.restoreRaf = 0;
      st.savedView = null;
    };
    const captureSavedView = (originSymbol, nextSym, nextTf) => {
      const r = getRenderer();
      if (!r?.coords?.getViewport || !r?.bars?.length) return;
      const prev = st.savedView && !st.savedView.cancelled ? st.savedView : null;
      const vp = prev?.view ?? r.coords.getViewport();
      if (!vp || !Number.isFinite(vp.rightOffset) || !(vp.barSpacing > 0)) return;
      const pp = r.scene?.panes?.get?.('price');
      const curManual = validManual(pp?.manualScale);
      const rootSym = prev?.originSymbol || originSymbol;
      const sameSymbol = rootSym === nextSym;
      const hadManualScale = prev ? prev.hadManualScale : Boolean(curManual);
      const manualScale = sameSymbol ? (prev?.manualScale ?? curManual) : null;
      st.savedView = {
        originSymbol: rootSym,
        symbol: nextSym,
        tf: nextTf,
        sameSymbol,
        hadManualScale,
        manualScale,
        view: { barSpacing: vp.barSpacing, rightOffset: vp.rightOffset },
        cancelled: false,
      };
    };
    const applySavedView = (barsOverride = null, finalPass = false) => {
      const sv = st.savedView;
      if (!sv || sv.cancelled) return false;
      const r = getRenderer();
      if (!r?.coords?.getViewport) return false;
      const bars = Array.isArray(barsOverride) && barsOverride.length ? barsOverride : r.bars;
      if (!Array.isArray(bars) || !bars.length) return false;
      if (String(chart.market?.symbol || '') !== sv.symbol) return false;
      if (String(chart.market?.timeframe || '') !== sv.tf) return false;
      r.__ncFlingCtrl?.stop?.();
      r.animator?.stop?.();
      r.panVelocity = 0;
      if (typeof r.applyViewport === 'function') {
        r.applyViewport({ barSpacing: sv.view.barSpacing, rightOffset: sv.view.rightOffset });
      } else if (typeof r.clampViewport === 'function') {
        const clamped = r.clampViewport(sv.view.barSpacing, sv.view.rightOffset);
        r.coords.setViewport(clamped);
        r.targetBarSpacing = clamped.barSpacing;
      }
      const pp = r.scene?.panes?.get?.('price');
      if (pp) {
        if (sv.sameSymbol && sv.manualScale && visibleBarsOverlap(r, bars, sv.manualScale)) {
          pp.manualScale = { ...sv.manualScale };
          pp.scale = { ...sv.manualScale };
          pp.scaleTarget = { ...sv.manualScale };
          pp.initialized = true;
          r.axisScaleButtons?.reposition?.();
          r.scheduler?.invalidate?.(4);
        } else {
          pp.manualScale = null;
          r.liveEaseTime = 0;
          r.computeScales?.();
          r.easeScales?.(10000);
          if (pp.scaleTarget && Number.isFinite(pp.scaleTarget.min) && Number.isFinite(pp.scaleTarget.max) && pp.scaleTarget.max > pp.scaleTarget.min) {
            pp.scale = { ...pp.scaleTarget };
            pp.initialized = true;
            if (sv.hadManualScale) {
              // Keep free Up/Down vertical dragging live on the new TF or pair inside Replay too!
              pp.manualScale = { ...pp.scaleTarget };
              r.axisScaleButtons?.reposition?.();
            }
          }
        }
      }
      r.scheduler?.invalidate?.(4);
      r.emitViewportChange?.();
      if (finalPass) clearSavedView();
      return true;
    };
    const scheduleRestoreAfterOverlay = (barsOverride = null) => {
      if (!st.savedView || st.savedView.cancelled) return;
      applySavedView(barsOverride, false);
      clearTimeout(st.restoreTimer);
      // Runs right after replay-bar.js load:end's alignViewportAfterCut() so it can never
      // snap rightOffset back to margins.right or wipe manualScale / free Up-Down pan.
      st.restoreTimer = setTimeout(() => {
        if (!st.savedView || st.savedView.cancelled) return;
        applySavedView(null, false);
        if (typeof requestAnimationFrame === 'function') {
          st.restoreRaf = requestAnimationFrame(() => {
            st.restoreRaf = 0;
            if (!st.savedView || st.savedView.cancelled) return;
            applySavedView(null, true);
          });
        } else {
          clearSavedView();
        }
      }, 0);
    };

    // Cancel pending restore immediately on any real user pan, zoom, drag, or key gesture.
    const r0 = getRenderer();
    if (r0 && !r0.__ncTvReplayVpHooked) {
      r0.__ncTvReplayVpHooked = true;
      const cancelOnUser = (e) => {
        if (e?.type === 'keydown' && ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return;
        if (st.savedView) st.savedView.cancelled = true;
        clearSavedView();
      };
      for (const ev of ['wheel', 'pointerdown', 'keydown', 'touchstart']) {
        r0.input?.el?.addEventListener?.(ev, cancelOnUser, { capture: true, passive: true });
      }
      if (typeof r0.reframeKeepZoom === 'function') {
        const origReframe = r0.reframeKeepZoom.bind(r0);
        r0.reframeKeepZoom = (...args) => {
          if (st.exiting || (st.savedView && !st.savedView.cancelled)) {
            r0.animator?.stop?.();
            r0.panVelocity = 0;
            return;
          }
          return origReframe(...args);
        };
      }
      if (chart.renderer && typeof chart.renderer.set === 'function' && !chart.renderer.__ncTvReplaySetHooked) {
        chart.renderer.__ncTvReplaySetHooked = true;
        const origSet = chart.renderer.set.bind(chart.renderer);
        chart.renderer.set = (k, v) => {
          if (k === 'autoScale' && v === true && chart.__ncReplayHoldView && st.savedView && !st.savedView.cancelled && st.savedView.hadManualScale) {
            return;
          }
          return origSet(k, v);
        };
      }
      if (typeof r0.setBars === 'function' && !r0.__ncTvReplaySetBarsHooked) {
        r0.__ncTvReplaySetBarsHooked = true;
        const origSetBars = r0.setBars.bind(r0);
        r0.setBars = (bars, options) => {
          const isPairSwitch = st.savedView && !st.savedView.cancelled && !st.carrying && !st.savedView.sameSymbol;
          const out = origSetBars(bars, isPairSwitch ? { ...(options || {}), preserveView: true } : options);
          if (isPairSwitch && Array.isArray(bars) && bars.length) {
            scheduleRestoreAfterOverlay(bars);
          }
          return out;
        };
      }
    }

    const clearCarry = () => {
      st.carrying = false;
      clearTimeout(st.carryingTimer);
      st.carryingTimer = 0;
    };

    const snapshotSource = () => {
      if (!Array.isArray(o.rawBars) || !o.rawBars.length) return;
      const tfMs = Math.max(1000, o.barIntervalMs?.() || tfToMs(chart.market?.timeframe));
      const tail = o.rawBars.slice(-900);
      st.sourceBars = tail;
      st.sourceTfMs = tfMs;
      st.sourceSymbol = String(chart.market?.symbol || '');
      if (st.anchorEnd == null || !st.partial) {
        st.anchorEnd = barEndOf(o, tail[tail.length - 1], tfMs);
      }
    };

    const origSetMarket = typeof o.setMarket === 'function' ? o.setMarket.bind(o) : null;
    if (origSetMarket) {
      o.setMarket = function(next = {}) {
        const curSym = String(this.config?.market?.symbol || chart.market?.symbol || '');
        const curTf = String(this.config?.market?.timeframe || chart.market?.timeframe || '');
        const nextSym = next.symbol !== undefined ? String(next.symbol) : curSym;
        const nextTf = next.timeframe !== undefined ? String(next.timeframe) : curTf;
        const replayActive = Boolean(
          this.replayQueue !== null ||
          (this.replayCarrying && !this.replayCarrying.cancelled) ||
          this.replayLoading !== null
        );
        if (nextSym !== curSym) {
          if (st.exiting) { st.exitSeq += 1; st.exiting = false; }
          if (replayActive) {
            captureSavedView(curSym, nextSym, nextTf);
          } else {
            clearSavedView();
          }
          st.anchorEnd = null;
          st.sourceBars = null;
          st.partial = false;
          clearCarry();
        } else if (st.exiting && nextTf !== curTf) {
          st.exitSeq += 1;
          st.exiting = false;
        } else if (replayActive && nextTf !== curTf && next.data === undefined) {
          // Capture exact zoom, scroll, manualScale (Up/Down pan), anchorEnd, and revealed bars
          // BEFORE Vela clears replayQueue and resets the viewport.
          captureSavedView(curSym, nextSym, nextTf);
          if (this.replayQueue !== null && this.rawBars?.length) {
            // Keep the canonical anchor across a switch (start and step set it). Only raise it to
            // the last revealed bar's period end when that is later (a step that bypassed the
            // wrapper); never move it back. A partial (developing) last bar never raises it.
            const curTfMs = Math.max(1000, this.barIntervalMs?.() || tfToMs(curTf));
            const lastEnd = barEndOf(this, this.rawBars[this.rawBars.length - 1], curTfMs);
            if (!Number.isFinite(st.anchorEnd)) {
              st.anchorEnd = lastEnd;
            } else if (!st.partial && Number.isFinite(lastEnd) && lastEnd > st.anchorEnd) {
              st.anchorEnd = lastEnd;
            }
            // Keep the finer-grained source bars when hopping back and forth (e.g. 1m -> 15m -> 5m).
            const nextCurMs = Math.max(1000, this.barIntervalMs?.() || tfToMs(curTf));
            if (
              !st.sourceBars?.length ||
              st.sourceSymbol !== curSym ||
              nextCurMs <= st.sourceTfMs
            ) {
              st.sourceBars = this.rawBars.slice(-900);
              st.sourceTfMs = nextCurMs;
              st.sourceSymbol = curSym;
            } else {
              // Merge newer revealed bars if user stepped forward on higher TF before switching.
              st.sourceBars = mergeBarsSorted(st.sourceBars, this.rawBars).slice(-1200);
            }
          }
          st.carrying = true;
          clearTimeout(st.carryingTimer);
          st.carryingTimer = setTimeout(clearCarry, 20_000);
        }
        st.lastTimeframe = nextTf;
        st.lastSymbol = nextSym;
        return origSetMarket(next);
      };
    }

    // Wider parallel replay window load (pairs with v.1.1.1.52 readForward 1ms RAM hits).
    if (typeof o.loadReplayWindowAt === 'function') {
      o.loadReplayWindowAt = async function(cursorMs, gen) {
        if (typeof this.feed?.loadRange !== 'function') return null;
        const market = this.config.market;
        const tfMs = Math.max(1000, this.barIntervalMs?.() || tfToMs(market.timeframe));
        const anchor = st.carrying && Number.isFinite(st.anchorEnd) ? st.anchorEnd : cursorMs;
        const pastTarget = 900;
        const futureLimit = 1200;
        const futureHorizon = Math.min(Date.now(), anchor + Math.max(4 * 864e5, tfMs * 1800));
        const [pastRes, futureRes] = await Promise.all([
          this.feed.loadRange(market, { to: anchor + tfMs, limit: pastTarget }).catch(() => []),
          this.feed.loadRange(market, { from: Math.max(0, anchor - tfMs * 2), to: futureHorizon, limit: futureLimit, anchor: 'from' }).catch(() => []),
        ]);
        if (this.generation !== gen) return null;
        let future = Array.isArray(futureRes) ? futureRes : [];
        const past = Array.isArray(pastRes) ? pastRes : [];
        if (future.length === 0 && anchor < Date.now() - Math.max(tfMs * 2, 12e4) && futureHorizon < Date.now()) {
          const f2 = await this.feed.loadRange(market, { from: Math.max(0, anchor - tfMs * 2), to: Date.now(), limit: futureLimit, anchor: 'from' }).catch(() => []);
          if (this.generation !== gen) return null;
          if (Array.isArray(f2)) future = f2;
        }
        const merged = joinConnectedWindow(seriesKeyOf(market), past, future);
        const tailTime = merged.length ? merged[merged.length - 1].time : 0;
        this.replayForwardExhausted = merged.length === 0 ? true : tailTime >= Date.now() - Math.max(tfMs * 4, 24e4);
        return merged;
      };
    }

    // Refine a mid-bar developing higher-TF candle using lower-TF bars inside [openTime, anchorEnd).
    async function refinePartialIfNeeded(ctrl, cutResult, gen) {
      if (!cutResult.needsPartialRefinement || !Number.isFinite(cutResult.coveringOpenTime)) return;
      if (typeof ctrl.feed?.loadRange !== 'function') return;
      const tfMs = Math.max(1000, ctrl.barIntervalMs?.() || tfToMs(ctrl.config?.market?.timeframe));
      const helperTf = tfMs >= 86_400_000 ? '60' : tfMs >= 14_400_000 ? '15' : tfMs >= 3_600_000 ? '5' : '1';
      const helperMs = tfToMs(helperTf);
      if (helperMs >= tfMs) return;
      const market = { ...ctrl.config.market, timeframe: helperTf };
      try {
        const sub = await ctrl.feed.loadRange(market, {
          from: cutResult.coveringOpenTime,
          to: cutResult.anchorEnd - 1,
          limit: 1500,
          anchor: 'from',
        });
        if (ctrl.generation !== gen || !ctrl.replayQueue || !st.anchorEnd || st.anchorEnd !== cutResult.anchorEnd) return;
        const partial = aggregatePartialBar(cutResult.coveringOpenTime, sub, cutResult.anchorEnd, helperMs);
        if (!partial) return;
        const curLast = ctrl.rawBars?.at(-1);
        const nextBars = curLast?.time === partial.time
          ? ctrl.rawBars.slice(0, -1).concat([partial])
          : ctrl.rawBars.concat([partial]);
        ctrl.setBarSeries(nextBars, { preserveView: true });
        if (ctrl.replayQueue[0]?.time !== partial.time) {
          const fullBar = ctrl.replayQueue.find(b => b.time === partial.time);
          if (!fullBar) {
            // Queue head is already next bar; keep developing candle visible safely.
          }
        }
        st.partial = true;
        // Keep only helper bars that close at or before the anchor (the same rule as
        // aggregatePartialBar): the range `to: anchorEnd - 1` also returns the helper bar that
        // straddles the anchor, and a later cut would read its hidden part as revealed data.
        const revealedSub = Array.isArray(sub)
          ? sub.filter((b) => b && Number.isFinite(b.time) && b.time + helperMs <= cutResult.anchorEnd + 1)
          : [];
        st.sourceBars = mergeBarsSorted(st.sourceBars, revealedSub).slice(-1200);
        st.sourceTfMs = Math.min(st.sourceTfMs || helperMs, helperMs);
        st.sourceSymbol = String(ctrl.config.market.symbol || '');
        ctrl.events?.emit?.('replay:step', { cursorTime: partial.time, remaining: ctrl.replayQueue.length, partial: true });
      } catch {}
    }

    const origReplayStart = typeof o.replayStart === 'function' ? o.replayStart.bind(o) : null;
    if (origReplayStart) {
      o.replayStart = async function(opts = {}) {
        const isCarry = st.carrying && Number.isFinite(st.anchorEnd);
        const tfMs = Math.max(1000, this.barIntervalMs?.() || tfToMs(this.config?.market?.timeframe));

        if (!isCarry) {
          if (st.exiting) { st.exitSeq += 1; st.exiting = false; }
          // User explicitly picked a bar or date -> establish canonical anchorEnd at bar CLOSE.
          const out = await origReplayStart(opts);
          const last = this.rawBars?.at(-1);
          if (last && Number.isFinite(last.time)) {
            st.anchorEnd = barEndOf(this, last, tfMs);
            st.partial = false;
            snapshotSource();
          }
          clearCarry();
          return out;
        }

        // Timeframe switch carry: cut strictly by canonical immutable st.anchorEnd!
        const anchorEnd = st.anchorEnd;
        const gen = this.generation;
        const tape = this.replayQueue ? mergeBarsSorted(this.rawBars, this.replayQueue) : (this.rawBars || []);
        if (!tape.length) {
          clearCarry();
          return origReplayStart({ ...opts, from: anchorEnd - tfMs });
        }
        // Only load an expanded window if tape doesn't cover anchorEnd.
        if (tape[0].time >= anchorEnd || (tape[tape.length - 1].time < anchorEnd - tfMs && this.replayForwardExhausted === false)) {
          if (typeof this.loadReplayWindowAt === 'function') {
            const win = await this.loadReplayWindowAt(anchorEnd, gen);
            if (this.generation !== gen) return;
            if (Array.isArray(win) && win.length) {
              this.setBarSeries(win);
            }
          }
        }
        const liveTape = this.replayQueue ? mergeBarsSorted(this.rawBars, this.replayQueue) : (this.rawBars || []);
        const cutRes = computeTvReplayCut(
          liveTape,
          anchorEnd,
          tfMs,
          st.sourceSymbol === String(this.config?.market?.symbol || '') ? st.sourceBars : null,
          st.sourceTfMs,
          (bar) => barEndOf(this, bar, tfMs)
        );
        if (!cutRes || !cutRes.visible.length || !cutRes.queue.length) {
          clearCarry();
          return origReplayStart({ ...opts, from: Math.max(0, anchorEnd - tfMs) });
        }
        this.replayQueue = cutRes.queue;
        this.setBarSeries(cutRes.visible, { preserveView: true });
        st.anchorEnd = anchorEnd;
        st.partial = cutRes.partial;
        clearCarry();
        scheduleRestoreAfterOverlay(cutRes.visible);
        this.events?.emit?.('replay:start', {
          cursorTime: cutRes.cursorTime,
          anchorEnd,
          partial: cutRes.partial,
          remaining: this.replayQueue.length,
        });
        this.prefetchTicks?.();
        if (cutRes.visible.length < 600 && this.canHeal?.() && typeof this.replayLoadMore === 'function') {
          void this.replayLoadMore(Math.max(1200, 1400 - cutRes.visible.length));
        }
        if (cutRes.needsPartialRefinement) {
          void refinePartialIfNeeded(this, cutRes, gen);
        }
      };
    }

    const origReplayStep = typeof o.replayStep === 'function' ? o.replayStep.bind(o) : null;
    if (origReplayStep) {
      o.replayStep = function(...args) {
        const res = origReplayStep(...args);
        const last = this.rawBars?.at(-1);
        if (last && Number.isFinite(last.time)) {
          const tfMs = Math.max(1000, this.barIntervalMs?.() || tfToMs(this.config?.market?.timeframe));
          // Once the user steps, the developing candle completes and anchorEnd advances cleanly.
          st.anchorEnd = barEndOf(this, last, tfMs);
          st.partial = false;
          if (st.sourceSymbol === String(this.config?.market?.symbol || '') && tfMs <= st.sourceTfMs) {
            st.sourceBars = this.rawBars.slice(-900);
            st.sourceTfMs = tfMs;
          }
        }
        // Aggressive forward prefetch so Play never stalls on VPS latency.
        if (Array.isArray(this.replayQueue) && this.replayQueue.length <= 320 && !this.replayForwardExhausted) {
          void this.replayLoadForward?.();
        }
        return res;
      };
    }

    const mergeUniqueReplayTape = (rawBars, queue, wasPartial, formingBar = null) => {
      const base = wasPartial && Array.isArray(queue) && queue.length && rawBars?.length &&
        rawBars[rawBars.length - 1]?.time === queue[0]?.time
        ? rawBars.slice(0, -1)
        : (rawBars || []);
      const map = new Map();
      for (const b of base) if (b && Number.isFinite(b.time)) map.set(b.time, b);
      if (formingBar && Number.isFinite(formingBar.time)) map.set(formingBar.time, formingBar);
      for (const b of queue || []) if (b && Number.isFinite(b.time)) map.set(b.time, b);
      return [...map.values()].sort((a, b) => a.time - b.time);
    };

    const snapLiveExitView = (r, preservedSpacing) => {
      if (!r?.coords?.getViewport) return;
      r.__ncFlingCtrl?.stop?.();
      r.animator?.stop?.();
      r.panVelocity = 0;
      const curVp = r.coords.getViewport();
      const spacing = Number.isFinite(preservedSpacing) && preservedSpacing > 0
        ? preservedSpacing
        : curVp.barSpacing;
      const rightOffset = Number.isFinite(r.scene?.style?.margins?.right)
        ? r.scene.style.margins.right
        : 10;
      if (typeof r.clampViewport === 'function') {
        const clamped = r.clampViewport(spacing, rightOffset);
        r.coords.setViewport(clamped);
        r.targetBarSpacing = clamped.barSpacing;
      } else if (typeof r.applyViewport === 'function') {
        r.applyViewport({ barSpacing: spacing, rightOffset });
      } else {
        r.coords.setViewport({ barSpacing: spacing, rightOffset });
        r.targetBarSpacing = spacing;
      }
      const pp = r.scene?.panes?.get?.('price');
      if (pp) {
        pp.manualScale = null;
        r.liveEaseTime = 0;
        r.computeScales?.();
        r.easeScales?.(10000);
        if (pp.scaleTarget && Number.isFinite(pp.scaleTarget.min) && Number.isFinite(pp.scaleTarget.max) && pp.scaleTarget.max > pp.scaleTarget.min) {
          pp.scale = { ...pp.scaleTarget };
          pp.initialized = true;
        }
      }
      r.axisScaleButtons?.reposition?.();
      r.scheduler?.invalidate?.(4);
      r.emitViewportChange?.();
    };

    const visibleNeedForExit = (r, depthBars, preservedSpacing) => {
      const vp = r?.coords?.getViewport?.();
      const pitch = Math.max(1, ((preservedSpacing > 0 ? preservedSpacing : vp?.barSpacing) || 8) * (r?.coords?.spacingScale || 1));
      const width = r?.coords?.width > 0 ? r.coords.width : 1280;
      const screenNeed = Math.ceil(width / pitch) + 80;
      const fallback = Number.isFinite(depthBars) && depthBars > 0 ? depthBars : 500;
      return Math.max(350, Math.min(1200, Math.max(screenNeed, Math.min(fallback, 1200))));
    };

    const refreshStoreAfterExit = (ctrl, freshBars) => {
      const store = ctrl?.feed?.store;
      if (!store || !(store.series instanceof Map) || !Array.isArray(freshBars) || !freshBars.length) return;
      const sym = String(ctrl.config?.market?.symbol || '');
      const tf = String(ctrl.config?.market?.timeframe || '60');
      const sess = String(ctrl.config?.market?.session || '');
      const colonIdx = sym.indexOf(':');
      const prov = colonIdx >= 0 ? sym.slice(0, colonIdx).toLowerCase() : '';
      const ticker = colonIdx >= 0 ? sym.slice(colonIdx + 1) : sym;
      const suffix = sess && sess !== 'regular' ? `|${sess}` : '';
      const exactKey = `${prov}|${ticker}|${tf}${suffix}`;
      const closed = freshBars.length > 1 ? freshBars.slice(0, -1) : freshBars;
      let matched = false;
      for (const k of [...store.series.keys()]) {
        if (k === exactKey || (prov === '' && k.endsWith(`|${ticker}|${tf}${suffix}`))) {
          store.series.delete(k);
          store.coveredFrom?.delete?.(k);
          store.series.set(k, closed);
          store.coveredFrom?.set?.(k, closed[0].time);
          matched = true;
        }
      }
      if (!matched && exactKey.startsWith('|') === false) {
        store.series.set(exactKey, closed);
        store.coveredFrom?.set?.(exactKey, closed[0].time);
      }
    };

    const fetchFreshLiveTail = async (ctrl, limit) => {
      const market = ctrl?.config?.market;
      const runner = typeof ctrl?.feed?.inner?.loadRange === 'function'
        ? () => ctrl.feed.inner.loadRange(market, { limit })
        : typeof ctrl?.feed?.loadRange === 'function'
          ? () => ctrl.feed.loadRange(market, { limit })
          : null;
      if (!runner) return [];
      let timer = 0;
      try {
        const res = await Promise.race([
          runner(),
          new Promise((resolve) => { timer = setTimeout(() => resolve([]), 6000); }),
        ]);
        return Array.isArray(res) ? res : [];
      } catch {
        return [];
      } finally {
        clearTimeout(timer);
      }
    };

    const origReplayStop = typeof o.replayStop === 'function' ? o.replayStop.bind(o) : null;
    if (origReplayStop) {
      o.replayStop = function(...args) {
        if (!this.replayQueue) {
          st.anchorEnd = null;
          st.sourceBars = null;
          st.partial = false;
          clearSavedView();
          clearCarry();
        }
        return origReplayStop(...args);
      };
    }

    const origLoadLiveTail = typeof o.loadLiveTailAfterReplay === 'function' ? o.loadLiveTailAfterReplay.bind(o) : null;
    if (origLoadLiveTail) {
      o.loadLiveTailAfterReplay = function(...args) {
        if (st.exiting) return Promise.resolve();
        return origLoadLiveTail(...args);
      };
    }

    const origEndReplay = typeof o.endReplay === 'function' ? o.endReplay.bind(o) : null;
    if (origEndReplay) {
      o.endReplay = function(reason, opts) {
        const queue = this.replayQueue;
        const isAtomicExit = Boolean(
          queue &&
          reason !== null &&
          reason !== 'market' &&
          opts?.restore &&
          opts?.resume &&
          !st.carrying
        );
        if (!isAtomicExit) {
          if (reason !== null && reason !== 'market' && !st.carrying) {
            st.anchorEnd = null;
            st.sourceBars = null;
            st.partial = false;
            clearSavedView();
          }
          return origEndReplay(reason, opts);
        }

        // Single-pass atomic exit (TradingView "Jump to Real-Time" parity):
        // Never paint stale [...rawBars, ...replayQueue], never double-call reframeKeepZoom /
        // restartBarConsumers / stopLive+startLive, and never stitch holey cache bars.
        const r = getRenderer();
        const preservedSpacing = r?.coords?.getViewport?.()?.barSpacing || 0;
        const savedRaw = Array.isArray(this.rawBars) ? this.rawBars.slice() : [];
        const savedForming = this.replayForming?.bar || null;
        const wasPartial = st.partial;
        const depth = this.replayDepth;
        const targetBars = depth ? (depth.bars ?? 500) : (this.config?.market?.bars ?? 500);
        const hasTailLoader = typeof this.feed?.inner?.loadRange === 'function' || typeof this.feed?.loadRange === 'function';
        const needTail = reason !== 'finished' && hasTailLoader && (
          this.replayForwardExhausted === false ||
          (exitReloadsShortTape(this) && !tapeAtLiveEdge(this, Math.max(
            Array.isArray(queue) && queue.length > 0 ? queue[queue.length - 1].time : -Infinity,
            Number.isFinite(savedForming?.time) ? savedForming.time : -Infinity,
            savedRaw.length > 0 ? savedRaw[savedRaw.length - 1].time : -Infinity,
          )))
        );

        this.clearReplayTimer?.();
        this.replayForming = null;
        this.dropTickFetches?.();
        // Close the forward retry state of vela-patches/replay.mjs like the Vela endReplay does, so a
        // pending retry never fires and the next Replay never inherits a stale end ('live-edge',
        // 'hole' or 'error').
        if (this._ncFwdTimer != null) clearTimeout(this._ncFwdTimer);
        this._ncFwdTimer = null;
        this._ncFwdTries = 0;
        this._ncFwdEnd = null;
        this._ncFwdHole = null;
        this._ncFwdStalled = false;
        this._ncFwdResume = false;
        this.replayQueue = null;
        this.replayDepth = null;
        this.replayForwardExhausted = true;
        this.replayForwardInflight = null;
        if (depth) {
          if (depth.bars === undefined) delete this.config.market.bars;
          else this.config.market.bars = depth.bars;
        }
        st.anchorEnd = null;
        st.sourceBars = null;
        st.partial = false;
        clearSavedView();
        clearCarry();

        const finalize = (finalBars, usedFreshTail) => {
          if (Array.isArray(finalBars) && finalBars.length > 0) {
            if (usedFreshTail) refreshStoreAfterExit(this, finalBars);
            this.setBarSeries(finalBars, { preserveView: true });
            snapLiveExitView(r, preservedSpacing);
            this.restartBarConsumers?.({ blank: false });
          } else if (this.config?.live) {
            this.restartNativeIndicators?.();
            this.restartChartTypeEngine?.();
          }
          if (this.config?.live) {
            this.startLive?.();
          }
          this.events?.emit?.('replay:end', { reason });
        };

        if (!needTail) {
          const merged = mergeUniqueReplayTape(savedRaw, queue, wasPartial, savedForming);
          const finalBars = merged.length > targetBars ? merged.slice(merged.length - targetBars) : merged;
          finalize(finalBars, false);
          return;
        }

        const gen = this.generation;
        const mySeq = ++st.exitSeq;
        st.exiting = true;
        this.stopLive?.();
        const fetchLimit = visibleNeedForExit(r, targetBars, preservedSpacing);
        void fetchFreshLiveTail(this, fetchLimit).then((fresh) => {
          if (this.generation !== gen || this.replayQueue !== null || st.exitSeq !== mySeq) {
            if (st.exitSeq === mySeq) st.exiting = false;
            return;
          }
          st.exiting = false;
          if (Array.isArray(fresh) && fresh.length > 0) {
            finalize(fresh, true);
          } else {
            const merged = mergeUniqueReplayTape(savedRaw, queue, wasPartial, savedForming);
            const fallback = merged.length > targetBars ? merged.slice(merged.length - targetBars) : merged;
            finalize(fallback, false);
          }
        });
      };
    }
  }

  function installKeyboardShortcuts() {
    if (window.__ncTvReplayKeys) return;
    window.__ncTvReplayKeys = true;
    document.addEventListener('keydown', (e) => {
      const bar = document.querySelector('.replay-dock.is-open, .tv-rp-bar');
      if (!bar || !bar.closest('.is-open')) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
      const ws = window.__ncActiveWorkspace;
      if (!ws?.replay?.state?.active) return;
      if (e.code === 'Space' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        if (ws.replay.state.playing) ws.replay.pause();
        else ws.replay.play();
      } else if (e.key === 'ArrowRight' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !ws.replay.state.playing) {
        e.preventDefault();
        ws.replay.step();
      }
    });
  }

  function patchReplayTfBadge() {
    const tfEl = document.querySelector('[data-rp-tf]');
    if (!tfEl) return;
    const raw = window.__ncActiveWorkspace?.active?.chart?.market?.timeframe;
    if (!raw) return;
    const next = fmtTfBadge(raw);
    if (tfEl.textContent !== next) tfEl.textContent = next;
  }

  function mount() {
    const ws = window.__ncActiveWorkspace;
    if (!ws || ws.destroyed) return;
    for (const cell of ws.cells?.() || []) {
      installTvReplayOnChart(cell?.chart);
    }
    if (!ws.__ncTvReplayWsHooked) {
      ws.__ncTvReplayWsHooked = true;
      ws.on?.('cell:created', ({ id }) => installTvReplayOnChart(ws.cell(id)?.chart));
      ws.on?.('layout:changed', () => {
        for (const cell of ws.cells?.() || []) installTvReplayOnChart(cell?.chart);
      });
      ws.on?.('market:changed', patchReplayTfBadge);
      ws.replay?.on?.('replay:start', patchReplayTfBadge);
      ws.replay?.on?.('replay:step', patchReplayTfBadge);
    }
    installKeyboardShortcuts();
    patchReplayTfBadge();
  }

  window.__ncTvReplay = {
    tfToMs,
    fmtTfBadge,
    aggregatePartialBar,
    computeTvReplayCut,
    installTvReplayOnChart,
    mount,
  };

  if (typeof document !== 'undefined') {
    window.addEventListener('noobchart:workspace-mounted', mount);
    window.addEventListener('noobchart:tabs-changed', mount);
    if (document.readyState !== 'loading') mount();
    else document.addEventListener('DOMContentLoaded', mount, { once: true });
  }
})();
