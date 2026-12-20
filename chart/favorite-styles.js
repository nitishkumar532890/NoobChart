import { cloudSync } from './supabase-sync.js';
import { scopedStorage as localStorage } from '../workspace-cloud.mjs';

const FAV_STYLES_KEY = 'noobchart_fav_styles_v1';

const STYLE_LABELS = {
  candle: 'Candles',
  hollow: 'Hollow Candles',
  heikinAshi: 'Heikin Ashi',
  bar: 'Bars',
  line: 'Line',
  area: 'Area',
  baseline: 'Baseline',
  columns: 'Columns',
};

const STYLE_ICONS = {
  candle: '<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.35"><path d="M5.5 3v2M5.5 11v4"/><rect x="4" y="5" width="3" height="6" rx="0.5"/><path d="M12.5 2v3M12.5 12v3"/><rect x="11" y="5" width="3" height="7" rx="0.5" fill="currentColor"/></svg>',
  hollow: '<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.35"><path d="M5.5 3v2M5.5 11v4"/><rect x="4" y="5" width="3" height="6" rx="0.5"/><path d="M12.5 2v3M12.5 12v3"/><rect x="11" y="5" width="3" height="7" rx="0.5"/></svg>',
  heikinAshi: '<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.35"><path d="M5 4v10M10 3v12M14 5v8"/><rect x="3.8" y="6" width="2.4" height="5" fill="currentColor"/><rect x="8.8" y="5" width="2.4" height="6" fill="currentColor"/></svg>',
  bar: '<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M5.5 3.5v11M3.5 6.5h2M5.5 11h2M12.5 3v12M10.5 9h2M12.5 5.5h2"/></svg>',
  line: '<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12.5l4-4 3.5 2.5 5.5-6"/></svg>',
  area: '<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M2.5 12l4-4 3.5 2.5 5.5-5.5v9.5h-13z" fill="currentColor" fill-opacity="0.18"/><path d="M2.5 12l4-4 3.5 2.5 5.5-5.5" stroke-linecap="round"/></svg>',
  baseline: '<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"><path d="M2 9.5h14" stroke-dasharray="2 2" opacity="0.6"/><path d="M2.5 13l3.5-5.5 3 4 3.5-6 3 4" stroke-linejoin="round"/></svg>',
  columns: '<svg viewBox="0 0 18 18" width="16" height="16" fill="currentColor"><rect x="3" y="8" width="2.4" height="6" rx="0.5"/><rect x="7.8" y="5" width="2.4" height="9" rx="0.5"/><rect x="12.6" y="7" width="2.4" height="7" rx="0.5"/></svg>',
};

const LABEL_TO_STYLE_ID = {
  candles: 'candle',
  'hollow candles': 'hollow',
  'heikin ashi': 'heikinAshi',
  bars: 'bar',
  line: 'line',
  area: 'area',
  baseline: 'baseline',
  columns: 'columns',
};

export function loadFavoriteStyles() {
  try {
    const raw = JSON.parse(localStorage.getItem(FAV_STYLES_KEY) || 'null');
    if (Array.isArray(raw)) return raw.filter((id) => STYLE_ICONS[id]);
  } catch {}
  return [];
}

export function saveFavoriteStyles(list) {
  try {
    localStorage.setItem(FAV_STYLES_KEY, JSON.stringify(list));
    cloudSync.scheduleSync('prefs', () => cloudSync.pushWorkspacePrefs(), 350);
  } catch {}
}

