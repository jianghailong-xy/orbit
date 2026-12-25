import Foundation

public struct SessionSandbox: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let state: String
    public let kind: String?
    /// An Android, Windows or macOS machine's profile (`api36-phone`, `win11-dev`, `macos26-dev`); null for Linux.
    public let profile: String?
    public var runsForSessionId: String?
    public let createdAt: String
    public let purpose, imageDigest, stopReason, purgeReason, purgeAt, purgedAt, stopsAt, diskUsedBytes, failure: String?
    public let imageRef: String
    public let diskGiB: Int
    /// While `QUEUED` for room (docs/sandbox-design.md §16.5): its place in line, and since when it has waited. Null in
    /// any other state, and absent from an apiserver that predates the queue. Since S35 it waits until room frees, so
    /// nothing says when it stops waiting.
    public var queuePosition: Int?
    public var queuedAt: String?
    /// When its latest run started; nil until it has run, or from an older apiserver.
    public var runStartedAt: String?

    public init(id: String, state: String, kind: String? = nil, profile: String? = nil, runsForSessionId: String? = nil,
                createdAt: String = "", purpose: String? = nil, imageRef: String = "",
                imageDigest: String? = nil, stopReason: String? = nil, purgeReason: String? = nil,
                purgeAt: String? = nil, purgedAt: String? = nil, stopsAt: String? = nil,
                diskUsedBytes: String? = nil, failure: String? = nil, diskGiB: Int = 0,
                queuePosition: Int? = nil, queuedAt: String? = nil, runStartedAt: String? = nil) {
        self.id = id
        self.state = state
        self.kind = kind
        self.profile = profile
        self.runsForSessionId = runsForSessionId
        self.createdAt = createdAt
        self.purpose = purpose
        self.imageRef = imageRef
        self.imageDigest = imageDigest
        self.stopReason = stopReason
        self.purgeReason = purgeReason
        self.purgeAt = purgeAt
        self.purgedAt = purgedAt
        self.stopsAt = stopsAt
        self.diskUsedBytes = diskUsedBytes
        self.failure = failure
        self.diskGiB = diskGiB
        self.queuePosition = queuePosition
        self.queuedAt = queuedAt
        self.runStartedAt = runStartedAt
    }

    public var deleted: Bool { state == "PURGED" }
    /// Android, Windows and macOS machines are discarded on stop: no disk is kept, and they cannot be woken (web `isEphemeral`).
    public var isEphemeral: Bool { kind == "ANDROID" || kind == "WINDOWS" || kind == "MACOS" }
    private var rank: Int {
        if deleted { return 2 }
        return state == "STOPPED" || state == "CANCELLED" || state == "FAILED" ? 1 : 0
    }
    public var transitioning: Bool { rank == 0 && state != "RUNNING" }

    public static func ordered(_ list: [Self], for session: String) -> [Self] {
        list.filter { $0.runsForSessionId == session }.sorted {
            $0.rank == $1.rank ? $0.createdAt > $1.createdAt : $0.rank < $1.rank
        }
    }

    public var purposeLine: String? {
        guard let line = purpose?.trimmingCharacters(in: .whitespacesAndNewlines), !line.isEmpty else { return nil }
        return line
    }
    public var image: String { AccountSandboxes.imageName(imageRef) }

    /// What it runs, after its system's name: an Android, Windows or macOS machine's profile, else its image.
    public var machineDetail: String? {
        guard isEphemeral else { return image }
        return profile.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// "Linux · orbit-sandbox", "Windows · win11-dev", "Android · api36-phone", "macOS · macos26-dev" (web `machineLabel`).
    public var machineLabel: String { SandboxOS.label(kind: kind, detail: machineDetail) }

    /// What Stop's question says it does (web `SessionSandboxesStrip`): Android, Windows and macOS machines are discarded.
    public var stopMessage: String {
        switch kind {
        case "WINDOWS": return Self.windowsStopCopy
        case "MACOS": return Self.macosStopCopy
        case "ANDROID": return Self.androidStopCopy
        default: return "Its processes end. Its disk is kept for 30 days, and it can be woken with everything as it was."
        }
    }
    public static let androidStopCopy = "The Android device and its data are discarded. It cannot be woken."
    public static let windowsStopCopy = "Stopping this Windows sandbox deletes its files and installed programs."
    public static let macosStopCopy = "Stopping this macOS sandbox deletes its files and installed programs."

    public static func fold(_ rows: [Self]) -> BackgroundRowRule.Row? {
        let inputs = rows.map { row in
            BackgroundRowRule.Input(shellId: row.id, command: row.machineLabel, description: row.purposeLine,
                                    startedSeq: Int(((RelativeTime.parse(row.createdAt)?.timeIntervalSince1970 ?? 0) * 1000).rounded()),
                                    status: row.rank == 0 ? "running" : row.state == "FAILED" ? "failed" : "killed",
                                    endedAt: row.purgedAt ?? row.purgeAt ?? row.createdAt)
        }
        guard var folded = BackgroundRowRule.row(inputs, clearedAt: nil, sessionLive: true) else { return nil }
        // A queued one is named and marked with the running ones but counted apart (§16.8): "1 running · 1 queued",
        // or "1 queued" with none running.
        let queued = rows.filter { $0.state == "QUEUED" }.count
        if queued > 0 {
            let running = rows.filter { $0.rank == 0 }.count - queued
            var parts = running > 0 ? [BackgroundRowRule.CountPart(kind: "running", text: "\(running) running")] : []
            parts.append(BackgroundRowRule.CountPart(kind: "queued", text: "\(queued) queued"))
            let line = parts.map(\.text).joined(separator: " · ")
            folded.countParts = parts
            folded.countLine = line
            folded.accessibilityLabel = BackgroundRowRule.accessibilityPrefix + line
        }
        folded.label = "Sandboxes"
        folded.accessibilityLabel = "Sandboxes, " + folded.accessibilityLabel.dropFirst(BackgroundRowRule.accessibilityPrefix.count)
        return folded
    }

    /// Its disk as the row says it; nil for an Android, Windows or macOS machine, which keeps none (web `accountDiskLine`).
    public var diskLine: String? {
        if isEphemeral { return nil }
        guard !deleted, let raw = diskUsedBytes, let bytes = Double(raw) else { return "\(diskGiB) GB disk" }
        let gib = bytes / 1_073_741_824
        let size = gib >= 1 ? String(format: "%g GB", (gib * 10).rounded() / 10)
                             : "\(max(1, Int((bytes / 1_048_576).rounded()))) MB"
        return "\(size) of \(diskGiB) GB"
    }

    /// "started 12:40 · 1h 50m left" for a running one ("1h 50m left" from an apiserver that sends no start); "Waiting for room · position 2 · since 14:02" for a queued one (§16.8, S35);
    /// "Disk kept until Jan 3, 2027" for a stopped one; nil when it has none of these.
    public func timeLine(now: Date) -> String? {
        if state == "QUEUED" {
            var since: String?
            if let at = queuedAt.flatMap(RelativeTime.parse) {
                let format = DateFormatter()
                format.locale = Locale(identifier: "en_US_POSIX")
                format.dateFormat = "HH:mm"
                since = "since " + format.string(from: at)
            }
            return ["Waiting for room", queuePosition.map { "position \($0)" }, since]
                .compactMap { $0 }.joined(separator: " · ")
        }
        if state == "RUNNING", let at = stopsAt.flatMap(RelativeTime.parse) {
            var started: String?
            if let start = runStartedAt.flatMap(RelativeTime.parse) {
                let format = DateFormatter()
                format.locale = Locale(identifier: "en_US_POSIX")
                format.dateFormat = "HH:mm"
                started = "started " + format.string(from: start)
            }
            let minutes = Int(ceil(at.timeIntervalSince(now) / 60))
            let left = minutes > 0 ? (minutes >= 60 ? "\(minutes / 60)h " : "") + "\(minutes % 60)m left"
                : (started == nil ? "Stops now" : "stops now")
            return [started, left].compactMap { $0 }.joined(separator: " · ")
        }
        if !isEphemeral, state == "STOPPED", let at = purgeAt.flatMap(RelativeTime.parse) {
            let format = DateFormatter()
            format.locale = Locale(identifier: "en_US")
            format.dateFormat = "MMM d, yyyy"
            return "Disk kept until " + format.string(from: at)
        }
        return nil
    }

    /// Why a macOS sandbox failed, for its row's second line: a person may have to put it right (its Mac is locked). Nil
    /// for every other kind and state (web `SandboxRow`; docs/mocks/macos-sandbox, Q2).
    public var failureLine: String? {
        kind == "MACOS" && state == "FAILED" ? Self.failureReason(failure, kind: kind) : nil
    }

    /// A failure without the state it failed in, nor a macOS one's reason code after it (web `failureReason`).
    static func failureReason(_ raw: String?, kind: String?) -> String? {
        let why = (raw ?? "")
            .replacingOccurrences(of: kind == "MACOS" ? #"^(?:[A-Z_]+: )+"# : #"^[A-Z_]+: "#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"\.$"#, with: "", options: .regularExpression)
        return why.isEmpty ? nil : why
    }

    public func stateLine(now: Date) -> String {
        if deleted, isEphemeral {
            // A discarded Android, Windows or macOS machine keeps why it stopped (web `stateLine`), then when.
            let gone = kind == "ANDROID" ? "Device discarded" : "Files deleted"
            let what = stopReason.map { "Stopped: \(Self.stopWords[$0] ?? $0) · \(gone)" }
                ?? (kind == "ANDROID" ? gone : "Stopped · Files deleted")
            guard let at = purgedAt.flatMap(RelativeTime.parse) else { return what }
            let seconds = now.timeIntervalSince(at)
            return seconds < 10 ? "\(what) just now" : "\(what) \(WatchProjection.duration(seconds)) ago"
        }
        if deleted, let at = purgedAt.flatMap(RelativeTime.parse) {
            let seconds = now.timeIntervalSince(at)
            return seconds < 10 ? "Deleted just now" : "Deleted \(WatchProjection.duration(seconds)) ago"
        }
        // A reset of an Android, Windows or macOS machine is a stop with no reason, back to RUNNING with its time kept
        // (docs/windows-sandbox-design.md §D2).
        if isEphemeral, state == "STOPPING", stopReason == nil { return "Resetting" }
        if (state == "STOPPED" || state == "CANCELLED"), let reason = stopReason {
            return "\(Self.stateWords[state] ?? state): \(Self.stopWords[reason] ?? reason)"
        }
        return Self.stateWords[state] ?? state
    }

    public var deletionDetail: String? {
        guard deleted, let at = purgedAt.flatMap(RelativeTime.parse) else { return nil }
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US")
        format.dateFormat = "MMM d, yyyy, h:mm a"
        let timestamp = format.string(from: at)
        guard let reason = purgeReason else { return timestamp }
        return timestamp + ": " + (Self.purgeWords[reason] ?? reason)
    }

    private static let stateWords = [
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

    public static func stopReasonWord(_ reason: String) -> String {
        stopWords[reason] ?? reason
    }

    private static let stopWords = [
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

    private static let purgeWords = [
        "EXPIRED": "30 days after its last stop",
        "AGENT": "by an agent",
        "OWNER": "by you",
        "ACCOUNT_DELETED": "the account was deleted",
        "RECYCLED": "recycled to make room for a new sandbox",
    ]
}
