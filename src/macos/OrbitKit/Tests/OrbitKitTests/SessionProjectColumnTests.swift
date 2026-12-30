import Foundation
import XCTest
@testable import OrbitKit

/// The words of the iPad's right-hand project column (docs/mocks/ipad-right-sidebar, option A).
final class SessionProjectColumnTests: XCTestCase {
    private func session(title: String?, taskId: String? = nil, role: String? = nil) throws -> Session {
        var fields: [String: Any] = ["id": "S1", "status": "AWAITING_INPUT"]
        fields["title"] = title
        fields["taskId"] = taskId
        if let role {
            fields["projectMembership"] = ["projectId": "p1", "projectTitle": "Search index",
                                           "projectStatus": "OPEN", "role": role]
        }
        return try JSONDecoder().decode(Session.self, from: JSONSerialization.data(withJSONObject: fields))
    }

    func testTheProgressNamesRunningAndFailedOnlyWhileThereAreAny() {
        XCTAssertEqual(SessionProjectColumn.progress(.init(done: 45, failed: 1, total: 56), running: 0),
                       .init(done: "45 of 56 done", running: nil, failed: "1 failed"))
        XCTAssertEqual(SessionProjectColumn.progress(.init(done: 1, failed: 0, total: 9), running: 2),
                       .init(done: "1 of 9 done", running: "2 running", failed: nil))
    }

    func testATaskRunLosesItsPrefixAndTheCoordinatorIsNamedByItsRole() throws {
        XCTAssertEqual(SessionProjectColumn.title(for: try session(title: "Task: Fix the race", taskId: "t1", role: "TASK")),
                       "Fix the race")
        XCTAssertEqual(SessionProjectColumn.title(for: try session(title: "Task: notes")), "Task: notes",
                       "a title a person wrote, on a session no task runs")
        XCTAssertEqual(SessionProjectColumn.title(for: try session(title: "Search index", role: "COORDINATOR")),
                       "Coordinator")
    }

    func testTheTimeDropsItsAgo() {
        XCTAssertEqual(SessionProjectColumn.time("40m ago"), "40m")
        XCTAssertEqual(SessionProjectColumn.time("just now"), "just now")
        XCTAssertEqual(SessionProjectColumn.time("Nov 3"), "Nov 3")
    }
}
