import XCTest
@testable import OrbitKit

/// `ComposerWords` says in the reader's language what OrbitKit's pure files write in English for the composer. What they
/// can hand it has to be a message it knows: one it does not would reach a Chinese reader in English, and nothing else
/// would say so. Each is read off the file that writes it, comes back unchanged in English, and in Chinese is the catalog's.
final class ComposerWordsTests: XCTestCase {
    private typealias Key = OrbitL10n.Sessions
    private let enWords = OrbitL10n(.en)
    private let zhWords = OrbitL10n(.zhHans)
    private var en: ComposerWords { ComposerWords(enWords) }
    private var zh: ComposerWords { ComposerWords(zhWords) }
    private let now = Date(timeIntervalSince1970: 1_790_000_000)

    private func isChinese(_ text: String) -> Bool {
        text.unicodeScalars.contains { (0x4E00...0x9FFF).contains($0.value) }
    }

    /// `english` comes back as it is in English, and in Chinese in Chinese.
    private func assertSaid(_ english: String, by say: (ComposerWords) -> (String) -> String,
                            file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(say(en)(english), english, file: file, line: line)
        XCTAssertTrue(isChinese(say(zh)(english)), "\(english.debugDescription) is not in the composer's words", file: file, line: line)
    }

    // MARK: the permission mode

    func testTheModesAndTheCapsulesReasons() throws {
        for mode in AgentDefaults.permissionModes {
            XCTAssertEqual(en.mode(mode), AgentDefaults.label(mode))
            XCTAssertTrue(isChinese(zh.mode(mode)), mode.rawValue)
        }
        func change(_ to: String, _ cause: String, secondsAgo: TimeInterval) -> SessionPermissionModeChange {
            SessionPermissionModeChange(fromMode: "auto", toMode: to, cause: cause, client: nil,
                                        at: ISO8601DateFormatter().string(from: now.addingTimeInterval(-secondsAgo)), seq: 1)
        }
        let opus = ModeFacts(intent: .auto, modelLabel: "Opus 5.5")
        let haiku = ModeFacts(intent: .auto, modelHasAuto: false, modelLabel: "Haiku 4.5")
        let plan = ModeFacts(intent: .plan, modelLabel: "Opus 5.5")
        let root = ModeFacts(intent: .bypass, modelLabel: "Opus 5.5", runsAsRoot: true)
        let haikuRoot = ModeFacts(intent: .bypass, modelHasAuto: false, modelLabel: "Haiku 4.5", runsAsRoot: true)
        let settled = change("default", "ENGINE_REPORT", secondsAgo: 5)
        func refusal(_ reason: String) -> PermissionModeRefusal {
            PermissionModeRefusal(seq: 2, at: settled.at, mode: "default", requested: "auto", reason: reason)
        }
        let capsules: [(ModeFacts, ModeCapsule, String)] = [
            (opus, ModeCapsule(facts: opus, actual: "default", latest: settled, now: now), Key.pickerModeSettledBelow),
            (opus, ModeCapsule(facts: opus, actual: "default", latest: settled, now: now.addingTimeInterval(90)), Key.pickerModeStillBelow),
            (plan, ModeCapsule(facts: plan, actual: "default", latest: nil, pickedAt: now, now: now), Key.pickerModeSwitching),
            (plan, ModeCapsule(facts: plan, actual: "default", latest: nil, now: now), Key.pickerModeNotSwitched),
            (root, ModeCapsule(facts: root, actual: "plan", latest: nil, now: now), Key.pickerModeAsked),
            (root, ModeCapsule(facts: root, actual: nil, latest: nil, now: now), Key.pickerModeRoot),
            (root, ModeCapsule(facts: root, actual: "auto", latest: nil, now: now), Key.pickerModeRootStarted),
            (haikuRoot, ModeCapsule(facts: haikuRoot, actual: nil, latest: nil, now: now), Key.pickerModeRootNoAuto),
            (haikuRoot, ModeCapsule(facts: haikuRoot, actual: "default", latest: nil, now: now), Key.pickerModeRootStartedNoAuto),
            (haiku, ModeCapsule(facts: haiku, actual: nil, latest: nil, now: now), Key.pickerModeNoAutoKept),
            (haiku, ModeCapsule(facts: haiku, actual: "default", latest: nil, now: now), Key.pickerModeNoAutoAsked),
            (opus, ModeCapsule(facts: opus, actual: "default", latest: settled, refusal: refusal(""), now: now), Key.pickerModeRefused),
            (opus, ModeCapsule(facts: opus, actual: "default", latest: settled, refusal: refusal("not on this plan."), now: now),
             Key.pickerModeRefusedReason),
        ]
        for (facts, capsule, key) in capsules {
            let reason = try XCTUnwrap(capsule.reason, key)
            XCTAssertEqual(en.reason(reason, facts: facts), reason, key)
            XCTAssertEqual(en.label(capsule), capsule.label, key)
            let said = zh.reason(reason, facts: facts)
            let intent = try XCTUnwrap(PermissionMode(rawValue: facts.shownIntent))
            let args: [String: OrbitL10n.Argument] = ["mode": .text(zh.mode(intent)), "model": .text(facts.modelLabel),
                                                     "reason": "not on this plan."]
            XCTAssertEqual(said.rest, zhWords.t(key, args), key)
            let ran = try XCTUnwrap(PermissionMode(rawValue: capsule.mode))
            XCTAssertTrue([Key.pickerModeRunningIn, Key.pickerModeStartsIn]
                .map { zhWords.t($0, ["mode": .text(zh.mode(ran))]) }.contains(said.lead), said.lead)
        }
        XCTAssertEqual(zh.label(capsules[0].1), "\(zh.mode(.default)) → \(zh.mode(.auto))")
        for (started, key) in [(true, Key.pickerModeNoAutoRuns), (false, Key.pickerModeNoAutoStarts)] {
            XCTAssertEqual(en.autoMenuNote(haiku, started: started), haiku.autoMenuNote(started: started))
            XCTAssertEqual(zh.autoMenuNote(haiku, started: started), zhWords.t(key, ["model": "Haiku 4.5"]))
            XCTAssertNil(zh.autoMenuNote(opus, started: started))
        }
    }

