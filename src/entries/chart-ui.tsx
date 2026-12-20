import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { TooltipProvider } from '@/components/ui/tooltip';
import { GlobalToaster } from '@/components/GlobalToaster';
import { CommandPalette } from '@/components/CommandPalette';
import { TerminalQuickBar } from '@/components/TerminalQuickBar';
import { WorkspaceTabStrip } from '@/components/WorkspaceTabStrip';
import { ThemeMenuSwitch } from '@/components/ThemeMenuSwitch';
import { ChartNavButtons } from '@/components/ChartNavButtons';
import { MenuLucideIcons } from '@/components/MenuLucideIcons';
import { WatchlistPanel } from '@/components/WatchlistPanel';
import { BrokerDialog } from '@/components/BrokerDialog';
import { SymbolSearchModal } from '@/components/SymbolSearchModal';
import { TimeframeQuickModal } from '@/components/TimeframeQuickModal';
import { AlertDialog } from '@/components/AlertDialog';
import { IndicatorsModal } from '@/components/IndicatorsModal';

function ChartChromeRoot() {
  return (
    <TooltipProvider delayDuration={350}>
      <GlobalToaster />
      <CommandPalette />
      <SymbolSearchModal />
      <TimeframeQuickModal />
      <IndicatorsModal />
      <AlertDialog />
      <BrokerDialog />
      <WorkspaceTabStrip />
      <TerminalQuickBar />
      <ThemeMenuSwitch />
      <MenuLucideIcons />
      <ChartNavButtons />
      <WatchlistPanel />
    </TooltipProvider>
  );
}

function mountChartChrome() {
  if (document.getElementById('nc-react-chart-root')) return;
  const host = document.createElement('div');
  host.id = 'nc-react-chart-root';
  document.body.appendChild(host);
  createRoot(host).render(<ChartChromeRoot />);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountChartChrome, { once: true });
} else {
  mountChartChrome();
}
