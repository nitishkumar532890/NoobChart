import http from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { createBrokerBridge } from './broker-bridge.mjs';

const ROOT = new URL('./public/', import.meta.url).pathname;
const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 8080);
const DATA_FEED_URL = (process.env.DATA_FEED_URL || '').replace(/\/+$/, '');
const BACKUP_FEED_URL = (process.env.BACKUP_FEED_URL || '').replace(/\/+$/, '');
const FEED_URLS = [...new Set([
  DATA_FEED_URL,
  BACKUP_FEED_URL,
  ...(process.env.DATA_FEED_URLS || '').split(',').map((u) => u.trim().replace(/\/+$/, '')),
].filter(Boolean))];
const SYNC_WORKER_URL = (process.env.SYNC_WORKER_URL || '').replace(/\/+$/, '');
const FEED_ONLY = process.env.NOOBCHART_FEED_ONLY === '1';
const WORKER_ONLY = process.env.NOOBCHART_WORKER_ONLY === '1';
const FEED_DEDICATED = process.env.NOOBCHART_FEED_DEDICATED === '1';
const NODE_ROLE = process.env.NODE_ROLE || (FEED_ONLY ? 'feed' : WORKER_ONLY ? 'worker' : 'web');
const TELEGRAM_ALERTS_ENABLED = process.env.NOOBCHART_TELEGRAM_ENABLED === '1';
let bridge = null;
let bridgeInitPromise = null;
const feedDownUntil = new Map();

function resolveAllowedCorsOrigin(origin) {
  const raw = String(origin || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (
      u.protocol === 'https:' &&
      (host === 'www.noobchart.com' ||
        host === 'noobchart.com' ||
        host === 'feed.noobchart.com' ||
        /^noobchart(-[a-z0-9-]+)?\.vercel\.app$/.test(host))
    ) {
      return `${u.protocol}//${u.host}`;
    }
    if (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      (host === '127.0.0.1' || host === 'localhost' || host === '[::1]')
    ) {
      return `${u.protocol}//${u.host}`;
    }
  } catch {}
  return '';
}

function buildCorsHeaders(req) {
  const allowedOrigin = req ? resolveAllowedCorsOrigin(req.headers?.origin) : '';
  if (!allowedOrigin) return {};
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-MT5-Token',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function getActiveFeedUrls() {
  const now = Date.now();
  return FEED_URLS.filter((u) => now >= (feedDownUntil.get(u) || 0));
}

async function getBridge() {
  if (bridge) return bridge;
  if (WORKER_ONLY) return null;
  if (!bridgeInitPromise) {
    bridgeInitPromise = createBrokerBridge()
      .then((b) => {
        bridge = b;
        return b;
      })
      .catch((err) => {
        bridgeInitPromise = null;
        console.error('[bridge-init]', err?.message || err);
        return null;
      });
  }
  return bridgeInitPromise;
}

if (!FEED_URLS.length && !WORKER_ONLY) {
  await getBridge();
} else if (!WORKER_ONLY && process.env.NOOBCHART_DISABLE_FALLBACK_BRIDGE !== '1') {
  // Warm fallback bridge quietly after startup so web node can seamlessly take over if feeds sleep
  setTimeout(() => { void getBridge(); }, 2500);
}

const PROXY_CACHE_MAX = Math.max(50, Number(process.env.NC_PROXY_CACHE_MAX || 600));
const TAIL_CACHE_MAX = Math.max(40, Number(process.env.NC_TAIL_CACHE_MAX || 250));
const feedHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 128 });
const feedHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 128 });
const proxyCache = new Map();
const proxyInflight = new Map();
let workerWarmedAt = null;
let workerWarmCount = 0;
let prewarmRunning = false;

