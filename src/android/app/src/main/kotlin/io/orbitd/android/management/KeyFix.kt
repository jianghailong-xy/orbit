package io.orbitd.android.management

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.orbitd.android.composer.CursorRuntime
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import java.net.URI
import kotlinx.serialization.json.JsonObject

/**
 * Fix with an agent on a key whose connection test failed (docs/mocks/provider-connect-fix-with-agent; OrbitKit `KeyFix`): the
 * panel's words, the message a New Session opens with, and the hand-off that carries it there.
 *
 * The message holds what an agent can act on and nothing secret: the key's name and slug (an agent changes a key by slug, and a key
 * saved turned off is in no provider list it reads), what kind of key it is, the protocol, the endpoint, the model tested and the
 * error. Never the key — and since an error body or an endpoint can echo a credential back, both are scrubbed before they are put
 * in. Mirrors web's `lib/keyFixPrompt.ts` and the panel on its `ProviderConnectPage`.
 */
internal object KeyFix {
    private val en = OrbitL10n(UiLanguage.EN)

    // The failure panel (board ②): one way forward, and saving without it as a link.
    fun testFailed(l10n: OrbitL10n = en) = l10n.t(Settings.providersTestFailed)
    fun fixWithAgent(l10n: OrbitL10n = en) = l10n.t(Settings.providersFixWithAgent)
    fun saveAnyway(l10n: OrbitL10n = en) = l10n.t(Settings.providersSaveAnyway)
    fun help(l10n: OrbitL10n = en) = l10n.t(Settings.providersFixWithAgentHelp)
    fun testing(l10n: OrbitL10n = en) = l10n.t(Settings.providersTestingConnection)
    /** A key that is off (board ⑤): tested with the key it holds, and turned on only if that passes. */
    fun testAndEnable(l10n: OrbitL10n = en) = l10n.t(Settings.providersTestAndEnable)
    fun useIt(l10n: OrbitL10n = en) = l10n.t(Settings.keyFixUseIt)
    fun dismiss(l10n: OrbitL10n = en) = l10n.t(Common.dismiss)

    val TEST_FAILED get() = testFailed()
    val FIX_WITH_AGENT get() = fixWithAgent()
    val SAVE_ANYWAY get() = saveAnyway()
    val HELP get() = help()
    val TESTING get() = testing()
    val TEST_AND_ENABLE get() = testAndEnable()

    // The New Session that already holds a draft (board ④): the message waits above the composer.
    fun ready(label: String, l10n: OrbitL10n = en) = l10n.t(Settings.keyFixReady, mapOf("label" to label))
    val USE_IT get() = useIt()
    val DISMISS get() = dismiss()

    /** What the message says about a key. [kind] is `custom endpoint` or the vendor's key ("DeepSeek key"); [model] the one the test
     * asked with, when there was one; [savedOff] whether pressing the button saved the key turned off. */
    data class Facts(val label: String, val slug: String, val kind: String, val runtime: String, val baseUrl: String,
        val model: String?, val error: String, val savedOff: Boolean)

    /** The protocol a key's endpoint speaks, named for a person rather than by the engine that speaks it. */
    private val protocols = mapOf(
        "claude" to "Anthropic Messages protocol", "codex" to "OpenAI Responses protocol", "kimi" to "Moonshot protocol",
        "antigravity" to "Gemini protocol", "grok" to "xAI protocol", "cursor" to "Cursor protocol",
    )

    /** Each vendor by the company's own name, as web's `vendorName(vendorOf(preset))` says it. */
    private val vendors = mapOf(
        "anthropic" to "Anthropic", "openai" to "OpenAI", "gemini" to "Google Gemini", "deepseek" to "DeepSeek",
        "deepseek-harness" to "DeepSeek", "moonshot" to "Moonshot (Kimi)", "xai" to "xAI", CursorRuntime.KEY_PRESET to "Cursor",
        "glm" to "Z.AI (GLM)", "minimax" to "MiniMax", "qwen" to "Qwen", "qwen-coding-plan" to "Qwen",
    )

