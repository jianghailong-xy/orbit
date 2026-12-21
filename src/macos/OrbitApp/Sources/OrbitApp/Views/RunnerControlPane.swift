import AppKit
import SwiftUI
import OrbitKit

/// Settings → Machines → This Mac: manages this Mac's local Orbit runner service, network proxy,
/// and logs inside the main Settings shell.
struct SettingsMacThisMacPage: View {
    @Environment(AppModel.self) private var model
    /// Inside Settings, the in-column back bar returns to the machine page; only the standalone
    /// `RunnerManagerWindow` needs an inline "Open in Orbitd" button.
    var onOpenMachinePage: ((String) -> Void)? = nil

    var body: some View {
        if let control = model.runnerControl {
            RunnerControlPane(
                control: control,
                accountEmail: model.user?.email,
                displayName: control.resolvedDisplayName(in: model.runners?.runners ?? []),
                onOpenMachinePage: onOpenMachinePage
            )
        } else {
            ContentUnavailableView("Sign in to manage this Mac",
                                   systemImage: "desktopcomputer")
        }
    }
}

/// Fallback standalone "This Mac" `Window` (opened from the menu-bar tray only when no main Orbit
/// window is currently open). Shares the exact same `RunnerControlPane` and `RunnerControl`.
struct RunnerManagerWindow: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            SettingsMacThisMacPage(onOpenMachinePage: openMachineInMainWindow)
                .navigationTitle("This Mac")
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .frame(minWidth: 640, minHeight: 540)
    }

    private func openMachineInMainWindow(_ runnerID: String) {
        model.route(to: .runner(runnerID))
        NSApp.activate(ignoringOtherApps: true)
        if let main = NSApp.windows.first(where: { ($0.isVisible || $0.isMiniaturized) && OrbitApp.isMainWindow($0) }) {
            main.deminiaturize(nil)
            main.makeKeyAndOrderFront(nil)
        } else {
            openWindow(id: OrbitApp.mainWindowID)
        }
        dismiss()
    }
}

/// The "This Mac" Settings body: local runner service status + Start/Stop/Restart/Disconnect +
/// LaunchAgent network proxy configuration + live log tail, or one-click Connect this Mac (with
/// optional pre-connect proxy configuration).
struct RunnerControlPane: View {
    @Environment(\.l10n) private var l10n
    let control: RunnerControl
    let accountEmail: String?
    let displayName: String
    var onOpenMachinePage: ((String) -> Void)? = nil

    @State private var enrollName: String
    @State private var proxyEnabled: Bool
    @State private var proxyURL: String
    @State private var noProxy: String
    @State private var bypassOrbitServer: Bool
    @State private var systemProxy: RunnerProxyConfig?
    @State private var confirmingDisconnect = false

    init(control: RunnerControl, accountEmail: String? = nil,
         displayName: String? = nil,
         onOpenMachinePage: ((String) -> Void)? = nil) {
        self.control = control
        self.accountEmail = accountEmail
        self.displayName = displayName ?? control.config?.name ?? control.defaultRunnerName
        self.onOpenMachinePage = onOpenMachinePage
        _enrollName = State(initialValue: control.defaultRunnerName)
        _proxyEnabled = State(initialValue: control.proxyConfig.isEnabled)
        _proxyURL = State(initialValue: control.proxyConfig.url)
        _noProxy = State(initialValue: control.proxyConfig.noProxy)
        _bypassOrbitServer = State(initialValue: control.proxyConfig.bypassOrbitServer)
    }

    private var draftProxy: RunnerProxyConfig {
        guard proxyEnabled else { return .disabled }
        return RunnerProxyConfig(url: proxyURL, noProxy: noProxy, bypassOrbitServer: bypassOrbitServer)
    }

    private var proxyDirty: Bool {
        if !proxyEnabled {
            return control.proxyConfig.isEnabled
        }
        return !control.proxyConfig.isEnabled
            || draftProxy.trimmedURL != control.proxyConfig.trimmedURL
            || draftProxy.trimmedNoProxy != control.proxyConfig.trimmedNoProxy
            || draftProxy.bypassOrbitServer != control.proxyConfig.bypassOrbitServer
    }

