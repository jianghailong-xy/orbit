import SwiftUI
import OrbitKit

// A team's lists: Mine or Team under the title, and what a row says of who sees it and who is in charge
// (docs/mocks/team-accounts, boards 4 and 5). All of it draws nothing in a person's own account.

extension EnvironmentValues {
    /// Whose work the list a row is in shows: it decides what the row's line says.
    @Entry var workScope: WorkScope = .mine
}

/// Mine | Team under a list's title, with how many each holds where that is known.
struct WorkScopeBar: View {
    @Environment(AppModel.self) private var model
    let scope: WorkScope
    var mine: Int?
    var team: Int?
    let select: (WorkScope) -> Void

    var body: some View {
        if model.accounts.team != nil {
            #if os(iOS)
            Picker("Whose work", selection: Binding(get: { scope }, set: select)) {
                ForEach(WorkScope.allCases, id: \.self) { each in
                    Text(count(each).map { "\(each.label) \($0.formatted())" } ?? each.label).tag(each)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .accessibilityIdentifier("work-scope")
            #else
            MacSegmented(options: WorkScope.allCases.map { .init(value: $0, label: $0.label, count: count($0)) },
                         selection: scope, select: select)
                .fixedSize()
                .accessibilityIdentifier("work-scope")
            #endif
        }
    }

    private func count(_ scope: WorkScope) -> Int? { scope == .mine ? mine : team }
}

/// The line under a row's title: the lock and who sees it, or who is in charge, then the row's state; and in amber
/// under it, what waits on the reader.
struct TeamRowLine: View {
    @Environment(AppModel.self) private var model: AppModel?
    @Environment(\.workScope) private var scope
    let standing: WorkStanding?
    var status: String?
    var waiting: String?

    var body: some View {
        if let standing, let model, let reader = model.accounts.reader(model.user) {
            let line = TeamAccounts.rowLine(standing, scope: scope, reader: reader, status: status, waiting: waiting)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    if line.locked { Image(systemName: "lock.fill").font(.orbitMeta).accessibilityHidden(true) }
                    Text(line.text)
                }
                .foregroundStyle(Color.secondary)
                if let ask = line.waitsOnYou {
                    Text(ask).fontWeight(.medium).foregroundStyle(.orange)
                }
            }
            .font(.orbitListSubtitle)
            .lineLimit(1)
        }
    }
}

/// The person in charge, at the end of a row.
struct TeamRowMark: View {
    @Environment(AppModel.self) private var model: AppModel?
    let standing: WorkStanding?
    var size: CGFloat = 26

    var body: some View {
        if let standing, let model, let reader = model.accounts.reader(model.user),
           let member = TeamAccounts.rowPerson(standing, reader: reader) {
            let you = reader.isYou(member.userId)
            MemberMark(member: member, isYou: you, size: size)
                .orbitTooltip("In charge: \(you ? "you" : member.shownName)", delay: OrbitTooltipDefaults.textDelay)
                .accessibilityLabel("In charge: \(you ? "you" : member.shownName)")
        }
    }
}

/// A row with the person in charge at its end. The row's own shape is unchanged where nobody is.
struct TeamRow<Content: View>: View {
    let standing: WorkStanding?
    @ViewBuilder let content: Content

    var body: some View {
        HStack(spacing: 10) {
            content
            TeamRowMark(standing: standing)
        }
    }
}
