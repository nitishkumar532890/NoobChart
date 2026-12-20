//+------------------------------------------------------------------+
//|                                        NoobChartW2Core.mqh   |
//|                        NoobChart Desktop <-> MetaTrader 5 Bridge |
//+------------------------------------------------------------------+
#property strict

#define NC_BASE_DIR     "noobchart"
#define NC_INBOX_DIR    "noobchart\\inbox"
#define NC_REQ_DIR      "noobchart\\req"
#define NC_RES_DIR      "noobchart\\res"
#define NC_STATUS_FILE  "noobchart\\status.json"
#define NC_SYMBOLS_FILE "noobchart\\symbols.json"
#define NC_QUOTES_FILE  "noobchart\\quotes.json"
#define NC_SVC_LOCK     "noobchart\\service.hb"

string   g_ncMode            = "service";
long     g_ncLastLogin       = -1;
string   g_ncLastServer      = "";
int      g_ncLastSymTotal    = -1;
int      g_ncLastSelTotal    = -1;
ulong    g_ncLastStatusMs    = 0;
ulong    g_ncLastSymbolsMs   = 0;
ulong    g_ncLastQuotesMs    = 0;
ulong    g_ncLastSvcCheckMs  = 0;
bool     g_ncYieldToService  = false;
ulong    g_ncTickSeq         = 0;
ulong    w2ActiveAt=0;
ulong    w2InspectAt=0;
bool     w2Dirty=true;
bool     w2WasOnline=false;
datetime g_ncGmtAnchor       = 0;
ulong    g_ncTickAnchor      = 0;

string   g_ncHotSyms[];
long     g_ncHotLastTickMs[];
double   g_ncHotLastBid[];
double   g_ncHotLastAsk[];

ulong NcNowUtcMs()
{
   datetime gmt = TimeGMT();
   ulong tc = GetTickCount64();
   if(gmt != g_ncGmtAnchor || g_ncGmtAnchor == 0)
   {
      g_ncGmtAnchor = gmt;
      g_ncTickAnchor = tc;
   }
   ulong delta = (tc >= g_ncTickAnchor && (tc - g_ncTickAnchor) < 2000) ? (tc - g_ncTickAnchor) : 0;
   return ((ulong)g_ncGmtAnchor) * 1000 + delta;
}

long NcCurrentServerOffsetSec()
{
   long raw = (long)(TimeTradeServer() - TimeGMT());
   long rounded = (long)MathRound((double)raw / 1800.0) * 1800;
   if(MathAbs(rounded) > 50400) return 0;
   return rounded;
}

string NcJsonEscape(string s)
{
   string out = "";
   int len = StringLen(s);
   for(int i = 0; i < len; i++)
   {
      ushort ch = StringGetCharacter(s, i);
      if(ch == '"') out += "\\\"";
      else if(ch == '\\') out += "\\\\";
      else if(ch == '\n') out += "\\n";
      else if(ch == '\r') continue;
      else if(ch == '\t') out += " ";
      else if(ch < 32) continue;
      else out += ShortToString(ch);
   }
   return out;
}

void NcAppendUtf8Bytes(uchar &dst[], int &used, string chunk)
{
   uchar tmp[];
   int n = StringToCharArray(chunk, tmp, 0, WHOLE_ARRAY, CP_UTF8);
   if(n <= 0) return;
   if(tmp[n - 1] == 0) n--;
   if(n <= 0) return;
   if(used + n > ArraySize(dst))
   {
      ArrayResize(dst, MathMax(used + n + 8192, ArraySize(dst) * 2));
   }
   for(int i = 0; i < n; i++) dst[used++] = tmp[i];
}

bool NcWriteUtf8Atomic(string relPath, string content)
{
   uchar bytes[];
   int n = StringToCharArray(content, bytes, 0, WHOLE_ARRAY, CP_UTF8);
   if(n <= 0) return false;
   if(bytes[n - 1] == 0) n--;
   string tmpPath = relPath + ".tmp";
   int h = FileOpen(tmpPath, FILE_WRITE | FILE_BIN);
   if(h == INVALID_HANDLE) return false;
   if(n > 0) FileWriteArray(h, bytes, 0, n);
   FileFlush(h);
   FileClose(h);
   return FileMove(tmpPath, 0, relPath, FILE_REWRITE);
}

