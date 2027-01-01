import Foundation
import Observation

/// A session's Settings sheet (docs/mocks/session-settings native.html ①–④): Session, Environment,
/// Notifications and Info, opened from the session's ⋯ menu. Nothing the composer already offers
/// (model, permission mode, effort, fast mode, provider) is here. Every change saves at once.
///
/// This file is the part of it that runs on Linux: the words, the Compact at sizes, the variable
/// rows, the restart banner, the Info rows, and `SessionSettingsModel`, which reads and writes.
public enum SessionSettingsPanel {
    // MARK: words

    /// The panel's words in one UI language, read from the shared catalog; the static members below are the
    /// English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var title: String { l10n.t(OrbitL10n.Sessions.consoleMoreSettingsTitle) }
        public var menuItem: String { l10n.t(OrbitL10n.Sessions.listSettingsEllipsis) }
        public var done: String { l10n.t(OrbitL10n.Common.done) }
        public var columnTitle: String { l10n.t(OrbitL10n.Sessions.consoleSessionSettings) }
        public var close: String { l10n.t(OrbitL10n.Sessions.consoleSettingsClose) }
        public var nameField: String { l10n.t(OrbitL10n.Sessions.listFormName) }
        public var sessionGroup: String { l10n.t(OrbitL10n.Sessions.listSession) }
        public var labels: String { l10n.t(OrbitL10n.Sessions.consoleSettingsLabels) }
        public var addLabel: String { l10n.t(OrbitL10n.Sessions.composerAdd) }
        public var publicLink: String { l10n.t(OrbitL10n.Settings.sharePublicLinkInput) }
        public var publicLinkLive: String { l10n.t(OrbitL10n.Sessions.consoleSettingsLinkLive) }
        public var publicLinkOff: String { l10n.t(OrbitL10n.Sessions.consoleSettingsLinkOff) }
        public var copy: String { l10n.t(OrbitL10n.Settings.runnerCopy) }
        public var linkCopied: String { l10n.t(OrbitL10n.Settings.sharedLinksLinkCopied) }
        public var turnOffTitle: String { l10n.t(OrbitL10n.Sessions.consoleMoreLinkOffTitle) }
        public var turnOffMessage: String { l10n.t(OrbitL10n.Sessions.consoleMoreLinkOffBody) }
        public var turnOff: String { l10n.t(OrbitL10n.Sessions.consoleMoreLinkOffAction) }
        public var environmentGroup: String { l10n.t(OrbitL10n.Sessions.consoleSettingsEnvironment) }
        public var environmentNote: String { l10n.t(OrbitL10n.Sessions.consoleSettingsEnvironmentNote) }
        public var workingDirectory: String { l10n.t(OrbitL10n.Sessions.listFormWorkDir) }

        // MARK: Machine

