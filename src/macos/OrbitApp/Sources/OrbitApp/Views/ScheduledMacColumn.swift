#if os(macOS)
import SwiftUI
import OrbitKit

// The Mac's Scheduled column after a row click, as the web's (docs/mocks/schedule-run-session, owner 2026-12-03; the
// board's "macOS: the same as ① in its inspector column"): a run's row opens that run's session, a schedule's row its
// change conversation led by a card of the schedule as it is now. Both have the same head — the title, Schedule › back
// to the schedule's detail, Open ↗ to the session page, and one line of when · state · where · engine — and the
// session page's own transcript and composer. The web's RunPane and NotStartedPane (ScheduledPage.tsx), in its words
// (`ScheduleCopy.RunPane`, `ScheduleCopy.NotStarted`).

private typealias SC = ScheduleCopy

private let underWayStates: Set<String> = ["QUEUED", "RUNNING", "AWAITING_APPROVAL"]

private func capitalFirst(_ text: String) -> String { text.prefix(1).uppercased() + text.dropFirst() }
private func lowerFirst(_ text: String) -> String { text.prefix(1).lowercased() + text.dropFirst() }

/// How long until a run, for the Not started card: "35 min", "20 h 40 min", "3 days" (web `scheduleLeftText`).
func scheduleLeftText(_ seconds: TimeInterval) -> String {
    let minutes = max(1, Int((seconds / 60).rounded(.up)))
    if minutes < 60 { return ScheduleDisplay.fill(SC.NotStarted.leftMinutes, ["minutes": "\(minutes)"]) }
    let hours = minutes / 60
    if hours >= 48 { return ScheduleDisplay.fill(SC.NotStarted.leftDays, ["days": "\(Int((Double(hours) / 24).rounded()))"]) }
    let rest = minutes % 60
    return rest > 0
        ? ScheduleDisplay.fill(SC.NotStarted.leftHours, ["hours": "\(hours)", "minutes": "\(rest)"])
        : ScheduleDisplay.fill(SC.NotStarted.leftWholeHours, ["hours": "\(hours)"])
}

// MARK: - the head

/// Title, Schedule ›, Open ↗ and the facts line (01 ① and 02 ①, dashed red).
private struct ScheduleColumnHead: View {
    let title: String
    let facts: [String]
    let state: String
    let stateTone: Color?
    let onSchedule: () -> Void
    let onOpen: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(title).font(.title3.weight(.bold)).lineLimit(1)
                Spacer(minLength: 8)
                Button(SC.RunPane.schedule, action: onSchedule)
                    .buttonStyle(.plain).foregroundStyle(Color.scheduleAccent)
                    .accessibilityIdentifier("schedule-column-schedule")
                if let onOpen {
                    Button(SC.RunPane.openSession, action: onOpen)
                        .buttonStyle(.plain).foregroundStyle(Color.scheduleAccent)
                        .accessibilityIdentifier("schedule-column-open")
                }
            }
            .font(.orbitSubtext)
            factsLine
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.schedulePanelFill)
        .overlay(alignment: .bottom) { Divider() }
    }

    /// "Today 06:00 · **New** · ran 24 min · orbit-ws01 · Codex": the state bold, in its tone.
    private var factsLine: some View {
        let before = facts.first.map { "\($0)\(SC.separator)" } ?? ""
        let after = facts.dropFirst().map { "\(SC.separator)\($0)" }.joined()
        return (Text(before) + Text(state).bold().foregroundColor(stateTone ?? .primary) + Text(after))
            .font(.orbitLabel).foregroundStyle(.secondary).lineLimit(1)
            .accessibilityIdentifier("schedule-column-facts")
    }
}

/// The session's transcript and composer, as the session page draws them (01 ①: "drawn as a normal session").
private struct ScheduleColumnSession: View {
    @Environment(AppModel.self) private var model
    let sessionID: String
    let placeholder: String
    var headCard: AnyView? = nil

