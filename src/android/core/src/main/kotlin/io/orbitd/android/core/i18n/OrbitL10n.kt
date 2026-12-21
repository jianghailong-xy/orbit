package io.orbitd.android.core.i18n

import io.orbitd.android.core.i18n.generated.message
import io.orbitd.android.core.i18n.generated.uiLanguageNativeName
import java.util.Locale
import kotlin.math.abs

enum class UiLanguage(val tag: String) {
    EN("en"), ZH_HANS("zh-Hans");

    val nativeName: String get() = uiLanguageNativeName(this)
}

enum class UiLanguagePreference(val tag: String) {
    SYSTEM("system"), EN("en"), ZH_HANS("zh-Hans");

    val displayName: String get() = when (this) {
        SYSTEM -> "System"
        EN -> UiLanguage.EN.nativeName
        ZH_HANS -> UiLanguage.ZH_HANS.nativeName
    }

    companion object {
        const val PREFERENCES_CHANGED_EVENT = "preferences.changed"

        fun fromStored(raw: String?): UiLanguagePreference =
            entries.firstOrNull { it.tag == raw } ?: SYSTEM
    }
}

fun matchUiLanguage(candidates: List<String>): UiLanguage {
    for (candidate in candidates) {
        val tag = candidate.lowercase(Locale.ROOT)
        fun matches(prefix: String) = tag == prefix || tag.startsWith("$prefix-")
        if (listOf("en", "zh-hant", "zh-tw", "zh-hk", "zh-mo").any(::matches)) return UiLanguage.EN
        if (tag == "zh" || listOf("zh-hans", "zh-cn", "zh-sg").any(::matches)) return UiLanguage.ZH_HANS
    }
    return UiLanguage.EN
}

internal sealed interface Node {
    data class Text(val value: String) : Node
    data class Arg(val name: String) : Node
    data class Plural(val name: String, val branches: Map<String, List<Node>>) : Node
    data class Tag(val index: Int, val children: List<Node>) : Node
}

sealed interface Segment {
    data class Text(val value: String) : Segment
    data class Tag(val index: Int, val children: List<Segment>) : Segment

    fun plainText(): String = when (this) {
        is Text -> value
        is Tag -> children.joinToString("") { it.plainText() }
    }
}

class OrbitL10n(val language: UiLanguage) {
    fun segments(key: String, params: Map<String, Any> = emptyMap()): List<Segment> =
        format(requireNotNull(message(key, language)) { "Unknown message key: $key" }, params)

    fun t(key: String, params: Map<String, Any> = emptyMap()): String =
        segments(key, params).joinToString("") { it.plainText() }

    private fun format(nodes: List<Node>, params: Map<String, Any>): List<Segment> =
        nodes.flatMap { node ->
            when (node) {
                is Node.Text -> listOf(Segment.Text(node.value))
                is Node.Arg -> listOf(Segment.Text(requireNotNull(params[node.name]) { "Missing message argument: ${node.name}" }.toString()))
                is Node.Tag -> listOf(Segment.Tag(node.index, format(node.children, params)))
                is Node.Plural -> {
                    val count = (params[node.name] as? Number)?.toDouble()
                    require(count != null && count.isFinite()) { "Invalid plural count: ${node.name}" }
                    val category = if (language == UiLanguage.EN && abs(count) == 1.0) "one" else "other"
                    val exact = if (count == 0.0) node.branches["=0"] else null
                    format(exact ?: node.branches[category] ?: node.branches.getValue("other"), params)
                }
            }
        }
}
