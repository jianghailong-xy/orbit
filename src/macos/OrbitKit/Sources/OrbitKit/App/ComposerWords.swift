import Foundation

/// What OrbitKit's pure files write in English for the composer — the mode capsule's reasons, a credential's name and why
/// it can't run, a usage window — in the reader's language: `ComposerView` draws them through here. A name somebody gave
/// (an account, a key, an engine, a model) is itself, and so is any sentence the catalog does not hold. The web's
/// `modelPickerCopy.ts`.
public struct ComposerWords: Sendable {
    private typealias Key = OrbitL10n.Sessions

    public let l10n: OrbitL10n
    public init(_ l10n: OrbitL10n) { self.l10n = l10n }

    private static let en = OrbitL10n(.en)

    /// The English sentences and short words that name nothing, by what they say.
    private static let words = byEnglish([
        // Why a credential can't run here, and how it signs in (`SessionProviderChoices`, `CursorRuntime.RunnerState`).
        OrbitL10n.Settings.runnerEngineNotInstalled, OrbitL10n.Settings.poolNotSignedIn,
        OrbitL10n.Settings.runnerResourcesUpdate, OrbitL10n.Settings.claudeRegionNotSupported,
        Key.pickerCursorNotSupported, Key.pickerCursorUnsupportedVersion, Key.pickerNoApiKey, Key.pickerConnectDeepSeek,
        Key.pickerEffortDefault, OrbitL10n.Settings.accountCopyEnvKey, Key.pickerGoogleAccount,
        Key.pickerOpenCodeSignIn, Key.pickerPiConfig, Key.pickerOwnSignIn, Key.pickerOwnConfig,
        Key.pickerWorkspaceKey, Key.pickerAutomatic, OrbitL10n.Settings.poolStatusSpent,
        Key.pickerCodexPoolNotice, OrbitL10n.Settings.sharedLinksTurnedOffWord, Key.pickerKeyDeleted, Key.pickerDeleted,
        // The model's name where there is none.
        Key.pickerRuntimeDefault, Key.pickerManagedByProvider, OrbitL10n.Settings.providersNoModelsConfigured,
        // Whose quota the gauge reads (`ConsoleModel.planUsageAccount`).
        Key.composerAccountAutomaticStart, Key.composerAccountAutomaticMove, Key.composerThirdPartyModels,
        // Why the box cannot send (`ComposerLogic.blockedMessage`), and what a card's reply asks for.
        Key.composerBlockedResume, Key.composerBlockedResumeTrashed, Key.composerBlockedResumeEnding,
        Key.composerBlockedResumeActive, Key.composerBlockedResumeNotStarted, Key.composerBlockedResumeNoContext,
        Key.composerBlockedResumeNoRunner, Key.composerBlockedResumeOffline, Key.composerBlockedSend,
        Key.composerBlockedSendTrashed, Key.composerBlockedSendEnding, Key.composerBlockedSendNoRunner,
        Key.composerBlockedSendOffline, Key.approvalDeclinePlaceholder, Key.ownerRequestChatPlaceholder,
        Key.composerReplyToClaude, Key.composerReplyCoordinator, Key.composerReplyMainCheckout, Key.composerReplyMissing,
        Key.composerReplyNextVersion, Key.composerReplyDone, Key.composerReplyBeforeStart, Key.composerReplyCriteria,
        // Why a file was not attached (`Attachments.rejectReason`).
        Key.composerAttachImageTooLarge, Key.composerAttachFileTooLarge,
    ])

    private static let windows = byEnglish([
        OrbitL10n.Settings.runnerQuotaFiveHour, Key.composerWindowFiveHourLimit, Key.composerWindowDailyLimit,
        Key.composerWindowWeeklyLimit, Key.composerWindowMonthlyLimit, Key.composerWindowAnnualLimit,
        Key.composerWindowWeeklyAll, Key.composerWindowUsageLimit, Key.composerWindowSecondaryLimit,
        Key.composerWindowFiveHour, Key.composerWindowFiveHourShort, Key.composerWindowDaily, Key.composerWindowWeekly,
        Key.composerWindowMonthly, Key.composerWindowAnnual, Key.composerWindowUsage, Key.composerWindowSecondary,
    ])

    private static func byEnglish(_ keys: [String]) -> [String: String] {
        Dictionary(keys.map { (en.t($0), $0) }, uniquingKeysWith: { first, _ in first })
    }

    /// A sentence or a short word that names nothing.
    public func word(_ english: String) -> String {
        Self.words[english].map { l10n.t($0) } ?? english
    }

