// Replay patches for node_modules/@luxalgo/vela/dist/chunk-P5CV6FJE.js.
// Moved verbatim from the build.mjs onLoad chain. build.mjs applies MARKET_PAIRS and
// STEP_PAIRS at their original chain positions; apply(src) applies both in order.
// Each pair is [from, to, expectedCount]. expectedCount is the number of matches of
// `from` at the pair's chain position; apply() throws when the count differs.
import { applyPairs } from './apply-pairs.mjs';

const MODULE = 'replay.mjs';

/** Replay facade: add loadMore() and canChangeResolution() after setTicks(). */
export const facadeLoadMore = Object.freeze([
  `  setTicks(source) {\n    this.ctrl.replaySetTicks(source);\n    return this;\n  }\n};`,
  `  setTicks(source) {\n    this.ctrl.replaySetTicks(source);\n    return this;\n  }\n  loadMore(count = 900) {\n    return this.ctrl.replayLoadMore(count);\n  }\n  canChangeResolution(timeframe) {\n    return this.ctrl.canChangeReplayResolution(timeframe);\n  }\n};`,
  1,
]);

/** setMarket: replayCarry record kept across a timeframe switch. */
export const replayCarry = Object.freeze([
  `    const replayCarry = this.replayQueue && sameClock && this.rawBars.length > 0 ? { revealedEnd: this.rawBars[this.rawBars.length - 1].time + this.barIntervalMs(), playing: this.replayPlaying, cancelled: false } : pending && sameClock ? { revealedEnd: pending.revealedEnd, playing: pending.playing, cancelled: false } : null;`,
  `    const replayCarry = this.replayQueue && sameClock && this.rawBars.length > 0 ? { revealedEnd: this.rawBars[this.rawBars.length - 1].time + this.barIntervalMs(), playing: this.replayPlaying, cancelled: false, prevTimeframe: m.timeframe } : pending && sameClock ? { revealedEnd: pending.revealedEnd, playing: pending.playing, cancelled: false, prevTimeframe: pending.prevTimeframe ?? m.timeframe } : null;`,
  1,
]);

/** setMarket: carry the Replay depth (bars) through endReplay on a switch. */
export const carryDepth = Object.freeze([
  `    if (replayCarry && this.replayQueue) {\n      this.endReplay(null, { restore: false, resume: false });\n      const depth = this.replayDepth;\n      this.replayDepth = null;\n      if (depth && next.bars === void 0) {\n        if (depth.bars === void 0) delete m.bars;\n        else m.bars = depth.bars;\n      }\n    }`,
  `    let _carryBaseBars = m.bars;\n    if (replayCarry && this.replayQueue) {\n      this.endReplay(null, { restore: false, resume: false });\n      const depth = this.replayDepth;\n      this.replayDepth = null;\n      _carryBaseBars = depth ? depth.bars : m.bars;\n      this.replayDepth = { bars: _carryBaseBars };\n      if (next.bars === void 0) {\n        if (_carryBaseBars === void 0) delete m.bars;\n        else m.bars = _carryBaseBars;\n      }\n    }\n    this._pendingReplayWindow = replayCarry && typeof this.feed.loadRange === "function" ? replayCarry.revealedEnd : null;\n    if (this._pendingReplayWindow == null && identityChanged) {\n      this.replayForwardExhausted = true;\n      this.replayForwardInflight = null;\n      this.replayBackfillInflight = null;\n    }`,
  1,
]);

