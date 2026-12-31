package io.orbitd.android.increments

import androidx.compose.ui.test.*
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.time.Instant
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.mockwebserver.MockResponse
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A team's machine screens on a device (docs/mocks/team-accounts, boards 11 and 12), over the test's own fixture and made-up people: the
 * list with everybody's Cloud Machines, a member's own page and the team's runner, and where New session opens. Its checks are JVM tests
 * (TeamMachinesTest); this keeps the pictures.
 */
@RunWith(AndroidJUnit4::class)
class TeamMachinesDeviceTest : IncrementDeviceTest() {
    private val team = "34TmcTeamAcme000000001"
    private val nobodys = "34TmcRunnerNobodys0001"
    private val own = "34TmcRunnerMeisOwn0001"
    private val long = "34TmcRunnerLongName001"
    private val build = "34TmcRunnerBuildBox001"
    override val ids get() = listOf(team, nobodys, own, long, build, workspace, runner)

    @Volatile private var role = "MEMBER"
    @Volatile private var holdStatus = false
    private val statusFailures = AtomicInteger(0)

    override fun userJson() = """{"id":"u1","email":"mei@acme.test","name":"Mei Tan"}"""
    private fun machine(id: String, name: String, extra: String) = """{"id":"$id","name":"$name","displayName":"$name","hostname":"$name",
        "version":"0.1.262","online":true,"status":"ONLINE","lastHeartbeatAt":"${Instant.now()}","maxConcurrent":4,"activeSessions":1,"runsAsRoot":false,
        "minFreeDiskMb":null,"selfUpdate":null,"engines":[{"engine":"claude","installed":true,"auth":"yes","version":"2.1.287"}],
        "enrolledAt":"2026-12-01T00:00:00Z","capabilities":["os:linux"]$extra}"""
    private fun cloud(id: String, name: String, holder: String?) = machine(id, name, ""","managed":true,"assignedTo":${holder ?: "null"}""")
    private fun machines() = listOf(cloud(nobodys, "Cloud Machine 3", null), cloud(own, "Cloud Machine 2", """{"id":"u1","name":"Mei Tan"}"""),
        cloud(long, "Cloud Machine 4", """{"id":"u3","name":"Alexandrina Featherstonehaugh-Montgomery"}"""), machine(build, "acme-build", ""))
    private fun status() = """{"contractVersion":1,"enabled":true,"revision":4,"managementState":"READY","desiredState":"RUNNING","runnerId":"$own",
        "workspaceId":null,"usable":true,"reason":null,"initialProvider":"claude","firstSessionProvider":null,
        "actions":{"canEnsure":false,"canWake":true,"canRetry":false}}"""

    override fun answer(req: Req): MockResponse? = when (req.path) {
        "accounts" -> json("""[{"id":"u1","kind":"PERSONAL","name":"Mei Tan"},{"id":"$team","kind":"TEAM","name":"Acme","slug":"acme","role":"$role","memberCount":3}]""")
        "account/members" -> json("""{"members":[{"userId":"u1","role":"$role","name":"Mei Tan"},{"userId":"u2","role":"MEMBER","name":"Ada Reyes"},
            {"userId":"u3","role":"MEMBER","name":"Alexandrina Featherstonehaugh-Montgomery"}],"invites":[]}""")
        "account/visibility-default" -> json("""{"visibility":"PRIVATE"}""")
        "account/push-as-me" -> json("""{"ask":false}""")
        "auth/capabilities" -> json("""{"managedRunners":{"enabled":true,"contractVersion":1}}""")
        "managed-runner" -> when {
            holdStatus || statusFailures.getAndUpdate { maxOf(0, it - 1) } > 0 -> json("""{"message":"status read failed","statusCode":503}""", 503)
            else -> json(status())
        }
        "workspaces" -> json("[]")
        "runners" -> json(machines().joinToString(",", "[", "]"))
        else -> null
    }

    private fun inTheTeam(role: String) {
        this.role = role
        signIn()
        await("the accounts") { app.accounts.state.value.all.any { it.isTeam } }
        app.accounts.state.value.all.first { it.isTeam }.let { acme -> compose.runOnUiThread { app.accounts.switchTo(acme) } }
        await("the team") { app.accounts.state.value.team?.name == "Acme" && app.accounts.state.value.role.name == role }
        settle()
    }

    /** Lets the app's own delays pass: they run on the test's clock, which a sleep does not move. */
    private fun pass(seconds: Int) = repeat(seconds) {
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        android.os.SystemClock.sleep(200)
    }

    private fun shoot(name: String, at: SemanticsMatcher) {
        compose.onAllNodes(at, useUnmergedTree = true).onFirst().performScrollTo()
        capture(name)
    }

    @Test fun newSessionBeforeTheStatusArrives() = journey {
        holdStatus = true
        inTheTeam("MEMBER")
        awaitTag("machine-setup-card")
        pass(6)
        capture("01-new-session")
    }

    private fun list(role: String) = journey {
        inTheTeam(role)
        compose.onAllNodesWithContentDescription("Open navigation").onFirst().performClick()
        compose.onNodeWithTag("drawer:settings").performClick()
        awaitText("acme-build")
        pass(6)
        shoot("02-machines", hasText("acme-build"))
    }
    @Test fun theListAsAMember() = list("MEMBER")
    @Test fun theListAsAnOwner() = list("OWNER")

    private fun page(id: String, name: String, role: String) = journey {
        inTheTeam(role)
        open("orbit://runner/$id")
        awaitText("Max Concurrent")
        pass(6)
        capture("$name-1-top")
        shoot("$name-2-about", hasText("Registered"))
        // The sentence under Remove Runner, in the old words or the new.
        if (id == build && role != "MEMBER") shoot("$name-3-remove", hasText("from your account", substring = true) or hasText("the last machine", substring = true))
    }
    @Test fun aMembersOwnMachine() = page(own, "03-own", "MEMBER")
    @Test fun anOwnersOwnMachine() = page(own, "04-own", "OWNER")
    @Test fun theTeamsRunnerAsAMember() = page(build, "05-build", "MEMBER")
    @Test fun theTeamsRunnerAsAnOwner() = page(build, "06-build", "OWNER")

    /** The page's first read of the status fails, and the page is left open. */
    @Test fun ownMachineAfterAFailedRead() = journey {
        inTheTeam("MEMBER")
        statusFailures.set(1)
        open("orbit://runner/$own")
        awaitText("Max Concurrent")
        pass(12)
        capture("07-own-after-a-failed-read")
    }
}