async function prewarmCatalogCache() {
  if ((!WORKER_ONLY && FEED_URLS.length) || process.env.NOOBCHART_DISABLE_WARM === '1' || prewarmRunning) return;
  prewarmRunning = true;
  try {
    const targetBase =
      (process.env.WARM_TARGET_URL || '').replace(/\/+$/, '') ||
      getActiveFeedUrls()[0] ||
      FEED_URLS[0] ||
      (!WORKER_ONLY && !FEED_URLS.length ? `http://127.0.0.1:${PORT}` : '');
    if (!targetBase) return;
    const endpoints = [
      '/api/brokers/status',
      '/api/ctrader/symbols?broker=pepperstone',
      '/api/india/symbols',
      '/api/ctrader/quotes?broker=pepperstone&symbols=XAUUSD,EURUSD,GBPUSD,USDJPY,GBPJPY,AUDUSD,NAS100,US500,US30,BTCUSD,ETHUSD,XAGUSD',
      '/api/india/quotes?symbols=BANKNIFTY,NIFTY50',
      '/api/ctrader/bars?broker=pepperstone&symbol=XAUUSD&tf=15&limit=350',
      '/api/ctrader/bars?broker=pepperstone&symbol=XAUUSD&tf=5&limit=350',
      '/api/ctrader/bars?broker=pepperstone&symbol=XAUUSD&tf=1&limit=350',
      '/api/ctrader/bars?broker=pepperstone&symbol=XAUUSD&tf=60&limit=350',
      '/api/ctrader/bars?broker=pepperstone&symbol=EURUSD&tf=15&limit=350',
      '/api/ctrader/bars?broker=pepperstone&symbol=BTCUSD&tf=15&limit=350',
      '/api/india/bars?symbol=BANKNIFTY&tf=15&limit=350',
      '/api/india/bars?symbol=NIFTY50&tf=15&limit=350',
    ];
    let okCount = 0;
    for (const ep of endpoints) {
      try {
        const r = await fetch(new URL(ep, targetBase), {
          headers: { 'x-nc-warm': '1' },
          signal: AbortSignal.timeout(12_000),
        });
        if (r.ok) okCount += 1;
      } catch {}
      await new Promise((r) => setTimeout(r, 450));
    }
    workerWarmCount = okCount;
    workerWarmedAt = new Date().toISOString();
  } finally {
    prewarmRunning = false;
  }
}

if (WORKER_ONLY || (!FEED_URLS.length && process.env.NOOBCHART_DISABLE_WARM !== '1')) {
  const initialDelay = WORKER_ONLY ? (3_000 + Math.floor(Math.random() * 8_000)) : 6_000;
  setTimeout(() => { void prewarmCatalogCache(); }, initialDelay);
  setInterval(() => { void prewarmCatalogCache(); }, 90_000);
}

function proxyCacheTtl(reqUrl) {
  if (
    reqUrl.startsWith('/api/ctrader/symbols') ||
    reqUrl.startsWith('/api/india/symbols')
  ) {
    return { freshMs: 240_000, staleMs: 900_000 };
  }
  if (
    reqUrl.startsWith('/api/ctrader/quotes') ||
    reqUrl.startsWith('/api/india/quotes')
  ) {
    return { freshMs: 3_000, staleMs: 30_000 };
  }
  if (
    reqUrl.startsWith('/api/ctrader/bars') ||
    reqUrl.startsWith('/api/india/bars')
  ) {
    const toMatch = reqUrl.match(/[?&]to=(\d+)/);
    if (toMatch) {
      const toMs = Number(toMatch[1]);
      return Number.isFinite(toMs) && toMs < Date.now() - 180_000
        ? { freshMs: 1_800_000, staleMs: 3_600_000 }
        : { freshMs: 300_000, staleMs: 900_000 };
    }
    return { freshMs: 12_000, staleMs: 240_000 };
  }
  return null;
}

const tailBarCache = new Map();
function pruneWorkerCaches() {
  const now = Date.now();
  for (const [k, v] of proxyCache) {
    if (!v || now - (v.at || 0) > 3_600_000) proxyCache.delete(k);
  }
  while (proxyCache.size > PROXY_CACHE_MAX) proxyCache.delete(proxyCache.keys().next().value);
  for (const [k, v] of tailBarCache) {
    if (!v || now - (v.at || 0) > 900_000) tailBarCache.delete(k);
  }
  while (tailBarCache.size > TAIL_CACHE_MAX) tailBarCache.delete(tailBarCache.keys().next().value);
}
setInterval(pruneWorkerCaches, 120_000);
function buildBarsSliceEntry(parsedJson, templateHeaders, reqLimit) {
  const sliced = Array.isArray(parsedJson?.bars) ? parsedJson.bars.slice(-reqLimit) : [];
  const body = Buffer.from(JSON.stringify({ ...parsedJson, bars: sliced }));
  const headers = { ...templateHeaders, 'content-length': String(body.length) };
  const gz = body.length >= 512 ? gzipSync(body, { level: 5 }) : null;
  return { status: 200, headers, body, gz, at: Date.now() };
}

