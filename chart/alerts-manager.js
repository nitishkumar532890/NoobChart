import { showToast } from './toast.js';
import { cloudSync } from './supabase-sync.js';
import { scopedStorage as localStorage } from '../workspace-cloud.mjs';
import { getNativeRenderer } from './perf-optimizer.js';

const ALERTS_KEY = 'noobchart_alerts_v1';

export const ALERT_CONDITIONS = [
  { id: 'crossing', label: 'Crossing' },
  { id: 'crossing_up', label: 'Crossing Up' },
  { id: 'crossing_down', label: 'Crossing Down' },
  { id: 'gt', label: 'Greater Than' },
  { id: 'lt', label: 'Less Than' },
];

export const TRIGGER_MODES = [
  { id: 'once', label: 'Once only' },
  { id: 'every', label: 'Every time' },
  { id: 'once_per_bar', label: 'Once per bar' },
  { id: 'once_per_bar_close', label: 'Once per bar close' },
];

export function formatAlertPrice(price) {
  const n = Number(price);
  if (!Number.isFinite(n)) return '0';
  return n >= 100
    ? n.toFixed(2)
    : n >= 1
      ? n.toFixed(4)
      : n.toFixed(6);
}

export function formatAlertPriceDisplay(price) {
  const n = Number(price);
  if (!Number.isFinite(n)) return '0';
  const decimals = n >= 100 ? 2 : n >= 1 ? 4 : 6;
  return n.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function shortTicker(symbol) {
  const raw = String(symbol || '').trim().toUpperCase();
  const base = raw.includes(':') ? raw.split(':').pop() : raw;
  return base || 'SYMBOL';
}

export function conditionLabel(id) {
  return ALERT_CONDITIONS.find((c) => c.id === id)?.label || 'Crossing';
}

export function drawingTypeDisplayName(type) {
  if (type === 'trendline') return 'Trend Line';
  if (type === 'hray') return 'Horizontal Ray';
  if (type === 'hline') return 'Horizontal Line';
  return 'Drawing';
}

export function evaluateDrawingPriceAt(drawingSpec, timeMs) {
  if (!drawingSpec || !Array.isArray(drawingSpec.anchors) || !drawingSpec.anchors.length) return null;
  const type = drawingSpec.type;
  const a0 = drawingSpec.anchors[0];
  if (!a0 || !Number.isFinite(Number(a0.price))) return null;
  if (type === 'hline') {
    return Number(a0.price);
  }
  if (type === 'hray') {
    const t0 = Number(a0.time);
    if (!drawingSpec.extendLeft && Number.isFinite(t0) && Number.isFinite(timeMs) && timeMs < t0) {
      return null;
    }
    return Number(a0.price);
  }
  if (type === 'trendline') {
    const a1 = drawingSpec.anchors[1];
    if (!a1 || !Number.isFinite(Number(a1.price))) return Number(a0.price);
    const t0 = Number(a0.time);
    const t1 = Number(a1.time);
    const p0 = Number(a0.price);
    const p1 = Number(a1.price);
    if (!Number.isFinite(timeMs) || !Number.isFinite(t0) || !Number.isFinite(t1)) return p1;
    const minT = Math.min(t0, t1);
    const maxT = Math.max(t0, t1);
    if (!drawingSpec.extendLeft && timeMs < minT) return null;
    if (!drawingSpec.extendRight && timeMs > maxT) return null;
    const dt = t1 - t0;
    if (Math.abs(dt) < 1) return p1;
    return p0 + ((p1 - p0) * (timeMs - t0)) / dt;
  }
  return null;
}

let sharedAlertAudioCtx = null;
function playAlertTone() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAlertAudioCtx || sharedAlertAudioCtx.state === 'closed') {
      sharedAlertAudioCtx = new AudioCtx();
    } else if (sharedAlertAudioCtx.state === 'suspended') {
      void sharedAlertAudioCtx.resume?.().catch(() => {});
    }
    const ctx = sharedAlertAudioCtx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1174.66, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.34);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.onended = () => {
      try { osc.disconnect(); gain.disconnect(); } catch {}
    };
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {}
}

