package io.orbitd.android.reader

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.*

/**
 * UI-free presentation model for a tool call, mirroring OrbitKit's `ToolDisplay.swift` and web's `describeTool`
 * (`src/web/src/components/Transcript.tsx`). Keeps tool name → icon, tone, path split, line-range badge, summary,
 * LCS edit diff, and collapsible monospace output layout unit-testable without Compose.
 */
internal enum class ToolTone { READ, EXEC, WRITE, AGENT, PLAIN }

internal enum class ToolIcon {
    DOC_TEXT, DOC_PLUS, TERMINAL, EDIT, FOLDER, SEARCH, GLOBE, PUZZLE, CHECKLIST, AGENT, WORKFLOW, PLAN, QUESTION, FOLDER_PLUS, WRENCH
}

/** A file path split into its bold leaf filename and dimmed abbreviated parent directory (`…/<dir>/`). */
internal data class PathParts(val base: String, val dir: String)

/** One line of a rendered edit diff (or a GAP marker collapsing unchanged context). */
internal data class DiffLine(val kind: Kind, val text: String, val gapCount: Int = 0) {
    enum class Kind { CTX, ADD, DEL, GAP }
}

/** A diff line paired with hunk-relative old/new gutter line numbers. */
internal data class NumberedDiffLine(val line: DiffLine, val oldNumber: Int?, val newNumber: Int?)

/** The expandable detail under a tool row. */
internal sealed interface ToolBody {
    data object None : ToolBody
    data class Command(val command: String) : ToolBody
    data class Code(val code: String) : ToolBody
    data class Markdown(val text: String) : ToolBody
    data class Diff(val hunks: List<List<DiffLine>>) : ToolBody
}

