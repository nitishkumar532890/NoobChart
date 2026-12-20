import * as React from 'react';
import { RefreshCw, Radio } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

interface BrokerStatus {
  ctrader?: {
    configured: boolean;
    connected: boolean;
    env: string;
    brokerTitleShort: string;
    traderLogin: string | number | null;
    symbolCount: number;
    quoteCount: number;
    lastTickAt: number | null;
    lastError: string | null;
    brokers?: Array<{
      brokerKey: string;
      brokerTitleShort: string;
      traderLogin: string | number | null;
      connected: boolean;
      symbolCount: number;
    }>;
  };
  india?: {
    connected: boolean;
    symbolCount: number;
    quoteCount: number;
  };
}

export function openBrokerDialog() {
  window.dispatchEvent(new CustomEvent('noobchart:open-brokers'));
}

export function BrokerDialog() {
  const [open, setOpen] = React.useState(false);
  const [status, setStatus] = React.useState<BrokerStatus | null>(null);
  const [loading, setLoading] = React.useState(false);

  const loadStatus = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/brokers/status', { signal: AbortSignal.timeout(4000) });
      if (res.ok) setStatus(await res.json());
    } catch {
      setStatus(null);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    const onOpen = () => {
      setOpen(true);
      void loadStatus();
    };
    window.addEventListener('noobchart:open-brokers', onOpen);
    return () => window.removeEventListener('noobchart:open-brokers', onOpen);
  }, [loadStatus]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Radio className="size-4 text-emerald-400" />
            <span>Live Broker Feeds (cTrader, India NSE &amp; Crypto)</span>
          </DialogTitle>
          <DialogDescription>
            Real-time Open API tick streams and historical OHLC connected directly to NoobChart.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs">
          <div className="rounded-lg border border-border/70 bg-muted/30 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-sm">cTrader Brokers (Pepperstone / IC Markets / BlackBull)</span>
              <div className="flex items-center gap-2">
                <span className={status?.ctrader?.connected ? 'text-emerald-400 font-medium' : 'text-muted-foreground'}>
                  {status?.ctrader?.connected
                    ? `${status.ctrader.brokers?.length || 1} connected`
                    : status?.ctrader?.configured
                      ? status.ctrader.lastError || 'Connecting...'
                      : 'Not configured'}
                </span>
                <Button type="button" size="sm" variant="ghost" onClick={() => void loadStatus()} disabled={loading}>
                  <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
                </Button>
              </div>
            </div>
            {status?.ctrader?.brokers?.length ? (
              <div className="space-y-1 text-[11px]">
                {status.ctrader.brokers.map((b) => (
                  <div key={b.brokerKey} className="flex items-center justify-between rounded bg-background/50 px-2 py-1">
                    <span className="font-medium">{b.brokerTitleShort} (#{b.traderLogin})</span>
                    <span className={b.connected ? 'text-emerald-400' : 'text-muted-foreground'}>
                      {b.connected ? `Live · ${b.symbolCount} pairs` : 'Offline'}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-2 pt-1">
              <p className="text-muted-foreground">
                Search <code className="px-1 py-0.5 rounded bg-muted">PEPPERSTONE:</code>, <code className="px-1 py-0.5 rounded bg-muted">ICMARKETS:</code>, <code className="px-1 py-0.5 rounded bg-muted">BLACKBULL:</code>.
              </p>
              <a
                href="/api/ctrader/oauth/start"
                className="shrink-0 rounded border border-border px-2 py-1 text-[11px] font-medium hover:bg-accent"
              >
                Re-link All cTrader Accs
              </a>
            </div>
          </div>

          <div className="rounded-lg border border-border/70 bg-muted/30 p-3 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-sm">India NSE / Bank Nifty (Yahoo Finance)</span>
              <span className="text-emerald-400 font-medium">
                Active ({status?.india?.symbolCount ?? 30} core + any .NS)
              </span>
            </div>
            <p className="text-muted-foreground">
              Use <code className="px-1 py-0.5 rounded bg-muted">INDIA:BANKNIFTY</code>, <code className="px-1 py-0.5 rounded bg-muted">INDIA:NIFTY50</code>, or <code className="px-1 py-0.5 rounded bg-muted">INDIA:RELIANCE</code>.
            </p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
