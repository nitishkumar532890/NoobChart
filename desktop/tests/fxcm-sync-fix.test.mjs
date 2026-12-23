// Fix-checking property tests for the FXCM candle sync and chart lag bugfix
// (.kiro/specs/fxcm-candle-sync-lag, design.md "Correctness Properties"). Each describe block
// checks one numbered design property against the fixed code; later property tasks add sibling
// blocks inside describe('fxcm sync fix properties').
//
//   Property 1  FXCM bucket grid (fxcmBucketTime in desktop/fxcm/canonical-bars.mjs)
//   Property 2  Server forming bars stay on grid and monotonic (azure-fxcm/candle-db.mjs onTick,
//               through the staged server copy)
//   Property 3  Provisional rows are re-anchored, official rows are untouched
//               (reanchorProvisional and getBars in azure-fxcm/candle-db.mjs, staged copy)
//   Property 4  Heal aggregation uses the FXCM grid and full periods (aggregateBarsIntoTf)
//   Property 5  Live open selection (startLiveBar, chooseLiveOpen and reconcileLiveBar in
//               desktop/macos/fxcm-provider.js, through the vm harness)
//   Property 6  Closed-bar patches are applied in place (patchClosedBars in
//               desktop/macos/fxcm-provider.js, through the vm harness)
//   Property 7  Only the settled prefix is stored (settledPrefix)
//   Property 8  Stale-heal merge keeps history (mergeHealedSeries in
//               desktop/macos/fxcm-provider.js, through the vm harness)
//   Property 9  Pressure never lowers foreground quality (desktop/macos/device-tier.js, loaded in
//               a vm sandbox with a controlled wall clock)
//
// Properties run with fast-check and at least numRuns: 200. No test reads azure.key, prints
// secrets or opens a network connection.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import vm from 'node:vm';
import fc from 'fast-check';
import { stageServer } from './helpers/stage-server.mjs';
import { createFxcmHarness, plain } from './helpers/fxcm-harness.mjs';
import {
  LOWER_HEAL_CHAIN,
  TF_MINUTES,
  aggregateBarsIntoTf,
  fxcmBucketTime,
  hasMissingTradingGap,
  isEquitySymbol,
  settledPrefix,
} from '../fxcm/canonical-bars.mjs';

const NUM_RUNS = 200;
// Property 1 is a pure timestamp function (about 0.6 ms per run), so it runs 5x the minimum to
// hit more DST weekends and session edges.
const BUCKET_RUNS = 5 * NUM_RUNS;
const H = 3_600_000;
const DAY = 86_400_000;
const iso = ms => (Number.isFinite(ms) ? new Date(ms).toISOString() : String(ms));

// --- Property 1: FXCM bucket grid ---

// Legacy reference for D, W and M, FROZEN at the pre-fix version (HEAD b7b90ff). Same copy as in
// fxcm-sync-preserve.test.mjs: `bucketTimeForTf` and STEP_MS verbatim from azure-fxcm/candle-db.mjs,
// the New York session helpers verbatim from desktop/fxcm/canonical-bars.mjs. Do not update it
// when the fix changes those modules.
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

// Independent New York reference for the 2H/4H checks. It reads the UTC offset from Intl
// ('longOffset', for example "GMT-05:00") and uses no canonical-bars helper.
const NY_OFFSET = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'longOffset' });
function nyOffsetMs(ms) {
  const name = NY_OFFSET.formatToParts(new Date(ms)).find(p => p.type === 'timeZoneName')?.value ?? '';
  const m = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name);
  assert.ok(m, `precondition: Intl longOffset for ${iso(ms)} is GMT±hh:mm, got "${name}"`);
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * H + Number(m[3]) * 60_000);
}

// Start (UTC) of the FXCM trading day that contains `ms`: the latest 17:00 New York at or before it.
function refTradingDayStart(ms) {
  const wall = ms + nyOffsetMs(ms); // New York wall clock, coded as UTC
  const d = new Date(wall);
  let startWall = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 17);
  if (wall < startWall) startWall -= DAY;
  // 17:00 New York is 21:00 or 22:00 UTC, more than 14 hours from the 06:00/07:00 UTC DST
  // changes, so the offset 4.5 hours after the wall time is the offset at that instant.
  return startWall - nyOffsetMs(startWall + 4.5 * H);
}

// UTC hours of 2H/4H bucket starts on the New York 17:00 grid (design.md glossary "NY grid").
const EVEN_HOURS = Object.freeze(Array.from({ length: 12 }, (_, i) => 2 * i));
const ODD_HOURS = Object.freeze(EVEN_HOURS.map(h => h + 1));
const NY_GRID_HOURS = Object.freeze({
  '240': Object.freeze({ winter: Object.freeze([22, 2, 6, 10, 14, 18]), summer: Object.freeze([21, 1, 5, 9, 13, 17]) }),
  '120': Object.freeze({ winter: EVEN_HOURS, summer: ODD_HOURS }),
});

// Which hour set applies (winter or summer). A 2H/4H bucket belongs to one FXCM trading day
// (17:00 New York to 17:00 New York), and the whole trading day uses the grid of its 17:00 start:
// winter when the day starts at 22:00 UTC (EST), summer when it starts at 21:00 UTC (EDT). This is
// the glossary's "session grid that starts each trading day at 17:00 America/New_York" and what
// fxcmBucketTime implements (trading-day start plus whole steps). "That date" in Property 1 is
// therefore the trading day containing `ms`, and the bucket must belong to the same trading day.
//
// This rule differs from "the DST state at the bucket time" only on the two weekend trading days
// that contain a US DST change (Sat 17:00 to Sun 17:00 New York, around 02:00 New York on the
// second Sunday of March and the first Sunday of November). Those days are kept in the property:
//   spring: 23 hours, Sat 22:00 to Sun 21:00 UTC on the winter grid; the last 4H bucket (18:00)
//           lasts 3 hours and the last 2H bucket (20:00) lasts 1 hour.
//   fall:   25 hours, Sat 21:00 to Sun 22:00 UTC on the summer grid; the last 4H and 2H bucket
//           (21:00) lasts 1 hour.
// design.md's formula (floor in New York trading time minus the offset) would instead switch to
// the new offset's hours inside those days (for example 09:00 instead of 10:00 UTC for a tick at
// Sun 8 Mar 2026 10:30 UTC). FX symbols do not trade there (weekend closure); only weekend-trading
// crypto CFDs can have bars in those windows.
function nyGridSeason(dayStart) {
  const off = nyOffsetMs(dayStart);
  const season = off === -5 * H ? 'winter' : off === -4 * H ? 'summer' : null;
  assert.ok(season, `precondition: New York offset at ${iso(dayStart)} is EST or EDT`);
  assert.equal(new Date(dayStart).getUTCHours(), season === 'winter' ? 22 : 21, `precondition: ${season} trading day starts at 17:00 New York`);
  return season;
}

// Every native timeframe (TF_MINUTES keys), split by the clause of Property 1 that covers it.
const NATIVE_TFS = Object.freeze(['1', '2', '3', '5', '15', '30', '60', '120', '240', 'D', 'W', 'M']);
const UTC_GRID_TFS = Object.freeze(['1', '2', '3', '5', '15', '30', '60']);
const NY_GRID_TFS = Object.freeze(['120', '240']);
const CALENDAR_TFS = Object.freeze(['D', 'W', 'M']);

function assertBucketGrid(ms) {
  for (const tf of NATIVE_TFS) {
    const b = fxcmBucketTime(ms, tf);
    const where = `tf ${tf}: ${iso(ms)} -> ${iso(b)}`;
    if (CALENDAR_TFS.includes(tf)) {
      assert.equal(iso(b), iso(legacyBucketTimeForTf(ms, tf)), `${where}: equals the legacy calendar bucket`);
      continue;
    }
    const step = TF_MINUTES[tf] * 60_000;
    assert.ok(Number.isSafeInteger(b), `${where}: integer bucket time`);
    assert.ok(b <= ms && ms < b + step, `${where}: b <= ms < b + ${step / 60_000}m`);
    assert.equal(iso(fxcmBucketTime(b, tf)), iso(b), `${where}: the bucket start maps to itself`);
    if (UTC_GRID_TFS.includes(tf)) {
      assert.equal(iso(b), iso(Math.floor(ms / step) * step), `${where}: UTC grid`);
      continue;
    }
    const dayStart = refTradingDayStart(ms);
    const season = nyGridSeason(dayStart);
    assert.equal(b % H, 0, `${where}: starts on a whole UTC hour`);
    assert.equal(iso(refTradingDayStart(b)), iso(dayStart), `${where}: same trading day as the tick`);
    assert.ok(
      NY_GRID_HOURS[tf][season].includes(new Date(b).getUTCHours()),
      `${where}: UTC hour in the ${season} ${tf === '240' ? '4H' : '2H'} set of the trading day starting ${iso(dayStart)}`,
    );
  }
}

const MIN_MS = Date.UTC(2015, 0, 1);
const MAX_MS = Date.UTC(2030, 11, 31, 23, 59, 59, 999);
const clampMs = ms => Math.min(MAX_MS, Math.max(MIN_MS, ms));
const year = fc.integer({ min: 2015, max: 2030 });
const dstWhich = fc.constantFrom('spring', 'fall');

// US DST transitions (rules in force since 2007): second Sunday of March 02:00 EST = 07:00 UTC,
// first Sunday of November 02:00 EDT = 06:00 UTC. Copied from fxcm-sync-preserve.test.mjs.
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
// Within 4 days of a New York DST change (the Friday close, the Sunday open, the first full week).
const nearDst = fc
  .record({ y: year, which: dstWhich, offset: fc.integer({ min: -4 * DAY, max: 4 * DAY }) })
  .map(({ y, which, offset }) => clampMs(nyDstTransitionMs(y, which) + offset));
// Inside the weekend trading day that contains a DST change, plus a few hours either side.
const dstWeekend = fc
  .record({ y: year, which: dstWhich, offset: fc.integer({ min: -12 * H, max: 18 * H }) })
  .map(({ y, which, offset }) => clampMs(nyDstTransitionMs(y, which) + offset));
// Around the New York 17:00 session edge (21:00 UTC summer, 22:00 UTC winter) at month starts and
// ends. Copied from fxcm-sync-preserve.test.mjs.
const nearSessionEdge = fc
  .record({
    y: year,
    mo: fc.integer({ min: 0, max: 11 }),
    d: fc.constantFrom(1, 2, 28, 29, 30, 31),
    h: fc.integer({ min: 19, max: 23 }),
    ms: fc.integer({ min: 0, max: 3_599_999 }),
  })
  .map(({ y, mo, d, h, ms }) => clampMs(Date.UTC(y, mo, d, h) + ms));
// Within a minute of a whole UTC hour, where every 2H/4H bucket and trading day starts.
const nearHourEdge = fc
  .record({
    y: year,
    mo: fc.integer({ min: 0, max: 11 }),
    d: fc.integer({ min: 1, max: 31 }),
    h: fc.integer({ min: 0, max: 23 }),
    offset: fc.oneof(fc.integer({ min: -2, max: 2 }), fc.integer({ min: -60_000, max: 60_000 })),
  })
  .map(({ y, mo, d, h, offset }) => clampMs(Date.UTC(y, mo, d, h) + offset));
const bucketTimestamp = fc.oneof(
  { arbitrary: anyTime, weight: 3 },
  { arbitrary: nearDst, weight: 1 },
  { arbitrary: dstWeekend, weight: 2 },
  { arbitrary: nearSessionEdge, weight: 1 },
  { arbitrary: nearHourEdge, weight: 2 },
);

// --- Property 4: Heal aggregation uses the FXCM grid and full periods ---

// The (target tf, lower tf) pairs healStaleLiveTail aggregates: each target in LOWER_HEAL_CHAIN
// with every lower timeframe of its chain. D, W and M have no heal chain.
const HEAL_PAIRS = Object.freeze(
  Object.entries(LOWER_HEAL_CHAIN).flatMap(([tf, chain]) => chain.map(lowerTf => Object.freeze({ tf, lowerTf }))),
);

// XAUUSD-like prices on a 0.01 grid, 2000 ± 23.
const healPrice = k => Number((2000 + k * 0.01).toFixed(2));
const healK = fc.integer({ min: -2000, max: 2000 });
const healWick = fc.integer({ min: 0, max: 300 });
// Official bars (volume > 0) mixed with tick-built bars (volume 0).
const healVolume = fc.oneof(
  { arbitrary: fc.constant(0), weight: 1 },
  { arbitrary: fc.integer({ min: 1, max: 50_000 }), weight: 2 },
);
// Distance to the previous lower bar, in lower steps: mostly the next bar, sometimes a few missing
// bars, sometimes a session break or weekend closure of 1 to 49 hours.
const lowerGap = lowerMins => fc.oneof(
  { arbitrary: fc.constant(1), weight: 8 },
  { arbitrary: fc.integer({ min: 2, max: 6 }), weight: 2 },
  { arbitrary: fc.integer({ min: 1, max: 49 }).map(h => Math.ceil((h * 60) / lowerMins)), weight: 1 },
);
// One lower-tf window (up to 300 bars, the heal fetch limit) for one heal pair, biased toward 2H
// and 4H. The window starts `offset % ratio` lower steps into the target bucket that contains
// `anchor`: offset 0 starts at the bucket start (the first bucket is kept), any other offset
// starts inside it (the partial first bucket is dropped).
const healCase = fc
  .oneof(...HEAL_PAIRS.map(p => ({ arbitrary: fc.constant(p), weight: NY_GRID_TFS.includes(p.tf) ? 2 : 1 })))
  .chain(({ tf, lowerTf }) =>
    fc.record({
      tf: fc.constant(tf),
      lowerTf: fc.constant(lowerTf),
      anchor: bucketTimestamp,
      offset: fc.oneof({ arbitrary: fc.constant(0), weight: 1 }, { arbitrary: fc.nat(), weight: 2 }),
      bars: fc.array(
        fc.record({ gap: lowerGap(TF_MINUTES[lowerTf]), open: healK, close: healK, up: healWick, down: healWick, volume: healVolume }),
        { minLength: 1, maxLength: 300, size: 'max' },
      ),
    }),
  );

function buildLowerWindow({ tf, lowerTf, anchor, offset, bars }) {
  const lowerStep = TF_MINUTES[lowerTf] * 60_000;
  const ratio = TF_MINUTES[tf] / TF_MINUTES[lowerTf];
  let time = fxcmBucketTime(anchor, tf) + (offset % ratio) * lowerStep;
  return bars.map((r, i) => {
    if (i) time += r.gap * lowerStep;
    return {
      time,
      open: healPrice(r.open),
      high: healPrice(Math.max(r.open, r.close) + r.up),
      low: healPrice(Math.min(r.open, r.close) - r.down),
      close: healPrice(r.close),
      volume: r.volume,
    };
  });
}

// Reference fold, written independently of aggregateBarsIntoTf: group the lower bars by their
// FXCM bucket (fxcmBucketTime, checked by Property 1), drop a bucket that starts before the first
// lower bar, then take first open, max high, min low, last close and summed volume.
function healFoldModel(lower, tf) {
  const groups = new Map();
  for (const b of lower) {
    const key = fxcmBucketTime(b.time, tf);
    if (groups.has(key)) groups.get(key).push(b);
    else groups.set(key, [b]);
  }
  return [...groups]
    .filter(([time]) => time >= lower[0].time)
    .sort((a, b) => a[0] - b[0])
    .map(([time, bs]) => ({
      time,
      open: bs[0].open,
      high: Math.max(...bs.map(b => b.high)),
      low: Math.min(...bs.map(b => b.low)),
      close: bs.at(-1).close,
      volume: bs.reduce((sum, b) => sum + b.volume, 0),
    }));
}

const showBar = b => ({ time: iso(b.time), open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });

function assertHealAggregation(tf, lowerTf, lower) {
  const lowerStep = TF_MINUTES[lowerTf] * 60_000;
  const step = TF_MINUTES[tf] * 60_000;
  lower.forEach((b, i) => {
    const at = `precondition: lower ${lowerTf} bar ${iso(b.time)}`;
    assert.equal(b.time % lowerStep, 0, `${at} sits on the ${lowerTf}m UTC grid`);
    if (i) assert.ok(b.time > lower[i - 1].time, `${at} times strictly increase`);
    assert.ok(b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close), `${at} valid OHLC`);
  });
  const where = `${lowerTf} -> ${tf}, ${lower.length} bars from ${iso(lower[0].time)}`;
  const out = aggregateBarsIntoTf(lower, tf);
  for (const b of out) {
    const at = `${where}: bucket ${iso(b.time)}`;
    assert.equal(iso(fxcmBucketTime(b.time, tf)), iso(b.time), `${at}: time === fxcmBucketTime(time, tf)`);
    assert.ok(b.time >= lower[0].time, `${at}: starts at or after the first lower bar`);
    // The same grid without fxcmBucketTime: UTC multiples of the step, or the New York reference.
    if (!NY_GRID_TFS.includes(tf)) {
      assert.equal(b.time % step, 0, `${at}: on the ${tf}m UTC grid`);
      continue;
    }
    const season = nyGridSeason(refTradingDayStart(b.time));
    assert.equal(b.time % H, 0, `${at}: starts on a whole UTC hour`);
    assert.ok(NY_GRID_HOURS[tf][season].includes(new Date(b.time).getUTCHours()), `${at}: UTC hour in the ${season} ${tf === '240' ? '4H' : '2H'} set`);
  }
  assert.deepEqual(out.map(showBar), healFoldModel(lower, tf).map(showBar), `${where}: buckets and OHLCV equal the fold of the lower bars`);
}

// --- Property 7: Only the settled prefix is stored ---

// FXCM symbols that are not equity CFDs, so volume-0 rows are provisional (forex, metal, oil and
// the weekend-trading crypto CFD).
const FXCM_SYMBOLS = Object.freeze(['XAUUSD', 'EURUSD', 'USOIL', 'BTCUSD']);
// One equity CFD per suffix in the isEquitySymbol pattern, plus lower-case spellings because the
// pattern is case-insensitive. Equity rows are never provisional (Requirement 3.8).
const EQUITY_SYMBOLS = Object.freeze([
  'AAPL.US', 'NVDA.EXT', 'SAP.DE', 'MC.FR', 'BARC.UK', 'BHP.AU',
  '0700.HK', 'ENI.IT', 'SAN.ES', 'ASML.NL', 'NESN.CH', 'SHOP.CA',
  'tsla.us', 'msft.ext',
]);
// The suffix alternation inside isEquitySymbol, read from its source so a new suffix fails the
// precondition until EQUITY_SYMBOLS covers it.
const EQUITY_SUFFIXES = Object.freeze(
  (/\(([A-Z|]+)\)\$/.exec(String(isEquitySymbol))?.[1] ?? '').split('|').filter(Boolean),
);

const OFFICIAL_VOLUME = 1;
// Volume pattern of one live response (the last row is the forming bar):
//   mixed:          each row official or provisional independently, anywhere in the response
//   liveTail:       official rows, then `tail` provisional closed rows, then the forming row
//                   (volume 0); tail 1 is the E7 case, a provisional second-to-last row
//   allOfficial:    every closed row official, the forming row as generated
//   allProvisional: every row volume 0
const SETTLE_SHAPES = Object.freeze(['mixed', 'liveTail', 'allOfficial', 'allProvisional']);
// Distance to the previous row, in steps: mostly the next bar, sometimes a few missing bars.
const settleGap = fc.oneof({ arbitrary: fc.constant(1), weight: 8 }, { arbitrary: fc.integer({ min: 2, max: 6 }), weight: 2 });
const settleCase = fc.record({
  tf: fc.constantFrom(...NATIVE_TFS),
  symbol: fc.oneof(
    { arbitrary: fc.constantFrom(...FXCM_SYMBOLS), weight: 2 },
    { arbitrary: fc.constantFrom(...EQUITY_SYMBOLS), weight: 1 },
  ),
  anchor: bucketTimestamp,
  shape: fc.constantFrom(...SETTLE_SHAPES),
  tail: fc.integer({ min: 0, max: 3 }),
  // Short responses (1 to 8 rows: single row, forming plus one closed row) and full live pages
  // (up to 300 rows, the compact live depth).
  bars: (() => {
    const row = fc.record({ gap: settleGap, open: healK, close: healK, up: healWick, down: healWick, volume: healVolume });
    return fc.oneof(
      fc.array(row, { minLength: 1, maxLength: 8 }),
      fc.array(row, { minLength: 1, maxLength: 300, size: 'max' }),
    );
  })(),
});

