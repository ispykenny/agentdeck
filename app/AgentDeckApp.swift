// AgentDeck menu-bar app: setup checklist, agent order/visibility for the Stream Deck, and the
// Grok Bot reader (GrokReader.swift). The Stream Deck itself is driven by the Node daemon.
import AppKit
import SwiftUI
import ApplicationServices
import ServiceManagement

let daemonURL = "http://127.0.0.1:47321"
let appURL = Bundle.main.bundleURL

// ---------- daemon state ----------
struct AgentInfo: Codable, Identifiable, Equatable {
    let key: String, ident: String, source: String, name: String, status: String
    let done: Bool?, hidden: Bool, keyIndex: Int, app: String?, cwd: String?
    var id: String { ident }
}
struct DeviceInfo: Codable, Equatable { let name: String; let keys: Int }
struct GrokHealth: Codable, Equatable { let installed: Bool; let running: Bool }
struct DaemonState: Codable, Equatable {
    let device: DeviceInfo?
    let hooks: Bool?
    let grok: GrokHealth?
    let agents: [AgentInfo]
}

@MainActor final class Model: ObservableObject {
    @Published var state: DaemonState?
    @Published var daemonUp = false
    @Published var accessibility = AXIsProcessTrusted()
    @Published var agents: [AgentInfo] = []
    @Published var openAtLogin = SMAppService.mainApp.status == .enabled
    func setOpenAtLogin(_ on: Bool) { Login.set(on); openAtLogin = SMAppService.mainApp.status == .enabled }
    private var editingUntil = Date.distantPast
    /// Polling only matters while the window is open; closed, AgentDeck just sits in the menu bar.
    var isShown: () -> Bool = { false }

    init() {
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in Task { @MainActor in if self.isShown() { await self.refresh() } } }
        Task { await refresh() }
    }

    var setupComplete: Bool {
        guard daemonUp, state?.device != nil, state?.hooks == true else { return false }
        if state?.grok?.installed == true { return accessibility }
        return true
    }

    func refresh() async {
        accessibility = AXIsProcessTrusted()
        guard let (data, _) = try? await URLSession.shared.data(from: URL(string: daemonURL + "/state")!),
              let s = try? JSONDecoder().decode(DaemonState.self, from: data) else { daemonUp = false; return }
        daemonUp = true
        if s != state { state = s }
        // don't fight the user's drag while their change is on its way to the daemon
        if Date() > editingUntil, s.agents != agents { agents = s.agents }
    }

    func move(from: IndexSet, to: Int) {
        agents.move(fromOffsets: from, toOffset: to)
        save()
    }
    func setShown(_ a: AgentInfo, _ shown: Bool) {
        guard let i = agents.firstIndex(of: a) else { return }
        agents[i] = AgentInfo(key: a.key, ident: a.ident, source: a.source, name: a.name, status: a.status, done: a.done,
                              hidden: !shown, keyIndex: a.keyIndex, app: a.app, cwd: a.cwd)
        save()
    }
    func resetOrder() { post("/prefs", ["order": [String](), "hidden": [String]()]) }
    private func save() {
        editingUntil = Date().addingTimeInterval(1.5)
        post("/prefs", ["order": agents.map(\.ident), "hidden": agents.filter(\.hidden).map(\.ident)])
    }
    func installHooks() { post("/install-hooks", [:]) }
    func startDaemon() {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        p.arguments = ["kickstart", "-k", "gui/\(getuid())/com.agentdeck.daemon"]
        try? p.run()
    }
    private func post(_ path: String, _ body: [String: Any]) {
        var r = URLRequest(url: URL(string: daemonURL + path)!)
        r.httpMethod = "POST"
        r.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: r) { _, _, _ in Task { @MainActor in await self.refresh() } }.resume()
    }
}

// ---------- views ----------
enum Tab: String, CaseIterable {
    case agents = "Agents", setup = "Setup"
    var symbol: String { self == .agents ? "square.grid.3x3" : "slider.horizontal.3" }
}

extension AgentInfo {
    var onDeck: Bool { !hidden && keyIndex >= 0 }
    var sourceName: String { source == "grok" ? "Grok" : source == "usage" ? "Usage limits" : "Claude" }
    var signature: String { "\(status)\(done ?? false)\(name)" }
    var statusText: String {
        switch status {
        case "working": "Working"
        case "attention": "Needs you"
        default: done == true ? "Done" : "Idle"
        }
    }
    var statusColor: Color {
        switch status {
        case "working": .blue
        case "attention": .orange
        default: done == true ? .green : .secondary
        }
    }
}

