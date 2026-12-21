import Foundation
import XCTest
@testable import OrbitKit

final class ComposerReferencesTests: XCTestCase {
    private func decodeJSON<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    func testReferenceTokenExtractionAndReopenGuard() {
        XCTAssertEqual(ComposerReferences.referenceToken(in: "@"), "")
        XCTAssertEqual(ComposerReferences.referenceToken(in: "@orb"), "orb")
        XCTAssertEqual(ComposerReferences.referenceToken(in: "Check @fix ios"), "fix ios")
        XCTAssertNil(ComposerReferences.referenceToken(in: "user@example.com"))
        XCTAssertNil(ComposerReferences.referenceToken(in: "@orb\nnext line"))
        XCTAssertEqual(ComposerReferences.referenceToken(in: "#Project link with @depl"), "depl")
        XCTAssertNil(ComposerReferences.referenceToken(in: "@session with #proj", sigil: "@"))
        XCTAssertEqual(ComposerReferences.referenceToken(in: "@session with #proj", sigil: "#"), "proj")

        // Caret mid-message extracts query before caret only.
        let mid = "Compare @orb with prod"
        let caret = ("Compare @orb" as NSString).length
        XCTAssertEqual(ComposerReferences.referenceToken(in: mid, caretUTF16: caret), "orb")

        // Reopen-loop guard: already-picked chip text after `@` is not treated as a new query.
        let picked: [String: ComposerPickedReference] = [
            "Fix iOS composer": ComposerPickedReference(kind: .session, id: "s1"),
        ]
        XCTAssertNil(ComposerReferences.referenceToken(in: "@Fix iOS composer ", refs: picked))
        XCTAssertNil(ComposerReferences.referenceToken(in: "@Fix iOS composer please check", refs: picked))
        // Picking a second `@` after a chip opens cleanly.
        XCTAssertEqual(
            ComposerReferences.referenceToken(in: "@Fix iOS composer and @ws", refs: picked),
            "ws"
        )
    }

    func testApplyPickReplacesActiveTokenAndPreservesSuffix() {
        let sessionRef = ComposerPickedReference(kind: .session, id: "0195a3c0-1234-7000-8000-000000000001")
        let initial = "Compare @fix and check"
        let caret = ("Compare @fix" as NSString).length

        let result = ComposerReferences.applyPick(
            text: initial,
            caretUTF16: caret,
            title: "Fix $100 [iOS] height",
            ref: sessionRef,
            refs: [:]
        )

        XCTAssertEqual(result.text, "Compare @Fix $100 [iOS] height  and check")
        XCTAssertEqual(result.refs["Fix $100 [iOS] height"], sessionRef)
        XCTAssertEqual(result.caretUTF16, ("Compare @Fix $100 [iOS] height " as NSString).length)
    }

    func testSegmentsLongestFirstAndUTF16Invariant() {
        let refs: [String: ComposerPickedReference] = [
            "orbit": ComposerPickedReference(kind: .workspace, id: "w1"),
            "orbit-ws01": ComposerPickedReference(kind: .workspace, id: "w2"),
        ]
        let text = "🚀 Check @orbit-ws01 vs @orbit now"
        let segs = ComposerReferences.segments(in: text, refs: refs)

        // Concatenation identity.
        XCTAssertEqual(segs.map(\.text).joined(), text)

        // Longest title wins for `@orbit-ws01`.
        let refTexts = segs.compactMap { seg -> String? in
            if case .ref(let t, _, _) = seg { return t }
            return nil
        }
        XCTAssertEqual(refTexts, ["@orbit-ws01", "@orbit"])

        // UTF-16 ranges match NSString substrings verbatim (including leading 2-unit emoji).
        let nsText = text as NSString
        for seg in segs {
            XCTAssertEqual(nsText.substring(with: seg.range), seg.text)
        }
    }

