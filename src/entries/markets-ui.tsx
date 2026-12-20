import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { Search } from 'lucide-react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { GlobalToaster } from '@/components/GlobalToaster';
import { CommandPalette, openCommandPalette } from '@/components/CommandPalette';
import { LiveTickerNumber } from '@/components/LiveTickerNumber';

function MarketsEnhancementBar() {
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  const [btc, setBtc] = React.useState<number | null>(null);
  const [eth, setEth] = React.useState<number | null>(null);

  React.useEffect(() => {
    const toolbar = document.querySelector<HTMLElement>('.nc-markets-toolbar');
    if (toolbar) {
      let mount = toolbar.querySelector<HTMLElement>('[data-nc-markets-react]');
      if (!mount) {
        mount = document.createElement('div');
        mount.dataset.ncMarketsReact = '1';
        mount.className = 'nc-ui flex items-center gap-2';
        toolbar.appendChild(mount);
      }
      setSlot(mount);
    }

    let alive = true;
    const poll = async () => {
      try {
        const res = await fetch('https://api.binance.com/api/v3/ticker/price?symbols=%5B%22BTCUSDT%22,%22ETHUSDT%22%5D', {
          signal: AbortSignal.timeout(4500),
        });
        if (!res.ok || !alive) return;
        const rows = (await res.json()) as Array<{ symbol: string; price: string }>;
        const b = rows.find((r) => r.symbol === 'BTCUSDT');
        const e = rows.find((r) => r.symbol === 'ETHUSDT');
        if (b) setBtc(Number(b.price));
        if (e) setEth(Number(e.price));
      } catch {
        // Ignore transient network errors when polling live benchmark ticker
      }
    };
    void poll();
    const id = window.setInterval(poll, 6000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  if (!slot) return null;
  return createPortal(
    <div className="nc-ui flex flex-wrap items-center gap-2">
      <div className="hidden md:flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-xs">
        <span className="opacity-70">BTC</span>
        <LiveTickerNumber value={btc} className="font-semibold" throttleMs={2000} />
        <span className="opacity-30">|</span>
        <span className="opacity-70">ETH</span>
        <LiveTickerNumber value={eth} className="font-semibold" throttleMs={2000} />
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => openCommandPalette()}
        className="gap-1.5"
      >
        <Search className="size-3.5" />
        <span>Quick Jump (⌘K)</span>
      </Button>
    </div>,
    slot
  );
}

function MarketsChromeRoot() {
  return (
    <TooltipProvider delayDuration={350}>
      <GlobalToaster />
      <CommandPalette />
      <MarketsEnhancementBar />
    </TooltipProvider>
  );
}

function mountMarketsChrome() {
  if (document.getElementById('nc-react-markets-root')) return;
  const host = document.createElement('div');
  host.id = 'nc-react-markets-root';
  document.body.appendChild(host);
  createRoot(host).render(<MarketsChromeRoot />);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountMarketsChrome, { once: true });
} else {
  mountMarketsChrome();
}
