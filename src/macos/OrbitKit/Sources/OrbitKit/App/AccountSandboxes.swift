import Foundation

// Settings → Sandboxes (docs/sandbox-design.md §9; docs/mocks/ios-settings-sandboxes):
// the account's Orbit Cloud sandboxes, monthly/daily core-hours usage, per-sandbox event history,
// and pure formatting/chart rules mirrored 1:1 from web's `SandboxesPage.tsx`, `SandboxUsageCharts.tsx`
// and `lib/sandboxRows.ts`.

public struct AccountSandbox: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let kind: String?
    public let profile: String?
    public let state: String
    public let purpose: String?
    public let imageRef: String
    public let imageDigest: String?
    public let cpuMillis: Int
    public let memoryMiB: Int?
    public let diskGiB: Int
    public let runsForSessionId: String?
    public let runsForSessionTitle: String?
    public let createdAt: String
    public let stopsAt: String?
    public let stopReason: String?
    public let purgeAt: String?
    public let purgedAt: String?
    public let purgeReason: String?
    public let diskUsedBytes: String?
    public let failure: String?
    public let seedFailure: String?
    public let queuePosition: Int?
    public let queuedAt: String?
    public let queueEndsAt: String?
    /// When its latest run started (a wake starts a new one); nil until it has run, or from an older apiserver.
    public let runStartedAt: String?
    /// When it last stopped; nil while it runs or wakes.
    public let stoppedAt: String?
    /// When it was asked for: the create call, or the latest wake call. Nil from an older apiserver.
    public let requestedAt: String?
    /// Total core-hours across all runs of this sandbox; populated on paginated reads (`GET /sandboxes/account/page`).
    public let coreHours: Double?

    public init(id: String, kind: String? = nil, profile: String? = nil, state: String, purpose: String? = nil,
                imageRef: String, imageDigest: String? = nil,
                cpuMillis: Int = 1000, memoryMiB: Int? = nil, diskGiB: Int = 10,
                runsForSessionId: String? = nil, runsForSessionTitle: String? = nil,
                createdAt: String, stopsAt: String? = nil, stopReason: String? = nil,
                purgeAt: String? = nil, purgedAt: String? = nil, purgeReason: String? = nil,
                diskUsedBytes: String? = nil, failure: String? = nil, seedFailure: String? = nil,
                queuePosition: Int? = nil, queuedAt: String? = nil, queueEndsAt: String? = nil,
                runStartedAt: String? = nil, stoppedAt: String? = nil, requestedAt: String? = nil,
                coreHours: Double? = nil) {
        self.id = id
        self.kind = kind
        self.profile = profile
        self.state = state
        self.purpose = purpose
        self.imageRef = imageRef
        self.imageDigest = imageDigest
        self.cpuMillis = cpuMillis
        self.memoryMiB = memoryMiB
        self.diskGiB = diskGiB
        self.runsForSessionId = runsForSessionId
        self.runsForSessionTitle = runsForSessionTitle
        self.createdAt = createdAt
        self.stopsAt = stopsAt
        self.stopReason = stopReason
        self.purgeAt = purgeAt
        self.purgedAt = purgedAt
        self.purgeReason = purgeReason
        self.diskUsedBytes = diskUsedBytes
        self.failure = failure
        self.seedFailure = seedFailure
        self.queuePosition = queuePosition
        self.queuedAt = queuedAt
        self.queueEndsAt = queueEndsAt
        self.runStartedAt = runStartedAt
        self.stoppedAt = stoppedAt
        self.requestedAt = requestedAt
        self.coreHours = coreHours
    }

    public var deleted: Bool { state == "PURGED" }
    public var isAndroid: Bool { kind == "ANDROID" }
    public var isWindows: Bool { kind == "WINDOWS" }
    public var isMacos: Bool { kind == "MACOS" }
    /// Android, Windows and macOS machines are discarded on stop: no disk is kept, and they cannot be woken (web `isEphemeral`).
    public var isEphemeral: Bool { isAndroid || isWindows || isMacos }
}

/// One page of an account's sandboxes (`GET /sandboxes/account/page`, §9).
public struct AccountSandboxPage: Decodable, Equatable, Sendable {
    public let items: [AccountSandbox]
    public let nextCursor: String?
    public let total: Int

    public init(items: [AccountSandbox], nextCursor: String? = nil, total: Int) {
        self.items = items
        self.nextCursor = nextCursor
        self.total = total
    }
}