enum Palette {
    static let ground = Color(nsColor: .windowBackgroundColor)
    static let card = Color(nsColor: .controlBackgroundColor)
    static let hairline = Color.primary.opacity(0.08)
}

/// Grouped, inset card in the style of System Settings.
struct CardStyle: ViewModifier {
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        content
            .background(shape.fill(Palette.card))
            .clipShape(shape)
            .overlay(shape.strokeBorder(Palette.hairline))
    }
}

struct SectionHeader: View {
    let title: String
    var meta: String? = nil
    var body: some View {
        HStack {
            Text(title).font(.system(size: 12, weight: .semibold)).foregroundStyle(.secondary)
            Spacer()
            if let meta { Text(meta).font(.system(size: 12)).foregroundStyle(.tertiary) }
        }
        .padding(.horizontal, 6)
    }
}

struct MainView: View {
    @ObservedObject var model: Model
    @State var tab: Tab
    var body: some View {
        VStack(spacing: 0) {
            TabSwitcher(tab: $tab).padding(.top, 2).padding(.bottom, 12)
            switch tab {
            case .agents: AgentsView(model: model)
            case .setup: SetupView(model: model)
            }
        }
        .frame(minWidth: 460, minHeight: 640)
        .background(Palette.ground)
    }
}

/// Capsule segmented control that sits in the title bar, level with the window buttons.
struct TabSwitcher: View {
    @Binding var tab: Tab
    @Namespace private var ns
    var body: some View {
        HStack(spacing: 2) {
            ForEach(Tab.allCases, id: \.self) { t in
                let on = tab == t
                Button { withAnimation(.snappy(duration: 0.25)) { tab = t } } label: {
                    HStack(spacing: 5) {
                        Image(systemName: t.symbol).font(.system(size: 11, weight: .medium))
                        Text(t.rawValue).font(.system(size: 12, weight: on ? .semibold : .medium))
                    }
                    .foregroundStyle(on ? .primary : .secondary)
                    .padding(.horizontal, 14).padding(.vertical, 4)
                    .background {
                        if on {
                            Capsule().fill(Palette.card)
                                .shadow(color: .black.opacity(0.18), radius: 1.5, y: 1)
                                .matchedGeometryEffect(id: "pill", in: ns)
                        }
                    }
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(3)
        .background(Capsule().fill(Color.primary.opacity(0.07)))
    }
}

struct AgentsView: View {
    @ObservedObject var model: Model
    var keys: Int { model.state?.device?.keys ?? 15 }
    var body: some View {
        VStack(spacing: 0) {
            if model.agents.isEmpty {
                ContentUnavailableView("No agents yet", systemImage: "square.grid.3x3",
                    description: Text("Start a Claude Code session, or open Grok Bot, and it shows up here."))
                    .frame(maxHeight: .infinity)
            } else {
                DeckPreview(agents: model.agents, keys: keys, deviceName: model.state?.device?.name)
                    .padding(.horizontal, 20).padding(.bottom, 18)
                let shown = model.agents.filter { !$0.hidden }.count
                SectionHeader(title: "Agents", meta: "\(min(shown, keys)) of \(keys) keys used")
                    .padding(.horizontal, 16).padding(.bottom, 7)
                List {
                    ForEach(model.agents) { a in AgentRow(agent: a, keys: keys) { model.setShown(a, $0) } }
                        .onMove { model.move(from: $0, to: $1) }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
                .modifier(CardStyle())
                .padding(.horizontal, 16)
            }
            HStack {
                Text("Drag rows to reorder keys").font(.system(size: 11)).foregroundStyle(.secondary)
                Spacer()
                Button("Reset order") { model.resetOrder() }
                    .buttonStyle(.link).font(.system(size: 11, weight: .semibold))
                    .help("Show every agent, in the order they appeared")
            }
            .padding(.horizontal, 22).padding(.vertical, 12)
        }
    }
}

/// The Stream Deck as it looks right now: each agent's real key, at its position on the device.
struct DeckPreview: View {
    let agents: [AgentInfo], keys: Int, deviceName: String?
    var columns: Int { switch keys { case 6: 3; case 8: 4; case 32: 8; default: 5 } }
    var keySize: CGFloat { columns > 5 ? 44 : 62 }
    var body: some View {
        let deck = agents.filter(\.onDeck)
        let byKey = Dictionary(deck.map { ($0.keyIndex, $0) }, uniquingKeysWith: { a, _ in a })
        let working = deck.filter { $0.status == "working" }.count
        let attention = deck.filter { $0.status == "attention" }.count
        let done = deck.filter { $0.status != "working" && $0.status != "attention" && $0.done == true }.count
        let idle = deck.count - working - attention - done
        VStack(spacing: 12) {
            Grid(horizontalSpacing: 8, verticalSpacing: 8) {
                ForEach(0..<(keys + columns - 1) / columns, id: \.self) { r in
                    GridRow {
                        ForEach(0..<columns, id: \.self) { c in
                            let i = r * columns + c
                            if i < keys { DeckKey(agent: byKey[i], size: keySize) } else { Color.clear.frame(width: keySize, height: keySize) }
                        }
                    }
                }
            }
            .padding(14)
            .background(RoundedRectangle(cornerRadius: 20, style: .continuous)
                .fill(LinearGradient(colors: [Color(white: 0.24), Color(white: 0.08)], startPoint: .top, endPoint: .bottom)))
            .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(.white.opacity(0.12)))
            .shadow(color: .black.opacity(0.22), radius: 14, y: 10)
            .shadow(color: .black.opacity(0.18), radius: 3, y: 2)

            HStack(spacing: 14) {
                Text(deviceName ?? "Stream Deck").font(.system(size: 12, weight: .semibold))
                if working > 0 { legend(.blue, "\(working) working") }
                if attention > 0 { legend(.orange, "\(attention) need you") }
                if done > 0 { legend(.green, "\(done) done") }
                if idle > 0 { legend(Color(nsColor: .tertiaryLabelColor), "\(idle) idle") }
            }
        }
    }
    func legend(_ c: Color, _ s: String) -> some View {
        HStack(spacing: 5) {
            Circle().fill(c).frame(width: 7, height: 7)
            Text(s).font(.system(size: 12)).foregroundStyle(.secondary)
        }
    }
}

struct DeckKey: View {
    let agent: AgentInfo?, size: CGFloat
    var body: some View {
        let working = agent?.status == "working"
        let shape = RoundedRectangle(cornerRadius: size * 0.19, style: .continuous)
        Group {
            if let agent {
                KeyThumb(agentKey: agent.key, signature: agent.signature, size: size - 6, radius: size * 0.15)
            } else {
                RoundedRectangle(cornerRadius: size * 0.15, style: .continuous).fill(Color(white: 0.07))
                    .frame(width: size - 6, height: size - 6)
            }
        }
        .padding(3)
        .background(shape.fill(Color.black))
        .overlay(shape.strokeBorder(working ? Color.blue : .white.opacity(0.06), lineWidth: working ? 2 : 1))
        .shadow(color: .black.opacity(0.6), radius: 2, y: 2)
        .help(agent.map { "\($0.name) · \($0.statusText)" } ?? "Empty key")
    }
}

struct AgentRow: View {
    let agent: AgentInfo, keys: Int
    let setShown: (Bool) -> Void
    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "line.3.horizontal").font(.system(size: 11, weight: .medium)).foregroundStyle(.tertiary)
            Keycap(agent: agent, keys: keys)
            KeyThumb(agentKey: agent.key, signature: agent.signature, size: 32, radius: 8)
                .opacity(agent.hidden ? 0.35 : 1)
            VStack(alignment: .leading, spacing: 2) {
                Text(agent.name).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                    .foregroundStyle(agent.hidden ? .secondary : .primary)
                HStack(spacing: 5) {
                    Text(agent.sourceName).foregroundStyle(.secondary)
                    Text("·").foregroundStyle(.tertiary)
                    Circle().fill(agent.statusColor).frame(width: 6, height: 6)
                    Text(agent.statusText).foregroundStyle(agent.statusColor)
                }
                .font(.system(size: 11))
            }
            Spacer(minLength: 8)
            if !agent.hidden, agent.keyIndex < 0 {
                Text("No free key").font(.system(size: 11, weight: .medium)).foregroundStyle(.orange)
                    .help("Only \(keys) keys: turn another agent off or drag this one higher")
            }
            Toggle("", isOn: Binding(get: { !agent.hidden }, set: setShown))
                .toggleStyle(.switch).labelsHidden().controlSize(.small).tint(.green)
                .help(agent.hidden ? "Show on the Stream Deck" : "Hide from the Stream Deck")
        }
        .padding(.vertical, 5)
        .listRowBackground(agent.status == "working" && !agent.hidden ? Color.blue.opacity(0.06) : Color.clear)
    }
}

