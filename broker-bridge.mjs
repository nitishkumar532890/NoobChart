import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createCTraderClient, normalizeCtraderBrokerKey } from './ctrader-bridge.mjs';
import { createIndiaYahooBridge } from './india-bridge.mjs';
import { createAngelOneBridge } from './angelone-bridge.mjs';

const DEFAULT_EXNESS_SYMBOLS = [
  { ticker: 'XAUUSD', description: 'Gold / US Dollar · Exness', type: 'commodity', digits: 2 },
  { ticker: 'EURUSD', description: 'Euro / US Dollar · Exness', type: 'forex', digits: 5 },
  { ticker: 'GBPUSD', description: 'British Pound / US Dollar · Exness', type: 'forex', digits: 5 },
  { ticker: 'USDJPY', description: 'US Dollar / Japanese Yen · Exness', type: 'forex', digits: 3 },
  { ticker: 'BTCUSD', description: 'Bitcoin / US Dollar · Exness', type: 'crypto', digits: 2 },
  { ticker: 'ETHUSD', description: 'Ethereum / US Dollar · Exness', type: 'crypto', digits: 2 },
  { ticker: 'USOIL', description: 'WTI Crude Oil · Exness', type: 'commodity', digits: 2 },
];

const DEFAULT_OANDA_SYMBOLS = [
  { ticker: 'XAU_USD', description: 'Gold / US Dollar · OANDA', type: 'commodity' },
  { ticker: 'EUR_USD', description: 'Euro / US Dollar · OANDA', type: 'forex' },
  { ticker: 'GBP_USD', description: 'British Pound / US Dollar · OANDA', type: 'forex' },
  { ticker: 'USD_JPY', description: 'US Dollar / Japanese Yen · OANDA', type: 'forex' },
  { ticker: 'AUD_USD', description: 'Australian Dollar / US Dollar · OANDA', type: 'forex' },
  { ticker: 'USD_CAD', description: 'US Dollar / Canadian Dollar · OANDA', type: 'forex' },
  { ticker: 'NAS100_USD', description: 'US Nas 100 · OANDA', type: 'index' },
  { ticker: 'US30_USD', description: 'US Wall St 30 · OANDA', type: 'index' },
  { ticker: 'BCO_USD', description: 'Brent Crude Oil · OANDA', type: 'commodity' },
];

const TF_MINUTES = {
  '1': 1, '2': 2, '3': 3, '5': 5, '15': 15, '30': 30, '45': 45,
  '60': 60, '120': 120, '180': 180, '240': 240,
  D: 1440, '1D': 1440, W: 10080, '1W': 10080, M: 43200, '1M': 43200,
};

const OANDA_GRANULARITY = {
  '1S': 'S5', '5S': 'S5', '10S': 'S10', '15S': 'S15', '30S': 'S30',
  '1': 'M1', '2': 'M2', '4': 'M4', '5': 'M5', '10': 'M10', '15': 'M15', '30': 'M30',
  '60': 'H1', '120': 'H2', '180': 'H3', '240': 'H4',
  D: 'D', '1D': 'D', W: 'W', '1W': 'W', M: 'M', '1M': 'M',
};

const MAX_BARS_PER_TF = 6_000;
const MAX_TICKS_PER_SYMBOL = 3_000;

function tfToMs(tf) {
  const s = String(tf || '15').trim();
  const secMatch = s.match(/^(\d+)\s*s$/i);
  if (secMatch) return Number(secMatch[1]) * 1000;
  const monMatch = /^(\d*)\s*M$/.exec(s);
  if (monMatch) return Math.max(1, Number(monMatch[1] || 1)) * 30 * 1440 * 60_000;
  const low = s.toLowerCase();
  const wMatch = /^(\d*)\s*w$/.exec(low);
  if (wMatch) return Math.max(1, Number(wMatch[1] || 1)) * 7 * 1440 * 60_000;
  const dMatch = /^(\d*)\s*d$/.exec(low);
  if (dMatch) return Math.max(1, Number(dMatch[1] || 1)) * 1440 * 60_000;
  const hMatch = /^(\d+)\s*h$/.exec(low);
  if (hMatch) return Number(hMatch[1]) * 60 * 60_000;
  const mMatch = /^(\d+)\s*m$/.exec(low);
  if (mMatch) return Number(mMatch[1]) * 60_000;
  const mins = TF_MINUTES[s] ?? (/^\d+$/.test(s) ? Number(s) : NaN);
  return Number.isFinite(mins) && mins > 0 ? mins * 60_000 : 15 * 60_000;
}

function normalizeSymbolKey(sym) {
  return String(sym || '').trim().toUpperCase().replace(/[^A-Z0-9._/-]/g, '');
}

function mergeBars(existing, incoming) {
  const byTime = new Map();
  for (const b of existing) {
    if (b && Number.isFinite(b.time) && Number.isFinite(b.close)) byTime.set(b.time, b);
  }
  for (const b of incoming) {
    if (!b) continue;
    const time = Number(b.time);
    const open = Number(b.open);
    const high = Number(b.high);
    const low = Number(b.low);
    const close = Number(b.close);
    const volume = Number(b.volume ?? 0);
    if (![time, open, high, low, close].every(Number.isFinite)) continue;
    byTime.set(time, {
      time,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: Number.isFinite(volume) ? volume : 0,
    });
  }
  const sorted = [...byTime.values()].sort((a, b) => a.time - b.time);
  return sorted.length > MAX_BARS_PER_TF ? sorted.slice(-MAX_BARS_PER_TF) : sorted;
}

function resampleBars(bars, targetMs) {
  if (!bars?.length) return [];
  const out = [];
  let cur = null;
  for (const b of bars) {
    const bucket = Math.floor(b.time / targetMs) * targetMs;
    if (!cur || cur.time !== bucket) {
      if (cur) out.push(cur);
      cur = {
        time: bucket,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume ?? 0,
      };
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume = (cur.volume || 0) + (b.volume ?? 0);
    }
  }
  if (cur) out.push(cur);
  return out;
}