function parseTailBarReq(reqUrl) {
  if (!reqUrl.startsWith('/api/ctrader/bars') && !reqUrl.startsWith('/api/india/bars')) return null;
  if (reqUrl.includes('from=') || reqUrl.includes('to=')) return null;
  try {
    const u = new URL(reqUrl, 'http://localhost');
    const reqLimit = Math.max(1, Math.min(50_000, Number(u.searchParams.get('limit') || 350)));
    const isSeconds = /^\d+S$/i.test(String(u.searchParams.get('tf') || '').trim());
    const supersetLimit = Math.max(reqLimit, isSeconds ? 360 : 600);
    u.searchParams.delete('limit');
    const tailKey = `${u.pathname}?${u.searchParams.toString()}`;
    u.searchParams.set('limit', String(supersetLimit));
    const warmUrl = `${u.pathname}?${u.searchParams.toString()}`;
    return { tailKey, exactUrl: reqUrl, warmUrl, reqLimit, supersetLimit };
  } catch {
    return null;
  }
}

function sendCachedEntry(res, hit, wantsGzip, corsHeaders = {}) {
  const vary = corsHeaders.Vary ? 'Origin, Accept-Encoding' : 'Accept-Encoding';
  if (wantsGzip && hit.gz) {
    res.writeHead(hit.status, {
      ...hit.headers,
      ...corsHeaders,
      'content-encoding': 'gzip',
      vary,
      'content-length': String(hit.gz.length),
    });
    res.end(hit.gz);
  } else {
    res.writeHead(hit.status, {
      ...hit.headers,
      ...corsHeaders,
      vary,
    });
    res.end(hit.body);
  }
}

async function handleWithLocalBridge(req, res) {
  const b = await getBridge();
  if (b && (await b.handleRequest(req, res))) return true;
  if (!res.headersSent) {
    res.writeHead(502, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...buildCorsHeaders(req),
    });
    res.end('{"ok":false,"error":"Data feed upstream unreachable"}');
  } else if (!res.writableEnded) {
    res.end();
  }
  return false;
}

async function fetchSingleFeed(baseUrl, reqUrl, isWarm = false) {
  try {
    const r = await fetch(new URL(reqUrl, baseUrl), {
      method: 'GET',
      headers: isWarm ? { 'x-nc-warm': '1' } : void 0,
      signal: AbortSignal.timeout(reqUrl.includes('/bars') ? 12_000 : 4_500),
    });
    const status = r.status || 502;
    const body = Buffer.from(await r.arrayBuffer());
    const looksBroken =
      status >= 400 ||
      body.includes('machine_cooldown') ||
      (reqUrl.includes('/bars') && body.includes('"bars":[]'));
    if (status === 200 && !looksBroken && body.length > 20) {
      const headers = {
        'content-type': r.headers.get('content-type') || 'application/json; charset=utf-8',
        'cache-control': r.headers.get('cache-control') || 'no-store',
        'content-length': String(body.length),
        vary: 'Accept-Encoding',
      };
      const gz = body.length >= 512 ? gzipSync(body, { level: 5 }) : null;
      return { ok: true, entry: { status, headers, body, gz, at: Date.now() } };
    }
    if (status >= 500 || status === 429 || body.includes('machine_cooldown')) {
      feedDownUntil.set(baseUrl, Date.now() + 25_000);
    }
  } catch {
    feedDownUntil.set(baseUrl, Date.now() + 25_000);
  }
  return { ok: false };
}

