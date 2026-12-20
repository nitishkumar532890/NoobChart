import * as React from 'react';
import { Check, Plus, Search, X } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  SYMBOL_CATALOG,
  findMeta,
  normalizeSymbolInput,
} from '../../chart/watchlist.js';
import {
  SymbolLogoBadge,
  cleanBaseTicker,
  formatBrokerTitle,
  inferAssetBadgeLabel,
} from '@/lib/symbol-icons';

export interface SymbolSearchEventDetail {
  mode?: 'chart' | 'watchlist';
  initialQuery?: string;
  sectionId?: string | null;
  deferFocus?: boolean;
  onSelect?: ((symbol: string) => void) | null;
}

interface CatalogRow {
  symbol: string;
  name: string;
  feed: string;
  type?: string;
}

const SEARCH_TABS = [
  { id: 'all', label: 'All' },
  { id: 'binance', label: 'Binance' },
  { id: 'coinbase', label: 'Coinbase' },
  { id: 'kraken', label: 'Kraken' },
  { id: 'hyperliquid', label: 'Hyperliquid' },
  { id: 'pepperstone', label: 'Pepperstone' },
  { id: 'icmarkets', label: 'IC Markets' },
  { id: 'blackbull', label: 'BlackBull' },
  { id: 'india', label: 'India NSE' },
  { id: 'crypto', label: 'Crypto' },
  { id: 'forex', label: 'Forex' },
  { id: 'index', label: 'Indices' },
  { id: 'commodity', label: 'Commodities' },
  { id: 'stock', label: 'Stocks' },
];

declare global {
  interface Window {
    __ncSymbolSearchOpen?: boolean;
  }
}

export function openUnifiedSymbolSearch(detail: SymbolSearchEventDetail = {}) {
  window.dispatchEvent(new CustomEvent('noobchart:open-symbol-search', { detail }));
}

