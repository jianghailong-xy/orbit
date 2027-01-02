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
    /// While QUEUED and waiting for no room: which of its account's or member's allowances holds it.
    public let hold: String?
    /// With `hold` or `stopReason` PLAN_NOT_STARTED, when the team had a plan before and it had ended.
    public let planEnded: Bool?
    /// On a read of one with `hold`: why it waits.
    public let message: String?
    /// Exposed preview routes on this sandbox, present when previews are enabled on the server.
    public let previews: [SandboxPreview]?
    /// Present when its session was deliberately ended.
    public let sessionEnded: Bool?

    public init(id: String, kind: String? = nil, profile: String? = nil, state: String, purpose: String? = nil,
                imageRef: String, imageDigest: String? = nil,
                cpuMillis: Int = 1000, memoryMiB: Int? = nil, diskGiB: Int = 10,
                runsForSessionId: String? = nil, runsForSessionTitle: String? = nil,
                createdAt: String, stopsAt: String? = nil, stopReason: String? = nil,
                purgeAt: String? = nil, purgedAt: String? = nil, purgeReason: String? = nil,
                diskUsedBytes: String? = nil, failure: String? = nil, seedFailure: String? = nil,
                queuePosition: Int? = nil, queuedAt: String? = nil, queueEndsAt: String? = nil,
                runStartedAt: String? = nil, stoppedAt: String? = nil, requestedAt: String? = nil,
                coreHours: Double? = nil, hold: String? = nil, planEnded: Bool? = nil,
                message: String? = nil, previews: [SandboxPreview]? = nil, sessionEnded: Bool? = nil) {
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
        self.hold = hold
        self.planEnded = planEnded
        self.message = message
        self.previews = previews
        self.sessionEnded = sessionEnded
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
    /// The type a read with `kind` was narrowed to; nil without one, and from an older apiserver, which ignores it.
    public let kind: String?

    public init(items: [AccountSandbox], nextCursor: String? = nil, total: Int, kind: String? = nil) {
        self.kind = kind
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

/// A sandbox's HTTPS preview route (`SandboxPreviewView` in @orbit/shared).
public struct SandboxPreview: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let sandboxId: String
    public let url: String
    public let port: Int
    public let visibility: String
    public let state: String
    public let publicUntil: String?
    public let pendingPublicApproval: Bool
    public let command: String?
    public let cwd: String?
    public let failure: String?
    public let runnerSleeping: Bool?
    public let filesStep: String?
    public let filesReason: String?

    public init(id: String, sandboxId: String, url: String, port: Int, visibility: String = "owner",
                state: String = "LIVE", publicUntil: String? = nil, pendingPublicApproval: Bool = false,
                command: String? = nil, cwd: String? = nil, failure: String? = nil,
                runnerSleeping: Bool? = nil, filesStep: String? = nil, filesReason: String? = nil) {
        self.id = id
        self.sandboxId = sandboxId
        self.url = url
        self.port = port
        self.visibility = visibility
        self.state = state
        self.publicUntil = publicUntil
        self.pendingPublicApproval = pendingPublicApproval
        self.command = command
        self.cwd = cwd
        self.failure = failure
        self.runnerSleeping = runnerSleeping
        self.filesStep = filesStep
        self.filesReason = filesReason
    }
}

public struct PreviewGrantResponse: Decodable, Equatable, Sendable {
    public let authorizationUrl: String
    public init(authorizationUrl: String) { self.authorizationUrl = authorizationUrl }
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

public struct ServiceShare: Decodable, Identifiable, Equatable, Sendable {
    public let serviceId: String
    public let coreHours: Double
    public var id: String { serviceId }

    public init(serviceId: String, coreHours: Double) {
        self.serviceId = serviceId
        self.coreHours = coreHours
    }
}

public struct SandboxMonthUsage: Decodable, Identifiable, Equatable, Sendable {
    public let month: String
    public let coreHours: Double
    public let sandboxes: [SandboxShare]
    public let services: [ServiceShare]?
    public let days: [SandboxDayUsage]?
    public var id: String { month }

    public init(month: String, coreHours: Double, sandboxes: [SandboxShare] = [], services: [ServiceShare]? = nil, days: [SandboxDayUsage]? = nil) {
        self.month = month
        self.coreHours = coreHours
        self.sandboxes = sandboxes
        self.services = services
        self.days = days
    }

    private enum CodingKeys: String, CodingKey { case month, coreHours, sandboxes, services, days }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        month = try c.decode(String.self, forKey: .month)
        coreHours = try c.decode(Double.self, forKey: .coreHours)
        sandboxes = try c.decodeIfPresent([SandboxShare].self, forKey: .sandboxes) ?? []
        services = try c.decodeIfPresent([ServiceShare].self, forKey: .services)
        days = try c.decodeIfPresent([SandboxDayUsage].self, forKey: .days)
    }
}

public struct SandboxDayUsage: Decodable, Identifiable, Equatable, Sendable {
    public let day: String
    public let coreHours: Double
    public let sandboxes: Int
    public let services: Int?
    public var id: String { day }

    public init(day: String, coreHours: Double, sandboxes: Int = 0, services: Int? = nil) {
        self.day = day
        self.coreHours = coreHours
        self.sandboxes = sandboxes
        self.services = services
    }

    private enum CodingKeys: String, CodingKey { case day, coreHours, sandboxes, services }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        day = try c.decode(String.self, forKey: .day)
        coreHours = try c.decode(Double.self, forKey: .coreHours)
        sandboxes = try c.decodeIfPresent(Int.self, forKey: .sandboxes) ?? 0
        services = try c.decodeIfPresent(Int.self, forKey: .services)
    }
}

public struct SandboxUsage: Decodable, Equatable, Sendable {
    public let asOf: String
    public let months: [SandboxMonthUsage]
    public let sandboxes: [SandboxShare]
    public let services: [ServiceShare]?
    public let days: [SandboxDayUsage]?
    /// The types of sandbox this server has turned on (`LINUX`, `WINDOWS`, `ANDROID`, `MACOS`); nil from an older apiserver.
    public let kinds: [String]?
    /// Each type's own months and days (docs/sandbox-design.md S39); nil from an older apiserver, whose account page
    /// cannot be narrowed to a type either.
    public let byKind: [String: [SandboxKindMonth]]?

    public init(asOf: String, months: [SandboxMonthUsage], sandboxes: [SandboxShare] = [], services: [ServiceShare]? = nil, days: [SandboxDayUsage]? = nil,
                kinds: [String]? = nil, byKind: [String: [SandboxKindMonth]]? = nil) {
        self.asOf = asOf
        self.months = months
        self.sandboxes = sandboxes
        self.services = services
        self.days = days
        self.kinds = kinds
        self.byKind = byKind
    }

