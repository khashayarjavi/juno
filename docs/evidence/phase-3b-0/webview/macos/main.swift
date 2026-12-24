import Cocoa
import WebKit
let here = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
final class Shell: NSObject, WKScriptMessageHandler, WKURLSchemeHandler, NSApplicationDelegate {
  var view: WKWebView!; var window: NSWindow!; var fd: Int32 = -1
  func applicationDidFinishLaunching(_ note: Notification) {
    fd = socket(AF_UNIX, SOCK_STREAM, 0); var address = sockaddr_un(); address.sun_family = sa_family_t(AF_UNIX)
    let path = ProcessInfo.processInfo.environment["PROOF_SOCKET"]!
    withUnsafeMutableBytes(of: &address.sun_path) { to in _ = path.utf8CString.withUnsafeBytes { from in to.copyMemory(from: UnsafeRawBufferPointer(rebasing: from.prefix(104))) } }
    _ = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
    let configuration = WKWebViewConfiguration(); configuration.setURLSchemeHandler(self, forURLScheme: "juno"); configuration.userContentController.add(self, name: "shell")
    configuration.userContentController.addUserScript(WKUserScript(source: try! String(contentsOf: here.appendingPathComponent("shim.js"), encoding: .utf8), injectionTime: .atDocumentStart, forMainFrameOnly: true))
    window = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 1100, height: 700), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    view = WKWebView(frame: window.contentView!.bounds, configuration: configuration); view.autoresizingMask = [.width, .height]; window.contentView!.addSubview(view)
    window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true); view.load(URLRequest(url: URL(string: "juno://app/index.html")!))
    Thread.detachNewThread { [self] in let file = fdopen(fd, "r")!; var line: UnsafeMutablePointer<CChar>? = nil; var size = 0
      while getline(&line, &size, file) > 0 { let text = String(cString: line!).trimmingCharacters(in: .newlines); DispatchQueue.main.async { self.view.callAsyncJavaScript("window.__line(line)", arguments: ["line": text], in: nil, in: .page) } }
      DispatchQueue.main.async { NSApp.terminate(nil) } }
  }
  func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) { let text = (message.body as! String) + "\n"; _ = text.withCString { write(fd, $0, strlen($0)) } }
  func webView(_ v: WKWebView, start task: WKURLSchemeTask) { let name = task.request.url!.lastPathComponent; let data = try! Data(contentsOf: here.appendingPathComponent("page/" + name))
    let kind = ["html": "text/html", "js": "text/javascript", "css": "text/css"][(name as NSString).pathExtension]!
    task.didReceive(HTTPURLResponse(url: task.request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": kind])!); task.didReceive(data); task.didFinish() }
  func webView(_ v: WKWebView, stop task: WKURLSchemeTask) {}
}
let shell = Shell(); NSApplication.shared.setActivationPolicy(.regular); NSApplication.shared.delegate = shell; NSApplication.shared.run()
