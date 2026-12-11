import AppKit
import Foundation
import XCTest
import OrbitKit
@testable import OrbitApp

private final class StagedImageUploadURLProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard request.httpMethod == "POST", request.url!.path.hasSuffix("/attachments") else {
            return respond(404, "")
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.25) {
            self.respond(201, #"{"id":"att-preview-1"}"#)
        }
    }

    override func stopLoading() {}

    private func respond(_ status: Int, _ body: String) {
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
final class ComposerImagePreviewTests: XCTestCase {
    private func makeDraft() throws -> ConsoleModel {
        let agent = try JSONDecoder().decode(Agent.self, from: Data(#"""
        {"id":"a1","name":"orbit-ws01","provider":"claude","runnerId":"hpc","enabled":true,"enableWorktree":false,
         "effort":"","workDir":"/root/orbit","appendSystemPrompt":"","workDirExists":true,"workDirIsGit":true}
        """#.utf8))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StagedImageUploadURLProtocol.self]
        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        return ConsoleModel(draftFor: agent, defaultModel: "claude-opus-5-5", baseURL: baseURL, tokenStore: tokens,
                            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
                            session: URLSession(configuration: configuration))
    }

    private func makePNG(width: Int, height: Int) throws -> Data {
        let rep = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: width,
            pixelsHigh: height,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ))
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        NSColor.systemBlue.setFill()
        NSRect(x: 0, y: 0, width: width, height: height).fill()
        NSGraphicsContext.restoreGraphicsState()
        return try XCTUnwrap(rep.representation(using: .png, properties: [:]))
    }

    func testStagedPreviewImageReturnsFullResolutionWhileUploadingAndAfterUpload() async throws {
        let console = try makeDraft()
        let png = try makePNG(width: 320, height: 200)
        console.attach(filename: "shot.png", mimeType: "image/png", data: png)

        let uploading = try XCTUnwrap(console.pendingAttachments.first)
        XCTAssertNil(uploading.remoteID)
        let inFlight = try XCTUnwrap(console.stagedPreviewImage(for: uploading))
        XCTAssertEqual(Int(inFlight.size.width), 320, "preview while uploading must use full resolution, not 96px thumbnail")
        XCTAssertEqual(Int(inFlight.size.height), 200)

        for _ in 0..<100 where console.pendingAttachments.first?.remoteID == nil {
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
        let uploaded = try XCTUnwrap(console.pendingAttachments.first)
        XCTAssertEqual(uploaded.remoteID, "att-preview-1")
        let settled = try XCTUnwrap(console.stagedPreviewImage(for: uploaded))
        XCTAssertEqual(Int(settled.size.width), 320)
        XCTAssertEqual(Int(settled.size.height), 200)

        console.removeAttachment(uploaded)
        XCTAssertTrue(console.pendingAttachments.isEmpty)
    }

    func testPreviewImageCarriesOptionalTitle() throws {
        let img = try XCTUnwrap(NSImage(data: try makePNG(width: 40, height: 40)))
        let inline = PreviewImage.inline(id: "p1", image: img, title: "screen.png")
        XCTAssertEqual(inline.id, "p1")
        XCTAssertEqual(inline.title, "screen.png")
        XCTAssertNotNil(inline.inlineImage)

        let attachment = PreviewImage.attachment(id: "p2", attachmentID: "att-2", title: "photo.jpg")
        XCTAssertEqual(attachment.id, "p2")
        XCTAssertEqual(attachment.title, "photo.jpg")
        XCTAssertNil(attachment.inlineImage)
    }

    func testOverlayControllerCoversParentWindowTracksResizeAndDismissesCleanly() throws {
        let parent = NSWindow(
            contentRect: NSRect(x: 120, y: 120, width: 920, height: 640),
            styleMask: [.titled, .closable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        parent.isReleasedWhenClosed = false
        defer { parent.close() }

        let img = try XCTUnwrap(NSImage(data: try makePNG(width: 120, height: 80)))
        let controller = MacImagePreviewOverlayController()
        var dismissed = false

        controller.present(
            targetID: "img-1",
            startIndex: 0,
            images: [.inline(id: "img-1", image: img, title: "shot.png")],
            store: nil,
            over: parent,
            onDismiss: { dismissed = true }
        )

        let panel = try XCTUnwrap(controller.panel)
        XCTAssertFalse(panel.isOpaque, "overlay panel must be transparent so the real parent window shows dimmed behind it")
        XCTAssertEqual(panel.backgroundColor, .clear)
        XCTAssertFalse(panel.hasShadow)
        XCTAssertFalse(panel.hidesOnDeactivate, "preview must stay visible when another app is focused")
        XCTAssertEqual(panel.styleMask, [.borderless])
        XCTAssertEqual(panel.frame, parent.frame, "overlay must cover the full parent window including its titlebar")
        XCTAssertTrue(parent.childWindows?.contains(panel) == true)
        XCTAssertGreaterThan(MacImagePreviewOverlayController.windowCornerRadius(for: parent), 0)

        let resizedFrame = NSRect(x: 160, y: 140, width: 1100, height: 760)
        parent.setFrame(resizedFrame, display: false)
        controller.syncFrame()
        XCTAssertEqual(panel.frame, parent.frame, "overlay must follow parent window resizes edge to edge")

        // Cancel operation (Esc) triggers dismissal and detaches the child panel.
        panel.cancelOperation(nil)
        XCTAssertTrue(dismissed)
        XCTAssertNil(controller.panel)
        XCTAssertFalse(parent.childWindows?.contains(panel) == true)
    }

    func testWindowCornerRadiusIsZeroInFullScreen() {
        let fullScreenWindow = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 800),
            styleMask: [.titled, .fullScreen],
            backing: .buffered,
            defer: false
        )
        fullScreenWindow.isReleasedWhenClosed = false
        defer { fullScreenWindow.close() }
        XCTAssertEqual(MacImagePreviewOverlayController.windowCornerRadius(for: fullScreenWindow), 0)
    }
}
