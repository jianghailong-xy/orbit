import Foundation
import XCTest
import OrbitKit
@testable import OrbitApp

private final class SessionCompletionURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> Data)?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let body = Self.handler?(request), let url = request.url else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// An isolated transport fixture for the shared app model. The real server's persistence and
/// withdrawal semantics are covered by the PostgreSQL session lifecycle spec.
private final class SessionCompletionFixture: @unchecked Sendable {
    private let lock = NSLock()
    private var completed = false
    private var withdrew = false
    private var posts = 0
    private let kinds: [String]
    let posted = XCTestExpectation(description: "POST /sessions/S1/complete")
    let refreshedQuestions = XCTestExpectation(description: "Read owner requests after withdrawal")

    init(kinds: [String]) { self.kinds = kinds }

    var postCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return posts
    }

    var sentWithdrawal: Bool {
        lock.lock()
        defer { lock.unlock() }
        return withdrew
    }

    func respond(_ request: URLRequest) -> Data {
        lock.lock()
        defer { lock.unlock() }
        let path = request.url?.path
        let query = request.url?.query ?? ""
        switch path {
        case "/api/sessions/S1/complete":
            XCTAssertEqual(request.httpMethod, "POST")
            posts += 1
            withdrew = request.httpBody != nil || request.httpBodyStream != nil
            completed = true
            posted.fulfill()
            return Data("{}".utf8)
        case "/api/sessions":
            let wantsCompleted = query.contains("view=completed")
            guard completed == wantsCompleted else { return Data("[]".utf8) }
            let state = completed ? "COMPLETED" : "OPEN"
            return Data(#"[{"id":"S1","title":"Review the rollout","status":"COMPLETED","lifecycleState":"\#(state)"}]"#.utf8)
        case "/api/owner-requests":
            let all = query.contains("state=all")
            let visibleKinds = withdrew && !all ? [] : kinds
            let state = withdrew ? "EXPIRED" : "PENDING"
            let rows = visibleKinds.enumerated().map { index, kind in
                #"{"id":"Q\#(index)","kind":"\#(kind)","state":"\#(state)","title":"Review the rollout","askedBySessionId":"S1","scheduleId":"SCH1","conditionId":"C1","createdAt":"2026-01-01T00:00:00Z"}"#
            }
            if withdrew && all { refreshedQuestions.fulfill() }
            return Data("{\"requests\":[\(rows.joined(separator: ","))]}".utf8)
        case "/api/terminals/requests":
            return Data(#"{"requests":[]}"#.utf8)
        default:
            return Data("{}".utf8)
        }
    }
}

@MainActor
final class SessionCompletionTests: XCTestCase {
    override func tearDown() {
        SessionCompletionURLProtocol.handler = nil
        super.tearDown()
    }

    private func setup(kinds: [String]) async -> (AppModel, APIClient, SessionCompletionFixture) {
        let fixture = SessionCompletionFixture(kinds: kinds)
        SessionCompletionURLProtocol.handler = { fixture.respond($0) }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SessionCompletionURLProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                            session: URLSession(configuration: configuration))
        let model = AppModel()
        model.seedSessionCompletionForTesting(api: api)
        await model.loadSessions()
        await model.ownerRequests?.load()
        XCTAssertEqual(model.sessions.map(\.id), ["S1"])
        return (model, api, fixture)
    }

    func testWaitingQuestionsAskFirstAndConfirmRefreshesTheOpenCards() async throws {
        let (model, api, fixture) = await setup(kinds: ["DECISION", "CONFIRM"])

        model.completeSession("S1")

        let prompt = try XCTUnwrap(model.sessionCompletionConfirmation)
        XCTAssertEqual(prompt.title, "This session has 2 questions waiting on you")
        XCTAssertEqual(prompt.message, "Completing it withdraws them unanswered, and the session goes ahead as if nobody answered.")
        XCTAssertEqual(fixture.postCount, 0)
        XCTAssertEqual(model.sessions.map(\.id), ["S1"])
        XCTAssertEqual(model.ownerRequests?.open.count, 2)

        model.sessionCompletionConfirmation = nil
        prompt.confirm()
        await fulfillment(of: [fixture.posted, fixture.refreshedQuestions], timeout: 5)

        XCTAssertEqual(fixture.postCount, 1)
        XCTAssertTrue(fixture.sentWithdrawal)
        XCTAssertTrue(model.sessions.isEmpty)
        XCTAssertEqual(model.ownerRequests?.open.count, 0)
        let completed = try await api.listSessions(view: .completed)
        XCTAssertEqual(completed.map(\.id), ["S1"])
    }

    func testKeepItOpenDismissesWithoutCompleting() async throws {
        let (model, api, fixture) = await setup(kinds: ["DECISION"])
        model.completeSession("S1")
        let prompt = try XCTUnwrap(model.sessionCompletionConfirmation)
        XCTAssertEqual(prompt.title, "This session has a question waiting on you")
        XCTAssertEqual(prompt.message, "Completing it withdraws the question unanswered, and the session goes ahead as if nobody answered.")

        model.sessionCompletionConfirmation = nil
        await model.loadSessions()

        XCTAssertEqual(fixture.postCount, 0)
        XCTAssertEqual(model.sessions.map(\.id), ["S1"])
        let completed = try await api.listSessions(view: .completed)
        XCTAssertTrue(completed.isEmpty)
    }

    func testNoWaitingQuestionsCompleteImmediately() async {
        let (model, _, fixture) = await setup(kinds: [])
        model.completeSession("S1")
        XCTAssertNil(model.sessionCompletionConfirmation)
        await fulfillment(of: [fixture.posted], timeout: 5)
        XCTAssertEqual(fixture.postCount, 1)
        XCTAssertFalse(fixture.sentWithdrawal)
    }

    func testScheduleAndConditionCardsCompleteImmediately() async {
        let (model, _, fixture) = await setup(kinds: ["SCHEDULE_FAILED", "SCHEDULE_HELD",
                                                      "SCHEDULE_APPROVAL", "SCHEDULE_WIDEN",
                                                      "CONDITION_UNKNOWN", "CONDITION_STILL_WAITING"])
        XCTAssertEqual(model.ownerRequests?.scheduleItems.count, 4)
        XCTAssertEqual(model.ownerRequests?.conditionItems.count, 2)
        model.completeSession("S1")
        XCTAssertNil(model.sessionCompletionConfirmation)
        await fulfillment(of: [fixture.posted], timeout: 5)
        XCTAssertEqual(fixture.postCount, 1)
        XCTAssertFalse(fixture.sentWithdrawal)
    }
}
