import XCTest
import OrbitKit
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

private final class TypeFilterProtocol: URLProtocol, @unchecked Sendable {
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

/// History narrowed to one type (docs/sandbox-design.md S39), over what a real apiserver answered for each type
/// (`src/web/src/test/sandboxTypeFilterPayloads.json`): both Settings pages read it through this model.
@MainActor
final class SandboxTypeFilterTests: XCTestCase {
    override func tearDown() {
        TypeFilterProtocol.handler = nil
        super.tearDown()
    }

    private func answers() throws -> [String: Any] {
        #if os(iOS)
        let file = try XCTUnwrap(Bundle(for: SandboxTypeFilterTests.self).url(forResource: "sandboxTypeFilterPayloads", withExtension: "json"))
        #else
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { root.deleteLastPathComponent() }
        let file = root.appendingPathComponent("web/src/test/sandboxTypeFilterPayloads.json")
        #endif
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    }

    /// `echoes` false answers as an apiserver from before the filter does: `kind` ignored, every type in one page.
    private func model(echoes: Bool = true) throws -> SandboxesModel {
        let answers = try answers()
        var pages: [String: Data] = [:]
        for (kind, page) in try XCTUnwrap(answers["byKind"] as? [String: [String: Any]]) {
            for scope in ["active", "all"] { pages["\(kind)/\(scope)"] = try JSONSerialization.data(withJSONObject: XCTUnwrap(page[scope])) }
        }
        for scope in ["active", "all"] { pages["/\(scope)"] = try JSONSerialization.data(withJSONObject: XCTUnwrap(answers[scope])) }
        let served = pages
        TypeFilterProtocol.handler = { request in
            let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
            func value(_ name: String) -> String? { query.first { $0.name == name }?.value }
            return (200, served["\(echoes ? value("kind") ?? "" : "")/\(value("scope") ?? "all")"]!)
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TypeFilterProtocol.self]
        return SandboxesModel(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                              session: URLSession(configuration: configuration))
    }

    func testPicksSwitchesAndClearsAType() async throws {
        let store = try model()
        await store.loadActive()
        await store.loadHistoryFirstPage()
        XCTAssertEqual(store.totalCount, 8)

        await store.narrow(to: .macos, historyOpen: true)
        XCTAssertEqual(store.totalCount, 4)
        XCTAssertEqual(store.historySandboxes.count, 4)
        XCTAssertTrue(store.historySandboxes.allSatisfy(SandboxOS.macos.matches))
        XCTAssertEqual(store.activeSandboxes.count, 2, "what runs is read for the whole account, for the switch's question")

        await store.narrow(to: .linux, historyOpen: true)
        XCTAssertEqual(store.totalCount, 3)
        XCTAssertTrue(store.historySandboxes.allSatisfy(SandboxOS.linux.matches))

        await store.narrow(to: .android, historyOpen: false)
        XCTAssertEqual(store.kindTotalCount, 0)
        XCTAssertEqual(store.historySandboxes, [])

        await store.narrow(to: nil, historyOpen: true)
        XCTAssertNil(store.kind)
        XCTAssertEqual(store.totalCount, 8)
        XCTAssertEqual(store.historySandboxes.count, 8)
    }

    func testAnOlderServersRowsNeverPassForOneTypes() async throws {
        let store = try model(echoes: false)
        await store.loadActive()
        await store.narrow(to: .macos, historyOpen: true)
        XCTAssertTrue(store.kindLoadFailed)
        XCTAssertNil(store.kindTotalCount)
        XCTAssertEqual(store.totalCount, 0)
        XCTAssertEqual(store.historySandboxes, [])
    }
}
