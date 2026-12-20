/* ==========================================================================
   NoobChart Homepage Controller
   ========================================================================== */

import {
  MARKET_CATEGORIES,
  MARKET_UNIVERSE,
  InteractiveChartShowcase,
  fetchLiveMarketQuotes,
  formatPrice,
  formatSignedPct,
  renderSparklineSvg,
} from './market-data-home.js';
import { apiUrl } from './chart/feed-origin.js';

const THEME_KEY = 'noobchart_theme_v1';
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function initRevealObservers() {
  const revealEls = document.querySelectorAll('[data-reveal]');
  if (REDUCED_MOTION || !('IntersectionObserver' in window)) {
    revealEls.forEach((el) => el.classList.add('is-visible'));
    return;
  }

  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.08, rootMargin: '0px 0px -32px 0px' }
  );
  revealEls.forEach((el) => io.observe(el));
}

function initThemeToggle() {
  const btn = document.querySelector('[data-theme-toggle]');
  btn?.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    const next = current === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {}
  });
}

function initNavigation() {
  const nav = document.querySelector('[data-nav]');
  const ddWrap = document.querySelector('[data-nav-dd]');
  const ddTrigger = document.querySelector('[data-dd-trigger]');
  const ddMenu = document.getElementById('nc-platform-menu');
  const mobileBtn = document.querySelector('[data-mobile-toggle]');
  const mobileDrawer = document.querySelector('[data-mobile-drawer]');

  const onScroll = () => {
    const scrolled = window.scrollY > 12;
    nav?.classList.toggle('is-scrolled', scrolled);
  };
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  const setDdOpen = (open) => {
    if (!ddTrigger || !ddMenu) return;
    ddTrigger.setAttribute('aria-expanded', String(open));
    ddMenu.hidden = !open;
  };

  ddTrigger?.addEventListener('click', () => {
    const open = ddTrigger.getAttribute('aria-expanded') === 'true';
    setDdOpen(!open);
  });

  ddTrigger?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setDdOpen(true);
      ddMenu?.querySelector('a')?.focus();
    }
  });

  ddMenu?.addEventListener('click', (e) => {
    if (e.target.closest('a')) setDdOpen(false);
  });

  document.addEventListener('click', (e) => {
    if (ddWrap && !ddWrap.contains(e.target)) setDdOpen(false);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (ddTrigger?.getAttribute('aria-expanded') === 'true') {
        setDdOpen(false);
        ddTrigger.focus();
      }
      if (mobileDrawer && !mobileDrawer.hidden) {
        mobileDrawer.hidden = true;
        mobileBtn?.setAttribute('aria-expanded', 'false');
      }
    }
  });

  document.querySelectorAll('[data-open-cmdk]').forEach((btn) => {
    btn.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('noobchart:open-cmdk'));
    });
  });

  mobileBtn?.addEventListener('click', () => {
    if (!mobileDrawer) return;
    const nextOpen = mobileDrawer.hidden;
    mobileDrawer.hidden = !nextOpen;
    mobileBtn.setAttribute('aria-expanded', String(nextOpen));
  });

  document.querySelectorAll('[data-drawer-close]').forEach((el) => {
    el.addEventListener('click', () => {
      if (mobileDrawer) mobileDrawer.hidden = true;
      mobileBtn?.setAttribute('aria-expanded', 'false');
    });
  });
}

function initHeroScrollTilt() {
  const frame = document.querySelector('.nc-bq-terminal-frame');
  if (!frame) return;
  const update = () => {
    const p = Math.min(1, Math.max(0, (window.scrollY || 0) / 240));
    frame.style.setProperty('--hero-p', p.toFixed(3));
  };
  update();
  window.addEventListener('scroll', update, { passive: true });
}

