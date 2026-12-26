// NoobChart Azure FXCM API Server (ForexConnect C++ Ingestor + SQLite WAL Candle DB).
// Serves /api/fxcm/market (100% compatible with desktop/fxcm-feed.mjs) and /api/fxcm/stream (SSE).
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import {
  bgRefreshAllowed,
  createCandleDB,
  createGapVerdicts,
  hasUnsettledClosed,
  liveServeMode,
  serveHistorical,
} from './candle-db.mjs';
import { canonicalizeBars, isLiveTailStale } from './canonical-bars.mjs';
import { calendarHistory } from './calendar-history.mjs';

const FEED_KEY = String(process.env.FEED_KEY || '').trim();
if (!FEED_KEY || FEED_KEY.length < 32) {
  throw new Error('Missing or weak FEED_KEY');
}
const AUTH_BUF = Buffer.from('Bearer ' + FEED_KEY);
const INGESTOR_BIN = process.env.INGESTOR_BIN || '/opt/noobchart-fxcm/fxcm_ingestor';
const DB_PATH = process.env.CANDLE_DB_PATH || '/var/lib/noobchart-fxcm/candles.db';
const PORT = Number(process.env.PORT || 8080);

const STEPS = { '1': 1, '2': 2, '3': 3, '5': 5, '15': 15, '30': 30, '60': 60, '120': 120, '240': 240, D: 1440, W: 10080, M: 43200 };
const WARM_SYMBOLS = ['XAUUSD', 'USOIL', 'UKOIL', 'EURUSD', 'GBPUSD', 'USDJPY', 'NAS100', 'SPX500', 'US30', 'BTCUSD', 'ETHUSD', 'XRPUSD'];
const WARM_TFS = ['1', '5', '15', '30', '60', '120', '240', 'D', 'W', 'M'];

const db = createCandleDB(DB_PATH);
const symbols = new Map();
const quotes = new Map();
const liveRings = new Map();
const requests = new Map();
const pendingQueue = [];
const inflightRemote = new Map();
const sseClients = new Set();

let child = null;
let phase = 'connecting';
let seq = 0;
let reqSeq = 0;
let closing = false;
let failures = 0;
let retryTimer = null;
let warmTimer = null;
let warmList = [];
let warmRunning = false;
let lastPushAt = 0;
let ingestorRestarts = 0;
const bgRefreshSet = new Set();
// "SYM|TF" -> when the last live PriceHistoryAPI refresh of the series started or finished.
// Background refreshes wait BG_REFRESH_MIN_MS after it (bgRefreshAllowed).
const liveRefreshAt = new Map();
const BG_REFRESH_MIN_MS = 2_000;
const BG_REFRESH_MAX_QUEUED = 8;
const SSE_PING_MS = 15_000;
// Gap verdicts of historical reads (candle-db.createGapVerdicts): 'closure' for a suspect range
// FXCM confirmed empty, 'nodata' for a hole FXCM confirmed empty. Memory only, lost on restart.
const gapVerdicts = createGapVerdicts();

const normKey = (s) => String(s || '').replaceAll('/', '').toUpperCase();

function pushTick(ticker, time, bid, ask) {
  const prev = quotes.get(ticker);
  if (prev && (time < prev.time || (time === prev.time && bid === prev.bid && ask === prev.ask))) return;
  const tick = { ticker, time, bid, ask, seq: ++seq };
  quotes.set(ticker, tick);
  lastPushAt = Date.now();
  db.onTick(ticker, time, bid);
  let ring = liveRings.get(ticker);
  if (!ring) {
    ring = [];
    liveRings.set(ticker, ring);
  }
  ring.push(tick);
  if (ring.length > 240) ring.splice(0, ring.length - 180);
  if (sseClients.size) {
    const payload = `event: tick\ndata: ${JSON.stringify(tick)}\n\n`;
    for (const res of sseClients) {
      try { res.write(payload); } catch { sseClients.delete(res); }
    }
  }
}

