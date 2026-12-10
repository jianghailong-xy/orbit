import Foundation

/// A failed landing fixed by the task's own session (contract revision 42, §12.5 W4–W8, §12.7), as the
/// owner ruled it on docs/mocks/landing-fix-own-session (2026-11-22, iPhone frames 02 a–d, "Approve as
/// drawn"): the card the failure arrives as in the task's own session (b), the landing window's Fixing
/// state and its two new rows (c), the hand-back to the coordinator with the session's last words (d),
/// the project page's "Being fixed by its session" group and the task row's `Landing · fixing`.
///
/// Every fact is the server's: the landing-fix turn's own words (`landing-fix:v1:<jobId>`, written from
/// immutable rows, W6), the landing view's todos (`workSessionId`) and timeline (`HANDED_TO_SESSION`,
/// `FIXED_BY_SESSION`, `RETURNED_TO_COORDINATOR`), open items' `workSession` and the task row's `FIXING`.
/// The words around them are this file's, in English.
public enum LandingFixCopy {
    // ② b — the card in the task's own session.
    public static let provenance = "FROM ORBIT · LANDING"
    public static let conflict = "Conflict"
    public static let checkFailed = "Check failed"
    public static let agentCheckFailed = "Agent check failed"
    public static let theProjectBranch = "the project branch"
    public static func heading(_ target: String) -> String { "Orbit could not land your work on \(target)" }
    public static let nothingWasPushed = "Nothing was pushed."
    public static func step1(_ into: String) -> String {
        "Merge \(into) into your branch and resolve what conflicts."
    }
    public static let step2 = "Run what failed until it passes."
    public static let step3 = "Commit, then end your turn."
    public static func footer(_ target: String) -> String {
        "Orbit lands the new commit and runs the checks again. Do not push \(target). "
            + "Not yours to fix? End your turn without committing and say why."
    }
    /// ② b ③: the one line the session gains once its fix is queued to land.
    public static func landingAgain(_ sha: String?) -> String {
        sha.map { "Landing \($0) again" } ?? "Landing again"
    }

    // Author-session fix status and Open items copy.
    public static let theTasksSession = "The task's session"
    public static func round(_ round: Int, of max: Int = OpenItemWorkSession.maxRounds) -> String {
        "round \(round) of \(max)"
    }
    public static let beingFixedByItsSession = "Being fixed by its session"
    public static let isOnIt = "is on it"
    public static let nothingWasPushedClause = "nothing was pushed"
    public static let openSessionLink = "Open session"
    /// The task row's integration segment while its session has the failure.
    public static let landingFixing = "Landing · fixing"
}

/// One copied verifier evidence attachment referenced in a candidate landing-fix turn (§8.1).
public struct LandingFixEvidence: Equatable, Sendable, Identifiable {
    public let fileId: String
    public let fileName: String
    public let label: String?
    public let mimeType: String?
    public let stepName: String?

    public var id: String { fileId }

    public init(fileId: String, fileName: String, label: String? = nil,
                mimeType: String? = nil, stepName: String? = nil) {
        self.fileId = fileId
        self.fileName = fileName
        self.label = label
        self.mimeType = mimeType
        self.stepName = stepName
    }
}

/// The landing-fix turn read back into the card it is (② b): the failure, the branch it was going to,
/// and the landing it belongs to. Parsed from the turn's own words, which the server writes from rows
/// that never change (`landing-fix-turn.ts#landingFixMessage` and `landing-fix-handoff.ts#candidateLandingFixMessage`),
/// so a reload draws the same card.
public struct LandingFixCard: Equatable, Sendable {
    public enum Failure: String, Equatable, Sendable { case conflict, checkFailed, agentCheckFailed }

    public let failure: Failure
    public let taskTitle: String
    /// The branch the landing writes, as the turn names it (`project/<id>`, or `main`).
    public let target: String
    /// The line's upstream, when the first step names one beside the target.
    public let upstream: String?
    /// How the conflict happened: `rebasing onto`, `merging into`, `syncing main into`.
    public let verb: String?
    /// The commit the target was at (a conflict) or the tree that was tested (a failed check).
    public let sha: String?
    /// The files a conflict was in.
    public let files: [String]
    /// A failed check's name as the turn says it (`landing check`) and how it ended (`exit 1`).
    public let checkName: String?
    public let exit: String?
    /// The failure lines the runner found in the check's output.
    public let failureLines: [String]
    /// The landing session the turn names, as the turn spells it (its public id).
    public let landingSessionId: String?
    /// Candidate public id when this turn came from an Agent-First Landing candidate failure (§8.1).
    public let candidateId: String?
    /// Failing runtime `AGENT_CHECK` verifier findings (§11.3, §11.4).
    public let agentFindings: [String]
    /// Copied verifier evidence attachments (annotated screenshots) referenced by the fix turn.
    public let evidenceFiles: [LandingFixEvidence]

