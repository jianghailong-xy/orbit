import Foundation

/// Settings → GitHub (docs/github-workspace-design.md §8, board 02): the account's GitHub connection, where Orbit's
/// app is installed, and the workspaces cloned from GitHub. Backed by shared `OrbitL10n.Settings.github*` catalog keys
/// across Web, macOS/iOS, and Android (`GithubCopyParityTests`).
public enum GithubCopy {
    private static let en = OrbitL10n(.en)

    public static func title(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.pageGithub) }
    public static func integrations(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.groupIntegrations) }
    public static func rowHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubRowHint) }
    public static func notSetUp(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubNotSetUp) }
    public static func loadFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubLoadFailed) }
    public static func retry(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.retry) }
    public static func account(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubAccount) }
    public static func badgeSignInAgain(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubBadgeSignInAgain) }
    public static func badgeConnected(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubBadgeConnected) }
    public static func seesOnly(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubSeesOnly) }
    public static func reconnect(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubReconnect) }
    public static func disconnect(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubDisconnect) }
    public static func disconnectTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubDisconnectTitle) }
    public static func disconnectNoWorkspaces(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubDisconnectNoWorkspaces) }
    public static func connectLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubConnectLead) }
    public static func connect(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubConnect) }
    public static func installedWhere(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubInstalledWhere) }
    public static func noAnswer(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubNoAnswer) }
    public static func configureOnGithub(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubConfigureOnGithub) }
    public static func installOnGithub(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubInstallOnGithub) }
    public static func installOnAnother(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubInstallOnAnother) }
    public static func workspacesFromGithub(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubWorkspacesFromGithub) }
    public static func connectedToast(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubConnectedToast) }
    public static func disconnectedToast(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubDisconnectedToast) }
    public static func disconnectFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubDisconnectFailed) }
    public static func connectFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.githubConnectFailed) }

    public static var TITLE: String { title(en) }
    /// Settings' group the GitHub row is in, as the web's settings nav names it.
    public static var INTEGRATIONS: String { integrations(en) }
    public static var GITHUB_ROW_HINT: String { rowHint(en) }
    public static var GITHUB_NOT_SET_UP: String { notSetUp(en) }

    public static var LOAD_FAILED: String { loadFailed(en) }
    public static var RETRY: String { retry(en) }
    public static var ACCOUNT: String { account(en) }
    public static var BADGE_SIGN_IN_AGAIN: String { badgeSignInAgain(en) }
    public static var BADGE_CONNECTED: String { badgeConnected(en) }
    public static func needsSignInAgain(login: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.githubNeedsSignInAgain, ["login": .text(login)])
    }
    public static var SEES_ONLY: String { seesOnly(en) }
    /// "Connected Nov 3 · Orbit sees only …".
    public static func connectedSince(_ connectedAt: String?, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let at = connectedAt.flatMap(RelativeTime.parse) ?? now
        let format = DateFormatter()
        format.locale = Locale(identifier: l10n.language == .zhHans ? "zh_Hans" : "en_US_POSIX")
        format.dateFormat = l10n.t(OrbitL10n.Settings.poolCapResetDatePattern)
        return l10n.t(OrbitL10n.Settings.githubConnectedSince, ["date": .text(format.string(from: at))])
    }
    public static var RECONNECT: String { reconnect(en) }
    public static var DISCONNECT: String { disconnect(en) }
    public static var DISCONNECT_TITLE: String { disconnectTitle(en) }
    public static var DISCONNECT_NO_WORKSPACES: String { disconnectNoWorkspaces(en) }
    /// "2 workspaces keep their folders. …" — said before Disconnect when any workspace came from GitHub.
    public static func disconnectWarning(workspaceCount: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.githubDisconnectWarning, ["count": .number(workspaceCount)])
    }
    public static var CONNECT_LEAD: String { connectLead(en) }
    public static var CONNECT: String { connect(en) }
    public static var INSTALLED_WHERE: String { installedWhere(en) }
    public static var NO_ANSWER: String { noAnswer(en) }
    public static var CONFIGURE_ON_GITHUB: String { configureOnGithub(en) }
    public static var INSTALL_ON_GITHUB: String { installOnGithub(en) }
    public static var INSTALL_ON_ANOTHER: String { installOnAnother(en) }
    public static var WORKSPACES_FROM_GITHUB: String { workspacesFromGithub(en) }
    public static func onMachine(_ machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.githubOnMachine, ["machine": .text(machine)])
    }

    public static var CONNECTED_TOAST: String { connectedToast(en) }
    public static var DISCONNECTED_TOAST: String { disconnectedToast(en) }
    public static var DISCONNECT_FAILED: String { disconnectFailed(en) }
    public static var CONNECT_FAILED: String { connectFailed(en) }

    /// Which credential a workspace from GitHub uses, as its clone reported it (board 02, note 3).
    public static func credentialText(credential: String?, cloneState: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if credential == "github-app" { return l10n.t(OrbitL10n.Settings.githubCredentialApp) }
        if credential == "machine" { return l10n.t(OrbitL10n.Settings.githubCredentialMachine) }
        switch cloneState {
        case "PENDING", "CLONING": return l10n.t(OrbitL10n.Settings.githubCredentialCloning)
        case "FAILED": return l10n.t(OrbitL10n.Settings.githubCredentialFailed)
        default: return l10n.t(OrbitL10n.Settings.githubCredentialNotReported)
        }
    }

    /// What the callback's `github_error` means, said to the person who came back with it.
    public static func errorText(_ code: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch code {
        case "GITHUB_ACCOUNT_IN_USE":
            return l10n.t(OrbitL10n.Settings.githubErrorAccountInUse)
        case "GITHUB_DENIED":
            return l10n.t(OrbitL10n.Settings.githubErrorDenied)
        case "GITHUB_FLOW_EXPIRED":
            return l10n.t(OrbitL10n.Settings.githubErrorFlowExpired)
        case "GITHUB_NOT_CONFIGURED":
            return notSetUp(l10n)
        default:
            return l10n.t(OrbitL10n.Settings.githubErrorFallback)
        }
    }

    /// "Personal account · 3 selected repositories" or "Organization · All repositories (11)".
    public static func installationText(_ installation: GithubInstallation, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let kind = installation.type == "Organization"
            ? l10n.t(OrbitL10n.Settings.githubKindOrganization)
            : l10n.t(OrbitL10n.Settings.githubKindPersonal)
        let count = installation.repositoryCount
        let repositories = installation.repositorySelection == "all"
            ? l10n.t(OrbitL10n.Settings.githubReposAll, ["count": .number(count)])
            : l10n.t(OrbitL10n.Settings.githubReposSelected, ["count": .number(count)])
        return l10n.t(OrbitL10n.Settings.githubInstallationSummary, ["kind": .text(kind), "repositories": .text(repositories)])
    }

    /// Where an installation's repositories are chosen, on GitHub.
    public static func installationSettingsURL(_ installation: GithubInstallation) -> URL? {
        let account = installation.account.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(["/"]))
            ?? installation.account
        return URL(string: installation.type == "Organization"
            ? "https://github.com/organizations/\(account)/settings/installations/\(installation.id)"
            : "https://github.com/settings/installations/\(installation.id)")
    }
}
