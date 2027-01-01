import SwiftUI
import OrbitKit

// Settings' part for the team on screen: its members, who sees new work of the reader's, and whether it may push to
// GitHub under their name (docs/mocks/team-accounts ㉒, ㉕ and ㉘). One drawing for the phone, the iPad and the Mac;
// only what they stand on differs.

/// A page of the team's part. Nothing while the app is in the person's own account, which has no such part.
struct TeamSettingsPage: View {
    enum Page { case members, visibility, pushing }

    @Environment(AppModel.self) private var model
    let page: Page

    var body: some View {
        #if os(macOS)
        SettingsMacPageBody { content }
        #else
        ScrollView {
            VStack(alignment: .leading, spacing: 22) { content }
                .padding(16)
                .frame(maxWidth: 640, alignment: .leading)
                .frame(maxWidth: .infinity)
        }
        .background(Color(uiColor: .systemBackground))
        #endif
    }

    @ViewBuilder private var content: some View {
        if let team = model.accounts.team {
            switch page {
            case .members: TeamMembersContent(team: team)
            case .visibility: NewWorkVisibilityContent(team: team)
            case .pushing: PushingToGithubContent(team: team)
            }
        }
    }
}

/// A block of a team page: what it holds, over its cards.
private struct TeamBlock<Content: View>: View {
    let title: String
    var note: String? = nil
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.orbitLabel.weight(.semibold)).foregroundStyle(.secondary)
                .accessibilityAddTraits(.isHeader)
            if let note { Text(note).font(.orbitLabel).foregroundStyle(.secondary) }
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: Visibility, Pushing to GitHub

/// Two choices, one of them this person's: a card each, with what it means under it.
struct ChoiceCard: View {
    let title: String
    let detail: String
    let chosen: Bool
    let choose: () -> Void

    var body: some View {
        Button(action: choose) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: chosen ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(chosen ? Color.primary : .secondary)
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.orbitControl.weight(.semibold)).foregroundStyle(.primary)
                    Text(detail).font(.orbitSubtext).foregroundStyle(.secondary)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(14)
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(chosen ? Color.primary : .secondary.opacity(0.25), lineWidth: chosen ? 2 : 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }
}

private struct NewWorkVisibilityContent: View {
    @Environment(AppModel.self) private var model
    let team: AccountSummary
    @State private var failure: String?

    var body: some View {
        let accounts = model.accounts
        let viewer = team.role == .viewer
        TeamBlock(title: TeamAccounts.newWorkHeader(team.name)) {
            ChoiceCard(title: TeamAccounts.onlyMe, detail: TeamAccounts.newWorkOnlyMe,
                       chosen: accounts.visibilityDefault == .onlyMe) { choose(.onlyMe) }
            ChoiceCard(title: "Team", detail: TeamAccounts.newWorkTeam(members: team.memberCount),
                       chosen: accounts.visibilityDefault == .team) { choose(.team) }
            if let failure { Text(failure).font(.orbitLabel).foregroundStyle(.red) }
            Text(viewer ? "A viewer creates nothing, so there is nothing to choose." : TeamAccounts.newWorkFooter(team.name))
                .font(.orbitSubtext).foregroundStyle(.secondary)
        }
        .disabled(viewer || accounts.visibilityDefault == nil)
        .task(id: team.id) { await accounts.loadVisibilityDefault() }
    }

    private func choose(_ visibility: WorkVisibility) {
        guard visibility != model.accounts.visibilityDefault else { return }
        Task { failure = await model.accounts.setVisibilityDefault(visibility, userID: model.user?.id) }
    }
}

private struct PushingToGithubContent: View {
    @Environment(AppModel.self) private var model
    let team: AccountSummary
    @State private var failure: String?
    @State private var busy = false

    private typealias Copy = TeamAccounts.PushAsMeCopy

