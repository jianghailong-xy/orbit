import XCTest
@testable import OrbitKit

/// The start card's decisions as one system (docs/design/start-card-system.md): the layout a review
/// surface of a given width takes (section 3), how zone C draws the plan (section 4), and the one
/// row each setting gets in How it runs (section 5). The board's two plans are the fixtures: the
/// 7-task "Runner disconnects keep their work" and the 21-task "Orbit Cloud sandboxes v1".
final class StartCardSystemTests: XCTestCase {

    // MARK: fixtures

    /// The board's small plan: T1 and T6 ready, two side by side on four levels, T7 last.
    static func sevenTasks(edges: [(String, String)] = [("t1", "t2"), ("t1", "t3"), ("t6", "t3"), ("t2", "t4"),
                                                         ("t3", "t5"), ("t4", "t7"), ("t5", "t7")]) -> ProjectDependencyGraph {
        let titles: [(String, String)] = [("t1", "T1 · Pin today's reap-then-reconnect behaviour"),
                      ("t6", "T6 · Document why managed runners keep reclaim"),
                      ("t2", "T2 · Keep the spool on a revived session"),
                      ("t3", "T3 · Conversations survive runner silence"),
                      ("t4", "T4 · Retry on the same session"),
                      ("t5", "T5 · Released signal and WIP commit"),
                      ("t7", "T7 · End-to-end walk: cut a real runner's link")]
        let ready: Set<String> = ["t1", "t6"]
        var marks: [ProjectGraphMark] = []
        for (id, title) in titles {
            let state: String = ready.contains(id) ? "READY" : "BLOCKED"
            marks.append(ProjectGraphMark.task(id: id, title: title, status: "OPEN", workState: state,
                                               completionCriterion: "EVIDENCE_JUDGMENT", autoRunWhenReady: true))
        }
        let links: [ProjectGraphEdge] = edges.map { ProjectGraphEdge(sourceMarkId: $0.0, targetMarkId: $0.1) }
        return ProjectDependencyGraph(marks: marks, edges: links)
    }

    /// The board's big plan: T0 first, then up to four side by side, eleven levels deep.
    static func twentyOneTasks() -> ProjectDependencyGraph {
        let levels: [[String]] = [["T0"], ["T3", "T2", "T1"], ["T8", "T7", "T9", "T4"], ["T10", "T6", "T5"],
                                  ["T12", "T11"], ["T15", "T13", "T17"], ["T14"], ["T16"], ["T18"], ["T19"], ["T20"]]
        var edges: [ProjectGraphEdge] = []
        for (at, level) in levels.enumerated() where at > 0 {
            for (n, id) in level.enumerated() {
                let above = levels[at - 1]
                edges.append(ProjectGraphEdge(sourceMarkId: above[n % above.count], targetMarkId: id))
            }
        }
        var marks: [ProjectGraphMark] = []
        for id in levels.joined() {
            let ready: String = id == "T0" ? "READY" : "BLOCKED"
            let owner: Bool = id == "T19" || id == "T20"
            let criterion: String = owner ? "OWNER_CONFIRMED" : "EVIDENCE_JUDGMENT"
            marks.append(ProjectGraphMark.task(id: id, title: "\(id) · Sandbox work item \(id.dropFirst())",
                                               status: "OPEN", workState: ready,
                                               completionCriterion: criterion, autoRunWhenReady: true))
        }
        return ProjectDependencyGraph(marks: marks, edges: edges)
    }

    /// A plan seven side by side (1276 pt) under one first task, then one last: wider than either iPad plan
    /// column at the fit scale.
    static func sevenWide() -> ProjectDependencyGraph {
        let middle = (1...7).map { "w\($0)" }
        var marks: [ProjectGraphMark] = [.task(id: "w0", title: "W0 · First", status: "OPEN", workState: "READY",
                                                completionCriterion: "EVIDENCE_JUDGMENT", autoRunWhenReady: true)]
        var edges: [ProjectGraphEdge] = []
        for id in middle + ["w8"] {
            marks.append(.task(id: id, title: "\(id.uppercased()) · Work item", status: "OPEN", workState: "BLOCKED",
                               completionCriterion: "EVIDENCE_JUDGMENT", autoRunWhenReady: true))
        }
        for id in middle {
            edges.append(ProjectGraphEdge(sourceMarkId: "w0", targetMarkId: id))
            edges.append(ProjectGraphEdge(sourceMarkId: id, targetMarkId: "w8"))
        }
        return ProjectDependencyGraph(marks: marks, edges: edges)
    }

