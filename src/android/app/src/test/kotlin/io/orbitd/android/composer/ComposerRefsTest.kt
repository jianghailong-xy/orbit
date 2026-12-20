package io.orbitd.android.composer

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.text.orbitReferenceIconRes
import io.orbitd.android.text.orbitReferenceKind
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant

/** The composer's `@` and `#` rules, as web's lib/composerRefs.test.ts and the SessionComposer blocks state them. */
class ComposerRefsTest {
    private val session = PickedReference(ReferenceKind.SESSION, "34TYUP5wb87XfuYCInJRY")
    private val project = PickedReference(ReferenceKind.PROJECT, "34Tcl0kralZrY8opuLJU4")
    private val task = PickedReference(ReferenceKind.TASK, "34TcwNgAIo6tGUiIKjqnQ")
    private fun json(raw: String) = Wire.json.parseToJsonElement(raw).jsonObject

    @Test fun aQueryRunsFromItsSigilToTheEndOfTheLine() {
        assertEquals("", ComposerRefs.token("@", '@'))
        assertEquals("deploy main", ComposerRefs.token("look at @deploy main", '@'))
        assertEquals("runner", ComposerRefs.token("#runner", '#'))
        // Only at the start or after whitespace: an email address opens nothing.
        assertNull(ComposerRefs.token("mail me@host", '@'))
        // A line already left closes the menu.
        assertNull(ComposerRefs.token("@deploy\n", '@'))
        assertEquals("next", ComposerRefs.token("first line\n#next", '#'))
    }

    @Test fun aQueryStopsAtTheOtherSigilSoTheLastTypedOwnsTheMenu() {
        val text = "#Runner link with @depl"
        assertEquals("depl", ComposerRefs.token(text, '@'))
        assertNull(ComposerRefs.token(text, '#'))
        val back = "@Deploy main #run"
        assertEquals("run", ComposerRefs.token(back, '#'))
        assertNull(ComposerRefs.token(back, '@'))
    }

    @Test fun aPickedChipIsNotAQuerySoTheMenuClosesAfterAPick() {
        val picked = mapOf("Upgrade jerry deployment" to session)
        val after = ComposerRefs.pick("@upg", 4, "Upgrade jerry deployment", session, emptyMap())
        assertNull(ComposerRefs.token(after.text, '@', after.refs))
        assertNull(ComposerRefs.token("see @Upgrade jerry deployment why is it", '@', picked))
        // A new `@` after the chip opens the menu again.
        assertEquals("dep", ComposerRefs.token("@Upgrade jerry deployment and @dep", '@', picked))
        // A `#` with the same words is not the `@` chip.
        assertEquals("Upgrade jerry deployment", ComposerRefs.token("#Upgrade jerry deployment", '#', picked))
    }

    @Test fun theAtListLeavesOutTaskRunsAndTheCurrentSession() {
        val now = Instant.parse("2026-11-28T12:00:00Z").toEpochMilli()
        val hits = listOf(
            json("""{"id":"current","title":"This conversation","taskId":null,"agent":{"name":"orbit-ws01"}}"""),
            json("""{"id":"run","title":"Task: build it","taskId":"t1","agent":{"name":"orbit-ws01"}}"""),
            json("""{"id":"a","title":"Deploy main to staging","taskId":null,"phase":"RUNNING","agent":{"name":"orbit-prod"},"lastTurnAt":"2026-11-28T11:48:00Z"}"""),
            json("""{"id":"b","title":"Claude region check","lastTurnOutcome":"FAILED","agent":{"name":"mac-mini"},"lastTurnAt":"2026-11-28T09:00:00Z"}"""),
            json("""{"id":"c","title":"Coordinator · Runner link","waitingOn":"PERSON","matchField":"branch","snippet":"orbit/runner-link","createdAt":"2026-11-27T10:00:00Z"}"""),
            json("""{"id":"d","title":"","agent":{"name":"x"}}"""),
            json("""{"id":"e","title":"Old","agent":{"name":"orbit-ws04"},"lastTurnAt":"2026-11-23T10:00:00Z"}"""),
        )
        val rows = ComposerRefs.sessionRows(hits, "current", now)
        assertEquals(listOf("a", "b", "c", "e"), rows.map { it.ref.id })
        assertTrue(rows.all { it.round && it.ref.kind == ReferenceKind.SESSION })
        assertEquals(listOf(ComposerRefs.Tone.RUN, ComposerRefs.Tone.FAIL, ComposerRefs.Tone.WAIT, ComposerRefs.Tone.IDLE), rows.map { it.tone })
        assertEquals(listOf("Running", "Failed", "Waiting on you", null), rows.map { it.state })
        assertEquals(listOf("orbit-prod", "mac-mini", "branch orbit/runner-link", "orbit-ws04"), rows.map { it.sub })
        assertEquals(listOf("12m", "3h", "Yesterday", "5d"), rows.map { it.time })
        // The current session in either spelling of its id.
        val uuid = "01a0cc01-771c-767d-846b-8fddfa669490"
        assertTrue(ComposerRefs.sessionRows(listOf(json("""{"id":"${ObjectId.toPublic(uuid)}","title":"Me"}""")), uuid, now).isEmpty())
    }

