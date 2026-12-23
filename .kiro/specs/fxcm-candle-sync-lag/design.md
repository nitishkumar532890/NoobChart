# FXCM Candle Sync and Chart Lag Bugfix Design

## Overview

FXCM candles on NoobChart sometimes differ from the FXCM originals, and the chart does not feel smooth. The defects sit in four layers. This design fixes each layer and keeps every other provider untouched.

| Layer | File(s) | Defects (bugfix.md) |
|---|---|---|
| Azure FXCM server | `azure-fxcm/candle-db.mjs`, `azure-fxcm/server.mjs` | 1.1, 1.2, 1.13 |
| Mac engine (Node) | `desktop/fxcm/canonical-bars.mjs`, `desktop/fxcm/history-reader.mjs`, `desktop/fxcm/history-store.mjs`, `desktop/fxcm-feed.mjs`, new `desktop/fxcm/tick-stream.mjs` | 1.3, 1.7, 1.12 |
| WebView FXCM provider | `desktop/macos/fxcm-provider.js` | 1.4, 1.5, 1.6, 1.8, 1.10, 1.11 |
| Device tier | `desktop/macos/device-tier.js` | 1.9 |

Key decisions:

1. **Volume decides official vs provisional.** Every FXCM PriceHistoryAPI bar sampled had volume > 0, and every tick-built bar (server forming bar or client bar) has volume 0. One helper, `isProvisionalBar(bar, symbol)`, uses this rule everywhere. Equity CFDs are never provisional, so they keep today's behavior (3.8).
2. **One bucket function for the server and the Mac engine.** `fxcmBucketTime(ms, tf)` moves into `canonical-bars.mjs`, which the server already imports. 2h and 4h use the New York 17:00 grid. All other timeframes keep their current buckets (3.2, 3.3).
3. **Provisional bars are temporary.** They open at the previous close, they are never stored as confirmed history on the Mac, and they are re-requested until FXCM confirms them. Official values always win (3.1).
4. **One patch path for corrections.** Confirmed closed bars are patched in place through a single applier with `preserveView: true`. The applier waits while a pan or zoom gesture is active and defers the indicator refresh to idle time.
5. **Device tier is split.** Hardware decides foreground quality. Low Power Mode, thermal pressure and the slow-frame watchdog reduce only background budgets.
6. **Ticks come from the existing SSE stream.** Only the Mac engine connects to `/api/fxcm/stream`, using the existing bearer key. Polls from the WebView are answered from a local buffer, with HTTPS polling as the fallback.
7. **Server answers live reads from SQLite when ticks keep the series current**, and refreshes from PriceHistoryAPI in the background.

Trade-offs:

- Re-anchoring a provisional open to the previous close can hide a real gap for one reconcile cycle (at most about 1.1 s). This only matters for the BTCUSD crypto CFD after its weekend closure, and the official open replaces it (2.6).
- The tick stream adds one long-lived HTTPS connection per Mac engine. It removes about 8 HTTPS round trips per second while a chart is open.
- Property tests need `fast-check` as a new devDependency (not shipped in the app). Hand-written seeded generators were rejected because they cannot shrink failing timestamp cases, and most of these bugs are timestamp bugs.

## Glossary

- **Official bar**: bar from FXCM PriceHistoryAPI, `volume > 0`.
- **Provisional bar**: bar built from ticks by the server (`forming` map in `candle-db.mjs`) or by the client (`push`, `observedBar`, custom buckets). `volume === 0`. A client-aggregated custom bar is also unsettled when any of its base bars is provisional (`unsettled: true`).
- **NY grid**: FXCM session grid that starts each trading day at 17:00 America/New_York (22:00 UTC in winter, 21:00 UTC in summer). 4H buckets are 22, 02, 06, 10, 14, 18 UTC in winter and 21, 01, 05, 09, 13, 17 UTC in summer. 2H buckets follow the same anchor.
- **Contiguous**: for intraday, `next.time - prev.time <= 2 * step` (the same rule `candle-db.onTick` uses). For D and W, always contiguous. For M, next month index = previous + 1.
- **Settled prefix**: the part of an open-ended (live) response that the Mac engine may store as confirmed history. It ends before the first provisional row and before the forming row.
- **Settle queue**: client-side list of provisional closed bars that must be re-requested and patched once FXCM confirms them.
- **Patch applier**: client function that writes official bar values into the displayed series, the provider caches and the Vela cache store.
- **Interaction window**: `renderer.__ncInteractionUntil`, set by `chart-runtime.js` to 300 ms after the last wheel, drag or pinch event.
- **Hardware tier / pressure tier**: hardware tier comes from RAM, cores and the canvas probe only. Pressure tier also includes Low Power Mode, thermal state and the slow-frame watchdog.
- **Foreground keys**: `maxDpr`, `tickPollMs`, `smoothMotion`, `indicatorFlushMs`. **Background keys**: `adjacentPrefetchMax`, `warmDelayMs`, `maxBarMemo`, `maxRetainBars`, `maxBackfillTarget`, `maxMemEntries`, `tickPollHiddenMs`.

