import * as React from 'react';
import { createPortal } from 'react-dom';
import {
  Bell,
  ChevronDown,
  ChevronRight,
  Copy,
  Flag,
  FolderInput,
  FolderPlus,
  Info,
  MoreHorizontal,
  Pencil,
  Rewind,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { LiveTickerNumber } from '@/components/LiveTickerNumber';
import { openUnifiedSymbolSearch } from '@/components/SymbolSearchModal';
import { SymbolLogoBadge } from '@/lib/symbol-icons';
import { findMeta, formatWatchPrice } from '../../chart/watchlist.js';
import { showToast } from '../../chart/toast.js';

type FlagColor = 'none' | 'red' | 'blue' | 'green' | 'orange' | 'purple';

interface WatchlistItem {
  symbol: string;
  flag: FlagColor;
}

interface WatchlistSection {
  id: string;
  title: string;
  collapsed: boolean;
  items: WatchlistItem[];
}

interface WatchlistControllerLike {
  state: {
    version: number;
    sortBy: string;
    activeFlagFilter: string;
    sections: WatchlistSection[];
  };
  quotes: Map<string, { price: number; changePct: number | null }>;
  csvItems: Array<{ symbol: string; name: string; tag: string; feed: string; lastClose: number | null }>;
  activeSymbol: string;
  activeLivePrice: number | null;
  activeStatus: string;
  subscribe: (cb: () => void) => () => void;
  selectSymbol: (symbol: string) => void;
  addSymbol: (symbol: string, sectionId?: string | null, opts?: { loadOnChart?: boolean }) => boolean;
  removeSymbol: (symbol: string, sectionId?: string) => void;
  moveSymbolToSection: (symbol: string, fromSectionId: string, toSectionId: string) => void;
  reorderSymbol: (sectionId: string, symbol: string, delta: number) => void;
  setFlag: (sectionId: string, symbol: string, flag: FlagColor) => void;
  addSection: (title?: string) => string;
  renameSection: (sectionId: string, title: string) => void;
  toggleSectionCollapsed: (sectionId: string) => void;
  deleteSection: (sectionId: string) => void;
  setSortBy: (sortBy: string) => void;
  setActiveFlagFilter: (flag: string) => void;
  resetDefaults: () => void;
  loadRemoteBrokerSymbols?: () => Promise<unknown>;
  onOpenSymbolInfo?: () => void;
  onStartReplay?: () => void;
  onAddAlert?: (symbol: string, price?: number | null) => void;
}

declare global {
  interface Window {
    __ncWatchlistCtrl?: WatchlistControllerLike;
  }
}

const FLAG_HEX: Record<FlagColor, string> = {
  none: 'transparent',
  red: '#ef5350',
  blue: '#2962ff',
  green: '#26a69a',
  orange: '#ff9800',
  purple: '#ab47bc',
};

const FLAG_LABELS: Array<{ id: FlagColor; label: string }> = [
  { id: 'red', label: 'Red Flag' },
  { id: 'blue', label: 'Blue Flag' },
  { id: 'green', label: 'Green Flag' },
  { id: 'orange', label: 'Orange Flag' },
  { id: 'purple', label: 'Purple Flag' },
  { id: 'none', label: 'Clear Flag' },
];

// One column template for the header and the rows, so Last and Chg% line up. The grid carries the
// 11.5px number size so `ch` in the --wl-* widths matches the price and Chg% cells. Until the
// panel root sets the variables, the fallbacks keep the previous 70px / 56px columns.
const WL_GRID = 'grid grid-cols-[minmax(0,1fr)_var(--wl-price-w,70px)_var(--wl-chg-w,56px)] items-center gap-1 text-[11.5px]';

// Numeric column widths in `ch` of the 11.5px grid font, from the widest visible formatted value.
// Clamped so one odd quote cannot take the ticker's room (price 5-12, Chg% 6-8 characters).
const WL_PRICE_CH = { min: 5, max: 12 };
const WL_CHG_CH = { min: 6, max: 8 };
// A row without a quote shows the 44px (w-11) price Skeleton; 6ch + 2px (45.5px in Inter at
// 11.5px) is the smallest column that holds it without spilling into the Chg% column.
const WL_SKELETON_PRICE_CH = 6;

const clampCh = (n: number, { min, max }: { min: number; max: number }) => Math.min(max, Math.max(min, n));
const textCh = (s: string) => Array.from(s).length;

// Same text as the Chg% cell below: the signed percentage, or the broker tag without a change.
function watchChgText(changePct: number | null | undefined, tag: string) {
  return changePct != null ? `${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%` : tag;
}

function WatchlistPanelInner({ ctrl }: { ctrl: WatchlistControllerLike }) {
  const [, setTick] = React.useState(0);
  const [filterText, setFilterText] = React.useState('');
  const [editingSectionId, setEditingSectionId] = React.useState<string | null>(null);
  const [editingSectionName, setEditingSectionName] = React.useState('');

  React.useEffect(() => ctrl.subscribe(() => setTick((n) => n + 1)), [ctrl]);

  const { sections, sortBy, activeFlagFilter } = ctrl.state;

  const sortItems = (items: WatchlistItem[]) => {
    const arr = [...items];
    if (sortBy === 'custom') return arr;
    return arr.sort((a, b) => {
      const qa = ctrl.quotes.get(a.symbol.toUpperCase());
      const qb = ctrl.quotes.get(b.symbol.toUpperCase());
      if (sortBy === 'symbol-asc') return a.symbol.localeCompare(b.symbol);
      if (sortBy === 'symbol-desc') return b.symbol.localeCompare(a.symbol);
      if (sortBy === 'price-desc') return (qb?.price ?? -Infinity) - (qa?.price ?? -Infinity);
      if (sortBy === 'chg-desc') return (qb?.changePct ?? -Infinity) - (qa?.changePct ?? -Infinity);
      if (sortBy === 'chg-asc') return (qa?.changePct ?? Infinity) - (qb?.changePct ?? Infinity);
      if (sortBy === 'flag') return (a.flag === 'none' ? 1 : 0) - (b.flag === 'none' ? 1 : 0);
      return 0;
    });
  };

  const toggleSort = (col: 'symbol' | 'price' | 'chg') => {
    if (col === 'symbol') ctrl.setSortBy(sortBy === 'symbol-asc' ? 'symbol-desc' : sortBy === 'symbol-desc' ? 'custom' : 'symbol-asc');
    else if (col === 'price') ctrl.setSortBy(sortBy === 'price-desc' ? 'custom' : 'price-desc');
    else ctrl.setSortBy(sortBy === 'chg-desc' ? 'chg-asc' : sortBy === 'chg-asc' ? 'custom' : 'chg-desc');
  };

  const activeSym = ctrl.activeSymbol || sections[0]?.items[0]?.symbol || 'BINANCE:BTCUSDT';
  const activeMeta = findMeta(activeSym);
  const activeQuote = ctrl.quotes.get(activeSym.toUpperCase());
  const detailPrice = Number.isFinite(ctrl.activeLivePrice) ? ctrl.activeLivePrice : activeQuote?.price ?? null;
  const detailChg = activeQuote?.changePct ?? null;
  const shortActiveTicker = activeSym.split(':').slice(-1)[0] || activeSym;

  const qLower = filterText.trim().toLowerCase();

  const sectionViews = sections.map((sec) => {
    const visibleItems = sortItems(sec.items).filter((it) => {
      if (activeFlagFilter !== 'all' && it.flag !== activeFlagFilter) return false;
      if (!qLower) return true;
      const meta = findMeta(it.symbol);
      return (
        it.symbol.toLowerCase().includes(qLower) ||
        meta.name.toLowerCase().includes(qLower) ||
        meta.tag.toLowerCase().includes(qLower)
      );
    });
    return { sec, visibleItems };
  });

  // The panel already re-renders on every controller emit (quote streams coalesce to one emit per
  // 300ms), so the widest lengths are read from the rows being rendered: no extra state or render.
  // The style object only changes when a clamped character count changes.
  let priceCh = WL_PRICE_CH.min;
  let chgCh = WL_CHG_CH.min;
  for (const { sec, visibleItems } of sectionViews) {
    if (sec.collapsed) continue;
    for (const it of visibleItems) {
      const quote = ctrl.quotes.get(it.symbol.toUpperCase());
      priceCh = Math.max(priceCh, quote ? textCh(formatWatchPrice(quote.price)) : WL_SKELETON_PRICE_CH);
      chgCh = Math.max(chgCh, textCh(watchChgText(quote?.changePct, findMeta(it.symbol).tag)));
    }
  }
  priceCh = clampCh(priceCh, WL_PRICE_CH);
  chgCh = clampCh(chgCh, WL_CHG_CH);
  const columnVars = React.useMemo(
    () => ({ '--wl-price-w': `calc(${priceCh}ch + 2px)`, '--wl-chg-w': `calc(${chgCh}ch + 2px)` }) as React.CSSProperties,
    [priceCh, chgCh],
  );

  return (
    <div className="flex h-full w-full flex-col overflow-hidden text-[var(--c-text)]" style={columnVars}>
      {/* TradingView-style Watchlist Top Controls */}
      <div className="flex items-center gap-1 border-b border-[var(--c-border)] px-2.5 py-2">
        <div className="relative flex-1 min-w-0">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 opacity-50" />
          <Input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.currentTarget.blur();
                (document.querySelector('.vela-cell canvas[tabindex="0"]') as HTMLElement | null)?.focus?.({ preventScroll: true });
              }
            }}
            placeholder="Filter watchlist…"
            aria-label="Filter watchlist"
            className="h-7 pl-7 pr-6 text-xs bg-[var(--c-bg)] border-[var(--c-border)]"
          />
          {filterText && (
            <button
              type="button"
              onClick={() => setFilterText('')}
              aria-label="Clear filter"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 opacity-60 hover:opacity-100"
            >
              <X className="size-3" />
            </button>
          )}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => openUnifiedSymbolSearch({ mode: 'watchlist', sectionId: sections[0]?.id || null })}
          title="Add symbol to watchlist"
          aria-label="Add symbol"
          data-wl-open-add
          className="h-7 w-7 shrink-0 !bg-transparent hover:!bg-[var(--c-surface-2)]"
        >
          <Plus className="size-4" strokeWidth={2.2} />
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => {
            const newId = ctrl.addSection(`Section ${sections.length + 1}`);
            setEditingSectionId(newId);
            setEditingSectionName(`Section ${sections.length + 1}`);
          }}
          title="Add section"
          aria-label="Add section"
          data-wl-add-section
          className="h-7 w-7 shrink-0 !bg-transparent hover:!bg-[var(--c-surface-2)]"
        >
          <FolderPlus className="size-3.5" strokeWidth={2} />
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Watchlist options"
              className="h-7 w-7 shrink-0 !bg-transparent hover:!bg-[var(--c-surface-2)]"
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48 z-[2147483150]">
            <DropdownMenuItem
              onClick={() => {
                const newId = ctrl.addSection(`Section ${sections.length + 1}`);
                setEditingSectionId(newId);
                setEditingSectionName(`Section ${sections.length + 1}`);
              }}
            >
              <FolderPlus className="mr-2 size-3.5" />
              Add Section
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => openUnifiedSymbolSearch({ mode: 'watchlist', sectionId: sections[0]?.id || null })}>
              <Plus className="mr-2 size-3.5" />
              Add Symbol…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => ctrl.setActiveFlagFilter('all')}>
              <Flag className="mr-2 size-3.5" />
              Show All Flags {activeFlagFilter === 'all' ? '✓' : ''}
            </DropdownMenuItem>
            {FLAG_LABELS.filter((f) => f.id !== 'none').map((f) => (
              <DropdownMenuItem key={f.id} onClick={() => ctrl.setActiveFlagFilter(f.id)}>
                <span className="mr-2 inline-block size-2.5 rounded-full" style={{ background: FLAG_HEX[f.id] }} />
                {f.label} {activeFlagFilter === f.id ? '✓' : ''}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => ctrl.resetDefaults()}>
              <RotateCcw className="mr-2 size-3.5" />
              Reset to Default (BTC · ETH · GOLD)
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Sortable Columns Header. px-[13px] = rows box px-1 (4) + row border (1) + row px-2 (8), so header columns sit over row columns. */}
      <div className={`${WL_GRID} border-b border-[var(--c-border)] px-[13px] py-1 uppercase text-[var(--c-muted)] select-none`}>
        <button
          type="button"
          onClick={() => toggleSort('symbol')}
          className="inline-flex items-center gap-1 text-left text-[10.5px] font-semibold tracking-wider !bg-transparent hover:text-[var(--c-text)]"
        >
          <span>Symbol</span>
          {sortBy.startsWith('symbol') && <ArrowUpDown className="size-2.5" />}
        </button>
        <button
          type="button"
          onClick={() => toggleSort('price')}
          className="inline-flex items-center justify-end gap-1 text-right text-[10.5px] font-semibold tracking-wider !bg-transparent hover:text-[var(--c-text)]"
        >
          <span>Last</span>
          {sortBy === 'price-desc' && <ArrowUpDown className="size-2.5" />}
        </button>
        <button
          type="button"
          onClick={() => toggleSort('chg')}
          className="inline-flex items-center justify-end gap-1 text-right text-[10.5px] font-semibold tracking-wider !bg-transparent hover:text-[var(--c-text)]"
        >
          <span>Chg%</span>
          {sortBy.startsWith('chg') && <ArrowUpDown className="size-2.5" />}
        </button>
      </div>

      {/* Scrollable Sections & Rows */}
      <ScrollArea className="flex-1 min-h-0">
        <div className="py-1">
          {sectionViews.map(({ sec, visibleItems }) => {
            return (
              <div key={sec.id} className="mb-1" data-wl-section={sec.id}>
                <div className="group flex items-center justify-between gap-1 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--c-muted)] hover:text-[var(--c-text)]">
                  {editingSectionId === sec.id ? (
                    <form
                      className="flex flex-1 items-center gap-1"
                      onSubmit={(e) => {
                        e.preventDefault();
                        ctrl.renameSection(sec.id, editingSectionName);
                        setEditingSectionId(null);
                      }}
                    >
                      <Input
                        value={editingSectionName}
                        onChange={(e) => setEditingSectionName(e.target.value)}
                        onBlur={() => {
                          ctrl.renameSection(sec.id, editingSectionName);
                          setEditingSectionId(null);
                        }}
                        autoFocus
                        className="h-6 text-xs px-1.5 bg-[var(--c-bg)] text-[var(--c-text)] border-[var(--c-border)]"
                      />
                    </form>
                  ) : (
                    <button
                      type="button"
                      onClick={() => ctrl.toggleSectionCollapsed(sec.id)}
                      className="flex flex-1 items-center gap-1 text-left !bg-transparent truncate"
                    >
                      {sec.collapsed ? <ChevronRight className="size-3.5 shrink-0" /> : <ChevronDown className="size-3.5 shrink-0" />}
                      <span className="truncate">{sec.title}</span>
                      <span className="ml-1 text-[10px] opacity-55">({sec.items.length})</span>
                    </button>
                  )}

                  <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={() => openUnifiedSymbolSearch({ mode: 'watchlist', sectionId: sec.id })}
                      title="Add symbol to section"
                      className="inline-flex size-5 items-center justify-center rounded !bg-transparent hover:!bg-[var(--c-surface-2)]"
                    >
                      <Plus className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingSectionId(sec.id);
                        setEditingSectionName(sec.title);
                      }}
                      title="Rename section"
                      className="inline-flex size-5 items-center justify-center rounded !bg-transparent hover:!bg-[var(--c-surface-2)]"
                    >
                      <Pencil className="size-2.5" />
                    </button>
                    {sections.length > 1 && (
                      <button
                        type="button"
                        onClick={() => ctrl.deleteSection(sec.id)}
                        title="Delete section"
                        className="inline-flex size-5 items-center justify-center rounded !bg-transparent hover:text-[#ef5350]"
                      >
                        <Trash2 className="size-2.5" />
                      </button>
                    )}
                  </div>
                </div>

                {!sec.collapsed && (
                  <div className="space-y-0.5 px-1">
                    {visibleItems.length === 0 ? (
                      <div className="px-2 py-2 text-[11px] text-[var(--c-muted)]">
                        No symbols — click + to add
                      </div>
                    ) : (
                      visibleItems.map((it) => {
                        const meta = findMeta(it.symbol);
                        const quote = ctrl.quotes.get(it.symbol.toUpperCase());
                        const ticker = it.symbol.split(':').slice(-1)[0] || it.symbol;
                        const isActive = it.symbol.toUpperCase() === ctrl.activeSymbol;
                        const up = quote?.changePct != null ? quote.changePct >= 0 : true;
                        // The aria-label replaces the name computed from the row content, so it carries the
                        // values the cells show: ticker, tag, price (when quoted) and Chg% (when known).
                        const rowLabel = [
                          ticker,
                          meta.tag,
                          quote ? formatWatchPrice(quote.price) : null,
                          quote?.changePct != null ? watchChgText(quote.changePct, meta.tag) : null,
                        ]
                          .filter(Boolean)
                          .join(', ');

                        return (
                          <ContextMenu key={`${sec.id}:${it.symbol}`}>
                            <ContextMenuTrigger asChild>
                              <div
                                role="button"
                                tabIndex={0}
                                data-symbol={it.symbol}
                                onClick={() => ctrl.selectSymbol(it.symbol)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    ctrl.selectSymbol(it.symbol);
                                  }
                                }}
                                title={`${it.symbol} — ${meta.name} (Right-click for options)`}
                                aria-label={rowLabel}
                                className={`${WL_GRID} group/row relative rounded-md border px-2 py-1.5 text-left cursor-pointer transition-colors ${
                                  isActive
                                    ? 'is-active border-[#2bb693]/40 bg-[var(--c-accent-soft)]'
                                    : 'border-transparent hover:bg-[var(--c-surface-2)]'
                                }`}
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <button
                                    type="button"
                                    data-flag={it.flag}
                                    title={`Flag color: ${it.flag === 'none' ? 'None' : it.flag} (click to cycle)`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const order: FlagColor[] = ['none', 'red', 'blue', 'green', 'orange', 'purple'];
                                      const next = order[(order.indexOf(it.flag) + 1) % order.length];
                                      ctrl.setFlag(sec.id, it.symbol, next);
                                    }}
                                    aria-label={`Flag ${ticker}`}
                                    className="inline-flex size-4 shrink-0 items-center justify-center rounded border-0 p-0 !bg-transparent hover:!bg-[var(--c-surface-2)]"
                                  >
                                    <Flag
                                      className="size-3 shrink-0"
                                      style={{
                                        color: it.flag === 'none' ? 'var(--c-muted)' : FLAG_HEX[it.flag],
                                        fill: it.flag === 'none' ? 'none' : FLAG_HEX[it.flag],
                                        opacity: it.flag === 'none' ? 0.52 : 1,
                                      }}
                                    />
                                  </button>
                                  <SymbolLogoBadge symbol={it.symbol} size={18} />
                                  {/* Wrap box: one 18px line with overflow hidden. The ticker is the first item, so it always
                                      stays on that line and truncates only when it alone does not fit. The tag never shrinks:
                                      when it does not fit at full width beside the full ticker it wraps to the clipped second
                                      line, which starts at 18px (gap-y). The row aria-label keeps the tag. */}
                                  <div className="flex h-[18px] min-w-0 flex-1 flex-wrap content-start items-center gap-x-1.5 gap-y-[18px] overflow-hidden">
                                    <span className="min-w-0 truncate whitespace-nowrap text-[12px] font-semibold text-[var(--foreground)]">{ticker}</span>
                                    <span className="inline-flex shrink-0 whitespace-nowrap rounded bg-[var(--c-surface-2)] px-1 py-px text-[9px] font-semibold text-[var(--foreground)]/75">
                                      {meta.tag}
                                    </span>
                                  </div>
                                </div>

                                <div className="text-right tabular-nums text-[11.5px] font-semibold">
                                  {quote ? formatWatchPrice(quote.price) : <Skeleton className="ml-auto h-3 w-11" />}
                                </div>

                                <div className="relative flex items-center justify-end tabular-nums text-[11.5px]">
                                  <span
                                    className={`group-hover/row:opacity-0 transition-opacity ${
                                      quote?.changePct == null
                                        ? 'text-[var(--c-muted)]'
                                        : up
                                        ? 'text-[var(--c-up)]'
                                        : 'text-[var(--c-down)]'
                                    }`}
                                  >
                                    {quote?.changePct != null
                                      ? `${quote.changePct >= 0 ? '+' : ''}${quote.changePct.toFixed(2)}%`
                                      : meta.tag}
                                  </span>
                                  <button
                                    type="button"
                                    data-wl-remove={it.symbol}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      ctrl.removeSymbol(it.symbol, sec.id);
                                    }}
                                    title={`Remove ${ticker}`}
                                    aria-label={`Remove ${ticker}`}
                                    className="absolute right-0 inline-flex size-5 items-center justify-center rounded !bg-[var(--c-surface)] opacity-0 group-hover/row:opacity-100 hover:text-[#ef5350] transition-opacity"
                                  >
                                    <X className="size-3.5" />
                                  </button>
                                </div>
                              </div>
                            </ContextMenuTrigger>

                            <ContextMenuContent className="w-52 z-[2147483200]">
                              <ContextMenuItem onSelect={() => ctrl.selectSymbol(it.symbol)}>
                                Open {ticker} on Chart
                              </ContextMenuItem>
                              <ContextMenuItem onSelect={() => ctrl.onAddAlert?.(it.symbol, quote?.price ?? null)}>
                                <Bell className="mr-2 size-3.5" />
                                Add Alert on {ticker}…
                              </ContextMenuItem>
                              <ContextMenuSeparator />
                              <div className="px-2 py-1.5" role="group" aria-label="Flag color">
                                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                                  Flag Color
                                </div>
                                <div className="flex items-center justify-between gap-1">
                                  {FLAG_LABELS.map((fl) => (
                                    <ContextMenuItem
                                      key={fl.id}
                                      onSelect={() => ctrl.setFlag(sec.id, it.symbol, fl.id)}
                                      aria-label={fl.label}
                                      title={fl.label}
                                      className={`flex size-6 items-center justify-center rounded-full p-0 ${
                                        it.flag === fl.id ? 'ring-2 ring-[var(--foreground)]/70' : ''
                                      }`}
                                    >
                                      {fl.id === 'none' ? (
                                        <X className="size-3.5 text-[var(--muted-foreground)]" />
                                      ) : (
                                        <span
                                          className="inline-block size-3.5 rounded-full"
                                          style={{ background: FLAG_HEX[fl.id] }}
                                        />
                                      )}
                                    </ContextMenuItem>
                                  ))}
                                </div>
                              </div>

                              {sections.length > 1 && (
                                <>
                                  <ContextMenuSeparator />
                                  {sections
                                    .filter((other) => other.id !== sec.id)
                                    .map((other) => (
                                      <ContextMenuItem
                                        key={other.id}
                                        onSelect={() => ctrl.moveSymbolToSection(it.symbol, sec.id, other.id)}
                                      >
                                        <FolderInput className="mr-2 size-3.5" />
                                        Move to {other.title}
                                      </ContextMenuItem>
                                    ))}
                                </>
                              )}

                              <ContextMenuItem onSelect={() => ctrl.reorderSymbol(sec.id, it.symbol, -1)}>
                                <ArrowUp className="mr-2 size-3.5" />
                                Move Up
                              </ContextMenuItem>
                              <ContextMenuItem onSelect={() => ctrl.reorderSymbol(sec.id, it.symbol, 1)}>
                                <ArrowDown className="mr-2 size-3.5" />
                                Move Down
                              </ContextMenuItem>
                              <ContextMenuItem
                                onSelect={async () => {
                                  try {
                                    await navigator.clipboard.writeText(it.symbol);
                                  } catch {
                                    // Clipboard API may be blocked in unprivileged frames
                                  }
                                  showToast(`Copied ${it.symbol}`, 'info', 1300);
                                }}
                              >
                                <Copy className="mr-2 size-3.5" />
                                Copy Symbol
                              </ContextMenuItem>
                              <ContextMenuSeparator />
                              <ContextMenuItem
                                onSelect={() => ctrl.removeSymbol(it.symbol, sec.id)}
                                className="text-[#ef5350]"
                              >
                                <Trash2 className="mr-2 size-3.5" />
                                Remove {ticker}
                              </ContextMenuItem>
                            </ContextMenuContent>
                          </ContextMenu>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })}

        </div>
      </ScrollArea>

      {/* Active Symbol Detail Card */}
      <div className="border-t border-[var(--c-border)] bg-[var(--c-surface)] p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <SymbolLogoBadge symbol={activeSym} size={26} />
            <div className="min-w-0">
              <div className="truncate text-sm font-bold tracking-tight text-[var(--foreground)]">{shortActiveTicker}</div>
              <div className="truncate text-[11px] font-medium text-[var(--foreground)]/75">{activeMeta.name}</div>
            </div>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--c-border)] px-2 py-0.5 text-[10px] font-semibold text-[var(--foreground)]/85">
            {(() => {
              const statusText = ctrl.activeStatus || activeMeta.feed.toUpperCase();
              const lower = statusText.toLowerCase();
              const dotClass = lower === 'live'
                ? 'bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.85)] animate-pulse'
                : lower === 'history'
                  ? 'bg-emerald-500/80 shadow-[0_0_5px_rgba(16,185,129,0.65)]'
                  : lower === 'replay'
                    ? 'bg-amber-400'
                    : 'bg-zinc-400';
              return <span aria-hidden="true" className={`inline-block size-1.5 rounded-full ${dotClass}`} />;
            })()}
            {ctrl.activeStatus || activeMeta.feed.toUpperCase()}
          </span>
        </div>

        <div className="mt-2 flex items-baseline gap-2">
          <LiveTickerNumber value={detailPrice} className="text-lg font-bold tracking-tight" throttleMs={1400} />
          {detailChg != null && (
            <span className={`tabular-nums text-xs font-semibold ${detailChg >= 0 ? 'text-[var(--c-up)]' : 'text-[var(--c-down)]'}`}>
              {detailChg >= 0 ? '+' : ''}
              {detailChg.toFixed(2)}%
            </span>
          )}
        </div>

        <div className="mt-2.5 grid grid-cols-3 gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => ctrl.onOpenSymbolInfo?.()}
            className="h-7 gap-1 px-2 text-[11px]"
          >
            <Info className="size-3" />
            Info
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => ctrl.onAddAlert?.(activeSym, detailPrice)}
            className="h-7 gap-1 px-2 text-[11px]"
          >
            <Bell className="size-3" />
            Alert
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => ctrl.onStartReplay?.()}
            className="h-7 gap-1 px-2 text-[11px]"
          >
            <Rewind className="size-3" />
            Replay
          </Button>
        </div>
      </div>
    </div>
  );
}

