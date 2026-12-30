package io.orbitd.android.composer

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.*

/**
 * Orbit's own models (docs/orbit-models-design.md §3, board docs/mocks/orbit-models; web `lib/orbitModels.ts`): what a person with no
 * model of their own starts on. The amounts, the model's name and the stop codes are @orbit/shared's `orbitModels.ts`
 * (OrbitModelsTest).
 */
internal object OrbitModels {
    const val PROVIDER = "orbit-models"
    const val FREE_USE = "$0.50"
    const val CREDIT_DAYS = 30
    /** The names of the models by their ids, for a session whose catalogue is not read yet. */
    val LABELS = mapOf("deepseek-flash" to "DeepSeek V4.1 Flash")

    /** `orbitModels` of `GET /free-model-trial`: what a new session starts on, or null for anyone it is not offered to. */
    fun start(answer: JsonElement?): OrbitStart? {
        val offer = (answer as? JsonObject)?.get("orbitModels") as? JsonObject ?: return null
        val models = offer.objects("models").filter { it.text("value") != null }
        val first = models.firstOrNull { it.text("value") == offer.text("defaultModel") } ?: models.firstOrNull()
        if (offer.flag("eligible") != true || first == null) return null
        return OrbitStart(models, first.text("value")!!, offer.flag("accepted") == true)
    }

    fun label(model: String, fallback: String, l10n: OrbitL10n) = l10n.t(Sessions.orbitModelLabel, mapOf("model" to (LABELS[model] ?: fallback)))

    /** A model's price for a million tokens, or null for one with none. */
    fun price(model: String, l10n: OrbitL10n): String? =
        if (model == "deepseek-flash") l10n.t(Sessions.orbitModelPrice, mapOf("input" to "$0.15", "cached" to "$0.003", "output" to "$0.60")) else null

    /** Why Orbit's models stopped a turn, by the code the server puts on its failure: the card's title and body. */
    private val STOPS = mapOf(
        "ORBIT_MODELS_CREDIT_USED_UP" to (Sessions.orbitStopFinishedTitle to Sessions.orbitStopFinishedBody),
        "ORBIT_MODELS_CREDIT_ENDED" to (Sessions.orbitStopEndedTitle to Sessions.orbitStopEndedBody),
        "ORBIT_MODELS_CREDIT_NONE" to (Sessions.orbitStopNoneTitle to Sessions.orbitStopNoneBody),
        "ORBIT_MODELS_CREDIT_HELD" to (Sessions.orbitStopHeldTitle to Sessions.orbitStopHeldBody),
        "ORBIT_MODELS_FREE_DAILY_LIMIT" to (Sessions.orbitStopDailyTitle to Sessions.orbitStopDailyBody),
    )
    val STOP_CODES get() = STOPS.keys
    fun isStop(code: String?) = code in STOPS
    fun stopWords(code: String, l10n: OrbitL10n): Pair<String, String> = STOPS.getValue(code).let { (title, body) ->
        l10n.t(title) to if (body == Sessions.orbitStopEndedBody) l10n.t(body, mapOf("days" to CREDIT_DAYS.toString())) else l10n.t(body)
    }

    /** [values] with nothing in them that belongs to another credential: a message that waits under the offer names none yet. */
    fun unnamed(values: JsonObject) = JsonObject(values.filterKeys { it !in setOf("engine", "provider", "model", "effort", "fastMode") && !it.endsWith("Account") })
}

/** Orbit's models as a new session starts on them. [accepted]: the free credit is accepted, so nothing is left to ask. */
data class OrbitStart(val models: List<JsonObject>, val defaultModel: String, val accepted: Boolean) {
    val label get() = models.first { it.text("value") == defaultModel }.let { it.text("label") ?: defaultModel }

    /** [values] — a draft's detail, or a create's body — on Orbit's models: the one of them it names, else the default. */
    fun over(values: JsonObject) = JsonObject(OrbitModels.unnamed(values) + mapOf(
        "engine" to JsonPrimitive(ProviderEngines.OPENCODE), "provider" to JsonPrimitive(OrbitModels.PROVIDER),
        "model" to JsonPrimitive(values.text("model")?.takeIf { id -> models.any { it.text("value") == id } } ?: defaultModel)))

    /** These models as `GET /providers` lists them once the credit is accepted. */
    val row get() = buildJsonObject {
        put("slug", OrbitModels.PROVIDER); put("label", "Orbit"); put("runtime", ProviderEngines.OPENCODE)
        putJsonArray("engines") { add(ProviderEngines.OPENCODE) }
        put("models", JsonArray(models)); put("defaultModel", defaultModel); put("runsOnOpenCode", true)
    }
}

/** What this draft starts on: Orbit's models, unless another provider was picked for it. A held message keeps the offer it waits on. */
internal val ComposerState.orbitStart: OrbitStart?
    get() = orbit?.takeIf { draft.held || draft.resumeConfig.text("provider").let { it == null || it == OrbitModels.PROVIDER } }

/** The state its page draws: Orbit's models among the providers while they are offered, before `GET /providers` lists them. */
internal fun ComposerState.withOrbitModels(): ComposerState {
    val catalog = catalog ?: return this
    val row = orbit?.row?.takeIf { catalog.row(OrbitModels.PROVIDER) == null } ?: return this
    return copy(catalog = catalog.copy(providers = catalog.providers + row))
}
