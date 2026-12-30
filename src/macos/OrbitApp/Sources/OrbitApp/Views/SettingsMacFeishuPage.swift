#if os(macOS)
import SwiftUI
import OrbitKit

// Settings → Integrations → Feishu (web `FeishuIntegrationPage.tsx`, `FeishuAgentSetup.tsx`): the account's own Feishu
// or Lark app, in the web's card order. The words are `FeishuCopy.Words(l10n)`. Each card is a view of its own.

struct SettingsMacFeishuPage: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let feishu = model.feishu {
            FeishuPageBody(feishu: feishu)
        }
    }
}

private struct FeishuPageBody: View {
    let feishu: FeishuModel
    @Environment(\.l10n) private var l10n
    @State private var replacing = false
    @State private var setupCode: String?
    /// A one-time code is shown and not used yet: the page reads again until its sender is the owner.
    @State private var awaitingOwner = false

    private var w: FeishuCopy.Words { FeishuCopy.Words(l10n) }
    private var polls: Bool { feishu.integration?.isSettingUp == true || awaitingOwner }

    var body: some View {
        SettingsMacPageBody {
            if let integration = feishu.integration {
                top(integration)
                if let app = integration.app { connected(app, allowed: integration.allowed) }
                if integration.app == nil || replacing {
                    FeishuCredentialsCard(feishu: feishu, app: integration.app, allowed: integration.allowed,
                                          onDone: integration.app == nil ? nil : { replacing = false })
                }
                FeishuStepsCard()
            } else if let why = feishu.loadError {
                loadFailed(why)
            } else {
                ProgressView().frame(maxWidth: .infinity).padding(.vertical, 32)
            }
        }
        .task { await feishu.load() }
        .task(id: polls) {
            guard polls else { return }
            while (try? await Task.sleep(for: .seconds(3))) != nil { await feishu.load() }
        }
    }

    @ViewBuilder private func top(_ integration: FeishuIntegration) -> some View {
        if !integration.allowed {
            FeishuNotice(title: w.notAllowed,
                         detail: integration.app == nil ? w.notAllowedNoApp : w.notAllowedWithApp)
        } else {
            if let code = setupCode {
                FeishuApprovalCard(feishu: feishu, code: code) { approved in
                    setupCode = nil
                    if approved { replacing = false }
                }
                .id(code)
            }
            FeishuAgentCard(feishu: feishu, app: integration.app, agentReady: integration.agentSetupReady == true,
                            takesCode: setupCode == nil) { setupCode = $0 }
        }
    }

    @ViewBuilder private func connected(_ app: FeishuApp, allowed: Bool) -> some View {
        FeishuAppCard(feishu: feishu, app: app, allowed: allowed) { replacing = true }
        if allowed {
            FeishuOwnerCard(feishu: feishu, app: app, awaitingOwner: $awaitingOwner)
            FeishuAccessCard(feishu: feishu, app: app).id(app.platform + app.appId)
            FeishuGroupsCard(feishu: feishu, open: app.access.isOpen, ownerOpenId: app.ownerOpenId)
        }
    }

    private func loadFailed(_ why: String) -> some View {
        SettingsMacCard {
            SettingsMacRow(title: w.loadFailed, description: why, first: true) {
                Button(l10n.t(OrbitL10n.Common.retry)) { Task { await feishu.load() } }
                    .buttonStyle(MacWebButtonStyle(small: true))
            }
        }
    }
}

// MARK: - Parts

/// The web's `Alert`: amber for a warning, red for an error.
private struct FeishuNotice<Action: View>: View {
    let title: String
    var detail: String?
    var error = false
    @ViewBuilder var action: Action

    var body: some View {
        let palette = OrbitTokens.Palette.self
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.circle.fill")
                .font(.orbitListTitle)
                .foregroundStyle(error ? palette.badgeError : palette.badgeWarning)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.orbitListTitle).foregroundStyle(palette.text1)
                if let detail { Text(detail).font(.orbitNote).foregroundStyle(palette.text2) }
                action
            }
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 13).padding(.vertical, 10)
        .background(error ? palette.badgeErrorBg : palette.badgeWarningBg,
                    in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder((error ? palette.badgeError : palette.badgeWarning).opacity(0.4), lineWidth: 1))
    }
}

extension FeishuNotice where Action == EmptyView {
    init(title: String, detail: String? = nil, error: Bool = false) {
        self.init(title: title, detail: detail, error: error) { EmptyView() }
    }
}

private struct FeishuBadge: View {
    enum Tone { case plain, info, success, warning }
    let text: String
    var tone: Tone = .plain

    var body: some View {
        Text(text)
            .font(.orbitBadge)
            .foregroundStyle(ink)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(fill, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .fixedSize()
    }

    private var ink: Color {
        switch tone {
        case .plain: return OrbitTokens.Palette.text2
        case .info: return OrbitTokens.Palette.badgeInfo
        case .success: return OrbitTokens.Palette.badgeSuccess
        case .warning: return OrbitTokens.Palette.badgeWarning
        }
    }

    private var fill: Color {
        switch tone {
        case .plain: return OrbitTokens.Palette.badgeDefaultBg
        case .info: return OrbitTokens.Palette.badgeInfoBg
        case .success: return OrbitTokens.Palette.badgeSuccessBg
        case .warning: return OrbitTokens.Palette.badgeWarningBg
        }
    }
}

/// Small grey words that wrap.
private struct FeishuHint: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(.orbitLabel)
            .foregroundStyle(OrbitTokens.Palette.text3)
            .fixedSize(horizontal: false, vertical: true)
    }
}

