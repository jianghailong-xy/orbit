package io.orbitd.android.core.cards

import java.time.Instant
import java.time.ZoneId

/** Visual tone for an Orbit system event strip (`OrbitEventLine`). */
enum class OrbitEventTone { NEUTRAL, OK, WARN, ERROR }

/** Semantic kind for an Orbit system event strip (`OrbitEventLine`), picking its mark. */
enum class OrbitEventKind { ORBIT, SANDBOX, REPLY_FILE }

/**
 * One structured detail row inside an expanded `OrbitEventLine`. [detail] is quieter words after the value (an image's short digest);
 * [sandboxId] says the value names that sandbox, which the line offers to copy and to open in the session's Sandboxes.
 */
data class OrbitEventFact(
    val label: String,
    val value: String,
    val mono: Boolean = false,
    val detail: String? = null,
    val sandboxId: String? = null,
)

/**
 * Structured, human-readable presentation parsed from an Orbit-written prose notice (`authoredByOrbit`).
 * Web parity: `src/web/src/lib/orbitWrittenNotice.ts`; OrbitKit parity: `OrbitEvent.swift`.
 */
data class OrbitWrittenNotice(
    val title: String,
    val summary: String,
    val tone: OrbitEventTone,
    val kind: OrbitEventKind,
    val facts: List<OrbitEventFact>,
    /** A short tag on the line after the summary (`waited 27 s`), when there is one. */
    val badge: String? = null,
)

/**
 * A turn Orbit opened whose note is a block no dedicated line knows, drawn as one generic line in the agent's stream rather than as the
 * reader's own row (owner rule 2026-11-16: the right side of a conversation is only for words the person typed). Before this, such a turn
 * fell through to a row headed with the reader's name carrying only "Orbit attached: context" over the raw block.
 *
 * Held to OrbitKit's `OrbitEvent.swift` and the web's `OrbitEventLine.tsx` (`OrbitEventCopyParityTest`).
 */
object OrbitEvent {
    const val title = "From Orbit"
    /** Neutral, Orbit's own: neither a success nor a failure. */
    const val mark = "⊕"
    const val details = "Details"
    const val rawSummary = "What the agent read"
    /** The name the line gives a note `describeNote` names nothing in. */
    const val unnamed = "context"
    /** A sandbox fact's copy button, and what it says once it has copied (web `OrbitEventLine.tsx`). */
    const val copySandboxId = "Copy sandbox ID"
    const val copied = "Copied"
    /** A sandbox fact's way to the session's Sandboxes. */
    const val openInSandboxes = "Open in Sandboxes ›"

    private val isoRegex = Regex("""^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$""")
    private val sandboxHeadRegex = Regex("""^Sandbox\s+([A-Za-z0-9-]+)\s+([\s\S]+)$""")
    private val runningRegex = Regex(
        """^is running,\s+(.+?),\s+until\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})|[^.\n]+)\.([\s\S]*)$""",
    )
    private val queuedRegex = Regex("""^is queued:\s*([\s\S]+)$""")
    private val ttlRegex = Regex("""^stops at\s+(\S+?),\s+in\s+([^,.\n]+),\s+when its TTL runs out\.""")
    private val idleRegex = Regex("""^has been idle since\s+(\S+?):[\s\S]*?It stops at\s+(\S+?),\s+in\s+([^,.\n]+),""")
    private val oomRegex = Regex("""^ran out of memory at\s+([^.\n]+?)\s+and stopped""")
    private val failedRegex = Regex("""^failed:\s*([\s\S]+)$""")
    private val notWokenRegex = Regex("""^was not woken:\s*([\s\S]+)$""")
    private val replyWakeRegex = Regex(
        """^\[Orbit:\s*your last reply linked a file the user cannot open:\s*([\s\S]+?)(?:\.\s+Only a file inside[\s\S]*)?\]?$""",
    )
    private val backtickRegex = Regex("""`([^`]+)`""")

    /** What the line names after its title: [described] (the note as `describeNote` names it), `context` when that names nothing. */
    fun name(described: String): String = described.ifEmpty { unnamed }