bool NcWriteBytesAtomic(string relPath, uchar &bytes[], int used)
{
   string tmpPath = relPath + ".tmp";
   int h = FileOpen(tmpPath, FILE_WRITE | FILE_BIN);
   if(h == INVALID_HANDLE) return false;
   if(used > 0) FileWriteArray(h, bytes, 0, used);
   FileFlush(h);
   FileClose(h);
   return FileMove(tmpPath, 0, relPath, FILE_REWRITE);
}

string NcClassifyType(string sym, string path)
{
   string uSym = sym;
   string uPath = path;
   StringToUpper(uSym);
   StringToUpper(uPath);
   if(StringFind(uSym, "_CFD.") >= 0 || StringFind(uPath, "STOCK") >= 0 ||
      StringFind(uPath, "EQUIT") >= 0 || StringFind(uPath, "SHARE") >= 0)
      return "stock";
   if(StringFind(uPath, "CRYPTO") >= 0 || StringFind(uSym, "BTC") >= 0 || StringFind(uSym, "ETH") >= 0 ||
      StringFind(uSym, "SOL") >= 0 || StringFind(uSym, "XRP") >= 0 || StringFind(uSym, "LTC") >= 0 ||
      StringFind(uSym, "DOGE") >= 0 || StringFind(uSym, "ADA") >= 0 || StringFind(uSym, "BNB") >= 0 ||
      StringFind(uSym, "AAVE") >= 0 || StringFind(uSym, "UNI") >= 0 || StringFind(uSym, "AVAX") >= 0 ||
      StringFind(uSym, "MATIC") >= 0 || StringFind(uSym, "DOT") >= 0 || StringFind(uSym, "LINK") >= 0)
      return "crypto";
   if(StringFind(uPath, "METAL") >= 0 || StringFind(uPath, "COMMOD") >= 0 || StringFind(uPath, "ENERGY") >= 0 ||
      StringFind(uPath, "AGRI") >= 0 || StringFind(uSym, "XAU") >= 0 || StringFind(uSym, "XAG") >= 0 ||
      StringFind(uSym, "GOLD") >= 0 || StringFind(uSym, "SILVER") >= 0 || StringFind(uSym, "OIL") >= 0 ||
      StringFind(uSym, "WTI") >= 0 || StringFind(uSym, "BRENT") >= 0 || StringFind(uSym, "XTI") >= 0 ||
      StringFind(uSym, "XBR") >= 0 || StringFind(uSym, "NGAS") >= 0 || StringFind(uSym, "NATGAS") >= 0 ||
      StringFind(uSym, "COPPER") >= 0 || StringFind(uSym, "CORN") >= 0 || StringFind(uSym, "WHEAT") >= 0 ||
      StringFind(uSym, "SUGAR") >= 0 || StringFind(uSym, "SOYBN") >= 0 || StringFind(uSym, "XPD") >= 0 ||
      StringFind(uSym, "XPT") >= 0)
      return "commodity";
   if(StringFind(uPath, "IND") >= 0 || StringFind(uSym, "US30") >= 0 || StringFind(uSym, "US500") >= 0 ||
      StringFind(uSym, "US100") >= 0 || StringFind(uSym, "US2000") >= 0 || StringFind(uSym, "NAS100") >= 0 ||
      StringFind(uSym, "USTEC") >= 0 || StringFind(uSym, "SPX") >= 0 || StringFind(uSym, "NDX") >= 0 ||
      StringFind(uSym, "GER40") >= 0 || StringFind(uSym, "DE40") >= 0 || StringFind(uSym, "DE30") >= 0 ||
      StringFind(uSym, "UK100") >= 0 || StringFind(uSym, "JP225") >= 0 || StringFind(uSym, "HK50") >= 0 ||
      StringFind(uSym, "AU200") >= 0 || StringFind(uSym, "AUS200") >= 0 || StringFind(uSym, "EU50") >= 0 ||
      StringFind(uSym, "FR40") >= 0 || StringFind(uSym, "FRA40") >= 0 || StringFind(uSym, "ES35") >= 0 ||
      StringFind(uSym, "CH20") >= 0 || StringFind(uSym, "CN50") >= 0 || StringFind(uSym, "CHINAH") >= 0 ||
      StringFind(uSym, "SG30") >= 0 || StringFind(uSym, "NL25") >= 0)
      return "index";
   return "forex";
}