    // MARK: the model menu

    func testTheEffortsAndTheModelsNames() {
        for effort in Effort.allCases {
            XCTAssertEqual(en.effort(effort), effort.label)
            XCTAssertEqual(isChinese(zh.effort(effort)), effort != .ultra, effort.rawValue)
        }
        for name in ["Runtime default", "Managed by the provider", "Managed by OpenCode", "Managed by Pi", KeyNoModels.configured,
                     AgentDefaults.friendlyName("", engine: "dsh", provider: "dsh", catalog: nil, configured: nil)] {
            assertSaid(name) { $0.model }
        }
        XCTAssertEqual(zh.model("Opus 5.5"), "Opus 5.5", "a model keeps its name")
    }

    /// Why a credential can't run, and what its row is called: read off the engines' own answers.
    func testTheCredentialsAreSaidAndNamedOnesAreNot() throws {
        let reasons = [CursorRuntime.RunnerState.updateRunner, .unsupportedPlatform, .unsupportedVersion, .notInstalled].compactMap(\.label)
            + [DshRuntime.RunnerState.updateRunner, .unsupportedPlatform, .unsupportedVersion, .notInstalled].compactMap(\.label)
            + [SessionProviderChoices.piNoKeyReason, ClaudeRegionCopy.CLAUDE_REGION_NOT_SUPPORTED]
        for reason in reasons { assertSaid(reason) { words in { words.reason($0, fix: "") } } }
        assertSaid("Not signed in, sign in →") { words in { _ in words.reason("Not signed in", fix: ", sign in →") } }
        XCTAssertEqual(zh.reason("Not installed", fix: " →"), zhWords.t(OrbitL10n.Settings.runnerEngineNotInstalled) + " →")
        XCTAssertEqual(zh.signInReason("Not signed in"),
                       zhWords.t(Key.pickerSignInSuffix, ["reason": .text(zhWords.t(OrbitL10n.Settings.poolNotSignedIn))]))
        assertSaid(SessionProviderChoices.codexPoolOnClaudeNotice) { $0.word }

        let signedOut = RunnerEngineHealth(engine: "claude", installed: true, auth: "no")
        let login = try XCTUnwrap(SessionProviderChoices.providers(
            for: "claude", sources: ChoiceSources(configured: [], engines: [signedOut])).first)
        XCTAssertEqual(login.unavailable, "Not signed in")
        XCTAssertEqual(en.name(login), login.label)
        XCTAssertEqual(zh.name(login), zhWords.t(Key.pickerEffortDefault))
        XCTAssertEqual(zh.name(login, on: "claude"), "Claude Code")
        // A key or a pool somebody called by one of Orbit's words keeps its name.
        for kind in [ProviderChoice.Kind.key, .pool] {
            let named = ProviderChoice(slug: "k", label: "Default", kind: kind, brandKey: nil, modelLabel: "")
            XCTAssertEqual(zh.name(named), "Default")
            XCTAssertEqual(zh.providerValue(named, provider: "k", automatic: false, accountLabel: nil), "Default")
        }
        let workspaceKey = SessionProviderChoices.current(engine: "dsh", provider: "dsh", in: [], sources: ChoiceSources(configured: []))
        XCTAssertEqual(en.name(workspaceKey), "Workspace key")
        XCTAssertEqual(zh.name(workspaceKey), zhWords.t(Key.pickerWorkspaceKey))
    }

