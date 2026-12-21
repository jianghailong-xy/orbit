package io.orbitd.android.management

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.formatDate
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.ui.OrbitTheme
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date
import java.util.TimeZone
import kotlinx.serialization.json.Json
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A blocked account's line and Check again (docs/account-health-owner-surface-contract.md §2; web `AccountHealthBlockLine`). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = io.orbitd.android.TestOrbitApplication::class)
class AccountHealthTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createComposeRule()

    private val utc = ZoneId.of("UTC")
    private val body = Json.parseToJsonElement("""{"blocks":[
        {"id":"h1","runnerId":"r1","engine":"cursor","account":"default","scopeModel":"","kind":"ACCOUNT_ACTION_REQUIRED",
         "said":"Add a payment method to continue","trips":1,"since":"2026-11-22T17:19:00Z","nextTrialAt":"2026-11-22T21:19:00Z","trialRunning":false,"line":""},
        {"id":"h2","runnerId":"r1","engine":"codex","account":"default","scopeModel":"","kind":"UNCLASSIFIED_ADMISSION",
         "said":null,"trips":1,"since":"2026-11-22T17:19:00Z","nextTrialAt":"2026-11-22T21:19:00Z","trialRunning":false,"line":""},
        {"id":"h3","runnerId":"r1","engine":"cursor","account":"default","scopeModel":"gpt-5","kind":"ACCOUNT_ACTION_REQUIRED","trips":1}]}""")

    @Test fun aClassifiedRefusalNamesTheProvidersWordsAndTheTimes() {
        val blocks = AccountHealthBlock.parse(body)
        assertEquals("Needs action · Cursor said \"Add a payment method to continue\" · since Nov 22, 17:19 · tried again at 21:19",
            AccountHealthBlock.text(blocks[0], utc))
    }

    @Test fun theBreakerCountsTheRunsThatFailedToStart() {
        assertEquals("Not used for now · failed to start 2 runs · since Nov 22, 17:19 · tried again at 21:19",
            AccountHealthBlock.text(AccountHealthBlock.parse(body)[1], utc))
    }

    @Test fun theLineIsInTheReadersLanguage() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val blocks = AccountHealthBlock.parse(body)
        val day = DateTimeFormatter.ofPattern(zh.t(Settings.machineSetupDateSameYearPattern)).format(LocalDate.of(2026, 11, 22))
        val since = zh.t(Settings.accountHealthSince, mapOf("since" to "$day, 17:19"))
        assertEquals(listOf(zh.t(Settings.accountHealthNeedsActionSaid, mapOf("product" to "Cursor", "said" to "Add a payment method to continue")),
            since, zh.t(Settings.accountHealthTriedAgainAt, mapOf("time" to "21:19"))).joinToString(" · "), AccountHealthBlock.text(blocks[0], utc, zh))
        assertEquals(listOf(zh.t(Settings.accountHealthNotUsedFailedRuns, mapOf("count" to 2)), since, zh.t(Settings.accountHealthTryingNow)).joinToString(" · "),
            AccountHealthBlock.text(blocks[1].copy(trialRunning = true), utc, zh))
        assertEquals(zh.t(Settings.accountHealthNeedsActionRefused, mapOf("product" to zh.t(Settings.accountHealthTheProvider))),
            AccountHealthBlock.text(blocks[0].copy(engine = null, said = null, since = null, nextTrialAt = null), utc, zh))
        assertFalse(AccountHealthBlock.text(blocks[0], utc, zh).contains("Needs action"))
    }

    @Test fun thePauseControlsAreInTheReadersLanguage() {
        val at = java.time.Instant.parse("2026-10-07T15:45:00Z").toEpochMilli()
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        assertEquals("Oct 7, 2026 at 3:45 PM", abbreviatedDateTime(at, utc))
        assertEquals("${zh.formatDate(Date(at), TimeZone.getTimeZone("UTC"))} 15:45", abbreviatedDateTime(at, utc, zh))
        compose.setContent { androidx.compose.runtime.CompositionLocalProvider(io.orbitd.android.i18n.LocalOrbitL10n provides zh) {
            OrbitTheme { AccountPauseControls("Work", null, "") { null } } } }
        compose.onNodeWithText(zh.t(Settings.accountCopyPause)).performClick()
        listOf(zh.t(Projects.runnerPauseFor), zh.t(Projects.runnerPauseCustom), zh.t(Projects.runnerPauseHoursShort, mapOf("hours" to 2)),
            zh.t(Projects.runnerPauseForHours, mapOf("count" to 2)), zh.t(Projects.runnerPauseSkips), zh.t(Common.cancel)).forEach { compose.onNodeWithText(it).assertExists() }
    }

    @Test fun onlyTheWholeAccountBlockOfThatSignInIsTheRows() {
        val blocks = AccountHealthBlock.parse(body)
        assertEquals("h1", AccountHealthBlock.forRunnerAccount(blocks, "r1", "cursor", "default")?.id)
        assertNull("a one-model block is not the account's", AccountHealthBlock.forRunnerAccount(blocks.drop(2), "r1", "cursor", "default"))
        assertNull(AccountHealthBlock.forRunnerAccount(blocks, "r2", "cursor", "default"))
    }

    @Test fun checkAgainCallsTheRouteAndAsksForAReread() {
        var checked = 0; var reread = 0
        compose.setContent { OrbitTheme { AccountHealthBlockLine(AccountHealthBlock.parse(body)[0], check = { checked++ }, onChecked = { reread++ }) } }
        compose.onNodeWithTag("account-health:line").assertTextContains("Needs action · Cursor said", substring = true)
        compose.onNodeWithTag("account-health:check").assertTextEquals("Check again").performClick()
        compose.waitUntil(3_000) { reread == 1 }
        assertEquals(1, checked)
        compose.onNodeWithTag("account-health:error").assertDoesNotExist()
    }

    @Test fun aFailedCheckSaysSoButANotFoundIsNothingToClear() {
        var message = "boom"
        var reread = 0
        compose.setContent { OrbitTheme { AccountHealthBlockLine(AccountHealthBlock.parse(body)[0], check = { error(message) }, onChecked = { reread++ }) } }
        compose.onNodeWithTag("account-health:check").performClick()
        compose.waitUntil(3_000) { reread == 1 }
        compose.onNodeWithTag("account-health:error").assertTextEquals("Couldn't check again")
    }
}
