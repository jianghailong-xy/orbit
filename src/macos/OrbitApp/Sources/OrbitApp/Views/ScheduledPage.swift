import SwiftUI
import OrbitKit

// The Scheduled page on a phone (docs/mocks/scheduled-tasks/01-board.png ② ③ ⑧, 02-agent-first.png ③): a timeline
// in the manner of Reminders' Scheduled list — grouped by the day each schedule next runs, the circle its state — a
// detail panel from the bottom for a row, and a line at the end that takes one sentence. The page is the web's
// (`ScheduledPage.tsx`) in behaviour; every word and rule is OrbitKit's. The Mac draws the same rows, detail and
// draft panel in its own columns (ScheduledMacPage.swift, the web board docs/mocks/scheduled-tasks/web/01-board.png).

private typealias SC = ScheduleCopy

/// A row's state as a circle (board 01 ② 2): open is to come, the blue arc runs, a grey tick did nothing new, a
/// green tick found something, red failed, amber is held, dashed is a draft, faint is paused.
struct ScheduleCircleGlyph: View {
    let view: ScheduleDisplay.CircleView
    var size: CGFloat = 22
    @Environment(\.liveRowCues) private var liveRowCues

    var body: some View {
        if view.gauge {
            // A condition's row (condition-triggers board ④ ③): a gauge in place of the circle, amber when it
            // cannot be read, faint when paused.
            Image(systemName: "gauge.with.dots.needle.33percent")
                .font(.title3.weight(.medium))
                .foregroundStyle(view.circle == .held ? Color.orange
                                 : view.circle == .paused ? Color.secondary.opacity(0.5) : Color.accentColor)
                .frame(width: size, height: size)
                .accessibilityHidden(true)
        } else {
            circleBody
        }
    }

    private var circleBody: some View {
        ZStack {
            switch view.circle {
            case .open:
                Circle().strokeBorder(Color.secondary.opacity(0.45), lineWidth: 1.5)
            case .running:
                Circle().strokeBorder(Color.secondary.opacity(0.25), lineWidth: 1.5)
                #if os(macOS)
                SpinnerGlyph(color: .accentColor, size: size)
                #else
                // Turned by the clock at 30 Hz, for `SpinnerGlyph`'s reasons; one turn takes the web's 1.2 s.
                TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: !liveRowCues)) { context in
                    Circle().trim(from: 0, to: 0.3)
                        .stroke(Color.accentColor, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        .rotationEffect(.degrees(context.date.timeIntervalSinceReferenceDate
                            .truncatingRemainder(dividingBy: 1.2) / 1.2 * 360 - 90))
                        .padding(1)
                }
                #endif
            case .done:
                Circle().strokeBorder(Color.secondary.opacity(0.45), lineWidth: 1.5)
            case .new:
                Circle().fill(Color.green)
            case .failed:
                Circle().fill(Color.red)
            case .held:
                Circle().strokeBorder(Color.orange, lineWidth: 1.5)
            case .draft:
                Circle().strokeBorder(Color.secondary.opacity(0.6), style: StrokeStyle(lineWidth: 1.5, dash: [3, 2.5]))
            case .paused:
                Circle().strokeBorder(Color.secondary.opacity(0.22), lineWidth: 1.5)
            case .muted:
                Circle().strokeBorder(Color.secondary.opacity(0.25), lineWidth: 1.5)
            }
            if view.mark == .clock {
                // A queued run: clock hands inside the ring, which is the clock's face.
                ScheduleClockHands()
                    .stroke(markColor, style: StrokeStyle(lineWidth: 1.6, lineCap: .round, lineJoin: .round))
                    .padding(size * 0.2)
            } else if let mark = view.mark {
                Image(systemName: mark == .check ? "checkmark" : "exclamationmark")
                    .font(.orbitMeta.weight(.heavy))
                    .foregroundStyle(markColor)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private var markColor: Color {
        switch view.circle {
        case .new, .failed: return .white
        case .held: return .orange
        case .muted: return Color.secondary.opacity(0.5)
        default: return .secondary
        }
    }
}

/// A clock's two hands, pointing at about four o'clock, for a queued run's circle.
private struct ScheduleClockHands: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.midX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.midX, y: rect.midY))
        path.addLine(to: CGPoint(x: rect.midX + rect.width * 0.32, y: rect.midY + rect.height * 0.2))
        return path
    }
}

/// A door of Scheduled's right column as the web draws it: a small button (`.orbit-button-small`, 24 tall, corners 6,
/// 14 type), brand-filled when it is the primary one, else white with the border and the text in the first colour.
/// On a phone's page (schedule-run-session-ios ③) it is the sheet's door: 38 tall, the tint on a grey fill.
struct ScheduleSmallDoor: View {
    let title: String
    var prominent = false

    var body: some View {
        #if os(iOS)
        Text(title).font(.orbitControl.weight(.medium)).lineLimit(1)
            .frame(maxWidth: .infinity).frame(height: 38)
            .foregroundStyle(prominent ? Color.white : Color.accentColor)
            .background(prominent ? Color.accentColor : Color.secondary.opacity(0.12),
                        in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .contentShape(Rectangle())
        #else
        Text(title).font(.orbitScheduleProse).lineLimit(1)
            .frame(maxWidth: .infinity).frame(height: 24)
            .foregroundStyle(prominent ? Color.white : OrbitTokens.Palette.text1)
            .background(prominent ? OrbitTokens.Palette.brand : OrbitTokens.Palette.bgBase,
                        in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous)
                .strokeBorder(prominent ? Color.clear : OrbitTokens.Palette.border))
            .contentShape(Rectangle())
        #endif
    }
}

extension Color {
    /// The detail panel's ground and its blocks': the grouped greys on a phone, the window's and a control's on a Mac.
    static var schedulePanelFill: Color {
        #if os(iOS)
        Color(uiColor: .systemGroupedBackground)
        #else
        Color.secondary.opacity(0.06)
        #endif
    }

    /// The edge a block and a door have on the Mac's panel (web inspector's bordered blocks); none on a phone.
    static var scheduleCardEdge: Color {
        #if os(iOS)
        Color.clear
        #else
        Color.secondary.opacity(0.25)
        #endif
    }

    static var scheduleCardFill: Color {
        #if os(iOS)
        Color(uiColor: .secondarySystemGroupedBackground)
        #else
        Color(nsColor: .controlBackgroundColor)
        #endif
    }
}

extension ScheduleDisplay.TagTone {
    var color: Color {
        switch self {
        case .new: return .green
        case .fail: return .red
        case .held: return .orange
        case .mute: return .secondary
        }
    }
}

/// A schedule row's last run (docs/mocks/schedule-last-run ②④): a dot and the result in the run's tone, then why.
/// "● Last run yesterday 10:00 · Changed · Bumped claude-code to 2.1.310"; one line, the tail gives way.
struct ScheduleLastRunText: View {
    let line: ScheduleDisplay.LastRunLine

    var body: some View {
        HStack(alignment: .center, spacing: 5) {
            Circle().fill(line.tone == .mute ? Color.secondary.opacity(0.5) : line.tone.color)
                .frame(width: 6, height: 6)
            (Text(line.when + SC.separator)
             + Text(line.state).fontWeight(.semibold).foregroundColor(line.tone.color)
             + Text(line.detail.map { SC.separator + $0 } ?? ""))
                .truncationMode(.tail)
        }
        .font(.orbitLabel)
        .foregroundStyle(.secondary)
        .lineLimit(1)
        .accessibilityIdentifier("schedule-row-last-run")
    }
}

/// "02:00": a row's time column, 24-hour, in the viewer's zone.
func scheduleClock(_ iso: String?) -> String {
    guard let iso, let at = ScheduleDisplay.parse(iso) else { return "" }
    return ScheduleDisplay.localParts(at, timezone: TimeZone.current.identifier).time
}

