import * as React from 'react';
import { createPortal } from 'react-dom';
import { Popover } from '@base-ui/react/popover';
import { AppWindow, ExternalLink, Plus, X } from 'lucide-react';

interface TabItem {
  id: string;
  title: string;
  symbol?: string;
  timeframe?: string;
  persistKey?: string;
  globalSync?: boolean;
}

interface TabsSnapshot {
  activeTabId: string;
  tabs: TabItem[];
}

function shortSym(sym?: string) {
  if (!sym) return '';
  const clean = sym.includes(':') ? sym.split(':').pop() || sym : sym;
  return clean.slice(0, 14);
}

export const WorkspaceTabStrip = React.memo(function WorkspaceTabStrip() {
  const [hostEl, setHostEl] = React.useState<HTMLElement | null>(null);
  const [snap, setSnap] = React.useState<TabsSnapshot>(() => {
    const raw = window.__ncChartBridge?.getTabsState?.();
    return raw || { activeTabId: 'tab-1', tabs: [{ id: 'tab-1', title: 'Tab 1', globalSync: true }] };
  });
  const [menuOpen, setMenuOpen] = React.useState(false);

  const syncFromBridge = React.useCallback(() => {
    const raw = window.__ncChartBridge?.getTabsState?.();
    if (raw && Array.isArray(raw.tabs)) {
      setSnap((prev) => {
        if (
          prev.activeTabId === raw.activeTabId &&
          prev.tabs.length === raw.tabs.length &&
          prev.tabs.every(
            (t, i) =>
              t.id === raw.tabs[i].id &&
              t.title === raw.tabs[i].title &&
              t.symbol === raw.tabs[i].symbol &&
              t.timeframe === raw.tabs[i].timeframe &&
              t.globalSync === raw.tabs[i].globalSync
          )
        ) {
          return prev;
        }
        return { activeTabId: raw.activeTabId, tabs: [...raw.tabs] };
      });
    }
  }, []);

  React.useEffect(() => {
    const attach = () => {
      const el = document.querySelector<HTMLElement>('[data-nc-tab-strip-host]');
      if (!el) return false;
      setHostEl(el);
      return true;
    };
    if (!attach()) {
      const obs = new MutationObserver(() => {
        if (attach()) obs.disconnect();
      });
      obs.observe(document.body, { childList: true, subtree: true });
      return () => obs.disconnect();
    }
  }, []);

  React.useEffect(() => {
    syncFromBridge();
    window.addEventListener('noobchart:tabs-changed', syncFromBridge);
    window.addEventListener('noobchart:appearance-changed', syncFromBridge);
    window.addEventListener('noobchart:global-sync-changed', syncFromBridge);
    return () => {
      window.removeEventListener('noobchart:tabs-changed', syncFromBridge);
      window.removeEventListener('noobchart:appearance-changed', syncFromBridge);
      window.removeEventListener('noobchart:global-sync-changed', syncFromBridge);
    };
  }, [syncFromBridge]);

  const strip = (
    <div className="nc-ui flex w-full items-center gap-1 overflow-x-auto no-scrollbar" data-nc-tab-strip>
      <div className="flex items-center gap-1 min-w-0">
        {snap.tabs.map((tab, idx) => {
          const active = tab.id === snap.activeTabId;
          const symLabel = shortSym(tab.symbol);
          return (
            <div
              key={tab.id}
              data-nc-tab-id={tab.id}
              data-active={active ? '1' : '0'}
              onClick={() => window.__ncChartBridge?.switchTab?.(tab.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                window.__ncChartBridge?.popOutTab?.(tab.id);
              }}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  window.__ncChartBridge?.switchTab?.(tab.id);
                }
              }}
              className={`group inline-flex h-[24px] max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                active
                  ? 'border-[var(--c-border-strong,var(--border))] bg-[var(--c-surface-2,var(--accent))] text-[var(--c-text,var(--foreground))] shadow-xs'
                  : 'border-transparent bg-transparent text-[var(--c-muted,var(--muted-foreground))] hover:bg-[var(--c-surface-2,var(--accent))]/60 hover:text-[var(--c-text,var(--foreground))]'
              }`}
            >
              <span className="truncate font-semibold">{tab.title || `Tab ${idx + 1}`}</span>
              {symLabel ? (
                <span className="truncate text-[10px] font-mono opacity-65">{symLabel}</span>
              ) : null}
              {tab.globalSync ? (
                <span
                  title="Global Sync ON"
                  className="inline-block size-1.5 shrink-0 rounded-full bg-emerald-500"
                />
              ) : null}
              <button
                type="button"
                title="Pop out into new window"
                aria-label={`Pop out ${tab.title || `Tab ${idx + 1}`}`}
                data-nc-tab-popout={tab.id}
                onClick={(e) => {
                  e.stopPropagation();
                  window.__ncChartBridge?.popOutTab?.(tab.id);
                }}
                className="ml-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded opacity-0 transition-opacity group-hover:opacity-75 hover:!opacity-100 hover:bg-black/10 dark:hover:bg-white/10"
              >
                <ExternalLink className="size-2.5" strokeWidth={2.1} />
              </button>
              {snap.tabs.length > 1 ? (
                <button
                  type="button"
                  title="Close tab"
                  aria-label={`Close ${tab.title || `Tab ${idx + 1}`}`}
                  data-nc-tab-close={tab.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    window.__ncChartBridge?.closeTab?.(tab.id);
                  }}
                  className="inline-flex size-4 shrink-0 items-center justify-center rounded opacity-65 transition-opacity hover:opacity-100 hover:bg-black/10 dark:hover:bg-white/10"
                >
                  <X className="size-2.5" strokeWidth={2.2} />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <Popover.Trigger
          render={
            <button
              type="button"
              aria-label="New tab or window"
              title="New tab or window"
              data-nc-tab-plus
              className="inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-md text-[var(--c-muted,var(--muted-foreground))] transition-colors hover:bg-[var(--c-surface-2,var(--accent))] hover:text-[var(--c-text,var(--foreground))]"
            />
          }
        >
          <Plus className="size-3.5" strokeWidth={2.2} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="bottom" align="start" sideOffset={4} className="z-[2147483150]">
            <Popover.Popup
              data-nc-tab-plus-menu
              className="nc-ui w-44 rounded-lg border border-[var(--border)] bg-[var(--popover)] p-1 text-[var(--popover-foreground)] shadow-xl outline-none transition-[transform,opacity] duration-120 ease-[cubic-bezier(0.23,1,0.32,1)] data-[starting-style]:scale-[0.96] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.96] data-[ending-style]:opacity-0"
              style={{ transformOrigin: 'var(--transform-origin)' }}
            >
              <button
                type="button"
                data-nc-action-new-tab
                onClick={() => {
                  setMenuOpen(false);
                  window.__ncChartBridge?.newTab?.();
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium transition-colors hover:bg-[var(--accent)] hover:text-[var(--accent-foreground)]"
              >
                <Plus className="size-3.5 opacity-80" strokeWidth={2} />
                <span>New Tab</span>
              </button>
              <button
                type="button"
                data-nc-action-new-window
                onClick={() => {
                  setMenuOpen(false);
                  window.__ncChartBridge?.newWindow?.();
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium transition-colors hover:bg-[var(--accent)] hover:text-[var(--accent-foreground)]"
              >
                <AppWindow className="size-3.5 opacity-80" strokeWidth={2} />
                <span>New Window</span>
              </button>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );

  return hostEl ? createPortal(strip, hostEl) : null;
});
