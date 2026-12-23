// Preservation tests for the FXCM candle sync and chart lag bugfix
// (.kiro/specs/fxcm-candle-sync-lag). They lock in behavior the fix must NOT change, so they pass
// on the unfixed code and must keep passing after it.
//
//   3.1  bucket times on 1m, 2m, 3m, 5m, 15m, 30m, 1h, D, W and M (Requirements 3.2, 3.3)
//        forming bars on 1m, 5m, 15m, 30m and 1h stay monotonic (Requirement 3.4)
//   3.2  official rows (volume > 0) come back from getBars unchanged (Requirement 3.1)
//        equity CFD rows, including volume-0 rows, come back unchanged (Requirement 3.8)
//   3.3  lite hardware keeps the lite config; nominal normal and ultra hardware keep today's
//        config (Requirement 3.11)
//
// Server modules are staged into a temp directory (VM layout) and use ':memory:' databases.
// device-tier.js runs in a fresh vm context per profile, as the WebView runs it at document_start.
// No test reads azure.key, prints secrets or opens a network connection.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { stageServer } from './helpers/stage-server.mjs';

const NUM_RUNS = 200;
const DAY = 86_400_000;
const iso = ms => new Date(ms).toISOString();
// node:sqlite returns null-prototype rows; compare OHLCV fields as plain objects.
const plain = b => b && ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });

// Legacy reference, FROZEN at the pre-fix version (HEAD b7b90ff). `bucketTimeForTf` and STEP_MS
// are copied verbatim from azure-fxcm/candle-db.mjs, and the New York session helpers it calls are
// copied verbatim from desktop/fxcm/canonical-bars.mjs, so the reference does not depend on the
// modules the fix changes. Do not update this copy when the fix lands: 1m–1h, D, W and M must keep
// these bucket times. 2h and 4h are intentionally left out (they move to the NY 17:00 grid).
const legacyBucketTimeForTf = (() => {
  // --- canonical-bars.mjs (pre-fix) ---
  const DAY_MS = 86_400_000;
  const NY_DTF = (() => {
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
      });
    } catch { return null; }
  })();
  const nyOffsetCache = new Map();

  function nyParts(ms) {
    let y = 0, m = 0, d = 0, h = 0;
    for (const p of NY_DTF.formatToParts(new Date(ms))) {
      if (p.type === 'year') y = +p.value;
      else if (p.type === 'month') m = +p.value;
      else if (p.type === 'day') d = +p.value;
      else if (p.type === 'hour') h = (+p.value) % 24;
    }
    return { y, m, d, h };
  }

  function nyTradingMs(ms) {
    const hr = Math.floor(ms / 3_600_000);
    let offset = nyOffsetCache.get(hr);
    if (offset === undefined) {
      if (!NY_DTF) offset = 2 * 3_600_000;
      else {
        const { y, m, d, h } = nyParts(hr * 3_600_000);
        offset = Date.UTC(y, m - 1, d, h) - hr * 3_600_000 + 7 * 3_600_000;
      }
      if (nyOffsetCache.size > 512) nyOffsetCache.delete(nyOffsetCache.keys().next().value);
      nyOffsetCache.set(hr, offset);
    }
    return ms + offset;
  }

  function nyTradingDayIndex(ms) {
    return Math.floor(nyTradingMs(ms) / DAY_MS);
  }

  function nyTradingWeekIndex(ms) {
    // 1970-01-04 (Sun) is epoch day 3; aligns with FXCM Sat 17:00 NY (Sat 22:00 UTC EST / 21:00 EDT) weekly bars.
    return Math.floor((nyTradingDayIndex(ms) - 3) / 7);
  }

  function nyTradingMonthIndex(ms) {
    const d = new Date(nyTradingMs(ms));
    return d.getUTCFullYear() * 12 + d.getUTCMonth();
  }

  function nyTradingDayStartUtcMs(dayIdx) {
    const target = new Date(dayIdx * DAY_MS);
    const y = target.getUTCFullYear();
    const m = target.getUTCMonth() + 1;
    const d = target.getUTCDate();
    const prevEveUtc = Date.UTC(y, m - 1, d - 1, 17, 0, 0);
    if (!NY_DTF) return prevEveUtc + 5 * 3_600_000;
    const p = nyParts(prevEveUtc);
    let exact = prevEveUtc + (prevEveUtc - Date.UTC(p.y, p.m - 1, p.d, p.h));
    const p2 = nyParts(exact);
    const diff = prevEveUtc - Date.UTC(p2.y, p2.m - 1, p2.d, p2.h);
    if (diff) exact += diff;
    return exact;
  }

  function nyTradingDayStartMs(dayIdx) {
    return nyTradingDayStartUtcMs(dayIdx);
  }

  function nyTradingWeekStartMs(weekIdx) {
    return nyTradingDayStartUtcMs(weekIdx * 7 + 3);
  }

  // --- candle-db.mjs (pre-fix) ---
  const STEP_MS = {
    '1': 60_000,
    '2': 120_000,
    '3': 180_000,
    '5': 300_000,
    '15': 900_000,
    '30': 1_800_000,
    '60': 3_600_000,
    '120': 7_200_000,
    '240': 14_400_000,
    D: 86_400_000,
    W: 604_800_000,
    M: 2_592_000_000,
  };

  function bucketTimeForTf(ms, tf) {
    if (tf === 'D') return nyTradingDayStartMs(nyTradingDayIndex(ms));
    if (tf === 'W') return nyTradingWeekStartMs(nyTradingWeekIndex(ms));
    if (tf === 'M') {
      const idx = nyTradingMonthIndex(ms);
      const y = Math.floor(idx / 12);
      const m = idx % 12;
      const prevLast = new Date(Date.UTC(y, m, 0));
      return nyTradingDayStartMs(Math.floor(prevLast.getTime() / 86_400_000) + 1);
    }
    const step = STEP_MS[tf];
    return step ? Math.floor(ms / step) * step : ms;
  }

  return bucketTimeForTf;
})();