    var body: some View {
        let accounts = model.accounts
        TeamBlock(title: Copy.header(team.name)) {
            if team.role == .viewer {
                Text("Nothing a viewer does lands, so there is nothing to choose.")
                    .font(.orbitSubtext).foregroundStyle(.secondary)
            } else {
                let allowed = accounts.pushAsMe?.answer == .allowed
                Group {
                    ChoiceCard(title: Copy.pullRequest, detail: Copy.pullRequestDetail,
                               chosen: accounts.pushAsMe != nil && !allowed) { choose(.refused) }
                    ChoiceCard(title: Copy.myName, detail: Copy.myNameDetail(team.name), chosen: allowed) { choose(.allowed) }
                }
                .disabled(busy || accounts.pushAsMe == nil)
                if let failure { Text(failure).font(.orbitLabel).foregroundStyle(.red) }
                Text(Copy.footer(team.name)).font(.orbitSubtext).foregroundStyle(.secondary)
            }
        }
        .task(id: team.id) { await accounts.loadTeam() }
    }

    private func choose(_ answer: PushAsMeAnswer) {
        guard answer != model.accounts.pushAsMe?.answer else { return }
        busy = true
        Task {
            failure = await model.accounts.answerPushAsMe(answer)
            busy = false
        }
    }
}

// MARK: Members

/// Who is in the team and who was asked. An owner or admin changes it; for everybody else it is a list.
private struct TeamMembersContent: View {
    @Environment(AppModel.self) private var model
    let team: AccountSummary
    /// The invitation Orbit could not email: its link is shown once, for the inviter to send.
    @State private var unsent: (email: String, link: String)?
    @State private var copied = false
    @State private var failure: String?
    @State private var busy = false
    @State private var removing: AccountMember?
    @State private var leaving = false
    @Environment(\.l10n) private var l10n

    private var manages: Bool { team.role >= .admin }