// nc:raw-queue:start
// The serialized PriceHistoryAPI queue. Tests load this block as text in vm with fakes for the
// module-level names it uses (requests, pendingQueue, inflightRemote, child, phase, symbols,
// quotes, db, canonicalizeBars, reqSeq), so it must not reference anything else.
// `complete` is true only when the ingestor sent `end` for the request; a timeout, a write
// failure, a closed ingestor, a full queue or a non-ready ingestor resolve complete: false.
function finishReq(id, complete = false) {
  const job = requests.get(id);
  if (!job) return;
  clearTimeout(job.timer);
  requests.delete(id);
  const raw = complete
    ? [...job.rows.values()].filter((b) => !job.to || b.time <= job.to).sort((a, b) => a.time - b.time)
    : [];
  const clean = canonicalizeBars(raw, job.tf, job.ticker, {
    stripStaleFlatTail: job.to === 0,
    refPrice: quotes.get(job.ticker)?.bid || 0,
  });
  if (clean.length) {
    db.putBars(job.ticker, job.tf, clean, {
      refPrice: quotes.get(job.ticker)?.bid || 0,
      touchMeta: job.to === 0,
      fetchedAt: job.startedAt || 0,
    });
  }
  job.resolve({ rows: clean, complete: complete === true });
  drainQueue();
}

function drainQueue() {
  // Strictly serialize MarketDataSnapshot requests inside libForexConnect to eliminate C++ races/segfaults.
  while (requests.size < 1 && pendingQueue.length && child && phase === 'ready') {
    pendingQueue.shift().start();
  }
}

// Resolves {rows, complete}. Identical in-flight requests share one ingestor call.
function fetchRawResult(ticker, tf, to = 0, maxBars = 300) {
  const dedupeKey = `${ticker}|${tf}|${to}|${maxBars}`;
  if (inflightRemote.has(dedupeKey)) return inflightRemote.get(dedupeKey);
  if (!child || phase !== 'ready' || !symbols.has(ticker)) return Promise.resolve({ rows: [], complete: false });
  const jobPromise = new Promise((resolve) => {
    const dispatch = () => {
      const id = String(++reqSeq);
      requests.set(id, {
        ticker,
        tf,
        to,
        startedAt: Date.now(),
        rows: new Map(),
        resolve,
        timer: setTimeout(() => finishReq(id, false), 18_000),
      });
      try {
        child.stdin.write(`bars ${symbols.get(ticker).name} ${tf} ${Math.trunc(to)} ${Math.min(1200, Math.max(1, maxBars))} ${id}\n`);
      } catch {
        finishReq(id, false);
      }
    };
    if (requests.size >= 1) {
      if (pendingQueue.length >= 64) {
        resolve({ rows: [], complete: false });
        return;
      }
      pendingQueue.push({ start: dispatch });
    } else {
      dispatch();
    }
  }).finally(() => inflightRemote.delete(dedupeKey));
  inflightRemote.set(dedupeKey, jobPromise);
  return jobPromise;
}

// Rows only, as before: calRemote and the refresh path keep their behavior.
function fetchRaw(ticker, tf, to = 0, maxBars = 300) {
  return fetchRawResult(ticker, tf, to, maxBars).then((r) => r.rows);
}
// nc:raw-queue:end

const calRemote = calendarHistory(async (p) => {
  const rows = await fetchRaw(p.symbol, p.tf, Number(p.to) || 0, Math.min(1200, Number(p.depth) || 300));
  return { phase, bars: rows };
});

