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

    /// Zooming hides the caption: the picture and its gestures take over the caption's space, and
    /// VoiceOver loses the caption too. At rest the picture stays above it.
    func testAZoomedPictureTakesTheHiddenCaptionsSpace() throws {
        let pager = try section(try source(Self.viewerPath), from: "struct ImagePagerView: View {",
                                to: "private func evidenceFooter(")
        XCTAssertTrue(pager.contains("let visibleHeight = zoomed ? geo.size.height : stageSize.height"))
        XCTAssertTrue(pager.contains("stage.frame(height: visibleHeight, alignment: .top).clipped()"),
                      "the zoomed picture is cut off where the caption was")
        XCTAssertTrue(pager.contains(".frame(height: caption == nil ? nil : visibleHeight)"),
                      "a drag from the bottom of the screen misses the zoomed picture")
        XCTAssertTrue(pager.contains(".accessibilityHidden(zoomed)"), "VoiceOver reaches the hidden caption")
    }

    func testSharedImageHelpersPresentFullWindowOverlayAndAcceptClicksOnMacOS() throws {
        let viewer = try source(Self.viewerPath)
        let previewHelper = try section(viewer, from: "func imagePreview(", to: "func imageTap(")
        let macPreview = try section(previewHelper, from: "#else", to: "#endif")
        XCTAssertTrue(macPreview.contains("MacImagePreviewPresenter(target: target, images: images, store: store)"),
                      "macOS imagePreview must present the full-window overlay presenter when a thumbnail is clicked")
        XCTAssertFalse(macPreview.contains(".sheet(item: target)"),
                       "macOS imagePreview must not use .sheet, which leaves an opaque sheet platter and exposes the toolbar")

        let tapHelper = try section(viewer, from: "func imageTap(", to: "struct ImagePagerView: View {")
        let macTap = try section(tapHelper, from: "#else", to: "#endif")
        XCTAssertTrue(macTap.contains(".contentShape(Rectangle()).onTapGesture(perform: onTap)"),
                      "macOS imageTap must handle clicks instead of being a no-op")

        let macSection = try section(viewer, from: "struct MacImagePreviewSheet: View {", to: "#if os(iOS)")
        XCTAssertTrue(macSection.contains(".keyboardShortcut(.cancelAction)"), "Esc closes the preview")
        XCTAssertTrue(macSection.contains(".keyboardShortcut(key, modifiers: [])"), "arrow keys page between images")
        XCTAssertTrue(macSection.contains("MagnificationGesture()"), "trackpad pinch zooms the preview")
        XCTAssertTrue(macSection.contains(".onTapGesture(count: 2)"), "double-click toggles zoom")
        XCTAssertTrue(macSection.contains("NSPasteboard.general.writeObjects([image])"), "context menu can copy the image")
        XCTAssertTrue(macSection.contains("styleMask: [.borderless]")
                        && macSection.contains("panel.isOpaque = false")
                        && macSection.contains("panel.backgroundColor = .clear")
                        && macSection.contains("panel.hasShadow = false")
                        && macSection.contains("panel.hidesOnDeactivate = false")
                        && macSection.contains("parent.addChildWindow(panel, ordered: .above)"),
                      "the preview is hosted in a borderless transparent child NSPanel over the full parent window")
        XCTAssertTrue(macSection.contains("panel.setFrame(parent.frame, display: true)")
                        && macSection.contains("NSWindow.didResizeNotification"),
                      "the overlay tracks the parent window's full frame across resizes")
        XCTAssertTrue(macSection.contains("panel.makeFirstResponder(nil)")
                        && macSection.contains(".focusEffectDisabled()"),
                      "controls suppress the default blue focus ring on open")
        XCTAssertTrue(macSection.contains(".clipShape(RoundedRectangle(cornerRadius: session.cornerRadius, style: .continuous))"),
                      "the overlay clips to the parent window's rounded corners")
        XCTAssertTrue(macSection.contains(".overlay(alignment: .topTrailing) { closeButton"),
                      "the close button sits in the top-right corner, as on the web")
        XCTAssertTrue(macSection.contains(".overlay(alignment: .bottom) {\n            footer"),
                      "the position and zoom controls sit in a bar under the image, as on the web")
        XCTAssertTrue(macSection.contains("Color.black.opacity(current?.caption == nil ? 0.45 : 1)"),
                      "the ordinary viewer dims the window behind it at 45% black, as the web's mask")
        XCTAssertTrue(macSection.contains("LightboxGeometry("), "the picture is sized by the web's rules: actual size, or the fit")
        XCTAssertTrue(macSection.contains("NSEvent.addLocalMonitorForEvents(matching: .scrollWheel)"),
                      "the wheel scrolls a picture larger than the window, and zooms with command")
        XCTAssertTrue(macSection.contains("NSEvent.addLocalMonitorForEvents(matching: .keyDown)"),
                      "the overlay handles Esc, arrow paging, and zoom shortcuts cleanly")
        XCTAssertFalse(macSection.contains("topBar"), "no bar across the top of the image")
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
        XCTAssertTrue(chip.contains(".help(l10n.t(OrbitL10n.Sessions.composerPreviewImage))"), "macOS thumbnail has a preview tooltip")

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
