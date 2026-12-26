import XCTest
@testable import OrbitKit

final class NeedsYouLogicTests: XCTestCase {

    private func session(_ id: String, approvals: Int = 0, agentID: String? = nil,
                         agentName: String? = nil, title: String? = nil,
                         lastTurnAt: String? = nil) -> Session {
        Session(id: id, title: title, status: .running, agentId: agentID, assignedRunnerId: nil,
                pendingApprovals: approvals, branch: nil, updatedAt: nil,
                agent: agentName.map { SessionAgentRef(id: agentID ?? "a", name: $0, provider: nil,
                                                       model: nil, effort: nil) },
                lastTurnAt: lastTurnAt)
    }

    // MARK: byAgent

    func testByAgentCountsOnlyBlockedSessionsAndOmitsZeros() {
        let counts = NeedsYouLogic.byAgent([
            session("a", approvals: 1, agentID: "dev"),
            session("b", approvals: 2, agentID: "dev"),     // two blocked SESSIONS, not three approvals
            session("c", approvals: 0, agentID: "dev"),
            session("d", approvals: 1, agentID: "prod"),
            session("e", approvals: 0, agentID: "idle"),
        ])
        XCTAssertEqual(counts, ["dev": 2, "prod": 1])
        XCTAssertNil(counts["idle"])
    }

    /// The list payload nests the agent; `POST /sessions` answers with a flat `agentId` instead.
    /// Both shapes must land on the same agent (see `SessionFilter.forAgent`).
    func testByAgentPrefersNestedAgentAndFallsBackToFlatID() {
        let nested = session("a", approvals: 1, agentID: "flat", agentName: "Dev")
        let flatOnly = session("b", approvals: 1, agentID: "flat")
        XCTAssertEqual(NeedsYouLogic.byAgent([nested, flatOnly]), ["flat": 2])
    }

    func testByAgentSkipsSessionsWithNoAgent() {
        XCTAssertEqual(NeedsYouLogic.byAgent([session("a", approvals: 1)]), [:])
    }

    // MARK: banner

    func testBannerIsNilWhenNothingIsWaiting() {
        XCTAssertNil(NeedsYouLogic.banner(waiting: []))
    }

    /// The session on screen shows its own approval card inline, so the bar must not point at it.
    func testBannerExcludesTheFocusedSession() {
        let waiting = [session("focused", approvals: 1, agentID: "dev", agentName: "wikova-develop")]
        XCTAssertNil(NeedsYouLogic.banner(waiting: waiting, excluding: "focused"))
    }

    func testSingleWaitingSessionNamesItsWorkspace() {
        let waiting = [session("s1", approvals: 1, agentID: "dev", agentName: "wikova-develop")]
        let banner = NeedsYouLogic.banner(waiting: waiting)
        XCTAssertEqual(banner?.count, 1)
        XCTAssertEqual(banner?.text, "wikova-develop needs you")
        XCTAssertEqual(banner?.target.id, "s1")
    }

    func testSeveralWaitingSessionsCollapseToACount() {
        let waiting = [
            session("s1", approvals: 1, agentID: "dev", agentName: "wikova-develop"),
            session("s2", approvals: 1, agentID: "prod", agentName: "wikova-prod"),
        ]
        XCTAssertEqual(NeedsYouLogic.banner(waiting: waiting)?.text, "2 sessions need you")
    }

    /// Excluding the focused session drops the count too — two waiting, one of them on screen,
    /// reads as the single remaining workspace rather than "2 sessions".
    func testCountAndCopyBothDropTheFocusedSession() {
        let waiting = [
            session("focused", approvals: 1, agentID: "dev", agentName: "wikova-develop"),
            session("other", approvals: 1, agentID: "prod", agentName: "wikova-prod"),
        ]
        let banner = NeedsYouLogic.banner(waiting: waiting, excluding: "focused")
        XCTAssertEqual(banner?.count, 1)
        XCTAssertEqual(banner?.text, "wikova-prod needs you")
        XCTAssertEqual(banner?.target.id, "other")
    }

    /// A tap opens the one that has waited longest, whatever order the snapshot arrives in.
    func testTargetIsTheLongestWaitingSessionRegardlessOfInputOrder() {
        let newest = session("newest", approvals: 1, agentID: "a", agentName: "A",
                             lastTurnAt: "2026-08-14T10:00:00.000Z")
        let oldest = session("oldest", approvals: 1, agentID: "b", agentName: "B",
                             lastTurnAt: "2026-08-14T08:00:00.000Z")
        let middle = session("middle", approvals: 1, agentID: "c", agentName: "C",
                             lastTurnAt: "2026-08-14T09:00:00.000Z")
        XCTAssertEqual(NeedsYouLogic.banner(waiting: [newest, oldest, middle])?.target.id, "oldest")
        XCTAssertEqual(NeedsYouLogic.banner(waiting: [oldest, middle, newest])?.target.id, "oldest")
    }

    /// An agent-less / unnamed session still gets a sentence rather than an empty one.
    func testSingleSessionFallsBackToTitleThenAGenericNoun() {
        let titled = session("s1", approvals: 1, agentID: "dev", title: "Backfill worktree fences")
        XCTAssertEqual(NeedsYouLogic.banner(waiting: [titled])?.text,
                       "Backfill worktree fences needs you")
        let bare = session("s2", approvals: 1, agentID: "dev")
        XCTAssertEqual(NeedsYouLogic.banner(waiting: [bare])?.text, "A session needs you")
    }

    /// The second line names the conversation a press opens (the owner, 2026-10-21): by its title,
    /// under the workspace's sentence — and not again when the first line already used that title
    /// for want of a workspace name.
    func testTheSecondLineNamesTheConversationAPressOpens() {
        let named = session("s1", approvals: 1, agentID: "dev", agentName: "orbit-develop",
                            title: "Rebuild the wiki articles report")
        let banner = NeedsYouLogic.banner(waiting: [named])
        XCTAssertEqual(banner?.text, "orbit-develop needs you")
        XCTAssertEqual(banner?.detail, "Rebuild the wiki articles report")
        XCTAssertEqual(banner?.glyph, .hand, "a blocked tool call's mark")

        let titleOnly = session("s2", approvals: 1, agentID: "dev", title: "Backfill worktree fences")
        XCTAssertEqual(NeedsYouLogic.banner(waiting: [titleOnly])?.text, "Backfill worktree fences needs you")
        XCTAssertNil(NeedsYouLogic.banner(waiting: [titleOnly])?.detail, "the title is said once")

        let blank = session("s3", approvals: 1, agentID: "dev", agentName: "orbit-develop", title: "  ")
        XCTAssertNil(NeedsYouLogic.banner(waiting: [blank])?.detail, "a blank title is no line")
    }

