import SwiftUI
import OrbitKit

// Who sees a session or a task in a team (docs/mocks/team-accounts, boards 4 and 5): the lock in its title, the sheet the
// title opens, and the same choice for a session about to start. Nothing of it draws in a person's own account.

#if os(iOS)
/// A phone's session title, in the navigation bar's middle: the lock says the session is private, and a tap opens who can
/// see it (⑳). A person's own account keeps that place for the question the screen answers.
struct SessionTitleButton: View {
    let session: Session
    let width: CGFloat
    let open: (WorkRef) -> Void

    var body: some View {
        if let work = WorkRef(session) {
            let locked = work.standing.visibility == .onlyMe
            let title = SessionHeader.title(for: session, fallbackAgent: session.agent?.name)
            Button { open(work) } label: {
                HStack(spacing: 5) {
                    if locked { Image(systemName: "lock.fill").font(.orbitMeta) }
                    Text(title).font(.headline).lineLimit(1).truncationMode(.tail)
                }
                .foregroundStyle(.primary)
                .frame(maxWidth: width)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(title), \(locked ? "only you see it" : "shared with the team")")
            .accessibilityHint(TeamAccounts.whoCanSeeSession)
            .accessibilityIdentifier("session-audience")
        }
    }
}
#endif

/// The same beside the title where there is room for its word (⑯): the Mac's header and the iPad's, and a task's page.
struct SessionAudienceButton: View {
    let work: WorkRef?
    let page: WorkKind
    let open: (WorkRef) -> Void

    init(session: Session, open: @escaping (WorkRef) -> Void) {
        (work, page, self.open) = (WorkRef(session), .session, open)
    }

    init(task: TaskItem, open: @escaping (WorkRef) -> Void) {
        (work, page, self.open) = (WorkRef(task), .task, open)
    }

    var body: some View {
        if let work {
            Button { open(work) } label: {
                HStack(spacing: 4) {
                    AudienceLabel(visibility: work.standing.visibility)
                    Image(systemName: "chevron.down").font(.orbitMicro.weight(.semibold))
                }
                .font(.orbitLabel.weight(.medium))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background(Color.secondary.opacity(0.12), in: Capsule())
                .fixedSize()
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityHint(TeamAccounts.whoCanSee(page))
            .accessibilityIdentifier("\(page.rawValue)-audience")
        }
    }
}

/// "Only me" with its lock, or "Team".
struct AudienceLabel: View {
    let visibility: WorkVisibility

    var body: some View {
        HStack(spacing: 4) {
            if visibility == .onlyMe { Image(systemName: "lock.fill").font(.orbitMeta) }
            Text(visibility == .onlyMe ? TeamAccounts.onlyMe : WorkScope.team.label)
        }
    }
}

/// Who can see a session or a task: it names what is shared and with how many before the button does it (⑳). The way back is here
/// too, and says what it cannot undo.
struct SessionAudienceSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let opened: WorkRef
    let page: WorkKind
    private let read: @MainActor (AppModel) -> WorkRef?
    @State private var busy = false
    @State private var failure: String?
    @State private var handing: WorkRef?

    init(sessionID: String, opened: WorkRef) {
        (self.opened, page, read) = (opened, .session, { $0.work(of: sessionID) })
    }

    init(taskID: String, opened: WorkRef) {
        (self.opened, page, read) = (opened, .task, { $0.tasks?.detail.flatMap { $0.id == taskID ? WorkRef($0) : nil } })
    }

    /// As the page says now: somebody else may change it while this is open.
    private var work: WorkRef { read(model) ?? opened }

