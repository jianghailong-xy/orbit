import SwiftUI
import OrbitKit

// Making a team and getting people into it (docs/team-onboarding-design.md, docs/mocks/team-create): Create a team, Get
// started, Invite people, the first visit, and the page of a link into a team. They cover the whole app, signed in or
// not: the whole screen of a phone, the whole window on the Mac. What each decides is OrbitKit's `TeamSetup`.

extension AppModel {
    /// Put one of the team's pages on screen, over what is there.
    func open(_ page: TeamPage) {
        settingsPresented = false
        accounts.switching = false
        accounts.showingWaiting = false
        teamPages.append(page)
    }

    /// The page of a link into a team: what it is for, and joining or asking to.
    func open(_ link: TeamLink) {
        settingsPresented = false
        accounts.switching = false
        accounts.showingWaiting = false
        teamLinkSigningIn = false
        teamLink = link
    }

    var showsTeamPages: Bool { teamLink != nil ? signedIn || !teamLinkSigningIn : signedIn && !teamPages.isEmpty }

    /// Into a team just made or joined, on `page`.
    func enter(_ team: AccountSummary, on page: TeamPage?) async {
        // Made or joined, whatever this read says: the answer itself is enough to open the team.
        await accounts.load()
        teamLink = nil
        teamPages = []
        switchAccount(to: accounts.all.first { $0.isAccount(team.id) } ?? team)
        if let page { teamPages = [page] }
    }

    /// Out to the sign-in with the link kept: its page is back once somebody is in.
    func signInForTeamLink() {
        let link = teamLink
        if signedIn { logout() }
        teamLink = link
        teamLinkSigningIn = true
    }

    /// How far the team on screen is set up, for the owners and admins who can finish it: nil for anybody else.
    var teamProgress: TeamSetup.Progress? {
        guard let team = accounts.team, accounts.manages else { return nil }
        return TeamSetup.Progress(people: team.memberCount > 1, workspace: teamHasWorkspace, shared: accounts.anyShared)
    }

    /// Nil while the workspaces are still being read.
    var teamHasWorkspace: Bool? {
        guard let state = agents?.loadState, state.hasLoaded, !state.lastLoadFailed else { return nil }
        return !orderedAgents.isEmpty
    }

    /// The first step of a workspace that is missing: the machine that is there, or adding one.
    func setUpTeamWorkspace() {
        teamPages = []
        if case .machine(let id)? = newSessionTarget { openMachineDraft(id) } else { selectedSection = .runners }
    }

    func newTeamSession(shared: Bool = false) {
        teamPages = []
        sharesNextDraft = shared
        newSessionInCurrentAgent()
    }
}

extension View {
    /// The team's pages over the whole app, outside the shell that is rebuilt with each change of account.
    func teamPages(_ model: AppModel) -> some View { modifier(TeamPagesCover(model: model)) }
}

/// A modifier, so that it follows the model wherever it is put.
private struct TeamPagesCover: ViewModifier {
    let model: AppModel

    func body(content: Content) -> some View {
        @Bindable var accounts = model.accounts
        content
            .accessibilityHidden(model.showsTeamPages)
            .overlay {
                if model.showsTeamPages {
                    TeamPagesLayer()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        #if os(iOS)
                        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
                        #else
                        .background(OrbitTokens.Palette.canvas.ignoresSafeArea())
                        .tint(OrbitTokens.Palette.brand)
                        #endif
                        .transition(.opacity)
                }
            }
            .animation(.snappy(duration: 0.2), value: model.showsTeamPages)
            .sheet(isPresented: $accounts.showingWaiting) {
                WaitingOnYouView()
                    #if os(iOS)
                    .presentationDetents([.large])
                    .presentationDragIndicator(.visible)
                    .presentationBackground(Color(uiColor: .systemBackground))
                    #else
                    .frame(width: 440)
                    .frame(minHeight: 320, maxHeight: 560)
                    #endif
            }
    }
}

private struct TeamPagesLayer: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let link = model.teamLink {
            // Another person signed in stands elsewhere with the same link.
            TeamLinkPage(link: link).id(model.signedIn)
        } else if let page = model.teamPages.last {
            switch page {
            case .create: CreateTeamPage()
            case .getStarted: if let team = model.accounts.team { GetStartedPage(team: team) }
            case .invite: if let team = model.accounts.team { InvitePeoplePage(team: team) }
            case .welcome: if let team = model.accounts.team { TeamWelcomePage(team: team) }
            case .waiting(let request): if model.accounts.team != nil { WaitingPage(joinRequest: request).id(request) }
            }
        }
    }
}

// MARK: what the pages share

/// The way back over a page that scrolls, its words no wider than they read well.
private struct TeamPageFrame<Content: View>: View {
    @Environment(\.l10n) private var l10n
    let back: () -> Void
    var centred = false
    /// The close button on a round ground of its own, as iOS 26 draws a bar's.
    var closeOnGlass = false
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button(action: back) {
                    Image(systemName: "xmark").font(.orbitControl.weight(.medium)).foregroundStyle(closeOnGlass ? .primary : .secondary)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                        .modifier(RoundGlass(on: closeOnGlass))
                }
                .buttonStyle(.plain)
                .keyboardShortcut(.cancelAction)
                .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
                .accessibilityIdentifier("team-page-close")
                Spacer()
            }
            .padding(.horizontal, closeOnGlass ? 20 : 8)
            ScrollView {
                VStack(alignment: centred ? .center : .leading, spacing: 18) { content }
                    .frame(maxWidth: centred ? 400 : 560, alignment: centred ? .center : .leading)
                    .padding(.horizontal, 24)
                    .padding(.top, centred ? 24 : 8)
                    .padding(.bottom, 32)
                    .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
    }
}

