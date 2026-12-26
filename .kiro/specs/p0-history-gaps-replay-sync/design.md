# P0 History Gaps, Replay and Sync Bugfix Design

## Overview

NoobChart v.1.1.1.67 has four P0 defects (bugfix.md): FXCM history jumps between disconnected eras, Replay stalls after a switch to a lower timeframe, watchlist rows clip the ticker, and the top bar reads "Sync off" while sync should be on. Two causes explain most of them. No layer checks that a history page connects to the series it joins, and request-scoped or boot-time events change global state (the FXCM provider phase and the Global Sync key). The fix adds one session-aware gap rule, applies it wherever FXCM history is served, stored or merged, keeps Replay failures scoped to the request, sizes the watchlist columns to their content, and lets only an explicit user toggle change Global Sync.

| Layer | Files | Defects |
|---|---|---|
| Shared gap rule | `desktop/fxcm/canonical-bars.mjs` (deployed next to the server and copied into the app), WebView copy in `desktop/macos/fxcm-provider.js` | 1.5 |
| Azure FXCM server | `azure-fxcm/candle-db.mjs`, `azure-fxcm/server.mjs`, new `azure-fxcm/gap-report.mjs` | 1.1, 1.2 |
| Mac engine | `desktop/fxcm/ranges.mjs`, `desktop/fxcm/history-store.mjs`, `desktop/fxcm/history-reader.mjs`, `desktop/fxcm-feed.mjs`, new `desktop/fxcm/gap-scan.mjs`, `desktop/mac-engine.mjs` | 1.3, 1.4, 1.8 (forward probe), 1.6 (diagnostic) |
| Vela patches | new `vela-patches/series-guard.mjs`, `vela-patches/replay.mjs`, `vela-patches/sync-source.mjs`, `build.mjs` | 1.4, 1.7, 1.9, 1.11 |
| WebView | `desktop/macos/fxcm-provider.js`, `desktop/macos/tv-replay.js`, `desktop/macos/chart-runtime.js`, `chart/replay-bar.js` | 1.6 (live-bar reconcile), 1.8, 1.9, 2.11 |
| UI and sync | `src/components/WatchlistPanel.tsx`, `src/components/TerminalQuickBar.tsx`, new `chart/sync-status.js`, new `chart/drawings-sync-policy.js`, `chart/global-sync.js`, `market-chart.js` | 1.10, 1.11, 1.12, 1.13, 1.14 |

### Design decisions

**D1. One gap rule with two classes.** `classifyBarGap(prevTime, nextTime, tf, symbol)` in `canonical-bars.mjs` counts the missing trading units strictly between two bars and returns `connected`, `suspect` or `hole`.

| Timeframe | Unit counted | connected | suspect | hole |
|---|---|---|---|---|
| 1m to 4H, custom intraday, D | missing full New York trading days (17:00 to 17:00 sessions) | 0–1 | 2–9 | 10 or more |
| W | missing weeks (`nyTradingWeekIndex`) | 0 | 1 | 2 or more |
| M | missing months (`nyTradingMonthIndex`) | 0 | 1–5 | 6 or more |

- A trading day is a weekday session (trading-day index Monday to Friday) that is not a global FX holiday (`isGlobalFxHolidayDay`, Jan 1 and Dec 25). Weekends and the 17:00 break never count. Crypto CFDs (`isCryptoSymbol`) count every calendar day. Equity CFDs (`isEquitySymbol`) count weekdays only, and whole-day counting ignores their off-session hours.
- The server can ask FXCM, so it fills both classes and treats a suspect range that FXCM confirms empty as a closure. The Mac engine and the chart cannot ask, so they cut only at `hole`.
- **Deviation from the brief.** The brief proposed `hole` at 5 trading days (2 weeks on W, 2 months on M) and `suspect` above 1 (1 week, 1 month). Saved snapshots on this Mac show gaps that are probably FXCM-native and must stay reachable: XAUUSD D 2009-09-08 → 2009-09-20 (8 missing trading days, the same start as the XAUUSD 1H and 2H eras) and monthly SDK skips of 2–4 months (NAS100 and SPX500 2016-04..05, US30 2016-04..07) that `calendar-history.mjs` repairs from D. With 5 and 2, the fixed server would answer no-data at those gaps, and history before 2009-09 (XAUUSD D) or 2016 (index M) would become unreachable. The era holes seen are much larger: XAUUSD 15m about 520 trading days, USOIL 15m about 6 years, XAUUSD 1H and 2H about 16.5 years, USOIL M 116 months, UKOIL, NAS100 and US30 M 60–70 months, XRPUSD W 214 weeks. The longest scheduled closure for FXCM instruments is 4 trading days (US markets in September 2001; Hong Kong Lunar New Year 3–4). So 10 trading days sits 2.5 times above scheduled closures and 52 times below the smallest era hole seen, and 6 months sits 1.5 times above the largest SDK skip and 10 times below the smallest monthly era hole. On W and M, "more than 1 missing week or month" for `suspect` leaves no suspect band below a hole threshold of 2, so W uses exactly 1.
- The "Trading hole" entry in the bugfix.md glossary is updated to these numbers and names the suspect class. No requirement clause changes.
- `hasMissingTradingGap` and `missedWeekdayTradingMs` stay unchanged for the live-tail heal (3.5).

**D2. The server serves connected rows only.** `getBars` with a cursor reads `time <= ? ORDER BY time DESC LIMIT ?` and the historical serve rule counts every row. A pure exported helper `connectedRunDesc` returns the newest run that is connected internally and to the cursor, and a pure `historicalServePlan` decides `db`, `fill` or `answer` from the connected count. `loadBars` fills a gap with one `fetchRawResult` call at the gap cursor inside the existing serialized queue (64 queued, 18 s timeout, 1200 bars per request, at most 2 fill calls per request). Suspect ranges that FXCM confirms empty and holes that FXCM confirms empty are remembered in a bounded in-memory verdict cache. A fill that returns a full page leaves an open seam below its oldest row, which the cache also records, so a hole larger than one fill is filled over several fills instead of being joined across its unfilled remainder. Holes are answered with the optional fields `noData`, `gapBefore` and `gapFrom`. No schema change, and old-era rows stay in SQLite. Reason: the server is the only layer that can tell a closure from missing data.

**D3. The Mac engine cuts every page it merges or stores.** One helper pair, `connectedSuffix` and `connectedPrefix`, is applied in `history-reader.page`, `ranges.put`, `history-store.read`, `loadHistory` and `loadForwardHistory`. A per-series no-data marker (10-minute TTL, memory only) covers only the hole range, so a cursor inside the hole answers at once while a cursor at or before the older era's last bar is still served (Replay date jumps). Reason: this protects the chart against today's unfixed VPS (3.13). No file-prefix bump: the on-read cut drops the disconnected part of old snapshots and keeps the connected part, while a bump would discard every intraday and D/W/M slot and cold-load every chart.

**D4. The Vela cache and the chart keep one era per series.** The engine cut cannot stop Vela from joining bars it already holds: `BarStore.merge` merges any pages, `CachingDataFeed.loadRange` serves them from cache, the patched backfill and `replayLoadMore` step their cursor days back after an empty chunk, and `mergeHistoryIntoReplay` appends newer bars to the Replay queue. A build-time patch consults an optional hook `globalThis.__ncSeriesGap(key, prevTime, nextTime)`, which `fxcm-provider.js` registers for `fxcm|…` keys only. Without the hook (every other provider) the patched code behaves exactly like the vendored code (3.8). Reason: one guard at the joins covers every path that reaches the renderer.

**D5. Replay failures stay scoped to the request.** Forward history is exhausted only at the live edge or on a provider no-data answer; empty or failed chunks retry three times with backoff and then pause with a Retry notice. Results of `to > 0` or from-anchored requests never change the provider phase. A lower-timeframe switch needs bars that connect to the cut. Bar ends and the Replay anchor use the FXCM period end and never move on a timeframe switch. Exit reloads the live tail whenever the tape does not reach the live edge. Reason: these are the four mechanisms behind 1.7–1.9 and the drift in 2.11.

**D6. Watchlist columns sized to content.** Header and rows share one column template and one inset. The price and Chg% columns take their width from the widest visible value in `ch` (tabular-nums), and the ticker and broker tag sit in a one-line wrapping box with overflow hidden, so the tag wraps out of sight whenever it does not fit at full width beside the full ticker. Reason: fixed 70 px and 56 px columns plus a non-shrinking tag leave the ticker 4 px at the 250 px minimum width.

**D7. Only the user changes Global Sync.** The old listener is removed before the new workspace is built, sync events carry a `source`, and the listener never writes `nc_w2_global_drawings_v1`. Layout drawings sync is decoupled from Global Sync and gets a per-layout user choice. A one-time repair restores installs that this defect turned off. The pill state comes from a pure function of the three sync states. Reason: 2.13–2.16 require that boot, restore, cloud hydration and API calls never touch the master switch.

**D8. Live candle check and a loopback diagnostic.** Property tests cover every live-bar path that can run without a network (FXCM pure helpers, cTrader bar subscription). A new engine route `GET /fxcm-diag` returns gap and live-price summaries for live verification without the probe reading `azure.key`. **Security decision for the user to approve:** the route is keyless like `/fxcm-status`, loopback only, rejects any request with an `Origin` header or a cross-site fetch, is rate-limited and bounded, and returns summaries only (section 9). The badge part of defect 1.6 is closed as a non-defect if the live check shows that the price badge equals the latest bid. Exploration test E6 (task 2.5) confirmed the other part of 1.6: the FXCM reconcile can drop a streamed bid from the forming candle's high or low (Hypothesized Root Cause 6), and section 10 fixes it.

### Limitations and trade-offs

- Until the VPS fix is deployed, an FXCM chart stops at the start of its newest era instead of jumping eras. XAUUSD·FXCM·15m, for example, stops where the recent window in the VPS database begins, and scrolling further left loads nothing older until the server can fill the hole.
- Engine markers last 10 minutes. After the VPS deploy, a chart that already hit a marker refetches after at most 10 minutes or after an engine restart.
- FXCM-native gaps of 2–9 trading days (1 week on W, 1–5 months on M) still show as adjacent candles, as today.
- A server suspect check costs one PriceHistoryAPI request per new range, for example a 3-day Christmas closure on an index CFD while scrolling left. Verdicts are cached in memory (2048 entries, 6-hour TTL) and lost on restart.
- A store hole larger than one fill costs `ceil(missing / 1200)` FXCM fills with full-size fills (more when `need − run.length` makes the fill smaller, 300 bars at the minimum), at most 2 per request, so it is filled over about `ceil(missing / 2400)` requests while the user scrolls. Until the last fill, answers stop at the open seam with `pending: true`. Example: a 15-weekday XAUUSD 15m hole (1,380 bars) takes 2 fills in one request.
- A `seam` verdict lost to a server restart, LRU eviction or the 6-hour TTL falls back to the gap class. An unfilled remainder of fewer than 2 trading days can then be joined to the older era again without a fill, which is the defect this rule closes. The window is small because a seam is normally filled on the next scroll within seconds, but it is not zero.
- If FXCM closes its crypto CFDs for a whole weekend day, every crypto weekend becomes a suspect range on the server. The first scroll across each weekend then costs one verification request.
- A Replay date jump into an old era replaces the live era in the Vela cache for that series. The Replay exit reloads the live tail with one request.
- M charts with an unrepaired FXCM monthly hole of 6 months or more (USOIL M 2016-02 → 2025-11 in a saved snapshot) show only the newer era until `calendar-history.mjs` repairs the months or the server fills them.
- `docs/tradingview-rea-report.md` is a behavioral reference only: history is separate from realtime `du` updates, and `series_completed` means no more data. It has no chart-workspace or Replay capture, so the Replay notices, the retry policy and the drawings-sync UX in this design are engineering assumptions to verify in the app.

## Glossary

- **Bug_Condition (C)**: a predicate on an input that triggers a defect. This design lists C1–C15; `isBugCondition` is their union.
- **Property (P)**: the expected result for every input where C holds (Correctness Properties 1–13).
- **Preservation**: for every input where C does not hold, the fixed code returns what the unfixed code returns (Properties 14–16).
- **F / F'**: the unfixed and the fixed function.
- **Era, trading hole, no-data marker, Global Sync, layout drawings sync, Cloud Sync, short ticker**: as defined in bugfix.md.
- **Gap class**: `connected`, `suspect` or `hole`, from `classifyBarGap` (D1).
- **Suspect gap**: 2–9 missing trading days, 1 missing week on W, 1–5 missing months on M. The server verifies it; the Mac never cuts at it.
- **Missing trading day**: a New York trading-day index `d` with `dayIndex(prev) < d < dayIndex(next)` that is a trading day for the symbol.
- **Cursor connection**: for a request with `to > 0`, the newest returned bar must connect to `to + 1` (the oldest bar the client already holds, or the requested time).
- **Connected run**: the newest rows, walking back until the first gap whose class reaches the cut level.
- **Cut level**: `suspect` for server historical reads; `hole` for server live reads, the Mac engine and the chart.
- **Verdict cache**: server LRU of `symbol|tf|prevTime|nextTime` → `closure` (suspect range FXCM confirmed empty), `nodata` (hole FXCM confirmed empty) or `seam` (open seam, not yet filled).
- **Open seam**: the range between the oldest row of a completed fill that returned a full page (as many rows as requested) and the next older stored row. FXCM may hold more bars in it, so the server treats it as a break whatever its gap class until a later fill covers it (section 3).
- **Response gap fields** (optional, ignored by older builds): `noData` (true when the answer holds no bars because of a hole), `gapBefore` (time of the oldest bar that connects to the newer history; `to + 1` when the cursor itself is inside the hole), `gapFrom` (time of the newest bar of the older era), `gapAfter` (forward requests: time where data resumes after a hole), `pending` (the server could not verify the range this time, or an open seam is still unfilled after 2 fills).
- **Engine marker**: per-series `{gapFrom, gapBefore, until}` held by `history-reader`, 10-minute TTL, never written to disk.
- **Series key**: Vela `BarStore` key `provider|ticker|timeframe[|session]`. FXCM keys look like `fxcm|XAUUSD|15`.
- **Series hooks**: `globalThis.__ncSeriesGap(key, prevTime, nextTime)`, `globalThis.__ncSeriesForwardEnd(key, afterTime)` and `globalThis.__ncSeriesBarEnd(key, time)`. `fxcm-provider.js` installs them for `fxcm|` keys and returns `undefined` for other keys.
- **Live edge**: `Date.now() - max(4 * tfMs, 240 s)`, the rule already used in the Replay patch, or the provider's newest live bar when the market is closed.
- **Period end**: start of the next FXCM bucket after a bar (`fxcmPeriodEnd`): UTC grid for 1m–1H, New York 17:00 grid for 2H and 4H, New York session calendar for D, W and M.
- **anchorEnd**: the Replay revealed-end time held by `tv-replay.js` (`st.anchorEnd`).
- **Sync event source**: `boot`, `restore`, `api` or `user` in the `noobchart:drawings-sync-changed` event detail.
- **Master key**: `nc_w2_global_drawings_v1`. **Repair marker**: new `nc_w2_global_sync_repair_v1`. **User record**: new `nc_w2_global_sync_user_v1`. **Layout choice**: new optional `drawingsSync: 'on' | 'off'` field in a tab entry of `noobchart_tabs_state_v1:<win>`.