public struct SandboxEvent: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let kind: String
    public let at: String
    public let stopReason: String?
    public let purgeReason: String?
    public let sessionId: String?
    public let sessionTitle: String?
    public let detail: String?
    public let queueOutcome: String?
    public let waitedMs: Int?

    public init(id: String, kind: String, at: String, stopReason: String? = nil, purgeReason: String? = nil,
                sessionId: String? = nil, sessionTitle: String? = nil, detail: String? = nil,
                queueOutcome: String? = nil, waitedMs: Int? = nil) {
        self.id = id
        self.kind = kind
        self.at = at
        self.stopReason = stopReason
        self.purgeReason = purgeReason
        self.sessionId = sessionId
        self.sessionTitle = sessionTitle
        self.detail = detail
        self.queueOutcome = queueOutcome
        self.waitedMs = waitedMs
    }
}

public struct SandboxShare: Decodable, Identifiable, Equatable, Sendable {
    public let sandboxId: String
    public let coreHours: Double
    public var id: String { sandboxId }

    public init(sandboxId: String, coreHours: Double) {
        self.sandboxId = sandboxId
        self.coreHours = coreHours
    }
}

public struct SandboxMonthUsage: Decodable, Identifiable, Equatable, Sendable {
    public let month: String
    public let coreHours: Double
    public let sandboxes: [SandboxShare]
    public let days: [SandboxDayUsage]?
    public var id: String { month }

    public init(month: String, coreHours: Double, sandboxes: [SandboxShare] = [], days: [SandboxDayUsage]? = nil) {
        self.month = month
        self.coreHours = coreHours
        self.sandboxes = sandboxes
        self.days = days
    }
}

public struct SandboxDayUsage: Decodable, Identifiable, Equatable, Sendable {
    public let day: String
    public let coreHours: Double
    public let sandboxes: Int
    public var id: String { day }

    public init(day: String, coreHours: Double, sandboxes: Int) {
        self.day = day
        self.coreHours = coreHours
        self.sandboxes = sandboxes
    }
}

public struct SandboxUsage: Decodable, Equatable, Sendable {
    public let asOf: String
    public let months: [SandboxMonthUsage]
    public let sandboxes: [SandboxShare]
    public let days: [SandboxDayUsage]?
    /// The types of sandbox this server has turned on (`LINUX`, `WINDOWS`, `ANDROID`, `MACOS`); nil from an older apiserver.
    public let kinds: [String]?

    public init(asOf: String, months: [SandboxMonthUsage], sandboxes: [SandboxShare] = [], days: [SandboxDayUsage]? = nil,
                kinds: [String]? = nil) {
        self.asOf = asOf
        self.months = months
        self.sandboxes = sandboxes
        self.days = days
        self.kinds = kinds
    }
}

/// A type of sandbox, and what it is for in a few words (web `SANDBOX_OS`, docs/mocks/sandbox-os-label).
public enum SandboxOS: String, CaseIterable, Sendable {
    case linux = "LINUX", windows = "WINDOWS", android = "ANDROID", macos = "MACOS"

    /// A payload from before kinds is Linux; nil for a kind this build does not know.
    public init?(kind: String?) {
        self.init(rawValue: kind ?? "LINUX")
    }

    public var title: String {
        switch self {
        case .linux: return "Linux"
        case .windows: return "Windows"
        case .android: return "Android"
        case .macos: return "macOS"
        }
    }

    public var use: String {
        switch self {
        case .linux: return "Any container image"
        case .windows: return "Installers and apps"
        case .android: return "Phone or tablet"
        case .macos: return "Swift builds and tests"
        }
    }

    /// "Linux · orbit-sandbox", "Windows · win11-dev", "Android · api36-phone", "macOS · macos26-dev" (web `machineLabel`).
    static func label(kind: String?, detail: String?) -> String {
        [SandboxOS(kind: kind)?.title, detail].compactMap { $0 }.joined(separator: " · ")
    }
}

/// Pure formatting, ordering, copy and chart calculations for Settings → Sandboxes.
public enum AccountSandboxes {
    // MARK: - Copy (web parity: SandboxesPage.tsx, sandboxRows.ts, settingsIndex.ts)

