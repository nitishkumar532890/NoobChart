// Sync test environment for chart/global-sync.js (task 1.8 of .kiro/specs/p0-history-gaps-replay-sync):
// fake browser windows with Web Storage, cross-window `storage` events, `location`, CustomEvent
// dispatch, timers and a fake clock, so the live module and the frozen legacy copy
// (desktop/tests/fixtures/p0-legacy/chart/global-sync.js) can run side by side in one Node process.
//
// Usage with node:test:
//   import { createSyncEnv, importGlobalSync, installer } from './helpers/sync-env.mjs';
//   import { loadLegacyGlobalSync } from './helpers/p0-legacy.mjs';
//   const env = createSyncEnv({
//     storage: { nc_w2_enable_all_sync_v1: '1', nc_w2_global_drawings_v1: '0' }, // seeds the store, no events
//     windows: [{}, { search: '?nc_win=w2' }],          // main window and a second Mac window, same origin
//   });
//   t.after(() => env.dispose());
//   const [a, b] = env.windows;
//   const gsA = await importGlobalSync(env, { window: a });   // chart/global-sync.js?case=N, bound to `a`
//   const gsB = await importGlobalSync(env, { window: b });
//   gsA.setGlobalSyncEnabled(true);
//   env.flush();                                              // delivers the queued `storage` events
//   gsB.isGlobalSyncEnabled();                                // true (mirrored through the master key)
//   env.advance(24);                                          // fake clock: runs the timers due by then
//   const old = await loadLegacyGlobalSync({ install: installer(env, { window: b }) });
//   assert.deepEqual(env.missingReads(), []);                 // the module used only provided globals
//
// What chart/global-sync.js uses (live file and legacy copy are identical at task 1.8):
// - At import: `Date.now()` and `Math.random()` (window instance id), `globalThis.__ncSyncGuardInstalled`
//   (read once: desktop mode), `typeof window`, `typeof BroadcastChannel`, `window.addEventListener('storage')`,
//   and it writes `globalThis.__ncRunAsGlobalSyncApply`.
// - Later, on every call: `window.location.search` / `.origin`, `window.localStorage.getItem/setItem`,
//   `window.dispatchEvent(new CustomEvent(type, { detail }))`, `window.setTimeout/clearTimeout` (24 ms
//   drawings debounce), bare `queueMicrotask` (pulse fallback), `Date.now()`, `BroadcastChannel`, and
//   in openNewNoobChartWindow `window.webkit?.messageHandlers?.ncDesktop`, `window.__ncDesktopNewWindow`
//   and `window.open`. Intrinsics: URL, URLSearchParams, JSON, Map, Set, Math.
// - Never used: sessionStorage, document, navigator, StorageEvent, top-level location/localStorage,
//   fetch, WebSocket. `window` is read lazily on every call; only the guard flag is captured at import.
//
// Model:
// - Origins and stores. Each window has an origin from its URL. The default is
//   https://www.noobchart.com/chart, which the Mac app loads in every window (NoobChartApp.swift:810,
//   :1011) with one shared WKWebsiteDataStore.default() (:184). Windows of the same origin share one
//   backing store but each has its own Storage object; windows of another origin get a separate store.
//   Separate envs share nothing.
// - Web Storage (HTML "Web storage"): keys and values go through String() (a Symbol throws TypeError),
//   getItem returns null for a missing key, key(i) and length follow insertion order, and missing
//   arguments throw TypeError. setItem, removeItem and clear change the shared store at once and queue
//   one `storage` event (StorageEvent: key, oldValue, newValue, url = the writer's location.href,
//   storageArea = the receiver's Storage) for every OTHER open window of the same origin. Nothing is
//   queued when setItem stores the same value, removeItem misses or clear finds the store empty.
//   Not modeled: quotas, named-property access (localStorage.foo), sessionStorage.
// - Delivery is manual and deterministic; nothing runs on Node's real event loop. `flush()` runs queued
//   microtasks and tasks (storage events, and whatever they queue) until idle, without moving the clock.
//   `advance(ms)` also runs every timer due within `ms`, in due order, setting the fake clock to each
//   due time. `settle()` advances through every pending timer. Closing a window drops its timers and
//   the events still queued for it. Errors thrown by timers and microtasks are rethrown by the call
//   that ran them; errors in event listeners surface through Node's EventTarget (uncaught exception).
// - Binding. Node ES modules share one globalThis, and global-sync.js reads `window` lazily, so
//   installing a window on globalThis would make every instance read whichever window was installed
//   last. Instead, a module.registerHooks() load hook adds a one-line prelude to a global-sync.js URL
//   that has a pending binding:
//     import { takeBinding } from '<this file>'; const { window, self, globalThis, ... } = takeBinding(import.meta.url);
//   It shadows the names in SCOPE_NAMES with the bound window's values, so each instance resolves
//   `window`, `globalThis` and those bare names to its own window, as in a WebView where
//   window === globalThis. The prelude sits on line 1 without a newline, so stack line numbers stay
//   right (columns on line 1 shift). The real globalThis is never modified. The hook is registered
//   while an env is alive and deregistered by the last dispose().
//   Trade-offs: the module source gets that prelude (the file on disk is untouched); bare names in
//   SCOPE_NAMES are fixed at import (a later `win.BroadcastChannel = X` changes `window.BroadcastChannel`
//   but not the bare name); bare names outside SCOPE_NAMES (URL, JSON, ...) are Node's own;
//   module.registerHooks is a release-candidate API (also used by p0-legacy.test.mjs).
// - Strictness. The module sees `window`, `self` and `globalThis` as a Proxy of its window that records
//   reads of missing properties (missingReads(), except KNOWN_PROBES, which are feature probes the env
//   may leave absent) and property writes (writes()). Bare browser names are checked statically by
//   scanGlobals() / uncoveredGlobals(). fetch, WebSocket, XMLHttpRequest and EventSource are blockers
//   that record the attempt (blocked()) and fail. BroadcastChannel is an own property set to undefined
//   unless `props` supplies one, so no real channel keeps the process alive.
// - `__ncSyncGuardInstalled` models only the flag that desktop/macos/sync-guard.js sets before the
//   page scripts run on /chart in the Mac app (sync-guard.js:10-12). With `syncGuard: false` the
//   property is absent, as in the web build. The guard's Storage, fetch and BroadcastChannel
//   interception is not modeled.
// - Safety: this helper reads no files, opens no network connections and installs no globals.
import module from 'node:module';
import { loadLegacyGlobalSync } from './p0-legacy.mjs';

