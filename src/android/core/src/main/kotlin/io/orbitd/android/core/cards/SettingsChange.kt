package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguagePreference
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.translation.Translation
import java.time.Instant
import kotlinx.serialization.json.*

/*
 * Settings from a conversation, on Android (docs/settings-from-conversation-design.md §8): the words of a SETTINGS_CHANGE card, of an
 * `orbit-settings:` link row and of a changed Settings row, and the rules with no view in them — where a setting is in Settings and
 * how a value reads there. iOS `SettingsFromConversation.swift`; web `lib/settingsChange.ts`, `SettingsChangeCard.tsx`,
 * `SettingsLinkCard.tsx`, `settings/SettingChangedLine.tsx`.
 */
object SettingsChangeCopy {
    fun heading(count: Int, l10n: OrbitL10n = englishWords) = l10n.t(Sessions.approvalSettingsHeading, mapOf("count" to count))
    val newSessionsOnly: String get() = englishWords.t(Sessions.approvalSettingsNewSessionsOnly)
    fun agentSays(why: String, l10n: OrbitL10n = englishWords) = l10n.t(Sessions.approvalSettingsAgentSays, mapOf("why" to why))
    val foot: String get() = englishWords.t(Sessions.approvalSettingsFoot)
    val save: String get() = englishWords.t(Sessions.approvalSaveChanges)
    val chat: String get() = englishWords.t(Sessions.approvalChatEmoji)
    val declinePlaceholder: String get() = englishWords.t(Sessions.approvalSettingsDeclinePlaceholder)
    val decline: String get() = englishWords.t(Sessions.ownerRequestDecline)
    val keep: String get() = englishWords.t(Sessions.ownerRequestKeepIt)
    fun changed(count: Int, l10n: OrbitL10n = englishWords) = l10n.t(Sessions.approvalSettingsChanged, mapOf("count" to count))
    val undo: String get() = englishWords.t(Common.undo)
    val undone: String get() = englishWords.t(Sessions.approvalSettingsUndone)
    val declined: String get() = englishWords.t(Sessions.ownerRequestDeclined)
    val stale: String get() = englishWords.t(Sessions.approvalSettingsStale)
    val openInSettings: String get() = englishWords.t(Sessions.approvalSettingsOpen)
    val turnedOn: String get() = englishWords.t(Sessions.approvalSettingsTurnedOn)
    val turnedOff: String get() = englishWords.t(Sessions.approvalSettingsTurnedOff)
    val setFrom: String get() = englishWords.t(Sessions.approvalSettingsSetFrom)
    val aConversation: String get() = englishWords.t(Sessions.approvalSettingsAConversation)
    val untitledConversation: String get() = englishWords.t(Sessions.approvalSettingsUntitled)
}

/** One change on a card, as the request's payload holds it (`{changes: [{key, from, to, tier}]}`). */
data class SettingsChangeEntry(val key: String, val from: JsonElement, val to: JsonElement, val tier: Int)

/** One setting's mark from `GET /users/me` (design §5.3): the conversation it was changed from, when, and what it was. */
data class SettingChangedBy(val sessionId: String, val requestId: String, val at: String, val from: JsonElement?, val sessionTitle: String?)

/** A Settings row, found by its link name or by the preference key it writes. [page] is the Settings page's route id that holds the
 * row; null for a row on Settings' own list (Theme). [webPage] and [section] name it on the web, for `Settings › General › Translation`. */
data class SettingPlace(val key: String, val titleKey: String, val page: String?, val webPageKey: String, val sectionKey: String?) {
    val title: String get() = englishWords.t(titleKey)
    val webPage: String get() = englishWords.t(webPageKey)
    val section: String? get() = sectionKey?.let { englishWords.t(it) }
}

object SettingsFromConversation {
    private fun row(key: String, titleKey: String, page: String?, webPageKey: String, sectionKey: String?) =
        key to SettingPlace(key, titleKey, page, webPageKey, sectionKey)