// Sorted, unique-time rows on the FXCM grid of `tf`. Each row starts in the bucket that contains
// the previous start plus `gap` steps and half a step. At least 1.5 steps is past the end of the
// previous bucket (D at most 25 h, W 7 d + 1 h, M 31 d + 1 h against steps of 24 h, 7 d and 30 d;
// 2H/4H buckets are never longer than a step), so times strictly increase.
function buildLiveResponse({ tf, anchor, shape, tail, bars }) {
  const step = TF_MINUTES[tf] * 60_000;
  const last = bars.length - 1;
  let time = fxcmBucketTime(anchor, tf);
  return bars.map((r, i) => {
    if (i) time = fxcmBucketTime(time + r.gap * step + step / 2, tf);
    let volume = r.volume;
    if (shape === 'allProvisional') volume = 0;
    else if (shape === 'allOfficial' && i < last) volume = Math.max(OFFICIAL_VOLUME, r.volume);
    else if (shape === 'liveTail') volume = i < last - tail ? Math.max(OFFICIAL_VOLUME, r.volume) : 0;
    return {
      time,
      open: healPrice(r.open),
      high: healPrice(Math.max(r.open, r.close) + r.up),
      low: healPrice(Math.min(r.open, r.close) - r.down),
      close: healPrice(r.close),
      volume,
    };
  });
}

function assertSettledPrefix(rows, tf, symbol, equity) {
  rows.forEach((b, i) => {
    const at = `precondition: ${symbol} ${tf} row ${i} ${iso(b.time)}`;
    assert.equal(iso(fxcmBucketTime(b.time, tf)), iso(b.time), `${at} is on the FXCM grid`);
    if (i) assert.ok(b.time > rows[i - 1].time, `${at} times strictly increase`);
    assert.ok(Number.isInteger(b.volume) && b.volume >= 0, `${at} has an integer volume >= 0`);
  });
  assert.equal(isEquitySymbol(symbol), equity, `precondition: ${symbol} equity classification`);
  // Glossary: provisional means volume 0, and equity CFDs are never provisional (key decision 1).
  // Written from the generator's symbol list, not from isProvisionalBar.
  const provisional = b => !equity && b.volume === 0;
  const before = structuredClone(rows);
  const out = settledPrefix(rows, tf, symbol);
  const vols = rows.map(b => b.volume).join(',');
  const where = `${symbol} ${tf}, ${rows.length} rows from ${iso(rows[0].time)}, volumes [${vols}]`;

  assert.deepEqual(rows, before, `${where}: the input is not mutated`);
  assert.deepEqual(Object.keys(out).sort(), ['end', 'rows'], `${where}: returns { rows, end }`);
  const s = out.rows;
  assert.ok(Array.isArray(s), `${where}: rows is an array`);
  // s is a prefix of rows without the last row. rows is non-empty, so rows[s.length] exists.
  assert.ok(s.length <= rows.length - 1, `${where}: never keeps the last (forming) row, got ${s.length} rows`);
  assert.deepEqual(s, before.slice(0, s.length), `${where}: rows is a prefix of the response`);
  // s contains no provisional row.
  const firstBad = s.findIndex(provisional);
  assert.equal(firstBad, -1, `${where}: no provisional row in the settled prefix (row ${firstBad})`);
  // end < rows[s.length].time.
  const next = rows[s.length];
  assert.ok(Number.isFinite(out.end), `${where}: end is finite, got ${out.end}`);
  assert.ok(out.end < next.time, `${where}: end ${iso(out.end)} is before the first row left out (${iso(next.time)})`);
  // Maximality, from the glossary ("Settled prefix ... ends before the first provisional row and
  // before the forming row"): the first row left out is provisional or is the forming row, so an
  // implementation that always returns [] fails.
  assert.ok(
    s.length === rows.length - 1 || provisional(next),
    `${where}: maximal: row ${s.length} (${iso(next.time)}, volume ${next.volume}) is left out but is official and not the forming row`,
  );
  // Equity CFDs keep today's behavior: rows.slice(0, -1), end = rows.at(-1).time - 1 (design.md
  // Fix Implementation 1).
  if (equity) {
    assert.deepEqual(s, before.slice(0, -1), `${where}: equity keeps rows.slice(0, -1)`);
    assert.equal(out.end, rows.at(-1).time - 1, `${where}: equity end = rows.at(-1).time - 1`);
  }
}

// --- Property 2: Server forming bars stay on grid and monotonic ---

// Timeframes candle-db.onTick keeps a forming bar for (LIVE_TFS in azure-fxcm/candle-db.mjs; the
// server builds 2m and 3m from 1m and never ticks them). A precondition test reads LIVE_TFS from
// the source, so a new timeframe fails until this list covers it.
const FORMING_TFS = Object.freeze(['1', '5', '15', '30', '60', '120', '240', 'D', 'W', 'M']);
// Price grid per symbol (base + k * tick): forex, metal, oil, the weekend-trading crypto CFD, and
// one equity CFD. onTick treats every symbol the same; getBars never re-anchors equity rows.
const FORMING_SYMBOLS = Object.freeze({
  XAUUSD: Object.freeze({ base: 2000, tick: 0.01, digits: 2 }),
  EURUSD: Object.freeze({ base: 1.1, tick: 0.00001, digits: 5 }),
  USOIL: Object.freeze({ base: 70, tick: 0.001, digits: 3 }),
  BTCUSD: Object.freeze({ base: 46000, tick: 0.1, digits: 1 }),
  'AAPL.US': Object.freeze({ base: 150, tick: 0.01, digits: 2 }),
});
const formingPrice = (symbol, k) => {
  const { base, tick, digits } = FORMING_SYMBOLS[symbol];
  return Number((base + k * tick).toFixed(digits));
};
// node:sqlite rows have a null prototype; compare plain objects.
const plainBar = b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });

// Distance to the previous tick in ms: several ticks per bucket, the next bucket, a jump around the
// two-step contiguity limit of onTick, or a session break or weekend closure of 1 to 49 hours.
const tickGap = step => fc.oneof(
  { arbitrary: fc.integer({ min: 1, max: Math.ceil(step / 20) }), weight: 6 },
  { arbitrary: fc.integer({ min: 1, max: step }), weight: 3 },
  { arbitrary: fc.integer({ min: step, max: 3 * step }), weight: 1 },
  { arbitrary: fc.integer({ min: 1, max: 49 }).map(h => h * H), weight: 1 },
);

// One hydrated series and an increasing tick stream on one timeframe, biased toward 2H and 4H.
// The official history (1 to 12 rows, volume > 0, on the FXCM grid, sometimes with missing bars)
// ends at the bucket that contains `anchor`, so the ticks run through DST weekends and New York
// 17:00 session edges. The first tick lands up to half a step before the tail bucket (onTick
// ignores it) or up to two steps after the tail start.
const formingCase = fc
  .oneof(...FORMING_TFS.map(tf => ({ arbitrary: fc.constant(tf), weight: NY_GRID_TFS.includes(tf) ? 3 : 1 })))
  .chain(tf => {
    const step = TF_MINUTES[tf] * 60_000;
    return fc.record({
      tf: fc.constant(tf),
      symbol: fc.constantFrom(...Object.keys(FORMING_SYMBOLS)),
      anchor: bucketTimestamp,
      history: fc.array(
        fc.record({ gap: settleGap, open: healK, close: healK, up: healWick, down: healWick, volume: fc.integer({ min: 1, max: 50_000 }) }),
        { minLength: 1, maxLength: 12 },
      ),
      start: fc.integer({ min: -Math.floor(step / 2), max: 2 * step }),
      ticks: fc.array(fc.record({ gap: tickGap(step), k: healK }), { minLength: 1, maxLength: 60 }),
    });
  });

// Official rows built backward from the anchor bucket. Each earlier row starts in the bucket that
// contains the later start minus `gap` steps; FXCM buckets are never longer than a step plus one
// hour (D 25 h, W 7 d + 1 h, M 31 d + 1 h against 24 h, 7 d and 30 d), so times strictly decrease.
function buildHydratedSeries({ tf, symbol, anchor, history }) {
  const step = TF_MINUTES[tf] * 60_000;
  const times = [fxcmBucketTime(anchor, tf)];
  for (let i = history.length - 1; i > 0; i--) times.unshift(fxcmBucketTime(times[0] - history[i].gap * step, tf));
  const price = k => formingPrice(symbol, k);
  return history.map((r, i) => ({
    time: times[i],
    open: price(r.open),
    high: price(Math.max(r.open, r.close) + r.up),
    low: price(Math.min(r.open, r.close) - r.down),
    close: price(r.close),
    volume: r.volume,
  }));
}

function buildTicks({ symbol, start, ticks }, tailTime) {
  let time = tailTime + start;
  return ticks.map((r, i) => {
    if (i) time += r.gap;
    return { time, bid: formingPrice(symbol, r.k) };
  });
}

// Calendar month (year * 12 + month) of an M bucket. M buckets start at 17:00 New York on the last
// day of the previous month, so two days later is inside the month. Written without canonical-bars.
const monthOfMBucket = ms => {
  const d = new Date(ms + 2 * DAY);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
};

// Whether onTick applies a tick whose FXCM bucket is `bucket` while the forming bar starts at
// `formingTime`: the same bucket updates it; a later bucket rolls a new bar only when it directly
// follows (design.md glossary "Contiguous": intraday within two steps, D and W always, M on the
// next month). Anything else leaves the series unchanged.
function tickApplies(formingTime, bucket, tf) {
  if (bucket === formingTime) return true;
  if (bucket < formingTime) return false;
  if (tf === 'D' || tf === 'W') return true;
  if (tf === 'M') return monthOfMBucket(bucket) === monthOfMBucket(formingTime) + 1;
  return bucket - formingTime <= 2 * TF_MINUTES[tf] * 60_000;
}

// Hydrates the series, then feeds the ticks one by one on the mocked clock, so candle-db's 1.5 s
// flush timer writes forming bars to SQLite as it does in production, and reads getBars (the
// served rows, re-anchored) before and after each tick. Ticks often roll a bucket less than 1.5 s
// after its last tick, while a flush is pending, so the closed-bar check covers the rollover write.
function runFormingCase(staged, timers, c) {
  const { tf, symbol } = c;
  const hydrated = buildHydratedSeries(c);
  const ticks = buildTicks(c, hydrated.at(-1).time);
  const hydratedTimes = hydrated.map(b => b.time);
  // Bar times getBars may return: the hydrated rows and every bucket a tick rolled into.
  const allowed = new Set(hydratedTimes);
  // Bar times already checked against the grid (each check formats dates in New York time).
  const gridChecked = new Set();
  const assertOnGrid = (b, where) => {
    if (gridChecked.has(b.time)) return;
    const at = `${where}: bar ${iso(b.time)}`;
    assert.equal(iso(fxcmBucketTime(b.time, tf)), iso(b.time), `${at} time === fxcmBucketTime(time, tf)`);
    // The 2H/4H grid without fxcmBucketTime (E1 class: no 16:00 UTC winter 4H bar).
    if (NY_GRID_TFS.includes(tf)) {
      const season = nyGridSeason(refTradingDayStart(b.time));
      assert.equal(b.time % H, 0, `${at} starts on a whole UTC hour`);
      assert.ok(NY_GRID_HOURS[tf][season].includes(new Date(b.time).getUTCHours()), `${at} UTC hour in the ${season} ${tf === '240' ? '4H' : '2H'} set`);
    }
    gridChecked.add(b.time);
  };

  timers.setTime(ticks[0].time - 1);
  const db = staged.openDb();
  try {
    db.putBars(symbol, tf, hydrated);
    const read = () => db.getBars(symbol, tf, 0, 300).map(plainBar);
    assert.deepEqual(read(), hydrated, `precondition: ${symbol} ${tf} hydrated with ${hydrated.length} official rows`);

    let formingTime = hydrated.at(-1).time;
    let seen = hydrated.at(-1); // served state of the forming bar after the last applied tick
    let formingBid; // last bid applied to the forming bucket, undefined before its first tick
    // Closed (rolled) buckets that received ticks -> the last bid applied to them. No snapshot
    // arrives after hydration, so the stored close of each is that bid, also for the official
    // hydrated tail (its forming bar carries the ticks, as the flush stores it).
    const closedClose = new Map();
    const assertClosedStored = (served, where) => {
      const byTime = new Map(served.map(b => [b.time, b]));
      for (const [t, close] of closedClose) {
        assert.equal(byTime.get(t)?.close, close, `${where}: closed bar ${iso(t)} is stored with the last bid of its period`);
      }
    };
    for (const { time, bid } of ticks) {
      timers.tick(time - Date.now()); // runs the flush timer when it is due
      const prior = read();
      db.onTick(symbol, time, bid);
      const served = read();
      const bucket = fxcmBucketTime(time, tf);
      const applies = tickApplies(formingTime, bucket, tf);
      if (applies) allowed.add(bucket);
      if (applies && bucket !== formingTime && formingBid !== undefined) closedClose.set(formingTime, formingBid);
      const where = `${symbol} ${tf} tick ${iso(time)} bid ${bid}, forming ${iso(formingTime)}`;
      assertClosedStored(served, where);

      const servedTimes = new Set(served.map(b => b.time));
      served.forEach((b, i) => {
        assertOnGrid(b, where);
        if (i) assert.ok(b.time > served[i - 1].time, `${where}: bar times strictly increase at ${iso(b.time)}`);
        assert.ok(allowed.has(b.time), `${where}: bar ${iso(b.time)} is neither hydrated nor a bucket a tick rolled into`);
      });
      for (const t of hydratedTimes) assert.ok(servedTimes.has(t), `${where}: hydrated bar ${iso(t)} is still served`);

      if (!applies) {
        assert.deepEqual(served, prior, `${where}: a tick before the forming bucket or after a gap changes nothing`);
        continue;
      }
      const cur = served.at(-1);
      assert.equal(iso(cur.time), iso(bucket), `${where}: the bar containing the tick is the last bar`);
      assert.equal(cur.close, bid, `${where}: close equals the last bid`);
      assert.ok(cur.low <= Math.min(cur.open, cur.close) && cur.high >= Math.max(cur.open, cur.close), `${where}: valid OHLC ${JSON.stringify(cur)}`);
      if (bucket === formingTime) {
        assert.ok(cur.high >= seen.high, `${where}: high never decreases (${seen.high} -> ${cur.high})`);
        assert.ok(cur.low <= seen.low, `${where}: low never increases (${seen.low} -> ${cur.low})`);
        assert.ok(cur.volume >= seen.volume, `${where}: volume never decreases (${seen.volume} -> ${cur.volume})`);
      } else {
        assert.equal(cur.volume, 0, `${where}: a bar created from ticks is provisional (volume 0)`);
      }
      formingTime = bucket;
      formingBid = bid;
      seen = cur;
    }
    // The pending flush writes only the forming bar; closed bars keep their stored close.
    timers.tick(2_000);
    assertClosedStored(read(), `${symbol} ${tf} after the last flush`);
  } finally {
    db.close();
  }
}

// --- Property 3: Provisional rows are re-anchored, official rows are untouched ---

// What Property 3 checks, from design.md and bugfix.md:
//   Property 3   same length and times; official rows and equity rows deep-equal to the input;
//                a non-equity provisional row contiguous with its predecessor has
//                open === prev.close, low <= open <= high and low <= close <= high, where prev is
//                the already re-anchored predecessor (the output row, out[i - 1]).
//   C2 / 2.2     the server widens high and low to include that open:
//                high = max(high, open), low = min(low, open), close unchanged. Property 3 alone
//                would also accept the client's stale-extreme fallback (reconcileLiveBar drops a
//                high or low that only the old open set); Requirement 2.2 asks the server to widen.
//   Bug Conditions "change the result for every input that satisfies a condition and nothing
//                else": the first row and provisional rows after a gap (not contiguous) are
//                returned unchanged.
//   task 6.1     unchanged official, equity, first and after-gap rows are the same objects; the
//                result is a new array; the input is not mutated.
// Re-anchoring never changes a close or a time, so out[i - 1].close equals the input
// predecessor's close; the property asserts that too, so both readings of "prev" agree.
// Generated rows have valid OHLC; design.md does not define the result for malformed rows.

// Glossary "Contiguous", written without canonical-bars: intraday within two steps, D and W
// always, M on the next calendar month (monthOfMBucket, Property 2 helpers).
function contiguousModel(prev, next, tf) {
  if (!(next.time > prev.time)) return false;
  if (tf === 'D' || tf === 'W') return true;
  if (tf === 'M') return monthOfMBucket(next.time) === monthOfMBucket(prev.time) + 1;
  return next.time - prev.time <= 2 * TF_MINUTES[tf] * 60_000;
}

// Volume pattern of one read:
//   mixed:          each row official or provisional independently, anywhere (also the first row)
//   runs:           an official row, then a chain of 2 to 4 provisional rows, repeated
//   allProvisional: every row volume 0
//   allOfficial:    every row volume > 0
const REANCHOR_SHAPES = Object.freeze(['mixed', 'runs', 'allProvisional', 'allOfficial']);
const weightedBool = (yes, no) => fc.oneof({ arbitrary: fc.constant(true), weight: yes }, { arbitrary: fc.constant(false), weight: no });
// Rows on one native timeframe (2H/4H weighted up), FXCM symbols and every equity suffix. Gaps
// come from lowerGap (Property 4): mostly the next bar, sometimes 2 to 6 steps (3 or more is not
// contiguous intraday, 2 or more skips a month on M), sometimes a session break or weekend.
// `atPrevClose` makes a provisional row that already opens at the previous close.
const reanchorCase = fc
  .oneof(...NATIVE_TFS.map(tf => ({ arbitrary: fc.constant(tf), weight: NY_GRID_TFS.includes(tf) ? 3 : 1 })))
  .chain(tf => {
    const row = fc.record({
      gap: lowerGap(TF_MINUTES[tf]),
      prov: weightedBool(2, 3),
      run: fc.integer({ min: 2, max: 4 }),
      atPrevClose: weightedBool(1, 3),
      open: healK,
      close: healK,
      up: healWick,
      down: healWick,
      volume: fc.integer({ min: 1, max: 50_000 }),
    });
    return fc.record({
      tf: fc.constant(tf),
      symbol: fc.oneof(
        { arbitrary: fc.constantFrom(...FXCM_SYMBOLS), weight: 3 },
        { arbitrary: fc.constantFrom(...EQUITY_SYMBOLS), weight: 1 },
      ),
      anchor: bucketTimestamp,
      shape: fc.constantFrom(...REANCHOR_SHAPES),
      bars: fc.oneof(
        fc.array(row, { minLength: 1, maxLength: 8 }),
        fc.array(row, { minLength: 1, maxLength: 300, size: 'max' }),
      ),
    });
  });

// Sorted, unique-time rows on the FXCM grid of `tf`, with the time progression of
// buildLiveResponse (Property 7): each row starts in the bucket that contains the previous start
// plus `gap` steps and half a step.
function buildReadRows({ tf, shape, anchor, bars }) {
  const step = TF_MINUTES[tf] * 60_000;
  const prov = [];
  let left = 0;
  for (const r of bars) {
    if (shape === 'mixed') prov.push(r.prov);
    else if (shape === 'allProvisional') prov.push(true);
    else if (shape === 'allOfficial') prov.push(false);
    else if (left > 0) { prov.push(true); left--; }
    else { prov.push(false); left = r.run; }
  }
  let time = fxcmBucketTime(anchor, tf);
  let prevCloseK = 0;
  return bars.map((r, i) => {
    if (i) time = fxcmBucketTime(time + r.gap * step + step / 2, tf);
    const openK = i && prov[i] && r.atPrevClose ? prevCloseK : r.open;
    prevCloseK = r.close;
    return {
      time,
      open: healPrice(openK),
      high: healPrice(Math.max(openK, r.close) + r.up),
      low: healPrice(Math.min(openK, r.close) - r.down),
      close: healPrice(r.close),
      volume: prov[i] ? 0 : r.volume,
    };
  });
}

// Counters of the clauses a run exercised, checked after fc.assert so the property is not vacuous.
const newReanchorCoverage = () => ({
  official: 0, equityZero: 0, firstRow: 0, afterGap: 0, reanchored: 0, widened: 0, alreadyAnchored: 0, chainLens: new Set(),
});