function initHeroTerminalViews(showcaseInstance) {
  const buttons = document.querySelectorAll('[data-hero-view]');
  const interactivePane = document.querySelector('[data-hero-pane="interactive"]');
  const snapshotPane = document.querySelector('[data-hero-pane="snapshot"]');
  if (buttons.length && interactivePane && snapshotPane) {
    const setView = (mode) => {
      const isSnap = mode === 'snapshot';
      interactivePane.hidden = isSnap;
      snapshotPane.hidden = !isSnap;
      buttons.forEach((btn) => {
        const active = btn.getAttribute('data-hero-view') === mode;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      if (!isSnap && showcaseInstance) {
        requestAnimationFrame(() => showcaseInstance.resize());
      }
    };

    buttons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-hero-view');
        if (mode) setView(mode);
      });
    });
  }

  // 5-Screenshot BackQuant Gallery Crossfade + Dots
  const stage = document.querySelector('[data-hero-gallery]');
  if (!stage) return;
  const slides = Array.from(stage.querySelectorAll('.nc-bq-gallery-slide'));
  const dots = Array.from(stage.querySelectorAll('[data-gallery-dot]'));
  const prevBtn = stage.querySelector('[data-gallery-prev]');
  const nextBtn = stage.querySelector('[data-gallery-next]');
  if (!slides.length) return;

  let activeIdx = 0;
  let paused = false;

  const showSlide = (idx) => {
    activeIdx = ((idx % slides.length) + slides.length) % slides.length;
    slides.forEach((el, i) => el.classList.toggle('is-active', i === activeIdx));
    dots.forEach((el, i) => {
      el.classList.toggle('is-active', i === activeIdx);
      el.setAttribute('aria-selected', String(i === activeIdx));
    });
  };

  prevBtn?.addEventListener('click', () => showSlide(activeIdx - 1));
  nextBtn?.addEventListener('click', () => showSlide(activeIdx + 1));
  dots.forEach((dot, i) => dot.addEventListener('click', () => showSlide(i)));
  stage.addEventListener('mouseenter', () => { paused = true; });
  stage.addEventListener('mouseleave', () => { paused = false; });

  window.setInterval(() => {
    if (!paused && !document.hidden && !snapshotPane?.hidden) {
      showSlide(activeIdx + 1);
    }
  }, 4200);
}

function initShowcase(showcaseInstance) {
  const wlRoot = document.querySelector('[data-sc-watchlist]');
  if (!wlRoot) return () => {};

  const symbols = ['BTCUSDT', 'ETHUSDT', 'EURUSD', 'PAXGUSDT'];
  const allItems = Object.values(MARKET_UNIVERSE).flat();
  const findItem = (sym) => allItems.find((i) => i.symbol === sym);

  const renderWatchlist = () => {
    wlRoot.innerHTML = symbols
      .map((sym) => {
        const item = findItem(sym);
        if (!item) return '';
        const up = item.changePct >= 0;
        const active = showcaseInstance.symbol === sym ? 'is-active' : '';
        return `
          <button type="button" class="nc-sc-wl-row ${active}" data-wl-sym="${item.symbol}">
            <div>
              <span class="nc-sc-wl-sym">${item.symbol}</span>
              <span class="nc-sc-wl-sub">${item.symbol === 'EURUSD' ? 'FX Benchmark' : item.symbol === 'PAXGUSDT' ? 'Precious Metal' : 'Digital Asset'}</span>
            </div>
            <div class="nc-sc-wl-right">
              <span class="tabular">${formatPrice(item.price, item.decimals)}</span>
              <span class="nc-sc-wl-chg ${up ? 'is-up' : 'is-down'}">${formatSignedPct(item.changePct)}</span>
            </div>
          </button>
        `;
      })
      .join('');

    wlRoot.querySelectorAll('[data-wl-sym]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sym = btn.getAttribute('data-wl-sym');
        if (sym) {
          showcaseInstance.loadSymbol(sym, showcaseInstance.tf);
          renderWatchlist();
        }
      });
    });
  };

  renderWatchlist();
  document.querySelectorAll('[data-sc-symbol]').forEach((b) => {
    b.addEventListener('click', renderWatchlist);
  });

  return renderWatchlist;
}

