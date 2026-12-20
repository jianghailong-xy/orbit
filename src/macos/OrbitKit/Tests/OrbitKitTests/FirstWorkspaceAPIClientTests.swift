import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrbitKit

private final class FirstWorkspaceURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> (status: Int, body: Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: APIError.invalidResponse)
            return
        }
        let result = handler(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: result.status,
                                       httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: result.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class SeenRequests: @unchecked Sendable {
    private let lock = NSLock()
    private var requests: [URLRequest] = []
    private var bodies: [Data?] = []

    func record(_ request: URLRequest) {
        lock.lock()
        defer { lock.unlock() }
        requests.append(request)
        bodies.append(Self.body(of: request))
    }

    var last: URLRequest? {
        lock.lock()
        defer { lock.unlock() }
        return requests.last
    }

    var lastBody: Data? {
        lock.lock()
        defer { lock.unlock() }
        return bodies.last ?? nil
    }

    /// URLSession hands a protocol its body as a stream.
    private static func body(of request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var chunk = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let read = stream.read(&chunk, maxLength: chunk.count)
            guard read > 0 else { break }
            data.append(chunk, count: read)
        }
        return data
    }
}

/// The directory probe relay and a session that makes its workspace, as docs/first-workspace-contract.md
/// words them: §2.1 and §2.2 on the wire, §3 in the create's body and §3.3 in what comes back.
final class FirstWorkspaceAPIClientTests: XCTestCase {
    override func tearDown() {
        FirstWorkspaceURLProtocol.handler = nil
        super.tearDown()
    }