    public static let sandboxTypesHeader = "Sandbox types"
    public static let pageDescription =
        "Orbit Cloud sandboxes your agents create for checks that need root, another OS or a service."
    public static let enableTitle = "Enable sandboxes"
    public static let enableDescription =
        "Agents can create Orbit Cloud sandboxes and wake stopped Linux sandboxes for this account. Turning this off stops every running sandbox. Linux disks are kept for 30 days. Android devices are discarded. Windows and macOS sandboxes are discarded with their files and installed programs."
    public static let thisMonthFallback = "This month"
    public static let coreHoursUnit = "core-hours"
    public static let byDayTitle = "By day"
    public static let heroNote =
        "A core-hour is one CPU core a sandbox asked for, for one hour it ran. Stopped sandboxes add nothing. Days and months in your time zone."
    public static let runningAndPendingHeader = "Running and pending"
    public static let emptyRunning = "No sandbox is running or starting."
    public static let loading = "Loading…"
    public static let previousMonth = "Previous month"
    public static let nextMonth = "Next month"
    public static let historyHeader = "History"
    public static let allSandboxesLabel = "All sandboxes"
    public static let emptyHistory = "No sandbox yet. An agent creates one when a check needs it."
    public static let stopButton = "Stop"
    public static let stopTitle = "Stop this sandbox?"
    public static let stopDescription =
        "It stops adding core-hours. Its disk is kept for 30 days, and it can be woken with everything as it was."
    public static let androidStopCopy = SessionSandbox.androidStopCopy
    public static let windowsStopCopy = SessionSandbox.windowsStopCopy
    public static let macosStopCopy = SessionSandbox.macosStopCopy
    public static let stopConfirm = "Stop"
    public static let turnOffConfirm = "Turn off"
    public static let showMoreButton = "Show more"
    public static let historyButton = "History"
    public static let hideHistoryButton = "Hide history"
    public static let historyLoadFailed = "Couldn't load the history. Close and open it to try again."
    public static let stopWaiting = "Stop waiting"
    public static let deleteMenu = "Delete…"
    public static let deleteConfirm = "Delete"
    public static let forYourOwnTerminal = "for your own terminal"
    public static let untitledConversation = "Untitled conversation"
    public static let couldNotLoad = "Couldn't load sandboxes."

    public static func showingCount(_ shown: Int, of total: Int) -> String {
        "Showing \(shown) of \(total)"
    }

    public static func stopDescription(for row: AccountSandbox) -> String {
        if row.isWindows { return "It stops adding core-hours. \(windowsStopCopy)" }
        if row.isMacos { return "It stops adding core-hours. \(macosStopCopy)" }
        return row.isAndroid ? "It stops adding core-hours. \(androidStopCopy)" : stopDescription
    }

    // MARK: - State classification & ordering

    public enum DotKind: Equatable, Sendable {
        case live, pending, stopped, failed, purged
    }

    public static let settledStates: Set<String> = ["RUNNING", "STOPPED", "CANCELLED", "FAILED", "PURGED"]
    public static let meteredStates: Set<String> = ["RUNNING", "SEEDING"]
    /// Starting/waking rows list their requested size inline on their facts line.
    public static let startingStates: Set<String> = ["RESOLVING", "PROVISIONING", "UNPACKING", "STARTING", "WAKING"]
    public static let pendingStates: Set<String> = [
        "RESOLVING", "PROVISIONING", "UNPACKING", "STARTING", "WAKING", "STOPPING", "QUEUED",
    ]

    public static func dotKind(_ state: String) -> DotKind {
        if meteredStates.contains(state) { return .live }
        if pendingStates.contains(state) { return .pending }
        if state == "FAILED" { return .failed }
        if state == "PURGED" { return .purged }
        return .stopped
    }

    public static func hasTransitioning(_ rows: [AccountSandbox]) -> Bool {
        rows.contains { !settledStates.contains($0.state) }
    }

    /// Running and on their way first, then stopped and cancelled, then failed, deleted last; newest first within each.
    public static func groupRank(_ state: String) -> Int {
        if state == "PURGED" { return 3 }
        if state == "FAILED" { return 2 }
        if state == "STOPPED" || state == "CANCELLED" { return 1 }
        return 0
    }

    public static func orderedHistory(_ rows: [AccountSandbox]) -> [AccountSandbox] {
        rows.enumerated().sorted { a, b in
            let ra = groupRank(a.element.state)
            let rb = groupRank(b.element.state)
            return ra == rb ? a.offset < b.offset : ra < rb
        }.map(\.element)
    }

    /// Running and pending rows (board 05 / SandboxesPage.tsx): running or on their way, queued ones included,
    /// running first, then largest share.
    public struct ActiveRow: Identifiable, Equatable, Sendable {
        public let row: AccountSandbox
        public let coreHours: Double
        public var id: String { row.id }
    }

    public static func activeRows(_ rows: [AccountSandbox], currentMonth: SandboxMonthUsage?) -> [ActiveRow] {
        let shareOf = Dictionary(uniqueKeysWithValues: (currentMonth?.sandboxes ?? []).map { ($0.sandboxId, $0.coreHours) })
        return rows
            .filter { groupRank($0.state) == 0 }
            // A queued one adds nothing while it waits, so it shows no share until it runs again.
            .map { ActiveRow(row: $0, coreHours: $0.state == "QUEUED" ? 0 : shareOf[$0.id] ?? 0) }
            .sorted { a, b in
                let am = meteredStates.contains(a.row.state) ? 1 : 0
                let bm = meteredStates.contains(b.row.state) ? 1 : 0
                if am != bm { return am > bm }
                return a.coreHours > b.coreHours
            }
    }

