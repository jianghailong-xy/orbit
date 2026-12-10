import AppKit
import OrbitKit
import SwiftUI
import WebKit
import XCTest
@testable import OrbitApp

/// Runtime macOS tests for HTML preview inside `FilePreviewPanel`, `AppModel.openHtmlPreviewLink`,
/// and sandboxed `WKWebView` Fit/100% `pageZoom`, plus real Retina screenshots written to
/// `src/macos/build/evidence/macos-html-preview/`.
@MainActor
final class MacHtmlPreviewTests: XCTestCase {

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/macos-html-preview")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("macos-html-preview")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func pump(_ duration: TimeInterval = 0.25) {
        RunLoop.main.run(until: Date().addingTimeInterval(duration))
    }

    private func findWebView(in root: NSView) -> WKWebView? {
        if let webView = root as? WKWebView { return webView }
        for subview in root.subviews {
            if let found = findWebView(in: subview) { return found }
        }
        return nil
    }

    /// Waits until a `WKWebView` exists inside `root`, finishes loading, and has its inline script DOM ready.
    private func waitForBoardLoaded(in root: NSView, timeout: TimeInterval = 10.0) async throws -> WKWebView {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let webView = findWebView(in: root), !webView.isLoading {
                if let count = try? await webView.evaluateJavaScript("document.querySelectorAll('.board-card').length") as? Int,
                   count == 3 {
                    return webView
                }
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTFail("Timed out waiting for WKWebView inline script to populate .board-card elements")
        throw NSError(domain: "MacHtmlPreviewTests", code: 1)
    }

    /// Captures the full `NSWindow` content view, compositing the live out-of-process `WKWebView`
    /// snapshot at its exact window coordinates so the rendered HTML board appears in the PNG.
    private func captureWindow(_ name: String, window: NSWindow, webView: WKWebView) async throws {
        let contentView = try XCTUnwrap(window.contentView)
        contentView.layoutSubtreeIfNeeded()
        pump(0.2)

        let bounds = contentView.bounds
        let baseRep = try XCTUnwrap(contentView.bitmapImageRepForCachingDisplay(in: bounds))
        contentView.cacheDisplay(in: bounds, to: baseRep)
        let baseImage = NSImage(size: bounds.size)
        baseImage.addRepresentation(baseRep)

        let webSnapshot: NSImage = try await withCheckedThrowingContinuation { continuation in
            let config = WKSnapshotConfiguration()
            config.rect = webView.bounds
            webView.takeSnapshot(with: config) { image, error in
                if let error {
                    continuation.resume(throwing: error)
                } else if let image {
                    continuation.resume(returning: image)
                } else {
                    continuation.resume(throwing: NSError(domain: "MacHtmlPreviewTests", code: 2))
                }
            }
        }

        let webFrameInWindow = webView.convert(webView.bounds, to: contentView)
        let drawY = contentView.isFlipped ? (bounds.height - webFrameInWindow.maxY) : webFrameInWindow.minY
        let drawRect = NSRect(x: webFrameInWindow.minX, y: drawY,
                              width: webFrameInWindow.width, height: webFrameInWindow.height)
        let scale: CGFloat = 2.0
        let pixelW = Int(bounds.width * scale)
        let pixelH = Int(bounds.height * scale)
        guard let compositeRep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: pixelW,
            pixelsHigh: pixelH,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else {
            XCTFail("Failed to allocate composite bitmap")
            return
        }
        compositeRep.size = bounds.size

        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: compositeRep)
        baseImage.draw(in: bounds)
        if let cg = NSGraphicsContext.current?.cgContext {
            cg.saveGState()
            let clipPath = CGPath(roundedRect: drawRect, cornerWidth: 8, cornerHeight: 8, transform: nil)
            cg.addPath(clipPath)
            cg.clip()
            webSnapshot.draw(in: drawRect, from: .zero, operation: .sourceOver, fraction: 1.0)
            cg.restoreGState()
        }
        NSGraphicsContext.restoreGraphicsState()

        let png = try XCTUnwrap(compositeRep.representation(using: .png, properties: [:]))
        let url = evidenceDir.appendingPathComponent("\(name).png")
        try png.write(to: url)
        XCTAssertGreaterThan(png.count, 10_000, "\(name).png looks unexpectedly small")
        print("SHOT \(url.path) (\(png.count) bytes)")
    }

    private static let sampleBoardHTML = """
    <!doctype html>
    <html lang="en">
    <head>
      <meta charset="utf-8" />
      <title>01-board.html</title>
      <style>
        * { box-sizing: border-box; }
        body {
          margin: 0;
          padding: 36px 40px 48px;
          background: #f5f6f8;
          color: #1f2329;
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
        }
        .header {
          background: #fff;
          border: 1px solid #e5e7eb;
          border-radius: 14px;
          padding: 24px 28px;
          margin-bottom: 24px;
        }
        .header h1 { margin: 0 0 8px; font-size: 26px; font-weight: 700; }
        .header p { margin: 0; color: #646a73; font-size: 15px; line-height: 1.5; }
        .badge-row { display: flex; gap: 8px; margin-top: 14px; }
        .badge {
          font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 999px;
          background: #eaf1ff; color: #3370ff; border: 1px solid #bcd3ff;
        }
        .badge.muted { background: #f1f1f4; color: #646a73; border-color: #dee0e3; }
        .grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 20px;
        }
        .board-card {
          background: #fff;
          border: 1px solid #e5e7eb;
          border-radius: 14px;
          padding: 22px 24px;
          box-shadow: 0 1px 2px rgba(0,0,0,0.03);
        }
        .card-eyebrow {
          font-size: 11px; font-weight: 700; text-transform: uppercase;
          letter-spacing: 0.06em; color: #3370ff; margin-bottom: 8px;
        }
        .board-card h2 { margin: 0 0 10px; font-size: 18px; }
        .board-card p { margin: 0 0 14px; font-size: 14px; color: #4e5969; line-height: 1.55; }
        .pill {
          display: inline-block; font-size: 12px; font-weight: 600;
          padding: 3px 9px; border-radius: 6px; background: #e8f6ec; color: #1a7f37;
        }
      </style>
    </head>
    <body>
      <div class="header">
        <h1>SubAgent Slot Queue Visibility — Design Board</h1>
        <p>Desktop 1440px board verifying inline script execution, 3-column grid layout under Fit scaling, and 1:1 layout under 100% zoom.</p>
        <div class="badge-row">
          <span class="badge">Draft for Review</span>
          <span class="badge muted">Web · macOS · iOS · Android</span>
          <span class="badge muted" id="viewport-badge">Viewport: measuring…</span>
        </div>
      </div>
      <div class="grid" id="cards"></div>
      <script>
        const items = [
          { eyebrow: 'Panel 1 · Queues', title: 'End-to-End Lifecycle', body: 'Contrasts Queue 1 (Start / Slot Queue) against Queue 2 (Response / Wake Queue).', status: 'Inline script rendered' },
          { eyebrow: 'Panel 2 · Card States', title: 'Calm Queued Chip', body: 'Shows a neutral queued badge with clock icon before switching to execution time.', status: 'Recommended (Option A)' },
          { eyebrow: 'Panel 3 · Capacity', title: 'Runner Slot Popover', body: 'Lists queued subagents alongside queued sessions when runner slots are full.', status: 'Web + macOS Parity' }
        ];
        const root = document.getElementById('cards');
        for (const item of items) {
          const el = document.createElement('div');
          el.className = 'board-card';
          el.innerHTML = '<div class="card-eyebrow">' + item.eyebrow + '</div><h2>' + item.title + '</h2><p>' + item.body + '</p><span class="pill">' + item.status + '</span>';
          root.appendChild(el);
        }
        function updateViewport() {
          document.getElementById('viewport-badge').textContent = 'CSS viewport: ' + window.innerWidth + 'px';
        }
        updateViewport();
        window.addEventListener('resize', updateViewport);
      </script>
    </body>
    </html>
    """

    // MARK: - Inline HTML preview links into AppModel.macFilePreview

    func testOpenHtmlPreviewLinkRoutesInlineChipsToFilePreviewPanel() {
        let app = AppModel()
        app.selectedSection = .agents
        app.selectedAgentID = "agent-1"
        app.selectedAgentSessionID = "session-1"

        let attachmentURL = AttachmentLink.htmlPreviewLinkURL(href: "orbit-attachment:att-1", name: "01-board.html")!
        XCTAssertTrue(app.openHtmlPreviewLink(attachmentURL, sessionID: "session-1"))
        XCTAssertEqual(app.macFilePreview?.key, "attachment:att-1")
        XCTAssertEqual(app.macFilePreview?.kind, .html)
        XCTAssertNil(app.macFilePreview?.path)

        // Second click toggles closed.
        XCTAssertTrue(app.openHtmlPreviewLink(attachmentURL, sessionID: "session-1"))
        XCTAssertNil(app.macFilePreview)

        // Checkout-relative HTML path opens as an artifact preview.
        let artifactURL = AttachmentLink.htmlPreviewLinkURL(href: "docs/mocks/board/01-board.html", name: "01-board.html")!
        XCTAssertTrue(app.openHtmlPreviewLink(artifactURL, sessionID: "session-1"))
        XCTAssertEqual(app.macFilePreview?.key, "artifact:docs/mocks/board/01-board.html")
        XCTAssertEqual(app.macFilePreview?.path, "docs/mocks/board/01-board.html")
        XCTAssertEqual(app.macFilePreview?.kind, .html)
    }

    // MARK: - Live WKWebView Fit vs 100% + Sandbox

    func testWKWebViewFitAndActualZoomSandboxAndCaptureScreenshots() async throws {
        _ = NSApplication.shared
        let app = AppModel()
        let request = FilePreviewRequest(
            key: "attachment:att-board",
            name: "01-board.html",
            path: nil,
            mime: "text/html",
            source: .attachment(id: "att-board"),
            kind: .html
        )
        let htmlData = Data(Self.sampleBoardHTML.utf8)

        let fitWindow = makeHostedWindow(
            size: NSSize(width: 1400, height: 860),
            app: app,
            request: request,
            backLabel: nil,
            expanded: false,
            zoom: .fit,
            data: htmlData
        )
        defer { fitWindow.orderOut(nil) }

        let fitWebView = try await waitForBoardLoaded(in: try XCTUnwrap(fitWindow.contentView))
        pump(0.35)

        let expectedScale = FilePreviewLogic.htmlFitScale(panelWidth: Double(fitWebView.bounds.width), zoom: .fit)
        XCTAssertLessThan(expectedScale, 0.55, "700pt docked panel should scale down from 1440px")
        XCTAssertEqual(Double(fitWebView.pageZoom), expectedScale, accuracy: 0.01,
                       "WKWebView.pageZoom must match Fit scale (viewportWidth / 1440)")

        let fitInnerWidth = try await fitWebView.evaluateJavaScript("window.innerWidth") as? Double ?? 0
        XCTAssertEqual(fitInnerWidth, 1440, accuracy: 8,
                       "CSS viewport width in Fit mode must lay out at desktop 1440px (got \(fitInnerWidth))")

        // Verify external navigation & popups are blocked.
        _ = try? await fitWebView.evaluateJavaScript("window.open('https://example.com', '_blank'); window.location.href = 'https://example.com';")
        pump(0.4)
        XCTAssertEqual(fitWebView.url?.absoluteString ?? "", "about:blank",
                       "Untrusted HTML must not navigate away from about:blank")

        try await captureWindow("01-macos-html-preview-fit", window: fitWindow, webView: fitWebView)

        let actualWindow = makeHostedWindow(
            size: NSSize(width: 1400, height: 860),
            app: app,
            request: request,
            backLabel: nil,
            expanded: false,
            zoom: .actual,
            data: htmlData
        )
        defer { actualWindow.orderOut(nil) }

        let actualWebView = try await waitForBoardLoaded(in: try XCTUnwrap(actualWindow.contentView))
        pump(0.35)

        XCTAssertEqual(Double(actualWebView.pageZoom), 1.0, accuracy: 0.005,
                       "100% zoom must render at pageZoom == 1.0")
        let actualInnerWidth = try await actualWebView.evaluateJavaScript("window.innerWidth") as? Double ?? 0
        XCTAssertEqual(actualInnerWidth, Double(actualWebView.bounds.width), accuracy: 8,
                       "CSS viewport width at 100% must match panel width")

        try await captureWindow("02-macos-html-preview-100pct", window: actualWindow, webView: actualWebView)
    }

    private func makeHostedWindow(
        size: NSSize,
        app: AppModel,
        request: FilePreviewRequest,
        backLabel: String?,
        expanded: Bool,
        zoom: FilePreviewZoom,
        data: Data
    ) -> NSWindow {
        let hostView = HStack(spacing: 0) {
            OrbitTokens.Palette.bgBase
                .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)
                .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous))
                .background { MacPanelSurface() }

            Spacer().frame(width: OrbitTokens.Space.panelGap)

            FilePreviewPanel(
                file: request,
                back: backLabel.map { FilePreviewBackTarget(label: $0, onBack: {}) },
                expanded: expanded,
                onExpandedChange: { _ in },
                onClose: {},
                preloadedData: data,
                initialZoom: zoom
            )
            .frame(width: expanded ? nil : 700)
            .frame(minWidth: expanded ? 0 : nil, maxWidth: expanded ? .infinity : nil, maxHeight: .infinity)
            .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous))
            .background { MacPanelSurface() }
        }
        .padding(OrbitTokens.Space.panelGap)
        .background(OrbitTokens.Palette.canvas)
        .frame(width: size.width, height: size.height)
        .environment(app)
        .environment(\.colorScheme, .light)

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = NSHostingView(rootView: hostView)
        window.orderBack(nil)
        window.contentView?.layoutSubtreeIfNeeded()
        return window
    }
}
