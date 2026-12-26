// Bug condition exploration tests E1–E15 for the P0 history-gaps, Replay and sync bugfix
// (.kiro/specs/p0-history-gaps-replay-sync, tasks.md task 2, design.md "Exploratory Bug Condition
// Checking").
//
// These tests were written and first run on the UNFIXED code, where they must FAIL: each failure
// confirms a defect. Every test asserts the expected behavior of design.md `expectedBehavior`, so
// the same test passes once the fix lands (task 20.1 re-runs this file unchanged). Where a fixed
// helper does not exist yet, a test uses it as soon as it is exported and otherwise models today's
// composition from the cited lines, and then also asserts that the cited source still contains that
// composition, so a stale model fails loudly instead of passing.
//
// Titles start with the test ID and its layer (`E1 server:`), so each checkpoint in tasks.md can
// name the tests that must pass by then. The counterexample observed on the unfixed code (inputs
// and the wrong value) is recorded in a comment above each test.
//
// Rules: no test reads a key file or opens a network connection, and azure-fxcm/server.mjs is only
// read as text, never imported (it spawns the ingestor at load time). Server modules come from
// helpers/stage-server.mjs, fixtures from helpers/p0-fixtures.mjs.
//
// Task 2.14 run on the unfixed code (2026-12-24, Node v24.22.1, `node --test
// desktop/tests/p0-exploration.test.mjs`): 26 tests in 13 suites, 2 pass, 24 fail, 0 cancelled,
// about 2.6 s, and the process exits on its own (no open handles).
//   PASS (expected): E6 live cTrader createBarSubscription; E10 replay intraday-only round trip
//                    15m -> 5m -> 1m -> 15m.
//   FAIL (expected): E1; E2; E3 (holed page, back-11 snapshot); E4 engine; E4 vela (cache, backfill);
//                    E5; E6 live FXCM pure helpers and FXCM provider; E7; E8a; E8b; E8c; E9; E10 1W
//                    round trip, January 1M cut, February 1M cut; E11; E12 static and behavior; E13;
//                    E14; E15.
//   Every failure is an AssertionError raised by the final expected-behavior assertion of its test
//   (for E6, inside the fast-check property, on the pinned counterexample). Every model check of
//   today's source composition and every fixture precondition runs before that assertion and
//   passes. No failure comes from a load error, a syntax error, a timeout or setup.
//   Comparison with design.md Hypothesized Root Cause 1–14: every counterexample confirms its
//   hypothesis, and none refutes one. Three add detail: E8b also shows the forward probe returning
//   new-era bars 747 days after `from` on 15m (the hole is strided over, not only timed out);
//   E11 measures 1.3 px for the ticker at 250 px where design.md estimated 4 px; E5 shows that
//   hasMissingTradingGap counts Dec 25 as trading time on intraday timeframes.
//
// Task 20.1 post-fix run (2026-12-25, Node v24.22.1, after tasks 5–19 and `npm run build`): the same
// file, with test bodies byte-identical to the task 2.14 version (Kiro local history, last edit
// 2026-12-24 19:06, before the first fix), run 3 times with `node --test
// desktop/tests/p0-exploration.test.mjs`: 26/26 pass each time (13 suites, 0 fail, 0 cancelled,
// about 4.6 s). The E6 properties ran on fresh random fast-check seeds each time, after their pinned
// counterexamples. The counterexamples below describe the unfixed code and are kept as the record.
//
// Observed counterexamples on the unfixed code (v.1.1.1.67)
//   E1 server  getBars('XAUUSD', '15', to = 2026-10-18T23:59:59.999Z, 300) serves 300 rows
//              2024-09-27T17:00Z..2024-10-02T23:45Z (newest close 2646.19) for a cursor 1 ms before
//              the recent era (first bar 2026-10-19T00:00Z, open 4100.62); all 300 rows are at or
//              before the old era's last bar, and nothing marks the hole.
//   E2 server  liveServeMode({to > 0, cachedCount: 300, needBase: 300}) = 'db' for a cursor inside
//              the hole (connected run 0) and for a cursor 100 bars into the recent era (connected
//              run 100, era jump at row 200), so refreshRemote never runs and FXCM is never asked.
//   E3 engine  historyReader(remote = today's VPS read, now = FIXTURE_NOW) with a temp-dir
//              historyStore and the E1 XAUUSD 15m eras. A page that straddles the hole (to =
//              2026-10-20T01:59:59.999Z, depth 2400) is served, put in ranges and saved to
//              XAUUSD|15|back whole: 2400 rows 2024-08-29T00:00Z..2026-10-20T01:45Z with an era jump at
//              row 2300 (2024-10-02T23:45Z -> 2026-10-19T00:00Z). A cursor inside the hole (to =
//              2026-10-18T23:59:59.999Z) is saved as 2400 old-era rows ending 2024-10-02T23:45Z with
//              end = the cursor. In both cases page(to = gapBefore − 1) is answered from ranges with 0
//              remote calls and 2300 or 2400 old-era rows ending at gapFrom (close 2646.19), and a
//              fresh store reads the holed |back snapshot back. A snapshot shaped like
//              history-v33-back-11.json (XAUUSD|120|back) reads back whole: 1741 rows
//              2009-02-24T00:00Z..2026-03-18T23:00Z with an era jump at row 1705 (2009-09-09T23:00Z close
//              991.2 -> 2026-03-16T01:00Z open 5004.68) instead of the 36 rows from 2026-03-16, and after
//              a restart page(to = 2026-03-16T00:59:59.999Z) serves the 1705-row 2009 era from ranges
//              with 0 remote calls. Matches design Hypothesized Root Cause 3.
//   E4 engine  loadHistory(page = today's VPS read with 300 rows per page, {symbol: 'USOIL', tf: '15',
//              to = 2026-08-11T11:59:59.999Z, want: 650}, {limit: 650, anchor: 'to'}) over the USOIL
//              15m eras (2020-02-10..2020-03-17 near 40, 2026-08-03..2026-08-31 near 82). The first
//              page and the first older page hold the recent era (2026-08-03T00:00Z..2026-08-11T11:45Z);
//              the second older page, at cursor 2026-08-02T23:59:59.999Z, is the 2020 era and is
//              joined at fxcm-feed.mjs:542 (`rows.concat(bars)`) without a gap check. Result: 650 rows
//              2020-03-17T10:30Z..2026-08-11T11:45Z with an era jump at row 50 (2020-03-17T23:45Z close
//              39.986 -> 2026-08-03T00:00Z open 81.976), noData = false, no gap fields. Matches design
//              Hypothesized Root Cause 4 (loadHistory join).
//   E4 vela    chunk-P5CV6FJE.js patched with vela-patches/replay.mjs and series-guard.mjs, sliced
//              into vm, with a test __ncSeriesGap hook (era-jump oracle for fxcm| keys) installed.
//              Cache: BarStore.merge of the E1 XAUUSD 15m eras under fxcm|XAUUSD|15 (recent era
//              first, then the old-era page) keeps both, 6,778 bars 2024-08-27T00:00Z..
//              2026-12-22T16:15Z with an era jump at row 2484 (2024-10-02T23:45Z close 2646.19 ->
//              2026-10-19T00:00Z open 4100.62); the CachingDataFeed.loadRange cache hit {to =
//              2026-10-20T01:45Z, limit: 300} serves 300 bars 2024-09-30T19:00Z..2026-10-20T01:45Z
//              with the jump at row 200 and 0 provider calls. Backfill: on XAUUSD 15m eras separated
//              by 20 missing trading days (2026-09-16T16:45Z -> 2026-10-14T22:00Z), the series-guard
//              backfillHistory gets the overlap bar only at to = 2026-10-14T22:00Z, skips its cursor
//              104 days back to 2026-07-02T18:00Z, receives 2,001 old-era bars there and calls
//              setBarSeries with 2,401 bars 2026-06-03T01:00Z..2026-10-21T05:45Z holding an era jump
//              at row 2001 (2026-07-02T18:00Z close 2612.25 -> 2026-10-14T22:00Z open 4028.74), then
//              completeHistory('depth'). The hook is never consulted. Matches design Hypothesized
//              Root Cause 4 (BarStore.merge, loadRange cache hit, backfill skip cursor).
//   E5 gap     classifyBarGap is not exported, so the history-merge rule is hasMissingTradingGap
//              (canonical-bars.mjs:400-410). It returns false for every two-year hole built on the
//              FXCM grid: XAUUSD D 2022-08-04T21:00Z -> 2024-08-06T21:00Z (520 missing trading days),
//              XAUUSD W 2022-09-03T21:00Z -> 2024-09-07T21:00Z (104 weeks), USOIL M
//              2022-11-30T22:00Z -> 2024-12-31T22:00Z (24 months) and AAPL.US 15m
//              2022-08-01T14:45Z -> 2024-08-01T13:30Z (520 trading days). For a gap made only of
//              Dec 25 it returns true on EURUSD 15m (2025-12-24T21:45Z -> 2025-12-25T22:00Z, Dec 25
//              counted as weekday trading time) and false on EURUSD D. No rule tells a hole from a
//              holiday. Matches design Hypothesized Root Cause 5.
//   E6 live    The FXCM pure and provider tests FAIL and the cTrader test passes. Task 2.5 first
//              expected all of E6 to pass and found the FXCM defect, and tasks.md 2.5 and 2.14 now
//              list the FXCM parts as expected failures (fix in task 11.8). Through the
//              real provider (harness): XAUUSD 1m, B0 = 2026-01-13T01:00Z with B0 bid 2599.98, so
//              the continuous rollover opens B1 (01:01Z) at 2599.98 on the bid 2599.97. The reconcile
//              request is answered with an official B1 bar that saw only that first bid (open = high
//              = low = close = 2599.97, volume 1), while the bids 2599.98 and 2599.97 reach the
//              client during the round trip. reconcile() then emits {open 2599.97, high 2599.97, low
//              2599.97, close 2599.97, volume 1}: the open moves to the official open (allowed),
//              but the high falls from 2599.98 to 2599.97, below the streamed bid 2599.98. Pure
//              reduction: shown previous close 2600.01, bids 2600.00, 2600.01, 2600.00, official
//              server bar saw 2600.00 only -> reconcileLiveBar returns high 2600.00 < 2600.01. Cause:
//              reconcileLiveBar (fxcm-provider.js:45-55) replaces cur.high (cur.low) with cur.close
//              whenever the open moves and cur.high === cur.open (cur.low === cur.open), which also
//              drops bids that arrived after the server read and that neither the server bar, the
//              new open nor the close covers. 210 of 50,000 random pure cases (0.42%) fail, all by
//              this mechanism, on high and low alike; no open, close or volume violation was found,
//              and the close (the price badge) always equals the last bid. In the task 2.14 run both
//              FXCM tests fail on their pinned counterexample (first run, 0 shrinks). Matches design
//              Hypothesized Root Cause 6 (reconcile part, which design.md added after task 2.5); the
//              badge part of clause 1.6 still rests on the live check (task 21.4).
//   E7 replay  chunk-P5CV6FJE.js patched with vela-patches/replay.mjs and series-guard.mjs;
//              replayLoadForward, replayStep (stepLoadForward pair) and completeReveal
//              (stepQueueDrained pair) bound to the fake controller on the fake clock (2026-12-22T16:30Z,
//              live edge 15:30Z). XAUUSD·FXCM 15m, 300 revealed bars from 2025-03-03 and 900 queued
//              bars ending 2025-03-19T23:45Z, autoplay at one step per 50 ms. At beat 740 (160 bars
//              left) the forward chunk {from: 2025-03-19T23:45:00.001Z, limit: 1200, anchor: 'from'}
//              comes back empty once, 643 days before the live edge: replayForwardExhausted becomes
//              true, no retry is scheduled and no other forward request follows, although FXCM holds
//              3,600 more connected bars. At beat 900 the drained queue calls endReplay('finished')
//              with 1,200 bars revealed (2025-03-03T00:00Z..2025-03-19T23:45Z), with no pause and no
//              replay:forward-stalled notice. Matches design Hypothesized Root Cause 7.
//   E8a provider  Harness, live XAUUSD·FXCM 15m chart, ready provider. One Replay-scoped bars request
//              (native 15m {to: 2026-12-19T16:30Z} or {from: 2026-12-17T16:30:00.001Z, anchor: 'from'};
//              custom 10m, base 5m, the same two shapes) answered {phase: 'timeout'} or {phase:
//              'offline'}: in all 8 cases the provider phase becomes timeout / offline
//              (fxcm-provider.js:1426, :1556, :1576), the live chart's statusline reads 'Feed
//              offline' (:677), and the next poll that meets one transient tick blip goes offline and
//              waits 3500 ms (:1938) instead of staying ready with a 700 ms retry as before the
//              request. Matches design Hypothesized Root Cause 8.
//   E8b engine  loadHistory({to: now, want: 1200}, {from, limit: 1200, anchor: 'from'}) over today's
//              VPS pages (2400 rows each), forward probe loadForwardHistory (fxcm-feed.mjs:367-420).
//              XAUUSD 1m with the Replay tape at the old era's end (from = 2024-10-02T23:59:00.001Z,
//              new era from 2026-11-30): {phase: 'timeout', bars: [], noData: false} after 10 page
//              calls (6 stride probes in the hole, 1 at now, 3 rewinds through the new era). XAUUSD
//              15m (E1 eras, from = 2024-10-02T23:45:00.001Z): {phase: 'ready'} with 1200 bars
//              2026-10-19T00:00Z..2026-11-05T01:45Z, 747 days after `from`. Expected in both: ready,
//              no bars, noData true. From 100 bars before the 1m hole the 100-bar prefix comes back as
//              expected. The timeout comes from the 10-attempt limit (dense new era), not the 17.5 s
//              deadline; this refines, and does not refute, design Hypothesized Root Cause 8.
//   E8c replay  tv-replay.js user exit endReplay('stopped', {restore: true, resume: true}) in vm at
//              2026-12-22T16:30Z, XAUUSD·FXCM 15m tape 2026-12-03T02:00Z..2026-12-10T11:45Z (500 bars),
//              replayForwardExhausted = true: needTail is false (tv-replay.js:752-754), 0 loadRange
//              calls, and the one setBarSeries gets the 500-bar tape instead of the live bars
//              2026-12-15T06:45Z..2026-12-22T16:30Z, then startLive. Clause 1.15; matches design
//              Hypothesized Root Cause 8 (atomic exit).
//   E9 replay  canChangeReplayResolution from vela-patches/replay.mjs bound to the fake controller on
//              XAUUSD·FXCM 4H, cut 2026-11-18T22:00Z (end of the last revealed bar, 300 revealed, 132
//              queued), test hooks __ncSeriesGap (era-jump oracle) and __ncSeriesBarEnd installed.
//              Switch to 15m: one loader call {to: 2026-11-18T21:59:59.999Z, limit: 38} returns 38
//              15m bars 2024-11-18T12:30Z..2024-11-18T21:45Z, 730 days before the cut. 38 >= 30
//              (minRequired), so it returns true and emits no replay:tf-unavailable; the hooks are
//              consulted 0 times. Expected: false and one replay:tf-unavailable for 15. The control
//              with 15m bars that reach the cut returns true. Matches design Hypothesized Root Cause 9.
//   E10 replay  tv-replay.js in vm (clock 2026-12-22T16:30Z) on a fake XAUUSD·FXCM orchestrator that
//              models the Vela carry (endReplay(null), loadReplayWindowAt(revealedEnd), replayStart
//              ({from: carryFrom}), barIntervalMs = timeframeToMs), with test __ncSeriesBarEnd and
//              __ncSeriesGap hooks installed (consulted 0 times). 1W -> 4H -> 1W without a step,
//              W bar 2026-11-28T22:00Z: anchorEnd 2026-12-05T22:00Z (Sat 17:00 New York) survives the
//              switch to 4H (cut 2026-12-04T18:00Z) but becomes 2026-12-04T22:00Z (Fri 17:00 New York)
//              on the way back (tv-replay.js:398-401), so the W bar is shown as a developing bar built
//              from the 4H bars (open 3588.47, close 3601.05, volume 91569 instead of the whole bar
//              open 3641.53, close 3592.86, volume 4772), st.partial = true, replay:start reports
//              partial, and the queue starts at that W bar (2026-11-28T22:00Z) instead of the next one
//              (2026-12-05T22:00Z). M cut at January 2023
//              (bar 2022-12-31T22:00Z): anchorEnd = time + 30 days = 2023-01-30T22:00Z instead of
//              2023-01-31T22:00Z, so D is revealed only through trading day Jan 30. M cut at February
//              2023 (bar 2023-01-31T22:00Z): anchorEnd 2023-03-02T22:00Z instead of 2023-02-28T22:00Z,
//              so the March trading days Mar 1 and Mar 2 are revealed. The intraday-only round trip
//              15m -> 5m -> 1m -> 15m (anchor 2026-12-16T14:15Z) passes, as expected. Matches design
//              Hypothesized Root Cause 10.
//   E11 watchlist  Layout model (helpers/watchlist-layout.mjs) on today's WatchlistPanel.tsx classes
//              (header and rows grid-cols-[minmax(0,1fr)_70px_56px], tag shrink-0), Vela panel width
//              minus its 2 px border, rows FXCM:XAUUSD (ticker 51.50 px at 12px semibold) and FXCM:USOIL
//              (35.96 px). 250 px: symbol column 88 px, ticker 1.30 px for both rows, only a sliver of the
//              first glyph painted ("X", "U"), while the FXCM tag keeps its full 34.70 px. 272 px:
//              symbol column 110 px, ticker 23.30 px, shown as "X…" and "U…", tag 34.70 px. 304 px:
//              symbol column 142 px, both tickers full. (design.md estimated 4 px at 250 px; the model
//              also counts the 2 px panel border and measures the tag at 34.70 px.) No running app was
//              available to measure the real sidebar width (E11_MEASURED_PANEL_WIDTHS is empty).
//              Matches design Hypothesized Root Cause 11.
//   E12 sync   Static: mountWorkspace builds the workspace with new VelaWorkspace( at
//              market-chart.js:1228 and removes the previous window.__ncDrawingsSyncPersistListener
//              only at :1266, after the constructor and the sync-all block, and the listener assigned
//              at :1268 calls setGlobalSyncEnabled(false) (:1270). Behavior: sync-env Mac window with
//              Global Sync on (nc_w2_global_drawings_v1 = '1'); the vm copy of :1268-1273 gets
//              {active: false, align: false, source: 'restore'} and the master key becomes '0',
//              isGlobalSyncEnabled() false (noobchart:global-sync-changed {active: false}), plus
//              noobchart_drawings_sync_off_v1 = '1'. Matches design Hypothesized Root Cause 12.
//   E13 sync   sync-env Mac window, the user's last choice Global Sync on (master '1'). syncAll =
//              true (:1222); the restore applySyncSetting('drawings', undefined) of the patched
//              chunk-4RHDE7YW.js dispatches {active: false, align: false} and the listener sets the
//              master key to '0'; the sync-all block (:1261-1264) writes
//              noobchart_drawings_sync_off_v1 = '0' and sync.set('drawings', true) dispatches
//              {active: true, align: true}, so layout sync is on again while the master key stays
//              '0' and Global Sync off, against the user's last choice '1'. Matches design
//              Hypothesized Root Cause 12 (nothing turns Global Sync back on).
//   E14 pill   chart/sync-status.js does not exist, so the label comes from a vm copy of today's
//              expression at TerminalQuickBar.tsx:137, `cloud ? (globalSyncOn ? 'Global Sync' :
//              'Sync off') : 'Sync'`, which reads only cloud and globalSyncOn. Inputs {globalSync: false,
//              layoutSync: true, cloud: 'Cloud synced'}: label 'Sync off', while layout drawings sync and
//              Cloud Sync both work (expected 'Layout Sync'). Matches design Hypothesized Root Cause 13.
//   E15 boot   sync-env Mac window, nc_w2_enable_all_sync_v1 = '1', nc_w2_global_drawings_v1 = '0', no
//              nc_w2_global_sync_repair_v1 marker and no nc_w2_global_sync_user_v1 record. A fresh
//              chart/global-sync.js boots with isGlobalSyncEnabled() = false: defaultGlobalSyncForBoot
//              returns getItem(MASTER_KEY) !== '0' (chart/global-sync.js:45). The master key stays '0',
//              the marker is absent (0 marker writes seen by a second window) and the user record stays
//              absent. Expected: Global Sync on, master '1', one marker write {"at": <ms>, "changed":
//              true}. Matches design Hypothesized Root Cause 14.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import fc from 'fast-check';
import { createFxcmHarness, deferred, plain, providerSource } from './helpers/fxcm-harness.mjs';
import { stageServer } from './helpers/stage-server.mjs';
import {
  bindMethods,
  createFakeReplayController,
  createVelaContext,
  extractMethod,
  loadClass,
  locateClass,
  patchedChunk,
  readVendoredChunk,
  scanCode,
} from './helpers/vela-patch.mjs';
import { layoutWatchlist, PANEL_WIDTHS, readWatchlistClasses } from './helpers/watchlist-layout.mjs';
import { createSyncEnv, importGlobalSync } from './helpers/sync-env.mjs';
import { isDataUnavailableError, isVariableDurationTimeframe, timeframeToMs } from '../../node_modules/@luxalgo/vela/dist/chunk-HOHWIPZ6.js';
import { historyReader } from '../fxcm/history-reader.mjs';
import { historyStore } from '../fxcm/history-store.mjs';
import { loadHistory } from '../fxcm-feed.mjs';
import * as canonicalBars from '../fxcm/canonical-bars.mjs';
import {
  back11Snapshot,
  buildGappedSeries,
  closureSeries,
  closureShape,
  DAY_MS,
  dateOf,
  dayOf,
  eraFixture,
  eraJumps,
  expectedGapClass,
  FIXTURE_NOW,
  HOUR_MS,
  isEraJump,
  iso,
  makeBars,
  MINUTE_MS,
  NUM_RUNS,
  refMissingUnits,
  tfFamily,
  tfMinutes,
  tradingDayOf,
  tradingDayStartMs,
  tradingMonthOf,
  tradingMonthStartMs,
  tradingWeekOf,
  tradingWeekStartMs,
} from './helpers/p0-fixtures.mjs';

const CANDLE_DB_SRC = new URL('../../azure-fxcm/candle-db.mjs', import.meta.url);
const SERVER_SRC = new URL('../../azure-fxcm/server.mjs', import.meta.url);
const CANONICAL_BARS_SRC = new URL('../fxcm/canonical-bars.mjs', import.meta.url);

// loadBars default depth (server.mjs `depth = 300`); on 15m needBase = depth.
const NEED = 300;

const span = bars => (bars.length ? `${bars.length} rows ${iso(bars[0].time)}..${iso(bars.at(-1).time)}` : '0 rows');

// The body of `async function loadBars(` in server.mjs, read as text.
async function loadBarsSource() {
  const src = await readFile(SERVER_SRC, 'utf8');
  const start = src.indexOf('async function loadBars(');
  const end = src.indexOf('function scheduleWarm(');
  assert.ok(start >= 0 && end > start, 'server.mjs still defines loadBars before scheduleWarm');
  return src.slice(start, end);
}

// design.md section 2 names the plans `db`, `fill` and `answer` but does not fix the return shape,
// so accept a plain string or an object that carries the plan name.
function planName(result) {
  if (typeof result === 'string') return result;
  return result?.plan ?? result?.mode ?? result?.action ?? result?.kind ?? result?.type;
}

