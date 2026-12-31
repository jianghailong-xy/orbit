import AppKit
import SwiftUI
import OrbitKit

/// Settings → Machines → This Mac: manages this Mac's local Orbit runner service, network proxy,
/// and logs inside the main Settings shell.
struct SettingsMacThisMacPage: View {
    @Environment(\.l10n) private var l10n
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
                mayConnect: model.accounts.manages,
                teamName: model.accounts.team?.name,
                onOpenMachinePage: onOpenMachinePage
            )
        } else {
            ContentUnavailableView(l10n.t(OrbitL10n.Projects.runnerLocalSignInToManage),
                                   systemImage: "desktopcomputer")
        }
    }
}

/// Fallback standalone "This Mac" `Window` (opened from the menu-bar tray only when no main Orbit
/// window is currently open). Shares the exact same `RunnerControlPane` and `RunnerControl`.
struct RunnerManagerWindow: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            SettingsMacThisMacPage(onOpenMachinePage: openMachineInMainWindow)
                .navigationTitle(l10n.t(OrbitL10n.Macos.thisMac))
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button(l10n.t(OrbitL10n.Common.done)) { dismiss() } } }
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
    /// Connecting this Mac adds a machine to the account, which in a team is an owner's or admin's to do.
    let mayConnect: Bool
    let teamName: String?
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
         mayConnect: Bool = true, teamName: String? = nil,
         onOpenMachinePage: ((String) -> Void)? = nil) {
        self.control = control
        self.accountEmail = accountEmail
        self.displayName = displayName ?? control.config?.name ?? control.defaultRunnerName
        self.mayConnect = mayConnect
        self.teamName = teamName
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
            } else if mayConnect {
                connectSections
            } else {
                if let teamName {
                    Label(TeamAccounts.adminOnly(teamName), systemImage: "lock.fill")
                        .font(.orbitSubtext).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                LaunchAtLoginMacSection(runnerConnected: false)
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
            l10n.t(OrbitL10n.Projects.runnerLocalDisconnectTitle, ["name": .text(displayName)]),
            isPresented: $confirmingDisconnect
        ) {
            Button(l10n.t(OrbitL10n.Projects.runnerLocalDisconnectConfirm), role: .destructive) { Task { await control.unregister() } }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(disconnectDetailText)
        }
    }

    private var disconnectDetailText: String {
        if control.matchesCurrentServer && !control.serverRunnerMissing {
            return l10n.t(OrbitL10n.Projects.runnerLocalDisconnectRemoves)
        }
        return l10n.t(OrbitL10n.Projects.runnerLocalDisconnectKeepsAccount)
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
                title: l10n.t(OrbitL10n.Projects.runnerLocalOtherServerTitle),
                detail: l10n.t(OrbitL10n.Projects.runnerLocalOtherServerDetail,
                               ["configured": .text(control.config?.serverUrl ?? l10n.t(OrbitL10n.Projects.runnerLocalAnotherServer)),
                                "current": .text(control.serverURLString)])
            )
        } else if control.serverRunnerMissing {
            warningBanner(
                title: l10n.t(OrbitL10n.Projects.runnerLocalRemovedTitle),
                detail: l10n.t(OrbitL10n.Projects.runnerLocalRemovedDetail)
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
            title: l10n.t(OrbitL10n.Projects.runnerLocalSection),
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
                            Label(l10n.t(OrbitL10n.Common.menuBarStart), systemImage: "play.fill")
                        }
                        .buttonStyle(MacWebButtonStyle(small: true))
                        .disabled(control.status.running || control.isBusy)

                        Button { Task { await control.stop() } } label: {
                            Label(l10n.t(OrbitL10n.Common.menuBarStop), systemImage: "stop.fill")
                        }
                        .buttonStyle(MacWebButtonStyle(small: true))
                        .disabled(!control.status.running || control.isBusy)

                        Button { Task { await control.restart() } } label: {
                            Label(l10n.t(OrbitL10n.Common.menuBarRestart), systemImage: "arrow.clockwise")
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
                        .help(l10n.t(OrbitL10n.Settings.refresh))
                        .disabled(control.isBusy)
                    }
                }

                if control.installing {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(control.enrollStage ?? l10n.t(OrbitL10n.Projects.runnerLocalSettingUp))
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
                        Button(l10n.t(OrbitL10n.Projects.runnerLocalTryAgain)) { Task { await control.installService() } }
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
                        title: l10n.t(OrbitL10n.Projects.runnerLocalMachinePage),
                        description: l10n.t(OrbitL10n.Projects.runnerLocalMachinePageHint)
                    ) {
                        Button { openMachine(runnerID) } label: {
                            HStack(spacing: 4) {
                                Text(l10n.t(OrbitL10n.Sessions.transcriptOpenNamed, ["name": .text(displayName)]))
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
            parts.append(l10n.t(r.online == true ? OrbitL10n.Common.online : OrbitL10n.Common.offline))
            if let v = r.version, !v.isEmpty { parts.append("v\(v)") }
            if let mc = r.maxConcurrent { parts.append(l10n.t(OrbitL10n.Projects.runnerLocalSlots, ["count": .text(String(mc))])) }
        }
        if control.config?.autoInstallEngines == true {
            parts.append(l10n.t(OrbitL10n.Projects.runnerLocalAutoInstallOn))
        }
        return parts.joined(separator: " · ")
    }

    // MARK: - Network proxy (shared between connected and pre-connect states)

    private func proxySection(forConnect: Bool) -> some View {
        let host = control.orbitServerHost ?? l10n.t(OrbitL10n.Projects.runnerLocalThisServer)
        let showActionBar = !forConnect && (proxyEnabled || proxyDirty || control.savingProxy)
        return SettingsMacSection(
            title: l10n.t(OrbitL10n.Projects.runnerLocalProxyTitle),
            note: l10n.t(OrbitL10n.Projects.runnerLocalProxyNote),
            action: (proxyEnabled ? systemProxy : nil).map { detected in
                AnyView(
                    Button(l10n.t(OrbitL10n.Projects.runnerLocalUseMacProxy)) { applySystemProxy(detected) }
                        .buttonStyle(MacWebButtonStyle(small: true))
                        .disabled(control.isBusy)
                )
            }
        ) {
            SettingsMacCard {
                SettingsMacRow(
                    title: l10n.t(OrbitL10n.Projects.runnerLocalUseProxy),
                    description: l10n.t(OrbitL10n.Projects.runnerLocalUseProxyHint),
                    first: true
                ) {
                    SettingsMacSwitch(label: l10n.t(OrbitL10n.Projects.runnerLocalUseProxy), isOn: $proxyEnabled)
                        .disabled(control.isBusy)
                }

                if proxyEnabled {
                    SettingsMacRow(
                        title: l10n.t(OrbitL10n.Projects.runnerLocalProxyUrl),
                        description: l10n.t(OrbitL10n.Projects.runnerLocalProxyUrlHint)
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
                        title: l10n.t(OrbitL10n.Projects.runnerLocalNoProxy),
                        description: l10n.t(OrbitL10n.Projects.runnerLocalNoProxyHint)
                    ) {
                        TextField("*.corp.local, 10.0.0.0/8", text: $noProxy)
                            .textFieldStyle(.roundedBorder)
                            .font(.orbitInlineCode)
                            .frame(width: 280)
                            .disabled(control.isBusy)
                    }

                    SettingsMacRow(
                        title: l10n.t(OrbitL10n.Projects.runnerLocalBypass),
                        description: l10n.t(OrbitL10n.Projects.runnerLocalBypassHint, ["host": .text(host)])
                    ) {
                        SettingsMacSwitch(label: l10n.t(OrbitL10n.Projects.runnerLocalBypass), isOn: $bypassOrbitServer)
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
                            Text(l10n.t(OrbitL10n.Projects.runnerLocalApplyingProxy))
                                .font(.orbitNote)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                        } else {
                            Text(l10n.t(control.status.loaded
                                        ? OrbitL10n.Projects.runnerLocalSaveReloads
                                        : OrbitL10n.Projects.runnerLocalNextStart))
                                .font(.orbitNote)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 8)
                        if proxyDirty {
                            Button(l10n.t(OrbitL10n.Common.cancel)) {
                                syncDraftFromControl()
                                control.clearProxyError()
                            }
                            .buttonStyle(MacWebButtonStyle(small: true))
                            .disabled(control.isBusy)
                        }
                        Button(l10n.t(control.status.loaded ? OrbitL10n.Projects.runnerLocalSaveRestart : OrbitL10n.Common.save)) {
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
            title: l10n.t(OrbitL10n.Projects.landingPageLog),
            action: AnyView(
                Button(l10n.t(OrbitL10n.Settings.refresh)) { Task { await control.refresh() } }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .disabled(control.isBusy)
            )
        ) {
            SettingsMacCard {
                ScrollView {
                    Text(control.logLines.isEmpty ? l10n.t(OrbitL10n.Projects.runnerLocalNoLog) : control.logLines.joined(separator: "\n"))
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
        SettingsMacSection(title: l10n.t(OrbitL10n.Settings.dangerZone), titleColor: OrbitTokens.Palette.error) {
            SettingsMacCard {
                SettingsMacRow(
                    title: l10n.t(OrbitL10n.Projects.runnerLocalDisconnectRow),
                    description: disconnectDetailText,
                    first: true
                ) {
                    Button(l10n.t(OrbitL10n.Projects.runnerLocalDisconnectEllipsis)) { confirmingDisconnect = true }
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
            title: l10n.t(OrbitL10n.Common.menuBarConnectThisMac),
            note: l10n.t(OrbitL10n.Projects.runnerLocalConnectNote)
        ) {
            SettingsMacCard {
                SettingsMacRow(title: l10n.t(OrbitL10n.Projects.runnerLocalMachineName), first: true) {
                    TextField(l10n.t(OrbitL10n.Settings.name), text: $enrollName)
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 260)
                        .disabled(control.isStarting)
                }
                SettingsMacRow(
                    title: l10n.t(OrbitL10n.Projects.projectDetails),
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
                                Text(control.enrollStage ?? l10n.t(OrbitL10n.Common.menuBarConnecting))
                            } else {
                                Label(l10n.t(OrbitL10n.Common.menuBarConnectThisMac), systemImage: "power")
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
        parts.append(l10n.t(OrbitL10n.Projects.runnerLocalCores,
                            ["host": .text(control.hostName), "count": .text(String(control.processorCount))]))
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
    @Environment(\.l10n) private var l10n
    @Environment(LaunchAtLoginModel.self) private var launchAtLogin
    @Environment(\.scenePhase) private var scenePhase

    private var toggleBinding: Binding<Bool> {
        Binding(
            get: { launchAtLogin.isEnabled },
            set: { enabled in Task { await launchAtLogin.setEnabled(enabled, l10n: l10n) } }
        )
    }

    var body: some View {
        SettingsMacSection(title: LaunchAtLoginCopy.sectionTitle(l10n)) {
            SettingsMacCard {
                SettingsMacRow(
                    title: LaunchAtLoginCopy.runnerTitle(l10n),
                    description: runnerConnected ? LaunchAtLoginCopy.runnerAlwaysHint(l10n) : LaunchAtLoginCopy.runnerNotConnectedHint(l10n),
                    first: true
                ) {
                    Text(runnerConnected ? LaunchAtLoginCopy.runnerAlways(l10n) : LaunchAtLoginCopy.runnerNotConnected(l10n))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                }

                SettingsMacRow(
                    title: LaunchAtLoginCopy.toggleTitle(l10n),
                    description: launchAtLogin.isUnavailable ? LaunchAtLoginCopy.unavailableHint(l10n) : LaunchAtLoginCopy.toggleHint(l10n)
                ) {
                    HStack(spacing: 8) {
                        // macOS can take seconds to add or remove a login item; the switch already shows
                        // the value asked for, and this says it is still being applied.
                        if launchAtLogin.isWorking {
                            ProgressView().controlSize(.small)
                        }
                        SettingsMacSwitch(label: LaunchAtLoginCopy.toggleTitle(l10n), isOn: toggleBinding)
                            .accessibilityIdentifier(LaunchAtLoginCopy.toggleIdentifier)
                            .disabled(!launchAtLogin.canToggle)
                    }
                }

                if launchAtLogin.showsApprovalNotice {
                    HStack(alignment: .center, spacing: 12) {
                        Text(LaunchAtLoginCopy.requiresApprovalNotice(l10n))
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)
                        Button(LaunchAtLoginCopy.openLoginItems(l10n)) {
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