ENUM_TIMEFRAMES NcParseTf(string tfRaw)
{
   string tf = tfRaw;
   StringTrimLeft(tf);
   StringTrimRight(tf);
   StringToUpper(tf);
   if(tf == "1" || tf == "M1" || tf == "1M") return PERIOD_M1;
   if(tf == "2" || tf == "M2") return PERIOD_M2;
   if(tf == "3" || tf == "M3") return PERIOD_M3;
   if(tf == "4" || tf == "M4") return PERIOD_M4;
   if(tf == "5" || tf == "M5") return PERIOD_M5;
   if(tf == "6" || tf == "M6") return PERIOD_M6;
   if(tf == "10" || tf == "M10") return PERIOD_M10;
   if(tf == "12" || tf == "M12") return PERIOD_M12;
   if(tf == "15" || tf == "M15") return PERIOD_M15;
   if(tf == "20" || tf == "M20") return PERIOD_M20;
   if(tf == "30" || tf == "M30") return PERIOD_M30;
   if(tf == "60" || tf == "H1" || tf == "1H") return PERIOD_H1;
   if(tf == "120" || tf == "H2" || tf == "2H") return PERIOD_H2;
   if(tf == "180" || tf == "H3" || tf == "3H") return PERIOD_H3;
   if(tf == "240" || tf == "H4" || tf == "4H") return PERIOD_H4;
   if(tf == "360" || tf == "H6" || tf == "6H") return PERIOD_H6;
   if(tf == "480" || tf == "H8" || tf == "8H") return PERIOD_H8;
   if(tf == "720" || tf == "H12" || tf == "12H") return PERIOD_H12;
   if(tf == "D" || tf == "1D" || tf == "D1" || tf == "1440") return PERIOD_D1;
   if(tf == "W" || tf == "1W" || tf == "W1" || tf == "10080") return PERIOD_W1;
   if(tf == "M" || tf == "1MO" || tf == "MN" || tf == "MN1" || tf == "43200") return PERIOD_MN1;
   return PERIOD_M15;
}

void NcAddHotSymbol(string sym)
{
   if(sym == "") return;
   if(!SymbolInfoInteger(sym, SYMBOL_EXIST)) return;
   SymbolSelect(sym, true);
   int cur = ArraySize(g_ncHotSyms);
   for(int i = 0; i < cur; i++)
   {
      if(g_ncHotSyms[i] == sym) return;
   }
   if(cur >= 40)
   {
      for(int i = 1; i < cur; i++)
      {
         g_ncHotSyms[i - 1] = g_ncHotSyms[i];
         g_ncHotLastTickMs[i - 1] = g_ncHotLastTickMs[i];
         g_ncHotLastBid[i - 1] = g_ncHotLastBid[i];
         g_ncHotLastAsk[i - 1] = g_ncHotLastAsk[i];
      }
      cur--;
   }
   ArrayResize(g_ncHotSyms, cur + 1);
   ArrayResize(g_ncHotLastTickMs, cur + 1);
   ArrayResize(g_ncHotLastBid, cur + 1);
   ArrayResize(g_ncHotLastAsk, cur + 1);
   g_ncHotSyms[cur] = sym;
   g_ncHotLastTickMs[cur] = 0;
   g_ncHotLastBid[cur] = 0;
   g_ncHotLastAsk[cur] = 0;
}

void NcSeedHotFromMarketWatch()
{
   int sel = SymbolsTotal(true);
   int cap = MathMin(sel, 24);
   for(int i = 0; i < cap; i++)
   {
      string sym = SymbolName(i, true);
      if(sym != "") NcAddHotSymbol(sym);
   }
   if(Symbol() != "") NcAddHotSymbol(Symbol());
}

void NcEnsureDirs()
{
   FolderCreate(NC_BASE_DIR);
   FolderCreate(NC_INBOX_DIR);
   FolderCreate(NC_REQ_DIR);
   FolderCreate(NC_RES_DIR);
}