/** setMarket: identity and depth handling while Replay is active. */
export const setMarket = Object.freeze([
  `  async setMarket(next) {\n    const m = this.config.market;\n    const identityChanged = next.force === true || next.symbol !== void 0 && next.symbol !== m.symbol || next.timeframe !== void 0 && next.timeframe !== m.timeframe || // A session switch changes WHICH bars exist (RTH vs ETH) — a full reload,\n    // exactly like a timeframe change; the cache keys the sessions apart.\n    next.session !== void 0 && next.session !== m.session || next.data !== void 0;\n    const depthChanged = next.bars !== void 0 && next.bars !== m.bars;\n    const sameClock = identityChanged && next.data === void 0 && (next.symbol === void 0 || next.symbol === m.symbol) && (next.timeframe !== void 0 || next.session !== void 0);`,
  `  async setMarket(next) {\n    const m = this.config.market;\n    const identityChanged = next.force === true || next.symbol !== void 0 && next.symbol !== m.symbol || next.timeframe !== void 0 && next.timeframe !== m.timeframe || // A session switch changes WHICH bars exist (RTH vs ETH) — a full reload,\n    // exactly like a timeframe change; the cache keys the sessions apart.\n    next.session !== void 0 && next.session !== m.session || next.data !== void 0;\n    const depthChanged = next.bars !== void 0 && next.bars !== m.bars;\n    const sameClock = identityChanged && next.data === void 0 && (next.symbol === void 0 || next.symbol === m.symbol) && (next.timeframe !== void 0 || next.session !== void 0);\n    if ((this.replayQueue !== null || (this.replayCarrying && !this.replayCarrying.cancelled) || this.replayLoading !== null) && sameClock && next.timeframe !== void 0 && next.timeframe !== m.timeframe && !next.__ncReplayChecked) {\n      const canSwitch = await this.canChangeReplayResolution(next.timeframe);\n      if (!canSwitch) return;\n    }`,
  1,
]);

/** setMarket: load more Replay history on a depth increase instead of ending Replay. */
export const setMarketDepth = Object.freeze([
  `    if (this.replayQueue && (identityChanged || depthChanged)) this.endReplay("market", { restore: !identityChanged, resume: false });`,
  `    if (!identityChanged && depthChanged && this.replayQueue !== null && (next.bars ?? 0) > this.rawBars.length) {\n      await this.replayLoadMore(Math.max(200, (next.bars ?? this.rawBars.length) - this.rawBars.length));\n      return;\n    }\n    if (this.replayQueue && (identityChanged || depthChanged)) this.endReplay("market", { restore: !identityChanged, resume: false });`,
  1,
]);

/** loadMarketInner: restore the Replay cut on the new timeframe after a carry. */
export const carryRestore = Object.freeze([
  `    const carry = replayCarry && !replayCarry.cancelled ? replayCarry : null;\n    const carryFrom = carry ? carry.revealedEnd - this.barIntervalMs() : 0;\n    const carryNow = carry != null && this.rawBars.length > 0 && carryFrom >= this.rawBars[0].time;`,
  `    const carry = replayCarry && !replayCarry.cancelled ? replayCarry : null;\n    const carryFrom = carry ? carry.revealedEnd - this.barIntervalMs() : 0;\n    const carryNow = carry != null && this.rawBars.length > 0 && carryFrom >= this.rawBars[0].time;\n    if (carry && !carryNow) {\n      const fallbackTf = carry.prevTimeframe && carry.prevTimeframe !== m.timeframe ? carry.prevTimeframe : null;\n      this.events.emit("replay:tf-unavailable", { timeframe: m.timeframe, cursorTime: carryFrom, available: 0 });\n      if (fallbackTf) {\n        this.replayCarrying = { revealedEnd: carry.revealedEnd, playing: carry.playing, cancelled: false, prevTimeframe: fallbackTf };\n        void this.setMarket({ timeframe: fallbackTf, bars: this.replayDepth?.bars ?? m.bars, __ncReplayChecked: true });\n      } else {\n        this.endReplay("market", { restore: true, resume: false });\n      }\n      return;\n    }`,
  1,
]);

/** loadMarketInner: do not start live updates while Replay is loading, queued or carrying. */
export const startLiveGuard = Object.freeze([
  `    if (!replayBack) this.startLive();`,
  `    if (!replayBack && !this.replayLoading && this.replayQueue === null && this.replayCarrying === null) this.startLive();`,
  1,
]);