    /** Whether a delivered `user` turn is Orbit's alone: nothing typed, nothing attached, and a recorded note. The dedicated lines are
     *  asked first; this is what is left of a turn that would otherwise draw as the reader's row. */
    fun draws(personWords: String, note: String?, hasAttachments: Boolean): Boolean =
        !note.isNullOrBlank() && !hasAttachments && personWords.isBlank()

    /**
     * Whether a delivered `user` turn is one Orbit wrote in words of its own — the server says so beside the echo (`authoredByOrbit`, by
     * the turn's key) — with nothing attached. Asked after every card and line of its own: what is left is still nobody's message
     * (owner 2026-12-05), so this line, never the reader's row. Web `orbitWrittenTurn`, OrbitKit `OrbitEvent.drawsWritten`.
     */
    fun drawsWritten(authoredByOrbit: Boolean, text: String?, hasAttachments: Boolean): Boolean =
        authoredByOrbit && !hasAttachments && !text.isNullOrBlank()

    /** What the line names for such a turn: its first line, less the frame Orbit's words open with — `[…]`, `From Orbit · `, `[Orbit] `. */
    fun writtenName(text: String): String {
        var name = text.trim().lineSequence().first().trim()
        name = name.removePrefix("[Orbit]").trim()
        name = name.removePrefix("From Orbit · ")
        if (name.startsWith("[")) {
            name = name.removePrefix("[")
            if (name.startsWith("Orbit:")) name = name.removePrefix("Orbit:").trim()
            name = name.removeSuffix("]")
        }
        return name.trim().ifEmpty { unnamed }
    }

    /** Visual tone for an unparsed Orbit-written line whose heading signals an attention item. */
    fun writtenTone(name: String): OrbitEventTone {
        val lower = name.lowercase()
        return if (lower.startsWith("nobody has this") || lower.startsWith("evidence still undecided") || lower.startsWith("reminder ")) {
            OrbitEventTone.WARN
        } else {
            OrbitEventTone.NEUTRAL
        }
    }

    /** Strip registry host prefix and pinned `@sha256:...` digest so a sandbox image reads cleanly. */
    fun shortSandboxImage(raw: String): String {
        val cleaned = raw
            .replace(Regex("""\s*\(sha256:[^)]+\)\s*$"""), "")
            .replace(Regex("""@sha256:[0-9a-fA-F]+$"""), "")
            .trim()
        val slash = cleaned.indexOf('/')
        if (slash > 0) {
            val host = cleaned.substring(0, slash)
            if (host.contains('.') || host.contains(':') || host == "registry" || host == "localhost") {
                return cleaned.substring(slash + 1)
            }
        }
        return cleaned
    }

    /** An image reference's digest, short (`sha256:68ecb629…`), from `@sha256:…` or a trailing `(sha256:…)` (web `shortSandboxDigest`). */
    fun shortSandboxDigest(raw: String): String? =
        Regex("""sha256:([0-9a-fA-F]{12,})""").find(raw)?.groupValues?.get(1)?.let { "sha256:${it.take(8)}…" }

    /** How long until [iso] from [now], as a running sandbox's time left reads (`in 7 h 59 min`); null once it has passed (web `timeLeft`). */
    fun timeLeft(iso: String, now: Instant): String? {
        val trimmed = iso.trim()
        if (!isoRegex.matches(trimmed)) return null
        val at = runCatching { java.time.OffsetDateTime.parse(trimmed).toInstant() }.getOrNull() ?: return null
        if (!at.isAfter(now)) return null
        val minutes = java.time.Duration.between(now, at).toMinutes()
        if (minutes < 1) return "in less than a minute"
        if (minutes < 60) return "in $minutes min"
        val rest = minutes % 60
        return "in ${minutes / 60} h" + (if (rest > 0) " $rest min" else "")
    }

    private val runningSandboxStates = setOf("RUNNING", "SEEDING")
    private val startingSandboxStates = setOf("RESOLVING", "PROVISIONING", "UNPACKING", "STARTING")

