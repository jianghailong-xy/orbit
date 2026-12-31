import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrbitKit

/// Main checkout Git on macOS and iOS (docs/main-checkout-git-contract.md): the result lines against the
/// shared fixture's exact sentences, the transcript reducer's reading of the two new noticeKinds, the
/// Main checkout bar's rules, the review sheet's selection, the worktree isolation dialogs and the
/// three endpoints' requests.
final class MainCheckoutTests: XCTestCase {

    // MARK: fixture

    private static func repoFile(_ relative: String) throws -> URL {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = directory.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
            directory.deleteLastPathComponent()
        }
        throw NSError(domain: "MainCheckoutTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "\(relative) was not found above \(#filePath)"])
    }

    private static func fixture() throws -> [String: Any] {
        let data = try Data(contentsOf: repoFile("src/shared/src/main-checkout-git.fixture.json"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private static func decode<T: Decodable>(_ type: T.Type, _ object: Any) throws -> T {
        try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: object))
    }

    // MARK: result lines (board 03)

    /// Every result the fixture holds reads, word for word, as the shared builder writes it.
    func testEveryFixtureResultReadsAsTheSharedLine() throws {
        let results = try XCTUnwrap(Self.fixture()["results"] as? [[String: Any]])
        XCTAssertEqual(results.count, 35)
        for sample in results {
            let name = sample["name"] as? String ?? "?"
            let result = try Self.decode(MainCheckoutActionResult.self, try XCTUnwrap(sample["result"]))
            let v = sample["view"] as? [String: Any] ?? [:]
            let view = MainCheckoutCopy.LineView(sessionId: v["sessionId"] as? String,
                                                 targetTitle: v["targetTitle"] as? String,
                                                 isolated: v["isolated"] as? Bool ?? true)
            let line = MainCheckoutCopy.resultLine(result, view: view)
            XCTAssertEqual(line.lead, sample["lead"] as? String, name)
            XCTAssertEqual(line.text, sample["text"] as? String, name)
            XCTAssertTrue(line.text.hasPrefix(line.lead), name)
            let link = sample["link"] as? [String: Any]
            XCTAssertEqual(line.link?.action.rawValue, link?["action"] as? String, name)
            XCTAssertEqual(line.link?.label, link?["label"] as? String, name)
            if result.status == "waiting" { XCTAssertEqual(line.tone, .waiting, name) }
            else if result.status == "done" { XCTAssertEqual(line.tone, .ok, name) }
            else { XCTAssertEqual(line.tone, .refused, name) }
        }
    }

    func testAskBannersNameWhatTheSendIsAbout() {
        XCTAssertEqual(MainCheckoutCopy.askAboutChangesBanner(root: "/home/orbit/orbit", fileCount: 200, truncated: true),
                       "About: at least 200 files changed in the main checkout /home/orbit/orbit")
        XCTAssertEqual(MainCheckoutCopy.askAboutChangesBanner(root: "/root/orbit", fileCount: 1),
                       "About: 1 file changed in the main checkout /root/orbit")
        XCTAssertEqual(MainCheckoutCopy.combineBanner(paths: ["src/api/client.ts"]),
                       "About: the refused move of src/api/client.ts from the main checkout")
        XCTAssertEqual(MainCheckoutCopy.rebasePushBanner(branch: "main", upstream: "origin/main"),
                       "About: the rejected push of main to origin/main")
        XCTAssertEqual(MainCheckoutCopy.askPlaceholder, "Add anything, or send to ask as it is…")
    }

    /// The variants the contract names but the fixture leaves out.
    func testLineVariants() {
        var move = MainCheckoutActionResult(requestId: "r", kind: .move, root: "/root/orbit", status: "done",
                                            finishedAt: "2026-11-12T08:00:00Z")
        move.fileCount = 2
        move.remaining = 1
        move.rescueBranch = "orbit/rescue-5f2c1a9"
        move.targetSessionId = "sess-2"
        XCTAssertEqual(MainCheckoutCopy.resultLine(move, view: .init(sessionId: "sess-1", targetTitle: "Bump eslint to 9")).text,
                       "Moved 2 files into the worktree of “Bump eslint to 9”. The main checkout still has 1 other uncommitted file. A copy of what it held is on orbit/rescue-5f2c1a9.")

        var commit = MainCheckoutActionResult(requestId: "r", kind: .commit, root: "/root/orbit", status: "done",
                                              finishedAt: "2026-11-12T08:00:00Z")
        commit.fileCount = 1
        commit.branch = "main"
        commit.head = "8d41e0c55"
        commit.subject = "Add retry backoff"
        commit.upstream = "origin/main"
        XCTAssertEqual(MainCheckoutCopy.resultLine(commit, view: .init(isolated: false)).text,
                       "Committed 1 file to main in the main checkout as 8d41e0c “Add retry backoff”. Not pushed yet.")

        var push = MainCheckoutActionResult(requestId: "r", kind: .push, root: "/root/orbit", status: "done",
                                            finishedAt: "2026-11-12T08:00:00Z")
        push.branch = "b"
        push.upstream = "origin/b"
        push.remoteAfter = "8d41e0c55"
        XCTAssertEqual(MainCheckoutCopy.resultLine(push).text, "Pushed b to origin as a new branch (8d41e0c).")
    }

    /// The Swift copy is the shared module's: both draw each fixed sentence from the same catalog key.
    func testFixedCopyIsTheSharedModulesKeys() throws {
        let ts = try String(contentsOf: Self.repoFile("src/shared/src/mainCheckoutGit.ts"), encoding: .utf8)
        let swift = try String(contentsOf: Self.repoFile("src/macos/OrbitKit/Sources/OrbitKit/App/MainCheckoutCopy.swift"),
                               encoding: .utf8)
        let keys = [
            "checkoutLabel", "checkoutMoveToThisWorktree", "checkoutMoveToAWorktree", "checkoutSaveAndClean",
            "checkoutSaveAndCleanHint", "checkoutAskAgent", "checkoutAskAgentHint", "checkoutLeaveAsIs", "checkoutReview",
            "checkoutReviewAndCommitShort", "checkoutReviewMainCheckout", "checkoutNotShown", "checkoutTargetOpenedFrom",
            "checkoutTargetBusy", "checkoutCleanUp", "checkoutDiscard", "checkoutChooseFilesFirst", "checkoutMoreActions",
            "checkoutFiles", "checkoutUncommittedFiles", "checkoutPathsSeparator", "checkoutPathsAnd", "checkoutPathsMore",
            "checkoutCardTitle", "checkoutCardTitleAtLeast", "checkoutCardWhere", "checkoutCardWhereNoBranch",
            "checkoutMoreFiles", "checkoutTruncated", "checkoutReviewAndCommit", "checkoutMoveHint", "checkoutChooseFiles",
            "checkoutCommitFiles", "checkoutDiscardFiles", "checkoutMoveFiles", "checkoutSaveAllAndClean",
            "checkoutDiscardTitle", "checkoutDiscardBody", "checkoutUncommitted", "checkoutClean", "checkoutNotPushed",
            "checkoutPushTo", "checkoutManagedBranchWarning",
            "checkoutNothingMoved", "checkoutNothingCommitted", "checkoutNothingPushed", "checkoutNothingSaved",
            "checkoutNothingDiscarded", "checkoutNothingSet", "checkoutCantMove", "checkoutCantCommit", "checkoutCantPush",
            "checkoutCantSave", "checkoutCantDiscard", "checkoutCantSet", "checkoutGitMove", "checkoutGitCommit",
            "checkoutGitPush", "checkoutGitSave", "checkoutGitDiscard", "checkoutGitSet", "checkoutGitSaveRescue",
            "checkoutLead", "checkoutLeadAlone", "checkoutMovedHere", "checkoutMovedInto", "checkoutAfterClean",
            "checkoutAfterRemaining", "checkoutViewChanges", "checkoutCommitted", "checkoutCommittedRest",
            "checkoutCommittedRestShared", "checkoutPushed", "checkoutPushedRange", "checkoutPushedNewBranch",
            "checkoutSaved", "checkoutSavedRest", "checkoutOpenInNewSession", "checkoutDiscarded", "checkoutIdentitySaved",
            "checkoutIdentitySavedRest", "checkoutTheRunner", "checkoutReviewAgain", "checkoutStale", "checkoutStalePaths",
            "checkoutHeadMoved", "checkoutMoveConflict", "checkoutAskCombine", "checkoutCopiedNotCleared",
            "checkoutChangedWhileMoving", "checkoutTargetWorking", "checkoutBlockedUnmerged", "checkoutBlockedMerge",
            "checkoutBlockedRebase", "checkoutBlockedRevert", "checkoutBlockedCherryPick", "checkoutBlockedUnfinished",
            "checkoutDetached", "checkoutNoHead", "checkoutNothingToPush", "checkoutAlreadyOn", "checkoutNoRemote",
            "checkoutPushRejected", "checkoutPushRejectedBehind", "checkoutPushRejectedCommits", "checkoutAskRebasePush",
            "checkoutPushFailed", "checkoutPushAuthFailed", "checkoutPushCouldnt", "checkoutGitReason",
            "checkoutBranchHeld", "checkoutBranchHeldUntil", "checkoutHeldWork", "checkoutHeldPrivate", "checkoutHeldAnother",
            "checkoutRescueFailed", "checkoutGitCouldntCopy", "checkoutGitCouldnt", "checkoutIdentityMissing",
            "checkoutInFlight", "checkoutNotReported", "checkoutWaitingRunner", "checkoutWaitingRunnerRest",
            "checkoutTimedOut", "checkoutTimedOutRest", "checkoutCancelled", "checkoutCancelledRest",
            "checkoutIdentityName", "checkoutIdentityEmail", "checkoutIdentitySubmit", "checkoutIdentitySaving",
            "checkoutIdentityNote", "checkoutIdentityEnterName", "checkoutIdentityEnterEmail",
            "checkoutIdentityNameOneLine", "checkoutIdentityEmailOneLine", "checkoutHandledResult", "checkoutHandledGone",
            "worktreeIsolationOnTitle", "worktreeIsolationOffTitle", "worktreeIsolationUnchanged",
            "worktreeIsolationUnseen", "worktreeIsolationReviewFiles", "worktreeIsolationTurnOn",
            "worktreeIsolationTurnOff", "worktreeIsolationDirty", "worktreeIsolationConflicts", "worktreeIsolationStuck",
            "worktreeIsolationOffBody",
        ]
        for key in keys {
            XCTAssertTrue(ts.contains("'projects.\(key)'"), "mainCheckoutGit.ts no longer uses projects.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)") || swift.contains("P.\(key)"),
                          "MainCheckoutCopy.swift no longer uses projects.\(key)")
        }
        // The English the statics keep is still the shared module's English.
        XCTAssertEqual([MainCheckoutCopy.moveToThisWorktree, MainCheckoutCopy.targetBusy, WorktreeIsolationDialog.turnOnTitle,
                        WorktreeIsolationDialog.unseenBody, WorktreeIsolationDialog.cancel],
                       ["Move to this worktree", "Working now — available when this turn ends", "Turn on worktree isolation?",
                        "Orbit can't see this checkout right now.", "Cancel"])
    }

    /// The same words in Simplified Chinese, from the same keys: the card, a result line, the bar, the
    /// sheet, the identity form and the isolation dialog.
    func testTheCopyRendersInSimplifiedChinese() throws {
        let l10n = OrbitL10n(.zhHans)
        let words = MainCheckoutCopy.Words(l10n)
        XCTAssertEqual(words.moveToThisWorktree, l10n.t(OrbitL10n.Projects.checkoutMoveToThisWorktree))
        for (chinese, english) in [(words.label, MainCheckoutCopy.label), (words.saveAndClean, MainCheckoutCopy.saveAndClean),
                                   (words.askAgent, MainCheckoutCopy.askAgent), (words.notShown, MainCheckoutCopy.notShown),
                                   (words.loading, MainCheckoutCopy.loading), (words.binaryFile, MainCheckoutCopy.binaryFile),
                                   (words.notPushed, MainCheckoutCopy.notPushed),
                                   (words.identitySubmit, MainCheckoutCopy.identitySubmit),
                                   (WorktreeIsolationDialog.Words(l10n).turnOnTitle, WorktreeIsolationDialog.turnOnTitle),
                                   (WorktreeIsolationDialog.Words(l10n).switchLabel, WorktreeIsolationDialog.switchLabel)] {
            XCTAssertNotEqual(chinese, english)
        }
        XCTAssertEqual(MainCheckoutCopy.cardTitle(fileCount: 3, truncated: false, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.checkoutCardTitle, ["count": .number(3)]))
        XCTAssertNotEqual(MainCheckoutCopy.cardTitle(fileCount: 3, truncated: false, l10n: l10n),
                          MainCheckoutCopy.cardTitle(fileCount: 3, truncated: false))
        XCTAssertEqual(MainCheckoutCopy.cardSubtitleSegments(root: "/root/orbit", branch: "main", l10n: l10n)
                        .filter { if case .tag = $0 { return true } else { return false } }.count, 2)

        var refused = MainCheckoutActionResult(requestId: "r", kind: .commit, root: "/root/orbit", status: "refused",
                                               finishedAt: "2026-11-12T08:00:00Z")
        refused.code = "NO_HEAD"
        let line = MainCheckoutCopy.resultLine(refused, l10n: l10n)
        XCTAssertEqual(line.lead, l10n.t(OrbitL10n.Projects.checkoutLead,
                                         ["outcome": .text(l10n.t(OrbitL10n.Projects.checkoutCantCommit))]))
        XCTAssertEqual(line.rest, l10n.t(OrbitL10n.Projects.checkoutNoHead))
        XCTAssertNotEqual(line.text, MainCheckoutCopy.resultLine(refused).text)

        let bar = try XCTUnwrap(MainCheckoutBar.make(health: health(files: 3, ahead: 1), isolationStatus: "worktree",
                                                     isolated: true, actionsSupported: true, l10n: l10n))
        XCTAssertEqual(bar.status, MainCheckoutCopy.barStatus(fileCount: 3, ahead: 1, l10n: l10n))
        XCTAssertNotEqual(bar.status, "3 uncommitted files · 1 commit not pushed")
        XCTAssertEqual(bar.reviewLabel, words.review)

        XCTAssertEqual(MainCheckoutCopy.identityFieldError(.name, "", l10n: l10n),
                       l10n.t(OrbitL10n.Projects.checkoutIdentityEnterName))
        XCTAssertEqual(MainCheckoutCopy.askAboutChangesBanner(root: "/root/orbit", fileCount: 1, l10n: l10n),
                       words.askPrefix + l10n.t(OrbitL10n.Projects.checkoutAskChanged,
                                                ["count": .number(1), "where": .text("/root/orbit")]))

        let off = try XCTUnwrap(WorktreeIsolationDialog.make(turningOn: false, health: health(files: 3, ahead: 0),
                                                             workDir: nil, unmergedSessions: 2, l10n: l10n))
        XCTAssertEqual(off.title(l10n), l10n.t(OrbitL10n.Projects.worktreeIsolationOffTitle))
        XCTAssertEqual(off.message(l10n), l10n.t(OrbitL10n.Projects.worktreeIsolationOffBody,
                                                 ["root": .text("/root/orbit"), "count": .number(2)]))
        let offEnglish = WorktreeIsolationDialog.make(turningOn: false, health: health(files: 3, ahead: 0), workDir: nil,
                                                      unmergedSessions: 2)
        XCTAssertNotEqual(off.message(l10n), offEnglish?.message)
        XCTAssertEqual(MainCheckoutCardHandled.gone.line(l10n), l10n.t(OrbitL10n.Projects.checkoutHandledGone))
    }

    /// Board main-checkout-more-menu: the review sheet's ⋯ menu, word for word as mainCheckoutGit.spec.ts asserts.
    func testMoreMenuCountsMoveByChosenAndSaveByEveryFile() {
        XCTAssertEqual(MainCheckoutCopy.moveFiles(chosen: 2), "Move 2 files to a worktree")
        XCTAssertEqual(MainCheckoutCopy.moveFiles(chosen: 1), "Move 1 file to a worktree")
        XCTAssertEqual(MainCheckoutCopy.moveFiles(chosen: 0), "Move to a worktree")
        XCTAssertEqual(MainCheckoutCopy.saveAllAndClean(total: 3, truncated: false), "Save all 3 files to a rescue branch and clean")
        XCTAssertEqual(MainCheckoutCopy.saveAllAndClean(total: 1, truncated: false), "Save 1 file to a rescue branch and clean")
        XCTAssertEqual(MainCheckoutCopy.saveAllAndClean(total: 200, truncated: true), "Save to a rescue branch and clean")
    }

    // MARK: card (board 01)

    func testCardFromTheFixtureNotice() throws {
        let object = try XCTUnwrap(Self.fixture()["changedNotice"])
        let notice = try Self.decode(MainCheckoutChangedNotice.self, object)
        let card = MainCheckoutCard(notice)
        XCTAssertEqual(card.title, "3 files changed in the main checkout during this turn")
        XCTAssertEqual(card.subtitle,
                       "/root/orbit on main, outside this session's worktree. Orbit saw them appear; it can't tell who wrote them.")
        // The event's `notice` is title + subtitle, for clients that draw only text.
        XCTAssertEqual(notice.notice, card.title + " " + card.subtitle)
        XCTAssertEqual(card.visibleFiles.map(\.path), ["src/api/client.ts", "src/api/retry.test.ts", "src/api/retry.ts"])
        XCTAssertNil(card.moreFiles)
        XCTAssertNil(card.truncatedNote)
    }

    func testCardFoldsPastEightAndSaysWhereItStoppedCounting() {
        let files = (1...200).map { MainCheckoutFile(path: "f\($0).ts", status: "A") }
        let card = MainCheckoutCard(MainCheckoutChangedNotice(notice: "", root: "/r", files: files, fileCount: 200,
                                                              truncated: true, fingerprint: "mc1:-:x"))
        XCTAssertEqual(card.title, "At least 200 files changed in the main checkout during this turn")
        XCTAssertEqual(card.visibleFiles.count, 8)
        XCTAssertEqual(card.moreFiles, "and 192 more")
        XCTAssertEqual(card.truncatedNote, "Orbit stopped counting at 200 files.")
        XCTAssertEqual(MainCheckoutCopy.cardSubtitle(root: "/r", branch: nil),
                       "/r, outside this session's worktree. Orbit saw them appear; it can't tell who wrote them.")
    }

    func testCardButtonsNeedTheCapabilityAndNoLeaveAsIs() {
        XCTAssertTrue(MainCheckoutCard.showsActions(actionsSupported: true, dismissed: false))
        XCTAssertFalse(MainCheckoutCard.showsActions(actionsSupported: false, dismissed: false))
        XCTAssertFalse(MainCheckoutCard.showsActions(actionsSupported: true, dismissed: true))
    }

    // MARK: a handled card

    /// Every case the shared fixture holds reads as `mainCheckoutCardHandled` reads it, with its words.
    func testCardHandledFollowsTheSharedFixture() throws {
        let fx = try Self.fixture()
        let notice = try Self.decode(MainCheckoutChangedNotice.self, try XCTUnwrap(fx["changedNotice"]))
        let block = try XCTUnwrap(fx["cardHandled"] as? [String: Any])
        let copy = try XCTUnwrap(block["copy"] as? [String: String])
        XCTAssertEqual(copy["result"], MainCheckoutCopy.cardHandledResult)
        XCTAssertEqual(copy["gone"], MainCheckoutCopy.cardHandledGone)
        XCTAssertEqual(MainCheckoutCardHandled.result.line, MainCheckoutCopy.cardHandledResult)
        XCTAssertEqual(MainCheckoutCardHandled.gone.line, MainCheckoutCopy.cardHandledGone)
        XCTAssertEqual(block["healthLagSeconds"] as? Double, MainCheckoutCopy.cardHealthLagSeconds)
        let cases = try XCTUnwrap(block["cases"] as? [[String: Any]])
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            let name = c["name"] as? String ?? "?"
            let results = try Self.decode([MainCheckoutActionResult].self, try XCTUnwrap(c["results"]))
            let current = c["current"] as? [String: Any]
            let listed = (current?["files"] as? [[String: Any]])?.compactMap { $0["path"] as? String }
                ?? current?["paths"] as? [String]
            let age = c["cardAgeSeconds"] as? Double
            let got = MainCheckoutCard.handled(notice, laterResults: results, root: current?["root"] as? String,
                                               fileCount: current?["fileCount"] as? Int,
                                               truncated: current?["truncated"] as? Bool, listed: listed, cardAgeSeconds: age)
            XCTAssertEqual(got?.rawValue, c["handled"] as? String, name)
            if current?["files"] == nil {
                let health = try current.map { try Self.decode(RunnerRepoHealth.self, $0) }
                XCTAssertEqual(MainCheckoutCard.handled(notice, laterResults: results, health: health, cardAgeSeconds: age)?.rawValue,
                               c["handled"] as? String, name)
            }
        }
    }

