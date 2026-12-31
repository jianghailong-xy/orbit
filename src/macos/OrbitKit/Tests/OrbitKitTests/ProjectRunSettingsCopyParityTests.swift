import Foundation
import XCTest
@testable import OrbitKit

/// The project page says the same words on both clients about starting a project and about how a
/// started one runs — "Not started", the start's row in Open items, the line undecided until the
/// start, and every row of How it runs — and this is the tripwire that keeps it so.
///
/// The browser declares each sentence once, in `lib/projectStart.ts` (and the escalation window's
/// points in `ProjectRunSettings.tsx`, which draws the block); this client holds the same sentences
/// by hand (`StartProject`, `RunSettings`, in `ProjectRunSettings.swift`). Nothing in either build
/// notices a sentence re-worded at one end only, so this reads the other end's source.
///
/// A missing counterpart is a FAILURE, never an `XCTSkip`: a check that quietly opts out reports
/// green on exactly the day the thing it watches goes missing. The words of the settings the start
/// card and How it runs share — Tasks land on, Automatic, At most, Merge check — are
/// `StartProjectCardCopyParityTests`' to hold; this holds what the project page adds to them.
final class ProjectRunSettingsCopyParityTests: XCTestCase {

    private static let words = "src/web/src/lib/projectStart.ts"
    private static let block = "src/web/src/components/ProjectRunSettings.tsx"
    private static let line = "src/web/src/components/ProjectIntegrationLine.tsx"
    private static let openItems = "src/web/src/components/ProjectProgressStatus.tsx"
    private static let card = "src/web/src/components/StartProjectCard.tsx"

    /// A sentinel no sentence uses, put back as the web template's own interpolation.
    private static let since = "qqzzqq"