function assertReanchor(reanchor, rows, tf, symbol, equity, seen) {
  rows.forEach((b, i) => {
    const at = `precondition: ${symbol} ${tf} row ${i} ${iso(b.time)}`;
    assert.equal(iso(fxcmBucketTime(b.time, tf)), iso(b.time), `${at} is on the FXCM grid`);
    if (i) assert.ok(b.time > rows[i - 1].time, `${at} times strictly increase`);
    assert.ok(b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close), `${at} valid OHLC`);
    assert.ok(Number.isInteger(b.volume) && b.volume >= 0, `${at} has an integer volume >= 0`);
  });
  assert.equal(isEquitySymbol(symbol), equity, `precondition: ${symbol} equity classification`);
  // Glossary: provisional means volume 0; equity CFDs are never provisional (key decision 1).
  const provisional = b => !equity && b.volume === 0;
  const before = structuredClone(rows);
  const out = reanchor(rows, tf, symbol);
  const vols = rows.map(b => b.volume).join(',');
  const where = `${symbol} ${tf}, ${rows.length} rows from ${iso(rows[0].time)}, volumes [${vols}]`;

  assert.deepEqual(rows, before, `${where}: the input is not mutated`);
  assert.ok(Array.isArray(out), `${where}: returns an array`);
  assert.notEqual(out, rows, `${where}: returns a new array`);
  assert.equal(out.length, rows.length, `${where}: same length`);
  assert.deepEqual(out.map(b => iso(b?.time)), before.map(b => iso(b.time)), `${where}: same times`);

  let chain = 0; // contiguous provisional rows in a row, ending at row i
  out.forEach((r, i) => {
    const b = before[i];
    const at = `${where}: row ${i} ${iso(b.time)} (volume ${b.volume})`;
    if (!provisional(b)) {
      assert.equal(r, rows[i], `${at}: ${equity ? 'equity' : 'official'} row is the same object`);
      assert.deepEqual(r, b, `${at}: ${equity ? 'equity' : 'official'} row deep-equals the input`);
      if (equity && b.volume === 0) seen.equityZero++;
      else seen.official++;
      chain = 0;
      return;
    }
    if (i === 0 || !contiguousModel(before[i - 1], b, tf)) {
      const which = i === 0 ? 'the first row' : `a provisional row after a gap from ${iso(before[i - 1].time)}`;
      assert.equal(r, rows[i], `${at}: ${which} is the same object`);
      assert.deepEqual(r, b, `${at}: ${which} is unchanged`);
      seen[i === 0 ? 'firstRow' : 'afterGap']++;
      chain = 0;
      return;
    }
    const prev = out[i - 1];
    assert.equal(prev.close, before[i - 1].close, `${at}: the re-anchored predecessor keeps the input close`);
    assert.equal(r.open, prev.close, `${at}: open ${r.open} === prev.close ${prev.close}`);
    assert.ok(r.low <= r.open && r.open <= r.high, `${at}: low <= open <= high (${r.low}, ${r.open}, ${r.high})`);
    assert.ok(r.low <= r.close && r.close <= r.high, `${at}: low <= close <= high (${r.low}, ${r.close}, ${r.high})`);
    assert.deepEqual(
      r,
      { ...b, open: prev.close, high: Math.max(b.high, prev.close), low: Math.min(b.low, prev.close) },
      `${at}: Requirement 2.2: open = prev close, high and low widened to include it, close, time and volume unchanged`,
    );
    if (b.open === prev.close) seen.alreadyAnchored++;
    else seen.reanchored++;
    if (r.high !== b.high || r.low !== b.low) seen.widened++;
    chain++;
    if (chain >= 2) seen.chainLens.add(Math.min(chain, 4));
  });
}

// --- Property 5: Live open selection ---

// The helpers run inside the provider (desktop/macos/fxcm-provider.js, window.__ncFxcmPure) in the
// vm harness, loaded once per describe block. Results come from the vm realm, so they are copied
// with plain() before deep comparisons.
const LIVE_NOW = Date.UTC(2026, 11, 22, 18, 20, 30);
// Reference price ranges and decimals, from sub-dollar forex to a 200000 crypto CFD. Prices are
// built in integer ticks of 10^-digits and converted once, so every price has at most `digits`
// decimals and Math.max / Math.min in the test compare the same doubles the helpers see.
const LIVE_INSTRUMENTS = Object.freeze([
  Object.freeze({ symbol: 'AUDUSD', lo: 0.6, hi: 0.75, digits: 5 }),
  Object.freeze({ symbol: 'EURUSD', lo: 0.95, hi: 1.25, digits: 5 }),
  Object.freeze({ symbol: 'USOIL', lo: 55, hi: 95, digits: 3 }),
  Object.freeze({ symbol: 'USDJPY', lo: 140, hi: 160, digits: 3 }),
  Object.freeze({ symbol: 'XAUUSD', lo: 1800, hi: 4500, digits: 2 }),
  Object.freeze({ symbol: 'NAS100', lo: 15000, hi: 25000, digits: 2 }),
  Object.freeze({ symbol: 'BTCUSD', lo: 20000, hi: 200000, digits: 2 }),
]);
const livePx = (inst, ticks) => Number((ticks / 10 ** inst.digits).toFixed(inst.digits));
// Reference price of one case in ticks; `level` 0..1e6 spans the instrument range.
function liveRefTicks(inst, level) {
  const lo = Math.round(inst.lo * 10 ** inst.digits);
  const hi = Math.round(inst.hi * 10 ** inst.digits);
  return lo + Math.round(((hi - lo) * level) / 1e6);
}
const moveTicks = (ticks, ppm) => ticks + Math.round((ticks * ppm) / 1e6);
const signedInt = (min, max) => fc.tuple(fc.boolean(), fc.integer({ min, max })).map(([neg, v]) => (neg ? -v : v));
// Signed move in parts per million of a price: none, a few ticks, under the removed 0.5% "small
// noise" open rule, 0.5% to 5%, and 5% to 40% (past the removed 30% open rule).
const liveMovePpm = fc.oneof(
  { arbitrary: fc.constant(0), weight: 3 },
  { arbitrary: signedInt(1, 60), weight: 3 },
  { arbitrary: signedInt(61, 4_999), weight: 4 },
  { arbitrary: signedInt(5_000, 50_000), weight: 2 },
  { arbitrary: signedInt(50_001, 400_000), weight: 2 },
);
// Wick past the body in ppm: none (the body sets the extreme, for example a high that only the
// open set) or up to 0.3%.
const liveWickPpm = fc.oneof({ arbitrary: fc.constant(0), weight: 2 }, { arbitrary: fc.integer({ min: 1, max: 3_000 }), weight: 3 });
const liveBarSpec = fc.record({ open: liveMovePpm, close: liveMovePpm, up: liveWickPpm, down: liveWickPpm });
const liveVolume = fc.integer({ min: 1, max: 50_000 });
const liveTf = fc.constantFrom(...NATIVE_TFS);
const liveInstrument = fc.constantFrom(...LIVE_INSTRUMENTS);
const liveLevel = fc.integer({ min: 0, max: 1_000_000 });
// Buckets between the previous bar and the new bar: mostly the next bucket, sometimes one missing
// bar (2, still contiguous intraday) or 3 to 6 (not contiguous intraday; D, W and M always connect).
const liveGap = fc.oneof(
  { arbitrary: fc.constant(1), weight: 4 },
  { arbitrary: fc.constant(2), weight: 2 },
  { arbitrary: fc.integer({ min: 3, max: 6 }), weight: 4 },
);
// Values that are not a finite number.
const NON_FINITE = Object.freeze([NaN, Infinity, -Infinity, null, undefined]);

// The step the provider passes to chooseLiveOpen / reconcileLiveBar: the bar step in ms, Infinity
// for D, W and M (reconcile() in fxcm-provider.js).
const liveStep = tf => (CALENDAR_TFS.includes(tf) ? Infinity : TF_MINUTES[tf] * 60_000);
// The bucket `k` buckets before `time` on the FXCM grid of `tf`.
function bucketsBack(time, tf, k) {
  let t = time;
  for (let i = 0; i < k; i++) t = fxcmBucketTime(t - 1, tf);
  return t;
}
// Bar with valid OHLC around the reference price `ref` (ticks); `openTicks` overrides the open.
function liveBar(inst, ref, spec, time, volume, openTicks = moveTicks(ref, spec.open)) {
  const c = moveTicks(ref, spec.close);
  const hi = Math.max(openTicks, c) + Math.round((ref * spec.up) / 1e6);
  const lo = Math.min(openTicks, c) - Math.round((ref * spec.down) / 1e6);
  return { time, open: livePx(inst, openTicks), high: livePx(inst, hi), low: livePx(inst, lo), close: livePx(inst, c), volume };
}
const showLive = b => (b && typeof b === 'object' ? JSON.stringify({ ...b, time: iso(b.time) }) : String(b));

// startLiveBar(prev, bid, time): a previous bar with a finite close (official or provisional,
// sometimes carrying a display flag the new bar must not inherit), a bid above, below or equal to
// prev.close, and a new bucket time on the FXCM grid.
const startCase = fc.record({
  tf: liveTf,
  anchor: bucketTimestamp,
  inst: liveInstrument,
  level: liveLevel,
  gap: liveGap,
  prev: liveBarSpec,
  prevOfficial: fc.boolean(),
  prevVolume: liveVolume,
  prevFlag: fc.constantFrom(null, 'partial', 'unsettled'),
  bid: liveMovePpm, // relative to prev.close
});
function buildStartCase(c) {
  const time = fxcmBucketTime(c.anchor, c.tf);
  const ref = liveRefTicks(c.inst, c.level);
  const prev = liveBar(c.inst, ref, c.prev, bucketsBack(time, c.tf, c.gap), c.prevOfficial ? c.prevVolume : 0);
  if (c.prevFlag) prev[c.prevFlag] = true;
  const bid = livePx(c.inst, moveTicks(moveTicks(ref, c.prev.close), c.bid));
  return { tf: c.tf, inst: c.inst, time, prev, bid };
}
// No usable previous close: no previous bar, or one whose close is absent or not a finite number.
const noPrevCloseCase = fc.record({
  tf: liveTf,
  anchor: bucketTimestamp,
  inst: liveInstrument,
  level: liveLevel,
  bid: liveMovePpm,
  prev: fc.oneof(
    { arbitrary: fc.constantFrom(null, undefined), weight: 1 },
    { arbitrary: fc.record({ bar: liveBarSpec, close: fc.constantFrom('absent', ...NON_FINITE) }), weight: 3 },
  ),
});
function buildNoPrevCloseCase(c) {
  const time = fxcmBucketTime(c.anchor, c.tf);
  const ref = liveRefTicks(c.inst, c.level);
  let prev = c.prev;
  if (prev) {
    prev = liveBar(c.inst, ref, c.prev.bar, bucketsBack(time, c.tf, 1), 0);
    if (c.prev.close === 'absent') delete prev.close;
    else prev.close = c.prev.close;
  }
  return { tf: c.tf, time, prev, bid: livePx(c.inst, moveTicks(ref, c.bid)) };
}
// A bid, a time or both not a finite number; the previous bar valid or missing.
const nonFiniteStartCase = fc.record({
  tf: liveTf,
  anchor: bucketTimestamp,
  inst: liveInstrument,
  level: liveLevel,
  prev: fc.option(liveBarSpec, { nil: null }),
  bid: liveMovePpm,
  which: fc.constantFrom('bid', 'time', 'both'),
  badBid: fc.constantFrom(...NON_FINITE),
  badTime: fc.constantFrom(...NON_FINITE),
});

// chooseLiveOpen / reconcileLiveBar(cur, latest, closedPrev, step, opts): the forming bar `cur`,
// the server bar `latest` for the same time (official or provisional), and the closed bar before
// it (official, provisional, missing; next bucket, one missing bar or further back).
//   cur.openAt: own  -> the shown open is its own value (for example a bid-opened bar, E4/E6)
//               prevClose -> already at the previous close; serverOpen -> equal to the server open
//   equity:     {equity:true}; non-equity calls pass no options, {} or {equity:false}
const anyReconcileCase = fc.record({
  tf: liveTf,
  anchor: bucketTimestamp,
  inst: liveInstrument,
  level: liveLevel,
  equity: weightedBool(1, 4),
  plainOpts: fc.constantFrom('omitted', 'empty', 'false'),
  closedPrev: fc.oneof(
    { arbitrary: fc.record({ gap: liveGap, bar: liveBarSpec, official: weightedBool(3, 2), volume: liveVolume }), weight: 5 },
    { arbitrary: fc.constantFrom(null, undefined), weight: 1 },
  ),
  cur: fc.record({
    bar: liveBarSpec,
    openAt: fc.oneof({ arbitrary: fc.constant('own'), weight: 3 }, { arbitrary: fc.constantFrom('prevClose', 'serverOpen'), weight: 2 }),
    volume: fc.oneof({ arbitrary: fc.constant(0), weight: 3 }, { arbitrary: liveVolume, weight: 1 }),
  }),
  latest: fc.record({ bar: liveBarSpec, official: weightedBool(2, 3), volume: liveVolume }),
});
// Within 0.2% of the reference price, so two such opens are under 0.5% apart.
const nearMovePpm = signedInt(1, 2_000);
// Any case, plus focused shapes for the clauses the open draw reaches least often. Each focused
// shape is a non-equity case with a provisional server bar.
const provisionalServer = c => ({ ...c, equity: false, latest: { ...c.latest, official: false } });
const reconcileCase = fc.oneof(
  { arbitrary: anyReconcileCase, weight: 5 },
  // E6 shape: the server open is within 0.5% of the shown open, after an official previous bar in
  // the next bucket (the removed 0.5% rule kept the shown open here).
  {
    arbitrary: fc
      .tuple(anyReconcileCase, liveBarSpec, liveVolume, nearMovePpm, nearMovePpm)
      .map(([c, prevBar, prevVolume, curOpen, serverOpen]) => {
        const p = provisionalServer(c);
        return {
          ...p,
          closedPrev: { gap: 1, bar: prevBar, official: true, volume: prevVolume },
          cur: { ...p.cur, openAt: 'own', bar: { ...p.cur.bar, open: curOpen } },
          latest: { ...p.latest, bar: { ...p.latest.bar, open: serverOpen } },
        };
      }),
    weight: 1,
  },
  // An official intraday previous bar 3 to 6 buckets back: not contiguous, so the shown open stays.
  {
    arbitrary: fc
      .tuple(anyReconcileCase, fc.constantFrom(...UTC_GRID_TFS, ...NY_GRID_TFS), fc.integer({ min: 3, max: 6 }), liveBarSpec, liveVolume)
      .map(([c, tf, gap, bar, volume]) => ({ ...provisionalServer(c), tf, closedPrev: { gap, bar, official: true, volume } })),
    weight: 1,
  },
  // No previous bar: the shown open stays.
  {
    arbitrary: fc
      .tuple(anyReconcileCase, fc.constantFrom(null, undefined))
      .map(([c, closedPrev]) => ({ ...provisionalServer(c), closedPrev })),
    weight: 1,
  },
);
function buildReconcileCase(c) {
  const time = fxcmBucketTime(c.anchor, c.tf);
  const ref = liveRefTicks(c.inst, c.level);
  const p = c.closedPrev;
  const closedPrev = p ? liveBar(c.inst, ref, p.bar, bucketsBack(time, c.tf, p.gap), p.official ? p.volume : 0) : p;
  const latest = liveBar(c.inst, ref, c.latest.bar, time, c.latest.official ? c.latest.volume : 0);
  let openTicks = moveTicks(ref, c.cur.bar.open);
  if (c.cur.openAt === 'prevClose' && p) openTicks = moveTicks(ref, p.bar.close);
  if (c.cur.openAt === 'serverOpen') openTicks = moveTicks(ref, c.latest.bar.open);
  const cur = liveBar(c.inst, ref, c.cur.bar, time, c.cur.volume, openTicks);
  const opts = c.equity ? { equity: true } : { omitted: undefined, empty: {}, false: { equity: false } }[c.plainOpts];
  return { tf: c.tf, inst: c.inst, step: liveStep(c.tf), cur, latest, closedPrev, equity: c.equity, opts };
}

// Glossary: official means volume > 0; equity CFDs are never provisional (key decision 1).
const liveOfficial = (b, equity) => Boolean(b) && (equity || b.volume > 0);
// Glossary "Contiguous" for the closed bar before the forming bar: intraday at most two steps
// apart; D, W and M always connect (the provider passes step Infinity).
const liveContiguous = (prev, next, step) => prev.time < next.time && (step === Infinity || next.time - prev.time <= 2 * step);
// Property 5: the server open when the server bar is official, else the official previous close
// when it is contiguous with cur, else cur.open.
function liveOpenModel({ cur, latest, closedPrev, step, equity }) {
  if (liveOfficial(latest, equity)) return { open: latest.open, from: 'official server open' };
  if (liveOfficial(closedPrev, equity) && liveContiguous(closedPrev, cur, step)) {
    return { open: closedPrev.close, from: 'contiguous official previous close' };
  }
  return { open: cur.open, from: 'shown open' };
}

const newLiveCoverage = () => ({
  'open from an official server bar': 0,
  'open from the contiguous official previous close': 0,
  'shown open kept, provisional previous bar': 0,
  'shown open kept, official previous bar not contiguous': 0,
  'shown open kept, no previous bar': 0,
  'open moved': 0,
  'open moved, old high equal to the old open': 0,
  'open moved, old low equal to the old open': 0,
  'provisional server open within 0.5% of the shown open, open moved (E6)': 0,
  'equity option': 0,
  'calendar step (D/W/M)': 0,
  'client volume larger': 0,
  'server volume larger': 0,
});

function assertLiveReconcile(pure, k, seen) {
  const { cur, latest, closedPrev, step, opts } = k;
  // Expectations come from copies taken before the calls.
  const before = structuredClone({ cur, latest, closedPrev });
  const want = liveOpenModel({ ...before, step, equity: k.equity });
  const where = `${k.inst.symbol} ${k.tf}${k.equity ? ' (equity)' : ''}: cur ${showLive(before.cur)}, ` +
    `latest ${showLive(before.latest)}, closedPrev ${showLive(before.closedPrev)}`;

  const open = pure.chooseLiveOpen(cur, latest, closedPrev, step, opts);
  assert.equal(open, want.open, `${where}: chooseLiveOpen returns the ${want.from} ${want.open}`);

  const r = plain(pure.reconcileLiveBar(cur, latest, closedPrev, step, opts));
  assert.equal(r?.time, before.cur.time, `${where}: reconcileLiveBar keeps the bar time`);
  assert.equal(r.open, want.open, `${where}: reconcileLiveBar open is the ${want.from} ${want.open}`);
  assert.equal(r.close, before.cur.close, `${where}: the client close is kept`);
  const highFloor = Math.max(r.open, r.close, before.latest.high);
  const lowCeil = Math.min(r.open, r.close, before.latest.low);
  assert.ok(r.high >= highFloor, `${where}: high ${r.high} >= max(open, close, server high) ${highFloor}`);
  assert.ok(r.low <= lowCeil, `${where}: low ${r.low} <= min(open, close, server low) ${lowCeil}`);
  assert.equal(r.volume, Math.max(before.cur.volume, before.latest.volume), `${where}: volume is the larger of the two`);
  if (r.open === before.cur.open) {
    assert.ok(r.high >= before.cur.high, `${where}: open kept, so high ${r.high} >= client high ${before.cur.high}`);
    assert.ok(r.low <= before.cur.low, `${where}: open kept, so low ${r.low} <= client low ${before.cur.low}`);
  }

  if (want.from === 'official server open') seen['open from an official server bar']++;
  else if (want.from === 'contiguous official previous close') seen['open from the contiguous official previous close']++;
  else if (!before.closedPrev) seen['shown open kept, no previous bar']++;
  else if (!liveOfficial(before.closedPrev, k.equity)) seen['shown open kept, provisional previous bar']++;
  else seen['shown open kept, official previous bar not contiguous']++;
  const moved = r.open !== before.cur.open;
  if (moved) seen['open moved']++;
  if (moved && before.cur.high === before.cur.open) seen['open moved, old high equal to the old open']++;
  if (moved && before.cur.low === before.cur.open) seen['open moved, old low equal to the old open']++;
  const serverDrift = Math.abs(before.latest.open - before.cur.open) / before.cur.open;
  if (moved && !liveOfficial(before.latest, k.equity) && serverDrift > 0 && serverDrift < 0.005) {
    seen['provisional server open within 0.5% of the shown open, open moved (E6)']++;
  }
  if (k.equity) seen['equity option']++;
  if (step === Infinity) seen['calendar step (D/W/M)']++;
  if (before.cur.volume > before.latest.volume) seen['client volume larger']++;
  if (before.latest.volume > before.cur.volume) seen['server volume larger']++;
}

