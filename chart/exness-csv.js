import { timeframeToMs } from './custom-tf-providers.js';
import { accountDatasetDatabase, loadAccountDatasets, syncAccountDataset } from '../workspace-cloud.mjs';

const DB_NAME = 'chart_exness_datasets_v1';
const STORE_NAME = 'datasets';
const MINUTE_MS = 60_000;
const TIMEFRAME_MINUTES = {
  '1': 1, '2': 2, '3': 3, '5': 5, '15': 15, '30': 30, '45': 45,
  '60': 60, '120': 120, '180': 180, '240': 240,
  D: 1440, '1D': 1440, W: 10080, '1W': 10080, M: 43200, '1M': 43200,
};

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(accountDatasetDatabase(DB_NAME), 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'ticker' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function parseTimestampMs(raw) {
  const s = String(raw || '').trim().replace(/^"|"$/g, '');
  if (!s) return NaN;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const num = Number(s);
    if (!Number.isFinite(num)) return NaN;
    return num < 1e12 ? Math.round(num * 1000) : Math.round(num);
  }
  const iso = s.includes('T') ? s : s.replace(' ', 'T');
  const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`;
  const parsed = Date.parse(withZone);
  return Number.isFinite(parsed) ? parsed : Date.parse(s);
}

function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if ((ch === ',' || ch === ';') && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

/**
 * Parse Exness Tick History CSV ("Exness","XAUUSD","2026-11-28 00:00:00.123Z",bid,ask)
 * OR standard OHLCV CSV (time,open,high,low,close[,volume]).
 */
export function parseMarketCsv(text, fallbackTicker = 'XAUUSD') {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (!lines.length) throw new Error('CSV file is empty.');

  const firstCols = splitCsvLine(lines[0]).map((c) => c.toLowerCase().replace(/^"|"$/g, ''));
  let startIdx = 0;
  let mode = 'auto';
  let colMap = null;

  if (firstCols.some((c) => ['timestamp', 'time', 'date', 'datetime', 'bid', 'open', 'close'].includes(c))) {
    startIdx = 1;
    if (firstCols.includes('bid')) {
      mode = 'ticks';
      colMap = {
        symbol: firstCols.indexOf('symbol'),
        time: firstCols.indexOf('timestamp') >= 0 ? firstCols.indexOf('timestamp') : firstCols.indexOf('time'),
        bid: firstCols.indexOf('bid'),
        ask: firstCols.indexOf('ask'),
      };
    } else if (firstCols.includes('open') && firstCols.includes('close')) {
      mode = 'ohlc';
      colMap = {
        time: Math.max(firstCols.indexOf('time'), firstCols.indexOf('timestamp'), firstCols.indexOf('date'), firstCols.indexOf('datetime')),
        open: firstCols.indexOf('open'),
        high: firstCols.indexOf('high'),
        low: firstCols.indexOf('low'),
        close: firstCols.indexOf('close'),
        volume: firstCols.indexOf('volume') >= 0 ? firstCols.indexOf('volume') : firstCols.indexOf('tick_volume'),
      };
    }
  }

  let detectedTicker = fallbackTicker.toUpperCase().replace(/[^A-Z0-9._-]/g, '') || 'CUSTOM';
  const ticks = [];
  const baseBars = [];

  for (let i = startIdx; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    if (cols.length < 3) continue;

    if (mode === 'auto') {
      if (cols[0].toLowerCase().includes('exness') && cols.length >= 5) {
        mode = 'ticks';
        colMap = { symbol: 1, time: 2, bid: 3, ask: 4 };
      } else if (cols.length >= 5 && Number.isFinite(Number(cols[1])) && Number.isFinite(Number(cols[4]))) {
        mode = 'ohlc';
        colMap = { time: 0, open: 1, high: 2, low: 3, close: 4, volume: cols.length > 5 ? 5 : -1 };
      } else if (cols.length >= 3 && Number.isFinite(Number(cols[1])) && Number.isFinite(Number(cols[2]))) {
        mode = 'ticks';
        colMap = { symbol: -1, time: 0, bid: 1, ask: 2 };
      } else {
        continue;
      }
    }

    if (mode === 'ticks') {
      if (colMap.symbol >= 0 && cols[colMap.symbol]) {
        const sym = cols[colMap.symbol].replace(/^"|"$/g, '').trim().toUpperCase();
        if (sym && i === startIdx) detectedTicker = sym;
      }
      const time = parseTimestampMs(cols[colMap.time]);
      const bid = Number(cols[colMap.bid]);
      const ask = colMap.ask >= 0 ? Number(cols[colMap.ask]) : bid;
      if (!Number.isFinite(time) || !Number.isFinite(bid)) continue;
      const mid = Number.isFinite(ask) ? (bid + ask) / 2 : bid;
      ticks.push({ time, price: mid, bid, ask: Number.isFinite(ask) ? ask : bid });
    } else if (mode === 'ohlc') {
      const time = parseTimestampMs(cols[colMap.time]);
      const open = Number(cols[colMap.open]);
      const high = Number(cols[colMap.high]);
      const low = Number(cols[colMap.low]);
      const close = Number(cols[colMap.close]);
      const volume = colMap.volume >= 0 ? Number(cols[colMap.volume]) : undefined;
      if (![time, open, high, low, close].every(Number.isFinite)) continue;
      baseBars.push({
        time,
        open,
        high: Math.max(high, open, close),
        low: Math.min(low, open, close),
        close,
        ...(Number.isFinite(volume) ? { volume } : {}),
      });
    }
  }

  if (mode === 'ticks' && ticks.length) {
    ticks.sort((a, b) => a.time - b.time);
    const minuteBars = aggregateTicksToBars(ticks, MINUTE_MS);
    const retainedTicks = ticks.length > 120_000 ? ticks.slice(-120_000) : ticks;
    return {
      ticker: detectedTicker,
      sourceKind: 'exness-ticks',
      description: `${detectedTicker} · Exness Tick History (${ticks.length.toLocaleString()} ticks)`,
      baseBars: minuteBars,
      ticks: retainedTicks,
    };
  }

  if (mode === 'ohlc' && baseBars.length) {
    baseBars.sort((a, b) => a.time - b.time);
    const deduped = [];
    for (const bar of baseBars) {
      if (deduped.length && deduped[deduped.length - 1].time === bar.time) {
        deduped[deduped.length - 1] = bar;
      } else {
        deduped.push(bar);
      }
    }
    return {
      ticker: detectedTicker,
      sourceKind: 'ohlc-csv',
      description: `${detectedTicker} · Imported OHLC CSV (${deduped.length.toLocaleString()} bars)`,
      baseBars: deduped,
      ticks: [],
    };
  }

  throw new Error('Could not recognize Exness Tick CSV or OHLCV CSV columns.');
}

function aggregateTicksToBars(ticks, intervalMs) {
  const bars = [];
  let current = null;
  for (const t of ticks) {
    const bucket = Math.floor(t.time / intervalMs) * intervalMs;
    if (!current || current.time !== bucket) {
      if (current) bars.push(current);
      current = {
        time: bucket,
        open: t.price,
        high: t.price,
        low: t.price,
        close: t.price,
        volume: 1,
      };
    } else {
      if (t.price > current.high) current.high = t.price;
      if (t.price < current.low) current.low = t.price;
      current.close = t.price;
      current.volume += 1;
    }
  }
  if (current) bars.push(current);
  return bars;
}

export function resampleBars(baseBars, timeframe) {
  if (!baseBars?.length) return [];
  const mins = TIMEFRAME_MINUTES[timeframe] || Number(timeframe) || 60;
  const intervalMs = mins * MINUTE_MS;
  if (baseBars.length >= 2) {
    const nativeDiff = baseBars[1].time - baseBars[0].time;
    if (intervalMs <= nativeDiff) {
      return baseBars;
    }
  }
  const out = [];
  let cur = null;
  for (const b of baseBars) {
    const bucket = Math.floor(b.time / intervalMs) * intervalMs;
    if (!cur || cur.time !== bucket) {
      if (cur) out.push(cur);
      cur = { ...b, time: bucket };
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      if (b.volume != null) cur.volume = (cur.volume || 0) + b.volume;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Generate a realistic Exness-format XAUUSD tick history CSV sample (last ~6 hours, ~2400 ticks)
 * so the user can test Exness tick import + tick-by-tick Replay immediately.
 */
export function buildExnessDemoTickCsv() {
  const now = Date.now();
  const start = Math.floor((now - 6 * 3600_000) / MINUTE_MS) * MINUTE_MS;
  const rows = ['"Exness","Symbol","Timestamp","Bid","Ask"'];
  let price = 3668.40;
  for (let i = 0; i < 2160; i++) {
    const ts = new Date(start + i * 10_000).toISOString();
    const wave = Math.sin(i / 45) * 0.45 + Math.cos(i / 17) * 0.28 + Math.sin(i * 1.7) * 0.19;
    price = Math.max(3610, price + wave * 0.35);
    const bid = price.toFixed(2);
    const ask = (price + 0.24).toFixed(2);
    rows.push(`"Exness","XAUUSD","${ts}",${bid},${ask}`);
  }
  return rows.join('\n');
}

export class ExnessCsvStore {
  constructor() {
    this.datasets = new Map();
    this.readyPromise = this.loadAll();
  }

  async loadAll() {
    try {
      const db = await openDb();
      const items = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
      for (const item of items) {
        this.datasets.set(item.ticker, item);
      }
    } catch {
      // Fallback to in-memory only if IndexedDB is unavailable.
    }
    for (const record of await loadAccountDatasets()) {
      if (record?.ticker) this.datasets.set(record.ticker, record);
    }
    return this.datasets;
  }

  async saveDataset(dataset) {
    this.datasets.set(dataset.ticker, dataset);
    let localSaved = false;
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(dataset);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      localSaved = true;
    } catch {
      // Keep in-memory copy even if persistence fails.
    }
    await syncAccountDataset(dataset, localSaved);
    return dataset;
  }

  getDataset(ticker) {
    return this.datasets.get(String(ticker || '').toUpperCase());
  }

  listDatasets() {
    return [...this.datasets.values()];
  }
}

export function createExnessProvider(store) {
  return {
    info() {
      return {
        name: 'Exness CSV / Local',
        supportedTimeframes: ['1S', '5S', '15S', '30S', '1', '2', '3', '5', '15', '30', '60', '240', 'D', 'W'],
      };
    },
    async listSymbols() {
      await store.readyPromise;
      return store.listDatasets().map((ds) => ({
        ticker: ds.ticker,
        description: ds.description,
        type: 'forex',
      }));
    },
    async getSymbolInfo(ticker) {
      await store.readyPromise;
      const ds = store.getDataset(ticker);
      return {
        ticker: ticker.toUpperCase(),
        description: ds?.description || `${ticker} · Exness CSV`,
        type: 'forex',
        timezone: 'Etc/UTC',
        session: '24x7',
        volume: Boolean(ds?.baseBars?.[0]?.volume != null),
      };
    },
    async getBars(ticker, timeframe, { from, to, limit = 500 } = {}) {
      await store.readyPromise;
      const ds = store.getDataset(ticker);
      if (!ds) return [];
      const intervalMs = timeframeToMs(timeframe);
      const bars = (intervalMs < MINUTE_MS && ds.ticks?.length)
        ? aggregateTicksToBars(ds.ticks, intervalMs)
        : resampleBars(ds.baseBars, timeframe);
      return bars.filter((b) => {
        if (from != null && b.time < from) return false;
        if (to != null && b.time > to) return false;
        return true;
      }).slice(-Math.max(limit, 1));
    },
    getTicksForBar(ticker, bar, end) {
      const ds = store.getDataset(ticker);
      if (!ds?.ticks?.length) return null;
      const matched = [];
      for (const t of ds.ticks) {
        if (t.time >= bar.time && t.time < end) {
          matched.push({ price: t.price, volume: 1 });
        } else if (t.time >= end) {
          break;
        }
      }
      return matched.length ? matched : null;
    },
  };
}
