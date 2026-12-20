import Foundation

/// Kinds of Orbit references that can live as inline chips in the composer (`@` names who or
/// where — a session, a workspace, a machine; `#` names a project, task, list or Drive file).
/// Mirrors `src/web/src/lib/composerRefs.ts` and `docs/composer-references-design.md` rev. 3.
public enum ComposerReferenceKind: String, Codable, Equatable, Hashable, Sendable {
    case session
    case workspace
    case machine
    case project
    case task
    case list
    case drive

    /// The sigil typed to open a picker for this kind (`@` vs `#`).
    public var sigil: Character {
        switch self {
        case .session, .workspace, .machine: return "@"
        case .project, .task, .list, .drive: return "#"
        }
    }

    /// The URI scheme emitted when materialising a chip into a markdown link on send.
    public var uriScheme: String { "orbit-\(rawValue)" }

    /// SF Symbol representing this reference kind (web `REFERENCE_KIND_ICONS` parity):
    /// drawn before a chip in the composer and before an inline reference in a message.
    public var symbolName: String {
        switch self {
        case .session:   return "bubble.left"
        case .task:      return "checkmark.square"
        case .project:   return "square.stack.3d.up"
        case .list:      return "list.bullet"
        case .drive:     return "doc"
        case .workspace: return "folder"
        case .machine:   return "display"
        }
    }

    /// Reference kind parsed from an `orbit-<kind>:` URL scheme (`orbit-session:`, `orbit-task:`,
    /// `orbit-project:`, `orbit-list:`, `orbit-workspace:`, `orbit-machine:`), or `nil` for any
    /// other URL. Mirrors web `ORBIT_REFERENCE_RE` (`src/web/src/lib/markdownLinks.tsx`).
    public static func from(url: URL) -> ComposerReferenceKind? {
        guard let scheme = url.scheme?.lowercased(), scheme.hasPrefix("orbit-") else { return nil }
        let raw = String(scheme.dropFirst("orbit-".count))
        guard raw != "drive" else { return nil }
        return ComposerReferenceKind(rawValue: raw)
    }
}

/// One picked reference stored beside the draft, keyed by the visible title written after its sigil.
public struct ComposerPickedReference: Codable, Equatable, Hashable, Sendable {
    public let kind: ComposerReferenceKind
    public let id: String
    /// Drive file mount path sent in place of its chip when `kind == .drive`.
    public let path: String?

    public init(kind: ComposerReferenceKind, id: String, path: String? = nil) {
        self.kind = kind
        self.id = id
        self.path = path
    }
}

/// One contiguous run of composer text, carrying its exact UTF-16 `NSRange` for `UITextView` /
/// `NSAttributedString` styling without character-index drift on emoji or CJK.
public enum ComposerRefSegment: Equatable, Sendable {
    case text(String, NSRange)
    case ref(String, ComposerReferenceKind, NSRange)

    public var text: String {
        switch self {
        case .text(let s, _), .ref(let s, _, _): return s
        }
    }

    public var range: NSRange {
        switch self {
        case .text(_, let r), .ref(_, _, let r): return r
        }
    }
}

/// Visual tone for a reference menu row's status mark, icon, or state label.
public enum ComposerRefMenuTone: String, Equatable, Sendable {
    case run
    case fail
    case wait
    case idle
    case ok
}

/// Leading glyph shape for a reference menu row (web `ComposerRefMenu.tsx`).
public enum ComposerRefMenuShape: String, Equatable, Sendable {
    case round
    case square
    case workspace
    case machine
}

/// One rendered row in the composer's `@` (or `#`) floating popup.
public struct ComposerRefMenuRow: Equatable, Sendable, Identifiable {
    public let id: String
    public let kind: ComposerReferenceKind
    public let targetID: String
    public let shape: ComposerRefMenuShape
    /// Group header drawn above the first row of a contiguous run sharing it.
    public let group: String?
    public let tone: ComposerRefMenuTone
    public let title: String
    public let subtitle: String
    public let state: String?
    /// Separate colour for `state` when it differs from the mark's (e.g. "4 running" beside a green folder).
    public let stateTone: ComposerRefMenuTone?
    public let time: String?

