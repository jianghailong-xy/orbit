package io.orbitd.android.reader

import io.orbitd.android.core.cards.SpanWords
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.wiki.RelativeTime
import java.time.Instant

/** The branch's commits as the worktree bar and its sheet say them, in the reader's language (English by default); the words are the
 * catalog's `projects.branch…`, which web's `SessionCommits` draws too. */
internal object CommitsLogic {
    enum class Tab { COMMITS, ALL_CHANGES }

    private val EN = OrbitL10n(UiLanguage.EN)

    // The runner caps the reported branch history at 100.
    fun count(count: Int): String = if (count >= 100) "100+" else count.toString()

    fun filesLabel(count: Int, truncated: Boolean = false, l10n: OrbitL10n = EN): String =
        if (truncated) l10n.t(Projects.worktreeFilesAtLeast, mapOf("count" to count)) else l10n.t(Projects.checkoutFiles, mapOf("count" to count))

    fun barLabel(commitCount: Int, fileCount: Int, dirty: Boolean, l10n: OrbitL10n = EN): String = when {
        commitCount == 0 -> "${l10n.t(Projects.branchUncommitted)} · ${filesLabel(fileCount, l10n = l10n)}"
        else -> (if (commitCount >= 100) l10n.t(Projects.branchCommitsAtLeast, mapOf("count" to 100))
            else l10n.t(Projects.branchCommits, mapOf("count" to commitCount))) +
            if (dirty) " " + l10n.t(Projects.branchPlusUncommitted) else ""
    }

    fun initialTab(commitCount: Int?, file: String? = null): Tab? = when {
        commitCount == null -> null
        commitCount == 0 || file != null -> Tab.ALL_CHANGES
        else -> Tab.COMMITS
    }

    fun pendingRowTarget(dirty: Boolean): Tab? = Tab.ALL_CHANGES.takeIf { dirty }

    fun savedByLabel(savedBy: String?, l10n: OrbitL10n = EN): String? = when (savedBy) {
        null, "" -> null
        "commit-button" -> l10n.t(Projects.branchSavedWithCommit)
        else -> l10n.t(Projects.branchAutoSaved)
    }

    fun shortSha(sha: String) = sha.take(7)
    fun age(iso: String, now: Instant, l10n: OrbitL10n = EN) = RelativeTime.ago(iso, now)?.let { SpanWords.ago(it, l10n) } ?: l10n.t(Common.unknown)

    fun mixedNote(commit: BranchCommit, commits: List<BranchCommit>, dirty: Boolean, l10n: OrbitL10n = EN): String? {
        val paths = commit.files.mapTo(mutableSetOf()) { it.path }
        val shared = commits.any { other -> other.sha != commit.sha && other.files.any { it.path in paths } }
        return if (dirty || shared) l10n.t(Projects.branchMixedNoteFiles) else null
    }
}