    // MARK: why the box cannot send

    func testEveryReasonTheBoxCannotSend() {
        let reasons: [SessionResumeBlockedReason?] = [.trashed, .ending, .notTerminal, .notStarted, .missingContext, .noRunner,
                                                      .runnerOffline, .unknown, nil]
        for reason in reasons {
            let capabilities = SessionCapabilities(canSend: false, canResume: false, resumeBlockedReason: reason,
                                                   canComplete: false, canRestore: false)
            for status in [RunStatus.running, .cancelled] {
                let message = ComposerLogic.blockedMessage(status: status, capabilities: capabilities)
                XCTAssertNotNil(message)
                assertSaid(message ?? "") { $0.word }
            }
        }
        XCTAssertEqual(zh.word("Something the server wrote."), "Something the server wrote.")
    }

    /// What a card's reply asks for, and what the bar over the box says it is about. The agent reads the English.
    func testEveryReplyACardArms() {
        let placeholders = ["Type your reply to Claude…", Approvals.declinePlaceholder, OwnerConfirmations.sendBackLabel,
                            EvidenceDecisions.sendBackLabel, ExceptionCards.chatPlaceholder, OwnerRequests.chatPlaceholder,
                            MainCheckoutCopy.askPlaceholder]
            + [SettlementQuestion.start, .criteriaChange, .confirmation].map { AcceptanceConfirmations.planChangePlaceholder(for: $0) }
        for placeholder in placeholders { assertSaid(placeholder) { $0.word } }

        let tools = ["orbit_dag_change", "orbit_blocker_resolve", "orbit_runner_delete", "orbit_agent_update",
                     "orbit_browser_clear_logins", "orbit_task_batch"]
        let phrases = tools.map { Approvals.decliningPrefix(toolName: $0) }
            + [OwnerConfirmations.sendingBackPrefix, EvidenceDecisions.sendingBackPrefix, AcceptanceConfirmations.planChangePrefix,
               ExceptionCards.chatPrefix, ExceptionCards.pauseChatPrefix, OwnerRequests.chatPrefix, "Replying to Claude’s question: "]
        XCTAssertEqual(Set(phrases).count, phrases.count)
        for phrase in phrases {
            assertSaid(phrase + "Fix login") { $0.replyBanner }
            XCTAssertTrue(zh.replyBanner(phrase + "Fix login").hasSuffix("Fix login"), phrase)
        }
        assertSaid("Replying to Claude’s question") { $0.replyBanner }
        XCTAssertEqual(zh.replyBanner("Something new: Fix login"), "Something new: Fix login")
    }

    // MARK: plan usage

