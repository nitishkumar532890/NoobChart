import * as React from 'react';
import {
  Activity,
  BarChart3,
  BookOpen,
  Code2,
  Flame,
  Heart,
  Layers,
  Plus,
  Search,
  Sparkles,
  Star,
  Store,
  Trash2,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  BUILTIN_MARKETPLACE_SCRIPTS,
  FINANCIAL_METRIC_SCRIPTS,
  loadLikedMarketplaceIds,
  loadPublishedMarketplaceScripts,
  saveLikedMarketplaceIds,
  savePublishedMarketplaceScripts,
} from '../../chart/marketplace-scripts.js';
import { extractPineTitle, loadPineScripts, savePineScripts } from '../../chart/pine-engine.js';

type NavSection =
  | 'favorites'
  | 'my-scripts'
  | 'technicals'
  | 'financials'
  | 'community';

type SubFilter = 'all' | 'ma' | 'osc' | 'bands' | 'trend' | 'vol' | 'strategies' | 'editors' | 'top' | 'trending' | 'smc';

interface NativeLibRow {
  name: string;
  native?: boolean;
  nativeType?: string;
  aliases?: string[];
  category?: string;
  beta?: boolean;
}

interface OnChartRow {
  name: string;
  native?: boolean;
  nativeType?: string;
  language?: string;
}

interface MarketScript {
  id: string;
  title: string;
  author: string;
  badge: string;
  tier: string;
  category: string;
  kind: string;
  likes: number;
  summary: string;
  code: string;
  isUserPublished?: boolean;
}

interface IndicatorsBridge {
  getActiveCell?: () => {
    libraryRows?: () => NativeLibRow[];
    onChartRows?: () => OnChartRow[];
    addFromLibrary?: (index: number) => boolean;
    addExternalIndicator?: (entry: { name: string; language: string; script: string; category?: string }) => void;
    removeFromChart?: (index: number) => void;
    chart?: {
      addIndicator?: (code: string, opts?: { language: string }) => { on?: (ev: string, cb: (e: unknown) => void) => void } | null;
    };
  } | null;
  loadFavs?: () => string[];
  toggleFav?: (key: string) => string[];
  openPineEditor?: (scriptId?: string | null, codeOverride?: { title: string; code: string }) => void;
}

declare global {
  interface Window {
    __ncIndicatorsBridge?: IndicatorsBridge;
  }
}

function classifyBuiltIn(row: NativeLibRow): SubFilter {
  const key = `${row.nativeType || ''} ${row.name || ''}`.toLowerCase();
  if (/strategy/.test(key)) return 'strategies';
  if (/moving average|sma|ema|rma|zlema|vidya|lsma|guppy|ma cross|envelope/.test(key)) return 'ma';
  if (/rsi|macd|stoch|cci|williams %r|cmo|fisher|trix|tsi|smi|schaff|kst|coppock|dpo|roc|ultimate|vigor|volatility index|balance of power|elder|squeeze|awesome|accelerator|ppo/.test(key)) return 'osc';
  if (/bollinger|keltner|donchian|standard error|channel|%b|bandwidth/.test(key)) return 'bands';
  if (/supertrend|alligator|gator|chandelier|chande kroll|parabolic|ichimoku|adx|aroon|vortex/.test(key)) return 'trend';
  if (/volume|vpvr|obv|mfi|cmf|chaikin|atr|true range|vwap|nvi|pvi|force index/.test(key)) return 'vol';
  return 'all';
}

function notifyToast(msg: string, kind: 'info' | 'success' | 'warning' | 'error' = 'info', ms = 1800) {
  window.__ncSonnerToast?.(msg, kind, ms);
}