    /** Parse any recognised Orbit-written prose notice into a clean structured presentation. */
    fun parseWrittenNotice(
        text: String,
        now: Instant = Instant.now(),
        zone: ZoneId = ZoneId.systemDefault(),
        sandboxLookup: ((String) -> SessionSandbox?)? = null,
    ): OrbitWrittenNotice? = parseSandboxNotice(text, now, zone, sandboxLookup) ?: parseReplyFileWakeNotice(text)

    /** Parse sandbox lifecycle notices written by `sandbox-sweep.ts` and `sandbox-queue.ts`. */
    fun parseSandboxNotice(
        text: String,
        now: Instant = Instant.now(),
        zone: ZoneId = ZoneId.systemDefault(),
        sandboxLookup: ((String) -> SessionSandbox?)? = null,
    ): OrbitWrittenNotice? {
        val head = sandboxHeadRegex.matchEntire(text.trim()) ?: return null
        val id = head.groupValues[1]
        val rest = head.groupValues[2].trim()

        runningRegex.matchEntire(rest)?.let { m ->
            val image = shortSandboxImage(m.groupValues[1])
            val digest = shortSandboxDigest(m.groupValues[1])
            val until = formatMaybeIso(m.groupValues[2], now, zone)
            val left = timeLeft(m.groupValues[2], now)
            val tail = m.groupValues[3]
            val checkoutIn = Regex("""Its checkout is in ([^.\n]+)\.""").find(tail)?.groupValues?.get(1)?.trim()
            val seedFailure = Regex("""Its checkout was not copied in:\s*([^.\n]+?)(?:\s+It waited |\s*$)""")
                .find(tail)?.groupValues?.get(1)?.trim()
            val waited = Regex("""It waited (.+?) for room\.""").find(tail)?.groupValues?.get(1)?.trim()

            val live = sandboxLookup?.invoke(id)
            if (live != null && live.state !in runningSandboxStates) {
                val stopWord = live.stopReason?.let(SessionSandbox::stopReasonWord)
                val failureReason = (live.failure ?: "").replace(Regex("""^[A-Z_]+:\s*"""), "").trim()
                val title: String
                var tone = OrbitEventTone.NEUTRAL
                val statusFact: String
                val summaryParts = mutableListOf(image)

                when {
                    live.state == "STOPPING" && (live.kind == "WINDOWS" || live.kind == "MACOS" || live.kind == "ANDROID") && live.stopReason == null -> {
                        // An Android or Windows reset: a stop with no reason, back to RUNNING with its time kept.
                        title = "Sandbox resetting"
                        statusFact = "Resetting"
                    }
                    live.state == "STOPPING" -> {
                        title = "Sandbox stopping"
                        statusFact = "Stopping"
                    }
                    live.state == "CANCELLED" -> {
                        title = "Sandbox cancelled"
                        summaryParts += (stopWord ?: "cancelled")
                        statusFact = if (stopWord != null) "Cancelled: $stopWord" else "Cancelled"
                    }
                    live.state == "FAILED" -> {
                        title = "Sandbox failed"
                        tone = OrbitEventTone.ERROR
                        if (failureReason.isNotEmpty()) summaryParts += firstSentence(failureReason)
                        statusFact = if (failureReason.isNotEmpty()) "Failed: $failureReason" else "Failed"
                    }
                    live.state == "PURGED" && (live.kind == "WINDOWS" || live.kind == "MACOS") -> {
                        title = "Sandbox stopped"
                        summaryParts += (stopWord ?: "files deleted")
                        statusFact = if (stopWord != null) "Stopped: $stopWord · files deleted" else "Stopped · files deleted"
                    }
                    live.state == "PURGED" && live.kind != "ANDROID" -> {
                        title = "Sandbox deleted"
                        statusFact = "Deleted"
                    }
                    live.state == "PURGED" -> {
                        title = "Sandbox stopped"
                        summaryParts += (stopWord ?: "device discarded")
                        statusFact = if (stopWord != null) "Stopped: $stopWord · device discarded" else "Stopped · device discarded"
                    }
                    else -> {
                        title = "Sandbox stopped"
                        if (stopWord != null) summaryParts += stopWord
                        statusFact = if (stopWord != null) "Stopped: $stopWord" else "Stopped"
                    }
                }
                if (seedFailure != null && live.state != "FAILED") summaryParts += "checkout not copied"

                val facts = buildList {
                    add(OrbitEventFact("Status", statusFact))
                    add(OrbitEventFact("Image", image, mono = true))
                    if (checkoutIn != null) add(OrbitEventFact("Checkout", checkoutIn, mono = true))
                    if (seedFailure != null) add(OrbitEventFact("Checkout", "Not copied: $seedFailure"))
                    if (waited != null) add(OrbitEventFact("Waited", "$waited for room on Orbit Cloud"))
                    add(OrbitEventFact("Sandbox", id, mono = true, sandboxId = id))
                }
                return OrbitWrittenNotice(
                    title = title,
                    summary = summaryParts.joinToString(" · "),
                    tone = tone,
                    kind = OrbitEventKind.SANDBOX,
                    facts = facts,
                )
            }

            val summaryParts = buildList {
                add(image)
                if (until.isNotEmpty()) add("until $until")
                if (seedFailure != null) add("checkout not copied")
            }
            val facts = buildList {
                if (until.isNotEmpty()) add(OrbitEventFact("Runs until", if (left != null) "$until, $left" else until))
                if (checkoutIn != null) add(OrbitEventFact("Checkout", checkoutIn, mono = true))
                if (seedFailure != null) add(OrbitEventFact("Checkout", "Not copied: $seedFailure"))
                if (waited != null) add(OrbitEventFact("Waited", "$waited for room on Orbit Cloud"))
                add(OrbitEventFact("Image", image, mono = true, detail = digest))
                add(OrbitEventFact("Sandbox", id, mono = true, sandboxId = id))
            }
            return OrbitWrittenNotice(
                title = "Sandbox running",
                summary = summaryParts.joinToString(" · "),
                tone = if (seedFailure != null) OrbitEventTone.WARN else OrbitEventTone.OK,
                kind = OrbitEventKind.SANDBOX,
                facts = facts,
                badge = waited?.let { "waited $it" },
            )
        }

        queuedRegex.matchEntire(rest)?.let { m ->
            val live = sandboxLookup?.invoke(id)
            if (live != null && live.state != "QUEUED") {
                val stopWord = live.stopReason?.let(SessionSandbox::stopReasonWord)
                val failureReason = (live.failure ?: "").replace(Regex("""^[A-Z_]+:\s*"""), "").trim()
                val title: String
                val summary: String
                var tone = OrbitEventTone.NEUTRAL
                val statusFact: String

                when {
                    live.state in startingSandboxStates -> {
                        title = "Sandbox starting"
                        summary = "Left queue · starting"
                        statusFact = "Starting"
                    }
                    live.state == "WAKING" -> {
                        title = "Sandbox waking"
                        summary = "Left queue · waking"
                        statusFact = "Waking"
                    }
                    live.state == "SEEDING" -> {
                        title = "Sandbox copying checkout"
                        summary = "Left queue · copying checkout"
                        statusFact = "Copying checkout"
                    }
                    live.state == "RUNNING" -> {
                        title = "Sandbox running"
                        summary = "Left queue · running"
                        tone = OrbitEventTone.OK
                        statusFact = "Running"
                    }
                    live.state == "STOPPING" -> {
                        title = "Sandbox stopping"
                        summary = "Left queue · stopping"
                        statusFact = "Stopping"
                    }
                    live.state == "CANCELLED" -> {
                        title = "Sandbox cancelled"
                        summary = if (stopWord != null) "Left queue · $stopWord" else "Left queue · cancelled"
                        statusFact = if (stopWord != null) "Cancelled: $stopWord" else "Cancelled"
                    }
                    live.state == "FAILED" -> {
                        title = "Sandbox failed"
                        summary = if (failureReason.isNotEmpty()) firstSentence(failureReason) else "Left queue · failed"
                        tone = OrbitEventTone.ERROR
                        statusFact = if (failureReason.isNotEmpty()) "Failed: $failureReason" else "Failed"
                    }
                    live.state == "PURGED" && live.kind != "ANDROID" -> {
                        title = "Sandbox deleted"
                        summary = "Left queue · deleted"
                        statusFact = "Deleted"
                    }
                    live.state == "PURGED" -> {
                        title = "Sandbox stopped"
                        summary = if (stopWord != null) "Left queue · $stopWord" else "Left queue · device discarded"
                        statusFact = if (stopWord != null) "Stopped: $stopWord · device discarded" else "Stopped · device discarded"
                    }
                    else -> {
                        title = "Sandbox stopped"
                        summary = if (stopWord != null) "Left queue · $stopWord" else "Left queue · stopped"
                        statusFact = if (stopWord != null) "Stopped: $stopWord" else "Stopped"
                    }
                }
                return OrbitWrittenNotice(
                    title = title,
                    summary = summary,
                    tone = tone,
                    kind = OrbitEventKind.SANDBOX,
                    facts = listOf(
                        OrbitEventFact("Status", statusFact),
                        OrbitEventFact("Sandbox", id, mono = true, sandboxId = id),
                    ),
                )
            }

            val detail = m.groupValues[1].trim()
            val pos = Regex("""Position\s+(\d+)\.""").find(detail)?.groupValues?.get(1)
            val deadlineIso = Regex("""still no room at\s+(\d{4}-\d{2}-\d{2}T\S+?),""").find(detail)?.groupValues?.get(1)
            val deadline = deadlineIso?.let { formatMaybeIso(it, now, zone) }
            val facts = buildList {
                if (pos != null) add(OrbitEventFact("Queue position", "#$pos"))
                add(OrbitEventFact("Status", "Waiting for room on Orbit Cloud"))
                if (!deadline.isNullOrEmpty()) add(OrbitEventFact("Timeout", deadline))
                add(OrbitEventFact("Sandbox", id, mono = true, sandboxId = id))
            }
            return OrbitWrittenNotice(
                title = "Sandbox queued",
                summary = if (pos != null) "Position $pos · waiting for room" else "Waiting for room",
                tone = OrbitEventTone.NEUTRAL,
                kind = OrbitEventKind.SANDBOX,
                facts = facts,
            )
        }

        ttlRegex.find(rest)?.let { m ->
            val stopsAt = formatMaybeIso(m.groupValues[1], now, zone)
            val duration = m.groupValues[2].trim()
            return OrbitWrittenNotice(
                title = "Sandbox stopping soon",
                summary = "in $duration · files kept",
                tone = OrbitEventTone.WARN,
                kind = OrbitEventKind.SANDBOX,
                facts = listOf(
                    OrbitEventFact("Stops at", "$stopsAt (in $duration)"),
                    OrbitEventFact("Files", "Kept"),
                    OrbitEventFact("Sandbox", id, mono = true, sandboxId = id),
                ),
            )
        }

        idleRegex.find(rest)?.let { m ->
            val since = formatMaybeIso(m.groupValues[1], now, zone)
            val stopsAt = formatMaybeIso(m.groupValues[2], now, zone)
            val duration = m.groupValues[3].trim()
            return OrbitWrittenNotice(
                title = "Sandbox idle",
                summary = "stops in $duration · files kept",
                tone = OrbitEventTone.WARN,
                kind = OrbitEventKind.SANDBOX,
                facts = listOf(
                    OrbitEventFact("Idle since", since),
                    OrbitEventFact("Stops at", "$stopsAt (in $duration)"),
                    OrbitEventFact("Files", "Kept"),
                    OrbitEventFact("Sandbox", id, mono = true, sandboxId = id),
                ),
            )
        }

        oomRegex.find(rest)?.let { m ->
            val mem = m.groupValues[1].trim()
            return OrbitWrittenNotice(
                title = "Sandbox out of memory",
                summary = "stopped at $mem · files kept",
                tone = OrbitEventTone.ERROR,
                kind = OrbitEventKind.SANDBOX,
                facts = listOf(
                    OrbitEventFact("Memory limit", mem),
                    OrbitEventFact("Files", "Kept — wake with more CPU"),
                    OrbitEventFact("Sandbox", id, mono = true, sandboxId = id),
                ),
            )
        }

        failedRegex.matchEntire(rest)?.let { m ->
            val reason = m.groupValues[1].trim()
            return OrbitWrittenNotice(
                title = "Sandbox failed",
                summary = firstSentence(reason),
                tone = OrbitEventTone.ERROR,
                kind = OrbitEventKind.SANDBOX,
                facts = listOf(
                    OrbitEventFact("Reason", reason),
                    OrbitEventFact("Sandbox", id, mono = true, sandboxId = id),
                ),
            )
        }

        notWokenRegex.matchEntire(rest)?.let { m ->
            val reason = m.groupValues[1].trim()
            return OrbitWrittenNotice(
                title = "Sandbox not woken",
                summary = firstSentence(reason),
                tone = OrbitEventTone.ERROR,
                kind = OrbitEventKind.SANDBOX,
                facts = listOf(
                    OrbitEventFact("Reason", reason),
                    OrbitEventFact("Sandbox", id, mono = true, sandboxId = id),
                ),
            )
        }

        return null
    }