class WatchlistErrorBoundary extends React.Component<
  { ctrl: WatchlistControllerLike; children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { ctrl: WatchlistControllerLike; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(err: unknown) {
    console.warn('[noobchart] Watchlist render recovered:', err);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-xs text-[var(--c-muted)]">
          <p>Watchlist hit a temporary state issue.</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              this.props.ctrl.resetDefaults();
              this.setState({ hasError: false });
            }}
          >
            Reset Watchlist
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function WatchlistPanel() {
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  const [ctrl, setCtrl] = React.useState<WatchlistControllerLike | null>(null);

  React.useEffect(() => {
    let mountedEl: HTMLElement | null = null;
    let rafId = 0;
    let poll = 0;

    let obs: MutationObserver | null = null;
    const stopBootWatchers = () => {
      if (obs) {
        obs.disconnect();
        obs = null;
      }
      if (poll) {
        window.clearInterval(poll);
        poll = 0;
      }
    };

    const syncMount = () => {
      const c = window.__ncWatchlistCtrl ?? null;
      if (mountedEl?.isConnected && c) {
        setCtrl((prev) => (prev === c ? prev : c));
        stopBootWatchers();
        return true;
      }
      const el = document.querySelector<HTMLElement>('[data-nc-watchlist-react]');
      if (el && el.isConnected && c) {
        mountedEl = el;
        setSlot((prev) => (prev === el ? prev : el));
        setCtrl((prev) => (prev === c ? prev : c));
        stopBootWatchers();
        return true;
      }
      if (mountedEl && !mountedEl.isConnected) {
        mountedEl = null;
        setSlot(null);
      }
      return false;
    };

    const scheduleSync = () => {
      if (mountedEl?.isConnected && window.__ncWatchlistCtrl) return;
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        syncMount();
      });
    };

    if (!syncMount()) {
      obs = new MutationObserver((records) => {
        if (mountedEl?.isConnected && window.__ncWatchlistCtrl) {
          stopBootWatchers();
          return;
        }
        for (const r of records) {
          if (!r.addedNodes.length && !r.removedNodes.length) continue;
          scheduleSync();
          return;
        }
      });
      obs.observe(document.body, { childList: true, subtree: true });
      poll = window.setInterval(() => {
        syncMount();
      }, 600);
    }
    window.addEventListener('noobchart:watchlist-mount', syncMount);
    window.addEventListener('noobchart:workspace-mounted', syncMount);
    window.addEventListener('noobchart:cloud-hydrated', syncMount);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      stopBootWatchers();
      window.removeEventListener('noobchart:watchlist-mount', syncMount);
      window.removeEventListener('noobchart:workspace-mounted', syncMount);
      window.removeEventListener('noobchart:cloud-hydrated', syncMount);
    };
  }, []);

  if (!slot || !slot.isConnected || !ctrl) return null;
  return createPortal(
    <WatchlistErrorBoundary ctrl={ctrl}>
      <WatchlistPanelInner ctrl={ctrl} />
    </WatchlistErrorBoundary>,
    slot
  );
}