void NcWriteStatus()
{
   bool termConnected = (bool)TerminalInfoInteger(TERMINAL_CONNECTED);
   long login = AccountInfoInteger(ACCOUNT_LOGIN);
   string server = AccountInfoString(ACCOUNT_SERVER);
   string company = AccountInfoString(ACCOUNT_COMPANY);
   string accName = AccountInfoString(ACCOUNT_NAME);
   string currency = AccountInfoString(ACCOUNT_CURRENCY);
   double balance = AccountInfoDouble(ACCOUNT_BALANCE);
   double equity = AccountInfoDouble(ACCOUNT_EQUITY);
   long leverage = AccountInfoInteger(ACCOUNT_LEVERAGE);
   int symTotal = SymbolsTotal(false);
   int selTotal = SymbolsTotal(true);
   long offSec = NcCurrentServerOffsetSec();
   ulong nowMs = NcNowUtcMs();
   bool isDemo = (AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO);

   string json = StringFormat(
      "{\"ok\":true,\"bridge\":\"mt5\",\"mode\":\"%s\",\"terminalConnected\":%s,\"login\":%I64d,\"server\":\"%s\",\"company\":\"%s\",\"accountName\":\"%s\",\"currency\":\"%s\",\"demo\":%s,\"balance\":%.2f,\"equity\":%.2f,\"leverage\":%I64d,\"symbolCount\":%d,\"marketWatchCount\":%d,\"serverOffsetSec\":%I64d,\"updatedAtMs\":%I64u}",
      NcJsonEscape(g_ncMode),
      termConnected ? "true" : "false",
      login,
      NcJsonEscape(server),
      NcJsonEscape(company),
      NcJsonEscape(accName),
      NcJsonEscape(currency),
      isDemo ? "true" : "false",
      balance,
      equity,
      leverage,
      symTotal,
      selTotal,
      offSec,
      nowMs
   );
   NcWriteUtf8Atomic(NC_STATUS_FILE, json);
   if(g_ncMode == "service")
   {
      NcWriteUtf8Atomic(NC_SVC_LOCK, StringFormat("%I64u", nowMs));
   }
}

void NcExportSymbols()
{
   int total = SymbolsTotal(false);
   long login = AccountInfoInteger(ACCOUNT_LOGIN);
   string server = AccountInfoString(ACCOUNT_SERVER);
   string company = AccountInfoString(ACCOUNT_COMPANY);
   long offSec = NcCurrentServerOffsetSec();
   ulong nowMs = NcNowUtcMs();

   uchar buf[];
   ArrayResize(buf, 65536);
   int used = 0;
   NcAppendUtf8Bytes(buf, used, StringFormat(
      "{\"ok\":true,\"login\":%I64d,\"server\":\"%s\",\"company\":\"%s\",\"serverOffsetSec\":%I64d,\"updatedAtMs\":%I64u,\"symbols\":[",
      login,
      NcJsonEscape(server),
      NcJsonEscape(company),
      offSec,
      nowMs
   ));

   for(int i = 0; i < total; i++)
   {
      string sym = SymbolName(i, false);
      if(sym == "") continue;
      string desc = SymbolInfoString(sym, SYMBOL_DESCRIPTION);
      string path = SymbolInfoString(sym, SYMBOL_PATH);
      int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      double pt = SymbolInfoDouble(sym, SYMBOL_POINT);
      double cs = SymbolInfoDouble(sym, SYMBOL_TRADE_CONTRACT_SIZE);
      bool selected = (bool)SymbolInfoInteger(sym, SYMBOL_SELECT);
      string cat = NcClassifyType(sym, path);

      string item = StringFormat(
         "%s{\"t\":\"%s\",\"d\":\"%s\",\"p\":\"%s\",\"dig\":%d,\"pt\":%.8f,\"cs\":%.2f,\"sel\":%s,\"type\":\"%s\"}",
         (i > 0 ? "," : ""),
         NcJsonEscape(sym),
         NcJsonEscape(desc),
         NcJsonEscape(path),
         digits,
         pt,
         cs,
         selected ? "true" : "false",
         NcJsonEscape(cat)
      );
      NcAppendUtf8Bytes(buf, used, item);
   }
   NcAppendUtf8Bytes(buf, used, "]}");
   NcWriteBytesAtomic(NC_SYMBOLS_FILE, buf, used);
}

