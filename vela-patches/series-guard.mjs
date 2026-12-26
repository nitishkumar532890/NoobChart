// Series guard patches for node_modules/@luxalgo/vela/dist/chunk-P5CV6FJE.js.
// backfillHistory was moved verbatim from the build.mjs onLoad chain (task 1.2); task 13.1 adds the
// one-era-per-series guard of design section 11 (D4, Property 4):
// - helpers next to `function symbolOf(key)`: ncSeriesKeyOf, ncStepOf, ncGap, ncSeriesManaged,
//   ncKeepIncomingEra;
// - BarStore.merge keeps the era that holds the newest incoming bar;
// - backfillHistory stops at a hole (completeHistory("genesis")) without joining;
// - mergeHistoryIntoReplay skips a side that does not connect.
// The helpers consult the optional hook globalThis.__ncSeriesGap(key, prevTime, nextTime), which
// desktop/macos/fxcm-provider.js installs for fxcm| keys. Without the hook, or when it answers
// anything but "hole", every patched path behaves like the vendored code (Requirement 3.8).
// Each pair is [from, to, expectedCount]. expectedCount is the number of matches of
// `from` at the pair's chain position; apply() throws when the count differs.
// `to` strings contain no `$`, so String.prototype.replace inserts them literally.
import { applyPairs } from './apply-pairs.mjs';
const MODULE = 'series-guard.mjs';

/** Module-scope helpers, injected after `function symbolOf(key)`. */
export const seriesHelpers = Object.freeze([
  `function symbolOf(key) {\n  return key.split("|")[1] ?? "";\n}`,
  `function symbolOf(key) {\n  return key.split("|")[1] ?? "";\n}
function ncSeriesKeyOf(market) {
  return cacheKey(market?.symbol ?? "TEST", market?.timeframe ?? "60", market?.session);
}
function ncStepOf(key) {
  try {
    const ms = timeframeToMs(String(key).split("|")[2] ?? "");
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  } catch {
    return 0;
  }
}
function ncGap(key, a, b) {
  const hook = globalThis.__ncSeriesGap;
  if (typeof hook !== "function" || !Number.isFinite(a) || !Number.isFinite(b) || b <= a) return void 0;
  if (b - a <= ncStepOf(key)) return "connected";
  try {
    const cls = hook(key, a, b);
    return cls === "connected" || cls === "suspect" || cls === "hole" ? cls : void 0;
  } catch {
    return void 0;
  }
}
// True when the installed gap hook answers for this series key (it returns a gap class; the FXCM
// provider answers only its fxcm| keys with a parseable timeframe). The Replay forward fix of task
// 13.3 runs only for such series; every other series keeps the vendored behavior (Requirement 3.8).
function ncSeriesManaged(key) {
  const hook = globalThis.__ncSeriesGap;
  if (typeof hook !== "function") return false;
  try {
    const cls = hook(key, 1578268800000, 1578268800001);
    return cls === "connected" || cls === "suspect" || cls === "hole";
  } catch {
    return false;
  }
}
function ncKeepIncomingEra(key, merged, incoming) {
  if (typeof globalThis.__ncSeriesGap !== "function" || !Array.isArray(merged) || merged.length < 2 || !Array.isArray(incoming) || incoming.length === 0) return merged;
  let lo = Infinity;
  let hi = -Infinity;
  for (const b of incoming) {
    const t = b?.time;
    if (Number.isFinite(t)) {
      if (t < lo) lo = t;
      if (t > hi) hi = t;
    }
  }
  if (!(hi >= lo)) return merged;
  const firstAtOrAfter = (t) => {
    let a = 0;
    let z = merged.length;
    while (a < z) {
      const m = a + z >> 1;
      if (merged[m].time < t) a = m + 1;
      else z = m;
    }
    return a;
  };
  const i0 = firstAtOrAfter(lo);
  const iHi = Math.min(merged.length - 1, firstAtOrAfter(hi));
  let start = 0;
  let end = merged.length;
  for (let j = Math.max(1, i0); j <= iHi; j += 1) {
    if (ncGap(key, merged[j - 1].time, merged[j].time) === "hole") start = j;
  }
  if (iHi + 1 < merged.length && ncGap(key, merged[iHi].time, merged[iHi + 1].time) === "hole") end = iHi + 1;
  return start === 0 && end === merged.length ? merged : merged.slice(start, end);
}`,
  1,
]);

/** BarStore.merge: keep the era that holds the newest incoming bar; reset coveredFrom when an era is dropped. */
export const barStoreMerge = Object.freeze([
  `    for (const b of bars) byTime.set(b.time, b);\n    const merged = [...byTime.values()].sort((a, b) => a.time - b.time);\n    this.series.set(key, merged);\n    return merged;\n  }`,
  `    for (const b of bars) byTime.set(b.time, b);\n    const merged = [...byTime.values()].sort((a, b) => a.time - b.time);\n    const kept = typeof globalThis.__ncSeriesGap === "function" ? ncKeepIncomingEra(key, merged, bars) : merged;\n    if (kept !== merged && kept.length > 0) this.coveredFrom.set(key, kept[0].time);\n    this.series.set(key, kept);\n    return kept;\n  }`,
  1,
]);

