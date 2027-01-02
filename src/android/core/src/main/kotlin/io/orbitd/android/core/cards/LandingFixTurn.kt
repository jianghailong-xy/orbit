package io.orbitd.android.core.cards

// A failed landing handed to the task's own work session (contract revision 42, §12.5 W6; board docs/mocks/landing-fix-own-session
// ② b, ruled 2026-11-22): the `landing-fix:v1:<jobId>` turn, as its card in that session says it. The server writes the turn as fixed
// English (apiserver `landing-fix-turn.ts#landingFixMessage`) and carries no card beside it, so the card is read back from those words:
// a turn that does not have their shape parses as nothing and stays the message it was.

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.landing.LandingEvidenceCheck
import io.orbitd.android.core.landing.LandingEvidenceMark

/** The card's own words (board ② b): [LandingFixWords] in the reader's language, [LandingFixCopy] in English. The steps and the lines
 * it quotes are the turn's; these are only what the card adds around them. */
open class LandingFixWords(val l10n: OrbitL10n) {
    val FROM_ORBIT_LANDING get() = l10n.t(Projects.landingFixFromOrbit)
    val CONFLICT get() = l10n.t(Projects.landingFixConflict)
    val CHECK_FAILED get() = l10n.t(Projects.landingFixCheckFailed)
    val AGENT_CHECK_FAILED get() = l10n.t(Projects.landingFixAgentCheckFailed)
    val NOTHING_WAS_PUSHED get() = l10n.t(Projects.landingFixNothingWasPushed)
    val THE_PROJECT_BRANCH get() = l10n.t(Projects.landingFixTheProjectBranch)
    fun couldNotLand(target: String) = "${l10n.t(Projects.landingFixCouldNotLandOn)} $target"
    /** The card's foot: what Orbit does next, the one rule, and the way out — the turn's last paragraph, shortened as the board does. */
    fun footer(branch: String) = l10n.t(Projects.landingFixFoot, mapOf("branch" to branch))
    /** The line a fix this session committed lands with (board ② b ③). */
    fun landingAgain(sha: String) = l10n.t(Projects.landingFixLandingShaAgain, mapOf("sha" to sha))
}

object LandingFixCopy : LandingFixWords(OrbitL10n(UiLanguage.EN)) {
    /** The turn's first words, which no person's message is drafted with. */
    const val HEAD = "Orbit could not land your work for "
    const val OPEN_LANDING = "Open landing"
}

/** One failing runtime verifier (`AGENT_CHECK`) step quoted in a candidate landing-fix turn (§8.1). */
data class LandingFixAgentCheck(
    val name: String,
    val status: String,
    val summary: String,
)

/** One copied verifier evidence attachment named in a candidate landing-fix turn (§8.1). */
data class LandingFixEvidenceFile(
    val name: String,
    val label: String?,
    val mimeType: String,
    val fileId: String,
    val stepName: String,
)

/** One landing-fix turn, read from its words. [state] is `CONFLICT`, `CHECK_FAILED`, or `AGENT_CHECK_FAILED`; [failure] the sentence that says what failed,
 *  without its colon; [quoted] the files that conflicted or the failure lines the check printed; [steps] the numbered steps;
 *  [landingSessionId] the landing it names (`The full record: landing <id>.`), null when it names none. */
data class LandingFixTurn(
    val taskTitle: String,
    val target: String,
    val state: String,
    val failure: String,
    val targetSha: String?,
    val quoted: List<String>,
    val steps: List<String>,
    val landingSessionId: String?,
    val candidateId: String? = null,
    val agentChecks: List<LandingFixAgentCheck> = emptyList(),
    val evidenceFiles: List<LandingFixEvidenceFile> = emptyList(),
) {
    /** The target as the card says it: a project branch is `the project branch`, which the title already names; anything else by name. */
    fun targetWords(l10n: OrbitL10n): String = if (target.startsWith("project/")) LandingFixWords(l10n).THE_PROJECT_BRANCH else target
    val targetWords: String get() = targetWords(LandingFixCopy.l10n)
    val isAgentCheckFailure: Boolean get() = state == "AGENT_CHECK_FAILED" || agentChecks.isNotEmpty()
}

