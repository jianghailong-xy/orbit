import XCTest
@testable import OrbitKit

/// The iPhone Drive that behaves like Files (docs/mocks/drive-ios-files-native, owner 2026-12-03): no banner for
/// finished syncs, a folder's own row says what goes on in it, a summary line at the end of the list, Files' sort.
final class DriveFilesNativeTests: XCTestCase {
    private func folder(_ name: String, id: String? = nil) -> DriveEntry {
        DriveEntry(id: id ?? name, parentId: "r", kind: "FOLDER", name: name)
    }

    private func file(_ name: String, size: Int = 0, mtime: String = "") -> DriveEntry {
        DriveEntry(id: name, parentId: "r", kind: "FILE", name: name, sizeBytes: size, mtime: mtime)
    }

    private func upload(_ id: String, size: Int, sent: Int, state: DriveUploadState) -> DriveUploadItem {
        DriveUploadItem(id: id, name: "\(id).bin", size: size, modifiedAt: 0, filePath: "/tmp/\(id)", parentID: nil,
                        parentName: "Drive", sentBytes: sent, state: state)
    }

    func testTheSummaryCountsWhatTheListHoldsAndTheTopLevelAddsTheSpaceUsed() {
        let tib = 1024 * 1024 * 1024 * 1024
        let usage = DriveUsage(totalBytes: tib * 26 / 10, driveBytes: tib, trashBytes: 0, otherBytes: 0)
        let folders = (1...22).map { folder("f\($0)") }
        XCTAssertEqual(DriveLogic.folderSummary(folders, usage: usage), "22 folders · 2.6 TiB used")
        XCTAssertEqual(DriveLogic.folderSummary([folder("a")]), "1 folder")
        XCTAssertEqual(DriveLogic.folderSummary([file("a"), file("b")]), "2 files")
        XCTAssertEqual(DriveLogic.folderSummary([folder("a"), file("b")]), "2 items")
    }

    func testTheStorageAlertSaysWhatTheWebPillSays() {
        XCTAssertNil(DriveLogic.storageAlert(nil))
        XCTAssertNil(DriveLogic.storageAlert(DriveUsage(totalBytes: 10, driveBytes: 50, trashBytes: 0, otherBytes: 0,
                                                        quotaBytes: 100)))
        XCTAssertEqual(DriveLogic.storageAlert(DriveUsage(totalBytes: 10, driveBytes: 92, trashBytes: 0, otherBytes: 0,
                                                          quotaBytes: 100)),
                       .init(text: "Drive 92% full", full: false))
        XCTAssertEqual(DriveLogic.storageAlert(DriveUsage(totalBytes: 10, driveBytes: 100, trashBytes: 0, otherBytes: 0,
                                                          quotaBytes: 100)),
                       .init(text: "Drive full · uploads stopped", full: true))
        XCTAssertEqual(DriveLogic.storageAlert(DriveUsage(totalBytes: 10, driveBytes: 1, trashBytes: 0, otherBytes: 0,
                                                          storeUsedBytes: 91, storeQuotaBytes: 100)),
                       .init(text: "Drive storage 91% full", full: false))
    }

    func testTheWordsAreTheWebPillsWords() throws {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var pill = ""
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/web/src/components/drive/DriveStorage.tsx")
            if let read = try? String(contentsOf: candidate, encoding: .utf8) { pill = read; break }
            dir = dir.deletingLastPathComponent()
        }
        XCTAssertTrue(pill.contains("'drive.storageFullPill'"))
        XCTAssertTrue(pill.contains("'drive.storageQuotaPercentPill'"))
        XCTAssertTrue(pill.contains("'drive.storageStorePercentPill'"))