        public var machine: String { l10n.t(OrbitL10n.Sessions.consoleSettingsMachine) }
        public var machineHint: String { l10n.t(OrbitL10n.Sessions.consoleSettingsMachineWhere) }
        public var onlyMachine: String { l10n.t(OrbitL10n.Sessions.consoleSettingsMachineOnly) }
        public var moving: String { l10n.t(OrbitL10n.Sessions.consoleSettingsMachineMoving) }
        public var move: String { l10n.t(OrbitL10n.Sessions.consoleSettingsMove) }
        public var machinePickerFooter: String { l10n.t(OrbitL10n.Sessions.consoleSettingsMachinePickerFooter) }
        public func movingTo(_ name: String) -> String {
            l10n.t(OrbitL10n.Sessions.consoleSettingsMachineMovingTo, ["name": .text(name)])
        }
        public func movedFrom(_ name: String) -> String {
            l10n.t(OrbitL10n.Sessions.consoleSettingsMachineMovedFrom, ["name": .text(name)])
        }
        public func moveTitle(_ destination: String) -> String {
            l10n.t(OrbitL10n.Sessions.consoleSettingsMoveTitle, ["name": .text(destination)])
        }
        public func moveMessage(from source: String, to destination: String, branch: String?, claude: Bool) -> String {
            var lines = [
                branch.map {
                    l10n.t(OrbitL10n.Sessions.consoleSettingsMoveDesc, [
                        "branch": .text($0), "machine": .text(source), "name": .text(destination),
                    ])
                } ?? l10n.t(OrbitL10n.Sessions.consoleSettingsMoveDescNoBranch),
            ]
            if claude { lines.append(l10n.t(OrbitL10n.Sessions.consoleSettingsMoveSummarized)) }
            lines.append(l10n.t(OrbitL10n.Sessions.consoleSettingsMoveCache))
            return lines.joined(separator: "\n\n")
        }
        public func machineStatus(_ machine: SessionMoveMachine) -> String? {
            guard let online = machine.runnerOnline else { return nil }
            return (online ? l10n.t(OrbitL10n.Settings.runnerOnline) : l10n.t(OrbitL10n.Settings.runnerOffline))
                + (machine.current ? " · " + l10n.t(OrbitL10n.Sessions.consoleSettingsMachineThisSession) : "")
        }
        public var compactAt: String { l10n.t(OrbitL10n.Sessions.consoleSettingsCompactAt) }
        public var compactAtHint: String { l10n.t(OrbitL10n.Sessions.consoleSettingsCompactAtHint) }
        public var variables: String { l10n.t(OrbitL10n.Sessions.consoleSettingsVariables) }
        public var addVariableRow: String { l10n.t(OrbitL10n.Sessions.consoleSettingsAddVariable) }
        public var workspaceTag: String { l10n.t(OrbitL10n.Common.workspace) }
        public var notificationsGroup: String { l10n.t(OrbitL10n.Settings.pageNotifications) }
        public var notificationsNote: String { l10n.t(OrbitL10n.Sessions.consoleSettingsNotificationsNote) }
        public var whenSessionFinishes: String { l10n.t(OrbitL10n.Sessions.consoleSettingsWhenFinishes) }
        public var whenItNeedsYou: String { l10n.t(OrbitL10n.Sessions.consoleSettingsWhenNeedsYou) }
        public var whenItNeedsYouHint: String { l10n.t(OrbitL10n.Sessions.consoleSettingsNeedsYouHint) }
        public var mute: String { l10n.t(OrbitL10n.Sessions.consoleSettingsMute) }
        public var muteNote: String { l10n.t(OrbitL10n.Sessions.consoleSettingsMuteHint) }
        public var infoGroup: String { l10n.t(OrbitL10n.Sessions.consoleSettingsInfo) }
        public var engine: String { l10n.t(OrbitL10n.Sessions.listEngine) }
        public var account: String { l10n.t(OrbitL10n.Common.account) }
        public var branch: String { l10n.t(OrbitL10n.Settings.machineSetupBranch) }
        public var created: String { l10n.t(OrbitL10n.Settings.accessTokensColCreated) }
        public var tokens: String { l10n.t(OrbitL10n.Sessions.consoleSettingsTokens) }
        public var cost: String { l10n.t(OrbitL10n.Settings.modelRoutingColCost) }
        public var sessionID: String { l10n.t(OrbitL10n.Sessions.consoleSettingsSessionId) }
        public var engineSession: String { l10n.t(OrbitL10n.Sessions.consoleSettingsEngineSession) }
        #if os(macOS)
        public var copyHint: String { l10n.t(OrbitL10n.Sessions.consoleMoreCopyIdClick) }
        #else
        public var copyHint: String { l10n.t(OrbitL10n.Sessions.consoleMoreCopyIdTouch) }
        #endif
        public var copyID: String { l10n.t(OrbitL10n.Settings.runnerCopy) }
        public var idCopied: String { l10n.t(OrbitL10n.Sessions.transcriptCopied) }
        public var variablesBack: String { l10n.t(OrbitL10n.Sessions.listSettings) }
        public var addVariable: String { l10n.t(OrbitL10n.Sessions.composerAdd) }
        public var thisSession: String { l10n.t(OrbitL10n.Sessions.transcriptSettingsThisSession) }
        public var fromWorkspace: String { l10n.t(OrbitL10n.Sessions.transcriptSettingsFromWorkspace) }
        public var noSessionVariables: String { l10n.t(OrbitL10n.Sessions.consoleMoreNoVariables) }
        public var replacedByThisSession: String { l10n.t(OrbitL10n.Sessions.consoleMoreVariableReplaced) }
        #if os(macOS)
        public var variablesFootnote: String { l10n.t(OrbitL10n.Sessions.consoleMoreVariablesNote) }
        #else
        public var variablesFootnote: String { l10n.t(OrbitL10n.Sessions.consoleMoreVariablesNoteSwipe) }
        #endif
        public var newVariable: String { l10n.t(OrbitL10n.Sessions.consoleMoreNewVariable) }
        public var editVariable: String { l10n.t(OrbitL10n.Sessions.consoleMoreEditVariable) }
        public var name: String { l10n.t(OrbitL10n.Sessions.listFormName) }
        public var value: String { l10n.t(OrbitL10n.Sessions.transcriptSettingsValue) }
        public var save: String { l10n.t(OrbitL10n.Common.save) }
        public var cancel: String { l10n.t(OrbitL10n.Common.cancel) }
        public var delete: String { l10n.t(OrbitL10n.Common.delete) }
        public var couldNotSave: String { l10n.t(OrbitL10n.Sessions.consoleMoreSaveFailed) }
        public var awaitingRestart: String { l10n.t(OrbitL10n.Sessions.consoleMoreAwaitingRestart) }
        public var variableName: String { l10n.t(OrbitL10n.Sessions.consoleSettingsVariableName) }
        public var variableValue: String { l10n.t(OrbitL10n.Sessions.consoleSettingsVariableValue) }
        public var valuePlaceholder: String { l10n.t(OrbitL10n.Sessions.consoleSettingsValuePlaceholder) }
        public func valueOf(_ name: String) -> String { l10n.t(OrbitL10n.Sessions.consoleSettingsValueOf, ["name": .text(name)]) }
        public func remove(_ name: String) -> String { l10n.t(OrbitL10n.Sessions.composerRemoveNamed, ["name": .text(name)]) }
    }
    private static let en = Words(OrbitL10n(.en))

    public static var title: String { en.title }
    public static var menuItem: String { en.menuItem }
    public static var done: String { en.done }
    /// The Mac's column beside the conversation, as the web names it (docs/mocks/session-settings-column).
    public static var columnTitle: String { en.columnTitle }
    public static var close: String { en.close }
    /// The column's Name field, where the Mac renames a session as the web does (board ④).
    public static var nameField: String { en.nameField }

    public static var sessionGroup: String { en.sessionGroup }
    public static var labels: String { en.labels }
    public static var addLabel: String { en.addLabel }
    public static var publicLink: String { en.publicLink }
    public static var publicLinkLive: String { en.publicLinkLive }
    public static var publicLinkOff: String { en.publicLinkOff }
    public static var copy: String { en.copy }
    public static var linkCopied: String { en.linkCopied }
    public static var turnOffTitle: String { en.turnOffTitle }
    public static var turnOffMessage: String { en.turnOffMessage }
    public static var turnOff: String { en.turnOff }

    public static var environmentGroup: String { en.environmentGroup }
    public static var environmentNote: String { en.environmentNote }
    public static var workingDirectory: String { en.workingDirectory }
    public static var compactAt: String { en.compactAt }
    public static var compactAtHint: String { en.compactAtHint }
    public static var variables: String { en.variables }
    public static var addVariableRow: String { en.addVariableRow }
    /// The tag on a workspace variable the column lists above the session's own (web `.ss-env-from`).
    public static var workspaceTag: String { en.workspaceTag }

    public static var notificationsGroup: String { en.notificationsGroup }
    /// There is no web browser push: the overrides reach the phone apps' pushes only.
    public static var notificationsNote: String { en.notificationsNote }
    public static var whenSessionFinishes: String { en.whenSessionFinishes }
    public static var whenItNeedsYou: String { en.whenItNeedsYou }
    public static var whenItNeedsYouHint: String { en.whenItNeedsYouHint }
    public static var mute: String { en.mute }
    public static var muteNote: String { en.muteNote }

    public static var infoGroup: String { en.infoGroup }
    public static var engine: String { en.engine }
    public static var account: String { en.account }
    public static var branch: String { en.branch }
    public static var created: String { en.created }
    public static var tokens: String { en.tokens }
    public static var cost: String { en.cost }
    public static var sessionID: String { en.sessionID }
    public static var engineSession: String { en.engineSession }
    public static var copyHint: String { en.copyHint }
    public static var copyID: String { en.copyID }
    public static var idCopied: String { en.idCopied }

    // The Variables page (③).
    public static var variablesBack: String { en.variablesBack }
    public static var addVariable: String { en.addVariable }
    public static var thisSession: String { en.thisSession }
    public static var fromWorkspace: String { en.fromWorkspace }
    public static var noSessionVariables: String { en.noSessionVariables }
    public static var replacedByThisSession: String { en.replacedByThisSession }
    public static var variablesFootnote: String { en.variablesFootnote }
    public static var newVariable: String { en.newVariable }
    public static var editVariable: String { en.editVariable }
    public static var name: String { en.name }
    public static var value: String { en.value }
    public static var save: String { en.save }
    public static var cancel: String { en.cancel }
    public static var delete: String { en.delete }

    // MARK: Compact at — a session value of Claude Code's own variable (web AutoCompactSelect)

    public static let autoCompactVariable = "CLAUDE_CODE_AUTO_COMPACT_WINDOW"
    public static let compactDefault = "default"

    public struct CompactOption: Equatable, Sendable, Identifiable {
        public let value: String
        public let label: String
        public var id: String { value }
    }

    public static let compactSizes: [CompactOption] = sizes(OrbitL10n(.en))

    private static func sizes(_ l10n: OrbitL10n) -> [CompactOption] {
        [CompactOption(value: compactDefault, label: l10n.t(OrbitL10n.Sessions.pickerEffortDefault))]
            + [("700000", "700K"), ("500000", "500K"), ("300000", "300K")].map {
                CompactOption(value: $0.0, label: tokensLabel($0.1, l10n))
            }
    }

    private static func tokensLabel(_ count: String, _ l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Sessions.consoleSettingsTokenCount, ["count": .text(count)])
    }

    /// What the session compacts at: its own value, else Default. The workspace's value is not the
    /// session's choice, so Default here means "as the workspace says".
    public static func compactValue(_ env: [String: String]) -> String {
        let v = env[autoCompactVariable]?.trimmingCharacters(in: .whitespaces) ?? ""
        return v.isEmpty ? compactDefault : v
    }

    /// The sizes offered, with a size typed as a variable kept as an option of its own.
    public static func compactOptions(current: String, l10n: OrbitL10n = OrbitL10n(.en)) -> [CompactOption] {
        let offered = sizes(l10n)
        return offered.contains { $0.value == current }
            ? offered : offered + [CompactOption(value: current, label: tokensLabel(current, l10n))]
    }

    /// The session's variables with this size in place, or without the variable for Default.
    public static func env(_ env: [String: String], compactAt size: String) -> [String: String] {
        var out = env
        if size == compactDefault { out[autoCompactVariable] = nil } else { out[autoCompactVariable] = size }
        return out
    }

    // MARK: notifications

    public static func notifyLabel(_ value: SessionNotifyOverride, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch value {
        case .inherit: return l10n.t(OrbitL10n.Sessions.transcriptSettingsInherit)
        case .on: return l10n.t(OrbitL10n.Sessions.consoleSettingsNotify)
        case .off: return l10n.t(OrbitL10n.Sessions.consoleSettingsDontNotify)
        }
    }

    /// The choice that follows Settings, with what Settings says (web `As in Settings (Notify)`).
    public static func notifyLabel(_ value: SessionNotifyOverride, inherited: Bool,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        value == .inherit
            ? l10n.t(OrbitL10n.Sessions.consoleSettingsInherit, ["value": .text(notifyLabel(inherited ? .on : .off, l10n: l10n))])
            : notifyLabel(value, l10n: l10n)
    }

    // MARK: Machine

    public static var machine: String { en.machine }
    public static var machineHint: String { en.machineHint }
    public static var onlyMachine: String { en.onlyMachine }
    public static var moving: String { en.moving }
    public static func movingTo(_ name: String) -> String { en.movingTo(name) }
    public static func movedFrom(_ name: String) -> String { en.movedFrom(name) }
    public static var move: String { en.move }
    public static var machinePickerFooter: String { en.machinePickerFooter }

    public static func moveTitle(_ destination: String) -> String { en.moveTitle(destination) }

    public static func moveMessage(from source: String, to destination: String, branch: String?, claude: Bool) -> String {
        en.moveMessage(from: source, to: destination, branch: branch, claude: claude)
    }

    public static func machineStatus(_ machine: SessionMoveMachine) -> String? { en.machineStatus(machine) }

    // MARK: working directory

    /// Where the engine runs, as the web reads it: a session on a branch runs in its own worktree,
    /// which the runner names by the session's UUID; any other in the workspace's folder. The hint names
    /// the machine the session runs on, as Info's Runner does (docs/mocks/session-settings-machine, option A).
    public static func workingDirectory(sessionID: String, branch: String?, workspaceDir: String?,
                                        machine: String? = nil,
                                        l10n: OrbitL10n = OrbitL10n(.en)) -> (path: String, hint: String)? {
        func hint(_ key: String, on named: String) -> String {
            guard let machine, !machine.isEmpty else { return l10n.t(key) }
            return l10n.t(named, ["runner": .text(machine)])
        }
        if let branch, !branch.isEmpty {
            let uuid = PublicID.toUUID(sessionID) ?? sessionID
            return ("~/.orbit/worktrees/\(uuid)", hint(OrbitL10n.Sessions.consoleSettingsWorktree, on: OrbitL10n.Sessions.consoleSettingsWorktreeOn))
        }
        guard let dir = workspaceDir, !dir.isEmpty else { return nil }
        return (dir, hint(OrbitL10n.Sessions.consoleSettingsFolder, on: OrbitL10n.Sessions.consoleSettingsFolderOn))
    }

    // MARK: variables (③)

    public struct VariableRow: Equatable, Sendable, Identifiable {
        public let key: String
        public let value: String
        /// A workspace variable a session one of the same name replaces.
        public let replaced: Bool
        public var id: String { key }
    }

    public static func sessionRows(_ settings: SessionSettingsValues) -> [VariableRow] {
        settings.env.keys.sorted().map { VariableRow(key: $0, value: settings.env[$0] ?? "", replaced: false) }
    }

    public static func workspaceRows(_ settings: SessionSettingsValues) -> [VariableRow] {
        settings.workspaceEnv.keys.sorted().map {
            VariableRow(key: $0, value: settings.workspaceEnv[$0] ?? "", replaced: settings.env[$0] != nil)
        }
    }

    /// The column's own rows (web): the session's variables but Compact at's, which has its own row.
    public static func ownRows(_ settings: SessionSettingsValues) -> [VariableRow] {
        sessionRows(settings).filter { $0.key != autoCompactVariable }
    }

    /// The column's grey rows above them: the workspace's, but those a session variable replaces.
    public static func inheritedRows(_ settings: SessionSettingsValues) -> [VariableRow] {
        workspaceRows(settings).filter { !$0.replaced }
    }

    /// The Variables row's trailing count: the session's own variables.
    public static func variablesCount(_ settings: SessionSettingsValues) -> String { "\(settings.env.count)" }

    /// Why a name can't be saved, in the server's own rule (`SESSION_ENV_KEY`, no `ORBIT_`), or nil.
    public static func nameProblem(_ raw: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let name = raw.trimmingCharacters(in: .whitespaces)
        if name.isEmpty { return l10n.t(OrbitL10n.Sessions.consoleMoreNameRequired) }
        let valid = name.range(of: "^[A-Za-z_][A-Za-z0-9_]*$", options: .regularExpression) != nil
        if !valid { return l10n.t(OrbitL10n.Sessions.transcriptSettingsNameChars) }
        if name.uppercased().hasPrefix("ORBIT_") { return l10n.t(OrbitL10n.Sessions.consoleMoreNameReserved) }
        return nil
    }

    // MARK: the restart banner (③)

    public struct RestartBanner: Equatable, Sendable {
        public let title: String
        public let body: String
        /// Nil once the restart is queued: there is nothing more to press.
        public let button: String?
    }

    /// The banner while the engine owes a restart: a turn running waits for it to end; an idle engine
    /// restarts now; an ended engine shows none — the next message starts with the new variables.
    /// `changedKeys` are the variables changed in this sheet, named when there is exactly one.
    public static func restartBanner(pending: Bool, turnRunning: Bool, queued: SessionRestartResponse?,
                                     changedKeys: Set<String> = [],
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> RestartBanner? {
        if let queued {
            return RestartBanner(
                title: l10n.t(OrbitL10n.Sessions.consoleMoreRestartQueued),
                body: l10n.t(queued.afterTurn ? OrbitL10n.Sessions.consoleMoreRestartAfterTurn
                                              : OrbitL10n.Sessions.consoleMoreRestartingNow),
                button: nil)
        }
        guard pending else { return nil }
        let title = changedKeys.count == 1
            ? l10n.t(OrbitL10n.Sessions.consoleSettingsWaiting,
                     ["name": .text(changedKeys.first! == autoCompactVariable ? Words(l10n).compactAt : changedKeys.first!)])
            : l10n.t(OrbitL10n.Sessions.transcriptSettingsRestartWaiting)
        if turnRunning {
            return RestartBanner(
                title: title,
                body: l10n.t(OrbitL10n.Sessions.consoleSettingsRestartRunning),
                button: l10n.t(OrbitL10n.Sessions.consoleSettingsRestartAfter))
        }
        return RestartBanner(
            title: title,
            body: l10n.t(OrbitL10n.Sessions.consoleMoreRestartIdle),
            button: l10n.t(OrbitL10n.Common.menuBarRestart))
    }

    // MARK: Info (④)

    /// `1.82M`, `108K`, `9.5K`, `640`.
    public static func tokenCount(_ n: Int) -> String {
        func trimmed(_ v: Double, _ digits: Int) -> String {
            var s = String(format: "%.\(digits)f", v)
            while s.contains("."), s.hasSuffix("0") { s.removeLast() }
            if s.hasSuffix(".") { s.removeLast() }
            return s
        }
        if n >= 1_000_000 { return trimmed(Double(n) / 1_000_000, 2) + "M" }
        if n >= 10_000 { return "\(Int((Double(n) / 1000).rounded()))K" }
        if n >= 1000 { return trimmed(Double(n) / 1000, 1) + "K" }
        return "\(n)"
    }

    /// Input plus output: the cache is reported beside it, as the board's `1.82M` over
    /// `in 1.71M · out 108K · cache 1.52M`.
    public static func tokensTotal(_ u: SessionUsage) -> String { tokenCount(u.inputTokens + u.outputTokens) }

    public static func tokensSplit(_ u: SessionUsage, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.consoleSettingsTokensDetail,
               ["input": .text(tokenCount(u.inputTokens)), "output": .text(tokenCount(u.outputTokens)),
                "cache": .text(tokenCount(u.cacheReadTokens + u.cacheCreationTokens))])
    }

    public static func cost(_ u: SessionUsage) -> String { String(format: "$%.2f", u.costUsd) }

    public static func turns(_ u: SessionUsage, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.consoleSettingsTurns, ["count": .number(u.numTurns)])
    }

    /// `Claude Code 2.4.1`, or the engine's name alone when the runner reports no version.
    public static func engineLabel(_ engine: String?, version: String?) -> String? {
        guard let engine, !engine.isEmpty else { return nil }
        let name = ProviderEngines.cliName(engine)
        guard let version = version?.trimmingCharacters(in: .whitespaces), !version.isEmpty else { return name }
        // A CLI's `--version` may already lead with its own name ("2.4.1 (Claude Code)"): keep the number.
        let number = version.split(separator: " ").first.map(String.init) ?? version
        return "\(name) \(number)"
    }

    /// The account the session runs on: an engine's own sign-in named as the runner names it
    /// (`Claude Code · Max`), or a Codex pool's ChatGPT account. Nil when it runs on a key or pool
    /// the panel can't name.
    public static func accountLabel(engine: String?, provider: String?, accountID: String?,
                                    accounts: [RunnerEngineAccount]?, poolLogin: String?) -> String? {
        if let poolLogin, !poolLogin.isEmpty { return poolLogin }
        guard let engine, !engine.isEmpty,
              provider == nil || ProviderEngines.isLoginProvider(provider) else { return nil }
        let id = (accountID?.isEmpty == false ? accountID : nil) ?? CodexAccounts.defaultID
        return "\(ProviderEngines.cliName(engine)) · \(CodexAccounts.label(id, accounts: accounts))"
    }

    /// `Sep 28, 20:00`.
    public static func created(_ iso: String?, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let iso, let date = RelativeTime.parse(iso) else { return nil }
        return "\(l10n.formatDate(date, template: "MMMd", timeZone: timeZone)), \(l10n.formatDate(date, template: "Hm", timeZone: timeZone))"
    }

    /// An ID's tail, as the board shows it: `…ac2e648c946c`.
    public static func shortID(_ id: String, keep: Int = 12) -> String {
        id.count <= keep ? id : "…" + id.suffix(keep)
    }

    /// The working directory's tail: `…/01a1c927…`-style, the last path component behind an ellipsis.
    public static func shortPath(_ path: String) -> String {
        let parts = path.split(separator: "/")
        guard parts.count > 1, let last = parts.last else { return path }
        return "…/" + last
    }
}

