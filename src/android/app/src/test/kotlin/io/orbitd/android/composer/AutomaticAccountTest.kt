package io.orbitd.android.composer

import androidx.compose.ui.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** A07-10 (iOS 9ee358083) on the provider/engine split: the engine's own sign-in in the Provider list is its accounts, Automatic
 * first with what it does — "Switches to soonest reset", said aloud as "Automatic: starts on the <engine> account whose quota resets
 * soonest, and switches when it hits its limit" — then every account with its own quota, the one the draft or session is on ticked.
 * Only the picked engine's accounts are there: another engine's are under that engine, picked first in the Engine list.
 * A07-19 (d) (iOS f93f3fe5e `providerValue`, ConsoleModel `sessionAutomatic`): the Provider row names the account in use, and says
 * Automatic — ticked so — while Orbit picks it: the workspace leaves it to Orbit and nobody picked one by hand. */
class AutomaticAccountTest : ComposerShellTest() {
    private fun twoAccountRunner(capabilities: String = "") {
        ComposerShell.runner = ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"Fixture runner","online":true,"status":"ONLINE",
            "capabilities":[$capabilities],
            "engines":[{"engine":"claude","installed":true,"auth":"yes","accounts":[{"id":"default","auth":"yes"},{"id":"c0ffee01","name":"Work","auth":"yes"}]},
              {"engine":"codex","installed":true,"auth":"yes","accounts":[{"id":"default","auth":"yes"},{"id":"1a2b3c4d","name":"Second account","auth":"yes"},
                {"id":"deadbeef","name":"Expired account","auth":"no"}]}],
            "planUsage":{"codex":{"provider":"codex","primary":{"utilization":23,"windowDurationMins":300},
              "accounts":{"1a2b3c4d":{"provider":"codex","primary":{"utilization":95,"windowDurationMins":300}}}}},
            "modelCatalog":{"claude":[{"value":"claude-opus-5-5","label":"Opus 5.5"}],"codex":[{"value":"gpt-6","label":"GPT-6"}]}}""")
    }

    /** The Provider submenu's rows after its header row. */
    private fun providerRows() = menuLines().drop(1)

    @Test fun aNewSessionListsItsEnginesAccountsAutomaticFirst() {
        twoAccountRunner()
        signIn(); openDraft(); openModelMenu()
        compose.onNodeWithTag("composer-provider-value", useUnmergedTree = true).assertTextEquals("Automatic")
        openProviderSubmenu()
        assertEquals("Claude Code's: nothing named, the draft starts on Automatic's pick", listOf("Signed in on Fixture runner",
            "Automatic\nCurrent", "Default", "Work"), providerRows())
        compose.onNodeWithContentDescription("Automatic: starts on the Claude Code account whose quota resets soonest, and switches when it hits its limit")
            .assertExists()
        compose.onNodeWithTag("composer-submenu-back").performClick()
        // Dismiss the floating menu before switching engines.
        dismissModelMenu()
        // Codex's accounts are Codex's: the engine first, then the account.
        compose.onNodeWithTag("new-session-engine").performClick()
        await { has(hasTestTag("engine:codex") and hasClickAction()) }
        compose.onNodeWithTag("engine:codex").performClick()
        await { has((hasTestTag("new-session-engine") and hasText("Codex"))) }
        openModelMenu()
        openProviderSubmenu()
        assertEquals(listOf("Signed in on Fixture runner", "Automatic\nCurrent", "Default\n5h 23%", "Second account\n5h 95%"),
            providerRows())
        compose.onNodeWithContentDescription("Automatic: starts on the Codex account whose quota resets soonest, and switches when it hits its limit")
            .assertExists()
        compose.onNode(hasText("Second account", substring = true) and hasClickAction() and hasAnyAncestor(isPopup())).performScrollTo().performClick()
        await { !has(hasTestTag("composer-model-menu")) }
        openModelMenu()
        compose.onNodeWithTag("composer-provider-value", useUnmergedTree = true).assertTextEquals("Second account")
        openProviderSubmenu()
        assertTrue(providerRows().any { it == "Second account\nCurrent · 5h 95%" })
        dismissModelMenu()
        compose.onNodeWithTag("composer-input").performTextInput("Start on the second account")
        compose.onNodeWithTag("composer-send").performClick()
        await { ComposerShell.body("POST sessions") != null }
        val created = ComposerShell.body("POST sessions")!!
        assertEquals("codex", created["engine"]?.jsonPrimitive?.content)
        assertEquals("codex", created["provider"]?.jsonPrimitive?.content)
        assertEquals("1a2b3c4d", created["codexAccount"]?.jsonPrimitive?.content)
    }

    /** iOS ConsoleModel.accountLabel / accountNote: the usage sheet names which of the runner's accounts the session spends, and that
     * Automatic moves it on where the runner carries a conversation between them. */
    @Test fun theUsageSheetNamesTheRunnersAccountAndThatAutomaticMovesIt() {
        twoAccountRunner(capabilities = "\"codex-account-move/v1\"")
        ComposerShell.session = mapOf("provider" to JsonPrimitive("codex"), "model" to JsonPrimitive("gpt-6"))
        signIn(); openSession()
        compose.onNodeWithTag("composer-context").performClick()
        await { has(hasTestTag("composer-runner-account")) }
        val row = hasAnyAncestor(hasTestTag("composer-runner-account"))
        assertTrue(has(hasText("Account") and row, unmerged = true))
        assertTrue(has(hasText("Default") and row, unmerged = true))
        assertTrue(has(hasText("Automatic — moves to another account when this one hits its limit") and row, unmerged = true))
        // No Model row: iOS draws it for Cursor CLI only.
        assertFalse(has(hasText("Model") and hasAnyAncestor(hasTestTag("composer-context-sheet"))))
    }

    @Test fun aSessionMovesBetweenItsEnginesAccountsWhereTheRunnerCarriesIt() {
        twoAccountRunner(capabilities = "\"codex-account-move/v1\"")
        ComposerShell.session = mapOf("provider" to JsonPrimitive("codex"), "model" to JsonPrimitive("gpt-6"))
        signIn(); openSession(); openModelMenu()
        compose.onNodeWithTag("composer-provider-value", useUnmergedTree = true).assertTextEquals("Automatic")
        openProviderSubmenu()
        assertEquals(listOf("Signed in on Fixture runner", "Automatic\nCurrent", "Default\n5h 23%", "Second account\n5h 95%"),
            providerRows())
        compose.onNodeWithTag("composer-account:automatic").performScrollTo().performClick()
        await { ComposerShell.body("PATCH sessions/${ComposerShell.SESSION}/account") != null }
        assertEquals(buildJsonObject { put("account", "automatic") }, ComposerShell.body("PATCH sessions/${ComposerShell.SESSION}/account"))
    }

    /** A session whose account was picked by hand stays there: the row names it and marks it Current, not Automatic. */
    @Test fun aSessionPickedOntoAnAccountByHandNamesIt() {
        twoAccountRunner(capabilities = "\"codex-account-move/v1\"")
        ComposerShell.session = mapOf("provider" to JsonPrimitive("codex"), "model" to JsonPrimitive("gpt-6"),
            "codexAccount" to JsonPrimitive("1a2b3c4d"), "codexAccountPinned" to JsonPrimitive(true))
        signIn(); openSession(); openModelMenu()
        compose.onNodeWithTag("composer-provider-value", useUnmergedTree = true).assertTextEquals("Second account")
        openProviderSubmenu()
        assertEquals(listOf("Signed in on Fixture runner", "Automatic\nSwitches to soonest reset", "Default\n5h 23%", "Second account\nCurrent · 5h 95%"),
            providerRows())
    }

    @Test fun withoutTheRunnersMoveASessionsEngineIsOneRow() {
        twoAccountRunner()
        ComposerShell.providers = """[{"slug":"custom-codex","label":"Custom Codex","runtime":"codex","engines":["codex"],
            "models":[{"value":"gpt-6","label":"GPT-6"}]}]"""
        ComposerShell.session = mapOf("provider" to JsonPrimitive("codex"), "model" to JsonPrimitive("gpt-6"))
        signIn(); openSession(); openModelMenu()
        openProviderSubmenu()
        assertEquals(listOf("Signed in on Fixture runner", "Default\nCurrent", "API keys", "Custom Codex"), providerRows())
        assertFalse(shows("Switches to soonest reset"))
    }
}