private struct FeishuCode: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(.orbitInlineCode)
            .foregroundStyle(OrbitTokens.Palette.text1)
            .textSelection(.enabled)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
    }
}

private struct FeishuCopyButton: View {
    @Environment(\.l10n) private var l10n
    let text: String
    var label: String? = nil
    var kind: MacWebButtonStyle.Kind = .bordered
    @State private var copied = 0
    @State private var showsCopied = false

    var body: some View {
        Button(showsCopied ? l10n.t(OrbitL10n.Common.helpCopied) : (label ?? l10n.t(OrbitL10n.Common.helpCopy))) {
            PlatformPasteboard.copyString(text)
            showsCopied = true
            copied += 1
        }
        .buttonStyle(MacWebButtonStyle(kind: kind, small: true))
        .task(id: copied) {
            guard copied > 0, (try? await Task.sleep(for: .seconds(1.6))) != nil else { return }
            showsCopied = false
        }
    }
}

/// A button that spins while its write is on its way.
private struct FeishuButton: View {
    let title: String
    var kind: MacWebButtonStyle.Kind = .bordered
    var small = false
    var busy = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title)
                if busy { ProgressView().controlSize(.small) }
            }
        }
        .buttonStyle(MacWebButtonStyle(kind: kind, small: small))
        .disabled(busy)
    }
}

/// The web's `Radio` with a hint under its label.
private struct FeishuRadio: View {
    let label: String
    let hint: String
    let on: Bool
    let pick: () -> Void

    var body: some View {
        Button(action: pick) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: on ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(on ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
                VStack(alignment: .leading, spacing: 2) {
                    Text(label).foregroundStyle(OrbitTokens.Palette.text1)
                    Text(hint).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .font(.orbitListTitle)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// A label over its field, with a hint under it.
private struct FeishuField<Field: View>: View {
    let label: String
    var hint: String?
    @ViewBuilder let field: Field

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text1)
            field.textFieldStyle(.roundedBorder)
            if let hint { FeishuHint(hint) }
        }
    }
}

/// A card's body where it is not rows: its parts 16 apart, with room over and under.
private struct FeishuCard<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        SettingsMacCard {
            VStack(alignment: .leading, spacing: 16) { content }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 16)
        }
    }
}

/// A line of facts: the name, then its value.
private struct FeishuFact<Value: View>: View {
    let name: String
    @ViewBuilder let value: Value

    var body: some View {
        GridRow(alignment: .firstTextBaseline) {
            Text(name).foregroundStyle(OrbitTokens.Palette.text2)
            HStack(spacing: 6) { value }.foregroundStyle(OrbitTokens.Palette.text1)
        }
        .font(.orbitListTitle)
    }
}

private extension AppModel {
    /// A write's outcome as a toast: the failure and why, or what was done.
    func feishuToast(_ failure: String?, failed: String, done: String? = nil, detail: String? = nil) {
        if let failure {
            showToast(failed, detail: failure, tone: .error)
        } else if let done {
            showToast(done, subtitle: detail)
        }
    }

    var feishuWorkspaces: [Agent] { (agents?.items ?? []).filter { $0.enabled != false } }

    func feishuMachine(_ workspace: Agent?, l10n: OrbitL10n) -> String {
        guard let id = workspace?.runnerId, let runner = agents?.runnerRow(id) else {
            return l10n.t(OrbitL10n.Settings.feishuItsRunner)
        }
        return RunnerPageFormat.displayName(runner, l10n: l10n)
    }
}

// MARK: - With an agent

/// The prompt to paste into an agent, Orbit's own agent where the account can run it, and the setup code an agent gave.
private struct FeishuAgentCard: View {
    let feishu: FeishuModel
    let app: FeishuApp?
    let agentReady: Bool
    let takesCode: Bool
    let onCode: (String) -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @State private var enteringCode = false
    @State private var code = ""

    private var w: FeishuCopy.Words { FeishuCopy.Words(l10n) }

    private var prompt: String {
        app.map { FeishuCopy.managePrompt(origin: feishu.origin, app: $0) } ?? FeishuCopy.agentPrompt(origin: feishu.origin)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("✦ \(app == nil ? w.agentTitle : w.manageTitle)")
                .font(.orbitCardTitle).foregroundStyle(OrbitTokens.Palette.text1)
            Text(app == nil ? w.agentHelp : w.manageHelp)
                .font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
            if agentReady {
                HStack(spacing: 10) {
                    FeishuButton(title: app == nil ? w.agentLaunch : w.manageLaunch, kind: .primary,
                                 busy: feishu.busy.contains("agent"), action: launch)
                    FeishuHint(w.launchHint)
                }
            }
            promptBox
            if takesCode { codeEntry }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OrbitTokens.Palette.brandTint, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.brandBorder, lineWidth: 1))
    }

    private var promptBox: some View {
        HStack(alignment: .top, spacing: 12) {
            Text(prompt)
                .font(.orbitInlineCode).foregroundStyle(OrbitTokens.Palette.text1)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            FeishuCopyButton(text: prompt, label: l10n.t(OrbitL10n.Settings.feishuCopyPrompt), kind: .primary)
        }
        .padding(12)
        .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    @ViewBuilder private var codeEntry: some View {
        Button(w.haveCode) { enteringCode.toggle() }
            .buttonStyle(MacWebButtonStyle(kind: .link, small: true))
        if enteringCode {
            HStack(spacing: 8) {
                TextField("XXXXX-XXXXX", text: $code)
                    .textFieldStyle(.roundedBorder)
                    .frame(width: 220)
                    .onSubmit(submit)
                Button(w.checkCode, action: submit)
                    .buttonStyle(MacWebButtonStyle(kind: .primary, small: true))
                    .disabled(FeishuCopy.setupCode(code).isEmpty)
            }
        }
    }

    private func submit() {
        let read = FeishuCopy.setupCode(code)
        guard !read.isEmpty else { return }
        code = ""
        enteringCode = false
        onCode(read)
    }

    private func launch() {
        Task {
            switch await feishu.startAgentSetup() {
            case .success(let setup):
                model.selectedSection = .agents
                model.route(to: .session(setup.sessionId))
            case .failure(let failure):
                model.feishuToast(failure.reason, failed: w.launchFailed)
            }
        }
    }
}