const MIN_MS = Date.UTC(2015, 0, 1);
const MAX_MS = Date.UTC(2030, 11, 31, 23, 59, 59, 999);
const year = fc.integer({ min: 2015, max: 2030 });

// US DST transitions (rules in force since 2007): second Sunday of March 02:00 EST = 07:00 UTC,
// first Sunday of November 02:00 EDT = 06:00 UTC.
function nyDstTransitionMs(y, which) {
  if (which === 'spring') {
    const dow = new Date(Date.UTC(y, 2, 1)).getUTCDay();
    return Date.UTC(y, 2, 1 + ((7 - dow) % 7) + 7, 7);
  }
  const dow = new Date(Date.UTC(y, 10, 1)).getUTCDay();
  return Date.UTC(y, 10, 1 + ((7 - dow) % 7), 6);
}

// Any millisecond from 2015 to 2030.
const anyTime = fc.integer({ min: MIN_MS, max: MAX_MS });
// Within 4 days of a NY DST change (covers the Friday close, the Sunday session open and the
// first full week on the new offset).
const nearDst = fc
  .record({ y: year, which: fc.constantFrom('spring', 'fall'), offset: fc.integer({ min: -4 * DAY, max: 4 * DAY }) })
  .map(({ y, which, offset }) => nyDstTransitionMs(y, which) + offset);
// Around the NY 17:00 session edge (21:00 UTC summer, 22:00 UTC winter) at month starts and ends.
const nearSessionEdge = fc
  .record({
    y: year,
    mo: fc.integer({ min: 0, max: 11 }),
    d: fc.constantFrom(1, 2, 28, 29, 30, 31),
    h: fc.integer({ min: 19, max: 23 }),
    ms: fc.integer({ min: 0, max: 3_599_999 }),
  })
  .map(({ y, mo, d, h, ms }) => Date.UTC(y, mo, d, h) + ms);
const bucketTimestamp = fc.oneof(
  { arbitrary: anyTime, weight: 2 },
  { arbitrary: nearDst, weight: 1 },
  { arbitrary: nearSessionEdge, weight: 1 },
);

// Timeframes whose bucket times must not change (2h and 4h are excluded on purpose).
const BUCKET_TFS = ['1', '2', '3', '5', '15', '30', '60', 'D', 'W', 'M'];

function assertMatchesLegacy(bucketFn) {
  fc.assert(
    fc.property(bucketTimestamp, ms => {
      const actual = Object.fromEntries(BUCKET_TFS.map(tf => [tf, iso(bucketFn(ms, tf))]));
      const expected = Object.fromEntries(BUCKET_TFS.map(tf => [tf, iso(legacyBucketTimeForTf(ms, tf))]));
      assert.deepEqual(actual, expected, `bucket times for ${iso(ms)}`);
    }),
    { numRuns: NUM_RUNS },
  );
}

// Non-equity FXCM symbols with their price grid. Prices are base + k * tick, rounded to the grid.
const SYMBOLS = Object.freeze({
  XAUUSD: { base: 2000, tick: 0.01, digits: 2 },
  EURUSD: { base: 1.1, tick: 0.00001, digits: 5 },
  USOIL: { base: 70, tick: 0.001, digits: 3 },
});
const priceOf = (symbol, k) => {
  const { base, tick, digits } = SYMBOLS[symbol];
  return Number((base + k * tick).toFixed(digits));
};
const priceStep = fc.integer({ min: -2000, max: 2000 });
const FORMING_TFS = ['1', '5', '15', '30', '60'];

// One hydrated series plus increasing ticks that all fall inside one bucket B.
//   roll: the hydrated official bar is the previous bucket (B - step); the first tick rolls a new
//         provisional bar at B and the later ticks update it.
//   same: the hydrated official bar is B itself (a partial PriceHistoryAPI bar); every tick
//         updates it.
const formingCase = fc.constantFrom(...FORMING_TFS).chain(tf => {
  const step = Number(tf) * 60_000;
  return fc.record({
    tf: fc.constant(tf),
    step: fc.constant(step),
    symbol: fc.constantFrom(...Object.keys(SYMBOLS)),
    mode: fc.constantFrom('roll', 'same'),
    at: fc.integer({ min: MIN_MS, max: MAX_MS }),
    official: fc.record({
      open: priceStep,
      close: priceStep,
      up: fc.integer({ min: 0, max: 300 }),
      down: fc.integer({ min: 0, max: 300 }),
      volume: fc.integer({ min: 1, max: 50_000 }),
    }),
    ticks: fc
      .uniqueArray(fc.record({ offset: fc.integer({ min: 0, max: step - 1 }), k: priceStep }), {
        minLength: 1,
        maxLength: 40,
        selector: t => t.offset,
      })
      .map(ts => ts.sort((a, b) => a.offset - b.offset)),
  });
});