/** backfillHistory: cursor skip after empty chunks; stop at a hole between the chunk and the loaded bars. */
export const backfillHistory = Object.freeze([
  `  async backfillHistory(gen, requested) {\n    try {\n      while (this.generation === gen && this.rawBars.length < requested && this.rawBars.length > 0) {\n        const remaining = requested - this.rawBars.length;\n        const step = CHUNK_BARS;\n        const chunk = await this.feed.loadRange(this.config.market, {\n          to: this.rawBars[0].time,\n          // overlap-by-one: the boundary bar dedupes below\n          limit: Math.min(step, remaining) + 1\n        });\n        if (this.generation !== gen) return;\n        const oldest = this.rawBars[0].time;\n        const head = chunk.filter((b) => b.time < oldest);\n        if (head.length === 0) {\n          this.completeHistory("genesis");\n          return;\n        }`,
  `  async backfillHistory(gen, requested) {\n    try {\n      let emptyAttempts = 0;\n      let cursorTo = null;\n      while (this.generation === gen && this.rawBars.length < requested && this.rawBars.length > 0) {\n        const remaining = requested - this.rawBars.length;\n        const step = CHUNK_BARS;\n        const oldest = this.rawBars[0].time;\n        const qTo = cursorTo != null ? Math.min(oldest, cursorTo) : oldest;\n        const chunk = await this.feed.loadRange(this.config.market, {\n          to: qTo,\n          limit: Math.min(step, remaining) + 1\n        });\n        if (this.generation !== gen) return;\n        const head = Array.isArray(chunk) ? chunk.filter((b) => b.time < oldest) : [];\n        if (head.length === 0) {\n          emptyAttempts += 1;\n          if (emptyAttempts >= 2) {\n            this.completeHistory("genesis");\n            return;\n          }\n          cursorTo = oldest - Math.max(this.barIntervalMs() * Math.max(step, 600), emptyAttempts * 48 * 36e5);\n          continue;\n        }\n        emptyAttempts = 0;\n        cursorTo = null;\n        const ncKey = ncSeriesKeyOf(this.config.market);\n        if (ncGap(ncKey, head[head.length - 1].time, oldest) === "hole") {\n          this.completeHistory("genesis");\n          return;\n        }`,
  1,
]);

/** backfillHistory: join only the era that connects to the loaded bars; an internal hole ends history. */
export const backfillJoin = Object.freeze([
  `        this.setBarSeries([...head, ...this.rawBars], { preserveView: true });\n        this.notifySessionsBars("backfill");\n        this.events.emit("history:progress", { loaded: this.rawBars.length, target: requested });\n      }`,
  `        const ncJoined = [...head, ...this.rawBars];\n        const ncKept = ncKeepIncomingEra(ncKey, ncJoined, head);\n        this.setBarSeries(ncKept, { preserveView: true });\n        this.notifySessionsBars("backfill");\n        this.events.emit("history:progress", { loaded: this.rawBars.length, target: requested });\n        if (ncKept.length < ncJoined.length) {\n          this.completeHistory("genesis");\n          return;\n        }\n      }`,
  1,
]);

/** mergeHistoryIntoReplay: join the older and the newer side only up to the first hole. */
export const mergeHistoryIntoReplay = Object.freeze([
  `    let newer = bars.length;\n    while (newer > older && bars[newer - 1].time > tail.time) newer -= 1;\n    if (newer < bars.length) queue.push(...bars.slice(newer));\n    if (older > 0) {\n      this.setBarSeries([...bars.slice(0, older), ...this.rawBars], { preserveView: true });\n      this.notifySessionsBars("backfill");\n    }\n  }`,
  `    let newer = bars.length;\n    while (newer > older && bars[newer - 1].time > tail.time) newer -= 1;\n    const ncKey = ncSeriesKeyOf(this.config.market);\n    let ncNewerEnd = newer;\n    for (let prev = tail.time; ncNewerEnd < bars.length && ncGap(ncKey, prev, bars[ncNewerEnd].time) !== "hole"; ncNewerEnd += 1) prev = bars[ncNewerEnd].time;\n    let ncOlderStart = older;\n    for (let next = head.time; ncOlderStart > 0 && ncGap(ncKey, bars[ncOlderStart - 1].time, next) !== "hole"; ncOlderStart -= 1) next = bars[ncOlderStart - 1].time;\n    if (newer < ncNewerEnd) queue.push(...bars.slice(newer, ncNewerEnd));\n    if (ncOlderStart < older) {\n      this.setBarSeries([...bars.slice(ncOlderStart, older), ...this.rawBars], { preserveView: true });\n      this.notifySessionsBars("backfill");\n    }\n  }`,
  1,
]);

export const PAIRS = Object.freeze({ seriesHelpers, barStoreMerge, backfillHistory, backfillJoin, mergeHistoryIntoReplay });
export const ORDER = Object.freeze(['seriesHelpers', 'barStoreMerge', 'backfillHistory', 'backfillJoin', 'mergeHistoryIntoReplay']);
export function apply(src, names = ORDER) {
  return applyPairs(MODULE, PAIRS, names, src);
}