        for locale in [UiLanguage.en, UiLanguage.zhHans] {
            let l10n = OrbitL10n(locale)
            XCTAssertEqual(
                DriveLogic.storageAlert(DriveUsage(totalBytes: 10, driveBytes: 100, trashBytes: 0, otherBytes: 0,
                                                   quotaBytes: 100), l10n: l10n),
                .init(text: l10n.t(OrbitL10n.Drive.storageFullPill), full: true)
            )
            XCTAssertEqual(
                DriveLogic.storageAlert(DriveUsage(totalBytes: 10, driveBytes: 92, trashBytes: 0, otherBytes: 0,
                                                   quotaBytes: 100), l10n: l10n),
                .init(text: l10n.t(OrbitL10n.Drive.storageQuotaPercentPill, ["percent": .number(92)]), full: false)
            )
            XCTAssertEqual(
                DriveLogic.storageAlert(DriveUsage(totalBytes: 10, driveBytes: 1, trashBytes: 0, otherBytes: 0,
                                                   storeUsedBytes: 91, storeQuotaBytes: 100), l10n: l10n),
                .init(text: l10n.t(OrbitL10n.Drive.storageStorePercentPill, ["percent": .number(91)]), full: false)
            )
        }
    }

    func testSortKeepsFoldersOnTopAndFlipsOnTheSameKey() {
        let entries = [file("b.md", size: 10, mtime: "2026-12-01T00:00:00Z"), folder("Zed"),
                       file("a.png", size: 30, mtime: "2026-11-01T00:00:00Z"), folder("Alpha"),
                       file("c.md", size: 20, mtime: "2026-12-02T00:00:00Z")]
        let names = { (sort: DriveLogic.Sort) in DriveLogic.sorted(entries, by: sort).map(\.name) }
        XCTAssertEqual(names(.byName), ["Alpha", "Zed", "a.png", "b.md", "c.md"])
        XCTAssertEqual(names(DriveLogic.Sort.byName.picking(.name)), ["Zed", "Alpha", "c.md", "b.md", "a.png"])
        let byDate = DriveLogic.Sort.byName.picking(.date)
        XCTAssertEqual(byDate, .init(key: .date, ascending: false), "newest first, as Files starts")
        XCTAssertEqual(names(byDate), ["Alpha", "Zed", "c.md", "b.md", "a.png"])
        XCTAssertEqual(names(DriveLogic.Sort.byName.picking(.size)), ["Alpha", "Zed", "a.png", "c.md", "b.md"])
        XCTAssertEqual(names(DriveLogic.Sort.byName.picking(.kind)), ["Alpha", "Zed", "b.md", "c.md", "a.png"])
        XCTAssertEqual(DriveLogic.Sort(rawValue: byDate.rawValue), byDate)
        XCTAssertEqual(DriveLogic.Sort(rawValue: "nonsense"), .byName)
        XCTAssertEqual(DriveLogic.selectedCount(0), "Select Items")
        XCTAssertEqual(DriveLogic.selectedCount(3), "3 Selected")
    }

    func testAPathIsInItsFolderAndUnderIt() {
        XCTAssertTrue(DriveLogic.path("/Books", isIn: "/Books"))
        XCTAssertTrue(DriveLogic.path("Books/out/", isIn: "/Books"))
        XCTAssertFalse(DriveLogic.path("/Bookshelf", isIn: "/Books"))
        XCTAssertTrue(DriveLogic.path("/anything", isIn: "/"))
    }

    func testARowSaysWhatGoesOnInItsFolder() {
        let running = DriveSync(id: "s1", status: "UPLOADING", sourceName: "out", destPath: "/Books/out",
                                filesTotal: 42, filesDone: 12, bytesTotal: 400, bytesSent: 100)
        XCTAssertEqual(DriveLogic.folderActivity(folderPath: "/Books", syncs: [running], uploads: []),
                       .running(line: "Syncing · 12 of 42 files", fraction: 0.25))
        XCTAssertNil(DriveLogic.folderActivity(folderPath: "/Bookshelf", syncs: [running], uploads: []))

        let checking = DriveSync(id: "s2", status: "CHECKING", sourceName: "out", destPath: "/Books")
        XCTAssertEqual(DriveLogic.folderActivity(folderPath: "/Books", syncs: [checking], uploads: []),
                       .running(line: "Syncing · checking files", fraction: nil))

        let going = [(path: "/Video", item: upload("u1", size: 100, sent: 50, state: .uploading)),
                     (path: "/Video/2026", item: upload("u2", size: 100, sent: 0, state: .queued)),
                     (path: "/Video", item: upload("u3", size: 100, sent: 100, state: .done))]
        XCTAssertEqual(DriveLogic.folderActivity(folderPath: "/Video", syncs: [], uploads: going),
                       .running(line: "Uploading 2 files", fraction: 0.25))

        // Finished cleanly: back to a plain row, whatever the 24 hours the server keeps it for.
        let done = DriveSync(id: "s3", status: "DONE", sourceName: "out", destPath: "/Books", filesDone: 42,
                             endedAt: "2026-12-03T05:00:00Z")
        XCTAssertNil(DriveLogic.folderActivity(folderPath: "/Books", syncs: [done], uploads: []))

        let failed = DriveSync(id: "s4", status: "DONE", sourceName: "data", destPath: "/Lab evidence",
                               failedCount: 1, endedAt: "2026-12-03T05:00:00Z")
        XCTAssertEqual(DriveLogic.folderActivity(folderPath: "/Lab evidence", syncs: [failed], uploads: []),
                       .failed(line: "1 file didn't sync"))
        let handled = DriveSync(id: "s5", status: "DONE", sourceName: "data", destPath: "/Lab evidence",
                                failedCount: 1, endedAt: "2026-12-03T05:00:00Z", handledAt: "2026-12-03T06:00:00Z")
        XCTAssertNil(DriveLogic.folderActivity(folderPath: "/Lab evidence", syncs: [handled], uploads: []),
                     "dealt with on another client")
        let broke = DriveSync(id: "s6", status: "FAILED", sourceName: "data", destPath: "/Lab evidence",
                              endedAt: "2026-12-03T05:00:00Z")
        XCTAssertEqual(DriveLogic.folderActivity(folderPath: "/Lab evidence", syncs: [broke], uploads: []),
                       .failed(line: "Sync failed"))
    }

    func testFolderToolbarMergesAddAndMoreIntoOneMenu() throws {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var views = ""
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/Views/DrivePhoneViews.swift")
            if let read = try? String(contentsOf: candidate, encoding: .utf8) { views = read; break }
            dir = dir.deletingLastPathComponent()
        }
        XCTAssertFalse(views.isEmpty, "DrivePhoneViews.swift should be found")
        XCTAssertFalse(views.contains("DriveAddMenu"), "upload and new-folder actions live inside DriveMoreMenu")
        let moreStart = try XCTUnwrap(views.range(of: "struct DriveMoreMenu: View {"))
        let moreEnd = try XCTUnwrap(views.range(of: "/// The current key carries its direction"))
        let more = String(views[moreStart.lowerBound..<moreEnd.lowerBound])
        XCTAssertTrue(more.contains("DriveLogic.uploadFiles"))
        XCTAssertTrue(more.contains("DriveLogic.uploadPhotos"))
        XCTAssertTrue(more.contains("DriveLogic.uploadFolder"))
        XCTAssertEqual(more.components(separatedBy: "DriveLogic.newFolderTitle").count - 1, 1,
                       "New folder appears once in the merged menu")
        XCTAssertTrue(more.contains("DriveLogic.select"))
        XCTAssertTrue(more.contains("DriveLogic.sortBy"))
        XCTAssertTrue(more.contains("DriveLogic.uploadsTitle"))
        XCTAssertTrue(more.contains("Image(systemName: \"ellipsis\")"))
        XCTAssertEqual(DriveLogic.emptyFolderNote, "Upload files, photos or a folder from ⋯.")
    }

    func testFolderListOnlyBindsSelectionDuringSelectMode() throws {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var views = ""
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/Views/DrivePhoneViews.swift")
            if let read = try? String(contentsOf: candidate, encoding: .utf8) { views = read; break }
            dir = dir.deletingLastPathComponent()
        }
        XCTAssertFalse(views.isEmpty, "DrivePhoneViews.swift should be found")
        let folderStart = try XCTUnwrap(views.range(of: "struct DriveFolderPage: View {"))
        let folderEnd = try XCTUnwrap(views.range(of: "private struct DriveSearchable: ViewModifier {"))
        let folderPage = String(views[folderStart.lowerBound..<folderEnd.lowerBound])
        XCTAssertTrue(folderPage.contains("List(selection: selecting ? $selected : nil)"),
                      "browsing rows push onto the NavigationStack and must not leave List cell selection active")
        XCTAssertFalse(folderPage.contains("List(selection: $selected)"),
                       "unconditional List(selection: $selected) strands tapped rows with a grey selection background")

        let rowStart = try XCTUnwrap(views.range(of: "struct DriveEntryRow: View {"))
        let rowEnd = try XCTUnwrap(views.range(of: "struct DriveActivityMark: View {"))
        let rowView = String(views[rowStart.lowerBound..<rowEnd.lowerBound])
        XCTAssertFalse(rowView.contains(".buttonStyle(.plain)"),
                       "browsing rows use the List cell button so taps anywhere in the row cell open the entry")
    }
}