    public init(failure: Failure, taskTitle: String, target: String, upstream: String? = nil,
                verb: String? = nil, sha: String? = nil, files: [String] = [], checkName: String? = nil,
                exit: String? = nil, failureLines: [String] = [], landingSessionId: String? = nil,
                candidateId: String? = nil, agentFindings: [String] = [],
                evidenceFiles: [LandingFixEvidence] = []) {
        self.failure = failure
        self.taskTitle = taskTitle
        self.target = target
        self.upstream = upstream
        self.verb = verb
        self.sha = sha
        self.files = files
        self.checkName = checkName
        self.exit = exit
        self.failureLines = failureLines
        self.landingSessionId = landingSessionId
        self.candidateId = candidateId
        self.agentFindings = agentFindings
        self.evidenceFiles = evidenceFiles
    }

    /// The target as the card speaks of it: `the project branch`, or `main` by its name.
    public var targetWords: String {
        target.hasPrefix("project/") ? LandingFixCopy.theProjectBranch : target
    }

    public var badge: String {
        switch failure {
        case .conflict: return LandingFixCopy.conflict
        case .checkFailed: return LandingFixCopy.checkFailed
        case .agentCheckFailed: return LandingFixCopy.agentCheckFailed
        }
    }

    public var heading: String { LandingFixCopy.heading(LandingFix.shortBranch(target)) }

    /// The sentence before the commit: `Conflict while rebasing onto the project branch at`, or
    /// `The check "landing check" failed on the combined tree at` — the commit follows as code when
    /// there is one, then `Nothing was pushed.`
    public var lead: String {
        switch failure {
        case .conflict:
            let how = [verb, targetWords].compactMap { $0 }.joined(separator: " ")
            return "Conflict while \(how)" + (sha == nil ? "." : " at")
        case .checkFailed:
            let name = checkName.map { "The check \"\($0)\"" } ?? "A check"
            let tail = exit.map { ", \($0)" } ?? ""
            return sha == nil ? "\(name) failed on the combined tree\(tail)."
                : "\(name) failed on the combined tree\(tail), at"
        case .agentCheckFailed:
            let name = checkName.map { "The runtime check \"\($0)\"" } ?? "A runtime verifier check"
            return "\(name) failed on the candidate tree."
        }
    }

    /// The monospaced box: the conflicted files, each path shortened in its middle, or the failure lines.
    public var boxLines: [String] {
        failure == .conflict ? files.map(LandingFix.shortPath) : failureLines
    }

    public var steps: [String] {
        if candidateId != nil {
            let first = failure == .conflict
                ? LandingFixCopy.step1(targetWords)
                : "Address the failure above and verify your fix locally."
            return [first, "Commit your fix, then end your turn."]
        }
        let into = upstream.map { "\(targetWords) and \($0)" } ?? targetWords
        return [LandingFixCopy.step1(into), LandingFixCopy.step2, LandingFixCopy.step3]
    }

    public var footer: String { LandingFixCopy.footer(targetWords) }
}

public enum LandingFix {
    /// The landing-fix turn's key namespace (`landing-fix-turn-key.ts`).
    public static let turnPrefix = "landing-fix:v1:"
    static let opening = "Orbit could not land your work for \""

    // MARK: - ② b, the card

    /// Whether a turn is the landing-fix turn: by its key, or by the words' head when an echo comes
    /// without one (as the coordinator's handoff turn is read).
    public static func isTurn(clientTurnId: String?, text: String) -> Bool {
        clientTurnId?.hasPrefix(turnPrefix) == true || text.hasPrefix(opening)
    }

