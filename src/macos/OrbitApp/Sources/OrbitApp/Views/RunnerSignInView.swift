import SwiftUI
import OrbitKit

struct GoogleSignInTermsView: View {
    @Environment(\.l10n) private var l10n
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(l10n.t(OrbitL10n.Settings.accountCopyGoogleTermsWarning))
            Link(l10n.t(OrbitL10n.Settings.accountCopyGoogleTerms), destination: EngineAuth.googleTermsURL)
        }
        .font(.orbitLabel)
        .foregroundStyle(Color.secondary)
    }
}

// Signing an engine CLI back in on the runner's own machine, from here. Two views:
//
//   • RunnerSignInView — the relay itself (start → open the page → paste the code / enter the
//     one-time code → done), backed by `RunnerSignInModel`. Web parity: RunnerSignIn.tsx.
//   • AuthErrorCardView — the transcript's remedy card for a sign-in failure, which hosts the
//     above and offers to re-send the message the failure ate. Web parity: AuthErrorCard.
//
// The engine CLIs also live behind the Runners screen's Engines section, so a machine can be
// signed in before a session ever fails on it (see SkillsRunnersView).

/// The relay card: one engine, one runner, from idle to signed in.
struct RunnerSignInView: View {
    let runnerID: String
    let engine: LoginEngine
    /// Sign in this account the runner already has — `default` or the id of one it added — of an
    /// engine that keeps several. Nil: the runner's own login, exactly as before accounts.
    var account: String? = nil
    /// Sign in a NEW account, which the runner adds under this name. The button waits for one: a
    /// blank name would read as no account at all, which is the runner's own login.
    var accountName: String? = nil
    /// Start signing in as the card appears, not on its button: the press that raised it — Add Account,
    /// an account's Sign In or Renew — already asked for the sign-in. A card for an account the runner
    /// has follows a sign-in already under way for it instead (another device may have started it).
    /// Kimi's starts on the site it is asked for, so its card opens on that choice (`kimiSites`),
    /// and this card never starts one by appearing.
    var autoStart = false
    /// Offered the moment the sign-in lands: re-send whatever the failure ate. Nil where there is
    /// nothing to re-send (a proactive sign-in from the Runners screen).
    var onDone: (() async -> Void)?
    /// The page's way to put this card away. Given, the card offers the one control for it: Cancel
    /// while a sign-in is under way, which cancels that sign-in first, and Close otherwise — never the
    /// two side by side.
    var onClose: (() -> Void)? = nil
    /// Told once the sign-in this card watched has landed, so the page can fold the card away.
    var onSignedIn: (() -> Void)? = nil
    /// The button's words where the page around the card has said whose sign-in this is.
    var signInTitle: String? = nil
    /// Offered beside the button, where a key that can run here is the other way (board 03, rule 5).
    var onUseApiKey: (() -> Void)? = nil
    /// Instant of the sign-in failure this card repairs, so a `done` relay completed after it counts.
    var since: Date? = nil
    /// Hidden probe mode once `AuthErrorCardView` has transitioned to its signed-in state: keeps
    /// listening to an in-flight relay without drawing a second `"Signed in"` line inside the card.
    var hidden = false

    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL
    @State private var model: RunnerSignInModel?
    /// The Cursor CLI sign-in link last copied from this card, so its button says it was.
    @State private var copiedLink: URL?
    /// The one-time code's own Copy reads Copied for a moment after a press.
    @State private var copiedCode = false

    var body: some View {
        Group {
            if hidden {
                Color.clear.frame(width: 0, height: 0)
            } else if let model {
                content(model)
            } else {
                // Only until the first `task` runs — or forever on a signed-out app, which has no
                // instance to drive the relay against.
                ProgressView().controlSize(.small)
            }
        }
        .onChange(of: model?.status == .done) { _, done in
            if done { onSignedIn?() }
        }
        .task(id: runnerID) {
            guard let baseURL = app.baseURL else { return }
            let fresh = model == nil
            let m = model ?? RunnerSignInModel(runnerID: runnerID, engine: engine, account: account,
                                               adding: accountName != nil,
                                               inTeam: app.accounts.team != nil, since: since,
                                               baseURL: baseURL, tokenStore: app.tokenStore)
            model = m
            // Started by the card's first appearance only: a later one picks the relay back up. A card
            // adding an account owns only the sign-in it starts; one for an account the runner has
            // follows a sign-in already running for it rather than starting it over.
            if autoStart, fresh, engine != .kimi {
                if accountName == nil { await m.refresh() }
                if m.status?.inFlight != true { await m.begin(accountName: accountName) }
            } else {
                await m.refresh()
            }
        }
        // The card can go off-screen while a sign-in runs (the transcript scrolls, the sheet
        // closes). Stop the poll with it; the `task` above picks the relay back up on return.
        .onDisappear { model?.stop() }
    }

