import SwiftUI
import OrbitKit

// The Mac's Scheduled column after a row click, as the web's (docs/mocks/schedule-run-session, owner 2026-12-03; the
// board's "macOS: the same as ① in its inspector column"): a run's row opens that run's session, a schedule's row its
// change conversation led by a card of the schedule as it is now. Both have the same head — the title, Schedule › back
// to the schedule's detail, Open ↗ to the session page, and one line of when · state · where · engine — and the
// session page's own transcript and composer. The web's RunPane and NotStartedPane (ScheduledPage.tsx), in its words
// (`ScheduleCopy.RunPane`, `ScheduleCopy.NotStarted`).
//
// The iPhone's page a row pushes, and a regular iPad's detail column, are the same two panes
// (docs/mocks/schedule-run-session-ios): the head is the navigation bar there — the title over the facts line, and
// Schedule, which opens the schedule's sheet over the page. No Open ↗: on a phone the page already is the session.

private typealias SC = ScheduleCopy

#if os(iOS)
/// The Mac's tokens are macOS only: on a phone the panes take the system's colours and Dynamic Type, as the detail
/// panel's iOS look (`DetailLook`) does. The card is white on the session's white with a hairline, as the board
/// (schedule-run-session-ios ③) draws it.
private enum OrbitTokens {
    enum Palette {
        static let text1 = Color.primary
        static let text2 = Color.secondary
        static let text3 = Color.secondary
        static let text4 = Color(uiColor: .tertiaryLabel)
        static let brand = Color.accentColor
        static let errorSolid = Color.red
        static let warningSolid = Color.orange
        static let bgSubtle = Color(uiColor: .systemBackground)
        static let borderSubtle = Color(uiColor: .separator)
    }
}

private extension Font {
    static let orbitScheduleRunTitle = Font.headline
    static let orbitScheduleProse = Font.orbitProse
    static let orbitScheduleBody = Font.orbitSubtext
    static let orbitScheduleSmall = Font.orbitLabel
}
#endif

private let underWayStates: Set<String> = ["QUEUED", "RUNNING", "AWAITING_APPROVAL"]

private func capitalFirst(_ text: String) -> String { text.prefix(1).uppercased() + text.dropFirst() }
private func lowerFirst(_ text: String) -> String { text.prefix(1).lowercased() + text.dropFirst() }

/// How long until a run, for the Not started card: "35 min", "20 h 40 min", "3 days" (web `scheduleLeftText`).
func scheduleLeftText(_ seconds: TimeInterval, l10n: OrbitL10n) -> String {
    let minutes = max(1, Int((seconds / 60).rounded(.up)))
    if minutes < 60 { return l10n.say(SC.NotStarted.leftMinutes, ["minutes": "\(minutes)"]) }
    let hours = minutes / 60
    if hours >= 48 { return l10n.say(SC.NotStarted.leftDays, ["days": "\(Int((Double(hours) / 24).rounded()))"]) }
    let rest = minutes % 60
    return rest > 0
        ? l10n.say(SC.NotStarted.leftHours, ["hours": "\(hours)", "minutes": "\(rest)"])
        : l10n.say(SC.NotStarted.leftWholeHours, ["hours": "\(hours)"])
}

// MARK: - the head

/// What a column's head says: the title, the facts line around its state, Schedule › and Open ↗.
private struct ScheduleColumnHeadFacts {
    let title: String
    let facts: [String]
    let state: String
    let stateTone: Color?
    let onSchedule: () -> Void
    let onOpen: (() -> Void)?

    /// "Today 06:00 · **New** · ran 24 min · orbit-ws01 · Codex": the state bold, in its tone.
    var line: Text {
        let before = facts.first.map { "\($0)\(SC.separator)" } ?? ""
        let after = facts.dropFirst().map { "\(SC.separator)\($0)" }.joined()
        return Text(before) + Text(state).fontWeight(.semibold).foregroundColor(stateTone ?? OrbitTokens.Palette.text3)
            + Text(after)
    }
}

