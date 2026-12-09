import Foundation
import XCTest

/// Guards click-to-preview for staged composer images on macOS (and the shared `ImageViewer`
/// presentation helpers they rely on). SwiftUI views compile only on Apple platforms, so the wires
/// are verified over source here alongside macOS compilation and runtime tests.
final class ComposerImagePreviewWiringTests: XCTestCase {
    private static let viewerPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ImageViewer.swift"
    private static let composerPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift"
    private static let consolePath = "src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift"
    private static let guestPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/GuestSessionView.swift"

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(relative) was not found above this test.")
        return ""
    }

    private func section(_ source: String, from: String, to: String) throws -> String {
        let start = try XCTUnwrap(source.range(of: from), "`\(from)` is gone")
        let end = try XCTUnwrap(source.range(of: to, range: start.upperBound..<source.endIndex), "`\(to)` is gone")
        return String(source[start.lowerBound..<end.lowerBound])
    }

    func testSharedImageHelpersPresentSheetAndAcceptClicksOnMacOS() throws {
        let viewer = try source(Self.viewerPath)
        let previewHelper = try section(viewer, from: "func imagePreview(", to: "func imageTap(")
        let macPreview = try section(previewHelper, from: "#else", to: "#endif")
        XCTAssertTrue(macPreview.contains("self.sheet(item: target)"),
                      "macOS imagePreview must present a sheet when a thumbnail is clicked")
        XCTAssertTrue(macPreview.contains("MacImagePreviewSheet(images: images, startIndex: t.index)"),
                      "macOS imagePreview must host MacImagePreviewSheet")
        XCTAssertTrue(macPreview.contains(".environment(store)"),
                      "macOS imagePreview must pass the AttachmentImageStore into the sheet")

        let tapHelper = try section(viewer, from: "func imageTap(", to: "struct ImagePagerView: View {")
        let macTap = try section(tapHelper, from: "#else", to: "#endif")
        XCTAssertTrue(macTap.contains(".contentShape(Rectangle()).onTapGesture(perform: onTap)"),
                      "macOS imageTap must handle clicks instead of being a no-op")

        let sheet = try section(viewer, from: "struct MacImagePreviewSheet: View {", to: "#if os(iOS)")
        XCTAssertTrue(sheet.contains(".keyboardShortcut(.cancelAction)"), "Esc closes the preview sheet")
        XCTAssertTrue(sheet.contains(".keyboardShortcut(key, modifiers: [])"), "arrow keys page between images")
        XCTAssertTrue(sheet.contains("MagnificationGesture()"), "trackpad pinch zooms the preview")
        XCTAssertTrue(sheet.contains(".onTapGesture(count: 2)"), "double-click toggles zoom")
        XCTAssertTrue(sheet.contains("NSPasteboard.general.writeObjects([image])"), "context menu can copy the image")
        XCTAssertTrue(sheet.contains(".modifier(FillParentWindowSizing())"),
                      "the preview opens over nearly the whole window, not at the sheet's minimum")
        XCTAssertTrue(sheet.contains(".presentationSizing(.fitted)"), "macOS 15 opens the sheet at its ideal size")
        XCTAssertTrue(sheet.contains("?.contentLayoutRect.size ?? .zero"),
                      "the preview takes the window's whole content area, edge to edge")
        XCTAssertTrue(sheet.contains(".overlay(alignment: .topTrailing) { closeButton"),
                      "the close button sits in the top-right corner, as on the web")
        XCTAssertTrue(sheet.contains(".overlay(alignment: .bottom) {\n            footer"),
                      "the position and zoom controls sit in a bar under the image, as on the web")
        XCTAssertTrue(sheet.contains("Color.black.opacity(0.45)") && sheet.contains(".presentationBackground(.clear)"),
                      "the window behind shows through, dimmed, as the web's mask")
        XCTAssertTrue(sheet.contains("LightboxGeometry("), "the picture is sized by the web's rules: actual size, or the fit")
        XCTAssertTrue(sheet.contains("NSEvent.addLocalMonitorForEvents(matching: .scrollWheel)"),
                      "the wheel scrolls a picture larger than the window, and zooms with command")
        XCTAssertFalse(sheet.contains("topBar"), "no bar across the top of the image")
    }

    func testComposerAttachmentsUseFullResAndPlaceRemoveButtonAbovePreviewTap() throws {
        let composer = try source(Self.composerPath)
        let attachments = try section(composer, from: "struct ComposerAttachmentsView: View {",
                                      to: "private struct ComposerImageChip: View {")
        XCTAssertTrue(attachments.contains("console.stagedPreviewImage(for: att)"),
                      "composer preview must use the full-resolution staged image")
        XCTAssertTrue(attachments.contains(".imagePreview($previewTarget, images: previews, ns: previewNS, store: console.attachments)"),
                      "composer attachment row must host the image preview with console.attachments")

        let chip = try section(composer, from: "private struct ComposerImageChip: View {",
                               to: "private struct GrowingTextEditor: UIViewRepresentable {")
        let tapRange = try XCTUnwrap(chip.range(of: ".imageTap("), "ComposerImageChip must wire .imageTap")
        let removeRange = try XCTUnwrap(chip.range(of: ".overlay(alignment: .topTrailing)"),
                                        "ComposerImageChip must overlay the remove button")
        XCTAssertLessThan(tapRange.lowerBound, removeRange.lowerBound,
                          "remove button overlay must come after .imageTap so clicking × removes instead of previewing")
        XCTAssertTrue(chip.contains(".help(\"Preview image\")"), "macOS thumbnail has a preview tooltip")

        let console = try source(Self.consolePath)
        XCTAssertTrue(console.contains("func stagedPreviewImage(for att: PendingAttachment) -> PlatformImage?"),
                      "ConsoleModel exposes the full-resolution staged image during and after upload")
    }

    func testGuestComposerStagedImagesWirePreview() throws {
        let guest = try source(Self.guestPath)
        let chip = try section(guest, from: "private func imageChip(", to: "private func dropImages(")
        let tapRange = try XCTUnwrap(chip.range(of: ".imageTap("), "guest image chip must wire .imageTap")
        let removeRange = try XCTUnwrap(chip.range(of: ".overlay(alignment: .topTrailing)"),
                                        "guest image chip must overlay remove button")
        XCTAssertLessThan(tapRange.lowerBound, removeRange.lowerBound,
                          "guest remove button overlay must stay above .imageTap")
        XCTAssertTrue(guest.contains(".imagePreview($composerPreviewTarget, images: previews, ns: composerPreviewNS,"),
                      "guest composer must host .imagePreview")
    }
}