// Precondition for generated bars: on the FXCM grid, valid OHLC above zero, at most the
// instrument's decimals, integer volume >= 0.
function assertLiveBarShape(b, tf, inst, at) {
  assert.equal(iso(fxcmBucketTime(b.time, tf)), iso(b.time), `${at} ${showLive(b)} is on the ${tf} grid`);
  assert.ok(b.low > 0 && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close), `${at} ${showLive(b)} has valid OHLC`);
  for (const k of ['open', 'high', 'low', 'close']) {
    assert.equal(Number(b[k].toFixed(inst.digits)), b[k], `${at} ${k} ${b[k]} has at most ${inst.digits} decimals`);
  }
  assert.ok(Number.isInteger(b.volume) && b.volume >= 0, `${at} has an integer volume >= 0`);
}

// --- Property 6: Closed-bar patches are applied in place ---

// patchClosedBars(bars, patches, opts) runs inside the provider (window.__ncFxcmPure) in the vm
// harness, as in Property 5. A displayed series has sorted unique times on the FXCM grid of one
// native timeframe (the time progression of buildReadRows, gaps from lowerGap), prices in ticks of
// one LIVE_INSTRUMENTS entry, official (volume > 0) and provisional (volume 0) bars mixed, and some
// bars carry a `partial` or `unsettled` display flag. The last bar is the forming bar; a
// provisional bar may already open at the previous close (`atPrevClose`).
// Each closed bar may get one official patch (volume > 0, valid OHLC):
//   fresh:      an independent official bar, prices near or far (liveMovePpm)
//   samePrices: the shown OHLC with an official volume (the shown one when the shown bar is
//               official and `keepVolume`), so only the volume or a display flag can differ
//   subTick:    the shown OHLC moved by 1 to 45 hundredths of a tick, within half a tick
//   ticks:      the shown close moved by 1 to 5 ticks, high and low widened to include it
// Ignored official patches, which Property 6 excludes: at the forming bar's time, in a later
// bucket, off the grid between two shown times, and on a grid time the series does not contain.
const PATCH_KINDS = Object.freeze(['fresh', 'samePrices', 'subTick', 'ticks']);
const IGNORED_PATCH_KINDS = Object.freeze(['forming', 'after', 'offGrid', 'missingGrid']);
const patchRow = tf => fc.record({
  gap: lowerGap(TF_MINUTES[tf]),
  bar: liveBarSpec,
  official: weightedBool(3, 2),
  volume: liveVolume,
  atPrevClose: weightedBool(1, 2),
  flag: fc.oneof({ arbitrary: fc.constant(null), weight: 4 }, { arbitrary: fc.constantFrom('partial', 'unsettled'), weight: 1 }),
  patch: fc.record({
    on: weightedBool(2, 3),
    kind: fc.constantFrom(...PATCH_KINDS),
    bar: liveBarSpec,
    volume: liveVolume,
    keepVolume: weightedBool(2, 1),
    hundredths: signedInt(1, 45),
    ticks: signedInt(1, 5),
    order: fc.nat(),
  }),
});
const ignoredPatch = fc.record({
  kind: fc.constantFrom(...IGNORED_PATCH_KINDS),
  k: fc.nat(),
  offset: fc.nat(),
  back: fc.integer({ min: 1, max: 3 }),
  bar: liveBarSpec,
  volume: liveVolume,
  order: fc.nat(),
});
// One timeframe per case, 2H/4H weighted up; short series and series of up to 120 bars.
const patchCase = fc
  .oneof(...NATIVE_TFS.map(tf => ({ arbitrary: fc.constant(tf), weight: NY_GRID_TFS.includes(tf) ? 3 : 1 })))
  .chain(tf => fc.record({
    tf: fc.constant(tf),
    anchor: bucketTimestamp,
    inst: liveInstrument,
    level: liveLevel,
    formingOfficial: weightedBool(1, 3),
    rows: fc.oneof(
      { arbitrary: fc.array(patchRow(tf), { minLength: 1, maxLength: 10 }), weight: 3 },
      { arbitrary: fc.array(patchRow(tf), { minLength: 2, maxLength: 120, size: 'max' }), weight: 1 },
    ),
    ignored: fc.array(ignoredPatch, { maxLength: 4 }),
    plainOpts: fc.constantFrom('omitted', 'empty', 'false'),
    halfTickOn: fc.boolean(),
  }));

function buildPatchCase(c) {
  const { tf, inst } = c;
  const step = TF_MINUTES[tf] * 60_000;
  const ref = liveRefTicks(inst, c.level);
  const scale = 10 ** inst.digits;
  const last = c.rows.length - 1;
  const bars = [];
  let time = fxcmBucketTime(c.anchor, tf);
  let prevCloseTicks = null;
  c.rows.forEach((r, i) => {
    if (i) time = fxcmBucketTime(time + r.gap * step + step / 2, tf);
    const official = i === last ? c.formingOfficial : r.official;
    const openTicks = !official && prevCloseTicks !== null && r.atPrevClose ? prevCloseTicks : moveTicks(ref, r.bar.open);
    const b = liveBar(inst, ref, r.bar, time, official ? r.volume : 0, openTicks);
    if (r.flag) b[r.flag] = true;
    bars.push(b);
    prevCloseTicks = moveTicks(ref, r.bar.close);
  });

  const kinds = new Map(); // patch time -> kind, for coverage
  const valid = [];
  c.rows.forEach((r, i) => {
    const p = r.patch;
    if (i === last || !p.on) return;
    const b = bars[i];
    const volume = p.keepVolume && b.volume > 0 ? b.volume : p.volume;
    let patch;
    if (p.kind === 'fresh') patch = liveBar(inst, ref, p.bar, b.time, p.volume);
    else if (p.kind === 'samePrices') patch = { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume };
    else if (p.kind === 'subTick') {
      const s = p.hundredths / (100 * scale);
      patch = { time: b.time, open: b.open + s, high: b.high + s, low: b.low + s, close: b.close + s, volume };
    } else {
      const close = livePx(inst, Math.round(b.close * scale) + p.ticks);
      patch = { time: b.time, open: b.open, high: Math.max(b.high, close), low: Math.min(b.low, close), close, volume };
    }
    kinds.set(b.time, p.kind);
    valid.push({ patch, order: p.order });
  });

  const shownTimes = new Set(bars.map(b => b.time));
  const lastTime = bars[last].time;
  const ignored = [];
  for (const g of c.ignored) {
    let t;
    if (g.kind === 'forming') t = lastTime;
    else if (g.kind === 'after') t = fxcmBucketTime(lastTime + g.back * step + step / 2, tf);
    else if (g.kind === 'offGrid') {
      const j = g.k % bars.length;
      const span = (j < last ? bars[j + 1].time : bars[j].time + step) - bars[j].time;
      t = bars[j].time + 1 + (g.offset % (span - 1));
    } else {
      t = bucketsBack(bars[g.k % bars.length].time, tf, g.back);
      if (shownTimes.has(t)) continue;
    }
    ignored.push({ patch: liveBar(inst, ref, g.bar, t, g.volume), order: g.order, kind: g.kind });
  }
  const byOrder = (a, b) => a.order - b.order;
  return {
    tf,
    inst,
    bars,
    patches: valid.map(x => x.patch),
    ignored: ignored.map(x => x.patch),
    ignoredKinds: ignored.map(x => x.kind),
    // Valid and ignored patches interleaved in a generated order.
    all: [...valid, ...ignored].sort(byOrder).map(x => x.patch),
    kinds,
    // The production value (patchOpts in fxcm-provider.js): half of one price tick.
    halfTick: 0.5 / scale,
    plainOpts: { omitted: undefined, empty: {}, false: { equity: false } }[c.plainOpts],
    halfTickOn: c.halfTickOn,
  };
}

// The same-bar test of patchClosedBars (task 9.1, design.md "differences within half a tick are
// ignored"): open, high, low and close within halfTick, the same volume, every other field
// identical. A display flag or another volume is a real difference.
function sameWithinHalfTick(a, b, halfTick) {
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (['open', 'high', 'low', 'close'].includes(key)) {
      if (!(Math.abs(a[key] - b[key]) <= halfTick)) return false;
    } else if (key === 'volume') {
      if (Number(a.volume || 0) !== Number(b.volume || 0)) return false;
    } else if (a[key] !== b[key]) return false;
  }
  return true;
}
const barFlags = b => ['partial', 'unsettled'].filter(f => b[f]);

// Property 6 for one case. halfTick 0 checks the clauses exactly as written in design.md; a
// positive halfTick adds the half-tick rule: a patched bar (or a re-anchored successor) within half
// a tick of its new values keeps the shown values. `seen` counts the clauses a run exercised; only
// labels present in `seen` are counted.
function assertClosedPatches(pure, k, { opts, halfTick = 0, equity = false }, seen) {
  const hit = label => { if (label in seen) seen[label]++; };
  const { bars, patches, ignored, all } = k;
  const input = structuredClone({ bars, all });
  const res = pure.patchClosedBars(bars, all, opts);
  const vols = bars.map(b => b.volume).join(',');
  const where = `${k.inst.symbol} ${k.tf}${equity ? ' (equity)' : ''}${halfTick ? `, halfTick ${halfTick}` : ''}, ` +
    `${bars.length} bars from ${iso(bars[0].time)}, volumes [${vols}], patches at [${patches.map(p => iso(p.time)).join(', ')}]`;

  assert.deepEqual({ bars, all }, input, `${where}: the input bars and patches are not mutated`);
  assert.ok(Array.isArray(res?.bars), `${where}: returns { bars }`);
  assert.notEqual(res.bars, bars, `${where}: returns a new array`);
  const out = plain(res.bars);
  assert.equal(out.length, input.bars.length, `${where}: same length`);
  assert.deepEqual(out.map(b => iso(b?.time)), input.bars.map(b => iso(b.time)), `${where}: same times`);

  const patchAt = new Map(patches.map(p => [p.time, p]));
  // Glossary: provisional means volume 0; equity CFDs are never provisional (key decision 1).
  const provisional = b => !equity && b.volume === 0;
  const last = out.length - 1;
  out.forEach((r, i) => {
    const b = input.bars[i];
    const at = `${where}: bar ${i} ${iso(b.time)} (volume ${b.volume}${barFlags(b).map(f => ', ' + f).join('')})`;
    const p = patchAt.get(b.time);
    if (p) {
      const kept = halfTick > 0 && sameWithinHalfTick(b, p, halfTick);
      assert.deepEqual(r, kept ? b : p, kept
        ? `${at}: a patch within half a tick of the shown bar ${showLive(p)} keeps the shown values`
        : `${at}: the patched bar equals the official patch ${showLive(p)}`);
      const same = isDeepStrictEqual(b, p);
      if (same) hit('patch equal to the shown bar');
      else if (kept) hit('patch within half a tick, shown bar kept');
      else hit(b.volume === 0 ? 'patch replaced a provisional bar' : 'patch replaced an official bar');
      if (!same && !kept && k.kinds.get(b.time) === 'samePrices') {
        if (b.volume === 0) hit('patch with the shown prices replaced a provisional bar');
        else if (b.volume === p.volume) hit('patch with the shown prices and volume replaced a flagged bar');
        else hit('patch with the shown prices and another volume replaced an official bar');
      }
      if (!kept && halfTick > 0 && k.kinds.get(b.time) === 'subTick') hit('patch within half a tick but another volume or a flag, applied');
      if (i > 0 && patchAt.has(input.bars[i - 1].time)) hit('patched bar right after a patched bar');
      return;
    }
    const pp = i > 0 ? patchAt.get(input.bars[i - 1].time) : undefined;
    if (pp && provisional(b)) {
      const anchor = out[i - 1].close; // pp.close unless the patched bar kept its shown values
      const want = { ...b, open: anchor, high: Math.max(b.high, anchor), low: Math.min(b.low, anchor) };
      if (halfTick === 0) {
        assert.equal(r.open, pp.close, `${at}: provisional successor open ${r.open} === patch.close ${pp.close}`);
        assert.equal(r.high, Math.max(b.high, pp.close), `${at}: high === max(old.high ${b.high}, patch.close ${pp.close})`);
        assert.equal(r.low, Math.min(b.low, pp.close), `${at}: low === min(old.low ${b.low}, patch.close ${pp.close})`);
        assert.equal(r.close, b.close, `${at}: close unchanged`);
        assert.deepEqual(r, want, `${at}: time, volume and flags unchanged`);
      } else {
        const kept = sameWithinHalfTick(b, want, halfTick);
        assert.deepEqual(r, kept ? b : want, kept
          ? `${at}: a successor within half a tick of its re-anchored values keeps the shown values`
          : `${at}: the provisional successor opens at the patched bar's close ${anchor}`);
        if (kept && !isDeepStrictEqual(b, want)) hit('successor within half a tick of its re-anchored values, kept');
        if (anchor !== pp.close && b.open !== anchor) hit('successor re-anchored to a kept shown close');
      }
      hit(b.open === anchor ? 'provisional successor already at the patched close' : 'provisional successor re-anchored');
      if (want.high !== b.high || want.low !== b.low) hit('provisional successor high or low widened');
      if (i === last) hit('forming bar re-anchored');
      if (barFlags(b).length) hit('flagged provisional successor re-anchored');
      return;
    }
    assert.deepEqual(r, b, pp ? `${at}: an official successor is never re-anchored` : `${at}: an unpatched bar equals the input`);
    if (pp && b.volume > 0) hit('official successor left alone');
    if (pp && b.volume === 0 && equity && b.open !== pp.close) hit('equity volume-0 successor left alone');
  });
  const differs = out.some((r, i) => !isDeepStrictEqual(r, input.bars[i]));
  assert.equal(res.changed, differs, `${where}: changed is ${differs} (some bar differs from the input)`);

  // Ignored patches (time missing or not older than the last bar) change nothing.
  if (ignored.length) {
    for (const kind of k.ignoredKinds) hit(`ignored patch: ${kind}`);
    assert.deepEqual(plain(pure.patchClosedBars(bars, patches, opts)), { bars: out, changed: res.changed },
      `${where}: the ignored patches at [${ignored.map(p => iso(p.time)).join(', ')}] change nothing`);
    const only = plain(pure.patchClosedBars(bars, ignored, opts));
    assert.deepEqual(only, { bars: input.bars, changed: false }, `${where}: only ignored patches leave the series as it is`);
  }
  if (CALENDAR_TFS.includes(k.tf)) hit('calendar timeframe (D/W/M)');
  if (NY_GRID_TFS.includes(k.tf)) hit('New York grid timeframe (2H/4H)');
  return { res, out };
}
const newPatchCoverage = labels => Object.fromEntries(labels.map(l => [l, 0]));

// --- Property 8: Stale-heal merge keeps history ---

// mergeHealedSeries(loaded, fresh, gapFn) runs inside the provider (window.__ncFxcmPure) in the vm
// harness, as in Properties 5 and 6. `loaded` is a displayed series (o.rawBars) and `fresh` a
// stale-heal window (a to = 0 read), both with sorted unique times on the FXCM grid of one native
// timeframe, official and provisional bars mixed, some with a `partial` or `unsettled` flag.
// Loaded times step by lowerGap (Property 4). Where fresh[0] falls relative to loaded:
//   at:       on a loaded bar (on the first one, no loaded bar is older than fresh[0])
//   between:  on the grid time right before a loaded bar, inside a hole of loaded
//   next:     on the bucket right after the last loaded bar
//   afterGap: 2 to 6 buckets, or a session break or weekend closure of 1 to 49 hours, after it
//   before:   1 to 5 buckets before the first loaded bar (no loaded bar is older than fresh[0])
//   noLoaded: loaded is empty
// Later fresh bars mostly take the next loaded time (a heal window over the loaded tail, each bar
// repeated unchanged or revised), otherwise their own lowerGap step, which can skip a loaded bar
// or add a bar loaded lacks. A short fresh window that starts inside loaded leaves loaded bars
// newer than fresh.at(-1).
// gapFn(prevTime, nextTime) is controlled by the test (the provider binds tf and symbol):
//   distance: a gap when next - prev is more than 1 to 8 steps
//   hash:     a pseudo-random answer per ordered (prev, next) pair, so a helper that asks about
//             another pair (another tail, swapped arguments) gets other answers
//   trading:  hasMissingTradingGap from canonical-bars.mjs bound to tf and symbol, the weekday
//             trading-time rule (weekend closures and the daily break are not missing) that the
//             provider's own hasMissingTradingGap copies
//   always:   every pair is a gap
// One case takes about 2 ms, so the property runs 2x the minimum; that keeps every coverage label
// (each connected / disconnected answer of each gap rule) well above zero for any seed.
const MERGE_RUNS = 2 * NUM_RUNS;
const MERGE_STARTS = Object.freeze(['at', 'between', 'next', 'afterGap', 'before']);
const MERGE_GAP_RULES = Object.freeze(['distance', 'hash', 'trading', 'always']);
const mergeBarSpec = fc.record({
  bar: liveBarSpec,
  official: weightedBool(3, 1),
  volume: liveVolume,
  flag: fc.oneof({ arbitrary: fc.constant(null), weight: 6 }, { arbitrary: fc.constantFrom('partial', 'unsettled'), weight: 1 }),
});
// One case on timeframe `tf`. `cliff` is the focused shape for the trading rule's disconnected
// clause: an intraday FX, metal, oil or index series, then a heal window 1 to 4 days later
// (the shape of the USOIL Fri 18 Dec -> Tue 22 Dec 2026 cliff in canonical-bars.test.mjs).
const mergeCaseFor = (tf, cliff = false) => {
  const loadedRow = fc.record({ gap: lowerGap(TF_MINUTES[tf]), b: mergeBarSpec });
  const freshRow = fc.record({ gap: lowerGap(TF_MINUTES[tf]), follow: weightedBool(3, 1), same: weightedBool(1, 2), b: mergeBarSpec });
  const days = fc.integer({ min: 1, max: 4 }).map(d => Math.max(2, Math.ceil((d * 1440) / TF_MINUTES[tf])));
  return fc.record({
    tf: fc.constant(tf),
    anchor: bucketTimestamp,
    inst: cliff ? fc.constantFrom(...LIVE_INSTRUMENTS.filter(i => i.symbol !== 'BTCUSD')) : liveInstrument,
    level: liveLevel,
    loaded: cliff
      ? fc.array(loadedRow, { minLength: 1, maxLength: 30 })
      : fc.oneof(
        { arbitrary: fc.constant([]), weight: 1 },
        { arbitrary: fc.array(loadedRow, { minLength: 1, maxLength: 30 }), weight: 6 },
        { arbitrary: fc.array(loadedRow, { minLength: 31, maxLength: 300, size: 'max' }), weight: 1 },
      ),
    fresh: fc.oneof(
      { arbitrary: fc.array(freshRow, { minLength: 1, maxLength: 30 }), weight: 5 },
      { arbitrary: fc.array(freshRow, { minLength: 31, maxLength: 300, size: 'max' }), weight: 1 },
    ),
    start: cliff ? fc.constant('afterGap') : fc.oneof(...MERGE_STARTS.map(s => ({ arbitrary: fc.constant(s), weight: s === 'at' ? 3 : 2 }))),
    k: fc.nat(),
    jump: cliff ? days : fc.oneof(
      { arbitrary: fc.integer({ min: 2, max: 6 }), weight: 1 },
      { arbitrary: fc.integer({ min: 1, max: 49 }).map(h => Math.max(2, Math.ceil((h * 60) / TF_MINUTES[tf]))), weight: 1 },
      { arbitrary: days, weight: 1 },
    ),
    back: fc.integer({ min: 1, max: 5 }),
    gapRule: cliff
      ? fc.constant('trading')
      : fc.oneof(...MERGE_GAP_RULES.map(r => ({ arbitrary: fc.constant(r), weight: { distance: 3, hash: 3, trading: 2, always: 1 }[r] }))),
    maxSteps: fc.integer({ min: 1, max: 8 }),
    seed: fc.nat(),
  });
};
// Any timeframe (2H/4H weighted up), plus the focused trading cliff on an intraday timeframe.
const mergeCase = fc.oneof(
  {
    arbitrary: fc
      .oneof(...NATIVE_TFS.map(tf => ({ arbitrary: fc.constant(tf), weight: NY_GRID_TFS.includes(tf) ? 3 : 1 })))
      .chain(tf => mergeCaseFor(tf)),
    weight: 6,
  },
  { arbitrary: fc.constantFrom(...UTC_GRID_TFS, ...NY_GRID_TFS).chain(tf => mergeCaseFor(tf, true)), weight: 1 },
);

