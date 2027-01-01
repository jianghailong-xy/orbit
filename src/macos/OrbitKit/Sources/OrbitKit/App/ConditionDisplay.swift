import Foundation

/// A WHEN rule's words as the shared `SCHEDULE_CONDITION_COPY` (src/shared/src/schedule.ts) names them: each is its
/// catalog key, held to contracts/schedule.contract.json `conditionCopy` by ConditionDisplayTests. The When lines of a
/// create card, and an envelope card for a new probe command.
public enum ScheduleConditionCopy {
    private typealias P = OrbitL10n.Projects
    public static let rulesShort = P.scheduleConditionRulesShort
    public static let rulesLong = P.scheduleConditionRulesLong
    public static let held = P.scheduleConditionHeld
    public static let rearm = P.scheduleConditionRearm
    public static let rearmWhenFalse = P.scheduleConditionRearmWhenFalse
    public static let rearmOps: [String: String] = [
        "GT": P.scheduleConditionRearmOpsGt,
        "GTE": P.scheduleConditionRearmOpsGte,
        "LT": P.scheduleConditionRearmOpsLt,
        "LTE": P.scheduleConditionRearmOpsLte,
        "EQ": P.scheduleConditionRearmOpsEq,
        "EXIT_ZERO": P.scheduleConditionRearmOpsExitZero,
    ]
    public static let `repeat` = P.scheduleConditionRepeat
    /// Plural on `count`: "hour" / "2 hours", "minute" / "90 minutes".
    public static let repeatUnits: [String: String] = [
        "hours": P.scheduleConditionRepeatUnitsHours, "minutes": P.scheduleConditionRepeatUnitsMinutes,
    ]
    public static let checked = P.scheduleConditionChecked
    public static let checkedNoRunner = P.scheduleConditionCheckedNoRunner
    public static let keepsAwake = P.scheduleConditionKeepsAwake
    public static let seconds = P.scheduleConditionSeconds
    public static let minutes = P.scheduleConditionMinutes
    public static let hours = P.scheduleConditionHours
    public static let mayRun = P.scheduleConditionMayRun
    public static let diagnosticsTitle = P.scheduleConditionDiagnosticsTitle
    public static let diagnosticsKeep = P.scheduleConditionDiagnosticsKeep
    public static let diagnosticsNote = P.scheduleConditionDiagnosticsNote
    public static let diagnosticsNone = P.scheduleConditionDiagnosticsNone
    /// A condition run's record, when its door refused commands (§7): one line, the commands verbatim.
    public static let refused = P.scheduleConditionRefused
    public static let keep = P.scheduleConditionKeep
    public static let commandNote = P.scheduleConditionCommandNote

    /// Every key above under its path in `SCHEDULE_CONDITION_COPY` (the contract's `conditionCopy`).
    public static let contract: [String: String] = {
        var out: [String: String] = [
            "rules.short": rulesShort, "rules.long": rulesLong, "held": held, "rearm": rearm,
            "rearmWhenFalse": rearmWhenFalse, "repeat": `repeat`, "checked": checked,
            "checkedNoRunner": checkedNoRunner, "keepsAwake": keepsAwake, "seconds": seconds, "minutes": minutes,
            "hours": hours, "keep": keep, "commandNote": commandNote,
            "mayRun": mayRun, "diagnosticsTitle": diagnosticsTitle, "diagnosticsKeep": diagnosticsKeep,
            "diagnosticsNote": diagnosticsNote, "diagnosticsNone": diagnosticsNone, "refused": refused,
        ]
        for (k, v) in rearmOps { out["rearmOps.\(k)"] = v }
        for (k, v) in repeatUnits { out["repeatUnits.\(k)"] = v }
        return out
    }()
}