function initMarketsSection() {
  const tabsRoot = document.querySelector('[data-market-tabs]');
  const tbody = document.querySelector('[data-market-tbody]');
  if (!tabsRoot || !tbody) return () => {};

  let activeCat = 'crypto';

  const renderTabs = () => {
    tabsRoot.innerHTML = MARKET_CATEGORIES.map((cat) => {
      const active = cat.id === activeCat;
      return `<button type="button" role="tab" class="nc-market-tab ${active ? 'is-active' : ''}" data-cat="${cat.id}" aria-selected="${active}">${cat.label}</button>`;
    }).join('');

    tabsRoot.querySelectorAll('[data-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeCat = btn.getAttribute('data-cat');
        renderTabs();
        renderRows();
      });
    });
  };

  const renderRows = () => {
    const items = MARKET_UNIVERSE[activeCat] || [];
    tbody.innerHTML = items
      .map((item) => {
        const up = item.changePct >= 0;
        const feedLabel = item.isLive ? 'Live Feed' : 'Benchmark';
        const badgeCls = item.isLive ? 'nc-badge nc-badge--live' : 'nc-badge nc-badge--demo';
        const feedBadge = `<span class="${badgeCls}">${feedLabel}</span>`;
        const inlineFeedBadge = `<span class="${badgeCls} nc-mk-inline-feed">${feedLabel}</span>`;
        const targetSym = item.chartSymbol || item.symbol;
        return `
          <tr>
            <td>
              <div class="nc-mk-sym">
                <strong>${item.symbol}</strong>
                <span>${item.name}</span>
                ${inlineFeedBadge}
              </div>
            </td>
            <td class="tabular">${formatPrice(item.price, item.decimals)}</td>
            <td class="tabular ${up ? 'is-up' : 'is-down'}">${formatSignedPct(item.changePct)}</td>
            <td class="tabular nc-hide-sm">${formatPrice(item.low24h, item.decimals)} to ${formatPrice(item.high24h, item.decimals)}</td>
            <td class="nc-hide-xs">${renderSparklineSvg(item.spark, up)}</td>
            <td class="nc-hide-feed-col">${feedBadge}</td>
            <td><a href="/chart?symbol=${encodeURIComponent(targetSym)}" class="nc-btn nc-btn-ghost nc-btn-sm" aria-label="Open ${item.symbol} chart"><span class="nc-hide-open-txt">Open </span>↗</a></td>
          </tr>
        `;
      })
      .join('');
  };

  renderTabs();
  renderRows();
  return renderRows;
}

function initLegalModals() {
  const modal = document.querySelector('[data-legal-modal]');
  const titleEl = document.querySelector('[data-legal-title]');
  const bodyEl = document.querySelector('[data-legal-body]');
  const closeBtn = document.querySelector('[data-legal-close]');

  const copy = {
    privacy: {
      title: 'Privacy Policy',
      html: `<p><strong>Effective Date:</strong> December 2026</p>
        <p><strong>1. Local-First Workspace:</strong> NoobChart stores chart drawings, drawing templates, indicator presets, candle colors, watchlists, and multi-pane layout configurations locally inside your browser storage by default. You can use the terminal and Bar Replay with zero registration.</p>
        <p><strong>2. Optional Account &amp; Workspace Sync:</strong> When you voluntarily sign in with Google or email/password, NoobChart stores your account identifier, display name, profile avatar, and encrypted workspace preference snapshots strictly so your saved chart settings, templates, drawings, and watchlists stay synchronized across devices.</p>
        <p><strong>3. Zero Ad Trackers or Data Selling:</strong> NoobChart never sells user data, embeds third-party ad networks, or shares analytical activity with data brokers. To request workspace export or permanent account deletion, write to <code>support@noobchart.com</code>.</p>`,
    },
    terms: {
      title: 'Terms of Service',
      html: `<p><strong>Effective Date:</strong> December 2026</p>
        <p><strong>1. Scope of Platform:</strong> NoobChart provides technical charting, multi-timeframe OHLCV aggregation, historical Bar Replay, price alerting, and client-side Pine scripting strictly as analytical software without brokerage custody, order routing, or financial execution.</p>
        <p><strong>2. Accuracy &amp; User Discretion:</strong> Live ticks, historical candles, indicator calculations, and replay simulations are supplied on an "as-is" basis for informational and educational workflows. You remain solely responsible for verifying quotes against your execution venue before making market decisions.</p>
        <p><strong>3. Responsible Usage:</strong> Automated scraping, abusive burst polling, or credential sharing that degrades terminal responsiveness for other traders may be rate-limited or suspended.</p>`,
    },
    risk: {
      title: 'Risk Disclaimer',
      html: `<p><strong>High Risk Warning:</strong> Trading foreign exchange (FX), spot precious metals, global equity indices, stocks, futures, and digital assets carries substantial risk of financial loss and may not be suitable for every individual.</p>
        <p><strong>No Financial Advice:</strong> No content displayed within NoobChart — including real-time price strips, historical Bar Replay sessions, technical indicators, custom scripts, or drawing templates — constitutes investment, financial, trading, legal, or tax advice. Past performance in historical replay or backtesting never guarantees future market outcomes.</p>`,
    },
    data: {
      title: 'Platform & Data Architecture',
      html: `<p><strong>Unified Multi-Venue Feeds:</strong> NoobChart aggregates global Forex, Commodities, Indices, Indian NSE equities/indices, and 24/7 digital asset feeds into a WebGL2 hardware-accelerated charting engine supporting arbitrary sub-minute and custom minute/hour/month timeframes.</p>
        <p><strong>Edge Caching &amp; Zero-Custody Design:</strong> Frequently requested symbols and timeframes are cached in high-speed server memory with automatic live tick continuity, while all chart state synchronization remains strictly under your account control.</p>`,
    },
  };

  const close = () => {
    if (modal) modal.hidden = true;
    document.body.style.overflow = '';
  };

  document.querySelectorAll('[data-legal-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const entry = copy[btn.getAttribute('data-legal-open')];
      if (!entry || !modal) return;
      titleEl.textContent = entry.title;
      bodyEl.innerHTML = entry.html;
      modal.hidden = false;
      document.body.style.overflow = 'hidden';
    });
  });

  closeBtn?.addEventListener('click', close);
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal && !modal.hidden) close();
  });
}

