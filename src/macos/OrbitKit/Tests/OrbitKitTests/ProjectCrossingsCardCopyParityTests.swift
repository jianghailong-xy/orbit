import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words on a project's crossings, and this is the tripwire that keeps
/// them saying them.
///
/// The browser declares the card's sentences in `ProjectCrossingsCard.tsx` — a move's in exported
/// constants, so a client that shows the same request can hold its words to them — and the state
/// words in `lib/attribution.ts`; this client holds the same sentences by hand (`ProjectCrossings`).
/// They share no compiler, so this reads the other end's source — string concatenations joined and
/// runs of whitespace read as one space (JSX wraps its text), every sentence compared whole, with
/// sentinels put back as the web template's own interpolations — and anchors each on the markup or
/// declaration around it, so a comment that happens to contain the words cannot satisfy it. A
/// counterpart it cannot find is a FAILURE, never an `XCTSkip`.
final class ProjectCrossingsCardCopyParityTests: XCTestCase {

    private static let card = "src/web/src/components/ProjectCrossingsCard.tsx"
    private static let attribution = "src/web/src/lib/attribution.ts"

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The native crossings card is one half of a pair; "
                + "if the web half moved, move this check with it rather than deleting it."
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    private func assertSays(_ web: String, _ anchored: String, in file: String,
                            line: UInt = #line) {
        XCTAssertTrue(web.contains(anchored), "\(file) no longer says: \(anchored)", line: line)
    }

    /// One `…_KEY` record of `lib/attribution.ts`, from its name to its closing brace.
    private func keyRecord(_ web: String, _ name: String, in file: String) throws -> String {
        let start = try XCTUnwrap(web.range(of: "export const \(name) = {"), "\(file) no longer declares \(name)")
        let end = try XCTUnwrap(web.range(of: "}", range: start.upperBound..<web.endIndex))
        return String(web[start.lowerBound..<end.upperBound])
    }

    /// The web's record maps each state to the same catalog key this end's table does.
    private func assertKeyRecord(_ web: String, _ name: String, _ native: [String: String], in file: String,
                                 line: UInt = #line) throws {
        let declared = try keyRecord(web, name, in: file)
        XCTAssertEqual(Set(native.keys), ["PENDING", "APPROVED", "DENIED", "APPLIED"], line: line)
        for (state, key) in native {
            XCTAssertTrue(declared.contains("\(state): '\(key)',"), "\(name).\(state) is no longer \(key)", line: line)
        }
    }

    private func swiftSource() throws -> String {
        try source("src/macos/OrbitKit/Sources/OrbitKit/App/ProjectCrossings.swift")
    }

