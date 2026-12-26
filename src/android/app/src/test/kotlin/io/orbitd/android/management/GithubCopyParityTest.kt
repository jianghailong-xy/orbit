package io.orbitd.android.management

import io.orbitd.android.composer.GithubInstallation
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * Settings → GitHub copy parity across Web (`githubIntegration.ts`, `GithubIntegrationPage.tsx`), OrbitKit (`GithubCopy.swift`),
 * and Android (`GithubCopy.kt`): all clients reference the same shared `settings.github*` catalog keys and render in `en` and `zh-Hans`.
 */
class GithubCopyParityTest {
    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    private val root: File by lazy {
        generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .firstOrNull { File(it, "src/macos/OrbitKit/Sources/OrbitKit/App/GithubCopy.swift").isFile }
            .also { assertNotNull("the repository root was not found above the test's working directory", it) }!!
    }

    private fun source(relative: String): String =
        File(root, relative).also { assertTrue("$relative is missing", it.isFile) }.readText()

    private val swift by lazy { source("src/macos/OrbitKit/Sources/OrbitKit/App/GithubCopy.swift") }
    private val kotlin by lazy { source("src/android/app/src/main/kotlin/io/orbitd/android/management/GithubCopy.kt") }
    private val web by lazy { source("src/web/src/lib/githubIntegration.ts") + "\n" + source("src/web/src/pages/GithubIntegrationPage.tsx") }

    @Test fun sharedCatalogKeysMatchAcrossWebSwiftAndKotlin() {
        val keys = listOf(
            Triple("settings.pageGithub", "OrbitL10n.Settings.pageGithub", "Settings.pageGithub"),
            Triple("settings.githubRowHint", "OrbitL10n.Settings.githubRowHint", "Settings.githubRowHint"),
            Triple("settings.githubNotSetUp", "OrbitL10n.Settings.githubNotSetUp", "Settings.githubNotSetUp"),
            Triple("settings.githubLoadFailed", "OrbitL10n.Settings.githubLoadFailed", "Settings.githubLoadFailed"),
            Triple("common.retry", "OrbitL10n.Common.retry", "Common.retry"),
            Triple("settings.githubAccount", "OrbitL10n.Settings.githubAccount", "Settings.githubAccount"),
            Triple("settings.githubBadgeSignInAgain", "OrbitL10n.Settings.githubBadgeSignInAgain", "Settings.githubBadgeSignInAgain"),
            Triple("settings.githubBadgeConnected", "OrbitL10n.Settings.githubBadgeConnected", "Settings.githubBadgeConnected"),
            Triple("settings.githubNeedsSignInAgain", "OrbitL10n.Settings.githubNeedsSignInAgain", "Settings.githubNeedsSignInAgain"),
            Triple("settings.githubConnectedSince", "OrbitL10n.Settings.githubConnectedSince", "Settings.githubConnectedSince"),
            Triple("settings.githubReconnect", "OrbitL10n.Settings.githubReconnect", "Settings.githubReconnect"),
            Triple("settings.githubDisconnect", "OrbitL10n.Settings.githubDisconnect", "Settings.githubDisconnect"),
            Triple("settings.githubDisconnectTitle", "OrbitL10n.Settings.githubDisconnectTitle", "Settings.githubDisconnectTitle"),
            Triple("settings.githubDisconnectNoWorkspaces", "OrbitL10n.Settings.githubDisconnectNoWorkspaces", "Settings.githubDisconnectNoWorkspaces"),
            Triple("settings.githubDisconnectWarning", "OrbitL10n.Settings.githubDisconnectWarning", "Settings.githubDisconnectWarning"),
            Triple("settings.githubConnectLead", "OrbitL10n.Settings.githubConnectLead", "Settings.githubConnectLead"),
            Triple("settings.githubConnect", "OrbitL10n.Settings.githubConnect", "Settings.githubConnect"),
            Triple("settings.githubInstalledWhere", "OrbitL10n.Settings.githubInstalledWhere", "Settings.githubInstalledWhere"),
            Triple("settings.githubNoAnswer", "OrbitL10n.Settings.githubNoAnswer", "Settings.githubNoAnswer"),
            Triple("settings.githubConfigureOnGithub", "OrbitL10n.Settings.githubConfigureOnGithub", "Settings.githubConfigureOnGithub"),
            Triple("settings.githubInstallOnGithub", "OrbitL10n.Settings.githubInstallOnGithub", "Settings.githubInstallOnGithub"),
            Triple("settings.githubInstallOnAnother", "OrbitL10n.Settings.githubInstallOnAnother", "Settings.githubInstallOnAnother"),
            Triple("settings.githubWorkspacesFromGithub", "OrbitL10n.Settings.githubWorkspacesFromGithub", "Settings.githubWorkspacesFromGithub"),
            Triple("settings.githubOnMachine", "OrbitL10n.Settings.githubOnMachine", "Settings.githubOnMachine"),
            Triple("settings.githubConnectedToast", "OrbitL10n.Settings.githubConnectedToast", "Settings.githubConnectedToast"),
            Triple("settings.githubDisconnectedToast", "OrbitL10n.Settings.githubDisconnectedToast", "Settings.githubDisconnectedToast"),
            Triple("settings.githubDisconnectFailed", "OrbitL10n.Settings.githubDisconnectFailed", "Settings.githubDisconnectFailed"),
            Triple("settings.githubConnectFailed", "OrbitL10n.Settings.githubConnectFailed", "Settings.githubConnectFailed"),
            Triple("settings.githubCredentialApp", "OrbitL10n.Settings.githubCredentialApp", "Settings.githubCredentialApp"),
            Triple("settings.githubCredentialMachine", "OrbitL10n.Settings.githubCredentialMachine", "Settings.githubCredentialMachine"),
            Triple("settings.githubCredentialCloning", "OrbitL10n.Settings.githubCredentialCloning", "Settings.githubCredentialCloning"),
            Triple("settings.githubCredentialFailed", "OrbitL10n.Settings.githubCredentialFailed", "Settings.githubCredentialFailed"),
            Triple("settings.githubCredentialNotReported", "OrbitL10n.Settings.githubCredentialNotReported", "Settings.githubCredentialNotReported"),
            Triple("settings.githubErrorAccountInUse", "OrbitL10n.Settings.githubErrorAccountInUse", "Settings.githubErrorAccountInUse"),
            Triple("settings.githubErrorDenied", "OrbitL10n.Settings.githubErrorDenied", "Settings.githubErrorDenied"),
            Triple("settings.githubErrorFlowExpired", "OrbitL10n.Settings.githubErrorFlowExpired", "Settings.githubErrorFlowExpired"),
            Triple("settings.githubErrorFallback", "OrbitL10n.Settings.githubErrorFallback", "Settings.githubErrorFallback"),
            Triple("settings.githubKindOrganization", "OrbitL10n.Settings.githubKindOrganization", "Settings.githubKindOrganization"),
            Triple("settings.githubKindPersonal", "OrbitL10n.Settings.githubKindPersonal", "Settings.githubKindPersonal"),
            Triple("settings.githubReposAll", "OrbitL10n.Settings.githubReposAll", "Settings.githubReposAll"),
            Triple("settings.githubReposSelected", "OrbitL10n.Settings.githubReposSelected", "Settings.githubReposSelected"),
            Triple("settings.githubInstallationSummary", "OrbitL10n.Settings.githubInstallationSummary", "Settings.githubInstallationSummary"),
        )
        for ((webKey, swiftKey, kotlinKey) in keys) {
            assertTrue("Web missing $webKey", web.contains("'$webKey'"))
            assertTrue("Swift missing $swiftKey", swift.contains(swiftKey))
            assertTrue("Kotlin missing $kotlinKey", kotlin.contains(kotlinKey))
        }
    }