/// The app an agent staged under a setup code, for the owner to approve with its App Secret, or decline.
private struct FeishuApprovalCard: View {
    let feishu: FeishuModel
    let code: String
    /// The card is done with: true once approved.
    let onDone: (Bool) -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @State private var request: Result<FeishuSetupRequest, FeishuFailure>?
    @State private var secret = ""
    @State private var confirmed = false
    @State private var failure: (title: String, why: String)?

    private var w: FeishuCopy.Words { FeishuCopy.Words(l10n) }

    var body: some View {
        SettingsMacSection(title: w.approveTitle) {
            FeishuCard {
                switch request {
                case nil: ProgressView().frame(maxWidth: .infinity)
                case .failure(let failure):
                    FeishuNotice(title: w.codeUnavailable, detail: failure.reason)
                    dismissRow
                case .success(let request): content(request)
                }
            }
        }
        .task { request = await feishu.setupRequest(code: code, l10n: l10n) }
        .onDisappear { secret = "" }
    }

    @ViewBuilder private func content(_ request: FeishuSetupRequest) -> some View {
        facts(request)
        if request.isPending {
            if let old = request.replaces {
                FeishuNotice(title: w.willReplace, detail: FeishuCopy.replaceWarning(old, l10n: l10n))
            }
            FeishuField(label: l10n.t(OrbitL10n.Settings.feishuAppSecretLabel), hint: w.approveSecretHint) {
                SecureField(w.approveSecretPlaceholder, text: $secret)
            }
            if request.replaces != nil {
                Toggle(w.confirmReplace, isOn: $confirmed).toggleStyle(.checkbox).font(.orbitSubtext)
            }
            if let failure { FeishuNotice(title: failure.title, detail: failure.why, error: true) }
            HStack(spacing: 8) {
                Spacer()
                FeishuButton(title: l10n.t(OrbitL10n.Settings.feishuDecline), busy: feishu.busy.contains("decline"), action: decline)
                    .disabled(feishu.busy.contains("approve"))
                FeishuButton(title: w.approve, kind: .primary, busy: feishu.busy.contains("approve"), action: approve)
                    .disabled(trimmed.isEmpty || (request.replaces != nil && !confirmed) || feishu.busy.contains("decline"))
            }
        } else {
            FeishuNotice(title: FeishuCopy.requestOverTitle(request.status, l10n: l10n), detail: w.requestOver)
            dismissRow
        }
    }

    private func facts(_ request: FeishuSetupRequest) -> some View {
        Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 8) {
            FeishuFact(name: l10n.t(OrbitL10n.Settings.feishuVerificationCode)) { FeishuCode(request.userCode) }
            FeishuFact(name: l10n.t(OrbitL10n.Settings.feishuPlatformLabel)) {
                Text(FeishuCopy.platformName(request.platform, l10n: l10n))
                FeishuHint("(\(FeishuCopy.host(request.platform)))")
            }
            FeishuFact(name: l10n.t(OrbitL10n.Settings.feishuAppIdLabel)) { FeishuCode(request.appId) }
            if let ip = request.requesterIp {
                FeishuFact(name: l10n.t(OrbitL10n.Settings.feishuRequestedFrom)) {
                    FeishuCode(ip)
                    if request.sameNetworkAsBrowser {
                        FeishuBadge(text: l10n.t(OrbitL10n.Settings.feishuSameNetworkMacBadge), tone: .success)
                    }
                }
            }
            if let email = model.user?.email {
                FeishuFact(name: l10n.t(OrbitL10n.Settings.feishuOrbitAccount)) { Text(email) }
            }
        }
    }

    private var dismissRow: some View {
        HStack {
            Spacer()
            Button(l10n.t(OrbitL10n.Common.dismiss)) { onDone(false) }.buttonStyle(MacWebButtonStyle())
        }
    }

    private var trimmed: String { secret.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func approve() {
        Task {
            if let why = await feishu.approve(code: code, appSecret: trimmed, confirmReplace: confirmed) {
                failure = (w.approveFailed, why)
                return
            }
            secret = ""
            model.showToast(w.approved, subtitle: w.approvedDetail)
            onDone(true)
        }
    }

    private func decline() {
        Task {
            if let why = await feishu.decline(code: code) {
                failure = (w.declineFailed, why)
                return
            }
            model.showToast(w.declined)
            onDone(false)
        }
    }
}

// MARK: - Your app

private struct FeishuAppCard: View {
    let feishu: FeishuModel
    let app: FeishuApp
    let allowed: Bool
    let onReplace: () -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @State private var confirmingRemove = false

