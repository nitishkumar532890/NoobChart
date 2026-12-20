#!/bin/bash
# Compile a stand-alone test using the production ticket guards. No MT5 writes.
set -eu
cd "$(dirname "$0")"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
cp ../macos/Trading.swift "$stage/main.swift"
cat >>"$stage/main.swift" <<'SW'
@MainActor
func checkTicket() {
    func fixture(_ side:Int=0,_ kind:Int=0,_ size:String="0.1",_ entry:String="",_ stop:String="",_ take:String="",_ connected:Bool=true,_ fresh:String="1",_ allowed:String="1")->String?{
        var a=Terminal(dir:URL(fileURLWithPath:"/fixture"),login:"1",server:"Fixture",mode:"0",balance:"100",equity:"100",currency:"USD")
        a.symbols=["ABC"];a.connected=connected
        a.details=["1","Fixture","0","1",allowed,"ABC","10.00","10.01",fresh,"100","100","USD","100","0","0","0.1","0.1","1.0"]
        let ticket=Ticket(accounts:[a],account:a.id,symbol:"ABC",size:size,sl:stop,tp:take,entry:entry,side:side,kind:kind,preferred:"ABC")
        return ticket.block
    }
    let iso=ISO8601DateFormatter()
    func open(_ text:String)->String? {
        goldReopen("OANDA-Demo","XAUUSD.sml",now:iso.date(from:text)!).map{iso.string(from:$0)}
    }
    precondition(open("2026-12-20T14:00:00Z")=="2026-12-20T23:05:00Z")
    precondition(open("2026-12-20T23:05:00Z")==nil)
    precondition(open("2026-03-06T22:00:00Z")=="2026-03-08T22:05:00Z")
    precondition(goldReopen("OANDA-Demo","BTCUSD")==nil)
    precondition(goldReopen("other","XAUUSD.sml")==nil)
    precondition(fixture()==nil && fixture(1)==nil)
    precondition(fixture(0,1,"0.1","9","8","11")==nil)
    precondition(fixture(1,1,"0.1","11","12","9")==nil)
    precondition(fixture(0,2,"0.1","11","9","12")==nil)
    precondition(fixture(1,2,"0.1","9","11","8")==nil)
    precondition(fixture(0,1,"0.1","11") != nil && fixture(1,2,"0.1","11") != nil)
    precondition(fixture(0,0,"0.1","","11") != nil && fixture(1,0,"0.1","","","11") != nil)
    for amount in ["","-1","0","0.01","0.15","2","nan","1e99","0|1"] {precondition(fixture(0,0,amount) != nil)}
    precondition(fixture(0,0,"0.1","","","",false) != nil)
    precondition(fixture(0,0,"0.1","","","",true,"0") != nil)
    precondition(fixture(0,0,"0.1","","","",true,"1","0") != nil)
    let tick=iso.date(from:"2026-12-18T21:59:59Z")!
    let now=iso.date(from:"2026-12-20T15:00:00Z")!
    var demo=Terminal(dir:URL(fileURLWithPath:"/fixture"),login:"demo",server:"OANDA-Demo",mode:"0",balance:"0",equity:"0",currency:"USD")
    demo.connected=true
    demo.tickTimes=["BTCUSD":tick]
    let gap=DemoGap.candidate(demo,"BTCUSD",now:now)!
    precondition(iso.string(from:gap.estimate)=="2026-12-20T22:00:00Z")
    let dates:[Int64]=["2026-12-11T21:59:00Z","2026-12-13T22:00:00Z"].map{Int64(iso.date(from:$0)!.timeIntervalSince1970)*1000}
    precondition(gap.matches(dates,weeksAgo:1))
    precondition(!gap.matches([dates[0],dates[0]+60000,dates[1]],weeksAgo:1))
    precondition(DemoGap.candidate(demo,"BTCUSD",now:gap.estimate)==nil)
    demo.mode="2"
    precondition(DemoGap.candidate(demo,"BTCUSD",now:now)==nil)
    demo.mode="0"
    demo.symbols=["BTCUSD"]
    demo.details=["demo","OANDA-Demo","0","1","1","BTCUSD","20","21","0","0","0","USD","0","0","0","0.001","0.001","4"]
    let stale=Ticket(accounts:[demo],account:demo.id,symbol:"BTCUSD",side:1,preferred:"BTCUSD")
    precondition(stale.block != nil && stale.volumeError != nil)
    demo.details[8]="1"
    let missing=Ticket(accounts:[demo],account:demo.id,symbol:"BTCUSD",side:1,preferred:"BTCUSD")
    precondition(missing.block != nil && missing.block==missing.volumeError)
    let ready=Ticket(accounts:[demo],account:demo.id,symbol:"BTCUSD",size:"0.001",side:1,preferred:"BTCUSD")
    precondition(ready.block==nil)
    demo.details[7]="19"
    let crossed=Ticket(accounts:[demo],account:demo.id,symbol:"BTCUSD",size:"0.001",side:1,preferred:"BTCUSD")
    precondition(crossed.block != nil)
    print("Passed all offline ticket checks. No order submission.")
}
MainActor.assumeIsolated { checkTicket() }
SW
swiftc "$stage/main.swift" -o "$stage/guards"
"$stage/guards"
