import SwiftUI
import AppKit

private struct Terminal: Identifiable, Equatable {
    let dir: URL
    var login:String, server:String, mode:String, balance:String, equity:String, currency:String
    var connected=false, symbols=[String](), quotes=[String:[String]]()
    var tickTimes=[String:Date]()
    var details=[String](), positions=[String]()
    var id:String { [dir.path,server,login].joined(separator:"|") }
    var title:String { "\(mode=="0" ? "Demo" : (mode=="1" ? "Contest":"Real")) · •••\(login.suffix(4)) · \(server)" }
    var folder:URL { dir.appendingPathComponent("noobchart_w2") }
    func live(_ name:String)->[String]? {
        guard connected, details.count==18, details[5]==name else {return nil}
        return details
    }
    static func scan(_ old:[Terminal]) -> [Terminal] {
        let fm=FileManager.default
        let c = fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/net.metaquotes.wine.metatrader5/drive_c")
        func children(_ base:URL)->[URL] { (try? fm.contentsOfDirectory(at:base,includingPropertiesForKeys:nil,options:.skipsHiddenFiles)) ?? [] }
        var bases=children(c.appendingPathComponent("Program Files")).filter{$0.lastPathComponent.lowercased().contains("metatrader")}
        for user in children(c.appendingPathComponent("users")){
            bases += children(user.appendingPathComponent("AppData/Roaming/MetaQuotes/Terminal"))
        }
        var found=[Terminal]()
        for base in bases {
            let dir=base.appendingPathComponent("MQL5/Files").resolvingSymlinksInPath()
            func recent(_ file:URL,_ age:Double)->Bool {
                guard let date=try? file.resourceValues(forKeys:[.contentModificationDateKey]).contentModificationDate else {return false}
                return abs(date.timeIntervalSinceNow)<age
            }
            func json(_ name:String)->[String:Any] {
                if let d=try? Data(contentsOf:dir.appendingPathComponent("noobchart/\(name).json")), let obj=try? JSONSerialization.jsonObject(with:d) as? [String:Any] { return obj }
                return [:]
            }
            let status=json("status")
            guard let account=status["login"] as? NSNumber,account.int64Value>0,let broker=status["server"] as? String else {continue}
            let money: (String)->String={ k in (status[k] as? Double).map { String(format:"%.2f",$0) } ?? "—" }
            var item=Terminal(dir:dir,login:account.stringValue,server:broker,mode:status["demo"] as? Bool == true ? "0":"2",balance:money("balance"),equity:money("equity"),currency:status["currency"] as? String ?? "")
            item.connected=recent(dir.appendingPathComponent("noobchart/status.json"),8) && status["terminalConnected"] as? Bool == true
            let listing=json("symbols")
            if listing["server"] as? String == broker && (listing["login"] as? NSNumber)?.stringValue==item.login {
                item.symbols=(listing["symbols"] as? [[String:Any]] ?? []).compactMap{$0["t"] as? String}.sorted()
            }
            for q in json("quotes")["quotes"] as? [[String:Any]] ?? [] {
                if let name=q["symbol"] as? String,let bid=q["bid"] as? Double,let ask=q["ask"] as? Double {
                    let digits=min(10,max(0,q["digits"] as? Int ?? 5))
                    if let t=q["time"] as? Double {item.tickTimes[name]=Date(timeIntervalSince1970:t/1000)}
                    item.quotes[name]=[String(format:"%.*f",digits,bid),String(format:"%.*f",digits,ask)]
                }
            }
            let file=item.folder.appendingPathComponent("state")
            if recent(file,2.5), let str=try? String(contentsOf:file,encoding:.utf8){
                let lines=str.components(separatedBy:"\n"), a=lines[0].components(separatedBy:"|")
                if a.count==18 && a[0]==item.login && a[1]==broker && a[3]=="1" {
                    item.details=a;item.mode=a[2];item.balance=a[9];item.equity=a[10];item.currency=a[11]
                    item.positions=Array(lines.dropFirst())
                }
            }
            if !found.contains(where:{$0.id==item.id}) { found.append(item) }
        }
        for var previous in old where !found.contains(where:{$0.id==previous.id}){
            previous.connected=false;previous.details=[];previous.positions=[];previous.quotes=[:];found.append(previous)
        }
        return found
    }
}