export class AlertsManagerController {
  constructor({ getWorkspace, readLatestBar }) {
    this.getWorkspace = getWorkspace;
    this.readLatestBar = readLatestBar;
    this.alerts = this.loadAlerts();
    this.prevPriceBySymbol = new Map();
    this.workspace = null;
    this.cellLayers = new Map();
    this.unsubWs = [];
    this.syncRaf = 0;

    this.exposeBridge();
    window.addEventListener('noobchart:cloud-hydrated', () => {
      const next = this.loadAlerts();
      if (JSON.stringify(next) !== JSON.stringify(this.alerts)) {
        this.alerts = next;
        this.syncBadge();
        this.renderAlertLines();
        window.dispatchEvent(new CustomEvent('noobchart:alerts-changed'));
      }
    });
  }

  exposeBridge() {
    window.__ncAlertsBridge = {
      getAlerts: () => this.alerts.map((a) => ({ ...a })),
      getConditions: () => ALERT_CONDITIONS,
      getTriggerModes: () => TRIGGER_MODES,
      formatAlertPrice,
      formatAlertPriceDisplay,
      conditionLabel,
      shortTicker,
      open: (opts) => this.open(opts),
      openForDrawing: (chart, drawing) => this.openForDrawing(chart, drawing),
      createAlert: (payload) => this.createAlert(payload),
      updateAlert: (id, patch) => this.updateAlert(id, patch),
      toggleAlert: (id) => this.toggleAlert(id),
      deleteAlert: (id) => this.deleteAlert(id),
      clearInactive: () => this.clearInactive(),
    };
  }