    /// The web draws `projects.<key>` and this end `OrbitL10n.Projects.<key>`.
    private func assertKeys(_ keys: [String], line: UInt = #line) throws {
        let web = try source(Self.card)
        let swift = try swiftSource()
        for key in keys {
            assertSays(web, "'projects.\(key)'", in: Self.card, line: line)
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "ProjectCrossings.swift no longer draws \(key)", line: line)
        }
    }

    // MARK: a move

    func testAMovesWordsAreTheWebsKeys() throws {
        try assertKeys(["crossingSubject", "crossingRequestedCriterion", "crossingWithdrawnCriterion",
                        "crossingWithdrawnNote", "crossingCriterionGone", "crossingMoveApprove", "crossingNoProject",
                        "crossingOutApprove", "crossingMoveDeny"])
        try assertKeyRecord(try source(Self.attribution), "MOVE_TASK_STATE_MEANING_KEY",
                            TaskDetailCopy.moveTaskStateMeaningKey, in: Self.attribution)
        XCTAssertEqual(ProjectCrossings.moveSubjectLabel, "Task to move")
        XCTAssertEqual(ProjectCrossings.moveOutApproveConsequence,
                       "Confirming takes the task out of this project as soon as you answer; no project's acceptance counts it any more.")
        let zh = OrbitL10n(.zhHans)
        let words = ProjectCrossings.Words(zh)
        for (chinese, english) in [(words.moveSubjectLabel, ProjectCrossings.moveSubjectLabel),
                                   (words.moveApproveConsequence, ProjectCrossings.moveApproveConsequence),
                                   (words.moveDenyConsequence, ProjectCrossings.moveDenyConsequence),
                                   (words.noProject, ProjectCrossings.noProject)] {
            XCTAssertNotEqual(chinese, english)
        }
        XCTAssertEqual(words.moveCriterionGone, zh.t(OrbitL10n.Projects.crossingCriterionGone))
    }

    /// Each label is followed by ": " on both clients, and a deleted criterion reads as gone.
    func testAMovesRowDrawsItsLabelsTheWayTheWebDoes() throws {
        let web = try source(Self.card)
        assertSays(web, "const move = row.kind === '\(ProjectCrossings.moveKind)';", in: Self.card)
        for key in ["crossingSubject", "crossingRequestedCriterion", "crossingWithdrawnCriterion"] {
            assertSays(web, "<Text muted>{t('projects.crossingLabel', { label: t('projects.\(key)') })}</Text>", in: Self.card)
        }
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Projects.crossingLabel, ["label": "X"]), "X: ")
        assertSays(web, "<Text strong>{row.subjectTask?.title ?? row.title}</Text>", in: Self.card)
        assertSays(web, "const id = row.subjectTaskPublicId ?? row.subjectTaskId;", in: Self.card)
        assertSays(web, "<Text>{requested.text ?? t('projects.crossingCriterionGone')}</Text>", in: Self.card)
        assertSays(web, "<Text muted>{t('projects.crossingWithdrawnNote')}</Text>", in: Self.card)
    }

    // MARK: the state

    func testTheStateWordsAreAttributionsAndAMoveSaysItsOwn() throws {
        let lib = try source(Self.attribution)
        try assertKeyRecord(lib, "CROSSING_STATE_LABEL_KEY", TaskDetailCopy.crossingStateLabelKey, in: Self.attribution)
        try assertKeyRecord(lib, "CROSSING_STATE_MEANING_KEY", TaskDetailCopy.crossingStateMeaningKey, in: Self.attribution)
        XCTAssertEqual(ProjectCrossings.label("PENDING"), "Waiting for your answer")
        // A state nobody wrote words for reads as its own code at both ends.
        assertSays(lib, "return key ? t(key) : code;", in: Self.attribution)
        XCTAssertEqual(ProjectCrossings.label("NEW_STATE"), "NEW_STATE")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ProjectCrossings.label("PENDING", l10n: zh), zh.t(OrbitL10n.Projects.taskAttrWaitingAnswer))
        XCTAssertNotEqual(ProjectCrossings.label("PENDING", l10n: zh), ProjectCrossings.label("PENDING"))

        let web = try source(Self.card)
        assertSays(web, "{wordsFor(CROSSING_STATE_LABEL_KEY, row.state, t)}", in: Self.card)
        assertSays(web, "{wordsFor(move ? MOVE_TASK_STATE_MEANING_KEY : CROSSING_STATE_MEANING_KEY, row.state, t)}",
                   in: Self.card)
    }

    /// Only a question can be answered, and the questions lead, oldest first; history follows,
    /// newest first.
    func testTheAnswerableStateAndTheOrderAreTheWebs() throws {
        let web = try source(Self.card)
        assertSays(web, "export function isAnswerable(state: CrossingState): boolean { return state === 'PENDING'; }",
                   in: Self.card)
        XCTAssertTrue(ProjectCrossings.isAnswerable("PENDING"))
        XCTAssertFalse(ProjectCrossings.isAnswerable("APPROVED"))

        let lib = try source(Self.attribution)
        assertSays(lib, "const pending = rows.filter((row) => row.state === 'PENDING');", in: Self.attribution)
        assertSays(lib, "pending.sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));", in: Self.attribution)
        assertSays(lib, "answered.sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));", in: Self.attribution)
        assertSays(lib, "return [...pending, ...answered];", in: Self.attribution)
    }

    // MARK: the card

    func testTheCardsOwnWords() throws {
        try assertKeys(["crossingsTitle", "crossingsNotLoaded", "crossingWaiting", "crossingUnnamedProject",
                        "crossingReasonGiven", "crossingNotRecorded", "crossingApproveEllipsis",
                        "crossingRefuseEllipsis", "crossingKeyLabel", "crossingAskApprove", "crossingAskRefuse",
                        "crossingYesApprove", "crossingYesRefuse", "crossingFileApprove", "crossingFileDeny"])
        let web = try source(Self.card)
        assertSays(web, "<Text muted>\(ProjectCrossings.arrow)</Text>", in: Self.card)
        XCTAssertEqual(ProjectCrossings.title, "Cross-project crossings")
        XCTAssertEqual(ProjectCrossings.waiting(23), "23 waiting")
        XCTAssertEqual(ProjectCrossings.reasonGiven("REASON"), "Reason given: REASON")
        XCTAssertEqual(ProjectCrossings.crossingKeyLabel, "Crossing")
        let zh = OrbitL10n(.zhHans)
        let words = ProjectCrossings.Words(zh)
        XCTAssertEqual(words.waiting(23), zh.t(OrbitL10n.Projects.crossingWaiting, ["count": .number(23)]))
        for (chinese, english) in [(words.title, ProjectCrossings.title), (words.unreadable, ProjectCrossings.unreadable),
                                   (words.approveAsk, ProjectCrossings.approveAsk),
                                   (words.notRecorded, ProjectCrossings.notRecorded),
                                   (words.reasonGiven("R"), ProjectCrossings.reasonGiven("R"))] {
            XCTAssertNotEqual(chinese, english)
        }
    }

    // MARK: the two presses

    /// The second press names the subject and both ends, says what follows, shows the crossing key
    /// it sends back, and answers — or is cancelled.
    func testTheSecondPressSaysWhatTheWebsSays() throws {
        let web = try source(Self.card)
        assertSays(web, "t(confirming === 'DENY' ? 'projects.crossingAskRefuse' : 'projects.crossingAskApprove', "
                   + "{ subject: prompt.subject, from: prompt.from, to: prompt.to, })", in: Self.card)
        assertSays(web, "{t(confirming === 'DENY' ? 'projects.crossingYesRefuse' : 'projects.crossingYesApprove')}",
                   in: Self.card)
        XCTAssertEqual(ProjectCrossings.prompt(sample(kind: "FILE_TASK"), .approve).verb, "Approve")
        XCTAssertEqual(ProjectCrossings.prompt(sample(kind: "FILE_TASK"), .deny).verb, "Refuse")

        let prompt = ProjectCrossings.Prompt(verb: "Refuse", from: "From2", to: "To3", subject: "Subject4",
                                             consequence: "")
        XCTAssertEqual(ProjectCrossings.question(prompt), "Refuse moving “Subject4” from From2 to To3?")
        XCTAssertEqual(ProjectCrossings.confirmLabel(prompt), "Yes, refuse")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ProjectCrossings.question(prompt, l10n: zh),
                       zh.t(OrbitL10n.Projects.crossingAskRefuse, ["subject": "Subject4", "from": "From2", "to": "To3"]))
        XCTAssertNotEqual(ProjectCrossings.confirmLabel(prompt, l10n: zh), "Yes, refuse")
        assertSays(web, "onClick={onCancel}> {t('common.cancel')} </Button>", in: Self.card)
        assertSays(web, "<Code>{row.crossingKey.slice(0, 12)}</Code>", in: Self.card)
        XCTAssertEqual(ProjectCrossings.shortKey(String(repeating: "c", count: 64)).count, 12)
    }

    /// Where each end's name comes from, and what a move is about: the task as it reads now.
    func testTheSecondPressNamesItsEndsAndSubjectTheWayTheWebDoes() throws {
        let web = try source(Self.card)
        assertSays(web, "const from = row.fromProject?.title ?? (row.fromProjectPublicId ?? row.fromProjectId);",
                   in: Self.card)
        assertSays(web, "const to = row.toProjectId == null ? t('projects.crossingNoProject') : row.toProject?.title "
                   + "?? (row.toProjectPublicId ?? row.toProjectId);", in: Self.card)
        assertSays(web, "const approve = row.toProjectId == null ? t('projects.crossingOutApprove') "
                   + ": t('projects.crossingMoveApprove');", in: Self.card)
        assertSays(web, "subject: row.subjectTask?.title ?? row.title, consequence: decision === 'APPROVE' "
                   + "? approve : t('projects.crossingMoveDeny'),", in: Self.card)
        let bare = ProjectCrossings.prompt(sample(kind: "MOVE_TASK"), .approve)
        XCTAssertEqual(bare.from, "FromPublic")
        XCTAssertEqual(bare.to, "ToPublic")
        XCTAssertEqual(bare.subject, "Asked title")
        // A move to no project reads `no project` at its "to" end, even beside a joined title.
        let out = ProjectCrossing(id: "r", fromProjectId: "FromRaw", toProjectId: nil,
                                  toProject: ProjectCrossing.ProjectEnd(title: "Stale"), kind: "MOVE_TASK",
                                  crossingKey: "k", state: "PENDING", title: "t", requestedAt: "")
        XCTAssertEqual(ProjectCrossings.prompt(out, .approve).to, ProjectCrossings.noProject)
        XCTAssertEqual(ProjectCrossings.prompt(out, .approve).consequence, ProjectCrossings.moveOutApproveConsequence)
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ProjectCrossings.prompt(out, .approve, l10n: zh).to, zh.t(OrbitL10n.Projects.crossingNoProject))
        XCTAssertEqual(ProjectCrossings.prompt(out, .approve, l10n: zh).consequence, zh.t(OrbitL10n.Projects.crossingOutApprove))
    }

    /// A filing and a dependency answer in the filing's words.
    func testAFilingsConsequencesAreTheWebs() throws {
        let web = try source(Self.card)
        assertSays(web, "subject: row.title, consequence: decision === 'APPROVE' ? t('projects.crossingFileApprove') "
                   + ": t('projects.crossingFileDeny'),", in: Self.card)
        XCTAssertEqual(ProjectCrossings.prompt(sample(kind: "DEPEND_ON_TASK"), .approve).consequence,
                       ProjectCrossings.fileApproveConsequence)
        XCTAssertEqual(ProjectCrossings.prompt(sample(kind: "DEPEND_ON_TASK"), .deny).consequence,
                       ProjectCrossings.fileDenyConsequence)
    }

    /// The press reaches the web's own door with the web's own body: the decision, and the key of
    /// the crossing it was given on — the door where confirming a move moves the task.
    func testThePressReachesTheWebsDoorWithTheWebsBody() throws {
        let web = try source(Self.card)
        assertSays(web, "`/projects/${encodeURIComponent(projectId)}/handoffs/${encodeURIComponent(row.publicId ?? row.id)}/decision`",
                   in: Self.card)
        assertSays(web, "{ method: 'POST', body: { decision, acknowledgedCrossingKey: row.crossingKey } }", in: Self.card)
        let body = try JSONEncoder().encode(ProjectCrossings.request(sample(kind: "MOVE_TASK"), .approve))
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(Set(json.keys), ["decision", "acknowledgedCrossingKey"])
        XCTAssertEqual(ProjectCrossingDecision.approve.rawValue, "APPROVE")
        XCTAssertEqual(ProjectCrossingDecision.deny.rawValue, "DENY")
    }

    private func sample(kind: String) -> ProjectCrossing {
        ProjectCrossing(id: "r", fromProjectId: "FromRaw", fromProjectPublicId: "FromPublic", toProjectId: "ToRaw",
                        toProjectPublicId: "ToPublic", kind: kind, crossingKey: String(repeating: "c", count: 64),
                        state: "PENDING", title: "Asked title", requestedAt: "")
    }
}
