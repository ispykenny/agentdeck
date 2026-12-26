// Grok Bot reader: Grok runs its bots in the cloud and exposes no local status, so every 2s AgentDeck
// reads Grok Bot's sidebar through Accessibility and posts it to the daemon (POST /grok): bot names
// and status. Chats are never read. Avatars are drawn by the daemon from Grok's own
// data; nothing is captured from the screen.
import AppKit
import ApplicationServices

let grokBundle = "com.anysphere.sand"
let base = "http://127.0.0.1:47321"

func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}
func str(_ v: AnyObject?) -> String? {
    if let s = v as? String { return s.isEmpty ? nil : s }
    if let n = v as? NSNumber { return n.stringValue }
    if let a = v as? [String] { return a.isEmpty ? nil : a.joined(separator: " ") }
    return nil
}
func post(_ path: String, _ body: [String: Any]) {
    var req = URLRequest(url: URL(string: base + path)!)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = try? JSONSerialization.data(withJSONObject: body)
    req.timeoutInterval = 2
    URLSession.shared.dataTask(with: req).resume()
}

// ---------- Accessibility snapshot ----------
// Only the sidebar is read. It's found once (a walk that reads just class names), then each tick
// re-reads that small subtree: a few dozen elements instead of the whole window with its chats.
var sidebar: AXUIElement?
var lastSearch = Date.distantPast

func flatten(_ root: AXUIElement) -> [[String: Any]] {
    var out: [[String: Any]] = []
    func walk(_ el: AXUIElement, _ depth: Int) {
        if depth > 40 || out.count > 1500 { return }
        var n: [String: Any] = ["d": depth]
        n["role"] = str(attr(el, kAXRoleAttribute)) ?? ""
        if let s = str(attr(el, kAXTitleAttribute)) { n["title"] = s }
        if let s = str(attr(el, kAXDescriptionAttribute)) { n["desc"] = s }
        if let s = str(attr(el, kAXValueAttribute)) { n["value"] = String(s.prefix(200)) }
        if let s = str(attr(el, "AXDOMClassList")) { n["cls"] = s }
        if let s = attr(el, kAXSelectedAttribute) as? Bool, s { n["sel"] = true }
        out.append(n)
        for k in (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? [] { walk(k, depth + 1) }
    }
    walk(root, 0)
    return out
}

func isSidebar(_ el: AXUIElement) -> Bool {
    (str(attr(el, "AXDOMClassList")) ?? "").split(separator: " ").contains("sand-agents-sidebar")
}

// breadth-first, reading only class lists and children, so it never touches chat text
func findSidebar(in roots: [AXUIElement]) -> AXUIElement? {
    var queue = roots, seen = 0
    while !queue.isEmpty && seen < 20000 {
        let el = queue.removeFirst(); seen += 1
        if isSidebar(el) { return el }
        queue += (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
    }
    return nil
}

func grokApp() -> NSRunningApplication? {
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: grokBundle)
    return apps.first(where: { $0.executableURL?.lastPathComponent == "Grok Bot" }) ?? apps.first
}

var grokPid: pid_t = 0

/// Asks Electron to build Grok's accessibility tree. Once per process: setting it again and again while
/// Grok starts up keeps it from loading (it sat empty for over a minute when polled every second).
var axEnabledPid: pid_t = 0
func enableAX(_ pid: pid_t) {
    guard pid != axEnabledPid else { return }
    axEnabledPid = pid
    AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid), "AXManualAccessibility" as CFString, kCFBooleanTrue)
}
func tick() {
    var body: [String: Any] = ["running": false, "trusted": AXIsProcessTrusted()]
    guard let app = grokApp() else { grokPid = 0; sidebar = nil; post("/grok", body); return }
    body["running"] = true
    body["pid"] = app.processIdentifier
    if app.processIdentifier != grokPid { grokPid = app.processIdentifier; sidebar = nil; lastSearch = .distantPast }
    if AXIsProcessTrusted() {
        let axApp = AXUIElementCreateApplication(app.processIdentifier)
        if let el = sidebar, isSidebar(el) {
            body["windows"] = [flatten(el)]
        } else if Date().timeIntervalSince(lastSearch) > 10 {
            // sidebar not known yet, or Grok rebuilt its window: look again (at most every 10s)
            lastSearch = Date()
            enableAX(app.processIdentifier)
            sidebar = findSidebar(in: (attr(axApp, kAXWindowsAttribute) as? [AXUIElement]) ?? [])
            body["windows"] = sidebar.map { [flatten($0)] } ?? []
        }
    }
    post("/grok", body)
}

enum GrokReader {
    static func start() {
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in tick() }
        tick()
    }
}