describe('P0 exploration: Azure FXCM server (E1, E2)', () => {
  let staged;
  let db;
  let fx;

  before(async () => {
    staged = await stageServer();
    db = staged.openDb();
    fx = eraFixture('xauusd-15m');
    // The VPS stored the two eras at different times (deep old pages, then the recent window), so
    // each era goes in with its own putBars call.
    db.putBars(fx.symbol, fx.tf, fx.older);
    db.putBars(fx.symbol, fx.tf, fx.newer);
    assert.equal(db.stats().bars, fx.older.length + fx.newer.length, 'both eras are stored in full');
  });
  after(() => staged?.cleanup());

  // The server's historical read: getConnectedBars (design section 2) once it exists, else today's
  // getBars (candle-db.mjs:354-379), which loadBars serves as is (server.mjs `const cached =
  // db.getBars(ticker, baseTf, to, needBase)`).
  function historicalRead(to, limit = NEED) {
    if (typeof db.getConnectedBars === 'function') {
      const answer = db.getConnectedBars(fx.symbol, fx.tf, to, limit, { cut: 'suspect' }) ?? {};
      return { via: 'getConnectedBars', bars: answer.bars ?? [], answer };
    }
    const bars = db.getBars(fx.symbol, fx.tf, to, limit);
    return { via: 'getBars', bars, answer: { bars } };
  }

  // Counterexample (unfixed): XAUUSD 15m with the eras 2024-08-27..2024-10-02 (2,484 bars,
  // 2507.27 → 2646.19) and 2026-10-19..2026-12-22 (4,294 bars, 4100.62 → 3607.71). The scroll-left
  // cursor to = 2026-10-18T23:59:59.999Z (first recent bar − 1) gets 300 rows
  // 2024-09-27T17:00Z..2024-10-02T23:45Z from getBars. The newest served row is the old era's last
  // bar (2024-10-02T23:45Z, close 2646.19), next to the 2026 window that opens at 4100.62, and the
  // answer carries no noData or gapBefore.
  test('E1 server: a historical cursor inside a hole never gets old-era rows without a hole mark', async () => {
    const to = fx.cursorInHole;
    assert.equal(to + 1, fx.gapBefore, 'the cursor sits 1 ms before the recent era');
    assert.ok(isEraJump(fx.gapFrom, fx.gapBefore), 'the fixture eras are separated by an era jump');

    const read = historicalRead(to);
    if (read.via === 'getBars') {
      // Model check: today's read is the newest rows at or before the cursor, with no continuity
      // check, and loadBars serves those rows.
      const dbSrc = await readFile(CANDLE_DB_SRC, 'utf8');
      assert.match(
        dbSrc,
        /const readToStmt = db\.prepare\(`\s*SELECT time, open, high, low, close, volume FROM bars\s+WHERE symbol = \? AND tf = \? AND time <= \?\s+ORDER BY time DESC LIMIT \?/,
        'candle-db.mjs readToStmt still reads the newest rows at or before the cursor',
      );
      assert.match(dbSrc, /\? readToStmt\.all\(symbol, tf, Math\.trunc\(to\), cap\)/, 'getBars still uses readToStmt for to > 0');
      const loadBars = await loadBarsSource();
      assert.match(loadBars, /const cached = db\.getBars\(ticker, baseTf, to, needBase\);/, 'loadBars still reads with getBars');
    }

    const { bars, answer } = read;
    const marked = answer.noData === true || Number.isFinite(answer.gapBefore) || Number.isFinite(answer.gap?.gapBefore);
    const oldEra = bars.filter(b => b.time <= fx.gapFrom);
    const newest = bars.at(-1);
    const detail = `${read.via} served ${span(bars)}; old era ends ${iso(fx.gapFrom)}, recent era starts ${iso(fx.gapBefore)}`;

    assert.deepEqual(eraJumps(bars), [], `served rows are connected: ${detail}`);
    if (!marked) {
      assert.equal(oldEra.length, 0, `no served row is at or before the old era's last bar unless the hole is marked: ${oldEra.length} are (${detail}, newest close ${newest?.close})`);
      if (newest) assert.ok(!isEraJump(newest.time, to + 1), `the newest served row connects to the cursor: ${detail}`);
    } else if (Number.isFinite(answer.gapBefore ?? answer.gap?.gapBefore)) {
      assert.ok((answer.gapBefore ?? answer.gap.gapBefore) > fx.gapFrom, `gapBefore points past the old era: ${detail}`);
    }
  });

  // Counterexample (unfixed): with the E1 store and need = 300, getBars returns 300 holed rows at or
  // before the cursor and liveServeMode({to, tf: '15', cachedCount: 300, needBase: 300}) returns
  // 'db' for
  //   - to = 2026-10-18T23:59:59.999Z (inside the hole): connected run 0, all 300 rows old era;
  //   - to = 2026-10-20T01:45Z (the recent era's 100th bar): connected run 100, era jump at row 200.
  // With 'db', loadBars never calls refreshRemote, so FXCM PriceHistoryAPI is never asked for the
  // missing range.
  test('E2 server: holed rows at or before a historical cursor do not count toward serving from the db', async () => {
    const { historicalServePlan, liveServeMode } = staged.candleDb;
    const hasPlan = typeof historicalServePlan === 'function';
    if (!hasPlan) {
      // Model check: the serve decision for to > 0 counts every cached row, and only 'sync' asks FXCM.
      const dbSrc = await readFile(CANDLE_DB_SRC, 'utf8');
      assert.match(dbSrc, /if \(Number\(to\) > 0\) return count >= Math\.min\(need, 250\) \? 'db' : 'sync';/, 'liveServeMode still counts every row for to > 0');
      const loadBars = await loadBarsSource();
      assert.match(loadBars, /const mode = liveServeMode\(\{\s*to,\s*tf: baseTf,\s*cachedCount: cached\.length,\s*needBase,/, 'loadBars still passes cached.length');
      assert.match(loadBars, /\} else if \(mode === 'sync' && phase === 'ready'\) \{\s*await refreshRemote\(\);/, 'only the sync mode refreshes from FXCM before answering');
    }

    const cases = [
      { label: 'cursor inside the hole', to: fx.cursorInHole },
      { label: "cursor at the recent era's 100th bar", to: fx.newer[99].time },
    ];
    const decisions = [];
    for (const c of cases) {
      const rows = db.getBars(fx.symbol, fx.tf, c.to, NEED);
      assert.equal(rows.length, NEED, `${c.label}: ${NEED} rows at or before the cursor`);
      assert.ok(isEraJump(rows.at(-1).time, c.to + 1) || eraJumps(rows).length > 0, `${c.label}: the rows are holed (${span(rows)})`);

      let decision;
      if (hasPlan) {
        const read = historicalRead(c.to);
        decision = planName(historicalServePlan({ runCount: read.bars.length, need: NEED, gap: read.answer.gap ?? null, verdict: null, ready: true, fills: 0 }));
      } else {
        decision = liveServeMode({ to: c.to, tf: fx.tf, cachedCount: rows.length, needBase: NEED });
      }
      decisions.push({ label: c.label, to: iso(c.to), rows: span(rows), decision });
    }

    const summary = JSON.stringify(decisions);
    for (const d of decisions) {
      assert.notEqual(d.decision, 'db', `${d.label}: holed rows must not be served from the db without asking FXCM: ${summary}`);
      if (hasPlan) assert.equal(d.decision, 'fill', `${d.label}: the plan fills the gap from FXCM: ${summary}`);
    }
  });
});

// --- E3: Mac engine history-reader, ranges and history-store ---

// The Mac engine's `remote` as today's unfixed VPS answers it: the newest `depth` rows at or
// before a cursor `to > 0` (candle-db readToStmt, `time <= ? ORDER BY time DESC LIMIT ?`), or the
// newest rows for a live read, in the {phase, count, bars} format with no gap fields and no
// continuity check. Every bars call is recorded.
function unfixedVpsRemote(series) {
  const calls = [];
  const remote = async p => {
    if (p?.op !== 'bars') return { phase: 'ready', quotes: [] };
    const to = Number(p.to) || 0;
    const depth = Number(p.depth) || 300;
    calls.push({ to, depth });
    const pool = to > 0 ? series.filter(b => b.time <= to) : series;
    const bars = pool.slice(-depth).map(b => ({ ...b }));
    return { phase: 'ready', count: bars.length, bars };
  };
  return { remote, calls };
}

// A temp-dir historyStore whose saves are also recorded, so the test sees exactly what
// history-reader.page wrote (the on-read cut of the fixed store cannot hide a holed save).
function spyStore(dir) {
  const real = historyStore(dir);
  const saves = [];
  return {
    saves,
    read: k => real.read(k),
    save(k, d) {
      saves.push({ k, end: d?.end, rows: (d?.rows ?? []).map(b => ({ ...b })) });
      real.save(k, d);
    },
  };
}

// history-store.save writes on setImmediate (tmp file, then rename). Wait until no tmp file is
// left and `files` snapshot files exist (bounded at about 1 s).
async function settleStoreWrites(dir, files) {
  for (let i = 0; i < 200; i++) {
    const names = await readdir(dir);
    if (!names.some(n => n.endsWith('.tmp')) && names.filter(n => n.endsWith('.json')).length >= files) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

// expectedBehavior 'engineStore' / 'engineRead': stored rows are connected, and the newest row
// connects to end + 1 unless end was lowered to that row.
function snapshotFaults(label, snap) {
  if (!snap?.rows?.length) return [];
  const faults = [];
  const jumps = eraJumps(snap.rows);
  if (jumps.length) {
    const j = jumps[0];
    faults.push(`${label}: holds ${span(snap.rows)} with an era jump ${iso(j.prevTime)} -> ${iso(j.nextTime)} at row ${j.index}`);
  }
  const last = snap.rows.at(-1).time;
  if (Number.isFinite(snap.end) && snap.end !== last && isEraJump(last, snap.end + 1)) {
    faults.push(`${label}: claims coverage to end ${iso(snap.end)} while its newest row is ${iso(last)}`);
  }
  return faults;
}

// Rows the engine hands to the chart for a cursor `to` past the older era's last bar (gapFrom):
// connected, no old-era row, and the newest row connects to to + 1. An empty or noData answer
// satisfies all three.
function servedFaults(label, res, to, fx) {
  const bars = res?.bars ?? [];
  const faults = [];
  const jumps = eraJumps(bars);
  if (jumps.length) faults.push(`${label}: serves ${span(bars)} with an era jump at row ${jumps[0].index}`);
  const old = bars.filter(b => b.time <= fx.gapFrom);
  if (old.length) faults.push(`${label}: serves ${old.length} old-era rows ending ${iso(old.at(-1).time)} (close ${old.at(-1).close}), noData=${res?.noData}`);
  const newest = bars.at(-1);
  if (newest && isEraJump(newest.time, to + 1)) faults.push(`${label}: newest served row ${iso(newest.time)} does not connect to the cursor ${iso(to)}`);
  return faults;
}

describe('P0 exploration: Mac engine history (E3)', () => {
  let root;

  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'nc-p0-e3-'));
  });
  after(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  // Counterexample (unfixed): XAUUSD 15m eras as in E1, remote = today's VPS read, now =
  // FIXTURE_NOW, request {op: 'bars', to, want: 300} (page sends depth 2400).
  //   - Page straddles the hole (to = the recent era's 101st bar − 1 = 2026-10-20T01:59:59.999Z):
  //     page serves 2400 rows 2024-08-29T00:00Z..2026-10-20T01:45Z with an era jump at row 2300
  //     (2024-10-02T23:45Z -> 2026-10-19T00:00Z); store.save('XAUUSD|15|back') gets the same 2400
  //     rows with end = the cursor, and a fresh store reads them back; page(to = gapBefore − 1 =
  //     2026-10-18T23:59:59.999Z) makes 0 remote calls and serves 2300 old-era rows from ranges,
  //     ending 2024-10-02T23:45Z (close 2646.19), no noData.
  //   - Cursor inside the hole (to = 2026-10-18T23:59:59.999Z): page serves 2400 old-era rows
  //     2024-08-27T22:00Z..2024-10-02T23:45Z; store.save('XAUUSD|15|back') stores them with end =
  //     2026-10-18T23:59:59.999Z (coverage claimed across the hole), read back after a restart;
  //     page(to = gapBefore − 1) serves the same 2400 old-era rows from ranges with 0 remote calls.
  test('E3 engine: a holed history page is cut before ranges, the |back snapshot and the chart', async () => {
    const fx = eraFixture('xauusd-15m');
    const backSlot = `${fx.key}|back`;
    const cases = [
      { label: 'page straddles the hole', to: fx.newer[100].time - 1 },
      { label: 'cursor inside the hole', to: fx.cursorInHole },
    ];
    const faults = [];
    const observed = [];

    for (const c of cases) {
      const vpsPage = fx.bars.filter(b => b.time <= c.to).slice(-2400);
      assert.ok(eraJumps(vpsPage).length > 0 || isEraJump(vpsPage.at(-1).time, c.to + 1), `${c.label}: the mocked VPS page is holed (${span(vpsPage)})`);

      const dir = await mkdtemp(path.join(root, 'page-'));
      const store = spyStore(dir);
      const { remote, calls } = unfixedVpsRemote(fx.bars);
      const reader = historyReader(remote, { now: () => FIXTURE_NOW, store });
      const holeCursor = fx.gapBefore - 1;
      let served;
      let atGap;
      let gapCalls;
      try {
        served = await reader.page({ op: 'bars', symbol: fx.symbol, tf: fx.tf, to: c.to, want: 300 });
        const before = calls.length;
        // ranges.read at gapBefore − 1, as the chart's next scroll-left request reaches it.
        atGap = await reader.page({ op: 'bars', symbol: fx.symbol, tf: fx.tf, to: holeCursor, want: 300 });
        gapCalls = calls.length - before;
      } finally {
        reader.close();
      }
      await settleStoreWrites(dir, new Set(store.saves.map(s => s.k)).size);
      // A fresh store on the same directory, as after an app restart.
      const persisted = await historyStore(dir).read(backSlot);

      faults.push(...servedFaults(`${c.label}: page(to=${iso(c.to)})`, served, c.to, fx));
      for (const s of store.saves) faults.push(...snapshotFaults(`${c.label}: store.save('${s.k}')`, s));
      faults.push(...snapshotFaults(`${c.label}: historyStore.read('${backSlot}') after restart`, persisted));
      faults.push(...servedFaults(`${c.label}: page(to=gapBefore-1=${iso(holeCursor)}) with ${gapCalls} remote call(s)`, atGap, holeCursor, fx));

      observed.push({
        case: c.label,
        to: iso(c.to),
        served: span(served?.bars ?? []),
        saves: store.saves.map(s => `${s.k} end=${iso(s.end)} ${span(s.rows)}`),
        persisted: persisted ? `end=${iso(persisted.end)} ${span(persisted.rows)}` : null,
        atGapBefore: { remoteCalls: gapCalls, noData: atGap?.noData, bars: span(atGap?.bars ?? []) },
      });
    }

    assert.deepEqual(faults, [], `the engine stores and serves only connected rows (old era ends ${iso(fx.gapFrom)}, recent era starts ${iso(fx.gapBefore)}): ${JSON.stringify(observed)}`);
  });

  // Counterexample (unfixed): back11Snapshot() (XAUUSD|120|back, at = FIXTURE_NOW, end = newest
  // bar + 2 h − 1) saved and read back through historyStore(tmp): read returns all 1741 rows
  // 2009-02-24T00:00Z..2026-03-18T23:00Z with an era jump at row 1705 (2009-09-09T23:00Z close
  // 991.2 -> 2026-03-16T01:00Z open 5004.68) instead of the 36 rows 2026-03-16T01:00Z..
  // 2026-03-18T23:00Z. After a restart, ensureLoaded replays the snapshot into ranges and
  // page(to = gapBefore − 1 = 2026-03-16T00:59:59.999Z) serves the 1705-row 2009 era ending at
  // gapFrom (close 991.2) with 0 remote calls.
  test('E3 engine: a saved |back snapshot shaped like history-v33-back-11.json is cut on read and its 2009 era is not served', async () => {
    const f = eraFixture('xauusd-2h-back-11');
    const { k, ...data } = back11Snapshot();
    assert.equal(k, 'XAUUSD|120|back');
    assert.ok(eraJumps(data.rows).length > 0, `the fixture snapshot holds the hole (${span(data.rows)})`);

    const dir = await mkdtemp(path.join(root, 'back11-'));
    historyStore(dir).save(k, data);
    await settleStoreWrites(dir, 1);

    const faults = [];
    const got = await historyStore(dir).read(k);
    const want = f.newer.map(b => b.time);
    if (!got) faults.push(`historyStore.read('${k}') returned nothing; expected ${span(f.newer)}`);
    else {
      const times = got.rows.map(b => b.time);
      if (JSON.stringify(times) !== JSON.stringify(want)) {
        faults.push(`historyStore.read('${k}') returned ${span(got.rows)}; expected only ${span(f.newer)}`);
      }
      faults.push(...snapshotFaults(`historyStore.read('${k}')`, got));
    }

    // After a restart, ensureLoaded replays the saved slots into ranges, and the chart's
    // scroll-left request reaches the hole cursor.
    const holeCursor = f.gapBefore - 1;
    const { remote, calls } = unfixedVpsRemote(f.bars);
    const reader = historyReader(remote, { now: () => FIXTURE_NOW, store: historyStore(dir) });
    let res;
    try {
      res = await reader.page({ op: 'bars', symbol: f.symbol, tf: f.tf, to: holeCursor, want: 300 });
    } finally {
      reader.close();
    }
    faults.push(...servedFaults(`after restart page(to=gapBefore-1=${iso(holeCursor)}) with ${calls.length} remote call(s)`, res, holeCursor, f));

    assert.deepEqual(faults, [], `only the 2026-03-16..2026-03-18 rows come back (old era ends ${iso(f.gapFrom)} close ${f.older.at(-1).close}, recent era starts ${iso(f.gapBefore)} open ${f.newer[0].open})`);
  });
});

// --- E4 (engine part): Mac engine paging in loadHistory ---

// loadHistory's `page(args, timeout)` as today's unfixed VPS answers it: the newest 300 rows
// (loadBars' default depth) at or before a cursor `to > 0`, in the {phase, count, bars} format
// with no gap fields and no continuity check. Every call is recorded.
function unfixedVpsPage(series, depth = 300) {
  const calls = [];
  const page = async args => {
    const to = Number(args?.to) || 0;
    const pool = to > 0 ? series.filter(b => b.time <= to) : series;
    const bars = pool.slice(-depth).map(b => ({ ...b }));
    calls.push({ to: iso(to), rows: span(bars) });
    return { phase: 'ready', count: bars.length, bars };
  };
  return { page, calls };
}

describe('P0 exploration: Mac engine paging (E4 engine part)', () => {
  // Counterexample (unfixed): USOIL 15m eras 2020-02-10..2020-03-17 (last bar 2020-03-17T23:45Z,
  // close 39.986) and 2026-08-03..2026-08-31 (first bar 2026-08-03T00:00Z, open 81.976), page =
  // today's VPS read (300 rows at or before the cursor), loadHistory(page, {to =
  // 2026-08-11T11:59:59.999Z, want: 650}, {limit: 650, anchor: 'to'}). The page calls are
  //   1. to = 2026-08-11T11:59:59.999Z -> 300 rows 2026-08-06T06:00Z..2026-08-11T11:45Z
  //   2. to = 2026-08-06T05:59:59.999Z -> 300 rows 2026-08-03T00:00Z..2026-08-06T05:45Z
  //   3. to = 2026-08-02T23:59:59.999Z -> 300 old-era rows 2020-03-12T17:00Z..2020-03-17T23:45Z
  // and the third page is joined (rows.concat(bars)) with no gap check. The result is 650 rows
  // 2020-03-17T10:30Z..2026-08-11T11:45Z with an era jump at row 50 (2020-03-17T23:45Z close 39.986
  // -> 2026-08-03T00:00Z open 81.976), noData = false and no gapBefore or gapFrom.
  test('E4 engine: loadHistory does not join an older page across a hole (second older page is the old USOIL 15m era)', async () => {
    const fx = eraFixture('usoil-15m');
    const PAGE = 300;
    const limit = 650;
    // The cursor sits right after the recent era's 600th bar, so the first page is newer[300..599],
    // the first older page newer[0..299] (it ends at the recent era's first bar) and the second
    // older page, at cursor gapBefore − 1, is the newest 300 rows of the 2020 era. need = 350 at the
    // first older page, so the parallel p2 prefetch (need > 350) stays off and the join under test
    // is the sequential one (fxcm-feed.mjs `const combined=rows.concat(bars);`).
    const to = fx.newer[2 * PAGE].time - 1;
    assert.ok(fx.newer.length > 2 * PAGE, `the recent era holds more than ${2 * PAGE} bars (${span(fx.newer)})`);
    assert.ok(fx.older.length >= PAGE, `the old era fills a whole page (${span(fx.older)})`);
    assert.ok(isEraJump(fx.gapFrom, fx.gapBefore), 'the fixture eras are separated by an era jump');
    const { page, calls } = unfixedVpsPage(fx.bars, PAGE);
    const secondOlder = await page({ to: fx.gapBefore - 1 });
    calls.length = 0;
    assert.ok(secondOlder.bars.every(b => b.time <= fx.gapFrom), `the mocked page at gapBefore − 1 answers with old-era rows only (${span(secondOlder.bars)})`);

    const args = { op: 'bars', symbol: fx.symbol, tf: fx.tf, to, want: limit };
    const res = await loadHistory(page, args, { limit, anchor: 'to', now: () => FIXTURE_NOW });
    const bars = res?.bars ?? [];

    const faults = [];
    const jumps = eraJumps(bars);
    if (jumps.length) {
      const j = jumps[0];
      const prev = bars[j.index - 1];
      const next = bars[j.index];
      faults.push(`result ${span(bars)} has an era jump at row ${j.index}: ${iso(j.prevTime)} close ${prev.close} -> ${iso(j.nextTime)} open ${next.open}`);
    }
    const old = bars.filter(b => b.time <= fx.gapFrom);
    if (old.length) faults.push(`result holds ${old.length} old-era rows ending ${iso(old.at(-1).time)} (close ${old.at(-1).close}), noData=${res?.noData}`);
    const newest = bars.at(-1);
    if (newest && isEraJump(newest.time, to + 1)) faults.push(`newest row ${iso(newest.time)} does not connect to the cursor ${iso(to)}`);
    if (Number.isFinite(res?.gapBefore) && res.gapBefore <= fx.gapFrom) faults.push(`gapBefore ${iso(res.gapBefore)} is not past the old era (ends ${iso(fx.gapFrom)})`);

    assert.deepEqual(
      faults,
      [],
      `loadHistory(to=${iso(to)}, limit=${limit}) appends only bars that connect (old era ends ${iso(fx.gapFrom)} close ${fx.older.at(-1).close}, recent era starts ${iso(fx.gapBefore)} open ${fx.newer[0].open}); page calls: ${JSON.stringify(calls)}`,
    );
  });
});

// --- E4 (Vela part): BarStore cache, CachingDataFeed.loadRange and the patched backfill ---
//
// The code under test is the vendored chunk-P5CV6FJE.js patched with the current vela-patches
// modules in build order (vela-patch-helper.test.mjs checks that module order equals the
// build.mjs chain order), sliced with helpers/vela-patch.mjs and run in vm contexts.

const VELA_P5 = 'chunk-P5CV6FJE.js';
const VELA_P5_MODULES = Object.freeze(['replay', 'series-guard']);
const VELA_FXCM_KEY = 'fxcm|XAUUSD|15';
const VELA_FXCM_CFG = Object.freeze({ symbol: 'FXCM:XAUUSD', timeframe: '15' });

// Module-scope helpers the series-guard fix injects next to `function symbolOf(key)` (design
// section 11: ncSeriesKeyOf, ncGap, ncKeepIncomingEra). The unfixed chunk has none; once they
// exist, the sliced code needs them in its vm context, together with the chunk's own key helpers.
function velaScopeOf(src) {
  return {
    functions: [
      ...[...src.matchAll(/^(?:async[ \t]+)?function[ \t]*\*?[ \t]*(nc[A-Z][\w$]*)[ \t]*\(/gm)].map(m => m[1]),
      'symbolOf',
      'seriesKey',
      'parseSymbol',
      'cacheKey',
    ],
    vars: [...[...src.matchAll(/^(?:var|let|const)[ \t]+(nc[A-Z][\w$]*)[ \t]*=/gm)].map(m => m[1]), 'normName'],
  };
}

// The Mac engine after its cut (design section 7, Property 3), as the WebView provider hands it to
// Vela: a cursor past the older era's last bar (gapFrom) gets only rows of the newer era, and a
// cursor at or before gapFrom still gets the older era (Replay date jumps). `from`, `to` and
// `limit` bound the answer as the FXCM provider bounds a range.
function engineAfterCut({ older, newer, gapFrom }) {
  return (cfg, range = {}) => {
    const to = range.to ?? Infinity;
    let rows = (to > gapFrom ? newer : older).filter(b => b.time <= to && (range.from == null || b.time >= range.from));
    if (range.limit != null) rows = rows.slice(-range.limit);
    return rows.map(b => ({ ...b }));
  };
}

const firstJump = bars => {
  const [j] = eraJumps(bars);
  return j ? `${span(bars)} with an era jump at row ${j.index}: ${iso(j.prevTime)} close ${bars[j.index - 1].close} -> ${iso(j.nextTime)} open ${bars[j.index].open}` : null;
};

describe('P0 exploration: Vela cache and backfill (E4 Vela part)', () => {
  // The test hook of design section 10 (`__ncSeriesGap(key, prevTime, nextTime)`), answered with
  // the era-jump oracle for fxcm| keys and undefined for every other key. It is installed on this
  // realm's globalThis (restored after the suite) and passed to every vm context, where it is the
  // context's globalThis.__ncSeriesGap.
  const hookCalls = [];
  const seriesGap = (key, prevTime, nextTime) => {
    hookCalls.push({ key: String(key), prevTime, nextTime });
    if (!String(key).startsWith('fxcm|')) return undefined;
    return isEraJump(prevTime, nextTime) ? 'hole' : 'connected';
  };
  let savedHook;

  before(() => {
    savedHook = Object.getOwnPropertyDescriptor(globalThis, '__ncSeriesGap');
    globalThis.__ncSeriesGap = seriesGap;
  });
  after(() => {
    if (savedHook) Object.defineProperty(globalThis, '__ncSeriesGap', savedHook);
    else delete globalThis.__ncSeriesGap;
  });

  // Counterexample (unfixed): the E1 XAUUSD 15m eras under fxcm|XAUUSD|15. The live load caches the
  // recent era (4,294 bars 2026-10-19T00:00Z..2026-12-22T16:15Z), then a scroll-left page holding the
  // old era (2,484 bars 2024-08-27T00:00Z..2024-10-02T23:45Z) is merged as the historical branch of
  // CachingDataFeed.loadRange merges a fetched page. BarStore.merge (chunk-P5CV6FJE.js:714-722)
  // keeps both: the store holds 6,778 bars 2024-08-27T00:00Z..2026-12-22T16:15Z with an era jump at
  // row 2484 (2024-10-02T23:45Z close 2646.19 -> 2026-10-19T00:00Z open 4100.62), before and after
  // the cache hit. The cache hit loadRange({to: 2026-10-20T01:45Z (the recent era's 100th bar),
  // limit: 300}) is answered from the store with 0 provider calls: 300 bars
  // 2024-09-30T19:00Z..2026-10-20T01:45Z with the same era jump at row 200 (200 old-era bars, then
  // 100 recent-era bars). The hook is consulted 0 times.
  test('E4 vela: the BarStore cache keeps one era per FXCM series and the loadRange cache hit serves no era jump', async () => {
    const fx = eraFixture('xauusd-15m');
    assert.ok(isEraJump(fx.gapFrom, fx.gapBefore), 'the fixture eras are separated by an era jump');
    const src = patchedChunk(VELA_P5, VELA_P5_MODULES);
    const scope = velaScopeOf(src);
    const ctx = createVelaContext({ globals: { __ncSeriesGap: seriesGap, isVariableDurationTimeframe, isDataUnavailableError } });
    const BarStore = loadClass(src, 'BarStore', { context: ctx, ...scope });
    const CachingDataFeed = loadClass(src, 'CachingDataFeed', { context: ctx, functions: ['dropForming', 'attachForming', 'estimateBars'], vars: ['PAGE_BARS', 'SINGLE_FETCH_BARS'] });
    assert.equal(vm.runInContext(`cacheKey(${JSON.stringify(VELA_FXCM_CFG.symbol)}, ${JSON.stringify(VELA_FXCM_CFG.timeframe)})`, ctx), VELA_FXCM_KEY, 'the FXCM chart market maps to the series key fxcm|XAUUSD|15');
    assert.equal(vm.runInContext('globalThis.__ncSeriesGap', ctx), seriesGap, 'the hook is the vm global');
    const hookBefore = hookCalls.length;

    const store = new BarStore();
    // The chart's live load caches the recent era (CachingDataFeed.loadSeries merges the bars it loads).
    store.merge(VELA_FXCM_KEY, fx.newer);
    store.markCovered(VELA_FXCM_KEY, fx.newer[0].time);
    // Scrolling left, a page with the old era (today's VPS answer for a cursor inside the hole, or a
    // Replay date jump) is merged and its coverage marked, as loadRange's historical branch does.
    store.merge(VELA_FXCM_KEY, fx.older);
    store.markCovered(VELA_FXCM_KEY, fx.older[0].time);
    const cachedAfterMerge = plain(store.get(VELA_FXCM_KEY) ?? []);

    // The cache-hit path (chunk-P5CV6FJE.js:1103-1118): a historical range inside the recent era.
    const engine = engineAfterCut(fx);
    const innerCalls = [];
    const inner = {
      async load(cfg) {
        innerCalls.push({ op: 'load', bars: cfg?.bars });
        return fx.newer.slice(-(cfg?.bars ?? 500)).map(b => ({ ...b }));
      },
      async loadRange(cfg, range) {
        innerCalls.push({ op: 'loadRange', range: { ...range } });
        return engine(cfg, range);
      },
    };
    const feed = new CachingDataFeed(inner, store);
    const to = fx.newer[99].time;
    const served = plain(await feed.loadRange({ ...VELA_FXCM_CFG }, { to, limit: NEED }));
    const cachedAfterHit = plain(store.get(VELA_FXCM_KEY) ?? []);

    const faults = [];
    const storeJump = firstJump(cachedAfterMerge);
    if (storeJump) faults.push(`store.get('${VELA_FXCM_KEY}') after both merges holds ${storeJump}`);
    const hitStoreJump = firstJump(cachedAfterHit);
    if (hitStoreJump) faults.push(`store.get('${VELA_FXCM_KEY}') after the cache hit holds ${hitStoreJump}`);
    const servedJump = firstJump(served);
    if (servedJump) faults.push(`loadRange({to: ${iso(to)}, limit: ${NEED}}) serves ${servedJump}`);
    const newest = served.at(-1);
    if (newest && isEraJump(newest.time, to + 1)) faults.push(`loadRange({to: ${iso(to)}}) serves a newest bar ${iso(newest.time)} that does not connect to the cursor`);

    const observed = {
      store: span(cachedAfterMerge),
      served: span(served),
      providerCalls: innerCalls,
      hookCalls: hookCalls.length - hookBefore,
    };
    assert.deepEqual(faults, [], `one era per series in the Vela cache, and the cache serves only connected bars (old era ends ${iso(fx.gapFrom)}, recent era starts ${iso(fx.gapBefore)}): ${JSON.stringify(observed)}`);
  });

  // Counterexample (unfixed): XAUUSD 15m from buildGappedSeries (seed 64): an old era of 9,000 bars
  // 2026-05-03T22:00Z..2026-09-16T16:45Z, a hole of 20 missing trading days (28.22 calendar days, so
  // the 30-day oracle does not flag the hole itself), and the loaded recent era of 400 bars
  // 2026-10-14T22:00Z..2026-10-21T05:45Z. backfillHistory(gen 1, requested 2400) on the fake
  // orchestrator, whose loader is the Mac engine after its cut:
  //   1. loadRange({to: 2026-10-14T22:00Z, limit: 2001}) -> the overlap bar only, so head = [],
  //      emptyAttempts = 1 and the skip cursor moves to oldest − max(15 min × 10,000, 48 h) =
  //      2026-07-02T18:00Z, 104 days back and past the hole;
  //   2. loadRange({to: 2026-07-02T18:00Z, limit: 2001}) -> 2,001 old-era bars
  //      2026-06-03T01:00Z..2026-07-02T18:00Z.
  // The second chunk is joined with no gap check: setBarSeries({preserveView: true}) receives 2,401
  // bars 2026-06-03T01:00Z..2026-10-21T05:45Z with an era jump at row 2001 (2026-07-02T18:00Z close
  // 2612.25 -> 2026-10-14T22:00Z open 4028.74, 104 days; the skip also leaves out the old-era bars
  // from 2026-07-02 to 2026-09-16), rawBars becomes that series and completeHistory('depth')
  // follows. The hook is consulted 0 times.
  test('E4 vela: the patched backfillHistory never joins the old era fetched after a skip cursor past a 20-trading-day hole', async () => {
    const series = buildGappedSeries({ symbol: 'XAUUSD', tf: '15', startDay: dayOf('2026-05-04'), eras: [9000, 400], gaps: [{ kind: 'hole', units: 20 }], seed: 64 });
    const [e0, e1] = series.eras;
    const older = series.bars.slice(e0.start, e0.end);
    const newer = series.bars.slice(e1.start, e1.end);
    const gapFrom = older.at(-1).time;
    const gapBefore = newer[0].time;
    assert.equal(refMissingUnits(gapFrom, gapBefore, '15', 'XAUUSD'), 20, 'the eras are separated by 20 missing trading days');
    assert.equal(expectedGapClass('15', 20), 'hole', '20 missing trading days is a hole in the D1 table');

    const src = patchedChunk(VELA_P5, VELA_P5_MODULES);
    assert.notEqual(
      extractMethod(src, 'EngineOrchestrator', 'backfillHistory'),
      extractMethod(readVendoredChunk(VELA_P5), 'EngineOrchestrator', 'backfillHistory'),
      'the backfillHistory under test is the one patched by vela-patches/series-guard.mjs',
    );
    const scope = velaScopeOf(src);
    const requested = newer.length + 2000;
    const engine = engineAfterCut({ older, newer, gapFrom });
    const ctrl = createFakeReplayController({
      market: { ...VELA_FXCM_CFG, bars: requested },
      rawBars: newer,
      replayQueue: null,
      loadRange: (market, range) => engine(market, range),
    });
    ctrl.marketUnavailable = (...args) => {
      ctrl.calls.push({ name: 'marketUnavailable', args: args.map(a => String(a)) });
    };
    const { context } = bindMethods(ctrl, src, {
      names: ['backfillHistory'],
      functions: scope.functions,
      vars: [...scope.vars, 'CHUNK_BARS'],
      globals: { __ncSeriesGap: seriesGap, isDataUnavailableError, isVariableDurationTimeframe },
    });
    const hookBefore = hookCalls.length;

    await ctrl.backfillHistory(ctrl.generation, requested);

    const answers = ctrl.feed.loadRange.calls.map(c => {
      const rows = engine(c.market, c.range);
      return { to: iso(c.range.to), limit: c.range.limit, answer: span(rows) };
    });
    const faults = [];
    ctrl.callsOf('setBarSeries').forEach(([bars], i) => {
      const jump = firstJump(bars);
      if (jump) faults.push(`setBarSeries call ${i} receives ${jump}`);
    });
    const rawJump = firstJump(ctrl.rawBars);
    if (rawJump) faults.push(`rawBars after the backfill hold ${rawJump}`);
    if (ctrl.rawBars.at(-1)?.time !== newer.at(-1).time) faults.push(`rawBars no longer end at the recent era's last bar ${iso(newer.at(-1).time)}`);

    const observed = {
      hole: { gapFrom: iso(gapFrom), gapBefore: iso(gapBefore), missingTradingDays: 20, days: ((gapBefore - gapFrom) / DAY_MS).toFixed(2) },
      loads: answers,
      setBarSeries: ctrl.callsOf('setBarSeries').map(([bars, opts]) => ({ bars: span(bars), opts })),
      completeHistory: ctrl.callsOf('completeHistory'),
      rawBars: span(ctrl.rawBars),
      hookCalls: hookCalls.length - hookBefore,
      logs: context.__logs,
    };
    assert.deepEqual(faults, [], `the backfill appends only bars that connect and stops at the hole (old era ${span(older)}, recent era ${span(newer)}): ${JSON.stringify(observed)}`);
  });
});

// --- E5: shared gap rule (desktop/fxcm/canonical-bars.mjs) ---

// The source of `export function <name>(` in canonical-bars.mjs, up to the next top-level function.
function canonicalFunctionSource(src, name) {
  const start = src.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `canonical-bars.mjs still exports ${name}`);
  const rest = src.slice(start + 1);
  const next = rest.search(/\n(?:export )?(?:async )?function /);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

// The gap rule history merges use: classifyBarGap (design D1, section 1) once canonical-bars.mjs
// exports it, else hasMissingTradingGap (canonical-bars.mjs:400-410), the only gap rule today.
function historyGapRule() {
  if (typeof canonicalBars.classifyBarGap === 'function') {
    return {
      via: 'classifyBarGap',
      judge: (prev, next, tf, symbol) => {
        const cls = canonicalBars.classifyBarGap(prev, next, tf, symbol);
        return { value: cls, hole: cls === 'hole' };
      },
    };
  }
  return {
    via: 'hasMissingTradingGap',
    judge: (prev, next, tf, symbol) => {
      const missing = canonicalBars.hasMissingTradingGap(prev, next, tf, symbol);
      return { value: missing, hole: missing === true };
    },
  };
}

const tfLabel = tf => (/^\d+$/.test(String(tf)) ? `${tf}m` : String(tf));

describe('P0 exploration: shared gap rule (E5)', () => {
  // Counterexample (unfixed): classifyBarGap is not exported, so the rule is hasMissingTradingGap.
  //   - XAUUSD D 2022-08-04T21:00Z -> 2024-08-06T21:00Z (520 missing trading days): false
  //   - XAUUSD W 2022-09-03T21:00Z -> 2024-09-07T21:00Z (104 missing weeks): false
  //   - USOIL M 2022-11-30T22:00Z -> 2024-12-31T22:00Z (24 missing months): false
  //   - AAPL.US 15m 2022-08-01T14:45Z -> 2024-08-01T13:30Z (520 missing trading days): false
  //   - EURUSD 15m 2025-12-24T21:45Z -> 2025-12-25T22:00Z (only Dec 25, 0 missing): true, so the
  //     holiday is reported as a hole (missedWeekdayTradingMs counts Dec 25 as about 22.7 h of
  //     weekday trading time)
  //   - EURUSD D 2025-12-23T22:00Z -> 2025-12-25T22:00Z (only Dec 25): false
  // Every two-year hole on D, W, M and the equity CFD reads as connected, while the intraday Dec 25
  // gap reads as a hole, so no rule tells a hole from a holiday.
  test('E5 gap rule: two-year holes on D, W, M and an equity CFD intraday series are holes, and a gap made only of Dec 25 is not', async () => {
    const rule = historyGapRule();
    if (rule.via === 'hasMissingTradingGap') {
      // Model check: today's only rule skips D, W, M and equity CFDs outright, and neither it nor
      // its weekday counter knows about holidays.
      const src = await readFile(CANONICAL_BARS_SRC, 'utf8');
      const gapFn = canonicalFunctionSource(src, 'hasMissingTradingGap');
      const missedFn = canonicalFunctionSource(src, 'missedWeekdayTradingMs');
      assert.match(gapFn, /if \(!Object\.hasOwn\(TF_MINUTES, tfStr\) \|\| \['D', 'W', 'M'\]\.includes\(tfStr\)\) return false;/, 'hasMissingTradingGap still returns false on D, W and M');
      assert.match(gapFn, /if \(isEquitySymbol\(symbol\)\) return false;/, 'hasMissingTradingGap still returns false on equity CFDs');
      assert.match(gapFn, /missedWeekdayTradingMs\(prevMs, nextMs\)/, 'hasMissingTradingGap still counts non-crypto time with missedWeekdayTradingMs');
      assert.doesNotMatch(gapFn + missedFn, /holiday/i, 'hasMissingTradingGap and missedWeekdayTradingMs still have no holiday handling');
    }

    // Two-year holes (D1 units: 520 trading days on D and intraday, 104 weeks on W, 24 months on
    // M), built on the FXCM grid with buildGappedSeries.
    const startDay = dayOf('2022-08-01');
    const holeCases = [
      { label: 'XAUUSD D', symbol: 'XAUUSD', tf: 'D', units: 520, eraBars: 5 },
      { label: 'XAUUSD W', symbol: 'XAUUSD', tf: 'W', units: 104, eraBars: 5 },
      { label: 'USOIL M', symbol: 'USOIL', tf: 'M', units: 24, eraBars: 5 },
      { label: 'AAPL.US 15m (equity CFD)', symbol: 'AAPL.US', tf: '15', units: 520, eraBars: 6 },
    ].map(c => {
      const series = buildGappedSeries({ symbol: c.symbol, tf: c.tf, startDay, eras: [c.eraBars, c.eraBars], gaps: [{ kind: 'hole', units: c.units }], seed: 5 });
      const gap = series.gaps[0];
      assert.equal(series.bars[gap.index - 1].time, gap.prevTime, `${c.label}: the gap follows the first era`);
      assert.equal(series.bars[gap.index].time, gap.nextTime, `${c.label}: the second era starts after the gap`);
      assert.equal(refMissingUnits(gap.prevTime, gap.nextTime, c.tf, c.symbol), c.units, `${c.label}: ${c.units} missing D1 units between the eras`);
      assert.equal(expectedGapClass(c.tf, c.units), 'hole', `${c.label}: ${c.units} units is a hole in the D1 table`);
      const days = (gap.nextTime - gap.prevTime) / DAY_MS;
      assert.ok(days > 1.8 * 365 && days < 2.2 * 365, `${c.label}: the hole spans about two years (${days.toFixed(1)} days)`);
      return { ...c, prev: gap.prevTime, next: gap.nextTime };
    });

    // A gap made only of Dec 25: EURUSD across Thu 25 Dec 2025, on 15m and on D.
    const xmas = closureShape('christmas', { symbol: 'EURUSD', year: 2025 });
    assert.equal(xmas.missingTradingDays, 0, 'Dec 25 never counts as a missing trading day');
    const holidayCases = ['15', 'D'].map(tf => {
      const s = closureSeries(xmas, { tf });
      assert.equal(refMissingUnits(s.prev.time, s.next.time, tf, xmas.symbol), 0, `EURUSD ${tfLabel(tf)}: only Dec 25 lies between the bars`);
      return { label: `EURUSD ${tfLabel(tf)} across Dec 25 2025`, symbol: xmas.symbol, tf, prev: s.prev.time, next: s.next.time };
    });

    const faults = [];
    const observed = [];
    for (const c of holeCases) {
      const r = rule.judge(c.prev, c.next, c.tf, c.symbol);
      observed.push({ case: c.label, prev: iso(c.prev), next: iso(c.next), units: c.units, [rule.via]: r.value });
      if (!r.hole) faults.push(`${c.label} ${iso(c.prev)} -> ${iso(c.next)} (${c.units} missing units): ${rule.via} = ${JSON.stringify(r.value)}, expected a hole`);
    }
    for (const c of holidayCases) {
      const r = rule.judge(c.prev, c.next, c.tf, c.symbol);
      observed.push({ case: c.label, prev: iso(c.prev), next: iso(c.next), units: 0, [rule.via]: r.value });
      if (r.hole) faults.push(`${c.label} ${iso(c.prev)} -> ${iso(c.next)} (0 missing trading days): ${rule.via} = ${JSON.stringify(r.value)}, expected no hole`);
    }

    assert.deepEqual(faults, [], `the history-merge gap rule (${rule.via}) tells holes from holidays: ${JSON.stringify(observed)}`);
  });
});

// --- E6: live candle invariants (design Property 5) on the FXCM and cTrader live paths ---
//
// Property 5: for any previous bar, bucket and stream of prices inside one bucket, the live path
// keeps the forming open fixed except when an official FXCM open replaces it, keeps high at least
// every streamed price and low at most every streamed price, never lowers volume, and ends with
// close = the last streamed price (the bid on FXCM). "An official FXCM open" is the open reconcile()
// takes from FXCM data (fxcm-candle-sync-lag rule, kept by 3.5): the server bar's open when that bar
// is official (volume > 0, or any equity CFD bar), else the official previous close when the
// previous bar connects. Prices are whole instrument ticks around a base, so streamed prices repeat
// the way real bids do.

const roundTo = (x, digits) => Number(x.toFixed(digits));
const arbTickOffset = () => fc.integer({ min: -6, max: 6 });
const e6Monday = dayOf('2026-01-05');

// Property 5 faults for one bucket. `steps` holds every bar the live path emitted for the bucket,
// in order, with the prices streamed into the bucket before that emit and the open the emit must
// carry. An emit before the first streamed price (the history head on subscribe) is checked for
// its open, valid OHLC and volume only.
function liveCandleFaults(label, steps) {
  const faults = [];
  let prevVolume = -Infinity;
  steps.forEach(({ bar, prices, open }, i) => {
    const at = `${label} emit ${i} after ${prices.length} price(s) [${prices.join(', ')}]: ${JSON.stringify(bar)}`;
    if (bar.open !== open) faults.push(`${at}: open ${bar.open}, expected ${open}`);
    if (!(bar.high >= Math.max(bar.open, bar.close) && bar.low <= Math.min(bar.open, bar.close))) faults.push(`${at}: invalid OHLC`);
    if (prices.length) {
      const hi = Math.max(...prices);
      const lo = Math.min(...prices);
      if (!(bar.high >= hi)) faults.push(`${at}: high ${bar.high} is below the streamed price ${hi}`);
      if (!(bar.low <= lo)) faults.push(`${at}: low ${bar.low} is above the streamed price ${lo}`);
      if (bar.close !== prices.at(-1)) faults.push(`${at}: close ${bar.close}, expected the last streamed price ${prices.at(-1)}`);
    }
    const volume = Number(bar.volume || 0);
    if (volume < prevVolume) faults.push(`${at}: volume fell from ${prevVolume} to ${volume}`);
    prevVolume = volume;
  });
  return faults;
}

// The open reconcile() may move the forming bar to, written independently of chooseLiveOpen: the
// official server open, else the official previous close when it connects, else the open shown.
function officialLiveOpen({ latest, closedPrev, time, step, equity, shownOpen }) {
  const official = b => Boolean(b) && (equity || Number(b.volume || 0) > 0);
  const connects = closedPrev && closedPrev.time < time && (!(Number.isFinite(step) && step > 0) || time - closedPrev.time <= 2 * step);
  if (official(latest)) return latest.open;
  if (official(closedPrev) && connects) return closedPrev.close;
  return shownOpen;
}

// The server's bar for the forming bucket at the moment it was read: it holds the first `seen`
// streamed prices (ticks after the read reach only the client), opens at `open` and may hold
// server-only extremes `widen` ticks beyond them.
function serverFormingBar({ time, open, seen, widen: [up, down], tick, digits, official, volume }) {
  return {
    time,
    open,
    high: roundTo(Math.max(open, ...seen) + up * tick, digits),
    low: roundTo(Math.min(open, ...seen) - down * tick, digits),
    close: seen.at(-1),
    volume: official ? volume : 0,
  };
}

const E6_FXCM_PRICES = Object.freeze({
  XAUUSD: Object.freeze({ digits: 2, base: 2600 }),
  EURUSD: Object.freeze({ digits: 5, base: 1.08 }),
  USOIL: Object.freeze({ digits: 3, base: 70 }),
  'AAPL.US': Object.freeze({ digits: 2, base: 190 }),
});

// fxcm-provider.js push(), same-bar branch: the per-tick update rule.
const FXCM_TICK_RULE_SRC = '?{...prev,close:q.bid,high:Math.max(prev.high,q.bid),low:Math.min(prev.low,q.bid)}';
const fxcmTickRule = (prev, bid) => ({ ...prev, close: bid, high: Math.max(prev.high, bid), low: Math.min(prev.low, bid) });

// One forming bucket through the FXCM pure helpers: startLiveBar from the shown previous bar, the
// push() tick rule for the next prices, reconcileLiveBar with the server bar once `beforeReconcile`
// prices are in (the server saw the first `serverSaw` of them), then the tick rule again.
const arbPureLiveCase = fc.record({
  symbol: fc.constantFrom(...Object.keys(E6_FXCM_PRICES)),
  tf: fc.constantFrom('1', '5', '15', '60', '240', 'D'),
  shownPrev: fc.boolean(),
  shownPrevOff: arbTickOffset(),
  ticks: fc.array(arbTickOffset(), { minLength: 1, maxLength: 12 }),
  beforeReconcile: fc.nat({ max: 1000 }),
  serverSaw: fc.nat({ max: 1000 }),
  latestKind: fc.constantFrom('official', 'provisional'),
  latestOpen: fc.constantFrom('first-price', 'official-prev-close', 'shown-open'),
  latestVolume: fc.integer({ min: 1, max: 500 }),
  widen: fc.tuple(fc.integer({ min: 0, max: 2 }), fc.integer({ min: 0, max: 2 })),
  closedKind: fc.constantFrom('official', 'provisional'),
  closedRevision: fc.integer({ min: -3, max: 3 }),
  closedConnects: fc.boolean(),
});

const E6_PURE_T = Date.UTC(2026, 5, 10, 14, 0); // Wed 10 Jun 2026 14:00 UTC

// The provider counterexample below, reduced to the pure helpers: XAUUSD 1m opens at the shown
// previous close 2600.01, bids 2600.00, 2600.01, 2600.00 reach the client, the official server bar
// saw only the first one (open = high = low = close = 2600.00, volume 1).
const E6_PURE_COUNTEREXAMPLE = Object.freeze({
  symbol: 'XAUUSD',
  tf: '1',
  shownPrev: true,
  shownPrevOff: 1,
  ticks: [0, 1, 0],
  beforeReconcile: 2,
  serverSaw: 0,
  latestKind: 'official',
  latestOpen: 'first-price',
  latestVolume: 1,
  widen: [0, 0],
  closedKind: 'official',
  closedRevision: 0,
  closedConnects: true,
});

function runPureLiveCase(pure, c) {
  const { digits, base } = E6_FXCM_PRICES[c.symbol];
  const tick = 10 ** -digits;
  const px = off => roundTo(base + off * tick, digits);
  const equity = /\.US$/.test(c.symbol);
  // reconcile() passes Infinity for D/W/M (consecutive calendar bars always connect).
  const step = c.tf === 'D' ? Infinity : Number(c.tf) * MINUTE_MS;
  const stepMs = Number.isFinite(step) ? step : DAY_MS;
  const time = E6_PURE_T;
  const prices = c.ticks.map(px);
  const m = 1 + (c.beforeReconcile % prices.length);
  const k = 1 + (c.serverSaw % m);
  const prevClose = px(c.shownPrevOff);
  const shownPrev = c.shownPrev ? { time: time - stepMs, open: prevClose, high: prevClose, low: prevClose, close: prevClose, volume: 0 } : null;

  const steps = [];
  let bar = plain(pure.startLiveBar(shownPrev, prices[0], time));
  const shownOpen = bar.open;
  steps.push({ bar, prices: prices.slice(0, 1), open: shownOpen });
  for (let i = 1; i < m; i++) {
    bar = fxcmTickRule(bar, prices[i]);
    steps.push({ bar, prices: prices.slice(0, i + 1), open: shownOpen });
  }

  const closedClose = roundTo((shownPrev ? prevClose : prices[0]) + c.closedRevision * tick, digits);
  const closedPrev = {
    time: c.closedConnects ? time - stepMs : time - 3 * stepMs,
    open: closedClose,
    high: closedClose,
    low: closedClose,
    close: closedClose,
    volume: c.closedKind === 'official' ? 25 : 0,
  };
  const latestOpen = c.latestOpen === 'first-price' ? prices[0] : c.latestOpen === 'official-prev-close' ? closedPrev.close : shownOpen;
  const latest = serverFormingBar({ time, open: latestOpen, seen: prices.slice(0, k), widen: c.widen, tick, digits, official: c.latestKind === 'official', volume: c.latestVolume });
  const open = officialLiveOpen({ latest, closedPrev, time, step, equity, shownOpen });
  const cur = bar;
  bar = plain(pure.reconcileLiveBar(cur, latest, closedPrev, step, { equity }));
  steps.push({ bar, prices: prices.slice(0, m), open });
  for (let i = m; i < prices.length; i++) {
    bar = fxcmTickRule(bar, prices[i]);
    steps.push({ bar, prices: prices.slice(0, i + 1), open });
  }

  const faults = liveCandleFaults(`${c.symbol} ${c.tf}`, steps);
  return {
    faults,
    detail: { symbol: c.symbol, tf: c.tf, equity, shownPrev, prices, beforeReconcile: m, serverSaw: k, cur, latest, closedPrev, reconciled: steps[m].bar },
  };
}

// One live FXCM chart through the real provider (fxcm-provider.js in the vm harness): bids inside
// the forming bucket B0 (push() same-bar rule), the first bid of B1 (push() continuous rollover),
// more B1 bids before the reconcile request, B1 bids while the request is in flight (the round
// trip), the server answer [B0 − 1, server B0, server B1] for reconcile(), then more B1 bids.
const arbProviderLiveCase = fc.record({
  symbol: fc.constantFrom('XAUUSD', 'EURUSD', 'USOIL'),
  tf: fc.constantFrom('1', '5', '15'),
  week: fc.integer({ min: 1, max: 45 }),
  weekday: fc.integer({ min: 1, max: 3 }), // Tuesday to Thursday
  slot: fc.nat({ max: 10_000 }),
  seed: fc.integer({ min: 1, max: 1_000_000 }),
  b0: fc.array(arbTickOffset(), { minLength: 1, maxLength: 3 }),
  b1Pre: fc.array(arbTickOffset(), { minLength: 1, maxLength: 3 }),
  b1Trip: fc.array(arbTickOffset(), { maxLength: 4 }),
  b1Post: fc.array(arbTickOffset(), { maxLength: 3 }),
  serverSaw: fc.nat({ max: 1000 }),
  latestKind: fc.constantFrom('official', 'provisional'),
  latestOpen: fc.constantFrom('first-price', 'official-prev-close', 'shown-open'),
  latestVolume: fc.integer({ min: 1, max: 500 }),
  widen: fc.tuple(fc.integer({ min: 0, max: 2 }), fc.integer({ min: 0, max: 2 })),
  closedKind: fc.constantFrom('official', 'provisional'),
  closedRevision: fc.integer({ min: -3, max: 3 }),
});

// Shrunk counterexample fast-check found on the unfixed provider (seed 1639114488), kept as an
// explicit example so the run is reproducible.
const E6_PROVIDER_COUNTEREXAMPLE = Object.freeze({
  symbol: 'XAUUSD',
  tf: '1',
  week: 1,
  weekday: 1,
  slot: 0,
  seed: 1,
  b0: [1],
  b1Pre: [0],
  b1Trip: [1, 0],
  b1Post: [],
  serverSaw: 0,
  latestKind: 'official',
  latestOpen: 'first-price',
  latestVolume: 1,
  widen: [0, 0],
  closedKind: 'official',
  closedRevision: 0,
});

async function runProviderLiveCase(c) {
  const { symbol, tf } = c;
  const { digits } = E6_FXCM_PRICES[symbol];
  const tick = 10 ** -digits;
  const step = Number(tf) * MINUTE_MS;
  const day = e6Monday + 7 * c.week + c.weekday;
  const slots = Math.floor((18 * HOUR_MS) / step);
  // B0 between 01:00 and 19:00 UTC on a Tuesday to Thursday: inside every FXCM session.
  const B0 = day * DAY_MS + HOUR_MS + (c.slot % slots) * step;
  const B1 = B0 + step;
  const history = makeBars({ symbol, tf, to: B1, count: 300, seed: c.seed });
  assert.equal(history.at(-1).time, B0, 'precondition: the history ends with the forming bar B0');
  const forming = history.at(-1);
  const px = off => roundTo(forming.close + off * tick, digits);

  const h = await createFxcmHarness({
    now: B0 + step - 20_000,
    random: () => 0.5,
    series: { [`${symbol}:${tf}`]: history },
    cells: [{ symbol: `FXCM:${symbol}`, timeframe: tf, bars: history }],
  });
  const [cell] = h.cells;
  await h.provider.getBars(symbol, tf, {});
  const sub = h.subscribeCell(cell);

  const streamed = new Map([[B0, []], [B1, []]]);
  const log = new Map([[B0, []], [B1, []]]);
  const stray = [];
  let stage = 'pre';
  let seen = 0;
  const collect = () => {
    for (; seen < sub.received.length; seen++) {
      const bar = sub.received[seen];
      if (!log.has(bar.time)) stray.push(bar);
      else log.get(bar.time).push({ bar, prices: streamed.get(bar.time).slice(), stage });
    }
  };
  collect();
  const send = async (bucket, bid, at) => {
    h.clock.set(at);
    h.ticks.push({ ticker: symbol, bid, time: at - 20 });
    streamed.get(bucket).push(bid);
    await h.timers.runPoll();
    await h.settle();
    collect();
  };

  let at = B0 + step - 20_000;
  for (const off of c.b0) await send(B0, px(off), (at += 200));
  at = B1 + 400;
  await send(B1, px(c.b1Pre[0]), at);
  assert.equal(h.timers.others(50).length, 1, 'precondition: the continuous rollover scheduled reconcile()');
  for (const off of c.b1Pre.slice(1)) await send(B1, px(off), (at += 20));

  const gate = deferred();
  h.native.respond('bars', p => (p.symbol === symbol && p.tf === tf && p.limit === '3' ? gate.promise : undefined));
  const reconciling = h.timers.runOther(50);
  await h.settle();
  assert.ok(h.native.ops('bars').some(r => r.params.limit === '3'), 'precondition: reconcile() requested bars');
  for (const off of c.b1Trip) await send(B1, px(off), (at += 150));

  const b0Prices = streamed.get(B0);
  const b1Prices = streamed.get(B1);
  const closedClose = roundTo(b0Prices.at(-1) + c.closedRevision * tick, digits);
  const closedPrev = {
    time: B0,
    open: forming.open,
    high: Math.max(forming.high, ...b0Prices, closedClose),
    low: Math.min(forming.low, ...b0Prices, closedClose),
    close: closedClose,
    volume: c.closedKind === 'official' ? forming.volume + 7 : 0,
  };
  const k = 1 + (c.serverSaw % b1Prices.length);
  const shownOpen = log.get(B1)[0]?.bar.open;
  const latestOpen = c.latestOpen === 'first-price' ? b1Prices[0] : c.latestOpen === 'official-prev-close' ? closedClose : shownOpen;
  const latest = serverFormingBar({ time: B1, open: latestOpen, seen: b1Prices.slice(0, k), widen: c.widen, tick, digits, official: c.latestKind === 'official', volume: c.latestVolume });
  const cur = plain(log.get(B1).at(-1)?.bar);
  gate.resolve({ phase: 'ready', bars: [history.at(-2), closedPrev, latest] });
  await reconciling;
  await h.settle();
  await h.idle.flush();
  await h.settle();
  stage = 'post';
  collect();
  h.native.respond('bars', null);
  for (const off of c.b1Post) await send(B1, px(off), (at += 150));

  const open = officialLiveOpen({ latest, closedPrev, time: B1, step, equity: false, shownOpen });
  const faults = [
    ...liveCandleFaults(`${symbol} ${tf} B0 ${iso(B0)}`, log.get(B0).map(e => ({ ...e, open: forming.open }))),
    ...liveCandleFaults(`${symbol} ${tf} B1 ${iso(B1)}`, log.get(B1).map(e => ({ ...e, open: e.stage === 'pre' ? shownOpen : open }))),
    ...stray.map(b => `emit for an unexpected bucket ${iso(b.time)}: ${JSON.stringify(b)}`),
  ];
  const shown = cell.bars.at(-1);
  const lastB1 = log.get(B1).at(-1)?.bar;
  if (!lastB1) faults.push('no B1 bar was emitted');
  else if (JSON.stringify(shown) !== JSON.stringify(lastB1)) faults.push(`the chart shows ${JSON.stringify(shown)}, the last emitted B1 bar is ${JSON.stringify(lastB1)}`);
  if (shown?.close !== b1Prices.at(-1)) faults.push(`price badge (last bar close) ${shown?.close}, latest bid ${b1Prices.at(-1)}`);
  return {
    faults,
    detail: {
      symbol,
      tf,
      B0: iso(B0),
      forming,
      b0Prices,
      b1Pre: b1Prices.slice(0, c.b1Pre.length),
      b1Trip: b1Prices.slice(c.b1Pre.length, c.b1Pre.length + c.b1Trip.length),
      b1Post: b1Prices.slice(c.b1Pre.length + c.b1Trip.length),
      serverSaw: k,
      cur,
      latest,
      closedPrev,
      emittedB1: log.get(B1).map(e => ({ stage: e.stage, ...e.bar })),
    },
  };
}

// cTrader (Pepperstone, IC Markets, BlackBull): createBarSubscription wired the way
// createCtraderProvider.subscribe wires it (lastBarBySeries as the base bar, updated by every
// snapshot; 'fx_1700' buckets for 4H and up), fed by a fake tick hub.
const E6_CTRADER = Object.freeze([
  Object.freeze({ symbol: 'EURUSD', type: 'forex', digits: 5, base: 1.08 }),
  Object.freeze({ symbol: 'XAUUSD', type: 'commodity', digits: 2, base: 2600 }),
  Object.freeze({ symbol: 'NAS100', type: 'index', digits: 2, base: 18000 }),
  Object.freeze({ symbol: 'BTCUSD', type: 'crypto', digits: 1, base: 46000 }),
]);

const arbCtraderLiveCase = fc.record({
  inst: fc.constantFrom(...E6_CTRADER),
  tf: fc.constantFrom('1', '5', '15', '60', '240'),
  week: fc.integer({ min: 1, max: 45 }),
  weekday: fc.integer({ min: 1, max: 3 }), // Tuesday to Thursday
  minute: fc.integer({ min: 60, max: 19 * 60 }),
  prevKind: fc.constantFrom('none', 'previous-bar', 'same-bucket-bar', 'previous-tick'),
  prevOff: arbTickOffset(),
  baseBar: fc.record({ open: arbTickOffset(), close: arbTickOffset(), up: fc.nat({ max: 4 }), down: fc.nat({ max: 4 }), volume: fc.integer({ min: 1, max: 900 }) }),
  ticks: fc.array(fc.record({ off: arbTickOffset(), at: fc.nat({ max: 9999 }) }), { minLength: 1, maxLength: 15 }),
});

function fakeTickHub() {
  const subs = new Map();
  return {
    subs,
    subscribe(symbol, cb) {
      subs.set(symbol, cb);
      return () => subs.delete(symbol);
    },
    emit(symbol, tick) {
      subs.get(symbol)?.(tick);
    },
  };
}

function runCtraderLiveCase(lib, c) {
  const { createBarSubscription, computeSessionBarBucket, computeTvBarBucket, timeframeToMs } = lib;
  const { symbol, type, digits, base } = c.inst;
  const tick = 10 ** -digits;
  const px = off => roundTo(base + off * tick, digits);
  const ms = timeframeToMs(c.tf);
  const bucketType = c.tf === '240' ? 'fx_1700' : type;
  const bucketOf = t => computeSessionBarBucket(t, ms, symbol, bucketType) ?? computeTvBarBucket(t, ms, false, symbol, bucketType);
  const day = e6Monday + 7 * c.week + c.weekday;
  const bucket = bucketOf(day * DAY_MS + c.minute * MINUTE_MS);
  const offsets = c.ticks.map(t => t.at).sort((a, b) => a - b);
  const stream = c.ticks.map((t, i) => ({ time: bucket + Math.floor((offsets[i] / 10_000) * ms), price: px(t.off) }));
  fc.pre(stream.every(s => bucketOf(s.time) === bucket));

  const prevBucket = bucketOf(bucket - 1);
  const prevClose = px(c.prevOff);
  const bb = c.baseBar;
  let lastBar = null;
  if (c.prevKind === 'previous-bar') lastBar = { time: prevBucket, open: prevClose, high: px(c.prevOff + 2), low: px(c.prevOff - 2), close: prevClose, volume: 60 };
  if (c.prevKind === 'same-bucket-bar') {
    lastBar = { time: bucket, open: px(bb.open), high: px(Math.max(bb.open, bb.close) + bb.up), low: px(Math.min(bb.open, bb.close) - bb.down), close: px(bb.close), volume: bb.volume };
  }
  const baseBar = lastBar ? { ...lastBar } : null;

  const hub = fakeTickHub();
  const snaps = [];
  const unsubscribe = createBarSubscription(hub, () => lastBar, symbol, c.tf, bar => snaps.push(bar), type, bar => {
    if (!lastBar || bar.time >= lastBar.time) lastBar = bar;
  }, bucketType);
  const faults = [];
  if (c.prevKind === 'previous-tick') {
    hub.emit(symbol, { time: bucket - 1, price: prevClose });
    if (snaps.length !== 1 || snaps[0].time !== prevBucket) faults.push(`a tick at ${iso(bucket - 1)} emitted ${JSON.stringify(snaps)}`);
  }

  const steps = [];
  const prices = [];
  for (const s of stream) {
    const before = snaps.length;
    hub.emit(symbol, s);
    prices.push(s.price);
    const fresh = snaps.slice(before);
    if (fresh.length !== 1 || fresh[0].time !== bucket) faults.push(`tick ${JSON.stringify(s)} emitted ${JSON.stringify(fresh)}, expected one bar at ${iso(bucket)}`);
    for (const bar of fresh) steps.push({ bar: { ...bar }, prices: prices.slice() });
  }
  unsubscribe();

  const open = c.prevKind === 'same-bucket-bar' ? baseBar.open : steps[0]?.bar.open;
  faults.push(...liveCandleFaults(`${symbol} ${c.tf} ${iso(bucket)}`, steps.map(s => ({ ...s, open }))));
  if (baseBar && c.prevKind === 'same-bucket-bar') {
    for (const [i, { bar }] of steps.entries()) {
      if (!(bar.high >= baseBar.high && bar.low <= baseBar.low)) faults.push(`emit ${i} ${JSON.stringify(bar)} does not cover the history bar ${JSON.stringify(baseBar)}`);
    }
  }
  return { faults, detail: { symbol, type, tf: c.tf, bucket: iso(bucket), prevKind: c.prevKind, baseBar, stream: stream.map(s => ({ time: iso(s.time), price: s.price })), emitted: steps.map(s => s.bar) } };
}

describe('P0 exploration: live candles (E6)', () => {
  // chart/broker-feeds.js pulls in workspace-cloud.mjs (reads window.localStorage at load) and
  // supabase-sync.js (binds document listeners unless window.__ncAutoRefreshWakeBound is set).
  // Only those browser globals are stubbed, and network APIs throw; the module is unchanged.
  const saved = new Map();
  const network = [];
  let lib;

  before(async () => {
    const mem = new Map();
    const storage = {
      getItem: k => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => { mem.set(k, String(v)); },
      removeItem: k => { mem.delete(k); },
      clear: () => { mem.clear(); },
      key: i => [...mem.keys()][i] ?? null,
      get length() { return mem.size; },
    };
    const stubs = {
      window: { localStorage: storage, __ncAutoRefreshWakeBound: true },
      fetch: async () => { network.push('fetch'); throw new Error('network blocked in tests'); },
      WebSocket: class { constructor() { network.push('WebSocket'); throw new Error('network blocked in tests'); } },
      EventSource: class { constructor() { network.push('EventSource'); throw new Error('network blocked in tests'); } },
    };
    for (const [name, value] of Object.entries(stubs)) {
      saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      globalThis[name] = value;
    }
    const { createBarSubscription } = await import('../../chart/broker-feeds.js');
    const { computeSessionBarBucket } = await import('../../chart/market-sessions.js');
    const { computeTvBarBucket, timeframeToMs } = await import('../../chart/custom-tf-providers.js');
    lib = { createBarSubscription, computeSessionBarBucket, computeTvBarBucket, timeframeToMs };
  });
  after(() => {
    for (const [name, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  });

  // Outcome on the unfixed code (v.1.1.1.67): the two FXCM tests FAIL and the cTrader test passes
  // (200 runs). Task 2.5 first expected all of E6 to pass; tasks.md now lists the FXCM parts as
  // expected failures, fixed in task 11.8.
  // Counterexample (pure): XAUUSD 1m, shown previous close 2600.01, so startLiveBar opens at
  // 2600.01; bids 2600.00, 2600.01, 2600.00 (cur = {open 2600.01, high 2600.01, low 2600.00, close
  // 2600.00, volume 0}); the official server bar saw only the first bid ({open = high = low = close
  // = 2600.00, volume 1}); the official previous close 2600.01 connects. reconcileLiveBar returns
  // {open 2600.00, high 2600.00, low 2600.00, close 2600.00, volume 1}: the open move is allowed,
  // but high 2600.00 is below the streamed bid 2600.01. Random runs alone miss it within 200 runs
  // (about 0.4% of cases fail), so the reduced case is an explicit example.
  // Counterexample (provider, fast-check seed 1639114488, shrunk): see E6_PROVIDER_COUNTEREXAMPLE;
  // reconcile() emits {open 2599.97, high 2599.97, low 2599.97, close 2599.97, volume 1} after the
  // bids 2599.97 (server saw it), 2599.98 and 2599.97 (round trip) on a B1 bar that opened at
  // 2599.98, so high 2599.97 is below the streamed bid 2599.98.
  // Cause: reconcileLiveBar (fxcm-provider.js:45-55) swaps cur.high (cur.low) for cur.close when the
  // open moves and cur.high === cur.open, which also drops bids received after the server read.
  test('E6 live: FXCM pure helpers (startLiveBar, the push() tick rule, reconcileLiveBar) keep the forming open, cover every price, keep volume and close at the last bid', async () => {
    assert.ok(providerSource().includes(FXCM_TICK_RULE_SRC), 'fxcm-provider.js push() still updates a same-bucket bar with the tick rule modeled here');
    const h = await createFxcmHarness({ now: E6_PURE_T + 30_000 });
    const pure = h.pure;
    assert.equal(typeof pure?.startLiveBar, 'function', 'window.__ncFxcmPure.startLiveBar is exposed');
    assert.equal(typeof pure?.reconcileLiveBar, 'function', 'window.__ncFxcmPure.reconcileLiveBar is exposed');
    fc.assert(
      fc.property(arbPureLiveCase, c => {
        const { faults, detail } = runPureLiveCase(pure, c);
        assert.deepEqual(faults, [], `live candle invariants: ${JSON.stringify(detail)}`);
      }),
      { numRuns: NUM_RUNS, examples: [[E6_PURE_COUNTEREXAMPLE]] },
    );
  });

  test('E6 live: FXCM provider push() and reconcile() in the harness keep the forming open, cover every bid, keep volume and close at the last bid', async () => {
    await fc.assert(
      fc.asyncProperty(arbProviderLiveCase, async c => {
        const { faults, detail } = await runProviderLiveCase(c);
        assert.deepEqual(faults, [], `live candle invariants: ${JSON.stringify(detail)}`);
      }),
      { numRuns: NUM_RUNS, examples: [[E6_PROVIDER_COUNTEREXAMPLE]] },
    );
  });

  test('E6 live: cTrader createBarSubscription with a fake tick hub keeps the forming open, covers every price, never lowers volume and closes at the last price', () => {
    assert.equal(typeof lib.createBarSubscription, 'function', 'chart/broker-feeds.js exports createBarSubscription');
    fc.assert(
      fc.property(arbCtraderLiveCase, c => {
        const { faults, detail } = runCtraderLiveCase(lib, c);
        assert.deepEqual(faults, [], `live candle invariants: ${JSON.stringify(detail)}`);
      }),
      { numRuns: NUM_RUNS },
    );
    assert.deepEqual(network, [], 'no network API was touched');
  });
});

// --- E7: Replay forward loading (vela-patches/replay.mjs on chunk-P5CV6FJE.js) ---
//
// The code under test is the patched EngineOrchestrator: replayLoadForward (the `replayMethods`
// pair, from build.mjs:1878), replayStep with the `stepLoadForward` pair (from :1882) and
// completeReveal with the `stepQueueDrained` pair (from :1890), bound to the fake controller of
// helpers/vela-patch.mjs and driven on its fake clock.

// Member names declared directly in the EngineOrchestrator class body (esbuild indents them by two
// spaces; method bodies are indented further).
function orchestratorMemberNames(src) {
  const { bodyStart, end } = locateClass(src, 'EngineOrchestrator');
  const names = new Set();
  for (const m of src.slice(bodyStart, end).matchAll(/^ {2}(?:static\s+)?(?:async\s+)?(?:\*\s*)?(?:(?:get|set)\s+)?([A-Za-z_$][\w$]*)\s*\(/gm)) names.add(m[1]);
  for (const kw of ['if', 'for', 'while', 'switch', 'catch', 'function', 'return']) names.delete(kw);
  return names;
}

// Methods the vela-patches modules add to EngineOrchestrator: today the five of REPLAY_METHOD_NAMES;
// the fix adds replayRetryForward (design section 11) and may add helpers. Found by diffing the
// patched and the vendored class, so the fixed controller binds without editing this test.
function addedOrchestratorMethods(patched, vendored) {
  const before = orchestratorMemberNames(vendored);
  return [...orchestratorMemberNames(patched)].filter(n => {
    if (before.has(n)) return false;
    try {
      extractMethod(patched, 'EngineOrchestrator', n);
      return true;
    } catch {
      return false;
    }
  });
}

describe('P0 exploration: Replay forward loading (E7)', () => {
  const TF = '15';
  const REVEALED = 300;
  const QUEUE = 900;
  // One autoplay beat per 50 ms of fake time, so the 160 bars left when forward loading starts last
  // 8 s, past the retries at about 0.6 s, 1.5 s and 4 s of design Property 6.
  const BEAT_MS = 50;
  const SETTLE_MS = 10_000;

  // Counterexample (unfixed): XAUUSD·FXCM 15m, fake clock 2026-12-22T16:30Z (live edge
  // 2026-12-22T15:30Z), 300 revealed bars from 2025-03-03T00:00Z and 900 queued bars ending
  // 2025-03-19T23:45Z, autoplay at one step per 50 ms. At beat 740 the queue is down to 160 bars and
  // the stepLoadForward pair calls replayLoadForward, which requests {from: 2025-03-19T23:45:00.001Z,
  // to: now, limit: 1200, anchor: 'from'}. That one chunk comes back empty, 643 days before the live
  // edge, and replayLoadForward sets replayForwardExhausted = true (`fresh.length === 0`). No retry
  // is scheduled (0 pending timers), so no further forward request is made although FXCM holds
  // 3,600 more connected bars. At beat 900 the queue is empty and the stepQueueDrained pair calls
  // endReplay('finished') with 1,200 bars revealed (2025-03-03T00:00Z..2025-03-19T23:45Z); no
  // replayPause and no replay:forward-stalled notice. Matches design Hypothesized Root Cause 7.
  test('E7 replay: one empty forward chunk far from the live edge does not exhaust forward loading, and draining the queue does not end Replay as finished', async () => {
    // Connected XAUUSD·FXCM 15m bars on the FXCM grid from 2025-03-03: 300 revealed, 900 queued and
    // 3,600 more that FXCM holds after the queue.
    const all = makeBars({ symbol: 'XAUUSD', tf: TF, from: '2025-03-03', count: REVEALED + QUEUE + 3600, seed: 71 });
    assert.deepEqual(eraJumps(all), [], 'the fixture series is connected');
    const rawBars = all.slice(0, REVEALED);
    const queue = all.slice(REVEALED, REVEALED + QUEUE);
    const queueTail = queue.at(-1).time;

    const vendored = readVendoredChunk(VELA_P5);
    const src = patchedChunk(VELA_P5, VELA_P5_MODULES);
    for (const n of ['replayStep', 'completeReveal']) {
      assert.notEqual(extractMethod(src, 'EngineOrchestrator', n), extractMethod(vendored, 'EngineOrchestrator', n), `${n} under test is the one patched by vela-patches/replay.mjs`);
    }
    const added = addedOrchestratorMethods(src, vendored);
    assert.ok(added.includes('replayLoadForward'), `vela-patches/replay.mjs still defines replayLoadForward (added methods: ${added.join(', ')})`);

    // The FXCM provider as Vela sees it: the first forward chunk comes back empty once (a transient
    // empty answer, for example an engine probe that timed out), and every later forward request
    // gets FXCM's connected bars after `from`. To-anchored requests get the bars at or before `to`.
    let beat = 0;
    const forward = [];
    let ctrl;
    const answer = (market, range = {}) => {
      if (range.anchor === 'from') {
        const rows = forward.length === 0 ? [] : all.filter(b => b.time >= range.from && (range.to == null || b.time <= range.to)).slice(0, range.limit ?? 1200);
        forward.push({ from: range.from, to: range.to, limit: range.limit, answered: rows.length, beat, at: ctrl.timers.now() });
        return rows.map(b => ({ ...b }));
      }
      let rows = all.filter(b => b.time <= (range.to ?? Infinity));
      if (range.limit != null) rows = rows.slice(-range.limit);
      return rows.map(b => ({ ...b }));
    };

    // Series hooks of design section 10, modeled for this case: the series is connected (era-jump
    // oracle), and the provider has no definite forward end (the cursor is far from the newest live
    // bar and no gap mark exists), so __ncSeriesForwardEnd answers undefined.
    const forwardEndCalls = [];
    const globals = {
      __ncSeriesGap: (key, a, b) => (String(key).startsWith('fxcm|') ? (isEraJump(a, b) ? 'hole' : 'connected') : undefined),
      __ncSeriesForwardEnd: (key, after) => {
        forwardEndCalls.push({ key: String(key), after });
        return undefined;
      },
      isDataUnavailableError,
      isVariableDurationTimeframe,
    };

    ctrl = createFakeReplayController({ market: { ...VELA_FXCM_CFG, bars: REVEALED }, rawBars, replayQueue: queue, replayPlaying: true, loadRange: answer });
    ctrl.replayTickFetches = new Map();
    ctrl.replayTickSource = null;
    const scope = velaScopeOf(src);
    const { context } = bindMethods(ctrl, src, {
      names: [...new Set([...added, 'replayStep', 'completeReveal'])],
      functions: scope.functions,
      vars: scope.vars,
      globals,
    });
    const tfMs = 15 * MINUTE_MS;
    const liveEdge = ctrl.timers.now() - Math.max(4 * tfMs, 240_000);

    // Autoplay over the 900 queued bars: one step per beat, as replayAdvance steps a bar without ticks.
    let exhaustedAfterEmpty;
    let queueAfterEmpty;
    const endBeats = [];
    for (beat = 1; beat <= QUEUE && ctrl.replayQueue; beat += 1) {
      const endsBefore = ctrl.callsOf('endReplay').length;
      ctrl.replayStep();
      await ctrl.timers.advance(BEAT_MS);
      if (exhaustedAfterEmpty === undefined && forward.length > 0) {
        exhaustedAfterEmpty = ctrl.replayForwardExhausted;
        queueAfterEmpty = ctrl.replayQueue?.length ?? null;
      }
      for (const [reason] of ctrl.callsOf('endReplay').slice(endsBefore)) endBeats.push({ beat, reason, revealed: span(ctrl.rawBars) });
    }
    const beats = beat - 1;
    await ctrl.timers.advance(SETTLE_MS);

    assert.ok(forward.length >= 1 && forward[0].answered === 0, `the queue running low requested a forward chunk that came back empty (forward requests: ${JSON.stringify(forward)})`);
    assert.ok(forward[0].from - 1 < liveEdge, `the empty chunk starts after ${iso(forward[0].from - 1)}, far from the live edge ${iso(liveEdge)}`);

    const faults = [];
    if (exhaustedAfterEmpty !== false) {
      faults.push(`replayForwardExhausted is ${exhaustedAfterEmpty} after one empty forward chunk {from: ${iso(forward[0].from)}, limit: ${forward[0].limit}, anchor: 'from'} with ${queueAfterEmpty} bars still queued, ${Math.round((liveEdge - forward[0].from) / DAY_MS)} days before the live edge`);
    }
    const finished = ctrl.callsOf('endReplay').filter(([reason]) => reason === 'finished');
    if (finished.length > 0) {
      const first = endBeats.find(e => e.reason === 'finished');
      faults.push(`endReplay('finished') is called ${finished.length} time(s)${first ? `, first at beat ${first.beat} of ${QUEUE} with ${first.revealed} revealed` : ' after the beats'}, although FXCM holds ${all.length - REVEALED - QUEUE} more connected bars after ${iso(queueTail)}`);
    }
    const newest = Math.max(ctrl.rawBars.at(-1)?.time ?? 0, ctrl.replayQueue?.at(-1)?.time ?? 0);
    const appended = newest > queueTail;
    const stalls = ctrl.events.of('replay:forward-stalled');
    const stalled = ctrl.callsOf('replayPause').length > 0 && stalls.length === 1;
    if (!appended && !stalled) {
      faults.push(`Replay stops advancing: no bar after the queue tail ${iso(queueTail)} was appended, and no pause with one replay:forward-stalled notice followed`);
    }

    const observed = {
      liveEdge: iso(liveEdge),
      queueTail: iso(queueTail),
      beats,
      forward: forward.map(f => ({ from: iso(f.from), limit: f.limit, answered: f.answered, beat: f.beat, afterMs: f.at - forward[0].at })),
      exhaustedAfterEmpty,
      queueAfterEmpty,
      endReplay: endBeats,
      endReplayAfterBeats: ctrl.callsOf('endReplay').length - endBeats.length,
      revealed: span(ctrl.rawBars),
      queued: ctrl.replayQueue ? span(ctrl.replayQueue) : null,
      replayPause: ctrl.callsOf('replayPause').length,
      forwardStalled: stalls,
      forwardEndCalls: forwardEndCalls.length,
      pendingTimers: ctrl.timers.pending().length,
      logs: context.__logs,
    };
    assert.deepEqual(faults, [], `forward loading is exhausted only at the live edge or on a no-data answer, and Replay keeps advancing past the queued bars: ${JSON.stringify(observed)}`);
  });
});

// --- E8: Replay request phases (fxcm-provider.js), the engine forward probe (fxcm-feed.mjs) and
// the Replay exit (tv-replay.js) ---

const HISTORY_READER_SRC = new URL('../fxcm/history-reader.mjs', import.meta.url);
const FXCM_FEED_SRC = new URL('../fxcm-feed.mjs', import.meta.url);
const TV_REPLAY_SRC = new URL('../macos/tv-replay.js', import.meta.url);

// FIXTURE_NOW is Tue 2026-12-22 16:30Z, inside every FXCM session.
const E8_T0 = FIXTURE_NOW;

// The chart cell DOM that fxcm-provider.js status() writes the statusline into: status() hides the
// market icon (.vela-sl-market) and shows a [data-fxcm-status] badge whose title is the state text
// ('Feed offline', 'Market Closed', ...), or removes the badge when the state is ''. `state` reads
// the badge title, or '' when there is no badge.
function statusProbe(cell) {
  let badge = null;
  const icon = {
    dataset: {},
    style: { setProperty() {}, removeProperty() {} },
    after(el) {
      badge = el;
      el.remove = () => {
        if (badge === el) badge = null;
      };
    },
  };
  const host = { querySelector: sel => (sel === '.vela-sl-market' ? icon : sel === '[data-fxcm-status]' ? badge : null) };
  cell.renderer.wrapper = { closest: sel => (sel === '.vela-cell' ? host : null) };
  return {
    get state() {
      return badge?.title ?? '';
    },
  };
}

// One E8a case: a live XAUUSD·FXCM 15m chart (the statusline under test) plus one Replay-scoped
// bars request (to > 0, or anchor 'from') for a native or custom timeframe whose native answer is a
// non-ready phase. "The next poll delay" is the delay poll() schedules when its tick answer is one
// transient blip ({phase: 'offline'}), which the provider rides out while its phase is ready
// (poll(): "Keep live state on a single transient timeout/blip and retry promptly"); it is taken
// once before the request and once after it.
async function runScopedPhaseCase({ tf, baseTf, range, result }) {
  const rows15 = makeBars({ symbol: 'XAUUSD', tf: '15', to: E8_T0 + 15 * MINUTE_MS, count: 300, seed: 81 });
  const rows5 = makeBars({ symbol: 'XAUUSD', tf: '5', to: E8_T0 + 5 * MINUTE_MS, count: 600, seed: 82 });
  const h = await createFxcmHarness({
    now: E8_T0 + MINUTE_MS,
    random: () => 0.5,
    series: { 'XAUUSD:15': rows15, 'XAUUSD:5': rows5 },
    cells: [{ symbol: 'FXCM:XAUUSD', timeframe: '15', bars: rows15 }],
  });
  const [cell] = h.cells;
  const status = statusProbe(cell);
  await h.provider.getBars('XAUUSD', '15', {});
  h.subscribeCell(cell);

  let bid = rows15.at(-1).close;
  const readyPoll = async () => {
    h.clock.advance(200);
    bid = roundTo(bid + 0.01, 2);
    h.ticks.push({ ticker: 'XAUUSD', bid });
    await h.timers.runPoll();
    await h.settle();
  };
  const blipPoll = async () => {
    h.clock.advance(200);
    h.native.respond('ticks', () => ({ phase: 'offline' }));
    try {
      await h.timers.runPoll();
    } finally {
      h.native.respond('ticks', null);
    }
    await h.settle();
    return { delay: h.timers.poll?.delay ?? null, phase: h.debug()?.phase, statusline: status.state };
  };
  const snapshot = () => ({ phase: h.debug()?.phase, statusline: status.state });

  await readyPoll();
  const blipBefore = await blipPoll();
  await readyPoll();
  const before = snapshot();

  const requests = [];
  h.native.respond('bars', p => {
    if (p.symbol !== 'XAUUSD' || p.tf !== baseTf || !(Number(p.to) > 0 || p.anchor === 'from')) return undefined;
    requests.push({ tf: p.tf, to: p.to, from: p.from, limit: p.limit, anchor: p.anchor });
    return { phase: result };
  });
  let answer;
  try {
    answer = plain(await h.provider.getBars('XAUUSD', tf, range));
  } finally {
    h.native.respond('bars', null);
  }
  await h.settle();
  const after = snapshot();
  const blipAfter = await blipPoll();
  return { before, after, blipBefore, blipAfter, requests, answer: Array.isArray(answer) ? answer.length : answer, network: h.network.attempts.length };
}

// A Replay tape far from the live edge, loaded into tv-replay.js in vm the way tv-replay.test.mjs
// loads it, with a vm clock fixed at `now` (Date.now() and new Date()). `globals` adds or replaces
// context globals (E10: series hooks, tracked timers) and `windowProps` adds window properties.
async function loadTvReplayAt(now, { globals = {}, windowProps = {} } = {}) {
  class ClockDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(now);
      else super(...args);
    }
    static now() {
      return now;
    }
  }
  const window = Object.assign(new EventTarget(), { __ncActiveWorkspace: null, ...windowProps });
  const document = Object.assign(new EventTarget(), { readyState: 'complete', querySelector: () => null });
  vm.runInNewContext(await readFile(TV_REPLAY_SRC, 'utf8'), {
    window,
    document,
    setTimeout,
    clearTimeout,
    Map,
    Set,
    Date: ClockDate,
    Math,
    Number,
    String,
    Array,
    Boolean,
    ...globals,
  });
  return window.__ncTvReplay;
}

describe('P0 exploration: Replay request phases, forward probe and exit (E8)', () => {
  // Counterexample (unfixed): harness clock 2026-12-22T16:31Z, a live XAUUSD·FXCM 15m chart, ready
  // provider, statusline ''. One scoped request answered {phase: 'timeout'} or {phase: 'offline'}:
  //   - native 15m {to: 2026-12-19T16:30Z, limit: 900} (fetchBarSlice, fxcm-provider.js:1426);
  //   - native 15m {from: 2026-12-17T16:30:00.001Z, limit: 1200, anchor: 'from'} (same site);
  //   - custom 10m {from: …, anchor: 'from'} -> base 5m {to: '0', from, limit: 1500, anchor: 'from'}
  //     (fetchCustomBars, :1556);
  //   - custom 10m {to: 2026-12-19T16:30Z} -> base 5m {to, limit: 1500} (:1576).
  // In all 8 cases the provider phase goes ready -> timeout (or offline), the live chart's
  // statusline goes '' -> 'Feed offline' (status(), :677), and the next poll that meets one
  // transient tick blip takes the feed offline and waits 3500 ms (phase offline, :1938) instead of
  // riding it out with a 700 ms retry while ready (measured on the same harness before the
  // request). Matches design Hypothesized Root Cause 8 (request results set the provider phase).
  test('E8a provider: a to > 0 or from-anchored bars result that is not ready leaves the provider phase, the statusline and the next poll delay unchanged', async () => {
    const replayTo = E8_T0 - 3 * DAY_MS;
    const replayFrom = E8_T0 - 5 * DAY_MS + 1;
    const kinds = [
      { label: 'native 15m, to > 0', tf: '15', baseTf: '15', range: { to: replayTo, limit: 900 } },
      { label: "native 15m, anchor 'from'", tf: '15', baseTf: '15', range: { from: replayFrom, limit: 1200, anchor: 'from' } },
      { label: "custom 10m, anchor 'from'", tf: '10', baseTf: '5', range: { from: replayFrom, limit: 1200, anchor: 'from' } },
      { label: 'custom 10m, to > 0', tf: '10', baseTf: '5', range: { to: replayTo, limit: 900 } },
    ];
    const faults = [];
    const observed = [];
    for (const kind of kinds) {
      for (const result of ['timeout', 'offline']) {
        const label = `${kind.label}, result {phase: '${result}'}`;
        const r = await runScopedPhaseCase({ ...kind, result });
        assert.equal(r.before.phase, 'ready', `${label}: precondition, the provider is ready before the request`);
        assert.equal(r.before.statusline, '', `${label}: precondition, the live chart shows no statusline state before the request`);
        assert.equal(r.blipBefore.phase, 'ready', `${label}: precondition, one transient tick blip keeps the provider ready`);
        assert.ok(r.requests.length >= 1, `${label}: precondition, the scoped request reached the native bridge`);
        assert.equal(r.network, 0, `${label}: no network API was touched`);
        observed.push({ case: label, requests: r.requests, before: r.before, after: r.after, blipBefore: r.blipBefore, blipAfter: r.blipAfter });
        if (r.after.phase !== r.before.phase) faults.push(`${label}: provider phase ${r.before.phase} -> ${r.after.phase}`);
        if (r.after.statusline !== r.before.statusline) faults.push(`${label}: live chart statusline '${r.before.statusline}' -> '${r.after.statusline}'`);
        if (r.blipAfter.delay !== r.blipBefore.delay) faults.push(`${label}: next poll delay after one tick blip ${r.blipBefore.delay} ms -> ${r.blipAfter.delay} ms (phase ${r.blipAfter.phase})`);
        if (r.blipAfter.phase !== r.blipBefore.phase) faults.push(`${label}: provider phase after one tick blip ${r.blipBefore.phase} -> ${r.blipAfter.phase}`);
      }
    }
    assert.deepEqual(faults, [], `a Replay-scoped request result never changes the provider phase, the statusline or the poll cadence: ${JSON.stringify(observed)}`);
  });

  // Counterexample (unfixed): loadHistory(page = today's VPS read with 2400 rows per page, {to:
  // 2026-12-22T16:30Z, want: 1200}, {from, limit: 1200, anchor: 'from'}), which runs
  // loadForwardHistory (fxcm-feed.mjs:367-420):
  //   - XAUUSD 1m, old era 2024-09-30..2024-10-02T23:59Z, new era 2026-11-30T00:00Z..2026-12-22T16:29Z,
  //     from = 2024-10-02T23:59:00.001Z (the Replay tape ends at the old era's last bar): six stride
  //     probes inside the hole get the old era's last 2400 bars, the seventh (to = now) gets the
  //     newest 2400 new-era bars and three rewinds walk back through the new era until the 10-attempt
  //     limit: {phase: 'timeout', bars: [], noData: false} after 10 page calls. Expected: ready, no
  //     bars, noData true.
  //   - XAUUSD 15m (E1 eras), from = 2024-10-02T23:45:00.001Z: {phase: 'ready', bars: 1200 rows
  //     2026-10-19T00:00Z..2026-11-05T01:45Z, noData: false} after 6 page calls, a chunk that starts
  //     747 days after `from` and that Replay would append after the 2024-10-02 bars. Expected:
  //     ready, no bars, noData true.
  //   - XAUUSD 1m, from = 2024-10-02T22:20Z (100 bars before the hole): ready with the 100-bar
  //     connected prefix 2024-10-02T22:20Z..23:59Z, as expected (no gapAfter).
  // The timeout comes from the 10-attempt limit, not the 17.5 s deadline, and only when the new era
  // is dense enough (1m); on 15m the probe joins across the hole instead. Both refine design
  // Hypothesized Root Cause 8 (no gap check in loadForwardHistory: a hole is strided over like a
  // closure).
  test('E8b engine: the forward probe returns phase ready with the connected prefix when the pages after `from` hold a hole', async () => {
    // Model check: the engine sends from-anchored loads with compact = false, so history-reader asks
    // the VPS for 2400 rows per page, and unfixedVpsPage(series, 2400) below answers like today's VPS.
    const readerSrc = await readFile(HISTORY_READER_SRC, 'utf8');
    const feedSrc = await readFile(FXCM_FEED_SRC, 'utf8');
    assert.match(readerSrc, /const depth=p\.compact\?300:2400;/, 'history-reader.page still asks for 2400 rows on non-compact pages');
    assert.match(feedSrc, /compact:anchor!=='from'&&limit<=120/, 'recentCharts still sends from-anchored loads as non-compact');
    assert.match(feedSrc, /if\(anchor==='from'&&from>0\)\{\s*return loadForwardHistory\(page,args,from,target,deadline,now,readForward\);/, "loadHistory still runs loadForwardHistory for anchor 'from'");

    const LIMIT = 1200;
    const m1Older = makeBars({ symbol: 'XAUUSD', tf: '1', from: '2024-09-30', to: '2024-10-02', price: { start: 2630, end: 2647 }, seed: 83 });
    const m1Newer = makeBars({ symbol: 'XAUUSD', tf: '1', from: '2026-11-30', to: E8_T0, price: { start: 3700, end: 3609 }, seed: 84 });
    const fx15 = eraFixture('xauusd-15m');
    const series = {
      m1: { label: 'XAUUSD 1m', tf: '1', older: m1Older, newer: m1Newer },
      m15: { label: 'XAUUSD 15m (E1 eras)', tf: '15', older: fx15.older, newer: fx15.newer },
    };
    const cases = [
      { label: 'Replay tape at the old 1m era end', s: series.m1, from: m1Older.at(-1).time + 1 },
      { label: 'Replay tape at the old 15m era end', s: series.m15, from: fx15.gapFrom + 1 },
      { label: '100 bars before the 1m hole', s: series.m1, from: m1Older.at(-100).time },
    ];

    const faults = [];
    const observed = [];
    for (const c of cases) {
      const { older, newer, tf } = c.s;
      assert.ok(isEraJump(older.at(-1).time, newer[0].time), `${c.label}: the eras are separated by an era jump`);
      const all = older.concat(newer);
      // The connected prefix: bars at or after `from` up to the first hole, and none when the first
      // bar at or after `from` does not connect to the bar before it.
      const atOrAfter = all.filter(b => b.time >= c.from);
      const beforeFrom = all.filter(b => b.time < c.from).at(-1);
      const expected = [];
      for (const b of atOrAfter) {
        const prev = expected.at(-1) ?? beforeFrom;
        if (prev && isEraJump(prev.time, b.time)) break;
        expected.push(b);
      }
      const want = expected.slice(0, LIMIT);
      const { page, calls } = unfixedVpsPage(all, 2400);
      const args = { op: 'bars', symbol: 'XAUUSD', tf, to: E8_T0, want: LIMIT, compact: false };
      const res = await loadHistory(page, args, { from: c.from, limit: LIMIT, anchor: 'from', now: () => E8_T0 });
      const bars = res?.bars ?? [];
      const label = `${c.label}: loadHistory({from: ${iso(c.from)}, to: ${iso(E8_T0)}, limit: ${LIMIT}, anchor: 'from'})`;
      observed.push({ case: c.label, from: iso(c.from), oldEraEnds: iso(older.at(-1).time), newEraStarts: iso(newer[0].time), phase: res?.phase, bars: span(bars), noData: res?.noData, gapAfter: Number.isFinite(res?.gapAfter) ? iso(res.gapAfter) : res?.gapAfter, pageCalls: calls.length, expected: span(want) });
      if (res?.phase !== 'ready') faults.push(`${label} returns phase ${res?.phase} with ${span(bars)} after ${calls.length} page calls, expected ready with ${span(want)}`);
      else if (JSON.stringify(bars.map(b => b.time)) !== JSON.stringify(want.map(b => b.time))) faults.push(`${label} returns ${span(bars)}, expected the connected prefix ${span(want)}`);
      if (res?.phase === 'ready' && res.noData !== (want.length === 0)) faults.push(`${label} returns noData ${res.noData} with an expected prefix of ${want.length} bars`);
      if (Number.isFinite(res?.gapAfter) && !(res.gapAfter > older.at(-1).time)) faults.push(`${label} returns gapAfter ${iso(res.gapAfter)}, not after the old era (ends ${iso(older.at(-1).time)})`);
    }
    assert.deepEqual(faults, [], `the forward probe returns ready with the connected prefix at a hole: ${JSON.stringify(observed)}`);
  });

  // Counterexample (unfixed): XAUUSD·FXCM 15m, vm clock 2026-12-22T16:30Z (live edge 15:30Z), tape
  // of 500 bars 2026-12-03T02:00Z..2026-12-10T11:45Z (300 revealed, 200 queued),
  // replayForwardExhausted = true, endReplay('stopped', {restore: true, resume: true}). needTail is
  // false (tv-replay.js:752-754 requires replayForwardExhausted === false), so neither
  // feed.inner.loadRange nor feed.loadRange is called (0 fetches), and the single setBarSeries
  // (preserveView: true) receives the 500-bar replay tape instead of the 500 live bars
  // 2026-12-15T06:45Z..2026-12-22T16:30Z; restartBarConsumers, startLive and replay:end follow, so
  // live ticks start on the tape. With replayForwardExhausted = false the same test passes, so the
  // flag alone decides. Matches design Hypothesized Root Cause 8 (atomic exit) and clause 1.15.
  test('E8c replay: the user exit reloads the live tail once and swaps in only live bars when forward history was marked exhausted and the tape ends before the live edge', async () => {
    const api = await loadTvReplayAt(E8_T0);
    const TF_MS = 15 * MINUTE_MS;
    const tape = makeBars({ symbol: 'XAUUSD', tf: '15', to: Date.UTC(2026, 11, 10, 12, 0), count: 500, seed: 85 });
    const revealed = tape.slice(0, 300);
    const queue = tape.slice(300);
    const live = makeBars({ symbol: 'XAUUSD', tf: '15', to: E8_T0 + TF_MS, count: 500, seed: 86 });
    const liveEdge = E8_T0 - Math.max(4 * TF_MS, 240_000);
    assert.ok(tape.at(-1).time < liveEdge - 6 * DAY_MS, `precondition: the tape ends ${iso(tape.at(-1).time)}, days before the live edge ${iso(liveEdge)}`);
    assert.ok(tape.at(-1).time < live[0].time, 'precondition: the tape and the live tail do not overlap');

    const log = [];
    const fetches = [];
    const loadRangeSpy = via => (market, range) => {
      fetches.push({ via, symbol: market?.symbol, timeframe: market?.timeframe, range: plain(range ?? null) });
      return Promise.resolve(live.map(b => ({ ...b })));
    };
    let vp = { barSpacing: 9, rightOffset: 6 };
    const pp = { manualScale: null, scale: { min: 2500, max: 2700 }, scaleTarget: { min: 2500, max: 2700 }, initialized: true };
    const r = {
      bars: revealed.slice(),
      input: { el: { addEventListener() {} } },
      coords: { width: 1280, spacingScale: 1, getViewport: () => ({ ...vp }), setViewport(next) { vp = { ...next }; } },
      scene: { panes: new Map([['price', pp]]), style: { margins: { right: 10 } } },
      applyViewport(next) { vp = { ...next }; },
      computeScales() {
        pp.scaleTarget = { min: Math.min(...r.bars.map(b => b.low)), max: Math.max(...r.bars.map(b => b.high)) };
      },
      easeScales() {},
      setBars(next) { r.bars = next; },
      axisScaleButtons: { reposition() {} },
      scheduler: { invalidate() {} },
      emitViewportChange() {},
    };
    const chart = {
      market: { symbol: 'FXCM:XAUUSD', timeframe: '15' },
      renderer: { renderer: r, set() {} },
      orchestrator: {
        generation: 1,
        config: { market: { symbol: 'FXCM:XAUUSD', timeframe: '15', bars: 500 }, live: true },
        rawBars: revealed.slice(),
        replayQueue: queue.slice(),
        replayDepth: { bars: 500 },
        // Set by the false exhaustion of clause 1.7 (one empty forward chunk far from the live edge).
        replayForwardExhausted: true,
        replayForming: null,
        feed: { inner: { loadRange: loadRangeSpy('feed.inner.loadRange') }, loadRange: loadRangeSpy('feed.loadRange') },
        events: { emit(ev, p) { log.push({ ev, reason: p?.reason }); } },
        barIntervalMs() { return TF_MS; },
        clearReplayTimer() {},
        dropTickFetches() {},
        setBarSeries(next, opts) {
          log.push({ ev: 'setBarSeries', bars: next.map(b => ({ ...b })), opts: plain(opts ?? null) });
          this.rawBars = next;
          r.setBars(next);
        },
        restartBarConsumers() { log.push({ ev: 'restartBarConsumers' }); },
        startLive() { log.push({ ev: 'startLive' }); },
        stopLive() { log.push({ ev: 'stopLive' }); },
        loadLiveTailAfterReplay() { log.push({ ev: 'legacyTailReload' }); },
        endReplay(reason) { log.push({ ev: 'vendoredEndReplay', reason }); },
      },
    };
    api.installTvReplayOnChart(chart);

    chart.orchestrator.endReplay('stopped', { restore: true, resume: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    await new Promise(resolve => setImmediate(resolve));

    const swaps = log.filter(x => x.ev === 'setBarSeries');
    const liveTimes = new Set(live.map(b => b.time));
    const tapeTimes = new Set(tape.map(b => b.time));
    const faults = [];
    const tailFetches = fetches.filter(f => f.symbol === 'FXCM:XAUUSD' && String(f.timeframe) === '15' && !(Number(f.range?.to) > 0) && !(Number(f.range?.from) > 0));
    if (tailFetches.length !== 1 || fetches.length !== 1) faults.push(`${fetches.length} fetch(es), ${tailFetches.length} of them a live-tail request, expected exactly 1 live-tail fetch: ${JSON.stringify(fetches)}`);
    if (swaps.length !== 1) faults.push(`setBarSeries called ${swaps.length} time(s), expected once`);
    swaps.forEach((s, i) => {
      const tapeRows = s.bars.filter(b => tapeTimes.has(b.time)).length;
      const liveRows = s.bars.filter(b => liveTimes.has(b.time)).length;
      if (JSON.stringify(s.bars.map(b => b.time)) !== JSON.stringify(live.map(b => b.time))) {
        faults.push(`setBarSeries call ${i} receives ${span(s.bars)} (${tapeRows} replay-tape bars, ${liveRows} live bars), expected the live tail ${span(live)}`);
      }
    });
    const firstSwap = log.findIndex(x => x.ev === 'setBarSeries');
    const starts = log.map((x, i) => (x.ev === 'startLive' ? i : -1)).filter(i => i >= 0);
    if (starts.length !== 1 || !(starts[0] > firstSwap)) faults.push(`startLive called ${starts.length} time(s), expected once after the swap`);

    const observed = {
      liveEdge: iso(liveEdge),
      tape: span(tape),
      live: span(live),
      fetches,
      log: log.map(x => (x.ev === 'setBarSeries' ? { ev: x.ev, bars: span(x.bars), opts: x.opts } : x)),
    };
    assert.deepEqual(faults, [], `exiting Replay reloads the live tail and restores live bars in one step: ${JSON.stringify(observed)}`);
  });
});

// --- E9: lower-timeframe switch during Replay (canChangeReplayResolution) ---
//
// The code under test is the patched canChangeReplayResolution, defined by the `replayMethods` pair
// of vela-patches/replay.mjs (from build.mjs:1878) and called by the patched setMarket before a
// timeframe switch while Replay is active. It runs bound to the fake controller of
// helpers/vela-patch.mjs, in the chunk patched with the current modules in build order (as E7).

// Wed 2026-11-18 17:00 New York (EST) = 22:00Z: the end of the last revealed 4H bar (13:00 New York).
const E9_CUT = Date.UTC(2026, 10, 18, 22, 0);

// Test version of the __ncSeriesBarEnd hook (design section 10) for intraday fxcm| keys: the FXCM
// period end, on the UTC grid for 1m–1H and custom minutes and on the New York 17:00 grid for 2H and
// 4H. Every other key or timeframe gets undefined, so the fixed code falls back to time + tfMs.
function testSeriesBarEnd(key, time) {
  const [provider, , tf] = String(key).split('|');
  if (provider !== 'fxcm' || !Number.isFinite(time) || !/^\d+$/.test(tf ?? '') || Number(tf) >= 1440) return undefined;
  const step = tfMinutes(tf) * MINUTE_MS;
  if (tfFamily(tf) === 'ny') return Math.min(time + step, tradingDayStartMs(tradingDayOf(time) + 1));
  return Math.floor(time / step) * step + step;
}

describe('P0 exploration: Replay lower-timeframe switch (E9)', () => {
  // Test versions of the series hooks the fixed canChangeReplayResolution consults (design sections
  // 10 and 11): __ncSeriesGap answers with the era-jump oracle for fxcm| keys, and __ncSeriesBarEnd
  // with the FXCM period end; both return undefined for every other key. They are installed on this
  // realm's globalThis (earlier definitions restored after the suite) and passed to the vm context,
  // where they are the context's globals.
  const hookCalls = [];
  const HOOKS = Object.freeze({
    __ncSeriesGap(key, prevTime, nextTime) {
      hookCalls.push({ hook: '__ncSeriesGap', key: String(key), prevTime: iso(prevTime), nextTime: iso(nextTime) });
      if (!String(key).startsWith('fxcm|')) return undefined;
      return isEraJump(prevTime, nextTime) ? 'hole' : 'connected';
    },
    __ncSeriesBarEnd(key, time) {
      hookCalls.push({ hook: '__ncSeriesBarEnd', key: String(key), time: iso(time) });
      return testSeriesBarEnd(key, time);
    },
  });
  const saved = new Map();

  before(() => {
    for (const [name, fn] of Object.entries(HOOKS)) {
      saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      globalThis[name] = fn;
    }
  });
  after(() => {
    for (const [name, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  });

  // A Replay on XAUUSD·FXCM 4H with the cut at E9_CUT, asked whether it may switch to `nextTf`. The
  // loader answers every range from `byTf[timeframe]` the way the provider bounds a range.
  async function askSwitch({ src, names, scope, revealed, queue, byTf, nextTf }) {
    const loads = [];
    const loader = (market, range = {}) => {
      const pool = byTf[String(market?.timeframe)] ?? [];
      let rows;
      if (range.anchor === 'from') {
        rows = pool.filter(b => b.time >= (range.from ?? -Infinity) && b.time <= (range.to ?? Infinity)).slice(0, range.limit ?? Infinity);
      } else {
        rows = pool.filter(b => b.time <= (range.to ?? Infinity) && (range.from == null || b.time >= range.from));
        if (range.limit != null) rows = rows.slice(-range.limit);
      }
      loads.push({ timeframe: String(market?.timeframe), range: { ...range, to: iso(range.to), from: range.from == null ? undefined : iso(range.from) }, answered: span(rows) });
      return rows.map(b => ({ ...b }));
    };
    const ctrl = createFakeReplayController({
      market: { symbol: 'FXCM:XAUUSD', timeframe: '240', bars: revealed.length },
      rawBars: revealed,
      replayQueue: queue,
      loadRange: loader,
    });
    const { context } = bindMethods(ctrl, src, {
      names,
      functions: scope.functions,
      vars: scope.vars,
      globals: { ...HOOKS, isDataUnavailableError, isVariableDurationTimeframe },
    });
    const hookBefore = hookCalls.length;
    const result = await ctrl.canChangeReplayResolution(nextTf);
    await ctrl.timers.flush();
    return { ctrl, result, loads, hooks: hookCalls.slice(hookBefore), logs: context.__logs };
  }

  // Counterexample (unfixed): XAUUSD·FXCM 4H Replay, 300 revealed bars 2026-09-09T21:00Z..
  // 2026-11-18T18:00Z (cut = revealed end 2026-11-18T22:00Z, Wed 17:00 New York) and 132 queued bars
  // to 2026-12-18T18:00Z. canChangeReplayResolution('15') makes one loader call {timeframe: '15', to:
  // 2026-11-18T21:59:59.999Z, limit: 38}, which returns 38 bars 2024-11-18T12:30Z..2024-11-18T21:45Z,
  // 730 days before the cut. 38 >= minRequired 30, so it returns true and emits no
  // replay:tf-unavailable; neither hook is consulted. The timeframe, revealed bars and queue stay as
  // they were, and the control (15m bars 2026-11-18T12:30Z..21:45Z that reach the cut) returns true
  // as expected. Matches design Hypothesized Root Cause 9 (the check counts bars, not distance).
  test('E9 replay: a switch from 4H to 15m is refused with replay:tf-unavailable when the only 15m bars before the cut are two years old', async () => {
    const vendored = readVendoredChunk(VELA_P5);
    const src = patchedChunk(VELA_P5, VELA_P5_MODULES);
    const added = addedOrchestratorMethods(src, vendored);
    assert.ok(added.includes('canChangeReplayResolution'), `vela-patches/replay.mjs still defines canChangeReplayResolution (added methods: ${added.join(', ')})`);
    // The patched setMarket asks canChangeReplayResolution before a timeframe switch while Replay is
    // active and keeps the current timeframe when it answers false, so this method is the gate.
    assert.match(
      src,
      /const canSwitch = await this\.canChangeReplayResolution\(next\.timeframe\);\s*if \(!canSwitch\) return;/,
      'the patched setMarket still gates a Replay timeframe switch on canChangeReplayResolution',
    );
    const scope = velaScopeOf(src);

    // XAUUSD·FXCM 4H on the New York 17:00 grid: 300 revealed bars ending at the cut and the queued
    // bars after it.
    const h4 = makeBars({ symbol: 'XAUUSD', tf: '240', to: E9_CUT + 30 * DAY_MS, count: 520, price: { start: 3950, end: 3700 }, seed: 91 });
    const revealed = h4.filter(b => b.time < E9_CUT).slice(-300);
    const queue = h4.filter(b => b.time >= E9_CUT);
    assert.equal(revealed.length, 300, 'precondition: 300 revealed 4H bars');
    assert.equal(revealed.at(-1).time + 4 * HOUR_MS, E9_CUT, `precondition: the cut ${iso(E9_CUT)} is the end of the last revealed 4H bar ${iso(revealed.at(-1).time)}`);
    assert.ok(queue.length > 0 && queue.at(-1).time < FIXTURE_NOW, `precondition: the queue ${span(queue)} lies between the cut and now`);

    // 15m bars: an old era that ends two years before the cut, and (control) a recent era that
    // reaches the cut.
    const twoYearsBefore = E9_CUT - 730 * DAY_MS;
    const old15 = makeBars({ symbol: 'XAUUSD', tf: '15', to: twoYearsBefore, count: 400, price: { start: 2590, end: 2615 }, seed: 92 });
    const near15 = makeBars({ symbol: 'XAUUSD', tf: '15', to: E9_CUT, count: 400, price: { start: 3740, end: 3760 }, seed: 93 });
    assert.ok(isEraJump(old15.at(-1).time, E9_CUT), `precondition: the old 15m era ends ${iso(old15.at(-1).time)}, two years before the cut`);
    assert.ok(!isEraJump(near15.at(-1).time, E9_CUT), `precondition: the recent 15m era reaches the cut (${iso(near15.at(-1).time)})`);

    const names = [...new Set(added)];
    const hole = await askSwitch({ src, names, scope, revealed, queue, byTf: { 240: h4, 15: old15 }, nextTf: '15' });
    const control = await askSwitch({ src, names, scope, revealed, queue, byTf: { 240: h4, 15: old15.concat(near15) }, nextTf: '15' });

    const faults = [];
    const firstLoad = hole.ctrl.feed.loadRange.calls[0];
    assert.ok(firstLoad && String(firstLoad.market.timeframe) === '15', `precondition: the check asked the loader for 15m bars (${JSON.stringify(hole.loads)})`);
    const holeUnavailable = hole.ctrl.events.of('replay:tf-unavailable');
    if (hole.result !== false) {
      faults.push(`canChangeReplayResolution('15') on 4H with the cut ${iso(E9_CUT)} returns ${JSON.stringify(hole.result)} although the loader's 15m bars before the cut (${hole.loads.map(l => l.answered).join('; ')}) end ${iso(old15.at(-1).time)}, ${Math.round((E9_CUT - old15.at(-1).time) / DAY_MS)} days before the cut`);
    }
    if (holeUnavailable.length !== 1 || String(holeUnavailable[0]?.timeframe) !== '15') {
      faults.push(`replay:tf-unavailable emitted ${holeUnavailable.length} time(s) ${JSON.stringify(holeUnavailable)}, expected once for timeframe 15`);
    }
    // Property 8: a refused switch leaves the timeframe, the cut and the queue unchanged.
    if (hole.ctrl.config.market.timeframe !== '240') faults.push(`the timeframe became ${hole.ctrl.config.market.timeframe}`);
    if (JSON.stringify(hole.ctrl.rawBars.map(b => b.time)) !== JSON.stringify(revealed.map(b => b.time))) faults.push(`the revealed bars changed to ${span(hole.ctrl.rawBars)}`);
    if (JSON.stringify((hole.ctrl.replayQueue ?? []).map(b => b.time)) !== JSON.stringify(queue.map(b => b.time))) faults.push(`the queue changed to ${span(hole.ctrl.replayQueue ?? [])}`);
    // Control: 15m bars that connect to the cut still allow the switch, with no notice.
    if (control.result !== true) faults.push(`control: with 15m bars that reach the cut (${control.loads.map(l => l.answered).join('; ')}) the switch returns ${JSON.stringify(control.result)}, expected true`);
    if (control.ctrl.events.of('replay:tf-unavailable').length !== 0) faults.push(`control: replay:tf-unavailable emitted ${JSON.stringify(control.ctrl.events.of('replay:tf-unavailable'))}`);

    const observed = {
      cut: iso(E9_CUT),
      revealed: span(revealed),
      queue: span(queue),
      old15: span(old15),
      hole: { result: hole.result, loads: hole.loads, events: hole.ctrl.events.emitted, calls: hole.ctrl.calls.map(c => c.name), hooks: hole.hooks, logs: hole.logs },
      control: { result: control.result, loads: control.loads, events: control.ctrl.events.emitted, hooks: control.hooks.length },
    };
    assert.deepEqual(faults, [], `a lower-timeframe switch needs 15m bars that connect to the cut, else it is refused with replay:tf-unavailable and the timeframe, cut and queue stay: ${JSON.stringify(observed)}`);
  });
});

// --- E10: Replay anchor round trips and bar ends (tv-replay.js) ---
//
// The code under test is desktop/macos/tv-replay.js, run in vm as in tv-replay.test.mjs: the
// setMarket wrapper that keeps st.anchorEnd across a Replay timeframe switch (:366-422), the
// loadReplayWindowAt override (:428-454), the replayStart wrapper with the carried cut (:494-563)
// and computeTvReplayCut (:71-137). The fake orchestrator below models what Vela does around them
// on a Replay timeframe switch (checked against the Vela sources in each test):
//   - setMarket computes replayCarry.revealedEnd, calls endReplay(null, {restore: false, resume:
//     false}) and sets _pendingReplayWindow = revealedEnd (vela-patches/replay.mjs carryDepth);
//   - loadMarketInner loads loadReplayWindowAt(pendingReplayEnd, gen) and sets it as the series
//     (build.mjs loadMarketInner pair), then calls replayStart({from: carryFrom}) with carryFrom =
//     revealedEnd − barIntervalMs() (chunk-P5CV6FJE.js);
//   - barIntervalMs() is timeframeToMs(timeframe) (M = 30 days, chunk-HOHWIPZ6.js);
//   - a user start reveals every bar at or before opts.from (the vendored startReplay cut).

// Test version of the FXCM period end (design glossary "Period end"), built on the fixture
// calendar: the next New York 17:00 trading day on D, the next Saturday 17:00 New York on W, 17:00
// New York before the 1st of the next calendar month on M, and testSeriesBarEnd (E9) for intraday.
function e10PeriodEnd(tf, time) {
  if (!Number.isFinite(time)) return undefined;
  const cal = String(tf ?? '').replace(/^1(?=[DWM]$)/, '');
  const day = tradingDayOf(time);
  if (cal === 'D') return tradingDayStartMs(day + 1);
  if (cal === 'W') return tradingWeekStartMs(tradingWeekOf(day) + 1);
  if (cal === 'M') return tradingMonthStartMs(tradingMonthOf(day) + 1);
  return testSeriesBarEnd(`fxcm|_|${tf}`, time);
}

const e10Bar = b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
const e10Iso = ms => (ms == null ? null : iso(ms));

// One Replay chart: tv-replay.js installed on a fake XAUUSD·FXCM orchestrator whose feed answers
// every range from `series[timeframe]` the way the provider bounds a range.
function e10Chart(api, { series, startTf }) {
  const symbol = 'FXCM:XAUUSD';
  const pool = tf => series[String(tf)] ?? [];
  const events = [];
  const loads = [];
  const chart = { market: { symbol, timeframe: startTf } };
  const o = {
    generation: 1,
    config: { market: { symbol, timeframe: startTf, bars: 500 }, live: true },
    rawBars: pool(startTf).map(e10Bar),
    replayQueue: null,
    replayLoading: null,
    replayCarrying: null,
    replayForwardExhausted: true,
    feed: {
      loadRange(market, range = {}) {
        const all = pool(market?.timeframe);
        let rows;
        if (range.anchor === 'from') {
          rows = all.filter(b => b.time >= (range.from ?? -Infinity) && b.time <= (range.to ?? Infinity)).slice(0, range.limit ?? Infinity);
        } else {
          rows = all.filter(b => b.time <= (range.to ?? Infinity) && (range.from == null || b.time >= range.from));
          if (range.limit != null) rows = rows.slice(-range.limit);
        }
        loads.push({ timeframe: String(market?.timeframe), anchor: range.anchor ?? 'to', from: e10Iso(range.from), to: e10Iso(range.to), limit: range.limit, answered: span(rows) });
        return Promise.resolve(rows.map(e10Bar));
      },
    },
    events: {
      emit(ev, p) {
        events.push({ ev, tf: o.config.market.timeframe, cursorTime: p?.cursorTime, anchorEnd: p?.anchorEnd, partial: p?.partial, remaining: p?.remaining });
      },
    },
    barIntervalMs() {
      return timeframeToMs(String(this.config.market.timeframe ?? '60'));
    },
    setBarSeries(next) {
      this.rawBars = next;
    },
    prefetchTicks() {},
    // The vendored startReplay cut: reveal every bar at or before opts.from.
    async replayStart(opts = {}) {
      const tape = this.replayQueue ? [...this.rawBars, ...this.replayQueue] : this.rawBars;
      let cut = 0;
      while (cut < tape.length && tape[cut].time <= opts.from) cut += 1;
      cut = Math.max(1, cut);
      this.replayQueue = tape.slice(cut);
      this.setBarSeries(tape.slice(0, cut));
      this.events.emit('replay:start', { cursorTime: tape[cut - 1].time, remaining: this.replayQueue.length });
    },
    endReplay() {
      this.replayQueue = null;
    },
    // Replaced by the tv-replay.js override.
    async loadReplayWindowAt() {
      return null;
    },
    // Vela setMarket + loadMarketInner for a Replay timeframe switch (see the section comment).
    async setMarket(next = {}) {
      const revealedEnd = this.replayQueue && this.rawBars.length > 0 ? this.rawBars[this.rawBars.length - 1].time + this.barIntervalMs() : null;
      if (revealedEnd != null) this.endReplay(null, { restore: false, resume: false });
      this.generation += 1;
      const gen = this.generation;
      if (next.timeframe !== undefined) {
        this.config.market.timeframe = next.timeframe;
        chart.market.timeframe = next.timeframe;
      }
      if (revealedEnd == null) {
        this.rawBars = pool(this.config.market.timeframe).map(e10Bar);
        return;
      }
      const win = await this.loadReplayWindowAt(revealedEnd, gen);
      if (this.generation !== gen) return;
      if (Array.isArray(win) && win.length > 0) this.setBarSeries(win);
      const carryFrom = revealedEnd - this.barIntervalMs();
      if (this.rawBars.length > 0 && carryFrom >= this.rawBars[0].time) await this.replayStart({ from: carryFrom });
    },
  };
  chart.orchestrator = o;
  api.installTvReplayOnChart(chart);
  const snap = label => {
    const st = chart.__ncTvReplayState;
    return {
      label,
      tf: String(o.config.market.timeframe),
      anchorEnd: st.anchorEnd,
      partial: st.partial,
      carrying: st.carrying,
      revealed: (o.rawBars ?? []).map(e10Bar),
      queueHead: o.replayQueue?.[0]?.time ?? null,
      queueLength: o.replayQueue?.length ?? null,
      startEvent: events.filter(e => e.ev === 'replay:start').at(-1) ?? null,
    };
  };
  return { chart, o, events, loads, snap };
}

// Start Replay on `startTf` with the user cut at the bar `startAt`, then switch timeframes in
// order without a step. Returns a snapshot after the start and after each switch.
async function e10Run(api, { series, startTf, startAt, switches }) {
  const r = e10Chart(api, { series, startTf });
  await r.o.replayStart({ from: startAt });
  const steps = [r.snap(`start ${startTf}`)];
  for (const tf of switches) {
    await r.o.setMarket({ timeframe: tf });
    await new Promise(resolve => setImmediate(resolve));
    steps.push(r.snap(`switch to ${tf}`));
  }
  return { ...r, steps };
}

// The expected cut of `step` on its timeframe for the canonical anchor `anchor` (Property 9): the
// revealed bars are a run of `pool` that ends at the newest bar whose period end is at or before
// `anchor`, that bar is whole (no developing bar, since `anchor` falls on a bar end), and the
// queue starts at the next bar.
function e10CutFaults(step, pool, anchor) {
  const faults = [];
  const { tf, label } = step;
  const want = pool.filter(b => e10PeriodEnd(tf, b.time) <= anchor).at(-1);
  const next = want ? pool.find(b => b.time > want.time) : pool[0];
  const last = step.revealed.at(-1);
  if (!want) return [`${label}: no ${tf} bar ends at or before ${iso(anchor)} (fixture)`];
  if (!last || last.time !== want.time) {
    faults.push(`${label}: the last revealed ${tfLabel(tf)} bar is ${e10Iso(last?.time)}, expected ${iso(want.time)} (period end ${iso(e10PeriodEnd(tf, want.time))}, anchor ${iso(anchor)})`);
  } else if (JSON.stringify(last) !== JSON.stringify(e10Bar(want))) {
    faults.push(`${label}: the last revealed ${tfLabel(tf)} bar ${iso(last.time)} is a developing bar ${JSON.stringify(last)}, expected the whole bar ${JSON.stringify(e10Bar(want))}`);
  }
  const late = step.revealed.filter(b => e10PeriodEnd(tf, b.time) > anchor);
  if (late.length) faults.push(`${label}: ${late.length} revealed ${tfLabel(tf)} bar(s) end after the anchor ${iso(anchor)}: ${late.map(b => `${iso(b.time)} (ends ${iso(e10PeriodEnd(tf, b.time))})`).join(', ')}`);
  if (step.revealed.length) {
    const run = pool.filter(b => b.time >= step.revealed[0].time && b.time <= step.revealed.at(-1).time).map(b => b.time);
    if (JSON.stringify(run) !== JSON.stringify(step.revealed.map(b => b.time))) faults.push(`${label}: the revealed ${tfLabel(tf)} bars ${span(step.revealed)} are not a run of the series`);
  }
  if (step.partial) faults.push(`${label}: the cut is partial (st.partial = true)`);
  if (step.queueHead !== (next?.time ?? null)) faults.push(`${label}: the queue starts ${e10Iso(step.queueHead)}, expected ${e10Iso(next?.time)}`);
  return faults;
}

const e10Observed = run => ({
  steps: run.steps.map(s => ({
    label: s.label,
    tf: s.tf,
    anchorEnd: e10Iso(s.anchorEnd),
    partial: s.partial,
    revealed: span(s.revealed),
    last: s.revealed.at(-1) ? { ...s.revealed.at(-1), time: iso(s.revealed.at(-1).time) } : null,
    queueHead: e10Iso(s.queueHead),
    startEvent: s.startEvent ? { ...s.startEvent, cursorTime: e10Iso(s.startEvent.cursorTime), anchorEnd: e10Iso(s.startEvent.anchorEnd) } : null,
  })),
  loads: run.loads,
});

describe('P0 exploration: Replay anchor round trips and bar ends (E10)', () => {
  // Test versions of the series hooks the fixed tv-replay.js consults (design sections 10 and 12):
  // __ncSeriesBarEnd answers the FXCM period end (e10PeriodEnd) and __ncSeriesGap the D1 class from
  // the fixture oracle, for fxcm| keys only; both return undefined for every other key. They are
  // installed on this realm's globalThis (earlier definitions restored after the suite) and passed
  // to the vm context as globals and as window properties.
  const hookCalls = [];
  const HOOKS = Object.freeze({
    __ncSeriesBarEnd(key, time) {
      hookCalls.push({ hook: '__ncSeriesBarEnd', key: String(key) });
      const [provider, , tf] = String(key).split('|');
      return provider === 'fxcm' ? e10PeriodEnd(tf, time) : undefined;
    },
    __ncSeriesGap(key, prevTime, nextTime) {
      hookCalls.push({ hook: '__ncSeriesGap', key: String(key) });
      const [provider, ticker, tf] = String(key).split('|');
      if (provider !== 'fxcm') return undefined;
      try {
        return expectedGapClass(tf, refMissingUnits(prevTime, nextTime, tf, ticker));
      } catch {
        return undefined;
      }
    },
  });
  const saved = new Map();
  const timers = new Set();
  const trackedSetTimeout = (fn, ms, ...args) => {
    const h = setTimeout(() => {
      timers.delete(h);
      fn(...args);
    }, ms);
    timers.add(h);
    return h;
  };
  const trackedClearTimeout = h => {
    timers.delete(h);
    clearTimeout(h);
  };
  const loadApi = () => loadTvReplayAt(FIXTURE_NOW, { globals: { ...HOOKS, setTimeout: trackedSetTimeout, clearTimeout: trackedClearTimeout }, windowProps: HOOKS });

  before(() => {
    for (const [name, fn] of Object.entries(HOOKS)) {
      saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      globalThis[name] = fn;
    }
  });
  after(() => {
    for (const h of timers) clearTimeout(h);
    timers.clear();
    for (const [name, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  });

  // Model check: the fake orchestrator's Vela parts still match the Vela sources.
  async function assertVelaCarryModel() {
    const vendored = readVendoredChunk(VELA_P5);
    const patched = patchedChunk(VELA_P5, VELA_P5_MODULES);
    const buildSrc = await readFile(new URL('../../build.mjs', import.meta.url), 'utf8');
    assert.match(vendored, /barIntervalMs\(\) \{\s*return timeframeToMs\(this\.config\.market\.timeframe \?\? "60"\);/, 'Vela barIntervalMs() is still timeframeToMs(timeframe)');
    assert.equal(timeframeToMs('M'), 30 * DAY_MS, 'Vela timeframeToMs still counts M as 30 days');
    assert.match(vendored, /while \(cut < tape\.length && tape\[cut\]\.time <= opts\.from\) cut \+= 1;/, 'the vendored startReplay still reveals every bar at or before opts.from');
    assert.match(vendored, /this\.replayStart\(\{ from: carryFrom \}\)/, 'loadMarketInner still restarts a carried Replay with replayStart({from: carryFrom})');
    assert.match(vendored, /const carryFrom = carry \? carry\.revealedEnd - this\.barIntervalMs\(\) : 0;/, 'carryFrom is still revealedEnd − barIntervalMs()');
    assert.match(patched, /this\.endReplay\(null, \{ restore: false, resume: false \}\);/, 'the patched setMarket still ends the old Replay with endReplay(null) on a carry');
    assert.match(patched, /this\._pendingReplayWindow = replayCarry && typeof this\.feed\.loadRange === "function" \? replayCarry\.revealedEnd : null;/, 'the patched setMarket still asks for a Replay window at revealedEnd');
    assert.match(buildSrc, /const winBars = await this\.loadReplayWindowAt\(pendingReplayEnd, gen\);/, 'the patched loadMarketInner still loads the Replay window before the carried replayStart');
  }

  // XAUUSD·FXCM weekly cut: the W bar that opens Sat 2026-11-28 17:00 New York (22:00Z) and ends
  // Sat 2026-12-05 17:00 New York (22:00Z); no DST change and no holiday in that week.
  const W_CUT_DAY = dayOf('2026-11-29');

  // Counterexample (unfixed): XAUUSD·FXCM W Replay started at the W bar 2026-11-28T22:00Z (Sat
  // 17:00 New York): anchorEnd = 2026-12-05T22:00Z (Sat 17:00 New York, the W bar end). Switch to
  // 4H: anchorEnd stays, the 4H cut ends at 2026-12-04T18:00Z (Fri 13:00 New York, bar end Fri
  // 17:00), as expected. Switch back to W without a step: the setMarket wrapper recomputes
  // anchorEnd = last 4H bar + 4 h = 2026-12-04T22:00Z (Fri 17:00 New York, tv-replay.js:398-401),
  // so the W cut covers the 2026-11-28 bar mid-bar and shows a developing bar aggregated from the
  // 4H bars (open 3588.47, high 3604.67, low 3574.83, close 3601.05, volume 91569) instead of the
  // whole W bar (open 3641.53, high 3647.77, low 3550.55, close 3592.86, volume 4772); st.partial
  // and replay:start report partial = true, and the queue starts at the same W bar again. The
  // series hooks are consulted 0 times. Matches design Hypothesized Root Cause 10 (anchor
  // recomputed on a switch).
  test('E10 replay: a 1W → 4H → 1W round trip without a step keeps anchorEnd and the weekly bar whole', async () => {
    await assertVelaCarryModel();
    const api = await loadApi();
    const w = makeBars({ symbol: 'XAUUSD', tf: 'W', from: '2025-06-01', to: '2026-12-19', price: { start: 3300, end: 3650 }, seed: 101 });
    const h4 = makeBars({ symbol: 'XAUUSD', tf: '240', from: '2026-08-03', to: '2026-12-21', price: { start: 3400, end: 3620 }, seed: 102 });
    const cutW = w.find(b => b.time === tradingWeekStartMs(tradingWeekOf(W_CUT_DAY)));
    assert.ok(cutW, 'precondition: the fixture has the W bar of the week of 2026-11-29');
    const anchor = e10PeriodEnd('W', cutW.time);
    assert.equal(iso(cutW.time), '2026-11-28T22:00:00.000Z', 'precondition: the W bar opens Saturday 17:00 New York');
    assert.equal(iso(anchor), '2026-12-05T22:00:00.000Z', 'precondition: the W bar ends the next Saturday 17:00 New York');

    const hooksBefore = hookCalls.length;
    const run = await e10Run(api, { series: { W: w, 240: h4 }, startTf: 'W', startAt: cutW.time, switches: ['240', 'W'] });
    const [start, on4h, back] = run.steps;
    const faults = [];
    for (const s of run.steps) {
      if (s.anchorEnd !== anchor) faults.push(`${s.label}: anchorEnd ${e10Iso(s.anchorEnd)}, expected the W bar end ${iso(anchor)} (no step was taken)`);
    }
    faults.push(...e10CutFaults(start, w, anchor));
    faults.push(...e10CutFaults(on4h, h4, anchor));
    faults.push(...e10CutFaults(back, w, anchor));
    if (back.startEvent?.partial) faults.push(`${back.label}: replay:start reports partial = true (cursor ${e10Iso(back.startEvent.cursorTime)}, anchorEnd ${e10Iso(back.startEvent.anchorEnd)})`);
    if (JSON.stringify(back.revealed.slice(-3)) !== JSON.stringify(start.revealed.slice(-3))) faults.push(`${back.label}: the last W bars differ from the start: ${JSON.stringify(back.revealed.slice(-3))} vs ${JSON.stringify(start.revealed.slice(-3))}`);

    const observed = { ...e10Observed(run), hookCalls: hookCalls.length - hooksBefore };
    assert.deepEqual(faults, [], `a timeframe round trip without a step keeps anchorEnd on the W bar end and the W bar whole: ${JSON.stringify(observed)}`);
  });

  // A 1M Replay cut at the M bar of `month` (YYYY-MM), then a switch to D. Returns the run, the M
  // bar, its period end and the D series.
  async function monthCut(month) {
    await assertVelaCarryModel();
    const api = await loadApi();
    const m = makeBars({ symbol: 'XAUUSD', tf: 'M', from: '2020-01-01', to: '2024-06-30', price: { start: 1600, end: 2300 }, seed: 103 });
    const d = makeBars({ symbol: 'XAUUSD', tf: 'D', from: '2022-06-01', to: '2023-08-31', price: { start: 1800, end: 1950 }, seed: 104 });
    const [y, mo] = month.split('-').map(Number);
    const cutM = m.find(b => b.time === tradingMonthStartMs(y * 12 + mo - 1));
    assert.ok(cutM, `precondition: the fixture has the M bar of ${month}`);
    const anchor = e10PeriodEnd('M', cutM.time);
    const hooksBefore = hookCalls.length;
    const run = await e10Run(api, { series: { M: m, D: d }, startTf: 'M', startAt: cutM.time, switches: ['D'] });
    return { run, m, d, cutM, anchor, hookCalls: hookCalls.length - hooksBefore };
  }

  function monthAnchorFaults(run, anchor) {
    const faults = [];
    for (const s of run.steps) {
      if (s.anchorEnd !== anchor) faults.push(`${s.label}: anchorEnd ${e10Iso(s.anchorEnd)}, expected the M bar end ${iso(anchor)} (17:00 New York before the 1st of the next month)`);
    }
    return faults;
  }

  // Counterexample (unfixed): XAUUSD·FXCM M Replay started at the January 2023 M bar
  // (2022-12-31T22:00Z): anchorEnd = bar time + 30 days (timeframeToMs('M'), tv-replay.js
  // replayStart wrapper) = 2023-01-30T22:00Z instead of the month end 2023-01-31T22:00Z. After the
  // switch to D the revealed D bars end at trading day 2023-01-30 (bar 2023-01-29T22:00Z), and the
  // queue starts at trading day Jan 31, so Jan 31 is missing from the January cut. Matches design
  // Hypothesized Root Cause 10 (bar end = time + tfMs with M = 30 days).
  test('E10 replay: a 1M cut in January reveals D bars through January 31', async () => {
    const { run, m, d, cutM, anchor, hookCalls: hooks } = await monthCut('2023-01');
    assert.equal(iso(cutM.time), '2022-12-31T22:00:00.000Z', 'precondition: the January 2023 M bar opens Dec 31 17:00 New York');
    assert.equal(iso(anchor), '2023-01-31T22:00:00.000Z', 'precondition: the January 2023 M bar ends Jan 31 17:00 New York');
    const jan31 = d.find(b => tradingDayOf(b.time) === dayOf('2023-01-31'));
    assert.ok(jan31 && d.some(b => tradingDayOf(b.time) === dayOf('2023-01-30')), 'precondition: Jan 30 and Jan 31 2023 are D trading days');
    const [start, onD] = run.steps;
    const faults = monthAnchorFaults(run, anchor);
    faults.push(...e10CutFaults(start, m, anchor));
    faults.push(...e10CutFaults(onD, d, anchor));
    const lastDay = onD.revealed.at(-1) ? dateOf(tradingDayOf(onD.revealed.at(-1).time)) : null;
    if (lastDay !== '2023-01-31') faults.push(`${onD.label}: the last revealed D bar is trading day ${lastDay}, expected 2023-01-31`);
    const observed = { ...e10Observed(run), lastDay, hookCalls: hooks };
    assert.deepEqual(faults, [], `a January 1M cut keeps anchorEnd on the month end and reveals D through January 31: ${JSON.stringify(observed)}`);
  });

  // Counterexample (unfixed): XAUUSD·FXCM M Replay started at the February 2023 M bar
  // (2023-01-31T22:00Z): anchorEnd = bar time + 30 days = 2023-03-02T22:00Z instead of the month
  // end 2023-02-28T22:00Z. After the switch to D the revealed D bars end at trading day 2023-03-02
  // (bar 2023-03-01T22:00Z): the March trading days 2023-03-01 and 2023-03-02 are revealed from a
  // February cut. Matches design Hypothesized Root Cause 10 (bar end = time + tfMs with M = 30
  // days).
  test('E10 replay: a 1M cut in February reveals no March D bar', async () => {
    const { run, m, d, cutM, anchor, hookCalls: hooks } = await monthCut('2023-02');
    assert.equal(iso(cutM.time), '2023-01-31T22:00:00.000Z', 'precondition: the February 2023 M bar opens Jan 31 17:00 New York');
    assert.equal(iso(anchor), '2023-02-28T22:00:00.000Z', 'precondition: the February 2023 M bar ends Feb 28 17:00 New York');
    assert.ok(['2023-03-01', '2023-03-02'].every(day => d.some(b => tradingDayOf(b.time) === dayOf(day))), 'precondition: Mar 1 and Mar 2 2023 are D trading days');
    const [start, onD] = run.steps;
    const faults = monthAnchorFaults(run, anchor);
    faults.push(...e10CutFaults(start, m, anchor));
    faults.push(...e10CutFaults(onD, d, anchor));
    const march = onD.revealed.filter(b => tradingMonthOf(tradingDayOf(b.time)) > tradingMonthOf(dayOf('2023-02-01')));
    if (march.length) faults.push(`${onD.label}: ${march.length} March D bar(s) revealed: trading days ${march.map(b => dateOf(tradingDayOf(b.time))).join(', ')}`);
    const lastDay = onD.revealed.at(-1) ? dateOf(tradingDayOf(onD.revealed.at(-1).time)) : null;
    const observed = { ...e10Observed(run), lastDay, hookCalls: hooks };
    assert.deepEqual(faults, [], `a February 1M cut keeps anchorEnd on the month end and reveals no March D bar: ${JSON.stringify(observed)}`);
  });

  // EXPECTED TO PASS on the unfixed code, and it does: on the UTC grid of 1m–1H, time + tfMs is the
  // period end, so every switch keeps anchorEnd 2026-12-16T14:15Z and the cut lands on 14:00Z (15m),
  // 14:10Z (5m) and 14:14Z (1m), and back on 14:00Z (15m) with the same revealed bars. Kept
  // separate so its pass is not mixed with the failing parts.
  test('E10 replay: an intraday-only 15m → 5m → 1m → 15m round trip keeps anchorEnd and the revealed 15m bars', async () => {
    await assertVelaCarryModel();
    const api = await loadApi();
    // Wed 2026-12-16 14:00Z (09:00 New York), mid-session: the cut 15m bar ends at 14:15Z.
    const cutTime = Date.UTC(2026, 11, 16, 14, 0);
    const m15 = makeBars({ symbol: 'XAUUSD', tf: '15', from: '2026-12-01', to: '2026-12-21', price: { start: 3640, end: 3610 }, seed: 105 });
    const m5 = makeBars({ symbol: 'XAUUSD', tf: '5', from: '2026-12-10', to: '2026-12-21', price: { start: 3640, end: 3610 }, seed: 106 });
    const m1 = makeBars({ symbol: 'XAUUSD', tf: '1', from: '2026-12-14', to: '2026-12-18', price: { start: 3630, end: 3615 }, seed: 107 });
    const series = { 15: m15, 5: m5, 1: m1 };
    assert.ok(m15.some(b => b.time === cutTime), 'precondition: the 15m fixture has the cut bar');
    const anchor = e10PeriodEnd('15', cutTime);
    assert.equal(iso(anchor), '2026-12-16T14:15:00.000Z', 'precondition: the cut 15m bar ends at 14:15Z');

    const run = await e10Run(api, { series, startTf: '15', startAt: cutTime, switches: ['5', '1', '15'] });
    const faults = [];
    for (const s of run.steps) {
      if (s.anchorEnd !== anchor) faults.push(`${s.label}: anchorEnd ${e10Iso(s.anchorEnd)}, expected ${iso(anchor)}`);
      faults.push(...e10CutFaults(s, series[s.tf], anchor));
    }
    const [start, , , back] = run.steps;
    if (JSON.stringify(back.revealed.slice(-40)) !== JSON.stringify(start.revealed.slice(-40))) faults.push(`${back.label}: the last revealed 15m bars differ from the start`);
    assert.deepEqual(faults, [], `an intraday round trip keeps anchorEnd and the revealed bars: ${JSON.stringify(e10Observed(run))}`);
  });
});

// --- E11: watchlist rows (src/components/WatchlistPanel.tsx) ---

// Vela panel widths (the `.vela-panel` border box; default 304, minimum 250, maximum 420 in
// market-chart.js:658-666) for E11: the minimum, the 17rem point and the default of design.md
// section 13. The layout model gives the watchlist root the panel width minus the 2 px panel border.
const E11_PANEL_WIDTHS = Object.freeze([PANEL_WIDTHS.min, 272, PANEL_WIDTHS.default]);

// Sidebar widths measured in the running app with getBoundingClientRect() on the `.vela-panel` that
// holds the watchlist (its border box, the same quantity as E11_PANEL_WIDTHS). Empty: when this test
// was written NoobChart was not running and no inspectable WebView endpoint was listening, and the
// app may not be launched for this test. Add one entry per measurement, for example
// `{ panelWidth: 262, source: 'screenshot state, light theme' }`.
const E11_MEASURED_PANEL_WIDTHS = Object.freeze([]);

// FXCM:XAUUSD and FXCM:USOIL as a watchlist row renders them. The ticker is the text after the
// provider prefix (WatchlistPanel.tsx:388) and the tag is findMeta(symbol).tag, which for an FXCM
// symbol outside SYMBOL_CATALOG is the upper-cased prefix (chart/watchlist.js:150-172). Price and
// Chg% use the formatWatchPrice and `toFixed(2)%` formats.
const E11_ROWS = Object.freeze([
  Object.freeze({ symbol: 'FXCM:XAUUSD', ticker: 'XAUUSD', tag: 'FXCM', price: '4,129.46', chg: '+0.52%' }),
  Object.freeze({ symbol: 'FXCM:USOIL', ticker: 'USOIL', tag: 'FXCM', price: '82.41', chg: '-1.07%' }),
]);

// Column widths the fixed watchlist root sets (design.md section 13, task 16.2): calc(<n>ch + 2px)
// from the widest visible formatted value, with n clamped to 5–12 for Last and 6–8 for Chg%. The
// unfixed grid has fixed 70px and 56px tracks and never reads these variables.
function e11ColumnVars(rows) {
  const n = (key, lo, hi) => Math.min(hi, Math.max(lo, ...rows.map(r => r[key].length)));
  return { '--wl-price-w': `calc(${n('price', 5, 12)}ch + 2px)`, '--wl-chg-w': `calc(${n('chg', 6, 8)}ch + 2px)` };
}

const e11px = v => Math.round(v * 100) / 100;

describe('P0 exploration: watchlist layout (E11)', () => {
  // Counterexample (unfixed): today's classes (header and rows grid-cols-[minmax(0,1fr)_70px_56px],
  // ticker `truncate`, FXCM tag `shrink-0`). Panel 250 px (root 248): symbol column 88 px, and the
  // flag (16), logo (18), three 6 px gaps and the FXCM tag (34.70) leave the ticker 1.30 px for
  // XAUUSD (51.50 px of text) and USOIL (35.96 px); only a sliver of "X" or "U" is painted while the
  // tag stays whole at 34.70 px. Panel 272 px (root 270): symbol column 110 px, ticker 23.30 px,
  // shown as "X…" and "U…", tag 34.70 px. Panel 304 px: symbol column 142 px, both tickers full
  // (the model shows XAUUSD·FXCM in full from 301 px, USOIL·FXCM from 285 px). design.md estimated
  // 4 px at 250 px; the model also counts the 2 px panel border and measures the tag at 34.70 px.
  // Matches design Hypothesized Root Cause 11 (fixed numeric columns, non-shrinking tag).
  test('E11 watchlist: the full short ticker shows whenever the broker tag is visible, at 250, 272 and 304 px for XAUUSD·FXCM and USOIL·FXCM', async () => {
    const watchlistJs = await readFile(new URL('../../chart/watchlist.js', import.meta.url), 'utf8');
    assert.match(watchlistJs, /tag: tagMap\[feed\] \|\| prefix\?\.toUpperCase\(\) \|\| 'MKT'/, 'precondition: findMeta still tags an uncatalogued symbol with its upper-cased prefix');
    assert.doesNotMatch(watchlistJs, /^\s*fxcm:/m, 'precondition: findMeta has no fxcm entry in its tag map, so FXCM rows are tagged FXCM');

    const classes = readWatchlistClasses();
    const vars = e11ColumnVars(E11_ROWS);
    const cases = [
      ...E11_PANEL_WIDTHS.map(panelWidth => ({ panelWidth, source: 'design.md section 13' })),
      ...E11_MEASURED_PANEL_WIDTHS,
    ];
    const faults = [];
    const observed = [];
    for (const c of cases) {
      const out = layoutWatchlist({ panelWidth: c.panelWidth, rows: E11_ROWS, vars, classes });
      for (const r of out.rows) {
        const label = `${c.panelWidth} px (${c.source}) ${r.ticker}·${r.tag}`;
        observed.push({
          panelWidth: c.panelWidth,
          rootWidth: out.rootWidth,
          row: `${r.ticker}·${r.tag}`,
          symbolCol: e11px(r.symbolCol),
          tracks: r.tracks.map(e11px),
          ticker: { width: e11px(r.tickerWidth), text: e11px(r.tickerContent), shows: r.tickerVisible, state: r.tickerVisibleState },
          tag: { visible: r.tagVisible, width: e11px(r.tagWidth), full: e11px(r.tagFullWidth) },
        });
        if (r.tagVisible && r.tickerClipped) {
          faults.push(`${label}: the ticker gets ${e11px(r.tickerWidth)} px of its ${e11px(r.tickerContent)} px text (shows ${JSON.stringify(r.tickerVisible)}, ${r.tickerVisibleState}) while the ${r.tag} tag keeps ${e11px(r.tagWidth)} px`);
        }
      }
    }
    assert.deepEqual(faults, [], `the full short ticker shows whenever the tag is visible: ${JSON.stringify(observed)}`);
  });
});

// ---------------------------------------------------------------------------------------------
// E12, E13: the drawings-sync listener and Global Sync (market-chart.js, chart/global-sync.js)
//
// chart/global-sync.js is imported through helpers/sync-env.mjs: each importGlobalSync call loads
// a fresh instance (`?case=N`) bound to one fake window with its own localStorage, `location`,
// CustomEvent dispatch, `__ncSyncGuardInstalled = true` (the Mac app) and BroadcastChannel =
// undefined, so no channel keeps the process alive. The env never installs globals on Node's
// globalThis, and env.dispose() (t.after) removes its load hook.
//
// The fixed listener lives in chart/drawings-sync-policy.js (design.md section 14, task 18.2).
// Until that module exists, the tests run a vm copy of today's listener statement from
// market-chart.js (and, for E13, today's `syncAll` statement and sync-all block), so the model is
// the cited source text itself.

const MARKET_CHART_SRC = new URL('../../market-chart.js', import.meta.url);
const DRAWINGS_SYNC_POLICY_URL = new URL('../../chart/drawings-sync-policy.js', import.meta.url);
const GS_MASTER_KEY = 'nc_w2_global_drawings_v1';
const GS_MIGRATION_KEY = 'nc_w2_enable_all_sync_v1';
const LAYOUT_SYNC_OFF_KEY = 'noobchart_drawings_sync_off_v1';
const DRAWINGS_SYNC_EVENT = 'noobchart:drawings-sync-changed';
const PERSIST_LISTENER_ASSIGN = 'window.__ncDrawingsSyncPersistListener =';
const PERSIST_LISTENER_ATTACH = "window.addEventListener('noobchart:drawings-sync-changed', window.__ncDrawingsSyncPersistListener);";
const PERSIST_LISTENER_REMOVAL_RE = /window\.removeEventListener\(\s*['"]noobchart:drawings-sync-changed['"]\s*,\s*window\.__ncDrawingsSyncPersistListener\s*\)/g;
// chunk-4RHDE7YW.js:10935, the workspace's sync control surface that market-chart.js calls.
const VELA_SYNC_SET = 'set: (kind, setting) => this.applySyncSetting(kind, setting === false ? void 0 : setting, true),';

const lineAt = (src, index) => src.slice(0, index).split('\n').length;

// Index of the `}` that closes the `{` at `open`.
function syncMatchBrace(src, open) {
  assert.equal(src[open], '{', `expected { at ${open}`);
  const end = scanCode(src, open, (i, c, depth) => c === '}' && depth === 0);
  assert.ok(end > open, `unbalanced { at line ${lineAt(src, open)}`);
  return end;
}

// Index of the `;` that ends the statement starting at `start` (outside braces, parens, brackets).
function syncStatementEnd(src, start) {
  let parens = 0;
  const end = scanCode(src, start, (i, c, depth) => {
    if (c === '(' || c === '[') parens += 1;
    else if (c === ')' || c === ']') parens -= 1;
    return c === ';' && depth === 0 && parens === 0;
  });
  assert.ok(end > start, `no terminating ; for the statement at line ${lineAt(src, start)}`);
  return end;
}

// `function mountWorkspace(...) {...}` in market-chart.js: start, body `{` and closing `}`.
function mountWorkspaceRange(src) {
  const start = src.indexOf('function mountWorkspace(');
  assert.ok(start >= 0, 'precondition: market-chart.js still defines function mountWorkspace(');
  let parens = 0;
  let closed = false;
  const open = scanCode(src, start, (i, c) => {
    if (c === '(') parens += 1;
    else if (c === ')') {
      parens -= 1;
      if (parens === 0) closed = true;
    }
    return closed && parens === 0 && c === '{';
  });
  assert.ok(open > start, 'precondition: mountWorkspace has a body');
  return { start, open, end: syncMatchBrace(src, open) };
}

async function loadDrawingsSyncPolicy() {
  if (!existsSync(DRAWINGS_SYNC_POLICY_URL)) return null;
  return import(DRAWINGS_SYNC_POLICY_URL.href);
}

// The drawings-sync persist listener: the policy listener when chart/drawings-sync-policy.js exists,
// else today's `window.__ncDrawingsSyncPersistListener = (ev) => {...};` statement of mountWorkspace
// run in vm against the fake window and this window's global-sync instance.
async function drawingsSyncPersistListener({ win, gs }) {
  const policy = await loadDrawingsSyncPolicy();
  if (policy) {
    assert.equal(typeof policy.createDrawingsSyncPersistListener, 'function', 'chart/drawings-sync-policy.js exports createDrawingsSyncPersistListener');
    const calls = [];
    const listener = policy.createDrawingsSyncPersistListener({
      recordLayoutChoice: (...args) => { calls.push(['recordLayoutChoice', ...args]); },
      writeLegacyOff: (...args) => { calls.push(['writeLegacyOff', ...args]); },
    });
    assert.equal(typeof listener, 'function', 'createDrawingsSyncPersistListener returns a listener');
    return { listener, via: 'chart/drawings-sync-policy.js createDrawingsSyncPersistListener', policy, calls };
  }
  const src = await readFile(MARKET_CHART_SRC, 'utf8');
  const fn = mountWorkspaceRange(src);
  const at = src.indexOf(`${PERSIST_LISTENER_ASSIGN} (ev) => {`, fn.open);
  assert.ok(at > fn.open && at < fn.end, 'precondition: mountWorkspace assigns window.__ncDrawingsSyncPersistListener = (ev) => {...}');
  const end = syncStatementEnd(src, at);
  const attachAt = src.indexOf(PERSIST_LISTENER_ATTACH, end);
  assert.ok(attachAt > end && attachAt < fn.end, 'precondition: mountWorkspace attaches window.__ncDrawingsSyncPersistListener right after assigning it');
  const code = src.slice(at, end + 1);
  const context = vm.createContext({
    window: win,
    localStorage: win.localStorage,
    isGlobalSyncEnabled: gs.isGlobalSyncEnabled,
    setGlobalSyncEnabled: gs.setGlobalSyncEnabled,
  });
  vm.runInContext(code, context, { filename: `market-chart.js:${lineAt(src, at)}` });
  assert.equal(typeof win.__ncDrawingsSyncPersistListener, 'function', 'the vm copy defines window.__ncDrawingsSyncPersistListener');
  return { listener: win.__ncDrawingsSyncPersistListener, via: `a vm copy of market-chart.js:${lineAt(src, at)}-${lineAt(src, end)}`, policy: null, context, src, fn };
}

// A fake VelaWorkspace with the patched applySyncSetting of chunk-4RHDE7YW.js (vela-patches/
// sync-source.mjs) bound to it, so its drawings-sync events carry the detail the build emits. Its
// `sync` models the vendored control surface (chunk-4RHDE7YW.js:10935).
function syncFakeWorkspace(win) {
  assert.ok(readVendoredChunk('chunk-4RHDE7YW.js').includes(VELA_SYNC_SET), 'precondition: VelaWorkspace.sync.set still calls applySyncSetting(kind, setting === false ? void 0 : setting, true)');
  const ws = {
    syncOpts: {},
    cellsById: new Map(),
    drawingRemovalsOwed: new Set(),
    drawingsSettled: new Map(),
    drawToolbar: null,
    topbar: null,
    def: null,
    dirty: 0,
    chartSymbolOf: () => '',
    relinkIdenticalDrawings() {},
    syncAllCellsFromMainLayout() {},
    markStateDirty() { this.dirty += 1; },
  };
  bindMethods(ws, patchedChunk('chunk-4RHDE7YW.js', ['sync-source']), {
    className: 'VelaWorkspace',
    names: ['applySyncSetting'],
    globals: { dispatchEvent: (ev) => win.dispatchEvent(ev), CustomEvent: win.CustomEvent },
  });
  ws.sync = {
    set: (kind, setting) => ws.applySyncSetting(kind, setting === false ? void 0 : setting, true),
    get: (kind) => ws.syncOpts[kind],
    state: () => ({ ...ws.syncOpts }),
  };
  return ws;
}

// The sync-all step of mountWorkspace. Fixed: guarded by shouldForceLayoutSync (design.md section
// 14). Unfixed: today's `const syncAll = ...;` statement (evaluated before new VelaWorkspace(, so
// before the workspace applies the layout's saved sync) and its `if (syncAll) {...}` block (after
// the constructor), both run in vm with `workspace` = the fake workspace.
async function syncAllStep({ win, gs, ws, persist }) {
  if (persist.policy) {
    assert.equal(typeof persist.policy.shouldForceLayoutSync, 'function', 'chart/drawings-sync-policy.js exports shouldForceLayoutSync');
    return {
      via: 'chart/drawings-sync-policy.js shouldForceLayoutSync',
      prepare() {},
      run() {
        const force = persist.policy.shouldForceLayoutSync({ desktop: true, globalSync: gs.isGlobalSyncEnabled(), layoutChoice: gs.getActiveTab()?.drawingsSync });
        if (force && ws.sync.get('drawings') !== true) ws.sync.set('drawings', true);
      },
    };
  }
  const { src, fn } = persist;
  const ctorAt = src.indexOf('new VelaWorkspace(', fn.open);
  assert.ok(ctorAt > fn.open && ctorAt < fn.end, 'precondition: mountWorkspace calls new VelaWorkspace(');
  const declAt = src.indexOf('const syncAll = ', fn.open);
  assert.ok(declAt > fn.open && declAt < ctorAt, 'precondition: mountWorkspace computes const syncAll before new VelaWorkspace(');
  const decl = src.slice(declAt, syncStatementEnd(src, declAt) + 1);
  assert.match(decl, /isGlobalSyncEnabled\(\)/, 'precondition: syncAll reads isGlobalSyncEnabled()');
  const blockAt = src.indexOf('if (syncAll) {', ctorAt);
  assert.ok(blockAt > ctorAt && blockAt < fn.end, 'precondition: mountWorkspace runs an if (syncAll) {...} block after new VelaWorkspace(');
  const blockEnd = syncMatchBrace(src, src.indexOf('{', blockAt));
  const block = src.slice(blockAt, blockEnd + 1);
  assert.match(block, /workspace\.sync\.set\('drawings',\s*true\)/, "precondition: the sync-all block calls workspace.sync.set('drawings', true)");
  const context = vm.createContext({ window: win, localStorage: win.localStorage, isGlobalSyncEnabled: gs.isGlobalSyncEnabled, workspace: ws });
  return {
    via: `vm copies of market-chart.js:${lineAt(src, declAt)} and :${lineAt(src, blockAt)}-${lineAt(src, blockEnd)}`,
    prepare() { vm.runInContext(decl, context, { filename: `market-chart.js:${lineAt(src, declAt)}` }); },
    run() { vm.runInContext(block, context, { filename: `market-chart.js:${lineAt(src, blockAt)}` }); },
  };
}

describe('P0 exploration: sync listener (E12, E13)', () => {
  // Counterexample (unfixed): mountWorkspace builds the workspace with new VelaWorkspace( at
  // market-chart.js:1228 and removes the previous window.__ncDrawingsSyncPersistListener only at
  // :1266, after the constructor (which applies the layout's saved sync through applySyncSetting,
  // chunk-4RHDE7YW.js:10978, and dispatches noobchart:drawings-sync-changed) and after the sync-all
  // block (:1261-1264). The listener assigned at :1268 calls setGlobalSyncEnabled(false) (:1270)
  // on any inactive event. Matches design Hypothesized Root Cause 12 (listener order).
  test('E12 sync: market-chart.js removes the previous drawings-sync listener before new VelaWorkspace( and the listener never calls setGlobalSyncEnabled', async () => {
    const src = await readFile(MARKET_CHART_SRC, 'utf8');
    const fn = mountWorkspaceRange(src);
    const body = src.slice(fn.start, fn.end + 1);
    const ctors = [...body.matchAll(/new VelaWorkspace\(/g)].map((m) => fn.start + m.index);
    assert.equal(ctors.length, 1, 'precondition: mountWorkspace builds the workspace with one new VelaWorkspace( call');
    const [ctorAt] = ctors;
    const removals = [...body.matchAll(PERSIST_LISTENER_REMOVAL_RE)].map((m) => fn.start + m.index);
    assert.ok(removals.length > 0, 'precondition: mountWorkspace removes window.__ncDrawingsSyncPersistListener');
    const assignAt = src.indexOf(PERSIST_LISTENER_ASSIGN, ctorAt);
    assert.ok(assignAt > ctorAt && assignAt < fn.end, 'precondition: mountWorkspace assigns window.__ncDrawingsSyncPersistListener after new VelaWorkspace(');
    const listener = src.slice(assignAt, syncStatementEnd(src, assignAt) + 1);
    const calls = [...listener.matchAll(/setGlobalSyncEnabled\s*\([^)]*\)/g)].map((m) => m[0]);

    const faults = [];
    if (!removals.some((i) => i < ctorAt)) {
      faults.push(`the previous listener is removed only at market-chart.js:${removals.map((i) => lineAt(src, i)).join(', :')}, after new VelaWorkspace( at :${lineAt(src, ctorAt)}, so the new workspace's drawings-sync events still reach it`);
    }
    if (calls.length) {
      faults.push(`the listener assigned at market-chart.js:${lineAt(src, assignAt)} calls ${calls.join(', ')}`);
    }
    assert.deepEqual(faults, [], 'the previous listener is removed before new VelaWorkspace( and the listener never writes Global Sync');
  });

  // Counterexample (unfixed): sync-env window (Mac app, nc_w2_enable_all_sync_v1 = '1',
  // nc_w2_global_drawings_v1 = '1'), Global Sync on. The vm copy of market-chart.js:1268-1273 gets
  // {active: false, align: false, source: 'restore'} and calls setGlobalSyncEnabled(false): the
  // master key becomes '0', isGlobalSyncEnabled() false and noobchart:global-sync-changed fires
  // with {active: false, tabId: 'tab-1'}, for every chart and window on the Mac; it also writes
  // noobchart_drawings_sync_off_v1 = '1'. Matches design Hypothesized Root Cause 12 (coupling).
  test("E12 sync: a layout restore event {active: false, source: 'restore'} leaves Global Sync on (master key stays '1')", async (t) => {
    const env = createSyncEnv({ storage: { [GS_MIGRATION_KEY]: '1', [GS_MASTER_KEY]: '1' } });
    t.after(() => env.dispose());
    const [win] = env.windows;
    const gs = await importGlobalSync(env, { window: win });
    assert.equal(gs.isGlobalSyncEnabled(), true, 'precondition: Global Sync is on');
    env.flush();
    assert.equal(win.localStorage.getItem(GS_MASTER_KEY), '1', 'precondition: the master key is 1');

    const persist = await drawingsSyncPersistListener({ win, gs });
    win.addEventListener(DRAWINGS_SYNC_EVENT, persist.listener);
    const globalSyncEvents = env.recordEvents(win, 'noobchart:global-sync-changed');
    win.dispatchEvent(new win.CustomEvent(DRAWINGS_SYNC_EVENT, { detail: { active: false, align: false, source: 'restore' } }));
    env.flush();

    const after = { master: win.localStorage.getItem(GS_MASTER_KEY), globalSync: gs.isGlobalSyncEnabled() };
    const observed = {
      via: persist.via,
      ...after,
      layoutSyncOff: win.localStorage.getItem(LAYOUT_SYNC_OFF_KEY),
      globalSyncEvents: globalSyncEvents.map((e) => e.detail),
    };
    assert.deepEqual(after, { master: '1', globalSync: true }, `a restore event must not change Global Sync: ${JSON.stringify(observed)}`);
  });

  // Counterexample (unfixed): sync-env window (Mac app), the user's last explicit choice is Global
  // Sync on (setGlobalSyncEnabled(true), master key '1'). mountWorkspace computes syncAll = true
  // (market-chart.js:1222); the workspace applies the layout's saved sync with drawings off
  // (applySyncSetting('drawings', undefined), as applyState does) and dispatches {active: false,
  // align: false}; the listener (vm copy of :1268-1273) turns Global Sync off, master '0'. The
  // sync-all block (:1261-1264) then writes noobchart_drawings_sync_off_v1 = '0' and calls
  // workspace.sync.set('drawings', true), which dispatches {active: true, align: true}; the listener
  // only writes the layout key, so the master key stays '0' and Global Sync off, against the
  // user's last choice '1'. Matches design Hypothesized Root Cause 12 (nothing turns it back on).
  test("E13 sync: after a restore {active: false}, the sync-all sync.set('drawings', true) leaves the master key at the user's last choice '1'", async (t) => {
    const env = createSyncEnv({ storage: { [GS_MIGRATION_KEY]: '1', [GS_MASTER_KEY]: '1' } });
    t.after(() => env.dispose());
    const [win] = env.windows;
    const gs = await importGlobalSync(env, { window: win });
    // The user's last explicit choice: Global Sync on (the source argument is ignored by today's
    // setGlobalSyncEnabled(enabled, local) and records the choice in the fixed one).
    gs.setGlobalSyncEnabled(true, true, 'user');
    env.flush();
    assert.equal(win.localStorage.getItem(GS_MASTER_KEY), '1', "precondition: the user's last choice is on");
    assert.equal(gs.isGlobalSyncEnabled(), true, 'precondition: Global Sync is on');

    const persist = await drawingsSyncPersistListener({ win, gs });
    win.addEventListener(DRAWINGS_SYNC_EVENT, persist.listener);
    const ws = syncFakeWorkspace(win);
    const step = await syncAllStep({ win, gs, ws, persist });
    const syncEvents = env.recordEvents(win, DRAWINGS_SYNC_EVENT);
    const snap = (name) => ({
      step: name,
      master: win.localStorage.getItem(GS_MASTER_KEY),
      globalSync: gs.isGlobalSyncEnabled(),
      layoutSyncOff: win.localStorage.getItem(LAYOUT_SYNC_OFF_KEY),
      layoutSync: ws.sync.get('drawings') ?? null,
    });
    const trace = [];

    step.prepare();
    // Layout restore with drawings sync off: the applyState call (chunk-4RHDE7YW.js:11601), with
    // the source the fixed build passes; today's applySyncSetting ignores the extra arguments.
    ws.applySyncSetting('drawings', undefined, false, 'restore');
    env.flush();
    trace.push(snap('restore'));
    assert.equal(syncEvents[0]?.detail?.active, false, 'precondition: the restore dispatches an inactive drawings-sync event');

    step.run();
    env.flush();
    trace.push(snap('sync-all'));
    assert.equal(ws.sync.get('drawings'), true, 'precondition: the sync-all step turns layout drawings sync on');

    const after = { master: win.localStorage.getItem(GS_MASTER_KEY), globalSync: gs.isGlobalSyncEnabled() };
    const observed = { via: [persist.via, step.via], trace, events: syncEvents.map((e) => e.detail) };
    assert.deepEqual(after, { master: '1', globalSync: true }, `Global Sync ends at the user's last choice: ${JSON.stringify(observed)}`);
  });
});

// ---------------------------------------------------------------------------------------------
// E14, E15: the sync pill (src/components/TerminalQuickBar.tsx) and the one-time Global Sync
// repair at boot (chart/global-sync.js)
//
// The fixed pill state comes from syncPillState in chart/sync-status.js (design.md section 15,
// task 18.7). Until that module exists, E14 evaluates today's label expression in vm: the JS
// expression inside the pill's <span className="hidden md:inline">{...}</span>, read from
// TerminalQuickBar.tsx by content (the button carrying data-nc-global-sync-pill), so the model is
// the cited source text itself. E15 boots a fresh chart/global-sync.js instance through
// helpers/sync-env.mjs, as E12 and E13 do (design.md section 14, task 18.3).

const QUICK_BAR_SRC = new URL('../../src/components/TerminalQuickBar.tsx', import.meta.url);
const SYNC_STATUS_URL = new URL('../../chart/sync-status.js', import.meta.url);
const GS_REPAIR_KEY = 'nc_w2_global_sync_repair_v1';
const GS_USER_KEY = 'nc_w2_global_sync_user_v1';
const PILL_ATTR = 'data-nc-global-sync-pill';
const PILL_LABEL_OPEN = '<span className="hidden md:inline">{';

// The pill label for the three sync inputs: syncPillState when chart/sync-status.js exists, else
// today's label expression of TerminalQuickBar.tsx run in vm with `cloud` and `globalSyncOn` bound.
async function syncPillLabel({ globalSync, layoutSync, cloud }) {
  if (existsSync(SYNC_STATUS_URL)) {
    const mod = await import(SYNC_STATUS_URL.href);
    assert.equal(typeof mod.syncPillState, 'function', 'chart/sync-status.js exports syncPillState');
    const state = mod.syncPillState({ globalSync, layoutSync, cloud });
    return { label: state?.label, via: 'chart/sync-status.js syncPillState', state };
  }
  const src = await readFile(QUICK_BAR_SRC, 'utf8');
  const pillAt = src.indexOf(PILL_ATTR);
  assert.ok(pillAt >= 0, `precondition: TerminalQuickBar.tsx still renders the pill button with ${PILL_ATTR}`);
  const spanAt = src.indexOf(PILL_LABEL_OPEN, pillAt);
  assert.ok(spanAt > pillAt, `precondition: the pill renders its label in ${PILL_LABEL_OPEN}...}</span>`);
  const open = spanAt + PILL_LABEL_OPEN.length - 1;
  const close = syncMatchBrace(src, open);
  assert.ok(src.startsWith('</span>', close + 1), 'precondition: the label expression fills the whole <span>');
  const expr = src.slice(open + 1, close).trim();
  const idents = [...new Set(expr.replace(/'(?:[^'\\\n]|\\.)*'/g, "''").match(/[A-Za-z_$][\w$]*/g) ?? [])].sort();
  assert.deepEqual(idents, ['cloud', 'globalSyncOn'], `precondition: today's pill label reads only cloud and globalSyncOn (TerminalQuickBar.tsx:${lineAt(src, spanAt)}: ${expr})`);
  const label = vm.runInNewContext(`(${expr})`, { cloud, globalSyncOn: globalSync });
  return { label, via: `a vm copy of TerminalQuickBar.tsx:${lineAt(src, spanAt)} (${expr})`, state: null };
}

describe('P0 exploration: sync pill and boot repair (E14, E15)', () => {
  // Counterexample (unfixed): Global Sync off, layout drawings sync on, cloud 'Cloud synced'. The
  // vm copy of TerminalQuickBar.tsx:137 (`cloud ? (globalSyncOn ? 'Global Sync' : 'Sync off') :
  // 'Sync'`) reads only cloud and globalSyncOn, so it returns 'Sync off' while layout drawings sync
  // and Cloud Sync both work. Matches design Hypothesized Root Cause 13.
  test("E14 pill: with Global Sync off, layout drawings sync on and cloud 'Cloud synced' the pill label is not 'Sync off'", async () => {
    const inputs = { globalSync: false, layoutSync: true, cloud: 'Cloud synced' };
    const { label, via, state } = await syncPillLabel(inputs);
    const observed = JSON.stringify({ inputs, via, label, state });
    assert.notEqual(label, 'Sync off', `the pill must not read 'Sync off' while layout drawings sync and Cloud Sync are on: ${observed}`);
    assert.ok(['Layout Sync', 'Cloud Sync'].includes(label), `the pill shows the combined state (Layout Sync or Cloud Sync): ${observed}`);
  });

  // Counterexample (unfixed): sync-env Mac window, nc_w2_enable_all_sync_v1 = '1' (migration done),
  // nc_w2_global_drawings_v1 = '0', no nc_w2_global_sync_repair_v1 marker and no
  // nc_w2_global_sync_user_v1 record. defaultGlobalSyncForBoot returns
  // getItem(MASTER_KEY) !== '0' (chart/global-sync.js:45), so isGlobalSyncEnabled() is false, the
  // master key stays '0', and no repair marker is written (0 storage writes of the marker key seen
  // by a second window). Matches design Hypothesized Root Cause 14.
  test("E15 boot: master key '0' with no repair marker and no user record boots with Global Sync on and writes the repair marker once", async (t) => {
    const env = createSyncEnv({
      storage: { [GS_MIGRATION_KEY]: '1', [GS_MASTER_KEY]: '0' },
      windows: [{}, { search: '?nc_win=w2' }],
    });
    t.after(() => env.dispose());
    const [win, other] = env.windows;
    assert.equal(win.localStorage.getItem(GS_REPAIR_KEY), null, 'precondition: no repair marker');
    assert.equal(win.localStorage.getItem(GS_USER_KEY), null, 'precondition: no user record');
    // Every write of the marker key during the boot reaches the second window as a storage event.
    const storageEvents = env.recordEvents(other, 'storage');

    const gs = await importGlobalSync(env, { window: win });
    const globalSync = gs.isGlobalSyncEnabled();
    env.flush();

    const rawMarker = win.localStorage.getItem(GS_REPAIR_KEY);
    let marker = rawMarker;
    try { marker = JSON.parse(rawMarker); } catch {}
    const after = {
      globalSync,
      master: win.localStorage.getItem(GS_MASTER_KEY),
      markerWrites: storageEvents.filter((e) => e.key === GS_REPAIR_KEY).length,
      userRecord: win.localStorage.getItem(GS_USER_KEY),
    };
    const observed = JSON.stringify({ ...after, marker, migration: win.localStorage.getItem(GS_MIGRATION_KEY) });
    assert.deepEqual(after, { globalSync: true, master: '1', markerWrites: 1, userRecord: null }, `the first fixed boot repairs Global Sync once: ${observed}`);
    assert.ok(marker && typeof marker === 'object' && Number.isFinite(marker.at) && marker.changed === true, `the repair marker is {"at": <ms>, "changed": true}: ${observed}`);
  });
});