    @ViewBuilder
    private func content(_ model: RunnerSignInModel) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            switch model.status {
            case .done:
                signedIn
            case .pending:
                waiting(model, l10n.t(OrbitL10n.Projects.runnerSignInStarting),
                        hint: l10n.t(OrbitL10n.Projects.runnerSignInStartingHint))
            case .awaitingApproval:
                if engine == .cursor, model.url != nil {
                    cursorLink(model)
                } else {
                    deviceFlow(model)
                }
            case .awaitingCode:
                if model.verifying {
                    waiting(model, l10n.t(OrbitL10n.Projects.runnerSignInWithCode),
                            hint: l10n.t(OrbitL10n.Projects.runnerSignInWithCodeHint))
                } else {
                    PasteBackForm(model: model, onClose: onClose)
                }
            case .failed, nil:
                idle(model)
            }
            if let e = model.errorText {
                Text(e).font(.orbitLabel).foregroundStyle(.red)
            }
        }
    }

    // MARK: states

    private var signedIn: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                Text(l10n.t(OrbitL10n.Projects.runnerSignInReady)).font(.orbitLabel)
                if let onDone {
                    Button(l10n.t(OrbitL10n.Projects.runnerSignInRetryMessage)) { Task { await onDone() } }
                        .buttonStyle(.borderless).font(.orbitLabel)
                }
            }
            closeButton
        }
    }

    private func waiting(_ model: RunnerSignInModel, _ title: String, hint: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(title).font(.orbitLabel)
            }
            Text(hint).font(.orbitLabel).foregroundStyle(.secondary)
            cancelButton(model)
        }
    }

    /// Device flow (codex/kimi): the code goes to the browser, not back through here, so all this
    /// can do is show both halves and wait for the CLI to finish approving itself. The code comes
    /// first, and one press both copies it and opens the page it goes into (VS Code's "Copy &
    /// Continue to GitHub"): on a phone that page is a browser switch away, and retyping a one-time
    /// code from memory is exactly what people get wrong — over there, all that is left is a paste.
    @ViewBuilder
    private func deviceFlow(_ model: RunnerSignInModel) -> some View {
        // Kimi's page belongs to one of its two sites, named so the user knows which account it wants —
        // on a card adding one, the account being added.
        let site = model.site
        VStack(alignment: .leading, spacing: 8) {
            Text((model.adding ? site?.enterCodeAdding(l10n) : site?.enterCode(l10n)) ?? l10n.t(OrbitL10n.Settings.accountCopyEnterCode))
                .font(.orbitLabel).foregroundStyle(.secondary)
            if let code = model.userCode {
                // Its own Copy, for whoever signs in somewhere other than this device (the runner's
                // browser, another computer) and wants the code without opening a page here.
                HStack(spacing: 12) {
                    Text(code)
                        .font(.title3.monospaced().weight(.semibold))
                        .textSelection(.enabled)
                    Button {
                        PlatformPasteboard.copyString(code)
                        PlatformHaptics.success()
                        copiedCode = true
                        Task {
                            try? await Task.sleep(for: .seconds(2))
                            copiedCode = false
                        }
                    } label: {
                        Label(copiedCode ? l10n.t(OrbitL10n.Settings.accountCopyCopied) : l10n.t(OrbitL10n.Settings.runnerCopy), systemImage: copiedCode ? "checkmark" : "doc.on.doc")
                    }
                    .buttonStyle(.borderless)
                    .font(.orbitLabel)
                    .foregroundStyle(copiedCode ? Color.green : Color.accentColor)
                }
            }
            if let url = model.url {
                Button {
                    if let code = model.userCode {
                        PlatformPasteboard.copyString(code)
                        PlatformHaptics.success()
                    }
                    openURL(url)
                } label: {
                    if model.userCode != nil {
                        Label(site?.copyCodeAndOpen(l10n) ?? l10n.t(OrbitL10n.Settings.accountCopyCopyCodeAndOpen), systemImage: "doc.on.doc")
                    } else {
                        Label(site?.openPage(l10n) ?? l10n.t(OrbitL10n.Settings.accountCopyOpenPage), systemImage: "arrow.up.forward.square")
                    }
                }
                .buttonStyle(.borderedProminent)
            }
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(l10n.t(OrbitL10n.Projects.runnerSignInWaitingApproval)).font(.orbitLabel)
            }
            // The wrong site is the one mistake the user can't see until they are on its page: their
            // account isn't there. Starting over on the other one — under the same name, for an account
            // being added — is a single press.
            HStack(spacing: 16) {
                cancelButton(model)
                if let site {
                    Button(site.other.useInstead(l10n)) {
                        Task { await model.begin(accountName: accountName, site: KimiSite.named(site.other, on: model.runner)) }
                    }
                    .buttonStyle(.borderless)
                    .font(.orbitLabel)
                    .disabled(model.busy)
                }
            }
        }
    }

    /// Cursor CLI's `agent login` prints one link and waits on it (docs/cursor-runtime-contract.md §9):
    /// nothing comes back through here — the runner sees the sign-in finish — so the card offers the link,
    /// in this device's browser or another's, says how long it lasts, and waits (board iOS 3 ②③).
    @ViewBuilder
    private func cursorLink(_ model: RunnerSignInModel) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(cursorLinkPrompt(model))
                .font(.orbitLabel).foregroundStyle(.secondary)
            if let url = model.url {
                HStack(spacing: 8) {
                    Button { openURL(url) } label: { Text(l10n.t(OrbitL10n.Projects.runnerSignInOpenCursor)) }
                        .buttonStyle(.borderedProminent)
                        .buttonBorderShape(.capsule)
                    Button {
                        PlatformPasteboard.copyString(url.absoluteString)
                        PlatformHaptics.success()
                        copiedLink = url
                    } label: {
                        Text(l10n.t(copiedLink == url ? OrbitL10n.Projects.runnerSignInLinkCopiedButton : OrbitL10n.Projects.runnerSignInCopyLinkButton))
                    }
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.capsule)
                }
                .controlSize(.small)
            }
            // The link lasts about 23 minutes: count down to it a minute at a time.
            TimelineView(.periodic(from: .now, by: 30)) { context in
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(l10n.t(OrbitL10n.Projects.runnerSignInWaitingYou) + cursorExpiry(model.expiresAt, now: context.date))
                        .font(.orbitLabel)
                }
            }
            cancelButton(model)
        }
    }

    /// Whose account the link signs in: the one being added, this one again, or the runner's own.
    private func cursorLinkPrompt(_ model: RunnerSignInModel) -> AttributedString {
        let key = model.adding ? OrbitL10n.Projects.runnerSignInCursorAdding
            : account != nil ? OrbitL10n.Projects.runnerSignInCursorAgain : OrbitL10n.Projects.runnerSignInCursorThis
        return l10n.segments(key).reduce(AttributedString()) { line, segment in
            switch segment {
            case .text(let words): return line + AttributedString(words)
            case .tag:
                var site = AttributedString("cursor.com")
                site.inlinePresentationIntent = .stronglyEmphasized
                return line + site
            }
        }
    }

    /// ` · link expires in 26 min`, or that it has run out; nothing where the runner named no time.
    private func cursorExpiry(_ expiresAt: Date?, now: Date) -> String {
        guard let expiresAt else { return "" }
        let left = Int((expiresAt.timeIntervalSince(now) / 60).rounded(.up))
        return RunnerPageCopy.lineSeparator(l10n) + (left > 0
            ? l10n.t(OrbitL10n.Projects.runnerSignInLinkExpires, ["minutes": .text(String(left))])
            : l10n.t(OrbitL10n.Projects.runnerSignInLinkExpired))
    }

    /// Idle, or a failed attempt to try again. Signing in fixes this one machine with the account
    /// the user already pays for; there is no second route out on these clients (an API key is
    /// configured from the web's Infrastructure page), so this is the whole choice.
    @ViewBuilder
    private func idle(_ model: RunnerSignInModel) -> some View {
        if engine == .kimi {
            kimiSites(model)
            useApiKeyButton
        } else {
            signInButton(model)
        }
    }

    /// Why the last attempt failed, with the page the CLI asks the person to open before trying again,
    /// such as Google's account verification (web `failureNote`).
    @ViewBuilder
    private func failureNote(_ model: RunnerSignInModel) -> some View {
        if model.status == .failed, let m = model.relayMessage {
            Text(m).font(.orbitLabel).foregroundStyle(.orange)
            if let url = model.url {
                Button { openURL(url) } label: {
                    Label(l10n.t(OrbitL10n.Sessions.readerLinkOpen), systemImage: "arrow.up.forward.square")
                }
                .buttonStyle(.bordered)
            }
        }
    }

    @ViewBuilder private var useApiKeyButton: some View {
        if let onUseApiKey {
            Button(MachineSetupCopy.useApiKey(l10n), action: onUseApiKey)
                .buttonStyle(.bordered)
                .fontWeight(.semibold)
        }
    }

    /// Kimi's sign-in is itself a choice: kimi.com and kimi.ai keep separate accounts, and left to
    /// itself the CLI goes to the site its installer came from. So the press that starts it picks the
    /// site, and nothing is picked for the user (web RunnerSignIn). A card adding an account comes
    /// under its name, which the press signs in under: neither site can be pressed without one.
    @ViewBuilder
    private func kimiSites(_ model: RunnerSignInModel) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            failureNote(model)
            Text(KimiSite.question(l10n)).font(.orbitLabel)
            ForEach(KimiSite.allCases) { site in
                Button {
                    Task { await model.begin(accountName: accountName, site: KimiSite.named(site, on: model.runner)) }
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(site.domain).font(.headline)
                            Text(site.place(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 8)
                        if model.currentSite == site {
                            Text(KimiSite.currentMark(l10n))
                                .font(.orbitLabel.weight(.semibold))
                                .foregroundStyle(Color.accentColor)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 2)
                                .background(Color.accentColor.opacity(0.14), in: Capsule())
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.bordered)
                .disabled(model.busy || !model.runnerRead || !nameReady)
            }
            Text(KimiSite.separateAccounts(l10n))
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
            closeButton
        }
    }

    @ViewBuilder
    private func signInButton(_ model: RunnerSignInModel) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if engine == .antigravity { GoogleSignInTermsView() }
            failureNote(model)
            HStack(spacing: 8) {
                Button {
                    Task { await model.begin(accountName: accountName) }
                } label: {
                    Text(model.busy
                         ? l10n.t(OrbitL10n.Settings.codexSignInStarting)
                         : model.status == .failed
                           // Cursor's link is what ran out or failed: a new run of `agent login` hands a new one.
                           ? (engine == .cursor ? l10n.t(OrbitL10n.Projects.runnerSignInNewLinkButton)
                              : l10n.t(OrbitL10n.Projects.runnerSignInTryAgain, ["engine": .text(engine.displayName)]))
                           : signInTitle ?? (engine == .antigravity ? l10n.t(OrbitL10n.Settings.accountCopySignInWithGoogle)
                              : l10n.t(OrbitL10n.Projects.runnerBrowserSignInTo, ["site": .text(engine.displayName)])))
                }
                .buttonStyle(.borderedProminent)
                .fontWeight(signInTitle == nil ? nil : .semibold)
                .disabled(model.busy || !nameReady)
                useApiKeyButton
            }
            closeButton
        }
    }

    /// A card adding an account has a name to start with; any other card is ready as it is.
    private var nameReady: Bool {
        guard let accountName else { return true }
        return !accountName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    // MARK: pieces

    /// Cancel: the sign-in under way is cancelled on the runner, and a card the page can put away goes
    /// with it — unless cancelling failed, which leaves the card up to say so. (The page's own button
    /// is gone: the device flow's one press copies the code and opens the page itself.)
    private func cancelButton(_ model: RunnerSignInModel) -> some View {
        Button(l10n.t(OrbitL10n.Common.cancel)) {
            Task {
                await model.cancel()
                if model.errorText == nil { onClose?() }
            }
        }
        .buttonStyle(.borderless)
        .font(.orbitLabel)
        .disabled(model.busy)
    }

    /// Close, where nothing is under way to cancel: before a sign-in starts, after one failed, and once
    /// one has landed and the page has yet to fold the card.
    @ViewBuilder private var closeButton: some View {
        if let onClose {
            Button(l10n.t(OrbitL10n.Common.close), action: onClose)
                .buttonStyle(.borderless)
                .font(.orbitLabel)
        }
    }
}

