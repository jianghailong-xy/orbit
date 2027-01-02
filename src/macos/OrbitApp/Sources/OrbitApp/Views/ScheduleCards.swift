import SwiftUI
import OrbitKit

// Scheduled tasks' cards (docs/mocks/scheduled-tasks/02-agent-first.png ① ② ④ ⑤, 01-board.png ④ ⑤ ⑦): the create
// card and the envelope card a conversation asks, the line a change leaves where it was made, a run's strip and
// report in its own session, and the four Waiting on you cards. Drawn the same in every conversation, so on the Mac
// too; the words and rules are OrbitKit's (`ScheduleCopy`, `ScheduleDisplay`), and the web's cards
// (`ScheduleCards.tsx`, `ScheduleWaitingCard.tsx`) behave the same: a decided card stays, without its buttons; a
// withdrawn one says so and is never pressed again.

private typealias SC = ScheduleCopy

/// The boards' blue for the schedule cards' primary press and links.
extension Color {
    static let scheduleAccent = Color.accentColor
    static let scheduleWarn = Color.orange
}

/// One fact row of a card: a grey label column and its value (board ① "When / Runs in / May / Costs / Today").
struct ScheduleFactRow<Value: View>: View {
    let label: String
    /// The label column; wider on a card whose labels are longer ("Starts when", board frame 2).
    var labelWidth: CGFloat = 72
    @ViewBuilder let value: Value

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label)
                .foregroundStyle(.secondary)
                .frame(width: labelWidth, alignment: .leading)
            value
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.orbitSubtext)
    }
}

/// "Check only · reads and reports, edits nothing", the label in bold.
func scheduleMayText(_ level: String, l10n: OrbitL10n) -> Text {
    let access = ScheduleDisplay.accessCopy(level, l10n: l10n)
    return Text(access.label).bold() + Text("\(SC.separator)\(access.detail)")
}

/// "Up to 7 runs a week", the runs in bold.
func scheduleCostsText(runsPerWeek: Int, l10n: OrbitL10n) -> Text {
    let parts = ScheduleDisplay.costsParts(runsPerWeek: runsPerWeek, l10n: l10n)
    return Text(parts.before) + Text(parts.emphasis).bold() + Text(parts.after)
}

/// The two buttons that end a card, side by side across its foot (board ①: Not now · Create).
struct ScheduleCardFoot: View {
    let decline: String
    let allow: String
    let busy: Bool
    let onDecline: () -> Void
    let onAllow: () -> Void
    var idPrefix: String
    /// Whether Return presses the allow button, as on every decision card in a conversation. The Scheduled page's
    /// draft panel passes false: Return there belongs to what was just typed.
    var returnAllows = true

    @Environment(\.cardAnswerer) private var answerer