    /// `english` said again from `key`, when it is that message with one thing named in it.
    private func again(_ key: String, _ arg: String, in english: String) -> String? {
        let around = Self.en.t(key, [arg: "\u{0}"]).components(separatedBy: "\u{0}")
        guard around.count == 2, english.count >= around[0].count + around[1].count,
              english.hasPrefix(around[0]), english.hasSuffix(around[1]) else { return nil }
        return l10n.t(key, [arg: .text(String(english.dropFirst(around[0].count).dropLast(around[1].count)))])
    }

    /// What the bar over the box says an armed reply is about: the card's phrase, then the thing's own title.
    private static let replies = [
        Key.composerReplyAboutRequest, Key.composerReplyReplyingTo, Key.composerReplySendingBack,
        Key.composerReplyAboutPlan, Key.composerReplyAboutException, Key.composerReplyAboutPause,
        Key.composerReplyAboutMerge, Key.composerReplyAboutQuestion, Key.composerReplyGraphKept, Key.composerReplyLeftOpen, Key.composerReplyChecked,
        Key.composerReplyCheckKept, Key.composerReplyKept, Key.composerReplyLoginsKept, Key.composerReplyAsItIs,
        Key.composerReplyNotCreated,
    ]

    /// `ConsoleModel.QuestionReply.banner` in the reader's language; one no phrase here opens stays as written.
    public func replyBanner(_ english: String) -> String {
        guard english != Self.en.t(Key.consoleReplyingToClaude) else { return l10n.t(Key.consoleReplyingToClaude) }
        if let question = again(Key.consoleReplyingToClaudeAbout, "question", in: english) { return question }
        return Self.replies.lazy.compactMap { again($0, "title", in: english) }.first ?? english
    }

    // MARK: the permission mode

    private static let modes: [PermissionMode: String] = [
        .default: Key.pickerModeDefault, .plan: Key.pickerModePlan, .acceptEdits: Key.pickerModeAcceptEdits,
        .auto: Key.pickerModeAuto, .dontAsk: Key.pickerModeDontAsk, .bypass: Key.pickerModeBypass,
    ]

    public func mode(_ mode: PermissionMode) -> String {
        Self.modes[mode].map { l10n.t($0) } ?? AgentDefaults.label(mode)
    }

    /// The capsule's word, or "Default → Auto" while a switch is under way (`ModeCapsule.label`).
    public func label(_ capsule: ModeCapsule) -> String {
        capsule.label.components(separatedBy: " → ")
            .map { word in AgentDefaults.permissionModes.first { AgentDefaults.label($0) == word }.map(mode) ?? word }
            .joined(separator: " → ")
    }

    /// Why the capsule differs from the intent (`ModeCapsule.reason`).
    public func reason(_ reason: ModeReason, facts: ModeFacts) -> ModeReason {
        guard l10n.language != .en else { return reason }
        let model: [String: OrbitL10n.Argument] = ["model": .text(facts.modelLabel)]
        let unnamed = [Key.pickerModeRootStarted, Key.pickerModeRootStartedNoAuto, Key.pickerModeRoot,
                       Key.pickerModeRootNoAuto, Key.pickerModeNoAutoAsked, Key.pickerModeNoAutoKept,
                       Key.pickerModeSettledBelow, Key.pickerModeStillBelow]
            .first { Self.en.t($0, model) == reason.rest }.map { l10n.t($0, model) }
        let rest = unnamed ?? naming([Key.pickerModeAsked, Key.pickerModeRefused, Key.pickerModeSwitching,
                                      Key.pickerModeNotSwitched], in: reason.rest) ?? refused(reason.rest)
        return ModeReason(lead: naming([Key.pickerModeRunningIn, Key.pickerModeStartsIn], in: reason.lead) ?? reason.lead,
                          rest: rest ?? reason.rest)
    }

    /// `english` said again from whichever of `keys` it is, about one of the modes.
    private func naming(_ keys: [String], in english: String) -> String? {
        for key in keys {
            for named in AgentDefaults.permissionModes
            where Self.en.t(key, ["mode": .text(AgentDefaults.label(named))]) == english {
                return l10n.t(key, ["mode": .text(mode(named))])
            }
        }
        return nil
    }

    /// A refused correction with the CLI's own words after it, which stay its own.
    private func refused(_ english: String) -> String? {
        for asked in AgentDefaults.permissionModes {
            let lead = Self.en.t(Key.pickerModeRefusedReason, ["mode": .text(AgentDefaults.label(asked)), "reason": ""])
            guard english.hasPrefix(lead) else { continue }
            return l10n.t(Key.pickerModeRefusedReason,
                          ["mode": .text(mode(asked)), "reason": .text(String(english.dropFirst(lead.count)))])
        }
        return nil
    }

