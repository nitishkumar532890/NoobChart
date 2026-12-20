import * as React from 'react';
import { Activity, Coins, Droplet, Globe2, Landmark } from 'lucide-react';

const CURRENCY_PALETTE: Record<string, { bg: string; fg: string; code: string }> = {
  EUR: { bg: '#003399', fg: '#FFCC00', code: 'EU' },
  USD: { bg: '#1E3A8A', fg: '#FFFFFF', code: 'US' },
  GBP: { bg: '#991B1B', fg: '#FFFFFF', code: 'UK' },
  JPY: { bg: '#FFFFFF', fg: '#BC002D', code: 'JP' },
  AUD: { bg: '#0F172A', fg: '#38BDF8', code: 'AU' },
  CAD: { bg: '#DC2626', fg: '#FFFFFF', code: 'CA' },
  CHF: { bg: '#B91C1C', fg: '#FFFFFF', code: 'CH' },
  NZD: { bg: '#1E293B', fg: '#F8FAFC', code: 'NZ' },
  INR: { bg: '#15803D', fg: '#FF9933', code: 'IN' },
};

const EQUITY_PALETTE: Record<string, { bg: string; label: string }> = {
  RELIANCE: { bg: '#1D4ED8', label: 'R' },
  TCS: { bg: '#0284C7', label: 'TCS' },
  HDFCBANK: { bg: '#1E3A8A', label: 'HB' },
  ICICIBANK: { bg: '#C2410C', label: 'IC' },
  SBIN: { bg: '#0369A1', label: 'SBI' },
  INFY: { bg: '#0EA5E9', label: 'IN' },
  BHARTIARTL: { bg: '#DC2626', label: 'AT' },
  TSLA: { bg: '#DC2626', label: 'T' },
  NVDA: { bg: '#16A34A', label: 'NV' },
  AAPL: { bg: '#1F2937', label: 'AA' },
  MSFT: { bg: '#2563EB', label: 'MS' },
  AMZN: { bg: '#D97706', label: 'AM' },
  GOOG: { bg: '#2563EB', label: 'G' },
  META: { bg: '#2563EB', label: 'M' },
};

export function cleanBaseTicker(symbol: string): string {
  const s = String(symbol || '').trim();
  const raw = s.includes(':') ? s.split(':').pop() || s : s;
  return raw.toUpperCase().replace(/[^A-Z0-9.-]/g, '');
}

export function inferAssetBadgeLabel(symbol: string, rawType?: string): string {
  const t = cleanBaseTicker(symbol);
  if (/^XAU|GOLD|PAXG/.test(t) || rawType === 'commodity') return 'COMMODITY CFD';
  if (/^XAG|SILVER|XTI|XBR|USOIL|UKOIL|WTI/.test(t)) return 'COMMODITY CFD';
  if (/BANKNIFTY|NIFTY|SENSEX|FINNIFTY|INDIAVIX|NAS100|USTEC|US500|US30|GER40|UK100|SPX|NDX|JP225|HK50/.test(t) || rawType === 'index') {
    return 'INDEX';
  }
  if (/BTC|ETH|SOL|XRP|DOGE|BNB|ADA|AVAX|LINK|SUI|LTC|DOT/.test(t) || rawType === 'crypto') {
    return symbol.toUpperCase().startsWith('HYPERLIQUID:') ? 'PERP CRYPTO' : 'SPOT CRYPTO';
  }
  if (symbol.toUpperCase().startsWith('INDIA:') || rawType === 'stock') return 'EQUITY';
  if (/^[A-Z]{6}$/.test(t) || rawType === 'forex') return 'FOREX';
  return 'CFD';
}

export function formatBrokerTitle(symbol: string, rawFeed?: string): { name: string; short: string; color: string } {
  const pref = String(symbol || '').split(':')[0].toLowerCase() || String(rawFeed || '').toLowerCase();
  switch (pref) {
    case 'pepperstone':
      return { name: 'PEPPERSTONE', short: 'PEP', color: '#E11D48' };
    case 'icmarkets':
      return { name: 'IC MARKETS', short: 'ICM', color: '#10B981' };
    case 'blackbull':
      return { name: 'BLACKBULL', short: 'BBL', color: '#3B82F6' };
    case 'india':
    case 'nse':
      return { name: 'NSE', short: 'NSE', color: '#F97316' };
    case 'binance':
      return { name: 'BINANCE', short: 'BNB', color: '#F0B90B' };
    case 'coinbase':
      return { name: 'COINBASE', short: 'CB', color: '#2563EB' };
    case 'kraken':
      return { name: 'KRAKEN', short: 'KRK', color: '#7C3AED' };
    case 'hyperliquid':
      return { name: 'HYPERLIQUID', short: 'HLP', color: '#2DD4BF' };
    default:
      return { name: pref.toUpperCase() || 'LIVE', short: pref.slice(0, 3).toUpperCase() || 'MKT', color: '#64748B' };
  }
}