  loadAlerts() {
    try {
      const hasBagAlerts = (() => {
        try {
          const rawApp = localStorage.getItem('noobchart_appearance_v1');
          const parsed = rawApp ? JSON.parse(rawApp) : null;
          return Array.isArray(parsed?._ncSyncBag?.alerts);
        } catch {
          return false;
        }
      })();
      const synced = window.__ncCloudState?.alerts?.load?.();
      if (Array.isArray(synced) && (synced.length > 0 || hasBagAlerts)) return synced;
      const raw = JSON.parse(localStorage.getItem(ALERTS_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  saveAlerts() {
    try {
      const sliced = this.alerts.slice(0, 80);
      this.alerts = sliced;
      localStorage.setItem(ALERTS_KEY, JSON.stringify(sliced));
      window.__ncCloudState?.alerts?.save?.(sliced);
      cloudSync.scheduleSync?.('prefs', () => cloudSync.pushWorkspacePrefs?.(), 400);
    } catch {}
    this.syncBadge();
    this.renderAlertLines();
    window.dispatchEvent(new CustomEvent('noobchart:alerts-changed'));
  }

  syncBadge() {
    const ws = this.getWorkspace?.();
    const activeCount = this.alerts.filter((a) => a.active).length;
    try {
      ws?.topbar?.setAlertCount?.(activeCount);
    } catch {}
    const btn = document.querySelector('.vela-widget-alerts');
    if (btn) {
      btn.setAttribute('aria-label', activeCount ? `Alerts (${activeCount} active)` : 'Price Alerts');
      btn.title = activeCount ? `Price Alerts (${activeCount} active)` : 'Price Alerts';
    }
  }

  open({ symbol, price, alertId, tab, drawing = null } = {}) {
    const ch = this.getWorkspace?.()?.active?.chart;
    const sym = String(symbol || ch?.market?.symbol || 'PEPPERSTONE:XAUUSD').toUpperCase();
    const latest = this.readLatestBar?.(ch)?.close;
    const targetPrice = Number.isFinite(Number(price))
      ? Number(price)
      : Number.isFinite(Number(latest))
        ? Number(latest)
        : 0;
    window.dispatchEvent(new CustomEvent('noobchart:open-alerts', {
      detail: { symbol: sym, price: targetPrice, alertId: alertId || null, tab: tab || null, drawing: drawing || null },
    }));
  }

  openForDrawing(chart, drawing) {
    const ch = chart || this.getWorkspace?.()?.active?.chart;
    if (!ch || !drawing) return;
    const type = drawing.type;
    if (type !== 'trendline' && type !== 'hray' && type !== 'hline') return;
    const sym = String(ch.market?.symbol || 'PEPPERSTONE:XAUUSD').toUpperCase();
    const latestBar = this.readLatestBar?.(ch);
    const snap = {
      type,
      anchors: Array.isArray(drawing.anchors) ? drawing.anchors.map((a) => ({ time: Number(a.time), price: Number(a.price) })) : [],
      extendLeft: Boolean(drawing.props?.extendLeft ?? drawing.extendLeft ?? (type === 'extendedline')),
      extendRight: Boolean(drawing.props?.extendRight ?? drawing.extendRight ?? (type === 'hray' || type === 'hline')),
    };
    const nowTime = Number(latestBar?.time ?? Date.now());
    const atNow = evaluateDrawingPriceAt(snap, nowTime) ?? Number(snap.anchors?.[snap.anchors.length - 1]?.price ?? snap.anchors?.[0]?.price ?? latestBar?.close ?? 0);
    const label = drawing.props?.text?.value?.trim?.() || drawingTypeDisplayName(type);
    this.open({
      symbol: sym,
      price: atNow,
      drawing: {
        id: drawing.id,
        type,
        label,
        price: atNow,
        anchors: snap.anchors,
        extendLeft: snap.extendLeft,
        extendRight: snap.extendRight,
      },
    });
  }

  createAlert({ symbol, condition = 'crossing', price, frequency = 'once', expiresAt = null, note = '', notifications = null, drawing = null }) {
    const sym = String(symbol || '').trim().toUpperCase();
    const target = Number(price);
    if (!sym || (!Number.isFinite(target) && !drawing)) return null;
    const isDrawing = Boolean(drawing && (drawing.type === 'trendline' || drawing.type === 'hray' || drawing.type === 'hline'));
    const safeTarget = Number.isFinite(target) ? target : Number(drawing?.anchors?.[0]?.price ?? 0);
    const alert = {
      id: `al_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      symbol: sym,
      condition,
      price: safeTarget,
      frequency,
      expiresAt: expiresAt ? Number(expiresAt) : null,
      note: String(note || '').trim(),
      drawingId: isDrawing ? String(drawing.id || '') : null,
      drawingType: isDrawing ? drawing.type : null,
      drawingLabel: isDrawing ? String(drawing.label || drawingTypeDisplayName(drawing.type)) : null,
      drawingSnapshot: isDrawing ? {
        type: drawing.type,
        anchors: Array.isArray(drawing.anchors) ? drawing.anchors.map((a) => ({ time: Number(a.time), price: Number(a.price) })) : [],
        extendLeft: Boolean(drawing.extendLeft),
        extendRight: Boolean(drawing.extendRight ?? (drawing.type === 'hray' || drawing.type === 'hline')),
      } : null,
      notifications: {
        app: notifications?.app !== false,
        toast: notifications?.toast !== false,
        sound: notifications?.sound !== false,
        telegram: false,
      },
      active: true,
      triggerCount: 0,
      lastTriggeredAt: null,
      lastBarTime: null,
      createdAt: Date.now(),
    };
    this.alerts.unshift(alert);
    this.saveAlerts();
    const desc = isDrawing
      ? `${drawingTypeDisplayName(drawing.type)} (${formatAlertPriceDisplay(safeTarget)})`
      : formatAlertPriceDisplay(safeTarget);
    showToast(`Alert set: ${shortTicker(sym)} ${conditionLabel(condition)} ${desc}`, 'success', 2600);
    return alert;
  }

  updateAlert(id, patch) {
    const item = this.alerts.find((a) => a.id === id);
    if (!item) return null;
    Object.assign(item, patch);
    if (patch.symbol) item.symbol = String(patch.symbol).toUpperCase();
    if (patch.price != null) item.price = Number(patch.price);
    this.saveAlerts();
    return item;
  }

  toggleAlert(id) {
    const item = this.alerts.find((a) => a.id === id);
    if (!item) return;
    item.active = !item.active;
    this.saveAlerts();
  }

  deleteAlert(id) {
    this.alerts = this.alerts.filter((a) => a.id !== id);
    this.saveAlerts();
  }

  clearInactive() {
    this.alerts = this.alerts.filter((a) => a.active);
    this.saveAlerts();
  }

  attachWorkspace(ws) {
    for (const u of this.unsubWs) {
      try { u(); } catch {}
    }
    this.unsubWs = [];
    for (const entry of this.cellLayers.values()) {
      entry.layerEl?.remove();
    }
    this.cellLayers.clear();
    if (this.syncRaf) {
      window.cancelAnimationFrame(this.syncRaf);
      this.syncRaf = 0;
    }

    this.workspace = ws || null;
    if (!ws) return;

    const bindCell = (cell) => {
      if (!cell?.host || this.cellLayers.has(cell.id)) return;
      const layer = document.createElement('div');
      layer.className = 'nc-alert-layer';
      cell.host.appendChild(layer);
      this.cellLayers.set(cell.id, { cell, layerEl: layer, items: new Map(), signature: '' });
      const ch = cell.chart;
      const hookRenderer = () => {
        const r = getNativeRenderer(ch);
        if (!r || r.__ncAlertSyncHooked) return Boolean(r);
        if (typeof r.paintData === 'function') {
          r.__ncAlertSyncHooked = true;
          const origPaintData = r.paintData.bind(r);
          r.paintData = (...args) => {
            const res = origPaintData(...args);
            if (this.alerts.length) this.schedulePositionSync();
            return res;
          };
        }
        return Boolean(r);
      };
      if (ch && !hookRenderer()) {
        ch.ready?.().then(hookRenderer).catch(() => {});
      }
      if (ch?.on) {
        this.unsubWs.push(
          ch.on('viewport:changed', () => { if (this.alerts.length) this.schedulePositionSync(); }),
          ch.on('drawing:edited', () => {
            this.syncDrawingsFromChart(ch);
            if (this.alerts.length) this.schedulePositionSync();
          }),
          ch.on('drawing:replaced', () => {
            this.syncDrawingsFromChart(ch);
            if (this.alerts.length) this.schedulePositionSync();
          }),
          ch.on('drawing:removed', ({ id } = {}) => {
            if (id) this.handleDrawingRemoved(ch, id);
          }),
        );
      }
    };

    for (const cell of ws.cells()) bindCell(cell);
    const onResize = () => { if (this.alerts.length) this.schedulePositionSync(); };
    window.addEventListener('resize', onResize, { passive: true });
    this.unsubWs.push(
      () => window.removeEventListener('resize', onResize),
      ws.on('cell:created', ({ id }) => {
        const c = ws.cell(id);
        if (c) bindCell(c);
        this.renderAlertLines();
      }),
      ws.on('cell:destroyed', ({ id }) => {
        const entry = this.cellLayers.get(id);
        entry?.layerEl?.remove();
        this.cellLayers.delete(id);
      }),
      ws.on('cell:active', () => this.renderAlertLines()),
    );

    this.renderAlertLines();
  }

  schedulePositionSync() {
    if (!this.alerts.length || this.syncRaf) return;
    this.syncRaf = window.requestAnimationFrame(() => {
      this.syncRaf = 0;
      if (this.alerts.length) this.positionAlertLines();
    });
  }

  resolveLiveDrawingSpec(alert, preferredChart = null) {
    if (!alert?.drawingId) return alert?.drawingSnapshot || null;
    const inspectChart = (ch) => {
      if (!ch?.drawings?.all) return null;
      if (String(ch.market?.symbol || '').toUpperCase() !== alert.symbol) return null;
      const found = ch.drawings.all().find((d) => d.id === alert.drawingId);
      if (!found) return null;
      return {
        type: found.type,
        anchors: Array.isArray(found.anchors) ? found.anchors.map((a) => ({ time: Number(a.time), price: Number(a.price) })) : [],
        extendLeft: Boolean(found.props?.extendLeft ?? found.extendLeft),
        extendRight: Boolean(found.props?.extendRight ?? found.extendRight ?? (found.type === 'hray' || found.type === 'hline')),
      };
    };
    if (preferredChart) {
      const hit = inspectChart(preferredChart);
      if (hit) return hit;
    }
    if (this.workspace) {
      for (const c of this.workspace.cells()) {
        if (!c?.chart || c.chart === preferredChart) continue;
        const hit = inspectChart(c.chart);
        if (hit) return hit;
      }
    }
    return alert?.drawingSnapshot || null;
  }

  syncDrawingsFromChart(chart) {
    const sym = String(chart?.market?.symbol || '').toUpperCase();
    if (!sym) return;
    const all = chart.drawings?.all?.() || [];
    const byId = new Map(all.map((d) => [d.id, d]));
    const latestBar = this.readLatestBar?.(chart);
    const nowTime = Number(latestBar?.time ?? Date.now());
    let changed = false;
    for (const a of this.alerts) {
      if (!a.drawingId || a.symbol !== sym) continue;
      const d = byId.get(a.drawingId);
      if (!d) continue;
      const nextSnap = {
        type: d.type,
        anchors: Array.isArray(d.anchors) ? d.anchors.map((pt) => ({ time: Number(pt.time), price: Number(pt.price) })) : [],
        extendLeft: Boolean(d.props?.extendLeft ?? d.extendLeft),
        extendRight: Boolean(d.props?.extendRight ?? d.extendRight ?? (d.type === 'hray' || d.type === 'hline')),
      };
      const nextPrice = evaluateDrawingPriceAt(nextSnap, nowTime) ?? Number(nextSnap.anchors?.[0]?.price ?? a.price);
      if (JSON.stringify(a.drawingSnapshot) !== JSON.stringify(nextSnap) || nextPrice !== a.price) {
        a.drawingSnapshot = nextSnap;
        a.price = Number.isFinite(nextPrice) ? nextPrice : a.price;
        changed = true;
      }
    }
    if (changed) this.saveAlerts();
  }

  handleDrawingRemoved(chart, drawingId) {
    const sym = String(chart?.market?.symbol || '').toUpperCase();
    const before = this.alerts.length;
    this.alerts = this.alerts.filter((a) => !(a.drawingId === drawingId && (!sym || a.symbol === sym)));
    if (this.alerts.length !== before) this.saveAlerts();
  }

  renderAlertLines() {
    if (!this.workspace) return;
    for (const entry of this.cellLayers.values()) {
      const { cell, layerEl, items } = entry;
      const sym = String(cell?.chart?.market?.symbol || cell?.symbol || '').toUpperCase();
      const matching = sym ? this.alerts.filter((a) => a.symbol === sym) : [];
      const sig = matching.map((a) => `${a.id}:${a.price}:${a.condition}:${a.active ? 1 : 0}:${a.note || ''}:${a.drawingType || ''}:${JSON.stringify(a.drawingSnapshot?.anchors || [])}`).join('|');
      if (entry.signature === sig) continue;
      entry.signature = sig;

      layerEl.replaceChildren();
      items.clear();

      for (const a of matching) {
        if (a.drawingType === 'trendline' || a.drawingType === 'hray') {
          const badge = document.createElement('div');
          badge.className = `nc-drawing-alert-badge${a.active ? '' : ' is-paused'}`;
          badge.hidden = true;
          badge.title = `${drawingTypeDisplayName(a.drawingType)} alert (${conditionLabel(a.condition)}) — click to edit`;
          const iconSpan = document.createElement('span');
          iconSpan.className = 'nc-drawing-alert-ico';
          iconSpan.innerHTML = `<svg viewBox="0 0 18 18" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="9.5" r="5.5"/><path d="M9 6.8v2.7l1.8 1.1"/></svg>`;
          const labelSpan = document.createElement('span');
          labelSpan.className = 'nc-drawing-alert-txt';
          labelSpan.textContent = `${conditionLabel(a.condition)} ${drawingTypeDisplayName(a.drawingType)}`;
          const pauseBtn = document.createElement('button');
          pauseBtn.type = 'button';
          pauseBtn.className = 'nc-alert-pill-btn';
          pauseBtn.title = a.active ? 'Pause alert' : 'Resume alert';
          pauseBtn.innerHTML = a.active
            ? `<svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5.5 3.5v9M10.5 3.5v9"/></svg>`
            : `<svg viewBox="0 0 16 16" width="10" height="10" fill="currentColor"><path d="M5 3.2l7 4.8-7 4.8V3.2z"/></svg>`;
          pauseBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.toggleAlert(a.id);
          });
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'nc-alert-pill-btn nc-alert-pill-btn--del';
          delBtn.title = 'Delete alert';
          delBtn.innerHTML = `<svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;
          delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.deleteAlert(a.id);
          });
          badge.append(iconSpan, labelSpan, pauseBtn, delBtn);
          badge.addEventListener('click', (e) => {
            if (e.target.closest('button')) return;
            e.stopPropagation();
            this.open({ symbol: a.symbol, price: a.price, alertId: a.id });
          });
          layerEl.appendChild(badge);
          items.set(a.id, { isDrawingBadge: true, alert: a, row: badge, lastX: null, lastY: null });
          continue;
        }
        const row = document.createElement('div');
        row.className = `nc-alert-line-row${a.active ? '' : ' is-paused'}`;
        row.hidden = true;

        const dash = document.createElement('div');
        dash.className = 'nc-alert-line-dash';
        dash.title = 'Drag up or down to move alert price';

        const pill = document.createElement('div');
        pill.className = 'nc-alert-pill';
        pill.title = 'Drag up/down to move alert, double-click to edit';
        const grip = document.createElement('span');
        grip.className = 'nc-alert-pill-grip';
        grip.innerHTML = `<svg viewBox="0 0 10 14" width="8" height="12" fill="currentColor" aria-hidden="true"><circle cx="2.5" cy="3" r="1"/><circle cx="7.5" cy="3" r="1"/><circle cx="2.5" cy="7" r="1"/><circle cx="7.5" cy="7" r="1"/><circle cx="2.5" cy="11" r="1"/><circle cx="7.5" cy="11" r="1"/></svg>`;

        const pillText = document.createElement('span');
        pillText.className = 'nc-alert-pill-text';
        const cond = conditionLabel(a.condition);
        pillText.textContent = `${shortTicker(a.symbol)} ${cond} ${formatAlertPriceDisplay(a.price)}`;

        const nudgePrice = (dir) => {
          const cur = Number(a.price);
          if (!Number.isFinite(cur)) return;
          const step = cur >= 1000 ? 0.5 : cur >= 100 ? 0.1 : cur >= 10 ? 0.01 : cur >= 1 ? 0.001 : 0.0001;
          const decs = cur >= 100 ? 2 : cur >= 1 ? 4 : 6;
          const next = Number((cur + dir * step).toFixed(decs));
          this.updateAlert(a.id, { price: next });
        };

        const stepUpBtn = document.createElement('button');
        stepUpBtn.type = 'button';
        stepUpBtn.className = 'nc-alert-pill-btn nc-alert-step-btn';
        stepUpBtn.title = 'Move alert up';
        stepUpBtn.setAttribute('aria-label', 'Move alert price up');
        stepUpBtn.innerHTML = `<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 7.5L6 4l3.5 3.5"/></svg>`;
        stepUpBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          nudgePrice(1);
        });

        const stepDownBtn = document.createElement('button');
        stepDownBtn.type = 'button';
        stepDownBtn.className = 'nc-alert-pill-btn nc-alert-step-btn';
        stepDownBtn.title = 'Move alert down';
        stepDownBtn.setAttribute('aria-label', 'Move alert price down');
        stepDownBtn.innerHTML = `<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.5L6 8l3.5-3.5"/></svg>`;
        stepDownBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          nudgePrice(-1);
        });

