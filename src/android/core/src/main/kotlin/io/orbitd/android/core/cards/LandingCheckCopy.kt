package io.orbitd.android.core.cards

import kotlinx.serialization.json.*

/** Approved web copy, mirrored by the native clients. */
object LandingCheckCopy {
    const val label = "Landing check"
    const val confirmTitle = "Change project integration settings?"
    const val confirmAction = "Confirm"
    const val applies = "Applies to the next claimed landing job."
    const val waiting = "Waiting for baseline fix"
    const val resumes = "Landings resume automatically when this open item is resolved."
    const val baselineBody = "The project branch with the latest main fails its checks without this task."
    const val held = "Landings on hold"
    const val upstream = "Upstream"
    const val tip = "Project tip"
    const val baseline = "Combined baseline"
    const val viewHeld = "View held tasks"
    fun attribution(passed: Boolean) = "Checked the project branch with main, without this task · " + if (passed) "passes" else "also fails"
    fun title(branch: String) = "Baseline checks failing on $branch"
}

object IntegrationCheckProposal {
    fun value(input: JsonObject, key: String, after: Boolean): JsonElement? =
        if (after && input.containsKey(key)) input[key] else input["current" + key.replaceFirstChar { it.uppercase() }]
    fun command(input: JsonObject, layer: String, after: Boolean): String =
        (value(input, layer + "CheckCommand", after) as? JsonPrimitive)?.contentOrNull ?: "no check configured"
    fun timeout(input: JsonObject, layer: String, after: Boolean): String? =
        (value(input, layer + "CheckTimeoutSeconds", after) as? JsonPrimitive)?.intOrNull?.let { "$it seconds" }
}