    var body: some View {
        if let answerer { AnswersToStrip(answerer: answerer).padding([.horizontal, .bottom], 14) }
        HStack(spacing: 0) {
            Button(action: onDecline) {
                Text(decline).font(.orbitControl.weight(.medium)).frame(maxWidth: .infinity).padding(.vertical, 11)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(Color.scheduleAccent)
            .accessibilityIdentifier("\(idPrefix)-decline")
            Button(action: onAllow) {
                HStack(spacing: 6) {
                    Text(allow)
                    #if os(macOS)
                    // The key hint is drawn where there is a Return to point at.
                    if returnAllows { CardKeyMark() }
                    #endif
                }
                .font(.orbitControl.weight(.semibold)).frame(maxWidth: .infinity).padding(.vertical, 11)
                    .foregroundStyle(.white)
                    .background(Color.scheduleAccent)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .cardKey(returnAllows, press: onAllow)
            .accessibilityIdentifier("\(idPrefix)-allow")
        }
        .disabled(busy || answerer != nil)
        .opacity(busy || answerer != nil ? 0.6 : 1)
        .overlay(alignment: .top) { Divider() }
    }
}

/// The card chrome: a rounded box, a hairline border (amber for a card about growing what a schedule may do).
private struct ScheduleCardBox: ViewModifier {
    var warn = false
    func body(content: Content) -> some View {
        content
            .background(Color.secondary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(warn ? Color.scheduleWarn.opacity(0.6) : Color.secondary.opacity(0.25)))
    }
}

/// The create card (board 02 ①): the title, the read-back, When, Runs in, May, Costs and Today, then Not now and
/// Create. Create on a card that names no zone sends this device's. `panel` puts the first run under the rule and
/// leaves the title to the panel, as the draft panel does (board 01 ⑧).
struct ScheduleCreateCardView: View {
    @Environment(\.l10n) private var l10n
    let card: ScheduleCard
    var panel = false
    /// Whether Return creates (`ScheduleCardFoot.returnAllows`).
    var returnAllows = true
    /// What a press came to.
    let decide: (_ allow: Bool) async -> ScheduledModel.PressResult
    @State private var busy = false
    @State private var said: String?
    @State private var pressed = false

    var body: some View {
        let when = card.when.map { ScheduleDisplay.createWhen($0, now: Date(), viewerTimezone: TimeZone.current.identifier, l10n: l10n) }
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 10) {
                Label { Text(l10n.t(SC.CreateCard.title)).font(.orbitControl.weight(.semibold)) } icon: {
                    // A WHEN rule's card carries the gauge (condition-triggers board ③).
                    Image(systemName: conditionLines == nil ? "calendar" : "gauge.with.dots.needle.33percent")
                        .foregroundStyle(Color.scheduleAccent)
                }
                if !panel, let title = card.title {
                    Text(title).font(.orbitControl.weight(.semibold))
                }
                if let readBack = card.readBack, !readBack.isEmpty {
                    Text(readBack).font(.orbitSubtext).fixedSize(horizontal: false, vertical: true)
                }
                VStack(alignment: .leading, spacing: 8) {
                    if let lines = conditionLines {
                        // When, for a WHEN rule (board ③): the condition in bold with its hold, the re-arm and how it
                        // is checked, the repeat, and the command verbatim — what Create approves.
                        let parts = ConditionDisplay.whenTextParts(lines, condition: card.when?.rule.condition)
                        ScheduleFactRow(label: l10n.t(SC.CreateCard.when)) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(parts.bold).fontWeight(.semibold) + Text(parts.rest)
                                if let again = lines.repeat { Text(again).foregroundStyle(.secondary) }
                                Text(lines.detail).foregroundStyle(.secondary)
                                if let awake = lines.awake { Text(awake).foregroundStyle(.secondary) }
                                ConditionCommandBox(command: lines.command)
                                if let diagnostics = lines.diagnostics, !diagnostics.commands.isEmpty {
                                    // §7: the commands its runs may run with nobody asked, approved by the same press.
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(diagnostics.label).foregroundStyle(.secondary)
                                        ForEach(diagnostics.commands, id: \.self) { ConditionCommandBox(command: $0) }
                                    }
                                    .accessibilityElement(children: .contain)
                                    .accessibilityIdentifier("schedule-create-when-diagnostics")
                                }
                            }
                        }
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("schedule-create-when-condition")
                    } else if let when {
                        ScheduleFactRow(label: l10n.t(SC.CreateCard.when)) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text([when.rule, when.zone].joined(separator: SC.separator))
                                if let first = when.firstRun {
                                    Text(first).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                    if let runsIn = card.runsIn {
                        ScheduleFactRow(label: l10n.t(SC.CreateCard.runsIn)) {
                            Text(ScheduleDisplay.runsInText(workspaceName: runsIn.workspaceName ?? runsIn.workspaceId,
                                                            engine: runsIn.engine, l10n: l10n))
                        }
                    }
                    if let may = card.may {
                        ScheduleFactRow(label: l10n.t(SC.CreateCard.may)) { scheduleMayText(may.accessLevel, l10n: l10n) }
                    }
                    if let costs = card.costs {
                        ScheduleFactRow(label: l10n.t(SC.CreateCard.costs)) {
                            scheduleCostsText(runsPerWeek: costs.runsPerWeek, l10n: l10n)
                        }
                    }
                    if let today = card.today {
                        ScheduleFactRow(label: l10n.t(SC.CreateCard.today)) { Text(today.summary ?? today.key) }
                    }
                }
                .padding(.top, 2)
                // The server words it from what the task finds (S5 `scheduleCreateNotice`); else the plain notice.
                Text(card.notice.map { ScheduleDisplay.noticeWords($0, l10n: l10n) }
                     ?? ScheduleDisplay.createNotice(findings: nil, l10n: l10n))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                if card.isPending { CardWhereLine(decider: card.decider) }
                if let said {
                    Text(said).font(.orbitLabel).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(14)
            if card.isPending && !pressed {
                ScheduleCardFoot(decline: l10n.t(SC.Actions.notNow), allow: l10n.t(SC.Actions.create), busy: busy,
                                 onDecline: { press(false) }, onAllow: { press(true) },
                                 idPrefix: "schedule-create-\(card.id)", returnAllows: returnAllows)
            }
        }
        .modifier(ScheduleCardBox())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("schedule-create-card")
    }

    /// A WHEN rule's When lines: the server's, else worked out from the rule.
    private var conditionLines: ScheduleWhenLines? {
        guard let when = card.when, let condition = when.rule.condition else { return nil }
        if let lines = when.condition { return ConditionDisplay.whenLinesWords(lines, condition: condition, l10n: l10n) }
        if case .when(_, _, _, let diagnosticCommands) = when.rule {
            return ConditionDisplay.whenLines(condition, runner: nil, diagnosticCommands: diagnosticCommands, l10n: l10n)
        }
        return ConditionDisplay.whenLines(condition, runner: nil, l10n: l10n)
    }

    private func press(_ allow: Bool) {
        busy = true
        Task { @MainActor in
            let result = await decide(allow)
            // A refusal leaves the card to press again; a withdrawn card or a decision leaves it without buttons.
            said = result.said
            pressed = result.settled
            busy = false
        }
    }
}

/// The envelope card (board 02 ②, 01 ⑤): a change that grows what the schedule may do waits on the owner. Allow
/// applies it; Keep … declines.
struct ScheduleEnvelopeCardView: View {
    @Environment(\.l10n) private var l10n
    let card: ScheduleCard
    let scheduleTitle: String?
    let ruleNow: ScheduleRule?
    let decide: (_ allow: Bool) async -> ScheduledModel.PressResult
    @State private var busy = false
    @State private var said: String?
    @State private var pressed = false

