import SwiftUI
import OrbitKit

/// Teams, on the page of a machine of one's own (docs/mocks/team-accounts, board 8): a row for each team its person is in,
/// saying what the machine does for it. Every sentence is the server's.
struct RunnerTeamsSection: View {
    let runnerID: String
    let answer: RunnerTeamsAnswer
    let runners: RunnersModel
    /// The machine page's row width (A26), set on its Form.
    @Environment(\.machineFormMinWidth) private var machineFormMinWidth

    var body: some View {
        Section {
            ForEach(answer.teams) { team in
                RunnerTeamRow(team: team, card: answer.card) { opened in
                    await runners.setTeam(runnerID, team: team.id, opened: opened)
                }
            }
        } header: {
            RunnerSectionHeader(RunnerPageCopy.RUNNER_TEAMS)
        }
        .modifier(MachineFormColumn(minWidth: machineFormMinWidth))
    }
}

/// A team, which opens the card.
private struct RunnerTeamRow: View {
    let team: RunnerTeamView
    let card: RunnerTeamsAnswer.Card
    let change: (Bool?) async -> String?
    @Environment(AppModel.self) private var model
    @State private var showing = false

    var body: some View {
        Button { showing = true } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(team.name)
                    Text(team.line)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(Color.secondary)
                }
                Spacer(minLength: 8)
                RunnerChevron()
            }
            .foregroundStyle(Color.primary)
            .contentShape(Rectangle())
        }
        .runnerRowButtonStyle()
        .accessibilityIdentifier("runner-team")
        .sheet(isPresented: $showing) {
            RunnerTeamSheet(team: team, card: card, change: change)
                #if os(iOS)
                .preferredColorScheme(model.preferredColorScheme)
                #endif
        }
    }
}

/// The card that adds the machine to a team, opens it to the rest of the team and takes it back.
struct RunnerTeamSheet: View {
    /// As it was when the card opened: what a press changes shows on the row, not on a card on its way out.
    @State private var team: RunnerTeamView
    let card: RunnerTeamsAnswer.Card
    /// Adds the machine, or opens it or closes it; nil takes it back. Answers why it did not go through.
    let change: (Bool?) async -> String?

    @Environment(\.dismiss) private var dismiss
    @State private var opened: Bool
    @State private var saving = false
    @State private var failure: String?
    #if os(iOS)
    @State private var contentHeight: CGFloat = 460
    @State private var detent: PresentationDetent = .height(460)

    private var fitted: PresentationDetent { .height(contentHeight) }
    #endif

    init(team: RunnerTeamView, card: RunnerTeamsAnswer.Card, change: @escaping (Bool?) async -> String?) {
        _team = State(initialValue: team)
        self.card = card
        self.change = change
        _opened = State(initialValue: team.opened)
    }

    private var added: Bool { team.addedAt != nil }
    private var title: String { added ? team.name : RunnerPageCopy.runnerTeamAddTitle(team: team.name) }
    private var confirm: String { added ? RunnerPageCopy.RUNNER_TEAM_SAVE : RunnerPageCopy.RUNNER_TEAM_ADD }
    private var unchanged: Bool { added && opened == team.opened }

    var body: some View {
        #if os(iOS)
        ScrollView {
            VStack(spacing: 18) {
                header
                words
                actions
            }
            .padding(20)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .presentationDetents([fitted, .large], selection: $detent)
        .presentationDragIndicator(.visible)
        .onChange(of: fitted) { _, now in
            if detent != .large { detent = now }
        }
        .interactiveDismissDisabled(saving)
        .disabled(saving)
        #else
        VStack(alignment: .leading, spacing: 14) {
            Text(title).font(.orbitHeader)
            words
            actions
        }
        .padding(20)
        .frame(width: 460)
        .disabled(saving)
        #endif
    }

    /// What it means, the switch in a box of its own, and what taking the machine back does.
    private var words: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(card.files)
            if !opened {
                Text(card.own).foregroundStyle(Color.secondary)
            }
            Toggle(isOn: $opened) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(card.open).fontWeight(.medium)
                    Text(card.openHint)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(Color.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .toggleStyle(.switch)
            .padding(14)
            .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            Text(card.takeBack).foregroundStyle(Color.secondary)
            if let failure {
                Text(failure).foregroundStyle(RunnerInk.red)
            }
        }
        .font(.orbitControl)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    #if os(iOS)
    private var header: some View {
        ZStack {
            Text(title)
                .font(.headline)
                .padding(.horizontal, 44)
            HStack {
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "xmark")
                        .font(.orbitListSubtitle.weight(.semibold))
                        .foregroundStyle(Color.primary)
                        .frame(width: 32, height: 32)
                        .background(Color.primary.opacity(0.08), in: Circle())
                        .frame(width: 44, height: 44)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Cancel")
            }
        }
    }

    private var actions: some View {
        VStack(spacing: 6) {
            Button(confirm) { press(opened) }
                .buttonStyle(RunnerTeamConfirmStyle(faded: unchanged || saving))
                .disabled(unchanged)
            if added {
                Button(RunnerPageCopy.RUNNER_TEAM_TAKE_BACK, role: .destructive) { press(nil) }
                    .frame(minHeight: 44)
            }
        }
    }
    #else
    private var actions: some View {
        HStack {
            if added {
                Button(RunnerPageCopy.RUNNER_TEAM_TAKE_BACK) { press(nil) }
                    .buttonStyle(MacWebButtonStyle(kind: .danger))
            }
            Spacer()
            Button("Cancel") { dismiss() }
                .buttonStyle(MacWebButtonStyle())
                .keyboardShortcut(.cancelAction)
            Button(confirm) { press(opened) }
                .buttonStyle(MacWebButtonStyle(kind: .primary))
                .keyboardShortcut(.defaultAction)
                .disabled(unchanged)
        }
    }
    #endif

    private func press(_ to: Bool?) {
        saving = true
        Task {
            failure = await change(to)
            saving = false
            if failure == nil { dismiss() }
        }
    }
}

#if os(iOS)
/// The card's main button, at 45% while there is nothing to save. The system's disabled capsule is black on a dark sheet,
/// and its words cannot be read there (`RunNowButtonStyle` is drawn the same way).
private struct RunnerTeamConfirmStyle: ButtonStyle {
    let faded: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .fontWeight(.semibold)
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(Color.accentColor, in: Capsule())
            .opacity(faded ? 0.45 : configuration.isPressed ? 0.75 : 1)
            .contentShape(Capsule())
    }
}
#endif
