# Bugfix Requirements Document

## Introduction

NoobChart v.1.1.1.67 (branch `main`, macOS app + Azure FXCM VPS) has four P0 defects: FXCM history jumps between disconnected multi-year eras, Replay freezes after a switch to a lower timeframe, watchlist rows clip the ticker, and the top bar reads "Sync off" while sync should be on. Evidence:

- XAUUSD·FXCM·15m jumps from about 2,600 (Aug–Oct 2024) straight to about 4,100 (Oct 2026). USOIL·FXCM·15m jumps from about 40 (2020/2021) straight to about 82 (Aug 2026). The screenshots show 15m, and the cause applies to every FXCM timeframe.
- The Mac engine's saved history (bar data only, in `~/Library/Application Support/NoobChart/FXCM`) holds the stitched eras. The current poisoned file is `history-v33-back-11.json` (XAUUSD|120|back, XAUUSD 2H), which covers 2009-02-24..2026-03-18 with a hole from 2009-09-09 (close 991.2) to 2026-03-16 (open 5004.68). Earlier in this investigation, `history-v33-back-7.json` (XAUUSD|60|back) covered 2009-04-28..2026-07-30 with a hole from 2009-09-30 (close 1007.5) to 2026-07-29 (open 4037.5), `history-v33-back-19.json` (XAUUSD|15|back) covered 2024-08-27..2024-10-02 (about 2,508–2,647) and `history-v33-back-21.json` (USOIL|15|back) covered 2020-02-10..2020-03-17. Snapshot rotation has since overwritten those three files, and they no longer hold holes.
- The XAUUSD price badge read 3607.05 while the statusline read O 4,129.46. The statusline was showing the hovered Oct-21-'26 bar. Nov-17-'26 15m bars were about 3,867 and today's are about 3,609, which fits real price history. The badge looks wrong only next to the era jump, and the fix must verify that.
- Replay started on 4H and switched to 15m (also 5m, 3m, 1m or a custom timeframe) freezes, shows one candle or keeps loading.
- The reported screenshots show "X." for XAUUSD·FXCM and "I" for USOIL·FXCM in the watchlist. The column arithmetic in design.md puts the point where XAUUSD·FXCM starts to clip at about 294 px panel width (default 304 px, minimum 250 px), so the screenshots were probably taken with a narrower sidebar. The exploration test settles the real widths.
- The top bar shows "Sync off" while Global Sync, layout drawings sync and Cloud Sync are all expected to be on.

Terms used below:

- **Era**: a run of stored bars of one series that connects without a trading hole. The VPS database and the Mac caches can hold several disconnected eras of one series (recent windows plus deep old pages).
- **Trading hole**: two adjacent bars of one series separated by at least 10 missing full New York trading days on intraday timeframes (1m to 4H, custom intraday timeframes included) and on D, by at least 2 missing weeks on W, or by at least 6 missing months on M. A shorter stretch of more than one missing trading day (1 missing week on W, 1 to 5 missing months on M) is a **suspect gap**: the server checks it against FXCM PriceHistoryAPI and treats it as a closure when FXCM has no bars for it, and the Mac engine and the chart never cut at it. FX/CFD weekend closures, the New York 17:00 daily break, exchange holidays and equity CFD off-session hours are not missing trading time. Crypto CFDs trade 24/7.
- **No-data marker**: an explicit history answer meaning "no data before T", where T is the time of the oldest bar that connects to the newer history. It plays the role of TradingView's no-more-data / `series_completed` signal.
- **Global Sync**: the Mac-wide master switch stored in `nc_w2_global_drawings_v1`. **Layout drawings sync**: the drawings sync setting of one layout (tab). **Cloud Sync**: the account cloud backup state.
- **Short ticker**: the symbol text after the provider prefix, for example XAUUSD, USOIL, NAS100.

Root causes have already been located in code. design.md records them as hypotheses that the exploration tests must confirm.

`docs/tradingview-rea-report.md` is used only as a behavioral reference: history requests are separate from realtime `du` updates, and `series_completed` signals that a series has no more data. The report captures an unauthenticated landing page and has no chart-workspace or Replay capture, so the Replay and drawings-sync UX below is an engineering assumption to verify. The JSON dumps the report lists (`evidence_bundle.json`, `api_payloads.json`, `websocket_decoded.json` and others) are not in `docs/`.