/// One row of the timeline.
struct ScheduleRowModel: Identifiable {
    let id: String
    let circle: ScheduleDisplay.CircleView
    let title: String
    let line: String
    /// The planned end, on its own line so the row's line never cuts it off.
    var end: String? = nil
    /// How the schedule's last run went; nil on a run's own row, a draft's, or one that never ran.
    var last: ScheduleDisplay.LastRunLine? = nil
    let repeats: Bool
    let time: String
    let draft: Bool
    let paused: Bool
    /// The schedule this row opens, for the Mac's selected row; nil for a draft.
    var scheduleID: String? = nil
    /// The run a run's (or a missed streak's) row stands for: the Mac tints that row when it was clicked.
    var runID: String? = nil
    /// Who sees it and who is in charge, in a team.
    var standing: WorkStanding? = nil
    /// A condition's row: the newest reading and its age, where a timed row shows its time (board ④ ②).
    var reading: ConditionDisplay.RowReading? = nil
    /// What the row stands for: its swipes and long-press menu act on it.
    let kind: ScheduleRowKind
    let open: () -> Void
}

/// The timeline's rows, the web's `rowOf`: one builder for the phone and the Mac. `wide` is the Mac's (and the
/// web's) long row line, `scheduleRowLine`; the phone keeps its short line.
enum ScheduleTimelineRows {
    @MainActor
    static func rows(_ group: ScheduleDisplay.TimelineGroup, scheduled: ScheduledModel, now: Date,
                     wide: Bool, l10n: OrbitL10n, openTask: @escaping (String) -> Void = { _ in },
                     openColumn: @escaping (ScheduleColumnAddress) -> Void = { _ in }) -> [ScheduleRowModel] {
        let runs = scheduled.timelineRuns
        return ScheduleDisplay.collapseMissedItems(group.items).map { entry -> ScheduleRowModel in
            guard case .item(let item) = entry else {
                // A streak of missed slots is one faint row: "4 slots missed, 01:00–04:00".
                guard case .missed(let s, let missedRuns, let at) = entry, let first = missedRuns.first else { fatalError() }
                return ScheduleRowModel(
                    id: "\(group.id)-missed-\(first.id)",
                    circle: ScheduleDisplay.runCircle(state: first.state, newFinding: false, l10n: l10n),
                    title: s.title,
                    line: ScheduleDisplay.missedText(missedRuns, timezone: scheduled.timezone, l10n: l10n),
                    repeats: false, time: scheduleClock(at), draft: false, paused: wide,
                    scheduleID: wide ? nil : s.id, runID: first.id,
                    kind: .run(s, first),
                    open: { Self.select(s.id, scheduled, run: first.id, openColumn: openColumn) })
            }
            switch item {
            case .task(let t):
                return ScheduleRowModel(
                    id: "\(group.id)-\(item.id)",
                    circle: ConditionDisplay.circle(cantRead: t.condition.cantRead, l10n: l10n),
                    title: t.title, line: ConditionDisplay.taskRowLine(t, l10n: l10n), repeats: false, time: "",
                    draft: false, paused: false,
                    reading: t.condition.cantRead ? nil : ConditionDisplay.rowReading(t.condition, now: now, l10n: l10n),
                    kind: .task(t.id),
                    open: { openTask(t.id) })
            case .draft(let card, let at):
                let rule = card.when?.rule ?? .daily(time: "")
                let accessLevel = card.may?.accessLevel ?? "CHECK_ONLY"
                return ScheduleRowModel(
                    id: "\(group.id)-\(item.id)",
                    circle: ScheduleDisplay.scheduleCircle(state: "ACTIVE", consecutiveFailures: 0, draft: true, l10n: l10n),
                    title: card.title ?? "",
                    line: wide
                        ? ScheduleDisplay.rowLine(rule: rule, workspaceName: card.runsIn?.workspaceName,
                                                  accessLevel: accessLevel, state: "ACTIVE", heldReason: nil, draft: true, l10n: l10n)
                        : ScheduleDisplay.phoneRowLine(rule: rule, workspaceName: card.runsIn?.workspaceName,
                                                       accessLevel: accessLevel, state: "ACTIVE", heldReason: nil,
                                                       draft: true, l10n: l10n),
                    repeats: ScheduleDisplay.ruleRepeats(rule), time: scheduleClock(at), draft: true, paused: false,
                    kind: .draft(card),
                    open: {
                        scheduled.inspectedID = nil
                        scheduled.draftPanel = ScheduledModel.DraftPanel(sessionID: card.askedBySessionId ?? card.id,
                                                                         typed: card.intent ?? "")
                    })
            case .run(let s, let run, _, let ahead):
                let underWay = ["QUEUED", "RUNNING", "AWAITING_APPROVAL"].contains(run.state)
                let facts = ScheduleDisplay.runFindingFacts(run, findings: scheduled.detail(s.id)?.findings ?? [])
                var minutes: Int?
                if run.state == "RUNNING", let started = run.startedAt.flatMap(ScheduleDisplay.parse) {
                    minutes = max(0, Int(now.timeIntervalSince(started) / 60))
                }
                // A Run now says what it replaces, a slot waiting behind a run under way says for which
                // (docs/mocks/schedule-run-now-covers-slot); the phone keeps its short line.
                let line = ScheduleDisplay.runRowLine(s, run, timezone: scheduled.timezone, agentName: s.agentName,
                                                      runningMinutes: minutes, ahead: ahead, notified: facts.notified,
                                                      phone: !wide, l10n: l10n)
                return ScheduleRowModel(
                    id: "\(group.id)-\(item.id)",
                    circle: ScheduleDisplay.runCircle(state: run.state, newFinding: facts.newFinding, behind: ahead != nil, l10n: l10n),
                    title: s.title,
                    line: line,
                    repeats: underWay && run.trigger != "MANUAL" && ScheduleDisplay.ruleRepeats(s.rule),
                    time: scheduleClock(run.plannedAt),
                    // A past run is drawn faint, as the web's `is-past` row.
                    draft: false, paused: wide && !underWay, scheduleID: wide ? nil : s.id, runID: run.id, standing: s.standing,
                    kind: .run(s, run),
                    open: { Self.select(s.id, scheduled, run: run.id, openColumn: openColumn) })
            case .schedule(let s, let at):
                let inPaused = group.key == .paused
                // A failing schedule is tagged on its own row on the day of its next run (owner 2026-11-19), with
                // that run's time; the circle drops the tag while a run of it is under way.
                let circle = ScheduleDisplay.scheduleCircle(s, runs: runs, l10n: l10n)
                let time = inPaused ? "" : scheduleClock(at)
                let pausedAt = s.pausedAt.flatMap(ScheduleDisplay.parse) ?? Self.pausedAt(scheduled.detail(s.id))
                let last = ScheduleDisplay.lastRunLine(s, now: now, timezone: scheduled.timezone, phone: !wide, l10n: l10n)
                if case .when = s.rule {
                    // A WHEN rule (condition-triggers board ④): "↻ When raw used above 90% · HPC", a gauge, and the
                    // newest reading with its age where a timed row has its time; "Can't read" at the head of its group.
                    var parts = [ScheduleDisplay.ruleText(s.rule, form: .long, l10n: l10n)]
                    if let name = s.workspaceName, !name.isEmpty { parts.append(name) }
                    if s.accessLevel != "CHECK_ONLY" { parts.append(ScheduleDisplay.accessCopy(s.accessLevel, l10n: l10n).label) }
                    let cantRead = s.condition?.cantRead == true
                    return ScheduleRowModel(
                        id: "\(group.id)-\(item.id)",
                        circle: circle,
                        title: s.title, line: parts.joined(separator: SC.separator), last: last, repeats: true,
                        time: "", draft: false, paused: inPaused, scheduleID: s.id,
                        standing: s.standing,
                        reading: cantRead || inPaused ? nil : s.condition.flatMap { ConditionDisplay.rowReading($0, now: now, l10n: l10n) },
                        kind: .schedule(s),
                        open: { Self.select(s.id, scheduled, openColumn: openColumn) })
                }
                return ScheduleRowModel(
                    id: "\(group.id)-\(item.id)",
                    circle: circle,
                    title: s.title,
                    line: wide
                        ? ScheduleDisplay.rowLine(rule: s.rule, workspaceName: s.workspaceName, accessLevel: s.accessLevel,
                                                  state: s.state, heldReason: s.heldReason, agentName: s.agentName,
                                                  pausedAt: pausedAt, timezone: scheduled.timezone, l10n: l10n)
                        : ScheduleDisplay.phoneRowLine(rule: s.rule, workspaceName: s.workspaceName,
                                                       accessLevel: s.accessLevel, state: s.state,
                                                       heldReason: s.heldReason, pausedAt: pausedAt,
                                                       timezone: scheduled.timezone, l10n: l10n),
                    end: ScheduleDisplay.endText(s, now: now, timezone: scheduled.timezone, l10n: l10n),
                    last: last,
                    repeats: ScheduleDisplay.ruleRepeats(s.rule), time: time, draft: false, paused: inPaused,
                    scheduleID: s.id, standing: s.standing,
                    kind: .schedule(s),
                    open: { Self.select(s.id, scheduled, openColumn: openColumn) })
            }
        }
    }