const SELF_URL = import.meta.url;
const INTERNAL = Symbol('sync-env internals');
// Captured at load: Node defines some web globals as lazy accessors that turn into data properties on
// first read, which would otherwise change globalThis descriptors while a test runs.
const NodeCustomEvent = globalThis.CustomEvent;

export const GLOBAL_SYNC_URL = new URL('../../../chart/global-sync.js', import.meta.url);
export const DEFAULT_ORIGIN = 'https://www.noobchart.com';
export const DEFAULT_PATH = '/chart';
export const DEFAULT_NOW = Date.UTC(2026, 0, 5, 15, 0, 0);
const MAX_STEPS = 100_000;

/** Names the bound module resolves to its own window (shadowed by the prelude). */
export const SCOPE_NAMES = Object.freeze([
  'window', 'self', 'globalThis',
  'localStorage', 'sessionStorage', 'location', 'document', 'navigator',
  'addEventListener', 'removeEventListener', 'dispatchEvent',
  'CustomEvent', 'StorageEvent', 'BroadcastChannel',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'Date',
  'fetch', 'WebSocket', 'XMLHttpRequest', 'EventSource',
]);
const SELF_NAMES = new Set(['window', 'self', 'globalThis']);

/** Bare browser names that scanGlobals() looks for. Names outside SCOPE_NAMES would reach Node's globals. */
export const BROWSER_GLOBALS = Object.freeze([
  ...SCOPE_NAMES.filter((name) => !SELF_NAMES.has(name)),
  'open', 'opener', 'history', 'requestAnimationFrame', 'cancelAnimationFrame', 'matchMedia', 'getComputedStyle',
  'indexedDB', 'caches', 'performance', 'crypto', 'structuredClone', 'Storage', 'MessageChannel', 'Worker', 'Notification',
]);

/** Window properties the module probes for and the env may leave absent; reading them is not a gap. */
export const KNOWN_PROBES = Object.freeze(['__ncSyncGuardInstalled', 'webkit', '__ncDesktopNewWindow']);

export const NETWORK_APIS = Object.freeze(['fetch', 'WebSocket', 'XMLHttpRequest', 'EventSource']);

