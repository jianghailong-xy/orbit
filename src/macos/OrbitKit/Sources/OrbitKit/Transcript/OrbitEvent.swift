import Foundation

/// Visual tone for an Orbit system event strip (`OrbitEventLineView`).
public enum OrbitEventTone: String, Sendable, Equatable {
    case neutral, ok, warn, error
}

/// Semantic kind of an Orbit system event strip (`OrbitEventLineView`), picking its icon.
public enum OrbitEventKind: String, Sendable, Equatable {
    case orbit
    case sandbox
    case replyFile = "reply-file"
}

/// One structured detail row inside an expanded `OrbitEventLineView`.
public struct OrbitEventFact: Sendable, Equatable {
    public let label: String
    public let value: String
    public let mono: Bool
    /// Quieter words after the value (an image's short digest).
    public let detail: String?
    /// The value names this sandbox: the line offers to copy its id and to open it in the session's Sandboxes.
    public let sandboxId: String?

    public init(label: String, value: String, mono: Bool = false, detail: String? = nil, sandboxId: String? = nil) {
        self.label = label
        self.value = value
        self.mono = mono
        self.detail = detail
        self.sandboxId = sandboxId
    }
}

/// Structured, human-readable presentation parsed from an Orbit-written prose notice
/// (`authoredByOrbit`). Web parity: `src/web/src/lib/orbitWrittenNotice.ts`.
public struct OrbitWrittenNotice: Sendable, Equatable {
    public let title: String
    public let summary: String
    public let tone: OrbitEventTone
    public let kind: OrbitEventKind
    public let facts: [OrbitEventFact]
    /// A short tag on the line after the summary (`waited 27 s`), when there is one.
    public let badge: String?

    public init(title: String, summary: String, tone: OrbitEventTone, kind: OrbitEventKind, facts: [OrbitEventFact], badge: String? = nil) {
        self.title = title
        self.summary = summary
        self.tone = tone
        self.kind = kind
        self.facts = facts
        self.badge = badge
    }
}

