import Foundation
import XCTest
@testable import OrbitKit

/// Owner rule (2026-11-16): the right side of a conversation is only for words the person typed. A turn
/// Orbit opened whose note is a block no client knows used to fall through to the reader's own bubble —
/// empty, with "Orbit attached: context" over the raw block. It is a generic "From Orbit" line in the
/// agent's stream instead (`OrbitEvent`, `OrbitEventLineView`). Known blocks keep their own lines; typed
/// words keep their bubble. Web parity: `Transcript.orbitEvent.test.tsx`.
final class OrbitEventTests: XCTestCase {
    private typealias F = WatchFixture

    private static let future = "<orbit-future-thing>\n  Something the control plane will say one day.\n</orbit-future-thing>"

    private static let jobNote = """
        <background-job-wake>
          A background job you started with bg_run has news you were waiting for; the control plane opened this turn for it:
            bgj_13c53745a88a｜job｜bash scripts/run-pg-spec.sh｜pg matrix
              ended｜exited｜exit code 0
              output /root/.orbit/runs/4f50733a/bgj_13c53745a88a.output｜this covers bytes 0–512
              (no output)
          The control plane recorded this for you; the user did not say it.
        </background-job-wake>
        """

    private static let wakeupNote = """
        <scheduled-wakeup>
          The wakeup you asked for with schedule_wakeup is due; the control plane opened this turn for it:
            2026-09-17T06:00:00.000Z scheduled 600 seconds out, due 2026-09-17T06:10:00.000Z
            reason: watching CI run
            what you left for this turn:
              read the CI result and fix what failed
          The control plane recorded this for you; the user did not say it.
        </scheduled-wakeup>
        """

    private static let subagentNote = """
        <orbit-subagent-finished>
          SubAgent Find every caller of pollQuota (run 34y5Qcall0000000000001) finished: DONE
          Result:
            Three callers, all in `quota/`: poller.ts, account.ts, limits.ts.
          The control plane opened this turn for it.
          The control plane recorded this for you; the user did not say it. Whatever a SubAgent changed is in your working tree, uncommitted: review it before you commit. To continue one, call delegate with resume set to its run id.
        </orbit-subagent-finished>
        """

    // MARK: 1. an unknown block

    func testAnUnknownBlockIsTheFromOrbitLineNotTheReadersBubble() {
        let b = UserBubble(id: "u1", text: "", pending: false, note: Self.future)
        XCTAssertTrue(OrbitEvent.draws(b))
        XCTAssertEqual(OrbitEvent.name(Self.future), "context")
        XCTAssertFalse(SteerDelivery.isReadersOwn(b), "it waits in no tray")
        XCTAssertFalse(StickySummary.isAnchor(text: b.text, note: b.note), "the bar does not point at it")
        XCTAssertNil(ComposerLogic.restorableText(of: b), "it never returns to the composer")
    }

    func testTheLineNamesWhatDescribeNoteNames() {
        let note = Self.future + "\n\n<orbit-session-reply>\n  a reply\n</orbit-session-reply>"
        XCTAssertEqual(OrbitEvent.name(note), "context, session reply")
        // A note naming nothing (the background-jobs inventory alone) is still `context`.
        XCTAssertEqual(OrbitEvent.name("<background-jobs>\n  none\n</background-jobs>"), "context")
    }

    // MARK: 2. the known blocks keep their own lines

    /// The row asks each dedicated line first; every known block is read by its own parser, so the
    /// generic line never takes it (order pinned in `testTheRowAsksTheGenericLineLastBeforeTheBubble`).
    func testKnownBlocksAreReadByTheirOwnLines() {
        XCTAssertNotNil(BackgroundWakeText.parse(Self.jobNote))
        XCTAssertNotNil(BackgroundWakeText.parse(Self.wakeupNote))
        XCTAssertNotNil(SubagentFinishedText.parse(Self.subagentNote))
        XCTAssertNotNil(WatchWakeText.parse(F.expiryWake()))
    }

