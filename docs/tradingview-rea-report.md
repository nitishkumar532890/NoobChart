# TradingView India (`https://in.tradingview.com/`) — REA Reverse Engineering Report

Generated using **REA (`rea@6.10.1`)** via `capture_browser_scenario`, `inspect_web_page`, `analyze_web_bundle`, `discover_webmcp_tools`, `export_web_scripts`, `export_environment_bundle`, `analyze_javascript_application`, and `export_evidence_bundle`.

## 1. Saved Files in This Folder

| File / Directory | Description |
|---|---|
| `evidence_bundle.json` | Complete deterministic REA Evidence bundle (21 records, ~164 MB) |
| `full_capture_record.json` | Full `capture_browser_scenario` Evidence (487 transactions, 2,533 events, 0 dropped) |
| `inspect_web_page.json` | Passive CDP `inspect_web_page` capture (`target_id: 4E29B2DBEC2E051FAF85B992E2335942`) |
| `all_scripts/` | All **143/143** exported runtime JS bundles + SHA-256 `manifest.json` |
| `exported_scripts/` | **14/14** inline HTML `<script>` sources + `manifest.json` |
| `api_payloads.json` | Decoded HTTP request & response payloads for fetch/XHR/API calls (22 calls) |
| `all_requests.json` | Flat inventory of all 487 HTTP requests (`method`, `resource_type`, `url`, `status`) |
| `websocket_frames.json` | Raw WebSocket open/sent/received events (90 events) |
| `websocket_decoded.json` | Parsed `~m~<len>~m~` Socket.IO / Chart & Quote protocol messages |
| `dom.html` | Final rendered DOM (`1,099,445` bytes) |
| `accessibility.txt` | Accessibility tree snapshot (`95,341` bytes) |
| `screenshot.png` | Page screenshot (`390,708` bytes, 1280×720) |
| `storage.json` | Redacted/hashed cookies & `localStorage` key inventory |
| `console_logs.json` | Browser console messages recorded during capture (7 entries) |
| `inline_js_analysis.json` | Static JS analysis summary for the 14 inline scripts |
| `agent-env/` | Exported REA `AgentEnv` bundle (`tradingview-in`) |

---

## 2. Frontend Architecture & Build Metadata

Observed from inline bootstrap scripts (`exported_scripts/files/isolated/source-1-*.js`, `source-3-*.js`, `source-12-*.js`, `source-14-*.js`) and `all_scripts/manifest.json`:

- **Environment & Build:** `environment = "battle"`, `window.BUILD_TIME = "2026-11-27T19:46:09"`, `__initialEnabledFeaturesets` includes `'tv_production'`.
- **Bundler:** Webpack 5 (`runtime.b56d238530b430fb6cbe.js`, 211,628 bytes) loading hashed feature chunks from `https://static.tradingview.com/static/bundles/`.
- **WebMCP:** `discover_webmcp_tools` observed `status: "available"` with `0` page-declared WebMCP tools.
- **Core Feature Bundles Captured (selected from 143 bundles):**
  - `runtime.b56d238530b430fb6cbe.js` (211,628 B) — Webpack runtime & chunk manifest
  - `toast-layer.249af98ff543e7dc8af0.js` (142,899 B) & `toast-manager.f2e04b46ecac24e59ea2.js` (2,676 B)
  - `main_page.b6b7e8b02162d718c4f3.js` (92,522 B) & `main_page_blackfriday.27e0589a751e141d53aa.js` (27,235 B)
  - `series-chart-base.9c3d6a5b7ce2d9e3cc30.js` (60,755 B)
  - `alerts-notifications.478880a7b22555c84709.js` (57,652 B) & `alerts-error-presenter.45f619e045d699bbd573.js` (3,586 B)
  - `ticker-card-with-chart-content.94c0f294ef9daa07d85f.js` (30,935 B) & `symbol-overview-chart-content.830865bca054860d5ec9.js` (30,739 B)
  - `conversion.266b38b856a7b6e2529b.js` (28,305 B)
  - `lightweight-chart-price-time-tooltip.73e4450afe470d8c0026.js` (23,219 B)
  - `pushstream-multiplexer.073383ef26ec68c0cae9.js` (22,006 B)
  - `chart-events-service.35347795128b70c12e29.js` (19,932 B)
  - `calendar-list-widgets.c17737c8b1d292bceb1f.js` (18,593 B)
  - `snowplow-tracker.d9248782368b8e8b4af0.js` (16,710 B)
  - `economic-calendar.73150a0c00e1d0299425.js` (16,443 B) & `ipo-calendar.d1abd2743e54467cf696.js` (4,752 B)
  - `chart-header-market-status.de3499c050a3c5fe97a2.js` (15,584 B)
  - `symbols-curve-chart.dea52b57ca7fdfc0244a.js` (14,040 B)
  - `mini-chart-symbol-data.e8ae2861bfae7618462a.js` (9,993 B) & `mini-chart-bar-builder.8719f0a1acce2db2229b.js` (2,191 B)
  - `get-symbol-performance-data.9301c49c4a221ab86ba7.js` (1,887 B) & `scanner-deps.889d9e9528762c356194.js` (1,619 B)

