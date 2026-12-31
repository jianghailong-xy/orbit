import Foundation
import XCTest
@testable import OrbitKit

/// The Share panel, and the ⋯ menus that open it, say what the web says (docs/share-links-design.md
/// §8). `SharePanel` and `ShareMarkdown` are ports of `ShareModal.tsx`, `lib/shareLinks.ts`, the
/// task panel's and the project header's ⋯ menus and their Copy as Markdown, and nothing in either
/// build notices a word changed at one end only — so every word the panel and the menus draw is
/// looked up in the web source it came from.
///
/// Byte for byte, with one kind of exception: a button or a menu item takes the platform's title
/// case where the contract spells it so for the apps (`Copy link` → `Copy Link`), and `Share Link…`,
/// which hands the link to the system share sheet the web does not have, is pinned to the contract
/// instead. A missing counterpart is a FAILURE, never an `XCTSkip`.
final class SharePanelCopyParityTests: XCTestCase {

    private static let modal = "src/web/src/components/ShareModal.tsx"
    private static let lib = "src/web/src/lib/shareLinks.ts"
    private static let taskPanel = "src/web/src/components/TaskDetailPanel.tsx"
    private static let projectControls = "src/web/src/components/ProjectShareControls.tsx"
    private static let outcome = "src/web/src/lib/taskOutcome.ts"
    private static let statusPill = "src/web/src/components/TaskStatusPill.tsx"
    private static let taskPage = "src/web/src/pages/TaskDetailPage.tsx"
    private static let runnerSlots = "src/web/src/lib/runnerSlots.ts"
    private static let contract = "docs/share-links-design.md"

