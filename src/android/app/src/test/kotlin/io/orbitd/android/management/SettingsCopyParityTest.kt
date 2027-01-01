package io.orbitd.android.management

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.taskprojects.SharePanelCopy
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Settings → Access tokens, a DeepSeek key's balance, sign out and a wiki's Share say what iOS says, byte for byte: every
 * String constant (and every tab's words) appears as a literal in the Swift source it was ported from. The one difference is the
 * coordinator's, on A13-16: iOS opens the top-up page "in Safari", Android "in your browser". The routing switches follow the web's
 * Model routing page. */
class SettingsCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private fun swift(vararg files: String) = files.joinToString("\n") { File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/$it").readText() }
        .replace(Regex("\"\\s*\\+\\s*\""), "")

    private fun constants(holder: Any): Map<String, String> = holder.javaClass.declaredFields.mapNotNull { field ->
        field.isAccessible = true
        (runCatching { field.get(holder) }.getOrNull() as? String)?.let { field.name to it }
    }.toMap()

    private fun missing(words: Map<String, String>, source: String) = words.filterValues { !source.contains("\"$it\"") }

    @Test fun accessTokenWordsAreIosOwn() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val source = swift("AccessTokensList.swift")
        val keys = listOf(
            "OrbitL10n.Settings.pageAccessTokens" to Settings.pageAccessTokens to AccessTokens.TITLE,
            "OrbitL10n.Settings.subtitleAccessTokens" to Settings.subtitleAccessTokens to AccessTokens.SUBTITLE,
            "OrbitL10n.Settings.accessTokensIssuedOnWeb" to Settings.accessTokensIssuedOnWeb to AccessTokens.ISSUED_ON_THE_WEB,
            "OrbitL10n.Settings.accessTokensCouldNotLoad" to Settings.accessTokensCouldNotLoad to AccessTokens.COULD_NOT_LOAD,
            "OrbitL10n.Settings.accessTokensRevoke" to Settings.accessTokensRevoke to AccessTokens.REVOKE,
            "OrbitL10n.Settings.accessTokensRevokeDetail" to Settings.accessTokensRevokeDetail to AccessTokens.REVOKE_DETAIL,
            "OrbitL10n.Settings.accessTokensRevoked" to Settings.accessTokensRevoked to AccessTokens.REVOKED,
            "OrbitL10n.Settings.accessTokensRevokeFailed" to Settings.accessTokensRevokeFailed to AccessTokens.COULD_NOT_REVOKE,
            "OrbitL10n.Settings.accessTokensNeverExpires" to Settings.accessTokensNeverExpires to AccessTokens.NEVER_EXPIRES,
            "OrbitL10n.Settings.accessTokensNeverUsed" to Settings.accessTokensNeverUsed to AccessTokens.NEVER_USED,
            "OrbitL10n.Settings.accessTokensAddressUnknown" to Settings.accessTokensAddressUnknown to AccessTokens.ADDRESS_UNKNOWN,
            "OrbitL10n.Settings.accessTokensTabActive" to Settings.accessTokensTabActive to AccessTokens.Tab.ACTIVE.label,
            "OrbitL10n.Settings.accessTokensEmptyActive" to Settings.accessTokensEmptyActive to AccessTokens.Tab.ACTIVE.empty,
            "OrbitL10n.Settings.accessTokensTabEnded" to Settings.accessTokensTabEnded to AccessTokens.Tab.ENDED.label,
            "OrbitL10n.Settings.accessTokensEmptyEnded" to Settings.accessTokensEmptyEnded to AccessTokens.Tab.ENDED.empty,
        )
        keys.forEach { (pair, value) ->
            val (swiftKey, androidKey) = pair
            assertTrue("$swiftKey is not in AccessTokensList.swift", source.contains(swiftKey))
            assertEquals(en.t(androidKey), value)
            assertTrue(zh.t(androidKey).isNotBlank())
        }
    }

    @Test fun signOutSaysWhatIosSays() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val source = swift("SettingsHome.swift")
        assertTrue("SettingsHome.swift uses OrbitL10n.Settings.signOutTitle", source.contains("OrbitL10n.Settings.signOutTitle"))
        assertEquals(en.t(Settings.signOutTitle), SETTINGS_SIGN_OUT_TITLE)
        assertTrue(zh.t(Settings.signOutTitle).isNotBlank())
    }

    @Test fun deleteAccountSaysWhatIosSays() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val source = swift("SettingsHome.swift")
        val pairs = listOf(
            "OrbitL10n.Settings.deleteAccount" to Settings.deleteAccount to DeleteAccountCopy.ROW,
            "OrbitL10n.Settings.deleteAccountTitle" to Settings.deleteAccountTitle to DeleteAccountCopy.TITLE,
            "OrbitL10n.Settings.deleteAccountMessage" to Settings.deleteAccountMessage to DeleteAccountCopy.MESSAGE,
            "OrbitL10n.Settings.deleteAccount" to Settings.deleteAccount to DeleteAccountCopy.CONFIRM,
            "OrbitL10n.Settings.deletingAccount" to Settings.deletingAccount to DeleteAccountCopy.DELETING,
            "OrbitL10n.Settings.deleteAccountFailed" to Settings.deleteAccountFailed to DeleteAccountCopy.FAILED,
        )
        pairs.forEach { (keys, value) ->
            val (swiftKey, androidKey) = keys
            assertTrue("$swiftKey is not in SettingsHome.swift", source.contains(swiftKey))
            assertEquals(en.t(androidKey), value)
            assertTrue(zh.t(androidKey).isNotBlank())
        }
    }

    /** Route by tier and Optimize For share the same `Settings.*` catalog keys on Web and Android (en + zh-Hans). */
    @Test fun theRoutingSwitchesSayWhatTheWebsModelRoutingPageSays() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val page = File(root, "src/web/src/pages/settings/ModelRoutingPage.tsx").readText()
        val index = File(root, "src/shared/src/settingsIndex.ts").readText()
        listOf(
            Settings.routeByTier to SMART_MODEL_SELECTION,
            Settings.routeByTierFull to SMART_MODEL_SELECTION_HINT,
            Settings.optimizeFor to OPTIMIZE_FOR,
            Settings.optimizeForDescription to OPTIMIZE_FOR_DETAIL,
            Settings.optimizeCost to "Cost",
            Settings.optimizeBalance to "Balance",
            Settings.optimizeIntelligence to "Intelligence",
        ).forEach { (key, expected) ->
            assertTrue("'$key' is not in ModelRoutingPage.tsx", page.contains("'$key'"))
            assertEquals(expected, en.t(key))
            assertTrue("zh-Hans $key is blank", zh.t(key).isNotBlank())
        }
        listOf(SMART_MODEL_SELECTION, OPTIMIZE_FOR, OPTIMIZE_FOR_DETAIL).forEach {
            assertTrue("'$it' is not in settingsIndex.ts", index.contains("'$it'"))
        }
        assertEquals(listOf("Cost", "Balance", "Intelligence"), OPTIMIZE_FOR_VALUES.map { v -> v.replaceFirstChar { it.uppercase() } })
    }

    /** The list's groups and rows, and the General page — each setting's name and the hint that is its footer — say what iOS's do
     * (SettingsHome, SessionSettings), and iOS is held to the web's own Settings nav and page by `SettingsCopyParityTests` (OrbitKit). */
    @Test fun theListAndTheGeneralPageSayWhatIosSays() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val source = swift("SettingsHome.swift")
        val compact = source.replace(Regex(" +"), " ")
        assertTrue("iOS heads Personal", compact.contains("case .personal: return l10n.t(OrbitL10n.Settings.groupPersonal)"))
        assertTrue("iOS heads Resources", compact.contains("case .resources: return l10n.t(OrbitL10n.Settings.groupResources)"))
        assertTrue("iOS heads Machines, not Providers", compact.contains("case .machines: return l10n.t(OrbitL10n.Settings.groupMachines)") && compact.contains("case .providers: return nil"))
        assertTrue("iOS heads Workspaces", compact.contains("case .workspaces: return l10n.t(OrbitL10n.Settings.groupWorkspaces)"))
        assertTrue("iOS lists the machines themselves in the Machines group", compact.contains("case .machines: return []"))
        assertTrue("iOS lists the workspaces themselves in the Workspaces group", compact.contains("case .workspaces: return []"))
        assertTrue("iOS's Personal rows", compact.contains("case .personal: return [.general, .notifications, .appearance, .profile, .sharedLinks, .accessTokens]"))
        assertTrue("iOS's Resources rows", compact.contains("case .resources: return [.storage, .sandboxes]"))
        assertEquals(en.t(Settings.groupPersonal), SETTINGS_PERSONAL)
        assertEquals(en.t(Settings.groupResources), SETTINGS_RESOURCES)
        assertEquals(en.t(Settings.groupWorkspaces), SETTINGS_WORKSPACES)
        assertEquals(en.t(Settings.pageGeneral), GENERAL)
        assertEquals(en.t(Settings.groupProfile), SETTINGS_PROFILE)
        assertEquals(en.t(Settings.groupProviders), SETTINGS_PROVIDERS)
        assertEquals(en.t(Settings.openWorkspace), SETTINGS_OPEN_WORKSPACE)
        assertEquals("1 needs you", settingsNeedsYouValue(1, en))
        assertTrue(settingsNeedsYouValue(1, zh)!!.isNotBlank())
        assertTrue("iOS uses Common.needsYouCount", source.contains("OrbitL10n.Common.needsYouCount"))
        assertEquals(en.t(Settings.defaultPermissionModeFull), DEFAULT_PERMISSION_HINT)
        assertEquals(en.t(Settings.letSessionsOrchestrateFull), SESSION_ORCHESTRATION_HINT)
        assertEquals(en.t(Settings.suggestedReplies), SUGGESTED_REPLIES)
        assertEquals(en.t(Settings.suggestedRepliesFull), SUGGESTED_REPLIES_HINT)
        for (key in listOf("OrbitL10n.Settings.defaultPermissionModeFull", "OrbitL10n.Settings.letSessionsOrchestrateFull",
            "OrbitL10n.Settings.suggestedReplies", "OrbitL10n.Settings.suggestedRepliesFull")) {
            assertTrue("$key is not in SettingsHome.swift", source.contains(key))
        }
    }

    /** The session recaps switch says what iOS says, and iOS is held to the web's own Settings page by `SettingsCopyParityTests`
     * (OrbitKit), so all three clients put the same words on this row. */
    @Test fun theSessionRecapsSwitchSaysWhatIosSays() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val source = swift("SettingsHome.swift")
        assertTrue("OrbitL10n.Settings.sessionRecaps is not in SettingsHome.swift", source.contains("OrbitL10n.Settings.sessionRecaps"))
        assertTrue("OrbitL10n.Settings.sessionRecapsFull is not in SettingsHome.swift", source.contains("OrbitL10n.Settings.sessionRecapsFull"))
        assertEquals(en.t(Settings.sessionRecaps), SESSION_RECAPS)
        assertEquals(en.t(Settings.sessionRecapsFull), SESSION_RECAPS_HINT)
        assertTrue(zh.t(Settings.sessionRecaps).isNotBlank())
    }

    @Test fun deepSeekBalanceWordsAreIosOwnButTheBrowser() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val source = swift("DeepSeekBalance.swift", "ProvidersOverview.swift")
        val pairs = listOf(
            "OrbitL10n.Settings.deepseekBalanceTitle" to Settings.deepseekBalanceTitle to DeepSeekBalance.TITLE,
            "OrbitL10n.Settings.deepseekTopUp" to Settings.deepseekTopUp to DeepSeekBalance.TOP_UP,
            "OrbitL10n.Settings.deepseekTotal" to Settings.deepseekTotal to DeepSeekBalance.TOTAL,
            "OrbitL10n.Settings.deepseekGranted" to Settings.deepseekGranted to DeepSeekBalance.GRANTED,
            "OrbitL10n.Settings.deepseekToppedUp" to Settings.deepseekToppedUp to DeepSeekBalance.TOPPED_UP,
            "OrbitL10n.Settings.deepseekRefresh" to Settings.deepseekRefresh to DeepSeekBalance.REFRESH,
            "OrbitL10n.Common.retry" to Common.retry to DeepSeekBalance.RETRY,
            "OrbitL10n.Settings.deepseekUpdated" to Settings.deepseekUpdated to DeepSeekBalance.UPDATED,
            "OrbitL10n.Settings.deepseekLastTried" to Settings.deepseekLastTried to DeepSeekBalance.LAST_TRIED,
            "OrbitL10n.Settings.deepseekBalance" to Settings.deepseekBalance to DeepSeekBalance.BALANCE,
            "OrbitL10n.Settings.deepseekUnknown" to Settings.deepseekUnknown to DeepSeekBalance.UNKNOWN,
            "OrbitL10n.Settings.deepseekChecking" to Settings.deepseekChecking to DeepSeekBalance.CHECKING,
            "OrbitL10n.Settings.deepseekUnavailable" to Settings.deepseekUnavailable to DeepSeekBalance.UNAVAILABLE,
            "OrbitL10n.Settings.deepseekFailedTitle" to Settings.deepseekFailedTitle to DeepSeekBalance.FAILED_TITLE,
            "OrbitL10n.Settings.deepseekLowTitle" to Settings.deepseekLowTitle to DeepSeekBalance.LOW_TITLE,
            "OrbitL10n.Settings.deepseekLowDetail" to Settings.deepseekLowDetail to DeepSeekBalance.LOW_DETAIL,
            "OrbitL10n.Settings.deepseekMultiCurrency" to Settings.deepseekMultiCurrency to DeepSeekBalance.MULTI_CURRENCY,
            "OrbitL10n.Settings.deepseekNote" to Settings.deepseekNote to DeepSeekBalance.NOTE,
            "OrbitL10n.Settings.deepseekNoAmountYet" to Settings.deepseekNoAmountYet to DeepSeekBalance.NO_AMOUNT_YET,
            "OrbitL10n.Settings.deepseekEditKeyThenRetry" to Settings.deepseekEditKeyThenRetry to DeepSeekBalance.EDIT_KEY_THEN_RETRY,
            "OrbitL10n.Settings.providersWorksWith" to Settings.providersWorksWith to DeepSeekBalance.WORKS_WITH,
            "OrbitL10n.Settings.providersSubscriptionToken" to Settings.providersSubscriptionToken to DeepSeekBalance.SUBSCRIPTION_TOKEN,
            "OrbitL10n.Settings.providersDefaultModel" to Settings.providersDefaultModel to DeepSeekBalance.DEFAULT_MODEL,
            "OrbitL10n.Settings.providersEndpoint" to Settings.providersEndpoint to DeepSeekBalance.ENDPOINT,
            "OrbitL10n.Settings.providersEditOnWeb" to Settings.providersEditOnWeb to DeepSeekBalance.EDIT_ON_WEB,
            "OrbitL10n.Settings.providersKeyGone" to Settings.providersKeyGone to DeepSeekBalance.KEY_GONE,
        )
        pairs.forEach { (keys, value) ->
            val (swiftKey, androidKey) = keys
            assertTrue("$swiftKey is not in DeepSeekBalance.swift/ProvidersOverview.swift", source.contains(swiftKey))
            assertEquals(en.t(androidKey), value)
            assertTrue("zh-Hans $androidKey is blank", zh.t(androidKey).isNotBlank())
        }
        assertTrue(source.contains("\"${DeepSeekBalance.TOP_UP_URL}\""))
        // The platform's difference, and only that: iOS's sentence with Safari, Android's with the browser.
        assertTrue(source.contains("OrbitL10n.Settings.deepseekOpensInSafari"))
        assertEquals("Opens platform.deepseek.com/top_up in Safari.", en.t(Settings.deepseekOpensInSafari))
        assertEquals("Opens platform.deepseek.com/top_up in your browser.", DeepSeekBalance.OPENS_IN_BROWSER)
        assertTrue(zh.t(Settings.deepseekOpensInBrowser).isNotBlank())
    }

    /** A wiki's Share panel, its row in Shared links and the Wiki bar's globe share the same `OrbitL10n.Settings` keys as iOS. */
    @Test fun aWikisShareWordsAreIosOwn() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val panel = swift("SharePanel.swift")
        val list = swift("SharedLinksList.swift")
        val layers = ShareCopy.layers("WIKI", JsonObject(emptyMap()), buildJsonObject { put("documents", 2); put("footnotes", 2) })
        val panelKeys = listOf(
            "OrbitL10n.Settings.shareLayerDocuments" to Settings.shareLayerDocuments to layers[0].name,
            "OrbitL10n.Settings.shareLayerDocumentsDetail" to Settings.shareLayerDocumentsDetail to layers[0].detail,
            "OrbitL10n.Settings.shareLayerFootnotes" to Settings.shareLayerFootnotes to layers[1].name,
            "OrbitL10n.Settings.shareFootnotesDetail" to Settings.shareFootnotesDetail to ShareCopy.footnotesDetail,
            "OrbitL10n.Settings.shareConversationsRisk" to Settings.shareConversationsRisk to ShareCopy.conversationsRisk,
            "OrbitL10n.Settings.shareTitleWiki" to Settings.shareTitleWiki to ShareCopy.title("WIKI"),
            "OrbitL10n.Settings.shareMenuAction" to Settings.shareMenuAction to SharePanelCopy.share,
            "OrbitL10n.Settings.shareLiveLink" to Settings.shareLiveLink to SharePanelCopy.liveLink,
        )
        panelKeys.forEach { (pair, value) ->
            val (swiftKey, androidKey) = pair
            assertTrue("$swiftKey is not in SharePanel.swift", panel.contains(swiftKey))
            assertEquals(en.t(androidKey), value)
            assertTrue(zh.t(androidKey).isNotBlank())
        }
        assertEquals("${ShareCopy.footnotesDetail} ${ShareCopy.conversationsRisk}", layers[1].detail)
        assertTrue(panel.contains("OrbitL10n.Settings.shareCountDocuments"))
        assertTrue(panel.contains("OrbitL10n.Settings.shareCountFootnotes"))
        assertEquals(listOf("2 documents", "2 footnotes"), layers.map { it.count })
        assertTrue(list.contains("OrbitL10n.Settings.sharedLinksKindWiki"))
        assertEquals(en.t(Settings.sharedLinksKindWiki), ShareCopy.kindWord("WIKI"))
        assertTrue("a wiki's line is its kind alone", list.contains("return link.kind == .wiki || link.kind == .ask ? kind : "))
    }
}