    /// Several collapse to a count, and the second line is the one a press opens — the oldest — by
    /// its title alone (no "Oldest:", the owner's call). The count is the first line, so no "+N".
    func testSeveralNameTheOldestOnTheSecondLine() {
        let newer = session("newer", approvals: 1, agentID: "a", agentName: "A", title: "Newer",
                            lastTurnAt: "2026-08-14T10:00:00.000Z")
        let older = session("older", approvals: 1, agentID: "b", agentName: "B", title: "Older",
                            lastTurnAt: "2026-08-14T08:00:00.000Z")
        let banner = NeedsYouLogic.banner(waiting: [newer, older])
        XCTAssertEqual(banner?.text, "2 sessions need you")
        XCTAssertEqual(banner?.detail, "Older")
        XCTAssertEqual(banner?.more, 0)
        // Aged from when it stopped to ask: the conversation's last state move.
        XCTAssertEqual(banner?.since, "2026-08-14T08:00:00.000Z")
    }

    /// A conversation with no recorded move is aged from its update, then its creation, the same
    /// fallbacks the recency key orders by.
    func testABlockedSessionsAgeFallsBackLikeItsRecency() {
        let row = Session(id: "s1", title: nil, status: .running, agentId: "dev", assignedRunnerId: nil,
                          pendingApprovals: 1, branch: nil, updatedAt: "2026-08-14T07:00:00.000Z")
        XCTAssertEqual(NeedsYouLogic.banner(waiting: [row])?.since, "2026-08-14T07:00:00.000Z")
    }

    // MARK: questions in the conversation on screen

    /// The bar used to have nothing to say inside the session you were reading, because the only
    /// thing it knew about was an approval — which stops the turn and therefore sits at the tail
    /// where you cannot miss it. A held criteria proposal stops nothing, so the conversation runs
    /// on underneath it and it leaves the screen. This is that case.
    private func questionRow(_ id: String) -> BelowRow { BelowRow(rowID: id, isQuestion: true) }
    private func exceptionRow(_ id: String) -> BelowRow { BelowRow(rowID: id, isQuestion: false) }

    func testOneQuestionInThisConversationNamesItAndPointsAtIt() {
        let below = NeedsYouLogic.below(rows: [questionRow("criteria-decision-in-1")], side: .below)
        XCTAssertEqual(below?.count, 1)
        XCTAssertEqual(below?.text, "1 open question below")
        XCTAssertEqual(below?.rowID, "criteria-decision-in-1")
    }

    /// Several collapse to a count, and the destination is the FIRST in flow order — the oldest,
    /// the same FIFO the cross-session bar picks its target by.
    func testSeveralQuestionsCountAndTheTapGoesToTheOldest() {
        let below = NeedsYouLogic.below(rows: [questionRow("criteria-decision-in-1"),
                                               questionRow("acceptance-confirmation")],
                                        side: .below)
        XCTAssertEqual(below?.text, "2 open questions below")
        XCTAssertEqual(below?.rowID, "criteria-decision-in-1")
    }

    /// A card placed by its own moment can sit ABOVE a reader who is at the live tail — which is
    /// where a reader opening a conversation is — and the line has to say so: the press scrolls
    /// there either way, but a bar pointing the wrong way sends them looking down a conversation
    /// that goes on for another thousand rows. The chevron reads the same answer (`WaitingBelow.side`).
    func testACardAboveTheReaderSaysSo() {
        let above = NeedsYouLogic.below(rows: [exceptionRow("escalated-in-1")], side: .above)
        XCTAssertEqual(above?.text, "1 waiting above")
        XCTAssertEqual(above?.side, .above)

        let question = NeedsYouLogic.below(rows: [questionRow("criteria-decision-in-1")], side: .above)
        XCTAssertEqual(question?.text, "1 open question above")
    }

    /// Nothing has reported where the reader is: the system may be below the floor the transcript's
    /// scroll geometry needs, or the transcript may not have been laid out yet. The bar says the
    /// count and stops — a direction it cannot know is a direction it must not claim.
    func testWithNoReaderPlaceReportedTheBarDoesNotGuess() {
        let unknown = NeedsYouLogic.below(rows: [exceptionRow("escalated-in-1")], side: nil)
        XCTAssertEqual(unknown?.text, "1 waiting")
        XCTAssertNil(unknown?.side)

        let question = NeedsYouLogic.below(rows: [questionRow("criteria-decision-in-1"),
                                                  questionRow("acceptance-confirmation")],
                                           side: nil)
        XCTAssertEqual(question?.text, "2 open questions")
    }

    /// An exception the owner has to press is counted like a question — it leaves the screen the
    /// same way, and inside that conversation there is nothing else pointing at it — but it is not
    /// CALLED a question: the card it scrolls to reads "Escalated to you", and a line calling that a
    /// question sends the reader looking for something to say (the account owner's report,
    /// 2026-09-22). One exception, one question: the count is the same and the noun is neither.
    func testAnExceptionBelowIsCountedButNotCalledAQuestion() {
        let alone = NeedsYouLogic.below(rows: [exceptionRow("escalated-in-1")], side: .below)
        XCTAssertEqual(alone?.count, 1)
        XCTAssertEqual(alone?.text, "1 waiting below")
        XCTAssertEqual(alone?.rowID, "escalated-in-1")

        let mixed = NeedsYouLogic.below(rows: [exceptionRow("escalated-in-1"),
                                               questionRow("criteria-decision-in-1")],
                                        side: .below)
        XCTAssertEqual(mixed?.count, 2)
        XCTAssertEqual(mixed?.text, "2 waiting below")
        XCTAssertEqual(mixed?.rowID, "escalated-in-1",
                       "the destination is still the oldest thing waiting, whatever it is")
    }