## Bug Details

### Evidence

Facts from the brief, checked in this repo (branch `main`, v.1.1.1.67, Node v24.22.1). Corrections are marked.

| Fact | Location | Result |
|---|---|---|
| Test baseline | `node --test desktop/tests/*.test.mjs` | 227/227 pass (re-run for this design). Lint and typecheck baselines are taken from the brief and were not re-run. |
| Historical read has no continuity check | `azure-fxcm/candle-db.mjs:216-220` (readToStmt), `:354-379` (getBars) | Confirmed. |
| `to > 0` serve rule counts all rows | `candle-db.mjs:143` | Confirmed (brief: about 146). |
| `loadBars` | `azure-fxcm/server.mjs:149-245` | Confirmed (brief: about 160). Queue limits: 64 queued (`:131`), 18 s timeout (`:122`), 1200 bars per request (`:125`), at most 2 refresh pages (`:186`). |
| `respCache` | `server.mjs:382`, `:480-495` | 600 s TTL for cursors older than a day, else 10 s; only responses with bars are cached. |
| fetchRaw outcome | `server.mjs:89-106`, `:108-141` | Additional finding: a timeout, a full queue and a non-ready ingestor all resolve `[]`, indistinguishable from "FXCM has nothing". The design adds a completion flag. |
| Ingestor request | `azure-fxcm/fxcm_ingestor.cpp:523-545` | `createRequest(sym, frame, 0.0, dtTo, maxBars)` returns the newest `maxBars` bars at or before the cursor, so a fill at the gap cursor returns FXCM's bars for the hole when they exist. |
| `BarStore.merge` | `node_modules/@luxalgo/vela/dist/chunk-P5CV6FJE.js:714-722` | Confirmed: dedups by time, no continuity check. |
| Cache hit for historical ranges | `chunk-P5CV6FJE.js:1103-1118` | Confirmed: returns `older` when `older.length >= range.limit`. |
| Cache key | `chunk-P5CV6FJE.js:679-683`, `:791`, `:1027-1030` | `seriesKey` = `provider|ticker|tf[|session]`, `symbolOf` splits on `|` and takes index 1, the provider name is lowercased. FXCM registers as `fxcm` (`desktop/macos/fxcm-provider.js:1949`), so keys are `fxcm|XAUUSD|15`. `tv-replay.js:648-673` builds the same key. |
| Patches of this chunk | `build.mjs:1413` (onLoad), `:2115-2146` (match guard) | Confirmed. Scroll-physics lock at `build.mjs:5-8`. Forward-anchored ranges bypass the cache (`:1805-1806`). |
| `replayLoadForward` | `build.mjs:1878` | Confirmed: `replayForwardExhausted = true` on any empty chunk. Also, the step patch (`:1882`, `:1890`) stops loading once the flag is set and ends Replay as "finished" when a forward load adds 0 bars. |
| Replay exit | `desktop/macos/tv-replay.js:720-818` | Correction: user exits go through the atomic exit in `tv-replay.js`, which reloads the live tail only when `replayForwardExhausted === false` (`:752-754`). Otherwise it restores the old tape and starts live ticks on it. This is the likely mechanism of the 1.8 exit effect. The Vela `endReplay` patch (`build.mjs:1894`, `:1898`) has the same condition and heals from the tape's last bar. |
| Provider phase from one request | `fxcm-provider.js:1426`, `:1556`, `:1576` | Confirmed. Effects: statusline "Feed offline" (`:677`), bar fallback stops (`:1779`), poll delay 3.5 s (`:1938`), until the next ready tick poll (`:1888-1897`). |
| Phases that reach the provider | `desktop/fxcm-feed.mjs:128`, `:142`, `:419` | Correction: HTTPS timeouts and HTTP 429 surface as `offline` (a non-OK response maps to `offline` unless it is 403), so `rate-limited` never reaches the provider; `timeout` comes only from `loadForwardHistory`. The scoped rule therefore ignores every phase of a `to > 0` or from-anchored result, `offline` included. |
| `noDataMemo` | `fxcm-provider.js:128`, `:1403-1407`, `:1464-1467` | Confirmed: only to-anchored `to > 0` empty results are memoized. |
| `canChangeReplayResolution` | `build.mjs:1878` | Confirmed: `rangeLoader(testMarket, {to: revealedEnd - 1, limit: 38})`, `minRequired` 30/15/6, no distance check. |
| Replay anchor | `tv-replay.js:71-137`, `:354-364`, `:366-422`, `:428-454`, `:494-563`, `:566-586` | Confirmed. Additional finding: a timeframe switch recomputes `anchorEnd` from the current last bar whenever the cut is not partial (`:398-401`), and every bar end is `time + tfMs` with M = 30 days (`:20`; Vela `timeframeToMs`, `chunk-HOHWIPZ6.js:6528-6553`). |
| Watchlist grid | `src/components/WatchlistPanel.tsx:268` (header), `:407` (rows) | Confirmed `grid-cols-[minmax(0,1fr)_70px_56px]`. Flag button `:414-433`, `SymbolLogoBadge` `:436`, ticker `truncate` `:437`, tag `shrink-0` `:438-440`. The header inset (`px-2.5`, 10 px) differs from the row inset (section `px-1` + row border + row `px-2`, 13 px). |
| Sidebar widths | `market-chart.js:658-666` | Default 304 px, minimum 250 px, maximum 420 px. |
| Container queries | `node_modules/tailwindcss` 4.3.5, `src/styles/shadcn.css:1-5` | Built into the v4 utilities that the stylesheet imports; arbitrary `@min-[…]/name:` variants need no theme tokens. |
| symbol-icons selector | `desktop/macos/symbol-icons.js:912-918` | Confirmed `button[data-flag] + span`. Correction: `desktop/tests/symbol-icons.test.mjs` does not cover this selector (it tests SVG data URIs, avatars and Symbol Search rows). The fix adds a test. |
| Listener order | `market-chart.js:1228` (`new VelaWorkspace`), `:1265-1274` | Confirmed: the old listener is removed after construction, and the listener calls `setGlobalSyncEnabled(false)` (`:1270`). |
| Forced layout sync | `market-chart.js:1222-1223`, `:1261-1264`, `:1421-1423`, `:1670-1676` | Confirmed. |
| Vela sync call sites | `node_modules/@luxalgo/vela/dist/chunk-4RHDE7YW.js:10935` (`sync.set`), `:10978` (constructor), `:11085` and `:13141` (layout dropdown, identical text), `:11192-11193` (toolbar), `:11601` (`applyState`), `:10968` (async storage restore) | Confirmed. |
| Patched `applySyncSetting` | `build.mjs:1243-1244` | Dispatches `noobchart:drawings-sync-changed` with `{active, align}`. |
| Master key storage | `chart/global-sync.js:34-52`, `:147-160`, `:346-351` | Raw `window.localStorage`; `setGlobalSyncEnabled(…, local = true)` writes it on desktop; other windows mirror it through the `storage` event. `sync-guard.js` reads it raw (`:26-31`, `:245-268`) and its `Storage.prototype` interception only rewrites drawings and workspace keys (`:56-67`, `:538-606`). |
| Cloud keys | `workspace-cloud.mjs:1-13` | `noobchart_drawings_sync_off_v1` is a cloud key and `nc_w2_global_drawings_v1` is not. Additional finding: cloud values live under `nc-account:<uid>:<key>` (`:224-232`, `:585-601`), while every reader and writer of `noobchart_drawings_sync_off_v1` uses the raw key (`market-chart.js:1223`, `:1262`, `:1271`; `chart/global-sync.js:42`). Cloud hydration therefore cannot flip layout sync through this key. |
| Drawings scoping | `desktop/macos/sync-guard.js:278-291` | With Global Sync on and layout sync off, the primary cell keeps the global symbol scope and other cells get `tabScope::cellId::sym`. This branch exists today, so decoupling keeps scoping correct. |
| Pill | `src/components/TerminalQuickBar.tsx:137-141` | Label is `cloud ? (globalSyncOn ? 'Global Sync' : 'Sync off') : 'Sync'`. Cloud states come from `workspace-cloud.mjs:41-47`. |
| Replay notices | `chart/replay-bar.js:444-460`; `desktop/macos/chart-runtime.js:1084-1110`, `:1141-1143` | Confirmed. The chart-runtime Retry button calls `setMarket({force: true})`, which would end Replay, so the stall notice needs its own action. |
| TypeScript and JS imports | `tsconfig.json`; `WatchlistPanel.tsx:45-46` | `allowJs: true`, `checkJs: false`, include `src/**/*.ts(x)`. TSX already imports plain JS from `chart/`. `process.features.typescript` is `strip` on this Node. |
| FXCM outside the fast caches | `chart/providers.js:574-581` | The `b3:` WebView cache and the engine `/bars` disk cache do not wrap FXCM. |

Saved snapshots in `~/Library/Application Support/NoobChart/FXCM` (metadata of 180 files read; `azure.key` not touched):

- The three files cited in bugfix.md have rotated and no longer hold holes: `history-v33-back-7.json` is now XAUUSD|60|back 2009-02-24..2009-04-28, `back-19` XAUUSD|15|back 2024-09-09..2024-10-15, `back-21` USOIL|15|back 2026-09-04..2026-10-12.
- The live slot `history-v33-back-11.json` (XAUUSD|120|back) holds 2009-02-24..2026-03-18 with a hole from 2009-09-09 (close 991.2) to 2026-03-16 (open 5004.68).
- Files with prefixes the current build no longer reads (v32, v34, v35) show the gaps used in D1: USOIL|M 2016-02-29 → 2025-11-02, XRPUSD|W 2021-02-27 → 2025-04-05, XAUUSD|D|back 2009-09-08 → 2009-09-20, NAS100 and SPX500 M 2016-03 → 2016-06, US30 M 2016-03 → 2016-08.

Exploration tests therefore use synthetic fixtures modeled on these eras.

### Bug Conditions

```text
C1  serverHistRead(rowsDesc, to, tf, sym): to > 0 and the first gap from the cursor through
    rowsDesc (cursor connection included) is suspect or hole and has no verdict         -> 1.1
C2  serverServeMode(to > 0, rows): len(rows) >= min(need, 250) > len(connectedRun(rows))  -> 1.2
C3  engineStore(rows, end) or engineRead(snapshot): rows hold a hole, or the newest row
    does not connect to end + 1, and the rows reach ranges.put, store.save or the chart -> 1.3
C4  chartJoin(loaded, page): classifyBarGap(newest(page), oldest(loaded)) = hole on an
    FXCM key, in loadHistory, BarStore.merge, backfill or loadMore, or
    mergeHistoryIntoReplay                                                               -> 1.4
C5  gapCheck(prev, next, tf, sym): missing trading units reach the hole threshold and the
    only rule applied is hasMissingTradingGap (false on D/W/M, equity, no holidays)     -> 1.5
C6  liveUpdate(bar, ticks): after the ticks, close != last streamed price, or the open
    moved without an official bar, or high/low do not cover the ticks, or volume fell  -> 1.6
    Reconcile part, confirmed by E6: reconcileLiveBar adopts the official open while
    cur.high = cur.open (or cur.low = cur.open) and a bid equal to that extreme was
    streamed in the bucket, so high/low no longer cover the ticks. The badge part
    (badge 3607.05 vs. the latest bid) stays suspected                                 -> 1.6
C7  replayForward(chunk): the chunk is empty or failed once, it does not reach the live
    edge and the provider gave no no-data answer, and forward loading is marked done    -> 1.7
C8  replayRequest(req, res): (req.to > 0 or req.anchor = 'from') and res.phase != 'ready'
    changes the provider phase; or loadForwardHistory meets a hole after `from`         -> 1.8
C9  replayTfSwitch(nextTf < curTf, past): len(past) >= minRequired but the newest bar of
    past does not connect to revealedEnd, or its connected run is shorter               -> 1.9
C10 replayRoundTrip(switches, anchorEnd): anchorEnd changes without a step, or a bar end
    is time + tfMs where that differs from fxcmPeriodEnd (M, multi-day custom TFs)      -> 1.16, 2.11
C11 watchlistRow(width, ticker, tag): visible tag width > 0 and visible ticker width is
    below the ticker's text width                                                        -> 1.10
C12 drawingsSyncEvent(source in {boot, restore, api}): the listener writes the master key -> 1.11
C13 syncAll after C12: layout sync is forced on while the master key stays '0' against the
    user's last choice                                                                   -> 1.12
C14 pill(globalSync = false and (layoutSync or cloud signed in)): label = 'Sync off'    -> 1.13
C15 boot(master = '0', no repair marker, no user record): Global Sync stays off          -> 1.14
```

### Examples