    var body: some View {
        let reader = model.accounts.reader(model.user)
        let role = model.accounts.role
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text(TeamAccounts.whoCanSee(page)).font(.headline)
                Spacer(minLength: 8)
                #if os(macOS)
                Button("Close", systemImage: "xmark") { dismiss() }
                    .labelStyle(.iconOnly).buttonStyle(.borderless).keyboardShortcut(.cancelAction)
                #endif
            }
            if let team = model.accounts.team {
                let isPrivate = work.standing.visibility == .onlyMe
                VStack(spacing: 4) {
                    row(TeamAccounts.onlyMe, TeamAccounts.onlyMeDetail, chosen: isPrivate) {
                        AccountAvatar(name: model.user?.name ?? model.user?.email ?? "", diameter: 32, font: .orbitMark(32))
                    }
                    row(team.name, page == .session ? TeamAccounts.teamSees(members: team.memberCount, messages: nil)
                            : TeamAccounts.teamSees(members: team.memberCount, under: work.kind), chosen: !isPrivate) {
                        AccountMark(account: team, size: 32)
                    }
                }
                if TeamAccounts.shares(role: role, standing: work.standing, reader: reader) {
                    note(isPrivate ? TeamAccounts.sharingNote(work, on: page) : TeamAccounts.privateNote(work, on: page, team: team.name))
                    if let failure { Text(failure).font(.orbitLabel).foregroundStyle(.red) }
                    Button { change(to: isPrivate ? .team : .onlyMe) } label: {
                        Text(isPrivate ? TeamAccounts.share(with: team.name) : TeamAccounts.makePrivate)
                            .font(.orbitControl.weight(.semibold)).frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(busy)
                    .accessibilityIdentifier("session-audience-change")
                } else {
                    TeamRowLine(standing: work.standing).environment(\.workScope, .team)
                    note(TeamAccounts.onlyInChargeShares)
                }
                if TeamAccounts.handsOver(role: role, standing: work.standing, reader: reader) {
                    Button(TeamAccounts.handOver) { handing = work }
                        .buttonStyle(.plain)
                        .font(.orbitSubtext.weight(.medium))
                        .foregroundStyle(Color.accentColor)
                        .accessibilityIdentifier("session-hand-over")
                }
            }
        }
        .padding(20)
        .frame(maxHeight: .infinity, alignment: .top)
        .sheet(item: $handing) { HandOverSheet(work: $0) }
        #if os(macOS)
        .frame(width: 400)
        .fixedSize(horizontal: false, vertical: true)
        #else
        .padding(.top, 8)
        .presentationDetents([.medium])
        .presentationDragIndicator(.visible)
        .presentationBackground(Color(uiColor: .systemBackground))
        #endif
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.orbitSubtext).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
    }

    private func row(_ title: String, _ detail: String, chosen: Bool, @ViewBuilder mark: () -> some View) -> some View {
        HStack(spacing: 12) {
            mark()
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.orbitControl.weight(.medium))
                Text(detail).font(.orbitLabel).foregroundStyle(.secondary)
            }
            .lineLimit(1)
            Spacer(minLength: 8)
            if chosen { Image(systemName: "checkmark").font(.orbitControl.weight(.semibold)).foregroundStyle(Color.accentColor) }
        }
        .padding(.horizontal, 10).padding(.vertical, 9)
        .background(chosen ? Color.secondary.opacity(0.10) : .clear, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(chosen ? [.isSelected] : [])
    }

    private func change(to visibility: WorkVisibility) {
        busy = true
        let work = work
        Task {
            failure = await model.changeWork { await $0.setVisibility(work, visibility) }
            busy = false
            if failure == nil { dismiss() }
        }
    }
}

/// Who will see the session a draft starts, changed here before it starts.
struct NewSessionAudience: View {
    @Environment(AppModel.self) private var model
    let draft: ConsoleModel

    var body: some View {
        let accounts = model.accounts
        if let team = accounts.team, accounts.role > .viewer {
            let shown = draft.draftVisibility ?? accounts.visibilityDefault ?? .onlyMe
            VStack(spacing: 6) {
                Menu {
                    Picker("Who sees this session", selection: Binding(get: { shown }, set: { draft.draftVisibility = $0 })) {
                        ForEach([WorkVisibility.onlyMe, .team], id: \.self) { AudienceLabel(visibility: $0).tag($0) }
                    }
                    .pickerStyle(.inline)
                } label: {
                    HStack(spacing: 4) {
                        AudienceLabel(visibility: shown)
                        Image(systemName: "chevron.down").font(.orbitMicro.weight(.semibold))
                    }
                    .font(.orbitLabel.weight(.medium))
                }
                .menuStyle(.button)
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .fixedSize()
                .accessibilityLabel("Who sees this session")
                .accessibilityIdentifier("new-session-audience")
                Text(TeamAccounts.newSession(shown, team: team.name))
                    .font(.orbitLabel).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
            .task { if accounts.visibilityDefault == nil { await accounts.loadVisibilityDefault() } }
            .onChange(of: model.sharesNextDraft, initial: true) { _, shares in
                guard shares else { return }
                draft.draftVisibility = .team
                model.sharesNextDraft = false
            }
        }
    }
}

/// In the composer's place for a viewer, who writes to no agent.
struct ViewerComposer: View {
    let team: AccountSummary

    var body: some View {
        Text(TeamAccounts.viewsOnly(team.name))
            .font(.orbitSubtext)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 16).padding(.vertical, 14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .composerBandCard(cornerRadius: 24)
            .accessibilityIdentifier("viewer-composer")
    }
}