    func testEveryWindowAndReading() throws {
        let used = PlanUsageWindow(utilization: 40)
        func codex(_ minutes: Int?) -> PlanUsageWindow { PlanUsageWindow(utilization: 40, windowDurationMins: minutes) }
        let spans = [5 * 60, 24 * 60, 7 * 24 * 60, 30 * 24 * 60, 365 * 24 * 60]
        let snapshots = [
            PlanUsageSnapshot(provider: "claude", fiveHour: used, sevenDay: used, sevenDayOpus: used, sevenDaySonnet: used),
            PlanUsageSnapshot(provider: "kimi", fiveHour: used, sevenDay: used, month: used),
            PlanUsageSnapshot(provider: "codex", primary: codex(nil), secondary: codex(nil)),
            PlanUsageSnapshot(provider: "cursor", includedUsage: PlanUsageIncludedUsage(period: "weekly", percentUsed: 40)),
            PlanUsageSnapshot(provider: "cursor", includedUsage: PlanUsageIncludedUsage(percentUsed: 40)),
            PlanUsageSnapshot(provider: "codex", rateLimits: [
                PlanUsageRateLimit(limitId: "other", limitName: "codex_other", primary: codex(300)),
                PlanUsageRateLimit(limitId: "wide", limitName: "codex_wide", primary: codex(300), secondary: codex(10_080))]),
        ] + spans.map { PlanUsageSnapshot(provider: "codex", primary: codex($0)) }
        for row in snapshots.flatMap(\.rows) {
            assertSaid(row.label) { $0.window }
            assertSaid(SessionProviderChoices.compactWindowLabel(row.label)) { $0.window }
            assertSaid(SessionProviderChoices.quotaText(row)) { $0.quota }
            if let bucket = row.groupLabel { assertSaid(bucket) { $0.windowGroup } }
        }
        XCTAssertEqual(zh.window("codex_other 5h limit"), "codex_other " + zhWords.t(Key.composerWindowFiveHourLimit))
        XCTAssertEqual(zh.window("Weekly · Opus"), zhWords.t(Key.composerWindowWeekly) + " · Opus")

        let buckets = PlanUsageSnapshot(provider: "antigravity", buckets: [
            PlanUsageBucket(id: "gemini-weekly", window: "weekly", remainingFraction: 0.5),
            PlanUsageBucket(id: "3p-5h", window: "5h", remainingFraction: 0.5)])
        buckets.rows.forEach { assertSaid($0.label) { $0.window } }
        let headers = PlanUsageDisplayGroup.group(buckets.rows, provider: "antigravity").compactMap(\.header)
        XCTAssertEqual(headers.map(en.windowGroup), headers)
        XCTAssertEqual(headers.map(zh.windowGroup), ["Gemini", zhWords.t(Key.composerThirdPartyModels)])

        let left = PlanUsageRow(key: "included", label: "Monthly limit", groupLabel: nil, window: PlanUsageWindow(utilization: 96), remaining: true)
        XCTAssertEqual(en.reading(left), "4% left")
        XCTAssertEqual(en.reading(left, inFull: true), "4% remaining")
        XCTAssertEqual(zh.reading(left, inFull: true), zhWords.t(Key.composerPercentRemaining, ["percent": "4"]))
        XCTAssertEqual(en.quota(SessionProviderChoices.quotaText(left)), "Monthly limit 4% left")
        let cents = try XCTUnwrap(PlanUsageSnapshot(provider: "cursor", includedUsage: PlanUsageIncludedUsage(
            period: "monthly", remainingCents: 1_234, limitCents: 2_000)).rows.first)
        XCTAssertEqual(en.reading(cents), cents.headline)
        XCTAssertEqual(zh.reading(cents), zhWords.t(Key.pickerCursorCentsLeft, ["amount": "$12.34"]))
        XCTAssertEqual(zh.reading(PlanUsageRow(key: "k", label: "5h limit", groupLabel: nil, window: used)), "40%")
        for quota in ["env key", "Spent"] { assertSaid(quota) { $0.quota } }
    }

    func testWhenAWindowResets() throws {
        let gmt = try XCTUnwrap(TimeZone(identifier: "GMT"))
        let iso = ISO8601DateFormatter()
        for ahead: TimeInterval in [3_600, 3 * 86_400] {
            let at = iso.string(from: now.addingTimeInterval(ahead))
            let row = PlanUsageRow(key: "k", label: "5h limit", groupLabel: nil, window: PlanUsageWindow(utilization: 1, resetsAt: at))
            XCTAssertEqual(en.resetsLine(row, now: now, timeZone: gmt), RunnerPageFormat.resetsLine(row, now: now, timeZone: gmt))
            XCTAssertEqual(en.resetsShort(at, now: now, timeZone: gmt),
                           RunnerPageFormat.resetsShort(at, now: now, timeZone: gmt).map { " · resets \($0)" })
            for said in [zh.resetsLine(row, now: now, timeZone: gmt), zh.resetsShort(at, now: now, timeZone: gmt)] {
                XCTAssertTrue(isChinese(try XCTUnwrap(said)))
                XCTAssertFalse(try XCTUnwrap(said).contains("esets"))
            }
        }
        XCTAssertNil(zh.resetsLine(PlanUsageRow(key: "k", label: "5h limit", groupLabel: nil, window: PlanUsageWindow(utilization: 1)), now: now))
    }

    // MARK: a phone menu's items

    /// An item stops at three lines, so a note is one item a sentence. A Chinese one's sentences end in a full stop with
    /// no space after it.
    func testANoteIsOneItemASentence() {
        XCTAssertEqual(ComposerWords.sentences(enWords.t(Key.pickerSmartNote)), ComposerLogic.sentences(enWords.t(Key.pickerSmartNote)))
        XCTAssertEqual(ComposerWords.clauses(CursorRuntime.autoNote), ComposerLogic.clauses(CursorRuntime.autoNote))
        for key in [Key.pickerSmartNote, OrbitL10n.Settings.keyNoModelsMenuNote] {
            let items = ComposerWords.sentences(zhWords.t(key))
            XCTAssertEqual(items.count, 2, key)
            XCTAssertEqual(items.joined(), zhWords.t(key), "nothing of the note is lost")
            XCTAssertEqual(ComposerWords.clauses(zhWords.t(key)), items)
        }
    }
}
