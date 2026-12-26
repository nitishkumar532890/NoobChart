import { VelaWorkspace } from '@luxalgo/vela/workspace';
let pineEngineModulePromise = null;
const loadPineEngineModule = () => (pineEngineModulePromise ??= import('@luxalgo/vela-pinets'));
function createLazyPineEngine() {
  let inner = null;
  let initPromise = null;
  const ensure = async () => {
    if (inner) return inner;
    if (!initPromise) {
      initPromise = loadPineEngineModule().then(({ PineWorkerEngine }) => {
        inner = new PineWorkerEngine();
        return inner;
      });
    }
    return initPromise;
  };
  return {
    language: 'pine',
    capabilities: { streaming: true, visibleRange: true, inputs: true, props: true },
    async prepare(source, instanceId) {
      return (await ensure()).prepare(source, instanceId);
    },
    execute(req, handlers) {
      let stopped = false;
      let realSession = null;
      let pendingUpdate = null;
      let pendingRange = null;
      const pendingNotify = [];
      void ensure()
        .then((eng) => {
          if (stopped) return;
          realSession = eng.execute(req, handlers);
          if (pendingUpdate) realSession.update(pendingUpdate.inputs, pendingUpdate.props);
          if (pendingRange) realSession.setVisibleRange(pendingRange);
          for (const reason of pendingNotify) realSession.notifyBars(reason);
        })
        .catch((err) => handlers?.onError?.(err));
      return {
        getContext(select) {
          return realSession?.getContext ? realSession.getContext(select) : Promise.resolve(null);
        },
        stop() {
          stopped = true;
          realSession?.stop();
        },
        update(inputs, props) {
          if (realSession) realSession.update(inputs, props);
          else pendingUpdate = { inputs, props };
        },
        setVisibleRange(range) {
          if (realSession) realSession.setVisibleRange(range);
          else pendingRange = range;
        },
        notifyBars(reason) {
          if (realSession) realSession.notifyBars(reason);
          else pendingNotify.push(reason);
        },
      };
    },
    terminate() {
      inner?.terminate?.();
    },
  };
}
import {
  registerDefaultEngine,
  registerDrawingAction,
  registerIcon,
  registerRendererDefaults,
  registerSidePanel,
  registerWidgetAction,
} from '@luxalgo/vela/plugin';
import { buildWorkspaceProviders, prefetchInitialMarket, prefetchSymbolTimeframes, prefetchWatchlistPairs } from './chart/providers.js';
import { enhanceWorkspaceProviders, installCustomTimeframeMenuHook, loadCustomTimeframes } from './chart/custom-tf-providers.js';
import { ProgressiveHistoryController } from './chart/progressive-history.js';
import { cloudSync, supabase } from './chart/supabase-sync.js';
import { completeDesktopHandoff, getDesktopHandoffNonce, isDesktopApp } from './google-popup.mjs';
import { mountAccountMenu } from './account-menu.mjs';
import { flushWorkspaceCloudNow, scopedStorage as localStorage } from './workspace-cloud.mjs';
import { mountChartThemeToggle, switchChartTheme } from './chart-polish.mjs';
import { WatchlistController } from './chart/watchlist.js';
import { ReplayController } from './chart/replay-bar.js';
import { SessionBreaksController } from './chart/session-breaks.js';
import {
  getRendererAnimations,
  applyScrollModeToChart,
  attachChartScrollPhysics,
} from './chart/scroll-physics.js';
import {
  THEME_PRESETS,
  loadAppearance,
  saveAppearance,
  normalizePriceStyleId,
  buildVelaTheme,
  applyAppearanceToRoot,
  applyAppearanceToCell,
  applyCanvasCssVars,
  extractAppearanceFromRenderer,
  SettingsModalController,
} from './chart/settings-modal.js';
import { AlertsManagerController } from './chart/alerts-manager.js';
import { installVelaColorPickerPlusHook } from './chart/hex-picker.js';
import { installVelaCloudBridge } from './chart/vela-templates.js';
import { IndicatorsModalController } from './chart/indicators-browser.js';
import { PineEditorController, registerSavedPineScripts } from './chart/pine-engine.js';
import { DrawingStudioController } from './chart/drawing-studio.js';
import { dedupeDrawingsList, installDrawingRules } from './chart/drawing-visibility.js';
import {
  getTabsState,
  getActiveTab,
  getActivePersistKey,
  isGlobalSyncEnabled,
  setGlobalSyncEnabled,
  setActiveTabDrawingsSync,
  updateActiveTabMeta,
  createNewTabState,
  switchActiveTabState,
  closeTabState,
  openNewNoobChartWindow,
} from './chart/global-sync.js';
import {
  initialLayoutSync,
  shouldForceLayoutSync,
  createDrawingsSyncPersistListener,
} from './chart/drawings-sync-policy.js';
import {
  loadProfile,
  getProfileInitials,
  ProfileModalController,
  HelpModalController,
  SymbolInfoModalController,
} from './chart/profile-help.js';
import { optimizeChartInstance, frameReadableView, isChartAtResetPosition, getNativeRenderer } from './chart/perf-optimizer.js';
import { computeCurrentMarketStatus } from './chart/market-sessions.js';
import { showToast, setLoadbar, triggerShake } from './chart/toast.js';

const PRESETS = {
  focus: {
    layout: '1',
    timeframe: '15',
    live: true,
    cells: { btc: { symbol: 'PEPPERSTONE:XAUUSD' } },
  },
  crypto4: {
    layout: '4',
    timeframe: '60',
    live: true,
    cells: {
      btc: { symbol: 'BINANCE:BTCUSDT' },
      eth: { symbol: 'BINANCE:ETHUSDT' },
      sol: { symbol: 'BINANCE:SOLUSDT' },
      xrp: { symbol: 'BINANCE:XRPUSDT' },
    },
  },
  forex: {
    layout: '4',
    timeframe: '60',
    live: true,
    cells: {
      eur: { symbol: 'KRAKEN:EURUSD' },
      gbp: { symbol: 'KRAKEN:GBPUSD' },
      jpy: { symbol: 'KRAKEN:USDJPY' },
      gold: { symbol: 'KRAKEN:PAXGUSD' },
    },
  },
  stocks: {
    layout: '4',
    timeframe: '60',
    live: true,
    cells: {
      gold: { symbol: 'hyperliquid:xyz:GOLD' },
      tsla: { symbol: 'hyperliquid:xyz:TSLA' },
      nvda: { symbol: 'hyperliquid:xyz:NVDA' },
      aapl: { symbol: 'hyperliquid:xyz:AAPL' },
    },
  },
  india: {
    layout: '2h',
    timeframe: '15',
    live: true,
    cells: {
      bnk: { symbol: 'INDIA:BANKNIFTY' },
      n50: { symbol: 'INDIA:NIFTY50' },
    },
  },
};

const params = new URLSearchParams(location.search);
const rawUrlSymbol = params.get('symbol')?.trim() || '';
const rawUrlTf = params.get('tf')?.trim() || params.get('timeframe')?.trim() || '';

function normalizeUrlSymbol(raw) {
  if (!raw) return '';
  if (/^(EXNESS|OANDA|SAMPLE):/i.test(raw)) {
    const rest = raw.split(':').slice(1).join(':').replace(/_/g, '').toUpperCase();
    if (/NIFTY|RELIANCE|BANKNIFTY/i.test(rest)) return `INDIA:${rest === 'NIFTY' ? 'NIFTY50' : rest}`;
    return `PEPPERSTONE:${rest || 'XAUUSD'}`;
  }
  if (raw.includes(':')) {
    const [p, ...rest] = raw.split(':');
    if (p.toUpperCase() === 'NSE') {
      const sym = rest.join(':').toUpperCase();
      return `INDIA:${sym === 'NIFTY' ? 'NIFTY50' : sym}`;
    }
    return raw;
  }
  const up = raw.toUpperCase();
  if (['BANKNIFTY', 'NIFTY50', 'NIFTY', 'FINNIFTY', 'SENSEX', 'INDIAVIX', 'RELIANCE', 'TCS', 'HDFCBANK', 'ICICIBANK', 'SBIN', 'INFY'].includes(up)) {
    return `INDIA:${up === 'NIFTY' ? 'NIFTY50' : up}`;
  }
  if (['EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD', 'XAUUSD', 'XAGUSD', 'NAS100', 'US500', 'US30', 'GER40', 'BTCUSD', 'ETHUSD', 'GBPJPY'].includes(up)) {
    return `PEPPERSTONE:${up}`;
  }
  if (up === 'USTEC') return 'ICMARKETS:USTEC';
  if (up === 'PAXGUSD') return 'KRAKEN:PAXGUSD';
  if (['NVDA', 'TSLA', 'AAPL', 'GOLD'].includes(up)) return `hyperliquid:xyz:${up}`;
  return `BINANCE:${up}`;
}

function normalizeUrlTimeframe(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  const low = s.toLowerCase();
  if (/^\d+\s*M$/.test(s)) {
    const n = Math.max(1, parseInt(s, 10));
    return n === 1 ? 'M' : `${n}M`;
  }
  const map = {
    '1s': '1S', '5s': '5S', '15s': '15S', '30s': '30S',
    '1m': '1', '2m': '2', '3m': '3', '5m': '5', '10m': '10', '15m': '15', '30m': '30', '45m': '45',
    '1h': '60', '2h': '120', '3h': '180', '4h': '240', '6h': '360', '8h': '480', '12h': '720',
    '1d': 'D', d: 'D', '2d': '2880', '3d': '4320',
    '1w': 'W', w: 'W', '2w': '2W', '1mo': 'M',
  };
  return map[low] || s;
}

