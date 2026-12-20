import {createFeed} from './fxcm-feed.mjs';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const HOST = '127.0.0.1';
const PORT = Number(process.env.NC_MAC_ENGINE_PORT || 45112);
const CACHE_DIR = process.env.NC_MAC_CACHE_DIR || path.join(os.homedir(), 'Library', 'Caches', 'com.noobchart.desktop.worker2', 'bars');
const APP_VERSION = (process.env.NC_VERSION || 'v.1.1.1.24').trim();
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
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 300);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