private struct RoundGlass: ViewModifier {
    let on: Bool

    func body(content: Content) -> some View {
        #if os(iOS)
        if !on {
            content
        } else if #available(iOS 26.0, *) {
            content.glassEffect(.regular.interactive(), in: .circle)
        } else {
            content.background(Color(uiColor: .tertiarySystemFill), in: Circle())
        }
        #else
        content
        #endif
    }
}

private struct TeamPageTitle: View {
    let title: String
    var lead: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.title2.weight(.bold)).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            if let lead { Text(lead).font(.orbitProse).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
        }
    }
}

/// What to know before going on, on a quiet ground.
private struct TeamFacts: View {
    let facts: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(facts, id: \.self) { Text($0).font(.orbitSubtext).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.secondary.opacity(0.09), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

/// Something that did not work, over why.
struct TeamProblem: View {
    var title: String? = nil
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let title { Text(title).fontWeight(.semibold) }
            Text(detail)
        }
        .font(.orbitSubtext)
        .foregroundStyle(.red)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }
}

/// A button's words, or its work under way at the same size.
private struct BusyLabel: View {
    let title: String
    let busy: Bool

    var body: some View {
        Text(title).opacity(busy ? 0 : 1).overlay { if busy { ProgressView().controlSize(.small) } }
    }
}

/// Copies `text`, and says so where it was pressed.
struct CopyTextButton: View {
    @Environment(\.l10n) private var l10n
    let title: String
    let text: String
    @State private var copied = false

    var body: some View {
        Button(copied ? l10n.t(OrbitL10n.Settings.teamInviteCopied) : title) {
            PlatformPasteboard.copyString(text)
            copied = true
        }
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(2))
            copied = false
        }
    }
}

/// The team's link and its Copy link, for an owner or admin. The link is made the first time it is copied. `manage` adds
/// replacing it and turning it off.
struct TeamLinkRow: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    var manage = false
    var prominent = false
    @State private var busy = false
    @State private var copied = false
    @State private var failure: String?
    @State private var asking: Change?

    private enum Change { case replace, end }

    var body: some View {
        let accounts = model.accounts
        VStack(alignment: .leading, spacing: 10) {
            if let link = accounts.joinLink {
                Text(link).font(.orbitMonoFine).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.secondary.opacity(0.09), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            HStack(spacing: 10) {
                if prominent { copyButton.buttonStyle(.borderedProminent) } else { copyButton.buttonStyle(.bordered) }
                if manage, accounts.joinLink != nil {
                    Button(l10n.t(OrbitL10n.Settings.teamLinkReplace)) { asking = .replace }.buttonStyle(.bordered)
                    Button(l10n.t(OrbitL10n.Settings.teamLinkEnd)) { asking = .end }.buttonStyle(.bordered)
                }
            }
            .disabled(busy || !accounts.joinLinkRead)
            if let failure { TeamProblem(title: l10n.t(OrbitL10n.Settings.teamLinkFailed), detail: failure) }
        }
        .task(id: accounts.team?.id) { await accounts.loadJoinLink() }
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(2))
            copied = false
        }
        .alert(l10n.t(asking == .end ? OrbitL10n.Settings.teamLinkEndTitle : OrbitL10n.Settings.teamLinkReplaceTitle),
               isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), presenting: asking) { change in
            Button(l10n.t(change == .end ? OrbitL10n.Settings.teamLinkEnd : OrbitL10n.Settings.teamLinkReplace)
                .trimmingCharacters(in: ["…"]), role: .destructive) {
                run { change == .end ? await $0.endJoinLink() : await $0.makeJoinLink(replace: true) }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: { change in
            Text(l10n.t(change == .end ? OrbitL10n.Settings.teamLinkEndText : OrbitL10n.Settings.teamLinkReplaceText))
        }
    }

    private var copyButton: some View {
        Button(action: copy) {
            BusyLabel(title: l10n.t(copied ? OrbitL10n.Settings.teamInviteCopied : OrbitL10n.Settings.teamInviteCopy), busy: busy)
        }
        .accessibilityIdentifier("copy-team-link")
    }

    private func copy() {
        run { accounts in
            if accounts.joinLink == nil, let failure = await accounts.makeJoinLink() { return failure }
            if let link = accounts.joinLink {
                PlatformPasteboard.copyString(link)
                copied = true
            }
            return nil
        }
    }

    private func run(_ work: @escaping @MainActor (AccountsModel) async -> String?) {
        busy = true
        Task {
            failure = await work(model.accounts)
            busy = false
        }
    }
}

