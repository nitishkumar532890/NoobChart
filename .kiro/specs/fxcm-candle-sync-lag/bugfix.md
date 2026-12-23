# Bugfix Requirements Document

## Introduction

NoobChart FXCM charts (macOS app v.1.1.1.66 + Azure FXCM VPS) sometimes show candles that differ from the original FXCM data (fake gap-up/gap-down opens, extra candles, candles that change after reload), and the chart does not feel smooth. Evidence collected on 22 Dec 2026 against HEAD `b7b90ff` and the live Azure feed:

- Official FXCM bars open at the previous bar's close in nearly every sample checked (1m, 5m, 15m, 30m, 1h, 2h, 4h and D for XAUUSD, EURUSD, USOIL and NAS100, including across the weekend and the daily CFD break). The exceptions are official too and must be kept: NAS100 15m/1h differences of 0.01–0.05 and a real weekend gap on the BTCUSD crypto CFD (45963.6 → 46356.3).
- The server's 4H series for XAUUSD, EURUSD and USOIL contains an extra volume-0 candle at 22 Dec 16:00 UTC between the real 14:00 and 18:00 candles. On XAUUSD it opens +0.23 away from the 14:00 close and the 18:00 candle then opens −1.91 away from it.
- USOIL 1m has a volume-0 candle at 22 Dec 18:22 UTC whose open is 0.005 away from the previous close.
- The Mac (MacBookPro16,1, i7-9750H, 16 GB, 2x Retina) runs macOS Low Power Mode on AC power, so the app runs the "lite" device tier.
- Cold timeframe loads from the Azure API took 0.66–1.6 s; warm loads took about 0.24 s.

Terms used below:

- **Official bar**: a bar delivered by FXCM PriceHistoryAPI. These always have volume > 0.
- **Provisional bar**: a bar built from live ticks by the server or the Mac client before FXCM confirms it. These have volume 0 on the server.

Scope confirmed by the user at the bugfix checkpoint: fix every lag source listed below; keep chart quality full under Low Power Mode (Low Power Mode may only reduce background prefetch and cache budgets); include the Azure server fix, with database backup, cleanup of fake rows and redeploy. Any command that changes the Azure VM is run only after the user approves it at implementation time.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the Azure server builds a live 2h or 4h candle from ticks THEN the system places it on a UTC-midnight grid instead of FXCM's New York 17:00 session grid, creating an extra volume-0 candle (for example 4H at 16:00 UTC between the real 14:00 and 18:00 candles) that is saved permanently in the SQLite candle database and drawn as a gap-up/gap-down candle

1.2 WHEN FXCM revises the close of a bar after the server has already started the next provisional bar from ticks THEN the system serves that provisional bar with an open that no longer equals the previous close (for example USOIL 1m at 18:22 UTC, gap 0.005)

1.3 WHEN the Mac engine heals a stale series from lower-timeframe bars THEN the system aggregates 2h and 4h on UTC boundaries (candles at the wrong times), and when it replaces the series with the aggregated window it can keep a first candle built from only part of its period (wrong open on the left edge)

1.4 WHEN the Mac client starts a live candle from an observed bid after a delayed history tail, or starts a custom-timeframe candle whose bucket does not directly follow the previous one THEN the system opens it at the current bid instead of the previous close and draws an artificial gap

1.5 WHEN FXCM confirms a closed candle whose values differ from the live-built one THEN the system keeps the next live candle's old open (a gap between the two), and on native timeframes other than 1m (5m, 15m, 30m, 1h, 2h, 4h, D, W, M) the correction is silently dropped, so the live chart differs from the same chart after reload

1.6 WHEN a live reconcile receives a provisional (volume-0) server bar THEN the system can adopt or keep an open that does not equal the previous official close (the 0.5% "small noise" and 30% open rules)

1.7 WHEN an open-ended history response contains provisional closed bars THEN the Mac engine stores them as confirmed history in RAM and on disk, and the chart keeps showing them while scrolling left or after reload instead of the FXCM originals

1.8 WHEN the stale-tail self-heal succeeds THEN the system replaces the whole chart series with the latest 300 bars and resets the viewport, dropping already loaded history and jumping the view

1.9 WHEN macOS Low Power Mode is on, the thermal state is serious or critical, or the gesture watchdog reports slow frames THEN the system lowers foreground chart quality: tick polling about every 500 ms, canvas capped at 1.5x DPR on a 2x Retina display, smooth scroll animation off and indicator updates throttled to 180 ms

1.10 WHEN a 1m chart is open and the clock is within 4 s of a minute boundary THEN the system polls ticks every 10 ms, producing a burst of native bridge calls and Azure HTTPS requests every minute

1.11 WHEN a closed candle is corrected on 1m or on a custom timeframe THEN the system re-sets the full bar series and immediately re-runs every indicator with a history cause, also during pan or zoom, which causes a stutter at candle close

1.12 WHEN the chart polls ticks THEN each poll waits for a new HTTPS round trip from the Mac engine to Azure (about 80 ms, about 290 ms on a new connection) even though the server already offers an authenticated tick stream, so live prices trail the feed

1.13 WHEN a timeframe or symbol whose server-side series was last refreshed more than 180 s ago is opened THEN the server waits for a synchronous PriceHistoryAPI call (measured 0.66–1.6 s) before answering, even when live ticks have kept that series current

### Expected Behavior (Correct)

