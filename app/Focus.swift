// Pressing a key brings that agent's window forward. The daemon opens agentdeck://focus?… and the
// app does the work, because it holds the permissions: Accessibility (Grok Bot's sidebar) and
// Automation (asking Terminal or iTerm2 to select a tab, approved once by the user).
//
//   kind=flock&id=UUID            Flock: `flock focus --id`, through Flock's command folder
//   kind=tty&bundle=ID&tty=ttysN  Terminal / iTerm2: the tab running that session
//   kind=grok&name=NAME           Grok Bot: click that bot in the sidebar
//   kind=app&bundle=ID&cwd=PATH   anything else: bring the app forward (editors: the folder's window)
import AppKit
import ApplicationServices

enum Focus {
    static func handle(_ url: URL) {
        // the daemon builds the query with URLSearchParams, which writes spaces as "+": URLComponents
        // leaves those alone, so decode by hand ("+" → space first; a real "+" arrives as %2B)
        guard let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedQueryItems else { return }
        func v(_ k: String) -> String? {
            q.first { $0.name == k }?.value?.replacingOccurrences(of: "+", with: " ").removingPercentEncoding.flatMap { $0.isEmpty ? nil : $0 }
        }
        if url.host == "dump-ax", let b = v("bundle") { dumpAX(b); return }
        guard url.host == "focus" else { return }
        switch v("kind") {
        case "flock": flock(v("id"), name: v("name"))
        case "grok": grok(v("name"))
        case "tty": if !tty(v("bundle"), v("tty")) { activate(v("bundle"), cwd: nil) }
        default: activate(v("bundle"), cwd: v("cwd"), name: v("app"))
        }
    }

    // MARK: Flock
    static let flockId = "app.flock.Flock"
    static func flock(_ id: String?, name: String?) {
        defer { if let name { flockSelect(name) } }
        let cmds = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Flock/cmds", isDirectory: true)
        // the same request `flock focus --id ID` makes: NUL-separated, requester first (none)
        if let id, NSRunningApplication.runningApplications(withBundleIdentifier: flockId).first != nil,
           FileManager.default.fileExists(atPath: cmds.path) {
            let base = cmds.appendingPathComponent("agentdeck-\(UUID().uuidString.prefix(8))")
            let body = ["", "focus", "--id", id].map { $0 + "\u{0}" }.joined()
            let tmp = base.appendingPathExtension("tmp")
            if (try? body.write(to: tmp, atomically: false, encoding: .utf8)) != nil,
               (try? FileManager.default.moveItem(at: tmp, to: base.appendingPathExtension("cmd"))) != nil {
                // Flock answers in <base>.out; nobody needs it
                DispatchQueue.main.asyncAfter(deadline: .now() + 5) { try? FileManager.default.removeItem(at: base.appendingPathExtension("out")) }
            }
        }
        activate(flockId, cwd: nil, name: "Flock") // older Flock without `focus`: at least bring it up
    }

    /// Flock's CLI has no `focus`, and its sidebar rows aren't buttons (a custom view with plain text),
    /// so click the row's name where it sits on screen, then put the pointer back.
    static func flockSelect(_ name: String) {
        guard AXIsProcessTrusted(), let app = NSRunningApplication.runningApplications(withBundleIdentifier: flockId).first else { return }
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { // let Flock come forward first
            for w in (attr(ax, kAXWindowsAttribute) as? [AXUIElement]) ?? [] {
                // the agent list is the window's first scroll area; the name also shows in the header, so look only there
                guard let list = first(in: w, where: { str(attr($0, kAXRoleAttribute)) == kAXScrollAreaRole }),
                      let listFrame = frame(list),
                      let row = first(in: list, where: { el in
                          str(attr(el, kAXRoleAttribute)) == kAXStaticTextRole &&
                          [kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute].contains { str(attr(el, $0)) == name }
                      }),
                      let f = frame(row) else { continue }
                let p = CGPoint(x: f.midX, y: f.midY)
                guard listFrame.contains(p) else { NSLog("AgentDeck focus: %@ is scrolled out of Flock's list", name); return }
                click(p)
                return
            }
            NSLog("AgentDeck focus: no Flock row named %@", name)
        }
    }

