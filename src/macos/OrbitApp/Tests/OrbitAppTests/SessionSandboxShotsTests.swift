import SwiftUI
import XCTest
import OrbitKit
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

/// Both platforms render the production card over the same server capture.
@MainActor
final class SessionSandboxShotsTests: XCTestCase {
    private struct Capture: Decodable {
        let list, accountList, listAfterStop, listAfterDelete: [SessionSandbox]
    }

    func testLightAndDark() throws {
        #if os(iOS)
        let file = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "sandboxPayloads", withExtension: "json"))
        let width: CGFloat = UIScreen.main.bounds.width
        #else
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { root.deleteLastPathComponent() }
        let file = root.appendingPathComponent("web/src/test/sandboxPayloads.json")
        let width: CGFloat = 680
        #endif
        let capture = try JSONDecoder().decode(Capture.self, from: Data(contentsOf: file))
        let session = try XCTUnwrap(capture.list.first?.runsForSessionId)
        // A sandbox waiting for room (§16.8), from the queue's own capture.
        struct Queue: Decodable { let listRunningAndQueued: [SessionSandbox] }
        #if os(iOS)
        let queueFile = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "sandboxQueuePayloads", withExtension: "json"))
        #else
        let queueFile = file.deletingLastPathComponent().appendingPathComponent("sandboxQueuePayloads.json")
        #endif
        let queued = try JSONDecoder().decode(Queue.self, from: Data(contentsOf: queueFile)).listRunningAndQueued
        let waiting = try XCTUnwrap(queued.first { $0.state == "QUEUED" })
        // One running and the waiting one, as the panel orders them; the four that ended are left out of the picture.
        let live = queued.filter { $0.state == "RUNNING" || $0.state == "QUEUED" }.map { original in
            var row = original
            row.runsForSessionId = session
            return row
        }
        XCTAssertEqual(live.count, 2)
        XCTAssertEqual(waiting.queuePosition, 2)
        let running = capture.accountList.filter { $0.state == "RUNNING" }.map { original in
            var row = original
            row.runsForSessionId = session
            return row
        }
        let cases: [(String, [SessionSandbox]?, Bool)] = [
            ("One running, one stopped", capture.list, false),
            ("Three running", running, false),
            ("None running", capture.listAfterStop, false),
            ("Deleted only", capture.listAfterDelete.filter(\.deleted), false),
            ("Another session", capture.accountList.filter { $0.runsForSessionId != session }, false),
            ("Route disabled (404)", nil, false),
            ("Opened list", capture.list, true),
            ("After deletion", capture.listAfterDelete, true),
            ("Queued beside a running one", live, true),
            ("Queued beside a running one, folded", live, false),
            ("Only a queued one, folded", live.filter { $0.state == "QUEUED" }, false)
        ]
        let deletedAt = try XCTUnwrap(capture.listAfterDelete.first(where: \.deleted)?.purgedAt)
        let now = try XCTUnwrap(RelativeTime.parse(deletedAt)).addingTimeInterval(60)
        for scheme in [ColorScheme.light, .dark] {
            let gallery = VStack(alignment: .leading, spacing: 6) {
                ForEach(cases.indices, id: \.self) { index in
                    let (name, rows, opened) = cases[index]
                    Text(name).font(.caption).foregroundStyle(.secondary)
                    SandboxListCard(rows: SessionSandbox.ordered(rows ?? [], for: session), now: now, paused: true,
                                    stop: { _ in }, open: opened)
                }
            }
            .padding(12)
            .frame(width: width, alignment: .leading)
            .background(scheme == .dark ? Color.black : Color.white)
            .environment(\.colorScheme, scheme)

            let name = "sandboxes-" + (scheme == .dark ? "dark" : "light")
            #if os(iOS)
            let host = UIHostingController(rootView: gallery)
            host.safeAreaRegions = []
            let size = host.sizeThatFits(in: CGSize(width: width, height: 2000))
            let window = UIWindow(frame: CGRect(origin: .zero, size: size))
            window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
            window.rootViewController = host
            window.isHidden = false
            host.view.frame = window.bounds
            host.view.layoutIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.3))
            let image = UIGraphicsImageRenderer(size: size).image { _ in
                host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
            }
            let attachment = XCTAttachment(image: image)
            attachment.name = name
            attachment.lifetime = .keepAlways
            add(attachment)
            window.isHidden = true
            #else
            let host = NSHostingView(rootView: gallery)
            host.frame.size = host.fittingSize
            let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
            window.contentView = host
            window.orderFrontRegardless()
            RunLoop.main.run(until: Date().addingTimeInterval(0.3))
            let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: bitmap)
            if let output = ProcessInfo.processInfo.environment["SANDBOX_SHOTS_DIR"] {
                try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
                    .write(to: URL(fileURLWithPath: output).appendingPathComponent(name + "-mac.png"))
            }
            window.orderOut(nil)
            #endif
        }
    }
}