/// The answer to somebody who asks to join: with which role they are let in, or not at all.
struct JoinRequestAnswer: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let request: TeamJoinRequest
    @State private var role = AccountRole.member
    @State private var busy = false
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Picker(l10n.t(OrbitL10n.Settings.teamAskRole, ["email": .text(request.email)]), selection: $role) {
                    ForEach([AccountRole.member, .viewer], id: \.self) { Text($0.label).tag($0) }
                }
                .pickerStyle(.menu).labelsHidden().fixedSize()
                Spacer(minLength: 0)
                Button(l10n.t(OrbitL10n.Settings.teamAskDecline)) { answer(nil) }.buttonStyle(.bordered)
                Button(l10n.t(OrbitL10n.Settings.teamAskLetIn)) { answer(role) }.buttonStyle(.borderedProminent)
            }
            .disabled(busy)
            if let failure { TeamProblem(title: l10n.t(OrbitL10n.Settings.teamAskAnswerFailed), detail: failure) }
        }
    }

    private func answer(_ role: AccountRole?) {
        busy = true
        PlatformHaptics.tap()
        Task {
            failure = await model.accounts.answer(request, role: role)
            busy = false
        }
    }
}

// MARK: Create a team

/// Naming a team and being its owner (board 2 ①). It opens on what a new team needs next.
private struct CreateTeamPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @State private var name = ""
    /// One team however often it is sent: an answer that was lost is asked for again, not made again.
    @State private var key = UUID().uuidString.lowercased()
    @State private var busy = false
    @State private var failure: String?
    @FocusState private var focused: Bool

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var ready: Bool { !trimmed.isEmpty && trimmed.count <= 80 && !busy }

    var body: some View {
        #if os(iOS)
        phone
        #else
        TeamPageFrame(back: back) {
            TeamPageTitle(title: l10n.t(OrbitL10n.Settings.teamCreateTitle), lead: l10n.t(OrbitL10n.Settings.teamCreateLead))
            VStack(alignment: .leading, spacing: 8) {
                Text(l10n.t(OrbitL10n.Settings.teamCreateName)).font(.orbitSubtext.weight(.medium))
                HStack(spacing: 10) {
                    if trimmed.isEmpty {
                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .strokeBorder(Color.secondary.opacity(0.4), style: StrokeStyle(lineWidth: 1, dash: [3]))
                            .frame(width: 34, height: 34).accessibilityHidden(true)
                    } else {
                        AccountMark(account: AccountSummary(id: "", kind: .team, name: trimmed), size: 34)
                    }
                    TextField(l10n.t(OrbitL10n.Settings.teamCreateName), text: $name)
                        .textFieldStyle(.roundedBorder)
                        .focused($focused)
                        .onSubmit(create)
                        .disabled(busy)
                        .accessibilityIdentifier("team-name")
                }
            }
            TeamFacts(facts: [l10n.t(OrbitL10n.Settings.teamCreateOwnStays), l10n.t(OrbitL10n.Settings.teamCreatePrivate)])
            if let failure { TeamProblem(title: l10n.t(OrbitL10n.Settings.teamCreateFailed), detail: failure) }
            HStack(spacing: 10) {
                Button(action: create) { BusyLabel(title: l10n.t(OrbitL10n.Settings.teamCreateAction), busy: busy) }
                    .buttonStyle(.borderedProminent).disabled(!ready)
                    .accessibilityIdentifier("create-team-send")
                Button(l10n.t(OrbitL10n.Common.cancel), action: back).buttonStyle(.bordered).disabled(busy)
            }
            .controlSize(.large)
        }
        .onAppear { focused = true }
        #endif
    }

    #if os(iOS)
    /// The mark as the team will wear it over its name, and one action that stays above the keyboard
    /// (docs/mocks/team-create/ios-create.html).
    private var phone: some View {
        TeamPageFrame(back: back, centred: true, closeOnGlass: true) {
            VStack(spacing: 0) {
                mark
                VStack(spacing: 6) {
                    Text(l10n.t(OrbitL10n.Settings.teamCreateTitle)).font(.title2.weight(.bold)).accessibilityAddTraits(.isHeader)
                    Text(l10n.t(OrbitL10n.Settings.teamCreateLead)).font(.orbitProse).foregroundStyle(.secondary)
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 18)
                field.padding(.top, 26)
                VStack(alignment: .leading, spacing: 12) {
                    fact("person.crop.circle", OrbitL10n.Settings.teamCreateOwnStays)
                    fact("lock", OrbitL10n.Settings.teamCreatePrivate)
                    if let failure { TeamProblem(title: l10n.t(OrbitL10n.Settings.teamCreateFailed), detail: failure) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 20)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button(action: create) {
                BusyLabel(title: l10n.t(OrbitL10n.Settings.teamCreateAction), busy: busy)
                    .fontWeight(.semibold).frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.large)
            .disabled(!ready)
            .accessibilityIdentifier("create-team-send")
            .frame(maxWidth: 400)
            .padding(.horizontal, 24).padding(.vertical, 12)
            .frame(maxWidth: .infinity)
            .background(Color(uiColor: .systemBackground))
        }
        .task {
            // Opened from Settings, the sheet is still closing and takes the keyboard with it: ask until it is ours.
            for _ in 0..<10 {
                focused = true
                try? await Task.sleep(for: .milliseconds(200))
                if Task.isCancelled { return }
            }
        }
    }

    @ViewBuilder private var mark: some View {
        if trimmed.isEmpty {
            Image(systemName: "person.2.fill").font(.title).foregroundStyle(.tertiary)
                .frame(width: 76, height: 76)
                .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 76 * 0.27, style: .continuous))
                .accessibilityHidden(true)
        } else {
            AccountMark(account: AccountSummary(id: "", kind: .team, name: trimmed), size: 76)
        }
    }

    private var field: some View {
        HStack(spacing: 8) {
            TextField(l10n.t(OrbitL10n.Settings.teamCreateName), text: $name)
                .font(.orbitControl)
                .focused($focused)
                .submitLabel(.done)
                .onSubmit(create)
                .accessibilityIdentifier("team-name")
            if !name.isEmpty {
                Button { name = "" } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(.tertiary)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(l10n.t(OrbitL10n.Common.clear))
                .padding(.trailing, -12)
            }
        }
        .disabled(busy)
        .padding(.horizontal, 16)
        .frame(minHeight: 52)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .contentShape(Rectangle())
        .onTapGesture { focused = true }
    }

    private func fact(_ symbol: String, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol).frame(width: 18).accessibilityHidden(true)
            Text(l10n.t(text)).fixedSize(horizontal: false, vertical: true)
        }
        .font(.orbitSubtext)
        .foregroundStyle(.secondary)
    }
    #endif

    private func back() { _ = model.teamPages.popLast() }

    private func create() {
        guard ready else { return }
        busy = true
        failure = nil
        Task {
            switch await model.accounts.createTeam(trimmed, key: key) {
            case .success(let team): await model.enter(team, on: .getStarted)
            case .failure(let error): failure = error.message
            }
            busy = false
        }
    }
}