## Bug Details

### Evidence

Collected on 22 Dec 2026 from the live Azure feed and this Mac:

| Check | Result |
|---|---|
| XAUUSD 4H, last 30 bars | Extra bar `12-22T16:00 V=0` between official `14:00` and `18:00`. Open gaps +0.23 and −1.91. 77 of 300 rows fail the UTC 22:00-anchored check because they are on the 4h UTC grid. |
| EURUSD, USOIL 4H | Same extra `16:00 V=0` bar. |
| USOIL 1m | `12-22T18:22 V=0` opens 0.005 away from the previous close. |
| 1m–2h and D for XAUUSD, EURUSD, USOIL | No open gaps, no volume-0 rows. |
| Older windows (−6 h, −18 h, −30 h) for 6 symbols on 1m/5m/15m/1h | No volume-0 rows. Only official gaps (NAS100 0.01–0.05, BTCUSD weekend gap). |
| Weekend and CFD daily break, 1m | Official open = previous close for XAUUSD, EURUSD, USOIL, NAS100. |
| Mac | `pmset lowpowermode 1` on AC power. Engine reports tier `lite`. |
| Azure `bars` latency | 0.66–1.6 s cold, about 0.24 s warm. `ticks` about 0.29 s on a new connection. |
| Azure `/api/fxcm/stream` | Authenticated SSE works: 94 tick events in 4 s. |

### Bug Conditions

Each condition names the input that triggers a defect. The fix must change the result for every input that satisfies a condition and nothing else.

```text
C1  serverForming(tick t, tf) where tf in {120, 240}
      and floor(t / step) * step != fxcmBucketTime(t, tf)                       -> 1.1
C2  serverRead(rows) where rows[i] is provisional, not equity,
      contiguous with rows[i-1], and rows[i].open != rows[i-1].close           -> 1.2
C3  engineHeal(lower, tf) where tf in {120, 240}
      or the first aggregated bucket starts before lower[0].time              -> 1.3
C4  clientNewBar(prev, bid) built by observedBar or by a custom bucket
      that does not directly follow prev, and bid != prev.close               -> 1.4
C5  clientConfirm(closed) where closed differs from the displayed bar
      and (tf != '1' and tf is native) or the next bar is provisional
      with open != closed.close                                               -> 1.5
C6  clientReconcile(cur, latest) where latest is provisional
      and the chosen open != previous official close                          -> 1.6
C7  engineLiveResponse(rows) where a provisional row precedes the forming row
      and the row is written to historyRanges or historyStore                 -> 1.7
C8  staleHealSuccess(loaded, fresh) with loaded bars older than fresh[0]
      or a viewport that is not preserved                                     -> 1.8
C9  tierConfig(profile, pressure) where pressure lowers a foreground key
      below the hardware tier value                                          -> 1.9
C10 pollSchedule(now) where a 1m chart is open and now % 60000 is
      outside [4000, 59000]                                                  -> 1.10
C11 closedCorrection while interacting, or a correction that calls
      notifySessionsBars('history') in the same task                         -> 1.11
C12 tickPoll while the SSE stream is healthy                                  -> 1.12
C13 serverLiveRead where the series is hydrated, ticked within 30 s,
      not stale, and ageMs >= 180 s (ticks flowing)                          -> 1.13
```

## Expected Behavior

- C1: server forming bars use `fxcmBucketTime`, so the 4H live bar for 14:00–18:00 UTC (winter) is the official 14:00 bar (2.1).
- C2: `candle-db.getBars` returns the provisional row with `open = prev.close`, `high = max(high, open)`, `low = min(low, open)` (2.2).
- C3: `aggregateBarsIntoTf` uses `fxcmBucketTime` and drops a first bucket that starts before `lower[0].time` (2.3).
- C4: every client-built bar opens at `prev.close`, includes the bid in high and low, and has volume 0 (2.4).
- C5: the patch applier replaces the closed bar in place on every timeframe and re-anchors a provisional successor (2.5).
- C6: `chooseLiveOpen` uses `latest.open` only when `latest` is official (2.6).
- C7: only the settled prefix is stored, and the client settle queue fetches the official values (2.7).
- C8: `mergeHealedSeries` keeps older history and the viewport (2.8).
- C9: foreground keys come from the hardware tier (2.9).
- C10: the poll delay is the tier cadence with jitter at every second of the minute (2.10).
- C11: corrections wait for the interaction window to end, and the indicator refresh is coalesced to idle time (2.11).
- C12: tick polls are answered from the local buffer (2.12).
- C13: the server returns SQLite rows immediately and refreshes in the background (2.13).