    private val rows: Map<String, SettingPlace> = mapOf(
        row("theme", Settings.theme, APPEARANCE_PAGE, Settings.appearance, null),
        row("uiLanguage", Settings.language, APPEARANCE_PAGE, Settings.appearance, null),
        row("translationEnabled", Settings.translateConversations, GENERAL_PAGE, Settings.pageGeneral, Settings.sectionTranslation),
        row("translationLanguage", Settings.yourLanguage, GENERAL_PAGE, Settings.pageGeneral, Settings.sectionTranslation),
        row("translationAgentLanguage", Settings.agentsWorkIn, GENERAL_PAGE, Settings.pageGeneral, Settings.sectionTranslation),
        row("translationBilingual", Settings.showBothLanguages, GENERAL_PAGE, Settings.pageGeneral, Settings.sectionTranslation),
        row("notifySessionFinished", Settings.notifySessionFinished, NOTIFICATIONS_PAGE, Settings.pageNotifications, null),
        row("notifyAgentMessage", Settings.notifyAgentMessage, NOTIFICATIONS_PAGE, Settings.pageNotifications, null),
        row("recaps", Settings.sessionRecaps, GENERAL_PAGE, Settings.pageGeneral, Settings.sectionNewSessions),
        row("promptSuggestions", Settings.suggestedReplies, GENERAL_PAGE, Settings.pageGeneral, Settings.sectionNewSessions),
        row("promptOptimizer", Settings.promptOptimizer, GENERAL_PAGE, Settings.pageGeneral, Settings.sectionNewSessions),
        // Providers → Model routing, beside the model tiers they route by: the web's page names no section.
        row("acceptBetaUpdates", Settings.betaUpdates, GENERAL_PAGE, Settings.pageGeneral, Settings.updates),
        row("modelRouting", Settings.routeByTier, MODEL_ROUTING_PAGE, Settings.pageModelRouting, null),
        row("optimizeFor", Settings.optimizeFor, MODEL_ROUTING_PAGE, Settings.pageModelRouting, null),
        row("relaxBlockedPins", Settings.runPinnedElsewhere, MODEL_ROUTING_PAGE, Settings.pageModelRouting, null),
        row("subagentBlockedProviders", Settings.subagentBlockedProviders, MODEL_ROUTING_PAGE, Settings.pageModelRouting, null),
        row("defaultPermissionMode", Settings.defaultPermissionMode, GENERAL_PAGE, Settings.pageGeneral, Settings.sectionNewSessions),
        row("enableOrchestration", Settings.letSessionsOrchestrate, GENERAL_PAGE, Settings.pageGeneral, Settings.sectionOrchestration),
        row("cardFreeTaskCreates", Settings.cardFreeTaskCreates, GENERAL_PAGE, Settings.pageGeneral, Settings.sectionOrchestration),
        row("sandboxesEnabled", Settings.sandboxes, SANDBOXES_PAGE, Settings.pageSandboxes, null),
        row("previewsEnabled", Settings.previews, SANDBOXES_PAGE, Settings.pageSandboxes, null),
        row("servicesEnabled", Settings.services, SANDBOXES_PAGE, Settings.pageSandboxes, null),
    )

    /** The keys with no row of their own in Settings, by title. */
    private val rowless = mapOf(
        "coordinatorLivenessWindowSeconds" to Sessions.approvalSettingsLivenessWindow,
        "defaultModel" to Settings.providersDefaultModel, "defaultModels" to Sessions.approvalSettingsDefaultModels,
        "defaultEffort" to Sessions.approvalSettingsDefaultEffort,
        // The DingTalk bot's own setting, not a preference.
        "dingtalkSessionModel" to Sessions.approvalSettingsDingTalkModel,
    )

    /** Settings' route ids for the pages that hold rows (`SettingsScreen`). */
    const val GENERAL_PAGE = "sessions"
    const val NOTIFICATIONS_PAGE = "notifications"
    const val APPEARANCE_PAGE = "appearance"
    const val MODEL_ROUTING_PAGE = "model-routing"
    const val SANDBOXES_PAGE = "sandboxes"

    private val permissionLabels = mapOf("default" to Settings.feishuGroupModeDefault, "acceptEdits" to Settings.feishuGroupModeAcceptEdits,
        "plan" to Settings.feishuGroupModePlan, "auto" to Settings.feishuGroupModeAuto, "dontAsk" to Settings.feishuGroupModeDontAsk,
        "bypassPermissions" to Settings.feishuGroupModeBypass)
    private val optimizeLabels = mapOf("cost" to Settings.optimizeCost, "balance" to Settings.optimizeBalance, "intelligence" to Settings.optimizeIntelligence)
    private val themeLabels = mapOf("system" to Settings.system, "light" to Settings.light, "dark" to Settings.dark)

