// Local development console. Trust only the configured loopback certificate
// and provide the operator's local credential once, to the top-level admin page.
import AppKit
import WebKit

private let endpoint = URL(string: "https://127.0.0.1:17837/admin/")!
private let secrets = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".config/codex/secrets")

final class Console: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    private var window: NSWindow!
    private var used = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "clawerLocalAdmin")
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        let area = NSScreen.main?.visibleFrame ?? NSRect(x:0,y:0,width:1200,height:800)
        let width = min(area.width - 32, max(820, area.width * 0.61))
        window = NSWindow(contentRect: NSRect(x:area.minX+12, y:area.maxY-min(area.height-40,720),
                        width:width, height:min(area.height-76,680)),
                        styleMask:[.titled,.closable,.resizable,.miniaturizable], backing:.buffered, defer:false)
        window.title = "Clawer Admin · 本机获客管理"
        window.minSize = NSSize(width:420,height:500)
        window.isReleasedWhenClosed = false
        window.contentView = view
        let bar = NSMenu()
        let appItem = NSMenuItem()
        bar.addItem(appItem)
        let menu = NSMenu()
        menu.addItem(withTitle: "退出管理后台", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = menu
        let edit = NSMenuItem(title:"编辑", action:nil, keyEquivalent:"")
        bar.addItem(edit)
        edit.submenu = NSMenu(title:"编辑")
        for (name, action, key) in [("复制","copy:","c"),("粘贴","paste:","v"),("全选","selectAll:","a")] {
            edit.submenu?.addItem(withTitle:name, action:NSSelectorFromString(action), keyEquivalent:key)
        }
        NSApp.mainMenu = bar
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        view.load(URLRequest(url:endpoint))
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url == endpoint && action.targetFrame?.isMainFrame == true ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                 completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        var failure:CFError?
        guard space.host == endpoint.host, space.port == endpoint.port,
              space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = space.serverTrust,
              let certs = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let cert = certs.first,
              let pem = try? String(contentsOf: secrets.appendingPathComponent("customers-clawer-tls.crt"), encoding:.utf8),
              let pinned = Data(base64Encoded: pem.split(separator:"\n").filter{ !$0.hasPrefix("---") }.joined()),
              SecCertificateCopyData(cert) as Data == pinned,
              SecTrustSetAnchorCertificates(trust, [cert] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustEvaluateWithError(trust, &failure) else {
            NSLog("Local certificate check failed: %@", failure?.localizedDescription ?? "endpoint or pin")
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        window.title = "Clawer Admin · 本机服务连接失败"
        NSLog("Local connection failed (%d)",(error as NSError).code)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard !used, message.frameInfo.isMainFrame, message.frameInfo.request.url == endpoint,
              message.webView?.url == endpoint,
              let token = try? String(contentsOf:secrets.appendingPathComponent("customers-clawer-admin-token"),encoding:.utf8)
        else { replyHandler(nil, "本机管理员凭据不可用"); return }
        used = true
        replyHandler(token.trimmingCharacters(in:.whitespacesAndNewlines),nil)
    }
}
let app = NSApplication.shared
let delegate = Console()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