## Hypothesized Root Cause

1. **4H off-grid forming bars (1.1).** `azure-fxcm/candle-db.mjs:45` (`bucketTimeForTf`) returns `Math.floor(ms / step) * step` for every intraday tf. FXCM's 4H bars start at 22:00 UTC (winter), so a tick at 16:30 UTC lands in a 16:00 bucket that FXCM never produces. `onTick` treats it as contiguous with the official 14:00 bar (`bucket - cur.time <= step * 2`), starts a new forming bar at 16:00 and `flushForming` writes it to SQLite. The official 18:00 bar later arrives under a different key, so the fake row is never overwritten. 2H is correct in winter only because 22:00 is even.
2. **Stale provisional open (1.2).** `onTick` sets the new forming bar's open to `cur.close` at rollover. When a later PriceHistoryAPI refresh revises the previous bar's close, `putBars` updates the previous row but nothing re-anchors the forming row.
3. **UTC heal aggregation (1.3).** `desktop/fxcm/canonical-bars.mjs:333` buckets with `Math.floor(b.time / step) * step`. `healStaleLiveTail` also returns the raw aggregated window on a cliff (line 388), whose first bucket may contain only part of its period.
4. **Bid-opened client bars (1.4).** `fxcm-provider.js:845` (`observedBar`) returns `open: q.bid`. Line 874 uses `q.bid` as the custom-bucket open when the bucket does not directly follow the previous one.
5. **Dropped confirmations (1.5).** `refreshClosed` (`fxcm-provider.js:672`) re-sets the series only for tf `'1'` and custom TFs. For other native TFs it calls `o.healGap(closed.time - 1)` (line 693). Vela's `applyBar` ignores a bar older than the last bar, so the correction is lost. The live bar's open is never re-anchored to the confirmed close.
6. **Open heuristics on provisional bars (1.6).** `reconcile` and `reconcileCustom` (lines 712, 751) keep `cur.open` for changes under 0.5% and reject changes over 30% on volume-0 bars, instead of checking whether the server bar is official.
7. **Provisional rows persisted (1.7).** `history-reader.mjs:55` puts every row except the last into `historyRanges`, and line 68 saves the same rows to disk. Provisional closed rows become "confirmed" history that later scrolls and reloads reuse.
8. **Heal replaces the series (1.8).** `scheduleStaleHeal` (`fxcm-provider.js:377`) calls `o.setBarSeries(fresh, { preserveView: false })` with the 300-bar heal window.
9. **Low Power Mode lowers foreground quality (1.9).** `device-tier.js:90` returns `lite` for `lowPower`, and the watchdog (line 204) steps the whole tier down. `chart-runtime.js` then caps DPR at 1.5, disables smooth scroll and throttles indicators, and `fxcm-provider.js` polls every 500 ms.
10. **Minute-edge burst (1.10).** `fxcm-provider.js:1500` (`rapid`) schedules polls every 10 ms during 8 s of every minute when any 1m chart is subscribed.
11. **Correction stutter (1.11).** `refreshClosed` calls `o.setBarSeries` and `o.notifySessionsBars('history')` synchronously, which re-runs every indicator on the full series, also during gestures.
12. **Per-poll HTTPS (1.12).** `fxcm-feed.mjs` answers every `ticks` poll with a new HTTPS request to Azure. The server's SSE stream (`server.mjs:388`) is unused.
13. **Synchronous server refresh (1.13).** `server.mjs:160` allows stale-while-revalidate only when `ageMs < 180 s` with ticks flowing. Live ticks keep the forming bar current, but `updated_at` only changes on PriceHistoryAPI refreshes, so a series opened after 3 minutes waits for PriceHistoryAPI.

## Correctness Properties

### Property 1: FXCM bucket grid

For every timestamp `ms` (2015–2030) and every native tf, `b = fxcmBucketTime(ms, tf)` satisfies `b <= ms < b + step(tf)` for intraday tfs. For tf in `{120, 240}`, the UTC hour of `b` is in the NY-anchored set for that date (winter `{22, 2, 6, 10, 14, 18}` for 4H, even hours for 2H; summer shifted by −1 h). For tf in `{1, 2, 3, 5, 15, 30, 60}`, `b === Math.floor(ms / step) * step`. For D, W and M, `b` equals the legacy `bucketTimeForTf` result (reference copy in the test).