// MARK: Waiting on you

/// What waits on the person, opened by a notification of somebody who asks to join: on that request.
private struct WaitingPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let joinRequest: String

    var body: some View {
        ScrollViewReader { scroll in
            TeamPageFrame(back: { _ = model.teamPages.popLast() }) {
                TeamPageTitle(title: l10n.t(OrbitL10n.Sessions.ownerRequestWaitingOnYou))
                WaitingCards(joinRequest: joinRequest)
            }
            .onChange(of: model.accounts.joinRequests.contains { $0.id == joinRequest }, initial: true) { _, here in
                if here { scroll.scrollTo(joinRequest, anchor: .center) }
            }
        }
    }
}

// MARK: Get started

/// What a new team still needs, read from the team itself, so any owner or admin can finish it (board 2 ②).
private struct GetStartedPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let team: AccountSummary

    var body: some View {
        let accounts = model.accounts
        let progress = model.teamProgress ?? TeamSetup.Progress(people: true, workspace: nil, shared: nil)
        let waiting = (accounts.members?.invites ?? []).filter { !TeamAccounts.expired($0, now: Date()) }.count
        TeamPageFrame(back: { _ = model.teamPages.popLast() }) {
            TeamPageTitle(title: l10n.t(OrbitL10n.Settings.teamStartTitle, ["team": .text(team.name)]), lead: l10n.t(progress.lead))
            line(progress.people, OrbitL10n.Settings.teamStartInvite,
                 [l10n.t(OrbitL10n.Settings.teamLinkText),
                  waiting > 0 ? l10n.t(OrbitL10n.Settings.teamStartInviteWaiting, ["count": .number(waiting)]) : nil]) {
                TeamLinkRow(prominent: !progress.people)
                Button(l10n.t(OrbitL10n.Settings.teamInviteByEmail)) { model.open(.invite) }.buttonStyle(.bordered)
            }
            line(progress.workspace == true, OrbitL10n.Settings.teamStartWorkspace, [l10n.t(OrbitL10n.Settings.teamStartWorkspaceText)]) {
                if progress.workspace != true {
                    Button(l10n.t(OrbitL10n.Settings.teamStartWorkspaceAction)) { model.setUpTeamWorkspace() }.buttonStyle(.bordered)
                }
            }
            line(progress.shared == true, OrbitL10n.Settings.teamStartShare, [l10n.t(OrbitL10n.Settings.teamStartShareText)]) {
                if progress.shared != true {
                    Button(l10n.t(OrbitL10n.Settings.teamNewSession)) { model.newTeamSession(shared: true) }
                        .buttonStyle(.bordered).disabled(progress.workspace != true)
                }
            }
        }
        .task(id: team.id) {
            // While it is read, somebody who joins or a machine that connects ticks its own line.
            while !Task.isCancelled {
                await accounts.load()
                await model.agents?.load()
                await VisibilityGate.app.pause(20)
            }
        }
    }

    private func line(_ done: Bool, _ title: String, _ text: [String?], @ViewBuilder actions: () -> some View) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: done ? "checkmark.circle.fill" : "circle")
                .font(.title3).foregroundStyle(done ? Color.green : .secondary)
                .accessibilityLabel(l10n.t(done ? OrbitL10n.Settings.teamStartDone : OrbitL10n.Settings.teamStartToDo))
            VStack(alignment: .leading, spacing: 10) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(l10n.t(title)).font(.orbitControl.weight(.semibold))
                    Text(text.compactMap { $0 }.joined(separator: " ")).font(.orbitSubtext).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                actions()
            }
        }
        .teamCard()
    }
}