    private enum ParityError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            switch self {
            case .missing(let file):
                return "\(file) was not found above this test file. The Share panel is one half of a pair; "
                    + "if the web half moved, move this check with it rather than deleting it."
            }
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.missing(relative)
    }

    private func assertSays(_ web: String, _ literal: String, in file: String,
                            file testFile: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(web.contains(literal), "\(file) no longer says \(literal)", file: testFile, line: line)
    }

    /// The platform's title case for a button or a menu item: every word capitalised but a short
    /// article, conjunction or preposition after the first — "Copy link" → "Copy Link", while
    /// "Copy as Markdown" is already it.
    private func titleCased(_ label: String) -> String {
        let minor: Set<String> = ["a", "an", "the", "and", "but", "or", "for", "nor", "as", "at", "by", "in",
                                  "of", "on", "to", "with"]
        return label.split(separator: " ", omittingEmptySubsequences: false).enumerated().map { index, word in
            if index > 0 && minor.contains(word.lowercased()) { return String(word) }
            return word.prefix(1).uppercased() + word.dropFirst()
        }.joined(separator: " ")
    }

    /// The part of `text` from `start` up to (not including) `end`, or to its end.
    private func slice(_ text: String, from start: String, to end: String?) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        guard let end, let upper = text.range(of: end, range: lower.upperBound..<text.endIndex) else {
            return String(text[lower.lowerBound...])
        }
        return String(text[lower.lowerBound..<upper.lowerBound])
    }

    /// The row objects of a kind's `layers: [...]`, in order: each from its `{` to its `},`.
    private func rows(in block: String) throws -> [String] {
        try slice(block, from: "layers: [", to: nil)
            .components(separatedBy: "\n      {\n").dropFirst()
            .map { $0.components(separatedBy: "\n      },").first ?? $0 }
    }

    /// A row object's `name: '…'`.
    private func name(of row: String) -> String? {
        guard let start = row.range(of: "name: '"),
              let end = row.range(of: "'", range: start.upperBound..<row.endIndex) else { return nil }
        return String(row[start.upperBound..<end.lowerBound])
    }

    /// The last non-blank line of a JSX slice — the words an element closes on.
    private func lastWords(_ text: String) -> String? {
        text.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.last
    }

    /// The one line of `text` that contains `needle`.
    private func line(in text: String, containing needle: String) -> String? {
        text.split(separator: "\n").first { $0.contains(needle) }.map(String.init)
    }

    // MARK: the panel

    func testTheTitleAndWhatAVisitorCanDoAreTheDialogsForEachKind() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let web = try source(Self.modal)
        let pairs: [(ShareRootKind, String, String)] = [
            (.session, OrbitL10n.Settings.shareTitleSession, OrbitL10n.Settings.sharePublicDetailSession),
            (.task, OrbitL10n.Settings.shareTitleTask, OrbitL10n.Settings.sharePublicDetailOther),
            (.project, OrbitL10n.Settings.shareTitleProject, OrbitL10n.Settings.sharePublicDetailOther),
            (.wiki, OrbitL10n.Settings.shareTitleWiki, OrbitL10n.Settings.sharePublicDetailOther),
            (.ask, OrbitL10n.Settings.shareTitleAsk, OrbitL10n.Settings.sharePublicDetailSession),
        ]
        for (kind, titleKey, detailKey) in pairs {
            assertSays(web, "titleKey: '\(titleKey)'", in: Self.modal)
            assertSays(web, "publicDetailKey: '\(detailKey)'", in: Self.modal)
            XCTAssertEqual(en.t(titleKey), SharePanelCopy.title(kind))
            XCTAssertEqual(en.t(detailKey), SharePanelCopy.publicDetail(kind))
            XCTAssertFalse(zh.t(titleKey).isEmpty)
            XCTAssertFalse(zh.t(detailKey).isEmpty)
        }
    }

    func testAccessSaysWhatTheDialogSays() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let web = try source(Self.modal)
        for (key, value) in [
            (OrbitL10n.Settings.shareAccess, SharePanelCopy.access),
            (OrbitL10n.Settings.shareOnlyYou, SharePanelCopy.onlyYou),
            (OrbitL10n.Settings.shareOnlyYouDetail, SharePanelCopy.onlyYouDetail),
            (OrbitL10n.Settings.shareAnyoneWithLink, SharePanelCopy.anyoneWithTheLink),
            (OrbitL10n.Settings.shareAnyoneWithLinkDetail, SharePanelCopy.anyoneWithTheLinkDetail),
            (OrbitL10n.Settings.sharePrivateDetail, SharePanelCopy.privateDetail),
        ] {
            assertSays(web, "t('\(key)')", in: Self.modal)
            XCTAssertEqual(en.t(key), value)
            XCTAssertFalse(zh.t(key).isEmpty)
        }
        // The picker's two choices, Only you first, as the dialog's menu lists them.
        XCTAssertLessThan(try XCTUnwrap(web.range(of: "key: 'private'")).lowerBound,
                          try XCTUnwrap(web.range(of: "key: 'public'")).lowerBound)
        XCTAssertEqual(SharePanel.Access.allCases.map(\.label),
                       [SharePanelCopy.onlyYou, SharePanelCopy.anyoneWithTheLink])
        XCTAssertEqual(SharePanel.Access.allCases.map(\.detail),
                       [SharePanelCopy.onlyYouDetail, SharePanelCopy.anyoneWithTheLinkDetail])
    }

    func testAFailedReadSaysSoInTheDialogsWords() throws {
        let en = OrbitL10n(.en)
        let web = try source(Self.modal)
        assertSays(web, "{t('settings.shareCouldNotLoad')} {shareQ.error.message}", in: Self.modal)
        assertSays(web, "{t('common.retry')}", in: Self.modal)
        XCTAssertEqual(en.t(OrbitL10n.Settings.shareCouldNotLoad), SharePanelCopy.couldNotLoad)
        XCTAssertEqual(en.t(OrbitL10n.Common.retry), SharePanelCopy.retry)
    }

    func testTurningOffAsksInTheContractsWords() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let web = try source(Self.modal)
        for (key, value) in [
            (OrbitL10n.Settings.sharedLinksTurnOffTitle, SharePanelCopy.turnOffTitle),
            (OrbitL10n.Settings.sharedLinksTurnOffDetail, SharePanelCopy.turnOffDetail),
            (OrbitL10n.Settings.sharedLinksTurnOff, SharePanelCopy.turnOff),
            (OrbitL10n.Common.cancel, SharePanelCopy.cancel),
        ] {
            assertSays(web, "'\(key)'", in: Self.modal)
            XCTAssertEqual(en.t(key), value)
            XCTAssertFalse(zh.t(key).isEmpty)
        }
        let contract = try source(Self.contract)
        assertSays(contract, "`\(SharePanelCopy.turnOffTitle)` / `\(SharePanelCopy.turnOffDetail)`", in: Self.contract)
    }

    func testTheLinksPressesAreTheContractsAndCopiedIsTheDialogs() throws {
        let en = OrbitL10n(.en)
        let web = try source(Self.modal)
        assertSays(web, "t('settings.shareCopied')", in: Self.modal)
        assertSays(web, "t('common.done')", in: Self.modal)
        XCTAssertEqual(en.t(OrbitL10n.Settings.shareCopied), SharePanelCopy.copied)
        XCTAssertEqual(en.t(OrbitL10n.Common.done), SharePanelCopy.done)
        // The apps' panel, as the contract draws it: Access Picker → the link, Copy Link, Share Link….
        let contract = try source(Self.contract)
        let apps = try slice(contract, from: "- iOS/macOS：", to: "- 对话框的关闭确认")
        assertSays(apps, "链接、\(SharePanelCopy.copyLink)、\(SharePanelCopy.shareLink) → Includes", in: Self.contract)
        assertSays(apps, "改名为 `\(SharePanelCopy.copyLink)`，新增 `\(SharePanelCopy.share)`", in: Self.contract)
        XCTAssertEqual(SharePanelCopy.shareLink, titleCased("Share link…"))
    }

    func testEachKindsLayersAreTheDialogsInItsOrderWithItsWords() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let web = try source(Self.modal)
        let blocks: [(ShareRootKind, String)] = [
            (.session, try slice(web, from: "  SESSION: {", to: "  TASK: {")),
            (.task, try slice(web, from: "  TASK: {", to: "  PROJECT: {")),
            (.project, try slice(web, from: "  PROJECT: {", to: "  WIKI: {")),
            (.wiki, try slice(web, from: "  WIKI: {", to: "  ASK: {")),
            (.ask, try slice(web, from: "  ASK: {", to: "\n};")),
        ]
        XCTAssertEqual(blocks.map(\.0), ShareRootKind.allCases, "every kind's block, in the dialog's order")
        let everything = ShareCounts(messages: 2, toolCalls: 2, tasks: 2, comments: 2, files: 2, runs: 2, transcripts: 3,
                                     documents: 2, footnotes: 2)
        for (kind, block) in blocks {
            var panel = SharePanel(kind: kind)
            panel.loaded(ShareLinkRead(
                link: ShareLink(id: "l", kind: kind.linkKind, token: "t",
                                include: ShareInclude(taskPages: true, commentsAndFiles: true, conversations: true,
                                                      toolOutput: true, footnotes: true),
                                root: ShareRootSummary(id: "r")),
                counts: everything))
            let webRows = try rows(in: block)
            XCTAssertEqual(panel.layers.count, webRows.count, "\(kind)'s Includes count")
            for (row, webRow) in zip(panel.layers, webRows) {
                XCTAssertEqual(webRow.contains("layer: null"), row.layer == nil, "\(kind) \(row.name)")
                if let layer = row.layer { assertSays(webRow, "layer: '\(layer.rawValue)'", in: Self.modal) }
                XCTAssertEqual(webRow.contains("under: 'taskPages'"), row.isNested, "\(kind) \(row.name) nesting")
                XCTAssertEqual(webRow.contains("warn: true"), row.warns, "\(kind) \(row.name) risk")
            }
            XCTAssertEqual(panel.layers(l10n: zh).count, webRows.count)
        }
        for (key, args) in [
            (OrbitL10n.Settings.shareConversationsRisk, [:]),
            (OrbitL10n.Settings.shareFootnotesDetail, [:]),
            (OrbitL10n.Settings.shareLayerMessages, [:]),
            (OrbitL10n.Settings.shareLayerToolOutput, [:]),
            (OrbitL10n.Settings.shareLayerOverview, [:]),
            (OrbitL10n.Settings.shareLayerTaskPages, [:]),
            (OrbitL10n.Settings.shareLayerCommentsFiles, [:]),
            (OrbitL10n.Settings.shareLayerConversations, [:]),
            (OrbitL10n.Settings.shareLayerDocuments, [:]),
            (OrbitL10n.Settings.shareLayerFootnotes, [:]),
            (OrbitL10n.Settings.shareCountRuns, ["count": .number(2)]),
            (OrbitL10n.Settings.shareCountRunsCoordinator, ["count": .number(2)]),
        ] as [(String, [String: OrbitL10n.Argument])] {
            assertSays(web, "'\(key)'", in: Self.modal)
            XCTAssertFalse(zh.t(key, args).isEmpty)
        }
        XCTAssertEqual(en.t(OrbitL10n.Settings.shareConversationsRisk), SharePanelCopy.conversationsRisk)
        let contract = try source(Self.contract)
        assertSays(contract, "`\(SharePanelCopy.conversationsRisk)`", in: Self.contract)
    }

    func testEachLayersCountIsTheDialogsCount() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let web = try source(Self.modal)
        assertSays(web, "t('settings.shareAlways')", in: Self.modal)
        XCTAssertEqual(en.t(OrbitL10n.Settings.shareAlways), SharePanelCopy.always)
        for key in [
            OrbitL10n.Settings.shareCountMessages,
            OrbitL10n.Settings.shareCountCalls,
            OrbitL10n.Settings.shareCountComments,
            OrbitL10n.Settings.shareCountFiles,
            OrbitL10n.Settings.shareCountTranscripts,
            OrbitL10n.Settings.shareCountTasks,
            OrbitL10n.Settings.shareCountDocuments,
            OrbitL10n.Settings.shareCountFootnotes,
        ] {
            assertSays(web, "'\(key)'", in: Self.modal)
            XCTAssertFalse(zh.t(key, ["count": .number(2)]).isEmpty)
        }
        XCTAssertEqual([SharePanelCopy.countOf(1, "call"), SharePanelCopy.countOf(0, "task"),
                        SharePanelCopy.countOf(29, "comment")], ["1 call", "0 tasks", "29 comments"])
    }

    func testIncludesUpdatesAndExpiresAreTheDialogsRows() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let web = try source(Self.modal)
        for (key, value) in [
            (OrbitL10n.Settings.shareIncludes, SharePanelCopy.includes),
            (OrbitL10n.Settings.shareUpdates, SharePanelCopy.updates),
            (OrbitL10n.Settings.shareLiveLine, SharePanelCopy.live),
            (OrbitL10n.Settings.shareExpires, SharePanelCopy.expires),
        ] {
            assertSays(web, "t('\(key)')", in: Self.modal)
            XCTAssertEqual(en.t(key), value)
            XCTAssertFalse(zh.t(key).isEmpty)
        }
        assertSays(web, "t('settings.shareUntilDate',", in: Self.modal)
        assertSays(web, "t('settings.shareStopsWorkingDate',", in: Self.modal)
        let contract = try source(Self.contract)
        assertSays(contract, "「\(SharePanelCopy.live)」", in: Self.contract)
    }

    func testExpiresOffersTheDialogsChoices() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let lib = try source(Self.lib)
        for (value, key, days) in [
            ("never", OrbitL10n.Settings.accessTokensExpiryNever, "null"),
            ("1", OrbitL10n.Settings.shareExpiry1Day, "1"),
            ("7", OrbitL10n.Settings.shareExpiry7Days, "7"),
            ("30", OrbitL10n.Settings.shareExpiry30Days, "30"),
        ] {
            assertSays(lib, "value: '\(value)', label: '\(en.t(key))', labelKey: '\(key)', days: \(days)", in: Self.lib)
            XCTAssertFalse(zh.t(key).isEmpty)
        }
        XCTAssertEqual(ShareExpiryChoice.all.map(\.label), [
            en.t(OrbitL10n.Settings.accessTokensExpiryNever),
            en.t(OrbitL10n.Settings.shareExpiry1Day),
            en.t(OrbitL10n.Settings.shareExpiry7Days),
            en.t(OrbitL10n.Settings.shareExpiry30Days),
        ])
        assertSays(lib, "formatUiDate(", in: Self.lib)

        // The panel's own renderings, against the dialog's templates.
        var panel = SharePanel(kind: .task)
        panel.loaded(ShareLinkRead(link: ShareLink(id: "l", kind: .task, token: "t",
                                                   expiresAt: "2026-10-02T12:00:00.000Z",
                                                   root: ShareRootSummary(id: "r"))))
        XCTAssertEqual(panel.untilLabel, "Until Oct 2")
        _ = panel.chooseExpiry("7", now: Date(timeIntervalSince1970: 1_790_337_600))
        XCTAssertEqual(panel.expiryHint, "Stops working Oct 2")
    }

    func testHowOftenItWasOpenedIsTheListsLine() throws {
        let lib = try source(Self.lib)
        for key in [
            OrbitL10n.Settings.shareNotOpenedYet,
            OrbitL10n.Settings.shareViewedCount,
            OrbitL10n.Settings.shareViewedCountLast,
        ] {
            assertSays(lib, "'\(key)'", in: Self.lib)
        }
        let now = Date(timeIntervalSince1970: 1_790_337_600)
        XCTAssertEqual(SharePanelCopy.viewsLine(viewCount: 14, lastViewedAt: "2026-09-25T10:00:00.000Z", now: now),
                       "Viewed 14 times · last 2h ago")
        XCTAssertEqual(SharePanelCopy.viewsLine(viewCount: 1, lastViewedAt: nil, now: now), "Viewed once")
    }

    // MARK: the ⋯ menus

    func testTheTaskAndProjectMenusOfferTheWebsThreeInItsOrder() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        // Each menu draws its words from the catalog; the task panel's are the share dialog's own
        // keys, the project header's its own: the English is one and the same, which is what this
        // client draws in both menus.
        let menus: [(file: String, copyLink: String, linkCopied: String, share: String, liveLink: String,
                     copyAsMarkdown: String, markdownCopied: String)] = [
            (Self.taskPanel, OrbitL10n.Settings.sharedLinksCopyLink, OrbitL10n.Settings.sharedLinksLinkCopied,
             OrbitL10n.Projects.taskShare, OrbitL10n.Settings.shareLiveLink, OrbitL10n.Settings.shareCopyAsMarkdown,
             OrbitL10n.Settings.shareMarkdownCopied),
            (Self.projectControls, OrbitL10n.Projects.projectCopyLinkAction, OrbitL10n.Projects.projectLinkCopied,
             OrbitL10n.Projects.projectShareEllipsis, OrbitL10n.Projects.projectLiveLink,
             OrbitL10n.Projects.projectCopyMarkdown, OrbitL10n.Projects.projectMarkdownCopied),
        ]
        for menu in menus {
            let file = menu.file
            let web = try source(file)
            let items = try slice(web, from: "key: 'copy-link'", to: "</Dropdown>")
            let order = ["key: 'copy-link'", "key: 'share'", "key: 'copy-markdown'"].map {
                items.range(of: $0)?.lowerBound
            }
            XCTAssertFalse(order.contains(nil), "\(file) lost one of Copy link, Share…, Copy as Markdown")
            XCTAssertEqual(order.compactMap { $0 }, order.compactMap { $0 }.sorted(), "\(file) reordered its menu")

            let copyLink = try slice(items, from: "key: 'copy-link'", to: "key: 'share'")
            assertSays(copyLink, "label: t('\(menu.copyLink)')", in: file)
            XCTAssertEqual(SharePanelCopy.copyLink, titleCased(en.t(menu.copyLink)), "the same words, as a menu item")
            // The web's copy can fail and says so; a native pasteboard write has no failure to report.
            assertSays(copyLink, "t('\(menu.linkCopied)')", in: file)
            XCTAssertEqual(SharePanelCopy.linkCopied, en.t(menu.linkCopied))

            let share = try slice(items, from: "key: 'share'", to: "key: 'copy-markdown'")
            assertSays(share, "{t('\(menu.share)')}<span className=\"scope-menu-value\">{t('\(menu.liveLink)')}</span>",
                       in: file)
            assertSays(share, "t('\(menu.share)')", in: file)
            XCTAssertEqual(SharePanelCopy.share, en.t(menu.share))
            XCTAssertEqual(SharePanelCopy.liveLink, en.t(menu.liveLink))

            let markdown = try slice(items, from: "key: 'copy-markdown'", to: nil)
            assertSays(markdown, "label: t('\(menu.copyAsMarkdown)')", in: file)
            XCTAssertEqual(SharePanelCopy.copyAsMarkdown, en.t(menu.copyAsMarkdown))
            XCTAssertEqual(SharePanelCopy.copyAsMarkdown, titleCased(SharePanelCopy.copyAsMarkdown))
            assertSays(web, "t('\(menu.markdownCopied)')", in: file)
            XCTAssertEqual(SharePanelCopy.markdownCopied, en.t(menu.markdownCopied))
        }
        // The keys this client draws, in Chinese.
        XCTAssertEqual(zh.t(OrbitL10n.Settings.sharedLinksCopyLinkTitle), "复制链接")
        XCTAssertEqual(zh.t(OrbitL10n.Settings.shareMenuAction), "分享…")
        XCTAssertEqual(zh.t(OrbitL10n.Settings.shareLiveLink), "公开链接")
        XCTAssertEqual(zh.t(OrbitL10n.Settings.shareCopyAsMarkdown), "复制为 Markdown")
        XCTAssertEqual(zh.t(OrbitL10n.Settings.sharedLinksLinkCopied), "链接已复制")
        XCTAssertEqual(zh.t(OrbitL10n.Settings.shareMarkdownCopied), "已复制 Markdown")
        // Without a link open, the menu says so in the Access picker's own words.
        XCTAssertEqual(SharePanel.menuStatus(ShareLinkRead(link: nil)), SharePanelCopy.onlyYou)
    }

    // MARK: Copy as Markdown

    func testATasksMarkdownIsWrittenInThePanelsWords() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let web = try source(Self.taskPanel)
        for phrase in ["`# ${task.title}`", "t('projects.taskMdStatus', { status })",
                       "t('projects.taskMdOutcome', { outcome: supersession })",
                       "t('projects.taskMdLink', { link })", "`## ${t('projects.taskAcceptanceTitle')}`",
                       "task.acceptanceCriteria?.trim() || t('projects.taskAcceptanceEmpty')",
                       "t('projects.taskMdCommand', { command: task.acceptanceCommand, code: String(task.acceptanceExpectedExitCode) })",
                       "`## ${t('sessions.approvalDagDependencies')}`", "t('projects.taskNoDependencies')",
                       "t('projects.taskMdNeeds', { title: need.title, status: taskOutcomeChip(need, t).label })",
                       "t('projects.taskMdUnblocks', { title: next.title, status: taskOutcomeChip(next, t).label })",
                       "`## ${t('projects.taskRuns')}`", "t('projects.taskNoRuns')",
                       "t('projects.taskMdRuns', { count: runs.length })",
                       // With the session facts the run's words are the state and its marks (web `sessionDisplayText`,
                       // Apple `SessionDisplay.written`), else the run state's label, as before.
                       "const runLabel = sessionDisplayText(s, t) ?? sessionStatusMeta(s, t).label;",
                       "`- ${runLabel} · ${fmt(s.createdAt, locales)}${s.workspace?.name ? ` · ${s.workspace.name}` : ''}`",
                       "t('projects.taskMdEarlier', { count: String(runs.length - MARKDOWN_RUNS) })",
                       "const MARKDOWN_RUNS = \(ShareMarkdown.listedRuns);",
                       "judged?.replace(' · ', ' ')", "month: 'short',"] {
            assertSays(web, phrase, in: Self.taskPanel)
        }
        // This client writes the same keys (`ShareMarkdown.task`), and they read so in both languages.
        let swift = try source("src/macos/OrbitKit/Sources/OrbitKit/App/ShareMarkdown.swift")
        for key in ["Projects.taskMdStatus", "Projects.taskMdOutcome", "Projects.taskMdLink",
                    "Projects.taskAcceptanceTitle", "Projects.taskAcceptanceEmpty", "Projects.taskMdCommand",
                    "Sessions.approvalDagDependencies", "Projects.taskNoDependencies", "Projects.taskMdNeeds",
                    "Projects.taskMdUnblocks", "Projects.taskRuns", "Projects.taskNoRuns", "Projects.taskMdRuns",
                    "Projects.taskMdEarlier"] {
            assertSays(swift, "OrbitL10n.\(key)", in: "ShareMarkdown.swift")
        }
        XCTAssertEqual(en.t(OrbitL10n.Projects.taskMdStatus, ["status": "Open"]), "**Status:** Open")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.taskMdStatus, ["status": "开启"]), "**状态：** 开启")
        XCTAssertEqual(en.t(OrbitL10n.Projects.taskMdCommand, ["command": "make test", "code": "0"]),
                       "Command: `make test` — done when it exits `0`")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.taskMdCommand, ["command": "make test", "code": "0"]),
                       "命令：`make test`，退出码为 `0` 时视为完成")
        XCTAssertEqual(en.t(OrbitL10n.Projects.taskMdRuns, ["count": 2]), "2 runs")
        XCTAssertEqual(en.t(OrbitL10n.Projects.taskMdRuns, ["count": 1]), "1 run")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.taskMdRuns, ["count": 2]), "2 次运行")
        XCTAssertEqual(en.t(OrbitL10n.Projects.taskMdEarlier, ["count": "3"]), "…and 3 earlier")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.taskMdEarlier, ["count": "3"]), "…以及更早的 3 次")

        // A run's state word: the web's key for it reads in English as this client's label.
        let states: [(String, String, SessionRunState)] = [
            ("RUNNING", OrbitL10n.Common.running, .running), ("SUCCEEDED", OrbitL10n.Sessions.displayFinished, .succeeded),
            ("FAILED", OrbitL10n.Common.statusFailed, .failed),
            ("AWAITING_INPUT", OrbitL10n.Sessions.displayAwaitingReply, .awaitingInput),
            ("INTERRUPTED", OrbitL10n.Sessions.displayInterrupted, .interrupted),
            ("ENDED", OrbitL10n.Sessions.displayEnded, .ended)]
        for (state, key, value) in states {
            assertSays(web, "\(state): { label: '\(key)'", in: Self.taskPanel)
            XCTAssertEqual(en.t(key), ShareMarkdown.runLabel(value))
        }
        assertSays(web, "QUEUED: { label: 'settings.runnerUpdatingQueued'", in: Self.taskPanel)
        assertSays(try source(Self.runnerSlots), "export const QUEUED_LABEL = enT('settings.runnerUpdatingQueued');",
                   in: Self.runnerSlots)
        XCTAssertEqual(en.t(OrbitL10n.Settings.runnerUpdatingQueued), ShareMarkdown.runLabel(.queued))
        assertSays(try source(Self.taskPage), "export const ACCEPTANCE_EMPTY = englishT('projects.taskAcceptanceEmpty');",
                   in: Self.taskPage)
        XCTAssertEqual(en.t(OrbitL10n.Projects.taskAcceptanceEmpty), ShareMarkdown.acceptanceEmpty)
        XCTAssertEqual(zh.t(OrbitL10n.Projects.taskAcceptanceEmpty), "未设置验收标准。")

        let outcome = try source(Self.outcome)
        let outcomes: [(String, String, String)] = [
            ("OPEN", OrbitL10n.Common.statusOpen, "开启"), ("IN_PROGRESS", OrbitL10n.Common.statusInProgress, "进行中"),
            ("DONE", OrbitL10n.Common.statusDone, "已完成"), ("FAILED", OrbitL10n.Common.statusFailed, "失败"),
            ("CANCELLED", OrbitL10n.Common.statusCancelled, "已取消")]
        for (status, key, chinese) in outcomes {
            assertSays(outcome, "\(status): { key: '\(key)'", in: Self.outcome)
            XCTAssertEqual(en.t(key), ShareMarkdown.outcomeLabel(status: status))
            XCTAssertEqual(ShareMarkdown.outcomeLabel(status: status, l10n: zh), chinese)
        }
        for (reason, key, chinese) in [("SUPERSEDED", OrbitL10n.Projects.taskOutcomeSuperseded, "已被取代"),
                                       ("ABANDONED", OrbitL10n.Projects.taskOutcomeAbandoned, "已放弃")] {
            assertSays(outcome, "\(reason): { key: '\(key)'", in: Self.outcome)
            XCTAssertEqual(en.t(key), ShareMarkdown.outcomeLabel(status: "CANCELLED", terminalReason: reason))
            XCTAssertEqual(ShareMarkdown.outcomeLabel(status: "CANCELLED", terminalReason: reason, l10n: zh), chinese)
        }
        for phrase in ["t('projects.taskSupersededDeleted')", "t('projects.taskSupersededLater')",
                       "t('projects.taskSupersededBy', { title: head.title })",
                       "t('projects.taskSupersededChain', { title: head.title, count: chain.length })",
                       "t('sessions.transcriptTasksReplaces', { title: replaced[0].title })",
                       "t('projects.taskReplacesAttempts', { count: replaced.length })"] {
            assertSays(outcome, phrase, in: Self.outcome)
        }
        for key in ["Projects.taskSupersededDeleted", "Projects.taskSupersededLater", "Projects.taskSupersededBy",
                    "Projects.taskSupersededChain", "Sessions.transcriptTasksReplaces", "Projects.taskReplacesAttempts"] {
            assertSays(swift, "OrbitL10n.\(key)", in: "ShareMarkdown.swift")
        }
        XCTAssertEqual(en.t(OrbitL10n.Projects.taskSupersededChain, ["title": "B", "count": 2]),
                       "Superseded — B is the live attempt, 2 replacements on")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.taskSupersededBy, ["title": "B"]), "已被“B”取代")
    }

    func testAProjectsMarkdownIsWrittenInTheProjectPagesWords() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let web = try source(Self.projectControls)
        let swift = try source("src/macos/OrbitKit/Sources/OrbitKit/App/ShareMarkdown.swift")
        for (status, key, chinese) in [(ProjectStatus.open, OrbitL10n.Common.statusOpen, "开启"),
                                       (.done, OrbitL10n.Common.statusCompleted, "已完成"),
                                       (.cancelled, OrbitL10n.Common.statusCancelled, "已取消")] {
            assertSays(web, "\(status.rawValue): '\(key)'", in: Self.projectControls)
            XCTAssertEqual(ShareMarkdown.projectStatusWord(status), en.t(key))
            XCTAssertEqual(ShareMarkdown.projectStatusWord(status, l10n: zh), chinese)
        }
        for (landing, key) in ShareMarkdown.landingKeys {
            assertSays(web, "'\(key)'", in: Self.projectControls)
            XCTAssertEqual(ShareMarkdown.landingWords(landing, main: "main"), en.t(key, ["main": "main"]))
        }
        assertSays(web, "if (landing === 'LANDED') return t('\(OrbitL10n.Projects.projectCopyOnMain)', { main });",
                   in: Self.projectControls)
        assertSays(web, "if (landing === 'ON_INTEGRATION_LINE') return t('\(OrbitL10n.Projects.projectCopyOnBranch)', { main });",
                   in: Self.projectControls)
        assertSays(web, "return landing === 'UNKNOWN' ? t('\(OrbitL10n.Projects.projectCopyNoReceipt)') : landing;",
                   in: Self.projectControls)
        XCTAssertEqual(ShareMarkdown.landingWords("ON_INTEGRATION_LINE", main: "main", l10n: zh), "已在项目分支 · 尚未进入 main")
        // The progress lanes, in the Work overview's order, and the words this client counts them in.
        let lanes: [(String, String, String)] = [
            ("done", OrbitL10n.Projects.projectCopyDone, "3 done"),
            ("running", OrbitL10n.Projects.projectCopyRunning, "3 running"),
            ("ready", OrbitL10n.Projects.projectCopyReady, "3 ready"),
            ("blocked", OrbitL10n.Projects.projectCopyWaiting, "3 waiting"),
            ("awaitingVerification", OrbitL10n.Projects.projectCopyAwaitingVerification, "3 awaiting verification"),
            ("failed", OrbitL10n.Projects.projectCopyFailed, "3 failed"),
            ("cancelled", OrbitL10n.Projects.projectCopyCancelled, "3 cancelled")]
        var lastLane = web.startIndex
        for (lane, key, english) in lanes {
            let entry = "{ key: '\(lane)', word: '\(key)' }"
            assertSays(web, entry, in: Self.projectControls)
            if let found = web.range(of: entry) {
                XCTAssertGreaterThan(found.lowerBound, lastLane, "\(lane) moved in the progress line")
                lastLane = found.lowerBound
            }
            assertSays(swift, "OrbitL10n.Projects.\(key.replacingOccurrences(of: "projects.", with: ""))",
                       in: "ShareMarkdown.swift")
            XCTAssertEqual(en.t(key, ["count": "3"]), english)
        }
        XCTAssertEqual(zh.t(OrbitL10n.Projects.projectCopyAwaitingVerification, ["count": "3"]), "3 个等待验证")
        for phrase in ["t('projects.projectTaskCount', { count: tasks })", "`# ${project.title}`",
                       "t('projects.projectCopyStatus', { status })", "t('projects.projectCopyLink', { link })",
                       "`## ${t('projects.projectGoal')}`", "t('projects.projectNoGoal')",
                       "`## ${t('projects.projectAcceptanceCriteria')}`", "t('projects.projectCopyNoCriteria')",
                       "` — ${t('projects.projectCopyMet')}", "` — ${t('projects.projectCopyNotMet')}`",
                       "`${criterion.ordinal}. ${criterion.text.trim()}${answer}`",
                       "`## ${t('projects.projectTasks')}`", "t('projects.projectNoTopLevelTasks')",
                       "t('projects.projectListSeparator')",
                       "`- ${task.title} — ${taskStatusLabel(task.status, task.workState === 'RUNNING', undefined, undefined, t)}`"] {
            assertSays(web, phrase, in: Self.projectControls)
        }
        for key in ["projectTaskCount", "projectCopyStatus", "projectCopyLink", "projectGoal", "projectNoGoal",
                    "projectAcceptanceCriteria", "projectCopyNoCriteria", "projectCopyMet", "projectCopyNotMet",
                    "projectTasks", "projectNoTopLevelTasks", "projectListSeparator"] {
            assertSays(swift, "OrbitL10n.Projects.\(key)", in: "ShareMarkdown.swift")
        }
        XCTAssertEqual(en.t(OrbitL10n.Projects.projectTaskCount, ["count": 1]), "1 task")
        XCTAssertEqual(en.t(OrbitL10n.Projects.projectTaskCount, ["count": 4]), "4 tasks")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.projectTaskCount, ["count": 4]), "4 个任务")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.projectCopyStatus, ["status": "开启"]), "**状态：** 开启")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.projectCopyNoCriteria), "此项目没有设置验收标准。")

        let pill = try source(Self.statusPill)
        let pills: [(String, String, String)] = [
            ("DONE", OrbitL10n.Common.statusDone, "已完成"), ("IN_PROGRESS", OrbitL10n.Common.statusInProgress, "进行中"),
            ("OPEN", OrbitL10n.Common.statusOpen, "开启"), ("FAILED", OrbitL10n.Common.statusFailed, "失败"),
            ("CANCELLED", OrbitL10n.Common.statusCancelled, "已取消")]
        for (status, key, chinese) in pills {
            let row = line(in: pill, containing: "  \(status): { cls: ") ?? ""
            assertSays(row, "key: '\(key)' }", in: Self.statusPill)
            XCTAssertEqual(ShareMarkdown.taskStatusLabel(status, running: false), en.t(key))
            XCTAssertEqual(ShareMarkdown.taskStatusLabel(status, running: false, l10n: zh), chinese)
        }
        assertSays(pill, "if (running) return t('\(OrbitL10n.Common.running)');", in: Self.statusPill)
        XCTAssertEqual(ShareMarkdown.taskStatusLabel("OPEN", running: true), en.t(OrbitL10n.Common.running))
        XCTAssertEqual(ShareMarkdown.taskStatusLabel("OPEN", running: true, l10n: zh), "运行中")
    }
}
