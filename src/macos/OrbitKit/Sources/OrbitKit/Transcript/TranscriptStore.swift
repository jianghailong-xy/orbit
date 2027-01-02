import Foundation

/// Persists per-session transcript snapshots so switching sessions is instant (rehydrate the
/// cached reducer instead of replaying the whole stream from `seq 0`) and history survives an app
/// restart. A protocol so the cache can be unit-tested against an in-memory double.
public protocol TranscriptPersisting: Sendable {
    func load(sessionID: String) -> TranscriptReducer?
    func save(sessionID: String, reducer: TranscriptReducer)
    func remove(sessionID: String)
    /// Session ids that have a snapshot on disk, newest-written first.
    func storedSessionIDs() -> [String]
}

/// One JSON file per session under a per-instance directory. Foundation-only (no SQLite, no extra
/// dependency), so it builds and unit-tests on Linux alongside the reducer. Writes are atomic and
/// the directory is capped at `maxFiles` — the oldest snapshots are pruned by modification time.
public struct FileTranscriptStore: TranscriptPersisting {
    public let directory: URL
    private let maxFiles: Int
    private static let schemaVersion = 17

    public init(directory: URL, maxFiles: Int = 200) {
        self.directory = directory
        self.maxFiles = max(1, maxFiles)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    /// Versioned envelope: a reducer-shape change bumps `schemaVersion`, and stale files decode
    /// to nil (discarded → the session simply re-fetches its tail page and streams from there).
    /// v2: `TranscriptState` gained the history-window cursor (`oldestSeq`/`hasMoreOlder`); a v1
    /// snapshot would rehydrate without one and leave scroll-up paging permanently dead for that
    /// session, so spend one cheap tail re-fetch instead.
    /// v3: context usage can arrive on non-`turn_end` events; old snapshots may have cached 0/nil
    /// after seeing the relevant seq, so force one tail re-fetch.
    /// v4: snapshots written before the reducer learned to ignore `RunEvent.sentinelSeq` can carry
    /// a `maxSeq` of 2^53-1, which makes every reconnect replay nothing for the rest of that
    /// session's life. The damage is already on disk, so upgrading the reducer alone wouldn't heal
    /// an affected device — dropping those snapshots does, at the cost of one tail re-fetch.
    /// v5: a user bubble is split where the apiserver's recorded `controlPlaneNote` says the person's
    /// words end, and `<list-conditions>` is no longer read off the text. A snapshot folded the older
    /// way keeps a `<background-jobs>` block inside the person's bubble, or a condition board they
    /// pasted eaten out of it, and a bubble already on disk is never split again — so drop those too.
    /// v6: quota failures carried by `error` events now become auto-retry cards. Old snapshots keep
    /// them as plain error rows and never reclassify them, so re-fetch the tail to apply the fix.
    /// v7: an interrupt row says when the runner's restart cut the turn off (`runnerRestart`). Old
    /// snapshots drew every interrupt as a Stop and would go on doing so, so re-fetch those too.
    /// v8: a recoverable diagnostic is a `.diagnostic` row, grey and folded into one row per incident,
    /// and a failed model-catalog refresh is one whatever its cause. Old snapshots keep those as
    /// orange notices, a row each, or as red error rows, and never reclassify them, so re-fetch.
    /// v9: an interrupt row says when the owner's Update Now cut the turn off (`runnerUpdate`). Old
    /// snapshots drew those as a Stop, so re-fetch them.
    /// v10: a main checkout notice (`noticeKind` main-checkout-*) is a `.mainCheckout` card or result line.
    /// Old snapshots keep it as a plain notice with no buttons, so re-fetch.
    /// v11: a notice says whether it is an account switch (`accountSwitch`), which mutes once the
    /// conversation moves past it. Old snapshots hold switches as plain notices, so re-fetch them.
    /// v12: a window re-seeded from its tail empties the steer tray (`resetForResync`). Before that, a
    /// steer whose read receipt lay past a dropped window stayed "Waiting to be read" in the snapshot,
    /// and a warm reopen only pages forward, so it never cleared. The damage is on disk, as in v4: drop
    /// those snapshots, and the tail page rebuilds the tray from its events.
    /// v13: Antigravity abnormal-exit / ACP-startup and checkout-inspection `error` events now fold into
    /// `.autoRetry` cards instead of plain `.error` rows (as v6 did for quota `error` events). Snapshots
    /// saved under v12 keep those failures on disk as `.error` rows and never re-reduce them on reopen,
    /// so drop them once and rebuild from the tail page.
    /// v14: a SubAgent run's row in `background` carries its kind, which keeps it out of the Background
    /// processes list. Rows saved under v13 have none and would stay listed without a name.
    /// v15: a session's change of engine (`noticeKind` engine-switched) is an `.engineSwitch` line. Old
    /// snapshots keep it as an orange notice, so re-fetch.
    /// v16: `antigravity-steps-incomplete` notices set `accountSwitch` so `TranscriptSettlement` mutes
    /// them and drops their Continue button once the conversation moves on.
    /// v17: an `error` event with a stop code of Orbit's own models is its own card. Snapshots saved under v16
    /// keep it as an `.error` row, so rebuild them.
    private struct Envelope: Codable { var version: Int; var reducer: TranscriptReducer }

    public func load(sessionID: String) -> TranscriptReducer? {
        guard let data = try? Data(contentsOf: url(for: sessionID)),
              let env = try? JSONDecoder().decode(Envelope.self, from: data),
              env.version == Self.schemaVersion else { return nil }
        return env.reducer
    }

    public func save(sessionID: String, reducer: TranscriptReducer) {
        let env = Envelope(version: Self.schemaVersion, reducer: reducer)
        guard let data = try? JSONEncoder().encode(env) else { return }
        let target = url(for: sessionID)
        // Overwriting an existing snapshot cannot grow the directory, so only a genuinely new file
        // can push it past the cap — and `prune` is expensive (one `attributesOfItem` per file, up
        // to `maxFiles` of them, then a sort). Checkpointing the focused console re-saves the same
        // file every few seconds while a session streams, so pruning on every save meant hundreds
        // of stat calls a minute on the main thread for a directory that hadn't changed shape.
        let isNew = !FileManager.default.fileExists(atPath: target.path)
        // `.atomic` writes to a temp file then renames, so a crash mid-write never leaves a
        // half-written file that fails to decode and loses the session.
        try? data.write(to: target, options: .atomic)
        if isNew { prune() }
    }

    public func remove(sessionID: String) {
        try? FileManager.default.removeItem(at: url(for: sessionID))
    }

    public func storedSessionIDs() -> [String] {
        filesByModDate().map { $0.deletingPathExtension().lastPathComponent }
    }

    // MARK: - internals

    /// Normalized before it becomes a filename: the server is moving to base62 public ids
    /// (docs/public-id-migration-design.md), and a snapshot keyed by whichever spelling was
    /// current when it was written would be invisible afterwards — every session silently
    /// re-fetching its tail, which reads as "the app got slower" and not as a bug.
    private func url(for sessionID: String) -> URL {
        directory.appendingPathComponent(sanitize(PublicID.storageKey(sessionID)))
            .appendingPathExtension("json")
    }

    /// Session ids are server UUIDs, but stay defensive: never let one escape the directory.
    private func sanitize(_ id: String) -> String {
        let ok = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
        return String(id.map { ok.contains($0) ? $0 : "_" })
    }

    private func modDate(_ u: URL) -> Date {
        (try? FileManager.default.attributesOfItem(atPath: u.path))?[.modificationDate] as? Date ?? .distantPast
    }

    /// All snapshot files, newest modification first.
    private func filesByModDate() -> [URL] {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: directory.path) else { return [] }
        return names.filter { $0.hasSuffix(".json") }
            .map { directory.appendingPathComponent($0) }
            .sorted { modDate($0) > modDate($1) }
    }