    @MainActor
    private static func select(_ id: String, _ scheduled: ScheduledModel, run: String? = nil,
                               openColumn: (ScheduleColumnAddress) -> Void) {
        scheduled.draftPanel = nil
        scheduled.changeDraft = nil
        #if os(iOS)
        // A phone pushes the row's column onto the Scheduled stack, a regular iPad shows it in its detail column:
        // a run's session, or the schedule's Not started column (docs/mocks/schedule-run-session-ios ①–④). Its
        // Schedule opens the sheet.
        scheduled.inspectedID = nil
        openColumn(ScheduleColumnAddress(scheduleID: id, runID: run))
        #else
        scheduled.inspectedID = id
        scheduled.inspectedRunID = run
        #endif
        scheduled.notePick()
    }

    /// When a schedule was paused: its newest revision that paused it.
    private static func pausedAt(_ detail: ScheduleDetailResponse?) -> Date? {
        detail?.history.first { $0.after["state"]?.stringValue == "PAUSED" }.flatMap { ScheduleDisplay.parse($0.createdAt) }
    }
}

/// Mine | Team over the timeline, each with what it lists counted.
struct ScheduleScopeBar: View {
    let scheduled: ScheduledModel

    var body: some View {
        WorkScopeBar(scope: scheduled.workScope, mine: count(scheduled.schedules), team: count(scheduled.teamSchedules)) {
            scheduled.workScope = $0
        }
    }

    private func count(_ schedules: [ScheduleView]) -> Int { schedules.filter { $0.state != "ENDED" }.count }
}