Decisions confirmed by the user:

- Before this document was written: installs whose Global Sync key was already turned off by this bug get a one-time lossless repair (2.16).
- At design review (design.md D1): the gap thresholds in the "Trading hole" entry above. A hole is 10 or more missing New York trading days on intraday timeframes and D, 2 or more missing weeks on W, and 6 or more missing months on M. A suspect gap is 2 to 9 missing trading days, exactly 1 missing week on W, or 1 to 5 missing months on M.
- At design review (design.md D8 and section 9): the live gap-scan diagnostic is the engine route `GET /fxcm-diag`. Like `/fxcm-status`, it needs no key. It answers loopback requests only, rejects any request with an `Origin` header or a cross-site fetch, starts at most one scan per 10 s, bounds each scan, and returns summaries only (3.12).

Out of scope (separate specs later): the config-driven service registry and modular VPS folders; gap scans for cTrader, India and crypto providers; audits of drawings, alerts, cloud/Telegram backup, auth, device tiers, security and scale. Any command that changes the live Azure FXCM VPS runs only after the user approves it at implementation time.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the Azure server answers a historical bars request (cursor `to` > 0) whose cursor falls inside a trading hole between two stored eras THEN the system returns the newest rows at or before the cursor, which belong to the older era, as one page with no sign that a hole separates them from the newer bars

1.2 WHEN the server database already holds at least min(requested, 250) rows at or before a historical cursor THEN the system answers from the database and never asks FXCM PriceHistoryAPI for the missing range, even when those rows are separated from the cursor by a trading hole that FXCM has data for

1.3 WHEN the Mac engine receives a history page that contains a trading hole or does not connect to the loaded series THEN the system merges it into the series and saves it in its back-history snapshots and range cache, and the poisoned data is served again after an app restart (for example XAUUSD|120|back in `history-v33-back-11.json`, which holds 2009-02-24..2026-03-18 with a hole from 2009-09-09 to 2026-03-16, and earlier XAUUSD|60|back holding 2009-04-28..2026-07-30 with a 17-year hole)

1.4 WHEN the chart loads older history on first load or while scrolling left THEN the system appends whatever page comes back to the loaded series, so adjacent candles jump between eras (XAUUSD·FXCM·15m from about 2,600 to about 4,100, USOIL·FXCM·15m from about 40 to about 82)

1.5 WHEN FXCM history for any timeframe, including D, W, M and equity CFDs, is paged or merged THEN the system applies no session-aware trading-hole check (the existing check covers only live-tail heals of intraday non-equity series and has no holiday handling)

1.6 WHEN the XAUUSD·FXCM chart shows the price badge 3607.05 next to a statusline reading O 4,129.46 THEN the two values look contradictory and were reported as a possible symbol or price mapping bug, and nothing checks that the live candle matches the latest price on every broker (current evidence points to real history shown across the era jump, so this badge part of the defect is suspected, not confirmed). Exploration test E6 confirmed one FXCM sub-defect of this clause: WHEN an official FXCM bar moves the forming candle's open during a live reconcile THEN the system can lower the candle's high below, or raise its low above, a bid already streamed in that bucket (for example, after a previous close of 2600.01 and bids 2600.00, 2600.01 and 2600.00, an official bar that saw only 2600.00 gives high 2600.00), while the close, and with it the price badge, still equals the latest bid

1.7 WHEN a forward chunk requested during Replay comes back empty once (a transient empty answer or a timeout) THEN the system marks forward history as exhausted for the rest of the session, and stepping and autoplay stop once the roughly 900–1,200 queued lower-timeframe bars are used up

1.8 WHEN a Replay forward request runs into holed server pages THEN the Mac engine's forward probe gives up and returns a timeout with no bars, and the FXCM provider changes its global phase away from ready because of that one Replay request, so every FXCM chart, including the live series restored when Replay ends, runs against a non-ready provider (the effect on Replay exit is to be confirmed by the exploration tests). Exploration test E8b found that the forward probe has no gap check and strides over the hole: on XAUUSD 1m it returns `{phase: 'timeout', bars: []}` because it reaches its 10-attempt limit while walking back through the dense new era, not because of its 17.5 s deadline; on XAUUSD 15m it does not time out but returns `phase: 'ready'` with 1,200 new-era bars that start 747 days after `from`, on the far side of the hole, which Replay would append after the old-era bars

