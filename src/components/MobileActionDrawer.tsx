import * as React from 'react';
import { Drawer } from 'vaul';
import { CandlestickChart, Compass, Layers, LogIn, Moon, Play, Search, Sparkles, User, UserPlus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { openCommandPalette } from '@/components/CommandPalette';

interface MobileActionDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
}

/**
 * Swipeable bottom sheet drawer using Vaul (verified React 19 compatible).
 * Uses hardware-accelerated gestures and data-vaul-no-drag on interactive controls.
 */
export function MobileActionDrawer({
  open,
  onOpenChange,
  title = 'NoobChart Navigation',
}: MobileActionDrawerProps) {
  const triggerAuth = (mode: 'signin' | 'signup') => {
    onOpenChange(false);
    const btn = document.querySelector<HTMLButtonElement>(`[data-open-auth="${mode}"]`);
    if (btn) btn.click();
    else window.location.href = mode === 'signup' ? '/signup' : '/login';
  };

  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange}>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-[2147483100] bg-black/55 backdrop-blur-[2px]" />
        <Drawer.Content className="nc-ui fixed inset-x-0 bottom-0 z-[2147483150] mt-24 flex max-h-[85dvh] flex-col rounded-t-[18px] border border-b-0 bg-[var(--popover)] p-4 pb-[max(16px,env(safe-area-inset-bottom))] text-[var(--popover-foreground)] shadow-2xl outline-none">
          <div className="mx-auto mb-4 h-1.5 w-12 shrink-0 rounded-full bg-[var(--border-strong,#343844)]" aria-hidden="true" />
          <div className="mb-3 flex items-center justify-between gap-2">
            <Drawer.Title className="text-sm font-semibold tracking-tight">{title}</Drawer.Title>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-vaul-no-drag
              onClick={() => onOpenChange(false)}
              aria-label="Close drawer"
              className="h-8 w-8 rounded-lg"
            >
              <X className="size-4" />
            </Button>
          </div>

          <div className="grid gap-2 overflow-y-auto" data-vaul-no-drag>
            <a
              href="/chart"
              onClick={() => onOpenChange(false)}
              className="inline-flex h-11 items-center gap-2.5 rounded-lg bg-[#C91D37] px-3.5 text-sm font-semibold text-white no-underline"
            >
              <CandlestickChart className="size-4" />
              <span>Launch Terminal</span>
            </a>

            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-11 justify-start gap-2"
                onClick={() => triggerAuth('signin')}
              >
                <LogIn className="size-4" />
                <span>Sign In</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-11 justify-start gap-2"
                onClick={() => triggerAuth('signup')}
              >
                <UserPlus className="size-4" />
                <span>Create Account</span>
              </Button>
            </div>

            <Button
              type="button"
              variant="outline"
              className="h-11 justify-start gap-2.5"
              onClick={() => {
                onOpenChange(false);
                openCommandPalette();
              }}
            >
              <Search className="size-4" />
              <span>Quick Search &amp; Commands (⌘K)</span>
            </Button>

            <a
              href="#platform"
              onClick={() => onOpenChange(false)}
              className="inline-flex h-11 items-center gap-2.5 rounded-lg border px-3.5 text-sm font-medium text-inherit no-underline"
            >
              <Play className="size-4" />
              <span>Platform Studio</span>
            </a>

            <a
              href="#markets"
              onClick={() => onOpenChange(false)}
              className="inline-flex h-11 items-center gap-2.5 rounded-lg border px-3.5 text-sm font-medium text-inherit no-underline"
            >
              <Compass className="size-4" />
              <span>Market Pulse</span>
            </a>

            <a
              href="#features"
              onClick={() => onOpenChange(false)}
              className="inline-flex h-11 items-center gap-2.5 rounded-lg border px-3.5 text-sm font-medium text-inherit no-underline"
            >
              <Layers className="size-4" />
              <span>Capabilities</span>
            </a>

            <a
              href="#philosophy"
              onClick={() => onOpenChange(false)}
              className="inline-flex h-11 items-center gap-2.5 rounded-lg border px-3.5 text-sm font-medium text-inherit no-underline"
            >
              <Sparkles className="size-4" />
              <span>Japanese Design Philosophy</span>
            </a>

            <div className="grid grid-cols-2 gap-2">
              <a
                href="/account"
                onClick={() => onOpenChange(false)}
                className="inline-flex h-11 items-center gap-2 rounded-lg border px-3.5 text-sm font-medium text-inherit no-underline"
              >
                <User className="size-4" />
                <span>Account</span>
              </a>
              <Button
                type="button"
                variant="outline"
                className="h-11 justify-start gap-2"
                onClick={() => {
                  document.querySelector<HTMLButtonElement>('[data-theme-toggle]')?.click();
                }}
              >
                <Moon className="size-4" />
                <span>Toggle Theme</span>
              </Button>
            </div>
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
