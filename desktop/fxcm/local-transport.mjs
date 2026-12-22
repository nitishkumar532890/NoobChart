// Local Mac FXCM transport via compiled FXSession + DemoFeed (Zulu 8 JVM + macOS Keychain).
// Replaces the remote Altare Amsterdam VPS hop so FXCM starts automatically on app launch,
// reads credentials securely via macOS Keychain (never exposed to Node/WebKit), and runs
// all canonicalization, live tick fanout, fair snap polling, and history caching locally.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { historyCache } from './history-cache.mjs';
import { historyRanges } from './ranges.mjs';
import { repairMonths, monthIndex } from './altare-months.mjs';
import { canonicalizeBars, isLiveTailStale, isWeekendClosedUtc } from './canonical-bars.mjs';

const SEEDS = ['EURUSD', 'XAUUSD', 'BTCUSD', 'USOIL'];
const STEPS = { '1': 1, '2': 2, '3': 3, '5': 5, '15': 15, '30': 30, '60': 60, '120': 120, '240': 240, D: 1440, W: 10080, M: 43200 };
const DEFAULT_FXCM_DIR = join(homedir(), 'Library/Application Support/NoobChart-Worker2/FXCM');

export function createLocalTransport(enabled = false, { fxcmDir = DEFAULT_FXCM_DIR } = {}) {
  const binPath = join(fxcmDir, 'FXSession');
  const symbols = new Map();
  const quotes = new Map();
  const watches = new Set();
  const requests = new Map();
  const liveBySymbol = new Map();
  const lastSymSnap = new Map();
  const archive = historyRanges({ budget: 130_000 });
  const pendingBarQueue = [];
  const dailyWindows = new Map();

  let child = null;
  let phase = enabled ? (existsSync(binPath) ? 'connecting' : 'unpaired') : 'offline';
  let seq = 0;
  let id = 0;
  let closing = false;
  let failures = 0;
  let retry = null;
  let watchdog = null;
  let warming = null;
  let snapTimer = null;
  let lastClientTickPoll = 0;
  let lastSnapSent = 0;
  let activeSymbols = new Set();
  let queue = [];
  let running = false;

  const key = (s) => String(s || '').replaceAll('/', '').toUpperCase();

  const cache = historyCache({
    fetchPage,
    expireOnRollover: true,
    quote: (s) => watches.has(s) && quotes.get(s),
    isStaleLive: (rows, tf, ticker, ts) => isLiveTailStale(rows, tf, ts, ticker),
  });

  function maybeSnapQuotes(urgentSymbols = null) {
    if (closing || !child || phase !== 'ready' || !watches.size) return;
    const now = Date.now();
    if (isWeekendClosedUtc(now)) return;
    const idle = now - lastClientTickPoll > 6000;
    const hasUrgent = Array.isArray(urgentSymbols) && urgentSymbols.length > 0;
    if (!hasUrgent && now - lastSnapSent < (idle ? 4000 : 500)) return;
    lastSnapSent = now;
    const src = hasUrgent
      ? urgentSymbols
      : idle
        ? SEEDS
        : activeSymbols.size
          ? [...activeSymbols]
          : [...watches].slice(-24);
    const names = src
      .filter((t) => {
        if (!watches.has(t) || !symbols.has(t)) return false;
        if (now - (lastSymSnap.get(t) || 0) < 550) return false;
        return now - (quotes.get(t)?.time || 0) >= 800;
      })
      .sort((a, b) => (lastSymSnap.get(a) || 0) - (lastSymSnap.get(b) || 0))
      .slice(0, 12);
    if (names.length) {
      for (const t of names) lastSymSnap.set(t, now);
      try {
        child.stdin.write('snap ' + names.map((t) => symbols.get(t).name).join(' ') + '\n');
      } catch {}
    }
  }

  function watch(ticker) {
    if (!symbols.has(ticker) || phase !== 'ready' || !child) return;
    if (watches.delete(ticker)) {
      watches.add(ticker);
      return;
    }
    if (watches.size >= 50) {
      let oldest = null;
      for (const cand of watches) {
        if (!activeSymbols.has(cand)) {
          oldest = cand;
          break;
        }
      }
      if (!oldest) oldest = watches.values().next().value;
      watches.delete(oldest);
      try {
        child.stdin.write('unwatch ' + symbols.get(oldest).name + '\n');
      } catch {}
    }
    watches.add(ticker);
    try {
      child.stdin.write('watch ' + symbols.get(ticker).name + '\n');
    } catch {}
  }

  function drainBarQueue() {
    while (requests.size < 12 && pendingBarQueue.length && child && phase === 'ready') {
      const item = pendingBarQueue.shift();
      item.start();
    }
  }

  function finish(k, complete = false) {
    const job = requests.get(k);
    if (!job) return;
    clearTimeout(job.timer);
    requests.delete(k);
    const rawRows = complete
      ? [...job.rows.values()].filter((b) => !job.to || b.time <= job.to).sort((a, b) => a.time - b.time)
      : [];
    const rows = canonicalizeBars(rawRows, job.tf, job.ticker, {
      stripStaleFlatTail: job.to === 0,
      refPrice: quotes.get(job.ticker)?.bid || 0,
    });
    const staleLive = job.to === 0 && isLiveTailStale(rows, job.tf, Date.now(), job.ticker);
    const safe = job.to > 0 && job.to < Date.now() - (job.tf === 'M' ? 32 * 86_400_000 : STEPS[job.tf] * 60_000);
    if (!staleLive) archive.put(job.ticker + '|' + job.tf, rows, safe ? job.to : 0);
    if (job.to === 0 && rows.length) {
      const lastBar = rows.at(-1);
      const now = Date.now();
      const prevQ = quotes.get(job.ticker);
      if (lastBar && Number.isFinite(lastBar.close) && lastBar.close > 0 && now - lastBar.time < 120_000 && (!prevQ || now - prevQ.time > 6000)) {
        const synth = { ticker: job.ticker, time: now, bid: lastBar.close, ask: lastBar.close, seq: ++seq, fromBar: true };
        quotes.set(job.ticker, synth);
        let ring = liveBySymbol.get(job.ticker);
        if (!ring) {
          ring = [];
          liveBySymbol.set(job.ticker, ring);
        }
        ring.push(synth);
        if (ring.length > 200) ring.splice(0, ring.length - 160);
      }
    }
    job.resolve(rows);
  }

  function fetchPage(ticker, tf, to) {
    if (!child || phase !== 'ready') return Promise.resolve([]);
    const dispatch = (resolve) => {
      const n = String(++id);
      requests.set(n, {
        ticker,
        tf,
        to,
        resolve: (rows) => {
          resolve(rows);
          drainBarQueue();
        },
        rows: new Map(),
        timer: setTimeout(() => {
          finish(n);
          drainBarQueue();
        }, 16_000),
      });
      try {
        child.stdin.write(['bars', symbols.get(ticker).name, tf, to, n].join(' ') + '\n');
      } catch {
        finish(n);
        drainBarQueue();
      }
    };
    if (requests.size >= 12) {
      if (pendingBarQueue.length >= 24) return Promise.resolve([]);
      return new Promise((resolve) => {
        pendingBarQueue.push({
          start() {
            if (!child || phase !== 'ready') {
              resolve([]);
              return;
            }
            dispatch(resolve);
          },
        });
      });
    }
    return new Promise(dispatch);
  }

  async function page(ticker, tf, to, depth = 300, interactive = false) {
    const k = ticker + '|' + tf;
    const closed = to > 0 && to < Date.now() - (tf === 'M' ? 32 * 86_400_000 : STEPS[tf] * 60_000);
    if (closed) {
      const hit = archive.read(k, to, depth);
      if (hit.length >= 300) return hit;
    }
    const first = cache.page(ticker, tf, to);
    if (interactive && closed && depth >= 600 && Number(tf) <= 60 && requests.size <= 4) {
      const jobs = [];
      for (let i = 1; i <= 3 && i * 300 < depth; i++) {
        const cursor = to - i * 300 * STEPS[tf] * 60_000;
        if (cursor <= 0 || archive.read(k, cursor, 300).length >= 300) continue;
        jobs.push(cache.page(ticker, tf, cursor));
      }
      if (jobs.length) {
        let timer;
        await first;
        await Promise.race([Promise.all(jobs), new Promise((done) => { timer = setTimeout(done, 300); })]);
        clearTimeout(timer);
      }
    }
    const rows = await first;
    if (!rows.length || rows.length >= depth) return rows;
    const older = archive.read(k, rows[0].time - 1, depth - rows.length);
    return older.concat(rows);
  }

  function enqueue(symbol, tf, to, left, priority) {
    if (left <= 0 || queue.length >= 48 || !symbols.has(symbol)) return;
    const k = symbol + '|' + tf;
    if (to) {
      const cached = archive.read(k, to, left);
      if (cached.length >= left) return;
      if (cached.length) {
        to = cached[0].time - 1;
        left -= cached.length;
      }
    }
    if (queue.some((x) => x.k === k && x.to === to)) return;
    queue[priority ? 'unshift' : 'push']({ symbol, tf, to, left, k });
    if (!running) {
      running = true;
      warming = setTimeout(next, 160);
      warming.unref?.();
    }
  }

  async function next() {
    if (closing || phase !== 'ready') {
      running = false;
      return;
    }
    if (!requests.size && queue.length) {
      const current = child;
      const { symbol, tf, to, left } = queue.shift();
      const rows = await page(symbol, tf, to, Math.min(6000, left));
      if (current !== child) return;
      if (rows.length && (!to || rows[0].time <= to)) {
        enqueue(symbol, tf, rows[0].time - 1, left - rows.length, false);
      }
    }
    if (queue.length) {
      warming = setTimeout(next, 250);
      warming.unref?.();
    } else {
      running = false;
    }
  }

  function prime() {
    clearTimeout(warming);
    queue = [];
    running = false;
    for (const tf of ['1', '15', 'D', '5', '60', '240', '30', 'M', 'W', '120']) {
      for (const symbol of ['XAUUSD', 'USOIL', 'EURUSD', 'BTCUSD']) {
        enqueue(symbol, tf, 0, ['M', 'W', 'D'].includes(tf) ? 300 : symbol === 'XAUUSD' ? 2700 : 1200, false);
      }
    }
  }

  async function monthSource(ticker) {
    const t = Date.now();
    const old = dailyWindows.get(ticker);
    if (old && old.child === child && t - old.at < 600_000 && monthIndex(old.at) === monthIndex(t)) return old.rows;
    const current = child;
    const rows = await page(ticker, 'D', 0, 300);
    if (rows.length && current === child) {
      if (dailyWindows.size >= 24) dailyWindows.delete(dailyWindows.keys().next().value);
      dailyWindows.set(ticker, { rows, at: t, child });
    }
    return rows;
  }

  function receive(line) {
    const [type, s, ...v] = line.trim().split(' ');
    if (type === 'authorized') phase = 'loading';
    if (type === 'symbol' && /^[a-z0-9./_-]+$/i.test(s)) {
      const ticker = key(s);
      symbols.set(ticker, { ticker, name: s, digits: Math.min(10, Math.max(0, Number(v[0]) || 0)) });
    }
    if (type === 'ready') {
      phase = 'ready';
      failures = 0;
      clearTimeout(watchdog);
      for (const ticker of SEEDS) watch(ticker);
      prime();
      clearInterval(snapTimer);
      snapTimer = setInterval(maybeSnapQuotes, 500);
      snapTimer.unref?.();
    }
    if (type === 'disconnected' && phase === 'ready') {
      phase = 'disconnected';
      try { child?.stdin.end('quit\n'); } catch {}
    }
    if (type === 'keychain-error') phase = 'keychain-error';
    if (type === 'error') phase = 'session-failed';
    if (type === 'unavailable' || type === 'watch-notice') watches.delete(key(s));
    if (type === 'tick') {
      const ticker = key(s);
      const [time, bid, ask] = v.map(Number);
      const prev = quotes.get(ticker);
      if (!symbols.has(ticker) || !(time > 0 && time <= Date.now() + 2500 && bid > 0 && ask >= bid) ||
          (prev && (time < prev.time || (time === prev.time && bid === prev.bid && ask === prev.ask)))) {
        return;
      }
      const tick = { ticker, time, bid, ask, seq: ++seq };
      quotes.set(ticker, tick);
      cache.onTick(tick);
      let ring = liveBySymbol.get(ticker);
      if (!ring) {
        ring = [];
        liveBySymbol.set(ticker, ring);
      }
      ring.push(tick);
      if (ring.length > 200) ring.splice(0, ring.length - 160);
    }
    if (type === 'bar' && requests.has(s)) {
      const [time, open, high, low, close, volume] = v.map(Number);
      if (time > 0 && time <= Date.now() + 2500 && low > 0 && low <= Math.min(open, close) && high >= Math.max(open, close)) {
        requests.get(s).rows.set(time, { time, open, high, low, close, volume: Math.max(0, volume || 0) });
      }
    }
    if (type === 'end') finish(s, true);
  }

  function start() {
    if (!enabled || closing || child) return;
    if (!existsSync(binPath)) {
      phase = 'unpaired';
      return;
    }
    phase = 'connecting';
    watches.clear();
    liveBySymbol.clear();
    quotes.clear();
    symbols.clear();
    cache.clear();
    child = spawn(binPath, [], {
      cwd: fxcmDir,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { HOME: homedir(), PATH: '/usr/bin:/bin' },
    });
    child.stdin.on('error', () => {});
    child.on('error', () => { phase = 'launch-failed'; });
    createInterface({ input: child.stdout }).on('line', receive);
    watchdog = setTimeout(() => {
      try { child?.kill('SIGTERM'); } catch {}
    }, 65_000);
    watchdog.unref?.();
    const proc = child;
    proc.once('close', () => {
      clearTimeout(watchdog);
      clearTimeout(warming);
      clearInterval(snapTimer);
      if (child === proc) child = null;
      for (const k of [...requests.keys()]) finish(k);
      while (pendingBarQueue.length) {
        const item = pendingBarQueue.shift();
        item.start();
      }
      if (closing) return;
      if (phase === 'keychain-error' || phase === 'session-failed') {
        retry = setTimeout(start, 900_000);
        retry.unref?.();
        return;
      }
      phase = 'disconnected';
      failures++;
      retry = setTimeout(start, Math.min(120_000, 5000 * 2 ** Math.min(failures, 5)));
      retry.unref?.();
    });
  }

  async function query(p) {
    const ticker = String(p.symbol || '').toUpperCase();
    const status = { phase, count: symbols.size };
    if (p.op === 'symbols') return { ...status, symbols: [...symbols.values()] };
    if (p.op === 'ticks') {
      lastClientTickPoll = Date.now();
      const wanted = new Set(String(p.symbol || '').split(',').slice(0, 24).filter(Boolean));
      if (wanted.size) activeSymbols = wanted;
      const urgent = [];
      for (const t of wanted) {
        watch(t);
        const q = quotes.get(t);
        if (!q || Date.now() - q.time >= 6000) urgent.push(t);
      }
      maybeSnapQuotes(urgent.length ? urgent : null);
      const since = Number.isFinite(Number(p.since)) ? Math.max(0, Number(p.since)) : 0;
      const cutoff = Date.now() - 60_000;
      const ticks = [];
      for (const t of wanted) {
        const ring = liveBySymbol.get(t);
        if (!ring) continue;
        for (let i = ring.length - 1; i >= 0; i--) {
          const q = ring[i];
          if (q.seq <= since || q.time <= cutoff) break;
          ticks.push(q);
        }
      }
      ticks.sort((a, b) => a.seq - b.seq);
      return { ...status, seq, quotes: [...wanted].map((t) => quotes.get(t)).filter(Boolean), ticks };
    }
    if (p.op !== 'bars' || phase !== 'ready' || !symbols.has(ticker) || !Object.hasOwn(STEPS, p.tf)) return status;
    watch(ticker);
    const base = ['2', '3'].includes(p.tf) ? '1' : p.tf;
    const to = Math.max(0, Math.min(Date.now(), Math.trunc(Number(p.to) || 0)));
    const depth = Math.min(2400, Math.max(300, Math.trunc(Number(p.depth) || 300)));
    const mult = base === p.tf ? 1 : Number(p.tf);
    const daily = p.tf === 'M' && !to ? monthSource(ticker) : null;
    let rows = await page(ticker, base, to, depth * mult + mult - 1, true);
    if (!to && !['D', 'W', 'M'].includes(p.tf) && isLiveTailStale(rows, base, Date.now(), ticker) && requests.size < 9) {
      for (const offMs of [1500, 65_000, 185_000]) {
        const alt = await page(ticker, base, Date.now() - offMs, depth * mult + mult - 1, true);
        if (alt.length >= 20 && !isLiveTailStale(alt, base, Date.now(), ticker)) {
          rows = alt;
          break;
        }
        if (alt.length > 0 && alt.at(-1).time > (rows.at(-1)?.time || 0)) rows = alt;
      }
    }
    if (base !== p.tf && rows.length) {
      const cutoff = Date.now() + 9000;
      for (let i = 0; i < Number(p.tf) && Date.now() < cutoff; i++) {
        if (rows.length >= Number(p.tf) * 300 + Number(p.tf) - 1) break;
        const cursor = rows[0].time - 1;
        const earlier = (await page(ticker, base, cursor)).filter((b) => b.time <= cursor);
        if (!earlier.length) break;
        rows = earlier.concat(rows);
      }
    }
    if (rows.length && depth > 300 && p.tf !== 'M' && p.tf !== 'W') {
      enqueue(ticker, base, rows[0].time - 1, to ? 2400 : ['1', '5', '15'].includes(base) ? 3600 : 1200, true);
    }
    const bars = [];
    for (const b of rows) {
      if (to && b.time > to) continue;
      if (base === p.tf) {
        bars.push(b);
        continue;
      }
      const ms = STEPS[p.tf] * 60_000;
      const time = Math.floor(b.time / ms) * ms;
      const last = bars.at(-1);
      if (last?.time === time) {
        last.high = Math.max(last.high, b.high);
        last.low = Math.min(last.low, b.low);
        last.close = b.close;
        last.volume += b.volume;
      } else {
        bars.push({ ...b, time });
      }
    }
    if (mult > 1 && bars.length > 1 && bars[0].time < rows[0].time) bars.shift();
    let out = bars.slice(-depth);
    if (daily && out.length >= 2) out = repairMonths(out, await daily).slice(-depth);
    return { ...status, bars: out };
  }

  start();

  return {
    query,
    getPhase: () => phase,
    isAvailable: () => existsSync(binPath),
    close() {
      closing = true;
      clearTimeout(warming);
      clearInterval(snapTimer);
      clearTimeout(retry);
      clearTimeout(watchdog);
      const proc = child;
      child = null;
      if (proc) {
        try { proc.stdin.end('quit\n'); } catch {}
        const killer = setTimeout(() => {
          try { proc.kill('SIGTERM'); } catch {}
        }, 1200);
        killer.unref?.();
      }
      archive.clear();
      cache.clear();
    },
  };
}