/// What the Settings sheet reads and writes through: `APIClient` in the app, a fake in tests.
public protocol SessionSettingsAPI: Sendable {
    func sessionMoveTargets(_ id: String) async throws -> SessionMoveTargets
    func moveSession(_ id: String, toMachine machineID: String) async throws
    func sessionSettingsDetail(_ id: String) async throws -> SessionSettingsDetail
    func patchSessionSettings(_ id: String, _ patch: SessionSettingsPatch) async throws -> SessionSettingsValues
    func restartSession(_ id: String) async throws -> SessionRestartResponse
    func shareLink(_ kind: ShareRootKind, _ id: String) async throws -> ShareLinkRead
    func putShareLink(_ kind: ShareRootKind, _ id: String, _ body: PutShareLinkRequest) async throws -> ShareLink
    func turnOffShareLink(_ kind: ShareRootKind, _ id: String) async throws
}

extension APIClient: SessionSettingsAPI {}

/// The sheet's state: one read of the session detail and its public link, then a write per change.
/// A change shows at once and is put back, with the server's reason, if the server refuses it.
@available(macOS 14.0, *)
@MainActor
@Observable
public final class SessionSettingsModel {
    public let sessionID: String
    @ObservationIgnored private let api: SessionSettingsAPI

    public private(set) var moveTargets: SessionMoveTargets?
    public private(set) var movingTo: String?
    public private(set) var movedFrom: String?
    public var moving: Bool { movingTo != nil }
    public private(set) var moveError: String?
    private var lastMovedMachine: SessionMoveMachine?

