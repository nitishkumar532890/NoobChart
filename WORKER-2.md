# NoobChart Worker 2 · v.1.1.1.23

Intel Mac test build, 20 December 2026. Applications mein **NoobChart Worker 2.app** alag install hai. Iska apna bundle ID `com.noobchart.desktop.worker2` aur local port `45112` hai. Worker 1 ke source, app aur original MT5 bridge files mein koi edit nahi hua. Existing broker terminal ka shared data format compatible rakha hai.

## FXCM Demo · 21 December 2026

Is Mac par v.1.1.1.23 install hai. Purani khuli window restart nahi ki gayi. Us process ke exit tak temporary read-only FXCM worker chalta hai. Next regular launch par naya Mac engine FXCM ko start karega. **FXCM** button se search kholein aur **FXCM:EURUSD**, **FXCM:XAUUSD** ya **FXCM:BTCUSD** select karein. Trade panel sirf MT5 ke liye hai. FXCM ke liye order submission implement nahi kiya.

FXCM Trading Station demo credentials ek local macOS Keychain item mein hain. Item service `com.noobchart.desktop.worker2.fxcm.demo` hai. User-specific helper, [FXCM Java API](https://github.com/fxcm/JavaAPI) aur private Java runtime is Mac ke `~/Library/Application Support/NoobChart-Worker2/FXCM` mein hain. Kisi dusre Mac par app ZIP akeli FXCM enable nahi karti. Credentials ZIP ya project mein include nahi hain. App band karke Keychain Access se isi service ka item delete karna saved demo login hata deta hai.

Actual SDK login, 566 instruments, EUR/USD, XAU/USD aur BTC/USD snapshots aur 300 M1 bars per pair verify hue. Hidden test mein new chart provider ko local FXCM feed ke saath test relay se joda. BTCUSD ke 300 four-hour bars load hue. 21 offline tests pass hue. Fresh streaming updates during an open market aur installed app ka cold launch abhi verify nahi hue. Price history 300 bars per native request tak hai. 2m aur 3m M1 data se bante hain. Simultaneous watches 50 instruments tak limited hain.

## 20 December 2026 · BTCUSD check (v.1.1.1.22)

20:28 IST par MT5 bridge connected tha, aur trading permissions enabled thi. BTCUSD ka latest quote Saturday 19 December, 03:29:59 IST ka mila. Latest M1 candle ka open 03:29 IST aur 4h candle ka open Friday 23:30 IST tha. M1 aur 4h history, direct quote aur ticket mein fresh price nahi tha. [OANDA](https://www.oanda.com/bvi-en/cfds/cryptocurrencies/) weekend crypto advertise karta hai. Is demo feed ki actual availability account ke quotes par depend karti hai.

MT5 M1 history mein 25 October se 13 December tak 8 consecutive Sundays par Friday 21:59 UTC ke baad agla bar Sunday 22:00 UTC par mila. Is pattern ke basis par agla estimate 21 December 03:30 IST hai. Trade panel same demo account ke 3 recent weekends verify karke estimate dikhata hai. Is estimate se order kabhi unlock nahi hota.

- **Sync MT5** ke baad agar bridge active hai lekin latest price purana hai toh **No new tick** dikhega. Manual instrument selection par bhi subscription request hoti hai. Chart aur ticket par price freshness ki threshold 10 seconds hai. Actual ticket ke liye MT5 ki permission aur fresh Bid/Ask bhi chahiye.
- Sell ya Buy se side choose hoti hai. BTCUSD ke liye **Use min 0.001** select karein ya khud valid lots enter karein. Volume aur fresh price ki requirements form mein alag dikhengi. Manual order stale quote par queue nahi hota. Fresh tick aur valid inputs ke baad **Review** aur phir MT5 confirmation chahiye. Pehle se authorized one-time demo test alag hai.
- 19 Node tests aur Swift guards pass hue. Isolated 4h WebView mein real broker history ke baad simulated ticks par new bar aur same-bar update verify hua. Temporary test folder mein dummy ticket validation, Sell side, volume, quote, duplicate aur stale rejection verify hue. Koi extra order terminal ko nahi bheja. Broker fill aur real tick ka end-to-end verification pending hai.

## Trade aur live sync

Chart tabs ke top right mein **Sync MT5** aur **Trade** buttons hain. Pehli baar Trade dock khula rahega. **⇧⌘T** se dock hide ya show kar sakte hain. Yeh chart ki width adjust karta hai. Order form ka layout [Exness Terminal trading guide](https://get.exness.help/hc/en-us/articles/360013671560-Exness-Terminal-Trading-guide) se inspired hai.

- **New order** mein MT5 chart ke saath instrument change hota hai aur purana draft clear hota hai. Search se instrument manually choose karne par ticket usi par rahega. **Follow chart** se wapas current MT5 pair par aayein. Non-MT5 symbols ke liye broker pair khud select karein. Order se pehle account aur symbol dono verify karein.
- **Sell / Buy** se side select hoti hai. Market, Limit, Stop, entry price, volume stepper, broker minimum, SL aur TP available hain. **Review** ke baad MT5 mein confirmation zaroori hai. **Positions** aur **Pending** tabs account ki lists dikhate hain. Close, modify ya cancel MT5 mein karein.
- **Sync MT5** se connection aur visible chart subscriptions refresh hote hain. Bridge acknowledgement ke baad bhi instrument ka fresh tick alag se check hota hai. **Waiting for ticks** ka matlab naya quote abhi nahi mila. **Live** ek recent MT5 price indicate karta hai. Trade ke liye stricter 10-second quote check aur broker permissions chahiye.
- XAUUSD.sml par **Market closed** aur local expected opening time [OANDA regular hours](https://www.oanda.com/bvi-en/cfds/hours-of-operation/) se aate hain. Holidays aur account-specific breaks alag ho sakte hain. 20 December 2026 ko 19:45 IST ke baad bhi latest gold tick 18 December 21:58:59 UTC tha. Regular reopen Monday 21 December 04:35 IST hai. BTCUSD ke regular hours open the, lekin direct terminal quote aur history Friday tak hi mile.
- Chart restore par missing subscription repair hota hai. Healthy subscription ko short tab switch par duplicate request nahi jaati. Pan aur zoom ke dauran history checks postpone hote hain. Tick updates chalte rehte hain. Naye tick ke bina blank minutes fabricate nahi hote.

## Demo test ka status

20 December ko MT5 ke demo server ne BTCUSD ke quote aur trading sessions open dikhaye. Terminal synced tha. Latest direct tick aur CopyTicks history dono mein 18 December 2026, 21:59:59 UTC ka quote mila. Last bid 45,966.00 tha. Candle close aur last bid alag ho sakte hain. Stale chart mein label aur timestamp check karein. Alternate exchange se candles inject nahi hoti hain.

Is Mac par sirf selected demo account ke liye ek local one-time test armed hai. Do fresh BTCUSD ticks aur valid broker checks ke baad 0.001 lot Buy, phir sirf isi position ko immediately close karne ka attempt hoga. Existing BTCUSD order/position, account change, real account aur minimum size change par test skip hota hai. Koi automatic second Buy nahi hoga. Buy acknowledgment, matching position visible hone ka time, close acknowledgment aur round trip local MT5 script se measure honge. Inmein Mac ticket ka click aur manual confirmation time shamil nahi hai. Close verify na ho toh MT5 Trade aur History check karein.

Is test ke liye Mac awake, network connected aur current MT5 session running hona chahiye. Test 22 December 2026, 21:14 IST tak valid hai. MT5 session close karne par script bhi stop ho jaati hai. Regular installer mein demo automation ya account identifier include nahi hai. Result monitor isi Mac par half-hourly check karta hai. Iske paas order submission ka kaam nahi hai.

## Is Mac par use karein

1. **File → Sign In via Browser** se local default browser ko NoobChart ka login page milta hai. Link 5 minutes valid hai aur ek baar consume hota hai. Chart ko khula rakhein. Same cloud account use karne par synced workspace dono apps mein dikh sakta hai. Email aur Google controls, browser launch request aur dummy session handoff test hue. Real login pending hai. Google ke liye Supabase redirect allowlist mein local `http://127.0.0.1:45112/auth/callback` aur uski query parameters support honi chahiye. Production auth configuration change nahi ki.
2. **Trade → Sync MT5** kholein. Agar terminal band hai, Sync usse launch karta hai. Running terminal restart nahi hota. Bridge connected ho toh 186 instruments is demo server par available the. Account, current symbol, balance, equity, margin, positions aur pending orders dock mein dikhte hain.
3. **Account** menu mein standard Mac Wine folders mein available bridge sessions aa sakte hain. Is Mac par ek demo session verified hai. Dusre saved login ke liye pehle MT5 Navigator mein woh account activate karein, phir Sync aur account select karein. Open panel ke andar pichla session offline dikhega. Inactive saved logins ka live data aur background account switching available nahi hai. Credentials read nahi hote. [MetaTrader account management](https://www.metatrader5.com/en/terminal/help/start_advanced/account_manage)
4. **Market / Limit / Stop** select karein. Sell aur Buy quotes alag hain. Lots aur optional stop loss / take profit enter karein. Pending order ke liye entry price bhi chahiye. **Review in MT5** se local request banti hai. MT5 mein account, demo/real mode, side, lots aur prices dekhein. Default response No hai. Sirf explicit Yes par order send ho sakta hai. NoobChart app se open positions close/modify karna is version mein included nahi hai.
5. **Safety** — Ticket 30 seconds baad expire hota hai. Fresh quote ke liye 10 seconds ki limit hai. Market price 10 broker points se zyada move kare toh dobara review chahiye. Yeh fill price guarantee nahi hai. Verify account, symbol aur price before confirming. Permission, quote, volume, account aur broker checks dobara hote hain. Automatic order retries disabled hain. Agar timeout ya partial result aaye toh doosri request se pehle MT5 History aur Trade check karein. [OrderCheck](https://www.mql5.com/en/docs/trading/ordercheck) aur [OrderSend](https://www.mql5.com/en/docs/trading/ordersend) ke results broker execution se alag ho sakte hain. Regular tickets par MT5 confirmation zaroori hai. Upar diya gaya one-time demo test alag hai.

## v.1.1.1.21 checks

Installed app ka bundle identifier, code signature, ZIP integrity, local engine version aur MT5 bridge connection verify hua. 18/18 Node tests aur Swift ticket / session checks pass hue. Separate non-persistent WebView mein Sync MT5 button se real bridge acknowledgement mila. Uske baad isolated test ticks se Waiting → Live aur do alag M1 candles verify hue. Production chart mein test prices nahi daale gaye. Actual broker tick aur fill latency pending hain.

Trade dock khula tha, Low Power Mode off, 3,150 BTCUSD M1 history bars, 2× Retina display aur 240 wheel intervals per run the. WebKit animation frame timings measured hain. Test ki duration chhoti hai aur live quote traffic nahi tha.

| Run | FPS | Median | p95 | Longest | Frames over 25 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 60.08 | 17 ms | 18 ms | 22 ms | 0 |
| 2 | 59.73 | 17 ms | 18 ms | 33 ms | 1 |
| 3 | 58.41 | 17 ms | 18 ms | 105 ms | 2 |

Short tab switches par recently acknowledged subscriptions dobara request nahi hote. Frame timings mein occasional spikes abhi bhi hain. Live market ke saath sustained 60 FPS aur active MT5 CPU load ko dobara measure karna baaki hai.

## Previous performance measurements (v.1.1.1.20)

Low Power Mode off tha. System Settings mein Only on Battery se Never select kiya. Installed build ke renderer aur MT5 BTCUSD M1 history par 3,150 bars, Retina 2×, hide/show aur 240 synthetic wheel intervals use hue. Ye WebKit requestAnimationFrame timings hain. Actual hardware presentation aur sustained 60 FPS ki guarantee nahi hai.

| Run | FPS | Median | p95 | Longest | Frames over 25 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 59.72 | 17 ms | 18 ms | 46 ms | 2 |
| 2 | 60.09 | 17 ms | 19 ms | 24 ms | 0 |
| 3 | 59.78 | 17 ms | 18 ms | 34 ms | 1 |

- Simple charts mein scroll aur pan ke waqt grid, price aur axes shared surface par paint hote hain. Cursor independent hai. Gesture ke 320 ms baad Retina resolution wapas aata hai. Complex charts aur unsupported layer layouts ke liye separate canvas fallback hai.
- MT5 terminal aur Wine server ke combined CPU ke 20 one-second samples mein idle mean 9.2% se 3.7% hua. Samples alag sessions mein liye gaye the. System load badalta hai. Ek pehle ke busy sample mein spikes bhi the. Active market mein sustained load ka retest pending hai.
- Worker 2 EA ke timer ka interval idle mein 180 ms aur active ticks par 48 ms hai. Unchanged quotes ka file har 350 ms rewrite nahi hota. Snapshot aur event reader missed ticks recover karte hain. Terminal ka OnTick event active rehta hai.
- MT5 ka first subscription, app resume, duplicate ticks, late ticks aur minute rollover handle hote hain. Stale stream pe chart broker ki latest bars check karta hai. Agar quote aur history dono purane hain, chart last value dikhata hai. Price aur candle time fabricate nahi hote.
- 15/15 Node tests pass. Separate non-persistent WebView mein test ticks se M1 rollover aur stale → live transition verify hua. Real MT5 history BTCUSD, ETHUSD, EURUSD.sml aur XAUUSD.sml ke liye 350 M1 bars mili. Naye broker ticks aur demo order latency latest check tak pending hain.

## Previous chart improvements

- **Chart** — Pair switch par candle width aur latest bar ke relative scroll offset preserve hote hain. Do markets ke sessions alag hon toh same calendar date guaranteed nahi hai. Price scale naye instrument par adjust hota hai. Agar history chhoti hai toh view available data tak clamp hota hai. Manual pan, zoom aur replay ko priority di gayi hai.
- **Resume** — Mac shell ka automatic full-window reload aur startup cache purge hata diya. Short hide/show par unnecessary gap fetch skip hota hai. Longer gaps mein chart pehle interactive hota hai aur history check baad mein hota hai. In-page tabs apna workspace abhi bhi remount karte hain. Recent views aur limited closed-bar history reuse hoti hai.
- **Rendering** — Price alerts ko incoming bar events milte rehte hain. Same forming bar ki repeated indicator calculations frame par combine hoti hain. Inactive tab ki pending calculation visible hone par flush hoti hai. Cache writes idle time mein bheji jaati hain.

## Installation details

App ko hosted chart ke liye Internet aur local Node.js chahiye. Is Mac par Node 24.22.1 tha. Existing NoobChartMT5Bridge EA unchanged hai. Worker 2 apne startup profile mein NoobChartW2Data use karta hai. Is Mac ke MT5 data directory mein sirf Worker 2 ke naye files add kiye. App ZIP mein copies `Contents/Resources/mql5` mein hain. Naye Mac par existing chart bridge ke saath in files ko matching directories mein install karna hoga.

| File | MT5 location |
| --- | --- |
| noobchart_worker2.ini | config |
| NoobChartW2Data.mq5 / .ex5 aur NoobChartW2Core.mqh | MQL5/Experts/Advisors |
| NoobChartW2Ticket.mq5 / .ex5 | MQL5/Scripts |
| NoobChartWorker2.mq5 / .ex5 | MQL5/Services |

Worker 2 ke Sync launch par startup script automatically load hota hai. Agar MT5 independently open kiya hai aur ticket read-only hai toh **Navigator → Services → NoobChartWorker2** start kar sakte hain. Dono components same lock use karte hain. Script configuration [MT5 startup documentation](https://www.metatrader5.com/en/terminal/help/start_advanced/start) follow karti hai. Ticket files `MQL5/Files/noobchart_w2` mein hain. Snapshot aur last result local disk par reh sakte hain. Shared quotes inbox se Worker 2 files delete nahi karta.

## Rebuild and tests

Worker 2 source directory se run karein.

```sh
node --test desktop/tests/*.test.mjs
bash desktop/tests/ticket.sh
bash desktop/build-mac-app.sh
```

Mac build ke liye Swift command line tools, sips, iconutil, codesign aur ditto use hote hain. Installer /Applications mein kuch replace nahi karta. Local ad-hoc signed ZIP desktop/build mein banta hai. Public distribution ke liye Developer ID signing aur notarization abhi baaki hain.

Relevant code is in desktop/macos/Trading.swift, desktop/macos/NoobChartApp.swift, desktop/macos/chart-runtime.js, desktop/macos/mt5-provider.js and desktop/mac-engine.mjs. The runtime adapter uses the hosted Vela workspace, renderer and orchestrator. Repeat the pair, tab, replay and alert checks after hosted chart upgrades.

Browser assets bundled hain. Rebuild karne ke liye esbuild 0.28.2 aur @supabase/supabase-js 2.120.0 ke saath `node desktop/build-login.mjs` use karein. Auth assets aur compiled MT5 files update karne ke baad Mac archive rebuild karein.
