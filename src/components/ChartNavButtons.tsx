import * as React from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Minus, Plus, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface NavAction {
  nav: 'out' | 'in' | 'left' | 'right' | 'reset';
  label: string;
  group: 1 | 2 | 3;
  Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}

const NAV_ACTIONS: NavAction[] = [
  { nav: 'out', label: 'Zoom Out', group: 1, Icon: Minus },
  { nav: 'in', label: 'Zoom In', group: 1, Icon: Plus },
  { nav: 'left', label: 'Scroll Left', group: 2, Icon: ChevronLeft },
  { nav: 'right', label: 'Scroll Right', group: 2, Icon: ChevronRight },
  { nav: 'reset', label: 'Reset Chart View (Alt+R)', group: 3, Icon: RotateCcw },
];

/**
 * Replaces the 5 floating chart navigation buttons (-, +, <, >, reset) inside
 * `.nc-chart-nav` with uniform shadcn/ui Buttons + Lucide icons + Tooltips while
 * preserving `drawing-studio.js` delegated click/zoom/pan physics cleanly.
 */
const StaticNavButtons = React.memo(function StaticNavButtons() {
  const staticGroups: Array<1 | 2> = [1, 2];
  return (
    <>
      {staticGroups.map((g) => (
        <div key={g} className="inline-flex items-center gap-1">
          {NAV_ACTIONS.filter((a) => a.group === g).map(({ nav, label, Icon }) => (
            <Tooltip key={nav}>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  data-nav={nav}
                  aria-label={label}
                  className="nc-nav-btn !h-7 !w-7 rounded-[7px] border border-[var(--c-border-strong,var(--border))] bg-[var(--c-surface,var(--card))] text-[var(--c-text,var(--foreground))] shadow-[0_2px_6px_rgba(0,0,0,0.18)] transition-[transform,background-color,border-color] duration-150 hover:bg-[var(--c-surface-2,var(--secondary))] active:scale-[0.95]"
                >
                  <Icon className="size-4" strokeWidth={2.35} />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={6}>
                {label}
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
      ))}
    </>
  );
});

const ResetNavAction = NAV_ACTIONS[4];

export const ChartNavButtons = React.memo(function ChartNavButtons() {
  const [navEl, setNavEl] = React.useState<HTMLElement | null>(null);
  const [atReset, setAtReset] = React.useState<boolean>(() => {
    try {
      return window.__ncChartBridge?.isAtResetPosition?.() ?? true;
    } catch {
      return true;
    }
  });

  React.useEffect(() => {
    const syncReset = () => {
      try {
        const next = window.__ncChartBridge?.isAtResetPosition?.() ?? true;
        setAtReset((prev) => (prev === next ? prev : next));
      } catch {
        setAtReset((prev) => (prev === true ? prev : true));
      }
    };

    const bindNav = () => {
      const el = document.querySelector<HTMLElement>('.nc-chart-nav');
      if (!el) return false;
      el.innerHTML = '';
      setNavEl((prev) => (prev === el ? prev : el));
      syncReset();
      return true;
    };

    window.addEventListener('noobchart:nav-reset-sync', syncReset);
    let obs: MutationObserver | null = null;
    if (!bindNav()) {
      obs = new MutationObserver(() => {
        if (bindNav()) {
          obs?.disconnect();
          obs = null;
        }
      });
      obs.observe(document.body, { childList: true, subtree: true });
    }
    return () => {
      window.removeEventListener('noobchart:nav-reset-sync', syncReset);
      obs?.disconnect();
    };
  }, []);

  if (!navEl) return null;

  const ResetIcon = ResetNavAction.Icon;

  return createPortal(
    <div className="nc-ui inline-flex items-center gap-2.5">
      <StaticNavButtons />
      <div hidden={atReset} className="nc-nav-group inline-flex items-center gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon"
              data-nav={ResetNavAction.nav}
              hidden={atReset}
              aria-label={ResetNavAction.label}
              className="nc-nav-btn !h-7 !w-7 rounded-[7px] border border-[var(--c-border-strong,var(--border))] bg-[var(--c-surface,var(--card))] text-[var(--c-text,var(--foreground))] shadow-[0_2px_6px_rgba(0,0,0,0.18)] transition-[transform,background-color,border-color] duration-150 hover:bg-[var(--c-surface-2,var(--secondary))] active:scale-[0.95]"
            >
              <ResetIcon className="size-4" strokeWidth={2.35} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {ResetNavAction.label}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>,
    navEl
  );
});