// MARK: Invite people

/// Inviting by the link or by email, several addresses at once (board 3 ③). What was sent leaves the field; what was not
/// stays, with why.
private struct InvitePeoplePage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let team: AccountSummary
    @State private var typed = ""
    @State private var role = AccountRole.member
    @State private var busy = false
    @State private var sent = 0
    /// Shown this once, so one not sent on yet stays through the next send.
    @State private var links: [AccountInviteSent] = []
    @State private var problems: [String] = []

    var body: some View {
        let good = TeamSetup.addresses(typed).filter(TeamSetup.isAddress)
        TeamPageFrame(back: back) {
            TeamPageTitle(title: l10n.t(OrbitL10n.Settings.teamInviteTitle, ["team": .text(team.name)]))
            section(OrbitL10n.Settings.teamInviteByLink, OrbitL10n.Settings.teamLinkText)
            TeamLinkRow()
            Divider()
            section(OrbitL10n.Settings.teamInviteByEmail, OrbitL10n.Settings.teamInviteLead)
            if sent > 0, !busy {
                Label(l10n.t(OrbitL10n.Settings.teamInviteSent, ["count": .number(sent)]), systemImage: "checkmark.circle.fill")
                    .font(.orbitSubtext).foregroundStyle(.green)
            }
            if !links.isEmpty { unsent }
            VStack(alignment: .leading, spacing: 6) {
                Text(l10n.t(OrbitL10n.Settings.teamInviteEmails)).font(.orbitSubtext.weight(.medium))
                TextField(l10n.t(OrbitL10n.Settings.teamInviteEmails), text: $typed, prompt: Text(verbatim: "name@company.com"), axis: .vertical)
                    .lineLimit(2...6)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    #endif
                    .disabled(busy)
                    .accessibilityIdentifier("invite-emails")
                Text(l10n.t(OrbitL10n.Settings.teamInviteEmailsHint)).font(.orbitLabel).foregroundStyle(.secondary)
                ForEach(problems, id: \.self) { TeamProblem(detail: $0) }
            }
            VStack(alignment: .leading, spacing: 8) {
                Text(l10n.t(OrbitL10n.Settings.teamInviteAs)).font(.orbitSubtext.weight(.medium))
                ChoiceCard(title: l10n.t(OrbitL10n.Settings.teamInviteMember), detail: l10n.t(OrbitL10n.Settings.teamInviteMemberText),
                           chosen: role == .member) { role = .member }
                ChoiceCard(title: l10n.t(OrbitL10n.Settings.teamInviteViewer), detail: l10n.t(OrbitL10n.Settings.teamInviteViewerText),
                           chosen: role == .viewer) { role = .viewer }
            }
            .disabled(busy)
            HStack(spacing: 10) {
                Button(action: send) {
                    BusyLabel(title: l10n.t(OrbitL10n.Settings.teamInviteSend, ["count": .number(max(good.count, 1))]), busy: busy)
                }
                .buttonStyle(.borderedProminent).disabled(good.isEmpty || busy)
                .accessibilityIdentifier("invite-send")
                Button(l10n.t(sent > 0 || !links.isEmpty ? OrbitL10n.Common.done : OrbitL10n.Common.back), action: back)
                    .buttonStyle(.bordered).disabled(busy)
            }
            .controlSize(.large)
        }
    }

    private func section(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(l10n.t(title)).font(.headline).accessibilityAddTraits(.isHeader)
            Text(l10n.t(text)).font(.orbitSubtext).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    /// The invitations Orbit could not email.
    private var unsent: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(l10n.t(OrbitL10n.Settings.teamInviteLinksText)).font(.orbitSubtext).fixedSize(horizontal: false, vertical: true)
            ForEach(links, id: \.link) { link in
                HStack {
                    Text(link.email).font(.orbitSubtext).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 8)
                    CopyTextButton(title: l10n.t(OrbitL10n.Settings.teamInviteCopy), text: link.link)
                        .accessibilityLabel(l10n.t(OrbitL10n.Settings.teamInviteCopyFor, ["email": .text(link.email)]))
                }
            }
            if links.count > 1 {
                CopyTextButton(title: l10n.t(OrbitL10n.Settings.teamInviteCopyAll),
                               text: links.map { "\($0.email): \($0.link)" }.joined(separator: "\n"))
            }
        }
        .buttonStyle(.bordered)
        .teamCard()
    }

    private func back() { _ = model.teamPages.popLast() }

    private func send() {
        let all = TeamSetup.addresses(typed)
        let good = all.filter(TeamSetup.isAddress), bad = all.filter { !TeamSetup.isAddress($0) }
        guard !good.isEmpty, !busy else { return }
        busy = true
        problems = []
        sent = 0
        Task {
            let outcome = await model.accounts.invite(good, role: role)
            sent = outcome.sent
            links = links.filter { old in !outcome.links.contains { $0.email == old.email } } + outcome.links
            typed = (bad + outcome.left).joined(separator: ", ")
            problems = bad.map { l10n.t(OrbitL10n.Settings.teamInviteNotAddress, ["email": .text($0)]) } + outcome.refused
            if let stopped = outcome.stopped {
                // Those refused one by one said why already.
                let unsent = outcome.left.count - outcome.refused.count
                problems += [stopped, l10n.t(OrbitL10n.Settings.teamInviteNotSent, ["count": .number(unsent)])]
            }
            busy = false
        }
    }
}