- XAUUSD·FXCM·15m: the VPS holds 2024-08-27..2024-10-02 (about 2,508–2,647) and a recent window from 2026-10 (about 4,100). Scrolling left sends `to` = the recent window's first bar − 1. The server returns the newest rows at or before it, which end on 2024-10-02, and the chart draws a 2,647 candle next to a 4,100 candle. Expected: rows that connect to the cursor (filled from FXCM), or `noData` with `gapBefore` = the recent window's first bar.
- USOIL·FXCM·15m: the same pattern, about 40 (2020/2021) next to about 82 (Aug 2026).
- `history-v33-back-11.json` (XAUUSD|120|back): served after a restart with a 2009 → 2026 hole. Expected on read: only 2026-03-16..2026-03-18.
- Replay on 4H, switch to 15m when the only 15m bars before the cut are two years old: 38 old bars pass the 30-bar check, and the chart shows one candle or keeps loading. Expected: the "lower timeframe data not available" notice, with timeframe and cut unchanged.
- One forward chunk returns empty during Replay: `replayForwardExhausted` becomes true, and autoplay stops when the 900–1,200 queued bars run out. Expected: retries after about 0.6 s, 1.5 s and 4 s, then a pause with a Retry notice.
- Tab 4 (layout drawings sync off) is restored at boot: the old listener writes `nc_w2_global_drawings_v1 = '0'` for the whole Mac. Expected: the key does not change.
- Edge cases that must stay connected on the Mac: Good Friday + Easter Monday on an index CFD (2 missing trading days, suspect on the server), a 3-day Christmas closure, a Hong Kong Lunar New Year closure of 3–4 weekdays, a BTCUSD weekend closure (up to 2 calendar days), an equity CFD overnight.

### Formal Specification

```
FUNCTION isBugCondition(X)
  INPUT: X, tagged by X.kind
  OUTPUT: boolean
  CASE X.kind OF
    'serverHistRead':  RETURN X.to > 0 AND firstGap(X.rowsDesc, X.to, cut = suspect) ≠ null
                              AND verdict(firstGap(X.rowsDesc, X.to, cut = suspect)) = none     // C1
    'serverServeMode': RETURN X.to > 0 AND len(X.rows) ≥ min(X.need, 250)
                              AND len(connectedRun(X.rows, X.to)) < min(X.need, 250)            // C2
    'engineStore', 'engineRead':
                       RETURN hasHole(X.rows) OR (X.end > 0 AND
                              classifyBarGap(last(X.rows).time, X.end + 1) = hole)              // C3
    'chartJoin':       RETURN isFxcmKey(X.key)
                              AND classifyBarGap(last(X.page).time, first(X.loaded).time) = hole // C4
    'gapCheck':        RETURN missingTradingUnits(X) ≥ holeThreshold(X.tf)
                              AND hasMissingTradingGap(X.prev, X.next, X.tf, X.symbol) = false  // C5
    'liveUpdate':      RETURN NOT liveInvariant(X)                                              // C6
    'replayForward':   RETURN X.fresh = [] AND NOT reachesLiveEdge(X)
                              AND X.providerEnd = undefined AND exhaustedAfter(X)               // C7
    'replayRequest':   RETURN (X.req.to > 0 OR X.req.anchor = 'from') AND X.res.phase ≠ 'ready' // C8
    'replayTfSwitch':  RETURN X.nextMs < X.curMs AND len(X.past) ≥ X.minRequired
                              AND (NOT connectsToCut(last(X.past), X.revealedEnd)
                                   OR len(connectedRunBack(X.past)) < X.minRequired)            // C9
    'replayRoundTrip': RETURN anchorAfter(X.switches) ≠ X.anchorEnd
                              OR EXISTS bar IN X.tape: barEnd(bar) ≠ fxcmPeriodEnd(bar)         // C10
    'watchlistRow':    RETURN tagShown(X) > 0 AND tickerShown(X) < tickerText(X)                // C11
    'syncEvent':       RETURN X.source ∈ {boot, restore, api} AND writesMaster(X)               // C12, C13
    'syncPill':        RETURN NOT X.globalSync AND (X.layoutSync OR cloudSignedIn(X.cloud))
                              AND label(X) = 'Sync off'                                         // C14
    'boot':            RETURN X.master = '0' AND X.marker = null AND X.userRecord = null        // C15
  END CASE
END FUNCTION
```

```
FUNCTION expectedBehavior(X, result)
  CASE X.kind OF
    'serverHistRead', 'serverServeMode':
      RETURN connected(result.bars, cut = suspect, verdicts) AND connects(last(result.bars), X.to + 1)
             AND (filledFromFxcm(result) OR closureVerified(result)
                  OR (result.noData = (len(result.bars) = 0) AND result.gapBefore = oldestConnected(result, X.to)))
             AND NOT EXISTS b IN result.bars: b.time ≤ result.gapFrom
    'engineStore', 'engineRead':
      RETURN connected(stored, cut = hole)
             AND (connects(last(stored), end + 1) OR storedEnd = last(stored).time)
             AND marker(series) covers (gapFrom, gapBefore) for at most 10 minutes
    'chartJoin':       RETURN loadedAfter = X.loaded AND viewport unchanged AND cacheEras(X.key) = 1
    'gapCheck':        RETURN classifyBarGap(X.prev, X.next, X.tf, X.symbol) = hole
    'liveUpdate':      RETURN liveInvariant(result)
    'replayForward':   RETURN exhausted = false AND retries ≤ 3 at about 0.6 s, 1.5 s, 4 s
                              AND (bars appended OR (paused AND 'replay:forward-stalled' emitted once))
    'replayRequest':   RETURN providerPhase, statusline and poll delay unchanged
    'replayTfSwitch':  RETURN switch refused AND 'replay:tf-unavailable' emitted AND timeframe, cut unchanged
    'replayRoundTrip': RETURN anchorAfter = X.anchorEnd AND revealedBars(startTf) unchanged
    'watchlistRow':    RETURN tickerShown(X) = tickerText(X) OR tagShown(X) = 0
    'syncEvent':       RETURN master key unchanged
    'syncPill':        RETURN label(X) ∈ {'Layout Sync', 'Cloud Sync'}
    'boot':            RETURN master = '1' AND repair marker written once
  END CASE
END FUNCTION
```

## Expected Behavior

### Expected behavior per condition

- **C1, C2 (2.1, 2.2):** the server counts only the connected run. When it is short and a gap blocks it, the server asks FXCM for the range at the gap cursor, stores what FXCM returns and re-reads. A suspect range FXCM confirms empty becomes a cached closure and the run continues through it. A hole FXCM confirms empty is answered with the connected run plus `noData`, `gapBefore` and `gapFrom`. An unverifiable range (timeout, full queue, ingestor not ready) is answered with the connected run plus `pending: true`. No row at or before `gapFrom` is served for a cursor inside the hole.
- **C3 (2.3, 2.4):** the engine stores and returns only rows that connect; a page that does not connect to its cursor sets a marker for the hole range; snapshots written by v.1.1.1.67 and earlier are cut on read.
- **C4 (2.5):** pages are joined only when they connect; on a hole the chart stops requesting older pages for that series while the marker holds, and the loaded bars, viewport and price scale stay as they are.
- **C5 (2.6):** every history merge uses `classifyBarGap`.
- **C6 (2.7):** live bars keep the forming candle's open (until the official FXCM open replaces it), widen high and low, never lower volume and close at the latest streamed price; the badge equals the latest bid on FXCM.
- **C7 (2.8):** forward loading retries and pauses with a Retry notice; it is exhausted only at the live edge or on a no-data answer.
- **C8 (2.9):** request results never change the provider phase; `loadForwardHistory` returns `{phase: 'ready', bars: prefix, noData, gapAfter}` at a hole; exit reloads the live tail in one step.
- **C9 (2.10):** the switch is refused with `replay:tf-unavailable`, and the timeframe and cut stay.
- **C10 (2.11):** `anchorEnd` is set only by a start or a step and computed with the FXCM period end.
- **C11 (2.12):** the full short ticker is shown before the tag shrinks or hides.
- **C12, C13 (2.13, 2.14):** only an explicit Global Sync toggle writes the master key.
- **C14 (2.15):** the pill label is `Global Sync`, `Layout Sync`, `Cloud Sync` or `Sync off` from the combined state.
- **C15 (2.16):** the first fixed boot sets the master key to `'1'` once and writes the repair marker.

### Preservation Requirements

**Unchanged behaviors:**

- Connected FXCM history, including official OHLCV and FXCM's own price gaps (BTCUSD weekend gap 45963.6 → 46356.3), is served, merged, cached and displayed as today (3.1).
- Weekends, the New York 17:00 break, exchange holidays and equity CFD off-session periods show adjacent candles with no cut, no marker and no extra request on the Mac (3.2). On the server, a multi-day holiday costs at most one verification request per range.
- The `bars` table schema and every stored row stay; FXCM fills only add rows (3.3).
- Live reads (`to = 0`) keep the `db`, `swr` and `sync` modes and the background refresh rules; for connected live windows every input to `liveServeMode` is unchanged (3.4).
- The fxcm-candle-sync-lag guarantees stay: monotonic live candles, the 2H/4H New York grid, provisional-bar handling, SSE ticks with `: ping` and HTTPS fallback (3.5).
- Responses keep `{phase, count, bars}`; gap fields are optional additions (3.6).
- Replay start, step, autoplay and exit on one timeframe with connected history, and switches to a timeframe that connects to the cut, behave as today; live patches, confirmations and heals leave the replay series untouched (3.7).
- Non-FXCM providers keep today's loading, paging, updates and Replay: the series hooks return `undefined` for their keys and the patched Vela code then equals the vendored code (3.8).
- Watchlist selection by click, Enter and Space, flag cycling, the hover remove button, the context menu, sorting, the active highlight, and the price, Chg% and color values stay (3.9).
- Explicit toggles of Global Sync and layout drawings sync apply, save and propagate; `nc_w2_global_drawings_v1`, `nc_w2_drawing_tombstones_v1` and `w2-drawing-upload-at` keep their names and value formats (3.10).
- 60 FPS interaction and the untouched `chart/scroll-physics.js` (3.11); credential handling and the test harnesses (3.12); deployment limits (3.13); the check baselines (3.14).

**Scope:** every input where `isBugCondition` is false is unaffected. This includes:

- FXCM series whose adjacent bars are all `connected` (and, on the Mac, `suspect`);
- live reads without an internal hole;
- Replay requests that return `ready`, and live requests of any phase;
- lower-timeframe switches whose bars connect to the cut;
- watchlist widths and tickers where the ticker already fits;
- sync events with source `user`, and Global Sync toggles from the pill, the quick switch or another window;
- every non-FXCM provider.

## Hypothesized Root Cause

1. **Old-era rows served for a cursor inside a hole (1.1).** `readToStmt` (`candle-db.mjs:216-220`) returns the newest rows at or before the cursor, and `getBars` (`:354-379`) serves them without checking the time between the newest row and the cursor or between rows.
2. **Holed rows count as enough (1.2).** `liveServeMode` returns `db` for `to > 0` when `cachedCount >= min(need, 250)` (`:143`), and `loadBars` passes `cached.length` (`server.mjs:164-174`). With `db`, `refreshRemote` never runs, so FXCM is never asked.
3. **The engine stores what it receives (1.3).** `history-reader.page` puts historical rows into `ranges` with `end = to` (`history-reader.mjs:63`) and saves `|back` snapshots of 300 rows or more (`:82`). `ranges.put` claims coverage of `[rows[0].time, end]` (`ranges.mjs:10-24`). `history-store.read` validates order and OHLC only (`history-store.mjs:16-33`), and `ensureLoaded` replays snapshots into `ranges` on first use (`history-reader.mjs:13-24`).
4. **Pages are joined without a gap check (1.4).** `loadHistory` joins `rows.concat(bars)` (`fxcm-feed.mjs:542`). `BarStore.merge` dedups by time (`chunk-P5CV6FJE.js:714-722`) and `loadRange` then serves the joined cache (`:1110-1118`). After an empty chunk, the patched backfill steps its cursor back by `max(600 bars, 48 h × attempts)` (`build.mjs:1858`) and `replayLoadMore` by 5, 21 and 60 days (`:1878`), which can land past a short hole. `mergeHistoryIntoReplay` appends newer bars to the queue (`chunk-P5CV6FJE.js:27044-27057`).
5. **No history gap rule (1.5).** The only rule, `hasMissingTradingGap` (`canonical-bars.mjs:400-410`), returns false on D, W, M and equity CFDs, knows no holidays, and is used only for live-tail heals.
6. **Live candles: the badge next to the era jump, and streamed bids dropped on reconcile (1.6).**
   - Badge part, still suspected: most likely a display effect. The statusline shows the hovered bar on the far side of the era jump, while live bars already close at the bid (`fxcm-provider.js:28-55`). E6 found close equal to the last bid in every case; the live check (task 21.4) must confirm the badge.
   - Reconcile part, confirmed by E6 (task 2.5): when `reconcileLiveBar` (`fxcm-provider.js:45-55`) moves the forming open to the official FXCM open and `cur.high === cur.open`, it replaces `cur.high` with `cur.close` (`:49`), and `cur.low` the same way (`:50`). The rule assumes that only the provisional open set that extreme. A bid equal to it can stream after the server read the bar, during the reconcile round trip, and then neither the official bar nor the close holds it. The comment in `reconcile()` (`:1138`, "Keep bids received during the round trip") shows this case was meant to be handled.
   - Pure counterexample: previous close 2600.01, bids 2600.00, 2600.01 and 2600.00, and an official bar that saw only 2600.00. `reconcileLiveBar` returns high 2600.00, below the streamed bid 2600.01.
   - Provider counterexample (harness, fast-check seed 1639114488, shrunk): XAUUSD 1m. The last bid in B0 (2026-01-13 01:00Z) is 2599.98, so the rollover opens B1 at 2599.98 on bid 2599.97. The reconcile request returns an official B1 bar that saw only that first bid (OHLC all 2599.97, volume 1), and bids 2599.98 and 2599.97 arrive while the request is in flight. `reconcile()` emits open, high, low and close 2599.97 with volume 1, so high 2599.97 is below the streamed bid 2599.98.
   - 210 of 50,000 random pure cases (0.42%) fail, all by this mechanism, on high and low alike. No case broke the open, close or volume rules.
