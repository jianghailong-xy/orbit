package io.orbitd.android.management

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/** A Claude account on a Mac whose login Keychain the runner could not open (keychainUnreadable): unknown, not signed out, with the
 * reason and the fix under its row (docs/mocks/claude-keychain-unreadable ②), in iOS's words. */
class ClaudeKeychainUnreadableTest {
    private val keychain =
        "The runner couldn’t open this Mac’s login Keychain, where Claude Code keeps this sign-in. Log in at the Mac’s screen to unlock it. The runner checks again every 5 minutes."

    private fun json(s: String) = Json.parseToJsonElement(s).jsonObject

    @Test fun theEnginesOnlyAccountSaysWhyAndIsNotSignedOut() {
        val health = json("""{"engine":"claude","installed":true,"auth":"unknown",
            "accounts":[{"id":"default","home":"/Users/long/.claude","auth":"unknown","keychainUnreadable":true}]}""")
        val line = RunnerPage.accountLines(health).single()
        assertTrue(line.keychainUnreadable)
        assertEquals(keychain, RunnerPage.keychainUnreadableNote(line))
        assertNull("unknown is not a sign-out", RunnerPage.signedOutNote(line, alone = true, engine = "claude"))
    }

    @Test fun onlyTheAccountTheKeychainExplainsSaysSoAndOnlyBesideUnknown() {
        val health = json("""{"engine":"claude","installed":true,"auth":"unknown","accounts":[
            {"id":"default","home":"/Users/long/.claude","auth":"unknown","keychainUnreadable":true},
            {"id":"7c41e0b2","name":"Work","home":"/Users/long/.orbit/claude-accounts/7c41e0b2","auth":"unknown"},
            {"id":"b93d5a17","name":"Lab","home":"/Users/long/.orbit/claude-accounts/b93d5a17","auth":"yes","keychainUnreadable":true}]}""")
        assertEquals(listOf(keychain, null, null), RunnerPage.accountLines(health).map(RunnerPage::keychainUnreadableNote))
    }

    @Test fun theSentenceIsIosOwn() {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
        val swift = File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/RunnerPageCopy.swift").readText()
        assertTrue(swift.contains("OrbitL10n.Settings.runnerEngineKeychainUnreadableNote"))
        assertEquals(
            "The runner couldn’t open this Mac’s login Keychain, where Claude Code keeps this sign-in. Log in at the Mac’s screen to unlock it. The runner checks again every 5 minutes.",
            AccountCopy.KEYCHAIN_UNREADABLE_NOTE,
        )
    }
}