/// The physical key an agent sits on: a numbered keycap, a dashed outline when there's no free key, or Off.
struct Keycap: View {
    let agent: AgentInfo, keys: Int
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 6, style: .continuous)
        Group {
            if agent.hidden {
                Text("Off").font(.system(size: 10, weight: .semibold)).foregroundStyle(.tertiary)
                    .frame(width: 30, height: 24)
                    .overlay(shape.strokeBorder(Color.primary.opacity(0.12)))
            } else if agent.keyIndex >= 0 {
                Text("\(agent.keyIndex + 1)").font(.system(size: 12, weight: .bold, design: .monospaced))
                    .foregroundStyle(.primary.opacity(0.75))
                    .frame(width: 30, height: 24)
                    .background(shape.fill(Color.primary.opacity(0.05)))
                    .overlay(shape.strokeBorder(Color.primary.opacity(0.12)))
                    .shadow(color: .black.opacity(0.12), radius: 0, y: 1)
            } else {
                Text("—").font(.system(size: 11, weight: .semibold)).foregroundStyle(.tertiary)
                    .frame(width: 30, height: 24)
                    .overlay(shape.strokeBorder(Color.orange.opacity(0.6), style: StrokeStyle(lineWidth: 1, dash: [3, 2])))
            }
        }
    }
}

