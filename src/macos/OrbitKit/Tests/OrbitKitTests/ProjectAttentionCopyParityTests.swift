import Foundation
import XCTest
@testable import OrbitKit

/// The projects index says the same words on both clients, and this is the tripwire that keeps it
/// so: `ProjectAttention.swift` is a port of `src/web/src/lib/projectAttention.ts`, and nothing in
/// either build notices a lane title or a chip re-worded at one end only.
///
/// A missing counterpart is a FAILURE, never an `XCTSkip`: a check that quietly opts out reports
/// green on exactly the day the thing it watches goes missing.
final class ProjectAttentionCopyParityTests: XCTestCase {

    private static let webSource = "src/web/src/lib/projectAttention.ts"

    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webSource).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.noRepo
    }

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        var description: String {
            "\(ProjectAttentionCopyParityTests.webSource) was not found above this test file. "
                + "OrbitKit's ProjectAttention is one half of a pair; if the web half moved, move "
                + "this check with it rather than deleting it."
        }
    }

    /// The web source with adjacent string literals joined and wrapped values pulled up, so a
    /// sentence is compared as words rather than as wherever the formatter broke the line.
    private func web() throws -> String {
        let source = try String(contentsOf: try repoRoot().appendingPathComponent(Self.webSource),
                                encoding: .utf8)
        return source
            .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "([=:])\\s*\\n\\s*(['`])", with: "$1 $2",
                                  options: .regularExpression)
    }

    private static let swiftSource = "src/macos/OrbitKit/Sources/OrbitKit/App/ProjectAttention.swift"

    private func swift() throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent(Self.swiftSource), encoding: .utf8)
    }

    /// Both ends draw each word from the same catalog key: the web names it `'projects.<key>'` and
    /// this end `OrbitL10n.Projects.<key>`.
    private func assertSharedKeys(_ keys: [String], web: String, swift: String,
                                  file: StaticString = #filePath, line: UInt = #line) {
        for key in keys {
            XCTAssertTrue(web.contains("'projects.\(key)'"), "\(Self.webSource) no longer says projects.\(key)",
                          file: file, line: line)
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "ProjectAttention.swift no longer says projects.\(key)",
                          file: file, line: line)
        }
    }

    func testLaneTitlesAndNotesAreTheWebsOwn() throws {
        let web = try web()
        let swift = try swift()
        let keys: [ProjectAttentionSection: (String, String)] = [
            .attention: ("projectAttentionNeeds", "projectAttentionNeedsNote"),
            .running: ("projectAttentionRunning", "projectAttentionRunningNote"),
            .ready: ("projectAttentionReady", "projectAttentionReadyNote"),
            .waiting: ("projectAttentionWaiting", "projectAttentionWaitingNote"),
            .definition: ("projectAttentionDefinition", "projectAttentionDefinitionNote"),
            .completed: ("projectAttentionCompleted", "projectAttentionCompletedNote"),
        ]
        let zh = OrbitL10n(.zhHans)
        for section in ProjectAttentionSection.allCases {
            let (title, note) = try XCTUnwrap(keys[section])
            XCTAssertTrue(web.contains("key: '\(section.rawValue)',\n    title: 'projects.\(title)',"),
                          "lane \(section.rawValue): the web no longer titles it projects.\(title)")
            XCTAssertTrue(web.contains("note: 'projects.\(note)',"),
                          "lane \(section.rawValue): the web's note is no longer projects.\(note)")
            assertSharedKeys([title, note], web: web, swift: swift)
            XCTAssertEqual(section.title(zh), zh.t("projects.\(title)"))
            XCTAssertEqual(section.note(zh), zh.t("projects.\(note)"))
            XCTAssertNotEqual(section.title(zh), section.title)
            XCTAssertNotEqual(section.note(zh), section.note)
        }
        XCTAssertEqual(ProjectAttentionSection.allCases.map(\.title),
                       ["Needs attention", "Running", "Ready", "Waiting", "Needs definition", "Completed"])
        XCTAssertEqual(ProjectAttentionSection.definition.note, "No tasks filed yet · title A–Z")
    }

    func testOwnerItemChipsAreTheWebsOwn() throws {
        let web = try web()
        let swift = try swift()
        func item(_ kind: OwnerItemKind, _ count: Int) -> ProjectListOwnerItem {
            ProjectListOwnerItem(kind: kind, count: count, oldestWaitingSince: "2026-01-01T00:00:00Z")
        }
        // The merge approval names the project's main branch, which the row carries (`mainBranch`).
        for (kind, key) in [("PROMOTION_APPROVAL: (_item, main, t) => t('projects.projectNeedsMergeApproval', { main })", "projectNeedsMergeApproval"),
                            ("COORDINATOR_QUESTION: (item, _main, t) => t('projects.projectNeedsAnswer', { count: item.count })", "projectNeedsAnswer"),
                            ("ESCALATED: (item, _main, t) => t('projects.projectNeedsEscalated', { count: String(item.count) })", "projectNeedsEscalated"),
                            ("FUSE_PAUSED: (_item, _main, t) => t('projects.projectFusePaused')", "projectFusePaused"),
                            ("LANDED_WITHOUT_CONFIRMATION: (_item, _main, t) => t('projects.projectNeedsLandedUnconfirmed')", "projectNeedsLandedUnconfirmed")] {
            XCTAssertTrue(web.contains(kind), "the web's chip drifted: \(kind)")
            assertSharedKeys([key], web: web, swift: swift)
        }
        XCTAssertTrue(web.contains("const says = OWNER_ITEM_SAYS[item.kind](item, mainBranchName(project.mainBranch), t);"),
                      "the chip no longer takes the main branch off the row")

        // English, as it always read.
        XCTAssertEqual(ProjectAttention.ownerItemSays(item(.promotionApproval, 1)), "Needs you · Approve merge to main")
        XCTAssertEqual(ProjectAttention.ownerItemSays(item(.promotionApproval, 1), main: "master"),
                       "Needs you · Approve merge to master")
        XCTAssertEqual(ProjectAttention.ownerItemSays(item(.fusePaused, 1)), "Paused · coordinator stopped itself")
        XCTAssertEqual(ProjectAttention.ownerItemSays(item(.landedWithoutConfirmation, 1)),
                       "Needs you · Landed without your confirmation")
        XCTAssertEqual(ProjectAttention.ownerItemSays(item(.escalated, 23)), "Needs you · 23 escalated to you")
        XCTAssertEqual(ProjectAttention.ownerItemSays(item(.coordinatorQuestion, 1)),
                       "Needs you · 1 question from coordinator")
        XCTAssertEqual(ProjectAttention.ownerItemSays(item(.coordinatorQuestion, 2)),
                       "Needs you · 2 questions from coordinator")

        // Simplified Chinese, from the same keys.
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ProjectAttention.ownerItemSays(item(.promotionApproval, 1), main: "master", l10n: zh),
                       zh.t(OrbitL10n.Projects.projectNeedsMergeApproval, ["main": "master"]))
        XCTAssertEqual(ProjectAttention.ownerItemSays(item(.coordinatorQuestion, 2), l10n: zh),
                       zh.t(OrbitL10n.Projects.projectNeedsAnswer, ["count": .number(2)]))
        XCTAssertEqual(ProjectAttention.ownerItemSays(item(.escalated, 23), l10n: zh),
                       zh.t(OrbitL10n.Projects.projectNeedsEscalated, ["count": .number(23)]))
        for kind in [OwnerItemKind.promotionApproval, .coordinatorQuestion, .escalated, .fusePaused, .landedWithoutConfirmation] {
            XCTAssertNotEqual(ProjectAttention.ownerItemSays(item(kind, 2), l10n: zh), ProjectAttention.ownerItemSays(item(kind, 2)))
        }
    }

    /// The fifth thing a row can wait on the owner for: its coordinator asking to start the project.
    /// Its reason is keyed and ranked the web's way, and it says the web's words — the same two the
    /// coordinator's session row says (`READY_TO_START` in `lib/projectStart.ts`).
    func testTheStartRequestChipIsTheWebsOwn() throws {
        let web = try web()
        XCTAssertTrue(web.contains("| '\(ProjectAttentionReason.readyToStart.rawValue)'"),
                      "the web no longer has a reason keyed \(ProjectAttentionReason.readyToStart.rawValue)")
        XCTAssertTrue(web.contains("'\(ProjectAttentionReason.readyToStart.rawValue)': 1,"),
                      "the web no longer ranks a start request in the owner tier")
        XCTAssertTrue(web.contains("const readyToStartSays = (t: TranslateFn = englishT) => t('projects.projectNeedsStart');"),
                      "the start request's chip drifted from the web's")
        assertSharedKeys(["projectNeedsStart"], web: web, swift: try swift())
        XCTAssertEqual(ProjectAttention.readyToStartSays, "Needs you · \(StartProject.readyToStart)")
        XCTAssertTrue(web.contains("text: [readyToStartSays(t), age].filter(Boolean).join(' · ')"),
                      "the chip says how long the request has waited, as the four do")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ProjectAttention.readyToStartSays(zh), zh.t(OrbitL10n.Projects.projectNeedsStart))
        XCTAssertNotEqual(ProjectAttention.readyToStartSays(zh), ProjectAttention.readyToStartSays)
    }

    /// The sixth: its coordinator asking to record the project done (criterion 2: "the projects list
    /// says Ready to close"). Keyed, ranked, worded and counted the browser's way since its fix
    /// 1f85c0afe — and held to the shared read model too, which documents the row as saying exactly
    /// this, built from the session row's own word (`READY_TO_CLOSE` in `lib/projectDone.ts`).
    func testTheDoneRequestChipIsTheReadModelsOwnWords() throws {
        let shared = try String(contentsOf: try repoRoot().appendingPathComponent("src/shared/src/project-progress.ts"),
                                encoding: .utf8)
            .replacingOccurrences(of: "\\s*\\n\\s*\\*\\s*", with: " ", options: .regularExpression)
        XCTAssertTrue(shared.contains("doneRequest?: { waitingSince: Instant } | null;"),
                      "the index no longer carries the done request")
        XCTAssertTrue(shared.contains("row names it as waiting on the owner (\"\(ProjectAttention.readyToCloseSays)\")"),
                      "the read model no longer says the row names it \(ProjectAttention.readyToCloseSays.debugDescription)")
        let web = try web()
        XCTAssertTrue(web.contains("text: [readyToStartSays(t), age].filter(Boolean).join(' · ')"),
                      "a request's chip no longer says how long it has waited")
        XCTAssertEqual(ProjectAttention.readyToCloseSays, "Needs you · \(ProjectDone.readyToClose)")
        XCTAssertNotEqual(ProjectAttentionReason.doneRequest.rawValue, ProjectAttentionReason.readyToClose.rawValue,
                          "the settled-but-unasked chip is the web's ready-to-close; the request is not it")
        XCTAssertTrue(web.contains("| '\(ProjectAttentionReason.readyToClose.rawValue)';"))
        // The browser's own: the reason, its tier, its words and its age.
        XCTAssertTrue(web.contains("| '\(ProjectAttentionReason.doneRequest.rawValue)'"),
                      "the web no longer has a reason keyed \(ProjectAttentionReason.doneRequest.rawValue)")
        XCTAssertTrue(web.contains("'\(ProjectAttentionReason.doneRequest.rawValue)': 1,"),
                      "the web no longer ranks a done request in the owner tier")
        XCTAssertTrue(web.contains("const readyToCloseSays = (t: TranslateFn = englishT) => t('projects.projectNeedsClose');"),
                      "the done request's chip drifted from the web's")
        assertSharedKeys(["projectNeedsClose"], web: web, swift: try swift())
        XCTAssertTrue(web.contains("text: [readyToCloseSays(t), age].filter(Boolean).join(' · ')"),
                      "the chip says how long the request has waited, as the start request's does")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ProjectAttention.readyToCloseSays(zh), zh.t(OrbitL10n.Projects.projectNeedsClose))
        XCTAssertNotEqual(ProjectAttention.readyToCloseSays(zh), ProjectAttention.readyToCloseSays)
        // Who leads when several wait: the longest, and on a tie the four, then the start, then this.
        XCTAssertTrue(web.contains("['ready-to-start', startRequestOf(project)],\n    ['done-request', doneRequestOf(project)],"),
                      "the order a tie is settled in drifted")
        XCTAssertTrue(web.contains("if (request && (!lead || byInstantAsc(request.waitingSince, lead.since) < 0)) {"))
        // The drawer and sidebar count it, and order by its wait.
        XCTAssertTrue(web.contains("+ (waitingDoneRequest(project) ? 1 : 0);"), "the sidebar no longer counts it")
        XCTAssertTrue(web.contains("waitingDoneRequest(project)?.waitingSince,"), "the sidebar no longer orders by it")
    }

    /// A done project's row on the index says who recorded it — the owner with the gaps accepted,
    /// or Orbit — in `doneProvenance`'s words, where the web's row says it.
    func testADoneProjectsRowSaysWhoRecordedIt() throws {
        let page = try String(contentsOf: try repoRoot().appendingPathComponent("src/web/src/pages/ProjectsPage.tsx"),
                              encoding: .utf8)
        XCTAssertTrue(page.contains("{p.status === 'DONE' ? (\n                        <span className=\"project-row-done-provenance\">{doneProvenance(p, t, decidedBy)}</span>"),
                      "the web's projects list no longer says who recorded a done project")
        let words = try String(contentsOf: try repoRoot().appendingPathComponent("src/web/src/lib/projectDone.ts"),
                               encoding: .utf8)
        XCTAssertTrue(words.contains("return `${doneRecordedBy(t, decidedBy(project.doneById))} · ${t('projects.doneCountGapsAccepted', { count: String(n) })}`;"))
        XCTAssertTrue(words.contains("return t('projects.doneProjectRecordedByOrbit');"))
        let gaps = [AcceptedGap(criterionKey: "a"), AcceptedGap(criterionKey: "b")]
        XCTAssertEqual(ProjectSummary(id: "p", title: "t", status: .done, doneBy: .owner, acceptedGaps: gaps).doneProvenance,
                       "recorded by you · 2 gaps accepted")
        XCTAssertEqual(ProjectSummary(id: "p", title: "t", status: .done, doneBy: .derived).doneProvenance,
                       "recorded by Orbit")
        XCTAssertNil(ProjectSummary(id: "p", title: "t", status: .open, doneBy: .owner).doneProvenance,
                     "an open project's row says nothing of who recorded it")
    }

    func testCoordinatorAndBlockerWordsAreTheWebsOwn() throws {
        let web = try web()
        let swift = try swift()
        let phrases: [(String, String)] = [
            ("INTEGRATION_CONFLICT", "projectLeadConflict"),
            ("INTEGRATION_CHECK_FAILED", "projectLeadCheckFailed"),
            ("INTEGRATION_ERROR", "projectLeadIntegrationError"),
            ("TASK_FAILED", "projectLeadTaskFailed"),
            ("DELIVERY_REVIEW", "projectLeadDeliveryReview"),
            ("LANDING_UNOBSERVED", "projectLeadUnobserved"),
        ]
        for (kind, key) in phrases {
            XCTAssertTrue(web.contains("\(kind): 'projects.\(key)',"), "coordinator phrase for \(kind) drifted")
        }
        assertSharedKeys(phrases.map(\.1) + [
            "projectCoordinator", "projectAutoRemediation", "projectCoordinatorOwned", "projectBlockerCount",
            "projectNeedYou", "projectSeverityCritical", "projectSeverityWarning", "projectSeverityInfo",
            "projectSettledStillOpen", "projectQuietRunning", "projectQuietReady",
        ], web: web, swift: swift)
        for literal in ["CRITICAL: 'projects.projectSeverityCritical'", "WARNING: 'projects.projectSeverityWarning'",
                        "INFO: 'projects.projectSeverityInfo'", "t('common.needsYou'),",
                        "t('projects.projectQuietRunning', { days: String(days) })",
                        "t('projects.projectQuietReady', { days: String(days) })",
                        "`<${t('sessions.ownerRequestSpanDays', { count: String(1) })}`",
                        "`<${t('sessions.ownerRequestSpanMinutes', { count: String(1) })}`"] {
            XCTAssertTrue(web.contains(literal), "the web no longer says \(literal)")
        }
        for literal in ["OrbitL10n.Common.needsYou", "OrbitL10n.Sessions.ownerRequestSpanDays",
                        "OrbitL10n.Sessions.ownerRequestSpanMinutes", "OrbitL10n.Sessions.ownerRequestSpanHours"] {
            XCTAssertTrue(swift.contains(literal), "ProjectAttention.swift no longer says \(literal)")
        }
    }

    /// A chip renders in Simplified Chinese from the same keys, and still in English by default.
    func testAChipRendersInEitherLanguage() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let since = RelativeTime.isoString(from: now.addingTimeInterval(-3 * 86_400))
        let project = ProjectSummary(
            id: "p", title: "t", status: .open, taskCount: 3,
            attention: ProjectListAttention(userBlockers: 2, maxSeverity: .critical, attentionSinceAt: since))
        let english = try XCTUnwrap(ProjectAttention.chip(of: project, now: now))
        XCTAssertEqual(english.text, "Needs you · Critical · 3d · 2 blockers")
        let zh = OrbitL10n(.zhHans)
        let chinese = try XCTUnwrap(ProjectAttention.chip(of: project, now: now, l10n: zh))
        XCTAssertEqual(chinese.text, [zh.t(OrbitL10n.Common.needsYou), zh.t(OrbitL10n.Projects.projectSeverityCritical),
                                      zh.t(OrbitL10n.Sessions.ownerRequestSpanDays, ["count": .number(3)]),
                                      zh.t(OrbitL10n.Projects.projectBlockerCount, ["count": .number(2)])].joined(separator: " · "))
        XCTAssertNotEqual(chinese.text, english.text)
    }
}