export function SymbolSearchModal() {
  const [open, setOpen] = React.useState(false);
  const [mode, setMode] = React.useState<'chart' | 'watchlist'>('chart');
  const [sectionId, setSectionId] = React.useState<string | null>(null);
  const [query, setQuery] = React.useState('');
  const [activeTab, setActiveTab] = React.useState('all');
  const [highlightIdx, setHighlightIdx] = React.useState(0);
  const [visibleCount, setVisibleCount] = React.useState(140);
  const [wlTick, setWlTick] = React.useState(0);
  const onSelectRef = React.useRef<((sym: string) => void) | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    window.__ncSymbolSearchOpen = open;
    return () => {
      if (!open) window.__ncSymbolSearchOpen = false;
    };
  }, [open]);

  React.useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<SymbolSearchEventDetail>).detail || {};
      setMode(detail.mode === 'watchlist' ? 'watchlist' : 'chart');
      setSectionId(detail.sectionId ?? null);
      setQuery(String(detail.initialQuery || ''));
      setActiveTab('all');
      setHighlightIdx(0);
      setVisibleCount(140);
      onSelectRef.current = detail.onSelect ?? null;
      window.__ncSymbolSearchOpen = true;
      setOpen(true);
      void window.__ncWatchlistCtrl?.loadRemoteBrokerSymbols?.();
      if (!detail.deferFocus) {
        window.setTimeout(() => {
          const el = inputRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(el.value.length, el.value.length);
          }
        }, 15);
      }
    };
    const onFocusInput = () => {
      if (!window.__ncSymbolSearchOpen) return;
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    };
    const onAppend = (e: Event) => {
      const detail = (e as CustomEvent<{ text?: string; deferFocus?: boolean }>).detail || {};
      const chunk = String(detail.text || '');
      if (!chunk) return;
      setQuery((prev) => `${prev}${chunk}`);
      setHighlightIdx(0);
      if (!detail.deferFocus) {
        window.setTimeout(onFocusInput, 0);
      }
    };
    window.addEventListener('noobchart:open-symbol-search', onOpen);
    window.addEventListener('noobchart:append-symbol-search', onAppend);
    window.addEventListener('noobchart:focus-symbol-search', onFocusInput);
    return () => {
      window.removeEventListener('noobchart:open-symbol-search', onOpen);
      window.removeEventListener('noobchart:append-symbol-search', onAppend);
      window.removeEventListener('noobchart:focus-symbol-search', onFocusInput);
    };
  }, []);

  React.useEffect(() => {
    const ctrl = window.__ncWatchlistCtrl;
    if (!ctrl || !open) return;
    void ctrl.loadRemoteBrokerSymbols?.();
    return ctrl.subscribe(() => setWlTick((n) => n + 1));
  }, [open]);

  React.useEffect(() => {
    setVisibleCount(140);
    setHighlightIdx(0);
  }, [query, activeTab, open]);

  const pool = React.useMemo<CatalogRow[]>(() => {
    const out: CatalogRow[] = [];
    const seen = new Set<string>();
    const addRow = (row: CatalogRow) => {
      const key = String(row.symbol || '').toUpperCase();
      if (!key || seen.has(key) || /^(EXNESS|OANDA|SAMPLE):/.test(key)) return;
      seen.add(key);
      out.push(row);
    };

    for (const c of SYMBOL_CATALOG) {
      addRow({ symbol: c.symbol, name: c.name, feed: c.feed });
    }
    const wlItems = window.__ncWatchlistCtrl?.csvItems || [];
    for (const c of wlItems) {
      addRow({ symbol: c.symbol, name: c.name, feed: c.feed, type: (c as { type?: string }).type });
    }
    const activeSecItems = window.__ncWatchlistCtrl?.state?.sections?.flatMap((s) => s.items) || [];
    for (const it of activeSecItems) {
      const meta = findMeta(it.symbol);
      addRow({ symbol: it.symbol, name: meta.name, feed: meta.feed });
    }
    return out;
  }, [open, wlTick]);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    const list: CatalogRow[] = [];
    for (const row of pool) {
      const feedLower = row.feed.toLowerCase();
      const assetType = inferAssetBadgeLabel(row.symbol, row.type);

      if (activeTab !== 'all') {
        if (['binance', 'coinbase', 'kraken', 'hyperliquid', 'pepperstone', 'icmarkets', 'blackbull', 'india'].includes(activeTab)) {
          if (feedLower !== activeTab) continue;
        } else if (activeTab === 'forex' && assetType !== 'FOREX') continue;
        else if (activeTab === 'crypto' && !assetType.includes('CRYPTO')) continue;
        else if (activeTab === 'index' && assetType !== 'INDEX') continue;
        else if (activeTab === 'commodity' && assetType !== 'COMMODITY CFD') continue;
        else if (activeTab === 'stock' && assetType !== 'EQUITY') continue;
      }

      if (q) {
        const hay = `${row.symbol} ${row.name} ${feedLower} ${assetType}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      list.push(row);
    }
    if (q) {
      const rankRow = (row: CatalogRow) => {
        const ticker = cleanBaseTicker(row.symbol).toLowerCase();
        const full = row.symbol.toLowerCase();
        if (ticker === q || full === q) return 0;
        if (ticker.startsWith(q)) return 1;
        if (ticker.includes(q)) return 2;
        if (full.includes(q)) return 3;
        return 4;
      };
      list.sort((a, b) => rankRow(a) - rankRow(b));
    }
    return list;
  }, [pool, activeTab, query]);

  const displayedRows = React.useMemo(
    () => filtered.slice(0, visibleCount),
    [filtered, visibleCount],
  );

  const existingInWatchlist = React.useMemo(() => {
    const set = new Set<string>();
    const ctrl = window.__ncWatchlistCtrl;
    if (!ctrl) return set;
    for (const sec of ctrl.state.sections) {
      if (sectionId && sec.id !== sectionId) continue;
      for (const it of sec.items) set.add(it.symbol.toUpperCase());
    }
    return set;
  }, [sectionId, open, wlTickHelper(window.__ncWatchlistCtrl)]);

  function pickSymbol(symbol: string) {
    const clean = symbol.trim();
    if (!clean) return;
    window.__ncSymbolSearchOpen = false;
    inputRef.current?.blur();
    if (onSelectRef.current) {
      onSelectRef.current(clean);
      setOpen(false);
      return;
    }
    if (mode === 'watchlist' && window.__ncWatchlistCtrl) {
      window.__ncWatchlistCtrl.addSymbol(clean, sectionId, { loadOnChart: true });
      setOpen(false);
      return;
    }
    window.__ncChartBridge?.setSymbol?.(clean);
    setOpen(false);
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => {
      window.__ncSymbolSearchOpen = nextOpen;
      setOpen(nextOpen);
      if (!nextOpen) {
        inputRef.current?.blur();
      }
    }}>
      <DialogContent
        onOpenAutoFocus={(e) => {
          e.preventDefault();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          (document.querySelector('.vela-cell canvas[tabindex="0"]') as HTMLElement | null)?.focus?.({ preventScroll: true });
        }}
        className="nc-ui w-[min(95vw,700px)] sm:max-w-[700px] gap-0 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--popover)] p-0 text-[var(--popover-foreground)] shadow-2xl z-[2147483250]"
      >
        <DialogHeader className="border-b border-[var(--border)] px-5 py-3.5">
          <DialogTitle className="text-[17px] font-semibold tracking-tight text-[var(--foreground)]">
            {mode === 'watchlist' ? 'Add Symbol to Watchlist' : 'Symbol Search'}
          </DialogTitle>
        </DialogHeader>

        {/* Search Bar matching TradingView style (SS 13) */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-5 py-3">
          <Search className="size-4.5 shrink-0 text-[var(--foreground)] opacity-80" strokeWidth={2} />
          <Input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlightIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setHighlightIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setHighlightIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                const hit = filtered[highlightIdx] || filtered[0];
                if (hit) {
                  pickSymbol(hit.symbol);
                } else if (query.trim()) {
                  pickSymbol(normalizeSymbolInput(query));
                }
              }
            }}
            placeholder="Symbol, description, or broker (e.g. XAUUSD, BANKNIFTY, USTEC)..."
            className="h-8 flex-1 border-0 bg-transparent px-0 text-[15px] font-medium text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] shadow-none focus-visible:ring-0"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="inline-flex size-6 items-center justify-center rounded-md text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        {/* Clean TradingView Category Filter Chips */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border)] px-5 py-2.5">
          {SEARCH_TABS.map((t) => {
            const isActive = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setActiveTab(t.id);
                  setHighlightIdx(0);
                }}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-[var(--foreground)] text-[var(--background)]'
                    : 'border border-[var(--border)] bg-transparent text-[var(--foreground)]/85 hover:bg-[var(--secondary)] hover:text-[var(--foreground)]'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Bright High-Contrast TradingView Rows (SS 13) */}
        <ScrollArea
          className="h-[380px] w-full overflow-x-hidden [&_[data-slot=scroll-area-viewport]]:!overflow-x-hidden [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:!w-full [&_[data-slot=scroll-area-viewport]>div]:!min-w-0"
          onScrollCapture={(e) => {
            const target = e.target as HTMLElement | null;
            if (!target || visibleCount >= filtered.length) return;
            if (target.scrollHeight - target.scrollTop - target.clientHeight < 260) {
              setVisibleCount((prev) => Math.min(filtered.length, prev + 160));
            }
          }}
        >
          <div className="w-full min-w-0 divide-y divide-[var(--border)]/40 py-1">
            {displayedRows.map((item, idx) => {
              const ticker = cleanBaseTicker(item.symbol);
              const assetTag = inferAssetBadgeLabel(item.symbol, item.type);
              const broker = formatBrokerTitle(item.symbol, item.feed);
              const inList = existingInWatchlist.has(item.symbol.toUpperCase());
              const isHighlighted = idx === highlightIdx;

              return (
                <div
                  key={item.symbol}
                  onMouseEnter={() => setHighlightIdx(idx)}
                  className={`flex items-center justify-between gap-3 px-5 py-2.5 transition-colors ${
                    isHighlighted ? 'bg-[var(--secondary)]' : 'hover:bg-[var(--secondary)]/70'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => pickSymbol(item.symbol)}
                    className="flex min-w-0 flex-1 items-center gap-3.5 text-left cursor-pointer !bg-transparent"
                  >
                    <SymbolLogoBadge symbol={item.symbol} size={32} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-mono text-[14px] font-bold tracking-tight text-[var(--foreground)]">
                          {ticker}
                        </span>
                        <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-[var(--foreground)]/80">
                          {assetTag}
                        </span>
                      </div>
                      <div className="truncate text-[12px] font-medium text-[var(--foreground)]/75">
                        {item.name}
                      </div>
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-2.5">
                    <div className="flex items-center gap-1.5">
                      <span className="hidden sm:inline font-mono text-[11px] font-semibold tracking-tight text-[var(--foreground)]/85">
                        {broker.name}
                      </span>
                      <span
                        style={{ backgroundColor: broker.color }}
                        className="inline-flex h-5 min-w-6 items-center justify-center rounded-full px-1.5 font-mono text-[9.5px] font-bold text-white"
                      >
                        {broker.short}
                      </span>
                    </div>

                    {mode === 'watchlist' && window.__ncWatchlistCtrl && (
                      <Button
                        type="button"
                        size="icon"
                        variant={inList ? 'secondary' : 'outline'}
                        onClick={(e) => {
                          e.stopPropagation();
                          const ctrl = window.__ncWatchlistCtrl;
                          if (!ctrl) return;
                          if (inList) ctrl.removeSymbol(item.symbol, sectionId || undefined);
                          else ctrl.addSymbol(item.symbol, sectionId, { loadOnChart: false });
                        }}
                        aria-label={inList ? `Remove ${item.symbol}` : `Add ${item.symbol}`}
                        className="h-7 w-7 shrink-0"
                      >
                        {inList ? <Check className="size-3.5 text-[#26A69A]" /> : <Plus className="size-3.5" />}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}

            {displayedRows.length < filtered.length && (
              <div className="flex items-center justify-between px-5 py-2.5 text-xs text-[var(--muted-foreground)]">
                <span>Showing {displayedRows.length} of {filtered.length} symbols</span>
                <button
                  type="button"
                  onClick={() => setVisibleCount((prev) => Math.min(filtered.length, prev + 240))}
                  className="font-semibold text-[var(--foreground)] hover:underline cursor-pointer"
                >
                  Load more ({filtered.length - displayedRows.length})
                </button>
              </div>
            )}

            {filtered.length === 0 && (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                <p className="text-sm font-medium text-[var(--foreground)]">
                  No matching instruments in preloaded catalog.
                </p>
                {query.trim() && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => pickSymbol(normalizeSymbolInput(query))}
                    className="h-8 gap-1.5 text-xs"
                  >
                    <Plus className="size-3.5" />
                    Load {normalizeSymbolInput(query)}
                  </Button>
                )}
              </div>
            )}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}

function wlTickHelper(ctrl?: typeof window.__ncWatchlistCtrl) {
  return ctrl?.state?.sections?.map((s) => `${s.id}:${s.items.length}`).join(',') || '';
}
