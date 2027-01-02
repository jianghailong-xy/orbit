import AppKit
import Network
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Verifies macOS Drive downloads end-to-end:
/// - clicking the row Download button in `SwiftUI.Table` (`NSTableView`) on both selected and unselected rows
///   fires the download immediately without opening `DriveFileViewer`,
/// - `DriveTableFit` fits the columns as soon as the hosting view moves into a window so the action column is never clipped,
/// - streaming downloads surface immediate start toast, live progress on `DriveModel.downloads` / `trayShown`,
///   duplicate-press protection, and clean user cancellation.
@MainActor
final class DriveDownloadTests: XCTestCase {

    private final class LoopbackDriveServer: @unchecked Sendable {
        private let listener: NWListener
        private let queue = DispatchQueue(label: "DriveDownloadTests.server")
        private let lock = NSLock()
        private var _downloadLinkRequests = 0
        private var _dlRequests = 0
        var holdDownloadChunks = false
        private var heldConnections: [NWConnection] = []

        var downloadLinkRequests: Int { lock.lock(); defer { lock.unlock() }; return _downloadLinkRequests }
        var dlRequests: Int { lock.lock(); defer { lock.unlock() }; return _dlRequests }

        private(set) var port: UInt16 = 0

        init() throws {
            let params = NWParameters.tcp
            let listener = try NWListener(using: params, on: .any)
            self.listener = listener
            let ready = DispatchSemaphore(value: 0)
            listener.stateUpdateHandler = { state in
                if case .ready = state { ready.signal() }
            }
            listener.newConnectionHandler = { [weak self] conn in
                self?.handle(conn)
            }
            listener.start(queue: queue)
            _ = ready.wait(timeout: .now() + 5)
            self.port = listener.port?.rawValue ?? 0
        }

        func stop() {
            lock.lock()
            let conns = heldConnections
            heldConnections.removeAll()
            lock.unlock()
            for c in conns { c.cancel() }
            listener.cancel()
        }

        func releaseHeldDownloads() {
            lock.lock()
            let conns = heldConnections
            heldConnections.removeAll()
            lock.unlock()
            let tail = Data(repeating: 0x42, count: 65536)
            for conn in conns {
                conn.send(content: tail, completion: .contentProcessed { _ in conn.cancel() })
            }
        }

