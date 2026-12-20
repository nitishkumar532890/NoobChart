import { cloudSync } from './supabase-sync.js';
import { scopedStorage as localStorage } from '../workspace-cloud.mjs';

const MARKETPLACE_PUBLISHED_KEY = 'noobchart_marketplace_published_v1';
const MARKETPLACE_LIKES_KEY = 'noobchart_marketplace_likes_v1';

/**
 * Curated TradingView-style Community Marketplace & Financial Scripts.
 * Every script is real, executable Pine v5 compatible with @luxalgo/vela-pinets.
 */
export const BUILTIN_MARKETPLACE_SCRIPTS = [
  {
    id: 'mkt_smc_structure',
    title: 'Smart Money Swing Structure (BOS & Liquidity)',
    author: '@NoobQuant',
    badge: 'EDITORS PICK',
    tier: 'editors',
    category: 'SMC / ICT',
    kind: 'indicator',
    likes: 4820,
    summary: 'Highlights key pivot highs/lows, structural midpoint equilibrium, and breakout bias.',
    code: `//@version=5
indicator("SMC Swing Structure & Equilibrium", overlay=true)
len = input.int(14, "Structure Lookback", minval=3)
hi = ta.highest(high, len)
lo = ta.lowest(low, len)
eq = (hi + lo) / 2
plot(hi, title="Swing High", color=#26a69a, linewidth=2)
plot(lo, title="Swing Low", color=#ef5350, linewidth=2)
plot(eq, title="Equilibrium (50%)", color=#787b86, linewidth=1)
bullBreak = ta.crossover(close, hi[1])
bearBreak = ta.crossunder(close, lo[1])
plotshape(bullBreak, style=shape.triangleup, location=location.belowbar, color=#26a69a, size=size.tiny, title="Bullish BOS")
plotshape(bearBreak, style=shape.triangledown, location=location.abovebar, color=#ef5350, size=size.tiny, title="Bearish BOS")`,
  },
  {
    id: 'mkt_supertrend_atr',
    title: 'SuperTrend + ATR Trailing Stop Strategy',
    author: '@TrendLab',
    badge: 'TOP',
    tier: 'top',
    category: 'Strategy',
    kind: 'strategy',
    likes: 5240,
    summary: 'Adaptive ATR SuperTrend line with automatic trend-flip buy/sell entry markers.',
    code: `//@version=5
indicator("SuperTrend ATR Strategy", overlay=true)
factor = input.float(3.0, "ATR Factor", step=0.2)
atrLen = input.int(10, "ATR Period", minval=1)
[st, dir] = ta.supertrend(factor, atrLen)
plot(dir < 0 ? st : na, title="Bullish SuperTrend", color=#26a69a, linewidth=2)
plot(dir > 0 ? st : na, title="Bearish SuperTrend", color=#ef5350, linewidth=2)
longSig = dir < 0 and dir[1] > 0
shortSig = dir > 0 and dir[1] < 0
plotshape(longSig, style=shape.labelup, location=location.belowbar, color=#26a69a, text="BUY", size=size.small, title="Buy Signal")
plotshape(shortSig, style=shape.labeldown, location=location.abovebar, color=#ef5350, text="SELL", size=size.small, title="Sell Signal")`,
  },
  {
    id: 'mkt_vwap_bands',
    title: 'VWAP + Standard Deviation Bands (1σ / 2σ)',
    author: '@OrderFlowPro',
    badge: 'EDITORS PICK',
    tier: 'editors',
    category: 'Volume',
    kind: 'indicator',
    likes: 4130,
    summary: 'Session VWAP with institutional 1σ and 2σ value-area deviation bands.',
    code: `//@version=5
indicator("VWAP + StdDev Bands", overlay=true)
len = input.int(24, "Deviation Lookback", minval=5)
v = ta.vwap(hlc3)
dev = ta.stdev(close, len)
pVwap = plot(v, title="VWAP", color=#2962ff, linewidth=2)
pUpper = plot(v + dev * 1.5, title="Upper 1.5σ", color=#26a69a, linewidth=1)
pLower = plot(v - dev * 1.5, title="Lower 1.5σ", color=#ef5350, linewidth=1)
fill(pUpper, pLower, color=color.new(#2962ff, 92))`,
  },
  {
    id: 'mkt_ema_ribbon',
    title: 'EMA Cloud Ribbon (8 / 13 / 21 / 34 / 55)',
    author: '@QuantAlpha',
    badge: 'TRENDING',
    tier: 'trending',
    category: 'Trend',
    kind: 'indicator',
    likes: 2980,
    summary: '5-layer Fibonacci EMA trend ribbon with shaded dynamic trend cloud.',
    code: `//@version=5
indicator("EMA Fibonacci Cloud Ribbon", overlay=true)
e8 = ta.ema(close, 8)
e13 = ta.ema(close, 13)
e21 = ta.ema(close, 21)
e34 = ta.ema(close, 34)
e55 = ta.ema(close, 55)
p1 = plot(e8, title="EMA 8", color=#26a69a, linewidth=1)
plot(e13, title="EMA 13", color=#2962ff, linewidth=1)
p3 = plot(e21, title="EMA 21", color=#ff9800, linewidth=2)
plot(e34, title="EMA 34", color=#ab47bc, linewidth=1)
p5 = plot(e55, title="EMA 55", color=#ef5350, linewidth=2)
fill(p1, p3, color=e8 >= e21 ? color.new(#26a69a, 85) : color.new(#ef5350, 85))
fill(p3, p5, color=e21 >= e55 ? color.new(#2962ff, 90) : color.new(#ef5350, 90))`,
  },
  {
    id: 'mkt_squeeze_momentum',
    title: 'Bollinger + Keltner Squeeze Momentum Pro',
    author: '@VolatilityLab',
    badge: 'EDITORS PICK',
    tier: 'editors',
    category: 'Oscillator',
    kind: 'indicator',
    likes: 4410,
    summary: 'Detects low-volatility Bollinger inside Keltner squeezes before explosive breakouts.',
    code: `//@version=5
indicator("Squeeze Momentum Pro", overlay=false)
len = input.int(20, "Length", minval=5)
basis = ta.sma(close, len)
dev = 2.0 * ta.stdev(close, len)
atr = ta.atr(len)
mom = ta.linreg(close - (ta.highest(high, len) + ta.lowest(low, len) + basis) / 3, len, 0)
sqzOn = (basis - dev > basis - 1.5 * atr) and (basis + dev < basis + 1.5 * atr)
plot(mom, title="Momentum", color=mom >= 0 ? #26a69a : #ef5350, linewidth=2)
hline(0, "Zero Line", color=#787b86)
plotshape(sqzOn, style=shape.circle, location=location.bottom, color=#ff9800, size=size.tiny, title="Squeeze On")`,
  },
  {
    id: 'mkt_rsi_pro',
    title: 'RSI Momentum + EMA Signal & Extremes',
    author: '@OscillatorLab',
    badge: 'TOP',
    tier: 'top',
    category: 'Oscillator',
    kind: 'indicator',
    likes: 3180,
    summary: 'Smoothed RSI oscillator paired with an EMA signal line and 70/50/30 threshold levels.',
    code: `//@version=5
indicator("RSI Pro + Signal Line", overlay=false)
rsiLen = input.int(14, "RSI Length", minval=2)
sigLen = input.int(9, "Signal EMA", minval=2)
r = ta.rsi(close, rsiLen)
s = ta.ema(r, sigLen)
plot(r, title="RSI", color=#2962ff, linewidth=2)
plot(s, title="Signal", color=#ff9800, linewidth=1)
hline(70, "Overbought", color=#ef5350)
hline(50, "Midline", color=#787b86)
hline(30, "Oversold", color=#26a69a)`,
  },
  {
    id: 'mkt_orb_breakout',
    title: 'Opening Range Breakout (ORB) Strategy',
    author: '@IntradayEdge',
    badge: 'TRENDING',
    tier: 'trending',
    category: 'Strategy',
    kind: 'strategy',
    likes: 2650,
    summary: 'Tracks rolling session high/low breakout levels and prints clear breakout triggers.',
    code: `//@version=5
indicator("Intraday Range Breakout Strategy", overlay=true)
len = input.int(16, "Range Bars", minval=3)
hi = ta.highest(high, len)[1]
lo = ta.lowest(low, len)[1]
pH = plot(hi, title="Range High", color=#26a69a, linewidth=1)
pL = plot(lo, title="Range Low", color=#ef5350, linewidth=1)
fill(pH, pL, color=color.new(#787b86, 93))
plotshape(ta.crossover(close, hi), style=shape.triangleup, location=location.belowbar, color=#26a69a, size=size.small, title="Long Breakout")
plotshape(ta.crossunder(close, lo), style=shape.triangledown, location=location.abovebar, color=#ef5350, size=size.small, title="Short Breakdown")`,
  },
  {
    id: 'mkt_gold_scalp',
    title: 'Gold XAUUSD Scalp Cross + ATR Target Bands',
    author: '@BullionDesk',
    badge: 'EDITORS PICK',
    tier: 'editors',
    category: 'Commodities',
    kind: 'strategy',
    likes: 3090,
    summary: 'Tuned fast 9/21 EMA cross with dynamic 1.5x ATR profit/stop envelope for Gold & FX.',
    code: `//@version=5
indicator("Gold XAUUSD Scalp & ATR Bands", overlay=true)
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
atr = ta.atr(14) * 1.5
plot(fast, title="Fast EMA 9", color=#f59e0b, linewidth=2)
plot(slow, title="Slow EMA 21", color=#2962ff, linewidth=2)
plot(slow + atr, title="Upper ATR Band", color=#26a69a, linewidth=1)
plot(slow - atr, title="Lower ATR Band", color=#ef5350, linewidth=1)
plotshape(ta.crossover(fast, slow), style=shape.labelup, location=location.belowbar, color=#26a69a, text="LONG", size=size.tiny, title="Scalp Long")
plotshape(ta.crossunder(fast, slow), style=shape.labeldown, location=location.abovebar, color=#ef5350, text="SHORT", size=size.tiny, title="Scalp Short")`,
  },
  {
    id: 'mkt_donchian_turtle',
    title: 'Turtle Donchian Channel Breakout Strategy',
    author: '@TurtleSys',
    badge: 'TOP',
    tier: 'top',
    category: 'Strategy',
    kind: 'strategy',
    likes: 1940,
    summary: 'Classic 20-bar entry Donchian upper/lower channel with 10-bar exit midline.',
    code: `//@version=5
indicator("Donchian Turtle Strategy", overlay=true)
entryLen = input.int(20, "Entry Period", minval=5)
exitLen = input.int(10, "Exit Period", minval=3)
upper = ta.highest(high, entryLen)
lower = ta.lowest(low, entryLen)
exitMid = (ta.highest(high, exitLen) + ta.lowest(low, exitLen)) / 2
pU = plot(upper, title="Upper 20", color=#26a69a, linewidth=2)
pL = plot(lower, title="Lower 20", color=#ef5350, linewidth=2)
plot(exitMid, title="Exit Midline", color=#ff9800, linewidth=1)
fill(pU, pL, color=color.new(#2962ff, 94))`,
  },
  {
    id: 'mkt_linreg_channel',
    title: 'Linear Regression Channel (50 · ±2σ)',
    author: '@StatsDesk',
    badge: 'TRENDING',
    tier: 'trending',
    category: 'Bands & Channels',
    kind: 'indicator',
    likes: 1760,
    summary: 'Rolling 50-bar linear regression slope with 2-sigma statistical mean-reversion bands.',
    code: `//@version=5
indicator("Linear Regression Channel", overlay=true)
len = input.int(50, "Regression Length", minval=10)
reg = ta.linreg(close, len, 0)
dev = ta.stdev(close, len) * 2.0
pM = plot(reg, title="Regression Basis", color=#2962ff, linewidth=2)
pU = plot(reg + dev, title="Upper +2σ", color=#ef5350, linewidth=1)
pL = plot(reg - dev, title="Lower -2σ", color=#26a69a, linewidth=1)
fill(pU, pL, color=color.new(#2962ff, 93))`,
  },
  {
    id: 'mkt_macd_pro',
    title: 'MACD Impulse (12 / 26 / 9) + Cross Signals',
    author: '@MomentumHQ',
    badge: 'TOP',
    tier: 'top',
    category: 'Oscillator',
    kind: 'indicator',
    likes: 2540,
    summary: 'Full MACD line, Signal line, and momentum delta histogram with zero reference.',
    code: `//@version=5
indicator("MACD Impulse Pro", overlay=false)
[macdLine, signalLine, histLine] = ta.macd(close, 12, 26, 9)
plot(histLine, title="Histogram", color=histLine >= 0 ? #26a69a : #ef5350, linewidth=2)
plot(macdLine, title="MACD", color=#2962ff, linewidth=2)
plot(signalLine, title="Signal", color=#ff9800, linewidth=1)
hline(0, "Zero", color=#787b86)`,
  },
  {
    id: 'mkt_liquidity_sweep',
    title: 'Equal Highs/Lows & Liquidity Sweep Detector',
    author: '@LiquidityHunter',
    badge: 'TRENDING',
    tier: 'trending',
    category: 'SMC / ICT',
    kind: 'indicator',
    likes: 2380,
    summary: 'Flags stop-hunt wicks sweeping above prior swing highs or below prior swing lows.',
    code: `//@version=5
indicator("Liquidity Sweep Detector", overlay=true)
len = input.int(20, "Swing Lookback", minval=5)
prevHi = ta.highest(high, len)[1]
prevLo = ta.lowest(low, len)[1]
plot(prevHi, title="BSL Level", color=#ef5350, linewidth=1)
plot(prevLo, title="SSL Level", color=#26a69a, linewidth=1)
bearSweep = high > prevHi and close < prevHi
bullSweep = low < prevLo and close > prevLo
plotshape(bullSweep, style=shape.diamond, location=location.belowbar, color=#26a69a, size=size.tiny, title="Bullish SSL Sweep")
plotshape(bearSweep, style=shape.diamond, location=location.abovebar, color=#ef5350, size=size.tiny, title="Bearish BSL Sweep")`,
  },
];

