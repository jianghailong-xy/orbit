package io.orbitd.android.projects

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.cards.ProjectsBrief
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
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

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w800dp-h1800dp")
class ProjectsBriefViewTest {
    @get:Rule(order = 0)
    val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }

    @get:Rule(order = 1)
    val compose = createComposeRule()

    private val fixture: JsonObject by lazy {
        val path = "src/shared/src/projects-brief.fixture.json"
        val userDir = System.getProperty("user.dir") ?: "."
        val file = generateSequence(File(userDir).absoluteFile) { it.parentFile }
            .map { File(it, path) }.firstOrNull { it.isFile }
        assertNotNull("$path was not found above $userDir", file)
        Wire.json.parseToJsonElement(file!!.readText()).jsonObject
    }

    private fun JsonElement?.text() = (this as? JsonPrimitive)?.takeUnless { it is JsonNull }?.contentOrNull
    private fun JsonElement?.int() = (this as? JsonPrimitive)?.takeUnless { it is JsonNull }?.intOrNull

    private fun item(o: JsonObject) = ProjectsBrief.Item(
        ProjectsBrief.Kind.valueOf(o["kind"].text()!!), o["id"].text()!!, o["waitingSince"].text(),
        o["text"].text(), o["severity"].text(), o["taskCount"].int(), o["gapCount"].int(),
        o["landingCandidateId"].text(), o["promotionId"].text()
    )

    private fun project(o: JsonObject) = ProjectsBrief.Project(
        o["id"].text()!!, o["title"].text()!!, o["mainBranch"].text(), o["lastActivityAt"].text(),
        o["hasCoordinator"]!!.jsonPrimitive.boolean, o["items"]!!.jsonArray.map { item(it.jsonObject) }
    )

    private fun caseInput(prefix: String): ProjectsBrief.Input {
        val found = fixture["cases"]!!.jsonArray.map { it.jsonObject }
            .first { it["case"].text()!!.startsWith(prefix) }["input"]!!.jsonObject
        return ProjectsBrief.Input(
            found["projects"]!!.jsonArray.map { project(it.jsonObject) },
            found["now"].text()!!,
            found["checkedAt"].text()!!,
            found["refreshFailed"]!!.jsonPrimitive.boolean,
            found["checkedClock"].text()!!
        )
    }

    @Test
    fun switchingChipsResetsShowAllExpansion() {
        val many = caseInput("many:")
        compose.setContent {
            OrbitTheme {
                ProjectsBriefPage(input = many, open = { _, _ -> }, rest = {}, retry = {}, retrying = false)
            }
        }

        compose.onNodeWithTag("brief-show-all:UNDER_WAY").performClick()
        compose.onNodeWithTag("brief-show-all:UNDER_WAY").assertDoesNotExist()

        compose.onNodeWithTag("brief-chip:BLOCKER").performClick()
        compose.onNodeWithTag("brief-show-all:UNDER_WAY").assertDoesNotExist()

        compose.onNodeWithTag("brief-chip:ALL").performClick()
        compose.onNodeWithTag("brief-show-all:UNDER_WAY").assertExists()
    }

    @Test
    fun showsAllApplicableRowsWhenRefreshRemovesChipsOrSelectedKind() {
        val many = caseInput("many:")
        val normal = caseInput("normal: the board")
        val inputState = mutableStateOf(many)

        compose.setContent {
            OrbitTheme {
                ProjectsBriefPage(input = inputState.value, open = { _, _ -> }, rest = {}, retry = {}, retrying = false)
            }
        }

        // Select Questions chip, then refresh many -> normal (chips disappear).
        compose.onNodeWithTag("brief-chip:COORDINATOR_QUESTION").performClick()
        compose.onNodeWithTag("brief-group:NOT_STARTED").assertDoesNotExist()

        inputState.value = normal
        compose.waitForIdle()
        compose.onNodeWithTag("brief-chip:COORDINATOR_QUESTION").assertDoesNotExist()
        compose.onNodeWithTag("brief-group:UNDER_WAY").assertExists()
        compose.onNodeWithTag("brief-group:NOT_STARTED").assertExists()

        // Refresh back to many, select Start chip, then remove all START_REQUEST items (chips remain, Start vanishes).
        inputState.value = many
        compose.waitForIdle()
        compose.onNodeWithTag("brief-chip:START_REQUEST").performClick()
        compose.onNodeWithTag("brief-group:UNDER_WAY").assertDoesNotExist()

        inputState.value = many.copy(
            projects = many.projects.map { p ->
                p.copy(items = p.items.filter { it.kind != ProjectsBrief.Kind.START_REQUEST })
            }
        )
        compose.waitForIdle()
        compose.onNodeWithTag("brief-chip:ALL").assertIsSelected()
        compose.onNodeWithTag("brief-group:UNDER_WAY").assertExists()
        compose.onNodeWithTag("brief-group:NOT_STARTED").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w400dp-h500dp")
    fun failedRefreshShowsTheBannerAtTheTopAndHoldsAScrolledReader() {
        val normal = caseInput("normal: the board")
        val inputState = mutableStateOf(normal)
        compose.setContent {
            OrbitTheme {
                ProjectsBriefPage(input = inputState.value, open = { _, _ -> }, rest = {}, retry = {}, retrying = false)
            }
        }

        inputState.value = normal.copy(refreshFailed = true)
        compose.onNodeWithTag("brief-banner").assertIsDisplayed()
        compose.onNodeWithTag("brief-retry").assertIsDisplayed()

        inputState.value = normal
        compose.onNodeWithTag("projects-brief").performScrollToIndex(2)
        val row = "brief-row:${ProjectsBrief.view(normal).groups.first().rows.first().itemId}"
        val before = compose.onNodeWithTag(row).fetchSemanticsNode().positionInRoot
        inputState.value = normal.copy(refreshFailed = true)
        compose.waitForIdle()
        assertEquals(before, compose.onNodeWithTag(row).fetchSemanticsNode().positionInRoot)
        compose.onNodeWithTag("brief-banner").assertIsNotDisplayed()
    }

    @Test
    fun aBlockersSeverityWordIsRedAndAStaleRowsButtonStillOpens() {
        val input = caseInput("normal: the board").copy(refreshFailed = true)
        val blocker = ProjectsBrief.view(input).groups.flatMap { it.rows }.first { it.severity != null }
        val opened = mutableListOf<String>()
        var red = Color.Unspecified
        compose.setContent {
            OrbitTheme {
                red = MaterialTheme.colorScheme.error
                ProjectsBriefPage(input = input, open = { _, row -> opened += row.itemId }, rest = {}, retry = {}, retrying = false)
            }
        }

        val context = compose.onNodeWithTag("brief-row:${blocker.itemId}:context").fetchSemanticsNode().config[SemanticsProperties.Text].single()
        assertEquals(blocker.context, context.text)
        val span = context.spanStyles.single()
        assertEquals(blocker.severity, context.text.substring(span.start, span.end))
        assertEquals(red, span.item.color)

        compose.onNodeWithTag("brief-row:${blocker.itemId}:button").performClick()
        assertEquals(listOf(blocker.itemId), opened)
    }
}