async function refreshTopPriceStrip() {
  const host = document.querySelector('[data-strip-marquee]');
  if (!host) return;

  const items = [
    { symbol: 'XAUUSD', decimals: 2, price: null, chg: null },
    { symbol: 'EURUSD', decimals: 5, price: null, chg: null },
    { symbol: 'GBPUSD', decimals: 5, price: null, chg: null },
    { symbol: 'USDJPY', decimals: 3, price: null, chg: null },
    { symbol: 'NAS100', decimals: 2, price: null, chg: null },
    { symbol: 'BANKNIFTY', decimals: 2, price: null, chg: null },
    { symbol: 'BTCUSDT', decimals: 2, price: null, chg: null },
    { symbol: 'ETHUSDT', decimals: 2, price: null, chg: null },
  ];

  // Seed from fetched live crypto / FX universe first
  const all = Object.values(MARKET_UNIVERSE).flat();
  for (const it of items) {
    const match = all.find((r) => r.symbol === it.symbol);
    if (match) {
      it.price = match.price;
      it.chg = match.changePct;
    }
  }

  // Enrich with cluster quotes when available (non-blocking)
  try {
    const [fxRes, inRes] = await Promise.allSettled([
      fetch(apiUrl('/api/ctrader/quotes?broker=pepperstone&symbols=XAUUSD,EURUSD,GBPUSD,USDJPY,NAS100'), { signal: AbortSignal.timeout(4500) }).then((r) => (r.ok ? r.json() : null)),
      fetch(apiUrl('/api/india/quotes?symbols=BANKNIFTY'), { signal: AbortSignal.timeout(4500) }).then((r) => (r.ok ? r.json() : null)),
    ]);
    const fxQuotes = fxRes.status === 'fulfilled' && Array.isArray(fxRes.value?.quotes) ? fxRes.value.quotes : [];
    const inQuotes = inRes.status === 'fulfilled' && Array.isArray(inRes.value?.quotes) ? inRes.value.quotes : [];
    for (const q of [...fxQuotes, ...inQuotes]) {
      const sym = String(q.symbol || q.ticker || '').toUpperCase();
      const target = items.find((i) => i.symbol === sym);
      if (target && Number.isFinite(Number(q.price))) {
        target.price = Number(q.price);
        if (Number.isFinite(Number(q.changePct))) target.chg = Number(q.changePct);
      }
    }
  } catch {}

  const renderHalf = (hidden) =>
    `<div class="nc-bq-strip-inner"${hidden ? ' aria-hidden="true"' : ''}>` +
    items
      .filter((it) => it.price != null)
      .map((it) => {
        const up = (it.chg ?? 0) >= 0;
        const chgTxt = it.chg != null ? ` <span class="nc-bq-strip-chg ${up ? 'is-up' : 'is-down'}">${formatSignedPct(it.chg)}</span>` : '';
        return `<div class="nc-bq-strip-item"><span class="nc-live-dot" aria-hidden="true"></span><span class="nc-bq-strip-sym">${it.symbol}</span><span>${formatPrice(it.price, it.decimals)}</span>${chgTxt}</div>`;
      })
      .join('') +
    '</div>';

  host.innerHTML = renderHalf(false) + renderHalf(true);
}

document.addEventListener('DOMContentLoaded', () => {
  initHeroScrollTilt();
  initRevealObservers();
  initThemeToggle();
  initNavigation();
  initLegalModals();

  const showcaseRoot = document.querySelector('[data-showcase-root]');
  const showcase = showcaseRoot ? new InteractiveChartShowcase(showcaseRoot) : null;
  initHeroTerminalViews(showcase);
  const refreshWatchlist = showcase ? initShowcase(showcase) : () => {};
  const refreshMarkets = initMarketsSection();

  void refreshTopPriceStrip();
  fetchLiveMarketQuotes().then(() => {
    showcase?.renderMeta();
    refreshWatchlist();
    refreshMarkets();
    void refreshTopPriceStrip();
  });
  window.setInterval(() => {
    if (!document.hidden) void refreshTopPriceStrip();
  }, 15_000);
});