    static func first(in root: AXUIElement, where match: (AXUIElement) -> Bool) -> AXUIElement? {
        var queue = (attr(root, kAXChildrenAttribute) as? [AXUIElement]) ?? [], seen = 0
        while !queue.isEmpty && seen < 3000 {
            let el = queue.removeFirst(); seen += 1
            if match(el) { return el }
            queue += (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
        }
        return nil
    }

    /// screen frame, top-left origin (the same space CGEvent uses)
    static func frame(_ el: AXUIElement) -> CGRect? {
        guard let pv = attr(el, kAXPositionAttribute), let sv = attr(el, kAXSizeAttribute),
              CFGetTypeID(pv) == AXValueGetTypeID(), CFGetTypeID(sv) == AXValueGetTypeID() else { return nil }
        var p = CGPoint.zero, s = CGSize.zero
        AXValueGetValue(pv as! AXValue, .cgPoint, &p); AXValueGetValue(sv as! AXValue, .cgSize, &s)
        return CGRect(origin: p, size: s)
    }

    static func click(_ p: CGPoint) {
        let back = CGEvent(source: nil)?.location
        let src = CGEventSource(stateID: .hidSystemState)
        for type in [CGEventType.leftMouseDown, .leftMouseUp] {
            CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
        }
        if let back { DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { CGWarpMouseCursorPosition(back) } }
    }

    // MARK: Terminal, iTerm2
    static func tty(_ bundle: String?, _ tty: String?) -> Bool {
        guard let tty, tty.hasPrefix("ttys") else { return false }
        let dev = "/dev/" + tty
        let script: String
        switch bundle {
        case "com.apple.Terminal":
            script = """
            tell application id "com.apple.Terminal"
              repeat with w in windows
                repeat with t in tabs of w
                  if tty of t is "\(dev)" then
                    set selected of t to true
                    set index of w to 1
                    activate
                    return true
                  end if
                end repeat
              end repeat
            end tell
            return false
            """
        case "com.googlecode.iterm2":
            script = """
            tell application id "com.googlecode.iterm2"
              repeat with w in windows
                repeat with t in tabs of w
                  repeat with s in sessions of t
                    if tty of s is "\(dev)" then
                      select w
                      tell t to select
                      tell s to select
                      activate
                      return true
                    end if
                  end repeat
                end repeat
              end repeat
            end tell
            return false
            """
        default: return false
        }
        var err: NSDictionary?
        let r = NSAppleScript(source: script)?.executeAndReturnError(&err)
        if let err { NSLog("AgentDeck focus: %@", err) }
        return r?.booleanValue == true
    }

    // MARK: Grok Bot
    /// ~/.agentdeck/focus.log: what happened to each key press (kept short)
    static func trace(_ msg: String) {
        let f = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".agentdeck/focus.log")
        let old = (try? String(contentsOf: f, encoding: .utf8))?.split(separator: "\n").suffix(200).joined(separator: "\n") ?? ""
        try? (old + "\n" + ISO8601DateFormatter().string(from: Date()) + " " + msg).write(to: f, atomically: true, encoding: .utf8)
    }

    /// Bumped on every Grok key press, so an older press still retrying gives up.
    static var grokPress = 0