/// Paste-back flow (claude): the sign-in page hands the user a code that has to come back through
/// here. Its own view so the code field can bind straight into the model.
///
/// The prominent press follows the next step: Open the sign-in page until the page has been opened
/// from here and the app brought back, then Paste. Paste is the system's paste control, which hands
/// over what was copied on that page without asking to read the pasteboard, and the code goes
/// straight to the runner; a code typed by hand is sent with Submit, or Return.
private struct PasteBackForm: View {
    @Bindable var model: RunnerSignInModel
    var onClose: (() -> Void)?
    @Environment(\.openURL) private var openURL
    @Environment(\.l10n) private var l10n
    @Environment(\.scenePhase) private var scenePhase
    @State private var opened = false
    @State private var returned = false

    private var typed: Bool { !model.code.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            // A rejected code lands back here with the SAME url still valid — the CLI keeps waiting
            // on that challenge — so the message is what tells the user anything changed.
            if let m = model.relayMessage {
                Text(m).font(.orbitLabel).foregroundStyle(.orange)
            }
            if let url = model.url {
                if returned {
                    Button { openURL(url) } label: {
                        Label(l10n.t(OrbitL10n.Settings.accountCopyOpenPage), systemImage: "arrow.up.forward.square")
                    }
                    .buttonStyle(.borderless)
                    .font(.orbitLabel)
                } else {
                    Button {
                        opened = true
                        openURL(url)
                    } label: {
                        Label(l10n.t(OrbitL10n.Settings.accountCopyOpenPage), systemImage: "arrow.up.forward.square")
                    }
                    .buttonStyle(.borderedProminent)
                }
            }
            Text(l10n.t(OrbitL10n.Settings.accountCopyApproveThenPaste))
                .font(.orbitLabel).foregroundStyle(.secondary)
            HStack(spacing: 6) {
                TextField(l10n.t(OrbitL10n.Settings.accountCopyPasteTheCode), text: $model.code)
                    .textFieldStyle(.roundedBorder)
                    .font(.orbitControl)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                    .onSubmit { Task { await model.submitCode() } }
                if typed {
                    Button(l10n.t(OrbitL10n.Settings.accountCopySubmit)) { Task { await model.submitCode() } }
                        .buttonStyle(.bordered)
                        .disabled(model.busy)
                } else {
                    PasteButton(payloadType: String.self) { pasted in
                        guard let code = pasted.first?.trimmingCharacters(in: .whitespacesAndNewlines),
                              !code.isEmpty else { return }
                        Task { @MainActor in
                            model.code = code
                            await model.submitCode()
                        }
                    }
                    .labelStyle(.titleAndIcon)
                    .buttonBorderShape(.capsule)
                    .tint(returned ? Color.accentColor : Color.secondary)
                    .disabled(model.busy)
                }
            }
            Button(l10n.t(OrbitL10n.Common.cancel)) {
                Task {
                    await model.cancel()
                    if model.errorText == nil { onClose?() }
                }
            }
            .buttonStyle(.borderless)
            .font(.orbitLabel)
            .disabled(model.busy)
        }
        // Back from the page this opened: the code is on the pasteboard now, so Paste is the press.
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, opened { returned = true }
        }
    }
}

