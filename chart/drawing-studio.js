import { drawingTypes } from '@luxalgo/vela/plugin';
import { getNativeRenderer, applyImmediatePan, frameReadableView, isChartAtResetPosition, isChartDetachedFromLive } from './perf-optimizer.js';
import { cloudSync } from './supabase-sync.js';
import { confirmDeleteTemplate } from './vela-templates.js';
import { flushWorkspaceCloudNow, scopedStorage as localStorage } from '../workspace-cloud.mjs';

const LINE_TEMPLATE_TOOLS = new Set(['trendline', 'ray', 'extendedline', 'hline', 'hray', 'vline', 'crossline', 'infoline', 'trendangle']);
const AREA_TEMPLATE_TOOLS = new Set(['box', 'rotatedrect', 'ellipse', 'circle', 'triangle', 'parallelchannel', 'disjointchannel', 'flattopbottom']);

function isTemplateCompatible(savedType, targetType) {
  const a = String(savedType || 'trendline');
  const b = String(targetType || 'trendline');
  if (a === b) return true;
  if (LINE_TEMPLATE_TOOLS.has(a) && LINE_TEMPLATE_TOOLS.has(b)) return true;
  if (AREA_TEMPLATE_TOOLS.has(a) && AREA_TEMPLATE_TOOLS.has(b)) return true;
  return false;
}

function escapeTplHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const FAV_OPEN_KEY = 'noobchart_fav_open_v1';
const FAV_POS_KEY = 'noobchart_fav_pos_v1';
const FAV_LIST_KEY = 'noobchart_fav_tools_v1';
const FAV_RESET_V2_KEY = 'noobchart_fav_tools_default_empty_v2';
const TEMPLATES_KEY = 'noobchart_drawing_templates_v1';

const DEFAULT_FAVORITES = [];

const TOOL_ICONS = {
  trendline: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3.5 14.5L14.5 3.5"/><circle cx="3.5" cy="14.5" r="1.4" fill="var(--c-surface)"/><circle cx="14.5" cy="3.5" r="1.4" fill="var(--c-surface)"/></svg>',
  box: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3.5" y="4.5" width="11" height="9" rx="0.8"/><circle cx="3.5" cy="4.5" r="1.2" fill="var(--c-surface)"/><circle cx="14.5" cy="13.5" r="1.2" fill="var(--c-surface)"/></svg>',
  fibretracement: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"><path d="M3 4h12M3 7.3h12M3 10.6h12M3 14h12"/><circle cx="4.5" cy="14" r="1.2" fill="var(--c-surface)"/><circle cx="13.5" cy="4" r="1.2" fill="var(--c-surface)"/></svg>',
  hline: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2.5 9h13"/><circle cx="9" cy="9" r="1.5" fill="var(--c-surface)"/></svg>',
  hray: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4.5 9h11"/><circle cx="4.5" cy="9" r="1.5" fill="var(--c-surface)"/></svg>',
  vline: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M9 2.5v13"/><circle cx="9" cy="9" r="1.5" fill="var(--c-surface)"/></svg>',
  ray: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M4 14L15 3"/><circle cx="4" cy="14" r="1.4" fill="var(--c-surface)"/><circle cx="9.5" cy="8.5" r="1.3" fill="var(--c-surface)"/></svg>',
  extendedline: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2 16L16 2"/><circle cx="6.5" cy="11.5" r="1.3" fill="var(--c-surface)"/><circle cx="11.5" cy="6.5" r="1.3" fill="var(--c-surface)"/></svg>',
  parallelchannel: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"><path d="M3 11.5L12 2.5M6 15.5L15 6.5"/><circle cx="4.5" cy="10" r="1.2" fill="var(--c-surface)"/><circle cx="13.5" cy="8" r="1.2" fill="var(--c-surface)"/></svg>',
  regressionchannel: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"><path d="M3 11L13 3M5 15L15 7"/><path d="M4 13L14 5" stroke-dasharray="2 2"/></svg>',
  brush: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 3.2l2.3 2.3-7.3 7.3-3.2.9.9-3.2 7.3-7.3z"/></svg>',
  text: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 4.5h10M9 4.5v9.5M7 14h4"/></svg>',
  callout: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M3.5 4h11v7.5H8l-3 2.5v-2.5H3.5V4z"/></svg>',
  pricelabel: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M3.5 9l4-4h7v8h-7l-4-4z"/><circle cx="8" cy="9" r="1" fill="currentColor"/></svg>',
  infoline: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3.5 14.5L14.5 3.5"/><rect x="8.5" y="10" width="6" height="4" rx="0.8"/><circle cx="3.5" cy="14.5" r="1.2" fill="var(--c-surface)"/><circle cx="14.5" cy="3.5" r="1.2" fill="var(--c-surface)"/></svg>',
};

const DEFAULT_TEMPLATES = [];