    @Test fun theHashListPutsTheOwnProjectFirstThenTasksOnceTyped() {
        val now = Instant.parse("2026-11-28T12:00:00Z").toEpochMilli()
        val projects = listOf(
            json("""{"id":"p1","title":"Runner link hardening","lastActivityAt":"2026-11-28T11:59:30Z","buckets":{"running":2},"taskCounts":{"done":3,"failed":0,"total":8}}"""),
            json("""{"id":"p2","title":"Help center","lastActivityAt":"2026-11-20T10:00:00Z","taskCounts":{"done":5,"failed":1,"total":5}}"""),
            json("""{"id":"p3","title":"Stable list order","lastActivityAt":"2026-11-28T09:00:00Z"}"""),
        )
        val blank = ComposerRefs.projectRows(projects, "p2", "", listOf(json("""{"id":"t","title":"Runner task"}""")), now)
        assertEquals(listOf("p2", "p1", "p3"), blank.map { it.ref.id })
        assertEquals("This conversation's project · 5 of 5 tasks done", blank[0].sub)
        assertEquals("Project · 3 of 8 tasks done", blank[1].sub)
        assertEquals("Running", blank[1].state)
        assertEquals("now", blank[1].time)
        assertTrue(blank.none { it.round })
        val typed = ComposerRefs.projectRows(projects, "p2", "runner", (1..6).map { json("""{"id":"t$it","title":"Runner task $it"}""") }, now)
        assertEquals(listOf("p1", "t1", "t2", "t3", "t4"), typed.map { it.ref.id })
        assertEquals(ReferenceKind.TASK, typed[1].ref.kind)
        assertEquals("Task", typed[1].sub)
    }

    @Test fun aPickReplacesOnlyTheTrailingQuery() {
        val picked = ComposerRefs.pick("see #Runner then @depl", 22, "Deploy main to staging", session, emptyMap())
        assertEquals("see #Runner then @Deploy main to staging ", picked.text)
        assertEquals(picked.text.length, picked.caret)
        assertEquals(session, picked.refs["Deploy main to staging"])
        // At the caret, with what follows it kept.
        val mid = ComposerRefs.pick("why @dep and more", 8, "Deploy", session, emptyMap())
        assertEquals("why @Deploy  and more", mid.text)
        assertEquals(12, mid.caret)
        // A `$` in a title is a `$`.
        assertEquals("#Cost \$5 ", ComposerRefs.pick("#co", 3, "Cost \$5", project, emptyMap()).text)
    }

    @Test fun sendMaterialisesEachKindWithEscapedBrackets() {
        val refs = mapOf("Deploy main" to session, "[W 009/250] Runner" to project, "Fix login" to task)
        val text = "look at @Deploy main and #[W 009/250] Runner, then #Fix login"
        assertEquals("look at [Deploy main](orbit-session:34TYUP5wb87XfuYCInJRY) and " +
            "[\\[W 009/250\\] Runner](orbit-project:34Tcl0kralZrY8opuLJU4), then [Fix login](orbit-task:34TcwNgAIo6tGUiIKjqnQ)",
            ComposerRefs.materialize(text, refs))
        // The sigil is the kind's: `#Deploy main` is not the picked session.
        assertEquals("#Deploy main", ComposerRefs.materialize("#Deploy main", refs))
        // An edited chip goes out as the literal text.
        assertEquals("@Deplyo main", ComposerRefs.materialize("@Deplyo main", refs))
        // Longest first: a title that is a prefix of another resolves to the one picked.
        val prefixed = mapOf("W 9" to task, "W 9 → WARC" to PickedReference(ReferenceKind.TASK, "other"))
        assertEquals("[W 9 → WARC](orbit-task:other)", ComposerRefs.materialize("#W 9 → WARC", prefixed))
    }