Static AST analysis (`analyze_javascript_application` on 9 core bundles: 40,181 AST nodes, 123 recovered Webpack modules, 959 findings) and `analyze_web_bundle` on inline scripts additionally recovered navigation routes including `/black-friday/`, `/bond-screener/`, `/brokers/`, `/markets/corporate-bonds/rates-fixed-coupon/`, `/markets/cryptocurrencies/prices-all/`, `/markets/futures/quotes-all/`, `/markets/indices/quotes-major/`, `/widget-docs/widgets/calendars/economic-calendar/`, and `/yield-curves/`.

---

## 3. Service Hosts & Endpoints Discovered

### A. Configured Service Map (`window.*` globals in `source-1` & `source-14`)
- **WebSockets:** `data.tradingview.com` (`WEBSOCKET_HOST`), `prodata.tradingview.com` (`WEBSOCKET_PRO_HOST`), `history-data.tradingview.com` (`WEBSOCKET_HOST_FOR_DEEP_BACKTESTING`), `wss://pushstream.tradingview.com` (`PUSHSTREAM_URL`)
- **Market Data & Screeners:** `https://scanner.tradingview.com` (`SCREENER_HOST`, `EARNINGS_CALENDAR_URL`), `https://pine-screener.tradingview.com`, `https://screener-storage.tradingview.com/screener-storage`, `https://screener-facade.tradingview.com/screener-facade`, `symbol-search.tradingview.com` (`SS_HOST`)
- **News & Calendars:** `https://news-mediator.tradingview.com`, `https://notifications.tradingview.com/news/channel`, `https://economic-calendar.tradingview.com/`, `https://economic-indicators.tradingview.com/`, `https://chartevents-reuters.tradingview.com/`
- **Options, Portfolio, Pine & AI:** `https://options-charting.tradingview.com`, `https://options-storage.tradingview.com`, `https://options-spread-explorer.tradingview.com`, `https://portfolio.tradingview.com/portfolio/v1`, `https://pine-facade.tradingview.com/pine-facade`, `https://ai-copilot.tradingview.com`
- **Assets & Telemetry:** `https://static.tradingview.com`, `https://s3.tradingview.com`, `https://s3-symbol-logo.tradingview.com`, `https://tradingview-user-uploads.b-cdn.net`, `https://telemetry.tradingview.com/*`, `https://snowplow-pixel.tradingview.com`

### B. Observed Runtime HTTP/API Calls (`api_payloads.json`)
1. `POST https://in.tradingview.com/check_language/` → `{"country_code":"in","region_code":"","locale":"in","is_in_european_union":false}`
2. `GET https://news-mediator.tradingview.com/public/news-flow/v2/news?...` (5 calls for top stories, India stocks overview, crypto, futures, forex) → JSON `{ "items": [ { id, title, published, urgency, link, paywall, relatedSymbols, ... } ] }`
3. `GET https://scanner.tradingview.com/symbol?symbol=...&fields=...&no_404=true&label-product=symbols-performance` (`CRYPTOCAP:TOTAL`, `FX_IDC:USDINR`) → JSON performance metrics (`Perf.5D`, `Perf.W`, `Perf.1M`, `Perf.3M`, `Perf.6M`, `Perf.YTD`, `Perf.Y`, `Perf.5Y`, `Perf.10Y`, `Perf.All`, etc.)
4. `POST https://scanner.tradingview.com/india/scan?label-product=markets-earnings` (3 calls) → JSON `{ columns, filter }` query returning `{ totalCount, data: [{ s, d: [...] }] }` (e.g., `NSE:ENRIN`, `NSE:AGSTRA`)
5. `POST https://scanner.tradingview.com/global/scan?label-product=calendar-ipo` (2 calls) → IPO scan returning `{ totalCount, data }` (e.g., `NSE:WATRANA`)
6. `GET https://economic-calendar.tradingview.com/events?from=...&to=...` → `1,074,144` B JSON `{ status: "ok", result: [...] }`
7. `POST https://snowplow-pixel.tradingview.com/com.tradingview/track` → Snowplow `payload_data/jsonschema/1-0-4` page-view tracking

