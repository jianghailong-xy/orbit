package io.orbitd.android.composer

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * The welcome card says what the web's `src/web/src/lib/welcomeCopy.ts` says: every constant there and [WelcomeCopy]'s of the same name
 * are one key of the shared catalog (`sessions.welcome*`), the examples in the web's order, both templates, and the same declaration
 * names. Reads that file as text; a missing file fails, never skips.
 */
class WelcomeCopyParityTest {
    private val root: File by lazy {
        generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .firstOrNull { File(it, WEB).isFile }
            .also { assertNotNull("$WEB was not found above the test's working directory", it) }!!
    }
    private val webSource: String by lazy { File(root, WEB).readText() }
    private val kotlinSource: String by lazy { File(root, KOTLIN).readText() }
    private val zh = WelcomeCopy.Words(OrbitL10n(UiLanguage.ZH_HANS))

    /** `export const NAME = englishT('key');`. */
    private val webConstants: Map<String, String> by lazy {
        Regex("""export const ([A-Z0-9_]+) = englishT\('([^'\n]*)'\);""").findAll(webSource).associate { it.groupValues[1] to it.groupValues[2] }
    }

    /** A web constant's catalog key and its English, and what this card says for it, in English and in Chinese. */
    private class Shared(val key: String, val english: String, val said: String, val chinese: String)

    private val kotlinNames = mapOf(
        "WELCOME_LEAD" to Shared(Sessions.welcomeLead,
            "Orbit gives a coding agent a computer and a task, and keeps the conversation and its results here — on the web and on your phone.",
            WelcomeCopy.WELCOME_LEAD, zh.lead),
        "WELCOME_COMPUTER" to Shared(Sessions.welcomeComputer, "A computer to work on", WelcomeCopy.WELCOME_COMPUTER, zh.computer),
        "WELCOME_COMPUTER_OWN" to Shared(Sessions.welcomeComputerOwn,
            "Connect the computer you want the agent to work on. If Claude Code, Codex, or Kimi is on it, paste this there and it does the setup:",
            WelcomeCopy.WELCOME_COMPUTER_OWN, zh.computerOwn),
        "WELCOME_COPY_PROMPT" to Shared(Sessions.welcomeCopyPrompt, "Copy prompt", WelcomeCopy.WELCOME_COPY_PROMPT, zh.copyPrompt),
        "WELCOME_RUN_YOURSELF" to Shared(Sessions.welcomeRunYourself, "Or run this there yourself:", WelcomeCopy.WELCOME_RUN_YOURSELF, zh.runYourself),
        "WELCOME_WAITING_CONNECT" to Shared(Sessions.welcomeWaitingConnect,
            "Waiting for it to connect… approve it in the browser tab that opens, and this page moves on by itself.",
            WelcomeCopy.WELCOME_WAITING_CONNECT, zh.waitingConnect),
        "WELCOME_NO_BROWSER" to Shared(Sessions.welcomeNoBrowser, "No browser on that machine? Enter its code", WelcomeCopy.WELCOME_NO_BROWSER, zh.noBrowser),
        "WELCOME_HAVING_TROUBLE" to Shared(Sessions.welcomeHavingTrouble, "Having trouble?", WelcomeCopy.WELCOME_HAVING_TROUBLE, zh.havingTrouble),
        "WELCOME_MODEL" to Shared(Sessions.welcomeModel, "A model to think with", WelcomeCopy.WELCOME_MODEL, zh.model),
        "WELCOME_MODEL_HELP" to Shared(Sessions.welcomeModelHelp,
            "Sign in with your Claude or ChatGPT subscription, or use an API key. The sign-in stays on that computer.",
            WelcomeCopy.WELCOME_MODEL_HELP, zh.modelHelp),
        "WELCOME_AFTER_STEP_ONE" to Shared(Sessions.welcomeAfterStepOne, "Opens after step 1", WelcomeCopy.WELCOME_AFTER_STEP_ONE, zh.afterStepOne),
        "WELCOME_FIRST" to Shared(Sessions.welcomeFirst, "Your first message", WelcomeCopy.WELCOME_FIRST, zh.first),
        "WELCOME_FIRST_HELP" to Shared(Sessions.welcomeFirstHelp, "Pick one to try, or write your own below.", WelcomeCopy.WELCOME_FIRST_HELP, zh.firstHelp),
        "WELCOME_PLACEHOLDER" to Shared(Sessions.welcomePlaceholder, "Describe a task for the agent…", WelcomeCopy.WELCOME_PLACEHOLDER, zh.placeholder),
    )

    @Test fun everyConstantIsTheWebsKeyOfTheSameName() {
        assertEquals("every web constant is listed here", webConstants, kotlinNames.mapValues { it.value.key })
        for ((name, word) in kotlinNames) {
            assertTrue("$name is not drawn from ${word.key}", kotlinSource.contains("l10n.t(${word.key.replaceFirstChar(Char::uppercase)})"))
            assertEquals(name, word.english, word.said)
            assertEquals(name, zh.l10n.t(word.key), word.chinese)
            assertNotEquals("$name has no Chinese", word.english, word.chinese)
        }
    }