void NcExportQuotes()
{
   long offSec = NcCurrentServerOffsetSec();
   ulong nowMs = NcNowUtcMs();
   string seen[];
   int seenCount = 0;
   uchar buf[];
   ArrayResize(buf, 16384);
   int used = 0;
   NcAppendUtf8Bytes(buf, used, StringFormat("{\"ok\":true,\"serverOffsetSec\":%I64d,\"updatedAtMs\":%I64u,\"quotes\":[", offSec, nowMs));

   bool first = true;
   int selTotal = SymbolsTotal(true);
   int hotTotal = ArraySize(g_ncHotSyms);

   for(int pass = 0; pass < 2; pass++)
   {
      int n = (pass == 0) ? hotTotal : MathMin(selTotal, 200);
      for(int i = 0; i < n; i++)
      {
         string sym = (pass == 0) ? g_ncHotSyms[i] : SymbolName(i, true);
         if(sym == "") continue;
         bool dup = false;
         for(int j = 0; j < seenCount; j++)
         {
            if(seen[j] == sym) { dup = true; break; }
         }
         if(dup) continue;
         ArrayResize(seen, seenCount + 1);
         seen[seenCount++] = sym;

         MqlTick tick;
         if(!SymbolInfoTick(sym, tick)) continue;
         double price = (tick.bid > 0) ? tick.bid : (tick.last > 0 ? tick.last : tick.ask);
         if(price <= 0) continue;
         int digits = MathMax(0, MathMin(8, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)));
         long tickMs = ((long)tick.time_msc) - (offSec * 1000);
         if(tickMs <= 0) continue;
         string item = StringFormat(
            "%s{\"symbol\":\"%s\",\"bid\":%s,\"ask\":%s,\"price\":%s,\"time\":%I64d,\"digits\":%d}",
            first ? "" : ",",
            NcJsonEscape(sym),
            DoubleToString(tick.bid, digits),
            DoubleToString(tick.ask, digits),
            DoubleToString(price, digits),
            tickMs,
            digits
         );
         first = false;
         NcAppendUtf8Bytes(buf, used, item);
      }
   }
   NcAppendUtf8Bytes(buf, used, "]}");
   NcWriteBytesAtomic(NC_QUOTES_FILE, buf, used);
}

void NcPruneInboxIfNeeded()
{
   string found = "";
   long search = FileFindFirst(NC_INBOX_DIR + "\\ticks_*.json", found);
   if(search == INVALID_HANDLE) return;
   string files[];
   int fn = 0;
   do
   {
      if(found != "")
      {
         ArrayResize(files, fn + 1);
         files[fn++] = found;
      }
   }
   while(FileFindNext(search, found));
   FileFindClose(search);
   if(fn > 30)
   {
      ArraySort(files);
      for(int i = 0; i < fn - 30; i++)
         FileDelete(NC_INBOX_DIR + "\\" + files[i]);
   }
}

void NcEmitHotTicks()
{
   int n = ArraySize(g_ncHotSyms);
   if(n <= 0) return;
   long offSec = NcCurrentServerOffsetSec();
   ulong nowMs = NcNowUtcMs();
   string items = "";
   int count = 0;

   for(int i = 0; i < n; i++)
   {
      string sym = g_ncHotSyms[i];
      MqlTick tick;
      if(!SymbolInfoTick(sym, tick)) continue;
      double price = (tick.bid > 0) ? tick.bid : (tick.last > 0 ? tick.last : tick.ask);
      if(price <= 0) continue;
      if(tick.time_msc == g_ncHotLastTickMs[i] &&
         MathAbs(tick.bid - g_ncHotLastBid[i]) < 1e-12 &&
         MathAbs(tick.ask - g_ncHotLastAsk[i]) < 1e-12)
         continue;

      g_ncHotLastTickMs[i] = tick.time_msc;
      g_ncHotLastBid[i] = tick.bid;
      g_ncHotLastAsk[i] = tick.ask;

      int digits = MathMax(0, MathMin(8, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)));
      long tickMs = ((long)tick.time_msc) - (offSec * 1000);
      if(tickMs <= 0) continue;
      if(count > 0) items += ",";
      items += StringFormat(
         "{\"symbol\":\"%s\",\"bid\":%s,\"ask\":%s,\"last\":%s,\"digits\":%d,\"timeMs\":%I64d}",
         NcJsonEscape(sym),
         DoubleToString(tick.bid, digits),
         DoubleToString(tick.ask, digits),
         DoubleToString(tick.last, digits),
         digits,
         tickMs
      );
      count++;
   }

   if(count > 0)
   {
      w2Dirty=true;
      if(ArraySize(g_ncHotSyms)>0)w2ActiveAt=GetTickCount64();
      g_ncTickSeq++;
      string name = StringFormat("%s\\ticks_%010I64u.json", NC_INBOX_DIR, g_ncTickSeq);
      NcWriteUtf8Atomic(name, "{\"type\":\"batch_ticks\",\"ticks\":[" + items + "]}");
      if((g_ncTickSeq % 40) == 0) NcPruneInboxIfNeeded();
   }
}