async function fetchFromLocalBridge(reqUrl, isWarm = false) {
  const b = await getBridge();
  if (!b) return { ok: false };
  return new Promise((resolvePromise) => {
    let status = 500;
    let resHeaders = {};
    const chunks = [];
    const synthReq = {
      method: 'GET',
      url: reqUrl,
      headers: isWarm ? { 'x-nc-warm': '1' } : {},
      on() {},
    };
    const synthRes = {
      req: synthReq,
      headersSent: false,
      writableEnded: false,
      writeHead(code, hdrs = {}) {
        status = code || 200;
        resHeaders = hdrs;
        this.headersSent = true;
        return this;
      },
      write(chunk) {
        if (chunk != null) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        return true;
      },
      end(chunk) {
        if (chunk != null) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        this.writableEnded = true;
        const body = Buffer.concat(chunks);
        const looksBroken =
          status !== 200 ||
          body.includes('machine_cooldown') ||
          (reqUrl.includes('/bars') && body.includes('"bars":[]'));
        if (!looksBroken && body.length > 20) {
          const headers = {
            'content-type': resHeaders['Content-Type'] || resHeaders['content-type'] || 'application/json; charset=utf-8',
            'cache-control': resHeaders['Cache-Control'] || resHeaders['cache-control'] || 'no-store',
            'content-length': String(body.length),
            vary: 'Accept-Encoding',
          };
          const gz = body.length >= 512 ? gzipSync(body, { level: 5 }) : null;
          resolvePromise({ ok: true, entry: { status: 200, headers, body, gz, at: Date.now() } });
        } else {
          resolvePromise({ ok: false, rawStatus: status, rawHeaders: resHeaders, rawBody: body });
        }
      },
    };
    b.handleRequest(synthReq, synthRes)
      .then((handled) => {
        if (!handled && !synthRes.writableEnded) resolvePromise({ ok: false });
      })
      .catch(() => resolvePromise({ ok: false }));
  });
}

function fetchAndCacheFromFeed(reqUrl, cacheKey = reqUrl, tailMeta = null, isWarm = false) {
  if (proxyInflight.has(cacheKey)) return proxyInflight.get(cacheKey);
  const p = (async () => {
    const useLocalOnly = !FEED_URLS.length;
    const candidates = useLocalOnly ? ['local'] : getActiveFeedUrls();
    const existingTail = tailMeta ? tailBarCache.get(tailMeta.tailKey) : null;
    // Cold MISS fetches exact requested limit (e.g. 350) quickly; warm/superset requests preserve deep limit (600)
    const targetLimit = tailMeta
      ? (isWarm || (existingTail && existingTail.fetchedLimit >= tailMeta.supersetLimit)
          ? tailMeta.supersetLimit
          : tailMeta.reqLimit)
      : 0;
    const targetFetchUrl = tailMeta
      ? (targetLimit >= tailMeta.supersetLimit ? tailMeta.warmUrl : tailMeta.exactUrl)
      : reqUrl;
    for (const baseUrl of candidates) {
      const res = useLocalOnly
        ? await fetchFromLocalBridge(targetFetchUrl, isWarm)
        : await fetchSingleFeed(baseUrl, targetFetchUrl, isWarm);
      if (res.ok && res.entry) {
        if (tailMeta) {
          try {
            const parsed = JSON.parse(res.entry.body.toString('utf8'));
            if (Array.isArray(parsed?.bars) && parsed.bars.length) {
              const prev = tailBarCache.get(tailMeta.tailKey);
              const keepPrev = prev && prev.fetchedLimit > targetLimit && prev.parsed?.bars?.length >= prev.fetchedLimit && Date.now() - prev.at < 120_000;
              if (!keepPrev) {
                const supersetEntry = {
                  at: Date.now(),
                  fetchedLimit: targetLimit,
                  headers: res.entry.headers,
                  parsed,
                  byLimit: new Map([[targetLimit, res.entry]]),
                };
                tailBarCache.set(tailMeta.tailKey, supersetEntry);
                while (tailBarCache.size > TAIL_CACHE_MAX) tailBarCache.delete(tailBarCache.keys().next().value);
                const sliceHit = supersetEntry.byLimit.get(tailMeta.reqLimit) || buildBarsSliceEntry(parsed, res.entry.headers, tailMeta.reqLimit);
                supersetEntry.byLimit.set(tailMeta.reqLimit, sliceHit);
                return { ok: true, entry: sliceHit };
              }
              const sliceHit = buildBarsSliceEntry(parsed, res.entry.headers, tailMeta.reqLimit);
              return { ok: true, entry: sliceHit };
            }
          } catch {}
        }
        proxyCache.set(cacheKey, res.entry);
        while (proxyCache.size > PROXY_CACHE_MAX) proxyCache.delete(proxyCache.keys().next().value);
        return res;
      }
      if (useLocalOnly && res.rawStatus) {
        return res;
      }
    }
    return { ok: false };
  })().finally(() => {
    proxyInflight.delete(cacheKey);
  });
  proxyInflight.set(cacheKey, p);
  return p;
}