const urlSymbol = normalizeUrlSymbol(rawUrlSymbol);
const urlTf = normalizeUrlTimeframe(rawUrlTf);
const urlPreset = params.get('preset')?.trim() || '';
const urlPresetTheme = params.get('presetTheme')?.trim() || '';
const urlReplay = params.get('replay') === '1';
const urlSettings = params.get('settings') === '1';

const host = document.querySelector('.vela-host');
const replayDockEl = document.querySelector('.replay-dock');
const chartMenuEl = document.querySelector('[data-chart-menu]');
const menuSettingsBtn = document.querySelector('[data-menu-settings]');
const menuProfileBtn = document.querySelector('[data-menu-profile]');
const menuPineBtn = document.querySelector('[data-menu-pine]');
const menuHelpBtn = document.querySelector('[data-menu-help]');
const presetMenuItems = [...document.querySelectorAll('.chart-menu-popover [data-preset]')];

// Kick off initial market data download in parallel BEFORE auth/cloud wait
(() => {
  window.__ncBootPainted = false;
  let sym = urlSymbol;
  let tf = urlTf;
  const bootPreset = PRESETS[urlPreset] || PRESETS.focus;
  const fallbackBootSym = Object.values(bootPreset.cells || {})[0]?.symbol || 'PEPPERSTONE:XAUUSD';
  const fallbackBootTf = bootPreset.timeframe || '15';
  const activeTabBoot = getActiveTab();
  const bootPersistKey = getActivePersistKey();
  if (!sym) {
    try {
      let rawWs = window.localStorage.getItem(bootPersistKey);
      if (!rawWs && bootPersistKey === 'noobchart_workspace_v2') {
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const k = window.localStorage.key(i);
          if (k && k.endsWith(':noobchart_workspace_v2')) {
            rawWs = window.localStorage.getItem(k);
            break;
          }
        }
      }
      if (rawWs) {
        const wsObj = JSON.parse(rawWs);
        const first = Array.isArray(wsObj?.charts) ? wsObj.charts.find((c) => c?.id === wsObj?.activeCellId) || wsObj.charts[0] : null;
        if (first?.symbol) sym = first.symbol;
        if (!tf && first?.timeframe) tf = first.timeframe;
      } else if (activeTabBoot?.symbol) {
        sym = activeTabBoot.symbol;
        if (!tf && activeTabBoot.timeframe) tf = activeTabBoot.timeframe;
      }
    } catch {}
  }
  prefetchInitialMarket(sym || fallbackBootSym, tf || fallbackBootTf);
})();

let hasStoredAuthSession = false;
try {
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const k = window.localStorage.key(i);
    if (k && (k === 'noobchart_sb_auth_v1' || /^sb-.*-auth-token$/i.test(k))) {
      hasStoredAuthSession = true;
      break;
    }
  }
} catch {}

if (hasStoredAuthSession) {
  await Promise.race([
    cloudSync.initPromise,
    new Promise((resolve) => window.setTimeout(resolve, 850)),
  ]);
} else {
  void cloudSync.initPromise;
}
if (!isDesktopApp() && getDesktopHandoffNonce()) {
  void supabase.auth.getSession().then(async ({ data }) => {
    if (data?.session && getDesktopHandoffNonce()) {
      await completeDesktopHandoff(data.session, document.body);
    }
  }).catch(() => {});
}
installVelaCloudBridge();

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let workspace = null;
let currentPreset = PRESETS[urlPreset] ? urlPreset : 'focus';
let appearance = urlPresetTheme
  ? loadAppearance(urlPresetTheme)
  : switchChartTheme(loadAppearance(null), null, (mode) => loadAppearance(mode === 'light' ? 'paper' : 'obsidian'));
if (urlPresetTheme && THEME_PRESETS[urlPresetTheme]) saveAppearance(appearance);

let chartLoaded = new Set();
let cellStates = new Map();
let version = 0;
let lastLoadbarState = null;
let isApplyingAppearance = false;

function syncCellAppearance(cell) {
  isApplyingAppearance = true;
  try {
    applyAppearanceToCell(cell, appearance);
  } finally {
    isApplyingAppearance = false;
  }
}

let tickRaf = 0;
let pendingTickSymbol = null;
let pendingTickBar = null;
let pendingTickCellId = null;
let lastWatchlistEmitAt = 0;
let lastWatchlistSym = '';
let lastWatchlistStatus = '';

function flushTick() {
  tickRaf = 0;
  const sym = pendingTickSymbol;
  const bar = pendingTickBar;
  const id = pendingTickCellId;
  pendingTickSymbol = pendingTickBar = pendingTickCellId = null;
  if (!sym || !bar) return;

  if (workspace?.active?.id === id && Number.isFinite(Number(bar?.close))) {
    const price = Number(bar.close);
    const chart = workspace.active.chart;
    const st = chart?.replay?.state?.active ? 'Replay' : 'Live';
    const now = performance.now();
    if (sym === lastWatchlistSym && st === lastWatchlistStatus && now - lastWatchlistEmitAt < 250) return;
    lastWatchlistEmitAt = now;
    lastWatchlistSym = sym;
    lastWatchlistStatus = st;
    watchlist.setActiveLivePrice(sym, price, st);
  }
}

function applyAppearanceEverywhere(cfg, { persist = true } = {}) {
  appearance = { ...cfg };
  if (persist) saveAppearance(appearance);
  applyAppearanceToRoot(appearance);
  drawingStudio.syncNavMode();
  if (workspace) {
    workspace.setTheme(buildVelaTheme(appearance));
    for (const cell of workspace.cells()) {
      syncCellAppearance(cell);
    }
    workspace.markStateDirty?.();
    if (persist) {
      workspace.persistNow?.();
      void flushWorkspaceCloudNow();
    }
  }
  try { window.dispatchEvent(new CustomEvent('noobchart:appearance-changed')); } catch {}
}

applyAppearanceToRoot(appearance);

function parseNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const n = Number(v.replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function readLatestBar(chart) {
  if (!chart) return null;
  try {
    const r = getNativeRenderer(chart);
    const bars = Array.isArray(r?.bars) ? r.bars : chart.inspect?.()?.bars;
    if (Array.isArray(bars) && bars.length) return bars[bars.length - 1];
  } catch {}
  const ro = chart.renderer?.dataWindowReadout?.();
  if (!ro?.ohlc) return null;
  const close = parseNum(ro.ohlc.c ?? ro.ohlc.close);
  if (close == null) return null;
  return {
    open: parseNum(ro.ohlc.o ?? ro.ohlc.open) ?? close,
    high: parseNum(ro.ohlc.h ?? ro.ohlc.high) ?? close,
    low: parseNum(ro.ohlc.l ?? ro.ohlc.low) ?? close,
    close,
  };
}

function syncMenuProfile() {
  const p = loadProfile();
  const initials = getProfileInitials(p);
  const av = document.querySelector('[data-menu-initials]');
  const nm = document.querySelector('[data-menu-uname]');
  const hd = document.querySelector('[data-menu-uhandle]');
  if (av) av.textContent = initials;
  if (nm) nm.textContent = p.displayName;
  if (hd) hd.textContent = `@${p.handle}`;
}

const profileModal = new ProfileModalController({
  onProfileUpdated: () => syncMenuProfile(),
});
const helpModal = new HelpModalController();
const symbolInfoModal = new SymbolInfoModalController({
  getWorkspace: () => workspace,
});

const pineEditor = new PineEditorController(null, {
  getWorkspace: () => workspace,
  onScriptsChanged: () => indicatorsModal.render(),
});

const indicatorsModal = new IndicatorsModalController({
  getWorkspace: () => workspace,
  onOpenPineEditor: (scriptId) => pineEditor.openScript(scriptId),
});

const settingsModal = new SettingsModalController({
  getWorkspace: () => workspace,
  getAppearance: () => appearance,
  onApplyAppearance: (nextCfg) => applyAppearanceEverywhere(nextCfg),
});

const drawingStudio = new DrawingStudioController({
  getWorkspace: () => workspace,
  getNavMode: () => appearance.navButtonsMode || 'hover',
});

const replayController = new ReplayController(replayDockEl, {
  getWorkspace: () => workspace,
  onBarReveal: ({ symbol, bar }) => {
    alertsManager.evaluateBar(symbol, bar, 'Replay');
    if (workspace?.active?.chart?.market?.symbol === symbol && Number.isFinite(bar?.close)) {
      watchlist.setActiveLivePrice(symbol, bar.close, 'Replay');
    }
  },
  onOpen: () => {
    setReplayActiveUi(true);
    drawingStudio.setReplayOpenState(true);
  },
  onClose: () => {
    setReplayActiveUi(false);
    drawingStudio.setReplayOpenState(false);
    const ch = workspace?.active?.chart;
    const latest = readLatestBar(ch);
    if (ch?.market?.symbol && latest) {
      const st = cellStates.get(workspace.active.id) === 'live' ? 'Live' : 'History';
      watchlist.setActiveLivePrice(ch.market.symbol, latest.close, st);
    }
  },
});

const watchlist = new WatchlistController({
  onSelectSymbol(symbol) {
    loadSymbolIntoActive(symbol);
  },
  onOpenSymbolInfo() {
    symbolInfoModal.open();
  },
  onStartReplay() {
    replayController.openFromToolbar();
    const open = replayDockEl.classList.contains('is-open');
    setReplayActiveUi(open);
    drawingStudio.setReplayOpenState(open);
  },
  onAddAlert(symbol, price) {
    alertsManager.open({ symbol, price });
  },
});

const alertsManager = new AlertsManagerController({
  getWorkspace: () => workspace,
  readLatestBar,
});
const sessionBreaks = new SessionBreaksController();
window.__ncResetTimeScale = (chart) => {
  if (!chart) return;
  frameReadableView(chart);
};

function setReplayActiveUi(open) {
  const btn = document.querySelector('[data-action-id="chart.replay"]');
  if (btn) btn.dataset.active = open ? '1' : '0';
}

function setChartMenuOpen(open, anchorEl = null) {
  if (!chartMenuEl) return;
  const next = Boolean(open);
  if (next) {
    syncMenuProfile();
    const favRow = chartMenuEl.querySelector('[data-menu-favbar]');
    if (favRow) {
      favRow.setAttribute('aria-checked', String(Boolean(drawingStudio?.favOpen)));
    }
  }
  chartMenuEl.hidden = !next;
  if (next && anchorEl) {
    const r = anchorEl.getBoundingClientRect();
    chartMenuEl.style.left = `${Math.max(8, Math.round(r.left))}px`;
    chartMenuEl.style.top = `${Math.round(r.bottom + 4)}px`;
  }
}

for (const item of presetMenuItems) {
  item.addEventListener('click', () => {
    setChartMenuOpen(false);
    mountWorkspace(item.dataset.preset, false);
  });
}

menuProfileBtn?.addEventListener('click', () => {
  setChartMenuOpen(false);
  profileModal.open();
});
menuPineBtn?.addEventListener('click', () => {
  setChartMenuOpen(false);
  pineEditor.openScript();
});
menuSettingsBtn?.addEventListener('click', () => {
  setChartMenuOpen(false);
  settingsModal.open();
});
menuHelpBtn?.addEventListener('click', (e) => {
  e.preventDefault();
  e.stopPropagation();
});

document.querySelector('[data-menu-favbar]')?.addEventListener('click', () => {
  drawingStudio.toggleFavoritesBar();
  const row = document.querySelector('[data-menu-favbar]');
  if (row) row.setAttribute('aria-checked', String(Boolean(drawingStudio?.favOpen)));
});

document.addEventListener('pointerdown', (e) => {
  if (!chartMenuEl?.hidden && !e.target.closest('.chart-menu-popover') && !e.target.closest('[data-action-id="chart.menu"]')) {
    setChartMenuOpen(false);
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !chartMenuEl?.hidden) setChartMenuOpen(false);
  if (e.altKey && (e.key === 'a' || e.key === 'A')) {
    const ch = workspace?.active?.chart;
    const sel = ch?.drawings?.selection?.() || [];
    const targetId = sel[0];
    if (targetId && ch?.drawings?.all) {
      const d = ch.drawings.all().find((item) => item.id === targetId);
      if (d && (d.type === 'trendline' || d.type === 'hray' || d.type === 'hline')) {
        e.preventDefault();
        alertsManager.openForDrawing(ch, d);
      }
    }
  }
  if (e.altKey && (e.key === 'r' || e.key === 'R')) {
    e.preventDefault();
    frameReadableView(workspace?.active?.chart);
  }
});

function registerChartPluginsOnce() {
  // Bottom-left non-clickable NoobChart corner mark using the invariant stroked precision logo
  registerRendererDefaults({
    attribution: `<div class="nc-corner-mark" aria-label="NoobChart"><span class="nc-samurai-seal nc-samurai-seal--cm"><svg viewBox="0 0 32 32" width="36" height="36" fill="none" aria-hidden="true"><rect x="2" y="2" width="28" height="28" rx="7.5" fill="rgba(248,250,252,0.92)" stroke="#0B1220" stroke-width="2.2"/><path d="M8.5 5.2v3.1M8.5 23.7v3.1M23.5 5.2v3.1M23.5 23.7v3.1" stroke="#0B1220" stroke-width="2" stroke-linecap="round"/><rect x="6.5" y="8" width="4" height="16" rx="1.2" fill="#0B1220" stroke="#FFFFFF" stroke-width="1.45" style="paint-order:stroke fill"/><rect x="21.5" y="8" width="4" height="16" rx="1.2" fill="#0B1220" stroke="#FFFFFF" stroke-width="1.45" style="paint-order:stroke fill"/><path d="M9.6 8h4.1l8.7 16h-4.1L9.6 8Z" fill="#FF2E43" stroke="#FFFFFF" stroke-width="1.6" stroke-linejoin="round" style="paint-order:stroke fill"/></svg></span><span class="nc-cm-wordmark"><span class="nc-cm-full">NoobChart</span></span></div>`,
  });
  registerDefaultEngine('pine', createLazyPineEngine);
  registerSavedPineScripts();
  if (typeof window !== 'undefined') {
    // Pine engine (1.8MB) loads on demand when a Pine script executes or Indicators/Pine Editor opens
    window.addEventListener('noobchart:open-indicators', () => {
      void loadPineEngineModule().catch(() => {});
    }, { once: true });
  }

  registerIcon(
    'chart-logo',
    '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/></svg>'
  );
  registerIcon(
    'chart-replay',
    '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 19 2 12 11 5 11 19"/><polygon points="22 19 13 12 22 5 22 19"/></svg>'
  );
  registerIcon(
    'chart-watchlist',
    '<svg viewBox="0 0 18 18" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 4.5h12M3 9h12M3 13.5h8"/></svg>'
  );
  registerIcon(
    'chart-csv',
    '<svg viewBox="0 0 18 18" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11V3.5M6.2 6L9 3.2 11.8 6"/><path d="M3 12v2a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-2"/></svg>'
  );
  registerIcon(
    'chart-settings',
    '<svg viewBox="0 0 18 18" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="9" r="2.4"/><path d="M14.7 11.1a1.2 1.2 0 0 0 .2 1.3l.1.1a1.4 1.4 0 0 1-2 2l-.1-.1a1.2 1.2 0 0 0-1.3-.2 1.2 1.2 0 0 0-.7 1.1V15.5a1.4 1.4 0 0 1-2.8 0v-.1a1.2 1.2 0 0 0-.8-1.1 1.2 1.2 0 0 0-1.3.2l-.1.1a1.4 1.4 0 0 1-2-2l.1-.1a1.2 1.2 0 0 0 .2-1.3 1.2 1.2 0 0 0-1.1-.7H2.5a1.4 1.4 0 0 1 0-2.8h.1a1.2 1.2 0 0 0 1.1-.8 1.2 1.2 0 0 0-.2-1.3l-.1-.1a1.4 1.4 0 0 1 2-2l.1.1a1.2 1.2 0 0 0 1.3.2h.1a1.2 1.2 0 0 0 .7-1.1V2.5a1.4 1.4 0 0 1 2.8 0v.1a1.2 1.2 0 0 0 .7 1.1 1.2 1.2 0 0 0 1.3-.2l.1-.1a1.4 1.4 0 0 1 2 2l-.1.1a1.2 1.2 0 0 0-.2 1.3v.1a1.2 1.2 0 0 0 1.1.7h.2a1.4 1.4 0 0 1 0 2.8h-.2a1.2 1.2 0 0 0-1.1.7z"/></svg>'
  );
  registerIcon(
    'chart-pine',
    '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1"/><path d="M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/></svg>'
  );
  registerIcon(
    'chart-profile',
    '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>'
  );
  registerIcon(
    'chart-help',
    '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>'
  );
  registerIcon(
    'chart-templates',
    '<svg viewBox="0 0 18 18" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="2.5" width="5" height="5" rx="1"/><rect x="10.5" y="2.5" width="5" height="5" rx="1"/><rect x="2.5" y="10.5" width="5" height="5" rx="1"/><path d="M13 10.5v5M10.5 13h5" stroke-linecap="round"/></svg>'
  );
  registerIcon(
    'chart-alert-add',
    '<svg viewBox="0 0 18 18" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><circle cx="8.5" cy="9.5" r="5.5"/><path d="M8.5 6.8v2.7l1.8 1.1"/><path d="M13.5 3v3M12 4.5h3"/></svg>'
  );
  registerDrawingAction({
    id: 'nc.drawing_templates',
    icon: 'chart-templates',
    label: 'Templates',
    order: -10,
    surfaces: ['toolbar'],
    run: (ctx, drawing) => drawingStudio.openTemplatesForDrawing(ctx, drawing),
  });
  registerDrawingAction({
    id: 'nc.drawing_alert',
    icon: 'chart-alert-add',
    label: 'Add alert',
    order: -5,
    when: (drawing) => Boolean(drawing && (drawing.type === 'trendline' || drawing.type === 'hray' || drawing.type === 'hline')),
    surfaces: ['toolbar', 'settings'],
    run: (ctx, drawing) => alertsManager.openForDrawing(ctx?.chart, drawing),
  });
  registerIcon(
    'chart-home',
    '<svg viewBox="0 0 18 18" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 8.5L9 3l6.5 5.5"/><path d="M4.5 7.5V15h9V7.5"/></svg>'
  );

  registerSidePanel({
    id: 'chart.watchlist',
    title: 'Watchlist',
    icon: 'chart-watchlist',
    order: 5,
    width: 304,
    minWidth: 250,
    maxWidth: 420,
    resizable: true,
    placement: 'column',
    mount: (ctx, body) => {
      watchlist.mount(body);
      const syncOpen = () => {
        const open = ctx.panels.openId() === 'chart.watchlist';
        watchlist.setVisible(open);
      };
      const unsub = ctx.panels.onDidChange(syncOpen);
      syncOpen();
      return {
        onOpen: () => watchlist.setVisible(true),
        onChart: (chart) => {
          watchlist.setActiveSymbol(chart?.market?.symbol || '', {
            price: readLatestBar(chart)?.close ?? null,
          });
        },
        destroy: () => {
          unsub();
          watchlist.destroy();
        },
      };
    },
  });

  registerWidgetAction({
    id: 'chart.menu',
    target: 'topbar',
    label: 'NC',
    icon: 'chart-logo',
    align: 'left',
    order: 1,
    run: () => {
      const btn = document.querySelector('[data-action-id="chart.menu"]');
      setChartMenuOpen(chartMenuEl.hidden, btn);
    },
  });

  registerWidgetAction({
    id: 'indicators',
    target: 'topbar',
    label: 'Indicators',
    icon: 'indicators',
    align: 'left',
    order: 18,
    run: () => {
      void loadPineEngineModule().catch(() => {});
      indicatorsModal.open();
    },
  });

  registerWidgetAction({
    id: 'chart.replay',
    target: 'topbar',
    label: 'Replay',
    icon: 'chart-replay',
    align: 'left',
    order: 20,
    run: () => {
      replayController.openFromToolbar(false);
      const open = replayDockEl.classList.contains('is-open');
      setReplayActiveUi(open);
      drawingStudio.setReplayOpenState(open);
    },
  });

  registerWidgetAction({
    id: 'chart.settings',
    target: 'topbar',
    label: 'Settings',
    icon: 'chart-settings',
    iconOnly: true,
    align: 'right',
    order: 18,
    run: () => {
      const ch = workspace?.active?.chart;
      if (typeof ch?.renderer?.openSettings === 'function') {
        ch.renderer.openSettings();
      } else {
        settingsModal.open();
      }
    },
  });

  // Right sidebar bottom: Pine Editor (column panel) and Help Center (?)
  registerSidePanel({
    id: 'chart.pine_side',
    title: 'Pine Editor',
    icon: 'chart-pine',
    order: 40,
    width: 470,
    minWidth: 320,
    maxWidth: 760,
    resizable: true,
    maximizable: true,
    header: 'none',
    placement: 'column',
    mount: (_ctx, body, header) => {
      pineEditor.mount(body, header);
      return {
        onOpen: () => {
          void loadPineEngineModule().catch(() => {});
          pineEditor.focusEditor();
        },
        destroy: () => pineEditor.unmount(),
      };
    },
  });

  registerWidgetAction({
    id: 'chart.help_side',
    target: 'sidebar',
    label: 'support@noobchart.com',
    icon: 'chart-help',
    order: 30,
    run: () => {},
  });

  const resolveLineDrawingAtCtx = (ctx, expectedType = null) => {
    const ch = ctx?.chart || workspace?.active?.chart;
    if (!ch?.drawings) return null;
    const r = ch.renderer?.inner || ch.renderer;
    const ud = r?.userDrawings;
    const all = ud?.onScreen?.() || ch.drawings?.all?.() || [];
    const proj = r?.drawingProjector?.();
    const isLineAlertType = (d) => d && (d.type === 'trendline' || d.type === 'hray' || d.type === 'hline');
    if (ud?.hoveredId) {
      const hov = all.find((d) => d.id === ud.hoveredId);
      if (isLineAlertType(hov) && (!expectedType || hov.type === expectedType)) return hov;
    }
    if (proj && ctx?.pointer && Number.isFinite(ctx.pointer.price) && Number.isFinite(ctx.pointer.time)) {
      const px = proj.xOf(ctx.pointer.time);
      const py = proj.yOf(ctx.pointer.price, 'price');
      if (Number.isFinite(px) && Number.isFinite(py)) {
        for (let i = all.length - 1; i >= 0; i--) {
          const d = all[i];
          if (!isLineAlertType(d)) continue;
          if (typeof d.hitTest === 'function' && d.hitTest(px, py, proj, 10)) {
            return (!expectedType || d.type === expectedType) ? d : null;
          }
        }
      }
    }
    const sel = ch.drawings?.selection?.() || [];
    if (sel.length === 1) {
      const s = all.find((d) => d.id === sel[0]);
      if (isLineAlertType(s) && (!expectedType || s.type === expectedType)) return s;
    }
    return null;
  };

  for (const [dtype, dlabel] of [
    ['trendline', 'Add alert on Trendline…'],
    ['hray', 'Add alert on Horizontal Ray…'],
    ['hline', 'Add alert on Horizontal Line…'],
  ]) {
    registerWidgetAction({
      id: `nc.ctx_alert_${dtype}`,
      target: 'context:body',
      label: dlabel,
      order: -65,
      when: (ctx) => Boolean(resolveLineDrawingAtCtx(ctx, dtype)),
      run: (ctx) => {
        const d = resolveLineDrawingAtCtx(ctx, dtype);
        if (d) alertsManager.openForDrawing(ctx?.chart || workspace?.active?.chart, d);
      },
    });
  }

  // TradingView-style Context Menu items inside chart plot body (pure analysis — no trading actions)
  registerWidgetAction({
    id: 'nc.ctx_alert',
    target: 'context:body',
    label: 'Add alert at cursor price…',
    order: -60,
    run: (ctx) => {
      alertsManager.open({
        symbol: ctx?.chart?.market?.symbol || workspace?.active?.chart?.market?.symbol,
        price: ctx?.pointer?.price,
      });
    },
  });

  registerWidgetAction({
    id: 'nc.ctx_indicator',
    target: 'context:body',
    label: 'Add indicator / Pine script…',
    order: -55,
    run: () => {
      void loadPineEngineModule().catch(() => {});
      indicatorsModal.open();
    },
  });

  registerWidgetAction({
    id: 'nc.ctx_syminfo',
    target: 'context:body',
    label: 'Symbol info…',
    order: -50,
    run: () => symbolInfoModal.open(),
  });

  registerWidgetAction({
    id: 'nc.ctx_copy_price',
    target: 'context:body',
    label: 'Copy cursor price',
    order: -45,
    run: async (ctx) => {
      const p = ctx?.pointer?.price;
      if (Number.isFinite(p)) {
        const text = p >= 100 ? p.toFixed(2) : p.toFixed(5);
        try { await navigator.clipboard.writeText(text); } catch {}
        showToast(`Copied price ${text}`, 'success', 1400);
      }
    },
  });

  registerWidgetAction({
    id: 'nc.ctx_fav_draw',
    target: 'context:body',
    label: 'Toggle Favorite Drawings Bar',
    order: -40,
    run: () => drawingStudio.toggleFavoritesBar(),
  });

  registerWidgetAction({
    id: 'nc.ctx_settings',
    target: 'context:body',
    label: 'Settings & Colors…',
    order: 990,
    run: () => settingsModal.open(),
  });
}

registerChartPluginsOnce();
installVelaColorPickerPlusHook();

attachChartScrollPhysics(host, {
  getWorkspace: () => workspace,
  isChartLoaded: (id) => chartLoaded.has(id),
});

function syncLoadbar() {
  const loading = [...cellStates.values()].includes('loading');
  if (loading !== lastLoadbarState) {
    lastLoadbarState = loading;
    setLoadbar(loading);
  }
}

async function loadSymbolIntoActive(symbol, timeframe) {
  const cell = workspace?.active;
  if (!cell) return;
  setLoadbar(true);
  try {
    cell.setSymbol(symbol);
    if (timeframe) cell.setTimeframe(timeframe);
    watchlist.setActiveSymbol(symbol);
    await cell.chart?.ready?.();
  } catch {
    showToast(`Could not load ${symbol}`, 'error');
  } finally {
    syncLoadbar();
  }
}

function safeActiveCell() {
  if (!workspace || workspace.destroyed) return null;
  const aid = workspace.activeId;
  if (aid && workspace.cellsById?.get) {
    return workspace.cellsById.get(aid) || workspace.cells?.()[0] || null;
  }
  return workspace.cells?.()[0] || null;
}

function getFallbackSymbol(presetCells, overrideSymbol) {
  const act = safeActiveCell();
  const activeSym = act?.chart?.market?.symbol || act?.symbol;
  if (activeSym) return activeSym;
  if (overrideSymbol) return overrideSymbol;
  const firstPresetSym = Object.values(presetCells || {})[0]?.symbol;
  return firstPresetSym || 'BINANCE:BTCUSDT';
}

const progressiveHistory = new ProgressiveHistoryController();

function syncCellMarketStatus(cell, fallbackSym = '') {
  const sym = cell?.chart?.market?.symbol || cell?.symbol || fallbackSym;
  if (!sym) return;
  try {
    cell?.statusline?.setMarketStatus?.(computeCurrentMarketStatus(sym));
  } catch {}
}

function watchCell(cell, currentVersion, fallbackSymbol = 'BINANCE:BTCUSDT') {
  const { id, chart } = cell;
  if (!cell.symbol && !chart?.market?.symbol && fallbackSymbol) {
    try {
      cell.setSymbol(fallbackSymbol);
    } catch {}
  }
  syncCellMarketStatus(cell, fallbackSymbol);
  chart.setSettingsVisibility?.({ hidden: ['advanced'] });
  chart.renderer.set('zoomAnchor', 'right');
  applyScrollModeToChart(chart, reducedMotion.matches);
  syncCellAppearance(cell);
  chart.renderer.onConfigChanged?.(() => {
    if (isApplyingAppearance || currentVersion !== version) return;
    if (workspace?.activeId && workspace.activeId !== id) return;
    const nextApp = extractAppearanceFromRenderer(chart.renderer, appearance);
    if (JSON.stringify(nextApp) !== JSON.stringify(appearance)) {
      appearance = nextApp;
      saveAppearance(appearance);
      applyAppearanceToRoot(appearance);
      applyCanvasCssVars(cell.host, appearance);
    }
  });
  optimizeChartInstance(cell, {
    isDrawingsSyncActive: () => Boolean(workspace?.sync?.get?.('drawings')),
  });
  installDrawingRules(cell, {
    cloudSync,
    isDrawingsSyncActive: () => Boolean(workspace?.sync?.get?.('drawings')),
    isPrimaryCell: () => workspace?.cells?.()[0]?.id === cell.id,
    isSilentLoading: () => progressiveHistory.isSilentLoading(id),
  });

  chart.on('market:changed', ({ symbol }) => {
    if (currentVersion !== version) return;
    syncCellMarketStatus(cell, symbol);
  });

  chart.on('priceStyle:change', ({ to }) => {
    if (!to || isApplyingAppearance) return;
    const nextStyle = normalizePriceStyleId(to);
    if (nextStyle && appearance.priceStyle !== nextStyle) {
      appearance = { ...appearance, priceStyle: nextStyle };
      saveAppearance(appearance);
    }
  });

  cellStates.set(id, 'loading');
  syncLoadbar();

  let historyRecoveryTimer = 0;
  let historyRecoveryAttempts = 0;
  let historyRecoveryKey = '';
  let cellDataUnavailable = false;
  const clearHistoryRecovery = () => {
    if (historyRecoveryTimer) {
      window.clearTimeout(historyRecoveryTimer);
      historyRecoveryTimer = 0;
    }
  };
  const scheduleHistoryRecovery = () => {
    if (currentVersion !== version || historyRecoveryTimer || cellDataUnavailable) return;
    if (chart.replay?.state?.active || progressiveHistory.isSilentLoading(id)) return;
    const sym = chart.market?.symbol;
    const tf = chart.market?.timeframe || '15';
    if (!sym || /^(SAMPLE|CSV):/i.test(sym)) return;
    const curLen = getNativeRenderer(chart)?.bars?.length || 0;
    if (curLen > 2) {
      historyRecoveryAttempts = 0;
      return;
    }
    const key = `${sym}|${tf}`;
    if (historyRecoveryKey !== key) {
      historyRecoveryKey = key;
      historyRecoveryAttempts = 0;
    }
    if (historyRecoveryAttempts >= 4) return;
    const delays = [1400, 2600, 4500, 7500];
    const delay = delays[historyRecoveryAttempts] ?? 4500;
    historyRecoveryTimer = window.setTimeout(async () => {
      historyRecoveryTimer = 0;
      if (currentVersion !== version || !workspace?.cell?.(id) || cellDataUnavailable) return;
      if (chart.replay?.state?.active) return;
      if (chart.market?.symbol !== sym || (chart.market?.timeframe || '15') !== tf) return;
      const nowLen = getNativeRenderer(chart)?.bars?.length || 0;
      if (nowLen > 2) {
        historyRecoveryAttempts = 0;
        return;
      }
      historyRecoveryAttempts += 1;
      try {
        const resolved = chart.data?.resolve?.(sym);
        const prov = resolved ? chart.data?.providerInstance?.(resolved.provider) : null;
        const probed = prov?.getBars
          ? await prov.getBars(resolved.ticker, tf, { limit: Math.max(350, chart.market?.bars || 350) }).catch(() => [])
          : [];
        if (currentVersion !== version || !workspace?.cell?.(id) || chart.replay?.state?.active) return;
        if (chart.market?.symbol !== sym || (chart.market?.timeframe || '15') !== tf) return;
        if (Array.isArray(probed) && probed.length > Math.max(2, nowLen)) {
          await chart.setMarket?.({ force: true, bars: Math.max(350, chart.market?.bars || 350) });
          return;
        }
      } catch {}
      if (historyRecoveryAttempts < 4) scheduleHistoryRecovery();
    }, delay);
  };

  chart.on('data:unavailable', ({ timeframe: uTf, finest }) => {
    if (currentVersion !== version) return;
    cellDataUnavailable = true;
    clearHistoryRecovery();
    cellStates.set(id, 'unavailable');
    syncLoadbar();
    if (workspace?.activeId === id) {
      showToast(`${uTf || 'Timeframe'} unavailable for this market${finest ? ` (finest: ${finest})` : ''}`, 'warning', 2800);
    }
  });

  chart.on('load:start', () => {
    if (currentVersion !== version) return;
    if (progressiveHistory.isSilentLoading(id)) return;
    cellDataUnavailable = false;
    clearHistoryRecovery();
    progressiveHistory.stopCell(id);
    chartLoaded.delete(id);
    cellStates.set(id, 'loading');
    syncLoadbar();
  });

  chart.on('load:end', ({ bars }) => {
    if (currentVersion !== version) return;
    if (bars) chartLoaded.add(id);
    cellStates.set(id, bars ? 'history' : 'unavailable');
    syncLoadbar();
    if (bars > 0 && !window.__ncBootPainted) {
      window.__ncBootPainted = true;
      try { window.dispatchEvent(new CustomEvent('noobchart:boot-painted')); } catch {}
    }
    const curtain = document.querySelector('[data-boot-curtain]');
    if (curtain && !curtain.classList.contains('is-revealed')) {
      curtain.classList.add('is-revealed');
      window.setTimeout(() => curtain.remove(), 140);
    }
    applyScrollModeToChart(chart, reducedMotion.matches);
    const loadedSym = chart.market?.symbol;
    syncCellMarketStatus(cell, loadedSym);
    try {
      window.dispatchEvent(new CustomEvent('noobchart:nav-reset-sync', { detail: chart }));
    } catch {}
    if (loadedSym) {
      const isSilent = progressiveHistory.isSilentLoading(id);
      if (!isSilent && !chart.replay?.state?.active) {
        prefetchSymbolTimeframes(loadedSym, chart.market?.timeframe);
        const coreWlSyms = (watchlist.state?.sections?.[0]?.items || []).map((it) => it.symbol);
        prefetchWatchlistPairs(coreWlSyms, loadedSym, chart.market?.timeframe || '15');
      }
      if (bars) progressiveHistory.scheduleProgressive(cell);
      if (bars > 0 && workspace?.sync?.get?.('drawings')) {
        queueMicrotask(() => {
          try { workspace?.syncAllCellsFromMainLayout?.(); } catch {}
        });
      }
      if (bars <= 2) scheduleHistoryRecovery();
      else {
        historyRecoveryAttempts = 0;
        clearHistoryRecovery();
      }
      if (workspace?.activeId === id) {
        if (workspace.opts) workspace.opts.symbol = loadedSym;
        const latest = readLatestBar(chart);
        watchlist.setActiveSymbol(loadedSym, { price: latest?.close ?? null, status: bars ? 'History' : 'Offline' });
        updateActiveTabMeta({ symbol: loadedSym, timeframe: chart.market?.timeframe || '15' });
      }
    }
  });

  chart.on('bar', (bar) => {
    if (currentVersion !== version) return;
    if (chartLoaded.has(id) && !chart.replay.state.active && cellStates.get(id) !== 'live') {
      cellStates.set(id, 'live');
    }
    if ((getNativeRenderer(chart)?.bars?.length || 0) <= 2 && cellStates.get(id) !== 'loading') {
      scheduleHistoryRecovery();
    }
    alertsManager.evaluateBar(chart.market?.symbol, bar, 'Live');
    if (typeof document !== 'undefined' && document.hidden) return;
    pendingTickSymbol = chart.market?.symbol;
    pendingTickBar = bar;
    pendingTickCellId = id;
    if (!tickRaf) {
      tickRaf = requestAnimationFrame(flushTick);
    }
  });
}

// Desktop "sync all" may force layout drawings sync on only while Global Sync is on and the active
// layout has no recorded 'off' choice (chart/drawings-sync-policy.js).
function shouldForceActiveLayoutSync() {
  return shouldForceLayoutSync({
    desktop: Boolean(window.__ncSyncGuardInstalled),
    globalSync: isGlobalSyncEnabled(),
    layoutChoice: getActiveTab()?.drawingsSync,
  });
}

function mountWorkspace(presetKey = 'focus', usePersist = true, overrides = {}) {
  const current = ++version;
  if (tickRaf) {
    cancelAnimationFrame(tickRaf);
    tickRaf = 0;
  }
  pendingTickSymbol = pendingTickBar = pendingTickCellId = null;
  currentPreset = PRESETS[presetKey] ? presetKey : 'focus';
  const basePreset = PRESETS[currentPreset];
  const preset = {
    ...basePreset,
    timeframe: overrides.timeframe || basePreset.timeframe,
    cells: overrides.symbol
      ? { focusCell: { symbol: overrides.symbol } }
      : basePreset.cells,
  };
  const primarySymbol = overrides.symbol || Object.values(preset.cells)[0]?.symbol || 'BINANCE:BTCUSDT';
  if (overrides.symbol?.toUpperCase().startsWith('SAMPLE:')) {
    preset.live = false;
  }

  for (const item of presetMenuItems) {
    item.setAttribute('aria-checked', String(item.dataset.preset === currentPreset));
  }

  drawingStudio.attachWorkspace(null);
  workspace?.destroy();
  host.replaceChildren();
  chartLoaded = new Set();
  cellStates = new Map();
  lastLoadbarState = null;
  setLoadbar(true);

const scopedWorkspaceStorage = {
  get(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw || raw.length < 4096 || !raw.includes('"drawings"')) return raw;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.charts)) return raw;
      let cleaned = false;
      for (const ch of parsed.charts) {
        const list = ch?.drawings?.drawings;
        if (Array.isArray(list) && list.length > 1) {
          const deduped = dedupeDrawingsList(list);
          if (deduped.length < list.length) {
            ch.drawings.drawings = deduped;
            cleaned = true;
          }
        }
      }
      if (!cleaned) return raw;
      const nextRaw = JSON.stringify(parsed);
      try { localStorage.setItem(key, nextRaw); } catch {}
      return nextRaw;
    } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch {}
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch {}
  },
};

  const tabPersistKey = getActivePersistKey();
  const initialDrawingsSync = initialLayoutSync({
    desktop: Boolean(window.__ncSyncGuardInstalled),
    globalSync: isGlobalSyncEnabled(),
    layoutChoice: getActiveTab()?.drawingsSync,
    legacyOff: localStorage.getItem('noobchart_drawings_sync_off_v1'),
  });
  // Detach the previous mount's listener before the new workspace applies its saved sync.
  if (window.__ncDrawingsSyncPersistListener) {
    window.removeEventListener('noobchart:drawings-sync-changed', window.__ncDrawingsSyncPersistListener);
    window.__ncDrawingsSyncPersistListener = null;
  }
  const activeTabInfo = getActiveTab();
  const initialPrimarySym = overrides.symbol || (tabPersistKey !== 'noobchart_workspace_v2' && activeTabInfo?.symbol ? activeTabInfo.symbol : primarySymbol);
  const initialPrimaryTf = overrides.timeframe || (tabPersistKey !== 'noobchart_workspace_v2' && activeTabInfo?.timeframe ? activeTabInfo.timeframe : preset.timeframe);

  workspace = new VelaWorkspace(host, {
    layout: preset.layout,
    theme: buildVelaTheme(appearance),
    symbol: initialPrimarySym,
    timeframe: initialPrimaryTf,
    autofocus: false,
    bars: 350,
    live: preset.live,
    drawingToolbar: true,
    bottombar: true,
    sidebar: {
      top: ['chart.watchlist', '|', 'objects', 'dataWindow'],
      bottom: ['chart.pine_side', 'chart.help_side'],
    },
    topbar: {
      left: ['chart.menu', 'symbol', 'compare', 'timeframes', 'style', 'indicators', 'chart.replay', 'undo-redo'],
      right: ['layout', 'alerts', 'chart.settings', 'screenshot', 'fullscreen'],
    },
    maxWebglCells: 0,
    nativeBackend: 'canvas2d',
    settings: { hidden: ['advanced'] },
    timeframes: [...new Set(['1S', '5S', '15S', '30S', '1', '2', '3', '5', '15', '30', '60', '120', '240', 'D', 'W', 'M', ...loadCustomTimeframes()])],
    watermark: true,
    volume: Boolean(appearance.volume),
    persist: usePersist ? tabPersistKey : false,
    storage: scopedWorkspaceStorage,
    freePan: 'alt',
    animations: getRendererAnimations(reducedMotion.matches),
    cells: preset.cells,
    sync: { crosshair: true, drawings: initialDrawingsSync, timeframe: false },
    providers: enhanceWorkspaceProviders(buildWorkspaceProviders()),
  });
  window.__ncActiveWorkspace = workspace;
  if (shouldForceActiveLayoutSync()) {
    if (localStorage.getItem('noobchart_drawings_sync_off_v1') === '1') localStorage.setItem('noobchart_drawings_sync_off_v1','0');
    if (workspace.sync.get('drawings') !== true) workspace.sync.set('drawings',true);
  }
  // Only explicit user toggles persist the layout choice; Global Sync is never touched here.
  window.__ncDrawingsSyncPersistListener = createDrawingsSyncPersistListener({
    recordLayoutChoice: setActiveTabDrawingsSync,
    writeLegacyOff: (value) => {
      try { localStorage.setItem('noobchart_drawings_sync_off_v1', value); } catch {}
    },
  });
  window.addEventListener('noobchart:drawings-sync-changed', window.__ncDrawingsSyncPersistListener);
  const syncTimeframeFavorites = (dir = 'auto') => {
    if (!workspace || workspace.destroyed) return;
    try {
      const rawTfs = localStorage.getItem('noobchart_fav_tfs_v1');
      let storedTfs = null;
      if (typeof rawTfs === 'string' && rawTfs.length) {
        const parsed = JSON.parse(rawTfs);
        if (Array.isArray(parsed)) storedTfs = parsed.filter((f) => typeof f === 'string');
      }
      const liveTfs = Array.isArray(workspace.tfFavs) ? [...workspace.tfFavs] : [];
      if (dir === 'to-cloud' || (dir === 'auto' && storedTfs === null && liveTfs.length > 0)) {
        const serialized = JSON.stringify(liveTfs);
        if (rawTfs !== serialized) {
          localStorage.setItem('noobchart_fav_tfs_v1', serialized);
          try { cloudSync.scheduleSync?.('prefs', () => cloudSync.pushWorkspacePrefs?.(), 300); } catch {}
        }
      } else if (storedTfs !== null && JSON.stringify(storedTfs) !== JSON.stringify(liveTfs)) {
        workspace.tfFavs = [...storedTfs];
        workspace.topbar?.setTimeframeFavorites?.(workspace.tfFavs);
        workspace.markStateDirty?.();
      }
    } catch {}
  };
  syncTimeframeFavorites('auto');
  window.__ncSyncTimeframeFavorites = syncTimeframeFavorites;
  if (typeof workspace.setTimeframeFavorite === 'function') {
    const origSetTfFav = workspace.setTimeframeFavorite.bind(workspace);
    workspace.setTimeframeFavorite = (tf, on) => {
      origSetTfFav(tf, on);
      syncTimeframeFavorites('to-cloud');
      try { void flushWorkspaceCloudNow(); } catch {}
    };
  }
  if (overrides.symbol && workspace.active) {
    const activeSym = String(workspace.active.chart?.market?.symbol || workspace.active.symbol || '').toUpperCase();
    if (activeSym !== primarySymbol.toUpperCase()) {
      try {
        workspace.active.setSymbol(primarySymbol);
        if (overrides.timeframe) workspace.active.setTimeframe(preset.timeframe);
      } catch {}
    }
  }
  if (workspace?.symbolPicker) {
    workspace.symbolPicker.open = (initialQuery = '', opts = {}) => {
      window.__ncSymbolSearchOpen = true;
      for (const cell of workspace.cells()) cell.chart?.renderer?.closeDialogs?.();
      window.dispatchEvent(new CustomEvent('noobchart:open-symbol-search', {
        detail: {
          mode: 'chart',
          initialQuery: typeof initialQuery === 'string' ? initialQuery : '',
          deferFocus: Boolean(opts?.deferFocus),
          onSelect: typeof opts?.onSelect === 'function' ? opts.onSelect : null,
        },
      }));
    };
    workspace.symbolPicker.type = (text = '') => {
      const chunk = String(text || '').toUpperCase();
      if (!chunk) return;
      if (window.__ncSymbolSearchOpen) {
        window.dispatchEvent(new CustomEvent('noobchart:append-symbol-search', { detail: { text: chunk } }));
      } else {
        workspace.symbolPicker.open(chunk);
      }
    };
  }

  if (workspace?.tfQuick) {
    try { workspace.tfQuick.destroy?.(); } catch {}
    workspace.tfQuick.open = (seed = '', opts = {}) => {
      window.__ncTfQuickOpen = true;
      for (const cell of workspace.cells()) cell.chart?.renderer?.closeDialogs?.();
      window.dispatchEvent(new CustomEvent('noobchart:open-tf-quick', {
        detail: {
          initial: String(seed || '').toUpperCase(),
          deferFocus: Boolean(opts?.deferFocus),
          onApply: (tf) => {
            const cell = workspace?.active;
            if (!cell || !tf) return;
            try {
              cell.setTimeframe(tf);
              if (workspace.opts?.timeframes && !workspace.opts.timeframes.includes(tf)) {
                workspace.opts.timeframes = [...workspace.opts.timeframes, tf];
              }
            } catch {}
          },
        },
      }));
    };
    workspace.tfQuick.type = (text = '', opts = {}) => {
      const chunk = String(text || '').toUpperCase();
      if (!chunk) return;
      if (window.__ncTfQuickOpen) {
        window.dispatchEvent(new CustomEvent('noobchart:append-tf-quick', { detail: { text: chunk, deferFocus: Boolean(opts?.deferFocus) } }));
      } else {
        workspace.tfQuick.open(chunk, opts);
      }
    };
  }

  if (!window.__ncTfMenuHook) {
    window.__ncTfMenuHook = installCustomTimeframeMenuHook(host, {
      getWorkspace: () => workspace,
      onApplyCustomTf: (tf) => {
        const cell = workspace?.active;
        if (!cell) return;
        try {
          cell.setTimeframe(tf);
          if (workspace.opts?.timeframes && !workspace.opts.timeframes.includes(tf)) {
            workspace.opts.timeframes = [...workspace.opts.timeframes, tf];
          }
        } catch {}
      },
    });
  }

  const watchedIds = new Set();
  const bindCell = (cell) => {
    if (!cell || watchedIds.has(cell.id)) return;
    watchedIds.add(cell.id);
    const fallbackSym = getFallbackSymbol(preset.cells, primarySymbol);
    watchCell(cell, current, fallbackSym);
  };

  for (const cell of workspace.cells()) {
    bindCell(cell);
  }
  workspace.on('cell:created', ({ id }) => {
    const cell = workspace.cell(id);
    bindCell(cell);
  });
  workspace.on('cell:destroyed', ({ id }) => {
    progressiveHistory.unbindCell(id);
    watchedIds.delete(id);
    chartLoaded.delete(id);
    cellStates.delete(id);
    syncLoadbar();
  });
  workspace.on('cell:active', () => {
    const ch = workspace?.active?.chart;
    const sym = ch?.market?.symbol || workspace?.active?.symbol;
    const tf = ch?.market?.timeframe || workspace?.active?.timeframe;
    if (sym && workspace.opts) workspace.opts.symbol = sym;
    const latest = readLatestBar(ch);
    watchlist.setActiveSymbol(sym || '', { price: latest?.close ?? null });
    if (sym) updateActiveTabMeta({ symbol: sym, timeframe: tf });
  });
  workspace.on('layout:changed', () => {
    if (shouldForceActiveLayoutSync() && workspace.sync.get('drawings')!==true)
      workspace.sync.set('drawings',true);
    const fallbackSym = getFallbackSymbol(preset.cells, primarySymbol);
    const activeTf = safeActiveCell()?.chart?.market?.timeframe || preset.timeframe;
    for (const cell of workspace.cells()) {
      if (!cell.symbol && !cell.chart?.market?.symbol) {
        try {
          cell.setSymbol(fallbackSym);
          if (activeTf) cell.setTimeframe(activeTf);
        } catch {}
      }
      bindCell(cell);
      applyScrollModeToChart(cell.chart, reducedMotion.matches);
      syncCellAppearance(cell);
      cell.chart?.ready?.().catch(() => {});
    }
    if (workspace?.sync?.get?.('drawings')) {
      try { workspace.syncAllCellsFromMainLayout?.(); } catch {}
    }
  });

  replayController.attachWorkspace(workspace);
  drawingStudio.attachWorkspace(workspace, { isReplayOpen: () => replayDockEl.classList.contains('is-open') });
  alertsManager.attachWorkspace(workspace);
  sessionBreaks.mountWorkspace(workspace);
  setReplayActiveUi(replayDockEl.classList.contains('is-open'));
  watchlist.setActiveSymbol(workspace.active?.chart?.market?.symbol || '');
  alertsManager.syncBadge();
  const helpSideBtn = document.querySelector('[data-action-id="chart.help_side"]');
  if (helpSideBtn) {
    helpSideBtn.setAttribute('title', 'support@noobchart.com');
    helpSideBtn.setAttribute('aria-label', 'support@noobchart.com');
  }

  window.setTimeout(() => {
    if (current !== version) return;
    for (const [id, st] of cellStates) {
      if (st === 'loading') cellStates.set(id, 'unavailable');
    }
    syncLoadbar();
  }, 15_000);
  try { window.dispatchEvent(new CustomEvent('noobchart:workspace-mounted')); } catch {}
}

