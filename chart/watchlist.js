import { showToast } from './toast.js';
import { apiUrl } from './feed-origin.js';
import { cloudSync } from './supabase-sync.js';
import { getSharedProviderSymbols } from './providers.js';
import { flushWorkspaceCloudNow, scopedStorage as localStorage } from '../workspace-cloud.mjs';

const STORAGE_KEY = 'chart_watchlist_custom_v1';
const CATALOG_CACHE_KEY = 'nc_catalog_csv_v1';
const CATALOG_CACHE_TTL_MS = 20 * 60 * 1000;

function readCatalogCache() {
  try {
    const raw = window.localStorage.getItem(CATALOG_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.rows) || Date.now() - (parsed.ts || 0) > CATALOG_CACHE_TTL_MS) {
      return [];
    }
    return parsed.rows.map(([symbol, name, tag, feed, type]) => ({
      symbol,
      name,
      tag,
      feed,
      type,
      lastClose: null,
    }));
  } catch {
    return [];
  }
}

function writeCatalogCache(items) {
  try {
    if (!Array.isArray(items) || !items.length) return;
    const rows = items.slice(0, 1200).map((it) => [it.symbol, it.name, it.tag, it.feed, it.type || 'crypto']);
    window.localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify({ ts: Date.now(), rows }));
  } catch {}
}

export const SYMBOL_CATALOG = [
  { symbol: 'BINANCE:BTCUSDT', name: 'Bitcoin / TetherUS', tag: 'SPOT', feed: 'binance' },
  { symbol: 'BINANCE:ETHUSDT', name: 'Ethereum / TetherUS', tag: 'SPOT', feed: 'binance' },
  { symbol: 'KRAKEN:PAXGUSD', name: 'Gold (PAXG) / US Dollar', tag: 'GOLD', feed: 'kraken' },
  { symbol: 'BINANCE:PAXGUSDT', name: 'Gold (PAXG) / TetherUS', tag: 'GOLD', feed: 'binance' },
  { symbol: 'BINANCE:SOLUSDT', name: 'Solana / TetherUS', tag: 'SPOT', feed: 'binance' },
  { symbol: 'BINANCE:XRPUSDT', name: 'XRP / TetherUS', tag: 'SPOT', feed: 'binance' },
  { symbol: 'BINANCE:DOGEUSDT', name: 'Dogecoin / TetherUS', tag: 'SPOT', feed: 'binance' },
  { symbol: 'BINANCE:BNBUSDT', name: 'BNB / TetherUS', tag: 'SPOT', feed: 'binance' },
  { symbol: 'BINANCE:SUIUSDT', name: 'Sui / TetherUS', tag: 'SPOT', feed: 'binance' },
  { symbol: 'COINBASE:BTC-USD', name: 'Bitcoin / US Dollar', tag: 'CB', feed: 'coinbase' },
  { symbol: 'COINBASE:ETH-USD', name: 'Ethereum / US Dollar', tag: 'CB', feed: 'coinbase' },
  { symbol: 'COINBASE:SOL-USD', name: 'Solana / US Dollar', tag: 'CB', feed: 'coinbase' },
  { symbol: 'KRAKEN:BTCUSD', name: 'Bitcoin / US Dollar (Kraken)', tag: 'KRK', feed: 'kraken' },
  { symbol: 'KRAKEN:ETHUSD', name: 'Ethereum / US Dollar (Kraken)', tag: 'KRK', feed: 'kraken' },
  { symbol: 'KRAKEN:EURUSD', name: 'Euro / US Dollar', tag: 'FX', feed: 'kraken' },
  { symbol: 'KRAKEN:GBPUSD', name: 'British Pound / USD', tag: 'FX', feed: 'kraken' },
  { symbol: 'KRAKEN:USDJPY', name: 'US Dollar / Japanese Yen', tag: 'FX', feed: 'kraken' },
  { symbol: 'KRAKEN:AUDUSD', name: 'Australian Dollar / USD', tag: 'FX', feed: 'kraken' },
  { symbol: 'HYPERLIQUID:BTC', name: 'BTC Perpetual (Hyperliquid)', tag: 'PERP', feed: 'hyperliquid' },
  { symbol: 'HYPERLIQUID:ETH', name: 'ETH Perpetual (Hyperliquid)', tag: 'PERP', feed: 'hyperliquid' },
  { symbol: 'HYPERLIQUID:SOL', name: 'SOL Perpetual (Hyperliquid)', tag: 'PERP', feed: 'hyperliquid' },
  { symbol: 'PEPPERSTONE:XAUUSD', name: 'Gold / US Dollar (Pepperstone)', tag: 'PEPP', feed: 'pepperstone' },
  { symbol: 'PEPPERSTONE:EURUSD', name: 'EUR / USD (Pepperstone)', tag: 'PEPP', feed: 'pepperstone' },
  { symbol: 'PEPPERSTONE:GBPUSD', name: 'GBP / USD (Pepperstone)', tag: 'PEPP', feed: 'pepperstone' },
  { symbol: 'PEPPERSTONE:USDJPY', name: 'USD / JPY (Pepperstone)', tag: 'PEPP', feed: 'pepperstone' },
  { symbol: 'PEPPERSTONE:GBPJPY', name: 'GBP / JPY (Pepperstone)', tag: 'PEPP', feed: 'pepperstone' },
  { symbol: 'PEPPERSTONE:NAS100', name: 'US Tech 100 (Pepperstone)', tag: 'PEPP', feed: 'pepperstone' },
  { symbol: 'PEPPERSTONE:US500', name: 'US 500 (Pepperstone)', tag: 'PEPP', feed: 'pepperstone' },
  { symbol: 'PEPPERSTONE:BTCUSD', name: 'BTC / USD (Pepperstone)', tag: 'PEPP', feed: 'pepperstone' },
  { symbol: 'ICMARKETS:XAUUSD', name: 'Gold / US Dollar (IC Markets)', tag: 'ICM', feed: 'icmarkets' },
  { symbol: 'ICMARKETS:EURUSD', name: 'EUR / USD (IC Markets)', tag: 'ICM', feed: 'icmarkets' },
  { symbol: 'ICMARKETS:GBPUSD', name: 'GBP / USD (IC Markets)', tag: 'ICM', feed: 'icmarkets' },
  { symbol: 'ICMARKETS:USDJPY', name: 'USD / JPY (IC Markets)', tag: 'ICM', feed: 'icmarkets' },
  { symbol: 'ICMARKETS:GBPJPY', name: 'GBP / JPY (IC Markets)', tag: 'ICM', feed: 'icmarkets' },
  { symbol: 'ICMARKETS:USTEC', name: 'US Tech 100 (IC Markets)', tag: 'ICM', feed: 'icmarkets' },
  { symbol: 'ICMARKETS:BTCUSD', name: 'BTC / USD (IC Markets)', tag: 'ICM', feed: 'icmarkets' },
  { symbol: 'BLACKBULL:XAUUSD', name: 'Gold / US Dollar (BlackBull)', tag: 'BBL', feed: 'blackbull' },
  { symbol: 'BLACKBULL:EURUSD', name: 'EUR / USD (BlackBull)', tag: 'BBL', feed: 'blackbull' },
  { symbol: 'BLACKBULL:GBPUSD', name: 'GBP / USD (BlackBull)', tag: 'BBL', feed: 'blackbull' },
  { symbol: 'BLACKBULL:USDJPY', name: 'USD / JPY (BlackBull)', tag: 'BBL', feed: 'blackbull' },
  { symbol: 'BLACKBULL:GBPJPY', name: 'GBP / JPY (BlackBull)', tag: 'BBL', feed: 'blackbull' },
  { symbol: 'BLACKBULL:US500', name: 'US 500 (BlackBull)', tag: 'BBL', feed: 'blackbull' },
  { symbol: 'BLACKBULL:BTCUSD', name: 'BTC / USD (BlackBull)', tag: 'BBL', feed: 'blackbull' },
  { symbol: 'INDIA:BANKNIFTY', name: 'Nifty Bank Index (NSE)', tag: 'NSE', feed: 'india' },
  { symbol: 'INDIA:NIFTY50', name: 'Nifty 50 Index (NSE)', tag: 'NSE', feed: 'india' },
  { symbol: 'INDIA:RELIANCE', name: 'Reliance Industries (NSE)', tag: 'NSE', feed: 'india' },
  { symbol: 'INDIA:TCS', name: 'Tata Consultancy Services (NSE)', tag: 'NSE', feed: 'india' },
  { symbol: 'INDIA:HDFCBANK', name: 'HDFC Bank Ltd (NSE)', tag: 'NSE', feed: 'india' },
  { symbol: 'INDIA:ICICIBANK', name: 'ICICI Bank Ltd (NSE)', tag: 'NSE', feed: 'india' },
  { symbol: 'INDIA:SBIN', name: 'State Bank of India (NSE)', tag: 'NSE', feed: 'india' },
  { symbol: 'INDIA:INFY', name: 'Infosys Ltd (NSE)', tag: 'NSE', feed: 'india' },
  { symbol: 'hyperliquid:xyz:GOLD', name: 'Gold Perpetual (XYZ)', tag: 'GOLD', feed: 'hyperliquid' },
  { symbol: 'hyperliquid:xyz:SILVER', name: 'Silver Perpetual (XYZ)', tag: 'METAL', feed: 'hyperliquid' },
  { symbol: 'hyperliquid:xyz:TSLA', name: 'Tesla Perpetual (XYZ)', tag: 'EQ', feed: 'hyperliquid' },
  { symbol: 'hyperliquid:xyz:NVDA', name: 'Nvidia Perpetual (XYZ)', tag: 'EQ', feed: 'hyperliquid' },
  { symbol: 'hyperliquid:xyz:AAPL', name: 'Apple Perpetual (XYZ)', tag: 'EQ', feed: 'hyperliquid' },
];