function sendRawFallback(res, result, corsHeaders) {
  if (!result?.rawBody || !result?.rawStatus) return false;
  res.writeHead(result.rawStatus, {
    'Content-Type': result.rawHeaders?.['Content-Type'] || result.rawHeaders?.['content-type'] || 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...corsHeaders,
    'Content-Length': String(result.rawBody.length),
  });
  res.end(result.rawBody);
  return true;
}

function proxyToDataFeed(req, res) {
  const reqUrl = req.url || '/';
  const corsHeaders = buildCorsHeaders(req);
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  const wantsGzip = acceptEnc.includes('gzip');
  const ttl = req.method === 'GET' ? proxyCacheTtl(reqUrl) : null;
  const isWarm = req.headers['x-nc-warm'] === '1';
  const hasOrigin = Boolean(!FEED_URLS.length || getActiveFeedUrls().length);
  if (ttl) {
    const tailMeta = parseTailBarReq(reqUrl);
    if (tailMeta) {
      const tHit = tailBarCache.get(tailMeta.tailKey);
      const tAge = tHit ? Date.now() - tHit.at : Infinity;
      const covers = Boolean(tHit && tHit.parsed?.bars?.length >= tailMeta.reqLimit);
      const sliceFromTail = () => {
        if (!tHit) return null;
        let entry = tHit.byLimit.get(tailMeta.reqLimit);
        if (!entry) {
          entry = buildBarsSliceEntry(tHit.parsed, tHit.headers, tailMeta.reqLimit);
          tHit.byLimit.set(tailMeta.reqLimit, entry);
        }
        return entry;
      };
      const inflightKey = isWarm ? `${tailMeta.tailKey}:warm` : `${tailMeta.tailKey}:${tailMeta.reqLimit}`;
      if (isWarm && covers && tAge < 75_000) {
        sendCachedEntry(res, sliceFromTail(), wantsGzip, corsHeaders);
        return;
      }
      if (!isWarm && covers && tAge < ttl.freshMs) {
        sendCachedEntry(res, sliceFromTail(), wantsGzip, corsHeaders);
        return;
      }
      if (!isWarm && covers && tAge < ttl.staleMs) {
        sendCachedEntry(res, sliceFromTail(), wantsGzip, corsHeaders);
        if (hasOrigin) {
          void fetchAndCacheFromFeed(reqUrl, inflightKey, tailMeta, tHit.fetchedLimit >= tailMeta.supersetLimit);
        }
        return;
      }
      if (!hasOrigin) {
        void handleWithLocalBridge(req, res);
        return;
      }
      void fetchAndCacheFromFeed(reqUrl, inflightKey, tailMeta, isWarm).then((result) => {
        if (result?.ok && result.entry) {
          sendCachedEntry(res, result.entry, wantsGzip, corsHeaders);
          return;
        }
        const fallbackSlice = covers ? sliceFromTail() : null;
        if (fallbackSlice) {
          sendCachedEntry(res, fallbackSlice, wantsGzip, corsHeaders);
          return;
        }
        if (sendRawFallback(res, result, corsHeaders)) return;
        void handleWithLocalBridge(req, res);
      });
      return;
    }

    const hit = proxyCache.get(reqUrl);
    const age = hit ? Date.now() - hit.at : Infinity;
    if (!isWarm && hit && age < ttl.freshMs) {
      sendCachedEntry(res, hit, wantsGzip, corsHeaders);
      return;
    }
    if (!isWarm && hit && age < ttl.staleMs) {
      sendCachedEntry(res, hit, wantsGzip, corsHeaders);
      if (hasOrigin) {
        void fetchAndCacheFromFeed(reqUrl);
      }
      return;
    }
    if (!hasOrigin) {
      void handleWithLocalBridge(req, res);
      return;
    }
    void fetchAndCacheFromFeed(reqUrl).then((result) => {
      if (result?.ok && result.entry) {
        sendCachedEntry(res, result.entry, wantsGzip, corsHeaders);
        return;
      }
      if (hit) {
        sendCachedEntry(res, hit, wantsGzip, corsHeaders);
        return;
      }
      if (sendRawFallback(res, result, corsHeaders)) return;
      void handleWithLocalBridge(req, res);
    });
    return;
  }

  const upstreamBase = getActiveFeedUrls()[0];
  if (!upstreamBase) {
    void handleWithLocalBridge(req, res);
    return;
  }

  const cleanReqUrl = String(req.url || '/');
  if (!/^\/api\/[A-Za-z0-9_/?=&.,%:-]*$/.test(cleanReqUrl) || cleanReqUrl.includes('//') || cleanReqUrl.includes('\\')) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders });
    res.end('{"ok":false,"error":"Invalid API path"}');
    return;
  }
  const target = new URL(cleanReqUrl, upstreamBase);
  const client = target.protocol === 'https:' ? https : http;
  const agent = target.protocol === 'https:' ? feedHttpsAgent : feedHttpAgent;
  const headers = { host: target.host };
  if (req.headers['accept']) headers['accept'] = req.headers['accept'];
  if (req.headers['origin']) headers['origin'] = req.headers['origin'];
  if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
  if (req.headers['content-length']) headers['content-length'] = req.headers['content-length'];
  if (req.headers['x-mt5-token']) headers['x-mt5-token'] = req.headers['x-mt5-token'];
  if (req.headers['authorization']) headers['authorization'] = req.headers['authorization'];
  const upstream = client.request(
    target,
    { method: req.method, headers, agent },
    (upRes) => {
      const resHeaders = { ...upRes.headers, ...corsHeaders };
      delete resHeaders['content-security-policy'];
      delete resHeaders['transfer-encoding'];
      const status = upRes.statusCode || 502;
      if (status >= 500 || status === 429) {
        feedDownUntil.set(upstreamBase, Date.now() + 25_000);
        upRes.resume();
        void handleWithLocalBridge(req, res);
        return;
      }
      res.writeHead(status, resHeaders);
      upRes.pipe(res);
    }
  );
  upstream.setTimeout(reqUrl.includes('/stream') ? 0 : 4_500, () => {
    upstream.destroy(new Error('Upstream timeout'));
  });
  upstream.on('error', () => {
    feedDownUntil.set(upstreamBase, Date.now() + 25_000);
    if (!res.headersSent) {
      void handleWithLocalBridge(req, res);
    } else if (!res.writableEnded) {
      res.end();
    }
  });
  req.pipe(upstream);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.exe': 'application/vnd.microsoft.portable-executable',
  '.zip': 'application/zip',
  '.dmg': 'application/x-apple-diskimage',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.svg', '.json', '.webmanifest', '.txt']);