    /// Sandboxes turning the account switch off would stop: every one running or on its way to running.
    public static func stoppedByTurningOff(_ rows: [AccountSandbox]) -> [AccountSandbox] {
        let inactive: Set<String> = ["STOPPING", "STOPPED", "CANCELLED", "FAILED", "PURGED"]
        return rows.filter { !inactive.contains($0.state) }
    }

    /// Settings Home row trailing value (approved mockup A):
    /// "Off" when disabled, "N running" / "N queued" when active, nil when enabled and idle.
    public static func homeRowValue(enabled: Bool, rows: [AccountSandbox]?) -> (text: String, active: Bool)? {
        if !enabled { return ("Off", false) }
        guard let rows else { return nil }
        let running = rows.filter { meteredStates.contains($0.state) || (groupRank($0.state) == 0 && $0.state != "QUEUED" && $0.state != "STOPPING") }.count
        let queued = rows.filter { $0.state == "QUEUED" }.count
        if running > 0 && queued > 0 { return ("\(running) running · \(queued) queued", true) }
        if running > 0 { return ("\(running) running", true) }
        if queued > 0 { return ("\(queued) queued", true) }
        return nil
    }

    // MARK: - Formatting (exact parity with src/web/src/lib/sandboxRows.ts)

    public static func purposeLine(_ row: AccountSandbox) -> String? {
        guard let line = row.purpose?.trimmingCharacters(in: .whitespacesAndNewlines), !line.isEmpty else { return nil }
        return line
    }

    /// The image's short name: its last path component with its tag, without the registry or a digest it carries.
    public static func imageName(_ imageRef: String) -> String {
        let named = imageRef.components(separatedBy: "@")[0]
        let short = named.components(separatedBy: "/").last ?? ""
        return short.isEmpty ? imageRef : short
    }

    /// What a sandbox runs, after its system's name: an Android, Windows or macOS machine's profile, else its image.
    public static func machineDetail(_ row: AccountSandbox) -> String? {
        guard row.isEphemeral else { return imageName(row.imageRef) }
        return row.profile.flatMap { $0.isEmpty ? nil : $0 }
    }

    public static func machineLabel(_ row: AccountSandbox) -> String {
        SandboxOS.label(kind: row.kind, detail: machineDetail(row))
    }

    public static func billName(_ row: AccountSandbox, timeZone: TimeZone = .current) -> String {
        if let purpose = purposeLine(row) { return purpose }
        let day: String
        if let date = RelativeTime.parse(row.createdAt) {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US")
            f.timeZone = timeZone
            f.dateFormat = "MMM d"
            day = f.string(from: date)
        } else {
            day = ""
        }
        return "\(machineLabel(row)), made \(day)"
    }

    public static func diskLine(_ row: AccountSandbox) -> String {
        let total = "\(row.diskGiB) GB"
        guard let raw = row.diskUsedBytes, let bytes = Double(raw) else { return "\(total) disk" }
        let gib = bytes / 1_073_741_824
        let size = gib >= 1
            ? String(format: "%g GB", (gib * 10).rounded() / 10)
            : "\(max(1, Int((bytes / 1_048_576).rounded()))) MB"
        return "\(size) of \(total)"
    }

    public static func accountDiskLine(_ row: AccountSandbox) -> String? {
        if row.isEphemeral { return nil }
        return row.deleted ? "\(row.diskGiB) GB disk" : diskLine(row)
    }

    public static func stateLine(_ row: AccountSandbox) -> String {
        if row.isAndroid && row.state == "PURGED" {
            if let reason = row.stopReason {
                return "Stopped: \(stopWords[reason] ?? reason) · Device discarded"
            }
            return "Device discarded"
        }
        if (row.isWindows || row.isMacos) && row.state == "PURGED" {
            if let reason = row.stopReason {
                return "Stopped: \(stopWords[reason] ?? reason) · Files deleted"
            }
            return "Stopped · Files deleted"
        }
        // A reset of an Android, Windows or macOS machine is a stop with no reason, back to RUNNING with its time kept
        // (docs/windows-sandbox-design.md §D2).
        if row.isEphemeral && row.state == "STOPPING" && row.stopReason == nil { return "Resetting" }
        let word = stateWords[row.state] ?? row.state
        if (row.state == "STOPPED" || row.state == "CANCELLED"), let reason = row.stopReason {
            return "\(word): \(stopWords[reason] ?? reason)"
        }
        return word
    }