    private enum CodingKeys: String, CodingKey { case asOf, months, sandboxes, services, days, kinds, byKind }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        asOf = try c.decode(String.self, forKey: .asOf)
        months = try c.decode([SandboxMonthUsage].self, forKey: .months)
        sandboxes = try c.decodeIfPresent([SandboxShare].self, forKey: .sandboxes) ?? []
        services = try c.decodeIfPresent([ServiceShare].self, forKey: .services)
        days = try c.decodeIfPresent([SandboxDayUsage].self, forKey: .days)
        kinds = try c.decodeIfPresent([String].self, forKey: .kinds)
        byKind = try c.decodeIfPresent([String: [SandboxKindMonth]].self, forKey: .byKind)
    }

    /// The types this build can name, in the order the server gave them.
    public var types: [SandboxOS] { (kinds ?? []).compactMap(SandboxOS.init(rawValue:)) }

    /// The same usage, of one type alone; nil when the server does not tell it apart. It carries no sandbox's share.
    public func narrowed(to os: SandboxOS) -> SandboxUsage? {
        guard let months = byKind?[os.rawValue] else { return nil }
        return SandboxUsage(asOf: asOf, months: months.map { SandboxMonthUsage(month: $0.month, coreHours: $0.coreHours, days: $0.days) },
                            kinds: kinds)
    }
}

/// One type of sandbox's core-hours in a month, and that month's days with any.
public struct SandboxKindMonth: Decodable, Equatable, Sendable {
    public let month: String
    public let coreHours: Double
    public let days: [SandboxDayUsage]

    public init(month: String, coreHours: Double, days: [SandboxDayUsage] = []) {
        self.month = month
        self.coreHours = coreHours
        self.days = days
    }
}

/// A type of sandbox, and what it is for in a few words (web `SANDBOX_OS`, docs/mocks/sandbox-os-label).
public enum SandboxOS: String, CaseIterable, Sendable {
    case linux = "LINUX", windows = "WINDOWS", android = "ANDROID", macos = "MACOS"

    /// A payload from before kinds is Linux; nil for a kind this build does not know.
    public init?(kind: String?) {
        self.init(rawValue: kind ?? "LINUX")
    }

    /// Its name's catalog key ("Linux", "Windows", "Android", "macOS" — the system's own name in every language).
    public var titleKey: String {
        switch self {
        case .linux: return OrbitL10n.Settings.sandboxesOsLinuxName
        case .windows: return OrbitL10n.Settings.sandboxesOsWindowsName
        case .android: return OrbitL10n.Settings.sandboxesOsAndroidName
        case .macos: return OrbitL10n.Settings.sandboxesOsMacosName
        }
    }

    /// What it is for's catalog key ("Any container image").
    public var useKey: String {
        switch self {
        case .linux: return OrbitL10n.Settings.sandboxesOsLinuxUse
        case .windows: return OrbitL10n.Settings.sandboxesOsWindowsUse
        case .android: return OrbitL10n.Settings.sandboxesOsAndroidUse
        case .macos: return OrbitL10n.Settings.sandboxesOsMacosUse
        }
    }

    public func title(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(titleKey) }
    public func use(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(useKey) }

    /// Whether a row is of this type. A payload from before kinds is Linux.
    public func matches(_ row: AccountSandbox) -> Bool { SandboxOS(kind: row.kind) == self }

    /// "All macOS sandboxes", "No Android sandbox is running or starting.", "No Android sandbox yet.": the lists' words
    /// while the page is narrowed to this type (web `SandboxesPage.tsx`).
    public func allLabel(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.sandboxesTypeAll, ["type": .text(title(l10n))])
    }
    public func emptyRunning(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.sandboxesTypeEmptyRunning, ["type": .text(title(l10n))])
    }
    public func emptyHistory(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.sandboxesTypeEmptyHistory, ["type": .text(title(l10n))])
    }

    /// "Linux · orbit-sandbox", "Windows · win11-dev", "Android · api36-phone", "macOS · macos26-dev" (web `machineLabel`).
    static func label(kind: String?, detail: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        [SandboxOS(kind: kind)?.title(l10n), detail].compactMap { $0 }.joined(separator: " · ")
    }
}

/// Pure formatting, ordering, copy and chart calculations for Settings → Sandboxes.
public enum AccountSandboxes {
    private static let en = OrbitL10n(.en)

    // MARK: - Copy (backed by shared `OrbitL10n.Settings` catalog keys)