export const FINANCIAL_METRIC_SCRIPTS = [
  {
    id: 'fin_annual_vol',
    title: 'Annualized Realized Volatility (%)',
    author: 'NoobChart Built-in',
    badge: 'METRIC',
    tier: 'financials',
    category: 'Financials',
    kind: 'financial',
    likes: 1420,
    summary: 'Rolling 20-period annualized price volatility metric for risk sizing & regimes.',
    code: `//@version=5
indicator("Annualized Realized Volatility (%)", overlay=false)
len = input.int(20, "Window", minval=5)
ret = (close - close[1]) / math.max(close[1], 0.00001)
volPct = ta.stdev(ret, len) * math.sqrt(252) * 100
plot(volPct, title="Ann. Volatility %", color=#f59e0b, linewidth=2)
hline(20, "Normal 20%", color=#787b86)`,
  },
  {
    id: 'fin_sharpe_ratio',
    title: 'Rolling Risk-Adjusted Return (Sharpe Proxy)',
    author: 'NoobChart Built-in',
    badge: 'METRIC',
    tier: 'financials',
    category: 'Financials',
    kind: 'financial',
    likes: 1190,
    summary: 'Measures rolling mean return divided by return dispersion over the lookback window.',
    code: `//@version=5
indicator("Rolling Sharpe Proxy", overlay=false)
len = input.int(30, "Lookback", minval=10)
ret = (close - close[1]) / math.max(close[1], 0.00001)
sharpe = (ta.sma(ret, len) / math.max(ta.stdev(ret, len), 0.00001)) * math.sqrt(252)
plot(sharpe, title="Sharpe Ratio", color=#26a69a, linewidth=2)
hline(0, "Neutral 0", color=#787b86)
hline(1, "Strong +1", color=#2962ff)`,
  },
  {
    id: 'fin_dollar_flow',
    title: 'Relative Volume & Dollar Flow Ratio',
    author: 'NoobChart Built-in',
    badge: 'METRIC',
    tier: 'financials',
    category: 'Financials',
    kind: 'financial',
    likes: 1310,
    summary: 'Compares current bar volume against 20-bar institutional baseline volume.',
    code: `//@version=5
indicator("Relative Volume Ratio (RVOL)", overlay=false)
len = input.int(20, "Baseline Bars", minval=5)
rvol = volume / math.max(ta.sma(volume, len), 1)
plot(rvol, title="RVOL", color=rvol >= 1.5 ? #26a69a : #787b86, linewidth=2)
hline(1.0, "1.0x Average", color=#787b86)
hline(2.0, "2.0x Surge", color=#ff9800)`,
  },
];

export function loadPublishedMarketplaceScripts() {
  try {
    const arr = JSON.parse(localStorage.getItem(MARKETPLACE_PUBLISHED_KEY) || 'null');
    if (Array.isArray(arr)) return arr;
  } catch {}
  return [];
}

export function savePublishedMarketplaceScripts(list) {
  try {
    localStorage.setItem(MARKETPLACE_PUBLISHED_KEY, JSON.stringify(list));
    cloudSync.scheduleSync('prefs', () => cloudSync.pushWorkspacePrefs(), 350);
  } catch {}
}

export function loadLikedMarketplaceIds() {
  try {
    const arr = JSON.parse(localStorage.getItem(MARKETPLACE_LIKES_KEY) || 'null');
    if (Array.isArray(arr)) return new Set(arr);
  } catch {}
  return new Set();
}

export function saveLikedMarketplaceIds(set) {
  try {
    localStorage.setItem(MARKETPLACE_LIKES_KEY, JSON.stringify([...set]));
  } catch {}
}