// ---------------------------------------------------------------------------------------------
// Web platform pieces
// ---------------------------------------------------------------------------------------------

/** The `storage` event of the HTML spec. */
export class StorageEvent extends Event {
  #key;
  #oldValue;
  #newValue;
  #url;
  #storageArea;

  constructor(type, init = {}) {
    super(type, init);
    this.#key = init.key ?? null;
    this.#oldValue = init.oldValue ?? null;
    this.#newValue = init.newValue ?? null;
    this.#url = init.url === undefined ? '' : String(init.url);
    this.#storageArea = init.storageArea ?? null;
  }

  get key() { return this.#key; }
  get oldValue() { return this.#oldValue; }
  get newValue() { return this.#newValue; }
  get url() { return this.#url; }
  get storageArea() { return this.#storageArea; }
}

function toDOMString(value) {
  if (typeof value === 'symbol') throw new TypeError('Cannot convert a Symbol value to a string');
  return String(value);
}

function requireArgs(method, args, count) {
  if (args.length < count) {
    throw new TypeError(`Failed to execute '${method}' on 'Storage': ${count} argument${count > 1 ? 's' : ''} required, but only ${args.length} present.`);
  }
}

/** One window's localStorage object over a store shared by the windows of its origin. */
export class SyncEnvStorage {
  #store;
  #notify;

  constructor({ store, notify }) {
    this.#store = store;
    this.#notify = notify;
  }

  get length() {
    return this.#store.size;
  }

  key(...args) {
    requireArgs('key', args, 1);
    const index = Number(args[0]) >>> 0;
    if (index >= this.#store.size) return null;
    let i = 0;
    for (const key of this.#store.keys()) if (i++ === index) return key;
    return null;
  }

  getItem(...args) {
    requireArgs('getItem', args, 1);
    const key = toDOMString(args[0]);
    return this.#store.has(key) ? this.#store.get(key) : null;
  }

  setItem(...args) {
    requireArgs('setItem', args, 2);
    const key = toDOMString(args[0]);
    const value = toDOMString(args[1]);
    const oldValue = this.#store.has(key) ? this.#store.get(key) : null;
    if (oldValue === value) return;
    this.#store.set(key, value);
    this.#notify(key, oldValue, value);
  }

  removeItem(...args) {
    requireArgs('removeItem', args, 1);
    const key = toDOMString(args[0]);
    if (!this.#store.has(key)) return;
    const oldValue = this.#store.get(key);
    this.#store.delete(key);
    this.#notify(key, oldValue, null);
  }

  clear() {
    if (this.#store.size === 0) return;
    this.#store.clear();
    this.#notify(null, null, null);
  }

  get [Symbol.toStringTag]() {
    return 'Storage';
  }
}

/** A fake window. EventTarget methods are bound own properties, so `event.target` is this object. */
class SyncEnvWindow extends EventTarget {
  constructor() {
    super();
    for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent']) {
      Object.defineProperty(this, name, {
        value: EventTarget.prototype[name].bind(this),
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
  }
}

function makeLocation(href) {
  const u = new URL(href);
  return Object.freeze({
    href: u.href,
    origin: u.origin,
    protocol: u.protocol,
    host: u.host,
    hostname: u.hostname,
    port: u.port,
    pathname: u.pathname,
    search: u.search,
    hash: u.hash,
    toString() { return u.href; },
  });
}

// ---------------------------------------------------------------------------------------------
// Module binding (load hook)
// ---------------------------------------------------------------------------------------------

let hooks = null;
let liveEnvs = 0;
let caseCounter = 0;
let pendingBinding = null;
const urlBindings = new Map();

const PRELUDE = `import { takeBinding as __ncSyncEnvTakeBinding } from ${JSON.stringify(SELF_URL)}; const { ${SCOPE_NAMES.join(', ')} } = __ncSyncEnvTakeBinding(import.meta.url);`;

function isGlobalSyncUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'file:' && u.pathname.endsWith('/chart/global-sync.js');
  } catch {
    return false;
  }
}

function loadHook(url, context, nextLoad) {
  const result = nextLoad(url, context);
  let binding = urlBindings.get(url);
  if (!binding && pendingBinding && isGlobalSyncUrl(url)) {
    binding = pendingBinding;
    pendingBinding = null;
    urlBindings.set(url, binding);
  }
  if (!binding || binding.loaded) return result;
  if (result.format !== 'module') {
    throw new Error(`sync-env: ${url} loaded as ${result.format}, expected an ES module`);
  }
  const source = typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8');
  if (source.startsWith('#!')) throw new Error(`sync-env: ${url} starts with a hashbang; the prelude cannot go on line 1`);
  binding.loaded = true;
  return { ...result, source: PRELUDE + source };
}

function ensureHooks() {
  if (hooks) return;
  if (typeof module.registerHooks !== 'function') {
    throw new Error('sync-env: module.registerHooks is not available in this Node version');
  }
  hooks = module.registerHooks({ load: loadHook });
}

/** True while at least one env is alive (the load hook is registered). */
export function hooksActive() {
  return hooks !== null;
}

/**
 * Internal: called by the prelude of a bound module instance. Returns the scope object for
 * `import.meta.url` once; throws for a URL without a binding.
 */
export function takeBinding(url) {
  const binding = urlBindings.get(url);
  if (!binding || binding.taken) throw new Error(`sync-env: no window binding for ${url}`);
  urlBindings.delete(url);
  binding.taken = true;
  binding.url = url;
  binding.owner[INTERNAL].noteTaken(binding);
  return binding.scope;
}

function internals(env) {
  const api = env?.[INTERNAL];
  if (!api) throw new TypeError('sync-env: expected an env from createSyncEnv()');
  return api;
}

// ---------------------------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------------------------

/**
 * Creates an isolated set of fake windows.
 *
 * Options:
 * - `origin`: default origin for windows opened without `url` (default https://www.noobchart.com).
 * - `storage`: entries seeded into the default origin's store before any window opens (no events).
 *   A null or undefined value leaves the key absent.
 * - `now`: start of the fake clock in ms (default 2026-01-05T15:00:00Z).
 * - `syncGuard`: default `__ncSyncGuardInstalled` for windows (default true, the Mac app).
 * - `windows`: windows opened at creation, as `openWindow` options (default one main window).
 *
 * `openWindow({ url, path, search, hash, label, syncGuard, props })`: `url` (absolute) wins over
 * `path` (default /chart), `search` (string or object of params) and `hash` on the default origin.
 * `label` defaults to the `nc_win` param or 'main' (made unique with #2, #3, ...). `props` are
 * assigned to the window last, for example `{ webkit, __ncDesktopNewWindow, BroadcastChannel }`.
 */
export function createSyncEnv({ origin = DEFAULT_ORIGIN, storage = {}, now = DEFAULT_NOW, syncGuard = true, windows = [{}] } = {}) {
  const defaultOrigin = new URL(origin).origin;
  const stores = new Map();
  const all = [];
  const states = new Map();
  const labels = new Set();
  const micro = [];
  const tasks = [];
  let timers = [];
  let timerSeq = 0;
  let clock = Number(now);
  let running = false;
  let steps = 0;
  let disposed = false;
  const errors = [];
  const missing = new Map();
  const written = new Map();
  const blockedLog = [];
  const openedLog = [];
  const boundList = [];

  if (!Number.isFinite(clock)) throw new TypeError('sync-env: `now` must be a finite number of ms');

  class EnvDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(clock);
      else super(...args);
    }

    static now() {
      return clock;
    }
  }

  const assertLive = () => {
    if (disposed) throw new Error('sync-env: this env was disposed');
  };

  const storeFor = (o) => {
    if (!stores.has(o)) stores.set(o, new Map());
    return stores.get(o);
  };

  const count = (map, label, prop) => {
    const key = `${label}\0${prop}`;
    map.set(key, (map.get(key) || 0) + 1);
  };

  const listCounts = (map) => [...map].map(([key, n]) => {
    const [window, prop] = key.split('\0');
    return { window, prop, count: n };
  });

  const uniqueLabel = (base) => {
    let name = base;
    for (let i = 2; labels.has(name); i++) name = `${base}#${i}`;
    labels.add(name);
    return name;
  };

  const step = () => {
    steps += 1;
    if (steps > MAX_STEPS) throw new Error(`sync-env: the event loop did not go idle after ${MAX_STEPS} callbacks`);
  };

  const call = (fn, args = []) => {
    try {
      fn(...args);
    } catch (err) {
      errors.push(err);
    }
  };

  const drainMicrotasks = () => {
    let n = 0;
    while (micro.length) {
      step();
      call(micro.shift());
      n += 1;
    }
    return n;
  };

  const runTasks = () => {
    let n = drainMicrotasks();
    while (tasks.length) {
      step();
      call(tasks.shift());
      n += 1 + drainMicrotasks();
    }
    return n;
  };

  const nextTimer = (limit) => {
    let best = null;
    for (const t of timers) {
      if (t.due > limit) continue;
      if (!best || t.due < best.due || (t.due === best.due && t.id < best.id)) best = t;
    }
    return best;
  };

  const runTimersUntil = (limit) => {
    let n = runTasks();
    for (;;) {
      const t = nextTimer(limit);
      if (!t) break;
      step();
      timers = timers.filter((x) => x !== t);
      clock = Math.max(clock, t.due);
      call(t.fn, t.args);
      n += 1 + runTasks();
    }
    return n;
  };

  const cycle = (body) => {
    assertLive();
    if (running) throw new Error('sync-env: flush(), advance() and settle() cannot run inside an env callback');
    running = true;
    steps = 0;
    let n;
    try {
      n = body();
    } catch (err) {
      errors.length = 0;
      throw err;
    } finally {
      running = false;
    }
    if (errors.length) {
      const list = errors.splice(0);
      throw list.length === 1 ? list[0] : new AggregateError(list, 'sync-env: env callbacks threw');
    }
    return n;
  };

  const broadcast = (writer, key, oldValue, newValue) => {
    const from = states.get(writer);
    const url = from.location.href;
    for (const win of all) {
      const st = states.get(win);
      if (win === writer || st.closed || st.origin !== from.origin) continue;
      tasks.push(() => {
        if (st.closed) return;
        win.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue, url, storageArea: st.storage }));
      });
    }
  };

  const blocker = (label, api) => {
    blockedLog.push({ window: label, api });
    return new TypeError(`sync-env: network access is blocked (${api})`);
  };

  const blockedClass = (label, api) => {
    const cls = class {
      constructor() {
        throw blocker(label, api);
      }
    };
    Object.defineProperty(cls, 'name', { value: api });
    return cls;
  };

  const makeProxy = (win, st) => new Proxy(win, {
    get(target, prop) {
      if (typeof prop === 'string' && !(prop in target)) {
        if (!KNOWN_PROBES.includes(prop)) count(missing, st.label, prop);
        return undefined;
      }
      return Reflect.get(target, prop, target);
    },
    has(target, prop) {
      const found = Reflect.has(target, prop);
      if (!found && typeof prop === 'string' && !KNOWN_PROBES.includes(prop)) count(missing, st.label, prop);
      return found;
    },
    set(target, prop, value) {
      count(written, st.label, String(prop));
      return Reflect.set(target, prop, value, target);
    },
    defineProperty(target, prop, desc) {
      count(written, st.label, String(prop));
      return Reflect.defineProperty(target, prop, desc);
    },
    deleteProperty(target, prop) {
      count(written, st.label, String(prop));
      return Reflect.deleteProperty(target, prop);
    },
  });

  const resolveWindow = (w) => {
    assertLive();
    let win;
    if (w === undefined || w === null) win = all.find((x) => !states.get(x).closed);
    else if (typeof w === 'number') win = all[w];
    else if (typeof w === 'string') win = all.find((x) => states.get(x).label === w);
    else if (states.has(w)) win = w;
    if (!win) throw new TypeError(`sync-env: no window ${w === undefined ? '(none open)' : String(w)} in this env`);
    if (states.get(win).closed) throw new Error(`sync-env: window ${states.get(win).label} is closed`);
    return win;
  };

  const makeBinding = (win) => {
    const st = states.get(win);
    const scope = {};
    for (const name of SCOPE_NAMES) {
      scope[name] = SELF_NAMES.has(name) ? st.proxy : (name in win ? win[name] : undefined);
    }
    return { owner: env, window: win, scope: Object.freeze(scope), url: null, loaded: false, taken: false, module: null };
  };

  const install = (win) => {
    assertLive();
    if (pendingBinding) {
      throw new Error('sync-env: install() ran twice before global-sync.js was imported (run legacy loads one at a time)');
    }
    pendingBinding = makeBinding(win);
    return pendingBinding;
  };

  function openWindow({ url, path = DEFAULT_PATH, search = '', hash = '', label, syncGuard: guard = syncGuard, props = {} } = {}) {
    assertLive();
    let href;
    if (url) {
      href = new URL(url).href;
    } else {
      const u = new URL(path, defaultOrigin);
      u.search = typeof search === 'string' ? search : new URLSearchParams(search).toString();
      u.hash = hash;
      href = u.href;
    }
    const location = makeLocation(href);
    const win = new SyncEnvWindow();
    const st = {
      label: uniqueLabel(label ?? (new URLSearchParams(location.search).get('nc_win') || 'main')),
      origin: location.origin,
      location,
      storage: null,
      proxy: null,
      closed: false,
    };
    states.set(win, st);
    st.storage = new SyncEnvStorage({
      store: storeFor(location.origin),
      notify: (key, oldValue, newValue) => broadcast(win, key, oldValue, newValue),
    });
    Object.assign(win, {
      localStorage: st.storage,
      location,
      CustomEvent: NodeCustomEvent,
      StorageEvent,
      BroadcastChannel: undefined,
      Date: EnvDate,
      setTimeout(fn, ms, ...args) {
        if (typeof fn !== 'function') throw new TypeError('sync-env: setTimeout needs a function (string handlers are not supported)');
        const id = ++timerSeq;
        if (!st.closed) timers.push({ id, due: clock + Math.max(0, Math.trunc(Number(ms)) || 0), window: win, fn, args });
        return id;
      },
      clearTimeout(id) {
        timers = timers.filter((t) => !(t.id === id && t.window === win));
      },
      queueMicrotask(fn) {
        if (typeof fn !== 'function') throw new TypeError('sync-env: queueMicrotask needs a function');
        micro.push(fn);
      },
      open(target = '', name = '_blank', features = '') {
        const feats = String(features);
        openedLog.push({ window: st.label, url: String(target), target: String(name), features: feats });
        // HTML: window.open returns null when noopener or noreferrer is set.
        return /(^|[\s,])no(?:opener|referrer)(?=$|[\s,=])/i.test(feats) ? null : { closed: false };
      },
      fetch: () => Promise.reject(blocker(st.label, 'fetch')),
      WebSocket: blockedClass(st.label, 'WebSocket'),
      XMLHttpRequest: blockedClass(st.label, 'XMLHttpRequest'),
      EventSource: blockedClass(st.label, 'EventSource'),
    });
    if (guard) win.__ncSyncGuardInstalled = true;
    Object.assign(win, props);
    st.proxy = makeProxy(win, st);
    all.push(win);
    return win;
  }

  function closeWindow(w) {
    const win = states.has(w) ? w : resolveWindow(w);
    states.get(win).closed = true;
    timers = timers.filter((t) => t.window !== win);
  }

  function seed(entries, { origin: o = defaultOrigin } = {}) {
    assertLive();
    const store = storeFor(new URL(o).origin);
    for (const [key, value] of Object.entries(entries || {})) {
      if (value === null || value === undefined) store.delete(String(key));
      else store.set(String(key), String(value));
    }
  }

  const env = {
    /** Every window opened in this env, in open order (closed ones included). */
    get windows() { return [...all]; },
    openWindow,
    closeWindow,
    isClosed: (w) => states.get(states.has(w) ? w : resolveWindow(w)).closed,
    label: (w) => states.get(w)?.label,
    seed,
    /** Plain-object copy of one origin's store. */
    snapshot: ({ origin: o = defaultOrigin } = {}) => Object.fromEntries(storeFor(new URL(o).origin)),
    /** Collects every event of the given types that reaches `w`, in order. */
    recordEvents(w, ...types) {
      if (!types.length) throw new TypeError('sync-env: recordEvents needs at least one event type');
      const win = states.has(w) ? w : resolveWindow(w);
      const list = [];
      for (const type of types) win.addEventListener(type, (ev) => list.push(ev));
      return list;
    },
    /** Current fake time in ms. */
    now: () => clock,
    /** Runs queued microtasks and tasks until idle; returns the number of callbacks run. */
    flush: () => cycle(runTasks),
    /** flush(), then every timer due within `ms` in due order; the clock ends at now + ms. */
    advance(ms = 0) {
      return cycle(() => {
        const target = clock + Math.max(0, Number(ms) || 0);
        const n = runTimersUntil(target);
        clock = Math.max(clock, target);
        return n;
      });
    },
    /** Runs everything, including timers due within `maxMs`; the clock ends at the last timer run. */
    settle({ maxMs = 60_000 } = {}) {
      return cycle(() => runTimersUntil(clock + maxMs));
    },
    /** Queued work that has not run yet. */
    pending: () => ({ microtasks: micro.length, tasks: tasks.length, timers: timers.length }),
    /** Window properties the bound modules read but the env does not provide: `[{ window, prop, count }]`. */
    missingReads: () => listCounts(missing),
    /** Window properties the bound modules wrote: `[{ window, prop, count }]`. */
    writes: () => listCounts(written),
    /** Blocked network attempts: `[{ window, api }]`. */
    blocked: () => blockedLog.map((x) => ({ ...x })),
    /** window.open calls: `[{ window, url, target, features }]`. */
    opened: () => openedLog.map((x) => ({ ...x })),
    /** Bound module instances in import order: `[{ window, url, legacy, module }]`. */
    bindings: () => boundList.map((b) => ({ window: b.window, url: b.url, legacy: b.url.includes('/fixtures/p0-legacy/'), module: b.module })),
    /** Closes every window, drops queued work and pending bindings. Idempotent. */
    dispose() {
      if (disposed) return;
      for (const win of all) closeWindow(win);
      micro.length = 0;
      tasks.length = 0;
      timers = [];
      for (const [url, b] of urlBindings) if (b.owner === env) urlBindings.delete(url);
      if (pendingBinding?.owner === env) pendingBinding = null;
      disposed = true;
      liveEnvs -= 1;
      if (liveEnvs === 0 && hooks) {
        hooks.deregister();
        hooks = null;
      }
    },
  };

  Object.defineProperty(env, INTERNAL, {
    value: {
      resolveWindow,
      makeBinding,
      install,
      assertLive,
      noteTaken: (binding) => boundList.push(binding),
      clearPending: (binding) => {
        if (pendingBinding === binding) pendingBinding = null;
      },
    },
  });

  ensureHooks();
  liveEnvs += 1;
  seed(storage);
  for (const opts of windows) openWindow(opts);
  return env;
}

// ---------------------------------------------------------------------------------------------
// Importers
// ---------------------------------------------------------------------------------------------

/**
 * Imports chart/global-sync.js as a fresh instance (`?case=N`, or `?case=<query>`) bound to one
 * window of `env` (default: its first open window) and returns the module namespace. The module's
 * own handle, `globalThis.__ncRunAsGlobalSyncApply`, lands on that window. Reusing a query throws,
 * because the cached instance cannot be bound again.
 */
export async function importGlobalSync(env, { window, query } = {}) {
  const api = internals(env);
  const win = api.resolveWindow(window);
  const url = new URL(GLOBAL_SYNC_URL);
  url.search = new URLSearchParams({ case: String(query ?? ++caseCounter) }).toString();
  const binding = api.makeBinding(win);
  urlBindings.set(url.href, binding);
  let mod;
  try {
    mod = await import(url.href);
  } finally {
    if (urlBindings.get(url.href) === binding) urlBindings.delete(url.href);
  }
  if (!binding.taken) {
    throw new Error(`sync-env: ${url.href} was already imported, so it could not be bound to a window; use another query`);
  }
  binding.module = mod;
  return mod;
}

/**
 * The `install` callback for p0-legacy.mjs `loadLegacyGlobalSync({ install })`: the next import of a
 * chart/global-sync.js URL (live or legacy copy) is bound to `window` (default: the first open
 * window). One install per import; run legacy loads one at a time.
 */
export function installer(env, { window } = {}) {
  const api = internals(env);
  const win = api.resolveWindow(window);
  return () => {
    api.install(win);
  };
}

/**
 * `loadLegacyGlobalSync` from p0-legacy.mjs through `installer`, plus a check that the instance was
 * bound. Returns the legacy module namespace.
 */
export async function importLegacyGlobalSync(env, { window, query } = {}) {
  const api = internals(env);
  const win = api.resolveWindow(window);
  let binding = null;
  let mod;
  try {
    mod = await loadLegacyGlobalSync({ install: () => { binding = api.install(win); }, query });
  } finally {
    if (binding && !binding.taken) api.clearPending(binding);
  }
  if (!binding?.taken) throw new Error('sync-env: the legacy global-sync.js was not bound to a window (already imported under that query?)');
  binding.module = mod;
  return mod;
}

// ---------------------------------------------------------------------------------------------
// Static scan
// ---------------------------------------------------------------------------------------------

const REGEX_AFTER_WORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

function regexAllowedAfter(out) {
  let i = out.length - 1;
  while (i >= 0 && /\s/.test(out[i])) i--;
  if (i < 0) return true;
  if (!/[\w$]/.test(out[i])) return !/[)\]'"`]/.test(out[i]);
  let j = i;
  while (j >= 0 && /[\w$]/.test(out[j])) j--;
  return REGEX_AFTER_WORDS.has(out.slice(j + 1, i + 1));
}

/**
 * Source with comments, string and template text and regex bodies replaced by spaces (newlines
 * kept), so identifier scans see code only. A heuristic scanner: regex literals are detected from the
 * preceding token.
 */
export function stripCommentsAndStrings(src) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  const templates = [];
  let depth = 0;
  let out = '';
  let i = 0;
  const n = src.length;
  const templateChunk = (from) => {
    let j = from;
    while (j < n && src[j] !== '`' && !(src[j] === '$' && src[j + 1] === '{')) j += src[j] === '\\' ? 2 : 1;
    out += blank(src.slice(from, Math.min(j, n)));
    if (j >= n) return n;
    if (src[j] === '`') {
      out += '`';
      return j + 1;
    }
    out += '${';
    templates.push(depth);
    return j + 2;
  };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      const end = src.indexOf('\n', i);
      const stop = end < 0 ? n : end;
      out += blank(src.slice(i, stop));
      i = stop;
    } else if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      out += blank(src.slice(i, stop));
      i = stop;
    } else if (c === '\'' || c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      out += c + blank(src.slice(i + 1, Math.min(j, n))) + (j < n ? src[j] : '');
      i = j + 1;
    } else if (c === '`') {
      out += '`';
      i = templateChunk(i + 1);
    } else if (c === '}' && templates.length && templates[templates.length - 1] === depth) {
      templates.pop();
      out += '}';
      i = templateChunk(i + 1);
    } else if (c === '/' && regexAllowedAfter(out)) {
      let j = i + 1;
      let inClass = false;
      while (j < n && src[j] !== '\n' && (inClass || src[j] !== '/')) {
        if (src[j] === '\\') j += 1;
        else if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        j += 1;
      }
      if (j >= n || src[j] !== '/') {
        out += c;
        i += 1;
      } else {
        out += '/' + blank(src.slice(i + 1, j)) + '/';
        i = j + 1;
      }
    } else {
      if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
      out += c;
      i += 1;
    }
  }
  return out;
}