/// The agent's key exactly as the Stream Deck shows it, rendered by the daemon.
struct KeyThumb: View {
    let agentKey: String, signature: String
    var size: CGFloat = 40, radius: CGFloat = 6
    @State var image: NSImage?
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        Group {
            if let image { Image(nsImage: image).resizable() } else { shape.fill(.black) }
        }
        .frame(width: size, height: size).clipShape(shape)
        .task(id: signature) {
            var c = URLComponents(string: daemonURL + "/key.png")!
            c.queryItems = [URLQueryItem(name: "key", value: agentKey), URLQueryItem(name: "size", value: "\(max(96, Int(size * 2)))")]
            if let (d, _) = try? await URLSession.shared.data(from: c.url!), let img = NSImage(data: d) { image = img }
        }
    }
}

struct SetupView: View {
    @ObservedObject var model: Model
    var grokInstalled: Bool { model.state?.grok?.installed ?? FileManager.default.fileExists(atPath: "/Applications/Grok Bot.app") }
    var body: some View {
        let system = [model.daemonUp, model.state?.device != nil, model.state?.hooks == true]
        let required = system + (grokInstalled ? [model.accessibility] : [])
        ScrollView {
            VStack(spacing: 20) {
                SetupHero(complete: model.setupComplete, done: required.filter { $0 }.count, total: required.count)

                VStack(alignment: .leading, spacing: 7) {
                    SectionHeader(title: "System", meta: "\(system.filter { $0 }.count) of \(system.count) ready")
                    VStack(spacing: 0) {
                        StepRow(done: model.daemonUp, icon: "cpu", tint: .indigo, title: "AgentDeck service",
                                detail: model.daemonUp ? "Running in the background." : "The background service that drives the Stream Deck isn't running.",
                                doneLabel: "Running") {
                            Button("Start") { model.startDaemon() }
                        }
                        RowDivider()
                        StepRow(done: model.state?.device != nil, icon: "square.grid.3x3.fill", tint: .purple, title: "Stream Deck",
                                detail: model.state?.device.map { "\($0.name) connected, \($0.keys) keys." }
                                    ?? "Plug in your Stream Deck. If Elgato's Stream Deck app is open, quit it: only one app can drive the device.",
                                doneLabel: "Connected") {
                            if NSRunningApplication.runningApplications(withBundleIdentifier: "com.elgato.StreamDeck").first != nil {
                                Button("Quit Elgato app") { NSRunningApplication.runningApplications(withBundleIdentifier: "com.elgato.StreamDeck").first?.terminate() }
                            }
                        }
                        RowDivider()
                        StepRow(done: model.state?.hooks == true, icon: "terminal.fill", tint: .orange, title: "Claude Code",
                                detail: model.state?.hooks == true ? "Status hooks installed. New and running sessions report to AgentDeck."
                                    : "Adds a small status hook to Claude Code's settings so each session can report what it's doing.",
                                doneLabel: "Installed") {
                            Button("Install") { model.installHooks() }.disabled(!model.daemonUp)
                        }
                        RowDivider()
                        StepRow(done: model.openAtLogin, optional: true, icon: "power", tint: .gray, title: "Open at login",
                                detail: model.openAtLogin ? "AgentDeck starts with your Mac." : "AgentDeck won't start until you open it.",
                                trailing: AnyView(Toggle("", isOn: Binding(get: { model.openAtLogin }, set: { model.setOpenAtLogin($0) }))
                                    .toggleStyle(.switch).labelsHidden().controlSize(.small).tint(.green))) { EmptyView() }
                    }
                    .modifier(CardStyle())
                }

                VStack(alignment: .leading, spacing: 7) {
                    SectionHeader(title: "Grok Bot", meta: grokInstalled ? (model.accessibility ? "1 of 1 ready" : "0 of 1 ready") : "Not installed")
                    if !grokInstalled {
                        Text("Grok Bot isn't installed. Skip this if you only use Claude.")
                            .font(.system(size: 12)).foregroundStyle(.secondary).padding(.horizontal, 6)
                    }
                    StepRow(done: model.accessibility, optional: !grokInstalled, icon: "hand.raised.fill", tint: .blue, title: "Accessibility",
                            detail: "Lets AgentDeck read Grok Bot's sidebar: which bots you have and whether each one is working. Nothing else is read.",
                            doneLabel: "Granted") {
                        GrantButtons(pane: "Privacy_Accessibility") {
                            // registers AgentDeck in the Accessibility list (switched off) and shows macOS's prompt
                            _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
                        }
                    }
                    .modifier(CardStyle())
                    if !model.accessibility {
                        Text("Click **Allow**, then turn on the **AgentDeck** switch in the list that opens.")
                            .font(.system(size: 12)).foregroundStyle(.secondary).padding(.horizontal, 6)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .padding(.horizontal, 16).padding(.bottom, 22)
        }
    }
}

struct RowDivider: View {
    var body: some View { Divider().padding(.leading, 60) }
}

struct SetupHero: View {
    let complete: Bool, done: Int, total: Int
    var body: some View {
        VStack(spacing: 10) {
            ZStack {
                Circle().fill((complete ? Color.green : Color.accentColor).opacity(0.14)).frame(width: 80, height: 80)
                if complete {
                    Circle().fill(Color.green.gradient).frame(width: 56, height: 56)
                        .shadow(color: .green.opacity(0.4), radius: 10, y: 6)
                    Image(systemName: "checkmark").font(.system(size: 26, weight: .bold)).foregroundStyle(.white)
                } else {
                    Circle().stroke(Color.primary.opacity(0.08), lineWidth: 6).frame(width: 56, height: 56)
                    Circle().trim(from: 0, to: total == 0 ? 0 : CGFloat(done) / CGFloat(total))
                        .stroke(Color.accentColor, style: StrokeStyle(lineWidth: 6, lineCap: .round))
                        .rotationEffect(.degrees(-90)).frame(width: 56, height: 56)
                    Text("\(done)/\(total)").font(.system(size: 14, weight: .bold, design: .rounded))
                }
            }
            .contentTransition(.symbolEffect(.replace))
            Text(complete ? "You're all set" : "Almost there").font(.system(size: 22, weight: .bold)).tracking(-0.4)
            Text(complete ? "Your agents are live on your Stream Deck." : "A few steps and your agents are on your Stream Deck.")
                .font(.system(size: 13)).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .padding(.top, 6)
        .animation(.default, value: complete)
    }
}

struct GrantButtons: View {
    let pane: String
    let request: () -> Void
    var body: some View {
        Button("Allow…") {
            request()
            // after macOS has added AgentDeck to the list, open the list so the switch is right there
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
                NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)")!)
            }
        }.buttonStyle(.borderedProminent)
    }
}

/// One checklist row: coloured icon tile, title and explanation, a status pill once done, actions until then.
struct StepRow<Actions: View>: View {
    let done: Bool
    var optional = false
    let icon: String, tint: Color, title: String, detail: String
    var doneLabel: String? = nil
    var trailing: AnyView? = nil
    @ViewBuilder let actions: () -> Actions
    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: icon).font(.system(size: 15, weight: .semibold)).foregroundStyle(.white)
                .frame(width: 32, height: 32)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(tint.gradient))
                .shadow(color: .black.opacity(0.12), radius: 1, y: 1)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.system(size: 13, weight: .semibold))
                Text(detail).font(.system(size: 12)).foregroundStyle(.secondary).lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                if !done && trailing == nil { actions().controlSize(.small).padding(.top, 6) }
            }
            Spacer(minLength: 8)
            if let trailing { trailing }
            else if done, let doneLabel { pill(doneLabel, symbol: "checkmark", color: .green) }
            else if !done { optional ? pill("Optional", symbol: nil, color: .secondary) : pill("Needs setup", symbol: "exclamationmark", color: .orange) }
        }
        .padding(.horizontal, 16).padding(.vertical, 13)
        .animation(.default, value: done)
    }
    func pill(_ s: String, symbol: String?, color: Color) -> some View {
        HStack(spacing: 4) {
            if let symbol { Image(systemName: symbol).font(.system(size: 9, weight: .heavy)) }
            Text(s).font(.system(size: 11, weight: .semibold))
        }
        .foregroundStyle(color)
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background(Capsule().fill(color.opacity(0.12)))
    }
}