    func testTheRowAsksTheGenericLineLastBeforeTheBubble() throws {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var code: String?
        for _ in 0..<12 {
            let url = dir.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/UserTurnRow.swift")
            if FileManager.default.fileExists(atPath: url.path) { code = try String(contentsOf: url, encoding: .utf8); break }
            dir = dir.deletingLastPathComponent()
        }
        let row = try XCTUnwrap(code, "UserTurnRow.swift was not found above this test file")
        func at(_ s: String) throws -> String.Index { try XCTUnwrap(row.range(of: s), s).lowerBound }
        let generic = try at("} else if queued == nil, OrbitEvent.draws(b) {")
        for known in ["} else if let wake = WatchWakeText.parse(b.text) {",
                      "} else if let subagent = SubagentFinishedText.parse(wakeNote) {",
                      "} else if let jobNews = BackgroundWakeText.parse(wakeNote) {"] {
            XCTAssertLessThan(try at(known), generic, "\(known) is asked after the generic line")
        }
        XCTAssertLessThan(generic, try at("} else if let sender = b.externalSender {"))
        XCTAssertTrue(row[generic...].hasPrefix("} else if queued == nil, OrbitEvent.draws(b) {")
                      && row[generic...].contains("OrbitEventLineView(note:"))
    }

    // MARK: 3. typed words keep their bubble

    func testTypedWordsStayTheReadersBubble() {
        let b = UserBubble(id: "u2", text: "Ship it", pending: false, note: Self.future)
        XCTAssertFalse(OrbitEvent.draws(b))
        XCTAssertTrue(SteerDelivery.isReadersOwn(b))
        XCTAssertTrue(StickySummary.isAnchor(text: b.text, note: b.note))
    }

    func testAttachmentsAloneAreStillTheReadersMessage() {
        let b = UserBubble(id: "u3", text: "", attachments: [TurnAttachment(id: "a1", mime: "image/png", name: "x.png")],
                           pending: false, note: Self.future)
        XCTAssertFalse(OrbitEvent.draws(b))
        XCTAssertFalse(OrbitEvent.draws(text: "", note: nil))
    }

    // MARK: 4. a turn Orbit wrote in words of its own (owner 2026-12-05)

    private static let sandbox = "Sandbox a0c354d6-fe4a-4421-a843-d7f60b9054d5 is running, registry/orbit-sandbox@sha256:afc5 "
        + "(sha256:afc5), until 2026-12-05T16:14:09.507Z. Its checkout is in /work."
    private static let orphan = "[Nobody has this: a pending item of task “Fix the claim”]\n\nNobody can move it now."

    private func echo(_ text: String, authoredByOrbit: Bool) throws -> RunEvent {
        let mark = authoredByOrbit ? ", \"authoredByOrbit\": true" : ""
        let quoted = String(decoding: try JSONEncoder().encode(text), as: UTF8.self)
        let json = """
            {"seq": 9, "type": "user", "turnId": "turn-sandbox", "ts": "2026-12-05T15:16:33.486Z",
             "payload": {"text": \(quoted)\(mark)}}
            """
        return try JSONDecoder().decode(RunEvent.self, from: Data(json.utf8))
    }

    private func onlyUser(_ reducer: TranscriptReducer) throws -> UserBubble {
        let users = reducer.state.items.compactMap { item -> UserBubble? in
            guard case .user(let b) = item else { return nil }
            return b
        }
        XCTAssertEqual(users.count, 1)
        return try XCTUnwrap(users.first)
    }

    func testAnEchoOrbitWroteIsTheFromOrbitLine() throws {
        var reducer = TranscriptReducer()
        reducer.apply(try echo(Self.sandbox, authoredByOrbit: true))
        let b = try onlyUser(reducer)
        XCTAssertTrue(b.authoredByOrbit)
        XCTAssertTrue(OrbitEvent.drawsWritten(b))
        XCTAssertEqual(OrbitEvent.writtenName(b.text), Self.sandbox)
    }

    func testTheSameWordsWithoutTheMarkStayTheReadersBubble() throws {
        var reducer = TranscriptReducer()
        reducer.apply(try echo(Self.sandbox, authoredByOrbit: false))
        let b = try onlyUser(reducer)
        XCTAssertFalse(b.authoredByOrbit)
        XCTAssertFalse(OrbitEvent.drawsWritten(b))
    }

