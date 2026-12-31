import SwiftUI
import OrbitKit

// Main checkout Git on macOS and iOS (docs/main-checkout-git-contract.md, boards
// docs/mocks/main-checkout-git/01–04, the web's review drawer drawn as a sheet). Every word and rule
// is OrbitKit's `MainCheckoutCopy` / `MainCheckoutBar` / `MainCheckoutCard` / `WorktreeIsolationDialog`;
// these views lay them out. The bar itself is in WorktreeBar.swift.

/// What a console knows about its workspace's main checkout: which workspace, whether this session has
/// a worktree of its own, and whether the runner can act.
@MainActor
struct MainCheckoutContext {
    let workspaceID: String?
    let workspace: Agent?
    /// The session works in a worktree of its own (not Shared).
    let isolated: Bool
    /// The session's own worktree branch.
    let sessionBranch: String?
    let actionsSupported: Bool
    /// The session is working on a turn: a Move into it would be refused (TARGET_BUSY).
    let turnActive: Bool

    init(app: AppModel, console: ConsoleModel) {
        let detail = console.worktree.detail
        let session = app.session(id: console.sessionID)
        let id = detail?.workspace?.id ?? session.flatMap { $0.agent?.id ?? $0.agentId } ?? console.agentID
        workspaceID = id
        workspace = id.flatMap { app.agents?.agent($0) }
        isolated = detail?.isolationStatus == "worktree"
        sessionBranch = detail?.branch
        actionsSupported = workspace?.mainCheckoutActions == true
        turnActive = WorktreeBarLogic.turnActive(status: session?.effectiveRunStatus ?? console.sessionStatus,
                                                 runningSubagents: session?.runningSubagentCount,
                                                 sending: console.sending || console.awaitingReply)
    }
}

/// A git status letter in its board colour: M amber, A green, D red.
struct MainCheckoutStatusLetter: View {
    let status: String
    var body: some View {
        Text(status)
            .font(.orbitMono.weight(.semibold))
            .foregroundStyle(status == "A" ? Color.green : status == "D" ? Color.red : Color.orange)
            .frame(width: 12, alignment: .leading)
    }
}

/// One changed file: letter, path, and its +/− (or "binary").
struct MainCheckoutFileLine: View {
    @Environment(\.l10n) private var l10n
    let file: MainCheckoutFile
    var body: some View {
        HStack(spacing: 8) {
            MainCheckoutStatusLetter(status: file.status)
            Text(file.path).font(.orbitMono).lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 8)
            if file.binary == true {
                Text(MainCheckoutCopy.Words(l10n).binary).font(.orbitMeta).foregroundStyle(.secondary)
            } else {
                if let add = file.additions, add > 0 { Text("+\(add)").font(.orbitMono).foregroundStyle(.green) }
                if let del = file.deletions, del > 0 { Text("−\(del)").font(.orbitMono).foregroundStyle(.red) }
            }
        }
    }
}

// MARK: - board 01: the card