const sortedUnique = (set) => [...set].sort();

/**
 * Browser globals a module's source reaches for: `reads` and `writes` are members of `window`,
 * `globalThis` or `self` (`x.p = …` counts as a write), `bare` are BROWSER_GLOBALS used as bare
 * identifiers (not declared in the module, not a member access, not an object-literal key).
 * Heuristic: destructured declarations and `cond ? name : …` are not recognized.
 */
export function scanGlobals(src) {
  const code = stripCommentsAndStrings(src);
  const reads = new Set();
  const writes = new Set();
  const bare = new Set();
  for (const m of code.matchAll(/(?<![\w$.])(?:window|globalThis|self)\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)(\s*=(?![=>]))?/g)) {
    (m[2] ? writes : reads).add(m[1]);
  }
  const declared = new Set();
  for (const m of code.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);
  for (const m of code.matchAll(/\bimport\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) declared.add(name);
    }
  }
  for (const name of BROWSER_GLOBALS) {
    if (declared.has(name)) continue;
    if (new RegExp(`(?<![\\w$.])${name}(?![\\w$])(?!\\s*:(?!:))`).test(code)) bare.add(name);
  }
  return { reads: sortedUnique(reads), writes: sortedUnique(writes), bare: sortedUnique(bare) };
}

/**
 * What `src` would reach for that a window of `env` does not provide: `reads` (window members, minus
 * KNOWN_PROBES) and `bare` (bare browser names outside SCOPE_NAMES, or in it but absent on the window).
 * Both are empty when the env covers the module.
 */
export function uncoveredGlobals(src, env, { window } = {}) {
  const win = internals(env).resolveWindow(window);
  const { reads, bare } = scanGlobals(src);
  return {
    reads: reads.filter((prop) => !(prop in win) && !KNOWN_PROBES.includes(prop)),
    bare: bare.filter((name) => !SCOPE_NAMES.includes(name) || !(name in win)),
  };
}