/// A turn Orbit opened whose note is a block no dedicated line knows, drawn as one generic line in the
/// agent's stream rather than as the reader's bubble (owner rule 2026-11-16: the right side of a
/// conversation is only for words the person typed). Before this, such a turn fell through to an empty
/// bubble on the reader's side carrying only "Orbit attached: context" and the raw block — which is how
/// a SubAgent's end first reached the owner.
///
/// Web parity: `OrbitEventLine.tsx` and `Transcript.tsx`'s `orbitOnlyTurn`, whose words
/// `OrbitEventCopyParityTests` holds these to.
public enum OrbitEvent {
    /// The line's title.
    public static let title = OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptFromOrbit)
    /// Its mark: neutral, Orbit's own, neither a success nor a failure.
    public static let mark = "⊕"
    /// What its fold opens on.
    public static let details = OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptDetails)
    /// The raw blocks, under this name in the fold.
    public static let whatTheAgentRead = OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptWhatAgentRead)
    /// A sandbox fact's copy button, and what it says once it has copied (web `OrbitEventLine.tsx`).
    public static let copySandboxID = OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptCopySandboxId)
    public static let copied = OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptCopied)
    /// A sandbox fact's way to the session's Sandboxes.
    public static let openInSandboxes = OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptOpenInSandboxes)

    /// What the line names after its title: the blocks as `describeNote` names them, `context` when it
    /// names none.
    public static func name(_ note: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let named = describeNote(note)
        return named.isEmpty ? l10n.t(OrbitL10n.Sessions.transcriptEventContext) : named
    }

    /// Whether a delivered turn is Orbit's alone: nothing typed, nothing attached, and a recorded note.
    /// The dedicated lines (a watch's wake, a job's news, a SubAgent's end, the control plane's cards)
    /// are asked first; this is what is left of a turn that would otherwise draw as the reader's bubble.
    public static func draws(text: String, note: String?, hasAttachments: Bool = false) -> Bool {
        guard let note, !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        return !hasAttachments && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// The same, for a transcript's bubble.
    public static func draws(_ bubble: UserBubble) -> Bool {
        draws(text: bubble.text, note: bubble.note, hasAttachments: !bubble.attachments.isEmpty)
    }

    /// Whether a delivered turn is one Orbit wrote in words of its own (`authoredByOrbit`, recorded beside
    /// the echo by the turn's key) with nothing attached: when no card or line of its own knows it, it is
    /// still nobody's message (owner 2026-12-05), so this line, never the reader's bubble. Web parity:
    /// `Transcript.tsx`'s `orbitWrittenTurn`.
    public static func drawsWritten(_ bubble: UserBubble) -> Bool {
        bubble.authoredByOrbit && bubble.attachments.isEmpty
            && !bubble.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// What the line names for such a turn: its first line, less the frame Orbit's words open with —
    /// `[…]`, `From Orbit · `, `[Orbit] ` (web `orbitWrittenName`).
    public static func writtenName(_ text: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var name = String(trimmed.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).first ?? "")
            .trimmingCharacters(in: .whitespaces)
        if name.hasPrefix("[Orbit]") { name = String(name.dropFirst("[Orbit]".count)).trimmingCharacters(in: .whitespaces) }
        if name.hasPrefix("From Orbit · ") { name = String(name.dropFirst("From Orbit · ".count)) }
        if name.hasPrefix("[") {
            name = String(name.dropFirst())
            if name.hasPrefix("Orbit:") { name = String(name.dropFirst("Orbit:".count)).trimmingCharacters(in: .whitespaces) }
            if name.hasSuffix("]") { name = String(name.dropLast()) }
        }
        name = name.trimmingCharacters(in: .whitespaces)
        return name.isEmpty ? l10n.t(OrbitL10n.Sessions.transcriptEventContext) : name
    }

    /// Tone for an unparsed Orbit-written line whose heading signals an attention item.
    public static func writtenTone(_ name: String) -> OrbitEventTone {
        let lower = name.lowercased()
        if lower.hasPrefix("nobody has this") || lower.hasPrefix("evidence still undecided") || lower.hasPrefix("reminder ") {
            return .warn
        }
        return .neutral
    }

    /// Strip registry host prefix and pinned `@sha256:...` digest so a sandbox image reads cleanly.
    public static func shortSandboxImage(_ raw: String) -> String {
        var value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let range = value.range(of: #"\s*\(sha256:[^)]+\)\s*$"#, options: .regularExpression) {
            value.removeSubrange(range)
        }
        if let range = value.range(of: #"@sha256:[0-9a-fA-F]+$"#, options: .regularExpression) {
            value.removeSubrange(range)
        }
        value = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if let slash = value.firstIndex(of: "/") {
            let host = String(value[..<slash])
            if host.contains(".") || host.contains(":") || host == "registry" || host == "localhost" {
                return String(value[value.index(after: slash)...])
            }
        }
        return value
    }

    /// An image reference's digest, short (`sha256:68ecb629…`), from `@sha256:…` or a trailing `(sha256:…)`
    /// (web `shortSandboxDigest`).
    public static func shortSandboxDigest(_ raw: String) -> String? {
        guard let hex = firstMatch(#"sha256:([0-9a-fA-F]{12,})"#, in: raw)?[1] else { return nil }
        return "sha256:\(hex.prefix(8))…"
    }

    /// How long until `iso` from `now`, as a running sandbox's time left reads (`in 7 h 59 min`); nil once it
    /// has passed (web `timeLeft`).
    public static func timeLeft(_ iso: String, now: Date) -> String? {
        let trimmed = iso.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.range(of: #"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$"#, options: .regularExpression) != nil else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let whole = ISO8601DateFormatter()
        guard let at = fractional.date(from: trimmed) ?? whole.date(from: trimmed), at > now else { return nil }
        let minutes = Int(at.timeIntervalSince(now) / 60)
        if minutes < 1 { return "in less than a minute" }
        if minutes < 60 { return "in \(minutes) min" }
        let rest = minutes % 60
        return "in \(minutes / 60) h" + (rest > 0 ? " \(rest) min" : "")
    }

    /// Parse any recognised Orbit-written prose notice (sandbox lifecycle, unreachable reply-file wake)
    /// into a clean human-readable card presentation. Returns `nil` for unrecognised text.
    public static func parseWrittenNotice(
        _ text: String,
        now: Date = Date(),
        sandboxLookup: ((String) -> SessionSandbox?)? = nil
    ) -> OrbitWrittenNotice? {
        parseSandboxNotice(text, now: now, sandboxLookup: sandboxLookup) ?? parseReplyFileWakeNotice(text)
    }

    private static let runningSandboxStates: Set<String> = ["RUNNING", "SEEDING"]
    private static let startingSandboxStates: Set<String> = ["RESOLVING", "PROVISIONING", "UNPACKING", "STARTING"]

    /// Parse sandbox lifecycle notices written by `sandbox-sweep.ts` and `sandbox-queue.ts`.
    public static func parseSandboxNotice(
        _ text: String,
        now: Date = Date(),
        sandboxLookup: ((String) -> SessionSandbox?)? = nil
    ) -> OrbitWrittenNotice? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let head = firstMatch(#"^Sandbox\s+([A-Za-z0-9-]+)\s+([\s\S]+)$"#, in: trimmed) else { return nil }
        let id = head[1]
        let rest = head[2].trimmingCharacters(in: .whitespacesAndNewlines)

        // 1. Running (allow fractional-second ISO timestamps like `2026-12-05T17:36:55.730Z.` before the period)
        if let m = firstMatch(#"^is running,\s+(.+?),\s+until\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})|[^.\n]+)\.([\s\S]*)$"#, in: rest) {
            let image = shortSandboxImage(m[1])
            let digest = shortSandboxDigest(m[1])
            let until = formatMaybeIso(m[2], now: now)
            let left = timeLeft(m[2], now: now)
            let tail = m[3]
            let checkoutIn = firstMatch(#"Its checkout is in ([^.\n]+)\."#, in: tail)?[1].trimmingCharacters(in: .whitespaces)
            let seedFailure = firstMatch(#"Its checkout was not copied in:\s*([^.\n]+?)(?:\s+It waited |\s*$)"#, in: tail)?[1].trimmingCharacters(in: .whitespaces)
            let waited = firstMatch(#"It waited (.+?) for room\."#, in: tail)?[1].trimmingCharacters(in: .whitespaces)

            if let live = sandboxLookup?(id), !runningSandboxStates.contains(live.state) {
                let stopWord = live.stopReason.map(SessionSandbox.stopReasonWord)
                let failureReason = (live.failure ?? "")
                    .replacingOccurrences(of: #"^[A-Z_]+:\s*"#, with: "", options: .regularExpression)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                let title: String
                var tone: OrbitEventTone = .neutral
                let statusFact: String
                var summaryParts = [image]

                if live.state == "STOPPING" && (live.kind == "WINDOWS" || live.kind == "MACOS" || live.kind == "ANDROID") && live.stopReason == nil {
                    // An Android, Windows or macOS reset: a stop with no reason, back to RUNNING with its time kept.
                    title = "Sandbox resetting"
                    statusFact = "Resetting"
                } else if live.state == "STOPPING" {
                    title = "Sandbox stopping"
                    statusFact = "Stopping"
                } else if live.state == "CANCELLED" {
                    title = "Sandbox cancelled"
                    summaryParts.append(stopWord ?? "cancelled")
                    statusFact = stopWord.map { "Cancelled: \($0)" } ?? "Cancelled"
                } else if live.state == "FAILED" {
                    title = "Sandbox failed"
                    tone = .error
                    if !failureReason.isEmpty { summaryParts.append(firstSentence(failureReason)) }
                    statusFact = failureReason.isEmpty ? "Failed" : "Failed: \(failureReason)"
                } else if live.state == "PURGED" && (live.kind == "WINDOWS" || live.kind == "MACOS") {
                    title = "Sandbox stopped"
                    summaryParts.append(stopWord ?? "files deleted")
                    statusFact = stopWord.map { "Stopped: \($0) · files deleted" } ?? "Stopped · files deleted"
                } else if live.state == "PURGED" && live.kind != "ANDROID" {
                    title = "Sandbox deleted"
                    statusFact = "Deleted"
                } else if live.state == "PURGED" {
                    title = "Sandbox stopped"
                    summaryParts.append(stopWord ?? "device discarded")
                    statusFact = stopWord.map { "Stopped: \($0) · device discarded" } ?? "Stopped · device discarded"
                } else {
                    title = "Sandbox stopped"
                    if let stopWord { summaryParts.append(stopWord) }
                    statusFact = stopWord.map { "Stopped: \($0)" } ?? "Stopped"
                }
                if seedFailure != nil && live.state != "FAILED" { summaryParts.append("checkout not copied") }

                var facts: [OrbitEventFact] = [
                    OrbitEventFact(label: "Status", value: statusFact),
                    OrbitEventFact(label: "Image", value: image, mono: true),
                ]
                if let checkoutIn { facts.append(OrbitEventFact(label: "Checkout", value: checkoutIn, mono: true)) }
                if let seedFailure { facts.append(OrbitEventFact(label: "Checkout", value: "Not copied: \(seedFailure)")) }
                if let waited { facts.append(OrbitEventFact(label: "Waited", value: "\(waited) for room on Orbit Cloud")) }
                facts.append(OrbitEventFact(label: "Sandbox", value: id, mono: true, sandboxId: id))

                return OrbitWrittenNotice(
                    title: title,
                    summary: summaryParts.joined(separator: " · "),
                    tone: tone,
                    kind: .sandbox,
                    facts: facts
                )
            }

            var summaryParts = [image]
            if !until.isEmpty { summaryParts.append("until \(until)") }
            if seedFailure != nil { summaryParts.append("checkout not copied") }

            var facts: [OrbitEventFact] = []
            if !until.isEmpty { facts.append(OrbitEventFact(label: "Runs until", value: left.map { "\(until), \($0)" } ?? until)) }
            if let checkoutIn { facts.append(OrbitEventFact(label: "Checkout", value: checkoutIn, mono: true)) }
            if let seedFailure { facts.append(OrbitEventFact(label: "Checkout", value: "Not copied: \(seedFailure)")) }
            if let waited { facts.append(OrbitEventFact(label: "Waited", value: "\(waited) for room on Orbit Cloud")) }
            facts.append(OrbitEventFact(label: "Image", value: image, mono: true, detail: digest))
            facts.append(OrbitEventFact(label: "Sandbox", value: id, mono: true, sandboxId: id))

            return OrbitWrittenNotice(
                title: "Sandbox running",
                summary: summaryParts.joined(separator: " · "),
                tone: seedFailure != nil ? .warn : .ok,
                kind: .sandbox,
                facts: facts,
                badge: waited.map { "waited \($0)" }
            )
        }

        // 2. Queued
        if let m = firstMatch(#"^is queued:\s*([\s\S]+)$"#, in: rest) {
            if let live = sandboxLookup?(id), live.state != "QUEUED" {
                let stopWord = live.stopReason.map(SessionSandbox.stopReasonWord)
                let failureReason = (live.failure ?? "")
                    .replacingOccurrences(of: #"^[A-Z_]+:\s*"#, with: "", options: .regularExpression)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                let title: String
                let summary: String
                var tone: OrbitEventTone = .neutral
                let statusFact: String

                if startingSandboxStates.contains(live.state) {
                    title = "Sandbox starting"
                    summary = "Left queue · starting"
                    statusFact = "Starting"
                } else if live.state == "WAKING" {
                    title = "Sandbox waking"
                    summary = "Left queue · waking"
                    statusFact = "Waking"
                } else if live.state == "SEEDING" {
                    title = "Sandbox copying checkout"
                    summary = "Left queue · copying checkout"
                    statusFact = "Copying checkout"
                } else if live.state == "RUNNING" {
                    title = "Sandbox running"
                    summary = "Left queue · running"
                    tone = .ok
                    statusFact = "Running"
                } else if live.state == "STOPPING" {
                    title = "Sandbox stopping"
                    summary = "Left queue · stopping"
                    statusFact = "Stopping"
                } else if live.state == "CANCELLED" {
                    title = "Sandbox cancelled"
                    summary = stopWord.map { "Left queue · \($0)" } ?? "Left queue · cancelled"
                    statusFact = stopWord.map { "Cancelled: \($0)" } ?? "Cancelled"
                } else if live.state == "FAILED" {
                    title = "Sandbox failed"
                    summary = failureReason.isEmpty ? "Left queue · failed" : firstSentence(failureReason)
                    tone = .error
                    statusFact = failureReason.isEmpty ? "Failed" : "Failed: \(failureReason)"
                } else if live.state == "PURGED" && live.kind != "ANDROID" {
                    title = "Sandbox deleted"
                    summary = "Left queue · deleted"
                    statusFact = "Deleted"
                } else if live.state == "PURGED" {
                    title = "Sandbox stopped"
                    summary = stopWord.map { "Left queue · \($0)" } ?? "Left queue · device discarded"
                    statusFact = stopWord.map { "Stopped: \($0) · device discarded" } ?? "Stopped · device discarded"
                } else {
                    title = "Sandbox stopped"
                    summary = stopWord.map { "Left queue · \($0)" } ?? "Left queue · stopped"
                    statusFact = stopWord.map { "Stopped: \($0)" } ?? "Stopped"
                }

                return OrbitWrittenNotice(
                    title: title,
                    summary: summary,
                    tone: tone,
                    kind: .sandbox,
                    facts: [
                        OrbitEventFact(label: "Status", value: statusFact),
                        OrbitEventFact(label: "Sandbox", value: id, mono: true, sandboxId: id),
                    ]
                )
            }

            let detail = m[1].trimmingCharacters(in: .whitespacesAndNewlines)
            let pos = firstMatch(#"Position\s+(\d+)\."#, in: detail)?[1]
            let deadlineIso = firstMatch(#"still no room at\s+(\d{4}-\d{2}-\d{2}T\S+?),"#, in: detail)?[1]
            let deadline = deadlineIso.map { formatMaybeIso($0, now: now) }

            var facts: [OrbitEventFact] = []
            if let pos { facts.append(OrbitEventFact(label: "Queue position", value: "#\(pos)")) }
            facts.append(OrbitEventFact(label: "Status", value: "Waiting for room on Orbit Cloud"))
            if let deadline, !deadline.isEmpty { facts.append(OrbitEventFact(label: "Timeout", value: deadline)) }
            facts.append(OrbitEventFact(label: "Sandbox", value: id, mono: true, sandboxId: id))

            return OrbitWrittenNotice(
                title: "Sandbox queued",
                summary: pos.map { "Position \($0) · waiting for room" } ?? "Waiting for room",
                tone: .neutral,
                kind: .sandbox,
                facts: facts
            )
        }

        // 3. TTL stopping soon
        if let m = firstMatch(#"^stops at\s+(\S+?),\s+in\s+([^,.\n]+),\s+when its TTL runs out\."#, in: rest) {
            let stopsAt = formatMaybeIso(m[1], now: now)
            let duration = m[2].trimmingCharacters(in: .whitespaces)
            return OrbitWrittenNotice(
                title: "Sandbox stopping soon",
                summary: "in \(duration) · files kept",
                tone: .warn,
                kind: .sandbox,
                facts: [
                    OrbitEventFact(label: "Stops at", value: "\(stopsAt) (in \(duration))"),
                    OrbitEventFact(label: "Files", value: "Kept"),
                    OrbitEventFact(label: "Sandbox", value: id, mono: true, sandboxId: id),
                ]
            )
        }

        // 4. Idle stopping soon
        if let m = firstMatch(#"^has been idle since\s+(\S+?):[\s\S]*?It stops at\s+(\S+?),\s+in\s+([^,.\n]+),"#, in: rest) {
            let since = formatMaybeIso(m[1], now: now)
            let stopsAt = formatMaybeIso(m[2], now: now)
            let duration = m[3].trimmingCharacters(in: .whitespaces)
            return OrbitWrittenNotice(
                title: "Sandbox idle",
                summary: "stops in \(duration) · files kept",
                tone: .warn,
                kind: .sandbox,
                facts: [
                    OrbitEventFact(label: "Idle since", value: since),
                    OrbitEventFact(label: "Stops at", value: "\(stopsAt) (in \(duration))"),
                    OrbitEventFact(label: "Files", value: "Kept"),
                    OrbitEventFact(label: "Sandbox", value: id, mono: true, sandboxId: id),
                ]
            )
        }

        // 5. Out of memory
        if let m = firstMatch(#"^ran out of memory at\s+([^.\n]+?)\s+and stopped"#, in: rest) {
            let mem = m[1].trimmingCharacters(in: .whitespaces)
            return OrbitWrittenNotice(
                title: "Sandbox out of memory",
                summary: "stopped at \(mem) · files kept",
                tone: .error,
                kind: .sandbox,
                facts: [
                    OrbitEventFact(label: "Memory limit", value: mem),
                    OrbitEventFact(label: "Files", value: "Kept — wake with more CPU"),
                    OrbitEventFact(label: "Sandbox", value: id, mono: true, sandboxId: id),
                ]
            )
        }

        // 6. Failed
        if let m = firstMatch(#"^failed:\s*([\s\S]+)$"#, in: rest) {
            let reason = m[1].trimmingCharacters(in: .whitespacesAndNewlines)
            return OrbitWrittenNotice(
                title: "Sandbox failed",
                summary: firstSentence(reason),
                tone: .error,
                kind: .sandbox,
                facts: [
                    OrbitEventFact(label: "Reason", value: reason),
                    OrbitEventFact(label: "Sandbox", value: id, mono: true, sandboxId: id),
                ]
            )
        }

        // 7. Not woken (no capacity)
        if let m = firstMatch(#"^was not woken:\s*([\s\S]+)$"#, in: rest) {
            let reason = m[1].trimmingCharacters(in: .whitespacesAndNewlines)
            return OrbitWrittenNotice(
                title: "Sandbox not woken",
                summary: firstSentence(reason),
                tone: .error,
                kind: .sandbox,
                facts: [
                    OrbitEventFact(label: "Reason", value: reason),
                    OrbitEventFact(label: "Sandbox", value: id, mono: true, sandboxId: id),
                ]
            )
        }

        return nil
    }

    /// Parse reply-file self-fix wakes written by `runner-go/reply_attachments.go`.
    public static func parseReplyFileWakeNotice(_ text: String) -> OrbitWrittenNotice? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let m = firstMatch(#"^\[Orbit:\s*your last reply linked a file the user cannot open:\s*([\s\S]+?)(?:\.\s+Only a file inside[\s\S]*)?\]?$"#, in: trimmed) else {
            return nil
        }
        let clauses = m[1]
            .components(separatedBy: ";")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }

        var missing: [String] = []
        var outside: [String] = []
        var other: [String] = []

        for clause in clauses {
            if let cm = firstMatch(#"^([\s\S]+?)\s+does not exist$"#, in: clause) {
                missing.append(contentsOf: backtickedPaths(cm[1]))
            } else if let co = firstMatch(#"^([\s\S]+?)\s+is outside the directories a reply can link from$"#, in: clause) {
                outside.append(contentsOf: backtickedPaths(co[1]))
            } else {
                other.append(clause.replacingOccurrences(of: "`", with: ""))
            }
        }

        let total = missing.count + outside.count
        let summary: String
        if total == 1 {
            summary = missing.count == 1
                ? "\(missing[0]) · file not found"
                : "\(outside[0]) · outside allowed folders"
        } else if total > 1 {
            summary = "\(total) files couldn’t be attached"
        } else {
            let joined = other.joined(separator: "; ")
            summary = joined.isEmpty ? "Unreachable file link" : joined
        }

        var facts: [OrbitEventFact] = []
        if !missing.isEmpty {
            facts.append(OrbitEventFact(label: "File not found", value: missing.joined(separator: ", "), mono: true))
        }
        if !outside.isEmpty {
            facts.append(OrbitEventFact(label: "Outside allowed folders", value: outside.joined(separator: ", "), mono: true))
        }
        if !other.isEmpty && facts.isEmpty {
            facts.append(OrbitEventFact(label: "Issue", value: other.joined(separator: "; ")))
        }
        facts.append(OrbitEventFact(label: "Next step", value: "Orbit asked the agent to copy and re-link"))

        return OrbitWrittenNotice(
            title: "Reply link couldn’t be attached",
            summary: summary,
            tone: .warn,
            kind: .replyFile,
            facts: facts
        )
    }

    // MARK: - Helpers

    private static func formatMaybeIso(_ raw: String, now: Date) -> String {
        let trimmed = raw.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ".,;")))
        if trimmed.range(of: #"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$"#, options: .regularExpression) != nil {
            let formatted = EvidenceDecisions.receiptTime(trimmed, now: now)
            if !formatted.isEmpty { return formatted }
        }
        return trimmed
    }

    private static func firstSentence(_ text: String) -> String {
        let collapsed = text.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if let m = firstMatch(#"^(.+?[.!?])(?:\s|$)"#, in: collapsed) {
            return m[1].hasSuffix(".") ? String(m[1].dropLast()).trimmingCharacters(in: .whitespaces) : m[1]
        }
        return collapsed.hasSuffix(".") ? String(collapsed.dropLast()).trimmingCharacters(in: .whitespaces) : collapsed
    }

    private static let backtickedRegex = try? NSRegularExpression(pattern: #"`([^`]+)`"#)
    private static let regexCache = RegexCache()

    private final class RegexCache: @unchecked Sendable {
        private let lock = NSLock()
        private var cache: [String: NSRegularExpression] = [:]

        func regex(for pattern: String) -> NSRegularExpression? {
            lock.lock()
            if let hit = cache[pattern] {
                lock.unlock()
                return hit
            }
            lock.unlock()
            guard let compiled = try? NSRegularExpression(pattern: pattern) else { return nil }
            lock.lock()
            cache[pattern] = compiled
            lock.unlock()
            return compiled
        }
    }

    private static func backtickedPaths(_ segment: String) -> [String] {
        guard let regex = backtickedRegex else { return [segment.trimmingCharacters(in: .whitespaces)] }
        let ns = segment as NSString
        let matches = regex.matches(in: segment, range: NSRange(location: 0, length: ns.length))
        let paths = matches.compactMap { m -> String? in
            guard m.numberOfRanges > 1 else { return nil }
            let s = ns.substring(with: m.range(at: 1)).trimmingCharacters(in: .whitespaces)
            return s.isEmpty ? nil : s
        }
        if !paths.isEmpty { return paths }
        let fallback = segment.trimmingCharacters(in: .whitespaces)
        return fallback.isEmpty ? [] : [fallback]
    }

    private static func firstMatch(_ pattern: String, in text: String) -> [String]? {
        guard let regex = regexCache.regex(for: pattern) else { return nil }
        let ns = text as NSString
        guard let m = regex.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else { return nil }
        return (0..<m.numberOfRanges).map { idx in
            let r = m.range(at: idx)
            return r.location == NSNotFound ? "" : ns.substring(with: r)
        }
    }
}