/// A sign-in failure in the transcript, rendered as a remedy rather than an error line.
///
/// The runtime reports it as ordinary assistant text ("Failed to authenticate: OAuth session
/// expired…"), which reads like the agent's own reply and tells the user nothing about what to do —
/// so this card names the machine, signs it back in from here, and offers to re-send once it is.
///
/// The remedy depends on where the credentials live (see `EngineAuth.remedy`): a built-in engine
/// signs in on the runner itself, OpenCode's provider-specific login can only be run on that
/// machine, Antigravity connects Gemini in Machines & models, and any other slug is a configured
/// API key — which these clients can't edit, so the card says where it lives instead of offering a
/// button that goes nowhere.
struct AuthErrorCardView: View {
    let console: ConsoleModel
    let message: String
    /// Event timestamp of this sign-in failure, when recorded on the transcript event.
    var ts: String? = nil
    /// The conversation moved past this failure (`TranscriptSettlement`): one muted row, the
    /// runtime's words a tap away, and no actions — signing in or re-sending from here would act on
    /// a failure that is over, and its Retry would re-send a later message than the one it ate.
    var settled: TranscriptSettlement.Auth? = nil
    @State private var expanded = false
    @State private var signedInHere = false
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    private var remedy: EngineAuth.Remedy { EngineAuth.remedy(forProvider: console.provider, googleLogin: console.runnerAntigravity?.googleLogin) }
    private var continues: Bool { console.retryMessageText.isEmpty && console.retryContinues }
    private var retryText: String { continues ? "" : console.retryMessageText }
    private var isLocalLogin: Bool {
        switch remedy {
        case .signIn, .runCommand: return true
        case .connectGemini, .piOwnConfig, .apiKey: return false
        }
    }
    private var failedWasLocalLogin: Bool {
        switch EngineAuth.remedy(forProvider: console.outageProvider, googleLogin: console.runnerAntigravity?.googleLogin) {
        case .signIn, .runCommand: return true
        case .connectGemini, .piOwnConfig, .apiKey: return false
        }
    }
    private var signedIn: Bool {
        (isLocalLogin || failedWasLocalLogin)
            && console.isSignInFailureResolved(at: ts, message: message, signedInHere: signedInHere)
    }

