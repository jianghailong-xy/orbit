import Foundation
import XCTest
@testable import OrbitKit

private let me = "019cd000-0000-7000-8000-000000000001", mei = "019cd000-0000-7000-8000-000000000002"
private let viv = "019cd000-0000-7000-8000-000000000003", gone = "019cd000-0000-7000-8000-0000000000ff"
private let at = "2026-12-12T02:23:00.000Z"

/// Every record that names the person who decided, as each reader meets it (web's `decidedBy.test.tsx`): the one who
/// decided reads "you", and everybody else in the team, the person responsible for the work included, reads that
/// person's name. A personal account has one person, so its reader always reads "you".
final class DecidedByTests: XCTestCase {
    private typealias Reader = TeamAccounts.Reader

    private struct Record {
        let name: String, line: (Reader?) throws -> String?, mine: String, theirs: String
        init(_ name: String, _ line: @escaping (Reader?) throws -> String?, _ mine: String, _ theirs: String) {
            (self.name, self.line, self.mine, self.theirs) = (name, line, mine, theirs)
        }
    }

    private func reader(_ id: String, known: Bool = true) -> Reader {
        Reader(userID: id, teamName: "Acme", members: known ? AccountMembers(
            members: [AccountMember(userId: me, role: .admin, name: "Hailong"),
                      AccountMember(userId: mei, role: .member, name: "Mei"),
                      AccountMember(userId: viv, role: .member, name: "Viv")]) : nil)
    }