    func testAnOrbitWrittenTurnWithAnAttachmentIsNotTheLine() {
        let b = UserBubble(id: "u4", text: Self.sandbox,
                           attachments: [TurnAttachment(id: "a1", mime: "image/png", name: "x.png")],
                           pending: false, authoredByOrbit: true)
        XCTAssertFalse(OrbitEvent.drawsWritten(b))
    }

    func testTheWrittenLineIsNamedByItsFirstLineLessOrbitsFrame() {
        XCTAssertEqual(OrbitEvent.writtenName(Self.orphan), "Nobody has this: a pending item of task “Fix the claim”")
        XCTAssertEqual(OrbitEvent.writtenName("From Orbit · handoff note\n\nThe owner is handing this project over."), "handoff note")
        XCTAssertEqual(OrbitEvent.writtenName("[Orbit] The runner update interrupted this turn; continue."),
                       "The runner update interrupted this turn; continue.")
        XCTAssertEqual(OrbitEvent.writtenName("[Orbit: your last reply linked a file the user cannot open.]"),
                       "your last reply linked a file the user cannot open.")
    }

    func testWrittenNoticeParsesSandboxLifecycleAndReplyFileWakes() {
        XCTAssertEqual(OrbitEvent.shortSandboxImage("10.66.0.3:30500/orbit-sandbox@sha256:afc5 (sha256:afc5)"), "orbit-sandbox")
        XCTAssertEqual(OrbitEvent.shortSandboxImage("postgres:17 (sha256:deadbeef)"), "postgres:17")

        let running = OrbitEvent.parseWrittenNotice(Self.sandbox)
        XCTAssertEqual(running?.title, "Sandbox running")
        XCTAssertEqual(running?.tone, .ok)
        XCTAssertEqual(running?.kind, .sandbox)
        XCTAssertTrue(running?.summary.hasPrefix("orbit-sandbox · until ") == true)
        XCTAssertFalse(running?.summary.contains("2026-12-05T") == true)

        let queued = OrbitEvent.parseWrittenNotice("Sandbox 34sbx123 is queued: Orbit Cloud has no room for it right now. Position 2. It starts when room frees.")
        XCTAssertEqual(queued?.title, "Sandbox queued")
        XCTAssertEqual(queued?.summary, "Position 2 · waiting for room")
        XCTAssertEqual(queued?.tone, .neutral)

        let ttl = OrbitEvent.parseWrittenNotice("Sandbox 34sbx123 stops at 2026-12-05T17:00:00.000Z, in 10 min, when its TTL runs out. Its files are kept.")
        XCTAssertEqual(ttl?.title, "Sandbox stopping soon")
        XCTAssertEqual(ttl?.summary, "in 10 min · files kept")
        XCTAssertEqual(ttl?.tone, .warn)

        let oom = OrbitEvent.parseWrittenNotice("Sandbox 34sbx123 ran out of memory at 4 GiB and stopped; its files are kept.")
        XCTAssertEqual(oom?.title, "Sandbox out of memory")
        XCTAssertEqual(oom?.summary, "stopped at 4 GiB · files kept")
        XCTAssertEqual(oom?.tone, .error)

        let failed = OrbitEvent.parseWrittenNotice("Sandbox 34sbx123 failed: image pull timed out.")
        XCTAssertEqual(failed?.title, "Sandbox failed")
        XCTAssertEqual(failed?.summary, "image pull timed out")
        XCTAssertEqual(failed?.tone, .error)

        let replyMissing = OrbitEvent.parseWrittenNotice("[Orbit: your last reply linked a file the user cannot open: `../DESIGN.md` does not exist. Only a file inside `/work` is attached.]")
        XCTAssertEqual(replyMissing?.title, "Reply link couldn’t be attached")
        XCTAssertEqual(replyMissing?.summary, "../DESIGN.md · file not found")
        XCTAssertEqual(replyMissing?.tone, .warn)
        XCTAssertEqual(replyMissing?.kind, .replyFile)

        XCTAssertEqual(OrbitEvent.writtenTone("Nobody has this: Fix the claim"), .warn)
        XCTAssertEqual(OrbitEvent.writtenTone("handoff note"), .neutral)
    }

