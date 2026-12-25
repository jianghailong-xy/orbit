package io.orbitd.android.core.cards

import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * The Brief draws what the shared rule says (contract §13, revision 49). `ProjectsBrief` is a hand copy of @orbit/shared
 * `projects-brief.ts`, and `src/shared/src/projects-brief.fixture.json` is the contract: projects-brief.spec.ts proves the browser's
 * rule against it, OrbitKit its own, and this proves Android's against the same file, case by case — every group, row, line and
 * state, compared as JSON with the fixture's `expect`. A missing fixture is a failure, never a skip.
 */
class ProjectsBriefParityTest {
    private val fixture: JsonObject by lazy {
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, FIXTURE) }.firstOrNull { it.isFile }
        assertNotNull("$FIXTURE was not found above ${System.getProperty("user.dir")}. The Brief is drawn the same way on every client " +
            "only while all of them read this file; if it moved, move this check with it rather than deleting it.", file)
        Wire.json.parseToJsonElement(file!!.readText()).jsonObject
    }
    private val cases get() = fixture["cases"]!!.jsonArray.map { it.jsonObject }
    private fun JsonElement?.text() = (this as? JsonPrimitive)?.takeUnless { it is JsonNull }?.contentOrNull
    private fun JsonElement?.int() = (this as? JsonPrimitive)?.takeUnless { it is JsonNull }?.intOrNull

    private fun item(o: JsonObject) = ProjectsBrief.Item(ProjectsBrief.Kind.valueOf(o["kind"].text()!!), o["id"].text()!!, o["waitingSince"].text(),
        o["text"].text(), o["severity"].text(), o["taskCount"].int(), o["gapCount"].int(), o["landingCandidateId"].text(), o["promotionId"].text())
    private fun project(o: JsonObject) = ProjectsBrief.Project(o["id"].text()!!, o["title"].text()!!, o["mainBranch"].text(), o["lastActivityAt"].text(),
        o["hasCoordinator"]!!.jsonPrimitive.boolean, o["items"]!!.jsonArray.map { item(it.jsonObject) })
    private fun input(o: JsonObject) = ProjectsBrief.Input(o["projects"]!!.jsonArray.map { project(it.jsonObject) }, o["now"].text()!!,
        o["checkedAt"].text()!!, o["refreshFailed"]!!.jsonPrimitive.boolean, o["checkedClock"].text()!!)

    /** Android's view, in the fixture's shape (`BriefView`). */
    private fun target(t: ProjectsBrief.Target?): JsonElement = when (t) {
        null -> JsonNull
        is ProjectsBrief.Target.ProjectPage -> buildJsonObject { put("surface", "PROJECT_PAGE"); put("projectId", t.projectId); put("anchor", t.anchor) }
        is ProjectsBrief.Target.Coordinator -> buildJsonObject { put("surface", "COORDINATOR"); put("projectId", t.projectId); put("intent", t.intent) }
    }
    private fun row(r: ProjectsBrief.Row) = buildJsonObject {
        put("kind", r.kind.name); put("projectId", r.projectId); put("itemId", r.itemId); put("kindLabel", r.kindLabel)
        put("question", r.question); put("context", r.context); put("more", r.more); put("moreCount", r.moreCount)
        put("button", r.button); put("buttonCompact", r.buttonCompact); put("target", target(r.target))
        put("secondary", r.secondary); put("secondaryTarget", target(r.secondaryTarget))
    }
    private fun json(v: ProjectsBrief.View) = buildJsonObject {
        put("state", v.state.name); put("stale", v.stale)
        put("banner", v.banner?.let { buildJsonObject { put("text", it.text); put("action", it.action) } } ?: JsonNull)
        put("headline", v.headline); put("subline", v.subline)
        put("chips", v.chips?.let { chips -> JsonArray(chips.map { buildJsonObject { put("kind", it.kind?.name ?: "ALL"); put("label", it.label) } }) } ?: JsonNull)
        put("groups", JsonArray(v.groups.map { g ->
            buildJsonObject {
                put("group", g.group.name); put("title", g.title); put("note", g.note); put("count", g.count)
                put("rows", JsonArray(g.rows.map(::row))); put("showAll", g.showAll)
            }
        }))
        put("rest", v.rest?.let { buildJsonObject { put("movedToday", it.movedToday); put("quiet", it.quiet) } } ?: JsonNull)
        put("closing", v.closing); put("checked", v.checked)
    }

    @Test fun everyCaseDrawsTheBriefTheFixtureSays() {
        assertTrue("the fixture lost its cases", cases.size >= 9)
        for (c in cases) {
            val expected = c["expect"]!!.jsonObject
            val actual = json(ProjectsBrief.view(input(c["input"]!!.jsonObject)))
            // Key by key first, so a failure names the part that drifted rather than dumping two whole pages.
            for (key in expected.keys) assertEquals("${c["case"].text()} · $key", expected[key], actual[key])
            assertEquals(c["case"].text(), expected, actual)
        }
    }

    @Test fun everyStateHasACase() {
        val states = cases.map { it["expect"]!!.jsonObject }.map { it["state"].text() to it["stale"]!!.jsonPrimitive.boolean }.toSet()
        assertTrue(states.toString(), ("NORMAL" to false) in states)
        assertTrue(states.toString(), ("ZERO" to false) in states)
        assertTrue(states.toString(), ("MANY" to false) in states)
        assertTrue(states.toString(), states.any { it.second })
    }

    @Test fun everyRuleHasACaseAndTheConstantsAreTheFixtures() {
        val rules = fixture["rules"]!!.jsonObject.keys
        val covered = cases.flatMap { c -> c["covers"]!!.jsonArray.map { it.text()!! } }.toSet()
        assertTrue("rules no case covers: ${rules - covered}", covered.containsAll(rules))
        assertEquals(fixture["order"]!!.jsonObject["kinds"]!!.jsonArray.map { it.text() }, ProjectsBrief.Kind.entries.map { it.name })
        val limits = fixture["limits"]!!.jsonObject
        assertEquals(limits["perProjectRows"].int(), ProjectsBrief.PER_PROJECT_ROWS)
        assertEquals(limits["groupRows"].int(), ProjectsBrief.GROUP_ROW_LIMIT)
        assertEquals(limits["quietMs"]!!.jsonPrimitive.long, ProjectsBrief.QUIET_MS)
    }

    /** Show all and "+N more" expand to every item of the group, oldest first, each its own row with nothing counted on it. */
    @Test fun uncappedRowsAreEveryItemOldestFirst() {
        val board = input(cases.first()["input"]!!.jsonObject)
        val all = ProjectsBrief.rowsUncapped(board.projects, ProjectsBrief.Group.UNDER_WAY, board.now)
        assertEquals(board.projects.flatMap { it.items }.count { ProjectsBrief.groupOf(it.kind) == ProjectsBrief.Group.UNDER_WAY }, all.size)
        assertTrue(all.all { it.more == null && it.moreCount == 0 })
        assertEquals("ios-perf-blocker-1", all.first().itemId)
    }

    @Test fun agesAndCheckedFollowTheContract() {
        val now = "2026-12-16T18:10:40.000Z"
        assertEquals("<1m", ProjectsBrief.age("2026-12-16T18:10:00.000Z", now))
        assertEquals("20m", ProjectsBrief.age("2026-12-16T17:50:40.000Z", now))
        assertEquals("2h", ProjectsBrief.age("2026-12-16T16:10:40.000Z", now))
        assertEquals("3d", ProjectsBrief.age("2026-12-13T18:10:40.000Z", now))
        assertNull(ProjectsBrief.age("2026-12-17T18:10:40.000Z", now))
        assertNull(ProjectsBrief.age(null, now))
        assertEquals("Checked just now", ProjectsBrief.checked("2026-12-16T18:10:37.000Z", now))
        assertEquals("Checked 40s ago", ProjectsBrief.checked("2026-12-16T18:10:00.000Z", now))
        assertEquals("Checked 2h ago", ProjectsBrief.checked("2026-12-16T16:10:40.000Z", now))
    }

    @Test fun briefLocalizesInZhHans() {
        val board = input(cases.first()["input"]!!.jsonObject)
        val view = ProjectsBrief.view(board, io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.ZH_HANS))
        assertTrue(view.headline.contains("需要你处理"))
        assertEquals(listOf("已在推进的工作", "尚未开始"), view.groups.map { it.title })
        assertEquals("阻塞", view.groups.first().rows.first().kindLabel)
        assertEquals("打开阻塞 ›", view.groups.first().rows.first().button)
        assertEquals("回复协调者", view.groups.first().rows.first().secondary)
        assertEquals("没有其他项目需要你处理。", view.closing)
        assertEquals("40 秒前检查", view.checked)
    }

    private companion object { const val FIXTURE = "src/shared/src/projects-brief.fixture.json" }
}
