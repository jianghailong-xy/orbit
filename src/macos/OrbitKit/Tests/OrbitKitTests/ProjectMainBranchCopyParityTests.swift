import Foundation
import XCTest
@testable import OrbitKit

/// The project's main branch says the same words, and follows the same rules, on both clients: the
/// Main branch row of the start card and How it runs, its picker, the order the start card opens on,
/// and every settings sentence that says where work goes — each one a function of the branch here as
/// it is in the browser's `lib/projectStart.ts`.
///
/// Shaped after `StartProjectCardCopyParityTests`: a missing counterpart is a FAILURE, never an
/// `XCTSkip`, and a sentence with a branch in it is rendered here with a sentinel branch that is put
/// back as the web template's own `${main}`, so the words either side of the name are held too. The
/// sentences' words at main are `StartProjectCardCopyParityTests`' and
/// `ProjectRunSettingsCopyParityTests`' to hold; `ProjectMainBranchTests` holds each function, at main,
/// to them.
final class ProjectMainBranchCopyParityTests: XCTestCase {

    private static let words = "src/web/src/lib/projectStart.ts"
    private static let select = "src/web/src/components/MainBranchSelect.tsx"
    private static let card = "src/web/src/components/StartProjectCard.tsx"
    private static let block = "src/web/src/components/ProjectRunSettings.tsx"