// Returns {bars, meta}. `meta` holds only the gap fields that are set (noData, gapBefore, gapFrom,
// pending) and is empty for a connected read, so the /bars body stays {phase, count, bars}.
//   Historical (to > 0): candle-db.serveHistorical serves the connected run at the suspect cut
//   level, fills a blocking gap from FXCM at the gap cursor (at most 2 fills) and marks holes.
//   Live (to = 0): the connected run at the hole cut level; liveServeMode, bgRefreshAllowed and
//   refreshRemote are unchanged and get the connected count. When a hole cut the window, meta gets
//   gapBefore (oldest bar of the served run) and gapFrom (newest bar of the older era).
// 2m and 3m are served from the 1m base rows, cut before aggregation.
async function loadBars(ticker, tf, to = 0, depth = 300) {
  const safeDepth = Math.min(2400, Math.max(1, Math.trunc(Number(depth) || 300)));
  const baseTf = ['2', '3'].includes(tf) ? '1' : tf;
  const mult = baseTf === tf ? 1 : Number(tf);
  const needBase = Math.min(2400, safeDepth * mult + mult);

  // Aggregate M1 -> M2/M3 cleanly
  const finish = (baseRows) => {
    if (!baseRows.length) return [];
    if (baseTf === tf) return baseRows.slice(-safeDepth);
    const out = [];
    const ms = STEPS[tf] * 60_000;
    for (const b of baseRows) {
      if (to && b.time > to) continue;
      const key = Math.floor(b.time / ms) * ms;
      const last = out.at(-1);
      if (last?.time === key) {
        last.high = Math.max(last.high, b.high);
        last.low = Math.min(last.low, b.low);
        last.close = b.close;
        last.volume += b.volume;
      } else {
        out.push({ ...b, time: key });
      }
    }
    if (mult > 1 && out.length > 1 && out[0].time < baseRows[0].time) out.shift();
    return out.slice(-safeDepth);
  };

  if (to > 0) {
    const served = await serveHistorical({
      db,
      verdicts: gapVerdicts,
      fetchRawResult,
      ready: () => !closing && phase === 'ready',
      refPrice: () => quotes.get(ticker)?.bid || 0,
    }, { symbol: ticker, tf: baseTf, to, need: needBase });
    const bars = finish(served.bars);
    const meta = { ...served.meta };
    if (Object.hasOwn(meta, 'noData')) meta.noData = bars.length === 0;
    return { bars, meta };
  }

  const live = db.getConnectedBars(ticker, baseTf, to, needBase, { cut: 'hole' });
  const cached = live.bars;
  let gap = live.gap;
  const updatedAt = db.getUpdatedAt(ticker, baseTf);
  const isCal = ['D', 'W', 'M'].includes(baseTf);
  const stepMs = (STEPS[baseTf] || 15) * 60_000;
  const now = Date.now();
  const staleLive = !to && cached.length > 0 && isLiveTailStale(cached, baseTf, now, ticker);
  const ageMs = now - updatedAt;
  const ticksFlowing = lastPushAt > 0 && now - lastPushAt < 30_000;
  // Serve policy (candle-db.liveServeMode): 'db' answers from SQLite, 'swr' answers from SQLite and
  // refreshes from PriceHistoryAPI in the background, 'sync' refreshes first. A live series that
  // ticks keep current is served at once at any age; a volume-0 closed row near the tail forces a
  // refresh so the official FXCM bar replaces it. `cachedCount` is the connected run, so a window
  // cut by a hole refreshes like a short one. Refreshes only run while the ingestor is ready.
  const mode = liveServeMode({
    to,
    tf: baseTf,
    cachedCount: cached.length,
    needBase,
    staleTail: staleLive,
    ageMs,
    ticksFlowing,
    formingCurrent: !to && db.isFormingCurrent(ticker, baseTf, now),
    unsettledClosed: !to && hasUnsettledClosed(cached, baseTf, now, ticker),
  });

  let baseRows = cached;
  const rk = `${ticker}|${baseTf}`;
  const refreshRemote = async () => {
    const fetchStartAt = Date.now();
    if (!to) liveRefreshAt.set(rk, fetchStartAt);
    try {
      const reqDepth = Math.min(1200, Math.max(300, needBase));
      const pages = Math.min(2, Math.max(1, Math.ceil(needBase / reqDepth)));
      let cursor = to;
      const fetched = [];
      for (let i = 0; i < pages; i++) {
        if (closing) return;
        let chunk;
        if (isCal && i === 0) {
          const res = await calRemote({ op: 'bars', symbol: ticker, tf: baseTf, to: cursor, depth: reqDepth }, 14_500);
          chunk = res?.bars || [];
        } else {
          chunk = await fetchRaw(ticker, baseTf, cursor, reqDepth);
        }
        // The DB is closed on shutdown: never touch it after closing.
        if (closing) return;
        if (!chunk.length) break;
        fetched.unshift(...chunk);
        if (chunk.length < Math.min(250, reqDepth - 50) || (!to && i === 0 && cached.length >= needBase - 5 && !staleLive)) break;
        const nextCursor = chunk[0].time - 1;
        if (cursor > 0 && nextCursor >= cursor) break;
        cursor = nextCursor;
        if (!to && db.getBars(ticker, baseTf, 0, needBase).length >= needBase) break;
      }
      if (fetched.length && !closing) {
        db.putBars(ticker, baseTf, fetched, {
          refPrice: quotes.get(ticker)?.bid || 0,
          touchMeta: !to,
          fetchedAt: fetchStartAt,
        });
      }
    } finally {
      if (!to) liveRefreshAt.set(rk, Date.now());
    }
  };
  if (mode === 'swr') {
    // Answer from SQLite now; refresh in the background, deduplicated per series, only while the
    // ingestor queue is short and at most once per BG_REFRESH_MIN_MS per series.
    if (!closing && phase === 'ready' && bgRefreshAllowed({
      inflight: bgRefreshSet.has(rk),
      queued: pendingQueue.length,
      lastAt: liveRefreshAt.get(rk) || 0,
      now,
      minIntervalMs: BG_REFRESH_MIN_MS,
      maxQueued: BG_REFRESH_MAX_QUEUED,
    })) {
      bgRefreshSet.add(rk);
      void refreshRemote().catch(() => {}).finally(() => bgRefreshSet.delete(rk));
    }
  } else if (mode === 'sync' && phase === 'ready') {
    await refreshRemote();
    ({ bars: baseRows, gap } = db.getConnectedBars(ticker, baseTf, to, needBase, { cut: 'hole' }));
  }
  const meta = gap ? { gapBefore: gap.nextTime, gapFrom: gap.prevTime } : {};
  return { bars: finish(baseRows), meta };
}

