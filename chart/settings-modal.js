import { createTheme } from '@luxalgo/vela';
import { frameReadableView } from './perf-optimizer.js';
import { openHexColorPicker, closeHexColorPicker } from './hex-picker.js';
import { showToast } from './toast.js';
import { cloudSync } from './supabase-sync.js';
import { scopedStorage as localStorage, flushWorkspaceCloudNow } from '../workspace-cloud.mjs';
import { rememberChartTheme } from '../chart-polish.mjs';

const STORAGE_KEY = 'noobchart_appearance_v1';
const LEGACY_STYLE_IDS = { candle: 'candles', bar: 'bars', heikinAshi: 'heikinashi' };
export function normalizePriceStyleId(id) {
  if (!id || typeof id !== 'string') return 'candles';
  return LEGACY_STYLE_IDS[id] ?? id;
}
export const TV_FONT_STACK = "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

export const THEME_PRESETS = {
  obsidian: {
    id: 'obsidian',
    label: 'NoobChart Obsidian',
    base: 'dark',
    accent: '#4f80ff',
    background: '#0b0e14',
    backgroundBottom: '#07090d',
    surface: '#131722',
    surface2: '#1c212e',
    textColor: '#f8fafc',
    gridColor: '#1e2533',
    crosshairColor: '#cbd5e1',
    upColor: '#00c08b',
    downColor: '#ff3648',
    borderUpColor: '#00c08b',
    borderDownColor: '#ff3648',
    wickUpColor: '#00c08b',
    wickDownColor: '#ff3648',
  },
  tradingview: {
    id: 'tradingview',
    label: 'TradingView Classic',
    base: 'dark',
    accent: '#2962ff',
    background: '#10141f',
    backgroundBottom: '#0b0e17',
    surface: '#1a1f2b',
    surface2: '#252b3b',
    textColor: '#f1f5f9',
    gridColor: '#212736',
    crosshairColor: '#cbd5e1',
    upColor: '#00b894',
    downColor: '#ff3b4e',
    borderUpColor: '#00b894',
    borderDownColor: '#ff3b4e',
    wickUpColor: '#00b894',
    wickDownColor: '#ff3b4e',
  },
  emerald: {
    id: 'emerald',
    label: 'Emerald Neon',
    base: 'dark',
    accent: '#00e5a3',
    background: '#060c10',
    backgroundBottom: '#030709',
    surface: '#0d161e',
    surface2: '#13202b',
    textColor: '#e8fbf5',
    gridColor: '#152832',
    crosshairColor: '#38c0fd',
    upColor: '#00e5a3',
    downColor: '#ff4b72',
    borderUpColor: '#00e5a3',
    borderDownColor: '#ff4b72',
    wickUpColor: '#00e5a3',
    wickDownColor: '#ff4b72',
  },
  ivory: {
    id: 'ivory',
    label: 'Warm Ivory Light',
    base: 'light',
    accent: '#2962ff',
    background: '#dad6c9',
    backgroundBottom: '#cfcbb9',
    surface: '#f6f4ed',
    surface2: '#e2dfd4',
    textColor: '#05070c',
    gridColor: '#c9c4b5',
    crosshairColor: '#1e293b',
    upColor: '#ffffff',
    downColor: '#0b0e14',
    borderUpColor: '#000000',
    borderDownColor: '#000000',
    wickUpColor: '#000000',
    wickDownColor: '#000000',
  },
  paper: {
    id: 'paper',
    label: 'Daylight Paper',
    base: 'light',
    accent: '#2962ff',
    background: '#ffffff',
    backgroundBottom: '#f4f6fa',
    surface: '#f8fafc',
    surface2: '#ebeef5',
    textColor: '#090d16',
    gridColor: '#e2e7f0',
    crosshairColor: '#334155',
    upColor: '#00a87e',
    downColor: '#f2293a',
    borderUpColor: '#00a87e',
    borderDownColor: '#f2293a',
    wickUpColor: '#00a87e',
    wickDownColor: '#f2293a',
  },
};