/** startReplay: tape cut with minimum context and pre-genesis handling. */
export const tapeCut = Object.freeze([
  `    const tape = this.replayQueue ? [...this.rawBars, ...this.replayQueue] : this.rawBars;\n    let cut = 0;\n    while (cut < tape.length && tape[cut].time <= opts.from) cut += 1;\n    cut = Math.max(1, cut);\n    if (cut >= tape.length) {`,
  `    const tape = this.replayQueue ? [...this.rawBars, ...this.replayQueue] : this.rawBars;\n    let cut = 0;\n    while (cut < tape.length && tape[cut].time <= opts.from) cut += 1;\n    const _stepMs = Math.max(1e3, this.barIntervalMs());\n    const _minCtx = _stepMs >= 604_800_000 ? 8 : _stepMs >= 86_400_000 ? 15 : 35;\n    const _requestedPreGenesis = tape.length > 0 && opts.from < tape[0].time - _stepMs * 2;\n    if (tape.length > _minCtx && cut < _minCtx && (_requestedPreGenesis || opts.from < tape[0].time + _stepMs * _minCtx)) {\n      cut = Math.min(tape.length - 1, _minCtx);\n    }\n    cut = Math.max(1, cut);\n    if (cut >= tape.length) {`,
  1,
]);

/** startReplay: replay:start event, moved-to-genesis event and initial history load. */
export const replayStart = Object.freeze([
  `    this.events.emit("replay:start", { cursorTime: tape[cut - 1].time, remaining: this.replayQueue.length });\n    this.prefetchTicks();\n  }`,
  `    this.events.emit("replay:start", { cursorTime: tape[cut - 1].time, remaining: this.replayQueue.length });\n    if (_requestedPreGenesis) this.events.emit("replay:moved-to-genesis", { requested: opts.from, cursorTime: tape[cut - 1].time });\n    this.prefetchTicks();\n    if (cut < 600 && this.canHeal() && typeof this.feed.loadRange === "function") {\n      void this.replayLoadMore(Math.max(1200, 1400 - cut));\n    }\n  }`,
  1,
]);