const cache = new Map();

const RESOLVED_ROOT = resolve(ROOT);

async function resolveFile(urlPath) {
  let reqPath;
  try {
    reqPath = decodeURIComponent((urlPath || '/').split('?')[0]);
  } catch {
    throw new Error('Bad URL encoding');
  }
  if (reqPath.includes('\0') || reqPath.includes('\\')) throw new Error('Invalid path');
  const rawSegments = reqPath.split('/').filter(Boolean);
  if (rawSegments.some((s) => s.startsWith('.') || s === '..')) {
    throw new Error('Blocked path segment');
  }
  const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  const safe = normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
  let filePath = resolve(RESOLVED_ROOT, safe);
  if (filePath !== RESOLVED_ROOT && !filePath.startsWith(RESOLVED_ROOT + sep)) {
    throw new Error('Path escape blocked');
  }
  let info = await stat(filePath).catch(() => null);
  if (!info || info.isDirectory()) {
    const htmlPath = `${filePath.replace(/\/$/, '')}.html`;
    const htmlInfo = await stat(htmlPath).catch(() => null);
    if (htmlInfo && htmlInfo.isFile() && htmlPath.startsWith(RESOLVED_ROOT + sep)) {
      filePath = htmlPath;
      info = htmlInfo;
    } else {
      filePath = join(RESOLVED_ROOT, 'index.html');
      info = await stat(filePath);
    }
  }
  return { filePath, mtimeMs: info.mtimeMs };
}

