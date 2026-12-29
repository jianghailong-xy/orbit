import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrbitKit

private final class PublicPreviewDoorProtocol: URLProtocol, @unchecked Sendable {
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

/// PUBLIC_PREVIEW on the Apple clients: the request survives the list's decode, the card's words, and the Make public door.
final class PublicPreviewRequestTests: XCTestCase {
    override func tearDown() {
        PublicPreviewDoorProtocol.handler = nil
        super.tearDown()
    }

    private let pending = #"""
    {"id":"r1","kind":"PUBLIC_PREVIEW","state":"PENDING","title":"Make preview port 3000 public?",
     "why":"A session asked to let anyone with https://demo.preview.test open it for 60 minutes.",
     "askedBySessionId":"s1","createdAt":"2026-12-29T00:00:00Z","expiresAt":"2026-12-30T00:00:00Z",
     "payload":{"routeId":"rt1","host":"demo.preview.test","publicMinutes":60}}
    """#

    func testTheListKeepsTheRequestAndTheCardSaysWhatTheWebSays() throws {
        let list = try JSONDecoder().decode(OwnerRequestList.self, from: Data(#"{"requests":[\#(pending)]}"#.utf8))
        let request = try XCTUnwrap(list.requests.first, "the list keeps a PUBLIC_PREVIEW row")
        XCTAssertEqual(request.kind, .publicPreview)
        XCTAssertEqual(OwnerRequests.kindTag(.publicPreview), "PUBLIC PREVIEW")
        XCTAssertEqual(OwnerRequests.primaryLabel(.publicPreview), "Make public")
        XCTAssertEqual(OwnerRequests.displayTitle(request, l10n: OrbitL10n(.en)), "Make preview port 3000 public?")
        let asked = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-29T01:00:00Z"))
        XCTAssertTrue(OwnerRequests.canSubmit(request, draft: .init(spec: nil), option: nil, text: "", now: asked))
        XCTAssertFalse(OwnerRequests.canSubmit(request, draft: .init(spec: nil), option: nil, text: "",
                                               now: asked.addingTimeInterval(86_400)), "past its deadline")
    }

    func testTheEndedLines() throws {
        func ended(_ state: String) throws -> OwnerRequest {
            try JSONDecoder().decode(OwnerRequest.self, from: Data(
                pending.replacingOccurrences(of: #""state":"PENDING""#, with: #""state":"\#(state)""#).utf8))
        }
        XCTAssertEqual(OwnerRequests.outcomeLine(try ended("DONE"), runner: ""), "Public preview approved")
        XCTAssertEqual(OwnerRequests.outcomeLine(try ended("DECLINED"), runner: ""), "Declined")
    }

    func testMakePublicGoesToItsOwnDoor() async throws {
        final class Seen: @unchecked Sendable { var rows: [(String, String)] = [] }
        let seen = Seen()
        PublicPreviewDoorProtocol.handler = { request in
            seen.rows.append((request.httpMethod ?? "", request.url?.path ?? ""))
            return (200, Data(#"{"id":"r1","kind":"PUBLIC_PREVIEW","state":"DONE","title":"t","askedBySessionId":"s","answer":{"publicUntil":"2026-12-29T02:00:00.000Z"},"createdAt":"2026-12-29T00:00:00Z"}"#.utf8))
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [PublicPreviewDoorProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                            session: URLSession(configuration: configuration))
        let answered = try await api.confirmOwnerRequestPublicPreview("r1")
        XCTAssertEqual(answered.state, .done)
        XCTAssertEqual(seen.rows.map(\.0), ["POST"])
        XCTAssertEqual(seen.rows.map(\.1), ["/api/owner-requests/r1/confirm-public-preview"])
    }
}