    /// The session signal observed while Settings is open: the assigned runner id and
    /// `session.updated` revision. When either changes, `handleSessionSignalChange` re-reads
    /// `move-targets` so a slow switch (`409 MACHINE_SWITCH_RUNNING`) updates `currentMachine`
    /// without opening the picker.
    public struct SessionSignal: Equatable, Sendable {
        public let assignedRunnerId: String?
        public let updateRevision: Int

        public init(assignedRunnerId: String?, updateRevision: Int) {
            self.assignedRunnerId = assignedRunnerId
            self.updateRevision = updateRevision
        }
    }

    @ObservationIgnored private var lastSessionSignal: SessionSignal?

    public var currentMachine: SessionMoveMachine? {
        moveTargets?.machines.first(where: \.current) ?? lastMovedMachine
    }

    public var offersMachinePicker: Bool { (moveTargets?.machines.count ?? 0) > 1 }

    public func canMove(to machine: SessionMoveMachine) -> Bool {
        offersMachinePicker && !moving && moveTargets?.machineReason == nil
            && moveTargets?.machines.contains { $0.id == machine.id && !$0.current && $0.available } == true
    }

    public private(set) var detail: SessionSettingsDetail?
    public private(set) var settings: SessionSettingsValues?
    public private(set) var shareLink: ShareLink?
    public private(set) var loading = false
    public private(set) var loadError: String?
    /// The last write the server refused, with its reason.
    public var saveError: String?
    /// The restart this sheet asked for, once the server queued it.
    public private(set) var restartQueued: SessionRestartResponse?
    public private(set) var restarting = false
    /// Variables changed while the sheet is open, which the restart banner names.
    public private(set) var changedKeys: Set<String> = []
    /// Set by the sheet from the session row: a turn is in flight.
    public var turnRunning = false

