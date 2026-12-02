import Foundation
import XCTest
@testable import OrbitKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private final class SecretsDoorURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> (status: Int, data: Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: APIError.invalidResponse)
            return
        }
        let answer = handler(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: answer.status,
                                       httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: answer.data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// What reached the wire: the method, the path with its query, and the body.
private final class SecretsDoorRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var lines: [String] = []
    private var bodies: [Data] = []

    func append(_ request: URLRequest) {
        lock.lock()
        let query = request.url?.query.map { "?" + $0 } ?? ""
        lines.append("\(request.httpMethod ?? "") \(request.url?.path ?? "")\(query)")
        bodies.append(request.httpBody ?? request.httpBodyStream.map(Self.read) ?? Data())
        lock.unlock()
    }

    private static func read(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }

    var sent: [String] {
        lock.lock()
        defer { lock.unlock() }
        return lines
    }

    func body(_ i: Int) -> [String: String] {
        lock.lock()
        defer { lock.unlock() }
        return (try? JSONSerialization.jsonObject(with: bodies[i]) as? [String: String]) ?? [:]
    }
}

/// Settings → Secrets' doors (apiserver account-secrets.controller.ts; the web's lib/accountSecrets.ts): two reads and
/// four writes, each at the path and with the verb the web uses. No answer carries a value, and no type here can hold one.
final class AccountSecretsAPIClientTests: XCTestCase {

    override func tearDown() {
        SecretsDoorURLProtocol.handler = nil
        super.tearDown()
    }

