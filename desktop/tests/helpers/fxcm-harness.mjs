// Loads desktop/macos/fxcm-provider.js in a vm context with a controllable clock, fake timers,
// a mocked `window.__ncNativeCall`, fake Vela chart cells and a fake Vela cache store.
//
// Usage with node:test:
//   import { createFxcmHarness } from './helpers/fxcm-harness.mjs';
//   const h = await createFxcmHarness({
//     now: Date.UTC(2026, 11, 22, 16, 30),
//     series: { 'XAUUSD:240': rows },                       // served by the built-in `bars` handler
//     cells: [{ symbol: 'FXCM:XAUUSD', timeframe: '240', bars: rows }],
//   });
//   await h.provider.getBars('XAUUSD', '240', {});
//   const sub = h.subscribeCell(h.cells[0]);                 // Vela-like applyBar on every emit
//   h.ticks.push({ ticker: 'XAUUSD', bid: 2650.5 });
//   await h.timers.runPoll();                                // runs the timer scheduled by schedule()
//   h.timers.poll.delay;                                     // next poll delay
//   await h.tick(1500);                                      // advance the clock and run due non-poll timers
//
// Guarantees:
// - The only file read is the provider source. No credentials or key files are read.
// - The vm context has no Node globals (`process`, `require`, real timers). `fetch`,
//   `XMLHttpRequest`, `WebSocket` and `EventSource` are stubs that record the attempt and throw.
// - `console` inside the provider is recorded in `h.logs` and never printed.
// - Objects recorded by spies are structured clones, so `assert.deepStrictEqual` works across realms.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const PROVIDER_URL = new URL('../../macos/fxcm-provider.js', import.meta.url);
let cachedSource = null;

export function providerSource() {
  if (cachedSource === null) cachedSource = readFileSync(PROVIDER_URL, 'utf8');
  return cachedSource;
}

export const DEFAULT_SYMBOLS = Object.freeze([
  Object.freeze({ ticker: 'XAUUSD', name: 'XAU/USD', digits: 2 }),
  Object.freeze({ ticker: 'EURUSD', name: 'EUR/USD', digits: 5 }),
  Object.freeze({ ticker: 'USOIL', name: 'USOIL', digits: 3 }),
]);

// Copies a value into this realm (vm objects have their own prototypes).
export function plain(value) {
  if (value === undefined || value === null || typeof value !== 'object') return value;
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
}

export function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const macrotask = () => new Promise(resolve => setImmediate(resolve));

export async function settle(rounds = 3) {
  for (let i = 0; i < rounds; i++) await macrotask();
}

const tickerOf = symbol => String(symbol || '').toUpperCase().replace(/^FXCM:/, '');
const isNativeFn = fn => {
  try {
    return /\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(fn));
  } catch {
    return false;
  }
};

function createClock(start) {
  let now = start;
  let perf = 1000;
  return {
    now: () => now,
    perfNow: () => perf,
    // Wall clock jumps; performance.now() only moves forward.
    set(ms) {
      if (ms > now) perf += ms - now;
      now = ms;
      return now;
    },
    advance(ms) {
      now += ms;
      perf += Math.max(0, ms);
      return now;
    },
    setPerf(ms) { perf = ms; },
    msIntoMinute: () => ((now % 60000) + 60000) % 60000,
    // Moves to `ms` milliseconds into the current minute (forward or backward).
    setMinuteOffset(ms) { return this.set(Math.floor(now / 60000) * 60000 + ms); },
  };
}