1.9 WHEN the user switches the Replay timeframe from 4H to 15m (or to 5m, 3m, 1m or a custom timeframe) THEN the system accepts the switch whenever any 30 lower-timeframe bars exist before the cut, even when those bars are years older than the cut, so the "lower timeframe data not available" notice never shows and the user sees one candle, a frozen chart or an endless loading state

1.10 WHEN a watchlist row is rendered at a narrow sidebar width THEN the fixed 70 px price and 56 px Chg% columns and the broker tag, which never shrinks, leave the ticker almost no width, so the ticker clips while the tag stays whole: the screenshots show "X." for XAUUSD·FXCM and "I" for USOIL·FXCM ("FXCM" is the longest tag, so FXCM rows clip worst). The layout model in exploration test E11, which counts the 2 px panel border and measures the FXCM tag at 34.7 px, gives the ticker 1.3 px at the 250 px minimum (only a sliver of "X" or "U" is painted), shows "X…" and "U…" at 272 px, and fits both tickers at the 304 px default (XAUUSD·FXCM is shown in full from about 301 px). The real sidebar width in the screenshots has not been measured yet and is checked in the live verification

1.11 WHEN the chart workspace is created at boot, on tab switch or on layout restore, or applies cloud-hydrated state, for a layout whose drawings sync is off or missing (for example Tab 4) THEN the new workspace reports drawings sync as inactive while the previous workspace's listener is still attached, and that listener turns Global Sync off by writing `nc_w2_global_drawings_v1 = '0'` for every chart and window on the Mac

1.12 WHEN the sync-all step later turns layout drawings sync back on THEN the system leaves Global Sync off

1.13 WHEN Global Sync is off while layout drawings sync and Cloud Sync work THEN the top-bar pill reads "Sync off", because its label reflects Global Sync only and its tooltip does not show layout drawings sync

1.14 WHEN an install's Global Sync key was set to '0' by this defect THEN the system keeps Global Sync off on every later launch, and nothing records whether a stored '0' came from the user or from the defect

1.15 WHEN the user exits Replay after forward history was marked exhausted (including the false exhaustion in 1.7) while the replay tape ends before the live edge THEN the system skips the live-tail reload, sets the revealed bars plus the remaining replay queue as the live series and starts live ticks on it, so after the exit the chart shows the replay tape with the live candle added after its last bar instead of the current live bars

1.16 WHEN the user switches the Replay timeframe away from W or M and back without a step, or makes a Replay cut on M THEN the system moves or misplaces the revealed end time: a 1W → 4H → 1W round trip moves it from Saturday 17:00 New York (2026-12-05T22:00Z, the W bar end) to Friday 17:00 New York (2026-12-04T22:00Z, the last 4H bar end), so the W bar becomes a partial bar; and an M cut ends each month bar 30 days after its open, so a January cut reveals D bars only through January 30 and a February cut reveals March 1–2. Round trips among intraday timeframes only (15m → 5m → 1m → 15m) keep the revealed end today

### Expected Behavior (Correct)

2.1 WHEN the Azure server answers a historical bars request whose cursor falls inside a trading hole, or whose stored rows at or before the cursor contain a trading hole THEN the system SHALL return only rows that connect to the cursor without a trading hole, SHALL fill the missing range from FXCM PriceHistoryAPI, and, when FXCM has no data for that range, SHALL return a no-data marker instead of rows from an older era

2.2 WHEN the server database holds enough rows for a historical cursor but those rows do not connect to the cursor THEN the system SHALL count only connected rows toward "enough" and SHALL request the missing range from FXCM PriceHistoryAPI before answering, within the existing ingestor queue and timeout limits

2.3 WHEN the Mac engine receives a history page from any server version, including the current unfixed VPS, that contains a trading hole or does not connect to the loaded series THEN the system SHALL cut the page at the first hole, keep only the part that connects, treat the cut as a no-data marker for that series for a bounded time (so the real bars can load once the server provides them), and SHALL NOT merge or save the disconnected part

2.4 WHEN the Mac engine loads saved back-history snapshots or range-cache entries that contain a trading hole (including those written by v.1.1.1.67 and earlier) THEN the system SHALL drop the disconnected part on read and SHALL NOT serve it to the chart, without the user clearing caches