/** Controller methods: canChangeReplayResolution, loadReplayWindowAt, replayLoadForward, loadLiveTailAfterReplay, replayLoadMore. */
export const replayMethods = Object.freeze([
  `  /** Reveal the next queued bar through the live-bar path — or complete the bar forming\n   *  tick by tick; the last one ends the replay. */`,
  `  async canChangeReplayResolution(nextTf) {\n    const carryEnd = this.replayCarrying && !this.replayCarrying.cancelled ? this.replayCarrying.revealedEnd : null;\n    if (this.replayQueue === null && carryEnd == null && this.replayLoading === null) return true;\n    const curTf = this.config.market.timeframe ?? "60";\n    if (!nextTf || nextTf === curTf) return true;\n    const curMs = Math.max(1e3, this.barIntervalMs());\n    const nextMs = Math.max(1e3, timeframeToMs(nextTf));\n    const curCursor = this.rawBars.length > 0 ? this.rawBars[this.rawBars.length - 1].time : null;\n    const revealedEnd = curCursor != null ? curCursor + curMs : carryEnd;\n    if (revealedEnd == null) return true;\n    if (nextMs >= curMs && this.rawBars.length > 0) return true;\n    const rangeLoader = typeof this.feed?.inner?.loadRange === "function"\n      ? this.feed.inner.loadRange.bind(this.feed.inner)\n      : (typeof this.feed?.loadRange === "function" ? this.feed.loadRange.bind(this.feed) : null);\n    if (!rangeLoader) return true;\n    const reqId = (this._ncReplayTfCheckSeq = (this._ncReplayTfCheckSeq || 0) + 1);\n    const testMarket = { ...this.config.market, timeframe: nextTf };\n    let past = [];\n    try {\n      past = await rangeLoader(testMarket, { to: revealedEnd - 1, limit: 38 });\n    } catch {\n      past = [];\n    }\n    const stillActive = this.replayQueue !== null || (this.replayCarrying && !this.replayCarrying.cancelled) || this.replayLoading !== null;\n    if (reqId !== this._ncReplayTfCheckSeq || !stillActive) return false;\n    const validPast = Array.isArray(past) ? past.filter((b) => b && Number.isFinite(b.time) && b.time < revealedEnd) : [];\n    const minRequired = nextMs >= 604_800_000 ? 6 : nextMs >= 86_400_000 ? 15 : 30;\n    if (validPast.length < minRequired) {\n      this.events.emit("replay:tf-unavailable", { timeframe: nextTf, cursorTime: curCursor ?? Math.max(0, revealedEnd - curMs), available: validPast.length });\n      return false;\n    }\n    return true;\n  }\n  async loadReplayWindowAt(cursorMs, gen) {\n    if (typeof this.feed.loadRange !== "function") return null;\n    const market = this.config.market;\n    const tfMs = Math.max(1e3, this.barIntervalMs());\n    const pastTarget = 460;\n    const futureLimit = 900;\n    const futureHorizon = Math.min(Date.now(), cursorMs + Math.max(4 * 864e5, tfMs * 1400));\n    const [pastRes, futureRes] = await Promise.all([\n      this.feed.loadRange(market, { to: cursorMs + tfMs, limit: pastTarget }).catch(() => []),\n      this.feed.loadRange(market, { from: Math.max(0, cursorMs - tfMs * 2), to: futureHorizon, limit: futureLimit, anchor: "from" }).catch(() => [])\n    ]);\n    if (this.generation !== gen) return null;\n    let future = Array.isArray(futureRes) ? futureRes : [];\n    const past = Array.isArray(pastRes) ? pastRes : [];\n    if (future.length === 0 && cursorMs < Date.now() - Math.max(tfMs * 2, 12e4) && futureHorizon < Date.now()) {\n      const f2 = await this.feed.loadRange(market, { from: Math.max(0, cursorMs - tfMs * 2), to: Date.now(), limit: futureLimit, anchor: "from" }).catch(() => []);\n      if (this.generation !== gen) return null;\n      if (Array.isArray(f2)) future = f2;\n    }\n    const mergedMap = /* @__PURE__ */ new Map();\n    for (const b of past) {\n      if (b && Number.isFinite(b.time)) mergedMap.set(b.time, b);\n    }\n    for (const b of future) {\n      if (b && Number.isFinite(b.time)) mergedMap.set(b.time, b);\n    }\n    const merged = [...mergedMap.values()].sort((a, b) => a.time - b.time);\n    const tailTime = merged.length ? merged[merged.length - 1].time : 0;\n    this.replayForwardExhausted = merged.length === 0 ? true : tailTime >= Date.now() - Math.max(tfMs * 4, 24e4);\n    return merged;\n  }\n  async replayLoadForward() {\n    if (!this.replayQueue || this.replayForwardExhausted || this.replayForwardInflight || typeof this.feed.loadRange !== "function") {\n      return 0;\n    }\n    const gen = this.generation;\n    const market = this.config.market;\n    const tfMs = Math.max(1e3, this.barIntervalMs());\n    const lastKnown = this.replayQueue.length > 0 ? this.replayQueue[this.replayQueue.length - 1].time : (this.rawBars[this.rawBars.length - 1]?.time ?? 0);\n    if (!lastKnown || lastKnown >= Date.now() - Math.max(tfMs * 2, 12e4)) {\n      this.replayForwardExhausted = true;\n      return 0;\n    }\n    this.replayForwardInflight = (async () => {\n      try {\n        const chunk = await this.feed.loadRange(market, { from: lastKnown + 1, to: Date.now(), limit: 1200, anchor: "from" });\n        if (this.generation !== gen || !this.replayQueue) return 0;\n        const fresh = Array.isArray(chunk) ? chunk.filter((b) => b && b.time > lastKnown) : [];\n        if (fresh.length === 0 || fresh[fresh.length - 1].time >= Date.now() - Math.max(tfMs * 4, 24e4)) {\n          this.replayForwardExhausted = true;\n        }\n        if (fresh.length > 0) {\n          this.replayQueue.push(...fresh);\n          this.events.emit("replay:queue", { remaining: this.replayQueue.length });\n        }\n        return fresh.length;\n      } catch {\n        return 0;\n      } finally {\n        this.replayForwardInflight = null;\n      }\n    })();\n    return this.replayForwardInflight;\n  }\n  async loadLiveTailAfterReplay(keepBars) {\n    const gen = this.generation;\n    const limit = Number.isFinite(keepBars) ? Math.max(100, keepBars) : (this.config.market.bars ?? 350);\n    try {\n      const tail = await this.feed.loadRange(this.config.market, { limit });\n      if (this.generation !== gen || this.replayQueue !== null || !Array.isArray(tail) || tail.length === 0) return;\n      this.setBarSeries(tail);\n      this.restartBarConsumers({ blank: false });\n      if (this.config.live) {\n        this.stopLive();\n        this.startLive();\n      }\n    } catch {}\n  }\n  async replayLoadMore(additionalBars = 900) {\n    if (!this.replayQueue || this.rawBars.length === 0 || typeof this.feed.loadRange !== "function") {\n      return { added: 0, genesis: false, notReady: true };\n    }\n    if (this.replayBackfillInflight) return this.replayBackfillInflight;\n    const gen = this.generation;\n    const step = Math.max(200, Math.min(3600, Math.round(additionalBars) || 1800));\n    const tfMs = this.barIntervalMs();\n    const maxEmptyAttempts = tfMs >= 86_400_000 ? 2 : 3;\n    const run = (async () => {\n      let totalAdded = 0;\n      let attempts = 0;\n      let genesis = false;\n      let cursorTo = this.rawBars[0].time;\n      while (totalAdded === 0 && attempts < maxEmptyAttempts) {\n        attempts += 1;\n        let chunk;\n        try {\n          chunk = await this.feed.loadRange(this.config.market, {\n            to: cursorTo,\n            limit: step + 1\n          });\n        } catch {\n          return { added: totalAdded, genesis: false, transient: true };\n        }\n        if (this.generation !== gen || !this.replayQueue || this.rawBars.length === 0) {\n          return { added: totalAdded, genesis: false, notReady: true };\n        }\n        const oldest = this.rawBars[0].time;\n        const head = Array.isArray(chunk) ? chunk.filter((b) => b.time < oldest) : [];\n        if (head.length === 0) {\n          if (attempts >= maxEmptyAttempts) {\n            genesis = true;\n            break;\n          }\n          const skipMs = attempts === 1 ? 5 * 864e5 : attempts === 2 ? 21 * 864e5 : 60 * 864e5;\n          cursorTo = Math.max(0, oldest - Math.max(tfMs * Math.max(step, 600), skipMs));\n          if (cursorTo <= 0) {\n            genesis = true;\n            break;\n          }\n          continue;\n        }\n        for (let i = 1; i < head.length; i += 1) {\n          if (!isNewerBar(head[i], head[i - 1])) {\n            return { added: totalAdded, genesis: false };\n          }\n        }\n        this.setBarSeries([...head, ...this.rawBars], { preserveView: true });\n        this.notifySessionsBars("backfill");\n        totalAdded += head.length;\n        this.events.emit("history:progress", { loaded: this.rawBars.length, target: this.rawBars.length });\n      }\n      return { added: totalAdded, genesis };\n    })();\n    const wrapped = run.finally(() => {\n      if (this.replayBackfillInflight === wrapped) this.replayBackfillInflight = null;\n    });\n    this.replayBackfillInflight = wrapped;\n    return wrapped;\n  }\n  /** Reveal the next queued bar through the live-bar path — or complete the bar forming\n   *  tick by tick; the last one ends the replay. */`,
  1,
]);