// A deterministic pseudo-random bit per ordered pair of timestamps (32-bit multiply-xorshift).
function pairHashGap(seed) {
  const mix = (h, v) => {
    const x = Math.imul((h ^ v) >>> 0, 0x85ebca6b);
    return (x ^ (x >>> 13)) >>> 0;
  };
  return (a, b) => {
    let h = seed >>> 0;
    for (const v of [a, b]) h = mix(mix(h, Number(v) % 0x1_0000_0000), Math.floor(Number(v) / 0x1_0000_0000));
    const x = Math.imul(h ^ (h >>> 16), 0xc2b2ae35);
    return ((x ^ (x >>> 15)) & 1) === 1;
  };
}

function buildMergeCase(c) {
  const { tf, inst } = c;
  const step = TF_MINUTES[tf] * 60_000;
  const ref = liveRefTicks(inst, c.level);
  // The bucket about g steps after t; always a later bucket (a 31-day month is longer than 30 days).
  const ahead = (t, g) => {
    const a = fxcmBucketTime(t + g * step, tf);
    return a > t ? a : fxcmBucketTime(t + g * step + step / 2, tf);
  };
  const makeBar = (spec, time) => {
    const b = liveBar(inst, ref, spec.bar, time, spec.official ? spec.volume : 0);
    if (spec.flag) b[spec.flag] = true;
    return b;
  };

  const loaded = [];
  let time = fxcmBucketTime(c.anchor, tf);
  c.loaded.forEach((r, i) => {
    if (i) time = ahead(time, r.gap);
    loaded.push(makeBar(r.b, time));
  });

  const n = loaded.length;
  let start = n ? c.start : 'noLoaded';
  let first;
  if (start === 'between') {
    // The first loaded bar from index 1 + k (cyclic) that has a hole before it.
    for (let s = 0; s < n - 1 && first === undefined; s++) {
      const j = 1 + ((c.k + s) % (n - 1));
      const t = bucketsBack(loaded[j].time, tf, 1);
      if (t > loaded[j - 1].time) first = t;
    }
    if (first === undefined) start = 'at';
  }
  if (start === 'noLoaded') first = fxcmBucketTime(c.anchor, tf);
  else if (start === 'at') first = loaded[c.k % n].time;
  else if (start === 'next') first = ahead(loaded[n - 1].time, 1);
  else if (start === 'afterGap') first = ahead(loaded[n - 1].time, c.jump);
  else if (start === 'before') first = bucketsBack(loaded[0].time, tf, c.back);

  const loadedAt = new Map(loaded.map(b => [b.time, b]));
  const fresh = [];
  let t = first;
  let next = 0; // index of the first loaded bar after t
  c.fresh.forEach((r, i) => {
    while (next < n && loaded[next].time <= t) next++;
    if (i) {
      t = r.follow && next < n ? loaded[next].time : ahead(t, r.gap);
      while (next < n && loaded[next].time <= t) next++;
    }
    const old = loadedAt.get(t);
    fresh.push(r.same && old ? structuredClone(old) : makeBar(r.b, t));
  });

  const gapFn = {
    distance: (a, b) => b - a > c.maxSteps * step,
    hash: pairHashGap(c.seed),
    trading: (a, b) => hasMissingTradingGap(a, b, tf, inst.symbol),
    always: () => true,
  }[c.gapRule];
  return { tf, inst, start, gapRule: c.gapRule, loaded, fresh, gapFn };
}

// Property 8 for one case. `seen` counts the clauses and shapes a run exercised; only labels
// present in `seen` are counted.
function assertHealMerge(pure, k, seen) {
  const hit = label => { if (label in seen) seen[label]++; };
  const { loaded, fresh, gapFn } = k;
  const input = structuredClone({ loaded, fresh });
  const res = pure.mergeHealedSeries(loaded, fresh, gapFn);
  const where = `${k.inst.symbol} ${k.tf}, ${loaded.length} loaded bars` +
    (loaded.length ? ` ${iso(loaded[0].time)}..${iso(loaded.at(-1).time)}` : '') +
    `, ${fresh.length} fresh bars ${iso(fresh[0].time)}..${iso(fresh.at(-1).time)} (start ${k.start}, gap rule ${k.gapRule})`;

  assert.deepEqual({ loaded, fresh }, input, `${where}: the loaded and fresh inputs are not mutated`);
  const out = plain(res);
  assert.deepEqual(Object.keys(out ?? {}).sort(), ['bars', 'connected', 'needOlderFrom'], `${where}: returns { bars, connected, needOlderFrom }`);
  assert.ok(Array.isArray(out.bars), `${where}: bars is an array`);
  out.bars.forEach((b, i) => {
    assert.ok(Number.isFinite(b?.time), `${where}: bar ${i} has a finite time`);
    if (i) assert.ok(b.time > out.bars[i - 1].time, `${where}: bar ${i} ${iso(b.time)} after ${iso(out.bars[i - 1].time)} (sorted, unique times)`);
  });

  // Every fresh bar is in the result, unchanged.
  const outAt = new Map(out.bars.map(b => [b.time, b]));
  for (const f of input.fresh) assert.deepEqual(outAt.get(f.time), f, `${where}: fresh bar ${iso(f.time)} is in the result unchanged`);

  const first = input.fresh[0].time;
  const older = input.loaded.filter(b => b.time < first);
  const tail = older.at(-1);
  // "Connects without a missing trading gap": no loaded bar is older than fresh[0], or gapFn sees
  // no missing trading time between the last such bar and fresh[0].
  const connects = !tail || !gapFn(tail.time, first);
  if (connects) {
    for (const b of older) assert.deepEqual(outAt.get(b.time), b, `${where}: connected, so loaded bar ${iso(b.time)} older than fresh[0] is kept`);
    assert.equal(out.connected, true, `${where}: connected is true`);
    assert.equal(out.needOlderFrom, null, `${where}: connected, so needOlderFrom is null`);
    if (!loaded.length) hit('loaded empty');
    else if (!tail) hit('connected: no loaded bar older than fresh[0]');
    else hit('connected: older loaded bars kept');
  } else {
    const kept = out.bars.filter(b => b.time < first);
    assert.deepEqual(kept.map(b => iso(b.time)), [], `${where}: disconnected from the tail ${iso(tail.time)}, so no loaded bar older than fresh[0] is kept`);
    assert.equal(out.connected, false, `${where}: connected is false`);
    assert.equal(out.needOlderFrom, first - 1, `${where}: needOlderFrom === fresh[0].time - 1 (${first - 1})`);
    hit('disconnected: older loaded bars dropped');
  }
  hit(`gap rule ${k.gapRule}: ${connects ? (tail ? 'connected' : 'no tail') : 'disconnected'}`);

  // Helper contract (task 9.1, the mergeHealedSeries comment): fresh wins from fresh[0] on and
  // defines the head, so the result is exactly the kept older bars followed by fresh. With the
  // clauses above this also drops the loaded bars at or after fresh[0] that fresh lacks.
  assert.deepEqual(out.bars, connects ? older.concat(input.fresh) : input.fresh, `${where}: bars are ${connects ? 'the older loaded bars, then fresh' : 'fresh alone'}`);

  const freshTimes = new Set(input.fresh.map(f => f.time));
  const loadedAt = new Map(input.loaded.map(b => [b.time, b]));
  const lastFresh = input.fresh.at(-1).time;
  for (const f of input.fresh) {
    const old = loadedAt.get(f.time);
    if (!old) hit('fresh bar loaded lacks');
    else hit(isDeepStrictEqual(old, f) ? 'fresh bar repeats a loaded bar unchanged' : 'fresh bar revises a loaded bar');
  }
  if (input.loaded.some(b => b.time > lastFresh)) hit('loaded bars newer than fresh.at(-1) dropped');
  if (input.loaded.some(b => b.time >= first && b.time < lastFresh && !freshTimes.has(b.time))) hit('loaded bar inside the fresh range but missing from fresh dropped');
  hit(`start: ${k.start}`);
  if (CALENDAR_TFS.includes(k.tf)) hit('calendar timeframe (D/W/M)');
  if (NY_GRID_TFS.includes(k.tf)) hit('New York grid timeframe (2H/4H)');
  return out;
}

// --- Property 9: Pressure never lowers foreground quality ---

const DEVICE_TIER_SOURCE = readFileSync(new URL('../macos/device-tier.js', import.meta.url), 'utf8');

// Frozen pre-fix copy (HEAD b7b90ff) of TIER_CONFIGS in desktop/macos/device-tier.js, the same copy
// as in fxcm-sync-preserve.test.mjs. It is the oracle: do not update it when the table in
// device-tier.js changes, so a change to the table is caught.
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
const TIER_ORDER = Object.freeze(['lite', 'normal', 'ultra']);
const tierRank = t => TIER_ORDER.indexOf(t);
const lowerTier = (a, b) => (tierRank(a) <= tierRank(b) ? a : b);
// design.md glossary: foreground keys follow the hardware tier, background keys the pressure tier.
// The `tier` key is neither; the effective config reports the pressure tier in it.
const FOREGROUND_KEYS = Object.freeze(['maxDpr', 'tickPollMs', 'smoothMotion', 'indicatorFlushMs']);
const BACKGROUND_KEYS = Object.freeze([
  'adjacentPrefetchMax', 'warmDelayMs', 'maxBarMemo', 'maxRetainBars', 'maxBackfillTarget', 'maxMemEntries', 'tickPollHiddenMs',
]);
const pickKeys = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]));
const expectedTierConfig = (hw, pressure) => ({ ...FROZEN_TIER_CONFIGS[pressure], ...pickKeys(FROZEN_TIER_CONFIGS[hw], FOREGROUND_KEYS) });

// Independent hardware tier model: RAM, cores and the canvas probe only, never Low Power Mode or
// thermal state. Lite: RAM ≤ 6 GB, ≤ 4 cores or a probe above 28 ms (Property 9, Requirement
// 3.11); 0 means unknown and is not a lite trigger. Ultra and normal keep today's rules (the
// boundary table in fxcm-sync-preserve.test.mjs): ≥ 16 GB with ≥ 10 cores (Apple Silicon ≥ 8) and
// a probe under 12 ms when there is one. The browser path reads a missing (or 0)
// navigator.hardwareConcurrency as 4 cores and has no arch; native profiles skip the probe.
function hardwareTierModel(d) {
  const native = d.source === 'native';
  const ramGB = (native ? Number(d.ramGB) : Number(d.deviceMemory)) || 0;
  const cores = native ? Number(d.cores) || 0 : Number(d.hardwareConcurrency) || 4;
  const benchMs = native ? null : d.benchMs;
  if ((ramGB > 0 && ramGB <= 6) || (cores > 0 && cores <= 4) || (benchMs !== null && benchMs > 28)) return 'lite';
  const ultraCpu = cores >= 10 || (native && d.arch === 'arm64' && cores >= 8);
  return ramGB >= 16 && ultraCpu && (benchMs === null || benchMs < 12) ? 'ultra' : 'normal';
}

// Highest pressure tier one Low Power Mode / thermal reading allows (bugfix.md 1.9, 2.9; today's
// classify()): Low Power Mode, 'serious' and 'critical' allow lite only, 'fair' allows normal.
const pressureCap = ({ lowPower, thermal }) => {
  if (lowPower || thermal === 'serious' || thermal === 'critical') return 'lite';
  return thermal === 'fair' ? 'normal' : 'ultra';
};

// Wall clock at load. device-tier.js starts with lastChangeAt = 0, so the first reading after load
// is outside both cooldowns, as with the real clock.
const DEVICE_WALL_START = Date.UTC(2026, 11, 22, 18, 20, 30);