#if os(iOS)
struct ScheduledPage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    /// A row pushes its page on this stack (a phone's, and a compact iPad's); a regular iPad's detail column shows it.
    var pushesColumn = false
    @State private var typed = ""
    @State private var asking = false
    @State private var chosenWorkspace: String?
    /// The schedule a row's swipe or menu asked to delete, and the run it asked to stop, while the question is up.
    @State private var deleting: ScheduleView?
    @State private var stopping: ScheduleRunView?
    /// The schedule a row's menu asked to rename, and the alert's text.
    @State private var renaming: ScheduleView?
    @State private var renameDraft = ""
    /// The round swipe buttons need the compact list (as the session list's do); a regular-width one keeps the system's.
    @Environment(\.horizontalSizeClass) private var hSize
    @State private var rowSwipe = RowSwipeState()
    @FocusState private var typing: Bool

    var body: some View {
        Group {
            if let scheduled = model.scheduled {
                content(scheduled)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
    }

    private func content(_ scheduled: ScheduledModel) -> some View {
        @Bindable var scheduled = scheduled
        let now = Date()
        let groups = scheduled.timeline(now: now)
        return List {
            // One flat ForEach over the page's rows, headers included: the shape every List here keeps
            // (ListRowShapeTests), no `if` and no second ForEach under it.
            ForEach(pageRows(scheduled, groups: groups, now: now)) { row in
                switch row {
                case .header:
                    header(scheduled).listRowSeparator(.hidden)
                case .lead:
                    Text(model.accounts.nothingShared("scheduled task", in: scheduled.workScope) ?? l10n.t(SC.Empty.lead))
                        .font(.orbitSubtext).foregroundStyle(.secondary)
                        .listRowSeparator(.hidden)
                case .example(let example):
                    Button { typed = example } label: {
                        Text(example).font(.orbitSubtext).foregroundStyle(Color.accentColor)
                            .multilineTextAlignment(.leading)
                    }
                    .buttonStyle(.plain)
                case .waiting(let item):
                    ScheduleWaitingCardView(item: item).listRowSeparator(.hidden)
                case .condition(let item):
                    ConditionWaitingCardView(item: item).listRowSeparator(.hidden)
                case .group(let group):
                    groupHeader(group).listRowSeparator(.hidden)
                case .item(let item):
                    rowView(item, scheduled)
                case .quickAdd:
                    quickAdd(scheduled).listRowSeparator(.hidden)
                case .error(let text):
                    Text(text).font(.orbitLabel).foregroundStyle(.red).listRowSeparator(.hidden)
                }
            }
        }
        .listStyle(.plain)
        .softTopEdgeEffect()
        .environment(\.workScope, scheduled.workScope)
        .environment(\.defaultMinListRowHeight, 0)
        .rowSwipeList(rowSwipe)
        // A row's Delete and Stop ask first, as the detail panel's ⋯ → Delete does.
        .orbitConfirmation({ ScheduleDisplay.deleteTitle($0.title, l10n: l10n) },
                           isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                           presenting: deleting) { schedule in
            Button(l10n.t(SC.DeleteConfirm.confirm), role: .destructive) {
                Task { @MainActor in await scheduled.delete(schedule.id) }
            }
            Button(l10n.t(SC.DeleteConfirm.cancel), role: .cancel) {}
        } message: { _ in
            Text(l10n.t(SC.DeleteConfirm.body))
        }
        .orbitConfirmation({ _ in l10n.t(SC.StopConfirm.title) },
                           isPresented: Binding(get: { stopping != nil }, set: { if !$0 { stopping = nil } }),
                           presenting: stopping) { run in
            Button(l10n.t(SC.StopConfirm.confirm), role: .destructive) {
                Task { @MainActor in await scheduled.stop(runID: run.id, scheduleID: run.scheduleId) }
            }
            Button(l10n.t(SC.StopConfirm.cancel), role: .cancel) {}
        } message: { _ in
            Text(l10n.t(SC.StopConfirm.body))
        }
        .scheduleRenameAlert($renaming, draft: $renameDraft)
        .toolbar {
            // The chat (board scheduled-chat 01 part 4 ①): a sheet on a phone, the third column on a wide iPad.
            ToolbarItem(placement: .topBarTrailing) { PageAccountChip() }
            ToolbarItem(placement: .topBarTrailing) { ScheduledChatButton() }
        }
        .task {
            await scheduled.load()
            // A server that sends the window's runs with the list needs no other read to draw the page.
            if scheduled.listRuns == nil {
                for s in scheduled.schedules { await scheduled.loadDetail(s.id) }
            }
        }
        // While a row's page is pushed over the list, that page presents them (`ScheduleColumnPage`).
        .scheduledPresentations(scheduled, active: !pushesColumn || model.selectedScheduleColumn == nil)
        // A row's page pushed over the list covers it: its running circles hold still.
        .environment(\.liveRowCues, !pushesColumn || model.selectedScheduleColumn == nil)
        // The session the page draws is the one that streams (`AppModel.syncConsoleFocus`), by state and not by the
        // page's appearing, as on the Mac.
        .onChange(of: model.scheduledColumnSessionID, initial: true) { _, _ in model.syncConsoleFocus() }
        .onDisappear { model.syncConsoleFocus() }
    }

    /// The page's rows, in order: the head, then the empty page's lead and examples, or each group's header and
    /// rows; the line at the end; a refusal under it.
    private enum PageRow: Identifiable {
        case header
        case lead
        case example(String)
        case waiting(ScheduleWaitingItem)
        case condition(ConditionWaitingItem)
        case group(ScheduleDisplay.TimelineGroup)
        case item(ScheduleRowModel)
        case quickAdd
        case error(String)

        var id: String {
            switch self {
            case .header: return "header"
            case .lead: return "lead"
            case .example(let text): return "example-\(text)"
            case .waiting(let item): return "waiting-\(item.id)"
            case .condition(let item): return "condition-\(item.id)"
            case .group(let group): return "group-\(group.id)"
            case .item(let row): return row.id
            case .quickAdd: return "quick-add"
            case .error: return "error"
            }
        }
    }

    private func pageRows(_ scheduled: ScheduledModel, groups: [ScheduleDisplay.TimelineGroup],
                          now: Date) -> [PageRow] {
        var out: [PageRow] = [.header]
        // A condition's items (the can't-read card and the 30-day question, condition-triggers board ⑥ ①) and a
        // scheduled task's (failed, held, a run's approval, a run asking for more), whole, under the head: each answers
        // at its own door. There is no Waiting on you sheet (docs/mocks/waiting-on-you-removal; the owner, 2026-11-16);
        // the run's session draws its own.
        out += (model.ownerRequests?.conditionItems ?? []).map(PageRow.condition)
        out += (model.ownerRequests?.scheduleItems ?? []).map(PageRow.waiting)
        let empty = scheduled.loaded && scheduled.shownSchedules.isEmpty && scheduled.drafts.isEmpty
            && scheduled.shownWaitingTasks.isEmpty && scheduled.workspaceFilter == nil
        if empty {
            out += scheduled.workScope == .team ? [.lead] : [.lead, .quickAdd] + SC.Empty.examples.map { PageRow.example(l10n.t($0)) }
        } else {
            for group in groups {
                out.append(.group(group))
                out += rows(group, scheduled: scheduled, now: now).map(PageRow.item)
            }
            out.append(.quickAdd)
        }
        if let error = scheduled.errorText { out.append(.error(error)) }
        return out
    }

    /// "Scheduled 6" in the boards' blue, and the workspace filter under it (board 01 ②).
    private func header(_ scheduled: ScheduledModel) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text(l10n.t(SC.Page.title))
                    .font(.largeTitle.weight(.bold))
                    .foregroundStyle(Color.accentColor)
                Spacer()
                Text("\(scheduled.shownSchedules.count + scheduled.shownWaitingTasks.count)")
                    .font(.largeTitle.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("scheduled-count")
            }
            ScheduleScopeBar(scheduled: scheduled)
            Menu {
                Button(l10n.t(SC.Page.allWorkspaces)) { scheduled.workspaceFilter = nil }
                ForEach(scheduled.workspaces, id: \.id) { w in
                    Button(w.name) { scheduled.workspaceFilter = w.id }
                }
            } label: {
                HStack(spacing: 4) {
                    Text(scheduled.workspaceFilter.flatMap { id in scheduled.workspaces.first { $0.id == id }?.name }
                         ?? l10n.t(SC.Page.allWorkspaces))
                    Image(systemName: "chevron.down").font(.caption2.weight(.semibold))
                }
                .font(.orbitLabel)
                .foregroundStyle(.primary)
                .padding(.horizontal, 10).padding(.vertical, 5)
                .overlay(Capsule().strokeBorder(Color.secondary.opacity(0.35)))
            }
        }
        .padding(.top, 4)
    }

    /// "Today  Fri, Nov 14"; Paused grey.
    private func groupHeader(_ group: ScheduleDisplay.TimelineGroup) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(group.title)
                .font(.title3.weight(.bold))
                .foregroundStyle(group.key == .paused ? Color.secondary : Color.primary)
            if let subtitle = group.subtitle {
                Text(subtitle).font(.orbitSubtext).foregroundStyle(Color.secondary)
            }
            Spacer()
        }
        .textCase(nil)
        .padding(.top, 6)
    }

    private func rows(_ group: ScheduleDisplay.TimelineGroup, scheduled: ScheduledModel,
                      now: Date) -> [ScheduleRowModel] {
        ScheduleTimelineRows.rows(group, scheduled: scheduled, now: now, wide: false, l10n: l10n,
                                  openTask: { id in model.route(to: .task(id)) },
                                  openColumn: { model.selectedScheduleColumn = $0 })
    }

    private func rowView(_ row: ScheduleRowModel, _ scheduled: ScheduledModel) -> some View {
        swipeable(Button(action: row.open) {
            HStack(alignment: .top, spacing: 12) {
                ScheduleCircleGlyph(view: row.circle).padding(.top, 1)
                VStack(alignment: .leading, spacing: 3) {
                    // The title's line carries the tag and the time at its end (board 01 ②: "Failed ×3  02:00").
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(row.title)
                            .font(.orbitControl)
                            .italic(row.draft)
                            .foregroundStyle(row.draft || row.paused ? .secondary : .primary)
                            .lineLimit(2)
                        Spacer(minLength: 6)
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            if let tag = row.circle.tag, row.circle.circle != .done, row.circle.circle != .muted {
                                Text(tag.text).font(.orbitMeta.weight(.semibold)).foregroundStyle(tag.tone.color)
                            }
                            if let reading = row.reading {
                                // "6.9% · 1 min ago": how far from firing, and whether the probe is still alive.
                                (Text(reading.value).font(.orbitLabel.weight(.semibold)).foregroundColor(.primary)
                                 + Text(reading.age.map { "\(SC.separator)\($0)" } ?? "").font(.orbitLabel)
                                    .foregroundColor(.secondary))
                                    .monospacedDigit()
                                    .accessibilityIdentifier("schedule-row-reading")
                            } else if !row.time.isEmpty {
                                Text(row.time).font(.orbitLabel).foregroundStyle(.secondary).monospacedDigit()
                            }
                        }
                        .lineLimit(1)
                        .fixedSize()
                    }
                    // One line, the phone's short grammar; the tail gives way if it must.
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        if row.repeats { Text("↻").accessibilityHidden(true) }
                        Text(row.line).truncationMode(.tail)
                    }
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    // The planned end on its own line: "until 23:00 today · 3 runs left" is never the part cut off.
                    if let end = row.end {
                        Text(end).font(.orbitLabel).foregroundStyle(.secondary).accessibilityIdentifier("schedule-row-end")
                    }
                    if let last = row.last { ScheduleLastRunText(line: last) }
                    TeamRowLine(standing: row.standing)
                }
                TeamRowMark(standing: row.standing)
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("schedule-row"), row, scheduled)
    }

    /// The row's swipes and long-press menu, by its kind (`ScheduleRowActions`), on the row the List hosts: a
    /// `Button` does not pass them up from its label. iOS 26's compact list draws the session list's round buttons;
    /// elsewhere the system's.
    @ViewBuilder
    private func swipeable<V: View>(_ content: V, _ row: ScheduleRowModel, _ scheduled: ScheduledModel) -> some View {
        let actions = ScheduleRowActions(row.kind, model: model, scheduled: scheduled, l10n: l10n,
                                         askRename: { s in
                                             // Seeded in the action that presents the alert (SessionRenameAlert).
                                             renameDraft = s.title
                                             renaming = s
                                         },
                                         askDelete: { deleting = $0 }, askStop: { stopping = $0 },
                                         openTask: { id in model.route(to: .task(id)) })
        if #available(iOS 26.0, *), hSize == .compact, !(actions.leading.isEmpty && actions.trailing.isEmpty) {
            content
                .contextMenu { actions.menuContent }
                .circleSwipeActions(id: row.id, leading: actions.leading, trailing: actions.trailing,
                                    leadingFullSwipe: actions.leadingFullSwipe)
        } else {
            content
                .swipeActions(edge: .leading, allowsFullSwipe: actions.leadingFullSwipe) {
                    ForEach(actions.leading) { swipeButton($0) }
                }
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    ForEach(actions.trailing) { swipeButton($0) }
                }
                .contextMenu { actions.menuContent }
        }
    }

    /// A system swipe button: tinted, never `.destructive`, which would take the row away before Delete's or
    /// Stop's question is answered.
    private func swipeButton(_ action: RowSwipeAction) -> some View {
        Button(action: action.perform) { Label(action.title, systemImage: action.systemImage) }
            .tint(action.tint)
            .disabled(!action.isEnabled)
    }

    /// The line at the end (board 01 ② 3, ⑧): one sentence and the workspace it goes to. Not a form: an agent sets
    /// the schedule up from it in an ordinary conversation, and its card comes back here as a draft.
    private func quickAdd(_ scheduled: ScheduledModel) -> some View {
        let agents = model.orderedAgents
        let workspace = agents.first { $0.id == chosenWorkspace } ?? agents.first { $0.id == model.selectedAgentID }
            ?? agents.first
        return HStack(spacing: 10) {
            Image(systemName: "plus.circle.fill")
                .font(.title3)
                .foregroundStyle(Color.accentColor)
            TextField(l10n.t(SC.QuickAdd.placeholder), text: $typed)
                .font(.orbitControl)
                .focused($typing)
                .submitLabel(.send)
                .disabled(asking)
                .onSubmit {
                    let sentence = typed.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !sentence.isEmpty, let workspace else { return }
                    asking = true
                    Task { @MainActor in
                        if await scheduled.ask(sentence, workspaceID: workspace.id) { typed = "" }
                        asking = false
                    }
                }
                .accessibilityIdentifier("schedule-quick-add")
            if let workspace {
                Menu {
                    ForEach(agents) { agent in
                        Button(agent.name) { chosenWorkspace = agent.id }
                    }
                } label: {
                    Text(workspace.name)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .overlay(Capsule().strokeBorder(Color.secondary.opacity(0.35)))
                }
            }
        }
        .padding(.vertical, 6)
    }
}

