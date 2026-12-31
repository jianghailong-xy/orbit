package io.orbitd.android.core.landing

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.protocol.Wire
import java.io.File
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** The cases of the web's `LandingStepOutput.test.tsx` and `job-output-fold.fixture.json`. */
class LandingStepOutputTest {
    private val esc = "\u001B"
    private fun entry(seq: Int, text: String, claim: Int = 1) =
        LandingLogEntry(claim = claim, round = 1, check = LandingLogEntry.Check("LANDING_CHECK", 1), seq = seq, text = text)

    @Test fun joinsChunksKeepsColoursAndWhatAProgressLineLastSaid() {
        assertEquals(LandingStepOutput(listOf("==> gateway", "$esc[32mok$esc[0m", "90%")),
            LandingStepOutput.of(listOf(entry(0, "==> gate"), entry(1, "way\r\n$esc[32mok$esc[0m\n10%\r90%\n"))))
        assertEquals(listOf("js 60s: $esc[32m✓$esc[39m a[0] rate(x[5m])"),
            LandingStepOutput.of(listOf(entry(0, "js 60s: [32m✓[39m a[0] rate(x[5m])\n"))).lines)
    }

    @Test fun startsAfterADroppedMiddleAndShowsTheNewestRunOnly() {
        assertEquals(LandingStepOutput(listOf("tail"), earlier = true), LandingStepOutput.of(listOf(entry(0, "head\n"), entry(9, "tail\n"))))
        assertEquals(listOf("second"), LandingStepOutput.of(listOf(entry(0, "first\n"), entry(0, "second\n", claim = 2))).lines)
        assertEquals(LandingStepOutput(), LandingStepOutput.of(emptyList()))
        assertEquals(LandingStepOutput(), LandingStepOutput.of(listOf(entry(0, "\n\n"))))
    }

    @Test fun namesFailureLines() = assertEquals(listOf(true, true, true, false, false, true, false),
        listOf(" FAIL  x", "--- FAIL: TestA", "not ok 3", "src error", "a.ts(1,2): error TS2322: no", "error TS2322: no", "0 errors: none")
            .map(LandingStepOutput::isFailureLine))

    @Test fun previewsTheFirstLineThatDoesWork() {
        assertEquals("npm test", LandingStepOutput.commandPreview("set -e\n# gate\ncd src/web\nCI=1\nnpm test\n"))
        assertEquals("set -e", LandingStepOutput.commandPreview("set -e"))
    }

    @Test fun drawsColoursAndShortensTheLandingFolder() {
        val spans = LandingStepOutput.spans("a $esc[1;31mbad$esc[0m /root/worktrees/_integrate-42a0/src/x.js $esc[7mi$esc[27m$esc[38;5;9mz")
        assertEquals(listOf("a ", "bad", " …/src/x.js ", "i", "z"), spans.map { it.text })
        assertEquals(listOf(null, 1, null, null, null), spans.map { it.foreground })
        assertEquals(listOf(null, null, null, 7, null), spans.map { it.background })
        assertEquals(listOf(false, true, false, false, false), spans.map { it.bold })
    }

    @Test fun saysWhenASilentCheckLastPrinted() {
        val l10n = OrbitL10n(UiLanguage.EN)
        assertEquals("Live", LandingStepOutput.liveFoot(59, l10n))
        assertTrue(LandingStepOutput.liveFoot(24 * 60, l10n).startsWith("Live · last line 24"))
    }

    @Test fun foldsByTheSharedFixture() {
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, "src/shared/src/job-output-fold.fixture.json") }.first { it.isFile }
        for (case in Wire.json.parseToJsonElement(file.readText()).jsonObject["cases"]!!.jsonArray.map { it.jsonObject }) {
            val lines = case["lines"]!!.jsonArray.map { it.jsonPrimitive.content }
            val folded = case["folded"]!!.jsonArray.map { it.jsonArray[0].jsonPrimitive.content to it.jsonArray[1].jsonPrimitive.int }
            assertEquals(case["name"]!!.jsonPrimitive.content, folded, LandingStepOutput.fold(lines, emptySet()).map { it.text to it.hidden + 1 })
        }
        val opened = LandingStepOutput.fold(listOf("1%", "2%", "3%"), setOf("#%"))
        assertEquals(listOf("1%", "2%", "3%"), opened.map { it.text })
        assertEquals(listOf(false, false, true), opened.map { it.foldable })
    }

    @Test fun theWidestLineIsMeasuredAsDrawn() {
        val folder = "/root/orbit/_integrate-0b1c2d3e4f5a6b7c8d9e/src"
        assertEquals("twelve chars", LandingStepOutput(listOf("\u001B[32mok\u001B[0m", folder, "twelve chars", "ab")).widestLine)
        assertEquals("一二三四", LandingStepOutput(listOf("seven c", "一二三四")).widestLine)
        assertEquals("", LandingStepOutput().widestLine)
    }
}