        private func handle(_ conn: NWConnection) {
            conn.start(queue: queue)
            conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, _, _ in
                guard let self, let data, let head = String(data: data, encoding: .utf8) else {
                    conn.cancel()
                    return
                }
                let firstLine = head.split(separator: "\r\n").first.map(String.init) ?? ""
                let parts = firstLine.split(separator: " ")
                let method = parts.first.map(String.init) ?? "GET"
                let path = parts.dropFirst().first.map(String.init) ?? "/"

                if method == "GET" && path.hasPrefix("/api/drive/entries") {
                    let json = #"""
                    {
                      "folder": {"id":"root","parentId":null,"kind":"FOLDER","name":"Drive","sizeBytes":0,"mtime":"2027-01-02T05:09:00Z","currentVersionId":null,"seq":1,"createdAt":"2027-01-02T05:09:00Z","updatedAt":"2027-01-02T05:09:00Z","lastWriter":{"kind":"OWNER","sessionId":null,"runnerId":null,"at":"2027-01-02T05:09:00Z"}},
                      "entries": [
                        {"id":"f_mkv","parentId":"root","kind":"FILE","name":"鬼灭之刃 无限城篇 第01集.mkv","sizeBytes":131072,"mtime":"2027-01-02T05:09:00Z","currentVersionId":"v1","seq":1,"createdAt":"2027-01-02T05:09:00Z","updatedAt":"2027-01-02T05:09:00Z","lastWriter":{"kind":"AGENT","sessionId":"s1","runnerId":"r1","at":"2027-01-02T05:09:00Z"}}
                      ],
                      "nextCursor": null
                    }
                    """#
                    self.replyJSON(conn, status: 200, body: json)
                } else if method == "POST" && path.contains("/download-link") {
                    self.lock.lock()
                    self._downloadLinkRequests += 1
                    self.lock.unlock()
                    self.replyJSON(conn, status: 200, body: #"{"path":"/api/drive/dl/tok1","expiresAt":"2027-01-02T09:00:00Z"}"#)
                } else if method == "GET" && path.hasPrefix("/api/drive/dl/") {
                    self.lock.lock()
                    self._dlRequests += 1
                    let hold = self.holdDownloadChunks
                    self.lock.unlock()
                    if hold {
                        let firstHalf = Data(repeating: 0x41, count: 65536)
                        let header = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 131072\r\nConnection: close\r\n\r\n"
                        var packet = Data(header.utf8)
                        packet.append(firstHalf)
                        conn.send(content: packet, completion: .contentProcessed { [weak self] _ in
                            guard let self else { conn.cancel(); return }
                            self.lock.lock()
                            self.heldConnections.append(conn)
                            self.lock.unlock()
                        })
                    } else {
                        let bytes = Data(repeating: 0x41, count: 131072)
                        let header = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: \(bytes.count)\r\nConnection: close\r\n\r\n"
                        var packet = Data(header.utf8)
                        packet.append(bytes)
                        conn.send(content: packet, completion: .contentProcessed { _ in conn.cancel() })
                    }
                } else if method == "GET" && path.hasPrefix("/api/share-links") {
                    self.replyJSON(conn, status: 200, body: #"{"links":[]}"#)
                } else if method == "GET" && path.hasPrefix("/api/drive/usage") {
                    self.replyJSON(conn, status: 200, body: #"{"totalBytes":131072,"driveBytes":131072,"trashBytes":0,"otherBytes":0}"#)
                } else if method == "GET" && path.hasPrefix("/api/sessions/s1") {
                    self.replyJSON(conn, status: 200, body: #"{"id":"s1","title":"拆分视频为20分钟单集","status":"IDLE","createdAt":"2027-01-02T05:00:00Z","updatedAt":"2027-01-02T05:09:00Z"}"#)
                } else {
                    self.replyJSON(conn, status: 200, body: "{}")
                }
            }
        }

        private func replyJSON(_ conn: NWConnection, status: Int, body: String) {
            let bytes = Data(body.utf8)
            let header = "HTTP/1.1 \(status) OK\r\nContent-Type: application/json\r\nContent-Length: \(bytes.count)\r\nConnection: close\r\n\r\n"
            var packet = Data(header.utf8)
            packet.append(bytes)
            conn.send(content: packet, completion: .contentProcessed { _ in conn.cancel() })
        }
    }

    private func sendClick(in window: NSWindow, at windowPoint: NSPoint) throws {
        let down = try XCTUnwrap(NSEvent.mouseEvent(
            with: .leftMouseDown,
            location: windowPoint,
            modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber,
            context: nil,
            eventNumber: 1,
            clickCount: 1,
            pressure: 1.0
        ))
        let up = try XCTUnwrap(NSEvent.mouseEvent(
            with: .leftMouseUp,
            location: windowPoint,
            modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime + 0.02,
            windowNumber: window.windowNumber,
            context: nil,
            eventNumber: 2,
            clickCount: 1,
            pressure: 0.0
        ))
        window.sendEvent(down)
        window.sendEvent(up)
    }

    private func spinRunLoopOnce(hosting: NSView?) {
        RunLoop.main.run(until: Date().addingTimeInterval(0.01))
        hosting?.layoutSubtreeIfNeeded()
    }

    /// Yields the `@MainActor` serial queue (`DispatchQueue.main`) AND spins `RunLoop.main` so queued
    /// `DispatchQueue.main.async` blocks (`DriveTableFit`), SwiftUI `.onChange` column updates, and `@MainActor`
    /// download `Task`s all progress inside an `async` `@MainActor` XCTest.
    private func pumpMain(ticks: Int, hosting: NSView? = nil) async {
        for _ in 0..<ticks {
            try? await Task.sleep(nanoseconds: 25_000_000)
            spinRunLoopOnce(hosting: hosting)
        }
    }

    private func findTableView(in root: NSView) -> NSTableView? {
        if let table = root as? NSTableView, table.numberOfColumns >= 3 { return table }
        for sub in root.subviews {
            if let found = findTableView(in: sub) { return found }
        }
        return nil
    }

    private func findRowDownloadButton(in root: NSView) -> NSButton? {
        if let button = root as? NSButton, button.accessibilityIdentifier() == "drive-row-download" {
            return button
        }
        for sub in root.subviews {
            if let found = findRowDownloadButton(in: sub) { return found }
        }
        return nil
    }

    func testClickingDownloadButtonOnSelectedDriveRowTriggersDownload() async throws {
        _ = NSApplication.shared
        let server = try LoopbackDriveServer()
        defer { server.stop() }

        let tempDownloads = FileManager.default.temporaryDirectory
            .appendingPathComponent("DriveDownloadTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDownloads, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDownloads) }

        let baseURL = URL(string: "http://127.0.0.1:\(server.port)")!
        let tokens = InMemoryTokenStore()
        tokens.setToken("test-token", for: baseURL)

        let app = AppModel()
        let model = DriveModel(baseURL: baseURL, tokenStore: tokens)
        model.downloadsFolder = { tempDownloads }
        model.showsDownloadsInFinder = false
        var toasts: [(String, String?, ToastTone)] = []
        model.onToast = { msg, sub, tone, _ in toasts.append((msg, sub, tone)) }
        app.seedDriveForTesting(model)

        await model.reload()
        XCTAssertEqual(model.rows.count, 1)
        // Select the row (matching the blue selected row in the user's screenshot).
        model.selection = ["f_mkv"]

        let size = CGSize(width: 1100, height: 480)
        let root = DriveContentColumn()
            .environment(app)
            .frame(width: size.width, height: size.height)
        let hosting = NSHostingView(rootView: root)
        hosting.frame = CGRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }

        await pumpMain(ticks: 25, hosting: hosting)

        let table = try XCTUnwrap(findTableView(in: hosting), "Drive NSTableView not found")
        XCTAssertEqual(table.numberOfRows, 1)
        let actionsCol = table.numberOfColumns - 1
        let cellView = try XCTUnwrap(table.view(atColumn: actionsCol, row: 0, makeIfNecessary: true))
        let button = try XCTUnwrap(findRowDownloadButton(in: cellView), "Expected real AppKit NSButton for row download")
        XCTAssertFalse(button.isHidden)

        let windowPoint = button.convert(NSPoint(x: button.bounds.midX, y: button.bounds.midY), to: nil)
        XCTAssertTrue(hosting.bounds.contains(hosting.convert(windowPoint, from: nil)),
                      "DriveTableFit must keep the row Download button inside the visible pane, got windowPoint=\(windowPoint)")
        let contentView = try XCTUnwrap(window.contentView)
        let superview = try XCTUnwrap(contentView.superview)
        let hitView = contentView.hitTest(superview.convert(windowPoint, from: nil))
        XCTAssertTrue(hitView === button, "Expected hitTest to land directly on NSButton, got \(String(describing: hitView))")

        try sendClick(in: window, at: windowPoint)

        let savedFile = tempDownloads.appendingPathComponent("鬼灭之刃 无限城篇 第01集.mkv")
        for _ in 0..<60 {
            await pumpMain(ticks: 1, hosting: hosting)
            if FileManager.default.fileExists(atPath: savedFile.path) { break }
        }

        XCTAssertEqual(server.downloadLinkRequests, 1)
        XCTAssertEqual(server.dlRequests, 1)
        XCTAssertTrue(FileManager.default.fileExists(atPath: savedFile.path), "Downloaded file missing at \(savedFile.path)")
        XCTAssertNil(model.viewing, "Clicking Download button must not open the full-window viewer")
        XCTAssertGreaterThanOrEqual(toasts.count, 2, "Expected immediate start toast + completion toast, got \(toasts)")
        XCTAssertEqual(toasts.first?.0, "Downloading 鬼灭之刃 无限城篇 第01集.mkv")
        XCTAssertEqual(toasts.last?.0, "Downloaded 鬼灭之刃 无限城篇 第01集.mkv")
    }

    @Observable
    final class HoverProbe {
        var rowID: String?
    }

    private struct HoverableDriveHost: View {
        let app: AppModel
        let probe: HoverProbe

        var body: some View {
            DriveContentColumn()
                .environment(app)
                .environment(\.driveRowHoverProbeID, probe.rowID)
        }
    }

    func testClickingDownloadButtonOnUnselectedRowDownloadsWithoutOpeningViewer() async throws {
        _ = NSApplication.shared
        let server = try LoopbackDriveServer()
        defer { server.stop() }

        let tempDownloads = FileManager.default.temporaryDirectory
            .appendingPathComponent("DriveDownloadUnselected-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDownloads, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDownloads) }

        let baseURL = URL(string: "http://127.0.0.1:\(server.port)")!
        let tokens = InMemoryTokenStore()
        tokens.setToken("test-token", for: baseURL)

        let app = AppModel()
        let model = DriveModel(baseURL: baseURL, tokenStore: tokens)
        model.downloadsFolder = { tempDownloads }
        model.showsDownloadsInFinder = false
        app.seedDriveForTesting(model)

        await model.reload()
        // Keep the row completely unselected from the start, then transition hover on AFTER mount.
        XCTAssertTrue(model.selection.isEmpty)
        let probe = HoverProbe()

        let size = CGSize(width: 1100, height: 480)
        let root = HoverableDriveHost(app: app, probe: probe)
            .frame(width: size.width, height: size.height)
        let hosting = NSHostingView(rootView: root)
        hosting.frame = CGRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }

        await pumpMain(ticks: 25, hosting: hosting)

        let table = try XCTUnwrap(findTableView(in: hosting))
        let actionsCol = table.numberOfColumns - 1
        let cellView = try XCTUnwrap(table.view(atColumn: actionsCol, row: 0, makeIfNecessary: true))
        let button = try XCTUnwrap(findRowDownloadButton(in: cellView))
        XCTAssertTrue(button.isHidden, "Unselected, unhovered row must hide row actions")

        // Hover row after mount while keeping selection empty: Observation updates `DriveRowActionsCell` inside NSTableView.
        probe.rowID = "f_mkv"
        await pumpMain(ticks: 15, hosting: hosting)
        XCTAssertFalse(button.isHidden, "Hovering an unselected row must reveal its Download button")

        let windowPoint = button.convert(NSPoint(x: button.bounds.midX, y: button.bounds.midY), to: nil)
        let contentView = try XCTUnwrap(window.contentView)
        let superview = try XCTUnwrap(contentView.superview)
        let hitView = contentView.hitTest(superview.convert(windowPoint, from: nil))
        XCTAssertTrue(hitView === button, "Expected hitTest on hovered unselected row to land on NSButton, got \(String(describing: hitView))")

        try sendClick(in: window, at: windowPoint)

        let savedFile = tempDownloads.appendingPathComponent("鬼灭之刃 无限城篇 第01集.mkv")
        for _ in 0..<60 {
            await pumpMain(ticks: 1, hosting: hosting)
            if FileManager.default.fileExists(atPath: savedFile.path) { break }
        }

        XCTAssertEqual(server.downloadLinkRequests, 1)
        XCTAssertTrue(FileManager.default.fileExists(atPath: savedFile.path))
        XCTAssertNil(model.viewing, "Clicking Download on an unselected row must never open DriveFileViewer")
    }

    func testStreamingDownloadTracksLiveProgressDeduplicatesAndCancelsCleanly() async throws {
        _ = NSApplication.shared
        let server = try LoopbackDriveServer()
        server.holdDownloadChunks = true
        defer { server.stop() }

        let tempDownloads = FileManager.default.temporaryDirectory
            .appendingPathComponent("DriveDownloadStream-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDownloads, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDownloads) }

        let baseURL = URL(string: "http://127.0.0.1:\(server.port)")!
        let tokens = InMemoryTokenStore()
        tokens.setToken("test-token", for: baseURL)

        let model = DriveModel(baseURL: baseURL, tokenStore: tokens)
        model.downloadsFolder = { tempDownloads }
        model.showsDownloadsInFinder = false
        var toasts: [(String, String?, ToastTone)] = []
        model.onToast = { msg, sub, tone, _ in toasts.append((msg, sub, tone)) }

        await model.reload()
        let entry = try XCTUnwrap(model.rows.first)

        // Start streaming download; first 64 KiB of 128 KiB arrives and server holds the connection.
        model.startDownload(entry)
        XCTAssertNotNil(model.activeDownload(for: entry.id), "Active download should be published synchronously on press")
        XCTAssertTrue(model.trayShown, "Toolbar transfer ring should show immediately when download starts")

        for _ in 0..<60 {
            try? await Task.sleep(nanoseconds: 50_000_000)
            if (model.activeDownload(for: entry.id)?.receivedBytes ?? 0) > 0 { break }
        }

        let active = try XCTUnwrap(model.activeDownload(for: entry.id))
        XCTAssertGreaterThan(active.receivedBytes, 0, "Expected streaming byte progress before completion")
        XCTAssertEqual(active.totalBytes, 131072)

        // Pressing Download again while already downloading must not spawn a second HTTP download.
        model.startDownload(entry)
        try? await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(server.downloadLinkRequests, 1, "Duplicate press must not start a second concurrent download")

        // User cancels from the transfer popover: cleans up without emitting an error toast.
        model.cancelDownload(active.id)
        try? await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertNil(model.activeDownload(for: entry.id))
        XCTAssertFalse(toasts.contains { $0.2 == .error }, "User cancellation must not show a failure toast: \(toasts)")
    }
}
