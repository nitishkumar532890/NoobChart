import { computeSessionBarBucket, getSessionAnchorUtcMs, resolveSymbolSession, isContiguousSessionBar, alignContiguousBars, computeCurrentMarketStatus } from './chart/market-sessions.js';
import { repairCtraderMonthlyGaps } from './chart/ctrader-canonical.js';

// Multi-broker cTrader Open API v2 JSON WebSocket bridge (Pepperstone, IC Markets, BlackBull, etc.)
// Supports multiple trading accounts across one or more OAuth tokens, live spot streaming, and historical trendbars.

const CORE_PRIORITY = [
  'XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'GBPJPY', 'AUDUSD', 'USDCAD', 'USDCHF', 'NZDUSD',
  'NAS100', 'USTEC', 'US500', 'US30', 'GER40', 'DE40', 'UK100', 'BTCUSD', 'ETHUSD', 'XAGUSD', 'XTIUSD', 'XBRUSD',
  'EURJPY', 'AUDJPY', 'EURGBP', 'EURAUD', 'CADJPY', 'CHFJPY',
];

const TF_TO_PERIOD = {
  '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '10': 6, '15': 7, '30': 8,
  '60': 9, '240': 10, '720': 11,
  D: 12, '1D': 12, W: 13, '1W': 13, M: 14, '1M': 14,
};

const PERIOD_MS = {
  1: 60_000, 2: 120_000, 3: 180_000, 4: 240_000, 5: 300_000,
  6: 600_000, 7: 900_000, 8: 1_800_000, 9: 3_600_000,
  10: 14_400_000, 11: 43_200_000, 12: 86_400_000, 13: 604_800_000, 14: 2_592_000_000,
};

const PERIOD_MAX_CHUNK_MS = {
  1: 6 * 86_400_000,
  2: 9 * 86_400_000,
  3: 12 * 86_400_000,
  4: 18 * 86_400_000,
  5: 22 * 86_400_000,
  6: 35 * 86_400_000,
  7: 45 * 86_400_000,
  8: 90 * 86_400_000,
  9: 180 * 86_400_000,
  10: 900 * 86_400_000,
  11: 1800 * 86_400_000,
  12: 1825 * 86_400_000,
  13: 3650 * 86_400_000,
  14: 3650 * 86_400_000,
};

const MAX_SPOT_SUBSCRIPTIONS = 80;
const MAX_TICKS_PER_SYMBOL = 12_000;
const BAR_CACHE_MAX = Math.max(80, Number(process.env.NC_BAR_CACHE_MAX || 400));
const TICK_CACHE_MAX = Math.max(40, Number(process.env.NC_TICK_CACHE_MAX || 120));
const CUSTOM_CACHE_MAX = Math.max(60, Number(process.env.NC_CUSTOM_CACHE_MAX || 200));
const MAX_CACHED_BARS = Math.max(30_000, Number(process.env.NC_MAX_CACHED_BARS || 140_000));
const READONLY_OAUTH = process.env.NOOBCHART_READONLY_OAUTH === '1';

function putBoundedCache(map, key, val, maxEntries, maxTotalBars = MAX_CACHED_BARS, maxAgeMs = 20 * 60_000) {
  const now = Date.now();
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  for (const [k, v] of map) {
    if (map.size <= 1) break;
    if (!v || now - (v.at || 0) > maxAgeMs) map.delete(k);
  }
  while (map.size > maxEntries) {
    map.delete(map.keys().next().value);
  }
  let totalBars = 0;
  for (const v of map.values()) {
    totalBars += (v?.bars?.length || v?.ticks?.length || 0);
  }
  while (totalBars > maxTotalBars && map.size > 1) {
    const oldestKey = map.keys().next().value;
    const oldestVal = map.get(oldestKey);
    totalBars -= (oldestVal?.bars?.length || oldestVal?.ticks?.length || 0);
    map.delete(oldestKey);
  }
}

export function normalizeCtraderBrokerKey(rawTitle) {
  const s = String(rawTitle || '').trim().toLowerCase();
  if (!s || s.includes('pepperstone')) return 'pepperstone';
  if (s.includes('ic market') || s.includes('icmarket') || s.includes('raw trading')) return 'icmarkets';
  if (s.includes('blackbull') || s.includes('black bull')) return 'blackbull';
  if (s.includes('vantage')) return 'vantage';
  if (s.includes('ftmo')) return 'ftmo';
  return s.replace(/[^a-z0-9]/g, '') || 'pepperstone';
}

function inferAssetType(name, desc = '') {
  const s = `${name} ${desc}`.toUpperCase();
  if (/BTC|ETH|SOL|XRP|LTC|ADA|DOT|DOGE|COIN|CRYPTO/.test(s)) return 'crypto';
  if (/XAU|XAG|XPT|XPD|WTI|BRENT|XTI|XBR|OIL|GAS|GOLD|SILVER|COPPER|CRUDE/.test(s)) return 'commodity';
  if (/US500|US30|NAS100|USTEC|GER40|DE40|UK100|JP225|AUS200|FRA40|EU50|HK50|CN50|SPX|NDX|INDEX/.test(s)) return 'index';
  if (/^[A-Z]{6}$/.test(String(name || '').toUpperCase())) return 'forex';
  if (/\.(US|UK|DE|AU|HK)|CFD|EQUITY|CORP|INC/.test(s)) return 'stock';
  return 'forex';
}

function inferDigits(name, fallback = 5) {
  if (Number.isFinite(Number(fallback))) return Number(fallback);
  const k = String(name || '').toUpperCase();
  if (/JPY/.test(k)) return 3;
  if (/XAU|XAG|XTI|XBR|BTC|ETH|US500|US30|NAS100|USTEC|GER40|DE40|UK100|JP225|AUS200/.test(k)) return 2;
  return 5;
}