    private static func clock(_ iso: String, timeZone: TimeZone = .current) -> String? {
        guard let date = RelativeTime.parse(iso) else { return nil }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = timeZone
        f.dateFormat = "HH:mm"
        return f.string(from: date)
    }

    public static func timeLine(_ row: AccountSandbox, now: Date, timeZone: TimeZone = .current, withStart: Bool = true) -> String? {
        if row.state == "QUEUED" {
            let since = row.queuedAt.flatMap { clock($0, timeZone: timeZone) }.map { "since \($0)" }
            return ["Waiting for room", row.queuePosition.map { "position \($0)" }, since]
                .compactMap { $0 }.joined(separator: " · ")
        }
        if row.state == "RUNNING", let at = row.stopsAt.flatMap(RelativeTime.parse) {
            let started = withStart ? row.runStartedAt.flatMap { clock($0, timeZone: timeZone) }.map { "started \($0)" } : nil
            let minutes = max(0, Int(ceil(at.timeIntervalSince(now) / 60)))
            let h = minutes / 60
            let m = minutes % 60
            let left = minutes < 1 ? (started == nil ? "Stops now" : "stops now") : (h > 0 ? "\(h)h \(m)m left" : "\(m)m left")
            return [started, left].compactMap { $0 }.joined(separator: " · ")
        }
        if !row.isEphemeral, row.state == "STOPPED", let at = row.purgeAt.flatMap(RelativeTime.parse) {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US")
            f.timeZone = timeZone
            f.dateFormat = "MMM d, yyyy"
            return "Disk kept until \(f.string(from: at))"
        }
        return nil
    }

    /// "12:40" on the reader's today, "Dec 16, 21:05" on another day of this year, "Oct 15, 2025, 10:02" before it.
    private static func when(_ date: Date, now: Date, timeZone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = timeZone
        if calendar.isDate(date, inSameDayAs: now) {
            f.dateFormat = "HH:mm"
        } else {
            let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
            f.dateFormat = sameYear ? "MMM d, HH:mm" : "MMM d, yyyy, HH:mm"
        }
        return f.string(from: date)
    }

    private static let historyStartingStates: Set<String> = ["RESOLVING", "PROVISIONING", "UNPACKING", "STARTING", "WAKING"]

    /// When a sandbox ran, as the first cell of its History row's strip (web `runWhen`,
    /// docs/mocks/sandbox-run-start-native/history-rows.png): Started 12:40 when its latest run started (Started Dec 16,
    /// 22:40 on another day), whether it runs, has stopped or is deleted; Since 14:03 while it starts, Made 11:30 for one
    /// that never ran. Nil while it waits for room or stops, and from an apiserver that sends no times.
    public static func runWhen(_ row: AccountSandbox, now: Date, timeZone: TimeZone = .current) -> (label: String, value: String)? {
        if row.state == "RUNNING" || row.state == "SEEDING" {
            return row.runStartedAt.flatMap(RelativeTime.parse).map { ("Started", when($0, now: now, timeZone: timeZone)) }
        }
        if historyStartingStates.contains(row.state) {
            return row.requestedAt.flatMap(RelativeTime.parse).map { ("Since", when($0, now: now, timeZone: timeZone)) }
        }
        guard ["STOPPED", "CANCELLED", "FAILED", "PURGED"].contains(row.state) else { return nil }
        guard let start = row.runStartedAt.flatMap(RelativeTime.parse) else {
            guard row.requestedAt != nil, let made = RelativeTime.parse(row.createdAt) else { return nil }
            return ("Made", when(made, now: now, timeZone: timeZone))
        }
        return ("Started", when(start, now: now, timeZone: timeZone))
    }

    /// What a sandbox holds, on its History row's strip (web `historyResources`): the cores and memory it asked for, and
    /// its disk ("5.8 / 40 GB" with a meter once measured, its size alone before that or once deleted); no disk for
    /// Android and Windows.
    public static func historyResources(_ row: AccountSandbox) -> (cpu: String, memory: String?, disk: SandboxResourceStrip.Disk?) {
        let strip = sandboxResourceStrip(row)
        if row.isEphemeral { return (strip.cpu, strip.memory, nil) }
        if row.deleted { return (strip.cpu, strip.memory, .init(detail: "\(row.diskGiB) GB", percent: nil, warn: false)) }
        return (strip.cpu, strip.memory, strip.disk)
    }

    public static func queuedLine(_ row: AccountSandbox, timeZone: TimeZone = .current) -> String {
        let since = row.queuedAt.flatMap { clock($0, timeZone: timeZone) }.map { " since \($0)" } ?? ""
        return "Queued: waiting for room\(since)"
    }