    private var canSaveProxy: Bool {
        guard !control.isBusy, proxyDirty else { return false }
        if proxyEnabled {
            return !proxyURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        return true
    }

    var body: some View {
        SettingsMacPageBody {
            if control.hasLocalRunner {
                connectedSections
            } else {
                connectSections
            }
        }
        .task {
            await control.refresh()
            syncDraftFromControl()
            systemProxy = control.detectSystemProxy()
        }
        .onChange(of: control.proxyConfig) { _, _ in
            syncDraftFromControl()
        }
        .onChange(of: proxyEnabled) { _, _ in control.clearProxyError() }
        .onChange(of: proxyURL) { _, _ in control.clearProxyError() }
        .onChange(of: noProxy) { _, _ in control.clearProxyError() }
        .onChange(of: bypassOrbitServer) { _, _ in control.clearProxyError() }
        .orbitConfirmation(
            "Disconnect “\(displayName)”?",
            isPresented: $confirmingDisconnect
        ) {
            Button("Disconnect", role: .destructive) { Task { await control.unregister() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(disconnectDetailText)
        }
    }

    private var disconnectDetailText: String {
        if control.matchesCurrentServer && !control.serverRunnerMissing {
            return "Stops the background service, removes ~/.orbit/config.json, removes this Mac from your account, and deletes its local-folder workspaces. GitHub workspaces stay on GitHub."
        }
        return "Stops the background service and removes ~/.orbit/config.json from this Mac. Does not modify your current Orbit account."
    }

    private func syncDraftFromControl() {
        proxyEnabled = control.proxyConfig.isEnabled
        proxyURL = control.proxyConfig.url
        noProxy = control.proxyConfig.noProxy
        bypassOrbitServer = control.proxyConfig.bypassOrbitServer
    }

    private func applySystemProxy(_ detected: RunnerProxyConfig) {
        proxyEnabled = true
        proxyURL = detected.url
        noProxy = detected.noProxy
        bypassOrbitServer = detected.bypassOrbitServer
        control.clearProxyError()
    }

    // MARK: - Connected state

    @ViewBuilder
    private var connectedSections: some View {
        if !control.matchesCurrentServer {
            warningBanner(
                title: "Connected to a different Orbit server",
                detail: "This Mac is configured for \(control.config?.serverUrl ?? "another server"), not \(control.serverURLString). Disconnect it first to connect here."
            )
        } else if control.serverRunnerMissing {
            warningBanner(
                title: "Removed from your account",
                detail: "Your Orbit server no longer has a record for this Mac. Disconnect to connect fresh."
            )
        }

        serviceSection
        LaunchAtLoginMacSection(runnerConnected: control.serviceInstalled)
        proxySection(forConnect: false)
        logSection
        disconnectSection

        if let m = control.message {
            Text(m)
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text2)
        }
    }

    private var serviceSection: some View {
        SettingsMacSection(
            title: "Local runner",
            action: AnyView(statusPill)
        ) {
            SettingsMacCard {
                SettingsMacRow(
                    title: displayName,
                    description: runnerMetaLine,
                    first: true
                ) {
                    HStack(spacing: 7) {
                        Button { Task { await control.start() } } label: {
                            Label("Start", systemImage: "play.fill")
                        }
                        .buttonStyle(MacWebButtonStyle(small: true))
                        .disabled(control.status.running || control.isBusy)

                        Button { Task { await control.stop() } } label: {
                            Label("Stop", systemImage: "stop.fill")
                        }
                        .buttonStyle(MacWebButtonStyle(small: true))
                        .disabled(!control.status.running || control.isBusy)

                        Button { Task { await control.restart() } } label: {
                            Label("Restart", systemImage: "arrow.clockwise")
                        }
                        .buttonStyle(MacWebButtonStyle(small: true))
                        .disabled(!control.serviceInstalled || control.isBusy)

                        Button {
                            Task {
                                await control.refresh()
                                systemProxy = control.detectSystemProxy()
                            }
                        } label: {
                            Image(systemName: "arrow.clockwise.circle")
                        }
                        .buttonStyle(MacWebButtonStyle(small: true))
                        .help("Refresh")
                        .disabled(control.isBusy)
                    }
                }

                if control.installing {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(control.enrollStage ?? "Setting up background service…")
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                    }
                    .padding(.vertical, 12)
                    .overlay(alignment: .top) {
                        Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                    }
                } else if let failure = control.installError {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                        Text(failure)
                            .font(.orbitNote)
                            .textSelection(.enabled)
                        Spacer(minLength: 8)
                        Button("Try Again") { Task { await control.installService() } }
                            .buttonStyle(MacWebButtonStyle(small: true))
                    }
                    .padding(.vertical, 12)
                    .overlay(alignment: .top) {
                        Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                    }
                }

                if control.matchesCurrentServer, !control.serverRunnerMissing,
                   let runnerID = control.config?.runnerId,
                   let openMachine = onOpenMachinePage {
                    SettingsMacRow(
                        title: "Machine page",
                        description: "View resources, coding engines, capacity limits, and workspaces for this Mac."
                    ) {
                        Button { openMachine(runnerID) } label: {
                            HStack(spacing: 4) {
                                Text("Open \(displayName)")
                                Image(systemName: "chevron.right").font(.orbitChevronFine)
                            }
                        }
                        .buttonStyle(MacWebButtonStyle(small: true))
                    }
                }
            }
        }
    }

