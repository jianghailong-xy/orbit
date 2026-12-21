package io.orbitd.android.composer

import io.orbitd.android.composer.CursorRuntime.RunnerState
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.management.CursorCopy
import io.orbitd.android.reader.AutoRetryLogic
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * Cursor CLI's words on Android are the web's (P7a): the composer's, a machine's and the quota card's by the catalog key both clients
 * name — web `lib/cursorRuntime.ts` and `components/Transcript.tsx` — and the sign-in's read out of the sources that say them there,
 * `components/RunnerSignIn.tsx` and `components/RunnerEngines.tsx` — but for why an account's usage is unavailable, which is the board's
 * iOS 2 ③ and OrbitKit's (the coordinator's ruling, A13-20). A missing source fails, never skips.
 */
class CursorCopyParityTest {
    private val root: File by lazy {
        val found = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }.firstOrNull { File(it, "src/web/src").isDirectory }
        assertNotNull("the repository root was not found above the test's working directory", found)
        found!!
    }
    private fun read(path: String) = File(root, path).also { assertTrue("$path is missing", it.isFile) }.readText()
    private val web by lazy {
        (read("src/web/src/components/RunnerSignIn.tsx") + "\n" + read("src/web/src/components/RunnerEngines.tsx"))
            .replace("<b>${CursorCopy.SITE}</b>", CursorCopy.SITE)
    }
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    /** The web's [web] source and this app's [kotlin] name each of [keys]. */
    private fun assertShared(web: String, kotlin: String, vararg keys: String) {
        val (webSource, kotlinSource) = read("src/web/src/$web") to read("src/android/app/src/main/kotlin/io/orbitd/android/$kotlin")
        keys.forEach { key ->
            assertTrue("$web names $key", webSource.contains("'$key'"))
            assertTrue("$kotlin names $key", kotlinSource.contains(key.replaceFirstChar(Char::uppercase)))
        }
    }

    @Test fun theComposerAndTheMachinesReadTheWebsKeys() {
        assertShared("lib/cursorRuntime.ts", "composer/CursorRuntime.kt", Sessions.pickerCursorMoveBlocked, Sessions.pickerCursorAutoNote,
            Sessions.trayCursorNote, Sessions.composerCursorPlaceholder, Sessions.composerCursorContext, Settings.runnerResourcesUpdate,
            Sessions.pickerCursorNotSupported, Sessions.pickerCursorUnsupportedVersion, Settings.runnerEngineNotInstalled,
            Sessions.pickerCursorPredates, Sessions.pickerCursorReinstall, Sessions.pickerCursorPlatform)
        val named = mapOf("cli" to CursorRuntime.CLI, "version" to CursorRuntime.PINNED_VERSION)
        val said = mapOf<String, (OrbitL10n) -> String?>(
            Sessions.pickerCursorMoveBlocked to { CursorRuntime.moveBlockedNote(it) },
            Sessions.pickerCursorAutoNote to { CursorRuntime.autoNote(it) },
            Sessions.trayCursorNote to { CursorRuntime.queueNote(it) },
            Sessions.composerCursorPlaceholder to { CursorRuntime.runningPlaceholder(it) },
            Sessions.composerCursorContext to { CursorRuntime.contextUnavailable(it) },
            Sessions.pickerCursorPredates to { CursorRuntime.hint(RunnerState.UPDATE_RUNNER, null, it) },
            Sessions.pickerCursorReinstall to { CursorRuntime.hint(RunnerState.UNSUPPORTED_VERSION, null, it) },
            Sessions.pickerCursorPlatform to { CursorRuntime.hint(RunnerState.UNSUPPORTED_PLATFORM, null, it) })
        for ((key, words) in said) for (l10n in listOf(ENGLISH, zh)) assertEquals(key, l10n.t(key, named), words(l10n))
        // A row's word is a state, kept in English and said in the reader's language where it is drawn.
        for (state in RunnerState.entries) state.label?.let { assertNotEquals("$state is translated", it, ComposerWords(zh).reason(it)) }
    }

    @Test fun theSignInLinkAndTheUsageSayWhatTheWebSays() {
        val words = listOf(CursorCopy.signInLead(adding = true, again = false), CursorCopy.signInLead(adding = false, again = true),
            CursorCopy.signInLead(adding = false, again = false), CursorCopy.OPEN_SITE, CursorCopy.WAITING, CursorCopy.expiry(0),
            CursorCopy.USAGE_UNAVAILABLE)
        words.forEach { assertTrue("the web says \"$it\"", web.contains(it)) }
        assertEquals("link expires in 26 min", CursorCopy.expiry(26))
        assertTrue(web.contains("link expires in \${left} min"))
        // The quota card's line on Cursor's answer, and its way to another account around that account's name.
        assertShared("components/Transcript.tsx", "reader/AutoRetryLogic.kt", Sessions.transcriptCursorAnswered, Sessions.transcriptCursorElsewhere)
        assertEquals("Cursor answered “Upgrade your plan to continue”.",
            AutoRetryLogic.cursorLine(AutoRetryLogic.CursorQuota("Default"), "Upgrade your plan to continue"))
        assertEquals("This conversation can’t move to Team yet — " to "start a new session on Team.", AutoRetryLogic.cursorElsewhere("Team"))
        // The link's buttons are the web's words in the board's title case (iOS 3).
        listOf(CursorCopy.COPY_LINK, CursorCopy.LINK_COPIED, CursorCopy.GET_A_NEW_LINK).forEach {
            assertTrue("the web says \"$it\"", web.contains("'$it'", ignoreCase = true))
        }
    }

    /** "Usage unavailable — …" as the board's iOS 2 ③ draws it, which Android follows, and as the catalog words OrbitKit's
     * `CursorRuntime.usageUnavailable` names say it: the Free plan's requests by name, another plan's usage, or this account's. */
    @Test fun whyTheUsageIsUnavailableIsTheBoardsAndIOSs() {
        fun line(plan: String?) = "${CursorCopy.USAGE_UNAVAILABLE} — ${CursorCopy.usageUnavailable(plan)}"
        val board = read("docs/mocks/cursor-engine/ios-2-infrastructure.html") + read("docs/mocks/cursor-engine/kit.js")
        assertTrue("the board says \"${line("Free")}\"", board.contains(line("Free")))
        val ios = read("src/macos/OrbitKit/Sources/OrbitKit/App/CursorRuntime.swift")
        mapOf("Free" to Sessions.pickerCursorUsageFree, null to Sessions.pickerCursorUsageUnknown, "Pro" to Sessions.pickerCursorUsagePlan)
            .forEach { (plan, key) ->
                assertTrue("iOS names $key", ios.contains("OrbitL10n.${key.replaceFirstChar(Char::uppercase)}"))
                assertEquals(line(plan), CursorRuntime.usageUnavailable(plan))
                assertEquals(zh.t(key, mapOf("plan" to plan.orEmpty())), CursorRuntime.usageUnavailable(plan, zh))
            }
    }
}