        const pauseBtn = document.createElement('button');
        pauseBtn.type = 'button';
        pauseBtn.className = 'nc-alert-pill-btn';
        pauseBtn.title = a.active ? 'Pause alert' : 'Resume alert';
        pauseBtn.setAttribute('aria-label', a.active ? 'Pause alert' : 'Resume alert');
        pauseBtn.innerHTML = a.active
          ? `<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5.5 3.5v9M10.5 3.5v9"/></svg>`
          : `<svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor"><path d="M5 3.2l7 4.8-7 4.8V3.2z"/></svg>`;
        pauseBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.toggleAlert(a.id);
        });

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'nc-alert-pill-btn';
        editBtn.title = 'Edit alert';
        editBtn.setAttribute('aria-label', 'Edit alert');
        editBtn.innerHTML = `<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="2.2"/><path d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3"/></svg>`;
        editBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.open({ symbol: a.symbol, price: a.price, alertId: a.id });
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'nc-alert-pill-btn nc-alert-pill-btn--del';
        delBtn.title = 'Delete alert';
        delBtn.setAttribute('aria-label', 'Delete alert');
        delBtn.innerHTML = `<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.deleteAlert(a.id);
        });

        pill.append(grip, pillText, stepUpBtn, stepDownBtn, pauseBtn, editBtn, delBtn);
        pill.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          this.open({ symbol: a.symbol, price: a.price, alertId: a.id });
        });

        const axisTag = document.createElement('div');
        axisTag.className = 'nc-alert-axis-tag';
        axisTag.title = 'Drag up/down to adjust alert price';
        axisTag.textContent = formatAlertPriceDisplay(a.price);

        const startVerticalDrag = (downEv) => {
          if (downEv.button !== 0 || downEv.target.closest('button')) return;
          const r = getNativeRenderer(cell?.chart);
          const coords = r?.coords;
          const panes = r?.scene?.orderedPanes?.();
          const pricePane = Array.isArray(panes) ? (panes.find((p) => p.kind === 'price') || panes[0]) : null;
          if (!coords?.yToPrice || !pricePane?.scale || !pricePane?.bounds) return;

          downEv.preventDefault();
          downEv.stopPropagation();
          const layerRect = layerEl.getBoundingClientRect();
          const minY = (pricePane.bounds.top ?? 0) + 4;
          const maxY = (pricePane.bounds.top ?? 0) + (pricePane.bounds.height ?? 0) - 4;
          const startClientY = downEv.clientY;
          let moved = false;
          let livePrice = Number(a.price);
          const itemObj = items.get(a.id);
          if (itemObj) itemObj.dragging = true;
          row.classList.add('is-dragging');
          document.body.style.cursor = 'ns-resize';

          const onMove = (moveEv) => {
            if (Math.abs(moveEv.clientY - startClientY) > 2) moved = true;
            const localY = Math.max(minY, Math.min(maxY, moveEv.clientY - layerRect.top));
            const rawPrice = coords.yToPrice(localY, pricePane.scale, pricePane.bounds);
            if (!Number.isFinite(rawPrice)) return;
            const decs = rawPrice >= 100 ? 2 : rawPrice >= 1 ? 4 : 6;
            livePrice = Number(rawPrice.toFixed(decs));
            row.style.transform = `translate3d(0, ${Math.round(localY)}px, 0)`;
            if (itemObj) itemObj.lastY = Math.round(localY);
            axisTag.textContent = formatAlertPriceDisplay(livePrice);
            pillText.textContent = `${shortTicker(a.symbol)} ${cond} ${formatAlertPriceDisplay(livePrice)}`;
          };

          const finishDrag = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', finishDrag);
            window.removeEventListener('pointercancel', finishDrag);
            document.body.style.cursor = '';
            row.classList.remove('is-dragging');
            if (itemObj) itemObj.dragging = false;
            if (moved && Number.isFinite(livePrice) && livePrice !== Number(a.price)) {
              this.updateAlert(a.id, { price: livePrice });
              showToast(`Alert moved to ${formatAlertPriceDisplay(livePrice)}`, 'info', 1400);
            }
          };

          window.addEventListener('pointermove', onMove, { passive: true });
          window.addEventListener('pointerup', finishDrag);
          window.addEventListener('pointercancel', finishDrag);
        };

        pill.addEventListener('pointerdown', startVerticalDrag);
        axisTag.addEventListener('pointerdown', startVerticalDrag);
        dash.addEventListener('pointerdown', startVerticalDrag);

        row.append(dash, pill, axisTag);
        layerEl.appendChild(row);
        items.set(a.id, { alert: a, row, dash, axisTag, lastY: null, lastPlotW: null, dragging: false });
      }
    }
    this.positionAlertLines();
  }

  positionAlertLines() {
    for (const entry of this.cellLayers.values()) {
      if (!entry.items.size) continue;
      const r = getNativeRenderer(entry.cell?.chart);
      const coords = r?.coords;
      const panes = r?.scene?.orderedPanes?.();
      const pricePane = Array.isArray(panes) ? (panes.find((p) => p.kind === 'price') || panes[0]) : null;
      if (!coords || !pricePane?.scale || !pricePane?.bounds) continue;

      const plotW = Math.max(0, Math.round(coords.width || 0));
      const minY = pricePane.bounds.top ?? 0;
      const maxY = minY + (pricePane.bounds.height ?? 0);
      const vp = coords.getViewport?.();
      const sc = pricePane.scale;
      const posSig = `${plotW}|${minY}|${maxY}|${sc.min}|${sc.max}|${sc.log ? 1 : 0}|${vp?.barSpacing ?? 0}|${vp?.rightOffset ?? 0}|${entry.signature}`;
      if (entry.lastPosSig === posSig) continue;
      entry.lastPosSig = posSig;

      for (const item of entry.items.values()) {
        if (item.isDrawingBadge) {
          const spec = this.resolveLiveDrawingSpec(item.alert, entry.cell?.chart);
          const anchors = spec?.anchors;
          if (!anchors?.length) {
            if (!item.row.hidden) item.row.hidden = true;
            continue;
          }
          const a0 = anchors[0];
          const a1 = anchors[1];
          const tMid = (item.alert.drawingType === 'trendline' && a1)
            ? (Number(a0.time) + Number(a1.time)) / 2
            : Number(a0.time);
          const pMid = (item.alert.drawingType === 'trendline' && a1)
            ? (Number(a0.price) + Number(a1.price)) / 2
            : Number(a0.price);
          const rawX = coords.timeToX?.(tMid);
          const rawY = coords.priceToY?.(pMid, pricePane.scale, pricePane.bounds);
          if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || rawX < 8 || rawX > plotW - 12 || rawY < minY + 8 || rawY > maxY - 8 || plotW < 60) {
            if (!item.row.hidden) item.row.hidden = true;
            item.lastX = item.lastY = null;
            continue;
          }
          const bx = Math.round(rawX + (item.alert.drawingType === 'hray' ? 12 : 0));
          const by = Math.round(rawY - 22);
          if (item.row.hidden) item.row.hidden = false;
          if (item.lastX !== bx || item.lastY !== by) {
            item.lastX = bx;
            item.lastY = by;
            item.row.style.transform = `translate3d(${bx}px, ${by}px, 0)`;
          }
          continue;
        }
        if (item.dragging) continue;
        const rawY = coords.priceToY(item.alert.price, pricePane.scale, pricePane.bounds);
        if (!Number.isFinite(rawY) || rawY < minY + 4 || rawY > maxY - 4 || plotW < 40) {
          if (!item.row.hidden) item.row.hidden = true;
          item.lastY = null;
          continue;
        }
        const y = Math.round(rawY);
        if (item.row.hidden) item.row.hidden = false;
        if (item.lastY !== y) {
          item.lastY = y;
          item.row.style.transform = `translate3d(0, ${y}px, 0)`;
        }
        if (item.lastPlotW !== plotW) {
          item.lastPlotW = plotW;
          item.dash.style.width = `${plotW}px`;
          item.axisTag.style.left = `${plotW}px`;
        }
      }
    }
  }

  evaluateBar(symbol, bar, sourceLabel = 'Live') {
    if (!this.alerts.length || !symbol || !bar) return;
    const sym = String(symbol).toUpperCase();
    const close = Number(bar.close);
    const high = Number.isFinite(Number(bar.high)) ? Number(bar.high) : close;
    const low = Number.isFinite(Number(bar.low)) ? Number(bar.low) : close;
    if (!Number.isFinite(close)) return;

    const barTime = Number(bar.time ?? Date.now());
    const prevClose = this.prevPriceBySymbol.get(sym);
    this.prevPriceBySymbol.set(sym, close);

    let dirty = false;
    const now = Date.now();
    for (const a of this.alerts) {
      if (!a.active || a.symbol !== sym) continue;
      if (a.expiresAt && now > Number(a.expiresAt)) {
        a.active = false;
        dirty = true;
        continue;
      }
      if (a.frequency === 'every' && a.lastTriggeredAt && now - a.lastTriggeredAt < 10_000) continue;
      if ((a.frequency === 'once_per_bar' || a.frequency === 'once_per_bar_close') && bar.time != null && a.lastBarTime === bar.time) {
        continue;
      }

      let target = Number(a.price);
      if (a.drawingType) {
        const spec = this.resolveLiveDrawingSpec(a);
        const computed = evaluateDrawingPriceAt(spec, barTime);
        if (!Number.isFinite(computed)) continue;
        target = computed;
        if (Math.abs(target - Number(a.price)) > 1e-8) {
          a.price = target;
        }
      }
      if (!Number.isFinite(target)) continue;

      let hit;
      if (a.condition === 'gt') hit = high >= target;
      else if (a.condition === 'lt') hit = low <= target;
      else if (a.condition === 'crossing_up') {
        hit = prevClose != null ? (prevClose < target && (high >= target || close >= target)) : (low <= target && high >= target);
      } else if (a.condition === 'crossing_down') {
        hit = prevClose != null ? (prevClose > target && (low <= target || close <= target)) : (low <= target && high >= target);
      } else {
        hit = (low <= target && high >= target) || (prevClose != null && ((prevClose < target && close >= target) || (prevClose > target && close <= target)));
      }

      if (hit) {
        a.triggerCount = (a.triggerCount || 0) + 1;
        a.lastTriggeredAt = now;
        if (bar.time != null) a.lastBarTime = bar.time;
        if (a.frequency === 'once') a.active = false;
        dirty = true;
        if (a.notifications?.sound !== false) playAlertTone();
        const extra = a.note ? ` — ${a.note}` : '';
        const targetText = a.drawingType
          ? `${drawingTypeDisplayName(a.drawingType)} (${formatAlertPriceDisplay(target)})`
          : formatAlertPriceDisplay(target);
        if (a.notifications?.toast !== false) {
          showToast(`[${sourceLabel} Alert] ${shortTicker(sym)} ${conditionLabel(a.condition).toLowerCase()} ${targetText}${extra}`, 'success', 4800, { alertHit: true });
        }
      }
    }

    if (dirty) {
      this.saveAlerts();
    }
  }
}