7. **One empty chunk ends forward loading (1.7).** `replayLoadForward` sets `replayForwardExhausted = true` when `fresh.length === 0` (`build.mjs:1878`); the step patch (`:1882`, `:1890`) stops loading once it is set and ends Replay as finished when the queue drains.
8. **Request results set the provider phase (1.8).** `fetchBarSlice` and `fetchCustomBars` assign `phase = res.phase` for any non-ready result (`fxcm-provider.js:1426`, `:1556`, `:1576`). `loadForwardHistory` (`fxcm-feed.mjs:367-420`) has no gap check and strides over a hole like a closure. E8b found two outcomes: on XAUUSD 1m it walks back through the dense new era until its 10-attempt limit (`fxcm-feed.mjs:384`) and returns `{phase: 'timeout', bars: []}`, before the 17.5 s deadline; on XAUUSD 15m it returns `phase: 'ready'` with 1,200 new-era bars that start 747 days after `from`, on the far side of the hole. The `connectedPrefix` cut in section 8 covers both. The atomic exit restores the old tape and starts live ticks on it when forward loading was marked exhausted (`tv-replay.js:752-754`, `:780-787`).
9. **The switch check counts bars, not distance (1.9).** `canChangeReplayResolution` checks only `validPast.length >= minRequired` (`build.mjs:1878`).
10. **Anchor recomputed and bar ends approximated (1.16, 2.11).** `tv-replay.js:398-401` recomputes `anchorEnd` on every non-partial switch: after 1W → 4H the anchor moves from Saturday 17:00 New York (the week end) to Friday 17:00 New York (the last 4H bar end), and switching back shows a partial weekly bar. Bar ends use `time + tfMs` (`:20`, `:363`, `:400`, `:506`, `:574`) with M = 30 days, so a January cut reveals D bars only through January 30 and a February cut reveals March 1–2.
11. **Fixed numeric columns (1.10).** 70 px + 56 px + 8 px of gaps leave `W − 160` px for the symbol cell at panel width `W` (rows lose 26 px to insets). Flag, logo and their gaps take 52 px and the `shrink-0` FXCM tag about 34 px, so the ticker gets `W − 246` px: 58 px at the 304 px default and 4 px at the 250 px minimum. XAUUSD needs about 48 px, so it clips below about 294 px. The layout model in E11 also counts the 2 px panel border and measures the FXCM tag at 34.7 px and XAUUSD at 51.5 px: the ticker gets 1.3 px at 250 px, 23.3 px at 272 px ("X…", "U…") and fits at 304 px (XAUUSD·FXCM in full from about 301 px). No real sidebar width has been measured yet; the live check (task 21.8) settles it.
12. **Listener order and coupling (1.11, 1.12).** The new workspace is built (`market-chart.js:1228`) before the previous listener is removed (`:1265`). The constructor and `applyState` emit the event (`chunk-4RHDE7YW.js:10978`, `:11601`, through `build.mjs:1244`), and the listener turns Global Sync off on any inactive event (`:1270`). Nothing turns it back on: `:1261-1264` only forces layout sync.
13. **The pill reads one input (1.13).** `TerminalQuickBar.tsx:137` uses only `globalSyncOn` and `cloud`.
14. **No provenance for `'0'` (1.14).** `defaultGlobalSyncForBoot` returns `getItem(MASTER_KEY) !== '0'` (`global-sync.js:44`), and no key records who wrote the value.

## Correctness Properties

The tests for these properties use fast-check 4 with `numRuns: 200`. Series generators build bars on the FXCM grid for FX, metal, commodity, index CFD, equity CFD and crypto CFD symbols, with weekends, the 17:00 break, Jan 1 and Dec 25, random extra closures of 1–4 weekdays (Easter, Christmas, Lunar New Year shapes), optional suspect gaps and optional holes of 10 to 6,000 trading days (W: 2 to 300 weeks, M: 6 to 150 months).

### Property 1: Bug Condition - Session-aware gap classification

_For any_ two bar times `prev < next`, any FXCM timeframe (1m to 4H, custom intraday, D, W, M) and any symbol class, `classifyBarGap(prev, next, tf, symbol)` SHALL return the class that the D1 table gives for `missingTradingUnits(prev, next, tf, symbol)`, where weekends, the New York 17:00 break, Jan 1 and Dec 25 never count, equity CFDs count weekdays only, crypto CFDs count every calendar day, and W and M count missing weeks and months. The class SHALL never decrease when `next` moves later, a scheduled closure of up to 4 trading days SHALL never be `hole`, and `window.__ncFxcmPure.classifyBarGap` SHALL return the same class as `canonical-bars.mjs` for every input.

**Validates: Requirements 2.6, 3.2**

### Property 2: Bug Condition - Server serves connected history, fills gaps and marks holes

_For any_ stored series made of eras, suspect gaps and holes, any cursor `to > 0` and depth, and a mocked FXCM that has or lacks bars in each gap, the server read (`getConnectedBars` + `historicalServePlan` + the fill step with `fetchRawResult`) SHALL serve only rows that are connected at the suspect cut level (verdicts applied) and whose newest row connects to `to + 1`; SHALL call FXCM at most twice per request, at the gap cursor or the open-seam cursor (oldest filled row − 1), only when the connected run is shorter than `min(need, 250)` or an open seam stops it; SHALL never join rows across an open seam (a `seam` verdict, or a completed full-page fill whose oldest row is newer than the next older stored row) whatever the seam's gap class; SHALL serve FXCM's bars when FXCM has them; SHALL record a `closure` verdict and continue the run when a suspect range comes back empty; SHALL return `noData = (bars.length === 0)`, `gapBefore` = the oldest connected bar time (or `to + 1`) and `gapFrom` = the older era's newest time when a hole comes back empty; SHALL return `pending: true` and no verdict when the FXCM call did not complete; and SHALL never serve a row at or before `gapFrom`. For any store and FXCM series, including holes larger than one fill (more than 1200 missing bars), repeated historical requests that each page from the oldest bar of the previous answer (`to` = that bar − 1) SHALL eventually serve every FXCM bar in the former hole, with no silent partial fill: each answer SHALL be connected through the part of the hole it covers, marked with gap fields (`noData`, `gapBefore`, `gapFrom`) for a range FXCM lacks, or `pending: true` with the connected run up to a seam that is still open; and, when every fill completes, the number of requests SHALL be at most `ceil(missing / (2 × fillSize)) + 1`, where `fillSize` is the smallest fill size used (`min(1200, max(300, need − run.length))`). The `bars` table SHALL keep every row it held, and the response SHALL keep `phase`, `count` and `bars` with the same meaning.

**Validates: Requirements 2.1, 2.2, 3.3, 3.6**

### Property 3: Bug Condition - Mac engine cuts every page and snapshot it merges or stores

_For any_ page or snapshot rows with eras, any cursor or end, and a mocked remote that behaves like today's unfixed VPS or like the fixed VPS: `connectedSuffix(rows, {end})` SHALL return a suffix of the input that has no internal hole and either connects to `end + 1` or reports `end` lowered to its last bar; `connectedPrefix(rows, {from})` SHALL return a prefix that starts at the first bar at or after `from`, connects to `from` and stops before the first hole; after any sequence of `ranges.put` calls, every `ranges.read` and `ranges.readForward` result SHALL be connected and made only of stored rows; `history-store.read` SHALL return a connected suffix of the file's rows; `history-reader.page` SHALL answer a cursor in `(gapFrom, gapBefore)` with `noData` and no remote call while the marker lives, and SHALL still serve the older era for a cursor at or before `gapFrom`; `loadHistory` results SHALL be connected; and `loadForwardHistory` SHALL return `phase: 'ready'` with the connected prefix and `gapAfter` instead of `timeout` when the pages after `from` hold a hole.

**Validates: Requirements 2.3, 2.4**

### Property 4: Bug Condition - Chart joins and the Vela cache keep one era

_For any_ cached series and incoming page on an FXCM key with the gap hook installed, the patched `BarStore.merge` SHALL return one era that contains the newest incoming bar, with `coveredFrom` reset to that era's first bar when an older era was dropped; the patched backfill, `replayLoadMore` and `mergeHistoryIntoReplay` SHALL never call `setBarSeries` or push to the Replay queue with a series that has a hole, SHALL stop at the hole (history complete for that series) and SHALL keep `rawBars` and the viewport unchanged when they stop.

**Validates: Requirements 2.5**

### Property 5: Bug Condition - Live candle invariants on every broker with a pure live path

_For any_ previous bar, bucket and stream of prices inside one bucket, the FXCM path (`startLiveBar`, the per-tick update rule, `reconcileLiveBar` with official and provisional server bars) and the cTrader path (`createBarSubscription` with a fake tick hub) SHALL keep the forming open fixed except when an official FXCM open replaces it, SHALL keep `high` at least every price and `low` at most every price, SHALL never lower `volume`, and SHALL end with `close` equal to the last streamed price (the bid on FXCM).

**Validates: Requirements 2.7, 3.5**

### Property 6: Bug Condition - Replay forward loading retries and stops only on a definite end

_For any_ sequence of forward-chunk outcomes (bars, empty, error, partial, reaching the live edge) and provider answers from `__ncSeriesForwardEnd` (`live-edge`, `hole`, none), the patched `replayLoadForward` SHALL set `replayForwardExhausted` only when the newest appended bar reaches the live edge or the provider reports `live-edge` or `hole`; SHALL retry an empty or failed chunk at most 3 times after about 0.6 s, 1.5 s and 4 s, resetting the count after any success; SHALL call `replayPause` and emit `replay:forward-stalled` exactly once per stall after the last retry or on a `hole` answer; and SHALL end Replay as `finished` only at the live edge.

**Validates: Requirements 2.8**

### Property 7: Bug Condition - Replay request results never change the provider phase

_For any_ bars request with `to > 0` or `anchor: 'from'` (native or custom timeframe) and any result phase (`timeout`, `offline`, `invalid`, `unpaired`, missing), the provider phase, the statusline state, bar fallback and the next poll delay SHALL stay what they were before the request. Live requests (`to = 0`, anchor `to`) SHALL still set the phase for the provider-level phases `unpaired`, `offline`, `keychain-error`, `session-failed`, `launch-failed`, `connecting` and `loading`.

**Validates: Requirements 2.9**

### Property 8: Bug Condition - Lower-timeframe switch needs connected bars at the cut

_For any_ revealed end, current timeframe, lower timeframe and loader result, the patched `canChangeReplayResolution` SHALL return true exactly when the newest returned bar before the cut connects to the cut (FXCM hook, or the provider-agnostic bound of 7 days for intraday, 10 days for D, 35 days for W and 100 days for M when no hook answers) and the connected run back from it holds at least `minRequired` bars; when it returns false it SHALL emit `replay:tf-unavailable` and leave the timeframe, the cut and the queue unchanged.

**Validates: Requirements 2.10**

### Property 9: Bug Condition - Replay cut round trips have zero drift on the FXCM grid

_For any_ FXCM series built from 1m bars on the FXCM grid, any anchor on a bar end, and any sequence of timeframe switches without a step over 1W, D, 4H, 1H, 15m, 5m, 1m and custom 10, 45 and 180 minutes, `anchorEnd` SHALL stay unchanged; the revealed bars on each timeframe SHALL be exactly the bars whose `fxcmPeriodEnd` is at or before `anchorEnd`, plus a partial bar only when `anchorEnd` falls inside a bar; returning to the starting timeframe SHALL reveal the same bars as before; on timeframes up to D the last revealed bar SHALL lie in trading day `nyTradingDayIndex(anchorEnd − 1)` when that day has bars; and `fxcmPeriodEnd` SHALL equal the start of the next FXCM bucket (calendar months on M).

**Validates: Requirements 2.11**

### Property 10: Bug Condition - Watchlist rows show the full short ticker first

_For any_ panel width from 250 to 420 px, any short ticker and broker tag from the catalog and any visible price and Chg% strings, the layout model built from the class strings in `WatchlistPanel.tsx` SHALL give the ticker its full text width whenever the tag is visible (not wrapped); SHALL show the tag only when it fits at full width beside the full ticker on the first line; SHALL truncate the ticker and show no tag when the ticker alone does not fit; and SHALL place the header's Last and Chg% columns at the same x-positions as the row columns.

**Validates: Requirements 2.12**

### Property 11: Bug Condition - Only explicit user toggles change Global Sync

_For any_ sequence of boots, tab switches, layout restores, cloud-hydrated `applyState` calls, API `sync.set` calls, user toggles of layout drawings sync and user toggles of Global Sync in this or another window, the master key SHALL change only on a user Global Sync toggle (or its `storage` mirror in another window), and its final value SHALL equal the last user choice (or the initial or repaired value when there was none); a layout choice SHALL be recorded only for source `user`; and layout drawings sync SHALL be forced on only when the layout has no recorded `off` choice.

**Validates: Requirements 2.13, 2.14**

### Property 12: Bug Condition - Sync pill shows the combined state

_For any_ Global Sync value, layout drawings sync value and cloud state (`Local only`, `Connecting`, `Saving`, `Retry pending`, `Offline`, `Cloud synced`, or none on the web), `syncPillState` SHALL return the label, dot and tooltip of the table in section 15, SHALL never return `Sync off` while layout drawings sync is on or the account is signed in to Cloud Sync, and SHALL return today's label for the web build (no cloud state).

**Validates: Requirements 2.15**

### Property 13: Bug Condition - One-time lossless Global Sync repair

_For any_ initial storage (master key absent, `'0'` or `'1'`; repair marker absent or present; user record absent, `'0'` or `'1'`) and any later sequence of boots and user toggles, the repair SHALL set the master key to `'1'` at most once and only when the master key is `'0'` and both the marker and the user record are absent; SHALL write the marker on the first fixed boot; SHALL never change the master key after a user toggle; and SHALL leave the names and value formats of the master key, tombstones and upload-at keys unchanged.

**Validates: Requirements 2.16**

### Property 14: Preservation - Connected history is served, stored and drawn as before