    @Test fun installationTextAndLinks() {
        val mine = GithubInstallation(7, "ada", "User", "selected", 1)
        val org = GithubInstallation(9, "orbit-labs", "Organization", "all", 11)
        assertEquals("Personal account · 1 selected repository", GithubCopy.installationText(mine, en))
        assertEquals("Personal account · 3 selected repositories", GithubCopy.installationText(mine.copy(repositoryCount = 3), en))
        assertEquals("Organization · All repositories (11)", GithubCopy.installationText(org, en))
        assertNotEquals(GithubCopy.installationText(mine, en), GithubCopy.installationText(mine, zh))
        assertNotEquals(GithubCopy.installationText(org, en), GithubCopy.installationText(org, zh))
        assertEquals("https://github.com/settings/installations/7", GithubCopy.installationSettingsUrl(mine))
        assertEquals("https://github.com/organizations/orbit-labs/settings/installations/9", GithubCopy.installationSettingsUrl(org))
    }

    @Test fun templatesErrorsAndCredentialsRenderInEnAndZhHans() {
        assertEquals("@ada needs to sign in again", GithubCopy.needsSignInAgain("ada", en))
        assertNotEquals(GithubCopy.needsSignInAgain("ada", en), GithubCopy.needsSignInAgain("ada", zh))
        assertEquals("on mac", GithubCopy.onMachine("mac", en))
        assertNotEquals(GithubCopy.onMachine("mac", en), GithubCopy.onMachine("mac", zh))
        assertTrue(GithubCopy.connectedSince("2026-11-03T10:00:00Z", l10n = en).startsWith("Connected Nov 3 · "))
        assertNotEquals(GithubCopy.connectedSince("2026-11-03T10:00:00Z", l10n = en),
            GithubCopy.connectedSince("2026-11-03T10:00:00Z", l10n = zh))
        assertEquals("1 workspace keeps its folder. Clones and landings that need GitHub will stop until you connect again.",
            GithubCopy.disconnectWarning(1, en))
        assertEquals("3 workspaces keep their folders. Clones and landings that need GitHub will stop until you connect again.",
            GithubCopy.disconnectWarning(3, en))
        assertNotEquals(GithubCopy.disconnectWarning(1, en), GithubCopy.disconnectWarning(1, zh))
        assertEquals("Cloning", GithubCopy.credentialText(null, "PENDING", en))
        assertNotEquals(GithubCopy.credentialText("github-app", null, en), GithubCopy.credentialText("github-app", null, zh))
        assertEquals(GithubCopy.notSetUp(en), GithubCopy.errorText("GITHUB_NOT_CONFIGURED", en))
        assertNotEquals(GithubCopy.errorText("GITHUB_DENIED", en), GithubCopy.errorText("GITHUB_DENIED", zh))
    }

    @Test fun settingsNamesTheGroupAndRowAsTheWebsNav() {
        assertTrue(source("src/web/src/components/settings/SettingsLayout.tsx").contains("<NavGroup title={t('settings.groupIntegrations')}>"))
        assertTrue(source("src/web/src/pages/settings/settingsIndex.ts")
            .contains("{ path: '/settings/integrations/github', label: '${GithubCopy.TITLE}', labelKey: 'settings.pageGithub' }"))
    }
}