// CSV Importer Modal (retained only when invoked manually)
const csvBackdrop = document.querySelector('.csv-modal-backdrop');
function setCsvModal(open) {
  if (csvBackdrop) csvBackdrop.hidden = !open;
}
document.querySelector('[data-csv-close]')?.addEventListener('click', () => setCsvModal(false));
csvBackdrop?.addEventListener('click', (e) => {
  if (e.target === csvBackdrop) setCsvModal(false);
});

const hasDeepLink = Boolean(urlSymbol || urlPreset || urlTf);
mountWorkspace(currentPreset, !hasDeepLink, { symbol: urlSymbol, timeframe: urlTf });
window.setTimeout(() => {
  const curtain = document.querySelector('[data-boot-curtain]');
  if (curtain && !curtain.classList.contains('is-revealed')) {
    curtain.classList.add('is-revealed');
    window.setTimeout(() => curtain.remove(), 180);
  }
}, 900);

// TradingView-exact global bare-typing router:
// Letters (a-z) -> Symbol Search directly (`btc`, `xau`)
// Digits (1-9) -> Quick Timeframe entry (`1`, `5`, `15`, `240`, `4h`, `1d`)
const bareTypeSeedGuard = { ch: '', at: 0 };
let pendingBareFocus = { target: '', key: '', timer: 0 };
const scheduleBareInputFocus = (target, key) => {
  if (pendingBareFocus.timer) window.clearTimeout(pendingBareFocus.timer);
  const evName = target === 'symbol' ? 'noobchart:focus-symbol-search' : 'noobchart:focus-tf-quick';
  pendingBareFocus = {
    target,
    key: String(key || '').toLowerCase(),
    timer: window.setTimeout(() => {
      pendingBareFocus = { target: '', key: '', timer: 0 };
      window.dispatchEvent(new CustomEvent(evName));
    }, 90),
  };
};
window.addEventListener('keyup', (ev) => {
  if (!pendingBareFocus.target) return;
  if (String(ev.key || '').toLowerCase() !== pendingBareFocus.key) return;
  const evName = pendingBareFocus.target === 'symbol' ? 'noobchart:focus-symbol-search' : 'noobchart:focus-tf-quick';
  window.clearTimeout(pendingBareFocus.timer);
  pendingBareFocus = { target: '', key: '', timer: 0 };
  window.dispatchEvent(new CustomEvent(evName));
}, true);
const isVisibleOpenDialog = () => {
  const nodes = document.querySelectorAll(
    '[role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden]), .vela-dialog[open], .csv-modal-backdrop:not([hidden])'
  );
  for (const el of nodes) {
    if (el.closest?.('[hidden], [data-state="closed"], [aria-hidden="true"]')) continue;
    if (el.getAttribute('data-state') === 'closed' || el.getAttribute('aria-hidden') === 'true') continue;
    const style = window.getComputedStyle(el);
    const rect = el.getBoundingClientRect?.();
    if (
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      parseFloat(style.opacity || '1') > 0.05 &&
      (!rect || (rect.width > 0 && rect.height > 0))
    ) {
      return true;
    }
  }
  return false;
};