    func testWrittenNoticeReconcilesStoppedAndroidAndLinuxSandboxes() {
        let androidText = "Sandbox 75CHP4WrmhsOyviO4Mp58v is running, 10.66.0.3:30500/orbit-android-api36-phone@sha256:495b (sha256:495b), until 2026-12-08T09:21:00.000Z."

        let stoppedAndroid = OrbitEvent.parseWrittenNotice(androidText) { _ in
            SessionSandbox(id: "75CHP4WrmhsOyviO4Mp58v", state: "PURGED", kind: "ANDROID", stopReason: "AGENT")
        }
        XCTAssertEqual(stoppedAndroid?.title, "Sandbox stopped")
        XCTAssertEqual(stoppedAndroid?.tone, .neutral)
        XCTAssertEqual(stoppedAndroid?.summary, "orbit-android-api36-phone · stopped by an agent")
        XCTAssertEqual(stoppedAndroid?.facts.first, OrbitEventFact(label: "Status", value: "Stopped: stopped by an agent · device discarded"))

        let stillRunning = OrbitEvent.parseWrittenNotice(androidText) { _ in
            SessionSandbox(id: "75CHP4WrmhsOyviO4Mp58v", state: "RUNNING", kind: "ANDROID")
        }
        XCTAssertEqual(stillRunning?.title, "Sandbox running")
        XCTAssertEqual(stillRunning?.tone, .ok)

        let stoppedLinux = OrbitEvent.parseWrittenNotice(Self.sandbox) { _ in
            SessionSandbox(id: "a0c354d6-fe4a-4421-a843-d7f60b9054d5", state: "STOPPED", kind: "LINUX", stopReason: "IDLE")
        }
        XCTAssertEqual(stoppedLinux?.title, "Sandbox stopped")
        XCTAssertEqual(stoppedLinux?.tone, .neutral)
        XCTAssertEqual(stoppedLinux?.summary, "orbit-sandbox · idle for 15 minutes")

        let deletedLinux = OrbitEvent.parseWrittenNotice(Self.sandbox) { _ in
            SessionSandbox(id: "a0c354d6-fe4a-4421-a843-d7f60b9054d5", state: "PURGED", kind: "LINUX")
        }
        XCTAssertEqual(deletedLinux?.title, "Sandbox deleted")
        XCTAssertEqual(deletedLinux?.tone, .neutral)
        XCTAssertEqual(deletedLinux?.summary, "orbit-sandbox")

        let cancelledLinux = OrbitEvent.parseWrittenNotice(Self.sandbox) { _ in
            SessionSandbox(id: "a0c354d6-fe4a-4421-a843-d7f60b9054d5", state: "CANCELLED", kind: "LINUX", stopReason: "AGENT")
        }
        XCTAssertEqual(cancelledLinux?.title, "Sandbox cancelled")
        XCTAssertEqual(cancelledLinux?.tone, .neutral)
        XCTAssertEqual(cancelledLinux?.summary, "orbit-sandbox · stopped by an agent")
        XCTAssertEqual(cancelledLinux?.facts.first, OrbitEventFact(label: "Status", value: "Cancelled: stopped by an agent"))

        let failedSandbox = OrbitEvent.parseWrittenNotice(Self.sandbox) { _ in
            SessionSandbox(id: "a0c354d6-fe4a-4421-a843-d7f60b9054d5", state: "FAILED", kind: "LINUX", failure: "STARTING: pod evicted.")
        }
        XCTAssertEqual(failedSandbox?.title, "Sandbox failed")
        XCTAssertEqual(failedSandbox?.tone, .error)
        XCTAssertEqual(failedSandbox?.summary, "orbit-sandbox · pod evicted")
    }