    /// The plan area of the iPhone review: an iPhone 17 Pro's 402 pt less the sheet's and the plan
    /// panel's padding.
    static let phonePlanWidth = 402.0 - 2 * 16 - 2 * 10

    private func drawing(_ outcome: StartPlanOutcome) -> StartPlanDrawing? {
        switch outcome {
        case .fitted(let d), .pannable(let d), .preview(let d): return d
        case .list: return nil
        }
    }

    // MARK: section 3, the layout by the surface's own width

    func testTheLayoutIsChosenByTheSurfaceWidthWithTheBoundariesOnTheLargerSide() {
        XCTAssertEqual(StartProject.reviewLayout(width: 390), .compact)
        XCTAssertEqual(StartProject.reviewLayout(width: 402), .compact)
        XCTAssertEqual(StartProject.reviewLayout(width: 719.5), .compact)
        XCTAssertEqual(StartProject.reviewLayout(width: 720), .regular, "720 belongs to regular")
        XCTAssertEqual(StartProject.reviewLayout(width: 834), .regular)
        XCTAssertEqual(StartProject.reviewLayout(width: 1099), .regular)
        XCTAssertEqual(StartProject.reviewLayout(width: 1100), .wide, "1100 belongs to wide")
        XCTAssertEqual(StartProject.reviewLayout(width: 1320), .wide)
        // A phone in landscape is still a phone-sized sheet surface below 720.
        XCTAssertEqual(StartProject.reviewLayout(width: 640), .compact)
    }

    // MARK: section 8, iPadOS: the sheet's size, and the layout its measured width takes

    /// An iPad's window in each orientation (13-inch, 11-inch, mini), and the layout the review takes
    /// in the sheet sized over it: regular in portrait, wide in landscape — decided by the sheet's
    /// width, so a window without the room is regular whatever way the device is held.
    func testAnIPadSheetIsRegularInPortraitAndWideInLandscapeByItsOwnWidth() throws {
        let cases: [(String, Double, Double, StartReviewLayout)] = [
            ("13-inch portrait", 1032, 1376, .regular), ("13-inch landscape", 1376, 1032, .wide),
            ("11-inch portrait", 834, 1210, .regular), ("11-inch landscape", 1210, 834, .wide),
            ("Air 11-inch landscape", 1180, 820, .wide),
            // A mini in landscape has no room for 1100 beside its margins: regular, held sideways.
            ("mini landscape", 1133, 744, .regular),
        ]
        for (name, width, height, layout) in cases {
            let sheet = try XCTUnwrap(StartProject.reviewSheetSize(windowWidth: width, windowHeight: height), name)
            XCTAssertEqual(StartProject.reviewLayout(width: sheet.width), layout, name)
            XCTAssertLessThanOrEqual(sheet.width, width - 2 * StartProject.reviewSheetMargin, "\(name) keeps its margins")
            XCTAssertEqual(sheet.height, height - 2 * StartProject.reviewSheetMargin, name)
        }
        // Page-style grows to the web dialog's 1320 and no further; form-style stays at 820.
        XCTAssertEqual(StartProject.reviewSheetSize(windowWidth: 1376, windowHeight: 1032)?.width, 1320)
        XCTAssertEqual(StartProject.reviewSheetSize(windowWidth: 1032, windowHeight: 1376)?.width, 820)
        XCTAssertEqual(StartProject.reviewSheetSize(windowWidth: 834, windowHeight: 1210)?.width, 786)
        // The boundary is the sheet's: a window whose room is exactly 1100 is wide, a point less regular.
        XCTAssertEqual(StartProject.reviewSheetSize(windowWidth: 1148, windowHeight: 800)?.width, 1100)
        XCTAssertEqual(StartProject.reviewLayout(width: StartProject.reviewSheetSize(windowWidth: 1147, windowHeight: 800)!.width),
                       .regular)
        // Too narrow for a regular sheet (a mini in portrait, a narrow split): the system's own sheet.
        XCTAssertNil(StartProject.reviewSheetSize(windowWidth: 744, windowHeight: 1133))
        XCTAssertNil(StartProject.reviewSheetSize(windowWidth: 507, windowHeight: 1032))
    }