const isActiveEditableElement = (el) => {
  if (!(el instanceof Element)) return false;
  if (el.closest?.('[data-state="closed"], [aria-hidden="true"], [hidden]')) return false;
  const tag = el.tagName;
  const isField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  if (!isField) return false;
  if (el.readOnly || el.disabled) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') <= 0.02) return false;
  const rect = el.getBoundingClientRect?.();
  return !rect || (rect.width > 0 && rect.height > 0);
};

// Prevent seeded first keystroke from ALSO firing a native beforeinput/textInput into the newly focused input
window.addEventListener('beforeinput', (ev) => {
  if (!bareTypeSeedGuard.ch) return;
  if (performance.now() - bareTypeSeedGuard.at > 150) {
    bareTypeSeedGuard.ch = '';
    return;
  }
  const ch = String(ev.data || '').toLowerCase();
  if (ch && ch === bareTypeSeedGuard.ch) {
    bareTypeSeedGuard.ch = '';
    ev.preventDefault();
  }
}, true);

window.addEventListener('keydown', (ev) => {
  if (!workspace || ev.ctrlKey || ev.metaKey || ev.altKey || ev.isComposing || ev.key === 'Process') return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && !isActiveEditableElement(active)) {
    const tag = active.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable) {
      active.blur();
    }
  }
  if (isActiveEditableElement(document.activeElement) || isActiveEditableElement(ev.target)) {
    return;
  }

  // If Symbol Search is open (and React input hasn't focused yet), append fast keystrokes cleanly
  if (window.__ncSymbolSearchOpen) {
    if (/^[a-zA-Z0-9]$/.test(ev.key)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      bareTypeSeedGuard.ch = ev.key.toLowerCase();
      bareTypeSeedGuard.at = performance.now();
      window.dispatchEvent(new CustomEvent('noobchart:append-symbol-search', { detail: { text: ev.key.toUpperCase(), deferFocus: true } }));
      scheduleBareInputFocus('symbol', ev.key);
    }
    return;
  }

  // If Timeframe Quick is open (and React input hasn't focused yet), append fast keystrokes cleanly
  if (window.__ncTfQuickOpen) {
    if (/^[a-zA-Z0-9]$/.test(ev.key)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      bareTypeSeedGuard.ch = ev.key.toLowerCase();
      bareTypeSeedGuard.at = performance.now();
      window.dispatchEvent(new CustomEvent('noobchart:append-tf-quick', { detail: { text: ev.key.toUpperCase(), deferFocus: true } }));
      scheduleBareInputFocus('tf', ev.key);
    }
    return;
  }

  // Skip if another visible modal/menu dialog is open
  if (isVisibleOpenDialog()) return;

  if (/^[a-zA-Z]$/.test(ev.key)) {
    if (ev.repeat) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    bareTypeSeedGuard.ch = ev.key.toLowerCase();
    bareTypeSeedGuard.at = performance.now();
    workspace.symbolPicker?.open?.(ev.key.toUpperCase(), { deferFocus: true });
    scheduleBareInputFocus('symbol', ev.key);
    return;
  }

  if (/^[1-9]$/.test(ev.key)) {
    if (ev.repeat) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    bareTypeSeedGuard.ch = ev.key.toLowerCase();
    bareTypeSeedGuard.at = performance.now();
    workspace.tfQuick?.type?.(ev.key, { deferFocus: true });
    scheduleBareInputFocus('tf', ev.key);
  }
}, true);
if (urlReplay) {
  window.setTimeout(() => {
    replayController.openFromToolbar();
    const open = replayDockEl.classList.contains('is-open');
    setReplayActiveUi(open);
    drawingStudio.setReplayOpenState(open);
  }, 220);
}
if (urlSettings) window.setTimeout(() => settingsModal.open(), 220);