**Validates: Requirements 2.1, 2.3, 3.2, 3.3**

### Property 2: Server forming bars stay on grid and monotonic

For every hydrated series and every generated stream of increasing ticks, every forming bar that `candle-db.onTick` creates has `time === fxcmBucketTime(time, tf)`, and within one bucket `high` never decreases, `low` never increases, `close` equals the last bid and `volume` never decreases.

**Validates: Requirements 2.1, 3.4**

### Property 3: Provisional rows are re-anchored, official rows are untouched

For every generated row list mixing official and provisional rows, `reanchorProvisional(rows, tf, symbol)` returns a list with the same length and times. Official rows are deep-equal to the input. Equity-symbol rows are deep-equal to the input. Every non-equity provisional row that is contiguous with its predecessor has `open === prev.close` and `low <= open <= high` and `low <= close <= high`, where `prev` is the already re-anchored predecessor.

**Validates: Requirements 2.2, 3.1, 3.8**

### Property 4: Heal aggregation uses the FXCM grid and full periods

For every generated lower-TF window and target tf in the heal chain, every bar from `aggregateBarsIntoTf(lower, tf)` has `time === fxcmBucketTime(time, tf)` and `time >= lower[0].time`, and its OHLCV equals the fold of the lower bars in that bucket (first open, max high, min low, last close, summed volume).

**Validates: Requirements 2.3**

### Property 5: Live open selection

For every previous bar `prev`, bid and new bucket time, `startLiveBar(prev, bid, time)` returns `open === prev.close`, `high === max(prev.close, bid)`, `low === min(prev.close, bid)`, `close === bid` and `volume === 0`.

For every forming bar `cur`, server bar `latest` with the same time, and closed bar `closedPrev`, `chooseLiveOpen(cur, latest, closedPrev, step)` returns `latest.open` when `latest` is official, else `closedPrev.close` when `closedPrev` is official and contiguous with `cur`, else `cur.open`. The bar `r = reconcileLiveBar(cur, latest, closedPrev, step)` has `r.open` equal to that choice, `r.close === cur.close`, `r.high >= max(r.open, r.close, latest.high)`, `r.low <= min(r.open, r.close, latest.low)` and `r.volume === max(cur.volume, latest.volume)`. When `r.open === cur.open`, also `r.high >= cur.high` and `r.low <= cur.low`.

**Validates: Requirements 2.4, 2.6**

### Property 6: Closed-bar patches are applied in place

For every displayed series `bars` (sorted, unique times) and every set of official patches whose times exist in `bars` and are older than the last bar, `patchClosedBars(bars, patches)` returns a series with the same length and times. Each patched index equals the official patch. Each unpatched index equals the input, except a provisional bar directly after a patched bar, which has `open === patch.close`, `high === max(old.high, patch.close)`, `low === min(old.low, patch.close)` and an unchanged close. An official successor is never re-anchored. The input array is not mutated.

**Validates: Requirements 2.5, 3.1, 3.4**

### Property 7: Only the settled prefix is stored