    public static func queuedPlaceLine(_ row: AccountSandbox) -> String {
        row.queuePosition.map { "Queued · position \($0)" } ?? "Queued"
    }

    public static func deletedLine(_ row: AccountSandbox, timeZone: TimeZone = .current) -> String? {
        guard row.deleted else { return nil }
        let on: String
        if let date = row.purgedAt.flatMap(RelativeTime.parse) {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US")
            f.timeZone = timeZone
            f.dateFormat = "MMM d, yyyy"
            on = " on \(f.string(from: date))"
        } else {
            on = ""
        }
        if row.isEphemeral {
            return "\(stateLine(row))\(on)"
        }
        let reason = row.purgeReason.map { ": \(purgeWords[$0] ?? $0)" } ?? ""
        return "Deleted\(on)\(reason)"
    }

    public static func failureLine(_ row: AccountSandbox) -> String {
        SessionSandbox.failureReason(row.failure ?? row.seedFailure, kind: row.kind).map { "Failed: \($0)" } ?? "Failed"
    }

    public static func historyTime(_ iso: String, timeZone: TimeZone = .current) -> String {
        guard let date = RelativeTime.parse(iso) else { return iso }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US")
        f.timeZone = timeZone
        f.dateFormat = "MMM d, yyyy, h:mm a"
        return f.string(from: date)
    }

    private static func waitLine(_ ms: Int) -> String {
        let total = max(0, Int((Double(ms) / 1000.0).rounded()))
        let minutes = total / 60
        let seconds = total % 60
        if minutes == 0 { return "\(seconds) s" }
        if minutes >= 60 {
            let rest = minutes % 60
            return rest == 0 ? "\(minutes / 60) h" : "\(minutes / 60) h \(rest) min"
        }
        return seconds == 0 ? "\(minutes) min" : "\(minutes) min \(seconds) s"
    }

    public static func historyLine(_ event: SandboxEvent) -> String {
        switch event.kind {
        case "CREATED": return "Created"
        case "WOKEN": return "Woken"
        case "STOPPED":
            return event.stopReason.map { "Stopped: \(stopWords[$0] ?? $0)" } ?? "Stopped"
        case "FAILED":
            return event.detail.flatMap { $0.isEmpty ? nil : "Failed: \($0)" } ?? "Failed"
        case "PURGED":
            return event.purgeReason.map { "Deleted: \(purgeWords[$0] ?? $0)" } ?? "Deleted"
        case "QUEUED": return "Queued for room"
        case "QUEUE_ENDED":
            let after = event.waitedMs.map { " after \(waitLine($0))" } ?? ""
            switch event.queueOutcome {
            case "STARTED": return "Started\(after) in the queue"
            case "TIMED_OUT": return "Left the queue\(after): no room"
            case "CANCELLED": return "Left the queue: stopped"
            case "CANNOT_FIT": return "Left the queue: too large to fit"
            default: return "Left the queue"
            }
        default:
            return event.kind
        }
    }

    /// "1.67 core-hours", "1 core-hour", "0 core-hours": at most two decimals.
    public static func coreHoursLine(_ coreHours: Double) -> String {
        let rounded = (coreHours * 100).rounded() / 100
        let num = formatNumber(rounded, maxDecimals: 2)
        return "\(num) core-hour\(rounded == 1 ? "" : "s")"
    }

    public static func coreHoursNumber(_ coreHours: Double) -> String {
        let rounded = (coreHours * 100).rounded() / 100
        return formatNumber(rounded, maxDecimals: 2)
    }

    public static func runningNowLine(count: Int, cores: Double, queued: Int = 0) -> String {
        let n = formatNumber(cores, maxDecimals: 1)
        let running: String
        if count == 0 {
            running = "Nothing running now"
        } else {
            let coreWord = cores == 1 ? "core" : "cores"
            let chWord = cores == 1 ? "core-hour" : "core-hours"
            running = "\(count) running now · \(n) \(coreWord) · adds \(n) \(chWord) an hour"
        }
        return queued > 0 ? "\(running) · \(queued) waiting for room" : running
    }