function scheduleWarm() {
  if (warmRunning || closing || phase !== 'ready') return;
  if (!warmList.length) {
    warmList = [];
    for (const tf of WARM_TFS) {
      for (const s of WARM_SYMBOLS) {
        if (symbols.has(s)) warmList.push([s, tf]);
      }
    }
  }
  warmRunning = true;
  const runNext = async () => {
    if (closing || phase !== 'ready' || !warmList.length) {
      warmRunning = false;
      return;
    }
    if (requests.size === 0 && pendingQueue.length === 0) {
      const [s, tf] = warmList.shift();
      try { await loadBars(s, tf, 0, tf === '1' ? 910 : 300); } catch {}
    }
    warmTimer = setTimeout(runNext, 450);
    warmTimer.unref?.();
  };
  warmTimer = setTimeout(runNext, 1200);
  warmTimer.unref?.();
}

function receive(line) {
  const [type, s, ...v] = line.trim().split(' ');
  if (type === 'connecting') phase = 'connecting';
  if (type === 'authorized') phase = 'loading';
  if (type === 'symbol' && /^[a-z0-9./_-]+$/i.test(s)) {
    const ticker = normKey(s);
    symbols.set(ticker, { ticker, name: s, digits: Math.min(10, Math.max(0, Number(v[0]) || 0)) });
  }
  if (type === 'ready') {
    phase = 'ready';
    failures = 0;
    scheduleWarm();
    drainQueue();
  }
  if (type === 'tick') {
    const ticker = normKey(s);
    const [ts, bid, ask] = v.map(Number);
    if (symbols.has(ticker) && ts > 0 && ts <= Date.now() + 5000 && bid > 0 && ask >= bid) {
      pushTick(ticker, ts, bid, ask);
    }
  }
  if (type === 'bar' && requests.has(s)) {
    const [time, open, high, low, close, volume] = v.map(Number);
    if (time > 0 && time <= Date.now() + 5000 && open > 0 && close > 0 && low > 0 && high >= low) {
      const hi = Math.max(high, open, close);
      const lo = Math.min(low, open, close);
      requests.get(s).rows.set(time, { time, open, high: hi, low: lo, close, volume: Math.max(0, volume || 0) });
    }
  }
  if (type === 'end') finishReq(s, true);
  if (type === 'disconnected' && phase === 'ready') {
    phase = 'disconnected';
    try { child?.stdin.end('quit\n'); } catch {}
  }
  if (type === 'error') {
    console.error('[ingestor]', line);
    phase = 'session-failed';
  }
}