    @Test fun oneKeystrokeDeletesTheWholeChipAndItsSpace() {
        val refs = mapOf("Deploy main" to session)
        val text = "see @Deploy main why"
        // Backspace at the chip's end, or just after its space.
        assertEquals(4 until 17, ComposerRefs.deletionRange(text, refs, 16, forward = false))
        assertEquals(4 until 17, ComposerRefs.deletionRange(text, refs, 17, forward = false))
        // Forward delete at its start.
        assertEquals(4 until 17, ComposerRefs.deletionRange(text, refs, 4, forward = true))
        // Inside it, or a plain word: one character, as usual.
        assertNull(ComposerRefs.deletionRange(text, refs, 10, forward = false))
        assertNull(ComposerRefs.deletionRange(text, refs, 20, forward = false))
        // A chip at the very end, with no space after it.
        assertEquals(0 until 12, ComposerRefs.deletionRange("@Deploy main", refs, 12, forward = false))
    }

    @Test fun aKeyboardDeleteTouchingAChipTakesItWhole() {
        val refs = mapOf("Deploy main" to session)
        val text = "see @Deploy main why"
        // The keyboard's backspace after the chip's space removed the space only; the chip goes with it.
        val back = ComposerRefs.chipDeletion(text, 17, text.removeRange(16, 17), 16, refs)!!
        assertEquals("see why", back.text)
        assertEquals(4, back.caret)
        // Forward delete at its start.
        val forward = ComposerRefs.chipDeletion(text, 4, text.removeRange(4, 5), 4, refs)!!
        assertEquals("see why", forward.text)
        // Editing inside the chip leaves it to be plain text.
        assertNull(ComposerRefs.chipDeletion(text, 10, text.removeRange(9, 10), 9, refs))
        // Typing is not a deletion.
        assertNull(ComposerRefs.chipDeletion(text, 20, "$text!", 21, refs))
    }

    @Test fun aPastedSessionUrlResolvesToASessionChip() {
        val fixture = File("../../shared/src/orbit-link.fixture.json").takeIf { it.exists() } ?: File("../src/shared/src/orbit-link.fixture.json")
        val root = Wire.json.parseToJsonElement(fixture.readText()).jsonObject
        val server = "https://" + root.getValue("host").jsonPrimitive.content
        val cards = root.getValue("cases").jsonArray.map { it.jsonObject }.filter { it["host"] == null }.flatMap { c ->
            c.getValue("blocks").jsonArray.mapNotNull { it.jsonObject["card"] as? JsonObject }.filter { it["url"] != null }
        }
        val sessions = cards.filter { it.getValue("kind").jsonPrimitive.content == "session" }
        assertTrue(sessions.isNotEmpty())
        for (card in sessions) {
            val url = card.getValue("url").jsonPrimitive.content
            val before = "please look at "
            val link = ComposerRefs.pastedLink(before, before + url, server)!!
            assertEquals(url, link.url)
            assertEquals(ReferenceKind.SESSION, link.kind)
            assertEquals(card.getValue("id").jsonPrimitive.content, link.canonicalId)
            val preview = json("""{"kind":"session","id":"${link.id}","state":"ok","session":{"title":"Deploy main to staging"}}""")
            val chip = ComposerRefs.chipPasted(before + url, (before + url).length, link, ComposerRefs.previewTitle(preview)!!, emptyMap())!!
            assertEquals("please look at @Deploy main to staging", chip.text)
            assertEquals(chip.text.length, chip.caret)
            assertEquals("please look at [Deploy main to staging](orbit-session:${ObjectId.toPublic(link.canonicalId)})",
                ComposerRefs.materialize(chip.text, chip.refs))
        }
        // A project or task page becomes a `#` chip; a list, another server, or prose around the URL stays text.
        val project = cards.first { it.getValue("kind").jsonPrimitive.content == "project" }.getValue("url").jsonPrimitive.content
        assertEquals(ReferenceKind.PROJECT, ComposerRefs.pastedLink("", project, server)!!.kind)
        val list = cards.first { it.getValue("kind").jsonPrimitive.content == "list" }.getValue("url").jsonPrimitive.content
        assertNull(ComposerRefs.pastedLink("", list, server))
        assertNull(ComposerRefs.pastedLink("", "https://elsewhere.io/sessions/34TYUP5wb87XfuYCInJRY", server))
        assertNull(ComposerRefs.pastedLink("", "see https://orbitd.io/sessions/34TYUP5wb87XfuYCInJRY", server))
        // A preview that could not be read leaves the URL.
        assertNull(ComposerRefs.previewTitle(json("""{"kind":"session","id":"x","state":"unavailable"}""")))
    }

