#property copyright "NoobChart"
#property version   "1.50"
#property strict

input bool   InpUseFileBridge = true;
input string InpUrl           = "http://127.0.0.1:8080/api/mt5/ingest";
input string InpToken         = "";
input string InpPriority      = "XAUUSD,EURUSD,GBPUSD,USDJPY,BTCUSD,ETHUSD,USOIL,XAGUSD,AUDUSD,USDCAD,USDCHF,NZDUSD,GBPJPY,EURJPY,US500,USTEC,US30,DE30";
input int    InpHistoryBars   = 2000;
input int    InpPollMs        = 200;
input int    InpMaxSymbols    = 350;

struct SymbolTrack {
   string name;
   long   lastTimeMsc;
   double lastBid;
   double lastAsk;
   int    tfMaskDone;   // bitmask of synced TFs: 0=M1,1=M5,2=M15,3=M30,4=H1,5=H4,6=D1,7=W1
   int    retries;
   bool   isPriority;
};

SymbolTrack g_syms[];
int         g_histCursor = 0;
int         g_tfCursor = 0;
int         g_healCursor = 0;
int         g_priorityCount = 0;
long        g_fileSeq = 0;
datetime    g_lastHealAt = 0;
bool        g_loggedErr = false;

string EscapeJson(const string s) {
   string out = s;
   StringReplace(out, "\\", "\\\\");
   StringReplace(out, "\"", "\\\"");
   return out;
}

ENUM_TIMEFRAMES ParseTfCode(const string tfCode) {
   if (tfCode == "1")   return PERIOD_M1;
   if (tfCode == "5")   return PERIOD_M5;
   if (tfCode == "15")  return PERIOD_M15;
   if (tfCode == "30")  return PERIOD_M30;
   if (tfCode == "60")  return PERIOD_H1;
   if (tfCode == "240") return PERIOD_H4;
   if (tfCode == "D" || tfCode == "1D") return PERIOD_D1;
   if (tfCode == "W" || tfCode == "1W") return PERIOD_W1;
   if (tfCode == "M" || tfCode == "1M") return PERIOD_MN1;
   return PERIOD_M15;
}

bool WriteInboxJson(const string json) {
   FolderCreate("noobchart");
   FolderCreate("noobchart\\inbox");
   string tmp = "noobchart\\tmp.json";
   int fh = FileOpen(tmp, FILE_WRITE | FILE_BIN | FILE_ANSI);
   if (fh == INVALID_HANDLE) {
      if (!g_loggedErr) {
         g_loggedErr = true;
         Print("NoobChartBridge FileOpen failed err=", GetLastError());
      }
      return false;
   }
   uchar buf[];
   int len = StringToCharArray(json, buf, 0, WHOLE_ARRAY, CP_UTF8);
   if (len > 0 && buf[len - 1] == 0) ArrayResize(buf, len - 1);
   FileWriteArray(fh, buf);
   FileFlush(fh);
   FileClose(fh);

   g_fileSeq++;
   string dest = "noobchart\\inbox\\msg_" + IntegerToString((long)TimeLocal()) + "_" + IntegerToString(g_fileSeq) + ".json";
   if (!FileMove(tmp, 0, dest, FILE_REWRITE)) {
      if (!g_loggedErr) {
         g_loggedErr = true;
         Print("NoobChartBridge FileMove failed err=", GetLastError());
      }
      return false;
   }
   g_loggedErr = false;
   return true;
}

bool PostJson(const string json) {
   if (InpUseFileBridge) return WriteInboxJson(json);
   char post[], res[];
   string resHeaders = "";
   int len = StringToCharArray(json, post, 0, WHOLE_ARRAY, CP_UTF8);
   if (len <= 0) return false;
   if (post[len - 1] == 0) ArrayResize(post, len - 1);
   string headers = "Content-Type: application/json\r\n";
   if (StringLen(InpToken) > 0) headers += "x-mt5-token: " + InpToken + "\r\n";
   int code = WebRequest("POST", InpUrl, headers, 3000, post, res, resHeaders);
   return (code >= 200 && code < 300);
}