function startIngestor() {
  if (closing || child) return;
  phase = 'connecting';
  symbols.clear();
  child = spawn(INGESTOR_BIN, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      HOME: '/var/lib/noobchart-fxcm',
      PATH: '/usr/bin:/bin',
      LD_LIBRARY_PATH: '/opt/forexconnect/bin',
      FXCM_USER: process.env.FXCM_USER || '',
      FXCM_PASSWORD: process.env.FXCM_PASSWORD || '',
      FXCM_URL: process.env.FXCM_URL || 'http://www.fxcorporate.com/Hosts.jsp',
      FXCM_CONNECTION: process.env.FXCM_CONNECTION || 'Demo',
    },
  });
  child.stderr?.on('data', (d) => console.error('[ingestor-stderr]', d.toString().trim().slice(0, 400)));
  child.stdin.on('error', () => {});
  createInterface({ input: child.stdout }).on('line', receive);
  const proc = child;
  proc.once('close', (code) => {
    clearTimeout(warmTimer);
    warmRunning = false;
    if (child === proc) child = null;
    for (const id of [...requests.keys()]) finishReq(id, false);
    if (closing) return;
    ingestorRestarts++;
    console.error('[ingestor] exited code=', code);
    failures++;
    const delay = phase === 'session-failed' ? 60_000 : Math.min(120_000, 3000 * 2 ** Math.min(failures, 5));
    retryTimer = setTimeout(startIngestor, delay);
    retryTimer.unref?.();
  });
}

// Keep Offers quotes alive during active market hours
setInterval(() => {
  if (child && phase === 'ready' && Date.now() - lastPushAt > 15_000) {
    try { child.stdin.write('refresh\n'); } catch {}
  }
}, 20_000).unref();

// SSE keepalive: a comment line every 15 s lets the Mac engine tell a quiet market from a dead
// stream. Clients whose socket is gone are dropped. The `tick` event format is unchanged.
const ssePingTimer = setInterval(() => {
  for (const res of sseClients) {
    if (res.destroyed || res.writableEnded) {
      sseClients.delete(res);
      continue;
    }
    try { res.write(': ping\n\n'); } catch { sseClients.delete(res); }
  }
}, SSE_PING_MS);
ssePingTimer.unref();