export function createDefaultAppearance(presetId = 'obsidian') {
  const p = THEME_PRESETS[presetId] || THEME_PRESETS.obsidian;
  return {
    presetId: p.id,
    base: p.base,
    accent: p.accent,
    bgMode: 'solid',
    background: p.background,
    backgroundBottom: p.backgroundBottom,
    textColor: p.textColor,
    fontSize: 12,
    upColor: p.upColor,
    downColor: p.downColor,
    bodyVisible: true,
    borderVisible: true,
    borderUpColor: p.borderUpColor,
    borderDownColor: p.borderDownColor,
    wickVisible: true,
    wickUpColor: p.wickUpColor,
    wickDownColor: p.wickDownColor,
    vertGridVisible: true,
    vertGridColor: p.gridColor,
    horzGridVisible: true,
    horzGridColor: p.gridColor,
    crosshairColor: p.crosshairColor,
    crosshairStyle: 'dashed',
    watermark: false,
    navButtonsMode: 'hover',
    logScale: false,
    autoScale: true,
    currentPriceLine: true,
    priceLabel: true,
    countdown: true,
    indicatorNameLabels: false,
    indicatorValueLabels: true,
    volume: false,
    priceStyle: 'candles',
  };
}

const IND_NAME_MIGRATED_KEY = 'noobchart_ind_name_off_v1';
const VOL_OFF_MIGRATED_KEY = 'noobchart_vol_off_v1';

export function loadAppearance(overridePresetId = null) {
  if (overridePresetId && THEME_PRESETS[overridePresetId]) {
    return createDefaultAppearance(overridePresetId);
  }
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      const { _ncSyncBag, ...cleanRaw } = raw;
      const hasExplicitPalette = Boolean(cleanRaw.background || cleanRaw.upColor || cleanRaw.presetId || cleanRaw.vertGridVisible !== undefined || cleanRaw.horzGridVisible !== undefined);
      const basePreset = THEME_PRESETS[cleanRaw.presetId] ? cleanRaw.presetId : (cleanRaw.base === 'light' ? 'paper' : 'obsidian');
      const merged = hasExplicitPalette
        ? { ...createDefaultAppearance(basePreset), ...cleanRaw }
        : createDefaultAppearance(basePreset);
      merged.priceStyle = normalizePriceStyleId(merged.priceStyle);
      let dirty = false;
      if (!localStorage.getItem(IND_NAME_MIGRATED_KEY)) {
        localStorage.setItem(IND_NAME_MIGRATED_KEY, '1');
        merged.indicatorNameLabels = false;
        dirty = true;
      }
      if (!localStorage.getItem(VOL_OFF_MIGRATED_KEY)) {
        localStorage.setItem(VOL_OFF_MIGRATED_KEY, '1');
        merged.volume = false;
        dirty = true;
      }
      if (dirty) saveAppearance(merged);
      return merged;
    }
  } catch {}
  return createDefaultAppearance('obsidian');
}

export function saveAppearance(cfg) {
  try {
    const { _ncSyncBag: _dropped, ...cleanCfg } = cfg || {};
    let existingBag;
    try {
      const cur = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (cur && typeof cur === 'object' && cur._ncSyncBag && typeof cur._ncSyncBag === 'object') {
        existingBag = cur._ncSyncBag;
      }
    } catch {}
    const payload = existingBag ? { ...cleanCfg, _ncSyncBag: existingBag } : cleanCfg;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    void flushWorkspaceCloudNow();
    cloudSync.scheduleSync('prefs', () => cloudSync.pushWorkspacePrefs(), 350);
  } catch {}
}