    /// As the server sends it: `$ME` and `$AT` stand for the one who decided and when.
    private func read<T: Decodable>(_ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(
            json.replacingOccurrences(of: "$ME", with: me).replacingOccurrences(of: "$AT", with: at).utf8))
    }
    private func value(_ json: String) throws -> JSONValue { try read(json) }

    private func request(_ kind: OwnerRequestKind, _ state: OwnerRequestState = .done) -> OwnerRequest {
        OwnerRequest(id: "r1", kind: kind, state: state, title: "t", why: "", askedBySessionId: "s1",
                     resolvedAt: at, resolvedByUserId: me, createdAt: at)
    }
    private func question(_ resolution: String, answer: String = "null") throws -> ProjectClosedQuestion {
        try read(#"""
        {"itemId":"i1","askedAt":"$AT","resolution":"\#(resolution)","resolvedBy":"USER","resolvedAt":"$AT","resolvedByUserId":"$ME",
         "question":{"question":"Day or night?","options":[],"recommendedOption":null,"blocksTaskIds":[],"ifUnanswered":null},
         "answer":\#(answer),"delivery":null,"withdrawReason":null}
        """#)
    }
    private func started() -> RecordedStandardSetConfirmation {
        RecordedStandardSetConfirmation(criteriaDigest: "d", criteriaMaterial: [], confirmedAt: at, confirmedById: me)
    }
    private func start(_ by: String) throws -> ProjectStarted {
        try read(#"{"by":"\#(by)","projectId":"p","projectTitle":"t","criteriaCount":3,"held":[],"differsFromRequest":[],"confirmedById":"$ME"}"#)
    }
    private func standing(_ state: String) throws -> CriterionConfirmationStanding {
        try read(#"""
        {"state":"\#(state)","current":{"confirmerKind":"OWNER","outcome":"CONFIRMED","revision":1,"at":"$AT","decidedById":"$ME"}}
        """#)
    }
    private func subject() -> ProjectDoneSubject {
        ProjectDoneSubject(title: "Share", status: "DONE", doneBy: .owner, doneAt: at, doneById: me)
    }
    private func evidence(_ decision: String) throws -> TaskEvidenceRevision {
        try read(#"""
        {"revision":"2","submittedAt":"$AT","evidence":null,
         "decision":{"decision":"\#(decision)","note":null,"decidedAt":"$AT","decidedByType":"USER","decidedById":"$ME"}}
        """#)
    }
    private func activity(_ decision: String) throws -> TaskActivityItem {
        let row = try evidence(decision)
        return .evidenceDecided(revision: row.revision, accepted: decision == "CONFIRM", byOwner: true, at: at,
                                decidedById: row.decision?.decidedById)
    }
    private func confirmed(_ decision: String) throws -> RecordedOwnerDecision {
        try read(#"{"id":"d","decision":"\#(decision)","note":null,"decidedAt":"$AT","decidedByType":"USER","decidedById":"$ME"}"#)
    }
    private func settled(_ decision: String) throws -> SettledCriteriaDecision {
        try read(#"{"intentId":"i","decision":"\#(decision)","decidedAt":"$AT","decidedById":"$ME","baseSeal":"a","resultingSeal":"b"}"#)
    }
    private func crossed(_ states: [String], reader: Reader?) throws -> String? {
        let rows: [ProjectCrossing] = try states.enumerated().map { at, state in
            try read(#"{"id":"h\#(at)","fromProjectId":"p2","toProjectId":"p1","kind":"MOVE_TASK","crossingKey":"k","state":"\#(state)","title":"Billing","requestedAt":"2026-12-01T00:00:00.000Z","decidedAt":"$AT","decidedByUserId":"$ME"}"#)
        }
        let batch = try XCTUnwrap(CrossingBatches.batches(rows, projectID: "p1").first)
        return CrossingBatches.receiptLine(CrossingBatches.standing(batch, sawLive: false, pressedAt: nil), by: reader?.decidedBy(batch.decidedBy))
    }
    private func merged() throws -> ProjectPromotionView {
        ProjectPromotionView(promotionId: "m1", state: .merged, sourceRef: "project/share", sourceSha: "a", upstreamRef: "main",
                             taskIds: ["t1"], checks: [], merged: try read(#"{"sha":"324cf0031a","at":"$AT","byUserId":"$ME"}"#))
    }
    private func change(_ json: String) throws -> WikiTimelineItem {
        try read(#"{"opId":"o","authorUserId":"$ME",\#(json)}"#)
    }

    /// The record, what draws it, what the one who decided reads, what everybody else in the team reads.
    private func records() throws -> [Record] {
        let when: (String?) -> String = { _ in "today" }
        let landing: ProjectIntegrationView = try read(#"""
        {"inFlightJobs":[{"jobId":"j1","kind":"LAND_ONTO_MAIN","state":"QUEUED","generation":2,"startedAt":"$AT","queuedAt":"$AT",
          "retriedBy":"OWNER","retryRequestedByUserId":"$ME"}]}
        """#)
        let schedule: ScheduleChangeRecord = try read(#"""
        {"scheduleId":"s","title":"Nightly","revision":2,"changedBy":"SESSION","allowedByUserId":"$ME","before":null,"after":{},"createdAt":"$AT"}
        """#)
        let wider = { (runs: Int) throws -> [String: JSONValue] in
            ["envelope": try self.value(#"{"workspaceId":"w","accessLevel":"FULL","runsPerWeek":\#(runs)}"#)]
        }
        let plan: WikiPlanVersion = try read(#"{"id":"v","version":2,"status":"confirmed","origin":"owner","confirmedAt":"$AT","confirmedByUserId":"$ME"}"#)
        let version: WikiPlanVersionSummary = try read(#"{"id":"v","version":2,"status":"confirmed","confirmedAt":"$AT","createdAt":"$AT","confirmedByUserId":"$ME"}"#)
        let sentBack = try XCTUnwrap(EvidenceSendBackCard.parseCard(try value(
            #"{"decisionId":"d","taskId":"t1","title":"Billing","revision":"2","note":"More.","by":"OWNER","decidedById":"$ME"}"#)))
        let asked = try XCTUnwrap(RunQuestionCard.parseCard(try value(#"""
        {"requestId":"q","taskId":"t1","taskTitle":"Billing","runSessionId":"s","replyBy":"$AT","state":"OWNER_ANSWERED",
         "approvalStatus":"ALLOWED","questions":[{"question":"Day or night?","options":[]}],"answeredBy":"OWNER","decidedById":"$ME"}
        """#)))
        let told = try XCTUnwrap(ConfirmationAnswersCard.parseCard(try value(
            #"{"decisionId":"d","taskId":"t1","title":"Billing","decidedAt":"$AT","decidedById":"$ME","answers":[]}"#)))
        let evidenceReceipt: RecordedEvidenceDecision = try read(#"""
        {"taskId":"t1","title":"Billing","projectId":"p1","evidenceRevision":"2","decision":"CONFIRM","note":null,"decidedAt":"$AT",
         "decidedByType":"USER","decidedById":"$ME"}
        """#)
        let met: ProjectDoneCriterion = .init(definitionId: "c1", satisfied: true, satisfiedBy: .confirmation, confirmation: try standing("CONFIRMED"))
        let movedOut: CriterionMovedOut = try read(#"""
        {"criterionKey":"c1","definitionId":"c1","ordinal":1,"text":"It lands","toProjectId":"p2","toProjectTitle":"Next","movedAt":"$AT","movedByUserId":"$ME"}
        """#)
        let movedFrom: CriterionMovedFrom = try read(#"{"fromProjectId":"p1","fromProjectTitle":"Share","movedAt":"$AT","movedByUserId":"$ME"}"#)
        let blocker: ProjectBlocker = try read(#"{"id":"b","kind":"K","resolvedBy":"USER","resolvedByUserId":"$ME","resolutionNote":"Key added","resolvedAt":"$AT"}"#)
        let candidate: ProjectLandingCandidate = try read(#"{"id":"c","state":"DECLINED","decidedById":"$ME"}"#)
        let decline: ProjectDoneRequestDecline = try read(#"{"note":"One is open.","declinedAt":"$AT","decidedByUserId":"$ME"}"#)
        let project: ProjectSummary = try read(#"{"id":"p","title":"Share","status":"DONE","doneBy":"OWNER","doneById":"$ME","acceptedGaps":[]}"#)
        let document: ProjectDocument = try read(#"{"id":"p","title":"Share","status":"DONE","doneBy":"OWNER","doneById":"$ME","acceptedGaps":[]}"#)
        let criteria: ProjectCriteriaDocument = try read(#"{"id":"p","title":"Share","status":"DONE","doneBy":"OWNER","doneById":"$ME"}"#)
        let draft: WikiChatDraftView = try read(#"""
        {"id":"D1","sessionId":"S1","kind":"entry","state":"applied","label":"Add decision","ops":[],"rewrites":[],"decision":"applied",
         "undoable":false,"rewrite":null,"decidedById":"$ME"}
        """#)
        let words = ProjectDone.Words(OrbitL10n(.en))
        return [
            Record("an owner request", { OwnerRequests.byLine(self.request(.confirm), reader: $0) }, "by you", "by Hailong"),
            Record("a reopen card, reopened", { OwnerRequests.endedBy(self.request(.projectReopen), reader: $0) }, "by you", "by Hailong"),
            Record("a reopen card, declined", { OwnerRequests.endedBy(self.request(.projectReopen, .declined), reader: $0) }, "by you", "by Hailong"),
            Record("a settings card, saved", { OwnerRequests.endedBy(self.request(.settingsChange), reader: $0) }, "by you", "by Hailong"),
            Record("a settings card, declined", { OwnerRequests.endedBy(self.request(.settingsChange, .declined), reader: $0) }, "by you", "by Hailong"),
            Record("a coordinator's question, answered", { CoordinatorQuestions.footerLine(try self.question("ANSWERED"), reader: $0) },
             "Answered by you", "Answered by Hailong"),
            Record("a coordinator's question, withdrawn", { CoordinatorQuestions.footerLine(try self.question("WITHDRAWN"), reader: $0) },
             "Withdrawn by you", "Withdrawn by Hailong"),
            Record("a withdrawn question's card", { CoordinatorQuestions.withdrewLine(try self.question("WITHDRAWN"), reader: $0) },
             "You", "by Hailong"),
            Record("an answer's words", { CoordinatorQuestions.answerLabel(try self.question("ANSWERED"), reader: $0) }, "Your answer", "Hailong"),
            Record("an answer's note", { CoordinatorQuestions.noteLabel(try self.question("ANSWERED"), reader: $0) }, "Your note", "Hailong"),
            Record("a project started", { AcceptanceConfirmations.confirmedLine(self.started(), reader: $0) }, "You started", "Project started by Hailong"),
            Record("new criteria confirmed", { AcceptanceConfirmations.receiptLine(self.started(), reader: $0) }, "You confirmed", "by Hailong"),
            Record("a confirmation's stamp", { AcceptanceConfirmations.receiptStamp("10:23", confirmedById: me, reader: $0) }, "by you", "by Hailong"),
            Record("a confirmed criterion moved since", { AcceptanceConfirmations.receiptMovedNote([2], by: $0?.decidedBy(me)) }, "you", "Hailong"),
            Record("a start, in the coordinator's chat", { ProjectStartedCard.startedBy(try self.start("CONFIRMATION"), reader: $0) },
             "by you", "Started by Hailong"),
            Record("the automatic switch", { ProjectStartedCard.startedBy(try self.start("SWITCH"), reader: $0) }, "by you", "Switched on by Hailong"),
            Record("a criterion confirmed", { ProjectDone.confirmationRow(try self.standing("CONFIRMED"), reader: $0).sentence },
             "by you", "by Hailong"),
            Record("a criterion whose confirmation is stale", { ProjectDone.confirmationRow(try self.standing("STALE"), reader: $0).note }, "You", "Hailong"),
            Record("a criterion's row on the done card", { ProjectDone.criterionRowState(met, reader: $0).text }, "by you", "by Hailong"),
            Record("a criterion's confirmation on the done card", { ProjectDone.confirmationLine(met.confirmation?.current, reader: $0) },
             "by you", "Confirmed by Hailong"),
            Record("a criterion moved here", { ProjectDone.movedByLine(movedFrom.movedAt, movedByUserId: movedFrom.movedByUserId, reader: $0) },
             "by you", "by Hailong"),
            Record("a criterion moved out", { ProjectDone.movedByLine(movedOut.movedAt, movedByUserId: movedOut.movedByUserId, reader: $0) },
             "by you", "by Hailong"),
            Record("a done project's row", { project.doneProvenance(reader: $0) }, "recorded by you", "recorded by Hailong"),
            Record("a done project's page", { ProjectDone.provenance(doneBy: document.doneBy, acceptedGaps: 0, doneById: document.doneById, reader: $0) },
             "recorded by you", "recorded by Hailong"),
            Record("a done project on the sessions page", { ProjectDone.settledBadge(criteria.doneSubject.doneBy, doneById: criteria.doneSubject.doneById, reader: $0) },
             "recorded by you", "recorded by Hailong"),
            Record("a done receipt's line", { ProjectDone.receiptLine(self.subject(), record: nil, reader: $0) }, "You recorded", "Hailong"),
            Record("a done receipt's meta", { ProjectDone.receiptMeta(self.subject(), record: nil, reader: $0) }, "by you", "by Hailong"),
            Record("a done receipt's gaps", { words.seeWhatAccepted(by: ProjectDone.recorder(self.subject(), record: nil, reader: $0)) },
             "you accepted", "accepted"),
            Record("the criteria a done project was read from", { ProjectDone.derivedLine(at, confirmedById: me, reader: $0) }, "you confirmed", "Hailong"),
            Record("the criteria an Orbit check read", {
                ProjectDone.orbitCheckedLine(counts: nil, confirmedAt: at, openItems: 0, running: 0, confirmedById: me, reader: $0)
            }, "by you", "by Hailong"),
            Record("a done request declined", { words.declineHeading(by: $0?.decidedBy(decline.decidedByUserId)) }, "You ", "by Hailong"),
            Record("a blocker resolved", { ProjectPage.blockerResolution(blocker, reader: $0) }, "by you", "Resolved by Hailong"),
            Record("a landing declined", { OwnerReviewLanding.declinedTitle(candidate, reader: $0) }, "You declined", "Landing declined by Hailong"),
            Record("a merge into main", { PromotionCards.mergedLine(try self.merged(), reader: $0) }, "by you", "by Hailong"),
            Record("a merge's review rows", { reader in "\(PromotionReviewRows.rows(try self.merged(), reader: reader))" }, "by you", "by Hailong"),
            Record("a merge on the timeline", { PromotionCards.timelineDetail(try self.merged(), reader: $0) }, "by you", "by Hailong"),
            Record("a landing retried", { ProjectPage.landingJobLines(landing, reader: $0).first?.detail }, "retried by you", "retried by Hailong"),
            Record("evidence accepted, in the chat", { EvidenceDecisions.receiptMeta(evidenceReceipt, reader: $0) }, "by you", "by Hailong"),
            Record("evidence sent back, in the run's chat", { OrbitTurnCardCopy.sendBackWho(sentBack, reader: $0) }, "you", "Hailong"),
            Record("evidence decided, on the task", { TaskDetailLogic.evidenceDecidedLine(try self.evidence("CONFIRM"), when: when, reader: $0) },
             "by you", "by Hailong"),
            Record("evidence accepted, in the task's record", { TaskDetailLogic.evidenceMeta(try self.evidence("CONFIRM"), when: when, reader: $0) },
             "by you", "accepted by Hailong"),
            Record("evidence sent back, in the task's record", { TaskDetailLogic.evidenceMeta(try self.evidence("SEND_BACK"), when: when, reader: $0) },
             "by you", "sent back by Hailong"),
            Record("evidence accepted, in the task's activity", { TaskDetailLogic.activityText(try self.activity("CONFIRM"), reader: $0) }, "by you", "by Hailong"),
            Record("evidence sent back, in the task's activity", { TaskDetailLogic.activityText(try self.activity("SEND_BACK"), reader: $0) }, "by you", "by Hailong"),
            Record("a run's question answered", { OrbitTurnCardCopy.questionState(asked, reader: $0).text }, "by you", "Answered by Hailong."),
            Record("a change of criteria approved", { CriteriaDecisions.receiptLine(try self.settled("APPROVE"), reader: $0) },
                   "Approved by you at", "Approved by Hailong at"),
            Record("a change of criteria refused", { CriteriaDecisions.receiptLine(try self.settled("REJECT"), reader: $0) },
                   "Refused by you at", "Refused by Hailong at"),
            Record("a request between projects approved", { try self.crossed(["APPLIED"], reader: $0) }, "Approved by you at", "Approved by Hailong at"),
            Record("a request between projects refused", { try self.crossed(["DENIED"], reader: $0) }, "Refused by you at", "Refused by Hailong at"),
            Record("requests answered both ways", { try self.crossed(["APPLIED", "DENIED"], reader: $0) }, "Answered by you at", "Answered by Hailong at"),
            Record("a task confirmed done", { OwnerConfirmations.receiptLine(try self.confirmed("CONFIRM"), time: "10:23", reader: $0) },
             "Confirmed done by you", "Confirmed done by Hailong"),
            Record("a task sent back", { OwnerConfirmations.receiptLine(try self.confirmed("SEND_BACK"), time: "10:23", reader: $0) },
             "Asked for more by you", "Asked for more by Hailong"),
            Record("a confirmation told to the reviewer", {
                OwnerConfirmations.Words(OrbitL10n(.en)).confirmed(by: $0?.decidedBy(told.decidedById))
            }, "You confirmed", "Confirmed by Hailong"),
            Record("the answers told to the reviewer", {
                OwnerConfirmations.Words(OrbitL10n(.en)).answersSentToReviewer(by: $0?.decidedBy(told.decidedById))
            }, "Your answers, sent to this reviewer", "Answers from Hailong, sent to this reviewer"),
            Record("the answers on a task's receipt", { OwnerConfirmations.Words(OrbitL10n(.en)).answers(by: $0?.decidedBy(me)) },
                   "Your answers", "Answers from Hailong"),
            Record("an answer nobody was shown", { OwnerConfirmations.Words(OrbitL10n(.en)).answerNotShown(to: $0?.decidedBy(me)) },
                   "you", "Not shown to Hailong"),
            Record("problems found after a confirmation", { OwnerConfirmations.problemsFoundLine(2, confirmer: $0?.decidedBy(me)) },
             "you confirmed", "after Hailong confirmed"),
            Record("a schedule card allowed", {
                ScheduleDisplay.historyWho(changedBy: schedule.changedBy, before: try wider(1), after: try wider(7),
                                           allowedByUserId: schedule.allowedByUserId, reader: $0).text
            }, "You allowed", "Allowed by Hailong"),
            Record("a wiki entry confirmed", { WikiLogic.changeVerb(try self.change(#""op":"add","decision":"accepted""#), reader: $0) },
             "by you", "Confirmed by Hailong"),
            Record("a wiki entry edited", { WikiLogic.changeVerb(try self.change(#""op":"amend","decision":"edited""#), reader: $0) },
             "by you", "Edited by Hailong"),
            Record("a wiki entry added", { WikiLogic.changeVerb(try self.change(#""op":"add","origin":"owner""#), reader: $0) },
             "by you", "Added by Hailong"),
            Record("a wiki entry amended", { WikiLogic.changeVerb(try self.change(#""op":"amend","origin":"owner""#), reader: $0) },
             "by you", "by Hailong"),
            Record("a wiki draft applied", { WikiChatLogic.cardLook(draft, reader: $0).title }, "by you", "Confirmed by Hailong"),
            Record("a wiki plan in force", { WikiPlanLogic.meta(WikiPlanLogic.fromVersion(plan), job: nil, docs: nil, reader: $0).joined() },
             "by you", "by Hailong"),
            Record("a wiki plan's version", { WikiPlanLogic.versionRows([version], reader: $0).first?.note }, "by you", "confirmed by Hailong"),
        ]
    }

    func testTheOneWhoDecidedReadsYouAndEverybodyElseTheirName() throws {
        for record in try records() {
            let decider = try XCTUnwrap(try record.line(reader(me)), record.name)
            XCTAssertTrue(decider.contains(record.mine), "\(record.name): \(decider)")
            XCTAssertFalse(decider.contains("Hailong"), "\(record.name): \(decider)")
            // The person responsible for the work, then another member: neither pressed it.
            for other in [mei, viv] {
                let said = try XCTUnwrap(try record.line(reader(other)), record.name)
                XCTAssertTrue(said.contains(record.theirs), "\(record.name): \(said)")
                XCTAssertFalse(said.contains(record.mine), "\(record.name): \(said)")
            }
            XCTAssertEqual(try record.line(nil), decider, "\(record.name): a personal account")
        }
    }

    /// The records that keep nobody: no reader in a team can be told it was them, the one who decided included.
    func testARecordThatKeepsNobodyNamesAMemberToEverybodyInATeam() throws {
        let ended: ScheduleChangeRecord = try read(#"""
        {"scheduleId":"s","title":"Nightly","revision":2,"changedBy":"USER","before":null,"after":{"state":"ENDED","endedReason":"USER"},"createdAt":"$AT"}
        """#)
        let rejected: WikiDocViaEntry = try read(#"{"id":"e","title":"Entry","status":"rejected"}"#)
        let restored: WikiDocSectionVersion = try read(#"{"id":"v","reason":{"kind":"restore"},"changed":1,"rows":[]}"#)
        let accepted: WikiPlanVersion = try read(#"{"id":"v","version":2,"status":"draft","origin":"owner","baseVersion":1,"proposalId":"x"}"#)
        let approved = ConditionView(id: "c", text: "Disk", command: "df", compare: .init(op: "GT", value: 90))
        let kept: [Record] = [
            Record("a schedule changed by hand", { ScheduleDisplay.historyWho(changedBy: "USER", before: nil, after: nil, reader: $0).text }, "You", "A member"),
            Record("a schedule ended by hand, in the chat", { ScheduleDisplay.changeLineText(ended, reader: $0) }, "by you", "by a member"),
            Record("a key revoked", {
                OwnerRequests.grantLine(.init(state: .removed, endReason: "REVOKED", expiresAt: at), runner: "HPC", reader: $0)
            }, "Removed: you revoked it", "Removed: a member revoked it"),
            Record("a run's question answered, in its transcript", { QuestionRecords.answerLabel(reader: $0) }, "Your answer", "a member"),
            Record("a condition's check approved", { ConditionDisplay.checksBlock(approved, timezone: "UTC", reader: $0).approved }, "you", "a member"),
            Record("a wiki section restored", { WikiChatLogic.seeChangesCause(restored, reader: $0) }, "Restored by you", "Restored by a member"),
            Record("a wiki entry rejected", { WikiDocLogic.viaEntryStatus(rejected, reader: $0) }, "you", "Rejected by a member"),
            Record("a wiki plan's accepted change", { WikiPlanLogic.meta(WikiPlanLogic.fromVersion(accepted), job: nil, docs: nil, reader: $0).joined() },
             "you", "with an accepted change"),
        ]
        for record in kept {
            for id in [me, mei, viv] {
                let said = try XCTUnwrap(try record.line(reader(id)), record.name)
                XCTAssertTrue(said.contains(record.theirs), "\(record.name): \(said)")
            }
            let own = try XCTUnwrap(try record.line(nil), record.name)
            XCTAssertTrue(own.contains(record.mine), "\(record.name): \(own)")
        }
    }

    func testAMemberItCannotNameYetAndOneWhoLeft() {
        XCTAssertEqual(reader(me).decidedBy(gone), "a former member")
        XCTAssertEqual(reader(me, known: false).decidedBy(gone), "another member")
        XCTAssertNil(reader(me, known: false).decidedBy(me), "the reader's own needs no list of members")
        XCTAssertNil(reader(me).decidedBy(PublicID.toPublic(me)), "either form of the id is the same person")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(reader(mei).decidedBy(nil, l10n: zh), zh.t(OrbitL10n.Sessions.deciderMember))
    }

    /// What was pressed here is the reader's own before the read comes back with who pressed it.
    func testAPressHereReadsYou() throws {
        let record = ProjectDoneRecord(projectId: "p", doneAt: at, criteriaDigest: "d")
        XCTAssertTrue(ProjectDone.receiptLine(subject(), record: record, reader: reader(mei)).hasPrefix("You recorded"))
        XCTAssertTrue(ProjectDone.receiptMeta(subject(), record: record, reader: reader(mei)).contains("by you"))
        let asked = try question("ANSWERED").question
        let row = ProjectOpenItemRow(itemId: "i", kind: .coordinatorQuestion, title: "t", waitingSince: at, question: asked)
        let sent = CoordinatorQuestions.answeredHere(row: row, question: asked, request: OwnerAnswerRequest(option: nil, text: "Night."),
                                                     receipt: OwnerAnswerReceipt(itemId: "i", delivery: nil), readerID: mei)
        XCTAssertTrue(CoordinatorQuestions.footerLine(sent, reader: reader(mei)).hasPrefix("Answered by you"))
    }
}