2.1 WHEN the Azure server builds a live 2h or 4h candle from ticks THEN the system SHALL place it on FXCM's New York 17:00 session grid (22:00 UTC in winter, 21:00 UTC in summer) so that it has the same timestamp as the FXCM bar for that period, and SHALL NOT create any extra candle

2.2 WHEN the server serves a provisional bar THEN the system SHALL set its open to the previous bar's close (the value FXCM itself uses in almost every case) and widen its high and low to include that open, until the official bar replaces it

2.3 WHEN the Mac engine heals a stale series from lower-timeframe bars THEN the system SHALL aggregate on the same New York 17:00 session grid as FXCM and SHALL drop a leading candle whose period the lower-timeframe window covers only partially

2.4 WHEN the Mac client starts any live FXCM candle (native rollover, observed bid or custom-timeframe bucket) THEN the system SHALL open it at the previous candle's close, include the current bid in its high and low, and mark it provisional until FXCM confirms it

2.5 WHEN FXCM confirms a closed candle that differs from the displayed one on any timeframe THEN the system SHALL replace that candle with the official values in place and, while the following candle is still provisional, SHALL set that candle's open to the confirmed close, keeping the viewport, price scale and loaded history unchanged

2.6 WHEN a live reconcile receives a server bar THEN the system SHALL take the open from that bar only if it is official (volume > 0), and otherwise SHALL use the previous official close

2.7 WHEN an open-ended history response contains provisional closed bars THEN the Mac engine SHALL NOT store them as confirmed history, and the client SHALL request those bars again shortly afterwards (with bounded retries) and patch them in place with the official values once FXCM confirms them

2.8 WHEN the stale-tail self-heal succeeds THEN the system SHALL keep the viewport (bar spacing and right offset), SHALL merge the fresh bars into the loaded series and keep the older history when the two connect without a missing trading gap, and otherwise SHALL replace only the disconnected stale part and reload older history backward from the fresh bars before committing the series

2.9 WHEN Low Power Mode, thermal pressure or slow-frame detection is active THEN the system SHALL keep the hardware tier's foreground quality (tick cadence, native DPR up to the hardware cap, smooth scroll, indicator flush interval) and SHALL reduce only background budgets (adjacent prefetch, warm delay, bar memo, retained bars, backfill target, engine cache entries and hidden-tab polling)

2.10 WHEN a 1m chart is open around a minute boundary THEN the system SHALL keep the same tick polling cadence as at any other time, with no 10 ms bursts

2.11 WHEN a closed candle is corrected THEN the system SHALL apply the correction without a full indicator re-run in the same frame, SHALL defer and coalesce the indicator refresh to idle time, and SHALL NOT apply either while a pan or zoom gesture is active

2.12 WHEN the Mac engine has a healthy connection to the Azure tick stream THEN the system SHALL answer tick polls from its local tick buffer in the existing response format, and SHALL fall back to HTTPS polling when the stream is down or silent

2.13 WHEN a live series is requested and the server has kept it current with live ticks THEN the server SHALL answer from its database immediately and refresh from PriceHistoryAPI in the background

### Unchanged Behavior (Regression Prevention)

3.1 WHEN FXCM delivers official bars (volume > 0) THEN the system SHALL CONTINUE TO serve and display their OHLCV unchanged, including any real gap that FXCM itself reports

3.2 WHEN bars are built or aggregated for 1m, 2m, 3m, 5m, 15m, 30m or 1h THEN the system SHALL CONTINUE TO use the current bucket timestamps

3.3 WHEN D, W or M bars are built, repaired or aggregated THEN the system SHALL CONTINUE TO use the current calendar bucketing and month-gap repair

3.4 WHEN a live tick updates the forming candle THEN the system SHALL CONTINUE TO update it monotonically (high = max, low = min, volume = max, newest tick close kept) on both the Mac client and the server

3.5 WHEN corrupted spikes, flat echo stubs or weekend phantom stubs arrive THEN the system SHALL CONTINUE TO filter them as today

3.6 WHEN Replay is active THEN the system SHALL CONTINUE TO leave the replay series untouched, with no live patches, confirmations or heals

3.7 WHEN a chart uses a non-FXCM provider (Binance, Pepperstone, IC Markets, BlackBull, India and others) THEN the system SHALL CONTINUE TO load, update and correct its candles as today (only the device tier change in 2.9 applies to all charts)

3.8 WHEN equity CFDs (.US, .EXT, .DE and the other equity suffixes) are charted THEN the system SHALL CONTINUE TO exclude them from stale-tail, open-continuity and provisional-bar handling

3.9 WHEN the tick stream is unavailable THEN the system SHALL CONTINUE TO poll ticks over HTTPS with the same response format and seq semantics

3.10 WHEN the user switches timeframe or symbol THEN the system SHALL CONTINUE TO preserve bar spacing, right offset and manual price scale as today

3.11 WHEN the hardware itself is lite class (6 GB RAM or less, 4 cores or less, or a slow canvas probe) THEN the system SHALL CONTINUE TO use the lite foreground settings

3.12 WHEN credentials are used (azure.key, FEED_KEY, FXCM credentials, auth tokens) THEN the system SHALL CONTINUE TO keep them out of the WebView, logs, cache files and API responses, with the tick stream authenticated only from the Mac engine using the existing bearer key

3.13 WHEN the existing test suite runs THEN it SHALL CONTINUE TO pass, except for cases that encode the removed 10 ms cadence, which keep their OHLC assertions with the new cadence, and `chart/scroll-physics.js` and the drawing/cloud-sync storage keys SHALL CONTINUE TO be untouched