    var body: some View {
        if let text = ScheduleDisplay.envelopeCard(card, scheduleTitle: scheduleTitle, ruleNow: ruleNow, l10n: l10n) {
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 10) {
                    Label {
                        Text(text.title).font(.orbitControl.weight(.semibold)).foregroundStyle(Color.scheduleWarn)
                    } icon: {
                        Image(systemName: "exclamationmark.triangle").foregroundStyle(Color.scheduleWarn)
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        if card.envelope?.widens.contains("PROBE_COMMAND") == true {
                            // A new probe command (condition-triggers board ⑥ ③): both commands verbatim, since
                            // changing the command is changing what was approved.
                            if let now = text.now {
                                ScheduleFactRow(label: l10n.t(SC.EnvelopeCard.now)) { ConditionCommandBox(command: now.text) }
                            }
                            ScheduleFactRow(label: l10n.t(SC.EnvelopeCard.asked)) { ConditionCommandBox(command: text.asked.text) }
                        } else if card.envelope?.widens.contains("DIAGNOSTIC_COMMANDS") == true {
                            // New diagnostic commands: each side lists its commands verbatim, one box a line.
                            if let now = text.now {
                                ScheduleFactRow(label: l10n.t(SC.EnvelopeCard.now)) { diagnosticCommandBoxes(now.text) }
                            }
                            ScheduleFactRow(label: l10n.t(SC.EnvelopeCard.asked)) { diagnosticCommandBoxes(text.asked.text) }
                        } else {
                            if let now = text.now {
                                ScheduleFactRow(label: l10n.t(SC.EnvelopeCard.now)) { Text(now.text) }
                            }
                            ScheduleFactRow(label: l10n.t(SC.EnvelopeCard.asked)) { askedText(text.asked) }
                        }
                    }
                    Text(text.note).font(.orbitLabel).foregroundStyle(.secondary)
                    if let said {
                        Text(said).font(.orbitLabel).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(14)
                if card.isPending && !pressed {
                    ScheduleCardFoot(decline: text.keep, allow: l10n.t(SC.Actions.allow), busy: busy,
                                     onDecline: { press(false) }, onAllow: { press(true) },
                                     idPrefix: "schedule-envelope-\(card.id)")
                }
            }
            .modifier(ScheduleCardBox(warn: true))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("schedule-envelope-card")
        }
    }

    /// A side of the diagnostic-commands card: each command verbatim in its own box ("; " is how the side joins them).
    private func diagnosticCommandBoxes(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if text == l10n.t(ScheduleConditionCopy.diagnosticsNone) {
                Text(text)
            } else {
                ForEach(text.components(separatedBy: "; "), id: \.self) { ConditionCommandBox(command: $0) }
            }
        }
    }

    /// Asked, its lead in bold: "**Daily 10:00** · up to 7 runs a week".
    private func askedText(_ side: ScheduleDisplay.EnvelopeSide) -> Text {
        guard !side.lead.isEmpty, side.text.hasPrefix(side.lead) else { return Text(side.text) }
        return Text(side.lead).bold() + Text(String(side.text.dropFirst(side.lead.count)))
    }

    private func press(_ allow: Bool) {
        busy = true
        Task { @MainActor in
            let result = await decide(allow)
            said = result.said
            pressed = result.settled
            busy = false
        }
    }
}

