import Foundation
import XCTest
@testable import OrbitKit

/// The Brief draws exactly what `src/shared/src/projects-brief.fixture.json` says for every case, as
/// the web's and Android's tests of the same file do (contract §13.9). A missing fixture is a
/// failure, never a skip.
final class ProjectsBriefParityTests: XCTestCase {
    private static let fixturePath = "src/shared/src/projects-brief.fixture.json"

    private struct Fixture: Decodable {
        struct Case: Decodable {
            let `case`: String
            let covers: [String]
            let input: BriefInput
        }
        struct Order: Decodable { let kinds: [String] }
        struct Limits: Decodable {
            let perProjectRows: Int
            let groupRows: Int
            let quietMs: Int64
        }
        let rules: [String: String]
        let order: Order
        let limits: Limits
        let cases: [Case]
    }

    private func fixtureData() throws -> Data {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(Self.fixturePath)
            if FileManager.default.fileExists(atPath: candidate.path) { return try Data(contentsOf: candidate) }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(Self.fixturePath) was not found above this test file")
        throw CocoaError(.fileNoSuchFile)
    }

    // MARK: the view in the fixture's own JSON shape, so it compares with `expect` key for key

    private func json(_ target: BriefTarget?) -> Any {
        switch target {
        case .none: return NSNull()
        case .projectPage(let projectId, let anchor):
            return ["surface": "PROJECT_PAGE", "projectId": projectId, "anchor": anchor]
        case .coordinator(let projectId, let intent):
            return ["surface": "COORDINATOR", "projectId": projectId, "intent": intent as Any? ?? NSNull()]
        }
    }

    private func json(_ row: BriefRow) -> [String: Any] {
        [
            "kind": row.kind.rawValue, "projectId": row.projectId, "itemId": row.itemId,
            "kindLabel": row.kindLabel, "question": row.question, "context": row.context,
            "more": row.more as Any? ?? NSNull(), "moreCount": row.moreCount,
            "button": row.button, "buttonCompact": row.buttonCompact, "target": json(row.target),
            "secondary": row.secondary as Any? ?? NSNull(), "secondaryTarget": json(row.secondaryTarget),
        ]
    }

    private func json(_ view: BriefView) -> NSDictionary {
        let groups: [[String: Any]] = view.groups.map { g in
            ["group": g.group.rawValue, "title": g.title, "note": g.note, "count": g.count,
             "rows": g.rows.map(json), "showAll": g.showAll as Any? ?? NSNull()]
        }
        let chips: Any = view.chips.map { chips in
            chips.map { ["kind": $0.kind?.rawValue ?? "ALL", "label": $0.label] }
        } ?? NSNull()
        let banner: Any = view.banner.map { ["text": $0.text, "action": $0.action] } ?? NSNull()
        let rest: Any = view.rest.map {
            ["movedToday": $0.movedToday as Any? ?? NSNull(), "quiet": $0.quiet as Any? ?? NSNull()]
        } ?? NSNull()
        return [
            "state": view.state.rawValue, "stale": view.stale, "banner": banner, "headline": view.headline,
            "subline": view.subline as Any? ?? NSNull(), "chips": chips, "groups": groups, "rest": rest,
            "closing": view.closing, "checked": view.checked,
        ] as NSDictionary
    }

    // MARK: tests

    func testEveryCaseDrawsWhatTheFixtureSays() throws {
        let data = try fixtureData()
        let fixture = try JSONDecoder().decode(Fixture.self, from: data)
        let raw = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let expects = try XCTUnwrap(raw["cases"] as? [[String: Any]]).map { $0["expect"] as! NSDictionary }
        XCTAssertGreaterThan(fixture.cases.count, 0)
        for (c, expect) in zip(fixture.cases, expects) {
            let drawn = json(ProjectsBrief.view(c.input))
            XCTAssertEqual(drawn, expect, c.case)
            if drawn != expect {
                // Name the first key that differs, so a failure says where to look.
                for key in (expect.allKeys as? [String] ?? []).sorted() {
                    let mine = drawn[key] as AnyObject?, theirs = expect[key] as AnyObject?
                    if (mine as? NSObject)?.isEqual(theirs) != true {
                        XCTFail("\(c.case): \(key) drew \(String(describing: mine)), expected \(String(describing: theirs))")
                        break
                    }
                }
            }
        }
    }

