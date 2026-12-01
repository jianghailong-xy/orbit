import Foundation
import OrbitKit
import XCTest
@testable import OrbitApp

private final class DriveChatURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: ((URLRequest) throws -> Data)?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            guard let handler = Self.handler, let url = request.url else { throw URLError(.badServerResponse) }
            let data = try handler(request)
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

@MainActor
final class DriveChatCloudTests: XCTestCase {
    func testNewComposerSendsWithOrWithoutAHiddenWorkspace() async throws {
        for workspace in ["null", #"{"id":"hidden","name":"Drive Chat"}"#] {
            let first = workspace == "null"
            let cloud = """
            {"state":"ASLEEP","runner":"Orbit Cloud","online":false,"runnerId":"cloud",
             "seed":{"engine":"claude","provider":"claude","providerBuiltin":true,"model":"claude-opus-4-8","effort":null}}
            """
            let sent = expectation(description: "The composer posts its first turn (first workspace: \(first))")
            DriveChatURLProtocol.handler = { request in
                switch (request.httpMethod, request.url?.path) {
                case ("GET", "/api/drive/chats"):
                    return Data(#"{"workspace":\#(workspace),"cloud":\#(cloud),"chats":[],"fab":{},"more":false}"#.utf8)
                case ("POST", "/api/drive/chats"):
                    let body = try Self.body(of: request)
                    XCTAssertEqual(body["text"] as? String, "Find the lease")
                    XCTAssertEqual(body["model"] as? String, "claude-opus-4-8")
                    XCTAssertNotNil(body["clientTurnId"])
                    XCTAssertNil(body["workspaceId"])
                    XCTAssertNil(body["engine"])
                    sent.fulfill()
                    return Data(#"{"sessionId":"S1","workspace":{"id":"hidden","name":"Drive Chat"}}"#.utf8)
                default:
                    XCTFail("Unexpected request \(request)")
                    throw URLError(.unsupportedURL)
                }
            }
            defer { DriveChatURLProtocol.handler = nil }

            let url = try XCTUnwrap(URL(string: "https://drive-chat.test"))
            let tokens = InMemoryTokenStore()
            let configuration = URLSessionConfiguration.ephemeral
            configuration.protocolClasses = [DriveChatURLProtocol.self]
            let chat = WikiChatModel(baseURL: url, tokenStore: tokens, origin: .drive,
                                     session: URLSession(configuration: configuration))
            await chat.load(spaceID: DriveChatLogic.scope)
            XCTAssertEqual(chat.driveRead?.workspace == nil, first)
            let seed = try XCTUnwrap(DriveChatLogic.composerSeed(chat.driveRead?.cloud))
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: directory) }
            let registry = ConsoleRegistry(baseURL: url, tokenStore: tokens, store: FileTranscriptStore(directory: directory))
            let console = registry.driveDraftModel(seed: seed, runnerID: "cloud", agents: nil, accountDefaultEffort: nil)
            XCTAssertEqual(console.engine, "claude")
            XCTAssertEqual(console.modelID, "claude-opus-4-8")
            XCTAssertNil(console.agentID)
            var composing = WikiChatComposing(context: { nil }, driveContext: { chat.driveContext }, accepted: { chat.sent() })
            composing.create = { message in
                await chat.create(spaceID: DriveChatLogic.scope, workspaceID: nil, message)
            }
            console.wikiChat = composing
            console.composerText = "Find the lease"
            XCTAssertTrue(console.canSend)
            await console.send()
            await fulfillment(of: [sent], timeout: 2)
            XCTAssertEqual(chat.chat, "S1")
            XCTAssertTrue(console.composerText.isEmpty)
        }
    }

    func testSessionFromTheListOpensWithTheHiddenWorkspaceAndRecordedEngine() async throws {
        DriveChatURLProtocol.handler = { request in
            switch request.url?.path {
            case "/api/agents":
                return Data("[]".utf8)
            case "/api/agents/hidden":
                return Data(#"{"id":"hidden","name":"Drive Chat","runnerId":"cloud"}"#.utf8)
            case "/api/sessions/S1":
                return Data(#"{"id":"S1","title":"Find the lease","status":"AWAITING_INPUT","agentId":"hidden","engine":"claude","provider":"claude","model":"claude-opus-4-8","openedBy":"DRIVE_CHAT"}"#.utf8)
            default:
                throw URLError(.unsupportedURL)
            }
        }
        defer { DriveChatURLProtocol.handler = nil }
        let url = try XCTUnwrap(URL(string: "https://drive-chat.test"))
        let tokens = InMemoryTokenStore()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [DriveChatURLProtocol.self]
        let transport = URLSession(configuration: configuration)
        let api = APIClient(baseURL: url, tokenStore: tokens, session: transport)
        let listed = try await api.agents()
        XCTAssertTrue(listed.isEmpty)
        let workspace = try await api.agent("hidden")
        XCTAssertEqual(workspace.name, "Drive Chat")
        let session = try await api.session("S1")
        let app = AppModel()
        app.openSessionRow(session)
        XCTAssertEqual(app.nav.focusedConsoleSessionID, session.id)
        let attachments = AttachmentImageStore(baseURL: url, tokenStore: tokens)
        let console = ConsoleModel(sessionID: session.id, agentID: session.agentId,
                                   baseURL: url, tokenStore: tokens, attachments: attachments, session: transport)
        console.seedSessionContext(session, modelCatalog: nil, runtimeDefaultModels: nil,
                                   configuredProviders: [], configuredProvidersLoaded: true,
                                   providerPools: [], sharedPools: [])
        XCTAssertEqual(console.agentID, workspace.id)
        XCTAssertEqual(console.engine, "claude")
        XCTAssertEqual(console.modelID, "claude-opus-4-8")
        await console.refreshCapabilities()
        console.composerText = "When does it end?"
        XCTAssertTrue(console.canSend)
    }

    nonisolated private static func body(of request: URLRequest) throws -> [String: Any] {
        var data = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                guard count > 0 else { break }
                data.append(contentsOf: buffer.prefix(count))
            }
        }
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
}