object LandingFixTurns {
    /**
     * The turn's screenshots, one failed row per check in the turn's order. The card prints each check's failure above them, so only
     * the viewer says it again. A file that is not an image by its own type is left out unread.
     */
    fun evidence(turn: LandingFixTurn): List<LandingEvidenceCheck> =
        turn.evidenceFiles.filter { it.mimeType.startsWith("image/") }.groupBy { it.stepName }.map { (check, files) ->
            LandingEvidenceCheck(
                stepId = check,
                name = check,
                fileIds = files.map { it.fileId }.distinct(),
                conclusion = turn.agentChecks.firstOrNull { it.name == check }?.summary,
                mark = LandingEvidenceMark.FAILED,
                labels = files.mapNotNull { file -> file.label?.let { file.fileId to it } }.toMap(),
                conclusionInRow = false,
            )
        }

    private val HEAD = Regex("^Orbit could not land your work for \"(.*)\" on (\\S+)\\.$")
    private val CANDIDATE_HEAD = Regex("^Orbit could not land your work for \"(.*)\" into (\\S+) \\(candidate (\\S+)\\)\\.$")
    private val CONFLICT = Regex("^Conflict while (rebasing onto|merging into|syncing \\S+ into) (\\S+?)(?: at ([0-9a-f]{7,40}))?:$")
    private val CANDIDATE_CONFLICT = Regex("^Conflict while preparing the candidate on (\\S+?)(?: at ([0-9a-f]{7,40}))?:$")
    /** `The check "<label>"[ (<command>)] failed on the combined tree[ (<sha>)], exit <n>:` — the command may hold anything. */
    private val CHECK = Regex("^The check \".*\" (?:\\(.*\\) )?failed on the combined tree.*:$")
    private val AGENT_CHECK_LINE = Regex("^- (.+?) \\((FAILED|INCONCLUSIVE|NEEDS_OWNER)\\): (.+)$")
    private val EVIDENCE_LINE = Regex("^- (.+?)(?: — (.+?))? \\(([^,]+), fileId: (\\S+), step: (.+)\\)$")
    private val RECORD = Regex("^The full record: landing (\\S+)\\.$")
    private val STEP = Regex("^([123])\\. (.+)$")