    /// Every rule the fixture names is covered by at least one case, and the fixture's order and
    /// limits are the ones this port draws with.
    func testTheFixturesRulesOrderAndLimitsAreThisPorts() throws {
        let fixture = try JSONDecoder().decode(Fixture.self, from: try fixtureData())
        let covered = Set(fixture.cases.flatMap(\.covers))
        for rule in fixture.rules.keys {
            XCTAssertTrue(covered.contains(rule), "no case covers \(rule)")
        }
        XCTAssertEqual(fixture.order.kinds, ProjectsBrief.kindOrder.map(\.rawValue))
        XCTAssertEqual(fixture.limits.perProjectRows, ProjectsBrief.perProjectRows)
        XCTAssertEqual(fixture.limits.groupRows, ProjectsBrief.groupRowLimit)
        XCTAssertEqual(fixture.limits.quietMs, ProjectsBrief.quietMs)
    }

    /// Show all and "+N more" expand to one row per item, oldest first, with nothing counted on any.
    /// A phone-width row draws severity beside the kind label, so its context must not repeat it.
    func testCompactContextDropsTheSeverityTheLabelCarries() {
        for (raw, word) in [("CRITICAL", "Critical"), ("WARNING", "Warning"), ("INFO", "Info")] {
            let project = BriefProject(
                id: "p", title: "Alpha", lastActivityAt: nil, hasCoordinator: false,
                items: [BriefItem(kind: .blocker, id: "b", waitingSince: "2026-01-01T00:00:00Z",
                                  text: "Do it", severity: raw)])
            let row = ProjectsBrief.rowsUncapped([project], group: .underWay, now: "2026-01-01T02:00:00Z")[0]
            XCTAssertEqual(row.severity, word)
            XCTAssertTrue(row.context.contains(word))
            XCTAssertEqual(ProjectsBrief.compactContext(row), "Alpha · 2h")
        }
        let question = BriefProject(
            id: "p", title: "Alpha", lastActivityAt: nil, hasCoordinator: false,
            items: [BriefItem(kind: .escalated, id: "e", waitingSince: "2026-01-01T00:00:00Z", text: "t")])
        let row = ProjectsBrief.rowsUncapped([question], group: .underWay, now: "2026-01-01T02:00:00Z")[0]
        XCTAssertEqual(ProjectsBrief.compactContext(row), row.context)
    }

    func testUncappedRowsAreEveryItemOldestFirst() throws {
        let fixture = try JSONDecoder().decode(Fixture.self, from: try fixtureData())
        let input = try XCTUnwrap(fixture.cases.first).input
        let all = ProjectsBrief.rowsUncapped(input.projects, group: .underWay, now: input.now)
        XCTAssertEqual(all.count, input.projects.flatMap(\.items).filter { $0.kind != .startRequest }.count)
        XCTAssertTrue(all.allSatisfy { $0.more == nil && $0.moreCount == 0 })
        let items = input.projects.flatMap(\.items)
        let waits = all.compactMap { row in ProjectsBrief.instant(items.first { $0.id == row.itemId }?.waitingSince) }
        XCTAssertEqual(waits, waits.sorted())
    }

