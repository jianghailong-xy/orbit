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
    public var cpuMillis, memoryMiB: Int?

    public init(id: String, state: String, kind: String? = nil, profile: String? = nil, runsForSessionId: String? = nil,
                createdAt: String = "", purpose: String? = nil, imageRef: String = "",
                imageDigest: String? = nil, stopReason: String? = nil, purgeReason: String? = nil,
                purgeAt: String? = nil, purgedAt: String? = nil, stopsAt: String? = nil,
                diskUsedBytes: String? = nil, failure: String? = nil, diskGiB: Int = 0,
                queuePosition: Int? = nil, queuedAt: String? = nil, runStartedAt: String? = nil,
                cpuMillis: Int? = nil, memoryMiB: Int? = nil) {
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
        self.cpuMillis = cpuMillis
        self.memoryMiB = memoryMiB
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

    /// "2 cores · 8 GB memory", the size it asked for; nil when the answer leaves either out (web `sandboxComputeLine`).
    public func computeLine(l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let cpuMillis, let memoryMiB else { return nil }
        return AccountSandboxes.sandboxComputeLine(cpuMillis: cpuMillis, memoryMiB: memoryMiB, l10n: l10n)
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

    public func timeLine(now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        AccountSandboxes.timeLine(accountSnapshot, now: now, l10n: l10n)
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

    public func stateLine(now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if deleted, isEphemeral {
            let base = AccountSandboxes.stateLine(accountSnapshot, l10n: l10n)
            guard let at = purgedAt.flatMap(RelativeTime.parse) else { return base }
            let seconds = now.timeIntervalSince(at)
            let when = seconds < 10
                ? l10n.t(OrbitL10n.Sessions.ownerRequestJustNow)
                : l10n.agoWords("\(WatchProjection.duration(seconds)) ago")
            return "\(base) \(when)"
        }
        if deleted, let at = purgedAt.flatMap(RelativeTime.parse) {
            let seconds = now.timeIntervalSince(at)
            let base = AccountSandboxes.stateLine(accountSnapshot, l10n: l10n)
            let when = seconds < 10
                ? l10n.t(OrbitL10n.Sessions.ownerRequestJustNow)
                : l10n.agoWords("\(WatchProjection.duration(seconds)) ago")
            return "\(base) \(when)"
        }
        return AccountSandboxes.stateLine(accountSnapshot, l10n: l10n)
    }

    public var deletionDetail: String? { deletionDetail(l10n: OrbitL10n(.en)) }

    public func deletionDetail(l10n: OrbitL10n) -> String? {
        AccountSandboxes.deletedLine(accountSnapshot, l10n: l10n)
    }

    public static func stopReasonWord(_ reason: String) -> String {
        AccountSandboxes.stopWord(reason, l10n: OrbitL10n(.en))
    }

    public static func stopReasonWord(_ reason: String, l10n: OrbitL10n) -> String {
        AccountSandboxes.stopWord(reason, l10n: l10n)
    }

    private var accountSnapshot: AccountSandbox {
        AccountSandbox(id: id, kind: kind, state: state, imageRef: imageRef, diskGiB: diskGiB,
                       createdAt: createdAt, stopsAt: stopsAt, stopReason: stopReason, purgeAt: purgeAt,
                       purgedAt: purgedAt, purgeReason: purgeReason, diskUsedBytes: diskUsedBytes,
                       queuePosition: queuePosition, queuedAt: queuedAt, runStartedAt: runStartedAt)
    }
}