function aggregateTicks(ticks, intervalMs, sym = null) {
  if (!ticks?.length) return [];
  const out = [];
  let cur = null;
  const symName = sym?.symbolName || '';
  const symType = sym?.type || '';
  for (const t of ticks) {
    const bucket = Math.floor(t.time / intervalMs) * intervalMs;
    if (!cur || cur.time !== bucket) {
      if (cur) out.push(cur);
      const open = cur && isContiguousSessionBar(cur.time, bucket, intervalMs, symName, symType)
        ? cur.close
        : t.price;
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

function resampleBarsToPeriod(bars, targetMs, sym = null) {
  if (!bars?.length || !targetMs) return bars || [];
  const out = [];
  let cur = null;
  const symName = sym?.symbolName || '';
  const symType = sym?.type || '';
  const alignDailySession = targetMs < 86_400_000 && 86_400_000 % targetMs !== 0;
  for (const b of bars) {
    let bucket;
    if (symName) {
      bucket = computeSessionBarBucket(b.time, targetMs, symName, symType);
    } else if (alignDailySession) {
      const dayStart = Math.floor(b.time / 86_400_000) * 86_400_000;
      bucket = dayStart + Math.floor((b.time - dayStart) / targetMs) * targetMs;
    } else {
      bucket = Math.floor(b.time / targetMs) * targetMs;
    }
    if (!cur || cur.time !== bucket) {
      if (cur) out.push(cur);
      cur = { time: bucket, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 };
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume ?? 0;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function resampleBarsToCalendarMonths(bars, monthCount, sym = null) {
  if (!bars?.length) return [];
  const out = [];
  let cur = null;
  const approxMs = Math.max(1, monthCount) * 30 * 86_400_000;
  const symName = sym?.symbolName || '';
  const symType = sym?.type || 'fx_1700';
  for (const b of bars) {
    const key = symName
      ? computeSessionBarBucket(b.time, approxMs, symName, symType)
      : (() => {
          const d = new Date(b.time);
          const mBucket = Math.floor(d.getUTCMonth() / monthCount) * monthCount;
          return Date.UTC(d.getUTCFullYear(), mBucket, 1);
        })();
    if (!cur || cur.time !== key) {
      if (cur) out.push(cur);
      cur = { time: key, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 };
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume ?? 0;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function createTokenConnection({ tokenEntry, clientId, clientSecret, saveTokenPatch, onAccountsReady, onDisconnect, onSpot }) {
  let ws = null;
  let connecting = false;
  let connected = false;
  let reconnectTimer = 0;
  let heartbeatTimer = 0;
  let backoffMs = 1500;
  let msgSeq = 1;
  let lastError = '';
  let lastInboundAt = Date.now();

  const pending = new Map();
  const urgentQueue = [];
  const bgQueue = [];
  const recentHistStarts = [];
  let inFlight = 0;
  let draining = false;
  let lastHistAt = 0;
  let lastBgAt = 0;
  let rateLimitedUntil = 0;
  let rateLimitStrikes = 0;
  const MAX_INFLIGHT_RPCS = 3;

  let connApi = null;

  function forceReconnect(reason = 'cTrader connection stale') {
    connected = false;
    onDisconnect?.(connApi);
    clearInterval(heartbeatTimer);
    heartbeatTimer = 0;
    clearPending(reason);
    try { ws?.close(); } catch {}
    ws = null;
    scheduleReconnect();
  }

  function clearPending(errMsg) {
    while (urgentQueue.length) {
      const q = urgentQueue.shift();
      q?.reject?.(new Error(errMsg));
    }
    while (bgQueue.length) {
      const q = bgQueue.shift();
      q?.reject?.(new Error(errMsg));
    }
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(errMsg));
      pending.delete(id);
    }
  }

  function rawSend(payloadType, payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('cTrader WebSocket not open'));
    }
    const clientMsgId = `nc_${msgSeq++}`;
    const timeoutMs = (payloadType === 2137 || payloadType === 2145) ? 8_000 : 6_500;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(clientMsgId);
        reject(new Error(`cTrader RPC timeout (${payloadType})`));
        if (payloadType === 2114 || payloadType === 2100 || (payloadType === 2137 && Date.now() - lastInboundAt > 8_000)) {
          forceReconnect(`cTrader RPC timeout (${payloadType})`);
        }
      }, timeoutMs);
      pending.set(clientMsgId, { resolve, reject, timer });
      ws.send(JSON.stringify({ clientMsgId, payloadType, payload }));
    });
  }

  function pacedSend(payloadType, payload, priority = 'urgent') {
    return new Promise((resolve, reject) => {
      const target = priority === 'bg' ? bgQueue : urgentQueue;
      target.push({ payloadType, payload, priority, resolve, reject });
      void drainRpcQueue();
    });
  }

  async function drainRpcQueue() {
    if (draining) return;
    draining = true;
    const isHistPayload = (pt) => pt === 2137 || pt === 2145;
    const pruneHistWindow = (nowMs) => {
      while (recentHistStarts.length && nowMs - recentHistStarts[0] >= 1060) {
        recentHistStarts.shift();
      }
    };
    try {
      while ((urgentQueue.length > 0 || bgQueue.length > 0) && inFlight < MAX_INFLIGHT_RPCS) {
        pruneHistWindow(Date.now());
        if (urgentQueue.length === 0) {
          if (inFlight >= 1) break;
          if (recentHistStarts.length >= 2) break;
          if (Date.now() < rateLimitedUntil) {
            while (bgQueue.length) bgQueue.shift()?.reject?.(new Error('cTrader rate-limit cooldown'));
            break;
          }
        }
        const job = urgentQueue.length > 0 ? urgentQueue.shift() : bgQueue.shift();
        if (!job) break;
        if (isHistPayload(job.payloadType)) {
          const coolLeft = rateLimitedUntil - Date.now();
          if (coolLeft > 0) {
            if (job.priority === 'bg' || coolLeft > 11_000) {
              job.reject(new Error('cTrader rate-limit cooldown'));
              continue;
            }
            await new Promise((r) => setTimeout(r, coolLeft + 100));
          }
          // Spotware allows ~5 hist requests/sec: allow 4 rapid urgent bursts per 1060ms rolling window with zero false strikes.
          pruneHistWindow(Date.now());
          const cap = job.priority === 'bg' ? 2 : 4;
          if (recentHistStarts.length >= cap) {
            const waitWindowMs = recentHistStarts[recentHistStarts.length - cap] + 1060 - Date.now();
            if (waitWindowMs > 0) await new Promise((r) => setTimeout(r, waitWindowMs));
            pruneHistWindow(Date.now());
          }
          const minGap = job.priority === 'bg' ? 480 : 25;
          const refAt = job.priority === 'bg' ? Math.max(lastHistAt, lastBgAt) : lastHistAt;
          const elapsed = Date.now() - refAt;
          if (elapsed < minGap) await new Promise((r) => setTimeout(r, minGap - elapsed));
          lastHistAt = Date.now();
          recentHistStarts.push(lastHistAt);
          if (job.priority === 'bg') lastBgAt = lastHistAt;
        }
        if (!ws || ws.readyState !== WebSocket.OPEN) {
          job.reject(new Error('cTrader WebSocket not open'));
          continue;
        }
        inFlight++;
        rawSend(job.payloadType, job.payload)
          .then((res) => {
            if (isHistPayload(job.payloadType) && Date.now() >= rateLimitedUntil) {
              rateLimitStrikes = 0;
            }
            job.resolve(res);
          })
          .catch(async (err) => {
            const msg = String(err?.message || '');
            if (msg.includes('BLOCKED_PAYLOAD_TYPE') || msg.includes('rate limit')) {
              rateLimitStrikes = Math.min(5, rateLimitStrikes + 1);
              const cooldownMs = Math.min(10_000, 2_200 * rateLimitStrikes);
              rateLimitedUntil = Math.max(rateLimitedUntil, Date.now() + cooldownMs);
              while (bgQueue.length) bgQueue.shift()?.reject?.(new Error('cTrader rate-limit cooldown'));
              if (job.priority !== 'bg' && cooldownMs <= 9_000) {
                await new Promise((r) => setTimeout(r, cooldownMs + 150));
                lastHistAt = Date.now();
                recentHistStarts.push(lastHistAt);
                try {
                  job.resolve(await rawSend(job.payloadType, job.payload));
                  return;
                } catch (err2) {
                  job.reject(err2);
                  return;
                }
              }
            }
            job.reject(err);
          })
          .finally(() => {
            inFlight = Math.max(0, inFlight - 1);
            void drainRpcQueue();
          });
      }
    } finally {
      draining = false;
      if ((urgentQueue.length > 0 || (bgQueue.length > 0 && inFlight === 0 && Date.now() >= rateLimitedUntil)) && inFlight < MAX_INFLIGHT_RPCS) {
        if (urgentQueue.length === 0 && recentHistStarts.length >= 2) {
          setTimeout(() => void drainRpcQueue(), 300);
        } else {
          queueMicrotask(() => void drainRpcQueue());
        }
      }
    }
  }

  async function refreshOAuthToken() {
    if (READONLY_OAUTH) {
      const syncUrl = (process.env.NOOBCHART_TOKEN_SYNC_URL || '').replace(/\/+$/, '');
      const syncTok = process.env.NOOBCHART_MT5_TOKEN || '';
      if (!syncUrl || !syncTok) return false;
      try {
        const res = await fetch(`${syncUrl}/api/internal/ctrader-tokens`, {
          headers: { 'x-mt5-token': syncTok },
          signal: AbortSignal.timeout(8_000),
        });
        if (!res.ok) return false;
        const json = await res.json();
        const src = tokenEntry.key === 'primary' ? json?.primary : json?.extraTokens?.[tokenEntry.key];
        if (!src?.accessToken || src.accessToken === tokenEntry.accessToken) return false;
        tokenEntry.accessToken = src.accessToken;
        if (src.refreshToken) tokenEntry.refreshToken = src.refreshToken;
        if (src.expiresAt) tokenEntry.expiresAt = src.expiresAt;
        await saveTokenPatch({
          accessToken: tokenEntry.accessToken,
          refreshToken: tokenEntry.refreshToken,
          expiresAt: tokenEntry.expiresAt,
        });
        return true;
      } catch {
        return false;
      }
    }
    if (!tokenEntry.refreshToken || !clientId || !clientSecret) return false;
    try {
      const qs = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokenEntry.refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      });
      const res = await fetch(`https://openapi.ctrader.com/apps/token?${qs.toString()}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return false;
      const json = await res.json();
      if (!json.accessToken) return false;
      tokenEntry.accessToken = json.accessToken;
      tokenEntry.refreshToken = json.refreshToken || tokenEntry.refreshToken;
      tokenEntry.expiresAt = json.expiresIn ? Date.now() + Number(json.expiresIn) * 1000 : tokenEntry.expiresAt;
      await saveTokenPatch({
        accessToken: tokenEntry.accessToken,
        refreshToken: tokenEntry.refreshToken,
        expiresAt: tokenEntry.expiresAt,
      });
      return true;
    } catch {
      return false;
    }
  }

  async function connect() {
    if (connecting || connected || !tokenEntry.accessToken || !clientId || !clientSecret) return;
    connecting = true;
    lastError = '';
    const wsUrl = tokenEntry.env === 'live' ? 'wss://live.ctraderapi.com:5036' : 'wss://demo.ctraderapi.com:5036';

    try {
      if (tokenEntry.expiresAt && Date.now() > Number(tokenEntry.expiresAt) - 3_600_000) {
        await refreshOAuthToken();
      }
      const socket = new WebSocket(wsUrl);
      ws = socket;

      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('cTrader WS connect timeout')), 12_000);
        socket.onopen = () => { clearTimeout(timer); resolve(); };
        socket.onerror = () => { clearTimeout(timer); reject(new Error('cTrader WS error')); };
      });

      socket.onmessage = async (ev) => {
        lastInboundAt = Date.now();
        try {
          const text = typeof ev.data === 'string' ? ev.data : await ev.data.text();
          const msg = JSON.parse(text);
          const pt = msg.payloadType;
          if (pt === 51) return;
          if (pt === 2131) {
            onSpot(msg.payload || {});
            return;
          }
          if (msg.clientMsgId && pending.has(msg.clientMsgId)) {
            const p = pending.get(msg.clientMsgId);
            clearTimeout(p.timer);
            pending.delete(msg.clientMsgId);
            if (pt === 2142 || pt === 50) {
              const code = msg.payload?.errorCode || 'ERROR';
              const desc = msg.payload?.description || code;
              p.reject(new Error(`${code}: ${desc}`));
            } else {
              p.resolve(msg.payload || {});
            }
          }
        } catch {}
      };

      socket.onclose = () => {
        if (ws !== socket) return;
        connected = false;
        onDisconnect?.(connApi);
        clearInterval(heartbeatTimer);
        heartbeatTimer = 0;
        clearPending('cTrader connection closed');
        scheduleReconnect();
      };

      lastInboundAt = Date.now();
      heartbeatTimer = setInterval(() => {
        if (Date.now() - lastInboundAt > 50_000) {
          forceReconnect('cTrader heartbeat watchdog expired');
          return;
        }
        if (ws && ws.readyState === WebSocket.OPEN) {
          try { ws.send(JSON.stringify({ payloadType: 51 })); } catch { forceReconnect('cTrader heartbeat send failed'); }
        }
      }, 15_000);
      heartbeatTimer.unref?.();

      await rawSend(2100, { clientId, clientSecret });

      let accRes;
      try {
        accRes = await rawSend(2149, { accessToken: tokenEntry.accessToken });
      } catch (err) {
        if (String(err?.message).includes('ACCESS_TOKEN') && (await refreshOAuthToken())) {
          accRes = await rawSend(2149, { accessToken: tokenEntry.accessToken });
        } else {
          throw err;
        }
      }

      const rawAccounts = Array.isArray(accRes.ctidTraderAccount) ? accRes.ctidTraderAccount : [];
      const matchingAccounts = rawAccounts.filter((a) => Boolean(a.isLive) === (tokenEntry.env === 'live'));
      const activeAccounts = matchingAccounts.length ? matchingAccounts : rawAccounts;

      const authorized = [];
      for (const acc of activeAccounts) {
        try {
          await rawSend(2102, {
            ctidTraderAccountId: acc.ctidTraderAccountId,
            accessToken: tokenEntry.accessToken,
          });
          authorized.push(acc);
        } catch {}
      }

      connected = true;
      backoffMs = 1500;
      await onAccountsReady(authorized, { rawSend, pacedSend }, connApi);
    } catch (err) {
      lastError = err?.message || 'cTrader connect failed';
      try { ws?.close(); } catch {}
      ws = null;
      connected = false;
      onDisconnect?.(connApi);
      scheduleReconnect();
    } finally {
      connecting = false;
    }
  }

  function scheduleReconnect() {
    if (reconnectTimer || !tokenEntry.accessToken) return;
    const wait = backoffMs;
    backoffMs = Math.min(30_000, backoffMs * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = 0;
      void connect();
    }, wait);
    reconnectTimer.unref?.();
  }

  connApi = {
    connect,
    reconnect: async () => {
      try { ws?.close(); } catch {}
      ws = null;
      connected = false;
      onDisconnect?.(connApi);
      backoffMs = 1500;
      await connect();
    },
    isConnected: () => connected && Date.now() - lastInboundAt <= 55_000,
    getLastError: () => lastError,
    refreshOAuthToken,
    isRateLimited: () => Date.now() < rateLimitedUntil,
    ensureFresh: async () => {
      if (!connected || Date.now() - lastInboundAt > 50_000) {
        if (!connecting) forceReconnect('cTrader stale check');
      }
    },
  };
  return connApi;
}

export function createCTraderClient({ getConfig, saveConfig, onTick }) {
  const brokers = new Map(); // brokerKey -> BrokerState
  const accountToBroker = new Map(); // ctidTraderAccountId -> brokerKey
  const connections = [];
  const barCache = new Map();
  const genesisCache = new Map(); // broker:symbolId:period -> { at, genesisMs }
  const GENESIS_TTL_MS = 24 * 60 * 60_000;
  const inflightBarFetches = new Map();
  const subTailCache = new Map(); // broker:symbolId:subPeriod -> { at, fromTs, bars }
  const inflightSubFetches = new Map();
  const SUB_TAIL_TTL_MS = { 1: 12_000, 9: 45_000, 12: 300_000 };
  const tickHistoryCache = new Map();
  const inflightTickFetches = new Map();
  const customBarCache = new Map();
  const inflightCustomFetches = new Map();
  const dailyCloseCache = new Map(); // broker:symbolName -> { at, prevClose, lastClose, time }
  const DAILY_REF_TTL_MS = 15 * 60_000;

  function getOrCreateBroker(brokerKey, brokerTitle = brokerKey) {
    let b = brokers.get(brokerKey);
    if (!b) {
      b = {
        brokerKey,
        brokerTitleShort: brokerTitle,
        accountId: null,
        traderLogin: null,
        isLive: false,
        connected: false,
        symbolsById: new Map(),
        symbolsByName: new Map(),
        sortedSymbols: [],
        subscribedIds: new Set(),
        quotes: new Map(),
        tickBuffers: new Map(),
        lastTickAt: 0,
        rpc: null,
      };
      brokers.set(brokerKey, b);
    }
    return b;
  }

  function handleSpotEvent(p) {
    const accId = Number(p.ctidTraderAccountId);
    const brokerKey = accountToBroker.get(accId);
    if (!brokerKey) return;
    const b = brokers.get(brokerKey);
    if (!b) return;
    const sym = b.symbolsById.get(Number(p.symbolId));
    if (!sym) return;

    const digits = inferDigits(sym.symbolName, sym.digits);
    const prev = b.quotes.get(sym.symbolName);
    const bid = Number.isFinite(Number(p.bid)) ? Number((Number(p.bid) / 100_000).toFixed(digits)) : prev?.bid ?? null;
    const ask = Number.isFinite(Number(p.ask)) ? Number((Number(p.ask) / 100_000).toFixed(digits)) : prev?.ask ?? null;
    const sessionClose = Number.isFinite(Number(p.sessionClose))
      ? Number((Number(p.sessionClose) / 100_000).toFixed(digits))
      : prev?.sessionClose ?? null;
    const price = bid ?? ask;
    if (!Number.isFinite(price)) return;

    const rawTime = Number(p.timestamp) || Date.now();
    const time = Math.max(prev?.time || 0, rawTime);
    const refEntry = dailyCloseCache.get(`${b.brokerKey}:${sym.symbolName}`);
    const refClose = (sessionClose && sessionClose > 0 && Math.abs(price - sessionClose) > 1e-8)
      ? sessionClose
      : (refEntry?.prevClose || sessionClose || prev?.sessionClose || null);
    const changePct = refClose && refClose > 0
      ? Number((((price - refClose) / refClose) * 100).toFixed(4))
      : prev?.changePct ?? null;
    b.lastTickAt = Date.now();

    const quote = {
      symbol: sym.symbolName,
      broker: b.brokerKey,
      symbolId: sym.symbolId,
      bid,
      ask,
      price,
      sessionClose,
      changePct,
      digits,
      time,
    };
    b.quotes.set(sym.symbolName, quote);

    let buf = b.tickBuffers.get(sym.symbolName);
    if (!buf) {
      buf = [];
      b.tickBuffers.set(sym.symbolName, buf);
    }
    buf.push({ time, price });
    if (buf.length > MAX_TICKS_PER_SYMBOL) buf.splice(0, buf.length - MAX_TICKS_PER_SYMBOL);

    onTick?.({
      broker: b.brokerKey,
      symbol: sym.symbolName,
      time,
      price,
      bid,
      ask,
      changePct,
      digits,
    });
  }

  async function hydrateAccountSymbols(b, rpc) {
    const res = await rpc.rawSend(2114, { ctidTraderAccountId: b.accountId });
    const rawList = Array.isArray(res.symbol) ? res.symbol : [];
    const priorityRank = new Map(CORE_PRIORITY.map((n, idx) => [n, idx]));

    b.symbolsById.clear();
    b.symbolsByName.clear();
    const list = [];

    for (const s of rawList) {
      if (s.enabled === false) continue;
      const name = String(s.symbolName || '').trim();
      if (!name) continue;
      const item = {
        symbolId: Number(s.symbolId),
        symbolName: name,
        description: s.description || name,
        symbolCategoryId: s.symbolCategoryId,
        type: inferAssetType(name, s.description),
        digits: inferDigits(name, s.digits),
        detailsLoaded: false,
      };
      b.symbolsById.set(item.symbolId, item);
      b.symbolsByName.set(name.toUpperCase(), item);
      list.push(item);
    }

    list.sort((a, bItem) => {
      const ra = priorityRank.get(a.symbolName.toUpperCase());
      const rb = priorityRank.get(bItem.symbolName.toUpperCase());
      if (ra != null && rb != null) return ra - rb;
      if (ra != null) return -1;
      if (rb != null) return 1;
      return a.symbolName.localeCompare(bItem.symbolName);
    });
    b.sortedSymbols = list;

    const coreIds = CORE_PRIORITY
      .map((n) => b.symbolsByName.get(n)?.symbolId)
      .filter((id) => id != null);
    await subscribeBrokerSpots(b, coreIds);
    setTimeout(() => void hydrateBrokerSymbolDetails(b, coreIds), 1_200);
    if (b.brokerKey === 'pepperstone') {
      setTimeout(() => {
        void (async () => {
          if (b.conn?.isRateLimited?.() || !b.connected) return;
          const xau = b.symbolsByName.get('XAUUSD');
          if (!xau) return;
          for (const p of [7, 1]) {
            if (b.conn?.isRateLimited?.() || !b.connected) break;
            try {
              await fetchTrendbarWindow(b, xau, p, { limit: 400, priority: 'bg' });
            } catch {}
            await new Promise((r) => setTimeout(r, 900));
          }
        })();
      }, 6_500);
    }
  }

  async function hydrateBrokerSymbolDetails(b, symbolIds) {
    if (!b.rpc || !b.connected) return;
    const missing = symbolIds.filter((id) => {
      const s = b.symbolsById.get(Number(id));
      return s && !s.detailsLoaded;
    });
    if (!missing.length) return;
    try {
      const res = await b.rpc.pacedSend(2116, { ctidTraderAccountId: b.accountId, symbolId: missing.slice(0, 50) }, 'bg');
      for (const det of res.symbol || []) {
        const s = b.symbolsById.get(Number(det.symbolId));
        if (s) {
          if (Number.isFinite(Number(det.digits))) s.digits = Number(det.digits);
          s.detailsLoaded = true;
        }
      }
    } catch {}
  }

  async function subscribeBrokerSpots(b, symbolIds) {
    if (!b.rpc || !b.connected) return;
    const fresh = [];
    for (const id of symbolIds) {
      const n = Number(id);
      if (!Number.isFinite(n)) continue;
      if (b.subscribedIds.has(n)) {
        // LRU touch so active chart/watchlist symbols stay pinned
        b.subscribedIds.delete(n);
        b.subscribedIds.add(n);
        continue;
      }
      if (b.subscribedIds.size + fresh.length >= MAX_SPOT_SUBSCRIPTIONS) {
        for (const oldId of b.subscribedIds) {
          const sym = b.symbolsById.get(oldId);
          if (sym && !CORE_PRIORITY.slice(0, 14).includes(sym.symbolName.toUpperCase())) {
            b.subscribedIds.delete(oldId);
            void b.rpc.rawSend(2129, { ctidTraderAccountId: b.accountId, symbolId: [oldId] }).catch(() => {});
            break;
          }
        }
      }
      fresh.push(n);
      b.subscribedIds.add(n);
    }
    if (!fresh.length) return;
    try {
      await b.rpc.rawSend(2127, {
        ctidTraderAccountId: b.accountId,
        symbolId: fresh,
        subscribeToSpotTimestamp: true,
      });
    } catch {}
  }

  function resolveBroker(brokerParam) {
    const key = normalizeCtraderBrokerKey(brokerParam || 'pepperstone');
    return brokers.get(key) || null;
  }

  function resolveSymbol(b, raw) {
    if (!b) return null;
    const clean = String(raw || '').trim().toUpperCase();
    if (!clean) return b.symbolsByName.get('XAUUSD') || b.sortedSymbols[0] || null;
    if (b.symbolsByName.has(clean)) return b.symbolsByName.get(clean);
    const aliases = {
      USOIL: ['XTIUSD', 'WTI', 'SpotCrude', 'USOIL'],
      WTI: ['XTIUSD', 'SpotCrude', 'WTI'],
      UKOIL: ['XBRUSD', 'BRENT', 'SpotBrent'],
      USTEC: ['NAS100', 'USTEC', 'US100', 'NDX100'],
      NAS100: ['NAS100', 'USTEC', 'US100', 'US100.cash'],
      US500: ['US500', 'SPX500', 'SP500'],
      US30: ['US30', 'DJ30', 'WS30'],
      GER40: ['GER40', 'DE40', 'DE30'],
      GOLD: ['XAUUSD'],
      SILVER: ['XAGUSD'],
    };
    for (const cand of aliases[clean] || []) {
      if (b.symbolsByName.has(cand.toUpperCase())) return b.symbolsByName.get(cand.toUpperCase());
    }
    return b.sortedSymbols.find((s) => s.symbolName.toUpperCase().startsWith(clean)) || null;
  }

  function initConnections() {
    while (connections.length) {
      const old = connections.pop();
      try { void old.reconnect; } catch {}
    }
    const cfg = getConfig();
    if (!cfg?.clientId || !cfg?.clientSecret) return;

    const tokenList = [];
    if (cfg.accessToken) {
      tokenList.push({
        key: 'primary',
        env: cfg.env === 'live' ? 'live' : 'demo',
        accessToken: cfg.accessToken,
        refreshToken: cfg.refreshToken,
        expiresAt: cfg.expiresAt,
      });
    }
    for (const [k, extra] of Object.entries(cfg.extraTokens || {})) {
      if (extra?.accessToken) {
        tokenList.push({
          key: k,
          env: extra.env === 'live' ? 'live' : 'demo',
          accessToken: extra.accessToken,
          refreshToken: extra.refreshToken || '',
          expiresAt: extra.expiresAt || null,
        });
      }
    }

    for (const entry of tokenList) {
      const conn = createTokenConnection({
        tokenEntry: entry,
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret,
        saveTokenPatch: async (patch) => {
          if (entry.key === 'primary') {
            await saveConfig(patch);
          } else {
            const curExtra = { ...(getConfig().extraTokens || {}) };
            curExtra[entry.key] = { ...(curExtra[entry.key] || {}), ...patch };
            await saveConfig({ extraTokens: curExtra });
          }
        },
        onAccountsReady: async (accounts, rpc, connApi) => {
          for (const acc of accounts) {
            const bKey = normalizeCtraderBrokerKey(acc.brokerTitleShort);
            const b = getOrCreateBroker(bKey, acc.brokerTitleShort || bKey);
            // If we already have a connected account for the exact same broker unless explicitly matched, keep first or override
            b.accountId = Number(acc.ctidTraderAccountId);
            b.traderLogin = acc.traderLogin || acc.ctidTraderAccountId;
            b.isLive = Boolean(acc.isLive);
            b.connected = true;
            b.conn = connApi;
            b.rpc = rpc;
            b.subscribedIds.clear();
            accountToBroker.set(b.accountId, bKey);
            await hydrateAccountSymbols(b, rpc);
          }
        },
        onDisconnect: (connApi) => {
          for (const b of brokers.values()) {
            if (b.conn === connApi) b.connected = false;
          }
        },
        onSpot: handleSpotEvent,
      });
      connections.push(conn);
      void conn.connect();
    }
  }

  async function ensureBrokerReady(brokerKey) {
    for (const c of connections) {
      if (!c.isConnected()) void c.ensureFresh?.();
    }
    const key = normalizeCtraderBrokerKey(brokerKey || 'pepperstone');
    const isBrokerReady = (brk) => Boolean(brk?.connected && brk?.conn?.isConnected() && brk.sortedSymbols.length);
    let b = brokers.get(key);
    if (isBrokerReady(b)) return b;
    for (let i = 0; i < 45; i++) {
      b = brokers.get(key);
      if (isBrokerReady(b)) return b;
      await new Promise((r) => setTimeout(r, 180));
    }
    return isBrokerReady(b) ? b : null;
  }

  function mergeLiveSpotIntoBars(b, bars, sym, periodMs, isLiveTail, bucketType = null) {
    if (!isLiveTail || !bars.length) return bars;
    const copy = bars.slice();
    copy[copy.length - 1] = { ...copy[copy.length - 1] };
    const ticks = b.tickBuffers.get(sym.symbolName) || [];
    const symType = sym.type || inferAssetType(sym.symbolName, sym.description);
    const bucketSymType = bucketType || symType;
    const lastBaseTime = copy[copy.length - 1].time;
    const recentTicks = ticks.filter((tk) => tk.time >= lastBaseTime);

    for (const tk of recentTicks) {
      if (!Number.isFinite(tk.price)) continue;
      const bucket = computeSessionBarBucket(tk.time, periodMs, sym.symbolName, bucketSymType);
      const last = copy[copy.length - 1];
      if (bucket === last.time) {
        last.high = Math.max(last.high, tk.price);
        last.low = Math.min(last.low, tk.price);
        last.close = tk.price;
      } else if (
        bucket > last.time &&
        bucket - last.time <= Math.max(periodMs * 4, 48 * 3_600_000) &&
        computeCurrentMarketStatus(sym.symbolName, symType, tk.time) !== 'closed'
      ) {
        const open = isContiguousSessionBar(last.time, bucket, periodMs, sym.symbolName, symType)
          ? last.close
          : tk.price;
        copy.push({
          time: bucket,
          open,
          high: Math.max(open, tk.price),
          low: Math.min(open, tk.price),
          close: tk.price,
          volume: 1,
        });
      }
    }

    const q = b.quotes.get(sym.symbolName);
    if (q && Number.isFinite(q.price) && q.time >= lastBaseTime) {
      const bucket = computeSessionBarBucket(q.time, periodMs, sym.symbolName, bucketSymType);
      const last = copy[copy.length - 1];
      if (last.time === bucket) {
        copy[copy.length - 1] = {
          ...last,
          high: Math.max(last.high, q.price),
          low: Math.min(last.low, q.price),
          close: q.price,
        };
      } else if (
        bucket > last.time &&
        bucket - last.time <= Math.max(periodMs * 4, 48 * 3_600_000) &&
        computeCurrentMarketStatus(sym.symbolName, symType, q.time) !== 'closed'
      ) {
        const open = isContiguousSessionBar(last.time, bucket, periodMs, sym.symbolName, symType)
          ? last.close
          : q.price;
        copy.push({ time: bucket, open, high: Math.max(open, q.price), low: Math.min(open, q.price), close: q.price, volume: 1 });
      }
    }
    return copy;
  }

  async function fetchHistoricalTicks(b, sym, { from = null, to = null, wantBars = 240, intervalMs = 1000, anchor = '' } = {}) {
    const endTs = to != null && Number.isFinite(Number(to)) ? Number(to) : Date.now();
    const startTs = from != null && Number.isFinite(Number(from)) ? Number(from) : null;
    const isLiveTail = to == null && from == null;
    const anchorFrom = anchor === 'from' && startTs != null;
    const digits = sym.digits ?? 5;
    const roundP = (v) => Number(v.toFixed(digits));
    const bucketStep = Math.max(1000, intervalMs);
    const cacheKey = isLiveTail
      ? `${b.brokerKey}:${sym.symbolId}:ticks:tail`
      : `${b.brokerKey}:${sym.symbolId}:ticks:${startTs != null ? Math.floor(startTs / bucketStep) : 'nf'}:${Math.floor(endTs / bucketStep)}:${wantBars}:${anchor || 'to'}`;
    const hit = tickHistoryCache.get(cacheKey);
    const maxAge = isLiveTail ? 12_000 : 180_000;

    let ticks;
    if (hit && Date.now() - hit.at < maxAge) {
      ticks = hit.ticks;
    } else if (inflightTickFetches.has(cacheKey)) {
      ticks = await inflightTickFetches.get(cacheKey);
    } else {
      const p = (async () => {
        const floorTs = startTs != null ? startTs : endTs - 14 * 86_400_000;
        let cursorTo = endTs;
        let cursorFrom = floorTs;
        let all = [];
        const effWant = anchorFrom && intervalMs < 15_000 ? Math.min(wantBars, 320) : wantBars;
        const stepSpan = Math.max(120_000, Math.min(480_000, intervalMs * 36));
        const maxChunks = anchorFrom
          ? Math.min(10, Math.max(5, Math.ceil((effWant * intervalMs) / stepSpan) + 3))
          : Math.min(8, Math.max(2, Math.ceil(wantBars / 150) + 1));
        let emptyFwd = 0;
        for (let chunk = 0; chunk < maxChunks; chunk++) {
          const qFrom = anchorFrom ? cursorFrom : floorTs;
          const qTo = anchorFrom ? Math.min(endTs, cursorFrom + stepSpan) : cursorTo;
          if (qTo <= qFrom) break;
          const res = await b.rpc.pacedSend(2145, {
            ctidTraderAccountId: b.accountId,
            symbolId: sym.symbolId,
            type: 'BID',
            fromTimestamp: qFrom,
            toTimestamp: qTo,
          });
          const raw = Array.isArray(res.tickData) ? res.tickData : [];
          if (!raw.length) {
            if (anchorFrom) {
              if (qTo >= endTs) break;
              emptyFwd += 1;
              cursorFrom = qTo + (emptyFwd >= 2 ? 3_600_000 : 1);
              continue;
            }
            break;
          }
          emptyFwd = 0;

          let curTs = 0;
          let curRaw = 0;
          const decoded = [];
          for (let i = 0; i < raw.length; i++) {
            const entry = raw[i];
            curTs = i === 0 ? Number(entry.timestamp) : curTs + Number(entry.timestamp);
            curRaw = i === 0 ? Number(entry.tick) : curRaw + Number(entry.tick);
            const price = roundP(curRaw / 100_000);
            if (Number.isFinite(curTs) && Number.isFinite(price)) {
              decoded.push({ time: curTs, price });
            }
          }
          decoded.sort((a, c) => a.time - c.time);
          if (!decoded.length) break;
          all = anchorFrom ? [...all, ...decoded] : [...decoded, ...all];
          const barsSoFar = aggregateTicks(all, intervalMs, sym);
          if (barsSoFar.length >= effWant + 20) break;
          if (anchorFrom) {
            if (decoded[0].time > qFrom + Math.max(15_000, intervalMs * 3) && res.hasMore && decoded[0].time - 1 > qFrom) {
              try {
                const subRes = await b.rpc.pacedSend(2145, {
                  ctidTraderAccountId: b.accountId,
                  symbolId: sym.symbolId,
                  type: 'BID',
                  fromTimestamp: qFrom,
                  toTimestamp: decoded[0].time - 1,
                });
                const sRaw = Array.isArray(subRes.tickData) ? subRes.tickData : [];
                let sTs = 0;
                let sP = 0;
                const sDec = [];
                for (let j = 0; j < sRaw.length; j++) {
                  sTs = j === 0 ? Number(sRaw[j].timestamp) : sTs + Number(sRaw[j].timestamp);
                  sP = j === 0 ? Number(sRaw[j].tick) : sP + Number(sRaw[j].tick);
                  const pr = roundP(sP / 100_000);
                  if (Number.isFinite(sTs) && Number.isFinite(pr)) sDec.push({ time: sTs, price: pr });
                }
                if (sDec.length) {
                  sDec.sort((a, c) => a.time - c.time);
                  all = [...all, ...sDec];
                }
              } catch {}
            }
            const nextF = Math.max(qTo, decoded[decoded.length - 1].time) + 1;
            if (nextF > endTs || qTo >= endTs) break;
            cursorFrom = nextF;
          } else {
            if (decoded[0].time <= floorTs + intervalMs) break;
            if (!res.hasMore && (floorTs <= endTs - 86_400_000) && chunk > 0) break;
            cursorTo = decoded[0].time - 1;
          }
        }
        all.sort((a, c) => a.time - c.time);
        if (all.length) {
          putBoundedCache(tickHistoryCache, cacheKey, { at: Date.now(), ticks: all }, TICK_CACHE_MAX, 100_000);
        }
        return all;
      })().finally(() => {
        inflightTickFetches.delete(cacheKey);
      });
      inflightTickFetches.set(cacheKey, p);
      ticks = await p;
    }

    if (!ticks.length && hit?.ticks?.length) ticks = hit.ticks;
    const liveBuf = b.tickBuffers.get(sym.symbolName) || [];
    const lastHistTime = ticks.length ? ticks[ticks.length - 1].time : 0;
    const mergedTicks = isLiveTail
      ? [...ticks, ...liveBuf.filter((t) => t.time > lastHistTime)]
      : ticks;
    return aggregateTicks(mergedTicks, intervalMs, sym).filter((bar) => {
      if (startTs != null && bar.time < startTs) return false;
      if (to != null && Number.isFinite(Number(to)) && bar.time > Number(to)) return false;
      return true;
    });
  }

  async function fetchRawRpcTrendbars(b, sym, period, fromTs, toTs, count = 300, priority = 'urgent') {
    const digits = sym.digits ?? 5;
    const roundP = (v) => Number(v.toFixed(digits));
    const res = await b.rpc.pacedSend(2137, {
      ctidTraderAccountId: b.accountId,
      symbolId: sym.symbolId,
      period,
      fromTimestamp: fromTs,
      toTimestamp: toTs,
      count,
    }, priority);
    const rawBars = Array.isArray(res.trendbar) ? res.trendbar : [];
    const parsed = [];
    for (const bar of rawBars) {
      if (bar.low == null || bar.utcTimestampInMinutes == null) continue;
      const low = Number(bar.low) / 100_000;
      const open = roundP((Number(bar.low) + Number(bar.deltaOpen || 0)) / 100_000);
      const high = roundP((Number(bar.low) + Number(bar.deltaHigh || 0)) / 100_000);
      const close = roundP((Number(bar.low) + Number(bar.deltaClose || 0)) / 100_000);
      const time = Number(bar.utcTimestampInMinutes) * 60_000;
      parsed.push({
        time,
        open,
        high: Math.max(high, open, close, low),
        low: Math.min(low, open, close),
        close,
        volume: Number(bar.volume || 0),
      });
    }
    return parsed.sort((x, y) => x.time - y.time);
  }

  /**
   * Shared per-symbol live sub-bar tail cache (M1/H1/D1) so switching between 1m..1M never
   * fires duplicate sub-bar RPCs or exhausts Spotware's 5 req/sec quota.
   */
  async function fetchSubTailCached(b, sym, subPeriod, fromTs, toTs, count = 300, priority = 'urgent') {
    const ttlMs = SUB_TAIL_TTL_MS[subPeriod];
    const now = Date.now();
    if (!ttlMs || toTs < now - 60_000) {
      return fetchRawRpcTrendbars(b, sym, subPeriod, fromTs, toTs, count, priority);
    }
    const subKey = `${b.brokerKey}:${sym.symbolId}:${subPeriod}`;
    const hit = subTailCache.get(subKey);
    const stepMs = PERIOD_MS[subPeriod] || 60_000;
    if (hit && now - hit.at < ttlMs && (hit.fromTs <= fromTs + stepMs || !hit.bars.length)) {
      return hit.bars;
    }
    const existing = inflightSubFetches.get(subKey);
    if (existing && existing.fromTs <= fromTs + stepMs) {
      return existing.promise;
    }
    const canonLookbackMs = subPeriod === 1
      ? 180 * 60_000
      : subPeriod === 9
        ? 10 * 86_400_000
        : 45 * 86_400_000;
    const canonFrom = Math.min(fromTs, now - canonLookbackMs);
    const canonCount = subPeriod === 1
      ? Math.max(count, 240)
      : subPeriod === 9
        ? Math.max(count, 240)
        : Math.max(count, 45);
    const promise = fetchRawRpcTrendbars(b, sym, subPeriod, canonFrom, now, canonCount, priority)
      .then((bars) => {
        if (bars.length) {
          putBoundedCache(
            subTailCache,
            subKey,
            { at: Date.now(), fromTs: canonFrom, bars },
            180,
            60_000,
            300_000
          );
        }
        return bars;
      })
      .finally(() => {
        if (inflightSubFetches.get(subKey)?.promise === promise) {
          inflightSubFetches.delete(subKey);
        }
      });
    inflightSubFetches.set(subKey, { fromTs: canonFrom, promise });
    return promise;
  }

  /**
   * Reconstruct the currently forming (or recently omitted) higher-TF candle from cached sub-bars (M1/H1/D1)
   * so cTrader 2137 lag on 5m/15m/30m/60m/240m/D/W/M never causes floating gap candles or RPC storms.
   */
  async function fillLiveTailSubBars(b, sym, period, collected, priority = 'urgent') {
    if (!collected?.length) return { bars: collected, complete: true };
    const periodMs = PERIOD_MS[period];
    if (!periodMs || period < 2 || period > 14) return { bars: collected, complete: true };
    const now = Date.now();
    const symType = sym.type || inferAssetType(sym.symbolName, sym.description);
    // Spotware native H4/H12/D/W/M candles open on server 17:00 NY across FX, metals, indices, and crypto.
    const bucketSymType = period >= 10 ? 'fx_1700' : symType;
    const bucketSym = bucketSymType === symType ? sym : { ...sym, type: bucketSymType };
    const last = collected[collected.length - 1];
    // Market closed (e.g. weekend/holiday) or last bar is already far behind current wall clock -> no live sub-bars exist
    if (symType !== 'crypto' && period <= 12 && now - last.time > Math.max(periodMs * 4, 2 * 3_600_000)) {
      return { bars: collected, complete: true };
    }
    if (symType !== 'crypto' && period >= 13 && now - last.time > periodMs * 4) {
      return { bars: collected, complete: true };
    }
    const curBucket = computeSessionBarBucket(now, periodMs, sym.symbolName, bucketSymType);
    const needsHigherTfFill = period >= 13 && (
      (last.time < curBucket && now - curBucket >= 60_000) ||
      (last.time <= curBucket && now - curBucket >= 3_600_000)
    );
    const needsDailyFill = period === 12 && (
      last.time < curBucket ||
      Number(last.volume || 0) <= 1 ||
      last.high === last.low
    ) && now - curBucket >= 60_000;
    const needsIntradayFill = period < 12 && (
      last.time < curBucket ||
      (period > 1 && Number(last.volume || 0) <= 1 && now - last.time >= 65_000)
    );
    if (!needsHigherTfFill && !needsDailyFill && !needsIntradayFill) return { bars: collected, complete: true };

    const ticks = b.tickBuffers.get(sym.symbolName) || [];
    const ticksCoverSince = (sinceTs) => Boolean(ticks.length && ticks[0].time <= sinceTs + 90_000);

    try {
      let synthBars = [];
      let complete = true;
      if (period >= 13) {
        // Reconstruct current Week / Month candle from cached D1 + H1 (+ M1 only when tickBuffer lacks current partial hour)
        const needDays = (now - curBucket) >= 28 * 3_600_000;
        const daysPromise = fetchSubTailCached(b, sym, 12, curBucket - 86_400_000, now, period === 14 ? 45 : 16, priority);
        const h1Promise = fetchSubTailCached(b, sym, 9, Math.max(curBucket - 3_600_000, now - 96 * 3_600_000), now, 120, priority);
        const [daysRes, h1Res] = await Promise.allSettled([daysPromise, h1Promise]);
        const days = daysRes.status === 'fulfilled' ? daysRes.value : [];
        const h1 = h1Res.status === 'fulfilled' ? h1Res.value : [];
        const validDays = days.filter((x) => computeSessionBarBucket(x.time, periodMs, sym.symbolName, bucketSymType) === curBucket);
        const validH1 = h1.filter((x) => computeSessionBarBucket(x.time, periodMs, sym.symbolName, bucketSymType) === curBucket);
        const nextDayAfterLatest = validDays.length
          ? computeSessionBarBucket(validDays[validDays.length - 1].time + 28 * 3_600_000, 86_400_000, sym.symbolName, bucketSymType)
          : curBucket;
        const newerH1 = validH1.filter((x) => x.time >= nextDayAfterLatest);
        let tailSubs = [...validDays, ...newerH1];
        const latestH1 = tailSubs.length ? tailSubs[tailSubs.length - 1].time : curBucket - 3_600_000;
        const m1Start = Math.max(curBucket, latestH1 + 3_600_000);
        if (now >= latestH1 + 3_600_000 + 65_000 && !ticksCoverSince(m1Start)) {
          const m1 = await fetchSubTailCached(b, sym, 1, m1Start - 60_000, now, 180, priority).catch(() => []);
          tailSubs = [...tailSubs, ...m1.filter((x) => x.time >= m1Start && computeSessionBarBucket(x.time, periodMs, sym.symbolName, bucketSymType) === curBucket)];
        }
        complete = (daysRes.status === 'fulfilled' && (!needDays || validDays.length > 0)) && h1Res.status === 'fulfilled';
        synthBars = resampleBarsToPeriod(tailSubs, periodMs, bucketSym);
      } else if (period === 12) {
        const subFrom = Math.max(curBucket - 3_600_000, now - 72 * 3_600_000);
        const h1 = await fetchSubTailCached(b, sym, 9, subFrom, now, 96, priority);
        let tailSubs = h1.filter((x) => x.time >= curBucket && x.time < curBucket + periodMs);
        const latestH1 = tailSubs.length ? tailSubs[tailSubs.length - 1].time : curBucket - 3_600_000;
        const m1Start = Math.max(curBucket, latestH1 + 3_600_000);
        if (now >= latestH1 + 3_600_000 + 65_000 && !ticksCoverSince(m1Start)) {
          const m1 = await fetchSubTailCached(b, sym, 1, m1Start - 60_000, now, 180, priority).catch(() => []);
          tailSubs = [...tailSubs, ...m1.filter((x) => x.time >= m1Start && x.time < curBucket + periodMs)];
        }
        complete = tailSubs.length > 0 || ticksCoverSince(curBucket);
        synthBars = resampleBarsToPeriod(tailSubs, periodMs, bucketSym);
      } else {
        const missingFrom = Math.max(curBucket - periodMs * 2, last.time);
        const clampedFrom = Math.max(missingFrom, now - Math.min(periodMs * 6, 86_400_000));
        if (periodMs <= 60 * 60_000) {
          if (last.time >= curBucket - periodMs && now - curBucket < 65_000 && ticksCoverSince(curBucket)) {
            return { bars: collected, complete: false };
          }
          const needMins = Math.min(600, Math.ceil((now - clampedFrom) / 60_000) + 15);
          const m1 = await fetchSubTailCached(b, sym, 1, clampedFrom - 60_000, now, needMins, priority);
          const filtered = m1.filter((x) => x.time >= curBucket || x.time > last.time);
          synthBars = resampleBarsToPeriod(filtered, periodMs, bucketSym);
        } else {
          const h1 = await fetchSubTailCached(b, sym, 9, clampedFrom - 3_600_000, now, 120, priority);
          let combined = h1.filter((x) => x.time >= curBucket);
          const latestH1 = combined.length ? combined[combined.length - 1].time : curBucket - 3_600_000;
          const m1Start = Math.max(curBucket, latestH1 + 3_600_000);
          if (now >= latestH1 + 3_600_000 + 65_000 && !ticksCoverSince(m1Start)) {
            const m1 = await fetchSubTailCached(b, sym, 1, m1Start - 60_000, now, 180, priority).catch(() => []);
            combined = [...combined, ...m1.filter((x) => x.time >= m1Start)];
          }
          complete = combined.length > 0 || ticksCoverSince(curBucket);
          synthBars = resampleBarsToPeriod(combined, periodMs, bucketSym);
        }
      }
      if (!synthBars.length) return { bars: collected, complete: false };
      const merged = new Map();
      for (const bar of collected) merged.set(bar.time, bar);
      for (const bar of synthBars) {
        const prev = merged.get(bar.time);
        if (!prev) {
          if (bar.time >= last.time) merged.set(bar.time, bar);
        } else {
          merged.set(bar.time, {
            time: bar.time,
            open: prev.open,
            high: Math.max(prev.high, bar.high),
            low: Math.min(prev.low, bar.low),
            close: bar.close,
            volume: Math.max(prev.volume ?? 0, bar.volume ?? 0),
          });
        }
      }
      return { bars: [...merged.values()].sort((x, y) => x.time - y.time), complete };
    } catch {
      return { bars: collected, complete: false };
    }
  }

  async function fetchTrendbarWindow(b, sym, period, { from = null, to = null, limit = 1200, priority = 'urgent', anchor = '' }) {
    const periodMs = PERIOD_MS[period];
    const maxChunkMs = PERIOD_MAX_CHUNK_MS[period];
    const reqLimit = Math.min(100_000, Math.max(1, Number(limit) || 1200));
    const endTs = to != null && Number.isFinite(Number(to)) ? Number(to) : Date.now();
    const tailAnchorFloor = from != null && Number.isFinite(Number(from)) ? Number(from) : null;
    const anchorFrom = anchor === 'from' && tailAnchorFloor != null;
    const isLiveTail = !anchorFrom && (to == null || Number(to) >= Date.now() - Math.max(periodMs * 2, 60_000));
    const useSharedTailCache = isLiveTail && (tailAnchorFloor == null || tailAnchorFloor >= Date.now() - Math.max(periodMs * 1200, 7 * 86_400_000));
    const fetchLimit = useSharedTailCache ? Math.max(reqLimit, 360) : reqLimit;
    const symTypeOuter = sym.type || inferAssetType(sym.symbolName, sym.description);
    const nativeBucketType = period >= 10 ? 'fx_1700' : symTypeOuter;
    const bucketUnit = Math.max(60_000, periodMs);
    const cacheBucket = useSharedTailCache
      ? 'tail'
      : anchorFrom
        ? `fwd:${Math.floor(tailAnchorFloor / bucketUnit)}:${Math.floor(endTs / bucketUnit)}`
        : `to:${Math.floor(endTs / bucketUnit)}:${tailAnchorFloor != null ? Math.floor(tailAnchorFloor / bucketUnit) : 'nf'}`;
    const cacheKey = useSharedTailCache
      ? `${b.brokerKey}:${sym.symbolId}:${period}:tail`
      : `${b.brokerKey}:${sym.symbolId}:${period}:${cacheBucket}:${reqLimit}`;
    const hit = barCache.get(cacheKey);
    const freshAge = !isLiveTail
      ? 300_000
      : period >= 12
        ? 45_000
        : period >= 9
          ? 20_000
          : Math.min(15_000, Math.max(4_000, Math.round(periodMs * 0.25)));
    const staleAge = !isLiveTail
      ? 600_000
      : period >= 12
        ? 180_000
        : Math.min(90_000, Math.max(25_000, periodMs));
    const hitBarsCount = hit?.bars?.length
      ? (useSharedTailCache
          ? hit.bars.length
          : hit.bars.filter((bar) => (tailAnchorFloor == null || bar.time >= tailAnchorFloor) && bar.time <= endTs).length)
      : 0;
    const hitCoversRange = Boolean(
      hit &&
      (tailAnchorFloor == null || !hit.bars.length || hit.bars[0].time <= tailAnchorFloor + periodMs * 2 || anchorFrom)
    );
    const hitCoversReq = Boolean(
      hit &&
      hitCoversRange &&
      (hitBarsCount >= reqLimit ||
        (hit.reachedEnd === true && (!useSharedTailCache || hitBarsCount > 0)) ||
        (useSharedTailCache && (hit.fetchedLimit || 0) >= reqLimit))
    );

    const genesisKey = `${b.brokerKey}:${sym.symbolId}:${period}`;
    const knownGen = genesisCache.get(genesisKey);
    const hasKnownGen = knownGen && Date.now() - knownGen.at < GENESIS_TTL_MS && Number.isFinite(knownGen.genesisMs);
    if (!isLiveTail && !anchorFrom && hasKnownGen && endTs < knownGen.genesisMs) {
      return [];
    }
    const startFetch = (fetchPriority = priority, targetFetchLimit = fetchLimit) => {
      const inflightKey = fetchPriority === 'bg' ? `${cacheKey}:bg` : cacheKey;
      if (inflightBarFetches.has(cacheKey)) return inflightBarFetches.get(cacheKey);
      if (fetchPriority === 'bg' && inflightBarFetches.has(inflightKey)) return inflightBarFetches.get(inflightKey);
      const fetchPromise = (async () => {
        const digits = sym.digits ?? 5;
        const roundP = (v) => Number(v.toFixed(digits));
        let collected = [];
        let cursorTo = endTs;
        const symType = sym.type || inferAssetType(sym.symbolName, sym.description);
        const sess = resolveSymbolSession(sym.symbolName, symType);
        const targetFloor = !useSharedTailCache && from != null && Number.isFinite(Number(from)) ? Number(from) : 0;
        const parseRaw = (rawBars) => {
          const parsed = [];
          for (const bar of rawBars) {
            if (bar.low == null || bar.utcTimestampInMinutes == null) continue;
            const low = roundP(Number(bar.low) / 100_000);
            const open = roundP((Number(bar.low) + Number(bar.deltaOpen || 0)) / 100_000);
            const high = roundP((Number(bar.low) + Number(bar.deltaHigh || 0)) / 100_000);
            const close = roundP((Number(bar.low) + Number(bar.deltaClose || 0)) / 100_000);
            const time = Number(bar.utcTimestampInMinutes) * 60_000;
            parsed.push({
              time,
              open,
              high: Math.max(high, open, close, low),
              low: Math.min(low, open, close),
              close,
              volume: Number(bar.volume || 0),
            });
          }
          return parsed;
        };
        const rpcFetchWindow = async (wFrom, wTo, wCount, allowRetry = false) => {
          try {
            return await b.rpc.pacedSend(2137, {
              ctidTraderAccountId: b.accountId,
              symbolId: sym.symbolId,
              period,
              fromTimestamp: wFrom,
              toTimestamp: wTo,
              count: wCount,
            }, fetchPriority);
          } catch (rpcErr) {
            if (!allowRetry) throw rpcErr;
            await new Promise((r) => setTimeout(r, 350));
            const readyBroker = await ensureBrokerReady(b.brokerKey);
            if (!readyBroker?.rpc) throw rpcErr;
            return await readyBroker.rpc.pacedSend(2137, {
              ctidTraderAccountId: readyBroker.accountId,
              symbolId: sym.symbolId,
              period,
              fromTimestamp: wFrom,
              toTimestamp: wTo,
              count: wCount,
            }, fetchPriority);
          }
        };

        let reachedEnd = false;
        const fullChunkThresholdMs = Math.min(maxChunkMs * 0.65, 14 * 86_400_000);
        const tradingScale = sess.schedule === 'crypto_24x7'
          ? 1.1
          : (sess.schedule === 'fx_1700_1700' || sess.schedule === 'cfd_1800_1700')
            ? 1.55
            : 3.6;

        if (anchorFrom && targetFloor > 0) {
          let cursorFrom = (hasKnownGen && targetFloor < knownGen.genesisMs)
            ? knownGen.genesisMs
            : targetFloor;
          const seen = new Map();
          let emptySkips = 0;
          let didBinaryProbe = false;
          const safeChunkBarsCap = Math.max(96 * periodMs, Math.min(maxChunkMs, 3500 * periodMs));
          for (let chunk = 0; chunk < 32; chunk++) {
            const needed = targetFetchLimit - seen.size;
            if (needed <= 0 || cursorFrom > endTs) break;
            const span = emptySkips > 0
              ? safeChunkBarsCap
              : Math.min(safeChunkBarsCap, Math.max(needed * periodMs * tradingScale, 180 * periodMs));
            const chunkTo = Math.min(endTs, cursorFrom + span);
            const res = await rpcFetchWindow(cursorFrom, chunkTo, 4000, chunk === 0);
            const rawBars = Array.isArray(res.trendbar) ? res.trendbar : [];
            if (!rawBars.length) {
              // If caller requested from a pre-genesis timestamp all the way to near-now (e.g. Replay jump),
              // binary-probe the broker's true genesis window in <=10 RPCs instead of walking empty chunks blindly.
              if (!didBinaryProbe && seen.size === 0 && endTs >= Date.now() - 7 * 86_400_000 && endTs - chunkTo > safeChunkBarsCap * 2) {
                didBinaryProbe = true;
                let lo = chunkTo + 1;
                let hi = endTs;
                let foundStart = null;
                let probeFirst = null;
                for (let step = 0; step < 10 && hi - lo > safeChunkBarsCap; step++) {
                  const mid = Math.floor((lo + hi) / 2);
                  const pTo = Math.min(endTs, mid + safeChunkBarsCap);
                  const pRes = await rpcFetchWindow(mid, pTo, 4000, false).catch(() => null);
                  const pRaw = Array.isArray(pRes?.trendbar) ? pRes.trendbar : [];
                  if (pRaw.length) {
                    foundStart = mid;
                    probeFirst = pRaw;
                    hi = mid;
                  } else {
                    lo = pTo + 1;
                  }
                }
                if (foundStart != null) {
                  // Walk back up to 2 chunks so 3-day holiday weekends never clip the true genesis bar
                  let backCursor = foundStart;
                  for (let bStep = 0; bStep < 2; bStep++) {
                    const backFrom = Math.max(targetFloor, backCursor - safeChunkBarsCap);
                    if (backFrom >= backCursor) break;
                    const bRes = await rpcFetchWindow(backFrom, backCursor, 4000, false).catch(() => null);
                    const bRaw = Array.isArray(bRes?.trendbar) ? bRes.trendbar : [];
                    if (!bRaw.length) break;
                    for (const bar of parseRaw(bRaw)) seen.set(bar.time, bar);
                    backCursor = backFrom;
                  }
                  if (seen.size === 0 && Array.isArray(probeFirst)) {
                    for (const bar of parseRaw(probeFirst)) seen.set(bar.time, bar);
                  }
                  collected = [...seen.values()].sort((x, y) => x.time - y.time);
                  if (collected.length > 0) {
                    genesisCache.set(genesisKey, { at: Date.now(), genesisMs: collected[0].time });
                  }
                  if (collected.length >= targetFetchLimit) break;
                  cursorFrom = (collected[collected.length - 1]?.time ?? foundStart) + 1;
                  emptySkips = 0;
                  continue;
                }
              }
              emptySkips += 1;
              const isFullSpan = (chunkTo - cursorFrom) >= fullChunkThresholdMs;
              if (chunkTo >= endTs || emptySkips >= (isFullSpan ? 3 : 6)) {
                reachedEnd = chunkTo >= endTs;
                break;
              }
              cursorFrom = chunkTo + 1;
              continue;
            }
            emptySkips = 0;
            const parsed = parseRaw(rawBars);
            let latestBar = cursorFrom;
            for (const bar of parsed) {
              seen.set(bar.time, bar);
              if (bar.time > latestBar) latestBar = bar.time;
            }
            collected = [...seen.values()].sort((x, y) => x.time - y.time);
            if (chunkTo >= endTs || seen.size >= targetFetchLimit) {
              reachedEnd = chunkTo >= endTs;
              break;
            }
            cursorFrom = Math.max(chunkTo, latestBar) + 1;
          }
        } else if (targetFetchLimit > 3600 && targetFloor === 0) {
          // Bounded 2-way disjoint waves for very large (>3600) backfill requests without tripping rate limits
          const winSpan = Math.max(periodMs * 120, Math.min(maxChunkMs, Math.round(3500 * periodMs * tradingScale)));
          const concurrency = 2;
          const maxWaves = Math.min(20, Math.ceil(targetFetchLimit / 4000) + 4);
          const seen = new Map();
          let waveEmpty = 0;

          for (let wave = 0; wave < maxWaves; wave++) {
            const needed = targetFetchLimit - seen.size;
            if (needed <= 0) break;
            const winJobs = [];
            for (let k = 0; k < concurrency; k++) {
              const wTo = cursorTo - k * winSpan;
              const wFrom = Math.max(0, wTo - winSpan + 1);
              if (wTo <= 0) break;
              winJobs.push({ wFrom, wTo, allowRetry: wave === 0 && k === 0 });
            }
            if (!winJobs.length) break;
            const results = await Promise.all(
              winJobs.map((w) =>
                rpcFetchWindow(w.wFrom, w.wTo, 4000, w.allowRetry)
                  .then((res) => ({ res, err: null }))
                  .catch((err) => ({ res: null, err }))
              )
            );
            if (wave === 0 && results[0]?.err && winJobs[0]) {
              try {
                results[0] = { res: await rpcFetchWindow(winJobs[0].wFrom, winJobs[0].wTo, 4000, true), err: null };
              } catch (err) {
                results[0] = { res: null, err };
              }
            }
            let waveBars = 0;
            let earliestTime = Infinity;
            let hitRpcError = null;
            let hitEmptyBoundaryAfterData = false;
            for (let idx = 0; idx < results.length; idx++) {
              let { res, err } = results[idx] || {};
              if (err && winJobs[idx]) {
                try {
                  res = await rpcFetchWindow(winJobs[idx].wFrom, winJobs[idx].wTo, 4000, true);
                  err = null;
                } catch (err2) {
                  err = err2;
                }
              }
              if (err || !res) {
                hitRpcError = err || new Error('cTrader RPC failed');
                break;
              }
              const rawBars = Array.isArray(res.trendbar) ? res.trendbar : [];
              if (!rawBars.length) {
                if ((seen.size > 0 || waveBars > 0) && (winJobs[idx].wTo - winJobs[idx].wFrom) >= fullChunkThresholdMs) {
                  hitEmptyBoundaryAfterData = true;
                  break;
                }
                continue;
              }
              waveBars += rawBars.length;
              for (const bar of parseRaw(rawBars)) {
                seen.set(bar.time, bar);
                if (bar.time < earliestTime) earliestTime = bar.time;
              }
            }
            if (hitRpcError && collected.length === 0 && waveBars === 0) {
              throw hitRpcError;
            }
            collected = [...seen.values()].sort((x, y) => x.time - y.time);
            if (hitRpcError || hitEmptyBoundaryAfterData) {
              if (hitEmptyBoundaryAfterData) reachedEnd = true;
              break;
            }
            const nextCursor = Math.min(
              winJobs[winJobs.length - 1].wFrom - 1,
              Number.isFinite(earliestTime) ? earliestTime - 1 : winJobs[winJobs.length - 1].wFrom - 1
            );
            if (waveBars === 0) {
              waveEmpty += 1;
              const fullWaveSpan = winSpan >= fullChunkThresholdMs;
              if (waveEmpty >= (fullWaveSpan ? 2 : 4) || nextCursor <= 0) {
                reachedEnd = true;
                break;
              }
              cursorTo = nextCursor;
              continue;
            }
            waveEmpty = 0;
            if (collected.length >= targetFetchLimit || nextCursor <= 0) {
              if (nextCursor <= 0) reachedEnd = true;
              break;
            }
            cursorTo = nextCursor;
          }
        } else {
          const isTinyProbe = reqLimit <= 40 && targetFloor === 0 && endTs < Date.now() - 3 * 86_400_000;
          const probeSpanCap = Math.min(maxChunkMs, 180 * 86_400_000);
          const maxChunks = isTinyProbe ? 2 : (targetFetchLimit > 1200 ? Math.min(24, Math.ceil(targetFetchLimit / 2400) + 4) : 10);
          let emptySkips = 0;

          for (let chunk = 0; chunk < maxChunks; chunk++) {
            const needed = targetFetchLimit - collected.length;
            if (needed <= 0) break;
            const baseSpan = isTinyProbe
              ? Math.min(probeSpanCap, Math.max(needed * periodMs * Math.max(tradingScale, 1.8), 90 * 86_400_000))
              : Math.max(needed * periodMs * Math.max(tradingScale, 1.8), 180 * periodMs);
            const estimatedSpan = emptySkips > 0
              ? (isTinyProbe ? probeSpanCap : maxChunkMs)
              : Math.min(isTinyProbe ? probeSpanCap : maxChunkMs, baseSpan);
            const chunkFrom = Math.max(targetFloor, cursorTo - estimatedSpan);
            if (cursorTo <= targetFloor || cursorTo <= 0) break;
            let res;
            try {
              res = await rpcFetchWindow(chunkFrom, cursorTo, Math.min(4000, Math.max(needed + 100, 1200)), chunk === 0);
            } catch (err) {
              if (collected.length === 0) throw err;
              break;
            }
            const rawBars = Array.isArray(res.trendbar) ? res.trendbar : [];
            if (!rawBars.length) {
              emptySkips += 1;
              const isFullSpan = (cursorTo - chunkFrom) >= fullChunkThresholdMs;
              const skipThreshold = isTinyProbe && isFullSpan ? 1 : (isFullSpan ? 2 : 4);
              if (chunkFrom <= targetFloor || chunkFrom <= 0 || emptySkips >= skipThreshold) {
                reachedEnd = true;
                break;
              }
              cursorTo = chunkFrom - 1;
              continue;
            }
            emptySkips = 0;
            const parsed = parseRaw(rawBars).sort((x, y) => x.time - y.time);
            const seen = new Map();
            for (const bar of [...parsed, ...collected]) seen.set(bar.time, bar);
            collected = [...seen.values()].sort((x, y) => x.time - y.time);
            const oldestCollected = collected[0]?.time ?? chunkFrom;
            if (collected.length >= targetFetchLimit || (targetFloor > 0 && (oldestCollected <= targetFloor || chunkFrom <= targetFloor))) {
              if (targetFloor > 0 && chunkFrom <= targetFloor) reachedEnd = true;
              break;
            }
            cursorTo = Math.min(chunkFrom, oldestCollected) - 1;
          }
        }

        let tailComplete = true;
        if (isLiveTail && collected.length) {
          const fillTimeoutMs = period >= 12
            ? (fetchPriority === 'bg' ? 2500 : 3500)
            : (fetchPriority === 'bg' ? 1400 : 2200);
          const fillRes = await Promise.race([
            fillLiveTailSubBars(b, sym, period, collected, fetchPriority),
            new Promise((resolve) => setTimeout(() => resolve({ bars: collected, complete: false, timedOut: true }), fillTimeoutMs)),
          ]);
          collected = fillRes?.bars || collected;
          tailComplete = fillRes?.complete !== false;
        }
        if (reachedEnd && collected.length > 0 && targetFloor === 0 && !isLiveTail) {
          genesisCache.set(genesisKey, { at: Date.now(), genesisMs: collected[0].time });
        }
        if (hit?.bars?.length && collected.length && !tailComplete) {
          const hitLast = hit.bars[hit.bars.length - 1];
          const colLast = collected[collected.length - 1];
          if (hitLast && colLast && hitLast.time === colLast.time) {
            collected[collected.length - 1] = {
              time: colLast.time,
              open: hitLast.open,
              high: Math.max(hitLast.high, colLast.high),
              low: Math.min(hitLast.low, colLast.low),
              close: colLast.close,
              volume: Math.max(hitLast.volume ?? 0, colLast.volume ?? 0),
            };
          } else if (hitLast && colLast && hitLast.time > colLast.time) {
            collected = hit.bars;
          }
        }

        if ((collected.length || (reachedEnd && !useSharedTailCache)) && tailComplete) {
          putBoundedCache(barCache, cacheKey, { at: Date.now(), bars: collected, fetchedLimit: targetFetchLimit, reachedEnd }, BAR_CACHE_MAX, MAX_CACHED_BARS);
          if (isLiveTail && collected.length && SUB_TAIL_TTL_MS[period]) {
            const subKey = `${b.brokerKey}:${sym.symbolId}:${period}`;
            const tailSlice = collected.slice(-400);
            putBoundedCache(subTailCache, subKey, { at: Date.now(), fromTs: tailSlice[0].time, bars: tailSlice }, 180, 60_000, 300_000);
          }
        }
        return collected;
      })().finally(() => {
        inflightBarFetches.delete(inflightKey);
      });

      inflightBarFetches.set(inflightKey, fetchPromise);
      return fetchPromise;
    };

    const filterRange = (bars) => {
      if (from == null && to == null) return bars;
      return bars.filter((bar) => {
        if (from != null && Number.isFinite(Number(from)) && bar.time < Number(from)) return false;
        if (to != null && Number.isFinite(Number(to)) && bar.time > Number(to)) return false;
        return true;
      });
    };

    const sliceLimit = (bars) => (anchorFrom ? bars.slice(0, reqLimit) : bars.slice(-reqLimit));
    const nowOuter = Date.now();
    const hitAge = hit ? nowOuter - hit.at : Infinity;
    const hitLast = hit?.bars?.length ? hit.bars[hit.bars.length - 1] : null;
    const curOuterBucket = isLiveTail ? computeSessionBarBucket(nowOuter, periodMs, sym.symbolName, nativeBucketType) : 0;
    const hitTailHealthy = Boolean(
      !isLiveTail ||
      !hitLast ||
      (hitLast.time >= curOuterBucket - periodMs && (Number(hitLast.volume || 0) > 1 || period >= 12 || nowOuter - hitLast.time < 65_000))
    );
    if (hitCoversReq && hitAge < freshAge && hitTailHealthy) {
      return sliceLimit(filterRange(mergeLiveSpotIntoBars(b, hit.bars, sym, periodMs, isLiveTail, nativeBucketType)));
    }
    if (isLiveTail && hitCoversReq && hitAge < staleAge && hitTailHealthy) {
      void startFetch('bg', Math.max(fetchLimit, hit.fetchedLimit || 600)).catch(() => {});
      return sliceLimit(filterRange(mergeLiveSpotIntoBars(b, hit.bars, sym, periodMs, true, nativeBucketType)));
    }

    let collected;
    try {
      collected = await startFetch(priority, fetchLimit);
    } catch (err) {
      if (hit?.bars?.length) {
        return sliceLimit(filterRange(mergeLiveSpotIntoBars(b, hit.bars, sym, periodMs, isLiveTail, nativeBucketType)));
      }
      throw err;
    }
    if (!collected.length && hit?.bars?.length) collected = hit.bars;
    const out = mergeLiveSpotIntoBars(b, collected, sym, periodMs, isLiveTail, nativeBucketType);
    return sliceLimit(filterRange(out));
  }

  async function getBars(rawSymbol, tf = '15', opts = {}, brokerKey = 'pepperstone') {
    const b = await ensureBrokerReady(brokerKey);
    if (!b) return [];
    const sym = resolveSymbol(b, rawSymbol);
    if (!sym) return [];

    void subscribeBrokerSpots(b, [sym.symbolId]);
    if (!sym.detailsLoaded) void hydrateBrokerSymbolDetails(b, [sym.symbolId]);

    const rawTf = String(tf || '15').trim();
    // Canonicalize without collapsing lowercase 'm' (minutes) into uppercase 'M' (months).
    let tfStr = rawTf;
    {
      const mExplicit = /^(\d+)\s*(M|mo|mos|mon|month|months)$/.exec(rawTf);
      const low = rawTf.toLowerCase();
      if (mExplicit) {
        const n = Math.max(1, parseInt(mExplicit[1], 10));
        tfStr = n === 1 ? 'M' : `${n}M`;
      } else if (/^(\d*)\s*s(ec|ecs|econd|econds)?$/.test(low)) {
        const m = /^(\d*)\s*s/.exec(low);
        tfStr = `${Math.max(1, parseInt(m?.[1] || '1', 10))}S`;
      } else if (/^(\d*)\s*w(k|ks|eek|eeks)?$/.test(low)) {
        const m = /^(\d*)\s*w/.exec(low);
        const n = Math.max(1, parseInt(m?.[1] || '1', 10));
        tfStr = n === 1 ? 'W' : `${n}W`;
      } else if (/^(\d*)\s*d(ay|ays)?$/.test(low)) {
        const m = /^(\d*)\s*d/.exec(low);
        const n = Math.max(1, parseInt(m?.[1] || '1', 10));
        tfStr = n === 1 ? 'D' : `${n}D`;
      } else if (/^(\d+)\s*h(r|rs|our|ours)?$/.test(low)) {
        const m = /^(\d+)\s*h/.exec(low);
        tfStr = `${Math.max(1, parseInt(m[1], 10)) * 60}`;
      } else if (/^(\d+)\s*(m|min|mins|minute|minutes)$/.test(low)) {
        const m = /^(\d+)/.exec(low);
        tfStr = `${Math.max(1, parseInt(m[1], 10))}`;
      } else if (low === 'd') {
        tfStr = 'D';
      } else if (low === 'w') {
        tfStr = 'W';
      } else if (rawTf === 'M' || low === 'mo') {
        tfStr = 'M';
      }
    }
    const limit = Math.min(50_000, Math.max(1, Number(opts.limit) || 350));

    const takeWindow = (arr) => (opts.anchor === 'from' && opts.from != null ? arr.slice(0, limit) : arr.slice(-limit));
    const symType = sym.type || inferAssetType(sym.symbolName, sym.description);
    const secMatch = tfStr.match(/^(\d+)S$/i);
    if (secMatch) {
      const intervalMs = Math.max(1000, Number(secMatch[1]) * 1000);
      const wantBars = Math.min(2000, Math.max(80, limit));
      try {
        const histBars = await fetchHistoricalTicks(b, sym, { ...opts, wantBars, intervalMs });
        if (histBars.length) return alignContiguousBars(takeWindow(histBars), intervalMs, sym.symbolName, symType);
      } catch {}
      const buf = b.tickBuffers.get(sym.symbolName) || [];
      return alignContiguousBars(takeWindow(aggregateTicks(buf, intervalMs, sym)), intervalMs, sym.symbolName, symType);
    }

    if (TF_TO_PERIOD[tfStr]) {
      // Use native cTrader H4/H12 directly so 4h/12h fetches 4,000 bars per RPC (~2.5yr) and reaches full broker genesis.
      const period = TF_TO_PERIOD[tfStr];
      const nativeBucketType = period >= 10 ? 'fx_1700' : symType;
      let out = await fetchTrendbarWindow(b, sym, period, { ...opts, limit });
      // Repair missing historical Monthly candles (e.g. Pepperstone/ICM 2022-08, BlackBull USOIL 2026-02)
      // using exact original D1 / H4 broker candles without inventing prices.
      if (period === 14 && out.length >= 2 && opts.anchor !== 'from') {
        out = await repairCtraderMonthlyGaps(b.brokerKey, sym.symbolName, out, async (subTf, wFrom, wTo, wLim) => {
          const p = subTf === '240' ? 10 : 12;
          const req = { limit: wLim, priority: opts.priority || 'urgent' };
          if (wFrom != null) req.from = wFrom;
          if (wTo != null) req.to = wTo;
          return fetchTrendbarWindow(b, sym, p, req).catch(() => []);
        });
        out = out.slice(-limit);
      }
      return alignContiguousBars(out, PERIOD_MS[period], sym.symbolName, nativeBucketType);
    }

    // Handle multi-month / multi-week / multi-day / multi-hour / arbitrary custom minutes natively
    const fxBucketSym = { ...sym, type: 'fx_1700' };
    const mMatch = /^(\d+)M$/.exec(tfStr);
    if (mMatch) {
      const mult = Math.max(1, parseInt(mMatch[1], 10));
      const baseBars = await fetchTrendbarWindow(b, sym, 14, { ...opts, limit: Math.min(1000, limit * mult + mult) });
      return takeWindow(resampleBarsToCalendarMonths(baseBars, mult, fxBucketSym));
    }
    const wMatch = /^(\d+)W$/i.exec(tfStr);
    if (wMatch) {
      const mult = Math.max(1, parseInt(wMatch[1], 10));
      const baseBars = await fetchTrendbarWindow(b, sym, 13, { ...opts, limit: Math.min(2000, limit * mult + mult) });
      return takeWindow(resampleBarsToPeriod(baseBars, mult * 7 * 86_400_000, fxBucketSym));
    }
    const dMatch = /^(\d+)D$/i.exec(tfStr);
    if (dMatch) {
      const mult = Math.max(1, parseInt(dMatch[1], 10));
      const baseBars = await fetchTrendbarWindow(b, sym, 12, { ...opts, limit: Math.min(10_000, limit * mult + mult) });
      return alignContiguousBars(takeWindow(resampleBarsToPeriod(baseBars, mult * 86_400_000, fxBucketSym)), mult * 86_400_000, sym.symbolName, symType);
    }
    const mins = /^\d+$/.test(tfStr) ? parseInt(tfStr, 10) : NaN;
    if (Number.isFinite(mins) && mins > 0) {
      if (mins >= 43200 && mins % 43200 === 0) {
        const mult = mins / 43200;
        const baseBars = await fetchTrendbarWindow(b, sym, 14, { ...opts, limit: Math.min(1000, limit * mult + mult) });
        return takeWindow(resampleBarsToCalendarMonths(baseBars, mult, fxBucketSym));
      }
      if (mins >= 10080 && mins % 10080 === 0) {
        const mult = mins / 10080;
        const baseBars = await fetchTrendbarWindow(b, sym, 13, { ...opts, limit: Math.min(2000, limit * mult + mult) });
        return takeWindow(resampleBarsToPeriod(baseBars, mult * 7 * 86_400_000, fxBucketSym));
      }
      let basePeriod = 1;
      if (mins % 1440 === 0) basePeriod = 12;
      else if (mins % 720 === 0) basePeriod = 11;
      else if (mins % 240 === 0) basePeriod = 10;
      else if (mins % 60 === 0) basePeriod = 9;
      else if (mins % 30 === 0) basePeriod = 8;
      else if (mins % 15 === 0) basePeriod = 7;
      else if (mins % 10 === 0) basePeriod = 6;
      else if (mins % 5 === 0) basePeriod = 5;
      else if (mins % 4 === 0) basePeriod = 4;
      else if (mins % 3 === 0) basePeriod = 3;
      else if (mins % 2 === 0) basePeriod = 2;
      const targetMs = mins * 60_000;
      const factor = Math.max(1, Math.round(targetMs / PERIOD_MS[basePeriod]));
      const reqEnd = opts.to != null && Number.isFinite(Number(opts.to)) ? Number(opts.to) : Date.now();
      const reqFrom = opts.from != null && Number.isFinite(Number(opts.from)) ? Number(opts.from) : null;
      const anchorFrom = opts.anchor === 'from' && reqFrom != null;
      const isLiveCustom = reqFrom == null && (opts.to == null || reqEnd >= Date.now() - Math.max(targetMs * 2, 120_000));

      // Hybrid multi-resolution custom builder + superset RAM cache for slow non-divisible intervals (e.g. 287m, 276m, 185m, 47m)
      if (basePeriod < 7 && mins >= 45) {
        const fromBucket = reqFrom != null ? computeSessionBarBucket(reqFrom, targetMs, sym.symbolName, symType) : null;
        const customCacheKey = isLiveCustom
          ? `${b.brokerKey}:${sym.symbolId}:c${mins}:tail`
          : `${b.brokerKey}:${sym.symbolId}:c${mins}:${reqFrom != null ? `f${Math.floor(reqFrom / Math.max(60_000, targetMs))}` : 'nf'}:${anchorFrom ? 'from' : 'to'}:${Math.floor(reqEnd / Math.max(60_000, targetMs))}:${limit}`;
        const cHit = customBarCache.get(customCacheKey);
        const cAge = cHit ? Date.now() - cHit.at : Infinity;
        const cFreshAge = isLiveCustom ? 15_000 : 300_000;
        const cStaleAge = isLiveCustom ? 180_000 : 600_000;
        const fetchCustomHybrid = (targetLimit) => {
          if (inflightCustomFetches.has(customCacheKey)) return inflightCustomFetches.get(customCacheKey);
          const p = (async () => {
            const effFetchLimit = isLiveCustom ? Math.max(targetLimit, 450) : targetLimit;
            const spanEstBars = reqFrom != null
              ? Math.min(effFetchLimit, Math.max(2, Math.ceil(Math.max(targetMs, reqEnd - reqFrom) / targetMs) + 4))
              : effFetchLimit;
            const totalEstMins = spanEstBars * mins;
            const isDeepHistory = reqFrom != null
              ? reqFrom < Date.now() - 45 * 86_400_000 && reqEnd < Date.now() - 3 * 86_400_000
              : (!isLiveCustom && reqEnd < Date.now() - 45 * 86_400_000);
            const coarsePeriod = (mins >= 180 && (isDeepHistory || totalEstMins > 180_000)) ? 9 : (mins >= 90 ? 7 : 5);
            const coarseFactor = Math.max(1, Math.ceil(targetMs / PERIOD_MS[coarsePeriod]));
            const coarseLimit = Math.min(28_000, spanEstBars * coarseFactor + coarseFactor * 4);
            const nearRecentTail = reqEnd >= Date.now() - 3 * 86_400_000;
            const fineLimit = isDeepHistory || (!isLiveCustom && !nearRecentTail)
              ? 0
              : Math.min(1_200, spanEstBars * factor + factor);

            const coarseOpts = reqFrom != null
              ? { ...opts, from: fromBucket, limit: coarseLimit }
              : { ...opts, limit: coarseLimit };
            let coarseErr = null;
            const [coarseRaw, fineRaw] = await Promise.all([
              fetchTrendbarWindow(b, sym, coarsePeriod, coarseOpts).catch((err) => { coarseErr = err; return []; }),
              fineLimit > 0
                ? fetchTrendbarWindow(b, sym, 1, {
                    to: reqEnd,
                    limit: fineLimit,
                    priority: opts.priority || 'urgent',
                  }).catch(() => [])
                : Promise.resolve([]),
            ]);
            if (coarseErr && (!coarseRaw || !coarseRaw.length) && (!fineRaw || !fineRaw.length)) {
              throw coarseErr;
            }

            let stitchedSubBars = coarseRaw;
            if (Array.isArray(fineRaw) && fineRaw.length > 0 && Array.isArray(coarseRaw) && coarseRaw.length > 0) {
              const firstFineBucket = computeSessionBarBucket(fineRaw[0].time, targetMs, sym.symbolName, symType);
              const nextComplete = fineRaw.find((x) => computeSessionBarBucket(x.time, targetMs, sym.symbolName, symType) > firstFineBucket);
              const splitBucket = nextComplete
                ? computeSessionBarBucket(nextComplete.time, targetMs, sym.symbolName, symType)
                : firstFineBucket;
              const olderCoarse = coarseRaw.filter((x) => computeSessionBarBucket(x.time, targetMs, sym.symbolName, symType) < splitBucket);
              const newerFine = fineRaw.filter((x) => computeSessionBarBucket(x.time, targetMs, sym.symbolName, symType) >= splitBucket);
              stitchedSubBars = [...olderCoarse, ...newerFine];
            } else if (Array.isArray(fineRaw) && fineRaw.length > 0) {
              stitchedSubBars = fineRaw;
            }

            const resampled = resampleBarsToPeriod(stitchedSubBars, targetMs, sym);
            const synced = mergeLiveSpotIntoBars(b, resampled, sym, targetMs, isLiveCustom);
            let aligned = alignContiguousBars(synced, targetMs, sym.symbolName, symType);
            if (reqFrom != null) {
              aligned = aligned.filter((bar) => bar.time >= fromBucket && bar.time <= reqEnd);
            }
            if (aligned.length) {
              putBoundedCache(customBarCache, customCacheKey, { at: Date.now(), bars: aligned, fetchedLimit: effFetchLimit }, CUSTOM_CACHE_MAX, 80_000);
            }
            return aligned;
          })().finally(() => {
            inflightCustomFetches.delete(customCacheKey);
          });
          inflightCustomFetches.set(customCacheKey, p);
          return p;
        };

        const cCovers = Boolean(cHit && (reqFrom != null || cHit.bars.length >= limit));
        if (cCovers && cAge < cFreshAge) {
          return takeWindow(
            alignContiguousBars(
              mergeLiveSpotIntoBars(b, cHit.bars, sym, targetMs, isLiveCustom),
              targetMs, sym.symbolName, symType
            )
          );
        }
        if (isLiveCustom && cCovers && cAge < cStaleAge) {
          void fetchCustomHybrid(Math.max(limit, cHit.fetchedLimit || 450)).catch(() => {});
          return takeWindow(
            alignContiguousBars(
              mergeLiveSpotIntoBars(b, cHit.bars, sym, targetMs, true),
              targetMs, sym.symbolName, symType
            )
          );
        }
        const built = await fetchCustomHybrid(limit);
        return takeWindow(built);
      }

      const baseBars = await fetchTrendbarWindow(b, sym, basePeriod, {
        ...opts,
        limit: Math.min(60_000, limit * factor + factor),
      });
      const customBucketSym = basePeriod >= 10 ? { ...sym, type: 'fx_1700' } : sym;
      const customBucketType = basePeriod >= 10 ? 'fx_1700' : symType;
      const resampled = takeWindow(resampleBarsToPeriod(baseBars, targetMs, customBucketSym));
      const synced = mergeLiveSpotIntoBars(b, resampled, sym, targetMs, isLiveCustom, customBucketType);
      return alignContiguousBars(synced, targetMs, sym.symbolName, symType);
    }

    const fallbackOut = await fetchTrendbarWindow(b, sym, 7, { ...opts, limit });
    return alignContiguousBars(fallbackOut, PERIOD_MS[7], sym.symbolName, symType);
  }

  async function listSymbols(brokerKey = 'pepperstone') {
    const b = await ensureBrokerReady(brokerKey);
    if (!b) return [];
    return b.sortedSymbols.map((s) => ({
      ticker: s.symbolName,
      description: `${s.description} · ${b.brokerTitleShort}`,
      type: s.type,
      digits: s.digits,
      symbolId: s.symbolId,
      broker: b.brokerKey,
      live: true,
    }));
  }

  async function ensureDailyChangeRef(b, sym) {
    const cacheKey = `${b.brokerKey}:${sym.symbolName}`;
    const cached = dailyCloseCache.get(cacheKey);
    if (cached && Date.now() - cached.at < DAILY_REF_TTL_MS) return cached;
    try {
      const rawBars = await fetchTrendbarWindow(b, sym, 12, { limit: 6, priority: 'bg' });
      if (!Array.isArray(rawBars) || !rawBars.length) return null;
      // Drop synthetic flat post-close spot tail appended by mergeLiveSpotIntoBars on UTC rollover
      const bars = rawBars.slice();
      while (
        bars.length >= 2 &&
        Number(bars[bars.length - 1].volume || 0) <= 1 &&
        bars[bars.length - 1].open === bars[bars.length - 1].close &&
        bars[bars.length - 1].high === bars[bars.length - 1].low
      ) {
        bars.pop();
      }
      const lastBar = bars[bars.length - 1];
      const prevBar = bars.length >= 2 ? bars[bars.length - 2] : null;
      const entry = {
        at: Date.now(),
        lastClose: Number(lastBar.close),
        prevClose: prevBar ? Number(prevBar.close) : Number(lastBar.open),
        time: Number(lastBar.time) || Date.now(),
      };
      dailyCloseCache.set(cacheKey, entry);
      return entry;
    } catch {}
    return null;
  }

  async function getQuotes(requestedNames = [], brokerKey = 'pepperstone') {
    const b = await ensureBrokerReady(brokerKey);
    if (!b) return [];
    const targetSyms = [];
    if (requestedNames.length) {
      for (const n of requestedNames) {
        const sym = resolveSymbol(b, n);
        if (sym) targetSyms.push(sym);
      }
      const ids = targetSyms.map((s) => s.symbolId);
      await subscribeBrokerSpots(b, ids);
      if (ids.some((id) => !b.quotes.has(b.symbolsById.get(id)?.symbolName))) {
        await new Promise((r) => setTimeout(r, 400));
      }
    } else {
      for (const s of b.sortedSymbols.slice(0, 15)) targetSyms.push(s);
    }

    await Promise.allSettled(
      targetSyms.slice(0, 25).map(async (sym) => {
        const existing = b.quotes.get(sym.symbolName);
        const existingPct = existing?.changePct != null ? Number(existing.changePct) : null;
        const staleOrRolloverZero =
          !dailyCloseCache.has(`${b.brokerKey}:${sym.symbolName}`) ||
          existingPct == null ||
          (Math.abs(existingPct) < 0.025 && (!existing?.time || Date.now() - Number(existing.time) > 180_000)) ||
          Math.abs(existingPct) < 1e-6;
        const needsBackfill = !existing || !Number.isFinite(Number(existing.price)) || staleOrRolloverZero;
        if (!needsBackfill) return;

        const ref = await ensureDailyChangeRef(b, sym);
        if (!ref) return;
        const digits = inferDigits(sym.symbolName, sym.digits);
        const livePrice = Number.isFinite(Number(existing?.price)) ? Number(existing.price) : ref.lastClose;
        const prevClose = Number.isFinite(ref.prevClose) && ref.prevClose > 0 ? ref.prevClose : null;
        const changePct = prevClose ? Number((((livePrice - prevClose) / prevClose) * 100).toFixed(4)) : existing?.changePct ?? null;
        b.quotes.set(sym.symbolName, {
          symbol: sym.symbolName,
          broker: b.brokerKey,
          symbolId: sym.symbolId,
          bid: existing?.bid ?? livePrice,
          ask: existing?.ask ?? livePrice,
          price: Number(livePrice.toFixed(digits)),
          sessionClose: prevClose ?? existing?.sessionClose ?? null,
          changePct,
          digits,
          time: existing?.time || ref.time,
        });
      })
    );
    return [...b.quotes.values()];
  }

  function getStatus() {
    const cfg = getConfig();
    const list = [];
    for (const b of brokers.values()) {
      list.push({
        brokerKey: b.brokerKey,
        brokerTitleShort: b.brokerTitleShort,
        accountId: b.accountId,
        traderLogin: b.traderLogin,
        isLive: b.isLive,
        connected: b.connected,
        symbolCount: b.sortedSymbols.length,
        quoteCount: b.quotes.size,
        lastTickAt: b.lastTickAt || null,
      });
    }
    const primary = list.find((a) => a.brokerKey === 'pepperstone') || list[0] || null;
    return {
      configured: Boolean(cfg?.clientId && cfg?.clientSecret && (cfg?.accessToken || Object.keys(cfg?.extraTokens || {}).length)),
      connected: list.some((a) => a.connected),
      env: primary?.isLive ? 'live' : cfg?.env || 'demo',
      brokerTitleShort: primary?.brokerTitleShort || 'Pepperstone',
      accountId: primary?.accountId || cfg?.accountId || null,
      traderLogin: primary?.traderLogin || null,
      symbolCount: primary?.symbolCount || 0,
      quoteCount: primary?.quoteCount || 0,
      lastTickAt: primary?.lastTickAt || null,
      lastError: connections.map((c) => c.getLastError()).filter(Boolean).join('; ') || null,
      brokers: list,
    };
  }

  initConnections();

  return {
    listSymbols,
    getBars,
    getQuotes,
    getStatus,
    resolveBroker,
    reconnect: async () => {
      brokers.clear();
      accountToBroker.clear();
      barCache.clear();
      customBarCache.clear();
      initConnections();
    },
  };
}
