import SwiftUI
import OrbitKit

// The account a person is in, as every page shows it: the row at the top of a phone's or an iPad's drawer with the team's
// colour over it and the accounts it opens (on the Mac both are the sidebar's foot, `AccountFooter`), and the chip a page's
// header carries (docs/mocks/team-accounts, boards 1 to 3).

extension Color {
    private init(rgb: UInt32) {
        self.init(red: Double((rgb >> 16) & 0xFF) / 255, green: Double((rgb >> 8) & 0xFF) / 255, blue: Double(rgb & 0xFF) / 255)
    }

    private static let teamSolids = TeamAccounts.palette.map { Color(rgb: $0.solid) }
    private static let teamInks = TeamAccounts.palette.map { Color(light: Color(rgb: $0.solid), dark: Color(rgb: $0.onDark)) }

    /// A team's colour, from its name: the line over the drawer and the ground of its monogram.
    static func team(_ name: String) -> Color { teamSolids[TeamAccounts.colorIndex(name)] }
    /// The same as text, legible in both appearances.
    static func teamInk(_ name: String) -> Color { teamInks[TeamAccounts.colorIndex(name)] }
}

private extension AccountSummary {
    var ink: Color { isTeam ? .teamInk(name) : .accentColor }
    var wash: Color { (isTeam ? Color.team(name) : .accentColor).opacity(0.14) }
}

/// Which account: a round picture is you, a square with a letter is a team.
struct AccountMark: View {
    let account: AccountSummary
    var size: CGFloat = 32

    var body: some View {
        if account.isTeam {
            Text(TeamAccounts.monogram(account.name))
                .font(.orbitMark(size))
                .foregroundStyle(.white)
                .frame(width: size, height: size)
                .background(Color.team(account.name), in: RoundedRectangle(cornerRadius: size * 0.27, style: .continuous))
                .accessibilityHidden(true)
        } else {
            AccountAvatar(name: account.name, diameter: size, font: .orbitMark(size))
                .accessibilityHidden(true)
        }
    }
}

/// Another person of the team: round, as every person is. Only one's own picture can be read, so theirs is a letter.
struct MemberMark: View {
    let member: AccountMember
    var isYou = false
    var size: CGFloat = 26

    var body: some View {
        if isYou {
            AccountAvatar(name: member.shownName, diameter: size, font: .orbitMark(size))
        } else {
            Text(TeamAccounts.monogram(member.shownName))
                .font(.orbitMark(size))
                .foregroundStyle(Color.teamInk(member.shownName))
                .frame(width: size, height: size)
                .background(Color.team(member.shownName).opacity(0.18), in: Circle())
        }
    }
}

/// An account's name with its mark, on a wash of its colour.
struct AccountChip: View {
    let account: AccountSummary
    var framed = true

    var body: some View {
        HStack(spacing: 5) {
            AccountMark(account: account, size: 16)
            Text(account.name)
                .font(.orbitLabel.weight(.semibold))
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .foregroundStyle(account.ink)
        .padding(.leading, framed ? 3 : 0)
        .padding(.trailing, framed ? 8 : 0)
        .padding(.vertical, framed ? 3 : 0)
        .background(framed ? account.wash : .clear, in: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Account: \(account.name)")
    }
}

/// Its one view at its own width, up to `width`: a `maxWidth` frame would take all of it in a toolbar, name or no name.
private struct CappedWidth: Layout {
    let width: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let view = subviews.first else { return .zero }
        let room = min(width, view.sizeThatFits(.unspecified).width)
        return view.sizeThatFits(ProposedViewSize(width: room, height: proposal.height))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

/// The account a page is in, in its header. Nothing for a person in one account, who has only one it could be.
struct PageAccountChip: View {
    @Environment(AppModel.self) private var model
    var maxWidth: CGFloat = 120
    /// Where the header has no room for the name.
    var markOnly = false

    var body: some View {
        if model.accounts.several, let account = model.accounts.current {
            if markOnly {
                AccountMark(account: account, size: 22)
                    .accessibilityHidden(false)
                    .accessibilityLabel("Account: \(account.name)")
            } else {
                CappedWidth(width: maxWidth) { AccountChip(account: account) }
            }
        }
    }
}

/// The team's colour along the top of the drawer. A person's own account has none, so its absence means "just me".
struct TeamColorLine: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let team = model.accounts.team {
            Rectangle().fill(Color.team(team.name)).frame(height: 3).allowsHitTesting(false).accessibilityHidden(true)
        }
    }
}

#if os(iOS)
/// The row at the top of the drawer: whose account this is, and the way to the others. Somebody in
/// no team sees their name in it, and finds Create a team under it.
struct AccountSwitchRow: View {
    @Environment(AppModel.self) private var model
    /// A phone's drawer draws it as a card (board ⑪); an iPad's column as a row of its own.
    var card = false