    private func prune() {
        let files = filesByModDate()
        guard files.count > maxFiles else { return }
        for u in files[maxFiles...] { try? FileManager.default.removeItem(at: u) }
    }
}

/// Most-recently-used order for a bounded in-memory cache. Pure + `Sendable` so the eviction
/// policy is unit-tested in isolation; the cache (app layer) holds the actual model instances.
public struct LRUOrder: Sendable, Equatable {
    public private(set) var keys: [String] = []   // most-recent first
    public let capacity: Int

    public init(capacity: Int) { self.capacity = max(1, capacity) }

    /// Record a use of `key`, moving it to the front. Returns the keys evicted to stay within
    /// `capacity` (never the just-used `key`).
    public mutating func use(_ key: String) -> [String] {
        keys.removeAll { $0 == key }
        keys.insert(key, at: 0)
        guard keys.count > capacity else { return [] }
        let evicted = Array(keys[capacity...])
        keys.removeLast(keys.count - capacity)
        return evicted
    }

    public mutating func remove(_ key: String) {
        keys.removeAll { $0 == key }
    }
}

/// Which snapshot of each session's transcript is already on disk, so a console is written only
/// when it holds something durable its disk copy does not (`ConsoleRegistry.persist`). Pure and
/// `Sendable` like `LRUOrder`, so the skip rule is unit-tested; the registry holds one.
///
/// A new durable event is one such thing, and `maxSeq` says so. The other is a row that changed in
/// place with no new seq: a live `translation` folded into a reply already in the window
/// (`TranscriptReducer.inPlaceRevision`). Skipping on `maxSeq` alone never wrote that to disk, so the
/// last reply of an idle session came back untranslated after a relaunch (web parity: the `rewrite`
/// seqs of transcriptStore.ts's `saveTranscript`).
public struct TranscriptSaveLedger: Sendable, Equatable {
    private struct Mark: Sendable, Equatable {
        let maxSeq: Int
        let inPlaceRevision: Int
    }
    private var written: [String: Mark] = [:]

    public init() {}

    private static func mark(_ reducer: TranscriptReducer) -> Mark {
        Mark(maxSeq: reducer.state.maxSeq, inPlaceRevision: reducer.inPlaceRevision)
    }

    /// The disk copy a console was just restored from: the reducer holds nothing it does not.
    public mutating func restored(_ sessionID: String, _ reducer: TranscriptReducer) {
        written[sessionID] = Self.mark(reducer)
    }

    /// Whether `reducer` holds something its session's disk copy does not. If it does, it is claimed as
    /// written before the write is made, so a later tick cannot queue a second write of the same state.
    /// A failed write was already indistinguishable from a successful one (the store swallows it) and
    /// heals on the next change.
    public mutating func claim(_ sessionID: String, _ reducer: TranscriptReducer) -> Bool {
        let mark = Self.mark(reducer)
        guard written[sessionID] != mark else { return false }
        written[sessionID] = mark
        return true
    }

    public mutating func forget(_ sessionID: String) {
        written[sessionID] = nil
    }

    public mutating func forgetAll() {
        written.removeAll()
    }
}