For every live response `rows` and symbol, `settledPrefix(rows, tf, symbol)` returns `{rows: s, end}` where `s` is a prefix of `rows` without the last row, `s` contains no provisional row, and `end < rows[s.length].time`. For equity symbols, `s` equals `rows.slice(0, -1)` (today's behavior).

**Validates: Requirements 2.7, 3.8**

### Property 8: Stale-heal merge keeps history

For every loaded series and fresh window (both sorted, unique times), `mergeHealedSeries(loaded, fresh, gapFn)` returns bars sorted by unique time that contain every fresh bar unchanged. When the last loaded bar before `fresh[0]` connects without a missing trading gap, every loaded bar older than `fresh[0].time` is kept. When it does not connect, no loaded bar older than `fresh[0].time` is kept and `needOlderFrom === fresh[0].time - 1`.

**Validates: Requirements 2.8**

### Property 9: Pressure never lowers foreground quality

For every native or browser profile, every pressure input (Low Power Mode, thermal state, any sequence of watchdog frame samples), the effective config's foreground keys equal `TIER_CONFIGS[hardwareTier]` and its background keys equal `TIER_CONFIGS[pressureTier]`, where `pressureTier` is never above `hardwareTier`. Profiles with 6 GB RAM or less, 4 cores or less, or a canvas probe above 28 ms have a `lite` hardware tier.

**Validates: Requirements 2.9, 3.11**

### Property 10: SSE parsing round trip

For every list of ticks encoded as SSE frames (`event: tick`, `data: <json>`, blank line), mixed with comment lines (`: ping`) and `\r\n` or `\n` line endings, and split into arbitrary chunks, the stateful parser yields exactly the encoded ticks in order.

**Validates: Requirements 2.12**

### Property 11: Local tick snapshots match the server

For every tick sequence with increasing seq, every wanted set, every `since >= connectSeq - 1` and every `now`, the local buffer snapshot equals a reference model of the server `ticks` op (`server.mjs`: per-ticker ring of 240 trimmed to 180, 60 s cutoff, `seq > since`, sorted by seq, latest quote per wanted ticker).

**Validates: Requirements 2.12, 3.9**

## Fix Implementation

### Architecture

```mermaid
flowchart LR
  FC[FXCM ForexConnect] --> ING[fxcm_ingestor.cpp]
  ING -->|tick lines| SRV[server.mjs]
  ING -->|bar lines| SRV
  SRV --> DB[(candle-db SQLite<br/>fxcmBucketTime grid<br/>reanchorProvisional)]
  SRV -->|/api/fxcm/stream SSE| TS[tick-stream.mjs buffer]
  SRV -->|/api/fxcm/market| FEED[fxcm-feed.mjs]
  TS --> FEED
  FEED --> HR[history-reader<br/>settledPrefix]
  FEED -->|127.0.0.1:45112 /fxcm| WK[WKWebView fxcm-provider.js]
  WK -->|startLiveBar / chooseLiveOpen| VELA[Vela orchestrator + renderer]
  WK -->|settle queue -> patch applier| VELA
  DT[device-tier.js<br/>hardware vs pressure] --> WK
  DT --> RT[chart-runtime.js]
```

### 1. Shared bar helpers (`desktop/fxcm/canonical-bars.mjs`)

- `export function fxcmBucketTime(ms, tf)`:
  - `'D'`, `'W'`, `'M'`: the current `bucketTimeForTf` logic from `candle-db.mjs`, moved here unchanged.
  - `'120'`, `'240'`: `t = nyTradingMs(ms); off = t - ms; return Math.floor(t / step) * step - off`.
  - Other intraday: `Math.floor(ms / step) * step`.
- `export function isProvisionalBar(b, symbol = '')`: `!isEquitySymbol(symbol) && Number(b?.volume || 0) === 0`.
- `export function isContiguousBar(prev, next, tf)`: the contiguity rule from the glossary.
- `export function settledPrefix(rows, tf, symbol)`: returns `{ rows, end }` as described in Property 7. Equity symbols return `rows.slice(0, -1)` with `end = rows.at(-1).time - 1`.
- `aggregateBarsIntoTf(lower, tf)`: buckets with `fxcmBucketTime`, then drops leading buckets whose time is before `lower[0].time`.
- `healStaleLiveTail`: uses the new aggregation, so the cliff path and the merge path both start at a full period.
- `canonicalizeBars`: for tf `'120'` and `'240'`, drops volume-0 rows whose time is not `fxcmBucketTime(time, tf)`. This removes the fake 16:00 4H rows from server responses, RAM ranges and disk snapshots, even before the server cleanup runs.

### 2. Azure candle store (`azure-fxcm/candle-db.mjs`)

- `bucketTimeForTf` delegates to `fxcmBucketTime` and stays exported for compatibility.
- `export function reanchorProvisional(rows, tf, symbol)`: pure function for Property 3. `getBars` calls it after the forming-bar merge and before the monthly dedupe.
- `isFormingCurrent(symbol, tf, now)`: true when a forming bar exists, its bucket equals `fxcmBucketTime(now, tf)` (or the current D/W/M period), and the symbol ticked within 30 s.
- `export function hasUnsettledClosed(rows, tf, now)`: true when one of the last 5 rows, excluding the last, is volume 0 and its period ended more than 2 s ago.
- `export function liveServeMode(input)`: pure decision used by `server.mjs`:

| Condition (to = 0) | Mode |
|---|---|
| not enough cached rows, or tail stale | `sync` |
| fresh by today's rule and no unsettled closed row | `db` |
| forming current and tail not stale (any age) | `swr` |
| today's `swrEligible` rule | `swr` |
| otherwise | `sync` |

`to > 0` keeps today's behavior.

### 3. Azure API server (`azure-fxcm/server.mjs`)

- `loadBars` uses `liveServeMode`. `swr` answers from SQLite and starts `refreshRemote` in the background. Background refreshes stay deduplicated by `bgRefreshSet`, limited by `pendingQueue.length < 8`, and gain a 2 s minimum interval per series.
- SSE: every 15 s write `: ping\n\n` to each stream client so the Mac engine can detect a dead connection. The interval is unref'd and cleared on shutdown.
- No change to the URL format, auth, rate limits, response shape or the ingestor.

### 4. Azure database repair (new `azure-fxcm/repair-candles.mjs`)

- CLI: `node repair-candles.mjs --db <path> [--apply]`.
- Always prints counts per symbol and tf of rows in tf `120`/`240` with `volume = 0` and `time != fxcmBucketTime(time, tf)`. Prints no secrets.
- With `--apply`: first runs `VACUUM INTO '<db>.backup-<UTC timestamp>.db'` (consistent copy while the WAL database is live), verifies the backup opens and has the same row count, then deletes the counted rows in one transaction and prints the deleted count.
- Imports `fxcmBucketTime` from the `canonical-bars.mjs` copy deployed next to it.

### 5. Server deployment procedure (run only after user approval)

1. Read-only inspection over SSH (`~/.ssh/id_ed25519_noobchart`): service unit name, install directory (expected `/opt/noobchart-fxcm`), DB path (expected `/var/lib/noobchart-fxcm/candles.db`), Node version. Never print environment variables.
2. Copy the current deployed `server.mjs`, `candle-db.mjs`, `canonical-bars.mjs`, `calendar-history.mjs`, `altare-months.mjs` to a timestamped backup directory on the VM.
3. Upload the new files plus `repair-candles.mjs`, then restart the service. The restart also clears the in-memory off-grid forming bars.
4. Run `repair-candles.mjs` without `--apply`, show the counts to the user, then run with `--apply`.
5. Verify through the API with a read-only scan: 4H for XAUUSD, EURUSD, USOIL has no off-grid rows and no volume-0 closed rows, and open = previous close except official gaps.
6. Rollback: restore the backup directory and restart. The DB backup restores the deleted rows if needed.

### 6. Mac engine history (`desktop/fxcm/history-reader.mjs`, `desktop/fxcm/history-store.mjs`)

- `page()`: for live responses (`to = 0`), use `settledPrefix` for `ranges.put` and `store.save` instead of "all rows but the last". Historical responses (`to > 0`) are unchanged.
- `history-store.mjs`: bump file prefixes (`history-v32-` → `history-v33-`, `history-v35-` → `history-v36-`) so snapshots that may contain provisional or off-grid rows are not reused. Old files age out through the existing 24-slot rotation.

### 7. Tick stream (new `desktop/fxcm/tick-stream.mjs`, `desktop/fxcm-feed.mjs`)

- `createSseParser()`: stateful, returns `push(text) -> events[]`. Handles chunk splits, `\r\n`, comments and multi-line data.
- `createTickBuffer({ ringMax: 240, ringKeep: 180, maxAgeMs: 60000 })`:
  - `push(tick)`: ignores ticks with `seq <= lastSeq` from the same connection. A seq lower than `lastSeq - 1` after a reconnect means the server restarted, so the buffer resets first.
  - `seedQuotes(quotes)`: called with quotes from every HTTPS `ticks` response.
  - `snapshot({ wanted, since, now })`: returns `{ seq, quotes, ticks }` with the server's semantics, or `null` when `since < connectSeq - 1` or a wanted ticker has no quote.
- `createTickStream({ url, key, fetchImpl, now, onTick })`: connects with `Authorization: Bearer <key>` and `redirect: 'error'`, reconnects with backoff from 1 s to 30 s, and exposes `answer(p, meta)` and `status()` (connected, last event age, last tick age, local answers, fallbacks; never the key or URL query).
- Healthy means: connected, last event (tick or ping) within 20 s, last tick within 5 s. Otherwise `answer` returns `null` and the HTTPS path runs as today.
- `fxcm-feed.mjs`: starts the stream only when `hasFeed()` is true and the endpoint path ends with `/api/fxcm/market` (stream path `/api/fxcm/stream`). `recentCharts` gains an optional `localTicks` argument that is tried before `page(p)` for `op: 'ticks'`; the `fresh` map is still updated. Stream ticks also update `lastQuotes`. `close()` stops the stream. `status()` adds stream telemetry.
- `desktop/build-mac-app.sh`: add `tick-stream` to the copied `desktop/fxcm/*.mjs` list.

### 8. WebView FXCM provider (`desktop/macos/fxcm-provider.js`)

Pure helpers are defined at the top of the IIFE, used by the provider and exposed read-only as `window.__ncFxcmPure` for tests:

- `startLiveBar(prev, bid, time)` (Property 5).
- `chooseLiveOpen(cur, latest, closedPrev, step)` (Property 5).
- `reconcileLiveBar(cur, latest, closedPrev, step)` (Property 5). When the open changes and the old high or low was set only by the old open, that extreme falls back to `cur.close`, as the current `keepCurHigh` / `keepCurLow` logic does.
- `patchClosedBars(bars, patches, { halfTick })` returns `{ bars, changed }` (Property 6). Differences within half a tick are ignored.
- `mergeHealedSeries(loaded, fresh, gapFn)` returns `{ bars, connected, needOlderFrom }` (Property 8).

Behavior changes:

- **Live bar creation**: `observedBar` and the custom-bucket branch in `push` use `startLiveBar`. The native contiguous branch already opens at `prev.close`.
- **Reconcile**: `reconcile` and `reconcileCustom` build the corrected bar with `reconcileLiveBar`, using `bars.at(-2)` as `closedPrev`, and drop the 0.5% and 30% open rules. The 30% close-spike retry stays.
- **Custom aggregation**: `aggregateCustomBars` sets `unsettled: true` on buckets that contain a provisional base bar.
- **Patch applier** `applyOfficial(symbol, tf, officialBars)` replaces `refreshClosed`:
  1. Updates `heads`, `barMemo` rows and any Vela cache store series (`ws.feed.cache.store.series`) for the same ticker and timeframe that already contain those times.
  2. For each matching chart cell (FXCM symbol, same timeframe, live, not replay, not switching market, not healing), runs `patchClosedBars` on `o.rawBars`. When changed and outside the interaction window, calls `o.setBarSeries(bars, { preserveView: true })` once. Inside the interaction window, the patches wait in a per-orchestrator queue.
  3. Marks the orchestrator for one indicator refresh. Refreshes run through `window.requestIdleCallback` with a 1 s timeout when available, otherwise on the next poll. A refresh found inside the interaction window is postponed. Several patches cause one `o.notifySessionsBars('history')`.
  4. Subscribers still receive the corrected closed bar, as today.
- **Settle queue**: after every live load, rollover, reconcile and bar fallback, provisional or unsettled closed bars among the last 8 displayed bars are queued per `symbol:tf` with due times 3 s, 9 s and 25 s after their bucket closed. `poll()` runs at most one due settle request at a time (native: `bars` with `limit = bars back to the oldest pending + 2`, at most 300; custom: base tf with `limit = ratio * (n + 2)`, at most 1500, then `aggregateCustomBars`). Official results go to `applyOfficial`. Entries are dropped when settled, after the third try, on unsubscribe, and are skipped during replay. This uses the poll loop instead of new timers.
- **Stale heal**: on success, `mergeHealedSeries(o.rawBars, fresh, hasMissingTradingGap)`. Connected: commit the merged bars. Disconnected: fetch `bars` with `to = needOlderFrom` and `limit = min(1200, max(0, loaded.length - fresh.length))`, then commit `older + fresh`. Commits use the patch applier's interaction rule and `preserveView: true`.
- **Polling cadence**: remove `rapid` and the 10 ms branch. The rest of the schedule is unchanged.

### 9. Device tier (`desktop/macos/device-tier.js`)

- `hardwareTier = classify({ ...profile, lowPower: false, thermal: 'nominal' }, benchMs)`.
- `pressureTier = min(classify(profile, benchMs), hardwareTier stepped down by the watchdog)`.
- `config = { ...TIER_CONFIGS[pressureTier], ...pick(TIER_CONFIGS[hardwareTier], FOREGROUND_KEYS) }`, frozen and cached until either tier changes.
- `tier` and `dataset.ncTier` keep reporting the pressure tier (existing tests). New getter `hardwareTier`.
- Listeners still fire on any change. `chart-runtime.js` reads `maxDpr` and `smoothMotion` from `config`, so DPR no longer drops under pressure and no code change is needed there.
- The Swift `computeDeviceTier` and `mac-engine.mjs` cache sizes stay as they are, because they are background budgets.

### Files not changed

`chart/scroll-physics.js`, `chart/*` modules, `build.mjs`, `chart-runtime.js`, `NoobChartApp.swift`, `fxcm_ingestor.cpp`, auth code, Supabase schemas, drawing and cloud-sync storage keys. No `npm run build` is required because nothing under `chart/` or `workspace-cloud.mjs` changes.

## Testing Strategy

### Tools

- `node --test desktop/tests/*.test.mjs` (Node 24.22.1).
- `fast-check` (latest 4.x) as a devDependency. Every property runs with `numRuns: 200` (at least 100).
- Server modules: a helper `desktop/tests/helpers/stage-server.mjs` copies `azure-fxcm/candle-db.mjs`, `azure-fxcm/repair-candles.mjs` and `desktop/fxcm/{canonical-bars,calendar-history,altare-months}.mjs` into a temp directory and imports them from there, matching the VM layout. `candle-db` tests use `':memory:'` databases. `server.mjs` is never imported because it starts a server at load time.
- WebView provider: the existing `vm.runInNewContext` harness. New harnesses capture the poll callback explicitly instead of "the last timer".
- No test reads the real `azure.key` or opens a network connection. Engine tests call `recentCharts`, `historyReader` and `createTickStream` with mocked `page` and `fetchImpl` functions. `createFeed` is only called with `enabled = false`, as today.

### Exploration tests (must fail before the fix)

| ID | Test | Defect |
|---|---|---|
| E1 | `candle-db.onTick` on a hydrated 4H XAUUSD series with a tick at 16:30 UTC (winter) creates a forming bar at 16:00 | 1.1 |
| E2 | `candle-db.getBars` after an official revision of the previous 1m close returns a provisional row whose open differs from it | 1.2 |
| E3 | `aggregateBarsIntoTf(lower1h, '240')` returns a 16:00 UTC bucket | 1.3 |
| E4 | vm harness: `observedBar` path opens at the bid, not `prev.close` | 1.4 |
| E5 | vm harness: 5m rollover with a corrected closed bar leaves `rawBars[-2]` unchanged and calls `healGap` | 1.5 |
| E6 | vm harness: reconcile with a provisional server bar 0.3% away keeps `cur.open` instead of the official previous close | 1.6 |
| E7 | `historyReader` stores a provisional closed row in `historyRanges` | 1.7 |
| E8 | vm harness: stale heal calls `setBarSeries(fresh, { preserveView: false })` and drops older bars | 1.8 |
| E9 | device tier with `lowPower: true` on a 16 GB / 12-core profile has `config.maxDpr === 1.5` | 1.9 |
| E10 | vm harness: poll scheduled at 59.7 s into the minute uses a 10 ms delay | 1.10 |
| E11 | vm harness: a 1m correction inside the interaction window calls `setBarSeries` and `notifySessionsBars('history')` synchronously | 1.11 |
| E12 | `recentCharts(page, …, localTicks)` calls the mocked HTTPS `page` for `op: 'ticks'` even though `localTicks` returns a healthy snapshot | 1.12 |

After the fix, each exploration test asserts the expected behavior and passes.

### Preservation tests (must pass before and after the fix)

- Property 1 restricted to tfs `1, 2, 3, 5, 15, 30, 60, D, W, M` against the legacy implementation.
- Property 2 monotonic part on tfs `1, 5, 15, 30, 60` (on-grid holds there on unfixed code too).
- Property 3 official-row and equity-row parts through `getBars` on unfixed code (no re-anchoring exists, so official rows are unchanged).
- Device tier: Property 9 lite-hardware part and the existing nominal-profile cases.
- Existing example suites: spike and stub filters (3.5), replay (3.6), non-FXCM providers (3.7), viewport preservation (3.10), HTTPS tick polling (3.9), credential checks (3.12).

### Fix-checking property tests

One test per property: Properties 1–11 as written above, in `desktop/tests/fxcm-sync-fix.test.mjs` (Properties 1–9) and `desktop/tests/fxcm-tick-stream.test.mjs` (Properties 10–11).

### Example and integration tests

- 2.10: polls at 0.5 s, 30 s and 59.7 s into the minute use the tier cadence (with jitter bounds), never 10 ms.
- 2.11: two corrections inside the interaction window cause no `setBarSeries`; after the window, one `setBarSeries` with `preserveView: true` and one deferred `notifySessionsBars('history')`.
- 2.7: settle queue requests a provisional closed 1m bar at 3 s and patches it when the second response is official; it stops after three tries; it never runs during replay.
- 2.13: `liveServeMode` decision table.
- 2.12 / 3.9: stream silent for 6 s, disconnected, or `since < connectSeq - 1` falls back to HTTPS with the same response shape.
- 3.12: static checks that the stream key is only read in `fxcm-feed.mjs`, `status()` contains no key, and the WebView never receives the stream URL.
- 3.13: full suite passes; `git diff --quiet chart/scroll-physics.js`; storage key strings unchanged.

### Live verification (read-only, after deployment)

- API scan of 1m–4H and D for XAUUSD, EURUSD, USOIL, NAS100, GBPUSD, BTCUSD: no off-grid 120/240 rows, no volume-0 closed rows older than 30 s, opens equal previous close except official gaps.
- `/fxcm-status`: stream connected, local answers increasing, fallbacks only while the market is closed.
- Manual check in the rebuilt app with Low Power Mode on: DPR 2, smooth scroll on, no candle change after reload on 4H XAUUSD, no visible stutter at 1m candle close while panning.