extension View {
    /// The column's head: a band over it on a Mac, the navigation bar on iOS.
    fileprivate func scheduleColumnHead(_ head: ScheduleColumnHeadFacts) -> some View {
        #if os(iOS)
        modifier(ScheduleColumnBar(head: head))
        #else
        VStack(spacing: 0) {
            ScheduleColumnHead(head: head)
            self
        }
        #endif
    }
}

#if os(iOS)
/// A phone's run page bar (schedule-run-session-ios ①, dashed red): back, the title over the facts line, Schedule.
private struct ScheduleColumnBar: ViewModifier {
    @Environment(\.l10n) private var l10n
    let head: ScheduleColumnHeadFacts

    func body(content: Content) -> some View {
        content
            .navigationTitle(head.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 1) {
                        Text(head.title).font(.headline).lineLimit(1).truncationMode(.tail)
                        head.line.font(.caption).foregroundStyle(.secondary).lineLimit(1)
                            .accessibilityIdentifier("schedule-column-facts")
                    }
                    .accessibilityElement(children: .combine)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    // A sheet, so no › (a chevron on a phone means a page).
                    Button(l10n.t(SC.RunPane.phoneSchedule), action: head.onSchedule)
                        .accessibilityIdentifier("schedule-column-schedule")
                }
            }
    }
}
#else
/// Title, Schedule ›, Open ↗ and the facts line (01 ① and 02 ①, dashed red).
private struct ScheduleColumnHead: View {
    @Environment(\.l10n) private var l10n
    let head: ScheduleColumnHeadFacts

    var body: some View {
        // The web's `.sched-run-pane-head`: 16 20 12, the title 17 bold, the links 13, on `--bg-subtle` over a hairline.
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 14) {
                Text(head.title).font(.orbitScheduleColumnTitle).foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 0)
                Button(l10n.t(SC.RunPane.schedule), action: head.onSchedule)
                    .buttonStyle(.plain).foregroundStyle(OrbitTokens.Palette.brand)
                    .accessibilityIdentifier("schedule-column-schedule")
                if let onOpen = head.onOpen {
                    Button(l10n.t(SC.RunPane.openSession), action: onOpen)
                        .buttonStyle(.plain).foregroundStyle(OrbitTokens.Palette.brand)
                        .accessibilityIdentifier("schedule-column-open")
                }
            }
            .font(.orbitScheduleColumnLink)
            factsLine
        }
        // The web's lines are 24 and 18 tall; the system's are shorter, so the padding takes the difference.
        .padding(.top, 19).padding(.horizontal, 20).padding(.bottom, 15)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OrbitTokens.Palette.bgSubtle)
        .overlay(alignment: .bottom) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
    }

    private var factsLine: some View {
        head.line
            .font(.orbitScheduleMeta).foregroundStyle(OrbitTokens.Palette.text3).lineLimit(1)
            .accessibilityIdentifier("schedule-column-facts")
    }
}
#endif

/// The session's transcript and composer, as the session page draws them (01 ①: "drawn as a normal session").
private struct ScheduleColumnSession: View {
    @Environment(AppModel.self) private var model
    let sessionID: String
    let placeholder: String
    var headCard: AnyView? = nil