    /// The bar's mark is the card a press goes to: a question's while that card is a question, an
    /// exception's while it is one — whatever else is counted behind it.
    func testTheMarkIsTheCardAPressGoesTo() {
        XCTAssertEqual(NeedsYouLogic.below(rows: [questionRow("q")], side: .below)?.glyph, .question)
        XCTAssertEqual(NeedsYouLogic.below(rows: [exceptionRow("e"), questionRow("q")], side: .below)?.glyph,
                       .warning)
        XCTAssertEqual(NeedsYouLogic.below(rows: [questionRow("q"), exceptionRow("e")], side: .above)?.glyph,
                       .question)
    }

    /// Nothing below means no bar at all — absent from the layout rather than present and empty,
    /// the same rule the cross-session bar answers nil for.
    func testNothingBelowIsNoBar() {
        XCTAssertNil(NeedsYouLogic.below(rows: [], side: nil))
    }

    /// A version waiting for its paused coordinator is not counted (project 34cygPTQe5LPUT7tdUAzG,
    /// the owner's decision of 2026-10-09): its folded card is in the conversation, but nobody is
    /// asking the reader anything yet. The bar over this conversation counts the evidence cards the
    /// console still holds open by `EvidenceDecisions.isOpen` (`ConsoleModel.openBelowRows`), and
    /// neither a waiting version nor one handed to the coordinator is open — the same version is
    /// counted the moment it is the reader's question. Nor does the row count it: the server leaves
    /// it out of `pendingApprovals`, and the console header, the Needs-you grouping, the banner and
    /// the menu bar read that count and nothing from the queue — so a coordinator paused on its
    /// weekly limit says "Retrying", never "Waiting for approval".
    func testAVersionWaitingForTheCoordinatorIsNotCounted() {
        let project = "34cygPTQe5LPUT7tdUAzG"
        let coordinatorID = "34cucZFGh0i7pUbWKZlgG"
        func row(_ taskId: String) -> EvidenceDecisionRow {
            EvidenceDecisionRow(taskId: taskId, title: "Queue cards for the coordinator", projectId: project,
                                criterion: EvidenceDecisionCriterion(key: "cards", text: "Decisions match."),
                                evidenceRevision: "1", submittedAt: "2026-10-09T11:59:30.000Z",
                                claim: "Revisions wait while the coordinator is paused.", gaps: [],
                                citations: [], decidability: EvidenceDecisionDecidability(decidable: true),
                                independence: EvidenceDecisionIndependence(independent: true))
        }
        // The bar's rows as the console builds them: one per delivered evidence card still open.
        func bar(_ queue: EvidenceDecisionQueue, _ tasks: [String]) -> WaitingBelow? {
            let rows = tasks.compactMap { task -> BelowRow? in
                let standing = EvidenceDecisions.standing(queue: queue, projectId: project,
                                                          sessionId: coordinatorID, taskId: task,
                                                          evidenceRevision: "1")
                guard EvidenceDecisions.isOpen(standing) else { return nil }
                let card = DeliveredDecisionCard(kind: .evidenceDecision(taskID: task, evidenceRevision: "1"))
                return BelowRow(rowID: card.id, isQuestion: true)
            }
            return NeedsYouLogic.below(rows: rows, side: .below)
        }
        let paused = EvidenceDecisionQueue(
            decidingSessionId: coordinatorID, count: 0, pending: [],
            waitingOnCoordinator: [row("queued")],
            sentToCoordinator: [SentToCoordinatorRow(taskId: "handed", title: "Send waited revisions",
                                                     projectId: project, evidenceRevision: "1",
                                                     deliveredAt: "2026-10-09T12:05:00.000Z")])
        XCTAssertNil(bar(paused, ["queued", "handed"]),
                     "no \"open question\" bar over a folded card or a Sent line")
        let asked = EvidenceDecisionQueue(decidingSessionId: coordinatorID, count: 1, pending: [row("queued")])
        XCTAssertEqual(bar(asked, ["queued"])?.text, "1 open question below",
                       "the same version, once it is the reader's question, is counted")

        // The coordinator's own row: FAILED on its weekly limit with the reset's retry armed, and
        // nothing counted, because the server counts only `pending`.
        let now = ThinkingSummary.date("2026-10-09T12:02:00.000Z")!
        let coordinator = Session(id: coordinatorID, title: "Evidence waits for the coordinator",
                                  status: .failed, runState: .failed, agentId: "orbit",
                                  assignedRunnerId: "runner", pendingApprovals: 0, branch: nil,
                                  updatedAt: nil, projectId: project, projectTitle: "Evidence waits",
                                  error: "You've hit your weekly limit · resets Oct 12, 7pm (Asia/Shanghai)",
                                  lastTurnAt: "2026-10-09T10:08:46.000Z",
                                  retryAt: "2026-10-12T11:00:00.000Z")
        XCTAssertEqual(SessionHeader.statusWord(for: coordinator, now: now), "Retrying")
        XCTAssertEqual(SessionHeader.subtitle(for: coordinator, now: now)?.hasPrefix("Retrying · Open"), true)
        let groups = SessionGrouping.group([coordinator])
        XCTAssertTrue(groups.needsYou.isEmpty, "not in Needs you")
        XCTAssertNil(NeedsYouLogic.banner(waiting: groups.needsYou))
        XCTAssertEqual(MenuBar.summary(from: [coordinator]).needsYou, 0)
        XCTAssertTrue(NeedsYouLogic.byAgent([coordinator]).isEmpty)
    }

    // MARK: the four owner items (contract §7.6 V13)

    /// A project's coordinator conversation carrying one thing the account owner has to answer.
    /// Parked, because none of the four holds a turn open: the item is a row, and the conversation
    /// went on (or stopped) underneath it.
    private func coordinator(_ id: String, project: String?, items: [SessionOwnerItem],
                             approvals: Int? = nil) -> Session {
        Session(id: id, title: "Project coordinator", status: .awaitingInput, agentId: "orbit",
                assignedRunnerId: "runner",
                pendingApprovals: approvals ?? items.count,
                ownerItems: items,
                branch: nil, updatedAt: nil,
                projectId: "p-\(id)", projectTitle: project,
                agent: SessionAgentRef(id: "orbit", name: "orbit", provider: nil, model: nil, effort: nil),
                lastTurnAt: "2026-09-13T09:00:00Z")
    }