#endif

#if os(iOS)
/// A row's page (docs/mocks/schedule-run-session-ios ①–④): a run with a session shows that session, anything else
/// the schedule's Not started column — as the Mac's `ScheduledMacDetail` decides. Its bar's Schedule opens the
/// schedule's sheet over it. `presents`: the page is on top of the stack, so it presents Scheduled's sheets.
struct ScheduleColumnPage: View {
    @Environment(AppModel.self) private var model
    let column: ScheduleColumnAddress
    let presents: Bool

    var body: some View {
        if let scheduled = model.scheduled, let schedule = scheduled.schedule(column.scheduleID) {
            let run = column.runID.flatMap { scheduled.run($0, of: schedule.id) }
            Group {
                if let run, let session = run.sessionId {
                    ScheduleRunPane(schedule: schedule, run: run, sessionID: session)
                        .id(run.id)
                } else {
                    // A run that never had a session (missed, skipped, held) opens its schedule's column, its card
                    // saying so.
                    ScheduleNotStartedPane(schedule: schedule, run: run)
                        .id(column.id)
                }
            }
            .scheduledPresentations(scheduled, active: presents)
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

extension View {
    /// Scheduled's sheets — a schedule's detail, a draft's panel — and the draft change conversation's page, on the
    /// view on screen: the list, or the row's page pushed over it. `active` false leaves them to the other one.
    func scheduledPresentations(_ scheduled: ScheduledModel, active: Bool) -> some View {
        sheet(isPresented: Binding(get: { active && scheduled.inspectedID != nil },
                                   set: { if !$0 { scheduled.inspectedID = nil; scheduled.inspectedFromChat = false } })) {
            if let id = scheduled.inspectedID {
                ScheduleDetailPanel(scheduleID: id)
                    .presentationDetents([.large])
                    .presentationDragIndicator(.visible)
            }
        }
        .sheet(item: Binding(get: { active ? scheduled.draftPanel : nil }, set: { scheduled.draftPanel = $0 })) { panel in
            ScheduleDraftPanel(panel: panel)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        // The draft change conversation (board 03-change ② 3): a page of its own, back to Scheduled.
        .fullScreenCover(item: Binding(get: { active ? scheduled.changeDraft : nil },
                                       set: { scheduled.changeDraft = $0 })) { draft in
            ScheduleChangePage(scheduleID: draft.scheduleID)
        }
    }
}
#endif

#if os(iOS)
/// Rename… on the phone (§8.4, board schedule-rename 01-board-2): the system alert with one field, the current name
/// in it and selected, Save off while it is empty or unchanged. As `SessionRenameAlert`, the draft is the caller's,
/// seeded in the action that presents the alert.
private struct ScheduleRenameAlert: ViewModifier {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    @Binding var renaming: ScheduleView?
    @Binding var draft: String

    func body(content: Content) -> some View {
        content
            .alert(l10n.t(SC.RenameAlert.title),
                   isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }),
                   presenting: renaming) { schedule in
                TextField(l10n.t(OrbitL10n.Projects.scheduleHistoryFieldsTitle), text: $draft)
                Button(l10n.t(SC.RenameAlert.cancel), role: .cancel) {}
                Button(l10n.t(SC.RenameAlert.save)) {
                    guard let title = ScheduleDisplay.renameTitle(draft, from: schedule.title) else { return }
                    Task { @MainActor in await model.scheduled?.rename(schedule.id, title: title) }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(ScheduleDisplay.renameTitle(draft, from: schedule.title) == nil)
            } message: { _ in
                Text(l10n.t(SC.RenameAlert.body))
            }
            // SwiftUI has no way to select an alert field's text; UIKit says when it starts editing.
            .onReceive(NotificationCenter.default.publisher(for: UITextField.textDidBeginEditingNotification)) { note in
                guard renaming != nil, let field = note.object as? UITextField else { return }
                DispatchQueue.main.async { field.selectAll(nil) }
            }
    }
}

private extension View {
    func scheduleRenameAlert(_ renaming: Binding<ScheduleView?>, draft: Binding<String>) -> some View {
        modifier(ScheduleRenameAlert(renaming: renaming, draft: draft))
    }
}
#endif

// MARK: - The detail panel (board 01 ③, 02 ③)

/// The detail panel's type and spacing: on the Mac the web inspector's (`.sched-inspector`, `.sched-block`,
/// `.sched-section` in Scheduled.css: 22 around, a 19 title, 13.5 blocks of 11 by 13 with corners 10, 12 labels), on a
/// phone the grouped look it had.
private enum DetailLook {
    #if os(macOS)
    static let title = Font.orbitScheduleDetailTitle
    static let titleGap: CGFloat = 2
    static let meta = Font.orbitScheduleMeta
    static let quiet = OrbitTokens.Palette.text3
    static let label = Font.orbitScheduleLabel
    static let big = Font.orbitScheduleBig
    static let body = Font.orbitScheduleBody
    static let figureWeight = Font.Weight.semibold
    static let gap: CGFloat = 12
    static let doorGap: CGFloat = 8
    static let padding: CGFloat = 22
    /// Clear: the panel under it is already the white one, and a fill would paint over its hairline edge.
    static let ground = Color.clear
    static let lastLine = OrbitTokens.Palette.text1
    static let lastLineFont = Font.orbitScheduleBody
    static let blockPadding = CGSize(width: 13, height: 11)
    static let blockFill = OrbitTokens.Palette.bgBase
    static let blockEdge = OrbitTokens.Palette.borderSubtle
    static let blockRadius: CGFloat = 10
    static let section = Font.orbitScheduleSection
    static let sectionGap: CGFloat = 4
    static let sectionInset: CGFloat = 0
    static let sectionTop: CGFloat = 4
    #else
    static let title = Font.title2.weight(.bold)
    static let titleGap: CGFloat = 4
    static let meta = Font.orbitLabel
    static let quiet = Color.secondary
    static let label = Font.orbitLabel
    static let big = Font.title2.weight(.bold)
    static let body = Font.orbitSubtext
    static let figureWeight = Font.Weight.regular
    static let gap: CGFloat = 14
    static let doorGap: CGFloat = 10
    static let padding: CGFloat = 16
    static let ground = Color.schedulePanelFill
    static let lastLine = Color.secondary
    static let lastLineFont = Font.orbitLabel
    static let blockPadding = CGSize(width: 14, height: 14)
    static let blockFill = Color.scheduleCardFill
    static let blockEdge = Color.scheduleCardEdge
    static let blockRadius: CGFloat = 12
    static let section = Font.orbitLabel
    static let sectionGap: CGFloat = 6
    static let sectionInset: CGFloat = 4
    static let sectionTop: CGFloat = 0
    #endif
}

/// A schedule's detail, from the bottom: what it does and was asked, notes for the next run, this month's use and
/// the history, with Run now, Pause and Change… (a conversation, not a form). Delete is behind ⋯ and asks first.
struct ScheduleDetailPanel: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let scheduleID: String
    @State private var confirmingDelete = false
    @State private var busy = false
    #if os(iOS)
    @State private var renaming: ScheduleView?
    @State private var renameDraft = ""
    #endif

    var body: some View {
        #if os(iOS)
        NavigationStack {
            Group {
                if let scheduled = model.scheduled, let s = scheduled.schedule(scheduleID) {
                    panel(scheduled, s, scheduled.detail(scheduleID))
                } else {
                    ProgressView()
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if model.scheduled?.inspectedFromChat == true {
                        // Opened from a change line in the chat's sheet: ‹ Chat goes back to the conversation (board 4 ③).
                        Button { model.backToScheduledChat() } label: {
                            HStack(spacing: 3) {
                                Image(systemName: "chevron.left").fontWeight(.semibold)
                                Text(l10n.t(ScheduledChatCopy.back))
                            }
                        }
                        .accessibilityIdentifier("schedule-back-to-chat")
                    } else {
                        Button(l10n.t(OrbitL10n.Common.close)) { model.scheduled?.inspectedID = nil }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button {
                            guard let s = model.scheduled?.schedule(scheduleID) else { return }
                            renameDraft = s.title
                            renaming = s
                        } label: {
                            Label(l10n.t(SC.Actions.rename), systemImage: "pencil")
                        }
                        Divider()
                        Button(role: .destructive) { confirmingDelete = true } label: {
                            Label(l10n.t(SC.Actions.delete), systemImage: "trash")
                        }
                    } label: {
                        Image(systemName: "ellipsis")
                    }
                    .accessibilityLabel(l10n.t(OrbitL10n.Projects.startMore))
                }
            }
            .navigationBarTitleDisplayMode(.inline)
        }
        .modifier(ScheduleDeleteQuestion(scheduleID: scheduleID, asking: $confirmingDelete))
        .scheduleRenameAlert($renaming, draft: $renameDraft)
        #else
        // The Mac's right-hand panel (web board 01 ②): no bar of its own — the doors carry ⋯ beside Change…, as
        // the web's inspector does, and the panel closes when another row or nothing is chosen.
        Group {
            if let scheduled = model.scheduled, let s = scheduled.schedule(scheduleID) {
                panel(scheduled, s, scheduled.detail(scheduleID))
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .modifier(ScheduleDeleteQuestion(scheduleID: scheduleID, asking: $confirmingDelete))
        #endif
    }
}

/// Delete asks first (web `SCHEDULE_COPY.deleteConfirm`), on both the phone's panel and the Mac's.
private struct ScheduleDeleteQuestion: ViewModifier {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let scheduleID: String
    @Binding var asking: Bool

    func body(content: Content) -> some View {
        content
        .task(id: scheduleID) { await model.scheduled?.loadDetail(scheduleID) }
        .orbitConfirmation(ScheduleDisplay.deleteTitle(model.scheduled?.schedule(scheduleID)?.title ?? "", l10n: l10n),
                           isPresented: $asking) {
            Button(l10n.t(SC.DeleteConfirm.confirm), role: .destructive) {
                Task { @MainActor in await model.scheduled?.delete(scheduleID) }
            }
            Button(l10n.t(SC.DeleteConfirm.cancel), role: .cancel) {}
        } message: {
            Text(l10n.t(SC.DeleteConfirm.body))
        }
    }
}

extension ScheduleDetailPanel {
    private func panel(_ scheduled: ScheduledModel, _ s: ScheduleView, _ detail: ScheduleDetailResponse?) -> some View {
        let zone = scheduled.timezone
        let now = Date()
        let lastRun = detail?.lastRun ?? s.lastRun
        let lastFacts = lastRun.map { ScheduleDisplay.runFindingFacts($0, findings: detail?.findings ?? []) }
        let conditionID = s.rule.conditionId ?? s.condition?.id
        let condition = scheduled.condition(conditionID)
        // A WHEN rule has no time, so its zone says nothing.
        let meta = [ScheduleDisplay.ruleText(s.rule, form: .short, l10n: l10n), conditionID == nil ? s.timezone : nil, s.workspaceName,
                    ScheduleDisplay.accessCopy(s.accessLevel, l10n: l10n).label]
            .compactMap { $0 }.joined(separator: SC.separator)
        let next: String = s.nextDueAt.flatMap(ScheduleDisplay.parse)
            .map { ScheduleDisplay.whenText($0, now: now, timezone: zone, l10n: l10n) } ?? "—"
        var lastLine: String?
        if let lastRun {
            let at = ScheduleDisplay.parse(lastRun.startedAt ?? lastRun.plannedAt)
                .map { ScheduleDisplay.whenText($0, now: now, timezone: zone, l10n: l10n) } ?? ""
            let what = ScheduleDisplay.runLine(state: lastRun.state, summary: lastRun.summary,
                                               failureReason: lastRun.failureReason, reasonText: lastRun.reasonText,
                                               notified: lastFacts?.notified ?? false, l10n: l10n)
            lastLine = [l10n.t(SC.Inspector.last), at, what].joined(separator: SC.separator)
        }
        return ScrollView {
            VStack(alignment: .leading, spacing: DetailLook.gap) {
                VStack(alignment: .leading, spacing: DetailLook.titleGap) {
                    #if os(macOS)
                    if scheduled.renamingID.map(PublicID.storageKey) == PublicID.storageKey(s.id) {
                        ScheduleTitleField(
                            title: s.title,
                            save: { title in Task { @MainActor in await scheduled.rename(s.id, title: title) } },
                            done: {
                                // Another row's Rename… may already have taken it.
                                if scheduled.renamingID.map(PublicID.storageKey) == PublicID.storageKey(s.id) {
                                    scheduled.renamingID = nil
                                }
                            })
                    } else {
                        Text(s.title).font(DetailLook.title)
                            .onTapGesture { scheduled.renamingID = s.id }
                            .help(l10n.t(SC.Actions.rename))
                    }
                    #else
                    Text(s.title).font(DetailLook.title)
                    #endif
                    HStack(spacing: 4) {
                        if ScheduleDisplay.ruleRepeats(s.rule) { Text("↻") }
                        Text(meta)
                    }
                    .font(DetailLook.meta).foregroundStyle(DetailLook.quiet)
                }
                if let end = ScheduleDisplay.endText(s, now: now, timezone: zone, l10n: l10n) {
                    block {
                        Text(l10n.t(SC.End.endLabel) + SC.separator + end).font(.orbitLabel).foregroundStyle(.secondary)
                            .accessibilityIdentifier("schedule-end-line")
                    }
                }
                if conditionID != nil {
                    // A WHEN rule (condition-triggers board ⑥ ② ③): how far the reading is from firing, and how it
                    // is checked, in place of the next run.
                    if let condition {
                        ConditionBlocksView(condition: condition, timezone: zone, now: now)
                    } else {
                        ProgressView().frame(maxWidth: .infinity)
                    }
                    if let lastLine {
                        lastRunLine(lastLine, lastRun, scheduled, s).padding(.leading, 4)
                    }
                } else {
                    block {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(l10n.t(SC.Inspector.nextRun)).font(DetailLook.label).foregroundStyle(DetailLook.quiet)
                            Text(next).font(DetailLook.big)
                            if let lastLine {
                                lastRunLine(lastLine, lastRun, scheduled, s)
                            }
                        }
                    }
                }
                HStack(spacing: DetailLook.doorGap) {
                    if model.accounts.mayWork {
                        doorButton(l10n.t(SC.Actions.runNow), prominent: true) { await scheduled.runNow(s.id) }
                    }
                    if model.accounts.mayWork {
                        if s.state == "PAUSED" || s.state == "HELD" {
                            doorButton(l10n.t(SC.Actions.resume)) { await scheduled.resume(s.id) }
                        } else {
                            doorButton(l10n.t(SC.Actions.pause)) { await scheduled.pause(s.id) }
                        }
                    }
                    if model.accounts.mayWork {
                        doorButton(l10n.t(SC.Actions.change)) {
                            #if os(macOS)
                            // The column is the schedule's change conversation (docs/mocks/schedule-run-session/02).
                            scheduled.inspectedID = s.id
                            #else
                            scheduled.inspectedID = nil
                            model.openChangeConversation(for: s)
                            #endif
                        }
                    }
                    #if os(macOS)
                    // The web inspector's ⋯ beside Change…: Rename…, and Delete, which asks first.
                    if model.accounts.mayWork {
                    OrbitMenu(align: .trailing, minWidth: 180) {
                        OrbitMenuSection {
                            OrbitMenuAction(l10n.t(SC.Actions.rename), systemImage: "pencil") {
                                scheduled.renamingID = s.id
                            }
                        }
                        OrbitMenuSection {
                            OrbitMenuAction(l10n.t(SC.Actions.delete), systemImage: "trash", role: .destructive) {
                                confirmingDelete = true
                            }
                        }
                    } label: { isOpen in
                        // `.sched-more`: a small button 34 wide.
                        Image(systemName: "ellipsis")
                            .font(.orbitScheduleSmall)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .frame(width: 34, height: 24)
                            .background(isOpen ? OrbitTokens.Palette.fillMuted : OrbitTokens.Palette.bgBase,
                                        in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(OrbitTokens.Palette.border))
                    }
                    .fixedSize()
                    .accessibilityLabel(l10n.t(OrbitL10n.Projects.startMore))
                    }
                    #endif
                }
                .disabled(busy)
                if let error = scheduled.errorText {
                    Text(error).font(.orbitLabel).foregroundStyle(.red)
                }
                section(l10n.t(SC.Inspector.whatWasAsked)) {
                    Text(s.intent).font(DetailLook.body)
                }
                if let note = s.note, !note.isEmpty {
                    section(l10n.t(SC.Inspector.notesForNextRun)) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(note).font(DetailLook.body)
                            if let lastRun, let at = ScheduleDisplay.parse(lastRun.plannedAt) {
                                Text(l10n.say(SC.Inspector.leftByRunOf,
                                                          ["date": ScheduleDisplay.dateText(at, timezone: zone, l10n: l10n)]))
                                .font(DetailLook.label).foregroundStyle(DetailLook.quiet)
                            }
                        }
                    }
                }
                section(l10n.t(SC.Inspector.thisMonth)) {
                    VStack(alignment: .leading, spacing: 4) {
                        if let usage = detail?.usage {
                            Text(ScheduleDisplay.usageText(runs: usage.runs, minutes: usage.minutes, l10n: l10n)).font(DetailLook.body)
                                .fontWeight(DetailLook.figureWeight)
                        }
                        Text(ScheduleDisplay.allowedText(runsPerWeek: s.envelope.runsPerWeek, l10n: l10n))
                            .font(DetailLook.label).foregroundStyle(DetailLook.quiet)
                    }
                }
                historySection(scheduled, s, detail, condition: condition, now: now, zone: zone)
            }
            .padding(DetailLook.padding)
        }
        .task(id: conditionID) { if let conditionID { await scheduled.loadCondition(conditionID) } }
        .background(DetailLook.ground)
        .accessibilityIdentifier("schedule-detail-panel")
    }

    /// "Last · Today 06:00 · …": on the Mac, Open run › shows that run's session in the column (schedule-run-session ⑤).
    private func lastRunLine(_ line: String, _ lastRun: ScheduleRunView?, _ scheduled: ScheduledModel,
                             _ s: ScheduleView) -> some View {
        #if os(macOS)
        // One run of text, as the web's: Open run › follows the line's last word and wraps with it, a link this
        // view handles itself.
        var text = AttributedString(line)
        text.foregroundColor = DetailLook.lastLine
        if let lastRun, lastRun.sessionId != nil {
            var link = AttributedString(" " + l10n.t(SC.Inspector.openRun))
            link.foregroundColor = OrbitTokens.Palette.brand
            link.link = URL(string: "orbit-schedule-open-run:")
            text += link
        }
        return Text(text)
            .font(DetailLook.lastLineFont)
            .fixedSize(horizontal: false, vertical: true)
            .environment(\.openURL, OpenURLAction { _ in
                if let lastRun {
                    scheduled.inspectedID = s.id
                    scheduled.inspectedRunID = lastRun.id
                }
                return .handled
            })
            .accessibilityIdentifier("schedule-detail-open-run")
        #else
        return Text(line).foregroundStyle(DetailLook.lastLine).font(DetailLook.lastLineFont)
        #endif
    }

    private func doorButton(_ title: String, prominent: Bool = false, _ action: @escaping () async -> Void) -> some View {
        Button {
            busy = true
            Task { @MainActor in
                await action()
                busy = false
            }
        } label: {
            #if os(macOS)
            ScheduleSmallDoor(title: title, prominent: prominent)
            #else
            Text(title).font(.orbitControl.weight(.medium)).frame(maxWidth: .infinity).padding(.vertical, 9)
                .foregroundStyle(prominent ? Color.white : Color.accentColor)
                .background(prominent ? Color.accentColor : Color.scheduleCardFill,
                            in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(prominent ? Color.clear : Color.scheduleCardEdge))
            #endif
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("schedule-door-\(title)")
    }

    private func block<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        content()
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, DetailLook.blockPadding.height).padding(.horizontal, DetailLook.blockPadding.width)
            .background(DetailLook.blockFill, in: RoundedRectangle(cornerRadius: DetailLook.blockRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: DetailLook.blockRadius, style: .continuous)
                .strokeBorder(DetailLook.blockEdge))
    }