    func testMaterializeEscapesBracketsAndLeavesEditedTokensPlain() {
        let uuid = "0195a3c0-1234-7000-8000-000000000001"
        let pub = PublicID.toPublic(uuid)
        let refs: [String: ComposerPickedReference] = [
            "[W 01] Fix composer": ComposerPickedReference(kind: .session, id: uuid),
            "orbit-ws01": ComposerPickedReference(kind: .workspace, id: "ws1"),
            "mac-mini": ComposerPickedReference(kind: .machine, id: "m1"),
            "notes.md": ComposerPickedReference(kind: .drive, id: "d1", path: "/home/orbit/Drive/notes.md"),
        ]

        let input = "Look at @[W 01] Fix composer on @orbit-ws01 (@mac-mini) and #notes.md plus @edited"
        let out = ComposerReferences.materialize(text: input, refs: refs)

        XCTAssertEqual(
            out,
            "Look at [\\[W 01\\] Fix composer](orbit-session:\(pub)) on [orbit-ws01](orbit-workspace:ws1) ([mac-mini](orbit-machine:m1)) and /home/orbit/Drive/notes.md plus @edited"
        )
    }

    func testChipDeletionRangeDeletesWholeChipAndTrailingSpace() {
        let refs: [String: ComposerPickedReference] = [
            "orbit-ws01": ComposerPickedReference(kind: .workspace, id: "w1"),
        ]
        let text = "Check @orbit-ws01 now"
        let nsText = text as NSString
        let chipEnd = ("Check @orbit-ws01" as NSString).length
        let afterSpace = ("Check @orbit-ws01 " as NSString).length

        let r1 = ComposerReferences.chipDeletionRange(in: text, refs: refs, caretUTF16: chipEnd)
        XCTAssertEqual(r1.map { nsText.substring(with: $0) }, "@orbit-ws01 ")

        let r2 = ComposerReferences.chipDeletionRange(in: text, refs: refs, caretUTF16: afterSpace)
        XCTAssertEqual(r2.map { nsText.substring(with: $0) }, "@orbit-ws01 ")

        // Mid-chip or after extra text does not trigger atomic deletion.
        XCTAssertNil(ComposerReferences.chipDeletionRange(in: text, refs: refs, caretUTF16: chipEnd - 2))
        XCTAssertNil(ComposerReferences.chipDeletionRange(in: text, refs: refs, caretUTF16: nsText.length))
    }

    func testShowsEmptyAndRowTime() {
        XCTAssertTrue(ComposerReferences.showsEmpty(query: ""))
        XCTAssertTrue(ComposerReferences.showsEmpty(query: "one"))
        XCTAssertTrue(ComposerReferences.showsEmpty(query: "one two"))
        XCTAssertFalse(ComposerReferences.showsEmpty(query: "one two three"))

        let now = Date(timeIntervalSince1970: 1_750_000_000)
        let iso = ISO8601DateFormatter()
        XCTAssertEqual(ComposerReferences.rowTime(iso.string(from: now.addingTimeInterval(-20)), now: now), "now")
        XCTAssertEqual(ComposerReferences.rowTime(iso.string(from: now.addingTimeInterval(-12 * 60)), now: now), "12m")
        XCTAssertEqual(ComposerReferences.rowTime(iso.string(from: now.addingTimeInterval(-3 * 3600)), now: now), "3h")
        XCTAssertEqual(ComposerReferences.rowTime(iso.string(from: now.addingTimeInterval(-26 * 3600)), now: now), "Yesterday")
        XCTAssertEqual(ComposerReferences.rowTime(iso.string(from: now.addingTimeInterval(-4 * 86_400)), now: now), "4d")
    }