final class TradeContext:ObservableObject {
    @Published var instrument=""
    var close:()->Void = {}
    var syncChart:()->Void = {}
    var visible:()->Bool = {true}
}

// Regular hours only. Use the broker's fresh flag for order validation.
func goldReopen(_ server:String,_ symbol:String,now:Date=Date())->Date? {
    guard server.lowercased().contains("oanda"),symbol.uppercased().split(separator:".").first=="XAUUSD",
          let zone=TimeZone(identifier:"America/New_York") else {return nil}
    var cal=Calendar(identifier:.gregorian)
    cal.timeZone=zone
    let weekday=cal.component(.weekday,from:now)
    let m=cal.component(.hour,from:now)*60+cal.component(.minute,from:now)
    guard weekday==7 || (weekday==1 && m<1085) || (weekday==6 && m>=1019) || (m>=1019 && m<1085) else {return nil}
    let day=cal.date(byAdding:.day,value:weekday==6 ? 2 : (weekday==7 ? 1:0),to:now)!
    return cal.date(bySettingHour:18,minute:5,second:0,of:day)
}

// Advisory only. No session estimate can mark a quote live or unlock an order.
private struct DemoGap:Equatable {
    let key:String
    let estimate:Date
    static func candidate(_ terminal:Terminal?,_ symbol:String,now:Date=Date())->DemoGap? {
        guard let a=terminal,a.connected,a.mode=="0",a.server.lowercased().contains("oanda"),
              symbol.uppercased()=="BTCUSD",let tick=a.tickTimes[symbol],
              now.timeIntervalSince(tick)>3600 else {return nil}
        var utc=Calendar(identifier:.gregorian)
        utc.timeZone=TimeZone(secondsFromGMT:0)!
        guard utc.component(.weekday,from:tick)==6 else {return nil}
        let close=Int(tick.timeIntervalSince1970)/60*60
        let estimate=Date(timeIntervalSince1970:Double(close+172860))
        guard now<estimate else {return nil}
        return DemoGap(key:a.id+"|"+symbol+"|"+String(close),estimate:estimate)
    }
    func matches(_ milliseconds:[Int64],weeksAgo:Int)->Bool {
        let start=Int64(estimate.timeIntervalSince1970)*1000-Int64(weeksAgo)*604800000
        return zip(milliseconds,milliseconds.dropFirst()).contains{a,b in a==start-172860000 && b==start}
    }
    func verified(_ a:Terminal) async ->Bool {
        // Check adjacent Friday and Sunday minutes on this same account.
        func sameAccount()async->Bool {
            guard let obj=await localMT5("status"),obj["connected"] as? Bool==true,
                  obj["server"] as? String==a.server,obj["demo"] as? Bool==true else {return false}
            return (obj["login"] as? NSNumber)?.stringValue==a.login
        }
        guard await sameAccount() else {return false}
        for week in 1...3 {
            let end=Int64(estimate.timeIntervalSince1970)*1000-Int64(week)*604800000+120000
            guard !Task.isCancelled,
                  let data=await localMT5("bars?symbol=BTCUSD&tf=1&limit=5&to=\(end)"),
                  let rows=data["bars"] as? [[String:Any]],
                  matches(rows.compactMap{($0["time"] as? NSNumber)?.int64Value},weeksAgo:week) else {return false}
        }
        return await sameAccount()
    }
}

private func localMT5(_ route:String,symbol:String?=nil) async -> [String:Any]? {
    guard let url=URL(string:"http://127.0.0.1:45112/mt5/"+route) else {return nil}
    var request=URLRequest(url:url,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:6)
    if let symbol {
        request.httpMethod="POST"
        request.setValue("application/json",forHTTPHeaderField:"Content-Type")
        request.httpBody=try? JSONSerialization.data(withJSONObject:["symbols":[symbol]])
    }
    guard let (data,_)=try? await URLSession.shared.data(for:request),
          let obj=try? JSONSerialization.jsonObject(with:data) as? [String:Any],obj["ok"] as? Bool==true else {return nil}
    return obj
}