    private var w: FeishuCopy.Words { FeishuCopy.Words(l10n) }

    var body: some View {
        SettingsMacSection(title: w.yourApp, action: AnyView(badge)) {
            SettingsMacCard {
                VStack(alignment: .leading, spacing: 16) {
                    if app.secretUnreadable { FeishuNotice(title: w.secretUnreadable) }
                    if let error = app.lastError { FeishuNotice(title: w.problem, detail: error, error: true) }
                    facts
                }
                .padding(.vertical, 16)
                switches
                workspaceRow
                actions
            }
        }
        .orbitConfirmation(w.removeTitle, isPresented: $confirmingRemove) {
            Button(w.removeApp, role: .destructive) {
                Task { model.feishuToast(await feishu.remove(), failed: w.removeFailed, done: w.removed) }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(w.removeDetail)
        }
    }

    private var badge: FeishuBadge {
        if app.secretUnreadable { return FeishuBadge(text: w.needsSecret, tone: .warning) }
        return app.enabled
            ? FeishuBadge(text: l10n.t(OrbitL10n.Settings.feishuBadgeSaved), tone: .success)
            : FeishuBadge(text: l10n.t(OrbitL10n.Common.off))
    }

    private var facts: some View {
        Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 8) {
            FeishuFact(name: l10n.t(OrbitL10n.Settings.feishuPlatformLabel)) {
                Text(FeishuCopy.platformName(app.platform, l10n: l10n))
                FeishuHint("(\(FeishuCopy.host(app.platform)))")
            }
            FeishuFact(name: l10n.t(OrbitL10n.Settings.feishuAppIdLabel)) { FeishuCode(app.appId) }
            FeishuFact(name: l10n.t(OrbitL10n.Settings.feishuAppSecretLabel)) {
                FeishuHint(app.secretUnreadable ? w.secretSavedUnreadable : w.secretSaved)
            }
            FeishuFact(name: l10n.t(OrbitL10n.Settings.feishuConnectionLabel)) { Text(FeishuCopy.connection(app, l10n: l10n)) }
            if let bot = app.botName { FeishuFact(name: l10n.t(OrbitL10n.Settings.feishuBotLabel)) { Text(bot) } }
            FeishuFact(name: l10n.t(OrbitL10n.Settings.feishuLastEventLabel)) {
                FeishuHint(app.lastEventAt.flatMap(RelativeTime.parse).map { l10n.formatDate($0, template: "yMd jms") }
                    ?? w.noEvent)
            }
        }
    }

    @ViewBuilder private var switches: some View {
        row(w.useApp, w.useAppHint, "enabled", app.enabled)
        row(w.alerts, w.alertsHint, "alertsInFeishu", app.alertsInFeishu)
        // These two only shape alert cards, so they are shown only while alerts are sent; their values are kept.
        if app.alertsInFeishu {
            row(w.detail, w.detailHint, "messageDetail", app.messageDetail == "FULL") {
                .string($0 ? "FULL" : "TITLES_ONLY")
            }
            row(w.approvals, w.approvalsHint, "approvalsInFeishu", app.approvalsInFeishu)
        }
        row(w.showOrbit, w.showOrbitHint, "showOrbit", app.showOrbit)
    }

    private func row(_ title: String, _ hint: String, _ key: String, _ on: Bool,
                     value: @escaping (Bool) -> JSONValue = { .bool($0) }) -> some View {
        SettingsMacRow(title: title, description: hint) {
            SettingsMacSwitch(label: title, isOn: Binding(get: { on }, set: { change(key, value($0)) }))
                .disabled(feishu.busy.contains(key))
        }
    }

    private var workspaceRow: some View {
        let key = "defaultWorkspaceId"
        var options: [MacWebSelect<String?>.Option] = [.init(value: nil, label: w.noDefaultWorkspace)]
        options += model.feishuWorkspaces.map { .init(value: $0.id, label: $0.name) }
        return SettingsMacRow(title: w.defaultWorkspace, description: w.defaultWorkspaceHint) {
            MacWebSelect<String?>(label: w.defaultWorkspace, options: options,
                                  selection: Binding(get: { app.defaultWorkspaceId },
                                                     set: { change(key, $0.map(JSONValue.string) ?? .null) }),
                                  width: 200)
                .disabled(feishu.busy.contains(key))
        }
    }

    private var actions: some View {
        HStack(spacing: 8) {
            Spacer()
            Button(w.replaceCredentials, action: onReplace)
                .buttonStyle(MacWebButtonStyle()).disabled(!allowed)
            FeishuButton(title: w.removeApp, kind: .danger, busy: feishu.busy.contains("remove")) {
                confirmingRemove = true
            }
        }
        .padding(.vertical, 12)
    }

    private func change(_ key: String, _ value: JSONValue) {
        Task { model.feishuToast(await feishu.change(key, value), failed: w.changeFailed) }
    }
}

// MARK: - Your Feishu account

private struct FeishuOwnerCard: View {
    let feishu: FeishuModel
    let app: FeishuApp
    @Binding var awaitingOwner: Bool
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL
    @State private var code: FeishuConnectCode?
    @State private var confirmingDisconnect = false

    private var w: FeishuCopy.Words { FeishuCopy.Words(l10n) }
    private var owned: Bool { app.ownerOpenId != nil }