    var body: some View {
        VStack(spacing: 0) {
            if let console = model.consoleRegistry?.peek(sessionID) {
                TranscriptView(wikiChat: console)
                    .environment(\.scheduleHeadCard, headCard)
                    .transcriptHost(console)
                ComposerBand {
                    ComposerView(console: console, emptyPlaceholder: placeholder)
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        // The console streams by the selection (`ScheduledModel.columnSessionID`), not by this view's lifetime.
        .task(id: sessionID) {
            _ = model.consoleRegistry?.model(for: sessionID, agentID: model.agentID(for: sessionID))
            model.syncConsoleFocus()
            // The record Stop and the head read; the app's poll and session events keep it fresh from here.
            await model.refreshFocusedSessionDetailIfNeeded()
        }
    }
}

// MARK: - a run's session (01 ① – ④)

/// A run with a session: its head and the session. A run without one opens `ScheduleNotStartedPane` instead.
struct ScheduleRunPane: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let schedule: ScheduleView
    let run: ScheduleRunView
    let sessionID: String

    /// The head has Open ↗ to the session page: on a Mac, not on iOS, where the page already is the session.
    fileprivate static var opens: Bool {
        #if os(iOS)
        false
        #else
        true
        #endif
    }

    var body: some View {
        let scheduled = model.scheduled
        let session = model.session(id: sessionID)
        let now = Date()
        let zone = scheduled?.timezone ?? TimeZone.current.identifier
        let underWay = underWayStates.contains(run.state)
        let facts = ScheduleDisplay.runFindingFacts(run, findings: scheduled?.detail(schedule.id)?.findings ?? [])
        let view = ScheduleDisplay.runCircle(state: run.state, newFinding: facts.newFinding, l10n: l10n)
        let started = run.startedAt.flatMap(ScheduleDisplay.parse)
        let minutes = { (from: Date, to: Date) in max(0, Int((to.timeIntervalSince(from) / 60).rounded())) }
        // Whole minutes gone by, as the timeline's row counts them.
        let state: String = run.state == "RUNNING" && started != nil
            ? capitalFirst(l10n.say(SC.Row.runningFor, ["minutes": "\(max(0, Int(now.timeIntervalSince(started!) / 60)))"]))
            : view.tag?.text ?? ScheduleDisplay.runStateText(run.state, l10n)
        let took = !underWay ? started.flatMap { s in
            run.endedAt.flatMap(ScheduleDisplay.parse).map {
                l10n.say(SC.RunPane.took, ["minutes": "\(minutes(s, $0))"])
            }
        } : nil
        let engine = (session?.engine ?? schedule.engine).map(ProviderEngines.cliName)
        let at = (started ?? ScheduleDisplay.parse(run.plannedAt)).map { ScheduleDisplay.whenText($0, now: now, timezone: zone, l10n: l10n) }
        let gone = session?.deletedAt != nil
        // As the web's `b[data-tone]`: a quiet state keeps the line's own colour, only bolder.
        let tone: Color? = underWay ? Optional(OrbitTokens.Palette.brand)
            : view.tag.flatMap { $0.tone == .mute ? nil : $0.tone.color }
        let head = ScheduleColumnHeadFacts(
            title: schedule.title,
            facts: [at, took, schedule.workspaceName, engine].compactMap { $0 },
            state: state,
            stateTone: tone,
            onSchedule: { scheduled?.showSchedule(schedule.id) },
            onOpen: gone || !Self.opens ? nil : { model.openScheduleRun(sessionID: sessionID) } as (() -> Void))
        VStack(spacing: 0) {
            if gone {
                VStack(alignment: .leading, spacing: 6) {
                    Text(l10n.t(SC.RunPane.sessionGone)).font(.orbitLabel).foregroundStyle(.secondary)
                    Text(ScheduleDisplay.runLine(state: run.state, summary: run.summary, failureReason: run.failureReason,
                                                 reasonText: run.reasonText, l10n: l10n))
                        .font(.orbitSubtext)
                }
                .padding(16)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .accessibilityIdentifier("schedule-run-pane-gone")
            } else {
                ScheduleColumnSession(sessionID: sessionID, placeholder: l10n.t(SC.RunPane.placeholder))
            }
        }
        .scheduleColumnHead(head)
        .accessibilityIdentifier("schedule-run-pane")
    }
}

// MARK: - a schedule before a run (02 ① – ⑤)

/// A schedule's column before a run: the same head over its change conversation, led by the Not started card. Nothing
/// is made by the click: the first message opens the conversation, as Change… does. `run` is a run that never had a
/// session (skipped, missed, or queued and not started yet): the card says what it was.
struct ScheduleNotStartedPane: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let schedule: ScheduleView
    let run: ScheduleRunView?

    var body: some View {
        let scheduled = model.scheduled
        let s = scheduled?.detail(schedule.id)?.schedule ?? schedule
        let change = scheduled?.changes[schedule.id]
        let sessionID = change?.sessionId
        let session = sessionID.flatMap { model.session(id: $0) }
        let now = Date()
        let zone = scheduled?.timezone ?? TimeZone.current.identifier
        let isWhen = s.rule.condition != nil
        let at = (run?.plannedAt ?? (isWhen ? nil : s.nextDueAt)).flatMap(ScheduleDisplay.parse)
            .map { ScheduleDisplay.whenText($0, now: now, timezone: zone, l10n: l10n) }
        let state = run.map { ScheduleDisplay.runStateText($0.state, l10n) } ?? (isWhen ? l10n.t(SC.NotStarted.waiting) : l10n.t(SC.NotStarted.state))
        let tone: Color? = run.flatMap { ScheduleDisplay.runCircle(state: $0.state, l10n: l10n).tag?.tone.color }
            ?? (isWhen ? ScheduleDisplay.TagTone.held.color : nil)
        let engine = (session?.engine ?? s.engine).map(ProviderEngines.cliName)
        let card = AnyView(ScheduleNotStartedCard(schedule: s, opening: change?.opening, run: run))
        let open: (() -> Void)? = ScheduleRunPane.opens ? sessionID.map { id in { model.route(to: .session(id)) } } : nil
        let head = ScheduleColumnHeadFacts(
            title: s.title,
            facts: [at, s.workspaceName, engine].compactMap { $0 },
            state: state,
            stateTone: tone,
            onSchedule: { scheduled?.showSchedule(schedule.id) },
            onOpen: open)
        VStack(spacing: 0) {
            if let sessionID {
                ScheduleColumnSession(sessionID: sessionID, placeholder: l10n.t(SC.ChangeConversation.placeholder),
                                      headCard: card)
            } else if change != nil {
                ScheduleChangeStart(schedule: s, card: card) { scheduled?.noteChangeOpened(schedule.id, sessionID: $0) }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .scheduleColumnHead(head)
        .task(id: schedule.id) { await scheduled?.loadChange(schedule.id) }
        .accessibilityIdentifier("schedule-not-started-pane")
    }
}

/// Before the change conversation exists: the card and what can change, over the session page's whole composer (owner
/// 2026-12-04: the real composer, not a box of its own). Its first message, with the model, mode and files picked,
/// opens the conversation (`POST /schedules/:id/change`), which the column then draws in place.
private struct ScheduleChangeStart: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let schedule: ScheduleView
    let card: AnyView
    let opened: (String) -> Void
    @State private var draft: ConsoleModel?

    private var agent: Agent? {
        model.agents?.items.first { PublicID.storageKey($0.id) == PublicID.storageKey(schedule.workspaceId) }
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    card
                    // `.sched-not-started-tail`: 13.5 on 21, the second colour, 10 under the card.
                    Text(l10n.t(SC.ChangeConversation.tail))
                        .font(.orbitScheduleBody).lineSpacing(4).foregroundStyle(OrbitTokens.Palette.text2)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 10).padding(.horizontal, 4)
                }
                .padding(.horizontal, 14).padding(.top, 24).padding(.bottom, 16)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let draft {
                ComposerBand {
                    ComposerView(console: draft, emptyPlaceholder: l10n.t(SC.ChangeConversation.placeholder))
                }
                .onAppear { draft.wikiChat = composing }
                .onDisappear { draft.wikiChat = nil }
            }
        }
        .accessibilityIdentifier("schedule-change-start")
        .task(id: agent?.id) {
            guard draft == nil, let registry = model.consoleRegistry, let agent, let agents = model.agents else { return }
            let made = registry.draftModel(
                for: agent, agents: agents, accountDefaultEffort: model.user?.preferences?.defaultEffort) { _ in }
            draft = made
            await made.prepareDraft()
        }
    }

    private var composing: WikiChatComposing {
        let scheduleID = schedule.id
        let model = model
        let opened = opened
        var composing = WikiChatComposing(context: { nil }, accepted: {})
        composing.create = { first in
            let words = first.words.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !words.isEmpty, let scheduled = model.scheduled else { return false }
            let picks = ScheduleChangeBody.Picks(model: first.model, permissionMode: first.permissionMode,
                                                 effort: first.effort, fastMode: first.fastMode,
                                                 attachmentIds: first.attachmentIds)
            guard let answer = await scheduled.openChangeConversation(scheduleID, text: words, picks: picks) else {
                return false
            }
            opened(answer.sessionId)
            return true
        }
        return composing
    }
}

