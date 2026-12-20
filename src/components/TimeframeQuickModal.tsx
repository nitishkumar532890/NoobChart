import * as React from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { parseCustomTimeframe } from '../../chart/custom-tf-providers.js';

declare global {
  interface Window {
    __ncTfQuickOpen?: boolean;
  }
}

function formatIntervalHint(raw: string): { valid: boolean; canonical?: string; label: string } {
  const clean = raw.trim();
  if (!clean) {
    return { valid: false, label: 'e.g. 1, 5, 15, 4H, D, W, 3M, 15S' };
  }
  const parsed = parseCustomTimeframe(clean);
  if (!parsed) {
    return { valid: false, label: 'Not a timeframe' };
  }
  const unitLabels: Record<string, string> = {
    S: parsed.count === 1 ? '1 second' : `${parsed.count} seconds`,
    M: parsed.count === 1 ? '1 minute' : `${parsed.count} minutes`,
    H: parsed.count === 1 ? '1 hour' : `${parsed.count} hours`,
    D: parsed.count === 1 ? '1 day' : `${parsed.count} days`,
    W: parsed.count === 1 ? '1 week' : `${parsed.count} weeks`,
    MO: parsed.count === 1 ? '1 month' : `${parsed.count} months`,
  };
  return {
    valid: true,
    canonical: parsed.canonical,
    label: unitLabels[parsed.unit] || parsed.label,
  };
}

export function TimeframeQuickModal() {
  const [open, setOpen] = React.useState(false);
  const [value, setValue] = React.useState('');
  const [inputLocked, setInputLocked] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const onApplyRef = React.useRef<((tf: string) => void) | null>(null);
  const seedOnceRef = React.useRef<{ ch: string; at: number } | null>(null);

  React.useEffect(() => {
    window.__ncTfQuickOpen = open;
    return () => {
      if (!open) window.__ncTfQuickOpen = false;
    };
  }, [open]);

  React.useEffect(() => {
    const focusNow = () => {
      if (!window.__ncTfQuickOpen) return;
      setInputLocked(false);
      window.setTimeout(() => {
        const el = inputRef.current;
        if (el) {
          el.readOnly = false;
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      }, 0);
    };
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ initial?: string; deferFocus?: boolean; onApply?: (tf: string) => void }>).detail || {};
      const seed = String(detail.initial || '').toUpperCase();
      onApplyRef.current = typeof detail.onApply === 'function' ? detail.onApply : null;
      seedOnceRef.current = seed.length === 1 ? { ch: seed, at: performance.now() } : null;
      window.__ncTfQuickOpen = true;
      const shouldDefer = Boolean(detail.deferFocus);
      setInputLocked(shouldDefer);
      if (inputRef.current) inputRef.current.readOnly = shouldDefer;
      setValue(seed);
      setOpen(true);
      if (!shouldDefer) {
        window.setTimeout(focusNow, 25);
      }
    };
    const onAppend = (e: Event) => {
      const detail = (e as CustomEvent<{ text?: string; deferFocus?: boolean }>).detail || {};
      const chunk = String(detail.text || '').toUpperCase();
      if (!chunk) return;
      setValue((prev) => `${prev}${chunk}`);
      if (!detail.deferFocus) {
        window.setTimeout(focusNow, 15);
      }
    };
    window.addEventListener('noobchart:open-tf-quick', onOpen);
    window.addEventListener('noobchart:append-tf-quick', onAppend);
    window.addEventListener('noobchart:focus-tf-quick', focusNow);
    return () => {
      window.removeEventListener('noobchart:open-tf-quick', onOpen);
      window.removeEventListener('noobchart:append-tf-quick', onAppend);
      window.removeEventListener('noobchart:focus-tf-quick', focusNow);
    };
  }, []);

  const hint = React.useMemo(() => formatIntervalHint(value), [value]);

  const closeAndRefocus = () => {
    window.__ncTfQuickOpen = false;
    setOpen(false);
    inputRef.current?.blur();
    window.requestAnimationFrame(() => {
      (document.querySelector('.vela-cell canvas[tabindex="0"]') as HTMLElement | null)?.focus?.({ preventScroll: true });
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        window.__ncTfQuickOpen = next;
        setOpen(next);
        if (!next) {
          inputRef.current?.blur();
        }
      }}
    >
      <DialogContent
        onOpenAutoFocus={(e) => {
          e.preventDefault();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          (document.querySelector('.vela-cell canvas[tabindex="0"]') as HTMLElement | null)?.focus?.({ preventScroll: true });
        }}
        className="nc-ui w-[min(90vw,320px)] sm:max-w-[320px] gap-3 rounded-2xl border border-[var(--border)] bg-[var(--popover)] p-5 text-[var(--popover-foreground)] shadow-2xl z-[2147483250]"
      >
        <DialogHeader>
          <DialogTitle className="text-center text-[15px] font-semibold text-[var(--foreground)]">
            Change timeframe
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-col items-center gap-2">
          <Input
            ref={inputRef}
            value={value}
            readOnly={inputLocked}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              if (inputLocked) return;
              let next = e.target.value.toUpperCase();
              const s = seedOnceRef.current;
              if (s) {
                seedOnceRef.current = null;
                if (performance.now() - s.at < 250 && next.startsWith(`${s.ch}${s.ch}`)) {
                  next = `${s.ch}${next.slice(2)}`;
                }
              }
              setValue(next);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                if (hint.valid && hint.canonical) {
                  const targetTf = hint.canonical;
                  closeAndRefocus();
                  if (onApplyRef.current) onApplyRef.current(targetTf);
                  else window.__ncChartBridge?.setTimeframe?.(targetTf);
                }
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeAndRefocus();
              }
            }}
            className="vela-tq-input h-11 w-[220px] rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 text-center text-lg font-semibold tracking-wide text-[var(--foreground)] focus-visible:ring-1 focus-visible:ring-[#2962ff]"
          />
          <div
            className={`text-xs font-medium min-h-[18px] ${
              value.trim() && !hint.valid ? 'text-red-500' : 'text-[var(--muted-foreground)]'
            }`}
          >
            {hint.label}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