    /** What kind of key it is: its vendor's ("DeepSeek key"), or a custom endpoint. */
    fun kind(presetSlug: String?): String =
        if (presetSlug.isNullOrEmpty()) "custom endpoint" else "${vendors[presetSlug] ?: presetSlug} key"

    /** The model a test of [key] asks with — the one a session would get by default — unless the form picked another ([picked]).
     * Empty when the key lists none. */
    fun probeModel(key: JsonObject, picked: String? = null): String =
        (listOf(picked, key.str("defaultModel")) + key.list("models").map { it.str("value") })
            .firstNotNullOfOrNull { it?.trim()?.takeIf(String::isNotEmpty) }.orEmpty()

    private const val REDACTED = "[redacted]"

    /** An endpoint without what a credential could ride in: user info, query string and fragment. */
    fun scrubEndpoint(url: String): String {
        val trimmed = url.trim()
        val parsed = runCatching { URI(trimmed) }.getOrNull()
        if (parsed?.scheme == null || parsed.host == null) return scrubText(trimmed)
        return runCatching { URI(parsed.scheme, null, parsed.host, parsed.port, parsed.path, null, null).toString() }
            .getOrElse { return scrubText(trimmed) }.removeSuffix("/")
    }

    private val bearer = Regex("""\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+""", RegexOption.IGNORE_CASE)
    private val assigned = Regex("""\b(api[_-]?key|key|token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"'&,;]+""",
        RegexOption.IGNORE_CASE)
    private val prefixed = Regex("""\b(sk|pk|rk|ak)[-_][A-Za-z0-9_-]{8,}""")
    private val opaque = Regex("""\b[A-Za-z0-9_-]{32,}\b""")

    /** Text with anything shaped like a credential taken out: the key itself, bearer tokens, `sk-…`-style keys, `key=`/`token=`
     * values and long opaque strings. */
    fun scrubText(text: String, secrets: List<String> = emptyList()): String {
        var out = text
        for (secret in secrets) {
            val s = secret.trim()
            if (s.length >= 6) out = out.replace(s, REDACTED)
        }
        out = bearer.replace(out, "$1 $REDACTED")
        out = assigned.replace(out, "$1$2$REDACTED")
        out = prefixed.replace(out, REDACTED)
        return opaque.replace(out, REDACTED)
    }

    /** The New Session's first message (board ③). */
    fun prompt(facts: Facts, secrets: List<String> = emptyList()): String {
        val protocol = protocols[facts.runtime] ?: "${facts.runtime} protocol"
        val tested = facts.model?.takeIf { it.isNotEmpty() }?.let { " with model $it" }.orEmpty()
        return listOf(
            "The API key “${facts.label}” (slug ${facts.slug}, ${facts.kind}, $protocol, base URL ${scrubEndpoint(facts.baseUrl)})",
            "failed its connection test$tested: ${scrubText(facts.error, secrets)}.",
            if (facts.savedOff) "It is saved as disabled." else "",
            "Find out why and fix its settings with provider_update (endpoint, protocol or models).",
            "You cannot see the key itself: if the key is what's wrong, tell me instead.",
        ).filter { it.isNotEmpty() }.joinToString(" ")
    }
}

/** The hand-off from a key's form to a New Session (board ④; OrbitKit `KeyFixHandoff`). */
internal data class KeyFixHandoff(val label: String, val text: String)

/** The one hand-off waiting (iOS `AppModel.keyFixHandoff`, web's sessionStorage `orbit.keyFix`): held until a New Session takes it —
 * filling an empty draft once, or waiting above one already typed to be used or dismissed. */
internal object KeyFixHandoffs {
    var pending by mutableStateOf<KeyFixHandoff?>(null)
}
