// Helm.app: a native window around the local Helm server. Starts the server if nothing answers.
// The server is left running on quit so other devices can keep prompting; "Quit and Stop Server" ends both.
import Cocoa
import UserNotifications
import WebKit

let port = 8941
let home = URL(string: "http://127.0.0.1:\(port)/")!
let root = Bundle.main.object(forInfoDictionaryKey: "HelmRoot") as? String ?? NSHomeDirectory() + "/helm"

final class App: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, UNUserNotificationCenterDelegate {
    var window: NSWindow!
    var web: WKWebView!

    func healthy() -> Bool {
        var ok = false
        let sem = DispatchSemaphore(value: 0)
        var req = URLRequest(url: home.appendingPathComponent("api/state")); req.timeoutInterval = 0.8
        URLSession.shared.dataTask(with: req) { _, r, _ in ok = (r as? HTTPURLResponse)?.statusCode == 200; sem.signal() }.resume()
        sem.wait()
        return ok
    }
    func startServer() {
        if healthy() { return }
        // a login shell, so the server sees the same PATH (node, claude, opencode, tailscale) as a terminal
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/zsh")
        p.arguments = ["-lc", "mkdir -p data && exec nohup node server/helm.mjs >> data/server.log 2>&1"]
        p.currentDirectoryURL = URL(fileURLWithPath: root)
        try? p.run()
        for _ in 0..<50 { if healthy() { break }; Thread.sleep(forTimeInterval: 0.15) }
    }
    func applicationDidFinishLaunching(_ n: Notification) {
        startServer()
        let cfg = WKWebViewConfiguration()
        cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")
        cfg.userContentController.add(self, name: "helm")
        UNUserNotificationCenter.current().delegate = self
        web = WKWebView(frame: .zero, configuration: cfg)
        web.navigationDelegate = self; web.uiDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1480, height: 920),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Helm"
        window.titlebarAppearsTransparent = true
        window.backgroundColor = NSColor(red: 0.047, green: 0.09, blue: 0.118, alpha: 1)
        window.appearance = NSAppearance(named: .darkAqua)
        window.minSize = NSSize(width: 900, height: 600)
        window.contentView = web
        window.center(); window.setFrameAutosaveName("HelmMain"); window.makeKeyAndOrderFront(nil)
        web.load(URLRequest(url: home))
        buildMenu()
        NSApp.activate(ignoringOtherApps: true)
    }
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = a.request.url, u.host != "127.0.0.1", u.scheme != "about" { NSWorkspace.shared.open(u); decisionHandler(.cancel); return }
        decisionHandler(.allow)
    }
    func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { retry() }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { retry() }
    func retry() { DispatchQueue.global().async { self.startServer(); DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.web.load(URLRequest(url: home)) } } }
    // confirm() from the page
    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler done: @escaping (Bool) -> Void) {
        let a = NSAlert(); a.messageText = m; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        done(a.runModal() == .alertFirstButtonReturn)
    }
    // prompt() from the page
    func webView(_ w: WKWebView, runJavaScriptTextInputPanelWithPrompt p: String, defaultText: String?, initiatedByFrame f: WKFrameInfo, completionHandler done: @escaping (String?) -> Void) {
        let a = NSAlert(); a.messageText = p; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24)); field.stringValue = defaultText ?? ""; a.accessoryView = field; a.window.initialFirstResponder = field
        done(a.runModal() == .alertFirstButtonReturn ? field.stringValue : nil)
    }
    // the page reports "a session needs you / finished"; notify only when Helm isn't in front
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let d = m.body as? [String: Any], d["type"] as? String == "notify", !(NSApp.isActive && window.isKeyWindow) else { return }
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound]) { ok, _ in
            guard ok else { return }
            let n = UNMutableNotificationContent()
            n.title = String((d["title"] as? String ?? "Helm").prefix(80)); n.body = String((d["body"] as? String ?? "").prefix(240)); n.sound = .default
            center.add(UNNotificationRequest(identifier: UUID().uuidString, content: n, trigger: nil))
        }
    }
    func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        DispatchQueue.main.async { NSApp.activate(ignoringOtherApps: true); self.window.makeKeyAndOrderFront(nil) }; done()
    }
    @objc func reload() { web.reload() }
    @objc func newMission() { web.evaluateJavaScript("document.getElementById('prompt')?.focus()") }
    @objc func quitAll() {
        let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/bin/pkill"); p.arguments = ["-f", "node server/helm.mjs"]; try? p.run(); p.waitUntilExit()
        NSApp.terminate(nil)
    }
    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let m = NSMenu()
        m.addItem(withTitle: "Focus Composer", action: #selector(newMission), keyEquivalent: "n")
        m.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r")
        m.addItem(.separator())
        m.addItem(withTitle: "Hide Helm", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        m.addItem(withTitle: "Quit Helm (server keeps running)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        m.addItem(withTitle: "Quit and Stop Server", action: #selector(quitAll), keyEquivalent: "Q")
        appItem.submenu = m
        let editItem = NSMenuItem(); main.addItem(editItem)
        let e = NSMenu(title: "Edit")
        e.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        e.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        e.addItem(.separator())
        e.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        e.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        e.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        e.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = e
        let winItem = NSMenuItem(); main.addItem(winItem)
        let w = NSMenu(title: "Window")
        w.addItem(withTitle: "Minimize", action: #selector(NSWindow.miniaturize(_:)), keyEquivalent: "m")
        w.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        winItem.submenu = w
        NSApp.mainMenu = main
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
