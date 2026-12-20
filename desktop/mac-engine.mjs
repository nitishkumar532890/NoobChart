import {createFeed} from './fxcm-feed.mjs';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HOST = '127.0.0.1';
const PORT = Number(process.env.NC_MAC_ENGINE_PORT || 45112);
const CACHE_DIR = process.env.NC_MAC_CACHE_DIR || path.join(os.homedir(), 'Library', 'Caches', 'com.noobchart.desktop.worker2', 'bars');
const APP_VERSION = (process.env.NC_VERSION || 'v.1.1.1.23').trim();
const MAX_MEM_ENTRIES = 128;
const MAX_DISK_FILES = 240;
const DISK_TTL_MS = 24 * 60 * 60 * 1000;
const LIVE_DISK_TTL_MS = 25_000;
const CACHE_EPOCH = 'b3';


const memCache = new Map();

let stats = { hits: 0, diskHits: 0, misses: 0, writes: 0 };

await fs.mkdir(CACHE_DIR, { recursive: true }).catch(() => {});

// Clean legacy / pre-epoch cached bar files on boot so stale candles never paint after upgrades.
try {
  const epochFile = path.join(CACHE_DIR, '.cache-epoch');
  const prevEpoch = await fs.readFile(epochFile, 'utf8').catch(() => '');
  if (prevEpoch.trim() !== CACHE_EPOCH) {
    const entries = await fs.readdir(CACHE_DIR).catch(() => []);
    for (const name of entries) {
      if (name.endsWith('.json')) {
        await fs.unlink(path.join(CACHE_DIR, name)).catch(() => {});
      }
    }
    await fs.writeFile(epochFile, CACHE_EPOCH, 'utf8').catch(() => {});
  }
} catch {}

async function pruneDiskCacheIfNeeded() {
  try {
    const entries = await fs.readdir(CACHE_DIR);
    const jsonFiles = entries.filter((n) => n.endsWith('.json'));
    if (jsonFiles.length <= MAX_DISK_FILES) return;
    const withStat = await Promise.all(
      jsonFiles.map(async (name) => {
        const p = path.join(CACHE_DIR, name);
        const st = await fs.stat(p).catch(() => null);
        return st ? { p, mtimeMs: st.mtimeMs } : null;
      })
    );
    const sorted = withStat.filter(Boolean).sort((a, b) => a.mtimeMs - b.mtimeMs);
    const excess = sorted.length - MAX_DISK_FILES;
    for (let i = 0; i < excess; i++) {
      await fs.unlink(sorted[i].p).catch(() => {});
    }
  } catch {}
}

function keyHash(key) {
  return crypto.createHash('sha1').update(String(key)).digest('hex');
}

function setMem(key, entry) {
  if (memCache.has(key)) memCache.delete(key);
  memCache.set(key, entry);
  if (memCache.size > MAX_MEM_ENTRIES) {
    const oldest = memCache.keys().next().value;
    if (oldest !== undefined) memCache.delete(oldest);
  }
}