window.addEventListener('noobchart:cloud-status', (event) => {
  if (event?.detail) console.debug('[noobchart] cloud sync:', event.detail);
});
window.addEventListener('noobchart:cloud-hydrated', () => {
  try {
    const hydratedApp = urlPresetTheme
      ? loadAppearance(urlPresetTheme)
      : switchChartTheme(loadAppearance(null), null, (mode) => loadAppearance(mode === 'light' ? 'paper' : 'obsidian'));
    const curClean = { ...appearance };
    const nextClean = { ...hydratedApp };
    delete curClean._ncSyncBag;
    delete nextClean._ncSyncBag;
    if (JSON.stringify(curClean) !== JSON.stringify(nextClean)) {
      applyAppearanceEverywhere(hydratedApp, { persist: false });
    }
    window.__ncSyncTimeframeFavorites?.('auto');
    syncMenuProfile();
    alertsManager.syncBadge();
  } catch {}
});
mountChartThemeToggle((theme) => {
  const nextCfg = switchChartTheme(appearance, theme, (mode) => loadAppearance(mode === 'light' ? 'paper' : 'obsidian'));
  if (nextCfg !== appearance) applyAppearanceEverywhere(nextCfg);
});
mountAccountMenu(chartMenuEl, supabase.auth, {
  close: () => setChartMenuOpen(false),
  notify: showToast,
});