---

## 4. Real-Time WebSocket Protocols (`websocket_decoded.json`)

Two live WebSocket connections opened on page load:
1. **`wss://data.tradingview.com/socket.io/websocket?from=&date=2026-11-27T19%3A46%3A09&auth=sessionid`**
   - **Framing:** Length-prefixed `~m~<byte_length>~m~<json_payload>`
   - **Server handshake:** `{ session_id, timestamp, timestampMs, release: "release_210-28", studies_metadata_hash, auth_scheme_vsn: 2, protocol: "json", via, javastudies }`
   - **Client methods observed:** `set_data_quality` (`["low"]`), `set_auth_token` (`["unauthorized_user_token"]`), `set_locale` (`["en","IN"]`), `quote_create_session`, `quote_set_fields`, `quote_add_symbols`, `quote_fast_symbols`, `quote_remove_symbols`, `chart_create_session`, `set_future_tickmarks_mode`, `resolve_symbol`, `create_series`, `modify_series`, `switch_timezone`, `remove_series`, `chart_delete_session`
   - **Server methods observed:** `qsd` (quote symbol data), `quote_completed`, `symbol_resolved`, `series_loading`, `timescale_update`, `du` (data update OHLCV bars), `series_timeframe`, `series_completed`, `series_deleted`
   - **Sample subscribed symbols:** `NSE:NIFTY`, `BSE:SENSEX`, `SP:SPX`, `NASDAQ:NDX`, `TVC:NI225`, `SSE:000001`, `FTSE:UKX`, `BITSTAMP:BTCUSD`, `BITSTAMP:ETHUSD`, `CRYPTOCAP:TOTAL`, `CRYPTOCAP:BTC.D`, `CRYPTOCAP:ETH.D`, `FX_IDC:USDINR`, `NYMEX:CL1!`, `NYMEX:NG1!`, `COMEX:GC1!`, `COMEX:HG1!`, `TVC:US01MY`–`TVC:US30Y`
2. **`wss://pushstream.tradingview.com/message-pipe-ws/public`**
   - Opened for public push notifications/updates (`pushstream-multiplexer`).

---

## 5. Client Storage (`storage.json`)

- **Cookies (hashed values in Evidence):** `cookiePrivacyPreferenceBannerProduction`, `cookiesSettings`, `_ga`, `_ga_YVVRYGL0E0`, `_sp_id.cf1a`, `_gcl_au`, `g_state`
- **`localStorage` keys:** `snowplowOutQueue_tv_cf`, `_gcl_ls`, `tvlocalstorage.available`, `featuretoggle_seed`, `first_visit_time`
- **`sessionStorage`:** empty at capture time.

---

## 6. Limitations & Scope Notes

- Capture reflects an unauthenticated public landing load of `https://in.tradingview.com/` (`unauthorized_user_token`); authenticated user endpoints, interactive chart workspace (`/chart/`), and unvisited pages remain outside this capture.
- Static JS analysis (`analyze_javascript_application`) was scoped to 9 core feature bundles (leaving 134 remaining bundles, mostly i18n `en.*.js`, numeric chunks, and third-party ad/analytics scripts, unparsed in the AST pass; all 143 raw `.js` files are exported in `all_scripts/`).
- `AgentEnv` (`agent-env/`) recorded 0 replayable REST read/write tools (`tools: 0`) because TradingView's primary market feed runs over WebSockets (`wss://data.tradingview.com`) and third-party/scanner endpoints (`excluded_groups: 370`).
