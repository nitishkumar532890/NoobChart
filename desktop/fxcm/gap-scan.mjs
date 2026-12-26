// Loopback gap diagnostic (design section 9, P0 history gaps).
//
// createGapScan reads, for each requested FXCM series, the window the engine serves (`query`, the
// path the WebView uses) and up to 3 raw historical pages straight from the HTTPS reader (`page`,
// before history-reader cuts them), one request at a time on the background bar queue. It returns
// summaries only: counts, times, gap classes and prices. Never bars, URLs or keys.
//
// createDiagHandler turns GET /fxcm-diag?symbols=A,B&tfs=15,60&depth=1..3 into {status, body}.
// It refuses anything a web page could send (any Origin header, a Sec-Fetch-Site other than
// absent or `none`, non-GET), validates the parameters, starts at most one scan per 10 s and
// runs one scan at a time. Callers poll the same URL (or the bare route) for progress.

import { classifyBarGap, missingTradingUnits } from './canonical-bars.mjs';

export const GAP_SCAN_LIMITS = Object.freeze({
  maxSymbols: 12,
  maxTfs: 12,
  minDepth: 1,
  maxDepth: 3,
  startIntervalMs: 10_000,
  // A finished scan is returned for the same parameters for this long instead of starting a
  // new one, so a poll loop with the start URL ends on `done`.
  reuseMs: 60_000,
});

const PAGE_TIMEOUT_MS = 9_500;

function toBars(list) {
  const out = [];
  for (const b of Array.isArray(list) ? list : []) {
    const time = Number(b?.time);
    if (Number.isFinite(time)) out.push({ time, close: Number(b.close) });
  }
  out.sort((a, b) => a.time - b.time);
  const dedup = [];
  for (const b of out) {
    if (dedup.length && dedup.at(-1).time === b.time) dedup[dedup.length - 1] = b;
    else dedup.push(b);
  }
  return dedup;
}

// Summary of an ascending, deduplicated series: no bar values except the time range.
export function summarizeGaps(bars, tf, symbol = '') {
  const rows = toBars(bars);
  let holes = 0, suspects = 0, largest = null;
  for (let i = 1; i < rows.length; i++) {
    const prevTime = rows[i - 1].time, nextTime = rows[i].time;
    const cls = classifyBarGap(prevTime, nextTime, tf, symbol);
    if (cls === 'hole') holes++;
    else if (cls === 'suspect') suspects++;
    const missing = missingTradingUnits(prevTime, nextTime, tf, symbol);
    const span = nextTime - prevTime;
    if (!largest || missing > largest.missing || (missing === largest.missing && span > largest.nextTime - largest.prevTime)) {
      largest = { prevTime, nextTime, missing, cls };
    }
  }
  return {
    count: rows.length,
    firstTime: rows.length ? rows[0].time : null,
    lastTime: rows.length ? rows.at(-1).time : null,
    largestGap: largest,
    holes,
    suspects,
  };
}

function bidOf(q) {
  const v = typeof q === 'number' ? q : Number(q?.bid);
  return Number.isFinite(v) && v > 0 ? v : null;
}

function samePrice(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
}

const phaseOf = res => (res && typeof res.phase === 'string' ? res.phase : 'invalid');

// query(p)  -> engine feed query (served, cut) answer {phase, bars}
// page(p, timeout) -> raw HTTPS reader answer {phase, bars, noData?, gapBefore?, gapFrom?}
// quote(symbol) -> latest bid (number) or a quote object with `bid`
export function createGapScan({ query, page, quote = () => null, now = Date.now } = {}) {
  if (typeof query !== 'function' || typeof page !== 'function') throw new TypeError('gap-scan: query and page are required');

  async function scanSeries(symbol, tf, depth) {
    let servedRes;
    try {
      // op 'warm' is the feed's background read of the served live window: it shares the chart
      // cache entry, runs on the background bar queue and never rewrites the saved chart choice.
      servedRes = await query({ op: 'warm', symbol, tf });
    } catch {
      servedRes = { phase: 'error' };
    }
    const servedBars = phaseOf(servedRes) === 'ready' ? toBars(servedRes.bars) : [];
    const served = { phase: phaseOf(servedRes), ...summarizeGaps(servedBars, tf, symbol) };

    // Raw pages: walk left from the served window with to-anchored cursors, before the engine
    // cut. The raw side joins the served window and every raw page, so a page from another era
    // shows up as a hole at its join.
    // 'skipped': the served window is empty, so there is no cursor to walk left from.
    let rawPhase = servedBars.length ? 'ready' : 'skipped', pages = 0, noData = 0;
    let rawBars = servedBars.slice();
    let cursor = servedBars.length ? servedBars[0].time - 1 : 0;
    for (let i = 0; i < depth && cursor > 0; i++) {
      let res;
      try {
        res = await page({ op: 'bars', symbol, tf, to: cursor, prefetch: true }, PAGE_TIMEOUT_MS);
      } catch {
        res = { phase: 'error' };
      }
      pages++;
      if (phaseOf(res) !== 'ready') { rawPhase = phaseOf(res); break; }
      if (res.noData === true) noData++;
      const got = toBars(res.bars).filter(b => b.time <= cursor);
      if (!got.length) break;
      rawBars = toBars(got.concat(rawBars));
      cursor = got[0].time - 1;
    }
    const raw = { phase: rawPhase, pages, noData, ...summarizeGaps(rawBars, tf, symbol) };

    const lastClose = servedBars.length && Number.isFinite(servedBars.at(-1).close) ? servedBars.at(-1).close : null;
    let bid;
    try { bid = bidOf(quote(symbol)); } catch { bid = null; }
    return { symbol, tf, served, raw, lastClose, bid, closeEqualsBid: samePrice(lastClose, bid) };
  }

  // Scans every symbol × timeframe in order, one request at a time.
  async function run({ symbols, tfs, depth = 1, onProgress = () => {}, shouldStop = () => false } = {}) {
    const syms = Array.isArray(symbols) ? symbols : [];
    const frames = Array.isArray(tfs) ? tfs : [];
    if (!syms.length || !frames.length) throw new RangeError('gap-scan: symbols and tfs are required');
    if (syms.length > GAP_SCAN_LIMITS.maxSymbols || frames.length > GAP_SCAN_LIMITS.maxTfs) throw new RangeError('gap-scan: scan too large');
    const d = Math.trunc(Number(depth));
    if (!(d >= GAP_SCAN_LIMITS.minDepth && d <= GAP_SCAN_LIMITS.maxDepth)) throw new RangeError('gap-scan: depth out of range');
    const total = syms.length * frames.length;
    const results = [];
    for (const symbol of syms) {
      for (const tf of frames) {
        if (shouldStop()) return results;
        results.push(await scanSeries(symbol, tf, d));
        onProgress({ done: results.length, total, results, at: now() });
      }
    }
    return results;
  }

  return { run, scanSeries };
}