    /// What the plan column of each iPad sheet draws: the 7-task plan whole in both; the 21-task plan
    /// (four side by side, 736 pt) whole too, since both columns fit it at 0.7 or better — the width
    /// decides, not the count — and a plan seven side by side pans in the wide column and is previewed
    /// in the regular one.
    func testTheIPadPlanColumnsDrawTheBoardsPlansByTheirWidth() {
        let wideColumn = StartProject.reviewPlanColumn - 2 * 16
        let portraitColumn = StartProject.reviewFormSheetWidth - 2 * 16 - 2 * 10
        for (width, layout) in [(wideColumn, StartReviewLayout.wide), (portraitColumn, .regular)] {
            guard case .fitted = StartProject.planOutcome(Self.sevenTasks(), planWidth: width, layout: layout)
            else { return XCTFail("the 7-task plan is drawn whole in \(layout)") }
            guard case .fitted = StartProject.planOutcome(Self.twentyOneTasks(), planWidth: width, layout: layout)
            else { return XCTFail("the 21-task plan fits \(width) pt at 0.7 or better in \(layout)") }
        }
        guard case .pannable = StartProject.planOutcome(Self.sevenWide(), planWidth: wideColumn, layout: .wide)
        else { return XCTFail("seven side by side pans in the wide column") }
        guard case .preview = StartProject.planOutcome(Self.sevenWide(), planWidth: portraitColumn, layout: .regular)
        else { return XCTFail("and is previewed in the regular one") }
    }

    func testThePannableChipSaysHowToSeeTheWholePlanUntilItIsZoomedOut() {
        XCTAssertEqual(StartProject.pannableChip("21 tasks · 1 ready to run", zoom: 0.75),
                       "21 tasks · 1 ready to run · zoom out for the whole plan")
        XCTAssertEqual(StartProject.pannableChip("21 tasks · 1 ready to run", zoom: 0.5), "21 tasks · 1 ready to run")
    }

    // MARK: section 4, the plan rule

    func testASevenTaskPlanIsDrawnWholeOnAPhoneAndNeverAboveNaturalSize() throws {
        let outcome = StartProject.planOutcome(Self.sevenTasks(), planWidth: Self.phonePlanWidth, layout: .compact)
        guard case .fitted(let d) = outcome else { return XCTFail("expected fitted, got \(outcome)") }
        XCTAssertGreaterThanOrEqual(d.scale, StartProject.planGraphMinFit)
        XCTAssertLessThanOrEqual(d.layout.width * d.scale, Self.phonePlanWidth + 0.001, "the whole width fits")
        XCTAssertEqual(d.layout.direction, .topToBottom)
        XCTAssertEqual(d.layout.placements.count, 7)
        XCTAssertEqual(d.origin.y, 0, "a fitted plan starts at its top")
        XCTAssertEqual(d.origin.x, (Self.phonePlanWidth - d.layout.width * d.scale) / 2, accuracy: 0.001,
                       "and is centred across")
        // A wide area draws it at natural size, never enlarged.
        guard case .fitted(let natural) = StartProject.planOutcome(Self.sevenTasks(), planWidth: 2000, layout: .wide)
        else { return XCTFail("a wide area fits it too") }
        XCTAssertEqual(natural.scale, 1)
    }

    /// The same seven tasks three side by side (T5 after T1 alone, T6 straight to T7) need more than
    /// a phone's plan area at the fit scale: at 172 pt a card, three of them shrink below 0.7 — the
    /// rule previews it rather than drawing titles too small to read.
    func testThreeSideBySideIsTooWideForAPhoneAndIsPreviewed() {
        let wide = Self.sevenTasks(edges: [("t1", "t2"), ("t1", "t3"), ("t2", "t4"), ("t3", "t4"), ("t1", "t5"),
                                           ("t4", "t7"), ("t5", "t7"), ("t6", "t7")])
        guard case .preview = StartProject.planOutcome(wide, planWidth: Self.phonePlanWidth, layout: .compact)
        else { return XCTFail("three side by side does not fit a phone at 0.7") }
        guard case .fitted = StartProject.planOutcome(wide, planWidth: 900 - 2 * 16, layout: .regular)
        else { return XCTFail("and is drawn whole at regular width") }
    }

