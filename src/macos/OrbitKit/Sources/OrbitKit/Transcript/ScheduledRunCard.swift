import Foundation

// The turn that OPENS a scheduled run, as the control plane recorded it beside the echo
// (`scheduledRun`, apiserver `schedules/scheduled-run-card.ts`).
//
// That turn is the `<scheduled-run>` block followed by the schedule's prompt, all written for the
// AGENT (docs/scheduled-tasks-design.md §6.3). Drawn as a message it was the account owner's own
// bubble — several screens on a phone. The card says what a person reading the run wants: which run,
// what they asked for, what carries over from the runs before, and the prompt, folded.
//
// The web reads the same payload with `parseScheduledRunOpening` (src/web/src/lib/scheduledRunOpening.ts)
// and draws it as `ScheduledRunCard.tsx`. This is that reading for iOS and macOS: the same three
// fields that make a payload a card at all, and a payload that is not a card parses as NOTHING —
// which leaves every turn stored before the payload existed drawn exactly as it was, the bubble.
// `ScheduledRunCopyParityTests` holds the two ends' words to each other. Nothing here is read out of
// the turn's text.

/// A scheduled run's opening turn, as the control plane recorded it. Mirrors `@orbit/shared`'s
/// `ScheduledRunCard` (src/shared/src/scheduled-run-card.ts).
public struct ScheduledRunCard: Codable, Equatable, Sendable {
    /// A run its condition fired rather than its clock.
    public enum Trigger: String, Codable, Sendable {
        case scheduled = "SCHEDULED"
        case condition = "CONDITION"
    }

    /// How the run before this one ended.
    public enum LastRunState: String, Codable, Sendable, CaseIterable {
        case noChange = "NO_CHANGE"
        case changed = "CHANGED"
        case failed = "FAILED"
    }

    /// The most the run may do.
    public enum AccessLevel: String, Codable, Sendable {
        case checkOnly = "CHECK_ONLY"
        case openPR = "OPEN_PR"
        case land = "LAND"
    }

    public struct LastRun: Codable, Equatable, Sendable {
        public let state: LastRunState
        public let date: String

        public init(state: LastRunState, date: String) {
            self.state = state
            self.date = date
        }
    }

    /// One key reported so far; `firstReported` is nil for the baseline.
    public struct ReportedKey: Codable, Equatable, Sendable {
        public let key: String
        public let firstReported: String?

        public init(key: String, firstReported: String? = nil) {
            self.key = key
            self.firstReported = firstReported
        }
    }

    /// A condition run's firing: the condition in words, then the reading and how long it held.
    public struct Firing: Codable, Equatable, Sendable {
        public let condition: String
        public let reading: String
        public let held: String?

        public init(condition: String, reading: String, held: String? = nil) {
            self.condition = condition
            self.reading = reading
            self.held = held
        }
    }

    /// The schedule the run belongs to; nil when the card was read off the text alone.
    public let scheduleId: String?
    public let runNumber: Int
    public let title: String
    public let trigger: Trigger
    /// The planned (or fired) time in the schedule's zone, as the block wrote it: `18:00 Asia/Singapore`.
    public let plannedLocal: String
    /// The person's own words when they asked for the schedule.
    public let intent: String
    public let lastRun: LastRun?
    /// The keys reported so far, in the block's order (oldest first).
    public let reported: [ReportedKey]
    /// Keys the block counted rather than listed.
    public let reportedMore: Int
    public let note: String?
    public let accessLevel: AccessLevel
    public let firing: Firing?
    /// The schedule's prompt: everything after the block.
    public let prompt: String

    public init(scheduleId: String? = nil, runNumber: Int, title: String, trigger: Trigger = .scheduled,
                plannedLocal: String = "", intent: String = "", lastRun: LastRun? = nil,
                reported: [ReportedKey] = [], reportedMore: Int = 0, note: String? = nil,
                accessLevel: AccessLevel = .checkOnly, firing: Firing? = nil, prompt: String = "") {
        self.scheduleId = scheduleId
        self.runNumber = runNumber
        self.title = title
        self.trigger = trigger
        self.plannedLocal = plannedLocal
        self.intent = intent
        self.lastRun = lastRun
        self.reported = reported
        self.reportedMore = reportedMore
        self.note = note
        self.accessLevel = accessLevel
        self.firing = firing
        self.prompt = prompt
    }

    /// The card a `user` event's payload carries, or nil for the ordinary case — every turn that is
    /// not a scheduled run's opening, and every one stored before the payload existed.
    public static func parse(_ payload: JSONValue) -> ScheduledRunCard? {
        parseCard(payload["scheduledRun"])
    }

