import AppKit
import XCTest
@testable import OrbitApp
import OrbitKit

@MainActor
final class MacFilePreviewPanelTests: XCTestCase {

    func testAppModelTogglesFilePreviewAndCoordinatesRightSlot() {
        let model = AppModel()
        let first = FilePreviewRequest(
            key: "artifact:src/macos/SessionSettingsSheet.swift",
            name: "SessionSettingsSheet.swift",
            path: "src/macos/SessionSettingsSheet.swift",
            source: .artifact(sessionID: "s1", path: "src/macos/SessionSettingsSheet.swift"),
            kind: .text
        )
        let second = FilePreviewRequest(
            key: "attachment:att-1",
            name: "board.html",
            path: nil,
            source: .attachment(id: "att-1"),
            kind: .html
        )

        // Opening a file closes any open task panel in the right slot.
        model.taskOverPageID = "task-1"
        model.openMacFilePreview(first)
        XCTAssertEqual(model.macFilePreview, first)
        XCTAssertTrue(model.isMacFilePreviewOpen(key: first.key))
        XCTAssertNil(model.taskOverPageID)

        // Pressing the same file chip again closes it and resets expanded state.
        model.macFilePreviewExpanded = true
        model.openMacFilePreview(first)
        XCTAssertNil(model.macFilePreview)
        XCTAssertFalse(model.macFilePreviewExpanded)

        // Switching directly to a second file replaces the first.
        model.openMacFilePreview(first)
        model.openMacFilePreview(second)
        XCTAssertEqual(model.macFilePreview, second)
        XCTAssertFalse(model.isMacFilePreviewOpen(key: first.key))
        XCTAssertTrue(model.isMacFilePreviewOpen(key: second.key))

        // Opening a task closes the file preview.
        model.openTaskOverPage("task-2")
        XCTAssertNil(model.macFilePreview)
        XCTAssertEqual(model.taskOverPageID, "task-2")

        // The right preview panel is also available on the Projects detail view, and supports raster images.
        model.selectedSection = .projects
        XCTAssertFalse(model.macFilePreviewPanelAvailable)
        model.selectedProjectID = "proj-1"
        XCTAssertTrue(model.macFilePreviewPanelAvailable)
        let shot = FilePreviewRequest(
            key: "attachment:img-1",
            name: "Attached file",
            path: nil,
            mime: "image/png",
            source: .attachment(id: "img-1"),
            kind: .image
        )
        model.openMacFilePreview(shot)
        XCTAssertEqual(model.macFilePreview, shot)
        XCTAssertTrue(model.isMacFilePreviewOpen(key: shot.key))
    }

    func testMacCodeContainerHasPinnedGutterAndZeroLeadingClip() {
        let container = MacCodeContainerNSView(frame: NSRect(x: 0, y: 0, width: 640, height: 420))
        let swiftSource = """
        import SwiftUI
        import OrbitKit

        struct SessionSettingsSheet: View {
            var body: some View { Text("Hello") }
        }
        """
        container.update(text: swiftSource, fileName: "SessionSettingsSheet.swift", colorize: true, wrapLines: false)
        container.layoutSubtreeIfNeeded()

        XCTAssertGreaterThanOrEqual(container.gutterView.frame.width, 48)
        XCTAssertEqual(container.scrollView.frame.minX, container.gutterView.frame.maxX, accuracy: 0.5)
        XCTAssertEqual(container.scrollView.contentView.bounds.origin, .zero)
        XCTAssertEqual(container.textView.string, swiftSource)
        XCTAssertFalse(container.textView.isEditable)
        XCTAssertTrue(container.textView.isSelectable)
    }
}