    func testMentionRowsOrderGroupsCapsAndExclusions() throws {
        let now = Date(timeIntervalSince1970: 1_750_000_000)
        let freshISO = ISO8601DateFormatter().string(from: now.addingTimeInterval(-10))
        let recentISO = ISO8601DateFormatter().string(from: now.addingTimeInterval(-120))

        let workspaces: [Agent] = try [
            decodeJSON(Agent.self, #"{"id":"w1","name":"orbit-ws01","runnerId":"r1","workDir":"/srv/orbit"}"#),
            decodeJSON(Agent.self, #"{"id":"w2","name":"orbit-ws02","runnerId":"r1"}"#),
            decodeJSON(Agent.self, #"{"id":"w3","name":"orbit-ws03","runnerId":"r2"}"#),
            decodeJSON(Agent.self, #"{"id":"w4","name":"orbit-ws04","runnerId":"r2"}"#),
        ]
        let runners: [Runner] = try [
            decodeJSON(Runner.self, """
            {"id":"r1","name":"orb-mac-mini","online":true,"maxConcurrent":4,"activeSessions":2,"capabilities":["os:darwin"],"lastHeartbeatAt":"\(freshISO)"}
            """),
            decodeJSON(Runner.self, """
            {"id":"r2","name":"orb-hpc","online":false,"lastHeartbeatAt":"\(recentISO)"}
            """),
        ]
        let counts: [WorkspaceSessionCounts] = try [
            decodeJSON(WorkspaceSessionCounts.self, #"{"workspaceId":"w1","active":5,"running":4}"#),
        ]
        let currentUUID = "0195a3c0-1234-7000-8000-000000000001"
        let sessions: [SessionSearchHit] = try [
            // Excluded: current session (UUID vs public ID equivalence).
            decodeJSON(SessionSearchHit.self, """
            {"id":"\(currentUUID)","title":"Current session","status":"RUNNING","matchField":"title"}
            """),
            // Excluded: agent task run.
            decodeJSON(SessionSearchHit.self, """
            {"id":"s-task","title":"Task run","status":"RUNNING","taskId":"t1","matchField":"title"}
            """),
            decodeJSON(SessionSearchHit.self, """
            {"id":"s1","title":"Fix orbit deploy","status":"RUNNING","phase":"RUNNING","agent":{"id":"w1","name":"orbit-ws01"},"lastTurnAt":"\(recentISO)","matchField":"title"}
            """),
            decodeJSON(SessionSearchHit.self, """
            {"id":"s2","title":"Check orbit branch","status":"AWAITING_INPUT","waitingOn":"PERSON","snippet":"orbit/ios","matchField":"branch","lastTurnAt":"\(recentISO)"}
            """),
        ]

        // Blank `@`: recents only (no workspaces/machines, no group header, excludes current & task runs).
        let blankRows = ComposerReferences.mentionRows(
            query: "",
            workspaces: workspaces,
            runners: runners,
            sessionCounts: counts,
            sessions: sessions,
            currentSessionID: PublicID.toPublic(currentUUID),
            managedRunnerID: nil,
            now: now
        )
        XCTAssertEqual(blankRows.map(\.kind), [.session, .session])
        XCTAssertNil(blankRows[0].group)
        XCTAssertEqual(blankRows[0].state, "Running")
        XCTAssertEqual(blankRows[1].state, "Waiting on you")
        XCTAssertEqual(blankRows[1].subtitle, "branch orbit/ios")
        XCTAssertEqual(ComposerReferences.mentionHeading(query: "", rows: blankRows), "Recent sessions")

        // Typed `@orb`: Workspaces (capped at 3) -> Machines (2) -> Sessions (2) = 7 rows.
        let typedRows = ComposerReferences.mentionRows(
            query: "orb",
            workspaces: workspaces,
            runners: runners,
            sessionCounts: counts,
            sessions: sessions,
            currentSessionID: PublicID.toPublic(currentUUID),
            managedRunnerID: nil,
            now: now
        )
        XCTAssertEqual(typedRows.map(\.group), [
            "Workspaces", "Workspaces", "Workspaces",
            "Machines", "Machines",
            "Sessions", "Sessions",
        ])
        XCTAssertEqual(typedRows[0].title, "orbit-ws01")
        XCTAssertEqual(typedRows[0].state, "4 running")
        XCTAssertEqual(typedRows[0].stateTone, .run)
        XCTAssertEqual(typedRows[3].title, "orb-hpc")
        XCTAssertEqual(typedRows[3].state, "Offline")
        XCTAssertEqual(typedRows[3].time, "2m")
        XCTAssertEqual(typedRows[3].subtitle, "Runs orbit-ws03 and 1 more")
        XCTAssertEqual(typedRows[4].title, "orb-mac-mini")
        XCTAssertEqual(typedRows[4].state, "Online")
        XCTAssertEqual(typedRows[4].time, "2 of 4 slots")
        XCTAssertEqual(typedRows[4].subtitle, "Runs orbit-ws01 and 1 more · macOS")
        XCTAssertEqual(ComposerReferences.mentionHeading(query: "orb", rows: typedRows), "Matching \u{201C}orb\u{201D}")
    }

    func testPastedURLTargetAndReplacement() {
        let uuid = "0195a3c0-1234-7000-8000-000000000001"
        let pub = PublicID.toPublic(uuid)
        let url = "https://orbit.example.com/sessions/\(uuid)?at=turn1"

        let target = ComposerReferences.pastedURLTarget(in: url, host: "https://orbit.example.com")
        XCTAssertEqual(target?.kind, .session)
        XCTAssertEqual(target?.id, pub)

        // Foreign host ignored.
        XCTAssertNil(ComposerReferences.pastedURLTarget(in: url, host: "https://other.example.com"))

        let replaced = ComposerReferences.replacingPastedURL(
            in: "Please check \(url) today",
            url: url,
            title: "Fix iOS composer",
            kind: .session,
            id: pub,
            refs: [:]
        )
        XCTAssertEqual(replaced?.text, "Please check @Fix iOS composer today")
        XCTAssertEqual(replaced?.refs["Fix iOS composer"], ComposerPickedReference(kind: .session, id: pub))
    }

    func testKindSymbolNamesAndURLSchemeParsing() {
        XCTAssertEqual(ComposerReferenceKind.session.symbolName, "bubble.left")
        XCTAssertEqual(ComposerReferenceKind.task.symbolName, "checkmark.square")
        XCTAssertEqual(ComposerReferenceKind.project.symbolName, "square.stack.3d.up")
        XCTAssertEqual(ComposerReferenceKind.list.symbolName, "list.bullet")
        XCTAssertEqual(ComposerReferenceKind.drive.symbolName, "doc")
        XCTAssertEqual(ComposerReferenceKind.workspace.symbolName, "folder")
        XCTAssertEqual(ComposerReferenceKind.machine.symbolName, "display")

        XCTAssertEqual(ComposerReferenceKind.from(url: URL(string: "orbit-session:abc")!), .session)
        XCTAssertEqual(ComposerReferenceKind.from(url: URL(string: "orbit-task:abc")!), .task)
        XCTAssertEqual(ComposerReferenceKind.from(url: URL(string: "orbit-project:abc")!), .project)
        XCTAssertEqual(ComposerReferenceKind.from(url: URL(string: "orbit-list:abc")!), .list)
        XCTAssertEqual(ComposerReferenceKind.from(url: URL(string: "orbit-workspace:abc")!), .workspace)
        XCTAssertEqual(ComposerReferenceKind.from(url: URL(string: "orbit-machine:abc")!), .machine)
        XCTAssertNil(ComposerReferenceKind.from(url: URL(string: "orbit-drive:abc")!))
        XCTAssertNil(ComposerReferenceKind.from(url: URL(string: "orbit-settings:translation")!))
        XCTAssertNil(ComposerReferenceKind.from(url: URL(string: "https://orbit.example.com/sessions/abc")!))
    }
}
