package io.orbitd.android.core.landing

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects

/**
 * What a `LANDING_POLICY_CHANGE` proposal changes, word by word (docs/mocks/landing-policy-diff).
 *
 * The same rule as the web's `src/web/src/lib/landingPolicyDiff.ts` (whose header states it) and
 * OrbitKit's `LandingPolicyDiff`; `src/shared/src/landing-policy-diff.fixture.json` is the set of cases
 * all three are proved against. Text is walked in UTF-16 units and cut only at ASCII characters.
 */
sealed interface LandingPolicyDiff {
    /** No policy was sealed before: nothing to compare. */
    data object First : LandingPolicyDiff
    /** The words are the same (blanks may differ). */
    data object Unchanged : LandingPolicyDiff
    data class Changed(val summary: String, val clauses: List<Clause>) : LandingPolicyDiff

    enum class Op(val symbol: String) { KEPT("="), INSERTED("+"), REMOVED("-") }
    data class Run(val op: Op, val text: String)
    /** One clause holding a change: its marker (`(2)`, or `2` for a line numbered `2.`), or null for the opening or a line of a policy without markers. */
    data class Clause(val label: String?, val runs: List<Run>)

    companion object {
        const val LCS_CELL_LIMIT = 1_000_000L
        const val CONTEXT_TOKENS = 12
        const val HEADING_WORDS = 6
        private val BULLETS = setOf("-", "*", "\u2022")
        private const val PEEL = ",;:.!?)"
        private const val GAP = "\u2026 "

        private class Token(val text: String, val key: String, val lineStart: Boolean)
        private class Step(val op: Op, val token: Token)

        private fun isBlank(c: Char) = c == ' ' || c == '\t' || c == '\n' || c == '\r'

        private fun isMarker(word: String): Boolean =
            word.length >= 3 && word.first() == '(' && word.last() == ')' &&
                word.substring(1, word.length - 1).all { it in '0'..'9' }

        private fun tokenize(text: String): List<Token> {
            val out = mutableListOf<Token>()
            var i = 0
            val n = text.length
            if (i < n && isBlank(text[i])) {
                while (i < n && isBlank(text[i])) i++
                out += Token(text.substring(0, i), "", false)
            }
            var blanksFrom = -1 // where the blanks before this word begin; -1 before the first word
            while (i < n) {
                val start = i
                val lineStart = blanksFrom < 0 || (blanksFrom until start).any { text[it] == '\n' || text[it] == '\r' }
                while (i < n && !isBlank(text[i])) i++
                val wordEnd = i
                while (i < n && isBlank(text[i])) i++
                var core = wordEnd
                while (core - start > 1 && text[core - 1] in PEEL && !isMarker(text.substring(start, core))) core--
                val pieces = mutableListOf(start until core)
                for (k in core until wordEnd) pieces += k until k + 1
                pieces.forEachIndexed { index, piece ->
                    val shownEnd = if (index == pieces.lastIndex) i else piece.last + 1
                    out += Token(text.substring(piece.first, shownEnd), text.substring(piece.first, piece.last + 1), lineStart && index == 0)
                }
                blanksFrom = wordEnd
            }
            return out
        }

        /** A kept token as shown: the proposed word with its blanks, or the previous blanks if it has none. */
        private fun kept(previous: Token, proposed: Token): Token {
            val lineStart = previous.lineStart || proposed.lineStart
            return if (proposed.text.length > proposed.key.length) Token(proposed.text, proposed.key, lineStart)
            else Token(previous.text, proposed.key, lineStart)
        }

        private fun script(a: List<Token>, b: List<Token>): List<Step> {
            var head = 0
            while (head < a.size && head < b.size && a[head].key == b[head].key) head++
            var tail = 0
            while (tail < a.size - head && tail < b.size - head && a[a.size - 1 - tail].key == b[b.size - 1 - tail].key) tail++
            val out = mutableListOf<Step>()
            for (k in 0 until head) out += Step(Op.KEPT, kept(a[k], b[k]))
            val left = a.subList(head, a.size - tail)
            val right = b.subList(head, b.size - tail)
            val n = left.size
            val m = right.size
            if (n.toLong() * m > LCS_CELL_LIMIT) {
                left.forEach { out += Step(Op.REMOVED, it) }
                right.forEach { out += Step(Op.INSERTED, it) }
            } else {
                val w = m + 1
                val lcs = IntArray((n + 1) * w)
                for (i in n - 1 downTo 0) for (j in m - 1 downTo 0) {
                    lcs[i * w + j] = if (left[i].key == right[j].key) lcs[(i + 1) * w + j + 1] + 1
                    else maxOf(lcs[(i + 1) * w + j], lcs[i * w + j + 1])
                }
                var i = 0
                var j = 0
                while (i < n && j < m) {
                    when {
                        left[i].key == right[j].key -> { out += Step(Op.KEPT, kept(left[i], right[j])); i++; j++ }
                        lcs[(i + 1) * w + j] >= lcs[i * w + j + 1] -> { out += Step(Op.REMOVED, left[i]); i++ }
                        else -> { out += Step(Op.INSERTED, right[j]); j++ }
                    }
                }
                while (i < n) out += Step(Op.REMOVED, left[i++])
                while (j < m) out += Step(Op.INSERTED, right[j++])
            }
            for (k in 0 until tail) out += Step(Op.KEPT, kept(a[a.size - tail + k], b[b.size - tail + k]))
            return out
        }

        /** Where an unmarked policy's changes are: each changed line's heading, or its number. */
        private sealed interface Place {
            data class Heading(val text: String) : Place
            data class Line(val number: Int) : Place
        }

        /** An unmarked line's heading: the words before a `:` near its start, or null. */
        private fun heading(words: List<String>): String? {
            val rest = if (words.firstOrNull() in BULLETS) words.drop(1) else words
            val colon = rest.take(HEADING_WORDS + 1).indexOf(":")
            return if (colon >= 1) rest.subList(0, colon).joinToString(" ") else null
        }

        /** `a`, `a and b`, `a, b and c`. */
        private fun listed(parts: List<String>, l10n: OrbitL10n): String =
            if (parts.size == 1) parts[0]
            else l10n.t(Projects.landingDiffAnd, mapOf("first" to parts.dropLast(1).joinToString(l10n.t(Projects.landingDiffComma)), "last" to parts.last()))

        private fun summary(hunks: List<List<Op>>, labels: List<String?>, hasMarkers: Boolean, places: List<Place>, l10n: OrbitL10n): String {
            val comma = l10n.t(Projects.landingDiffComma)
            val what = if (hunks.size == 1) {
                val ops = hunks[0]
                l10n.t(when {
                    Op.INSERTED in ops && Op.REMOVED in ops -> Projects.landingDiffReplacement
                    Op.INSERTED in ops -> Projects.landingDiffInsertion
                    else -> Projects.landingDiffRemoval
                })
            } else l10n.t(Projects.landingDiffChanges, mapOf("count" to hunks.size.toString()))
            if (!hasMarkers) {
                if (places.isEmpty()) return what
                val headings = places.filterIsInstance<Place.Heading>().map { l10n.t(Projects.landingDiffHeading, mapOf("heading" to it.text)) }.distinct()
                val lines = places.filterIsInstance<Place.Line>().map { it.number }.distinct()
                val parts = if (lines.isEmpty()) headings
                else headings + l10n.t(if (lines.size == 1) Projects.landingDiffLine else Projects.landingDiffLines, mapOf("list" to lines.joinToString(comma)))
                return l10n.t(Projects.landingDiffIn, mapOf("what" to what, "where" to listed(parts, l10n)))
            }
            val parts = mutableListOf<String>()
            if (null in labels) parts += l10n.t(Projects.landingDiffOpening)
            val numbered = labels.filterNotNull()
            if (numbered.isNotEmpty()) parts += l10n.t(if (numbered.size == 1) Projects.landingDiffClause else Projects.landingDiffClauses,
                mapOf("list" to numbered.joinToString(comma)))
            return l10n.t(Projects.landingDiffIn, mapOf("what" to what, "where" to listed(parts, l10n)))
        }

        /** [l10n] words the summary; the clauses are the policy's own text. */
        fun of(previous: String, proposed: String, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): LandingPolicyDiff {
            if (previous.all(::isBlank)) return First
            val steps = script(tokenize(previous), tokenize(proposed))

            // Clauses, cut at markers from either side; with none, at every line.
            fun markerAt(k: Int): Int {
                val token = steps[k].token
                if (isMarker(token.key)) return 1
                val next = steps.getOrNull(k + 1)?.token?.key
                val digits = token.key.isNotEmpty() && token.key.all { it in '0'..'9' }
                return if (token.lineStart && digits && (next == "." || next == ")")) 2 else 0
            }
            val hasMarkers = steps.indices.any { markerAt(it) > 0 }
            val clauses = mutableListOf(ClauseSteps(null, 0))
            steps.forEachIndexed { k, step ->
                val lead = if (hasMarkers) markerAt(k) else 0
                if (lead > 0) clauses += ClauseSteps(step.token.key, lead)
                else if (!hasMarkers && step.token.lineStart && clauses.last().steps.isNotEmpty()) clauses += ClauseSteps(null, 0)
                clauses.last().steps += step
            }

            val hunks = mutableListOf<MutableList<Op>>()
            var open = false
            for (step in steps) {
                if (step.op == Op.KEPT) { open = false; continue }
                if (!open) { hunks += mutableListOf<Op>(); open = true }
                hunks.last() += step.op
            }
            if (hunks.isEmpty()) return Unchanged

            val changed = clauses.filter { clause -> clause.steps.any { it.op != Op.KEPT } }
            var places = emptyList<Place>()
            if (!hasMarkers) {
                var line = 0
                val lineOf = clauses.map { clause -> if (clause.steps.any { it.token.key.isNotEmpty() }) line += 1; line }
                if (line > 1) {
                    places = changed.map { clause ->
                        val words = clause.steps.filter { it.op != Op.REMOVED && it.token.key.isNotEmpty() }.map { it.token.key }
                        heading(words)?.let { Place.Heading(it) } ?: Place.Line(lineOf[clauses.indexOf(clause)])
                    }
                }
            }
            val shown = changed.map { clause ->
                val runs = mutableListOf<Pair<Op, StringBuilder>>()
                for (step in shorten(clause.steps, clause.lead)) {
                    val last = runs.lastOrNull()
                    if (last != null && last.first == step.op) last.second.append(step.token.text)
                    else runs += step.op to StringBuilder(step.token.text)
                }
                runs.forEachIndexed { k, (op, text) ->
                    if (op == Op.REMOVED && runs.getOrNull(k + 1)?.first == Op.INSERTED && !isBlank(text.last())) text.append(' ')
                }
                val tailText = runs.last().second
                while (tailText.isNotEmpty() && isBlank(tailText.last())) tailText.setLength(tailText.length - 1)
                if (tailText.isEmpty()) runs.removeAt(runs.lastIndex)
                Clause(clause.label, runs.map { (op, text) -> Run(op, text.toString()) })
            }
            return Changed(summary(hunks, changed.map { it.label }, hasMarkers, places, l10n), shown)
        }

        private class ClauseSteps(val label: String?, val lead: Int) { val steps = mutableListOf<Step>() }

        /** A clause's steps with each long stretch of kept tokens cut down to the context beside its changes. */
        private fun shorten(steps: List<Step>, lead: Int): List<Step> {
            val out = steps.subList(0, lead).toMutableList()
            fun gap() {
                val before = out.lastOrNull()?.token?.text ?: ""
                val text = if (before.isEmpty() || isBlank(before.last())) GAP else " $GAP"
                out += Step(Op.KEPT, Token(text, GAP, false))
            }
            var k = lead
            while (k < steps.size) {
                if (steps[k].op != Op.KEPT) { out += steps[k]; k++; continue }
                var end = k
                while (end < steps.size && steps[end].op == Op.KEPT) end++
                val stretch = steps.subList(k, end)
                val head = if (k == lead) 0 else CONTEXT_TOKENS
                val tail = if (end == steps.size) 0 else CONTEXT_TOKENS
                if (stretch.size - head - tail >= CONTEXT_TOKENS) {
                    out += stretch.subList(0, head)
                    gap()
                    out += stretch.subList(stretch.size - tail, stretch.size)
                } else {
                    out += stretch
                }
                k = end
            }
            return out
        }
    }
}
