package io.orbitd.android.core.landing

import io.orbitd.android.core.cards.BackgroundWakeCard
import io.orbitd.android.core.cards.SpanWords
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Projects
import kotlinx.serialization.Serializable

/** One chunk of a check's output (`ProjectIntegrationLogEntry`), already redacted by the runner. */
@Serializable
data class LandingLogEntry(
    val claim: Int = 0,
    val round: Int = 0,
    val check: Check = Check(),
    /** The chunk's number within this check, from 0. */
    val seq: Int = 0,
    val text: String = "",
    val at: String = "",
) {
    @Serializable
    data class Check(val name: String = "", val index: Int = 0)
}

/** One page of a check's output, as `GET /sessions/:id/landing/log` serves it. */
@Serializable
data class LandingLogPage(val entries: List<LandingLogEntry> = emptyList(), val nextCursor: String? = null)

/**
 * What a landing's shell check printed, as lines to draw (web `landingStepLines`, `foldRuns`, `ansiSpans` and `commandPreview`;
 * OrbitKit `LandingStepOutput`).
 */
data class LandingStepOutput(
    val lines: List<String> = emptyList(),
    /** Older lines exist that are not among [lines]. */
    val earlier: Boolean = false,
) {
    /** What the copy button copies. */
    val plainText: String get() = stripAnsi(lines.joinToString("\n"))
    val failureCount: Int get() = lines.count(::isFailureLine)
    /** The line that takes the most columns as drawn: what the output is as wide as, whichever lines are on screen. */
    val widestLine: String by lazy {
        plainText.replace(worktree, "…").split('\n').maxBy { line -> line.length + line.count { it.code >= 0x1100 } }
    }

    /** One drawn line: the newest of a run of [hidden] + 1 lines alike, or a line of its own. */
    data class Line(
        val text: String,
        val hidden: Int,
        /** What the run's lines share, their numbers taken out: what an opened run is remembered by. */
        val shape: String,
        /** The last line of a run the reader opened: where it folds again. */
        val foldable: Boolean,
    )

    /** A piece of a line in one style. Colours are the terminal's eight (0–7) and grey (8). */
    data class Span(
        val text: String,
        val foreground: Int? = null,
        val background: Int? = null,
        val bold: Boolean = false,
        val dim: Boolean = false,
    )

    companion object {
        /** The most lines drawn at once; the server keeps up to 256 KiB of a check's output. */
        private const val MAX_LINES = 1000
        /** How long a running check may print nothing before the foot says when its last line came. */
        private const val QUIET_FROM_SECONDS = 60L

        private val ansi = Regex("""\u001B\[[0-9;?]*[ -/]*[@-~]""")
        private val cutAnsi = Regex("""\u001B(?:\[[0-9;?]*)?$""")
        /** A colour code with or without the escape local-ci's progress lines lost before 2026-12-29. */
        private val colourCode = Regex("""\u001B?\[(\d{1,3}(?:;\d{1,3})*m)(?!\])""")
        private val lineEnd = Regex("""\r+\n""")
        private val failure = Regex("""^\s*(?:FAIL\b|--- FAIL\b|not ok\b|[✕✗×] |(?:[A-Za-z]*Error|error)\b.{0,12}: )""")
        private val setupLine = Regex("""^(#|set\s|cd\s+\S+$|(export\s+)?\w+=(\S*|"[^"]*"|'[^']*'|\$\([^()]*\))$)""")
        /** The folder a landing's checks run in (`integrateScratchPrefix` in src/runner-go/integrate.go). */
        private val worktree = Regex("""(?:/[^\s/'"=:()]+)*/_integrate-[0-9A-Za-z-]+""")
        private val number = Regex("""\d+(?:[.,:]\d+)*""")
        /** What the web's `\s` is, which Java's is not: the shared fixture folds by it. */
        private val blank = Regex("""[\t-\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+""")

        fun stripAnsi(text: String): String = text.replace(ansi, "")

        /** A line that names a failure: a test runner's FAIL or "not ok", or an error with its message. */
        fun isFailureLine(line: String): Boolean = failure.containsMatchIn(stripAnsi(line))

        /** The newest run's lines, from the last gap on: the server drops the middle of a long output. */
        fun of(entries: List<LandingLogEntry>): LandingStepOutput {
            val last = entries.lastOrNull() ?: return LandingStepOutput()
            val run = entries.filter { it.claim == last.claim && it.round == last.round && it.check.index == last.check.index }
            var from = run.lastIndex
            while (from > 0 && run[from - 1].seq + 1 == run[from].seq) from -= 1
            val text = run.drop(from).joinToString("") { it.text }
                .replace(colourCode) { "\u001B[${it.groupValues[1]}" }
                .replace(lineEnd, "\n")
            if (stripAnsi(text).isBlank()) return LandingStepOutput()
            // A progress line redraws itself after a carriage return: what it last said is what a terminal shows.
            val lines = text.removeSuffix("\n").split('\n').map { it.substringAfterLast('\r') }
            return LandingStepOutput(lines.takeLast(MAX_LINES), earlier = from > 0 || lines.size > MAX_LINES)
        }

        /** The line a closed command is known by: the first that does work, else its first. */
        fun commandPreview(command: String): String {
            val lines = command.lines().map(String::trim).filter(String::isNotEmpty)
            return lines.firstOrNull { !setupLine.containsMatchIn(it) } ?: lines.firstOrNull().orEmpty()
        }

        /** The foot of a running check: live, and when its last line came once it has been silent for a minute. */
        fun liveFoot(quietSeconds: Long, l10n: OrbitL10n): String =
            if (quietSeconds < QUIET_FROM_SECONDS) l10n.t(Projects.landingDetailsLive)
            else l10n.t(Projects.landingDetailsLastLine, mapOf("span" to SpanWords.span(BackgroundWakeCard.duration(quietSeconds), l10n)))

        /**
         * Three or more lines in a row that differ only in their numbers, folded to the newest, unless their shape is in [opened].
         * `src/shared/src/job-output-fold.fixture.json` holds this, the web and the runner to the same cases.
         */
        fun fold(lines: List<String>, opened: Set<String>): List<Line> = buildList {
            val shapes = lines.map { it.replace(number, "#").replace(blank, " ").trim(' ') }
            var start = 0
            while (start < lines.size) {
                val shape = shapes[start]
                var end = start + 1
                while (end < lines.size && shapes[end] == shape) end += 1
                val isRun = shape.isNotEmpty() && end - start >= 3
                if (isRun && shape !in opened) add(Line(lines[end - 1], end - start - 1, shape, foldable = false))
                else for (n in start until end) add(Line(lines[n], 0, shape, foldable = isRun && n == end - 1))
                start = end
            }
        }

        /** A line in the styles its colour codes set; every other code is dropped, and the landing's own folder reads "…". */
        fun spans(raw: String): List<Span> = buildList {
            val line = raw.replace(cutAnsi, "")
            var style = Span("")
            var inverse = false
            fun push(text: String) {
                if (text.isEmpty()) return
                val back = if (inverse) style.foreground ?: 7 else style.background
                add(style.copy(text = text.replace(worktree, "…"), foreground = style.foreground.takeIf { back == null }, background = back))
            }
            var from = 0
            for (match in ansi.findAll(line)) {
                push(line.substring(from, match.range.first))
                from = match.range.last + 1
                if (!match.value.endsWith('m')) continue
                val codes = match.value.drop(2).dropLast(1).split(';').map { if (it.isEmpty()) 0 else it.toIntOrNull() ?: -1 }
                var i = 0
                while (i < codes.size) {
                    when (val code = codes[i]) {
                        0 -> { style = Span(""); inverse = false }
                        1 -> style = style.copy(bold = true)
                        2 -> style = style.copy(dim = true)
                        7 -> inverse = true
                        22 -> style = style.copy(bold = false, dim = false)
                        27 -> inverse = false
                        39 -> style = style.copy(foreground = null)
                        49 -> style = style.copy(background = null)
                        // 256-colour and true-colour codes are read past, not drawn.
                        38, 48 -> {
                            style = if (code == 38) style.copy(foreground = null) else style.copy(background = null)
                            i += if (codes.getOrNull(i + 1) == 2) 4 else 2
                        }
                        in 30..37 -> style = style.copy(foreground = code - 30)
                        in 40..47 -> style = style.copy(background = code - 40)
                        in 90..97 -> style = style.copy(foreground = if (code == 90) 8 else code - 90)
                        in 100..107 -> style = style.copy(background = if (code == 100) 8 else code - 100)
                    }
                    i += 1
                }
            }
            push(line.substring(from))
        }
    }
}
