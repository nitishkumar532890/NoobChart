import {
  MARKET_CATEGORIES,
  MARKET_UNIVERSE,
  fetchLiveMarketQuotes,
  formatPrice,
  formatSignedPct,
  renderSparklineSvg,
} from './market-data-home.js';
import { syncNavAuthState } from './auth-ui.js';

const THEME_KEY = 'noobchart_theme_v1';

document.querySelector('[data-theme-toggle]')?.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  const next = cur === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem(THEME_KEY, next); } catch {}
});

syncNavAuthState();

const tabsRoot = document.querySelector('[data-mk-tabs]');
const tbody = document.querySelector('[data-mk-tbody]');
const searchInput = document.querySelector('[data-mk-search]');

let activeCat = 'all';
let query = '';

const allTabs = [{ id: 'all', label: 'All Markets' }, ...MARKET_CATEGORIES];

function renderTabs() {
  if (!tabsRoot) return;
  tabsRoot.innerHTML = allTabs
    .map((c) => `<button type="button" role="tab" class="nc-market-tab ${c.id === activeCat ? 'is-active' : ''}" data-cat="${c.id}" aria-selected="${c.id === activeCat}">${c.label}</button>`)
    .join('');

  tabsRoot.querySelectorAll('[data-cat]').forEach((b) => {
    b.addEventListener('click', () => {
      activeCat = b.getAttribute('data-cat');
      renderTabs();
      renderRows();
    });
  });
}

function renderRows() {
  if (!tbody) return;
  const rows = [];
  for (const cat of MARKET_CATEGORIES) {
    if (activeCat !== 'all' && activeCat !== cat.id) continue;
    for (const item of MARKET_UNIVERSE[cat.id] || []) {
      const hay = `${item.symbol} ${item.name} ${cat.label}`.toLowerCase();
      if (query && !hay.includes(query)) continue;
      rows.push({ ...item, catLabel: cat.label });
    }
  }

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--text-secondary);padding:28px;">No instruments match "${query.replace(/[<>"&]/g, '')}".</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map((item) => {
      const up = item.changePct >= 0;
      const badge = item.isLive
        ? `<span class="nc-badge nc-badge--live">Live Feed</span>`
        : `<span class="nc-badge nc-badge--demo">Benchmark</span>`;
      const targetSym = item.chartSymbol || item.symbol;
      return `
        <tr>
          <td>
            <div class="nc-mk-sym">
              <strong>${item.symbol}</strong>
              <span>${item.name}</span>
            </div>
          </td>
          <td><span class="nc-badge">${item.catLabel}</span></td>
          <td class="tabular">${formatPrice(item.price, item.decimals)}</td>
          <td class="tabular ${up ? 'is-up' : 'is-down'}">${formatSignedPct(item.changePct)}</td>
          <td class="tabular nc-hide-sm">${formatPrice(item.low24h, item.decimals)} – ${formatPrice(item.high24h, item.decimals)}</td>
          <td class="nc-hide-xs">${renderSparklineSvg(item.spark, up)}</td>
          <td>${badge}</td>
          <td><a href="/chart?symbol=${encodeURIComponent(targetSym)}" class="nc-btn nc-btn-ghost nc-btn-sm">Chart ↗</a></td>
        </tr>
      `;
    })
    .join('');
}

searchInput?.addEventListener('input', (e) => {
  query = e.target.value.trim().toLowerCase();
  renderRows();
});

renderTabs();
renderRows();
fetchLiveMarketQuotes().then(renderRows);