    private func ownerItem(_ kind: OwnerItemKind, since: String,
                           id: String = "item-1", title: String = "Waiting") -> SessionOwnerItem {
        SessionOwnerItem(itemId: id, kind: kind, title: title, since: since)
    }

    /// All four are "needs you": they are counted, they are grouped there, and the bar names the
    /// one that has waited longest — with the project on its second line, because that is what
    /// decides whether to go now — in the kind's own mark, aged from the item's own `since`. Each
    /// kind is asserted on its own, so a wording that drifts fails on its own line.
    func testOwnerItemsCountTowardNeedsYou() {
        let expected: [(OwnerItemKind, String, NeedsYouGlyph)] = [
            (.promotionApproval, "Approve merge to main", .merge),
            (.coordinatorQuestion, "Question from coordinator", .question),
            (.escalated, "Escalated to you", .warning),
            (.fusePaused, "Paused", .pause),
            // The fifth (§10.7, owner 2026-10-28): the merge's mark, as Android draws it.
            (.landedWithoutConfirmation, "Landed without your confirmation", .merge),
        ]
        for (kind, text, glyph) in expected {
            let session = coordinator("c1", project: "Integration line",
                                      items: [ownerItem(kind, since: "2026-09-13T10:00:00Z")])
            let groups = SessionGrouping.group([session])
            XCTAssertEqual(groups.needsYou.map(\.id), ["c1"], "\(kind) is something that needs you")
            XCTAssertTrue(groups.running.isEmpty, "\(kind) is not work in progress")
            // The macOS menu bar and its Dock badge are this same grouping, counted.
            XCTAssertEqual(MenuBar.summary(from: [session]).needsYou, 1, "\(kind) in the menu bar")
            XCTAssertEqual(MenuBar.summary(from: [session]).badge, "1", "\(kind) on the badge")

            let banner = NeedsYouLogic.banner(waiting: groups.needsYou)
            XCTAssertEqual(banner?.text, text)
            XCTAssertEqual(banner?.detail, "Integration line", "\(kind)'s second line is its project")
            XCTAssertEqual(banner?.glyph, glyph)
            XCTAssertEqual(banner?.since, "2026-09-13T10:00:00Z", "aged from the item, not the conversation")
            XCTAssertEqual(banner?.more, 0)
            XCTAssertEqual(banner?.target.id, "c1", "and a tap lands in the coordinator conversation")
            XCTAssertEqual(banner?.ownerItem?.itemId, "item-1", "on the card the item is")
        }
    }

    /// An exception the coordinator is still working on never reaches this client as an owner item
    /// — the server does not put it on the row (`owner-decision-signal.ts`) — so a conversation
    /// carrying none is not in the bucket, is not counted in the menu bar, and lights no bar. The
    /// same fixture with one item is, which is what makes this witness the items and not the shape.
    func testCoordinatorItemsDoNotCount() {
        let handling = coordinator("c1", project: "Integration line", items: [], approvals: 0)
        let groups = SessionGrouping.group([handling])
        XCTAssertTrue(groups.needsYou.isEmpty, "the coordinator is handling it; the owner is not")
        XCTAssertEqual(groups.running.map(\.id), ["c1"], "it is an ordinary live conversation")
        XCTAssertEqual(MenuBar.summary(from: [handling]).needsYou, 0)
        XCTAssertNil(MenuBar.summary(from: [handling]).badge)
        XCTAssertNil(NeedsYouLogic.banner(waiting: groups.needsYou))

        let escalated = coordinator("c1", project: "Integration line",
                                    items: [ownerItem(.escalated, since: "2026-09-13T10:00:00Z")])
        XCTAssertEqual(SessionGrouping.group([escalated]).needsYou.map(\.id), ["c1"])
    }

    /// Several at once: the bar carries the oldest, across conversations, by the instant the
    /// server says each has been waiting since — not by which row the snapshot happened to list
    /// first, and not by the conversation's own recency, which is a different clock entirely.
    func testTheOldestOwnerItemIsTheOneNamed() {
        let newer = coordinator("c1", project: "Newer project",
                                items: [ownerItem(.coordinatorQuestion, since: "2026-09-13T12:00:00Z", id: "new")])
        let older = coordinator("c2", project: "Older project",
                                items: [ownerItem(.promotionApproval, since: "2026-09-13T08:00:00Z", id: "old")])
        let banner = NeedsYouLogic.banner(waiting: SessionGrouping.group([newer, older]).needsYou)
        XCTAssertEqual(banner?.ownerItem?.itemId, "old")
        XCTAssertEqual(banner?.target.id, "c2")
        XCTAssertEqual(banner?.text, "Approve merge to main")
        XCTAssertEqual(banner?.detail, "Older project")
        // Two conversations are waiting, and the bar still says so: the one it names, and "+1".
        XCTAssertEqual(banner?.count, 2)
        XCTAssertEqual(banner?.more, 1)
    }

    /// An owner item wins over a blocked tool call: a stopped project is the thing with nowhere
    /// else to be seen from here, while an approval is on every list and the drawer's own badge.
    func testAnOwnerItemOutranksABlockedToolCall() {
        let blocked = session("s1", approvals: 1, agentID: "dev", agentName: "wikova-develop")
        let waiting = coordinator("c1", project: "Integration line",
                                  items: [ownerItem(.fusePaused, since: "2026-09-13T10:00:00Z")])
        let banner = NeedsYouLogic.banner(waiting: [blocked, waiting])
        XCTAssertEqual(banner?.text, "Paused")
        XCTAssertEqual(banner?.detail, "Integration line")
        XCTAssertEqual(banner?.target.id, "c1")
        XCTAssertEqual(banner?.more, 1, "the blocked tool call is the one behind it")
    }

    // MARK: the bar unfolded (owner 2026-11-13, 03-expand option B)