void NcWriteResError(string reqId, string errMsg)
{
   NcWriteUtf8Atomic(
      StringFormat("%s\\%s.json", NC_RES_DIR, reqId),
      StringFormat("{\"ok\":false,\"error\":\"%s\"}", NcJsonEscape(errMsg))
   );
}

void NcHandleBarsRequest(string reqId, string rawSym, string tfStr, long toSec, int reqCount)
{
   string sym = rawSym;
   StringTrimLeft(sym);
   StringTrimRight(sym);
   if(!SymbolInfoInteger(sym, SYMBOL_EXIST))
   {
      // Case-insensitive lookup fallback across broker catalog
      int total = SymbolsTotal(false);
      string targetUp = sym;
      StringToUpper(targetUp);
      for(int i = 0; i < total; i++)
      {
         string cand = SymbolName(i, false);
         string candUp = cand;
         StringToUpper(candUp);
         if(candUp == targetUp) { sym = cand; break; }
      }
   }
   if(!SymbolInfoInteger(sym, SYMBOL_EXIST))
   {
      NcWriteResError(reqId, "Unknown MT5 symbol: " + rawSym);
      return;
   }

   SymbolSelect(sym, true);
   NcAddHotSymbol(sym);

   ENUM_TIMEFRAMES period = NcParseTf(tfStr);
   int maxCap = (toSec <= 0 && (period == PERIOD_W1 || period == PERIOD_MN1)) ? 350 : 2500;
   int count = MathMin(maxCap, MathMax(1, reqCount));
   long offSec = NcCurrentServerOffsetSec();
   int digits = MathMax(0, MathMin(8, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)));

   MqlRates rates[];
   ArraySetAsSeries(rates, false);
   int copied = 0;
   ulong tStart = GetTickCount64();
   for(int attempt = 0; attempt < 3; attempt++)
   {
      ResetLastError();
      if(toSec > 0)
      {
         datetime stopSrv = (datetime)(toSec + offSec);
         copied = CopyRates(sym, period, stopSrv, count, rates);
      }
      else
      {
         copied = CopyRates(sym, period, 0, count, rates);
      }
      if(copied > 0) break;
      if(IsStopped()) return;
      if((GetTickCount64() - tStart) >= 3500) break;
      Sleep(120);
   }
   if(copied <= 0)
      Print("[NoobChart] CopyRates pending/empty sym=", sym, " tf=", tfStr, " copied=", copied, " err=", GetLastError());

   uchar buf[];
   ArrayResize(buf, 65536);
   int used = 0;
   NcAppendUtf8Bytes(buf, used, StringFormat(
      "{\"ok\":true,\"symbol\":\"%s\",\"tf\":\"%s\",\"digits\":%d,\"serverOffsetSec\":%I64d,\"bars\":[",
      NcJsonEscape(sym),
      NcJsonEscape(tfStr),
      digits,
      offSec
   ));

   int emitted = 0;
   for(int i = 0; i < copied; i++)
   {
      long barMs = ((long)rates[i].time - offSec) * 1000;
      if(toSec > 0 && barMs > toSec * 1000) continue;
      long vol = (long)(rates[i].tick_volume > 0 ? rates[i].tick_volume : rates[i].real_volume);
      string row = StringFormat(
         "%s[%I64d,%s,%s,%s,%s,%I64d]",
         emitted > 0 ? "," : "",
         barMs,
         DoubleToString(rates[i].open, digits),
         DoubleToString(rates[i].high, digits),
         DoubleToString(rates[i].low, digits),
         DoubleToString(rates[i].close, digits),
         vol
      );
      NcAppendUtf8Bytes(buf, used, row);
      emitted++;
   }
   NcAppendUtf8Bytes(buf, used, "]}");
   NcWriteBytesAtomic(StringFormat("%s\\%s.json", NC_RES_DIR, reqId), buf, used);
}

