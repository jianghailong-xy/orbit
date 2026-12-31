import XCTest
@testable import OrbitKit

/// A task held by Orbit's free use leads to connecting a model, not to Machines (web
/// `TaskAccountHold.orbitModels.test.tsx`).
final class TaskOrbitModelsHoldTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private func hold(_ code: String) throws -> TaskAccountHold {
        try decode(TaskAccountHold.self,
                   #"{"kind":"ORBIT_MODELS_STOPPED","code":"\#(code)","reason":"Held by \#(code).","until":null,"accounts":[]}"#)
    }

    func testAStopAModelOfOnesOwnEndsOffersToConnectOne() throws {
        for code in ["ORBIT_MODELS_CREDIT_NONE", "ORBIT_MODELS_CREDIT_USED_UP", "ORBIT_MODELS_CREDIT_ENDED"] {
            let held = try hold(code)
            XCTAssertTrue(held.connectsModel, code)
            XCTAssertFalse(held.offersAccount, "\(code): no Open account")
            XCTAssertEqual(TaskAccountHoldCopy.accessibilityLine(held), "Held · Held by \(code). · Connect your own")
        }
    }

    func testAStopThatEndsByItselfOffersNothing() throws {
        for code in ["ORBIT_MODELS_CREDIT_HELD", "ORBIT_MODELS_FREE_DAILY_LIMIT"] {
            let held = try hold(code)
            XCTAssertFalse(held.connectsModel, code)
            XCTAssertFalse(held.offersAccount, code)
            XCTAssertEqual(TaskAccountHoldCopy.accessibilityLine(held), "Held · Held by \(code).")
        }
    }

    func testAHoldOfAnotherKindKeepsItsLink() {
        let account = TaskAccountHold(reason: "Waiting for an account.")
        XCTAssertTrue(account.offersAccount)
        XCTAssertFalse(account.connectsModel)
    }

    func testTheSignInIsOnTheTasksMachine() throws {
        let workspaces = try decode([Agent].self, #"[{"id":"w1","name":"app","runnerId":"r2"}]"#)
        let runners = try decode([Runner].self,
                                 #"[{"id":"r1","name":"first"},{"id":"r2","name":"mine"},{"id":"r3","name":"cloud","managed":true}]"#)
        func machine(_ workspace: String?, _ list: [Runner]) -> String? {
            TaskAccountHoldCopy.connectMachine(workspaceID: workspace, workspaces: workspaces, runners: list,
                                               managedRunnerID: nil)?.id
        }
        XCTAssertEqual(machine("w1", runners), "r2")
        XCTAssertEqual(machine(nil, runners), "r3", "else Orbit Cloud")
        XCTAssertEqual(machine(nil, Array(runners.prefix(2))), "r1", "else the first one")
        XCTAssertNil(machine("w1", []), "no machine: the API key page")
    }

    func testAProjectRowCarriesItsWorkspace() throws {
        let row = try decode(ProjectTaskRow.self,
                             #"{"id":"t1","title":"Fix login","status":"OPEN","assignee":{"id":"w1","name":"app"}}"#)
        XCTAssertEqual(row.assignee?.id, "w1")
    }

    /// The rows and the task view draw the stop card's own ways to a model, on the task's workspace.
    func testTheViewsDrawConnectYourOwn() throws {
        let views = try source("OrbitApp/Sources/OrbitApp/Views/TaskAccountHoldViews.swift")
        XCTAssertEqual(views.components(separatedBy: "if hold.connectsModel {").count - 1, 2, "the line and the task view")
        XCTAssertTrue(views.contains("ConnectOwnModel(runnerID: machine.id"))
        for file in ["TasksView", "ProjectsView", "MacTasksTable"] {
            let text = try source("OrbitApp/Sources/OrbitApp/Views/\(file).swift")
            XCTAssertTrue(text.contains("TaskAccountHoldLine(hold: hold).workspace("), file)
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) { return try String(contentsOf: candidate, encoding: .utf8) }
            dir.deleteLastPathComponent()
        }
        throw XCTSkip("\(relative) not found")
    }
}
