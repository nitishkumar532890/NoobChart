// Native C++ FXCM ForexConnect 1.6.5 + PriceHistoryAPI Ingestor for NoobChart Azure VPS.
// Uses IO2GSession Offers push updates for live ticks and FXCM's official PriceHistoryAPI
// (libpricehistorymgr + libquotesmgr2 over HTTPS, bypassing legacy libpdas) for rock-solid,
// fast historical candles without the 300-bar cap or PDas segfaults.
// All FXCM API objects stay owned and accessed strictly by the main thread.
#include <chrono>
#include <string>
#include <ForexConnect.h>
#include <pricehistorymgr/pricehistorymgr.h>
#include <atomic>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <deque>
#include <iostream>
#include <mutex>
#include <sstream>
#include <thread>
#include <unordered_map>

static std::mutex g_outMu;
static std::atomic<bool> g_connected{false};
static std::atomic<bool> g_failed{false};
static std::atomic<bool> g_quit{false};
static std::atomic<bool> g_commReady{false};
static std::atomic<bool> g_commFailed{false};
static std::atomic<bool> g_offersReady{false};

enum class EvKind { Cmd, OffersResp, TablesUpdate, HistDone, HistFailed, HistCancelled, CommReady, CommFailed, Disconnected, Quit };

struct Event {
    EvKind kind = EvKind::Cmd;
    std::string text;
    IO2GResponse *o2gResp = nullptr;
    pricehistorymgr::IPriceHistoryCommunicatorRequest *histReq = nullptr;
    pricehistorymgr::IPriceHistoryCommunicatorResponse *histResp = nullptr;
    bool ready = false;
};

static std::mutex g_evMu;
static std::condition_variable g_evCv;
static std::deque<Event> g_evQ;

static void pushEvent(Event &&ev) {
    {
        std::lock_guard<std::mutex> lk(g_evMu);
        if (ev.kind == EvKind::TablesUpdate && g_evQ.size() > 2000) {
            if (ev.o2gResp) ev.o2gResp->release();
            return;
        }
        g_evQ.push_back(std::move(ev));
    }
    g_evCv.notify_one();
}

static void emitLine(const std::string &line) {
    std::lock_guard<std::mutex> lk(g_outMu);
    std::fwrite(line.data(), 1, line.size(), stdout);
    std::fputc('\n', stdout);
    std::fflush(stdout);
}

static long long oleToMs(DATE dt) {
    if (dt <= 0.0) return 0;
    struct tm t {};
    if (!CO2GDateUtils::OleTimeToCTime(dt, &t)) return 0;
    t.tm_isdst = 0;
    time_t sec = timegm(&t);
    if (sec <= 0) return 0;
    return static_cast<long long>(sec) * 1000LL;
}

static DATE msToOle(long long ms) {
    if (ms <= 0) return 0.0;
    time_t sec = static_cast<time_t>(ms / 1000LL);
    struct tm t {};
    gmtime_r(&sec, &t);
    double ole = 0.0;
    if (!CO2GDateUtils::CTimeToOleTime(&t, &ole)) return 0.0;
    return ole;
}

static bool validSymbolName(const std::string &s) {
    if (s.empty() || s.size() > 32) return false;
    for (unsigned char c : s) {
        bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                  (c >= '0' && c <= '9') || c == '.' || c == '/' || c == '_' || c == '-';
        if (!ok) return false;
    }
    return true;
}

static void emitOffer(IO2GOfferRow *row, bool isSymbol) {
    if (!row) return;
    const char *inst = row->getInstrument();
    if (!inst) return;
    std::string sym(inst);
    if (!validSymbolName(sym)) return;
    if (isSymbol) {
        char sbuf[128];
        int slen = std::snprintf(sbuf, sizeof(sbuf), "symbol %s %d", sym.c_str(), row->getDigits());
        if (slen > 0 && slen < static_cast<int>(sizeof(sbuf))) emitLine(std::string(sbuf, slen));
    }
    double bid = row->getBid();
    double ask = row->getAsk();
    long long ts = oleToMs(row->getTime());
    if (bid > 0.0 && ask >= bid && ts > 0) {
        char buf[192];
        int len = std::snprintf(buf, sizeof(buf), "tick %s %lld %.10g %.10g", sym.c_str(), ts, bid, ask);
        if (len > 0 && len < static_cast<int>(sizeof(buf))) emitLine(std::string(buf, len));
    }
}