function loadInitialTemplates() {
  const list = loadJson(TEMPLATES_KEY, DEFAULT_TEMPLATES);
  if (!Array.isArray(list)) return [];
  return list.filter((t) => t && typeof t === 'object' && typeof t.name === 'string');
}

function loadJson(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v != null ? v : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
    if (key === TEMPLATES_KEY) {
      cloudSync.scheduleSync('templates', () => cloudSync.pushTemplates(), 350);
      try { void flushWorkspaceCloudNow(); } catch {}
    }
    if (key === FAV_LIST_KEY) {
      cloudSync.scheduleSync('prefs', () => cloudSync.pushWorkspacePrefs(), 350);
      try { void flushWorkspaceCloudNow(); } catch {}
    }
  } catch {}
}

export class DrawingStudioController {
  constructor({ getWorkspace, getNavMode }) {
    this.getWorkspace = getWorkspace;
    this.getNavMode = getNavMode;
    this.favOpen = localStorage.getItem(FAV_OPEN_KEY) === '1';
    this.favPos = loadJson(FAV_POS_KEY, { x: 86, y: 84 });
    this.templates = loadInitialTemplates();
    this.unsubCell = [];
    this.navEl = null;
    this.favEl = null;
    this.tplPopoverEl = null;
    this.starToggleBtn = null;
    this.toolbarOrderObserver = null;
    this.installFloatingZOrderManager();
    this.mountNav();
    this.mountFavoritesBar();
    this.mountTemplatesPopover();
    this.installTemplatesFirstOrderHook();
    window.addEventListener('noobchart:cloud-hydrated', () => {
      try {
        this.templates = loadInitialTemplates();
        this.favOpen = localStorage.getItem(FAV_OPEN_KEY) === '1';
        const ch = this.getWorkspace?.()?.active?.chart;
        const savedFavs = loadJson(FAV_LIST_KEY, null);
        if (Array.isArray(savedFavs) && ch?.drawings?.setFavorites) {
          const curFavs = ch.drawings.favorites?.() || [];
          if (JSON.stringify(curFavs) !== JSON.stringify(savedFavs)) {
            try { ch.drawings.setFavorites(savedFavs); } catch {}
          }
        }
        this.renderFavoriteTools();
        this.syncToolTemplatesToCharts();
      } catch {}
    });
    window.addEventListener('noobchart:drawing-templates-changed', () => {
      try {
        this.templates = loadInitialTemplates();
      } catch {}
    });
    window.addEventListener('storage', (ev) => {
      if (ev?.key && String(ev.key).includes(TEMPLATES_KEY)) {
        try { this.templates = loadInitialTemplates(); } catch {}
      }
    });
  }

  syncToolTemplatesToCharts() {
    try {
      const ws = this.getWorkspace?.();
      const cells = ws?.cells?.() || [];
      const cloudApi = window.__ncCloudState?.toolTemplates;
      const toolMap = { ...(cloudApi?.load?.() || {}) };
      const byTool = new Map();
      for (const tpl of this.templates) {
        if (!tpl?.name) continue;
        const typesToPopulate = LINE_TEMPLATE_TOOLS.has(tpl.toolType)
          ? [...LINE_TEMPLATE_TOOLS]
          : AREA_TEMPLATE_TOOLS.has(tpl.toolType)
            ? [...AREA_TEMPLATE_TOOLS]
            : [String(tpl.toolType || 'trendline')];
        for (const tt of typesToPopulate) {
          const list = byTool.get(tt) || [];
          if (!list.some((x) => x.name.toLowerCase() === tpl.name.toLowerCase())) {
            list.push({
              name: tpl.name,
              settings: {
                style: structuredClone(tpl.style || { lineColor: tpl.lineColor || '#111827', lineWidth: tpl.lineWidth || 1, lineStyle: tpl.lineStyle || 'solid' }),
                ...(tpl.text ? { text: structuredClone(tpl.text) } : {}),
                ...(tpl.props ? { props: structuredClone(tpl.props) } : {}),
              },
            });
          }
          byTool.set(tt, list);
        }
      }
      for (const [tt, list] of byTool.entries()) {
        toolMap[tt] = list;
      }
      cloudApi?.save?.(toolMap);
      for (const c of cells) {
        c?.chart?.drawings?.setToolTemplates?.(toolMap);
      }
      window.dispatchEvent(new CustomEvent('noobchart:drawing-templates-changed'));
    } catch {}
  }

  installFloatingZOrderManager() {
    if (window.__ncBringToFront) return;
    let topZ = 240;
    const FLOATING_SEL = '.vela-dpop, .nc-fav-drawbar, .nc-draw-style-bar, .replay-dock, .nc-tpl-floating, .nc-ds-tpl-menu, [data-slot="dialog-positioner"]';
    window.__ncBringToFront = (el) => {
      if (!(el instanceof HTMLElement)) return;
      topZ += 1;
      if (topZ >= 1200) {
        const list = [...document.querySelectorAll(FLOATING_SEL)]
          .sort((a, b) => (Number(a.style.zIndex || 0) - Number(b.style.zIndex || 0)));
        let base = 240;
        for (const item of list) {
          item.style.zIndex = String(++base);
        }
        topZ = base + 1;
      }
      el.style.zIndex = String(topZ);
    };
    document.addEventListener('pointerdown', (e) => {
      const target = e.target instanceof Element ? e.target.closest(FLOATING_SEL) : null;
      if (target) window.__ncBringToFront(target);
    }, true);
  }

