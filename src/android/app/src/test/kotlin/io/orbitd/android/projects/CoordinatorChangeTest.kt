package io.orbitd.android.projects

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Change workspace… (docs/mocks/coordinator-move-workspace 04-change, decision D2: Android only starts a new coordinator): the
 * list's rows and the confirmation's words, held to the web's `lib/coordinatorWorkspace.ts`: the same catalog keys, the English they
 * render, and other words for a Simplified Chinese reader. */
class CoordinatorChangeTest {
    private fun obj(text: String) = Json.parseToJsonElement(text).jsonObject
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src/lib/coordinatorWorkspace.ts").isFile }
    private val web = File(root, "src/web/src/lib/coordinatorWorkspace.ts").readText()

    @Test fun everyWordIsTheWebsCatalogKey() {
        val android = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/projects/CoordinatorChange.kt").readText()
        for (key in listOf("projectChangeButton", "projectChangeTitle", "projectChangeCurrent", "projectRunnerOffline", "projectChangeNewConversation",
            "projectChangeFoot", "projectWorkspaceDisabled", "projectWorkspaceNoRunner", "projectChangeConfirmTitle", "projectChangeCompletesIn",
            "projectChangeCompletes", "projectChangeStaysIn", "projectChangeStays", "projectChangeOpensEmpty", "projectChangeTasksKeep",
            "projectChangeCompleteAndStart", "projectChangeStartIn")) {
            assertTrue("the web no longer draws projects.$key", web.contains("'projects.$key'"))
            assertTrue("CoordinatorChange no longer draws projects.$key", android.contains("Projects.$key"))
        }
        assertTrue(web.contains("cancel: t('common.cancel'),"))
        // The English each renders.
        assertEquals(listOf("Change workspace…", "Change workspace", "Current", "Runner offline", "New conversation",
            "Tasks keep running where they are. Only where the project is coordinated from changes.", "This workspace is disabled.",
            "This workspace has no runner.", "Cancel"),
            listOf(CoordinatorChange.button, CoordinatorChange.title, CoordinatorChange.current, CoordinatorChange.runnerOffline,
                CoordinatorChange.newConversation, CoordinatorChange.foot, CoordinatorChange.disabled, CoordinatorChange.noRunner, CoordinatorChange.cancel))
        assertEquals(listOf("It is completed — a turn in flight finishes first — and stays readable in orbit. A new, empty one opens in prod.",
            "Its tasks keep running where they are."), CoordinatorChange.paragraphs("prod", "orbit", CoordinatorChange.Outgoing.OPEN))
        assertEquals("It is completed — a turn in flight finishes first — and stays readable. A new, empty one opens in prod.",
            CoordinatorChange.paragraphs("prod", null, CoordinatorChange.Outgoing.OPEN)[0])
        assertEquals("It stays completed and readable in orbit. A new, empty one opens in prod.",
            CoordinatorChange.paragraphs("prod", "orbit", CoordinatorChange.Outgoing.COMPLETED)[0])
        assertEquals("A new, empty one opens in prod.", CoordinatorChange.paragraphs("prod", "orbit", CoordinatorChange.Outgoing.NONE)[0])
        assertEquals("Complete and start in prod", CoordinatorChange.action("prod", CoordinatorChange.Outgoing.OPEN))
        assertEquals("Start in prod", CoordinatorChange.action("prod", CoordinatorChange.Outgoing.NONE))
        // And a Simplified Chinese reader's.
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        assertEquals(zh.t(Projects.projectChangeConfirmTitle, mapOf("project" to "P", "to" to "prod")), CoordinatorChange.title("P", "prod", zh))
        assertNotEquals(CoordinatorChange.title("P", "prod"), CoordinatorChange.title("P", "prod", zh))
        assertEquals(zh.t(Projects.projectChangeStartIn, mapOf("to" to "prod")), CoordinatorChange.action("prod", CoordinatorChange.Outgoing.NONE, zh))
        assertNotEquals(CoordinatorChange.paragraphs("prod", null, CoordinatorChange.Outgoing.NONE, zh)[1], CoordinatorChange.paragraphs("prod", null, CoordinatorChange.Outgoing.NONE)[1])
    }

    /** Web `changeRowsFromWorkspaces`' own case, with Android's engine names. */
    @Test fun currentLeadsAndIsNoPressAndWhatCannotTakeANewOneIsGreyed() {
        val workspaces = listOf(
            obj("""{"id":"w2","name":"orbit-prod","enabled":true,"runnerId":"r1","runner":{"displayName":"workstation-gpu"},"lastProvider":"claude"}"""),
            obj("""{"id":"w1","name":"orbit","enabled":true,"runnerId":"r1"}"""),
            obj("""{"id":"w3","name":"HPC","enabled":true,"runnerId":null}"""),
            obj("""{"id":"w4","name":"mac-tools","enabled":false,"runnerId":"r1"}"""),
            obj("""{"id":"w5","name":"wikova","enabled":true,"runnerId":"r2","lastProvider":"codex"}"""),
        )
        val rows = CoordinatorChange.rows(workspaces, "w1", setOf("r1"))
        assertEquals(listOf(
            CoordinatorChange.Row("w1", "orbit", "Claude Code", null, current = true, runnerOffline = false),
            CoordinatorChange.Row("w2", "orbit-prod", "Claude Code · workstation-gpu", null, current = false, runnerOffline = false),
            CoordinatorChange.Row("w3", "HPC", "This workspace has no runner.", "This workspace has no runner.", current = false, runnerOffline = false),
            CoordinatorChange.Row("w4", "mac-tools", "This workspace is disabled.", "This workspace is disabled.", current = false, runnerOffline = false),
            CoordinatorChange.Row("w5", "wikova", "Codex", null, current = false, runnerOffline = true),
        ), rows)
        // Every press opens a new conversation, and says so; the current workspace and a greyed one are no press.
        assertEquals(listOf(false, true, false, false, true), rows.map { it.pickable })
        assertEquals(listOf("Claude Code", "Claude Code · workstation-gpu · New conversation", "This workspace has no runner.",
            "This workspace is disabled.", "Codex · New conversation"), rows.map { it.line })
        // Liveness not read yet is no note rather than a wrong one; with no current workspace none is marked.
        assertEquals(listOf(false, false, false, false, false), CoordinatorChange.rows(workspaces, null, null).map { it.runnerOffline })
        assertEquals(listOf(false, false, false, false, false), CoordinatorChange.rows(workspaces, null, null).map { it.current })
    }

