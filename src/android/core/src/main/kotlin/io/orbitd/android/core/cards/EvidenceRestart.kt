package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import kotlinx.serialization.json.JsonObject

/**
 * Restart the task: the one action the owner's pending-evidence row offers for a revision nobody else can move
 * (`ownerAction: "RESTART_TASK"`, docs/evidence-always-has-an-addressee-design.md §3, D2 = A). The row arrives in the queue's
 * `waitingOnYou`; a row without the field offers nothing, and an older server never sends it. The press is
 * `POST /tasks/:taskId/evidence/:revision/restart` with the Run press's `triggerId`; one that is no longer offered is refused with
 * 409 `EVIDENCE_RESTART_NOT_OFFERED`. The words are `src/shared/src/evidence-restart-copy.fixture.json`, the same table the web and
 * OrbitKit are held to.
 */
object EvidenceRestart : EvidenceRestartWords() {
    const val ownerAction = "RESTART_TASK"
    const val refusalCode = "EVIDENCE_RESTART_NOT_OFFERED"

    /** Whether this row offers Restart the task. Absent, null or a word this client does not know offers nothing. */
    fun offered(row: JsonObject): Boolean = row.text("ownerAction") == ownerAction
}

/** Restart's words in [l10n]'s language; [EvidenceRestart] is the English set. */
open class EvidenceRestartWords(val l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)) {
    val action get() = l10n.t(Projects.evidenceRestartAction)
    val explanation get() = l10n.t(Projects.evidenceRestartExplanation)
    val started get() = l10n.t(Projects.evidenceRestartStarted)
    val refused get() = l10n.t(Projects.evidenceRestartRefused)
    val stale get() = l10n.t(Projects.evidenceRestartStale)

    /** A refusal's headline: out of date when the server's code says the row has moved on. */
    fun refusalTitle(code: String?): String = if (code == EvidenceRestart.refusalCode) stale else refused
}