function headerMap(headers) {
  const out = new Map();
  if (!headers) return out;
  // Map and fetch Headers expose get() and entries(); Node's req.headers is a plain object.
  const entries = typeof headers.get === 'function' && typeof headers.entries === 'function'
    ? headers.entries()
    : Object.entries(headers);
  for (const [k, v] of entries) out.set(String(k).toLowerCase(), v);
  return out;
}

function parseList(raw) {
  if (raw == null) return null;
  const items = String(raw).split(',').map(s => s.trim()).filter(Boolean);
  return [...new Set(items)];
}

function tfAllowed(tfMinutes, tf) {
  if (!tfMinutes) return false;
  if (tfMinutes instanceof Set) return tfMinutes.has(tf);
  if (Array.isArray(tfMinutes)) return tfMinutes.includes(tf);
  return Object.hasOwn(tfMinutes, tf);
}

export function createDiagHandler({ scan, now = Date.now, tfMinutes, tickerRe = /^[A-Z0-9._-]{1,48}$/ } = {}) {
  if (!scan || typeof scan.run !== 'function') throw new TypeError('gap-scan: scan is required');
  let state = 'idle', progress = { done: 0, total: 0 }, results = [], error = null;
  let lastStart = -Infinity, finishedAt = -Infinity, paramsKey = '', stopped = false;

  const snapshot = (status = 200) => ({
    status,
    body: {
      ok: true,
      state,
      progress: { ...progress },
      results: results.slice(),
      ...(error ? { error } : {}),
    },
  });
  const fail = (status, message) => ({ status, body: { ok: false, error: message } });

  function start(symbols, tfs, depth, key) {
    state = 'running';
    progress = { done: 0, total: symbols.length * tfs.length };
    results = [];
    error = null;
    lastStart = now();
    paramsKey = key;
    Promise.resolve()
      .then(() => scan.run({
        symbols, tfs, depth,
        onProgress: p => { if (!stopped) { progress = { done: p.done, total: p.total }; results = p.results.slice(); } },
        shouldStop: () => stopped,
      }))
      .then(list => { if (Array.isArray(list)) results = list.slice(); })
      .catch(() => { error = 'scan failed'; })
      .finally(() => { state = 'done'; finishedAt = now(); });
  }

  function handle({ method, headers, url } = {}) {
    if (String(method || '').toUpperCase() !== 'GET') return fail(405, 'method not allowed');
    const h = headerMap(headers);
    if (h.has('origin')) return fail(403, 'origin rejected');
    const site = h.get('sec-fetch-site');
    if (site != null && String(site).toLowerCase() !== 'none') return fail(403, 'cross-site rejected');
    if (stopped) return fail(503, 'closed');
    let params;
    try { params = new URL(String(url || '/'), 'http://127.0.0.1').searchParams; } catch { return fail(400, 'bad url'); }

    const symbols = parseList(params.get('symbols'));
    const tfs = parseList(params.get('tfs'));
    const depthRaw = params.get('depth');
    // The bare route (no scan parameters) is a poll of the latest scan.
    if (symbols == null && tfs == null && depthRaw == null) return snapshot();
    if (!symbols?.length || !tfs?.length) return fail(400, 'symbols and tfs are required');
    if (symbols.length > GAP_SCAN_LIMITS.maxSymbols) return fail(400, 'too many symbols');
    if (tfs.length > GAP_SCAN_LIMITS.maxTfs) return fail(400, 'too many timeframes');
    if (!symbols.every(s => tickerRe.test(s))) return fail(400, 'invalid symbol');
    if (!tfs.every(tf => tfAllowed(tfMinutes, tf))) return fail(400, 'invalid timeframe');
    let depth = 1;
    if (depthRaw != null) {
      if (!/^\d$/.test(depthRaw)) return fail(400, 'invalid depth');
      depth = Number(depthRaw);
      if (depth < GAP_SCAN_LIMITS.minDepth || depth > GAP_SCAN_LIMITS.maxDepth) return fail(400, 'invalid depth');
    }
    const key = JSON.stringify([symbols, tfs, depth]);
    const t = now();
    if (state === 'running') return key === paramsKey ? snapshot() : fail(409, 'scan running');
    if (state === 'done' && key === paramsKey && t - finishedAt < GAP_SCAN_LIMITS.reuseMs) return snapshot();
    if (t - lastStart < GAP_SCAN_LIMITS.startIntervalMs) return fail(429, 'scan start rate limited');
    start(symbols, tfs, depth, key);
    return snapshot(202);
  }

  return {
    handle,
    status: () => snapshot().body,
    close() { stopped = true; },
  };
}