internal data class ToolDisplay(
    val label: String,
    val icon: ToolIcon,
    val tone: ToolTone,
    val summary: String? = null,
    val summaryMono: Boolean = false,
    val path: PathParts? = null,
    val meta: String? = null,
    val body: ToolBody = ToolBody.None,
    val autoOpen: Boolean = false,
) {
    val hasBody: Boolean get() = body !is ToolBody.None

    /** One-line label used by folded running subagent cards (`SubagentLiveLine`). */
    val liveLine: String get() = path?.let { "$label ${it.base}" }
        ?: summary?.takeIf { it.isNotEmpty() }?.let { "$label $it" }
        ?: label

    companion object {
        private val en = OrbitL10n(UiLanguage.EN)

        fun describe(name: String, input: JsonElement?, id: String, l10n: OrbitL10n = en): ToolDisplay {
            val args = input as? JsonObject ?: JsonObject(emptyMap())
            if (id.startsWith("shell-")) {
                val command = args.str("command").orEmpty()
                val background = (args["run_in_background"] as? JsonPrimitive)?.booleanOrNull == true
                return ToolDisplay(
                    label = "Shell",
                    icon = ToolIcon.TERMINAL,
                    tone = ToolTone.EXEC,
                    summary = command.ifEmpty { null },
                    summaryMono = true,
                    body = if (command.isEmpty() || background) ToolBody.None else ToolBody.Command(command),
                    autoOpen = true,
                )
            }
            return when (name) {
                "Bash" -> {
                    val command = args.str("command").orEmpty()
                    val prose = args.str("description").orEmpty().trim()
                    val bashSummary = if (prose.isEmpty()) shellCommandSummary(command) else prose
                    ToolDisplay(
                        label = "Bash",
                        icon = ToolIcon.TERMINAL,
                        tone = ToolTone.EXEC,
                        summary = bashSummary.ifEmpty { null },
                        summaryMono = prose.isEmpty(),
                        body = if (command.isEmpty()) ToolBody.None else ToolBody.Command(command),
                    )
                }
                "Read" -> ToolDisplay(
                    label = "Read",
                    icon = ToolIcon.DOC_TEXT,
                    tone = ToolTone.READ,
                    path = (args.str("file_path") ?: args.str("path"))?.ifEmpty { null }?.let(::splitPath),
                    meta = lineMeta(args.int("offset"), args.int("limit")),
                )
                "Write" -> {
                    val content = args.str("content")
                    ToolDisplay(
                        label = "Write",
                        icon = ToolIcon.DOC_PLUS,
                        tone = ToolTone.WRITE,
                        path = (args.str("file_path") ?: args.str("path"))?.ifEmpty { null }?.let(::splitPath),
                        body = if (!content.isNullOrEmpty()) ToolBody.Code(content) else ToolBody.None,
                    )
                }
                "Edit" -> {
                    val noSides = args["old_string"] == null && args["new_string"] == null
                    val body = if (noSides) ToolBody.None
                    else ToolBody.Diff(listOf(collapseCtx(lineDiff(args.str("old_string").orEmpty(), args.str("new_string").orEmpty()), ctx = 3)))
                    ToolDisplay(
                        label = "Edit",
                        icon = ToolIcon.EDIT,
                        tone = ToolTone.WRITE,
                        path = (args.str("file_path") ?: args.str("path"))?.ifEmpty { null }?.let(::splitPath),
                        body = body,
                    )
                }
                "apply_patch" -> {
                    val files = (args["files"] as? JsonArray).orEmpty()
                        .mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.ifEmpty { null } }
                    val patch = args.str("patch") ?: args.str("diff")
                    val body = when {
                        !patch.isNullOrEmpty() -> ToolBody.Code(patch)
                        files.isNotEmpty() -> ToolBody.Code(files.joinToString("\n"))
                        else -> ToolBody.None
                    }
                    ToolDisplay(
                        label = "apply_patch",
                        icon = ToolIcon.EDIT,
                        tone = ToolTone.WRITE,
                        path = files.firstOrNull()?.let(::splitPath),
                        meta = if (files.size > 1) l10n.t(Sessions.trayFiles, mapOf("count" to files.size)) else null,
                        body = body,
                    )
                }
                "MultiEdit" -> {
                    val edits = (args["edits"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
                    val hunks = edits.map {
                        collapseCtx(lineDiff(it.str("old_string").orEmpty(), it.str("new_string").orEmpty()), ctx = 3)
                    }
                    ToolDisplay(
                        label = "MultiEdit",
                        icon = ToolIcon.EDIT,
                        tone = ToolTone.WRITE,
                        path = (args.str("file_path") ?: args.str("path"))?.ifEmpty { null }?.let(::splitPath),
                        meta = if (edits.isNotEmpty()) l10n.t(Sessions.transcriptToolEdits, mapOf("count" to edits.size)) else null,
                        body = if (hunks.isEmpty()) ToolBody.None else ToolBody.Diff(hunks),
                    )
                }
                "Glob" -> ToolDisplay(
                    label = "Glob",
                    icon = ToolIcon.FOLDER,
                    tone = ToolTone.READ,
                    summary = joinSummary(args.str("pattern"), args.str("path")),
                    summaryMono = true,
                )
                "Grep" -> ToolDisplay(
                    label = "Grep",
                    icon = ToolIcon.SEARCH,
                    tone = ToolTone.READ,
                    summary = joinSummary(args.str("pattern"), args.str("path"), args.str("glob")),
                    summaryMono = true,
                )
                "TodoWrite" -> ToolDisplay(
                    label = l10n.t(Sessions.transcriptToolTodos),
                    icon = ToolIcon.CHECKLIST,
                    tone = ToolTone.PLAIN,
                    body = todoBody(args["todos"]),
                )
                "WebFetch" -> ToolDisplay(
                    label = "WebFetch",
                    icon = ToolIcon.GLOBE,
                    tone = ToolTone.READ,
                    summary = args.str("url")?.ifEmpty { null },
                    summaryMono = true,
                )
                "WebSearch" -> ToolDisplay(
                    label = "WebSearch",
                    icon = ToolIcon.SEARCH,
                    tone = ToolTone.READ,
                    summary = args.str("query")?.ifEmpty { null },
                )
                "ToolSearch" -> ToolDisplay(
                    label = "ToolSearch",
                    icon = ToolIcon.PUZZLE,
                    tone = ToolTone.READ,
                    summary = args.str("query")?.ifEmpty { null },
                    summaryMono = true,
                )
                "Task", "Agent" -> {
                    val sub = args.str("subagent_type")?.ifEmpty { null }
                    val prompt = args.str("prompt")
                    ToolDisplay(
                        label = sub?.let { "$name · $it" } ?: name,
                        icon = ToolIcon.AGENT,
                        tone = ToolTone.AGENT,
                        summary = args.str("description")?.ifEmpty { null },
                        body = if (!prompt.isNullOrEmpty()) ToolBody.Markdown(prompt) else ToolBody.None,
                    )
                }
                "Workflow" -> {
                    val script = args.str("script")
                    ToolDisplay(
                        label = l10n.t(Sessions.transcriptToolWorkflow),
                        icon = ToolIcon.WORKFLOW,
                        tone = ToolTone.AGENT,
                        summary = TaskProgressCopy.workflowTitle(args, null, null),
                        body = if (!script.isNullOrEmpty()) ToolBody.Code(script) else ToolBody.None,
                    )
                }
                "ExitPlanMode" -> {
                    val plan = args.str("plan")
                    ToolDisplay(
                        label = l10n.t(Sessions.transcriptToolPlan),
                        icon = ToolIcon.PLAN,
                        tone = ToolTone.AGENT,
                        body = if (!plan.isNullOrEmpty()) ToolBody.Markdown(plan) else ToolBody.None,
                        autoOpen = true,
                    )
                }
                "AskUserQuestion" -> ToolDisplay(
                    label = l10n.t(Sessions.approvalQuestion),
                    icon = ToolIcon.QUESTION,
                    tone = ToolTone.AGENT,
                )
                "mcp__orbit__task_create", "mcp__orbit__project_create" -> {
                    val project = name.endsWith("project_create")
                    val title = args.str("title")?.ifEmpty { null }
                    val prose = args.str(if (project) "goal" else "description")
                    ToolDisplay(
                        label = l10n.t(if (project) Sessions.approvalCreateProject else Sessions.approvalCreateTask),
                        icon = if (project) ToolIcon.FOLDER_PLUS else ToolIcon.CHECKLIST,
                        tone = ToolTone.AGENT,
                        summary = title,
                        body = if (!prose.isNullOrEmpty()) ToolBody.Markdown(prose) else ToolBody.None,
                    )
                }
                "mcp__orbit__task_create_batch" -> {
                    val tasks = (args["tasks"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
                    val titles = tasks.mapNotNull { it.str("title")?.ifEmpty { null } }
                    ToolDisplay(
                        label = l10n.t(Sessions.approvalCreateTasks),
                        icon = ToolIcon.WORKFLOW,
                        tone = ToolTone.AGENT,
                        summary = titles.firstOrNull(),
                        meta = if (tasks.isEmpty()) null else "${tasks.size}",
                        body = if (titles.isEmpty()) ToolBody.None else ToolBody.Code(titles.joinToString("\n")),
                    )
                }
                "mcp__orbit__tasklist_propose_dag" -> {
                    val ops = (args["ops"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
                    val added = ops.count { it.str("op") == "add" }
                    val note = args.str("note")?.ifEmpty { null }
                    ToolDisplay(
                        label = l10n.t(Sessions.transcriptToolRestructure),
                        icon = ToolIcon.WORKFLOW,
                        tone = ToolTone.AGENT,
                        summary = note ?: l10n.t(Sessions.transcriptToolEdges, mapOf("added" to added, "removed" to ops.size - added)),
                        meta = if (ops.isEmpty()) null else "${ops.size}",
                    )
                }
                else -> if (name.startsWith("mcp__")) ToolDisplay(
                    label = name.removePrefix("mcp__").replace("__", " · "),
                    icon = ToolIcon.PUZZLE,
                    tone = ToolTone.PLAIN,
                    summary = kvSummary(args),
                    summaryMono = true,
                ) else ToolDisplay(
                    label = name,
                    icon = ToolIcon.WRENCH,
                    tone = ToolTone.PLAIN,
                    summary = kvSummary(args),
                    summaryMono = true,
                )
            }
        }

        /** Split a path into bold leaf filename + dimmed `…/<parent>/` (mirrors OrbitKit `splitPath`). */
        fun splitPath(path: String): PathParts {
            val clean = path.trimEnd('/')
            val cut = clean.lastIndexOf('/')
            if (cut < 0) return PathParts(clean, "")
            val base = clean.substring(cut + 1)
            val segs = clean.substring(0, cut).split('/').filter { it.isNotEmpty() }
            return PathParts(base, if (segs.isEmpty()) "/" else "…/${segs.last()}/")
        }

        /** Read's offset/limit → compact `L240–400` badge (mirrors OrbitKit `lineMeta`). */
        fun lineMeta(offset: Long?, limit: Long?): String? {
            val start = offset ?: 0L
            if (limit != null && limit != 0L) return "L$start–${start + limit}"
            if (start == 0L) return null
            return "L$start+"
        }

        /** Unwrap `/bin/bash -lc "<command>"` and collapse whitespace for single-line Bash summaries. */
        fun shellCommandSummary(command: String): String =
            Steps.shellCommand(command).split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")

        /** Line-level LCS diff, bailing to flat del/add on huge edits (mirrors OrbitKit `lineDiff`). */
        fun lineDiff(oldStr: String, newStr: String): List<DiffLine> {
            val a = oldStr.split('\n')
            val b = newStr.split('\n')
            val n = a.size
            val m = b.size
            if (n.toLong() * m.toLong() > 250_000L) {
                return a.map { DiffLine(DiffLine.Kind.DEL, it) } + b.map { DiffLine(DiffLine.Kind.ADD, it) }
            }
            val dp = Array(n + 1) { IntArray(m + 1) }
            for (x in n - 1 downTo 0) {
                for (y in m - 1 downTo 0) {
                    dp[x][y] = if (a[x] == b[y]) dp[x + 1][y + 1] + 1 else maxOf(dp[x + 1][y], dp[x][y + 1])
                }
            }
            val rows = ArrayList<DiffLine>(n + m)
            var i = 0
            var j = 0
            while (i < n && j < m) {
                if (a[i] == b[j]) { rows += DiffLine(DiffLine.Kind.CTX, a[i]); i++; j++ }
                else if (dp[i + 1][j] >= dp[i][j + 1]) { rows += DiffLine(DiffLine.Kind.DEL, a[i]); i++ }
                else { rows += DiffLine(DiffLine.Kind.ADD, b[j]); j++ }
            }
            while (i < n) { rows += DiffLine(DiffLine.Kind.DEL, a[i]); i++ }
            while (j < m) { rows += DiffLine(DiffLine.Kind.ADD, b[j]); j++ }
            return rows
        }

        /** Collapse long runs of unchanged context, keeping [ctx] lines next to each change. */
        fun collapseCtx(rows: List<DiffLine>, ctx: Int = 3): List<DiffLine> {
            val out = ArrayList<DiffLine>(rows.size)
            var i = 0
            while (i < rows.size) {
                if (rows[i].kind != DiffLine.Kind.CTX) { out += rows[i]; i++; continue }
                var j = i
                while (j < rows.size && rows[j].kind == DiffLine.Kind.CTX) j++
                val runLen = j - i
                val head = if (i == 0) 0 else ctx
                val tail = if (j == rows.size) 0 else ctx
                if (runLen > head + tail + 1) {
                    for (k in 0 until head) out += rows[i + k]
                    out += DiffLine(DiffLine.Kind.GAP, "", gapCount = runLen - head - tail)
                    for (k in (runLen - tail) until runLen) out += rows[i + k]
                } else {
                    for (k in i until j) out += rows[k]
                }
                i = j
            }
            return out
        }

        /** Walk a hunk assigning running old/new line numbers; GAP advances both counters without showing numbers. */
        fun numbered(hunk: List<DiffLine>): List<NumberedDiffLine> {
            var oldNo = 0
            var newNo = 0
            return hunk.map { row ->
                when (row.kind) {
                    DiffLine.Kind.GAP -> { oldNo += row.gapCount; newNo += row.gapCount; NumberedDiffLine(row, null, null) }
                    DiffLine.Kind.CTX -> { oldNo++; newNo++; NumberedDiffLine(row, oldNo, newNo) }
                    DiffLine.Kind.DEL -> { oldNo++; NumberedDiffLine(row, oldNo, null) }
                    DiffLine.Kind.ADD -> { newNo++; NumberedDiffLine(row, null, newNo) }
                }
            }
        }

        private fun joinSummary(vararg vals: String?): String? =
            vals.mapNotNull { it?.ifEmpty { null } }.ifEmpty { null }?.joinToString("  ·  ")

        private fun todoBody(element: JsonElement?): ToolBody {
            val items = (element as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
            if (items.isEmpty()) return ToolBody.None
            val lines = items.map { item ->
                val content = item.str("content") ?: item.str("activeForm") ?: ""
                when (item.str("status")) {
                    "completed" -> "✔ $content"
                    "in_progress" -> "◐ $content"
                    else -> "○ $content"
                }
            }
            return ToolBody.Code(lines.joinToString("\n"))
        }

        private fun kvSummary(args: JsonObject): String? {
            if (args.isEmpty()) return null
            val parts = args.entries.sortedBy { it.key }.mapNotNull { (k, v) ->
                val p = v as? JsonPrimitive ?: return@mapNotNull null
                val s = if (p.isString) p.content else p.contentOrNull ?: return@mapNotNull null
                if (s.isEmpty()) return@mapNotNull null
                "$k: ${if (s.length > 60) s.take(60) + "…" else s}"
            }
            return parts.ifEmpty { null }?.joinToString("  ·  ")
        }

        private fun JsonObject.str(key: String): String? = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
        private fun JsonObject.int(key: String): Long? = (get(key) as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull
    }
}

/**
 * Presentation boundary for raw tool output in a transcript row (port of OrbitKit `MonospaceOutputLayout`).
 * Short outputs (≤ 16 lines and ≤ 4 KiB) render whole; medium outputs expand inline; large outputs (> 80 lines
 * or > 4 KiB) open in [io.orbitd.android.text.LongTextDialog] so Compose never lays out huge blocks in a list cell.
 */
internal class MonospaceOutputLayout(val text: String, val foldLines: Int = PREVIEW_LINE_LIMIT) {
    val lineCount: Int
    val utf8Count: Int
    val previewText: String
    val previewByteClipped: Boolean

    init {
        if (text.isEmpty()) {
            lineCount = 0
            utf8Count = 0
            previewText = ""
            previewByteClipped = false
        } else {
            var seps = 0
            var bytes = 0
            var previewEnd = -1
            var i = 0
            while (i < text.length) {
                val cp = text.codePointAt(i)
                val step = Character.charCount(cp)
                bytes += utf8Width(cp)
                val isSep = when (cp) {
                    '\r'.code -> {
                        if (i + step < text.length && text[i + step] == '\n') {
                            bytes += 1
                            i += 1
                        }
                        true
                    }
                    '\n'.code, 0x0B, 0x0C, 0x85, 0x2028, 0x2029 -> true
                    else -> false
                }
                if (isSep) {
                    seps++
                    if (seps == foldLines) {
                        previewEnd = if (cp == '\r'.code && i > 0 && text[i] == '\n') i - 1 else i
                    }
                }
                i += step
            }
            lineCount = seps + 1
            utf8Count = bytes
            val lineSlice = if (previewEnd >= 0) text.substring(0, previewEnd) else text
            val (capped, clipped) = byteCappedPreview(lineSlice)
            previewText = capped
            previewByteClipped = clipped
        }
    }

    val hiddenLineCount: Int get() = maxOf(0, lineCount - foldLines)
    val isCollapsible: Boolean get() = hiddenLineCount > 0 || previewByteClipped || requiresDedicatedViewer
    val requiresDedicatedViewer: Boolean get() = lineCount > INLINE_LINE_LIMIT || utf8Count > INLINE_BYTE_LIMIT

    fun transcriptText(expanded: Boolean): String = when {
        requiresDedicatedViewer -> previewText
        !isCollapsible -> text
        expanded -> text
        else -> previewText
    }

    fun inlineToggleLabel(expanded: Boolean, l10n: OrbitL10n = en): String = when {
        expanded -> l10n.t(Common.showLess)
        hiddenLineCount > 0 -> l10n.t(Sessions.transcriptOutputShowMore, mapOf("count" to hiddenLineCount))
        else -> l10n.t(Sessions.transcriptJobShowFull)
    }

    fun viewerLabel(l10n: OrbitL10n = en): String =
        if (hiddenLineCount > 0) l10n.t(Sessions.transcriptOutputViewAll, mapOf("count" to lineCount)) else l10n.t(Sessions.transcriptOutputViewFull)

    companion object {
        private val en = OrbitL10n(UiLanguage.EN)
        const val PREVIEW_LINE_LIMIT = 16
        const val PREVIEW_BYTE_LIMIT = 4_096
        const val INLINE_LINE_LIMIT = 80
        const val INLINE_BYTE_LIMIT = 4_096

        private fun byteCappedPreview(source: String): Pair<String, Boolean> {
            var bytes = 0
            var i = 0
            while (i < source.length) {
                val cp = source.codePointAt(i)
                val step = Character.charCount(cp)
                val next = bytes + utf8Width(cp)
                if (next > PREVIEW_BYTE_LIMIT) return source.substring(0, i) + "…" to true
                bytes = next
                i += step
            }
            return source to false
        }

        private fun utf8Width(cp: Int): Int = when {
            cp <= 0x7F -> 1
            cp <= 0x7FF -> 2
            cp <= 0xFFFF -> 3
            else -> 4
        }
    }
}
