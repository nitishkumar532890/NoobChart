import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { TooltipProvider } from '@/components/ui/tooltip';
import { GlobalToaster } from '@/components/GlobalToaster';
import { CommandPalette } from '@/components/CommandPalette';

function AuthChromeRoot() {
  return (
    <TooltipProvider delayDuration={350}>
      <GlobalToaster />
      <CommandPalette />
    </TooltipProvider>
  );
}

function mountAuthChrome() {
  if (document.getElementById('nc-react-auth-root')) return;
  const host = document.createElement('div');
  host.id = 'nc-react-auth-root';
  document.body.appendChild(host);
  createRoot(host).render(<AuthChromeRoot />);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountAuthChrome, { once: true });
} else {
  mountAuthChrome();
}
