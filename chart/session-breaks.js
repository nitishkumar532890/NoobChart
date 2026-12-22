import { getNativeRenderer } from './perf-optimizer.js';
import { getSessionAnchorUtcMs } from './market-sessions.js';
import { cloudSync } from './supabase-sync.js';
import { flushWorkspaceCloudNow, scopedStorage as localStorage } from '../workspace-cloud.mjs';

const SESSION_BREAKS_KEY = 'noobchart_session_breaks_v1';

export class SessionBreaksController {
  constructor() {
    this.enabled = false;
    try {
      const synced = globalThis.__ncCloudState?.sessionBreaks?.load?.();
      this.enabled = synced !== undefined ? Boolean(synced) : localStorage.getItem(SESSION_BREAKS_KEY) === '1';
    } catch {}
    this.workspace = null;
    this.unsubs = [];
    this.cellCanvases = new Map();
    this.syncRaf = 0;

    globalThis.__ncSessionBreaks = {
      isEnabled: () => this.isEnabled(),
      setEnabled: (v) => this.setEnabled(v),
      toggle: () => this.toggle(),
    };
    window.addEventListener('noobchart:cloud-hydrated', () => this.reloadFromStorage());
  }

  isEnabled() {
    return Boolean(this.enabled);
  }

  setEnabled(next) {
    const val = Boolean(next);
    this.enabled = val;
    try {
      localStorage.setItem(SESSION_BREAKS_KEY, val ? '1' : '0');
      globalThis.__ncCloudState?.sessionBreaks?.save?.(val);
      void flushWorkspaceCloudNow();
    } catch {}
    cloudSync.scheduleSync('prefs', () => cloudSync.pushWorkspacePrefs(), 350);
    for (const entry of this.cellCanvases.values()) {
      entry.lastSig = '';
      if (entry.canvas) entry.canvas.style.display = val ? '' : 'none';
    }
    this.ensureLoop();
    this.drawAll(true);
    return val;
  }

  ensureLoop() {
    if (this.syncRaf) {
      window.cancelAnimationFrame(this.syncRaf);
      this.syncRaf = 0;
    }
  }

  toggle() {
    return this.setEnabled(!this.enabled);
  }

  reloadFromStorage() {
    try {
      const synced = globalThis.__ncCloudState?.sessionBreaks?.load?.();
      this.enabled = synced !== undefined ? Boolean(synced) : localStorage.getItem(SESSION_BREAKS_KEY) === '1';
    } catch {}
    for (const entry of this.cellCanvases.values()) entry.lastSig = '';
    this.drawAll(true);
  }

  mountWorkspace(ws) {
    if (this.workspace === ws) return;
    for (const u of this.unsubs) {
      try { u(); } catch {}
    }
    this.unsubs = [];
    for (const entry of this.cellCanvases.values()) {
      entry?.canvas?.remove();
    }
    this.cellCanvases.clear();
    this.workspace = ws || null;
    if (!ws) return;

    const bindCell = (cell) => {
      if (!cell?.id || !cell?.host) return;
      const plot = cell.host.querySelector('.vela-plot') || cell.host;
      if (getComputedStyle(plot).position === 'static') plot.style.position = 'relative';
      if (this.cellCanvases.has(cell.id)) return;
      const canvas = document.createElement('canvas');
      canvas.className = 'nc-session-breaks-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      canvas.style.display = this.enabled ? '' : 'none';
      plot.appendChild(canvas);
      const entry = { cell, plot, canvas, lastSig: '' };
      this.cellCanvases.set(cell.id, entry);

      // Paint session breaks synchronously right after native paintData so dotted lines move 1:1 with candles (0 shimmer)
      const hookRenderer = () => {
        const r = getNativeRenderer(cell?.chart);
        if (!r || r.__ncSessionBreaksHooked) return Boolean(r);
        if (typeof r.paintData === 'function') {
          r.__ncSessionBreaksHooked = true;
          const origPaintData = r.paintData.bind(r);
          r.paintData = (...args) => {
            const res = origPaintData(...args);
            if (this.enabled) this.drawEntry(entry, false);
            return res;
          };
        }
        return Boolean(r);
      };
      if (!hookRenderer()) {
        cell?.chart?.ready?.().then(hookRenderer).catch(() => {});
      }
    };

    const initialCells = typeof ws.cells === 'function' ? ws.cells() : (Array.isArray(ws.cells) ? ws.cells : []);
    for (const c of initialCells) bindCell(c);
    this.unsubs.push(
      ws.on('cell:created', ({ id, cell }) => {
        const c = cell || ws.cell?.(id);
        if (c) bindCell(c);
      }),
      ws.on('cell:destroyed', ({ id }) => {
        const entry = this.cellCanvases.get(id);
        entry?.canvas?.remove();
        this.cellCanvases.delete(id);
      }),
    );

    this.ensureLoop();
    if (this.enabled) this.drawAll(true);
  }

