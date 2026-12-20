// Server-side Indian Stock & Index data bridge via Yahoo Finance (NSE/BSE — zero daily login required)

const INDIA_CORE_SYMBOLS = [
  { ticker: 'BANKNIFTY', yahoo: '^NSEBANK', description: 'Nifty Bank Index (NSE)', type: 'index', digits: 2 },
  { ticker: 'NIFTY50', yahoo: '^NSEI', description: 'Nifty 50 Index (NSE)', type: 'index', digits: 2 },
  { ticker: 'FINNIFTY', yahoo: 'NIFTY_FIN_SERVICE.NS', description: 'Nifty Financial Services (NSE)', type: 'index', digits: 2 },
  { ticker: 'SENSEX', yahoo: '^BSESN', description: 'S&P BSE Sensex Index', type: 'index', digits: 2 },
  { ticker: 'INDIAVIX', yahoo: '^INDIAVIX', description: 'India VIX Volatility Index', type: 'index', digits: 2 },
  { ticker: 'RELIANCE', yahoo: 'RELIANCE.NS', description: 'Reliance Industries Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'TCS', yahoo: 'TCS.NS', description: 'Tata Consultancy Services (NSE)', type: 'stock', digits: 2 },
  { ticker: 'HDFCBANK', yahoo: 'HDFCBANK.NS', description: 'HDFC Bank Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'ICICIBANK', yahoo: 'ICICIBANK.NS', description: 'ICICI Bank Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'SBIN', yahoo: 'SBIN.NS', description: 'State Bank of India (NSE)', type: 'stock', digits: 2 },
  { ticker: 'INFY', yahoo: 'INFY.NS', description: 'Infosys Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'BHARTIARTL', yahoo: 'BHARTIARTL.NS', description: 'Bharti Airtel Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'ITC', yahoo: 'ITC.NS', description: 'ITC Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'LT', yahoo: 'LT.NS', description: 'Larsen & Toubro Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'KOTAKBANK', yahoo: 'KOTAKBANK.NS', description: 'Kotak Mahindra Bank (NSE)', type: 'stock', digits: 2 },
  { ticker: 'AXISBANK', yahoo: 'AXISBANK.NS', description: 'Axis Bank Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'BAJFINANCE', yahoo: 'BAJFINANCE.NS', description: 'Bajaj Finance Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'MARUTI', yahoo: 'MARUTI.NS', description: 'Maruti Suzuki India (NSE)', type: 'stock', digits: 2 },
  { ticker: 'SUNPHARMA', yahoo: 'SUNPHARMA.NS', description: 'Sun Pharmaceutical (NSE)', type: 'stock', digits: 2 },
  { ticker: 'TITAN', yahoo: 'TITAN.NS', description: 'Titan Company Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'TATASTEEL', yahoo: 'TATASTEEL.NS', description: 'Tata Steel Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'HINDUNILVR', yahoo: 'HINDUNILVR.NS', description: 'Hindustan Unilever (NSE)', type: 'stock', digits: 2 },
  { ticker: 'ADANIENT', yahoo: 'ADANIENT.NS', description: 'Adani Enterprises Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'WIPRO', yahoo: 'WIPRO.NS', description: 'Wipro Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'NTPC', yahoo: 'NTPC.NS', description: 'NTPC Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'POWERGRID', yahoo: 'POWERGRID.NS', description: 'Power Grid Corp (NSE)', type: 'stock', digits: 2 },
  { ticker: 'ASIANPAINT', yahoo: 'ASIANPAINT.NS', description: 'Asian Paints Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'HAL', yahoo: 'HAL.NS', description: 'Hindustan Aeronautics Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'BEL', yahoo: 'BEL.NS', description: 'Bharat Electronics Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'TRENT', yahoo: 'TRENT.NS', description: 'Trent Ltd (NSE)', type: 'stock', digits: 2 },
];

const CORE_BY_TICKER = new Map(INDIA_CORE_SYMBOLS.map((s) => [s.ticker.toUpperCase(), s]));

function toYahooTicker(raw) {
  const clean = String(raw || '').trim().toUpperCase().replace(/^INDIA:/, '').replace(/^NSE:/, '');
  if (!clean) return '^NSEBANK';
  const hit = CORE_BY_TICKER.get(clean);
  if (hit) return hit.yahoo;
  if (clean.startsWith('^') || clean.endsWith('.NS') || clean.endsWith('.BO')) return clean;
  if (clean === 'NIFTY' || clean === 'NIFTY 50') return '^NSEI';
  if (clean === 'BANK NIFTY' || clean === 'NIFTY BANK') return '^NSEBANK';
  return `${clean}.NS`;
}

function yahooIntervalAndRange(tfStr) {
  const s = String(tfStr || '15').trim();
  const mExplicit = /^(\d*)\s*(M|mo|mos|mon|month|months)$/.exec(s);
  if (mExplicit) {
    const mult = Math.max(1, parseInt(mExplicit[1] || '1', 10));
    return { interval: '1mo', range: 'max', baseMs: 2_592_000_000, monthMult: mult };
  }
  const low = s.toLowerCase();
  if (/^(\d*)\s*s(ec|ecs|econd|econds)?$/.test(low)) {
    const sec = Math.max(1, parseInt(/^(\d*)/.exec(low)?.[1] || '1', 10));
    return { unsupportedSubMinute: true, interval: '1m', range: '7d', baseMs: 60_000, targetMs: sec * 1000 };
  }
  const wMatch = /^(\d*)\s*w(k|ks|eek|eeks)?$/.exec(low);
  if (wMatch) {
    const mult = Math.max(1, parseInt(wMatch[1] || '1', 10));
    return { interval: '1wk', range: '10y', baseMs: 604_800_000, targetMs: mult * 604_800_000 };
  }
  const dMatch = /^(\d*)\s*d(ay|ays)?$/.exec(low);
  if (dMatch) {
    const mult = Math.max(1, parseInt(dMatch[1] || '1', 10));
    return { interval: '1d', range: '10y', baseMs: 86_400_000, targetMs: mult * 86_400_000 };
  }
  let mins = NaN;
  const hMatch = /^(\d+)\s*h(r|rs|our|ours)?$/.exec(low);
  const minMatch = /^(\d+)\s*(m|min|mins|minute|minutes)?$/.exec(low);
  if (hMatch) mins = Math.max(1, parseInt(hMatch[1], 10)) * 60;
  else if (minMatch) mins = Math.max(1, parseInt(minMatch[1], 10));
  if (Number.isFinite(mins) && mins > 0) {
    if (mins === 1) return { interval: '1m', range: '7d', baseMs: 60_000, targetMs: 60_000 };
    if (mins === 2) return { interval: '2m', range: '60d', baseMs: 120_000, targetMs: 120_000 };
    if (mins === 5) return { interval: '5m', range: '60d', baseMs: 300_000, targetMs: 300_000 };
    if (mins === 15) return { interval: '15m', range: '60d', baseMs: 900_000, targetMs: 900_000 };
    if (mins === 30) return { interval: '30m', range: '60d', baseMs: 1_800_000, targetMs: 1_800_000 };
    if (mins % 43200 === 0 && mins >= 43200) return { interval: '1mo', range: 'max', baseMs: 2_592_000_000, monthMult: mins / 43200 };
    if (mins % 10080 === 0 && mins >= 10080) return { interval: '1wk', range: '10y', baseMs: 604_800_000, targetMs: (mins / 10080) * 604_800_000 };
    if (mins % 1440 === 0) return { interval: '1d', range: '10y', baseMs: 86_400_000, targetMs: mins * 60_000 };
    if (mins % 60 === 0) return { interval: '60m', range: '730d', baseMs: 3_600_000, targetMs: mins * 60_000 };
    if (mins % 30 === 0) return { interval: '30m', range: '60d', baseMs: 1_800_000, targetMs: mins * 60_000 };
    if (mins % 15 === 0) return { interval: '15m', range: '60d', baseMs: 900_000, targetMs: mins * 60_000 };
    if (mins % 5 === 0) return { interval: '5m', range: '60d', baseMs: 300_000, targetMs: mins * 60_000 };
    if (mins % 2 === 0) return { interval: '2m', range: '60d', baseMs: 120_000, targetMs: mins * 60_000 };
    return { interval: '1m', range: '7d', baseMs: 60_000, targetMs: mins * 60_000 };
  }
  return { interval: '15m', range: '60d', baseMs: 900_000, targetMs: 900_000 };
}

function resample(bars, targetMs) {
  if (!bars.length || !targetMs) return bars;
  const out = [];
  let cur = null;
  const IST_MS = 19_800_000;
  const SESSION_OFFSET_MS = (9 * 60 + 15) * 60_000; // NSE 09:15 IST open (TradingView BarBuilder alignment)
  for (const b of bars) {
    let key;
    if (targetMs < 86_400_000) {
      const istMid = Math.floor((b.time + IST_MS) / 86_400_000) * 86_400_000 - IST_MS;
      let sessStart = istMid + SESSION_OFFSET_MS;
      if (b.time < sessStart) sessStart -= 86_400_000;
      key = sessStart + Math.floor((b.time - sessStart) / targetMs) * targetMs;
    } else {
      key = Math.floor(b.time / targetMs) * targetMs;
    }
    if (!cur || cur.time !== key) {
      if (cur) out.push(cur);
      cur = { time: key, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume || 0 };
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume || 0;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function createIndiaYahooBridge({ onTick, angelone = null }) {
  const cache = new Map();
  const inflightChart = new Map();
  const quotes = new Map();
  const watchedTickers = new Set(['BANKNIFTY', 'NIFTY50', 'RELIANCE', 'TCS', 'HDFCBANK', 'ICICIBANK', 'SBIN', 'INFY']);

  function ingestTick(q) {
    if (!q?.symbol || !Number.isFinite(Number(q.price))) return;
    const clean = String(q.symbol).toUpperCase();
    quotes.set(clean, {
      symbol: clean,
      price: Number(q.price),
      changePct: q.changePct ?? quotes.get(clean)?.changePct ?? null,
      time: q.time || Date.now(),
    });
    onTick?.(quotes.get(clean));
  }

  async function fetchYahooChart(ySym, interval, range, period1Sec = null, period2Sec = null) {
    const useWindow = period1Sec != null && period2Sec != null;
    const reqKey = useWindow
      ? `${ySym}:${interval}:${period1Sec}:${period2Sec}`
      : `${ySym}:${interval}:${range}`;
    if (inflightChart.has(reqKey)) return inflightChart.get(reqKey);
    const p = (async () => {
      const url = useWindow
        ? `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ySym)}?interval=${encodeURIComponent(interval)}&period1=${period1Sec}&period2=${period2Sec}&includePrePost=false`
        : `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ySym)}?interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(range)}&includePrePost=false`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) return { meta: {}, bars: [] };
      const ts = result.timestamp || [];
      const q = result.indicators?.quote?.[0] || {};
      const bars = [];
      for (let i = 0; i < ts.length; i++) {
        const rO = q.open?.[i];
        const rH = q.high?.[i];
        const rL = q.low?.[i];
        const rC = q.close?.[i];
        if (rO == null || rH == null || rL == null || rC == null) continue;
        const open = Number(rO);
        const high = Number(rH);
        const low = Number(rL);
        const close = Number(rC);
        if (![open, high, low, close].every(Number.isFinite) || open <= 0 || close <= 0) continue;
        bars.push({
          time: Number(ts[i]) * 1000,
          open: Number(open.toFixed(2)),
          high: Number(high.toFixed(2)),
          low: Number(low.toFixed(2)),
          close: Number(close.toFixed(2)),
          volume: Number(q.volume?.[i] || 0),
        });
      }
      return { meta: result.meta || {}, bars };
    })().finally(() => {
      inflightChart.delete(reqKey);
    });
    inflightChart.set(reqKey, p);
    return p;
  }

  async function fetchYahoo1mDeep(ySym, endTsMs, fromMs, reqBarsCount) {
    // Yahoo allows 1m bars up to ~29 days back via 7-day period1/period2 windows
    const maxOldest = Date.now() - 28 * 86_400_000;
    const chunkMs = 7 * 86_400_000;
    const targetFloor = fromMs != null && Number.isFinite(fromMs) ? Math.max(maxOldest, fromMs - chunkMs) : maxOldest;
    const seen = new Map();
    let cursorTo = Math.min(Date.now(), Math.max(maxOldest + 60_000, endTsMs));
    let metaOut = {};
    for (let i = 0; i < 4 && cursorTo > targetFloor; i++) {
      const p2 = Math.floor(cursorTo / 1000);
      const p1 = Math.floor(Math.max(targetFloor, cursorTo - chunkMs) / 1000);
      if (p2 <= p1) break;
      try {
        const d = await fetchYahooChart(ySym, '1m', '7d', p1, p2);
        if (d.meta && !metaOut.regularMarketPrice) metaOut = d.meta;
        for (const bar of d.bars || []) seen.set(bar.time, bar);
      } catch {}
      if (seen.size >= reqBarsCount + 60) break;
      cursorTo = p1 * 1000 - 1;
    }
    return {
      meta: metaOut,
      bars: [...seen.values()].sort((a, b) => a.time - b.time),
    };
  }

  async function getBars(rawSym, tf = '15', { from = null, to = null, limit = 350, anchor = '' } = {}) {
    const clean = String(rawSym || 'BANKNIFTY').trim().toUpperCase();
    watchedTickers.add(clean);
    if (angelone?.isConfigured?.()) {
      try {
        const aoBars = await angelone.getBars(clean, tf, { from, to, limit, anchor });
        if (Array.isArray(aoBars) && aoBars.length) return aoBars;
      } catch {}
    }
    const ySym = toYahooTicker(clean);
    const spec = yahooIntervalAndRange(tf);
    if (spec.unsupportedSubMinute) return [];
    const { interval, range, baseMs, targetMs, monthMult } = spec;
    const reqLimit = Math.min(12000, Math.max(1, Number(limit) || 350));
    const endTs = to != null && Number.isFinite(Number(to)) ? Number(to) : null;
    const startTs = from != null && Number.isFinite(Number(from)) ? Number(from) : null;
    const needDeep1m = interval === '1m' && (
      (endTs != null && endTs < Date.now() - 5 * 86_400_000) ||
      (startTs != null && startTs < Date.now() - 5 * 86_400_000) ||
      reqLimit > 1600
    );
    const cacheKey = needDeep1m ? `${ySym}:1m:deep28d` : `${ySym}:${interval}`;
    const hit = cache.get(cacheKey);
    const maxAge = needDeep1m ? 60_000 : (interval === '1m' ? 5_000 : 10_000);

    let rawBars;
    if (hit && Date.now() - hit.at < maxAge) {
      rawBars = hit.bars;
    } else if (!needDeep1m && hit && Date.now() - hit.at < 120_000) {
      rawBars = hit.bars;
      void fetchYahooChart(ySym, interval, range)
        .then((data) => {
          if (data?.bars?.length) cache.set(cacheKey, { at: Date.now(), bars: data.bars });
        })
        .catch(() => {});
    } else {
      const data = needDeep1m
        ? await fetchYahoo1mDeep(ySym, endTs ?? Date.now(), startTs, reqLimit * Math.max(1, Math.round((targetMs || baseMs) / baseMs)))
        : await fetchYahooChart(ySym, interval, range);
      rawBars = data.bars;
      const meta = data.meta;
      if (Number.isFinite(Number(meta.regularMarketPrice))) {
        const price = Number(meta.regularMarketPrice);
        const prev = Number(meta.chartPreviousClose ?? meta.previousClose);
        const changePct = prev > 0 ? ((price - prev) / prev) * 100 : null;
        quotes.set(clean, {
          symbol: clean,
          price: Number(price.toFixed(2)),
          changePct,
          time: Number(meta.regularMarketTime) * 1000 || Date.now(),
        });
      }
      if (rawBars.length) {
        cache.set(cacheKey, { at: Date.now(), bars: rawBars });
        if (cache.size > 120) cache.delete(cache.keys().next().value);
      }
    }

    let out = rawBars;
    if (monthMult && monthMult >= 1) {
      const months = new Map();
      for (const b of out) {
        const d = new Date(b.time);
        const k = Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / monthMult) * monthMult, 1);
        const cur = months.get(k);
        if (!cur) months.set(k, { ...b, time: k });
        else {
          cur.high = Math.max(cur.high, b.high);
          cur.low = Math.min(cur.low, b.low);
          cur.close = b.close;
          cur.volume += b.volume || 0;
        }
      }
      out = [...months.values()];
    } else if (targetMs && targetMs > baseMs) {
      out = resample(out, targetMs);
    }

    const filtered = out.filter((b) => {
      if (startTs != null && b.time < startTs) return false;
      if (endTs != null && b.time > endTs) return false;
      return true;
    });
    if (anchor === 'from' && startTs != null) {
      return filtered.slice(0, reqLimit);
    }
    return filtered.slice(-reqLimit);
  }

  async function refreshQuotes(reqSyms = []) {
    if (angelone?.isConfigured?.()) {
      try {
        const aoQuotes = await angelone.refreshQuotes(reqSyms);
        if (Array.isArray(aoQuotes) && aoQuotes.length) {
          for (const q of aoQuotes) quotes.set(q.symbol, q);
          const needPct = [...new Set([...watchedTickers, ...reqSyms.map((s) => s.toUpperCase())])]
            .filter((s) => !quotes.has(s) || quotes.get(s)?.changePct == null)
            .slice(0, 8);
          if (!needPct.length) return [...quotes.values()];
          await Promise.allSettled(
            needPct.map(async (clean) => {
              try {
                const { meta, bars } = await fetchYahooChart(toYahooTicker(clean), '1d', '5d');
                const price = quotes.get(clean)?.price ?? Number(meta.regularMarketPrice ?? bars?.[bars.length - 1]?.close);
                const prev = bars?.length >= 2 ? bars[bars.length - 2].close : Number(meta.chartPreviousClose ?? meta.previousClose);
                if (Number.isFinite(price) && prev > 0) {
                  quotes.set(clean, {
                    symbol: clean,
                    price: Number(price.toFixed(2)),
                    changePct: Number((((price - prev) / prev) * 100).toFixed(2)),
                    time: quotes.get(clean)?.time || Date.now(),
                  });
                }
              } catch {}
            })
          );
          return [...quotes.values()];
        }
      } catch {}
    }
    const syms = [...new Set([...watchedTickers, ...reqSyms.map((s) => s.toUpperCase())])].slice(0, 15);
    await Promise.allSettled(
      syms.map(async (clean) => {
        const ySym = toYahooTicker(clean);
        try {
          const { meta } = await fetchYahooChart(ySym, '1m', '1d');
          const price = Number(meta.regularMarketPrice);
          const prev = Number(meta.chartPreviousClose ?? meta.previousClose);
          if (Number.isFinite(price)) {
            const q = {
              symbol: clean,
              price: Number(price.toFixed(2)),
              changePct: prev > 0 ? ((price - prev) / prev) * 100 : null,
              time: Number(meta.regularMarketTime) * 1000 || Date.now(),
            };
            quotes.set(clean, q);
            onTick?.(q);
          }
        } catch {}
      })
    );
    return [...quotes.values()];
  }

  function listSymbols() {
    const base = INDIA_CORE_SYMBOLS.map((s) => ({
      ticker: s.ticker,
      description: s.description,
      type: s.type,
      digits: s.digits,
      live: true,
    }));
    const aoList = angelone?.listSymbols?.() || [];
    if (!aoList.length) return base;
    const seen = new Set(base.map((b) => b.ticker));
    const merged = [...base];
    for (const s of aoList) {
      if (seen.has(s.ticker)) continue;
      seen.add(s.ticker);
      merged.push(s);
    }
    return merged;
  }

  return {
    ingestTick,
    listSymbols,
    getBars,
    refreshQuotes,
    getQuotesCached: () => [...quotes.values()],
  };
}