2.5 WHEN the chart loads older history on first load or while scrolling left THEN the system SHALL append only bars that connect to the loaded series without a trading hole, SHALL stop requesting older pages for that series while a no-data marker is in effect, and SHALL keep the loaded bars, viewport and price scale unchanged

2.6 WHEN the system decides whether two adjacent bars of a series connect THEN it SHALL use one session-aware rule on every FXCM timeframe: FX/CFD weekend closures, the New York 17:00 daily break and exchange holidays SHALL connect; crypto CFDs SHALL count every hour as trading time; equity CFDs SHALL count only their session hours; D, W and M SHALL use calendar thresholds; and only a stretch of missing trading time above the trading-hole threshold SHALL count as a hole

2.7 WHEN a live update arrives on any broker THEN the system SHALL keep the forming candle's open fixed and set high = max, low = min, volume = max and close = the latest price the provider streams (the bid on FXCM), and the price badge SHALL show that close; the 3607.05 badge SHALL be checked against the latest XAUUSD bid and reported as a non-defect when it matches

2.8 WHEN a forward chunk during Replay comes back empty or times out THEN the system SHALL retry with bounded backoff, SHALL mark forward history exhausted only when the requested range reaches the live edge or the server returns a no-data answer for it, and stepping and autoplay SHALL keep advancing after the queued bars drain; after the last retry fails, the system SHALL pause playback with a notice the user can retry from

2.9 WHEN a Replay request to the Mac engine fails, times out or returns a non-ready phase THEN the system SHALL treat it as a failure of that Replay request only and SHALL NOT change the FXCM provider's global phase, other charts or live tick streaming, and exiting Replay SHALL restore the live bars and live tick streaming of the current symbol and timeframe in one step, with no frame that mixes replay bars and live bars

2.10 WHEN the user switches the Replay timeframe to a lower timeframe THEN the system SHALL accept the switch only if the lower timeframe has enough bars that connect to the cut without a trading hole, and otherwise SHALL keep the current timeframe and cut and show the TradingView-style "lower timeframe data not available" notice

2.11 WHEN the user switches Replay timeframes, including 1W↔4H↔1H↔15m↔5m↔1m round trips THEN the system SHALL return to exactly the same revealed end time after any round trip (zero drift), SHALL compute the cut on FXCM's New York 17:00 session grid so a cut near the daily rollover falls in the same trading day on every timeframe, SHALL keep bar spacing, right offset and scroll position, and stepping and autoplay SHALL continue smoothly from the cut (this is the expected behavior for 1.16)

2.12 WHEN a watchlist row is rendered in the narrow or the wide sidebar, in the light or the dark theme THEN the system SHALL show at least the full short ticker (for example XAUUSD, USOIL) before the broker tag shrinks or hides, SHALL keep the price and Chg% columns aligned with tabular-nums, and SHALL keep symbol icons crisp

2.13 WHEN the workspace boots, switches tab, restores a layout or applies cloud-hydrated state THEN the system SHALL NOT change `nc_w2_global_drawings_v1`; only an explicit user toggle of Global Sync SHALL change it, and a layout's drawings sync setting SHALL apply to that layout only

2.14 WHEN the sync-all step turns layout drawings sync on THEN the system SHALL keep Global Sync at the value the user last chose

2.15 WHEN the top bar renders the sync pill THEN its label, dot and tooltip SHALL show the real combined state of Global Sync, the current layout's drawings sync and Cloud Sync, SHALL NOT read "Sync off" while layout drawings sync or Cloud Sync is on, and SHALL update when any of the three changes in this tab, another tab or another window

2.16 WHEN the fixed build first starts on an install whose `nc_w2_global_drawings_v1` is '0' and no explicit user toggle has been recorded THEN the system SHALL set the key to '1' once and record in a new, separate marker key that the repair ran, without renaming the existing key or changing its value format; from then on every explicit Global Sync toggle SHALL be recorded so the repair never runs again and never overrides a user choice

2.17 WHEN the user exits Replay while the replay tape ends before the live edge THEN the system SHALL reload the live tail of the current symbol and timeframe before it starts live ticks, whatever the forward-exhausted state, and SHALL fall back to the replay tape only when the live-tail request returns no bars

### Unchanged Behavior (Regression Prevention)

