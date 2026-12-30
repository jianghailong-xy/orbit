package io.orbitd.android.management

import io.orbitd.android.core.cards.AntigravityRepair
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Machines & models and shared pool copy share canonical catalog keys across Android and iOS (OrbitKit),
 * rendering in both en and zh-Hans; and no product string still points at the old Providers page. */
class MachinesAndModelsCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private fun read(path: String) = File(root, path).readText()
    private val kit = "src/macos/OrbitKit/Sources/OrbitKit/App/"
    private val views = "src/macos/OrbitApp/Sources/OrbitApp/Views/"
    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    /** Every Machines & models key used on Android is mirrored in OrbitKit's Swift sources and translates in en + zh-Hans. */
    @Test fun machinesAndModelsWordsAreIosOwn() {
        val swiftSource = listOf("${kit}MachinesAndModels.swift", "${kit}ProvidersOverview.swift", "${kit}AppSection.swift", "${kit}SettingsHome.swift")
            .joinToString("\n") { read(it) }
        val androidSource = listOf(
            "src/android/app/src/main/kotlin/io/orbitd/android/management/MachinesAndModels.kt",
            "src/android/app/src/main/kotlin/io/orbitd/android/management/MachinesAndModelsScreen.kt",
        ).joinToString("\n") { read(it) }

        val sharedKeys = listOf(
            "OrbitL10n.Settings.pageMachinesAndModels" to "Settings.pageMachinesAndModels",
            "OrbitL10n.Common.needsYou" to "Common.needsYou",
            "OrbitL10n.Common.needsYouCount" to "Common.needsYouCount",
            "OrbitL10n.Settings.groupMachines" to "Settings.groupMachines",
            "OrbitL10n.Settings.machinesAddMachine" to "Settings.machinesAddMachine",
            "OrbitL10n.Settings.machinesDetail" to "Settings.machinesDetail",
            "OrbitL10n.Settings.machinesDetails" to "Settings.machinesDetails",
            "OrbitL10n.Settings.poolManage" to "Settings.poolManage",
            "OrbitL10n.Settings.providersDisabled" to "Settings.providersDisabled",
            "OrbitL10n.Settings.providersAccountPools" to "Settings.providersAccountPools",
            "OrbitL10n.Settings.providersAccountPoolsDetail" to "Settings.providersAccountPoolsDetail",
            "OrbitL10n.Settings.providersApiKeys" to "Settings.providersApiKeys",
            "OrbitL10n.Settings.providersApiKeysDetail" to "Settings.providersApiKeysDetail",
            "OrbitL10n.Settings.providersNoKeysYet" to "Settings.providersNoKeysYet",
            "OrbitL10n.Settings.machinesOfflineLine" to "Settings.machinesOfflineLine",
            "OrbitL10n.Settings.machinesNoCliLine" to "Settings.machinesNoCliLine",
            "OrbitL10n.Settings.machinesLastSeen" to "Settings.machinesLastSeen",
            "OrbitL10n.Settings.machinesNeverCheckedIn" to "Settings.machinesNeverCheckedIn",
            "OrbitL10n.Settings.machinesOfflineDetail" to "Settings.machinesOfflineDetail",
            "OrbitL10n.Settings.machinesPoolLine" to "Settings.machinesPoolLine",
            "OrbitL10n.Settings.machinesPoolDetail" to "Settings.machinesPoolDetail",
            "OrbitL10n.Settings.machinesSlotsBusy" to "Settings.machinesSlotsBusy",
            "OrbitL10n.Settings.machinesRunningSlots" to "Settings.machinesRunningSlots",
            "OrbitL10n.Settings.machinesInstallFailed" to "Settings.machinesInstallFailed",
            "OrbitL10n.Settings.machinesUpdateFailed" to "Settings.machinesUpdateFailed",
            "OrbitL10n.Settings.machinesUpdatingEllipsis" to "Settings.machinesUpdatingEllipsis",
            "OrbitL10n.Settings.machinesInstallingEllipsis" to "Settings.machinesInstallingEllipsis",
            "OrbitL10n.Settings.machinesEnginesNotReported" to "Settings.machinesEnginesNotReported",
            "OrbitL10n.Settings.machinesEnginesNotUpdating" to "Settings.machinesEnginesNotUpdating",
            "OrbitL10n.Settings.machinesAllSignedIn" to "Settings.machinesAllSignedIn",
            "OrbitL10n.Settings.machinesSignedInOf" to "Settings.machinesSignedInOf",
        )
        sharedKeys.forEach { (swiftKey, kotlinKey) ->
            assertTrue("$swiftKey is not in the Swift sources", swiftSource.contains(swiftKey))
            assertTrue("$kotlinKey is not in the Android sources", androidSource.contains(kotlinKey))
        }

        // Verify en + zh-Hans localization of key Machines & models strings.
        assertEquals("Machines & models", MachinesAndModels.title(en))
        assertNotEquals(MachinesAndModels.title(en), MachinesAndModels.title(zh))
        assertEquals("Needs you", MachinesAndModels.needsYou(en))
        assertNotEquals(MachinesAndModels.needsYou(en), MachinesAndModels.needsYou(zh))
        assertEquals("Machines", MachinesAndModels.machines(en))
        assertNotEquals(MachinesAndModels.machines(en), MachinesAndModels.machines(zh))
        assertEquals("Add a machine", MachinesAndModels.addMachine(en))
        assertNotEquals(MachinesAndModels.addMachine(en), MachinesAndModels.addMachine(zh))
        assertEquals("Account pools", MachinesAndModels.accountPools(en))
        assertNotEquals(MachinesAndModels.accountPools(en), MachinesAndModels.accountPools(zh))
        assertEquals("API keys", MachinesAndModels.apiKeys(en))
        assertNotEquals(MachinesAndModels.apiKeys(en), MachinesAndModels.apiKeys(zh))

        // Settings' Machines group is headed "Machines", as on iOS, over the machines themselves; Providers' one row says its name.
        val settings = read("${kit}SettingsHome.swift")
        assertTrue("iOS heads Machines", Regex("case \\.machines: +return l10n\\.t\\(OrbitL10n\\.Settings\\.groupMachines\\)").containsMatchIn(settings))
        assertTrue("iOS heads Providers", Regex("case \\.providers: +return nil").containsMatchIn(settings))
        assertTrue(read("${views}SkillsRunnersView.swift").contains("failedTitle: l10n.t(OrbitL10n.Settings.machinesLoadFailed)"))
        assertEquals("Machines couldn't be loaded", en.t(Settings.machinesLoadFailed))
        assertNotEquals(en.t(Settings.machinesLoadFailed), zh.t(Settings.machinesLoadFailed))
    }

    /** No product string points at the old Providers page: it became Infrastructure on every client (web 33e0e2e09, iOS 5e75edbde). Comments
     * and code may still name the Swift types the words were ported from (ProvidersOverview). Two rows are named Providers: the Agent
     * form's SubAgents group's (docs/mocks/subagent/05.png), the providers SubAgents may use; and Settings' own, the pools' half of
     * Machines & models, as the web's Settings nav and iOS name it (docs/mocks/ios-settings-web-groups). */
    @Test fun noProductStringSaysProviders() {
        // Unrolled, not `"(?:[^"\\\n]|\\.)*"`: that alternation recurses once per character in java.util.regex and
        // overflows the stack on a long literal (ProviderMark.kt's SVG paths). The same strings match.
        val literal = Regex("\"[^\"\\\\\\n]*(?:\\\\.[^\"\\\\\\n]*)*\"")
        val found = listOf("app", "core").flatMap { module ->
            File(root, "src/android/$module/src/main").walk().filter { it.extension == "kt" }.toList().flatMap { file ->
                file.readLines().withIndex().filterNot { (_, line) -> line.trimStart().let { it.startsWith("*") || it.startsWith("/*") || it.startsWith("//") } }
                    .flatMap { (index, line) -> literal.findAll(line).filter { "Providers" in it.value }.map { "${file.name}:${index + 1} ${it.value}" }.toList() }
            }
        }
        // `subagentBlockedProviders` is the preferences field's wire name, never shown; generated i18n catalogs hold localized copy.
        assertEquals(emptyList<String>(), found.filterNot {
            it.endsWith(" \"subagentBlockedProviders\"") || it.startsWith("Settings.kt:") || it.startsWith("Common.kt:") || it.startsWith("Sessions.kt:") || it.startsWith("Admin.kt:")
        })
    }

    @Test fun theAntigravityRepairCardSaysMachinesAndModelsAsIosDoes() {
        val engineAuth = read("${kit}EngineAuth.swift")
        mapOf("transcriptAgyNeedsKeyDesc" to (Sessions.transcriptAgyNeedsKeyDesc to AntigravityRepair.NEEDS_KEY.body("wikova", "0.1.230")),
            "transcriptInstallFromMachines" to (Sessions.transcriptInstallFromMachines to AntigravityRepair.NOT_INSTALLED.body("wikova", null))).forEach { (name, said) ->
            assertTrue("$name is not in EngineAuth.swift", engineAuth.contains("OrbitL10n.Sessions.$name)"))
            assertEquals(said.second, en.t(said.first))
            assertNotEquals(said.second, zh.t(said.first))
        }
        assertTrue("the card's way to the engine page",
            read("${views}RunnerSignInView.swift").contains("Button(l10n.t(OrbitL10n.Sessions.transcriptOpenInMachines))"))
        assertEquals("Open in Machines & models", en.t(Sessions.transcriptOpenInMachines))
        assertNotEquals(en.t(Sessions.transcriptOpenInMachines), zh.t(Sessions.transcriptOpenInMachines))
    }

    @Test fun aSharedPoolsPeopleSeeItOnTheirMachinesAndModelsPage() {
        val source = read("${kit}WhoCanUseIt.swift")
        val pool = Json.parseToJsonElement("""{"id":"p","label":"Team Codex","keys":[],
            "people":[{"userId":"a","name":"Me","creator":true,"you":true},{"userId":"b","name":"Bo"}]}""").jsonObject
        assertEquals("They see Team Codex on their Machines & models page and in the session picker.", WhoCanUseIt(pool, 0, en).modeHint)
        assertNotEquals(WhoCanUseIt(pool, 0, en).modeHint, WhoCanUseIt(pool, 0, zh).modeHint)
        assertTrue("OrbitL10n.Settings.poolTheySeeNative is not in WhoCanUseIt.swift", source.contains("OrbitL10n.Settings.poolTheySeeNative"))
        val seen = SharePool.facts(pool, 0, en).first()
        assertEquals("They see Team Codex", seen.lead)
        assertTrue("OrbitL10n.Settings.poolShareFactSeeLead is not in WhoCanUseIt.swift", source.contains("OrbitL10n.Settings.poolShareFactSeeLead"))
        assertTrue("OrbitL10n.Settings.poolShareFactSeeRestNative is not in WhoCanUseIt.swift", source.contains("OrbitL10n.Settings.poolShareFactSeeRestNative"))
        assertNotEquals(seen.lead, SharePool.facts(pool, 0, zh).first().lead)
    }
}