// ---------- app ----------
@MainActor final class AppDelegate: NSObject, NSApplicationDelegate {
    let model = Model()
    var status: NSStatusItem!
    var window: NSWindow?

    func applicationDidFinishLaunching(_ n: Notification) {
        model.isShown = { [weak self] in self?.window?.isVisible == true }
        status = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        status.button?.image = NSImage(systemSymbolName: "square.grid.3x3.fill", accessibilityDescription: "AgentDeck")
        let menu = NSMenu()
        menu.addItem(withTitle: "Agents…", action: #selector(showAgents), keyEquivalent: "")
        menu.addItem(withTitle: "Setup…", action: #selector(showSetup), keyEquivalent: "")
        menu.addItem(.separator())
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
        menu.addItem(withTitle: "AgentDeck \(version)", action: nil, keyEquivalent: "").isEnabled = false
        menu.addItem(withTitle: "Quit AgentDeck", action: #selector(quit), keyEquivalent: "q")
        status.menu = menu
        GrokReader.start()
        // Open at login as a proper login item (System Settings › General › Login Items), launched
        // through Launch Services, so macOS lists AgentDeck by name in its permission settings.
        // Only the first time: after that the "Open at login" switch in Setup decides.
        if !UserDefaults.standard.bool(forKey: "loginItemSet") {
            UserDefaults.standard.set(true, forKey: "loginItemSet")
            Login.set(true)
        }
        // first launch, or something still missing: open the checklist
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { Task { await self.model.refresh(); if !self.model.setupComplete { self.open(.setup) } } }
    }
    // Opening the app again (Finder, Spotlight) shows the window instead of doing nothing.
    func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows: Bool) -> Bool { open(.agents); return false }

    // agentdeck://focus?… from the daemon when a key is pressed
    func application(_ application: NSApplication, open urls: [URL]) { urls.forEach(Focus.handle) }

    @objc func showAgents() { open(.agents) }
    @objc func showSetup() { open(.setup) }
    @objc func quit() {
        // stop the daemon until next login too, so the deck goes dark with the app
        for label in ["com.agentdeck.daemon"] {
            let p = Process(); p.executableURL = URL(fileURLWithPath: "/bin/launchctl")
            p.arguments = ["bootout", "gui/\(getuid())/\(label)"]; try? p.run(); p.waitUntilExit()
        }
        NSApp.terminate(nil)
    }

    func open(_ tab: Tab) {
        let w = window ?? {
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 800),
                             styleMask: [.titled, .closable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
            w.title = "AgentDeck"; w.isReleasedWhenClosed = false
            // the tab switcher lives in the title bar, level with the window buttons
            w.titlebarAppearsTransparent = true; w.titleVisibility = .hidden; w.isMovableByWindowBackground = true
            w.center()
            window = w; return w
        }()
        w.contentView = NSHostingView(rootView: MainView(model: model, tab: tab))
        Task { await model.refresh() }
        NSApp.activate()
        w.makeKeyAndOrderFront(nil)
    }
}

#if !PREVIEW
@main enum Main {
    static func main() {
        let app = NSApplication.shared
        let d = AppDelegate()
        app.delegate = d
        app.setActivationPolicy(.accessory)
        app.run()
    }
}
#endif


/// Starting with the Mac: the app is a login item (System Settings › General › Login Items) and the
/// daemon's LaunchAgent is enabled or disabled to match, so turning it off keeps both from starting.
enum Login {
    static func set(_ on: Bool) {
        if on { try? SMAppService.mainApp.register() } else { try? SMAppService.mainApp.unregister() }
        let p = Process(); p.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        p.arguments = [on ? "enable" : "disable", "gui/\(getuid())/com.agentdeck.daemon"]
        try? p.run(); p.waitUntilExit()
    }
}