// --- 3.2 official rows and equities ---
// Timeframes candle-db stores (LIVE_TFS). server.mjs builds 2m and 3m from 1m and never stores them.
const STORED_TFS = ['1', '5', '15', '30', '60', '120', '240', 'D', 'W', 'M'];
const OFFICIAL_SYMBOLS = Object.freeze({
  ...SYMBOLS,
  GBPUSD: { base: 1.27, tick: 0.00001, digits: 5 },
  NAS100: { base: 21000, tick: 0.01, digits: 2 },
  BTCUSD: { base: 46000, tick: 0.1, digits: 1 },
});
// The suffixes matched by isEquitySymbol in canonical-bars.mjs (checked by a precondition test).
const EQUITY_SUFFIXES = Object.freeze(['US', 'EXT', 'DE', 'FR', 'UK', 'AU', 'HK', 'IT', 'ES', 'NL', 'CH', 'CA']);
// Roots must not start with a crypto prefix (isCryptoSymbol), so they stay plain equities.
const EQUITY_ROOTS = Object.freeze(['AAPL', 'TSLA', 'NVDA', 'SAP', 'BMW', 'AIR', 'BHP', 'HSBC', 'ENI', 'ASML', 'NESN', 'SHOP']);
// Equity prices stay within about ±8% of each other, far below the 20% spike rules that
// canonicalizeBars applies to volume-0 rows for every symbol (Requirement 3.5).
const EQUITY_PRICE = Object.freeze({ base: 150, tick: 0.01, digits: 2, kMax: 600, wickMax: 200 });

// Trading-day indices follow nyTradingDayIndex: day d starts at 17:00 New York on the evening
// before, and days whose UTC weekday is Mon–Fri are FXCM sessions. Epoch day 4 is Mon 1970-01-05,
// so trading day = 4 + 7 * week + weekday (weekday 0–4). The same `week` is the nyTradingWeekIndex.
const FIRST_WEEK = Math.ceil((Date.UTC(2015, 0, 5) / DAY - 4) / 7);
const LAST_WEEK = Math.floor((Date.UTC(2030, 11, 16) / DAY - 4) / 7);
const FIRST_MONTH = 2015 * 12;
const LAST_MONTH = 2030 * 12 + 11;
const isIntradayTf = tf => !['D', 'W', 'M'].includes(tf);
const daySlots = tf => (isIntradayTf(tf) ? DAY / (Number(tf) * 60_000) : 1);

// Bar start `pos` periods after the series start, on the FXCM grid: intraday bars are
// trading-day start + slot * step (2H and 4H therefore sit on the NY 17:00 grid, never on the
// UTC-midnight grid), D bars are trading-day starts, W bars are trading-week starts, M bars start
// at 17:00 New York on the last day of the previous month. Weekends are skipped.
function gridTime(cb, { tf, week, weekday, slot, month }, pos) {
  if (tf === 'W') return cb.nyTradingWeekStartMs(week + pos);
  if (tf === 'M') {
    const idx = month + pos;
    return cb.nyTradingDayStartMs(Date.UTC(Math.floor(idx / 12), idx % 12, 1) / DAY);
  }
  const slots = daySlots(tf);
  const g = slot + pos;
  const day = weekday + Math.floor(g / slots);
  const start = cb.nyTradingDayStartMs(4 + 7 * (week + Math.floor(day / 5)) + (day % 5));
  return tf === 'D' ? start : start + (g % slots) * Number(tf) * 60_000;
}

// Mostly contiguous bars, with occasional gaps (up to two trading days intraday).
const gapArb = maxGap => fc.oneof(
  { arbitrary: fc.constant(1), weight: 3 },
  { arbitrary: fc.integer({ min: 2, max: maxGap }), weight: 1 },
);
const officialVolume = fc.integer({ min: 1, max: 50_000 });
const equityVolume = fc.oneof(
  { arbitrary: fc.constant(0), weight: 2 },
  { arbitrary: fc.integer({ min: 1, max: 50_000 }), weight: 1 },
);