    /// The note under Auto on a model that has none (`ModeFacts.autoMenuNote`).
    public func autoMenuNote(_ facts: ModeFacts, started: Bool) -> String? {
        guard let note = facts.autoMenuNote(started: started) else { return nil }
        guard l10n.language != .en else { return note }
        return l10n.t(started ? Key.pickerModeNoAutoRuns : Key.pickerModeNoAutoStarts, ["model": .text(facts.modelLabel)])
    }

    // MARK: the model menu

    private static let efforts: [Effort: String] = [
        .default: Key.pickerEffortDefault, .off: Key.pickerEffortOff, .minimal: Key.pickerEffortMinimal,
        .low: Key.pickerEffortLow, .medium: Key.pickerEffortMedium, .high: Key.pickerEffortHigh,
        .xhigh: Key.pickerEffortXhigh, .max: Key.pickerEffortMax, .ultra: Key.pickerEffortUltra,
    ]

    /// A level the clients have no word for (an OpenCode model's own variant) keeps its own.
    public func effort(_ effort: Effort) -> String {
        Self.efforts[effort].map { l10n.t($0) } ?? effort.label
    }

    /// A model's name, or who picks it: "Managed by OpenCode", "Picked by DeepSeek Harness", "No models configured".
    public func model(_ name: String) -> String {
        guard Self.words[name] == nil else { return word(name) }
        return again(Key.pickerManagedBy, "engine", in: name) ?? again(Key.pickerPickedBy, "engine", in: name) ?? name
    }

    /// A credential's name: somebody's own for a key or a pool, Orbit's word for an engine's own sign-in.
    public func name(_ choice: ProviderChoice) -> String {
        switch choice.kind {
        case .pool, .orbit: return choice.label
        case .key: return choice.slug == "dsh" ? word(choice.label) : choice.label
        case .login, .opencode, .pi, .team: return word(choice.label)
        }
    }

    /// The same where its engine is not beside it (`SessionProviderChoices.providerName`).
    public func name(_ choice: ProviderChoice, on engine: String) -> String {
        choice.kind == .login ? ProviderEngines.cliName(engine) : name(choice)
    }

    /// Why a credential or an account can't run, with the arrow to what fixes it (`SessionProviderChoices.fixSuffix`).
    public func reason(_ english: String, fix: String) -> String {
        fix == ", sign in →" ? signInReason(english) : word(english) + fix
    }

    public func signInReason(_ english: String) -> String {
        l10n.t(Key.pickerSignInSuffix, ["reason": .text(word(english))])
    }

    /// An account's quota beside its name: "5h 96%", "Included 4% left", "env key", "Spent".
    public func quota(_ english: String) -> String {
        let left = english.hasSuffix("% left")
        let reading = left ? String(english.dropLast(" left".count)) : english
        guard reading.hasSuffix("%"), let space = reading.lastIndex(of: " ") else { return word(english) }
        let name = window(String(reading[..<space])), percent = String(reading[reading.index(after: space)...].dropLast())
        return left ? l10n.t(Key.pickerQuotaLeft, ["window": .text(name), "percent": .text(percent)]) : "\(name) \(percent)%"
    }

    /// The heading of one group of the Provider menu (`SessionProviderChoices.menuGroups`).
    public func title(_ group: SessionProviderChoices.MenuGroup, runnerName: String?) -> String {
        switch group.id {
        case "session": return l10n.t(Key.pickerSessionKey)
        case "pools": return l10n.t(OrbitL10n.Settings.providersAccountPools)
        case "keys": return l10n.t(OrbitL10n.Settings.providersApiKeys)
        case "orbit": return l10n.t(Key.pickerGroupOrbit)
        default:
            let runner = runnerName.flatMap { $0.isEmpty ? nil : $0 } ?? l10n.t(Key.approvalThisRunner)
            let signedIn = group.choices.contains { $0.kind == .login && $0.unavailable == nil }
            return l10n.t(signedIn ? Key.pickerSignedInOn : Key.pickerOnRunner, ["runner": .text(runner)])
        }
    }

    /// Why the account's Claude subscription tokens are not in the menu (`SessionProviderChoices.subscriptionOnlyNote`).
    public func subscriptionOnlyNote(engine: String, configured: [ConfiguredProvider]) -> String? {
        guard let note = SessionProviderChoices.subscriptionOnlyNote(engine: engine, configured: configured) else { return nil }
        for count in 1...2 {
            let rest = Self.en.t(Key.pickerSubscriptionOnly, ["count": .number(count), "labels": ""])
            guard note.hasSuffix(rest) else { continue }
            return l10n.t(Key.pickerSubscriptionOnly,
                          ["count": .number(count), "labels": .text(String(note.dropLast(rest.count)))])
        }
        return note
    }