    private func client() -> APIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FirstWorkspaceURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!,
                         tokenStore: InMemoryTokenStore(), session: URLSession(configuration: configuration))
    }

    private func json(_ body: Data?) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(body)) as? [String: Any])
    }

    func testWorkspacePlacementReadsLegacyRowsEmptyPoolsAndAttachmentIDs() throws {
        func workspace(_ fields: String) throws -> Agent {
            try JSONDecoder().decode(Agent.self, from: Data(("{\"id\":\"w\",\"name\":\"Project\"," + fields + "}").utf8))
        }
        let legacy = try workspace(#""runnerId":"legacy""#)
        XCTAssertFalse(legacy.hasNoMachines)
        XCTAssertNil(legacy.machineRoutingWarning(wakeableRunnerID: nil))
        XCTAssertEqual(legacy.recommendedRunnerID, "legacy")
        let empty = try workspace(#""source":"GITHUB","machines":[],"runnerId":"stale""#)
        XCTAssertTrue(empty.hasNoMachines)
        XCTAssertEqual(empty.machineRoutingWarning(wakeableRunnerID: nil), "No machines attached")
        XCTAssertNil(empty.recommendedRunnerID)
        let pool = #"""
        "source":"GITHUB","runnerId":"legacy","machines":[
          {"id":"a","runnerId":"primary","schedulingMode":"MANUAL"},
          {"id":"b","runnerId":"secondary","schedulingMode":"AUTO"}]
        """#
        XCTAssertEqual(try workspace(pool).recommendedRunnerID, "primary")
        let placed = try workspace(pool + #","recommendedMachineId":"b""#)
        XCTAssertEqual(placed.recommendedRunnerID, "secondary")
        XCTAssertEqual(placed.attachedRunnerIDs, ["primary", "secondary"])
        XCTAssertEqual(placed.machineCountLabel, "2 machines")
        XCTAssertNil(placed.machineRoutingWarning(wakeableRunnerID: nil))
        let asleep = try workspace(pool.replacingOccurrences(of: #""schedulingMode":"AUTO""#,
            with: #""schedulingMode":"AUTO","runner":{"id":"secondary","name":"Cloud","online":false}"#)
            + #","recommendedMachineId":"b""#)
        XCTAssertEqual(asleep.machineRoutingWarning(wakeableRunnerID: nil), "No machine available for Auto routing")
        XCTAssertNil(asleep.machineRoutingWarning(wakeableRunnerID: "secondary"))
    }

    func testPlacementPreviewSendsComposerSelectionAndReadsPerMachineReasons() async throws {
        let seen = SeenRequests()
        FirstWorkspaceURLProtocol.handler = { request in
            seen.record(request)
            return (200, Data(#"{"machineId":"m2","machines":[{"machineId":"m1","reason":"Manual only"}],"full":{"busy":8,"waiting":3,"total":8}}"#.utf8))
        }
        let preview = try await client().previewMachine(in: "w", parameters: ["engine": "codex", "model": "gpt"])
        XCTAssertEqual(seen.last?.url?.path, "/api/workspaces/w/resolve-machine")
        XCTAssertEqual(try json(seen.lastBody) as? [String: String], ["engine": "codex", "model": "gpt"])
        XCTAssertEqual(preview.machineId, "m2")
        XCTAssertEqual(preview.machines?.first?.reason, "Manual only")
        XCTAssertEqual(preview.full, .init(busy: 8, waiting: 3, total: 8))
    }

    func testMachinePickerCopyShowsPickForMeAndFullSlotDetails() throws {
        func machine(_ id: String, name: String, mode: String = "AUTO") throws -> WorkspaceMachine {
            try JSONDecoder().decode(WorkspaceMachine.self, from: Data(
                #"{"id":"\#(id)","runnerId":"r-\#(id)","schedulingMode":"\#(mode)","runner":{"id":"r-\#(id)","name":"\#(name)","online":true}}"#.utf8
            ))
        }
        let hpc = try machine("m1", name: "HPC")
        let mac = try machine("m2", name: "Mac mini", mode: "MANUAL")
        let full = WorkspaceMachinePreview.SlotUse(busy: 8, waiting: 9, total: 8)
        let preview = WorkspaceMachinePreview(
            machineId: "m1",
            machines: [.init(machineId: "m1", reason: "All of its slots are busy."),
                       .init(machineId: "m2", reason: "Manual only")],
            full: full
        )

        XCTAssertEqual(WorkspaceMachinePickerCopy.iosLabel(explicit: nil, automatic: hpc), "Pick for me · HPC")
        XCTAssertEqual(WorkspaceMachinePickerCopy.iosLabel(explicit: hpc, automatic: hpc), "HPC")
        XCTAssertEqual(WorkspaceMachinePickerCopy.iosLabel(explicit: nil, automatic: nil), "No machine ready")

        let activeFull = WorkspaceMachinePickerCopy.activeFull(explicit: nil, automatic: hpc, preview: preview)
        XCTAssertEqual(activeFull, full)
        XCTAssertNil(WorkspaceMachinePickerCopy.activeFull(explicit: hpc, automatic: hpc, preview: preview))

        XCTAssertEqual(
            WorkspaceMachinePickerCopy.autoDetail(automatic: hpc, preview: preview, full: nil),
            "Now: HPC · first ready machine in priority order"
        )
        XCTAssertEqual(
            WorkspaceMachinePickerCopy.autoDetail(automatic: hpc, preview: preview, full: activeFull),
            "Now: HPC · all 8 slots busy, so it waits for one. No other machine can take it."
        )
        XCTAssertEqual(
            WorkspaceMachinePickerCopy.machineDetail(machine: hpc, presence: "Online", automatic: hpc, preview: preview, full: activeFull),
            "Online · All 8 slots busy · 9 waiting"
        )
        XCTAssertEqual(
            WorkspaceMachinePickerCopy.machineDetail(machine: hpc, presence: "Online", automatic: hpc, preview: preview,
                                                     full: .init(busy: 4, waiting: 0, total: 4)),
            "Online · All 4 slots busy"
        )
        XCTAssertEqual(
            WorkspaceMachinePickerCopy.machineDetail(machine: mac, presence: "Online", automatic: hpc, preview: preview, full: activeFull),
            "Online · Manual only"
        )
        XCTAssertEqual(
            WorkspaceMachinePickerCopy.accessibility(explicit: nil, automatic: hpc, full: activeFull),
            "Runs on HPC, picked automatically, all slots busy"
        )
        XCTAssertEqual(
            WorkspaceMachinePickerCopy.accessibility(explicit: hpc, automatic: hpc, full: nil),
            "Runs on HPC, pinned"
        )
    }

    func testWorkspaceMachineMutationsAddressAttachmentsAndPreservePriority() async throws {
        let seen = SeenRequests()
        FirstWorkspaceURLProtocol.handler = { request in
            seen.record(request)
            return (200, Data("{}".utf8))
        }
        let api = client()
        try await api.changeMachine(in: "w", .attach(runnerID: "r2", workDir: nil))
        XCTAssertEqual(seen.last?.url?.path, "/api/workspaces/w/machines")
        XCTAssertEqual(seen.last?.httpMethod, "POST")
        XCTAssertEqual(try json(seen.lastBody) as? [String: String], ["runnerId": "r2"])
        try await api.changeMachine(in: "w", .attach(runnerID: "r3", workDir: "/home/orbit/app"))
        XCTAssertEqual(try json(seen.lastBody)["workDir"] as? String, "/home/orbit/app")
        try await api.changeMachine(in: "w", .reorder(machineIDs: ["m3", "m1", "m2"]))
        XCTAssertEqual(seen.last?.url?.path, "/api/workspaces/w/machines/reorder")
        XCTAssertEqual(try json(seen.lastBody)["machineIds"] as? [String], ["m3", "m1", "m2"])
        for automatic in [false, true] {
            try await api.changeMachine(in: "w", .scheduling(machineID: "m3", automatic: automatic))
            XCTAssertEqual(seen.last?.url?.path, "/api/workspaces/w/machines/m3")
            XCTAssertEqual(seen.last?.httpMethod, "PATCH")
            XCTAssertEqual(try json(seen.lastBody)["schedulingMode"] as? String, automatic ? "AUTO" : "MANUAL")
        }
        try await api.changeMachine(in: "w", .retryClone(machineID: "m2"))
        XCTAssertEqual(seen.last?.url?.path, "/api/workspaces/w/machines/m2/clone/retry")
        try await api.changeMachine(in: "w", .detach(machineID: "m2"))
        XCTAssertEqual(seen.last?.url?.path, "/api/workspaces/w/machines/m2")
        XCTAssertEqual(seen.last?.httpMethod, "DELETE")
    }

    func testAskingPostsThePathAsTyped() async throws {
        let seen = SeenRequests()
        FirstWorkspaceURLProtocol.handler = { request in
            seen.record(request)
            return (201, Data(#"{"path":"~/code/app","status":"pending"}"#.utf8))
        }
        try await client().askDirProbe(runnerID: "runner", path: "~/code/app")
        let request = try XCTUnwrap(seen.last)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/api/runners/runner/dir-probe")
        XCTAssertEqual(try json(seen.lastBody)["path"] as? String, "~/code/app")
    }

    func testReadingNamesThePathInTheQueryAndReadsTheAnswer() async throws {
        let seen = SeenRequests()
        FirstWorkspaceURLProtocol.handler = { request in
            seen.record(request)
            return (200, Data(#"""
            {"path":"~/code/app","status":"done","result":{"path":"/home/orbit/code/app","exists":true,"isDir":true,
             "isGit":true,"branch":"main","isHome":false,"freeBytes":5368709120}}
            """#.utf8))
        }
        let answer = try await client().readDirProbe(runnerID: "runner", path: "~/code/app")
        let request = try XCTUnwrap(seen.last)
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.path, "/api/runners/runner/dir-probe")
        let query = URLComponents(url: try XCTUnwrap(request.url), resolvingAgainstBaseURL: false)?.queryItems
        XCTAssertEqual(query, [URLQueryItem(name: "path", value: "~/code/app")])
        XCTAssertEqual(answer.status, "done")
        XCTAssertEqual(answer.result, DirProbe(path: "/home/orbit/code/app", exists: true, isDir: true, isGit: true,
                                               branch: "main", isHome: false, freeBytes: 5_368_709_120))
    }

    func testAnOfflineMachinesRefusalIsTheServersOwnWords() async throws {
        FirstWorkspaceURLProtocol.handler = { _ in
            (400, Data(#"{"message":"Runner is offline — it can only look while connected"}"#.utf8))
        }
        do {
            try await client().askDirProbe(runnerID: "runner", path: "/x")
            XCTFail("an offline machine is refused")
        } catch {
            XCTAssertTrue(APIClient.failureReason(error).contains("Runner is offline"))
        }
    }

    func testAnAnswerIsReadLeniently() throws {
        // A look that failed, with nothing but its error; `freeBytes` a string, as a BIGINT would be.
        let probe = try JSONDecoder().decode(DirProbe.self, from: Data(#"""
        {"path":"/x","exists":false,"isDir":false,"isGit":false,"branch":null,"isHome":false,
         "freeBytes":"42","error":"permission denied"}
        """#.utf8))
        XCTAssertEqual(probe.freeBytes, 42)
        XCTAssertEqual(probe.error, "permission denied")
        // An unknown status stays itself, and `result` is absent rather than a failed read.
        let answer = try JSONDecoder().decode(DirProbeAnswer.self, from: Data(#"{"path":"/x","status":"probing"}"#.utf8))
        XCTAssertEqual(answer.status, "probing")
        XCTAssertNil(answer.result)
    }

    /// One request makes the workspace, the session and the message: the machine and the folder are
    /// named, no workspace is, and the engine and its credential travel because there is nothing to
    /// inherit them from.
    func testASessionThatMakesItsWorkspaceNamesTheMachineAndTheFolder() async throws {
        let seen = SeenRequests()
        FirstWorkspaceURLProtocol.handler = { request in
            seen.record(request)
            return (201, Data(#"{"id":"s","status":"PENDING","agentId":"w","createdWorkspace":true}"#.utf8))
        }
        let session = try await client().createSession(CreateSessionRequest(
            prompt: "Fix it", assignedRunnerId: "runner", engine: "claude", provider: "claude",
            newWorkspace: NewWorkspaceRequest(newFolder: "app")))
        let body = try json(seen.lastBody)
        XCTAssertEqual(seen.last?.url?.path, "/api/sessions")
        XCTAssertEqual(body["assignedRunnerId"] as? String, "runner")
        XCTAssertEqual(body["engine"] as? String, "claude")
        XCTAssertEqual(body["provider"] as? String, "claude")
        XCTAssertNil(body["agentId"], "§3: no workspace is named")
        XCTAssertEqual(body["newWorkspace"] as? [String: String], ["newFolder": "app"])
        XCTAssertEqual(session.agentId, "w")
        XCTAssertEqual(session.createdWorkspace, true)
    }

    func testAnExistingFolderGoesAsItsPathAlone() throws {
        let data = try JSONEncoder().encode(NewWorkspaceRequest(workDir: "/home/orbit/code/app"))
        XCTAssertEqual(try JSONSerialization.jsonObject(with: data) as? [String: String],
                       ["workDir": "/home/orbit/code/app"])
    }

    func testAnOrdinaryCreateCarriesNoNewWorkspace() throws {
        let data = try JSONEncoder().encode(CreateSessionRequest(prompt: "Hi", agentId: "w"))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertNil(body["newWorkspace"])
        XCTAssertEqual(body["agentId"] as? String, "w")
    }

    func testARunnerCarriesWhereItWasRegistered() throws {
        let row = try JSONDecoder().decode(Runner.self, from: Data(#"{"id":"r","name":"m","registerDir":"~/code/app"}"#.utf8))
        XCTAssertEqual(row.registerDir, "~/code/app")
        let older = try JSONDecoder().decode(Runner.self, from: Data(#"{"id":"r","name":"m"}"#.utf8))
        XCTAssertNil(older.registerDir)
    }
}
