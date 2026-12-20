import Foundation
import XCTest
@testable import OrbitKit

/// The wires between `EvidenceFiles` and the SwiftUI that draws it. SwiftUI does not exist on Linux and
/// these files compile only in the macOS and iOS jobs, so what the views do with the reading is asserted
/// over the source, each assertion written so that cutting the wire turns it red.
///
/// What it cannot see is how any of it looks. That is what the simulator's pictures are for.
final class EvidenceFilesWiringTests: XCTestCase {

    private static let viewsPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/EvidenceFilesViews.swift"
    private static let cardPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalCards.swift"
    private static let consolePath = "src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift"
    private static let consoleViewPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift"
    private static let hostPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/TranscriptHost.swift"
    private static let reviewPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalReview.swift"
    private static let viewerPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ImageViewer.swift"

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(relative) was not found above this test. If it moved, move this check with it.")
        return ""
    }

    private func section(_ source: String, from: String, to: String) throws -> String {
        let start = try XCTUnwrap(source.range(of: from), "`\(from)` is gone")
        let end = try XCTUnwrap(source.range(of: to, range: start.upperBound..<source.endIndex), "`\(to)` is gone")
        return String(source[start.lowerBound..<end.lowerBound])
    }

    private func offset(of needle: String, in haystack: String) throws -> Int {
        let range = try XCTUnwrap(haystack.range(of: needle), "`\(needle)` is gone")
        return haystack.distance(from: haystack.startIndex, to: range.lowerBound)
    }

    private func facts() throws -> String {
        try section(try source(Self.cardPath), from: "private struct EvidenceDecisionFacts: View",
                    to: "// MARK: body")
    }

    // MARK: the card

    /// With no FILE citation the area is not built, so there is nothing to draw and no read to make.
    func testTheAreaIsBuiltOnlyForAVersionThatCitesAFile() throws {
        let facts = try facts()
        let gate = try offset(of: "if EvidenceFiles.citesFiles(row.citations) {", in: facts)
        let area = try offset(of: "EvidenceFilesArea(console: console", in: facts)
        XCTAssertLessThan(gate, area)
        XCTAssertEqual(facts.components(separatedBy: "EvidenceFilesArea(").count - 1, 1,
                       "a second area has appeared outside the gate")
    }

    /// Under what it is measured against, over what it does not establish (§2.6).
    func testTheAreaSitsUnderTheStandardAndOverTheGaps() throws {
        let facts = try facts()
        XCTAssertLessThan(try offset(of: "standardBlock", in: facts), try offset(of: "EvidenceFilesArea(", in: facts))
        XCTAssertLessThan(try offset(of: "EvidenceFilesArea(", in: facts), try offset(of: "gapsBlock", in: facts))
    }

    /// The read is made from the area, and the area is the one way to it.
    func testOnlyTheAreaAndItsPageReadTheList() throws {
        let views = try source(Self.viewsPath)
        XCTAssertTrue(views.contains("await console.readEvidenceFiles(taskID: taskID, revision: revision)"))
        let sources = try [Self.cardPath, Self.consoleViewPath, Self.hostPath, Self.reviewPath].map(source)
        for text in sources {
            XCTAssertFalse(text.contains("readEvidenceFiles("), "a read outside the area can run for a card with no file")
        }
        let console = try source(Self.consolePath)
        XCTAssertEqual(console.components(separatedBy: "api.evidenceFiles(").count - 1, 2,
                       "the first page and the next are the console's only two reads of the route")
    }

    /// The page opens from where a recycled row cannot dismiss it: the console, and over the review
    /// sheet when the card is drawn in one.
    func testThePageIsHostedOutsideTheRecyclableRows() throws {
        for path in [Self.hostPath, Self.reviewPath] {
            let text = try source(path)
            XCTAssertTrue(text.contains(".environment(\\.openEvidenceFiles,"), path)
            XCTAssertTrue(text.contains(".sheet(item: $evidenceFiles)"), path)
            XCTAssertTrue(text.contains("EvidenceFilesPage(console: console, target: target)"), path)
        }
        let views = try source(Self.viewsPath)
        let area = try section(views, from: "struct EvidenceFilesArea: View", to: "// MARK: - handing a file on")
        XCTAssertFalse(area.contains(".sheet("), "a sheet on a transcript row goes when the row scrolls out")
        XCTAssertTrue(area.contains("openFiles(EvidenceFilesTarget("))
    }

    func testChangingSessionClosesThePage() throws {
        let host = try source(Self.hostPath)
        let change = try section(host, from: ".onChange(of: console.sessionID) { _, _ in", to: "approvalReviewDrafts = ApprovalReviewDrafts()")
        XCTAssertTrue(change.contains("evidenceFiles = nil"))
        let tail = try section(host, from: "approvalReviewDrafts = ApprovalReviewDrafts()", to: "private func values<V: View>")
        XCTAssertTrue(tail.contains("imagePreviewTarget = nil"))
        XCTAssertTrue(tail.contains("imagePreviewPages = []"))
        XCTAssertTrue(tail.contains("fetchedToolImages.byCard.removeAll()"))
    }

    // MARK: only a raster image is drawn

    /// The one thing that matters most here, and the one thing a screenshot cannot show.
    func testNothingHereCanRenderAFile() throws {
        for path in [Self.viewsPath, "src/macos/OrbitKit/Sources/OrbitKit/App/EvidenceFiles.swift"] {
            let text = try source(path)
            for forbidden in ["WKWebView", "WebView", "import WebKit", "NSWorkspace", "UIApplication.shared.open",
                              "openURL", "Link(destination", "QLPreview", "QuickLook", "SFSafariViewController"] {
                XCTAssertFalse(text.contains(forbidden), "\(path) reaches for \(forbidden)")
            }
        }
    }

    /// A tile asks for a picture past the raster test and nowhere else: anything else is its kind, and
    /// a file that lost its bytes is not asked for at all.
    func testATileAsksForBytesOnlyPastTheRasterTest() throws {
        let views = try source(Self.viewsPath)
        let tile = try section(views, from: "private struct EvidenceFileTile: View", to: "// MARK: - a report")
        let gone = try offset(of: "if EvidenceFiles.isGone(file) {", in: tile)
        let raster = try offset(of: "} else if EvidenceFiles.isPicture(file) {", in: tile)
        let load = try offset(of: "loadsAttachmentImage(file.id, from: store)", in: tile)
        XCTAssertLessThan(gone, raster)
        XCTAssertLessThan(raster, load)
        XCTAssertEqual(views.components(separatedBy: "loadsAttachmentImage(").count - 1, 2,
                       "bytes are asked for as a picture by the tile and by a Mac's viewer, and nothing else")
    }

    /// A type is only what the uploader said, and an `NSImage` draws SVG and PDF from any bytes. What it
    /// decoded to has to be a bitmap before it is drawn.
    func testAMacDrawsOnlyWhatDecodedToABitmap() throws {
        let views = try source(Self.viewsPath)
        XCTAssertTrue(views.contains("image.representations.contains { $0 is NSBitmapImageRep } ? image : nil"))
        XCTAssertEqual(views.components(separatedBy: "store.image(for:").count - 1, 0,
                       "a picture is read past the bitmap test, through `evidencePicture`")
    }

    /// A press on a tile: a picture opens the viewer, any other file with bytes is saved, one with no
    /// bytes does neither.
    func testAPressOnATile() throws {
        let views = try source(Self.viewsPath)
        let tile = try section(views, from: "let picture = EvidenceFiles.isPicture(file) && !store.isNotPicture(file.id)",
                               to: "// MARK: - the viewer")
        XCTAssertLessThan(try offset(of: "if EvidenceFiles.isGone(file) {", in: tile), try offset(of: "Button {", in: tile))
        XCTAssertTrue(tile.contains("if picture { onView(file) } else { onSave(file) }"))
    }

    /// A row's tiles start level, though a picture has no caption and a file beside it does.
    func testARowsTilesStartLevel() throws {
        XCTAssertTrue(try source(Self.viewsPath).contains("GridItem(.adaptive(minimum: 104), spacing: 8, alignment: .top)"))
    }

    /// The viewer pages the pictures, and nothing else reaches it.
    func testTheViewerPagesOnlyPictures() throws {
        let views = try source(Self.viewsPath)
        let page = try section(views, from: "struct EvidenceFilesPage: View", to: "private struct EvidencePageTile: View")
        XCTAssertTrue(page.contains("EvidenceFiles.pictures(list.files)"))
    }

    // MARK: what leaves the app

    /// Whatever the viewer or a tile hands on is marked on a Mac, by the one way bytes leave here.
    func testAMacsSaveAndShareCarryTheMark() throws {
        let views = try source(Self.viewsPath)
        XCTAssertEqual(views.components(separatedBy: "try DownloadMark.write(data, to: url)").count - 1, 2,
                       "the save panel's file and the shared file")
        XCTAssertFalse(views.contains("data.write("), "bytes written here without the mark")
    }

    /// On a phone the share sheet is where Save to Files is, and `FileHandoff` is what shows it.
    func testAPhoneHandsOnThroughTheShareSheet() throws {
        let handoff = try section(try source(Self.viewsPath), from: "private enum EvidenceFileHandoff",
                                  to: "#if os(macOS)\n/// A Mac's share control")
        XCTAssertTrue(handoff.contains("#if os(iOS)\n        return FileHandoff.deliver(data, named: name)"))
    }

    /// A reader told nothing about a save that did not happen has been told it did.
    func testAFailedSaveSaysSo() throws {
        let views = try source(Self.viewsPath)
        XCTAssertEqual(views.components(separatedBy: ".alert(EvidenceFiles.downloadFailed, isPresented: $saveFailed)").count - 1, 2,
                       "the page and the viewer: a toast would float underneath both")
    }

    // MARK: the pager

    /// The viewer says where it is, so the pager's own counter gives way. Every other viewer keeps it, and
    /// the whole screen.
    func testThePagerGivesWayOnlyWhenItIsSetBetweenBars() throws {
        let viewer = try source(Self.viewerPath)
        XCTAssertTrue(viewer.contains("if inset == nil { pageCounter }"))
        XCTAssertTrue(viewer.contains(".statusBarHidden(inset == nil)"))
        XCTAssertTrue(viewer.contains(".onChange(of: index) { _, new in inset?.onPage(new) }"))
        XCTAssertTrue(viewer.contains("init(images: [PreviewImage], startIndex: Int, inset: Inset? = nil)"))
        XCTAssertTrue(viewer.contains("longerThan: inset?.longerThan)"))
    }

    /// Between its bars the pager is held to its own frame, and a phone's screenshot opens whole there.
    func testTheViewerHoldsThePagerBetweenItsBars() throws {
        let views = try source(Self.viewsPath)
        let viewer = try section(views, from: "private struct EvidenceFileViewer: View", to: "#if os(macOS)\n    private func arrow")
        XCTAssertTrue(viewer.contains("pager.frame(maxWidth: .infinity, maxHeight: .infinity).clipped()"),
                      "a long picture runs under the caption and the dots")
        XCTAssertTrue(viewer.contains("ImagePagerView.Inset(longerThan: Self.longerThan"))
    }

    // MARK: the pin

    private func tile() throws -> String {
        try section(try source(Self.viewsPath), from: "private struct EvidencePageTile: View", to: "// MARK: - the viewer")
    }

    /// The owner's choice on the board: a picture only says it is pinned on the page, and whatever has no
    /// viewer keeps a pin on its tile, when the server offers one.
    func testAPictureIsOnlyMarkedOnThePageAndWhatHasNoViewerHasThePin() throws {
        let corner = try section(try tile(), from: "private func corner(picture: Bool)", to: "var body: some View {")
        let picture = try offset(of: "if picture {", in: corner)
        let mark = try offset(of: "if EvidenceFiles.isPinned(file) {", in: corner)
        let offered = try offset(of: "} else if EvidenceFiles.canPin(file) {", in: corner)
        let press = try offset(of: "Button { onPin(file) }", in: corner)
        XCTAssertLessThan(picture, mark)
        XCTAssertLessThan(mark, offered)
        XCTAssertLessThan(offered, press, "the only press is past the server's offer, and past being a picture")
        XCTAssertEqual(corner.components(separatedBy: "Button {").count - 1, 1)
    }

    /// In the viewer, beside the way to keep it, and only where the server offers one.
    func testTheViewerPinsOnlyWhatTheServerOffers() throws {
        let views = try source(Self.viewsPath)
        let caption = try section(views, from: "private var caption: some View {", to: "private var pinButton: some View {")
        XCTAssertLessThan(try offset(of: "if EvidenceFiles.canPin(live) { pinButton }", in: caption), try offset(of: "keep\n", in: caption))
        XCTAssertTrue(caption.contains("EvidenceFiles.keep(live)"), "how long it stays, in the caption")
    }

    /// A press goes through one door, and what it answers reaches the list a page and a viewer read.
    func testAPressGoesThroughTheConsole() throws {
        let console = try source(Self.consolePath)
        let press = try section(console, from: "func pressEvidenceFilePin(taskID: String, file: EvidenceFile) async -> Bool {",
                                to: "private func changeEvidenceFile(")
        XCTAssertTrue(press.contains("api.setAttachmentPinned(file.id, pinned: !EvidenceFiles.isPinned(file))"))
        XCTAssertTrue(press.contains("$0.withPin(answer)"))
        XCTAssertTrue(press.contains("if ExpiredAttachment(error) != nil { changeEvidenceFile(taskID: taskID, file.id) { $0.notPinnable() } }"),
                      "told the bytes went, it stops offering")
        XCTAssertEqual(try source(Self.viewsPath).components(separatedBy: "api.setAttachmentPinned").count - 1, 0)
    }

    /// A page with no citations, as from a receipt, still says what its reports said.
    func testAPageReadsItsReportsOffTheListToo() throws {
        let views = try source(Self.viewsPath)
        let page = try section(views, from: "struct EvidenceFilesPage: View", to: "private struct EvidencePageTile: View")
        XCTAssertTrue(page.contains("EvidenceFiles.reports(target.citations, files: read.list?.files ?? [])"))
    }

    // MARK: the receipt

    /// With no FILE citation a receipt is what it has always been, and no receipt reads anything until its
    /// entry is pressed: `decided` rides every poll.
    func testAReceiptOffersItsFilesOnlyWhenItCitesThemAndReadsNothing() throws {
        let cards = try source(Self.cardPath)
        let receipt = try section(cards, from: "private struct EvidenceDecisionReceiptCard: View",
                                  to: "/// The settlement gate: whether this set of criteria")
        XCTAssertTrue(receipt.contains("if decided.citesFiles == true { filesEntry }"))
        XCTAssertEqual(receipt.components(separatedBy: "filesEntry").count - 1, 2, "gated, and defined")
        XCTAssertTrue(receipt.contains("openFiles(EvidenceFilesTarget(taskID: decided.taskId, revision: decided.evidenceRevision, citations: []))"))
        for read in ["console.", ".task {", ".task(id", "api.", "readEvidenceFiles"] {
            XCTAssertFalse(receipt.contains(read), "a receipt reads nothing: found \(read)")
        }
    }

    // MARK: a conversation's placeholder

    /// Told the bytes went comes first, because it is a 4xx as well, and every other 4xx is still a file chip.
    func testAReadToldTheBytesWentIsNotAFileChip() throws {
        let store = try source("src/macos/OrbitApp/Sources/OrbitApp/AttachmentImageStore.swift")
        let load = try section(store, from: "func load(_ id: String) async {", to: "func keep(_ id: String) async {")
        XCTAssertLessThan(try offset(of: "catch let error where ExpiredAttachment(error) != nil", in: load),
                          try offset(of: "catch let APIError.http(status, _) where (400..<500).contains(status)", in: load))
        XCTAssertTrue(store.contains("return entry.image == nil && entry.expired == nil"), "and it is not a file that failed to decode")
    }

    /// Every view of a conversation's picture asks before it falls back to a chip.
    func testEveryPictureInAConversationSaysItExpired() throws {
        let views = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/AttachmentViews.swift")
        let markdown = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/MarkdownView.swift")
        XCTAssertEqual(views.components(separatedBy: "else if let expired = store.expiry(attachment.id) {").count - 1, 2,
                       "a single image and a grid's tile")
        XCTAssertLessThan(try offset(of: "else if let expired = store.expiry(id) {", in: markdown),
                          try offset(of: "} else if store.isNotImage(id) {", in: markdown))
        XCTAssertTrue(markdown.contains("private var expired: ExpiredAttachment? { attachmentID.flatMap { store?.expiry($0) } }"),
                      "and a file's card")
        let viewer = try section(try source(Self.viewerPath), from: "private func attachmentPage", to: "private func pageBody")
        XCTAssertLessThan(try offset(of: "store.expiry(attachmentID)", in: viewer), try offset(of: "store.isNotImage(attachmentID)", in: viewer))
    }

    /// A page whose bytes will never draw says so rather than spinning for as long as it is open.
    func testAPagerPageWithNoPictureStopsWaiting() throws {
        let viewer = try source(Self.viewerPath)
        let page = try section(viewer, from: "private func attachmentPage", to: "private func pageBody")
        XCTAssertLessThan(try offset(of: "store.isNotImage(attachmentID)", in: page), try offset(of: "ProgressView().tint(.white)", in: page))
    }
}
