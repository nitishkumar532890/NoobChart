// Dedicated Worker 2 service. No DLLs, web requests or automated strategies.
#property service
#property version "1.00"
#define DIR "noobchart_w2\\"
string readFile(string name){
   int h=FileOpen(DIR+name,FILE_READ|FILE_TXT|FILE_ANSI|FILE_SHARE_READ,'\t',CP_UTF8);
   if(h==INVALID_HANDLE) return "";
   string line=FileReadString(h);
   FileClose(h);
   return line;
}
void writeFile(string name,string value){
   int h=FileOpen(DIR+name+".tmp",FILE_WRITE|FILE_TXT|FILE_ANSI,'\t',CP_UTF8);
   if(h==INVALID_HANDLE)return;
   FileWriteString(h,value);
   FileClose(h);
   FileMove(DIR+name+".tmp",0,DIR+name,FILE_REWRITE);
}
string identity(){
   return (string)AccountInfoInteger(ACCOUNT_LOGIN)+"|"+AccountInfoString(ACCOUNT_SERVER)+"|"+(string)AccountInfoInteger(ACCOUNT_TRADE_MODE);
}
bool allowed(){
   return TerminalInfoInteger(TERMINAL_CONNECTED) && TerminalInfoInteger(TERMINAL_TRADE_ALLOWED)
     && AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) && AccountInfoInteger(ACCOUNT_TRADE_EXPERT) && MQLInfoInteger(MQL_TRADE_ALLOWED);
}
bool fresh(MqlTick &t){
   long age=(long)TimeTradeServer()-(long)t.time;
   return age>=-2 && age<=10 && t.bid>0 && t.ask>=t.bid;
}
string price(double v,int digits){return DoubleToString(v,digits);}
void publish(string symbol){
   MqlTick tick={};
   bool quoted=symbol!="" && SymbolInfoTick(symbol,tick);
   int d=quoted?(int)SymbolInfoInteger(symbol,SYMBOL_DIGITS):5;
   string line=identity()+"|"+(string)TerminalInfoInteger(TERMINAL_CONNECTED)+"|"+(allowed()?"1":"0")+"|"+symbol
    +"|"+price(tick.bid,d)+"|"+price(tick.ask,d)+"|"+(quoted&&fresh(tick)?"1":"0")
    +"|"+price(AccountInfoDouble(ACCOUNT_BALANCE),2)+"|"+price(AccountInfoDouble(ACCOUNT_EQUITY),2)
    +"|"+AccountInfoString(ACCOUNT_CURRENCY)+"|"+price(AccountInfoDouble(ACCOUNT_MARGIN_FREE),2)
    +"|"+(string)PositionsTotal()+"|"+(string)OrdersTotal()
    +"|"+price(SymbolInfoDouble(symbol,SYMBOL_VOLUME_MIN),8)+"|"+price(SymbolInfoDouble(symbol,SYMBOL_VOLUME_STEP),8)
    +"|"+price(SymbolInfoDouble(symbol,SYMBOL_VOLUME_MAX),8);
   for(int i=0;i<PositionsTotal();i++){
      ulong id=PositionGetTicket(i);
      if(id>0) line+="\n"+PositionGetString(POSITION_SYMBOL)+"  "+(PositionGetInteger(POSITION_TYPE)==POSITION_TYPE_BUY?"Buy":"Sell")
        +"  "+(string)PositionGetDouble(POSITION_VOLUME)+" lots    P/L "+price(PositionGetDouble(POSITION_PROFIT),2);
   }
   for(int i=0;i<OrdersTotal();i++){
      ulong id=OrderGetTicket(i);
      if(id>0) line+="\n"+OrderGetString(ORDER_SYMBOL)+"  "+StringSubstr(EnumToString((ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE)),11)
        +"  "+(string)OrderGetDouble(ORDER_VOLUME_CURRENT)+" @ "+(string)OrderGetDouble(ORDER_PRICE_OPEN);
   }
   writeFile("state",line);
}
bool numeric(string s){
   int dots=0;
   if(StringLen(s)<1||StringLen(s)>22 || s==".")return false;
   for(int i=0;i<StringLen(s);i++){
      ushort c=StringGetCharacter(s,i);
      if(c=='.'){if(++dots>1)return false;}
      else if(c<'0'||c>'9')return false;
   }
   return MathIsValidNumber(StringToDouble(s));
}
// id | expiry | login | server | mode | symbol | order type | lots | entry | sl | tp | quoted price
string handle(string &v[]){
   string account=v[2]+"|"+v[3]+"|"+v[4], sym=v[5];
   if(StringLen(v[6])!=1||!numeric(v[6])||StringToInteger(v[6])>5||!numeric(v[1]))return "Invalid request";
   for(int i=7;i<12;i++)if(!numeric(v[i]))return "Invalid amount";
   long expires=StringToInteger(v[1]);
   MqlTradeRequest r={};
   r.symbol=sym;
   r.magic=45112;
   r.comment="W2-"+StringSubstr(v[0],0,18);
   r.volume=StringToDouble(v[7]); r.sl=StringToDouble(v[9]); r.tp=StringToDouble(v[10]);
   r.type=(ENUM_ORDER_TYPE)StringToInteger(v[6]);
   bool buy=((int)r.type%2)==0, pending=(int)r.type>=2;
   r.action=pending?TRADE_ACTION_PENDING:TRADE_ACTION_DEAL;
   long flags=SymbolInfoInteger(sym,SYMBOL_FILLING_MODE);
   if(pending)r.type_filling=ORDER_FILLING_RETURN;
   else if((flags&SYMBOL_FILLING_FOK)!=0)r.type_filling=ORDER_FILLING_FOK;
   else if((flags&SYMBOL_FILLING_IOC)!=0)r.type_filling=ORDER_FILLING_IOC;
   else if(SymbolInfoInteger(sym,SYMBOL_TRADE_EXEMODE)!=SYMBOL_TRADE_EXECUTION_MARKET)r.type_filling=ORDER_FILLING_RETURN;
   else return "Unsupported filling policy";
   double step=SymbolInfoDouble(sym,SYMBOL_VOLUME_STEP),point=SymbolInfoDouble(sym,SYMBOL_POINT);
   if(step<=0||point<=0||r.volume<SymbolInfoDouble(sym,SYMBOL_VOLUME_MIN)||r.volume>SymbolInfoDouble(sym,SYMBOL_VOLUME_MAX)
     ||MathAbs(r.volume/step-MathRound(r.volume/step))>0.000001)return "Invalid lot size";
   r.deviation=10;
   for(int pass=0;pass<2;pass++){
      if(IsStopped()||!allowed()||account!=identity()) return "Account changed or trading disabled";
      if(expires<(long)TimeGMT()||expires>(long)TimeGMT()+32)return "Ticket expired";
      MqlTick t={};
      if(!SymbolInfoTick(sym,t)||!fresh(t))return "No fresh price";
      double market=buy?t.ask:t.bid;
      if(!pending && MathAbs(market-StringToDouble(v[11]))>point*10)return "Quote moved. Review again";
      r.price=pending?StringToDouble(v[8]):market;
      if(r.price<=0 || (r.sl>0 && (buy?r.sl>=r.price:r.sl<=r.price)) || (r.tp>0 && (buy?r.tp<=r.price:r.tp>=r.price)))return "Check stop or target";
      if(pending && ((r.type==ORDER_TYPE_BUY_LIMIT||r.type==ORDER_TYPE_SELL_STOP)?r.price>=market:r.price<=market))return "Invalid entry price";
      MqlTradeCheckResult check={};
      if(!OrderCheck(r,check)||check.retcode!=0)return "Check rejected "+(string)check.retcode+" "+check.comment;
      if(pass==0){
         string summary=(v[4]=="0"?"DEMO":(v[4]=="2"?"REAL MONEY":"CONTEST"))+"   "+v[2]+"   "+v[3]+"\n"
           +StringSubstr(EnumToString(r.type),11)+"   "+sym+"   "+v[7]+" lots\n"
           +(pending?"Entry "+v[8]:"Market near "+v[11]+" (fill price may vary)")+"\nSL "+v[9]+"    TP "+v[10]+"   (0 = none)\nSend this order?";
         if(MessageBox(summary,"NoobChart Worker 2",MB_YESNO|MB_DEFBUTTON2|MB_ICONWARNING)!=IDYES)return "Cancelled";
      }
   }
   MqlTradeResult result={};
   if(!allowed()||identity()!=account||IsStopped()||expires<(long)TimeGMT())return "Expired or account changed";
   bool sent=OrderSend(r,result);
   string kind="Check MT5 before retrying";
   if(sent && result.retcode==TRADE_RETCODE_DONE)kind="Completed";
   if(sent && result.retcode==TRADE_RETCODE_DONE_PARTIAL)kind="Partial fill";
   if(sent && result.retcode==TRADE_RETCODE_PLACED)kind="Placed";
   return kind+" · "+(string)result.retcode+" "+result.comment+" · order "+(string)result.order+" · deal "+(string)result.deal;
}
void OnStart(){
   FolderCreate("noobchart_w2");
   // A manually started Service and the Startup Script cannot both claim tickets.
   int owner=FileOpen(DIR+"owner",FILE_READ|FILE_WRITE|FILE_BIN);
   if(owner==INVALID_HANDLE)return;
   while(!IsStopped()){
      string sub[],v[];
      if(StringSplit(readFile("watch"),'|',sub)==2 && MathAbs((long)TimeGMT()-StringToInteger(sub[0]))<5){
         if(FileIsExist(DIR+"request")&&FileMove(DIR+"request",0,DIR+"claimed",FILE_REWRITE)){
            string req=readFile("claimed");
            if(StringSplit(req,'|',v)==12 && StringLen(v[0])==32 && v[0]!=readFile("last")){
               writeFile("last",v[0]);
               if(readFile("last")==v[0])writeFile("result",v[0]+"|"+handle(v));
            }
         }
         publish(sub[1]);
         Sleep(350);
      } else Sleep(1250);
   }
   FileClose(owner);
}