/// The card at the head of a schedule's column (02 ① – ④): what comes next, or what it waits for, and the schedule as
/// it is now, with Run now and Pause. What was asked, this month and the history stay behind Schedule ›.
struct ScheduleNotStartedCard: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let schedule: ScheduleView
    let opening: ScheduleChangeOpening?
    let run: ScheduleRunView?
    @State private var busy = false

    var body: some View {
        let scheduled = model.scheduled
        let detail = scheduled?.detail(schedule.id)
        let s = detail?.schedule ?? schedule
        let now = Date()
        let zone = scheduled?.timezone ?? TimeZone.current.identifier
        let lastRun = detail?.lastRun ?? schedule.lastRun
        let condition = s.rule.condition
        let reading = run == nil ? schedule.condition.flatMap { ConditionDisplay.rowReading($0, now: now, l10n: l10n) } : nil
        let end = condition != nil && run == nil ? ScheduleDisplay.endText(s, now: now, timezone: zone, l10n: l10n) : nil
        let why = run.map { ScheduleDisplay.runLine(state: $0.state, summary: $0.summary, failureReason: $0.failureReason,
                                                    reasonText: $0.reasonText, l10n: l10n) }
        // The web's `.sched-run-card`: 14 16 16 on `--bg-subtle`, corners 12; its title 15 semibold on 22.
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 8) {
                Circle()
                    .fill(condition != nil && run == nil ? OrbitTokens.Palette.warningSolid : OrbitTokens.Palette.text4)
                    .frame(width: 8, height: 8)
                Text(title(s, now: now, zone: zone)).font(.orbitScheduleRunTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1).lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let why, let run, why != ScheduleDisplay.runStateText(run.state, l10n) {
                Text(why).font(.orbitScheduleProse).lineSpacing(5).foregroundStyle(OrbitTokens.Palette.text1)
                    .fixedSize(horizontal: false, vertical: true).padding(.top, 6)
            }
            if reading != nil || end != nil {
                HStack(spacing: 6) {
                    if let value = reading?.value { chip(l10n.say(SC.NotStarted.reading, ["value": value])) }
                    if let age = reading?.age { chip(l10n.say(SC.NotStarted.checked, ["age": age])) }
                    if let end { chip(end) }
                }
                .padding(.top, 10)
            }
            // `.sched-not-started-rows`: a grid whose label column is as wide as its longest label, 3 by 14 apart.
            Grid(alignment: .topLeading, horizontalSpacing: 14, verticalSpacing: 6) {
                fact(l10n.t(SC.ChangeConversation.does), detail?.readBack ?? opening?.does ?? s.intent, clip: true)
                if let opening {
                    if condition == nil { fact(l10n.t(SC.ChangeConversation.when), ScheduleDisplay.whenWords(opening.when, l10n: l10n)) }
                    fact(l10n.t(SC.ChangeConversation.runsIn), ScheduleDisplay.runsInWords(opening.runsIn, l10n: l10n))
                    fact(l10n.t(SC.ChangeConversation.may), ScheduleDisplay.mayWords(opening.may, l10n: l10n))
                }
                if let note = s.note, !note.isEmpty { fact(l10n.t(SC.NotStarted.notes), note, clip: true) }
                if let lastRun, lastRun.id != run?.id { last(lastRun, now: now, zone: zone) }
            }
            .font(.orbitScheduleBody).lineSpacing(3)
            .padding(.top, 10)
            HStack(spacing: 10) {
                if model.accounts.mayWork {
                    door(l10n.t(SC.Actions.runNow), prominent: true) {
                        let (_, started) = await scheduled?.runNowRun(s.id) ?? (nil, nil)
                        // The column becomes that run's session (02 ⑤).
                        if let started { model.showScheduleRun(s.id, runID: started.id) }
                    }
                }
                if model.accounts.mayWork {
                    if s.state == "PAUSED" || s.state == "HELD" {
                        door(l10n.t(SC.Actions.resume)) { await scheduled?.resume(s.id) }
                    } else {
                        door(l10n.t(SC.Actions.pause)) { await scheduled?.pause(s.id) }
                    }
                }
            }
            .disabled(busy)
            .padding(.top, 14)
            if let error = scheduled?.errorText {
                Text(error).font(.orbitScheduleSmall).foregroundStyle(OrbitTokens.Palette.errorSolid)
                    .fixedSize(horizontal: false, vertical: true).padding(.top, 8)
            }
        }
        .padding(.top, 14).padding(.horizontal, 16).padding(.bottom, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OrbitTokens.Palette.bgSubtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(OrbitTokens.Palette.borderSubtle))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("schedule-not-started-card")
    }

    private func title(_ s: ScheduleView, now: Date, zone: String) -> String {
        if let run {
            let when = ScheduleDisplay.parse(run.plannedAt).map { ScheduleDisplay.whenText($0, now: now, timezone: zone, l10n: l10n) } ?? ""
            return l10n.say(SC.NotStarted.skipped, ["state": ScheduleDisplay.runStateText(run.state, l10n), "when": when])
        }
        if s.state == "PAUSED" { return l10n.t(SC.NotStarted.paused) }
        if s.state == "HELD" {
            let clause = ScheduleDisplay.heldClause(s.heldReason, workspace: s.workspaceName, l10n: l10n)?.clause ?? ScheduleDisplay.runStateText("HELD", l10n)
            return l10n.say(SC.NotStarted.held, ["clause": clause])
        }
        if let condition = s.rule.condition {
            return l10n.say(SC.NotStarted.waitingFor, ["condition": lowerFirst(condition.text)])
        }
        if let next = s.nextDueAt.flatMap(ScheduleDisplay.parse) {
            return l10n.say(SC.NotStarted.next, [
                "when": lowerFirst(ScheduleDisplay.whenText(next, now: now, timezone: zone, l10n: l10n)),
                "left": scheduleLeftText(next.timeIntervalSince(now), l10n: l10n),
            ])
        }
        return l10n.t(SC.NotStarted.noNext)
    }

    private func fact(_ label: String, _ text: String, clip: Bool = false) -> some View {
        GridRow {
            Text(label).foregroundStyle(OrbitTokens.Palette.text3)
            Text(text).foregroundStyle(OrbitTokens.Palette.text1)
                .lineLimit(clip ? 2 : nil).truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// "Last  Today 06:00 · New · Open run ›": Open run › shows that run's session in this column.
    private func last(_ lastRun: ScheduleRunView, now: Date, zone: String) -> some View {
        let facts = ScheduleDisplay.runFindingFacts(lastRun, findings: model.scheduled?.detail(schedule.id)?.findings ?? [])
        let view = ScheduleDisplay.runCircle(state: lastRun.state, newFinding: facts.newFinding, l10n: l10n)
        let at = ScheduleDisplay.parse(lastRun.startedAt ?? lastRun.plannedAt)
            .map { ScheduleDisplay.whenText($0, now: now, timezone: zone, l10n: l10n) } ?? ""
        let state = view.tag?.text ?? ScheduleDisplay.runStateText(lastRun.state, l10n)
        return GridRow {
            Text(l10n.t(SC.NotStarted.last)).foregroundStyle(OrbitTokens.Palette.text3)
            HStack(spacing: 0) {
                Text(at + SC.separator).foregroundStyle(OrbitTokens.Palette.text1)
                Text(state).foregroundStyle(view.tag.map { $0.tone == .mute ? OrbitTokens.Palette.text1 : $0.tone.color }
                                            ?? OrbitTokens.Palette.text1)
                if lastRun.sessionId != nil {
                    Text(" ")
                    Button(l10n.t(SC.Inspector.openRun)) { model.showScheduleRun(schedule.id, runID: lastRun.id) }
                    .buttonStyle(.plain).foregroundStyle(OrbitTokens.Palette.brand)
                    .accessibilityIdentifier("schedule-card-open-run")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func chip(_ text: String) -> some View {
        Text(text).font(.orbitMeta)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(Color.secondary.opacity(0.1), in: Capsule())
    }

    private func door(_ title: String, prominent: Bool = false, _ action: @escaping () async -> Void) -> some View {
        Button {
            busy = true
            Task { @MainActor in
                await action()
                busy = false
            }
        } label: {
            ScheduleSmallDoor(title: title, prominent: prominent)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("schedule-card-door-\(title)")
    }
}