class SessionListener : public IO2GSessionStatus {
    volatile unsigned int m_ref = 1;
public:
    long addRef() override { return __sync_add_and_fetch(&m_ref, 1); }
    long release() override {
        long r = __sync_sub_and_fetch(&m_ref, 1);
        if (r == 0) delete this;
        return r;
    }
    void onSessionStatusChanged(O2GSessionStatus status) override {
        if (status == IO2GSessionStatus::Connecting) {
            emitLine("connecting");
        } else if (status == IO2GSessionStatus::Connected) {
            g_connected = true;
            emitLine("authorized");
        } else if (status == IO2GSessionStatus::Disconnected || status == IO2GSessionStatus::SessionLost) {
            g_connected = false;
            if (!g_quit) {
                Event ev;
                ev.kind = EvKind::Disconnected;
                pushEvent(std::move(ev));
            }
        } else if (status == IO2GSessionStatus::Reconnecting || status == IO2GSessionStatus::PriceSessionReconnecting) {
            emitLine("reconnecting");
        }
    }
    void onLoginFailed(const char * /*error*/) override {
        g_failed = true;
        emitLine("error login-failed");
    }
};

class OffersListener : public IO2GResponseListener {
    volatile unsigned int m_ref = 1;
public:
    long addRef() override { return __sync_add_and_fetch(&m_ref, 1); }
    long release() override {
        long r = __sync_sub_and_fetch(&m_ref, 1);
        if (r == 0) delete this;
        return r;
    }
    void onRequestCompleted(const char * /*requestId*/, IO2GResponse *response) override {
        if (!response) return;
        if (response->getType() == GetOffers) {
            response->addRef();
            Event ev;
            ev.kind = EvKind::OffersResp;
            ev.o2gResp = response;
            pushEvent(std::move(ev));
        }
    }
    void onRequestFailed(const char * /*requestId*/, const char * /*error*/) override {}
    void onTablesUpdates(IO2GResponse *tablesUpdates) override {
        if (!tablesUpdates) return;
        tablesUpdates->addRef();
        Event ev;
        ev.kind = EvKind::TablesUpdate;
        ev.o2gResp = tablesUpdates;
        pushEvent(std::move(ev));
    }
};

class CommStatusListener : public pricehistorymgr::IPriceHistoryCommunicatorStatusListener {
    volatile unsigned int m_ref = 1;
public:
    long addRef() override { return __sync_add_and_fetch(&m_ref, 1); }
    long release() override {
        long r = __sync_sub_and_fetch(&m_ref, 1);
        if (r == 0) delete this;
        return r;
    }
    void onCommunicatorStatusChanged(bool ready) override {
        Event ev;
        ev.kind = EvKind::CommReady;
        ev.ready = ready;
        pushEvent(std::move(ev));
    }
    void onCommunicatorInitFailed(pricehistorymgr::IError *error) override {
        std::string msg = (error && error->getMessage()) ? error->getMessage() : "unknown";
        for (char &c : msg) if (c == '\n' || c == '\r') c = ' ';
        Event ev;
        ev.kind = EvKind::CommFailed;
        ev.text = msg;
        pushEvent(std::move(ev));
    }
};

class HistListener : public pricehistorymgr::IPriceHistoryCommunicatorListener {
    volatile unsigned int m_ref = 1;
public:
    long addRef() override { return __sync_add_and_fetch(&m_ref, 1); }
    long release() override {
        long r = __sync_sub_and_fetch(&m_ref, 1);
        if (r == 0) delete this;
        return r;
    }
    void onRequestCompleted(pricehistorymgr::IPriceHistoryCommunicatorRequest *request,
                            pricehistorymgr::IPriceHistoryCommunicatorResponse *response) override {
        if (request) request->addRef();
        if (response) response->addRef();
        Event ev;
        ev.kind = EvKind::HistDone;
        ev.histReq = request;
        ev.histResp = response;
        pushEvent(std::move(ev));
    }
    void onRequestFailed(pricehistorymgr::IPriceHistoryCommunicatorRequest *request,
                         pricehistorymgr::IError *error) override {
        if (request) request->addRef();
        Event ev;
        ev.kind = EvKind::HistFailed;
        ev.histReq = request;
        ev.text = (error && error->getMessage()) ? error->getMessage() : "";
        pushEvent(std::move(ev));
    }
    void onRequestCancelled(pricehistorymgr::IPriceHistoryCommunicatorRequest *request) override {
        if (request) request->addRef();
        Event ev;
        ev.kind = EvKind::HistCancelled;
        ev.histReq = request;
        pushEvent(std::move(ev));
    }
};