const respCache = new Map();
const rateBuckets = new Map();
function allowIp(ip) {
  const now = Date.now();
  let b = rateBuckets.get(ip);
  if (!b || now - b.start >= 10_000) {
    if (rateBuckets.size > 4096) {
      for (const [k, v] of rateBuckets) if (now - v.start >= 10_000) rateBuckets.delete(k);
    }
    b = { start: now, count: 0 };
    rateBuckets.set(ip, b);
  }
  return ++b.count <= 240;
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');

  if (req.method === 'GET' && req.url === '/healthz') {
    const dbStats = db.stats();
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({
      phase,
      symbols: symbols.size,
      dbBars: dbStats.bars,
      formingSeries: dbStats.formingSeries,
      inFlight: requests.size,
      queued: pendingQueue.length,
      ingestorRestarts,
      ageSeconds: lastPushAt ? Math.round((Date.now() - lastPushAt) / 1000) : null,
      memMB: Math.round(process.memoryUsage().rss / 1_048_576),
    }));
  }

  const tok = Buffer.from(req.headers.authorization || '');
  if (req.method !== 'GET' || tok.length !== AUTH_BUF.length || !timingSafeEqual(tok, AUTH_BUF)) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    return res.end('{}');
  }
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
  if (!allowIp(ip)) {
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '2' });
    return res.end('{"phase":"rate-limited"}');
  }

  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/fxcm/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(': connected\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    if (url.pathname !== '/api/fxcm/market' || url.search.length > 1000) throw new Error('bad-path');
    res.setHeader('Content-Type', 'application/json');
    const args = Object.fromEntries(url.searchParams);
    if (!['symbols', 'ticks', 'bars'].includes(args.op)) throw new Error('bad-op');

    if (args.op === 'symbols') {
      const body = JSON.stringify({ phase, count: symbols.size, symbols: [...symbols.values()] });
      return res.end(body);
    }
    if (args.op === 'ticks') {
      const wanted = new Set(String(args.symbol || '').split(',').slice(0, 24).map((x) => x.trim().toUpperCase()).filter(Boolean));
      const since = Math.max(0, Number(args.since) || 0);
      const cutoff = Date.now() - 60_000;
      const ticks = [];
      for (const t of wanted) {
        const ring = liveRings.get(t);
        if (!ring) continue;
        for (let i = ring.length - 1; i >= 0; i--) {
          const q = ring[i];
          if (q.seq <= since || q.time <= cutoff) break;
          ticks.push(q);
        }
      }
      ticks.sort((a, b) => a.seq - b.seq);
      return res.end(JSON.stringify({
        phase,
        count: symbols.size,
        seq,
        quotes: [...wanted].map((t) => quotes.get(t)).filter(Boolean),
        ticks,
      }));
    }

    const ticker = String(args.symbol || '').toUpperCase();
    const tf = String(args.tf || '15');
    if (!Object.hasOwn(STEPS, tf) || !/^[A-Z0-9._-]{1,48}$/.test(ticker)) throw new Error('bad-args');
    const to = Math.max(0, Math.min(Date.now(), Math.trunc(Number(args.to) || 0)));
    const depth = Math.min(2400, Math.max(1, Math.trunc(Number(args.depth) || 300)));
    const cKey = `${ticker}|${tf}|${to}|${depth}`;
    const wantsGz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    // Only cache historical (to > 0) responses; live (to === 0) reads come straight from SQLite+forming
    // in < 1ms so live candle closes never snap backwards to a cached snapshot.
    if (to > 0) {
      const hit = respCache.get(cKey);
      if (hit && Date.now() < hit.exp) {
        if (wantsGz && hit.gz) { res.setHeader('Content-Encoding', 'gzip'); return res.end(hit.gz); }
        return res.end(hit.body);
      }
    }
    const { bars, meta } = await loadBars(ticker, tf, to, depth);
    // Gap fields (noData, gapBefore, gapFrom, pending) are added only when set; a connected read
    // keeps exactly {phase, count, bars}.
    const body = JSON.stringify({ phase, count: symbols.size, bars, ...meta });
    const gz = body.length > 1500 ? gzipSync(body, { level: 1 }) : null;
    // A pending answer (the gap could not be verified this time) is never cached.
    if (to > 0 && bars.length && !meta.pending && phase === 'ready') {
      const ttl = to < Date.now() - 86_400_000 ? 600_000 : 10_000;
      respCache.delete(cKey);
      respCache.set(cKey, { body, gz, exp: Date.now() + ttl });
      if (respCache.size > 256) respCache.delete(respCache.keys().next().value);
    }
    if (wantsGz && gz) { res.setHeader('Content-Encoding', 'gzip'); return res.end(gz); }
    return res.end(body);
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end('{}');
  }
});

server.keepAliveTimeout = 65_000;
server.listen(PORT, '127.0.0.1', () => {
  console.log(`[noobchart-fxcm] listening on 127.0.0.1:${PORT}`);
  startIngestor();
});

const shutdown = () => {
  closing = true;
  clearTimeout(retryTimer);
  clearTimeout(warmTimer);
  clearInterval(ssePingTimer);
  try { child?.stdin.end('quit\n'); } catch {}
  db.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