    /** The account's managed runner away is its shared state — Asleep, Waking up… — never "Runner offline", and still a press (a message
     * wakes it); every other runner reads as before (coordinator comment 34xSUx9zU5vQtCEYNoqwu). */
    @Test fun aSleepingManagedRunnerIsAsleepNotOfflineAndStillAPress() {
        fun managed(state: String, desired: String = state) = io.orbitd.android.composer.ManagedRunner.status(Json.parseToJsonElement(
            """{"contractVersion":1,"enabled":true,"revision":2,"managementState":"$state","desiredState":"$desired","runnerId":"r9",
            "workspaceId":"w9","usable":false,"initialProvider":"claude","actions":{"canEnsure":false,"canWake":true,"canRetry":false}}"""))
        val workspaces = listOf(
            obj("""{"id":"w1","name":"orbit","enabled":true,"runnerId":"r1"}"""),
            obj("""{"id":"w9","name":"default","enabled":true,"runnerId":"r9","runner":{"name":"managed"}}"""),
            obj("""{"id":"w5","name":"wikova","enabled":true,"runnerId":"r2"}"""),
        )
        val asleep = CoordinatorChange.rows(workspaces, "w1", setOf("r1"), managed("SLEEPING"))
        assertEquals(listOf(null, "Asleep", null), asleep.map { it.runnerState })
        assertEquals(listOf(false, true, true), asleep.map { it.runnerOffline })
        assertEquals(listOf(false, true, true), asleep.map { it.pickable })
        assertEquals("Waking up…", CoordinatorChange.rows(workspaces, "w1", setOf("r1"), managed("SLEEPING", "RUNNING"))[1].runnerState)
        // Online, it is an ordinary row; without the capability's status, it reads Runner offline as before.
        assertEquals(null, CoordinatorChange.rows(workspaces, "w1", setOf("r1", "r9"), managed("SLEEPING"))[1].runnerState)
        assertEquals(listOf(null, null, null), CoordinatorChange.rows(workspaces, "w1", setOf("r1"), null).map { it.runnerState })
    }

    @Test fun theQuestionSaysWhereTheOldConversationStaysAndTheButtonWhatItDoes() {
        fun status(session: String?) = obj("""{"state":"LIVE","coordination":{"workspaceName":"orbit","session":${session ?: "null"}}}""")
        assertEquals(CoordinatorChange.Outgoing.OPEN, CoordinatorChange.outgoing(status("""{"lifecycleState":"ACTIVE"}""")))
        assertEquals(CoordinatorChange.Outgoing.COMPLETED, CoordinatorChange.outgoing(status("""{"lifecycleState":"COMPLETED"}""")))
        assertEquals(CoordinatorChange.Outgoing.NONE, CoordinatorChange.outgoing(status("""{"lifecycleState":"ACTIVE","deletedAt":"2026-11-11T00:00:00Z"}""")))
        assertEquals(CoordinatorChange.Outgoing.NONE, CoordinatorChange.outgoing(status(null)))
        assertEquals(CoordinatorChange.Outgoing.NONE, CoordinatorChange.outgoing(null as JsonObject?))

        assertEquals("Coordinate Website Revamp from orbit-prod?", CoordinatorChange.title("Website Revamp", "orbit-prod"))
        assertEquals(listOf(
            "It is completed — a turn in flight finishes first — and stays readable in orbit. A new, empty one opens in wikova.",
            "Its tasks keep running where they are.",
        ), CoordinatorChange.paragraphs("wikova", "orbit", CoordinatorChange.Outgoing.OPEN))
        assertEquals("It stays completed and readable in a. A new, empty one opens in b.",
            CoordinatorChange.paragraphs("b", "a", CoordinatorChange.Outgoing.COMPLETED)[0])
        assertEquals(listOf("A new, empty one opens in b.", "Its tasks keep running where they are."),
            CoordinatorChange.paragraphs("b", null, CoordinatorChange.Outgoing.NONE))
        assertEquals("Complete and start in wikova", CoordinatorChange.action("wikova", CoordinatorChange.Outgoing.OPEN))
        assertEquals("Start in b", CoordinatorChange.action("b", CoordinatorChange.Outgoing.COMPLETED))
        assertEquals("Start in b", CoordinatorChange.action("b", CoordinatorChange.Outgoing.NONE))
    }
}