/// The words the condition surfaces add on the clients (condition-triggers board ④ ⑤ ⑥ and frame 2): the Scheduled
/// page's group and readings, the inspector's Condition and How it checks blocks and history lines, a run's header,
/// and the Waiting on you cards. iOS is the reference; macOS and Android read this file. Each is the catalog key the
/// web's `CONDITION_COPY` (src/web/src/lib/conditions.ts) uses for the same words.
public enum ConditionCopy {
    private typealias P = OrbitL10n.Projects
    public static let group = P.conditionGroup
    public static let cantRead = P.conditionCantRead
    /// A task row's second line: "Task · once, when 3 or more OSDs are in", then the workspace.
    public static let taskLine = P.conditionTaskLine
    public static let justNow = P.conditionJustNow
    public static let minutesAgo = P.conditionMinutesAgo
    public static let hoursAgo = P.conditionHoursAgo
    public static let daysAgo = P.conditionDaysAgo
    /// The inspector's reading: "checked 1 min ago".
    public static let checkedAgo = P.conditionChecked
    public static let notReadYet = P.conditionNotReadYet
    public static let conditionSection = P.conditionSectionsCondition
    public static let howItChecks = P.conditionSectionsHowItChecks
    public static let every = P.conditionEvery
    public static let everyNoRunner = P.conditionEveryNoRunner
    public static let approved = P.conditionApproved
    public static let approvedByMember = P.conditionApprovedByMember
    /// "Fires above 90%", then the hold (" for 10 min"): the web's CONDITION_COPY.fires.
    public static let fires: [String: String] = [
        "GT": P.conditionFiresGt, "GTE": P.conditionFiresGte, "LT": P.conditionFiresLt,
        "LTE": P.conditionFiresLte, "EQ": P.conditionFiresEq, "EXIT_ZERO": P.conditionFiresExitZero,
    ]
    public static let holdFor = P.conditionHeld
    /// "Ready again below 85%.": the web's CONDITION_COPY.readyAgain.
    public static let readyAgain: [String: String] = [
        "GT": P.conditionReadyAgainGt, "GTE": P.conditionReadyAgainGte, "LT": P.conditionReadyAgainLt,
        "LTE": P.conditionReadyAgainLte, "EQ": P.conditionReadyAgainEq, "EXIT_ZERO": P.conditionReadyAgainExitZero,
    ]
    public static let readyAgainWhenFalse = P.conditionReadyWhenFalse
    /// "{fires}. {ready}": the Condition block's rule.
    public static let firing = P.conditionFiring
    /// The history's lines ("Fired · 90.4% for 10 min") and their chips.
    public static let historyFired = P.conditionHistoryFired
    public static let historyFiredAgain = P.conditionHistoryFiredAgain
    public static let historyReadyAgain = P.conditionHistoryReadyAgain
    public static let historyCantRead = P.conditionHistoryCantRead
    public static let historyReadAgain = P.conditionHistoryReadAgain
    public static let historyAsked = P.conditionHistoryAskedStillWaiting
    public static let chipRun = P.conditionHistoryRun
    public static let chipCondition = P.conditionHistoryCondition
    /// A run's session's header (board ⑤ ②): "Fired 03:12 · 90.4% for 10 min · Check only".
    public static let runFired = P.conditionFiredAt
    public static let runFiredAgain = P.conditionFiredAgainAt
    /// Waiting on you (board ⑥ ①).
    public static let waitingKind = P.conditionWaitingKind
    public static let pause = P.conditionActionsPause
    public static let lookIntoIt = P.conditionActionsLookIntoIt
    public static let keepWaiting = P.conditionActionsKeepWaiting
    public static let stop = P.scheduleActionsStop
    /// The task create card (board frame 2): its title and the three lines a startWhen adds.
    public static let createTaskTitle = P.conditionCreateTaskTitle
    public static let startsWhen = P.conditionFactsStartsWhen
    public static let today = P.conditionFactsToday
    public static let ifNever = P.conditionFactsIfNever

    /// Every key above, so a test can render each in every language.
    public static let all: [String] = [
        group, cantRead, taskLine, justNow, minutesAgo, hoursAgo, daysAgo, checkedAgo, notReadYet,
        conditionSection, howItChecks, every, everyNoRunner, approved, holdFor, readyAgainWhenFalse, firing,
        historyFired, historyFiredAgain, historyReadyAgain, historyCantRead, historyReadAgain, historyAsked, chipRun,
        chipCondition, runFired, runFiredAgain, waitingKind, pause, lookIntoIt, keepWaiting, stop, createTaskTitle,
        startsWhen, today, ifNever,
    ] + fires.values.sorted() + readyAgain.values.sorted()
}

/// The rules that turn a condition's reads into what the Apple clients draw. Pure and Foundation-only, so it runs in
/// the Linux `swift test`.
public enum ConditionDisplay {
    private typealias C = ConditionCopy
    private typealias CC = ScheduleConditionCopy
    private static let sep = ScheduleCopy.separator

    // MARK: readings