host?.addEventListener('click', (e) => {
  if (e.target.closest('.vela-widget-alerts')) {
    e.preventDefault();
    e.stopPropagation();
    alertsManager.open({ symbol: workspace?.active?.chart?.market?.symbol });
  }
}, true);

// Update the active layout after its drawing handlers have adopted the shared document.
window.addEventListener('noobchart:global-sync-changed', ({detail}) => {
  if (!window.__ncSyncGuardInstalled || !detail?.active) return;
  queueMicrotask(() => {
    if (!workspace || workspace.destroyed || !isGlobalSyncEnabled()) return;
    if (shouldForceActiveLayoutSync() && workspace.sync.get('drawings')!==true) workspace.sync.set('drawings',true);
    workspace.persistNow?.();
  });
});
const flushAllBeforeLeave = () => {
  try {
    if (window.__ncFlushDrawingStores) {
      for (const fn of window.__ncFlushDrawingStores) {
        try { fn(); } catch {}
      }
    }
  } catch {}
  try { window.__ncSyncTimeframeFavorites?.('to-cloud'); } catch {}
  try { workspace?.flushPendingState?.(); } catch {}
  try { workspace?.persistNow?.(); } catch {}
  try { void flushWorkspaceCloudNow({ keepalive: true }); } catch {}
};
if (window.__ncSyncGuardInstalled) window.__ncFlushBeforeReload = flushAllBeforeLeave;
window.addEventListener('focus', () => {
  if (!isVisibleOpenDialog() && !isActiveEditableElement(document.activeElement)) {
    window.setTimeout(() => {
      if (!isVisibleOpenDialog() && !isActiveEditableElement(document.activeElement)) {
        document.querySelector('.vela-cell canvas[tabindex="0"]')?.focus?.({ preventScroll: true });
      }
    }, 0);
  }
});
window.addEventListener('pagehide', flushAllBeforeLeave);
window.addEventListener('beforeunload', flushAllBeforeLeave);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushAllBeforeLeave();
});

