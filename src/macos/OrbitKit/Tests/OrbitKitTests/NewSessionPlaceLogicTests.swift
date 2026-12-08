import Foundation
import XCTest
@testable import OrbitKit

final class NewSessionPlaceLogicTests: XCTestCase {
    private func agent(id: String, name: String, runnerId: String? = nil) throws -> Agent {
        let runner = runnerId.map { #""runnerId":"\#($0)","# } ?? ""
        let json = """
        {"id":"\(id)","name":"\(name)",\(runner)"provider":"claude","enabled":true,"enableWorktree":false}
        """
        return try JSONDecoder().decode(Agent.self, from: Data(json.utf8))
    }

    func testOrdersCurrentWorkspaceFirstAndDeduplicates() throws {
        let a1 = try agent(id: "a1", name: "tea-cli @ US_TTP", runnerId: "r1")
        let a2 = try agent(id: "a2", name: "tea-cli @ SG", runnerId: "r2")
        let a3 = try agent(id: "a3", name: "orbit", runnerId: "r3")

        let result = NewSessionPlaceLogic.orderedWorkspaces(
            current: a2,
            all: [a1, a2, a3],
            folders: [
                SessionFolder(id: "f1", workspaceId: "a2", name: "jianghailong.rd"),
                SessionFolder(id: "f2", workspaceId: "a1", name: "octagon"),
            ],
            runnerNames: ["r1": "US Box", "r2": "SG Box", "r3": "HPC"]
        )

        XCTAssertEqual(result.map(\.id), ["a2", "a1", "a3"])
        XCTAssertEqual(result.map(\.isCurrent), [true, false, false])
        XCTAssertEqual(result[0].folders.map(\.name), ["jianghailong.rd"])
        XCTAssertEqual(result[1].folders.map(\.name), ["octagon"])
        XCTAssertTrue(result[2].folders.isEmpty)
        XCTAssertFalse(result[0].showMachineName, "unique names stay clean without machine subtitles")
    }

    func testDuplicateWorkspaceNamesShowMachineDisambiguatorWhenKnown() throws {
        let o1 = try agent(id: "a1", name: "orbit", runnerId: "r1")
        let o2 = try agent(id: "a2", name: "Orbit", runnerId: "r2")
        let o3 = try agent(id: "a3", name: "orbit", runnerId: "r3")
        let unique = try agent(id: "a4", name: "panda", runnerId: "r1")

        let result = NewSessionPlaceLogic.orderedWorkspaces(
            current: unique,
            all: [o1, o2, o3, unique],
            folders: [],
            runnerNames: ["r1": "HPC", "r2": "Mac mini"]
        )

        let byID = Dictionary(uniqueKeysWithValues: result.map { ($0.id, $0) })
        XCTAssertNil(byID["a4"]?.disambiguator)
        XCTAssertEqual(byID["a1"]?.disambiguator, "HPC")
        XCTAssertEqual(byID["a2"]?.disambiguator, "Mac mini")
        XCTAssertNil(byID["a3"]?.disambiguator, "unknown runner id never leaks as a subtitle")
    }

    func testSearchMatchesWorkspacesMachinesAndFolders() throws {
        let us = try agent(id: "a1", name: "tea-cli @ US_TTP", runnerId: "r1")
        let o1 = try agent(id: "a2", name: "orbit", runnerId: "r1")
        let o2 = try agent(id: "a3", name: "orbit", runnerId: "r2")
        let workspaces = NewSessionPlaceLogic.orderedWorkspaces(
            current: us,
            all: [us, o1, o2],
            folders: [
                SessionFolder(id: "f1", workspaceId: "a1", name: "jianghailong.rd"),
                SessionFolder(id: "f2", workspaceId: "a1", name: "octagon"),
                SessionFolder(id: "f3", workspaceId: "a2", name: "octo-notes"),
            ],
            runnerNames: ["r1": "HPC", "r2": "Mac mini"]
        )

        let folderQuery = NewSessionPlaceLogic.search(
            query: "oct",
            workspaces: workspaces,
            currentWorkspaceID: "a1",
            currentFolderID: "f2"
        )
        XCTAssertTrue(folderQuery.workspaces.isEmpty)
        XCTAssertEqual(folderQuery.folders.map(\.folder.name), ["octagon", "octo-notes"])
        XCTAssertEqual(folderQuery.folders.map(\.isCurrent), [true, false])
        XCTAssertEqual(folderQuery.folders[0].locationCaption, "in tea-cli @ US_TTP")
        XCTAssertEqual(folderQuery.folders[1].locationCaption, "in orbit · HPC")
        XCTAssertEqual(folderQuery.firstPick, NewSessionPlacePick(workspaceID: "a1", folderID: "f2"))

        let machineQuery = NewSessionPlaceLogic.search(
            query: "mac mini",
            workspaces: workspaces,
            currentWorkspaceID: "a1",
            currentFolderID: nil
        )
        XCTAssertEqual(machineQuery.workspaces.map(\.id), ["a3"])
        XCTAssertEqual(machineQuery.firstPick, NewSessionPlacePick(workspaceID: "a3", folderID: nil))

        let noMatch = NewSessionPlaceLogic.search(
            query: "nonexistent",
            workspaces: workspaces,
            currentWorkspaceID: "a1",
            currentFolderID: nil
        )
        XCTAssertTrue(noMatch.isEmpty)
        XCTAssertNil(noMatch.firstPick)
    }

    func testHoverKeepsFolderColumnStableAcrossFolderlessRows() {
        let withFolders = NewSessionPlaceWorkspace(
            id: "a1",
            name: "tea-cli @ US_TTP",
            folders: [SessionFolder(id: "f1", workspaceId: "a1", name: "octagon")],
            isCurrent: true
        )
        let otherWithFolders = NewSessionPlaceWorkspace(
            id: "a2",
            name: "tea-cli @ SG",
            folders: [SessionFolder(id: "f2", workspaceId: "a2", name: "alpha")]
        )
        let withoutFolders = NewSessionPlaceWorkspace(id: "a3", name: "devbox")

        XCTAssertEqual(
            NewSessionPlaceLogic.hoveredInspectedWorkspaceID(current: "a1", hovering: withoutFolders),
            "a1",
            "passing over a folderless row leaves the active folder pane intact"
        )
        XCTAssertEqual(
            NewSessionPlaceLogic.hoveredInspectedWorkspaceID(current: "a1", hovering: otherWithFolders),
            "a2",
            "hovering another folder-bearing workspace previews its folders"
        )
        XCTAssertTrue(NewSessionPlaceLogic.hasAnyFolders([withFolders, withoutFolders]))
        XCTAssertFalse(NewSessionPlaceLogic.hasAnyFolders([withoutFolders]))
    }
}