function createTimers(clock, { pollName, autoYield }) {
  let nextId = 1;
  let pollFn = null;
  let pollTimer = null;
  const pending = new Map();
  const pollDelays = [];
  const log = [];

  const view = t => t && { id: t.id, kind: t.kind, delay: t.delay, dueAt: t.dueAt, createdAt: t.createdAt, name: t.name, interval: t.interval };
  const matches = (t, filter) => {
    if (filter === undefined || filter === null) return true;
    if (typeof filter === 'number') return t.delay === filter;
    if (typeof filter === 'function') return Boolean(filter(view(t)));
    return false;
  };
  const sorted = list => list.sort((a, b) => a.dueAt - b.dueAt || a.id - b.id);

  function add(cb, ms, args, interval) {
    if (typeof cb !== 'function') return 0;
    const delay = Math.max(0, Number(ms) || 0);
    const id = nextId++;
    if (!pollFn && cb.name === pollName) pollFn = cb;
    const kind = cb === pollFn ? 'poll' : autoYield && !interval && isNativeFn(cb) ? 'yield' : 'other';
    const t = { id, kind, cb, args, delay, interval: interval ? delay : 0, createdAt: clock.now(), dueAt: clock.now() + delay, name: cb.name || '', runs: 0 };
    pending.set(id, t);
    log.push({ id, kind, delay, at: clock.now(), name: t.name });
    if (log.length > 500) log.shift();
    if (kind === 'poll') {
      pollTimer = t;
      pollDelays.push(delay);
    } else if (kind === 'yield') {
      // `await new Promise(r => setTimeout(r, ms))` inside the provider: release it on the next
      // macrotask so provider awaits never deadlock on the fake clock.
      setImmediate(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        t.runs++;
        cb(...args);
      });
    }
    return id;
  }

  function clear(id) {
    pending.delete(id);
    if (pollTimer?.id === id) pollTimer = null;
  }

  async function run(t) {
    if (!pending.has(t.id)) return undefined;
    pending.delete(t.id);
    if (pollTimer === t) pollTimer = null;
    if (t.interval > 0) {
      t.dueAt += t.interval;
      pending.set(t.id, t);
    }
    t.runs++;
    return await t.cb(...t.args);
  }

  function earliest(pred) {
    let best = null;
    for (const t of pending.values()) {
      if (t.kind === 'yield' || !pred(t)) continue;
      if (!best || t.dueAt < best.dueAt || (t.dueAt === best.dueAt && t.id < best.id)) best = t;
    }
    return best;
  }

  const api = {
    // vm-side functions
    setTimeout: (cb, ms, ...args) => add(cb, ms, args, false),
    clearTimeout: clear,
    setInterval: (cb, ms, ...args) => add(cb, ms, args, true),
    clearInterval: clear,

    get pollCaptured() { return Boolean(pollFn); },
    // Pending poll timer scheduled by the provider's schedule(), or null.
    get poll() { return view(pollTimer); },
    // Every delay ever passed to schedule(), oldest first.
    get pollDelays() { return pollDelays.slice(); },
    get log() { return log.slice(); },
    pending: () => sorted([...pending.values()]).map(view),
    // Pending non-poll timers (reconcile, stale heal, warm queue, ...). `filter` is a delay or a predicate.
    others: filter => sorted([...pending.values()].filter(t => t.kind === 'other' && matches(t, filter))).map(view),

    // Runs the provider's poll() once. Clears the pending poll timer first, like the timer firing.
    // `advance: true` moves the clock to the timer's due time before running it.
    async runPoll({ advance = false } = {}) {
      if (!pollFn) throw new Error('fxcm-harness: poll timer not captured; schedule() must call setTimeout(poll, ms)');
      const t = pollTimer;
      if (t) {
        if (advance && t.dueAt > clock.now()) clock.set(t.dueAt);
        clear(t.id);
      }
      await pollFn();
    },
    // Runs every pending non-poll timer that matches `filter` once, in due order. Returns the count.
    async runOthers(filter) {
      const list = sorted([...pending.values()].filter(t => t.kind === 'other' && matches(t, filter)));
      for (const t of list) await run(t);
      return list.length;
    },
    // Runs the first pending non-poll timer that matches `filter`. Throws when none matches.
    async runOther(filter) {
      const [t] = sorted([...pending.values()].filter(x => x.kind === 'other' && matches(x, filter)));
      if (!t) throw new Error('fxcm-harness: no pending timer matches ' + String(filter));
      return await run(t);
    },
    // Runs timers already due at the current clock time, including ones they schedule.
    async runDue({ includePoll = false, limit = 1000 } = {}) {
      let n = 0;
      for (; n < limit; n++) {
        const t = earliest(x => x.dueAt <= clock.now() && (includePoll || x.kind !== 'poll'));
        if (!t) break;
        await run(t);
        await macrotask();
      }
      return n;
    },
    // Advances the clock by `ms`, running each due timer at its own due time.
    async tick(ms, { includePoll = false, limit = 10000 } = {}) {
      const end = clock.now() + Math.max(0, ms);
      let n = 0;
      for (; n < limit; n++) {
        const t = earliest(x => x.dueAt <= end && (includePoll || x.kind !== 'poll'));
        if (!t) break;
        if (t.dueAt > clock.now()) clock.set(t.dueAt);
        await run(t);
        await macrotask();
      }
      if (clock.now() < end) clock.set(end);
      return n;
    },
  };
  return api;
}