    private var statusPill: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(control.status.running ? RunnerInk.green : OrbitTokens.Palette.text3.opacity(0.5))
                .frame(width: 8, height: 8)
            Text(LocalRunnerStatus.line(hasConfig: control.hasLocalRunner,
                                        installed: control.serviceInstalled,
                                        status: control.status, l10n: l10n))
                .font(.orbitMeta)
                .foregroundStyle(OrbitTokens.Palette.text1)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 3)
        .background(OrbitTokens.Palette.fillMuted, in: Capsule())
    }

    private var runnerMetaLine: String {
        var parts: [String] = []
        if let url = control.config?.serverUrl, !url.isEmpty { parts.append(url) }
        if let r = control.serverRunner {
            parts.append(r.online == true ? "Online" : "Offline")
            if let v = r.version, !v.isEmpty { parts.append("v\(v)") }
            if let mc = r.maxConcurrent { parts.append("\(mc) slots") }
        }
        if control.config?.autoInstallEngines == true {
            parts.append("Auto-install CLIs: On")
        }
        return parts.joined(separator: " · ")
    }

    // MARK: - Network proxy (shared between connected and pre-connect states)

    private func proxySection(forConnect: Bool) -> some View {
        let host = control.orbitServerHost ?? "this Orbit server"
        let showActionBar = !forConnect && (proxyEnabled || proxyDirty || control.savingProxy)
        return SettingsMacSection(
            title: "Network proxy",
            note: "Baked into ~/Library/LaunchAgents/com.orbit.runner.plist so the runner and coding CLIs (Claude, Codex, Cursor, etc.) inherit it.",
            action: (proxyEnabled ? systemProxy : nil).map { detected in
                AnyView(
                    Button("Use macOS Proxy") { applySystemProxy(detected) }
                        .buttonStyle(MacWebButtonStyle(small: true))
                        .disabled(control.isBusy)
                )
            }
        ) {
            SettingsMacCard {
                SettingsMacRow(
                    title: "Use a proxy",
                    description: "Route the runner and coding CLIs through an HTTP, HTTPS, or SOCKS5 proxy.",
                    first: true
                ) {
                    SettingsMacSwitch(label: "Use a proxy", isOn: $proxyEnabled)
                        .disabled(control.isBusy)
                }

                if proxyEnabled {
                    SettingsMacRow(
                        title: "Proxy URL",
                        description: "HTTP, HTTPS, or SOCKS5 proxy address."
                    ) {
                        TextField("http://127.0.0.1:7890", text: $proxyURL)
                            .textFieldStyle(.roundedBorder)
                            .font(.orbitInlineCode)
                            .frame(width: 280)
                            .disabled(control.isBusy)
                            .onSubmit {
                                if !forConnect, canSaveProxy {
                                    Task { await control.saveProxy(draftProxy) }
                                }
                            }
                    }

                    SettingsMacRow(
                        title: "No proxy",
                        description: "Optional comma-separated hosts, domains, or CIDRs that bypass the proxy."
                    ) {
                        TextField("*.corp.local, 10.0.0.0/8", text: $noProxy)
                            .textFieldStyle(.roundedBorder)
                            .font(.orbitInlineCode)
                            .frame(width: 280)
                            .disabled(control.isBusy)
                    }

                    SettingsMacRow(
                        title: "Bypass proxy for Orbit server",
                        description: "Keep runner traffic to \(host) direct (matches orbit register --proxy)."
                    ) {
                        SettingsMacSwitch(label: "Bypass proxy for Orbit server", isOn: $bypassOrbitServer)
                            .disabled(control.isBusy)
                    }
                }

                if let error = control.proxyError {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(OrbitTokens.Palette.errorSolid)
                        Text(error)
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.errorSolid)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.vertical, 10)
                    .overlay(alignment: .top) {
                        Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                    }
                }

                if showActionBar {
                    HStack(alignment: .center, spacing: 12) {
                        if control.savingProxy {
                            ProgressView().controlSize(.small)
                            Text("Applying proxy settings…")
                                .font(.orbitNote)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                        } else {
                            Text(control.status.loaded
                                 ? "Saving reloads the background service while active sessions finish (up to 1 minute)."
                                 : "Changes take effect the next time the service starts.")
                                .font(.orbitNote)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 8)
                        if proxyDirty {
                            Button("Cancel") {
                                syncDraftFromControl()
                                control.clearProxyError()
                            }
                            .buttonStyle(MacWebButtonStyle(small: true))
                            .disabled(control.isBusy)
                        }
                        Button(control.status.loaded ? "Save & Restart" : "Save") {
                            Task { await control.saveProxy(draftProxy) }
                        }
                        .buttonStyle(MacWebButtonStyle(kind: .primary, small: true))
                        .disabled(!canSaveProxy)
                    }
                    .padding(.vertical, 12)
                    .overlay(alignment: .top) {
                        Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                    }
                }
            }
        }
    }

    private var logSection: some View {
        SettingsMacSection(
            title: "Log",
            action: AnyView(
                Button("Refresh") { Task { await control.refresh() } }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .disabled(control.isBusy)
            )
        ) {
            SettingsMacCard {
                ScrollView {
                    Text(control.logLines.isEmpty ? "(no log yet)" : control.logLines.joined(separator: "\n"))
                        .font(.orbitMonoCompact)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(10)
                }
                .frame(minHeight: 110, maxHeight: 220)
                .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
                .padding(.vertical, 12)
            }
        }
    }

    private var disconnectSection: some View {
        SettingsMacSection(title: SettingsCopy.dangerZone, titleColor: OrbitTokens.Palette.error) {
            SettingsMacCard {
                SettingsMacRow(
                    title: "Disconnect this Mac",
                    description: disconnectDetailText,
                    first: true
                ) {
                    Button("Disconnect…") { confirmingDisconnect = true }
                        .buttonStyle(MacWebButtonStyle(kind: .danger, small: true))
                        .disabled(control.isBusy)
                }
            }
        }
    }

    // MARK: - Not connected state

    @ViewBuilder
    private var connectSections: some View {
        let trimmedName = enrollName.trimmingCharacters(in: .whitespacesAndNewlines)

        SettingsMacSection(
            title: "Connect this Mac",
            note: "Let Orbit run coding agents on this Mac using the CLIs signed in here. Runs quietly in the background."
        ) {
            SettingsMacCard {
                SettingsMacRow(title: "Machine name", first: true) {
                    TextField("Name", text: $enrollName)
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 260)
                        .disabled(control.isStarting)
                }
                SettingsMacRow(
                    title: "Details",
                    description: connectDetailsLine
                ) {
                    Button {
                        let target = trimmedName.isEmpty ? control.defaultRunnerName : trimmedName
                        let proxyToUse: RunnerProxyConfig? = proxyEnabled ? draftProxy : nil
                        Task { await control.enroll(name: target, proxy: proxyToUse) }
                    } label: {
                        HStack(spacing: 6) {
                            if control.isStarting {
                                ProgressView().controlSize(.small)
                                Text(control.enrollStage ?? "Connecting…")
                            } else {
                                Label("Connect this Mac", systemImage: "power")
                            }
                        }
                    }
                    .buttonStyle(MacWebButtonStyle(kind: .primary))
                    .disabled(control.isStarting || trimmedName.isEmpty)
                }
                if let m = control.message {
                    Text(m)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.errorSolid)
                        .padding(.vertical, 10)
                        .overlay(alignment: .top) {
                            Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                        }
                }
            }
        }

        LaunchAtLoginMacSection(runnerConnected: false)
        proxySection(forConnect: true)
    }

    private var connectDetailsLine: String {
        var parts = [control.serverURLString]
        if let accountEmail, !accountEmail.isEmpty { parts.append(accountEmail) }
        parts.append("\(control.hostName) · \(control.processorCount) cores")
        return parts.joined(separator: " · ")
    }

    // MARK: - Banners

    @ViewBuilder
    private func warningBanner(title: String, detail: String) -> some View {
        HStack(alignment: .top, spacing: 9) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.orbitListTitle.weight(.semibold))
                Text(detail).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(.orange.opacity(0.10), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

/// This Mac's "At login" card: what of Orbit starts by itself when the user signs in. The runner row is
/// read-only (its LaunchAgent starts it at every login while this Mac is connected); the app row is the
/// `SMAppService.mainApp` switch. Shown together so turning the app off visibly leaves the runner running.
struct LaunchAtLoginMacSection: View {
    /// Whether this Mac's runner service is installed (connected); `false` shows "Not connected".
    let runnerConnected: Bool
    @Environment(LaunchAtLoginModel.self) private var launchAtLogin
    @Environment(\.scenePhase) private var scenePhase

    private var toggleBinding: Binding<Bool> {
        Binding(
            get: { launchAtLogin.isEnabled },
            set: { enabled in Task { await launchAtLogin.setEnabled(enabled) } }
        )
    }

    var body: some View {
        SettingsMacSection(title: LaunchAtLoginCopy.sectionTitle) {
            SettingsMacCard {
                SettingsMacRow(
                    title: LaunchAtLoginCopy.runnerTitle,
                    description: runnerConnected ? LaunchAtLoginCopy.runnerAlwaysHint : LaunchAtLoginCopy.runnerNotConnectedHint,
                    first: true
                ) {
                    Text(runnerConnected ? LaunchAtLoginCopy.runnerAlways : LaunchAtLoginCopy.runnerNotConnected)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                }

                SettingsMacRow(
                    title: LaunchAtLoginCopy.toggleTitle,
                    description: launchAtLogin.isUnavailable ? LaunchAtLoginCopy.unavailableHint : LaunchAtLoginCopy.toggleHint
                ) {
                    HStack(spacing: 8) {
                        // macOS can take seconds to add or remove a login item; the switch already shows
                        // the value asked for, and this says it is still being applied.
                        if launchAtLogin.isWorking {
                            ProgressView().controlSize(.small)
                        }
                        SettingsMacSwitch(label: LaunchAtLoginCopy.toggleTitle, isOn: toggleBinding)
                            .accessibilityIdentifier(LaunchAtLoginCopy.toggleIdentifier)
                            .disabled(!launchAtLogin.canToggle)
                    }
                }

                if launchAtLogin.showsApprovalNotice {
                    HStack(alignment: .center, spacing: 12) {
                        Text(LaunchAtLoginCopy.requiresApprovalNotice)
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)
                        Button(LaunchAtLoginCopy.openLoginItems) {
                            launchAtLogin.openSystemSettings()
                        }
                        .buttonStyle(MacWebButtonStyle(small: true))
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Color.orange.opacity(0.11), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .strokeBorder(Color.orange.opacity(0.35), lineWidth: 1)
                    )
                    .padding(.bottom, 12)
                }

                if let errorMessage = launchAtLogin.errorMessage {
                    Text(errorMessage)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.errorSolid)
                        .padding(.bottom, 12)
                }
            }
        }
        .task { await launchAtLogin.refresh() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                Task { await launchAtLogin.refresh() }
            }
        }
    }
}