    /// The reads become rows: owner items from open items (not the coordinator's), the requests, and
    /// only the USER's open blockers, each waiting since it became the owner's.
    func testTheReadsBecomeItems() throws {
        let summary = try JSONDecoder().decode(ProjectSummary.self, from: Data("""
        {"id":"p1","title":"Proj","status":"OPEN","createdAt":"2026-12-01T00:00:00.000Z","taskCount":8,
         "buckets":{},"lastActivityAt":"2026-12-16T10:00:00.000Z","mainBranch":"trunk",
         "coordinatorActivity":{"working":false,"lastTurnAt":"2026-12-16T12:00:00.000Z"},
         "attention":{"userBlockers":1,"ownerItems":[{"kind":"COORDINATOR_QUESTION","count":1,"oldestWaitingSince":"2026-12-15T00:00:00.000Z"}],
                      "startRequest":{"waitingSince":"2026-12-14T00:00:00.000Z"}}}
        """.utf8))
        XCTAssertTrue(ProjectsBrief.needsOpenItems(summary))
        XCTAssertTrue(ProjectsBrief.needsBlockers(summary))

        // Before the per-project reads land, the list row's own counts stand in.
        let early = ProjectsBrief.project(summary, openItems: nil, blockers: nil)
        XCTAssertEqual(early.items.map(\.kind), [.blocker, .coordinatorQuestion, .startRequest])
        XCTAssertEqual(early.lastActivityAt, "2026-12-16T12:00:00.000Z")
        XCTAssertTrue(early.hasCoordinator)
        XCTAssertEqual(early.mainBranch, "trunk")

        let blockers = [
            ProjectBlocker(id: "b1", kind: "X", owner: "USER", severity: "WARNING", requiredAction: "Do it",
                           firstSeenAt: "2026-12-10T00:00:00.000Z", escalatedAt: "2026-12-12T00:00:00.000Z"),
            ProjectBlocker(id: "b2", kind: "X", owner: "COORDINATOR", requiredAction: "Not yours"),
        ]
        let project = ProjectsBrief.project(summary, openItems: ProjectOpenItemsView(), blockers: blockers)
        XCTAssertEqual(project.items.count, 1)
        XCTAssertEqual(project.items.first?.waitingSince, "2026-12-12T00:00:00.000Z")
        XCTAssertEqual(project.items.first?.text, "Do it")
        XCTAssertEqual(project.items.first?.severity, "WARNING")
    }

    /// `projects-brief-candidate.fixture.json`: a merge approval counts its candidate's tasks only when
    /// the open-items read served that candidate, the same answer the web and Android give.
    func testAMergeApprovalCountsItsCandidatesTasksOnlyWhenTheCandidateIsItsOwn() throws {
        let path = "src/shared/src/projects-brief-candidate.fixture.json"
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var found: URL?
        for _ in 0..<12 where found == nil {
            let candidate = dir.appendingPathComponent(path)
            if FileManager.default.fileExists(atPath: candidate.path) { found = candidate }
            dir = dir.deletingLastPathComponent()
        }
        let url = try XCTUnwrap(found, "\(path) was not found above this test file")
        let raw = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let now = try XCTUnwrap(raw["now"] as? String)
        let cases = try XCTUnwrap(raw["cases"] as? [[String: Any]])
        XCTAssertEqual(cases.count, 5)
        let summary = try JSONDecoder().decode(ProjectSummary.self, from: Data("""
        {"id":"p1","title":"Launch","status":"OPEN","createdAt":"2026-12-01T00:00:00.000Z","buckets":{}}
        """.utf8))
        for c in cases {
            let name = c["case"] as? String ?? ""
            let openItems = try JSONDecoder().decode(ProjectOpenItemsView.self,
                                                     from: JSONSerialization.data(withJSONObject: c["openItems"]!))
            let project = ProjectsBrief.project(summary, openItems: openItems, blockers: nil)
            XCTAssertEqual(project.items.count, 1, name)
            let item = try XCTUnwrap(project.items.first, name)
            let expect = try XCTUnwrap(c["expect"] as? [String: Any], name)
            XCTAssertEqual(item.taskCount, expect["taskCount"] as? Int, name)
            XCTAssertEqual(ProjectsBrief.context(item, title: project.title, now: now), expect["context"] as? String, name)
        }
    }

    func testBriefLocalizesInZhHans() throws {
        let fixture = try JSONDecoder().decode(Fixture.self, from: try fixtureData())
        let board = try XCTUnwrap(fixture.cases.first)
        let view = ProjectsBrief.view(board.input, l10n: OrbitL10n(.zhHans))
        XCTAssertTrue(view.headline.contains("需要你处理"))
        XCTAssertEqual(view.groups.map(\.title), ["已在推进的工作", "尚未开始"])
        XCTAssertEqual(view.groups.first?.rows.first?.kindLabel, "阻塞")
        XCTAssertEqual(view.groups.first?.rows.first?.button, "打开阻塞 ›")
        XCTAssertEqual(view.groups.first?.rows.first?.secondary, "回复协调者")
        XCTAssertEqual(view.closing, "没有其他项目需要你处理。")
        XCTAssertEqual(view.checked, "40 秒前检查")
    }
}
