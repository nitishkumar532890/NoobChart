import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { TooltipProvider } from '@/components/ui/tooltip';
import { GlobalToaster } from '@/components/GlobalToaster';
import { CommandPalette } from '@/components/CommandPalette';
import { HomeShowcaseEnhancements } from '@/components/HomeShowcaseEnhancements';
import { MobileActionDrawer } from '@/components/MobileActionDrawer';

function HomeChromeRoot() {
  const [mobileOpen, setMobileOpen] = React.useState(false);

  React.useEffect(() => {
    const toggleBtn = document.querySelector<HTMLButtonElement>('[data-mobile-toggle]');
    if (!toggleBtn) return;
    const onClick = (e: MouseEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      setMobileOpen((prev) => !prev);
    };
    toggleBtn.addEventListener('click', onClick, true);
    return () => toggleBtn.removeEventListener('click', onClick, true);
  }, []);

  return (
    <TooltipProvider delayDuration={350}>
      <GlobalToaster />
      <CommandPalette />
      <HomeShowcaseEnhancements />
      <MobileActionDrawer open={mobileOpen} onOpenChange={setMobileOpen} title="NoobChart Menu" />
    </TooltipProvider>
  );
}

function mountHomeChrome() {
  if (document.getElementById('nc-react-home-root')) return;
  const host = document.createElement('div');
  host.id = 'nc-react-home-root';
  document.body.appendChild(host);
  createRoot(host).render(<HomeChromeRoot />);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountHomeChrome, { once: true });
} else {
  mountHomeChrome();
}