    /// The card reads the result lines after it in the transcript: a Move that took its files holds its
    /// actions, a refusal or a result before it leaves them live, and a clean checkout says they're gone.
    func testCardHandledReadsTheResultsAfterItInTheTranscript() throws {
        let fx = try Self.fixture()
        let changed = try XCTUnwrap(fx["changedNotice"])
        let notice = try Self.decode(MainCheckoutChangedNotice.self, changed)
        let results = try XCTUnwrap(fx["results"] as? [[String: Any]])
        func payload(_ name: String) throws -> [String: Any] {
            let r = try XCTUnwrap(results.first { $0["name"] as? String == name }, name)
            return ["noticeKind": "main-checkout-action-result", "notice": r["text"] as Any, "result": r["result"] as Any]
        }
        let written = "2026-11-12T08:00:00.000Z"
        let now = try XCTUnwrap(RelativeTime.parse(written))
        func event(_ seq: Int, _ object: Any) throws -> RunEvent {
            RunEvent(seq: seq, type: .system, ts: written, payload: try Self.decode(JSONValue.self, object))
        }
        func card(_ items: [TranscriptItem]) throws -> MainCheckoutNoticeItem {
            let found = items.compactMap { item -> MainCheckoutNoticeItem? in
                if case .mainCheckout(let m) = item, m.changed != nil { return m }
                return nil
            }
            return try XCTUnwrap(found.first)
        }
        let dirty = RunnerRepoHealth(root: "/root/orbit", state: "dirty", branch: "main", paths: ["src/api/client.ts"],
                                     fileCount: 3)
        let clean = RunnerRepoHealth(root: "/root/orbit", state: "clean", branch: "main", paths: nil, fileCount: 0)
        func items(_ events: [RunEvent]) -> [TranscriptItem] {
            var r = TranscriptReducer()
            for e in events { r.apply(e) }
            return r.state.items
        }
        let moved = items([try event(1, changed), try event(2, try payload("move done"))])
        XCTAssertEqual(try card(moved).ts, written)
        XCTAssertEqual(MainCheckoutCard.handled(notice, item: try card(moved), in: moved, health: dirty, now: now), .result)
        let refused = items([try event(1, changed), try event(2, try payload("MOVE_CONFLICT"))])
        XCTAssertNil(MainCheckoutCard.handled(notice, item: try card(refused), in: refused, health: dirty, now: now.addingTimeInterval(600)))
        let before = items([try event(1, try payload("move done")), try event(2, changed)])
        XCTAssertNil(MainCheckoutCard.handled(notice, item: try card(before), in: before, health: dirty, now: now.addingTimeInterval(600)))
        // A clean heartbeat right after the card is the checkout from before the turn; two minutes on, it is news.
        XCTAssertNil(MainCheckoutCard.handled(notice, item: try card(refused), in: refused, health: clean, now: now.addingTimeInterval(10)))
        XCTAssertEqual(MainCheckoutCard.handled(notice, item: try card(refused), in: refused, health: clean,
                                                now: now.addingTimeInterval(600)), .gone)
        XCTAssertNil(MainCheckoutCard.handled(notice, item: try card(refused), in: refused,
                                              health: RunnerRepoHealth(root: "/root/orbit", state: "dirty", branch: "main", paths: nil),
                                              now: now.addingTimeInterval(600)))
    }