    /// A number as a reading says it: "2", "6.9", "90.4", at most two decimals (the server's `readingText`).
    public static func numberText(_ value: Double) -> String {
        if value == value.rounded(), abs(value) < 1e15 { return String(Int(value)) }
        let rounded = (value * 100).rounded() / 100
        if rounded == rounded.rounded() { return String(Int(rounded)) }
        var text = String(format: "%.2f", rounded)
        while text.hasSuffix("0") { text.removeLast() }
        return text
    }

    /// A reading with its unit: "6.9%", "2 in", "412 GiB".
    public static func readingText(_ value: Double, unit: String?) -> String {
        let n = numberText(value)
        guard let unit, !unit.isEmpty else { return n }
        return unit == "%" ? "\(n)%" : "\(n) \(unit)"
    }

    /// How old a reading is: "just now", "1 min ago", "3 h ago", "2 d ago".
    public static func ageText(_ at: Date, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let minutes = Int(max(0, now.timeIntervalSince(at)) / 60)
        if minutes < 1 { return l10n.t(C.justNow) }
        if minutes < 60 { return l10n.say(C.minutesAgo, ["count": String(minutes)]) }
        let hours = minutes / 60
        if hours < 48 { return l10n.say(C.hoursAgo, ["count": String(hours)]) }
        return l10n.say(C.daysAgo, ["count": String(hours / 24)])
    }

    /// A row's reading where a timed row shows its time (board ④ ②): "6.9%" and "1 min ago"; nil before a first
    /// reading.
    public struct RowReading: Equatable, Sendable {
        public let value: String
        public let age: String?
        public var text: String { [value, age].compactMap { $0 }.joined(separator: ScheduleCopy.separator) }
    }