/** Step: load forward history when the queue runs low. */
export const stepLoadForward = Object.freeze([
  `    this.applyBar(bar);\n    this.completeReveal(bar);\n    this.prefetchTicks();\n    return true;`,
  `    this.applyBar(bar);\n    this.completeReveal(bar);\n    this.prefetchTicks();\n    if (queue.length <= 160 && !this.replayForwardExhausted) void this.replayLoadForward();\n    return true;`,
  1,
]);

/** Replay state: expose forwardExhausted. */
export const stateForwardExhausted = Object.freeze([
  `      nextTime: this.replayForming?.bar.time ?? this.replayQueue?.[0]?.time ?? null,\n      intervalMs: this.replayIntervalMs\n    };`,
  `      nextTime: this.replayForming?.bar.time ?? this.replayQueue?.[0]?.time ?? null,\n      intervalMs: this.replayIntervalMs,\n      forwardExhausted: this.replayForwardExhausted !== false\n    };`,
  1,
]);

/** Step: on an empty queue, load forward before ending Replay as finished. */
export const stepQueueDrained = Object.freeze([
  `    this.events.emit("replay:step", { cursorTime: bar.time, remaining: queue.length });\n    if (queue.length === 0) this.endReplay("finished", { restore: true, resume: true });`,
  `    this.events.emit("replay:step", { cursorTime: bar.time, remaining: queue.length });\n    if (queue.length === 0) {\n      if (!this.replayForwardExhausted && typeof this.feed.loadRange === "function") {\n        void this.replayLoadForward().then((added) => {\n          if (this.replayQueue && this.replayQueue.length === 0 && added === 0) {\n            this.endReplay("finished", { restore: true, resume: true });\n          }\n        });\n      } else {\n        this.endReplay("finished", { restore: true, resume: true });\n      }\n    }`,
  1,
]);