    public static func turnOffQuestion(running: Int, android: Int = 0, windows: Int = 0, macos: Int = 0) -> (title: String, description: String) {
        let stops: String
        let discarded = android + windows + macos
        let machines = [windows > 0 ? "Windows" : nil, macos > 0 ? "macOS" : nil].compactMap { $0 }.joined(separator: " and ")
        if discarded > 0 {
            stops = [
                "\(running == 1 ? "1 sandbox" : "\(running) sandboxes") will stop.",
                android > 0 ? "Android devices are discarded." : nil,
                machines.isEmpty ? nil : "\(machines) sandboxes are discarded with their files and installed programs.",
                running > discarded ? "Linux disks are kept for 30 days." : nil,
            ].compactMap { $0 }.joined(separator: " ")
        } else if running == 0 {
            stops = "No sandbox is running."
        } else if running == 1 {
            stops = "1 running sandbox will stop. It keeps its disk for 30 days."
        } else {
            stops = "\(running) running sandboxes will stop. Each keeps its disk for 30 days."
        }
        let actions = discarded > 0 ? "create a sandbox or wake a Linux sandbox" : "create or wake a sandbox"
        return (
            title: "Turn sandboxes off?",
            description: "\(stops) Agents cannot \(actions) until you turn this on again."
        )
    }

    public static func deleteQuestion(_ row: AccountSandbox) -> (title: String, description: String) {
        let image = imageName(row.imageRef)
        let used = row.diskUsedBytes == nil ? "its \(row.diskGiB) GB disk" : "its disk (\(diskLine(row)) used)"
        return (
            title: "Delete this sandbox (\(image))?",
            description: "This deletes \(used) and everything on it now, not after 30 days. It cannot be undone."
        )
    }

    // MARK: - Requested resources strip (parity with src/web/src/lib/sandboxRows.ts)

    private static let resourceWarnPercent = 90
    private static let gib: Double = 1_073_741_824

    private static func fmtOneDecimal(_ value: Double) -> String {
        formatNumber((value * 10).rounded() / 10, maxDecimals: 1)
    }

    /// A sandbox's requested size on a starting/waking row: "2 cores · 8 GB · 20 GB disk".
    public static func sandboxSizeLine(_ row: AccountSandbox) -> String {
        let cores = Double(row.cpuMillis) / 1000.0
        var parts = ["\(fmtOneDecimal(cores)) \(cores == 1 ? "core" : "cores")"]
        if let memMiB = row.memoryMiB {
            let memGB = Double(memMiB) / 1024.0
            parts.append("\(fmtOneDecimal(memGB)) GB")
        }
        if !row.isEphemeral {
            parts.append("\(row.diskGiB) GB disk")
        }
        return parts.joined(separator: " · ")
    }

    public struct SandboxResourceStrip: Equatable, Sendable {
        public struct Disk: Equatable, Sendable {
            public let detail: String
            public let percent: Int?
            public let warn: Bool
        }

        public let cpu: String
        public let memory: String?
        public let disk: Disk
    }

    /// Requested CPU and memory from the row, plus disk used of its volume size from the sweep's persisted reading.
    public static func sandboxResourceStrip(_ row: AccountSandbox) -> SandboxResourceStrip {
        let cores = Double(row.cpuMillis) / 1000.0
        let memory: String? = row.memoryMiB.map { memMiB in
            "\(fmtOneDecimal(Double(memMiB) / 1024.0)) GB"
        }
        let diskTotalBytes = Double(row.diskGiB) * gib
        let diskUsed = row.diskUsedBytes.flatMap(Double.init)
        let diskPercent: Int? = {
            guard let diskUsed, diskUsed.isFinite, diskTotalBytes > 0 else { return nil }
            return min(100, max(0, Int(((diskUsed / diskTotalBytes) * 100.0).rounded())))
        }()
        let diskDetail: String = {
            if diskPercent != nil, let diskUsed {
                return "\(fmtOneDecimal(diskUsed / gib)) / \(row.diskGiB) GB"
            }
            return "\(row.diskGiB) GB"
        }()
        return SandboxResourceStrip(
            cpu: "\(fmtOneDecimal(cores)) \(cores == 1 ? "core" : "cores")",
            memory: memory,
            disk: .init(
                detail: diskDetail,
                percent: diskPercent,
                warn: diskPercent.map { $0 >= resourceWarnPercent } ?? false
            )
        )
    }

    // MARK: - Chart math (exact parity with sandboxRows.ts & SandboxUsageCharts.tsx)

    public static func chartTop(_ largest: Double) -> Double {
        guard largest > 0 else { return 1 }
        let k = pow(10.0, floor(log10(largest)))
        let steps: [Double] = [1, 1.5, 2, 3, 4, 5, 6, 8, 10]
        return steps.map { $0 * k }.first { $0 >= largest * (1 - 1e-9) } ?? (10 * k)
    }

    public static func chartNumber(_ value: Double) -> String {
        let text: String
        if value >= 10 {
            text = String(Int(value.rounded()))
        } else if value >= 1 {
            text = String(format: "%.1f", value)
        } else {
            text = String(format: "%.2f", value)
        }
        guard text.contains(".") else { return text }
        var s = text
        while s.hasSuffix("0") { s.removeLast() }
        if s.hasSuffix(".") { s.removeLast() }
        return s
    }