    /** Whether [text] is a landing-fix turn's words: either the legacy job shape or the Phase 2 candidate failure shape. */
    fun parse(text: String?): LandingFixTurn? {
        if (text == null || !text.startsWith(LandingFixCopy.HEAD)) return null
        val lines = text.replace("\r", "").split("\n")
        CANDIDATE_HEAD.matchEntire(lines.first())?.let { return parseCandidate(lines, it) }
        val head = HEAD.matchEntire(lines.first()) ?: return null
        val pushed = lines.indexOfFirst { it.startsWith("Nothing was pushed.") }.takeIf { it > 1 } ?: return null
        val failure = lines.subList(1, pushed).filter { it.isNotBlank() }
        val first = failure.firstOrNull() ?: return null
        val conflict = CONFLICT.matchEntire(first)
        val state = when {
            conflict != null -> "CONFLICT"
            CHECK.matches(first) -> "CHECK_FAILED"
            else -> return null
        }
        val quoted = failure.drop(1).let { rest ->
            if (state == "CONFLICT") rest.flatMap { it.split(", ") }.map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("(") } else rest
        }
        val steps = lines.drop(pushed).mapNotNull { STEP.matchEntire(it)?.groupValues?.get(2) }
        if (steps.size != 3) return null
        val landing = lines.firstNotNullOfOrNull { RECORD.matchEntire(it)?.groupValues?.get(1) }?.takeIf { it != "not" }
        return LandingFixTurn(head.groupValues[1], head.groupValues[2], state, first.removeSuffix(":"),
            conflict?.groupValues?.get(3)?.takeIf { it.isNotEmpty() }, quoted, steps, landing)
    }

    private fun parseCandidate(lines: List<String>, head: MatchResult): LandingFixTurn? {
        val mergedIdx = lines.indexOfFirst { it.startsWith("Nothing was merged.") }.takeIf { it > 1 } ?: return null
        val body = lines.subList(1, mergedIdx).filter { it.isNotBlank() }
        if (body.isEmpty()) return null
        val steps = lines.drop(mergedIdx).mapNotNull { STEP.matchEntire(it)?.groupValues?.get(2) }
        if (steps.size < 2) return null
        val landing = lines.firstNotNullOfOrNull { RECORD.matchEntire(it)?.groupValues?.get(1) }?.takeIf { it != "not" }
        val taskTitle = head.groupValues[1]
        val target = head.groupValues[2]
        val candidateId = head.groupValues[3]

        val conflict = CANDIDATE_CONFLICT.matchEntire(body.first())
        if (conflict != null) {
            val files = body.drop(1).flatMap { it.split(", ") }.map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("(") }
            return LandingFixTurn(
                taskTitle = taskTitle,
                target = target,
                state = "CONFLICT",
                failure = body.first().removeSuffix(":"),
                targetSha = conflict.groupValues[2].takeIf { it.isNotEmpty() },
                quoted = files,
                steps = steps,
                landingSessionId = landing,
                candidateId = candidateId,
            )
        }

        val quoted = mutableListOf<String>()
        val agentChecks = mutableListOf<LandingFixAgentCheck>()
        val evidence = mutableListOf<LandingFixEvidenceFile>()
        var section = ""
        for (line in body) {
            when {
                line == "Failing shell verification step(s):" -> section = "SHELL"
                line == "Failing runtime verifier check(s):" -> section = "AGENT"
                line.startsWith("Copied verifier evidence attached to this turn") -> section = "EVIDENCE"
                section == "AGENT" -> {
                    val m = AGENT_CHECK_LINE.matchEntire(line)
                    if (m != null) agentChecks += LandingFixAgentCheck(m.groupValues[1], m.groupValues[2], m.groupValues[3])
                    else quoted += line
                }
                section == "EVIDENCE" -> {
                    val m = EVIDENCE_LINE.matchEntire(line)
                    if (m != null) {
                        evidence += LandingFixEvidenceFile(
                            name = m.groupValues[1],
                            label = m.groupValues[2].takeIf { it.isNotEmpty() },
                            mimeType = m.groupValues[3],
                            fileId = m.groupValues[4],
                            stepName = m.groupValues[5],
                        )
                    }
                }
                line != "  Log tail:" -> quoted += line
            }
        }
        val state = if (agentChecks.isNotEmpty()) "AGENT_CHECK_FAILED" else "CHECK_FAILED"
        val headline = when {
            agentChecks.isNotEmpty() -> agentChecks.first().let { "${it.name} failed: ${it.summary}" }
            body.first().startsWith("Policy Gate verdict failed:") -> body.first()
            else -> body.first().removeSuffix(":")
        }
        return LandingFixTurn(
            taskTitle = taskTitle,
            target = target,
            state = state,
            failure = headline,
            targetSha = null,
            quoted = quoted,
            steps = steps,
            landingSessionId = landing,
            candidateId = candidateId,
            agentChecks = agentChecks,
            evidenceFiles = evidence,
        )
    }

    /**
     * The sentence under the card's title (board ② b): for a conflict, how it conflicted and at which commit of the target — the target said
     * as [LandingFixTurn.targetWords], as the title already names it; for a failed check, the turn's own sentence.
     */
    fun sentence(turn: LandingFixTurn, l10n: OrbitL10n = LandingFixCopy.l10n): String {
        if (turn.state != "CONFLICT") return turn.failure
        val verb = CONFLICT.matchEntire("${turn.failure}:")?.groupValues?.get(1) ?: return turn.failure
        val branch = turn.targetWords(l10n)
        return when (verb) {
            "rebasing onto" -> l10n.t(Projects.landingFixConflictRebasing, mapOf("branch" to branch))
            "merging into" -> l10n.t(Projects.landingFixConflictMerging, mapOf("branch" to branch))
            else -> l10n.t(Projects.landingFixConflictSyncing, mapOf("source" to verb.removePrefix("syncing ").removeSuffix(" into"), "branch" to branch))
        }
    }

    /** A step as the card says it: the target named as [LandingFixTurn.targetWords], the rest the turn's words. */
    fun step(turn: LandingFixTurn, step: String, l10n: OrbitL10n = LandingFixCopy.l10n): String =
        if (turn.target.startsWith("project/")) step.replace(turn.target, LandingFixWords(l10n).THE_PROJECT_BRANCH) else step
}