    var body: some View {
        SettingsMacSection(title: w.account,
                           action: AnyView(FeishuBadge(text: l10n.t(owned ? OrbitL10n.Common.menuBarConnected : OrbitL10n.Settings.feishuNotConnected),
                                                       tone: owned ? .success : .plain))) {
            FeishuCard {
                state
                if owned && app.ownerName == nil {
                    FeishuNotice(title: w.nameUnread, detail: w.nameUnreadDetail) {
                        FeishuCopyButton(text: FeishuCopy.ownerNameFixPrompt(origin: feishu.origin, app: app),
                                         label: w.copyFixPrompt)
                    }
                }
                FeishuHint(w.ownerHint)
                if let code { codeBox(code) }
                actions
            }
        }
        // A new owner means the code was used.
        .onChange(of: app.ownerOpenId) { _, _ in clearCode() }
        .onDisappear(perform: clearCode)
        .task(id: code) {
            guard let code, let end = RelativeTime.parse(code.expiresAt) else { return }
            if (try? await Task.sleep(for: .seconds(max(0, end.timeIntervalSinceNow)))) != nil { awaitingOwner = false }
        }
        .orbitConfirmation(w.disconnectTitle, isPresented: $confirmingDisconnect) {
            Button(w.disconnect, role: .destructive, action: disconnect)
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(w.disconnectDetail)
        }
    }