  // 1. Floating Chart Navigation Buttons (- +   < >   reset) — exact TradingView style + proximity reveal
  mountNav() {
    const nav = document.createElement('div');
    nav.className = 'nc-chart-nav';
    nav.setAttribute('aria-label', 'Chart zoom and scroll navigation');
    nav.innerHTML = `
      <div class="nc-nav-group">
        <button type="button" class="nc-nav-btn" data-nav="out" title="Zoom Out" aria-label="Zoom Out">
          <svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4.5 9h9"/></svg>
        </button>
        <button type="button" class="nc-nav-btn" data-nav="in" title="Zoom In" aria-label="Zoom In">
          <svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4.5 9h9M9 4.5v9"/></svg>
        </button>
      </div>
      <div class="nc-nav-group">
        <button type="button" class="nc-nav-btn" data-nav="left" title="Scroll Left" aria-label="Scroll Left">
          <svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M11.2 4.6L6.6 9l4.6 4.4"/></svg>
        </button>
        <button type="button" class="nc-nav-btn" data-nav="right" title="Scroll Right" aria-label="Scroll Right">
          <svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6.8 4.6L11.4 9l-4.6 4.4"/></svg>
        </button>
      </div>
      <div class="nc-nav-group">
        <button type="button" class="nc-nav-btn" data-nav="reset" title="Reset & Refresh Chart (Alt+R)" aria-label="Reset & Refresh Chart">
          <svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 9a5.5 5.5 0 1 1-1.6-3.9L14.8 7"/><path d="M14.8 3.2V7H11"/></svg>
        </button>
      </div>
    `;
    this.navEl = nav;
    this.navHostCell = null;

    nav.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-nav]');
      if (!btn) return;
      const chart = this.navHostCell?.chart || this.getWorkspace()?.active?.chart;
      const r = getNativeRenderer(chart);
      if (!chart) return;
      const act = btn.dataset.nav;
      if (act === 'reset') {
        if (isChartDetachedFromLive(chart) && chart.market?.symbol) {
          const orch = chart.orchestrator;
          const feedObj = orch?.feed?.inner || orch?.feed;
          const loader = typeof feedObj?.loadRange === 'function'
            ? feedObj.loadRange(chart.market.symbol, chart.market.timeframe, { limit: 500 })
            : typeof chart.setMarket === 'function'
              ? chart.setMarket({ symbol: chart.market.symbol, timeframe: chart.market.timeframe, force: true })
              : null;
          if (loader) {
            void Promise.resolve(loader)
              .then((res) => {
                const nextBars = Array.isArray(res) ? res : res?.bars;
                if (Array.isArray(nextBars) && nextBars.length && typeof orch?.setBarSeries === 'function') {
                  orch.setBarSeries(nextBars, { preserveView: false });
                  orch.notifySessionsBars?.('history');
                  orch.startLive?.();
                }
              })
              .catch(() => {})
              .finally(() => {
                frameReadableView(chart);
                this.syncResetButton(chart);
              });
            return;
          }
        }
        frameReadableView(chart);
        this.syncResetButton(chart);
        return;
      }
      if (!r?.coords) return;
      const vp = r.coords.getViewport();
      if (act === 'in' || act === 'out') {
        const factor = act === 'in' ? 1.18 : 1 / 1.18;
        const next = r.clampViewport(Math.max(0.5, Math.min(1000, vp.barSpacing * factor)), vp.rightOffset).barSpacing;
        const maxLive = Math.max(28, (r.coords.width / Math.max(1, vp.barSpacing)) * 0.35);
        let nextRO = vp.rightOffset;
        if (!(vp.rightOffset >= -2 && vp.rightOffset <= maxLive)) {
          const anchorX = r.coords.width * 0.5;
          const anchorLogical = r.coords.xToLogical(anchorX);
          const pitch = next * (r.coords.spacingScale || 1);
          if (pitch > 0) nextRO = anchorLogical + (r.coords.width - anchorX) / pitch - (r.coords.barCount - 1);
        }
        applyImmediatePan(r, { barSpacing: next, rightOffset: nextRO }, { skipAnimator: true });
      } else if (act === 'left' || act === 'right') {
        const pxPerBar = r.coords.pxPerBar() || 8;
        const deltaBars = (act === 'left' ? -140 : 140) / pxPerBar;
        applyImmediatePan(r, { barSpacing: vp.barSpacing, rightOffset: vp.rightOffset + deltaBars });
      }
    });
  }

  syncNavMode() {
    if (!this.navEl) return;
    this.navEl.dataset.navMode = this.getNavMode?.() || 'hover';
  }

  syncResetButton(chart = null) {
    const resetBtn = this._ncResetBtnEl || (this._ncResetBtnEl = this.navEl?.querySelector('[data-nav="reset"]'));
    if (!resetBtn) return;
    const targetChart = chart || this.navHostCell?.chart || this.getWorkspace()?.active?.chart;
    const atReset = isChartAtResetPosition(targetChart);
    if (this._ncLastResetChart === targetChart && this._ncLastResetHidden === atReset) return;
    this._ncLastResetChart = targetChart;
    this._ncLastResetHidden = atReset;
    if (resetBtn.hidden !== atReset) resetBtn.hidden = atReset;
    const resetGroup = this._ncResetGroupEl || (this._ncResetGroupEl = resetBtn.closest('.nc-nav-group'));
    if (resetGroup && resetGroup.hidden !== atReset) resetGroup.hidden = atReset;
  }

  // 2. Favorite Drawings Floating Toolbar + Left-Bottom Star Toggle — Screenshot 2
  mountFavoritesBar() {
    const bar = document.createElement('div');
    bar.className = 'nc-fav-drawbar';
    bar.hidden = !this.favOpen;
    bar.style.left = `${this.favPos.x}px`;
    bar.style.top = `${this.favPos.y}px`;
    bar.innerHTML = `
      <span class="nc-drag-grip" data-fav-grip title="Drag favorite tools bar">⋮⋮</span>
      <div class="nc-fav-tools" data-fav-tools></div>
    `;
    document.body.appendChild(bar);
    this.favEl = bar;
    this.favToolsEl = bar.querySelector('[data-fav-tools]');

    const grip = bar.querySelector('[data-fav-grip]');
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      window.__ncBringToFront?.(bar);
      const startX = e.clientX;
      const startY = e.clientY;
      const origX = this.favPos.x;
      const origY = this.favPos.y;
      const move = (ev) => {
        this.favPos = {
          x: Math.max(54, Math.min(window.innerWidth - 180, origX + (ev.clientX - startX))),
          y: Math.max(42, Math.min(window.innerHeight - 80, origY + (ev.clientY - startY))),
        };
        bar.style.left = `${Math.round(this.favPos.x)}px`;
        bar.style.top = `${Math.round(this.favPos.y)}px`;
      };
      const up = () => {
        saveJson(FAV_POS_KEY, this.favPos);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });

    this.renderFavoriteTools();
  }

  renderFavoriteTools() {
    if (!this.favToolsEl) return;
    const chart = this.getWorkspace()?.active?.chart;
    const allMetas = new Map();
    try {
      for (const m of drawingTypes()) allMetas.set(m.type, m);
    } catch {}

    let favList = [];
    if (localStorage.getItem(FAV_RESET_V2_KEY) !== '1') {
      localStorage.setItem(FAV_RESET_V2_KEY, '1');
      localStorage.setItem(FAV_OPEN_KEY, '0');
      this.favOpen = false;
      saveJson(FAV_LIST_KEY, []);
      if (chart?.drawings?.setFavorites) {
        try { chart.drawings.setFavorites([]); } catch {}
      }
      try {
        const rawWs = localStorage.getItem('noobchart_workspace_v2');
        if (rawWs) {
          const parsedWs = JSON.parse(rawWs);
          if (parsedWs && Array.isArray(parsedWs.favorites)) {
            delete parsedWs.favorites;
            localStorage.setItem('noobchart_workspace_v2', JSON.stringify(parsedWs));
          }
        }
      } catch {}
    } else {
      favList = chart?.drawings?.favorites?.() || [];
      if (!favList.length) {
        const saved = loadJson(FAV_LIST_KEY, null);
        favList = Array.isArray(saved) && saved.length ? saved : DEFAULT_FAVORITES.filter((t) => allMetas.has(t));
        if (chart?.drawings?.setFavorites && favList.length) {
          try { chart.drawings.setFavorites(favList); } catch {}
        }
      } else {
        saveJson(FAV_LIST_KEY, favList);
      }
    }
    if (this.favEl) {
      this.favEl.hidden = !this.favOpen || favList.length === 0;
    }

    const activeTool = (typeof chart?.drawings?.getTool === 'function' ? chart.drawings.getTool() : chart?.drawings?.activeTool) || null;
    this.favToolsEl.innerHTML = favList
      .filter((type) => allMetas.has(type))
      .map((type) => {
        const meta = allMetas.get(type);
        const ico = (typeof meta?.icon === 'string' && meta.icon.includes('<svg')) ? meta.icon : (TOOL_ICONS[type] || TOOL_ICONS.trendline);
        return `
          <button type="button" class="nc-fav-tool-btn ${activeTool === type ? 'is-active' : ''}" data-fav-tool="${type}" title="${meta.label || type}" aria-label="${meta.label || type}">
            ${ico}
          </button>
        `;
      }).join('');

    for (const btn of this.favToolsEl.querySelectorAll('[data-fav-tool]')) {
      btn.addEventListener('click', () => {
        const ch = this.getWorkspace()?.active?.chart;
        const t = btn.dataset.favTool;
        if (!ch?.drawings) return;
        const cur = typeof ch.drawings.getTool === 'function' ? ch.drawings.getTool() : ch.drawings.activeTool;
        ch.drawings.setTool(cur === t ? null : t);
        this.renderFavoriteTools();
      });
    }
  }

  toggleFavoritesBar(force = null) {
    this.favOpen = force !== null ? Boolean(force) : !this.favOpen;
    localStorage.setItem(FAV_OPEN_KEY, this.favOpen ? '1' : '0');
    this.renderFavoriteTools();
    if (this.favEl && !this.favEl.hidden) {
      window.__ncBringToFront?.(this.favEl);
    }
  }

  ensureLeftToolbarStar() {
    document.querySelectorAll('.nc-dtb-fav-btn').forEach((el) => el.remove());
    this.starToggleBtn = null;
  }

  placeTemplatesFirst() {
    const btns = document.querySelectorAll('[data-drawing-action="nc.drawing_templates"], button.vela-dpop-btn[aria-label="Templates"], button[aria-label="Templates"], [data-action-id="nc.drawing_templates"]');
    for (const tplBtn of btns) {
      const bar = tplBtn.parentElement;
      if (!bar) continue;
      const firstChild = bar.firstElementChild;
      const isGrip = firstChild && (
        firstChild.classList?.contains('vela-dpop-grip') ||
        firstChild.className?.includes?.('grip') ||
        firstChild.getAttribute?.('draggable') === 'true' ||
        firstChild.dataset?.drag !== undefined ||
        firstChild.tagName === 'DIV'
      );
      const anchor = isGrip ? firstChild.nextElementSibling : firstChild;
      if (anchor && anchor !== tplBtn) {
        bar.insertBefore(tplBtn, anchor);
      } else if (!anchor && bar.firstElementChild !== tplBtn) {
        bar.prepend(tplBtn);
      }
    }
  }

  observeCellToolbarHost(hostEl) {
    if (!hostEl || hostEl.__ncTplObserved) return;
    hostEl.__ncTplObserved = true;
    const mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (!m.addedNodes?.length) continue;
        for (const node of m.addedNodes) {
          if (node instanceof Element && (node.classList?.contains('vela-dpop') || (!node.classList?.contains('vela-sl') && node.querySelector?.('[data-drawing-action="nc.drawing_templates"], button[aria-label="Templates"]')))) {
            this.placeTemplatesFirst();
            return;
          }
        }
      }
    });
    mo.observe(hostEl, { childList: true });
    this.unsubCell.push(() => {
      mo.disconnect();
      hostEl.__ncTplObserved = false;
    });
  }

  installTemplatesFirstOrderHook() {
    // Run on pointer interaction ONLY when a floating drawing bar is actually visible (zero work when hidden/closed)
    const popups = document.getElementsByClassName('vela-dpop');
    const schedule = () => {
      if (popups.length === 0) return;
      let anyVisible = false;
      for (let i = 0; i < popups.length; i += 1) {
        if (popups[i]?.offsetParent !== null) {
          anyVisible = true;
          break;
        }
      }
      if (!anyVisible) return;
      Promise.resolve().then(() => this.placeTemplatesFirst());
    };
    document.addEventListener('pointerup', schedule, { passive: true });
    window.addEventListener('click', schedule, { passive: true });
  }

  // 3. Drawing Templates Menu integrated natively into Vela's floating toolbar (Screenshot 3 & 4)
  mountTemplatesPopover() {
    const pop = document.createElement('div');
    pop.className = 'nc-ds-tpl-menu nc-tpl-floating';
    pop.hidden = true;
    document.body.appendChild(pop);
    this.tplPopoverEl = pop;

    document.addEventListener('pointerdown', (e) => {
      if (!pop.hidden && !pop.contains(e.target) && !e.target.closest('[data-drawing-action="nc.drawing_templates"], [data-action-id="nc.drawing_templates"], button[aria-label="Templates"], [title="Templates"]')) {
        pop.hidden = true;
      }
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !pop.hidden) pop.hidden = true;
    });
  }

  openTemplatesForDrawing(ctx, drawing) {
    if (!this.tplPopoverEl || !drawing) return;
    if (!this.tplPopoverEl.hidden && this.tplPopoverTargetId === drawing.id) {
      this.tplPopoverEl.hidden = true;
      return;
    }
    this.tplPopoverTargetId = drawing.id;
    this.placeTemplatesFirst();
    this.renderTemplatesPopover(ctx, drawing);

    const anchor = document.querySelector('[data-drawing-action="nc.drawing_templates"], button.vela-dpop-btn[aria-label="Templates"], button[aria-label="Templates"], [data-action-id="nc.drawing_templates"], button[title="Templates"]');
    const rect = anchor?.getBoundingClientRect();
    const popW = 224;
    const popH = 220;
    const left = rect ? Math.min(window.innerWidth - popW - 10, Math.max(12, rect.left)) : Math.round(window.innerWidth / 2 - popW / 2);
    const fitsBelow = rect ? (rect.bottom + 6 + popH <= window.innerHeight - 10) : true;
    const top = rect
      ? (fitsBelow ? Math.min(window.innerHeight - 120, rect.bottom + 6) : Math.max(10, rect.top - popH - 6))
      : 140;
    this.tplPopoverEl.style.left = `${Math.round(left)}px`;
    this.tplPopoverEl.style.top = `${Math.round(top)}px`;
    this.tplPopoverEl.hidden = false;
    window.__ncBringToFront?.(this.tplPopoverEl);
  }

  renderTemplatesPopover(ctx, drawing) {
    const chart = ctx?.chart || this.getWorkspace()?.active?.chart;
    if (!this.tplPopoverEl || !chart) return;
    const toolType = String(drawing?.type || 'trendline');
    this.templates = loadInitialTemplates();
    const seenNames = new Set();
    const matching = [];
    for (let rawIdx = 0; rawIdx < this.templates.length; rawIdx += 1) {
      const t = this.templates[rawIdx];
      if (!t || !isTemplateCompatible(t.toolType, toolType)) continue;
      const key = String(t.name || '').trim().toLowerCase();
      if (!key || seenNames.has(key)) continue;
      seenNames.add(key);
      matching.push({ t, rawIdx });
    }

    this.tplPopoverEl.innerHTML = `
      <div data-tpl-save-wrap>
        <button type="button" class="rp-pop-item nc-ds-tpl-action" data-tpl-save>Save Drawing Template As...</button>
      </div>
      <button type="button" class="rp-pop-item nc-ds-tpl-action" data-tpl-default>Apply Default Drawing Template</button>
      ${matching.length ? '<div class="rp-pop-sep"></div>' : ''}
      <div class="nc-tpl-list">
        ${matching.length ? matching.map(({ t, rawIdx }) => `
          <div class="nc-tpl-row" data-tpl-apply="${rawIdx}">
            <span class="nc-tpl-name">${escapeTplHtml(t.name)}</span>
            <button type="button" class="nc-tpl-del" data-tpl-del="${rawIdx}" title="Delete template" aria-label="Delete ${escapeTplHtml(t.name)}">✕</button>
          </div>
        `).join('') : ''}
      </div>
    `;

    this.tplPopoverEl.querySelector('[data-tpl-save]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const wrap = this.tplPopoverEl.querySelector('[data-tpl-save-wrap]');
      if (!wrap) return;
      wrap.innerHTML = `
        <div class="nc-tv-tpl-form">
          <input type="text" class="nc-tv-tpl-input" data-tpl-name-input placeholder="Template name" maxlength="48" />
          <button type="button" class="nc-tv-tpl-commit" data-tpl-name-commit>Save</button>
        </div>
      `;
      const input = wrap.querySelector('[data-tpl-name-input]');
      const commit = wrap.querySelector('[data-tpl-name-commit]');
      const submit = () => {
        const name = input?.value?.trim();
        if (!name) {
          input?.focus();
          return;
        }
        const fresh = chart.drawings.all?.().find((d) => d.id === drawing.id) || drawing;
        const freshType = String(fresh?.type || toolType);
        const cleanProps = fresh.props ? structuredClone(fresh.props) : undefined;
        if (cleanProps && typeof cleanProps === 'object') {
          delete cleanProps.ncSymbol;
          delete cleanProps.ncCellId;
        }
        const entry = {
          name: name.slice(0, 48),
          toolType: freshType,
          lineColor: fresh.style?.lineColor || '#111827',
          lineWidth: fresh.style?.lineWidth || 1,
          lineStyle: fresh.style?.lineStyle || 'solid',
          textValue: fresh.text?.value || '',
          style: structuredClone(fresh.style || {}),
          text: fresh.text ? structuredClone(fresh.text) : undefined,
          props: cleanProps && Object.keys(cleanProps).length ? cleanProps : undefined,
          showOn: Array.isArray(fresh.showOn) ? [...fresh.showOn] : undefined,
          visibility: fresh.visibility ? structuredClone(fresh.visibility) : undefined,
        };
        this.templates = [
          ...this.templates.filter((x) => !(x.name.toLowerCase() === entry.name.toLowerCase() && isTemplateCompatible(x.toolType, freshType))),
          entry,
        ];
        saveJson(TEMPLATES_KEY, this.templates);
        this.syncToolTemplatesToCharts();
        void flushWorkspaceCloudNow();
        this.renderTemplatesPopover(ctx, fresh);
      };
      commit?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        submit();
      });
      input?.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Enter') {
          ev.preventDefault();
          submit();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          this.renderTemplatesPopover(ctx, drawing);
        }
      });
      input?.focus();
    });

    this.tplPopoverEl.querySelector('[data-tpl-default]')?.addEventListener('click', () => {
      chart.drawings.update(drawing.id, { style: { lineColor: '#111827', lineWidth: 1, lineStyle: 'solid' } });
      this.tplPopoverEl.hidden = true;
    });

    for (const row of this.tplPopoverEl.querySelectorAll('[data-tpl-apply]')) {
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-tpl-del]')) return;
        const idx = Number(row.dataset.tplApply);
        const tpl = this.templates[idx];
        const fresh = chart.drawings.all?.().find((d) => d.id === drawing.id) || drawing;
        if (tpl && fresh) {
          const cleanProps = tpl.props && typeof tpl.props === 'object' ? structuredClone(tpl.props) : null;
          if (cleanProps) {
            delete cleanProps.ncSymbol;
            delete cleanProps.ncCellId;
          }
          const preservedMeta = {};
          if (fresh.props?.ncSymbol) preservedMeta.ncSymbol = fresh.props.ncSymbol;
          if (fresh.props?.ncCellId) preservedMeta.ncCellId = fresh.props.ncCellId;
          const mergedProps = (cleanProps && Object.keys(cleanProps).length) || Object.keys(preservedMeta).length
            ? { ...(cleanProps || {}), ...preservedMeta }
            : undefined;
          const patch = {
            ...(mergedProps ? { props: mergedProps } : {}),
            style: { ...(fresh.style || {}), ...(tpl.style || {}), lineColor: tpl.lineColor, lineWidth: tpl.lineWidth, lineStyle: tpl.lineStyle },
          };
          if (tpl.text && typeof tpl.text === 'object') {
            patch.text = { ...(fresh.text || {}), ...tpl.text, value: tpl.textValue || fresh.text?.value || '' };
          } else if (tpl.textValue) {
            patch.text = { ...(fresh.text || {}), value: tpl.textValue };
          }
          if (Array.isArray(tpl.showOn)) patch.showOn = [...tpl.showOn];
          if (tpl.visibility && typeof tpl.visibility === 'object') patch.visibility = structuredClone(tpl.visibility);
          chart.drawings.update(fresh.id, patch);
        }
        this.tplPopoverEl.hidden = true;
      });
    }

    for (const del of this.tplPopoverEl.querySelectorAll('[data-tpl-del]')) {
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        const delIdx = Number(del.dataset.tplDel);
        const tpl = this.templates[delIdx];
        if (!tpl) return;
        void confirmDeleteTemplate(tpl.name, 'drawing template', () => {
          this.templates = this.templates.filter((x) => !(x.name.toLowerCase() === String(tpl.name).toLowerCase() && isTemplateCompatible(x.toolType, toolType)));
          saveJson(TEMPLATES_KEY, this.templates);
          this.syncToolTemplatesToCharts();
          void flushWorkspaceCloudNow();
          if (this.tplPopoverEl && !this.tplPopoverEl.hidden) {
            this.renderTemplatesPopover(ctx, drawing);
          }
        });
      });
    }
  }

  removeNativeCellControls(hostEl) {
    if (!hostEl) return;
    for (const btn of hostEl.querySelectorAll('.vela-cc-btn')) {
      btn.parentElement?.remove();
    }
  }

  bindNavProximity(cell) {
    const hostEl = cell?.host;
    if (!hostEl) return;
    this.removeNativeCellControls(hostEl);
    if (hostEl.__ncNavProxBound) return;
    hostEl.__ncNavProxBound = true;
    let cachedRect = null;
    let cachedAt = 0;

    const getRect = () => {
      const now = performance.now();
      if (!cachedRect || now - cachedAt > 300) {
        cachedRect = hostEl.getBoundingClientRect();
        cachedAt = now;
      }
      return cachedRect;
    };

    const onMove = (e) => {
      if (!this.navEl || (e.buttons & 1) !== 0) return;
      if ((this.navEl.dataset.navMode || 'hover') !== 'hover') {
        if (this.navEl.classList.contains('is-near')) this.navEl.classList.remove('is-near');
        return;
      }
      const rect = getRect();
      if (!rect.width || !rect.height) return;
      const y = e.clientY - rect.top;
      const bottomPx = this.navEl.classList.contains('above-replay') ? 84 : 36;
      const cy = rect.height - bottomPx - 14;
      if (Math.abs(y - cy) > 130) {
        if (this.navHostCell === cell && this.navEl.classList.contains('is-near')) {
          this.navEl.classList.remove('is-near');
        }
        return;
      }
      const x = e.clientX - rect.left;
      const cx = rect.width * 0.5;
      const near = Math.hypot(x - cx, y - cy) <= 130;
      if (near) {
        if (this.navHostCell !== cell) {
          this.navHostCell = cell;
          if (this.navEl.parentElement !== hostEl) hostEl.appendChild(this.navEl);
        }
        this.syncResetButton(cell.chart);
        if (!this.navEl.classList.contains('is-near')) this.navEl.classList.add('is-near');
      } else if (this.navHostCell === cell && this.navEl.classList.contains('is-near')) {
        this.navEl.classList.remove('is-near');
      }
    };

    const onLeave = () => {
      cachedRect = null;
      if (this.navEl && this.navHostCell === cell) {
        this.navEl.classList.remove('is-near');
      }
    };

    hostEl.addEventListener('pointermove', onMove, { passive: true });
    hostEl.addEventListener('pointerleave', onLeave, { passive: true });
    this.unsubCell.push(() => {
      hostEl.removeEventListener('pointermove', onMove);
      hostEl.removeEventListener('pointerleave', onLeave);
      hostEl.__ncNavProxBound = false;
    });
  }

  attachWorkspace(ws, { isReplayOpen } = {}) {
    for (const u of this.unsubCell) {
      try { u(); } catch {}
    }
    this.unsubCell = [];
    if (this.tplPopoverEl) this.tplPopoverEl.hidden = true;
    this.syncNavMode();

    if (!ws) {
      this.navHostCell = null;
      return;
    }
    const safeCell = () => {
      if (ws.destroyed) return null;
      try {
        const aid = ws.activeId;
        return (aid && ws.cell?.(aid)) || ws.cells?.()[0] || null;
      } catch {
        return null;
      }
    };
    const bindActiveCell = () => {
      const cell = safeCell();
      if (!cell) return;
      if (cell.host && this.navEl && this.navEl.parentElement !== cell.host) {
        this.navHostCell = cell;
        cell.host.appendChild(this.navEl);
      }
      let ch;
      try { ch = cell.chart; } catch { ch = null; }
      this.syncResetButton(ch);
      this.ensureLeftToolbarStar();
      this.renderFavoriteTools();
    };

    const onResetSync = (ev) => {
      let activeChart = null;
      try {
        activeChart = this.navHostCell?.chart || safeCell()?.chart || null;
      } catch {
        this.navHostCell = null;
        try { activeChart = safeCell()?.chart || null; } catch {}
      }
      if (!activeChart) return;
      if (!ev?.detail || ev.detail === activeChart) {
        this.syncResetButton(activeChart);
      }
    };
    window.addEventListener('noobchart:nav-reset-sync', onResetSync);
    this.unsubCell.push(() => window.removeEventListener('noobchart:nav-reset-sync', onResetSync));

    const onCloudHydrated = () => {
      this.templates = loadInitialTemplates();
      this.favorites = loadJson(FAV_LIST_KEY, DEFAULT_FAVORITES);
      this.renderFavoriteTools();
    };
    window.addEventListener('noobchart:cloud-hydrated', onCloudHydrated);
    this.unsubCell.push(() => window.removeEventListener('noobchart:cloud-hydrated', onCloudHydrated));

    bindActiveCell();
    this.syncToolTemplatesToCharts();
    window.setTimeout(() => {
      this.ensureLeftToolbarStar();
      for (const c of ws.cells()) this.removeNativeCellControls(c.host);
    }, 120);

    for (const cell of ws.cells()) {
      const ch = cell.chart;
      this.observeCellToolbarHost(cell.host);
      this.bindNavProximity(cell);
      this.unsubCell.push(
        ch.on('drawing:tool', () => this.renderFavoriteTools()),
        ch.on('drawing:selection', () => {
          this.placeTemplatesFirst();
          window.requestAnimationFrame(() => this.placeTemplatesFirst());
        }),
        ch.on('drawing:favorites', () => this.renderFavoriteTools()),
      );
    }

    this.unsubCell.push(
      ws.on('cell:active', bindActiveCell),
      ws.on('layout:changed', bindActiveCell),
      ws.on('cell:destroyed', ({ id }) => {
        if (this.navHostCell?.id === id) this.navHostCell = null;
      }),
      ws.on('cell:created', ({ id }) => {
        const c = ws.cell(id);
        if (!c?.chart) return;
        this.observeCellToolbarHost(c.host);
        this.bindNavProximity(c);
        this.unsubCell.push(
          c.chart.on('drawing:tool', () => this.renderFavoriteTools()),
          c.chart.on('drawing:selection', () => {
            this.placeTemplatesFirst();
            window.requestAnimationFrame(() => this.placeTemplatesFirst());
          }),
          c.chart.on('drawing:favorites', () => this.renderFavoriteTools()),
        );
      }),
    );

    if (this.navEl) {
      this.navEl.classList.toggle('above-replay', Boolean(isReplayOpen?.()));
    }
  }

  setReplayOpenState(open) {
    if (this.navEl) this.navEl.classList.toggle('above-replay', Boolean(open));
  }
}