    public static func monthLabel(_ month: String) -> String {
        guard let date = utcMonthDate(month) else { return month }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "MMMM yyyy"
        return f.string(from: date)
    }

    public static func dayLabel(_ month: String, day: Int) -> String {
        let parts = month.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 2 else { return "\(day)" }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        guard let date = cal.date(from: DateComponents(year: parts[0], month: parts[1], day: day)) else { return "\(day)" }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "MMM d"
        return f.string(from: date)
    }

    public static func daysInMonth(_ month: String) -> Int {
        guard let date = utcMonthDate(month) else { return 30 }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        return cal.range(of: .day, in: .month, for: date)?.count ?? 30
    }

    /// Shift a UTC calendar month "YYYY-MM" by `delta` months (negative for earlier, positive for later).
    public static func shiftMonth(_ month: String, by delta: Int) -> String {
        let parts = month.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 2 else { return month }
        let total = parts[0] * 12 + (parts[1] - 1) + delta
        let year = total >= 0 ? total / 12 : (total - 11) / 12
        let m = ((total % 12) + 12) % 12 + 1
        return String(format: "%04d-%02d", year, m)
    }

    public static func monthDays(usage: SandboxUsage, month: String) -> [SandboxDayUsage] {
        if let days = usage.months.first(where: { $0.month == month })?.days {
            return days
        }
        return (usage.days ?? []).filter { $0.day.hasPrefix(month) }
    }

    /// The day of the month `iso` falls on in `timeZone`: the zone the usage was asked for in (`APIClient.sandboxUsage`).
    public static func dayOfMonth(_ iso: String, timeZone: TimeZone = .current) -> Int {
        let date = RelativeTime.parse(iso) ?? Date()
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        return cal.component(.day, from: date)
    }

    public static func dayDetailLabel(month: String, day: Int, today: Int?, usage: SandboxDayUsage?) -> String {
        let base = dayLabel(month, day: day) + (today == day ? ", so far" : "")
        let count = usage.map { " · \($0.sandboxes) sandbox\($0.sandboxes == 1 ? "" : "es")" } ?? ""
        return "\(base)\(count): \(coreHoursLine(usage?.coreHours ?? 0))"
    }

    public static func shareFraction(coreHours: Double, largest: Double) -> Double {
        guard coreHours > 0, largest > 0 else { return 0 }
        return max(0.02, min(1, coreHours / largest))
    }

    // MARK: - Helpers

    private static func utcMonthDate(_ month: String) -> Date? {
        let parts = month.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 2 else { return nil }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        return cal.date(from: DateComponents(year: parts[0], month: parts[1], day: 1))
    }

    private static func formatNumber(_ value: Double, maxDecimals: Int) -> String {
        let nf = NumberFormatter()
        nf.locale = Locale(identifier: "en_US")
        nf.numberStyle = .decimal
        nf.minimumFractionDigits = 0
        nf.maximumFractionDigits = maxDecimals
        // Normalize -0.0 to 0
        let clean = value == 0 ? 0 : value
        return nf.string(from: NSNumber(value: clean)) ?? "\(clean)"
    }

    private static let stateWords: [String: String] = [
        "RESOLVING": "Starting",
        "PROVISIONING": "Starting",
        "UNPACKING": "Starting",
        "STARTING": "Starting",
        "SEEDING": "Copying checkout",
        "RUNNING": "Running",
        "STOPPING": "Stopping",
        "STOPPED": "Stopped",
        "CANCELLED": "Cancelled",
        "WAKING": "Waking",
        "FAILED": "Failed",
        "PURGED": "Deleted",
        "QUEUED": "Queued",
    ]

    private static let stopWords: [String: String] = [
        "AGENT": "stopped by an agent",
        "OWNER": "stopped by you",
        "ADMIN": "stopped by an administrator",
        "SESSION_ENDED": "its session ended",
        "TTL": "its time ran out",
        "IDLE": "idle for 15 minutes",
        "ACCOUNT_DISABLED": "the account is disabled",
        "SWITCHED_OFF": "sandboxes were switched off",
        "LOST": "its Pod was lost",
        "OUT_OF_MEMORY": "it ran out of memory",
        "NETWORK_UNCONFINED": "its network was not confined",
        "NO_CAPACITY": "no room to wake it right now",
        "TURNED_OFF_IN_SETTINGS": "turned off in Settings",
    ]

    private static let purgeWords: [String: String] = [
        "EXPIRED": "30 days after its last stop",
        "AGENT": "by an agent",
        "OWNER": "by you",
        "ACCOUNT_DELETED": "the account was deleted",
        "RECYCLED": "recycled to make room for a new sandbox",
    ]
}
