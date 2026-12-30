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
    /// The words in one UI language, read from the shared catalog; the static members below are the English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func w(_ key: String) -> String { l10n.t(key) }

        // ② b — the card in the task's own session.
        public var provenance: String { w(OrbitL10n.Projects.landingFixFromOrbitLanding) }
        public var conflict: String { w(OrbitL10n.Projects.landingFixConflict) }
        public var checkFailed: String { w(OrbitL10n.Projects.landingFixCheckFailed) }
        public var agentCheckFailed: String { w(OrbitL10n.Projects.landingFixAgentCheckFailed) }
        public var theProjectBranch: String { w(OrbitL10n.Projects.landingFixTheProjectBranch) }
        public func heading(_ target: String) -> String {
            l10n.t(OrbitL10n.Projects.landingFixHeading, ["branch": .text(target)])
        }
        public var nothingWasPushed: String { w(OrbitL10n.Projects.landingFixNothingWasPushed) }
        /// The full stop after the commit that ends the card's lead.
        public var sentenceEnd: String { w(OrbitL10n.Projects.landingFixSentenceEnd) }
        public func step1(_ into: String) -> String {
            l10n.t(OrbitL10n.Projects.landingFixStepMerge, ["branch": .text(into)])
        }
        public var step2: String { w(OrbitL10n.Projects.landingFixStepRun) }
        public var step3: String { w(OrbitL10n.Projects.landingFixStepCommit) }
        public func footer(_ target: String) -> String {
            l10n.t(OrbitL10n.Projects.landingFixFoot, ["branch": .text(target)])
        }
        /// ② b ③: the one line the session gains once its fix is queued to land.
        public func landingAgain(_ sha: String?) -> String {
            sha.map { l10n.t(OrbitL10n.Projects.landingFixLandingShaAgain, ["sha": .text($0)]) }
                ?? w(OrbitL10n.Projects.landingFixLandingAgain)
        }
        /// A thumbnail's caption for a screenshot the fix turn carries.
        public var evidenceAttached: String { w(OrbitL10n.Projects.landingFixEvidenceAttached) }

        // Author-session fix status and Open items copy.
        public func round(_ round: Int, of max: Int = OpenItemWorkSession.maxRounds) -> String {
            l10n.t(OrbitL10n.Projects.landingFixRound, ["round": .number(round), "limit": .number(max)])
        }
        public var beingFixedByItsSession: String { w(OrbitL10n.Projects.landingFixGroup) }
        public var isOnIt: String { w(OrbitL10n.Projects.landingFixIsOnIt) }
        public var tasksSessionIsOnIt: String { w(OrbitL10n.Projects.landingFixTasksSessionOnIt) }
        public var nothingWasPushedClause: String { w(OrbitL10n.Projects.landingFixNothingPushed) }
        public var openSessionLink: String { w(OrbitL10n.Projects.landingFixOpenSessionLink) }
        /// The task row's integration segment while its session has the failure.
        public var landingFixing: String { w(OrbitL10n.Projects.landingFixTaskRow) }
    }

    static let en = Words(OrbitL10n(.en))

    // ② b — the card in the task's own session.
    public static var provenance: String { en.provenance }
    public static var conflict: String { en.conflict }
    public static var checkFailed: String { en.checkFailed }
    public static var agentCheckFailed: String { en.agentCheckFailed }
    public static var theProjectBranch: String { en.theProjectBranch }
    public static func heading(_ target: String) -> String { en.heading(target) }
    public static var nothingWasPushed: String { en.nothingWasPushed }
    public static func step1(_ into: String) -> String { en.step1(into) }
    public static var step2: String { en.step2 }
    public static var step3: String { en.step3 }
    public static func footer(_ target: String) -> String { en.footer(target) }
    /// ② b ③: the one line the session gains once its fix is queued to land.
    public static func landingAgain(_ sha: String?) -> String { en.landingAgain(sha) }

    // Author-session fix status and Open items copy.
    public static func round(_ round: Int, of max: Int = OpenItemWorkSession.maxRounds) -> String { en.round(round, of: max) }
    public static var beingFixedByItsSession: String { en.beingFixedByItsSession }
    public static var isOnIt: String { en.isOnIt }
    public static var nothingWasPushedClause: String { en.nothingWasPushedClause }
    public static var openSessionLink: String { en.openSessionLink }
    /// The task row's integration segment while its session has the failure.
    public static var landingFixing: String { en.landingFixing }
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
    public var targetWords: String { targetWords(OrbitL10n(.en)) }
    public func targetWords(_ l10n: OrbitL10n) -> String {
        target.hasPrefix("project/") ? LandingFixCopy.Words(l10n).theProjectBranch : target
    }

    public var badge: String { badge(OrbitL10n(.en)) }
    public func badge(_ l10n: OrbitL10n) -> String {
        let words = LandingFixCopy.Words(l10n)
        switch failure {
        case .conflict: return words.conflict
        case .checkFailed: return words.checkFailed
        case .agentCheckFailed: return words.agentCheckFailed
        }
    }

    public var heading: String { heading(OrbitL10n(.en)) }
    public func heading(_ l10n: OrbitL10n) -> String { LandingFixCopy.Words(l10n).heading(LandingFix.shortBranch(target)) }

    /// The sentence before the commit: `Conflict while rebasing onto the project branch at`, or
    /// `The check "landing check" failed on the combined tree at` — the commit follows as code when
    /// there is one, then `Nothing was pushed.`
    public var lead: String { lead(OrbitL10n(.en)) }
    public func lead(_ l10n: OrbitL10n) -> String {
        typealias P = OrbitL10n.Projects
        let words = targetWords(l10n)
        switch failure {
        case .conflict:
            let conflict: String
            switch verb {
            case "rebasing onto"?: conflict = l10n.t(P.landingFixConflictRebasing, ["branch": .text(words)])
            case "merging into"?: conflict = l10n.t(P.landingFixConflictMerging, ["branch": .text(words)])
            case "preparing the candidate on"?: conflict = l10n.t(P.landingFixConflictPreparing, ["branch": .text(words)])
            case let verb? where verb.hasPrefix("syncing ") && verb.hasSuffix(" into"):
                let source = String(verb.dropFirst("syncing ".count).dropLast(" into".count))
                conflict = l10n.t(P.landingFixConflictSyncing, ["source": .text(source), "branch": .text(words)])
            default:
                // A verb this build does not know keeps the turn's own words.
                conflict = "Conflict while " + [verb, words].compactMap { $0 }.joined(separator: " ")
            }
            return conflict + (sha == nil ? l10n.t(P.landingFixSentenceEnd)
                : String(l10n.t(P.landingFixAt).reversed().drop(while: \.isWhitespace).reversed()))
        case .checkFailed:
            let check = checkName.map { l10n.t(P.landingFixCheckNamed, ["name": .text($0)]) } ?? l10n.t(P.landingFixCheckUnnamed)
            switch (exit, sha) {
            case let (exit?, nil): return l10n.t(P.landingFixLeadCheckExit, ["check": .text(check), "exit": .text(exit)])
            case let (exit?, _?): return l10n.t(P.landingFixLeadCheckExitAt, ["check": .text(check), "exit": .text(exit)])
            case (nil, nil): return l10n.t(P.landingFixLeadCheck, ["check": .text(check)])
            case (nil, _?): return l10n.t(P.landingFixLeadCheckAt, ["check": .text(check)])
            }
        case .agentCheckFailed:
            return checkName.map { l10n.t(P.landingFixLeadRuntimeNamed, ["name": .text($0)]) }
                ?? l10n.t(P.landingFixLeadRuntime)
        }
    }

    /// The monospaced box: the conflicted files, each path shortened in its middle, or the failure lines.
    public var boxLines: [String] {
        failure == .conflict ? files.map(LandingFix.shortPath) : failureLines
    }

    public var steps: [String] { steps(OrbitL10n(.en)) }
    public func steps(_ l10n: OrbitL10n) -> [String] {
        let copy = LandingFixCopy.Words(l10n)
        let words = targetWords(l10n)
        if candidateId != nil {
            let first = failure == .conflict
                ? copy.step1(words)
                : l10n.t(OrbitL10n.Projects.landingFixStepAddress)
            return [first, l10n.t(OrbitL10n.Projects.landingFixStepCommitFix)]
        }
        let into = upstream.map { l10n.t(OrbitL10n.Projects.landingDiffAnd, ["first": .text(words), "last": .text($0)]) } ?? words
        return [copy.step1(into), copy.step2, copy.step3]
    }

    public var footer: String { footer(OrbitL10n(.en)) }
    public func footer(_ l10n: OrbitL10n) -> String { LandingFixCopy.Words(l10n).footer(targetWords(l10n)) }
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
    public static func againLine(_ landing: SessionLandingView?, by sessionID: String? = nil,
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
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
        return LandingFixCopy.Words(l10n).landingAgain(fixed.data?["sourceSha"]?.stringValue.map(shortSha))
    }

    // MARK: - the project page

    /// The Open items row's head for an item its session is fixing: `Landing conflict · <task>`.
    public static func itemHead(_ row: ProjectOpenItemRow, taskTitle: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let task = (taskTitle?.isEmpty == false ? taskTitle : nil) ?? row.title
        switch row.kind {
        case .integrationCheckFailed: return l10n.t(OrbitL10n.Projects.landingFixItemCheckFailed, ["task": .text(task)])
        case .integrationError: return [TaskLandingCopy.Words(l10n).label("ERROR"), task].compactMap { $0 }.joined(separator: " · ")
        default: return l10n.t(OrbitL10n.Projects.landingFixItemConflict, ["task": .text(task)])
        }
    }

    /// Its second line: `The task's session is on it · 4m · round 1 of 2 · nothing was pushed`.
    public static func itemDetail(_ row: ProjectOpenItemRow, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let held = row.workSession else { return "" }
        let words = LandingFixCopy.Words(l10n)
        return [
            words.tasksSessionIsOnIt,
            RelativeTime.elapsed(held.offeredAt, now: now).map(l10n.spanWords),
            words.round(held.round),
            words.nothingWasPushedClause,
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
