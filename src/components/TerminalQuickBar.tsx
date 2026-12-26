import * as React from 'react';
import { createPortal } from 'react-dom';
import { Popover } from '@base-ui/react/popover';
import {
  Activity,
  Bell,
  Code2,
  Globe,
  Menu,
  Moon,
  Play,
  Search,
  Settings,
  SlidersHorizontal,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { openCommandPalette } from '@/components/CommandPalette';
import { MobileActionDrawer } from '@/components/MobileActionDrawer';
import { syncPillState } from '../../chart/sync-status.js';

const SYNC_DOT_CLASS = {
  amber: 'bg-amber-500',
  emerald: 'bg-emerald-500',
  dim: 'bg-current opacity-40',
} as const;

/**
 * Lightweight quick-access controls mounted cleanly inside `.vela-topbar-right` (via portal)
 * without obstructing candles or competing with Vela's canvas RAF loop.
 */
export const TerminalQuickBar = React.memo(function TerminalQuickBar() {
  const [slotEl, setSlotEl] = React.useState<HTMLElement | null>(null);
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [gridOn, setGridOn] = React.useState(true);
  const [globalSyncOn, setGlobalSyncOn] = React.useState(true);
  const [layoutSyncOn, setLayoutSyncOn] = React.useState(false);
  const readCloud = () => (window as Window & {__ncDrawingCloudState?: () => string}).__ncDrawingCloudState?.() ?? '';
  const [cloud, setCloud] = React.useState(readCloud);
  React.useEffect(() => {
    const refresh = () => setCloud(readCloud());
    window.addEventListener('noobchart:cloud-state', refresh);
    window.addEventListener('storage', refresh);
    refresh();
    return () => {
      window.removeEventListener('noobchart:cloud-state', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  const attach = React.useCallback(() => {
    const rightBar = document.querySelector<HTMLElement>('.vela-topbar-right');
    if (!rightBar) {
      setSlotEl((prev) => (prev && prev.isConnected ? prev : null));
      return false;
    }
    let host = rightBar.querySelector<HTMLElement>('[data-nc-topbar-react-slot]');
    if (!host) {
      host = document.createElement('div');
      host.dataset.ncTopbarReactSlot = '1';
      host.className = 'nc-ui inline-flex items-center gap-1.5 mr-1';
      rightBar.prepend(host);
    }
    setSlotEl((prev) => (prev === host ? prev : host));
    return true;
  }, []);

  const syncGridState = React.useCallback(() => {
    const b = window.__ncChartBridge;
    if (!b) return;
    if (typeof b.getGridVisible === 'function') {
      const gv = b.getGridVisible();
      setGridOn((prev) => (prev === gv ? prev : gv));
    }
    if (typeof b.getGlobalSync === 'function') {
      const gs = Boolean(b.getGlobalSync());
      setGlobalSyncOn((prev) => (prev === gs ? prev : gs));
    }
    if (typeof b.getLayoutDrawingsSync === 'function') {
      const ls = b.getLayoutDrawingsSync() === true;
      setLayoutSyncOn((prev) => (prev === ls ? prev : ls));
    }
  }, []);

  React.useEffect(() => {
    syncGridState();
    let obs: MutationObserver | null = null;
    const ensureAttached = () => {
      if (attach()) {
        if (obs) {
          obs.disconnect();
          obs = null;
        }
        return true;
      }
      if (!obs) {
        obs = new MutationObserver(() => {
          if (attach() && obs) {
            obs.disconnect();
            obs = null;
          }
        });
        obs.observe(document.body, { childList: true, subtree: true });
      }
      return false;
    };
    ensureAttached();
    const onWorkspaceOrTab = () => {
      ensureAttached();
      syncGridState();
    };
    // The event fires while a new workspace is still being built (source "boot"), before the
    // bridge sees it, so its `active` flag is the layout state; the bridge is read otherwise.
    const onDrawingsSync = (e: Event) => {
      const active = (e as CustomEvent<{ active?: unknown } | null>).detail?.active;
      if (typeof active === 'boolean') setLayoutSyncOn((prev) => (prev === active ? prev : active));
      else syncGridState();
    };
    window.addEventListener('noobchart:workspace-mounted', onWorkspaceOrTab);
    window.addEventListener('noobchart:tabs-changed', onWorkspaceOrTab);
    window.addEventListener('noobchart:appearance-changed', syncGridState);
    window.addEventListener('noobchart:cloud-hydrated', syncGridState);
    window.addEventListener('noobchart:global-sync-changed', syncGridState);
    window.addEventListener('noobchart:drawings-sync-changed', onDrawingsSync);
    window.addEventListener('storage', syncGridState);
    return () => {
      obs?.disconnect();
      window.removeEventListener('noobchart:workspace-mounted', onWorkspaceOrTab);
      window.removeEventListener('noobchart:tabs-changed', onWorkspaceOrTab);
      window.removeEventListener('noobchart:appearance-changed', syncGridState);
      window.removeEventListener('noobchart:cloud-hydrated', syncGridState);
      window.removeEventListener('noobchart:global-sync-changed', syncGridState);
      window.removeEventListener('noobchart:drawings-sync-changed', onDrawingsSync);
      window.removeEventListener('storage', syncGridState);
    };
  }, [attach, syncGridState]);

  const pill = syncPillState({ globalSync: globalSyncOn, layoutSync: layoutSyncOn, cloud });

  const bar = (
    <div className="nc-ui inline-flex items-center gap-1">

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              const next = !globalSyncOn;
              setGlobalSyncOn(next);
              window.__ncChartBridge?.setGlobalSync?.(next);
            }}
            className={`h-7 gap-1.5 rounded-md border px-2 text-[11px] font-medium active:scale-[0.97] ${
              globalSyncOn
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/15'
                : 'border-[var(--c-border,var(--border))] !bg-transparent !text-[var(--c-text-muted,var(--muted-foreground))] hover:!bg-[var(--c-surface-2,var(--accent))]'
            }`}
            aria-label={pill.ariaLabel}
            aria-pressed={globalSyncOn}
            data-nc-global-sync-pill
          >
            <Globe className="size-3.5" strokeWidth={2} />
            <span className="hidden md:inline">{pill.label}</span>
            <span
              className={`size-1.5 rounded-full ${SYNC_DOT_CLASS[pill.dot]}`}
              aria-hidden="true"
            />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {pill.tooltip.map((line, i) => (
            <React.Fragment key={i}>
              {i > 0 && <br />}
              {i === 0 && pill.tooltip.length > 1 ? <strong>{line}</strong> : line}
            </React.Fragment>
          ))}
        </TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => openCommandPalette()}
            className="h-7 gap-1.5 rounded-md border border-[var(--c-border,var(--border))] !bg-transparent px-2 text-[11px] font-medium !text-[var(--c-text,var(--foreground))] hover:!bg-[var(--c-surface-2,var(--accent))]"
            aria-label="Open command palette (Cmd+K)"
            data-nc-cmdk-trigger
          >
            <Search className="size-3.5 opacity-80" strokeWidth={2} />
            <span className="hidden sm:inline">Search</span>
            <kbd className="hidden md:inline-block rounded bg-[var(--c-surface-2,var(--muted))] px-1 text-[10px] font-mono opacity-75">⌘K</kbd>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">Command Palette (⌘K / Ctrl+K)</TooltipContent>
      </Tooltip>

      <Popover.Root onOpenChange={(open) => { if (open) syncGridState(); }}>
        <Popover.Trigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Quick terminal controls"
              title="Quick controls"
              data-nc-quick-controls
              className="h-7 w-7 rounded-md !bg-transparent !text-[var(--c-text,var(--foreground))] hover:!bg-[var(--c-surface-2,var(--accent))] active:scale-[0.97]"
            />
          }
        >
          <SlidersHorizontal className="size-3.5 opacity-85" strokeWidth={2} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="bottom" align="end" sideOffset={6} className="z-[2147483100]">
            <Popover.Popup
              className="nc-ui w-64 rounded-xl border border-[var(--border)] bg-[var(--popover)] p-3 text-[var(--popover-foreground)] shadow-xl outline-none transition-[transform,opacity] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] data-[starting-style]:scale-[0.96] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.96] data-[ending-style]:opacity-0"
              style={{ transformOrigin: 'var(--transform-origin)' }}
            >
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold tracking-tight">Terminal Controls</span>
                <span className="text-[10px] font-mono opacity-60">60fps</span>
              </div>

              <div className="flex items-center justify-between py-1.5">
                <label htmlFor="nc-quick-grid" className="text-xs font-medium cursor-pointer">
                  Chart Grid Lines
                </label>
                <Switch
                  id="nc-quick-grid"
                  checked={gridOn}
                  onCheckedChange={(checked) => {
                    setGridOn(checked);
                    window.__ncChartBridge?.setGridVisible?.(checked);
                  }}
                />
              </div>

              <div className="flex items-center justify-between py-1.5">
                <label htmlFor="nc-quick-global-sync" className="text-xs font-medium cursor-pointer">
                  Global Sync
                </label>
                <Switch
                  id="nc-quick-global-sync"
                  data-nc-global-sync-switch
                  checked={globalSyncOn}
                  onCheckedChange={(checked) => {
                    setGlobalSyncOn(checked);
                    window.__ncChartBridge?.setGlobalSync?.(checked);
                  }}
                />
              </div>

              {cloud && <div className="mt-1 text-xs text-muted-foreground" role="status">
                <div>{globalSyncOn ? 'Same symbol in all tabs and layouts' : 'Separate drawings for each tab'}</div>
                <div className="mt-1 font-medium">{cloud === 'Local only' ? 'Saved locally · Sign in for cloud sync' : cloud}</div>
              </div>}
              <Separator className="my-2" />

              <div className="grid grid-cols-2 gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 justify-start gap-1.5 text-xs"
                  onClick={() => window.__ncChartBridge?.openIndicators?.()}
                >
                  <Activity className="size-3.5" />
                  Indicators
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 justify-start gap-1.5 text-xs"
                  onClick={() => window.__ncChartBridge?.openAlerts?.()}
                >
                  <Bell className="size-3.5" />
                  Alerts
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 justify-start gap-1.5 text-xs"
                  onClick={() => window.__ncChartBridge?.openReplay?.()}
                >
                  <Play className="size-3.5" />
                  Replay
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 justify-start gap-1.5 text-xs"
                  onClick={() => window.__ncChartBridge?.openPineEditor?.()}
                >
                  <Code2 className="size-3.5" />
                  Pine Script
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 justify-start gap-1.5 text-xs"
                  onClick={() => window.__ncChartBridge?.openSettings?.()}
                >
                  <Settings className="size-3.5" />
                  Settings
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 justify-start gap-1.5 text-xs"
                  onClick={() => window.__ncChartBridge?.toggleTheme?.()}
                >
                  <Moon className="size-3.5" />
                  Theme
                </Button>
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>

      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={() => setDrawerOpen(true)}
        className="h-7 w-7 sm:hidden"
        aria-label="Open navigation sheet"
      >
        <Menu className="size-4" />
      </Button>
    </div>
  );

  return (
    <>
      {slotEl ? createPortal(bar, slotEl) : null}
      <MobileActionDrawer open={drawerOpen} onOpenChange={setDrawerOpen} title="Chart Quick Menu" />
    </>
  );
});