export function extractAppearanceFromRenderer(renderer, baseCfg) {
  const rc = renderer?.getConfig?.();
  if (!rc || typeof rc !== 'object') return baseCfg;
  const next = { ...baseCfg };
  if (typeof rc.layout?.background === 'string' && rc.layout.background) next.background = rc.layout.background;
  if (typeof rc.layout?.textColor === 'string' && rc.layout.textColor) next.textColor = rc.layout.textColor;
  if (Number.isFinite(Number(rc.layout?.fontSize))) next.fontSize = Number(rc.layout.fontSize);
  if (typeof rc.grid?.vertLines?.visible === 'boolean') next.vertGridVisible = rc.grid.vertLines.visible;
  if (typeof rc.grid?.vertLines?.color === 'string' && rc.grid.vertLines.color) next.vertGridColor = rc.grid.vertLines.color;
  if (typeof rc.grid?.horzLines?.visible === 'boolean') next.horzGridVisible = rc.grid.horzLines.visible;
  if (typeof rc.grid?.horzLines?.color === 'string' && rc.grid.horzLines.color) next.horzGridColor = rc.grid.horzLines.color;
  if (rc.candles) {
    if (typeof rc.candles.upColor === 'string') next.upColor = rc.candles.upColor;
    if (typeof rc.candles.downColor === 'string') next.downColor = rc.candles.downColor;
    if (typeof rc.candles.bodyVisible === 'boolean') next.bodyVisible = rc.candles.bodyVisible;
    if (typeof rc.candles.borderVisible === 'boolean') next.borderVisible = rc.candles.borderVisible;
    if (typeof rc.candles.borderUpColor === 'string') next.borderUpColor = rc.candles.borderUpColor;
    if (typeof rc.candles.borderDownColor === 'string') next.borderDownColor = rc.candles.borderDownColor;
    if (typeof rc.candles.wickVisible === 'boolean') next.wickVisible = rc.candles.wickVisible;
    if (typeof rc.candles.wickUpColor === 'string') next.wickUpColor = rc.candles.wickUpColor;
    if (typeof rc.candles.wickDownColor === 'string') next.wickDownColor = rc.candles.wickDownColor;
  }
  if (rc.crosshair) {
    if (typeof rc.crosshair.color === 'string') next.crosshairColor = rc.crosshair.color;
    if (typeof rc.crosshair.style === 'string') next.crosshairStyle = rc.crosshair.style;
  }
  if (rc.priceScale) {
    if (typeof rc.priceScale.log === 'boolean') next.logScale = rc.priceScale.log;
    if (typeof rc.priceScale.currentPriceLine === 'boolean') next.currentPriceLine = rc.priceScale.currentPriceLine;
    if (typeof rc.priceScale.priceLabel === 'boolean') next.priceLabel = rc.priceScale.priceLabel;
    if (typeof rc.priceScale.countdown === 'boolean') next.countdown = rc.priceScale.countdown;
    if (typeof rc.priceScale.indicatorNameLabels === 'boolean') next.indicatorNameLabels = rc.priceScale.indicatorNameLabels;
    if (typeof rc.priceScale.indicatorValueLabels === 'boolean') next.indicatorValueLabels = rc.priceScale.indicatorValueLabels;
  }
  if (typeof rc.series?.style === 'string') {
    next.priceStyle = normalizePriceStyleId(rc.series.style);
  }
  return next;
}

function parseHexRgb(color) {
  if (typeof color !== 'string') return null;
  const s = color.trim();
  const hex6 = s.match(/^#([0-9a-f]{6})$/i);
  if (hex6) {
    const v = parseInt(hex6[1], 16);
    return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 };
  }
  const hex3 = s.match(/^#([0-9a-f]{3})$/i);
  if (hex3) {
    const [r, g, b] = hex3[1].split('').map((c) => parseInt(c + c, 16));
    return { r, g, b };
  }
  const rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgb) return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]) };
  return null;
}