const DEFAULT_CORE_ITEMS = [
  { symbol: 'PEPPERSTONE:XAUUSD', flag: 'none' },
  { symbol: 'PEPPERSTONE:EURUSD', flag: 'none' },
  { symbol: 'PEPPERSTONE:GBPUSD', flag: 'none' },
  { symbol: 'PEPPERSTONE:NAS100', flag: 'none' },
  { symbol: 'BINANCE:BTCUSDT', flag: 'none' },
  { symbol: 'BINANCE:ETHUSDT', flag: 'none' },
  { symbol: 'INDIA:BANKNIFTY', flag: 'none' },
];

function createDefaultSections() {
  return [
    {
      id: 'watchlist',
      title: 'Watchlist',
      collapsed: false,
      items: DEFAULT_CORE_ITEMS.map((item) => ({ ...item })),
    },
  ];
}

export function createDefaultWatchlistState() {
  return {
    version: 3,
    sortBy: 'custom',
    activeFlagFilter: 'all',
    sections: createDefaultSections(),
  };
}

export function normalizeSymbolInput(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (clean.includes(':')) {
    const parts = clean.split(':');
    const prefix = parts[0].toLowerCase() === 'hyperliquid' ? 'hyperliquid' : parts[0].toUpperCase();
    return `${prefix}:${parts.slice(1).join(':')}`;
  }
  const upper = clean.toUpperCase();
  if (/^(BANKNIFTY|NIFTY50|NIFTY|FINNIFTY|SENSEX|INDIAVIX|RELIANCE|TCS|HDFCBANK|ICICIBANK|SBIN|INFY|BHARTIARTL|ITC|LT|KOTAKBANK|AXISBANK|BAJFINANCE|MARUTI|SUNPHARMA|TITAN|TATASTEEL|HINDUNILVR|ADANIENT|WIPRO|NTPC|POWERGRID|ASIANPAINT|HAL|BEL|TRENT)$/.test(upper)) {
    return `INDIA:${upper === 'NIFTY' ? 'NIFTY50' : upper}`;
  }
  if (/^(XAUUSD|XAGUSD|XTIUSD|XBRUSD|USOIL|UKOIL|NAS100|USTEC|US500|US30|GER40|UK100|GBPJPY|EURJPY|EURAUD|EURGBP|AUDJPY|CADJPY|CHFJPY|NZDUSD|USDCAD|USDCHF)$/.test(upper)) {
    return `PEPPERSTONE:${upper}`;
  }
  if (upper === 'GOLD') return 'PEPPERSTONE:XAUUSD';
  if (/^(EURUSD|GBPUSD|USDJPY|AUDUSD|BTCUSD|ETHUSD)$/.test(upper)) return `PEPPERSTONE:${upper}`;
  if (upper === 'PAXGUSD') return 'KRAKEN:PAXGUSD';
  if (upper.includes('-')) return `COINBASE:${upper}`;
  return `BINANCE:${upper}`;
}

