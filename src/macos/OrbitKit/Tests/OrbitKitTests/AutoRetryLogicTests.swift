import XCTest
@testable import OrbitKit

/// What the auto-retry card says and offers, across the states one outage moves through: armed →
/// firing → gave up, plus the two the user can cause (switched off, and the session moving on).
final class AutoRetryLogicTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_000_000)
    private let quotaMsg = "You've hit your session limit · resets 6:20pm (Europe/Berlin)"
    private let apiMsg = "API Error: 529 {\"type\":\"overloaded_error\",\"message\":\"Overloaded\"}"

    private func notice(_ variant: AutoRetryNotice.Variant, stale: Bool = false,
                        afterUserMsg: Bool = false) -> AutoRetryNotice {
        AutoRetryNotice(id: "i1", message: variant == .quota ? quotaMsg : apiMsg,
                        variant: variant, seq: 7, stale: stale, afterUserMsg: afterUserMsg)
    }

    private func state(_ n: AutoRetryNotice, live: Bool = true, retryAt: Date? = nil,
                       attempts: Int = 0, hasRetryText: Bool = true, nothingToResend: Bool = false,
                       takenOver: TaskRunHandoff.Conflict? = nil) -> AutoRetryLogic.State {
        AutoRetryLogic.state(notice: n, live: live, retryAt: retryAt, attempts: attempts,
                             provider: "deepseek", runnerName: "wikova", hasRetryText: hasRetryText,
                             nothingToResend: nothingToResend,
                             now: now, takenOver: takenOver, rand: { 0 })
    }

    /// The answer a Retry gets once the task has moved on to another run.
    private var handedOver: TaskRunHandoff.Conflict {
        TaskRunHandoff.readConflict(APIError.http(status: 409, body: """
        {"code":"TASK_ALREADY_RUNNING","taskId":"5Tkrnx1kbOyLZdlRiVN4Og",
         "conflictingSessionId":"6vVUlXGyjjJEQtxymaTkCM","conflictingSessionStatus":"RUNNING",
         "message":"task 5Tkr… could not be started: session 6vVU… (RUNNING) holds its execution claim"}
        """))!
    }

    /// While a retry is armed the card is a status, not an alarm: neutral, counting down, with the
    /// switch offered so it can be turned off.
    func testArmedQuotaIsNeutralAndCountsDown() {
        let s = state(notice(.quota), retryAt: now.addingTimeInterval(660))
        XCTAssertTrue(s.armed)
        XCTAssertFalse(s.firing)
        XCTAssertFalse(s.needsYou, "handled — nothing is being asked of the reader")
        XCTAssertEqual(s.title, "5-hour limit reached")
        XCTAssertEqual(s.body, "The 5-hour quota for deepseek on “wikova” is used up.")
        XCTAssertEqual(s.countdown, "in 11 min")
        XCTAssertTrue(s.showsResetAt, "a quota leads with the moment its window resets")
        XCTAssertFalse(s.showsMessage, "the quota's own sentence is already restated in the body")
        XCTAssertTrue(s.showsAutoRow)
        XCTAssertEqual(s.retryNowTitle, "Retry now anyway")
        XCTAssertEqual(s.retryNowNote, "The quota hasn’t reset yet — this will likely fail again.")
    }

    /// The same states in Simplified Chinese: every line the card draws comes from the catalog.
    func testTheCardSpeaksTheReadersLanguage() {
        func zh(_ n: AutoRetryNotice, retryAt: Date? = nil, attempts: Int = 0, nothingToResend: Bool = false,
                cursor: AutoRetryLogic.CursorQuota? = nil) -> AutoRetryLogic.State {
            AutoRetryLogic.state(notice: n, live: true, retryAt: retryAt, attempts: attempts, provider: "deepseek",
                                 runnerName: "wikova", hasRetryText: true, nothingToResend: nothingToResend, now: now,
                                 cursor: cursor, timeZone: TimeZone(identifier: "UTC")!, l10n: OrbitL10n(.zhHans), rand: { 0 })
        }
        let armed = zh(notice(.quota), retryAt: now.addingTimeInterval(660))
        XCTAssertEqual(armed.title, "已达到 5 小时用量上限")
        XCTAssertTrue(armed.body.contains("“wikova”上 deepseek 的"), armed.body)
        XCTAssertFalse(armed.autoLabel.contains("Auto-retry"))
        XCTAssertFalse(armed.autoDetail.contains("server"))
        XCTAssertEqual(OrbitL10n(.zhHans).countdownWords(armed.countdown ?? ""), "11 分钟后")
        let gaveUp = zh(notice(.apiError), attempts: 3)
        XCTAssertFalse(gaveUp.body.contains("Tried"), gaveUp.body)
        let continues = zh(notice(.apiError), nothingToResend: true)
        XCTAssertEqual(continues.retryNowNote, "将发送“\(AutoRetryLogic.continueMessage)”",
                       "what the press sends is the platform's own sentence, whatever the card's language")
        let cursor = zh(notice(.quota), cursor: .init(account: "Default", plan: "Free", resetsAt: "2026-10-03T00:00:00Z"))
        XCTAssertTrue(cursor.cursorAnswer?.contains("10月3日") == true, cursor.cursorAnswer ?? "")
        XCTAssertFalse(AutoRetryLogic.cursorElsewhereLink("Team", l10n: OrbitL10n(.zhHans)).contains("start"))
    }

    /// A provider error leads with the error itself — which one it was is the only thing the reader
    /// can act on if it keeps happening — and its couple of minutes need no absolute time.
    func testArmedApiErrorShowsTheErrorVerbatim() {
        let s = state(notice(.apiError), retryAt: now.addingTimeInterval(30))
        XCTAssertEqual(s.title, "Provider unavailable")
        XCTAssertEqual(s.body, "The deepseek API could not answer — nothing about your message caused it.")
        XCTAssertTrue(s.showsMessage)
        XCTAssertFalse(s.showsResetAt)
        XCTAssertEqual(s.countdown, "in 30 sec")
        XCTAssertEqual(s.autoLabel, "Auto-retry — this usually clears")
    }

    /// Its moment has passed: the server is re-sending right now, so the card stops offering a
    /// manual retry that would race it.
    func testFiringDropsTheManualRetry() {
        let s = state(notice(.apiError), retryAt: now.addingTimeInterval(-1))
        XCTAssertTrue(s.firing)
        XCTAssertFalse(s.armed)
        XCTAssertFalse(s.needsYou, "something IS happening — this is not the reader's problem yet")
        XCTAssertNil(s.retryNowTitle)
        XCTAssertNil(s.countdown)
    }

    /// Nothing armed and the attempts spent: the ball is back in the user's court, so the card
    /// escalates and stops offering a switch that would do nothing.
    func testGaveUpEscalatesAndOffersNoSwitch() {
        let s = state(notice(.apiError), retryAt: nil, attempts: 3)
        XCTAssertTrue(s.gaveUp)
        XCTAssertTrue(s.needsYou)
        XCTAssertFalse(s.canArm)
        XCTAssertFalse(s.showsAutoRow)
        XCTAssertEqual(s.title, "Auto-retry gave up")
        XCTAssertEqual(s.body, "Tried 3 times — the API is still failing. Over to you.")
        XCTAssertEqual(s.retryNowTitle, "Retry now")
    }

    /// Antigravity's dropped connection (production, 2026-12-04): the card names the runner and its
    /// network, says nothing ran, and words the press-anyway note as the connection (web parity).
    func testDroppedConnectionNamesTheRunnerAndItsNetwork() {
        let dropped = AutoRetryNotice(
            id: "i2",
            message: "agent executor error: generating and executing: request failed: Post \"https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse\": write tcp 198.18.0.1:51987->198.18.14.125:443: write: broken pipe",
            variant: .apiError, seq: 7, stale: false, afterUserMsg: false)
        let armed = state(dropped, retryAt: now.addingTimeInterval(30))
        XCTAssertEqual(armed.title, "Connection dropped")
        XCTAssertEqual(armed.body, "The connection from “wikova” to Google broke before the model answered — "
            + "nothing about your message caused it, and nothing ran. If this keeps happening, check that machine’s proxy or VPN.")
        XCTAssertTrue(armed.showsMessage)
        XCTAssertEqual(armed.retryNowNote, "The connection may still drop — this could fail again.")
        let gaveUp = state(dropped, retryAt: nil, attempts: 3)
        XCTAssertEqual(gaveUp.title, "Auto-retry gave up")
        XCTAssertEqual(gaveUp.body, "Tried 3 times — the connection to Google still drops. Check “wikova”’s network, then retry.")
        // Any other provider error keeps the provider's wording.
        XCTAssertEqual(state(notice(.apiError), retryAt: now.addingTimeInterval(30)).title, "Provider unavailable")
    }

    /// Antigravity's network-issue sentence (a user's session, 2026-12-16): the card names the runner
    /// reaching Google but, unlike a dropped connection, does not promise that nothing ran (web parity).
    func testNetworkIssueNamesTheRunnerReachingGoogle() {
        let issue = AutoRetryNotice(
            id: "i3", message: "There was a network issue connecting to the server, please try again.",
            variant: .apiError, seq: 7, stale: false, afterUserMsg: false)
        let armed = state(issue, retryAt: now.addingTimeInterval(30))
        XCTAssertEqual(armed.title, "Can’t reach Google")
        XCTAssertEqual(armed.body, "“wikova” couldn’t reach Google’s server — nothing about your message caused it. "
            + "If this keeps happening, check that machine’s proxy or VPN.")
        XCTAssertTrue(armed.showsMessage)
        XCTAssertEqual(armed.retryNowNote, "The connection may still drop — this could fail again.")
        XCTAssertFalse(armed.offersOtherModel, "no model fixes the network")
        let gaveUp = state(issue, retryAt: nil, attempts: 3)
        XCTAssertEqual(gaveUp.title, "Auto-retry gave up")
        XCTAssertEqual(gaveUp.body, "Tried 3 times — “wikova” still can’t reach Google. Check its network, then retry.")
    }

    func testAntigravityAbnormalExitAndCheckoutInspectNameTheRunner() {
        let exited = AutoRetryNotice(
            id: "i4", message: "Antigravity exited with code 2 before finishing the turn",
            variant: .apiError, seq: 8, stale: false, afterUserMsg: false)
        let exitedArmed = state(exited, retryAt: now.addingTimeInterval(30))
        XCTAssertEqual(exitedArmed.title, "Antigravity exited unexpectedly")
        XCTAssertEqual(exitedArmed.body, "Antigravity stopped on “wikova” before finishing the turn — nothing about your message caused it. "
            + "If this keeps happening, check that machine’s memory and disk space.")
        XCTAssertEqual(exitedArmed.retryNowNote, "The runner may still be under load — this could fail again.")
        XCTAssertFalse(exitedArmed.offersOtherModel)
        let exitedGaveUp = state(exited, retryAt: nil, attempts: 3)
        XCTAssertEqual(exitedGaveUp.body, "Tried 3 times — Antigravity keeps exiting on “wikova”. Check its memory and disk space, then retry.")

        let inspect = AutoRetryNotice(
            id: "i5", message: "cannot safely inspect the checkout's .agents configuration: inspect \"/home/orbit/orbit/.git\": stat /home/orbit/orbit/.git: input/output error",
            variant: .apiError, seq: 9, stale: false, afterUserMsg: false)
        let inspectArmed = state(inspect, retryAt: now.addingTimeInterval(30))
        XCTAssertEqual(inspectArmed.title, "Couldn’t read the checkout")
        XCTAssertEqual(inspectArmed.body, "“wikova” hit a filesystem error while checking the checkout before starting — "
            + "nothing about your message caused it, and nothing ran. If this keeps happening, check that machine’s disk.")
        XCTAssertEqual(inspectArmed.retryNowNote, "The disk error may not have cleared — this could fail again.")
        XCTAssertFalse(inspectArmed.offersOtherModel)
        let inspectGaveUp = state(inspect, retryAt: nil, attempts: 3)
        XCTAssertEqual(inspectGaveUp.body, "Tried 3 times — “wikova” still can’t read the checkout. Check its disk, then retry.")
    }

    /// Switched off by the user: still open, still theirs to move, but flippable — and the re-armed
    /// instant is re-derived from the same reply the server read it off.
    func testSwitchedOffCanBePutBack() {
        let s = state(notice(.quota), retryAt: nil, attempts: 1)
        XCTAssertFalse(s.armed)
        XCTAssertTrue(s.needsYou)
        XCTAssertTrue(s.canArm)
        XCTAssertTrue(s.showsAutoRow, "off is rendered, not implied by the row disappearing")
        XCTAssertEqual(s.autoDetail, "Off — nothing will re-send until you do.")
        XCTAssertNotNil(s.rearmAt)
        XCTAssertTrue(s.body.hasSuffix("Auto-retry is off."))
    }

    /// A Codex quota names no zone, so no moment can be determined — the switch is not offered
    /// rather than offered dead.
    func testNoParsableResetMeansNoRearm() {
        let n = AutoRetryNotice(id: "i1", message: "You've hit your usage limit. Try again later.",
                                variant: .quota, seq: 3)
        let s = state(n, retryAt: nil)
        XCTAssertNil(s.rearmAt)
        XCTAssertFalse(s.canArm)
        XCTAssertFalse(s.showsAutoRow)
    }

    /// A card the session moved past is history: no countdown, no controls, no alarm — even while
    /// the session has a retry armed for a LATER failure.
    func testStaleCardIsHistoryNotAnAlarm() {
        let s = state(notice(.quota, stale: true), live: false, retryAt: now.addingTimeInterval(600))
        XCTAssertFalse(s.armed)
        XCTAssertFalse(s.needsYou)
        XCTAssertFalse(s.showsAutoRow)
        XCTAssertNil(s.countdown)
        XCTAssertNil(s.retryNowTitle)
    }

    /// The bubble that would be re-sent sits directly above — quoting it inside the card is the
    /// same sentence twice, and it is the tallest thing in there.
    func testQuoteIsSuppressedWhenTheMessageIsRightAbove() {
        XCTAssertFalse(state(notice(.quota, afterUserMsg: true)).quotesRetryText)
        XCTAssertTrue(state(notice(.quota, afterUserMsg: false)).quotesRetryText)
        XCTAssertFalse(state(notice(.quota), hasRetryText: false).quotesRetryText,
                       "nothing to re-send — a first-run failure whose prompt never became a bubble")
    }

    /// A limit that killed a turn nobody sent: nothing of anybody's is waiting to go out — the
    /// reader's own message was answered long before the turn that failed — and the server said so.
    /// Every verb on the card is Continue then, and the one promise it can make is which sentence
    /// the press sends, because that sentence is the platform's and goes out in the reader's name.
    func testNothingToResendTurnsEveryVerbIntoAContinue() {
        let s = state(notice(.quota), hasRetryText: false, nothingToResend: true)
        XCTAssertTrue(s.continues)
        XCTAssertTrue(s.needsYou, "nothing is going to move this by itself")
        XCTAssertEqual(s.title, "5-hour limit reached")
        XCTAssertEqual(s.body, "The 5-hour quota for deepseek on “wikova” is used up. "
                       + "Nothing to re-send — the limit landed on a turn that wasn’t yours.")
        XCTAssertFalse(s.body.hasSuffix("Auto-retry is off."),
                       "a switch position is not why this card has no Retry to offer")
        XCTAssertEqual(s.retryNowTitle, "Continue")
        XCTAssertEqual(s.retryNowNote, "Sends “Continue where you left off.”")
        XCTAssertEqual(s.autoLabel, "Continue when the quota resets")
        XCTAssertEqual(s.autoDetail, "Off — nothing will continue until you do.")
        XCTAssertFalse(s.quotesRetryText, "there is nothing of the reader's to quote")
    }

    /// The provider-error spelling of the same card, and the two places the verb changes: the
    /// switch's label and the line the card draws while its moment passes.
    func testAProviderErrorWithNothingToResendAlsoContinues() {
        let s = state(notice(.apiError), hasRetryText: false, nothingToResend: true)
        XCTAssertEqual(s.title, "Provider unavailable")
        XCTAssertEqual(s.body, "The deepseek API could not answer — nothing about your message "
                       + "caused it. Nothing to re-send — the failure landed on a turn that wasn’t yours.")
        XCTAssertEqual(s.autoLabel, "Continue — this usually clears")
        XCTAssertEqual(s.retryNowTitle, "Continue")
        XCTAssertEqual(state(notice(.apiError), retryAt: now.addingTimeInterval(-1),
                             hasRetryText: false, nothingToResend: true).firingText,
                       "Continuing — picking up where it left off…")
    }

    /// Armed, the card is neutral and counts down to the continue — and the manual one is still
    /// offered, under its own name and with the caveat that the window has not actually reset.
    func testArmedContinueCountsDownInItsOwnWords() {
        let s = state(notice(.quota), retryAt: now.addingTimeInterval(3 * 3600),
                      hasRetryText: false, nothingToResend: true)
        XCTAssertTrue(s.armed)
        XCTAssertFalse(s.needsYou, "handled — the server is going to pick this session back up")
        XCTAssertTrue(s.continues, "and it is still a continue: nothing is being re-sent")
        XCTAssertEqual(s.countdown, "in 3 hr")
        XCTAssertEqual(s.retryNowTitle, "Continue now anyway")
        XCTAssertEqual(s.retryNowNote, "The quota hasn’t reset yet — this will likely fail again.")
        XCTAssertEqual(s.autoDetail, "Runs on the server — you don't have to stay here.")
    }

    /// Its moment has passed: the card stops offering a manual press that would race the server,
    /// exactly as the re-send card does — and says what is actually happening.
    func testAFiringContinueDropsTheManualPress() {
        let s = state(notice(.quota), retryAt: now.addingTimeInterval(-1),
                      hasRetryText: false, nothingToResend: true)
        XCTAssertTrue(s.firing)
        XCTAssertNil(s.retryNowTitle)
        XCTAssertEqual(s.firingText, "Continuing — picking up where it left off…")
    }

    /// Five continues that never got through hand the session back the way any spent retry does: no
    /// switch to re-arm, and the one control left is the continue by hand.
    func testASpentContinueStillOffersItselfByHand() {
        let s = state(notice(.quota), attempts: 5, hasRetryText: false, nothingToResend: true)
        XCTAssertTrue(s.gaveUp)
        XCTAssertFalse(s.showsAutoRow)
        XCTAssertEqual(s.title, "Auto-retry gave up")
        XCTAssertEqual(s.retryNowTitle, "Continue")
    }

    /// A card the session has moved past is history whatever the server says about re-sending: no
    /// Continue to press on an outage that is over.
    func testAStaleCardDoesNotOfferAContinue() {
        let s = state(notice(.quota, stale: true), live: false, hasRetryText: false,
                      nothingToResend: true)
        XCTAssertFalse(s.continues)
        XCTAssertNil(s.retryNowTitle)
        XCTAssertNil(s.retryNowNote)
    }

    /// Seconds matter: a provider-error retry is 30 seconds out, and rounding that up to "in 1 min"
    /// reads as a countdown that isn't moving.
    func testCountdownWording() {
        XCTAssertEqual(AutoRetryLogic.countdownText(seconds: 27), "in 27 sec")
        XCTAssertEqual(AutoRetryLogic.countdownText(seconds: 0.4), "in 1 sec")
        XCTAssertEqual(AutoRetryLogic.countdownText(seconds: 61), "in 2 min")
        XCTAssertEqual(AutoRetryLogic.countdownText(seconds: 3 * 3600), "in 3 hr")
        XCTAssertEqual(AutoRetryLogic.countdownText(seconds: 3 * 86_400), "in 3 days")
    }

    /// Naming the wrong window tells the user to wait days for a quota that comes back in hours.
    func testQuotaWindowIsNamedByItsLength() {
        XCTAssertEqual(AutoRetryLogic.quotaWindow("You've hit your session limit · resets 6pm (UTC)").title,
                       "5-hour limit reached")
        XCTAssertEqual(AutoRetryLogic.quotaWindow("You've hit your 5-hour limit · resets 6pm (UTC)").title,
                       "5-hour limit reached")
        XCTAssertEqual(AutoRetryLogic.quotaWindow("You've hit your weekly limit · resets 1pm (UTC)").title,
                       "Weekly limit reached")
        XCTAssertEqual(AutoRetryLogic.quotaWindow("You've hit your usage limit.").title,
                       "Usage limit reached")
    }

    /// A limit on one model, verbatim from a Claude Code session on 2026-12-04 (web `quotaLimitModel`).
    func testAModelsOwnLimitIsNamedByTheModel() {
        let fable = "You've hit your Fable limit · resets Dec 9, 6am (Asia/Shanghai). Switch to another model, "
            + "or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue."
        XCTAssertTrue(EngineErrors.isUsageLimitErrorText(fable))
        XCTAssertEqual(EngineErrors.quotaLimitModel(fable), "Fable")
        XCTAssertNil(EngineErrors.quotaLimitModel("You've hit your weekly limit · resets 1pm (UTC)"))
        XCTAssertEqual(AutoRetryLogic.quotaWindow(fable).title, "Fable limit reached")
        XCTAssertEqual(AutoRetryLogic.quotaWindow(fable).what, "The Fable quota")
    }

    /// The card stops offering a re-send once somebody else is already doing the work.
    ///
    /// This is why the refusal belongs to the CARD and not to a status line that flashes past:
    /// Retry is the card's own control, and an answer that only appeared somewhere else for a
    /// moment left the card exactly as it was — still offering the button, still reading as though
    /// nothing had happened, which is indistinguishable from a press that did nothing. What has
    /// stopped being true is the card's own claim ("this failed and can be re-sent").
    func testARetryThatMeetsANewerRunTurnsTheCardIntoThatAnswer() throws {
        let before = state(notice(.apiError))
        XCTAssertEqual(before.retryNowTitle, "Retry now",
                       "precondition: this is the card that offers the press")
        XCTAssertNil(before.takenOver)

        let after = state(notice(.apiError), takenOver: handedOver)
        XCTAssertEqual(after.takenOver?.kind, .held)
        XCTAssertEqual(after.takenOver?.title, TaskRunHandoff.heldTitle)
        XCTAssertEqual(after.takenOver?.sessionID, "6vVUlXGyjjJEQtxymaTkCM",
                       "the card carries the run to open, so the way out is one press")
        XCTAssertNil(after.retryNowTitle, "a button whose only possible answer is that same 409")
        XCTAssertNil(after.retryNowNote)
        XCTAssertFalse(after.quotesRetryText, "nothing here is going to re-send those words")
    }

    /// An armed retry that has come due says "re-sending your message…" — which is a promise, and
    /// it is false once the task has been taken over. Both lines at once would have the card
    /// claiming to be doing the thing it just declined to do.
    func testTheReSendingLineIsNotShownOverARunThatHasTheTask() {
        let firing = state(notice(.apiError), retryAt: now.addingTimeInterval(-1))
        XCTAssertTrue(firing.firing, "precondition: its moment has passed")

        let takenOver = state(notice(.apiError), retryAt: now.addingTimeInterval(-1),
                              takenOver: handedOver)
        XCTAssertFalse(takenOver.firing)
        XCTAssertNotNil(takenOver.takenOver)
    }

    /// Only a card with a session behind it can be taken over. A stale card is history — the
    /// session went on — and the share page has no console at all; neither has a Retry to withdraw,
    /// and putting a "go to the live run" card on one would invent a present tense it does not have.
    func testAStaleCardIsHistoryRatherThanTakenOver() {
        XCTAssertNil(state(notice(.apiError, stale: true), live: false,
                           takenOver: handedOver).takenOver)
    }

    /// Antigravity's relative "Resets in 40m27s." anchors to the error event's timestamp so toggling
    /// auto-retry back on later does not drift the reset forward, and hides the switch once past it.
    func testAntigravityRelativeQuotaResetAnchorsToEventTimestamp() {
        let msg = "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 40m27s."
        let emittedAt = now.addingTimeInterval(-10 * 60)
        let active = AutoRetryLogic.state(
            notice: AutoRetryNotice(id: "n", message: msg, variant: .quota, seq: 1, ts: emittedAt),
            live: true, retryAt: nil, attempts: 0, provider: "Antigravity CLI",
            runnerName: "HPC", hasRetryText: true, now: now,
        )
        XCTAssertTrue(active.canArm)
        XCTAssertEqual(active.rearmAt, emittedAt.addingTimeInterval(40 * 60 + 27))

        let expired = AutoRetryLogic.state(
            notice: AutoRetryNotice(id: "n", message: msg, variant: .quota, seq: 1, ts: now.addingTimeInterval(-60 * 60)),
            live: true, retryAt: nil, attempts: 0, provider: "Antigravity CLI",
            runnerName: "HPC", hasRetryText: true, now: now,
        )
        XCTAssertFalse(expired.canArm)
        XCTAssertNil(expired.rearmAt)
    }
    /// A provider that could not answer on this model may answer on another (docs/mocks/agy-output-retries):
    /// the card offers the composer's next model wherever it offers Retry — never on a quota card or a
    /// dropped connection, and never once the re-send is on its way.
    func testProviderErrorOffersAnotherModel() {
        XCTAssertTrue(state(notice(.apiError), retryAt: now.addingTimeInterval(30)).offersOtherModel)
        XCTAssertTrue(state(notice(.apiError), retryAt: nil, attempts: 3).offersOtherModel, "gave up: still offered")
        XCTAssertTrue(state(notice(.apiError), hasRetryText: false, nothingToResend: true).offersOtherModel)
        XCTAssertFalse(state(notice(.quota), retryAt: now.addingTimeInterval(660)).offersOtherModel)
        XCTAssertFalse(state(notice(.apiError), retryAt: now.addingTimeInterval(-1)).offersOtherModel, "firing")
        XCTAssertFalse(state(notice(.apiError), hasRetryText: false).offersOtherModel, "nothing to re-send")
        XCTAssertFalse(state(notice(.apiError), live: false).offersOtherModel, "a stale card is history")
        XCTAssertFalse(state(notice(.apiError), takenOver: handedOver).offersOtherModel)
        let dropped = AutoRetryNotice(id: "i2", message: "agent executor error: generating and executing: request failed: write: broken pipe",
                                      variant: .apiError, seq: 7, stale: false, afterUserMsg: false)
        XCTAssertFalse(state(dropped, retryAt: now.addingTimeInterval(30)).offersOtherModel, "no model fixes the network")
        XCTAssertEqual(AutoRetryLogic.retryOnModelTitle("Gemini 3.1 Pro", continues: false), "Retry on Gemini 3.1 Pro")
        XCTAssertEqual(AutoRetryLogic.retryOnModelTitle("Gemini 3.1 Pro", continues: true), "Continue on Gemini 3.1 Pro")
    }

    /// The next model after the current one, wrapping round; never `default` or the current one.
    func testModelAfterCurrent() {
        let options = [ModelOption(id: "default", name: "Default"), ModelOption(id: "a", name: "A"),
                       ModelOption(id: "b", name: "B"), ModelOption(id: "c", name: "C")]
        XCTAssertEqual(AutoRetryLogic.modelAfterCurrent("a", in: options)?.id, "b")
        XCTAssertEqual(AutoRetryLogic.modelAfterCurrent("c", in: options)?.id, "a", "wraps round past default")
        XCTAssertNil(AutoRetryLogic.modelAfterCurrent("z", in: options), "not listed")
        XCTAssertNil(AutoRetryLogic.modelAfterCurrent("a", in: [ModelOption(id: "a", name: "A")]), "nothing else")
    }
}
