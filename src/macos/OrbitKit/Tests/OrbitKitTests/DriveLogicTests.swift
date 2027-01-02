import XCTest
@testable import OrbitKit

/// Drive' reading rules (board docs/mocks/drive 03-mac, 01-ios), held to the web's src/web/src/lib/drive.ts,
/// driveSwitch.ts, the upload tray and Trash.
final class DriveLogicTests: XCTestCase {
    private var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    private let now = DriveLogic.date("2026-11-24T15:00:00.000Z")!

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    // MARK: the switch

    /// The row is drawn unless the server says `documents.enabled == false`: an older server that omits the field and
    /// a failed read count as on, as on the web. Until the read finishes it stays out.
    func testTheSidebarRowFollowsTheCapabilitiesRead() throws {
        XCTAssertFalse(DriveLogic.shown(nil))
        XCTAssertTrue(DriveLogic.shown(.success(nil)))
        XCTAssertTrue(DriveLogic.shown(.failure(URLError(.notConnectedToInternet))))
        let older = try decode(ServerCapabilities.self, #"{"managedRunners":{"enabled":true}}"#)
        XCTAssertNil(older.documents)
        XCTAssertTrue(DriveLogic.shown(.success(older)))
        let on = try decode(ServerCapabilities.self, #"{"documents":{"enabled":true}}"#)
        XCTAssertTrue(DriveLogic.shown(.success(on)))
        let off = try decode(ServerCapabilities.self, #"{"managedRunners":{"enabled":false},"documents":{"enabled":false}}"#)
        XCTAssertEqual(off.documents?.enabled, false)
        XCTAssertEqual(off.managedRunners?.enabled, false)
        XCTAssertFalse(DriveLogic.shown(.success(off)))
        let malformed = try decode(ServerCapabilities.self, #"{"documents":"yes"}"#)
        XCTAssertTrue(DriveLogic.shown(.success(malformed)))
    }

    /// Documents sits right under the Wiki in the Mac's source list, with no count, and only when shown.
    func testDriveRowSitsUnderTheWikiWithNoCount() {
        let rows = AgentListLogic.sidebarSections(AppSection.workSections, wiki: true,
                                                  wikiWaiting: 3, drive: true)
        XCTAssertEqual(rows.map(\.section), [.projects, .tasks, .wiki, .drive])
        XCTAssertEqual(rows.last?.waiting, 0)
        let noWiki = AgentListLogic.sidebarSections(AppSection.workSections, wiki: false,
                                                    wikiWaiting: 0, drive: true)
        XCTAssertEqual(noWiki.map(\.section), [.projects, .tasks, .drive])
        let off = AgentListLogic.sidebarSections(AppSection.workSections, wiki: true,
                                                 wikiWaiting: 0, drive: false)
        XCTAssertFalse(off.map(\.section).contains(.drive))
        XCTAssertEqual(AppSection.drive.title, "Drive")
        XCTAssertEqual(AppSection.drive.systemImage, "folder")
    }

    /// The Trash and Storage rows under Drive are their own selections, and select back to themselves.
    func testTrashAndStorageAreSidebarSelectionsOfTheirOwn() {
        XCTAssertEqual(SidebarLogic.selection(section: .drive, agentID: nil, machineDraftRunnerID: nil,
                                              projectID: nil, drivePlace: .trash), .drive(.trash))
        XCTAssertEqual(SidebarLogic.selection(section: .drive, agentID: nil, machineDraftRunnerID: nil,
                                              projectID: nil, drivePlace: .storage), .drive(.storage))
        XCTAssertEqual(SidebarLogic.selection(section: .drive, agentID: nil, machineDraftRunnerID: nil,
                                              projectID: nil, drivePlace: .drive), .section(.drive))
        XCTAssertEqual(SidebarLogic.selection(section: .tasks, agentID: nil, machineDraftRunnerID: nil,
                                              projectID: nil, drivePlace: .trash), .section(.tasks))
        XCTAssertEqual(SidebarLogic.target(.drive(.storage)), .drive(.storage))
        XCTAssertEqual(SidebarLogic.target(.section(.drive)), .section(.drive))
    }

    /// `drive.changed` re-reads the page; `drive.sync` the agents' syncs as well. Neither reads the Open list.
    func testDriveEventsRouteToDocuments() throws {
        let changed = ControlEvent(type: .driveChanged, sessionId: "", agentId: nil, ts: "", data: nil)
        let sync = try decode(ControlEvent.self, #"{"type":"drive.sync","sessionId":"","ts":"t","data":{"id":"s1"}}"#)
        XCTAssertEqual(sync.type, .driveSync)
        XCTAssertEqual(ControlEventRoute.of(changed), .drive(syncs: false))
        XCTAssertEqual(ControlEventRoute.of(sync), .drive(syncs: true))
        XCTAssertFalse(ControlEventRoute.of(sync).readsOpenList)
    }

    // MARK: sizes and dates

    func testSizesAreCountedInThousandsLikeTheWeb() {
        XCTAssertEqual(DriveLogic.formatSize(0), "0 B")
        XCTAssertEqual(DriveLogic.formatSize(999), "999 B")
        XCTAssertEqual(DriveLogic.formatSize(1000), "1 KB")
        XCTAssertEqual(DriveLogic.formatSize(3_000), "3 KB")
        XCTAssertEqual(DriveLogic.formatSize(18_400), "18 KB")
        XCTAssertEqual(DriveLogic.formatSize(1_200_000), "1.2 MB")
        XCTAssertEqual(DriveLogic.formatSize(9_960), "10 KB")
        XCTAssertEqual(DriveLogic.formatSize(212_000_000), "212 MB")
        XCTAssertEqual(DriveLogic.formatSize(3_100_000_000), "3.1 GB")
        XCTAssertEqual(DriveLogic.rate(12_000_000), "12 MB/s")
        XCTAssertEqual(DriveLogic.timeLeft(bytesLeft: 100, rate: 10), "under a minute left")
        XCTAssertEqual(DriveLogic.timeLeft(bytesLeft: 1200, rate: 10), "about 2 min left")
        XCTAssertNil(DriveLogic.timeLeft(bytesLeft: 1200, rate: nil))
    }

    func testModifiedReadsLikeFinder() {
        let c = utc
        XCTAssertEqual(DriveLogic.formatWhen("2026-11-24T14:02:11.120Z", now: now, calendar: c), "14:02")
        XCTAssertEqual(DriveLogic.formatWhen("2026-11-23T09:00:00Z", now: now, calendar: c), "Yesterday")
        XCTAssertEqual(DriveLogic.formatWhen("2026-11-16T09:00:00.000Z", now: now, calendar: c), "Nov 16")
        XCTAssertEqual(DriveLogic.formatWhen("2025-11-16T09:00:00.000Z", now: now, calendar: c), "Nov 16, 2025")
        XCTAssertEqual(DriveLogic.formatWhen("not a date", now: now, calendar: c), "")
        XCTAssertEqual(DriveLogic.formatWhenLong("2026-11-24T14:02:00.000Z", now: now, calendar: c), "Today 14:02")
        XCTAssertEqual(DriveLogic.formatWhenLong("2026-11-23T09:12:00.000Z", now: now, calendar: c), "Yesterday 09:12")
        XCTAssertEqual(DriveLogic.formatWhenLong("2026-11-17T09:12:00.000Z", now: now, calendar: c), "Nov 17")
    }

    // MARK: a folder

    func testFoldersComeFirstThenNamesAsFinderOrdersThem() {
        let entries = [
            DriveEntry(id: "1", parentId: "r", kind: "FILE", name: "file10.md"),
            DriveEntry(id: "2", parentId: "r", kind: "FOLDER", name: "screens"),
            DriveEntry(id: "3", parentId: "r", kind: "FILE", name: "file2.md"),
            DriveEntry(id: "4", parentId: "r", kind: "FOLDER", name: "Assets"),
        ]
        XCTAssertEqual(DriveLogic.sorted(entries).map(\.name), ["Assets", "screens", "file2.md", "file10.md"])
    }

    func testFolderNamesAndPaths() {
        XCTAssertEqual(DriveLogic.folderLabel("/"), "Drive")
        XCTAssertEqual(DriveLogic.folderLabel("/Projects/Orbit UI migration"), "Orbit UI migration")
        XCTAssertEqual(DriveLogic.searchFolder("/"), "Drive")
        XCTAssertEqual(DriveLogic.searchFolder("/a/b"), "Drive/a/b")
        let root = DriveEntry(id: "r", parentId: nil, kind: "FOLDER", name: "")
        XCTAssertEqual(DriveLogic.folderTitle(root), "Drive")
        XCTAssertEqual(DriveLogic.folderTitle(DriveEntry(id: "f", parentId: "r", kind: "FOLDER", name: "out")), "out")
        let folder = DriveEntry(id: "f", parentId: "r", kind: "FOLDER", name: "screens")
        XCTAssertEqual(DriveLogic.sizeColumn(folder), "—")
        XCTAssertEqual(DriveLogic.sizeColumn(folder, folderCount: 9), "9 items")
        XCTAssertEqual(DriveLogic.sizeColumn(DriveEntry(id: "x", parentId: "r", kind: "FILE", name: "a", sizeBytes: 96_000)), "96 KB")
    }

    func testNamesTheServerWouldRefuseAreCaughtFirst() {
        XCTAssertNil(DriveLogic.nameProblem("brief.md"))
        XCTAssertNotNil(DriveLogic.nameProblem("  "))
        XCTAssertNotNil(DriveLogic.nameProblem("a/b"))
        XCTAssertNotNil(DriveLogic.nameProblem(".."))
    }

    func testAFolderCannotMoveIntoItselfOrUnderItself() {
        let folder = DriveEntry(id: "f", parentId: "r", kind: "FOLDER", name: "screens")
        XCTAssertFalse(DriveLogic.canMove(folder, into: "f", ancestorsOfTarget: ["r"]))
        XCTAssertFalse(DriveLogic.canMove(folder, into: "r", ancestorsOfTarget: []))
        XCTAssertFalse(DriveLogic.canMove(folder, into: "child", ancestorsOfTarget: ["r", "f"]))
        XCTAssertTrue(DriveLogic.canMove(folder, into: "other", ancestorsOfTarget: ["r"]))
    }

    // MARK: who wrote it

    /// Rule 6, both forms: the session's name where it was checked (and it links there), else "An agent on Orbit Cloud".
    func testWhoLastWroteAFile() {
        XCTAssertEqual(DriveLogic.writerText(DriveWriter(kind: "OWNER")), "You")
        let checked = DriveWriter(kind: "AGENT", sessionId: "s1", runnerId: "r1")
        XCTAssertEqual(DriveLogic.writerText(checked, sessionTitle: "Redesign the sign-in page\nmore"),
                       "Agent in Redesign the sign-in page")
        XCTAssertEqual(DriveLogic.writerText(checked), "Agent in a session")
        XCTAssertEqual(DriveLogic.writerSession(checked), "s1")
        let unchecked = DriveWriter(kind: "AGENT", sessionId: nil, runnerId: "r1")
        XCTAssertEqual(DriveLogic.writerText(unchecked), "An agent on Orbit Cloud")
        XCTAssertNil(DriveLogic.writerSession(unchecked))
        XCTAssertNil(DriveLogic.writerSession(DriveWriter(kind: "OWNER", sessionId: "s")))
    }

    // MARK: previews

    func testAJSONPreviewIsIndentedInItsOwnOrder() {
        let minified = #"{"events":[{"seq":161,"type":"tool_result","payload":{"text":"a, b: {c}","ok":true,"n":null}}],"empty":{},"none":[ ],"esc":"q\"x"}"#
        XCTAssertEqual(DriveLogic.previewText(name: "guest-tail.JSON", data: Data(minified.utf8)), """
        {
          "events": [
            {
              "seq": 161,
              "type": "tool_result",
              "payload": {
                "text": "a, b: {c}",
                "ok": true,
                "n": null
              }
            }
          ],
          "empty": {},
          "none": [],
          "esc": "q\\"x"
        }
        """)
        // JSON cut at the preview's limit, or not JSON at all, stays as written; so does any other text.
        let cut = #"{"events":[{"seq":161"#
        XCTAssertEqual(DriveLogic.previewText(name: "big.json", data: Data(cut.utf8)), cut)
        XCTAssertEqual(DriveLogic.previewText(name: "a.jsonl", data: Data(#"{"a":1}"#.utf8)), #"{"a":1}"#)
        XCTAssertEqual(DriveLogic.previewText(name: "notes.txt", data: Data(#"{"a":1}"#.utf8)), #"{"a":1}"#)
    }

    func testWhichPreviewAFileGets() {
        XCTAssertEqual(DriveLogic.preview(name: "sign-in-v3.png", size: 1_200_000), .picture)
        XCTAssertEqual(DriveLogic.preview(name: "huge.png", size: 31 * 1024 * 1024), .none)
        XCTAssertEqual(DriveLogic.preview(name: "migration-notes.md", size: 18_000), .markdown)
        XCTAssertEqual(DriveLogic.preview(name: "01-board.html", size: 42_000), .html)
        XCTAssertEqual(DriveLogic.preview(name: "index.HTM", size: 42_000), .html)
        XCTAssertEqual(DriveLogic.systemImage(DriveEntry(id: "h", parentId: "r", kind: "FILE", name: "01-board.html", sizeBytes: 10)), "globe")
        XCTAssertEqual(DriveLogic.previewBytes(.html, size: 5_000_000), DriveLogic.textPreviewBytes)
        XCTAssertNil(DriveLogic.previewBytes(.html, size: 5_000))
        XCTAssertEqual(DriveLogic.preview(name: "route-inventory.csv", size: 96_000), .text)
        XCTAssertEqual(DriveLogic.preview(name: "Dockerfile", size: 10), .text)
        XCTAssertEqual(DriveLogic.preview(name: "spec.pdf", size: 10), .pdf)
        XCTAssertEqual(DriveLogic.preview(name: "figma-export.zip", size: 10), .none)
        // A video streams, however large (board drive-video-player 02); AVPlayer opens MP4 and QuickTime only.
        XCTAssertEqual(DriveLogic.preview(name: "Episode 01.MKV", size: 900_000_000), .video)
        XCTAssertEqual(DriveLogic.systemImage(DriveEntry(id: "v", parentId: "r", kind: "FILE", name: "clip.webm", sizeBytes: 10)), "film")
        XCTAssertTrue(DriveLogic.playsHere("Episode 02.mp4"))
        XCTAssertFalse(DriveLogic.playsHere("Episode 01.mkv"))
        XCTAssertEqual(DriveLogic.videoUnplayable(on: "iPhone"), "iPhone can't play this video")
        XCTAssertEqual(DriveLogic.videoUnplayableNote("Episode 01.mkv"),
                       "It's an .mkv file. Open it in a player app such as VLC or Infuse, or download it.")
        XCTAssertEqual(DriveLogic.downloadSized(882_900_000), "Download (883 MB)")
        XCTAssertEqual(DriveLogic.previewBytes(.markdown, size: 5_000_000), DriveLogic.textPreviewBytes)
        XCTAssertNil(DriveLogic.previewBytes(.markdown, size: 5_000))
        XCTAssertNil(DriveLogic.previewBytes(.picture, size: 5_000_000))
        let png = DriveEntry(id: "1", parentId: "r", kind: "FILE", name: "a.png", sizeBytes: 1_200_000)
        XCTAssertEqual(DriveLogic.systemImage(png), "photo")
        XCTAssertTrue(DriveLogic.thumbnailed(png))
        XCTAssertFalse(DriveLogic.thumbnailed(png, size: 7 * 1024 * 1024))
        XCTAssertFalse(DriveLogic.thumbnailed(DriveEntry(id: "3", parentId: "r", kind: "FILE", name: "b.jpg",
                                                         sizeBytes: 6 * 1024 * 1024 + 1)))
        XCTAssertFalse(DriveLogic.thumbnailed(DriveEntry(id: "4", parentId: "r", kind: "FILE", name: "c.pdf", sizeBytes: 10)))
        XCTAssertFalse(DriveLogic.thumbnailed(DriveEntry(id: "5", parentId: "r", kind: "FOLDER", name: "d.png")))
        XCTAssertEqual(DriveLogic.systemImage(DriveEntry(id: "2", parentId: "r", kind: "FOLDER", name: "x")), "folder.fill")
    }

    // MARK: decoding the server's answers

    func testAFolderListingDecodes() throws {
        let json = #"""
        {"folder":{"id":"root","parentId":null,"kind":"FOLDER","name":"","sizeBytes":0,"mtime":"2026-11-24T14:02:00.000Z",
          "currentVersionId":null,"seq":"12","createdAt":"x","updatedAt":"x",
          "lastWriter":{"kind":"OWNER","sessionId":null,"runnerId":null,"at":"2026-11-24T14:02:00.000Z"},
          "trashedAt":null,"trashGroupId":null},
         "entries":[{"id":"e1","parentId":"root","kind":"FILE","name":"sign-in-v3.png","sizeBytes":1200000,
          "mtime":"2026-11-24T14:02:00.000Z","currentVersionId":"v1","seq":4,"createdAt":"x","updatedAt":"x",
          "lastWriter":{"kind":"AGENT","sessionId":"s1","runnerId":"r1","at":"2026-11-24T14:02:00.000Z"},
          "trashedAt":null,"trashGroupId":null,"futureField":1}],
         "nextCursor":null}
        """#
        let listing = try decode(DriveListing.self, json)
        XCTAssertNil(listing.folder.parentId)
        XCTAssertEqual(listing.entries.first?.lastWriter.sessionId, "s1")
        XCTAssertEqual(listing.entries.first?.sizeBytes, 1_200_000)
        XCTAssertTrue(listing.entries.first?.isFile == true)
    }

    func testTrashSyncsAndShareAnswersDecode() throws {
        let trash = try decode(DriveTrashPage.self, #"""
        {"groups":[{"id":"g1","kind":"DELETE","folderId":"f","folderPath":"/Orbit UI migration","createdAt":"2026-11-24T14:20:00.000Z",
          "itemCount":18,"sizeBytes":46000000,"actor":{"kind":"AGENT","sessionId":null,"runnerId":"r1"},
          "items":[{"id":"e","parentId":"f","kind":"FOLDER","name":"old-screens","sizeBytes":0,"mtime":"x","currentVersionId":null,
          "seq":1,"createdAt":"x","updatedAt":"x","lastWriter":{"kind":"OWNER","sessionId":null,"runnerId":null,"at":"x"},
          "trashedAt":"x","trashGroupId":"g1"}],"version":null},
         {"id":"g2","kind":"VERSION","folderId":"f","folderPath":"/Orbit UI migration","createdAt":"2026-11-24T09:12:00.000Z",
          "itemCount":1,"sizeBytes":1100000,"actor":{"kind":"OWNER","sessionId":null,"runnerId":null},"items":[],
          "version":{"id":"v0","entryId":"e1","sizeBytes":1100000,"chunkCount":1,"createdAt":"x","current":false,
          "writer":{"kind":"OWNER","sessionId":null,"runnerId":null},"replacedAt":"x","trashGroupId":"g2",
          "entry":{"id":"e1","parentId":"f","kind":"FILE","name":"sign-in-v3.png","sizeBytes":1200000,"mtime":"x",
          "currentVersionId":"v1","seq":3,"createdAt":"x","updatedAt":"x",
          "lastWriter":{"kind":"OWNER","sessionId":null,"runnerId":null,"at":"x"},"trashedAt":null,"trashGroupId":null}}}],
         "nextCursor":null}
        """#)
        XCTAssertEqual(trash.groups.count, 2)
        XCTAssertEqual(trash.groups[1].version?.entry.name, "sign-in-v3.png")

        let syncs = try decode(DriveSyncList.self, #"""
        {"syncs":[{"id":"s","status":"UPLOADING","sourceName":"out","destPath":"/Reports/out","destEntryId":"d",
          "session":{"id":"x","title":"Weekly report"},"filesSeen":42,"filesTotal":42,"filesDone":12,"filesSame":0,
          "filesDeleted":0,"bytesTotal":900000000,"bytesSent":90000000,"currentPath":"charts/q3-margin.png",
          "failed":[],"failedCount":0,"error":null,"startedAt":"x","updatedAt":"x","endedAt":null}]}
        """#)
        XCTAssertTrue(syncs.syncs[0].running)

        let share = try decode(DriveShareAnswer.self, #"""
        {"link":{"id":"l","kind":"DRIVE_FILE","token":"tok","include":{},"expiresAt":null,"state":"ACTIVE",
          "root":{"id":"e1","title":"deploy-checklist.md","pinnedIsCurrent":true}},
         "warnings":[{"kind":"AWS access key","line":14}],"checkedBytes":7000,"partial":false}
        """#)
        XCTAssertEqual(share.warnings.first?.line, 14)
        XCTAssertEqual(DriveLogic.publicURL(share.link, base: URL(string: "https://orbit.example")!).absoluteString,
                       "https://orbit.example/s/tok")

        // Settings → Shared links' kinds and a drive file's sit side by side in one list: only drive files are kept.
        let links = try decode(DriveShareLinkList.self, #"""
        {"links":[{"id":"a","kind":"DRIVE_FILE","token":"t","state":"PAUSED","root":{"id":"e","title":"x"}},
                  {"id":"b","kind":"SESSION","token":"u","state":"ACTIVE","root":"not an object"}]}
        """#)
        XCTAssertEqual(links.links.map(\.id), ["a"])
        XCTAssertTrue(links.links[0].root.pinnedIsCurrent)
    }

    // MARK: share

    func testTheSecretWarningNamesTheShapeAndLine() {
        XCTAssertEqual(DriveLogic.shapeLabel("an AWS access key id"), "An AWS access key id")
        XCTAssertEqual(DriveLogic.shareTitle("deploy-checklist.md"), "Share a link to “deploy-checklist.md”?")
        XCTAssertEqual(DriveLogic.shareAnyway, "Share Anyway")
        XCTAssertEqual(DriveLogic.partialNote(25_000_000), "Only the first 25 MB of this file was checked for secrets.")
    }

    // MARK: Trash

    private func group(_ id: String, kind: String = "DELETE", items: [DriveEntry] = [], count: Int = 18,
                       bytes: Int = 46_000_000, version: DriveTrashVersion? = nil,
                       actor: DriveWriter = DriveWriter(kind: "AGENT", runnerId: "r")) -> DriveTrashGroup {
        DriveTrashGroup(id: id, kind: kind, folderPath: "/Orbit UI migration", createdAt: "2026-11-24T14:20:00.000Z",
                            itemCount: count, sizeBytes: bytes, actor: actor, items: items, version: version)
    }

    func testTrashGroupsReadByFolderAndTime() {
        let c = utc
        let deleted = group("g1")
        XCTAssertEqual(DriveLogic.groupTitle(deleted), "Orbit UI migration")
        XCTAssertEqual(DriveLogic.groupSubtitle(deleted, writer: DriveLogic.writerText(deleted.actor), now: now, calendar: c),
                       "Today 14:20 · an agent on Orbit Cloud · 18 items")
        let mine = group("g3", count: 2, actor: DriveWriter(kind: "OWNER"))
        XCTAssertEqual(DriveLogic.groupSubtitle(mine, writer: "You", now: now, calendar: c), "Today 14:20 · you · 2 items")
        let file = DriveEntry(id: "e1", parentId: "f", kind: "FILE", name: "sign-in-v3.png")
        let replaced = group("g2", kind: "VERSION", count: 1, bytes: 1_100_000,
                             version: DriveTrashVersion(id: "v0", entryId: "e1", sizeBytes: 1_100_000, createdAt: "x",
                                                            writer: DriveWriter(kind: "OWNER"), entry: file))
        XCTAssertEqual(DriveLogic.groupSubtitle(replaced, writer: "You", now: now, calendar: c), "Today 14:20 · earlier version")
        XCTAssertEqual(DriveLogic.trashSummary([deleted, replaced]), "19 items · 47 MB")
        XCTAssertEqual(DriveLogic.deleteForGoodMessage(deleted),
                       "18 items from Orbit UI migration are deleted for good. This can't be undone.")
        XCTAssertEqual(DriveLogic.deleteForGoodMessage(replaced),
                       "This earlier version of sign-in-v3.png is deleted for good. This can't be undone.")
        XCTAssertEqual(DriveLogic.emptyTrashMessage([deleted, replaced]),
                       "19 items (47 MB) are deleted for good. This can't be undone.")
        // The iPhone's Trash opens from a page in binary units, and says the same figure.
        XCTAssertEqual(DriveLogic.trashSummary([deleted, replaced], size: DriveLogic.storageSize), "19 items · 44.9 MiB")
        XCTAssertEqual(DriveLogic.emptyTrashMessage([deleted, replaced], size: DriveLogic.storageSize),
                       "19 items (44.9 MiB) are deleted for good. This can't be undone.")
    }

    /// Delete for good says when it ends a share link: a paused link on a file in the group (or deep in a folder of it),
    /// or a link pinned to the replaced version.
    func testDeletingAGroupForGoodSaysWhenItEndsALink() {
        let top = DriveEntry(id: "e1", parentId: "f", kind: "FILE", name: "a.md")
        let deleted = group("g1", items: [top])
        let link = DriveShareLink(id: "l", token: "t", state: "PAUSED",
                                      root: .init(id: "e1", title: "a.md", pinnedIsCurrent: true))
        XCTAssertTrue(DriveLogic.groupEndsALink(deleted, links: [link], trashGroupOf: [:]))
        let deep = DriveShareLink(id: "l2", token: "t", state: "PAUSED", root: .init(id: "deep", title: nil, pinnedIsCurrent: true))
        XCTAssertTrue(DriveLogic.groupEndsALink(deleted, links: [deep], trashGroupOf: ["deep": "g1"]))
        XCTAssertFalse(DriveLogic.groupEndsALink(deleted, links: [deep], trashGroupOf: ["deep": "other"]))
        let replaced = group("g2", kind: "VERSION", version: DriveTrashVersion(
            id: "v0", entryId: "e9", sizeBytes: 1, createdAt: "x", writer: DriveWriter(kind: "OWNER"), entry: top))
        let pinnedEarlier = DriveShareLink(id: "l3", token: "t", root: .init(id: "e9", title: nil, pinnedIsCurrent: false))
        let pinnedNow = DriveShareLink(id: "l4", token: "t", root: .init(id: "e9", title: nil, pinnedIsCurrent: true))
        XCTAssertTrue(DriveLogic.groupEndsALink(replaced, links: [pinnedEarlier], trashGroupOf: [:]))
        XCTAssertFalse(DriveLogic.groupEndsALink(replaced, links: [pinnedNow], trashGroupOf: [:]))
    }

    // MARK: Storage

    func testStorageSplitsTheDriveIntoFilesAndTrash() {
        let gib = 1024 * 1024 * 1024
        let usage = DriveUsage(totalBytes: 18 * gib, driveBytes: 12 * gib, trashBytes: gib, otherBytes: 6 * gib)
        // No quota: the bar is what the Drive keeps, and everything else is not in it.
        let bar = DriveLogic.spaceBar(usage)
        XCTAssertEqual(bar.files, 11.0 / 12.0, accuracy: 0.0001)
        XCTAssertEqual(bar.trash, 1.0 / 12.0, accuracy: 0.0001)
        XCTAssertNil(DriveLogic.capacity(usage))
        XCTAssertEqual(DriveLogic.storageLegend(usage), ["Files 11 GiB", "Trash 1 GiB"])
        XCTAssertEqual(DriveLogic.trashValue(count: 822, usage: usage), "822 items · 1 GiB")
        XCTAssertEqual(DriveLogic.trashValue(count: nil, usage: usage), "1 GiB")
        // Against a quota the rest of the bar is what is left; past it the parts still fill it exactly.
        let under = DriveUsage(totalBytes: 18 * gib, driveBytes: 12 * gib, trashBytes: gib, otherBytes: 6 * gib, quotaBytes: 50 * gib)
        XCTAssertEqual(DriveLogic.spaceBar(under).files, 0.22, accuracy: 0.0001)
        XCTAssertEqual(DriveLogic.spaceBar(under).trash, 0.02, accuracy: 0.0001)
        XCTAssertEqual(DriveLogic.capacity(under), "of 50 GiB")
        let past = DriveUsage(totalBytes: 18 * gib, driveBytes: 12 * gib, trashBytes: 3 * gib, otherBytes: 6 * gib, quotaBytes: 10 * gib)
        XCTAssertEqual(DriveLogic.spaceBar(past).files, 0.75, accuracy: 0.0001)
        XCTAssertEqual(DriveLogic.spaceBar(past).trash, 0.25, accuracy: 0.0001)
        XCTAssertNil(DriveLogic.storeWarning(usage))
        let near = DriveUsage(totalBytes: 1, driveBytes: 1, trashBytes: 0, otherBytes: 0, storeUsedBytes: 85,
                                  storeQuotaBytes: 100, nearQuota: true)
        XCTAssertEqual(DriveLogic.storeWarning(near),
                       "Drive storage is 85% full. Uploads stop at 100%. Ask the operator to raise the limit.")
        let full = DriveUsage(totalBytes: 1, driveBytes: 1, trashBytes: 0, otherBytes: 0, storeUsedBytes: 100,
                                  storeQuotaBytes: 100, nearQuota: true)
        XCTAssertEqual(DriveLogic.storeWarning(full), "The drive's storage is full. Ask the operator to raise the limit.")
    }

    /// docs/mocks/drive-usage-states: the same cases as the web's and Android's.
    func testStorageFreshnessSaysUpdatingAndAsOf() {
        func note(minutesOld: Double?, stale: Bool?, refreshFailed: Bool = false) -> String? {
            let usage = DriveUsage(totalBytes: 1, driveBytes: 1, trashBytes: 0, otherBytes: 0,
                                   asOf: minutesOld.map { now.addingTimeInterval(-$0 * 60) }, stale: stale)
            return DriveLogic.storageFreshness(usage, now: now, refreshFailed: refreshFailed, calendar: utc)
        }
        XCTAssertEqual(note(minutesOld: 1, stale: true), "Updating…")
        XCTAssertEqual(note(minutesOld: nil, stale: true), "Updating…")
        XCTAssertEqual(note(minutesOld: 11, stale: false), "as of 14:49")
        XCTAssertNil(note(minutesOld: 9, stale: false))
        XCTAssertNil(note(minutesOld: nil, stale: nil))
        XCTAssertNil(note(minutesOld: 10, stale: false))
        XCTAssertEqual(note(minutesOld: 11, stale: true), "as of 14:49 · Updating…")
        XCTAssertEqual(note(minutesOld: 24 * 60 + 58, stale: false), "as of Nov 23, 14:02")
        // A refresh that failed keeps the figure and says when it is from, however new it is.
        XCTAssertEqual(note(minutesOld: 1, stale: false, refreshFailed: true), "as of 14:59")
        XCTAssertNil(note(minutesOld: nil, stale: nil, refreshFailed: true))
    }

    func testDriveUsageReadsAsOfAndStaleAndDoesWithoutThem() throws {
        let figures = #""totalBytes":2,"driveBytes":1,"trashBytes":0,"otherBytes":1"#
        let stored = try decode(DriveUsage.self, #"{\#(figures),"asOf":"2026-11-24T14:02:00.000Z","stale":true}"#)
        XCTAssertEqual(stored.asOf, DriveLogic.date("2026-11-24T14:02:00Z"))
        XCTAssertEqual(stored.stale, true)
        let older = try decode(DriveUsage.self, "{\(figures)}")
        XCTAssertNil(older.asOf)
        XCTAssertNil(older.stale)
    }

    func testStorageSaysTheFailedReadInOneSentence() {
        XCTAssertEqual(DriveLogic.storageReadFailed, "Couldn't read storage")
        XCTAssertEqual(DriveLogic.retry, "Retry")
    }

    /// Sizes in binary units, as the web's Storage page writes them (docs/mocks/drive-account-quota/02-storage, D1 A).
    func testStorageSizesAreBinaryUnits() {
        let gib = 1024 * 1024 * 1024
        XCTAssertEqual(DriveLogic.storageSize(10), "10 B")
        XCTAssertEqual(DriveLogic.storageSize(300 * 1024 * 1024), "300 MiB")
        XCTAssertEqual(DriveLogic.storageSize(50 * gib), "50 GiB")
        XCTAssertEqual(DriveLogic.storageSize(Int(52.1 * Double(gib))), "52.1 GiB")
        XCTAssertEqual(DriveLogic.storageSize(Int(3.2 * Double(gib) * 1024)), "3.2 TiB")
        XCTAssertEqual(DriveLogic.storageSize(380 * gib), "380 GiB")
    }

    /// The Drive against its quota: none without one; blue below 90%, amber with the percent from 90%, red with Full at it.
    func testDriveQuotaStates() {
        let gib = 1024 * 1024 * 1024
        let none = DriveUsage(totalBytes: 20 * gib, driveBytes: 12 * gib, trashBytes: gib, otherBytes: 8 * gib)
        XCTAssertNil(DriveLogic.driveQuota(none))

        let under = DriveUsage(totalBytes: 20 * gib, driveBytes: 12 * gib, trashBytes: gib, otherBytes: 8 * gib, quotaBytes: 50 * gib)
        let u = DriveLogic.driveQuota(under)!
        XCTAssertEqual(u.level, .under)
        XCTAssertEqual(u.value, "12 GiB of 50 GiB")
        XCTAssertNil(u.tag)
        XCTAssertNil(u.note)
        XCTAssertEqual(u.fraction, 0.24, accuracy: 0.0001)

        let near = DriveUsage(totalBytes: 54 * gib, driveBytes: 46 * gib, trashBytes: 3 * gib, otherBytes: 8 * gib, quotaBytes: 50 * gib)
        let n = DriveLogic.driveQuota(near)!
        XCTAssertEqual(n.level, .near)
        XCTAssertEqual(n.tag, "92%")
        XCTAssertEqual(n.note, "Uploads stop at 50 GiB. Emptying Trash makes 3 GiB of room.")

        let full = DriveUsage(totalBytes: 60 * gib, driveBytes: Int(52.1 * Double(gib)), trashBytes: 4 * gib, otherBytes: 8 * gib,
                              quotaBytes: 50 * gib)
        let f = DriveLogic.driveQuota(full)!
        XCTAssertEqual(f.level, .full)
        XCTAssertEqual(f.fraction, 1)
        XCTAssertEqual(f.value, "52.1 GiB of 50 GiB")
        XCTAssertEqual(f.tag, "Full")
        XCTAssertEqual(f.note, "New uploads are refused until the Drive is under 50 GiB. Empty Trash or delete files to make room, or ask your administrator for a larger quota.")
    }

    // MARK: the uploads popover

    private func upload(_ state: DriveUploadState, size: Int, sent: Int, rate: Double? = nil,
                        error: String? = nil, relative: String? = nil) -> DriveUploadItem {
        DriveUploadItem(id: UUID().uuidString, name: "holiday.mov", size: size, modifiedAt: 0, filePath: "/tmp/x",
                            parentID: "v", parentName: "Videos", relativePath: relative, sentBytes: sent, state: state,
                            error: error, rate: rate)
    }

    func testThePopoverHeadingCountsUploadsAndSyncsTogether() {
        let going = upload(.uploading, size: 800_000_000, sent: 310_000_000)
        let done = upload(.done, size: 100_000_000, sent: 100_000_000)
        let sync = DriveSync(id: "s", status: "UPLOADING", sourceName: "out", destPath: "/Reports/out",
                                 bytesTotal: 800_000_000, bytesSent: 0)
        XCTAssertEqual(DriveLogic.trayTitle([done, going], [sync]), "Uploading 2 of 3 · 410 MB of 1.7 GB")
        XCTAssertEqual(DriveLogic.trayTotals([done, going], [sync]).fraction, 410.0 / 1700.0, accuracy: 0.0001)
        XCTAssertEqual(DriveLogic.trayTitle([done, done], []), "Uploaded 2 files")
        let synced = DriveSync(id: "s", status: "DONE", sourceName: "out", destPath: "/Reports/out")
        XCTAssertEqual(DriveLogic.trayTitle([], [synced]), "Synced 1 folder")
        XCTAssertEqual(DriveLogic.trayTitle([done], [synced]), "Finished 2 of 2")
    }

    func testAnUploadsLineSaysWhatItIsDoing() {
        XCTAssertEqual(DriveLogic.uploadStatus(upload(.uploading, size: 800_000_000, sent: 310_000_000, rate: 12_000_000)),
                       "310 MB of 800 MB · 12 MB/s · under a minute left")
        XCTAssertEqual(DriveLogic.uploadStatus(upload(.queued, size: 3_000, sent: 0)), "Waiting · 3 KB")
        XCTAssertEqual(DriveLogic.uploadStatus(upload(.paused, size: 1000, sent: 630)), "Paused · 63%")
        XCTAssertEqual(DriveLogic.uploadStatus(upload(.paused, size: 1000, sent: 630, error: "Connection lost.")),
                       "Connection lost. 630 B of 1 KB is kept; it goes on from there.")
        XCTAssertEqual(DriveLogic.uploadStatus(upload(.failed, size: 1, sent: 0, error: "Your storage is full.")),
                       "Your storage is full.")
        XCTAssertEqual(DriveLogic.uploadStatus(upload(.done, size: 3_000, sent: 3_000)), "Uploaded · 3 KB")
        XCTAssertEqual(DriveLogic.uploadDestination(upload(.queued, size: 1, sent: 0)), "Videos")
        XCTAssertEqual(DriveLogic.uploadDestination(upload(.queued, size: 1, sent: 0, relative: "Dir/sub/a.png")), "Dir/sub")
    }

    /// An agent's sync is one row with the web tray's words; Details lists what failed.
    func testASyncRowReadsLikeTheWebTray() {
        var sync = DriveSync(id: "s", status: "CHECKING", sourceName: "out", destPath: "/Reports/out", filesSeen: 1200)
        XCTAssertEqual(DriveLogic.syncStatus(sync), "Checking files… 1,200 so far")
        XCTAssertNil(DriveLogic.syncFraction(sync))
        XCTAssertEqual(DriveLogic.syncTitle(sync).source, "out/")
        XCTAssertEqual(DriveLogic.syncTitle(sync).destination, "Reports/out")
        sync = DriveSync(id: "s", status: "UPLOADING", sourceName: "out", destPath: "/Reports/out", filesTotal: 42,
                             filesDone: 12, bytesTotal: 900_000_000, bytesSent: 90_000_000)
        XCTAssertEqual(DriveLogic.syncStatus(sync, rate: 8_000_000),
                       "12 of 42 files · 90 MB of 900 MB · 8 MB/s · about 2 min left")
        XCTAssertEqual(DriveLogic.syncFraction(sync)!, 0.1, accuracy: 0.0001)
        let failed = DriveSync(id: "s", status: "DONE", sourceName: "data", destPath: "/Datasets", filesDone: 30,
                                   failed: [.init(path: "a.csv", error: "too large")], failedCount: 3,
                                   endedAt: "2026-11-24T14:05:00.000Z")
        XCTAssertEqual(DriveLogic.syncStatus(failed), "Synced 30 files · 3 failed")
        XCTAssertTrue(DriveLogic.syncHasFailures(failed))
        XCTAssertEqual(DriveLogic.syncMoreFailures(failed), "and 2 more")
        XCTAssertEqual(DriveLogic.openFolder(failed), "Open Datasets")
        XCTAssertEqual(DriveLogic.syncDetailsTitle(failed), "data/ → /Datasets")
        XCTAssertEqual(DriveLogic.syncDetailsSummary(failed, calendar: utc),
                       "Synced 30 files at 14:05. 3 files didn't upload. Ask the agent to run the sync again; it only sends what's still missing.")
        let same = DriveSync(id: "s", status: "DONE", sourceName: "out", destPath: "/o", filesSame: 4, filesDeleted: 1)
        XCTAssertEqual(DriveLogic.syncStatus(same), "Already up to date · 4 files · 1 moved to Trash")
        let stopped = DriveSync(id: "s", status: "STOPPED", sourceName: "out", destPath: "/o", filesDone: 3)
        XCTAssertEqual(DriveLogic.syncStatus(stopped), "Stopped · 3 of ? files synced")
        XCTAssertEqual(DriveLogic.syncStatus(DriveSync(id: "s", status: "FAILED", sourceName: "o", destPath: "/o",
                                                               error: "The runner went offline.")),
                       "The runner went offline.")
    }

    func testASyncsRateIsTheBytesBetweenTwoReads() {
        let a = DriveSync(id: "s", status: "UPLOADING", sourceName: "o", destPath: "/o", bytesSent: 0,
                              updatedAt: "2026-11-24T14:00:00.000Z")
        let b = DriveSync(id: "s", status: "UPLOADING", sourceName: "o", destPath: "/o", bytesSent: 10_000,
                              updatedAt: "2026-11-24T14:00:10.000Z")
        XCTAssertEqual(DriveLogic.syncRate(previous: a, previousRate: nil, now: b), 1000)
        XCTAssertEqual(DriveLogic.syncRate(previous: b, previousRate: 1000, now: b), 1000)
        XCTAssertNil(DriveLogic.syncRate(previous: nil, previousRate: nil, now: b))
    }

    // MARK: the Mac list follows the web (board drive-mac-web-list)

    func testTitleCrumbsFollowTheWeb() {
        typealias C = DriveLogic.TitleCrumb
        XCTAssertEqual(DriveLogic.titleCrumbs(nil), [C(text: "Drive", target: .none, current: true)])
        XCTAssertEqual(DriveLogic.titleCrumbs("/"), [C(text: "Drive", target: .none, current: true)])
        // Just under the root, the one up is "Drive" itself.
        XCTAssertEqual(DriveLogic.titleCrumbs("/Video"), [
            C(text: "Drive", target: .root, current: false),
            C(text: "Video", target: .none, current: true),
        ])
        // Deeper, only "Drive" and the folder one up open.
        XCTAssertEqual(DriveLogic.titleCrumbs("/Video/Show/MP4"), [
            C(text: "Drive", target: .root, current: false),
            C(text: "Video", target: .none, current: false),
            C(text: "Show", target: .parent, current: false),
            C(text: "MP4", target: .none, current: true),
        ])
    }

    func testShortTitleDropsTheFoldersBetween() {
        let four = DriveLogic.titleCrumbs("/Video/Show/MP4")
        XCTAssertEqual(DriveLogic.shortTitleCrumbs(four).map(\.text), ["Drive", "…", "Show", "MP4"])
        XCTAssertEqual(DriveLogic.shortTitleCrumbs(four)[2].target, .parent)
        let five = DriveLogic.titleCrumbs("/a/b/c/d")
        XCTAssertEqual(DriveLogic.shortTitleCrumbs(five).map(\.text), ["Drive", "…", "c", "d"])
        // Nothing to drop: the title stays whole.
        let three = DriveLogic.titleCrumbs("/Video/Show")
        XCTAssertEqual(DriveLogic.shortTitleCrumbs(three), three)
    }

    func testWriterCellFollowsTheWeb() {
        XCTAssertEqual(DriveLogic.writerCell(DriveWriter(kind: "OWNER")).text, "You")
        XCTAssertFalse(DriveLogic.writerCell(DriveWriter(kind: "OWNER")).agentGlyph)
        let agent = DriveWriter(kind: "AGENT", sessionId: "s1")
        XCTAssertTrue(DriveLogic.writerCell(agent).agentGlyph)
        XCTAssertEqual(DriveLogic.writerCell(agent).text, "a session")
        XCTAssertEqual(DriveLogic.writerCell(agent, sessionTitle: "Sort the videos\nmore").text, "Sort the videos")
        let cloud = DriveLogic.writerCell(DriveWriter(kind: "AGENT"))
        XCTAssertEqual(cloud.text, "An agent on Orbit Cloud")
        XCTAssertFalse(cloud.agentGlyph)
    }

    /// The counter counts every file of the folder, as the web's, with a preview or not.
    func testViewerStepsThroughTheFoldersFiles() {
        func entry(_ id: String, _ name: String, kind: String = "FILE", size: Int = 0) -> DriveEntry {
            DriveEntry(id: id, parentId: "r", kind: kind, name: name, sizeBytes: size, mtime: "2026-12-04T10:00:00.000Z")
        }
        let rows = [entry("f", "Extras", kind: "FOLDER"), entry("1", "a.mkv"), entry("2", "notes.txt"),
                    entry("3", "b.MP4"), entry("4", "c.png", size: 90 * 1024 * 1024), entry("5", "d.pdf"),
                    entry("6", "README.md"), entry("7", "e.zip"), entry("8", "f.mp3")]
        XCTAssertEqual(DriveLogic.viewerFiles(rows).map(\.id), ["1", "2", "3", "4", "5", "6", "7", "8"])
        XCTAssertEqual(rows.filter { $0.isFile && !DriveLogic.hasPreview($0.name) }.map(\.id), ["7", "8"],
                       "a picture too large to draw is still a picture")
        XCTAssertEqual(DriveLogic.noPreviewLine(entry("7", "e.zip", size: 240_000)), "240 KB · No preview for this kind of file")
        XCTAssertTrue(DriveLogic.isVideo("x.webm"))
        XCTAssertFalse(DriveLogic.isVideo("x.mp3"))
        XCTAssertEqual(DriveLogic.viewerCounter(index: 2, total: 6), "3 / 6")
    }

    func testTreeGivesWayInANarrowPane() {
        XCTAssertEqual(DriveLogic.treeWidth(paneWidth: 1200), 220)
        XCTAssertEqual(DriveLogic.treeWidth(paneWidth: 760), 220)
        XCTAssertEqual(DriveLogic.treeWidth(paneWidth: 700), 196)
        XCTAssertEqual(DriveLogic.treeWidth(paneWidth: 531), 0)
    }

    func testWriterColumnGivesWayAsOnTheWeb() {
        XCTAssertTrue(DriveLogic.showsWriterColumn(listWidth: 780, searching: false))
        XCTAssertFalse(DriveLogic.showsWriterColumn(listWidth: 779, searching: false))
        XCTAssertFalse(DriveLogic.showsWriterColumn(listWidth: 1200, searching: true))
    }

    func testModifiedReadsWhenItWasLastWritten() {
        let written = DriveEntry(id: "1", parentId: "r", kind: "FILE", name: "a", mtime: "2026-11-01T00:00:00.000Z",
                                 lastWriter: DriveWriter(kind: "OWNER", at: "2026-12-04T00:00:00.000Z"))
        XCTAssertEqual(DriveLogic.modifiedAt(written), "2026-12-04T00:00:00.000Z")
        let bare = DriveEntry(id: "2", parentId: "r", kind: "FILE", name: "b", mtime: "2026-11-01T00:00:00.000Z")
        XCTAssertEqual(DriveLogic.modifiedAt(bare), "2026-11-01T00:00:00.000Z")
    }

    func testDownloadTrayAndViewerButtonProgressCopy() {
        let active = DriveDownloadItem(
            id: "d1", entryID: "e1", name: "episode01.mkv", destination: "Downloads",
            totalBytes: 5_600_000_000, receivedBytes: 1_400_000_000, state: .downloading, rate: 20_000_000
        )
        XCTAssertEqual(DriveLogic.trayTotals([], [], [active]).fraction, 0.25, accuracy: 0.0001)
        XCTAssertEqual(DriveLogic.trayTitle([], [], [active]), "Downloading · 1.4 GB of 5.6 GB")
        XCTAssertEqual(DriveLogic.downloadStatus(active), "1.4 GB of 5.6 GB · 20 MB/s · about 4 min left")
        XCTAssertEqual(DriveLogic.downloadButtonLabel(active, sizeBytes: 5_600_000_000, sized: true),
                       "Downloading · 25%")
        XCTAssertEqual(DriveLogic.downloadButtonLabel(nil, sizeBytes: 5_600_000_000, sized: true),
                       "Download (5.6 GB)")

        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(DriveLogic.trayTitle([], [], [active], l10n: zh), "正在下载 · 1.4 GB / 5.6 GB")
        XCTAssertEqual(DriveLogic.downloadButtonLabel(active, sizeBytes: 5_600_000_000, sized: true, l10n: zh),
                       "正在下载 · 25%")

        var finished = active
        finished.receivedBytes = 5_600_000_000
        finished.state = .done
        XCTAssertEqual(DriveLogic.trayTitle([], [], [finished]), "Downloaded 1 file")
        XCTAssertEqual(DriveLogic.trayTitle([], [], [finished], l10n: zh), "已下载 1 个文件")
    }
}
