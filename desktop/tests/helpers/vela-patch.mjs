// Test helper for the build-time Vela patches in vela-patches/*.mjs.
//
// Usage with node:test:
//   import * as vp from './helpers/vela-patch.mjs';
//   const src = vp.patchedChunk('chunk-P5CV6FJE.js', ['replay', 'series-guard']);
//   const BarStore = vp.loadClass(src, 'BarStore', { functions: ['symbolOf'] });
//   const ctrl = vp.createFakeReplayController({ market: { timeframe: '240' }, rawBars, replayQueue: [] });
//   vp.bindMethods(ctrl, src);                       // REPLAY_METHOD_NAMES from EngineOrchestrator
//   ctrl.feed.loadRange.respond(bars);               // next loadRange call resolves with `bars`
//   await ctrl.canChangeReplayResolution('15');
//   await ctrl.timers.advance(600);                  // runs due fake timers, then drains microtasks
//
// Guarantees:
// - Reads only node_modules/@luxalgo/vela/dist/<file> and imports vela-patches/*.mjs and the
//   vendored chunk-HOHWIPZ6.js (for timeframeToMs and isNewerBar). Never writes to node_modules.
// - Extracted code runs in a fresh vm context with no Node globals (`process`, `require`, real
//   timers). `console` inside the context is recorded in `context.__logs` and never printed.
// - Objects recorded by the fake controller are structured clones, so `assert.deepStrictEqual`
//   works across realms. Values returned by vm code are vm-realm objects; pass them through
//   `plain()` before a deep strict comparison.
//
// Scanner limits: `scanCode` treats a `/` after `)` or `]` as division and after `}` as the start
// of a regex literal. A regex literal that directly follows `)` (for example `if (x) /re/.test(s)`)
// is therefore scanned as code. esbuild output for the vendored chunks does not use that form;
// extraction throws when a brace is left unbalanced, so a misread cannot pass silently.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import * as replayPatches from '../../../vela-patches/replay.mjs';
import * as seriesGuardPatches from '../../../vela-patches/series-guard.mjs';
import * as syncSourcePatches from '../../../vela-patches/sync-source.mjs';
import { timeframeToMs, isNewerBar, isSameBar } from '../../../node_modules/@luxalgo/vela/dist/chunk-HOHWIPZ6.js';

export const VELA_DIST_URL = new URL('../../../node_modules/@luxalgo/vela/dist/', import.meta.url);

/** The patch modules by short name. */
export const PATCH_MODULES = Object.freeze({
  replay: replayPatches,
  'series-guard': seriesGuardPatches,
  'sync-source': syncSourcePatches,
});

/** The vendored chunk each patch module applies to. */
export const PATCH_CHUNKS = Object.freeze({
  replay: 'chunk-P5CV6FJE.js',
  'series-guard': 'chunk-P5CV6FJE.js',
  'sync-source': 'chunk-4RHDE7YW.js',
});

/** Controller methods defined by the `replayMethods` pair of vela-patches/replay.mjs, in source order. */
export const REPLAY_METHOD_NAMES = Object.freeze([
  'canChangeReplayResolution',
  'loadReplayWindowAt',
  'replayLoadForward',
  'replayForwardStall',
  'replayAwaitForward',
  'replayRetryForward',
  'replayTapeAtLiveEdge',
  'loadLiveTailAfterReplay',
  'replayLoadMore',
]);

/**
 * Module-scope identifiers of chunk-P5CV6FJE.js that the Replay methods reference. They are
 * imports from chunk-HOHWIPZ6.js, so they come from the vendored module itself.
 */
export function velaModuleScope() {
  return { timeframeToMs, isNewerBar, isSameBar };
}

const chunkCache = new Map();

/** Source text of node_modules/@luxalgo/vela/dist/<file> (cached, read-only). */
export function readVendoredChunk(file) {
  if (typeof file !== 'string' || !/^[\w.-]+\.js$/.test(file) || file.includes('..')) {
    throw new TypeError(`readVendoredChunk: invalid chunk file name ${JSON.stringify(file)}`);
  }
  let src = chunkCache.get(file);
  if (src === undefined) {
    src = readFileSync(new URL(file, VELA_DIST_URL), 'utf8');
    chunkCache.set(file, src);
  }
  return src;
}