    /// One line per waiting conversation: owner items first, oldest item first, then the blocked
    /// tool calls by how long they have waited — so the first line is the one the folded bar names.
    func testEntriesListEveryConversationInTheBarsOwnOrder() {
        let blockedNew = session("s-new", approvals: 1, agentID: "dev", agentName: "orbit-prod",
                                 title: "Rebuild the report", lastTurnAt: "2026-09-13T11:00:00Z")
        let blockedOld = session("s-old", approvals: 1, agentID: "dev", agentName: "orbit-prod",
                                 title: "Ship the release", lastTurnAt: "2026-09-13T07:00:00Z")
        let newer = coordinator("c1", project: "Newer project",
                                items: [ownerItem(.coordinatorQuestion, since: "2026-09-13T12:00:00Z", id: "new")])
        let older = coordinator("c2", project: "Older project",
                                items: [ownerItem(.promotionApproval, since: "2026-09-13T08:00:00Z", id: "old")])
        let waiting = [blockedNew, newer, blockedOld, older]
        let entries = NeedsYouLogic.entries(waiting: waiting)
        XCTAssertEqual(entries.map(\.target.id), ["c2", "c1", "s-old", "s-new"])
        XCTAssertEqual(entries.map(\.text), ["Approve merge to main", "Question from coordinator",
                                             "orbit-prod needs you", "orbit-prod needs you"])
        XCTAssertEqual(entries.map(\.detail), ["Older project", "Newer project",
                                               "Ship the release", "Rebuild the report"])
        XCTAssertEqual(entries.map(\.ownerItem?.itemId), ["old", "new", nil, nil])
        XCTAssertEqual(entries.map(\.more), [0, 0, 0, 0], "each line is one conversation")
        let banner = NeedsYouLogic.banner(waiting: waiting)
        XCTAssertEqual(entries.first?.target.id, banner?.target.id, "the folded bar names the first line")
        XCTAssertEqual(entries.first?.ownerItem?.itemId, banner?.ownerItem?.itemId)
    }

    /// Several blocked tool calls fold to "3 sessions need you"; unfolded, each names itself.
    func testEntriesNameEachBlockedSession() {
        let a = session("a", approvals: 1, agentID: "a", agentName: "A", title: "First",
                        lastTurnAt: "2026-08-14T09:00:00.000Z")
        let b = session("b", approvals: 1, agentID: "b", agentName: "B", title: "Second",
                        lastTurnAt: "2026-08-14T08:00:00.000Z")
        let entries = NeedsYouLogic.entries(waiting: [a, b])
        XCTAssertEqual(entries.map(\.text), ["B needs you", "A needs you"])
        XCTAssertEqual(entries.map(\.since), ["2026-08-14T08:00:00.000Z", "2026-08-14T09:00:00.000Z"])
        XCTAssertEqual(NeedsYouLogic.banner(waiting: [a, b])?.target.id, entries.first?.target.id)
    }

    /// The conversation on screen is left out, as it is from the folded bar's count.
    func testEntriesExcludeTheFocusedSession() {
        let a = session("a", approvals: 1, agentID: "a", agentName: "A")
        let b = session("b", approvals: 1, agentID: "b", agentName: "B")
        XCTAssertEqual(NeedsYouLogic.entries(waiting: [a, b], excluding: "a").map(\.target.id), ["b"])
        XCTAssertTrue(NeedsYouLogic.entries(waiting: []).isEmpty)
    }

    /// A kind a later control plane invents is counted (the server counted it) but not named: the
    /// bar falls through to the wording it has always had rather than saying half a sentence.
    func testAnUnknownKindDoesNotNameTheBar() {
        let unknown = coordinator("c1", project: "Integration line",
                                  items: [ownerItem(.unknown, since: "2026-09-13T10:00:00Z")])
        let banner = NeedsYouLogic.banner(waiting: SessionGrouping.group([unknown]).needsYou)
        XCTAssertEqual(banner?.text, "orbit needs you")
        XCTAssertEqual(banner?.detail, "Project coordinator")
        XCTAssertEqual(banner?.glyph, .hand)
        XCTAssertNil(banner?.ownerItem)
    }

    /// The row decodes what the server sends, `ownerItems` included — the whole banner is derived
    /// from it, so a key that did not arrive would make every case above test only the fixture.
    func testOwnerItemsDecodeFromASessionRow() throws {
        let json = """
        {"id":"c1","status":"RUNNING","pendingApprovals":2,"projectTitle":"Integration line",
         "ownerItems":[{"itemId":"i1","kind":"PROMOTION_APPROVAL","title":"Merge 3 tasks into main?",
                        "since":"2026-09-13T10:00:00Z"},
                       {"itemId":"i2","kind":"WHAT_IS_THIS","title":"From a later server",
                        "since":"2026-09-13T11:00:00Z"}]}
        """
        let row = try JSONDecoder().decode(Session.self, from: Data(json.utf8))
        XCTAssertEqual(row.ownerItems?.count, 2)
        XCTAssertEqual(row.ownerItems?.first?.kind, .promotionApproval)
        XCTAssertEqual(row.ownerItems?.first?.title, "Merge 3 tasks into main?")
        // The unknown kind decodes rather than failing the row it arrived on.
        XCTAssertEqual(row.ownerItems?.last?.kind, .unknown)
        XCTAssertEqual(NeedsYouLogic.banner(waiting: [row])?.text, "Approve merge to main")
        XCTAssertEqual(NeedsYouLogic.banner(waiting: [row])?.detail, "Integration line")
    }