void NcProcessReqFile(string fileName)
{
   string rel = NC_REQ_DIR + "\\" + fileName;
   int h = FileOpen(rel, FILE_READ | FILE_BIN);
   if(h == INVALID_HANDLE) return;
   int sz = (int)FileSize(h);
   uchar bytes[];
   if(sz > 0)
   {
      ArrayResize(bytes, sz);
      FileReadArray(h, bytes, 0, sz);
   }
   FileClose(h);
   FileDelete(rel);
   if(sz <= 0) return;

   string line = CharArrayToString(bytes, 0, sz, CP_UTF8);
   StringTrimRight(line);
   string parts[];
   int n = StringSplit(line, '|', parts);
   if(n < 2) return;
   string cmd = parts[0];
   string reqId = parts[1];

   if(cmd == "PING")
   {
      NcWriteStatus();
      NcExportSymbols();
      NcWriteUtf8Atomic(StringFormat("%s\\%s.json", NC_RES_DIR, reqId), "{\"ok\":true,\"pong\":true}");
      return;
   }
   if(cmd == "REFRESH_SYMBOLS")
   {
      NcExportSymbols();
      NcWriteStatus();
      NcWriteUtf8Atomic(StringFormat("%s\\%s.json", NC_RES_DIR, reqId), "{\"ok\":true,\"refreshed\":true}");
      return;
   }
   if(cmd == "WATCH" && n >= 3)
   {
      string syms[];
      int sc = StringSplit(parts[2], ',', syms);
      for(int i = 0; i < sc; i++)
      {
         string s = syms[i];
         StringTrimLeft(s);
         StringTrimRight(s);
         if(s != "") NcAddHotSymbol(s);
      }
      NcExportQuotes();
      NcWriteUtf8Atomic(StringFormat("%s\\%s.json", NC_RES_DIR, reqId), "{\"ok\":true}");
      return;
   }
   if(cmd == "BARS" && n >= 4)
   {
      string sym = parts[2];
      string tf = parts[3];
      long toSec = (n >= 5) ? StringToInteger(parts[4]) : 0;
      int cnt = (n >= 6) ? (int)StringToInteger(parts[5]) : 1000;
      NcHandleBarsRequest(reqId, sym, tf, toSec, cnt);
   }
}

void NcProcessPendingReqs()
{
   string found = "";
   long search = FileFindFirst(NC_REQ_DIR + "\\*.req", found);
   if(search == INVALID_HANDLE) return;
   string queue[];
   int qn = 0;
   do
   {
      if(found != "" && StringFind(found, ".tmp") < 0)
      {
         ArrayResize(queue, qn + 1);
         queue[qn++] = found;
      }
   }
   while(FileFindNext(search, found));
   FileFindClose(search);

   for(int i = 0; i < qn; i++)
   {
      if(IsStopped()) break;
      NcProcessReqFile(queue[i]);
   }
}

bool NcShouldYieldEaToService()
{
   if(g_ncMode == "service") return false;
   ulong tc = GetTickCount64();
   if(tc - g_ncLastSvcCheckMs < 1500 && g_ncLastSvcCheckMs != 0) return g_ncYieldToService;
   g_ncLastSvcCheckMs = tc;
   if(!FileIsExist(NC_SVC_LOCK))
   {
      g_ncYieldToService = false;
      return false;
   }
   int h = FileOpen(NC_SVC_LOCK, FILE_READ | FILE_BIN);
   if(h == INVALID_HANDLE)
   {
      g_ncYieldToService = false;
      return false;
   }
   int sz = (int)FileSize(h);
   uchar b[];
   if(sz > 0)
   {
      ArrayResize(b, sz);
      FileReadArray(h, b, 0, sz);
   }
   FileClose(h);
   if(sz <= 0)
   {
      g_ncYieldToService = false;
      return false;
   }
   ulong hbMs = (ulong)StringToInteger(CharArrayToString(b, 0, sz, CP_UTF8));
   ulong nowMs = NcNowUtcMs();
   g_ncYieldToService = (nowMs >= hbMs && (nowMs - hbMs) < 6000);
   return g_ncYieldToService;
}

