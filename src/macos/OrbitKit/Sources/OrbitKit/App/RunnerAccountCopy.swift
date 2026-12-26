import Foundation

/// What a runner's engine page says about removing Default from Orbit and bringing it back.
/// Backed by shared `OrbitL10n.Settings.runnerAccount*` / `runnerDefault*` catalog keys across
/// Web, macOS/iOS, and Android (`RunnerAccountCopyParityTests`).
public enum RunnerAccountCopy {
    private static let en = OrbitL10n(.en)

    /// The question in front of an account's Remove: Default's, and an added account's while Default
    /// is removed from Orbit.
    public static func runnerAccountRemoveTitle(name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerAccountRemoveTitle, ["name": .text(name)])
    }

    /// Removing an added account while Default is in use.
    public static func removeDetail(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountRemoveDetail) }
    public static var RUNNER_ACCOUNT_REMOVE_DETAIL: String { removeDetail(en) }

    /// Removing Default, which only Orbit stops using; `cli` is the CLI's own name (Codex, Claude Code).
    public static func runnerDefaultRemoveDetail(runner: String, cli: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDefaultRemoveDetail, ["runner": .text(runner), "cli": .text(cli)])
    }

    /// Removing an added account while Default is removed from Orbit, with another account left.
    public static func runnerAccountRemoveDetailAutomatic(runner: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerAccountRemoveDetailAutomatic, ["runner": .text(runner)])
    }

    /// Removing the last account Orbit uses while Default is removed: the removal holds only while
    /// another account is there, so Default (`name`) comes back into use.
    public static func runnerAccountRemoveDetailLast(runner: String, name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerAccountRemoveDetailLast, ["runner": .text(runner), "name": .text(name)])
    }

    /// The line that ends an engine's accounts while its Default is removed from Orbit: its name, and
    /// its directory the way a terminal spells it (`~/.codex`).
    public static func runnerDefaultRemovedLine(name: String, dir: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDefaultRemovedLine, ["name": .text(name), "dir": .text(dir)])
    }

    /// That line's button, which brings Default back.
    public static func defaultUseAgain(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDefaultUseAgain) }
    public static var RUNNER_DEFAULT_USE_AGAIN: String { defaultUseAgain(en) }

    public static func runnerDefaultUseAgainFailed(name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDefaultUseAgainFailed, ["name": .text(name)])
    }

    /// Over the sessions a refused removal lists, when one session in the account can't move to another.
    public static func runnerAccountInUseOne(engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerAccountInUseOne, ["engine": .text(engine)])
    }

    /// The same, when several sessions in it can't move.
    public static func runnerAccountInUseMany(engine: String, count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerAccountInUseMany, ["engine": .text(engine), "count": .text("\(count)")])
    }

    /// Under an account whose removal is waiting on the one session it moved to another account to leave.
    public static func runnerAccountMovingOne(engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerAccountMovingOne, ["engine": .text(engine)])
    }

    /// The same, when it moved several.
    public static func runnerAccountMovingMany(engine: String, count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerAccountMovingMany, ["engine": .text(engine), "count": .text("\(count)")])
    }

    /// Each listed session's way to it.
    public static func inUseOpen(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountInUseOpen) }
    public static var RUNNER_ACCOUNT_IN_USE_OPEN: String { inUseOpen(en) }
    /// A listed session in a turn (RUNNING, or PENDING on its way to one).
    public static func inUseRunning(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountInUseRunning) }
    public static var RUNNER_ACCOUNT_IN_USE_RUNNING: String { inUseRunning(en) }
    /// A listed session between turns (AWAITING_INPUT): its process still holds the account.
    public static func inUseWaiting(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountInUseWaiting) }
    public static var RUNNER_ACCOUNT_IN_USE_WAITING: String { inUseWaiting(en) }
    /// A listed session with no title yet.
    public static func inUseUntitled(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountInUseUntitled) }
    public static var RUNNER_ACCOUNT_IN_USE_UNTITLED: String { inUseUntitled(en) }

    /// An added Claude Code account's way to become the Default: the item in its ⋯ menu, and what it does.
    public static func setDefault(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountSetDefault) }
    public static var RUNNER_ACCOUNT_SET_DEFAULT: String { setDefault(en) }
    public static func setDefaultHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountSetDefaultHint) }
    public static var RUNNER_ACCOUNT_SET_DEFAULT_HINT: String { setDefaultHint(en) }
    /// Why that item can't be chosen: the runner is offline, too old to swap logins, or swapping already.
    public static func setDefaultOffline(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountSetDefaultOffline) }
    public static var RUNNER_ACCOUNT_SET_DEFAULT_OFFLINE: String { setDefaultOffline(en) }
    public static func setDefaultUpdate(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountSetDefaultUpdate) }
    public static var RUNNER_ACCOUNT_SET_DEFAULT_UPDATE: String { setDefaultUpdate(en) }
    public static func setDefaultBusy(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountSetDefaultBusy) }
    public static var RUNNER_ACCOUNT_SET_DEFAULT_BUSY: String { setDefaultBusy(en) }

    /// The question in front of Set as default.
    public static func runnerAccountSetDefaultTitle(name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerAccountSetDefaultTitle, ["name": .text(name)])
    }

    /// What Set as default comes to: `name` is the added account and `dir` its folder, `defaultName` and
    /// `defaultDir` the Default's, each the way a terminal spells it.
    public static func runnerAccountSetDefaultDetail(
        name: String,
        defaultDir: String,
        defaultName: String,
        dir: String,
        runner: String,
        l10n: OrbitL10n = OrbitL10n(.en)
    ) -> String {
        l10n.t(OrbitL10n.Settings.runnerAccountSetDefaultDetail, [
            "name": .text(name),
            "defaultDir": .text(defaultDir),
            "defaultName": .text(defaultName),
            "dir": .text(dir),
            "runner": .text(runner),
        ])
    }

    /// The confirmation's own button.
    public static func setDefaultConfirm(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountSetDefaultConfirm) }
    public static var RUNNER_ACCOUNT_SET_DEFAULT_CONFIRM: String { setDefaultConfirm(en) }

    /// Under the account while it is being made the Default, with no turn left to wait for.
    public static func runnerAccountSettingDefault(name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerAccountSettingDefault, ["name": .text(name)])
    }

    /// The same, while one session on either account finishes its turn.
    public static func runnerAccountSettingDefaultOne(name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerAccountSettingDefaultOne, ["name": .text(name)])
    }

    /// The same, while several do.
    public static func runnerAccountSettingDefaultMany(name: String, count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerAccountSettingDefaultMany, ["name": .text(name), "count": .text("\(count)")])
    }

    /// Beside it, while Claude Code runs in a terminal on either folder: the swap waits for it to exit.
    public static func settingDefaultTerminal(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountSettingDefaultTerminal) }
    public static var RUNNER_ACCOUNT_SETTING_DEFAULT_TERMINAL: String { settingDefaultTerminal(en) }

    /// A swap that failed, or that the control plane refused: over the reason.
    public static func runnerAccountSetDefaultFailed(name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerAccountSetDefaultFailed, ["name": .text(name)])
    }

    /// Under that reason: a failed swap puts both logins back.
    public static func setDefaultUnchanged(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountSetDefaultUnchanged) }
    public static var RUNNER_ACCOUNT_SET_DEFAULT_UNCHANGED: String { setDefaultUnchanged(en) }

    /// What a former Default is called while the owner has not named it and no email is known for it.
    public static func formerDefault(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAccountFormerDefault) }
    public static var RUNNER_ACCOUNT_FORMER_DEFAULT: String { formerDefault(en) }

    /// The question in front of Default's Sign out…, which deletes its login from the machine.
    public static func runnerDefaultSignOutTitle(name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDefaultSignOutTitle, ["name": .text(name)])
    }

    /// What Sign out of Default does to the machine: the login goes, the history and settings stay.
    public static func runnerDefaultSignOutDetail(runner: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDefaultSignOutDetail, ["runner": .text(runner)])
    }

    /// Added for Claude Code and Codex, whose CLI shares Default's login; `command` is `claude` or `codex`.
    public static func runnerDefaultSignOutTerminal(runner: String, command: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDefaultSignOutTerminal, ["runner": .text(runner), "command": .text(command)])
    }

    public static func defaultSignOutConfirm(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDefaultSignOutConfirm) }
    public static var RUNNER_DEFAULT_SIGN_OUT_CONFIRM: String { defaultSignOutConfirm(en) }

    /// The menu item, and the row's state while the runner takes the login off the machine.
    public static func defaultSignOut(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDefaultSignOut) }
    public static var RUNNER_DEFAULT_SIGN_OUT: String { defaultSignOut(en) }
    public static func defaultSigningOut(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDefaultSigningOut) }
    public static var RUNNER_DEFAULT_SIGNING_OUT: String { defaultSigningOut(en) }

    /// The second question, after the runner refused because sessions are running on Default.
    public static func runnerDefaultSignOutRunningOne(name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDefaultSignOutRunningOne, ["name": .text(name)])
    }

    public static func runnerDefaultSignOutRunningMany(count: Int, name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDefaultSignOutRunningMany, ["count": .text("\(count)"), "name": .text(name)])
    }

    public static func defaultSignOutRunningDetail(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDefaultSignOutRunningDetail) }
    public static var RUNNER_DEFAULT_SIGN_OUT_RUNNING_DETAIL: String { defaultSignOutRunningDetail(en) }

    public static func runnerDefaultSignOutFailed(name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDefaultSignOutFailed, ["name": .text(name)])
    }
}