    // MARK: reducer

    private static func systemEvent(seq: Int, _ object: Any) throws -> RunEvent {
        RunEvent(seq: seq, type: .system, payload: try decode(JSONValue.self, object))
    }

    /// `main-checkout-changed` becomes the card, not the generic notice row.
    func testReducerMapsTheChangedNoticeToTheCard() throws {
        let object = try XCTUnwrap(Self.fixture()["changedNotice"])
        var r = TranscriptReducer()
        r.apply(try Self.systemEvent(seq: 7, object))
        XCTAssertEqual(r.state.items.count, 1)
        guard case .mainCheckout(let item)? = r.state.items.first else { return XCTFail("\(r.state.items)") }
        XCTAssertEqual(item.seq, 7)
        XCTAssertNil(item.result)
        XCTAssertEqual(item.changed?.fileCount, 3)
        XCTAssertEqual(item.changed?.branch, "main")
        XCTAssertEqual(item.changed?.files.first?.additions, 12)
        XCTAssertEqual(item.notice, item.changed?.notice)
    }

    /// `main-checkout-action-result` becomes a result line carrying the whole result.
    func testReducerMapsTheResultNoticeToALine() throws {
        let results = try XCTUnwrap(Self.fixture()["results"] as? [[String: Any]])
        let stale = try XCTUnwrap(results.first { $0["name"] as? String == "FINGERPRINT_STALE" })
        let payload: [String: Any] = ["noticeKind": "main-checkout-action-result",
                                      "notice": stale["text"] as Any, "result": stale["result"] as Any]
        var r = TranscriptReducer()
        r.apply(try Self.systemEvent(seq: 9, payload))
        guard case .mainCheckout(let item)? = r.state.items.first else { return XCTFail("\(r.state.items)") }
        XCTAssertNil(item.changed)
        XCTAssertEqual(item.result?.code, "FINGERPRINT_STALE")
        XCTAssertEqual(item.result?.paths, ["src/api/retry.ts"])
        XCTAssertEqual(MainCheckoutCopy.resultLine(try XCTUnwrap(item.result)).text, stale["text"] as? String)
    }