    private var state: some View {
        Group {
            if owned {
                connectedAsText(app.ownerName ?? w.unnamedOwner)
            } else {
                Text(w.noOwner)
            }
        }
        .font(.orbitListTitle)
        .foregroundStyle(OrbitTokens.Palette.text1)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func connectedAsText(_ name: String) -> Text {
        l10n.segments(OrbitL10n.Settings.feishuConnectedAs, ["name": .text(name)]).reduce(Text("")) { acc, seg in
            switch seg {
            case .text(let s): return acc + Text(s)
            case .tag(0, let children):
                return acc + Text(children.map { segmentText($0) }.joined()).fontWeight(.semibold)
            case .tag(_, let children):
                return acc + Text(children.map { segmentText($0) }.joined())
            }
        }
    }

    private func segmentText(_ seg: OrbitL10n.Segment) -> String {
        switch seg {
        case .text(let s): return s
        case .tag(_, let children): return children.map { segmentText($0) }.joined()
        }
    }

    private func codeBox(_ code: FeishuConnectCode) -> some View {
        let expires = RelativeTime.parse(code.expiresAt).map { FeishuCopy.time($0, l10n: l10n) } ?? code.expiresAt
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Text(code.code)
                    .font(.orbitSettingsTitle.monospaced())
                    .tracking(4)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .textSelection(.enabled)
                FeishuCopyButton(text: code.code)
            }
            FeishuHint(FeishuCopy.sendCodeHint(until: expires, l10n: l10n))
            if let url = URL(string: code.applink) {
                Button(w.openBot) { openURL(url) }.buttonStyle(MacWebButtonStyle(kind: .primary))
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private var actions: some View {
        HStack(spacing: 8) {
            Spacer()
            if owned {
                FeishuButton(title: w.disconnect, kind: .danger, busy: feishu.busy.contains("disconnect")) {
                    confirmingDisconnect = true
                }
            }
            FeishuButton(title: w.sendTest, busy: feishu.busy.contains("test"), action: sendTest)
                .disabled(!owned)
                .help(owned ? "" : w.sendTestNeedsOwner)
            FeishuButton(title: code != nil ? w.anotherCode : owned ? w.differentAccount : w.connectAccount,
                         kind: owned ? .bordered : .primary, busy: feishu.busy.contains("code"), action: generate)
        }
    }

    private func clearCode() {
        code = nil
        awaitingOwner = false
    }

    private func generate() {
        Task {
            switch await feishu.connectCode() {
            case .success(let answer):
                code = answer
                awaitingOwner = true
            case .failure(let failure):
                model.feishuToast(failure.reason, failed: w.codeFailed)
            }
        }
    }

    private func sendTest() {
        Task {
            model.feishuToast(await feishu.sendTest(), failed: w.testFailed,
                              done: w.testSent, detail: w.testSentDetail)
        }
    }

    private func disconnect() {
        Task {
            model.feishuToast(await feishu.disconnectOwner(), failed: w.disconnectFailed,
                              done: w.disconnected, detail: w.disconnectedDetail)
        }
    }
}

// MARK: - Who can use the bot

private struct FeishuAccessCard: View {
    let feishu: FeishuModel
    let app: FeishuApp
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @State private var draft: FeishuAccessSettings
    /// Limits typed out of range, or left empty: Save waits for them.
    @State private var badLimits: Set<String> = []
    /// Moves when the draft is put back, so the limit fields take its numbers.
    @State private var seed = 0
    @State private var failure: String?

    init(feishu: FeishuModel, app: FeishuApp) {
        self.feishu = feishu
        self.app = app
        _draft = State(initialValue: app.access)
    }

    private var w: FeishuCopy.Words { FeishuCopy.Words(l10n) }
    private var saving: Bool { feishu.busy.contains("access") }
    private var changed: Bool { draft != app.access || !badLimits.isEmpty }

    var body: some View {
        SettingsMacSection(title: w.access,
                           action: app.access.isOpen ? AnyView(FeishuBadge(text: w.openToOthers, tone: .warning)) : nil) {
            FeishuCard {
                FeishuRadio(label: w.onlyYou, hint: w.onlyYouHint, on: !draft.isOpen) {
                    draft.mode = FeishuAccessSettings.ownerOnly
                }
                FeishuRadio(label: w.everyone, hint: w.everyoneHint, on: draft.isOpen) {
                    draft.mode = FeishuAccessSettings.availabilityScope
                }
                if draft.isOpen { openSettings }
                if let failure { FeishuNotice(title: w.accessFailed, detail: failure, error: true) }
                actions
            }
        }
        .onChange(of: draft) { _, _ in failure = nil }
        // Changed elsewhere (another client): followed unless this page has edits of its own.
        .onChange(of: app.access) { old, _ in if draft == old { reset() } }
    }

    private var openSettings: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(w.othersSessions).font(.orbitListTitle.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.text1)
            workspaceRow
            modeRow
            limits.padding(.vertical, 12)
            consequence
        }
        .padding(16)
        .background(OrbitTokens.Palette.bgSubtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .padding(.leading, 24)
    }

    private var workspaceRow: some View {
        var options = model.feishuWorkspaces.map {
            MacWebSelect<String?>.Option(value: $0.id, label: "\($0.name) · \(model.feishuMachine($0, l10n: l10n))")
        }
        if draft.workspaceId == nil { options.insert(.init(value: nil, label: w.chooseWorkspace), at: 0) }
        let label = l10n.t(OrbitL10n.Settings.feishuWorkspaceLabel)
        return SettingsMacRow(title: label, description: w.workspaceHint, first: true) {
            MacWebSelect<String?>(label: label, options: options, selection: $draft.workspaceId, width: 220)
        }
    }

    private var modeRow: some View {
        let modes = w.modes
        let label = l10n.t(OrbitL10n.Settings.feishuPermissionModeLabel)
        return SettingsMacRow(title: label,
                              description: modes.first { $0.value == draft.permissionMode }?.hint) {
            MacWebSelect(label: label,
                         options: modes.map { .init(value: $0.value, label: $0.label) },
                         selection: $draft.permissionMode, width: 220)
        }
    }

    private var limits: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(l10n.t(OrbitL10n.Settings.feishuLimitsLabel)).font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text1)
            Text(w.limitsHint).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2)
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 8) {
                limitRow(w.eachPerson,
                         atATimeLabel: l10n.t(OrbitL10n.Settings.feishuEachPersonAtATime),
                         aDayLabel: l10n.t(OrbitL10n.Settings.feishuEachPersonADay),
                         \.maxRunningPerPerson, \.sessionsPerDayPerPerson)
                limitRow(w.everyoneTogether,
                         atATimeLabel: l10n.t(OrbitL10n.Settings.feishuEveryoneAtATime),
                         aDayLabel: l10n.t(OrbitL10n.Settings.feishuEveryoneADay),
                         \.maxRunningTotal, \.sessionsPerDayTotal)
            }
            .font(.orbitListTitle)
            .foregroundStyle(OrbitTokens.Palette.text1)
            .id(seed)
        }
    }

    private func limitRow(_ who: String, atATimeLabel: String, aDayLabel: String,
                          _ atATime: WritableKeyPath<FeishuAccessSettings, Int>,
                          _ aDay: WritableKeyPath<FeishuAccessSettings, Int>) -> some View {
        GridRow {
            Text(who)
            limit(atATimeLabel, atATime, max: FeishuCopy.maxAtATime)
            Text(l10n.t(OrbitL10n.Settings.feishuAtATime))
            limit(aDayLabel, aDay, max: FeishuCopy.maxPerDay)
            Text(l10n.t(OrbitL10n.Settings.feishuADay))
        }
    }

    private func limit(_ label: String, _ path: WritableKeyPath<FeishuAccessSettings, Int>, max: Int) -> some View {
        FeishuLimitField(label: label, initial: draft[keyPath: path], range: 1...max) { value in
            if let value {
                draft[keyPath: path] = value
                badLimits.remove(label)
            } else {
                badLimits.insert(label)
            }
        }
    }

    private var consequence: some View {
        let workspace = model.feishuWorkspaces.first { $0.id == draft.workspaceId }
        return FeishuNotice(title: FeishuCopy.openConsequenceTitle(runner: model.feishuMachine(workspace, l10n: l10n),
                                                                   mode: draft.permissionMode, l10n: l10n),
                            detail: "\(w.openConsequence) \(w.openAvailability)") {
            Link(w.openConsole, destination: FeishuCopy.consoleURL(app.platform, appID: app.appId))
                .font(.orbitNote)
        }
    }

    private var actions: some View {
        HStack(spacing: 8) {
            FeishuHint(w.ownerChannelNote)
            Spacer()
            Button(l10n.t(OrbitL10n.Common.cancel), action: reset).buttonStyle(MacWebButtonStyle()).disabled(!changed || saving)
            FeishuButton(title: l10n.t(OrbitL10n.Common.save), kind: .primary, busy: saving, action: save)
                .disabled(!draft.canSave(over: app.access) || (draft.isOpen && !badLimits.isEmpty))
        }
    }

    private func reset() {
        draft = app.access
        badLimits = []
        failure = nil
        seed += 1
    }

    private func save() {
        Task {
            if let why = await feishu.saveAccess(draft) {
                failure = why
                return
            }
            if let saved = feishu.integration?.app?.access {
                draft = saved
                badLimits = []
                seed += 1
            }
            model.showToast(draft.isOpen ? w.accessOpened : w.accessClosed)
        }
    }
}