    /// A branch name, and a time, no sentence uses.
    private static let branch = "Qzbranch"
    private static let since = "Qzsince"

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The native Main branch row is one half of a pair; "
                + "if the web half moved, move this check with it rather than deleting it."
        }
    }

    /// One web source with its string literals put back together — `'…' + '…'` and `` `…` + '…' ``
    /// across lines are one sentence to a reader — and a value on the line under its `=` pulled up.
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

    private func assertDeclares(_ web: String, _ name: String, _ value: String,
                                file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(web.contains("export const \(name) = '\(value)';"),
                      "\(Self.words) no longer declares \(name) as \(value.debugDescription)",
                      file: file, line: line)
    }

    private func assertSays(_ web: String, _ literal: String, in source: String,
                            file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(web.contains(literal), "\(source) no longer says \(literal)", file: file, line: line)
    }

    /// This end's sentence of the sentinel branch, as the web template writes it: the branch put back as
    /// `${main}`. The web wraps long sentences, so what is held is the words, whichever quote closes them.
    private func template(_ sentence: String) -> String {
        sentence.replacingOccurrences(of: Self.branch, with: "${main}")
    }

    // MARK: the row's own words

    func testTheMainBranchRowsWordsAreTheWebsOwn() throws {
        let web = try flat(Self.words)
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        assertDeclares(web, "DEFAULT_MAIN_BRANCH", RunSettings.defaultMainBranch)
        // The row's words are catalog keys, read the same at both ends.
        for (name, key, value, chinese) in [
            ("RUN_MAIN_BRANCH", OrbitL10n.Projects.startRunMainBranch, RunSettings.mainBranch, "主分支"),
            ("RUN_MAIN_BRANCH_HINT", OrbitL10n.Projects.startRunMainBranchHint, RunSettings.mainBranchHint,
             "任务从此分支开始，项目的工作最终也会进入此分支。"),
            ("RUN_LAST_CHOSEN", OrbitL10n.Projects.startRunLastChosen, RunSettings.lastChosen, "上次选择"),
            ("RUN_TYPE_A_BRANCH", OrbitL10n.Projects.startRunTypeABranch, RunSettings.typeABranch, "输入分支名称"),
        ] {
            XCTAssertTrue(web.contains("export const \(name) = englishT('\(key)');"),
                          "\(Self.words) no longer declares \(name) as \(key)")
            XCTAssertEqual(value, en.t(key))
            XCTAssertEqual(zh.t(key), chinese)
        }
        XCTAssertEqual(RunSettings.Words(zh).mainBranch, "主分支")
        let repository = "Qzrepo"
        for (swift, chinese, key, web_) in [
            (RunSettings.lastChoiceFor(repository), RunSettings.lastChoiceFor(repository, l10n: zh),
             OrbitL10n.Projects.startRunLastChoiceFor, "t('projects.startRunLastChoiceFor', { repository })"),
            (RunSettings.mainBranchRemembers(repository), RunSettings.mainBranchRemembers(repository, l10n: zh),
             OrbitL10n.Projects.startRunMainBranchRemembers, "t('projects.startRunMainBranchRemembers', { repository })"),
        ] {
            XCTAssertEqual(swift, en.t(key, ["repository": .text(repository)]))
            XCTAssertEqual(chinese, zh.t(key, ["repository": .text(repository)]))
            assertSays(web, web_, in: Self.words)
        }
        XCTAssertEqual(RunSettings.lastChoiceFor(repository), "Your last choice for Qzrepo")
        XCTAssertEqual(RunSettings.lastChoiceFor(repository, l10n: zh), "你上次为 Qzrepo 选择的分支")
        XCTAssertEqual(RunSettings.mainBranchRemembers(repository), "New projects in Qzrepo start with your last choice.")
        XCTAssertEqual(RunSettings.mainBranchRemembers(repository, l10n: zh), "Qzrepo 中的新项目会使用你上次选择的分支。")
        assertSays(web, "t('projects.startRunBranchesIn', { workspace })", in: Self.words)
        XCTAssertEqual(RunSettings.branchesIn("Qzspace"), "Branches in Qzspace")
        XCTAssertEqual(RunSettings.branchesIn("Qzspace", l10n: zh), "Qzspace 中的分支")
        assertSays(web, "t('projects.startRunUseBranch', { name })", in: Self.words)
        XCTAssertEqual(RunSettings.useBranch("Qzname"), "Use “Qzname”")
        XCTAssertEqual(RunSettings.useBranch("Qzname", l10n: zh), "使用“Qzname”")
        // A main branch as the doors take it, and as a sentence names it.
        assertSays(web, "return `refs/heads/${name}`;", in: Self.words)
        XCTAssertEqual(RunSettings.mainBranchRef("Qz"), "refs/heads/Qz")
        assertSays(web, "return ref ? ref.replace(/^refs\\/heads\\//u, '') : DEFAULT_MAIN_BRANCH;", in: Self.words)
    }

    // MARK: the sentences that name the branch

    func testEverySentenceThatSaysWhereWorkGoesNamesTheBranchAsTheWebDoes() throws {
        let web = try flat(Self.words)
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let main = Self.branch
        let P = OrbitL10n.Projects.self
        // Each sentence: this end's, in English and Chinese, the catalog key both ends render, and the
        // web's own call of it with the branch.
        let sentences: [(String, String, String, String, String)] = [
            ("runLineMain", RunSettings.lineMain(main), RunSettings.lineMain(main, l10n: zh), P.startRunLineMain,
             "t('projects.startRunLineMain', { main })"),
            ("runLineMainHint", RunSettings.lineMainHint(main), RunSettings.lineMainHint(main, l10n: zh),
             P.startRunLineMainHint, "t('projects.startRunLineMainHint', { main })"),
            ("automaticHintProjectBranch", RunSettings.automaticHint(.projectBranch, main: main),
             RunSettings.automaticHint(.projectBranch, main: main, l10n: zh), P.startRunAutomaticHintProjectBranch,
             "t(line === 'MAIN' ? 'projects.startRunAutomaticHintMain' : 'projects.startRunAutomaticHintProjectBranch', { main })"),
            ("automaticHintMain", RunSettings.automaticHint(.main, main: main),
             RunSettings.automaticHint(.main, main: main, l10n: zh), P.startRunAutomaticHintMain,
             "t(line === 'MAIN' ? 'projects.startRunAutomaticHintMain' : 'projects.startRunAutomaticHintProjectBranch', { main })"),
            ("runAutomaticSays, on, checked",
             RunSettings.automaticSays(line: .projectBranch, hasMergeCheck: true, main: main),
             RunSettings.automaticSays(line: .projectBranch, hasMergeCheck: true, main: main, l10n: zh),
             P.startRunAutomaticOnChecked,
             "t(hasMergeCheck ? 'projects.startRunAutomaticOnChecked' : 'projects.startRunAutomaticOnUnchecked', { main })"),
            ("runAutomaticSays, on, unchecked",
             RunSettings.automaticSays(line: .projectBranch, hasMergeCheck: false, main: main),
             RunSettings.automaticSays(line: .projectBranch, hasMergeCheck: false, main: main, l10n: zh),
             P.startRunAutomaticOnUnchecked,
             "t(hasMergeCheck ? 'projects.startRunAutomaticOnChecked' : 'projects.startRunAutomaticOnUnchecked', { main })"),
            ("runAutomaticSays, on, directly", RunSettings.automaticSays(line: .main, hasMergeCheck: true, main: main),
             RunSettings.automaticSays(line: .main, hasMergeCheck: true, main: main, l10n: zh),
             P.startRunAutomaticOnMain, "if (line === 'MAIN') return t('projects.startRunAutomaticOnMain', { main });"),
            ("startEachMergeInto", StartProject.eachMergeInto(main), StartProject.eachMergeInto(main, l10n: zh),
             P.startEachMergeInto, "t('projects.startEachMergeInto', { main })"),
            ("runLineInSentence", RunSettings.lineInSentence(.main, main: main),
             RunSettings.lineInSentence(.main, main: main, l10n: zh), P.startRunLineInSentenceMain,
             "t('projects.startRunLineInSentenceMain', { main })"),
            ("runPauseHint", RunSettings.pauseHint(main), RunSettings.pauseHint(main, l10n: zh), P.startRunPauseHint,
             "t('projects.startRunPauseHint', { main })"),
        ]
        for (what, sentence, chinese, key, call) in sentences {
            XCTAssertTrue(sentence.contains(main), "\(what) does not name the branch at this end")
            XCTAssertTrue(chinese.contains(main), "\(what) does not name the branch in Chinese")
            XCTAssertEqual(sentence, en.t(key, ["main": .text(main)]), what)
            XCTAssertEqual(chinese, zh.t(key, ["main": .text(main)]), what)
            assertSays(web, call, in: "\(Self.words) (\(what))")
        }
        XCTAssertEqual(RunSettings.lineMain(main), "Directly into Qzbranch")
        XCTAssertEqual(RunSettings.lineMain(main, l10n: zh), "直接合入 Qzbranch")
        XCTAssertEqual(RunSettings.pauseHint(main, l10n: zh), "停止新任务、唤醒以及向 Qzbranch 的合并。运行中的任务会继续完成。")
        // The lock sentence under Main branch, with and without its time.
        assertSays(web, "? t('projects.startRunMainBranchLockedSince', { since, main })", in: Self.words)
        assertSays(web, ": t('projects.startRunMainBranchLocked', { main });", in: Self.words)
        XCTAssertEqual(RunSettings.mainBranchLocked(since: Self.since, main: main),
                       "This project started integrating Qzsince, so the line it lands on and its main branch can no "
                       + "longer change. Merge it into Qzbranch, or give up the branch, to start another.")
        XCTAssertEqual(RunSettings.mainBranchLocked(since: nil, main: main, l10n: zh),
                       "此项目已开始集成，因此合入位置和主分支都不能再更改。要另起一条线，请将其合并到 Qzbranch，或放弃该分支。")
    }

    // MARK: what the card opens on, and what a press sends

    func testTheStartCardOpensOnTheMainBranchByTheWebsOrder() throws {
        let web = try flat(Self.words)
        // This project's own choice, the last choice for its repository, the suggestion, main.
        for part in ["(standing?.upstreamChosenAt ? standing.upstreamRef : null)",
                     "?? standing?.lastMainBranch?.branch", "?? suggested,"] {
            assertSays(web, part, in: Self.words)
        }
        let card = try flat(Self.card)
        // Offered for Agent-First landingPolicy requests (Target / `Lands into`), or for legacy
        // requests where the request names a line and the read says the project has a repository
        // (a legacy request with no line has no main branch row, P-M2) …
        assertSays(card, """
            upstream: lp
                  ? startMainBranch(lp.upstreamRef ?? settings.upstreamRef, standing)
                  : (settings.line && standing?.repository ? startMainBranch(settings.upstreamRef, standing) : null),
            """, in: Self.card)
        // … sent as a full ref whenever the card offered one …
        assertSays(card, "...(draft.upstream ? { upstreamRef: mainBranchRef(draft.upstream) } : {}),", in: Self.card)
        // … and the owner's own Start… keeps the branch the project stands on.
        assertSays(card, "...(view.upstreamRef ? { upstreamRef: mainBranchRef(view.upstreamRef) } : {}),",
                   in: Self.card)
        // The row: drawn only with a branch to name, under Tasks land on and over Merge check, saying
        // where its branch came from while it is the last choice for the repository.
        assertSays(card, "{draft.upstream !== null ? (", in: Self.card)
        assertSays(card, "{lastMainBranch && draft.upstream === lastMainBranch.branch ? (", in: Self.card)
        assertSays(card, "{runLastChoiceFor(lastMainBranch.repository, t)}", in: Self.card)
        let order = ["<span>{t('projects.startRunTasksLandOn')}</span>", "<span>{t('projects.startRunMainBranch')}</span>"]
        let at = order.map { card.range(of: $0)?.lowerBound }
        XCTAssertFalse(at.contains(nil), "the web card lost one of \(order)")
        XCTAssertEqual(at.compactMap { $0 }, at.compactMap { $0 }.sorted(), "Main branch sits under Tasks land on")
        // Every sentence on the card names the branch on it, or main for a project with no repository.
        assertSays(card, "const main = draft.upstream ?? DEFAULT_MAIN_BRANCH;", in: Self.card)
    }

    // MARK: the picker

    func testThePickerListsAndTakesWhatTheWebsSelectDoes() throws {
        let select = try flat(Self.select)
        // Reported branches, the remembered one and the current one, each once, in that order …
        assertSays(select, "[...new Set([...(branches?.names ?? []), ...(remembered ? [remembered] : []), value])]",
                   in: Self.select)
        // … a typed name nobody reported offered as itself, when it looks like a branch name …
        assertSays(select, "typed && !names.includes(typed) && BRANCH_NAME.test(typed)", in: Self.select)
        assertSays(select, "label: runUseBranch(typed, t)", in: Self.select)
        // … by git's rule, near enough, which `RunSettings.takesBranchName` spells out.
        assertSays(select, "const BRANCH_NAME = /^(?![-/])(?!.*\\.\\.)(?!.*\\/$)(?!.*\\.lock$)[^\\s~^:?*[\\\\]+$/u;",
                   in: Self.select)
        // The head, the tag and the foot: the catalog's keys, the same ones `RunSettings` reads.
        assertSays(select, "{branches ? runBranchesIn(branches.workspaceName, t) : t('projects.startRunTypeABranch')}",
                   in: Self.select)
        assertSays(select, "{option.value === remembered ? <span className=\"main-branch-tag\">{t('projects.startRunLastChosen')}</span> : null}",
                   in: Self.select)
        assertSays(select, "{t('projects.startRunMainBranchHint')}", in: Self.select)
        XCTAssertEqual(OrbitL10n.Projects.startRunTypeABranch, "projects.startRunTypeABranch")
        XCTAssertEqual(OrbitL10n.Projects.startRunLastChosen, "projects.startRunLastChosen")
        XCTAssertEqual(OrbitL10n.Projects.startRunMainBranchHint, "projects.startRunMainBranchHint")
        XCTAssertEqual(RunSettings.branchesHead(nil), RunSettings.typeABranch)
        // And in Simplified Chinese, from the same keys.
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(RunSettings.branchesHead(nil, l10n: zh), RunSettings.Words(zh).typeABranch)
        XCTAssertNotEqual(RunSettings.Words(zh).typeABranch, RunSettings.typeABranch)
        XCTAssertNotEqual(RunSettings.Words(zh).lastChosen, RunSettings.lastChosen)
        XCTAssertNotEqual(RunSettings.Words(zh).mainBranchHint, RunSettings.mainBranchHint)
        XCTAssertTrue(RunSettings.useBranch("Qzbranch", l10n: zh).contains("Qzbranch"))
        XCTAssertNotEqual(RunSettings.useBranch("Qzbranch", l10n: zh), RunSettings.useBranch("Qzbranch"))
    }

    // MARK: How it runs

    func testHowItRunsShowsWritesAndLocksTheMainBranchAsTheWebBlockDoes() throws {
        let block = try flat(Self.block)
        // The branch it stands on: before binding, the one binding gives it; none without a repository.
        assertSays(block, "return view.repository ? mainBranchName(view.upstreamRef ?? view.lastMainBranch?.branch) : null;",
                   in: Self.block)
        // Written only while it can move, and only when it moves, as a full ref.
        assertSays(block, "...(!view.locked && draft.upstream !== null && draft.upstream !== storedUpstream(view)",
                   in: Self.block)
        assertSays(block, "? { upstreamRef: mainBranchRef(draft.upstream) }", in: Self.block)
        // What it says under the row: what it decides and that it is the repository's next default, or
        // once locked, why — and the line's own lock sentence only where there is no such row.
        assertSays(block, "? runMainBranchLocked(view.startedAt ? cardAgo(view.startedAt, now, t) : null, main, t)",
                   in: Self.block)
        assertSays(block, ": `${t('projects.startRunMainBranchHint')} ${runMainBranchRemembers(repository, t)}`}",
                   in: Self.block)
        XCTAssertEqual(
            RunSettings.mainBranchNote(ProjectIntegrationView(upstreamRef: "master", repository: "Qzrepo"), since: nil),
            "\(RunSettings.mainBranchHint) \(RunSettings.mainBranchRemembers("Qzrepo"))")
        assertSays(block, "{view.locked && repository === null ? (", in: Self.block)
        assertSays(block, "{repository !== null && draft.upstream !== null ? (", in: Self.block)
        // Under Tasks land on, over Coordinator.
        let order = ["{t('projects.startRunTasksLandOn')}</div>", "{t('projects.startRunMainBranch')}</div>",
                     "{t('projects.startRunCoordinator')}</div>"]
        let at = order.map { block.range(of: $0)?.lowerBound }
        XCTAssertFalse(at.contains(nil), "the web block lost one of \(order)")
        XCTAssertEqual(at.compactMap { $0 }, at.compactMap { $0 }.sorted())
        // Every sentence of the block names the branch being chosen; Pause the one the project stands on.
        assertSays(block, "const main = draft.upstream ?? DEFAULT_MAIN_BRANCH;", in: Self.block)
        assertSays(block, "runPauseHint(stored.upstream ?? DEFAULT_MAIN_BRANCH, t)", in: Self.block)
        assertSays(block, "{runLineMain(main, t)}", in: Self.block)
        assertSays(block, "{runLineMainHint(main, t)}", in: Self.block)
    }
}
