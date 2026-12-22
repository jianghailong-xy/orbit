package io.orbitd.android.wiki

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Wiki
import java.time.Instant
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** The Settings maintenance card's repository part, and the settings' probe under the workspace picker
 * (docs/wiki-repo-tiers-design.md §7.3, mock 44 ⑤) — the web's `lib/wikiRepoCard.ts` and OrbitKit's
 * `WikiRepoCardLogic`, all three held to `src/shared/src/wiki-repo-card.fixture.json` (`WikiRepoCardTest`). */
internal object WikiRepoCardCopy {
    fun checkAndRun(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.checkAndRun)
    val checkAndRun: String get() = checkAndRun(wikiEnL10n)
    fun runNow(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runNow)
    val runNow: String get() = runNow(wikiEnL10n)
    fun changeWorkspace(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.changeWorkspace)
    val changeWorkspace: String get() = changeWorkspace(wikiEnL10n)
    fun useFolder(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.useFolder)
    val useFolder: String get() = useFolder(wikiEnL10n)
    fun dailyLimit(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.dailyLimitHit)
    val dailyLimit: String get() = dailyLimit(wikiEnL10n)
    fun runUnderWay(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runUnderWay)
    val runUnderWay: String get() = runUnderWay(wikiEnL10n)
    fun lastRunFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.lastRunFailed)
    val lastRunFailed: String get() = lastRunFailed(wikiEnL10n)
    fun lastRunFailedLine(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.lastRunFailedLine)
    val lastRunFailedLine: String get() = lastRunFailedLine(wikiEnL10n)
    fun useFolderTitle(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.useFolderTitle)
    val useFolderTitle: String get() = useFolderTitle(wikiEnL10n)
    fun useFolderNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.useFolderNote)
    val useFolderNote: String get() = useFolderNote(wikiEnL10n)
    fun runStarted(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runStarted)
    val runStarted: String get() = runStarted(wikiEnL10n)
    fun runRefused(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runRefused)
    val runRefused: String get() = runRefused(wikiEnL10n)
    fun probeChecking(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.probeChecking)
    val probeChecking: String get() = probeChecking(wikiEnL10n)
    fun probeFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.probeFailed)
    val probeFailed: String get() = probeFailed(wikiEnL10n)
    fun folderReading(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.folderReading)
    val folderReading: String get() = folderReading(wikiEnL10n)
}

/** What the card says of the last run's read, and what may be pressed. */
internal data class WikiRepoCard(
    val tag: String, val tone: Tone, val line: String, val canRun: Boolean, val blocked: String?, val useFolder: Boolean,
) {
    enum class Tone { MUTED, WARN, ERROR }
}

internal data class WikiRunNow(val canRun: Boolean, val blocked: String?)

internal object WikiRepoCardLogic {
    /** The web's `wikiRepoCard`: null while maintenance is off, or the last run read git and did not fail. */
    fun card(health: WikiSpaceHealth, now: Instant, l10n: OrbitL10n = wikiEnL10n): WikiRepoCard? {
        val maintenance = health.maintenance
        if (!maintenance.enabled) return null
        val repo = health.repo
        val tier = repo?.tier?.takeIf { it in setOf("git", "folder", "sessions", "wrong_repository") }
        val failed = maintenance.lastRun?.outcome == "failed"
        if ((tier == null || tier == "git") && !failed) return null
        val (tag, tone) = when (tier) {
            "folder" -> WikiHealthCopy.repoFolderShort(l10n) to WikiRepoCard.Tone.MUTED
            "sessions" -> WikiHealthCopy.repoPaused(l10n) to (if (repo.reason == "fetch_refused") WikiRepoCard.Tone.ERROR else WikiRepoCard.Tone.WARN)
            "wrong_repository" -> WikiHealthCopy.repoWrongShort(l10n) to WikiRepoCard.Tone.ERROR
            else -> WikiRepoCardCopy.lastRunFailed(l10n) to WikiRepoCard.Tone.ERROR
        }
        val said = when (tier) {
            "folder" -> WikiRepoCardCopy.folderReading(l10n)
            "sessions", "wrong_repository" -> repo.detail ?: tag
            else -> WikiRepoCardCopy.lastRunFailedLine(l10n)
        }
        val `when` = repo?.checkedAt ?: maintenance.lastRun?.endedAt
        val line = if (`when` != null) l10n.t(Wiki.checkedAgo, mapOf("said" to said, "ago" to WikiHealthLogic.ago(`when`, now, l10n))) else said
        val blocked = runBlocked(maintenance, l10n)
        return WikiRepoCard(tag, tone, line, blocked == null, blocked, repo?.reason == "path_overlap")
    }

    private fun runBlocked(maintenance: WikiMaintenanceHealth, l10n: OrbitL10n): String? = when {
        maintenance.running != null -> WikiRepoCardCopy.runUnderWay(l10n)
        maintenance.dailyLimitReached -> WikiRepoCardCopy.dailyLimit(l10n)
        else -> null
    }

    /** The web's `wikiRunNow`: Run now under a card with nothing to set right — whether it may be pressed and why not.
     * Null while maintenance is off, or while [card] draws Check again and run now. */
    fun runNow(health: WikiSpaceHealth, now: Instant, l10n: OrbitL10n = wikiEnL10n): WikiRunNow? {
        if (!health.maintenance.enabled || card(health, now, l10n) != null) return null
        val blocked = runBlocked(health.maintenance, l10n)
        return WikiRunNow(blocked == null, blocked)
    }
}

/** `POST /api/wiki/spaces/:id/maintenance/probe` (contract `maintenance.probe`): the tier the chosen workspace's folder
 * would be read on, in the server's words. [tone] is ok, folder, paused, wrong or unchecked. */
internal data class WikiRepoProbeAnswer(
    val workspaceId: String, val tier: String?, val reason: String?, val tone: String, val title: String, val note: String?,
    val canTurnOn: Boolean,
) {
    companion object {
        fun read(element: JsonElement?): WikiRepoProbeAnswer? {
            val c = element as? JsonObject ?: return null
            return WikiRepoProbeAnswer(c["workspaceId"].text() ?: "", c["tier"].text(), c["reason"].text(),
                c["tone"].text() ?: "unchecked", c["title"].text() ?: return null, c["note"].text(), c["canTurnOn"].bool() ?: true)
        }
    }
}
