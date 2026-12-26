import Foundation
import XCTest
@testable import OrbitKit

/// The handoff says the web's words: each one is the catalog key `coordinatorHandoffCopy`
/// (src/shared/src/coordinator-handoff.ts) draws it from, which the web draws board 02 with, runs of
/// whitespace read as one space. The popover rows' words are pinned in
/// `CoordinatorContextActionsTests.testThePopoverRowsCopy`, word for word from boards 01 and 03.
///
/// A missing counterpart is a FAILURE, never an `XCTSkip`.
final class CoordinatorContextCopyParityTests: XCTestCase {

    private static let shared = "src/shared/src/coordinator-handoff.ts"
    private static let native = "src/macos/OrbitKit/Sources/OrbitKit/App/CoordinatorContextActions.swift"
    private let en = CoordinatorHandoffCopy.Words(OrbitL10n(.en))
    private let zh = CoordinatorHandoffCopy.Words(OrbitL10n(.zhHans))

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The native copy is one half of a pair; if the other "
                + "half moved, move this check with it rather than deleting it."
        }
    }

    private func read(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    /// The TypeScript source with every run of whitespace as a single space.
    private func source(_ relative: String) throws -> String {
        try read(relative).replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
    }

    private func assertSays(_ text: String, _ literal: String, in file: String, line: UInt = #line) {
        XCTAssertTrue(text.contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    /// The web draws `key`, and so does the native copy.
    private func assertShares(_ ts: String, _ web: String, _ key: String, line: UInt = #line) throws {
        assertSays(ts, web, in: Self.shared, line: line)
        let constant = key.hasPrefix("common.") ? "OrbitL10n.Common.\(key.dropFirst("common.".count))"
            : "OrbitL10n.Sessions.\(key.dropFirst("sessions.".count))"
        XCTAssertTrue(try read(Self.native).contains(constant), "\(Self.native) does not draw \(constant)", line: line)
    }

    func testTheHandoffCopyIsTheSharedCopy() throws {
        let ts = try source(Self.shared)
        let words: [(name: String, key: String, english: String, said: KeyPath<CoordinatorHandoffCopy.Words, String>)] = [
            ("confirmTitle", OrbitL10n.Sessions.consoleHandoffConfirmTitle, "Hand over to a new coordinator?", \.confirmTitle),
            ("noteRowTitle", OrbitL10n.Sessions.consoleHandoffNoteRow, "Handoff note", \.noteRowTitle),
            ("noteRowDetail", OrbitL10n.Sessions.consoleHandoffNoteRowDetail,
             "Written by this coordinator before it hands over. Usually under a minute.", \.noteRowDetail),
            ("cancel", OrbitL10n.Common.cancel, "Cancel", \.cancel),
            ("handOver", OrbitL10n.Sessions.consoleHandoffHandOver, "Hand over", \.handOver),
            ("badgeHandingOver", OrbitL10n.Sessions.consoleHandoffBadge, "Handing over", \.badgeHandingOver),
            ("writing", OrbitL10n.Sessions.consoleHandoffWriting, "Writing the handoff note", \.writing),
            ("compacting", OrbitL10n.Sessions.consoleHandoffCompacting, "Compacting…", \.compacting),
            ("skipNote", OrbitL10n.Sessions.consoleHandoffSkipNote, "Skip the note", \.skipNote),
            ("cancelHandover", OrbitL10n.Sessions.consoleHandoffCancel, "Cancel handover", \.cancelHandover),
            ("handingOver", OrbitL10n.Sessions.consoleHandoffHandingOver, "Handing over to a new coordinator…", \.handingOver),
            ("noteCardTitle", OrbitL10n.Sessions.consoleHandoffNoteCard, "Handoff from the previous coordinator", \.noteCardTitle),
            ("handedOver", OrbitL10n.Sessions.consoleHandoffHandedOver, "Handed over to a new coordinator.", \.handedOver),
            ("openIt", OrbitL10n.Sessions.consoleHandoffOpenIt, "Open it", \.openIt),
            ("openPrevious", OrbitL10n.Sessions.consoleHandoffOpenPrevious, "Open previous coordinator", \.openPrevious),
            ("tryAgain", OrbitL10n.Sessions.transcriptTryAgain, "Try again", \.tryAgain),
            ("handOverWithoutNote", OrbitL10n.Sessions.consoleHandoffWithoutNote, "Hand over without a note", \.handOverWithoutNote),
            ("keepThisCoordinator", OrbitL10n.Sessions.consoleHandoffKeep, "Keep this coordinator", \.keepThisCoordinator),
            ("successorRowTitle", OrbitL10n.Sessions.consoleHandoffRunsOn, "New coordinator runs on", \.successorRowTitle),
            ("successorKeep", OrbitL10n.Sessions.consoleHandoffSame, "Same as this one", \.successorKeep),
            ("successorRowDetail", OrbitL10n.Sessions.consoleHandoffRunsOnDetail,
             "Pick another if this one's model or provider has stopped working.", \.successorRowDetail),
            // A refused press: web's toast title is this line's lead.
            ("refused", OrbitL10n.Sessions.consoleHandoffRefused, "Couldn't hand over", \.refused),
        ]
        for word in words {
            try assertShares(ts, "\(word.name): t('\(word.key)'),", word.key)
            XCTAssertEqual(en[keyPath: word.said], word.english, word.name)
            XCTAssertEqual(zh[keyPath: word.said], zh.l10n.t(word.key), word.name)
            XCTAssertNotEqual(zh[keyPath: word.said], word.english, word.name)
        }

        // The two bodies, the project's title where the message puts it.
        try assertShares(ts, "confirmBody: (projectTitle: string) => t('sessions.consoleHandoffConfirmBody', { project: projectTitle }),",
                         OrbitL10n.Sessions.consoleHandoffConfirmBody)
        try assertShares(ts, "confirmBodyWhileRunning: (projectTitle: string) => "
                         + "t('sessions.consoleHandoffConfirmBodyRunning', { project: projectTitle }),",
                         OrbitL10n.Sessions.consoleHandoffConfirmBodyRunning)
        XCTAssertEqual(CoordinatorHandoffCopy.confirmBody("Docs"),
                       "This coordinator writes a handoff note, then Docs continues in a new conversation that starts "
                       + "from that note. This one is completed — nothing is deleted.")
        XCTAssertEqual(CoordinatorHandoffCopy.confirmBodyWhileRunning("Docs"),
                       "After the current turn ends, this coordinator writes a handoff note, then Docs continues in a "
                       + "new conversation that starts from that note. This one is completed — nothing is deleted.")
        XCTAssertTrue(zh.confirmBody("Docs").contains(" Docs "))
        // The counts.
        try assertShares(ts, "waitsRowTitle: (count: number) => t('sessions.consoleHandoffWaitsMoveOver', { count }),",
                         OrbitL10n.Sessions.consoleHandoffWaitsMoveOver)
        try assertShares(ts, "waitsMovedHere: (count: number) => t('sessions.consoleHandoffWaitsMovedHere', { count }),",
                         OrbitL10n.Sessions.consoleHandoffWaitsMovedHere)
        try assertShares(ts, "decisions === 0 && merges === 0 ? null : t('sessions.consoleHandoffHistoryBefore', { decisions, merges }),",
                         OrbitL10n.Sessions.consoleHandoffHistoryBefore)
        XCTAssertNil(zh.historyBefore(0, 0))
        XCTAssertEqual(CoordinatorHandoffCopy.historyBefore(1, 2), "1 decision and 2 merges before this conversation")
        for native in [zh.waitsRowTitle(2), zh.waitsMovedHere(2), try XCTUnwrap(zh.historyBefore(2, 3))] {
            XCTAssertNil(native.range(of: "[A-Za-z]", options: .regularExpression), native)
        }
        // The native clients' whole line for a refused press.
        XCTAssertEqual(zh.refusal("x"), zh.l10n.t(OrbitL10n.Sessions.consoleHandoffRefusedSentence, ["reason": .text("x")]))
    }

    /// The words naming a wait's kind are `COORDINATOR_PENDING_WAIT_KIND_LABELS`, and the line around them
    /// is `coordinatorPendingWaitLine`'s.
    func testThePendingWaitKindsAreTheShared() throws {
        let ts = try source(Self.shared)
        let kinds: [(kind: CoordinatorPendingWaitKind, key: String?, english: String?)] = [
            (.watch, nil, nil),
            (.subagent, OrbitL10n.Sessions.consoleHandoffWaitSubAgent, "SubAgent"),
            (.job, OrbitL10n.Sessions.consoleHandoffWaitJob, "Background job"),
            (.wakeup, OrbitL10n.Sessions.consoleHandoffWaitWakeup, "Scheduled wakeup"),
            (.loop, OrbitL10n.Sessions.consoleHandoffWaitLoop, "Wakeup loop"),
        ]
        XCTAssertEqual(kinds.map(\.kind), CoordinatorPendingWaitKind.allCases)
        for (kind, key, english) in kinds {
            assertSays(ts, "\(kind.rawValue): \(key.map { "'\($0)'" } ?? "null"),", in: Self.shared)
            XCTAssertEqual(en.waitKind(kind), english)
            XCTAssertEqual(zh.waitKind(kind), key.map { zh.l10n.t($0) })
        }
        try assertShares(ts, "return `${wait.label}${wait.paused ? t('sessions.consoleHandoffPausedSuffix') : ''}"
                         + "${kind ? ` · ${t(kind)}` : ''}`;", OrbitL10n.Sessions.consoleHandoffPausedSuffix)
        XCTAssertEqual(en.pausedSuffix, " (paused)")
        XCTAssertEqual(zh.pausedSuffix, zh.l10n.t(OrbitL10n.Sessions.consoleHandoffPausedSuffix))
    }

    /// Board 03 iOS 2's confirm body is the shared one, which Android's confirm says too: the same
    /// two leads, the same sentence around them, the count the confirm's own.
    func testThePhoneConfirmBodyIsTheShared() throws {
        let ts = try source(Self.shared)
        assertSays(ts, "return t(running ? 'sessions.consoleHandoffPhoneBodyRunning' : 'sessions.consoleHandoffPhoneBody', "
                   + "{ count: waits });", in: Self.shared)
        let rest = "then the project continues in a new conversation."
        XCTAssertEqual(CoordinatorContextCopy.phoneConfirmBody(waits: 0, running: false),
                       "This coordinator writes a handoff note, \(rest) Nothing is deleted.")
        XCTAssertEqual(CoordinatorContextCopy.phoneConfirmBody(waits: 1, running: false),
                       "This coordinator writes a handoff note, \(rest) 1 pending wait moves over. Nothing is deleted.")
        XCTAssertEqual(CoordinatorContextCopy.phoneConfirmBody(waits: 3, running: true),
                       "After the current turn ends, this coordinator writes a handoff note, \(rest) "
                       + "3 pending waits move over. Nothing is deleted.")
        let phone = CoordinatorContextCopy.Words(zh.l10n)
        for running in [false, true] {
            XCTAssertFalse(phone.phoneConfirmBody(waits: 0, running: running).contains("0"))
            XCTAssertTrue(phone.phoneConfirmBody(waits: 2, running: running).contains(zh.waitsRowTitle(2)))
        }
    }

    /// A failure is said in the reader's language from its code, though the server stored its sentence in
    /// English; a sentence that is not the code's own is shown as the server wrote it.
    func testAFailureIsSaidInTheReadersLanguage() {
        func reason(_ handoff: SessionCoordinatorHandoff) -> String? {
            guard case .failed(let reason, _)? = CoordinatorHandoffRow.resolve(handoff, l10n: zh.l10n) else { return nil }
            return reason
        }
        let start = "2026-11-14T10:00:00Z"
        XCTAssertEqual(reason(.init(state: .failed, startedAt: start, failureCode: .timedOut,
                                    failureReason: "The handoff note wasn't written: the turn timed out.")),
                       zh.failureSentence(.timedOut))
        XCTAssertEqual(reason(.init(state: .failed, startedAt: start)), zh.failureSentence(.turnFailed))
        XCTAssertEqual(reason(.init(state: .failed, startedAt: start, failureCode: .timedOut, failureReason: "x")), "x")
        XCTAssertEqual(CoordinatorHandoffRow.label(.skip, l10n: zh.l10n), zh.handOverWithoutNote)
    }

    func testTheFailureSentencesSectionsAndTurnPrefixAreTheShared() throws {
        let ts = try source(Self.shared)
        let reasons: [(code: CoordinatorHandoffFailureCode, key: String, english: String)] = [
            (.turnFailed, OrbitL10n.Sessions.consoleHandoffWhyTurnFailed, "the turn failed."),
            (.turnStopped, OrbitL10n.Sessions.consoleHandoffWhyTurnStopped, "the turn was stopped."),
            (.timedOut, OrbitL10n.Sessions.consoleHandoffWhyTimedOut, "the turn timed out."),
            (.emptyNote, OrbitL10n.Sessions.consoleHandoffWhyEmptyNote, "the reply was empty."),
            (.replaceFailed, OrbitL10n.Sessions.consoleHandoffWhyReplaceFailed, "the new coordinator could not be opened."),
            (.coordinatorCantRun, OrbitL10n.Sessions.consoleHandoffWhyCantRun,
             "the model of this coordinator could not start. Pick another model and hand over without a note."),
        ]
        XCTAssertEqual(reasons.map(\.code), CoordinatorHandoffFailureCode.allCases)
        for (code, key, english) in reasons {
            try assertShares(ts, "\(code.rawValue): '\(key)'", key)
            XCTAssertEqual(en.failureReason(code), english)
            XCTAssertEqual(zh.failureSentence(code), zh.l10n.t(OrbitL10n.Sessions.consoleHandoffNotWritten,
                                                               ["reason": .text(zh.l10n.t(key))]))
        }
        try assertShares(ts, "return t('sessions.consoleHandoffNotWritten', { reason: t(COORDINATOR_HANDOFF_FAILURE_REASONS[code]) });",
                         OrbitL10n.Sessions.consoleHandoffNotWritten)
        XCTAssertEqual(CoordinatorHandoffCopy.failureSentence(.turnFailed),
                       "The handoff note wasn't written: the turn failed.")
        let sections = CoordinatorHandoffCopy.sections.map { "'\($0)'," }.joined(separator: " ")
        assertSays(ts, "COORDINATOR_HANDOFF_SECTIONS = [ \(sections) ] as const;", in: Self.shared)
        assertSays(ts, "COORDINATOR_HANDOFF_TURN_PREFIX = '\(CoordinatorContextActions.handoffTurnPrefix)';",
                   in: Self.shared)
        assertSays(ts, "COORDINATOR_HANDOFF_PROMPT_HEAD = '\(CoordinatorContextActions.handoffPromptHead)';",
                   in: Self.shared)
    }
}