function relativeLuminance(rgb) {
  if (!rgb) return 0.05;
  const ch = [rgb.r, rgb.g, rgb.b].map((n) => {
    const v = Math.max(0, Math.min(255, n)) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrastRatio(rgbA, rgbB) {
  const la = relativeLuminance(rgbA);
  const lb = relativeLuminance(rgbB);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

function mixRgb(a, b, t) {
  const mix = (x, y) => Math.round(x + (y - x) * t);
  const toHex = (n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0');
  return `#${toHex(mix(a.r, b.r))}${toHex(mix(a.g, b.g))}${toHex(mix(a.b, b.b))}`;
}

function isDarkHex(hex) {
  const rgb = parseHexRgb(hex);
  return rgb ? relativeLuminance(rgb) < 0.24 : true;
}

export function resolveAdaptiveChartColors(cfg) {
  const isLight = cfg?.base === 'light';
  const preset = THEME_PRESETS[cfg?.presetId] || (isLight ? THEME_PRESETS.paper : THEME_PRESETS.obsidian);
  const bg = cfg?.background || preset.background;
  const bg2 = cfg?.bgMode === 'gradient' ? (cfg?.backgroundBottom || bg) : bg;
  const rgb1 = parseHexRgb(bg) || { r: 17, g: 19, b: 23 };
  const rgb2 = parseHexRgb(bg2) || rgb1;
  const avgBg = {
    r: Math.round((rgb1.r + rgb2.r) / 2),
    g: Math.round((rgb1.g + rgb2.g) / 2),
    b: Math.round((rgb1.b + rgb2.b) / 2),
  };
  const canvasDark = relativeLuminance(avgBg) < 0.24;
  const isVeryDarkBg = relativeLuminance(avgBg) < 0.16;
  const highWhite = { r: 248, g: 250, b: 252 };
  const highBlack = { r: 9, g: 13, b: 22 };
  const idealFgHex = canvasDark ? '#f8fafc' : '#090d16';
  const idealMutedHex = canvasDark ? '#c0cad8' : '#334155';
  const ohlcInk = isVeryDarkBg ? '#ffffff' : '#05070c';

  const candRgb = parseHexRgb(cfg?.textColor);
  const readableText = candRgb && contrastRatio(candRgb, avgBg) >= 6.0
    ? cfg.textColor
    : (contrastRatio(highWhite, avgBg) >= contrastRatio(highBlack, avgBg) ? idealFgHex : '#090d16');

  const upRgb = parseHexRgb(cfg?.upColor);
  const downRgb = parseHexRgb(cfg?.downColor);
  const safeUp = upRgb && contrastRatio(upRgb, avgBg) >= 2.8 ? cfg.upColor : (canvasDark ? '#00c08b' : '#00a87e');
  const safeDown = downRgb && contrastRatio(downRgb, avgBg) >= 2.8 ? cfg.downColor : (canvasDark ? '#ff3648' : '#f2293a');

  const surface = preset.surface || mixRgb(avgBg, canvasDark ? highWhite : highBlack, 0.06);
  const surface2 = preset.surface2 || mixRgb(avgBg, canvasDark ? highWhite : highBlack, 0.12);
  const border = canvasDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.16)';

  return {
    bg,
    canvasDark,
    ohlcInk,
    textColor: readableText,
    mutedColor: idealMutedHex,
    upColor: safeUp,
    downColor: safeDown,
    surface,
    surface2,
    border,
    gridColor: cfg?.horzGridColor || mixRgb(avgBg, canvasDark ? highWhite : highBlack, canvasDark ? 0.08 : 0.1),
  };
}

export function buildVelaTheme(cfg) {
  const isLight = cfg.base === 'light';
  const uiPreset = isLight ? THEME_PRESETS.paper : THEME_PRESETS.obsidian;
  const adapted = resolveAdaptiveChartColors(cfg);
  const uiBorder = isLight ? 'rgba(15,23,42,0.16)' : 'rgba(255,255,255,0.16)';
  return createTheme({
    base: isLight ? 'light' : 'dark',
    accent: cfg.accent || uiPreset.accent,
    radius: 'sm',
    font: TV_FONT_STACK,
    colors: {
      background: uiPreset.background,
      grid: adapted.gridColor,
      up: adapted.upColor,
      down: adapted.downColor,
      text: uiPreset.textColor,
      border: uiBorder,
      accent: cfg.accent || uiPreset.accent,
    },
  });
}

export function applyAppearanceToRoot(cfg) {
  const isLight = cfg.base === 'light';
  const uiPreset = isLight ? THEME_PRESETS.paper : THEME_PRESETS.obsidian;
  const root = document.documentElement;
  const adapted = resolveAdaptiveChartColors(cfg);
  const uiMuted = isLight ? '#3f4754' : '#b8c2d1';
  const uiBorder = isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(255, 255, 255, 0.16)';
  root.dataset.theme = isLight ? 'light' : 'dark';
  root.dataset.canvasTone = adapted.canvasDark ? 'dark' : 'light';
  rememberChartTheme(root.dataset.theme);
  root.style.setProperty('--c-accent', cfg.accent || uiPreset.accent);
  root.style.setProperty('--c-up', adapted.upColor);
  root.style.setProperty('--c-down', adapted.downColor);
  // Keep workspace UI chrome locked strictly to Light/Dark theme — canvas background edits stay plot-only
  root.style.setProperty('--c-bg', uiPreset.background);
  root.style.setProperty('--c-text', uiPreset.textColor);
  root.style.setProperty('--c-muted', uiMuted);
  root.style.setProperty('--c-surface', uiPreset.surface);
  root.style.setProperty('--c-surface-2', uiPreset.surface2);
  root.style.setProperty('--c-border', uiBorder);
  // Scoped canvas-only ink & background variables
  root.style.setProperty('--c-canvas-bg', adapted.bg);
  root.style.setProperty('--c-canvas-text', adapted.textColor);
  root.style.setProperty('--c-canvas-muted', adapted.mutedColor);
  root.style.setProperty('--c-ohlc-ink', adapted.ohlcInk);
}

export function applyCanvasCssVars(hostEl, cfg) {
  if (!hostEl) return;
  const adapted = resolveAdaptiveChartColors(cfg);
  hostEl.style.background = cfg.bgMode === 'gradient'
    ? `linear-gradient(180deg, ${cfg.background}, ${cfg.backgroundBottom})`
    : cfg.background;
  hostEl.style.setProperty('--c-canvas-text', adapted.textColor);
  hostEl.style.setProperty('--c-canvas-muted', adapted.mutedColor);
  hostEl.style.setProperty('--c-ohlc-ink', adapted.ohlcInk);
}

export function applyAppearanceToCell(cell, cfg) {
  if (!cell?.chart) return;
  const chart = cell.chart;
  const r = chart.renderer;
  if (!r) return;

  if (cfg.priceStyle && cell.setPriceStyle) {
    try {
      const targetStyle = normalizePriceStyleId(cfg.priceStyle);
      const cur = r.getConfig?.()?.series?.style;
      if (cur !== targetStyle) cell.setPriceStyle(targetStyle);
    } catch {}
  }

  try {
    cell.watermark?.setVisible?.(Boolean(cfg.watermark));
  } catch {}

  if (typeof r.applyConfig === 'function') {
    const adapted = resolveAdaptiveChartColors(cfg);
    r.applyConfig({
      layout: {
        background: cfg.background,
        textColor: adapted.textColor,
        fontFamily: TV_FONT_STACK,
        fontSize: Number(cfg.fontSize) || 12,
      },
      candles: {
        upColor: cfg.upColor,
        downColor: cfg.downColor,
        bodyVisible: cfg.bodyVisible,
        borderVisible: cfg.borderVisible,
        borderUpColor: cfg.borderUpColor,
        borderDownColor: cfg.borderDownColor,
        wickVisible: cfg.wickVisible,
        wickUpColor: cfg.wickUpColor,
        wickDownColor: cfg.wickDownColor,
      },
      bars: { upColor: cfg.upColor, downColor: cfg.downColor },
      line: { color: cfg.accent },
      area: { lineColor: cfg.accent, topColor: cfg.accent },
      baseline: { topLineColor: cfg.upColor, bottomLineColor: cfg.downColor },
      columns: { upColor: cfg.upColor, downColor: cfg.downColor },
      grid: {
        vertLines: { visible: cfg.vertGridVisible, color: cfg.vertGridColor },
        horzLines: { visible: cfg.horzGridVisible, color: cfg.horzGridColor },
      },
      crosshair: {
        color: cfg.crosshairColor,
        style: cfg.crosshairStyle,
      },
      priceScale: {
        log: cfg.logScale,
        currentPriceLine: cfg.currentPriceLine,
        priceLabel: cfg.priceLabel,
        countdown: cfg.countdown,
        indicatorNameLabels: cfg.indicatorNameLabels,
        indicatorValueLabels: cfg.indicatorValueLabels,
      },
    });
  }

  if (typeof r.set === 'function') {
    r.set('autoScale', Boolean(cfg.autoScale));
    r.set('volume', Boolean(cfg.volume));
  }

  applyCanvasCssVars(cell.host, cfg);
}

export class SettingsModalController {
  constructor({ getWorkspace, getAppearance, onApplyAppearance }) {
    this.getWorkspace = getWorkspace;
    this.getAppearance = getAppearance;
    this.onApplyAppearance = onApplyAppearance;
    this.activeTab = 'symbol';
    this.el = null;
    this.draft = null;
    this.mount();
  }

  mount() {
    const backdrop = document.createElement('div');
    backdrop.className = 'nc-modal-backdrop';
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <div class="nc-settings-modal" role="dialog" aria-modal="true" aria-labelledby="nc-settings-title">
        <div class="nc-modal-head">
          <div>
            <h2 id="nc-settings-title">Settings</h2>
            <p>Customize symbol style, canvas colors, gridlines, and price scales.</p>
          </div>
          <button type="button" class="tp-icon-btn" data-st-close aria-label="Close">✕</button>
        </div>

        <div class="nc-preset-strip" data-st-presets></div>

        <div class="nc-settings-shell">
          <div class="nc-settings-tabs" role="tablist" aria-label="Settings categories">
            <button type="button" class="nc-st-tab is-active" data-st-tab="symbol" role="tab" aria-selected="true">Symbol</button>
            <button type="button" class="nc-st-tab" data-st-tab="canvas" role="tab" aria-selected="false">Canvas</button>
            <button type="button" class="nc-st-tab" data-st-tab="scales" role="tab" aria-selected="false">Scales &amp; Lines</button>
          </div>
          <div class="nc-settings-body" data-st-body></div>
        </div>

        <div class="nc-modal-foot">
          <span data-st-tpl-host></span>
          <div class="nc-modal-foot-right">
            <button type="button" class="tp-btn tp-btn-ghost" data-st-close-btn>Cancel</button>
            <button type="button" class="tp-btn tp-btn-primary" data-st-save>Ok</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);
    this.el = backdrop;
    this.presetsEl = backdrop.querySelector('[data-st-presets]');
    this.bodyEl = backdrop.querySelector('[data-st-body]');

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.close();
    });
    backdrop.querySelector('[data-st-close]').addEventListener('click', () => this.close());
    backdrop.querySelector('[data-st-close-btn]').addEventListener('click', () => this.close());
    backdrop.querySelector('[data-st-save]').addEventListener('click', () => {
      if (this.draft) saveAppearance(this.draft);
      showToast('Chart settings saved', 'success', 1600);
      this.close();
    });
    const tplHost = backdrop.querySelector('[data-st-tpl-host]');
    const tplApi = window.__ncCloudState?.appearanceTemplates;
    const mkTplBtn = window.__ncCloudState?.createTemplateControl;
    if (tplHost && mkTplBtn && tplApi) {
      tplHost.replaceWith(mkTplBtn({
        getTemplates: () => tplApi.load(),
        onApplyDefaults: () => {
          this.draft = createDefaultAppearance('obsidian');
          this.commitDraft();
          this.renderPresets();
          this.renderBody();
          showToast('Default template applied', 'info', 1600);
        },
        onSaveTemplate: (name) => {
          tplApi.save(name, this.draft);
          showToast(`Template "${name}" saved`, 'success', 1500);
        },
        onApplyTemplate: (tpl) => {
          if (!tpl?.appearance) return;
          this.draft = structuredClone(tpl.appearance);
          this.commitDraft();
          this.renderPresets();
          this.renderBody();
          showToast(`Applied template: ${tpl.name}`, 'info', 1400);
        },
        onDeleteTemplate: (name) => {
          tplApi.remove(name);
        },
      }));
    }

    for (const tabBtn of backdrop.querySelectorAll('[data-st-tab]')) {
      tabBtn.addEventListener('click', () => {
        closeHexColorPicker();
        this.activeTab = tabBtn.dataset.stTab;
        for (const b of backdrop.querySelectorAll('[data-st-tab]')) {
          const on = b === tabBtn;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-selected', String(on));
        }
        this.renderBody();
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.el && !this.el.hidden) this.close();
    });
  }

  open(tab = null) {
    if (tab) this.activeTab = tab;
    this.draft = { ...this.getAppearance() };
    for (const b of this.el.querySelectorAll('[data-st-tab]')) {
      const on = b.dataset.stTab === this.activeTab;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', String(on));
    }
    this.renderPresets();
    this.renderBody();
    this.el.hidden = false;
  }

  close() {
    closeHexColorPicker();
    if (this.el) this.el.hidden = true;
  }

  commitDraft() {
    if (!this.draft) return;
    this.onApplyAppearance?.(this.draft);
  }

  renderPresets() {
    this.presetsEl.innerHTML = Object.values(THEME_PRESETS).map((p) => `
      <button type="button" class="nc-preset-pill ${this.draft?.presetId === p.id ? 'is-active' : ''}" data-preset-id="${p.id}">
        <span class="nc-preset-dots"><i style="background:${p.background}"></i><i style="background:${p.upColor}"></i><i style="background:${p.downColor}"></i></span>
        <span>${p.label}</span>
      </button>
    `).join('');

    for (const btn of this.presetsEl.querySelectorAll('[data-preset-id]')) {
      btn.addEventListener('click', () => {
        const next = createDefaultAppearance(btn.dataset.presetId);
        next.watermark = this.draft?.watermark ?? false;
        next.logScale = this.draft?.logScale ?? false;
        next.countdown = this.draft?.countdown ?? true;
        next.navButtonsMode = this.draft?.navButtonsMode ?? 'hover';
        this.draft = next;
        this.commitDraft();
        this.renderPresets();
        this.renderBody();
      });
    }
  }

  renderBody() {
    const d = this.draft;
    if (!d) return;

    const swatchBtn = (key, title) => `
      <button type="button" class="nc-swatch-btn" data-st-swatch="${key}" aria-label="${title}" title="${title}">
        <span class="nc-swatch-fill" style="background:${toHex(d[key])}"></span>
      </button>
    `;

    const colorRow = (label, key, toggleKey = null) => `
      <div class="nc-st-row">
        <label class="nc-st-label">
          ${toggleKey ? `<input type="checkbox" data-st-bool="${toggleKey}" ${d[toggleKey] ? 'checked' : ''}>` : ''}
          <span>${label}</span>
        </label>
        <div class="nc-st-ctrl">
          ${swatchBtn(key, label)}
          <code class="nc-color-hex" data-hex-for="${key}">${toHex(d[key])}</code>
        </div>
      </div>
    `;

    const dualColorRow = (label, upKey, downKey, toggleKey = null) => `
      <div class="nc-st-row">
        <label class="nc-st-label">
          ${toggleKey ? `<input type="checkbox" data-st-bool="${toggleKey}" ${d[toggleKey] ? 'checked' : ''}>` : ''}
          <span>${label}</span>
        </label>
        <div class="nc-st-ctrl">
          ${swatchBtn(upKey, `${label} Up`)}
          ${swatchBtn(downKey, `${label} Down`)}
        </div>
      </div>
    `;

    const toggleRow = (label, key, hint = '') => `
      <div class="nc-st-row">
        <label class="nc-st-label">
          <input type="checkbox" data-st-bool="${key}" ${d[key] ? 'checked' : ''}>
          <span>${label}${hint ? ` <small class="nc-st-hint">${hint}</small>` : ''}</span>
        </label>
      </div>
    `;

    if (this.activeTab === 'symbol') {
      const styles = [
        ['candle', 'Candles'], ['hollow', 'Hollow Candles'], ['heikinAshi', 'Heikin Ashi'],
        ['bar', 'Bars'], ['line', 'Line'], ['area', 'Area'], ['baseline', 'Baseline'], ['columns', 'Columns'],
      ];
      this.bodyEl.innerHTML = `
        <div class="nc-st-sec">Chart Type</div>
        <div class="nc-st-row">
          <span class="nc-st-label">Price Style</span>
          <select class="tp-select" data-st-select="priceStyle">
            ${styles.map(([v, l]) => `<option value="${v}" ${d.priceStyle === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
        </div>
        <div class="nc-st-sec">Candles</div>
        ${dualColorRow('Body', 'upColor', 'downColor', 'bodyVisible')}
        ${dualColorRow('Borders', 'borderUpColor', 'borderDownColor', 'borderVisible')}
        ${dualColorRow('Wick', 'wickUpColor', 'wickDownColor', 'wickVisible')}
      `;
    } else if (this.activeTab === 'canvas') {
      this.bodyEl.innerHTML = `
        <div class="nc-st-sec">Chart Basic Styles</div>
        <div class="nc-st-row">
          <span class="nc-st-label">Background</span>
          <div class="nc-st-ctrl">
            <select class="tp-select" data-st-select="bgMode">
              <option value="solid" ${d.bgMode === 'solid' ? 'selected' : ''}>Solid</option>
              <option value="gradient" ${d.bgMode === 'gradient' ? 'selected' : ''}>Gradient</option>
            </select>
            ${swatchBtn('background', 'Background color')}
            ${d.bgMode === 'gradient' ? swatchBtn('backgroundBottom', 'Gradient bottom color') : ''}
          </div>
        </div>
        ${colorRow('Vertical Grid Lines', 'vertGridColor', 'vertGridVisible')}
        ${colorRow('Horizontal Grid Lines', 'horzGridColor', 'horzGridVisible')}
        <div class="nc-st-row">
          <span class="nc-st-label">Crosshair</span>
          <div class="nc-st-ctrl">
            <select class="tp-select" data-st-select="crosshairStyle">
              <option value="dashed" ${d.crosshairStyle === 'dashed' ? 'selected' : ''}>Dashed</option>
              <option value="solid" ${d.crosshairStyle === 'solid' ? 'selected' : ''}>Solid</option>
              <option value="dotted" ${d.crosshairStyle === 'dotted' ? 'selected' : ''}>Dotted</option>
            </select>
            ${swatchBtn('crosshairColor', 'Crosshair color')}
          </div>
        </div>
        ${toggleRow('Watermark', 'watermark')}
        <div class="nc-st-sec">Scales &amp; Navigation</div>
        ${colorRow('Text', 'textColor')}
        <div class="nc-st-row">
          <span class="nc-st-label">Text Size</span>
          <select class="tp-select" data-st-num="fontSize">
            ${[11, 12, 13, 14].map((sz) => `<option value="${sz}" ${Number(d.fontSize || 12) === sz ? 'selected' : ''}>${sz}</option>`).join('')}
          </select>
        </div>
        <div class="nc-st-row">
          <span class="nc-st-label">Navigation Buttons</span>
          <select class="tp-select" data-st-select="navButtonsMode">
            <option value="hover" ${d.navButtonsMode === 'hover' ? 'selected' : ''}>Visible on mouse over</option>
            <option value="always" ${d.navButtonsMode === 'always' ? 'selected' : ''}>Always visible</option>
            <option value="off" ${d.navButtonsMode === 'off' ? 'selected' : ''}>Always invisible</option>
          </select>
        </div>
      `;
    } else {
      this.bodyEl.innerHTML = `
        <div class="nc-st-sec">Price Scale</div>
        ${toggleRow('Logarithmic Scale', 'logScale')}
        ${toggleRow('Auto Scale (Fits data to screen)', 'autoScale')}
        ${toggleRow('Current Price Line', 'currentPriceLine')}
        ${toggleRow('Price Label on Axis', 'priceLabel')}
        ${toggleRow('Countdown to Bar Close', 'countdown')}
        <div class="nc-st-sec">Events &amp; Session</div>
        <div class="nc-st-row">
          <label class="nc-st-label">
            <input type="checkbox" data-st-session-breaks ${globalThis.__ncSessionBreaks?.isEnabled?.() ? 'checked' : ''}>
            <span>Session breaks</span>
          </label>
        </div>
        <div class="nc-st-sec">Indicators &amp; Volume</div>
        ${toggleRow('Indicator Name Labels', 'indicatorNameLabels')}
        ${toggleRow('Indicator Value Labels', 'indicatorValueLabels')}
        ${toggleRow('Volume Histogram Pane', 'volume')}
        <div class="nc-st-row" style="margin-top:8px;">
          <span class="nc-st-label">Viewport Framing</span>
          <button type="button" class="tp-btn tp-btn-ghost" data-st-frame>Reset Chart View</button>
        </div>
      `;
    }

    for (const btn of this.bodyEl.querySelectorAll('[data-st-swatch]')) {
      btn.addEventListener('click', () => {
        const key = btn.dataset.stSwatch;
        openHexColorPicker(btn, {
          color: toHex(this.draft[key]),
          onChange: (hex) => {
            this.draft[key] = hex;
            const fill = btn.querySelector('.nc-swatch-fill');
            if (fill) fill.style.background = hex;
            const hexCode = this.bodyEl.querySelector(`[data-hex-for="${key}"]`);
            if (hexCode) hexCode.textContent = hex;
            this.commitDraft();
          },
        });
      });
    }

    for (const cb of this.bodyEl.querySelectorAll('[data-st-bool]')) {
      cb.addEventListener('change', () => {
        this.draft[cb.dataset.stBool] = cb.checked;
        this.commitDraft();
      });
    }
    const sbCb = this.bodyEl.querySelector('[data-st-session-breaks]');
    if (sbCb) {
      sbCb.addEventListener('change', () => {
        globalThis.__ncSessionBreaks?.setEnabled?.(sbCb.checked);
      });
    }
    for (const sel of this.bodyEl.querySelectorAll('[data-st-select]')) {
      sel.addEventListener('change', () => {
        this.draft[sel.dataset.stSelect] = sel.value;
        this.commitDraft();
        if (sel.dataset.stSelect === 'bgMode') this.renderBody();
      });
    }
    for (const sel of this.bodyEl.querySelectorAll('[data-st-num]')) {
      sel.addEventListener('change', () => {
        this.draft[sel.dataset.stNum] = Number(sel.value) || 12;
        this.commitDraft();
      });
    }
    this.bodyEl.querySelector('[data-st-frame]')?.addEventListener('click', () => {
      frameReadableView(this.getWorkspace()?.active?.chart);
      showToast('Chart view reset', 'info', 1300);
    });
  }
}

function toHex(color) {
  if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color.trim())) return color.trim();
  return '#26a69a';
}