    public init(
        id: String,
        kind: ComposerReferenceKind,
        targetID: String,
        shape: ComposerRefMenuShape,
        group: String? = nil,
        tone: ComposerRefMenuTone,
        title: String,
        subtitle: String,
        state: String? = nil,
        stateTone: ComposerRefMenuTone? = nil,
        time: String? = nil
    ) {
        self.id = id
        self.kind = kind
        self.targetID = targetID
        self.shape = shape
        self.group = group
        self.tone = tone
        self.title = title
        self.subtitle = subtitle
        self.state = state
        self.stateTone = stateTone
        self.time = time
    }

    public var resolvedStateTone: ComposerRefMenuTone { stateTone ?? tone }
}

/// Result of applying a picked reference to the composer text.
public struct ComposerRefPickResult: Equatable, Sendable {
    public let text: String
    public let refs: [String: ComposerPickedReference]
    public let caretUTF16: Int

    public init(text: String, refs: [String: ComposerPickedReference], caretUTF16: Int) {
        self.text = text
        self.refs = refs
        self.caretUTF16 = caretUTF16
    }
}

/// A pasted Orbit page URL that can be swapped into an inline composer chip once its title resolves.
public struct ComposerPastedRefTarget: Equatable, Sendable {
    public let url: String
    public let kind: ComposerReferenceKind
    public let linkKind: OrbitLinkKind
    public let id: String

    public init(url: String, kind: ComposerReferenceKind, linkKind: OrbitLinkKind, id: String) {
        self.url = url
        self.kind = kind
        self.linkKind = linkKind
        self.id = id
    }
}

/// Pure logic for composer `@` / `#` references, mirroring `src/web/src/lib/composerRefs.ts`,
/// `src/web/src/lib/atMentions.ts`, and `src/web/src/components/ComposerRefMenu.tsx`.
public enum ComposerReferences {
    /// Up to 2 words with 0 matches still show the empty-state line; at 3+ words the user is writing prose.
    public static let quietAfterWords = 3
    /// Maximum workspaces and maximum machines shown per typed `@` query (`MENTION_INFRA_MAX`).
    public static let maxInfraPerKind = 3
    /// Maximum total rows in the `@` popup across Workspaces, Machines, and Sessions.
    public static let maxMentionRows = 8

    private static let osLabels: [String: String] = [
        "darwin": "macOS",
        "linux": "Linux",
        "windows": "Windows",
    ]