    var body: some View {
        let people = model.accounts.members
        if manages {
            TeamNameField(team: team).id(team.name)
            TeamBlock(title: l10n.t(OrbitL10n.Settings.teamLink), note: l10n.t(OrbitL10n.Settings.teamLinkText)) { TeamLinkRow(manage: true) }
            Button { model.open(.invite) } label: { Label(l10n.t(OrbitL10n.Settings.teamInviteAction), systemImage: "person.badge.plus") }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("invite-people")
            if !model.accounts.joinRequests.isEmpty { asking }
        }
        if let unsent { linkCard(unsent) }
        if let failure { Text(failure).font(.orbitLabel).foregroundStyle(.red) }
        TeamBlock(title: "In the team") {
            VStack(spacing: 0) {
                ForEach(people?.members ?? [], id: \.userId) { member in
                    memberRow(member, owners: (people?.members ?? []).filter { $0.role == .owner }.count)
                    if member.userId != people?.members.last?.userId { Divider() }
                }
                if people == nil { ProgressView().frame(maxWidth: .infinity).padding(12) }
            }
            .teamCard()
        }
        .disabled(busy)
        .task(id: team.id) { await model.accounts.loadTeam() }
        .alert("Remove \(removing?.shownName ?? "")?", isPresented: Binding(
            get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { member in
            Button("Remove", role: .destructive) { act { await model.accounts.remove(member) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("They lose access to \(team.name) at once. What they shared stays, and their private work here passes to the owners.")
        }
        .alert("Leave \(team.name)?", isPresented: $leaving) {
            Button("Leave team", role: .destructive) { act { await model.leaveTeam() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("What you shared stays with the team, and your private work there passes to its owners. You can come back only if you are invited again.")
        }
        if let invites = people?.invites, !invites.isEmpty {
            TeamBlock(title: "Invited") {
                VStack(spacing: 0) {
                    ForEach(invites) { invite in
                        inviteRow(invite)
                        if invite.id != invites.last?.id { Divider() }
                    }
                }
                .teamCard()
            }
            .disabled(busy)
        }
    }

    private var asking: some View {
        TeamBlock(title: l10n.t(OrbitL10n.Settings.teamAskSection)) {
            VStack(spacing: 0) {
                ForEach(model.accounts.joinRequests) { request in
                    VStack(alignment: .leading, spacing: 8) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(request.email).font(.orbitControl).foregroundStyle(.primary)
                            Text(request.name).font(.orbitLabel).foregroundStyle(.secondary)
                        }
                        .lineLimit(1)
                        JoinRequestAnswer(request: request)
                    }
                    .padding(.vertical, 8)
                    if request.id != model.accounts.joinRequests.last?.id { Divider() }
                }
            }
            .teamCard()
        }
    }

    private func memberRow(_ member: AccountMember, owners: Int) -> some View {
        let you = model.accounts.reader(model.user)?.isYou(member.userId) == true
        // Only an owner touches an owner, and the last one stays.
        let changeable = manages && TeamAccounts.manages(team.role, member.role) && (member.role != .owner || owners > 1)
        return HStack(spacing: 10) {
            MemberMark(member: member, isYou: you, size: 28)
            VStack(alignment: .leading, spacing: 1) {
                Text(member.shownName).font(.orbitControl).foregroundStyle(.primary)
                Text(you ? "You" : member.email ?? "").font(.orbitLabel).foregroundStyle(.secondary)
            }
            .lineLimit(1)
            Spacer(minLength: 6)
            if changeable || you {
                Menu {
                    if changeable {
                        Picker("Role", selection: Binding(get: { member.role }, set: { role in
                            if role != member.role { act { await model.accounts.setRole(role, of: member) } }
                        })) {
                            ForEach(TeamAccounts.grantable(by: team.role), id: \.self) { Text($0.label).tag($0) }
                        }
                    }
                    if you {
                        Button("Leave team…", role: .destructive) { leaving = true }.disabled(member.role == .owner && owners < 2)
                    } else if changeable {
                        Button("Remove…", role: .destructive) { removing = member }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(member.role.label)
                        Image(systemName: "chevron.down").font(.orbitMeta)
                    }
                    .font(.orbitSubtext)
                }
                .menuStyle(.button)
                .menuIndicator(.hidden)
                .buttonStyle(.borderless)
                .fixedSize()
                .accessibilityLabel("Role of \(member.shownName): \(member.role.label)")
            } else {
                Text(member.role.label).font(.orbitSubtext).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 8)
    }

    private func inviteRow(_ invite: AccountInvite) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 1) {
                Text(invite.email).font(.orbitControl).foregroundStyle(.primary)
                Text("\(invite.role.label) · \(TeamAccounts.expiry(invite.expiresAt, now: Date(), l10n: l10n))")
                    .font(.orbitLabel).foregroundStyle(.secondary)
            }
            .lineLimit(1)
            Spacer(minLength: 6)
            if manages, TeamAccounts.manages(team.role, invite.role) {
                Menu {
                    Button(l10n.t(OrbitL10n.Settings.teamInviteAgain)) { act { await again(invite) } }
                    if !TeamAccounts.expired(invite, now: Date()) {
                        Button("Withdraw", role: .destructive) { act { await model.accounts.revoke(invite) } }
                    }
                } label: {
                    Image(systemName: "ellipsis").frame(width: 32, height: 32).contentShape(Rectangle())
                }
                .menuStyle(.button)
                .menuIndicator(.hidden)
                .buttonStyle(.borderless)
                .fixedSize()
                .accessibilityLabel("Invitation of \(invite.email)")
            }
        }
        .padding(.vertical, 8)
    }

    /// The invitation there is, sent anew: its days start over.
    private func again(_ invite: AccountInvite) async -> String? {
        switch await model.accounts.invite(invite.email, role: invite.role) {
        case .success(let sent):
            unsent = sent.emailQueued ? nil : (invite.email, sent.link)
            copied = false
            if sent.emailQueued { model.showToast(l10n.t(OrbitL10n.Settings.teamInviteSentAgain), subtitle: invite.email) }
            return nil
        case .failure(let error):
            return error.message
        }
    }

    private func linkCard(_ sent: (email: String, link: String)) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Send this link yourself").font(.orbitControl.weight(.semibold))
            Text("Orbit couldn’t email \(sent.email), so nobody has it yet. It is shown only once, works for that address, and lasts 7 days.")
                .font(.orbitSubtext).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Text(sent.link).font(.orbitMonoFine).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
            Button(copied ? "Copied" : "Copy link") {
                PlatformPasteboard.copyString(sent.link)
                copied = true
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("copy-invite-link")
        }
        .teamCard()
    }

    private func act(_ write: @escaping () async -> String?) {
        busy = true
        Task {
            failure = await write()
            busy = false
        }
    }
}

private struct TeamNameField: View {
    @Environment(AppModel.self) private var model
    let team: AccountSummary
    @State private var name: String
    @State private var busy = false
    @State private var failure: String?