    /// Another noticeKind, or a main checkout payload that doesn't decode, stays the plain notice it was.
    func testOtherOrBrokenNoticesStayPlainNotices() throws {
        var r = TranscriptReducer()
        r.apply(try Self.systemEvent(seq: 1, ["noticeKind": "pool-member-switched", "notice": "Switched"]))
        r.apply(try Self.systemEvent(seq: 2, ["noticeKind": "main-checkout-changed", "notice": "3 files changed"]))
        r.apply(try Self.systemEvent(seq: 3, ["noticeKind": "main-checkout-action-result", "notice": "Cancelled: nothing was changed."]))
        XCTAssertEqual(r.state.items.map(\.asNotice), ["Switched", "3 files changed", "Cancelled: nothing was changed."])
    }

    /// The row survives the on-disk snapshot (the store's v9).
    func testItemRoundTripsThroughCodable() throws {
        let object = try XCTUnwrap(Self.fixture()["changedNotice"])
        var r = TranscriptReducer()
        r.apply(try Self.systemEvent(seq: 7, object))
        let data = try JSONEncoder().encode(r)
        let back = try JSONDecoder().decode(TranscriptReducer.self, from: data)
        XCTAssertEqual(back.state.items, r.state.items)
    }

    // MARK: bar (boards 01⑤, 02④)

    private func health(files: Int?, ahead: Int?, branch: String? = "main", upstream: String? = "origin/main") -> RunnerRepoHealth {
        RunnerRepoHealth(root: "/root/orbit", state: (files ?? 0) > 0 ? "dirty" : "clean", branch: branch, paths: nil,
                         head: "62325fb4a1c0", upstream: upstream, ahead: ahead, behind: 0, fileCount: files,
                         truncated: false, fingerprint: "mc1:62325fb4a1c0:ab")
    }

    func testBarShowsUncommittedFilesWithReviewInAWorktreeSession() {
        let bar = MainCheckoutBar.make(health: health(files: 3, ahead: 0), isolationStatus: "worktree",
                                       isolated: true, actionsSupported: true)
        XCTAssertEqual(bar?.status, "3 uncommitted files")
        XCTAssertEqual(bar?.reviewLabel, "Review")
        XCTAssertNil(bar?.pushLabel)
        XCTAssertEqual(bar?.dirty, true)
        XCTAssertEqual(bar?.branch, "main")
    }

    func testBarInASharedSessionSaysReviewAndCommit() {
        let bar = MainCheckoutBar.make(health: health(files: 3, ahead: 0), isolationStatus: nil,
                                       isolated: false, actionsSupported: true)
        XCTAssertEqual(bar?.reviewLabel, "Review and commit…")
        // A phone's row falls back to the short status before it truncates anything.
        XCTAssertEqual(bar?.shortStatus, "3 uncommitted")
        XCTAssertEqual(MainCheckoutBar.make(health: health(files: 0, ahead: 2), isolationStatus: nil, isolated: false,
                                            actionsSupported: true)?.shortStatus, "2 not pushed")
    }

    func testBarOffersPushWhenCleanAndAhead() {
        let bar = MainCheckoutBar.make(health: health(files: 0, ahead: 1), isolationStatus: nil,
                                       isolated: false, actionsSupported: true)
        XCTAssertEqual(bar?.status, "Clean · 1 commit not pushed")
        XCTAssertEqual(bar?.pushLabel, "Push to origin/main")
        XCTAssertNil(bar?.reviewLabel)
        XCTAssertEqual(bar?.dirty, false)
        // No upstream yet: the push sets origin/<branch>.
        let fresh = MainCheckoutBar.make(health: health(files: 0, ahead: 2, branch: "b", upstream: nil),
                                         isolationStatus: "worktree", isolated: true, actionsSupported: true)
        XCTAssertEqual(fresh?.pushLabel, "Push to origin/b")
        XCTAssertEqual(fresh?.status, "Clean · 2 commits not pushed")
    }

    func testBarDirtyAndAheadSaysBothAndReviewsFirst() {
        let bar = MainCheckoutBar.make(health: health(files: 1, ahead: 2), isolationStatus: "worktree",
                                       isolated: true, actionsSupported: true)
        XCTAssertEqual(bar?.status, "1 uncommitted file · 2 commits not pushed")
        XCTAssertEqual(bar?.reviewLabel, "Review")
        XCTAssertNil(bar?.pushLabel)
    }

    func testBarHidesWhenCleanUnknownOrNotGit() {
        XCTAssertNil(MainCheckoutBar.make(health: health(files: 0, ahead: 0), isolationStatus: "worktree",
                                          isolated: true, actionsSupported: true))
        XCTAssertNil(MainCheckoutBar.make(health: nil, isolationStatus: "worktree", isolated: true, actionsSupported: true))
        // An older runner reports no counts: unknown, never a guessed bar.
        XCTAssertNil(MainCheckoutBar.make(health: RunnerRepoHealth(root: "/r", state: "dirty", branch: "main", paths: ["a"]),
                                          isolationStatus: "worktree", isolated: true, actionsSupported: false))
        XCTAssertNil(MainCheckoutBar.make(health: health(files: 3, ahead: 0), isolationStatus: "shared-nogit",
                                          isolated: false, actionsSupported: true))
    }

    func testBarWithoutTheCapabilityStillSaysWhatItSeesButHasNoButtons() {
        let bar = MainCheckoutBar.make(health: health(files: 3, ahead: 1), isolationStatus: "worktree",
                                       isolated: true, actionsSupported: false)
        XCTAssertEqual(bar?.status, "3 uncommitted files · 1 commit not pushed")
        XCTAssertNil(bar?.reviewLabel)
        XCTAssertNil(bar?.pushLabel)
    }

