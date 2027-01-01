package io.orbitd.android.increments

import androidx.compose.ui.test.*
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.startNewSession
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
    private val shared = "34TmcRunnerShared00001"
    private val session = "34TmcWaitingSession001"
    override val ids get() = listOf(team, nobodys, own, long, build, shared, workspace, runner, session)
    private val theme = InstrumentationRegistry.getArguments().getString("team_machine_theme") ?: "light"
    @Volatile private var showShared = false
    @Volatile private var hasSeatMachine = true
    @Volatile private var asleep = false
    @Volatile private var hasKey = true
    @Volatile private var startOnShared = true

    @Volatile private var role = "MEMBER"
    @Volatile private var holdStatus = false
    private val statusFailures = AtomicInteger(0)

    override fun userJson() = """{"id":"u1","email":"mei@acme.test","name":"Mei Tan","preferences":{"theme":"$theme"}}"""
    private fun machine(id: String, name: String, extra: String, auth: String = "yes") = """{"id":"$id","name":"$name","displayName":"$name","hostname":"$name",
        "version":"0.1.262","online":true,"status":"ONLINE","lastHeartbeatAt":"${Instant.now()}","maxConcurrent":4,"activeSessions":1,"runsAsRoot":false,
        "minFreeDiskMb":null,"selfUpdate":null,"engines":[{"engine":"claude","installed":true,"auth":"$auth","version":"2.1.287"}],
        "enrolledAt":"2026-12-01T00:00:00Z","capabilities":["os:linux"]$extra}"""
    private fun cloud(id: String, name: String, holder: String?) = machine(id, name, ""","managed":true,"assignedTo":${holder ?: "null"}""")
    private fun machines() = listOf(cloud(nobodys, "Cloud Machine 3", null), cloud(own, "Cloud Machine 2", """{"id":"u1","name":"Mei Tan"}"""),
        cloud(long, "Cloud Machine 4", """{"id":"u3","name":"Alexandrina Featherstonehaugh-Montgomery"}"""), machine(build, "acme-build", ""))
    private fun sharedMachine() = machine(shared, "Team Cloud Machine", ""","managed":true,"teamShared":true,
        "assignedTo":null,"canEnsureOwnMachine":${!hasSeatMachine && role != "VIEWER"},
        "sharedNotice":"Members' agents share this machine. Any of them can read the files a private session leaves here."""", auth = "no")
    private fun sharedStatus() = """{"contractVersion":1,"enabled":true,"revision":4,
        "managementState":"${if (asleep) "SLEEPING" else "READY"}","desiredState":"${if (asleep) "SLEEPING" else "RUNNING"}",
        "runnerId":"$shared","usable":${!asleep},"initialProvider":"claude",
        "actions":{"canEnsure":false,"canWake":$asleep,"canSleep":${!asleep},"canRetry":false},
        "update":{"phase":"available","running":{"sha":"old","version":"0.2.4"},"current":{"sha":"new","version":"0.2.5"}}}"""
    override fun workspaceJson(): String {
        val target = if (startOnShared) shared else own
        return """{"id":"$workspace","name":"Nightly checks","runnerId":"$target","enabled":true,"provider":"claude",
            "runner":{"id":"$target","teamShared":$startOnShared}}"""
    }
    private fun waitingSession() = """{"id":"$session","workspaceId":"$workspace","runnerId":"$shared","assignedRunnerId":"$shared",
        "workspace":${workspaceJson()},"title":"Nightly checks","status":"QUEUED","runState":"QUEUED","phase":"PENDING","waitingOn":"HOLD",
        "lifecycleState":"OPEN","engine":"codex","provider":"codex","visibility":"PRIVATE","holdReason":"NO_TEAM_KEY",
        "error":"Team Cloud Machine uses only the team's keys, and Acme has none for Codex."}"""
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
            !hasSeatMachine -> json("""{"contractVersion":1,"enabled":true,"revision":0,"managementState":"NOT_PROVISIONED","usable":false,"actions":{"canEnsure":true}}""")
            holdStatus || statusFailures.getAndUpdate { maxOf(0, it - 1) } > 0 -> json("""{"message":"status read failed","statusCode":503}""", 503)
            else -> json(status())
        }
        "workspaces" -> json(if (showShared) "[${workspaceJson()}]" else "[]")
        "workspaces/$workspace/resolve-machine" -> json("""{"runnerId":"${if (startOnShared) shared else own}","teamShared":$startOnShared,"canEnsureOwnMachine":${!hasSeatMachine},"machines":[]}""")
        "runners/$shared/managed" -> json(sharedStatus())
        "providers/mine", "providers" -> json(if (showShared && hasKey) """[{"slug":"acme-anthropic","label":"Acme Anthropic","runtime":"claude","enabled":true,"engines":["claude"]}]""" else "[]")
        "sessions/$session" -> json(waitingSession())
        "sessions/$session/events/page" -> json("""{"events":[],"hasMore":false}""")
        "sessions" -> if (req.method == "POST" && showShared) json(waitingSession()) else null
        "runners" -> {
            val rows = machines().filterNot { !hasSeatMachine && it.contains(own) }
            json((if (showShared) rows + sharedMachine() else rows).joinToString(",", "[", "]"))
        }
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

    @Test fun sharedMachineForAdmin() = sharedMachinePage("ADMIN")
    @Test fun sharedMachineForMember() = sharedMachinePage("MEMBER")
    @Test fun sharedMachineForViewer() = sharedMachinePage("VIEWER")

    private fun sharedMachinePage(role: String) = journey {
        showShared = true
        asleep = role != "ADMIN"
        inTheTeam(role)
        open("orbit://runner/$shared")
        awaitTag("team-machine-shared-by")
        awaitText("Team key: Acme Anthropic")
        if (role == "ADMIN") {
            awaitTag("team-machine-sleep")
            awaitText("Update Now…")
        } else {
            verify("Sleep is admin-only", !exists(hasTestTag("team-machine-sleep"), unmerged = true))
            verify("Update is admin-only", !exists(hasText("Update Now…"), unmerged = true))
        }
        if (role == "MEMBER") awaitTag("team-machine-wake")
        else verify("Wake is only offered to seated roles while asleep", !exists(hasTestTag("team-machine-wake"), unmerged = true))
        verify("No sign-ins, Browser, or assignee", !exists(hasText("Sign in") or hasText("Browser") or hasText("Assigned to"), unmerged = true))
        verify("No Delete control", !exists(hasText("Delete"), unmerged = true))
        capture("$theme-team-machine-${role.lowercase()}")
        shoot("$theme-team-engines-${role.lowercase()}", hasText("Team key: Acme Anthropic"))
    }

    @Test fun ownerCanSetUpWhileSeatIsFree() = journey {
        showShared = true
        hasSeatMachine = false
        hasKey = false
        inTheTeam("OWNER")
        compose.onAllNodesWithContentDescription("Open navigation").onFirst().performClick()
        compose.onNodeWithTag("drawer:settings").performClick()
        awaitText("Shared by the team")
        awaitTag("team-machine-set-up")
        awaitTag("team-machine-add-key")
        pass(4)
        shoot("$theme-team-list-owner", hasTestTag("team-machine-set-up"))
    }

    @Test fun listPinsOwnMachineThenSharedMachine() = journey {
        showShared = true
        inTheTeam("MEMBER")
        compose.onAllNodesWithContentDescription("Open navigation").onFirst().performClick()
        compose.onNodeWithTag("drawer:settings").performClick()
        awaitText("Shared by the team")
        awaitText("acme-build")
        pass(4)
        shoot("$theme-team-list-member", hasText("acme-build"))
        fun top(text: String) = compose.onNodeWithText(text, useUnmergedTree = true).getUnclippedBoundsInRoot().top
        verify("Own machine is first, then shared, then the other Cloud Machines",
            top("Assigned to Mei Tan") < top("Shared by the team") && top("Shared by the team") < top("Cloud Machine 3"))
        verify("The shared row has no sign-in count", !exists(hasText("0 of 3 engines signed in", substring = true), unmerged = true))
    }

    @Test fun warningOnlyOnPrivateSharedDrafts() = journey {
        showShared = true
        hasSeatMachine = false
        inTheTeam("MEMBER")
        open("orbit-workspace:$workspace")
        compose.startNewSession()
        awaitTag("team-machine-private")
        verify("The warning offers a seat to this member", says("team-machine-private", "Set up my Cloud Machine"))
        dropFocus()
        capture("$theme-team-private-draft")
        compose.onNodeWithTag("new-session-audience", useUnmergedTree = true).performClick()
        compose.onNodeWithTag("new-session-audience:TEAM", useUnmergedTree = true).performClick()
        await("team-visible draft has no warning") { !exists(hasTestTag("team-machine-private"), unmerged = true) }
        compose.onNodeWithTag("new-session-audience", useUnmergedTree = true).performClick()
        compose.onNodeWithTag("new-session-audience:ONLY_ME", useUnmergedTree = true).performClick()
        compose.onNodeWithTag("composer-input", useUnmergedTree = true).performTextInput("Check the nightly build")
        val send = hasTestTag("composer-send") and isEnabled()
        await("private draft can send on a signed-out team machine") { exists(send) }
        compose.onNode(send).performClick()
        await("the private draft reaches the server") { calls.any { it == "POST sessions" } }
    }

    @Test fun ownDraftHasNoWarning() = journey {
        showShared = true
        startOnShared = false
        inTheTeam("MEMBER")
        open("orbit-workspace:$workspace")
        compose.startNewSession()
        awaitTag("new-session-engine")
        verify("Private work on a seat machine has no shared warning", !exists(hasTestTag("team-machine-private"), unmerged = true))
    }

    @Test fun sharedKeyHoldForAdmin() = sharedKeyHold("ADMIN")
    @Test fun sharedKeyHoldForMember() = sharedKeyHold("MEMBER")

    private fun sharedKeyHold(role: String) = journey {
        showShared = true
        inTheTeam(role)
        open("orbit-session:$session")
        awaitTag("team-machine-key-hold")
        verify("Wait gives a reason", says("team-machine-key-hold", "Acme has none for Codex.", substring = true))
        verify("Only admins can add a key", says("team-machine-key-hold", "Add a team key") == (role == "ADMIN"))
        capture("$theme-team-key-hold-${role.lowercase()}")
    }
}