export function findMeta(symbol) {
  const key = String(symbol || '').toUpperCase();
  const match = SYMBOL_CATALOG.find((it) => it.symbol.toUpperCase() === key);
  if (match) return match;
  const [prefix, ...rest] = String(symbol || '').split(':');
  const feed = prefix ? prefix.toLowerCase() : 'binance';
  const tagMap = {
    binance: 'SPOT',
    coinbase: 'CB',
    kraken: prefix?.toUpperCase() === 'KRAKEN' && rest[0]?.includes('PAXG') ? 'GOLD' : 'FX',
    hyperliquid: 'PERP',
    pepperstone: 'PEPP',
    icmarkets: 'ICM',
    blackbull: 'BBL',
    india: 'NSE',
  };
  return {
    symbol,
    name: `${rest.join(':') || symbol} · ${prefix || 'Market'}`,
    tag: tagMap[feed] || prefix?.toUpperCase() || 'MKT',
    feed,
  };
}

function isRetiredFeedSymbol(symbol) {
  return /^(EXNESS|OANDA|SAMPLE):/i.test(String(symbol || '').trim());
}

function backfillCoreWatchlistSections(sections) {
  return sections.length ? sections : createDefaultSections();
}

function sanitizeState(raw) {
  if (Array.isArray(raw)) {
    const seen = new Set();
    const migrated = [];
    for (const sym of raw) {
      if (typeof sym !== 'string' || !sym.trim()) continue;
      const norm = normalizeSymbolInput(sym);
      if (isRetiredFeedSymbol(norm)) continue;
      const upper = norm.toUpperCase();
      if (!seen.has(upper)) {
        seen.add(upper);
        migrated.push({ symbol: norm, flag: 'none' });
      }
    }
    const baseSections = createDefaultSections();
    if (migrated.length) {
      baseSections.unshift({ id: 'custom', title: 'Watchlist', collapsed: false, items: migrated });
    }
    return {
      version: 3,
      sortBy: 'custom',
      activeFlagFilter: 'all',
      sections: baseSections,
    };
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.sections)) {
    return createDefaultWatchlistState();
  }
  const sections = raw.sections
    .filter((s) => s && typeof s === 'object' && typeof s.id === 'string')
    .map((s) => ({
      id: s.id,
      title: String(s.title || 'Section').trim() || 'Section',
      collapsed: Boolean(s.collapsed),
      items: Array.isArray(s.items)
        ? s.items
            .filter((it) => it && typeof it.symbol === 'string' && it.symbol.trim())
            .map((it) => {
              const norm = normalizeSymbolInput(it.symbol);
              return {
                symbol: norm === 'ICMARKETS:NAS100' ? 'ICMARKETS:USTEC' : norm,
                flag: ['red', 'blue', 'green', 'orange', 'purple'].includes(it.flag) ? it.flag : 'none',
              };
            })
            .filter((it) => !isRetiredFeedSymbol(it.symbol))
        : [],
    }));
  const totalItems = sections.reduce((sum, s) => sum + s.items.length, 0);
  if (sections.length === 0 || (totalItems === 0 && (raw.version || 0) < 3)) {
    return createDefaultWatchlistState();
  }
  if ((raw.version || 0) < 3) {
    const existingIds = new Set(sections.map((s) => s.id));
    const defaults = createDefaultSections();
    const merged = [...defaults];
    const defaultSymbols = new Set(defaults.flatMap((sec) => sec.items.map((it) => it.symbol.toUpperCase())));
    const extras = [];
    for (const sec of sections) {
      if (!['watchlist', 'pepperstone', 'icmarkets', 'blackbull', 'india', 'crypto'].includes(sec.id) && !existingIds.has('custom_' + sec.id)) {
        merged.push(sec);
      } else {
        for (const it of sec.items) {
          if (!defaultSymbols.has(it.symbol.toUpperCase())) extras.push(it);
        }
      }
    }
    if (extras.length) {
      merged.unshift({ id: 'custom', title: 'Custom Watchlist', collapsed: false, items: extras });
    }
    return {
      version: 3,
      sortBy: raw.sortBy || 'custom',
      activeFlagFilter: raw.activeFlagFilter || 'all',
      sections: merged,
    };
  }
  return {
    version: 3,
    sortBy: typeof raw.sortBy === 'string' ? raw.sortBy : 'custom',
    activeFlagFilter: typeof raw.activeFlagFilter === 'string' ? raw.activeFlagFilter : 'all',
    sections: backfillCoreWatchlistSections(sections),
  };
}