3.1 WHEN FXCM history connects without a trading hole THEN the system SHALL CONTINUE TO serve, merge, cache and display it unchanged, including official OHLCV and any real price gap FXCM itself reports (for example the BTCUSD crypto CFD weekend gap 45963.6 → 46356.3)

3.2 WHEN adjacent bars are separated by a weekend closure, the New York 17:00 daily break, an exchange holiday or an equity CFD off-session period THEN the system SHALL CONTINUE TO show them as adjacent candles, with no cut, no no-data marker and no extra history request

3.3 WHEN the server stores FXCM bars THEN the system SHALL CONTINUE TO keep the existing `bars` table schema and SHALL keep older-era rows in the database (they are real FXCM bars); the fix changes which rows are served, not which rows are stored

3.4 WHEN a live series is requested (cursor `to` = 0) THEN the server SHALL CONTINUE TO use the current db / stale-while-revalidate / sync serve modes and background refresh rules

3.5 WHEN live ticks update FXCM candles THEN the system SHALL CONTINUE TO keep the guarantees of the fxcm-candle-sync-lag spec: monotonic live candles, the New York 17:00 grid for 2H and 4H, provisional-bar handling, and the SSE tick stream with `: ping` keepalive and HTTPS polling fallback

3.6 WHEN an older Mac build requests history from the fixed server THEN the server SHALL CONTINUE TO answer in the existing response format, so the no-data marker is an added field that older builds can ignore

3.7 WHEN Replay is started, stepped, autoplayed or exited on one timeframe with connected history, or switched to a timeframe whose bars connect to the cut THEN the system SHALL CONTINUE TO behave as today, and while Replay is active live patches, confirmations and heals SHALL CONTINUE TO leave the replay series untouched

3.8 WHEN a chart uses a non-FXCM provider (cTrader brokers such as Pepperstone, IC Markets and BlackBull, India providers, Binance and other crypto providers) THEN the system SHALL CONTINUE TO load, page, update and replay its candles as today, unless the live-candle check in 2.7 finds a defect on that provider

3.9 WHEN the watchlist is used THEN the system SHALL CONTINUE TO support row click, Enter and Space selection, flag cycling, the hover remove button, the right-click menu, column sorting and the active-row highlight, and SHALL CONTINUE TO show the same price and Chg% values and up/down colors

3.10 WHEN the user explicitly toggles Global Sync or a layout's drawings sync THEN the system SHALL CONTINUE TO apply and save the choice and share it across tabs and windows, and drawings, tombstones and cloud upload SHALL CONTINUE TO use `nc_w2_global_drawings_v1`, `nc_w2_drawing_tombstones_v1` and `w2-drawing-upload-at` with their current names and value formats (the only addition is the repair marker in 2.16)

3.11 WHEN the user zooms, pans or scrolls a chart THEN the system SHALL CONTINUE TO hold 60 FPS, and `chart/scroll-physics.js` SHALL CONTINUE TO be untouched (it is SHA-256 locked in `build.mjs`)

3.12 WHEN credentials are involved (azure.key, FEED_KEY, FXCM credentials, Supabase tokens, `noobchart_sb_auth_v1`) THEN the system SHALL CONTINUE TO keep them out of the WebView, logs, cache files, API responses and commits; tests SHALL CONTINUE TO avoid real key files and network connections by using `desktop/tests/helpers/fxcm-harness.mjs` and `stage-server.mjs`; and any live gap-scan diagnostic SHALL go through the loopback-only engine route `GET /fxcm-diag`, which, like `/fxcm-status`, needs no key, rejects any request with an `Origin` header or a cross-site fetch, starts at most one scan per 10 s, bounds each scan and returns summaries without bars, URLs or keys, so the probe never reads azure.key itself

3.13 WHEN the fix is deployed THEN the system SHALL CONTINUE TO stay off Vercel and off `noobchart-my` (172.197.220.58); the live Azure FXCM VPS SHALL change only after explicit user approval, a database backup and a dry run; and the Mac-side gap cut (2.3, 2.4) SHALL protect the chart before the VPS is redeployed

3.14 WHEN the checks run THEN `node --test desktop/tests/*.test.mjs` SHALL CONTINUE TO report 0 failures (baseline 227/227 passing), `npm run lint` SHALL CONTINUE TO report 0 errors (baseline: 7 pre-existing warnings), and `npm run typecheck` issues that existed before the fix SHALL be reported separately from new ones