    public static func rowReading(value: Double?, unit: String?, at: String?, now: Date,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> RowReading? {
        guard let value else { return nil }
        return RowReading(value: readingText(value, unit: unit),
                          age: at.flatMap(ScheduleDisplay.parse).map { ageText($0, now: now, l10n: l10n) })
    }

    public static func rowReading(_ reading: ScheduleConditionReading, now: Date,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> RowReading? {
        rowReading(value: reading.lastValue, unit: reading.unit, at: reading.lastSampleAt, now: now, l10n: l10n)
    }

    // MARK: the rows

    /// A WHEN schedule's or a waiting task's mark: the gauge in place of the circle, amber and "Can't read" when its
    /// probe cannot be read.
    public static func circle(cantRead: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> ScheduleDisplay.CircleView {
        cantRead
            ? ScheduleDisplay.CircleView(.held, nil, ScheduleDisplay.Tag(tone: .held, text: l10n.t(C.cantRead)), gauge: true)
            : ScheduleDisplay.CircleView(.open, gauge: true)
    }

    /// A waiting task's second line: "Task · once, when 3 or more OSDs are in · HPC".
    public static func taskRowLine(_ task: ScheduleWaitingTask, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts = [l10n.say(C.taskLine, ["condition": ScheduleDisplay.lowerFirst(task.condition.text)])]
        if let name = task.workspaceName, !name.isEmpty { parts.append(name) }
        return parts.joined(separator: ScheduleCopy.separator)
    }

    /// A task's waiting line (§6.2, Tasks): the server's "Waiting for: 3 or more OSDs are in", and the newest reading
    /// with its age ("2 in · 3 min ago"); nil once it fired or ended.
    public static func taskWaiting(_ startWhen: TaskStartWhenView?, now: Date,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> (line: String, reading: String?)? {
        guard let startWhen, let line = startWhen.waitingLine else { return nil }
        let reading = startWhen.state == "UNKNOWN"
            ? l10n.t(C.cantRead)
            : rowReading(value: startWhen.lastValue, unit: startWhen.unit, at: startWhen.lastSampleAt, now: now,
                         l10n: l10n)?.text
        return (line, reading)
    }

    // MARK: the When lines (shared `scheduleWhenLines`)

    /// "10 min", "45 s", "2 h".
    public static func durationText(_ seconds: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if seconds < 60 { return l10n.say(CC.seconds, ["count": String(seconds)]) }
        if seconds < 7200 || seconds % 3600 != 0 {
            return l10n.say(CC.minutes, ["count": String(Int((Double(seconds) / 60).rounded()))])
        }
        return l10n.say(CC.hours, ["count": String(seconds / 3600)])
    }

    /// "And again every 2 hours while it stays that way."; nil with no repeat.
    public static func repeatText(_ seconds: Int?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let seconds else { return nil }
        let interval = seconds % 3600 == 0
            ? l10n.t(CC.repeatUnits["hours"]!, ["count": .number(seconds / 3600)])
            : l10n.t(CC.repeatUnits["minutes"]!, ["count": .number(Int((Double(seconds) / 60).rounded()))])
        return l10n.say(CC.repeat, ["interval": interval])
    }

    /// A WHEN rule's lines worked out on the client, for a card from a server that sends none.
    public static func whenLines(_ condition: ScheduleWhenCondition, runner: String?,
                                 keepsWorkspaceAwake: Bool = false, diagnosticCommands: [String] = [],
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> ScheduleWhenLines {
        let text = condition.holdSeconds > 0
            ? l10n.say(CC.held, ["condition": condition.text, "duration": durationText(condition.holdSeconds, l10n: l10n)])
            : condition.text
        let rearm: String
        if let r = condition.rearm, let op = CC.rearmOps[r.op] {
            rearm = l10n.say(CC.rearm, ["rearm": l10n.say(op, ["value": r.value.map { readingText($0, unit: condition.unit) } ?? ""])])
        } else {
            rearm = l10n.t(CC.rearmWhenFalse)
        }
        let interval = durationText(condition.intervalSeconds, l10n: l10n)
        let checked = runner.map { l10n.say(CC.checked, ["interval": interval, "runner": $0]) }
            ?? l10n.say(CC.checkedNoRunner, ["interval": interval])
        return ScheduleWhenLines(text: text, detail: l10n.say(ScheduleCopy.sentences, ["first": rearm, "second": checked]),
                                 command: condition.command,
                                 repeat: repeatText(condition.repeatSeconds, l10n: l10n),
                                 awake: keepsWorkspaceAwake ? l10n.t(CC.keepsAwake) : nil,
                                 diagnostics: diagnosticCommands.isEmpty ? nil
                                     : ScheduleDiagnosticsLine(label: l10n.t(CC.mayRun), commands: diagnosticCommands))
    }

    /// A card's When lines as the server wrote them, worded again in `l10n` from the rule's condition and the runner
    /// the server named (the shared `scheduleWhenLinesWords`); lines that do not read back are drawn as they came.
    public static func whenLinesWords(_ lines: ScheduleWhenLines, condition: ScheduleWhenCondition,
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> ScheduleWhenLines {
        var runner: String?
        if lines.detail.hasSuffix(", no model."), let on = lines.detail.range(of: " on ", options: .backwards) {
            let name = String(lines.detail[on.upperBound...].dropLast(", no model.".count))
            if !name.isEmpty, !name.contains("\n") { runner = name }
        }
        let commands = lines.diagnostics?.commands ?? []
        let same = whenLines(condition, runner: runner, keepsWorkspaceAwake: lines.awake != nil, diagnosticCommands: commands)
        guard same.detail == lines.detail, same.text == lines.text else { return lines }
        return whenLines(condition, runner: runner, keepsWorkspaceAwake: lines.awake != nil,
                         diagnosticCommands: commands, l10n: l10n)
    }

    /// "Refused: ceph osd purge 3; rm -rf /tmp/x" for a run whose door refused commands; nil for none.
    public static func refusedText(_ run: ScheduleRunView, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let commands = run.refusedCommands, !commands.isEmpty else { return nil }
        return l10n.say(CC.refused, ["commands": commands.joined(separator: "; ")])
    }

    /// The When line split for drawing: the condition in bold, the hold after it ("**Raw used above 90%** for 10 min").
    public static func whenTextParts(_ lines: ScheduleWhenLines, condition: ScheduleWhenCondition?) -> (bold: String, rest: String) {
        guard let text = condition?.text, lines.text.hasPrefix(text) else { return (lines.text, "") }
        return (text, String(lines.text.dropFirst(text.count)))
    }

    // MARK: the inspector (board ⑥ ② ③)

    /// "Fires above 90% for 10 min", without its full stop: the web's `fires` in `conditionFiringLines`.
    static func firesText(compare: ConditionCompare, holdSeconds: Int, unit: String?, l10n: OrbitL10n) -> String {
        let hold = holdSeconds > 0 ? l10n.say(C.holdFor, ["duration": durationText(holdSeconds, l10n: l10n)]) : ""
        let template = C.fires[compare.op] ?? C.fires["EXIT_ZERO"]!
        return l10n.say(template, ["value": compare.value.map { readingText($0, unit: unit) } ?? ""]) + hold
    }

    /// "Fires above 90% for 10 min."
    public static func firingLine(compare: ConditionCompare, holdSeconds: Int, unit: String?,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        firesText(compare: compare, holdSeconds: holdSeconds, unit: unit, l10n: l10n) + "."
    }

    /// "Ready again below 85%."
    public static func rearmLine(rearm: ConditionCompare?, unit: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let rearm, let template = C.readyAgain[rearm.op] else { return l10n.t(C.readyAgainWhenFalse) }
        return l10n.say(template, ["value": rearm.value.map { readingText($0, unit: unit) } ?? ""])
    }

    /// "Fires above 90% for 10 min. Ready again below 85%.": the Condition block's rule (the web's `firing`).
    public static func firingRule(compare: ConditionCompare, holdSeconds: Int, rearm: ConditionCompare?, unit: String?,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.say(C.firing, ["fires": firesText(compare: compare, holdSeconds: holdSeconds, unit: unit, l10n: l10n),
                            "ready": rearmLine(rearm: rearm, unit: unit, l10n: l10n)])
    }

    /// The Condition block's lines.
    public struct ConditionBlock: Equatable, Sendable {
        /// "6.9%", or nil before a first reading.
        public let reading: String?
        /// "checked 1 min ago", or "Not read yet".
        public let checked: String
        /// "Fires above 90% for 10 min. Ready again below 85%."
        public let rule: String
        /// "And again every 2 hours while it stays that way."
        public let `repeat`: String?
        /// "Can't read" while the probe cannot be read.
        public let cantRead: String?
        public let bar: Bar?
    }

    /// The bar under the reading: where the reading, the firing line and the re-arm line sit on one scale (0…1).
    public struct Bar: Equatable, Sendable {
        public let value: Double
        public let fire: Double
        public let fireLabel: String
        public let rearm: Double?
        public let rearmLabel: String?
    }

    public static func bar(value: Double?, compare: ConditionCompare, rearm: ConditionCompare?, unit: String?) -> Bar? {
        guard compare.op != "EXIT_ZERO", let fire = compare.value else { return nil }
        let rearmValue = rearm?.op == "EXIT_ZERO" ? nil : rearm?.value
        let top: Double
        if unit == "%" && max(fire, rearmValue ?? 0, value ?? 0) <= 100 {
            top = 100
        } else {
            top = max(fire, rearmValue ?? 0, value ?? 0) * 1.25
        }
        guard top > 0 else { return nil }
        func at(_ v: Double) -> Double { min(1, max(0, v / top)) }
        return Bar(value: at(value ?? 0), fire: at(fire), fireLabel: readingText(fire, unit: unit),
                   rearm: rearmValue.map(at), rearmLabel: rearmValue.map { readingText($0, unit: unit) })
    }

    public static func conditionBlock(_ c: ConditionView, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> ConditionBlock {
        let reading = c.lastValue.map { readingText($0, unit: c.unit) }
        let at = (c.lastReadAt ?? c.lastSampleAt).flatMap(ScheduleDisplay.parse)
        return ConditionBlock(
            reading: reading,
            checked: at.map { l10n.say(C.checkedAgo, ["age": ageText($0, now: now, l10n: l10n)]) } ?? l10n.t(C.notReadYet),
            rule: firingRule(compare: c.compare, holdSeconds: c.holdSeconds, rearm: c.rearm, unit: c.unit, l10n: l10n),
            repeat: repeatText(c.repeatSeconds, l10n: l10n),
            cantRead: c.state == "UNKNOWN" ? l10n.t(C.cantRead) : nil,
            bar: bar(value: c.lastValue, compare: c.compare, rearm: c.rearm, unit: c.unit))
    }

    /// The How it checks block: "Every 5 min on workstation-gpu, without a model.", the command, "Read-only.
    /// Approved by you on Nov 17.", and on Orbit Cloud that it keeps the workspace awake.
    public struct ChecksBlock: Equatable, Sendable {
        public let every: String
        public let command: String
        public let approved: String
        public let awake: String?
    }

    /// The approval keeps nobody, so in a team it says "a member".
    public static func checksBlock(_ c: ConditionView, timezone: String, l10n: OrbitL10n = OrbitL10n(.en),
                                   reader: TeamAccounts.Reader? = nil) -> ChecksBlock {
        let interval = durationText(c.intervalSeconds, l10n: l10n)
        let every = c.runnerName.map { l10n.say(C.every, ["interval": interval, "runner": $0]) }
            ?? l10n.say(C.everyNoRunner, ["interval": interval])
        let date = ScheduleDisplay.parse(c.approvedAt).map { ScheduleDisplay.dateText($0, timezone: timezone, l10n: l10n) } ?? ""
        return ChecksBlock(every: every, command: c.probe.command,
                           approved: l10n.decided(C.approved, C.approvedByMember, by: reader?.decidedBy(nil, l10n: l10n), ["date": .text(date)]),
                           awake: c.keepsWorkspaceAwake ? l10n.t(CC.keepsAwake) : nil)
    }

    /// One history line of a condition: "Fired · 90.4% for 10 min", "Ready again · 82.9%".
    public struct HistoryLine: Equatable, Sendable {
        public let text: String
        public let chip: String
        /// The run a FIRED started, which the line opens.
        public let runId: String?
    }

    public static func historyLine(_ e: ConditionEventView, condition: ConditionView,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> HistoryLine? {
        let reading = e.value.map { readingText($0, unit: condition.unit) } ?? ""
        let chip = l10n.t(C.chipCondition)
        switch e.kind {
        case "FIRED":
            let hold = condition.holdSeconds > 0
                ? l10n.say(C.holdFor, ["duration": durationText(condition.holdSeconds, l10n: l10n)]) : ""
            let text = e.repeat
                ? "\(l10n.t(C.historyFiredAgain))\(sep)\(reading)"
                : "\(l10n.t(C.historyFired))\(sep)\(reading)\(hold)"
            return HistoryLine(text: text, chip: e.runId != nil ? l10n.t(C.chipRun) : chip, runId: e.runId)
        case "READY_AGAIN":
            return HistoryLine(text: "\(l10n.t(C.historyReadyAgain))\(sep)\(reading)", chip: chip, runId: nil)
        case "CANT_READ":
            return HistoryLine(text: l10n.t(C.historyCantRead), chip: chip, runId: nil)
        case "READ_AGAIN":
            return HistoryLine(text: "\(l10n.t(C.historyReadAgain))\(sep)\(reading)", chip: chip, runId: nil)
        case "ASKED_STILL_WAITING":
            return HistoryLine(text: l10n.t(C.historyAsked), chip: chip, runId: nil)
        default:
            return nil
        }
    }

    // MARK: a run's session (board ⑤ ②)

    /// "Fired 03:12 · 90.4% for 10 min · Check only": what fired the run, in place of when it was planned. The value
    /// is the FIRED event's that started this run; without the condition's read, the time alone.
    public static func runFiredText(run: ScheduleRunView, condition: ConditionView?, accessLevel: String,
                                    timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let key = PublicID.storageKey(run.id)
        let event = condition?.events.first { $0.kind == "FIRED" && $0.runId.map(PublicID.storageKey) == key }
        let at = ScheduleDisplay.parse(event?.at ?? run.plannedAt).map { ScheduleDisplay.localParts($0, timezone: timezone).time } ?? ""
        var parts = [l10n.say(event?.repeat == true ? C.runFiredAgain : C.runFired, ["time": at])]
        if let condition, let value = event?.value {
            let reading = readingText(value, unit: condition.unit)
            parts.append(condition.holdSeconds > 0 && event?.repeat != true
                         ? l10n.say(ScheduleConditionCopy.held,
                                    ["condition": reading, "duration": durationText(condition.holdSeconds, l10n: l10n)])
                         : reading)
        }
        parts.append(ScheduleDisplay.accessCopy(accessLevel, l10n: l10n).label)
        return parts.joined(separator: ScheduleCopy.separator)
    }

    // MARK: Waiting on you (board ⑥ ①)

    /// The buttons a condition's card carries: Pause and Look into it on a can't-read card of a schedule, Look into it
    /// on a task's; the 30-day question's own two answers. No Pause for a team's viewer (`mayWork` false), whom the
    /// server refuses it.
    public static func waitingActions(_ item: ConditionWaitingItem, scheduleId: String?, mayWork: Bool = true,
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        if item.isStillWaiting {
            // The question's own two answers are the client's words; any other label is the server's.
            let en = OrbitL10n(.en)
            let labels = item.options.map(\.label).map { label in
                label == en.t(C.keepWaiting) ? l10n.t(C.keepWaiting) : label == en.t(C.stop) ? l10n.t(C.stop) : label
            }
            return labels.isEmpty ? [l10n.t(C.keepWaiting), l10n.t(C.stop)] : labels
        }
        return scheduleId != nil && mayWork ? [l10n.t(C.pause), l10n.t(C.lookIntoIt)] : [l10n.t(C.lookIntoIt)]
    }
}