    @Test fun theExamplesAreTheWebsInOrder() {
        val block = Regex("""WELCOME_EXAMPLES = \[(.*?)] as const""", RegexOption.DOT_MATCHES_ALL).find(webSource)
        assertNotNull("WELCOME_EXAMPLES changed shape in welcomeCopy.ts", block)
        val keys = Regex("""englishT\('([^'\n]*)'\)""").findAll(block!!.groupValues[1]).map { it.groupValues[1] }.toList()
        assertEquals(keys.map { zh.l10n.t(it) }, zh.examples)
        assertEquals(listOf("Build a one-page site that shows today’s weather for a city",
            "Read github.com/owner/repo and explain how it is put together",
            "Write a script that renames my photos by the date they were taken"), WelcomeCopy.WELCOME_EXAMPLES)
        assertEquals(keys.map { ENGLISH.t(it) }, WelcomeCopy.WELCOME_EXAMPLES)
    }

    @Test fun theTemplatesMatchTheWeb() {
        assertTrue("welcomeTitle changed in welcomeCopy.ts",
            webSource.contains("return first ? t('${Sessions.welcomeTitleNamed}', { name: first }) : t('${Sessions.welcomeTitle}');"))
        assertTrue("welcomeTitle takes another word", webSource.contains("(name ?? '').trim().split(/\\s+/)[0]"))
        assertEquals("Welcome to Orbit, Mia", WelcomeCopy.welcomeTitle("Mia Chen"))
        assertEquals("Welcome to Orbit, Mia", WelcomeCopy.welcomeTitle("  Mia  "))
        assertEquals("Welcome to Orbit", WelcomeCopy.welcomeTitle(""))
        assertEquals("Welcome to Orbit", WelcomeCopy.welcomeTitle(null))
        assertEquals(zh.l10n.t(Sessions.welcomeTitleNamed, mapOf("name" to "Mia")), zh.title("Mia Chen"))
        assertEquals(zh.l10n.t(Sessions.welcomeTitle), zh.title(null))
    }

    /** The agent reads it, so it is in English whatever language the card is in. */
    @Test fun theAgentPromptIsTheWebsTemplate() {
        assertTrue("welcomeAgentPrompt changed in welcomeCopy.ts",
            webSource.contains("`Add this machine to my Orbit at \${origin}. Follow \${origin}/runner-setup.md and tell me when it needs my approval.`"))
        assertEquals(
            "Add this machine to my Orbit at https://orbit.example.com. Follow https://orbit.example.com/runner-setup.md and tell me when it needs my approval.",
            WelcomeCopy.welcomeAgentPrompt("https://orbit.example.com"),
        )
    }

    @Test fun bothFilesDeclareTheSameNames() {
        val web = Regex("""export const (\w+)""").findAll(webSource).map { it.groupValues[1] }.toSet()
        val kotlin = Regex("""^    (?:const val|val|fun) (\w+)""", RegexOption.MULTILINE).findAll(kotlinSource).map { it.groupValues[1] }.toSet()
        assertEquals(web, kotlin)
    }

    /** The welcome card's sign-in says what the web's RunnerSignIn says: its key button, its hint, and "Sign in to <engine>". */
    @Test fun theSignInWordsAreTheWebRunnerSignIns() {
        val web = File(root, "src/web/src/components/RunnerSignIn.tsx").readText()
        fun says(key: String, words: String) = web.contains(words) || web.contains("'$key'")
        assertTrue("Use an API key instead moved in RunnerSignIn.tsx", says(Sessions.welcomeUseApiKey, WelcomeSignInCopy.USE_API_KEY_INSTEAD))
        assertTrue("the key hint moved in RunnerSignIn.tsx", says(Sessions.welcomeKeyHint, WelcomeSignInCopy.KEY_HINT))
        assertTrue("Sign in to <engine> moved in RunnerSignIn.tsx",
            web.contains("t('${Sessions.composerSignInTo}', { account: ENGINE_NAME[engine] })"))
        // The shared sign-in card this one draws says it with the same key.
        val card = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/management/RunnerScreens.kt").readText()
        assertTrue("the shared sign-in card lost Sign in to <engine>",
            card.contains("l10n.t(Sessions.composerSignInTo, mapOf(\"account\" to cli))"))
        assertEquals("Sign in to Claude Code", OrbitL10n(UiLanguage.EN).t(Sessions.composerSignInTo, mapOf("account" to "Claude Code")))
        assertEquals("登录 Claude Code", OrbitL10n(UiLanguage.ZH_HANS).t(Sessions.composerSignInTo, mapOf("account" to "Claude Code")))
    }

    private companion object {
        const val WEB = "src/web/src/lib/welcomeCopy.ts"
        const val KOTLIN = "src/android/app/src/main/kotlin/io/orbitd/android/composer/WelcomeCopy.kt"
    }
}
