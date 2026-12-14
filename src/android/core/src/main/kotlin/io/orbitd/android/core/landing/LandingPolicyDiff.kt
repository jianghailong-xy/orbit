package io.orbitd.android.core.landing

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
    /** One clause holding a change: its marker (`(2)`), or null for the text before the first marker. */
    data class Clause(val label: String?, val runs: List<Run>)

    companion object {
        const val LCS_CELL_LIMIT = 1_000_000L
        private const val PEEL = ",;:.!?)"

        private class Token(val text: String, val key: String)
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
                out += Token(text.substring(0, i), "")
            }
            while (i < n) {
                val start = i
                while (i < n && !isBlank(text[i])) i++
                val wordEnd = i
                while (i < n && isBlank(text[i])) i++
                var core = wordEnd
                while (core - start > 1 && text[core - 1] in PEEL && !isMarker(text.substring(start, core))) core--
                val pieces = mutableListOf(start until core)
                for (k in core until wordEnd) pieces += k until k + 1
                pieces.forEachIndexed { index, piece ->
                    val shownEnd = if (index == pieces.lastIndex) i else piece.last + 1
                    out += Token(text.substring(piece.first, shownEnd), text.substring(piece.first, piece.last + 1))
                }
            }
            return out
        }

        /** A kept token as shown: the proposed word with its blanks, or the previous blanks if it has none. */
        private fun kept(previous: Token, proposed: Token): Token =
            if (proposed.text.length > proposed.key.length) proposed else Token(previous.text, proposed.key)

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

        private fun summary(hunks: List<List<Op>>, labels: List<String?>, hasMarkers: Boolean): String {
            val what = if (hunks.size == 1) {
                val ops = hunks[0]
                when {
                    Op.INSERTED in ops && Op.REMOVED in ops -> "1 replacement"
                    Op.INSERTED in ops -> "1 insertion"
                    else -> "1 removal"
                }
            } else "${hunks.size} changes"
            if (!hasMarkers) return what
            val parts = mutableListOf<String>()
            if (null in labels) parts += "the opening"
            val numbered = labels.filterNotNull()
            if (numbered.isNotEmpty()) parts += "${if (numbered.size == 1) "clause" else "clauses"} ${numbered.joinToString(", ")}"
            return "$what in ${parts.joinToString(" and ")}"
        }

        fun of(previous: String, proposed: String): LandingPolicyDiff {
            if (previous.all(::isBlank)) return First
            val steps = script(tokenize(previous), tokenize(proposed))

            val clauses = mutableListOf<Pair<String?, MutableList<Step>>>(null to mutableListOf())
            var hasMarkers = false
            for (step in steps) {
                if (isMarker(step.token.key)) {
                    hasMarkers = true
                    clauses += step.token.key to mutableListOf()
                }
                clauses.last().second += step
            }

            val hunks = mutableListOf<MutableList<Op>>()
            var open = false
            for (step in steps) {
                if (step.op == Op.KEPT) { open = false; continue }
                if (!open) { hunks += mutableListOf<Op>(); open = true }
                hunks.last() += step.op
            }
            if (hunks.isEmpty()) return Unchanged

            val changed = clauses.filter { (_, s) -> s.any { it.op != Op.KEPT } }
            val shown = changed.map { (label, s) ->
                val runs = mutableListOf<Pair<Op, StringBuilder>>()
                for (step in s) {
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
                Clause(label, runs.map { (op, text) -> Run(op, text.toString()) })
            }
            return Changed(summary(hunks, changed.map { it.first }, hasMarkers), shown)
        }
    }
}