// One series of bars with unique, increasing times on one stored tf, plus how it is written
// (split into an older and a newer putBars page, in either order) and read back.
const seriesCase = ({ symbol, kMax, wickMax, volume }) =>
  fc.constantFrom(...STORED_TFS).chain(tf => {
    const slots = daySlots(tf);
    const maxGap = slots > 1 ? 2 * slots : tf === 'D' ? 5 : 3;
    const k = fc.integer({ min: -kMax, max: kMax });
    const wick = fc.integer({ min: 0, max: wickMax });
    return fc.record({
      symbol,
      tf: fc.constant(tf),
      week: fc.integer({ min: FIRST_WEEK, max: LAST_WEEK }),
      weekday: fc.integer({ min: 0, max: 4 }),
      slot: fc.integer({ min: 0, max: slots - 1 }),
      month: fc.integer({ min: FIRST_MONTH, max: LAST_MONTH }),
      bars: fc.array(fc.record({ gap: gapArb(maxGap), open: k, close: k, up: wick, down: wick, volume }), {
        minLength: 1,
        maxLength: 40,
      }),
      split: fc.nat(),
      newerFirst: fc.boolean(),
      lim: fc.nat(),
      to: fc.nat(),
    });
  });

const officialCase = seriesCase({ symbol: fc.constantFrom(...Object.keys(OFFICIAL_SYMBOLS)), kMax: 2000, wickMax: 300, volume: officialVolume });
const equityCase = seriesCase({ symbol: fc.constantFrom(...EQUITY_ROOTS), kMax: EQUITY_PRICE.kMax, wickMax: EQUITY_PRICE.wickMax, volume: equityVolume });

function buildSeries(cb, c, spec) {
  const at = (p, ticks) => Number((p + ticks * spec.tick).toFixed(spec.digits));
  let pos = 0;
  return c.bars.map((r, i) => {
    if (i) pos += r.gap;
    const open = at(spec.base, r.open);
    const close = at(spec.base, r.close);
    // A volume-0 bar with no range is a flat stub, which Requirement 3.5 filters on weekend UTC
    // times for every symbol. Give such bars a one-tick range so they are ordinary volume-0 rows.
    const up = r.volume === 0 && open === close && r.up + r.down === 0 ? 1 : r.up;
    return {
      time: gridTime(cb, c, pos),
      open,
      high: at(Math.max(open, close), up),
      low: at(Math.min(open, close), -r.down),
      close,
      volume: r.volume,
    };
  });
}

function assertSeriesPrecondition(cb, tf, bars, where) {
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const at = `${where} bar ${iso(b.time)}`;
    if (i) assert.ok(b.time > bars[i - 1].time, `precondition: ${at} times strictly increase`);
    assert.ok(b.low > 0 && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close), `precondition: ${at} valid OHLC`);
    if (tf === 'W' || tf === 'M') continue;
    const dow = new Date(cb.nyTradingDayIndex(b.time) * DAY).getUTCDay();
    assert.ok(dow >= 1 && dow <= 5, `precondition: ${at} inside a Mon–Fri FXCM session`);
    const step = isIntradayTf(tf) ? Number(tf) * 60_000 : DAY;
    assert.equal(cb.nyTradingMs(b.time) % step, 0, `precondition: ${at} on the NY 17:00 session grid`);
  }
}

// Writes the series as two disjoint putBars pages (the server stores live refreshes and older
// history pages separately) and checks that every row is accepted.
function storeInPages(db, symbol, c, bars) {
  const split = c.split % (bars.length + 1);
  const pages = [bars.slice(0, split), bars.slice(split)];
  if (c.newerFirst) pages.reverse();
  for (const page of pages) {
    assert.equal(db.putBars(symbol, c.tf, page), page.length, `${symbol} ${c.tf}: putBars keeps every row of the page`);
  }
}

// Live read of everything, live read with a limit, and a historical read (`to`) with a limit.
function assertServedUnchanged(db, symbol, c, bars) {
  const n = bars.length;
  const where = `${symbol} ${c.tf} ${iso(bars[0].time)}..${iso(bars.at(-1).time)} (${n} bars)`;
  assert.deepEqual(db.getBars(symbol, c.tf, 0, 5000).map(plain), bars, `${where}: live read returns every row unchanged`);
  const lim = 1 + (c.lim % n);
  assert.deepEqual(db.getBars(symbol, c.tf, 0, lim).map(plain), bars.slice(-lim), `${where}: live read, limit ${lim}`);
  const j = c.to % n;
  assert.deepEqual(
    db.getBars(symbol, c.tf, bars[j].time, lim).map(plain),
    bars.slice(0, j + 1).slice(-lim),
    `${where}: historical read to ${iso(bars[j].time)}, limit ${lim}`,
  );
}

// --- 3.3 device tier ---
const DEVICE_TIER_SOURCE = readFileSync(new URL('../macos/device-tier.js', import.meta.url), 'utf8');