_For any_ input where the bug condition does not hold (every adjacent gap `connected`, or `suspect` on the Mac side; any live read without an internal hole; any non-FXCM key), the fixed server read, `liveServeMode` decision, `history-reader.page`, `ranges`, `history-store.read`, `loadHistory`, `loadForwardHistory` and patched `BarStore.merge` SHALL produce the same result as the unfixed functions (verbatim reference copies kept in the test helpers), preserving official OHLCV, FXCM's own price gaps, closures shown as adjacent candles, the response format and the live serve modes.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.6, 3.8**

### Property 15: Preservation - Replay on connected history and live streaming are unchanged

_For any_ connected series and any Replay start, step, autoplay or exit on one timeframe, or switch to a timeframe whose bars connect to the cut, the fixed Replay code SHALL produce the same cut, queue, revealed bars and events as the unfixed code, SHALL leave the replay series untouched by live patches, confirmations and heals, and the fxcm-candle-sync-lag live-candle properties SHALL keep passing.

**Validates: Requirements 3.5, 3.7, 3.8**

### Property 16: Preservation - Watchlist interactions and explicit sync toggles are unchanged

_For any_ watchlist state and any explicit Global Sync or layout drawings sync toggle, the fixed code SHALL keep row selection by click, Enter and Space, flag cycling, the remove button, the context menu, sorting, the active highlight, the price and Chg% strings and colors, and the `button[data-flag] + span` logo selector; and SHALL apply, save and share explicit toggles across tabs and windows with the existing key names and value formats.

**Validates: Requirements 3.9, 3.10**

## Fix Implementation

### Architecture

```mermaid
flowchart LR
  FC[FXCM PriceHistoryAPI] --> ING[fxcm_ingestor.cpp]
  ING --> SRV[server.mjs loadBars<br/>historicalServePlan + fill]
  SRV --> DB[(candle-db SQLite<br/>connectedRunDesc<br/>verdict cache)]
  SRV -->|bars + noData/gapBefore/gapFrom| FEED[fxcm-feed.mjs<br/>loadHistory / loadForwardHistory]
  FEED --> HR[history-reader<br/>connectedSuffix + markers]
  HR --> RG[ranges.put era split]
  HR --> HS[history-store.read cut]
  FEED -->|127.0.0.1:45112 /fxcm| PROV[fxcm-provider.js<br/>scoped phase + series hooks]
  ENG[mac-engine.mjs /fxcm-diag] --> GS[gap-scan.mjs]
  GS --> FEED
  PROV -->|__ncSeriesGap / ForwardEnd / BarEnd| VELA[Vela patches<br/>BarStore one era, backfill guard,<br/>replay forward + TF check]
  VELA --> TVR[tv-replay.js anchorEnd + exit]
  TVR --> UI[chart-runtime / replay-bar notices]
  GSY[global-sync.js repair + user record] --> MC[market-chart.js listener + layout choice]
  MC --> PILL[TerminalQuickBar + sync-status.js]
  CR[canonical-bars.mjs classifyBarGap] -.-> SRV
  CR -.-> HR
  CR -.parity test.-> PROV
```

### 1. Shared gap rule (`desktop/fxcm/canonical-bars.mjs`)

New exports, all pure:

- `GAP_THRESHOLDS = { intraday: {suspect: 2, hole: 10}, D: {suspect: 2, hole: 10}, W: {suspect: 1, hole: 2}, M: {suspect: 1, hole: 6} }` (frozen).
- `missingTradingUnits(prevMs, nextMs, tf, symbol = '')`:
  - D and intraday (native and numeric custom minutes): `a = nyTradingDayIndex(prev)`, `b = nyTradingDayIndex(next)`; count `d` in `(a, b)` that is a trading day. Crypto: every `d`. Equity and all others: trading-day weekday Monday to Friday and not `isGlobalFxHolidayDay(d)`. The count uses a closed form over whole weeks plus the two partial weeks, then subtracts holidays found by iterating over the years in range, so a 17-year hole costs O(years), not O(days).
  - W: `max(0, nyTradingWeekIndex(next) − nyTradingWeekIndex(prev) − 1)`.
  - M: `max(0, nyTradingMonthIndex(next) − nyTradingMonthIndex(prev) − 1)`.
- `classifyBarGap(prevMs, nextMs, tf, symbol = '')`: the class for that count (`connected` when `next <= prev` or a time is not finite, so bad input never cuts).
- `splitAtHoles(rows, tf, symbol)`: sorted rows split into eras at `hole`.
- `connectedSuffix(rows, {end = 0, tf, symbol})` returns `{rows, end, gap}`: the newest era; when `end > 0` and the newest row does not connect to `end + 1`, `end` is lowered to the newest row's time; `gap = {gapFrom, gapBefore, cls}` for the first hole met walking back (`gapBefore` = the kept era's first time, or `end + 1` when the kept part is empty).
- `connectedPrefix(rows, {from, tf, symbol})` returns `{rows, gapAfter}`: rows at or after `from` up to the first hole; when the first such row does not connect to `from − 1`, the prefix is empty and `gapAfter` is that row's time.
- `fxcmPeriodEnd(time, tf)`: `nextNyBucketStart(fxcmBucketTime(time, tf), tf)` for 120, 240, D, W and M (wrapping the existing private helper), else `fxcmBucketTime(time, tf) + tfStepMs(tf)`.
- `isGlobalFxHolidayDay` becomes an export (no behavior change).
- `hasMissingTradingGap`, `missedWeekdayTradingMs`, `canonicalizeBars` and the heal helpers are unchanged.

### 2. Azure candle store (`azure-fxcm/candle-db.mjs`)

- `export function connectedRunDesc(rowsDesc, {to = 0, tf, symbol = '', cut = 'suspect', verdictOf = () => null})` returns `{run, gap}`:
  - A gap breaks the run when its class reaches the cut level and `verdictOf(prevTime, nextTime)` is not `closure`.
  - A pair with `verdictOf(prevTime, nextTime) === 'seam'` always breaks the run, whatever its class (even `connected`), and its `gap.cls` is `'seam'`.
  - When `to > 0`, the first check is `classifyBarGap(rowsDesc[0].time, to + 1)` together with `verdictOf(rowsDesc[0].time, to + 1)`. A break there gives `run = []` and `gap = {prevTime: rowsDesc[0].time, nextTime: to + 1, cls}`. The seam lookup is an exact key match: a client paging from the oldest bar of the previous answer sends `to` = that bar − 1, so `to + 1` equals the seam's `nextTime`.
  - Otherwise the run walks back while `rowsDesc[i + 1]` connects to `rowsDesc[i]`; `run` is returned ascending, and `gap` describes the first break or is `null`.
- `export function historicalServePlan({runCount, need, gap, verdict, ready, fills})`:

| Condition (first match) | Plan |
|---|---|
| `gap.cls === 'seam'`, `ready` and `fills < 2` | `fill` (cursor `gap.nextTime − 1`, the oldest filled row − 1) |
| `gap.cls === 'seam'` | `answer` (connected run up to the seam, `pending: true`, no gap fields) |
| `runCount >= min(need, 250)` | `db` |
| `gap` and `verdict === 'nodata'` | `answer` (no-data fields) |
| not `ready`, or `fills >= 2` | `answer` (`pending` when `gap`) |
| otherwise | `fill` (cursor `gap ? gap.nextTime − 1 : to`) |

The seam rows come before `db`. Without them, a fill of 1,200 bars into a larger hole makes the run long enough for `db`, and the next request rates the unfilled remainder by its class alone: a remainder of 1 missing trading day is `connected`, so the server joins the older era across it and never asks FXCM again (task 20.4: XAUUSD 15m, 1,380 missing bars, 180 left unfilled, no marker).

- `export function createGapVerdicts({max = 2048, ttlMs = 6 * 3_600_000, now = Date.now})`: LRU with `get(sym, tf, prevTime, nextTime)`, `set(…, 'closure' | 'nodata' | 'seam')` and `delete(sym, tf, prevTime, nextTime)`. `seam` entries share the key format, the 2048-entry limit and the 6-hour TTL with the other kinds; a pair holds one verdict, so a later `set` replaces it. `closure` and `nodata` keep their meaning. Memory only.
- New db method `getConnectedBars(symbol, tf, to, limit, {cut, verdictOf})`: `getBars` (unchanged, including the forming-bar merge and `reanchorProvisional`) followed by `connectedRunDesc` on the reversed rows; returns `{bars, gap}`.
- `liveServeMode` is unchanged; `loadBars` passes the connected count.
- The `bars` and `meta` DDL and `putBars` are unchanged.

### 3. Azure API server (`azure-fxcm/server.mjs`)