function resolvePatchModule(entry) {
  if (typeof entry === 'string') {
    const key = entry.replace(/^vela-patches\//, '').replace(/\.mjs$/, '');
    const mod = PATCH_MODULES[key];
    if (!mod) throw new Error(`patchedChunk: unknown patch module ${JSON.stringify(entry)}`);
    return mod;
  }
  if (entry && typeof entry.apply === 'function') return entry;
  throw new TypeError('patchedChunk: a module entry must be a module name or a module with apply(src, names)');
}

/**
 * The vendored chunk with the given patch modules applied in order through their `apply`.
 * Each entry is a module name ('replay', 'series-guard', 'sync-source', or the
 * 'vela-patches/<name>.mjs' form), a module namespace object, or a `[module, names]` pair
 * that applies only the named pairs (for example `['replay', replay.STEP_PAIRS]`).
 */
export function patchedChunk(file, modules = []) {
  let src = readVendoredChunk(file);
  for (const entry of modules) {
    if (Array.isArray(entry)) {
      const [mod, names] = entry;
      src = resolvePatchModule(mod).apply(src, names);
    } else {
      src = resolvePatchModule(entry).apply(src);
    }
  }
  return src;
}

/** Number of non-overlapping occurrences of `from` in `src` (the count `apply` checks). */
export function countMatches(src, from) {
  if (typeof from !== 'string' || from.length === 0) throw new TypeError('countMatches: `from` must be a non-empty string');
  return src.split(from).length - 1;
}

// ---------------------------------------------------------------------------------------------
// Scanner

const CODE = 1;
const TPL = 2;
const START = 0;
const PUNCT = 1;
const END = 2;
const WORD = 3;
const SPACE = new Set([' ', '\t', '\n', '\r', '\f', '\v', '\u00a0', '\ufeff', '\u2028', '\u2029']);
const LINE_END = new Set(['\n', '\r', '\u2028', '\u2029']);
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

function isWordChar(c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_' || c === '$' || c > '\u007f';
}

function regexAllowed(src, prev, prevIdx) {
  if (prev === START || prev === PUNCT) return true;
  if (prev !== WORD) return false;
  let j = prevIdx;
  while (j >= 0 && isWordChar(src[j])) j -= 1;
  if (src[j] === '.') return false;
  return REGEX_AFTER_WORD.has(src.slice(j + 1, prevIdx + 1));
}

function stringEnd(src, i) {
  const q = src[i];
  for (let j = i + 1; j < src.length; j += 1) {
    const c = src[j];
    if (c === '\\') j += 1;
    else if (c === q) return j + 1;
    else if (c === '\n' || c === '\r') break;
  }
  throw new SyntaxError(`vela-patch scanner: unterminated string literal at ${i}`);
}

// Index after a regex literal starting at `i`, or -1 when no literal closes on this line.
function regexEnd(src, i) {
  let inClass = false;
  for (let j = i + 1; j < src.length; j += 1) {
    const c = src[j];
    if (c === '\\') {
      j += 1;
      continue;
    }
    if (LINE_END.has(c)) return -1;
    if (inClass) {
      if (c === ']') inClass = false;
    } else if (c === '[') {
      inClass = true;
    } else if (c === '/') {
      let k = j + 1;
      while (k < src.length && isWordChar(src[k])) k += 1;
      return k;
    }
  }
  return -1;
}

/**
 * Walk JavaScript source from `start` (a position in code, not inside a literal or comment)
 * and call `visit(index, char, depth)` for every significant code character. Whitespace,
 * comments, string literals, template-literal text and regex literals are skipped; the code
 * inside `${...}` substitutions is visited, but the `${` and `}` delimiters are not. `depth` is
 * the number of open braces after `char` is processed. Returns the index where `visit`
 * returned true, or -1 at the end of the source.
 */
export function scanCode(src, start, visit) {
  const n = src.length;
  const stack = [];
  let prev = START;
  let prevIdx = -1;
  let template = false;
  let i = start;
  while (i < n) {
    if (template) {
      const c = src[i];
      if (c === '\\') {
        i += 2;
      } else if (c === '`') {
        template = false;
        prev = END;
        prevIdx = i;
        i += 1;
      } else if (c === '$' && src[i + 1] === '{') {
        stack.push(TPL);
        template = false;
        prev = PUNCT;
        prevIdx = i + 1;
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    const c = src[i];
    if (SPACE.has(c)) {
      i += 1;
      continue;
    }
    if (c === '/') {
      const d = src[i + 1];
      if (d === '/') {
        i += 2;
        while (i < n && !LINE_END.has(src[i])) i += 1;
        continue;
      }
      if (d === '*') {
        const e = src.indexOf('*/', i + 2);
        if (e < 0) throw new SyntaxError(`vela-patch scanner: unterminated comment at ${i}`);
        i = e + 2;
        continue;
      }
      if (regexAllowed(src, prev, prevIdx)) {
        const e = regexEnd(src, i);
        if (e > 0) {
          prev = END;
          prevIdx = e - 1;
          i = e;
          continue;
        }
      }
    } else if (c === '"' || c === "'") {
      i = stringEnd(src, i);
      prev = END;
      prevIdx = i - 1;
      continue;
    } else if (c === '`') {
      template = true;
      i += 1;
      continue;
    } else if (c === '{') {
      stack.push(CODE);
    } else if (c === '}') {
      if (stack[stack.length - 1] === TPL) {
        stack.pop();
        template = true;
        i += 1;
        continue;
      }
      stack.pop();
    }
    if (visit(i, c, stack.length)) return i;
    prev = isWordChar(c) ? WORD : c === ')' || c === ']' ? END : PUNCT;
    prevIdx = i;
    i += 1;
  }
  if (template) throw new SyntaxError(`vela-patch scanner: unterminated template literal after ${start}`);
  return -1;
}

function matchBrace(src, open) {
  if (src[open] !== '{') throw new Error(`vela-patch scanner: expected { at ${open}`);
  const end = scanCode(src, open, (i, c, depth) => c === '}' && depth === 0);
  if (end < 0) throw new SyntaxError(`vela-patch scanner: unbalanced { at ${open}`);
  return end;
}

function matchParen(src, open) {
  if (src[open] !== '(') throw new Error(`vela-patch scanner: expected ( at ${open}`);
  let parens = 0;
  const end = scanCode(src, open, (i, c) => {
    if (c === '(') parens += 1;
    else if (c === ')') parens -= 1;
    return parens === 0;
  });
  if (end < 0) throw new SyntaxError(`vela-patch scanner: unbalanced ( at ${open}`);
  return end;
}

function firstCodeChar(src, from) {
  return scanCode(src, from, () => true);
}

function assertIdentifier(name, what) {
  if (typeof name !== 'string' || !/^[A-Za-z_$][\w$]*$/.test(name)) {
    throw new TypeError(`${what}: ${JSON.stringify(name)} is not an identifier`);
  }
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function uniqueMatch(src, re, what) {
  const hits = [...src.matchAll(re)];
  if (hits.length === 0) throw new Error(`${what} not found`);
  if (hits.length > 1) throw new Error(`${what} is declared ${hits.length} times`);
  return hits[0];
}

// A declaration starts a line or follows `;`, `{` or `}`, so mentions in comments and strings
// ("the class BarStore", "class X {") do not match.
const DECL_PREFIX = '(?:^|[;{}])[ \\t]*';

/**
 * Position of a class in `src`: `start` (the `class` keyword), `bodyStart` (its `{`) and `end`
 * (one past its `}`). Finds `var|let|const Name = class [Inner] [extends …] {` and
 * `[export [default]] class Name [extends …] {`. Throws when the class is missing or declared
 * more than once.
 */
export function locateClass(src, name) {
  assertIdentifier(name, 'locateClass');
  const id = escapeRe(name);
  const re = new RegExp(
    `${DECL_PREFIX}(?:(?:var|let|const)[ \\t]+${id}[ \\t]*=[ \\t]*(class)(?![\\w$])|(?:export[ \\t]+(?:default[ \\t]+)?)?(class)[ \\t]+${id}(?![\\w$]))`,
    'gmd',
  );
  const hit = uniqueMatch(src, re, `class ${name}`);
  const start = (hit.indices[1] ?? hit.indices[2])[0];
  let parens = 0;
  const bodyStart = scanCode(src, start + 5, (i, c) => {
    if (c === '(') parens += 1;
    else if (c === ')') parens -= 1;
    return c === '{' && parens === 0;
  });
  if (bodyStart < 0) throw new SyntaxError(`class ${name}: no body`);
  return { start, bodyStart, end: matchBrace(src, bodyStart) + 1 };
}

/** Source of a class as an expression, from its `class` keyword to its closing `}`. */
export function extractClass(src, name) {
  const { start, end } = locateClass(src, name);
  return src.slice(start, end);
}

/**
 * Source of one method of a class, from its first modifier (`static`, `async`, `*`, `get`,
 * `set`) or name to its closing `}`. Only members directly in the class body count, so calls
 * such as `this.name(` inside other methods never match. Throws when the method is missing or
 * defined more than once.
 */
export function extractMethod(src, className, method) {
  assertIdentifier(method, 'extractMethod');
  const cls = locateClass(src, className);
  const head = new RegExp(`(?:static\\s+)?(?:async\\s+)?(?:\\*\\s*)?(?:(?:get|set)\\s+)?${escapeRe(method)}\\s*\\(`, 'y');
  const found = [];
  let boundary = false;
  scanCode(src, cls.bodyStart, (i, c, depth) => {
    if (i === cls.bodyStart) {
      boundary = true;
      return false;
    }
    if (depth === 0) return true;
    if (depth !== 1) return false;
    if (c === ';' || c === '}') {
      boundary = true;
      return false;
    }
    if (boundary) {
      boundary = false;
      head.lastIndex = i;
      const m = head.exec(src);
      if (m) found.push({ start: i, paren: i + m[0].length - 1 });
    }
    return false;
  });
  if (found.length === 0) throw new Error(`method ${className}.${method} not found`);
  if (found.length > 1) throw new Error(`method ${className}.${method} is defined ${found.length} times`);
  const { start, paren } = found[0];
  const bodyOpen = firstCodeChar(src, matchParen(src, paren) + 1);
  if (src[bodyOpen] !== '{') throw new SyntaxError(`method ${className}.${method}: no body`);
  return src.slice(start, matchBrace(src, bodyOpen) + 1);
}

/** Source of a module-scope `[async] function [*]name(...) {...}` declaration. */
export function extractFunction(src, name) {
  assertIdentifier(name, 'extractFunction');
  const re = new RegExp(`${DECL_PREFIX}(?:export[ \\t]+)?((?:async[ \\t]+)?function[ \\t]*\\*?[ \\t]*${escapeRe(name)})[ \\t]*\\(`, 'gmd');
  const hit = uniqueMatch(src, re, `function ${name}`);
  const start = hit.indices[1][0];
  const bodyOpen = firstCodeChar(src, matchParen(src, hit.index + hit[0].length - 1) + 1);
  if (src[bodyOpen] !== '{') throw new SyntaxError(`function ${name}: no body`);
  return src.slice(start, matchBrace(src, bodyOpen) + 1);
}

/** Source of a module-scope `var|let|const name = …;` statement, including its `;`. */
export function extractVar(src, name) {
  assertIdentifier(name, 'extractVar');
  const re = new RegExp(`${DECL_PREFIX}(?:export[ \\t]+)?((?:var|let|const)[ \\t]+${escapeRe(name)})[ \\t]*=`, 'gmd');
  const hit = uniqueMatch(src, re, `variable ${name}`);
  const start = hit.indices[1][0];
  let parens = 0;
  const end = scanCode(src, start, (i, c, depth) => {
    if (c === '(' || c === '[') parens += 1;
    else if (c === ')' || c === ']') parens -= 1;
    return c === ';' && depth === 0 && parens === 0;
  });
  if (end < 0) throw new SyntaxError(`variable ${name}: no terminating ;`);
  return src.slice(start, end + 1);
}

// ---------------------------------------------------------------------------------------------
// vm loading

/** Deep copy into this realm (bars, arrays, Maps, plain objects), for assert.deepStrictEqual. */
export function plain(value) {
  return structuredClone(value);
}

function safeClone(value) {
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

/**
 * A fresh vm context with the vendored module-scope helpers (velaModuleScope), a recording
 * `console` and, when `timers` is given, its fake `setTimeout`, `clearTimeout` and `Date`.
 * `globals` are added last (for example `__ncSeriesGap`). The context is the code's globalThis.
 */
export function createVelaContext({ timers = null, globals = {} } = {}) {
  const logs = [];
  const console = {};
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    console[level] = (...args) => {
      logs.push({ level, args: args.map((a) => String(a)) });
    };
  }
  const ctx = { ...velaModuleScope(), console, __logs: logs };
  if (timers) Object.assign(ctx, { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, Date: timers.Date });
  Object.assign(ctx, globals);
  return vm.createContext(ctx);
}

function prelude(src, { vars = [], functions = [] }) {
  return [...vars.map((v) => extractVar(src, v)), ...functions.map((f) => extractFunction(src, f))];
}

/**
 * Evaluate a class from `src` in a vm context and return its constructor. `functions` and
 * `vars` name module-scope declarations of the same source that the class references (for
 * BarStore: `symbolOf`); `scope` supplies any other free identifiers.
 */
export function loadClass(src, name, { scope = {}, functions = [], vars = [], timers = null, context = null } = {}) {
  assertIdentifier(name, 'loadClass');
  const ctx = context ?? createVelaContext({ timers, globals: scope });
  const code = ['"use strict";', ...prelude(src, { vars, functions }), `var ${name} = ${extractClass(src, name)};`, `${name};`].join('\n');
  return vm.runInContext(code, ctx, { filename: `vela-patch:${name}` });
}

/**
 * Extract methods of `className` from `src`, compile them in one vm context and define them on
 * `target` (non-enumerable, like class methods), so `target.name(...)` runs the extracted code
 * with `this === target`. The context gets velaModuleScope(), the target's fake timers
 * (`target.timers` unless `timers` is passed) and `globals`. Returns `{ context, sources }`.
 */
export function bindMethods(target, src, { className = 'EngineOrchestrator', names = REPLAY_METHOD_NAMES, functions = [], vars = [], globals = {}, timers = target?.timers ?? null } = {}) {
  assertIdentifier(className, 'bindMethods');
  const sources = names.map((n) => extractMethod(src, className, n));
  const context = createVelaContext({ timers, globals });
  const code = ['"use strict";', ...prelude(src, { vars, functions }), `(class ${className} {`, ...sources, '})'].join('\n');
  const Holder = vm.runInContext(code, context, { filename: `vela-patch:${className}` });
  for (const n of names) {
    const desc = Object.getOwnPropertyDescriptor(Holder.prototype, n) ?? Object.getOwnPropertyDescriptor(Holder, n);
    Object.defineProperty(target, n, { ...desc, enumerable: false, configurable: true });
  }
  return { context, sources };
}

// ---------------------------------------------------------------------------------------------
// Fake timers and controller

/**
 * Manual timers and clock. `setTimeout`, `clearTimeout` and `Date` (with `Date.now()` and
 * `new Date()` on the fake clock) can be handed to vm code. `advance(ms)` runs every timer due
 * by `now + ms` in time order (timers scheduled meanwhile included) and drains microtasks after
 * each one; `flush()` only drains microtasks.
 */
export function createFakeTimers({ now = Date.UTC(2026, 11, 22, 16, 30) } = {}) {
  let clock = now;
  let seq = 0;
  const queue = new Map();
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(clock);
      else super(...args);
    }
    static now() {
      return clock;
    }
  }
  const flush = async () => {
    for (let k = 0; k < 3; k += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  const nextDue = (limit) => {
    let best = null;
    for (const t of queue.values()) {
      if (t.at <= limit && (!best || t.at < best.at || (t.at === best.at && t.id < best.id))) best = t;
    }
    return best;
  };
  return {
    Date: FakeDate,
    now: () => clock,
    setTimeout(fn, ms = 0, ...args) {
      if (typeof fn !== 'function') throw new TypeError('fake setTimeout: callback must be a function');
      seq += 1;
      const delay = Math.max(0, Number(ms) || 0);
      queue.set(seq, { id: seq, at: clock + delay, delay, fn, args });
      return seq;
    },
    clearTimeout(id) {
      queue.delete(id);
    },
    pending() {
      return [...queue.values()].sort((a, b) => a.at - b.at || a.id - b.id).map((t) => ({ id: t.id, at: t.at, delay: t.delay, remaining: t.at - clock }));
    },
    async advance(ms) {
      const target = clock + Math.max(0, Number(ms) || 0);
      for (let t = nextDue(target); t; t = nextDue(target)) {
        queue.delete(t.id);
        clock = Math.max(clock, t.at);
        t.fn(...t.args);
        await flush();
      }
      clock = target;
      await flush();
    },
    flush,
  };
}

/**
 * A `feed.loadRange(market, range)` mock. Each call is recorded in `.calls` as structured
 * clones of `{ market, range }`. The answer is the next queued response (`.respond(...items)`),
 * else `handler(market, range, index)`, else `[]`. A response may be an array of bars (each bar
 * is copied), an Error (the call rejects), a Promise, or a function `(market, range, index)`.
 */
export function createLoadRangeMock(handler = null) {
  const calls = [];
  const queued = Array.isArray(handler) ? [...handler] : [];
  const mock = async function loadRange(market, range) {
    const index = calls.length;
    calls.push({ market: safeClone(market), range: safeClone(range) });
    let res = queued.length > 0 ? queued.shift() : typeof mock.handler === 'function' ? mock.handler : [];
    if (typeof res === 'function') res = res(market, range, index);
    res = await res;
    if (res instanceof Error) throw res;
    return Array.isArray(res) ? res.map((b) => (b && typeof b === 'object' ? { ...b } : b)) : res;
  };
  mock.calls = calls;
  mock.handler = typeof handler === 'function' ? handler : null;
  mock.respond = (...items) => {
    queued.push(...items);
    return mock;
  };
  return mock;
}

/**
 * A stand-in for the Vela EngineOrchestrator with the state and collaborators that the Replay
 * methods use. Bind extracted methods with `bindMethods(ctrl, src)`.
 *
 * opts: `market` (merged over { provider: 'fxcm', symbol: 'XAUUSD', timeframe: '60', bars: 350 }),
 * `rawBars`, `replayQueue` (array, or null for no Replay), `replayPlaying`, `replayCarrying`,
 * `replayLoading`, `replayDepth`, `replayForwardExhausted` (default false), `generation`,
 * `live` (default true), `canHeal` (default true), `loadRange` (handler or response list for
 * createLoadRangeMock), `timers` or `now` (createFakeTimers).
 *
 * Recorders: `ctrl.calls` holds `{ name, args }` (structured clones) for setBarSeries, applyBar,
 * completeReveal, prefetchTicks, endReplay, replayPause, restartBarConsumers, startLive,
 * stopLive, notifySessionsBars, healGap, completeHistory and scheduleReplayStep;
 * `ctrl.events.emitted` holds `{ name, payload }`.
 */
export function createFakeReplayController(opts = {}) {
  const timers = opts.timers ?? createFakeTimers(opts.now === undefined ? {} : { now: opts.now });
  const calls = [];
  const emitted = [];
  const record = (name, args) => {
    calls.push({ name, args: args.map(safeClone) });
  };
  const ctrl = {
    timers,
    calls,
    callsOf(name) {
      return calls.filter((c) => c.name === name).map((c) => c.args);
    },
    config: {
      market: { provider: 'fxcm', symbol: 'XAUUSD', timeframe: '60', bars: 350, ...opts.market },
      live: opts.live ?? true,
    },
    generation: opts.generation ?? 1,
    rawBars: [...(opts.rawBars ?? [])],
    replayQueue: Array.isArray(opts.replayQueue) ? [...opts.replayQueue] : null,
    replayPlaying: opts.replayPlaying ?? false,
    replayForming: null,
    replayCarrying: opts.replayCarrying ?? null,
    replayLoading: opts.replayLoading ?? null,
    replayDepth: opts.replayDepth ?? null,
    replayForwardExhausted: opts.replayForwardExhausted ?? false,
    replayForwardInflight: null,
    replayBackfillInflight: null,
    replayIntervalMs: opts.replayIntervalMs ?? 1000,
    feed: { loadRange: createLoadRangeMock(opts.loadRange ?? null) },
    events: {
      emitted,
      emit(name, payload) {
        emitted.push({ name, payload: safeClone(payload) });
      },
      of(name) {
        return emitted.filter((e) => e.name === name).map((e) => e.payload);
      },
    },
    barIntervalMs() {
      return timeframeToMs(this.config.market.timeframe ?? '60');
    },
    canHeal() {
      return opts.canHeal ?? true;
    },
    setBarSeries(bars, options) {
      record('setBarSeries', [bars, options]);
      this.rawBars = [...bars];
    },
    applyBar(bar) {
      record('applyBar', [bar]);
      const last = this.rawBars[this.rawBars.length - 1];
      if (last && last.time === bar.time) this.rawBars[this.rawBars.length - 1] = bar;
      else if (!last || bar.time > last.time) this.rawBars.push(bar);
    },
    completeReveal(bar) {
      record('completeReveal', [bar]);
    },
    prefetchTicks() {
      record('prefetchTicks', []);
    },
    endReplay(reason, options) {
      record('endReplay', [reason, options]);
      this.replayQueue = null;
      this.replayPlaying = false;
      this.replayForming = null;
    },
    replayPause() {
      record('replayPause', []);
      this.replayPlaying = false;
    },
  };
  for (const name of ['restartBarConsumers', 'startLive', 'stopLive', 'notifySessionsBars', 'healGap', 'completeHistory', 'scheduleReplayStep']) {
    ctrl[name] = (...args) => {
      record(name, args);
    };
  }
  return ctrl;
}
