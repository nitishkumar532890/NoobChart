import * as React from 'react';
import { createPortal } from 'react-dom';
import { Switch } from '@/components/ui/switch';

/**
 * Mounts a TradingView-style sliding shadcn/Radix Switch inside the
 * `[data-chart-theme-toggle]` menu row, synced via `aria-checked`.
 */
export function ThemeMenuSwitch() {
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  const [isDark, setIsDark] = React.useState<boolean>(() =>
    typeof document !== 'undefined' ? document.documentElement.dataset.theme !== 'light' : true
  );

  React.useEffect(() => {
    const toggleBtn = document.querySelector<HTMLElement>('[data-chart-theme-toggle]');
    if (!toggleBtn) return;

    let stateEl = toggleBtn.querySelector<HTMLElement>('.nc-theme-state');
    if (!stateEl) {
      stateEl = document.createElement('span');
      stateEl.className = 'nc-theme-state';
      toggleBtn.appendChild(stateEl);
    }
    setSlot(stateEl);

    const sync = () => {
      const checked = toggleBtn.getAttribute('aria-checked');
      if (checked === 'true' || checked === 'false') {
        setIsDark(checked === 'true');
      } else {
        setIsDark(document.documentElement.dataset.theme !== 'light');
      }
    };
    sync();

    const obs = new MutationObserver(sync);
    obs.observe(toggleBtn, { attributes: true, attributeFilter: ['aria-checked'] });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleBtn.click();
      }
    };
    toggleBtn.addEventListener('keydown', onKey);

    return () => {
      obs.disconnect();
      toggleBtn.removeEventListener('keydown', onKey);
    };
  }, []);

  if (!slot) return null;

  return createPortal(
    <span className="nc-ui inline-flex items-center">
      <Switch
        checked={isDark}
        tabIndex={-1}
        aria-hidden="true"
        className="pointer-events-none h-[18px] w-[32px] border-0 shadow-inner transition-colors data-[state=checked]:bg-[#2962ff] data-[state=unchecked]:bg-[#b2b5be] dark:data-[state=unchecked]:bg-[#434651] [&_[data-slot=switch-thumb]]:size-[14px] [&_[data-slot=switch-thumb]]:bg-white [&_[data-slot=switch-thumb]]:shadow-sm [&_[data-slot=switch-thumb]]:data-[state=checked]:translate-x-[15px] [&_[data-slot=switch-thumb]]:data-[state=unchecked]:translate-x-[2px]"
      />
    </span>,
    slot
  );
}