    func testATwentyOneTaskPlanIsAFixedHeightPreviewAtItsFrontierInOneColumn() throws {
        for layout in [StartReviewLayout.compact, .regular] {
            let outcome = StartProject.planOutcome(Self.twentyOneTasks(), planWidth: Self.phonePlanWidth, layout: layout)
            guard case .preview(let d) = outcome else { return XCTFail("expected preview in \(layout), got \(outcome)") }
            XCTAssertEqual(d.scale, StartProject.planGraphReadableScale)
            XCTAssertGreaterThan(d.layout.height * d.scale, StartProject.planPreviewHeight,
                                 "the preview shows a window of a taller plan")
            // The frontier (T0, the one ready task) is inside the 260 pt window, near its top, and
            // across the middle of the area.
            let frontier = try XCTUnwrap(StartProject.planFrontier(d.layout))
            let top = d.origin.y + frontier.y * d.scale
            XCTAssertGreaterThanOrEqual(top, 0)
            XCTAssertLessThanOrEqual(top + frontier.height * d.scale, StartProject.planPreviewHeight)
            XCTAssertLessThanOrEqual(top, 12.001)
            let mid = d.origin.x + frontier.midX * d.scale
            XCTAssertEqual(mid, Self.phonePlanWidth / 2, accuracy: 1)
            // Held so the drawing never leaves empty area beside it.
            XCTAssertLessThanOrEqual(d.origin.x, 0)
            XCTAssertGreaterThanOrEqual(d.origin.x + d.layout.width * d.scale, Self.phonePlanWidth - 0.001)
        }
    }

    /// Which outcome is the width's to say, not the task count's: four side by side (736 pt) fit the
    /// wide layout's 680 pt column whole, and a column too narrow for them pans rather than previews.
    func testTheWideLayoutPansTheBigPlanInsteadOfPreviewingIt() {
        let column = StartProject.reviewPlanColumn - 28
        guard case .fitted = StartProject.planOutcome(Self.twentyOneTasks(), planWidth: column, layout: .wide)
        else { return XCTFail("four side by side fit the wide plan column at 0.7 or better") }
        let outcome = StartProject.planOutcome(Self.twentyOneTasks(), planWidth: 480, layout: .wide)
        guard case .pannable(let d) = outcome else { return XCTFail("expected pannable, got \(outcome)") }
        XCTAssertEqual(d.scale, StartProject.planGraphReadableScale)
    }

    func testTheFrontierIsTheFirstUnfinishedMarkOrTheLastOne() throws {
        let fitted = try XCTUnwrap(drawing(StartProject.planOutcome(Self.sevenTasks(), planWidth: 2000, layout: .wide)))
        let first = try XCTUnwrap(StartProject.planFrontier(fitted.layout))
        let top = fitted.layout.placements.map(\.box.y).min()
        XCTAssertEqual(first.y, top, "an unstarted plan's frontier is on its first rank")
        let done = ProjectDependencyGraph(
            marks: [.task(id: "a", title: "A · one", status: "DONE"), .task(id: "b", title: "B · two", status: "DONE")],
            edges: [ProjectGraphEdge(sourceMarkId: "a", targetMarkId: "b")])
        let settled = try XCTUnwrap(drawing(StartProject.planOutcome(done, planWidth: 2000, layout: .wide)))
        let last = try XCTUnwrap(StartProject.planFrontier(settled.layout))
        XCTAssertEqual(last.y, settled.layout.placements.map(\.box.y).max(), "a finished plan points at its end")
    }

    /// The list is chosen only when there is no graph to draw — never for a big plan or a small screen.
    func testTheListIsOnlyForAPlanWithNoDrawableGraph() {
        XCTAssertEqual(StartProject.planOutcome(nil, planWidth: Self.phonePlanWidth, layout: .compact), .list,
                       "no graph read (an older server)")
        let big = Self.twentyOneTasks()
        XCTAssertEqual(StartProject.planOutcome(ProjectDependencyGraph(marks: big.marks, edges: big.edges, truncated: true),
                                                planWidth: Self.phonePlanWidth, layout: .compact), .list,
                       "a truncated read")
        let folded = ProjectDependencyGraph(marks: [
            ProjectGraphMark(kind: .motif, id: "motif-1", title: "900 more", taskCount: 900),
        ], edges: [], taskCount: 900)
        XCTAssertEqual(StartProject.planOutcome(folded, planWidth: Self.phonePlanWidth, layout: .compact), .list,
                       "a folded read")
        XCTAssertEqual(StartProject.planOutcome(ProjectDependencyGraph(), planWidth: Self.phonePlanWidth, layout: .compact),
                       .list, "nothing to draw")
        XCTAssertEqual(StartProject.planOutcome(big, planWidth: 0, layout: .compact), .list, "not measured yet")
        // A small screen alone never lists a plan it can draw.
        XCTAssertNotEqual(StartProject.planOutcome(big, planWidth: 200, layout: .compact), .list)
    }

    // MARK: section 5, one row per setting

    private func draft(line: IntegrationLine = .projectBranch, upstream: String? = "main", delivery: DeliveryMode? = nil,
                       landing: String = "", merge: String = "", count: Int = 3) -> StartSettingsDraft {
        StartSettingsDraft(line: line, upstream: upstream, maxConcurrentTasks: count,
                           mergeCheckCommand: merge, deliveryMode: delivery, landingCheckCommand: landing)
    }

