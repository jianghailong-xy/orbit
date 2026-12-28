package io.orbitd.android.projects

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.cards.ProjectsBrief
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.*
import org.junit.Assert.assertNotNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File

/**
 * Group notes in the many state across phone (< 600dp) and wide (>= 600dp) widths, before and after Show all
 * (contract §13.2, §13.7), driven by the shared parity fixture.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1200dp")
class ProjectsBriefGroupNoteTest {
    @get:Rule(order = 0)
    val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }

    @get:Rule(order = 1)
    val compose = createComposeRule()

    private fun manyInput(): ProjectsBrief.Input {
        val path = "src/shared/src/projects-brief.fixture.json"
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, path) }.firstOrNull { it.isFile }
        assertNotNull("$path was not found above ${System.getProperty("user.dir")}", file)
        val root = Wire.json.parseToJsonElement(file!!.readText()).jsonObject
        val found = root["cases"]!!.jsonArray.map { it.jsonObject }.first {
            (it["case"] as? JsonPrimitive)?.contentOrNull == "many: 43 things across 9 projects"
        }
        val o = found["input"]!!.jsonObject
        fun JsonElement?.text() = (this as? JsonPrimitive)?.takeUnless { it is JsonNull }?.contentOrNull
        fun JsonElement?.int() = (this as? JsonPrimitive)?.takeUnless { it is JsonNull }?.intOrNull
        fun item(j: JsonObject) = ProjectsBrief.Item(
            ProjectsBrief.Kind.valueOf(j["kind"].text()!!), j["id"].text()!!, j["waitingSince"].text(),
            j["text"].text(), j["severity"].text(), j["taskCount"].int(), j["gapCount"].int(),
            j["landingCandidateId"].text(), j["promotionId"].text(),
        )
        fun project(j: JsonObject) = ProjectsBrief.Project(
            j["id"].text()!!, j["title"].text()!!, j["mainBranch"].text(), j["lastActivityAt"].text(),
            j["hasCoordinator"]!!.jsonPrimitive.boolean, j["items"]!!.jsonArray.map { item(it.jsonObject) },
        )
        return ProjectsBrief.Input(
            o["projects"]!!.jsonArray.map { project(it.jsonObject) },
            o["now"].text()!!, o["checkedAt"].text()!!,
            o["refreshFailed"]!!.jsonPrimitive.boolean, o["checkedClock"].text()!!,
        )
    }

    @Test fun phoneShowsFirst5WhileCutAndHidesNormalNotes() {
        val input = manyInput()
        compose.setContent {
            OrbitTheme {
                Box(Modifier.fillMaxSize()) {
                    ProjectsBriefPage(input, open = { _, _ -> }, rest = {}, retry = {}, retrying = false)
                }
            }
        }
        compose.onNodeWithTag("brief-group-note:UNDER_WAY").assertTextEquals("first 5 shown")
        compose.onNodeWithTag("brief-group-note:NOT_STARTED").assertDoesNotExist()

        compose.onNodeWithTag("projects-brief").performScrollToNode(hasTestTag("brief-show-all:UNDER_WAY"))
        compose.onNodeWithTag("brief-show-all:UNDER_WAY").performClick()
        compose.onNodeWithTag("projects-brief").performScrollToIndex(0)

        compose.onNodeWithTag("brief-group-note:UNDER_WAY").assertDoesNotExist()
        compose.onNodeWithTag("brief-group-note:NOT_STARTED").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w800dp-h1200dp")
    fun wideShowsFirst5WhileCutAndNormalNoteAfterShowAll() {
        val input = manyInput()
        compose.setContent {
            OrbitTheme {
                Box(Modifier.fillMaxSize()) {
                    ProjectsBriefPage(input, open = { _, _ -> }, rest = {}, retry = {}, retrying = false)
                }
            }
        }
        compose.onNodeWithTag("brief-group-note:UNDER_WAY").assertTextEquals("first 5 shown")
        compose.onNodeWithTag("brief-group-note:NOT_STARTED").assertTextEquals("Start requests · longest wait first")

        compose.onNodeWithTag("projects-brief").performScrollToNode(hasTestTag("brief-show-all:UNDER_WAY"))
        compose.onNodeWithTag("brief-show-all:UNDER_WAY").performClick()
        compose.onNodeWithTag("projects-brief").performScrollToIndex(0)

        compose.onNodeWithTag("brief-group-note:UNDER_WAY")
            .assertTextEquals("blockers, questions, merges and other items on running projects · longest wait first")
        compose.onNodeWithTag("projects-brief").performScrollToNode(hasTestTag("brief-group:NOT_STARTED"))
        compose.onNodeWithTag("brief-group-note:NOT_STARTED").assertTextEquals("Start requests · longest wait first")
    }
}