function loadWatchlistState() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    return sanitizeState(raw);
  } catch {
    return createDefaultWatchlistState();
  }
}

function saveWatchlistState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    void flushWorkspaceCloudNow();
    cloudSync.scheduleSync('prefs', () => cloudSync.pushWorkspacePrefs(), 350);
  } catch {}
}

export function formatWatchPrice(n) {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1000) return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n >= 10) return n.toFixed(2);
  if (n >= 1) return n.toFixed(4);
  return n.toFixed(5);
}

export class WatchlistController {
  constructor({ onSelectSymbol, onOpenSymbolInfo, onStartReplay, onAddAlert }) {
    this.onSelectSymbol = onSelectSymbol;
    this.onOpenSymbolInfo = onOpenSymbolInfo;
    this.onStartReplay = onStartReplay;
    this.onAddAlert = onAddAlert;
    this.panelEl = null;
    this.quotes = new Map();
    this.state = loadWatchlistState();
    this.csvItems = typeof window !== 'undefined' ? readCatalogCache() : [];
    if (typeof window !== 'undefined') {
      window.setTimeout(() => { void this.renderList(); }, 4500);
    }
    this.activeSymbol = '';
    this.activeLivePrice = null;
    this.activeStatus = 'History';
    this.pollTimer = 0;
    this.visible = false;
    this.binanceWs = null;
    this.binanceWsKey = '';
    this.binanceWsTimer = 0;
    this.ctraderEs = null;
    this.streamEmitTimer = 0;
    this.listeners = new Set();
    window.addEventListener('noobchart:cloud-hydrated', () => {
      const next = loadWatchlistState();
      const prevRaw = localStorage.getItem(STORAGE_KEY);
      const nextRaw = JSON.stringify(next);
      this.state = next;
      if (prevRaw !== nextRaw) saveWatchlistState(this.state);
      this.emit();
      void this.refreshQuotes();
    });
  }

  subscribe(cb) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  emit() {
    for (const cb of this.listeners) {
      try { cb(); } catch {}
    }
  }

  getAllSymbols() {
    const out = [];
    const seen = new Set();
    for (const sec of this.state.sections) {
      for (const it of sec.items) {
        const up = it.symbol.toUpperCase();
        if (seen.has(up)) continue;
        seen.add(up);
        const meta = findMeta(it.symbol);
        out.push({ symbol: it.symbol, title: meta.name, provider: meta.feed });
      }
    }
    for (const cat of SYMBOL_CATALOG) {
      const up = cat.symbol.toUpperCase();
      if (seen.has(up)) continue;
      seen.add(up);
      out.push({ symbol: cat.symbol, title: cat.name, provider: cat.feed });
    }
    for (const extra of this.csvItems || []) {
      const up = String(extra.symbol || '').toUpperCase();
      if (!up || seen.has(up)) continue;
      seen.add(up);
      out.push({ symbol: extra.symbol, title: extra.name, provider: extra.feed });
    }
    return out;
  }

