# NoobChart Worker 2 for Intel Mac · v.1.1.1.24

## Charting

Open Symbol Search and select **FXCM** next to BlackBull. **View → Browse FXCM Symbols…** opens the same filter. Scroll for more instruments. Select a row to load the broker's candles. During a scheduled closure the moon icon shows **Market Closed** on hover. The chart uses the cTrader session calendar with a weekday session for FXCM crypto CFDs. Holiday hours, individual stock exchanges and exact intraday breaks may differ from this estimate. Offline and delayed quotes are flagged separately. Only fresh broker bids update live bars.

The Azure FXCM demo service supplies symbols, ticks and bars. No order API is available. The desktop no longer needs a local JVM. The shared cTrader service and the Vercel deployment are unchanged. Matching legacy charts reopen on the FXCM feed. Unmatched instruments need a new selection. Original drawings and broker keys have not been remapped.

## Browser login

**File → Sign In via Browser…** opens login in the default browser. Complete Google sign-in in that tab within five minutes. Keep the Worker 2 chart open until the session is accepted. The browser retains the PKCE verifier in tab storage, exchanges the code once and posts the session to a one-use loopback endpoint. Workspace sync runs in the chart. The browser bundle excludes the account-change reload that interrupted the callback during testing.

## Operations

- Branch worker2/charting contains this release. Branch archive/worker2-mt5-v1.1.1.23 and ../NoobChart-Worker2-MT5.bundle contain the previous integration and standalone demo script without an activation file. The demo test is disarmed and its monitor paused.
- This Mac uses a user-only key under ~/Library/Application Support/NoobChart-Worker2/FXCM/cloud.key. The ZIP excludes that key and broker credentials. Another Mac needs separate pairing.
- On the Azure VM, noobchart-fxcm.service runs from /opt/noobchart-fxcm with a private Java 8 runtime and the FXCM Java SDK. Root-only files in /etc/noobchart-fxcm supply demo and key through systemd credentials. Java reads the demo login over stdin. A password change requires updating the VM credential and restarting only this service. The previous local Keychain item is unused.
- Nginx routes the exact authenticated /api/fxcm/market path to loopback port 45124. Anonymous requests receive HTTP 403. The server keeps a bounded in-memory cache and requests older snapshots from FXCM. It supports 12 symbols per tick query and 50 concurrent upstream subscriptions. History availability varies by instrument.
- Run `node --test desktop/tests/*.test.mjs` and `bash desktop/build-mac-app.sh` from the project root. To update browser assets run `node desktop/build-login.mjs` with esbuild and Supabase JS installed. The app requires Node on the Mac and is ad-hoc signed.

## Checks

The installed adapter returned 566 symbols and 300 BTCUSD four-hour bars. An isolated WebKit chart loaded all 566 search rows, switched from BTCUSD to EURUSD and showed the closed-market indicator. Older EURUSD pages and short US30 and AAPL.US history pages were checked. Ten tests passed. Google redirects were checked with an unauthenticated callback and a simulated browser session. Interactive Google consent and market-open live ticks remain unverified.