    private static let monthDayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.setLocalizedDateFormatFromTemplate("MMM d")
        return f
    }()

    // MARK: - Query extraction & picking

    /// The active `@` (or `#`) query being typed at `caretUTF16` (defaults to end of `text`), or
    /// `nil` when the popup should stay closed.
    ///
    /// A sigil followed by a title already picked under that sigil is that chip, not a new query —
    /// guarding against reopening the menu immediately after picking an item.
    public static func referenceToken(
        in text: String,
        caretUTF16: Int? = nil,
        sigil: Character = "@",
        refs: [String: ComposerPickedReference] = [:]
    ) -> String? {
        let prefix = prefixBeforeCaret(in: text, caretUTF16: caretUTF16)
        guard let match = trailingQueryMatch(in: prefix, sigil: sigil) else { return nil }
        let token = match.token
        let isChip = refs.contains { title, ref in
            !title.isEmpty && ref.kind.sigil == sigil && token.hasPrefix(title)
        }
        return isChip ? nil : token
    }

    /// Replace the active `<sigil><query>` ending at `caretUTF16` with `<sigil><title> ` and record
    /// `title -> ref` in `refs`, preserving any text after the caret.
    public static func applyPick(
        text: String,
        caretUTF16: Int? = nil,
        title: String,
        ref: ComposerPickedReference,
        refs: [String: ComposerPickedReference]
    ) -> ComposerRefPickResult {
        let sigil = ref.kind.sigil
        let (prefix, suffix) = splitAtCaret(in: text, caretUTF16: caretUTF16)
        var nextRefs = refs
        nextRefs[title] = ref

        let replacedPrefix: String
        if let match = trailingQueryMatch(in: prefix, sigil: sigil) {
            let beforeSigil = prefix[..<match.sigilStart]
            replacedPrefix = "\(beforeSigil)\(sigil)\(title) "
        } else {
            let sep = prefix.isEmpty || (prefix.last?.isWhitespace ?? false) ? "" : " "
            replacedPrefix = "\(prefix)\(sep)\(sigil)\(title) "
        }
        let nextText = replacedPrefix + suffix
        return ComposerRefPickResult(
            text: nextText,
            refs: nextRefs,
            caretUTF16: (replacedPrefix as NSString).length
        )
    }

    /// Split `text` into plain-text and picked-reference segments with exact UTF-16 ranges.
    ///
    /// Matches longest titles first so prefix-sharing titles resolve to the exact item picked.
    /// Every segment's `text` concatenates back to `text` verbatim.
    public static func segments(
        in text: String,
        refs: [String: ComposerPickedReference]
    ) -> [ComposerRefSegment] {
        let nsText = text as NSString
        guard nsText.length > 0 else { return [] }
        guard let regex = tokenRegex(for: refs) else {
            return [.text(text, NSRange(location: 0, length: nsText.length))]
        }

        let matches = regex.matches(in: text, options: [], range: NSRange(location: 0, length: nsText.length))
        guard !matches.isEmpty else {
            return [.text(text, NSRange(location: 0, length: nsText.length))]
        }

        var out: [ComposerRefSegment] = []
        var cursor = 0
        for m in matches {
            let r = m.range
            if r.location < cursor { continue }
            if r.location > cursor {
                let plainRange = NSRange(location: cursor, length: r.location - cursor)
                out.append(.text(nsText.substring(with: plainRange), plainRange))
            }
            let written = nsText.substring(with: r)
            let token = String(written.dropFirst())
            if let ref = refs[token] {
                out.append(.ref(written, ref.kind, r))
            } else {
                out.append(.text(written, r))
            }
            cursor = r.location + r.length
        }
        if cursor < nsText.length {
            let tailRange = NSRange(location: cursor, length: nsText.length - cursor)
            out.append(.text(nsText.substring(with: tailRange), tailRange))
        }
        return out
    }

    /// Rewrite active `@<title>` / `#<title>` chips into markdown links the server expands on send.
    ///
    /// Tokens edited by the user no longer match `refs` and travel verbatim as plain text.
    public static func materialize(
        text: String,
        refs: [String: ComposerPickedReference]
    ) -> String {
        guard !refs.isEmpty, !text.isEmpty else { return text }
        let segs = segments(in: text, refs: refs)
        var out = ""
        out.reserveCapacity(text.count + 32)
        for seg in segs {
            switch seg {
            case .text(let plain, _):
                out += plain
            case .ref(let written, _, _):
                let token = String(written.dropFirst())
                guard let ref = refs[token] else {
                    out += written
                    continue
                }
                if ref.kind == .drive, let path = ref.path, !path.isEmpty {
                    out += path
                } else {
                    let escaped = token
                        .replacingOccurrences(of: "[", with: "\\[")
                        .replacingOccurrences(of: "]", with: "\\]")
                    out += "[\(escaped)](\(ref.kind.uriScheme):\(PublicID.toPublic(ref.id)))"
                }
            }
        }
        return out
    }

    /// The UTF-16 range one Backspace keystroke deletes when the caret sits at the end of a chip
    /// (or right after the trailing space inserted with it). Returns `nil` otherwise so Backspace
    /// deletes a single character as usual.
    public static func chipDeletionRange(
        in text: String,
        refs: [String: ComposerPickedReference],
        caretUTF16: Int
    ) -> NSRange? {
        guard !refs.isEmpty, caretUTF16 > 0 else { return nil }
        let nsText = text as NSString
        for seg in segments(in: text, refs: refs) {
            guard case .ref(_, _, let r) = seg else { continue }
            let end = r.location + r.length
            let hasTrailingSpace = end < nsText.length && nsText.character(at: end) == 0x20
            let withSpaceEnd = hasTrailingSpace ? end + 1 : end
            if caretUTF16 == end || caretUTF16 == withSpaceEnd {
                return NSRange(location: r.location, length: withSpaceEnd - r.location)
            }
        }
        return nil
    }

    // MARK: - Empty state, highlighting & paste-to-chip

    /// Whether a zero-match query should still show the empty-state notice (`< 3` words).
    public static func showsEmpty(query: String) -> Bool {
        query.split(whereSeparator: \.isWhitespace).count < quietAfterWords
    }

    /// First case-insensitive range of trimmed `query` inside `title` for bold/accent highlighting.
    public static func highlightRange(in title: String, query: String) -> Range<String.Index>? {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return nil }
        return title.range(of: q, options: [.caseInsensitive, .diacriticInsensitive])
    }

    /// Parse a single pasted Orbit page URL (session, project or task) on `host` for paste-to-chip.
    public static func pastedURLTarget(in pasted: String, host: String) -> ComposerPastedRefTarget? {
        let url = pasted.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !url.isEmpty, !url.contains(where: \.isWhitespace) else { return nil }
        guard let target = OrbitLinkParser.target(forPageURL: url, host: host) else { return nil }
        let kind: ComposerReferenceKind
        switch target.kind {
        case .session: kind = .session
        case .project: kind = .project
        case .task:    kind = .task
        case .list, .wiki: return nil
        }
        return ComposerPastedRefTarget(
            url: url,
            kind: kind,
            linkKind: target.kind,
            id: PublicID.toPublic(target.id)
        )
    }

    /// Swap a previously pasted URL still present in `text` for its resolved inline chip.
    public static func replacingPastedURL(
        in text: String,
        url: String,
        title: String,
        kind: ComposerReferenceKind,
        id: String,
        refs: [String: ComposerPickedReference]
    ) -> (text: String, refs: [String: ComposerPickedReference])? {
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanTitle.isEmpty, let range = text.range(of: url) else { return nil }
        var nextText = text
        nextText.replaceSubrange(range, with: "\(kind.sigil)\(cleanTitle)")
        var nextRefs = refs
        nextRefs[cleanTitle] = ComposerPickedReference(kind: kind, id: id)
        return (nextText, nextRefs)
    }

    // MARK: - Menu rows & formatting

    /// Compact relative time matching web `ComposerRefMenu.tsx`'s `rowTime`:
    /// `"now"`, `"12m"`, `"3h"`, `"Yesterday"`, `"5d"`, or short month/day.
    public static func rowTime(_ iso: String?, now: Date = Date()) -> String? {
        guard let iso, let date = RelativeTime.parse(iso) else { return nil }
        let minutes = Int(floor(now.timeIntervalSince(date) / 60.0))
        if minutes < 1 { return "now" }
        if minutes < 60 { return "\(minutes)m" }
        let hours = minutes / 60
        if hours < 24 { return "\(hours)h" }
        let days = hours / 24
        if days == 1 { return "Yesterday" }
        if days < 7 { return "\(days)d" }
        return monthDayFormatter.string(from: date)
    }

    /// Local workspace & machine matches for a typed `@` query (prefix matches first, then
    /// alphabetical, capped at `maxPerKind` each). Mirrors `src/web/src/lib/atMentions.ts`.
    public static func infraMentions(
        query: String,
        workspaces: [Agent],
        runners: [Runner],
        managedRunnerID: String? = ManagedRunnerIdentity.runnerID,
        maxPerKind: Int = maxInfraPerKind
    ) -> (workspaces: [Agent], machines: [Runner]) {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return ([], []) }

        func rank<T>(
            _ items: [T],
            names: (T) -> [String?],
            title: (T) -> String
        ) -> [T] {
            items.compactMap { item -> (item: T, prefix: Bool, title: String)? in
                let hay = names(item).compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
                    .filter { !$0.isEmpty }
                    .map { $0.lowercased() }
                guard hay.contains(where: { $0.contains(q) }) else { return nil }
                return (item, hay.contains(where: { $0.hasPrefix(q) }), title(item))
            }
            .sorted { a, b in
                if a.prefix != b.prefix { return a.prefix && !b.prefix }
                return a.title.localizedCaseInsensitiveCompare(b.title) == .orderedAscending
            }
            .prefix(maxPerKind)
            .map(\.item)
        }

        let matchedWorkspaces = rank(workspaces, names: { [$0.name] }, title: { $0.name })
        let matchedMachines = rank(
            runners,
            names: { r in
                [
                    RunnerPageFormat.displayName(r, managedRunnerID: managedRunnerID),
                    r.displayName,
                    r.name,
                    r.hostname,
                ]
            },
            title: { RunnerPageFormat.displayName($0, managedRunnerID: managedRunnerID) }
        )
        return (matchedWorkspaces, matchedMachines)
    }

    /// Build the ordered `@` menu rows: fixed order `Workspaces` → `Machines` → `Sessions`
    /// (up to `maxRows` total, default 8), excluding the current session and agent task runs.
    public static func mentionRows(
        query: String,
        workspaces: [Agent],
        runners: [Runner],
        sessionCounts: [WorkspaceSessionCounts] = [],
        sessions: [SessionSearchHit],
        currentSessionID: String? = nil,
        managedRunnerID: String? = ManagedRunnerIdentity.runnerID,
        now: Date = Date(),
        maxRows: Int = maxMentionRows
    ) -> [ComposerRefMenuRow] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let infra = trimmed.isEmpty
            ? (workspaces: [Agent](), machines: [Runner]())
            : infraMentions(query: trimmed, workspaces: workspaces, runners: runners, managedRunnerID: managedRunnerID)

        let runnerByID: [String: Runner] = Dictionary(
            runners.map { (PublicID.storageKey($0.id), $0) },
            uniquingKeysWith: { first, _ in first }
        )
        let runningByWorkspace: [String: Int] = Dictionary(
            sessionCounts.map { (PublicID.storageKey($0.workspaceId), $0.running ?? 0) },
            uniquingKeysWith: { first, _ in first }
        )

        var rows: [ComposerRefMenuRow] = []

        for ws in infra.workspaces {
            let runner = (ws.runnerId ?? ws.targetRunnerId).flatMap { runnerByID[PublicID.storageKey($0)] }
            let isOnline = runner.map { !RunnerPageFormat.isOffline($0, now: now) } ?? false
            let whereText: String
            if let runner {
                let name = RunnerPageFormat.displayName(runner, managedRunnerID: managedRunnerID)
                whereText = isOnline ? "on \(name)" : "on \(name) (offline)"
            } else {
                whereText = "No machine"
            }
            let subParts = [whereText, ws.workDir].compactMap { s -> String? in
                guard let s, !s.isEmpty else { return nil }
                return s
            }
            let running = runningByWorkspace[PublicID.storageKey(ws.id)] ?? 0
            rows.append(ComposerRefMenuRow(
                id: "workspace:\(PublicID.storageKey(ws.id))",
                kind: .workspace,
                targetID: PublicID.toPublic(ws.id),
                shape: .workspace,
                group: "Workspaces",
                tone: runner == nil ? .idle : (isOnline ? .ok : .fail),
                title: ws.name,
                subtitle: subParts.joined(separator: " · "),
                state: running > 0 ? "\(running) running" : nil,
                stateTone: running > 0 ? .run : nil,
                time: nil
            ))
        }

        for r in infra.machines {
            let rKey = PublicID.storageKey(r.id)
            let isOnline = !RunnerPageFormat.isOffline(r, now: now)
            let wsNames = workspaces
                .filter { ($0.runnerId ?? $0.targetRunnerId).map(PublicID.storageKey) == rKey }
                .map(\.name)
            let runsText: String
            switch wsNames.count {
            case 0:  runsText = "No workspaces"
            case 1:  runsText = "Runs \(wsNames[0])"
            default: runsText = "Runs \(wsNames[0]) and \(wsNames.count - 1) more"
            }
            let osText = RunnerPageFormat.os(r).flatMap { osLabels[$0.lowercased()] }
            let subParts = [runsText, osText].compactMap { $0 }
            let trailingTime: String?
            if isOnline {
                if let max = r.maxConcurrent, max > 0 {
                    trailingTime = "\(r.activeSessions ?? 0) of \(max) slots"
                } else {
                    trailingTime = nil
                }
            } else {
                trailingTime = rowTime(r.lastHeartbeatAt, now: now)
            }
            rows.append(ComposerRefMenuRow(
                id: "machine:\(rKey)",
                kind: .machine,
                targetID: PublicID.toPublic(r.id),
                shape: .machine,
                group: "Machines",
                tone: isOnline ? .ok : .fail,
                title: RunnerPageFormat.displayName(r, managedRunnerID: managedRunnerID),
                subtitle: subParts.joined(separator: " · "),
                state: isOnline ? "Online" : "Offline",
                stateTone: nil,
                time: trailingTime
            ))
        }

        let grouped = !rows.isEmpty
        let currentKey = currentSessionID.flatMap { $0.isEmpty ? nil : PublicID.storageKey($0) }
        let remaining = max(0, maxRows - rows.count)

        let filteredSessions = sessions
            .filter { hit in
                if let currentKey, PublicID.storageKey(hit.id) == currentKey { return false }
                guard !hit.title.isEmpty else { return false }
                // Exclude agent task runs (owner, 2026-11-28; board 07): people point at their own
                // conversations and project coordinators.
                return hit.taskId == nil
            }
            .prefix(remaining)

        for hit in filteredSessions {
            let (tone, state): (ComposerRefMenuTone, String?) = {
                if hit.waitingOn == .person { return (.wait, "Waiting on you") }
                if hit.lastTurnOutcome == .failed { return (.fail, "Failed") }
                if hit.phase == .running { return (.run, "Running") }
                return (.idle, nil)
            }()
            let sub: String
            if hit.matchField == .branch, let snippet = hit.snippet, !snippet.isEmpty {
                sub = "branch \(snippet)"
            } else {
                sub = hit.agent?.name ?? ""
            }
            rows.append(ComposerRefMenuRow(
                id: "session:\(PublicID.storageKey(hit.id))",
                kind: .session,
                targetID: PublicID.toPublic(hit.id),
                shape: .round,
                group: grouped ? "Sessions" : nil,
                tone: tone,
                title: hit.title,
                subtitle: sub,
                state: state,
                stateTone: nil,
                time: rowTime(hit.lastTurnAt ?? hit.listedAt ?? hit.createdAt, now: now)
            ))
        }

        return rows
    }

    /// Heading shown at the top of the `@` popup, matching web `WorkspaceView.tsx`.
    public static func mentionHeading(query: String, rows: [ComposerRefMenuRow]) -> String {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if rows.contains(where: { $0.kind != .session }) {
            return "Matching \u{201C}\(trimmed)\u{201D}"
        }
        return trimmed.isEmpty ? "Recent sessions" : "Sessions"
    }

    // MARK: - Internals

    private static func splitAtCaret(in text: String, caretUTF16: Int?) -> (prefix: String, suffix: String) {
        let nsText = text as NSString
        let clamped = max(0, min(caretUTF16 ?? nsText.length, nsText.length))
        guard clamped < nsText.length else { return (text, "") }
        return (nsText.substring(to: clamped), nsText.substring(from: clamped))
    }

    private static func prefixBeforeCaret(in text: String, caretUTF16: Int?) -> String {
        splitAtCaret(in: text, caretUTF16: caretUTF16).prefix
    }

    private static func trailingQueryMatch(
        in prefix: String,
        sigil: Character
    ) -> (sigilStart: String.Index, token: String)? {
        guard !prefix.isEmpty else { return nil }
        // Walk backward from the end of `prefix`, stopping at newline or the opposite sigil.
        var idx = prefix.endIndex
        while idx > prefix.startIndex {
            let prev = prefix.index(before: idx)
            let ch = prefix[prev]
            if ch == "\n" || ch == "\r" { return nil }
            if ch == sigil {
                // Must sit at the start of text or immediately after whitespace.
                if prev == prefix.startIndex || prefix[prefix.index(before: prev)].isWhitespace {
                    let afterSigil = prefix.index(after: prev)
                    return (prev, String(prefix[afterSigil...]))
                }
                return nil
            }
            if ch == "@" || ch == "#" { return nil }
            idx = prev
        }
        return nil
    }

    private static func tokenRegex(for refs: [String: ComposerPickedReference]) -> NSRegularExpression? {
        let tokens = refs.keys.filter { !$0.isEmpty }.sorted { $0.count > $1.count }
        guard !tokens.isEmpty else { return nil }
        let pattern = tokens.compactMap { title -> String? in
            guard let ref = refs[title] else { return nil }
            return NSRegularExpression.escapedPattern(for: "\(ref.kind.sigil)\(title)")
        }.joined(separator: "|")
        guard !pattern.isEmpty else { return nil }
        return try? NSRegularExpression(pattern: "(\(pattern))", options: [])
    }
}