/** endReplay: decide needTailReload. */
export const endReplayTailReload = Object.freeze([
  `  endReplay(reason, opts) {\n    const queue = this.replayQueue;\n    if (!queue) return;`,
  `  endReplay(reason, opts) {\n    const queue = this.replayQueue;\n    if (!queue) return;\n    const needTailReload = opts.restore && opts.resume && reason !== "finished" && reason !== "market" && this.replayForwardExhausted === false && typeof this.feed.loadRange === "function";`,
  1,
]);

/** endReplay: resume live, heal or reload the live tail. */
export const endReplayResume = Object.freeze([
  `    if (opts.resume && this.config.live) {\n      this.startLive();\n      const last = this.rawBars[this.rawBars.length - 1];\n      if (last && this.canHeal()) void this.healGap(last.time);\n    }\n    if (reason) this.events.emit("replay:end", { reason });`,
  `    if (opts.resume && this.config.live) {\n      this.startLive();\n      const last = this.rawBars[this.rawBars.length - 1];\n      if (last && this.canHeal() && !needTailReload) void this.healGap(last.time);\n    }\n    this.replayForwardExhausted = true;\n    this.replayForwardInflight = null;\n    if (needTailReload) void this.loadLiveTailAfterReplay(depth ? depth.bars ?? 350 : 350);\n    if (reason) this.events.emit("replay:end", { reason });`,
  1,
]);

export const PAIRS = Object.freeze({ facadeLoadMore, replayCarry, carryDepth, setMarket, setMarketDepth, carryRestore, startLiveGuard, tapeCut, replayStart, replayMethods, stepLoadForward, stateForwardExhausted, stepQueueDrained, endReplayTailReload, endReplayResume });
export const MARKET_PAIRS = Object.freeze(['facadeLoadMore', 'replayCarry', 'carryDepth', 'setMarket', 'setMarketDepth', 'carryRestore', 'startLiveGuard']);
export const STEP_PAIRS = Object.freeze(['tapeCut', 'replayStart', 'replayMethods', 'stepLoadForward', 'stateForwardExhausted', 'stepQueueDrained', 'endReplayTailReload', 'endReplayResume']);
export const ORDER = Object.freeze([...MARKET_PAIRS, ...STEP_PAIRS]);

export function apply(src, names = ORDER) {
  return applyPairs(MODULE, PAIRS, names, src);
}