- `fetchRawResult(ticker, tf, to, maxBars)` resolves `{rows, complete}`: `complete` is true only when the ingestor sent `end` for the request (`finishReq(id, true)`). A full queue, a timeout and a non-ready ingestor give `complete: false`. `fetchRaw` becomes `fetchRawResult(...).then(r => r.rows)`, so `calRemote` and the refresh path keep their behavior.
- `loadBars(ticker, tf, to, depth)` returns `{bars, meta}`:
  - Live (`to = 0`): `getConnectedBars(…, {cut: 'hole'})`; `liveServeMode` gets `cachedCount = bars.length`; the modes, `bgRefreshAllowed` and `refreshRemote` are unchanged. When a hole cut the window, `meta` gets `gapBefore` and `gapFrom` so the Mac sets a marker.
  - Historical (`to > 0`): `getConnectedBars(…, {cut: 'suspect', verdictOf})` and then a loop over `historicalServePlan`. On `fill`, it calls `fetchRawResult` at the plan cursor with `min(1200, max(300, need − run.length))` bars, stores the rows with `putBars` (`touchMeta: false`, as today) and re-reads. The loop is implemented as `serveHistorical` in `candle-db.mjs` (tasks.md 7.2). On `answer` it fills `meta`.
  - Open-seam rule, applied after each fill with `requested` = the fill size, `oldest` = the oldest returned row and `prev` = the next older stored row below `oldest` (one-row read at `oldest − 1` after `putBars`; for an empty result, the gap's `prevTime` row):
    - Completed, `rows.length === requested`, `prev` exists and `oldest > prev.time`: FXCM may hold more bars before `oldest`. The fill deletes the seam verdict it started from (if any) and records `seam` for `(prev.time, oldest)`, whatever that pair's gap class. No `closure` or `nodata` is recorded for this gap.
    - Completed and short (`rows.length < requested`: FXCM has nothing older in that range), or the fill reached the stored row (`oldest <= prev.time`), or no older stored row exists: the fill deletes the seam verdict it started from. If a suspect or hole gap remains below the filled rows (the same pair when the fill returned nothing inside it), the server records `closure` for a suspect gap or `nodata` for a hole, as before.
    - Not completed: the seam verdict stays, and no verdict is recorded.
  - Within one request, an open seam is filled next while fewer than 2 fills ran (plan cursor = oldest filled row − 1). If the limit is reached with the seam still open, the answer serves the connected run up to the seam with `pending: true` and no gap fields, as for any other `pending` answer. `respCache` does not store it, so the next request at `to` = the seam's `nextTime − 1` finds the `seam` verdict at the cursor check and fills on.
  - Fill size (`min(1200, max(300, need − run.length))`), the 2-fill limit per request and the response format are unchanged. A hole of `missing` bars costs about `ceil(missing / 1200)` fills spread over requests (Limitations).
  - The 1m base for 2m and 3m is handled as today: the run is computed on the base rows before aggregation, and seams are recorded on the 1m base series.
  - The live path (`to = 0`) does not read or write `seam` verdicts and is unchanged.
- HTTP body: `{phase, count, bars, ...meta}`, where `meta` keys are present only when set. `respCache` stores a response only when it has bars and no `pending`.
- `scheduleWarm` reads `.bars`. No change to auth, rate limits, the SSE stream, the URL format or the ingestor.

### 4. Server dry-run report (new `azure-fxcm/gap-report.mjs`)

- CLI: `node gap-report.mjs --db <copy.db> [--symbols XAUUSD,USOIL] [--tfs 15,60,D]`. It opens the database with `new DatabaseSync(path, {readOnly: true})` and never writes.
- It prints per symbol and timeframe: row count, era count, holes, suspect gaps, the largest hole (dates only), and what `getConnectedBars` would serve at the newest cursor and at one cursor inside each hole. No secrets or environment variables are printed.
- It is staged by `desktop/tests/helpers/stage-server.mjs` like `repair-candles.mjs`, and `main()` is guarded so importing it does not run the CLI.

### 5. Server deployment procedure (runs only after the user approves at implementation time)

1. Show the user the diff and the dry-run plan; wait for explicit approval.
2. Inspect the VPS read-only over SSH with `~/.ssh/id_ed25519_noobchart`: service unit name and state, install directory (expected `/opt/noobchart-fxcm`), database path (expected `/var/lib/noobchart-fxcm/candles.db`), Node version. Never print environment variables, unit `Environment=` lines or drop-in files.
3. Back up the database while it is live: `sqlite3 <db> ".backup '<db>.backup-<UTC>.db'"` (or `VACUUM INTO` through node), then confirm that `SELECT COUNT(*) FROM bars` matches.
4. Dry run on a copy of the backup in a temporary directory with the new modules staged next to it: run `gap-report.mjs`, review the holes and the planned answers with the user.
5. Back up the deployed `server.mjs`, `candle-db.mjs`, `canonical-bars.mjs`, `calendar-history.mjs` and `altare-months.mjs` to a timestamped directory on the VPS.
6. Copy the changed files (`server.mjs`, `candle-db.mjs`, `canonical-bars.mjs`, `gap-report.mjs`) into the install directory, restart the unit, and check `/healthz` (phase `ready`, `dbBars` not lower than before).
7. Verify from the Mac with `/fxcm-diag` (section 9).
8. Rollback: restore the file backup and restart. The fix does not modify existing rows, so the database needs no rollback.

Never touch `noobchart-my` (172.197.220.58) and never deploy to Vercel.

### 6. Mac engine ranges and snapshots (`desktop/fxcm/ranges.mjs`, `desktop/fxcm/history-store.mjs`)

- `ranges.put(key, rows, end, at, {tf, symbol})`: before storing, the rows are split with `splitAtHoles`. The newest era is stored with the given `end` when it connects to `end + 1`, otherwise with `end` = its last bar time. Older eras are stored as separate pages, each with `end` = its own last bar time. No page spans a hole, so `read` and `readForward` cannot cross one (`readForward` hops only through `best.end + 1`). `tf` and `symbol` come from the key (`SYMBOL|TF`) when not passed.
- `history-store.read(k)`: after the existing validation and `canonicalizeBars`, `connectedSuffix(rows, {end: d.end, tf, symbol})`. The returned snapshot carries the cut rows and, when needed, the lowered `end`. Files written by v.1.1.1.67 and earlier (for example `history-v33-back-11.json`) are cleaned on every read; the next save overwrites them.
- No file-prefix bump (D3).

### 7. Mac engine reader (`desktop/fxcm/history-reader.mjs`)

- `markers` map `SYMBOL|TF` → `{gapFrom, gapBefore, until}`: at most 256 entries, TTL 10 minutes (the same as the `emptyHist` cache in `recentCharts` and the server's 600 s cache for old cursors), never written to disk, cleared by `close()`.
- `page(p)` for `op: 'bars'`:
  - A to-anchored cursor with `gapFrom < to < gapBefore` and a live marker returns `{phase: 'ready', bars: [], noData: true, gapBefore, gapFrom}` without a remote call.
  - Server gap fields (`noData`, `gapBefore`, `gapFrom`) set a marker.
  - Historical to-anchored responses: `connectedSuffix(rows, {end: to})`. A gap sets the marker, and the caller receives the cut rows with the gap fields.
  - Forward probes (`p.dir === 'forward'`, sent by `loadForwardHistory`): rows are returned uncut so the caller can cut from `from`; storage still goes through the era-splitting `ranges.put`; a `|back` snapshot is written only for the connected newest era.
  - Live responses: `connectedSuffix(rows)` removes internal holes before `settledPrefix`, `ranges.put`, `latest` and `store.save`, and sets a marker for the hole range.
  - The stitch of older RAM bars onto a small live response (`:86-90`) runs `connectedSuffix` on the joined rows.
  - `lookAhead` is skipped when a marker covers its cursor.

### 8. Mac engine paging (`desktop/fxcm-feed.mjs`)

- `loadHistory`:
  - Each older page is joined only when `classifyBarGap(rows.at(-1).time, bars[0].time)` is not `hole`.
  - The parallel `p2` page is merged only when it overlaps or touches `rows[0]` (as today) and connects.
  - A page with `noData` and `gapBefore`, or a page that does not connect, stops paging.
  - The result gets `gapBefore` and `gapFrom` when the series stops at a hole, and `noData` when the cut leaves nothing. `recentCharts` keeps caching to-anchored `noData` answers in `emptyHist`, as today.
- `loadForwardHistory`:
  - Probes are sent with `dir: 'forward'`.
  - After each page, once rows at or after `from` exist and the page proves there is no bar in `[from, rows[0].time)` (its own rows straddle `from`, or a rewind page returned nothing in that range), `connectedPrefix` runs.
  - A hole returns at once with `{phase: 'ready', bars: prefix.slice(0, limit), noData: prefix.length === 0, gapAfter}`.
  - Closures keep today's rewind and stride logic. `timeout` remains only for a deadline without a definite answer.
- The fixed server's `pending` answers are passed through and never cached as `noData`.

### 9. Loopback gap diagnostic (new `desktop/fxcm/gap-scan.mjs`, `desktop/mac-engine.mjs`) - security decision

- `createGapScan({query, page, quote, now})`: a bounded scan of at most 12 symbols × 12 timeframes. For each series it reads the served live window through `query` (the same path the WebView uses) and up to 3 raw historical pages through `page` (the HTTPS reader, before the engine cut).
- Per series it reports summaries only: bar count, first and last time, largest gap and its class, hole and suspect counts on the served and the raw side, count of server `noData` answers, last close, latest bid, `closeEqualsBid`. No bars, no URLs, no keys.
- The scan runs through the background bar queue (`prefetch: true`), one request at a time, so it never delays chart requests.
- Route `GET /fxcm-diag?symbols=…&tfs=…&depth=1..3`:
  - Same Host check as the other routes (`isAllowedHost`).
  - Rejects any request with an `Origin` header and any `Sec-Fetch-Site` other than absent or `none`; GET only; no CORS headers.
  - Parameters validated against the existing ticker regex and `TF_MINUTES`.
  - At most one scan start per 10 s and one scan at a time. The response is `{ok, state: 'running' | 'done', progress, results}` for the latest scan; results are held in memory only.
  - It uses the engine's in-memory feed key, so the verifying probe never reads `azure.key`.
- `desktop/build-mac-app.sh`: add `gap-scan` to the copied `desktop/fxcm/*.mjs` list.
- **For approval:** the route is keyless like `/fxcm-status`, so any local process can trigger a bounded scan. The cost is at most 432 background requests per scan, one at a time. The alternative is to gate the route behind an environment flag set only for verification runs.

### 10. WebView FXCM provider (`desktop/macos/fxcm-provider.js`)

- Pure copies of `missingTradingUnits`, `classifyBarGap` and `fxcmPeriodEnd`, using the provider's existing `nyTradingMs`, `isEquityTicker` and `isCryptoTicker`, are added to the frozen `window.__ncFxcmPure` object. A parity property test compares them with `canonical-bars.mjs`.
- Scoped phase: one helper `notePhase(res, scoped)` replaces the three assignments (`:1426`, `:1556`, `:1576`). `scoped = toNum > 0 || anchor === 'from'`. A scoped result never changes `phase`. A live result sets `phase` only for the provider-level phases listed in Property 7.
- Gap marks: a map `symbol:tf` → `{gapFrom, gapBefore, gapAfter, at}` (10-minute TTL), filled from `noData`, `gapBefore`, `gapFrom` and `gapAfter` of to-anchored and from-anchored results. `noDataMemo` also records from-anchored `noData` answers, keyed with the anchor.
- Series hooks, installed once per window and chained to any earlier definition for non-FXCM keys:
  - `__ncSeriesGap(key, a, b)`: `classifyBarGap` with the key's timeframe (custom specs use their unit: minutes → intraday, D, W or MO multiples → D, W or M).
  - `__ncSeriesForwardEnd(key, after)`: `{reason: 'hole', resumeAt}` when a gap mark starts after `after`; `{reason: 'live-edge'}` when `after` is at or past the newest live bar in `heads`, or the last forward answer for the series was `noData` without `gapAfter` over a range that reached now; otherwise `undefined`.
  - `__ncSeriesBarEnd(key, time)`: `fxcmPeriodEnd` for native timeframes, the custom bucket end for custom specs.
- Streamed bid range of the forming candle (C6 reconcile part, 1.6, 2.7):
  - The provider records the highest and lowest bid streamed into each forming bucket, separately from the provisional open, in a private map from the subscription key to `{time, high, low}`. `push()` starts the entry where it starts a bar that a reconcile follows: the native rollover (`:1323`, followed by `reconcile()`) and the custom `startLiveBar` (`:1300`, followed by `reconcileCustom()`). Every same-bucket tick widens it. An entry whose `time` differs from the head is ignored, and the entry is dropped with the subscription.
  - Bar objects get no new field. Emitted bars, `pureSameBar` comparisons and the bar shapes that `fxcm-provider-pure.test.mjs` deep-equals (`:46-49`, `:77-84`) stay the same. The same-bucket bar expression in `push()` (`:1322`) keeps its exact text, because E6 asserts it (`p0-exploration.test.mjs:699`, `:1108`); the range update is a separate statement.
  - `reconcileLiveBar(cur, latest, closedPrev, step, opts)` takes an optional `opts.streamed = {high, low}`. When it adopts the official open (the open moves), it sets `high = max(open, cur.close, latest.high, streamed.high)` and `low = min(open, cur.close, latest.low, streamed.low)`. Every streamed bid stays covered, and an extreme that only the provisional open set is still dropped, as the fxcm-candle-sync-lag design intends.
  - Without `opts.streamed` (callers that hold only the bar, such as the E6 pure test), the streamed extremes are unknown. `reconcileLiveBar` then keeps `cur.high` and `cur.low`, which the tick rule keeps at or beyond every streamed bid, instead of replacing them with `cur.close`.
  - Close stays `cur.close` (the latest bid) and volume stays the larger of the two. When the open does not move, today's rule applies unchanged.
  - `reconcile()` (`:1141`) and `reconcileCustom()` (`:1175`) pass the entry as `streamed` when its `time` equals `cur.time`. With the entry, the result differs from today's only when a streamed bid lies beyond `open`, `cur.close` and the official extreme, which is the bug condition.
  - Unchanged (3.5): `chooseLiveOpen` and the open rule, provisional-bar handling, monotonic live candles, the 2H/4H New York 17:00 grid, `startLiveBar`, `patchClosedBars` and `mergeHealedSeries`. The `fxcm-provider-pure`, `fxcm-provider-live-bars` and `fxcm-sync-*` tests keep passing. This fix adds no name to `window.__ncFxcmPure`; if a pure tick-rule helper is added there, the exported-name list asserted at `fxcm-provider-pure.test.mjs:23` changes with it.
- Exit and live streaming: nothing in the provider changes on Replay exit; the phase stays `ready` throughout.

### 11. Vela patches (new `vela-patches/*.mjs`, `build.mjs`)

Each module exports `[from, to, expectedCount]` triples and an `apply(src)` that throws with the triple's name when the match count differs. `build.mjs` imports them and applies them inside the existing `onLoad` chains at the position of the inline replacements they replace, so the order of the chain does not change. The match guard (`build.mjs:2115-2146`) gains checks for `__ncSeriesGap`, `replay:forward-stalled`, `retryForward(` and `source: "user"`.

- `series-guard.mjs` (chunk-P5CV6FJE):
  - Helpers `ncSeriesKeyOf(market)` (via the chunk's own `cacheKey`), `ncGap(key, a, b)` and `ncKeepIncomingEra(key, merged, incoming)`, injected next to `function symbolOf(key)`.
  - `BarStore.merge` keeps the era with the newest incoming bar and resets `coveredFrom` when it drops an era.
  - Backfill: a hole between `head.at(-1)` and `oldest` calls `completeHistory("genesis")` without joining. `replayLoadMore` returns `{genesis: true}` on a hole.
  - `mergeHistoryIntoReplay` skips the older or newer side when it does not connect.
  - The backfill pair now lives in this module.
- `replay.mjs` (chunk-P5CV6FJE), holding the moved Replay pairs from `build.mjs:1813-1898`:
  - `replayLoadForward`: keeps only the fresh prefix that connects to `lastKnown` (`ncGap`); on success resets the retry state; on empty or error asks `__ncSeriesForwardEnd` and, without a definite end, schedules retries after 600, 1500 and 4000 ms (generation-checked, cancelled by `endReplay`). After the last failure, or on a `hole` answer, it calls `replayPause()` and emits `replay:forward-stalled` with `{reason: 'error' | 'no-data', cursorTime, resumeAt}`. `replayForwardExhausted` is set only at the live edge or on a `live-edge` or `hole` answer, and `this._ncFwdEnd` records which.
  - Step at an empty queue: `endReplay("finished")` only when `_ncFwdEnd === 'live-edge'` or the tape reaches the live edge; otherwise pause and wait for the forward load.
  - New controller method `replayRetryForward()` and facade method `retryForward()`, next to `loadMore` and `canChangeResolution`: reset the retry state, clear an `error` end, load forward, and resume playback when it was playing before the stall.
  - `canChangeReplayResolution`: after loading the 38 bars, the newest bar before the cut must connect to the cut (`ncGap`, or the fallback bound of Property 8 when the hook answers `undefined`), and the connected run back from it must hold `minRequired` bars; otherwise it emits `replay:tf-unavailable` and returns false.
  - `revealedEnd` (in the carry at `build.mjs:1817-1818` and in `canChangeReplayResolution`) uses `__ncSeriesBarEnd` with the fallback `time + barIntervalMs()`.
  - The Vela `endReplay` patch decides `needTailReload` from whether the tape reaches the live edge, independent of `replayForwardExhausted`, and never heals across a hole.
- `sync-source.mjs` (chunk-4RHDE7YW):
  - The patched `applySyncSetting(kind, setting, align = false, source = "api")` adds `source` to the event detail.
  - The constructor (`:10978`) passes `false, "boot"` and `applyState` (`:11601`) passes `false, "restore"`.
  - Both identical layout-dropdown `onToggleSync` blocks (`:11085`, `:13141`, expected count 2) and the toolbar `onDrawingsSync` (`:11192-11193`) call `this.applySyncSetting(kind, value, true, "user")` directly.
  - `this.sync.set` keeps source `api`.

### 12. Replay wrapper and notices (`desktop/macos/tv-replay.js`, `desktop/macos/chart-runtime.js`, `chart/replay-bar.js`)

- `barEndOf(ctrl, bar)`: `__ncSeriesBarEnd(key, bar.time) ?? bar.time + tfMs`. It is used for `anchorEnd` at start, step and `snapshotSource` (`:363`, `:506`, `:574`) and inside `computeTvReplayCut` through an optional `barEnd` argument (default unchanged).
- The timeframe switch (`:398-401`) no longer recomputes `anchorEnd`. It only raises it to `barEndOf(last revealed bar)` when that is later, which catches steps that bypass the wrapper and never moves the anchor back.
- The `loadReplayWindowAt` override (`:428-454`) joins `past` and `future` only where they connect (`ncGap` through the hook).
- Atomic exit (`:720-818`): `needTail` = not `finished` and the tape's last bar is before the live edge, independent of `replayForwardExhausted`. The single `finalize` swap with `preserveView: true` and the live restart stay as they are, and the fallback restore runs only when the fresh tail is empty.
- `chart-runtime.js`: `show()` gains an optional `onRetry` (default: today's `setMarket({force: true})`). A `replay:forward-stalled` handler shows "Replay paused · the next bars did not load" with Retry → `chart.replay.retryForward()` for `error`, and "No FXCM data after <date> · Replay paused" without Retry for `no-data`. No animation (AGENTS.md).
- `replay-bar.js`: on `replay:forward-stalled`, `syncUi()` shows the paused state. No toast, so the in-chart notice is the only surface.

### 13. Watchlist layout (`src/components/WatchlistPanel.tsx`)

- One constant for header and rows: `WL_GRID = 'grid grid-cols-[minmax(0,1fr)_var(--wl-price-w)_var(--wl-chg-w)] items-center gap-1 text-[11.5px]'`. The container font size makes `ch` in the template match the number cells. The header gets the same 13 px inset as the rows (`px-[13px]`).
- `--wl-price-w` and `--wl-chg-w` are set on the panel root from the widest formatted value among visible rows: `calc(<n>ch + 2px)` with `n` clamped to 5–12 for prices and 6–8 for Chg%. They are recomputed when the row set or the formatted lengths change, not on every tick.
- Symbol cell, wrap rule. A shrink rule cannot guarantee the full ticker. Flexbox weights shrinking by each item's base size, so with `shrink-[1000]` on the tag the ticker still loses about 0.2% of the shortfall, and any loss above 1/64 px shows the ellipsis (panel 274 px, BINANCE:DOGEUSDT with 7ch/6ch columns: the ticker gets 67.331 of 67.364 px and reads "DOGEUS…" beside the SPOT tag). A root-width threshold cannot follow content-sized columns either: with 12ch/8ch columns, XAUUSD·FXCM clips up to a 315 px panel and BANKNIFTY·NSE up to 329 px. The tag therefore wraps away instead of shrinking. CSS only: no JS measuring and no per-tick work.
  - The cell stays `flex items-center gap-1.5 min-w-0` and holds, in order, the flag button (`shrink-0`, unchanged), `SymbolLogoBadge` (18 px, unchanged) and a new wrap box. The flag button stays immediately before `SymbolLogoBadge`, which keeps `button[data-flag] + span` valid for `symbol-icons.js:917`.
  - The wrap box holds the ticker and the tag: `flex h-[18px] min-w-0 flex-1 flex-wrap content-start items-center gap-x-1.5 gap-y-[18px] overflow-hidden`. The 18 px height equals the logo size, the tallest item in the cell today, so the row height does not change. `content-start` pins the first line to the top, and the 18 px row gap starts a second line at 18 px or lower whatever the first line's height, so a wrapped item lies fully outside the visible line.
  - Ticker: `min-w-0 truncate whitespace-nowrap text-[12px]` (default `shrink`). It is the first item of the box, so flex line breaking always keeps it on the first line. When it fits, it shows in full. When it alone is wider than the box, it shrinks to the box and truncates with an ellipsis.
  - Tag: `inline-flex shrink-0 whitespace-nowrap` with today's visual classes (`rounded bg-[var(--c-surface-2)] px-1 py-px text-[9px] font-semibold text-[var(--foreground)]/75`), no `truncate` and no `hidden`. It stays on the first line only when ticker width + 6 px + tag width fits in the box, and otherwise wraps as a whole to the clipped second line. Line breaking uses the items' full widths, so a visible tag never takes width from the ticker.
  - Why a separate wrap box: if the flag button, logo, ticker and tag all sat in one wrapping cell, a ticker wider than the space left after the flag and logo would itself wrap to the hidden second line. Inside the box the ticker is the first item and cannot wrap.
  - Trade-off: a wrapped tag is not visible, which is intended. When the ticker alone does not fit, it truncates; this is the only case where it loses characters, and then no tag shows.
- Watchlist root: `@container/wl` is removed, because nothing else uses it. The 17rem hide threshold is no longer a rule; the tag shows whenever it fits.
- Accessibility: a wrapped tag is clipped visually but stays in the DOM. The row is a `role="button"` whose `aria-label` replaces the name computed from its content, so 16.3's `aria-label="<ticker>, <tag>"` hides the price and Chg% from screen readers. The row's `aria-label` becomes `"<ticker>, <tag>, <price>, <chg>"`, where `<price>` is `formatWatchPrice(quote.price)` and `<chg>` is the signed percentage shown in the Chg% cell. Missing parts are omitted: no quote gives no price, and a null Chg% gives no chg (the cell then shows the tag, which is already in the label). The label is built in the render that already draws the row, so it adds no per-tick work. Row `title` keeps the symbol and name.
- Column arithmetic. Row insets take 26 px and the two column gaps 8 px. Flag, logo and their two 6 px gaps take 46 px before the wrap box, and the tag needs its width plus 6 px beside the ticker. The FXCM tag is about 34 px and XAUUSD about 48 px. A typical price column is `8ch + 2px` ≈ 58 px and a typical Chg% column `6ch + 2px` ≈ 44 px. Today the symbol column is `W − 160` and the ticker space `W − 246`; after the fix the symbol column is `W − 136` and the wrap box `W − 182`. The ticker always gets the whole box, and the tag shows when ticker + 6 px + tag ≤ `W − 182` (XAUUSD·FXCM: 88 px, so from about 270 px with typical columns).

| Panel width | Today: symbol column / ticker space | Fixed: symbol column / wrap box (XAUUSD·FXCM tag) |
|---|---|---|
| 250 px (minimum) | 90 px / 4 px | 114 px / 68 px (tag wrapped) |
| 272 px (17rem) | 112 px / 26 px | 136 px / 90 px (tag shown) |
| 304 px (default) | 144 px / 58 px | 168 px / 122 px (tag shown) |
| 420 px (maximum) | 260 px / 174 px | 284 px / 238 px (tag shown) |

- The "Today" column is the estimate above. The E11 layout model, which also counts the 2 px panel border and a 34.7 px FXCM tag, measures 88 px / 1.3 px at 250 px, 110 px / 23.3 px at 272 px and 142 px with the ticker in full at 304 px. With wider number columns the fixed box is narrower and the tag wraps earlier, but the ticker keeps its full width.

- The build check confirms that `public/shadcn.css` contains the rules for the wrap box classes (`flex-wrap`, `h-[18px]`, `gap-y-[18px]`, `content-start`); no `@container wl` rule is needed. Colors stay on the existing `var(--c-*)` tokens, price and Chg% keep `tabular-nums`, and no motion is added (AGENTS.md rules 2 and 4).

### 14. Global Sync and layout drawings sync (`chart/global-sync.js`, new `chart/drawings-sync-policy.js`, `market-chart.js`)

- `global-sync.js`:
  - `repairGlobalSyncOnce()` runs inside the desktop branch of `defaultGlobalSyncForBoot()` before the master key is read: when the repair marker is absent, it sets the master key to `'1'` if the key is `'0'` and the user record is absent, then writes the marker `{"at": <ms>, "changed": true | false}`. A fresh install that runs the existing `nc_w2_enable_all_sync_v1` migration also writes the marker.
  - `setGlobalSyncEnabled(enabled, local = true, source = 'api')` writes the user record `'1'` or `'0'` when `source === 'user'`. The `storage` mirror (`local = false`) does not write it.
  - New `setActiveTabDrawingsSync(choice)` stores the layout choice in the active tab entry and emits `noobchart:tabs-changed`.
  - All keys stay in raw `window.localStorage`, like the master key.
- `drawings-sync-policy.js` (pure):
  - `initialLayoutSync({desktop, globalSync, layoutChoice, legacyOff})`: the recorded choice when present, else today's `globalSync || legacyOff !== '1'`.
  - `shouldForceLayoutSync({desktop, globalSync, layoutChoice})`: `desktop && globalSync && layoutChoice !== 'off'`.
  - `createDrawingsSyncPersistListener({recordLayoutChoice, writeLegacyOff})`: acts only on `detail.source === 'user'`, records the choice and writes `noobchart_drawings_sync_off_v1`, and never touches Global Sync.
- `market-chart.js`:
  - Remove `window.__ncDrawingsSyncPersistListener` before `new VelaWorkspace` (`:1228`).
  - Compute `sync.drawings` with `initialLayoutSync`, and attach the policy listener after construction.
  - Guard `:1261-1264`, `:1421-1423` and `:1670-1676` with `shouldForceLayoutSync`.
  - The bridge gets `getLayoutDrawingsSync()` and `setGlobalSync(on)` calls `setGlobalSyncEnabled(on, true, 'user')`.
- Drawings scoping in `sync-guard.js` is unchanged (Evidence).

### 15. Sync pill (new `chart/sync-status.js`, `src/components/TerminalQuickBar.tsx`)

- `syncPillState({globalSync, layoutSync, cloud})` returns `{label, dot, tooltip, ariaLabel}`. `cloud` is the `__ncDrawingCloudState()` string, or `''` on the web.

| Inputs | Label | Dot |
|---|---|---|
| `cloud === ''` (web) | `Sync` (today) | today's rule |
| Global Sync on | `Global Sync` | amber if cloud is `Saving`, `Connecting`, `Retry pending` or `Offline`, else emerald |
| Global Sync off, layout sync on | `Layout Sync` | same cloud rule |
| both off, cloud signed in (not `Local only`) | `Cloud Sync` | amber or emerald by the same rule |
| both off, `Local only` | `Sync off` | dim |

- The tooltip has three lines: Global Sync on or off with today's wording, "This layout: drawings sync on/off", and the cloud state ("Saved locally · Sign in for cloud sync" for `Local only`).
- Choice of module: plain JS under `chart/`, imported by the TSX like `chart/watchlist.js` (`WatchlistPanel.tsx:45`). `allowJs: true` with `checkJs: false` keeps `npm run typecheck` clean, esbuild bundles it, and Node tests import it directly. A `.ts` file under `src/` would need `.ts` import specifiers for Node's type stripping, which the current tsconfig does not allow (`allowImportingTsExtensions` is not set).
- `TerminalQuickBar.tsx` reads the three inputs on `noobchart:global-sync-changed`, `noobchart:drawings-sync-changed`, `noobchart:cloud-state`, `noobchart:tabs-changed`, `noobchart:workspace-mounted` and `storage` events. The click still toggles Global Sync only. Classes and press feedback are unchanged.

### 16. Live candle check (tests, `chart/broker-feeds.js`)

- `createBarSubscription` in `chart/broker-feeds.js` becomes a named export so the cTrader property can run it with a fake hub. E6 found no defect on this path, so its behavior is unchanged.
- The FXCM property uses `window.__ncFxcmPure` and the provider `push()` and `reconcile()` from the vm harness.
- The reconcile part of 1.6, confirmed by E6, is fixed in section 10 (streamed bid range).
- The badge part of 1.6 is closed as a non-defect when `/fxcm-diag` reports `closeEqualsBid: true` for XAUUSD on 1m and 15m and the badge in the installed app equals the latest bid.

### Files not changed

`chart/scroll-physics.js` and its SHA-256 lock, `azure-fxcm/fxcm_ingestor.cpp`, the `bars` and `meta` table schemas, `azure-fxcm/repair-candles.mjs`, `workspace-cloud.mjs` (cloud key list and storage), `desktop/macos/sync-guard.js`, `desktop/macos/NoobChartApp.swift`, `chart/providers.js`, the cTrader, India and crypto provider code (except the test export in section 16), auth code, Supabase schemas, and the names and formats of `nc_w2_global_drawings_v1`, `nc_w2_drawing_tombstones_v1` and `w2-drawing-upload-at`. `npm run build` is required because `market-chart.js`, `chart/*`, `src/*` and `build.mjs` change.

## Testing Strategy

### Validation Approach

Two phases. First, exploration tests run on the unfixed code and must fail, which confirms each defect and its root cause. Preservation tests run on the unfixed code and must pass, which records the behavior to keep. After the fix, the same exploration tests must pass, the preservation tests must still pass, and the fix-checking properties cover the whole input space.

### Tools

- `node --test desktop/tests/*.test.mjs` on Node 24, with `node:test` and `node:assert/strict`.
- fast-check 4 (already a devDependency) with `numRuns: 200` for every property.
- Server modules: `desktop/tests/helpers/stage-server.mjs` stages `candle-db.mjs`, `canonical-bars.mjs`, `calendar-history.mjs`, `altare-months.mjs` and the new `gap-report.mjs` side by side with `':memory:'` databases. `server.mjs` is never imported, because it spawns the ingestor at load time; the serve plan is tested through the pure helpers.
- WebView provider: `desktop/tests/helpers/fxcm-harness.mjs` (vm context, fake clock and timers, mocked native bridge).
- Replay: `tv-replay.js` in `vm.runInNewContext`, as in `tv-replay.test.mjs`.
- Vela patches: tests import the `vela-patches/*.mjs` triples, assert the match counts on the vendored chunk text, slice the patched `BarStore` class out of the patched chunk and run it in vm, and wrap the Replay replacement strings in a class body run against a fake controller (`feed.loadRange` mock, event recorder, timers).
- Sync modules: `chart/global-sync.js` is imported with a cache-busting query (`?case=N`) after stubbing `window`, `localStorage` and `location`, and with `BroadcastChannel` set to `undefined` so no channel keeps the process alive. `chart/drawings-sync-policy.js` and `chart/sync-status.js` are imported directly.
- No test reads `azure.key`, prints secrets or opens a network connection. The engine is tested with mocked `page` functions, and `createFeed` is only called with `enabled = false`.
- New files: `desktop/tests/p0-exploration.test.mjs`, `p0-preserve.test.mjs`, `p0-history-gaps.test.mjs` (Properties 1–4, 14), `p0-live-candle.test.mjs` (Property 5), `p0-replay.test.mjs` (Properties 6–9, 15), `p0-ui-sync.test.mjs` (Properties 10–13, 16), and helpers `p0-fixtures.mjs` (series generators, era fixtures) and `p0-legacy.mjs` (verbatim copies of the unfixed functions, taken before the fix, for preservation comparison).

### Exploratory Bug Condition Checking: exploration tests that must fail before the fix

**Goal:** surface counterexamples on the unfixed code and confirm or refute each root cause. Where a fixed helper does not exist yet, the test models today's composition from the cited lines and asserts that the source still contains it, so the same test runs on the fixed code through the new helper.

| ID | Test | Expected counterexample on unfixed code | Defect |
|---|---|---|---|
| E1 | candle-db with two XAUUSD 15m eras (2024-08-27..2024-10-02, 2026-10-19..2026-12-22); `getBars` with `to` = first recent bar − 1 | Newest served row is 2024-10-02 (about 2,647) next to the 2026 window (about 4,100) | 1.1 |
| E2 | Same store, 300 holed rows: serve decision (`historicalServePlan` when present, else `liveServeMode({to, cachedCount: rows.length})`) | `db`, no FXCM call | 1.2 |
| E3 | `historyReader` with a remote returning a holed page; `ranges.read` at `gapBefore − 1`; `historyStore.read` of a fixture shaped like `history-v33-back-11.json` | The `|back` save holds the hole; `read` returns old-era rows ending at `gapFrom`; the 2009 era is served | 1.3 |
| E4 | `loadHistory` with a mocked `page` whose second page is the old era; patched `BarStore.merge` + `loadRange` cache hit; backfill with a skip cursor past a 20-trading-day hole | Result joins 2024 and 2026 bars; cache serves the joined series; `setBarSeries` receives a holed series | 1.4 |
| E5 | `hasMissingTradingGap` on a two-year hole for D, W, M and an equity CFD, and on a holiday-only gap; `classifyBarGap` when present | Returns false for every hole case; no rule distinguishes them | 1.5 |
| E6 | Property 5 on the unfixed FXCM pure helpers, the FXCM provider `push()` and `reconcile()` in the harness, and the cTrader subscription | The FXCM `reconcileLiveBar` parts fail (found in task 2.5): after the official open is adopted, high or low no longer covers a streamed bid. Example: previous close 2600.01, bids 2600.00, 2600.01 and 2600.00, and an official bar that saw only 2600.00 give high 2600.00. The cTrader part passes. The badge part of 1.6 rests on the live check | 1.6 |
| E7 | Patched `replayLoadForward` with one empty chunk far from the live edge | `replayForwardExhausted === true`; the drained queue ends Replay | 1.7 |
| E8 | Harness: from-anchored and `to > 0` calls returning `{phase: 'timeout'}` and `{phase: 'offline'}`; engine `loadForwardHistory` over holed pages | Provider phase becomes `timeout`/`offline`, statusline "Feed offline", next poll about 3.5 s; engine returns `{phase: 'timeout', bars: []}` on XAUUSD 1m (10-attempt limit) and `phase: 'ready'` with new-era bars 747 days after `from` on XAUUSD 15m | 1.8 |
| E9 | `canChangeReplayResolution` with a loader returning 38 15m bars two years before a 4H cut | Returns true, no `replay:tf-unavailable` | 1.9 |
| E10 | `tv-replay` 1W → 4H → 1W without a step; M cut in January and February | `anchorEnd` moves from Saturday 17:00 New York to Friday 17:00 New York and the W bar turns partial; the January cut reveals D only through January 30, the February cut reveals March 1–2 (may pass for intraday-only sequences) | 1.16, 2.11 |
| E11 | Layout model of the current classes at 250 px and at the width measured in the app | Ticker space 1.3 px at 250 px while the tag shows 34.7 px | 1.10 |
| E12 | Static: `market-chart.js` removes the listener after `new VelaWorkspace(` and the listener calls `setGlobalSyncEnabled(false)`; behavior: policy listener (when present) fed `{active: false, source: 'restore'}` | Removal follows construction; master key becomes `'0'` | 1.11 |
| E13 | Event model: restore `{active: false}` then the sync-all `sync.set('drawings', true)` | Master key stays `'0'` although the user last chose `'1'` | 1.12 |
| E14 | Pill label (`syncPillState` when present, else today's expression from `TerminalQuickBar.tsx:137`) with Global Sync off, layout sync on, cloud `Cloud synced` | `Sync off` | 1.13 |
| E15 | `global-sync.js` boot with master `'0'`, migration done, no marker | `isGlobalSyncEnabled()` is false | 1.14 |

### Fix Checking

**Goal:** for every input where the bug condition holds, the fixed code produces the expected behavior.

```
FOR ALL X WHERE isBugCondition(X) DO
  result := F'(X)
  ASSERT expectedBehavior(X, result)
END FOR
```

E1–E15 are re-run unchanged after the fix and must pass. Properties 1–13 check the same over generated inputs.

### Preservation Checking

**Goal:** for every input where the bug condition does not hold, the fixed code returns what the unfixed code returns.

```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT F(X) = F'(X)
END FOR
```

Property-based testing is used because preservation is a statement over all non-buggy inputs, generated cases reach closures and boundaries that hand-written cases miss, and fast-check shrinks failing timestamps to readable cases.

Observation-first plan: run the unfixed code on non-buggy inputs, record the outputs, then assert them. Preservation tests that must pass before and after the fix:

- P-1: connected series (weekends, 17:00 break, Jan 1, Dec 25, 1–4-day closures, crypto weekend closures, equity off-session, BTCUSD price gap) through `getBars`, `liveServeMode` (live decision table), `history-reader.page`, `ranges`, `history-store.read`, `loadHistory` and `loadForwardHistory` equal `p0-legacy.mjs` outputs (3.1, 3.2, 3.4).
- P-2: `putBars` keeps every row and the DDL text is unchanged (3.3); responses for connected reads have exactly `phase`, `count` and `bars` (3.6).
- P-3: the vendored `BarStore.merge` and the patched one without the hook return deep-equal results for any input; non-FXCM keys get `undefined` from the hooks (3.8).
- P-4: the existing suites `fxcm-sync-exploration`, `fxcm-sync-fix`, `fxcm-sync-preserve`, `fxcm-tick-stream`, `fxcm-provider-live-bars`, `tv-replay`, `drawing-sync`, `sync-guard`, `symbol-icons` and `ctrader-gaps` keep passing (3.5, 3.7, 3.8).
- P-5: Replay start, step, autoplay and exit on one connected timeframe, and switches that connect, produce the same cut, queue and events as the legacy copies (3.7).
- P-6: watchlist handlers, value formatting and colors are present and unchanged (static checks on `WatchlistPanel.tsx`); a fake row answers `button[data-flag] + span` with the logo span (3.9).
- P-7: `setGlobalSyncEnabled(x, true)` writes the master key `x`; a `storage` event from another window applies it; the key names and formats are unchanged (static search) (3.10).

### Unit Tests

- `missingTradingUnits` and `classifyBarGap` on the Easter, Christmas, Lunar New Year, September 2001, crypto-weekend and equity-overnight shapes, and on each threshold edge (1/2, 9/10 trading days; 0/1/2 weeks; 0/1/5/6 months).
- `connectedRunDesc` and `historicalServePlan` decision tables; `createGapVerdicts` LRU size and TTL; `fetchRawResult` completion on `end`, timeout and full queue (staged module with a fake child process).
- `history-reader` marker TTL expiry at 10 minutes and the `close()` reset; markers never reach `store.save`.
- `/fxcm-diag`: host check, `Origin` rejection, `Sec-Fetch-Site: cross-site` rejection, 10 s start limit, parameter bounds, a response with no bar arrays, URLs or key-shaped strings (mocked feed).
- Vela patch match counts on the vendored chunks, including the two identical `onToggleSync` blocks; the `build.mjs` guard throws on a missing match.
- `syncPillState` table rows; `initialLayoutSync` and `shouldForceLayoutSync` tables.
- 2.5 viewport: a backfill stop at a hole calls neither `setBarSeries` nor `notifySessionsBars`.
- 3.11: `git diff --quiet chart/scroll-physics.js`, and the hash in `build.mjs:5` still matches.
- 3.12: no test file reads `azure.key` or `FEED_KEY` (static search); the diag response contains no key.

### Property-Based Tests: fix-checking property tests

- `p0-history-gaps.test.mjs`: Properties 1, 2, 3, 4 and 14.
- `p0-live-candle.test.mjs`: Property 5.
- `p0-replay.test.mjs`: Properties 6, 7, 8, 9 and 15.
- `p0-ui-sync.test.mjs`: Properties 10, 11, 12, 13 and 16.

### Integration Tests

- Unfixed-VPS simulation: a mocked server that returns old-era rows for cursors in the hole, driven through `recentCharts` → `historyReader` → `loadHistory` and then the patched Vela backfill: the chart stops at the newest era, a second scroll within 10 minutes makes no remote call, and a cursor at or before `gapFrom` (Replay date jump) still returns the old era (2.3, 2.5, 3.13).
- Fixed-VPS simulation: staged `candle-db` plus a fake `fetchRawResult` that has the hole's bars; scrolling across the former hole returns connected pages, and a second request uses the verdict cache (2.1, 2.2).
- Replay 4H → 15m with connected 15m data: stepping and autoplay continue past the queued bars with one transient empty chunk; with three failures the stall notice shows and Retry resumes (2.8).
- Replay exit after a stall: the harness provider phase stays `ready`, the atomic exit fetches the live tail once and calls `setBarSeries` once with live bars only, then `startLive` (2.9).
- Sync: boot with Tab 4 layout sync off, switch tabs, restore, hydrate, then toggle Global Sync from the pill in one window and observe the mirror in a second fake window; the pill label follows each step (2.13–2.15).

### Live Verification

Run after the implementation tasks, on this Mac:

1. `npm run build`, then `node --test desktop/tests/*.test.mjs` (0 failures; baseline 227 plus the new tests), `npm run lint` (0 errors; the 7 known warnings), `npm run typecheck` (issues that existed before the fix reported separately from new ones) (3.14).
2. `bash desktop/build-mac-app.sh`, then install with `ditto`, `xattr -cr`, `codesign --force --deep --sign -` and `codesign --verify --deep --strict`.
3. `curl -s http://127.0.0.1:45112/health` and `/fxcm-status`: engine up, stream connected.
4. `/fxcm-diag` for XAUUSD, USOIL, EURUSD, NAS100 and BTCUSD across 1m, 5m, 15m, 1H, 4H, D, W and M: 0 served holes on the Mac side; before the VPS deploy, raw holes are reported where the database has eras; after the deploy (section 5, approval required), older history is continuous and the raw hole count drops to FXCM-native holes only; `closeEqualsBid` true on live series (2.7, closes the badge part of 1.6).
5. Replay on XAUUSD·FXCM: start on 4H, switch to 15m, step and autoplay past 1,200 bars; switch 1W → 4H → 1H → 15m → 5m → 1m → 1W and confirm the same revealed end; exit and confirm live ticks with no mixed frame (2.8–2.11).
6. Global Sync: turn it on, restart the app, open a second window, open Tab 4, and confirm that the master key stays on and the pill reads `Global Sync`; turn it off from the pill and confirm that it stays off after a restart (2.13–2.16).
7. Watchlist screenshots at 250 px and 304 px, light and dark themes: full XAUUSD and USOIL tickers, aligned Last and Chg% columns, crisp icons (2.12).
8. Pan and zoom a 1m chart with indicators and confirm smooth 60 FPS (3.11).

### Requirement Traceability

| Clause | Covered by |
|---|---|
| 1.1 | E1, Property 2 |
| 1.2 | E2, Property 2 |
| 1.3 | E3, Property 3 |
| 1.4 | E4, Properties 3 and 4 |
| 1.5 | E5, Property 1 |
| 1.6 | E6, Property 5, Fix Implementation section 10 (streamed bid range), live verification step 4 |
| 1.7 | E7, Property 6 |
| 1.8 | E8, Properties 3 and 7, integration "Replay exit after a stall" |
| 1.9 | E9, Property 8 |
| 1.10 | E11, Property 10, live verification step 7 |
| 1.11 | E12, Property 11 |
| 1.12 | E13, Property 11 |
| 1.13 | E14, Property 12 |
| 1.14 | E15, Property 13 |
| 1.15 | E8 (user exit with `replayForwardExhausted = true`, added in tasks.md), Hypothesized Root Cause 8 (`tv-replay.js:752-754`), integration "Replay exit after a stall" |
| 1.16 | E10, Property 9, Hypothesized Root Cause 10, Fix Implementation section 12 (`barEndOf`, anchor kept on a timeframe switch), live verification step 5 |
| 2.1 | Property 2, integration "Fixed-VPS simulation" |
| 2.2 | Property 2, unit `historicalServePlan` and `fetchRawResult` |
| 2.3 | Property 3, integration "Unfixed-VPS simulation" |
| 2.4 | Property 3 (`history-store.read`, `ensureLoaded`), E3 |
| 2.5 | Property 4, unit viewport test |
| 2.6 | Property 1, unit closure shapes |
| 2.7 | Property 5, live verification step 4 |
| 2.8 | Property 6, integration "Replay 4H → 15m" |
| 2.9 | Property 7, integration "Replay exit after a stall" |
| 2.10 | Property 8 |
| 2.11 | Property 9, E10, existing `tv-replay.test.mjs` spacing test, live verification step 5 |
| 2.12 | Property 10, unit static checks, live verification step 7 |
| 2.13 | Property 11, integration "Sync" |
| 2.14 | Property 11 |
| 2.15 | Property 12, integration "Sync" |
| 2.16 | Property 13, live verification step 6 |
| 2.17 | Fix Implementation section 12 (atomic exit `needTail`), E8 exit case, integration "Replay exit after a stall", live verification step 5 |
| 3.1 | Property 14, P-1 |
| 3.2 | Properties 1 and 14, P-1 |
| 3.3 | Property 2, P-2 |
| 3.4 | Property 14, P-1 |
| 3.5 | Properties 5 and 15, P-4 |
| 3.6 | Properties 2 and 14, P-2 |
| 3.7 | Property 15, P-5 |
| 3.8 | Properties 4, 14 and 15, P-3, P-4 |
| 3.9 | Property 16, P-6, live verification step 7 |
| 3.10 | Properties 11, 13 and 16, P-7 |
| 3.11 | Unit 3.11 checks, live verification step 8 |
| 3.12 | Unit 3.12 checks, `/fxcm-diag` unit tests, Tools rules |
| 3.13 | Deployment procedure (section 5), integration "Unfixed-VPS simulation" |
| 3.14 | Live verification step 1 |
