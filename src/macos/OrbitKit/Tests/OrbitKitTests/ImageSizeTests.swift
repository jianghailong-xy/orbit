import XCTest
@testable import OrbitKit

/// A transcript picture reserves its final box while its bytes load: the reducer gathers the sizes the
/// server writes into events (`attachments[].width/height`, `imageSizes`), and the placeholder drawn
/// from one is sized by the same function the loaded picture is.
final class ImageSizeTests: XCTestCase {
    private func size(_ w: Int, _ h: Int) -> JSONValue { .object(["width": .int(w), "height": .int(h)]) }

    func testUserAttachmentsCarryTheirSizeIntoRefsAndTheSessionMap() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object([
            "text": .string("look"),
            "attachments": .array([
                .object(["id": .string("a1"), "mime": .string("image/png"), "name": .string("a.png"),
                         "width": .int(1600), "height": .int(900)]),
                // Older shape: no size. Must behave exactly as before.
                .object(["id": .string("a2"), "mime": .string("image/png"), "name": .string("b.png")]),
            ]),
        ])))
        guard case .user(let bubble)? = r.state.items.last else { return XCTFail("no user bubble") }
        XCTAssertEqual(bubble.attachments.map(\.id), ["a1", "a2"])
        XCTAssertEqual(bubble.attachments[0].size, ImageSize(width: 1600, height: 900))
        XCTAssertNil(bubble.attachments[1].width)
        XCTAssertNil(bubble.attachments[1].size)
        XCTAssertEqual(r.state.imageSizes, ["a1": ImageSize(width: 1600, height: 900)!])
    }

    func testImageSizesOnUserAndAssistantEventsJoinTheMap() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object([
            "text": .string("![](orbit-attachment:u1)"),
            "imageSizes": .object(["u1": size(300, 400)]),
        ])))
        r.apply(RunEvent(seq: 2, type: .assistant, payload: .object([
            "text": .string("Here: ![shot](orbit-attachment:x9)"),
            "imageSizes": .object(["x9": .object(["width": .double(1280.0), "height": .int(720)])]),
        ])))
        XCTAssertEqual(r.state.imageSizes["u1"], ImageSize(width: 300, height: 400))
        XCTAssertEqual(r.state.imageSizes["x9"], ImageSize(width: 1280, height: 720))
    }

    func testInvalidSizesAreIgnored() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object([
            "text": .string("x"),
            "attachments": .array([
                .object(["id": .string("zero"), "width": .int(0), "height": .int(10)]),
                .object(["id": .string("neg"), "width": .int(-4), "height": .int(10)]),
                .object(["id": .string("frac"), "width": .double(10.5), "height": .int(10)]),
                .object(["id": .string("str"), "width": .string("10"), "height": .int(10)]),
                .object(["id": .string("half"), "width": .int(10)]),
            ]),
            "imageSizes": .object([
                "bad1": .object(["width": .null, "height": .int(5)]),
                "bad2": .int(7),
                "ok": size(8, 6),
            ]),
        ])))
        XCTAssertEqual(r.state.imageSizes, ["ok": ImageSize(width: 8, height: 6)!])
        guard case .user(let bubble)? = r.state.items.last else { return XCTFail("no user bubble") }
        XCTAssertEqual(bubble.attachments.count, 5)
        XCTAssertTrue(bubble.attachments.allSatisfy { $0.width == nil && $0.height == nil })
        // An `imageSizes` that is not an object states nothing.
        r.apply(RunEvent(seq: 2, type: .assistant, payload: .object(["text": .string("y"),
                                                                     "imageSizes": .array([size(1, 1)])])))
        XCTAssertEqual(r.state.imageSizes.count, 1)
    }

    func testOlderEventsWithoutSizesLeaveTheMapEmpty() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object([
            "text": .string("![](orbit-attachment:old)"),
            "attachments": .array([.object(["id": .string("old"), "mime": .string("image/png")])]),
        ])))
        r.apply(RunEvent(seq: 2, type: .assistant, payload: .object(["text": .string("ok")])))
        XCTAssertTrue(r.state.imageSizes.isEmpty)
    }

    func testOlderPageSizesMergeAndSurviveSnapshot() throws {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: [
            RunEvent(seq: 10, type: .assistant, payload: .object(["text": .string("![](orbit-attachment:n)"),
                                                                  "imageSizes": .object(["n": size(10, 20)])])),
        ], hasMore: true))
        r.prependOlder(EventPage(events: [
            RunEvent(seq: 3, type: .user, payload: .object([
                "text": .string("old"),
                "attachments": .array([.object(["id": .string("o"), "width": .int(40), "height": .int(30)])]),
            ])),
        ], hasMore: false))
        XCTAssertEqual(r.state.imageSizes, ["n": ImageSize(width: 10, height: 20)!,
                                            "o": ImageSize(width: 40, height: 30)!])

        let restored = try JSONDecoder().decode(TranscriptReducer.self, from: JSONEncoder().encode(r))
        XCTAssertEqual(restored.state.imageSizes, r.state.imageSizes)
    }

    // MARK: - geometry

    private static let caps: [(name: String, cap: CGSize, upscale: Bool)] = [
        ("macOS thumbnail", CGSize(width: 220, height: 220), true),
        ("macOS prose", CGSize(width: 480, height: 360), false),
        ("iOS thumbnail", CGSize(width: 300, height: 360), true),
        ("iOS prose", CGSize(width: 300, height: 460), false),
    ]
    private static let sources: [(name: String, w: Int, h: Int)] = [
        ("wide", 2400, 600), ("tall", 600, 2400), ("small", 120, 80), ("huge", 8000, 6000),
        ("square", 1000, 1000), ("tiny tall", 20, 90),
    ]

    /// The formulas the views drew a loaded picture with before this change, kept here as the reference:
    /// `ChatAttachmentImage` touches the cap either way, `MarkdownImageView` only shrinks.
    private func reference(_ src: CGSize, cap: CGSize, upscale: Bool) -> CGSize {
        let k = upscale ? min(cap.width / src.width, cap.height / src.height)
                        : min(cap.width / src.width, cap.height / src.height, 1)
        return CGSize(width: src.width * k, height: src.height * k)
    }

    func testPlaceholderFromStoredSizeEqualsTheLoadedFrame() {
        for c in Self.caps {
            for s in Self.sources {
                let stored = ImageSize(width: s.w, height: s.h)!
                // What the loaded picture's decoded pixels measure.
                let loadedPixels = CGSize(width: CGFloat(s.w), height: CGFloat(s.h))
                let placeholder = ImageFit.fitted(stored.cgSize, cap: c.cap, upscale: c.upscale)
                let loaded = ImageFit.fitted(loadedPixels, cap: c.cap, upscale: c.upscale)
                XCTAssertEqual(placeholder, loaded, "\(s.name) under \(c.name)")
                let ref = reference(loadedPixels, cap: c.cap, upscale: c.upscale)
                XCTAssertEqual(placeholder.width, ref.width, accuracy: 1e-9, "\(s.name) under \(c.name)")
                XCTAssertEqual(placeholder.height, ref.height, accuracy: 1e-9, "\(s.name) under \(c.name)")
                XCTAssertLessThanOrEqual(placeholder.width, c.cap.width + 1e-9)
                XCTAssertLessThanOrEqual(placeholder.height, c.cap.height + 1e-9)
            }
        }
    }

    func testFitShrinksOnlyWhenUpscaleIsOff() {
        let cap = CGSize(width: 480, height: 360)
        XCTAssertEqual(ImageFit.fitted(CGSize(width: 120, height: 80), cap: cap, upscale: false), CGSize(width: 120, height: 80))
        XCTAssertEqual(ImageFit.fitted(CGSize(width: 120, height: 80), cap: cap, upscale: true), CGSize(width: 480, height: 320))
        XCTAssertEqual(ImageFit.fitted(.zero, cap: cap, upscale: true), cap)
    }

    func testViewsSizeLoadedAndWaitingPicturesThroughTheSameFit() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // OrbitKitTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // OrbitKit
            .deletingLastPathComponent() // macos
        func read(_ path: String) throws -> String {
            try String(contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/" + path), encoding: .utf8)
        }
        let attachments = try read("Views/Console/AttachmentViews.swift")
        XCTAssertTrue(attachments.contains("ImageFit.fitted(src, cap: cap, upscale: true)"))
        XCTAssertTrue(attachments.contains("Self.fitted(knownSize?.cgSize ?? img.size)"))
        XCTAssertTrue(attachments.contains("knownSize.map { Self.fitted($0.cgSize) } ?? CGSize(width: 120, height: 90)"))
        let markdown = try read("Views/MarkdownView.swift")
        XCTAssertTrue(markdown.contains("ImageFit.fitted(src, cap: cap, upscale: false)"))
        XCTAssertTrue(markdown.contains("fitted(imageSizes[id]?.cgSize ?? img.size)"))
        XCTAssertTrue(markdown.contains("let size = fitted(known.cgSize)"))
        let host = try read("Views/Console/TranscriptHost.swift")
        XCTAssertTrue(host.contains(".environment(\\.attachmentImageSizes, console.imageSizes)"))
    }
}