int EmitRates(const string sym, const string tfCode, const MqlRates &rates[], int copied) {
   if (copied <= 0) return 0;
   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   int batchSize = 400;
   for (int start = 0; start < copied; start += batchSize) {
      int endIdx = MathMin(copied, start + batchSize);
      string payload = "{\"type\":\"bars\",\"symbol\":\"" + EscapeJson(sym) + "\",\"timeframe\":\"" + tfCode + "\",\"digits\":" + IntegerToString(digits) + ",\"bars\":[";
      for (int i = start; i < endIdx; i++) {
         if (i > start) payload += ",";
         long ms = (long)rates[i].time * 1000;
         payload += "{\"time\":" + IntegerToString(ms)
                  + ",\"open\":" + DoubleToString(rates[i].open, digits)
                  + ",\"high\":" + DoubleToString(rates[i].high, digits)
                  + ",\"low\":" + DoubleToString(rates[i].low, digits)
                  + ",\"close\":" + DoubleToString(rates[i].close, digits)
                  + ",\"volume\":" + IntegerToString((long)rates[i].tick_volume) + "}";
      }
      payload += "]}";
      if (!PostJson(payload)) return -1;
   }
   return copied;
}

int SendBarsTf(const string sym, ENUM_TIMEFRAMES tf, const string tfCode, const int maxBars) {
   MqlRates rates[];
   ArraySetAsSeries(rates, false);
   int copied = CopyRates(sym, tf, 0, maxBars, rates);
   return EmitRates(sym, tfCode, rates, copied);
}

int SendBarsUntil(const string sym, const string tfCode, datetime endTime, const int maxBars) {
   ENUM_TIMEFRAMES tf = ParseTfCode(tfCode);
   MqlRates rates[];
   ArraySetAsSeries(rates, false);
   int copied = CopyRates(sym, tf, endTime, maxBars, rates);
   return EmitRates(sym, tfCode, rates, copied);
}

void GetTfSlot(const int slot, ENUM_TIMEFRAMES &tf, string &code, int &count, const bool prio) {
   switch (slot) {
      case 0: tf = PERIOD_M1;  code = "1";   count = prio ? InpHistoryBars : 1200; break;
      case 1: tf = PERIOD_M15; code = "15";  count = prio ? InpHistoryBars : 1000; break;
      case 2: tf = PERIOD_H1;  code = "60";  count = prio ? InpHistoryBars : 1000; break;
      case 3: tf = PERIOD_D1;  code = "D";   count = prio ? 1000 : 500; break;
      case 4: tf = PERIOD_M5;  code = "5";   count = prio ? InpHistoryBars : 1000; break;
      case 5: tf = PERIOD_M30; code = "30";  count = prio ? 1500 : 800; break;
      case 6: tf = PERIOD_H4;  code = "240"; count = prio ? 1500 : 600; break;
      default: tf = PERIOD_W1; code = "W";   count = prio ? 300  : 200; break;
   }
}

void AddTrackedSymbol(const string raw, const bool prio) {
   if (ArraySize(g_syms) >= InpMaxSymbols) return;
   string sym = raw;
   StringTrimLeft(sym);
   StringTrimRight(sym);
   if (StringLen(sym) == 0) return;
   for (int i = 0; i < ArraySize(g_syms); i++) {
      if (g_syms[i].name == sym) return;
   }
   if (!SymbolSelect(sym, true)) return;
   int idx = ArraySize(g_syms);
   ArrayResize(g_syms, idx + 1);
   g_syms[idx].name = sym;
   g_syms[idx].lastTimeMsc = 0;
   g_syms[idx].lastBid = 0;
   g_syms[idx].lastAsk = 0;
   g_syms[idx].tfMaskDone = 0;
   g_syms[idx].retries = 0;
   g_syms[idx].isPriority = prio;
}