    public init(sessionID: String, api: SessionSettingsAPI, detail: SessionSettingsDetail? = nil,
                shareLink: ShareLink? = nil) {
        self.sessionID = sessionID
        self.api = api
        self.detail = detail
        self.settings = detail?.settings
        self.shareLink = shareLink
    }

    // MARK: reads

    public func load() async {
        loading = true
        defer { loading = false }
        async let targets = try? api.sessionMoveTargets(sessionID)
        do {
            let read = try await api.sessionSettingsDetail(sessionID)
            detail = read
            settings = read.settings ?? settings
            loadError = read.settings == nil ? Self.unsupported(OrbitL10n(.en)) : nil
        } catch {
            loadError = APIClient.failureReason(error)
        }
        moveTargets = await targets
        if let read = try? await api.shareLink(.session, sessionID) { shareLink = read.link }
    }

    public func refreshMachineTargets() async {
        guard !moving, let targets = try? await api.sessionMoveTargets(sessionID), !moving else { return }
        moveTargets = targets
    }

    public func observeSession(_ signal: SessionSignal) {
        lastSessionSignal = signal
    }

    public func handleSessionSignalChange(_ signal: SessionSignal) async {
        guard lastSessionSignal != signal else { return }
        lastSessionSignal = signal
        let beforeID = currentMachine?.id
        await refreshMachineTargets()
        if let beforeID, currentMachine?.id != beforeID {
            moveError = nil
            if let read = try? await api.sessionSettingsDetail(sessionID) { detail = read }
        }
    }