int main() {
    const char *user = std::getenv("FXCM_USER");
    const char *pass = std::getenv("FXCM_PASSWORD");
    const char *url = std::getenv("FXCM_URL");
    const char *conn = std::getenv("FXCM_CONNECTION");
    const char *cacheDir = std::getenv("FXCM_QUOTES_DIR");
    if (!user || !pass || !*user || !*pass) {
        emitLine("error missing-credentials");
        return 2;
    }
    if (!url || !*url) url = "http://www.fxcorporate.com/Hosts.jsp";
    if (!conn || !*conn) conn = "Demo";
    if (!cacheDir || !*cacheDir) cacheDir = "/var/lib/noobchart-fxcm/quotes-cache";

    const std::unordered_map<std::string, std::string> tfMap = {
        {"1", "m1"}, {"5", "m5"}, {"15", "m15"}, {"30", "m30"},
        {"60", "H1"}, {"120", "H2"}, {"240", "H4"},
        {"D", "D1"}, {"W", "W1"}, {"M", "M1"}
    };

    CO2GTransport::setTransportModulesPath("/opt/forexconnect/bin");
    CO2GTransport::setNumberOfReconnections(5);
    IO2GSession *session = CO2GTransport::createSession();
    if (!session) {
        emitLine("error create-session");
        return 1;
    }
    session->setRequestsTimeout(18000);

    auto *statusListener = new SessionListener();
    auto *offersListener = new OffersListener();
    session->subscribeSessionStatus(statusListener);
    session->subscribeResponse(offersListener);

    pricehistorymgr::IError *initErr = nullptr;
    O2G2Ptr<pricehistorymgr::IPriceHistoryCommunicator> comm(
        pricehistorymgr::PriceHistoryCommunicatorFactory::createCommunicator(session, cacheDir, &initErr));
    O2G2Ptr<pricehistorymgr::IError> autoInitErr(initErr);
    if (!comm) {
        emitLine("error create-communicator");
        session->unsubscribeResponse(offersListener);
        session->unsubscribeSessionStatus(statusListener);
        offersListener->release();
        statusListener->release();
        session->release();
        CO2GTransport::finialize();
        return 1;
    }

    auto *commStatusListener = new CommStatusListener();
    auto *histListener = new HistListener();
    comm->addStatusListener(commStatusListener);
    comm->addListener(histListener);

    session->login(user, pass, url, conn);
    for (int i = 0; i < 300 && !g_connected && !g_failed; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
    if (!g_connected || g_failed) {
        emitLine("error login-timeout");
        comm->removeListener(histListener);
        comm->removeStatusListener(commStatusListener);
        histListener->release();
        commStatusListener->release();
        comm.Release();
        session->unsubscribeResponse(offersListener);
        session->unsubscribeSessionStatus(statusListener);
        offersListener->release();
        statusListener->release();
        session->release();
        CO2GTransport::finialize();
        return 1;
    }

    O2G2Ptr<IO2GLoginRules> rules = session->getLoginRules();
    O2G2Ptr<IO2GRequestFactory> reqFactory = session->getRequestFactory();
    O2G2Ptr<IO2GResponseReaderFactory> readerFactory = session->getResponseReaderFactory();
    O2G2Ptr<pricehistorymgr::ITimeframeFactory> tfFactory = comm->getTimeframeFactory();

    if (rules && readerFactory && rules->isTableLoadedByDefault(Offers)) {
        O2G2Ptr<IO2GResponse> offers = rules->getTableRefreshResponse(Offers);
        if (offers) {
            O2G2Ptr<IO2GOffersTableResponseReader> reader = readerFactory->createOffersTableReader(offers);
            if (reader) {
                for (int i = 0; i < reader->size(); ++i) {
                    O2G2Ptr<IO2GOfferRow> row = reader->getRow(i);
                    emitOffer(row, true);
                }
            }
        }
        g_offersReady = true;
    } else if (reqFactory) {
        O2G2Ptr<IO2GRequest> req = reqFactory->createRefreshTableRequest(Offers);
        if (req) session->sendRequest(req);
    }

    if (comm->isReady()) {
        g_commReady = true;
    }

    bool emittedReady = false;
    auto maybeEmitReady = [&]() {
        if (!emittedReady && g_offersReady && g_commReady) {
            emittedReady = true;
            emitLine("ready");
        }
    };
    maybeEmitReady();

    std::unordered_map<pricehistorymgr::IPriceHistoryCommunicatorRequest *, std::string> histMap;
    auto initDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(25);

    std::thread stdinThread([]() {
        std::string line;
        while (std::getline(std::cin, line)) {
            if (line.empty()) continue;
            if (line == "quit") {
                g_quit = true;
                Event ev;
                ev.kind = EvKind::Quit;
                pushEvent(std::move(ev));
                return;
            }
            Event ev;
            ev.kind = EvKind::Cmd;
            ev.text = std::move(line);
            pushEvent(std::move(ev));
        }
        g_quit = true;
        Event ev;
        ev.kind = EvKind::Quit;
        pushEvent(std::move(ev));
    });

    while (true) {
        Event ev;
        {
            std::unique_lock<std::mutex> lk(g_evMu);
            if (g_evQ.empty()) {
                if (!emittedReady) {
                    g_evCv.wait_until(lk, initDeadline);
                    if (g_evQ.empty() && std::chrono::steady_clock::now() >= initDeadline) {
                        if (g_commFailed) {
                            emitLine("error comm-init-failed");
                            break;
                        }
                        emittedReady = true;
                        emitLine("ready");
                        continue;
                    }
                } else {
                    g_evCv.wait(lk);
                }
            }
            if (g_evQ.empty()) continue;
            ev = std::move(g_evQ.front());
            g_evQ.pop_front();
        }

        if (ev.kind == EvKind::Quit) {
            if (ev.o2gResp) ev.o2gResp->release();
            if (ev.histReq) ev.histReq->release();
            if (ev.histResp) ev.histResp->release();
            break;
        }
        if (ev.kind == EvKind::Disconnected) {
            emitLine("disconnected");
            continue;
        }
        if (ev.kind == EvKind::CommReady) {
            g_commReady = ev.ready;
            maybeEmitReady();
            continue;
        }
        if (ev.kind == EvKind::CommFailed) {
            g_commFailed = true;
            std::fprintf(stderr, "comm-init-failed: %s\n", ev.text.c_str());
            std::fflush(stderr);
            emitLine("error comm-init-failed");
            break;
        }
        if (ev.kind == EvKind::OffersResp) {
            O2G2Ptr<IO2GResponse> response(ev.o2gResp);
            if (readerFactory) {
                O2G2Ptr<IO2GOffersTableResponseReader> reader = readerFactory->createOffersTableReader(response);
                if (reader) {
                    for (int i = 0; i < reader->size(); ++i) {
                        O2G2Ptr<IO2GOfferRow> row = reader->getRow(i);
                        emitOffer(row, true);
                    }
                }
            }
            g_offersReady = true;
            maybeEmitReady();
            continue;
        }
        if (ev.kind == EvKind::TablesUpdate) {
            O2G2Ptr<IO2GResponse> updates(ev.o2gResp);
            if (readerFactory) {
                O2G2Ptr<IO2GTablesUpdatesReader> reader = readerFactory->createTablesUpdatesReader(updates);
                if (reader) {
                    int n = reader->size();
                    for (int i = 0; i < n; ++i) {
                        if (reader->getUpdateTable(i) == Offers) {
                            O2GTableUpdateType ut = reader->getUpdateType(i);
                            if (ut == Insert || ut == Update) {
                                O2G2Ptr<IO2GOfferRow> row = reader->getOfferRow(i);
                                emitOffer(row, false);
                            }
                        }
                    }
                }
            }
            continue;
        }
        if (ev.kind == EvKind::HistFailed || ev.kind == EvKind::HistCancelled) {
            if (ev.histReq) {
                auto it = histMap.find(ev.histReq);
                if (it != histMap.end()) {
                    emitLine("end " + it->second);
                    it->first->release();
                    histMap.erase(it);
                }
                ev.histReq->release();
            }
            if (ev.histResp) ev.histResp->release();
            continue;
        }
        if (ev.kind == EvKind::HistDone) {
            O2G2Ptr<pricehistorymgr::IPriceHistoryCommunicatorResponse> resp(ev.histResp);
            std::string clientId;
            if (ev.histReq) {
                auto it = histMap.find(ev.histReq);
                if (it != histMap.end()) {
                    clientId = it->second;
                    it->first->release();
                    histMap.erase(it);
                }
                ev.histReq->release();
            }
            if (!clientId.empty()) {
                if (resp) {
                    pricehistorymgr::IError *rErr = nullptr;
                    O2G2Ptr<IO2GMarketDataSnapshotResponseReader> reader = comm->createResponseReader(resp, &rErr);
                    O2G2Ptr<pricehistorymgr::IError> autoRErr(rErr);
                    if (reader && reader->isBar()) {
                        int n = reader->size();
                        std::string buf;
                        buf.reserve(n * 72 + 32);
                        char line[256];
                        for (int i = 0; i < n; ++i) {
                            long long ts = oleToMs(reader->getDate(i));
                            double o = reader->getBidOpen(i);
                            double h = reader->getBidHigh(i);
                            double l = reader->getBidLow(i);
                            double c = reader->getBidClose(i);
                            int v = reader->getVolume(i);
                            if (ts > 0 && l > 0.0 && h >= l) {
                                int len = std::snprintf(line, sizeof(line), "bar %s %lld %.10g %.10g %.10g %.10g %d\n",
                                                        clientId.c_str(), ts, o, h, l, c, v < 0 ? 0 : v);
                                if (len > 0 && len < static_cast<int>(sizeof(line))) buf.append(line, len);
                            }
                        }
                        if (!buf.empty()) {
                            std::lock_guard<std::mutex> lk(g_outMu);
                            std::fwrite(buf.data(), 1, buf.size(), stdout);
                            std::fflush(stdout);
                        }
                    }
                }
                emitLine("end " + clientId);
            }
            continue;
        }
        if (ev.kind == EvKind::Cmd) {
            std::istringstream iss(ev.text);
            std::string cmd;
            iss >> cmd;
            if (cmd == "refresh" && reqFactory) {
                O2G2Ptr<IO2GRequest> req = reqFactory->createRefreshTableRequest(Offers);
                if (req) session->sendRequest(req);
                continue;
            }
            if (cmd == "bars" && tfFactory && comm->isReady()) {
                std::string sym, tf, reqId;
                long long toMs = 0;
                int maxBars = 300;
                if (!(iss >> sym >> tf >> toMs >> maxBars >> reqId)) continue;
                auto tfIt = tfMap.find(tf);
                if (!validSymbolName(sym) || tfIt == tfMap.end()) {
                    emitLine("end " + reqId);
                    continue;
                }
                if (maxBars < 1) maxBars = 1;
                if (maxBars > 1200) maxBars = 1200;
                pricehistorymgr::IError *err = nullptr;
                O2G2Ptr<IO2GTimeframe> frame = tfFactory->create(tfIt->second.c_str(), &err);
                O2G2Ptr<pricehistorymgr::IError> autoTfErr(err);
                if (!frame) {
                    emitLine("end " + reqId);
                    continue;
                }
                DATE dtTo = toMs > 0 ? msToOle(toMs) : 0.0;
                pricehistorymgr::IError *cErr = nullptr;
                O2G2Ptr<pricehistorymgr::IPriceHistoryCommunicatorRequest> req =
                    comm->createRequest(sym.c_str(), frame, 0.0, dtTo, maxBars, &cErr);
                O2G2Ptr<pricehistorymgr::IError> autoCErr(cErr);
                if (!req) {
                    emitLine("end " + reqId);
                    continue;
                }
                req->addRef(); // map ownership
                histMap[req.operator->()] = reqId;
                pricehistorymgr::IError *sErr = nullptr;
                bool sent = comm->sendRequest(req, &sErr);
                O2G2Ptr<pricehistorymgr::IError> autoSErr(sErr);
                if (!sent) {
                    auto it = histMap.find(req.operator->());
                    if (it != histMap.end()) {
                        it->first->release();
                        histMap.erase(it);
                    }
                    emitLine("end " + reqId);
                }
            } else if (cmd == "bars") {
                std::string sym, tf, reqId;
                long long toMs = 0;
                int maxBars = 300;
                if (iss >> sym >> tf >> toMs >> maxBars >> reqId) emitLine("end " + reqId);
            }
        }
    }

    for (auto &kv : histMap) kv.first->release();
    histMap.clear();
    {
        std::lock_guard<std::mutex> lk(g_evMu);
        while (!g_evQ.empty()) {
            if (g_evQ.front().o2gResp) g_evQ.front().o2gResp->release();
            if (g_evQ.front().histReq) g_evQ.front().histReq->release();
            if (g_evQ.front().histResp) g_evQ.front().histResp->release();
            g_evQ.pop_front();
        }
    }

    g_quit = true;
    comm->removeListener(histListener);
    comm->removeStatusListener(commStatusListener);
    histListener->release();
    commStatusListener->release();
    tfFactory.Release();
    comm.Release();

    session->logout();
    for (int i = 0; i < 30 && g_connected; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    session->unsubscribeResponse(offersListener);
    session->unsubscribeSessionStatus(statusListener);
    offersListener->release();
    statusListener->release();
    readerFactory.Release();
    reqFactory.Release();
    rules.Release();
    session->release();
    CO2GTransport::finialize();
    if (stdinThread.joinable()) stdinThread.detach();
    return 0;
}