window.__ncChartBridge = {
  getSymbol: () => workspace?.active?.chart?.market?.symbol || workspace?.active?.symbol || '',
  getTimeframe: () => workspace?.active?.chart?.market?.timeframe || workspace?.active?.timeframe || '',
  getTimeframes: () => workspace?.opts?.timeframes || ['1S', '5S', '15S', '1', '5', '15', '60', '240', 'D', 'W'],
  getSymbols: () => {
    const items = watchlist?.getAllSymbols?.() || watchlist?.symbols || [];
    if (Array.isArray(items) && items.length) {
      return items.map((s) => (typeof s === 'string' ? { symbol: s } : s));
    }
    return [];
  },
  setSymbol: (sym) => { if (sym) void loadSymbolIntoActive(sym); },
  setTimeframe: (tf) => {
    const cell = workspace?.active;
    if (!cell || !tf) return;
    try { cell.setTimeframe(tf); } catch {}
  },
  openIndicators: () => indicatorsModal.open(),
  openSettings: () => {
    const ch = workspace?.active?.chart;
    if (typeof ch?.renderer?.openSettings === 'function') ch.renderer.openSettings();
    else settingsModal.open();
  },
  openAppearanceSettings: () => settingsModal.open(),
  openVelaSettings: () => workspace?.active?.chart?.renderer?.openSettings?.(),
  openAlerts: () => alertsManager.open({ symbol: workspace?.active?.chart?.market?.symbol }),
  openReplay: () => {
    replayController.openFromToolbar();
    const open = replayDockEl.classList.contains('is-open');
    setReplayActiveUi(open);
    drawingStudio.setReplayOpenState(open);
  },
  openPineEditor: () => pineEditor.openScript(),
  openCsvImport: () => setCsvModal(true),
  toggleTheme: () => {
    const nextTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    const nextCfg = switchChartTheme(appearance, nextTheme, (mode) => loadAppearance(mode === 'light' ? 'paper' : 'obsidian'));
    if (nextCfg !== appearance) applyAppearanceEverywhere(nextCfg);
  },
  getLatestQuote: () => {
    const ch = workspace?.active?.chart;
    const sym = ch?.market?.symbol || '';
    if (!sym) return null;
    const bar = readLatestBar(ch);
    const id = workspace?.active?.id;
    return {
      symbol: sym,
      price: Number.isFinite(Number(bar?.close)) ? Number(bar.close) : null,
      status: ch?.replay?.state?.active ? 'Replay' : (cellStates.get(id) === 'live' ? 'Live' : 'History'),
    };
  },
  getGridVisible: () => Boolean(appearance.vertGridVisible || appearance.horzGridVisible),
  setGridVisible: (visible) => {
    const on = Boolean(visible);
    applyAppearanceEverywhere({ ...appearance, vertGridVisible: on, horzGridVisible: on });
  },
  isAtResetPosition: () => isChartAtResetPosition(workspace?.active?.chart),
  resetView: () => frameReadableView(workspace?.active?.chart),
  getGlobalSync: () => isGlobalSyncEnabled(),
  setGlobalSync: (on) => setGlobalSyncEnabled(Boolean(on), true, 'user'),
  getLayoutDrawingsSync: () => workspace?.sync?.get?.('drawings') === true,
  getTabsState: () => getTabsState(),
  newTab: () => {
    flushAllBeforeLeave();
    const curSym = workspace?.active?.chart?.market?.symbol || workspace?.active?.symbol || 'PEPPERSTONE:XAUUSD';
    const curTf = workspace?.active?.chart?.market?.timeframe || workspace?.active?.timeframe || '15';
    updateActiveTabMeta({ symbol: curSym, timeframe: curTf });
    workspace?.destroy();
    workspace = null;
    const created = createNewTabState({ symbol: curSym, timeframe: curTf });
    mountWorkspace('focus', true, { symbol: created.symbol, timeframe: created.timeframe });
    return created;
  },
  switchTab: (tabId) => {
    flushAllBeforeLeave();
    const curSym = workspace?.active?.chart?.market?.symbol || workspace?.active?.symbol;
    const curTf = workspace?.active?.chart?.market?.timeframe || workspace?.active?.timeframe;
    if (curSym) updateActiveTabMeta({ symbol: curSym, timeframe: curTf });
    workspace?.destroy();
    workspace = null;
    const target = switchActiveTabState(tabId);
    if (!target) return null;
    const hasSaved = Boolean(target.persistKey && localStorage.getItem(target.persistKey));
    const usePersist = !(hasDeepLink && target.id === 'tab-1');
    mountWorkspace('focus', usePersist, (!hasSaved || !usePersist) ? { symbol: target.symbol, timeframe: target.timeframe } : {});
    return target;
  },
  closeTab: (tabId) => {
    flushAllBeforeLeave();
    const st = getTabsState();
    const wasActive = st.activeTabId === tabId;
    if (wasActive) {
      workspace?.destroy();
      workspace = null;
    }
    const next = closeTabState(tabId);
    if (next && wasActive) {
      const hasSaved = Boolean(next.persistKey && localStorage.getItem(next.persistKey));
      const usePersist = !(hasDeepLink && next.id === 'tab-1');
      mountWorkspace('focus', usePersist, (!hasSaved || !usePersist) ? { symbol: next.symbol, timeframe: next.timeframe } : {});
    }
    return next;
  },
  popOutTab: (tabId) => {
    flushAllBeforeLeave();
    const st = getTabsState();
    const target = st.tabs.find((t) => t.id === tabId);
    if (!target) return null;
    openNewNoobChartWindow({ seedTab: target });
    if (st.tabs.length > 1) {
      const wasActive = st.activeTabId === tabId;
      if (wasActive) {
        workspace?.destroy();
        workspace = null;
      }
      const next = closeTabState(tabId);
      if (next && wasActive) {
        const hasSaved = Boolean(next.persistKey && localStorage.getItem(next.persistKey));
        const usePersist = !(hasDeepLink && next.id === 'tab-1');
        mountWorkspace('focus', usePersist, (!hasSaved || !usePersist) ? { symbol: next.symbol, timeframe: next.timeframe } : {});
      }
    }
    return target;
  },
  newWindow: () => openNewNoobChartWindow(),
};

// Keep long-lived desktop tabs and pinned browser tabs up-to-date after new deploys without interrupting Replay/drawing
if (typeof window !== 'undefined' && window.__NC_BUILD_ID__) {
  let lastBuildCheckAt = 0;
  let reloadingBuild = false;
  const checkStaleBuild = async () => {
    const now = Date.now();
    if (reloadingBuild || now - lastBuildCheckAt < 45_000) return;
    lastBuildCheckAt = now;
    try {
      const res = await fetch(`/build-id.json?t=${now}`, { cache: 'no-store' });
      if (!res.ok) return;
      const info = await res.json();
      if (!info?.build || String(info.build) === String(window.__NC_BUILD_ID__)) return;
      const activeChart = workspace?.active?.chart;
      const ud = activeChart ? getNativeRenderer(activeChart)?.userDrawings : null;
      const busy = Boolean(
        workspace?.replay?.state?.active ||
        ud?.activeTool != null ||
        ud?.interaction?.isPlacing?.() ||
        ud?.interaction?.isDragging?.()
      );
      if (!busy) {
        reloadingBuild = true;
        flushAllBeforeLeave();
        window.location.reload();
      }
    } catch {}
  };
  window.addEventListener('focus', () => { void checkStaleBuild(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkStaleBuild();
  });
}
