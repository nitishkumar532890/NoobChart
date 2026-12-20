import * as React from 'react';
import {
  Activity,
  Bell,
  CandlestickChart,
  Clock,
  Code2,
  Compass,
  FileSpreadsheet,
  Home,
  Moon,
  Play,
  Radio,
  Settings,
  SlidersHorizontal,
  User,
} from 'lucide-react';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command';

const DEFAULT_SYMBOLS = [
  { symbol: 'PEPPERSTONE:XAUUSD', title: 'Gold / US Dollar · Pepperstone cTrader', provider: 'Pepperstone' },
  { symbol: 'PEPPERSTONE:EURUSD', title: 'Euro / US Dollar · Pepperstone cTrader', provider: 'Pepperstone' },
  { symbol: 'ICMARKETS:USTEC', title: 'US Tech 100 · IC Markets cTrader', provider: 'IC Markets' },
  { symbol: 'ICMARKETS:XAUUSD', title: 'Gold / US Dollar · IC Markets cTrader', provider: 'IC Markets' },
  { symbol: 'BLACKBULL:EURUSD', title: 'Euro / US Dollar · BlackBull cTrader', provider: 'BlackBull' },
  { symbol: 'BLACKBULL:XAUUSD', title: 'Gold / US Dollar · BlackBull cTrader', provider: 'BlackBull' },
  { symbol: 'NSE:BANKNIFTY', title: 'Nifty Bank Index · India NSE', provider: 'NSE India' },
  { symbol: 'NSE:NIFTY', title: 'Nifty 50 Index · India NSE', provider: 'NSE India' },
  { symbol: 'NSE:RELIANCE', title: 'Reliance Industries · India NSE', provider: 'NSE India' },
  { symbol: 'BINANCE:BTCUSDT', title: 'Bitcoin / TetherUS · Binance', provider: 'Binance' },
  { symbol: 'BINANCE:ETHUSDT', title: 'Ethereum / TetherUS · Binance', provider: 'Binance' },
  { symbol: 'BINANCE:SOLUSDT', title: 'Solana / TetherUS · Binance', provider: 'Binance' },
  { symbol: 'KRAKEN:GBPUSD', title: 'British Pound / US Dollar · Kraken', provider: 'Kraken' },
];

const DEFAULT_TIMEFRAMES = [
  { id: '1S', label: '1 Second' },
  { id: '15S', label: '15 Seconds' },
  { id: '1', label: '1 Minute' },
  { id: '5', label: '5 Minutes' },
  { id: '15', label: '15 Minutes' },
  { id: '60', label: '1 Hour' },
  { id: '240', label: '4 Hours' },
  { id: 'D', label: '1 Day' },
  { id: 'W', label: '1 Week' },
];

export function openCommandPalette() {
  window.dispatchEvent(new CustomEvent('noobchart:open-cmdk'));
}

/**
 * Global CMD+K / CTRL+K Command Palette.
 * Opens instantaneously without open/close animation per design-engineering standards.
 */