void NcCleanDir(string dirRel, string pattern)
{
   string found = "";
   long search = FileFindFirst(dirRel + "\\" + pattern, found);
   if(search == INVALID_HANDLE) return;
   string files[];
   int fn = 0;
   do
   {
      if(found != "")
      {
         ArrayResize(files, fn + 1);
         files[fn++] = found;
      }
   }
   while(FileFindNext(search, found));
   FileFindClose(search);
   for(int i = 0; i < fn; i++)
      FileDelete(dirRel + "\\" + files[i]);
}

void NcBridgeInit(string modeName)
{
   g_ncMode = modeName;
   NcEnsureDirs();
   if(NcShouldYieldEaToService()) return;
   // Leave queued messages and concurrent request files intact on startup.
   g_ncTickSeq=(ulong)TimeGMT()*1000;
   NcSeedHotFromMarketWatch();
   g_ncLastLogin = AccountInfoInteger(ACCOUNT_LOGIN);
   g_ncLastServer = AccountInfoString(ACCOUNT_SERVER);
   g_ncLastSymTotal = SymbolsTotal(false);
   g_ncLastSelTotal = SymbolsTotal(true);
   for(int i=0;i<ArraySize(g_ncHotSyms);i++){
      MqlTick t={};
      if(!SymbolInfoTick(g_ncHotSyms[i],t))continue;
      g_ncHotLastTickMs[i]=t.time_msc;g_ncHotLastBid[i]=t.bid;g_ncHotLastAsk[i]=t.ask;
   }
   NcWriteStatus();
   NcExportSymbols();
   NcExportQuotes();
   ulong tc = GetTickCount64();
   g_ncLastStatusMs = tc;
   g_ncLastSymbolsMs = tc;
   g_ncLastQuotesMs = tc;
}

void NcBridgeLoopStep()
{
   if(NcShouldYieldEaToService()) return;

   NcProcessPendingReqs();
   bool online=(bool)TerminalInfoInteger(TERMINAL_CONNECTED);
   if(online && !w2WasOnline) {
      for(int i=0;i<ArraySize(g_ncHotSyms);i++)SymbolSelect(g_ncHotSyms[i],true);
      w2Dirty=true;
   }
   w2WasOnline=online;
   if(online)NcEmitHotTicks();

   ulong tc = GetTickCount64();
   long login = AccountInfoInteger(ACCOUNT_LOGIN);
   string server = AccountInfoString(ACCOUNT_SERVER);
   if(tc-w2InspectAt<800 && login==g_ncLastLogin && server==g_ncLastServer)return;
   w2InspectAt=tc;
   int symTotal = SymbolsTotal(false);
   int selTotal = SymbolsTotal(true);

   if(login != g_ncLastLogin || server != g_ncLastServer || symTotal != g_ncLastSymTotal || selTotal != g_ncLastSelTotal || (tc - g_ncLastSymbolsMs) > 120000)
   {
      g_ncLastLogin = login;
      g_ncLastServer = server;
      g_ncLastSymTotal = symTotal;
      if(selTotal != g_ncLastSelTotal)
      {
         g_ncLastSelTotal = selTotal;
         NcSeedHotFromMarketWatch();
      }
      NcExportSymbols();
      g_ncLastSymbolsMs = tc;
   }

   if((tc - g_ncLastStatusMs) >= 2150)
   {
      NcWriteStatus();
      g_ncLastStatusMs = tc;
   }

   if((w2Dirty && tc-g_ncLastQuotesMs>=800) || tc-g_ncLastQuotesMs>=15000)
   {
      NcExportQuotes();
      w2Dirty=false;
      g_ncLastQuotesMs = tc;
   }
}
