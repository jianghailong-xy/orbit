package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.*

/** Approved web copy (`landingCheckCopy`), mirrored by the native clients: [LandingCheckWords] in the reader's language,
 * [LandingCheckCopy] in English. */
open class LandingCheckWords(val l10n: OrbitL10n) {
    val label get() = l10n.t(Projects.landingCheckLabel)
    val confirmTitle get() = l10n.t(Projects.landingCheckConfirmTitle)
    val confirmAction get() = l10n.t(Common.confirm)
    val applies get() = l10n.t(Projects.landingCheckApplies)
    val waiting get() = l10n.t(Projects.landingCheckWaiting)
    val resumes get() = l10n.t(Projects.landingCheckResumes)
    val baselineBody get() = l10n.t(Projects.landingCheckBaselineBody)
    val held get() = l10n.t(Projects.landingCheckHeld)
    val upstream get() = l10n.t(Projects.landingCheckUpstream)
    val tip get() = l10n.t(Projects.landingCheckTip)
    val baseline get() = l10n.t(Projects.landingCheckBaseline)
    val viewHeld get() = l10n.t(Projects.landingCheckViewHeld)
    fun attribution(passed: Boolean) = l10n.t(if (passed) Projects.landingBaselinePasses else Projects.landingBaselineAlsoFails)
    fun title(branch: String) = l10n.t(Projects.landingBaselineTitle, mapOf("branch" to branch))
}

object LandingCheckCopy : LandingCheckWords(OrbitL10n(UiLanguage.EN))

object IntegrationCheckProposal {
    fun value(input: JsonObject, key: String, after: Boolean): JsonElement? =
        if (after && input.containsKey(key)) input[key] else input["current" + key.replaceFirstChar { it.uppercase() }]
    fun command(input: JsonObject, layer: String, after: Boolean, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
        (value(input, layer + "CheckCommand", after) as? JsonPrimitive)?.contentOrNull ?: l10n.t(Sessions.approvalMergeCheckNone)
    fun timeout(input: JsonObject, layer: String, after: Boolean, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? =
        (value(input, layer + "CheckTimeoutSeconds", after) as? JsonPrimitive)?.intOrNull?.let { l10n.t(Sessions.approvalMergeCheckSeconds, mapOf("count" to it)) }
}