export function CommandPalette() {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    const onOpenEvt = () => {
      setQuery('');
      setOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('noobchart:open-cmdk', onOpenEvt);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('noobchart:open-cmdk', onOpenEvt);
    };
  }, []);

  if (!open) return null;

  const bridge = window.__ncChartBridge;
  const isChart = window.location.pathname.startsWith('/chart');
  const rawSymbols = bridge?.getSymbols?.();
  const allSymbols = Array.isArray(rawSymbols) && rawSymbols.length > 0 ? rawSymbols : DEFAULT_SYMBOLS;
  const qLower = query.trim().toLowerCase();
  const symbolItems = (qLower
    ? allSymbols.filter(
        (s) =>
          s.symbol.toLowerCase().includes(qLower) ||
          (s.title || '').toLowerCase().includes(qLower) ||
          (s.provider || '').toLowerCase().includes(qLower)
      )
    : allSymbols
  ).slice(0, 120);

  const goSymbol = (sym: string) => {
    setOpen(false);
    if (isChart && bridge?.setSymbol) {
      bridge.setSymbol(sym);
    } else {
      window.location.href = `/chart?symbol=${encodeURIComponent(sym)}`;
    }
  };

  const goTimeframe = (tf: string) => {
    setOpen(false);
    if (isChart && bridge?.setTimeframe) {
      bridge.setTimeframe(tf);
    } else {
      window.location.href = `/chart?tf=${encodeURIComponent(tf)}`;
    }
  };

  const runAction = (fn?: () => void, fallbackUrl?: string) => {
    setOpen(false);
    if (fn) fn();
    else if (fallbackUrl) window.location.href = fallbackUrl;
  };

  return (
    <div
      className="nc-cmdk-overlay nc-ui"
      role="dialog"
      aria-modal="true"
      aria-label="NoobChart Command Palette"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="nc-cmdk-dialog">
        <Command label="Command Menu" className="rounded-[14px] border-0 bg-transparent">
          <div className="relative flex items-center border-b border-[var(--border)]">
            <div className="min-w-0 flex-1 [&_div[data-slot='command-input-wrapper']]:h-12 [&_div[data-slot='command-input-wrapper']]:border-b-0 [&_input]:h-11 [&_input]:w-full [&_input]:outline-none">
              <CommandInput
                value={query}
                onValueChange={setQuery}
                placeholder="Search 1,900+ Pepperstone & crypto symbols, timeframes…"
                autoFocus
              />
            </div>
            <kbd className="mr-3 shrink-0 rounded border border-[var(--border)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--muted-foreground)]">ESC</kbd>
          </div>
          <CommandList className="max-h-[380px]">
            <CommandEmpty>No matching symbol or command found.</CommandEmpty>

            <CommandGroup heading="Workspace Actions">
              <CommandItem onSelect={() => runAction(bridge?.openIndicators, '/chart')}>
                <Activity className="size-4" />
                <span>Indicators &amp; Strategies</span>
                <CommandShortcut>Chart</CommandShortcut>
              </CommandItem>
              <CommandItem onSelect={() => runAction(bridge?.openReplay, '/chart?replay=1')}>
                <Play className="size-4" />
                <span>Toggle Bar Replay</span>
              </CommandItem>
              <CommandItem onSelect={() => runAction(bridge?.openAlerts, '/chart')}>
                <Bell className="size-4" />
                <span>Price Alerts</span>
              </CommandItem>
              <CommandItem onSelect={() => runAction(bridge?.openSettings, '/chart?settings=1')}>
                <Settings className="size-4" />
                <span>Appearance &amp; Grid Settings</span>
              </CommandItem>
              {isChart && (
                <CommandItem onSelect={() => runAction(bridge?.openVelaSettings)}>
                  <SlidersHorizontal className="size-4" />
                  <span>Canvas &amp; Chart Properties</span>
                </CommandItem>
              )}
              <CommandItem onSelect={() => runAction(bridge?.openPineEditor, '/chart')}>
                <Code2 className="size-4" />
                <span>Pine Script Editor</span>
              </CommandItem>
              <CommandItem onSelect={() => runAction(bridge?.openCsvImport, '/chart')}>
                <FileSpreadsheet className="size-4" />
                <span>Import Exness Ticks / OHLC CSV</span>
              </CommandItem>
              <CommandItem
                onSelect={() => {
                  setOpen(false);
                  window.dispatchEvent(new CustomEvent('noobchart:open-brokers'));
                }}
              >
                <Radio className="size-4" />
                <span>24/7 Brokers (Exness MT5 &amp; OANDA)</span>
              </CommandItem>
              <CommandItem
                onSelect={() => {
                  setOpen(false);
                  if (bridge?.toggleTheme) {
                    bridge.toggleTheme();
                  } else {
                    document.querySelector<HTMLButtonElement>('[data-theme-toggle], [data-chart-theme-toggle]')?.click();
                  }
                }}
              >
                <Moon className="size-4" />
                <span>Switch Dark / Light Theme</span>
              </CommandItem>
            </CommandGroup>

            <CommandSeparator />

            <CommandGroup heading="Symbols">
              {symbolItems.map((item) => (
                <CommandItem key={item.symbol} value={`${item.symbol} ${item.title || ''} ${item.provider || ''}`} onSelect={() => goSymbol(item.symbol)}>
                  <CandlestickChart className="size-4" />
                  <span className="font-medium">{item.symbol}</span>
                  {item.title && <span className="ml-2 truncate text-xs opacity-60">{item.title}</span>}
                </CommandItem>
              ))}
            </CommandGroup>

            <CommandSeparator />

            <CommandGroup heading="Timeframes">
              {DEFAULT_TIMEFRAMES.map((tf) => (
                <CommandItem key={tf.id} value={`timeframe ${tf.id} ${tf.label}`} onSelect={() => goTimeframe(tf.id)}>
                  <Clock className="size-4" />
                  <span>{tf.label}</span>
                  <CommandShortcut>{tf.id}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>

            <CommandSeparator />

            <CommandGroup heading="Navigation">
              <CommandItem onSelect={() => runAction(undefined, '/chart')}>
                <CandlestickChart className="size-4" />
                <span>Open Chart Terminal</span>
              </CommandItem>
              <CommandItem onSelect={() => runAction(undefined, '/markets')}>
                <Compass className="size-4" />
                <span>Markets Directory</span>
              </CommandItem>
              <CommandItem onSelect={() => runAction(undefined, '/')}>
                <Home className="size-4" />
                <span>Home Page</span>
              </CommandItem>
              <CommandItem onSelect={() => runAction(undefined, '/account')}>
                <User className="size-4" />
                <span>Manage Account &amp; Cloud Sync</span>
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </div>
    </div>
  );
}