export function installFavoriteChartStyles(hostEl, { getWorkspace, onSelectStyle }) {
  const capturedIcons = new Map();

  const getCurrentStyleId = () => {
    const ch = getWorkspace()?.active?.chart;
    return ch?.renderer?.getConfig?.()?.series?.style || ch?.market?.priceStyle || 'candle';
  };

  const renderTopbarChips = () => {
    const topbar = hostEl?.querySelector('.vela-widget-topbar');
    const styleBtn = topbar?.querySelector('.vela-widget-style');
    if (!topbar || !styleBtn) return;

    let strip = topbar.querySelector('.nc-fav-styles-group');
    if (!strip) {
      strip = document.createElement('span');
      strip.className = 'nc-fav-styles-group';
      styleBtn.parentNode.insertBefore(strip, styleBtn);
    }

    const favs = loadFavoriteStyles();
    const cur = getCurrentStyleId();
    const renderKey = `${cur}|${favs.join(',')}|${favs.some((id) => capturedIcons.has(id))}`;
    if (strip.dataset.renderKey === renderKey) return;
    strip.dataset.renderKey = renderKey;

    if (!favs.length) {
      if (strip.childElementCount) strip.replaceChildren();
      strip.hidden = true;
      return;
    }

    strip.hidden = false;
    strip.innerHTML = favs.map((id) => `
      <button type="button" class="nc-fav-style-chip" data-fav-style="${id}" data-current="${cur === id ? '1' : '0'}" title="${STYLE_LABELS[id] || id}" aria-label="${STYLE_LABELS[id] || id}">
        ${capturedIcons.get(id) || STYLE_ICONS[id] || STYLE_ICONS.candle}
      </button>
    `).join('');

    for (const btn of strip.querySelectorAll('[data-fav-style]')) {
      btn.addEventListener('click', () => {
        const id = btn.dataset.favStyle;
        const cell = getWorkspace()?.active;
        if (!cell) return;
        try {
          cell.setPriceStyle?.(id);
          onSelectStyle?.(id);
        } catch {}
        renderTopbarChips();
      });
    }
  };

  const decorateStyleMenu = (menuEl) => {
    if (!menuEl) return;
    const items = [...menuEl.querySelectorAll('[role="menuitem"], [role="menuitemradio"], .vela-menu-item')];
    const labels = items.map((el) => el.textContent?.trim().toLowerCase() || '');
    if (!(labels.includes('candles') && labels.includes('bars') && labels.includes('line'))) return;

    const favs = new Set(loadFavoriteStyles());
    for (const item of items) {
      const txt = item.textContent?.trim().toLowerCase() || '';
      const styleId = item.dataset.value || LABEL_TO_STYLE_ID[txt];
      if (!styleId || !STYLE_ICONS[styleId]) continue;

      const svgEl = item.querySelector('svg');
      if (svgEl && !capturedIcons.has(styleId)) {
        capturedIcons.set(styleId, svgEl.outerHTML);
      }

      let star = item.querySelector('.nc-style-fav-star');
      if (!star) {
        star = document.createElement('button');
        star.type = 'button';
        star.className = 'nc-style-fav-star';
        star.title = 'Add to favorites';
        star.setAttribute('aria-label', `Favorite ${STYLE_LABELS[styleId] || styleId}`);
        star.textContent = '★';
        star.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          e.stopPropagation();
        });
        star.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const curList = loadFavoriteStyles();
          const next = curList.includes(styleId)
            ? curList.filter((x) => x !== styleId)
            : [...curList, styleId];
          saveFavoriteStyles(next);
          star.classList.toggle('is-on', next.includes(styleId));
          renderTopbarChips();
        });
        item.appendChild(star);
      }
      star.classList.toggle('is-on', favs.has(styleId));
    }
  };

  const scan = () => {
    renderTopbarChips();
    for (const m of document.querySelectorAll('[data-slot~="dropdown-menu-content"], .vela-menu, [role="menu"]')) {
      decorateStyleMenu(m);
    }
  };

  let scanRaf = 0;
  const MENU_SELECTOR = '[data-slot~="dropdown-menu-content"], .vela-menu, [role="menu"]';
  const scheduleScan = (mutations) => {
    if (Array.isArray(mutations)) {
      let hasMenuChange = false;
      for (const m of mutations) {
        if (m.target instanceof Element && m.target.closest?.('[data-cell-id], .vela-sl, .nc-alert-layer')) {
          continue;
        }
        if (m.type === 'attributes') {
          if (m.target instanceof Element && (m.target.matches(MENU_SELECTOR) || m.target.classList.contains('vela-widget-style'))) {
            hasMenuChange = true;
            break;
          }
          continue;
        }
        for (const n of m.addedNodes) {
          if (n instanceof Element && n.tagName !== 'SPAN' && n.tagName !== 'CANVAS' && (n.matches(MENU_SELECTOR) || n.querySelector?.(MENU_SELECTOR))) {
            hasMenuChange = true;
            break;
          }
        }
        if (hasMenuChange) break;
      }
      if (!hasMenuChange) return;
    }
    if (!scanRaf) {
      scanRaf = window.requestAnimationFrame(() => {
        scanRaf = 0;
        scan();
      });
    }
  };

  const mo = new MutationObserver(scheduleScan);
  let menuWatchTimer = 0;

  const startMenuWatch = (durationMs = 1500) => {
    try {
      mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state', 'hidden'] });
    } catch {}
    if (menuWatchTimer) window.clearTimeout(menuWatchTimer);
    menuWatchTimer = window.setTimeout(() => {
      menuWatchTimer = 0;
      mo.disconnect();
    }, durationMs);
  };

  const onDocPointerDown = (e) => {
    if (e.target.closest('.vela-widget-style, [data-slot~="dropdown-menu-trigger"]')) {
      startMenuWatch(1500);
    }
  };

  const onDocClick = (e) => {
    if (e.target.closest('.vela-widget-style, [data-fav-style], [data-slot~="dropdown-menu-item"]')) {
      startMenuWatch(1500);
      window.setTimeout(scan, 40);
    }
  };
  document.addEventListener('pointerdown', onDocPointerDown, true);
  document.addEventListener('click', onDocClick, true);
  scan();

  return {
    refresh: renderTopbarChips,
    destroy: () => {
      if (scanRaf) window.cancelAnimationFrame(scanRaf);
      if (menuWatchTimer) window.clearTimeout(menuWatchTimer);
      mo.disconnect();
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('click', onDocClick, true);
    },
  };
}