// Frozen pre-fix copy (HEAD b7b90ff) of TIER_CONFIGS in desktop/macos/device-tier.js. Do not update
// it when the fix lands: without Low Power Mode, thermal pressure or slow frames, the effective
// config must stay exactly these values on every hardware tier (Requirement 3.11).
const FROZEN_TIER_CONFIGS = Object.freeze({
  lite: Object.freeze({
    tier: 'lite',
    maxDpr: 1.5,
    tickPollMs: 500,
    tickPollHiddenMs: 3000,
    adjacentPrefetchMax: 2,
    maxBarMemo: 16,
    maxRetainBars: 4000,
    indicatorFlushMs: 180,
    maxBackfillTarget: 600,
    warmDelayMs: 1200,
    maxMemEntries: 48,
    smoothMotion: false,
  }),
  normal: Object.freeze({
    tier: 'normal',
    maxDpr: 2.0,
    tickPollMs: 250,
    tickPollHiddenMs: 1800,
    adjacentPrefetchMax: 6,
    maxBarMemo: 32,
    maxRetainBars: 12000,
    indicatorFlushMs: 0,
    maxBackfillTarget: 1200,
    warmDelayMs: 400,
    maxMemEntries: 128,
    smoothMotion: true,
  }),
  ultra: Object.freeze({
    tier: 'ultra',
    maxDpr: 2.0,
    tickPollMs: 120,
    tickPollHiddenMs: 1000,
    adjacentPrefetchMax: 12,
    maxBarMemo: 64,
    maxRetainBars: 24000,
    indicatorFlushMs: 0,
    maxBackfillTarget: 1800,
    warmDelayMs: 150,
    maxMemEntries: 256,
    smoothMotion: true,
  }),
});
// Foreground keys from design.md (they follow the hardware tier after the fix).
const FOREGROUND_KEYS = Object.freeze(['maxDpr', 'tickPollMs', 'smoothMotion', 'indicatorFlushMs']);
const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]));

// Loads device-tier.js in a fresh vm context.
//   native:  the Swift bridge sets window.__NC_DEVICE_PROFILE__ (Low Power Mode off, thermal
//            'nominal'); the canvas probe does not run.
//   browser: navigator.deviceMemory and navigator.hardwareConcurrency (either may be missing) plus
//            the Canvas2D probe. The stub clock jumps by `benchMs` once, inside the first fillRect,
//            so the probe measures exactly `benchMs`.
function loadDeviceTier(device) {
  const dataset = {};
  let clock = 0;
  let probed = false;
  const ctx = {
    fillStyle: '',
    fillRect() {
      if (probed) return;
      probed = true;
      clock += device.benchMs ?? 0;
    },
    beginPath() {},
    arc() {},
    fill() {},
  };
  const CustomEvent = class CustomEvent extends Event {
    constructor(type, init = {}) { super(type); this.detail = init.detail; }
  };
  const window = Object.assign(new EventTarget(), {
    devicePixelRatio: device.backingScale,
    __NC_DEVICE_PROFILE__: device.source === 'native'
      ? { source: 'native', ramGB: device.ramGB, cores: device.cores, arch: device.arch, lowPower: false, thermal: 'nominal', backingScale: device.backingScale }
      : undefined,
    CustomEvent,
  });
  const document = Object.assign(new EventTarget(), {
    readyState: 'complete',
    documentElement: { dataset },
    createElement: () => ({ width: 0, height: 0, getContext: () => ctx }),
  });
  const navigator = {};
  if (device.deviceMemory !== undefined) navigator.deviceMemory = device.deviceMemory;
  if (device.hardwareConcurrency !== undefined) navigator.hardwareConcurrency = device.hardwareConcurrency;
  vm.runInNewContext(DEVICE_TIER_SOURCE, { window, document, navigator, performance: { now: () => clock }, CustomEvent });
  return { api: window.__ncDeviceTier, dataset, probed };
}

const describeDevice = d => (d.source === 'native'
  ? `native ${d.ramGB} GB / ${d.cores} cores ${d.arch} @${d.backingScale}x`
  : `browser deviceMemory ${d.deviceMemory ?? 'missing'} / hardwareConcurrency ${d.hardwareConcurrency ?? 'missing'} / probe ${d.benchMs} ms @${d.backingScale}x`);

function assertTierConfig(device, expected) {
  const where = describeDevice(device);
  const { api, dataset, probed } = loadDeviceTier(device);
  if (device.source === 'browser') assert.equal(probed, true, `precondition: ${where}: the browser path runs the canvas probe`);
  assert.deepEqual(
    {
      tier: api.tier,
      ncTier: dataset.ncTier,
      // The hardwareTier getter arrives with task 10.1. Without pressure it equals the tier.
      hardwareTier: api.hardwareTier ?? expected,
      foreground: pick(api.config, FOREGROUND_KEYS),
      // Spread into this realm: the vm config object has another realm's Object.prototype.
      config: { ...api.config },
    },
    {
      tier: expected,
      ncTier: expected,
      hardwareTier: expected,
      foreground: pick(FROZEN_TIER_CONFIGS[expected], FOREGROUND_KEYS),
      config: { ...FROZEN_TIER_CONFIGS[expected] },
    },
    `${where}: ${expected} tier with the pre-fix ${expected} config`,
  );
}