    /// What the Provider row says the session is on (`SessionProviderChoices.providerValue`).
    public func providerValue(_ row: ProviderChoice?, provider: String, automatic: Bool, accountLabel: String?) -> String {
        let value = SessionProviderChoices.providerValue(row, provider: provider, automatic: automatic,
                                                         accountLabel: accountLabel)
        switch row?.kind {
        case .login, .opencode, .pi, .team: return word(value)
        case .key, .pool, .orbit, nil: return value
        }
    }

    /// A note's sentences, an iPhone menu's item each (`ComposerLogic.sentences`). A Chinese one ends in "。", with no
    /// space after it.
    public static func sentences(_ note: String) -> [String] {
        guard note.contains("。") else { return ComposerLogic.sentences(note) }
        let parts = note.components(separatedBy: "。")
        return parts.enumerated().map { $0 < parts.count - 1 ? $1 + "。" : $1 }.filter { !$0.isEmpty }
    }

    /// As `sentences`, with a sentence too long for an item broken (`ComposerLogic.clauses`); a Chinese one fits whole.
    public static func clauses(_ note: String) -> [String] {
        note.contains("。") ? sentences(note) : ComposerLogic.clauses(note)
    }

    // MARK: the `+` menu

    public func title(_ row: ComposerAddMenuRow) -> String {
        switch row.kind {
        case .file: return l10n.t(Key.composerMenuFile)
        case .image: return l10n.t(Key.composerMenuImage)
        case .drive: return l10n.t(Key.composerMenuDrive)
        case .pasteImage: return l10n.t(Key.composerMenuPasteImage)
        case .separator: return row.title
        case .shell: return l10n.t(row.disabled ? Key.composerMenuShellUnavailable : Key.composerMenuShell)
        case .skill: return l10n.t(Key.composerMenuSkill)
        case .command: return l10n.t(Key.composerMenuCommand)
        }
    }

    // MARK: plan usage

    /// A usage window's name (`PlanUsageRow.label`, `compactWindowLabel`), with a bucket's or a model's own name kept.
    public func window(_ label: String) -> String {
        if let key = Self.windows[label] { return l10n.t(key) }
        // "Weekly · Opus", and beside an account "Weekly Opus".
        if label.hasPrefix("Weekly ") { return l10n.t(Key.composerWindowWeekly) + label.dropFirst("Weekly".count) }
        // A Codex bucket with one window: "codex_other 5h limit".
        if let (english, key) = Self.windows.first(where: { label.hasSuffix(" " + $0.key) }) {
            return String(label.dropLast(english.count)) + l10n.t(key)
        }
        return label
    }

    /// The heading over a group of windows: "Third-party (3P)", a bucket's "codex_other limit".
    public func windowGroup(_ header: String) -> String {
        guard Self.words[header] == nil else { return word(header) }
        return again(Key.composerWindowNamed, "name", in: header) ?? header
    }

    /// What a usage row reads: a row that counts what is left says so, or 100% would read spent. Cursor's allowance says
    /// its cents (`PlanUsageRow.headline`). `inFull` is the row's own line in the plan usage panel.
    public func reading(_ row: PlanUsageRow, inFull: Bool = false) -> String {
        if let headline = row.headline { return again(Key.pickerCursorCentsLeft, "amount", in: headline) ?? headline }
        guard row.remaining else { return "\(row.percent)%" }
        return l10n.t(inFull ? Key.composerPercentRemaining : Key.composerPercentLeft,
                      ["percent": .text(String(row.percent))])
    }

    /// Under a window's gauge, when it resets (`RunnerPageFormat.resetsLine`), dated the reader's way.
    public func resetsLine(_ row: PlanUsageRow, now: Date, timeZone: TimeZone = .current) -> String? {
        guard l10n.language != .en else { return RunnerPageFormat.resetsLine(row, now: now, timeZone: timeZone) }
        return row.window.resetsAt.flatMap { clock($0, otherDay: "MMMdEEEjm", now: now, timeZone: timeZone) }
            .map { l10n.t(Key.composerResetsAt, ["time": .text($0)]) }
    }

    /// After another account's reading, when it resets: ` · resets 10:59 AM` (`RunnerPageFormat.resetsShort`).
    public func resetsShort(_ iso: String, now: Date, timeZone: TimeZone = .current) -> String? {
        let time = l10n.language == .en ? RunnerPageFormat.resetsShort(iso, now: now, timeZone: timeZone)
            : clock(iso, otherDay: "MMMd", now: now, timeZone: timeZone)
        return time.map { l10n.t(Key.composerResets, ["time": .text($0)]) }
    }

    private func clock(_ iso: String, otherDay template: String, now: Date, timeZone: TimeZone) -> String? {
        guard let at = RelativeTime.parse(iso) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar.isDate(at, inSameDayAs: now) ? l10n.formatTime(at, timeZone: timeZone)
            : l10n.formatDate(at, template: template, timeZone: timeZone)
    }
}