    @Test fun theNothingLineLastsUntilTheQueryHasThreeWords() {
        assertTrue(ComposerRefs.showsEmpty("dep"))
        assertTrue(ComposerRefs.showsEmpty("deploy main"))
        assertTrue(!ComposerRefs.showsEmpty("deploy main now"))
        assertEquals(2 until 5, ComposerRefs.matched("a Deploy", "dep"))
    }

    @Test fun chipTransformationHidesSigilWithoutPillAndRoundTripsOffsets() {
        val brand = Color(0xFF3370FF)
        val refs = mapOf("Deploy main" to session, "Runner" to project)
        val raw = "See @Deploy main and #Runner now"
        val transformed = ChipTransformation(refs, brand).filter(AnnotatedString(raw))

        assertEquals("See @\u00A0Deploy main and #\u00A0Runner now", transformed.text.text)
        // No pill background on any span; sigil+gap is transparent, title is brand blue.
        assertTrue(transformed.text.spanStyles.all { it.item.background == Color.Unspecified })
        val transparentSpans = transformed.text.spanStyles.filter { it.item.color == Color.Transparent }
        val brandSpans = transformed.text.spanStyles.filter { it.item.color == brand }
        assertEquals(listOf("@\u00A0", "#\u00A0"), transparentSpans.map { transformed.text.text.substring(it.start, it.end) })
        assertEquals(listOf("Deploy main", "Runner"), brandSpans.map { transformed.text.text.substring(it.start, it.end) })

        // Offset mapping is monotonic, within bounds, and round-trips every original offset.
        val map = transformed.offsetMapping
        var prevTrans = -1
        for (o in 0..raw.length) {
            val t = map.originalToTransformed(o)
            assertTrue("offset $o -> $t out of bounds", t in 0..transformed.text.length)
            assertTrue("offset $o not monotonic", t >= prevTrans)
            assertEquals("round-trip failed for $o", o, map.transformedToOriginal(t))
            prevTrans = t
        }
        var prevOrig = -1
        for (t in 0..transformed.text.length) {
            val o = map.transformedToOriginal(t)
            assertTrue("transformed $t -> $o out of bounds", o in 0..raw.length)
            assertTrue("transformed $t not monotonic", o >= prevOrig)
            prevOrig = o
        }

        val chips = ChipTransformation.visualChips(raw, refs)
        assertEquals(listOf(ReferenceKind.SESSION, ReferenceKind.PROJECT), chips.map { it.kind })
        assertEquals(listOf(4 to 6, 22 to 24), chips.map { it.sigilStart to it.sigilEnd })
    }

    @Test fun inlineOrbitReferenceSchemesResolveToKindIcons() {
        for (kind in listOf("session", "task", "project", "list", "workspace", "machine")) {
            assertEquals(kind, orbitReferenceKind("orbit-$kind:34TYUP5wb87XfuYCInJRY"))
            assertTrue("missing icon for $kind", orbitReferenceIconRes(kind) != null)
        }
        assertNull(orbitReferenceKind("orbit-drive:34TYUP5wb87XfuYCInJRY"))
        assertNull(orbitReferenceKind("orbit-settings:translation"))
        assertNull(orbitReferenceKind("https://orbit.example.com/sessions/abc"))
    }
}