void DiscoverAllSymbols() {
   string parts[];
   int pCount = StringSplit(InpPriority, ',', parts);
   for (int i = 0; i < pCount; i++) {
      AddTrackedSymbol(parts[i], true);
   }
   g_priorityCount = ArraySize(g_syms);

   int totalMw = SymbolsTotal(true);
   for (int i = 0; i < totalMw; i++) {
      AddTrackedSymbol(SymbolName(i, true), false);
   }
   int totalAll = SymbolsTotal(false);
   for (int i = 0; i < totalAll && ArraySize(g_syms) < InpMaxSymbols; i++) {
      string nm = SymbolName(i, false);
      if (SymbolInfoInteger(nm, SYMBOL_TRADE_MODE) == SYMBOL_TRADE_MODE_DISABLED) continue;
      AddTrackedSymbol(nm, false);
   }

   MqlRates tmp[];
   for (int i = 0; i < ArraySize(g_syms); i++) {
      CopyRates(g_syms[i].name, PERIOD_M1, 0, 100, tmp);
      CopyRates(g_syms[i].name, PERIOD_H1, 0, 100, tmp);
   }
}

void ProcessOnDemandRequests() {
   string fn = "";
   long searchHandle = FileFindFirst("noobchart\\req\\*.req", fn);
   if (searchHandle == INVALID_HANDLE) return;
   do {
      string relPath = "noobchart\\req\\" + fn;
      string content = "";
      int fh = FileOpen(relPath, FILE_READ | FILE_BIN | FILE_ANSI);
      if (fh != INVALID_HANDLE) {
         uchar raw[];
         int sz = (int)FileSize(fh);
         if (sz > 0 && sz < 512) {
            ArrayResize(raw, sz);
            FileReadArray(fh, raw, 0, sz);
            content = CharArrayToString(raw, 0, sz, CP_UTF8);
         }
         FileClose(fh);
      }
      FileDelete(relPath);

      string sym = fn;
      StringReplace(sym, ".req", "");
      string tfReq = "";
      long toSec = 0;

      string parts[];
      int pc = StringSplit(content, '|', parts);
      if (pc >= 1 && StringLen(parts[0]) > 0) {
         sym = parts[0];
         if (pc >= 2) tfReq = parts[1];
         if (pc >= 3) toSec = StringToInteger(parts[2]);
      }

      StringTrimLeft(sym);
      StringTrimRight(sym);
      if (StringLen(sym) == 0 || !SymbolSelect(sym, true)) continue;

      if (toSec > 0 && StringLen(tfReq) > 0) {
         SendBarsUntil(sym, tfReq, (datetime)toSec, 1500);
      } else {
         for (int slot = 0; slot < 8; slot++) {
            ENUM_TIMEFRAMES tf;
            string code;
            int cnt;
            GetTfSlot(slot, tf, code, cnt, true);
            SendBarsTf(sym, tf, code, cnt);
         }
         for (int i = 0; i < ArraySize(g_syms); i++) {
            if (g_syms[i].name == sym) {
               g_syms[i].tfMaskDone = 255;
               break;
            }
         }
      }
   } while (FileFindNext(searchHandle, fn));
   FileFindClose(searchHandle);
}

// Sync strictly ONE timeframe chunk per timer tick (<=30ms) so live ticks NEVER stall
void SyncSingleStepHistory() {
   int n = ArraySize(g_syms);
   if (n == 0) return;

   // Pass 1: priority symbols (slots 0..7)
   for (int i = 0; i < g_priorityCount; i++) {
      if (g_syms[i].tfMaskDone == 255 || g_syms[i].retries > 20) continue;
      for (int slot = 0; slot < 8; slot++) {
         int bit = (1 << slot);
         if ((g_syms[i].tfMaskDone & bit) != 0) continue;
         ENUM_TIMEFRAMES tf;
         string code;
         int cnt;
         GetTfSlot(slot, tf, code, cnt, true);
         int sent = SendBarsTf(g_syms[i].name, tf, code, cnt);
         if (sent >= 10) {
            g_syms[i].tfMaskDone |= bit;
         } else {
            g_syms[i].retries++;
         }
         return;
      }
   }

   // Pass 2: all remaining symbols (one TF slot at a time across 206+ symbols)
   for (int step = 0; step < n; step++) {
      int idx = (g_histCursor + step) % n;
      if (g_syms[idx].tfMaskDone == 255 || g_syms[idx].retries > 16) continue;
      for (int s = 0; s < 8; s++) {
         int slot = (g_tfCursor + s) % 8;
         int bit = (1 << slot);
         if ((g_syms[idx].tfMaskDone & bit) != 0) continue;
         ENUM_TIMEFRAMES tf;
         string code;
         int cnt;
         GetTfSlot(slot, tf, code, cnt, false);
         int sent = SendBarsTf(g_syms[idx].name, tf, code, cnt);
         if (sent >= 10 || (slot == 7 && sent >= 1)) {
            g_syms[idx].tfMaskDone |= bit;
         } else {
            g_syms[idx].retries++;
         }
         g_histCursor = (idx + 1) % n;
         if (g_histCursor == 0) g_tfCursor = (g_tfCursor + 1) % 8;
         return;
      }
   }
}