    /// A Windows sandbox's running notice read against what the session's list says of it later, as web
    /// `parseSandboxNotice` reads it (W7): a reset, a stop, and the stop that deleted its files.
    func testWrittenNoticeReconcilesWindowsSandboxes() {
        let text = "Sandbox 62IYPZY9VidKktIJZ8pazi is running, registry.example/win11@sha256:cccc (sha256:cccc), until 2026-12-10T19:05:23.839Z."
        func read(_ state: String, _ reason: String? = nil, kind: String = "WINDOWS") -> OrbitWrittenNotice? {
            OrbitEvent.parseWrittenNotice(text) { _ in
                SessionSandbox(id: "62IYPZY9VidKktIJZ8pazi", state: state, kind: kind, profile: "win11-dev", stopReason: reason)
            }
        }
        XCTAssertEqual(read("RUNNING")?.title, "Sandbox running")
        XCTAssertEqual(read("STOPPING")?.title, "Sandbox resetting")
        XCTAssertEqual(read("STOPPING")?.facts.first, OrbitEventFact(label: "Status", value: "Resetting"))
        XCTAssertEqual(read("STOPPING", "AGENT")?.title, "Sandbox stopping")
        let purged = read("PURGED", "OWNER")
        XCTAssertEqual(purged?.title, "Sandbox stopped")
        XCTAssertEqual(purged?.tone, .neutral)
        XCTAssertEqual(purged?.summary, "win11 · stopped by you")
        XCTAssertEqual(purged?.facts.first, OrbitEventFact(label: "Status", value: "Stopped: stopped by you · files deleted"))
        let purgedNoReason = read("PURGED")
        XCTAssertEqual(purgedNoReason?.title, "Sandbox stopped")
        XCTAssertEqual(purgedNoReason?.summary, "win11 · files deleted")
        // A macOS one's read the same.
        XCTAssertEqual(read("STOPPING", kind: "MACOS")?.title, "Sandbox resetting")
        XCTAssertEqual(read("PURGED", kind: "MACOS")?.facts.first, OrbitEventFact(label: "Status", value: "Stopped · files deleted"))
    }

    func testWrittenNoticeReconcilesQueuedSandboxesOnceTheyLeaveQueue() {
        let queuedText = "Sandbox 3gV702ZoFMWO5M1Dh9i5Dx is queued: Orbit Cloud has no room for it right now. Position 1. It starts when room frees."

        let stillQueued = OrbitEvent.parseWrittenNotice(queuedText) { _ in
            SessionSandbox(id: "3gV702ZoFMWO5M1Dh9i5Dx", state: "QUEUED", kind: "LINUX")
        }
        XCTAssertEqual(stillQueued?.title, "Sandbox queued")
        XCTAssertEqual(stillQueued?.summary, "Position 1 · waiting for room")

        let starting = OrbitEvent.parseWrittenNotice(queuedText) { _ in
            SessionSandbox(id: "3gV702ZoFMWO5M1Dh9i5Dx", state: "STARTING", kind: "LINUX")
        }
        XCTAssertEqual(starting?.title, "Sandbox starting")
        XCTAssertEqual(starting?.summary, "Left queue · starting")
        XCTAssertEqual(starting?.tone, .neutral)
        XCTAssertEqual(starting?.facts.first, OrbitEventFact(label: "Status", value: "Starting"))

        let running = OrbitEvent.parseWrittenNotice(queuedText) { _ in
            SessionSandbox(id: "3gV702ZoFMWO5M1Dh9i5Dx", state: "RUNNING", kind: "LINUX")
        }
        XCTAssertEqual(running?.title, "Sandbox running")
        XCTAssertEqual(running?.summary, "Left queue · running")
        XCTAssertEqual(running?.tone, .ok)

        let cancelled = OrbitEvent.parseWrittenNotice(queuedText) { _ in
            SessionSandbox(id: "3gV702ZoFMWO5M1Dh9i5Dx", state: "CANCELLED", kind: "LINUX", stopReason: "OWNER")
        }
        XCTAssertEqual(cancelled?.title, "Sandbox cancelled")
        XCTAssertEqual(cancelled?.summary, "Left queue · stopped by you")
        XCTAssertEqual(cancelled?.tone, .neutral)

        let failed = OrbitEvent.parseWrittenNotice(queuedText) { _ in
            SessionSandbox(id: "3gV702ZoFMWO5M1Dh9i5Dx", state: "FAILED", kind: "LINUX", failure: "SANDBOX_NO_CAPACITY: too large.")
        }
        XCTAssertEqual(failed?.title, "Sandbox failed")
        XCTAssertEqual(failed?.summary, "too large")
        XCTAssertEqual(failed?.tone, .error)
    }