/// "📅 Changed **Codex stable check**: time 10:00 → 09:00 · Undo" (board 01 ⑤ ①, 02 ② ①): the line a change leaves
/// where it was made. Undo goes through the door the record names; one already undone keeps its line.
struct ScheduleRecordLineView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app: AppModel?
    let record: ScheduleChangeRecord
    let undo: (() async -> String?)?
    let open: (() -> Void)?
    /// In the Scheduled page's chat the schedule's name is a link that opens it (board scheduled-chat 01 ③, 4 ③).
    var titleLink = false
    @State private var busy = false
    @State private var undone = false
    @State private var said: String?

    var body: some View {
        let parts = ScheduleDisplay.changeLineParts(record, l10n: l10n, reader: app?.teamReader)
        let undoable = ScheduleDisplay.recordUndoable(record) && !undone
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "calendar").foregroundStyle(Color.scheduleAccent)
                if titleLink, let open {
                    Button(action: open) {
                        (Text(parts.lead) + Text(parts.title).foregroundColor(.accentColor) + Text(parts.rest))
                            .foregroundStyle(undoable || record.undo == nil ? .primary : .secondary)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("schedule-record-name")
                } else {
                    (Text(parts.lead) + Text(parts.title).bold() + Text(parts.rest))
                        .foregroundStyle(undoable || record.undo == nil ? .primary : .secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                if record.undo != nil, let undo {
                    Button(l10n.t(SC.Actions.undo)) {
                        busy = true
                        Task { @MainActor in
                            said = await undo()
                            undone = said == nil
                            busy = false
                        }
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(Color.scheduleAccent)
                    .disabled(!undoable || busy)
                    .accessibilityIdentifier("schedule-record-undo-\(record.revision)")
                }
                if let open {
                    Button(l10n.t(SC.Actions.open), action: open)
                        .buttonStyle(.plain)
                        .foregroundStyle(Color.scheduleAccent)
                }
            }
            if let said {
                Text(said).font(.orbitLabel).foregroundStyle(.red)
            }
        }
        .font(.orbitSubtext)
        .padding(.horizontal, 12).padding(.vertical, 10)
        .background(Color.secondary.opacity(0.07), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("schedule-record-line")
    }
}

/// The run's timing and access, shown in the conversation.
struct ScheduleRunStripView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var appModel
    let schedule: ScheduleView
    let run: ScheduleRunView
    /// The run did not get under way in this session: its strip names no start time (the status card follows).
    var notStarted = false

    var body: some View {
        let zone = TimeZone.current.identifier
        VStack(alignment: .leading, spacing: 6) {
            if fired && !notStarted {
                // A run its condition started names the firing, not a planned time (condition-triggers board ⑤ ②).
                Label {
                    Text(ConditionDisplay.runFiredText(run: run, condition: appModel.scheduled?.condition(conditionID),
                                                       accessLevel: schedule.accessLevel, timezone: zone, l10n: l10n))
                        .fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Image(systemName: "gauge.with.dots.needle.33percent").foregroundStyle(Color.scheduleAccent)
                }
                .font(.orbitSubtext)
                .foregroundStyle(.primary)
                .accessibilityIdentifier("schedule-run-fired")
            } else {
                Label {
                    Text(notStarted
                         ? ScheduleRunStatus.stripText(plannedAt: run.plannedAt, accessLevel: schedule.accessLevel, timezone: zone, l10n: l10n)
                         : ScheduleDisplay.runStripText(plannedAt: run.plannedAt, startedAt: run.startedAt,
                                                        accessLevel: schedule.accessLevel, timezone: zone, l10n: l10n))
                        .fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Image(systemName: "calendar").foregroundStyle(Color.scheduleAccent)
                }
                .font(.orbitSubtext)
                .foregroundStyle(.secondary)
            }
            if let refused = ConditionDisplay.refusedText(run, l10n: l10n) {
                // §7: what the run asked to run that its door refused, with no card.
                Text(refused).font(.orbitSubtext).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("schedule-run-refused")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 6)
        .task(id: conditionID) {
            if fired, let conditionID { await appModel.scheduled?.loadCondition(conditionID) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("schedule-run-strip")
    }

    private var fired: Bool { run.trigger == "CONDITION" }
    private var conditionID: String? { schedule.rule.conditionId ?? schedule.condition?.id }
}

/// A run's session where the run did not get under way (board docs/mocks/scheduled-run-not-started ②③④), in place of
/// the run's report and the composer: what happened to the run and the doors that act on it.
///   * ② Didn't run: why, each try's time, when it gave up and the next run; Run now and Open schedule.
///   * ③ Queued · runner full: the queue's sentence, the wait and when it gives up; Cancel run and Open schedule.
///   * ④ Started on try N: why this try stopped; Open the run, to the session the run went on in.
struct ScheduleRunStatusCardView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var appModel
    /// The four doors the card offers; the owner of the card says what each does (and answers a refusal's sentence).
    enum Door { case runNow, openSchedule, cancelRun, openRun }

    let run: ScheduleRunView
    let status: ScheduleRunSessionStatus
    let kind: ScheduleRunStatus.Kind
    /// The machine and the engine of this session, named in the card's sentences.
    let runner: String?
    let engine: String
    let perform: (Door) async -> String?
    @State private var busy = false
    @State private var said: String?

    private typealias A = ScheduleRunStatusCopy.Actions

    var body: some View {
        let zone = TimeZone.current.identifier
        VStack(alignment: .leading, spacing: 10) {
            switch kind {
            case .didntRun:
                let text = ScheduleRunStatus.didntRunText(run: run, status: status, runner: runner ?? "", now: Date(), timezone: zone, l10n: l10n)
                title(text.title, tone: .secondary)
                body(text.reason)
                HStack(spacing: 6) {
                    ForEach(Array(text.tries.enumerated()), id: \.offset) { _, time in
                        Text(time).font(.orbitLabel).padding(.horizontal, 8).padding(.vertical, 3)
                            .background(Color.secondary.opacity(0.12), in: Capsule())
                    }
                }
                .accessibilityIdentifier("schedule-run-tries")
                if let gaveUp = text.gaveUp { meta(gaveUp) }
                if let next = text.next { meta(next) }
                doors {
                    if appModel.accounts.mayWork {
                        door(l10n.t(A.runNow), primary: true) { await perform(.runNow) }
                    }
                    door(l10n.t(A.openSchedule)) { await perform(.openSchedule) }
                }
            case .queuedFull:
                if let gate = status.queue {
                    let text = ScheduleRunStatus.queuedText(gate: gate, machine: runner, now: Date(), timezone: zone, l10n: l10n)
                    title(text.title, tone: .scheduleWarn)
                    body(text.body)
                    meta(text.waited)
                    doors {
                        if appModel.accounts.mayWork {
                            door(l10n.t(A.cancelRun)) { await perform(.cancelRun) }
                        }
                        door(l10n.t(A.openSchedule)) { await perform(.openSchedule) }
                    }
                }
            case .startedOn:
                if let text = ScheduleRunStatus.startedOnText(run: run, status: status, engine: engine, runner: runner ?? "",
                                                               timezone: zone, l10n: l10n), run.sessionId != nil {
                    title(text.title, tone: .green)
                    body(text.body)
                    doors {
                        door(l10n.t(A.openRun), primary: true) { await perform(.openRun) }
                    }
                }
            }
            if let said {
                Text(said).font(.orbitLabel).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color.secondary.opacity(0.05), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.secondary.opacity(0.3)))
        .disabled(busy)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("schedule-run-card-\(kind.rawValue)")
    }

    private func title(_ text: String, tone: Color) -> some View {
        HStack(spacing: 8) {
            Circle().fill(tone).frame(width: 9, height: 9)
            Text(text).font(.orbitControl.weight(.semibold))
        }
    }

    private func body(_ text: String) -> some View {
        Text(text).font(.orbitSubtext).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
    }

    private func meta(_ text: String) -> some View {
        Text(text).font(.orbitLabel).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
    }

    private func doors<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        HStack(spacing: 10) { content() }
    }

    @ViewBuilder
    private func door(_ title: String, primary: Bool = false, _ action: @escaping () async -> String?) -> some View {
        let label = Text(title).lineLimit(1).minimumScaleFactor(0.7).frame(maxWidth: .infinity)
        if primary {
            Button { press(action) } label: { label }
                .buttonStyle(.borderedProminent).accessibilityIdentifier("schedule-run-\(title)")
        } else {
            Button { press(action) } label: { label }
                .buttonStyle(.bordered).accessibilityIdentifier("schedule-run-\(title)")
        }
    }

    private func press(_ action: @escaping () async -> String?) {
        busy = true
        Task { @MainActor in
            said = await action()
            busy = false
        }
    }
}

/// What the run reported (board 02 ④, 01 ⑦ ②): "Reported: Changed · codex@0.49.0", its summary and its links; a run
/// that failed says why instead.
struct ScheduleRunReportView: View {
    @Environment(\.l10n) private var l10n
    let run: ScheduleRunView
    let findings: [ScheduleFindingView]

    var body: some View {
        let failed = ScheduleDisplay.runReportFailed(run.state)
        let facts = ScheduleDisplay.runFindingFacts(run, findings: findings)
        let head = failed
            ? ScheduleDisplay.runLine(state: run.state, summary: run.summary, failureReason: run.failureReason,
                                      reasonText: run.reasonText, l10n: l10n)
            : ScheduleDisplay.reportedText(state: run.state, key: run.key, notified: facts.notified, l10n: l10n)
        let tint: Color = failed ? .red : .green
        VStack(alignment: .leading, spacing: 4) {
            Label { Text(head).font(.orbitSubtext.weight(.semibold)) } icon: {
                Image(systemName: failed ? "exclamationmark.triangle" : "checkmark.circle").foregroundStyle(tint)
            }
            if !failed, let summary = run.summary, !summary.isEmpty {
                Text(summary).font(.orbitSubtext).fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .overlay(alignment: .leading) {
            Rectangle().fill(tint).frame(width: 3)
        }
        .background(tint.opacity(0.06), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("schedule-run-report")
    }
}

private struct ScheduleHeadCardKey: EnvironmentKey {
    static let defaultValue: AnyView? = nil
}

extension EnvironmentValues {
    /// Drawn in place of a change conversation's opening: the Mac's Scheduled column's card of the schedule as it is now.
    var scheduleHeadCard: AnyView? {
        get { self[ScheduleHeadCardKey.self] }
        set { self[ScheduleHeadCardKey.self] = newValue }
    }
}

/// Explicit `!canPageOlder` prologue row for a scheduled task's change conversation (§8.2).
struct ScheduleChangeOpeningRowView: View {
    @Environment(\.scheduleHeadCard) private var scheduleHeadCard
    let console: ConsoleModel

    var body: some View {
        // A change conversation opens with Orbit's message, before the person's first words (§8.2). In the Mac's
        // Scheduled column the schedule as it is now takes its place (docs/mocks/schedule-run-session/02 ③).
        if let headCard = scheduleHeadCard {
            headCard
        } else if let opening = console.scheduleChangeOpening {
            ScheduleChangeOpeningView(opening: opening)
        }
    }
}

/// Explicit `!canPageOlder` prologue row for a scheduled task's run session (§7.4).
struct ScheduleRunStripRowView: View {
    @Environment(AppModel.self) private var appModel
    let console: ConsoleModel

    var body: some View {
        if let found = console.scheduleRun {
            let card = console.scheduleRunCard
            VStack(alignment: .leading, spacing: 8) {
                ScheduleRunStripView(schedule: found.schedule, run: found.run, notStarted: card != nil)
                if let card, let status = console.scheduleCards?.runStatus {
                    ScheduleRunStatusCardView(
                        run: found.run, status: status, kind: card, runner: console.runnerName,
                        engine: ProviderEngines.names.first { $0.engine == console.engine }?.name ?? console.engine,
                        perform: { door in
                            let said: String?
                            switch door {
                            case .runNow:
                                let started = await appModel.scheduled?.runNowSession(found.run.scheduleId)
                                said = started?.said
                                if let session = started?.sessionID { appModel.openScheduleRun(sessionID: session) }
                            case .cancelRun: said = await appModel.scheduled?.stop(runID: found.run.id, scheduleID: found.run.scheduleId)
                            case .openSchedule: appModel.openSchedule(found.run.scheduleId); said = nil
                            case .openRun:
                                if let session = found.run.sessionId { appModel.openScheduleRun(sessionID: session) }
                                said = nil
                            }
                            await console.refreshScheduleCards(force: true)
                            return said
                        })
                }
            }
        }
    }
}

/// A scheduled task's row in a conversation (`DeliveredDecisionCard`): drawn from the console's read on every
/// render; every press goes through `ScheduledModel` and reads the conversation's cards back.
struct ScheduleConsoleCard: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var appModel
    /// Set in the Scheduled page's chat: the schedule opens on the page (beside the column, or in place of the sheet).
    @Environment(\.scheduledChatOpenSchedule) private var chatOpenSchedule
    let console: ConsoleModel
    let kind: DeliveredDecisionCard.Kind
    private var work: WorkRef? { appModel.work(of: console.sessionID) }

    var body: some View {
        switch kind {
        case .scheduleCard(let requestID):
            if let card = console.scheduleCard(requestID) {
                if card.isCreate {
                    ScheduleCreateCardView(card: card, decide: { await decide(card, $0) })
                        .answeredBy(card.decider, work: work)
                } else {
                    let schedule = card.scheduleId.flatMap { appModel.scheduled?.schedule($0) }
                    ScheduleEnvelopeCardView(card: card, scheduleTitle: schedule?.title, ruleNow: schedule?.rule,
                                             decide: { await decide(card, $0) })
                        .answeredBy(card.decider, work: work)
                        .task { if let id = card.scheduleId, schedule == nil { await appModel.scheduled?.loadDetail(id) } }
                }
            }
        case .scheduleRecord(let scheduleID, let revision):
            if let record = console.scheduleRecord(scheduleID: scheduleID, revision: revision) {
                ScheduleRecordLineView(
                    record: record,
                    undo: {
                        guard let scheduled = appModel.scheduled else { return nil }
                        let said = await scheduled.undo(record.scheduleId, revision: record.revision)
                        await console.refreshScheduleCards(force: true)
                        return said
                    },
                    open: {
                        if let chatOpenSchedule { chatOpenSchedule(record.scheduleId) } else { appModel.openSchedule(record.scheduleId) }
                    },
                    titleLink: chatOpenSchedule != nil)
            }
        case .scheduleRunReport:
            // A run that did not get under way here has no report of its own: its card says what happened.
            if let found = console.scheduleRun, console.scheduleRunCard == nil {
                ScheduleRunReportView(run: found.run, findings: console.scheduleRunDetail?.findings ?? [])
            }
        default:
            EmptyView()
        }
    }

    private func decide(_ card: ScheduleCard, _ allow: Bool) async -> ScheduledModel.PressResult {
        guard let scheduled = appModel.scheduled else { return .refused(l10n.t(ScheduleDisplay.PressFailure.Keys.unreachable)) }
        let said = allow ? await scheduled.allow(card) : await scheduled.decline(card)
        await console.refreshScheduleCards(force: true)
        return said
    }
}

// MARK: - Waiting on you (board 01 ⑥, 02 ⑤)

/// One of the four kinds no session can file: a failed schedule, a held one, a run waiting on an approval, a run
/// asking for a wider envelope. The amber head names the kind and when; each answers at its own door.
struct ScheduleWaitingCardView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var appModel
    let item: ScheduleWaitingItem
    @State private var busy = false
    @State private var said: String?

    var body: some View {
        let scheduled = appModel.scheduled
        let schedule = scheduled?.schedule(item.scheduleId)
        let zone = TimeZone.current.identifier
        let content = text(schedule: schedule, scheduled: scheduled, zone: zone)
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(content.kind).font(.orbitLabel.weight(.semibold)).foregroundStyle(Color.scheduleWarn)
                Spacer(minLength: 8)
                Text(ScheduleDisplay.parse(item.createdAt).map {
                    ScheduleDisplay.whenText($0, now: Date(), timezone: zone, l10n: l10n)
                } ?? "")
                .font(.orbitLabel).foregroundStyle(Color.scheduleWarn.opacity(0.8))
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(Color.scheduleWarn.opacity(0.10))
            VStack(alignment: .leading, spacing: 8) {
                Text(content.title).font(.orbitControl.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                if let command = content.command {
                    Text(command).font(.orbitMono).foregroundStyle(.secondary).lineLimit(3)
                }
                Text(content.body).font(.orbitSubtext).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let said {
                    Text(said).font(.orbitLabel).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                }
                buttons(schedule: schedule)
                if let note = content.note {
                    Text(note).font(.orbitLabel).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(14)
        }
        .background(Color.scheduleWarn.opacity(0.03), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.scheduleWarn.opacity(0.45)))
        .disabled(busy)
        .task(id: item.id) { await load(schedule: schedule) }
        // A container, so its own identifier does not overwrite its buttons'.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("schedule-waiting-\(item.kind)")
    }

    private struct WaitingContent {
        var kind: String
        var title: String
        var body: String
        var command: String? = nil
        var note: String? = nil
    }

    private func text(schedule: ScheduleView?, scheduled: ScheduledModel?, zone: String) -> WaitingContent {
        let title = schedule?.title ?? item.title
        switch item.kind {
        case "SCHEDULE_FAILED":
            let run = schedule?.lastRun
            let t = ScheduleDisplay.failedWaiting(title: title, consecutiveFailures: max(schedule?.consecutiveFailures ?? 1, 1),
                                                  failureReason: run?.failureReason, reasonText: run?.reasonText,
                                                  summary: run?.summary,
                                                  plannedAt: run?.plannedAt ?? item.createdAt, timezone: zone, l10n: l10n)
            return WaitingContent(kind: t.kind, title: t.title, body: t.body)
        case "SCHEDULE_HELD":
            let t = ScheduleDisplay.heldWaiting(title: title, heldReason: schedule?.heldReason,
                                                plannedAt: schedule?.nextDueAt ?? schedule?.lastRun?.plannedAt ?? item.createdAt,
                                                agentName: schedule?.agentName,
                                                workspaceName: schedule?.workspaceName, now: Date(), timezone: zone, l10n: l10n)
            return WaitingContent(kind: t.kind, title: t.title, body: t.body)
        case "SCHEDULE_APPROVAL":
            let approval = item.approvalId.flatMap { scheduled?.approvals[$0] }
            let rules = approval.flatMap { a in a.toolName.flatMap { tool in a.input.map { Approvals.rememberRules(toolName: tool, input: $0) } } } ?? []
            let deadline = ScheduleDisplay.parse(item.createdAt).map {
                RelativeTime.isoString(from: $0.addingTimeInterval(ScheduleDisplay.approvalTimeout))
            } ?? item.createdAt
            let t = ScheduleDisplay.approvalWaiting(title: title, deadline: deadline, nextAt: schedule?.nextDueAt,
                                                    pattern: Approvals.ruleNames(rules).joined(separator: ", "),
                                                    workspaceName: schedule?.workspaceName ?? "", now: Date(),
                                                    timezone: zone, l10n: l10n)
            return WaitingContent(kind: t.kind, title: t.title, body: t.body,
                           command: approval?.input?["command"]?.stringValue,
                           note: rules.isEmpty ? nil : t.alwaysAllow)
        default:
            let card = item.scheduleChangeRequestId.flatMap { scheduled?.cards[$0] }
            var body = item.why
            var heading = item.title
            if let card, let envelope = card.envelope,
               let text = ScheduleDisplay.envelopeCard(card, scheduleTitle: schedule?.title, ruleNow: schedule?.rule, l10n: l10n) {
                heading = text.title
                var names: [String: String] = [:]
                for lines in [envelope.now, envelope.asked].compactMap({ $0 }) {
                    if let name = lines.runsIn.workspaceName { names[lines.runsIn.workspaceId] = name }
                }
                body = ScheduleDisplay.widenWaitingText(reason: item.why, widens: envelope.widens,
                                                        now: envelope.now?.envelope, asked: envelope.asked.envelope,
                                                        ruleNow: schedule?.rule,
                                                        ruleAsked: ScheduleRule(json: card.proposed?["rule"]),
                                                        workspaceNames: names, l10n: l10n)
            }
            return WaitingContent(kind: l10n.t(SC.Waiting.kindsSchedule), title: heading, body: body)
        }
    }

    @ViewBuilder
    private func buttons(schedule: ScheduleView?) -> some View {
        HStack(spacing: 10) {
            switch item.kind {
            case "SCHEDULE_FAILED":
                primary(l10n.t(SC.Actions.openRun)) {
                    if let session = schedule?.lastRun?.sessionId {
                        appModel.openScheduleRun(sessionID: session)
                    } else {
                        appModel.openSchedule(item.scheduleId)
                    }
                    return nil
                }
                if appModel.accounts.mayWork {
                    secondary(l10n.t(SC.Actions.pauseSchedule)) { await appModel.scheduled?.pause(item.scheduleId) }
                }
            case "SCHEDULE_HELD":
                let agent = schedule?.heldReason == "AGENT_DISABLED" || schedule?.heldReason == "AGENT_MISSING"
                primary(agent ? l10n.t(SC.Actions.openAgentSettings) : l10n.t(SC.Actions.openSchedule)) {
                    appModel.openSchedule(item.scheduleId)
                    return nil
                }
                if appModel.accounts.mayWork {
                    secondary(l10n.t(SC.Actions.resume)) { await appModel.scheduled?.resume(item.scheduleId) }
                }
            case "SCHEDULE_APPROVAL":
                secondary(l10n.t(SC.Actions.deny)) { await approval(allow: false, always: false) }
                secondary(l10n.t(SC.Actions.allowOnce)) { await approval(allow: true, always: false) }
                primary(l10n.t(SC.Actions.alwaysAllow)) { await approval(allow: true, always: true) }
            default:
                let card = item.scheduleChangeRequestId.flatMap { appModel.scheduled?.cards[$0] }
                let keep = card.flatMap {
                    ScheduleDisplay.envelopeCard($0, scheduleTitle: schedule?.title, ruleNow: schedule?.rule, l10n: l10n)?.keep
                } ?? l10n.t(SC.keep["other"]!)
                secondary(keep) { await widen(card, allow: false) }
                primary(l10n.t(SC.Actions.allow)) { await widen(card, allow: true) }
            }
        }
    }

    private func primary(_ title: String, _ action: @escaping () async -> String?) -> some View {
        Button { run(action) } label: {
            Text(title).lineLimit(1).minimumScaleFactor(0.7).frame(maxWidth: .infinity)
        }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("schedule-waiting-\(title)")
    }

    private func secondary(_ title: String, _ action: @escaping () async -> String?) -> some View {
        Button { run(action) } label: {
            Text(title).lineLimit(1).minimumScaleFactor(0.7).frame(maxWidth: .infinity)
        }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("schedule-waiting-\(title)")
    }

    private func run(_ action: @escaping () async -> String?) {
        busy = true
        Task { @MainActor in
            said = await action()
            busy = false
            await appModel.ownerRequests?.load()
        }
    }

    private func approval(allow: Bool, always: Bool) async -> String? {
        guard let session = item.askedBySessionId, let approval = item.approvalId else { return nil }
        return await appModel.scheduled?.decideApproval(sessionID: session, approvalID: approval, allow: allow,
                                                        always: always)
    }

    private func widen(_ card: ScheduleCard?, allow: Bool) async -> String? {
        guard let card, let scheduled = appModel.scheduled else { return nil }
        return (allow ? await scheduled.allow(card) : await scheduled.decline(card)).said
    }

    private func load(schedule: ScheduleView?) async {
        guard let scheduled = appModel.scheduled else { return }
        if schedule == nil { await scheduled.load() }
        if let id = item.scheduleChangeRequestId { await scheduled.loadCard(id) }
        if let approval = item.approvalId, let session = item.askedBySessionId {
            await scheduled.loadApproval(sessionID: session, approvalID: approval)
        }
    }
}