    /// The heartbeat entry's counts decode off the workspace payload, with the capability flag.
    func testWorkspacePayloadCarriesCountsAndCapability() throws {
        let repo = try XCTUnwrap(Self.fixture()["heartbeatRepo"])
        let workspace: [String: Any] = ["id": "w1", "name": "orbit", "repoHealth": repo, "mainCheckoutActions": true]
        let agent = try Self.decode(Agent.self, workspace)
        XCTAssertEqual(agent.mainCheckoutActions, true)
        XCTAssertEqual(agent.repoHealth?.fileCount, 7)
        XCTAssertEqual(agent.repoHealth?.ahead, 1)
        XCTAssertEqual(agent.repoHealth?.upstream, "origin/main")
        XCTAssertEqual(agent.repoHealth?.fingerprint?.hasPrefix("mc1:62325fb"), true)
        let older = try Self.decode(Agent.self, ["id": "w1", "name": "orbit"])
        XCTAssertNil(older.mainCheckoutActions)
    }

    // MARK: review sheet (board 02)

    func testSelectionStartsWithEveryFileAndNamesTheCommitAfterThem() {
        var selection = MainCheckoutSelection(files: [MainCheckoutFile(path: "src/b", status: "M"),
                                                      MainCheckoutFile(path: "a", status: "A")])
        XCTAssertEqual(selection.paths, ["src/b", "a"])
        XCTAssertTrue(selection.canCommit)
        XCTAssertEqual(selection.defaultMessage, "Update b and a")
        selection.toggle("src/b")
        XCTAssertEqual(selection.paths, ["a"])
        XCTAssertEqual(selection.defaultMessage, "Add a")
        XCTAssertEqual(MainCheckoutCopy.chooseFiles(chosen: selection.paths.count, total: selection.all.count),
                       "Choose files to commit · 1 of 2")
        XCTAssertEqual(MainCheckoutCopy.commitButton(chosen: 1, branch: "main"), "Commit 1 file to main")
        selection.toggle("a")
        XCTAssertFalse(selection.canMove)
        XCTAssertFalse(selection.canCommit)
    }

