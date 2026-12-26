import * as React from 'react';
import { toast } from 'sonner';
import { Toaster } from '@/components/ui/sonner';

declare global {
  interface Window {
    __ncSonnerToast?: (message: string, kind?: string, durationMs?: number, toastOpts?: { alertHit?: boolean; force?: boolean } | null) => void;
    __ncChartBridge?: NoobChartBridge;
  }
}

export interface NoobChartBridge {
  getSymbol?: () => string;
  getTimeframe?: () => string;
  getTimeframes?: () => string[];
  getSymbols?: () => Array<{ symbol: string; title?: string; provider?: string }>;
  setSymbol?: (symbol: string) => void;
  setTimeframe?: (tf: string) => void;
  openIndicators?: () => void;
  openSettings?: () => void;
  openVelaSettings?: () => void;
  openAlerts?: () => void;
  openReplay?: () => void;
  openPineEditor?: () => void;
  openCsvImport?: () => void;
  toggleTheme?: () => void;
  getLatestQuote?: () => { symbol: string; price: number | null; status?: string } | null;
  getGridVisible?: () => boolean;
  setGridVisible?: (visible: boolean) => void;
  isAtResetPosition?: () => boolean;
  resetView?: () => boolean | void;
  getGlobalSync?: () => boolean;
  setGlobalSync?: (enabled: boolean) => boolean;
  getLayoutDrawingsSync?: () => boolean;
  getTabsState?: () => {
    activeTabId: string;
    nextIndex?: number;
    tabs: Array<{
      id: string;
      title: string;
      symbol?: string;
      timeframe?: string;
      persistKey?: string;
      globalSync?: boolean;
    }>;
  };
  newTab?: () => unknown;
  switchTab?: (tabId: string) => unknown;
  closeTab?: (tabId: string) => unknown;
  popOutTab?: (tabId: string) => unknown;
  newWindow?: () => unknown;
}

export function GlobalToaster() {
  React.useEffect(() => {
    window.__ncSonnerToast = (message: string, kind = 'info', durationMs = 3400, toastOpts = null) => {
      if (!message) return;
      const isError = kind === 'error';
      const isAlertHit = Boolean(toastOpts && (toastOpts.alertHit || toastOpts.force));
      if (!isError && !isAlertHit) return;
      const opts = { duration: durationMs };
      if (kind === 'success') toast.success(message, opts);
      else if (kind === 'error') toast.error(message, opts);
      else if (kind === 'warning') toast.warning(message, opts);
      else toast.info(message, opts);
    };
    return () => {
      delete window.__ncSonnerToast;
    };
  }, []);

  return <Toaster position="bottom-right" richColors closeButton visibleToasts={4} />;
}
