package io.orbitd.android.management

import io.orbitd.android.composer.GithubInstallation
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import java.net.URLEncoder
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/**
 * Settings → GitHub (docs/github-workspace-design.md §8, board 02): the account's GitHub connection, where Orbit's app is installed,
 * and the workspaces cloned from GitHub. Backed by shared `Settings.github*` catalog keys across Web, macOS/iOS, and Android
 * (`GithubCopyParityTest`).
 */
object GithubCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    fun title(l10n: OrbitL10n = en) = l10n.t(Settings.pageGithub)
    fun integrations(l10n: OrbitL10n = en) = l10n.t(Settings.groupIntegrations)
    fun rowHint(l10n: OrbitL10n = en) = l10n.t(Settings.githubRowHint)
    fun notSetUp(l10n: OrbitL10n = en) = l10n.t(Settings.githubNotSetUp)
    fun loadFailed(l10n: OrbitL10n = en) = l10n.t(Settings.githubLoadFailed)
    fun retry(l10n: OrbitL10n = en) = l10n.t(Common.retry)
    fun account(l10n: OrbitL10n = en) = l10n.t(Settings.githubAccount)
    fun badgeSignInAgain(l10n: OrbitL10n = en) = l10n.t(Settings.githubBadgeSignInAgain)
    fun badgeConnected(l10n: OrbitL10n = en) = l10n.t(Settings.githubBadgeConnected)
    fun seesOnly(l10n: OrbitL10n = en) = l10n.t(Settings.githubSeesOnly)
    fun reconnect(l10n: OrbitL10n = en) = l10n.t(Settings.githubReconnect)
    fun disconnect(l10n: OrbitL10n = en) = l10n.t(Settings.githubDisconnect)
    fun disconnectTitle(l10n: OrbitL10n = en) = l10n.t(Settings.githubDisconnectTitle)
    fun disconnectNoWorkspaces(l10n: OrbitL10n = en) = l10n.t(Settings.githubDisconnectNoWorkspaces)
    fun connectLead(l10n: OrbitL10n = en) = l10n.t(Settings.githubConnectLead)
    fun connect(l10n: OrbitL10n = en) = l10n.t(Settings.githubConnect)
    fun installedWhere(l10n: OrbitL10n = en) = l10n.t(Settings.githubInstalledWhere)
    fun noAnswer(l10n: OrbitL10n = en) = l10n.t(Settings.githubNoAnswer)
    fun configureOnGithub(l10n: OrbitL10n = en) = l10n.t(Settings.githubConfigureOnGithub)
    fun installOnGithub(l10n: OrbitL10n = en) = l10n.t(Settings.githubInstallOnGithub)
    fun installOnAnother(l10n: OrbitL10n = en) = l10n.t(Settings.githubInstallOnAnother)
    fun workspacesFromGithub(l10n: OrbitL10n = en) = l10n.t(Settings.githubWorkspacesFromGithub)
    fun connectedToast(l10n: OrbitL10n = en) = l10n.t(Settings.githubConnectedToast)
    fun disconnectedToast(l10n: OrbitL10n = en) = l10n.t(Settings.githubDisconnectedToast)
    fun disconnectFailed(l10n: OrbitL10n = en) = l10n.t(Settings.githubDisconnectFailed)
    fun connectFailed(l10n: OrbitL10n = en) = l10n.t(Settings.githubConnectFailed)

    val TITLE get() = title()
    /** Settings' group the GitHub row is in, as the web's settings nav names it. */
    val INTEGRATIONS get() = integrations()
    val GITHUB_ROW_HINT get() = rowHint()
    val GITHUB_NOT_SET_UP get() = notSetUp()

    val LOAD_FAILED get() = loadFailed()
    val RETRY get() = retry()
    val ACCOUNT get() = account()
    val BADGE_SIGN_IN_AGAIN get() = badgeSignInAgain()
    val BADGE_CONNECTED get() = badgeConnected()
    fun needsSignInAgain(login: String, l10n: OrbitL10n = en): String = l10n.t(Settings.githubNeedsSignInAgain, mapOf("login" to login))
    val SEES_ONLY get() = seesOnly()
    /** "Connected Nov 3 · Orbit sees only …". */
    fun connectedSince(connectedAt: String?, nowMs: Long = System.currentTimeMillis(), l10n: OrbitL10n = en): String {
        val at = connectedAt?.let { runCatching { OffsetDateTime.parse(it).toInstant() }.getOrNull() } ?: Instant.ofEpochMilli(nowMs)
        val zoned = at.atZone(ZoneId.systemDefault())
        val locale = Locale.forLanguageTag(l10n.language.tag)
        val day = if (l10n.language == UiLanguage.ZH_HANS) {
            DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale).format(zoned)
        } else {
            DateTimeFormatter.ofPattern("MMM d", locale).format(zoned)
        }
        return l10n.t(Settings.githubConnectedSince, mapOf("date" to day))
    }
    val RECONNECT get() = reconnect()
    val DISCONNECT get() = disconnect()
    val DISCONNECT_TITLE get() = disconnectTitle()
    val DISCONNECT_NO_WORKSPACES get() = disconnectNoWorkspaces()
    /** "2 workspaces keep their folders. …" — said before Disconnect when any workspace came from GitHub. */
    fun disconnectWarning(workspaceCount: Int, l10n: OrbitL10n = en): String =
        l10n.t(Settings.githubDisconnectWarning, mapOf("count" to workspaceCount))
    val CONNECT_LEAD get() = connectLead()
    val CONNECT get() = connect()
    val INSTALLED_WHERE get() = installedWhere()
    val NO_ANSWER get() = noAnswer()
    val CONFIGURE_ON_GITHUB get() = configureOnGithub()
    val INSTALL_ON_GITHUB get() = installOnGithub()
    val INSTALL_ON_ANOTHER get() = installOnAnother()
    val WORKSPACES_FROM_GITHUB get() = workspacesFromGithub()
    fun onMachine(machine: String, l10n: OrbitL10n = en): String = l10n.t(Settings.githubOnMachine, mapOf("machine" to machine))

    val CONNECTED_TOAST get() = connectedToast()
    val DISCONNECTED_TOAST get() = disconnectedToast()
    val DISCONNECT_FAILED get() = disconnectFailed()
    val CONNECT_FAILED get() = connectFailed()

    /** Which credential a workspace from GitHub uses, as its clone reported it (board 02, note 3). */
    fun credentialText(credential: String?, cloneState: String?, l10n: OrbitL10n = en): String = when {
        credential == "github-app" -> l10n.t(Settings.githubCredentialApp)
        credential == "machine" -> l10n.t(Settings.githubCredentialMachine)
        cloneState == "PENDING" || cloneState == "CLONING" -> l10n.t(Settings.githubCredentialCloning)
        cloneState == "FAILED" -> l10n.t(Settings.githubCredentialFailed)
        else -> l10n.t(Settings.githubCredentialNotReported)
    }

    /** What the callback's `github_error` means, said to the person who came back with it. */
    fun errorText(code: String, l10n: OrbitL10n = en): String = when (code) {
        "GITHUB_ACCOUNT_IN_USE" -> l10n.t(Settings.githubErrorAccountInUse)
        "GITHUB_DENIED" -> l10n.t(Settings.githubErrorDenied)
        "GITHUB_FLOW_EXPIRED" -> l10n.t(Settings.githubErrorFlowExpired)
        "GITHUB_NOT_CONFIGURED" -> notSetUp(l10n)
        else -> l10n.t(Settings.githubErrorFallback)
    }

    /** "Personal account · 3 selected repositories" or "Organization · All repositories (11)". */
    fun installationText(installation: GithubInstallation, l10n: OrbitL10n = en): String {
        val kind = if (installation.type == "Organization") l10n.t(Settings.githubKindOrganization) else l10n.t(Settings.githubKindPersonal)
        val count = installation.repositoryCount
        val repositories = if (installation.repositorySelection == "all") l10n.t(Settings.githubReposAll, mapOf("count" to count))
            else l10n.t(Settings.githubReposSelected, mapOf("count" to count))
        return l10n.t(Settings.githubInstallationSummary, mapOf("kind" to kind, "repositories" to repositories))
    }

    /** Where an installation's repositories are chosen, on GitHub. */
    fun installationSettingsUrl(installation: GithubInstallation): String =
        if (installation.type == "Organization") {
            val account = URLEncoder.encode(installation.account, "UTF-8").replace("+", "%20")
            "https://github.com/organizations/$account/settings/installations/${installation.id}"
        } else "https://github.com/settings/installations/${installation.id}"
}