    init(team: AccountSummary) {
        self.team = team
        _name = State(initialValue: team.name)
    }

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        TeamBlock(title: "Team name", note: "The team’s colour comes from its name.") {
            HStack(spacing: 10) {
                TextField("Team name", text: $name).textFieldStyle(.roundedBorder).onSubmit(rename)
                Button("Rename", action: rename).buttonStyle(.bordered)
                    .disabled(busy || trimmed.isEmpty || trimmed.count > 80 || trimmed == team.name)
            }
            if let failure { Text(failure).font(.orbitLabel).foregroundStyle(.red) }
        }
    }

    private func rename() {
        guard !busy, !trimmed.isEmpty, trimmed.count <= 80, trimmed != team.name else { return }
        busy = true
        Task {
            failure = await model.accounts.rename(trimmed)
            busy = false
        }
    }
}

extension EnvironmentValues {
    /// On a phone's or an iPad's page under `teamAdminOnly`: its rows go off, and the page still scrolls. A list that
    /// is itself disabled there does not.
    @Entry var teamReadOnly = false
}

extension EnvironmentValues {
    /// What the reader may do on the machine page or engine page being drawn (`teamMachinePage`).
    @Entry var machineAccess = MachineAccess.personal
}

/// The form of a page that may be under `teamAdminOnly`.
struct TeamForm<Content: View>: View {
    @Environment(\.teamReadOnly) private var readOnly
    @ViewBuilder let content: Content

    var body: some View { Form { content.disabled(readOnly) } }
}

/// A page of the team's machines, keys or workspaces, for somebody who may read it and not change it: what it says stays in
/// sight, under who can change it, and nothing on it can be pressed.
private struct TeamAdminOnly: ViewModifier {
    @Environment(AppModel.self) private var model
    let close: (() -> Void)?
    var changes = AccountRole.admin

    func body(content: Content) -> some View {
        if let team = model.accounts.team, model.accounts.role < changes {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    Label(TeamAccounts.adminOnly(team.name), systemImage: "lock.fill")
                        .font(.orbitSubtext).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    if let close { Button("Close", action: close).keyboardShortcut(.cancelAction) }
                }
                .padding(.horizontal, 20).padding(.vertical, 10)
                .accessibilityIdentifier("team-admin-only")
                #if os(iOS)
                content.environment(\.teamReadOnly, true)
                #else
                content.disabled(true).scrollDisabled(false)
                #endif
            }
            #if os(iOS)
            .background(Color(uiColor: .systemGroupedBackground))
            #endif
        } else {
            content
        }
    }
}

extension View {
    /// `close` for a sheet, whose own way out goes off with the rest of it.
    func teamAdminOnly(close: (() -> Void)? = nil) -> some View { modifier(TeamAdminOnly(close: close)) }
    /// A team's pool: its members put keys and accounts of their own in, and only a viewer reads it with nothing to press.
    func teamMembersOnly() -> some View { modifier(TeamAdminOnly(close: nil, changes: .member)) }
}

/// A machine's page or an engine's page on it. In a team these are not an admin's alone: each member signs in on them for
/// themselves (docs/team-design.md §6.2), so the page draws what is the reader's to press and turns the rest off.
private struct TeamMachinePage: ViewModifier {
    @Environment(AppModel.self) private var model

    func body(content: Content) -> some View {
        content.environment(\.machineAccess, MachineAccess(teamRole: model.accounts.team?.role))
    }
}

/// Under the part of such a page that only an owner or admin changes, for everybody else.
struct TeamAdminOnlyNote: View {
    @Environment(AppModel.self) private var model
    @Environment(\.machineAccess) private var access

    var body: some View {
        if !access.manages, let team = model.accounts.team {
            Text(TeamAccounts.adminOnly(team.name))
        }
    }
}

extension View {
    func teamMachinePage() -> some View { modifier(TeamMachinePage()) }
}