private struct Ticket: View {
    @State var accounts=[Terminal]()
    @State var account=""
    @State var symbol=""
    @State var search=""
    @State var size=""
    @State var sl=""
    @State var tp=""
    @State var entry=""
    @State var side=0
    @State var kind=0
    @State var pending=""
    @State var result=""
    @State var syncing=false
    @State var lastWatch = Date.distantPast
    @State var lastSelection = ""
    @State var deadline=Date.distantPast
    var preferred:String
    @ObservedObject var context=TradeContext()
    @State var page=0
    @State var choosing=false
    @State var pinned=false
    @State var confirmedGap:DemoGap?=nil
    @State var watchError=""
    @State var watchAttempt=0
    private let muted=Color(red:0.66,green:0.71,blue:0.80)
    private let blue=Color(red:0.35,green:0.59,blue:1)
    private let green=Color(red:0.12,green:0.83,blue:0.64)
    private let amber=Color(red:1,green:0.72,blue:0.29)
    private let red=Color(red:1,green:0.39,blue:0.46)
    private let line=Color.white.opacity(0.13)
    private let inset=Color(red:0.052,green:0.067,blue:0.099)
    var selected:Terminal? { accounts.first{$0.id==account} }
    var state:[String]? { selected?.live(symbol) }
    var quotes:[String] {
        if let s=state, (Double(s[6]) ?? 0)>0 {return [s[6],s[7]]}
        return selected?.quotes[symbol] ?? ["—","—"]
    }
    var accent:Color { side==0 ? Color(red:0.18,green:0.46,blue:1):Color(red:0.89,green:0.22,blue:0.3) }
    var action:String { side==0 ? "Buy":"Sell" }
    func number(_ text:String)->Double? {
        guard text.range(of:"^[0-9]{1,12}([.][0-9]{1,8})?$",options:.regularExpression) != nil else {return nil}
        return Double(text)
    }
    var volumeError:String? {
        guard let s=state else {return nil}
        guard !size.isEmpty else {return "Enter lots or select the minimum."}
        guard let volume=number(size),let lo=Double(s[15]),let step=Double(s[16]),let hi=Double(s[17]),
              step>0,volume>0,volume>=lo,volume<=hi,abs(volume/step-(volume/step).rounded())<0.000001 else {
            return "Check lot size and broker step."
        }
        return nil
    }
    var block:String? {
        guard let a=selected, a.connected else {return "Activate the account in MT5 Navigator, then sync."}
        guard !symbol.isEmpty, a.symbols.contains(symbol) else {return a.symbols.isEmpty ? "Waiting for broker instruments…" : "Select an instrument for this account."}
        guard let s=state else {return "Read only · Waiting for MT5. If this persists, start NoobChartWorker2 in Navigator → Services."}
        guard s[4]=="1" else {return "Read only · MT5 trading permissions are off."}
        guard s[8]=="1",let bid=number(s[6]),let ask=number(s[7]),bid>0,ask>=bid else {
            return "No fresh MT5 price. No order has been queued."
        }
        let market=side==0 ? ask:bid
        if let issue=volumeError {return issue}
        let base=kind==0 ? market:(number(entry) ?? 0)
        if kind != 0 && (base<=0 || ((kind==1)==(side==0) ? base>=market:base<=market)) {return "Check entry price for this order type."}
        for (text,lower) in [(sl,side==0),(tp,side==1)] where !text.isEmpty {
            guard let p=number(text),p>0,lower ? p<base:p>base else {return "Check stop loss and take profit."}
        }
        return nil
    }
    func clearTicket(){size="";sl="";tp="";entry="";kind=0;side=0;result=""}
    func sync() {
        guard !syncing else {return}
        syncing=true
        Task {
            defer {syncing=false}
            var req=URLRequest(url:URL(string:"http://127.0.0.1:45112/mt5/connect")!,timeoutInterval:35)
            req.httpMethod="POST";req.httpBody=Data("{}".utf8)
            if let (data,_) = try? await URLSession.shared.data(for:req), let obj=try? JSONSerialization.jsonObject(with:data) as? [String:Any] {
                if let error=obj["error"] as? String {result=error} else if pending.isEmpty {context.syncChart();lastSelection="";watchAttempt+=1;result=""}
            } else {result="Could not reach the local MT5 engine."}
        }
    }
    func refresh() async {
        let old=accounts
        let next=await Task.detached(priority:.utility){Terminal.scan(old)}.value
        guard !Task.isCancelled else {return}
        if next != accounts {accounts=next}
        if account.isEmpty {account=(next.first(where:{$0.connected}) ?? next.first)?.id ?? ""}
        guard let a=selected else {return}
        if symbol.isEmpty || (!a.symbols.contains(symbol) && pending.isEmpty) {
            guard pending.isEmpty, !a.symbols.isEmpty else {return}
            let target=context.instrument.isEmpty ? preferred:context.instrument
            let match=a.symbols.first(where:{$0.caseInsensitiveCompare(target) == .orderedSame}) ?? ""
            if symbol != match {symbol=match;clearTicket()}
        }
        if a.connected && (lastSelection != a.id+"|"+symbol || Date().timeIntervalSince(lastWatch)>1.5) {
            // An empty chart selection still needs a position snapshot.
            guard let watchSymbol=symbol.isEmpty ? a.symbols.first : symbol else {return}
            lastSelection = a.id+"|"+symbol
            lastWatch = Date()
            try? FileManager.default.createDirectory(at:a.folder,withIntermediateDirectories:true)
            try? Data("\(Int(Date().timeIntervalSince1970))|\(watchSymbol)".utf8).write(to:a.folder.appendingPathComponent("watch"),options:.atomic)
        }
        if !pending.isEmpty {
            if let response=try? String(contentsOf:a.folder.appendingPathComponent("result"),encoding:.utf8), response.hasPrefix(pending+"|"){
                result=String(response.dropFirst(pending.count+1)); pending="";size=""
            } else if Date()>deadline {pending="";size="";result="No confirmation. Check MT5 history before retrying."}
        }
    }
    func review(){
        guard pending.isEmpty,block==nil,let a=selected,let s=state,context.visible() else {return}
        let id=UUID().uuidString.replacingOccurrences(of:"-",with:"")
        let fields=[id,String(Int(Date().timeIntervalSince1970)+30),a.login,a.server,s[2],symbol,String(kind*2+side),size,kind==0 ? "0":entry,sl.isEmpty ? "0":sl,tp.isEmpty ? "0":tp,quotes[side==0 ? 1:0]]
        guard fields.allSatisfy({!$0.contains("|") && $0.rangeOfCharacter(from:.controlCharacters)==nil}) else {return}
        do {
            let dest=a.folder.appendingPathComponent("request")
            let tmp=a.folder.appendingPathComponent(id+".tmp")
            try Data(fields.joined(separator:"|").utf8).write(to:tmp,options:.atomic)
            try FileManager.default.moveItem(at:tmp,to:dest)
            pending=id;deadline=Date().addingTimeInterval(35)
            result="Review in MT5 within 30 seconds. Choose No to cancel."
        } catch {result="Request unavailable. Check MT5 before trying again."}
    }
    func follow() {
        guard pending.isEmpty else {return}
        pinned=false
        symbol=selected?.symbols.first{$0.caseInsensitiveCompare(context.instrument) == .orderedSame} ?? ""
        clearTicket()
        lastSelection=""
    }
    var header:some View {
        HStack(spacing:9) {
            Image(systemName:"arrow.up.arrow.down").foregroundColor(blue).font(.headline)
            Text("Trade").font(.system(size:18,weight:.semibold))
            Spacer()
            Button(action:sync){
                HStack(spacing:5){
                    Image(systemName:"arrow.triangle.2.circlepath")
                    Text(syncing ? "Syncing…":"Sync MT5")
                }.font(.system(size:12,weight:.medium)).padding(.horizontal,9).frame(height:27).background(line,in:RoundedRectangle(cornerRadius:6))
            }.disabled(syncing || !pending.isEmpty)
            Button(action:context.close){Image(systemName:"xmark").frame(width:22,height:24).foregroundColor(muted)}.help("Hide Trade (⇧⌘T)")
        }.padding(.horizontal,16).frame(height:52)
    }
    func metric(_ name:String,_ value:String)->some View {
        VStack(alignment:.leading,spacing:4) {
            Text(name).foregroundColor(muted).font(.system(size:11))
            Text(value).font(.system(size:13,weight:.semibold)).monospacedDigit().minimumScaleFactor(0.65)
        }.lineLimit(1).frame(maxWidth:.infinity,alignment:.leading)
    }
    var accountView:some View {
        VStack(alignment:.leading,spacing:12){
            Menu {
                ForEach(accounts){a in Button(a.title+(a.connected ? "":" · Offline")){
                    if a.id != account {account=a.id;follow()}
                }}
            } label:{
                HStack(spacing:6) {
                    Circle().fill(selected?.connected==true ? green:amber).frame(width:7,height:7)
                    Text(selected?.title ?? "Connect an MT5 account").font(.system(size:12,weight:.medium)).lineLimit(1).truncationMode(.tail)
                    Spacer(minLength:0)
                    Image(systemName:"chevron.down").foregroundColor(muted)
                }.contentShape(Rectangle())
            }.menuStyle(.borderlessButton).menuIndicator(.hidden).disabled(accounts.isEmpty)
            if let a=selected {
                HStack(spacing:6) {
                    metric("Balance "+a.currency,a.balance)
                    metric("Equity",a.equity)
                    metric("Free margin",a.details.count==18 ? a.details[12]:"—")
                }
                if !a.connected {Text("Offline · Last synced values").foregroundColor(amber)}
            } else { Text("Open MT5 and sign in, then click Sync MT5.").foregroundColor(muted) }
        }.padding(.horizontal,16).padding(.vertical,14)
    }
    func tab(_ i:Int,_ title:String)->some View {
        Button {page=i} label:{
            VStack(spacing:0){
                Text(title).font(.system(size:12,weight:.semibold)).lineLimit(1).minimumScaleFactor(0.8)
                    .foregroundColor(page==i ? blue:muted).frame(maxWidth:.infinity).frame(height:36)
                Rectangle().fill(page==i ? blue:Color.clear).frame(height:2)
            }.contentShape(Rectangle())
        }
    }
    var tabs:some View {
        let d=selected?.details ?? []
        return HStack(spacing:0){
            tab(0,"New order")
            tab(1,"Positions"+(d.count==18 ? "  "+d[13]:""))
            tab(2,"Pending"+(d.count==18 ? "  "+d[14]:""))
        }.padding(.horizontal,8)
    }
    var chooser:some View {
        let matches=(selected?.symbols ?? []).filter{search.isEmpty || $0.localizedCaseInsensitiveContains(search)}
        return VStack(alignment:.leading){
            TextField("Search MT5 instruments",text:$search).textFieldStyle(.roundedBorder)
            if matches.isEmpty {Text("No matching instrument").foregroundColor(muted)}
            ScrollView {
                LazyVStack(spacing:1){
                    ForEach(matches,id:\.self){name in
                        Button {
                            if symbol != name {clearTicket();symbol=name;lastSelection=""}
                            pinned = name.caseInsensitiveCompare(context.instrument) != .orderedSame
                            choosing=false
                        } label:{
                            HStack {Text(name);Spacer();if name==symbol{Image(systemName:"checkmark").foregroundColor(blue)}}
                                .padding(7).contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }
            }
        }.padding(12).frame(width:260,height:320)
    }
    var instrument:some View {
        HStack {
            Button {search="";choosing=true} label:{
                HStack(spacing:7){
                    Image(systemName:"magnifyingglass").foregroundColor(muted)
                    Text(symbol.isEmpty ? "Select instrument":symbol).font(.system(size:15,weight:.semibold)).lineLimit(1)
                    Image(systemName:"chevron.down").font(.caption).foregroundColor(muted)
                }.contentShape(Rectangle())
            }.popover(isPresented:$choosing){chooser}
            Spacer()
            if pinned && !context.instrument.isEmpty {
                Button("Follow chart"){follow()}.foregroundColor(blue)
            } else {Text(pinned ? "Manual":"MT5").font(.system(size:11,weight:.medium)).foregroundColor(muted)}
        }.frame(height:24)
    }
    func quote(_ index:Int)->some View {
        let ink=index==0 ? blue:red
        let active=side==index
        return Button {side=index} label:{
            VStack(spacing:5) {
                HStack(spacing:5){
                    Image(systemName:index==0 ? "arrow.up.right":"arrow.down.right")
                    Text(index==0 ? "Buy":"Sell")
                    Spacer()
                    if active {Image(systemName:"checkmark.circle.fill")}
                }.font(.system(size:12,weight:.semibold))
                Text(quotes[index==0 ? 1:0]).font(.system(size:18,weight:.semibold)).monospacedDigit()
                    .lineLimit(1).minimumScaleFactor(0.6).frame(maxWidth:.infinity,alignment:.leading)
            }.foregroundColor(ink).padding(11).background(ink.opacity(active ? 0.17:0.055),in:RoundedRectangle(cornerRadius:8))
                .overlay(RoundedRectangle(cornerRadius:8).stroke(ink.opacity(active ? 1:0.38),lineWidth:active ? 1.5:1))
        }
    }
    var spread:String {
        guard let bid=Double(quotes[0]),let ask=Double(quotes[1]),bid>0,ask>=bid else {return "—"}
        let digits=quotes[0].split(separator:".").dropFirst().first?.count ?? 0
        return String(format:"%.*f",min(digits,10),ask-bid)
    }
    var live:Bool {state?[8]=="1"}
    var reopen:Date? { live ? nil:goldReopen(selected?.server ?? "",symbol) }
    private var gap:DemoGap? { live ? nil:DemoGap.candidate(selected,symbol) }
    private var showGap:Bool {confirmedGap != nil && confirmedGap==gap}
    private var watchKey:String {
        guard let a=selected,a.connected,!symbol.isEmpty else {return ""}
        return a.id+"|"+symbol+"|"+String(watchAttempt)
    }
    private func subscribeTicket() async {
        let key=watchKey
        watchError=""
        guard !key.isEmpty,let a=selected,a.symbols.contains(symbol) else {return}
        let target=symbol
        // Chart provider watches the active chart. Ticket-only instruments
        // need their own Market Watch subscription, including after reconnect.
        guard pinned || watchAttempt>0 || a.tickTimes[target]==nil else {return}
        guard let status=await localMT5("status"),!Task.isCancelled,key==watchKey,
              status["server"] as? String==a.server,(status["login"] as? NSNumber)?.stringValue==a.login
              else {return}
        let ok=await localMT5("watch",symbol:target) != nil
        if !ok && !Task.isCancelled && key==watchKey {watchError="Subscription failed. Click Sync MT5."}
    }
    var feed:some View {
        let online=selected?.connected==true
        let message = !online ? "Offline":live ? "Live ticks":reopen != nil ? "Market closed":showGap ? "Demo feed · Weekend gap":"Waiting for ticks"
        return VStack(alignment:.leading,spacing:5){
            HStack(spacing:5){
                Circle().fill(live ? green:amber).frame(width:6,height:6)
                Text(message).foregroundColor(live ? green:amber)
                Spacer()
                Text("Spread  "+spread).foregroundColor(muted)
            }
            if !live,let t=selected?.tickTimes[symbol] {
                Text("Last quote  "+t.formatted(.dateTime.day().month().hour().minute().second().timeZone())).foregroundColor(muted)
            }
            if !live && !watchError.isEmpty {Text(watchError).foregroundColor(amber)}
            if showGap,let next=confirmedGap?.estimate {
                Text("Typical return  "+next.formatted(.dateTime.weekday().hour().minute().timeZone()))
                    .foregroundColor(amber)
                Text("Estimate from the last 3 weekends on this demo feed.").foregroundColor(muted).fixedSize(horizontal:false,vertical:true)
            }
            if online,let t=reopen {
                Text("Expected open  "+t.formatted(.dateTime.weekday().hour().minute().timeZone())).foregroundColor(muted)
            }
        }.font(.system(size:11,weight:.medium)).monospacedDigit()
    }
    func lots(_ n:Double)->String {
        String(format:"%.8f",n).replacingOccurrences(of:"\\.?0+$",with:"",options:.regularExpression)
    }
    func stepVolume(_ delta:Double) {
        guard let s=state,let lo=Double(s[15]),let step=Double(s[16]),let hi=Double(s[17]),lo>0,step>0,hi>=lo else {return}
        size=lots(min(hi,max(lo,number(size).map{$0+step*delta} ?? lo)))
    }
    func field(_ name:String,_ value:Binding<String>,_ hint:String="Optional")->some View {
        VStack(alignment:.leading,spacing:6) {
            Text(name).foregroundColor(muted)
            TextField(hint,text:value).textFieldStyle(.plain).monospacedDigit().padding(.horizontal,10).frame(height:36)
                .background(inset,in:RoundedRectangle(cornerRadius:6)).overlay(RoundedRectangle(cornerRadius:6).stroke(line))
        }
    }
    var volume:some View {
        VStack(spacing:6){
            HStack {
                Text("Volume · lots").foregroundColor(muted)
                Spacer()
                if let s=state {
                    Button("Use min "+lots(Double(s[15]) ?? 0)){size=lots(Double(s[15]) ?? 0)}
                        .foregroundColor(blue).padding(.horizontal,6).padding(.vertical,3)
                        .background(blue.opacity(0.13),in:RoundedRectangle(cornerRadius:5))
                    Text("Step "+lots(Double(s[16]) ?? 0)).foregroundColor(muted)
                }
            }.font(.system(size:12))
            HStack(spacing:0){
                Button {stepVolume(-1)} label:{Image(systemName:"minus").frame(width:40,height:36).contentShape(Rectangle())}.disabled(state==nil)
                Divider()
                TextField("Enter lots",text:$size).textFieldStyle(.plain).multilineTextAlignment(.center).monospacedDigit()
                Divider()
                Button {stepVolume(1)} label:{Image(systemName:"plus").frame(width:40,height:36).contentShape(Rectangle())}.disabled(state==nil)
            }.frame(height:36).background(inset,in:RoundedRectangle(cornerRadius:6)).overlay(RoundedRectangle(cornerRadius:6).stroke(line))
            if let error=volumeError {
                Text(error).font(.system(size:11)).foregroundColor(size.isEmpty ? muted:amber)
                    .frame(maxWidth:.infinity,alignment:.leading)
            }
        }
    }
    var newOrder:some View {
        VStack(alignment:.leading,spacing:14) {
            instrument
            if !symbol.isEmpty {
                VStack(spacing:9){
                    HStack(spacing:10){quote(1);quote(0)}
                    feed
                }
                Divider()
                HStack(spacing:3){
                    ForEach(0..<3){i in
                        Button {
                            if kind != i {kind=i;entry=""}
                        } label:{
                            Text(["Market","Limit","Stop"][i]).font(.system(size:12,weight:.semibold))
                                .foregroundColor(kind==i ? .white:muted).frame(maxWidth:.infinity).frame(height:27)
                                .background(kind==i ? Color.white.opacity(0.14):Color.clear,in:RoundedRectangle(cornerRadius:5))
                                .contentShape(Rectangle())
                        }.accessibilityAddTraits(kind==i ? .isSelected:[])
                    }
                }.padding(3).background(inset,in:RoundedRectangle(cornerRadius:7))
                if kind != 0 {field("Entry price",$entry,"Required")}
                volume
                HStack(spacing:10){field("Stop loss",$sl);field("Take profit",$tp)}
                Divider()
                HStack {
                    Text(action+" · "+["Market","Limit","Stop"][kind]).foregroundColor(side==0 ? blue:red)
                    Spacer()
                    Text(size.isEmpty ? "— lots":size+" lots").lineLimit(1)
                }.font(.system(size:12,weight:.medium))
                Button(action:review) {
                    Text(!pending.isEmpty ? "Awaiting confirmation…":state != nil && !live ? "Waiting for MT5 price":"Review "+action+" in MT5")
                        .font(.system(size:14,weight:.semibold)).frame(maxWidth:.infinity).frame(height:42)
                        .background(accent.opacity(block==nil ? 1:0.42),in:RoundedRectangle(cornerRadius:7))
                }.disabled(block != nil || !pending.isEmpty)
                if let reason=block {
                    if reason != volumeError {
                        Label(reason,systemImage:"info.circle").foregroundColor(muted).fixedSize(horizontal:false,vertical:true)
                    }
                } else {
                    Label("Confirm the order in MetaTrader 5.",systemImage:"checkmark.shield").foregroundColor(muted)
                }
            } else {Text("Choose an MT5 instrument or open an MT5 chart to follow its price.").foregroundColor(muted)}
        }.padding(16)
    }
    var orders:some View {
        let a=selected, d=a?.details ?? []
        let ready=a?.connected==true && d.count==18
        let count=ready ? Int(d[13]) ?? 0 : 0
        let rows=a?.positions ?? []
        let entries=page==1 ? Array(rows.prefix(count)):Array(rows.dropFirst(count))
        return VStack(spacing:12){
            if entries.isEmpty {
                Image(systemName:page==1 ? "chart.line.uptrend.xyaxis":"clock").font(.title).foregroundColor(muted).padding(.top,48)
                Text(!ready ? "Waiting for MT5":page==1 ? "No open positions":"No pending orders").font(.headline)
            } else {
                ForEach(entries.indices,id:\.self){i in
                    Text(entries[i]).monospacedDigit().textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading).padding(10).background(inset,in:RoundedRectangle(cornerRadius:7))
                }
            }
            Text("Manage positions and orders in MT5.").foregroundColor(muted)
        }.frame(maxWidth:.infinity).padding(16)
    }
    var body:some View {
        VStack(spacing:0){
            header
            Divider()
            accountView.disabled(!pending.isEmpty)
            tabs
            Divider()
            if !result.isEmpty {Text(result).foregroundColor(amber).textSelection(.enabled).padding(12)}
            ScrollView {
                if page==0 {newOrder.disabled(!pending.isEmpty)} else {orders}
            }
        }.buttonStyle(.plain).font(.system(size:12)).foregroundColor(.white)
         .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.top)
         .background(Color(red:0.075,green:0.092,blue:0.134))
         .overlay(alignment:.leading){line.frame(width:1)}.preferredColorScheme(.dark)
         .onChange(of:context.instrument){_ in if !pinned {follow()}}
         .task(id:watchKey){await subscribeTicket()}
         .task(id:gap?.key){
            confirmedGap=nil
            guard let hint=gap,let a=selected,await hint.verified(a),!Task.isCancelled,hint==gap else {return}
            confirmedGap=hint
         }
         .task {
            while !Task.isCancelled {
                let active=context.visible() || !pending.isEmpty
                if active {await refresh()}
                try? await Task.sleep(nanoseconds:active ? 750_000_000:2_000_000_000)
            }
         }
    }
}

@MainActor func makeTradeView(context:TradeContext)->NSView {
    let view=NSHostingView(rootView:Ticket(preferred:"",context:context))
    view.sizingOptions=[]
    return view
}