    public var publicLinkOn: Bool { shareLink.map { $0.state == .active } ?? false }

    public var compactAt: String { SessionSettingsPanel.compactValue(settings?.env ?? [:]) }

    public var restartBanner: SessionSettingsPanel.RestartBanner? { banner(in: OrbitL10n(.en)) }

    /// `restartBanner` in one UI language, said where it is drawn.
    public func banner(in l10n: OrbitL10n) -> SessionSettingsPanel.RestartBanner? {
        SessionSettingsPanel.restartBanner(pending: settings?.envPendingRestart ?? false, turnRunning: turnRunning,
                                           queued: restartQueued, changedKeys: changedKeys, l10n: l10n)
    }

    /// `loadError` in one UI language: the panel's own line said again, a server's reason as it came.
    public func loadFailure(in l10n: OrbitL10n) -> String? {
        loadError == Self.unsupported(OrbitL10n(.en)) ? Self.unsupported(l10n) : loadError
    }

    private static func unsupported(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.consoleMoreSettingsUnsupported) }

    // MARK: writes — each one at once

    public func move(to machine: SessionMoveMachine) async {
        guard canMove(to: machine) else { return }
        let source = currentMachine?.runnerName
        movingTo = machine.runnerName
        moveError = nil
        defer { movingTo = nil }
        do {
            try await api.moveSession(sessionID, toMachine: machine.id)
            movedFrom = source
            lastMovedMachine = machine
            moveTargets = try? await api.sessionMoveTargets(sessionID)
            if let read = try? await api.sessionSettingsDetail(sessionID) { detail = read }
        } catch {
            moveError = APIClient.failureReason(error)
            if case APIError.http(409, _) = error,
               let targets = try? await api.sessionMoveTargets(sessionID) {
                moveTargets = targets
            }
        }
    }

    public func setNotifyTurnFinished(_ value: SessionNotifyOverride) async {
        await write(SessionSettingsPatch(notifyTurnFinished: value)) { $0.notifyTurnFinished = value }
    }

    public func setNotifyNeedsYou(_ value: SessionNotifyOverride) async {
        await write(SessionSettingsPatch(notifyNeedsYou: value)) { $0.notifyNeedsYou = value }
    }

    public func setMuted(_ value: Bool) async {
        await write(SessionSettingsPatch(muted: value)) { $0.muted = value }
    }

    public func setCompactAt(_ size: String) async {
        guard let env = settings?.env else { return }
        await writeEnv(SessionSettingsPanel.env(env, compactAt: size), changed: SessionSettingsPanel.autoCompactVariable)
    }

    /// Adds or changes one of the session's variables; renaming one drops the old name.
    public func setVariable(_ key: String, value: String, replacing old: String? = nil) async {
        guard var env = settings?.env else { return }
        let key = key.trimmingCharacters(in: .whitespaces)
        if let old, old != key { env[old] = nil }
        env[key] = value
        await writeEnv(env, changed: key)
    }

    public func removeVariable(_ key: String) async {
        guard var env = settings?.env, env[key] != nil else { return }
        env[key] = nil
        await writeEnv(env, changed: key)
    }

    public func restart() async {
        guard !restarting else { return }
        restarting = true
        defer { restarting = false }
        do {
            restartQueued = try await api.restartSession(sessionID)
            saveError = nil
        } catch APIError.http(409, _) {
            // The engine ended meanwhile: nothing to restart, the next message starts with the new env.
            if let read = try? await api.sessionSettingsDetail(sessionID) {
                detail = read
                settings = read.settings ?? settings
            }
            settings?.envPendingRestart = false
        } catch {
            saveError = APIClient.failureReason(error)
        }
    }

    public func setPublicLink(_ on: Bool) async {
        let before = shareLink
        do {
            if on {
                shareLink = try await api.putShareLink(.session, sessionID, PutShareLinkRequest())
            } else {
                shareLink = nil
                try await api.turnOffShareLink(.session, sessionID)
            }
            saveError = nil
        } catch {
            shareLink = before
            saveError = APIClient.failureReason(error)
        }
    }

    private func writeEnv(_ env: [String: String], changed key: String) async {
        let ok = await write(SessionSettingsPatch(env: env)) { $0.env = env }
        if ok {
            changedKeys.insert(key)
            restartQueued = nil
        }
    }

    @discardableResult
    private func write(_ patch: SessionSettingsPatch, _ apply: (inout SessionSettingsValues) -> Void) async -> Bool {
        guard let before = settings else { return false }
        var next = before
        apply(&next)
        settings = next
        do {
            settings = try await api.patchSessionSettings(sessionID, patch)
            saveError = nil
            return true
        } catch {
            settings = before
            saveError = APIClient.failureReason(error)
            return false
        }
    }
}