    var body: some View {
        VStack(spacing: 0) {
            if let console = model.consoleRegistry?.peek(sessionID) {
                WikiChatConversation(console: console, registry: model.consoleRegistry)
                    .environment(\.scheduleHeadCard, headCard)
                ComposerBand {
                    ComposerView(console: console, emptyPlaceholder: placeholder)
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: sessionID) {
            _ = model.consoleRegistry?.model(for: sessionID, agentID: model.agentID(for: sessionID))
            model.scheduled?.columnSessionID = sessionID
            model.syncConsoleFocus()
        }
        .onDisappear {
            if model.scheduled?.columnSessionID == sessionID { model.scheduled?.columnSessionID = nil }
            model.syncConsoleFocus()
        }
    }
}

// MARK: - a run's session (01 ① – ④)

/// A run with a session: its head and the session. A run without one opens `ScheduleNotStartedPane` instead.
struct ScheduleRunPane: View {
    @Environment(AppModel.self) private var model
    let schedule: ScheduleView
    let run: ScheduleRunView
    let sessionID: String

    var body: some View {
        let scheduled = model.scheduled
        let session = model.session(id: sessionID)
        let now = Date()
        let zone = scheduled?.timezone ?? TimeZone.current.identifier
        let underWay = underWayStates.contains(run.state)
        let facts = ScheduleDisplay.runFindingFacts(run, findings: scheduled?.detail(schedule.id)?.findings ?? [])
        let view = ScheduleDisplay.runCircle(state: run.state, newFinding: facts.newFinding)
        let started = run.startedAt.flatMap(ScheduleDisplay.parse)
        let minutes = { (from: Date, to: Date) in max(0, Int((to.timeIntervalSince(from) / 60).rounded())) }
        let state: String = run.state == "RUNNING" && started != nil
            ? capitalFirst(ScheduleDisplay.fill(SC.Row.runningFor, ["minutes": "\(minutes(started!, now))"]))
            : view.tag?.text ?? SC.runStates[run.state] ?? run.state
        let took = !underWay ? started.flatMap { s in
            run.endedAt.flatMap(ScheduleDisplay.parse).map {
                ScheduleDisplay.fill(SC.RunPane.took, ["minutes": "\(minutes(s, $0))"])
            }
        } : nil
        let engine = (session?.engine ?? schedule.engine).map(ProviderEngines.cliName)
        let at = (started ?? ScheduleDisplay.parse(run.plannedAt)).map { ScheduleDisplay.whenText($0, now: now, timezone: zone) }
        let gone = session?.deletedAt != nil
        let tone: Color? = underWay ? Optional(Color.scheduleAccent) : view.tag.map { $0.tone == .mute ? Color.primary : $0.tone.color }
        VStack(spacing: 0) {
            ScheduleColumnHead(
                title: schedule.title,
                facts: [at, took, schedule.workspaceName, engine].compactMap { $0 },
                state: state,
                stateTone: tone,
                onSchedule: { scheduled?.inspectedAsSchedule = true },
                onOpen: gone ? nil : { model.openScheduleRun(sessionID: sessionID) })
            if gone {
                VStack(alignment: .leading, spacing: 6) {
                    Text(SC.RunPane.sessionGone).font(.orbitLabel).foregroundStyle(.secondary)
                    Text(ScheduleDisplay.runLine(state: run.state, summary: run.summary, failureReason: run.failureReason,
                                                 reasonText: run.reasonText))
                        .font(.orbitSubtext)
                }
                .padding(16)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .accessibilityIdentifier("schedule-run-pane-gone")
            } else {
                ScheduleColumnSession(sessionID: sessionID, placeholder: SC.RunPane.placeholder)
            }
        }
        .accessibilityIdentifier("schedule-run-pane")
    }
}

// MARK: - a schedule before a run (02 ① – ⑤)

/// A schedule's column before a run: the same head over its change conversation, led by the Not started card. Nothing
/// is made by the click: the first message opens the conversation, as Change… does. `run` is a run that never had a
/// session (skipped, missed, or queued and not started yet): the card says what it was.
struct ScheduleNotStartedPane: View {
    @Environment(AppModel.self) private var model
    let schedule: ScheduleView
    let run: ScheduleRunView?
    @State private var change: ScheduleChangeConversationResponse?
    @State private var openedSessionID: String?

    var body: some View {
        let scheduled = model.scheduled
        let s = scheduled?.detail(schedule.id)?.schedule ?? schedule
        let sessionID = openedSessionID ?? change?.sessionId
        let session = sessionID.flatMap { model.session(id: $0) }
        let now = Date()
        let zone = scheduled?.timezone ?? TimeZone.current.identifier
        let isWhen = s.rule.condition != nil
        let at = (run?.plannedAt ?? (isWhen ? nil : s.nextDueAt)).flatMap(ScheduleDisplay.parse)
            .map { ScheduleDisplay.whenText($0, now: now, timezone: zone) }
        let state = run.map { SC.runStates[$0.state] ?? $0.state } ?? (isWhen ? SC.NotStarted.waiting : SC.NotStarted.state)
        let tone: Color? = run.flatMap { ScheduleDisplay.runCircle(state: $0.state).tag?.tone.color }
            ?? (isWhen ? ScheduleDisplay.TagTone.held.color : nil)
        let engine = (session?.engine ?? s.engine).map(ProviderEngines.cliName)
        let card = AnyView(ScheduleNotStartedCard(schedule: s, opening: change?.opening, run: run))
        VStack(spacing: 0) {
            ScheduleColumnHead(
                title: s.title,
                facts: [at, s.workspaceName, engine].compactMap { $0 },
                state: state,
                stateTone: tone,
                onSchedule: { scheduled?.inspectedAsSchedule = true },
                onOpen: sessionID.map { id in { model.route(to: .session(id)) } })
            if let sessionID {
                ScheduleColumnSession(sessionID: sessionID, placeholder: SC.ChangeConversation.placeholder,
                                      headCard: card)
            } else if change != nil {
                ScheduleChangeStart(schedule: s, card: card) { openedSessionID = $0 }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: schedule.id) { change = await scheduled?.changeConversation(schedule.id) }
        .accessibilityIdentifier("schedule-not-started-pane")
    }
}

/// Before the change conversation exists: the card and what can change, over the session page's whole composer (owner
/// 2026-12-04: the real composer, not a box of its own). Its first message, with the model, mode and files picked,
/// opens the conversation (`POST /schedules/:id/change`), which the column then draws in place.
private struct ScheduleChangeStart: View {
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
                VStack(alignment: .leading, spacing: 12) {
                    card
                    Text(SC.ChangeConversation.tail)
                        .font(.orbitSubtext).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 4)
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let draft {
                ComposerBand {
                    ComposerView(console: draft, emptyPlaceholder: SC.ChangeConversation.placeholder)
                }
                .onAppear { draft.wikiChat = composing }
                .onDisappear { draft.wikiChat = nil }
            }
        }
        .accessibilityIdentifier("schedule-change-start")
        .task(id: agent?.id) {
            guard draft == nil, let registry = model.consoleRegistry, let agent, let agents = model.agents else { return }
            let made = registry.draftModel(
                for: agent, defaultModel: agents.effectiveDefaultModel(for: agent),
                configuredProviders: agents.configuredProviders,
                configuredProvidersLoaded: agents.configuredProvidersLoaded,
                providerPools: agents.providerPools, sharedPools: agents.sharedPools,
                modelCatalog: agents.modelCatalog(for: agent.runnerId),
                accountDefaultEffort: model.user?.preferences?.defaultEffort) { _ in }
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
        let reading = run == nil ? schedule.condition.flatMap { ConditionDisplay.rowReading($0, now: now) } : nil
        let end = condition != nil && run == nil ? ScheduleDisplay.endText(s, now: now, timezone: zone) : nil
        let why = run.map { ScheduleDisplay.runLine(state: $0.state, summary: $0.summary, failureReason: $0.failureReason,
                                                    reasonText: $0.reasonText) }
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Circle()
                    .fill(condition != nil && run == nil ? Color.orange : Color.secondary.opacity(0.6))
                    .frame(width: 7, height: 7)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
                Text(title(s, now: now, zone: zone)).font(.orbitSubtext.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let why, let run, why != SC.runStates[run.state] {
                Text(why).font(.orbitSubtext).fixedSize(horizontal: false, vertical: true)
            }
            if reading != nil || end != nil {
                HStack(spacing: 6) {
                    if let value = reading?.value { chip(ScheduleDisplay.fill(SC.NotStarted.reading, ["value": value])) }
                    if let age = reading?.age { chip(ScheduleDisplay.fill(SC.NotStarted.checked, ["age": age])) }
                    if let end { chip(end) }
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                fact(SC.ChangeConversation.does, detail?.readBack ?? opening?.does ?? s.intent, clip: true)
                if let opening {
                    if condition == nil { fact(SC.ChangeConversation.when, opening.when) }
                    fact(SC.ChangeConversation.runsIn, opening.runsIn)
                    fact(SC.ChangeConversation.may, opening.may)
                }
                if let note = s.note, !note.isEmpty { fact(SC.NotStarted.notes, note, clip: true) }
                if let lastRun, lastRun.id != run?.id { last(lastRun, now: now, zone: zone) }
            }
            HStack(spacing: 10) {
                door(SC.Actions.runNow, prominent: true) {
                    let (_, started) = await scheduled?.runNowRun(s.id) ?? (nil, nil)
                    // The column becomes that run's session (02 ⑤).
                    if let started {
                        scheduled?.inspectedID = s.id
                        scheduled?.inspectedRunID = started.id
                    }
                }
                if s.state == "PAUSED" || s.state == "HELD" {
                    door(SC.Actions.resume) { await scheduled?.resume(s.id) }
                } else {
                    door(SC.Actions.pause) { await scheduled?.pause(s.id) }
                }
            }
            .disabled(busy)
            if let error = scheduled?.errorText {
                Text(error).font(.orbitLabel).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.scheduleCardFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.scheduleCardEdge))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("schedule-not-started-card")
    }

    private func title(_ s: ScheduleView, now: Date, zone: String) -> String {
        if let run {
            let when = ScheduleDisplay.parse(run.plannedAt).map { ScheduleDisplay.whenText($0, now: now, timezone: zone) } ?? ""
            return ScheduleDisplay.fill(SC.NotStarted.skipped, ["state": SC.runStates[run.state] ?? run.state, "when": when])
        }
        if s.state == "PAUSED" { return SC.NotStarted.paused }
        if s.state == "HELD" {
            let clause = ScheduleDisplay.heldClause(s.heldReason, workspace: s.workspaceName)?.clause ?? SC.runStates["HELD"] ?? ""
            return ScheduleDisplay.fill(SC.NotStarted.held, ["clause": clause])
        }
        if let condition = s.rule.condition {
            return ScheduleDisplay.fill(SC.NotStarted.waitingFor, ["condition": lowerFirst(condition.text)])
        }
        if let next = s.nextDueAt.flatMap(ScheduleDisplay.parse) {
            return ScheduleDisplay.fill(SC.NotStarted.next, [
                "when": lowerFirst(ScheduleDisplay.whenText(next, now: now, timezone: zone)),
                "left": scheduleLeftText(next.timeIntervalSince(now)),
            ])
        }
        return SC.NotStarted.noNext
    }

    private func fact(_ label: String, _ text: String, clip: Bool = false) -> some View {
        ScheduleFactRow(label: label) {
            Text(text).lineLimit(clip ? 2 : nil).truncationMode(.tail)
        }
        .font(.orbitSubtext)
    }

    /// "Last  Today 06:00 · New · Open run ›": Open run › shows that run's session in this column.
    private func last(_ lastRun: ScheduleRunView, now: Date, zone: String) -> some View {
        let facts = ScheduleDisplay.runFindingFacts(lastRun, findings: model.scheduled?.detail(schedule.id)?.findings ?? [])
        let view = ScheduleDisplay.runCircle(state: lastRun.state, newFinding: facts.newFinding)
        let at = ScheduleDisplay.parse(lastRun.startedAt ?? lastRun.plannedAt)
            .map { ScheduleDisplay.whenText($0, now: now, timezone: zone) } ?? ""
        let state = view.tag?.text ?? SC.runStates[lastRun.state] ?? lastRun.state
        return ScheduleFactRow(label: SC.NotStarted.last) {
            HStack(spacing: 0) {
                Text(at + SC.separator)
                Text(state).foregroundStyle(view.tag.map { $0.tone == .mute ? Color.secondary : $0.tone.color } ?? .primary)
                if lastRun.sessionId != nil {
                    Text(" ")
                    Button(SC.Inspector.openRun) {
                        model.scheduled?.inspectedID = schedule.id
                        model.scheduled?.inspectedRunID = lastRun.id
                    }
                    .buttonStyle(.plain).foregroundStyle(Color.scheduleAccent)
                    .accessibilityIdentifier("schedule-card-open-run")
                }
            }
        }
        .font(.orbitSubtext)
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
            Text(title).font(.orbitControl.weight(.medium)).frame(maxWidth: .infinity).padding(.vertical, 6)
                .foregroundStyle(prominent ? Color.white : Color.primary)
                .background(prominent ? Color.accentColor : Color.scheduleCardFill,
                            in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(prominent ? Color.clear : Color.scheduleCardEdge))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("schedule-card-door-\(title)")
    }
}
#endif