    var body: some View {
        if let settled {
            settledRow(settled)
        } else if console.provider == "antigravity" || (console.executesAntigravity && EngineAuth.antigravityRepair(message) == .needsKey) {
            AntigravityRepairCardView(console: console, repair: .needsKey)
        } else {
            ordinaryCard
                .task {
                    await console.refreshAuthErrorContext()
                    await console.refreshRetryText()
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active {
                        Task {
                            await console.refreshAuthErrorContext()
                            await console.refreshRetryText()
                        }
                    }
                }
        }
    }

    private var ordinaryCard: some View {
        let ready = signedIn
        return VStack(alignment: .leading, spacing: 8) {
            if ready {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                    Text(signedInTitle).font(.orbitProse.bold())
                }
                Text(EngineAuth.signedInBody(continues: continues, l10n: l10n))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                if case .signIn(let engine) = remedy, let runnerID = console.runnerID {
                    RunnerSignInView(runnerID: runnerID, engine: engine,
                                     account: console.authRepairAccount,
                                     onSignedIn: { signedInHere = true },
                                     since: console.authFailureDate(at: ts),
                                     hidden: true)
                }
            } else {
                Label(title, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange).font(.orbitProse.bold())
                Text(message).font(.orbitLabel).foregroundStyle(.secondary).textSelection(.enabled)
                remedyView
            }
            retryView(ready: ready)
        }
        .padding(10)
        .background(ready ? Color.secondary.opacity(0.08) : Color.orange.opacity(0.08),
                    in: RoundedRectangle(cornerRadius: 10))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .strokeBorder(ready ? Color.secondary.opacity(0.2) : Color.clear)
        )
    }

    private var signedInTitle: String {
        if LoginEngine(rawValue: console.provider) != nil || isLocalLogin {
            return EngineAuth.signedInTitle(engine: console.provider,
                                            accountLabel: console.authReadyAccountLabel,
                                            runnerName: console.runnerName, l10n: l10n)
        }
        // Switched from a signed-out local engine onto an API key / pool provider.
        return l10n.t(OrbitL10n.Sessions.transcriptReadyOn, ["provider": .text(console.currentProviderDisplayName)])
    }

    private func settledRow(_ settled: TranscriptSettlement.Auth) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { expanded.toggle() } label: {
                HStack(spacing: 8) {
                    if settled == .resolved {
                        Image(systemName: "checkmark").foregroundStyle(.green)
                        Text(l10n.t(OrbitL10n.Sessions.transcriptAuthResolved, ["title": .text(title)]))
                    } else {
                        Image(systemName: "exclamationmark.triangle")
                        Text(title)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.caption2)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if expanded {
                Text(message).font(.orbitLabel).foregroundStyle(.tertiary).textSelection(.enabled)
            }
        }
        .font(.orbitLabel).foregroundStyle(.secondary)
        .padding(.horizontal, 10).padding(.vertical, 6)
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.25)))
    }

    private var title: String {
        switch remedy {
        case .signIn:
            guard let name = console.runnerName, !name.isEmpty else { return l10n.t(OrbitL10n.Sessions.transcriptSignInExpired) }
            return l10n.t(OrbitL10n.Sessions.transcriptSignInExpiredOn, ["machine": .text(name)])
        case .runCommand:
            return l10n.t(OrbitL10n.Sessions.transcriptSignInExpired)
        case .connectGemini:
            return EngineAuth.antigravityTitle(.needsKey, runnerName: console.runnerName, l10n: l10n)
        case .piOwnConfig:
            return EngineAuth.piNoKeyTitle(runnerName: console.runnerName, l10n: l10n)
        case .apiKey:
            return l10n.t(OrbitL10n.Sessions.transcriptProviderAuthFailed)
        }
    }

    @ViewBuilder
    private var remedyView: some View {
        switch remedy {
        case .signIn(let engine):
            if let runnerID = console.runnerID {
                RunnerSignInView(runnerID: runnerID, engine: engine,
                                 account: console.authRepairAccount,
                                 onDone: retry,
                                 onSignedIn: { signedInHere = true },
                                 since: console.authFailureDate(at: ts))
            } else {
                // No runner on the session record (an older payload, or a session that never got
                // assigned): there is no machine to point the relay at, so say so rather than
                // offering a button with nowhere to send it.
                Text(l10n.t(OrbitL10n.Sessions.transcriptSignInOnRunner, ["engine": .text(engine.displayName)]))
                    .font(.orbitLabel).foregroundStyle(.secondary)
            }
        case .runCommand(let command):
            monoText(l10n.segments(OrbitL10n.Projects.runnerAuthRunCommand, ["command": .text(command)]))
                .font(.orbitLabel).foregroundStyle(.secondary)
        case .connectGemini:
            EmptyView()
        case .piOwnConfig:
            Text(EngineAuth.piNoKeyBody(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
            if let url = console.webFixURL(engine: SessionProviderChoices.piConnectFix) {
                Button(l10n.t(OrbitL10n.Sessions.transcriptUseApiKey)) { openURL(url) }.buttonStyle(.bordered)
            }
        case .apiKey(let slug):
            monoText(l10n.segments(OrbitL10n.Projects.runnerAuthKeyRejected, ["slug": .text(slug)]))
                .font(.orbitLabel).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private func retryView(ready: Bool) -> some View {
        if !retryText.isEmpty || continues {
            if !retryText.isEmpty {
                // "my last message" is a promise the reader can't check — by this point it has usually
                // scrolled away, and on a pre-inbox auth refusal it was never in the transcript at all.
                // Quote it, clamped, so the button is a decision rather than a leap of faith.
                Text(retryText)
                    .font(.orbitLabel).foregroundStyle(.secondary).lineLimit(2)
                    .padding(.horizontal, 8).padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            }
            HStack(spacing: 8) {
                let label = l10n.t(continues ? OrbitL10n.Sessions.transcriptContinue : OrbitL10n.Sessions.transcriptRetryResend)
                if ready {
                    Button(label) { Task { await retry() } }
                        .buttonStyle(.borderedProminent)
                        // A press already in flight is not offered a second one (criterion 19).
                        .disabled(console.sending || console.retryInFlight)
                } else {
                    Button(label) { Task { await retry() } }
                        .buttonStyle(.bordered)
                        // A press already in flight is not offered a second one (criterion 19).
                        .disabled(console.sending || console.retryInFlight)
                }
                if continues {
                    Text(l10n.t(OrbitL10n.Sessions.transcriptSendsMessage, ["message": .text(AutoRetryLogic.continueMessage)]))
                        .font(.orbitMeta).foregroundStyle(.secondary)
                }
            }
        }
    }

    private func retry() async {
        await console.retryLastMessage()
    }

    /// A catalog sentence whose tagged part is code, drawn in the mono face.
    private func monoText(_ segments: [OrbitL10n.Segment]) -> Text {
        segments.reduce(Text(verbatim: "")) { line, segment in
            switch segment {
            case .text(let words): return line + Text(verbatim: words)
            case .tag(_, let inner):
                let code = inner.map { if case .text(let v) = $0 { return v } else { return "" } }.joined()
                return line + Text(verbatim: code).font(.orbitMono)
            }
        }
    }
}


/// Antigravity's key, CLI install, and runner-version repairs, shared by transcript and queue state.
struct AntigravityRepairCardView: View {
    let console: ConsoleModel
    let repair: EngineAuth.AntigravityRepair
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(EngineAuth.antigravityTitle(repair, runnerName: console.runnerName, l10n: l10n),
                  systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange).font(.orbitProse.bold())
            Text(EngineAuth.antigravityBody(repair, runnerName: console.runnerName,
                                           runnerVersion: console.runnerVersion, l10n: l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
            if repair == .needsKey, console.provider == "antigravity" {
                if console.runnerAntigravity?.googleLogin == .available, let runnerID = console.runnerID {
                    RunnerSignInView(runnerID: runnerID, engine: .antigravity,
                                     onDone: { await console.retryLastMessage() })
                } else if let hint = EngineAuth.antigravityLoginHint(console.runnerAntigravity?.googleLogin, l10n: l10n) {
                    Text(hint).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
            HStack {
                if repair == .needsKey {
                    Button(l10n.t(OrbitL10n.Sessions.transcriptConnectGemini)) { Task { openURL(await console.connectGeminiURL()) } }
                        .buttonStyle(.borderedProminent)
                    Button(l10n.t(OrbitL10n.Sessions.transcriptSwitchToGemini)) {
                        if let choice = console.geminiSwitchChoice {
                            Task { await console.selectProvider(choice.slug) }
                        }
                    }
                    .buttonStyle(.bordered)
                    .disabled(console.geminiSwitchChoice == nil)
                } else {
                    if repair == .notInstalled {
                        Button(l10n.t(OrbitL10n.Sessions.transcriptInstall)) { Task { await console.installAntigravity() } }
                            .buttonStyle(.borderedProminent)
                            .disabled(!console.canInstallAntigravity)
                    }
                    // This runner's Antigravity page, in the app: where it is installed and signed in.
                    Button(l10n.t(OrbitL10n.Sessions.transcriptOpenInMachines)) {
                        if let runnerID = console.runnerID { app.openRunnerEngine(runnerID, engine: "antigravity") }
                    }
                    .buttonStyle(.bordered)
                    .disabled(console.runnerID == nil)
                }
            }
            .font(.orbitLabel)
        }
        .padding(10)
        .composerBandWash(.orange, opacity: 0.08)
        .task { await console.refreshAntigravityRepairContext() }
        .task(id: repair) { if repair == .needsKey { await console.refreshRetryText() } }
        .task(id: console.sessionStatus) { if console.sessionStatus == .failed { await console.refreshRetryText() } }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await console.refreshAntigravityRepairContext() } }
        }
        // Follow this runner's one install relay only while the repair card remains visible.
        .task(id: console.runnerInstall?.inFlight == true) {
            while console.runnerInstall?.inFlight == true {
                do { try await Task.sleep(nanoseconds: 2_000_000_000) }
                catch { return }
                guard !Task.isCancelled else { return }
                await console.refreshAntigravityRunner()
            }
        }
    }
}

/// A DeepSeek Harness session that could not run, as the remedy rather than the runner's sentence
/// (web's `DshRepairCard`). Its credential is a configured key, never a sign-in on the runner, so a
/// key problem is fixed on that key's page, from Machines & models; everything else is about the machine.
struct DshRepairCardView: View {
    let console: ConsoleModel
    let repair: DshRuntime.Repair
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL

    private var title: String {
        let machine = console.runnerName.flatMap { $0.isEmpty ? nil : "“\($0)”" }
        switch repair {
        case .notInstalled:
            return machine.map { l10n.t(OrbitL10n.Sessions.transcriptDshNotInstalledTitle, ["machine": .text($0)]) } ?? repair.title(l10n)
        case .unsupportedPlatform:
            return machine.map { l10n.t(OrbitL10n.Sessions.transcriptDshCantRunTitle, ["machine": .text($0)]) } ?? repair.title(l10n)
        default:
            return repair.title(l10n)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(title, systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange).font(.orbitProse.bold())
            // A rejected key is named — `the DeepSeek key “DeepSeek 2”` — since one DeepSeek key runs on
            // Claude Code, OpenCode and DeepSeek Harness alike, and there can be several (board 8).
            Text(repair.detail(keyName: console.sessionKeyName, l10n: l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
            HStack {
                if repair.isKeyProblem {
                    Button(l10n.t(OrbitL10n.Sessions.transcriptUpdateApiKey)) { Task { openURL(await console.dshKeyURL()) } }
                        .buttonStyle(.borderedProminent)
                    if !console.retryMessageText.isEmpty {
                        Button(l10n.t(OrbitL10n.Sessions.transcriptRetryResend)) { Task { await console.retryLastMessage() } }
                            .buttonStyle(.bordered)
                            .disabled(console.sending || console.retryInFlight)
                    }
                } else if repair == .notInstalled {
                    Button(l10n.t(OrbitL10n.Sessions.transcriptInstall)) { Task { await console.installDsh() } }
                        .buttonStyle(.borderedProminent)
                        .disabled(!console.canInstallDsh)
                }
            }
            .font(.orbitLabel)
        }
        .padding(10)
        .composerBandWash(.orange, opacity: 0.08)
        .accessibilityIdentifier("dsh-repair-\(repair.rawValue)")
        .task { if repair.isKeyProblem { await console.refreshRetryText() } }
        .task(id: console.sessionStatus) { if console.sessionStatus == .failed { await console.refreshRetryText() } }
    }
}
