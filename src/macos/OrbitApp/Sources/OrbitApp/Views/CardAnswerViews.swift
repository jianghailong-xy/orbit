import SwiftUI
import OrbitKit

// A card in a team waits for one person, and everybody else who sees it sees whose answer that is with its buttons off
// (docs/mocks/team-accounts, board 5 ㉑). None of it draws in a person's own account, where every card is theirs.

/// Whose answer a card waits for, where it is not the reader's.
struct CardAnswerer: Equatable {
    let said: String
    let waitingOn: String
    let person: AccountMember?
}

extension EnvironmentValues {
    @Entry var cardAnswerer: CardAnswerer? = nil
    /// Set in a review, whose footer then holds the handover link with the buttons.
    @Entry var cardHandOver: EquatableAction<WorkRef>? = nil
    /// The work the cards in a conversation are about, for the line that says who will see what they create.
    @Entry var cardWork: WorkRef? = nil
}

/// A card's buttons: the reader's to press, or off under whose answer the card waits for.
struct CardAnswer<Content: View>: View {
    @Environment(\.cardAnswerer) private var answerer
    @Environment(\.cardWork) private var work
    @Environment(\.cardHandOver) private var handOver
    @ViewBuilder let content: Content

    var body: some View {
        if let answerer {
            VStack(alignment: .leading, spacing: 10) {
                AnswersToStrip(answerer: answerer)
                content.disabled(true).environment(\.cardAnswerer, nil)
                if let handOver, let work { HandOverLink { handOver(work) } }
            }
        } else {
            content
        }
    }
}

struct AnswersToStrip: View {
    let answerer: CardAnswerer

    var body: some View {
        HStack(spacing: 8) {
            if let person = answerer.person { MemberMark(member: person, size: 20) }
            Text(answerer.said).fixedSize(horizontal: false, vertical: true)
        }
        .font(.orbitLabel)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 10).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.secondary.opacity(0.10), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("card-answers-to")
    }
}

private struct HandOverLink: View {
    let action: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Button(TeamAccounts.handOver, action: action)
                .buttonStyle(.plain)
                .font(.orbitSubtext.weight(.medium))
                .foregroundStyle(Color.accentColor)
                .accessibilityIdentifier("card-hand-over")
            Text(TeamAccounts.handOverCaption).font(.orbitMeta).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Says who answers a card, and under it lets an Admin put somebody else in charge, who then decides in their own name.
private struct AnsweredBy: ViewModifier {
    @Environment(AppModel.self) private var model: AppModel?
    @Environment(\.inApprovalReview) private var inReview
    let decider: CardDecider?
    let byTurn: Bool
    let work: WorkRef?
    @State private var handing: WorkRef?

    func body(content: Content) -> some View {
        let reader = model?.accounts.reader(model?.user)
        if let decider, let model, let said = TeamAccounts.answersTo(decider, byTurn: byTurn, reader: reader) {
            let handsOver = !byTurn && !decider.admins
                && TeamAccounts.handsOver(role: model.accounts.role, standing: work?.standing, reader: reader)
            VStack(alignment: .leading, spacing: 6) {
                content
                    .environment(\.cardAnswerer, CardAnswerer(
                        said: said, waitingOn: TeamAccounts.waitingOn(decider, reader: reader),
                        person: decider.admins ? nil : reader?.members?.member(decider.userId)))
                    .environment(\.cardHandOver, handsOver && inReview ? EquatableAction(id: work?.id) { handing = $0 } : nil)
                if handsOver, !inReview, let work { HandOverLink { handing = work }.padding(.horizontal, 4) }
            }
            .environment(\.cardWork, work)
            .sheet(item: $handing) { HandOverSheet(work: $0) }
        } else {
            content.environment(\.cardWork, work)
        }
    }
}

extension View {
    /// Whose answer the card is. A card about work answers to the person in charge of it, and the engine's own to the
    /// member whose turn it is (`byTurn`), which being in charge does not change.
    func answeredBy(_ decider: CardDecider?, byTurn: Bool = false, work: WorkRef?) -> some View {
        modifier(AnsweredBy(decider: decider, byTurn: byTurn, work: work))
    }
}

/// For a card that says nothing of who decides: whoever is in charge of the work it is about.
struct AnsweredByWhoeverIsInCharge: ViewModifier {
    @Environment(AppModel.self) private var model: AppModel?
    let work: WorkRef?
    /// Off for a card that says who answers itself.
    var applies = true

    func body(content: Content) -> some View {
        content.answeredBy(!applies ? nil : model.flatMap {
            TeamAccounts.decider(of: work?.standing, role: $0.accounts.role, reader: $0.accounts.reader($0.user))
        }, work: work)
    }
}

/// Where what a card creates goes (⑬): the account, who will see it, who it answers to and whose machine it uses. Said to
/// a person in more than one account.
struct CardWhereLine: View {
    @Environment(AppModel.self) private var model: AppModel?
    @Environment(\.cardWork) private var work
    var decider: CardDecider?
    var intoProject = false

    var body: some View {
        if let model, model.accounts.several, let account = model.accounts.current {
            let line = TeamAccounts.whereLine(account: account, visibility: work?.standing.visibility, intoProject: intoProject,
                                              decider: decider, reader: model.accounts.reader(model.user))
            VStack(alignment: .leading, spacing: 5) {
                AccountChip(account: account)
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    if line.locked { Image(systemName: "lock.fill").font(.orbitMeta).accessibilityHidden(true) }
                    Text(line.text).fixedSize(horizontal: false, vertical: true)
                }
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("card-where")
        }
    }
}

/// Who decides from now on, chosen among the members who work in the team.
struct HandOverSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let work: WorkRef
    @State private var chosen: String?
    @State private var busy = false
    @State private var failure: String?

    var body: some View {
        let reader = model.accounts.reader(model.user)
        NavigationStack {
            Form {
                Section {
                    ForEach(TeamAccounts.successors(work.standing, reader: reader), id: \.userId) { member in
                        Button { chosen = member.userId } label: { row(member, isYou: reader?.isYou(member.userId) == true) }
                            .buttonStyle(.plain)
                    }
                } header: {
                    Text(TeamAccounts.handOverLead(work, reader: reader))
                        .font(.orbitProse).foregroundStyle(Color.secondary).textCase(nil)
                        .padding(.bottom, 6)
                }
                if let failure { Text(failure).font(.orbitLabel).foregroundStyle(.red) }
            }
            .formStyle(.grouped)
            .navigationTitle(TeamAccounts.handOverTitle)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(TeamAccounts.putInCharge, action: save).disabled(chosen == nil || busy)
                }
            }
        }
        #if os(macOS)
        .frame(width: 420, height: 380)
        #else
        .presentationDetents([.medium, .large])
        .presentationBackground(Color(uiColor: .systemGroupedBackground))
        #endif
    }

    private func row(_ member: AccountMember, isYou: Bool) -> some View {
        HStack(spacing: 10) {
            MemberMark(member: member, isYou: isYou)
            Text(isYou ? "\(member.shownName) (you)" : member.shownName).font(.orbitControl)
            Spacer(minLength: 8)
            if chosen == member.userId { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(chosen == member.userId ? [.isSelected] : [])
    }

    private func save() {
        guard let member = model.accounts.members?.member(chosen) else { return }
        busy = true
        Task {
            failure = await model.changeWork { await $0.putInCharge(work, member) }
            busy = false
            if failure == nil { dismiss() }
        }
    }
}
