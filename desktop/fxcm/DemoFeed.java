import com.fxcm.external.api.transport.*;
import com.fxcm.fix.*;
import com.fxcm.fix.pretrade.*;
import com.fxcm.messaging.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;

// Demo-only transport. The only outgoing requests are session metadata and prices.
public final class DemoFeed {
 static final PrintStream out=System.out;
 static final CountDownLatch ready=new CountDownLatch(1);
 static volatile TradingSessionStatus session;
 static IGateway gateway;
 static final Map<String,String> history=new ConcurrentHashMap<>(), streams=new ConcurrentHashMap<>();
 static final Map<String,Long> snaps=new ConcurrentHashMap<>();
 static final Set<String> watching=ConcurrentHashMap.newKeySet();
 static final Map<String,IFXCMTimingInterval> intervals=new HashMap<>();
 static {
   intervals.put("1",FXCMTimingIntervalFactory.MIN1);
   intervals.put("5",FXCMTimingIntervalFactory.MIN5);
   intervals.put("15",FXCMTimingIntervalFactory.MIN15);
   intervals.put("30",FXCMTimingIntervalFactory.MIN30);
   intervals.put("60",FXCMTimingIntervalFactory.HOUR1);
   intervals.put("120",FXCMTimingIntervalFactory.HOUR2);
   intervals.put("240",FXCMTimingIntervalFactory.HOUR4);
   intervals.put("D",FXCMTimingIntervalFactory.DAY1);
   intervals.put("W",FXCMTimingIntervalFactory.WEEK1);
   intervals.put("M",FXCMTimingIntervalFactory.MONTH1);
 }
 static void message(ITransportable m) {
   try{receive(m);}catch(Exception ignored){out.println("invalid-message");}
 }
 static synchronized void receive(ITransportable m) throws Exception {
   if(m instanceof TradingSessionStatus) {
     session=(TradingSessionStatus)m;
     ready.countDown();
   }
   if(m instanceof MarketDataRequestReject){
     MarketDataRequestReject reject=(MarketDataRequestReject)m;
     String id=String.valueOf(reject.getRequestID());
     String key=history.get(id), name=streams.get(id);
     if(key!=null)return; // FXCM can reject an empty weekend segment before returning older candles.
     if(name!=null)out.println("watch-notice "+name);
   }
   if(!(m instanceof MarketDataSnapshot))return;
   MarketDataSnapshot q=(MarketDataSnapshot)m;
   String sym=q.getInstrument().getSymbol();
   String id=String.valueOf(q.getRequestID()),key=history.get(id);
   if(key!=null){
     if(q.getOpenTimestamp()!=null && q.getBidClose()>0)
        out.println("bar "+key+" "+q.getOpenTimestamp().getTime()+" "+q.getBidOpen()+" "+q.getBidHigh()+" "+q.getBidLow()+" "+q.getBidClose()+" "+q.getTickVolume());
     if(q.getFXCMContinuousFlag()==IFixDefs.FXCMCONTINUOUS_END){history.remove(id);out.println("end "+key);}
   }else if(watching.contains(sym) && (q.getRequestID()==null || id.isEmpty() || streams.containsKey(id) || snaps.containsKey(id))) {
     UTCTimestamp time=q.getTimestamp();
     if(time==null)time=q.getCloseTimestamp();
     if(time!=null && q.getBidClose()>0)out.println("tick "+sym+" "+time.getTime()+" "+q.getBidClose()+" "+q.getAskClose());
   }
 }
 static synchronized void load(String cmd) throws Exception {
   String[] p=cmd.split(" ");
   if(p.length<2)return;
   if(p[0].equals("snap")){
     // Batched live quote snapshot fallback when FXCM's external bbo push server is unreachable.
     long now=System.currentTimeMillis();
     snaps.entrySet().removeIf(en->now-en.getValue()>30000);
     MarketDataRequest sreq=new MarketDataRequest();
     sreq.setMDEntryTypeSet(MarketDataRequest.MDENTRYTYPESET_BIDASK);
     sreq.setSubscriptionRequestType(SubscriptionRequestTypeFactory.SNAPSHOT);
     int added=0;
     for(int i=1;i<p.length&&added<12;i++){
       if(!p[i].matches("[a-zA-Z0-9./_-]{1,32}"))continue;
       TradingSecurity inst=session.getSecurity(p[i]);
       if(inst!=null){sreq.addRelatedSymbol(inst);added++;}
     }
     if(added>0)snaps.put(gateway.sendMessage(sreq),now);
     return;
   }
   if(!p[1].matches("[a-zA-Z0-9./_-]{1,32}"))return;
   String name=p[1];
   TradingSecurity instrument=session.getSecurity(name);
   if(instrument==null){out.println("missing "+name);return;}
   MarketDataRequest req=new MarketDataRequest();
   req.addRelatedSymbol(instrument);
   req.setMDEntryTypeSet(MarketDataRequest.MDENTRYTYPESET_ALL);
   if(p[0].equals("watch")&&watching.add(name)){
     req.setSubscriptionRequestType(SubscriptionRequestTypeFactory.SUBSCRIBE);
     streams.put(gateway.sendMessage(req),name);
     out.println("requested "+name);
   }else if(p[0].equals("unwatch")&&watching.remove(name)){
     req.setSubscriptionRequestType(SubscriptionRequestTypeFactory.UNSUBSCRIBE);
     gateway.sendMessage(req);
     streams.values().removeIf(name::equals);
   }else if(p[0].equals("bars") && p.length==5 && intervals.containsKey(p[2]) && p[4].matches("[0-9]+")){
     req.setSubscriptionRequestType(SubscriptionRequestTypeFactory.SNAPSHOT);
     req.setResponseFormat(IFixDefs.MSGTYPE_FXCMRESPONSE);
     req.setFXCMTimingInterval(intervals.get(p[2]));
     long end=Long.parseLong(p[3]);
     long minutes=p[2].equals("W")?10080:p[2].equals("D")?1440:p[2].equals("M")?43200:Integer.parseInt(p[2]);
     // Exchange-listed equities have fewer trading hours in a calendar week.
     // A wider window avoids three sequential SDK requests for 300 intraday bars.
     int periods=name.contains(".") && minutes<=240 ? 2000 : 550;
     Date from=new Date(Math.max(946684800000L,(end>0?end:System.currentTimeMillis())-(minutes*periods+4320)*60000L));
     req.setFXCMStartDate(new UTCDate(from));
     req.setFXCMStartTime(new UTCTimeOnly(from));
     if(end>0){
       req.setFXCMEndDate(new UTCDate(new Date(end)));
       req.setFXCMEndTime(new UTCTimeOnly(new Date(end)));
     }
     history.put(gateway.sendMessage(req),p[4]);
   }
 }
 public static void main(String[] args) {
  System.setOut(new PrintStream(new OutputStream(){ public void write(int b){} }));
  try {
   BufferedReader input=new BufferedReader(new InputStreamReader(System.in,"UTF-8"));
   String user=input.readLine(), pass=input.readLine();
   if(user==null||pass==null||user.isEmpty()||pass.isEmpty())return;
   gateway=GatewayFactory.createGateway();
   gateway.registerGenericMessageListener(DemoFeed::message);
   gateway.registerStatusMessageListener(s->{
     if(s.getStatusCode()==ISessionStatus.STATUSCODE_DISCONNECTED)out.println("disconnected");
   });
   out.println("connecting");
   gateway.login(new FXCMLoginProperties(user,pass,"Demo","https://www.fxcorporate.com/Hosts.jsp",null));
   out.println("authorized");
   gateway.requestTradingSessionStatus();
   gateway.requestAccounts();
   if(!ready.await(25,TimeUnit.SECONDS))throw new TimeoutException();
   Enumeration e=session.getSecurities();
   while(e.hasMoreElements()){
     TradingSecurity security=(TradingSecurity)e.nextElement();
     String name=security.getSymbol();
     int precision=5;
     try{precision=security.getFXCMSymPrecision();}catch(Exception ignored){}
     if(name.matches("[a-zA-Z0-9./_-]+"))out.println("symbol "+name+" "+precision);
   }
   out.println("ready");
   for(String cmd;(cmd=input.readLine())!=null;) {
     if(cmd.equals("quit"))break;
     try{load(cmd);}catch(Exception error){out.println("request-failed");}
   }
   gateway.logout();
   System.exit(0);
  }catch(Throwable e){
    out.println("error "+e.getClass().getSimpleName());
    System.exit(1);
  }
 }
}