function createIdle(clock, enabled) {
  let nextId = 1;
  const callbacks = new Map();
  return {
    enabled,
    request(cb, opts) {
      const id = nextId++;
      callbacks.set(id, { id, cb, opts: plain(opts ?? null), at: clock.now() });
      return id;
    },
    cancel(id) { callbacks.delete(id); },
    get pending() { return [...callbacks.values()].map(({ id, opts, at }) => ({ id, opts, at })); },
    // Runs the idle callbacks queued so far. Callbacks queued while flushing wait for the next flush.
    async flush({ timeRemaining = 50, didTimeout = false } = {}) {
      const list = [...callbacks.values()];
      for (const item of list) {
        if (!callbacks.has(item.id)) continue;
        callbacks.delete(item.id);
        await item.cb({ didTimeout, timeRemaining: () => timeRemaining });
      }
      return list.length;
    },
  };
}

function createNetworkGuard() {
  const attempts = [];
  const blocked = name => {
    const fn = function (...args) {
      attempts.push({ api: name, target: typeof args[0] === 'string' ? args[0] : String(args[0]?.url || '') });
      throw new Error('fxcm-harness: network access is disabled (' + name + ')');
    };
    return fn;
  };
  return {
    attempts,
    globals: {
      fetch: blocked('fetch'),
      XMLHttpRequest: blocked('XMLHttpRequest'),
      WebSocket: blocked('WebSocket'),
      EventSource: blocked('EventSource'),
    },
  };
}

function createNative(clock, { handler, symbols, series }) {
  const calls = [];
  const errors = [];
  const handlers = new Map();
  const seriesMap = new Map();
  const state = { phase: 'ready', tickSeq: 0, ticks: [] };

  const seriesKey = (symbol, tf) => tickerOf(symbol) + ':' + String(tf);
  for (const [key, rows] of Object.entries(series || {})) {
    const [symbol, tf] = key.split(':');
    seriesMap.set(seriesKey(symbol, tf), plain(rows));
  }

  function ticksResponse(p) {
    const since = Number(p.since) || 0;
    const wanted = new Set(String(p.symbol || '').split(',').map(tickerOf).filter(Boolean));
    const ticks = state.ticks.filter(t => t.seq > since && wanted.has(t.ticker)).sort((a, b) => a.seq - b.seq);
    const latest = new Map();
    for (const t of state.ticks) {
      if (!wanted.has(t.ticker)) continue;
      const cur = latest.get(t.ticker);
      if (!cur || t.seq > cur.seq) latest.set(t.ticker, t);
    }
    return { phase: state.phase, seq: state.tickSeq, ticks, quotes: [...latest.values()] };
  }

  // Same window semantics as the existing custom-timeframe test: to, from, anchor, limit.
  function barsResponse(p) {
    const rows = seriesMap.get(seriesKey(p.symbol, p.tf)) || [];
    const to = Number(p.to) || 0;
    const from = Number(p.from) || 0;
    const lim = Number(p.limit) || 300;
    let out = rows;
    if (to > 0) out = out.filter(b => b.time <= to);
    if (from > 0 && p.anchor === 'from') return { phase: state.phase, bars: out.filter(b => b.time >= from).slice(0, lim) };
    if (from > 0) out = out.filter(b => b.time >= from);
    return { phase: state.phase, bars: out.slice(-lim) };
  }

  function builtin(op, p) {
    if (op === 'symbols') return { phase: state.phase, symbols: plain(symbols) };
    if (op === 'ticks') return ticksResponse(p);
    if (op === 'bars' || op === 'warm') return barsResponse(p);
    throw new Error('fxcm-harness: unexpected native op "' + op + '"');
  }

  async function call(channel, payload, timeoutMs) {
    const params = plain(payload) || {};
    const rec = { channel, op: params.op, params, timeoutMs, at: clock.now() };
    calls.push(rec);
    try {
      if (channel !== 'fxcm') throw new Error('fxcm-harness: unexpected native channel "' + channel + '"');
      let res;
      const custom = handlers.get(params.op);
      if (custom) res = await custom(params, rec);
      if (res === undefined && handler) res = await handler(params, rec);
      if (res === undefined) res = builtin(params.op, params);
      return plain(res);
    } catch (err) {
      errors.push({ op: params.op, message: String(err?.message || err) });
      throw err;
    }
  }

  return {
    call,
    calls,
    errors,
    get phase() { return state.phase; },
    set phase(v) { state.phase = v; },
    // Overrides one op. Return undefined from the handler to fall back to the default handler.
    respond(op, fn) {
      if (fn) handlers.set(op, fn);
      else handlers.delete(op);
    },
    ops: op => calls.filter(c => c.op === op),
    clear() { calls.length = 0; errors.length = 0; },
    series: {
      set(symbol, tf, rows) { seriesMap.set(seriesKey(symbol, tf), plain(rows)); },
      get(symbol, tf) { return plain(seriesMap.get(seriesKey(symbol, tf))); },
      delete(symbol, tf) { seriesMap.delete(seriesKey(symbol, tf)); },
    },
    ticks: {
      // Adds a tick to the built-in `ticks` op. Defaults: ask = bid, time = clock now, seq = next.
      push({ ticker, bid, ask = bid, time = clock.now(), seq } = {}) {
        const s = Number.isFinite(seq) ? seq : state.tickSeq + 1;
        state.tickSeq = Math.max(state.tickSeq, s);
        const t = { ticker: tickerOf(ticker), bid, ask, time, seq: s };
        state.ticks.push(t);
        if (state.ticks.length > 2000) state.ticks.splice(0, state.ticks.length - 2000);
        return plain(t);
      },
      get seq() { return state.tickSeq; },
      set seq(v) { state.tickSeq = v; },
      get list() { return plain(state.ticks); },
      clear() { state.ticks.length = 0; },
    },
  };
}