async function readBody(req) {
  const chunks = [];
  let len = 0;
  for await (const chunk of req) {
    len += chunk.length;
    if (len > 16 * 1024 * 1024) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function resolveAllowedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return '';
  try {
    const u = new URL(origin);
    const host = u.hostname.toLowerCase();
    if (u.protocol === 'https:' && (host === 'www.noobchart.com' || host === 'noobchart.com')) {
      return u.origin;
    }
    if (u.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost')) {
      return u.origin;
    }
  } catch {}
  return '';
}

function isTrustedRequest(req) {
  const origin = req.headers.origin;
  const secSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (origin) {
    return Boolean(resolveAllowedOrigin(origin));
  }
  if (secSite === 'cross-site') return false;
  return true;
}

function isValidBarKey(key) {
  return typeof key === 'string' && !key.includes('..') && /^[A-Za-z0-9:._/-]{1,120}$/.test(key);
}

function sendJson(res, status, data, origin = '') {
  const safeOrigin = resolveAllowedOrigin(origin);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (safeOrigin) {
    headers['Access-Control-Allow-Origin'] = safeOrigin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
    headers['Access-Control-Allow-Private-Network'] = 'true';
    headers['Access-Control-Max-Age'] = '600';
    headers['Vary'] = 'Origin, Access-Control-Request-Private-Network';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(data));
}

// ── MetaTrader 5 Wine/MQL5 Local Bridge ───────────────────────────────────────────────────────
const MT5_NATIVE_TFS = new Set([
  '1', '2', '3', '4', '5', '6', '10', '12', '15', '20', '30',
  '60', '120', '180', '240', '360', '480', '720',
  'D', 'W', 'M',
]);

function normalizeMt5Tf(raw) {
  const s = String(raw ?? '15').trim();
  if (!s) return '15';
  const up = s.toUpperCase();
  if (up === 'D' || up === '1D' || up === 'D1' || up === '1440') return 'D';
  if (up === 'W' || up === '1W' || up === 'W1' || up === '10080') return 'W';
  if (s === 'M' || up === '1MO' || up === 'MN' || up === 'MN1' || up === '43200') return 'M';
  const m = /^(\d+)\s*([a-zA-Z]*)$/.exec(s);
  if (!m) return up;
  const num = parseInt(m[1], 10);
  const unit = m[2] || '';
  const unitLow = unit.toLowerCase();
  if (unit === 'M' || unitLow === 'mo' || unitLow === 'mon' || unitLow === 'month') {
    return num === 1 ? 'M' : `${num}M`;
  }
  if (unitLow === 's' || unitLow === 'sec') return `${num}S`;
  if (unitLow === 'h' || unitLow === 'hr') return `${num * 60}`;
  if (unitLow === 'd') return num === 1 ? 'D' : `${num * 1440}`;
  if (unitLow === 'w') return num === 1 ? 'W' : `${num}W`;
  return `${num}`;
}

function tfToMs(tf) {
  const norm = normalizeMt5Tf(tf);
  if (norm === 'D') return 86_400_000;
  if (norm === 'W') return 604_800_000;
  if (norm === 'M') return 2_592_000_000;
  if (/^\d+S$/.test(norm)) return Math.max(1, parseInt(norm, 10)) * 1000;
  if (/^\d+W$/.test(norm)) return Math.max(1, parseInt(norm, 10)) * 604_800_000;
  if (/^\d+M$/.test(norm)) return Math.max(1, parseInt(norm, 10)) * 2_592_000_000;
  const mins = parseInt(norm, 10);
  return (Number.isFinite(mins) && mins > 0 ? mins : 15) * 60_000;
}

function resolveMt5Paths() {
  const customDir = process.env.NC_MT5_DIR ? path.resolve(process.env.NC_MT5_DIR) : '';
  const winePrefix = path.join(os.homedir(), 'Library', 'Application Support', 'net.metaquotes.wine.metatrader5');
  const appPath = '/Applications/MetaTrader 5.app';
  const wineBin = path.join(appPath, 'Contents', 'SharedSupport', 'wine', 'bin', 'wine');
  const defaultDataDir = path.join(winePrefix, 'drive_c', 'Program Files', 'MetaTrader 5');

  const candidates = [];
  if (customDir) candidates.push(customDir);
  if (fsSync.existsSync(defaultDataDir)) candidates.push(defaultDataDir);

  let dataDir = '';
  for (const dir of candidates) {
    if (fsSync.existsSync(path.join(dir, 'terminal64.exe')) || fsSync.existsSync(path.join(dir, 'MQL5'))) {
      dataDir = dir;
      break;
    }
  }
  if (!dataDir) {
    return {
      installed: fsSync.existsSync(appPath) || fsSync.existsSync(winePrefix),
      appPath,
      winePrefix,
      wineBin,
      dataDir: defaultDataDir,
    };
  }
  return {
    installed: true,
    appPath,
    winePrefix,
    wineBin: fsSync.existsSync(wineBin) ? wineBin : '',
    dataDir,
  };
}

const mt5State = {
  quotes: new Map(),      // UPPER_SYM -> { symbol, bid, ask, price, time, digits }
  ticks: new Map(),       // UPPER_SYM -> [{ time, price, bid, ask }]
  barsCache: new Map(),   // cacheKey -> { at, bars, digits }
  inflightBars: new Map(),
  symbolsCache: { at: 0, meta: null, list: [] },
  statusCache: { at: 0, data: null },
  lastTickAt: 0,
  lastQuotesReadAt: 0,
  lastWatchAt: new Map(),
  tickSeq: 0,
  tickRing: [],           // [{ seq, symbol, bid, ask, price, digits, time }]
  sseClients: new Set(),
  account: null,
  reqCounter: 1,
  connectPromise: null,
};

function sanitizeBarRows(rawBars) {
  if (!Array.isArray(rawBars) || !rawBars.length) return [];
  const byTime = new Map();
  for (const row of rawBars) {
    let time;
    let open;
    let high;
    let low;
    let close;
    let volume;
    if (Array.isArray(row)) {
      time = Number(row[0]);
      open = Number(row[1]);
      high = Number(row[2]);
      low = Number(row[3]);
      close = Number(row[4]);
      volume = Number(row[5] || 0);
    } else if (row && typeof row === 'object') {
      time = Number(row.time);
      open = Number(row.open);
      high = Number(row.high);
      low = Number(row.low);
      close = Number(row.close);
      volume = Number(row.volume || 0);
    } else {
      continue;
    }
    if (!Number.isFinite(time) || !Number.isFinite(open) || !Number.isFinite(close)) continue;
    const ocMax = Math.max(open, close);
    const ocMin = Math.min(open, close);
    const hi = Number.isFinite(high) ? Math.max(high, ocMax) : ocMax;
    const lo = Number.isFinite(low) ? Math.min(low, ocMin) : ocMin;
    byTime.set(time, {
      time,
      open,
      high: hi,
      low: lo,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
    });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

function resampleMt5Bars(bars, targetMs, offsetMs, tf) {
  if (!Array.isArray(bars) || !bars.length || targetMs <= 0) return [];
  const out = [];
  let cur = null;
  for (const b of bars) {
    let bucket = Math.floor((b.time + offsetMs) / targetMs) * targetMs - offsetMs;
    if (tf.endsWith('M')) {
      const date = new Date(b.time + offsetMs);
      const months = date.getUTCFullYear() * 12 + date.getUTCMonth();
      const start = months - months % parseInt(tf, 10);
      bucket = Date.UTC(Math.floor(start / 12), start % 12, 1) - offsetMs;
    } else if (tf.endsWith('W')) {
      const monday = 4 * 86400000;
      bucket = Math.floor((b.time + offsetMs - monday) / targetMs) * targetMs + monday - offsetMs;
    }
    if (!cur || cur.time !== bucket) {
      if (cur) out.push(cur);
      cur = {
        time: bucket,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume || 0,
      };
    } else {
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
      cur.close = b.close;
      cur.volume += b.volume || 0;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function aggregateTicksToBars(ticks, stepMs) {
  if (!Array.isArray(ticks) || !ticks.length || stepMs <= 0) return [];
  const out = [];
  let cur = null;
  for (const t of ticks) {
    const bucket = Math.floor(t.time / stepMs) * stepMs;
    if (!cur || cur.time !== bucket) {
      if (cur) out.push(cur);
      const open = cur && Math.round(bucket - cur.time) === stepMs ? cur.close : t.price;
      cur = {
        time: bucket,
        open,
        high: Math.max(open, t.price),
        low: Math.min(open, t.price),
        close: t.price,
        volume: 1,
      };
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

function pushMt5Tick(raw) {
  const symRaw = String(raw?.symbol || '').trim();
  if (!symRaw) return;
  const key = symRaw.toUpperCase();
  const time = Number(raw.timeMs ?? raw.time);
  if (!(time>0) || time>Date.now()+5000) return;
  const bid = Number(raw.bid);
  const ask = Number(raw.ask);
  const last = Number(raw.last);
  const price = Number.isFinite(bid) && bid > 0 ? bid : (Number.isFinite(last) && last > 0 ? last : ask);
  if (!Number.isFinite(time) || !Number.isFinite(price) || price <= 0) return;

  mt5State.lastTickAt = Math.max(mt5State.lastTickAt,time);
  const prevQuote = mt5State.quotes.get(key);
  const recent = mt5State.ticks.get(key)?.at(-1);
  if (recent && (time < recent.time || (recent.time === time && recent.price === price && recent.ask === ask))) return;
  const digits = Number.isFinite(Number(raw.digits)) ? Number(raw.digits) : (prevQuote?.digits ?? 5);
  const quote = {
    symbol: prevQuote?.symbol || symRaw,
    bid: Number.isFinite(bid) && bid > 0 ? bid : price,
    ask: Number.isFinite(ask) && ask > 0 ? ask : price,
    price,
    time,
    digits,
  };
  mt5State.quotes.set(key, quote);

  let tickArr = mt5State.ticks.get(key);
  if (!tickArr) {
    tickArr = [];
    mt5State.ticks.set(key, tickArr);
  }
  tickArr.push({ time, price, bid: quote.bid, ask: quote.ask });
  if (tickArr.length > 4000) tickArr.splice(0, tickArr.length - 4000);

  mt5State.tickSeq += 1;
  const evt = { seq: mt5State.tickSeq, ...quote };
  mt5State.tickRing.push(evt);
  for (const wake of tickWaiters) wake();
  if (mt5State.tickRing.length > 2500) {
    mt5State.tickRing.splice(0, mt5State.tickRing.length - 2500);
  }

  if (mt5State.sseClients.size > 0) {
    const sseMsg = `event: tick\ndata: ${JSON.stringify(evt)}\n\n`;
    for (const client of mt5State.sseClients) {
      try {
        client.write(sseMsg);
      } catch {
        mt5State.sseClients.delete(client);
      }
    }
  }
}

// Watch the EA's atomic renames without consuming Worker 1's files. The EA
// prunes its own inbox. Its periodic quote snapshot covers missed file events.
const inbox = path.join(resolveMt5Paths().dataDir, 'MQL5', 'Files', 'noobchart', 'inbox');
let watcher;
let reading = Promise.resolve();
function observeInbox() {
  if (watcher) return;
  try {
    watcher = fsSync.watch(inbox, { persistent: false }, (_, name) => {
      if (!/^ticks_\d+\.json$/.test(name)) return;
      reading = reading.then(async () => {
        const msg = JSON.parse(await fs.readFile(path.join(inbox, name), 'utf8'));
        if (msg.type === 'batch_ticks') for (const tick of msg.ticks) pushMt5Tick(tick);
        else if (msg.type === 'tick') pushMt5Tick(msg);
      }).catch(() => {});
    });
    watcher.on('error', () => { watcher?.close(); watcher = null; });
  } catch {}
}
observeInbox();
setInterval(() => {
  observeInbox();
  if (mt5State.statusCache.data?.connected) void syncMt5QuotesFile();
}, 450).unref();

const mt5SseKeepalive = setInterval(() => {
  for (const res of mt5State.sseClients) {
    try { res.write(': ping\n\n'); } catch { mt5State.sseClients.delete(res); }
  }
}, 15_000);
mt5SseKeepalive.unref?.();

async function isTerminalProcessRunning() {
  try {
    const { stdout } = await execFileAsync('pgrep', ['-f', 'terminal64\\.exe'], { timeout: 2000 });
    return Boolean(stdout.trim());
  } catch {
    return false;
  }
}

async function readMt5Status({ includeProcessCheck = true } = {}) {
  const info = resolveMt5Paths();
  const baseDir = path.join(info.dataDir, 'MQL5', 'Files', 'noobchart');
  const statusFile = path.join(baseDir, 'status.json');
  const symbolsFile = path.join(baseDir, 'symbols.json');
  const terminalRunning = includeProcessCheck ? await isTerminalProcessRunning() : true;

  let statusJson = null;
  let staleMs = null;
  try {
    const st = await fs.stat(statusFile);
    staleMs = Math.max(0, Date.now() - Math.round(st.mtimeMs));
    statusJson = JSON.parse(await fs.readFile(statusFile, 'utf8'));
  } catch {}

  let symbolsCount = mt5State.symbolsCache.list.length;
  if (!symbolsCount) {
    try {
      const sJson = JSON.parse(await fs.readFile(symbolsFile, 'utf8'));
      if (Array.isArray(sJson?.symbols)) symbolsCount = sJson.symbols.length;
    } catch {}
  }

  const bridgeFresh = Boolean(statusJson && staleMs !== null && staleMs < 8500);
  const connected = Boolean(terminalRunning && bridgeFresh && statusJson?.terminalConnected !== false);
  const result = {
    ok: true,
    installed: info.installed,
    connected,
    terminalRunning,
    bridgeLoaded: Boolean(terminalRunning && bridgeFresh),
    terminalConnected: Boolean(statusJson?.terminalConnected && bridgeFresh),
    login: statusJson?.login ?? null,
    server: statusJson?.server || '',
    company: statusJson?.company || '',
    accountName: statusJson?.accountName || '',
    currency: statusJson?.currency || '',
    demo: Boolean(statusJson?.demo),
    balance: statusJson?.balance ?? null,
    equity: statusJson?.equity ?? null,
    leverage: statusJson?.leverage ?? null,
    symbolCount: Number(statusJson?.symbolCount ?? symbolsCount ?? 0),
    marketWatchCount: Number(statusJson?.marketWatchCount ?? 0),
    serverOffsetSec: Number(statusJson?.serverOffsetSec ?? 0),
    lastTickAt: mt5State.lastTickAt || null,
    staleMs,
    dataDir: info.dataDir,
  };
  if (bridgeFresh && result.server) {
    const account = JSON.stringify([result.server, result.login, result.serverOffsetSec]);
    if (mt5State.account && account !== mt5State.account) {
      mt5State.barsCache.clear();
      mt5State.quotes.clear();
      mt5State.ticks.clear();
      mt5State.tickRing.length = 0;
      mt5State.lastTickAt = 0;
      mt5State.quoteStamp=null;
      mt5State.lastWatchAt.clear();
      mt5State.symbolsCache = { at: 0, meta: null, list: [] };
    }
    mt5State.account = account;
  }
  mt5State.statusCache = { at: Date.now(), data: result };
  return result;
}

async function sendMt5IpcCommand(cmdLine, timeoutMs = 18_000) {
  const info = resolveMt5Paths();
  const baseDir = path.join(info.dataDir, 'MQL5', 'Files', 'noobchart');
  const reqDir = path.join(baseDir, 'req');
  const resDir = path.join(baseDir, 'res');
  // Only exchange uniquely named messages with an existing bridge.

  mt5State.reqCounter += 1;
  const reqId = `w2_${process.pid}_${Date.now().toString(36)}_${mt5State.reqCounter}`;
  const fullCmd = cmdLine.replace('__REQID__', reqId);
  const tmpFile = path.join(reqDir, `${reqId}.tmp`);
  const reqFile = path.join(reqDir, `${reqId}.req`);
  const resFile = path.join(resDir, `${reqId}.json`);

  await fs.writeFile(tmpFile, fullCmd, 'utf8');
  await fs.rename(tmpFile, reqFile);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const raw = await fs.readFile(resFile, 'utf8');
      if (raw && raw.trim()) {
        const result = JSON.parse(raw);
        await fs.unlink(resFile).catch(() => {});
        return result;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 20));
  }
  await fs.unlink(reqFile).catch(() => {});
  throw new Error('MT5 bridge request timed out');
}

async function syncMt5QuotesFile() {
  const now = Date.now();
  if (now - mt5State.lastQuotesReadAt < 450) return;
  mt5State.lastQuotesReadAt = now;
  const info = resolveMt5Paths();
  const qFile = path.join(info.dataDir, 'MQL5', 'Files', 'noobchart', 'quotes.json');
  try {
    const {mtimeMs}=await fs.stat(qFile);
    if (mt5State.quoteStamp===mtimeMs) return;
    const json = JSON.parse(await fs.readFile(qFile, 'utf8'));
    mt5State.quoteStamp=mtimeMs;
    if (Array.isArray(json?.quotes)) {
      for (const q of json.quotes) {
        const key = String(q?.symbol || '').toUpperCase();
        if (!key) continue;
        const price = Number(q.price ?? q.bid);
        if (!Number.isFinite(price) || price <= 0) continue;
        const prev = mt5State.quotes.get(key);
        const qTime = Number(q.time);
        if (!(qTime>0) || qTime>now+5000) continue;
        if (mt5State.statusCache.data?.connected && Math.abs(now-qTime)<60000 && qTime > (prev?.time || 0)) {
          pushMt5Tick({ ...q, timeMs: qTime, bid: q.bid || price });
        } else if (!prev || qTime >= (prev.time || 0)) {
          mt5State.quotes.set(key, {
            symbol: q.symbol,
            bid: Number(q.bid) || price,
            ask: Number(q.ask) || price,
            price,
            time: qTime,
            digits: Number.isFinite(Number(q.digits)) ? Number(q.digits) : (prev?.digits ?? 5),
          });
        }
      }
    }
  } catch {}
}

async function readMt5Symbols({ refresh = false } = {}) {
  const info = resolveMt5Paths();
  const symFile = path.join(info.dataDir, 'MQL5', 'Files', 'noobchart', 'symbols.json');
  if (!refresh && mt5State.symbolsCache.list.length && Date.now() - mt5State.symbolsCache.at < 8000) return mt5State.symbolsCache;
  if (refresh) {
    try {
      await sendMt5IpcCommand('REFRESH_SYMBOLS|__REQID__', 6000);
    } catch {}
  }
  try {
    const raw = await fs.readFile(symFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.symbols)) {
      const list = parsed.symbols.map((s) => {
        const ticker = String(s.t || '').trim();
        const q = mt5State.quotes.get(ticker.toUpperCase());
        return {
          ticker,
          description: s.d || `${ticker} · MT5 (${parsed.server || 'Live'})`,
          path: s.p || '',
          type: s.type || 'forex',
          digits: Number.isFinite(Number(s.dig)) ? Number(s.dig) : 5,
          point: Number(s.pt || 0),
          contractSize: Number(s.cs || 0),
          selected: Boolean(s.sel),
          live: true,
          lastClose: q?.price ?? null,
        };
      }).filter((s) => s.ticker);
      mt5State.symbolsCache = {
        at: Date.now(),
        meta: {
          login: parsed.login ?? null,
          server: parsed.server || '',
          company: parsed.company || '',
        },
        list,
      };
    }
  } catch {}
  return mt5State.symbolsCache;
}

async function connectMt5Terminal() {
  if (mt5State.connectPromise) return mt5State.connectPromise;
  mt5State.connectPromise = (async () => {
    const info = resolveMt5Paths();
    if (!info.installed || !fsSync.existsSync(path.join(info.dataDir, 'terminal64.exe'))) {
      return {
        ok: false,
        error: 'MetaTrader 5 is not installed on this Mac (/Applications/MetaTrader 5.app).',
      };
    }

    // Never overwrite another installation or restart a running trading terminal.
    const current = await readMt5Status();
    if (current.connected) return { ok: true, alreadyConnected: true, status: current };
    if (current.terminalRunning) {
      return { ok: false, status: current, error: current.bridgeLoaded
        ? 'MT5 is offline. Check the broker connection in MetaTrader 5.'
        : 'MT5 is running. Start NoobChartMT5Bridge in Navigator → Services, then reconnect.' };
    }
    const hasTicket = fsSync.existsSync(path.join(info.dataDir,'MQL5','Experts','Advisors','NoobChartW2Data.ex5')) &&
      fsSync.existsSync(path.join(info.dataDir,'MQL5','Scripts','NoobChartW2Ticket.ex5')) &&
      fsSync.existsSync(path.join(info.dataDir,'config','noobchart_worker2.ini'));
    const config = hasTicket ? 'noobchart_worker2.ini' : 'noobchart_bridge.ini';
    if (!info.wineBin || !fsSync.existsSync(path.join(info.dataDir, 'config', config)) ||
        !fsSync.existsSync(path.join(info.dataDir, 'MQL5', 'Experts', 'Advisors', hasTicket ? 'NoobChartW2Data.ex5':'NoobChartMT5Bridge.ex5'))) {
      return { ok: false, error: 'Open MT5 and start the NoobChart bridge service before connecting.' };
    }

    const child = spawn(
      info.wineBin,
      ['./terminal64.exe', '/portable', '/config:config\\' + config],
      {
        cwd: info.dataDir,
        detached: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          WINEPREFIX: info.winePrefix,
          USER: 'user',
          LOGNAME: 'user',
        },
      }
    );
    child.on('error', err => console.error('MT5 launch:', err.message));
    child.unref();

    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const st = await readMt5Status({ includeProcessCheck: false });
      if (st.connected && st.symbolCount > 0) {
        const syms = await readMt5Symbols();
        return {
          ok: true,
          status: await readMt5Status(),
          symbolCount: syms.list.length,
        };
      }
      await new Promise((r) => setTimeout(r, 450));
    }

    return {
      ok: false,
      error: 'MetaTrader 5 launched, but bridge did not sync in 30s. Make sure MT5 is logged in to a broker account.',
      status: await readMt5Status(),
    };
  })().finally(() => {
    mt5State.connectPromise = null;
  });
  return mt5State.connectPromise;
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function readPage(symbol, tf, cursor, count, account, deadline) {
  const key = JSON.stringify([account, symbol.toUpperCase(), tf, cursor, count]);
  const cached = mt5State.barsCache.get(key);
  if (cached && Date.now() - cached.at < (cursor ? 60000 : 800)) return cached;
  if (mt5State.inflightBars.has(key)) return mt5State.inflightBars.get(key);
  const task = (async () => {
    let response, bars;
    // CopyRates can return an empty array while the terminal syncs history.
    for (let attempt = 0; attempt < (cursor ? 2 : 4); attempt++) {
      if (attempt) await delay(120 * 2 ** (attempt - 1));
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('MT5 history deadline reached');
      response = await sendMt5IpcCommand(
        `BARS|__REQID__|${symbol}|${tf}|${cursor}|${count}`, Math.min(10000, remaining));
      if (!response?.ok) throw new Error(response?.error || 'MT5 bar request failed');
      if (account !== mt5State.account) throw new Error('MT5 account changed');
      bars = sanitizeBarRows(response.bars).filter(bar => !cursor || bar.time <= cursor * 1000);
      if (bars.length) break;
    }
    const page = { at: Date.now(), bars, symbol: response.symbol || symbol, digits: response.digits };
    if (bars.length === count) {
      mt5State.barsCache.set(key, page);
      while (mt5State.barsCache.size > 48) mt5State.barsCache.delete(mt5State.barsCache.keys().next().value);
    }
    return page;
  })();
  mt5State.inflightBars.set(key, task);
  try { return await task; }
  finally { mt5State.inflightBars.delete(key); }
}

async function fetchMt5Bars({ symbol, tf = '15', limit = 350, from = null, to = null }) {
  const sym = String(symbol || '').trim();
  if (!sym || /[|\r\n]/.test(sym)) throw new Error('Invalid symbol');
  const norm = normalizeMt5Tf(tf);
  const step = tfToMs(norm);
  const lim = Math.min(10001, Math.max(1, Math.floor(Number(limit) || 350)));
  const within = bar => (from == null || bar.time >= from) && (to == null || bar.time <= to);
  if (step < 60000) {
    const ticks = mt5State.ticks.get(sym.toUpperCase()) || [];
    return { bars: aggregateTicksToBars(ticks, step).filter(within).slice(-lim), symbol: sym };
  }
  const status = await readMt5Status({ includeProcessCheck: false });
  if (!status.connected) throw new Error('MT5 bridge is offline');
  const account = mt5State.account;
  // Use the largest exact divisor: a 7-minute bar needs M1, never M5.
  const base = MT5_NATIVE_TFS.has(norm) ? norm : norm.endsWith('M') ? 'M' :
    norm.endsWith('W') ? 'W' : [...MT5_NATIVE_TFS].reverse().find(t =>
      !['W', 'M'].includes(t) && step % tfToMs(t) === 0) || '1';
  const ratio = step / tfToMs(base);
  const target = Math.ceil((lim + (base === norm ? 0 : 1)) * ratio);
  let cursor = to != null ? Math.floor(to / 1000) : 0;
  if (to != null && cursor <= 0) return { bars: [], symbol: sym };
  let digits = 5, resolved = sym;
  const chunks = [];
  const deadline = Date.now() + 21000;
  let held = 0;
  for (let page = 0; page < 48 && held < target && Date.now() < deadline; page++) {
    const cap = !cursor && ['W', 'M'].includes(base) ? 350 : 2500;
    const count = Math.min(cap, target - held);
    const result = await readPage(sym, base, cursor, count, account, deadline);
    if (!result.bars.length) break;
    chunks.push(result.bars);
    held += result.bars.length;
    resolved = result.symbol;
    digits = result.digits ?? digits;
    const oldest = result.bars[0].time;
    if (from != null && oldest <= from) break;
    const next = Math.floor((oldest - 1) / 1000);
    if (next <= 0 || (cursor && next >= cursor)) break;
    cursor = next;
  }
  const raw = chunks.reverse().flat();
  const bars = base === norm ? raw : resampleMt5Bars(raw, step, status.serverOffsetSec * 1000, norm);
  return { bars: bars.filter(within).slice(-lim), digits, symbol: resolved };
}

// The native app alone creates and consumes handoffs. No credentials on disk,
// no production URL scheme and no CORS access to this channel.
const appSecret = process.env.NC_W2_KEY;
delete process.env.NC_W2_KEY;
let handoff, expiry;
const assets = new Map(['auth-page.js','auth-callback.js','auth-ink.webp','home.css','auth-layout.css','design-tokens.css','shadcn.css','brand/favicon.png','brand/favicon.svg','brand/logo-mark.svg','brand/noobchart-logo.png'].map(f=>['/'+f,f]));
for(const [route,file] of [['/login','login.html'],['/signup','signup.html'],['/auth/callback','auth-callback.html']]) assets.set(route,file);
async function browserLogin(req,res,route) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('X-Content-Type-Options','nosniff');
  const finish=code=>{res.writeHead(code); res.end();};
  const host=HOST+':'+PORT;
  if(req.headers.host!==host||!appSecret) return finish(403);
  if(assets.has(route)&&req.method==='GET'){
    if(!handoff) return finish(410);
    const f=assets.get(route);
    const mime={css:'text/css',js:'text/javascript',html:'text/html',webp:'image/webp',svg:'image/svg+xml',png:'image/png'};
    const data=await fs.readFile(new URL('login-assets/'+f, import.meta.url));
    res.writeHead(200,{'Content-Type':mime[f.split('.').pop()]});
    return res.end(data);
  }
  if(req.method!=='POST'||Number(req.headers['content-length']||Infinity)>32768) return finish(400);
  const native=!req.headers.origin&&req.headers['x-w2-key']===appSecret;
  if(!native && (route!=='/auth-handoff'||req.headers.origin!=='http://'+host))return finish(403);
  const {nonce,access_token,refresh_token}=JSON.parse(await readBody(req));
  if(!/^[a-f0-9]{32}$/i.test(nonce))return finish(400);
  if(native && route==='/auth-start'){
    handoff={nonce}; clearTimeout(expiry);
    expiry=setTimeout(()=>{handoff=null;},300000).unref();
    return finish(204);
  }
  if(!handoff || nonce!==handoff.nonce)return finish(410);
  if(route==='/auth-handoff' && !handoff.tokens && [access_token,refresh_token].every(x=>typeof x==='string'&&x.length)){
    handoff.tokens={nonce,access_token,refresh_token};
    return finish(204);
  }
  if(native && route==='/auth-take'){
    if(!handoff.tokens)return finish(204);
    const tokens=handoff.tokens; handoff=null; clearTimeout(expiry);
    res.writeHead(200,{'Content-Type':'application/json'}); return res.end(JSON.stringify(tokens));
  }
  if(native && route==='/auth-cancel'){handoff=null;clearTimeout(expiry);return finish(204);}
  return finish(403);
}

const tickWaiters = new Set();
function waitForTick(res) {
  return new Promise(resolve=>{
    const wake=()=>{clearTimeout(timer);tickWaiters.delete(wake);res.off('close',wake);resolve();};
    const timer=setTimeout(wake,900);
    res.once('close',wake);tickWaiters.add(wake);
  });
}

const fxcm=createFeed(Boolean(appSecret)&&process.env.NC_FXCM_DEMO==='1');
const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || '';
  const route=req.url.split('?')[0];
  if(assets.has(route)||['/auth-start','/auth-handoff','/auth-take','/auth-cancel'].includes(route)){
    return browserLogin(req,res,route).catch(()=>{res.writeHead(400);res.end();});
  }
  if (!isTrustedRequest(req)) {
    sendJson(res, 403, { ok: false, error: 'Untrusted origin rejected' }, '');
    return;
  }
  if (req.method === 'OPTIONS') {
    if (origin && !resolveAllowedOrigin(origin)) {
      sendJson(res, 403, { ok: false, error: 'Forbidden origin' }, '');
      return;
    }
    sendJson(res, 204, {}, origin);
    return;
  }

  try {
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    if (url.pathname === '/fxcm') {
      if (!appSecret||origin||req.headers['x-w2-key']!==appSecret||req.method!=='GET')
        return sendJson(res,403,{ok:false},'');
      return sendJson(res,200,await fxcm.query(Object.fromEntries(url.searchParams)),'');
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        version: APP_VERSION,
        arch: process.arch,
        platform: process.platform,
        cpus: os.cpus().length,
        memEntries: memCache.size,
        stats,
      }, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/mt5/status') {
      const st = await readMt5Status();
      sendJson(res, 200, st, origin);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/mt5/connect') {
      const out = await connectMt5Terminal();
      sendJson(res, out.ok ? 200 : 500, out, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/mt5/symbols') {
      await syncMt5QuotesFile();
      const refresh = url.searchParams.get('refresh') === '1';
      const [status, symData] = await Promise.all([
        readMt5Status(),
        readMt5Symbols({ refresh }),
      ]);
      sendJson(res, 200, {
        ok: true,
        connected: status.connected,
        login: status.login ?? symData.meta?.login ?? null,
        server: status.server || symData.meta?.server || '',
        company: status.company || symData.meta?.company || '',
        symbols: symData.list,
      }, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/mt5/quotes') {
      const symsParam = (url.searchParams.get('symbols') || '').trim();
      if (symsParam) {
        const syms = symsParam.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 24);
        const now = Date.now();
        const toWatch = syms.filter((s) => now - (mt5State.lastWatchAt.get(s.toUpperCase()) || 0) > 24000);
        if (toWatch.length) {
          for (const s of toWatch) mt5State.lastWatchAt.set(s.toUpperCase(), now);
          void sendMt5IpcCommand(`WATCH|__REQID__|${toWatch.join(',')}`, 4000).catch(() => {});
        }
      }
      await syncMt5QuotesFile();
      const quotes = symsParam
        ? symsParam.split(',').map((s) => mt5State.quotes.get(s.trim().toUpperCase())).filter(Boolean)
        : [...mt5State.quotes.values()];
      sendJson(res, 200, { ok: true, quotes }, origin);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/mt5/watch') {
      const raw = await readBody(req);
      const parsed = JSON.parse(raw || '{}');
      const list = Array.isArray(parsed.symbols)
        ? parsed.symbols.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 30)
        : [];
      if (list.some(s=>/[|,\x00-\x1f]/.test(s))) {
        sendJson(res,400,{ok:false,watched:0,error:'Invalid MT5 symbol'},origin);
        return;
      }
      if (list.length) {
        const ack = await sendMt5IpcCommand(`WATCH|__REQID__|${list.join(',')}`, 4100).catch(() => null);
        if (!ack?.ok) {
          sendJson(res,503,{ok:false,watched:0,error:'MT5 bridge did not acknowledge the watch request'},origin);
          return;
        }
        for(const name of list) mt5State.lastWatchAt.set(name.toUpperCase(),Date.now());
      }
      sendJson(res, 200, { ok: true, watched: list.length }, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/mt5/bars') {
      const sym = url.searchParams.get('symbol') || '';
      const tf = url.searchParams.get('tf') || '15';
      const limit = Number(url.searchParams.get('limit') || 350);
      const from = url.searchParams.has('from') ? Number(url.searchParams.get('from')) : null;
      const to = url.searchParams.has('to') ? Number(url.searchParams.get('to')) : null;
      const out = await fetchMt5Bars({ symbol: sym, tf, limit, from, to });
      sendJson(res, 200, { ok: true, ...out }, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/mt5/poll-ticks') {
      const since = Number(url.searchParams.get('since') || 0);
      const includeStatus = url.searchParams.get('status') === '1';
      if (url.searchParams.get('wait')==='1' && since===mt5State.tickSeq && tickWaiters.size<16) await waitForTick(res);
      const backlog = Math.max(0, mt5State.tickSeq - since);
      const first = Math.max(0, mt5State.tickRing.length - backlog);
      const ticks = mt5State.tickRing.slice(first, first + 500);
      const payload = { ok: true, seq: ticks.at(-1)?.seq ?? mt5State.tickSeq, ticks };
      if (includeStatus) {
        payload.status = await readMt5Status({ includeProcessCheck: false });
      }
      sendJson(res, 200, payload, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/mt5/stream') {
      const safeOrigin = resolveAllowedOrigin(origin);
      const hdrs = {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      };
      if (safeOrigin) {
        hdrs['Access-Control-Allow-Origin'] = safeOrigin;
        hdrs['Access-Control-Allow-Private-Network'] = 'true';
      }
      res.writeHead(200, hdrs);
      res.write(': connected\n\n');
      mt5State.sseClients.add(res);
      req.on('close', () => mt5State.sseClients.delete(res));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/bars') {
      const key = url.searchParams.get('key') || '';
      const limit = Math.max(0, Math.min(10_000, Number(url.searchParams.get('limit') || 0)));
      if (!isValidBarKey(key) || !key.startsWith(`${CACHE_EPOCH}:`)) {
        sendJson(res, 200, { ok: false }, origin);
        return;
      }
      const isLatestKey = key.endsWith(':latest');
      const maxEntryAge = isLatestKey ? LIVE_DISK_TTL_MS : DISK_TTL_MS;
      const isHealthyEntry = (ent) => {
        if (!ent || !Array.isArray(ent.bars) || !ent.bars.length) return false;
        if (Date.now() - (ent.at || 0) >= maxEntryAge) return false;
        if (isLatestKey) {
          const last = ent.bars[ent.bars.length - 1];
          if (last && Number(last.volume || 0) <= 1 && Date.now() - Number(last.time || 0) >= 65_000) {
            return false;
          }
        }
        return true;
      };
      let entry = memCache.get(key);
      if (entry && !isHealthyEntry(entry)) {
        memCache.delete(key);
        entry = null;
      }
      if (!entry) {
        const filePath = path.join(CACHE_DIR, `${keyHash(key)}.json`);
        try {
          const raw = await fs.readFile(filePath, 'utf8');
          const parsed = JSON.parse(raw);
          if (isHealthyEntry(parsed)) {
            entry = { at: parsed.at, bars: parsed.bars };
            setMem(key, entry);
            stats.diskHits += 1;
          }
        } catch {}
      } else {
        stats.hits += 1;
      }

      if (!entry || !isHealthyEntry(entry)) {
        stats.misses += 1;
        sendJson(res, 200, { ok: false }, origin);
        return;
      }

      const bars = limit > 0 ? entry.bars.slice(-limit) : entry.bars;
      sendJson(res, 200, { ok: true, at: entry.at, bars }, origin);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/bars') {
      const raw = await readBody(req);
      const parsed = JSON.parse(raw || '{}');
      const key = String(parsed.key || '');
      const bars = Array.isArray(parsed.bars) ? parsed.bars : [];
      if (!isValidBarKey(key) || bars.length === 0 || bars.length > 10_000) {
        sendJson(res, 400, { ok: false, error: 'Invalid payload' }, origin);
        return;
      }
      const entry = { at: Date.now(), bars };
      setMem(key, entry);
      stats.writes += 1;
      const filePath = path.join(CACHE_DIR, `${keyHash(key)}.json`);
      void fs.writeFile(filePath, JSON.stringify({ key, ...entry })).catch(() => {});
      if (stats.writes % 40 === 0) void pruneDiskCacheIfNeeded();
      sendJson(res, 200, { ok: true, count: bars.length }, origin);
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' }, origin);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: String(err?.message || err) }, origin);
  }
});

// A bind conflict must never shut down another app's engine.
server.on('error', err => {
  console.error('[NoobChart Worker 2]', err.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`[NoobChartMacEngine] listening on http://${HOST}:${PORT} (${process.arch}, ${APP_VERSION})`);
});

// Keep engine RAM & SSD disk cache bounded over long sessions
setInterval(async () => {
  const now = Date.now();
  for (const [k, v] of memCache) {
    if (!v || now - (v.at || 0) >= DISK_TTL_MS) memCache.delete(k);
  }
  try {
    const names = await fs.readdir(CACHE_DIR);
    if (names.length <= MAX_DISK_FILES) return;
    const statsList = await Promise.all(
      names.filter((n) => n.endsWith('.json')).map(async (n) => {
        const p = path.join(CACHE_DIR, n);
        const st = await fs.stat(p).catch(() => null);
        return st ? { p, mtimeMs: st.mtimeMs } : null;
      })
    );
    const valid = statsList.filter(Boolean).sort((a, b) => a.mtimeMs - b.mtimeMs);
    let remaining = valid.length;
    for (const item of valid) {
      if (remaining > MAX_DISK_FILES || now - item.mtimeMs > DISK_TTL_MS * 2) {
        await fs.unlink(item.p).catch(() => {});
        remaining -= 1;
      }
    }
  } catch {}
}, 5 * 60 * 1000).unref();

const shutdown = () => {
  fxcm.close();
  for (const res of mt5State.sseClients) {
    try { res.end(); } catch {}
  }
  mt5State.sseClients.clear();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 300);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