    /// The card a landing-fix turn draws; nil for any other turn, and for words this build cannot read.
    public static func parse(clientTurnId: String?, text: String) -> LandingFixCard? {
        guard isTurn(clientTurnId: clientTurnId, text: text) else { return nil }
        let lines = text.components(separatedBy: "\n")
        guard let first = lines.first, first.hasPrefix(opening), first.hasSuffix(".") else { return nil }

        // Agent-First candidate landing-fix turn (`landing-fix-handoff.ts#candidateLandingFixMessage`):
        // `Orbit could not land your work for "<title>" into <target> (candidate <id>).`
        if let into = first.range(of: "\" into ", options: .backwards),
           let cand = first.range(of: " (candidate ", range: into.upperBound..<first.endIndex),
           first.hasSuffix(").") {
            let title = String(first[first.index(first.startIndex, offsetBy: opening.count)..<into.lowerBound])
            let target = String(first[into.upperBound..<cand.lowerBound])
            let candidateId = String(first[cand.upperBound...].dropLast(2))
            guard !target.isEmpty else { return nil }
            return parseCandidateFix(title: title, target: target, candidateId: candidateId, lines: lines)
        }

        guard let on = first.range(of: "\" on ", options: .backwards) else { return nil }
        let title = String(first[first.index(first.startIndex, offsetBy: opening.count)..<on.lowerBound])
        let target = String(first[on.upperBound...].dropLast())
        guard !target.isEmpty else { return nil }
        let body = Array(lines.dropFirst())
        guard let at = body.firstIndex(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }) else { return nil }
        let line = body[at]
        // The block under the failure's line, up to the blank line that ends it.
        let block = body[(at + 1)...].prefix { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        var upstream: String?
        if let merge = lines.first(where: { $0.hasPrefix("1. Merge \(target) and ") }) {
            let rest = merge.dropFirst("1. Merge \(target) and ".count)
            if let into = rest.range(of: " into your branch") { upstream = String(rest[..<into.lowerBound]) }
        }
        var landing: String?
        if let record = lines.last(where: { $0.hasPrefix("The full record: landing ") }) {
            let id = String(record.dropFirst("The full record: landing ".count)).trimmingCharacters(in: CharacterSet(charactersIn: "."))
            landing = id.isEmpty || id == "not recorded" ? nil : id
        }
        if line.hasPrefix("Conflict while "), line.hasSuffix(":") {
            var rest = String(line.dropFirst("Conflict while ".count).dropLast())
            var sha: String?
            if let atSha = rest.range(of: " at ", options: .backwards), rest[..<atSha.lowerBound].hasSuffix(target) {
                sha = String(rest[atSha.upperBound...])
                rest = String(rest[..<atSha.lowerBound])
            }
            guard rest.hasSuffix(" \(target)") else { return nil }
            let verb = String(rest.dropLast(target.count + 1))
            let files = (block.first ?? "").hasPrefix("(") ? []
                : (block.first ?? "").components(separatedBy: ", ").filter { !$0.isEmpty }
            return LandingFixCard(failure: .conflict, taskTitle: title, target: target, upstream: upstream,
                                  verb: verb, sha: sha.map(shortSha), files: files, landingSessionId: landing)
        }
        if line.hasPrefix("The check \""), line.hasSuffix(":") {
            let afterName = line.dropFirst("The check \"".count)
            guard let close = afterName.firstIndex(of: "\"") else { return nil }
            let name = String(afterName[..<close])
            var sha: String?
            if let tree = line.range(of: "failed on the combined tree ("),
               let end = line[tree.upperBound...].firstIndex(of: ")") {
                sha = String(line[tree.upperBound..<end])
            }
            var exit: String?
            if let comma = line.range(of: ", ", options: .backwards) {
                exit = String(line[comma.upperBound...].dropLast())
            }
            let failureLines = block.filter { !$0.hasPrefix("(no failure lines") }
            return LandingFixCard(failure: .checkFailed, taskTitle: title, target: target, upstream: upstream,
                                  sha: sha.map(shortSha), checkName: name, exit: exit,
                                  failureLines: Array(failureLines), landingSessionId: landing)
        }
        return nil
    }