    var body: some View {
        let accounts = model.accounts
        if let account = accounts.current {
            @Bindable var state = accounts
            Button { state.switching = true } label: { label(account, waiting: accounts.waitingElsewhere > 0) }
                .buttonStyle(.plain)
                .accessibilityLabel("Account: \(account.name), \(account.isTeam ? "team" : "personal")")
                .accessibilityHint(accounts.waitingElsewhere > 0 ? "Something is waiting on you in another account" : "")
                .accessibilityIdentifier("account-row")
                .popover(isPresented: $state.switching, arrowEdge: .top) { AccountSwitcher() }
        }
    }

    private func label(_ account: AccountSummary, waiting: Bool) -> some View {
        HStack(spacing: 10) {
            AccountMark(account: account, size: 32)
            VStack(alignment: .leading, spacing: 1) {
                Text(account.name).font(.orbitControl.weight(.semibold)).foregroundStyle(.primary)
                if model.accounts.several {
                    Text(account.isTeam ? TeamAccounts.subtitle(account) : "Personal")
                        .font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
            .lineLimit(1)
            Spacer(minLength: 4)
            if waiting { dot }
            Image(systemName: "chevron.down").font(.orbitMeta.weight(.semibold)).foregroundStyle(.tertiary)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, card ? 9 : 5)
        .background(card ? Color(uiColor: .secondarySystemGroupedBackground) : .clear, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay {
            if card {
                RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.secondary.opacity(0.2), lineWidth: 1)
            }
        }
        .contentShape(Rectangle())
    }

    private var dot: some View { Circle().fill(.orange).frame(width: 8, height: 8) }
}

/// Every account with what waits on the person in each: a sheet from the bottom of a phone, a popover on the row
/// of an iPad. Create a team and Waiting on you open in the same place.
struct AccountSwitcher: View {
    enum Page { case accounts, create, waiting }

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State var page = Page.accounts

    var body: some View {
        content
            .presentationDetents(page == .waiting ? [.large] : [.height(height), .large])
            .presentationDragIndicator(.visible)
            .presentationBackground(Color(uiColor: .systemBackground))
            .frame(minWidth: 320, minHeight: page == .waiting ? 480 : height)
            .task { await model.accounts.load() }
    }

    private var height: CGFloat {
        page == .create ? 330 : CGFloat(150 + 66 * model.accounts.all.count + (showsWaiting ? 50 : 0))
    }

    @ViewBuilder private var content: some View {
        switch page {
        case .accounts: ScrollView { list }
        case .create: CreateTeamForm { page = .accounts }
        case .waiting: WaitingOnYouView(back: { page = .accounts })
        }
    }

    /// Somebody in no team decides nothing outside their conversations, as before there were teams.
    private var showsWaiting: Bool { model.accounts.several }

    private var list: some View {
        let accounts = model.accounts
        return VStack(alignment: .leading, spacing: 2) {
            Text("Accounts").font(.headline).padding(.horizontal, 10).padding(.bottom, 8)
            ForEach(accounts.all) { account in
                row(account, current: account.id == accounts.current?.id)
            }
            Divider().padding(.vertical, 6)
            if showsWaiting {
                action("Waiting on you", count: accounts.waitingCount) { page = .waiting }
            }
            action("Create a team") { page = .create }
        }
        .padding(.horizontal, 10)
        .padding(.top, 26)
        .padding(.bottom, 12)
    }

    private func row(_ account: AccountSummary, current: Bool) -> some View {
        Button {
            dismiss()
            model.switchAccount(to: account)
        } label: {
            HStack(spacing: 12) {
                AccountMark(account: account, size: 32)
                VStack(alignment: .leading, spacing: 1) {
                    Text(account.name).font(.orbitControl).foregroundStyle(.primary)
                    Text(TeamAccounts.sheetSubtitle(account)).font(.orbitLabel).foregroundStyle(.secondary)
                }
                .lineLimit(1)
                Spacer(minLength: 4)
                if current {
                    Image(systemName: "checkmark").font(.orbitGlyph.weight(.semibold)).foregroundStyle(Color.accentColor)
                } else if account.waitingCount > 0 {
                    WaitingCount(count: account.waitingCount)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 9)
            .background(current ? Color.secondary.opacity(0.09) : .clear, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(current ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("account-\(account.slug ?? account.id)")
    }

    private func action(_ title: String, count: Int = 0, _ press: @escaping () -> Void) -> some View {
        Button(action: press) {
            HStack {
                Text(title).font(.orbitControl).foregroundStyle(Color.accentColor)
                Spacer(minLength: 4)
                if count > 0 { WaitingCount(count: count) }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

#else
/// The accounts' part of the menu at the sidebar's foot: the person's accounts, for somebody in more than one,
/// and what they can do about them. Somebody in no team has only Create a team.
@MainActor @OrbitMenuBuilder
func accountMenuSections(_ model: AppModel, open: @escaping (AccountForm) -> Void) -> [OrbitMenuNode] {
    let accounts = model.accounts
    if accounts.several {
        OrbitMenuSection {
            for account in accounts.all {
                let current = account.id == accounts.current?.id
                OrbitMenuAction(
                    account.name,
                    id: "account-\(account.id)",
                    subtitle: TeamAccounts.sheetSubtitle(account),
                    subtitleTone: .secondary,
                    icon: account.isTeam ? .team(account) : .avatar(photo: model.avatarImage, name: account.name, diameter: 32),
                    checked: current ? true : nil,
                    trailing: !current && account.waitingCount > 0 ? .waiting(account.waitingCount) : nil
                ) {
                    model.switchAccount(to: account)
                }
            }
        }
    }
    // No list, no rows: a server that keeps no accounts can create no team.
    if !accounts.all.isEmpty {
        OrbitMenuSection {
            if accounts.several {
                OrbitMenuAction(
                    "Waiting on you",
                    id: "waiting-on-you",
                    systemImage: "bell",
                    trailing: accounts.waitingCount > 0 ? .waiting(accounts.waitingCount) : nil
                ) {
                    open(.waiting)
                }
            }
            OrbitMenuAction("Create a team", id: "create-team", systemImage: "plus") {
                open(.createTeam)
            }
            for team in accounts.all.filter({ $0.isTeam && $0.role >= .admin }) {
                OrbitMenuAction("Manage \(team.name)…", id: "manage-\(team.id)", systemImage: "person.2") {
                    model.switchAccount(to: team)
                    model.openTeamSettings(.members)
                }
            }
        }
    }
}

/// What the account menu at the sidebar's foot opens.
enum AccountForm: String, Identifiable {
    case createTeam, waiting
    var id: String { rawValue }
}

/// That form, in a popover over the footer.
struct AccountFormPopover: View {
    @Environment(\.dismiss) private var dismiss
    let form: AccountForm

    var body: some View {
        Group {
            switch form {
            case .createTeam: CreateTeamForm { dismiss() }
            case .waiting: WaitingOnYouView()
            }
        }
        .frame(width: form == .waiting ? 440 : 320)
        .frame(maxHeight: 560)
    }
}
#endif

/// How many answers wait on the person, amber.
struct WaitingCount: View {
    let count: Int

    var body: some View {
        Text("\(count)")
            .font(.orbitLabel.weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(.orange)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(Color.orange.opacity(0.14), in: Capsule())
            .accessibilityLabel("\(count) waiting on you")
    }
}

/// Name a team and be its owner. The app opens it.
private struct CreateTeamForm: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let back: () -> Void
    @State private var name = ""
    @State private var busy = false
    @State private var failure: String?
    @FocusState private var focused: Bool

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Create a team").font(.headline)
            Text("A team has its own projects, workspaces and machines, beside your own account. Your own work stays yours, and nobody in the team can see it.")
                .font(.orbitSubtext).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            TextField("Team name", text: $name)
                .textFieldStyle(.roundedBorder)
                .focused($focused)
                .onSubmit(create)
                .accessibilityIdentifier("team-name")
            if let failure { Text(failure).font(.orbitLabel).foregroundStyle(.red) }
            HStack(spacing: 10) {
                Button("Cancel", action: back).buttonStyle(.bordered)
                Spacer()
                Button(action: create) {
                    if busy { ProgressView().controlSize(.small) } else { Text("Create team") }
                }
                .buttonStyle(.borderedProminent)
                .disabled(trimmed.isEmpty || trimmed.count > 80 || busy)
            }
        }
        .padding(20)
        .padding(.top, 6)
        .frame(maxHeight: .infinity, alignment: .top)
        .onAppear { focused = true }
    }

    private func create() {
        guard !trimmed.isEmpty, trimmed.count <= 80, !busy else { return }
        busy = true
        failure = nil
        Task {
            switch await model.accounts.createTeam(trimmed) {
            case .success(let team):
                dismiss()
                model.switchAccount(to: team)
                model.openTeamSettings(.members)
            case .failure(let error):
                failure = error.message
                busy = false
            }
        }
    }
}

/// What waits on the person that has no conversation of theirs to be answered in: may the team push under their name,
/// the cards of work they answer for and do not see, and the requests to take work out of the team. Under them, the other accounts with something waiting
/// (boards ⑩ and ㉗).
struct WaitingOnYouView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// To the accounts it was opened from; the Mac's stand alone.
    var back: (() -> Void)?

    var body: some View {
        let accounts = model.accounts
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                if let back {
                    Button(action: back) { Image(systemName: "chevron.left") }
                        .buttonStyle(.plain).foregroundStyle(Color.accentColor).accessibilityLabel("Accounts")
                }
                Text("Waiting on you").font(.headline)
                Spacer()
                PageAccountChip()
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 16)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let team = accounts.team, accounts.pushAsMe?.ask == true { PushAsMeCard(team: team) }
                    ForEach(accounts.waitingOutOfSight) { WaitingApprovalCard(card: $0) }
                    ForEach(accounts.moveRequests) { MoveRequestCard(request: $0) }
                    if accounts.waitingCount == 0 {
                        Text("Nothing here\(accounts.current.map { " in \($0.name)" } ?? "") outside your conversations")
                            .font(.orbitSubtext).foregroundStyle(.secondary)
                    }
                    elsewhere
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .task { await accounts.loadTeam() }
    }

    @ViewBuilder private var elsewhere: some View {
        let accounts = model.accounts
        if let line = TeamAccounts.waitingElsewhere(accounts.all, current: accounts.current) {
            Text(line).font(.orbitSubtext).foregroundStyle(.secondary).padding(.top, 4)
            ForEach(TeamAccounts.others(accounts.all, current: accounts.current).filter { $0.waitingCount > 0 }) { account in
                HStack {
                    AccountChip(account: account)
                    WaitingCount(count: account.waitingCount)
                    Spacer()
                    Button("Open") {
                        dismiss()
                        model.switchAccount(to: account)
                    }
                    .buttonStyle(.bordered)
                }
            }
        }
    }
}

/// May this team push to GitHub under my name (board ㉗): asked in the team it is about, once, and only while an answer
/// would change something. Until it is answered nothing waits for it: landings open pull requests.
struct PushAsMeCard: View {
    @Environment(AppModel.self) private var model
    let team: AccountSummary
    @State private var busy = false
    @State private var failure: String?

    private typealias Copy = TeamAccounts.PushAsMeCopy

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(Copy.question(team.name)).font(.headline).fixedSize(horizontal: false, vertical: true)
            Text(Copy.lead)
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Copy.points(team.name), id: \.self) { point in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("•")
                        Text(point).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            Text(Copy.changeLater(team.name)).foregroundStyle(.secondary)
            if let failure { Text(failure).foregroundStyle(.red) }
            HStack(spacing: 10) {
                Spacer()
                Button(Copy.refuse) { answer(.refused) }.buttonStyle(.bordered)
                Button(Copy.allow) { answer(.allowed) }.buttonStyle(.borderedProminent)
            }
            .disabled(busy)
        }
        .font(.orbitSubtext)
        .teamCard()
    }

    private func answer(_ answer: PushAsMeAnswer) {
        busy = true
        Task {
            failure = await model.accounts.answerPushAsMe(answer)
            busy = false
        }
    }
}

/// A card of work the reader answers for in a conversation they do not see: what is asked, and yes or no.
private struct WaitingApprovalCard: View {
    @Environment(AppModel.self) private var model
    let card: WaitingApproval
    @State private var busy = false
    @State private var failure: String?

    var body: some View {
        let call = ToolCallPreview.make(toolName: card.approval.toolName, input: card.approval.input, translation: nil)
        VStack(alignment: .leading, spacing: 10) {
            Text(call.heading).font(.headline).fixedSize(horizontal: false, vertical: true)
            Text(asked).foregroundStyle(.secondary)
            ToolCallBodyView(preview: call)
            if let failure { Text(failure).foregroundStyle(.red) }
            HStack(spacing: 10) {
                Spacer()
                Button("Decline") { decide(.deny) }.buttonStyle(.bordered)
                Button("Allow") { decide(.allow) }.buttonStyle(.borderedProminent)
            }
            .disabled(busy)
        }
        .font(.orbitSubtext)
        .teamCard()
    }

    private var asked: String {
        let name = model.accounts.reader(model.user)?.name(card.requestedById)
        return "Asked in a private session\(name.map { " of \($0 == "you" ? "yours" : $0)" } ?? ""). You answer for this work."
    }

    private func decide(_ behavior: ApprovalBehavior) {
        busy = true
        PlatformHaptics.tap()
        Task {
            failure = await model.accounts.decide(card, ApprovalDecisionRequest(behavior: behavior))
            busy = false
        }
    }
}

/// Taking a task out of the team: an Owner or Admin sees who asks and not what is in it (board ⑥, note 9).
private struct MoveRequestCard: View {
    @Environment(AppModel.self) private var model
    let request: MoveRequest
    @State private var busy = false
    @State private var failure: String?

    var body: some View {
        if let reader = model.accounts.reader(model.user) {
            VStack(alignment: .leading, spacing: 10) {
                Text(TeamAccounts.asksToMoveOut(request, reader: reader)).font(.headline).fixedSize(horizontal: false, vertical: true)
                Text(TeamAccounts.moveOutDetail).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                if let failure { Text(failure).foregroundStyle(.red) }
                HStack(spacing: 10) {
                    Spacer()
                    Button("Decline") { decide(approve: false) }.buttonStyle(.bordered)
                    Button("Approve") { decide(approve: true) }.buttonStyle(.borderedProminent)
                }
                .disabled(busy)
            }
            .font(.orbitSubtext)
            .teamCard()
        }
    }

    private func decide(approve: Bool) {
        busy = true
        PlatformHaptics.tap()
        Task {
            failure = await model.accounts.decide(request, approve: approve)
            busy = false
        }
    }
}

extension View {
    /// A bordered card on a team's pages.
    func teamCard() -> some View {
        padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.secondary.opacity(0.25), lineWidth: 1))
    }
}

/// The invitation a link opened (boards ㉓ and ㉔): signed in it is accepted here, signed out it waits for the sign-in.
struct TeamInviteSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let invite: TeamInviteLink
    @State private var busy = false
    @State private var failure: String?
    @State private var refusal: (title: String, body: String)?
    /// It was sent to an address other than the one signed in.
    @State private var isAnothers = false

    private typealias Copy = TeamAccounts.InviteCopy

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: refusal == nil ? "person.2.fill" : "envelope.badge.shield.half.filled")
                .font(.orbitHeroGlyph).foregroundStyle(Color.accentColor).padding(.top, 12)
            Text(refusal?.title ?? Copy.title).font(.title2.weight(.semibold)).multilineTextAlignment(.center)
            Text(refusal?.body ?? Copy.body(email: model.user?.email))
                .font(.orbitProse).foregroundStyle(.secondary).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            if let failure { Text(failure).font(.orbitLabel).foregroundStyle(.red).multilineTextAlignment(.center) }
            if refusal == nil {
                Button(action: join) {
                    Group { if busy { ProgressView().controlSize(.small) } else { Text(Copy.join) } }.approvalActionLabel()
                }
                .buttonStyle(.borderedProminent).disabled(busy)
            }
            if isAnothers {
                Button(action: useAnotherAccount) { Text(Copy.useAnotherAccount).approvalActionLabel() }
                    .buttonStyle(.borderedProminent)
            }
            Button { dismiss() } label: { Text(refusal == nil || isAnothers ? Copy.notNow : "Close").approvalActionLabel() }
                .buttonStyle(.bordered).disabled(busy)
        }
        .controlSize(.large)
        .padding(24)
        #if os(macOS)
        .frame(width: 420)
        #else
        .presentationDetents([.medium, .large])
        .presentationBackground(Color(uiColor: .systemBackground))
        #endif
    }

    private func join() {
        busy = true
        failure = nil
        Task {
            if let error = await model.acceptInvite(invite.token) {
                refusal = Copy.refusal(error)
                isAnothers = APIClient.refusalCode(error) == "TEAM_INVITE_OTHER_EMAIL"
                if refusal == nil { failure = APIClient.failureReason(error) }
                busy = false
            } else {
                dismiss()
            }
        }
    }

    /// Out to the sign-in with the invitation kept: it opens again once somebody is in.
    private func useAnotherAccount() {
        model.logout()
        model.teamInvite = invite
    }
}

extension View {
    /// What an account puts over the whole app, outside the shell that is rebuilt with each change of account.
    func accountSheets(_ model: AppModel) -> some View {
        @Bindable var model = model
        return sheet(item: $model.teamInvite) { TeamInviteSheet(invite: $0) }
    }
}