    /** Parse reply-file self-fix wakes written by `runner-go/reply_attachments.go`. */
    fun parseReplyFileWakeNotice(text: String): OrbitWrittenNotice? {
        val m = replyWakeRegex.matchEntire(text.trim()) ?: return null
        val clauses = m.groupValues[1].split(Regex(""";\s*""")).map { it.trim() }.filter { it.isNotEmpty() }
        val missing = mutableListOf<String>()
        val outside = mutableListOf<String>()
        val other = mutableListOf<String>()

        for (clause in clauses) {
            Regex("""^([\s\S]+?)\s+does not exist$""").matchEntire(clause)?.let { cm ->
                missing += backtickedPaths(cm.groupValues[1]); continue
            }
            Regex("""^([\s\S]+?)\s+is outside the directories a reply can link from$""").matchEntire(clause)?.let { co ->
                outside += backtickedPaths(co.groupValues[1]); continue
            }
            other += clause.replace("`", "")
        }

        val total = missing.size + outside.size
        val summary = when {
            total == 1 -> if (missing.size == 1) "${missing[0]} · file not found" else "${outside[0]} · outside allowed folders"
            total > 1 -> "$total files couldn’t be attached"
            else -> other.joinToString("; ").ifEmpty { "Unreachable file link" }
        }
        val facts = buildList {
            if (missing.isNotEmpty()) add(OrbitEventFact("File not found", missing.joinToString(", "), mono = true))
            if (outside.isNotEmpty()) add(OrbitEventFact("Outside allowed folders", outside.joinToString(", "), mono = true))
            if (other.isNotEmpty() && isEmpty()) add(OrbitEventFact("Issue", other.joinToString("; ")))
            add(OrbitEventFact("Next step", "Orbit asked the agent to copy and re-link"))
        }
        return OrbitWrittenNotice(
            title = "Reply link couldn’t be attached",
            summary = summary,
            tone = OrbitEventTone.WARN,
            kind = OrbitEventKind.REPLY_FILE,
            facts = facts,
        )
    }

    private fun formatMaybeIso(raw: String, now: Instant, zone: ZoneId): String {
        val trimmed = raw.trim().trimEnd('.', ',', ';')
        if (isoRegex.matches(trimmed)) {
            OwnerReview.receiptTime(trimmed, now, zone)?.takeIf { it.isNotEmpty() }?.let { return it }
        }
        return trimmed
    }

    private fun firstSentence(text: String): String {
        val clean = text.replace(Regex("""\s+"""), " ").trim()
        val m = Regex("""^(.+?[.!?])(?:\s|$)""").find(clean)
        return (m?.groupValues?.get(1) ?: clean).removeSuffix(".").trim()
    }

    private fun backtickedPaths(segment: String): List<String> {
        val found = backtickRegex.findAll(segment).map { it.groupValues[1].trim() }.filter { it.isNotEmpty() }.toList()
        if (found.isNotEmpty()) return found
        val fallback = segment.trim()
        return if (fallback.isNotEmpty()) listOf(fallback) else emptyList()
    }
}
