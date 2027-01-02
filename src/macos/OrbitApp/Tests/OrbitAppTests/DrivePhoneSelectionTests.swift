#if os(iOS)
import OrbitKit
import SwiftUI
import UIKit
import XCTest
@testable import Orbit

/// Regression tests for Drive folder row browsing vs Select mode on iPhone:
/// browsing rows must open across the whole cell without stranding a grey selected cell background,
/// and leaving Select mode must clear any selected cells cleanly.
@MainActor
final class DrivePhoneSelectionTests: XCTestCase {
    private var stub: ColumnStubServer?
    private var window: UIWindow?

    override func tearDown() async throws {
        window?.isHidden = true
        window = nil
        stub?.stop()
        stub = nil
    }

    func testBrowsingRowsOpenWithoutStrandingGreySelectionAndSelectModeClearsOnDone() async throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "iPhone Drive folder list.")
        let app = try await makeApp()
        try await show(CompactShell().environment(\.horizontalSizeClass, .compact), in: app)
        app.selectedSection = .drive
        for _ in 0..<50 where !labels().contains(where: { $0.text.contains("wiki-research-35Fw") }) {
            try await pump(0.1)
        }
        try await pump(0.4)

        let (collection, wikiCell) = try XCTUnwrap(findCollectionAndCell(forText: "wiki-research-35Fw"))
        XCTAssertEqual(collection.indexPathsForSelectedItems ?? [], [], "no cell selected while browsing")
        XCTAssertFalse(collection.visibleCells.contains(where: \.isSelected), "no visible cell isSelected")

        // Verify the row renders on a clean white card (never UIKit's grey selected fill ~209,209,213)
        // and the title text stays primary dark ink rather than button-tint blue.
        assertCellNotGreySelected(wikiCell, in: try XCTUnwrap(window), context: "initial browse")
        assertTitleNotTintedBlue(in: wikiCell, window: try XCTUnwrap(window))

        // While browsing (!selecting), UICollectionView must refuse cell selection so a touch on the
        // row or its margins can never strand the cell in UIKit's grey selected state (~209,209,214).
        let wikiIndexPath = try XCTUnwrap(collection.indexPath(for: wikiCell))
        let allowsBrowseSelection = collection.delegate?.collectionView?(collection, shouldSelectItemAt: wikiIndexPath) ?? true
        XCTAssertFalse(allowsBrowseSelection, "browsing rows must not be selectable in UICollectionView")

        // Activating the row pushes the folder onto the Drive stack; popping back leaves no selection.
        let rowButton = try XCTUnwrap(labels().first { $0.identifier == "drive-row-wiki-research-35Fw" || $0.text.contains("wiki-research-35Fw") })
        XCTAssertTrue(rowButton.element.accessibilityActivate(), "activate folder row")
        for _ in 0..<30 where app.nav.path.isEmpty { try await pump(0.1) }
        XCTAssertEqual(app.nav.path, [.driveFolder(entryID: "f-wiki", name: "wiki-research-35Fw")])

        app.nav.pop()
        try await pump(0.8)
        let (collectionAfterPop, wikiCellAfterPop) = try XCTUnwrap(findCollectionAndCell(forText: "wiki-research-35Fw"))
        XCTAssertEqual(collectionAfterPop.indexPathsForSelectedItems ?? [], [], "no cell selected after popping back")
        XCTAssertFalse(wikiCellAfterPop.isSelected)
        assertCellNotGreySelected(wikiCellAfterPop, in: try XCTUnwrap(window), context: "after pop")

        // Enter Select mode: cell selection becomes enabled, selecting a row and pressing Done clears
        // selection, disables browse selection again, and leaves a clean white cell background.
        let drive = try XCTUnwrap(app.drive)
        drive.selecting = true
        try await pump(0.5)
        let (collectionInSelect, selectCell) = try XCTUnwrap(findCollectionAndCell(forText: "wiki-research-35Fw"))
        XCTAssertTrue(collectionInSelect.isEditing, "Select mode puts the list in edit mode")
        let selectIndexPath = try XCTUnwrap(collectionInSelect.indexPath(for: selectCell))
        XCTAssertTrue(collectionInSelect.delegate?.collectionView?(collectionInSelect, shouldSelectItemAt: selectIndexPath) ?? false,
                      "Select mode enables UICollectionView selection")
        collectionInSelect.selectItem(at: selectIndexPath, animated: false, scrollPosition: [])
        collectionInSelect.delegate?.collectionView?(collectionInSelect, didSelectItemAt: selectIndexPath)
        try await pump(0.3)

        let done = try XCTUnwrap(labels().first { $0.identifier == "drive-select-done" || $0.text == "Done" })
        XCTAssertTrue(done.element.accessibilityActivate(), "press Done")
        try await pump(0.6)

        XCTAssertFalse(drive.selecting)
        let (collectionAfterDone, wikiCellAfterDone) = try XCTUnwrap(findCollectionAndCell(forText: "wiki-research-35Fw"))
        XCTAssertFalse(collectionAfterDone.isEditing)
        XCTAssertEqual(collectionAfterDone.indexPathsForSelectedItems ?? [], [], "Done clears collection selection")
        let doneIndexPath = try XCTUnwrap(collectionAfterDone.indexPath(for: wikiCellAfterDone))
        XCTAssertFalse(collectionAfterDone.delegate?.collectionView?(collectionAfterDone, shouldSelectItemAt: doneIndexPath) ?? true,
                       "Done disables UICollectionView selection again")
        XCTAssertFalse(wikiCellAfterDone.isSelected, "cell is not left selected after Done")
        assertCellNotGreySelected(wikiCellAfterDone, in: try XCTUnwrap(window), context: "after Done")
    }

    func testActivityButtonOpensDetailsWithoutPushingFolder() async throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "iPhone Drive folder list.")
        let syncs = #"""
        {
          "syncs": [{
            "id": "s1",
            "status": "DONE",
            "sourceName": "out",
            "destPath": "/Lab evidence",
            "filesSeen": 4,
            "filesTotal": 4,
            "filesDone": 3,
            "filesSame": 0,
            "filesDeleted": 0,
            "bytesTotal": 1000,
            "bytesSent": 750,
            "failed": [{"path": "bad.txt", "error": "Permission denied"}],
            "failedCount": 1,
            "startedAt": "2026-12-17T04:59:00Z",
            "updatedAt": "2026-12-17T05:00:00Z",
            "endedAt": "2026-12-17T05:00:00Z"
          }]
        }
        """#
        let app = try await makeApp(syncsJSON: syncs)
        try await show(CompactShell().environment(\.horizontalSizeClass, .compact), in: app)
        app.selectedSection = .drive
        await app.drive?.loadSyncs()
        for _ in 0..<50 where !labels().contains(where: { $0.text.contains("Lab evidence") }) {
            try await pump(0.1)
        }
        try await pump(0.5)

        let activityButton = try XCTUnwrap(labels().first { $0.identifier == "drive-activity-Lab evidence" || $0.text == "Details" },
                                           "activity button present: \(labels().map { "\($0.identifier):\($0.text)" })")
        XCTAssertTrue(activityButton.element.accessibilityActivate(), "tap activity mark")
        try await pump(0.8)
        XCTAssertTrue(app.nav.path.isEmpty, "tapping activity mark must not push the folder")
    }

    // MARK: - Helpers

    private func makeApp(syncsJSON: String = #"{"syncs":[]}"#) async throws -> AppModel {
        stub?.stop()
        let entries = #"""
        {
          "folder": {"id":"root","parentId":null,"kind":"FOLDER","name":"Drive","sizeBytes":0,"mtime":"2026-12-17T00:00:00Z","lastWriter":{"kind":"OWNER"}},
          "entries": [
            {"id":"f-lab","parentId":"root","kind":"FOLDER","name":"Lab evidence","sizeBytes":0,"mtime":"2026-12-15T00:00:00Z","lastWriter":{"kind":"OWNER"}},
            {"id":"f-video","parentId":"root","kind":"FOLDER","name":"Video","sizeBytes":0,"mtime":"2026-11-27T00:00:00Z","lastWriter":{"kind":"OWNER"}},
            {"id":"f-wiki","parentId":"root","kind":"FOLDER","name":"wiki-research-35Fw","sizeBytes":0,"mtime":"2026-12-17T00:00:00Z","lastWriter":{"kind":"OWNER"}},
            {"id":"m-6682","parentId":"root","kind":"FILE","name":"6682.mov","sizeBytes":7969177,"mtime":"2026-12-17T03:28:00Z","lastWriter":{"kind":"OWNER"}}
          ]
        }
        """#
        let stub = try ColumnStubServer(routes: [
            "/api/auth/capabilities": Data(#"{"documents":true}"#.utf8),
            "/api/accounts": Data(#"[{"id":"0190a000-0000-7000-8000-000000000001","kind":"PERSONAL","name":"Hailong","role":"OWNER","memberCount":1,"waitingCount":0}]"#.utf8),
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1","provider":"claude","enabled":true}]"#.utf8),
            "/api/sessions": Data("[]".utf8),
            "/api/drive/entries": Data(entries.utf8),
            "/api/drive/syncs": Data(syncsJSON.utf8),
            "/api/drive/share-links": Data(#"{"links":[]}"#.utf8),
            "/api/drive/usage": Data(#"{"totalBytes":10485760,"driveBytes":10485760,"trashBytes":0,"otherBytes":0}"#.utf8),
        ])
        self.stub = stub
        let app = AppModel()
        let url = try await stub.start()
        app.configureForShots(url)
        app.user = try JSONDecoder().decode(User.self, from: Data(#"{"id":"0190a000-0000-7000-8000-000000000001","email":"hailong@acme.test","name":"Hailong"}"#.utf8))
        app.signedIn = true
        await app.drive?.loadCapabilities()
        return app
    }

    private func show(_ view: some View, in app: AppModel) async throws {
        enableAccessibility()
        window?.isHidden = true
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = UIHostingController(rootView: view.environment(app))
        window.makeKeyAndVisible()
        self.window = window
        try await pump(0.8)
    }

    private func pump(_ seconds: Double) async throws {
        try await Task.sleep(nanoseconds: UInt64(seconds * 1e9))
    }

    private func enableAccessibility() {
        typealias SetEnabled = @convention(c) (Int32) -> Void
        guard let library = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW),
              let symbol = dlsym(library, "_AXSSetAutomationEnabled") else { return XCTFail("no accessibility automation") }
        unsafeBitCast(symbol, to: SetEnabled.self)(1)
    }

    private struct ElementInfo {
        let identifier: String
        let text: String
        let frame: CGRect
        let element: NSObject
    }

    private func labels() -> [ElementInfo] {
        var found: [ElementInfo] = [], queue: [NSObject] = [window].compactMap { $0 }, seen = Set<ObjectIdentifier>()
        while !queue.isEmpty {
            let element = queue.removeFirst()
            guard seen.insert(ObjectIdentifier(element)).inserted else { continue }
            let id = (element as? UIAccessibilityIdentification)?.accessibilityIdentifier ?? ""
            if element.isAccessibilityElement || !id.isEmpty,
               let text = element.accessibilityLabel ?? (id.isEmpty ? nil : id) {
                found.append(ElementInfo(identifier: id, text: text, frame: element.accessibilityFrame, element: element))
            }
            queue += (element.accessibilityElements ?? []).compactMap { $0 as? NSObject }
            if let view = element as? UIView { queue += view.subviews }
        }
        return found
    }

    private func allCollectionViews(in root: UIView?) -> [UICollectionView] {
        guard let root else { return [] }
        var out: [UICollectionView] = []
        if let cv = root as? UICollectionView { out.append(cv) }
        for sub in root.subviews { out += allCollectionViews(in: sub) }
        return out
    }

    /// Match the row's accessibility element frame (in screen coordinates) back to its hosting
    /// `UICollectionView` and `UICollectionViewCell` (skipping the hidden drawer's collection view).
    private func findCollectionAndCell(forText text: String) -> (UICollectionView, UICollectionViewCell)? {
        guard let target = labels().first(where: { $0.text.contains(text) }) else { return nil }
        let center = CGPoint(x: target.frame.midX, y: target.frame.midY)
        for cv in allCollectionViews(in: window) where !cv.isHidden && cv.alpha > 0.01 {
            let cvScreen = cv.convert(cv.bounds, to: nil)
            guard cvScreen.minX >= 0, cvScreen.contains(center) else { continue }
            for cell in cv.visibleCells {
                let cellScreen = cell.convert(cell.bounds, to: nil)
                if cellScreen.contains(center) {
                    return (cv, cell)
                }
            }
        }
        return nil
    }

    private func snapshot(_ window: UIWindow) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.preferredRange = .standard
        return UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
    }

    private func rgb(at point: CGPoint, in image: UIImage) -> (r: Int, g: Int, b: Int)? {
        guard let cg = image.cgImage,
              let data = cg.dataProvider?.data,
              let ptr = CFDataGetBytePtr(data) else { return nil }
        let x = Int(point.x), y = Int(point.y)
        guard x >= 0, y >= 0, x < cg.width, y < cg.height else { return nil }
        let offset = y * cg.bytesPerRow + x * (cg.bitsPerPixel / 8)
        let littleEndianBGRA = cg.bitmapInfo.contains(.byteOrder32Little)
        if littleEndianBGRA {
            return (Int(ptr[offset + 2]), Int(ptr[offset + 1]), Int(ptr[offset]))
        }
        return (Int(ptr[offset]), Int(ptr[offset + 1]), Int(ptr[offset + 2]))
    }

    private func assertCellNotGreySelected(_ cell: UICollectionViewCell, in window: UIWindow, context: String) {
        let image = snapshot(window)
        let rect = cell.convert(cell.bounds, to: window)
        // Sample near the trailing blank background inside the card (left of the chevron).
        let sample = CGPoint(x: rect.maxX - 36, y: rect.midY)
        guard let pixel = rgb(at: sample, in: image) else { return XCTFail("could not sample pixel at \(sample)") }
        XCTAssertGreaterThan(pixel.r, 240, "\(context): expected white cell background, got \(pixel)")
        XCTAssertGreaterThan(pixel.g, 240, "\(context): expected white cell background, got \(pixel)")
        XCTAssertGreaterThan(pixel.b, 240, "\(context): expected white cell background, got \(pixel)")
    }

    private func assertTitleNotTintedBlue(in cell: UICollectionViewCell, window: UIWindow) {
        let image = snapshot(window)
        let rect = cell.convert(cell.bounds, to: window)
        // Scan across the title band (x: leading+65 .. leading+220, y: top+12 .. midY) for the darkest ink pixel.
        var darkest: (r: Int, g: Int, b: Int) = (255, 255, 255)
        for y in Int(rect.minY + 10)...Int(rect.midY) {
            for x in Int(rect.minX + 65)...Int(min(rect.minX + 220, rect.maxX - 40)) {
                if let p = rgb(at: CGPoint(x: x, y: y), in: image),
                   (p.r + p.g + p.b) < (darkest.r + darkest.g + darkest.b) {
                    darkest = p
                }
            }
        }
        XCTAssertLessThan(darkest.r + darkest.g + darkest.b, 300, "expected dark title text ink, got \(darkest)")
        XCTAssertLessThan(darkest.b - darkest.r, 35, "title ink must not be button-tint blue: \(darkest)")
    }
}
#endif
