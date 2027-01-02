import SwiftUI
import OrbitKit

/// The card of a session its last turn failed (docs/mocks/session-failure-cards): each class says
/// whose fault it was and offers the press that fixes it, with the raw error, the code and the
/// session id under Show details. One view for both platforms, drawn above the composer where the
/// run-start card stands; a phone's column is narrower than a card's widest width, so it is full
/// width there.
///
/// A thin renderer: every word is `SessionFailureCopy`'s (OrbitKit), held to the golden table by
/// `SessionFailureCopyParityTests`; every fact is `ConsoleModel.failureCardInput(now:)`. The chrome
/// is the web `FailureCardFrame`'s: the filled icon and title in the class's colour, one sentence,
/// the presses, and Show details.
struct SessionFailureCardView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    /// Show details, opened from its action on a REQUEST card or by its own row on every other.
    @State private var detailsOpen: Bool
    /// The engine picked in the switch menu, while its confirmation is up.
    @State private var switchingTo: EngineSwitchTarget?

    init(console: ConsoleModel, detailsExpanded: Bool = false) {
        self.console = console
        _detailsOpen = State(initialValue: detailsExpanded)
    }

    var body: some View {
        content
            // The armed retry is a fact about the session; the poll behind it goes quiet exactly
            // when a turn settles, so the card asks for it once, when it appears (as the
            // auto-retry card does).
            .task { await console.refreshRetryState() }
            .task { await console.loadFailedBalanceKey() }
            .alert(l10n.t(OrbitL10n.Sessions.engineSwitchTitle, ["target": .text(ComposerWords(l10n).model(switchingTo?.modelLabel ?? ""))]),
                   isPresented: Binding(get: { switchingTo != nil }, set: { if !$0 { switchingTo = nil } }),
                   presenting: switchingTo) { target in
                Button(l10n.t(OrbitL10n.Sessions.engineSwitchConfirm)) { Task { await console.switchEngine(target) } }
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
            } message: { target in
                Text(console.engineSwitchMessage(target, l10n: l10n))
            }
    }

    @ViewBuilder
    private var content: some View {
        if let stop = OrbitModelsStop(code: console.sessionFailureReason?.code) {
            // The run Orbit's own models stopped says what the transcript says for such a turn (web parity).
            OrbitModelsStopCardView(stop: stop, live: true, console: console)
        } else {
            classCard
        }
    }

    @ViewBuilder
    private var classCard: some View {
        // A second hand only where there is one to move: a failure with nothing armed is static
        // text, and ticking it once a second would be a battery cost with nothing to show for it.
        if console.armedRetryAt != nil {
            TimelineView(.periodic(from: .now, by: 1)) { ctx in card(now: ctx.date) }
        } else {
            card(now: Date())
        }
    }

    @ViewBuilder
    private func card(now: Date) -> some View {
        let input = console.failureCardInput(now: now, l10n: l10n)
        let copy = SessionFailureCopy.card(input, l10n: l10n)
        // The switch stands in place of the AUTO_RETRY action; every other action with no press
        // behind it is not drawn — a press that goes nowhere is worse than none (web parity).
        let engines = console.engineSwitchTargets
        let actions = copy.actions.filter {
            $0 != .autoRetry && $0 != .showDetails
                && (press(for: $0) != nil || ($0 == .switchAccountOrModel && !engines.isEmpty))
        }
        VStack(alignment: .leading, spacing: 8) {
            Label(copy.title, systemImage: toneIcon(for: copy.tone))
                .foregroundStyle(color(for: copy.tone))
                .font(.orbitProse.bold())
            Text(copy.body).font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if copy.actions.contains(.autoRetry) { autoRow(copy) }
            if !actions.isEmpty {
                FlowLayout(spacing: 8) {
                    ForEach(Array(actions.enumerated()), id: \.offset) { index, action in
                        let button = control(for: action, engines: engines, now: now)
                            .disabled(busy(for: action))
                        if index == 0 && !copy.actions.contains(.autoRetry) {
                            button.buttonStyle(.borderedProminent)
                        } else {
                            button.buttonStyle(.bordered)
                        }
                    }
                }
                .font(.orbitLabel)
            }
            if copy.actions.contains(.showDetails) || detailsOpen {
                details(input)
            } else {
                Button(SessionFailureCopy.Details.summary(l10n)) { detailsOpen = true }
                    .buttonStyle(.plain)
                    .font(.orbitLabel)
                    .foregroundStyle(Color.accentColor)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(color(for: copy.tone).opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
        .accessibilityIdentifier("session-failure-card")
    }

    /// One of the card's presses. Switch account or model is a menu where the session can go on with
    /// another engine: what the press does without one, then an engine a row.
    @ViewBuilder
    private func control(for action: SessionFailureCopy.Action, engines: [EngineSwitchTarget], now: Date) -> some View {
        if action == .switchAccountOrModel, !engines.isEmpty {
            Menu(label(for: action)) {
                if let press = press(for: action) {
                    Button(console.nextRetryModel.map { AutoRetryLogic.retryOnModelTitle($0.name, continues: false, l10n: l10n) }
                           ?? SessionFailureCopy.Action.openTheRunner.label(l10n), action: press)
                }
                Section(l10n.t(OrbitL10n.Sessions.engineSwitchFromRecord)) {
                    ForEach(engines) { target in
                        Button { switchingTo = target } label: {
                            Text(EngineSwitch.title(target, l10n: l10n))
                            if let value = EngineSwitch.value(target, now: now, l10n: l10n) { Text(value) }
                        }
                        .disabled(target.spent)
                    }
                }
            }
            .fixedSize()
        } else {
            Button(label(for: action)) { press(for: action)?() }
        }
    }

    private func color(for tone: SessionFailureCopy.Tone) -> Color {
        switch tone {
        case .red: return .red
        case .amber: return .orange
        case .grey: return .secondary
        }
    }

    private func toneIcon(for tone: SessionFailureCopy.Tone) -> String {
        switch tone {
        case .red: return "xmark.circle.fill"
        case .amber: return "exclamationmark.triangle.fill"
        case .grey: return "clock.fill"
        }
    }

    /// The Auto-retry switch row, with the armed retry's note under the label (the golden
    /// `autoRetrySwitch` rule): while a retry is armed the switch is on and its note says when;
    /// where no retry can be armed the row is gone, and TRY_AGAIN is the filled press.
    private func autoRow(_ copy: SessionFailureCopy.Card) -> some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text(SessionFailureCopy.Action.autoRetry.label(l10n)).font(.orbitLabel)
                if let note = copy.autoRetryNote {
                    Text(note).font(.orbitMeta).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 8)
            Toggle(SessionFailureCopy.Action.autoRetry.label(l10n), isOn: Binding(
                get: { console.armedRetryAt != nil },
                set: { on in
                    guard let at = console.armedRetryAt else { return }
                    Task { await console.setAutoRetry(armedAt: on ? at : nil) }
                }))
                .labelsHidden()
                .toggleStyle(.switch)
        }
    }

    /// Show details: the raw error, the code and the session id, with Copy (the golden `details`
    /// rule — the raw text moves out of the headline but is never hidden).
    private func details(_ input: SessionFailureCopy.CardInput) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if let error = input.error, !error.isEmpty {
                Text(error)
                    .font(.orbitMeta.monospaced())
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
            if let code = input.reason?.code {
                Text("\(SessionFailureCopy.Details.code(l10n)) \(code)")
                    .font(.orbitMeta.monospaced())
                    .foregroundStyle(.secondary)
            }
            Text("\(SessionFailureCopy.Details.sessionId(l10n)) \(console.sessionID)")
                .font(.orbitMeta.monospaced())
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
            Button(SessionFailureCopy.Details.copy(l10n)) {
                let lines = [input.error, input.reason?.code, console.sessionID].compactMap { $0 }
                PlatformPasteboard.copyString(lines.joined(separator: "\n"))
            }
            .buttonStyle(.bordered)
            .font(.orbitLabel)
        }
    }

    private func label(for action: SessionFailureCopy.Action) -> String {
        if action == .retryOnModel, let next = console.nextRetryModel {
            return AutoRetryLogic.retryOnModelTitle(next.name, continues: false, l10n: l10n)
        }
        return action.label(l10n)
    }

    private func press(for action: SessionFailureCopy.Action) -> (() -> Void)? {
        switch action {
        case .tryNow, .tryAgain:
            return { Task { await console.retryLastMessage() } }
        case .turnOffAutoRetry:
            return { Task { await console.setAutoRetry(armedAt: nil) } }
        case .continueRun:
            return { Task { await console.continueAfterFailure() } }
        case .chatAboutThis:
            return { console.chatAboutRunStart() }
        case .switchAccountOrModel:
            // Web opens the provider menu; its fallback is the next model's retry, and this
            // console's way to a provider pick is the machine's page.
            if let next = console.nextRetryModel {
                return { Task { await console.retryOnModel(next.id) } }
            }
            guard let runnerID = console.runnerID else { return nil }
            return { app.route(to: .runner(runnerID)) }
        case .retryOnModel:
            guard let next = console.nextRetryModel else { return nil }
            return { Task { await console.retryOnModel(next.id) } }
        case .openMachinesAndModels, .openTheRunner:
            guard let runnerID = console.runnerID else { return nil }
            return { app.route(to: .runner(runnerID)) }
        case .viewKeyAndBalance:
            guard let runnerID = console.runnerID, let keyID = console.failedBalanceKeyID else { return nil }
            return { Task { await app.openProviderKey(keyID, runnerID: runnerID) } }
        case .startItAgain:
            if console.taskID != nil {
                return { Task { await console.startRefusedRunAgain() } }
            }
            return { Task { await console.retryLastMessage() } }
        case .editMessage:
            guard !console.retryMessageText.isEmpty else { return nil }
            return { console.editFailedMessage() }
        case .openThePrerequisite:
            guard console.taskID != nil else { return nil }
            return {
                Task {
                    guard let id = await console.failurePrerequisiteID() else { return }
                    app.route(to: .task(id))
                }
            }
        case .viewCheckOutput:
            guard let row = console.failureCheckRowID else { return nil }
            return { console.requestScroll(to: row) }
        case .autoRetry, .showDetails:
            return nil
        }
    }

    private func busy(for action: SessionFailureCopy.Action) -> Bool {
        switch action {
        case .tryNow, .tryAgain, .retryOnModel, .switchAccountOrModel:
            return console.sending || console.retryInFlight
        case .continueRun:
            return console.sending || console.retryInFlight
        case .startItAgain:
            return console.taskID != nil ? console.startingRun : (console.sending || console.retryInFlight)
        default:
            return false
        }
    }
}
