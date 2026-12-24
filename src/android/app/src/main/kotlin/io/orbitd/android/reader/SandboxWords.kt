package io.orbitd.android.reader

import io.orbitd.android.core.cards.AccountSandbox
import io.orbitd.android.core.cards.AccountSandboxes
import io.orbitd.android.core.cards.BackgroundRow
import io.orbitd.android.core.cards.SessionSandbox
import io.orbitd.android.core.cards.SpanWords
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import java.time.Instant

/** The Sandboxes row's words in the reader's language: [SessionSandbox] says in English what the account's Sandboxes page
 * ([AccountSandboxes]) says in either (OrbitKit `SandboxWords`). */
internal object SandboxWords {
    /** The folded row [SessionSandbox.fold] made: its label, its counts and what a screen reader says. */
    fun row(row: BackgroundRow.Row, l10n: OrbitL10n): BackgroundRow.Row {
        val parts = row.countParts.map { part ->
            part.copy(text = l10n.t(if (part.kind == "queued") Sessions.displayCountQueued else Sessions.displayCountRunning,
                mapOf("count" to part.text.substringBefore(' ').toInt())))
        }
        val line = parts.takeIf { it.isNotEmpty() }?.joinToString(" · ") { it.text }
        val summary = line ?: row.accessibilityLabel.removePrefix(SessionSandbox.A11Y_PREFIX)
        return row.copy(label = l10n.t(Sessions.transcriptSandboxes), countParts = parts, countLine = line,
            accessibilityLabel = l10n.t(Sessions.transcriptSandboxesNamed, mapOf("summary" to summary)))
    }

    /** [SessionSandbox.stateLine]: the state, and when a deleted one went. */
    fun state(sandbox: SessionSandbox, now: Instant, l10n: OrbitL10n): String {
        val row = account(sandbox)
        val ago = sandbox.stateLine(now).removePrefix(AccountSandboxes.stateLine(row)).trim()
        return AccountSandboxes.stateLine(row, l10n) + if (ago.isEmpty()) "" else " " + SpanWords.ago(ago, l10n)
    }

    /** [SessionSandbox.diskLine]. */
    fun disk(sandbox: SessionSandbox, l10n: OrbitL10n): String? = AccountSandboxes.accountDiskLine(account(sandbox), l10n)

    /** [SessionSandbox.timeLine]. */
    fun time(sandbox: SessionSandbox, now: Instant, l10n: OrbitL10n): String? = AccountSandboxes.timeLine(account(sandbox), now, l10n = l10n)

    /** What Stop's question says it does. */
    fun stopQuestion(sandbox: SessionSandbox, l10n: OrbitL10n): String = l10n.t(when (sandbox.kind) {
        "WINDOWS" -> Settings.sandboxesWindowsStopCopy
        "MACOS" -> Settings.sandboxesMacosStopCopy
        "ANDROID" -> Settings.sandboxesAndroidStopCopy
        else -> Sessions.transcriptSandboxStopDesc
    })

    private fun account(s: SessionSandbox) = AccountSandbox(id = s.id, state = s.state, createdAt = s.createdAt, imageRef = s.imageRef,
        diskGiB = s.diskGiB, diskUsedBytes = s.diskUsedBytes, stopReason = s.stopReason, stopsAt = s.stopsAt, purgeAt = s.purgeAt,
        queuePosition = s.queuePosition, queuedAt = s.queuedAt, runStartedAt = s.runStartedAt, kind = s.kind)
}