/// A whole number typed into a small box: its value while it is in range, else nil.
private struct FeishuLimitField: View {
    @Environment(\.l10n) private var l10n
    let label: String
    let range: ClosedRange<Int>
    let onChange: (Int?) -> Void
    @State private var text: String

    init(label: String, initial: Int, range: ClosedRange<Int>, onChange: @escaping (Int?) -> Void) {
        self.label = label
        self.range = range
        self.onChange = onChange
        _text = State(initialValue: String(initial))
    }

    private var value: Int? { Int(text.trimmingCharacters(in: .whitespaces)).flatMap { range.contains($0) ? $0 : nil } }

    var body: some View {
        TextField("", text: $text)
            .textFieldStyle(.roundedBorder)
            .frame(width: 72)
            .foregroundStyle(value == nil ? OrbitTokens.Palette.errorSolid : OrbitTokens.Palette.text1)
            .help(l10n.t(OrbitL10n.Settings.feishuLimitRange,
                         ["min": .number(range.lowerBound), "max": .number(range.upperBound)]))
            .accessibilityLabel(label)
            .onChange(of: text) { _, _ in onChange(value) }
    }
}

// MARK: - Groups

private struct FeishuGroupsCard: View {
    let feishu: FeishuModel
    let open: Bool
    let ownerOpenId: String?
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @State private var removing: FeishuChatRoute?

    private var w: FeishuCopy.Words { FeishuCopy.Words(l10n) }

    var body: some View {
        SettingsMacSection(title: w.groups) {
            SettingsMacCard {
                FeishuHint(open ? w.groupsHintOpen : w.groupsHint).padding(.vertical, 14)
                if let why = feishu.groupsError {
                    FeishuNotice(title: w.groupsLoadFailed, detail: why, error: true).padding(.bottom, 14)
                }
                // A read that failed leaves the groups read before it in place.
                if let groups = feishu.groups {
                    if groups.isEmpty {
                        FeishuHint(open ? w.noGroupsOpen : w.noGroups).padding(.bottom, 14)
                    }
                    ForEach(groups) { row($0) }
                } else if feishu.groupsError == nil {
                    ProgressView().frame(maxWidth: .infinity).padding(.bottom, 14)
                }
            }
        }
        .task { await feishu.loadGroups() }
        .orbitConfirmation({ (route: FeishuChatRoute) in
            l10n.t(OrbitL10n.Settings.feishuRemoveGroupTitle, ["name": .text(name(route))])
        },
                           isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                           presenting: removing) { route in
            Button(w.removeGroup, role: .destructive) { remove(route) }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: { _ in
            Text(w.removeGroupDetail)
        }
    }

    private func name(_ route: FeishuChatRoute) -> String { route.chatName ?? w.unnamedGroup }

    private func lines(_ route: FeishuChatRoute) -> String {
        if route.usesAppSettings {
            if !route.enabled { return route.botRemoved ? w.botRemoved : w.openGroupOff }
            return open ? FeishuCopy.firstUse(route, l10n: l10n) : w.openGroupIdle
        }
        let workspace = model.agents?.agent(route.workspaceId)?.name ?? l10n.t(OrbitL10n.Settings.feishuAWorkspace)
        let line = FeishuCopy.groupLine(route, workspace: workspace, ownerOpenId: ownerOpenId, l10n: l10n)
        if route.enabled || route.disabledReason == nil { return line }
        return line + "\n" + (route.botRemoved ? w.botRemoved : w.groupOff)
    }

    private func row(_ route: FeishuChatRoute) -> some View {
        HStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(name(route)).font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text1)
                    FeishuBadge(text: route.usesAppSettings ? w.usesSettingsAbove : w.ownSettings,
                                tone: route.usesAppSettings ? .info : .success)
                }
                Text(lines(route)).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
                if route.botRemoved && !route.usesAppSettings {
                    FeishuCopyButton(text: FeishuCopy.groupRemovedFixPrompt(origin: feishu.origin, group: name(route)),
                                     label: w.copyFixPrompt)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            SettingsMacSwitch(label: name(route), isOn: Binding(get: { route.enabled }, set: { set(route, $0) }))
                .disabled(route.botRemoved || feishu.busy.contains(route.id))
            // A group using the app's settings comes back with its next mention, so it has a switch and no removal.
            if !route.usesAppSettings {
                FeishuButton(title: l10n.t(OrbitL10n.Settings.poolRemove), kind: .danger, small: true, busy: feishu.busy.contains(route.id)) {
                    removing = route
                }
            }
        }
        .padding(.vertical, 12)
        .overlay(alignment: .top) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
    }

    private func set(_ route: FeishuChatRoute, _ enabled: Bool) {
        Task { model.feishuToast(await feishu.setGroup(route.id, enabled: enabled), failed: w.groupChangeFailed) }
    }

    private func remove(_ route: FeishuChatRoute) {
        Task {
            model.feishuToast(await feishu.removeGroup(route.id), failed: w.groupRemoveFailed,
                              done: w.groupRemoved)
        }
    }
}

// MARK: - Credentials

/// A new app's App ID and App Secret, or new ones for the app connected. Feishu checks them before anything is saved.
private struct FeishuCredentialsCard: View {
    let feishu: FeishuModel
    let app: FeishuApp?
    let allowed: Bool
    /// Closes the card; nil where it is the page's own form.
    let onDone: (() -> Void)?
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @State private var platform: FeishuPlatform
    @State private var appID: String
    @State private var secret = ""
    @State private var failure: String?

