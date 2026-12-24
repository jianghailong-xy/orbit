import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words about the same machine, and this is the tripwire that keeps
/// them saying them.
///
/// `RunnerPageCopy` is a hand-copy of the web's `src/web/src/lib/runnerCopy.ts`: the Runners list's
/// third line, a runner page's Needs Attention card and the web card are one sentence, and the Swift
/// client and the browser bundle share no compiler. runnerCopy.ts is written to be read as text (its
/// header says so, and its own spec holds it to the shape): one `export const X = '…'` per fixed
/// sentence, and one `export function` per sentence with values in it, whose body is a single
/// template literal. So this reads it as text, puts each `'…' + '…'` wrap back together, holds every
/// Swift constant to the web declaration of the same name, and renders every Swift template with
/// sentinel values to compare the whole sentence.
///
/// Names correspond one to one: a sentence added at one end and not the other fails here too,
/// unless it is named below as a sentence only one client has.
/// Shaped after `EvidenceDecisionCopyParityTests`, including that a missing counterpart is a failure
/// and never an `XCTSkip`.
final class RunnerPageCopyParityTests: XCTestCase {

    private static let webCopy = "src/web/src/lib/runnerCopy.ts"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/RunnerPageCopy.swift"

    /// Sentences only the browser's machine page says, so there is nothing on this side to hold them
    /// to. `MANAGED_RUNNER_NOT_REPORTED` is the web's pre-report state of a managed runner: its
    /// Resources and Engines each say this one line, and no update badges or engine rows are drawn
    /// (`MachineSettingsPage`'s `managedWaiting`, web commit 1c28b3603). These clients' machine page
    /// has no managed-row state — a runner that has not reported keeps its Resources tiles and says
    /// "This runner hasn’t reported its engines yet." under Engines — so this client never says it.
    /// The web's sentences OrbitKit does not hold yet, kept green while the Apple card catches up:
    /// the machine page's API-keys footer (EngineKeysFooter) landed on web first.
    private static let webOnly: Set<String> = ["MANAGED_RUNNER_NOT_REPORTED",
                                               "ENGINE_KEYS_OR", "ENGINE_KEYS_LEAD", "ENGINE_KEYS_REST",
                                               "ENGINE_KEYS_CONNECT", "ENGINE_KEYS_TAG", "ENGINE_KEYS_MANAGE"]

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        var description: String {
            "\(RunnerPageCopyParityTests.webCopy) was not found above this test file. OrbitKit's "
                + "RunnerPageCopy is one half of a pair; if the web half moved, move this check with "
                + "it rather than deleting it."
        }
    }

    /// The repo root, found by walking up from this file until the web copy is under foot.
    /// Not a fixed number of `..` hops: the depth of this file is not the thing being asserted.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webCopy).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`: a check that quietly opts out is a check
        // that reports green on exactly the day the thing it watches went missing.
        throw ParityError.noRepo
    }

    private func source(_ relative: String) throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent(relative), encoding: .utf8)
    }

    /// runnerCopy.ts with its string literals put back together. A long sentence wraps as
    /// `'…' + '…'`, and a value may sit on the line under its `=`; where those wraps fall is a
    /// formatting decision while the words are the contract.
    private func flatWebCopy() throws -> String {
        try source(Self.webCopy)
            .replacingOccurrences(of: "'\\s*\\+\\s*'", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*'", with: "= '", options: .regularExpression)
    }

    /// Every match of `pattern`, as its capture groups, in source order.
    private func captures(_ source: String, _ pattern: String) throws -> [[String]] {
        let re = try NSRegularExpression(pattern: pattern, options: [.anchorsMatchLines])
        return re.matches(in: source, range: NSRange(source.startIndex..., in: source)).map { match in
            (1..<match.numberOfRanges).map { index in
                Range(match.range(at: index), in: source).map { String(source[$0]) } ?? ""
            }
        }
    }

    /// Every `export const NAME = '…';` the web file declares, by name.
    private func webConstants() throws -> [String: String] {
        let found = try captures(try flatWebCopy(), "^export const ([A-Z0-9_]+) = '([^'\\n]*)';$")
        return Dictionary(found.map { ($0[0], $0[1]) }, uniquingKeysWith: { first, _ in first })
    }

    /// Every `export function name(…): string { return `…`; }`, by name: the whole template.
    private func webTemplates() throws -> [String: String] {
        let found = try captures(try flatWebCopy(),
                                 "^export function (\\w+)\\([^)]*\\): string \\{\\n  return `([^`]*)`;\\n\\}$")
        return Dictionary(found.map { ($0[0], $0[1]) }, uniquingKeysWith: { first, _ in first })
    }

    // MARK: this end

    private static let constants: [(name: String, value: String)] = [
        ("RUNNER_ONLINE", RunnerPageCopy.RUNNER_ONLINE),
        ("RUNNER_OFFLINE", RunnerPageCopy.RUNNER_OFFLINE),
        ("RUNNER_LINE_SEPARATOR", RunnerPageCopy.RUNNER_LINE_SEPARATOR),
        ("RUNNER_ADD", RunnerPageCopy.RUNNER_ADD),
        ("RUNNER_ADD_FOOTER", RunnerPageCopy.RUNNER_ADD_FOOTER),
        ("RUNNER_NEEDS_ATTENTION", RunnerPageCopy.RUNNER_NEEDS_ATTENTION),
        ("RUNNER_CAPACITY", RunnerPageCopy.RUNNER_CAPACITY),
        ("RUNNER_ENGINES", RunnerPageCopy.RUNNER_ENGINES),
        ("RUNNER_WORKSPACES", RunnerPageCopy.RUNNER_WORKSPACES),
        ("RUNNER_ABOUT", RunnerPageCopy.RUNNER_ABOUT),
        ("RUNNER_TEAMS", RunnerPageCopy.RUNNER_TEAMS),
        ("RUNNER_TEAM_ADD", RunnerPageCopy.RUNNER_TEAM_ADD),
        ("RUNNER_TEAM_SAVE", RunnerPageCopy.RUNNER_TEAM_SAVE),
        ("RUNNER_TEAM_TAKE_BACK", RunnerPageCopy.RUNNER_TEAM_TAKE_BACK),
        ("RUNNER_RESOURCES", RunnerPageCopy.RUNNER_RESOURCES),
        ("MANAGED_RUNNER_NOT_REPORTED", RunnerPageCopy.MANAGED_RUNNER_NOT_REPORTED),
        ("RUNNER_RESOURCES_CPU", RunnerPageCopy.RUNNER_RESOURCES_CPU),
        ("RUNNER_RESOURCES_MEMORY", RunnerPageCopy.RUNNER_RESOURCES_MEMORY),
        ("RUNNER_RESOURCES_LIVE", RunnerPageCopy.RUNNER_RESOURCES_LIVE),
        ("RUNNER_RESOURCES_OFFLINE", RunnerPageCopy.RUNNER_RESOURCES_OFFLINE),
        ("RUNNER_RESOURCES_DISK_ONLY", RunnerPageCopy.RUNNER_RESOURCES_DISK_ONLY),
        ("RUNNER_RESOURCES_UPDATE", RunnerPageCopy.RUNNER_RESOURCES_UPDATE),
        ("RUNNER_RESOURCES_NO_READING", RunnerPageCopy.RUNNER_RESOURCES_NO_READING),
        ("MANAGED_RUNNER_LABEL", RunnerPageCopy.MANAGED_RUNNER_LABEL),
        ("MANAGED_RUNNER_KEPT_UP_TO_DATE", RunnerPageCopy.MANAGED_RUNNER_KEPT_UP_TO_DATE),
        ("MANAGED_RUNNER_UPDATED_BY_ORBIT", RunnerPageCopy.MANAGED_RUNNER_UPDATED_BY_ORBIT),
        ("MANAGED_UPDATE_ROW_LABEL", RunnerPageCopy.MANAGED_UPDATE_ROW_LABEL),
        ("MANAGED_UPDATE_ROW_TITLE", RunnerPageCopy.MANAGED_UPDATE_ROW_TITLE),
        ("MANAGED_UPDATE_AVAILABLE_BODY", RunnerPageCopy.MANAGED_UPDATE_AVAILABLE_BODY),
        ("MANAGED_UPDATE_TAG_UPDATED", RunnerPageCopy.MANAGED_UPDATE_TAG_UPDATED),
        ("RUNNER_BETA_HELD_ACTION", RunnerPageCopy.RUNNER_BETA_HELD_ACTION),
        ("MANAGED_UPDATE_NOW_SERVICES", RunnerPageCopy.MANAGED_UPDATE_NOW_SERVICES),
        ("RUNNER_RESOURCES_MEMORY_FULL", RunnerPageCopy.RUNNER_RESOURCES_MEMORY_FULL),
        ("RUNNER_CPU_ONE_CORE", RunnerPageCopy.RUNNER_CPU_ONE_CORE),
        ("RUNNER_MAX_CONCURRENT", RunnerPageCopy.RUNNER_MAX_CONCURRENT),
        ("RUNNER_MAX_CONCURRENT_UNIT", RunnerPageCopy.RUNNER_MAX_CONCURRENT_UNIT),
        ("RUNNER_MAX_CONCURRENT_DECREASE", RunnerPageCopy.RUNNER_MAX_CONCURRENT_DECREASE),
        ("RUNNER_MAX_CONCURRENT_INCREASE", RunnerPageCopy.RUNNER_MAX_CONCURRENT_INCREASE),
        ("RUNNER_EDIT", RunnerPageCopy.RUNNER_EDIT),
        ("RUNNER_LANDING_JOBS", RunnerPageCopy.RUNNER_LANDING_JOBS),
        ("RUNNER_HOLD_MEMORY_LOW", RunnerPageCopy.RUNNER_HOLD_MEMORY_LOW),
        ("RUNNER_HOLD_DISK_LOW", RunnerPageCopy.RUNNER_HOLD_DISK_LOW),
        ("RUNNER_HOLD_UPDATING", RunnerPageCopy.RUNNER_HOLD_UPDATING),
        ("RUNNER_HOLD_STOPPING", RunnerPageCopy.RUNNER_HOLD_STOPPING),
        ("RUNNER_HOLD_CHECKOUT_BUSY", RunnerPageCopy.RUNNER_HOLD_CHECKOUT_BUSY),
        ("RUNNER_HOLD_LIMIT_HELD", RunnerPageCopy.RUNNER_HOLD_LIMIT_HELD),
        ("RUNNER_HOLD_AT_CAPACITY", RunnerPageCopy.RUNNER_HOLD_AT_CAPACITY),
        ("RUNNER_DISK", RunnerPageCopy.RUNNER_DISK),
        ("RUNNER_KEEP_FREE", RunnerPageCopy.RUNNER_KEEP_FREE),
        ("RUNNER_KEEP_FREE_OFF", RunnerPageCopy.RUNNER_KEEP_FREE_OFF),
        ("RUNNER_KEEP_FREE_10_GB", RunnerPageCopy.RUNNER_KEEP_FREE_10_GB),
        ("RUNNER_KEEP_FREE_20_GB", RunnerPageCopy.RUNNER_KEEP_FREE_20_GB),
        ("RUNNER_KEEP_FREE_50_GB", RunnerPageCopy.RUNNER_KEEP_FREE_50_GB),
        ("RUNNER_CAPACITY_FOOTER", RunnerPageCopy.RUNNER_CAPACITY_FOOTER),
        ("RUNNER_ENGINE_SIGNED_IN", RunnerPageCopy.RUNNER_ENGINE_SIGNED_IN),
        ("RUNNER_ENGINE_SIGNED_OUT", RunnerPageCopy.RUNNER_ENGINE_SIGNED_OUT),
        ("RUNNER_ENGINE_NOT_INSTALLED", RunnerPageCopy.RUNNER_ENGINE_NOT_INSTALLED),
        ("RUNNER_ENGINE_UP_TO_DATE", RunnerPageCopy.RUNNER_ENGINE_UP_TO_DATE),
        ("RUNNER_ENGINE_NO_QUOTA", RunnerPageCopy.RUNNER_ENGINE_NO_QUOTA),
        ("RUNNER_ENGINE_NO_QUOTA_LIMIT", RunnerPageCopy.RUNNER_ENGINE_NO_QUOTA_LIMIT),
        ("RUNNER_ENGINE_COULDNT_CHECK", RunnerPageCopy.RUNNER_ENGINE_COULDNT_CHECK),
        ("RUNNER_ENGINE_KEYCHAIN_UNREADABLE_NOTE", RunnerPageCopy.RUNNER_ENGINE_KEYCHAIN_UNREADABLE_NOTE),
        ("RUNNER_ENGINE_NO_READING", RunnerPageCopy.RUNNER_ENGINE_NO_READING),
        ("RUNNER_ENGINE_QUOTA_UNREAD", RunnerPageCopy.RUNNER_ENGINE_QUOTA_UNREAD),
        ("RUNNER_ENGINE_QUOTA_NO_ANSWER", RunnerPageCopy.RUNNER_ENGINE_QUOTA_NO_ANSWER),
        ("RUNNER_ENGINE_QUOTA_CHECK_NETWORK", RunnerPageCopy.RUNNER_ENGINE_QUOTA_CHECK_NETWORK),
        ("RUNNER_ENGINE_USES_API_KEYS", RunnerPageCopy.RUNNER_ENGINE_USES_API_KEYS),
        ("RUNNER_ENGINE_NO_PROVIDER_KEY", RunnerPageCopy.RUNNER_ENGINE_NO_PROVIDER_KEY),
        ("RUNNER_SIGN_IN", RunnerPageCopy.RUNNER_SIGN_IN),
        ("RUNNER_UPDATE_ENGINES_NOW", RunnerPageCopy.RUNNER_UPDATE_ENGINES_NOW),
        ("RUNNER_ENGINE_UPDATE_DISMISS", RunnerPageCopy.RUNNER_ENGINE_UPDATE_DISMISS),
        ("AGENT_FIX_BUTTON", RunnerPageCopy.AGENT_FIX_BUTTON),
        ("AGENT_FIX_OPEN_SESSION", RunnerPageCopy.AGENT_FIX_OPEN_SESSION),
        ("AGENT_FIX_FAILED", RunnerPageCopy.AGENT_FIX_FAILED),
        ("RUNNER_REFRESH_MODEL_LISTS", RunnerPageCopy.RUNNER_REFRESH_MODEL_LISTS),
        ("RUNNER_ENGINES_FOOTER", RunnerPageCopy.RUNNER_ENGINES_FOOTER),
        ("ENGINE_KEYS_OR", RunnerPageCopy.ENGINE_KEYS_OR),
        ("ENGINE_KEYS_LEAD", RunnerPageCopy.ENGINE_KEYS_LEAD),
        ("ENGINE_KEYS_REST", RunnerPageCopy.ENGINE_KEYS_REST),
        ("ENGINE_KEYS_CONNECT", RunnerPageCopy.ENGINE_KEYS_CONNECT),
        ("ENGINE_KEYS_TAG", RunnerPageCopy.ENGINE_KEYS_TAG),
        ("ENGINE_KEYS_MANAGE", RunnerPageCopy.ENGINE_KEYS_MANAGE),
        ("RUNNER_ENGINES_MANAGED_FOOTER", RunnerPageCopy.RUNNER_ENGINES_MANAGED_FOOTER),
        ("RUNNER_ENGINES_OFFLINE_FOOTER", RunnerPageCopy.RUNNER_ENGINES_OFFLINE_FOOTER),
        ("RUNNER_ENGINE_RENEW", RunnerPageCopy.RUNNER_ENGINE_RENEW),
        ("RUNNER_ENGINE_ACCOUNT_SIGNED_OUT_NOTE", RunnerPageCopy.RUNNER_ENGINE_ACCOUNT_SIGNED_OUT_NOTE),
        ("RUNNER_WORKSPACE_WORKTREES", RunnerPageCopy.RUNNER_WORKSPACE_WORKTREES),
        ("RUNNER_ABOUT_NAME", RunnerPageCopy.RUNNER_ABOUT_NAME),
        ("RUNNER_ABOUT_HOSTNAME", RunnerPageCopy.RUNNER_ABOUT_HOSTNAME),
        ("RUNNER_ABOUT_VERSION", RunnerPageCopy.RUNNER_ABOUT_VERSION),
        ("RUNNER_ABOUT_RUNS_AS", RunnerPageCopy.RUNNER_ABOUT_RUNS_AS),
        ("RUNNER_ABOUT_REPOS_FOLDER", RunnerPageCopy.RUNNER_ABOUT_REPOS_FOLDER),
        ("RUNNER_ABOUT_LAST_CHECK_IN", RunnerPageCopy.RUNNER_ABOUT_LAST_CHECK_IN),
        ("RUNNER_ABOUT_REGISTERED", RunnerPageCopy.RUNNER_ABOUT_REGISTERED),
        ("RUNNER_ABOUT_LAST_UPDATE", RunnerPageCopy.RUNNER_ABOUT_LAST_UPDATE),
        ("RUNNER_VERSION_LATEST", RunnerPageCopy.RUNNER_VERSION_LATEST),
        ("RUNNER_VERSION_INSTALLS_WHEN_IDLE", RunnerPageCopy.RUNNER_VERSION_INSTALLS_WHEN_IDLE),
        ("RUNNER_VERSION_NOT_ROLLED_OUT", RunnerPageCopy.RUNNER_VERSION_NOT_ROLLED_OUT),
        ("RUNNER_RUNS_AS_ROOT", RunnerPageCopy.RUNNER_RUNS_AS_ROOT),
        ("RUNNER_RUNS_AS_REGULAR_USER", RunnerPageCopy.RUNNER_RUNS_AS_REGULAR_USER),
        ("RUNNER_ROOT_NO_BYPASS", RunnerPageCopy.RUNNER_ROOT_NO_BYPASS),
        ("RUNNER_ROTATE_TOKEN", RunnerPageCopy.RUNNER_ROTATE_TOKEN),
        ("RUNNER_ROTATE_TOKEN_FOOTER", RunnerPageCopy.RUNNER_ROTATE_TOKEN_FOOTER),
        ("RUNNER_REMOVE", RunnerPageCopy.RUNNER_REMOVE),
        ("RUNNER_REMOVE_FOOTER", RunnerPageCopy.RUNNER_REMOVE_FOOTER),
        ("RUNNER_ASK_AGENT", RunnerPageCopy.RUNNER_ASK_AGENT),
        ("RUNNER_ASK_AGENT_HELP", RunnerPageCopy.RUNNER_ASK_AGENT_HELP),
        ("RUNNER_RUN_YOURSELF", RunnerPageCopy.RUNNER_RUN_YOURSELF),
        ("RUNNER_ADD_LEAD", RunnerPageCopy.RUNNER_ADD_LEAD),
        ("RUNNER_PLATFORM_MACOS", RunnerPageCopy.RUNNER_PLATFORM_MACOS),
        ("RUNNER_PLATFORM_LINUX", RunnerPageCopy.RUNNER_PLATFORM_LINUX),
        ("RUNNER_PLATFORM_WINDOWS", RunnerPageCopy.RUNNER_PLATFORM_WINDOWS),
        ("RUNNER_COPY", RunnerPageCopy.RUNNER_COPY),
        ("RUNNER_SHARE", RunnerPageCopy.RUNNER_SHARE),
        ("RUNNER_WAITING_FOR_NEW", RunnerPageCopy.RUNNER_WAITING_FOR_NEW),
        ("RUNNER_NO_BROWSER", RunnerPageCopy.RUNNER_NO_BROWSER),
        ("RUNNER_DEVICE_CODE", RunnerPageCopy.RUNNER_DEVICE_CODE),
        ("RUNNER_DEVICE_CODE_PLACEHOLDER", RunnerPageCopy.RUNNER_DEVICE_CODE_PLACEHOLDER),
        ("RUNNER_DEVICE_CODE_FOOTER", RunnerPageCopy.RUNNER_DEVICE_CODE_FOOTER),
        ("RUNNER_APPROVE", RunnerPageCopy.RUNNER_APPROVE),
        ("RUNNER_REREGISTER", RunnerPageCopy.RUNNER_REREGISTER),
        ("RUNNER_DENY", RunnerPageCopy.RUNNER_DENY),
        ("RUNNER_DEVICE_APPROVED", RunnerPageCopy.RUNNER_DEVICE_APPROVED),
        ("RUNNER_DEVICE_DENIED", RunnerPageCopy.RUNNER_DEVICE_DENIED),
        ("RUNNER_DEVICE_DENIED_DETAIL", RunnerPageCopy.RUNNER_DEVICE_DENIED_DETAIL),
        ("RUNNER_DEVICE_NAME_TAKEN_DETAIL", RunnerPageCopy.RUNNER_DEVICE_NAME_TAKEN_DETAIL),
        ("RUNNER_ENROLL_TITLE", RunnerPageCopy.RUNNER_ENROLL_TITLE),
        ("RUNNER_ENROLL_REREGISTER_TITLE", RunnerPageCopy.RUNNER_ENROLL_REREGISTER_TITLE),
        ("RUNNER_ENROLL_LEAD", RunnerPageCopy.RUNNER_ENROLL_LEAD),
        ("RUNNER_ENROLL_CODE_HINT", RunnerPageCopy.RUNNER_ENROLL_CODE_HINT),
        ("RUNNER_ENROLL_NOTE", RunnerPageCopy.RUNNER_ENROLL_NOTE),
        ("RUNNER_ENROLL_EXPIRED", RunnerPageCopy.RUNNER_ENROLL_EXPIRED),
        ("RUNNER_ENROLL_EXPIRED_DETAIL", RunnerPageCopy.RUNNER_ENROLL_EXPIRED_DETAIL),
        ("RUNNER_WINDOWS_NOTE", RunnerPageCopy.RUNNER_WINDOWS_NOTE),
        ("RUNNER_LOGIN_CLAUDE", RunnerPageCopy.RUNNER_LOGIN_CLAUDE),
        ("RUNNER_LOGIN_CODEX", RunnerPageCopy.RUNNER_LOGIN_CODEX),
        ("RUNNER_LOGIN_KIMI", RunnerPageCopy.RUNNER_LOGIN_KIMI),
        ("RUNNER_NAMES_COMMA", RunnerPageCopy.RUNNER_NAMES_COMMA),
        ("RUNNER_UNIT_MINUTE", RunnerPageCopy.RUNNER_UNIT_MINUTE),
        ("RUNNER_UNIT_MINUTES", RunnerPageCopy.RUNNER_UNIT_MINUTES),
        ("RUNNER_UNIT_HOUR", RunnerPageCopy.RUNNER_UNIT_HOUR),
        ("RUNNER_UNIT_HOURS", RunnerPageCopy.RUNNER_UNIT_HOURS),
        ("RUNNER_UNIT_DAY", RunnerPageCopy.RUNNER_UNIT_DAY),
        ("RUNNER_UNIT_DAYS", RunnerPageCopy.RUNNER_UNIT_DAYS),
        ("ATTENTION_NEVER_CHECKED_IN", RunnerPageCopy.ATTENTION_NEVER_CHECKED_IN),
        ("ATTENTION_OFFLINE_ONE_SESSION_WAITS", RunnerPageCopy.ATTENTION_OFFLINE_ONE_SESSION_WAITS),
        ("ATTENTION_OFFLINE_WAKE", RunnerPageCopy.ATTENTION_OFFLINE_WAKE),
        ("ATTENTION_NO_CLI_SIGNED_IN_SHORT", RunnerPageCopy.ATTENTION_NO_CLI_SIGNED_IN_SHORT),
        ("ATTENTION_NO_CLI_SIGNED_IN", RunnerPageCopy.ATTENTION_NO_CLI_SIGNED_IN),
        ("RUNNER_REPAIR", RunnerPageCopy.RUNNER_REPAIR),
        ("RUNNER_GIT_MERGE", RunnerPageCopy.RUNNER_GIT_MERGE),
        ("RUNNER_GIT_REBASE", RunnerPageCopy.RUNNER_GIT_REBASE),
        ("RUNNER_GIT_CHERRY_PICK", RunnerPageCopy.RUNNER_GIT_CHERRY_PICK),
        ("RUNNER_GIT_REVERT", RunnerPageCopy.RUNNER_GIT_REVERT),
        ("RUNNER_GIT_CONFLICT", RunnerPageCopy.RUNNER_GIT_CONFLICT),
        ("ATTENTION_CHECKOUT_DETAIL", RunnerPageCopy.ATTENTION_CHECKOUT_DETAIL),
        ("RUNNER_QUOTA_FIVE_HOUR", RunnerPageCopy.RUNNER_QUOTA_FIVE_HOUR),
        ("RUNNER_QUOTA_DAILY", RunnerPageCopy.RUNNER_QUOTA_DAILY),
        ("RUNNER_QUOTA_WEEKLY", RunnerPageCopy.RUNNER_QUOTA_WEEKLY),
        ("RUNNER_QUOTA_WEEKLY_OPUS", RunnerPageCopy.RUNNER_QUOTA_WEEKLY_OPUS),
        ("RUNNER_QUOTA_WEEKLY_SONNET", RunnerPageCopy.RUNNER_QUOTA_WEEKLY_SONNET),
        ("RUNNER_QUOTA_MONTHLY", RunnerPageCopy.RUNNER_QUOTA_MONTHLY),
        ("RUNNER_QUOTA_ANNUAL", RunnerPageCopy.RUNNER_QUOTA_ANNUAL),
        ("RUNNER_QUOTA_OTHER", RunnerPageCopy.RUNNER_QUOTA_OTHER),
        ("RUNNER_SET_A_RESERVE", RunnerPageCopy.RUNNER_SET_A_RESERVE),
        ("ATTENTION_CANT_UPDATE_ITSELF", RunnerPageCopy.ATTENTION_CANT_UPDATE_ITSELF),
        ("RUNNER_COPY_COMMAND", RunnerPageCopy.RUNNER_COPY_COMMAND),
        ("RUNNER_UPGRADE_COMMAND", RunnerPageCopy.RUNNER_UPGRADE_COMMAND),
        ("ATTENTION_INSTALL_FOLDER_NOT_WRITABLE", RunnerPageCopy.ATTENTION_INSTALL_FOLDER_NOT_WRITABLE),
        ("RUNNER_INSTALL_FOLDER", RunnerPageCopy.RUNNER_INSTALL_FOLDER),
        ("ATTENTION_UPDATES_TURNED_OFF", RunnerPageCopy.ATTENTION_UPDATES_TURNED_OFF),
        ("ATTENTION_UPDATER_OFF", RunnerPageCopy.ATTENTION_UPDATER_OFF),
        ("ATTENTION_UPDATES_TURN_ON", RunnerPageCopy.ATTENTION_UPDATES_TURN_ON),
        ("ATTENTION_RUNNER_UPDATE_FAILED", RunnerPageCopy.ATTENTION_RUNNER_UPDATE_FAILED),
        ("ATTENTION_UPDATE_DIDNT_GO_THROUGH", RunnerPageCopy.ATTENTION_UPDATE_DIDNT_GO_THROUGH),
        ("RUNNER_UPDATE_RUNNER_NOW", RunnerPageCopy.RUNNER_UPDATE_RUNNER_NOW),
        ("RUNNER_UPDATE_RUNNER_REQUESTED", RunnerPageCopy.RUNNER_UPDATE_RUNNER_REQUESTED),
        ("RUNNER_UPDATE_LATER", RunnerPageCopy.RUNNER_UPDATE_LATER),
        ("RUNNER_UPDATE_CHANGE", RunnerPageCopy.RUNNER_UPDATE_CHANGE),
        ("RUNNER_UPDATE_LATER_HOUR", RunnerPageCopy.RUNNER_UPDATE_LATER_HOUR),
        ("RUNNER_UPDATE_LATER_TONIGHT", RunnerPageCopy.RUNNER_UPDATE_LATER_TONIGHT),
        ("RUNNER_UPDATE_LATER_TOMORROW", RunnerPageCopy.RUNNER_UPDATE_LATER_TOMORROW),
        ("RUNNER_UPDATE_POSTPONE_FAILED", RunnerPageCopy.RUNNER_UPDATE_POSTPONE_FAILED),
        ("RUNNER_UPDATE_NOW", RunnerPageCopy.RUNNER_UPDATE_NOW),
        ("RUNNER_UPDATE_NOW_CONFIRM_BODY", RunnerPageCopy.RUNNER_UPDATE_NOW_CONFIRM_BODY),
        ("RUNNER_UPDATE_NOW_CONFIRM", RunnerPageCopy.RUNNER_UPDATE_NOW_CONFIRM),
        ("RUNNER_UPDATE_TAG_AVAILABLE", RunnerPageCopy.RUNNER_UPDATE_TAG_AVAILABLE),
        ("RUNNER_UPDATE_TAG_DRAINING", RunnerPageCopy.RUNNER_UPDATE_TAG_DRAINING),
        ("RUNNER_UPDATE_TAG_RESTARTING", RunnerPageCopy.RUNNER_UPDATE_TAG_RESTARTING),
        ("RUNNER_UPDATE_TAG_POSTPONED", RunnerPageCopy.RUNNER_UPDATE_TAG_POSTPONED),
        ("RUNNER_UPDATE_AVAILABLE_BODY", RunnerPageCopy.RUNNER_UPDATE_AVAILABLE_BODY),
        ("RUNNER_UPDATE_DRAINING_BODY_NO_SINCE", RunnerPageCopy.RUNNER_UPDATE_DRAINING_BODY_NO_SINCE),
        ("RUNNER_UPDATE_TURN", RunnerPageCopy.RUNNER_UPDATE_TURN),
        ("RUNNER_UPDATE_TURNS", RunnerPageCopy.RUNNER_UPDATE_TURNS),
        ("RUNNER_UPDATE_RESTARTING_BODY", RunnerPageCopy.RUNNER_UPDATE_RESTARTING_BODY),
        ("RUNNER_UPDATE_UNTITLED_TURN", RunnerPageCopy.RUNNER_UPDATE_UNTITLED_TURN),
        ("RUNNER_UPDATE_NOW_JOBS_NOTE", RunnerPageCopy.RUNNER_UPDATE_NOW_JOBS_NOTE),
        ("RUNNER_UPDATE_NOW_FAILED", RunnerPageCopy.RUNNER_UPDATE_NOW_FAILED),
        ("RUNNER_UPDATE_RESTARTING_BODY_ONE", RunnerPageCopy.RUNNER_UPDATE_RESTARTING_BODY_ONE),
        ("RUNNER_UPDATE_RESUMED_ONE", RunnerPageCopy.RUNNER_UPDATE_RESUMED_ONE),
        ("RUNNER_UPDATE_NOW_CONFIRM_ONE", RunnerPageCopy.RUNNER_UPDATE_NOW_CONFIRM_ONE),
        ("RUNNER_UPDATE_INTERRUPTED", RunnerPageCopy.RUNNER_UPDATE_INTERRUPTED),
    ]

    /// The numbers the copy declares beside its sentences (`export const NAME = 24;`).
    private static let numbers: [(name: String, value: Int)] = []

    /// The functions that choose between sentences, so their body is more than one template. None: the
    /// choosing lives outside runnerCopy.ts and RunnerPageCopy.swift (runnerUpdateNow.ts, RunnerUpdateNow.swift),
    /// and each sentence it picks is a constant or a template of its own, listed above and below.
    private static let branching: [(name: String, literal: String, rendered: String, values: [String: String])] = []

    /// Every `export function name(…) … { … }` the web file declares, by name: its whole body.
    private func webFunctionBodies() throws -> [String: String] {
        let found = try captures(try flatWebCopy(), "^export function (\\w+)\\([^)]*\\)[^{]*\\{\\n((?:.*\\n)*?)\\}$")
        return Dictionary(found.map { ($0[0], $0[1]) }, uniquingKeysWith: { first, _ in first })
    }

    /// `literal` with each `${…}` filled in from `values`, or from the web constant of that name.
    private static func fill(_ literal: String, _ values: [String: String], _ constants: [String: String]) -> String {
        var out = literal
        for (name, value) in values.merging(constants, uniquingKeysWith: { mine, _ in mine }) {
            out = out.replacingOccurrences(of: "${\(name)}", with: value)
        }
        return out
    }

    /// A rendered line with each number sentinel put back as the web's interpolation of it.
    private static func put(_ rendered: String, _ numbers: [Int: String]) -> String {
        numbers.reduce(rendered) { line, pair in
            line.replacingOccurrences(of: String(pair.key), with: "${\(pair.value)}")
        }
    }

    /// This end's templates, rendered so the web's own interpolations come out: a string parameter is
    /// handed `${name}` itself, and a number a sentinel no sentence contains, put back as `${name}`
    /// afterwards — so the whole sentence is compared, and not only the words around a value.
    private static let templates: [(name: String, rendered: String)] = [
        ("runnerOfflineLastSeen", RunnerPageCopy.runnerOfflineLastSeen(when: "${when}")),
        ("runnerTeamAddTitle", RunnerPageCopy.runnerTeamAddTitle(team: "${team}")),
        ("runnerEngineQuotaTried", RunnerPageCopy.runnerEngineQuotaTried(when: "${when}")),
        ("runnerLocation", RunnerPageCopy.runnerLocation(place: "${place}")),
        ("runnerLocationViaProxy", RunnerPageCopy.runnerLocationViaProxy(place: "${place}")),
        ("runnerVersionTag", RunnerPageCopy.runnerVersionTag(version: "${version}")),
        ("runnerVersionInstallsWhenQuiet", put(RunnerPageCopy.runnerVersionInstallsWhenQuiet(minutes: 90_001),
                                               [90_001: "minutes"])),
        ("runnerUpdateAvailableBodyQuiet", put(RunnerPageCopy.runnerUpdateAvailableBodyQuiet(minutes: 90_001, unit: "${unit}"),
                                               [90_001: "minutes"])),
        ("runnerRunningOf", put(RunnerPageCopy.runnerRunningOf(active: 90_001, max: 90_002),
                                [90_001: "active", 90_002: "max"])),
        ("runnerQueuedCount", put(RunnerPageCopy.runnerQueuedCount(queued: 90_001),
                                  [90_001: "queued"])),
        ("runnerSlots", put(RunnerPageCopy.runnerSlots(active: 90_001, max: 90_002),
                            [90_001: "active", 90_002: "max"])),
        ("runnerGb", RunnerPageCopy.runnerGb(amount: "${amount}")),
        ("runnerDiskUsed", RunnerPageCopy.runnerDiskUsed(used: "${used}", total: "${total}")),
        ("runnerResourcesLastReading", RunnerPageCopy.runnerResourcesLastReading(ago: "${ago}")),
        ("runnerResourcesPredates", RunnerPageCopy.runnerResourcesPredates(what: "${what}")),
        ("runnerCpuCores", RunnerPageCopy.runnerCpuCores(count: "${count}")),
        ("runnerCpuLoad", RunnerPageCopy.runnerCpuLoad(load: "${load}")),
        ("runnerDiskFree", RunnerPageCopy.runnerDiskFree(free: "${free}")),
        ("runnerRunningNow", put(RunnerPageCopy.runnerRunningNow(active: 90_001), [90_001: "active"])),
        ("runnerMaxBelowRunning", put(RunnerPageCopy.runnerMaxBelowRunning(active: 90_001, max: 90_002),
                                      [90_001: "active", 90_002: "max"])),
        ("runnerEnginesChecked", RunnerPageCopy.runnerEnginesChecked(when: "${when}")),
        ("runnerEnginesReported", RunnerPageCopy.runnerEnginesReported(when: "${when}")),
        ("runnerEngineAccountsSignedIn", put(RunnerPageCopy.runnerEngineAccountsSignedIn(count: 90_001),
                                             [90_001: "count"])),
        ("runnerEngineCouldntCheckAccounts", put(RunnerPageCopy.runnerEngineCouldntCheckAccounts(count: 90_001),
                                                 [90_001: "count"])),
        ("runnerEngineAccountsUnchecked", put(RunnerPageCopy.runnerEngineAccountsUnchecked(count: 90_001),
                                              [90_001: "count"])),
        ("runnerEngineCouldntCheckNote", RunnerPageCopy.runnerEngineCouldntCheckNote()),
        ("runnerEngineNext", RunnerPageCopy.runnerEngineNext(account: "${account}")),
        ("runnerEngineLoginExpires", put(RunnerPageCopy.runnerEngineLoginExpires(count: 90_001, unit: "${unit}"),
                                         [90_001: "count"])),
        ("runnerEngineSignedOutAlone", RunnerPageCopy.runnerEngineSignedOutAlone(engine: "${engine}")),
        ("runnerEngineUpdateFailed", RunnerPageCopy.runnerEngineUpdateFailed(version: "${version}",
                                                                             when: "${when}")),
        ("runnerWorkspaceRunning", put(RunnerPageCopy.runnerWorkspaceRunning(count: 90_001),
                                       [90_001: "count"])),
        ("runnerDeviceApprovedDetail", RunnerPageCopy.runnerDeviceApprovedDetail(name: "${name}")),
        ("runnerDeviceNameTaken", RunnerPageCopy.runnerDeviceNameTaken(name: "${name}")),
        ("runnerDeviceLastOnline", RunnerPageCopy.runnerDeviceLastOnline(when: "${when}")),
        ("runnerInstallCommandUnix", RunnerPageCopy.runnerInstallCommandUnix(origin: "${origin}")),
        ("runnerInstallCommandWindows", RunnerPageCopy.runnerInstallCommandWindows(origin: "${origin}")),
        ("runnerNamesTwo", RunnerPageCopy.runnerNamesTwo(first: "${first}", second: "${second}")),
        ("runnerNamesMore", put(RunnerPageCopy.runnerNamesMore(first: "${first}", others: 90_001),
                                [90_001: "others"])),
        ("attentionOfflineFor", put(RunnerPageCopy.attentionOfflineFor(count: 90_001, unit: "${unit}"),
                                    [90_001: "count"])),
        ("attentionOfflineSessionsWait", put(RunnerPageCopy.attentionOfflineSessionsWait(count: 90_001),
                                             [90_001: "count"])),
        ("attentionNoCliSignedInDetail", RunnerPageCopy.attentionNoCliSignedInDetail(cli: "${cli}")),
        ("attentionNoCliSignedInDetailMany", RunnerPageCopy.attentionNoCliSignedInDetailMany(clis: "${clis}")),
        ("attentionSignedOutShort", RunnerPageCopy.attentionSignedOutShort(engine: "${engine}")),
        ("attentionSignedOutTitle", RunnerPageCopy.attentionSignedOutTitle(engine: "${engine}")),
        ("attentionSignedOutDetail", RunnerPageCopy.attentionSignedOutDetail(workspace: "${workspace}",
                                                                             engine: "${engine}")),
        ("attentionSignedOutDetailMany",
         RunnerPageCopy.attentionSignedOutDetailMany(workspaces: "${workspaces}", engine: "${engine}")),
        ("attentionCheckoutStuck", RunnerPageCopy.attentionCheckoutStuck(workspace: "${workspace}",
                                                                         operation: "${operation}")),
        ("attentionQuotaShort", put(RunnerPageCopy.attentionQuotaShort(engine: "${engine}", window: "${window}",
                                                                       percent: 90_001),
                                    [90_001: "percent"])),
        ("attentionQuotaTitle", put(RunnerPageCopy.attentionQuotaTitle(engine: "${engine}", window: "${window}",
                                                                       percent: 90_001),
                                    [90_001: "percent"])),
        ("attentionQuotaResets", RunnerPageCopy.attentionQuotaResets(when: "${when}")),
        ("attentionQuotaDetail", RunnerPageCopy.attentionQuotaDetail(workspace: "${workspace}",
                                                                     engine: "${engine}")),
        ("attentionQuotaDetailMany", RunnerPageCopy.attentionQuotaDetailMany(workspaces: "${workspaces}",
                                                                             engine: "${engine}")),
        ("attentionDiskFull", put(RunnerPageCopy.attentionDiskFull(percent: 90_001), [90_001: "percent"])),
        ("attentionDiskNoReserve", RunnerPageCopy.attentionDiskNoReserve(free: "${free}", total: "${total}")),
        ("attentionDiskBelowReserve", RunnerPageCopy.attentionDiskBelowReserve(free: "${free}", total: "${total}",
                                                                               reserve: "${reserve}")),
        ("attentionCantUpdateItselfDetail",
         RunnerPageCopy.attentionCantUpdateItselfDetail(version: "${version}", latest: "${latest}",
                                                        command: "${command}")),
        ("runnerUpgradeCommandIn", RunnerPageCopy.runnerUpgradeCommandIn(folder: "${folder}")),
        ("runnerUpdatedFromTo", RunnerPageCopy.runnerUpdatedFromTo(from: "${from}", to: "${to}")),
        ("runnerVersionUpdatingTo", RunnerPageCopy.runnerVersionUpdatingTo(version: "${version}")),
        ("managedBuildLine", RunnerPageCopy.managedBuildLine(sha: "${sha}")),
        ("managedBuildLineBuilt", RunnerPageCopy.managedBuildLineBuilt(sha: "${sha}", built: "${built}")),
        ("managedBuildNamed", RunnerPageCopy.managedBuildNamed(name: "${name}")),
        ("managedUpdateAvailableTitle", RunnerPageCopy.managedUpdateAvailableTitle(build: "${build}")),
        ("managedUpdateRestartingTitle", RunnerPageCopy.managedUpdateRestartingTitle(build: "${build}")),
        ("managedUpdateUpdatedTitle", RunnerPageCopy.managedUpdateUpdatedTitle(build: "${build}")),
        ("runnerBetaHeldTitle", RunnerPageCopy.runnerBetaHeldTitle(latest: "${latest}")),
        ("managedUpdateNowBodyNone", RunnerPageCopy.managedUpdateNowBodyNone(build: "${build}")),
        ("managedUpdateNowBodyOne", RunnerPageCopy.managedUpdateNowBodyOne(build: "${build}")),
        ("managedUpdateNowBodyMany", RunnerPageCopy.managedUpdateNowBodyMany(build: "${build}")),
        ("managedUpdateNowJobs", put(RunnerPageCopy.managedUpdateNowJobs(jobs: 90_001, noun: "${noun}"), [90_001: "jobs"])),
        ("runnerUpdateAvailableTitle", RunnerPageCopy.runnerUpdateAvailableTitle(version: "${version}")),
        ("runnerUpdateDrainingTitle", RunnerPageCopy.runnerUpdateDrainingTitle(version: "${version}")),
        ("runnerUpdateDrainingBody", RunnerPageCopy.runnerUpdateDrainingBody(version: "${version}", since: "${since}")),
        ("runnerUpdateWaitingForOf", put(RunnerPageCopy.runnerUpdateWaitingForOf(left: 90_001, of: 90_002, unit: "${unit}"),
                                         [90_001: "left", 90_002: "of"])),
        ("runnerUpdateWaitingFor", put(RunnerPageCopy.runnerUpdateWaitingFor(left: 90_001, unit: "${unit}"),
                                       [90_001: "left"])),
        ("runnerUpdateWaitedMinutes", put(RunnerPageCopy.runnerUpdateWaitedMinutes(minutes: 90_001),
                                          [90_001: "minutes"])),
        ("runnerUpdateWaitedHoursMinutes", put(RunnerPageCopy.runnerUpdateWaitedHoursMinutes(hours: 90_001,
                                                                                             minutes: 90_002),
                                               [90_001: "hours", 90_002: "minutes"])),
        ("runnerUpdateWaitedHours", put(RunnerPageCopy.runnerUpdateWaitedHours(hours: 90_001), [90_001: "hours"])),
        ("runnerUpdateTurnRunning", RunnerPageCopy.runnerUpdateTurnRunning(duration: "${duration}")),
        ("runnerUpdateRestartingTitle", RunnerPageCopy.runnerUpdateRestartingTitle(version: "${version}")),
        ("runnerUpdatePostponedTitle", RunnerPageCopy.runnerUpdatePostponedTitle(version: "${version}",
                                                                                 until: "${until}")),
        ("runnerUpdateLaterUntil", RunnerPageCopy.runnerUpdateLaterUntil(clock: "${clock}")),
        ("runnerUpdatePostponedToast", RunnerPageCopy.runnerUpdatePostponedToast(clock: "${clock}")),
        ("runnerUpdateNowConfirmTitle", RunnerPageCopy.runnerUpdateNowConfirmTitle(version: "${version}")),
        ("runnerUpdatePostponedBody", RunnerPageCopy.runnerUpdatePostponedBody(until: "${until}")),
        ("runnerUpdateUpdatedTitle", RunnerPageCopy.runnerUpdateUpdatedTitle(version: "${version}")),
        ("runnerUpdateNowTitle", RunnerPageCopy.runnerUpdateNowTitle(runner: "${runner}")),
        ("runnerUpdateNowToast", RunnerPageCopy.runnerUpdateNowToast(version: "${version}")),
        ("runnerUpdateRestartingBodyMany", put(RunnerPageCopy.runnerUpdateRestartingBodyMany(turns: 90_001), [90_001: "turns"])),
        ("runnerUpdateTookSeconds", put(RunnerPageCopy.runnerUpdateTookSeconds(seconds: 90_001), [90_001: "seconds"])),
        ("runnerUpdateTookMinutesSeconds", put(RunnerPageCopy.runnerUpdateTookMinutesSeconds(minutes: 90_001, seconds: 90_002),
                                               [90_001: "minutes", 90_002: "seconds"])),
        ("runnerUpdateTookMinutes", put(RunnerPageCopy.runnerUpdateTookMinutes(minutes: 90_001), [90_001: "minutes"])),
        ("runnerUpdateUpdatedTook", RunnerPageCopy.runnerUpdateUpdatedTook(took: "${took}")),
        ("runnerUpdateResumedMany", put(RunnerPageCopy.runnerUpdateResumedMany(turns: 90_001), [90_001: "turns"])),
        ("runnerUpdateNowBodyNone", RunnerPageCopy.runnerUpdateNowBodyNone(version: "${version}")),
        ("runnerUpdateNowBodyOne", RunnerPageCopy.runnerUpdateNowBodyOne(version: "${version}")),
        ("runnerUpdateNowBodyMany", RunnerPageCopy.runnerUpdateNowBodyMany(version: "${version}")),
        ("runnerUpdateNowConfirmMany", put(RunnerPageCopy.runnerUpdateNowConfirmMany(turns: 90_001), [90_001: "turns"])),
        ("runnerUpdateInterruptedTo", RunnerPageCopy.runnerUpdateInterruptedTo(version: "${version}")),
        ("attentionInstallFolderNotWritableDetail",
         RunnerPageCopy.attentionInstallFolderNotWritableDetail(folder: "${folder}", version: "${version}",
                                                                latest: "${latest}", command: "${command}")),
        ("attentionUpdatesTurnedOffDetail",
         RunnerPageCopy.attentionUpdatesTurnedOffDetail(reason: "${reason}", version: "${version}",
                                                        latest: "${latest}")),
        ("attentionRunnerUpdateFailedDetail",
         RunnerPageCopy.attentionRunnerUpdateFailedDetail(reason: "${reason}", version: "${version}",
                                                          latest: "${latest}")),
        ("attentionEngineUpdateFailed", RunnerPageCopy.attentionEngineUpdateFailed(engine: "${engine}")),
        ("attentionEngineUpdateDetail", RunnerPageCopy.attentionEngineUpdateDetail(note: "${note}")),
        ("attentionDismissUntilNextRelease",
         RunnerPageCopy.attentionDismissUntilNextRelease(engine: "${engine}")),
        ("agentFixFixing", RunnerPageCopy.agentFixFixing(workspace: "${workspace}")),
        ("agentFixFixed", RunnerPageCopy.agentFixFixed(workspace: "${workspace}")),
        ("agentFixStartsIn", RunnerPageCopy.agentFixStartsIn(workspace: "${workspace}", engine: "${engine}")),
        ("agentFixSignInAbove", RunnerPageCopy.agentFixSignInAbove(engine: "${engine}")),
        ("agentFixSignInBelow", RunnerPageCopy.agentFixSignInBelow(engine: "${engine}")),
        ("agentFixSignInOnMachinePage", RunnerPageCopy.agentFixSignInOnMachinePage(engine: "${engine}")),
    ]

    // MARK: the words

    func testEveryConstantIsTheWebDeclarationOfTheSameName() throws {
        let web = try flatWebCopy()
        for (name, value) in Self.constants {
            // The Web machine page now owns the source-aware delete confirmation.
            if name == "RUNNER_REMOVE_FOOTER" {
                let page = try source("src/web/src/components/settings/MachineSettingsPage.tsx")
                XCTAssertTrue(page.contains("const DELETE_MACHINE_NOTE =\n  '\(value)';"))
                continue
            }
            XCTAssertTrue(web.contains("export const \(name) = '\(value)';"),
                          "\(name) drifted: runnerCopy.ts no longer declares it as \(value.debugDescription)")
        }
    }

    func testEveryTemplateIsTheWebTemplateWordForWord() throws {
        let web = try webTemplates()
        for (name, rendered) in Self.templates {
            XCTAssertEqual(web[name], rendered, "\(name) drifted from runnerCopy.ts's template")
        }
    }

    func testEveryNumberIsTheWebDeclarationOfTheSameName() throws {
        let web = try flatWebCopy()
        for (name, value) in Self.numbers {
            XCTAssertTrue(web.contains("export const \(name) = \(value);"),
                          "\(name) drifted: runnerCopy.ts no longer declares it as \(value)")
        }
    }

    /// Each sentence a choosing function can say is written in its web body word for word, and this end
    /// says it for the same inputs.
    func testEveryChoosingFunctionSaysTheWebsSentences() throws {
        let bodies = try webFunctionBodies()
        let constants = try webConstants()
        for (name, literal, rendered, values) in Self.branching {
            let body = try XCTUnwrap(bodies[name], "runnerCopy.ts no longer writes \(name)(…)")
            XCTAssertTrue(body.contains("`\(literal)`") || body.contains("'\(literal)'"),
                          "\(name): runnerCopy.ts no longer says \(literal.debugDescription)")
            XCTAssertEqual(rendered, Self.fill(literal, values, constants), "\(name) drifted from runnerCopy.ts")
        }
    }

    // MARK: the names

    /// Every sentence at either end has its counterpart under the same name. A declaration this check
    /// cannot read is named too, rather than being passed over as though it were not there.
    func testBothEndsDeclareTheSameSentencesUnderTheSameNames() throws {
        let raw = try source(Self.webCopy)
        let webConstants = try webConstants()
        let webTemplates = try webTemplates()
        let numberNames = Set(Self.numbers.map(\.name))
        let branchingNames = Set(Self.branching.map(\.name))
        XCTAssertEqual(webConstants.count + numberNames.count, try captures(raw, "^export const (\\w+)").count,
                       "runnerCopy.ts declares a constant this check cannot read — keep each fixed "
                           + "sentence one single-quoted `export const`")
        XCTAssertEqual(webTemplates.count + branchingNames.count,
                       try captures(raw, "^export function (\\w+)").count,
                       "runnerCopy.ts declares a function this check cannot read — keep each one a "
                           + "single `return` of one template literal")

        let swift = try source(Self.swiftCopy)
        let swiftConstants = Set(try captures(swift, "static let (\\w+)").map { $0[0] }).subtracting(numberNames)
        let swiftTemplates = Set(try captures(swift, "static func (\\w+)").map { $0[0] })
        let tableConstants = Set(Self.constants.map(\.name))
        let listedTemplates = Set(Self.templates.map(\.name))
        let tableTemplates = listedTemplates.union(branchingNames)
        let webTemplateNames = Set(webTemplates.keys).union(branchingNames)

        XCTAssertEqual(tableConstants.count, Self.constants.count, "a constant is listed twice above")
        XCTAssertEqual(listedTemplates.count, Self.templates.count, "a template is listed twice above")
        XCTAssertTrue(listedTemplates.isDisjoint(with: branchingNames), "a template is listed as choosing too")
        for name in Set(webConstants.keys).subtracting(swiftConstants).subtracting(Self.webOnly).sorted() {
            XCTFail("runnerCopy.ts declares \(name), which RunnerPageCopy does not")
        }
        for name in swiftConstants.subtracting(webConstants.keys).sorted() {
            XCTFail("RunnerPageCopy declares \(name), which runnerCopy.ts does not")
        }
        for name in webTemplateNames.subtracting(swiftTemplates).sorted() {
            XCTFail("runnerCopy.ts writes \(name)(…), which RunnerPageCopy does not")
        }
        for name in swiftTemplates.subtracting(webTemplateNames).sorted() {
            XCTFail("RunnerPageCopy writes \(name)(…), which runnerCopy.ts does not")
        }
        XCTAssertEqual(tableConstants, swiftConstants, "list every RunnerPageCopy constant above")
        XCTAssertEqual(tableTemplates, swiftTemplates, "list every RunnerPageCopy template above")
    }
}