    /// One of this end's sentences about main, as the browser writes it for whichever branch is the
    /// project's main branch: each `main` put back as the template's `${main}`. A project on main then
    /// reads the same sentence at both ends.
    private static func onMainBranch(_ sentence: String) -> String {
        sentence.replacingOccurrences(of: "main", with: "${main}")
    }

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The native project page is one half of a "
                + "pair; if the web half moved, move this check with it rather than deleting it."
        }
    }

    /// One web source with its string literals put back together — TypeScript wraps a long sentence
    /// as `'…' + '…'` across lines, and where that wrap falls is formatting while the words are the
    /// contract — and a value sitting on the line under its `=` pulled up.
    private func flat(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
                    .replacingOccurrences(of: "=\\s*\\n\\s*(['`])", with: "= $1", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    private static let swiftWords = "src/macos/OrbitKit/Sources/OrbitKit/App/ProjectRunSettings.swift"

    /// A web constant computed from a catalog key — not on the sentence, which a comment could satisfy.
    private func assertDeclares(_ web: String, _ name: String, _ key: String,
                                file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(web.contains("export const \(name) = englishT('\(key)'"),
                      "\(Self.words) no longer declares \(name) from \(key)", file: file, line: line)
    }

    private func assertSays(_ web: String, _ literal: String, in source: String,
                            file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(web.contains(literal), "\(source) no longer says \(literal)", file: file, line: line)
    }

    /// This end draws the word from the same catalog key the web names.
    private func assertSwiftSays(_ keys: [String], file: StaticString = #filePath, line: UInt = #line) throws {
        let swift = try flat(Self.swiftWords)
        for key in keys {
            let name = key.split(separator: ".").map(String.init)
            let swiftKey = "OrbitL10n.\(name[0] == "common" ? "Common" : "Projects").\(name[1])"
            XCTAssertTrue(swift.contains(swiftKey), "ProjectRunSettings.swift no longer says \(swiftKey)",
                          file: file, line: line)
        }
    }

    /// Each English word, rendered in Simplified Chinese from the same key, reads differently.
    private func assertTranslated(_ pairs: [(String, String)], file: StaticString = #filePath, line: UInt = #line) {
        for (english, chinese) in pairs {
            XCTAssertNotEqual(english, chinese, "\(english.debugDescription) is not translated", file: file, line: line)
        }
    }

    // MARK: before the start

    func testTheNotStartedTagAndTheStartRowAreTheWebsWords() throws {
        let web = try flat(Self.words)
        assertDeclares(web, "NOT_STARTED", "projects.startNotStarted")
        assertDeclares(web, "START_ROW_OWN", "projects.startRowOwn")
        assertDeclares(web, "START_ROW_NOT_ASKED", "projects.startRowNotAsked")
        assertDeclares(web, "START_PROJECT_TITLE", "projects.startProjectTitle")
        try assertSwiftSays(["projects.startNotStarted", "projects.startRowAsked", "projects.startRowOwn",
                             "projects.startRowNotAsked", "projects.startNoLine", "projects.startRunAtMostAtATime",
                             "projects.startRunLineInSentenceMain", "projects.startRunLineInSentenceBranch"])
        XCTAssertEqual([StartProject.notStarted, StartProject.rowAsked, StartProject.rowOwn, StartProject.rowNotAsked],
                       ["Not started", "The coordinator asked", "Start…", "not asked yet"])
        let zh = OrbitL10n(.zhHans)
        let words = StartProject.PageWords(zh)
        XCTAssertEqual(words.rowAsked, zh.t(OrbitL10n.Projects.startRowAsked))
        assertTranslated([(StartProject.notStarted, words.notStarted), (StartProject.rowAsked, words.rowAsked),
                          (StartProject.rowOwn, words.rowOwn), (StartProject.rowNotAsked, words.rowNotAsked)])

        // The request's row, rendered whole and held to the browser's own function part by part.
        let suggestion = ProjectStartSettings(line: .projectBranch, automatic: true, maxConcurrentTasks: 23)
        XCTAssertEqual(StartProject.requestSummary(suggestion),
                       "The coordinator asked · a project branch · at most 23 at a time")
        XCTAssertEqual(StartProject.requestSummary(ProjectStartSettings(line: .main, automatic: false,
                                                                        maxConcurrentTasks: 1)),
                       "The coordinator asked · directly into main · at most 1 at a time")
        // A request that names no line names none: the start card's one sentence, which the browser declares as START_NO_LINE.
        XCTAssertEqual(StartProject.requestSummary(ProjectStartSettings(line: nil, automatic: true, maxConcurrentTasks: 23)),
                       "The coordinator asked · Lands on the project’s branch when a task commits · at most 23 at a time")
        XCTAssertEqual(StartProject.requestSummary(suggestion, l10n: zh),
                       [zh.t(OrbitL10n.Projects.startRowAsked), zh.t(OrbitL10n.Projects.startRunLineInSentenceBranch),
                        zh.t(OrbitL10n.Projects.startRunAtMostAtATime, ["count": .number(23)])].joined(separator: " · "))
        assertDeclares(web, "START_NO_LINE", "projects.startNoLine")
        for part in ["t('projects.startRowAsked'),",
                     "settings.line ? runLineInSentence(settings.line, main, t) : t('projects.startNoLine'),",
                     "main: string = mainBranchName(settings.upstreamRef),",
                     "t('projects.startRunAtMostAtATime', { count: String(settings.maxConcurrentTasks) }),",
                     "].join(' · ');"] {
            assertSays(web, part, in: Self.words)
        }
        // Directly into the project's main branch: main, on a project on main.
        assertSays(web, "return line === 'MAIN' ? t('projects.startRunLineInSentenceMain', { main }) : t('projects.startRunLineInSentenceBranch');",
                   in: Self.words)
        XCTAssertEqual(RunSettings.lineInSentence(.main, main: "master"), "directly into master")

        // Where the page draws them: the request's row under the card's own question, and the owner's
        // own Start… beside the words that say nobody asked.
        let items = try flat(Self.openItems)
        // …directly into the main branch the start card opens with, off the integration read the page holds.
        assertSays(items, "const line = settings ? startRequestSummary(settings, startMainBranch(settings.upstreamRef, standing), t) : row.detailLine;",
                   in: Self.openItems)
        assertSays(items, "{t('projects.startProjectTitle')}", in: Self.openItems)
        assertSays(items, "{t(ACTION_LABEL.REVIEW)}", in: Self.openItems)
        assertSays(items, "{t('projects.startRowOwn')}", in: Self.openItems)
        assertSays(items, "{t('projects.startRowNotAsked')}", in: Self.openItems)
    }

    /// The line row of a project nobody has started: the start decides it, and once the coordinator
    /// has asked, which line it suggests.
    func testTheUndecidedLineIsTheWebsSentence() throws {
        try assertSwiftSays(["projects.startRunTasksLandOn", "projects.startRunLineDecidedAtStart",
                             "projects.startRunLineSuggested"])
        XCTAssertEqual(RunSettings.undecidedLine(suggested: nil), "Tasks land on: decided when you start")
        XCTAssertEqual(RunSettings.undecidedLine(suggested: .projectBranch),
                       "Tasks land on: decided when you start — the coordinator suggests a project branch")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(RunSettings.undecidedLine(suggested: .projectBranch, l10n: zh),
                       "\(zh.t(OrbitL10n.Projects.startRunTasksLandOn)): \(zh.t(OrbitL10n.Projects.startRunLineDecidedAtStart))"
                           + " — \(zh.t(OrbitL10n.Projects.startRunLineSuggested)) \(zh.t(OrbitL10n.Projects.startRunLineInSentenceBranch))")
        let row = try flat(Self.line)
        assertSays(row, "{`${t('projects.startRunTasksLandOn')}: `}", in: Self.line)
        assertSays(row, "<b>{t('projects.startRunLineDecidedAtStart')}</b>", in: Self.line)
        assertSays(row, "{` — ${t('projects.startRunLineSuggested')} `}", in: Self.line)
        // …directly into the main branch the start opens with: main, until the owner chooses another.
        assertSays(row, "<b>{runLineInSentence(suggested, startMainBranch(suggestion?.upstreamRef, view), t)}</b>", in: Self.line)
    }

    /// Start… opens the start card set by the default rule, the browser's `defaultStartSettings`,
    /// rule for rule — and the card it opens is one nobody asked for.
    func testTheOwnersStartIsSetByTheWebsDefaultRule() throws {
        let card = try flat(Self.card)
        for rule in ["const line = view.line ?? (graph && planHasDependencies(graph) ? 'PROJECT_BRANCH' : 'MAIN');",
                     "...(view.line === 'PROJECT_BRANCH' && view.ref ? { projectBranchName: `refs/heads/${view.ref}` } : {}),",
                     "maxConcurrentTasks: project.maxConcurrentTasks ?? 1,",
                     "mergeCheckCommand: view.mergeCheckCommand ?? null,",
                     "return graph.marks.some((mark) => mark.kind === 'RUN')",
                     "|| graph.edges.some((edge) => live.has(edge.sourceMarkId) && live.has(edge.targetMarkId));",
                     // Not asked: nobody quoted, no "the coordinator's suggestion", no Chat — and no
                     // request for the press to answer.
                     "askedAt={null}", "why: '',", "warnings: [],", "start.mutate(startBody(request, draft, null));",
                     "facts={startProjectFacts(document, false)}"] {
            assertSays(card, rule, in: Self.card)
        }
        assertSays(card, "{startHowItRunsNote(asked, t)}", in: Self.card)
        assertSays(card, "{asked && request.why ? (", in: Self.card)
        // Chat is drawn only where the card was handed somewhere to send it: the whole gated button,
        // and no second one outside that gate.
        assertSays(card, """
                   {onChatAbout ? (
                               <CardActionButton tone="secondary" disabled={criteria === null} onClick={onChatAbout}>
                                 {t('sessions.ownerRequestChat')}
                               </CardActionButton>
                             ) : null}
                   """, in: Self.card)
        XCTAssertEqual(card.components(separatedBy: "{t('sessions.ownerRequestChat')}").count - 1, 1,
                       "\(Self.card) draws Chat somewhere besides the button gated on onChatAbout")
    }

    // MARK: How it runs

    func testHowItRunsSaysTheWebsWords() throws {
        let web = try flat(Self.words)
        assertDeclares(web, "START_HOW_IT_RUNS", "projects.startHowItRuns")
        assertDeclares(web, "RUN_APPLIES_FROM_NEXT_TASK", "projects.startRunAppliesFromNextTask")
        assertDeclares(web, "RUN_SAVE", "common.save")
        assertDeclares(web, "RUN_NOT_SAVED", "projects.startRunNotSaved")
        assertDeclares(web, "RUN_PAUSE", "projects.startRunPause")
        assertDeclares(web, "RUN_PAUSE_HINT", "projects.startRunPauseHint")
        assertDeclares(web, "RUN_RESUME", "projects.startRunResume")
        try assertSwiftSays(["projects.startRunAppliesFromNextTask", "common.save", "projects.startRunNotSaved",
                             "projects.startRunPause", "projects.startRunPauseHint", "projects.startRunResume",
                             "projects.startRunNotPaused", "projects.startRunNotResumed",
                             "projects.projectRunSettingsLoadFailed", "projects.projectGuardrailName",
                             "projects.projectGuardrailCommand"])
        XCTAssertEqual([RunSettings.appliesFromNextTask, RunSettings.save, RunSettings.notSaved, RunSettings.pause,
                        RunSettings.pauseHint, RunSettings.resume, RunSettings.notPaused, RunSettings.notResumed,
                        RunSettings.notLoaded],
                       ["applies from the next task", "Save", "These settings were not saved", "Pause project",
                        "Stops new tasks, wake-ups and merges into main. Running tasks finish.", "Resume project",
                        "The project was not paused", "The project was not resumed", "How it runs could not be loaded"])
        let zh = OrbitL10n(.zhHans)
        let words = RunSettings.HowItRunsWords(zh)
        XCTAssertEqual(words.notLoaded, zh.t(OrbitL10n.Projects.projectRunSettingsLoadFailed))
        assertTranslated([(RunSettings.appliesFromNextTask, words.appliesFromNextTask), (RunSettings.save, words.save),
                          (RunSettings.notSaved, words.notSaved), (RunSettings.pause, words.pause),
                          (RunSettings.pauseHint, RunSettings.pauseHint("main", l10n: zh)),
                          (RunSettings.resume, words.resume), (RunSettings.notPaused, words.notPaused),
                          (RunSettings.notResumed, words.notResumed), (RunSettings.notLoaded, words.notLoaded),
                          ("Guardrail name", words.guardrailName), ("Guardrail command", words.guardrailCommand)])

        let block = try flat(Self.block)
        assertSays(block, "title={t('projects.projectRunSettingsLoadFailed')}", in: Self.block)
        assertSays(block, "{t('projects.startHowItRuns')}</span>", in: Self.block)
        assertSays(block, "{t('projects.startRunAppliesFromNextTask')}</span>", in: Self.block)
        assertSays(block, "{paused ? t('projects.startRunResume') : t('projects.startRunPause')}", in: Self.block)
        assertSays(block, "title={move.variables === 'resume' ? t('projects.startRunNotResumed') : t('projects.startRunNotPaused')}", in: Self.block)
        assertSays(block, "title={t('projects.startRunNotSaved')}", in: Self.block)
        assertSays(block, "aria-label={t('projects.projectGuardrailName')}", in: Self.block)
        assertSays(block, "aria-label={t('projects.projectGuardrailCommand')}", in: Self.block)
        // The Automatic sentence follows the line — the one chosen, or a project branch while none is —
        // and names the project's main branch, which is main on a project on main.
        assertSays(block, "{runAutomaticHint(draft.line ?? 'PROJECT_BRANCH', main, t)}", in: Self.block)
        assertSays(block, "const main = draft.upstream ?? DEFAULT_MAIN_BRANCH;", in: Self.block)
    }

    /// The two sentences with a time in them, rendered here and in Simplified Chinese from the keys the
    /// browser's own functions take.
    func testTheLockedLineAndThePauseSayTheWebsSentences() throws {
        let web = try flat(Self.words)
        assertSays(web, "return since ? t('projects.startRunLineLockedSince', { since }) : t('projects.startRunLineLocked');",
                   in: Self.words)
        assertSays(web, "return t('projects.startRunPausedSince', { since });", in: Self.words)
        assertSays(web, "return t('projects.startRunPauseHint', { main });", in: Self.words)
        try assertSwiftSays(["projects.startRunLineLocked", "projects.startRunLineLockedSince",
                             "projects.startRunMainBranchLocked", "projects.startRunMainBranchLockedSince",
                             "projects.startRunPausedSince"])
        XCTAssertEqual(RunSettings.lineLocked(since: nil),
                       "This project started integrating, so the line it lands on can no longer change. "
                           + "Merge it into main, or give up the branch, to start another.")
        XCTAssertEqual(RunSettings.lineLocked(since: "2h ago"),
                       "This project started integrating 2h ago, so the line it lands on can no longer change. "
                           + "Merge it into main, or give up the branch, to start another.")
        XCTAssertEqual(RunSettings.mainBranchLocked(since: nil, main: "master"),
                       "This project started integrating, so the line it lands on and its main branch can no longer "
                           + "change. Merge it into master, or give up the branch, to start another.")
        XCTAssertEqual(RunSettings.pausedSince("2h ago"), "Paused 2h ago.")

        let block = try flat(Self.block)
        assertSays(block, "{runLineLocked(view.startedAt ? cardAgo(view.startedAt, now, t) : null, t)}", in: Self.block)
        // What Pause stops, said of the main branch the project stands on.
        assertSays(block, "? `${runPausedSince(cardAgo(project.pausedAt, now, t), t)} ${pauseHint}`", in: Self.block)
        assertSays(block, "const pauseHint = notGit ? t('projects.startRunNotGitPauseHint') : runPauseHint(stored.upstream ?? DEFAULT_MAIN_BRANCH, t);", in: Self.block)
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let twentyMinutes = ISO8601DateFormatter().string(from: now.addingTimeInterval(-20 * 60))
        XCTAssertEqual(RunSettings.pauseFootnote(pausedAt: twentyMinutes, now: now),
                       "Paused 20m ago. \(RunSettings.pauseHint)")
        XCTAssertEqual(RunSettings.pauseFootnote(pausedAt: nil, now: now), RunSettings.pauseHint)

        let zh = OrbitL10n(.zhHans)
        let ago = zh.t(OrbitL10n.Sessions.ownerRequestAgo,
                       ["span": .text(zh.t(OrbitL10n.Sessions.ownerRequestSpanMinutes, ["count": "20"]))])
        XCTAssertEqual(RunSettings.pauseFootnote(pausedAt: twentyMinutes, now: now, l10n: zh),
                       "\(zh.t(OrbitL10n.Projects.startRunPausedSince, ["since": .text(ago)])) "
                           + zh.t(OrbitL10n.Projects.startRunPauseHint, ["main": "main"]))
        assertTranslated([(RunSettings.lineLocked(since: nil), RunSettings.lineLocked(since: nil, l10n: zh)),
                          (RunSettings.mainBranchLocked(since: "x", main: "main"),
                           RunSettings.mainBranchLocked(since: "x", main: "main", l10n: zh)),
                          (RunSettings.pausedSince("x"), RunSettings.pausedSince("x", l10n: zh))])
    }

    /// The block's rows, in the browser's order — Agent-First LANDING replaces dead v1 Merge check
    /// and Escalate after controls.
    func testTheWebBlockOrdersItsRowsTheWayTheNativeBlockDoes() throws {
        let block = try flat(Self.block)
        let order = ["{t('projects.startRunTasksLandOn')}</div>", "{t('projects.startRunCoordinator')}</div>",
                     "{t('projects.startRunAtMost')}</div>",
                     "{policyCopy.SECTION}</div>",
                     "{policyCopy.TARGET}</div>",
                     "{policyCopy.POLICY_LABEL}</div>",
                     "{policyCopy.HARD_GUARDRAILS}</div>",
                     "{paused ? t('projects.startRunResume') : t('projects.startRunPause')}"]
        let positions = order.map { block.range(of: $0)?.lowerBound }
        XCTAssertFalse(positions.contains(nil), "the web block lost one of \(order)")
        XCTAssertEqual(positions.compactMap { $0 }, positions.compactMap { $0 }.sorted())
        for pruned in ["RUN_ESCALATE_AFTER", "RUN_MERGE_CHECK", "ProjectChangesRow", "LANDING_MODE_COPY"] {
            XCTAssertFalse(block.contains(pruned), "\(Self.block) must not render dead v1 control \(pruned)")
        }
    }
}
