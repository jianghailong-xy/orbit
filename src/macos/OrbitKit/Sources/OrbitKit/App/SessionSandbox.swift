import Foundation

public struct SessionSandbox: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let state: String
    public let kind: String?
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

    public init(id: String, state: String, kind: String? = nil, runsForSessionId: String? = nil,
                createdAt: String = "", purpose: String? = nil, imageRef: String = "",
                imageDigest: String? = nil, stopReason: String? = nil, purgeReason: String? = nil,
                purgeAt: String? = nil, purgedAt: String? = nil, stopsAt: String? = nil,
                diskUsedBytes: String? = nil, failure: String? = nil, diskGiB: Int = 0,
                queuePosition: Int? = nil, queuedAt: String? = nil) {
        self.id = id
        self.state = state
        self.kind = kind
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
    }

    public var deleted: Bool { state == "PURGED" }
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
    public var image: String {
        let named = imageRef.components(separatedBy: "@")[0]
        let short = named.components(separatedBy: "/").last ?? ""
        return short.isEmpty ? imageRef : short
    }
    public var imageLine: String {
        guard let full = imageDigest ?? imageRef.components(separatedBy: "@").dropFirst().first,
              !full.isEmpty else { return image }
        let digest = full.hasPrefix("sha256:") ? full.dropFirst(7) : full[...]
        return "\(image) @\(digest.prefix(12))"
    }

    public static func fold(_ rows: [Self]) -> BackgroundRowRule.Row? {
        let inputs = rows.map { row in
            BackgroundRowRule.Input(shellId: row.id, command: row.image, description: row.purposeLine,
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

    public var diskLine: String {
        guard !deleted, let raw = diskUsedBytes, let bytes = Double(raw) else { return "\(diskGiB) GB disk" }
        let gib = bytes / 1_073_741_824
        let size = gib >= 1 ? String(format: "%g GB", (gib * 10).rounded() / 10)
                             : "\(max(1, Int((bytes / 1_048_576).rounded()))) MB"
        return "\(size) of \(diskGiB) GB"
    }

    /// "1h 50m left" for a running one; "Waiting for room · position 2 · since 14:02" for a queued one (§16.8, S35);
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
            let minutes = Int(ceil(at.timeIntervalSince(now) / 60))
            guard minutes > 0 else { return "Stops now" }
            return (minutes >= 60 ? "\(minutes / 60)h " : "") + "\(minutes % 60)m left"
        }
        if state == "STOPPED", let at = purgeAt.flatMap(RelativeTime.parse) {
            let format = DateFormatter()
            format.locale = Locale(identifier: "en_US")
            format.dateFormat = "MMM d, yyyy"
            return "Disk kept until " + format.string(from: at)
        }
        return nil
    }

    public func stateLine(now: Date) -> String {
        if deleted, let at = purgedAt.flatMap(RelativeTime.parse) {
            let seconds = now.timeIntervalSince(at)
            return seconds < 10 ? "Deleted just now" : "Deleted \(WatchProjection.duration(seconds)) ago"
        }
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