    private func section<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: DetailLook.sectionGap) {
            Text(title.uppercased()).font(DetailLook.section).foregroundStyle(DetailLook.quiet)
                .padding(.leading, DetailLook.sectionInset)
            block(content)
        }
        .padding(.top, DetailLook.sectionTop)
    }

    private enum HistoryEntry: Identifiable {
        case run(ScheduleRunView)
        case record(ScheduleChangeRecord)
        /// A condition's line (board ⑥ ③): Fired, Ready again; a FIRED's run is drawn by its line, not twice.
        case event(ConditionEventView, ConditionDisplay.HistoryLine, index: Int)
        /// Consecutive MISSED slots, newest first, as one line (design §9.2).
        case missed([ScheduleRunView])
        var id: String {
            switch self {
            case .missed(let runs): return "missed-\(runs[0].id)"
            case .run(let r): return "run-\(r.id)"
            case .record(let r): return "rev-\(r.revision)"
            case .event(let e, _, let index): return "event-\(index)-\(e.at)"
            }
        }
        var at: String {
            switch self {
            case .missed(let runs): return runs[0].plannedAt
            case .run(let r): return r.startedAt ?? r.plannedAt
            case .record(let r): return r.createdAt
            case .event(let e, _, _): return e.at
            }
        }
    }

    private func historySection(_ scheduled: ScheduledModel, _ s: ScheduleView, _ detail: ScheduleDetailResponse?,
                                condition: ConditionView?, now: Date, zone: String) -> some View {
        let events: [HistoryEntry] = (condition?.events ?? []).enumerated().compactMap { index, e in
            condition.flatMap { ConditionDisplay.historyLine(e, condition: $0, l10n: l10n) }.map { HistoryEntry.event(e, $0, index: index) }
        }
        let firedRuns = Set((condition?.events ?? []).compactMap { $0.runId.map(PublicID.storageKey) })
        let runs = (detail?.recentRuns ?? []).filter { !firedRuns.contains(PublicID.storageKey($0.id)) }
        let sorted = (runs.map(HistoryEntry.run) + events + (detail?.history ?? []).map(HistoryEntry.record))
            .sorted { (ScheduleDisplay.parse($0.at) ?? .distantPast) > (ScheduleDisplay.parse($1.at) ?? .distantPast) }
        // Consecutive missed slots, with nothing else between them, read as one line.
        let entries = sorted.reduce(into: [HistoryEntry]()) { out, entry in
            guard case .run(let run) = entry, run.state == "MISSED" else { return out.append(entry) }
            switch out.last {
            case .missed(let streak)?: out[out.count - 1] = .missed(streak + [run])
            case .run(let last)? where last.state == "MISSED": out[out.count - 1] = .missed([last, run])
            default: out.append(entry)
            }
        }
        return section(l10n.t(SC.Inspector.history)) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
                    historyRow(entry, scheduled: scheduled, s: s, detail: detail, now: now, zone: zone)
                        .accessibilityIdentifier("schedule-history-row")
                        .padding(.top, index > 0 ? 16 : 0)
                        .overlay(alignment: .top) { Divider().padding(.top, 8).opacity(index > 0 ? 1 : 0) }
                }
            }
        }
    }

    @ViewBuilder
    private func historyRow(_ entry: HistoryEntry, scheduled: ScheduledModel, s: ScheduleView,
                            detail: ScheduleDetailResponse?, now: Date, zone: String) -> some View {
        let when = ScheduleDisplay.parse(entry.at).map { ScheduleDisplay.whenText($0, now: now, timezone: zone, l10n: l10n) } ?? ""
        switch entry {
        case .missed(let runs):
            VStack(alignment: .leading, spacing: 2) {
                Text(when).font(.orbitSubtext)
                Text(ScheduleDisplay.missedText(runs, timezone: zone, l10n: l10n)).font(.orbitLabel).foregroundStyle(.secondary)
            }
            .accessibilityIdentifier("schedule-history-missed")
        case .event(let event, let line, _):
            let run = line.runId.flatMap { id in
                detail?.recentRuns.first { PublicID.storageKey($0.id) == PublicID.storageKey(id) }
            }
            let at = ScheduleDisplay.parse(event.at).map {
                "\(ScheduleDisplay.dateText($0, timezone: zone, l10n: l10n)) \(ScheduleDisplay.localParts($0, timezone: zone).time)"
            } ?? ""
            let sub = [at, run.map { ScheduleDisplay.capitalizedRunOf(plannedAt: $0.plannedAt, timezone: zone, l10n: l10n) }]
                .compactMap { $0 }.joined(separator: SC.separator)
            Button {
                if let session = run?.sessionId {
                    model.openScheduleRun(sessionID: session)
                }
            } label: {
                HStack(alignment: .center, spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(line.text).font(.orbitSubtext)
                        Text(sub).font(.orbitLabel).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 6)
                    if line.runId != nil {
                        Text(line.chip).font(.orbitMeta.weight(.medium)).foregroundStyle(Color.accentColor)
                            .padding(.horizontal, 7).padding(.vertical, 2)
                            .background(Color.accentColor.opacity(0.12), in: Capsule())
                    } else {
                        chip(line.chip, tone: .mute)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(run?.sessionId == nil)
        case .run(let run):
            let facts = ScheduleDisplay.runFindingFacts(run, findings: detail?.findings ?? [])
            let view = ScheduleDisplay.runCircle(state: run.state, newFinding: facts.newFinding, l10n: l10n)
            let late = run.startedAt.flatMap(ScheduleDisplay.parse).map { started in
                ScheduleDisplay.parse(run.plannedAt).map { started.timeIntervalSince($0) > 15 * 60 } ?? false
            } ?? false
            Button {
                if let session = run.sessionId {
                    model.openScheduleRun(sessionID: session)
                }
            } label: {
                HStack(alignment: .center, spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(when + (late ? "\(SC.separator)\(l10n.t(SC.Inspector.late))" : "")).font(.orbitSubtext)
                        // A skipped run says why (a slot a Run now ran early: "Skipped · Ran early by Run now").
                        Text(run.state == "SKIPPED" && !(run.reasonText ?? "").isEmpty
                             ? [ScheduleDisplay.runStateText("SKIPPED", l10n), ScheduleDisplay.reasonWords(run.reasonText!, l10n: l10n)].joined(separator: SC.separator)
                             : ScheduleDisplay.runLine(state: run.state, summary: run.summary,
                                                       failureReason: run.failureReason, reasonText: run.reasonText,
                                                       notified: facts.notified, l10n: l10n))
                            .font(.orbitLabel).foregroundStyle(.secondary).lineLimit(2)
                        if let refused = ConditionDisplay.refusedText(run, l10n: l10n) {
                            Text(refused).font(.orbitLabel).foregroundStyle(.secondary).lineLimit(3)
                                .accessibilityIdentifier("schedule-history-refused")
                        }
                    }
                    Spacer(minLength: 6)
                    if let tag = view.tag { chip(tag.text, tone: tag.tone) }
                    if run.sessionId != nil {
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(run.sessionId == nil)
        case .record(let record):
            let who = ScheduleDisplay.historyWho(changedBy: record.changedBy, before: record.before, after: record.after, l10n: l10n,
                                                 allowedByUserId: record.allowedByUserId, reader: model.teamReader)
            HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(ScheduleDisplay.renamedText(record, l10n: l10n) ?? ScheduleDisplay.recordText(record, l10n: l10n)).font(.orbitSubtext)
                    if let asked = record.askedText {
                        // Asked in the schedule's change conversation (§8.2): the person's words, and the way back.
                        HStack(spacing: 0) {
                            Text("“\(asked)”")
                            if let sessionID = record.sessionId {
                                Text(SC.separator)
                                Button(l10n.t(SC.ChangeConversation.conversation)) {
                                    model.route(to: .session(sessionID))
                                }
                                .buttonStyle(.plain)
                                .foregroundStyle(Color.accentColor)
                            }
                        }
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .accessibilityIdentifier("schedule-history-asked")
                    }
                    Text(when).font(.orbitLabel).foregroundStyle(.secondary)
                }
                Spacer(minLength: 6)
                chip(who.text, tone: who.who == "USER" || who.who == "ALLOWED" ? .new : .mute)
                if ScheduleDisplay.recordUndoable(record) {
                    Button(l10n.t(SC.Actions.undo)) {
                        Task { @MainActor in await scheduled.undo(s.id, revision: record.revision) }
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(Color.accentColor)
                }
            }
        }
    }

    private func chip(_ text: String, tone: ScheduleDisplay.TagTone) -> some View {
        Text(text)
            .font(.orbitMeta.weight(.medium))
            .foregroundStyle(tone == .mute ? Color.secondary : tone.color)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background((tone == .mute ? Color.secondary : tone.color).opacity(0.12), in: Capsule())
    }
}

// MARK: - The draft panel (board 01 ⑧ ②)

/// What one sentence on the quick-add line became: "You typed: …", the create card its agent drafted (Create is
/// all there is to it), and the conversation to talk it over in.
struct ScheduleDraftPanel: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let panel: ScheduledModel.DraftPanel

    var body: some View {
        let scheduled = model.scheduled
        let card = scheduled?.draft(forSession: panel.sessionID)
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let card {
                    if let workspace = card.runsIn?.workspaceName {
                        Text(l10n.say(SC.Inspector.draftMeta, ["workspace": workspace]))
                            .font(.orbitLabel).foregroundStyle(.secondary)
                    }
                    Text("“\(card.intent ?? panel.typed)”").font(.orbitSubtext).foregroundStyle(.secondary)
                    ScheduleCreateCardView(card: card, returnAllows: false, decide: { allow in
                        guard let scheduled else { return .refused(l10n.t(ScheduleDisplay.PressFailure.Keys.unreachable)) }
                        let result = allow ? await scheduled.allow(card) : await scheduled.decline(card)
                        if result == .done { scheduled.draftPanel = nil }
                        return result
                    })
                } else {
                    Text("“\(panel.typed)”").font(.orbitSubtext).foregroundStyle(.secondary)
                    ProgressView().frame(maxWidth: .infinity)
                }
                Button(l10n.t(SC.Actions.openConversation)) {
                    scheduled?.draftPanel = nil
                    model.route(to: .session(panel.sessionID))
                }
                .frame(maxWidth: .infinity)
                .foregroundStyle(Color.accentColor)
            }
            .padding(16)
        }
        .task(id: panel.sessionID) {
            // The agent drafts the card in its conversation; read until it is there.
            while !Task.isCancelled, scheduled?.draft(forSession: panel.sessionID) == nil {
                await scheduled?.load()
                await VisibilityGate.app.pause(3)   // not while the app cannot be seen (§4 R3)
            }
        }
        .accessibilityIdentifier("schedule-draft-panel")
    }
}