    func testAProjectBranchRequestDrawsTheBoardsRowsInOrder() {
        let rows = StartProject.settingRows(draft())
        XCTAssertEqual(rows.map(\.name), ["Tasks land on", "Main branch", "At most"])
        XCTAssertEqual(rows.map(\.value), ["A project branch", "main", "3 tasks at a time"])
        let set = StartProject.settingRows(draft(landing: "  make fast ", merge: "bash scripts/merge-check.sh", count: 1))
        XCTAssertEqual(set.map(\.value), ["A project branch", "main", "1 task at a time"])
    }

    func testDeliveryIsARowOnlyOnAMainLine() {
        let main = StartProject.settingRows(draft(line: .main, upstream: "trunk", delivery: .platform))
        XCTAssertEqual(main.map(\.key), [.line, .delivery, .mainBranch, .atMost])
        XCTAssertEqual(main.map(\.value), ["Directly into trunk", "Orbit lands it", "trunk",
                                            "3 tasks at a time"])
        XCTAssertEqual(StartProject.settingRows(draft(line: .main, delivery: .agentPush))[1].value, "The agent pushes it")
        // On a project branch the choice is not offered, so there is no row for it.
        XCTAssertFalse(StartProject.settingRows(draft(delivery: .platform)).contains { $0.key == .delivery })
        // A read that offers no choice has no row on main either.
        XCTAssertFalse(StartProject.settingRows(draft(line: .main)).contains { $0.key == .delivery })
    }

    func testAProjectWithNoRepositoryHasNoMainBranchRow() {
        XCTAssertEqual(StartProject.settingRows(draft(upstream: nil)).map(\.key),
                       [.line, .atMost])
    }

    /// Ruling D1: a request with no line draws its one sentence in place of the line.
    func testARequestWithNoLineKeepsOnlyAtMost() {
        var pending = draft(delivery: .platform)
        pending.linePending = true
        XCTAssertEqual(StartProject.settingRows(pending).map(\.key), [.atMost])
    }

    /// A folder that is not a git repository: whatever the request suggested about landing is neither
    /// drawn nor sent, and How it runs says why.
    func testAFolderThatIsNotAGitRepositoryHasNothingAboutLanding() throws {
        let view = try JSONDecoder().decode(ProjectIntegrationView.self, from: Data(
            #"{"line":null,"locked":false,"integratingCount":0,"queuedCount":0,"mergeCheckOnTip":"UNKNOWN","deliveryMode":"PLATFORM","folderNotGit":true}"#.utf8))
        XCTAssertTrue(view.folderNotGit)
        let settings = ProjectStartSettings(line: .main, upstreamRef: "refs/heads/release", automatic: true,
                                            maxConcurrentTasks: 4)
        let draft = StartSettingsDraft(settings, standing: view)
        XCTAssertTrue(draft.linePending)
        XCTAssertEqual(StartProject.settingRows(draft).map(\.key), [.atMost])
        XCTAssertEqual(draft.maxConcurrentTasks, 4)
        let body = StartProject.body(request: ProjectStartRequest(settings: settings, why: "", criteriaDigest: "d"),
                                     draft: draft, requestId: nil)
        XCTAssertNil(body.line)
        XCTAssertNil(body.upstreamRef)
        XCTAssertNil(body.deliveryMode)
        XCTAssertNil(body.landingPolicy)

        let summary = RunSettings.summary(view, projectID: "p", maxConcurrentTasks: 4)
        XCTAssertEqual(summary.title, "Not a git repository")
        XCTAssertTrue(summary.line.contains("the agents commit and push in each one themselves"))
        XCTAssertEqual(RunSettings.pauseFootnote(pausedAt: nil, now: Date(), folderNotGit: true),
                       "Stops new tasks and wake-ups. Running tasks finish.")
        // The receipt of a start there says only how many run at once.
        let recorded = ProjectStartSettings.parse(.object(["maxConcurrentTasks": .int(4), "folderNotGit": .bool(true)]))
        XCTAssertEqual(recorded.map { RunSettings.line($0) }, "4 tasks at a time")
        // A server that predates the field says nothing, and nothing is hidden.
        let old = try JSONDecoder().decode(ProjectIntegrationView.self, from: Data(#"{"line":"MAIN"}"#.utf8))
        XCTAssertFalse(old.folderNotGit)
    }
}