  drawAll(force = false) {
    for (const entry of this.cellCanvases.values()) {
      this.drawEntry(entry, force);
    }
  }

  drawEntry(entry, force = false) {
    const isLight = document.documentElement.dataset.theme === 'light'
      && document.documentElement.dataset.canvasTone !== 'dark';
    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));

    const { cell, canvas } = entry;
    const r = getNativeRenderer(cell?.chart);
    const coords = r?.coords;
    const panes = r?.scene?.orderedPanes?.();
    const firstPane = Array.isArray(panes) ? panes[0] : null;
    const plotW = Math.max(0, Math.round(coords?.width || 0));
    const plotH = Math.max(0, Math.round(coords?.dataHeight || coords?.height || firstPane?.bounds?.height || 0));

    if (!this.enabled || !coords || !plotW || !plotH) {
      const clearedSig = `off:${plotW}:${plotH}`;
      if (entry.lastSig !== clearedSig) {
        entry.lastSig = clearedSig;
        const ctx = canvas.getContext('2d');
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
      }
      return;
    }

    const barMs = Number(coords.barInterval || 0);
    const tfRaw = String(cell?.chart?.market?.timeframe || '').toUpperCase();
    const isDailyOrHigher = barMs >= 86_400_000 || ['D', 'W', 'M', '1D', '1W', '1M'].includes(tfRaw) || (cell?.chart?.orchestrator?.barIntervalMs?.() || 0) >= 86_400_000;
    if (isDailyOrHigher) {
      const dailySig = `daily:${plotW}:${plotH}:${barMs}:${tfRaw}`;
      if (entry.lastSig !== dailySig) {
        entry.lastSig = dailySig;
        const ctx = canvas.getContext('2d');
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
      }
      return;
    }

    const symbol = String(cell?.chart?.market?.symbol || cell?.symbol || '');
    const vp = coords.getViewport?.() || {};
    const sig = `2:${plotW}:${plotH}:${vp.barSpacing}:${vp.rightOffset}:${coords.barCount}:${barMs}:${symbol}:${isLight ? 'l' : 'd'}:${dpr}`;
    if (!force && entry.lastSig === sig) return;
    entry.lastSig = sig;

    const targetW = Math.round(plotW * dpr);
    const targetH = Math.round(plotH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    canvas.style.width = `${plotW}px`;
    canvas.style.height = `${plotH}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, plotW, plotH);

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
      let prevAnchor = getSessionAnchorUtcMs(coords.logicalToTime(startIdx - 1), symbol);
      let lastDrawnAnchor = prevAnchor;
      let lastDrawnX = -999;

      for (let i = startIdx; i <= endIdx; i++) {
        const curTime = coords.logicalToTime(i);
        if (!Number.isFinite(curTime)) continue;
        const curAnchor = getSessionAnchorUtcMs(curTime, symbol);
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
  }
}