export function IndicatorsModal() {
  const [open, setOpen] = React.useState(false);
  const [section, setSection] = React.useState<NavSection>('technicals');
  const [subFilter, setSubFilter] = React.useState<SubFilter>('all');
  const [query, setQuery] = React.useState('');
  const [favSet, setFavSet] = React.useState<Set<string>>(() => new Set(window.__ncIndicatorsBridge?.loadFavs?.() || []));
  const [likedSet, setLikedSet] = React.useState<Set<string>>(() => loadLikedMarketplaceIds());
  const [published, setPublished] = React.useState<MarketScript[]>(() => loadPublishedMarketplaceScripts());
  const [inspectedScript, setInspectedScript] = React.useState<MarketScript | null>(null);
  const [publishMode, setPublishMode] = React.useState(false);
  const [pubTitle, setPubTitle] = React.useState('');
  const [pubCategory, setPubCategory] = React.useState('SMC / ICT');
  const [pubSummary, setPubSummary] = React.useState('');
  const [pubCode, setPubCode] = React.useState('');
  const [, setTick] = React.useState(0);
  const searchRef = React.useRef<HTMLInputElement | null>(null);

  const bump = React.useCallback(() => setTick((t) => t + 1), []);

  React.useEffect(() => {
    const onOpen = (e: Event) => {
      const cat = (e as CustomEvent<{ cat?: string }>).detail?.cat;
      if (cat === 'favorites') setSection('favorites');
      else if (cat === 'my-scripts') setSection('my-scripts');
      else if (cat === 'community') setSection('community');
      else if (cat === 'financials') setSection('financials');
      else if (cat) setSection('technicals');
      setQuery('');
      setPublishMode(false);
      setInspectedScript(null);
      setFavSet(new Set(window.__ncIndicatorsBridge?.loadFavs?.() || []));
      setLikedSet(loadLikedMarketplaceIds());
      setPublished(loadPublishedMarketplaceScripts());
      setOpen(true);
      bump();
      window.setTimeout(() => searchRef.current?.focus(), 20);
    };
    const onSync = () => bump();
    window.addEventListener('noobchart:open-indicators', onOpen);
    window.addEventListener('noobchart:indicators-sync', onSync);
    return () => {
      window.removeEventListener('noobchart:open-indicators', onOpen);
      window.removeEventListener('noobchart:indicators-sync', onSync);
    };
  }, [bump]);

  const cell = window.__ncIndicatorsBridge?.getActiveCell?.() ?? null;
  const library: NativeLibRow[] = cell?.libraryRows?.() || [];
  const onChart: OnChartRow[] = cell?.onChartRows?.() || [];
  const myScripts = loadPineScripts() as Array<{ id: string; title: string; code: string }>;
  const myScriptIds = React.useMemo(() => new Set(myScripts.map((s) => s.id)), [myScripts]);
  const allCommunity = React.useMemo<MarketScript[]>(
    () => [...published, ...(BUILTIN_MARKETPLACE_SCRIPTS as MarketScript[])],
    [published],
  );
  const financials = FINANCIAL_METRIC_SCRIPTS as MarketScript[];

  const toggleFav = (key: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const next = window.__ncIndicatorsBridge?.toggleFav?.(key) || [];
    setFavSet(new Set(next));
  };

  const toggleLike = (id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const next = new Set(likedSet);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    saveLikedMarketplaceIds(next);
    setLikedSet(next);
  };

  const runPineCode = (title: string, code: string) => {
    const activeCell = window.__ncIndicatorsBridge?.getActiveCell?.();
    if (!activeCell?.addExternalIndicator && !activeCell?.chart?.addIndicator) {
      notifyToast('Open a chart first to apply indicator', 'warning');
      return;
    }
    if (activeCell.addExternalIndicator) {
      activeCell.addExternalIndicator({
        name: title,
        language: 'pine',
        script: code,
        category: 'Community',
      });
    } else if (activeCell.chart?.addIndicator) {
      const handle = activeCell.chart.addIndicator(code, { language: 'pine' });
      handle?.on?.('error', (ev: unknown) => {
        const msg = (ev as { error?: { message?: string }; message?: string })?.error?.message
          || (ev as { message?: string })?.message
          || 'Pine execution error';
        notifyToast(msg, 'error', 3400);
      });
    }
    bump();
    window.setTimeout(bump, 80);
    window.setTimeout(bump, 260);
    notifyToast(`Added ${title}`, 'success', 1500);
  };

  const handleAddBuiltIn = (idx: number, name: string) => {
    const activeCell = window.__ncIndicatorsBridge?.getActiveCell?.();
    if (!activeCell?.addFromLibrary) return;
    const openedSettings = activeCell.addFromLibrary(idx);
    bump();
    notifyToast(`Added ${name}`, 'success', 1500);
    if (openedSettings) setOpen(false);
  };

  const handleRemoveOnChart = (idx: number) => {
    const activeCell = window.__ncIndicatorsBridge?.getActiveCell?.();
    activeCell?.removeFromChart?.(idx);
    bump();
  };

  const handleOpenInPine = (title: string, code: string) => {
    const list = loadPineScripts() as Array<{ id: string; title: string; code: string }>;
    const cleanTitle = extractPineTitle(code, title);
    const id = `pine_${Date.now().toString(36)}`;
    const next = [{ id, title: cleanTitle, code }, ...list];
    savePineScripts(next);
    setOpen(false);
    window.__ncIndicatorsBridge?.openPineEditor?.(id);
    notifyToast(`Cloned "${cleanTitle}" into Pine Editor`, 'success', 1800);
  };

  const handlePublishSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = pubCode.trim();
    const cleanTitle = (pubTitle.trim() || extractPineTitle(cleanCode, 'Custom Community Script')).slice(0, 64);
    if (!cleanCode) {
      notifyToast('Paste Pine v5 code before publishing', 'warning');
      return;
    }
    const entry: MarketScript = {
      id: `mkt_user_${Date.now().toString(36)}`,
      title: cleanTitle,
      author: '@You',
      badge: 'PUBLISHED',
      tier: 'trending',
      category: pubCategory || 'Community',
      kind: /strategy/i.test(pubCategory) ? 'strategy' : 'indicator',
      likes: 1,
      summary: pubSummary.trim() || 'User-published Pine Script v5 strategy/indicator.',
      code: cleanCode,
      isUserPublished: true,
    };
    const next = [entry, ...published];
    savePublishedMarketplaceScripts(next);
    setPublished(next);
    setPublishMode(false);
    setSection('community');
    setSubFilter('all');
    notifyToast(`Published "${cleanTitle}" to Marketplace`, 'success', 2000);
  };

  const q = query.trim().toLowerCase();

  const builtInRows = React.useMemo(() => {
    return library
      .map((row, idx) => ({ row, idx, cat: classifyBuiltIn(row), key: row.nativeType || row.name }))
      .filter(({ row, cat, key }) => {
        if (myScriptIds.has(key)) return false;
        if (q) {
          const hay = [row.name, row.nativeType || '', ...(row.aliases || [])].join(' ').toLowerCase();
          return hay.includes(q);
        }
        if (subFilter !== 'all' && cat !== subFilter) return false;
        return true;
      });
  }, [library, myScriptIds, q, subFilter]);

  const filteredCommunity = React.useMemo(() => {
    return allCommunity.filter((s) => {
      if (q) {
        return `${s.title} ${s.author} ${s.category} ${s.summary}`.toLowerCase().includes(q);
      }
      if (subFilter === 'editors') return s.tier === 'editors';
      if (subFilter === 'top') return s.tier === 'top';
      if (subFilter === 'trending') return s.tier === 'trending';
      if (subFilter === 'strategies') return s.kind === 'strategy';
      if (subFilter === 'smc') return s.category.toLowerCase().includes('smc');
      return true;
    });
  }, [allCommunity, q, subFilter]);

  const filteredFinancials = React.useMemo(() => {
    return financials.filter((s) => !q || `${s.title} ${s.summary} ${s.category}`.toLowerCase().includes(q));
  }, [financials, q]);

  const favoriteBuiltIns = React.useMemo(() => {
    return library
      .map((row, idx) => ({ row, idx, cat: classifyBuiltIn(row), key: row.nativeType || row.name }))
      .filter(({ key, row }) => favSet.has(key) && (!q || row.name.toLowerCase().includes(q)));
  }, [library, favSet, q]);

  const favoriteMarket = React.useMemo(() => {
    return [...allCommunity, ...financials].filter(
      (s) => favSet.has(s.id) && (!q || `${s.title} ${s.author}`.toLowerCase().includes(q)),
    );
  }, [allCommunity, financials, favSet, q]);

  const onChartNameSet = React.useMemo(
    () => new Set(onChart.map((r) => String(r.name || '').toLowerCase())),
    [onChart],
  );

  const subTabs: Array<{ id: SubFilter; label: string }> =
    section === 'community'
      ? [
          { id: 'all', label: 'All Marketplace' },
          { id: 'editors', label: "Editors' Picks" },
          { id: 'top', label: 'Top Scripts' },
          { id: 'trending', label: 'Trending' },
          { id: 'smc', label: 'SMC / ICT' },
          { id: 'strategies', label: 'Strategies' },
        ]
      : section === 'technicals'
        ? [
            { id: 'all', label: 'All' },
            { id: 'ma', label: 'Moving Averages' },
            { id: 'osc', label: 'Oscillators' },
            { id: 'bands', label: 'Bands & Channels' },
            { id: 'trend', label: 'Trend & Stops' },
            { id: 'vol', label: 'Volume & Volatility' },
          ]
        : [];

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="nc-ui w-[min(96vw,960px)] sm:max-w-[960px] h-[min(86vh,680px)] gap-0 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--popover)] p-0 text-[var(--popover-foreground)] shadow-2xl flex flex-col z-[2147483250]">
        <DialogHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] px-5 py-3.5 shrink-0">
          <div className="flex items-center gap-2.5">
            <DialogTitle className="text-[17px] font-semibold tracking-tight text-[var(--foreground)]">
              Indicators, metrics, and strategies
            </DialogTitle>
            <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-[var(--secondary)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--foreground)]/80">
              <Store className="size-3 text-[#2962ff]" />
              Marketplace
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setPublishMode((v) => !v);
                setInspectedScript(null);
                if (!pubCode) {
                  setPubCode(myScripts[0]?.code || BUILTIN_MARKETPLACE_SCRIPTS[0].code);
                  setPubTitle('');
                }
              }}
              className="h-7 gap-1.5 text-xs font-medium"
            >
              <Upload className="size-3.5" />
              Publish Script
            </Button>
          </div>
        </DialogHeader>

        {/* Global Search Input */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-5 py-2.5 shrink-0">
          <Search className="size-4 shrink-0 text-[var(--foreground)] opacity-75" />
          <Input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search technical indicators, strategies, SMC, financials, or community authors..."
            className="h-8 flex-1 border-0 bg-transparent px-0 text-[14px] font-medium text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] shadow-none focus-visible:ring-0"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear indicator search"
              className="inline-flex size-6 items-center justify-center rounded-md text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* TradingView Left Navigation Sidebar */}
          <aside className="w-[185px] sm:w-[210px] shrink-0 border-r border-[var(--border)] bg-[var(--secondary)]/25 p-2.5 flex flex-col gap-1 overflow-y-auto">
            <div className="px-2.5 pt-1 pb-1 text-[10px] font-bold tracking-wider text-[var(--muted-foreground)] uppercase">
              Personal
            </div>
            <SidebarBtn
              active={section === 'favorites' && !publishMode}
              onClick={() => { setSection('favorites'); setSubFilter('all'); setPublishMode(false); }}
              icon={<Star className="size-4" />}
              label="Favorites"
              count={favSet.size || undefined}
            />
            <SidebarBtn
              active={section === 'my-scripts' && !publishMode}
              onClick={() => { setSection('my-scripts'); setSubFilter('all'); setPublishMode(false); }}
              icon={<Code2 className="size-4" />}
              label="My scripts"
              count={myScripts.length || undefined}
            />

            <div className="px-2.5 pt-3 pb-1 text-[10px] font-bold tracking-wider text-[var(--muted-foreground)] uppercase">
              Built-in
            </div>
            <SidebarBtn
              active={section === 'technicals' && !publishMode}
              onClick={() => { setSection('technicals'); setSubFilter('all'); setPublishMode(false); }}
              icon={<TrendingUp className="size-4" />}
              label="Technicals"
              count={library.length}
            />
            <SidebarBtn
              active={section === 'financials' && !publishMode}
              onClick={() => { setSection('financials'); setSubFilter('all'); setPublishMode(false); }}
              icon={<BarChart3 className="size-4" />}
              label="Financials"
              count={financials.length}
            />

            <div className="px-2.5 pt-3 pb-1 text-[10px] font-bold tracking-wider text-[var(--muted-foreground)] uppercase">
              Marketplace
            </div>
            <SidebarBtn
              active={section === 'community' && !publishMode}
              onClick={() => { setSection('community'); setSubFilter('all'); setPublishMode(false); }}
              icon={<Sparkles className="size-4 text-[#2962ff]" />}
              label="Community scripts"
              count={allCommunity.length}
            />
          </aside>

          {/* Main Content Area */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* Active On Chart Pills */}
            {onChart.length > 0 && !publishMode && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border)] bg-[var(--secondary)]/30 px-4 py-2 shrink-0">
                <span className="text-[11px] font-semibold text-[var(--muted-foreground)] mr-1">
                  On chart ({onChart.length}):
                </span>
                {onChart.map((item, idx) => (
                  <span
                    key={`${item.name}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--background)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--foreground)]"
                  >
                    <Activity className="size-3 text-[#26a69a]" />
                    <span className="max-w-[160px] truncate">{item.name}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveOnChart(idx)}
                      aria-label={`Remove ${item.name}`}
                      className="text-[var(--muted-foreground)] hover:text-[#ef5350] cursor-pointer"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {/* Sub-filter Chips */}
            {subTabs.length > 0 && !publishMode && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border)] px-4 py-2 shrink-0">
                {subTabs.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSubFilter(t.id)}
                    className={`rounded-full px-3 py-1 text-[11.5px] font-semibold transition-colors cursor-pointer ${
                      subFilter === t.id
                        ? 'bg-[var(--foreground)] text-[var(--background)]'
                        : 'border border-[var(--border)] text-[var(--foreground)]/80 hover:bg-[var(--secondary)]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}

            {/* Publish Community Script Form OR Split List/Preview */}
            {publishMode ? (
              <form onSubmit={handlePublishSubmit} className="flex-1 overflow-y-auto p-5 space-y-3.5">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold">Publish Pine v5 Script to Marketplace</h3>
                    <p className="text-xs text-[var(--muted-foreground)]">
                      Publish your custom strategy or indicator cleanly with searchable category & description.
                    </p>
                  </div>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setPublishMode(false)}>
                    Cancel
                  </Button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold mb-1">Script Title</label>
                    <Input
                      value={pubTitle}
                      onChange={(e) => setPubTitle(e.target.value)}
                      placeholder="e.g. Institutional Order Block + FVG"
                      className="h-8 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold mb-1">Category</label>
                    <select
                      value={pubCategory}
                      onChange={(e) => setPubCategory(e.target.value)}
                      className="h-8 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs"
                    >
                      <option value="SMC / ICT">SMC / ICT</option>
                      <option value="Strategy">Strategy</option>
                      <option value="Trend">Trend</option>
                      <option value="Oscillator">Oscillator</option>
                      <option value="Volume">Volume</option>
                      <option value="Commodities">Commodities</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">Description</label>
                  <Input
                    value={pubSummary}
                    onChange={(e) => setPubSummary(e.target.value)}
                    placeholder="Explain entry rules, signals, or overlay behavior..."
                    className="h-8 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">Pine Script v5 Code</label>
                  <textarea
                    value={pubCode}
                    onChange={(e) => setPubCode(e.target.value)}
                    rows={9}
                    spellCheck={false}
                    className="w-full rounded-md border border-[var(--border)] bg-[var(--background)] p-3 font-mono text-xs text-[var(--foreground)] outline-none focus:ring-1 focus:ring-[#2962ff]"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => runPineCode(pubTitle || 'Preview', pubCode)}>
                    Test on Chart
                  </Button>
                  <Button type="submit" size="sm" className="bg-[#2962ff] text-white hover:bg-[#1e4ed8]">
                    Publish to Marketplace
                  </Button>
                </div>
              </form>
            ) : (
              <div className="flex min-h-0 flex-1 overflow-hidden">
                <ScrollArea className="flex-1 min-w-0 h-full">
                  <div className="divide-y divide-[var(--border)]/45 p-2">
                    {/* MY SCRIPTS */}
                    {section === 'my-scripts' && (
                      <>
                        <div className="p-2">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                              setOpen(false);
                              window.__ncIndicatorsBridge?.openPineEditor?.();
                            }}
                            className="w-full justify-start gap-2 border-dashed text-xs font-semibold"
                          >
                            <Plus className="size-4 text-[#2962ff]" />
                            Create New Pine Script in Pine Editor
                          </Button>
                        </div>
                        {myScripts
                          .filter((s) => !q || s.title.toLowerCase().includes(q))
                          .map((s) => (
                            <div
                              key={s.id}
                              onClick={() => runPineCode(s.title, s.code)}
                              className="flex items-center justify-between gap-3 rounded-lg px-3 py-2.5 hover:bg-[var(--secondary)]/65 cursor-pointer"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <button
                                  type="button"
                                  onClick={(e) => toggleFav(s.id, e)}
                                  className={`cursor-pointer ${favSet.has(s.id) ? 'text-[#f59e0b]' : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'}`}
                                  aria-label={`Favorite ${s.title}`}
                                >
                                  <Star className="size-3.5" fill={favSet.has(s.id) ? 'currentColor' : 'none'} />
                                </button>
                                <div className="min-w-0">
                                  <div className="truncate text-[13px] font-semibold text-[var(--foreground)]">{s.title}</div>
                                  <div className="text-[11px] text-[var(--muted-foreground)]">Pine Script v5 · Personal</div>
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="h-7 w-7"
                                  title="Open in Pine Editor"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setOpen(false);
                                    window.__ncIndicatorsBridge?.openPineEditor?.(s.id);
                                  }}
                                >
                                  <Code2 className="size-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="h-7 w-7 text-[#ef5350]"
                                  title="Delete Script"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    savePineScripts(myScripts.filter((x) => x.id !== s.id));
                                    bump();
                                  }}
                                >
                                  <Trash2 className="size-3.5" />
                                </Button>
                              </div>
                            </div>
                          ))}
                      </>
                    )}

                    {/* BUILT-IN TECHNICALS (OR FAVORITES) */}
                    {(section === 'technicals' || section === 'favorites') &&
                      (section === 'favorites' ? favoriteBuiltIns : builtInRows).map(({ row, idx, cat, key }) => {
                        const activeOnChart = onChartNameSet.has(row.name.toLowerCase());
                        return (
                          <div
                            key={`${key}-${idx}`}
                            onClick={() => handleAddBuiltIn(idx, row.name)}
                            className="flex items-center justify-between gap-3 rounded-lg px-3 py-2 hover:bg-[var(--secondary)]/65 cursor-pointer"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <button
                                type="button"
                                onClick={(e) => toggleFav(key, e)}
                                className={`cursor-pointer ${favSet.has(key) ? 'text-[#f59e0b]' : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'}`}
                                aria-label={`Favorite ${row.name}`}
                              >
                                <Star className="size-3.5" fill={favSet.has(key) ? 'currentColor' : 'none'} />
                              </button>
                              <span className="truncate text-[13px] font-medium text-[var(--foreground)]">{row.name}</span>
                              {activeOnChart && (
                                <span className="rounded bg-[#26a69a]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#26a69a]">
                                  On chart
                                </span>
                              )}
                            </div>
                            <span className="shrink-0 rounded bg-[var(--secondary)] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-[var(--muted-foreground)]">
                              {cat === 'all' ? 'TECH' : cat}
                            </span>
                          </div>
                        );
                      })}

                    {/* COMMUNITY MARKETPLACE & FINANCIALS (OR FAVORITE COMMUNITY) */}
                    {(section === 'community' || section === 'financials' || section === 'favorites') &&
                      (section === 'community'
                        ? filteredCommunity
                        : section === 'financials'
                          ? filteredFinancials
                          : favoriteMarket
                      ).map((script) => {
                        const isLiked = likedSet.has(script.id);
                        const isFav = favSet.has(script.id);
                        const isSelected = inspectedScript?.id === script.id;
                        return (
                          <div
                            key={script.id}
                            onClick={() => runPineCode(script.title, script.code)}
                            className={`flex items-center justify-between gap-3 rounded-lg px-3 py-2.5 cursor-pointer transition-colors ${
                              isSelected ? 'bg-[#2962ff]/12' : 'hover:bg-[var(--secondary)]/65'
                            }`}
                          >
                            <div className="flex items-start gap-2.5 min-w-0">
                              <button
                                type="button"
                                onClick={(e) => toggleFav(script.id, e)}
                                className={`mt-0.5 cursor-pointer ${isFav ? 'text-[#f59e0b]' : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'}`}
                                aria-label={`Favorite ${script.title}`}
                              >
                                <Star className="size-3.5" fill={isFav ? 'currentColor' : 'none'} />
                              </button>
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-[13px] font-semibold text-[var(--foreground)]">{script.title}</span>
                                  <span className="rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-[#2962ff]">
                                    {script.badge}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
                                  <span className="font-medium text-[var(--foreground)]/80">{script.author}</span>
                                  <span>·</span>
                                  <span>{script.category}</span>
                                  <span className="hidden md:inline truncate max-w-[280px]">— {script.summary}</span>
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => toggleLike(script.id, e)}
                                className={`inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-2 py-1 text-[11px] font-medium cursor-pointer ${
                                  isLiked ? 'text-[#ef5350] border-[#ef5350]/40 bg-[#ef5350]/10' : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                                }`}
                                title="Boost script"
                              >
                                <Heart className="size-3" fill={isLiked ? 'currentColor' : 'none'} />
                                {script.likes + (isLiked ? 1 : 0)}
                              </button>
                              <Button
                                type="button"
                                size="icon"
                                variant="outline"
                                className="h-7 w-7"
                                title="Inspect Source & Details"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setInspectedScript(isSelected ? null : script);
                                }}
                              >
                                <BookOpen className="size-3.5" />
                              </Button>
                              {script.isUserPublished && (
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="h-7 w-7 text-[#ef5350]"
                                  title="Unpublish"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const next = published.filter((x) => x.id !== script.id);
                                    savePublishedMarketplaceScripts(next);
                                    setPublished(next);
                                    if (inspectedScript?.id === script.id) setInspectedScript(null);
                                  }}
                                >
                                  <Trash2 className="size-3.5" />
                                </Button>
                              )}
                            </div>
                          </div>
                        );
                      })}

                    {section === 'favorites' && favoriteBuiltIns.length === 0 && favoriteMarket.length === 0 && (
                      <div className="py-16 text-center text-xs text-[var(--muted-foreground)]">
                        Click the star icon on any built-in indicator or Marketplace script to pin it here.
                      </div>
                    )}
                    {section === 'technicals' && builtInRows.length === 0 && (
                      <div className="py-16 text-center text-xs text-[var(--muted-foreground)]">
                        No built-in technical indicators match &ldquo;{query}&rdquo;. Try checking Marketplace!
                      </div>
                    )}
                  </div>
                </ScrollArea>

                {/* Marketplace Script Source & Details Inspector */}
                {inspectedScript && (
                  <aside className="hidden md:flex w-[290px] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--secondary)]/20 p-4 overflow-hidden">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="inline-flex items-center gap-1 rounded bg-[#2962ff]/15 px-1.5 py-0.5 text-[10px] font-bold text-[#2962ff]">
                          <Flame className="size-3" /> {inspectedScript.category}
                        </span>
                        <h4 className="mt-1.5 text-sm font-semibold leading-snug">{inspectedScript.title}</h4>
                        <p className="text-[11.5px] text-[var(--muted-foreground)] mt-0.5">by {inspectedScript.author}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setInspectedScript(null)}
                        className="text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
                      >
                        <X className="size-4" />
                      </button>
                    </div>
                    <p className="mt-2.5 text-xs leading-relaxed text-[var(--foreground)]/85">
                      {inspectedScript.summary}
                    </p>
                    <div className="mt-3 flex-1 min-h-0 overflow-hidden flex flex-col">
                      <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)] mb-1 flex items-center gap-1">
                        <Layers className="size-3" /> Pine Script v5 Source
                      </div>
                      <pre className="flex-1 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 font-mono text-[10.5px] leading-relaxed text-[var(--foreground)]/90">
                        {inspectedScript.code}
                      </pre>
                    </div>
                    <div className="mt-3 flex gap-2 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        className="flex-1 bg-[#2962ff] text-white hover:bg-[#1e4ed8] text-xs"
                        onClick={() => runPineCode(inspectedScript.title, inspectedScript.code)}
                      >
                        Add to Chart
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="text-xs gap-1"
                        onClick={() => handleOpenInPine(inspectedScript.title, inspectedScript.code)}
                      >
                        <Code2 className="size-3.5" /> Edit
                      </Button>
                    </div>
                  </aside>
                )}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SidebarBtn({
  active,
  onClick,
  icon,
  label,
  count,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  count?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium transition-colors cursor-pointer ${
        active
          ? 'bg-[#2962ff]/14 text-[#2962ff] font-semibold'
          : 'text-[var(--foreground)]/85 hover:bg-[var(--secondary)]'
      }`}
    >
      <span className="flex items-center gap-2 min-w-0">
        {icon}
        <span className="truncate">{label}</span>
      </span>
      {count != null && (
        <span className="text-[10.5px] font-mono text-[var(--muted-foreground)]">{count}</span>
      )}
    </button>
  );
}