function createStore() {
  const raw = { series: new Map(), coveredFrom: new Map(), retain() {} };
  const key = (symbol, tf) => 'fxcm|' + tickerOf(symbol) + '|' + String(tf);
  return {
    raw,
    key,
    seed(symbol, tf, bars) {
      const k = key(symbol, tf);
      const rows = plain(bars);
      raw.series.set(k, rows);
      if (rows.length) raw.coveredFrom.set(k, rows[0].time);
      return k;
    },
    get: (symbol, tf) => plain(raw.series.get(key(symbol, tf))),
  };
}

function createCell(spec, index, clock) {
  const symbol = 'FXCM:' + tickerOf(spec.symbol || 'XAUUSD');
  const renderer = { __ncInteractionUntil: 0, wrapper: null };
  const interacting = () => clock.perfNow() < (renderer.__ncInteractionUntil || 0);
  const setBarSeriesCalls = [];
  const notifyCalls = [];
  const healGapCalls = [];
  let canHealValue = spec.canHeal ?? true;
  const orchestrator = {
    live: spec.live ?? true,
    healing: Boolean(spec.healing),
    switchingMarket: Boolean(spec.switchingMarket),
    rawBars: plain(spec.bars || []),
    canHeal: () => canHealValue,
    setBarSeries(bars, opts) {
      setBarSeriesCalls.push({ bars: plain(bars), opts: plain(opts ?? null), at: clock.now(), interacting: interacting() });
      this.rawBars = plain(bars);
    },
    notifySessionsBars(cause) {
      notifyCalls.push({ cause, at: clock.now(), interacting: interacting() });
    },
    healGap(time) {
      healGapCalls.push({ time, at: clock.now() });
      return spec.healGap ? spec.healGap(time) : undefined;
    },
  };
  const chart = {
    market: { symbol, timeframe: String(spec.timeframe ?? '1') },
    replay: { state: { active: Boolean(spec.replay) } },
    orchestrator,
    renderer,
  };
  // One literal so the getters stay live (Object.assign would snapshot them).
  const cell = {
    id: spec.id ?? 'cell-' + (index + 1),
    chart,
    orchestrator,
    renderer,
    setBarSeriesCalls,
    notifyCalls,
    healGapCalls,
    applied: [],
    ignored: [],
    get canHealValue() { return canHealValue; },
    set canHealValue(v) { canHealValue = Boolean(v); },
    get ticker() { return tickerOf(chart.market.symbol); },
    get timeframe() { return chart.market.timeframe; },
    get bars() { return plain(orchestrator.rawBars); },
    get interacting() { return interacting(); },
    // Vela-like live update: replace the last bar, append a newer one, ignore an older one.
    applyBar(bar) {
      const b = plain(bar);
      const rows = orchestrator.rawBars;
      const last = rows.at(-1);
      if (!last || b.time > last.time) rows.push(b);
      else if (b.time === last.time) rows[rows.length - 1] = b;
      else {
        cell.ignored.push(b);
        return false;
      }
      cell.applied.push(b);
      return true;
    },
    // Opens the interaction window like chart-runtime.js (performance.now() + 300 by default).
    interact(ms = 300) { renderer.__ncInteractionUntil = clock.perfNow() + ms; },
    endInteraction() { renderer.__ncInteractionUntil = 0; },
    setReplay(active) { chart.replay.state.active = Boolean(active); },
    clearSpies() {
      setBarSeriesCalls.length = 0;
      notifyCalls.length = 0;
      healGapCalls.length = 0;
      cell.applied.length = 0;
      cell.ignored.length = 0;
    },
  };
  return cell;
}