    private static func parseCandidateFix(title: String, target: String, candidateId: String,
                                          lines: [String]) -> LandingFixCard? {
        var landing: String?
        if let record = lines.last(where: { $0.hasPrefix("The full record: landing ") }) {
            let id = String(record.dropFirst("The full record: landing ".count))
                .trimmingCharacters(in: CharacterSet(charactersIn: "."))
            landing = id.isEmpty || id == "not recorded" ? nil : id
        }

        let body = Array(lines.dropFirst())
        if let conflictIdx = body.firstIndex(where: { $0.hasPrefix("Conflict while preparing the candidate on ") }) {
            let line = body[conflictIdx]
            var sha: String?
            if let atRange = line.range(of: " at ", options: .backwards), line.hasSuffix(":") {
                sha = String(line[atRange.upperBound...].dropLast())
            }
            let nextLine = conflictIdx + 1 < body.count ? body[conflictIdx + 1] : ""
            let files = nextLine.hasPrefix("(") ? []
                : nextLine.components(separatedBy: ", ").filter { !$0.isEmpty }
            return LandingFixCard(failure: .conflict, taskTitle: title, target: target,
                                  verb: "preparing the candidate on", sha: sha.map(shortSha),
                                  files: files, landingSessionId: landing, candidateId: candidateId)
        }

        var shellCheckName: String?
        var shellExit: String?
        var failureLines: [String] = []
        var agentCheckName: String?
        var agentFindings: [String] = []
        var evidenceFiles: [LandingFixEvidence] = []

        enum Section { case none, shell, shellLog, agent, evidence, verdict }
        var section: Section = .none

        for raw in body {
            let trimmed = raw.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("Nothing was merged.") || trimmed.hasPrefix("Fix it on your own branch") {
                break
            }
            if trimmed == "Failing shell verification step(s):" {
                section = .shell
                continue
            }
            if trimmed == "Failing runtime verifier check(s):" {
                section = .agent
                continue
            }
            if trimmed.hasPrefix("Copied verifier evidence attached to this turn") {
                section = .evidence
                continue
            }
            if trimmed.hasPrefix("Policy Gate verdict failed:") {
                section = .verdict
                let detail = String(trimmed.dropFirst("Policy Gate verdict failed:".count))
                    .trimmingCharacters(in: .whitespaces)
                if !detail.isEmpty { failureLines.append(detail) }
                continue
            }
            if trimmed.isEmpty {
                if section == .shellLog { section = .shell }
                continue
            }

            switch section {
            case .shell:
                if trimmed == "Log tail:" {
                    section = .shellLog
                } else if trimmed.hasPrefix("- ") {
                    let item = String(trimmed.dropFirst(2))
                    if shellCheckName == nil {
                        if let paren = item.range(of: " (") {
                            shellCheckName = String(item[..<paren.lowerBound])
                        } else {
                            shellCheckName = item
                        }
                    }
                    if shellExit == nil, let exitRange = item.range(of: "exit "),
                       let end = item[exitRange.upperBound...].firstIndex(of: ")") {
                        shellExit = "exit \(item[exitRange.upperBound..<end])"
                    }
                    failureLines.append(item)
                }
            case .shellLog:
                failureLines.append(raw)
            case .agent:
                if trimmed.hasPrefix("- ") {
                    let item = String(trimmed.dropFirst(2))
                    if agentCheckName == nil, let paren = item.range(of: " (") {
                        agentCheckName = String(item[..<paren.lowerBound])
                    }
                    agentFindings.append(item)
                }
            case .evidence:
                if trimmed.hasPrefix("- "), let ev = parseEvidenceLine(String(trimmed.dropFirst(2))) {
                    evidenceFiles.append(ev)
                }
            case .verdict:
                failureLines.append(raw)
            case .none:
                break
            }
        }

        let isAgentFailure = !agentFindings.isEmpty || !evidenceFiles.isEmpty
        return LandingFixCard(
            failure: isAgentFailure ? .agentCheckFailed : .checkFailed,
            taskTitle: title,
            target: target,
            checkName: isAgentFailure ? (agentCheckName ?? shellCheckName) : shellCheckName,
            exit: shellExit,
            failureLines: failureLines,
            landingSessionId: landing,
            candidateId: candidateId,
            agentFindings: agentFindings,
            evidenceFiles: evidenceFiles)
    }

