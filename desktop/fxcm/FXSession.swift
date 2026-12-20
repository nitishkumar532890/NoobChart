import Foundation
import Security
SecKeychainSetUserInteractionAllowed(false)
let key:[String:Any]=[kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"com.noobchart.desktop.worker2.fxcm.demo",kSecAttrAccount as String:"Trading Station demo"]
if CommandLine.arguments.dropFirst().first=="save" {
    guard let user=readLine(),let password=readLine(),!user.isEmpty,!password.isEmpty else{exit(2)}
    var item=key
    item[kSecValueData as String]=Data((user+"\n"+password+"\n").utf8)
    let result=SecItemAdd(item as CFDictionary,nil)
    print("keychain",result)
    exit(result==errSecSuccess ? 0:1)
}
var q=key
q[kSecReturnData as String]=true
var value:CFTypeRef?
let result=SecItemCopyMatching(q as CFDictionary,&value)
guard result==errSecSuccess,let bytes=value as? Data else {print("keychain-error",result);exit(2)}
let dir=URL(fileURLWithPath:FileManager.default.homeDirectoryForCurrentUser.path).appendingPathComponent("Library/Application Support/NoobChart-Worker2/FXCM")
let task=Process(), pipe=Pipe()
task.executableURL=dir.appendingPathComponent("runtime/bin/java")
task.arguments=["-Djava.awt.headless=true","-Duser.timezone=UTC","-Xms12m","-Xmx96m","-cp","lib:lib/*","DemoFeed"]
task.environment=["HOME":FileManager.default.homeDirectoryForCurrentUser.path,"PATH":"/usr/bin:/bin"]
task.currentDirectoryURL=dir
task.standardInput=pipe
task.standardError=FileHandle.nullDevice
try task.run()
pipe.fileHandleForWriting.write(bytes)
DispatchQueue.global().async {
    while let line=readLine() {
        if !task.isRunning {break}
        try? pipe.fileHandleForWriting.write(contentsOf:Data((line+"\n").utf8))
    }
    try? pipe.fileHandleForWriting.close()
    DispatchQueue.global().asyncAfter(deadline:.now()+3) { if task.isRunning {task.terminate()} }
}
task.waitUntilExit()
exit(task.terminationStatus)