    /// A merge approval names the branch it asks to merge into: the item's project's main branch, as
    /// `GET /sessions` and `session.updated` carry it (`ownerItems[].mainBranch`) — and main for an
    /// item that names none (no repository bound, or an older server).
    func testAMergeApprovalNamesTheProjectsMainBranch() throws {
        let json = """
        {"id":"c1","status":"RUNNING","pendingApprovals":1,"projectTitle":"Payments",
         "ownerItems":[{"itemId":"i1","kind":"PROMOTION_APPROVAL","title":"Merge 3 tasks into master?",
                        "since":"2026-09-13T10:00:00Z","mainBranch":"master"}]}
        """
        let row = try JSONDecoder().decode(Session.self, from: Data(json.utf8))
        XCTAssertEqual(row.ownerItems?.first?.mainBranch, "master")
        XCTAssertEqual(NeedsYouLogic.banner(waiting: [row])?.text, "Approve merge to master")
        XCTAssertEqual(NeedsYouLogic.banner(waiting: [row])?.detail, "Payments")
        XCTAssertEqual(NeedsYouLogic.oldestItemWord(row.ownerItems), "Approve merge to master")

        let unbound = try JSONDecoder().decode(Session.self, from: Data(
            json.replacingOccurrences(of: #""mainBranch":"master""#, with: #""mainBranch":null"#).utf8))
        XCTAssertNil(unbound.ownerItems?.first?.mainBranch)
        XCTAssertEqual(NeedsYouLogic.banner(waiting: [unbound])?.text, "Approve merge to main")
        // A branch this build cannot read costs the branch, never the row it arrived on.
        let garbled = try JSONDecoder().decode(Session.self, from: Data(
            json.replacingOccurrences(of: #""mainBranch":"master""#, with: #""mainBranch":7"#).utf8))
        XCTAssertEqual(garbled.ownerItems?.first?.kind, .promotionApproval)
        XCTAssertEqual(NeedsYouLogic.banner(waiting: [garbled])?.text, "Approve merge to main")
    }

    // MARK: noticed once (the owner, 2026-11-15, docs/mocks/needs-you-capsule/12-once)

    /// A conversation that starts waiting is noticed once, by name and by what it waits on; the same
    /// wait is not noticed again, a new wait in the same conversation is, and the one on screen never.
    func testAWaitIsNoticedOnceByNameAndWhat() throws {
        let a = session("a", approvals: 1, agentName: "orbit-develop", title: "Android 自动更新报错",
                        lastTurnAt: "2026-11-15T01:00:00Z")
        let b = session("b", approvals: 1, agentName: "orbit-op", title: "Orbit 接入 Ollama",
                        lastTurnAt: "2026-11-15T02:00:00Z")
        let seen = Set([a].map(NeedsYouLogic.waitKey))
        let fresh = NeedsYouLogic.newlyWaiting([a, b], seen: seen)
        XCTAssertEqual(fresh.compactMap(\.target?.id), ["b"], "only what was not waiting before")
        let notice = try XCTUnwrap(fresh.first)
        XCTAssertEqual(notice.title, "Orbit 接入 Ollama")
        XCTAssertEqual(notice.line, "Needs your reply · orbit-op")
        XCTAssertEqual(notice.glyph, .hand)

        let bothSeen = Set([a, b].map(NeedsYouLogic.waitKey))
        XCTAssertTrue(NeedsYouLogic.newlyWaiting([a, b], seen: bothSeen).isEmpty, "the same wait, not again")
        let bAgain = session("b", approvals: 1, agentName: "orbit-op", title: "Orbit 接入 Ollama",
                             lastTurnAt: "2026-11-15T03:00:00Z")
        XCTAssertEqual(NeedsYouLogic.newlyWaiting([a, bAgain], seen: bothSeen).compactMap(\.target?.id), ["b"],
                       "stopping again is a new wait")
        XCTAssertTrue(NeedsYouLogic.newlyWaiting([a, b], seen: seen, excluding: "b").isEmpty,
                      "the conversation on screen has its own card in front of the reader")
    }

    /// A conversation is announced the first time it waits and never again (the owner, 2026-12-03,
    /// over a "Needs your reply" toast that came back for every approval of one conversation): its
    /// next approval is a new wait, but not news; another conversation still is.
    func testAConversationIsAnnouncedOnlyTheFirstTime() {
        let first = session("m", approvals: 1, agentName: "Claude-Vivien", title: "MacOS native parity",
                            lastTurnAt: "2026-12-03T02:40:00Z")
        let next = session("m", approvals: 1, agentName: "Claude-Vivien", title: "MacOS native parity",
                           lastTurnAt: "2026-12-03T02:41:00Z")
        let other = session("o", approvals: 1, agentName: "Claude-Vivien", title: "CDD14",
                            lastTurnAt: "2026-12-03T02:41:00Z")
        let seen = Set([first].map(NeedsYouLogic.waitKey))
        XCTAssertEqual(NeedsYouLogic.newlyWaiting([next], seen: seen).compactMap(\.target?.id), ["m"],
                       "without the record of what was announced, the next approval is noticed")
        XCTAssertEqual(NeedsYouLogic.newlyWaiting([next, other], seen: seen, announced: ["m"])
                        .compactMap(\.target?.id), ["o"], "an announced conversation is not noticed again")
    }

    /// An owner request stops no turn, so the conversation keeps taking turns while it waits: each
    /// one is the same wait, not a new notice, and the notice says the row's own words — with no
    /// request listed beside the row, the long-standing approval word, never "Waiting on you"
    /// (docs/mocks/waiting-on-you-removal).
    func testAnOwnerRequestIsNoticedOnceWhateverTurnsFollow() throws {
        func filed(_ lastTurnAt: String) -> Session {
            Session(id: "t", title: "Task: Walkthrough", status: .awaitingInput, agentId: "w",
                    assignedRunnerId: nil, pendingApprovals: 1, waitingKind: .ownerRequest,
                    branch: nil, updatedAt: nil,
                    agent: SessionAgentRef(id: "w", name: "orbit-develop", provider: nil, model: nil, effort: nil),
                    lastTurnAt: lastTurnAt)
        }
        let notice = try XCTUnwrap(NeedsYouLogic.newlyWaiting([filed("2026-11-17T22:36:15Z")], seen: []).first)
        XCTAssertEqual(notice.line, "Waiting for approval · orbit-develop")
        let seen = Set([filed("2026-11-17T22:36:15Z")].map(NeedsYouLogic.waitKey))
        XCTAssertTrue(NeedsYouLogic.newlyWaiting([filed("2026-11-17T22:52:34Z")], seen: seen).isEmpty,
                      "a later turn of the same conversation is the same wait")
    }

    /// Any wait the server names says the row's own words, never the tool call's "Needs your reply".
    func testANamedWaitIsNoticedInTheRowsWords() throws {
        let confirming = Session(id: "c", title: "Task: Ship it", status: .awaitingInput, agentId: "w",
                                 assignedRunnerId: nil, pendingApprovals: 1, waitingKind: .ownerConfirmation,
                                 branch: nil, updatedAt: nil,
                                 agent: SessionAgentRef(id: "w", name: "orbit-develop", provider: nil, model: nil, effort: nil),
                                 lastTurnAt: "2026-11-18T01:00:00Z")
        let notice = try XCTUnwrap(NeedsYouLogic.newlyWaiting([confirming], seen: []).first)
        XCTAssertEqual(notice.line, "Waiting for your confirmation · orbit-develop")
    }

    // MARK: here (the owner, 2026-11-15, docs/mocks/needs-you-capsule/07-console-one-capsule)

    /// The conversation's own capsule: its cards first, in their words and direction; its approvals
    /// after them, at its tail — so alone they say "below" and press to the approval's row.
    func testTheConversationsOwnCapsuleCountsItsCardsAndItsApprovals() throws {
        let alone = try XCTUnwrap(NeedsYouLogic.here(rows: [], approvalIDs: ["a1"], side: nil))
        XCTAssertEqual(alone.text, "1 waiting below")
        XCTAssertEqual(alone.rowID, "approval-a1")
        XCTAssertEqual(alone.side, .below)
        XCTAssertEqual(alone.glyph, .hand)

        let both = try XCTUnwrap(NeedsYouLogic.here(rows: [questionRow("q1")], approvalIDs: ["a1"], side: .above))
        XCTAssertEqual(both.text, "2 waiting above")
        XCTAssertEqual(both.rowID, "q1", "the oldest card first, then the tail")
        XCTAssertEqual(both.glyph, .question)

        XCTAssertEqual(NeedsYouLogic.here(rows: [questionRow("q1")], approvalIDs: [], side: .below)?.text,
                       "1 open question below", "no approval: the words the bar always had")
        XCTAssertNil(NeedsYouLogic.here(rows: [], approvalIDs: [], side: .below))
    }

    /// A landing card waiting for Merge into main is found like an approval: counted, pressed to,
    /// and marked with the merge's glyph.
    func testALandingCardWaitingOnTheOwnerLeadsWithTheMergeMark() throws {
        let landing = BelowRow(rowID: "toolu_land", isQuestion: false, glyph: .merge)
        let alone = try XCTUnwrap(NeedsYouLogic.here(rows: [landing], approvalIDs: [], side: .above))
        XCTAssertEqual(alone.text, "1 waiting above")
        XCTAssertEqual(alone.rowID, "toolu_land")
        XCTAssertEqual(alone.glyph, .merge)

        let after = try XCTUnwrap(NeedsYouLogic.here(rows: [questionRow("q1"), landing], approvalIDs: [], side: .below))
        XCTAssertEqual(after.text, "2 waiting below")
        XCTAssertEqual(after.glyph, .question, "the first row's mark")
    }

    // MARK: an approval that came in after the reader left the workspace (the owner, 2026-12-16)

    func testFirstVisitOpensAnyWaitingApprovalOfThatWorkspace() {
        let waiting = [session("other", approvals: 1, agentID: "elsewhere"), session("p118", approvals: 1, agentID: "ceph")]
        XCTAssertEqual(NeedsYouLogic.arrivedSinceLeft(waiting, agentID: "ceph", seen: nil)?.id, "p118")
    }

    func testAnApprovalAlreadyWaitingWhenTheReaderLeftOpensNothing() {
        let waiting = [session("p118", approvals: 1, agentID: "ceph")]
        let seen = NeedsYouLogic.seenApprovals(waiting, agentID: "ceph")
        XCTAssertNil(NeedsYouLogic.arrivedSinceLeft(waiting, agentID: "ceph", seen: seen))
    }

    func testOpensTheOneThatCameInPassingOverTheOneSeen() {
        let seen = NeedsYouLogic.seenApprovals([session("p118", approvals: 1, agentID: "ceph")], agentID: "ceph")
        let waiting = [session("p118", approvals: 1, agentID: "ceph"), session("fresh", approvals: 1, agentID: "ceph")]
        XCTAssertEqual(NeedsYouLogic.arrivedSinceLeft(waiting, agentID: "ceph", seen: seen)?.id, "fresh")
    }

    func testASecondApprovalOnASeenConversationCounts() {
        let seen = NeedsYouLogic.seenApprovals([session("p118", approvals: 1, agentID: "ceph")], agentID: "ceph")
        let waiting = [session("p118", approvals: 2, agentID: "ceph")]
        XCTAssertEqual(NeedsYouLogic.arrivedSinceLeft(waiting, agentID: "ceph", seen: seen)?.id, "p118")
    }

    func testANewOwnerItemOnASeenConversationCounts() {
        let before = coordinator("c", project: "Ceph", items: [ownerItem(.promotionApproval, since: "2026-12-16T01:00:00Z", id: "a")])
        let after = coordinator("c", project: "Ceph", items: [ownerItem(.promotionApproval, since: "2026-12-16T02:00:00Z", id: "b")])
        let seen = NeedsYouLogic.seenApprovals([before], agentID: "orbit")
        XCTAssertEqual(NeedsYouLogic.arrivedSinceLeft([after], agentID: "orbit", seen: seen)?.id, "c")
    }

    // MARK: row-indexed waiting capsule, .here on-screen detection, and moment tie-breaking

    func testHereSideDropsDirectionWordAndPreservesHereForApprovals() throws {
        let onScreenQuestion = try XCTUnwrap(NeedsYouLogic.below(rows: [questionRow("q1")], side: .here))
        XCTAssertEqual(onScreenQuestion.text, "1 open question")
        XCTAssertEqual(onScreenQuestion.side, .here)

        let onScreenException = try XCTUnwrap(NeedsYouLogic.below(rows: [exceptionRow("e1")], side: .here))
        XCTAssertEqual(onScreenException.text, "1 waiting")
        XCTAssertEqual(onScreenException.side, .here)

        let approvalHere = try XCTUnwrap(NeedsYouLogic.here(rows: [], approvalIDs: ["a1"], side: .here))
        XCTAssertEqual(approvalHere.text, "1 waiting")
        XCTAssertEqual(approvalHere.side, .here)
        XCTAssertEqual(approvalHere.glyph, .hand)
    }

    func testIsRowOnScreenMatchesWeb48ptOrHalfHeightThreshold() {
        // Tall row (200pt): needs at least 48pt visible inside [100, 700].
        XCTAssertFalse(NeedsYouLogic.isRowOnScreen(minY: -53, maxY: 147, viewportMinY: 100, viewportMaxY: 700),
                       "47pt showing is below 48pt threshold")
        XCTAssertTrue(NeedsYouLogic.isRowOnScreen(minY: -52, maxY: 148, viewportMinY: 100, viewportMaxY: 700),
                      "48pt showing meets 48pt threshold")
        // Short row (60pt): needs at least half its height (30pt).
        XCTAssertFalse(NeedsYouLogic.isRowOnScreen(minY: 671, maxY: 731, viewportMinY: 100, viewportMaxY: 700),
                       "29pt showing is below half of 60pt")
        XCTAssertTrue(NeedsYouLogic.isRowOnScreen(minY: 670, maxY: 730, viewportMinY: 100, viewportMaxY: 700),
                      "30pt showing meets half of 60pt")
        // Row spanning entire viewport is on screen; zero-height / off-screen rows are not.
        XCTAssertTrue(NeedsYouLogic.isRowOnScreen(minY: 0, maxY: 1200, viewportMinY: 100, viewportMaxY: 700))
        XCTAssertFalse(NeedsYouLogic.isRowOnScreen(minY: 200, maxY: 200, viewportMinY: 100, viewportMaxY: 700))
        XCTAssertFalse(NeedsYouLogic.isRowOnScreen(minY: 800, maxY: 900, viewportMinY: 100, viewportMaxY: 700))
        XCTAssertFalse(NeedsYouLogic.isRowOnScreen(minY: 200, maxY: 300, viewportMinY: 100, viewportMaxY: 100))
    }

    func testSideUsesAssembledRowIndicesAndOnScreenVisibility() {
        // Row 0 is a `.beforeWindow` card at head on page 1; followed by items, a `.steps` row,
        // an inline decision card, a `.recap` row, and a tail `.approval` row.
        let rowIDs = ["open-item-head", "i1", "steps-1", "open-item-mid", "session-recap", "approval-a1"]

        // Viewing the top of page 1: `.beforeWindow` card is ON SCREEN (`.here`), NOT `-1 < 0` (`.above`).
        XCTAssertEqual(NeedsYouLogic.side(ofRow: "open-item-head", rowIDs: rowIDs,
                                          topVisibleRowID: "i1", onScreenRowIDs: ["open-item-head", "i1"]),
                       .here)
        // Scrolled down onto a non-`.item` row (`steps-1`): head card is `.above`, mid card is `.below`.
        XCTAssertEqual(NeedsYouLogic.side(ofRow: "open-item-head", rowIDs: rowIDs,
                                          topVisibleRowID: "steps-1", onScreenRowIDs: ["steps-1"]),
                       .above)
        XCTAssertEqual(NeedsYouLogic.side(ofRow: "open-item-mid", rowIDs: rowIDs,
                                          topVisibleRowID: "steps-1", onScreenRowIDs: ["steps-1"]),
                       .below)
        // Barely peeking at top (straddles top, not in onScreenRowIDs, before first on-screen row): `.above`.
        XCTAssertEqual(NeedsYouLogic.side(ofRow: "open-item-mid", rowIDs: rowIDs,
                                          topVisibleRowID: "open-item-mid", onScreenRowIDs: ["session-recap"]),
                       .above)
        // Barely peeking at bottom (not in onScreenRowIDs, after first on-screen row): `.below`.
        XCTAssertEqual(NeedsYouLogic.side(ofRow: "approval-a1", rowIDs: rowIDs,
                                          topVisibleRowID: "steps-1", onScreenRowIDs: ["steps-1", "open-item-mid"]),
                       .below)
        // Approval on screen: `.here`.
        XCTAssertEqual(NeedsYouLogic.side(ofRow: "approval-a1", rowIDs: rowIDs,
                                          topVisibleRowID: "session-recap", onScreenRowIDs: ["session-recap", "approval-a1"]),
                       .here)
        // Unrendered row or unmeasured viewport: nil.
        XCTAssertNil(NeedsYouLogic.side(ofRow: "unrendered-before-convo", rowIDs: rowIDs,
                                        topVisibleRowID: "i1", onScreenRowIDs: ["i1"]))
        XCTAssertNil(NeedsYouLogic.side(ofRow: "open-item-mid", rowIDs: rowIDs,
                                        topVisibleRowID: nil, onScreenRowIDs: []))
    }

    func testOrderBelowRowsOmitsUnrenderedAndTieBreaksByMomentBeforeOffset() {
        let t1 = ThinkingSummary.date("2026-09-22T09:10:00.000Z")
        let t2 = ThinkingSummary.date("2026-09-22T09:20:00.000Z")
        let candidates: [BelowRowCandidate] = [
            BelowRowCandidate(row: exceptionRow("unrendered-old"), moment: t1),
            BelowRowCandidate(row: exceptionRow("tail-card"), moment: t2),
            BelowRowCandidate(row: exceptionRow("tie-later"), moment: t2),
            BelowRowCandidate(row: exceptionRow("tie-earlier"), moment: t1),
            BelowRowCandidate(row: questionRow("tie-undated-1"), moment: nil),
            BelowRowCandidate(row: questionRow("tie-undated-2"), moment: nil),
            BelowRowCandidate(row: exceptionRow("head-card"), moment: t1),
        ]
        // `tie-later`, `tie-earlier`, `tie-undated-1`, `tie-undated-2` share index 2 to verify
        // moment-before-offset tie-breaking; `unrendered-old` is absent and must be omitted.
        let rowIndices: [String: Int] = [
            "head-card": 0,
            "tie-later": 2,
            "tie-earlier": 2,
            "tie-undated-1": 2,
            "tie-undated-2": 2,
            "tail-card": 5,
        ]
        let ordered = NeedsYouLogic.orderBelowRows(candidates, rowIndices: rowIndices)
        XCTAssertEqual(ordered.map(\.rowID),
                       ["head-card", "tie-earlier", "tie-later", "tie-undated-1", "tie-undated-2", "tail-card"])
    }
}