// Heal any dropped/partial recent closed M1/M5/M15 bars using MT5 authoritative CopyRates
void HealRecentClosedBars() {
   int n = MathMin(ArraySize(g_syms), MathMax(g_priorityCount, 24));
   if (n <= 0) return;
   datetime now = TimeCurrent();
   if (now - g_lastHealAt < 5) return;
   g_lastHealAt = now;

   int idx = g_healCursor % n;
   g_healCursor = (idx + 1) % n;
   SendBarsTf(g_syms[idx].name, PERIOD_M1,  "1",  15);
   SendBarsTf(g_syms[idx].name, PERIOD_M5,  "5",  10);
   SendBarsTf(g_syms[idx].name, PERIOD_M15, "15", 8);
}

void FlushLiveTicks() {
   int n = ArraySize(g_syms);
   if (n == 0) return;

   string ticksJson = "";
   int batchCount = 0;
   for (int i = 0; i < n; i++) {
      MqlTick tk;
      if (!SymbolInfoTick(g_syms[i].name, tk)) continue;
      if (tk.bid <= 0 && tk.ask <= 0) continue;
      if (tk.time_msc == g_syms[i].lastTimeMsc && tk.bid == g_syms[i].lastBid && tk.ask == g_syms[i].lastAsk) continue;

      g_syms[i].lastTimeMsc = tk.time_msc;
      g_syms[i].lastBid = tk.bid;
      g_syms[i].lastAsk = tk.ask;

      int digits = (int)SymbolInfoInteger(g_syms[i].name, SYMBOL_DIGITS);
      if (batchCount > 0) ticksJson += ",";
      ticksJson += "{\"symbol\":\"" + EscapeJson(g_syms[i].name)
                 + "\",\"timeMs\":" + IntegerToString(tk.time_msc)
                 + ",\"bid\":" + DoubleToString(tk.bid, digits)
                 + ",\"ask\":" + DoubleToString(tk.ask, digits)
                 + ",\"digits\":" + IntegerToString(digits) + "}";
      batchCount++;

      if (batchCount >= 60) {
         PostJson("{\"type\":\"batch_ticks\",\"ticks\":[" + ticksJson + "]}");
         ticksJson = "";
         batchCount = 0;
      }
   }

   if (batchCount > 0) {
      PostJson("{\"type\":\"batch_ticks\",\"ticks\":[" + ticksJson + "]}");
   }
}

int OnInit() {
   Print("NoobChartBridge v1.50 OnInit START");
   FolderCreate("noobchart");
   FolderCreate("noobchart\\inbox");
   FolderCreate("noobchart\\req");
   DiscoverAllSymbols();
   EventSetMillisecondTimer(MathMax(150, InpPollMs));
   Print("NoobChartBridge v1.50 tracking ", ArraySize(g_syms), " / ", SymbolsTotal(false), " Exness symbols.");
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason) {
   EventKillTimer();
}

void OnTick() {
   FlushLiveTicks();
}

void OnTimer() {
   FlushLiveTicks();
   ProcessOnDemandRequests();
   SyncSingleStepHistory();
   HealRecentClosedBars();
}
