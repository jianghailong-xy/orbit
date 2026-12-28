import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrbitKit

private final class GitIdentityDoorProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> (status: Int, data: Data))?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let answer = Self.handler?(request) ?? (status: 500, data: Data())
        let response = HTTPURLResponse(url: request.url!, statusCode: answer.status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: answer.data)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// GIT_IDENTITY on the Apple clients, from `src/shared/src/owner-request-git-identity.fixture.json`: the request and the
/// refusals as the apiserver serves them (git-identity-pause.pg.spec.ts holds the file to that), and the card's words
/// as the web's `GIT_IDENTITY_COPY` says them.
final class GitIdentityRequestTests: XCTestCase {
    override func tearDown() {
        GitIdentityDoorProtocol.handler = nil
        super.tearDown()
    }

    private static func fixture() throws -> [String: Any] {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = directory.appendingPathComponent("src/shared/src/owner-request-git-identity.fixture.json")
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: candidate)) as? [String: Any])
            }
            directory.deleteLastPathComponent()
        }
        throw CocoaError(.fileNoSuchFile)
    }

    private static func data(_ key: String) throws -> Data {
        try JSONSerialization.data(withJSONObject: XCTUnwrap(fixture()[key]))
    }

    private static func request(_ key: String) throws -> OwnerRequest {
        try JSONDecoder().decode(OwnerRequest.self, from: data(key))
    }

    private static func refusals() throws -> [(name: String, email: String, status: Int, message: String, body: Data)] {
        try XCTUnwrap(fixture()["refusals"] as? [[String: Any]]).map { row in
            let body = try XCTUnwrap(row["body"] as? [String: Any])
            return (try XCTUnwrap(row["name"] as? String), try XCTUnwrap(row["email"] as? String),
                    try XCTUnwrap(row["status"] as? Int), try XCTUnwrap(body["message"] as? String),
                    try JSONSerialization.data(withJSONObject: body))
        }
    }

    func testTheServedRequestDecodesAndSaysWhatTheWebCardSays() throws {
        let card = try XCTUnwrap(Self.fixture()["card"] as? [String: Any])
        let list = try JSONDecoder().decode(OwnerRequestList.self, from: JSONSerialization.data(
            withJSONObject: ["requests": [XCTUnwrap(Self.fixture()["pending"])]]))
        let request = try XCTUnwrap(list.requests.first, "the list keeps a GIT_IDENTITY row")
        XCTAssertEqual(request.kind, .gitIdentity)
        XCTAssertEqual(request.state, .pending)

        // The server's own title and text, naming the runner and the repository.
        XCTAssertEqual(request.title, "Git on wikova needs a name and email for ClickHouse-on-Ceph")
        XCTAssertEqual(request.why, "Git on wikova has no name or email for /root/ClickHouse-on-Ceph, so Orbit paused a "
            + "write there instead of committing under an invented identity. Orbit will save your answer to that "
            + "repository's .git/config only (user.name and user.email), never your global git config, and then run the "
            + "paused work again. Nothing was committed yet.")

        let facts = try XCTUnwrap(GitIdentityRequest(request))
        XCTAssertEqual(facts.runnerName, "wikova")
        XCTAssertEqual(facts.root, "/root/ClickHouse-on-Ceph")
        XCTAssertEqual(facts.pausedCount, 2)

        XCTAssertEqual(OwnerRequests.kindTag(request.kind), card["tag"] as? String)
        XCTAssertEqual(OwnerRequests.primaryLabel(request.kind), card["primary"] as? String)
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Sessions.ownerRequestGitName), card["nameLabel"] as? String)
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Sessions.ownerRequestGitEmail), card["emailLabel"] as? String)
        XCTAssertEqual(facts.whereSaved(), card["where"] as? String)
        XCTAssertEqual([GitIdentityCopy.pausedCount(1), GitIdentityCopy.pausedCount(2)], card["paused"] as? [String])
        XCTAssertEqual(facts.pausedLine(), "2 paused writes will run again.")
        XCTAssertEqual(Notifications.ownerRequestActionTitle(.gitIdentity), "Review")
    }

    func testTheAnsweredRequestReadsAsSaved() throws {
        let card = try XCTUnwrap(Self.fixture()["card"] as? [String: Any])
        let done = try Self.request("answered")
        XCTAssertEqual(done.state, .done)
        XCTAssertEqual(done.answer?.name, "Ada Lovelace")
        XCTAssertEqual(done.answer?.email, "ada@example.invalid")
        XCTAssertEqual(OwnerRequests.outcomeLine(done, runner: "this runner"), card["saved"] as? String)
    }

    /// Blank and multi-line values hold Save, in the words the server refuses them with.
    func testBlankAndMultiLineValuesHoldSave() throws {
        let request = try Self.request("pending")
        let draft = OwnerRequests.SecretDraft(spec: nil)
        func ready(_ name: String, _ email: String) -> Bool {
            OwnerRequests.canSubmit(request, draft: draft, option: nil, text: "",
                                    identity: GitIdentityCopy.body(name: name, email: email))
        }
        let refusals = try Self.refusals()
        XCTAssertEqual(refusals.count, 4)
        for refusal in refusals {
            XCTAssertEqual(refusal.status, 400)
            let said = GitIdentityCopy.valueError("name", refusal.name) ?? GitIdentityCopy.valueError("email", refusal.email)
            XCTAssertEqual("\(said ?? "") Nothing was saved.", refusal.message)
            XCTAssertNil(GitIdentityCopy.body(name: refusal.name, email: refusal.email))
            XCTAssertFalse(ready(refusal.name, refusal.email))
        }
        XCTAssertEqual(GitIdentityCopy.valueError("name", "Ada\r\nLovelace"), "The git name must be one line.")
        XCTAssertEqual(GitIdentityCopy.valueError("email", String(repeating: "a", count: 257)),
                       "The git email is longer than 256 characters.")
        XCTAssertNil(GitIdentityCopy.valueError("email", String(repeating: "a", count: 256)))
        XCTAssertFalse(ready("", ""))
        XCTAssertTrue(ready(" Ada Lovelace ", "ada@example.invalid"))
    }

    func testSubmitPostsNameAndEmailToTheGitIdentityDoorAndAnswers() async throws {
        final class Seen: @unchecked Sendable { var rows: [(String, String, Data)] = [] }
        let seen = Seen()
        let answered = try Self.data("answered")
        GitIdentityDoorProtocol.handler = { request in
            seen.rows.append((request.httpMethod ?? "", request.url?.path ?? "", Self.body(of: request)))
            return (200, answered)
        }
        let fixture = try Self.fixture()
        let pending = try Self.request("pending")
        let body = try XCTUnwrap(GitIdentityCopy.body(name: " Ada Lovelace ", email: "ada@example.invalid\t"))
        let done = try await api().answerOwnerRequestGitIdentity(pending.id, body)
        XCTAssertEqual(done.state, .done)
        XCTAssertEqual(seen.rows.count, 1)
        XCTAssertEqual(seen.rows[0].0, "POST")
        XCTAssertEqual(seen.rows[0].1, "/api/\(try XCTUnwrap(fixture["answerPath"] as? String))")
        XCTAssertEqual(try JSONSerialization.jsonObject(with: seen.rows[0].2) as? [String: String],
                       fixture["answerBody"] as? [String: String])
    }

    func testARefusedAnswerSaysTheServersSentence() async throws {
        let pending = try Self.request("pending")
        for refusal in try Self.refusals() {
            GitIdentityDoorProtocol.handler = { _ in (refusal.status, refusal.body) }
            do {
                _ = try await api().answerOwnerRequestGitIdentity(
                    pending.id, OwnerRequestGitIdentityBody(name: refusal.name, email: refusal.email))
                XCTFail("a 400 was taken as an answer")
            } catch {
                XCTAssertEqual(GitIdentityCopy.refusal(error), refusal.message)
            }
        }
    }

    private func api() -> APIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [GitIdentityDoorProtocol.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                         session: URLSession(configuration: configuration))
    }

    /// A URLProtocol is handed the body as a stream.
    private static func body(of request: URLRequest) -> Data {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1024)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: buffer.count)
            if read <= 0 { break }
            data.append(buffer, count: read)
        }
        return data
    }
}
