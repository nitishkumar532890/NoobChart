import { createHmac } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const SMARTAPI_BASE = 'https://apiconnect.angelone.in';
const SMARTAPI_WS = 'wss://smartapisocket.angelone.in/smart-stream';
const SCRIP_MASTER_URL = 'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';

const STATIC_CORE_TOKENS = [
  { ticker: 'BANKNIFTY', exchange: 'NSE', token: '99926009', tradingSymbol: 'Nifty Bank', description: 'Nifty Bank Index (NSE)', type: 'index', digits: 2 },
  { ticker: 'NIFTY50', exchange: 'NSE', token: '99926000', tradingSymbol: 'Nifty 50', description: 'Nifty 50 Index (NSE)', type: 'index', digits: 2 },
  { ticker: 'NIFTY', exchange: 'NSE', token: '99926000', tradingSymbol: 'Nifty 50', description: 'Nifty 50 Index (NSE)', type: 'index', digits: 2 },
  { ticker: 'FINNIFTY', exchange: 'NSE', token: '99926037', tradingSymbol: 'Nifty Fin Service', description: 'Nifty Financial Services (NSE)', type: 'index', digits: 2 },
  { ticker: 'MIDCPNIFTY', exchange: 'NSE', token: '99926074', tradingSymbol: 'NIFTY MID SELECT', description: 'Nifty Midcap Select (NSE)', type: 'index', digits: 2 },
  { ticker: 'INDIAVIX', exchange: 'NSE', token: '99926017', tradingSymbol: 'India VIX', description: 'India VIX Volatility Index', type: 'index', digits: 2 },
  { ticker: 'SENSEX', exchange: 'BSE', token: '99919000', tradingSymbol: 'SENSEX', description: 'S&P BSE Sensex Index', type: 'index', digits: 2 },
  { ticker: 'RELIANCE', exchange: 'NSE', token: '2885', tradingSymbol: 'RELIANCE-EQ', description: 'Reliance Industries Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'TCS', exchange: 'NSE', token: '11536', tradingSymbol: 'TCS-EQ', description: 'Tata Consultancy Services (NSE)', type: 'stock', digits: 2 },
  { ticker: 'HDFCBANK', exchange: 'NSE', token: '1333', tradingSymbol: 'HDFCBANK-EQ', description: 'HDFC Bank Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'ICICIBANK', exchange: 'NSE', token: '4963', tradingSymbol: 'ICICIBANK-EQ', description: 'ICICI Bank Ltd (NSE)', type: 'stock', digits: 2 },
  { ticker: 'SBIN', exchange: 'NSE', token: '3045', tradingSymbol: 'SBIN-EQ', description: 'State Bank of India (NSE)', type: 'stock', digits: 2 },
  { ticker: 'INFY', exchange: 'NSE', token: '1594', tradingSymbol: 'INFY-EQ', description: 'Infosys Ltd (NSE)', type: 'stock', digits: 2 },
];

const EXCHANGE_TO_TYPE = {
  NSE: 1,
  NFO: 2,
  BSE: 3,
  BFO: 4,
  MCX: 5,
  NCX: 7,
  CDS: 13,
};

function generateTotp(secret) {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of String(secret || '').toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    const val = alpha.indexOf(ch);
    if (val >= 0) bits += val.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  const key = Buffer.from(bytes);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const hmac = createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

function formatIstDateTime(ms) {
  const ist = new Date(ms + 19_800_000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

function isIndiaMarketOpen(nowMs = Date.now()) {
  const ist = new Date(nowMs + 19_800_000);
  const day = ist.getUTCDay();
  if (day === 0 || day === 6) return false;
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return mins >= 9 * 60 + 8 && mins <= 15 * 60 + 31;
}

function mapInterval(tf) {
  const s = String(tf || '15').trim();
  if (/^\d+s$/i.test(s)) return null; // seconds unsupported on historical candle API
  if (s === '1') return { interval: 'ONE_MINUTE', baseMs: 60_000, lookbackDays: 25 };
  if (s === '3') return { interval: 'THREE_MINUTE', baseMs: 180_000, lookbackDays: 45 };
  if (s === '5') return { interval: 'FIVE_MINUTE', baseMs: 300_000, lookbackDays: 75 };
  if (s === '10') return { interval: 'TEN_MINUTE', baseMs: 600_000, lookbackDays: 85 };
  if (s === '15') return { interval: 'FIFTEEN_MINUTE', baseMs: 900_000, lookbackDays: 140 };
  if (s === '30') return { interval: 'THIRTY_MINUTE', baseMs: 1_800_000, lookbackDays: 160 };
  if (s === '60') return { interval: 'ONE_HOUR', baseMs: 3_600_000, lookbackDays: 320 };
  if (s === 'D' || s === '1D' || s === 'W' || s === '1W' || s === 'M' || s === '1M' || /^\d+M$/.test(s)) {
    return { interval: 'ONE_DAY', baseMs: 86_400_000, lookbackDays: 1600 };
  }
  const mins = parseInt(s, 10);
  if (Number.isFinite(mins)) {
    if (mins % 1440 === 0) return { interval: 'ONE_DAY', baseMs: 86_400_000, lookbackDays: 1600 };
    if (mins % 60 === 0) return { interval: 'ONE_HOUR', baseMs: 3_600_000, lookbackDays: 320 };
    if (mins % 30 === 0) return { interval: 'THIRTY_MINUTE', baseMs: 1_800_000, lookbackDays: 160 };
    if (mins % 15 === 0) return { interval: 'FIFTEEN_MINUTE', baseMs: 900_000, lookbackDays: 140 };
    if (mins % 10 === 0) return { interval: 'TEN_MINUTE', baseMs: 600_000, lookbackDays: 85 };
    if (mins % 5 === 0) return { interval: 'FIVE_MINUTE', baseMs: 300_000, lookbackDays: 75 };
    if (mins % 3 === 0) return { interval: 'THREE_MINUTE', baseMs: 180_000, lookbackDays: 45 };
    // Coarse fallback for very wide custom intervals (e.g. 287m) so AngelOne returns ~140 days instead of 25d of 1m.
    if (mins >= 120) return { interval: 'FIFTEEN_MINUTE', baseMs: 900_000, lookbackDays: 140 };
    if (mins >= 45) return { interval: 'FIVE_MINUTE', baseMs: 300_000, lookbackDays: 75 };
    return { interval: 'ONE_MINUTE', baseMs: 60_000, lookbackDays: 25 };
  }
  return { interval: 'FIFTEEN_MINUTE', baseMs: 900_000, lookbackDays: 140 };
}

function resampleBars(bars, targetMs) {
  if (!bars.length || !targetMs) return bars;
  const out = [];
  let cur = null;
  const IST_MS = 19_800_000;
  const SESSION_OFFSET_MS = (9 * 60 + 15) * 60_000; // NSE 09:15 IST open (TradingView BarBuilder alignment)
  for (const b of bars) {
    let bucket;
    if (targetMs < 86_400_000) {
      const istMid = Math.floor((b.time + IST_MS) / 86_400_000) * 86_400_000 - IST_MS;
      let sessStart = istMid + SESSION_OFFSET_MS;
      if (b.time < sessStart) sessStart -= 86_400_000;
      bucket = sessStart + Math.floor((b.time - sessStart) / targetMs) * targetMs;
    } else {
      bucket = Math.floor(b.time / targetMs) * targetMs;
    }
    if (!cur || cur.time !== bucket) {
      if (cur) out.push(cur);
      cur = { ...b, time: bucket };
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume = (cur.volume || 0) + (b.volume || 0);
    }
  }
  if (cur) out.push(cur);
  return out;
}

function resampleWeeksOrMonths(bars, tfStr) {
  if (!bars.length) return bars;
  const isWeek = tfStr === 'W' || tfStr === '1W';
  const mMatch = /^(\d+)M$/.exec(tfStr);
  const mult = mMatch ? Math.max(1, parseInt(mMatch[1], 10)) : 1;
  const map = new Map();
  for (const b of bars) {
    const d = new Date(b.time + 19_800_000);
    let key;
    if (isWeek) {
      const day = d.getUTCDay();
      const diff = (day + 6) % 7;
      key = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diff);
    } else {
      key = Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / mult) * mult, 1);
    }
    const cur = map.get(key);
    if (!cur) map.set(key, { ...b, time: key });
    else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume = (cur.volume || 0) + (b.volume || 0);
    }
  }
  return [...map.values()];
}

export function createAngelOneBridge({ getConfig, stateDir, onTick }) {
  let jwtToken = '';
  let refreshToken = '';
  let feedToken = '';
  let authAt = 0;
  let loginPromise = null;
  let lastError = null;

  let ws = null;
  let wsConnected = false;
  let wsPingTimer = 0;
  let wsReconnectTimer = 0;
  const subscribedByToken = new Map(); // token -> { exchange, ticker }
  const tokenToTickers = new Map(); // token -> Set<ticker>
  const prevCloseByTicker = new Map();
  const quotes = new Map();
  const candleCache = new Map();

  const scripPath = join(stateDir, 'angelone-scrips.json');
  const tickerIndex = new Map();
  let scripCatalog = [];

  function registerTokenTicker(token, ticker) {
    const tok = String(token || '');
    const sym = String(ticker || '').toUpperCase();
    if (!tok || !sym) return;
    if (!tokenToTickers.has(tok)) tokenToTickers.set(tok, new Set());
    tokenToTickers.get(tok).add(sym);
  }

  function seedCoreIndex() {
    for (const s of STATIC_CORE_TOKENS) {
      const sym = s.ticker.toUpperCase();
      tickerIndex.set(sym, s);
      registerTokenTicker(s.token, sym);
    }
  }
  seedCoreIndex();

  function buildHeaders(withAuth = false) {
    const cfg = getConfig?.() || {};
    const h = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-UserType': 'USER',
      'X-SourceID': 'WEB',
      'X-ClientLocalIP': '127.0.0.1',
      'X-ClientPublicIP': cfg.publicIp || '151.106.18.18',
      'X-MACAddress': '00:00:00:00:00:00',
      'X-PrivateKey': cfg.apiKey || '',
    };
    if (withAuth && jwtToken) h.Authorization = `Bearer ${jwtToken}`;
    return h;
  }

  function isConfigured() {
    const cfg = getConfig?.() || {};
    return Boolean(cfg.apiKey && cfg.clientCode && cfg.pin && cfg.totpSecret);
  }

  async function ensureSession(force = false) {
    if (!isConfigured()) return false;
    if (!force && jwtToken && feedToken && Date.now() - authAt < 10 * 3_600_000) {
      return true;
    }
    if (loginPromise) return loginPromise;

    loginPromise = (async () => {
      const cfg = getConfig();
      try {
        const res = await fetch(`${SMARTAPI_BASE}/rest/auth/angelbroking/user/v1/loginByPassword`, {
          method: 'POST',
          headers: buildHeaders(false),
          body: JSON.stringify({
            clientcode: cfg.clientCode,
            password: cfg.pin,
            totp: generateTotp(cfg.totpSecret),
          }),
          signal: AbortSignal.timeout(12_000),
        });
        const json = await res.json();
        if (!json?.status || !json?.data?.jwtToken) {
          lastError = json?.message || `HTTP ${res.status}`;
          return false;
        }
        jwtToken = json.data.jwtToken;
        refreshToken = json.data.refreshToken || '';
        feedToken = json.data.feedToken || '';
        authAt = Date.now();
        lastError = null;
        return true;
      } catch (err) {
        lastError = err?.message || 'Angel One login failed';
        return false;
      } finally {
        loginPromise = null;
      }
    })();
    return loginPromise;
  }

  async function apiPost(path, body, retryAuth = true) {
    const ok = await ensureSession(false);
    if (!ok) throw new Error(lastError || 'Angel One session unavailable');
    const res = await fetch(`${SMARTAPI_BASE}${path}`, {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(14_000),
    });
    const json = await res.json().catch(() => ({}));
    if ((res.status === 401 || /invalid token|token expired/i.test(json?.message || '')) && retryAuth) {
      const refreshed = await ensureSession(true);
      if (refreshed) return apiPost(path, body, false);
    }
    return { statusCode: res.status, json };
  }

  async function loadScripMaster(forceRefresh = false) {
    try {
      if (!forceRefresh) {
        const raw = await readFile(scripPath, 'utf8').catch(() => null);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed?.items) && Date.now() - (parsed.savedAt || 0) < 24 * 3_600_000) {
            scripCatalog = parsed.items;
            for (const item of scripCatalog) {
              if (!tickerIndex.has(item.ticker)) tickerIndex.set(item.ticker, item);
              registerTokenTicker(item.token, item.ticker);
            }
            seedCoreIndex();
            return;
          }
        }
      }
      const res = await fetch(SCRIP_MASTER_URL, { signal: AbortSignal.timeout(25_000) });
      if (!res.ok) return;
      const list = await res.json();
      if (!Array.isArray(list)) return;

      const compact = [];
      const seen = new Set(STATIC_CORE_TOKENS.map((s) => s.ticker));
      for (const x of list) {
        const ex = String(x.exch_seg || '').toUpperCase();
        if (ex !== 'NSE' && ex !== 'BSE') continue;
        const sym = String(x.symbol || '').trim();
        const isIdx = x.instrumenttype === 'AMXIDX' && ex === 'NSE';
        const isEq = ex === 'NSE' && sym.endsWith('-EQ');
        if (!isIdx && !isEq) continue;
        const cleanTicker = isIdx
          ? String(x.name || sym).trim().toUpperCase().replace(/\s+/g, '')
          : sym.slice(0, -3).trim().toUpperCase();
        if (!cleanTicker || seen.has(cleanTicker)) continue;
        seen.add(cleanTicker);
        compact.push({
          ticker: cleanTicker,
          exchange: ex,
          token: String(x.token),
          tradingSymbol: sym,
          description: isIdx ? `${sym} (NSE Index)` : `${x.name || cleanTicker} (NSE)`,
          type: isIdx ? 'index' : 'stock',
          digits: 2,
        });
      }
      scripCatalog = compact;
      for (const item of compact) {
        if (!tickerIndex.has(item.ticker)) tickerIndex.set(item.ticker, item);
        registerTokenTicker(item.token, item.ticker);
      }
      seedCoreIndex();
      await writeFile(scripPath, JSON.stringify({ savedAt: Date.now(), items: compact })).catch(() => {});
    } catch {}
  }

  function resolveInstrument(rawTicker) {
    const clean = String(rawTicker || 'BANKNIFTY')
      .trim()
      .toUpperCase()
      .replace(/^INDIA:/, '')
      .replace(/^NSE:/, '')
      .replace(/^BSE:/, '')
      .replace(/-EQ$/, '');
    const direct = tickerIndex.get(clean);
    if (direct) return direct;
    if (clean === 'NIFTY 50') return tickerIndex.get('NIFTY50');
    if (clean === 'BANK NIFTY' || clean === 'NIFTY BANK') return tickerIndex.get('BANKNIFTY');
    return null;
  }

  function sendWsSubscription(items) {
    if (!ws || ws.readyState !== WebSocket.OPEN || !items.length) return;
    const byExch = new Map();
    for (const it of items) {
      const exType = EXCHANGE_TO_TYPE[it.exchange] || 1;
      if (!byExch.has(exType)) byExch.set(exType, []);
      byExch.get(exType).push(it.token);
    }
    const tokenList = [...byExch.entries()].map(([exchangeType, tokens]) => ({ exchangeType, tokens }));
    try {
      ws.send(JSON.stringify({
        correlationID: 'nc_live',
        action: 1,
        params: { mode: 1, tokenList },
      }));
    } catch {}
  }

  function subscribeTicker(rawTicker) {
    const inst = resolveInstrument(rawTicker);
    if (!inst) return null;
    if (!subscribedByToken.has(inst.token)) {
      subscribedByToken.set(inst.token, inst);
      tokenToTickers.set(inst.token, inst.ticker);
      if (wsConnected) sendWsSubscription([inst]);
    }
    return inst;
  }

  async function startWebSocket() {
    if (!isConfigured()) return;
    const ok = await ensureSession(false);
    if (!ok || !jwtToken || !feedToken) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = setTimeout(() => { void startWebSocket(); }, 8_000);
      return;
    }
    const cfg = getConfig();
    if (ws) {
      try { ws.close(); } catch {}
      ws = null;
    }
    clearInterval(wsPingTimer);

    for (const s of STATIC_CORE_TOKENS) {
      if (!subscribedByToken.has(s.token)) subscribedByToken.set(s.token, s);
    }

    try {
      const sock = new WebSocket(SMARTAPI_WS, {
        headers: {
          Authorization: jwtToken,
          'x-api-key': cfg.apiKey,
          'x-client-code': cfg.clientCode,
          'x-feed-token': feedToken,
        },
      });
      sock.binaryType = 'arraybuffer';
      ws = sock;

      sock.onopen = () => {
        wsConnected = true;
        lastError = null;
        sendWsSubscription([...subscribedByToken.values()]);
        wsPingTimer = setInterval(() => {
          if (sock.readyState === WebSocket.OPEN) {
            try { sock.send('ping'); } catch {}
          }
        }, 25_000);
      };

      sock.onmessage = (ev) => {
        if (typeof ev.data === 'string') return;
        const buf = Buffer.from(ev.data);
        if (buf.length < 51) return;
        const token = buf.subarray(2, 27).toString('utf8').replace(/\0.*$/, '');
        const tickers = tokenToTickers.get(token);
        if (!tickers || tickers.size === 0) return;
        const ltp = Number((Number(buf.readBigInt64LE(43)) / 100).toFixed(2));
        if (!Number.isFinite(ltp) || ltp <= 0) return;
        const liveSession = isIndiaMarketOpen();
        const now = Date.now();
        for (const ticker of tickers) {
          const prev = prevCloseByTicker.get(ticker);
          const changePct = prev > 0 ? Number((((ltp - prev) / prev) * 100).toFixed(2)) : (quotes.get(ticker)?.changePct ?? null);
          const q = { symbol: ticker, price: ltp, changePct, time: now, source: 'angelone' };
          quotes.set(ticker, q);
          if (liveSession) onTick?.(q);
        }
      };

      sock.onerror = () => {
        wsConnected = false;
      };

      sock.onclose = () => {
        wsConnected = false;
        clearInterval(wsPingTimer);
        clearTimeout(wsReconnectTimer);
        wsReconnectTimer = setTimeout(() => { void startWebSocket(); }, 5_000);
      };
    } catch (err) {
      wsConnected = false;
      lastError = err?.message || 'Angel One WebSocket error';
    }
  }

  async function refreshQuotes(reqSyms = []) {
    if (!isConfigured()) return [];
    const tokensByExch = new Map();
    const list = [...new Set([...STATIC_CORE_TOKENS.map((s) => s.ticker), ...reqSyms.map((s) => String(s || '').toUpperCase())])];
    for (const sym of list) {
      const inst = subscribeTicker(sym);
      if (!inst) continue;
      if (!tokensByExch.has(inst.exchange)) tokensByExch.set(inst.exchange, []);
      const arr = tokensByExch.get(inst.exchange);
      if (!arr.includes(inst.token) && arr.length < 45) arr.push(inst.token);
    }
    if (!tokensByExch.size) return [...quotes.values()];

    const exchangeTokens = Object.fromEntries(tokensByExch.entries());
    try {
      const { json } = await apiPost('/rest/secure/angelbroking/market/v1/quote/', {
        mode: 'FULL',
        exchangeTokens,
      });
      const liveSession = isIndiaMarketOpen();
      const now = Date.now();
      for (const row of json?.data?.fetched || []) {
        const tickers = tokenToTickers.get(String(row.symbolToken));
        const price = Number(row.ltp);
        const prevClose = Number(row.close);
        if (!tickers || tickers.size === 0 || !Number.isFinite(price)) continue;
        for (const ticker of tickers) {
          if (Number.isFinite(prevClose) && prevClose > 0) prevCloseByTicker.set(ticker, prevClose);
          const rawPct = Number(row.percentChange);
          let changePct = Number.isFinite(rawPct) && rawPct !== 0
            ? rawPct
            : prevClose > 0 && Math.abs(price - prevClose) > 1e-4
              ? Number((((price - prevClose) / prevClose) * 100).toFixed(2))
              : null;
          if (changePct == null) {
            const cachedPrev = prevCloseByTicker.get(ticker);
            if (cachedPrev > 0 && Math.abs(price - cachedPrev) > 1e-4) {
              changePct = Number((((price - cachedPrev) / cachedPrev) * 100).toFixed(2));
            }
          }
          const q = { symbol: ticker, price: Number(price.toFixed(2)), changePct, time: now, source: 'angelone' };
          quotes.set(ticker, q);
          if (liveSession) onTick?.(q);
        }
      }
      // Backfill previous trading day close when AngelOne returns flat/missing percentChange
      const missingPct = list.filter((t) => {
        const cur = quotes.get(t);
        return cur && cur.changePct == null;
      });
      if (missingPct.length) {
        await Promise.allSettled(
          missingPct.slice(0, 12).map(async (ticker) => {
            try {
              const daily = await getBars(ticker, 'D', { limit: 4 });
              if (Array.isArray(daily) && daily.length >= 2) {
                const prevBar = daily[daily.length - 2];
                const cur = quotes.get(ticker);
                const p = cur?.price || daily[daily.length - 1].close;
                if (prevBar?.close > 0 && Number.isFinite(p)) {
                  prevCloseByTicker.set(ticker, prevBar.close);
                  quotes.set(ticker, {
                    symbol: ticker,
                    price: Number(p.toFixed(2)),
                    changePct: Number((((p - prevBar.close) / prevBar.close) * 100).toFixed(2)),
                    time: cur?.time || now,
                    source: 'angelone',
                  });
                }
              }
            } catch {}
          })
        );
      }
    } catch (err) {
      lastError = err?.message || 'Angel One quote fetch error';
    }
    return [...quotes.values()];
  }

  async function getBars(rawSym, tf = '15', { from = null, to = null, limit = 1200 } = {}) {
    if (!isConfigured()) return null;
    const mapped = mapInterval(tf);
    if (!mapped) return null;
    const inst = subscribeTicker(rawSym);
    if (!inst) return null;

    const endMs = to != null && Number.isFinite(Number(to)) ? Number(to) : Date.now();
    const startMs = from != null && Number.isFinite(Number(from))
      ? Number(from)
      : endMs - mapped.lookbackDays * 86_400_000;

    const cacheKey = `${inst.exchange}:${inst.token}:${mapped.interval}:${Math.floor(startMs / 300_000)}:${Math.floor(endMs / 10_000)}`;
    const hit = candleCache.get(cacheKey);
    const maxAge = mapped.interval === 'ONE_MINUTE' ? 3_500 : 12_000;
    let rawBars;
    if (hit && Date.now() - hit.at < maxAge) {
      rawBars = hit.bars;
    } else {
      const { json } = await apiPost('/rest/secure/angelbroking/historical/v1/getCandleData', {
        exchange: inst.exchange,
        symboltoken: inst.token,
        interval: mapped.interval,
        fromdate: formatIstDateTime(startMs),
        todate: formatIstDateTime(endMs),
      });
      if (!json?.status || !Array.isArray(json.data)) {
        if (json?.message) lastError = json.message;
        return null;
      }
      rawBars = [];
      for (const row of json.data) {
        const ms = Date.parse(row[0]);
        const open = Number(row[1]);
        const high = Number(row[2]);
        const low = Number(row[3]);
        const close = Number(row[4]);
        const volume = Number(row[5] || 0);
        if (!Number.isFinite(ms) || ![open, high, low, close].every(Number.isFinite)) continue;
        rawBars.push({
          time: ms,
          open: Number(open.toFixed(2)),
          high: Number(high.toFixed(2)),
          low: Number(low.toFixed(2)),
          close: Number(close.toFixed(2)),
          volume: Number.isFinite(volume) ? volume : 0,
        });
      }
      candleCache.set(cacheKey, { at: Date.now(), bars: rawBars });
      if (candleCache.size > 150) candleCache.delete(candleCache.keys().next().value);
    }

    let out = rawBars;
    const tfStr = String(tf || '15').trim();
    const isIntraday = !(tfStr === 'D' || tfStr === '1D' || tfStr === 'W' || tfStr === '1W' || tfStr === 'M' || tfStr === '1M' || /^\d+[WM]$/i.test(tfStr))
      && (!/^\d+$/.test(tfStr) || parseInt(tfStr, 10) < 1440);
    if (tfStr === 'W' || tfStr === '1W' || tfStr === 'M' || tfStr === '1M' || /^\d+M$/.test(tfStr)) {
      out = resampleWeeksOrMonths(out, tfStr);
    } else if (/^\d+$/.test(tfStr)) {
      const targetMs = parseInt(tfStr, 10) * 60_000;
      if (targetMs > mapped.baseMs) out = resampleBars(out, targetMs);
    }
    if (isIntraday && out.length > 1) {
      const IST_MS = 19_800_000;
      const CLOSE_OFFSET_MS = (15 * 60 + 30) * 60_000;
      const folded = [];
      for (const bar of out) {
        const istDay = Math.floor((bar.time + IST_MS) / 86_400_000);
        const dayStartUtc = istDay * 86_400_000 - IST_MS;
        const prev = folded[folded.length - 1];
        if (prev && bar.time >= dayStartUtc + CLOSE_OFFSET_MS) {
          const prevDay = Math.floor((prev.time + IST_MS) / 86_400_000);
          if (prevDay === istDay) {
            folded[folded.length - 1] = {
              ...prev,
              high: Math.max(prev.high, bar.high),
              low: Math.min(prev.low, bar.low),
              close: bar.close,
              volume: (prev.volume || 0) + (bar.volume || 0),
            };
            continue;
          }
        }
        folded.push(bar);
      }
      out = folded;
    }

    return out
      .filter((b) => {
        if (from != null && Number.isFinite(Number(from)) && b.time < Number(from)) return false;
        if (to != null && Number.isFinite(Number(to)) && b.time > Number(to)) return false;
        return true;
      })
      .slice(-Math.min(5000, Math.max(1, Number(limit) || 1200)));
  }

  function listSymbols() {
    const core = STATIC_CORE_TOKENS.filter((s) => s.ticker !== 'NIFTY');
    const extra = scripCatalog.filter((s) => s.type === 'index' || s.type === 'stock').slice(0, 350);
    const out = [];
    const seen = new Set();
    for (const s of [...core, ...extra]) {
      if (seen.has(s.ticker)) continue;
      seen.add(s.ticker);
      out.push({
        ticker: s.ticker,
        description: s.description,
        type: s.type,
        digits: s.digits,
        live: true,
      });
    }
    return out;
  }

  function init() {
    if (!isConfigured()) return;
    void loadScripMaster(false);
    void startWebSocket().then(() => refreshQuotes());
  }

  init();

  return {
    isConfigured,
    isConnected: () => wsConnected || Boolean(jwtToken),
    reconnect: async () => {
      jwtToken = '';
      authAt = 0;
      await loadScripMaster(false);
      await startWebSocket();
      return refreshQuotes();
    },
    getStatus: () => {
      const cfg = getConfig?.() || {};
      const code = String(cfg.clientCode || '');
      return {
        configured: isConfigured(),
        connected: wsConnected || Boolean(jwtToken),
        wsStreaming: wsConnected,
        clientCodeMasked: code.length > 4 ? `${code.slice(0, 3)}***${code.slice(-2)}` : '',
        scripCount: tickerIndex.size,
        quoteCount: quotes.size,
        lastError,
      };
    },
    listSymbols,
    getBars,
    refreshQuotes,
    getQuotesCached: () => [...quotes.values()],
  };
}