// Loads device-tier.js in a fresh vm context, like loadDeviceTier in fxcm-sync-preserve.test.mjs
// (task 3.3), plus:
//   - native profiles carry the initial Low Power Mode and thermal state;
//   - the sandbox Date is replaced, so `clock.wall` drives the 30 s step-up and 15 s watchdog
//     cooldowns (device-tier.js reads the wall clock only through Date.now());
//   - subscribe() listener calls and 'noobchart:device-tier' window events are recorded.
// The canvas probe stub jumps the performance clock by `benchMs` once, inside the first fillRect,
// so the browser probe measures exactly `benchMs`.
function loadDeviceTierClocked(device) {
  const dataset = {};
  const clock = { wall: DEVICE_WALL_START };
  let perf = 0;
  let probed = false;
  const ctx = {
    fillStyle: '',
    fillRect() {
      if (probed) return;
      probed = true;
      perf += device.benchMs ?? 0;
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
      ? {
        source: 'native', ramGB: device.ramGB, cores: device.cores, arch: device.arch,
        lowPower: device.lowPower, thermal: device.thermal, backingScale: device.backingScale,
      }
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
  const WallDate = class extends Date { static now() { return clock.wall; } };
  vm.runInNewContext(DEVICE_TIER_SOURCE, { window, document, navigator, performance: { now: () => perf }, CustomEvent, Date: WallDate });
  const api = window.__ncDeviceTier;
  const calls = [];
  const domEvents = [];
  api.subscribe((snap, reason) => calls.push({ hw: snap.hardwareTier, tier: snap.tier, config: snap.config, reason }));
  window.addEventListener('noobchart:device-tier', e => domEvents.push({ hw: e.detail.hardwareTier, tier: e.detail.tier, reason: e.detail.reason }));
  return { api, dataset, clock, probed, calls, domEvents };
}

const THERMAL_STATES = Object.freeze(['nominal', 'fair', 'serious', 'critical']);
const thermalState = fc.constantFrom(...THERMAL_STATES);
// The Swift bridge rounds ramGB to 0.1 GB; 0 is unknown. The constants sit on both sides of the
// lite (6 GB, 4 cores) and ultra (16 GB; 8, 10 cores) thresholds and at common sizes. fc.noBias
// keeps the ranges uniform; the default small-value bias would make most profiles lite.
const deviceRamGB = fc.oneof(
  fc.constantFrom(0, 4, 6, 6.1, 8, 15.9, 16, 32, 64),
  fc.noBias(fc.integer({ min: 0, max: 640 })).map(n => n / 10),
);
const deviceCores = fc.oneof(fc.constantFrom(0, 4, 5, 7, 8, 9, 10, 12, 16), fc.noBias(fc.integer({ min: 0, max: 24 })));
// Canvas probe: > 28 ms is lite, < 12 ms is needed for ultra.
const probeMs = fc.oneof(
  fc.constantFrom(28, 28.001, 12, 11.99, 4, 8),
  fc.noBias(fc.integer({ min: 1, max: 60 })),
  fc.double({ min: 1, max: 60, noNaN: true }),
  fc.double({ min: 1, max: 28, noNaN: true }),
);
const deviceScale = fc.constantFrom(1, 2, 3);
// At load, half of the native profiles have no pressure, so later events can step the tier down.
const nativeTierProfile = fc.record({
  source: fc.constant('native'),
  ramGB: deviceRamGB,
  cores: deviceCores,
  arch: fc.constantFrom('arm64', 'x86_64'),
  backingScale: deviceScale,
  lowPower: fc.constantFrom(false, false, true),
  thermal: fc.oneof({ weight: 2, arbitrary: fc.constant('nominal') }, thermalState),
});
// navigator.deviceMemory and hardwareConcurrency may be missing (WebKit has no deviceMemory). The
// browser path has no Low Power Mode or thermal input at load.
const browserTierProfile = fc.record({
  source: fc.constant('browser'),
  deviceMemory: fc.option(fc.oneof(fc.constantFrom(0.25, 0.5, 1, 2, 4, 8), deviceRamGB), { nil: undefined }),
  hardwareConcurrency: fc.option(deviceCores, { nil: undefined }),
  benchMs: probeMs,
  backingScale: deviceScale,
});

// Wall clock advance before each event, on both sides of the 15 s watchdog and 30 s step-up
// cooldowns (both strict: more than 15 000 / 30 000 ms since the last change).
const wallAdvance = fc.oneof(
  fc.constantFrom(0, 14_999, 15_000, 15_001, 29_999, 30_000, 30_001),
  fc.integer({ min: 0, max: 60_000 }),
);
// recordFrameMs in device-tier.js: valid samples are finite, > 0 and ≤ 500 ms. Every 30 valid
// samples form a window whose p95 (sorted[28]) above 45 ms is slow; two slow windows in a row step
// the pressure tier down one level, at most once per 15 s.
const slowFrame = fc.oneof(fc.constant(45.001), fc.double({ min: 45, max: 500, minExcluded: true, noNaN: true }));
const fastFrame = fc.oneof(fc.constant(45), fc.double({ min: 0.001, max: 45, noNaN: true }));
const ignoredFrame = fc.constantFrom(0, -16, 500.5, Number.NaN, Number.POSITIVE_INFINITY);
// size 'max': fast-check otherwise generates at most minLength + 10 samples, so a fast or mixed
// burst would rarely fill a 30-sample window.
const frameBurst = fc.oneof(
  // 90+ slow samples: two full slow windows in a row, whatever the previous burst left in the buffer.
  { weight: 3, arbitrary: fc.array(slowFrame, { minLength: 90, maxLength: 120, size: 'max' }) },
  { weight: 2, arbitrary: fc.array(fastFrame, { minLength: 1, maxLength: 60, size: 'max' }) },
  { weight: 2, arbitrary: fc.array(fc.oneof(slowFrame, fastFrame, ignoredFrame), { minLength: 1, maxLength: 90, size: 'max' }) },
);
// Mirror of the watchdog sample buffer, for coverage labels only.
const isFrameSample = dt => Number.isFinite(dt) && dt > 0 && dt <= 500;
const nativeReading = fc.record({
  kind: fc.constant('native'),
  advanceMs: wallAdvance,
  lowPower: fc.boolean(),
  thermal: thermalState,
  // 'same' repeats the hardware fields the module holds; 'omitted' leaves them out (it keeps them).
  hardware: fc.constantFrom('same', 'omitted'),
  backingScale: deviceScale,
});
const watchdogBurst = fc.record({ kind: fc.constant('frames'), advanceMs: wallAdvance, samples: frameBurst });
const pressureEvent = fc.oneof(nativeReading, watchdogBurst);
// Pressure episode: a step-down cause (Low Power Mode, heat or a slow burst), up to two other
// events, then a relief reading on either side of the 30 s step-up cooldown. Random lists alone
// rarely reach a relief reading inside the cooldown.
const pressureEpisode = fc
  .tuple(
    fc.oneof(
      nativeReading.map(ev => ({ ...ev, lowPower: true })),
      fc.tuple(nativeReading, fc.constantFrom('fair', 'serious', 'critical')).map(([ev, thermal]) => ({ ...ev, lowPower: false, thermal })),
      fc.tuple(watchdogBurst, fc.array(slowFrame, { minLength: 90, maxLength: 120 })).map(([ev, samples]) => ({ ...ev, samples })),
    ),
    fc.array(pressureEvent, { minLength: 0, maxLength: 2 }),
    fc.tuple(nativeReading, fc.constantFrom(0, 14_999, 29_999, 30_001))
      .map(([ev, advanceMs]) => ({ ...ev, advanceMs, lowPower: false, thermal: 'nominal' })),
  )
  .map(([cause, between, relief]) => [cause, ...between, relief]);
const tierCase = fc.record({
  device: fc.oneof(nativeTierProfile, browserTierProfile),
  events: fc.oneof(
    { weight: 3, arbitrary: fc.array(pressureEvent, { minLength: 0, maxLength: 5 }) },
    { weight: 2, arbitrary: pressureEpisode },
  ),
});

// A native profile reading as the Swift bridge sends it. The browser path never receives one in the
// app, but applyNativeProfile is public and the invariant must hold for any call.
function nativeReadingPayload(device, ev) {
  const reading = { lowPower: ev.lowPower, thermal: ev.thermal, backingScale: ev.backingScale };
  if (ev.hardware === 'omitted') return reading;
  return device.source === 'native'
    ? { ramGB: device.ramGB, cores: device.cores, arch: device.arch, ...reading }
    // The fields gatherInitialProfile() holds for a browser: deviceMemory, hardwareConcurrency (4
    // when missing), no arch.
    : { ramGB: Number(device.deviceMemory) || 0, cores: Number(device.hardwareConcurrency) || 4, arch: '', ...reading };
}

const describeTierDevice = d => (d.source === 'native'
  ? `native ${d.ramGB} GB / ${d.cores} cores ${d.arch}, Low Power Mode ${d.lowPower ? 'on' : 'off'}, thermal ${d.thermal}`
  : `browser deviceMemory ${d.deviceMemory ?? 'missing'} / hardwareConcurrency ${d.hardwareConcurrency ?? 'missing'} / probe ${d.benchMs} ms`);
const describeTierEvent = (ev, i) => (ev.kind === 'native'
  ? `event ${i} (+${ev.advanceMs} ms): native reading Low Power Mode ${ev.lowPower ? 'on' : 'off'}, thermal ${ev.thermal}, hardware ${ev.hardware}`
  : `event ${i} (+${ev.advanceMs} ms): ${ev.samples.length} frame samples`);

// State invariants after load and after every event.
function assertTierInvariants(h, hwModel, where) {
  const { api, dataset } = h;
  const hw = api.hardwareTier;
  const tier = api.tier;
  assert.equal(hw, hwModel, `${where}: the hardware tier is the RAM / cores / probe tier (pressure never changes it)`);
  assert.ok(TIER_ORDER.includes(tier), `${where}: pressure tier ${tier} is a known tier`);
  assert.ok(tierRank(tier) <= tierRank(hw), `${where}: pressure tier ${tier} is not above hardware tier ${hw}`);
  const cfg = api.config;
  assert.ok(Object.isFrozen(cfg), `${where}: config is frozen`);
  assert.equal(api.config, cfg, `${where}: config is the same object on repeated reads`);
  assert.deepEqual(Object.keys(cfg).sort(), Object.keys(FROZEN_TIER_CONFIGS.lite).sort(), `${where}: config has exactly the TIER_CONFIGS keys`);
  assert.deepEqual(pickKeys(cfg, FOREGROUND_KEYS), pickKeys(FROZEN_TIER_CONFIGS[hw], FOREGROUND_KEYS), `${where}: foreground keys follow the ${hw} hardware tier`);
  assert.deepEqual(pickKeys(cfg, BACKGROUND_KEYS), pickKeys(FROZEN_TIER_CONFIGS[tier], BACKGROUND_KEYS), `${where}: background keys follow the ${tier} pressure tier`);
  assert.equal(cfg.tier, tier, `${where}: config.tier reports the pressure tier`);
  assert.equal(dataset.ncTier, tier, `${where}: dataset.ncTier reports the pressure tier`);
}

// Listener calls and window events since the previous check: one per change of either tier, each a
// real change from the state before it, ending at the current state, with the event's reason.
function assertTierNotifications(h, before, reason, where) {
  const { api } = h;
  const calls = h.calls.splice(0);
  const events = h.domEvents.splice(0);
  let prev = before;
  calls.forEach((c, i) => {
    const at = `${where}: listener call ${i + 1} of ${calls.length}`;
    assert.ok(c.hw !== prev.hw || c.tier !== prev.tier, `${at} reports a change (${prev.hw}/${prev.tier} -> ${c.hw}/${c.tier})`);
    assert.equal(c.reason, reason, `${at} has reason ${reason}`);
    assert.ok(Object.isFrozen(c.config), `${at}: the snapshot config is frozen`);
    // Spread into this realm: the vm config object has another realm's Object.prototype.
    assert.deepEqual({ ...c.config }, expectedTierConfig(c.hw, c.tier), `${at}: the snapshot config has ${c.hw} foreground and ${c.tier} background keys`);
    prev = c;
  });
  const now = { hw: api.hardwareTier, tier: api.tier };
  assert.deepEqual(
    { hw: prev.hw, tier: prev.tier },
    now,
    `${where}: listeners fired exactly when a tier changed (${calls.length} calls, ${before.hw}/${before.tier} -> ${now.hw}/${now.tier})`,
  );
  if (calls.length) assert.equal(calls.at(-1).config, api.config, `${where}: the last snapshot config is the cached config object`);
  assert.deepEqual(
    events,
    calls.map(({ hw, tier, reason: r }) => ({ hw, tier, reason: r })),
    `${where}: one noobchart:device-tier event per listener call, with the same tiers and reason`,
  );
  return calls.length;
}

function runTierCase({ device, events }, seen) {
  const hit = label => { if (label in seen) seen[label]++; };
  const hitSplit = api => { if (api.tier !== api.hardwareTier) hit(`split: ${api.hardwareTier} foreground, ${api.tier} background`); };
  const hwModel = hardwareTierModel(device);
  const h = loadDeviceTierClocked(device);
  const base = describeTierDevice(device);
  if (device.source === 'browser') {
    assert.equal(h.probed, true, `precondition: ${base}: the browser path runs the canvas probe`);
    assert.equal(h.api.profile.benchMs, device.benchMs, `precondition: ${base}: the probe measures exactly ${device.benchMs} ms`);
  }

  // At load the pressure tier is the hardware tier capped by the initial reading (browser: none).
  const initialCap = device.source === 'native' ? pressureCap(device) : 'ultra';
  assertTierInvariants(h, hwModel, `${base}, at load`);
  assert.equal(h.api.tier, lowerTier(hwModel, initialCap), `${base}, at load: the pressure tier is the ${hwModel} hardware tier capped at ${initialCap}`);
  hit(`${device.source} profile`);
  hit(`hardware ${hwModel}`);
  if (h.api.tier !== hwModel) hit('pressure below hardware at load');
  hitSplit(h.api);

  let state = { hw: h.api.hardwareTier, tier: h.api.tier };
  const frameWindow = [];
  events.forEach((ev, i) => {
    const where = `${base}, ${describeTierEvent(ev, i)}`;
    h.clock.wall += ev.advanceMs;
    if (ev.kind === 'native') h.api.applyNativeProfile(nativeReadingPayload(device, ev));
    else {
      for (const dt of ev.samples) {
        h.api.recordFrameMs(dt);
        if (!isFrameSample(dt) || frameWindow.push(dt) < 30) continue;
        hit(frameWindow.sort((a, b) => a - b)[28] > 45 ? 'slow frame window' : 'fast frame window');
        frameWindow.length = 0;
      }
    }
    assertTierInvariants(h, hwModel, where);
    if (ev.kind === 'native') {
      // The pressure tier still follows the readings: stepping down is immediate, stepping up may
      // wait for the cooldown.
      const cap = pressureCap(ev);
      const target = lowerTier(hwModel, cap);
      assert.ok(
        tierRank(h.api.tier) <= tierRank(target),
        `${where}: the pressure tier ${h.api.tier} is at most ${target} (${hwModel} hardware capped at ${cap})`,
      );
      const moved = tierRank(h.api.tier) - tierRank(state.tier);
      if (moved < 0) hit('native reading stepped the pressure tier down');
      else if (moved > 0) hit('native reading stepped the pressure tier up');
      else if (tierRank(state.tier) < tierRank(target)) hit('native reading kept a lower pressure tier (cooldown)');
    } else {
      assert.ok(tierRank(h.api.tier) <= tierRank(state.tier), `${where}: the watchdog never raises the pressure tier (${state.tier} -> ${h.api.tier})`);
      hit(h.api.tier !== state.tier ? 'watchdog stepped the pressure tier down' : 'watchdog burst without a change');
    }
    if (assertTierNotifications(h, state, ev.kind === 'native' ? 'native-profile' : 'frame-budget', where)) hit('listeners notified');
    hitSplit(h.api);
    state = { hw: h.api.hardwareTier, tier: h.api.tier };
  });
}

describe('fxcm sync fix properties', () => {
  describe('Property 1: FXCM bucket grid', () => {
    test('precondition: native timeframes and the New York reference', () => {
      assert.deepEqual([...NATIVE_TFS].sort(), Object.keys(TF_MINUTES).sort(), 'NATIVE_TFS lists every TF_MINUTES key');
      assert.deepEqual([...UTC_GRID_TFS, ...NY_GRID_TFS, ...CALENDAR_TFS], NATIVE_TFS);
      assert.equal(iso(nyDstTransitionMs(2026, 'spring')), '2026-03-08T07:00:00.000Z');
      assert.equal(iso(nyDstTransitionMs(2026, 'fall')), '2026-11-01T06:00:00.000Z');
      // Trading-day starts: winter, summer, and both sides of each DST weekend.
      const starts = [
        [Date.UTC(2026, 11, 22, 16, 30), '2026-12-21T22:00:00.000Z', 'winter'],
        [Date.UTC(2026, 11, 22, 22, 0), '2026-12-22T22:00:00.000Z', 'winter'],
        [Date.UTC(2026, 6, 14, 20, 59, 59, 999), '2026-07-13T21:00:00.000Z', 'summer'],
        [Date.UTC(2026, 2, 8, 20, 30), '2026-03-07T22:00:00.000Z', 'winter'],
        [Date.UTC(2026, 2, 8, 21, 0), '2026-03-08T21:00:00.000Z', 'summer'],
        [Date.UTC(2026, 10, 1, 21, 30), '2026-10-31T21:00:00.000Z', 'summer'],
        [Date.UTC(2026, 10, 1, 22, 0), '2026-11-01T22:00:00.000Z', 'winter'],
      ];
      for (const [ms, start, season] of starts) {
        assert.equal(iso(refTradingDayStart(ms)), start, `trading day of ${iso(ms)}`);
        assert.equal(nyGridSeason(refTradingDayStart(ms)), season, `season of the trading day of ${iso(ms)}`);
      }
    });

    test('DST weekends: the trading day keeps the grid of its 17:00 start and its last bucket ends at the next trading day', () => {
      // Distinct bucket starts for ticks every 30 minutes in [from, to).
      const buckets = (from, to, tf) => {
        const out = [];
        for (let ms = from; ms < to; ms += 30 * 60_000) {
          const b = fxcmBucketTime(ms, tf);
          if (out.at(-1) !== b) out.push(b);
        }
        return out.map(b => iso(b).slice(5, 13));
      };
      // Spring 2026: Sat 7 Mar 22:00 UTC (17:00 EST) to Sun 8 Mar 21:00 UTC (17:00 EDT), then the
      // Monday trading day on the summer grid.
      const spring = Date.UTC(2026, 2, 7, 22);
      assert.deepEqual(buckets(spring, spring + 27 * H, '240'), [
        '03-07T22', '03-08T02', '03-08T06', '03-08T10', '03-08T14', '03-08T18', '03-08T21',
      ]);
      assert.deepEqual(buckets(spring, spring + 25 * H, '120'), [
        '03-07T22', '03-08T00', '03-08T02', '03-08T04', '03-08T06', '03-08T08', '03-08T10',
        '03-08T12', '03-08T14', '03-08T16', '03-08T18', '03-08T20', '03-08T21',
      ]);
      // Fall 2026: Sat 31 Oct 21:00 UTC (17:00 EDT) to Sun 1 Nov 22:00 UTC (17:00 EST), then the
      // Monday trading day on the winter grid.
      const fall = Date.UTC(2026, 9, 31, 21);
      assert.deepEqual(buckets(fall, fall + 29 * H, '240'), [
        '10-31T21', '11-01T01', '11-01T05', '11-01T09', '11-01T13', '11-01T17', '11-01T21', '11-01T22',
      ]);
      assert.deepEqual(buckets(fall, fall + 27 * H, '120'), [
        '10-31T21', '10-31T23', '11-01T01', '11-01T03', '11-01T05', '11-01T07', '11-01T09',
        '11-01T11', '11-01T13', '11-01T15', '11-01T17', '11-01T19', '11-01T21', '11-01T22',
      ]);
    });

    // **Validates: Requirements 2.1, 2.3, 3.2, 3.3**
    test('fxcmBucketTime: intraday buckets contain the tick, 1m–1h stay on the UTC grid, 2H/4H on the New York 17:00 grid, D/W/M match legacy', () => {
      fc.assert(fc.property(bucketTimestamp, assertBucketGrid), { numRuns: BUCKET_RUNS });
    });
  });

  describe('Property 2: Server forming bars stay on grid and monotonic', () => {
    let staged;
    before(async () => { staged = await stageServer(); });
    after(() => staged?.cleanup());

    // candle-db uses Date.now() for the tick age and setTimeout for the 1.5 s forming flush; the
    // mocked clock makes both follow the tick times.
    const mockClock = (t, now) => t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });

    test('precondition: FORMING_TFS is candle-db LIVE_TFS, and generated series are official and on the grid', () => {
      const src = readFileSync(new URL('../../azure-fxcm/candle-db.mjs', import.meta.url), 'utf8');
      const m = /const LIVE_TFS = \[([^\]]*)\]/.exec(src);
      assert.ok(m, 'LIVE_TFS is declared in candle-db.mjs');
      assert.deepEqual(m[1].split(',').map(s => s.trim().replace(/^'|'$/g, '')), [...FORMING_TFS]);
      fc.assert(
        fc.property(formingCase, c => {
          const rows = buildHydratedSeries(c);
          rows.forEach((b, i) => {
            assert.equal(fxcmBucketTime(b.time, c.tf), b.time, `${c.tf} row ${iso(b.time)} on the grid`);
            if (i) assert.ok(b.time > rows[i - 1].time, `${c.tf} row ${iso(b.time)} after ${iso(rows[i - 1].time)}`);
            assert.ok(b.volume > 0 && b.low > 0 && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close), 'official, valid OHLC');
          });
          const ticks = buildTicks(c, rows.at(-1).time);
          ticks.forEach((k, i) => i && assert.ok(k.time > ticks[i - 1].time, 'tick times strictly increase'));
        }),
        { numRuns: NUM_RUNS },
      );
    });

    test('examples: winter 4H keeps the 14:00 bucket for a 16:30 tick, rolls at 18:00 and 22:00, and reads flushed rows back', t => {
      const utc = (d, h, mi = 0, s = 0) => Date.UTC(2026, 11, d, h, mi, s);
      mockClock(t, utc(22, 16, 29, 59));
      const db = staged.openDb();
      try {
        db.putBars('XAUUSD', '240', [
          { time: utc(22, 10), open: 2650, high: 2655, low: 2648, close: 2652, volume: 1200 },
          { time: utc(22, 14), open: 2652, high: 2654, low: 2650.5, close: 2653, volume: 900 },
        ]);
        const show = () => db.getBars('XAUUSD', '240').map(b => [iso(b.time).slice(5, 16), b.open, b.high, b.low, b.close, b.volume]);
        const tickAt = (ms, bid) => { t.mock.timers.tick(ms - Date.now()); db.onTick('XAUUSD', ms, bid); };

        tickAt(utc(22, 16, 30), 2655.5);
        assert.deepEqual(show(), [
          ['12-22T10:00', 2650, 2655, 2648, 2652, 1200],
          ['12-22T14:00', 2652, 2655.5, 2650.5, 2655.5, 900],
        ]);
        tickAt(utc(22, 17, 59, 58), 2649.9);
        tickAt(utc(22, 18, 0, 1), 2650.4);
        tickAt(utc(22, 22), 2651);
        assert.deepEqual(show(), [
          ['12-22T10:00', 2650, 2655, 2648, 2652, 1200],
          ['12-22T14:00', 2652, 2655.5, 2649.9, 2649.9, 900],
          ['12-22T18:00', 2649.9, 2650.4, 2649.9, 2650.4, 0],
          ['12-22T22:00', 2650.4, 2651, 2650.4, 2651, 0],
        ]);
      } finally {
        db.close();
      }
    });

    test('examples: across the spring DST weekend 4H rolls 14:00 -> 18:00 (3 h) -> 21:00 -> Monday 01:00', t => {
      const utc = (d, h, mi = 0) => Date.UTC(2026, 2, d, h, mi);
      mockClock(t, utc(8, 14, 59));
      const db = staged.openDb();
      try {
        db.putBars('BTCUSD', '240', [{ time: utc(8, 14), open: 46000, high: 46010, low: 45990, close: 46005, volume: 50 }]);
        const tickAt = (ms, bid) => { t.mock.timers.tick(ms - Date.now()); db.onTick('BTCUSD', ms, bid); };
        tickAt(utc(8, 18, 30), 46012);
        tickAt(utc(8, 21) + 5_000, 46001);
        tickAt(utc(9, 1, 10), 46020);
        assert.deepEqual(db.getBars('BTCUSD', '240').map(b => [iso(b.time).slice(5, 16), b.open, b.high, b.low, b.close, b.volume]), [
          ['03-08T14:00', 46000, 46010, 45990, 46005, 50],
          ['03-08T18:00', 46005, 46012, 46005, 46012, 0],
          ['03-08T21:00', 46012, 46012, 46001, 46001, 0],
          ['03-09T01:00', 46001, 46020, 46001, 46020, 0],
        ]);
      } finally {
        db.close();
      }
    });

    // **Validates: Requirements 2.1, 3.4**
    test('candle-db onTick: forming bars sit on the FXCM grid; in one bucket high never falls, low never rises, close is the last bid, volume never falls; a closed bar is stored with its last bid', t => {
      mockClock(t, MIN_MS);
      fc.assert(fc.property(formingCase, c => runFormingCase(staged, t.mock.timers, c)), { numRuns: NUM_RUNS });
    });
  });

  describe('Property 3: Provisional rows are re-anchored, official rows are untouched', () => {
    let staged;
    before(async () => { staged = await stageServer(); });
    after(() => staged?.cleanup());

    test('precondition: the staged canonical-bars classifies the generator symbols the same way', () => {
      for (const s of FXCM_SYMBOLS) assert.equal(staged.canonicalBars.isEquitySymbol(s), false, `${s} is not an equity CFD`);
      for (const s of EQUITY_SYMBOLS) assert.equal(staged.canonicalBars.isEquitySymbol(s), true, `${s} is an equity CFD`);
      assert.equal(typeof staged.candleDb.reanchorProvisional, 'function', 'candle-db exports reanchorProvisional');
    });

    test('examples: chains of 2 to 4 provisional 4H rows open at the re-anchored predecessor close; the server only widens', () => {
      const { reanchorProvisional } = staged.candleDb;
      // XAUUSD 4H on the winter New York grid, Tue 22 Dec 2026: official 06:00, provisional 10:00,
      // 14:00, 18:00 and 22:00 (the next trading day, still contiguous).
      const at = h => Date.UTC(2026, 11, 22, h);
      const rows = [
        { time: at(6), open: 1999.4, high: 2001.6, low: 1998.9, close: 2001, volume: 4210 },
        // Stale open 2004 sets the high on its own; the server keeps it (widening only).
        { time: at(10), open: 2004, high: 2004, low: 2002, close: 2002.5, volume: 0 },
        { time: at(14), open: 2002.9, high: 2003.2, low: 2001.8, close: 2002, volume: 0 },
        // Already opens at the 14:00 close.
        { time: at(18), open: 2002, high: 2002.6, low: 2001.5, close: 2001.7, volume: 0 },
        { time: at(22), open: 2000.9, high: 2001.2, low: 2000.1, close: 2000.4, volume: 0 },
      ];
      for (const r of rows) assert.equal(fxcmBucketTime(r.time, '240'), r.time, `precondition: ${iso(r.time)} on the 4H grid`);
      const expected = [
        rows[0],
        { time: at(10), open: 2001, high: 2004, low: 2001, close: 2002.5, volume: 0 },
        { time: at(14), open: 2002.5, high: 2003.2, low: 2001.8, close: 2002, volume: 0 },
        rows[3],
        { time: at(22), open: 2001.7, high: 2001.7, low: 2000.1, close: 2000.4, volume: 0 },
      ];
      for (let n = 2; n <= 4; n++) {
        const input = rows.slice(0, 1 + n);
        const before = structuredClone(input);
        const out = reanchorProvisional(input, '240', 'XAUUSD');
        assert.deepEqual(input, before, `chain of ${n}: input not mutated`);
        assert.deepEqual(out, expected.slice(0, 1 + n), `chain of ${n}`);
        assert.equal(out[0], input[0], `chain of ${n}: the official row is the same object`);
        for (let i = 2; i <= n; i++) {
          assert.equal(out[i].open, out[i - 1].close, `chain of ${n}: row ${i} opens at the re-anchored predecessor close`);
          assert.equal(out[i].open, input[i - 1].close, `chain of ${n}: which is also the input predecessor close`);
        }
      }
    });

    test('examples: the first row and rows after a gap keep their open; D and W are always contiguous, M needs the next month', () => {
      const { reanchorProvisional } = staged.candleDb;
      const bar = (time, open, high, low, close, volume) => ({ time, open, high, low, close, volume });
      // USOIL 1m: provisional first row, official, contiguous provisional, a provisional row three
      // steps later (gap), then a provisional row contiguous with the gap row.
      const m = mi => Date.UTC(2026, 11, 22, 18, mi);
      const oneMin = [
        bar(m(20), 82.57, 82.582, 82.568, 82.58, 0),
        bar(m(21), 82.58, 82.596, 82.578, 82.59, 29),
        bar(m(22), 82.595, 82.598, 82.593, 82.593, 0),
        bar(m(25), 82.61, 82.612, 82.598, 82.6, 0),
        bar(m(26), 82.605, 82.607, 82.601, 82.602, 0),
      ];
      const out = reanchorProvisional(oneMin, '1', 'USOIL');
      assert.equal(out[0], oneMin[0], 'the first row is the same object');
      assert.equal(out[1], oneMin[1], 'the official row is the same object');
      assert.deepEqual(out[2], { ...oneMin[2], open: 82.59, low: 82.59 }, 'the contiguous provisional row opens at 82.59');
      assert.equal(out[3], oneMin[3], 'the row after the 3-step gap is the same object');
      assert.deepEqual(out[4], { ...oneMin[4], open: 82.6, low: 82.6 }, 'the next row opens at the unchanged gap row close');

      // D: Friday 18 Dec 2026, then Monday 21 Dec (trading day from Sun 20 Dec 22:00 UTC).
      const fri = fxcmBucketTime(Date.UTC(2026, 11, 18, 12), 'D');
      const mon = fxcmBucketTime(Date.UTC(2026, 11, 21, 12), 'D');
      assert.deepEqual([iso(fri), iso(mon)], ['2026-12-17T22:00:00.000Z', '2026-12-20T22:00:00.000Z']);
      const daily = [bar(fri, 2640, 2652, 2638, 2650, 9000), bar(mon, 2655, 2657, 2651, 2652, 0)];
      assert.deepEqual(reanchorProvisional(daily, 'D', 'XAUUSD')[1], { ...daily[1], open: 2650, low: 2650 }, 'D: the Monday row opens at the Friday close');
      // W: two weeks apart is still contiguous.
      const w1 = fxcmBucketTime(Date.UTC(2026, 11, 2), 'W');
      const w3 = fxcmBucketTime(Date.UTC(2026, 11, 16), 'W');
      const weekly = [bar(w1, 1.051, 1.0525, 1.0482, 1.049, 70000), bar(w3, 1.052, 1.0541, 1.0515, 1.0535, 0)];
      assert.deepEqual(reanchorProvisional(weekly, 'W', 'EURUSD')[1], { ...weekly[1], open: 1.049, low: 1.049 }, 'W: opens at the previous weekly close');
      // M: September official, November provisional (October missing), December provisional.
      const [sep, nov, dec] = [8, 10, 11].map(mo => fxcmBucketTime(Date.UTC(2026, mo, 15), 'M'));
      assert.deepEqual([sep, nov, dec].map(iso), ['2026-08-31T21:00:00.000Z', '2026-10-31T21:00:00.000Z', '2026-11-30T22:00:00.000Z']);
      const monthly = [bar(sep, 70, 73, 69, 72, 500000), bar(nov, 74, 75, 72.5, 73, 0), bar(dec, 72.5, 72.9, 70.8, 71, 0)];
      const outM = reanchorProvisional(monthly, 'M', 'USOIL');
      assert.equal(outM[1], monthly[1], 'M: November after a missing October keeps its open');
      assert.deepEqual(outM[2], { ...monthly[2], open: 73, high: 73 }, 'M: December opens at the November close');
      // Equity CFDs: every row as it is, also volume-0 rows.
      const outEq = reanchorProvisional(oneMin, '1', 'AAPL.US');
      assert.notEqual(outEq, oneMin);
      oneMin.forEach((r, i) => assert.equal(outEq[i], r, `equity row ${i} is the same object`));
    });

    test('example: getBars re-anchors a stored provisional row on read after FXCM revises the previous close; the stored row keeps its tick open', t => {
      // The 1m 18:22 bar is built from ticks, closed and written to SQLite by the rollover; later
      // PriceHistoryAPI revises the 18:21 close. E2 (exploration) covers the in-memory forming bar;
      // this covers a stored closed provisional row and the historical read (to > 0).
      const utc = (mi, s = 0) => Date.UTC(2026, 11, 22, 18, mi, s);
      t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: utc(21, 30) });
      const file = path.join(staged.dir, 'p3-read.db');
      const db = staged.candleDb.createCandleDB(file);
      const tickAt = (ms, bid) => { t.mock.timers.tick(ms - Date.now()); db.onTick('USOIL', ms, bid); };
      const official20 = { time: utc(20), open: 82.57, high: 82.59, low: 82.565, close: 82.585, volume: 37 };
      try {
        db.putBars('USOIL', '1', [official20, { time: utc(21), open: 82.585, high: 82.596, low: 82.58, close: 82.592, volume: 12 }]);
        tickAt(utc(21, 40), 82.595);
        tickAt(utc(22, 3), 82.598); // rolls 18:22 at 82.595
        tickAt(utc(22, 20), 82.593);
        tickAt(utc(23, 2), 82.6); // rolls 18:23; 18:22 is stored with open 82.595
        const revised = { time: utc(21), open: 82.585, high: 82.596, low: 82.58, close: 82.59, volume: 29 };
        db.putBars('USOIL', '1', [official20, revised]);

        const served22 = { time: utc(22), open: 82.59, high: 82.598, low: 82.59, close: 82.593, volume: 0 };
        assert.deepEqual(db.getBars('USOIL', '1').map(plainBar), [
          official20,
          revised,
          served22,
          { time: utc(23), open: 82.593, high: 82.6, low: 82.593, close: 82.6, volume: 0 },
        ]);
        assert.deepEqual(db.getBars('USOIL', '1', utc(22), 300).map(plainBar), [official20, revised, served22], 'historical reads are re-anchored too');
      } finally {
        db.close();
      }
      const raw = new DatabaseSync(file, { readOnly: true });
      try {
        const row = raw.prepare('SELECT time, open, high, low, close, volume FROM bars WHERE symbol = ? AND tf = ? AND time = ?').get('USOIL', '1', utc(22));
        assert.deepEqual(plainBar(row), { time: utc(22), open: 82.595, high: 82.598, low: 82.593, close: 82.593, volume: 0 }, 'SQLite keeps the tick-built row; re-anchoring happens on read');
      } finally {
        raw.close();
      }
    });

    // **Validates: Requirements 2.2, 3.1, 3.8**
    test('reanchorProvisional: same length and times; official and equity rows untouched; contiguous provisional rows open at the re-anchored predecessor close with high/low widened; first and after-gap rows unchanged', () => {
      const reanchor = staged.candleDb.reanchorProvisional;
      const seen = newReanchorCoverage();
      fc.assert(
        fc.property(reanchorCase, c =>
          assertReanchor(reanchor, buildReadRows(c), c.tf, c.symbol, EQUITY_SYMBOLS.includes(c.symbol), seen)),
        { numRuns: NUM_RUNS },
      );
      const { chainLens, ...counts } = seen;
      for (const [clause, n] of Object.entries(counts)) assert.ok(n > 0, `coverage: the generator exercised "${clause}" (${n})`);
      assert.deepEqual([...chainLens].sort(), [2, 3, 4], 'coverage: chains of 2, 3 and 4 contiguous provisional rows');
    });
  });

  describe('Property 4: Heal aggregation uses the FXCM grid and full periods', () => {
    test('precondition: heal pairs come from LOWER_HEAL_CHAIN, lower timeframes are on the UTC grid', () => {
      assert.deepEqual([...new Set(HEAL_PAIRS.map(p => p.tf))].filter(tf => NY_GRID_TFS.includes(tf)).sort(), ['120', '240']);
      for (const { tf, lowerTf } of HEAL_PAIRS) {
        assert.ok(UTC_GRID_TFS.includes(lowerTf), `lower ${lowerTf} of ${tf} is on the UTC grid`);
        assert.ok(TF_MINUTES[tf] > TF_MINUTES[lowerTf] && TF_MINUTES[tf] % TF_MINUTES[lowerTf] === 0, `${lowerTf} divides ${tf}`);
      }
    });

    test('examples: the partial first 4H bucket is dropped, the DST weekend 4H bucket ends at the next trading day', () => {
      const hourly = (from, n) =>
        Array.from({ length: n }, (_, i) => ({ time: from + i * H, open: 100 + i, high: 101 + i, low: 99.5 + i, close: 100.5 + i, volume: i }));
      const show = bars => bars.map(b => [iso(b.time).slice(5, 16), b.open, b.high, b.low, b.close, b.volume]);
      // Winter Tuesday 22 Dec 2026, 1h bars 15:00–23:00 UTC: the 14:00 bucket lacks its 14:00 hour.
      assert.deepEqual(show(aggregateBarsIntoTf(hourly(Date.UTC(2026, 11, 22, 15), 9), '240')), [
        ['12-22T18:00', 103, 107, 102.5, 106.5, 18],
        ['12-22T22:00', 107, 109, 106.5, 108.5, 15],
      ]);
      // Spring DST Sunday 8 Mar 2026, 1h bars 18:00–22:00 UTC: the weekend trading day (winter grid)
      // ends at 21:00 UTC, so its 18:00 bucket holds three hours and 21:00 opens Monday (summer grid).
      assert.deepEqual(show(aggregateBarsIntoTf(hourly(Date.UTC(2026, 2, 8, 18), 5), '240')), [
        ['03-08T18:00', 100, 103, 99.5, 102.5, 3],
        ['03-08T21:00', 103, 105, 102.5, 104.5, 7],
      ]);
    });

    // **Validates: Requirements 2.3**
    test('aggregateBarsIntoTf: every heal bucket is on the FXCM grid, starts at or after the window, and folds its lower bars', () => {
      fc.assert(
        fc.property(healCase, c => assertHealAggregation(c.tf, c.lowerTf, buildLowerWindow(c))),
        { numRuns: NUM_RUNS },
      );
    });
  });

  describe('Property 5: Live open selection', () => {
    let pure;
    before(async () => { pure = (await createFxcmHarness({ now: LIVE_NOW })).pure; });

    test('precondition: the helpers are exposed; generated bars are on the FXCM grid with valid OHLC and instrument decimals', () => {
      for (const name of ['startLiveBar', 'chooseLiveOpen', 'reconcileLiveBar']) {
        assert.equal(typeof pure?.[name], 'function', `window.__ncFxcmPure.${name}`);
      }
      // The contiguity model: one missing 1m bar still connects, two do not; D Friday -> Monday does.
      const m = Date.UTC(2026, 11, 22, 18, 20);
      assert.equal(liveContiguous({ time: m - 2 * 60_000 }, { time: m }, liveStep('1')), true);
      assert.equal(liveContiguous({ time: m - 3 * 60_000 }, { time: m }, liveStep('1')), false);
      assert.equal(liveContiguous({ time: m - 3 * DAY }, { time: m }, liveStep('D')), true);
      assert.equal(liveContiguous({ time: m }, { time: m }, liveStep('D')), false, 'a closed bar is older');
      fc.assert(
        fc.property(reconcileCase, startCase, (rc, sc) => {
          const k = buildReconcileCase(rc);
          assertLiveBarShape(k.cur, k.tf, k.inst, 'cur');
          assertLiveBarShape(k.latest, k.tf, k.inst, 'latest');
          assert.equal(k.latest.time, k.cur.time, 'latest has the forming bar time');
          assert.equal(k.latest.volume > 0, rc.latest.official, 'latest volume matches official/provisional');
          if (k.closedPrev) {
            assertLiveBarShape(k.closedPrev, k.tf, k.inst, 'closedPrev');
            assert.ok(k.closedPrev.time < k.cur.time, `closedPrev ${iso(k.closedPrev.time)} is older than cur ${iso(k.cur.time)}`);
          }
          const s = buildStartCase(sc);
          assertLiveBarShape(s.prev, s.tf, s.inst, 'prev');
          assert.equal(fxcmBucketTime(s.time, s.tf), s.time, 'the new bucket time is on the grid');
          assert.ok(s.prev.time < s.time, 'prev is older than the new bucket');
          assert.ok(Number.isFinite(s.bid) && s.bid > 0, `bid ${s.bid} is a positive price`);
        }),
        { numRuns: NUM_RUNS },
      );
    });

    // **Validates: Requirements 2.4, 2.6**
    test('startLiveBar: a client-built live bar opens at prev.close, high and low include the bid, close is the bid, volume 0', () => {
      const seen = { 'bid above prev.close': 0, 'bid below prev.close': 0, 'bid equal to prev.close': 0, 'official prev': 0, 'provisional prev': 0, 'flagged prev': 0 };
      fc.assert(
        fc.property(startCase, c => {
          const { tf, time, prev, bid } = buildStartCase(c);
          const before = structuredClone(prev);
          const out = plain(pure.startLiveBar(prev, bid, time));
          assert.deepEqual(
            out,
            { time, open: before.close, high: Math.max(before.close, bid), low: Math.min(before.close, bid), close: bid, volume: 0 },
            `${c.inst.symbol} ${tf} ${iso(time)}: prev ${showLive(before)}, bid ${bid}`,
          );
          seen[bid > before.close ? 'bid above prev.close' : bid < before.close ? 'bid below prev.close' : 'bid equal to prev.close']++;
          seen[before.volume > 0 ? 'official prev' : 'provisional prev']++;
          if (c.prevFlag) seen['flagged prev']++;
        }),
        { numRuns: NUM_RUNS },
      );
      for (const [clause, n] of Object.entries(seen)) assert.ok(n > 0, `coverage: the generator exercised "${clause}" (${n})`);
    });

    test('startLiveBar without a usable prev.close (no bar, close absent or not finite) opens at the bid', () => {
      fc.assert(
        fc.property(noPrevCloseCase, c => {
          const { tf, time, prev, bid } = buildNoPrevCloseCase(c);
          assert.deepEqual(
            plain(pure.startLiveBar(prev, bid, time)),
            { time, open: bid, high: bid, low: bid, close: bid, volume: 0 },
            `${c.inst.symbol} ${tf} ${iso(time)}: prev ${showLive(prev)}, bid ${bid}`,
          );
        }),
        { numRuns: NUM_RUNS },
      );
    });

    test('startLiveBar returns null when the bid or the time is not a finite number', () => {
      fc.assert(
        fc.property(nonFiniteStartCase, c => {
          const grid = fxcmBucketTime(c.anchor, c.tf);
          const ref = liveRefTicks(c.inst, c.level);
          const prev = c.prev && liveBar(c.inst, ref, c.prev, bucketsBack(grid, c.tf, 1), 0);
          const bid = c.which === 'time' ? livePx(c.inst, moveTicks(ref, c.bid)) : c.badBid;
          const time = c.which === 'bid' ? grid : c.badTime;
          assert.equal(pure.startLiveBar(prev, bid, time), null, `bid ${bid}, time ${time}, prev ${showLive(prev)}`);
        }),
        { numRuns: NUM_RUNS },
      );
    });

    // **Validates: Requirements 2.4, 2.6**
    test('chooseLiveOpen / reconcileLiveBar: official server open, else the contiguous official previous close, else the shown open; client close kept, extremes widened, larger volume', () => {
      const seen = newLiveCoverage();
      fc.assert(fc.property(reconcileCase, c => assertLiveReconcile(pure, buildReconcileCase(c), seen)), { numRuns: NUM_RUNS });
      for (const [clause, n] of Object.entries(seen)) assert.ok(n > 0, `coverage: the generator exercised "${clause}" (${n})`);
    });

    test('equity option: equity bars are never provisional, so a volume-0 server bar decides the open; without the option it does not', () => {
      fc.assert(
        fc.property(reconcileCase, c => {
          const k = buildReconcileCase({ ...c, equity: true, latest: { ...c.latest, official: false } });
          const where = `${k.inst.symbol} ${k.tf}: cur ${showLive(k.cur)}, latest ${showLive(k.latest)}, closedPrev ${showLive(k.closedPrev)}`;
          assert.equal(k.latest.volume, 0, 'precondition: the server bar has volume 0');
          assert.equal(pure.chooseLiveOpen(k.cur, k.latest, k.closedPrev, k.step, { equity: true }), k.latest.open, `${where}: equity takes the server open`);
          assert.equal(plain(pure.reconcileLiveBar(k.cur, k.latest, k.closedPrev, k.step, { equity: true })).open, k.latest.open, `${where}: equity reconcile takes the server open`);
          const plainWant = liveOpenModel({ ...k, equity: false });
          assert.notEqual(plainWant.from, 'official server open', 'precondition: without the option the server bar is provisional');
          assert.equal(pure.chooseLiveOpen(k.cur, k.latest, k.closedPrev, k.step), plainWant.open, `${where}: without the option the ${plainWant.from} wins`);
        }),
        { numRuns: NUM_RUNS },
      );
    });
  });

  describe('Property 6: Closed-bar patches are applied in place', () => {
    let pure;
    before(async () => { pure = (await createFxcmHarness({ now: LIVE_NOW })).pure; });
    const checkCoverage = seen => {
      for (const [clause, n] of Object.entries(seen)) assert.ok(n > 0, `coverage: the generator exercised "${clause}" (${n})`);
    };

    test('precondition: the helper is exposed; generated series, patches and ignored patches have the intended shape', () => {
      assert.equal(typeof pure?.patchClosedBars, 'function', 'window.__ncFxcmPure.patchClosedBars');
      fc.assert(
        fc.property(patchCase, c => {
          const k = buildPatchCase(c);
          const { bars, patches, ignored } = k;
          bars.forEach((b, i) => {
            assertLiveBarShape(b, k.tf, k.inst, `bar ${i}`);
            if (i) assert.ok(b.time > bars[i - 1].time, `bar ${i} ${iso(b.time)} after ${iso(bars[i - 1].time)}`);
          });
          const closed = new Set(bars.slice(0, -1).map(b => b.time));
          const seenTimes = new Set();
          for (const p of patches) {
            assert.ok(closed.has(p.time), `patch ${iso(p.time)} is a closed bar time`);
            assert.ok(!seenTimes.has(p.time), `patch ${iso(p.time)} is the only patch for its time`);
            seenTimes.add(p.time);
          }
          for (const p of ignored) assert.ok(!closed.has(p.time), `ignored patch ${iso(p.time)} is not a closed bar time`);
          for (const p of [...patches, ...ignored]) {
            assert.ok(p.volume > 0 && Number.isInteger(p.volume), `patch ${showLive(p)} is official`);
            assert.ok(p.low > 0 && p.low <= Math.min(p.open, p.close) && p.high >= Math.max(p.open, p.close), `patch ${showLive(p)} has valid OHLC`);
          }
          assert.equal(k.all.length, patches.length + ignored.length, 'all = valid + ignored');
        }),
        { numRuns: NUM_RUNS },
      );
    });

    // **Validates: Requirements 2.5, 3.1, 3.4**
    test('patchClosedBars: same length and times, patched bars equal the official patch, only a provisional successor opens at the patch close, input not mutated, ignored patches change nothing', () => {
      const seen = newPatchCoverage([
        'patch equal to the shown bar',
        'patch replaced a provisional bar',
        'patch replaced an official bar',
        'patch with the shown prices replaced a provisional bar',
        'patch with the shown prices and volume replaced a flagged bar',
        'patch with the shown prices and another volume replaced an official bar',
        'patched bar right after a patched bar',
        'provisional successor re-anchored',
        'provisional successor already at the patched close',
        'provisional successor high or low widened',
        'forming bar re-anchored',
        'flagged provisional successor re-anchored',
        'official successor left alone',
        ...IGNORED_PATCH_KINDS.map(kind => `ignored patch: ${kind}`),
        'calendar timeframe (D/W/M)',
        'New York grid timeframe (2H/4H)',
      ]);
      fc.assert(
        fc.property(patchCase, c => {
          const k = buildPatchCase(c);
          assertClosedPatches(pure, k, { opts: k.plainOpts }, seen);
        }),
        { numRuns: NUM_RUNS },
      );
      checkCoverage(seen);
    });

    // **Validates: Requirements 2.5, 3.1, 3.4**
    test('half-tick rule (production opts): a bar within half a tick of its patched or re-anchored values keeps the shown values; a volume or flag difference still applies the patch', () => {
      const seen = newPatchCoverage([
        'patch within half a tick, shown bar kept',
        'patch within half a tick but another volume or a flag, applied',
        'patch replaced a provisional bar',
        'patch replaced an official bar',
        'provisional successor re-anchored',
        'successor within half a tick of its re-anchored values, kept',
        'successor re-anchored to a kept shown close',
        'official successor left alone',
      ]);
      fc.assert(
        fc.property(patchCase, fc.boolean(), (c, withEquityFalse) => {
          const k = buildPatchCase(c);
          const opts = withEquityFalse ? { halfTick: k.halfTick, equity: false } : { halfTick: k.halfTick };
          assertClosedPatches(pure, k, { opts, halfTick: k.halfTick }, seen);
        }),
        { numRuns: NUM_RUNS },
      );
      checkCoverage(seen);
    });

    // Equity CFDs are excluded from provisional handling (Requirement 3.8), so the successor clause
    // never applies to them.
    // **Validates: Requirements 2.5, 3.1, 3.4**
    test('equity option: equity bars are never provisional, so every unpatched bar equals the input, also a volume-0 bar after a patched bar', () => {
      const seen = newPatchCoverage([
        'patch replaced a provisional bar',
        'patch replaced an official bar',
        'equity volume-0 successor left alone',
        'official successor left alone',
      ]);
      fc.assert(
        fc.property(patchCase, c => {
          const k = buildPatchCase(c);
          const opts = c.halfTickOn ? { equity: true, halfTick: k.halfTick } : { equity: true };
          assertClosedPatches(pure, k, { opts, halfTick: c.halfTickOn ? k.halfTick : 0, equity: true }, seen);
        }),
        { numRuns: NUM_RUNS },
      );
      checkCoverage(seen);
    });

    // Idempotence is not a separate design property: it follows from the Property 6 clauses. On the
    // second pass every patched bar already equals its patch (or is within half a tick of it), and
    // every provisional successor already opens at that close with high and low that include it.
    // **Validates: Requirements 2.5, 3.1, 3.4**
    test('idempotent: patching the patched series again with the same patches changes nothing', () => {
      const seen = { 'first pass changed the series': 0, 'no options': 0, 'production half tick': 0, 'equity option': 0 };
      fc.assert(
        fc.property(patchCase, fc.constantFrom('no options', 'production half tick', 'equity option'), (c, mode) => {
          const k = buildPatchCase(c);
          const opts = mode === 'no options' ? k.plainOpts : mode === 'production half tick' ? { halfTick: k.halfTick } : { equity: true };
          const first = pure.patchClosedBars(k.bars, k.all, opts);
          const once = plain(first.bars);
          const second = pure.patchClosedBars(first.bars, k.all, opts);
          const where = `${k.inst.symbol} ${k.tf} (${mode}), ${k.bars.length} bars from ${iso(k.bars[0].time)}`;
          assert.deepEqual(plain(second.bars), once, `${where}: the second pass returns the first result`);
          assert.equal(second.changed, false, `${where}: the second pass reports no change`);
          assert.deepEqual(plain(first.bars), once, `${where}: the second pass does not mutate the first result`);
          if (first.changed) seen['first pass changed the series']++;
          seen[mode]++;
        }),
        { numRuns: NUM_RUNS },
      );
      checkCoverage(seen);
    });
  });

  describe('Property 7: Only the settled prefix is stored', () => {
    test('precondition: the symbol lists cover every equity suffix and no FXCM symbol is an equity', () => {
      assert.ok(EQUITY_SUFFIXES.length >= 12, `isEquitySymbol suffixes read from its source: ${EQUITY_SUFFIXES.join(',')}`);
      for (const suffix of EQUITY_SUFFIXES) {
        assert.ok(EQUITY_SYMBOLS.some(s => s.toUpperCase().endsWith('.' + suffix)), `an equity symbol ends in .${suffix}`);
      }
      for (const s of EQUITY_SYMBOLS) assert.equal(isEquitySymbol(s), true, `${s} is an equity CFD`);
      for (const s of FXCM_SYMBOLS) assert.equal(isEquitySymbol(s), false, `${s} is not an equity CFD`);
    });

    test('examples: empty input, a single row, all provisional, no provisional, a provisional second-to-last row (E7)', () => {
      // XAUUSD 4H on the winter New York grid, Tue 22 Dec 2026: 02:00–18:00 UTC closed, 22:00 forming.
      const t0 = Date.UTC(2026, 11, 22, 2);
      const at = i => t0 + i * 4 * H;
      const bar = (i, volume) => ({ time: at(i), open: 2000 + i, high: 2001 + i, low: 1999 + i, close: 2000.5 + i, volume });
      const series = volumes => volumes.map((v, i) => bar(i, v));
      assert.equal(iso(at(5)), '2026-12-22T22:00:00.000Z');
      for (let i = 0; i < 6; i++) assert.equal(fxcmBucketTime(at(i), '240'), at(i), `precondition: ${iso(at(i))} on the 4H grid`);

      // Empty input: Property 7 has no last row and no rows[s.length] to bound `end`, so it does not
      // apply; the generator never produces it. settledPrefix returns { rows: [], end: 0 }, and
      // nothing is stored: history-reader returns before storing an empty response, and
      // historyRanges.put ignores empty rows.
      assert.deepEqual(settledPrefix([], '240', 'XAUUSD'), { rows: [], end: 0 });
      assert.deepEqual(settledPrefix([], '240', 'AAPL.US'), { rows: [], end: 0 });

      // A single row is the forming row: nothing is settled, end is just before it.
      for (const [symbol, volume] of [['XAUUSD', 0], ['XAUUSD', 9], ['AAPL.US', 0]]) {
        assert.deepEqual(settledPrefix(series([volume]), '240', symbol), { rows: [], end: t0 - 1 }, `single ${symbol} row, volume ${volume}`);
      }

      // All provisional: nothing is settled for FXCM; equity CFDs keep rows.slice(0, -1).
      const allProv = series([0, 0, 0, 0, 0, 0]);
      assert.deepEqual(settledPrefix(allProv, '240', 'XAUUSD'), { rows: [], end: t0 - 1 });
      assert.deepEqual(settledPrefix(allProv, '240', 'AAPL.US'), { rows: allProv.slice(0, -1), end: at(5) - 1 });

      // No provisional closed row: every row but the forming one, as today, whatever the forming
      // row's volume.
      for (const forming of [0, 7]) {
        const rows = series([11, 12, 13, 14, 15, forming]);
        assert.deepEqual(settledPrefix(rows, '240', 'XAUUSD'), { rows: rows.slice(0, -1), end: at(5) - 1 }, `forming volume ${forming}`);
      }

      // E7: the 18:00 row closed but FXCM has not confirmed it (volume 0). Stop before it.
      const e7 = series([11, 12, 13, 14, 0, 0]);
      assert.deepEqual(settledPrefix(e7, '240', 'XAUUSD'), { rows: e7.slice(0, 4), end: Date.UTC(2026, 11, 22, 18) - 1 });
      assert.deepEqual(settledPrefix(e7, '240', 'SAP.DE'), { rows: e7.slice(0, -1), end: at(5) - 1 });

      // A provisional row in the middle ends the prefix even when later rows are official.
      const mid = series([11, 0, 13, 14, 15, 0]);
      assert.deepEqual(settledPrefix(mid, '240', 'EURUSD'), { rows: mid.slice(0, 1), end: at(1) - 1 });
    });

    // **Validates: Requirements 2.7, 3.8**
    test('settledPrefix: a maximal prefix without the forming row and without provisional rows, end before the first row left out; equities unchanged', () => {
      fc.assert(
        fc.property(settleCase, c => assertSettledPrefix(buildLiveResponse(c), c.tf, c.symbol, EQUITY_SYMBOLS.includes(c.symbol))),
        { numRuns: NUM_RUNS },
      );
    });
  });

  describe('Property 8: Stale-heal merge keeps history', () => {
    let pure;
    before(async () => { pure = (await createFxcmHarness({ now: LIVE_NOW })).pure; });
    const checkCoverage = seen => {
      for (const [clause, n] of Object.entries(seen)) assert.ok(n > 0, `coverage: the generator exercised "${clause}" (${n})`);
    };

    test('precondition: the helper is exposed; generated series and heal windows have the intended shape', () => {
      assert.equal(typeof pure?.mergeHealedSeries, 'function', 'window.__ncFxcmPure.mergeHealedSeries');
      fc.assert(
        fc.property(mergeCase, c => {
          const k = buildMergeCase(c);
          const { tf, loaded, fresh, start } = k;
          for (const [name, rows] of [['loaded', loaded], ['fresh', fresh]]) {
            rows.forEach((b, i) => {
              const at = `${tf} ${name} bar ${i} ${iso(b.time)}`;
              assertLiveBarShape(b, tf, k.inst, at); // includes the FXCM grid check
              if (i) assert.ok(b.time > rows[i - 1].time, `${at} after ${iso(rows[i - 1].time)}`);
            });
          }
          assert.ok(fresh.length >= 1, 'fresh is not empty');
          const first = fresh[0].time;
          const times = new Set(loaded.map(b => b.time));
          if (start === 'noLoaded') assert.equal(loaded.length, 0);
          else assert.ok(loaded.length > 0, `start ${start} has loaded bars`);
          if (start === 'at') assert.ok(times.has(first), 'fresh[0] is a loaded time');
          if (start === 'between') {
            assert.ok(!times.has(first) && first > loaded[0].time && first < loaded.at(-1).time, 'fresh[0] is inside a hole of loaded');
          }
          if (start === 'next' || start === 'afterGap') assert.ok(first > loaded.at(-1).time, 'fresh[0] is after the last loaded bar');
          if (start === 'before') assert.ok(first < loaded[0].time, 'fresh[0] is before the first loaded bar');
        }),
        { numRuns: NUM_RUNS },
      );
    });

    // **Validates: Requirements 2.8**
    test('mergeHealedSeries: sorted unique times with every fresh bar unchanged; a connected tail keeps every older loaded bar, a disconnected one keeps none and asks for history from fresh[0].time - 1', () => {
      const seen = newPatchCoverage([
        'loaded empty',
        'connected: no loaded bar older than fresh[0]',
        'connected: older loaded bars kept',
        'disconnected: older loaded bars dropped',
        ...MERGE_GAP_RULES.filter(r => r !== 'always').flatMap(r => [`gap rule ${r}: connected`, `gap rule ${r}: disconnected`]),
        'gap rule always: disconnected',
        'fresh bar loaded lacks',
        'fresh bar repeats a loaded bar unchanged',
        'fresh bar revises a loaded bar',
        'loaded bars newer than fresh.at(-1) dropped',
        'loaded bar inside the fresh range but missing from fresh dropped',
        ...MERGE_STARTS.map(s => `start: ${s}`),
        'start: noLoaded',
        'calendar timeframe (D/W/M)',
        'New York grid timeframe (2H/4H)',
      ]);
      fc.assert(fc.property(mergeCase, c => { assertHealMerge(pure, buildMergeCase(c), seen); }), { numRuns: MERGE_RUNS });
      checkCoverage(seen);
    });

    // **Validates: Requirements 2.8**
    test('examples: the E8 shape keeps 840 older bars; with the trading-gap rule a weekend closure connects and a missing weekday cliff does not; empty loaded; empty fresh', () => {
      const gapFor = (tf, symbol) => (a, b) => hasMissingTradingGap(a, b, tf, symbol);
      const m1 = (t0, count, base, volume = 7) => Array.from({ length: count }, (_, i) => {
        const open = Number((base + (i % 9) * 0.01).toFixed(2));
        const close = Number((open + 0.01).toFixed(2));
        return { time: t0 + i * 60_000, open, high: Number((close + 0.02).toFixed(2)), low: Number((open - 0.02).toFixed(2)), close, volume };
      });

      // E8 shape: XAUUSD 1m, 900 loaded bars Tue 22 Dec 2026 00:00–14:59, a 300-bar heal window
      // 14:00–18:59 that revises the 60 overlapping bars. The 840 older bars stay.
      const loaded = m1(Date.UTC(2026, 11, 22, 0), 900, 4400);
      const fresh = m1(Date.UTC(2026, 11, 22, 14), 300, 4410, 9);
      const e8 = plain(pure.mergeHealedSeries(loaded, fresh, gapFor('1', 'XAUUSD')));
      assert.deepEqual(e8, { bars: loaded.slice(0, 840).concat(fresh), connected: true, needOlderFrom: null });

      // USOIL 1m across the weekend: Fri 18 Dec 21:44 -> Sun 20 Dec 23:01 is a closure, not a gap.
      const friday = m1(Date.UTC(2026, 11, 18, 21, 25), 20, 81.6);
      assert.equal(iso(friday.at(-1).time), '2026-12-18T21:44:00.000Z');
      const sunday = m1(Date.UTC(2026, 11, 20, 23, 1), 30, 81.7);
      const weekend = plain(pure.mergeHealedSeries(friday, sunday, gapFor('1', 'USOIL')));
      assert.deepEqual(weekend, { bars: friday.concat(sunday), connected: true, needOlderFrom: null });

      // Fri 18 Dec 21:44 -> Tue 22 Dec 11:01 misses weekday trading time: only the fresh window stays.
      const tuesday = m1(Date.UTC(2026, 11, 22, 11, 1), 30, 82.5);
      const cliff = plain(pure.mergeHealedSeries(friday, tuesday, gapFor('1', 'USOIL')));
      assert.deepEqual(cliff, { bars: tuesday, connected: false, needOlderFrom: Date.UTC(2026, 11, 22, 11, 1) - 1 });

      // Empty loaded (or no rawBars yet): the fresh window is the series.
      for (const none of [[], undefined]) {
        assert.deepEqual(plain(pure.mergeHealedSeries(none, tuesday, gapFor('1', 'USOIL'))), { bars: tuesday, connected: true, needOlderFrom: null });
      }

      // Empty fresh is outside Property 8 (it has no fresh[0]) and design.md does not define it. The
      // provider never merges an empty window: scheduleStaleHeal commits only when the heal read has
      // a last bar. The helper returns the loaded series as it is, connected, nothing to reload.
      assert.deepEqual(plain(pure.mergeHealedSeries(friday, [], gapFor('1', 'USOIL'))), { bars: friday, connected: true, needOlderFrom: null });
      assert.deepEqual(plain(pure.mergeHealedSeries([], [], gapFor('1', 'USOIL'))), { bars: [], connected: true, needOlderFrom: null });
    });
  });

  describe('Property 9: Pressure never lowers foreground quality', () => {
    const checkCoverage = seen => {
      for (const [clause, n] of Object.entries(seen)) assert.ok(n > 0, `coverage: the generator exercised "${clause}" (${n})`);
    };

    test('precondition: the frozen table splits into foreground, background and tier keys; the hardware model reads 0 as unknown', () => {
      for (const t of TIER_ORDER) {
        assert.deepEqual(Object.keys(FROZEN_TIER_CONFIGS[t]).sort(), ['tier', ...FOREGROUND_KEYS, ...BACKGROUND_KEYS].sort(), `${t}: every key is foreground, background or tier`);
      }
      const nat = (ramGB, cores, arch = 'x86_64') => ({ source: 'native', ramGB, cores, arch });
      const web = (deviceMemory, hardwareConcurrency, benchMs) => ({ source: 'browser', deviceMemory, hardwareConcurrency, benchMs });
      assert.deepEqual(
        [nat(0, 0), nat(6, 12), nat(6.1, 12), nat(16, 4), nat(16, 12), nat(16, 8, 'arm64'), nat(16, 8), web(undefined, undefined, 5), web(8, 8, 28.001), web(8, 8, 28), web(16, 12, 12)].map(hardwareTierModel),
        ['normal', 'lite', 'normal', 'lite', 'ultra', 'ultra', 'normal', 'lite', 'lite', 'normal', 'normal'],
      );
    });

    // **Validates: Requirements 2.9, 3.11**
    test('device tier: under any Low Power Mode, thermal and frame-watchdog history the config takes foreground keys from the hardware tier and background keys from a pressure tier never above it', () => {
      const seen = Object.fromEntries([
        'native profile',
        'browser profile',
        'hardware lite',
        'hardware normal',
        'hardware ultra',
        'pressure below hardware at load',
        'split: ultra foreground, normal background',
        'split: ultra foreground, lite background',
        'split: normal foreground, lite background',
        'native reading stepped the pressure tier down',
        'native reading stepped the pressure tier up',
        'native reading kept a lower pressure tier (cooldown)',
        'watchdog stepped the pressure tier down',
        'watchdog burst without a change',
        'slow frame window',
        'fast frame window',
        'listeners notified',
      ].map(l => [l, 0]));
      fc.assert(fc.property(tierCase, c => { runTierCase(c, seen); }), { numRuns: NUM_RUNS });
      checkCoverage(seen);
    });

    // **Validates: Requirements 2.9, 3.11**
    test('examples: Low Power Mode on this Mac keeps the ultra foreground; the 30 s step-up cooldown and the watchdog move only the pressure tier; lite hardware stays lite', () => {
      // This Mac (MacBookPro16,1: 16 GB, 12 logical cores, 2x Retina) with Low Power Mode on.
      const mac = { source: 'native', ramGB: 16, cores: 12, arch: 'x86_64', backingScale: 2, lowPower: true, thermal: 'nominal' };
      const lpm = loadDeviceTierClocked(mac);
      assert.deepEqual(
        { tier: lpm.api.tier, hardwareTier: lpm.api.hardwareTier, ncTier: lpm.dataset.ncTier, config: { ...lpm.api.config } },
        {
          tier: 'lite',
          hardwareTier: 'ultra',
          ncTier: 'lite',
          config: {
            tier: 'lite',
            maxDpr: 2,
            tickPollMs: 120,
            smoothMotion: true,
            indicatorFlushMs: 0,
            tickPollHiddenMs: 3000,
            adjacentPrefetchMax: 2,
            maxBarMemo: 16,
            maxRetainBars: 4000,
            maxBackfillTarget: 600,
            warmDelayMs: 1200,
            maxMemEntries: 48,
          },
        },
      );

      // The controlled wall clock drives the cooldowns: thermal 'serious' steps down at once, a
      // nominal reading steps back up only more than 30 s later.
      const w = loadDeviceTierClocked({ ...mac, lowPower: false });
      const reading = { ramGB: 16, cores: 12, arch: 'x86_64', backingScale: 2, lowPower: false, thermal: 'nominal' };
      const state = () => [w.api.hardwareTier, w.api.tier, w.api.config.maxDpr, w.api.config.tickPollMs, w.api.config.maxBarMemo];
      assert.deepEqual(state(), ['ultra', 'ultra', 2, 120, 64]);
      w.api.applyNativeProfile({ ...reading, thermal: 'serious' });
      assert.deepEqual(state(), ['ultra', 'lite', 2, 120, 16]);
      w.clock.wall += 30_000;
      w.api.applyNativeProfile(reading);
      assert.deepEqual(state(), ['ultra', 'lite', 2, 120, 16], 'within the 30 s cooldown the lower pressure tier stays');
      w.clock.wall += 1;
      w.api.applyNativeProfile(reading);
      assert.deepEqual(state(), ['ultra', 'ultra', 2, 120, 64], 'more than 30 s later the reading steps back up');

      // Watchdog: 60 slow frames (two slow windows) step the pressure tier down one level, at most
      // once per 15 s; the hardware tier and the foreground keys stay.
      const slow = () => { for (let i = 0; i < 60; i++) w.api.recordFrameMs(60); };
      w.clock.wall += 15_001;
      slow();
      assert.deepEqual(state(), ['ultra', 'normal', 2, 120, 32]);
      slow();
      assert.deepEqual(state(), ['ultra', 'normal', 2, 120, 32], 'a second step-down waits 15 s');
      w.clock.wall += 15_001;
      slow();
      assert.deepEqual(state(), ['ultra', 'lite', 2, 120, 16]);
      assert.deepEqual(w.calls.map(c => [c.hw, c.tier, c.reason]), [
        ['ultra', 'lite', 'native-profile'],
        ['ultra', 'ultra', 'native-profile'],
        ['ultra', 'normal', 'frame-budget'],
        ['ultra', 'lite', 'frame-budget'],
      ]);

      // Lite hardware keeps the lite foreground values under any pressure.
      const small = loadDeviceTierClocked({ source: 'native', ramGB: 6, cores: 8, arch: 'arm64', backingScale: 2, lowPower: true, thermal: 'critical' });
      assert.deepEqual(
        { tier: small.api.tier, hardwareTier: small.api.hardwareTier, config: { ...small.api.config } },
        { tier: 'lite', hardwareTier: 'lite', config: { ...FROZEN_TIER_CONFIGS.lite } },
      );
    });
  });
});