    /// A card names its run and its schedule's title and lists the keys reported: those three are
    /// what make it one (the web reader's own three checks, `parseScheduledRunOpening`), and a value
    /// missing any is not drawn at all — never half a card. Every other field defaults.
    public static func parseCard(_ value: JSONValue?) -> ScheduledRunCard? {
        guard case .object(let card)? = value,
              let runNumber = card["runNumber"]?.intValue,
              let title = card["title"]?.stringValue, !title.isEmpty,
              case .array(let reported)? = card["reported"] else { return nil }
        let firing: Firing? = {
            guard case .object(let f)? = card["firing"],
                  let condition = f["condition"]?.stringValue,
                  let reading = f["reading"]?.stringValue else { return nil }
            return Firing(condition: condition, reading: reading, held: f["held"]?.stringValue)
        }()
        let lastRun: LastRun? = {
            guard case .object(let l)? = card["lastRun"],
                  let state = l["state"]?.stringValue.flatMap(LastRunState.init),
                  let date = l["date"]?.stringValue else { return nil }
            return LastRun(state: state, date: date)
        }()
        return ScheduledRunCard(
            scheduleId: card["scheduleId"]?.stringValue,
            runNumber: runNumber,
            title: title,
            trigger: card["trigger"]?.stringValue.flatMap(Trigger.init) ?? (firing != nil ? .condition : .scheduled),
            plannedLocal: card["plannedLocal"]?.stringValue ?? "",
            intent: card["intent"]?.stringValue ?? "",
            lastRun: lastRun,
            reported: reported.compactMap { entry in
                guard let key = entry["key"]?.stringValue else { return nil }
                return ReportedKey(key: key, firstReported: entry["firstReported"]?.stringValue)
            },
            reportedMore: card["reportedMore"]?.intValue ?? 0,
            note: card["note"]?.stringValue,
            accessLevel: card["accessLevel"]?.stringValue.flatMap(AccessLevel.init) ?? .checkOnly,
            firing: firing,
            prompt: card["prompt"]?.stringValue ?? "")
    }
}

/// What the card says, in the web's own words: `lib/scheduledRunOpening.ts`'s `SCHEDULED_RUN_COPY`,
/// which `ScheduledRunCopyParityTests` holds this end to.
public enum ScheduledRunCardCopy {
    public static let label = "Scheduled run started"
    public static let firedLabel = "Condition run started"
    public static func run(_ n: Int) -> String { "Run \(n)" }
    public static let asked = "Asked"
    public static let firedBecause = "Fired because"
    public static func held(_ duration: String) -> String { "held \(duration)" }
    public static let lastRun = "Last run"
    public static let firstRun = "None, this is the first"
    public static let reported = "Already reported"
    public static let nothingReported = "Nothing yet"
    public static let baseline = "baseline"
    public static func more(_ n: Int) -> String { "+\(n) more" }
    public static let note = "Note"
    public static let prompt = "Prompt"
    public static let showDetails = "Show details"
    public static let hideDetails = "Hide details"
    public static let openSchedule = "Open the scheduled task ↗"
    public static let planned = "planned"
    public static let fired = "fired"
    public static let raw = "Show what the agent was handed"
    public static let undelivered = "The session has not confirmed it received this."

    /// How many reported keys the folded card names before counting the rest
    /// (`SCHEDULED_RUN_FOLDED_KEYS`).
    public static let foldedKeys = 3

    public static func state(_ state: ScheduledRunCard.LastRunState) -> String {
        switch state {
        case .noChange: return "No change"
        case .changed: return "Changed"
        case .failed: return "Failed"
        }
    }

    /// `Sep 27` for `2026-09-27`: a calendar date, read in no zone (the web's `scheduledRunDay`).
    public static func day(_ date: String) -> String {
        let parts = date.split(separator: "-")
        guard parts.count == 3, let year = Int(parts[0]), let month = Int(parts[1]), let day = Int(parts[2]),
              (1...12).contains(month), (1...31).contains(day) else { return date }
        var components = DateComponents()
        components.year = year
        components.month = month
        components.day = day
        guard let at = utcGregorian.date(from: components) else { return date }
        return monthDayUTC.string(from: at)
    }

    private static let utcGregorian: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }()

    private static let monthDayUTC: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US")
        formatter.timeZone = TimeZone(identifier: "UTC")!
        formatter.dateFormat = "MMM d"
        return formatter
    }()

    /// The newest keys first — the block lists oldest first; the folded card names the newest.
    public static func newestFirst(_ card: ScheduledRunCard) -> [ScheduledRunCard.ReportedKey] {
        card.reported.reversed()
    }

    /// The keys a card names while folded, and how many more it counts instead.
    public static func keys(_ card: ScheduledRunCard, open: Bool) -> (shown: [ScheduledRunCard.ReportedKey], hidden: Int) {
        let newest = newestFirst(card)
        let shown = open ? newest : Array(newest.prefix(foldedKeys))
        return (shown, newest.count - shown.count + card.reportedMore)
    }

    /// The value of the Fired because row: `condition · reading, held 2d`.
    public static func firingLine(_ firing: ScheduledRunCard.Firing) -> String {
        var line = "\(firing.condition) · \(firing.reading)"
        if let held = firing.held { line += ", \(Self.held(held))" }
        return line
    }

    /// The value of the Last run row.
    public static func lastRunLine(_ card: ScheduledRunCard) -> String {
        guard let lastRun = card.lastRun else { return firstRun }
        return "\(state(lastRun.state)) · \(day(lastRun.date))"
    }

    /// The card's head: "Scheduled run started", or "Condition run started" for a firing.
    public static func heading(_ card: ScheduledRunCard) -> String {
        card.trigger == .condition ? firedLabel : label
    }

    /// The footnote: "Run 12 · planned 18:00 Asia/Singapore", with the turn's own time when known.
    public static func meta(_ card: ScheduledRunCard, ts: String? = nil, now: Date = Date()) -> String {
        var line = "\(run(card.runNumber)) · \(card.trigger == .condition ? fired : planned) \(card.plannedLocal)"
        if let ts, let relative = RelativeTime.format(ts, now: now) { line += " · \(relative)" }
        return line
    }
}