    private val loneSettings = Regex("""^\[([^\]]*)]\(orbit-settings:([^)\s]+)\)$""")

    /** The row an `orbit-settings:` link or a key names, in either spelling the web takes. Null for a name with no row. */
    fun place(name: String): SettingPlace? = rows[if (name == "agentLanguage") "translationAgentLanguage" else name]

    /** The row a paragraph that is nothing but an `orbit-settings:` link names, else null. */
    fun loneLink(paragraph: String): SettingPlace? =
        loneSettings.matchEntire(paragraph.trim())?.groupValues?.get(2)?.let(::place)

    fun title(key: String, l10n: OrbitL10n = englishWords): String = (place(key)?.titleKey ?: rowless[key])?.let { l10n.t(it) } ?: key

    /** `Settings › General › Translation`. */
    fun pathLabel(place: SettingPlace, l10n: OrbitL10n = englishWords): String =
        listOfNotNull(Settings.title, place.webPageKey, place.sectionKey).joinToString(" › ") { l10n.t(it) }
    fun pathLabel(forKey: String, l10n: OrbitL10n = englishWords): String? = place(forKey)?.let { pathLabel(it, l10n) }

    /** The changes a SETTINGS_CHANGE request carries, in the order filed. Entries naming no known key are left out. */
    fun entries(payload: JsonElement?): List<SettingsChangeEntry> =
        ((payload as? JsonObject)?.get("changes") as? JsonArray).orEmpty().mapNotNull { change ->
            val c = change as? JsonObject ?: return@mapNotNull null
            val key = (c["key"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return@mapNotNull null
            if (place(key) == null && key !in rowless) return@mapNotNull null
            SettingsChangeEntry(key, c["from"] ?: JsonNull, c["to"] ?: JsonNull, (c["tier"] as? JsonPrimitive)?.intOrNull ?: 1)
        }

    /** Consecutive rows on the same Settings page share one path line; a key with no row of its own has none. */
    fun groups(entries: List<SettingsChangeEntry>, l10n: OrbitL10n = englishWords): List<Pair<String?, List<SettingsChangeEntry>>> {
        val out = mutableListOf<Pair<String?, MutableList<SettingsChangeEntry>>>()
        for (entry in entries) {
            val path = pathLabel(entry.key, l10n)
            if (out.lastOrNull()?.first == path) out.last().second.add(entry) else out.add(path to mutableListOf(entry))
        }
        return out
    }

    private fun JsonElement.str(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

    /** A value as the Settings page shows it: `Chinese (Simplified)`, not `zh-Hans`; `On`, not `true`. */
    fun valueLabel(key: String, value: JsonElement, l10n: OrbitL10n = englishWords): String {
        (value as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull?.let { return l10n.t(if (it) Common.on else Common.off) }
        when (key) {
            "translationLanguage", "translationAgentLanguage" -> value.str()?.takeIf(Translation::isLanguage)?.let { return Translation.name(it, l10n) }
            "theme" -> value.str()?.let { themeLabels[it] }?.let { return l10n.t(it) }
            "uiLanguage" -> value.str()?.let { raw -> UiLanguagePreference.entries.firstOrNull { it.tag == raw } }
                ?.let { return if (it == UiLanguagePreference.SYSTEM) l10n.t(Settings.system) else it.displayName }
            "optimizeFor" -> value.str()?.let { optimizeLabels[it] }?.let { return l10n.t(it) }
            "defaultPermissionMode" -> value.str()?.let { permissionLabels[it] }?.let { return l10n.t(it) }
            "defaultEffort" -> return value.str()?.takeIf { it.isNotEmpty() } ?: l10n.t(Sessions.approvalSettingsEngineDefault)
            "defaultModel" -> return value.str()?.takeIf { it.isNotEmpty() } ?: l10n.t(Common.none)
            "defaultModels" -> return (value as? JsonObject)?.takeIf { it.isNotEmpty() }
                ?.let { models -> models.keys.sorted().joinToString(", ") { "$it: ${models[it]?.str().orEmpty()}" } } ?: l10n.t(Common.none)
            // The server names the key or pool and the engine: `Company gateway · Claude Code`.
            "dingtalkSessionModel" -> {
                val label = (value as? JsonObject)?.get("label")?.str() ?: return l10n.t(Settings.dingtalkSessionModelWorkspace)
                return "$label · ${value["model"]?.str() ?: l10n.t(Settings.providersDefaultModel)}"
            }
            "subagentBlockedProviders" -> return (value as? JsonArray)?.mapNotNull { it.str() }?.takeIf { it.isNotEmpty() }?.joinToString(", ") ?: l10n.t(Common.none)
            "coordinatorLivenessWindowSeconds" -> (value as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull?.let { seconds ->
                return when {
                    seconds >= 86_400 && seconds % 86_400 == 0L -> l10n.t(Sessions.approvalSettingsDurationDays, mapOf("count" to (seconds / 86_400)))
                    seconds >= 3_600 && seconds % 3_600 == 0L -> l10n.t(Sessions.approvalSettingsDurationHours, mapOf("count" to (seconds / 3_600)))
                    seconds >= 60 && seconds % 60 == 0L -> l10n.t(Sessions.approvalSettingsDurationMinutes, mapOf("count" to (seconds / 60)))
                    else -> l10n.t(Sessions.approvalSettingsDurationSeconds, mapOf("count" to seconds))
                }
            }
        }
        if (value is JsonNull) return l10n.t(Sessions.approvalSettingsDefault)
        return (value as? JsonPrimitive)?.content ?: l10n.t(Sessions.approvalSettingsDefault)
    }

    // MARK: the changed Settings row

    /** `GET /users/me`'s `changedBy`: each mark this build can read, by preference key. A mark it cannot read costs the one line. */
    fun changedBy(user: JsonObject?): Map<String, SettingChangedBy> =
        (user?.get("changedBy") as? JsonObject).orEmpty().mapNotNull { (key, raw) ->
            val m = raw as? JsonObject ?: return@mapNotNull null
            key to SettingChangedBy(m["sessionId"]?.str().orEmpty(), m["requestId"]?.str().orEmpty(), m["at"]?.str().orEmpty(),
                m["from"], m["sessionTitle"]?.str())
        }.toMap()

    /** A switch was turned on or off; any other value was set. */
    fun changedLead(mark: SettingChangedBy, l10n: OrbitL10n = englishWords): String {
        val was = (mark.from as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull ?: return l10n.t(Sessions.approvalSettingsSetFrom)
        return l10n.t(if (was) Sessions.approvalSettingsTurnedOff else Sessions.approvalSettingsTurnedOn)
    }

    /** The conversation's name on the line: its title, `Untitled conversation`, or `a conversation` when the server no longer knows it. */
    fun changedConversation(mark: SettingChangedBy, l10n: OrbitL10n = englishWords): String =
        mark.sessionTitle?.ifEmpty { l10n.t(Sessions.approvalSettingsUntitled) } ?: l10n.t(Sessions.approvalSettingsAConversation)

    /** `Turned on from <conversation> · 2m ago · ` — everything before the Undo button. */
    fun changedLine(mark: SettingChangedBy, now: Instant = Instant.now(), l10n: OrbitL10n = englishWords): String {
        val when_ = if (OwnerRequests.parse(mark.at) != null) " · ${ApprovalWords.ago(OwnerRequests.ago(mark.at, now), l10n)}" else ""
        return "${changedLead(mark, l10n)} ${changedConversation(mark, l10n)}$when_ · "
    }

    // MARK: Undo

    /** The PATCH body that puts back what the card replaced: each key this request still marks, with its `from` (§5.3). A setting the
     * owner changed since carries no mark of this request and is left alone. */
    fun undoBody(request: OwnerRequest, user: JsonObject?): JsonObject {
        val marks = changedBy(user)
        return buildJsonObject {
            entries(request.payload).forEach { entry ->
                val mark = marks[entry.key] ?: return@forEach
                if (OwnerRequests.key(mark.requestId) == OwnerRequests.key(request.id)) put(entry.key, entry.from)
            }
        }
    }

    /** Whether an apply was refused because a value moved since it was proposed (`409 SETTINGS_STALE`). */
    fun isStale(error: Throwable): Boolean =
        error is ApiError && error.status == 409 && (error.code == "SETTINGS_STALE" || error.messages.any { it.contains("SETTINGS_STALE") } ||
            error.body?.toString()?.contains("SETTINGS_STALE") == true)
}