    init(feishu: FeishuModel, app: FeishuApp?, allowed: Bool, onDone: (() -> Void)?) {
        self.feishu = feishu
        self.app = app
        self.allowed = allowed
        self.onDone = onDone
        _platform = State(initialValue: app.flatMap { FeishuPlatform(rawValue: $0.platform) } ?? .feishu)
        _appID = State(initialValue: app?.appId ?? "")
    }

    private var w: FeishuCopy.Words { FeishuCopy.Words(l10n) }
    private var saving: Bool { feishu.busy.contains("connect") }
    private var id: String { appID.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var trimmedSecret: String { secret.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        SettingsMacSection(title: app == nil ? w.connectApp : w.replaceCredentials) {
            FeishuCard {
                fields.disabled(!allowed).opacity(allowed ? 1 : 0.5)
                if let failure { FeishuNotice(title: w.saveFailed, detail: failure, error: true) }
                HStack(spacing: 8) {
                    Spacer()
                    if let onDone {
                        Button(l10n.t(OrbitL10n.Common.cancel), action: onDone).buttonStyle(MacWebButtonStyle()).disabled(saving)
                    }
                    FeishuButton(title: l10n.t(app == nil ? OrbitL10n.Settings.providersConnect : OrbitL10n.Common.save),
                                 kind: .primary, busy: saving, action: save)
                        .disabled(!allowed || id.isEmpty || trimmedSecret.isEmpty)
                }
            }
        }
        .onDisappear { secret = "" }
    }

    @ViewBuilder private var fields: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(l10n.t(OrbitL10n.Settings.feishuPlatformLabel)).font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text1)
            ForEach(FeishuPlatform.allCases, id: \.self) { choice in
                FeishuRadio(label: FeishuCopy.platformName(choice.rawValue, l10n: l10n), hint: FeishuCopy.host(choice.rawValue),
                            on: platform == choice) { platform = choice }
            }
        }
        FeishuField(label: l10n.t(OrbitL10n.Settings.feishuAppIdLabel)) { TextField(FeishuCopy.appIDPlaceholder, text: $appID) }
        FeishuField(label: l10n.t(OrbitL10n.Settings.feishuAppSecretLabel), hint: w.credentialsHint) {
            SecureField(app == nil ? w.secretPlaceholder : w.secretAgainPlaceholder, text: $secret)
        }
    }

    private func save() {
        failure = nil
        Task {
            if let why = await feishu.connect(platform: platform, appID: id, appSecret: trimmedSecret) {
                failure = why
                return
            }
            secret = ""
            model.showToast(w.saved, subtitle: w.savedDetail)
            onDone?()
        }
    }
}

// MARK: - In the developer console

private struct FeishuStepsCard: View {
    @Environment(\.l10n) private var l10n
    private var w: FeishuCopy.Words { FeishuCopy.Words(l10n) }

    var body: some View {
        SettingsMacSection(title: w.steps) {
            FeishuCard {
                step(1, w.stepCreate) {
                    words(createDetail)
                }
                step(2, w.stepPermissions) {
                    ForEach(w.scopes, id: \.name) { scope in name(scope.name, scope.purpose) }
                    FeishuHint(w.stepPermissionsNote)
                }
                step(3, w.stepCredentials) { words(Text(w.stepCredentialsDetail)) }
                step(4, w.stepConnection) {
                    words(Text(w.stepConnectionDetail))
                    ForEach(FeishuCopy.events, id: \.self) { name($0) }
                    words(Text(w.stepCallback))
                    ForEach(FeishuCopy.callbacks, id: \.self) { name($0) }
                    FeishuHint(w.stepConnectionNote)
                }
                step(5, w.stepPublish) { words(Text(w.stepPublishDetail)) }
                FeishuHint(w.oneConsumer)
            }
        }
    }

    private var createDetail: Text {
        let feishu = FeishuCopy.consoleURL(FeishuPlatform.feishu.rawValue)
        let lark = FeishuCopy.consoleURL(FeishuPlatform.lark.rawValue)
        return l10n.segments(OrbitL10n.Settings.feishuStep1Body).reduce(Text("")) { acc, seg in
            switch seg {
            case .text(let s): return acc + Text(s)
            case .tag(0, let children):
                var link = AttributedString(children.map { segmentText($0) }.joined())
                link.link = feishu
                return acc + Text(link)
            case .tag(1, let children):
                var link = AttributedString(children.map { segmentText($0) }.joined())
                link.link = lark
                return acc + Text(link)
            case .tag(_, let children):
                return acc + Text(children.map { segmentText($0) }.joined())
            }
        }
    }

    private func segmentText(_ seg: OrbitL10n.Segment) -> String {
        switch seg {
        case .text(let s): return s
        case .tag(_, let children): return children.map { segmentText($0) }.joined()
        }
    }

    private func words(_ text: Text) -> some View {
        text.font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text2)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func step<Content: View>(_ number: Int, _ title: String, @ViewBuilder _ content: () -> Content) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text("\(number).").font(.orbitListTitle.monospacedDigit()).foregroundStyle(OrbitTokens.Palette.text2)
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text1)
                content()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func name(_ name: String, _ purpose: String? = nil) -> some View {
        HStack(spacing: 6) {
            FeishuCode(name)
            FeishuCopyButton(text: name)
                .accessibilityLabel(l10n.t(OrbitL10n.Settings.feishuCopyNameAria, ["name": .text(name)]))
            if let purpose { FeishuHint(purpose) }
        }
    }
}
#endif