    public static var sandboxTypesHeader: String { en.t(OrbitL10n.Settings.sandboxesTypesHeader) }
    public static var pageDescription: String { en.t(OrbitL10n.Settings.sandboxesPageDescription) }
    public static func pageDescription(l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.sandboxesPageDescription) }
    public static var enableTitle: String { en.t(OrbitL10n.Settings.sandboxesEnableTitle) }
    public static var enableDescription: String { en.t(OrbitL10n.Settings.sandboxesDescription) }
    public static var thisMonthFallback: String { en.t(OrbitL10n.Settings.sandboxesThisMonth) }
    public static var coreHoursUnit: String { en.t(OrbitL10n.Settings.sandboxesCoreHoursUnit) }
    public static var byDayTitle: String { en.t(OrbitL10n.Settings.sandboxesByDay) }
    public static var heroNote: String { en.t(OrbitL10n.Settings.sandboxesHeroNote) }
    public static var runningAndPendingHeader: String { en.t(OrbitL10n.Settings.sandboxesRunningAndPending) }
    public static var emptyRunning: String { en.t(OrbitL10n.Settings.sandboxesEmptyRunning) }
    public static var loading: String { en.t(OrbitL10n.Settings.sandboxesLoading) }
    public static var previousMonth: String { en.t(OrbitL10n.Settings.sandboxesPrevMonth) }
    public static var nextMonth: String { en.t(OrbitL10n.Settings.sandboxesNextMonth) }
    public static var historyHeader: String { en.t(OrbitL10n.Settings.sandboxesHistory) }
    public static var allSandboxesLabel: String { en.t(OrbitL10n.Settings.sandboxesAllSandboxes) }
    public static var emptyHistory: String { en.t(OrbitL10n.Settings.sandboxesEmptyHistory) }
    public static var stopButton: String { en.t(OrbitL10n.Settings.sandboxesStop) }
    public static var stopTitle: String { en.t(OrbitL10n.Settings.sandboxesStopTitle) }
    public static var stopDescription: String { en.t(OrbitL10n.Settings.sandboxesStopLinuxDesc) }
    public static var androidStopCopy: String { en.t(OrbitL10n.Settings.sandboxesAndroidStopCopy) }
    public static var windowsStopCopy: String { en.t(OrbitL10n.Settings.sandboxesWindowsStopCopy) }
    public static var macosStopCopy: String { en.t(OrbitL10n.Settings.sandboxesMacosStopCopy) }
    public static var stopConfirm: String { en.t(OrbitL10n.Settings.sandboxesStop) }
    public static var turnOffConfirm: String { en.t(OrbitL10n.Settings.sandboxesTurnOffConfirm) }
    public static var showMoreButton: String { en.t(OrbitL10n.Settings.sandboxesShowMore) }
    public static var historyButton: String { en.t(OrbitL10n.Settings.sandboxesHistoryButton) }
    public static var hideHistoryButton: String { en.t(OrbitL10n.Settings.sandboxesHideHistoryButton) }
    public static var historyLoadFailed: String { en.t(OrbitL10n.Settings.sandboxesHistoryLoadFailed) }
    public static var stopWaiting: String { en.t(OrbitL10n.Settings.sandboxesStopWaiting) }
    public static var deleteMenu: String { en.t(OrbitL10n.Settings.sandboxesDeleteMenu) }
    public static var deleteConfirm: String { en.t(OrbitL10n.Settings.sandboxesDeleteConfirm) }
    public static var forYourOwnTerminal: String { en.t(OrbitL10n.Settings.sandboxesForOwnTerminal) }
    public static var untitledConversation: String { en.t(OrbitL10n.Settings.sandboxesUntitledConversation) }
    public static var couldNotLoad: String { en.t(OrbitL10n.Settings.sandboxesCouldNotLoad) }

    public static func showingCount(_ shown: Int, of total: Int) -> String {
        showingCount(shown, of: total, l10n: en)
    }

    public static func showingCount(_ shown: Int, of total: Int, l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Settings.sandboxesShowingOf, ["shown": .number(shown), "total": .number(total)])
    }

    public static func stopDescription(for row: AccountSandbox) -> String {
        stopDescription(for: row, l10n: en)
    }

    public static func stopDescription(for row: AccountSandbox, l10n: OrbitL10n) -> String {
        if row.isWindows {
            return l10n.t(OrbitL10n.Settings.sandboxesStopEphemeralDesc,
                          ["copy": .text(l10n.t(OrbitL10n.Settings.sandboxesWindowsStopCopy))])
        }
        if row.isMacos {
            return l10n.t(OrbitL10n.Settings.sandboxesStopEphemeralDesc,
                          ["copy": .text(l10n.t(OrbitL10n.Settings.sandboxesMacosStopCopy))])
        }
        if row.isAndroid {
            return l10n.t(OrbitL10n.Settings.sandboxesStopEphemeralDesc,
                          ["copy": .text(l10n.t(OrbitL10n.Settings.sandboxesAndroidStopCopy))])
        }
        return l10n.t(OrbitL10n.Settings.sandboxesStopLinuxDesc)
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

    /// Running and on their way first, then every ended one, however it ended; newest first within each.
    public static func groupRank(_ state: String) -> Int {
        ["STOPPED", "CANCELLED", "FAILED", "PURGED"].contains(state) ? 1 : 0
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
    public static func homeRowValue(enabled: Bool, rows: [AccountSandbox]?, l10n: OrbitL10n = OrbitL10n(.en)) -> (text: String, active: Bool)? {
        if !enabled { return (l10n.t(OrbitL10n.Settings.sandboxesHomeOff), false) }
        guard let rows else { return nil }
        let running = rows.filter { meteredStates.contains($0.state) || (groupRank($0.state) == 0 && $0.state != "QUEUED" && $0.state != "STOPPING") }.count
        let queued = rows.filter { $0.state == "QUEUED" }.count
        if running > 0 && queued > 0 {
            return (l10n.t(OrbitL10n.Settings.sandboxesHomeRunningQueued, ["running": .number(running), "queued": .number(queued)]), true)
        }
        if running > 0 { return (l10n.t(OrbitL10n.Settings.sandboxesHomeRunning, ["count": .number(running)]), true) }
        if queued > 0 { return (l10n.t(OrbitL10n.Settings.sandboxesHomeQueued, ["count": .number(queued)]), true) }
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
        machineLabel(row, l10n: en)
    }

    public static func machineLabel(_ row: AccountSandbox, l10n: OrbitL10n) -> String {
        SandboxOS.label(kind: row.kind, detail: machineDetail(row), l10n: l10n)
    }

    public static func billName(_ row: AccountSandbox, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let purpose = purposeLine(row) { return purpose }
        let day: String
        if let date = RelativeTime.parse(row.createdAt) {
            day = formatShortDay(date, timeZone: timeZone, l10n: l10n)
        } else {
            day = ""
        }
        return l10n.t(OrbitL10n.Settings.sandboxesBillMade, [
            "name": .text(machineLabel(row, l10n: l10n)),
            "date": .text(day),
        ])
    }

    public static func diskLine(_ row: AccountSandbox, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let total = "\(row.diskGiB) GB"
        guard let raw = row.diskUsedBytes, let bytes = Double(raw) else {
            return l10n.t(OrbitL10n.Settings.sandboxesDiskSize, ["gb": .number(row.diskGiB)])
        }
        let gib = bytes / 1_073_741_824
        let size = gib >= 1
            ? String(format: "%g GB", (gib * 10).rounded() / 10)
            : "\(max(1, Int((bytes / 1_048_576).rounded()))) MB"
        return l10n.t(OrbitL10n.Settings.sandboxesDiskOf, ["used": .text(size), "total": .text(total)])
    }

    public static func accountDiskLine(_ row: AccountSandbox, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if row.isEphemeral { return nil }
        return row.deleted ? l10n.t(OrbitL10n.Settings.sandboxesDiskSize, ["gb": .number(row.diskGiB)]) : diskLine(row, l10n: l10n)
    }

    public static func stateLine(_ row: AccountSandbox, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if row.isAndroid && row.state == "PURGED" {
            if let reason = row.stopReason {
                return l10n.t(OrbitL10n.Settings.sandboxesStateStoppedDeviceDiscarded, ["reason": .text(stopWord(reason, planEnded: row.planEnded == true, l10n: l10n))])
            }
            return l10n.t(OrbitL10n.Settings.sandboxesStateDeviceDiscarded)
        }
        if (row.isWindows || row.isMacos) && row.state == "PURGED" {
            if let reason = row.stopReason {
                return l10n.t(OrbitL10n.Settings.sandboxesStateStoppedFilesDeleted, ["reason": .text(stopWord(reason, planEnded: row.planEnded == true, l10n: l10n))])
            }
            return l10n.t(OrbitL10n.Settings.sandboxesStateFilesDeleted)
        }
        // A reset of an Android, Windows or macOS machine is a stop with no reason, back to RUNNING with its time kept
        // (docs/windows-sandbox-design.md §D2).
        if row.isEphemeral && row.state == "STOPPING" && row.stopReason == nil {
            return l10n.t(OrbitL10n.Settings.sandboxesStateResetting)
        }
        let word = stateWord(row.state, l10n: l10n)
        if (row.state == "STOPPED" || row.state == "CANCELLED"), let reason = row.stopReason {
            return "\(word): \(stopWord(reason, planEnded: row.planEnded == true, l10n: l10n))"
        }
        return word
    }

    private static func clock(_ iso: String, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let date = RelativeTime.parse(iso) else { return nil }
        return l10n.formatDate(date, template: "Hm", timeZone: timeZone)
    }

    public static func timeLine(_ row: AccountSandbox, now: Date, timeZone: TimeZone = .current, withStart: Bool = true, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if row.state == "QUEUED" {
            let since = row.queuedAt.flatMap { clock($0, timeZone: timeZone, l10n: l10n) }.map {
                l10n.t(OrbitL10n.Settings.sandboxesSinceClock, ["time": .text($0)])
            }
            return [
                l10n.t(OrbitL10n.Settings.sandboxesWaitingForRoom),
                row.queuePosition.map { l10n.t(OrbitL10n.Settings.sandboxesPosition, ["pos": .number($0)]) },
                since,
            ].compactMap { $0 }.joined(separator: " · ")
        }
        if row.state == "RUNNING", let at = row.stopsAt.flatMap(RelativeTime.parse) {
            let started = withStart ? row.runStartedAt.flatMap { clock($0, timeZone: timeZone, l10n: l10n) }.map {
                l10n.t(OrbitL10n.Settings.sandboxesStartedClock, ["time": .text($0)])
            } : nil
            let minutes = max(0, Int(ceil(at.timeIntervalSince(now) / 60)))
            let h = minutes / 60
            let m = minutes % 60
            let left: String
            if minutes < 1 {
                left = started == nil ? l10n.t(OrbitL10n.Settings.sandboxesStopsNow) : l10n.t(OrbitL10n.Settings.sandboxesStopsNowLower)
            } else if h > 0 {
                left = l10n.t(OrbitL10n.Settings.sandboxesTimeLeftHours, ["hours": .number(h), "minutes": .number(m)])
            } else {
                left = l10n.t(OrbitL10n.Settings.sandboxesTimeLeftMinutes, ["minutes": .number(m)])
            }
            return [started, left].compactMap { $0 }.joined(separator: " · ")
        }
        if !row.isEphemeral, row.state == "STOPPED", let at = row.purgeAt.flatMap(RelativeTime.parse) {
            return l10n.t(OrbitL10n.Settings.sandboxesDiskKeptUntil, ["date": .text(formatDay(at, timeZone: timeZone, l10n: l10n))])
        }
        return nil
    }

    /// "12:40" on the reader's today, "Dec 16, 21:05" on another day of this year, "Oct 15, 2025, 10:02" before it.
    private static func when(_ date: Date, now: Date, timeZone: TimeZone, l10n: OrbitL10n) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let time = l10n.formatDate(date, template: "Hm", timeZone: timeZone)
        if calendar.isDate(date, inSameDayAs: now) {
            return time
        }
        let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
        let dayText = sameYear ? formatShortDay(date, timeZone: timeZone, l10n: l10n) : formatDay(date, timeZone: timeZone, l10n: l10n)
        return "\(dayText), \(time)"
    }

    private static let historyStartingStates: Set<String> = ["RESOLVING", "PROVISIONING", "UNPACKING", "STARTING", "WAKING"]

    /// When a sandbox ran, as the first cell of its History row's strip (web `runWhen`,
    /// docs/mocks/sandbox-run-start-native/history-rows.png): Started 12:40 when its latest run started (Started Dec 16,
    /// 22:40 on another day), whether it runs, has stopped or is deleted; Since 14:03 while it starts, Made 11:30 for one
    /// that never ran. Nil while it waits for room or stops, and from an apiserver that sends no times.
    public static func runWhen(_ row: AccountSandbox, now: Date, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> (label: String, value: String)? {
        if row.state == "RUNNING" || row.state == "SEEDING" {
            return row.runStartedAt.flatMap(RelativeTime.parse).map {
                (l10n.t(OrbitL10n.Settings.sandboxesWhenStarted), when($0, now: now, timeZone: timeZone, l10n: l10n))
            }
        }
        if historyStartingStates.contains(row.state) {
            return row.requestedAt.flatMap(RelativeTime.parse).map {
                (l10n.t(OrbitL10n.Settings.sandboxesWhenSince), when($0, now: now, timeZone: timeZone, l10n: l10n))
            }
        }
        guard ["STOPPED", "CANCELLED", "FAILED", "PURGED"].contains(row.state) else { return nil }
        guard let start = row.runStartedAt.flatMap(RelativeTime.parse) else {
            guard row.requestedAt != nil, let made = RelativeTime.parse(row.createdAt) else { return nil }
            return (l10n.t(OrbitL10n.Settings.sandboxesWhenMade), when(made, now: now, timeZone: timeZone, l10n: l10n))
        }
        return (l10n.t(OrbitL10n.Settings.sandboxesWhenStarted), when(start, now: now, timeZone: timeZone, l10n: l10n))
    }

    /// What a sandbox holds, on its History row's strip (web `historyResources`): the cores and memory it asked for, and
    /// its disk ("5.8 / 40 GB" with a meter once measured, its size alone before that or once deleted); no disk for
    /// Android and Windows.
    public static func historyResources(_ row: AccountSandbox, l10n: OrbitL10n = OrbitL10n(.en)) -> (cpu: String, memory: String?, disk: SandboxResourceStrip.Disk?) {
        let strip = sandboxResourceStrip(row, l10n: l10n)
        if row.isEphemeral { return (strip.cpu, strip.memory, nil) }
        if row.deleted { return (strip.cpu, strip.memory, .init(detail: "\(row.diskGiB) GB", percent: nil, warn: false)) }
        return (strip.cpu, strip.memory, strip.disk)
    }

    public static func queuedLine(_ row: AccountSandbox, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if row.hold != nil, let message = row.message, !message.isEmpty {
            return message
        }
        if let time = row.queuedAt.flatMap({ clock($0, timeZone: timeZone) }) {
            return l10n.t(OrbitL10n.Settings.sandboxesQueuedWaitingSince, ["time": .text(time)])
        }
        return l10n.t(OrbitL10n.Settings.sandboxesQueuedWaiting)
    }

    public static func queuedPlaceLine(_ row: AccountSandbox, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let hold = row.hold {
            return l10n.t(OrbitL10n.Settings.sandboxesHeld, ["reason": .text(holdReasonText(hold, planEnded: row.planEnded == true, l10n: l10n))])
        }
        return row.queuePosition.map { l10n.t(OrbitL10n.Settings.sandboxesQueuedPosition, ["pos": .number($0)]) }
            ?? l10n.t(OrbitL10n.Settings.sandboxesStateQueued)
    }

    public static func holdReasonText(_ reason: String, planEnded: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if planEnded { return l10n.t(OrbitL10n.Settings.sandboxesStopReasonPlanEnded) }
        return holdReasonKeys[reason].map { l10n.t($0) } ?? reason
    }

    public static func deletedLine(_ row: AccountSandbox, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard row.deleted else { return nil }
        let date = row.purgedAt.flatMap(RelativeTime.parse).map { formatDay($0, timeZone: timeZone, l10n: l10n) }
        if row.isEphemeral {
            let label = stateLine(row, l10n: l10n)
            return date.map { l10n.t(OrbitL10n.Settings.sandboxesDeletedOn, ["label": .text(label), "date": .text($0)]) } ?? label
        }
        let reason = row.purgeReason.map { purgeWord($0, l10n: l10n) }
        if let date, let reason {
            return l10n.t(OrbitL10n.Settings.sandboxesDeletedOnReason, ["date": .text(date), "reason": .text(reason)])
        }
        if let date {
            return l10n.t(OrbitL10n.Settings.sandboxesDeletedOn, ["label": .text(l10n.t(OrbitL10n.Settings.sandboxesStateDeleted)), "date": .text(date)])
        }
        if let reason {
            return l10n.t(OrbitL10n.Settings.sandboxesDeletedReason, ["reason": .text(reason)])
        }
        return l10n.t(OrbitL10n.Settings.sandboxesStateDeleted)
    }

    public static func failureLine(_ row: AccountSandbox, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let clean = SessionSandbox.failureReason(row.failure ?? row.seedFailure, kind: row.kind) else {
            return l10n.t(OrbitL10n.Settings.sandboxesStateFailed)
        }
        return l10n.t(OrbitL10n.Settings.sandboxesFailedReason, ["reason": .text(clean)])
    }

    public static func historyTime(_ iso: String, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let date = RelativeTime.parse(iso) else { return iso }
        return "\(l10n.formatDate(date, template: "yMMMd", timeZone: timeZone)), \(l10n.formatDate(date, template: "jm", timeZone: timeZone))"
    }

    private static func waitLine(_ ms: Int, l10n: OrbitL10n) -> String {
        let total = max(0, Int((Double(ms) / 1000.0).rounded()))
        let minutes = total / 60
        let seconds = total % 60
        if minutes == 0 { return l10n.t(OrbitL10n.Settings.sandboxesWaitSec, ["seconds": .number(seconds)]) }
        if minutes >= 60 {
            let rest = minutes % 60
            let hours = minutes / 60
            return rest == 0
                ? l10n.t(OrbitL10n.Settings.sandboxesWaitHours, ["hours": .number(hours)])
                : l10n.t(OrbitL10n.Settings.sandboxesWaitHoursMin, ["hours": .number(hours), "minutes": .number(rest)])
        }
        return seconds == 0
            ? l10n.t(OrbitL10n.Settings.sandboxesWaitMin, ["minutes": .number(minutes)])
            : l10n.t(OrbitL10n.Settings.sandboxesWaitMinSec, ["minutes": .number(minutes), "seconds": .number(seconds)])
    }

    public static func historyLine(_ event: SandboxEvent) -> String {
        historyLine(event, l10n: en)
    }

    public static func historyLine(_ event: SandboxEvent, l10n: OrbitL10n) -> String {
        switch event.kind {
        case "CREATED": return l10n.t(OrbitL10n.Settings.sandboxesHistoryCreated)
        case "WOKEN": return l10n.t(OrbitL10n.Settings.sandboxesHistoryWoken)
        case "STOPPED":
            return event.stopReason.map { "\(l10n.t(OrbitL10n.Settings.sandboxesStateStopped)): \(stopWord($0, l10n: l10n))" }
                ?? l10n.t(OrbitL10n.Settings.sandboxesStateStopped)
        case "FAILED":
            return event.detail.flatMap { $0.isEmpty ? nil : l10n.t(OrbitL10n.Settings.sandboxesFailedReason, ["reason": .text($0)]) }
                ?? l10n.t(OrbitL10n.Settings.sandboxesStateFailed)
        case "PURGED":
            return event.purgeReason.map { l10n.t(OrbitL10n.Settings.sandboxesDeletedReason, ["reason": .text(purgeWord($0, l10n: l10n))]) }
                ?? l10n.t(OrbitL10n.Settings.sandboxesStateDeleted)
        case "QUEUED": return l10n.t(OrbitL10n.Settings.sandboxesHistoryQueuedForRoom)
        case "QUEUE_ENDED":
            let wait = event.waitedMs.map { waitLine($0, l10n: l10n) }
            switch event.queueOutcome {
            case "STARTED":
                return wait.map { l10n.t(OrbitL10n.Settings.sandboxesHistoryQueueStartedAfter, ["wait": .text($0)]) }
                    ?? l10n.t(OrbitL10n.Settings.sandboxesHistoryQueueStarted)
            case "TIMED_OUT":
                return wait.map { l10n.t(OrbitL10n.Settings.sandboxesHistoryQueueTimedOutAfter, ["wait": .text($0)]) }
                    ?? l10n.t(OrbitL10n.Settings.sandboxesHistoryQueueTimedOut)
            case "CANCELLED": return l10n.t(OrbitL10n.Settings.sandboxesHistoryQueueCancelled)
            case "CANNOT_FIT": return l10n.t(OrbitL10n.Settings.sandboxesHistoryQueueCannotFit)
            default: return l10n.t(OrbitL10n.Settings.sandboxesHistoryQueueLeft)
            }
        default:
            return event.kind
        }
    }

    /// "1.67 core-hours", "1 core-hour", "0 core-hours": at most two decimals.
    public static func coreHoursLine(_ coreHours: Double) -> String {
        coreHoursLine(coreHours, l10n: en)
    }

    public static func coreHoursLine(_ coreHours: Double, l10n: OrbitL10n) -> String {
        let rounded = (coreHours * 100).rounded() / 100
        let num = formatNumber(rounded, maxDecimals: 2, l10n: l10n)
        return l10n.t(rounded == 1 ? OrbitL10n.Settings.sandboxesCoreHoursSingle : OrbitL10n.Settings.sandboxesCoreHoursPlural,
                      ["num": .text(num)])
    }

    public static func coreHoursNumber(_ coreHours: Double) -> String {
        coreHoursNumber(coreHours, l10n: en)
    }

    public static func coreHoursNumber(_ coreHours: Double, l10n: OrbitL10n) -> String {
        let rounded = (coreHours * 100).rounded() / 100
        return formatNumber(rounded, maxDecimals: 2, l10n: l10n)
    }

    public static func runningNowLine(count: Int, cores: Double, queued: Int = 0, held: Int = 0, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let n = formatNumber(cores, maxDecimals: 1, l10n: l10n)
        let running: String
        if count == 0 {
            running = l10n.t(OrbitL10n.Settings.sandboxesNothingRunning)
        } else {
            running = l10n.t(
                cores == 1 ? OrbitL10n.Settings.sandboxesRunningNowSingleCore : OrbitL10n.Settings.sandboxesRunningNowMultiCore,
                ["count": .number(count), "cores": .text(n)]
            )
        }
        let waiting = queued > 0
            ? l10n.t(OrbitL10n.Settings.sandboxesRunningNowQueued, ["running": .text(running), "queued": .number(queued)])
            : running
        return held > 0
            ? l10n.t(OrbitL10n.Settings.sandboxesRunningNowHeld, ["running": .text(waiting), "held": .number(held)])
            : waiting
    }

    // MARK: - Previews (parity with src/web/src/lib/sandboxRows.ts)

    public static func formatPublicUntil(_ iso: String, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let date = RelativeTime.parse(iso) else { return iso }
        return "\(formatShortDay(date, timeZone: timeZone, l10n: l10n)), \(l10n.formatDate(date, template: "jm", timeZone: timeZone))"
    }

    public static func previewProgressLine(sandbox: AccountSandbox, preview: SandboxPreview, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if preview.state == "STOPPED" || preview.state == "REVOKED" { return nil }
        if let step = preview.filesStep, let key = previewFilesStepKeys[step] {
            return l10n.t(key)
        }
        if preview.state == "STARTING" {
            return l10n.t(sandbox.state == "QUEUED" ? OrbitL10n.Settings.sandboxesPreviewStartQueued : OrbitL10n.Settings.sandboxesPreviewStateStarting)
        }
        return nil
    }

    public static func previewFailureLines(_ preview: SandboxPreview, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        let files = preview.filesReason.flatMap { previewFilesReasonKeys[$0] }.map { l10n.t($0) }
        return [files, preview.failure].compactMap { line in
            guard let line, !line.isEmpty else { return nil }
            return line
        }
    }

    public static func previewStatusLine(sandbox: AccountSandbox, preview: SandboxPreview, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let failures = previewFailureLines(preview, l10n: l10n)
        if let progress = previewProgressLine(sandbox: sandbox, preview: preview, l10n: l10n) {
            return failures.isEmpty ? progress : "\(progress) · \(failures.joined(separator: " · "))"
        }
        if preview.state == "LIVE" {
            let live = l10n.t(OrbitL10n.Settings.sandboxesPreviewStateLive)
            return failures.isEmpty ? live : "\(live) · \(failures.joined(separator: " · "))"
        }
        if preview.state == "STARTING" {
            return l10n.t(OrbitL10n.Settings.sandboxesPreviewStateStarting)
        }
        if preview.state == "FAILED" {
            return failures.isEmpty ? l10n.t(OrbitL10n.Settings.sandboxesStateFailed) : failures.joined(separator: " · ")
        }
        return l10n.t(OrbitL10n.Settings.sandboxesPreviewStateStopped)
    }

    public static func previewShowsTryAgain(_ preview: SandboxPreview) -> Bool {
        if preview.state == "REVOKED" || preview.state == "STOPPED" { return false }
        if let reason = preview.filesReason, !reason.isEmpty { return true }
        if let failure = preview.failure, !failure.isEmpty { return true }
        return false
    }

    public static func previewsNeedFastRefresh(_ rows: [AccountSandbox]) -> Bool {
        let unsettled: Set<String> = ["STOPPED", "CANCELLED", "FAILED", "PURGED"]
        return rows.contains { row in
            ((row.state != "RUNNING" || row.sessionEnded == true) && !unsettled.contains(row.state))
                || (row.previews?.contains {
                    $0.state == "STARTING" || $0.filesStep == "CONNECTING_FILES" || $0.filesStep == "RECONNECTING_FILES"
                } ?? false)
        }
    }

    public static func turnOffQuestion(running: Int, android: Int = 0, windows: Int = 0, macos: Int = 0, l10n: OrbitL10n = OrbitL10n(.en)) -> (title: String, description: String) {
        let stops: String
        let discarded = android + windows + macos
        let machinesLine: String? = windows > 0 && macos > 0
            ? l10n.t(OrbitL10n.Settings.sandboxesTurnOffWindowsAndMacosDiscarded)
            : windows > 0 ? l10n.t(OrbitL10n.Settings.sandboxesTurnOffWindowsDiscarded)
            : macos > 0 ? l10n.t(OrbitL10n.Settings.sandboxesTurnOffMacosDiscarded) : nil
        if discarded > 0 {
            stops = [
                l10n.t(OrbitL10n.Settings.sandboxesTurnOffWillStop, ["count": .number(running)]),
                android > 0 ? l10n.t(OrbitL10n.Settings.sandboxesTurnOffAndroidDiscarded) : nil,
                machinesLine,
                running > discarded ? l10n.t(OrbitL10n.Settings.sandboxesTurnOffLinuxKept) : nil,
            ].compactMap { $0 }.joined(separator: " ")
        } else if running == 0 {
            stops = l10n.t(OrbitL10n.Settings.sandboxesTurnOffNoRunning)
        } else if running == 1 {
            stops = l10n.t(OrbitL10n.Settings.sandboxesTurnOffOneRunning)
        } else {
            stops = l10n.t(OrbitL10n.Settings.sandboxesTurnOffManyRunning, ["count": .number(running)])
        }
        return (
            title: l10n.t(OrbitL10n.Settings.sandboxesTurnOffTitle),
            description: l10n.t(
                discarded > 0 ? OrbitL10n.Settings.sandboxesTurnOffAgentsCannotWakeLinux : OrbitL10n.Settings.sandboxesTurnOffAgentsCannot,
                ["stops": .text(stops)]
            )
        )
    }

    public static func deleteQuestion(_ row: AccountSandbox) -> (title: String, description: String) {
        deleteQuestion(row, l10n: en)
    }

    public static func deleteQuestion(_ row: AccountSandbox, l10n: OrbitL10n) -> (title: String, description: String) {
        let image = imageName(row.imageRef)
        let used = row.diskUsedBytes == nil
            ? l10n.t(OrbitL10n.Settings.sandboxesDeleteDiskSize, ["gb": .number(row.diskGiB)])
            : l10n.t(OrbitL10n.Settings.sandboxesDeleteDiskUsed, ["disk": .text(diskLine(row, l10n: l10n))])
        return (
            title: l10n.t(OrbitL10n.Settings.sandboxesDeleteTitle, ["image": .text(image)]),
            description: l10n.t(OrbitL10n.Settings.sandboxesDeleteDesc, ["used": .text(used)])
        )
    }

    // MARK: - Requested resources strip (parity with src/web/src/lib/sandboxRows.ts)

    private static let resourceWarnPercent = 90
    private static let gib: Double = 1_073_741_824

    private static func fmtOneDecimal(_ value: Double, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        formatNumber((value * 10).rounded() / 10, maxDecimals: 1, l10n: l10n)
    }

    /// A sandbox's requested size on a starting/waking row: "2 cores · 8 GB · 20 GB disk".
    public static func sandboxSizeLine(_ row: AccountSandbox, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let cores = Double(row.cpuMillis) / 1000.0
        let coreText = l10n.t(cores == 1 ? OrbitL10n.Settings.sandboxesCoreSingle : OrbitL10n.Settings.sandboxesCorePlural,
                              ["num": .text(fmtOneDecimal(cores, l10n: l10n))])
        var parts = [coreText]
        if let memMiB = row.memoryMiB {
            let memGB = Double(memMiB) / 1024.0
            parts.append("\(fmtOneDecimal(memGB, l10n: l10n)) GB")
        }
        if !row.isEphemeral {
            parts.append(l10n.t(OrbitL10n.Settings.sandboxesDiskSize, ["gb": .number(row.diskGiB)]))
        }
        return parts.joined(separator: " · ")
    }

    /// A sandbox's requested CPU and memory, for a line that states its disk apart: "2 cores · 8 GB memory" (web `sandboxComputeLine`).
    public static func sandboxComputeLine(cpuMillis: Int, memoryMiB: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let cores = Double(cpuMillis) / 1000.0
        return [
            l10n.t(cores == 1 ? OrbitL10n.Settings.sandboxesCoreSingle : OrbitL10n.Settings.sandboxesCorePlural,
                   ["num": .text(fmtOneDecimal(cores, l10n: l10n))]),
            l10n.t(OrbitL10n.Settings.sandboxesMemorySize, ["gb": .text(fmtOneDecimal(Double(memoryMiB) / 1024.0, l10n: l10n))]),
        ].joined(separator: " · ")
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
    public static func sandboxResourceStrip(_ row: AccountSandbox, l10n: OrbitL10n = OrbitL10n(.en)) -> SandboxResourceStrip {
        let cores = Double(row.cpuMillis) / 1000.0
        let memory: String? = row.memoryMiB.map { memMiB in
            "\(fmtOneDecimal(Double(memMiB) / 1024.0, l10n: l10n)) GB"
        }
        let diskTotalBytes = Double(row.diskGiB) * gib
        let diskUsed = row.diskUsedBytes.flatMap(Double.init)
        let diskPercent: Int? = {
            guard let diskUsed, diskUsed.isFinite, diskTotalBytes > 0 else { return nil }
            return min(100, max(0, Int(((diskUsed / diskTotalBytes) * 100.0).rounded())))
        }()
        let diskDetail: String = {
            if diskPercent != nil, let diskUsed {
                return "\(fmtOneDecimal(diskUsed / gib, l10n: l10n)) / \(row.diskGiB) GB"
            }
            return "\(row.diskGiB) GB"
        }()
        return SandboxResourceStrip(
            cpu: l10n.t(cores == 1 ? OrbitL10n.Settings.sandboxesCoreSingle : OrbitL10n.Settings.sandboxesCorePlural,
                        ["num": .text(fmtOneDecimal(cores, l10n: l10n))]),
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
        monthLabel(month, l10n: en)
    }

    public static func monthLabel(_ month: String, l10n: OrbitL10n) -> String {
        guard let date = utcMonthDate(month) else { return month }
        return l10n.formatDate(date, template: "yMMMM", timeZone: TimeZone(secondsFromGMT: 0)!)
    }

    public static func dayLabel(_ month: String, day: Int) -> String {
        dayLabel(month, day: day, l10n: en)
    }

    public static func dayLabel(_ month: String, day: Int, l10n: OrbitL10n) -> String {
        let parts = month.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 2 else { return "\(day)" }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        guard let date = cal.date(from: DateComponents(year: parts[0], month: parts[1], day: day)) else { return "\(day)" }
        return formatShortDay(date, timeZone: TimeZone(secondsFromGMT: 0)!, l10n: l10n)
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

    public enum ChartUnit: Sendable { case sandbox, service }

    public static func dayDetailLabel(month: String, day: Int, today: Int?, usage: SandboxDayUsage?, unit: ChartUnit = .sandbox, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let dayText = dayLabel(month, day: day, l10n: l10n)
        let base = today == day ? l10n.t(OrbitL10n.Settings.sandboxesDaySoFar, ["day": .text(dayText)]) : dayText
        let count = usage.map { u in
            let label = unit == .service
                ? l10n.t(OrbitL10n.Settings.servicesDayApps, ["count": .number(u.services ?? 0)])
                : l10n.t(OrbitL10n.Settings.sandboxesDaySandboxes, ["count": .number(u.sandboxes)])
            return " · " + label
        } ?? ""
        return "\(base)\(count): \(coreHoursLine(usage?.coreHours ?? 0, l10n: l10n))"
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

    private static func formatDay(_ date: Date, timeZone: TimeZone, l10n: OrbitL10n) -> String {
        l10n.formatDate(date, template: "yMMMd", timeZone: timeZone)
    }

    private static func formatShortDay(_ date: Date, timeZone: TimeZone, l10n: OrbitL10n) -> String {
        l10n.formatDate(date, template: "MMMd", timeZone: timeZone)
    }

    private static func formatNumber(_ value: Double, maxDecimals: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let nf = NumberFormatter()
        nf.locale = Locale(identifier: l10n.language.rawValue)
        nf.numberStyle = .decimal
        nf.minimumFractionDigits = 0
        nf.maximumFractionDigits = maxDecimals
        // Normalize -0.0 to 0
        let clean = value == 0 ? 0 : value
        return nf.string(from: NSNumber(value: clean)) ?? "\(clean)"
    }

    private static let stateKeys: [String: String] = [
        "RESOLVING": OrbitL10n.Settings.sandboxesStateStarting,
        "PROVISIONING": OrbitL10n.Settings.sandboxesStateStarting,
        "UNPACKING": OrbitL10n.Settings.sandboxesStateStarting,
        "STARTING": OrbitL10n.Settings.sandboxesStateStarting,
        "SEEDING": OrbitL10n.Settings.sandboxesStateSeeding,
        "RUNNING": OrbitL10n.Settings.sandboxesStateRunning,
        "STOPPING": OrbitL10n.Settings.sandboxesStateStopping,
        "STOPPED": OrbitL10n.Settings.sandboxesStateStopped,
        "CANCELLED": OrbitL10n.Settings.sandboxesStateCancelled,
        "WAKING": OrbitL10n.Settings.sandboxesStateWaking,
        "FAILED": OrbitL10n.Settings.sandboxesStateFailed,
        "PURGED": OrbitL10n.Settings.sandboxesStateDeleted,
        "QUEUED": OrbitL10n.Settings.sandboxesStateQueued,
    ]

    private static let stopKeys: [String: String] = [
        "AGENT": OrbitL10n.Settings.sandboxesStopReasonAgent,
        "OWNER": OrbitL10n.Settings.sandboxesStopReasonOwner,
        "ADMIN": OrbitL10n.Settings.sandboxesStopReasonAdmin,
        "SESSION_ENDED": OrbitL10n.Settings.sandboxesStopReasonSessionEnded,
        "TTL": OrbitL10n.Settings.sandboxesStopReasonTtl,
        "IDLE": OrbitL10n.Settings.sandboxesStopReasonIdle,
        "ACCOUNT_DISABLED": OrbitL10n.Settings.sandboxesStopReasonAccountDisabled,
        "SWITCHED_OFF": OrbitL10n.Settings.sandboxesStopReasonSwitchedOff,
        "LOST": OrbitL10n.Settings.sandboxesStopReasonLost,
        "OUT_OF_MEMORY": OrbitL10n.Settings.sandboxesStopReasonOom,
        "NETWORK_UNCONFINED": OrbitL10n.Settings.sandboxesStopReasonNetwork,
        "NO_CAPACITY": OrbitL10n.Settings.sandboxesStopReasonNoCapacity,
        "TURNED_OFF_IN_SETTINGS": OrbitL10n.Settings.sandboxesStopReasonSettings,
        "PLAN_LIMIT": OrbitL10n.Settings.sandboxesStopReasonPlanLimit,
        "PLAN_NOT_STARTED": OrbitL10n.Settings.sandboxesStopReasonPlanNotStarted,
    ]

    private static let purgeKeys: [String: String] = [
        "EXPIRED": OrbitL10n.Settings.sandboxesPurgeReasonExpired,
        "AGENT": OrbitL10n.Settings.sandboxesPurgeReasonAgent,
        "OWNER": OrbitL10n.Settings.sandboxesPurgeReasonOwner,
        "ADMIN": OrbitL10n.Settings.sandboxesPurgeReasonAdmin,
        "ACCOUNT_DELETED": OrbitL10n.Settings.sandboxesPurgeReasonAccountDeleted,
        "RECYCLED": OrbitL10n.Settings.sandboxesPurgeReasonRecycled,
    ]

    private static let holdReasonKeys: [String: String] = [
        "PLAN_NOT_STARTED": OrbitL10n.Settings.sandboxesStopReasonPlanNotStarted,
        "CORE_HOURS": OrbitL10n.Settings.sandboxesHoldCoreHours,
        "BALANCE_EMPTY": OrbitL10n.Settings.sandboxesHoldBalance,
        "SPEND_CAP": OrbitL10n.Settings.sandboxesHoldCap,
        "MEMBER_CAP": OrbitL10n.Settings.sandboxesHoldMember,
        "RUNNING": OrbitL10n.Settings.sandboxesHoldRunning,
    ]

    private static let previewFilesStepKeys: [String: String] = [
        "WAKING_RUNNER": OrbitL10n.Settings.sandboxesPreviewFilesWakingRunner,
        "RUNNER_WAITING_CAPACITY": OrbitL10n.Settings.sandboxesPreviewFilesRunnerWaitingCapacity,
        "CONNECTING_FILES": OrbitL10n.Settings.sandboxesPreviewFilesConnecting,
        "RECONNECTING_FILES": OrbitL10n.Settings.sandboxesPreviewFilesReconnecting,
    ]

    private static let previewFilesReasonKeys: [String: String] = [
        "RUNNER_NO_ANSWER": OrbitL10n.Settings.sandboxesPreviewFilesRunnerNoAnswer,
        "RUNNER_NO_CAPACITY": OrbitL10n.Settings.sandboxesPreviewFilesRunnerNoCapacity,
        "CHECKOUT_GONE": OrbitL10n.Settings.sandboxesPreviewFilesCheckoutGone,
        "LOST_TOO_OFTEN": OrbitL10n.Settings.sandboxesPreviewFilesLostTooOften,
        "OTHER_MOUNT": OrbitL10n.Settings.sandboxesPreviewFilesOtherMount,
        "ASK_AGENT": OrbitL10n.Settings.sandboxesPreviewFilesAskAgent,
    ]

    private static func stateWord(_ state: String, l10n: OrbitL10n) -> String {
        stateKeys[state].map { l10n.t($0) } ?? state
    }

    static func stopWord(_ reason: String, planEnded: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if planEnded { return l10n.t(OrbitL10n.Settings.sandboxesStopReasonPlanEnded) }
        return stopKeys[reason].map { l10n.t($0) } ?? reason
    }

    private static func purgeWord(_ reason: String, l10n: OrbitL10n) -> String {
        purgeKeys[reason].map { l10n.t($0) } ?? reason
    }
}