// MARK: the first visit

/// The first page of somebody who joined, and their home while the team has no workspace (board 4 ⑦).
private struct TeamWelcomePage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let team: AccountSummary
    @State private var shared: [WorkRef]?
    @State private var failed = false
    @State private var attempt = 0

    private static let shown = 5

    var body: some View {
        let accounts = model.accounts
        TeamPageFrame(back: { model.teamPages = [] }) {
            HStack(spacing: 12) {
                AccountMark(account: team, size: 34)
                Text(l10n.t(OrbitL10n.Settings.teamWelcomeTitle, ["team": .text(team.name)])).font(.title2.weight(.bold))
                    .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            }
            Text(l10n.t(accounts.mayWork ? OrbitL10n.Settings.teamWelcomeMember : OrbitL10n.Settings.teamWelcomeViewer))
                .font(.orbitProse).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if model.teamHasWorkspace == false { TeamFacts(facts: [noWorkspace]) }
            VStack(alignment: .leading, spacing: 0) {
                Text(l10n.t(OrbitL10n.Settings.teamWelcomeShared)).font(.headline).accessibilityAddTraits(.isHeader).padding(.bottom, 8)
                if let shared, !shared.isEmpty {
                    ForEach(shared, id: \.id) { row($0) }
                } else if shared != nil {
                    Text(l10n.t(OrbitL10n.Settings.teamWelcomeNothing)).font(.orbitSubtext).foregroundStyle(.secondary)
                } else if failed {
                    HStack {
                        Text(l10n.t(OrbitL10n.Settings.teamWelcomeLoadFailed)).font(.orbitSubtext).foregroundStyle(.secondary)
                        Button(l10n.t(OrbitL10n.Common.retry)) { attempt += 1 }.buttonStyle(.bordered)
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            HStack(spacing: 10) {
                if accounts.mayWork, model.teamHasWorkspace == true {
                    Button(l10n.t(OrbitL10n.Settings.teamNewSession)) { model.newTeamSession() }.buttonStyle(.borderedProminent)
                }
                if let first = shared?.first {
                    Button(l10n.t(OrbitL10n.Settings.teamWelcomeSeeAll)) { seeAll(from: first.kind) }.buttonStyle(.bordered)
                }
            }
            .controlSize(.large)
        }
        .task(id: attempt) {
            failed = false
            if let read = await accounts.sharedWork(Self.shown) { shared = read } else { failed = shared == nil }
        }
    }

    private var noWorkspace: String {
        let managers = (model.accounts.members?.members ?? []).filter { $0.role >= .admin }.map(\.shownName).joined(separator: ", ")
        return [l10n.t(OrbitL10n.Settings.teamWelcomeNoWorkspace, ["team": .text(team.name)]),
                managers.isEmpty ? nil : l10n.t(OrbitL10n.Settings.teamWelcomeManagers, ["names": .text(managers)])]
            .compactMap { $0 }.joined(separator: " ")
    }

    private func row(_ work: WorkRef) -> some View {
        let kind = l10n.t(work.kind == .project ? OrbitL10n.Settings.teamWelcomeProject
                          : work.kind == .session ? OrbitL10n.Settings.teamWelcomeSession : OrbitL10n.Settings.teamWelcomeTask)
        let person = model.accounts.reader(model.user)?.name(work.standing.responsibleId)
        return Button {
            model.teamPages = []
            switch work.kind {
            case .project: model.open(.project(id: work.id))
            case .session: model.open(.session(id: work.id))
            case .task, .schedule: model.open(.task(id: work.id))
            }
        } label: {
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(work.title.isEmpty ? l10n.t(OrbitL10n.Settings.teamWelcomeUntitled) : work.title)
                        .font(.orbitControl).foregroundStyle(.primary)
                    Text([kind, person].compactMap { $0 }.joined(separator: " · ")).font(.orbitLabel).foregroundStyle(.secondary)
                }
                .lineLimit(1)
                .padding(.vertical, 10)
                Divider()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func seeAll(from first: WorkKind) {
        model.teamPages = []
        model.accounts.sessionScope = .team
        model.projects?.workScope = .team
        model.tasks?.selectWorkScope(.team)
        switch first {
        case .project: model.selectedSection = .projects
        // Sessions have no list of their own: a workspace's is it.
        case .session where model.teamHasWorkspace == true: model.selectedSection = .agents
        default: model.selectedSection = .tasks
        }
    }
}

// MARK: a link into a team

/// The page of an invitation or of a team's link (board 4 ⑤ and ⑥): what it is for before any sign-in, then joining, or
/// asking to and what came of it. Nobody is in by the team's link: an owner or admin lets them in.
private struct TeamLinkPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let link: TeamLink
    @State private var invitation: TeamInvitation?
    @State private var teamLink: TeamLinkView?
    @State private var standing: TeamJoinStanding?
    @State private var methods: SignInMethods?
    /// Nothing more to do with it, and why.
    @State private var over: (title: String, text: String)?
    /// It was sent to an address other than the one signed in.
    @State private var isAnothers = false
    @State private var loadFailure: String?
    @State private var failure: (title: String, text: String)?
    @State private var busy = false
    @State private var attempt = 0

    private typealias Copy = OrbitL10n.Settings
    /// How often somebody waiting here is told whether they are in.
    private static let answerEvery = 15.0

    private var asks: Bool { if case .join = link { true } else { false } }
    private var token: String? {
        switch link {
        case .join(let token), .invitation(let token): token
        case .mine: nil
        }
    }

    /// Signed out there is no client yet, only the server the sign-in would go to.
    private var api: APIClient? {
        if model.signedIn { return model.api }
        return ServerURL.normalize(model.instanceField).map { APIClient(baseURL: $0, tokenStore: InMemoryTokenStore()) }
    }

    var body: some View {
        TeamPageFrame(back: leave, centred: true) {
            if let over {
                message("envelope.badge.shield.half.filled", over.title, over.text) {
                    if isAnothers { primary(Copy.teamJoinOtherAccount) { model.signInForTeamLink() } }
                    quiet(isAnothers ? Copy.teamJoinNotNow : Copy.teamAskHome, leave)
                }
            } else if let loadFailure {
                message("exclamationmark.triangle", l10n.t(asks ? Copy.teamAskLoadFailed : Copy.teamJoinLoadFailed), loadFailure) {
                    primary(OrbitL10n.Common.retry) { attempt += 1 }
                }
            } else if let invitation {
                joining(invitation)
            } else if let account = standing?.account {
                head(account.name, l10n.t(Copy.teamAskIn, ["team": .text(account.name)]))
                primary(Copy.teamAskOpen, ["team": .text(account.name)]) { enter(account) }
            } else if let request = standing?.request {
                waiting(request)
            } else if let teamLink {
                asking(teamLink)
            } else {
                ProgressView().padding(.top, 80)
            }
        }
        .task(id: attempt) { await load() }
        .task(id: standing?.request) {
            guard let request = standing?.request, !request.declined, let token else { return }
            while !Task.isCancelled {
                await VisibilityGate.app.pause(Self.answerEvery)
                guard !Task.isCancelled, let read = try? await api?.teamJoinStanding(token: token) else { continue }
                if read != standing { standing = read }
            }
        }
        .task {
            if !model.signedIn { methods = try? await api?.signInMethods() }
        }
    }

    // MARK: each state

    @ViewBuilder private func joining(_ invitation: TeamInvitation) -> some View {
        head(invitation.teamName, l10n.t(Copy.teamJoinTitle, ["team": .text(invitation.teamName)]))
        text(invited(by: invitation.invitedBy))
        text(l10n.t(TeamSetup.joinsAs(invitation.role)))
        if model.signedIn {
            signedIn { primary(Copy.teamJoinAction, ["team": .text(invitation.teamName)], join) }
        } else {
            text(l10n.t(Copy.teamJoinAddress, ["email": .text(invitation.email)]))
            signedOut(Copy.teamJoinSignIn)
        }
    }

    @ViewBuilder private func asking(_ link: TeamLinkView) -> some View {
        head(link.teamName, l10n.t(model.signedIn ? Copy.teamAskTitle : Copy.teamJoinTitle, ["team": .text(link.teamName)]))
        text(invited(by: link.invitedBy))
        text(l10n.t(Copy.teamAskHow))
        if model.signedIn {
            signedIn { primary(Copy.teamAskAction) { ask() } }
        } else {
            signedOut(Copy.teamAskSignIn)
        }
    }

    @ViewBuilder private func waiting(_ request: TeamJoinStanding.Request) -> some View {
        let title = request.declined ? Copy.teamAskDeclinedTitle : Copy.teamAskedTitle
        head(request.teamName, l10n.t(title, ["team": .text(request.teamName)]))
        text(l10n.t(request.declined ? Copy.teamAskDeclinedText : Copy.teamAskedText))
        problem
        primary(Copy.teamAskHome) { leave() }
        if !request.declined {
            hint(l10n.t(Copy.teamJoinAs, ["email": .text(model.user?.email ?? "…")]))
            Button(l10n.t(Copy.teamAskWithdraw)) { withdraw(request.id) }.buttonStyle(.borderless).disabled(busy)
        }
    }

    @ViewBuilder private func signedIn(@ViewBuilder action: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach([Copy.teamJoinSees, Copy.teamJoinDoesNotSee], id: \.self) { fact in
                Text(l10n.t(fact)).font(.orbitSubtext).fixedSize(horizontal: false, vertical: true).teamCard()
            }
        }
        problem
        action()
        hint(l10n.t(Copy.teamJoinAs, ["email": .text(model.user?.email ?? "…")]))
        HStack(spacing: 18) {
            // An invitation to the reader's own address is nobody else's.
            if token != nil { Button(l10n.t(Copy.teamJoinOtherAccount)) { model.signInForTeamLink() } }
            Button(l10n.t(Copy.teamJoinNotNow), action: leave)
        }
        .buttonStyle(.borderless)
        .disabled(busy)
    }

    @ViewBuilder private func signedOut(_ action: String) -> some View {
        primary(action) { model.signInForTeamLink() }
        if let methods {
            #if os(iOS)
            hint(l10n.t(TeamSetup.signupLine(methods, apple: true)))
            #else
            hint(l10n.t(TeamSetup.signupLine(methods, apple: false)))
            #endif
        }
    }

    // MARK: pieces

    @ViewBuilder private func head(_ team: String, _ title: String) -> some View {
        AccountMark(account: AccountSummary(id: "", kind: .team, name: team), size: 64)
        Text(title).font(.title2.weight(.bold)).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private func message(_ symbol: String, _ title: String, _ text: String, @ViewBuilder actions: () -> some View) -> some View {
        Image(systemName: symbol).font(.orbitHeroGlyph).foregroundStyle(.secondary).accessibilityHidden(true)
        Text(title).font(.title2.weight(.bold)).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
        self.text(text)
        actions()
    }

    @ViewBuilder private func text(_ text: String) -> some View {
        if !text.isEmpty {
            Text(text).font(.orbitProse).foregroundStyle(.secondary).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func hint(_ text: String) -> some View {
        Text(text).font(.orbitLabel).foregroundStyle(.secondary).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var problem: some View {
        if let failure { TeamProblem(title: failure.title, detail: failure.text) }
    }

    private func primary(_ title: String, _ params: [String: OrbitL10n.Argument] = [:], _ action: @escaping () -> Void) -> some View {
        Button(action: action) { BusyLabel(title: l10n.t(title, params), busy: busy).frame(maxWidth: .infinity) }
            .buttonStyle(.borderedProminent).controlSize(.large).disabled(busy)
            .accessibilityIdentifier("team-link-action")
    }

    private func quiet(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(l10n.t(title)).frame(maxWidth: .infinity) }.buttonStyle(.bordered).controlSize(.large)
    }

    private func invited(by name: String?) -> String {
        [name.map { l10n.t(Copy.teamJoinInvited, ["name": .text($0)]) }, model.signedIn ? nil : l10n.t(Copy.teamJoinWhat)]
            .compactMap { $0 }.joined(separator: " ")
    }

    // MARK: reads and writes

    private func load() async {
        loadFailure = nil
        guard let api else { return loadFailure = AccountsModel.sentence(APIError.notConfigured) }
        do {
            switch link {
            case .mine(let mine): invitation = mine
            case .invitation(let token): invitation = try await api.viewTeamInvite(token: token)
            case .join(let token):
                // Somebody who asked already is told what came of it, whether or not the link still works.
                if model.signedIn {
                    let read = try await api.teamJoinStanding(token: token)
                    standing = read
                    if read.account != nil || read.request != nil { return }
                }
                teamLink = try await api.viewTeamLink(token: token)
            }
        } catch {
            if Task.isCancelled { return }
            if !refused(error) { loadFailure = AccountsModel.sentence(error) }
        }
    }

    /// Whether `error` is the end of this link, said on its own page.
    private func refused(_ error: Error) -> Bool {
        if APIClient.refusalCode(error) == "TEAM_LINK_NOT_FOUND" {
            over = (l10n.t(Copy.teamAskGoneTitle), l10n.t(Copy.teamAskGoneText))
        } else if let refusal = TeamAccounts.InviteCopy.refusal(error, l10n) {
            over = (refusal.title, refusal.body)
            isAnothers = APIClient.refusalCode(error) == "TEAM_INVITE_OTHER_EMAIL"
        }
        return over != nil
    }

    private func join() {
        run(Copy.teamJoinFailed) { api in
            let team: AccountSummary
            if case .mine(let mine) = link, let id = mine.id { team = try await api.acceptMyTeamInvite(id) }
            else { team = try await api.acceptTeamInvite(token: token ?? "") }
            await model.enter(team, on: TeamSetup.firstPage(team.role))
        }
    }

    private func ask() {
        guard let token else { return }
        run(Copy.teamAskFailed) { api in
            do { standing = try await api.askToJoinTeam(token: token) } catch {
                // In already, or declined: that is what it says once read again.
                if let read = try? await api.teamJoinStanding(token: token), read.account != nil || read.request != nil {
                    standing = read
                } else { throw error }
            }
        }
    }

    private func withdraw(_ id: String) {
        guard let token else { return }
        run(Copy.teamAskWithdrawFailed) { api in
            defer { attempt += 1 }
            do {
                try await api.withdrawTeamJoin(id)
                standing = nil
            } catch {
                standing = try await api.teamJoinStanding(token: token)
                throw error
            }
        }
    }

    private func enter(_ team: AccountSummary) {
        busy = true
        Task { await model.enter(team, on: TeamSetup.firstPage(team.role)) }
    }

    private func run(_ title: String, _ work: @escaping @MainActor (APIClient) async throws -> Void) {
        guard let api, !busy else { return }
        busy = true
        failure = nil
        Task {
            do { try await work(api) } catch {
                if !refused(error) { failure = (l10n.t(title), AccountsModel.sentence(error)) }
            }
            busy = false
        }
    }

    private func leave() { model.teamLink = nil }
}
