import * as React from 'react';
import { cn } from '@/lib/utils';

interface LiveTickerNumberProps {
  value: number | null | undefined;
  prefix?: string;
  suffix?: string;
  decimals?: number;
  className?: string;
  throttleMs?: number;
}

/**
 * Throttled, zero-reflow tabular-nums price/metric display.
 * Avoids layout-measuring digit animations that cause frame hitches on live charts.
 */
export function LiveTickerNumber({
  value,
  prefix = '',
  suffix = '',
  decimals,
  className,
  throttleMs = 500,
}: LiveTickerNumberProps) {
  const [shown, setShown] = React.useState<number | null>(() =>
    typeof value === 'number' && Number.isFinite(value) ? value : null
  );
  const lastUpdateRef = React.useRef<number>(0);

  React.useEffect(() => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      if (shown !== null) setShown(null);
      return;
    }
    const now = Date.now();
    const elapsed = now - lastUpdateRef.current;
    if (shown === null || elapsed >= throttleMs) {
      lastUpdateRef.current = now;
      setShown(value);
      return;
    }
    const id = window.setTimeout(() => {
      lastUpdateRef.current = Date.now();
      setShown(value);
    }, throttleMs - elapsed);
    return () => window.clearTimeout(id);
  }, [value, throttleMs, shown]);

  if (shown === null) {
    return <span className={cn('tabular-nums font-mono', className)}>--</span>;
  }

  const maxDigits = decimals ?? (shown >= 100 ? 2 : shown >= 1 ? 4 : 5);
  const formatted = shown.toLocaleString('en-US', {
    minimumFractionDigits: Math.min(2, maxDigits),
    maximumFractionDigits: maxDigits,
  });

  return (
    <span className={cn('tabular-nums font-mono', className)}>
      {prefix}
      {formatted}
      {suffix}
    </span>
  );
}
