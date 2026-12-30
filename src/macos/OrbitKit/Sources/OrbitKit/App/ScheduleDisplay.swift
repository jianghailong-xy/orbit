import Foundation

/// The rules that turn the schedule doors' shapes into what the Apple clients draw: the timeline's groups, a
/// row's circle, a rule in words, the Costs line, an envelope card's Now / Asked, who made a change, and the
/// Waiting on you cards. Each mirrors the function of the same name in `src/shared/src/schedule.ts` (the web's
/// rules), and the contract's `boardPhrases` hold both to the boards' words (ScheduleDisplayTests).
///
/// Every function that words something takes a trailing `l10n`: a view passes the reader's language; left out, the
/// words are English, which is what the server writes and stores.
///
/// Pure and Foundation-only, so it runs in the Linux `swift test`.
public enum ScheduleDisplay {
    private typealias C = ScheduleCopy

    public static let weekdayOrder = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]

    /// Fill `{name}` placeholders; a placeholder with no value is left as it is, so a missing value shows. For text
    /// that is not a catalog message (a server's template); the schedule's own words go through `OrbitL10n.say`.
    public static func fill(_ template: String, _ values: [String: String]) -> String {
        var out = ""
        var rest = Substring(template)
        while let open = rest.firstIndex(of: "{") {
            out += rest[..<open]
            let after = rest[rest.index(after: open)...]
            guard let close = after.firstIndex(of: "}") else {
                out += rest[open...]
                return out
            }
            let key = String(after[..<close])
            let isWord = !key.isEmpty && key.allSatisfy { $0.isLetter || $0.isNumber || $0 == "_" }
            if isWord, let value = values[key] {
                out += value
            } else {
                out += rest[open...close]
            }
            rest = after[after.index(after: close)...]
        }
        out += rest
        return out
    }

    static func capitalize(_ text: String) -> String {
        guard let first = text.first else { return text }
        return first.uppercased() + text.dropFirst()
    }

    static func lowerFirst(_ text: String) -> String {
        guard let first = text.first else { return text }
        return first.lowercased() + text.dropFirst()
    }

    // MARK: - Time, in the viewer's zone

    /// One instant read on a zone's calendar.
    public struct LocalParts: Equatable, Sendable {
        /// Days since 1970-01-01 of the local calendar date: two dates' difference is a count of days.
        public let dayNumber: Int
        public let month: Int
        public let day: Int
        public let weekday: String
        public let time: String
    }

    public static func parse(_ iso: String) -> Date? {
        RelativeTime.parse(iso)
    }

    public static func localParts(_ at: Date, timezone: String) -> LocalParts {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: timezone) ?? TimeZone(identifier: "UTC")!
        let c = calendar.dateComponents([.year, .month, .day, .hour, .minute, .weekday], from: at)
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        let midnight = utc.date(from: DateComponents(year: c.year, month: c.month, day: c.day)) ?? at
        let dayNumber = Int((midnight.timeIntervalSince1970 / 86_400).rounded())
        // Calendar's weekday: 1 is Sunday.
        let weekday = weekdayOrder[((c.weekday ?? 1) + 5) % 7]
        return LocalParts(dayNumber: dayNumber, month: c.month ?? 1, day: c.day ?? 1, weekday: weekday,
                          time: String(format: "%02d:%02d", (c.hour ?? 0) % 24, c.minute ?? 0))
    }

    /// "Nov 14".
    public static func dateText(_ at: Date, timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        monthDayText(localParts(at, timezone: timezone), l10n: l10n)
    }

    static func monthDayText(_ p: LocalParts, l10n: OrbitL10n) -> String {
        l10n.say(C.Dates.day, ["month": l10n.t(C.months[p.month - 1]), "day": String(p.day)])
    }

    /// "Today" as a sentence says it inside a line ("today"), and "Tomorrow"; any other text as it is.
    static func lowerDay(_ text: String, l10n: OrbitL10n) -> String {
        for (day, lower) in [(C.Dates.today, C.Dates.todayLower), (C.Dates.tomorrow, C.Dates.tomorrowLower)] {
            let word = l10n.t(day)
            if text.hasPrefix(word) { return l10n.t(lower) + text.dropFirst(word.count) }
        }
        return text
    }

    /// "Fri, Nov 14".
    public static func dayWithWeekdayText(_ at: Date, timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let p = localParts(at, timezone: timezone)
        return l10n.say(C.Dates.dayWithWeekday, ["weekday": weekdayWord(C.weekdaysShort, p.weekday, l10n),
                                                 "month": l10n.t(C.months[p.month - 1]), "day": String(p.day)])
    }

    /// A weekday from one of the copy's day tables, in `l10n`; the code itself for one the table does not know.
    static func weekdayWord(_ table: [String: String], _ day: String, _ l10n: OrbitL10n) -> String {
        table[day].map { l10n.t($0) } ?? day
    }

    /// "Today", "Tomorrow", "Monday" within the coming week, else "Nov 24".
    public static func dayText(_ at: Date, now: Date, timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let p = localParts(at, timezone: timezone)
        let offset = p.dayNumber - localParts(now, timezone: timezone).dayNumber
        if offset == 0 { return l10n.t(C.Dates.today) }
        if offset == 1 { return l10n.t(C.Dates.tomorrow) }
        if offset > 1 && offset < 7 { return weekdayWord(C.weekdays, p.weekday, l10n) }
        return monthDayText(p, l10n: l10n)
    }

    /// "Today 02:00", "Tomorrow 09:00", "Monday 09:00", "Nov 24 09:00".
    public static func whenText(_ at: Date, now: Date, timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.say(C.Dates.at, ["day": dayText(at, now: now, timezone: timezone, l10n: l10n),
                              "time": localParts(at, timezone: timezone).time])
    }

    /// How long until a run, for the not-started card: "35 min", "20 h 40 min", "3 days".
    public static func leftText(_ seconds: TimeInterval, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let minutes = max(1, Int((seconds / 60).rounded(.up)))
        if minutes < 60 { return l10n.say(C.NotStarted.leftMinutes, ["minutes": String(minutes)]) }
        let hours = minutes / 60
        if hours >= 48 { return l10n.say(C.NotStarted.leftDays, ["days": String(Int((Double(hours) / 24).rounded()))]) }
        let rest = minutes % 60
        return rest > 0
            ? l10n.say(C.NotStarted.leftHours, ["hours": String(hours), "minutes": String(rest)])
            : l10n.say(C.NotStarted.leftWholeHours, ["hours": String(hours)])
    }

    /// A slot that has passed, inside a sentence: "Monday 09:00" within the last week, else "Nov 10, 09:00".
    public static func pastWhenText(_ at: Date, now: Date, timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let p = localParts(at, timezone: timezone)
        let back = localParts(now, timezone: timezone).dayNumber - p.dayNumber
        if back >= 0 && back < 7 { return l10n.say(C.Dates.at, ["day": weekdayWord(C.weekdays, p.weekday, l10n), "time": p.time]) }
        return l10n.say(C.Dates.dateAt, ["date": monthDayText(p, l10n: l10n), "time": p.time])
    }

    /// "First run tomorrow" / "First run Monday".
    public static func firstRunText(_ at: Date, now: Date, timezone: String, inline: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let day = lowerDay(dayText(at, now: now, timezone: timezone, l10n: l10n), l10n: l10n)
        return l10n.say(inline ? C.CreateCard.firstRunInline : C.CreateCard.firstRun, ["day": day])
    }

    // MARK: - A press that failed

    /// What a failed press on a schedule says. The server's own sentence when it sent one; otherwise it names what
    /// went wrong, so a reply this app could not read (Orbit was reached and may have done it) never reads as
    /// "Couldn't reach Orbit".
    public static func pressFailure(_ error: Error, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch error {
        case APIError.http(let status, let body):
            if let body, let data = body.data(using: .utf8),
               let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let message = object["message"] as? String, !message.isEmpty {
                return message
            }
            return l10n.say(PressFailure.Keys.refused, ["status": String(status)])
        case APIError.unauthorized: return l10n.t(PressFailure.Keys.signedOut)
        case APIError.invalidResponse, is DecodingError: return l10n.t(PressFailure.Keys.unreadable)
        default: return l10n.t(PressFailure.Keys.unreachable)
        }
    }

    /// A press failure a model kept in English (`pressFailure` without a language), in `l10n`; the server's own
    /// sentence is shown as it came.
    public static func pressFailureWords(_ text: String, l10n: OrbitL10n) -> String {
        let en = OrbitL10n(.en)
        for key in [PressFailure.Keys.unreachable, PressFailure.Keys.unreadable, PressFailure.Keys.signedOut]
        where en.t(key) == text { return l10n.t(key) }
        let lead = "Orbit couldn't do this (error ", tail = "). Try again."
        if text.hasPrefix(lead), text.hasSuffix(tail) {
            let status = text.dropFirst(lead.count).dropLast(tail.count)
            if !status.isEmpty, status.allSatisfy(\.isNumber) {
                return l10n.say(PressFailure.Keys.refused, ["status": String(status)])
            }
        }
        return text
    }

    /// The English sentences, for a model that keeps one; `Keys` are their catalog keys.
    public enum PressFailure {
        public enum Keys {
            public static let unreachable = OrbitL10n.Projects.schedulePressUnreachable
            public static let unreadable = OrbitL10n.Projects.schedulePressUnreadable
            public static let refused = OrbitL10n.Sessions.ownerRequestErrorStatus
            public static let signedOut = OrbitL10n.Projects.schedulePressSignedOut
        }
        public static var unreachable: String { OrbitL10n(.en).t(Keys.unreachable) }
        public static var unreadable: String { OrbitL10n(.en).t(Keys.unreadable) }
        public static var signedOut: String { OrbitL10n(.en).t(Keys.signedOut) }
    }

    // MARK: - Rules and costs

    public enum RuleForm: Sendable { case short, long }

    /// "Daily 10:00", "Mondays 10:00", "Weekdays at 09:00", "Mon, Thu 10:00", "Once" (short);
    /// "Every day at 02:00", "Every Monday at 09:00", "Weekdays at 09:00", "Every Mon, Thu at 10:00" (long).
    public static func ruleText(_ rule: ScheduleRule, form: RuleForm = .short, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let short = form == .short
        let daily = short ? C.Rules.shortDaily : C.Rules.longDaily
        switch rule {
        case .when(_, _, let condition, _):
            // "Raw used above 90%" (short), "When raw used above 90%" (long): shared SCHEDULE_CONDITION_COPY.rules.
            return short
                ? l10n.say(ScheduleConditionCopy.rulesShort, ["condition": condition.text])
                : l10n.say(ScheduleConditionCopy.rulesLong, ["condition": lowerFirst(condition.text)])
        case .once: return l10n.t(short ? C.Rules.shortOnce : C.Rules.longOnce)
        case .daily(let time): return l10n.say(daily, ["time": time])
        case .every(let minutes, let time, let until, let weekdays):
            return everyText(minutes: minutes, time: time, until: until, weekdays: weekdays, l10n: l10n)
        case .weekly(let time, let weekdays):
            let days = weekdayOrder.filter { weekdays.contains($0) }
            if days.count == 7 { return l10n.say(daily, ["time": time]) }
            if days.count == 5, ["MON", "TUE", "WED", "THU", "FRI"].allSatisfy(days.contains) {
                return l10n.say(short ? C.Rules.shortWeekdays : C.Rules.longWeekdays, ["time": time])
            }
            if days.count == 1, let d = days.first {
                return short
                    ? l10n.say(C.Rules.shortWeekday, ["weekdays": weekdayWord(C.weekdaysPlural, d, l10n), "time": time])
                    : l10n.say(C.Rules.longWeekday, ["weekday": weekdayWord(C.weekdays, d, l10n), "time": time])
            }
            return l10n.say(short ? C.Rules.shortDays : C.Rules.longDays, ["days": daysText(days, l10n), "time": time])
        }
    }

    /// "Mon, Thu": days by their short names.
    static func daysText(_ days: [String], _ l10n: OrbitL10n) -> String {
        days.map { weekdayWord(C.weekdaysShort, $0, l10n) }.joined(separator: l10n.t(C.Rules.daysSeparator))
    }

    /// An EVERY rule's sentence, the same in both forms: "Every 30 min, 09:00–18:00, Mon–Fri", "Every hour",
    /// "Every 2 hours from 08:00, weekends"; seven weekdays are left unsaid.
    static func everyText(minutes: Int, time: String, until: String?, weekdays: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let e = C.Every.self
        let interval = minutes < 60 ? l10n.say(e.minutes, ["count": String(minutes)])
            : minutes == 60 ? l10n.t(e.hour) : l10n.say(e.hours, ["count": String(minutes / 60)])
        let text: String
        if let until { text = l10n.say(e.window, ["interval": interval, "time": time, "until": until]) }
        else if time == "00:00" { text = interval }
        else { text = l10n.say(e.from, ["interval": interval, "time": time]) }
        let days = weekdayOrder.filter { weekdays.contains($0) }
        if days.count == 7 { return text }
        let named: String
        if days.count == 5, ["MON", "TUE", "WED", "THU", "FRI"].allSatisfy(days.contains) { named = l10n.t(e.workweek) }
        else if days.count == 2, days.contains("SAT"), days.contains("SUN") { named = l10n.t(e.weekend) }
        else { named = daysText(days, l10n) }
        return l10n.say(e.days, ["rule": text, "days": named])
    }

    /// A schedule's planned end as one line: "until 18:00 today", "until Nov 25", "3 runs left", or both joined by
    /// the separator. Nil when it has no end.
    public static func endText(endAt: String?, maxRuns: Int?, runsLeft: Int?, now: Date, timezone: String,
                               l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        var parts: [String] = []
        if let at = endAt.flatMap(parse) {
            let p = localParts(at, timezone: timezone)
            let offset = p.dayNumber - localParts(now, timezone: timezone).dayNumber
            let when = offset == 0 ? l10n.say(C.End.today, ["time": p.time])
                : offset == 1 ? l10n.say(C.End.tomorrow, ["time": p.time])
                : dateText(at, timezone: timezone, l10n: l10n)
            parts.append(l10n.say(C.End.until, ["when": when]))
        }
        if let maxRuns {
            parts.append(l10n.t(C.End.runsLeft, ["count": .number(runsLeft ?? maxRuns)]))
        }
        return parts.isEmpty ? nil : parts.joined(separator: C.separator)
    }

    public static func endText(_ schedule: ScheduleView, now: Date, timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        endText(endAt: schedule.endAt, maxRuns: schedule.maxRuns, runsLeft: schedule.runsLeft, now: now, timezone: timezone,
                l10n: l10n)
    }

    /// "16 slots missed, 01:00–08:30": consecutive MISSED runs as one line.
    public static func missedText(_ runs: [ScheduleRunView], timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let times = runs.compactMap { parse($0.plannedAt) }.sorted()
        guard let first = times.first, let last = times.last else {
            return l10n.say(C.End.missed, ["count": String(runs.count), "from": "", "to": ""])
        }
        let a = localParts(first, timezone: timezone), b = localParts(last, timezone: timezone)
        if a.month == b.month && a.day == b.day {
            return l10n.say(C.End.missed, ["count": String(runs.count), "from": a.time, "to": b.time])
        }
        return l10n.say(C.End.missedDated, ["count": String(runs.count), "fromDate": monthDayText(a, l10n: l10n),
                                            "from": a.time, "toDate": monthDayText(b, l10n: l10n), "to": b.time])
    }

    /// A run list, newest first, with each streak of two or more MISSED runs in a row (nothing else between them)
    /// gathered into one entry; a single MISSED run stays a run.
    public enum MissedCollapsed: Equatable, Sendable {
        case run(ScheduleRunView)
        case missed([ScheduleRunView])
    }

    public static func collapseMissed(_ runs: [ScheduleRunView]) -> [MissedCollapsed] {
        var out: [MissedCollapsed] = []
        var streak: [ScheduleRunView] = []
        func close() {
            if streak.count == 1 { out.append(.run(streak[0])) } else if !streak.isEmpty { out.append(.missed(streak)) }
            streak = []
        }
        for run in runs {
            if run.state == "MISSED" { streak.append(run) } else { close(); out.append(.run(run)) }
        }
        close()
        return out
    }

    /// A timeline group's item, or a streak of two or more MISSED runs of one schedule drawn as one row.
    public enum TimelineRowItem: Equatable, Sendable {
        case item(TimelineItem)
        case missed(ScheduleView, runs: [ScheduleRunView], at: String)
    }

    /// The web's `scheduleCollapseMissed`: per schedule, consecutive MISSED runs (in planned order, nothing else of
    /// that schedule between them) become one row at the streak's last time; a single missed run stays a run.
    public static func collapseMissedItems(_ items: [TimelineItem]) -> [TimelineRowItem] {
        var bySchedule: [String: [(TimelineItem, ScheduleRunView)]] = [:]
        for item in items {
            if case .run(let s, let run, _, _) = item { bySchedule[s.id, default: []].append((item, run)) }
        }
        var streakOf: [String: [(TimelineItem, ScheduleRunView)]] = [:]
        for list in bySchedule.values {
            let sorted = list.sorted { (parse($0.1.plannedAt) ?? .distantPast) < (parse($1.1.plannedAt) ?? .distantPast) }
            var streak: [(TimelineItem, ScheduleRunView)] = []
            func close() {
                if streak.count > 1 { for m in streak { streakOf[m.0.id] = streak } }
                streak = []
            }
            for entry in sorted {
                if entry.1.state == "MISSED" { streak.append(entry) } else { close() }
            }
            close()
        }
        var out: [TimelineRowItem] = []
        var done: Set<String> = []
        for item in items {
            guard case .run(let s, _, _, _) = item, let streak = streakOf[item.id] else { out.append(.item(item)); continue }
            let key = streak[0].0.id
            if !done.insert(key).inserted { continue }
            out.append(.missed(s, runs: streak.map(\.1), at: streak[streak.count - 1].0.at ?? ""))
        }
        return out
    }

    /// Whether a row shows the repeat mark (↻) before its rule: a one-off does not.
    public static func ruleRepeats(_ rule: ScheduleRule) -> Bool {
        if case .once = rule { return false }
        return true
    }

    /// "7 runs a week", "1 run a week".
    public static func runsPerWeekText(_ runsPerWeek: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(C.Costs.runs, ["count": .number(runsPerWeek)])
    }

    /// The Costs line, "Up to 7 runs a week", with the part the card sets in bold.
    public struct CostsParts: Equatable, Sendable {
        public let text: String
        public let before: String
        public let emphasis: String
        public let after: String
    }

    public static func costsParts(runsPerWeek: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> CostsParts {
        let emphasis = runsPerWeekText(runsPerWeek, l10n: l10n)
        let text = l10n.say(C.Costs.upTo, ["runs": emphasis])
        guard let range = text.range(of: emphasis) else {
            return CostsParts(text: text, before: text, emphasis: "", after: "")
        }
        return CostsParts(text: text, before: String(text[..<range.lowerBound]), emphasis: emphasis,
                          after: String(text[range.upperBound...]))
    }

    public static func costsText(runsPerWeek: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        costsParts(runsPerWeek: runsPerWeek, l10n: l10n).text
    }

    /// "up to 7 runs a week", inside a line.
    static func runsOnlyText(_ runsPerWeek: Int, _ l10n: OrbitL10n) -> String {
        l10n.say(C.Costs.runsOnly, ["runs": runsPerWeekText(runsPerWeek, l10n: l10n)])
    }

    /// "Allowed: up to 7 runs a week", under This month.
    public static func allowedText(runsPerWeek: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.say(C.Costs.allowed, ["costs": runsOnlyText(runsPerWeek, l10n)])
    }

    /// "14 runs · 41 min".
    public static func usageText(runs: Int, minutes: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(C.Inspector.usage, ["runs": .number(runs), "minutes": .text(String(minutes))])
    }

    /// An access level's words in `l10n`; an unknown level is its own label.
    public static func accessCopy(_ level: String, l10n: OrbitL10n = OrbitL10n(.en)) -> ScheduleAccessCopy {
        guard let keys = C.access[level] else { return ScheduleAccessCopy(label: level, detail: "", brief: "") }
        return ScheduleAccessCopy(label: l10n.t(keys.label), detail: l10n.t(keys.detail), brief: l10n.t(keys.brief))
    }

    /// "Check only · reads and reports, edits nothing": the create card's May line.
    public static func mayText(_ level: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let a = accessCopy(level, l10n: l10n)
        return "\(a.label)\(C.separator)\(a.detail)"
    }

    /// "Claude", "Codex": an engine id as the card names it.
    public static func engineName(_ engine: String) -> String { capitalize(engine) }

    /// "apiserver · Codex agent".
    public static func runsInText(workspaceName: String, engine: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let engine, !engine.isEmpty else { return workspaceName }
        return l10n.say(C.CreateCard.runsInEngine, ["workspace": workspaceName, "engine": engineName(engine)])
    }

    /// The create card's last line (S5 `scheduleCreateNotice`): "You'll hear about new versions and failures only.";
    /// with no word for what the task finds, the plain notice.
    public static func createNotice(findings: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let what = findings?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return what.isEmpty ? l10n.t(C.CreateCard.notice) : l10n.say(C.CreateCard.noticeAbout, ["findings": what])
    }

    /// The create card's When: "Daily 10:00 · Asia/Shanghai · first run tomorrow", with its parts.
    public struct CreateWhen: Equatable, Sendable {
        public let text: String
        public let rule: String
        public let zone: String
        public let firstRun: String?
    }

    public static func createWhen(_ when: ScheduleCardWhen, now: Date, viewerTimezone: String,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> CreateWhen {
        if case .when(_, _, let condition, _) = when.rule {
            // A WHEN rule has no time, so no zone and no first run: its lines are `when.condition`, as the server
            // wrote them, worded again in `l10n` when they read back.
            let rule = when.condition.map { ConditionDisplay.whenLinesWords($0, condition: condition, l10n: l10n).text }
                ?? ruleText(when.rule, form: .short, l10n: l10n)
            return CreateWhen(text: rule, rule: rule, zone: "", firstRun: nil)
        }
        let zone = when.timezone ?? l10n.t(C.CreateCard.zoneFromDevice)
        let rule = ruleText(when.rule, form: .short, l10n: l10n)
        let at = when.firstRunAt.flatMap(parse)
        let tz = when.timezone ?? viewerTimezone
        let firstRun = at.map { firstRunText($0, now: now, timezone: tz, l10n: l10n) }
        let inline = at.map { firstRunText($0, now: now, timezone: tz, inline: true, l10n: l10n) }
        return CreateWhen(text: [rule, zone, inline].compactMap { $0 }.joined(separator: C.separator),
                          rule: rule, zone: zone, firstRun: firstRun)
    }

    // MARK: - Circles

    /// A row's circle (board 1/2 ①): `open` is to come, `running` turns, `done` a grey tick, `new` a green tick,
    /// `failed` red, `held` amber, `draft` dashed, `paused` faint, `muted` a run that never did the work.
    public enum Circle: String, CaseIterable, Sendable { case open, running, done, new, failed, held, draft, paused, muted }
    public enum Mark: String, Sendable { case check, alert, clock }
    public enum TagTone: String, Sendable { case new, fail, held, mute }

    public struct Tag: Equatable, Sendable {
        public let tone: TagTone
        public let text: String
    }

    public struct CircleView: Equatable, Sendable {
        public let circle: Circle
        public let mark: Mark?
        public let tag: Tag?
        /// A condition's row (condition-triggers board ④ ③): a gauge in place of the circle, in the circle's tone.
        public let gauge: Bool
        public init(_ circle: Circle, _ mark: Mark? = nil, _ tag: Tag? = nil, gauge: Bool = false) {
            self.circle = circle
            self.mark = mark
            self.tag = tag
            self.gauge = gauge
        }
    }

    /// A run's circle. A run that passed or changed is a green tick (docs/mocks/schedule-last-run D7); a CHANGED one
    /// is tagged New when its finding was new, else Known. A queued run waiting behind one under way is tagged Waiting.
    public static func runCircle(state: String, newFinding: Bool = false, behind: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> CircleView {
        let label = runStateText(state, l10n)
        switch state {
        case "QUEUED": return CircleView(.open, .clock, behind ? Tag(tone: .mute, text: l10n.t(C.Tags.waiting)) : nil)
        case "RUNNING": return CircleView(.running)
        case "AWAITING_APPROVAL": return CircleView(.held, .alert, Tag(tone: .held, text: label))
        case "NO_CHANGE": return CircleView(.new, .check, Tag(tone: .new, text: label))
        case "CHANGED":
            return newFinding
                ? CircleView(.new, .check, Tag(tone: .new, text: l10n.t(C.Tags.new)))
                : CircleView(.new, .check, Tag(tone: .mute, text: l10n.t(C.Tags.known)))
        case "FAILED": return CircleView(.failed, .alert, Tag(tone: .fail, text: l10n.t(C.Tags.failed)))
        case "HELD": return CircleView(.held, .alert, Tag(tone: .held, text: l10n.t(C.Tags.held)))
        default: return CircleView(.muted, .check, Tag(tone: .mute, text: label))
        }
    }

    /// A run state's label ("Passed", "Waiting for you") in `l10n`; the state itself for one this build does not know.
    public static func runStateText(_ state: String, _ l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        C.runStates[state].map { l10n.t($0) } ?? state
    }

    /// A schedule's circle on its next occurrence, or in Paused.
    public static func scheduleCircle(state: String, consecutiveFailures: Int, draft: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> CircleView {
        if draft { return CircleView(.draft) }
        switch state {
        case "PAUSED": return CircleView(.paused)
        case "HELD": return CircleView(.held, .alert, Tag(tone: .held, text: l10n.t(C.Tags.held)))
        case "ENDED": return CircleView(.muted)
        default:
            if consecutiveFailures > 0 {
                let text = consecutiveFailures > 1
                    ? l10n.say(C.Tags.failedInARow, ["count": String(consecutiveFailures)]) : l10n.t(C.Tags.failed)
                return CircleView(.failed, .alert, Tag(tone: .fail, text: text))
            }
            return CircleView(.open)
        }
    }

    /// A schedule's row circle. `runs` are the list's timeline runs: while a run of a failing schedule is under way
    /// its Failed tag stays off (owner 2026-11-19, the shared `scheduleRowCircle`), and the run's end decides —
    /// a failure keeps consecutiveFailures above zero and the tag returns, a success has the server reset it.
    public static func scheduleCircle(_ schedule: ScheduleView, draft: Bool = false,
                                      runs: [ScheduleRunView] = [], l10n: OrbitL10n = OrbitL10n(.en)) -> CircleView {
        let failures = runUnderWay(schedule, runs: runs) ? 0 : schedule.consecutiveFailures
        if schedule.state == "ACTIVE", failures == 0, schedule.condition?.cantRead == true {
            return ConditionDisplay.circle(cantRead: true, l10n: l10n)
        }
        let view = scheduleCircle(state: schedule.state, consecutiveFailures: failures, draft: draft, l10n: l10n)
        // A WHEN schedule keeps its gauge in every group (condition-triggers board ④ ③).
        guard case .when = schedule.rule else { return view }
        return CircleView(view.circle, view.mark, view.tag, gauge: true)
    }

    /// Whether one of `runs` (the list's timeline runs) is a run of this schedule under way: queued, running or
    /// waiting for an approval.
    public static func runUnderWay(_ schedule: ScheduleView, runs: [ScheduleRunView]) -> Bool {
        runs.contains { $0.scheduleId == schedule.id && inProgress.contains($0.state) }
    }

    /// Needs you: failing or held (§9.2), or a WHEN rule whose condition cannot be read (condition-triggers §9) —
    /// the count beside Scheduled in the drawer. There is no Needs you group on the page any more (owner
    /// 2026-11-19): each is tagged on its own row.
    public static func needsYou(state: String, consecutiveFailures: Int) -> Bool {
        state == "HELD" || (state == "ACTIVE" && consecutiveFailures > 0)
    }

    /// A failing schedule whose next run is already under way in `runs` (Run now, owner 2026-11-19) waits for that
    /// run instead: a failure puts it back, an ended run that did not fail clears it.
    public static func needsYou(_ schedule: ScheduleView, runs: [ScheduleRunView] = []) -> Bool {
        let failures = runUnderWay(schedule, runs: runs) ? 0 : schedule.consecutiveFailures
        return needsYou(state: schedule.state, consecutiveFailures: failures)
            || (schedule.state == "ACTIVE" && schedule.condition?.cantRead == true)
    }

    /// Whether a scheduled run is running now (web `scheduleRunning`): Scheduled's running mark in the drawer, as a
    /// workspace's row wears one. A queued run waits for a slot and an AWAITING_APPROVAL one waits on you: neither.
    public static func running(_ runs: [ScheduleRunView]) -> Bool {
        runs.contains { $0.state == "RUNNING" }
    }

    /// The drawer's number: how many schedules, and tasks waiting on a condition, need you; nothing at zero.
    public static func needsYouCount(_ schedules: [ScheduleView], waitingTasks: [ScheduleWaitingTask] = [],
                                     runs: [ScheduleRunView] = []) -> Int {
        schedules.filter { needsYou($0, runs: runs) }.count + waitingTasks.filter(\.condition.cantRead).count
    }

    // MARK: - A row's second line

    /// Why a run failed, as a clause: the server's reasonText (S2d) when it has one.
    public static func failureClause(failureReason: String?, reasonText: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if let reasonText, !reasonText.isEmpty { return reasonWords(reasonText, l10n: l10n) }
        guard let failureReason else { return nil }
        return C.failureReasons[failureReason].map { l10n.t($0) }
    }

    /// A run's reasonText as the server writes it: one of the shared sentences (`runReasonTexts`) is worded in
    /// `l10n`; any other is shown as it came (the shared `scheduleReasonWords`).
    public static func reasonWords(_ reasonText: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let en = OrbitL10n(.en)
        guard let key = C.runReasonTexts.values.first(where: { en.t($0) == reasonText }) else { return reasonText }
        return l10n.t(key)
    }

    /// Why a schedule is held, as a clause: 'the agent "auditor" is disabled', or without a name "its agent is
    /// disabled". The returned copy holds words in `l10n`, not keys.
    public static func heldClause(_ reason: String?, agent: String? = nil,
                                  workspace: String? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> ScheduleHeldCopy? {
        guard let reason, let entry = C.heldReasons[reason] else { return nil }
        let agent = agent.flatMap { $0.isEmpty ? nil : $0 }
        let workspace = workspace.flatMap { $0.isEmpty ? nil : $0 }
        let named = entry.inWorkspace != nil ? agent : workspace
        let clause = entry.unnamed != nil && named == nil
            ? l10n.t(entry.unnamed!)
            : l10n.say(entry.clause, ["agent": agent ?? "", "workspace": workspace ?? "", "arrow": ">"])
        return ScheduleHeldCopy(clause: clause, until: l10n.t(entry.until))
    }

    /// A schedule row's second line: "Every day at 02:00 · apiserver · Check only". A held schedule says why in
    /// place of the access, a paused one when it paused; a running one adds how long, a draft that it waits.
    public static func rowLine(rule: ScheduleRule, workspaceName: String?, accessLevel: String, state: String,
                               heldReason: String?, agentName: String? = nil, pausedAt: Date? = nil,
                               timezone: String? = nil, runningMinutes: Int? = nil, draft: Bool = false,
                               l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts = [ruleText(rule, form: .long, l10n: l10n)]
        if let workspaceName, !workspaceName.isEmpty { parts.append(workspaceName) }
        if state == "HELD" {
            parts.append(heldClause(heldReason, agent: agentName, l10n: l10n)?.clause
                         ?? accessCopy(accessLevel, l10n: l10n).label)
        } else if state == "PAUSED", let pausedAt, let timezone {
            parts.append(l10n.say(C.Row.pausedOn, ["date": dateText(pausedAt, timezone: timezone, l10n: l10n)]))
        } else {
            parts.append(accessCopy(accessLevel, l10n: l10n).label)
        }
        if let runningMinutes { parts.append(l10n.say(C.Row.runningFor, ["minutes": String(runningMinutes)])) }
        if draft { parts.append(l10n.t(C.Row.draft)) }
        return parts.joined(separator: C.separator)
    }

    /// A schedule row's second line on a phone (iOS board 01 ②), one line — the shared `schedulePhoneRowLine`:
    /// the short rule, then the workspace or (held) why in a few words, then "Open a PR" only when it may, when it
    /// paused, how long it has been running, or that it is a draft.
    public static func phoneRowLine(rule: ScheduleRule, workspaceName: String?, accessLevel: String, state: String,
                                    heldReason: String?, pausedAt: Date? = nil, timezone: String? = nil,
                                    runningMinutes: Int? = nil, draft: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts = [ruleText(rule, form: .short, l10n: l10n)]
        if state == "HELD" {
            parts.append(l10n.t(heldReason.flatMap { C.heldShort[$0] } ?? C.Tags.held))
        } else {
            if let workspaceName, !workspaceName.isEmpty { parts.append(workspaceName) }
            if accessLevel != "CHECK_ONLY" { parts.append(accessCopy(accessLevel, l10n: l10n).label) }
            if state == "PAUSED", let pausedAt, let timezone {
                parts.append(l10n.say(C.Row.pausedOn, ["date": dateText(pausedAt, timezone: timezone, l10n: l10n)]))
            }
        }
        if let runningMinutes { parts.append(l10n.say(C.Row.runningShort, ["minutes": String(runningMinutes)])) }
        if draft { parts.append(l10n.t(C.Row.draftShort)) }
        return parts.joined(separator: C.separator)
    }

    /// A past run's second line: "Ended without a report", "2.1.310 is out · you were notified".
    public static func runLine(state: String, summary: String?, failureReason: String?, reasonText: String?,
                               notified: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if state == "FAILED" || state == "MISSED" || state == "HELD" {
            // A reported failure says what the run reported, as its Waiting card and push do (W3).
            if let clause = reportedFailureClause(failureReason: failureReason, reasonText: reasonText, summary: summary,
                                                  l10n: l10n)
                ?? failureClause(failureReason: failureReason, reasonText: reasonText, l10n: l10n) {
                return capitalize(clause)
            }
            return runStateText(state, l10n)
        }
        var parts = [summary ?? runStateText(state, l10n)]
        if state == "CHANGED" || state == "NO_CHANGE" { parts.append(l10n.t(notified ? C.Row.notified : C.Row.notNotified)) }
        return parts.joined(separator: C.separator)
    }

    /// A run's row on the timeline, second line (the shared `scheduleRunRowLine`, docs/mocks/schedule-run-now-covers-slot):
    /// a run under way reads as its schedule's row (`rowLine`, or `phoneRowLine` on a phone) with how long it has run,
    /// except a Run now, which says what it is: "Run now, in place of 10:00 · orbit-ws02 · running for 3 min" when it
    /// covers a slot, "Extra run · …" otherwise. A scheduled run waiting behind another (`ahead`) says so: "… · waiting
    /// for the 08:30 run to end". An ended run reads `runLine`, and a covering run that ended well names the slot it
    /// ran in place of first.
    public static func runRowLine(_ schedule: ScheduleView, _ run: ScheduleRunView, timezone: String,
                                  agentName: String? = nil, runningMinutes: Int? = nil, ahead: ScheduleRunView? = nil,
                                  notified: Bool = false, phone: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let slot = run.coversSlotAt.flatMap(parse).map { localParts($0, timezone: timezone).time }
        if !inProgress.contains(run.state) {
            let line = runLine(state: run.state, summary: run.summary, failureReason: run.failureReason,
                               reasonText: run.reasonText, notified: notified, l10n: l10n)
            guard let slot, run.state == "NO_CHANGE" || run.state == "CHANGED" else { return line }
            return [l10n.say(C.Row.ranEarly, ["time": slot]), line].joined(separator: C.separator)
        }
        if run.trigger == "MANUAL" {
            var parts = [slot.map { l10n.say(phone ? C.Row.inPlaceOfShort : C.Row.inPlaceOf, ["time": $0]) }
                         ?? l10n.t(C.Row.extraRun)]
            if !phone, let name = schedule.workspaceName, !name.isEmpty { parts.append(name) }
            if let runningMinutes {
                parts.append(l10n.say(phone ? C.Row.runningShort : C.Row.runningFor, ["minutes": String(runningMinutes)]))
            }
            return parts.joined(separator: C.separator)
        }
        let line = phone
            ? phoneRowLine(rule: schedule.rule, workspaceName: schedule.workspaceName, accessLevel: schedule.accessLevel,
                           state: schedule.state, heldReason: schedule.heldReason, runningMinutes: runningMinutes,
                           l10n: l10n)
            : rowLine(rule: schedule.rule, workspaceName: schedule.workspaceName, accessLevel: schedule.accessLevel,
                      state: schedule.state, heldReason: schedule.heldReason, agentName: agentName,
                      runningMinutes: runningMinutes, l10n: l10n)
        guard run.state == "QUEUED", let ahead, let at = parse(ahead.plannedAt) else { return line }
        return [line, l10n.say(C.Row.waitingBehind, ["time": localParts(at, timezone: timezone).time])]
            .joined(separator: C.separator)
    }

    /// A schedule row's last-run line (docs/mocks/schedule-last-run ②), the shared `ScheduleLastRunLine`.
    public struct LastRunLine: Equatable, Sendable {
        public let tone: TagTone
        /// "Last run yesterday 10:00"; on a phone "Yesterday 10:00".
        public let when: String
        /// The result, set in the tone: "Passed", "Changed", "Failed", "Missed".
        public let state: String
        /// Why or what: the failure's clause, else the run's summary.
        public let detail: String?
        public var text: String { ([when, state] + (detail.map { [$0] } ?? [])).joined(separator: C.separator) }
    }

    static let lastRunTones: [String: TagTone] = [
        "QUEUED": .mute, "RUNNING": .mute, "AWAITING_APPROVAL": .held, "NO_CHANGE": .new, "CHANGED": .new,
        "FAILED": .fail, "MISSED": .held, "HELD": .held, "SKIPPED": .mute, "CANCELLED": .mute,
    ]

    /// How a schedule's last ended run went, for its row (the shared `scheduleLastRunLine`): nil when it never ran
    /// (D3), or when that run was planned today, since Today lists it as a row of its own (D6). A run of the last week
    /// is named by its weekday ("Monday 09:00"), an older one by its date ("Nov 30 09:00").
    public static func lastRunLine(_ schedule: ScheduleView, now: Date, timezone: String,
                                   phone: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> LastRunLine? {
        guard let run = schedule.lastRun, let planned = parse(run.plannedAt) else { return nil }
        let at = localParts(planned, timezone: timezone)
        let back = localParts(now, timezone: timezone).dayNumber - at.dayNumber
        if back <= 0 { return nil }
        let day = back == 1 ? l10n.t(phone ? C.Dates.yesterday : C.Dates.yesterdayLower)
            : back < 7 ? weekdayWord(C.weekdays, at.weekday, l10n)
            : monthDayText(at, l10n: l10n)
        let dayAt = l10n.say(C.Dates.at, ["day": day, "time": at.time])
        let when = phone ? dayAt : l10n.say(C.Row.lastRun, ["when": dayAt])
        let failed = run.state == "FAILED" || run.state == "MISSED" || run.state == "HELD"
        let detail: String?
        if failed {
            detail = (reportedFailureClause(failureReason: run.failureReason, reasonText: run.reasonText,
                                            summary: run.summary, l10n: l10n)
                ?? failureClause(failureReason: run.failureReason, reasonText: run.reasonText, l10n: l10n)).map(capitalize)
        } else {
            let flat = (run.summary ?? "").split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
            detail = flat.isEmpty ? nil : flat
        }
        return LastRunLine(tone: lastRunTones[run.state] ?? .mute, when: when, state: runStateText(run.state, l10n),
                           detail: detail)
    }

    // MARK: - The timeline

    public enum GroupKey: String, Sendable { case condition = "CONDITION", today = "TODAY",
                                                  tomorrow = "TOMORROW", day = "DAY", later = "LATER", paused = "PAUSED" }

    public enum TimelineItem: Equatable, Sendable, Identifiable {
        case schedule(ScheduleView, at: String?)
        /// `ahead`: the run under way this queued one waits behind (docs/mocks/schedule-run-now-covers-slot ④).
        case run(ScheduleView, ScheduleRunView, at: String, ahead: ScheduleRunView? = nil)
        case draft(ScheduleCard, at: String)
        /// A task that starts when its condition holds (condition-triggers board ④ ①).
        case task(ScheduleWaitingTask)

        public var at: String? {
            switch self {
            case .schedule(_, let at): return at
            case .run(_, _, let at, _), .draft(_, let at): return at
            case .task: return nil
            }
        }

        public var id: String {
            switch self {
            case .schedule(let s, _): return "schedule-\(s.id)"
            case .run(_, let r, _, _): return "run-\(r.id)"
            case .draft(let c, _): return "draft-\(c.id)"
            case .task(let t): return "task-\(t.id)"
            }
        }
    }

    public struct TimelineGroup: Equatable, Sendable, Identifiable {
        public let key: GroupKey
        /// "Waiting for a condition", "Today", "Monday", "Later", "Paused".
        public let title: String
        /// "Fri, Nov 14" under Today and Tomorrow, "Nov 17" under a day, the count under a condition and Paused.
        public let subtitle: String?
        public let items: [TimelineItem]
        public var id: String { key == .day ? "day-\(title)" : key.rawValue }
    }

    static let inProgress: Set<String> = ["QUEUED", "RUNNING", "AWAITING_APPROVAL"]
    /// A run that gave its place to another one or was called off: it did no work, so it has no row of its own.
    static let noRow: Set<String> = ["SKIPPED", "CANCELLED"]

    /// The runs the timeline shows (schedule.ts timelineRuns): one per schedule (owner 2026-12-04), its most recent.
    /// That is the one under way when there is one, else the latest of today's ended runs; when that one is MISSED,
    /// the streak of MISSED runs it ends, which `collapseMissedItems` draws as one row. Skipped and cancelled runs are
    /// never shown. A queued run waiting behind a started one is shown too, with that run as `ahead`
    /// (docs/mocks/schedule-run-now-covers-slot ④), unless the started one is a Run now covering its slot (§8.4):
    /// that slot runs only if the Run now fails.
    static func timelineRuns(_ runs: [ScheduleRunView],
                             isToday: (ScheduleRunView) -> Bool) -> [(run: ScheduleRunView, ahead: ScheduleRunView?)] {
        var order: [String] = []
        var bySchedule: [String: [ScheduleRunView]] = [:]
        for run in runs where !noRow.contains(run.state) && (inProgress.contains(run.state) || isToday(run)) {
            if bySchedule[run.scheduleId] == nil { order.append(run.scheduleId) }
            bySchedule[run.scheduleId, default: []].append(run)
        }
        var out: [(run: ScheduleRunView, ahead: ScheduleRunView?)] = []
        for id in order {
            let list = bySchedule[id]!.sorted {
                (parse($0.plannedAt) ?? .distantPast) > (parse($1.plannedAt) ?? .distantPast)
            }
            let started = list.first(where: { $0.state != "QUEUED" && inProgress.contains($0.state) })
            let queued = list.first(where: { $0.state == "QUEUED" })
            if let started {
                out.append((started, nil))
                let slot = started.coversSlotAt.flatMap(parse)
                if let queued, slot == nil || slot != parse(queued.plannedAt) { out.append((queued, started)) }
                continue
            }
            if let queued {
                out.append((queued, nil))
                continue
            }
            guard let latest = list.first else { continue }
            if latest.state != "MISSED" { out.append((latest, nil)); continue }
            for r in list { if r.state != "MISSED" { break }; out.append((r, nil)) }
        }
        return out
    }

    /// The Scheduled page's groups (§9.2), in the viewer's zone: Waiting for a condition (the ACTIVE WHEN schedules and
    /// the tasks waiting on their startWhen, the ones whose condition cannot be read first: a condition has no day, so
    /// it is a group of its own above Today, condition-triggers §9), Today, Tomorrow, each day of the coming week by
    /// its name, Later, Paused (held before paused: a held one has no next run to be placed on). A schedule appears on
    /// the day of its next run, a draft on the day of its first; a run under way on its planned day, an ended one on
    /// today's when it was planned today (docs/mocks/schedule-last-run D4; earlier ones are its schedule's
    /// `lastRunLine`); a schedule shows one run, its most recent, never a skipped or cancelled one, and a run waiting behind one under
    /// way beside it (`timelineRuns`). There is no group of errors (owner 2026-11-19, replacing Needs you): a failing
    /// schedule is tagged on its own row (`scheduleCircle(_:runs:)`). Ended schedules appear nowhere; empty groups are
    /// left out; a day is in time order.
    public static func timeline(schedules: [ScheduleView], runs: [ScheduleRunView] = [], drafts: [ScheduleCard] = [],
                                waitingTasks: [ScheduleWaitingTask] = [],
                                now: Date, timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> [TimelineGroup] {
        let today = localParts(now, timezone: timezone).dayNumber
        var byID: [String: ScheduleView] = [:]
        for s in schedules { byID[s.id] = s }
        var days: [Int: [(Int, TimelineItem)]] = [:]
        var later: [(Int, TimelineItem)] = []
        var order = 0
        func place(_ item: TimelineItem, _ at: String) {
            guard let date = parse(at) else { return }
            let day = max(localParts(date, timezone: timezone).dayNumber, today)
            order += 1
            if day - today >= 7 { later.append((order, item)) } else { days[day, default: []].append((order, item)) }
        }
        let byTitle: (ScheduleView, ScheduleView) -> Bool = {
            $0.title.compare($1.title, options: [.caseInsensitive]) == .orderedAscending
        }
        let byTaskTitle: (ScheduleWaitingTask, ScheduleWaitingTask) -> Bool = {
            $0.title.compare($1.title, options: [.caseInsensitive]) == .orderedAscending
        }
        let when = schedules.filter { s in
            if case .when = s.rule { return s.state == "ACTIVE" }
            return false
        }.sorted(by: byTitle)
        let tasks = waitingTasks.sorted(by: byTaskTitle)
        // Can't read first: the rows that need the owner lead the group.
        let cantRead: (ScheduleView) -> Bool = { $0.condition?.cantRead == true }
        let conditionItems: [TimelineItem] = when.filter(cantRead).map { .schedule($0, at: nil) }
            + tasks.filter(\.condition.cantRead).map { .task($0) }
            + when.filter { !cantRead($0) }.map { .schedule($0, at: nil) }
            + tasks.filter { !$0.condition.cantRead }.map { .task($0) }
        let paused = schedules.filter { $0.state == "PAUSED" || $0.state == "HELD" }.sorted {
            let a = $0.state == "HELD" ? 0 : 1, b = $1.state == "HELD" ? 0 : 1
            return a != b ? a < b : byTitle($0, $1)
        }

        for s in schedules where s.state == "ACTIVE" {
            if let next = s.nextDueAt { place(.schedule(s, at: next), next) }
        }
        for card in drafts {
            if let first = card.when?.firstRunAt { place(.draft(card, at: first), first) }
        }
        let isToday: (ScheduleRunView) -> Bool = { run in
            parse(run.plannedAt).map { localParts($0, timezone: timezone).dayNumber == today } ?? false
        }
        for (run, ahead) in timelineRuns(runs, isToday: isToday) {
            guard let schedule = byID[run.scheduleId] else { continue }
            place(.run(schedule, run, at: run.plannedAt, ahead: ahead), run.plannedAt)
        }

        func byTime(_ a: (Int, TimelineItem), _ b: (Int, TimelineItem)) -> Bool {
            let ta = a.1.at.flatMap(parse)?.timeIntervalSince1970 ?? 0
            let tb = b.1.at.flatMap(parse)?.timeIntervalSince1970 ?? 0
            return ta != tb ? ta < tb : a.0 < b.0
        }
        var groups: [TimelineGroup] = []
        if !conditionItems.isEmpty {
            groups.append(TimelineGroup(key: .condition, title: l10n.t(ConditionCopy.group),
                                        subtitle: String(conditionItems.count), items: conditionItems))
        }
        for day in days.keys.sorted() {
            let items = days[day]!.sorted(by: byTime).map(\.1)
            guard let at = items.first?.at.flatMap(parse) else { continue }
            let offset = day - today
            let p = localParts(at, timezone: timezone)
            if offset == 0 || offset == 1 {
                groups.append(TimelineGroup(key: offset == 0 ? .today : .tomorrow,
                                            title: l10n.t(offset == 0 ? C.groups["TODAY"]! : C.groups["TOMORROW"]!),
                                            subtitle: dayWithWeekdayText(at, timezone: timezone, l10n: l10n), items: items))
            } else {
                groups.append(TimelineGroup(key: .day, title: weekdayWord(C.weekdays, p.weekday, l10n),
                                            subtitle: dateText(at, timezone: timezone, l10n: l10n), items: items))
            }
        }
        if !later.isEmpty {
            groups.append(TimelineGroup(key: .later, title: l10n.t(C.groups["LATER"]!), subtitle: nil,
                                        items: later.sorted(by: byTime).map(\.1)))
        }
        if !paused.isEmpty {
            groups.append(TimelineGroup(key: .paused, title: l10n.t(C.groups["PAUSED"]!), subtitle: String(paused.count),
                                        items: paused.map { .schedule($0, at: nil) }))
        }
        return groups
    }

    // MARK: - The envelope card: Now / Asked

    static let accessOrder: [String: Int] = ["CHECK_ONLY": 0, "OPEN_PR": 1, "LAND": 2]

    /// The parts of `after` wider than `before`, in the card's order (schedule-envelope.ts widenedParts).
    public static func widenedParts(before: ScheduleEnvelope, after: ScheduleEnvelope) -> [String] {
        var parts: [String] = []
        if after.workspaceId != before.workspaceId { parts.append("WORKSPACE") }
        if (accessOrder[after.accessLevel] ?? 0) > (accessOrder[before.accessLevel] ?? 0) { parts.append("ACCESS_LEVEL") }
        if after.runsPerWeek > before.runsPerWeek { parts.append("RUNS_PER_WEEK") }
        if let hash = after.commandHash, hash != before.commandHash { parts.append("PROBE_COMMAND") }
        let approved = before.diagnosticCommands ?? []
        if (after.diagnosticCommands ?? []).contains(where: { !approved.contains($0) }) { parts.append("DIAGNOSTIC_COMMANDS") }
        return parts
    }

    public struct EnvelopeSide: Equatable, Sendable {
        /// The part set in bold on Asked ("Daily 10:00", "Open a PR").
        public let lead: String
        public let detail: String
        public let text: String
    }

    /// The part a card is about: access first, then where it runs, how often.
    static func headPart(_ widens: [String]) -> String? {
        ["ACCESS_LEVEL", "WORKSPACE", "PROBE_COMMAND", "DIAGNOSTIC_COMMANDS", "RUNS_PER_WEEK"].first(where: widens.contains)
    }

    /// An envelope card's Now and Asked lines (board 2/2 ② ③).
    public static func envelopeSides(widens: [String], now: ScheduleEnvelope?, asked: ScheduleEnvelope,
                                     ruleNow: ScheduleRule? = nil, ruleAsked: ScheduleRule? = nil,
                                     workspaceNames: [String: String] = [:],
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> (now: EnvelopeSide?, asked: EnvelopeSide) {
        let part = headPart(widens)
        func side(_ e: ScheduleEnvelope, _ rule: ScheduleRule?, _ isNow: Bool) -> EnvelopeSide {
            if part == "ACCESS_LEVEL" {
                let a = accessCopy(e.accessLevel, l10n: l10n)
                let detail = isNow ? a.brief : a.detail
                return EnvelopeSide(lead: a.label, detail: detail,
                                    text: l10n.say(C.EnvelopeCard.accessSide, ["label": a.label, "detail": detail]))
            }
            if part == "PROBE_COMMAND" {
                // The command verbatim on both sides: what was approved, and what Allow would approve (board ⑥).
                let command = rule?.condition?.command ?? ""
                return EnvelopeSide(lead: command, detail: "", text: command)
            }
            if part == "DIAGNOSTIC_COMMANDS" {
                // The commands verbatim on both sides: what was approved, and what Allow would approve.
                // Now reads the schedule's own rule (its list is the approved one), Asked the proposed rule.
                var commands = e.diagnosticCommands ?? []
                if case .when(_, _, _, let ruled)? = rule { commands = ruled }
                let text = commands.isEmpty ? l10n.t(ScheduleConditionCopy.diagnosticsNone) : commands.joined(separator: "; ")
                return EnvelopeSide(lead: text, detail: "", text: text)
            }
            let costs = runsOnlyText(e.runsPerWeek, l10n)
            let lead = part == "WORKSPACE"
                ? (workspaceNames[e.workspaceId] ?? e.workspaceId)
                : rule.map { ruleText($0, form: .short, l10n: l10n) } ?? ""
            return EnvelopeSide(lead: lead, detail: costs,
                                text: lead.isEmpty ? capitalize(costs) : "\(lead)\(C.separator)\(costs)")
        }
        return (now.map { side($0, ruleNow, true) }, side(asked, ruleAsked ?? ruleNow, false))
    }

    /// "Let Codex stable check open PRs?"
    public static func envelopeTitle(_ title: String, widens: [String], workspaceName: String? = nil,
                                     accessLevel: String? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let part = headPart(widens) ?? "RUNS_PER_WEEK"
        if part == "DIAGNOSTIC_COMMANDS" { return l10n.say(ScheduleConditionCopy.diagnosticsTitle, ["title": title]) }
        if part == "ACCESS_LEVEL" && accessLevel == "LAND" { return l10n.say(C.EnvelopeCard.landTitle, ["title": title]) }
        guard let key = C.EnvelopeCard.titles[part] else { return "" }
        return l10n.say(key, ["title": title, "workspace": workspaceName ?? "{workspace}"])
    }

    /// The card's decline button: "Keep check only", "Keep weekly", else "Keep as it is".
    public static func keepLabel(widens: [String], now: ScheduleEnvelope?, workspaceName: String? = nil,
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let part = headPart(widens)
        if part == "ACCESS_LEVEL", now?.accessLevel == "CHECK_ONLY" { return l10n.t(C.keep["ACCESS_LEVEL"]!) }
        if part == "RUNS_PER_WEEK", now?.runsPerWeek == 1 { return l10n.t(C.keep["RUNS_PER_WEEK"]!) }
        if part == "WORKSPACE", let workspaceName { return l10n.say(C.keep["WORKSPACE"]!, ["workspace": workspaceName]) }
        if part == "PROBE_COMMAND" { return l10n.t(ScheduleConditionCopy.keep) }
        if part == "DIAGNOSTIC_COMMANDS" { return l10n.t(ScheduleConditionCopy.diagnosticsKeep) }
        return l10n.t(C.keep["other"]!)
    }

    /// The note under an envelope card.
    public static func envelopeNote(widens: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if widens.contains("PROBE_COMMAND") { return l10n.t(ScheduleConditionCopy.commandNote) }
        if widens.contains("DIAGNOSTIC_COMMANDS") { return l10n.t(ScheduleConditionCopy.diagnosticsNote) }
        let applies = l10n.t(C.EnvelopeCard.appliesFromNextRun)
        return widens.contains("ACCESS_LEVEL")
            ? l10n.say(C.sentences, ["first": applies, "second": l10n.t(C.EnvelopeCard.checkedEachRun)])
            : applies
    }

    /// A widen card in Waiting on you: "<reason> Now: Check only. Asked: Open a PR · edits in its own worktree…".
    public static func widenWaitingText(reason: String, widens: [String], now: ScheduleEnvelope?,
                                        asked: ScheduleEnvelope, ruleNow: ScheduleRule? = nil,
                                        ruleAsked: ScheduleRule? = nil, workspaceNames: [String: String] = [:],
                                        l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let sides = envelopeSides(widens: widens, now: now, asked: asked, ruleNow: ruleNow, ruleAsked: ruleAsked,
                                  workspaceNames: workspaceNames, l10n: l10n)
        let access = headPart(widens) == "ACCESS_LEVEL"
        let nowText = sides.now.map { access ? $0.lead : $0.text } ?? ""
        let askedText = access ? "\(sides.asked.lead)\(C.separator)\(sides.asked.detail)" : sides.asked.text
        return l10n.say(C.Waiting.widenBody, ["reason": reason, "now": nowText, "asked": askedText])
            .trimmingCharacters(in: .whitespaces)
    }

    /// The pieces an envelope card draws, from the card and the schedule it changes.
    public struct EnvelopeCardText: Equatable, Sendable {
        public let title: String
        public let now: EnvelopeSide?
        public let asked: EnvelopeSide
        public let keep: String
        public let note: String
    }

    public static func envelopeCard(_ card: ScheduleCard, scheduleTitle: String?,
                                    ruleNow: ScheduleRule?, l10n: OrbitL10n = OrbitL10n(.en)) -> EnvelopeCardText? {
        guard let envelope = card.envelope else { return nil }
        var names: [String: String] = [:]
        for lines in [envelope.now, envelope.asked].compactMap({ $0 }) {
            if let name = lines.runsIn.workspaceName { names[lines.runsIn.workspaceId] = name }
        }
        let ruleAsked = ScheduleRule(json: card.proposed?["rule"])
        let sides = envelopeSides(widens: envelope.widens, now: envelope.now?.envelope, asked: envelope.asked.envelope,
                                  ruleNow: ruleNow, ruleAsked: ruleAsked, workspaceNames: names, l10n: l10n)
        let title = card.title ?? scheduleTitle ?? ""
        return EnvelopeCardText(
            title: envelopeTitle(title, widens: envelope.widens, workspaceName: envelope.asked.runsIn.workspaceName,
                                 accessLevel: envelope.asked.may.accessLevel, l10n: l10n),
            now: sides.now, asked: sides.asked,
            keep: keepLabel(widens: envelope.widens, now: envelope.now?.envelope,
                            workspaceName: envelope.now?.runsIn.workspaceName, l10n: l10n),
            note: envelopeNote(widens: envelope.widens, l10n: l10n))
    }

    // MARK: - A change conversation (§8.2, board 03-change)

    /// The opening's rows, in order, as label and text (the shared `scheduleChangeOpeningRows`).
    /// The server writes the opening's lines in English; each is worded again in `l10n` when it reads back as the
    /// server writes it (the shared `scheduleWhenWords`, `scheduleRunsInWords`, `scheduleMayWords`,
    /// `scheduleCostsWords`). What it does is the agent's own words, never translated.
    public static func changeOpeningRows(_ opening: ScheduleChangeOpening,
                                         l10n: OrbitL10n = OrbitL10n(.en)) -> [(label: String, text: String)] {
        [
            (l10n.t(C.ChangeConversation.does), opening.does),
            (l10n.t(C.ChangeConversation.when), whenWords(opening.when, l10n: l10n)),
            (l10n.t(C.ChangeConversation.runsIn), runsInWords(opening.runsIn, l10n: l10n)),
            (l10n.t(C.ChangeConversation.may), mayWords(opening.may, l10n: l10n)),
            (l10n.t(C.ChangeConversation.costs), costsWords(opening.costs, l10n: l10n)),
        ]
    }

    /// "Change Codex stable check": the draft page's and the conversation's title.
    public static func changeConversationTitle(_ title: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.say(C.ChangeConversation.title, ["title": title])
    }

    /// "What should change about Codex stable check? This is what it does now:".
    public static func changeConversationLead(_ title: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.say(C.ChangeConversation.lead, ["title": title])
    }

    // MARK: - The server's own lines, in the reader's language

    /// The rule an English long-form rule text says ("Every Monday at 09:00"), or nil when it does not read back
    /// exactly (the shared `ruleOfText`).
    static func ruleOfText(_ text: String) -> ScheduleRule? {
        let en = OrbitL10n(.en)
        let workweek = ["MON", "TUE", "WED", "THU", "FRI"]
        func daysOf(_ words: String) -> [String]? {
            if words == en.t(C.Every.workweek) { return workweek }
            if words == en.t(C.Every.weekend) { return ["SAT", "SUN"] }
            var days: [String] = []
            for word in words.components(separatedBy: ", ") {
                guard let d = weekdayOrder.first(where: {
                    word == en.t(C.weekdays[$0]!) || word == en.t(C.weekdaysShort[$0]!)
                }) else { return nil }
                days.append(d)
            }
            return days
        }
        func isTime(_ s: Substring) -> Bool {
            s.count == 5 && s[s.index(s.startIndex, offsetBy: 2)] == ":"
                && s.enumerated().allSatisfy { $0.offset == 2 || $0.element.isASCII && $0.element.isNumber }
        }
        func read() -> ScheduleRule? {
            if text == en.t(C.Rules.longOnce) { return .once(at: "") }
            // "Every day at 09:00", "Every Mon, Thu at 10:00", "Weekdays at 09:00".
            if let at = text.range(of: " at ", options: .backwards), isTime(text[at.upperBound...]) {
                let time = String(text[at.upperBound...])
                let head = text[..<at.lowerBound]
                if head == "Weekdays" { return .weekly(time: time, weekdays: workweek) }
                if head.hasPrefix("Every ") {
                    let words = String(head.dropFirst("Every ".count))
                    if words == "day" { return .daily(time: time) }
                    return daysOf(words).map { .weekly(time: time, weekdays: $0) }
                }
            }
            // "Every 30 min, 09:00–18:00, Mon–Fri", "Every hour", "Every 2 hours from 08:00, weekends".
            guard text.hasPrefix("Every ") else { return nil }
            var rest = Substring(text.dropFirst("Every ".count))
            var minutes = 60
            if rest.hasPrefix("hour") {
                rest = rest.dropFirst("hour".count)
            } else {
                let digits = rest.prefix(while: { $0.isASCII && $0.isNumber })
                guard let n = Int(digits) else { return nil }
                rest = rest.dropFirst(digits.count)
                if rest.hasPrefix(" min") { minutes = n; rest = rest.dropFirst(" min".count) }
                else if rest.hasPrefix(" hours") { minutes = n * 60; rest = rest.dropFirst(" hours".count) }
                else { return nil }
            }
            var time = "00:00"
            var until: String?
            if rest.hasPrefix(", "), rest.count >= 13, isTime(rest.dropFirst(2).prefix(5)),
               rest.dropFirst(7).hasPrefix("–"), isTime(rest.dropFirst(8).prefix(5)) {
                time = String(rest.dropFirst(2).prefix(5))
                until = String(rest.dropFirst(8).prefix(5))
                rest = rest.dropFirst(13)
            } else if rest.hasPrefix(" from "), isTime(rest.dropFirst(6).prefix(5)) {
                time = String(rest.dropFirst(6).prefix(5))
                rest = rest.dropFirst(11)
            }
            var weekdays = weekdayOrder
            if rest.hasPrefix(", ") {
                guard let days = daysOf(String(rest.dropFirst(2))) else { return nil }
                weekdays = days
            } else if !rest.isEmpty {
                return nil
            }
            return .every(minutes: minutes, time: time, until: until, weekdays: weekdays)
        }
        guard let rule = read(), ruleText(rule, form: .long) == text else { return nil }
        return rule
    }

    /// An opening's When: "Every day at 09:00 · Asia/Shanghai", or a condition's "When raw used above 90%".
    public static func whenWords(_ when: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let parts = when.components(separatedBy: C.separator)
        if let rule = ruleOfText(parts.first ?? "") {
            return ([ruleText(rule, form: .long, l10n: l10n)] + parts.dropFirst()).joined(separator: C.separator)
        }
        guard when.hasPrefix("When "), when.count > "When ".count else { return when }
        return l10n.say(ScheduleConditionCopy.rulesLong, ["condition": String(when.dropFirst("When ".count))])
    }

    /// An opening's Runs in: "apiserver · Codex agent".
    public static func runsInWords(_ runsIn: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var name = runsIn
        var engine: String?
        if runsIn.hasSuffix(" agent"), let dot = runsIn.range(of: C.separator, options: .backwards) {
            let word = runsIn[dot.upperBound...].dropLast(" agent".count)
            if !word.isEmpty, !word.contains(where: \.isWhitespace) {
                name = String(runsIn[..<dot.lowerBound])
                engine = String(word)
            }
        }
        let deleted = ScheduledChatCopy.pageChatDeletedWorkspace
        if name == OrbitL10n(.en).t(deleted) { name = l10n.t(deleted) }
        return runsInText(workspaceName: name, engine: engine, l10n: l10n)
    }

    /// An opening's May: "Check only · reads and reports, edits nothing".
    public static func mayWords(_ may: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let level = ["CHECK_ONLY", "OPEN_PR", "LAND"].first(where: { mayText($0) == may }) else { return may }
        return mayText(level, l10n: l10n)
    }

    /// An opening's Costs: "Up to 7 runs a week".
    public static func costsWords(_ costs: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard costs.hasPrefix("Up to "), costs.hasSuffix(" a week") else { return costs }
        let middle = costs.dropFirst("Up to ".count).dropLast(" a week".count)
        let digits = middle.prefix(while: { $0.isASCII && $0.isNumber })
        let unit = middle.dropFirst(digits.count)
        guard let runs = Int(digits), unit == " run" || unit == " runs" else { return costs }
        return costsText(runsPerWeek: runs, l10n: l10n)
    }

    /// A create card's notice: "You'll hear about new versions and failures only."
    public static func noticeWords(_ notice: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if notice == createNotice(findings: nil) { return createNotice(findings: nil, l10n: l10n) }
        let lead = "You'll hear about new ", tail = " and failures only."
        guard notice.hasPrefix(lead), notice.hasSuffix(tail), notice.count > lead.count + tail.count else { return notice }
        return createNotice(findings: String(notice.dropFirst(lead.count).dropLast(tail.count)), l10n: l10n)
    }

    // MARK: - History and the change line

    /// Who a history entry names: You, Session or Run — and You allowed for a change a session or a run asked for
    /// that grew the envelope, which only the owner's Allow can apply (§4). In a team it is the one who allowed it who
    /// reads "You"; a change by hand keeps nobody, so everybody reads "A member".
    public static func historyWho(changedBy: String, before: [String: JSONValue]?,
                                  after: [String: JSONValue]?, l10n: OrbitL10n = OrbitL10n(.en),
                                  allowedByUserId: String? = nil,
                                  reader: TeamAccounts.Reader? = nil) -> (who: String, text: String) {
        if changedBy != "USER", let b = ScheduleEnvelope(json: before?["envelope"]),
           let a = ScheduleEnvelope(json: after?["envelope"]), !widenedParts(before: b, after: a).isEmpty {
            return ("ALLOWED", l10n.decided(C.History.who["ALLOWED"]!, C.History.whoMember["ALLOWED"]!,
                                            by: reader?.decidedBy(allowedByUserId, l10n: l10n)))
        }
        if changedBy == "USER", reader != nil { return (changedBy, l10n.t(C.History.whoMember["USER"]!)) }
        return (changedBy, C.History.who[changedBy].map { l10n.t($0) } ?? changedBy)
    }

    static func fieldValueText(_ field: String, _ value: JSONValue?, names: [String: String], l10n: OrbitL10n) -> String {
        guard let value, value != .null else { return field == "endAt" || field == "maxRuns" ? l10n.t(C.History.noEnd) : "" }
        if field == "accessLevel" { return C.access[value.asString ?? ""].map { l10n.t($0.label) } ?? (value.asString ?? "") }
        if field == "workspaceId" { return names[value.asString ?? ""] ?? (value.asString ?? "") }
        return value.asString ?? ""
    }

    /// A new prompt or intent as its change line says it: one line of at most 120 characters; Open shows the whole text.
    static func promptChangeText(_ text: String) -> String {
        let flat = text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        guard flat.count > 120 else { return flat }
        // `flat` starts with no space, so trimming both ends only drops the cut's trailing space.
        return String(flat.prefix(119)).trimmingCharacters(in: .whitespaces) + "…"
    }

    static func ruleChangeText(before: ScheduleRule?, after: ScheduleRule, l10n: OrbitL10n) -> (field: String?, text: String) {
        if let before, let bt = before.time, let at = after.time {
            let sameShape: Bool
            switch (before, after) {
            case (.daily, .daily): sameShape = true
            case (.weekly(_, let a), .weekly(_, let b)): sameShape = a == b
            default: sameShape = false
            }
            if sameShape && bt != at {
                let field = l10n.t(C.History.fields["rule"]!)
                return (field, l10n.say(C.History.change, ["field": field, "before": bt, "after": at]))
            }
            if bt == at {
                // "Daily → Mondays 10:00": the time is said once, after the arrow. Every language's short rule ends
                // in its time.
                var was = String(ruleText(before, form: .short, l10n: l10n).dropLast(bt.count))
                while was.hasSuffix(" ") { was.removeLast() }
                if was.hasSuffix(" at") { was.removeLast(3) }
                return (nil, l10n.say(C.History.ruleChange, ["before": was, "after": ruleText(after, form: .short, l10n: l10n)]))
            }
        }
        return (nil, l10n.say(C.History.ruleChange, ["before": before.map { ruleText($0, form: .short, l10n: l10n) } ?? "",
                                                     "after": ruleText(after, form: .short, l10n: l10n)]))
    }

    /// What a revision changed, as one line: "Time 10:00 → 09:00", "Access → Open a PR", "Prompt: …",
    /// "Daily → Mondays 10:00", "Name: Codex check → Codex stable check", "Created · Check only · up to 7 runs a
    /// week", "Paused". `field` is the label the change line lowercases.
    public static func recordParts(revision: Int, before: [String: JSONValue]?, after: [String: JSONValue],
                                   names: [String: String] = [:], l10n: OrbitL10n = OrbitL10n(.en)) -> (field: String?, text: String) {
        if revision == 1 || before == nil {
            let envelope = ScheduleEnvelope(json: after["envelope"])
            let access = after["accessLevel"]?.asString ?? envelope?.accessLevel
            return (nil, l10n.say(C.History.created, [
                "access": access.map { accessCopy($0, l10n: l10n).label } ?? "",
                "runs": envelope.map { runsOnlyText($0.runsPerWeek, l10n) } ?? "",
            ]))
        }
        let before = before ?? [:]
        if let state = after["state"]?.asString {
            if state == "PAUSED" { return (nil, l10n.t(C.History.paused)) }
            if state == "ENDED" {
                return (nil, l10n.say(C.History.ended, ["reason": endedReasonText(after["endedReason"], l10n)]))
            }
            if state == "ACTIVE" { return (nil, l10n.t(C.History.resumed)) }
        }
        let fields = after.keys.filter { $0 != "envelope" && $0 != "endedReason" }.sorted()
        guard let key = fields.first(where: { $0 == "rule" }) ?? fields.first(where: { $0 == "accessLevel" })
            ?? orderedFirst(after: after, among: fields) else { return (nil, "") }
        if key == "rule", let rule = ScheduleRule(json: after["rule"]) {
            return ruleChangeText(before: ScheduleRule(json: before["rule"]), after: rule, l10n: l10n)
        }
        let label = C.History.fields[key].map { l10n.t($0) } ?? key
        let a = fieldValueText(key, after[key], names: names, l10n: l10n)
        if key == "prompt" || key == "intent" {
            return (label, l10n.say(C.History.changeText, ["field": label, "after": promptChangeText(a)]))
        }
        if key == "title" {
            let was = fieldValueText(key, before[key], names: names, l10n: l10n)
            return (label, l10n.say(C.History.changeText, ["field": label, "after": "\(was) → \(a)"]))
        }
        if key == "accessLevel" { return (label, l10n.say(C.History.changeTo, ["field": label, "after": a])) }
        return (label, l10n.say(C.History.change, ["field": label,
                                                   "before": fieldValueText(key, before[key], names: names, l10n: l10n),
                                                   "after": a]))
    }

    /// "goal reached": why a schedule ended, or nothing for a reason this build does not know.
    static func endedReasonText(_ reason: JSONValue?, _ l10n: OrbitL10n) -> String {
        C.endedReasons[reason?.asString ?? ""].map { l10n.t($0) } ?? ""
    }

    /// The web takes the first key the change wrote; a Swift dictionary has no order, so the field list's
    /// order (`history.fields`) stands in for it.
    static func orderedFirst(after: [String: JSONValue], among fields: [String]) -> String? {
        let order = ["title", "prompt", "intent", "rule", "timezone", "endAt", "maxRuns", "accessLevel", "workspaceId"]
        return order.first(where: fields.contains) ?? fields.first
    }

    /// A person's rename as the history says it (§8.4 *Rename*): "Renamed from “Codex check”". Nil for any other
    /// record, an agent's new title included (web `scheduleRenamedText`).
    public static func renamedText(_ record: ScheduleChangeRecord, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard record.changedBy == "USER", record.after.count == 1, record.after["title"] != nil,
              let before = record.before else { return nil }
        return l10n.say(C.History.renamed, ["title": before["title"]?.asString ?? ""])
    }

    /// The title a rename field would save: trimmed, and nil when that is empty or the name it opened with.
    public static func renameTitle(_ draft: String, from title: String) -> String? {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty || trimmed == title.trimmingCharacters(in: .whitespacesAndNewlines) ? nil : trimmed
    }

    public static func recordText(_ record: ScheduleChangeRecord, names: [String: String] = [:], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        recordParts(revision: record.revision, before: record.before, after: record.after, names: names, l10n: l10n).text
    }

    /// The change line in a session: "Changed Codex stable check: time 10:00 → 09:00", or for an end "Ended
    /// Release 2.0 freeze watch: goal reached · by this run".
    public static func changeLineText(title: String, revision: Int, changedBy: String, before: [String: JSONValue]?,
                                      after: [String: JSONValue], names: [String: String] = [:], l10n: OrbitL10n = OrbitL10n(.en),
                                      reader: TeamAccounts.Reader? = nil) -> String {
        if after["state"]?.asString == "ENDED" {
            let reason = endedReasonText(after["endedReason"], l10n)
            let by = changedBy == "USER" ? l10n.decided(C.Record.byYou, C.Record.byMember, by: reader?.decidedBy(nil, l10n: l10n))
                : l10n.t(changedBy == "RUN" ? C.Record.byThisRun : C.Record.byASession)
            return l10n.say(C.Record.ended, ["title": title, "reason": reason, "by": by])
        }
        let parts = recordParts(revision: revision, before: before, after: after, names: names, l10n: l10n)
        let change = parts.field.map { parts.text.hasPrefix($0) } == true ? lowerFirst(parts.text) : parts.text
        return l10n.say(C.Record.changed, ["title": title, "change": change])
    }

    public static func changeLineText(_ record: ScheduleChangeRecord, names: [String: String] = [:], l10n: OrbitL10n = OrbitL10n(.en),
                                      reader: TeamAccounts.Reader? = nil) -> String {
        changeLineText(title: record.title, revision: record.revision, changedBy: record.changedBy,
                       before: record.before, after: record.after, names: names, l10n: l10n, reader: reader)
    }

    /// The change line's parts for drawing: "Changed " + bold title + ": rest".
    public static func changeLineParts(_ record: ScheduleChangeRecord, names: [String: String] = [:],
                                       l10n: OrbitL10n = OrbitL10n(.en),
                                       reader: TeamAccounts.Reader? = nil) -> (lead: String, title: String, rest: String) {
        let text = changeLineText(record, names: names, l10n: l10n, reader: reader)
        guard !record.title.isEmpty, let range = text.range(of: record.title) else { return (text, "", "") }
        return (String(text[..<range.lowerBound]), record.title, String(text[range.upperBound...]))
    }

    // MARK: - Waiting on you

    public struct WaitingText: Equatable, Sendable {
        public let title: String
        public let kind: String
        public let body: String
        public let actions: [String]
        public var alwaysAllow: String? = nil
    }

    static let summaryMax = 120

    /// The failure clause a failure card and its push say (S5 `failedWaitingClause`): a REPORTED_FAILED run's own
    /// summary, one line of at most 120 characters with no closing full stop, else the reason's clause.
    static func failedWaitingClause(failureReason: String?, reasonText: String?, summary: String?,
                                    l10n: OrbitL10n) -> String {
        reportedFailureClause(failureReason: failureReason, reasonText: reasonText, summary: summary, l10n: l10n)
            ?? failureClause(failureReason: failureReason, reasonText: reasonText, l10n: l10n)
            ?? l10n.t(C.failureReasons["REPORTED_FAILED"]!)
    }

    /// A REPORTED_FAILED run's clause with its own summary (shared `reportedFailureClause`), or nil when the run has
    /// none, or the server wrote its own reasonText.
    static func reportedFailureClause(failureReason: String?, reasonText: String?, summary: String?,
                                      l10n: OrbitL10n) -> String? {
        guard reasonText == nil, let template = C.failureReasonsWithSummary[failureReason ?? ""] else { return nil }
        var flat = (summary ?? "").split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        while let last = flat.last, last == "." || last == "。" { flat.removeLast() }
        guard !flat.isEmpty else { return nil }
        let clipped = flat.count <= summaryMax
            ? flat
            : String(flat.prefix(summaryMax - 1)).trimmingCharacters(in: .whitespaces) + "…"
        return l10n.say(template, ["summary": clipped])
    }

    /// A failure's push (S5 `scheduleFailedPush`): the card's title, and "The last run ended without a report. It
    /// keeps running until you pause it."
    public static func failedPush(title: String, consecutiveFailures: Int, failureReason: String?, reasonText: String?,
                                  summary: String? = nil, plannedAt: String, timezone: String,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> (title: String, body: String) {
        let card = failedWaiting(title: title, consecutiveFailures: consecutiveFailures, failureReason: failureReason,
                                 reasonText: reasonText, summary: summary, plannedAt: plannedAt, timezone: timezone,
                                 l10n: l10n)
        return (card.title, l10n.say(C.Push.failedBody, ["reason": failedWaitingClause(failureReason: failureReason,
                                                                                        reasonText: reasonText,
                                                                                        summary: summary, l10n: l10n)]))
    }

    /// "Release 2.0 freeze watch ended itself".
    public static func goalReachedPushTitle(_ title: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.say(C.Push.goalReachedTitle, ["title": title])
    }

    /// "Nightly audit reported after all": a run that reported late, once the owner stepped in.
    public static func reportedLatePushTitle(_ title: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.say(C.Push.reportedLateTitle, ["title": title])
    }

    /// §8.5: "Stopped as planned after 12 runs", "after 1 run": the planned-end push and an ENDED row's read.
    public static func stoppedAsPlannedText(runs: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(C.Push.stoppedAsPlanned, ["count": .number(runs)])
    }

    /// A failed schedule's card: "Nightly pg spec sweep failed 3 runs in a row".
    public static func failedWaiting(title: String, consecutiveFailures: Int, failureReason: String?,
                                     reasonText: String?, summary: String? = nil, plannedAt: String,
                                     timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> WaitingText {
        let at = parse(plannedAt) ?? Date(timeIntervalSince1970: 0)
        return WaitingText(
            title: consecutiveFailures > 1
                ? l10n.say(C.Waiting.failedTitleInARow, ["title": title, "count": String(consecutiveFailures)])
                : l10n.say(C.Waiting.failedTitle, ["title": title]),
            kind: l10n.t(C.Waiting.kindsSchedule),
            body: l10n.say(C.Waiting.failedBody, [
                "reason": failedWaitingClause(failureReason: failureReason, reasonText: reasonText, summary: summary,
                                              l10n: l10n),
                "when": l10n.say(C.Dates.dateAt, ["date": dateText(at, timezone: timezone, l10n: l10n),
                                                  "time": localParts(at, timezone: timezone).time]),
            ]),
            actions: [l10n.t(C.Actions.openRun), l10n.t(C.Actions.pauseSchedule)])
    }

    /// A held schedule's card: "Weekly dependency audit is held".
    public static func heldWaiting(title: String, heldReason: String?, plannedAt: String, agentName: String? = nil,
                                   workspaceName: String? = nil, now: Date, timezone: String,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> WaitingText {
        let held = heldClause(heldReason, agent: agentName, workspace: workspaceName, l10n: l10n)
        let entry = heldReason.flatMap { C.heldReasons[$0] }
        let agent = entry?.inWorkspace != nil
        let reason: String
        if let inWorkspace = entry?.inWorkspace, let agentName, !agentName.isEmpty, let workspaceName, !workspaceName.isEmpty {
            reason = l10n.say(inWorkspace, ["agent": agentName, "workspace": workspaceName])
        } else {
            reason = held?.clause ?? ""
        }
        return WaitingText(
            title: l10n.say(C.Waiting.heldTitle, ["title": title]),
            kind: l10n.t(C.Waiting.kindsSchedule),
            body: l10n.say(C.Waiting.heldBody, [
                "when": pastWhenText(parse(plannedAt) ?? now, now: now, timezone: timezone, l10n: l10n),
                "reason": reason,
                "until": held?.until ?? l10n.t(C.heldReasons["SESSION_REFUSED"]!.until),
            ]),
            actions: [l10n.t(agent ? C.Actions.openAgentSettings : C.Actions.openSchedule), l10n.t(C.Actions.resume)])
    }

    /// A run's approval card: "Nightly pg spec sweep wants to run a command".
    public static func approvalWaiting(title: String, deadline: String, nextAt: String?, pattern: String,
                                       workspaceName: String, now: Date, timezone: String,
                                       l10n: OrbitL10n = OrbitL10n(.en)) -> WaitingText {
        let deadlineTime = parse(deadline).map { localParts($0, timezone: timezone).time } ?? ""
        let next = nextAt.flatMap(parse).map { lowerDay(dayText($0, now: now, timezone: timezone, l10n: l10n), l10n: l10n) } ?? ""
        return WaitingText(
            title: l10n.say(C.Waiting.approvalTitle, ["title": title]),
            kind: l10n.t(C.Waiting.kindsRun),
            body: l10n.say(C.Waiting.approvalBody, ["deadline": deadlineTime, "next": next]),
            actions: [l10n.t(C.Actions.alwaysAllow), l10n.t(C.Actions.allowOnce), l10n.t(C.Actions.deny)],
            alwaysAllow: l10n.say(C.Waiting.approvalAlwaysAllow, ["pattern": pattern, "workspace": workspaceName]))
    }

    /// How long a run waits on an approval before it fails (§6.4): the approval card's deadline.
    public static let approvalTimeout: TimeInterval = 2 * 60 * 60

    // MARK: - A run's session

    /// "Scheduled run · planned 10:00, started 10:01 · access Check only".
    public static func runStripText(plannedAt: String, startedAt: String?, accessLevel: String,
                                    timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.say(C.RunSession.strip, [
            "planned": parse(plannedAt).map { localParts($0, timezone: timezone).time } ?? "",
            "started": startedAt.flatMap(parse).map { localParts($0, timezone: timezone).time } ?? "—",
            "access": accessCopy(accessLevel, l10n: l10n).label,
        ])
    }

    /// "Run of Nov 13": the label for a run in a schedule's history.
    public static func capitalizedRunOf(plannedAt: String, timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        capitalize(runOfText(plannedAt: plannedAt, timezone: timezone, l10n: l10n))
    }

    /// The delete question's title: "Delete “Codex stable check”?".
    public static func deleteTitle(_ title: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.say(C.DeleteConfirm.title, ["title": title])
    }

    /// "run of Nov 13".
    public static func runOfText(plannedAt: String, timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.say(C.RunSession.runOf, ["date": parse(plannedAt).map { dateText($0, timezone: timezone, l10n: l10n) } ?? ""])
    }

    /// A run that has ended, which is when its report is drawn.
    public static func runEnded(_ state: String) -> Bool {
        ["NO_CHANGE", "CHANGED", "FAILED", "MISSED", "SKIPPED", "HELD", "CANCELLED"].contains(state)
    }

    /// Whether a run's report is a failure's line rather than "Reported: …".
    public static func runReportFailed(_ state: String) -> Bool {
        state != "NO_CHANGE" && state != "CHANGED"
    }

    /// Whether this run's finding was new, and whether the owner was told (the web's `runFindingFacts`): the list's
    /// own answer when it carries one, else worked out from the schedule's findings.
    public static func runFindingFacts(_ run: ScheduleRunView,
                                       findings: [ScheduleFindingView]) -> (newFinding: Bool, notified: Bool) {
        if let isNew = run.newFinding { return (isNew, run.notified ?? false) }
        guard let key = run.key, let finding = findings.first(where: { $0.key == key }),
              let first = finding.firstRunId else { return (false, false) }
        let isNew = PublicID.storageKey(first) == PublicID.storageKey(run.id)
        return (isNew, isNew && finding.notifiedAt != nil)
    }

    /// The record's Undo still applies: it has a door, nothing undid it, and it is not itself an undo.
    public static func recordUndoable(_ record: ScheduleChangeRecord) -> Bool {
        record.undo != nil && record.undoneByRevision == nil && record.undoOfRevision == nil
    }

    /// "Reported: Changed · codex@0.49.0 · you were notified".
    public static func reportedText(state: String, key: String?, notified: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts = [l10n.say(C.RunSession.reported, ["state": runStateText(state, l10n)])]
        if let key, !key.isEmpty { parts.append(key) }
        if notified { parts.append(l10n.t(C.Row.notified)) }
        return parts.joined(separator: C.separator)
    }
}

extension OrbitL10n {
    /// A catalog message whose `{name}` arguments are all text: the schedule words' way of filling a key. A plural
    /// argument goes through `t` with a `.number`.
    public func say(_ key: String, _ values: [String: String] = [:]) -> String {
        t(key, values.mapValues { .text($0) })
    }
}