// The Swift bridge rounds ramGB to 0.1 GB and sends arch 'arm64' or 'x86_64'.
const tenthsGB = (min, max) => fc.integer({ min: Math.round(min * 10), max: Math.round(max * 10) }).map(n => n / 10);
const missing = arb => fc.option(arb, { nil: undefined });
// ramGB 0 (and a missing deviceMemory) means "unknown" and is not a lite trigger.
const LITE_RAM = fc.oneof(fc.constant(0.25), tenthsGB(0.1, 6));
const MID_RAM = tenthsGB(6.1, 15.9);
const BIG_RAM = tenthsGB(16, 128);
const OK_RAM = tenthsGB(6.1, 128);
const LITE_CORES = fc.integer({ min: 1, max: 4 });
const OK_CORES = fc.integer({ min: 5, max: 64 });
const coresIn = (min, max) => fc.integer({ min, max });
// classify(): benchMs > 28 is lite, benchMs < 12 is required for ultra.
const SLOW_PROBE = fc.double({ min: 28, max: 1000, minExcluded: true, noNaN: true });
const OK_PROBE = fc.double({ min: 0, max: 28, noNaN: true });
const FAST_PROBE = fc.double({ min: 0, max: 12, maxExcluded: true, noNaN: true });
const MID_PROBE = fc.double({ min: 12, max: 28, noNaN: true });
const ARCH = fc.constantFrom('x86_64', 'arm64');
const SCALE = fc.constantFrom(1, 2);
const nativeDevice = ({ ramGB, cores, arch = ARCH }) =>
  fc.record({ source: fc.constant('native'), ramGB, cores, arch, backingScale: SCALE });
const browserDevice = ({ deviceMemory, hardwareConcurrency, benchMs }) =>
  fc.record({ source: fc.constant('browser'), deviceMemory, hardwareConcurrency, benchMs, backingScale: SCALE });

// Each lite trigger on its own; the other inputs range up to ultra-class hardware.
const liteDevice = fc.oneof(
  // RAM ≤ 6 GB.
  nativeDevice({ ramGB: LITE_RAM, cores: OK_CORES }),
  browserDevice({ deviceMemory: LITE_RAM, hardwareConcurrency: OK_CORES, benchMs: OK_PROBE }),
  // ≤ 4 cores. A browser without navigator.hardwareConcurrency counts as 4 cores.
  nativeDevice({ ramGB: OK_RAM, cores: LITE_CORES }),
  browserDevice({ deviceMemory: missing(OK_RAM), hardwareConcurrency: missing(LITE_CORES), benchMs: OK_PROBE }),
  // Canvas probe > 28 ms (browser only: native profiles skip the probe).
  browserDevice({ deviceMemory: missing(OK_RAM), hardwareConcurrency: OK_CORES, benchMs: SLOW_PROBE }),
);

// Nominal hardware above the lite bar, labeled with today's tier.
const ultraDevice = fc.oneof(
  nativeDevice({ ramGB: BIG_RAM, cores: coresIn(10, 64), arch: fc.constant('x86_64') }),
  nativeDevice({ ramGB: BIG_RAM, cores: coresIn(8, 64), arch: fc.constant('arm64') }),
  // Real browsers cap deviceMemory at 8, but the code path exists.
  browserDevice({ deviceMemory: BIG_RAM, hardwareConcurrency: coresIn(10, 64), benchMs: FAST_PROBE }),
);
const normalDevice = fc.oneof(
  nativeDevice({ ramGB: MID_RAM, cores: OK_CORES }),
  nativeDevice({ ramGB: BIG_RAM, cores: coresIn(5, 9), arch: fc.constant('x86_64') }),
  nativeDevice({ ramGB: BIG_RAM, cores: coresIn(5, 7), arch: fc.constant('arm64') }),
  // A missing deviceMemory (WebKit) never promotes to ultra.
  browserDevice({ deviceMemory: missing(MID_RAM), hardwareConcurrency: OK_CORES, benchMs: OK_PROBE }),
  browserDevice({ deviceMemory: missing(OK_RAM), hardwareConcurrency: coresIn(5, 9), benchMs: OK_PROBE }),
  browserDevice({ deviceMemory: BIG_RAM, hardwareConcurrency: coresIn(10, 64), benchMs: MID_PROBE }),
);
const nominalCase = fc.oneof(
  ultraDevice.map(device => ({ expected: 'ultra', device })),
  normalDevice.map(device => ({ expected: 'normal', device })),
);

const nat = (ramGB, cores, arch = 'x86_64') => ({ source: 'native', ramGB, cores, arch, backingScale: 2 });
const web = (deviceMemory, hardwareConcurrency, benchMs) => ({ source: 'browser', deviceMemory, hardwareConcurrency, benchMs, backingScale: 2 });
// Both sides of every threshold in classify() for nominal profiles.
const TIER_BOUNDARIES = Object.freeze([
  // RAM: ≤ 6 GB is lite.
  [nat(6, 8), 'lite'],
  [nat(6, 12, 'arm64'), 'lite'],
  [nat(6.1, 8), 'normal'],
  // Cores: ≤ 4 is lite.
  [nat(16, 4, 'arm64'), 'lite'],
  [nat(16, 5), 'normal'],
  [web(8, undefined, 5), 'lite'],
  // Canvas probe: > 28 ms is lite, exactly 28 ms is not.
  [web(8, 8, 28.001), 'lite'],
  [web(16, 12, 28.001), 'lite'],
  [web(8, 8, 28), 'normal'],
  [web(undefined, 8, 5), 'normal'],
  // Ultra: ≥ 16 GB with ≥ 10 cores (or Apple Silicon with ≥ 8), and a probe under 12 ms.
  [nat(16, 12), 'ultra'], // this Mac: MacBookPro16,1, 16 GB, 12 logical cores
  [nat(16, 10), 'ultra'],
  [nat(16, 9), 'normal'],
  [nat(15.9, 12), 'normal'],
  [nat(16, 8, 'arm64'), 'ultra'],
  [nat(16, 7, 'arm64'), 'normal'],
  [web(16, 10, 11.99), 'ultra'],
  [web(16, 10, 12), 'normal'],
]);