async function getAsset(filePath, mtimeMs, reqUrl) {
  const hit = cache.get(filePath);
  if (hit && hit.mtimeMs === mtimeMs) return hit;

  const raw = await readFile(filePath);
  const ext = extname(filePath);
  const contentType = MIME[ext] || 'application/octet-stream';
  const etag = `"${createHash('sha1').update(raw).digest('hex').slice(0, 16)}"`;
  const isHtml = ext === '.html';
  const isImmutable = filePath.includes('/brand/') || /\?v=\d+/.test(reqUrl || '');
  const cacheControl = isHtml
    ? 'no-store, no-cache, must-revalidate, max-age=0'
    : isImmutable
      ? 'public, max-age=31536000, immutable'
      : 'public, no-cache, must-revalidate, max-age=0';

  const canCompress = COMPRESSIBLE.has(ext) && raw.length >= 1024;
  const entry = {
    mtimeMs,
    contentType,
    etag,
    cacheControl,
    raw,
    br: canCompress ? brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } }) : null,
    gz: canCompress ? gzipSync(raw, { level: 6 }) : null,
  };
  if (raw.length <= 2_000_000 && cache.size < 160) {
    cache.set(filePath, entry);
  }
  return entry;
}

const apiPostBuckets = new Map();
function allowApiPost(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local').split(',')[0].trim();
  const now = Date.now();
  let rec = apiPostBuckets.get(ip);
  if (!rec || now - rec.at > 60_000) {
    rec = { at: now, count: 0 };
    apiPostBuckets.set(ip, rec);
    if (apiPostBuckets.size > 2000) apiPostBuckets.clear();
  }
  rec.count += 1;
  return rec.count <= 180;
}