/// "3 files changed in the main checkout during this turn": the files, then the one decision — Move to
/// this worktree, Review and commit, or the ⋯ (save to a rescue branch, ask the agent, leave as is).
/// Without the runner's capability, or once the checkout is clean again, only the words remain.
struct MainCheckoutCardView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    let item: MainCheckoutNoticeItem
    let notice: MainCheckoutChangedNotice

    var body: some View {
        let ctx = MainCheckoutContext(app: app, console: console)
        let card = MainCheckoutCard(notice, l10n: l10n)
        let actions = MainCheckoutCard.showsActions(actionsSupported: ctx.actionsSupported,
                                                    dismissed: console.mainCheckout.dismissedCards.contains(item.id))
        // Moved, saved or gone: the card stays as history, its buttons held and one muted line saying why.
        let handled = MainCheckoutCard.handled(notice, item: item, in: console.state.items,
                                               health: ctx.workspace?.repoHealth)
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "exclamationmark.circle")
                    .font(.orbitGlyph).foregroundStyle(.orange)
                VStack(alignment: .leading, spacing: 3) {
                    Text(card.title).font(.orbitControl.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    subtitle.font(.orbitLabel).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(12)
            Divider()
            VStack(alignment: .leading, spacing: 5) {
                ForEach(card.visibleFiles) { file in
                    Button { openReview(ctx) } label: { MainCheckoutFileLine(file: file).contentShape(Rectangle()) }
                        .buttonStyle(.plain)
                        .disabled(handled != nil)
                }
                if let more = card.moreFiles { Text(more).font(.orbitLabel).foregroundStyle(.secondary) }
                if let note = card.truncatedNote { Text(note).font(.orbitLabel).foregroundStyle(.secondary) }
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            .background(Color.primary.opacity(0.03))
            if actions {
                Divider()
                buttons(ctx, handled: handled)
            } else if let handled {
                Divider()
                handledLine(handled).padding(12)
            }
        }
        .background(RoundedRectangle(cornerRadius: 10).fill(Color.primary.opacity(0.02)))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.25)))
        .accessibilityIdentifier("main-checkout-card")
    }

    /// "/root/orbit on main, outside …" with the path and branch set in monospace.
    private var subtitle: Text {
        Self.monoText(MainCheckoutCopy.cardSubtitleSegments(root: notice.root, branch: notice.branch, l10n: l10n))
    }

    /// A message's segments as one Text, every tagged part (a path, a branch) in monospace.
    static func monoText(_ segments: [OrbitL10n.Segment]) -> Text {
        segments.reduce(Text("")) { text, segment in
            switch segment {
            case .text(let value): return text + Text(value)
            case .tag(_, let children): return text + monoText(children).font(.orbitMono)
            }
        }
    }

    private func handledLine(_ handled: MainCheckoutCardHandled) -> some View {
        Text(handled.line(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("main-checkout-card-handled")
    }

    @ViewBuilder
    private func buttons(_ ctx: MainCheckoutContext, handled: MainCheckoutCardHandled?) -> some View {
        let model = console.mainCheckout
        VStack(alignment: .leading, spacing: 6) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { primary(ctx); review(ctx); more(ctx) }
                VStack(alignment: .leading, spacing: 8) {
                    primary(ctx)
                    HStack(spacing: 8) { review(ctx); more(ctx) }
                }
            }
            .disabled(handled != nil)
            if let handled {
                handledLine(handled)
            } else if ctx.isolated, let branch = ctx.sessionBranch {
                Self.monoText(MainCheckoutCopy.moveHintSegments(sessionBranch: branch, l10n: l10n))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(12)
        .disabled(model.sending)
    }

    @ViewBuilder
    private func primary(_ ctx: MainCheckoutContext) -> some View {
        if ctx.isolated, let workspaceID = ctx.workspaceID {
            Button(MainCheckoutCopy.Words(l10n).moveToThisWorktree) {
                let paths = notice.files.map(\.path)
                Task {
                    if await console.mainCheckout.act(workspaceID: workspaceID, { requestId, from in
                        .move(root: notice.root, fingerprint: notice.fingerprint, files: paths,
                              targetSessionId: console.sessionID, requestId: requestId, from: from)
                    }) { app.refreshMainCheckoutSoon() }
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(ctx.turnActive)
            .help(ctx.turnActive ? MainCheckoutCopy.Words(l10n).targetBusy : "")
        }
    }

    private func review(_ ctx: MainCheckoutContext) -> some View {
        Button(MainCheckoutCopy.reviewAndCommit(branch: notice.branch ?? "HEAD", l10n: l10n)) { openReview(ctx) }
            .buttonStyle(.bordered)
    }

    private func more(_ ctx: MainCheckoutContext) -> some View {
        OrbitMenu(align: .trailing, minWidth: 280, maxWidth: 400, wrapLabels: true) {
            OrbitMenuAction(MainCheckoutCopy.Words(l10n).saveAndClean, subtitle: MainCheckoutCopy.Words(l10n).saveAndCleanHint) {
                guard let workspaceID = ctx.workspaceID else { return }
                Task {
                    if await console.mainCheckout.act(workspaceID: workspaceID, { requestId, from in
                        .rescue(root: notice.root, fingerprint: notice.fingerprint, requestId: requestId, from: from)
                    }) { app.refreshMainCheckoutSoon() }
                }
            }
            OrbitMenuAction(MainCheckoutCopy.Words(l10n).askAgent, subtitle: MainCheckoutCopy.Words(l10n).askAgentHint) {
                console.startMainCheckoutAsk(
                    banner: MainCheckoutCopy.askAboutChangesBanner(root: notice.root, fileCount: notice.fileCount,
                                                                   truncated: notice.truncated, l10n: l10n),
                    prompt: MainCheckoutCopy.askAboutChangesPrompt(root: notice.root, paths: notice.files.map(\.path)))
            }
            OrbitMenuAction(MainCheckoutCopy.Words(l10n).leaveAsIs) {
                console.mainCheckout.dismissedCards.insert(item.id)
            }
        } label: { isOpen in
            #if os(macOS)
            MacMenuIconTrigger(systemImage: "ellipsis", isOpen: isOpen, size: 28, cornerRadius: 8)
            #else
            Image(systemName: "ellipsis").font(.orbitGlyph).frame(minWidth: 28, minHeight: 24)
            #endif
        }
        .fixedSize()
        .accessibilityLabel(MainCheckoutCopy.Words(l10n).more)
    }

    private func openReview(_ ctx: MainCheckoutContext) {
        guard let workspaceID = ctx.workspaceID else { return }
        console.mainCheckout.openReview(workspaceID: workspaceID)
    }
}

// MARK: - board 03: result lines

/// One action's outcome, as the shared builder words it: ✓ or ! , the bold lead, the rest, and the
/// line's link inline (View changes, Push to origin/main, Review again, Cancel, …).
struct MainCheckoutResultRow: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    let result: MainCheckoutActionResult
    /// GIT_IDENTITY_MISSING: the refused action, sent again once the identity is saved.
    var retry: MainCheckoutRetry? = nil
    /// This line's own place in the transcript, to tell whether a later set_identity answered it.
    var item: MainCheckoutNoticeItem? = nil
    @State private var showingDiff = false
    #if os(macOS)
    @Environment(\.openWindow) private var openWindow
    #else
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    /// The form shows until a set_identity written after this line saved an identity.
    private func asksIdentity(_ ctx: MainCheckoutContext) -> Bool {
        guard result.code == "GIT_IDENTITY_MISSING", retry != nil, ctx.actionsSupported, ctx.workspaceID != nil else { return false }
        let later = console.state.items.compactMap { other -> MainCheckoutActionResult? in
            guard case .mainCheckout(let m) = other, m.seq > (item?.seq ?? -1) else { return nil }
            return m.result
        }
        return !MainCheckoutCopy.identityAnswered(result, laterResults: later)
    }

    var body: some View {
        let ctx = MainCheckoutContext(app: app, console: console)
        let target = result.targetSessionId.flatMap { app.session(id: $0) }
        let line = MainCheckoutCopy.resultLine(result, view: .init(sessionId: console.sessionID,
                                                                   targetTitle: target?.title,
                                                                   isolated: ctx.isolated, timeZone: .current),
                                              l10n: l10n)
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: line.tone == .ok ? "checkmark" : "exclamationmark")
                    .font(.orbitLabel.weight(.bold))
                    .foregroundStyle(line.tone == .ok ? Color.green : Color.orange)
                    .frame(width: 12)
                Text(attributed(line))
                    .font(.orbitLabel)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .environment(\.openURL, OpenURLAction { url in
                        perform(url.host ?? "", ctx: ctx)
                        return .handled
                    })
            }
            .accessibilityIdentifier("main-checkout-result")
            if asksIdentity(ctx), let retry, let workspaceID = ctx.workspaceID {
                MainCheckoutIdentityForm(model: console.mainCheckout, result: result, retry: retry,
                                         workspaceID: workspaceID)
                    .padding(.leading, 20)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        #if os(iOS)
        // A wide iPad shows the diff in columns, full screen; the phone and a narrow window, as a sheet.
        .sheet(isPresented: showingDiff(fullScreen: false)) { DiffSheet(console: console, startOnAllChanges: true) }
        .fullScreenCover(isPresented: showingDiff(fullScreen: true)) {
            DiffSheet(console: console, startOnAllChanges: true)
        }
        #endif
    }

    #if os(iOS)
    private func showingDiff(fullScreen: Bool) -> Binding<Bool> {
        Binding(get: { showingDiff && WorktreeChangesColumns.fillsScreen(horizontalSizeClass) == fullScreen },
                set: { showingDiff = $0 })
    }
    #endif

    private func attributed(_ line: MainCheckoutCopy.ResultLine) -> AttributedString {
        var lead = AttributedString(line.lead)
        lead.inlinePresentationIntent = .stronglyEmphasized
        var out = lead + AttributedString(line.rest)
        if let link = line.link, let url = URL(string: "orbit-main-checkout://\(link.action.rawValue)") {
            var label = AttributedString(link.label)
            label.link = url
            out += AttributedString("  ") + label
        }
        return out
    }

    private func perform(_ action: String, ctx: MainCheckoutContext) {
        guard let action = MainCheckoutCopy.LinkAction(rawValue: action) else { return }
        let model = console.mainCheckout
        let workspaceID = ctx.workspaceID ?? model.sentWorkspace[result.requestId]
        let paths = result.paths ?? []
        switch action {
        case .viewChanges:
            #if os(macOS)
            ReviewWindows.shared.openWorktree(openWindow, sessionID: console.sessionID, commitSha: nil, allChanges: true)
            #else
            showingDiff = true
            #endif
        case .push:
            guard let workspaceID else { return }
            Task { await model.push(workspaceID: workspaceID); app.refreshMainCheckoutSoon() }
        case .openInNewSession:
            guard let workspaceID, let branch = result.rescueBranch else { return }
            app.openNewSession(inWorkspace: workspaceID, text: MainCheckoutCopy.rescuePrompt(rescueBranch: branch))
        case .reviewAgain:
            guard let workspaceID else { return }
            model.openReview(workspaceID: workspaceID)
        case .askAgentCombine:
            console.startMainCheckoutAsk(banner: MainCheckoutCopy.combineBanner(paths: paths, l10n: l10n),
                                         prompt: MainCheckoutCopy.combinePrompt(root: result.root, paths: paths))
        case .askAgentRebasePush:
            let branch = result.branch ?? "HEAD"
            let upstream = result.upstream ?? "origin/\(branch)"
            console.startMainCheckoutAsk(
                banner: MainCheckoutCopy.rebasePushBanner(branch: branch, upstream: upstream, l10n: l10n),
                prompt: MainCheckoutCopy.rebasePushPrompt(root: result.root, branch: branch, upstream: upstream))
        case .cleanUpCheckout:
            guard let workspaceID else { return }
            Task { await model.cleanUp(workspaceID: workspaceID); app.refreshMainCheckoutSoon() }
        case .cancel:
            guard let workspaceID else { return }
            Task { await model.cancel(workspaceID: workspaceID, requestId: result.requestId) }
        }
    }
}

/// Under a GIT_IDENTITY_MISSING line: git's name and email for that repository, empty unless git already has one
/// of them (never guessed from the Orbit account). Saving sends set_identity, then the refused action again.
struct MainCheckoutIdentityForm: View {
    @Environment(\.l10n) private var l10n
    let model: MainCheckoutModel
    let result: MainCheckoutActionResult
    let retry: MainCheckoutRetry
    let workspaceID: String
    @State private var name: String
    @State private var email: String
    @State private var tried = false
    @State private var saving = false
    @State private var refusal: String?

    init(model: MainCheckoutModel, result: MainCheckoutActionResult, retry: MainCheckoutRetry, workspaceID: String) {
        self.model = model
        self.result = result
        self.retry = retry
        self.workspaceID = workspaceID
        _name = State(initialValue: result.identityName ?? "")
        _email = State(initialValue: result.identityEmail ?? "")
    }

    private var nameError: String? { tried ? MainCheckoutCopy.identityFieldError(.name, name, l10n: l10n) : nil }
    private var emailError: String? { tried ? MainCheckoutCopy.identityFieldError(.email, email, l10n: l10n) : nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            field(MainCheckoutCopy.Words(l10n).identityName, text: $name, error: nameError, id: "main-checkout-identity-name")
            field(MainCheckoutCopy.Words(l10n).identityEmail, text: $email, error: emailError, id: "main-checkout-identity-email")
            Text(MainCheckoutCopy.identityNote(root: result.root, l10n: l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("main-checkout-identity-note")
            if let refusal {
                Text(refusal).font(.orbitLabel).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }
            Button { Task { await submit() } } label: {
                Text(saving ? MainCheckoutCopy.Words(l10n).identitySaving : MainCheckoutCopy.Words(l10n).identitySubmit)
            }
            .buttonStyle(.borderedProminent)
            .disabled(saving || model.sending)
            .accessibilityIdentifier("main-checkout-identity-submit")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("main-checkout-identity")
    }

    private func field(_ label: String, text: Binding<String>, error: String?, id: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.orbitLabel).foregroundStyle(.secondary)
            TextField("", text: text)
                .textFieldStyle(.roundedBorder)
                .disabled(saving)
                .autocorrectionDisabled()
                .accessibilityIdentifier(id)
            if let error { Text(error).font(.orbitLabel).foregroundStyle(.red) }
        }
    }

    private func submit() async {
        tried = true
        guard MainCheckoutCopy.identityFieldError(.name, name, l10n: l10n) == nil,
              MainCheckoutCopy.identityFieldError(.email, email, l10n: l10n) == nil else { return }
        saving = true
        refusal = nil
        defer { saving = false }
        let answer = await model.setIdentity(workspaceID: workspaceID, name: name, email: email, retry: retry)
        if let answer, answer.status != "done" { refusal = MainCheckoutCopy.resultLine(answer, l10n: l10n).text }
    }
}

// MARK: - board 02: the review sheet

/// The main checkout's review, the web's drawer as a sheet: the files (each chosen when it opens), the
/// focused file's diff, and the exits — Commit N files to <branch>, Move to a worktree, and the ⋯ with
/// Save to a rescue branch and clean and Ask the agent about it. Read-only without the runner's
/// capability. A phone stacks files over the diff; a Mac sets them side by side.
struct MainCheckoutReviewSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss
    let model: MainCheckoutModel
    let workspaceID: String
    /// The session it was opened from; nil from a workspace's settings.
    var console: ConsoleModel?
    /// The files Discard asks about, while its confirmation is up.
    @State private var discarding: [String]?
    /// The folded "Not pushed" list, unfolded by its "N more" row.
    @State private var allCommits = false

    var body: some View {
        NavigationStack {
            content
                #if os(iOS)
                .navigationTitle(MainCheckoutCopy.Words(l10n).label)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button { dismiss() } label: { Image(systemName: "xmark") }
                            .accessibilityLabel(MainCheckoutCopy.Words(l10n).close)
                    }
                }
                #else
                // A window of its own on the Mac (`MainCheckoutWindow`): it closes like any window.
                .navigationTitle(windowTitle)
                #endif
        }
        #if os(macOS)
        .frame(minWidth: 760, idealWidth: 900, minHeight: 520, idealHeight: 620)
        #endif
        .task(id: workspaceID) { if model.read == nil { await model.load(workspaceID: workspaceID) } }
    }

    #if os(macOS)
    private var windowTitle: String {
        let words = MainCheckoutCopy.Words(l10n)
        guard let name = app.agents?.agent(workspaceID)?.name, !name.isEmpty else { return words.label }
        return words.windowTitle(name)
    }
    #endif

    @ViewBuilder
    private var content: some View {
        if let read = model.read {
            VStack(spacing: 0) {
                header(read.snapshot)
                Divider()
                // The ways out sit with the files they act on: under the list, never under the diff.
                let actions = read.actionsSupported && !read.snapshot.files.isEmpty
                // Board 02-native B and D: the commits not pushed, alone when clean, folded below the files when not.
                let notPushed = MainCheckoutNotPushed.make(snapshot: read.snapshot, expanded: allCommits, l10n: l10n)
                let onlyCommits = notPushed != nil && read.snapshot.files.isEmpty
                #if os(macOS)
                if let notPushed, onlyCommits {
                    ScrollView { notPushedGroup(notPushed, fillsSheet: true) }
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                } else {
                    HStack(spacing: 0) {
                        VStack(spacing: 0) {
                            fileList(read)
                            if let notPushed { notPushedGroup(notPushed) }
                            if actions {
                                Divider()
                                actionBar(read)
                            }
                        }
                        .frame(width: 280)
                        Divider()
                        diffPane
                    }
                }
                #else
                if let notPushed, onlyCommits {
                    // Nothing to choose: the empty file chooser is left out, and the group is the sheet —
                    // all of the runner's commits, then the past-the-cap line, scroll as one.
                    ScrollView { notPushedGroup(notPushed, fillsSheet: true) }
                        .frame(maxHeight: .infinity, alignment: .top)
                } else {
                    VStack(spacing: 0) {
                        fileList(read).frame(maxHeight: 210)
                        if let notPushed { notPushedGroup(notPushed) }
                        if actions {
                            Divider()
                            actionBar(read)
                        }
                        Divider()
                        diffPane
                    }
                }
                #endif
            }
        } else if model.loading {
            ProgressView(MainCheckoutCopy.Words(l10n).loading).frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            VStack(spacing: 8) {
                Text(MainCheckoutCopy.Words(l10n).readFailed).font(.orbitControl.weight(.semibold))
                if let error = model.loadError { Text(error).font(.orbitLabel).foregroundStyle(.secondary) }
                Button(MainCheckoutCopy.Words(l10n).tryAgain) { Task { await model.load(workspaceID: workspaceID) } }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    /// root · branch · short head · N uncommitted · Checked … ago.
    private func header(_ s: MainCheckoutSnapshot) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip(s.root, mono: true)
                chip([s.branch ?? "HEAD", MainCheckoutCopy.shortSha(s.head)].filter { !$0.isEmpty }.joined(separator: " · "),
                     mono: true)
                if s.fileCount > 0 {
                    chip(MainCheckoutCopy.uncommitted(s.fileCount, l10n: l10n), tint: .orange)
                }
                Text(checked(s.checkedAt)).font(.orbitLabel).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
        }
    }

    private func checked(_ iso: String) -> String {
        guard let date = RelativeTime.parse(iso) else { return "" }
        let seconds = max(0, Int(Date().timeIntervalSince(date)))
        return MainCheckoutCopy.Words(l10n).checked(seconds: seconds)
    }

    private func chip(_ text: String, mono: Bool = false, tint: Color = .secondary) -> some View {
        Text(text)
            .font(mono ? .orbitMono : .orbitLabel.weight(.medium))
            .foregroundStyle(tint == .secondary ? Color.primary.opacity(0.75) : tint)
            .lineLimit(1)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(tint.opacity(0.12), in: Capsule())
    }

    private func fileList(_ read: MainCheckoutRead) -> some View {
        let files = read.snapshot.files
        return VStack(alignment: .leading, spacing: 0) {
            Text(MainCheckoutCopy.chooseFiles(chosen: model.selection.paths.count, total: files.count, l10n: l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .padding(.horizontal, 14).padding(.top, 10).padding(.bottom, 6)
            if files.isEmpty {
                Text(MainCheckoutCopy.Words(l10n).noFiles).font(.orbitLabel).foregroundStyle(.secondary)
                    .padding(.horizontal, 14)
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(files) { file in fileRow(file, actions: read.actionsSupported) }
                }
            }
            Spacer(minLength: 0)
            Text(MainCheckoutCopy.Words(l10n).notShown)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 14).padding(.vertical, 8)
        }
    }

    private func fileRow(_ file: MainCheckoutFile, actions: Bool) -> some View {
        let chosen = model.selection.chosen.contains(file.path)
        let focused = model.focusedPath == file.path
        return HStack(spacing: 8) {
            if actions {
                Button { model.selection.toggle(file.path) } label: {
                    Image(systemName: chosen ? "checkmark.square.fill" : "square")
                        .font(.orbitGlyph)
                        .foregroundStyle(chosen ? Color.accentColor : Color.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(file.path)
                .accessibilityValue(chosen ? MainCheckoutCopy.Words(l10n).chosen : MainCheckoutCopy.Words(l10n).notChosen)
            }
            MainCheckoutFileLine(file: file)
        }
        .padding(.horizontal, 14).padding(.vertical, 6)
        .background(focused ? Color.accentColor.opacity(0.1) : Color.clear)
        .contentShape(Rectangle())
        .onTapGesture {
            model.focusedPath = file.path
            Task { await model.loadDiff(workspaceID: workspaceID, path: file.path) }
        }
    }

    // MARK: the commits not pushed (board 02-native B, C and D)

    /// "Not pushed · N": the runner's commits, newest first, in an inset group. Alone when the checkout is
    /// clean; when it is dirty it sits below the files, folded to the newest one and "N more".
    /// `fillsSheet`: a clean checkout, where the group is the whole sheet and its scroll carries the
    /// past-the-cap line with the rows. Otherwise a long unfolded list scrolls inside the group.
    private func notPushedGroup(_ group: MainCheckoutNotPushed, fillsSheet: Bool = false) -> some View {
        let rows = VStack(spacing: 0) {
            // One flat row per commit (ListRowShapeTests): the divider above every row but the first is an overlay.
            ForEach(Array(group.shown.enumerated()), id: \.element.id) { index, commit in
                NavigationLink {
                    MainCheckoutCommitView(model: model, workspaceID: workspaceID, commit: commit,
                                           onDone: { dismiss() })
                } label: {
                    notPushedRow(commit)
                }
                .buttonStyle(.plain)
                .overlay(alignment: .top) { Divider().padding(.leading, 32).opacity(index > 0 ? 1 : 0) }
            }
            if group.hidden > 0 {
                if !group.shown.isEmpty { Divider().padding(.leading, 32) }
                Button { allCommits = true } label: {
                    HStack(spacing: 8) {
                        Text(MainCheckoutCopy.moreCommits(group.hidden, l10n: l10n))
                            .font(.orbitLabel).foregroundStyle(.secondary)
                        Spacer(minLength: 6)
                        Image(systemName: "chevron.right").font(.orbitMeta).foregroundStyle(.tertiary)
                    }
                    .padding(.horizontal, 12).padding(.vertical, 9)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("main-checkout-more-commits")
            }
        }
        .background(Color.secondary.opacity(0.07), in: RoundedRectangle(cornerRadius: 10))

        return VStack(alignment: .leading, spacing: 0) {
            Text(group.heading)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 6)
                .accessibilityIdentifier("main-checkout-not-pushed")
            if fillsSheet || group.shown.count <= 4 {
                rows
            } else {
                ScrollView { rows }.frame(maxHeight: 300)
            }
            if group.notListed > 0 {
                Text(MainCheckoutCopy.moreNotListed(group.notListed, l10n: l10n))
                    .font(.orbitMeta).foregroundStyle(.secondary)
                    .padding(.horizontal, 14).padding(.top, 6)
            }
            Text(group.footer)
                .font(.orbitMeta).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 14).padding(.top, 6).padding(.bottom, 10)
        }
    }

    /// One commit as the worktree's commit list draws it: subject, then short sha · age · file count.
    private func notPushedRow(_ commit: BranchCommit) -> some View {
        HStack(spacing: 10) {
            Circle().fill(Color.secondary).frame(width: 8, height: 8)
            VStack(alignment: .leading, spacing: 2) {
                Text(commit.subject.isEmpty ? MainCheckoutCopy.Words(l10n).noMessage : commit.subject)
                    .font(.orbitLabel.weight(.semibold)).lineLimit(1)
                HStack(spacing: 5) {
                    Text(WorktreeBarLogic.shortSha(commit.sha)).font(.orbitMonoFine)
                    Text(commitMeta(commit))
                }
                .font(.orbitMeta).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 6)
            Image(systemName: "chevron.right").font(.orbitMeta).foregroundStyle(.tertiary)
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("main-checkout-commit-\(commit.sha)")
    }

    private func commitMeta(_ commit: BranchCommit) -> String {
        let files = MainCheckoutCopy.Words(l10n).commitFiles(commit.files.count, truncated: commit.filesTruncated == true)
        if let ago = RelativeTime.ago(commit.committedAt) { return "· \(ago) · \(files)" }
        return "· \(files)"
    }

    @ViewBuilder
    private var diffPane: some View {
        ScrollView([.vertical]) {
            VStack(alignment: .leading, spacing: 8) {
                if let path = model.focusedPath {
                    let file = model.read?.snapshot.files.first { $0.path == path }
                    HStack(spacing: 8) {
                        Text(path).font(.orbitMono.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                        if let add = file?.additions, add > 0 { Text("+\(add)").font(.orbitMono).foregroundStyle(.green) }
                        if let del = file?.deletions, del > 0 { Text("−\(del)").font(.orbitMono).foregroundStyle(.red) }
                    }
                    if let diff = model.diffs[path] {
                        if diff.binary {
                            Text(MainCheckoutCopy.Words(l10n).binaryFile).font(.orbitLabel).foregroundStyle(.secondary)
                        } else if let patch = diff.patch, !patch.isEmpty {
                            Text(DiffFileView.colorize(patch).0).font(.orbitDiffLine).textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if diff.patchTruncated == true {
                                Text(MainCheckoutCopy.Words(l10n).patchCut).font(.orbitMeta).foregroundStyle(.secondary)
                            }
                        }
                    } else if model.diffLoading.contains(path) {
                        ProgressView().frame(maxWidth: .infinity)
                    }
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    // MARK: exits

    private func actionBar(_ read: MainCheckoutRead) -> some View {
        let s = read.snapshot
        let branch = s.branch ?? "HEAD"
        let chosen = model.selection.paths
        return VStack(alignment: .leading, spacing: 8) {
            if let managed = read.managedBranch {
                Label(MainCheckoutCopy.managedBranchWarning(projectTitle: managed.projectTitle, l10n: l10n),
                      systemImage: "exclamationmark.triangle")
                    .font(.orbitLabel).foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // Board main-checkout-more-menu: ⋯ trails Discard, or Commit on a runner without Discard; never alone on a row.
            if read.discardSupported == true {
                commitButton(read, branch: branch, chosen: chosen)
                HStack(spacing: 8) { discardButton(read, chosen: chosen); moreMenu(read, chosen: chosen) }
            } else {
                HStack(spacing: 8) { commitButton(read, branch: branch, chosen: chosen); moreMenu(read, chosen: chosen) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .disabled(model.sending)
        .orbitConfirmation(MainCheckoutCopy.discardTitle(chosen: discarding?.count ?? 0, l10n: l10n),
                           isPresented: Binding(get: { discarding != nil }, set: { if !$0 { discarding = nil } })) {
            Button(MainCheckoutCopy.Words(l10n).discard, role: .destructive) {
                guard let files = discarding else { return }
                discarding = nil
                send { requestId, from in
                    .discard(root: s.root, fingerprint: s.fingerprint, files: files, requestId: requestId, from: from)
                }
            }
            Button(MainCheckoutCopy.Words(l10n).cancel, role: .cancel) { discarding = nil }
        } message: {
            Text(MainCheckoutCopy.discardBody(chosen: discarding?.count ?? 0, branch: branch, l10n: l10n))
        }
    }

    /// Only on a runner that can (`actionBar` asks): an older one would refuse it.
    private func discardButton(_ read: MainCheckoutRead, chosen: [String]) -> some View {
        Button(role: .destructive) { discarding = chosen } label: {
            Text(MainCheckoutCopy.discardButton(chosen: chosen.count, l10n: l10n)).frame(maxWidth: .infinity)
        }
        .controlSize(.large)
        .disabled(!model.selection.canCommit || read.snapshot.head == nil)
    }

    private func commitButton(_ read: MainCheckoutRead, branch: String, chosen: [String]) -> some View {
        Button {
            let message = model.selection.defaultMessage
            send { requestId, from in
                .commit(root: read.snapshot.root, fingerprint: read.snapshot.fingerprint, files: chosen,
                        message: message, requestId: requestId, from: from)
            }
        } label: {
            Text(MainCheckoutCopy.commitButton(chosen: chosen.count, branch: branch, l10n: l10n)).frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
        .disabled(!model.selection.canCommit)
    }

    /// Sessions of this workspace on a worktree of their own; the one it was opened from first, and any
    /// working on a turn shown but not offered.
    private var targets: [Session] {
        let all = app.sessions.filter { ($0.agent?.id ?? $0.agentId) == workspaceID && ($0.branch?.isEmpty == false) }
        let opened = console?.sessionID
        return all.filter { $0.id == opened } + all.filter { $0.id != opened }
    }

    /// Board main-checkout-more-menu ②: what acts on the chosen files first, then, under a divider, what acts on
    /// the whole checkout. Move is left out when there is no other session to move to.
    private func moreMenu(_ read: MainCheckoutRead, chosen: [String]) -> some View {
        OrbitMenu(side: .top, align: .trailing, minWidth: 280, maxWidth: 420, wrapLabels: true) {
            if !targets.isEmpty {
                OrbitMenuSection {
                    if model.selection.canMove {
                        OrbitMenuSubmenu(MainCheckoutCopy.moveFiles(chosen: chosen.count, l10n: l10n), maxWidth: 340, wrapLabels: true) {
                            for session in targets {
                                let busy = WorktreeBarLogic.turnActive(status: session.effectiveRunStatus,
                                                                       runningSubagents: session.runningSubagentCount, sending: false)
                                let note: String? = busy ? MainCheckoutCopy.Words(l10n).targetBusy
                                    : (session.id == console?.sessionID ? MainCheckoutCopy.Words(l10n).targetOpenedFrom : nil)
                                OrbitMenuAction(
                                    "\(session.title ?? MainCheckoutCopy.Words(l10n).untitled) · \(session.branch ?? "")",
                                    subtitle: note,
                                    disabled: busy
                                ) {
                                    send { requestId, from in
                                        .move(root: read.snapshot.root, fingerprint: read.snapshot.fingerprint, files: chosen,
                                              targetSessionId: session.id, requestId: requestId, from: from)
                                    }
                                }
                            }
                        }
                    } else {
                        OrbitMenuAction(
                            MainCheckoutCopy.moveFiles(chosen: 0, l10n: l10n),
                            subtitle: MainCheckoutCopy.Words(l10n).chooseFilesFirst,
                            disabled: true
                        ) {}
                    }
                }
            }
            OrbitMenuSection {
                OrbitMenuAction(
                    MainCheckoutCopy.saveAllAndClean(total: read.snapshot.fileCount, truncated: read.snapshot.truncated, l10n: l10n),
                    subtitle: MainCheckoutCopy.Words(l10n).saveAndCleanHint
                ) {
                    send { requestId, from in
                        .rescue(root: read.snapshot.root, fingerprint: read.snapshot.fingerprint, requestId: requestId, from: from)
                    }
                }
                if let console {
                    OrbitMenuAction(MainCheckoutCopy.Words(l10n).askAgent, subtitle: MainCheckoutCopy.Words(l10n).askAgentHint) {
                        console.startMainCheckoutAsk(
                            banner: MainCheckoutCopy.askAboutChangesBanner(root: read.snapshot.root, fileCount: chosen.count,
                                                                           l10n: l10n),
                            prompt: MainCheckoutCopy.askAboutChangesPrompt(root: read.snapshot.root, paths: chosen))
                        dismiss()
                    }
                }
            }
        } label: { isOpen in
            #if os(macOS)
            MacMenuIconTrigger(systemImage: "ellipsis", isOpen: isOpen, size: 32, cornerRadius: 8)
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(OrbitTokens.Palette.border))
            #else
            Image(systemName: "ellipsis").frame(minWidth: 28, minHeight: 22)
            #endif
        }
        .fixedSize()
        .help(MainCheckoutCopy.Words(l10n).moreActions)
        .accessibilityLabel(MainCheckoutCopy.Words(l10n).moreActions)
    }

    /// Send, and on the server's acceptance close the sheet: the outcome comes back as a line.
    private func send(_ build: @escaping (_ requestId: String, _ from: String?) -> MainCheckoutActionPost) {
        Task {
            if await model.act(workspaceID: workspaceID, build) {
                app.refreshMainCheckoutSoon()
                dismiss()
            }
        }
    }
}

/// A commit a "Not pushed" row opens (board 02-native C): the worktree's commit screen, its message, that
/// commit's own files, and a back button that names where it came from. Its files' patches are read with
/// `commit=<sha>`, so they hold this commit and not the branch's whole change.
struct MainCheckoutCommitView: View {
    let model: MainCheckoutModel
    let workspaceID: String
    let commit: BranchCommit
    /// Closes the review sheet; the back button pops to it instead.
    let onDone: () -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n

    var body: some View {
        let stat = WorktreeBarLogic.commitStat(commit)
        List {
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    Text(commit.subject.isEmpty ? MainCheckoutCopy.Words(l10n).noMessage : commit.subject)
                        .font(.headline).textSelection(.enabled)
                    HStack(spacing: 5) {
                        if let ago = RelativeTime.ago(commit.committedAt) {
                            Text(ago)
                            Text("·")
                        }
                        Text("+\(stat.add)").foregroundStyle(.green).font(.orbitMono)
                        Text("−\(stat.del)").foregroundStyle(.red).font(.orbitMono)
                        Text("· \(MainCheckoutCopy.filesCount(commit.files.count, l10n: l10n))")
                        if let saved = WorktreeBarLogic.savedByLabel(commit.savedBy, l10n: l10n) { Text("· \(saved)") }
                    }
                    .font(.orbitMeta).foregroundStyle(.secondary)
                    if let body = commit.body, !body.isEmpty {
                        Text(body).font(.orbitLabel).textSelection(.enabled).padding(.top, 2)
                    }
                }
                .padding(.vertical, 2)
            }
            Section {
                ForEach(commit.changedFiles) { file in
                    NavigationLink {
                        MainCheckoutCommitDiffView(model: model, workspaceID: workspaceID,
                                                   sha: commit.sha, path: file.path)
                    } label: {
                        DiffFileRow(file: file)
                    }
                    .accessibilityIdentifier("main-checkout-commit-file-\(file.path)")
                }
            } header: {
                Text(MainCheckoutCopy.Words(l10n).files)
            }
        }
        .navigationTitle(WorktreeBarLogic.shortSha(commit.sha))
        .accessibilityIdentifier("main-checkout-commit-screen")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .navigationBarBackButtonHidden(true)
        .toolbar {
            ToolbarItem(placement: backPlacement) {
                Button { dismiss() } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "chevron.left")
                        Text(MainCheckoutCopy.Words(l10n).notPushed)
                    }
                }
                .accessibilityIdentifier("main-checkout-commit-back")
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(MainCheckoutCopy.Words(l10n).done) { onDone() }
            }
        }
    }

    private var backPlacement: ToolbarItemPlacement {
        #if os(iOS)
        .navigationBarLeading
        #else
        .navigation
        #endif
    }
}

/// One file of a commit's patch, read from the main checkout with `commit=<sha>` and `<path>`.
struct MainCheckoutCommitDiffView: View {
    @Environment(\.l10n) private var l10n
    let model: MainCheckoutModel
    let workspaceID: String
    let sha: String
    let path: String

    var body: some View {
        ScrollView([.vertical]) {
            VStack(alignment: .leading, spacing: 8) {
                if let diff = model.commitDiff(sha: sha, path: path) {
                    if diff.binary {
                        Text(MainCheckoutCopy.Words(l10n).binaryFile).font(.orbitLabel).foregroundStyle(.secondary)
                    } else if let patch = diff.patch, !patch.isEmpty {
                        Text(DiffFileView.colorize(patch).0).font(.orbitDiffLine).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if diff.patchTruncated == true {
                            Text(MainCheckoutCopy.Words(l10n).patchCut).font(.orbitMeta).foregroundStyle(.secondary)
                        }
                    }
                } else if model.isLoadingCommitDiff(sha: sha, path: path) {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle(path)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task { await model.loadCommitDiff(workspaceID: workspaceID, sha: sha, path: path) }
    }
}

// MARK: - board 04: the worktree isolation switch

/// A workspace's Worktree isolation switch. It takes effect at once, as on web; when the main checkout
/// holds something new sessions would no longer see (or still-running worktrees would keep), it says
/// so first. Nothing in the checkout is ever touched by the switch.
struct WorktreeIsolationSwitch: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let workspace: Agent
    @State private var on = true
    @State private var dialog: WorktreeIsolationDialog?
    @State private var asking = false
    @State private var reviewing: MainCheckoutModel?
    #if os(macOS)
    @Environment(\.openWindow) private var openWindow
    #endif

    var body: some View {
        Toggle(isOn: Binding(get: { on }, set: { request($0) })) {
            VStack(alignment: .leading, spacing: 3) {
                Text(WorktreeIsolationDialog.Words(l10n).switchLabel)
                Text(WorktreeIsolationDialog.Words(l10n).switchDetail)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .onAppear { on = workspace.enableWorktree ?? true }
        .orbitConfirmation(dialog?.title(l10n) ?? "", isPresented: $asking) {
            if case .turnOnDirty? = dialog {
                Button(WorktreeIsolationDialog.Words(l10n).reviewFiles) { review() }
            }
            if case .turnOnStuck? = dialog {
                Button(WorktreeIsolationDialog.Words(l10n).cleanUpCheckout) {
                    let model = app.makeMainCheckoutModel()
                    Task { await model?.cleanUp(workspaceID: workspace.id) }
                }
            }
            Button(dialog?.confirm(l10n) ?? WorktreeIsolationDialog.Words(l10n).turnOn) { apply(dialog.map(turningOn) ?? !on) }
            Button(WorktreeIsolationDialog.Words(l10n).cancel, role: .cancel) {}
        } message: {
            Text(dialog?.message(l10n) ?? "")
        }
        .sheet(item: Binding(get: { reviewing.map(ReviewHandle.init) }, set: { if $0 == nil { reviewing = nil } })) { handle in
            MainCheckoutReviewSheet(model: handle.model, workspaceID: workspace.id)
        }
    }

    private struct ReviewHandle: Identifiable {
        let model: MainCheckoutModel
        var id: ObjectIdentifier { ObjectIdentifier(model) }
    }

    private func turningOn(_ dialog: WorktreeIsolationDialog) -> Bool {
        switch dialog {
        case .turnOnDirty, .turnOnStuck: return true
        case .unseen(let on): return on
        case .turnOff: return false
        }
    }

    private func request(_ want: Bool) {
        guard want != on else { return }
        let next = WorktreeIsolationDialog.make(turningOn: want, health: workspace.repoHealth, workDir: workspace.workDir,
                                                unmergedSessions: app.worktreeSessionCount(inWorkspace: workspace.id), l10n: l10n)
        if let next {
            dialog = next
            asking = true
        } else {
            apply(want)
        }
    }

    private func apply(_ want: Bool) {
        on = want
        app.setWorktreeIsolation(want, inWorkspace: workspace.id)
    }

    private func review() {
        guard let model = app.makeMainCheckoutModel() else { return }
        #if os(macOS)
        Task { await model.load(workspaceID: workspace.id) }
        ReviewWindows.shared.openMainCheckout(openWindow, workspaceID: workspace.id, model: model, console: nil)
        #else
        reviewing = model
        model.openReview(workspaceID: workspace.id)
        #endif
    }
}