describe('fxcm sync preservation', () => {
  let staged;
  before(async () => { staged = await stageServer(); });
  after(() => staged?.cleanup());

  describe('bucket times and forming bars', () => {
    test('legacy reference: D bars start at 17:00 New York on both sides of a DST change', () => {
      // Precondition for the DST generator: the frozen reference really moves with New York time.
      assert.equal(iso(nyDstTransitionMs(2026, 'spring')), '2026-03-08T07:00:00.000Z');
      assert.equal(iso(nyDstTransitionMs(2026, 'fall')), '2026-11-01T06:00:00.000Z');
      assert.equal(iso(legacyBucketTimeForTf(Date.UTC(2026, 2, 6, 12), 'D')), '2026-03-05T22:00:00.000Z');
      assert.equal(iso(legacyBucketTimeForTf(Date.UTC(2026, 2, 9, 12), 'D')), '2026-03-08T21:00:00.000Z');
      assert.equal(iso(legacyBucketTimeForTf(Date.UTC(2026, 10, 3, 12), 'D')), '2026-11-02T22:00:00.000Z');
    });

    // **Validates: Requirements 3.2, 3.3**
    test('candle-db bucketTimeForTf keeps the pre-fix bucket times on 1m–1h, D, W and M', () => {
      const { bucketTimeForTf } = staged.candleDb;
      assert.equal(typeof bucketTimeForTf, 'function', 'candle-db must keep exporting bucketTimeForTf');
      assertMatchesLegacy(bucketTimeForTf);
    });

    // **Validates: Requirements 3.2, 3.3**
    test('canonical-bars fxcmBucketTime keeps the pre-fix bucket times on 1m–1h, D, W and M', t => {
      const { fxcmBucketTime } = staged.canonicalBars;
      if (typeof fxcmBucketTime !== 'function') {
        t.skip('fxcmBucketTime is not exported yet (task 5.1)');
        return;
      }
      assertMatchesLegacy(fxcmBucketTime);
    });

    // **Validates: Requirements 3.4**
    test('forming bars on 1m, 5m, 15m, 30m and 1h stay monotonic for increasing ticks', () => {
      fc.assert(
        fc.property(formingCase, c => {
          const price = k => priceOf(c.symbol, k);
          const tick = SYMBOLS[c.symbol].tick;
          const bucket = Math.floor(c.at / c.step) * c.step;
          const o = { open: price(c.official.open), close: price(c.official.close) };
          const official = {
            time: c.mode === 'roll' ? bucket - c.step : bucket,
            open: o.open,
            high: Number((Math.max(o.open, o.close) + c.official.up * tick).toFixed(SYMBOLS[c.symbol].digits)),
            low: Number((Math.min(o.open, o.close) - c.official.down * tick).toFixed(SYMBOLS[c.symbol].digits)),
            close: o.close,
            volume: c.official.volume,
          };

          const db = staged.openDb();
          try {
            // Ticks only update series that were hydrated by putBars.
            db.putBars(c.symbol, c.tf, [official]);
            assert.deepEqual(db.getBars(c.symbol, c.tf).map(plain), [official], 'precondition: series hydrated');

            const open = c.mode === 'roll' ? official.close : official.open;
            let high = c.mode === 'roll' ? open : official.high;
            let low = c.mode === 'roll' ? open : official.low;
            const volume = c.mode === 'roll' ? 0 : official.volume;
            let seen = null;
            for (const { offset, k } of c.ticks) {
              const bid = price(k);
              db.onTick(c.symbol, bucket + offset, bid);
              high = Math.max(high, bid);
              low = Math.min(low, bid);

              const bars = db.getBars(c.symbol, c.tf, 0, 10).map(plain);
              const cur = bars.at(-1);
              const where = `${c.symbol} ${c.tf} ${c.mode} tick ${iso(bucket + offset)} bid ${bid}`;
              assert.deepEqual(
                bars.map(b => iso(b.time)),
                (c.mode === 'roll' ? [official.time, bucket] : [bucket]).map(iso),
                `${where}: one forming bar in the tick bucket, no extra candle`,
              );
              if (c.mode === 'roll') assert.deepEqual(bars[0], official, `${where}: closed official bar unchanged`);
              assert.deepEqual(cur, { time: bucket, open, high, low, close: bid, volume }, `${where}: forming bar`);
              assert.ok(cur.high >= Math.max(cur.open, cur.close) && cur.low <= Math.min(cur.open, cur.close), `${where}: OHLC range`);
              if (seen) {
                assert.ok(cur.high >= seen.high, `${where}: high never decreases`);
                assert.ok(cur.low <= seen.low, `${where}: low never increases`);
                assert.ok(cur.volume >= seen.volume, `${where}: volume never decreases`);
                assert.equal(cur.open, seen.open, `${where}: open stays fixed inside the bucket`);
              }
              seen = cur;
            }
          } finally {
            db.close();
          }
        }),
        { numRuns: NUM_RUNS },
      );
    });
  });

  describe('official rows and equities', () => {
    test('series generator: 4H bars sit on the New York 17:00 grid in winter and summer', () => {
      // Precondition for the generators: 2H/4H rows are placed on FXCM's grid, not the UTC grid,
      // so the fix (which drops off-grid volume-0 120/240 rows) cannot affect these properties.
      const cb = staged.canonicalBars;
      const hours = (y, m, d) => {
        const dayIdx = Date.UTC(y, m, d) / DAY; // trading day that starts 17:00 New York the evening before
        const c = { tf: '240', week: Math.floor((dayIdx - 4) / 7), weekday: (dayIdx - 4) % 7, slot: 0, month: 0 };
        return [0, 1, 2, 3, 4, 5, 6].map(pos => iso(gridTime(cb, c, pos)).slice(5, 13));
      };
      // Tue 22 Dec 2026 (winter, the bugfix evidence day): no 16:00 UTC bar; Tue rolls into Wed.
      assert.deepEqual(hours(2026, 11, 22), ['12-21T22', '12-22T02', '12-22T06', '12-22T10', '12-22T14', '12-22T18', '12-22T22']);
      // Tue 14 Jul 2026 (summer): one hour earlier in UTC.
      assert.deepEqual(hours(2026, 6, 14), ['07-13T21', '07-14T01', '07-14T05', '07-14T09', '07-14T13', '07-14T17', '07-14T21']);
      // Fri 18 Dec 2026: the next 4H bar after Friday's last one is Sunday 22:00 UTC (weekend skipped).
      assert.deepEqual(hours(2026, 11, 18).slice(5), ['12-18T18', '12-20T22']);
    });

    test('equity suffix list matches isEquitySymbol', () => {
      const { isEquitySymbol } = staged.canonicalBars;
      for (const suffix of EQUITY_SUFFIXES) {
        for (const root of EQUITY_ROOTS) assert.equal(isEquitySymbol(`${root}.${suffix}`), true, `${root}.${suffix} is an equity CFD`);
      }
      for (const symbol of Object.keys(OFFICIAL_SYMBOLS)) assert.equal(isEquitySymbol(symbol), false, `${symbol} is not an equity CFD`);
    });

    // **Validates: Requirements 3.1**
    test('official rows (volume > 0) stored through putBars come back from getBars with identical OHLCV', () => {
      fc.assert(
        fc.property(officialCase, c => {
          const cb = staged.canonicalBars;
          const bars = buildSeries(cb, c, OFFICIAL_SYMBOLS[c.symbol]);
          assertSeriesPrecondition(cb, c.tf, bars, `${c.symbol} ${c.tf}`);
          const db = staged.openDb();
          try {
            storeInPages(db, c.symbol, c, bars);
            assertServedUnchanged(db, c.symbol, c, bars);
          } finally {
            db.close();
          }
        }),
        { numRuns: NUM_RUNS },
      );
    });

    // **Validates: Requirements 3.8**
    test('equity CFD rows, including volume-0 rows, come back from getBars unchanged for every suffix', () => {
      fc.assert(
        fc.property(equityCase, c => {
          const cb = staged.canonicalBars;
          const bars = buildSeries(cb, c, EQUITY_PRICE);
          assertSeriesPrecondition(cb, c.tf, bars, `${c.symbol}.* ${c.tf}`);
          const db = staged.openDb();
          try {
            for (const suffix of EQUITY_SUFFIXES) {
              const symbol = `${c.symbol}.${suffix}`;
              storeInPages(db, symbol, c, bars);
              assertServedUnchanged(db, symbol, c, bars);
            }
          } finally {
            db.close();
          }
        }),
        { numRuns: NUM_RUNS },
      );
    });
  });

  // Nominal profiles only (Low Power Mode off, thermal 'nominal', no frame samples). Low Power
  // Mode and thermal pressure are covered by E9 and change with the fix.
  describe('device tier', () => {
    // **Validates: Requirements 3.11**
    test('lite hardware (≤ 6 GB RAM, ≤ 4 cores or a canvas probe > 28 ms) keeps the lite config', () => {
      fc.assert(fc.property(liteDevice, device => assertTierConfig(device, 'lite')), { numRuns: NUM_RUNS });
    });

    // **Validates: Requirements 3.11**
    test('nominal normal and ultra hardware keeps the pre-fix config', () => {
      fc.assert(fc.property(nominalCase, ({ device, expected }) => assertTierConfig(device, expected)), { numRuns: NUM_RUNS });
    });

    // **Validates: Requirements 3.11**
    test('tier boundaries: RAM ≤ 6 GB, ≤ 4 cores and probe > 28 ms are lite; ultra thresholds unchanged', () => {
      for (const [device, expected] of TIER_BOUNDARIES) assertTierConfig(device, expected);
    });
  });
});