const server = http.createServer(async (req, res) => {
  try {
    const rawReqUrl = req.url || '/';
    const cleanPathNoQuery = rawReqUrl.split('?')[0];
    const corsHeaders = buildCorsHeaders(req);
    if (req.method === 'OPTIONS' && (rawReqUrl.startsWith('/api/') || cleanPathNoQuery === '/healthz')) {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }
    if (req.method === 'POST' && rawReqUrl.startsWith('/api/') && !allowApiPost(req)) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...corsHeaders });
      res.end('{"ok":false,"error":"Rate limit exceeded"}');
      return;
    }
    if (cleanPathNoQuery === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...corsHeaders });
      res.end(JSON.stringify({
        ok: true,
        role: NODE_ROLE,
        feedDedicated: FEED_DEDICATED,
        telegramAlerts: TELEGRAM_ALERTS_ENABLED,
        workerWarmedAt,
        workerWarmCount,
      }));
      return;
    }

    if (cleanPathNoQuery === '/api/cluster/status') {
      const checkHealth = async (baseUrl, name) => {
        if (!baseUrl) return { name, configured: false, ok: false };
        try {
          const r = await fetch(new URL('/healthz', baseUrl), { signal: AbortSignal.timeout(2_500) });
          const j = r.ok ? await r.json() : null;
          return { name, configured: true, ok: Boolean(j?.ok), detail: j };
        } catch (err) {
          return { name, configured: true, ok: false, error: String(err?.message || err) };
        }
      };
      const checks = [
        checkHealth(DATA_FEED_URL, 'feed'),
        ...(BACKUP_FEED_URL ? [checkHealth(BACKUP_FEED_URL, 'feedBackup')] : []),
        checkHealth(SYNC_WORKER_URL, 'worker'),
      ];
      const extraNodes = await Promise.all(checks);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...corsHeaders });
      res.end(JSON.stringify({
        ok: true,
        nodes: [
          { name: 'web', ok: true, role: NODE_ROLE, port: PORT },
          ...extraNodes,
        ],
      }));
      return;
    }

    if (WORKER_ONLY) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders });
      res.end('{"ok":false,"error":"Worker/cache node"}');
      return;
    }

    if (rawReqUrl.startsWith('/api/')) {
      const cleanReqUrl = String(rawReqUrl);
      if (!/^\/api\/[A-Za-z0-9_/?=&.,%:-]*$/.test(cleanReqUrl) || cleanReqUrl.includes('..') || cleanReqUrl.includes('//') || cleanReqUrl.includes('\\')) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders });
        res.end('{"ok":false,"error":"Invalid API path"}');
        return;
      }
      if (FEED_URLS.length || (req.method === 'GET' && proxyCacheTtl(cleanReqUrl))) {
        proxyToDataFeed(req, res);
        return;
      }
      const b = await getBridge();
      if (b && (await b.handleRequest(req, res))) return;
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders });
      res.end('{"ok":false,"error":"API endpoint not found"}');
      return;
    }

    if (FEED_ONLY) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders });
      res.end('{"ok":false,"error":"Feed-only API node"}');
      return;
    }

    if (FEED_DEDICATED) {
      const safePath = /^\/[A-Za-z0-9_./-]*$/.test(cleanPathNoQuery) ? cleanPathNoQuery : '/';
      res.writeHead(301, {
        Location: `https://www.noobchart.com${safePath}`,
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }

    const { filePath, mtimeMs } = await resolveFile(req.url);
    const asset = await getAsset(filePath, mtimeMs, req.url);
    const cleanPath = (req.url || '').split('?')[0];
    const headers = {
      'Content-Type': asset.contentType,
      'Cache-Control': asset.cacheControl,
      ETag: asset.etag,
      Vary: 'Accept-Encoding',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    };
    if (asset.contentType.startsWith('text/html')) {
      headers['Content-Security-Policy'] = [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://accounts.google.com https://apis.google.com https://static.cloudflareinsights.com",
        "worker-src 'self' blob:",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: https: blob:",
        "connect-src 'self' https://feed.noobchart.com https://*.supabase.co wss://*.supabase.co https://api.binance.com https://api.binance.us https://fapi.binance.com wss://stream.binance.com:9443 wss://stream.binance.com wss://stream.binance.us:9443 wss://fstream.binance.com https://api.exchange.coinbase.com wss://ws-feed.exchange.coinbase.com https://api.kraken.com wss://ws.kraken.com https://api.hyperliquid.xyz wss://api.hyperliquid.xyz https://accounts.google.com https://cloudflareinsights.com http://127.0.0.1:45110 http://localhost:45110",
        "frame-src 'self' https://accounts.google.com https://*.supabase.co",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'none'",
      ].join('; ');
    }
    if (cleanPath.startsWith('/downloads/')) {
      const dlName = cleanPath.split('/').pop() || 'download';
      headers['Content-Disposition'] = `attachment; filename="${dlName.replace(/"/g, '')}"`;
      headers['Cache-Control'] = 'public, max-age=300, must-revalidate';
    }

    if (req.headers['if-none-match'] === asset.etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }

    const acceptEnc = String(req.headers['accept-encoding'] || '');
    let body = asset.raw;
    if (asset.br && acceptEnc.includes('br')) {
      headers['Content-Encoding'] = 'br';
      body = asset.br;
    } else if (asset.gz && acceptEnc.includes('gzip')) {
      headers['Content-Encoding'] = 'gzip';
      body = asset.gz;
    }

    headers['Content-Length'] = String(body.length);
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
});

process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err?.message || err);
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err?.message || err);
});

if (NODE_ROLE === 'web' && (FEED_URLS.length || SYNC_WORKER_URL)) {
  const pulseCluster = () => {
    for (const baseUrl of FEED_URLS) {
      fetch(new URL('/healthz', baseUrl), { signal: AbortSignal.timeout(3500) })
        .then(async (r) => {
          if (r.ok) {
            const j = await r.json().catch(() => null);
            if (j?.ok) feedDownUntil.delete(baseUrl);
          }
        })
        .catch(() => {});
    }
    if (SYNC_WORKER_URL) {
      fetch(new URL('/healthz', SYNC_WORKER_URL), { signal: AbortSignal.timeout(3500) }).catch(() => {});
    }
  };
  setInterval(pulseCluster, 25_000);
}

server.listen(PORT, HOST, () => {
  console.log(`NoobChart [${NODE_ROLE}] server listening on http://${HOST}:${PORT}`);
});
