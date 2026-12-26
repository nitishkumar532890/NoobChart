// History backfill patch for node_modules/@luxalgo/vela/dist/chunk-P5CV6FJE.js.
// Moved verbatim from the build.mjs onLoad chain.
// Each pair is [from, to, expectedCount]. expectedCount is the number of matches of
// `from` at the pair's chain position; apply() throws when the count differs.
import { applyPairs } from './apply-pairs.mjs';

const MODULE = 'series-guard.mjs';

/** backfillHistory: cursor skip after empty chunks. */
export const backfillHistory = Object.freeze([
  `  async backfillHistory(gen, requested) {\n    try {\n      while (this.generation === gen && this.rawBars.length < requested && this.rawBars.length > 0) {\n        const remaining = requested - this.rawBars.length;\n        const step = CHUNK_BARS;\n        const chunk = await this.feed.loadRange(this.config.market, {\n          to: this.rawBars[0].time,\n          // overlap-by-one: the boundary bar dedupes below\n          limit: Math.min(step, remaining) + 1\n        });\n        if (this.generation !== gen) return;\n        const oldest = this.rawBars[0].time;\n        const head = chunk.filter((b) => b.time < oldest);\n        if (head.length === 0) {\n          this.completeHistory("genesis");\n          return;\n        }`,
  `  async backfillHistory(gen, requested) {\n    try {\n      let emptyAttempts = 0;\n      let cursorTo = null;\n      while (this.generation === gen && this.rawBars.length < requested && this.rawBars.length > 0) {\n        const remaining = requested - this.rawBars.length;\n        const step = CHUNK_BARS;\n        const oldest = this.rawBars[0].time;\n        const qTo = cursorTo != null ? Math.min(oldest, cursorTo) : oldest;\n        const chunk = await this.feed.loadRange(this.config.market, {\n          to: qTo,\n          limit: Math.min(step, remaining) + 1\n        });\n        if (this.generation !== gen) return;\n        const head = Array.isArray(chunk) ? chunk.filter((b) => b.time < oldest) : [];\n        if (head.length === 0) {\n          emptyAttempts += 1;\n          if (emptyAttempts >= 2) {\n            this.completeHistory("genesis");\n            return;\n          }\n          cursorTo = oldest - Math.max(this.barIntervalMs() * Math.max(step, 600), emptyAttempts * 48 * 36e5);\n          continue;\n        }\n        emptyAttempts = 0;\n        cursorTo = null;`,
  1,
]);

export const PAIRS = Object.freeze({ backfillHistory });
export const ORDER = Object.freeze(['backfillHistory']);

export function apply(src, names = ORDER) {
  return applyPairs(MODULE, PAIRS, names, src);
}