function aggregateTicks(ticks, intervalMs) {
  if (!ticks?.length) return [];
  const out = [];
  let cur = null;
  for (const t of ticks) {
    const bucket = Math.floor(t.time / intervalMs) * intervalMs;
    if (!cur || cur.time !== bucket) {
      if (cur) out.push(cur);
      cur = { time: bucket, open: t.price, high: t.price, low: t.price, close: t.price, volume: 1 };
    } else {
      if (t.price > cur.high) cur.high = t.price;
      if (t.price < cur.low) cur.low = t.price;
      cur.close = t.price;
      cur.volume += 1;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function readJsonBody(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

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

function sendJson(res, status, data, req = null) {
  const srcReq = req || res.req || null;
  const cors = buildCorsHeaders(srcReq);
  const bodyStr = JSON.stringify(data);
  const acceptEnc = srcReq ? String(srcReq.headers['accept-encoding'] || '') : '';
  if (acceptEnc.includes('gzip') && bodyStr.length >= 1024) {
    const gz = gzipSync(Buffer.from(bodyStr, 'utf8'), { level: 5 });
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Encoding': 'gzip',
      'Content-Length': String(gz.length),
      ...cors,
      Vary: cors.Vary ? 'Origin, Accept-Encoding' : 'Accept-Encoding',
    };
    res.writeHead(status, headers);
    res.end(gz);
    return;
  }
  const body = Buffer.from(bodyStr, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': String(body.length),
    ...cors,
  });
  res.end(body);
}

function maskAccountId(id) {
  const s = String(id || '');
  if (s.length <= 6) return s ? '***' : '';
  return `${s.slice(0, 3)}***${s.slice(-3)}`;
}

export async function createBrokerBridge({ stateDir = process.env.NOOBCHART_STATE_DIR || '/data/noobchart-state' } = {}) {
  let resolvedStateDir = stateDir;
  try {
    await mkdir(resolvedStateDir, { recursive: true });
  } catch {
    resolvedStateDir = join(process.cwd(), '.noobchart-state');
    await mkdir(resolvedStateDir, { recursive: true });
  }

  const configPath = join(resolvedStateDir, 'broker-config.json');
  const mt5DataPath = join(resolvedStateDir, 'mt5-cache.json');

  let config = {
    mt5Token: process.env.MT5_INGEST_TOKEN || '',
    oanda: {
      env: process.env.OANDA_ENV || 'practice',
      token: process.env.OANDA_TOKEN || '',
      accountId: process.env.OANDA_ACCOUNT_ID || '',
    },
    ctrader: {
      env: process.env.CTRADER_ENV || 'demo',
      clientId: process.env.CTRADER_CLIENT_ID || '',
      clientSecret: process.env.CTRADER_CLIENT_SECRET || '',
      accessToken: process.env.CTRADER_ACCESS_TOKEN || '',
      refreshToken: process.env.CTRADER_REFRESH_TOKEN || '',
      accountId: process.env.CTRADER_ACCOUNT_ID || '',
      expiresAt: null,
      extraTokens: {},
    },
    angelone: {
      apiKey: process.env.ANGELONE_API_KEY || '',
      clientCode: process.env.ANGELONE_CLIENT_CODE || '',
      pin: process.env.ANGELONE_PIN || '',
      totpSecret: process.env.ANGELONE_TOTP_SECRET || '',
      publicIp: process.env.ANGELONE_PUBLIC_IP || '151.106.18.18',
    },
  };

  try {
    const saved = JSON.parse(await readFile(configPath, 'utf8'));
    if (saved && typeof saved === 'object') {
      config = {
        mt5Token: saved.mt5Token || config.mt5Token,
        oanda: {
          env: saved.oanda?.env || config.oanda.env,
          token: saved.oanda?.token || config.oanda.token,
          accountId: saved.oanda?.accountId || config.oanda.accountId,
        },
        ctrader: {
          env: saved.ctrader?.env || config.ctrader.env,
          clientId: saved.ctrader?.clientId || config.ctrader.clientId,
          clientSecret: saved.ctrader?.clientSecret || config.ctrader.clientSecret,
          accessToken: saved.ctrader?.accessToken || config.ctrader.accessToken,
          refreshToken: saved.ctrader?.refreshToken || config.ctrader.refreshToken,
          accountId: saved.ctrader?.accountId || config.ctrader.accountId,
          expiresAt: saved.ctrader?.expiresAt ?? config.ctrader.expiresAt,
          extraTokens: saved.ctrader?.extraTokens || config.ctrader.extraTokens,
        },
        angelone: {
          apiKey: saved.angelone?.apiKey || config.angelone.apiKey,
          clientCode: saved.angelone?.clientCode || config.angelone.clientCode,
          pin: saved.angelone?.pin || config.angelone.pin,
          totpSecret: saved.angelone?.totpSecret || config.angelone.totpSecret,
          publicIp: saved.angelone?.publicIp || config.angelone.publicIp,
        },
      };
    }
  } catch {}

  if (!config.mt5Token) {
    config.mt5Token = randomBytes(18).toString('hex');
    await writeFile(configPath, JSON.stringify(config, null, 2), { mode: 0o600 }).catch(() => {});
  }

  // MT5 in-memory cache: symbol -> { tfs: Map<tf, bars[]>, ticks: [], quote: { bid, ask, mid, time, digits } }
  const mt5Symbols = new Map();
  let mt5LastTickAt = 0;
  let saveTimer = 0;

  try {
    const cached = JSON.parse(await readFile(mt5DataPath, 'utf8'));
    for (const [sym, entry] of Object.entries(cached || {})) {
      const tfs = new Map();
      for (const [tf, arr] of Object.entries(entry.tfs || {})) {
        if (Array.isArray(arr)) tfs.set(tf, arr);
      }
      mt5Symbols.set(sym, {
        tfs,
        ticks: Array.isArray(entry.ticks) ? entry.ticks.slice(-MAX_TICKS_PER_SYMBOL) : [],
        quote: entry.quote || null,
      });
    }
  } catch {}

  function scheduleMt5Persist() {
    if (saveTimer) return;
    saveTimer = setTimeout(async () => {
      saveTimer = 0;
      try {
        const dump = {};
        for (const [sym, data] of mt5Symbols.entries()) {
          const tfsObj = {};
          for (const [tf, bars] of data.tfs.entries()) {
            tfsObj[tf] = bars.slice(-MAX_BARS_PER_TF);
          }
          dump[sym] = { tfs: tfsObj, ticks: data.ticks.slice(-2000), quote: data.quote };
        }
        await writeFile(mt5DataPath, JSON.stringify(dump));
      } catch {}
    }, 3000);
  }

  function getOrCreateMt5Symbol(rawSym) {
    const sym = normalizeSymbolKey(rawSym);
    if (!sym) return null;
    let entry = mt5Symbols.get(sym);
    if (!entry) {
      entry = { tfs: new Map(), ticks: [], quote: null };
      mt5Symbols.set(sym, entry);
    }
    return { sym, entry };
  }

  // SSE subscribers
  const mt5SseClients = new Set();
  const oandaSseClients = new Set();
  const ctraderSseClients = new Set();
  const indiaSseClients = new Set();

  function broadcastSse(clients, eventName, payload) {
    if (!clients.size) return;
    const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) {
      if (res._brokerFilter && payload?.broker && res._brokerFilter !== payload.broker) continue;
      try {
        res.write(msg);
      } catch {
        clients.delete(res);
      }
    }
  }

  const sseKeepAlive = setInterval(() => {
    for (const res of mt5SseClients) {
      try { res.write(': ping\n\n'); } catch { mt5SseClients.delete(res); }
    }
    for (const res of oandaSseClients) {
      try { res.write(': ping\n\n'); } catch { oandaSseClients.delete(res); }
    }
    for (const res of ctraderSseClients) {
      try { res.write(': ping\n\n'); } catch { ctraderSseClients.delete(res); }
    }
    for (const res of indiaSseClients) {
      try { res.write(': ping\n\n'); } catch { indiaSseClients.delete(res); }
    }
  }, 15_000);
  sseKeepAlive.unref?.();

  const ctrader = createCTraderClient({
    getConfig: () => config.ctrader,
    saveConfig: async (patch) => {
      config.ctrader = { ...config.ctrader, ...patch };
      await writeFile(configPath, JSON.stringify(config, null, 2), { mode: 0o600 }).catch(() => {});
    },
    onTick: (tick) => {
      broadcastSse(ctraderSseClients, 'tick', tick);
    },
  });

  let india = null;
  const angelone = createAngelOneBridge({
    getConfig: () => config.angelone,
    stateDir: resolvedStateDir,
    onTick: (tick) => india?.ingestTick?.(tick),
  });

  india = createIndiaYahooBridge({
    angelone,
    onTick: (tick) => {
      broadcastSse(indiaSseClients, 'tick', tick);
    },
  });

  const indiaPollTimer = setInterval(() => {
    if (indiaSseClients.size > 0 || angelone.isConnected()) void india.refreshQuotes();
  }, 4_000);
  indiaPollTimer.unref?.();

  function applyMt5Tick(rawTick) {
    const rec = getOrCreateMt5Symbol(rawTick.symbol);
    if (!rec) return;
    const { sym, entry } = rec;
    const time = Number(rawTick.timeMs ?? rawTick.time ?? Date.now());
    const bid = Number(rawTick.bid);
    const ask = Number(rawTick.ask);
    const last = Number(rawTick.last);
    const price = Number.isFinite(bid) && bid > 0
      ? bid
      : Number.isFinite(last) ? last : ask;
    if (!Number.isFinite(time) || !Number.isFinite(price)) return;

    mt5LastTickAt = Date.now();
    entry.quote = {
      symbol: sym,
      bid: Number.isFinite(bid) ? bid : price,
      ask: Number.isFinite(ask) ? ask : price,
      price,
      time,
      digits: Number.isFinite(Number(rawTick.digits)) ? Number(rawTick.digits) : entry.quote?.digits ?? 2,
    };

    entry.ticks.push({ time, price, bid: entry.quote.bid, ask: entry.quote.ask });
    if (entry.ticks.length > MAX_TICKS_PER_SYMBOL) {
      entry.ticks.splice(0, entry.ticks.length - MAX_TICKS_PER_SYMBOL);
    }

    // Update cached M1 and any existing higher-TF tail bars
    const tfKeys = entry.tfs.size ? [...entry.tfs.keys()] : ['1'];
    if (!entry.tfs.has('1')) {
      entry.tfs.set('1', []);
      tfKeys.push('1');
    }
    for (const tfKey of tfKeys) {
      const tfMs = tfToMs(tfKey);
      const bucket = Math.floor(time / tfMs) * tfMs;
      const arr = entry.tfs.get(tfKey);
      const prev = arr[arr.length - 1];
      if (!prev || prev.time < bucket) {
        const open = prev && Math.round(bucket - prev.time) === tfMs ? prev.close : price;
        arr.push({
          time: bucket,
          open,
          high: Math.max(open, price),
          low: Math.min(open, price),
          close: price,
          volume: 1,
        });
        if (arr.length > MAX_BARS_PER_TF) arr.shift();
      } else if (prev.time === bucket) {
        if (price > prev.high) prev.high = price;
        if (price < prev.low) prev.low = price;
        prev.close = price;
        prev.volume = (prev.volume || 0) + 1;
      }
    }

    broadcastSse(mt5SseClients, 'tick', {
      symbol: sym,
      time,
      price,
      bid: entry.quote.bid,
      ask: entry.quote.ask,
    });
  }

  function ingestMt5Payload(body) {
    if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid payload' };
    if (body.type === 'tick') {
      applyMt5Tick(body);
      scheduleMt5Persist();
      return { ok: true, count: 1 };
    }
    if (body.type === 'batch_ticks' && Array.isArray(body.ticks)) {
      for (const t of body.ticks) applyMt5Tick(t);
      scheduleMt5Persist();
      return { ok: true, count: body.ticks.length };
    }
    if (body.type === 'bars' && body.symbol && Array.isArray(body.bars)) {
      const rec = getOrCreateMt5Symbol(body.symbol);
      if (!rec) return { ok: false, error: 'Missing symbol' };
      const tf = String(body.timeframe || '1').trim();
      const merged = mergeBars(rec.entry.tfs.get(tf) || [], body.bars);
      rec.entry.tfs.set(tf, merged);
      mt5LastTickAt = Date.now();
      if (merged.length) {
        const lastBar = merged[merged.length - 1];
        if (!rec.entry.quote || lastBar.time >= rec.entry.quote.time) {
          rec.entry.quote = {
            symbol: rec.sym,
            bid: lastBar.close,
            ask: lastBar.close,
            price: lastBar.close,
            time: lastBar.time,
            digits: Number.isFinite(Number(body.digits)) ? Number(body.digits) : 2,
          };
        }
      }
      scheduleMt5Persist();
      return { ok: true, symbol: rec.sym, timeframe: tf, totalBars: merged.length };
    }
    return { ok: false, error: 'Unsupported ingest payload' };
  }

  // Drain atomic JSON payloads dropped by MT5 EA into MQL5/Files/noobchart/inbox
  const mt5BaseFilesDir = process.env.MT5_FILES_DIR || '/data/mt5/wine/drive_c/Program Files/MetaTrader 5 EXNESS/MQL5/Files/noobchart';
  const mt5InboxDir = process.env.MT5_INBOX_DIR || join(mt5BaseFilesDir, 'inbox');
  const mt5ReqDir = join(mt5BaseFilesDir, 'req');
  const lastHistReqAt = new Map();

  async function requestMt5SymbolHistory(sym, tf = '', toMs = null) {
    const key = normalizeSymbolKey(sym);
    if (!key) return;
    const reqKey = `${key}:${tf}:${toMs != null ? Math.floor(toMs / 60_000) : 'full'}`;
    const prev = lastHistReqAt.get(reqKey) || 0;
    if (Date.now() - prev < 3000) return;
    lastHistReqAt.set(reqKey, Date.now());
    try {
      await mkdir(mt5ReqDir, { recursive: true });
      const toSec = toMs != null && Number.isFinite(toMs) ? Math.floor(toMs / 1000) : 0;
      const safeName = `${key}_${tf || 'ALL'}_${toSec || 0}.req`.replace(/[^A-Za-z0-9._-]/g, '_');
      await writeFile(join(mt5ReqDir, safeName), `${key}|${tf}|${toSec}`);
    } catch {}
  }

  let drainingInbox = false;
  const drainMt5Inbox = async () => {
    if (drainingInbox) return;
    drainingInbox = true;
    try {
      const entries = await readdir(mt5InboxDir).catch(() => null);
      if (entries?.length) {
        const jsonFiles = entries.filter((f) => f.endsWith('.json')).sort();
        for (const name of jsonFiles.slice(0, 60)) {
          const full = join(mt5InboxDir, name);
          try {
            const raw = await readFile(full, 'utf8');
            if (raw.trim()) ingestMt5Payload(JSON.parse(raw));
          } catch {}
          await unlink(full).catch(() => {});
        }
      }
    } finally {
      drainingInbox = false;
    }
  };
  const inboxTimer = setInterval(drainMt5Inbox, 120);
  inboxTimer.unref?.();

  // OANDA v20 state + shared streaming connection
  const oandaCache = new Map();
  const oandaQuotes = new Map();
  let oandaInstrumentsCache = { at: 0, items: [] };
  let oandaStreamAbort = null;
  let oandaStreamRunning = false;
  let oandaLastTickAt = 0;

  function oandaUrls() {
    const isLive = config.oanda?.env === 'live';
    return {
      rest: isLive ? 'https://api-fxtrade.oanda.com' : 'https://api-fxpractice.oanda.com',
      stream: isLive ? 'https://stream-fxtrade.oanda.com' : 'https://stream-fxpractice.oanda.com',
    };
  }

  function isOandaReady() {
    return Boolean(config.oanda?.token && config.oanda?.accountId);
  }

  async function ensureOandaInstruments() {
    if (!isOandaReady()) return DEFAULT_OANDA_SYMBOLS;
    if (oandaInstrumentsCache.items.length && Date.now() - oandaInstrumentsCache.at < 3600_000) {
      return oandaInstrumentsCache.items;
    }
    try {
      const { rest } = oandaUrls();
      const res = await fetch(`${rest}/v3/accounts/${encodeURIComponent(config.oanda.accountId)}/instruments`, {
        headers: { Authorization: `Bearer ${config.oanda.token}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return DEFAULT_OANDA_SYMBOLS;
      const json = await res.json();
      const items = (json.instruments || []).map((inst) => ({
        ticker: inst.name,
        description: `${inst.displayName || inst.name} · OANDA`,
        type: String(inst.type || 'CURRENCY').toLowerCase() === 'metal' ? 'commodity' : 'forex',
      }));
      if (items.length) {
        oandaInstrumentsCache = { at: Date.now(), items };
        return items;
      }
    } catch {}
    return DEFAULT_OANDA_SYMBOLS;
  }

  async function startOandaStreamLoop() {
    if (!isOandaReady()) return;
    if (oandaStreamAbort) {
      try { oandaStreamAbort.abort(); } catch {}
    }
    const ctrl = new AbortController();
    oandaStreamAbort = ctrl;
    oandaStreamRunning = true;

    const tracked = new Set(DEFAULT_OANDA_SYMBOLS.map((s) => s.ticker));
    const run = async () => {
      let backoff = 1000;
      while (!ctrl.signal.aborted && isOandaReady()) {
        try {
          const { stream } = oandaUrls();
          const instruments = [...tracked].slice(0, 20).join(',');
          const url = `${stream}/v3/accounts/${encodeURIComponent(config.oanda.accountId)}/pricing/stream?instruments=${encodeURIComponent(instruments)}`;
          const res = await fetch(url, {
            headers: { Authorization: `Bearer ${config.oanda.token}` },
            signal: ctrl.signal,
          });
          if (!res.ok || !res.body) throw new Error(`OANDA stream HTTP ${res.status}`);
          backoff = 1000;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          while (!ctrl.signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop() || '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              try {
                const msg = JSON.parse(trimmed);
                if (msg.type === 'PRICE' && msg.instrument) {
                  const bid = Number(msg.bids?.[0]?.price ?? msg.closeoutBid);
                  const ask = Number(msg.asks?.[0]?.price ?? msg.closeoutAsk);
                  const price = Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : (bid || ask);
                  const time = Date.parse(msg.time) || Date.now();
                  if (Number.isFinite(price)) {
                    oandaLastTickAt = Date.now();
                    oandaQuotes.set(msg.instrument, { symbol: msg.instrument, bid, ask, price, time });
                    broadcastSse(oandaSseClients, 'tick', { symbol: msg.instrument, time, price, bid, ask });
                  }
                }
              } catch {}
            }
          }
        } catch {
          if (ctrl.signal.aborted) break;
          await new Promise((r) => setTimeout(r, backoff));
          backoff = Math.min(30_000, backoff * 2);
        }
      }
      oandaStreamRunning = false;
    };
    void run();
  }

  if (isOandaReady()) void startOandaStreamLoop();

  const ctraderOauthStates = new Map();
  const MAX_SSE_PER_HUB = 250;

  function timingSafeMatch(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    if (ba.length !== bb.length) return false;
    return timingSafeEqual(ba, bb);
  }

  function resolveTrustedCallbackUri(req) {
    if (process.env.PUBLIC_ORIGIN) {
      return `${process.env.PUBLIC_ORIGIN.replace(/\/+$/, '')}/api/ctrader/oauth/callback`;
    }
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    const hostOnly = rawHost.split(':')[0];
    const allowed = hostOnly === 'www.noobchart.com' || hostOnly === 'noobchart.com' || hostOnly === '127.0.0.1' || hostOnly === 'localhost';
    const safeHost = allowed ? rawHost : 'www.noobchart.com';
    const proto = (hostOnly === '127.0.0.1' || hostOnly === 'localhost') ? 'http' : 'https';
    return `${proto}://${safeHost}/api/ctrader/oauth/callback`;
  }

  function verifyAuth(req, urlObj) {
    const hdr = req.headers['x-mt5-token'] || req.headers.authorization?.replace(/^Bearer\s+/i, '');
    const qTok = urlObj.searchParams.get('token');
    return timingSafeMatch(hdr, config.mt5Token) || timingSafeMatch(qTok, config.mt5Token);
  }

  async function handleRequest(req, res) {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const path = urlObj.pathname;
    if (path.startsWith('/api/')) {
      const corsHeaders = buildCorsHeaders(req);
      for (const [k, v] of Object.entries(corsHeaders)) {
        res.setHeader(k, v);
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders);
        res.end();
        return true;
      }
    }

    if (path === '/api/brokers/status' && req.method === 'GET') {
      sendJson(res, 200, {
        mt5: {
          connected: mt5LastTickAt > 0 && Date.now() - mt5LastTickAt < 60_000,
          symbolCount: mt5Symbols.size,
          symbols: [...mt5Symbols.keys()],
          lastTickAt: mt5LastTickAt || null,
        },
        oanda: {
          configured: isOandaReady(),
          env: config.oanda?.env || 'practice',
          accountIdMasked: maskAccountId(config.oanda?.accountId),
          streaming: oandaStreamRunning && oandaLastTickAt > 0 && Date.now() - oandaLastTickAt < 60_000,
          lastTickAt: oandaLastTickAt || null,
          quoteCount: oandaQuotes.size,
        },
        ctrader: ctrader.getStatus(),
        india: {
          connected: true,
          provider: angelone.isConnected() ? 'angelone' : 'yahoo',
          symbolCount: india.listSymbols().length,
          quoteCount: india.getQuotesCached().length,
          angelone: angelone.getStatus(),
        },
        angelone: angelone.getStatus(),
      });
      return true;
    }

    if (path === '/api/mt5/ingest' && req.method === 'POST') {
      if (!verifyAuth(req, urlObj)) {
        sendJson(res, 401, { ok: false, error: 'Invalid MT5 token' });
        return true;
      }
      try {
        const body = await readJsonBody(req);
        const result = ingestMt5Payload(body);
        sendJson(res, result.ok ? 200 : 400, result);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || 'Bad JSON' });
      }
      return true;
    }

    if (path === '/api/mt5/symbols' && req.method === 'GET') {
      const seen = new Set();
      const out = [];
      for (const sym of mt5Symbols.keys()) {
        seen.add(sym);
        const meta = DEFAULT_EXNESS_SYMBOLS.find((d) => d.ticker.toUpperCase() === sym);
        const entry = mt5Symbols.get(sym);
        const digits = entry?.quote?.digits
          ?? meta?.digits
          ?? (/JPY/i.test(sym) ? 3 : /XAU|XAG|OIL|BTC|ETH|US30|US500|USTEC|AAPL|NVDA|TSLA|MSFT|AMZN|GOOG|META/i.test(sym) ? 2 : 5);
        out.push({
          ticker: sym,
          description: meta?.description || `${sym} · Exness MT5 Live`,
          type: meta?.type || 'forex',
          digits,
          live: true,
        });
      }
      for (const d of DEFAULT_EXNESS_SYMBOLS) {
        if (!seen.has(d.ticker.toUpperCase())) out.push({ ...d, live: false });
      }
      sendJson(res, 200, { symbols: out });
      return true;
    }

    if (path === '/api/mt5/bars' && req.method === 'GET') {
      const rawSym = urlObj.searchParams.get('symbol') || 'XAUUSD';
      const tf = String(urlObj.searchParams.get('tf') || '15').trim();
      const from = urlObj.searchParams.has('from') ? Number(urlObj.searchParams.get('from')) : null;
      const to = urlObj.searchParams.has('to') ? Number(urlObj.searchParams.get('to')) : null;
      const limit = Math.min(5000, Math.max(1, Number(urlObj.searchParams.get('limit') || 1000)));
      const key = normalizeSymbolKey(rawSym);
      const altKey = key.endsWith('M') ? key.slice(0, -1) : `${key}M`;
      const intervalMs = tfToMs(tf);

      const BASE_TF_CANDIDATES = ['D', '240', '60', '30', '15', '5', '1'];
      const readBarsFor = (ent) => {
        if (!ent) return [];
        if (intervalMs < 60_000 && ent.ticks.length) {
          return aggregateTicks(ent.ticks, intervalMs);
        }
        const exact = ent.tfs.get(tf);
        if (exact?.length >= 20) {
          return exact;
        }
        for (const cand of BASE_TF_CANDIDATES) {
          const candMs = tfToMs(cand);
          if (candMs <= intervalMs && intervalMs % candMs === 0) {
            const arr = ent.tfs.get(cand);
            if (arr?.length >= 20) return resampleBars(arr, intervalMs);
          }
        }
        if (exact?.length) return exact;
        const firstNonEmpty = [...ent.tfs.values()].find((a) => a.length > 0) || [];
        return resampleBars(firstNonEmpty, intervalMs);
      };

      let matchedSym = mt5Symbols.has(key) ? key : mt5Symbols.has(altKey) ? altKey : key;
      let entry = mt5Symbols.get(matchedSym);
      let bars = readBarsFor(entry);
      const exactTfBars = entry?.tfs?.get(tf);
      const needsExactSync = intervalMs >= 60_000 && (!exactTfBars || exactTfBars.length < 150);

      const mt5Active = mt5LastTickAt > 0 || existsSync(mt5InboxDir);
      const needsInitial = bars.length < 50 && intervalMs >= 60_000;
      const needsOlder = to != null && Number.isFinite(to) && intervalMs >= 60_000 && (!bars.length || to <= bars[0].time + intervalMs * 20);
      if (mt5Active && (needsInitial || needsOlder)) {
        const beforeLen = bars.length;
        await requestMt5SymbolHistory(matchedSym, tf, needsOlder ? to : null);
        for (let waitStep = 0; waitStep < 14; waitStep++) {
          await new Promise((r) => setTimeout(r, 150));
          entry = mt5Symbols.get(matchedSym) || mt5Symbols.get(altKey);
          bars = readBarsFor(entry);
          if (needsInitial ? bars.length >= 50 : bars.length > beforeLen) break;
        }
      } else if (mt5Active && needsExactSync) {
        // Hydrate native MT5 timeframe in background when only resampled 1m bars exist
        void requestMt5SymbolHistory(matchedSym, tf, null);
      }

      if (!entry) {
        sendJson(res, 200, { bars: [], live: mt5Active });
        return true;
      }
      const filtered = bars.filter((b) => {
        if (from != null && Number.isFinite(from) && b.time < from) return false;
        if (to != null && Number.isFinite(to) && b.time > to) return false;
        return true;
      }).slice(-limit);
      sendJson(res, 200, { bars: filtered, live: true });
      return true;
    }

    if (path === '/api/mt5/quotes' && req.method === 'GET') {
      const quotes = [];
      for (const [sym, entry] of mt5Symbols.entries()) {
        if (!entry.quote) continue;
        const m1 = entry.tfs.get('1') || [];
        const dayAgo = Date.now() - 86_400_000;
        const ref = m1.find((b) => b.time >= dayAgo) || m1[0];
        const changePct = ref?.open > 0 ? ((entry.quote.price - ref.open) / ref.open) * 100 : null;
        quotes.push({ ...entry.quote, symbol: sym, changePct });
      }
      sendJson(res, 200, { quotes });
      return true;
    }

    if (path === '/api/mt5/stream' && req.method === 'GET') {
      if (mt5SseClients.size >= MAX_SSE_PER_HUB) {
        sendJson(res, 503, { ok: false, error: 'Stream capacity reached' });
        return true;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(': connected\n\n');
      mt5SseClients.add(res);
      req.on('close', () => mt5SseClients.delete(res));
      return true;
    }

    if (path === '/api/oanda/config' && req.method === 'POST') {
      if (!verifyAuth(req, urlObj)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized (provide MT5/Admin token)' });
        return true;
      }
      try {
        const body = await readJsonBody(req);
        const env = body.env === 'live' ? 'live' : 'practice';
        const token = String(body.token || '').trim();
        const accountId = String(body.accountId || '').trim();
        if (!token || !accountId) {
          sendJson(res, 400, { ok: false, error: 'OANDA token and accountId are required.' });
          return true;
        }
        const testBase = env === 'live' ? 'https://api-fxtrade.oanda.com' : 'https://api-fxpractice.oanda.com';
        const verifyRes = await fetch(`${testBase}/v3/accounts/${encodeURIComponent(accountId)}/summary`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(8000),
        });
        if (!verifyRes.ok) {
          const text = await verifyRes.text().catch(() => '');
          sendJson(res, 400, { ok: false, error: `OANDA rejected credentials (HTTP ${verifyRes.status}): ${text.slice(0, 140)}` });
          return true;
        }
        config.oanda = { env, token, accountId };
        await writeFile(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
        oandaInstrumentsCache = { at: 0, items: [] };
        void startOandaStreamLoop();
        sendJson(res, 200, { ok: true, env, accountIdMasked: maskAccountId(accountId) });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || 'Failed to configure OANDA' });
      }
      return true;
    }

    if (path === '/api/oanda/symbols' && req.method === 'GET') {
      const symbols = await ensureOandaInstruments();
      sendJson(res, 200, { symbols, configured: isOandaReady() });
      return true;
    }

    if (path === '/api/oanda/bars' && req.method === 'GET') {
      if (!isOandaReady()) {
        sendJson(res, 200, { bars: [], configured: false });
        return true;
      }
      const instrument = normalizeSymbolKey(urlObj.searchParams.get('symbol') || 'XAU_USD');
      const tf = String(urlObj.searchParams.get('tf') || '15').trim();
      const granularity = OANDA_GRANULARITY[tf] || OANDA_GRANULARITY[tf.toUpperCase()] || 'M15';
      const toParam = urlObj.searchParams.get('to');
      const fromParam = urlObj.searchParams.get('from');
      const limit = Math.min(5000, Math.max(1, Number(urlObj.searchParams.get('limit') || 1000)));
      const cacheKey = `${instrument}:${granularity}:${limit}:${toParam || 'latest'}:${fromParam || ''}`;
      const hit = oandaCache.get(cacheKey);
      const maxAge = toParam || fromParam ? 25_000 : 1_500;
      if (hit && Date.now() - hit.at < maxAge) {
        sendJson(res, 200, { bars: hit.bars, configured: true });
        return true;
      }
      try {
        const { rest } = oandaUrls();
        const qs = new URLSearchParams({ granularity, price: 'M' });
        if (toParam && Number.isFinite(Number(toParam))) {
          qs.set('to', new Date(Number(toParam)).toISOString());
          qs.set('count', String(limit));
        } else {
          qs.set('count', String(limit));
        }
        const upstream = await fetch(`${rest}/v3/instruments/${encodeURIComponent(instrument)}/candles?${qs.toString()}`, {
          headers: { Authorization: `Bearer ${config.oanda.token}`, 'Accept-Datetime-Format': 'UNIX' },
          signal: AbortSignal.timeout(8000),
        });
        if (!upstream.ok) {
          sendJson(res, upstream.status, { bars: [], error: `OANDA HTTP ${upstream.status}` });
          return true;
        }
        const json = await upstream.json();
        const bars = (json.candles || [])
          .filter((c) => c.mid)
          .map((c) => ({
            time: Math.round(Number(c.time) * 1000),
            open: Number(c.mid.o),
            high: Number(c.mid.h),
            low: Number(c.mid.l),
            close: Number(c.mid.c),
            volume: Number(c.volume || 0),
          }))
          .filter((b) => Number.isFinite(b.time) && Number.isFinite(b.close));
        oandaCache.set(cacheKey, { at: Date.now(), bars });
        if (oandaCache.size > 64) oandaCache.delete(oandaCache.keys().next().value);
        sendJson(res, 200, { bars, configured: true });
      } catch (err) {
        sendJson(res, 502, { bars: [], error: err?.message || 'OANDA upstream error' });
      }
      return true;
    }

    if (path === '/api/oanda/quotes' && req.method === 'GET') {
      if (!isOandaReady()) {
        sendJson(res, 200, { quotes: [], configured: false });
        return true;
      }
      const requested = urlObj.searchParams.get('symbols');
      const instruments = requested
        ? requested.split(',').map((s) => normalizeSymbolKey(s)).filter(Boolean).slice(0, 20)
        : DEFAULT_OANDA_SYMBOLS.map((s) => s.ticker);
      try {
        const { rest } = oandaUrls();
        const resUp = await fetch(
          `${rest}/v3/accounts/${encodeURIComponent(config.oanda.accountId)}/pricing?instruments=${encodeURIComponent(instruments.join(','))}`,
          { headers: { Authorization: `Bearer ${config.oanda.token}` }, signal: AbortSignal.timeout(6000) }
        );
        if (resUp.ok) {
          const json = await resUp.json();
          for (const p of json.prices || []) {
            const bid = Number(p.bids?.[0]?.price ?? p.closeoutBid);
            const ask = Number(p.asks?.[0]?.price ?? p.closeoutAsk);
            const price = Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : (bid || ask);
            if (Number.isFinite(price)) {
              oandaQuotes.set(p.instrument, {
                symbol: p.instrument,
                bid,
                ask,
                price,
                time: Date.parse(p.time) || Date.now(),
              });
            }
          }
        }
      } catch {}
      sendJson(res, 200, { quotes: [...oandaQuotes.values()], configured: true });
      return true;
    }

    if (path === '/api/internal/ctrader-tokens' && req.method === 'GET') {
      if (!verifyAuth(req, urlObj)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        primary: {
          env: config.ctrader?.env || 'demo',
          accessToken: config.ctrader?.accessToken || '',
          refreshToken: config.ctrader?.refreshToken || '',
          expiresAt: config.ctrader?.expiresAt || null,
        },
        extraTokens: config.ctrader?.extraTokens || {},
      });
      return true;
    }

    if (path === '/api/ctrader/symbols' && req.method === 'GET') {
      const broker = normalizeCtraderBrokerKey(urlObj.searchParams.get('broker') || 'pepperstone');
      const symbols = await ctrader.listSymbols(broker);
      const status = ctrader.getStatus();
      const bStatus = status.brokers?.find((x) => x.brokerKey === broker);
      sendJson(res, 200, {
        symbols,
        live: Boolean(bStatus?.connected),
        broker: bStatus?.brokerTitleShort || broker,
      }, req);
      return true;
    }

    if (path === '/api/ctrader/bars' && req.method === 'GET') {
      const broker = normalizeCtraderBrokerKey(urlObj.searchParams.get('broker') || 'pepperstone');
      const rawSym = urlObj.searchParams.get('symbol') || 'XAUUSD';
      const tf = String(urlObj.searchParams.get('tf') || '15').trim();
      const from = urlObj.searchParams.has('from') ? Number(urlObj.searchParams.get('from')) : null;
      const to = urlObj.searchParams.has('to') ? Number(urlObj.searchParams.get('to')) : null;
      const anchor = urlObj.searchParams.get('anchor') || (urlObj.searchParams.get('forward') === '1' ? 'from' : '');
      const limit = Math.min(50000, Math.max(1, Number(urlObj.searchParams.get('limit') || 350)));
      const priority = (req.headers['x-nc-warm'] === '1' || urlObj.searchParams.get('warm') === '1') ? 'bg' : 'urgent';
      try {
        const bars = await ctrader.getBars(rawSym, tf, { from, to, limit, priority, anchor }, broker);
        sendJson(res, 200, { bars, live: Boolean(ctrader.resolveBroker(broker)?.connected) }, req);
      } catch (err) {
        sendJson(res, 503, { ok: false, bars: [], live: false, error: err?.message || 'cTrader bars unavailable' }, req);
      }
      return true;
    }

    if (path === '/api/ctrader/quotes' && req.method === 'GET') {
      const broker = normalizeCtraderBrokerKey(urlObj.searchParams.get('broker') || 'pepperstone');
      const requested = urlObj.searchParams.get('symbols');
      const names = requested ? requested.split(',').map((s) => s.trim()).filter(Boolean) : [];
      const quotes = await ctrader.getQuotes(names, broker);
      sendJson(res, 200, { quotes, live: Boolean(ctrader.resolveBroker(broker)?.connected) }, req);
      return true;
    }

    if (path === '/api/ctrader/stream' && req.method === 'GET') {
      if (ctraderSseClients.size >= MAX_SSE_PER_HUB) {
        sendJson(res, 503, { ok: false, error: 'Stream capacity reached' });
        return true;
      }
      const brokerParam = urlObj.searchParams.get('broker');
      res._brokerFilter = brokerParam ? normalizeCtraderBrokerKey(brokerParam) : null;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(': connected\n\n');
      ctraderSseClients.add(res);
      req.on('close', () => ctraderSseClients.delete(res));
      return true;
    }

    if (path === '/api/ctrader/oauth/start' && req.method === 'GET') {
      if (!verifyAuth(req, urlObj)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized (provide MT5/Admin token)' });
        return true;
      }
      if (!config.ctrader?.clientId) {
        sendJson(res, 400, { ok: false, error: 'Missing cTrader clientId' });
        return true;
      }
      const state = randomBytes(16).toString('hex');
      const now = Date.now();
      for (const [k, at] of ctraderOauthStates) {
        if (now - at > 600_000) ctraderOauthStates.delete(k);
      }
      ctraderOauthStates.set(state, now);
      const redirectUri = resolveTrustedCallbackUri(req);
      const authUrl = `https://openapi.ctrader.com/apps/auth?client_id=${encodeURIComponent(config.ctrader.clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=trading&state=${encodeURIComponent(state)}`;
      res.writeHead(302, { Location: authUrl });
      res.end();
      return true;
    }

    if (path === '/api/ctrader/oauth/callback' && req.method === 'GET') {
      const code = urlObj.searchParams.get('code');
      const state = urlObj.searchParams.get('state') || '';
      const stateAt = state ? ctraderOauthStates.get(state) : null;
      if (!stateAt || Date.now() - stateAt > 600_000) {
        sendJson(res, 403, { ok: false, error: 'Invalid or expired OAuth state' });
        return true;
      }
      ctraderOauthStates.delete(state);
      if (!code || !config.ctrader?.clientId || !config.ctrader?.clientSecret) {
        sendJson(res, 400, { ok: false, error: 'Missing OAuth code or client credentials' });
        return true;
      }
      const redirectUri = resolveTrustedCallbackUri(req);
      try {
        const qs = new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: config.ctrader.clientId,
          client_secret: config.ctrader.clientSecret,
        });
        const tokRes = await fetch(`https://openapi.ctrader.com/apps/token?${qs.toString()}`, { signal: AbortSignal.timeout(12_000) });
        const tokJson = await tokRes.json();
        if (!tokRes.ok || !tokJson.accessToken) {
          sendJson(res, 400, { ok: false, error: tokJson.description || tokJson.errorCode || 'Token exchange failed' });
          return true;
        }
        config.ctrader.accessToken = tokJson.accessToken;
        if (tokJson.refreshToken) config.ctrader.refreshToken = tokJson.refreshToken;
        if (tokJson.expiresIn) config.ctrader.expiresAt = Date.now() + Number(tokJson.expiresIn) * 1000;
        await writeFile(configPath, JSON.stringify(config, null, 2), { mode: 0o600 }).catch(() => {});
        await ctrader.reconnect();
        const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
        const chartRedirect = reqHost.startsWith('feed.noobchart.com') ? 'https://www.noobchart.com/chart' : '/chart';
        res.writeHead(302, { Location: chartRedirect });
        res.end();
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || 'OAuth exchange error' });
      }
      return true;
    }

    if (path === '/api/ctrader/config' && req.method === 'POST') {
      if (!verifyAuth(req, urlObj)) {
        sendJson(res, 401, { ok: false, error: 'Invalid admin token' });
        return true;
      }
      try {
        const body = await readJsonBody(req);
        config.ctrader = {
          ...config.ctrader,
          env: body.env === 'live' ? 'live' : (config.ctrader.env || 'demo'),
          clientId: String(body.clientId ?? config.ctrader.clientId).trim(),
          clientSecret: String(body.clientSecret ?? config.ctrader.clientSecret).trim(),
          accessToken: String(body.accessToken ?? config.ctrader.accessToken).trim(),
          refreshToken: String(body.refreshToken ?? config.ctrader.refreshToken).trim(),
          accountId: String(body.accountId ?? config.ctrader.accountId ?? '').trim(),
          expiresAt: body.expiresIn ? Date.now() + Number(body.expiresIn) * 1000 : config.ctrader.expiresAt,
        };
        if (body.extraTokenKey && body.extraAccessToken) {
          const safeKey = String(body.extraTokenKey).trim();
          if (!/^[a-zA-Z0-9_-]{1,32}$/.test(safeKey) || safeKey === '__proto__' || safeKey === 'constructor' || safeKey === 'prototype') {
            sendJson(res, 400, { ok: false, error: 'Invalid extraTokenKey' });
            return true;
          }
          config.ctrader.extraTokens = {
            ...(config.ctrader.extraTokens || {}),
            [safeKey]: {
              env: body.env === 'live' ? 'live' : 'demo',
              accessToken: String(body.extraAccessToken).trim(),
              refreshToken: String(body.extraRefreshToken || '').trim(),
              expiresAt: body.expiresIn ? Date.now() + Number(body.expiresIn) * 1000 : null,
            },
          };
        }
        await writeFile(configPath, JSON.stringify(config, null, 2), { mode: 0o600 }).catch(() => {});
        await ctrader.reconnect();
        sendJson(res, 200, { ok: true, status: ctrader.getStatus() });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || 'Bad JSON' });
      }
      return true;
    }

    if (path === '/api/india/symbols' && req.method === 'GET') {
      sendJson(res, 200, {
        symbols: india.listSymbols(),
        live: true,
        provider: angelone.isConnected() ? 'angelone' : 'yahoo',
        source: angelone.isConnected() ? 'Angel One SmartAPI NSE/BSE' : 'Yahoo Finance NSE/BSE',
      }, req);
      return true;
    }

    if (path === '/api/angelone/connect' && req.method === 'POST') {
      if (!verifyAuth(req, urlObj)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized (provide MT5/Admin token)' }, req);
        return true;
      }
      try {
        const body = await readJsonBody(req);
        const apiKey = String(body.apiKey || config.angelone.apiKey || '').trim();
        const clientCode = String(body.clientCode || config.angelone.clientCode || '').trim().toUpperCase();
        const pin = String(body.pin || config.angelone.pin || '').trim();
        const totpSecret = String(body.totpSecret || config.angelone.totpSecret || '').trim().replace(/\s+/g, '');
        const publicIp = String(body.publicIp || config.angelone.publicIp || '151.106.18.18').trim();
        if (!apiKey || !clientCode || !pin || !totpSecret) {
          sendJson(res, 400, { ok: false, error: 'apiKey, clientCode, pin, and totpSecret are required.' }, req);
          return true;
        }
        config.angelone = { apiKey, clientCode, pin, totpSecret, publicIp };
        await writeFile(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
        await angelone.reconnect();
        sendJson(res, 200, { ok: true, angelone: angelone.getStatus() }, req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || 'Failed to connect Angel One SmartAPI' }, req);
      }
      return true;
    }

    if (path === '/api/india/bars' && req.method === 'GET') {
      const rawSym = urlObj.searchParams.get('symbol') || 'BANKNIFTY';
      const tf = String(urlObj.searchParams.get('tf') || '15').trim();
      const from = urlObj.searchParams.has('from') ? Number(urlObj.searchParams.get('from')) : null;
      const to = urlObj.searchParams.has('to') ? Number(urlObj.searchParams.get('to')) : null;
      const anchor = urlObj.searchParams.get('anchor') || (urlObj.searchParams.get('forward') === '1' ? 'from' : '');
      const limit = Math.min(25000, Math.max(1, Number(urlObj.searchParams.get('limit') || 350)));
      try {
        const bars = await india.getBars(rawSym, tf, { from, to, limit, anchor });
        sendJson(res, 200, { bars, live: bars.length > 0 }, req);
      } catch (err) {
        sendJson(res, 200, { bars: [], live: false, error: err?.message || 'Yahoo NSE unavailable' }, req);
      }
      return true;
    }

    if (path === '/api/india/quotes' && req.method === 'GET') {
      const requested = urlObj.searchParams.get('symbols');
      const syms = requested ? requested.split(',').map((s) => s.trim()).filter(Boolean) : [];
      const quotes = await india.refreshQuotes(syms);
      sendJson(res, 200, { quotes, live: true }, req);
      return true;
    }

    if (path === '/api/india/stream' && req.method === 'GET') {
      if (indiaSseClients.size >= MAX_SSE_PER_HUB) {
        sendJson(res, 503, { ok: false, error: 'Stream capacity reached' }, req);
        return true;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(': connected\n\n');
      indiaSseClients.add(res);
      req.on('close', () => indiaSseClients.delete(res));
      return true;
    }

    if (path === '/api/oanda/stream' && req.method === 'GET') {
      if (oandaSseClients.size >= MAX_SSE_PER_HUB) {
        sendJson(res, 503, { ok: false, error: 'Stream capacity reached' }, req);
        return true;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(': connected\n\n');
      oandaSseClients.add(res);
      req.on('close', () => oandaSseClients.delete(res));
      return true;
    }

    return false;
  }

  return {
    stateDir: resolvedStateDir,
    mt5Token: config.mt5Token,
    handleRequest,
  };
}