    static func grok(_ name: String?) {
        let launching = grokApp() == nil
        activate(grokBundle, cwd: nil, name: "Grok Bot")
        guard let name, AXIsProcessTrusted() else { return }
        grokPress += 1
        let press = grokPress, start = Date()
        // A freshly launched Grok shows an empty window for ~20s before its sidebar loads, then switches
        // chats on its own once or twice as it restores state, undoing an early press. So: find the bot's
        // button (a fresh sidebar search when the cached one is gone), press it, check the chat header shows
        // that bot, and repeat until it does. After a launch, keep watching a few seconds past the first
        // success in case Grok switches away again.
        let limit: TimeInterval = launching ? 60 : 20, settle: TimeInterval = launching ? 8 : 0
        var openedAt: Date?
        func attempt() {
            guard press == grokPress else { return }
            let elapsed = Date().timeIntervalSince(start), t = String(format: "%.1fs", elapsed)
            if grokOpenChat() == name {
                if openedAt == nil { openedAt = Date(); trace("grok: \(name) open after \(t)\(launching ? " (Grok was starting)" : "")") }
                if Date().timeIntervalSince(openedAt!) >= settle { return }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: attempt)
                return
            }
            guard elapsed < limit else { trace("grok: gave up on \(name) after \(t)"); return }
            if openedAt != nil { trace("grok: Grok switched away from \(name), pressing again") }
            // while Grok starts, look rarely: reading its tree slows its loading down
            var wait = launching && openedAt == nil ? 1.5 : 0.3
            if let item = grokItem(named: name) {
                AXUIElementPerformAction(item, kAXPressAction as CFString)
                wait = 0.8 // give the chat time to switch before checking
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + wait, execute: attempt)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + (launching ? 2 : 0.1), execute: attempt)
    }

    /// The bot whose chat is showing: the chat header's label.
    static func grokOpenChat() -> String? {
        guard let app = grokApp() else { return nil }
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        guard let header = (attr(ax, kAXWindowsAttribute) as? [AXUIElement] ?? []).lazy.compactMap({ w in
            first(in: w, where: { (str(attr($0, "AXDOMClassList")) ?? "").split(separator: " ").contains("sand-chat-header") })
        }).first else { return nil }
        return str(attr(header, kAXDescriptionAttribute)) ?? str(attr(header, kAXTitleAttribute))
    }

    static func grokItem(named name: String) -> AXUIElement? {
        guard let app = grokApp() else { return nil }
        if sidebar.map(isSidebar) != true {
            // GrokReader's copy is missing or from a window that's gone: find it now and share it back
            let ax = AXUIElementCreateApplication(app.processIdentifier)
            enableAX(app.processIdentifier)
            sidebar = findSidebar(in: (attr(ax, kAXWindowsAttribute) as? [AXUIElement]) ?? [])
            grokPid = app.processIdentifier
        }
        guard let side = sidebar else { return nil }
        var queue = [side], seen = 0
        while !queue.isEmpty && seen < 3000 {
            let el = queue.removeFirst(); seen += 1
            let cls = str(attr(el, "AXDOMClassList")) ?? ""
            if cls.split(separator: " ").contains("sand-agent-item") {
                let kids = (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
                let label = kids.lazy.compactMap { k -> String? in
                    str(attr(k, kAXRoleAttribute)) == "AXStaticText" ? str(attr(k, kAXValueAttribute)) : nil
                }.first ?? str(attr(el, kAXDescriptionAttribute))?.components(separatedBy: ", ").first
                if label == name { return el }
                continue
            }
            queue += (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
        }
        return nil
    }

    // MARK: debugging: agentdeck://dump-ax?bundle=ID writes that app's window tree to ~/.agentdeck/ax-ID.txt
    static func dumpAX(_ bundle: String) {
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first else { return }
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        enableAX(app.processIdentifier)
        var out = "trusted \(AXIsProcessTrusted())\n", n = 0
        func walk(_ e: AXUIElement, _ d: Int) {
            n += 1; if d > 30 || n > 6000 { return }
            let t = [attr(e, kAXTitleAttribute), attr(e, kAXDescriptionAttribute), attr(e, kAXValueAttribute), attr(e, kAXIdentifierAttribute), attr(e, "AXDOMClassList")]
                .compactMap { str($0) }.filter { !$0.isEmpty }.map { String($0.prefix(80)) }
            var acts: CFArray?; AXUIElementCopyActionNames(e, &acts)
            let sel = (attr(e, kAXSelectedAttribute) as? Bool) == true ? " SEL" : ""
            let press = (acts as? [String])?.contains(kAXPressAction) == true ? " [press]" : ""
            let indent = String(repeating: " ", count: d), role = str(attr(e, kAXRoleAttribute)) ?? "?"
            out += "\(indent)\(role) \(t.joined(separator: " | "))\(sel)\(press)\n"
            for k in (attr(e, kAXChildrenAttribute) as? [AXUIElement]) ?? [] { walk(k, d + 1) }
        }
        for w in (attr(ax, kAXWindowsAttribute) as? [AXUIElement]) ?? [] { walk(w, 0) }
        let f = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".agentdeck/ax-\(bundle).txt")
        try? out.write(to: f, atomically: true, encoding: .utf8)
    }

    // MARK: any app
    static func activate(_ bundle: String?, cwd: String?, name: String? = nil) {
        let ws = NSWorkspace.shared
        let url = bundle.flatMap { ws.urlForApplication(withBundleIdentifier: $0) }
            ?? name.flatMap { n in ws.urlForApplication(withBundleIdentifier: n) ?? appURL(named: n) }
        guard let url else { return }
        let cfg = NSWorkspace.OpenConfiguration(); cfg.activates = true
        // editors (VS Code, Cursor, Zed…) raise the window that has this folder open
        let editors: Set<String> = ["com.microsoft.VSCode", "com.microsoft.VSCodeInsiders", "com.todesktop.230313mzl4w4u92", "dev.zed.Zed", "com.exafunction.windsurf"]
        if let cwd, let b = bundle, editors.contains(b) {
            ws.open([URL(fileURLWithPath: cwd)], withApplicationAt: url, configuration: cfg)
        } else {
            ws.openApplication(at: url, configuration: cfg)
        }
    }
    static func appURL(named n: String) -> URL? {
        for dir in ["/Applications", "/System/Applications", "/System/Applications/Utilities", NSHomeDirectory() + "/Applications"] {
            let u = URL(fileURLWithPath: dir).appendingPathComponent(n + ".app")
            if FileManager.default.fileExists(atPath: u.path) { return u }
        }
        return nil
    }
}