  mount(panelEl) {
    this.panelEl = panelEl;
    if (!panelEl) return;
    panelEl.className = 'wl-panel-root nc-ui';
    panelEl.innerHTML = '<div data-nc-watchlist-react class="h-full w-full"></div>';
    window.__ncWatchlistCtrl = this;
    window.dispatchEvent(new CustomEvent('noobchart:watchlist-mount'));
    requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('noobchart:watchlist-mount')));
  }

  destroy() {
    this.stopPolling();
    this.panelEl = null;
  }

  setActiveSymbol(symbol, { price = null, status = null } = {}) {
    const next = String(symbol || '').toUpperCase();
    const changed = next !== this.activeSymbol;
    this.activeSymbol = next;
    if (Number.isFinite(price)) {
      this._mergeQuotePrice(next, price);
    }
    if (changed) {
      const q = this.quotes.get(next);
      this.activeLivePrice = Number.isFinite(price) ? price : (Number.isFinite(q?.price) ? q.price : null);
      this.activeStatus = status || 'History';
    } else {
      if (Number.isFinite(price)) this.activeLivePrice = price;
      if (status) this.activeStatus = status;
    }
    this.emit();
  }

  _mergeQuotePrice(symbolKey, price, explicitPct = null, sessionClose = null) {
    if (!symbolKey || !Number.isFinite(price)) return;
    const prev = this.quotes.get(symbolKey);
    const refClose = sessionClose > 0 ? sessionClose : (prev?.sessionClose > 0 ? prev.sessionClose : null);
    const changePct = explicitPct != null && Number.isFinite(Number(explicitPct))
      ? Number(explicitPct)
      : refClose
      ? Number((((price - refClose) / refClose) * 100).toFixed(4))
      : prev?.changePct ?? null;
    this.quotes.set(symbolKey, {
      ...(prev || {}),
      price,
      changePct,
      sessionClose: refClose,
    });
  }

  setActiveLivePrice(symbol, price, status = 'Live') {
    if (!symbol) return;
    const key = String(symbol).toUpperCase();
    const hasPrice = Number.isFinite(price);
    if (hasPrice) {
      this._mergeQuotePrice(key, price);
    }
    if (key === this.activeSymbol) {
      const nextPrice = hasPrice ? price : this.activeLivePrice;
      const statusChanged = this.activeStatus !== status;
      const priceChanged = nextPrice !== this.activeLivePrice;
      if (!statusChanged && !priceChanged) return;
      this.activeLivePrice = nextPrice;
      this.activeStatus = status;
      if (!this.visible) return;
      if (statusChanged) this.emit();
      else this.scheduleStreamEmit();
    } else if (this.visible && hasPrice) {
      this.scheduleStreamEmit();
    }
  }

  scheduleStreamEmit() {
    if (this.streamEmitTimer || !this.visible) return;
    this.streamEmitTimer = window.setTimeout(() => {
      this.streamEmitTimer = 0;
      if (this.visible) this.emit();
    }, 300);
  }

  startLiveStreams() {
    if (!this.visible || typeof window === 'undefined') return;
    if (!this.ctraderEs && typeof EventSource !== 'undefined') {
      try {
        const es = new EventSource(apiUrl('/api/ctrader/stream'));
        es.addEventListener('tick', (ev) => {
          try {
            const tick = JSON.parse(ev.data);
            const price = Number(tick?.price);
            if (!Number.isFinite(price)) return;
            const bRaw = String(tick?.broker || 'pepperstone').toLowerCase();
            const prefix = bRaw.includes('icmarket') ? 'ICMARKETS' : bRaw.includes('blackbull') ? 'BLACKBULL' : 'PEPPERSTONE';
            const sym = `${prefix}:${String(tick.symbol || '').toUpperCase()}`;
            this._mergeQuotePrice(sym, price, tick?.changePct ?? null);
            if (sym === this.activeSymbol) {
              this.activeLivePrice = price;
              if (this.activeStatus === 'History') this.activeStatus = 'Live';
            }
            this.scheduleStreamEmit();
          } catch {}
        });
        this.ctraderEs = es;
      } catch {}
    }

    const binanceSyms = [...new Set(['BTCUSDT', 'ETHUSDT', ...this.collectSymbolsForFeed('BINANCE')])]
      .filter((s) => s && !s.endsWith('.P'))
      .slice(0, 24)
      .map((s) => `${s.toLowerCase()}@miniTicker`);
    const nextWsKey = binanceSyms.join('/');
    if (nextWsKey && nextWsKey !== this.binanceWsKey && typeof WebSocket !== 'undefined') {
      if (this.binanceWs) {
        try { this.binanceWs.close(); } catch {}
        this.binanceWs = null;
      }
      this.binanceWsKey = nextWsKey;
      try {
        const ws = new WebSocket(`wss://stream.binance.com:9443/stream?streams=${nextWsKey}`);
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            const d = msg?.data;
            const last = Number(d?.c);
            if (!d?.s || !Number.isFinite(last)) return;
            const open24 = Number(d?.o);
            const pct = open24 > 0 ? Number((((last - open24) / open24) * 100).toFixed(4)) : null;
            const key = `BINANCE:${String(d.s).toUpperCase()}`;
            this._mergeQuotePrice(key, last, pct, open24 > 0 ? open24 : null);
            if (key === this.activeSymbol) {
              this.activeLivePrice = last;
              if (this.activeStatus === 'History') this.activeStatus = 'Live';
            }
            this.scheduleStreamEmit();
          } catch {}
        };
        ws.onclose = () => {
          if (this.binanceWs === ws) {
            this.binanceWs = null;
            this.binanceWsKey = '';
            if (this.visible && !document.hidden) {
              window.clearTimeout(this.binanceWsTimer);
              this.binanceWsTimer = window.setTimeout(() => this.startLiveStreams(), 3000);
            }
          }
        };
        this.binanceWs = ws;
      } catch {}
    }
  }

  stopLiveStreams() {
    window.clearTimeout(this.streamEmitTimer);
    this.streamEmitTimer = 0;
    window.clearTimeout(this.binanceWsTimer);
    this.binanceWsTimer = 0;
    if (this.ctraderEs) {
      try { this.ctraderEs.close(); } catch {}
      this.ctraderEs = null;
    }
    if (this.binanceWs) {
      const ws = this.binanceWs;
      this.binanceWs = null;
      this.binanceWsKey = '';
      try { ws.close(); } catch {}
    }
  }

  setVisible(open) {
    this.visible = Boolean(open);
    if (this.visible) {
      void this.renderList();
      void this.refreshQuotes();
      this.startPolling();
      this.startLiveStreams();
    } else {
      this.stopPolling();
    }
    this.emit();
  }

  startPolling() {
    this.stopPolling();
    this.pollTimer = window.setInterval(() => {
      if (this.visible && !document.hidden) {
        void this.refreshQuotes();
        this.startLiveStreams();
      }
    }, 5_000);
  }

  stopPolling() {
    window.clearInterval(this.pollTimer);
    this.pollTimer = 0;
    this.stopLiveStreams();
  }

  commitState(nextState) {
    this.state = nextState;
    saveWatchlistState(this.state);
    if (this.visible) this.startLiveStreams();
    this.emit();
  }

  selectSymbol(symbol) {
    if (!symbol) return;
    this.setActiveSymbol(symbol);
    this.onSelectSymbol?.(symbol);
  }

  addSymbol(rawSymbol, targetSectionId = null, { loadOnChart = true } = {}) {
    const normalized = normalizeSymbolInput(rawSymbol);
    if (!normalized) return false;
    const secId = targetSectionId || this.state.sections[0]?.id || 'watchlist';
    const nextSections = this.state.sections.map((sec) => {
      if (sec.id !== secId) return sec;
      if (sec.items.some((it) => it.symbol.toUpperCase() === normalized.toUpperCase())) return sec;
      return { ...sec, collapsed: false, items: [{ symbol: normalized, flag: 'none' }, ...sec.items] };
    });
    this.commitState({ ...this.state, sections: nextSections });
    void this.refreshQuotes();
    if (loadOnChart) this.selectSymbol(normalized);
    showToast(`Added ${normalized}`, 'success', 1600);
    return true;
  }

  removeSymbol(symbol, sectionId) {
    const targetUpper = String(symbol || '').toUpperCase();
    const nextSections = this.state.sections.map((sec) => {
      if (sectionId && sec.id !== sectionId) return sec;
      return {
        ...sec,
        items: sec.items.filter((it) => it.symbol.toUpperCase() !== targetUpper),
      };
    });
    this.commitState({ ...this.state, sections: nextSections });
    showToast(`Removed ${symbol}`, 'info', 1400);
  }

  moveSymbolToSection(symbol, fromSectionId, toSectionId) {
    if (!toSectionId || fromSectionId === toSectionId) return;
    const targetUpper = String(symbol || '').toUpperCase();
    let movedItem = null;
    const stripped = this.state.sections.map((sec) => {
      if (sec.id !== fromSectionId) return sec;
      const found = sec.items.find((it) => it.symbol.toUpperCase() === targetUpper);
      if (found) movedItem = found;
      return { ...sec, items: sec.items.filter((it) => it.symbol.toUpperCase() !== targetUpper) };
    });
    if (!movedItem) return;
    const nextSections = stripped.map((sec) => {
      if (sec.id !== toSectionId) return sec;
      if (sec.items.some((it) => it.symbol.toUpperCase() === targetUpper)) return sec;
      return { ...sec, collapsed: false, items: [movedItem, ...sec.items] };
    });
    this.commitState({ ...this.state, sections: nextSections });
  }

  reorderSymbol(sectionId, symbol, delta) {
    const targetUpper = String(symbol || '').toUpperCase();
    const nextSections = this.state.sections.map((sec) => {
      if (sec.id !== sectionId) return sec;
      const idx = sec.items.findIndex((it) => it.symbol.toUpperCase() === targetUpper);
      const nextIdx = idx + delta;
      if (idx < 0 || nextIdx < 0 || nextIdx >= sec.items.length) return sec;
      const copy = [...sec.items];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return { ...sec, items: copy };
    });
    this.commitState({ ...this.state, sortBy: 'custom', sections: nextSections });
  }

  setFlag(sectionId, symbol, flag) {
    const targetUpper = String(symbol || '').toUpperCase();
    const nextSections = this.state.sections.map((sec) => {
      if (sec.id !== sectionId) return sec;
      return {
        ...sec,
        items: sec.items.map((it) => (it.symbol.toUpperCase() === targetUpper ? { ...it, flag } : it)),
      };
    });
    this.commitState({ ...this.state, sections: nextSections });
  }

  addSection(title = 'New Section') {
    const clean = String(title || '').trim() || 'New Section';
    const id = `sec_${Date.now().toString(36)}`;
    const nextSections = [
      ...this.state.sections,
      { id, title: clean, collapsed: false, items: [] },
    ];
    this.commitState({ ...this.state, sections: nextSections });
    showToast(`Section "${clean}" added`, 'success', 1400);
    return id;
  }

  renameSection(sectionId, title) {
    const clean = String(title || '').trim();
    if (!clean) return;
    const nextSections = this.state.sections.map((sec) =>
      sec.id === sectionId ? { ...sec, title: clean } : sec
    );
    this.commitState({ ...this.state, sections: nextSections });
  }

  toggleSectionCollapsed(sectionId) {
    const nextSections = this.state.sections.map((sec) =>
      sec.id === sectionId ? { ...sec, collapsed: !sec.collapsed } : sec
    );
    this.commitState({ ...this.state, sections: nextSections });
  }

  deleteSection(sectionId) {
    if (this.state.sections.length <= 1) {
      showToast('Keep at least one watchlist section', 'warning', 1800);
      return;
    }
    const nextSections = this.state.sections.filter((sec) => sec.id !== sectionId);
    this.commitState({ ...this.state, sections: nextSections });
    showToast('Section deleted', 'info', 1400);
  }

  setSortBy(sortBy) {
    this.commitState({ ...this.state, sortBy });
  }

  setActiveFlagFilter(flag) {
    this.commitState({ ...this.state, activeFlagFilter: flag });
  }

  resetDefaults() {
    this.commitState(createDefaultWatchlistState());
    void this.refreshQuotes();
    showToast('Watchlist reset to BTC · ETH · GOLD', 'info', 1600);
  }

  async renderList() {
    if (this._brokerCatalogPromise) return this._brokerCatalogPromise;
    this._brokerCatalogPromise = (async () => {
      const items = [];
      const seen = new Set();
      const brokerSpecs = [
        ['pepperstone', 'pepperstone', 'PEPP'],
        ['icmarkets', 'icmarkets', 'ICM'],
        ['blackbull', 'blackbull', 'BBL'],
      ];
      const [brokerResults, indiaList, binanceList, coinbaseList, hlList] = await Promise.all([
        Promise.allSettled(
          brokerSpecs.map(async ([brokerKey, feedId, tagLabel]) => {
            const syms = await getSharedProviderSymbols(brokerKey);
            return syms.map((s) => ({ brokerKey, feedId, tagLabel, s }));
          })
        ),
        getSharedProviderSymbols('india'),
        getSharedProviderSymbols('binance'),
        getSharedProviderSymbols('coinbase'),
        getSharedProviderSymbols('hyperliquid'),
      ]);

      for (const s of (binanceList || []).slice(0, 700)) {
        const ticker = s.ticker || s.symbol;
        if (!ticker) continue;
        const isPerp = String(ticker).endsWith('.P');
        const sym = `BINANCE:${ticker}`;
        if (seen.has(sym.toUpperCase())) continue;
        seen.add(sym.toUpperCase());
        items.push({
          symbol: sym,
          name: s.description || `${ticker} · Binance${isPerp ? ' Perp' : ' Spot'}`,
          tag: isPerp ? 'PERP' : 'SPOT',
          feed: 'binance',
          type: s.type || (isPerp ? 'futures' : 'crypto'),
          lastClose: null,
        });
      }

      for (const p of (coinbaseList || []).slice(0, 300)) {
        const ticker = p.ticker || p.id;
        if (!ticker) continue;
        const sym = `COINBASE:${ticker}`;
        if (seen.has(sym.toUpperCase())) continue;
        seen.add(sym.toUpperCase());
        items.push({
          symbol: sym,
          name: p.description || `${ticker} · Coinbase`,
          tag: 'CB',
          feed: 'coinbase',
          type: p.type || 'crypto',
          lastClose: null,
        });
      }

      for (const u of hlList || []) {
        const ticker = u?.ticker || u?.name;
        if (!ticker || u.isDelisted) continue;
        const sym = `HYPERLIQUID:${ticker}`;
        if (seen.has(sym.toUpperCase())) continue;
        seen.add(sym.toUpperCase());
        items.push({
          symbol: sym,
          name: u.description || `${ticker}-PERP · Hyperliquid`,
          tag: 'PERP',
          feed: 'hyperliquid',
          type: u.type || 'crypto',
          lastClose: null,
        });
      }

      for (const r of brokerResults) {
        if (r.status !== 'fulfilled') continue;
        for (const { brokerKey, feedId, tagLabel, s } of r.value) {
          const sym = `${feedId.toUpperCase()}:${s.ticker}`;
          if (seen.has(sym.toUpperCase())) continue;
          seen.add(sym.toUpperCase());
          items.push({
            symbol: sym,
            name: s.description || `${s.ticker} · ${brokerKey}`,
            tag: tagLabel,
            feed: feedId,
            type: s.type || 'forex',
            lastClose: null,
          });
        }
      }

      for (const s of indiaList || []) {
        if (!s?.ticker) continue;
        const sym = `INDIA:${s.ticker}`;
        if (seen.has(sym.toUpperCase())) continue;
        seen.add(sym.toUpperCase());
        items.push({
          symbol: sym,
          name: s.description || `${s.ticker} · NSE India`,
          tag: 'NSE',
          feed: 'india',
          type: s.type || (/NIFTY|SENSEX|VIX/i.test(s.ticker) ? 'index' : 'stock'),
          lastClose: null,
        });
      }

      if (items.length) {
        this.csvItems = items;
        writeCatalogCache(items);
        this.emit();
      }
      return items;
    })();
    return this._brokerCatalogPromise;
  }

  loadRemoteBrokerSymbols() {
    return this.renderList();
  }

  async refreshQuotes() {
    await Promise.allSettled([
      this.fetchBinanceQuotes(),
      this.fetchCoinbaseQuotes(),
      this.fetchKrakenQuotes(),
      this.fetchHyperliquidQuotes(),
      this.fetchCtraderQuotes('pepperstone', 'PEPPERSTONE'),
      this.fetchCtraderQuotes('icmarkets', 'ICMARKETS'),
      this.fetchCtraderQuotes('blackbull', 'BLACKBULL'),
      this.fetchIndiaQuotes(),
    ]);
    this.emit();
  }

  collectSymbolsForFeed(feedPrefix) {
    const out = new Set();
    for (const sec of this.state.sections) {
      for (const it of sec.items) {
        const [pref, ...rest] = it.symbol.split(':');
        if (pref?.toUpperCase() === feedPrefix) {
          const ticker = rest.join(':').trim();
          if (ticker) out.add(ticker);
        }
      }
    }
    return [...out];
  }

  async fetchBinanceQuotes() {
    const syms = [...new Set(['BTCUSDT', 'ETHUSDT', ...this.collectSymbolsForFeed('BINANCE')])].slice(0, 40);
    if (!syms.length) return;
    try {
      const url = `https://api.binance.com/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(syms))}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return;
      const rows = await res.json();
      for (const r of rows) {
        const last = Number(r.lastPrice);
        const pct = Number(r.priceChangePercent);
        const open = Number(r.openPrice);
        this.quotes.set(`BINANCE:${r.symbol}`.toUpperCase(), {
          price: last,
          changePct: pct,
          sessionClose: open > 0 ? open : null,
        });
      }
    } catch {}
  }

  async fetchCoinbaseQuotes() {
    const syms = this.collectSymbolsForFeed('COINBASE').slice(0, 12);
    if (!syms.length) return;
    await Promise.allSettled(
      syms.map(async (pair) => {
        try {
          const res = await fetch(`https://api.exchange.coinbase.com/products/${encodeURIComponent(pair)}/stats`, {
            signal: AbortSignal.timeout(4500),
          });
          if (!res.ok) return;
          const json = await res.json();
          const last = Number(json.last);
          const open = Number(json.open);
          if (!Number.isFinite(last)) return;
          const changePct = open > 0 ? ((last - open) / open) * 100 : null;
          this.quotes.set(`COINBASE:${pair.toUpperCase()}`, { price: last, changePct });
        } catch {}
      })
    );
  }

  async fetchKrakenQuotes() {
    const krakenAlias = {
      EURUSD: 'ZEURZUSD',
      GBPUSD: 'ZGBPZUSD',
      USDJPY: 'ZUSDZJPY',
      AUDUSD: 'AUDUSD',
      PAXGUSD: 'PAXGUSD',
    };
    const syms = [...new Set(['PAXGUSD', ...this.collectSymbolsForFeed('KRAKEN')])];
    const requestMap = syms.map((s) => [
      `KRAKEN:${s.toUpperCase()}`,
      krakenAlias[s.toUpperCase()] || s.toUpperCase(),
    ]);
    const pairs = requestMap.map((m) => m[1]).join(',');
    try {
      const res = await fetch(`https://api.kraken.com/0/public/Ticker?pair=${encodeURIComponent(pairs)}`, {
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return;
      const json = await res.json();
      const result = json.result || {};
      for (const [key, krakenPair] of requestMap) {
        const row = result[krakenPair] || result[key.replace('KRAKEN:', '')];
        if (!row) continue;
        const last = Number(row.c?.[0]);
        const open = Number(row.o);
        const changePct = open > 0 ? ((last - open) / open) * 100 : null;
        this.quotes.set(key, { price: last, changePct });
      }
    } catch {
      // Fallback: if PAXGUSD Kraken CORS fails, mirror Binance PAXGUSDT as spot gold reference if available
      if (!this.quotes.has('KRAKEN:PAXGUSD')) {
        try {
          const res = await fetch('https://api.binance.com/api/v3/ticker/24hr?symbol=PAXGUSDT', {
            signal: AbortSignal.timeout(4000),
          });
          if (res.ok) {
            const b = await res.json();
            this.quotes.set('KRAKEN:PAXGUSD', {
              price: Number(b.lastPrice),
              changePct: Number(b.priceChangePercent),
            });
          }
        } catch {}
      }
    }
  }

  async fetchHyperliquidQuotes() {
    const hlSyms = this.collectSymbolsForFeed('HYPERLIQUID');
    if (!hlSyms.length) return;
    try {
      const [midsRes, metaRes] = await Promise.all([
        fetch('https://api.hyperliquid.xyz/info', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'allMids', dex: 'xyz' }),
          signal: AbortSignal.timeout(4500),
        }),
        fetch('https://api.hyperliquid.xyz/info', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
          signal: AbortSignal.timeout(4500),
        }).catch(() => null),
      ]);
      const mids = midsRes?.ok ? await midsRes.json() : {};
      const ctxJson = metaRes?.ok ? await metaRes.json() : null;
      const universe = Array.isArray(ctxJson?.[0]?.universe) ? ctxJson[0].universe : [];
      const assetCtxs = Array.isArray(ctxJson?.[1]) ? ctxJson[1] : [];
      const ctxMap = new Map();
      for (let i = 0; i < universe.length; i++) {
        const name = String(universe[i]?.name || '').toUpperCase();
        if (name && assetCtxs[i]) ctxMap.set(name, assetCtxs[i]);
      }
      for (const coin of hlSyms) {
        const upperCoin = coin.toUpperCase();
        const exact = Object.keys(mids).find((k) => k.toUpperCase() === upperCoin);
        const ctx = ctxMap.get(upperCoin);
        const price = exact && mids[exact] != null ? Number(mids[exact]) : Number(ctx?.markPx ?? ctx?.midPx);
        const prev = Number(ctx?.prevDayPx);
        if (Number.isFinite(price)) {
          const changePct = prev > 0 ? ((price - prev) / prev) * 100 : null;
          this.quotes.set(`HYPERLIQUID:${upperCoin}`, { price, changePct });
        }
      }
    } catch {}
  }

  async fetchCtraderQuotes(brokerKey = 'pepperstone', prefix = 'PEPPERSTONE') {
    const syms = this.collectSymbolsForFeed(prefix);
    const params = new URLSearchParams({ broker: brokerKey });
    if (syms.length) params.set('symbols', syms.slice(0, 40).join(','));
    try {
      const res = await fetch(apiUrl(`/api/ctrader/quotes?${params.toString()}`), { signal: AbortSignal.timeout(12_000) });
      if (!res.ok) return;
      const json = await res.json();
      for (const q of json.quotes || []) {
        if (Number.isFinite(Number(q.price))) {
          const symKey = `${prefix}:${String(q.symbol).toUpperCase()}`;
          const prev = this.quotes.get(symKey);
          this.quotes.set(symKey, {
            price: Number(q.price),
            changePct: q.changePct ?? prev?.changePct ?? null,
            sessionClose: q.sessionClose ?? prev?.sessionClose ?? null,
          });
        }
      }
    } catch {}
  }

  async fetchIndiaQuotes() {
    const syms = this.collectSymbolsForFeed('INDIA');
    const qs = syms.length ? `?symbols=${encodeURIComponent(syms.slice(0, 20).join(','))}` : '';
    try {
      const res = await fetch(apiUrl(`/api/india/quotes${qs}`), { signal: AbortSignal.timeout(12_000) });
      if (!res.ok) return;
      const json = await res.json();
      for (const q of json.quotes || []) {
        if (Number.isFinite(Number(q.price))) {
          this.quotes.set(`INDIA:${String(q.symbol).toUpperCase()}`, {
            price: Number(q.price),
            changePct: q.changePct ?? null,
          });
        }
      }
    } catch {}
  }

  async fetchExnessQuotes() {
    try {
      const res = await fetch(apiUrl('/api/mt5/quotes'), { signal: AbortSignal.timeout(12_000) });
      if (!res.ok) return;
      const json = await res.json();
      for (const q of json.quotes || []) {
        if (Number.isFinite(Number(q.price))) {
          this.quotes.set(`EXNESS:${String(q.symbol).toUpperCase()}`, {
            price: Number(q.price),
            changePct: q.changePct ?? null,
          });
        }
      }
    } catch {}
  }

  async fetchOandaQuotes() {
    const syms = this.collectSymbolsForFeed('OANDA');
    const qs = syms.length ? `?symbols=${encodeURIComponent(syms.join(','))}` : '';
    try {
      const res = await fetch(apiUrl(`/api/oanda/quotes${qs}`), { signal: AbortSignal.timeout(12_000) });
      if (!res.ok) return;
      const json = await res.json();
      for (const q of json.quotes || []) {
        if (Number.isFinite(Number(q.price))) {
          this.quotes.set(`OANDA:${String(q.symbol).toUpperCase()}`, {
            price: Number(q.price),
            changePct: null,
          });
        }
      }
    } catch {}
  }
}