function createLocalStorage(entries) {
  const map = new Map(Object.entries(entries || {}).map(([k, v]) => [k, String(v)]));
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
    clear: () => { map.clear(); },
    key: i => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  };
}

function stubElement() {
  return {
    dataset: {},
    style: { cssText: '', setProperty() {}, removeProperty() {} },
    innerHTML: '',
    textContent: '',
    title: '',
    setAttribute() {},
    getAttribute() { return null; },
    after() {},
    remove() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
}

/**
 * Creates a provider harness. Options:
 * - now: initial wall clock (ms). Default: the real Date.now() at creation.
 * - symbols: catalog for the built-in `symbols` op. Default: DEFAULT_SYMBOLS.
 * - series: { 'TICKER:tf': rows } for the built-in `bars`/`warm` ops.
 * - native: (params, record) => response | Promise | undefined. Runs before the built-ins;
 *   undefined falls back to them. Per-op overrides: h.native.respond(op, fn).
 * - cells: [{ symbol, timeframe, bars, live, replay, healing, switchingMarket, canHeal, healGap, id }].
 * - tierConfig: object exposed as window.__ncDeviceTier.config (default: no device tier).
 * - idle: false omits window.requestIdleCallback (default: controllable fake).
 * - random: replaces Math.random inside the provider (jitter) with this function.
 * - localStorage: { key: value } entries; omitted by default (provider sees no localStorage).
 * - windowProps: extra window properties (for example __ncWatchlistCtrl or __ncW2Calendar).
 * - autoYield: release `await new Promise(r => setTimeout(r, ms))` waits immediately (default true).
 * - source: provider source text (default: desktop/macos/fxcm-provider.js).
 * - boot: run the first poll so the catalog loads and the provider registers (default true).
 */
export async function createFxcmHarness(options = {}) {
  const {
    now = Date.now(),
    symbols = DEFAULT_SYMBOLS,
    series = {},
    native: handler = null,
    cells: cellSpecs = [],
    tierConfig = null,
    idle: idleEnabled = true,
    random = null,
    localStorage: storageEntries = null,
    windowProps = {},
    autoYield = true,
    source = providerSource(),
    boot = true,
    pollName = 'poll',
  } = options;

  const clock = createClock(now);
  const timers = createTimers(clock, { pollName, autoYield });
  const idle = createIdle(clock, idleEnabled);
  const network = createNetworkGuard();
  const native = createNative(clock, { handler, symbols, series });
  const store = createStore();
  const logs = [];
  const providers = new Map();
  const cells = [];

  const workspace = {
    feed: {
      registerProvider(id, p) { providers.set(id, p); },
      cache: { store: store.raw },
    },
    cells: () => cells.map(c => ({ id: c.id, chart: c.chart })),
    get active() { return cells[0] ? { id: cells[0].id, chart: cells[0].chart } : null; },
  };

  const document = Object.assign(new EventTarget(), {
    hidden: false,
    visibilityState: 'visible',
    readyState: 'complete',
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => stubElement(),
  });

  const vmPerformance = { now: () => clock.perfNow() };
  class HarnessDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(clock.now());
      else super(...args);
    }
    static now() { return clock.now(); }
  }
  const raf = cb => timers.setTimeout(() => cb(clock.perfNow()), 16);
  const vmConsole = Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map(level =>
    [level, (...args) => { logs.push({ level, args: args.map(a => (typeof a === 'string' ? a : String(a))) }); }]));

  const window = Object.assign(new EventTarget(), {
    __NC_DESKTOP__: true,
    __ncActiveWorkspace: workspace,
    __ncNativeCall: native.call,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    requestAnimationFrame: raf,
    cancelAnimationFrame: timers.clearTimeout,
    performance: vmPerformance,
    ...network.globals,
  });
  if (idleEnabled) {
    window.requestIdleCallback = (cb, opts) => idle.request(cb, opts);
    window.cancelIdleCallback = id => idle.cancel(id);
  }
  if (tierConfig) window.__ncDeviceTier = { tier: tierConfig.tier ?? 'custom', config: Object.freeze({ ...tierConfig }) };
  Object.assign(window, windowProps);

  const context = {
    window,
    document,
    location: { pathname: '/chart' },
    navigator: { userAgent: 'fxcm-harness' },
    Date: HarnessDate,
    Intl,
    performance: vmPerformance,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    requestAnimationFrame: raf,
    cancelAnimationFrame: timers.clearTimeout,
    queueMicrotask,
    structuredClone,
    console: vmConsole,
    Event,
    EventTarget,
    ...network.globals,
  };
  if (idleEnabled) {
    context.requestIdleCallback = window.requestIdleCallback;
    context.cancelIdleCallback = window.cancelIdleCallback;
  }
  if (storageEntries) context.localStorage = createLocalStorage(storageEntries);
  if (random) context.Math = Object.create(Math, { random: { value: random } });

  const addCell = spec => {
    const cell = createCell(spec, cells.length, clock);
    cells.push(cell);
    return cell;
  };
  for (const spec of cellSpecs) addCell(spec);

  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'fxcm-provider.js' });
  if (!timers.pollCaptured) {
    throw new Error('fxcm-harness: provider did not schedule its poll timer at mount');
  }

  const subscribe = (symbol, tf, { cell = null, onBar = null } = {}) => {
    const provider = providers.get('fxcm');
    if (!provider) throw new Error('fxcm-harness: provider is not registered yet (call boot())');
    const received = [];
    const stop = provider.subscribe(tickerOf(symbol), String(tf), bar => {
      const b = plain(bar);
      received.push(b);
      cell?.applyBar(b);
      onBar?.(b);
    });
    return { received, stop };
  };

  const h = {
    window,
    document,
    context,
    source,
    clock,
    timers,
    native,
    ticks: native.ticks,
    series: native.series,
    store,
    idle,
    network,
    logs,
    providers,
    cells,
    workspace,
    plain,
    settle,
    get provider() { return providers.get('fxcm') || null; },
    // Pure helpers exposed by the fixed provider (undefined on the unfixed provider).
    get pure() { return window.__ncFxcmPure; },
    addCell,
    async boot() {
      await timers.runPoll();
      await settle(1);
      if (!providers.get('fxcm')) throw new Error('fxcm-harness: provider did not register on the first poll');
      return h;
    },
    subscribe,
    subscribeCell: (cell, opts = {}) => subscribe(cell.ticker, cell.timeframe, { ...opts, cell }),
    tick: (ms, opts) => timers.tick(ms, opts),
    setHidden(hidden) {
      document.hidden = Boolean(hidden);
      document.visibilityState = hidden ? 'hidden' : 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    },
    setTierConfig(cfg) {
      if (cfg) window.__ncDeviceTier = { tier: cfg.tier ?? 'custom', config: Object.freeze({ ...cfg }) };
      else delete window.__ncDeviceTier;
    },
    debug: () => plain(window.__w2fxDebug?.fxcm?.()),
  };

  if (boot) await h.boot();
  return h;
}
