package io.orbitd.android.watch

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

/** The Watching strip's sentences, proved against `src/shared/src/watch-strip.fixture.json` — the cases the web
 * (`lib/watches.test.ts`) and OrbitKit (`WatchStripCopyParityTests`) are proved against too, so the three clients
 * cannot drift into different sentences about one wait. The OrbitKit parts that read the web's source files are
 * left to OrbitKit; this holds the same words through the shared fixture, and the strip's fixed words to theirs. */
class WatchStripCopyParityTest {
    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)
    private val fixture = WatchFixture.strip()
    private val now: Instant = WatchTime.parse(fixture["now"]!!.jsonPrimitive.content)!!
    private fun JsonObject.text(key: String) = this[key]!!.jsonPrimitive.content
    private fun JsonObject.cases(key: String) = this[key]!!.jsonArray.map { it.jsonObject }

    /** The strip's fixed words: OrbitKit's declarations, which its parity test holds to the browser's `STRIP_*`. */
    @Test fun theStripsWordsAreOrbitKitsDeclarations() {
        val words = listOf("Watching" to WatchProjection.STRIP_LABEL, "Open task ›" to WatchProjection.STRIP_OPEN_TASK,
            "Open session ›" to WatchProjection.STRIP_OPEN_SESSION, "Open coordinator ›" to WatchProjection.STRIP_OPEN_COORDINATOR,
            "Resumes this session when {condition}." to Projects.watchStripResumes,
            "Paused · resumes this session when {condition}." to Projects.watchStripPaused,
            "its condition is met" to WatchProjection.STRIP_UNREAD,
            "Not checked for {span} — the resume may be late." to WatchProjection.STRIP_NOT_CHECKED)
        val same = mapOf("condition" to "{condition}", "span" to "{span}")
        words.forEach { (english, key) ->
            assertEquals(key, english, en.t(key, same))
            assertNotEquals("$key reads the same in Simplified Chinese", english, zh.t(key, same))
        }
        // OrbitKit's strip draws those keys, and so does this end's projection.
        val root = generateSequence(java.io.File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
            .first { java.io.File(it, "src/macos/OrbitKit/Sources").isDirectory }
        val swift = java.io.File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/WatchProjection.swift").readText()
        words.forEach { (english, key) ->
            val name = "OrbitL10n." + key.substringBefore('.').replaceFirstChar { it.uppercase() } + "." + key.substringAfter('.')
            assertTrue("WatchProjection.swift no longer draws \"$english\" from $name", Regex(Regex.escape(name) + "\\b").containsMatchIn(swift))
        }
        // The leaf verbs the sentence borrows from the browser's `LEAF_COPY`.
        assertEquals(listOf("finishes its turn", "ends", "is moved to Completed or Trash", "asks for an approval", "finishes", "fails", "is done"),
            WatchLeaf.entries.filter { it != WatchLeaf.UNKNOWN }.map { WatchProjection.stripVerb(it, false) })
        assertEquals(listOf("finish their turns", "end", "are moved to Completed or Trash", "ask for an approval", "finish", "fail", "are done"),
            WatchLeaf.entries.filter { it != WatchLeaf.UNKNOWN }.map { WatchProjection.stripVerb(it, true) })
        assertNull(WatchProjection.stripVerb(WatchLeaf.UNKNOWN, false))
        // The header's words over a session parked on a watch (`WATCHING_WORDS`).
        assertEquals("Watching 1 target", WatchProjection.watchingLabel(1))
        assertEquals("Watching 7 targets", WatchProjection.watchingLabel(7))
        assertEquals("Watch paused", WatchSessionSummary.of("S1", listOf(WatchFixture.watch(id = "W1", state = "PAUSED")))!!.word)
        assertEquals("2 watches paused", WatchSessionSummary.of("S1",
            listOf(WatchFixture.watch(id = "W1", state = "PAUSED"), WatchFixture.watch(id = "W2", state = "PAUSED")))!!.word)
    }

    @Test fun eachWatchsSentenceIsTheFixtures() {
        val sentences = fixture.cases("sentences")
        assertTrue(sentences.size > 10)
        sentences.forEach { c ->
            val targets = c["targets"]!!.jsonArray.mapIndexed { index, spec ->
                val parts = spec.jsonPrimitive.content.split(':')
                WatchFixture.target("T$index", kind = parts[0], state = parts.getOrElse(1) { "OBSERVED" })
            }
            val watch = WatchFixture.watch(state = c.text("state"), predicate = c["predicate"]!!.jsonObject, targets = targets, expiresAt = c.text("expiresAt"))
            assertEquals(c.text("case"), c.text("sentence"), WatchProjection.stripSentence(watch, now))
        }
    }

    @Test fun theUncheckedLineIsTheFixtures() {
        fixture.cases("stale").forEach { c ->
            val watch = WatchFixture.watch(state = c.text("state"), lastEvaluatedAt = c["lastEvaluatedAt"]?.jsonPrimitive?.contentOrNull,
                createdAt = c.text("createdAt"))
            assertEquals(c.text("case"), c["line"]?.jsonPrimitive?.contentOrNull, WatchProjection.stripStaleLine(watch, now))
        }
    }

    @Test fun theLinesSentenceOverSeveralTargetsIsTheFixtures() {
        fixture.cases("counts").forEach { c ->
            val targets = c["targets"]!!.jsonArray.mapIndexed { index, t ->
                WatchFixture.target("T$index", kind = t.jsonObject.text("kind"), status = t.jsonObject["status"] as? JsonObject)
            }
            // One watch over them all, so the line counts every one of them.
            val summary = WatchSessionSummary.of("S1", listOf(WatchFixture.watch(targets = targets)))!!
            assertEquals(c.text("case"), c.text("line"), summary.lineParts.joinToString(WatchCountCopy.SEPARATOR) { it.text })
        }
    }

    /** A session list row over a session these watches will resume: the strip's line in one string, and the word
     * its header says — over the same rows the web's `watchingSessions` reads. */
    @Test fun aSessionListRowSaysTheStripsLineAndTheHeadersWord() {
        val rows = fixture.cases("rows")
        assertTrue(rows.size > 8)
        rows.forEach { c ->
            val watches = c["watches"]!!.jsonArray.mapIndexed { index, w ->
                val row = w.jsonObject
                val targets = row["targets"]!!.jsonArray.map { t ->
                    val target = t.jsonObject
                    WatchFixture.target(target.text("id"), kind = target.text("kind"), state = target["state"]?.jsonPrimitive?.content ?: "OBSERVED",
                        title = target.text("title"), status = target["status"] as? JsonObject)
                }
                WatchFixture.watch(id = "W$index", state = row.text("state"), predicate = row["predicate"]!!.jsonObject, targets = targets)
            }
            val summary = WatchSessionSummary.of("S1", watches)!!
            assertEquals(c.text("case"), c.text("line"), summary.rowLine)
            assertEquals(c.text("case"), c.text("word"), summary.word)
        }
    }

    /** A task's run session is a target on that task above the composer and in the session's words: its eye on the task's row, no
     * Watching card of its own, one target where the task and its run are both waited on — the cases the web (`watchedTasks`,
     * `waitsBeyondTasks`, `taskStaleLines`, `watchingSessions`) and OrbitKit (`WatchSessionSummary`) are proved against. */
    @Test fun aTasksRunSessionFoldsIntoThatTaskAsTheFixtureDoes() {
        val fold = fixture.cases("fold")
        assertTrue(fold.size >= 5)
        fold.forEach { c ->
            val case = c.text("case")
            val watches = c["watches"]!!.jsonArray.mapIndexed { index, w ->
                val watch = w.jsonObject
                val targets = watch["targets"]!!.jsonArray.map { t ->
                    val target = t.jsonObject
                    val json = WatchFixture.target(target.text("id"), kind = target.text("kind"), state = target["state"]?.jsonPrimitive?.content ?: "OBSERVED",
                        title = target.text("title"), status = target["status"] as? JsonObject)
                    // The session's task as the case gives it, null included; left out, as an older server leaves it out.
                    target["task"]?.let { JsonObject(json + ("targetTask" to it)) } ?: json
                }
                WatchFixture.watch(id = "W$index", state = watch.text("state"), observer = "OBSERVER", predicate = watch["predicate"]!!.jsonObject,
                    targets = targets, lastEvaluatedAt = watch["lastEvaluatedAt"]?.jsonPrimitive?.contentOrNull, createdAt = watch.text("createdAt"))
            }
            val summary = WatchSessionSummary.of("OBSERVER", watches)!!
            val watched = summary.watchedTasks(now).map {
                buildJsonObject {
                    put("id", it.id); put("title", it.title); put("status", it.standing?.status)
                    put("running", it.standing?.running ?: false); put("queued", it.standing?.queued ?: false); put("stale", it.stale)
                }
            }
            assertEquals(case, c["watchedTasks"]!!.jsonArray.toList(), watched)
            assertEquals(case, c["strip"]!!.jsonArray.map { "W${it.jsonPrimitive.int}" }, summary.beyondTasks?.watches?.map { it.id }.orEmpty())
            assertEquals(case, c["taskStaleLines"]!!.jsonArray.map { it.jsonPrimitive.content }, summary.taskStaleLines(now))
            assertEquals(case, c.text("word"), summary.word)
            assertEquals(case, c.text("line"), summary.rowLine)
            assertNotEquals("$case, in Simplified Chinese", summary.rowLine, summary.rowLine(zh))
        }
    }

    /** A session target's word is the one its own header's glyph says for that run state. */
    @Test fun aSessionTargetsWordIsItsHeadersGlyphs() {
        val words = fixture["sessionWords"]!!.jsonObject
        assertEquals("every run state a session can be in has a word, and no other",
            setOf("QUEUED", "RUNNING", "AWAITING_INPUT", "INTERRUPTED", "SUCCEEDED", "FAILED", "ENDED"), words.keys)
        words.forEach { (state, word) ->
            val target = WatchFixture.watch(targets = listOf(WatchFixture.target("S0", kind = "SESSION", status = WatchFixture.status(state)))).targets[0]
            assertEquals(state, word.jsonPrimitive.content, WatchProjection.stripGlyph(target)?.label)
        }
    }

    /** A session target whose standing carries its row's facts is worded as that row words it: a parked session a wake
     * will resume says Will resume, never "Waiting for your reply" (board docs/mocks/session-display-three-states). */
    @Test fun aSessionTargetWithFactsIsWordedAsItsRow() {
        val cases = fixture["sessionFacts"]!!.jsonArray
        assertTrue(cases.isNotEmpty())
        val tones = mapOf("amber" to WatchSessionGlyph.Tone.WARNING, "red" to WatchSessionGlyph.Tone.ERROR,
            "grey" to WatchSessionGlyph.Tone.NEUTRAL, "green" to WatchSessionGlyph.Tone.SUCCESS, "brand" to WatchSessionGlyph.Tone.BRAND)
        for (element in cases) {
            val c = element.jsonObject
            val status = c.text("status")
            val standing = buildJsonObject {
                c["facts"]!!.jsonObject.forEach { (key, value) -> put(key, value) }
                put("status", status); put("running", status == "RUNNING"); put("queued", status == "QUEUED")
            }
            val target = WatchFixture.watch(targets = listOf(WatchFixture.target("S0", kind = "SESSION", status = standing))).targets[0]
            val glyph = WatchProjection.stripGlyph(target)
            assertEquals(c.text("case"), c.text("word"), glyph?.label)
            assertEquals(c.text("case"), tones[c.text("tone")], glyph?.tone)
        }
    }

    /** A landing target says how its landing stands, never "Waiting for your reply": its run state is AWAITING_INPUT
     * for as long as it is open (board docs/mocks/watch-target-landing-word). */
    @Test fun aLandingTargetsWordIsItsLandings() {
        val words = fixture["landingWords"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content }
        val success = fixture["landingSuccess"]!!.jsonArray.map { it.jsonPrimitive.content }.toSet()
        assertEquals(words, WatchProjection.LANDING_WORDS.mapValues { en.t(it.value) })
        WatchProjection.LANDING_WORDS.values.forEach { assertNotEquals("$it reads the same in Simplified Chinese", en.t(it), zh.t(it)) }
        assertEquals(success, WatchProjection.LANDING_SUCCESS)
        assertEquals(fixture["openCoordinator"]!!.jsonPrimitive.content, en.t(WatchProjection.STRIP_OPEN_COORDINATOR))
        words.forEach { (settled, word) ->
            val json = buildJsonObject {
                WatchFixture.target("S0", kind = "SESSION", status = WatchFixture.status("AWAITING_INPUT")).forEach { (k, v) -> put(k, v) }
                putJsonObject("targetLanding") {
                    put("settledAs", if (settled == "OPEN") null else settled)
                    put("coordinatorSessionId", "C0")
                }
            }
            val target = WatchFixture.watch(targets = listOf(json)).targets[0]
            val glyph = WatchProjection.stripGlyph(target)
            assertEquals(settled, word, glyph?.label)
            assertEquals(settled, if (settled in success) WatchSessionGlyph.Tone.SUCCESS else WatchSessionGlyph.Tone.NEUTRAL, glyph?.tone)
            assertEquals("C0", target.targetLanding?.coordinatorSessionId)
        }
    }
}