    /// Parses `- mobile-375px-overflow.png — Annotated failing element (image/png, fileId: <id>, step: <step>)`.
    private static func parseEvidenceLine(_ item: String) -> LandingFixEvidence? {
        guard let openParen = item.range(of: " (", options: .backwards),
              item.hasSuffix(")") else { return nil }
        let head = String(item[..<openParen.lowerBound])
        let meta = String(item[openParen.upperBound...].dropLast())
        let headParts = head.components(separatedBy: " — ")
        let fileName = headParts.first?.trimmingCharacters(in: .whitespaces) ?? head
        let label = headParts.count > 1 ? headParts.dropFirst().joined(separator: " — ") : nil

        var mimeType: String?
        var fileId: String?
        var stepName: String?
        for part in meta.components(separatedBy: ", ") {
            let p = part.trimmingCharacters(in: .whitespaces)
            if p.hasPrefix("fileId: ") {
                fileId = String(p.dropFirst("fileId: ".count))
            } else if p.hasPrefix("step: ") {
                stepName = String(p.dropFirst("step: ".count))
            } else if mimeType == nil && p.contains("/") {
                mimeType = p
            }
        }
        guard let fileId, !fileId.isEmpty else { return nil }
        return LandingFixEvidence(fileId: fileId, fileName: fileName, label: label,
                                  mimeType: mimeType, stepName: stepName)
    }

    // MARK: - ② c, d — the landing window

    /// The task's own work session that holds the landing's failure now, read off its todos; nil when
    /// nobody's session does (the landing is the coordinator's, or settled).
    /// The session's one line once its fix is queued to land (② b ③), `Landing 4be19c2 again`, the commit
    /// read off the landing's record; nil before any fix of its was queued.
    /// With `by`, only a fix that session asked for: the line is that session's own.
    public static func againLine(_ landing: SessionLandingView?, by sessionID: String? = nil) -> String? {
        guard let landing else { return nil }
        let fixed = (landing.timeline?.sections ?? []).flatMap { $0.entries }
            .last { entry in
                guard entry.kind == "FIXED_BY_SESSION" else { return false }
                guard let sessionID else { return true }
                return entry.data?["sessionId"]?.stringValue.map {
                    PublicID.storageKey($0) == PublicID.storageKey(sessionID)
                } ?? false
            }
        guard let fixed else { return nil }
        return LandingFixCopy.landingAgain(fixed.data?["sourceSha"]?.stringValue.map(shortSha))
    }

    // MARK: - the project page

    /// The Open items row's head for an item its session is fixing: `Landing conflict · <task>`.
    public static func itemHead(_ row: ProjectOpenItemRow, taskTitle: String?) -> String {
        let what: String
        switch row.kind {
        case .integrationCheckFailed: what = TaskLandingCopy.labels["CHECK_FAILED"]!
        case .integrationError: what = TaskLandingCopy.labels["ERROR"]!
        default: what = TaskLandingCopy.labels["CONFLICT"]!
        }
        let task = (taskTitle?.isEmpty == false ? taskTitle : nil) ?? row.title
        return "\(what) · \(task)"
    }

    /// Its second line: `The task's session is on it · 4m · round 1 of 2 · nothing was pushed`.
    public static func itemDetail(_ row: ProjectOpenItemRow, now: Date) -> String {
        guard let held = row.workSession else { return "" }
        return [
            "\(LandingFixCopy.theTasksSession) \(LandingFixCopy.isOnIt)",
            RelativeTime.elapsed(held.offeredAt, now: now),
            LandingFixCopy.round(held.round),
            LandingFixCopy.nothingWasPushedClause,
        ].compactMap { $0 }.joined(separator: " · ")
    }

    // MARK: - words

    /// `project/34ZZnLsPqC2jVd8CsCFp` as the board shortens it, `project/34ZZn...CsCFp`; any other
    /// branch as it is.
    public static func shortBranch(_ branch: String) -> String {
        let prefix = "project/"
        guard branch.hasPrefix(prefix) else { return branch }
        let id = branch.dropFirst(prefix.count)
        guard id.count >= 20, id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else { return branch }
        return "\(prefix)\(id.prefix(5))...\(id.suffix(5))"
    }

    /// `app/src/main/kotlin/io/orbitd/notify/ColdStartRouter.kt` as the card's box shows it,
    /// `app/…/notify/ColdStartRouter.kt`: the first folder and the last two parts.
    public static func shortPath(_ path: String) -> String {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count > 3 else { return path }
        return "\(parts[0])/…/\(parts[parts.count - 2])/\(parts[parts.count - 1])"
    }

    static func shortSha(_ sha: String) -> String { String(sha.prefix(7)) }
}
