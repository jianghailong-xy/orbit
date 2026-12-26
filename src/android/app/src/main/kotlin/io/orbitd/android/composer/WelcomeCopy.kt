package io.orbitd.android.composer

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions

/**
 * Every sentence of a new account's welcome card (docs/mocks/new-user-onboarding, board 02): on the managed runner's draft, on a bare
 * machine's setup card and on the home of an account with no machine. The words are the catalog's `sessions.welcome*`, which the web's
 * `src/web/src/lib/welcomeCopy.ts` draws too: [Words] in the reader's language, and under the web's names in English.
 * `WelcomeCopyParityTest` holds each one to that file.
 */
object WelcomeCopy {
    class Words(val l10n: OrbitL10n) {
        /** The first word of the account's name: "Welcome to Orbit, Mia". Without a name, no comma. */
        fun title(name: String?): String {
            val first = name.orEmpty().trim().split(Regex("\\s+")).first()
            return if (first.isNotEmpty()) l10n.t(Sessions.welcomeTitleNamed, mapOf("name" to first)) else l10n.t(Sessions.welcomeTitle)
        }
        val lead get() = l10n.t(Sessions.welcomeLead)
        val computer get() = l10n.t(Sessions.welcomeComputer)
        val computerOwn get() = l10n.t(Sessions.welcomeComputerOwn)
        val copyPrompt get() = l10n.t(Sessions.welcomeCopyPrompt)
        val runYourself get() = l10n.t(Sessions.welcomeRunYourself)
        val waitingConnect get() = l10n.t(Sessions.welcomeWaitingConnect)
        val noBrowser get() = l10n.t(Sessions.welcomeNoBrowser)
        val havingTrouble get() = l10n.t(Sessions.welcomeHavingTrouble)
        val model get() = l10n.t(Sessions.welcomeModel)
        val modelHelp get() = l10n.t(Sessions.welcomeModelHelp)
        val afterStepOne get() = l10n.t(Sessions.welcomeAfterStepOne)
        val first get() = l10n.t(Sessions.welcomeFirst)
        val firstHelp get() = l10n.t(Sessions.welcomeFirstHelp)
        /** Each one finishes in an empty folder within minutes. Picking one only fills the composer. */
        val examples get() = listOf(Sessions.welcomeExampleWeather, Sessions.welcomeExampleRepo, Sessions.welcomeExamplePhotos).map { l10n.t(it) }
        val placeholder get() = l10n.t(Sessions.welcomePlaceholder)
    }
    private val en = Words(ENGLISH)

    fun welcomeTitle(name: String?): String = en.title(name)
    val WELCOME_LEAD get() = en.lead

    val WELCOME_COMPUTER get() = en.computer
    // Step 1's two ways in (docs/mocks/add-runner-with-agent, welcome-card): the agent on that computer first, the command under it.
    val WELCOME_COMPUTER_OWN get() = en.computerOwn
    /** The sentence to paste into that computer's agent; [origin] is the server's, as the install command's. It is the agent's to read,
     * so it stays English whatever language the card is in. */
    fun welcomeAgentPrompt(origin: String): String =
        "Add this machine to my Orbit at $origin. Follow $origin/runner-setup.md and tell me when it needs my approval."
    val WELCOME_COPY_PROMPT get() = en.copyPrompt
    val WELCOME_RUN_YOURSELF get() = en.runYourself
    val WELCOME_WAITING_CONNECT get() = en.waitingConnect
    val WELCOME_NO_BROWSER get() = en.noBrowser
    val WELCOME_HAVING_TROUBLE get() = en.havingTrouble

    val WELCOME_MODEL get() = en.model
    val WELCOME_MODEL_HELP get() = en.modelHelp
    val WELCOME_AFTER_STEP_ONE get() = en.afterStepOne

    val WELCOME_FIRST get() = en.first
    val WELCOME_FIRST_HELP get() = en.firstHelp
    val WELCOME_EXAMPLES get() = en.examples

    /** The managed draft's foot: a first session can't start yet, can start and wait, or starts now. */

    val WELCOME_PLACEHOLDER get() = en.placeholder
}
