import SwiftUI
import XCTest
import OrbitKit
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

/// The owner's requests in a team (docs/team-design.md §5): one person answers, the others read whose answer it is with
/// the buttons off, and an answered one says "by you" to whoever answered it alone. The production cards, read through the
/// accessibility tree. Android: `TeamOwnerRequestCardTest`.
@MainActor
final class TeamOwnerRequestCardsTests: XCTestCase {
    private static let me = "0190a000-0000-7000-8000-000000000001"
    private static let mei = "0190a000-0000-7000-8000-000000000002"
    private static let acme = "0190a000-0000-7000-8000-00000000000a"
    private static let answersToMei = "Answers to Mei. Only the person in charge decides."

    override func tearDown() async throws { AccountReader.userID = nil }

    private struct Node { let text: String; let button: Bool; let enabled: Bool; let frame: CGRect }

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    /// The app signed in as `reader`, in Acme with Mei.
    private func app(reader: String) async throws -> AppModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [MembersURLProtocol.self]
        let app = AppModel()
        app.user = try decode(User.self, #"{"id":"\#(reader)","email":"reader@acme.test"}"#)
        app.accounts.enter(APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                                     account: Self.acme, session: URLSession(configuration: configuration)))
        app.accounts.restore(try decode([AccountSummary].self, """
        [{"id":"\(Self.acme)","kind":"TEAM","name":"Acme","slug":"acme","role":"MEMBER","memberCount":2,"waitingCount":0}]
        """))
        await app.accounts.loadTeam()
        XCTAssertEqual(app.accounts.members?.members.count, 2)
        return app
    }

    private func reopen(_ more: String) throws -> OwnerRequest {
        try request("d1", "PROJECT_REOPEN", "Reopen project “Share”?", #"{"projectId":"p1","statusAtAsk":"DONE","askers":[]}"#, more)
    }
    private func settings(_ more: String) throws -> OwnerRequest {
        try request("d2", "SETTINGS_CHANGE", "Change 1 setting?",
                    #"{"changes":[{"key":"translationEnabled","from":false,"to":true,"tier":1}]}"#, more)
    }
    private func confirm(_ more: String) throws -> OwnerRequest { try request("d3", "CONFIRM", "Is the bucket public?", "null", more) }
    private func request(_ id: String, _ kind: String, _ title: String, _ payload: String, _ more: String) throws -> OwnerRequest {
        try decode(OwnerRequest.self, """
        {"id":"0195f3a2-0000-7000-8000-0000000000\(id)","kind":"\(kind)","title":"\(title)","why":"Because.","blocksTaskIds":[],
         "askedBySessionId":"0195f3a2-0000-7000-8000-0000000000aa","createdAt":"2026-12-28T07:00:00.000Z","payload":\(payload),\(more)}
        """)
    }
    private func pending(you: Bool) -> String {
        #""state":"PENDING","decider":{"userId":"\#(Self.mei)","admins":false,"you":\#(you)}"#
    }
    private func answered(_ state: String) -> String {
        // The server still says who answers it.
        #""state":"\#(state)","resolvedAt":"2026-12-28T08:00:00.000Z","resolvedByUserId":"\#(Self.mei)","decider":{"userId":"\#(Self.mei)","admins":false,"you":false}"#
    }

    // MARK: whose answer it is

    func testAnotherMemberReadsWhoseAnswerItIsWithTheButtonsOff() async throws {
        let app = try await app(reader: Self.me)
        for (request, buttons) in [(try reopen(pending(you: false)), ["Reopen", "💬 Chat about this"]),
                                   (try settings(pending(you: false)), ["Save changes", "💬 Chat about this"])] {
            let nodes = try await draw(request, in: app, name: "another-member-\(request.kind.rawValue)")
            // The strip is one element, and Mei's mark in it reads first: "M, Answers to Mei. …".
            XCTAssertEqual(nodes.filter { $0.text == Self.answersToMei || $0.text == "M, \(Self.answersToMei)" }.count, 1, "\(nodes)")
            for button in buttons { XCTAssertEqual(enabled(button, nodes), [false], "\(button): \(nodes)") }
        }
    }

    func testThePersonInChargeAnswersAsBefore() async throws {
        let app = try await app(reader: Self.mei)
        for (request, buttons) in [(try reopen(pending(you: true)), ["Reopen", "💬 Chat about this"]),
                                   (try settings(pending(you: true)), ["Save changes", "💬 Chat about this"])] {
            let nodes = try await draw(request, in: app, name: "in-charge-\(request.kind.rawValue)")
            XCTAssertFalse(nodes.contains { $0.text.contains("Answers to") }, "\(nodes)")
            for button in buttons { XCTAssertEqual(enabled(button, nodes), [true], "\(button): \(nodes)") }
        }
    }

    // MARK: who answered

    func testAnAnsweredRequestNamesTheMemberToTheOthersAndSaysByYouToThem() async throws {
        let another = try await app(reader: Self.me), answerer = try await app(reader: Self.mei)
        for state in ["DONE", "DECLINED"] {
            for request in [try reopen(answered(state)), try settings(answered(state)), try confirm(answered(state))] {
                AccountReader.userID = Self.me
                let name = "\(request.kind.rawValue)-\(state)"
                let theirs = try await draw(request, in: another, name: "answered-\(name)")
                XCTAssertTrue(theirs.contains { $0.text.contains("by Mei") }, "\(name): \(theirs)")
                XCTAssertFalse(theirs.contains { $0.text.contains("by you") || $0.text.contains("Answers to") }, "\(name): \(theirs)")
                AccountReader.userID = Self.mei
                let own = try await draw(request, in: answerer, name: "answered-own-\(name)")
                XCTAssertFalse(own.contains { $0.text.contains("by Mei") }, "\(name): \(own)")
                if request.kind == .confirm { XCTAssertTrue(own.contains { $0.text.contains("by you") }, "\(name): \(own)") }
            }
        }
    }

    #if os(macOS)
    /// The narrowest a conversation draws a card on the Mac: a 320pt chat panel less its two 14pt gutters.
    private static let narrowest: CGFloat = 292

    /// A long name goes under the title and outcome where it does not fit beside them; a short one stays at the right.
    func testALongNameLeavesTheTitleReadable() async throws {
        defer { MembersURLProtocol.mei = MembersURLProtocol.named("Mei") }
        AccountReader.userID = Self.me
        let title = "Confirm the DNS change for the staging load balancer"
        for (name, member) in [("Mei", MembersURLProtocol.named("Mei")),
                               ("Christopher Anderson", MembersURLProtocol.named("Christopher Anderson")),
                               ("Alexandria Montgomery-Fitzgerald", MembersURLProtocol.named("Alexandria Montgomery-Fitzgerald")),
                               ("christopher.anderson@example.com", #""email":"christopher.anderson@example.com""#)] {
            MembersURLProtocol.mei = member
            let app = try await app(reader: Self.me)
            let request = try request("d3", "CONFIRM", title, "null", answered("DONE") + #","resolvedClient":"macos""#)
            for width in [Self.narrowest, 688] {
                let nodes = try await draw(request, in: app, name: "long-name-\(name)-\(Int(width))", width: width + 32)
                let asked = try XCTUnwrap(nodes.first { $0.text == title }, "\(nodes)").frame
                let by = try XCTUnwrap(nodes.first { $0.text.hasPrefix("by \(name) · ") }, "\(nodes)").frame
                let told = "\(name) at \(width): title \(asked), by \(by)"
                XCTAssertFalse(asked.intersects(by), told)
                if name == "Mei" || width > Self.narrowest {
                    XCTAssertGreaterThanOrEqual(asked.width, 90, told)
                    XCTAssertGreaterThanOrEqual(by.minX, asked.maxX, told)
                } else {
                    XCTAssertGreaterThanOrEqual(asked.width, width * 0.6, told)
                    XCTAssertEqual(by.minX, asked.minX, accuracy: 1, told)
                    XCTAssertLessThanOrEqual(by.width, width - 28, told)
                }
            }
        }
    }

    /// When a key goes is read whole on the narrowest card, on as many lines as it needs; a wide card keeps it on one.
    func testAKeysExpiryIsReadWholeOnTheNarrowestCard() async throws {
        let app = try await app(reader: Self.mei)
        let grant = #""secretScope":"TASK","secretGrant":{"state":"ACTIVE","exposure":"ENV","expiresAt":"2027-12-28T10:55:00.000Z","runnerOnline":true}"#
        let request = try request("d4", "SECRET", "Add a deploy key", "null", answered("DONE") + "," + grant)
        var heights: [CGFloat] = []
        for width in [Self.narrowest, 688] {
            let nodes = try await draw(request, in: app, name: "key-expiry-\(Int(width))", width: width + 32)
            let line = try XCTUnwrap(nodes.first { $0.text.hasPrefix("Key is in · expires ") }, "\(nodes)")
            let font = NSFont.systemFont(ofSize: 11)
            let needed = (line.text as NSString).size(withAttributes: [.font: font]).width
            let lines = (line.frame.height / 13).rounded(.down)
            XCTAssertGreaterThanOrEqual(line.frame.width * lines, needed, "\(line) at \(width)")
            heights.append(line.frame.height)
        }
        XCTAssertGreaterThan(heights[0], heights[1], "it wraps where it does not fit, and only there")
    }
    #endif

    // MARK: drawing and reading

    private func enabled(_ button: String, _ nodes: [Node]) -> [Bool] {
        nodes.filter { $0.button && $0.text.hasPrefix(button) }.map(\.enabled)
    }

    /// The card as a conversation draws it, with its picture attached to the result.
    private func draw(_ request: OwnerRequest, in app: AppModel, name: String, width: CGFloat = 640) async throws -> [Node] {
        let model = OwnerRequestsModel(baseURL: URL(string: "http://127.0.0.1:9")!, tokenStore: InMemoryTokenStore())
        let root = OwnerRequestContent(model: model, request: request).environment(app)
            .fixedSize(horizontal: false, vertical: true).padding(16)
        #if os(iOS)
        enableAccessibility()
        let host = UIHostingController(rootView: root.frame(width: 390).background(Color(uiColor: .systemBackground)))
        host.safeAreaRegions = []
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 700))
        window.rootViewController = host
        window.isHidden = false
        host.view.layoutIfNeeded()
        try await Task.sleep(nanoseconds: 500_000_000)
        let picture = XCTAttachment(image: UIGraphicsImageRenderer(size: window.bounds.size).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        })
        let nodes = read(host.view)
        window.isHidden = true
        #else
        _ = NSApplication.shared.perform(NSSelectorFromString("accessibilitySetValue:forAttribute:"),
                                         with: kCFBooleanTrue, with: "AXEnhancedUserInterface")
        let host = NSHostingView(rootView: root.frame(width: width).background(Color(nsColor: .windowBackgroundColor)))
        host.frame.size = host.fittingSize
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderFrontRegardless()
        _ = host.accessibilityChildren()
        try await Task.sleep(nanoseconds: 500_000_000)
        host.layoutSubtreeIfNeeded()
        let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        let image = NSImage(size: host.bounds.size)
        image.addRepresentation(bitmap)
        let picture = XCTAttachment(image: image)
        let nodes = read(host)
        window.orderOut(nil)
        #endif
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
        XCTAssertFalse(nodes.isEmpty, "\(name): the accessibility tree is empty")
        return nodes
    }

    #if os(iOS)
    /// SwiftUI builds its accessibility elements only while something reads them, as a UI test would.
    private func enableAccessibility() {
        typealias SetEnabled = @convention(c) (Int32) -> Void
        guard let library = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW),
              let symbol = dlsym(library, "_AXSSetAutomationEnabled") else { return XCTFail("no accessibility automation") }
        unsafeBitCast(symbol, to: SetEnabled.self)(1)
    }

    private func read(_ root: NSObject) -> [Node] {
        var nodes: [Node] = [], queue = [root], seen = Set<ObjectIdentifier>()
        while !queue.isEmpty {
            let element = queue.removeFirst()
            guard seen.insert(ObjectIdentifier(element)).inserted else { continue }
            if element.isAccessibilityElement, let label = element.accessibilityLabel {
                let traits = element.accessibilityTraits
                nodes.append(Node(text: label, button: traits.contains(.button), enabled: !traits.contains(.notEnabled),
                                  frame: element.accessibilityFrame))
            }
            queue += (element.accessibilityElements ?? []).compactMap { $0 as? NSObject }
            if let view = element as? UIView { queue += view.subviews }
        }
        return nodes
    }
    #else
    /// SwiftUI's elements answer these selectors without conforming to `NSAccessibilityProtocol`, so they are asked by name.
    private func read(_ root: NSObject) -> [Node] {
        var nodes: [Node] = [], queue = [root], seen = Set<ObjectIdentifier>()
        let value = NSSelectorFromString("accessibilityValue")
        while !queue.isEmpty {
            let next = queue.removeFirst()
            guard seen.insert(ObjectIdentifier(next)).inserted else { continue }
            let element: AnyObject = next
            let texts: [String?] = [element.accessibilityLabel?(), element.accessibilityTitle?(),
                                    next.responds(to: value) ? next.perform(value)?.takeUnretainedValue() as? String : nil]
            if let text = texts.compactMap({ $0 }).first(where: { !$0.isEmpty }) {
                let role: NSAccessibility.Role? = element.accessibilityRole?()
                nodes.append(Node(text: text, button: role == .button, enabled: element.isAccessibilityEnabled?() ?? false,
                                  frame: element.accessibilityFrame?() ?? .zero))
            }
            let children: [Any]? = element.accessibilityChildren?()
            queue += (children ?? []).compactMap { $0 as? NSObject }
        }
        return nodes
    }
    #endif
}

/// Answers `GET /account/members` with the reader and Mei, and nothing else.
private final class MembersURLProtocol: URLProtocol, @unchecked Sendable {
    static func named(_ name: String) -> String { #""name":"\#(name)""# }
    /// What the team's list says Mei is called.
    nonisolated(unsafe) static var mei = named("Mei")

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let members = request.url?.path.hasSuffix("/account/members") == true
        let body = """
        {"members":[{"userId":"0190a000-0000-7000-8000-000000000001","role":"MEMBER","name":"Hailong"},
         {"userId":"0190a000-0000-7000-8000-000000000002","role":"MEMBER",\(Self.mei)}],"invites":[]}
        """
        let response = HTTPURLResponse(url: request.url!, statusCode: members ? 200 : 404, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((members ? body : "{}").utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