    private func client() -> APIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SecretsDoorURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!,
                         tokenStore: InMemoryTokenStore(),
                         session: URLSession(configuration: configuration))
    }

    private func answer(_ json: String, status: Int = 200) -> SecretsDoorRecorder {
        let recorder = SecretsDoorRecorder()
        SecretsDoorURLProtocol.handler = { request in
            recorder.append(request)
            return (status, Data(json.utf8))
        }
        return recorder
    }

    static let savedJSON = """
    {"secrets":[{"id":"35sec1","label":"Stripe test key","createdAt":"2026-11-02T08:00:00.000Z",
      "updatedAt":"2026-11-03T08:00:00.000Z","lastUsedAt":null,
      "liveCopies":{"count":2,"runnerNames":["mac-studio","build-linux"]}}]}
    """

    static let grantsJSON = """
    {"grants":[{"id":"35gr1","requestId":"35req1","label":"Stripe test key","exposure":"ENV","envName":"STRIPE_KEY",
      "filePath":null,"runner":{"id":"35run1","name":"mac-studio","online":false,
      "lastHeartbeatAt":"2026-12-01T10:00:00.000Z"},"sessionId":"35ses1","sessionTitle":"Checkout",
      "taskId":null,"taskTitle":null,"taskScoped":false,"state":"PENDING_DELIVERY","endReason":null,
      "removalNote":null,"createdAt":"2026-12-01T09:00:00.000Z","fetchedAt":null,"deliveredAt":null,
      "expiresAt":"2026-12-08T09:00:00.000Z","removedAt":null,"savedSecretId":"35sec1",
      "deliveryHint":{"reason":"RUNNER_OFFLINE","since":"2026-12-01T10:00:00.000Z"}},
     {"id":"35gr2","requestId":"35req2","label":"Deploy cert","exposure":"FILE","envName":null,
      "filePath":"/etc/deploy.pem","runner":{"id":null,"name":"old-box","online":false,"lastHeartbeatAt":null},
      "sessionId":"35ses2","sessionTitle":null,"taskId":"35task","taskTitle":"Rotate","taskScoped":true,
      "state":"REMOVED","endReason":"RUNNER_DELETED","removalNote":null,"createdAt":"2026-11-20T09:00:00.000Z",
      "fetchedAt":"2026-11-20T09:01:00.000Z","deliveredAt":"2026-11-20T09:01:00.000Z",
      "expiresAt":"2026-11-27T09:00:00.000Z","removedAt":"2026-11-21T09:00:00.000Z","savedSecretId":null,
      "deliveryHint":null}]}
    """

    func testTheSavedSecretsAreOneReadOfTheList() async throws {
        let recorder = answer(Self.savedJSON)
        let saved = try await client().savedAccountSecrets()
        XCTAssertEqual(recorder.sent, ["GET /api/account-secrets"])
        XCTAssertEqual(saved.map(\.label), ["Stripe test key"])
        XCTAssertEqual(saved.first?.liveCopies, .init(count: 2, runnerNames: ["mac-studio", "build-linux"]))
        XCTAssertNil(saved.first?.lastUsedAt)
    }

    func testTheCopiesAreReadWithTheLast30DaysRemoved() async throws {
        let recorder = answer(Self.grantsJSON)
        let grants = try await client().secretGrants()
        XCTAssertEqual(recorder.sent, ["GET /api/account-secrets/grants?removed=30d"])
        XCTAssertEqual(grants.map(\.id), ["35gr1", "35gr2"])
        XCTAssertEqual(grants[0].deliveryHint, .init(reason: "RUNNER_OFFLINE", since: "2026-12-01T10:00:00.000Z"))
        XCTAssertEqual(grants[0].envName, "STRIPE_KEY")
        XCTAssertNil(grants[1].runner.id)
        XCTAssertEqual(grants[1].runner.name, "old-box")
        XCTAssertEqual(grants[1].filePath, "/etc/deploy.pem")
        XCTAssertEqual(grants[1].endReason, "RUNNER_DELETED")
        XCTAssertTrue(grants[1].taskScoped)
    }

    func testRevokingACopyIsAPostAtItsRevokePath() async throws {
        let recorder = answer("", status: 204)
        try await client().revokeSecretGrant("35gr1")
        XCTAssertEqual(recorder.sent, ["POST /api/account-secrets/grants/35gr1/revoke"])
    }

    func testAddSendsTheLabelAndValueOnceAndReadsBackNoValue() async throws {
        let recorder = answer(#"{"id":"35sec2","label":"Sentry DSN","createdAt":"2026-12-02T08:00:00.000Z","updatedAt":"2026-12-02T08:00:00.000Z","lastUsedAt":null}"#,
                              status: 201)
        let made = try await client().createSavedSecret(label: "Sentry DSN", value: "s3cr3t-value")
        XCTAssertEqual(recorder.sent, ["POST /api/account-secrets"])
        XCTAssertEqual(recorder.body(0), ["label": "Sentry DSN", "value": "s3cr3t-value"])
        XCTAssertEqual(made.label, "Sentry DSN")
        XCTAssertNil(made.liveCopies)
    }

    func testReplaceIsAPutOfTheValueAlone() async throws {
        let recorder = answer("", status: 204)
        try await client().replaceSavedSecret("35sec1", value: "new-value")
        XCTAssertEqual(recorder.sent, ["PUT /api/account-secrets/35sec1"])
        XCTAssertEqual(recorder.body(0), ["value": "new-value"])
    }

    func testDeleteAsksToRevokeCopiesOnlyWhenTold() async throws {
        let recorder = answer("", status: 204)
        try await client().deleteSavedSecret("35sec1", revokeCopies: false)
        try await client().deleteSavedSecret("35sec1", revokeCopies: true)
        XCTAssertEqual(recorder.sent, ["DELETE /api/account-secrets/35sec1",
                                       "DELETE /api/account-secrets/35sec1?revokeCopies=true"])
    }

    /// A refusal — a label already taken — surfaces as the server's own answer.
    func testALabelTakenSurfacesAsTheServersAnswer() async throws {
        _ = answer(#"{"code":"SAVED_SECRET_LABEL_TAKEN","message":"a saved secret with this label already exists","statusCode":409}"#,
                   status: 409)
        do {
            _ = try await client().createSavedSecret(label: "Stripe test key", value: "x")
            XCTFail("a 409 is not a saved secret")
        } catch APIError.http(let status, let body) {
            XCTAssertEqual(status, 409)
            XCTAssertEqual(APIClient.failureReason(APIError.http(status: status, body: body)),
                           "a saved secret with this label already exists")
        }
    }

    /// Nothing the client reads back can hold a value: even an answer that carried one (a server bug) is dropped,
    /// because neither read type has a field for it.
    func testNoReadTypeHoldsAValue() throws {
        let decoder = JSONDecoder()
        let saved = try decoder.decode(SavedAccountSecretList.self, from: Data(Self.savedJSON.utf8)).secrets[0]
        let grant = try decoder.decode(SecretGrantList.self, from: Data(Self.grantsJSON.utf8)).grants[0]
        for fields in [Mirror(reflecting: saved).children.compactMap(\.label),
                       Mirror(reflecting: grant).children.compactMap(\.label)] {
            XCTAssertFalse(fields.contains { $0.lowercased().contains("value") }, "\(fields)")
        }
        let leaky = #"{"id":"35sec3","label":"x","createdAt":"a","updatedAt":"b","lastUsedAt":null,"value":"leak","valueEnc":"leak"}"#
        let decoded = try decoder.decode(SavedAccountSecret.self, from: Data(leaky.utf8))
        let encoded = String(decoding: try JSONEncoder().encode(decoded), as: UTF8.self)
        XCTAssertFalse(encoded.contains("leak"))
    }
}