/** Crisp TradingView-style vector symbol emblem (32x32 or 20x20 compact) */
export function SymbolLogoBadge({ symbol, size = 32 }: { symbol: string; size?: number }) {
  const ticker = cleanBaseTicker(symbol);
  const s = `${size}px`;
  const style: React.CSSProperties = { width: s, height: s };

  // 1. Gold (XAUUSD / PAXG / GOLD)
  if (/^(XAU|GOLD|PAXG)/.test(ticker)) {
    return (
      <span
        style={style}
        className="inline-flex shrink-0 items-center justify-center rounded-full bg-amber-500 text-white shadow-xs"
        aria-hidden="true"
      >
        <Coins className={size >= 28 ? 'size-4' : 'size-3'} strokeWidth={2.2} />
      </span>
    );
  }

  // 2. Silver
  if (/^(XAG|SILVER)/.test(ticker)) {
    return (
      <span
        style={style}
        className="inline-flex shrink-0 items-center justify-center rounded-full bg-slate-500 text-white"
        aria-hidden="true"
      >
        <Coins className={size >= 28 ? 'size-4' : 'size-3'} strokeWidth={2.2} />
      </span>
    );
  }

  // 3. Crude Oil / Energy
  if (/^(XTI|XBR|USOIL|UKOIL|WTI|BRENT)/.test(ticker)) {
    return (
      <span
        style={style}
        className="inline-flex shrink-0 items-center justify-center rounded-full bg-amber-800 text-amber-100"
        aria-hidden="true"
      >
        <Droplet className={size >= 28 ? 'size-4' : 'size-3'} strokeWidth={2.2} />
      </span>
    );
  }

  // 4. India BANKNIFTY
  if (/BANKNIFTY/.test(ticker)) {
    return (
      <span
        style={style}
        className="inline-flex shrink-0 items-center justify-center rounded-full bg-[#1E3A8A] text-white"
        aria-hidden="true"
      >
        <Landmark className={size >= 28 ? 'size-4' : 'size-3'} strokeWidth={2.1} />
      </span>
    );
  }

  // 5. India NIFTY 50 / FINNIFTY / SENSEX
  if (/NIFTY|SENSEX/.test(ticker)) {
    const label = /SENSEX/.test(ticker) ? 'SE' : /FIN/.test(ticker) ? 'FN' : '50';
    return (
      <span
        style={style}
        className="inline-flex shrink-0 items-center justify-center rounded-full bg-[#1E3A8A] text-white font-mono font-bold tracking-tight"
        aria-hidden="true"
      >
        <span style={{ fontSize: size >= 28 ? 11.5 : 8.5 }}>{label}</span>
      </span>
    );
  }

  // 6. VIX / Volatility
  if (/VIX/.test(ticker)) {
    return (
      <span
        style={style}
        className="inline-flex shrink-0 items-center justify-center rounded-full bg-rose-700 text-white"
        aria-hidden="true"
      >
        <Activity className={size >= 28 ? 'size-4' : 'size-3'} strokeWidth={2.2} />
      </span>
    );
  }

  // 7. Bitcoin
  if (/^BTC/.test(ticker)) {
    return (
      <span
        style={style}
        className="inline-flex shrink-0 items-center justify-center rounded-full bg-[#F7931A] text-white font-bold"
        aria-hidden="true"
      >
        <span style={{ fontSize: size >= 28 ? 15 : 10 }}>₿</span>
      </span>
    );
  }

  // 8. Ethereum
  if (/^ETH/.test(ticker)) {
    return (
      <span
        style={style}
        className="inline-flex shrink-0 items-center justify-center rounded-full bg-[#627EEA] text-white"
        aria-hidden="true"
      >
        <svg viewBox="0 0 24 24" width={size >= 28 ? 15 : 10} height={size >= 28 ? 15 : 10} fill="currentColor">
          <path d="M12 2L5.5 12.2L12 16L18.5 12.2L12 2ZM12 17.5L5.5 13.7L12 22L18.5 13.7L12 17.5Z" />
        </svg>
      </span>
    );
  }

  // 9. Solana
  if (/^SOL/.test(ticker)) {
    return (
      <span
        style={style}
        className="inline-flex shrink-0 items-center justify-center rounded-full bg-[#111827] text-[#14F195] border border-emerald-400/40 font-mono font-bold"
        aria-hidden="true"
      >
        <span style={{ fontSize: size >= 28 ? 10.5 : 8 }}>SOL</span>
      </span>
    );
  }

  // 10. Major FX 6-letter pairs -> Crisp Overlapping Dual Currency Circles
  const cleanFx = ticker.replace(/[^A-Z]/g, '');
  if (cleanFx.length === 6 && CURRENCY_PALETTE[cleanFx.slice(0, 3)] && CURRENCY_PALETTE[cleanFx.slice(3, 6)]) {
    const base = CURRENCY_PALETTE[cleanFx.slice(0, 3)];
    const quote = CURRENCY_PALETTE[cleanFx.slice(3, 6)];
    const sub = Math.round(size * 0.62);
    return (
      <span style={style} className="relative inline-flex shrink-0 items-center justify-center" aria-hidden="true">
        <span
          style={{
            width: sub,
            height: sub,
            backgroundColor: base.bg,
            color: base.fg,
            fontSize: Math.max(7, Math.round(sub * 0.44)),
          }}
          className="absolute left-0 top-0.5 inline-flex items-center justify-center rounded-full font-mono font-bold border border-black/30"
        >
          {base.code}
        </span>
        <span
          style={{
            width: sub,
            height: sub,
            backgroundColor: quote.bg,
            color: quote.fg,
            fontSize: Math.max(7, Math.round(sub * 0.44)),
          }}
          className="absolute bottom-0.5 right-0 inline-flex items-center justify-center rounded-full font-mono font-bold border border-black/30 shadow-xs"
        >
          {quote.code}
        </span>
      </span>
    );
  }

  // 11. Global Equity Indices (NAS100 / USTEC / US500 / US30 / GER40)
  if (/^(NAS100|USTEC|US100|NDX)/.test(ticker)) {
    return (
      <span style={style} className="inline-flex shrink-0 items-center justify-center rounded-full bg-[#2563EB] text-white font-mono font-bold" aria-hidden="true">
        <span style={{ fontSize: size >= 28 ? 10 : 7.5 }}>100</span>
      </span>
    );
  }
  if (/^(US500|SPX|SP500)/.test(ticker)) {
    return (
      <span style={style} className="inline-flex shrink-0 items-center justify-center rounded-full bg-[#DC2626] text-white font-mono font-bold" aria-hidden="true">
        <span style={{ fontSize: size >= 28 ? 10 : 7.5 }}>500</span>
      </span>
    );
  }
  if (/^(US30|DJ30|WS30)/.test(ticker)) {
    return (
      <span style={style} className="inline-flex shrink-0 items-center justify-center rounded-full bg-[#0F766E] text-white font-mono font-bold" aria-hidden="true">
        <span style={{ fontSize: size >= 28 ? 11 : 8 }}>30</span>
      </span>
    );
  }
  if (/^(GER40|DE40|DE30)/.test(ticker)) {
    return (
      <span style={style} className="inline-flex shrink-0 items-center justify-center rounded-full bg-[#334155] text-amber-300 font-mono font-bold" aria-hidden="true">
        <span style={{ fontSize: size >= 28 ? 11 : 8 }}>40</span>
      </span>
    );
  }

  // 12. Named Stocks
  const eq = EQUITY_PALETTE[ticker];
  if (eq) {
    return (
      <span
        style={{ ...style, backgroundColor: eq.bg }}
        className="inline-flex shrink-0 items-center justify-center rounded-full text-white font-mono font-bold"
        aria-hidden="true"
      >
        <span style={{ fontSize: eq.label.length > 2 ? (size >= 28 ? 9.5 : 7) : size >= 28 ? 11.5 : 8.5 }}>
          {eq.label}
        </span>
      </span>
    );
  }

  // 13. Fallback crisp crypto / equity monogram
  const short = ticker.replace(/(USDT|USD|PERP|\.NS)$/g, '').slice(0, 2) || ticker.slice(0, 2) || '?';
  if (!short) {
    return (
      <span style={style} className="inline-flex shrink-0 items-center justify-center rounded-full bg-zinc-700 text-white" aria-hidden="true">
        <Globe2 className="size-4" />
      </span>
    );
  }
  const palette = ['#2563EB', '#0D9488', '#7C3AED', '#DB2777', '#D97706', '#059669'];
  const hash = short.charCodeAt(0) + (short.charCodeAt(1) || 0);
  const bg = palette[hash % palette.length];
  return (
    <span
      style={{ ...style, backgroundColor: bg }}
      className="inline-flex shrink-0 items-center justify-center rounded-full text-white font-mono font-bold"
      aria-hidden="true"
    >
      <span style={{ fontSize: size >= 28 ? 11 : 8 }}>{short}</span>
    </span>
  );
}