    /// Board sandbox-running-notice, as the web draws it (`orbitWrittenNotice.ts`): the wait on the line, and the
    /// time left, the wait on Orbit Cloud, the short digest and the sandbox to copy or open in its fields.
    func testARunningNoticeSaysItsWaitTimeLeftDigestAndSandbox() throws {
        let hex = "68ecb629791cf3df178edeb8b9dd4b5254b988b6aacaaeb24f615e850eec8577"
        let pinned = "Sandbox 5NGGsKsrfBiukDGWGjLTcY is running, 10.66.0.3:30500/orbit-sandbox@sha256:\(hex), "
            + "until 2026-12-16T10:35:15.415Z. It waited 27 s for room."
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-16T02:36:00Z"))
        let parsed = try XCTUnwrap(OrbitEvent.parseWrittenNotice(pinned, now: now))
        XCTAssertEqual(parsed.badge, "waited 27 s")
        XCTAssertEqual(parsed.facts.map(\.label), ["Runs until", "Waited", "Image", "Sandbox"])
        XCTAssertTrue(parsed.facts[0].value.hasSuffix(", in 7 h 59 min"), parsed.facts[0].value)
        XCTAssertEqual(parsed.facts[1], OrbitEventFact(label: "Waited", value: "27 s for room on Orbit Cloud"))
        XCTAssertEqual(parsed.facts[2], OrbitEventFact(label: "Image", value: "orbit-sandbox", mono: true, detail: "sha256:68ecb629…"))
        XCTAssertEqual(parsed.facts[3], OrbitEventFact(label: "Sandbox", value: "5NGGsKsrfBiukDGWGjLTcY", mono: true,
                                                       sandboxId: "5NGGsKsrfBiukDGWGjLTcY"))

        // The older text named the digest twice; it still reads once.
        let older = pinned.replacingOccurrences(of: "@sha256:\(hex),", with: "@sha256:\(hex) (sha256:\(hex)),")
        XCTAssertEqual(OrbitEvent.parseWrittenNotice(older, now: now)?.facts[2].detail, "sha256:68ecb629…")

        // No wait, no tag; a stop time that has passed, no time left.
        let later = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-16T11:00:00Z"))
        let quiet = try XCTUnwrap(OrbitEvent.parseWrittenNotice(pinned.replacingOccurrences(of: " It waited 27 s for room.", with: ""), now: later))
        XCTAssertNil(quiet.badge)
        XCTAssertFalse(quiet.facts[0].value.contains(", in "), quiet.facts[0].value)

        XCTAssertEqual(OrbitEvent.timeLeft("2026-12-16T02:36:30Z", now: now), "in less than a minute")
        XCTAssertEqual(OrbitEvent.timeLeft("2026-12-16T02:48:00Z", now: now), "in 12 min")
        XCTAssertEqual(OrbitEvent.timeLeft("2026-12-16T04:36:00Z", now: now), "in 2 h")
        XCTAssertNil(OrbitEvent.timeLeft("2026-12-16T02:00:00Z", now: now))
    }

    func testTheRowAsksTheWrittenLineAfterTheGenericOneAndBeforeTheBubble() throws {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var code: String?
        for _ in 0..<12 {
            let url = dir.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/UserTurnRow.swift")
            if FileManager.default.fileExists(atPath: url.path) { code = try String(contentsOf: url, encoding: .utf8); break }
            dir = dir.deletingLastPathComponent()
        }
        let row = try XCTUnwrap(code, "UserTurnRow.swift was not found above this test file")
        func at(_ s: String) throws -> String.Index { try XCTUnwrap(row.range(of: s), s).lowerBound }
        let written = try at("} else if queued == nil, OrbitEvent.drawsWritten(b) {")
        XCTAssertLessThan(try at("} else if queued == nil, OrbitEvent.draws(b) {"), written)
        XCTAssertLessThan(written, try at("} else if let sender = b.externalSender {"))
    }
}
