package io.orbitd.android.management

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.cards.SettingsFromConversation
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import kotlinx.serialization.json.JsonObject

/**
 * A runner the account's Beta updates holds back from a newer beta (`betaHeld: { latest }`, docs/runner-beta-updates-design.md,
 * board part-2 ② and ③): one line in its Update card's place and a button to the Beta updates row; no Update Now and no update dot.
 * A self-managed runner's hold comes on GET /runners, Orbit Cloud's on its managed status. The words are the web's
 * runnerBetaHeldTitle and RUNNER_BETA_HELD_ACTION (runnerCopy.ts).
 */
internal object RunnerBetaHeld {
    private val en = OrbitL10n(UiLanguage.EN)
    fun action(l10n: OrbitL10n = en) = l10n.t(Settings.runnerBetaHeldAction)
    val ACTION get() = action()
    fun title(latest: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerBetaHeldTitle, mapOf("latest" to latest))

    /** A self-managed runner's hold, from its GET /runners row; null when it is not held. */
    fun latest(runner: JsonObject): String? = runner.obj("betaHeld")?.str("latest")?.takeIf { it.isNotEmpty() }

    /** Settings › General at the Beta updates row, as an `orbit-settings:acceptBetaUpdates` link opens it. */
    fun route() = OrbitRoute(Destination.SETTINGS, SettingsFromConversation.GENERAL_PAGE, recordId = "acceptBetaUpdates")
}

/** The held line in the Update card's place, in the amber of a card that holds a release back. */
@Composable
internal fun BetaHeldCardView(latest: String, open: (OrbitRoute) -> Unit) {
    Surface(Modifier.fillMaxWidth().padding(top = 16.dp).testTag("runner-beta-held-card"), shape = RoundedCornerShape(12.dp),
        color = Ink.amber.copy(alpha = 0.08f), border = BorderStroke(1.dp, Ink.amber.copy(alpha = 0.3f))) {
        val l10n = LocalOrbitL10n.current
        Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(RunnerBetaHeld.title(latest, l10n), Modifier.testTag("runner-beta-held:title"))
            OutlinedButton({ open(RunnerBetaHeld.route()) }, Modifier.testTag("runner-beta-held:open")) { Text(RunnerBetaHeld.action(l10n)) }
        }
    }
}