    /// The default commit messages the shared fixture holds, word for word.
    func testDefaultCommitMessagesFollowTheSharedFixture() throws {
        let table = try XCTUnwrap(Self.fixture()["defaultCommitMessages"] as? [String: Any])
        let cases = try XCTUnwrap(table["cases"] as? [[String: Any]])
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            let files = try Self.decode([MainCheckoutFile].self, try XCTUnwrap(c["files"]))
            XCTAssertEqual(MainCheckoutCopy.defaultCommitMessage(files), c["message"] as? String)
        }
    }

    func testDiscardAsksFirstAndSaysWhereTheCopyGoes() {
        XCTAssertEqual(MainCheckoutCopy.discardButton(chosen: 2), "Discard 2 files")
        XCTAssertEqual(MainCheckoutCopy.discardTitle(chosen: 1), "Discard 1 file?")
        XCTAssertEqual(MainCheckoutCopy.discardBody(chosen: 2, branch: "main"),
                       "They go back to the last commit on main; new files are deleted. A copy of the main checkout is saved on orbit/rescue-… first.")
    }

    // MARK: isolation dialogs (board 04)

    func testIsolationDialogs() {
        let dirty = health(files: 3, ahead: 0)
        guard case .turnOnDirty? = WorktreeIsolationDialog.make(turningOn: true, health: dirty, workDir: nil,
                                                               unmergedSessions: 0) else { return XCTFail() }
        let on = WorktreeIsolationDialog.make(turningOn: true, health: dirty, workDir: nil, unmergedSessions: 0)
        XCTAssertEqual(on?.title, "Turn on worktree isolation?")
        XCTAssertEqual(on?.message,
                       "The main checkout /root/orbit has 3 uncommitted files. New sessions start from the last commit on main (62325fb), so they won't see those files.\n\n"
                        + "Nothing in the checkout is changed. Sessions already running keep working in the main checkout until they end.")
        XCTAssertEqual(on?.confirm, "Turn on")

        // A clean checkout switches at once, either way.
        XCTAssertNil(WorktreeIsolationDialog.make(turningOn: true, health: health(files: 0, ahead: 3), workDir: nil, unmergedSessions: 0))
        XCTAssertNil(WorktreeIsolationDialog.make(turningOn: false, health: health(files: 0, ahead: 0), workDir: nil, unmergedSessions: 0))

        let stuck = RunnerRepoHealth(root: "/root/orbit", state: "rebase", branch: nil, paths: nil)
        XCTAssertEqual(WorktreeIsolationDialog.make(turningOn: true, health: stuck, workDir: nil, unmergedSessions: 0),
                       .turnOnStuck(body: "The main checkout /root/orbit is stuck in a rebase — new sessions can be created, but merges stay blocked until it's cleaned up."))

        let off = WorktreeIsolationDialog.make(turningOn: false, health: dirty, workDir: nil, unmergedSessions: 2)
        XCTAssertEqual(off?.title, "Turn off worktree isolation?")
        XCTAssertEqual(off?.message,
                       "New sessions will work directly in /root/orbit. The 2 sessions with unmerged worktrees keep them — merge or discard them from each session as before.")
        XCTAssertEqual(off?.confirm, "Turn off")

        // Nothing reported: say so, never guess.
        XCTAssertEqual(WorktreeIsolationDialog.make(turningOn: true, health: nil, workDir: "/root/orbit", unmergedSessions: 0),
                       .unseen(turningOn: true))
        XCTAssertEqual(WorktreeIsolationDialog.unseen(turningOn: true).message, "Orbit can't see this checkout right now.")
        XCTAssertNil(WorktreeIsolationDialog.make(turningOn: false, health: nil, workDir: nil, unmergedSessions: 0))
    }

    // MARK: wiring (OrbitApp compiles only on a Mac, so its hookups are held here as text)

    func testTheAppDrawsTheCardBarSheetAndSwitch() throws {
        func app(_ file: String) throws -> String {
            try String(contentsOf: Self.repoFile("src/macos/OrbitApp/Sources/OrbitApp/\(file)"), encoding: .utf8)
        }
        let console = try app("Views/Console/ConsoleView.swift")
        XCTAssertTrue(console.contains("case .mainCheckout(let item):"))
        XCTAssertTrue(console.contains("MainCheckoutCardView(console: console, item: item, notice: changed)"))
        XCTAssertTrue(console.contains("MainCheckoutResultRow(console: console, result: result, retry: item.retry, item: item)"))
        let bar = try app("Views/WorktreeBar.swift")
        XCTAssertTrue(bar.contains("MainCheckoutBarView(console: console)"))
        XCTAssertTrue(bar.contains("MainCheckoutReviewSheet(model: console.mainCheckout, workspaceID: target.id, console: console)"))
        XCTAssertTrue(try app("Views/AgentsView.swift").contains("WorktreeIsolationSwitch(workspace: agent)"))
        let views = try app("Views/MainCheckoutViews.swift")
        // The switch goes through the one write every caller uses.
        XCTAssertTrue(views.contains("app.setWorktreeIsolation(want, inWorkspace: workspace.id)"))
        XCTAssertFalse(views.contains(".confirmationDialog("))
    }

    // MARK: requests

    /// Each kind's body holds exactly the fields the contract gives it — the fixture's requests, plus
    /// the session the person pressed it in.
    func testActionBodiesMatchTheFixtureRequests() throws {
        let requests = try XCTUnwrap(Self.fixture()["requests"] as? [[String: Any]])
        let fp = try XCTUnwrap(requests.first?["fingerprint"] as? String)
        let posts: [MainCheckoutActionPost] = [
            .move(root: "/root/orbit", fingerprint: fp, files: ["src/api/client.ts", "src/api/retry.ts"],
                  targetSessionId: "sess-1", requestId: "req-move", from: nil),
            .commit(root: "/root/orbit", fingerprint: fp, files: ["src/api/client.ts"], message: "  Add retry backoff\n",
                    requestId: "req-commit", from: nil),
            .push(root: "/root/orbit", fingerprint: fp, requestId: "req-push", from: nil),
            .rescue(root: "/root/orbit", fingerprint: fp, requestId: "req-rescue", from: nil),
            .discard(root: "/root/orbit", fingerprint: fp, files: ["src/api/retry.ts"], requestId: "req-discard", from: nil),
            .setIdentity(root: "/root/orbit", fingerprint: fp, name: " Ada Lovelace ", email: "ada@example.com\n",
                         requestId: "req-set-identity", from: nil),
        ]
        XCTAssertEqual(posts.count, requests.count)
        for (post, expected) in zip(posts, requests) {
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(post)) as? NSDictionary)
            XCTAssertEqual(body, expected as NSDictionary, post.kind.rawValue)
        }
    }

    // MARK: missing git identity

    /// The GIT_IDENTITY_MISSING line for move, rescue, discard and commit is the shared fixture's, word for word.
    func testMissingIdentityLineIsTheFixtureForEveryKind() throws {
        let results = try XCTUnwrap(Self.fixture()["results"] as? [[String: Any]])
        for kind in ["move", "rescue", "discard", "commit"] {
            let sample = try XCTUnwrap(results.first { $0["name"] as? String == "GIT_IDENTITY_MISSING \(kind)" }, kind)
            let result = try Self.decode(MainCheckoutActionResult.self, try XCTUnwrap(sample["result"]))
            XCTAssertEqual(result.code, "GIT_IDENTITY_MISSING")
            let line = MainCheckoutCopy.resultLine(result)
            XCTAssertEqual(line.text, sample["text"] as? String, kind)
            XCTAssertEqual(line.lead, sample["lead"] as? String, kind)
            XCTAssertEqual(line.tone, .refused, kind)
            XCTAssertNil(line.link, kind)
        }
        let commit = try XCTUnwrap(results.first { $0["name"] as? String == "GIT_IDENTITY_MISSING commit" })
        let withName = try Self.decode(MainCheckoutActionResult.self, try XCTUnwrap(commit["result"]))
        XCTAssertEqual(withName.identityName, "Ada Lovelace")
        XCTAssertNil(withName.identityEmail)
    }

    func testFormCopyAndValidation() {
        XCTAssertEqual(MainCheckoutCopy.identityName, "Name")
        XCTAssertEqual(MainCheckoutCopy.identityEmail, "Email")
        XCTAssertEqual(MainCheckoutCopy.identitySubmit, "Save and try again")
        XCTAssertEqual(MainCheckoutCopy.identitySaving, "Saving…")
        XCTAssertEqual(MainCheckoutCopy.identityNote(root: "/root/orbit"),
                       "Saved as user.name and user.email in /root/orbit/.git/config only, not your global git config.")
        XCTAssertEqual(MainCheckoutCopy.identityFieldError(.name, "  "), "Enter a name.")
        XCTAssertEqual(MainCheckoutCopy.identityFieldError(.email, ""), "Enter an email.")
        XCTAssertEqual(MainCheckoutCopy.identityFieldError(.name, "Ada\nLovelace"), "The name must be one line.")
        XCTAssertEqual(MainCheckoutCopy.identityFieldError(.email, "a@b\r.c"), "The email must be one line.")
        XCTAssertNil(MainCheckoutCopy.identityFieldError(.name, "Ada Lovelace"))
        XCTAssertNil(MainCheckoutCopy.identityFieldError(.email, "ada@example.com"))
    }

    /// The refusal stops asking once a later set_identity on the same checkout is done, and not for another's.
    func testIdentityAnsweredByALaterSaveOnTheSameCheckout() throws {
        let results = try XCTUnwrap(Self.fixture()["results"] as? [[String: Any]])
        func result(_ name: String) throws -> MainCheckoutActionResult {
            try Self.decode(MainCheckoutActionResult.self, try XCTUnwrap(results.first { $0["name"] as? String == name }?["result"]))
        }
        let refusal = try result("GIT_IDENTITY_MISSING move")
        let saved = try result("set_identity done")
        let failed = try result("set_identity ACTION_FAILED")
        XCTAssertFalse(MainCheckoutCopy.identityAnswered(refusal, laterResults: []))
        XCTAssertFalse(MainCheckoutCopy.identityAnswered(refusal, laterResults: [failed]))
        XCTAssertTrue(MainCheckoutCopy.identityAnswered(refusal, laterResults: [failed, saved]))
        let other = try Self.decode(MainCheckoutActionResult.self,
                                ["requestId": "r", "kind": "set_identity", "root": "/elsewhere", "status": "done",
                                 "finishedAt": "2026-11-12T08:00:00.000Z"])
        XCTAssertFalse(MainCheckoutCopy.identityAnswered(refusal, laterResults: [other]))
    }

    /// The result notice carries `retry`; submitting sends set_identity under the refused action's fingerprint, then
    /// the refused action again, under a new request id, with its own fields and no stray ones.
    func testReducerKeepsRetryAndSubmitThenRetryBodies() throws {
        let results = try XCTUnwrap(Self.fixture()["results"] as? [[String: Any]])
        let missing = try XCTUnwrap(results.first { $0["name"] as? String == "GIT_IDENTITY_MISSING move" })
        let retry: [String: Any] = ["kind": "move", "root": "/root/orbit", "fingerprint": "mc1:abc:def",
                                    "files": ["src/a.ts"], "targetSessionId": "sess-1"]
        let payload: [String: Any] = ["noticeKind": "main-checkout-action-result", "notice": missing["text"] as Any,
                                      "result": missing["result"] as Any, "retry": retry]
        var r = TranscriptReducer()
        r.apply(try Self.systemEvent(seq: 4, payload))
        guard case .mainCheckout(let item)? = r.state.items.first else { return XCTFail("\(r.state.items)") }
        let kept = try XCTUnwrap(item.retry)
        XCTAssertEqual(kept.kind, .move)

        let identity = MainCheckoutActionPost.setIdentity(root: kept.root, fingerprint: kept.fingerprint, name: "Ada",
                                                          email: "ada@example.com", requestId: "a", from: "s1")
        let again = MainCheckoutActionPost.retrying(kept, requestId: "b", from: "s1")
        func body(_ post: MainCheckoutActionPost) throws -> NSDictionary {
            try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(post)) as? NSDictionary)
        }
        XCTAssertEqual(try body(identity), ["kind": "set_identity", "root": "/root/orbit", "fingerprint": "mc1:abc:def",
                                            "name": "Ada", "email": "ada@example.com", "requestId": "a",
                                            "initiatedFromSessionId": "s1"] as NSDictionary)
        XCTAssertEqual(try body(again), ["kind": "move", "root": "/root/orbit", "fingerprint": "mc1:abc:def",
                                         "files": ["src/a.ts"], "targetSessionId": "sess-1", "requestId": "b",
                                         "initiatedFromSessionId": "s1"] as NSDictionary)

        // A line without `retry` (an older server) decodes as before and asks nothing.
        var plain = TranscriptReducer()
        plain.apply(try Self.systemEvent(seq: 5, ["noticeKind": "main-checkout-action-result",
                                                 "notice": missing["text"] as Any, "result": missing["result"] as Any]))
        guard case .mainCheckout(let old)? = plain.state.items.first else { return XCTFail() }
        XCTAssertNil(old.retry)
    }

    /// The notice the apiserver itself wrote (`identityNotice.payload`, asserted equal to the service's stored line by
    /// main-checkout.pg.spec.ts), decoded as the session reader decodes it; the bodies the form then sends, field by field.
    func testTheApiserversIdentityNoticeDecodesAndDrivesSetIdentityThenRetry() throws {
        let fx = try XCTUnwrap(Self.fixture()["identityNotice"] as? [String: Any])
        let payload = try XCTUnwrap(fx["payload"] as? [String: Any])
        var r = TranscriptReducer()
        r.apply(try Self.systemEvent(seq: 11, payload))
        guard case .mainCheckout(let item)? = r.state.items.first else { return XCTFail("\(r.state.items)") }
        let result = try XCTUnwrap(item.result)
        XCTAssertEqual(result.code, "GIT_IDENTITY_MISSING")
        XCTAssertEqual(result.runnerName, "orbit-hpc")
        XCTAssertEqual(result.identityName, "Ada Lovelace")
        XCTAssertEqual(result.identityEmail, "ada@old.example")
        XCTAssertEqual(MainCheckoutCopy.resultLine(result).text, payload["notice"] as? String)
        let retry = try XCTUnwrap(item.retry)
        let expectedRetry = try XCTUnwrap(payload["retry"] as? [String: Any])
        XCTAssertEqual(retry.kind.rawValue, expectedRetry["kind"] as? String)
        XCTAssertEqual(retry.root, expectedRetry["root"] as? String)
        XCTAssertEqual(retry.fingerprint, expectedRetry["fingerprint"] as? String)
        XCTAssertEqual(retry.files, expectedRetry["files"] as? [String])
        XCTAssertEqual(retry.message, expectedRetry["message"] as? String)
        XCTAssertNil(retry.targetSessionId)

        let submit = try XCTUnwrap(fx["submit"] as? [String: String])
        let session = try XCTUnwrap(fx["sessionId"] as? String)
        func body(_ post: MainCheckoutActionPost) throws -> NSDictionary {
            try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(post)) as? NSDictionary)
        }
        let identity = MainCheckoutActionPost.setIdentity(root: retry.root, fingerprint: retry.fingerprint,
                                                          name: try XCTUnwrap(submit["name"]), email: try XCTUnwrap(submit["email"]),
                                                          requestId: try XCTUnwrap(fx["setIdentityRequestId"] as? String), from: session)
        XCTAssertEqual(try body(identity), try XCTUnwrap(fx["setIdentityBody"] as? NSDictionary))
        let again = MainCheckoutActionPost.retrying(retry, requestId: try XCTUnwrap(fx["retryRequestId"] as? String), from: session)
        XCTAssertEqual(try body(again), try XCTUnwrap(fx["retryBody"] as? NSDictionary))
        // New request id, the same fingerprint and kind and files as the refused request.
        XCTAssertNotEqual(identity.requestId, again.requestId)
        XCTAssertEqual(again.fingerprint, identity.fingerprint)
    }

    // MARK: commits not pushed (board 02-native)

    /// The runner's real answers, captured from the web task: 21 commits not pushed (20 listed), 3 dirty
    /// files, and one commit's read.
    private static func unpushed() throws -> [String: Any] {
        let data = try Data(contentsOf: repoFile("src/shared/src/main-checkout-unpushed.fixture.json"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func commit(_ n: Int) -> BranchCommit {
        BranchCommit(sha: String(format: "%040x", n), subject: "commit \(n)",
                     committedAt: "2026-11-28T13:00:00Z",
                     files: [BranchCommitFile(path: "a1.ts", additions: 1, deletions: 0)])
    }

    private func snapshot(ahead: Int? = 4, files: [MainCheckoutFile] = [], commits: [BranchCommit]?,
                          truncated: Bool? = nil) -> MainCheckoutSnapshot {
        MainCheckoutSnapshot(root: "/root/orbit", branch: "develop", head: "f9c9bd6", state: files.isEmpty ? "clean" : "dirty",
                             upstream: "origin/develop", ahead: ahead, behind: 0, files: files, fileCount: files.count,
                             truncated: false, fingerprint: "mc1:x:y", checkedAt: "2026-11-28T13:31:36Z",
                             commits: commits, commitsTruncated: truncated)
    }

    /// The snapshot decodes the runner's `commits` and `commitsTruncated`; both absent is an older runner.
    func testSnapshotDecodesCommitsAndAnOlderRunnerHasNone() throws {
        let plain = try XCTUnwrap(Self.unpushed()["plain"] as? [String: Any])
        let object = try XCTUnwrap(plain["snapshot"] as? [String: Any])
        let snap = try Self.decode(MainCheckoutSnapshot.self, object)
        XCTAssertEqual(snap.ahead, 21)
        XCTAssertEqual(snap.commits?.count, 20)
        XCTAssertEqual(snap.commitsTruncated, true)
        XCTAssertEqual(snap.commits?.first?.subject,
                       "fix(web): Settings and Admin nav take the sidebar's width, so the page panel doesn't jump")
        XCTAssertEqual(snap.commits?.first?.files.map(\.path),
                       ["src/web/src/index.css", "src/web/src/pages/SettingsLayout.tsx"])
        XCTAssertEqual(snap.commits?.first?.files.first?.additions, 1)

        var older = object
        older.removeValue(forKey: "commits")
        older.removeValue(forKey: "commitsTruncated")
        let old = try Self.decode(MainCheckoutSnapshot.self, older)
        XCTAssertNil(old.commits)
        XCTAssertNil(old.commitsTruncated)

        // The older fixture snapshot (the main checkout Git board) carries no list either.
        let git = try Self.decode(MainCheckoutSnapshot.self, try XCTUnwrap(Self.fixture()["snapshot"]))
        XCTAssertNil(git.commits)
    }

    /// Clean: the group lists every commit. Dirty: it folds to the newest one and "N more", and unfolds.
    func testCleanListsEveryCommitDirtyFoldsToOneRowAndMore() {
        let clean = MainCheckoutNotPushed.make(snapshot: snapshot(commits: (1...4).map(commit)))
        XCTAssertEqual(clean?.heading, "Not pushed · 4")
        XCTAssertEqual(clean?.shown.count, 4)
        XCTAssertEqual(clean?.hidden, 0)
        XCTAssertEqual(clean?.footer, "On develop, not on origin/develop.")
        XCTAssertEqual(clean?.notListed, 0)

        let dirty = MainCheckoutNotPushed.make(snapshot: snapshot(files: [MainCheckoutFile(path: "a.ts", status: "M")],
                                                                  commits: (1...4).map(commit)))
        XCTAssertEqual(dirty?.shown.map(\.subject), ["commit 1"])
        XCTAssertEqual(dirty?.hidden, 3)
        XCTAssertEqual(MainCheckoutCopy.moreCommits(dirty?.hidden ?? 0), "3 more")

        let unfolded = MainCheckoutNotPushed.make(snapshot: snapshot(files: [MainCheckoutFile(path: "a.ts", status: "M")],
                                                                     commits: (1...4).map(commit)), expanded: true)
        XCTAssertEqual(unfolded?.shown.count, 4)
        XCTAssertEqual(unfolded?.hidden, 0)

        XCTAssertNil(MainCheckoutNotPushed.make(snapshot: snapshot(ahead: 4, commits: nil)))
        XCTAssertNil(MainCheckoutNotPushed.make(snapshot: snapshot(ahead: 4, commits: [])))
    }

    /// Past the runner's cap the last line counts the commits it could not list; the heading keeps `ahead`.
    func testPastTheCapTheLastLineCountsWhatIsNotListed() {
        let capped = MainCheckoutNotPushed.make(snapshot: snapshot(
            ahead: 25, commits: (1...20).map(commit), truncated: true))
        XCTAssertEqual(capped?.heading, "Not pushed · 25")
        XCTAssertEqual(capped?.shown.count, 20)
        XCTAssertEqual(capped?.notListed, 5)
        XCTAssertEqual(MainCheckoutCopy.moreNotListed(capped?.notListed ?? 0), "and 5 more not listed")
        XCTAssertEqual(MainCheckoutNotPushed.make(snapshot: snapshot(ahead: 4, commits: (1...4).map(commit)))?.notListed, 0)
    }

    /// The review sheet's group words are the board's, word for word.
    func testNotPushedCopy() {
        XCTAssertEqual(MainCheckoutCopy.notPushed, "Not pushed")
        XCTAssertEqual(MainCheckoutCopy.notPushedHeading(4), "Not pushed · 4")
        XCTAssertEqual(MainCheckoutCopy.notPushedFooter(branch: "develop", upstream: "origin/develop"),
                       "On develop, not on origin/develop.")
        XCTAssertEqual(MainCheckoutCopy.notPushedFooter(branch: nil, upstream: nil), "On HEAD, not on its upstream.")
    }

    /// The bar's › follows the counts, and needs the runner to list the commits.
    func testBarCaretNeedsCommitsAheadAndARunnerThatListsThem() {
        XCTAssertEqual(MainCheckoutBar.make(health: health(files: 0, ahead: 4), isolationStatus: nil, isolated: false,
                                            actionsSupported: true, commitsListed: true)?.caret, true)
        XCTAssertEqual(MainCheckoutBar.make(health: health(files: 3, ahead: 4), isolationStatus: nil, isolated: false,
                                            actionsSupported: true, commitsListed: true)?.caret, true)
        XCTAssertEqual(MainCheckoutBar.make(health: health(files: 0, ahead: 4), isolationStatus: nil, isolated: false,
                                            actionsSupported: true, commitsListed: false)?.caret, false)
        XCTAssertEqual(MainCheckoutBar.make(health: health(files: 3, ahead: 0), isolationStatus: nil, isolated: false,
                                            actionsSupported: true, commitsListed: true)?.caret, false)
    }

    func testEndpoints() async throws {
        MainCheckoutURLProtocol.requests = []
        let read = try XCTUnwrap(Self.fixture()["snapshot"])
        MainCheckoutURLProtocol.handler = { request in
            if request.httpMethod == "GET" {
                let body: [String: Any] = ["snapshot": read, "actionsSupported": true,
                                           "managedBranch": ["projectId": "p1", "projectTitle": "Main checkout Git",
                                                             "role": "landing-target"],
                                           "inFlight": NSNull(),
                                           "diffs": [["path": "src/api/client.ts", "binary": false, "patch": "@@ -1 +1 @@\n-a\n+b\n"]]]
                return (200, try! JSONSerialization.data(withJSONObject: body))
            }
            return (200, Data(#"{"requestId":"req-1","status":"pending"}"#.utf8))
        }
        defer { MainCheckoutURLProtocol.handler = nil }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [MainCheckoutURLProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                            session: URLSession(configuration: configuration))

        let view = try await api.mainCheckout(workspaceId: "w1", diff: ["src/api/client.ts", "src/api/retry.ts"])
        XCTAssertTrue(view.actionsSupported)
        XCTAssertEqual(view.snapshot.fileCount, 7)
        XCTAssertEqual(view.managedBranch?.projectTitle, "Main checkout Git")
        XCTAssertEqual(view.diffs?.first?.patch, "@@ -1 +1 @@\n-a\n+b\n")

        let answer = try await api.mainCheckoutAction(
            workspaceId: "w1", .commit(root: "/root/orbit", fingerprint: "mc1:x:y", files: ["a"], message: "m",
                                       requestId: "req-1", from: "sess-1"))
        XCTAssertEqual(answer.status, "pending")
        _ = try await api.cancelMainCheckoutAction(workspaceId: "w1", requestId: "req-1")

        let sent = MainCheckoutURLProtocol.requests
        XCTAssertEqual(sent.map(\.method), ["GET", "POST", "POST"])
        XCTAssertEqual(sent[0].path, "/api/workspaces/w1/main-checkout")
        XCTAssertEqual(sent[0].query, "diff=src/api/client.ts&diff=src/api/retry.ts")
        XCTAssertEqual(sent[1].path, "/api/workspaces/w1/main-checkout/actions")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: sent[1].body) as? NSDictionary)
        XCTAssertEqual(body, ["kind": "commit", "root": "/root/orbit", "fingerprint": "mc1:x:y", "files": ["a"],
                              "message": "m", "requestId": "req-1", "initiatedFromSessionId": "sess-1"] as NSDictionary)
        XCTAssertEqual(sent[2].path, "/api/workspaces/w1/main-checkout/actions/req-1/cancel")
    }

    /// A "Not pushed" row's file asks with `commit=<sha>` beside the `diff=` paths: that commit's patch,
    /// never the working tree's.
    func testACommitReadAsksForThatCommitsPatches() async throws {
        MainCheckoutURLProtocol.requests = []
        let sha = "f9c9bd676fe5c21df65f8f593f4bf4b22cfc2ed7"
        let plain = try XCTUnwrap(Self.unpushed()["plain"] as? [String: Any])
        let snapshot = try XCTUnwrap(plain["snapshot"])
        MainCheckoutURLProtocol.handler = { _ in
            let body: [String: Any] = ["snapshot": snapshot, "actionsSupported": true,
                                       "diffs": [["path": "src/web/src/index.css", "binary": false,
                                                  "patch": "@@ -1,3 +1,2 @@\n a\n-b\n+c\n"]]]
            return (200, try! JSONSerialization.data(withJSONObject: body))
        }
        defer { MainCheckoutURLProtocol.handler = nil }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [MainCheckoutURLProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                            session: URLSession(configuration: configuration))

        let view = try await api.mainCheckout(workspaceId: "w1", diff: ["src/web/src/index.css"], commit: sha)
        XCTAssertEqual(view.diffs?.first?.path, "src/web/src/index.css")
        XCTAssertEqual(view.snapshot.commits?.count, 20)
        let sent = MainCheckoutURLProtocol.requests
        XCTAssertEqual(sent.map(\.method), ["GET"])
        XCTAssertEqual(sent[0].path, "/api/workspaces/w1/main-checkout")
        XCTAssertEqual(sent[0].query, "diff=src/web/src/index.css&commit=\(sha)")
    }

    /// The runner's real answers, decoded exactly as the fixture holds them: `plain.snapshot` (21 ahead,
    /// 20 commits, `commitsTruncated`, 3 dirty files) and `commit` (that snapshot plus one file's real patch).
    /// The shapes are taken as they arrive: a commit's files are `BranchCommitFile` — no status letter and no
    /// `filesTruncated`; `binary` is a JSON boolean; the patch keeps git's full diff headers.
    func testTheRunnersRealAnswersDecodeAsIs() throws {
        struct CommitRead: Decodable {
            let snapshot: MainCheckoutSnapshot
            let diffs: [MainCheckoutFileDiff]
        }
        let fx = try Self.unpushed()
        let plainObject = try XCTUnwrap((fx["plain"] as? [String: Any])?["snapshot"])
        let plain = try Self.decode(MainCheckoutSnapshot.self, plainObject)
        XCTAssertEqual(plain.ahead, 21)
        XCTAssertEqual(plain.commits?.count, 20)
        XCTAssertEqual(plain.commitsTruncated, true)
        XCTAssertEqual(plain.files.count, 3)
        XCTAssertEqual(plain.fileCount, 3)
        XCTAssertEqual(plain.branch, "develop")
        XCTAssertEqual(plain.upstream, "origin/develop")
        XCTAssertEqual(plain.files.map(\.path),
                       ["notes.md", "src/web/src/index.css", "src/web/src/pages/SettingsLayout.tsx"])
        // A commit's files carry no status letter and no filesTruncated — BranchCommitFile is exactly that shape.
        XCTAssertEqual(plain.commits?.first?.files.map(\.path),
                       ["src/web/src/index.css", "src/web/src/pages/SettingsLayout.tsx"])
        XCTAssertNil(plain.commits?.first?.filesTruncated)

        let commitRead = try Self.decode(CommitRead.self, try XCTUnwrap(fx["commit"] as? [String: Any]))
        XCTAssertEqual(commitRead.snapshot.commits?.count, 20)
        XCTAssertEqual(commitRead.snapshot.commitsTruncated, true)
        XCTAssertEqual(commitRead.snapshot.files.count, 3)
        let diff = try XCTUnwrap(commitRead.diffs.first)
        XCTAssertEqual(diff.path, "src/web/src/index.css")
        XCTAssertFalse(diff.binary)
        let patch = try XCTUnwrap(diff.patch)
        let lines = patch.split(separator: "\n", omittingEmptySubsequences: false)
        XCTAssertTrue(patch.hasPrefix("diff --git a/src/web/src/index.css b/src/web/src/index.css"))
        XCTAssertTrue(lines.contains { $0.hasPrefix("--- a/src/web/src/index.css") })
        XCTAssertTrue(lines.contains { $0.hasPrefix("+++ b/src/web/src/index.css") })
        XCTAssertTrue(lines.contains { $0.hasPrefix("@@ -1,3 +1,2 @@") })
        XCTAssertTrue(lines.contains { $0 == "+/* v21 */" })
    }
}

private final class MainCheckoutURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var handler: (@Sendable (URLRequest) -> (Int, Data))?
    nonisolated(unsafe) static var requests: [(method: String, path: String, query: String, body: Data)] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: APIError.invalidResponse)
            return
        }
        Self.requests.append((request.httpMethod ?? "", request.url?.path ?? "",
                              request.url?.query?.removingPercentEncoding ?? "", Self.body(of: request)))
        let (status, body) = handler(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func body(of request: URLRequest) -> Data {
        if let body = request.httpBody, !body.isEmpty { return body }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: buffer.count)
            if read <= 0 { break }
            data.append(contentsOf: buffer[0..<read])
        }
        return data
    }
}
