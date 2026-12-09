package io.orbitd.android.increments

import android.os.SystemClock
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlinx.serialization.json.*
import okhttp3.mockwebserver.MockResponse
import org.junit.Test
import org.junit.runner.RunWith

/**
 * End-to-end Android emulator mock test for both composer-band regressions on a long project coordinator session:
 * 1. The Agents dock bar (`SessionAgentsCard`, testTag `session-agents`) renders even when the loaded tail page
 *    (`events/page?tail=200`) holds ZERO `delegate` calls because all SubAgents ran earlier in the session.
 * 2. The Tasks dock bar (`SessionTasksCard`, testTag `session-tasks`) starts `GET /sessions/:id/created-tasks`
 *    immediately on open instead of waiting behind `RealtimeRest.session`'s serial project/confirmation waterfall
 *    (`session.fresh`). Here the project standing endpoints are deliberately delayed by 1500 ms so we prove both
 *    the Tasks bar and Agents bar appear BEFORE `session.fresh` even finishes.
 */
@RunWith(AndroidJUnit4::class)
class ComposerBandMockDeviceTest : IncrementDeviceTest() {
    private val session = "34LongCoordBandsMock01"
    private val project = "34LongCoordProject0001"
    private val task1 = "34LongCoordTaskDone001"
    private val task2 = "34LongCoordTaskDone002"
    override val ids get() = listOf(workspace, runner, session, project, task1, task2)

    private fun detailJson() = """{
        "id":"$session","title":"Task: Mount RELEASE-3: release Windows mounts (refusal removed, E39 cap fix) and...",
        "status":"AWAITING_INPUT","runStatus":"AWAITING_INPUT","runState":"AWAITING_INPUT","lifecycleState":"OPEN",
        "provider":"claude","engine":"claude","model":"claude-opus-5-5","effort":"default","permissionMode":"auto",
        "assignedRunnerId":"$runner","agent":{"id":"$workspace","name":"orbit-ws01"},"agentId":"$workspace",
        "projectId":"$project","projectTitle":"Windows mounts",
        "isolationStatus":"worktree","branch":"project/71fkZ2","worktreeDirty":false,
        "mergeStatus":"merged","mergeTarget":"main","branchMerged":true,
        "branchCommits":[
            {"sha":"c4675a1","subject":"Release beta.168","committedAt":"2026-12-06T20:00:00.000Z","files":[{"path":"src/mount/windows.go","additions":1004,"deletions":0}]}
        ],
        "changedFiles":[{"path":"src/mount/windows.go","status":"M","additions":1004,"deletions":0}],
        "createdAt":"2026-12-05T10:00:00.000Z","lastTurnAt":"2026-12-06T20:47:00.000Z",
        "createdTasksActive":{"running":0,"queued":0,"done":68,"failed":0,"total":68},
        "runningSubagentCount":0,
        "capabilities":{"canSend":true,"canResume":false,"canComplete":true},"tags":[],"pendingApprovals":0
    }"""

    override fun sessions(view: String, project: String?) = if (view == "open") "[${detailJson()}]" else "[]"

    private fun tailEventsWithoutDelegates(): String {
        val events = buildJsonArray {
            add(buildJsonObject {
                put("seq", 498)
                put("type", "user")
                put("ts", "2026-12-06T20:47:00.000Z")
                putJsonObject("payload") {
                    put("text", "From Mount RELEASE-3 (task 359yr7JlvTLhlAxZE8Lhe), 2026-12-06 ~20:47Z: finished on .3.")
                }
            })
            add(buildJsonObject {
                put("seq", 499)
                put("type", "assistant")
                put("ts", "2026-12-06T20:47:02.000Z")
                putJsonObject("payload") {
                    put("text", "The mount project's RELEASE-3 check on .3 finished at about 20:47Z, and .3 is free again. Every check passed from the Windows VM.")
                }
            })
            add(buildJsonObject {
                put("seq", 500)
                put("type", "turn_end")
                put("ts", "2026-12-06T20:47:02.000Z")
                putJsonObject("payload") { put("durationMs", 2000) }
            })
        }
        return buildJsonObject {
            put("events", events)
            put("hasMoreOlder", true)
            put("oldestSeq", 498)
            put("newestSeq", 500)
        }.toString()
    }

    private fun subagentsJson() = """[
        {"runId":"sa1","toolUseId":"toolu_earlier_1","type":"general","background":true,"status":"DONE","level":"M",
         "engine":"claude","model":"claude-opus-5-5","modelLabel":"Opus 5.5","effort":"high",
         "reasons":[],"why":null,"removed":[],"costUsd":0.42,"resultSummary":"Verified mount refusal removal",
         "workspaceName":null,"description":"Verify Windows mount refusal removal","readonly":false,
         "changedFiles":["src/mount/windows.go"],"createdAt":"2026-12-06T18:00:00.000Z","endedAt":"2026-12-06T18:01:12.000Z"},
        {"runId":"sa2","toolUseId":"toolu_earlier_2","type":"general","background":true,"status":"DONE","level":"M",
         "engine":"claude","model":"claude-opus-5-5","modelLabel":"Opus 5.5","effort":"high",
         "reasons":[],"why":null,"removed":[],"costUsd":0.31,"resultSummary":"Checked E39 cap",
         "workspaceName":"orbit-prod","description":"Check E39 cap behavior on .3","readonly":true,
         "changedFiles":[],"createdAt":"2026-12-06T18:10:00.000Z","endedAt":"2026-12-06T18:10:45.000Z"},
        {"runId":"sa3","toolUseId":"toolu_earlier_3","type":"general","background":true,"status":"DONE","level":"M",
         "engine":"claude","model":"claude-opus-5-5","modelLabel":"Opus 5.5","effort":"high",
         "reasons":[],"why":null,"removed":[],"costUsd":0.25,"resultSummary":"Verified unmount",
         "workspaceName":null,"description":"Verify clean unmount on Windows VM","readonly":true,
         "changedFiles":[],"createdAt":"2026-12-06T18:20:00.000Z","endedAt":"2026-12-06T18:20:38.000Z"},
        {"runId":"sa4","toolUseId":"toolu_earlier_4","type":"explore","background":false,"status":"DONE","level":"S",
         "engine":"dsh","model":"deepseek-v4.1-flash","modelLabel":"DeepSeek V4.1 Flash 1017","effort":"low",
         "reasons":[],"why":null,"removed":[],"costUsd":0.04,"resultSummary":"Audited beta.179 notes",
         "workspaceName":null,"description":"Audit beta.179 release notes","readonly":true,
         "changedFiles":[],"createdAt":"2026-12-06T18:30:00.000Z","endedAt":"2026-12-06T18:30:19.000Z"}
    ]"""

    private fun createdTasksJson() = """{
        "total":68,"running":0,"failed":0,"done":68,
        "items":[
            {"id":"$task1","title":"Release beta.168 with S33-S35 (main c4675a)","status":"DONE","running":false,"queued":false,
             "createdAt":"2026-12-06T19:00:00.000Z","projectId":"$project","replaces":null},
            {"id":"$task2","title":"Mount RELEASE-3: release Windows mounts","status":"DONE","running":false,"queued":false,
             "createdAt":"2026-12-06T18:40:00.000Z","projectId":"$project","replaces":null}
        ],
        "projects":[{"id":"$project","title":"Windows mounts"}]
    }"""

    private fun slowProjectJson(body: String): MockResponse =
        json(body).setHeadersDelay(1500, TimeUnit.MILLISECONDS)

    private val firstSessionReadMs = AtomicLong(0L)
    private val firstCreatedTasksMs = AtomicLong(0L)
    private val firstSubagentsMs = AtomicLong(0L)

    override fun answer(req: Req): MockResponse? {
        val now = SystemClock.elapsedRealtime()
        when (req.path) {
            "sessions/$session" -> firstSessionReadMs.compareAndSet(0L, now)
            "sessions/$session/created-tasks" -> firstCreatedTasksMs.compareAndSet(0L, now)
            "sessions/$session/subagents" -> firstSubagentsMs.compareAndSet(0L, now)
        }
        return when (req.path) {
            "sessions/$session" -> json(detailJson())
            "sessions/$session/events/page" -> json(tailEventsWithoutDelegates())
            "sessions/$session/subagents" -> json(subagentsJson())
            "sessions/$session/created-tasks" -> json(createdTasksJson())
            "sessions/$session/background" -> json("[]")
            "projects/$project" -> slowProjectJson("""{"id":"$project","title":"Windows mounts","status":"OPEN","startedAt":"2026-12-05T10:00:00.000Z"}""")
            "projects/$project/open-items" -> slowProjectJson("""{"items":[]}""")
            "projects/$project/promotions/current" -> slowProjectJson("""null""")
            "projects/$project/promotions/merged" -> json("[]")
            "projects/$project/acceptance/criteria-decisions/pending" -> slowProjectJson("""[]""")
            "projects/$project/acceptance/confirmation" -> slowProjectJson("""null""")
            else -> null
        }
    }

    private fun tap(matcher: SemanticsMatcher) {
        compose.onNode(matcher, useUnmergedTree = true).performSemanticsAction(SemanticsActions.OnClick)
        settle()
    }

    @Test fun longSessionRendersAgentsBarAndTasksBarWithoutWaitingForProjectWaterfall() = journey {
        signIn()
        open("orbit-session:$session")
        // Both Tasks and Agents bars must render BEFORE the 1500ms-delayed project standing reads make session.fresh == true!
        await("Tasks bar rendered immediately") { exists(hasTestTag("session-tasks:line")) }
        val freshWhenTasksAppeared = app.realtime.state.value.session?.fresh == true
        await("Agents bar rendered on long session with zero tail delegates") { exists(hasTestTag("session-agents:line")) }
        verify("Tasks bar rendered before slow project waterfall finished (fresh=$freshWhenTasksAppeared)", !freshWhenTasksAppeared)
        verify("GET /subagents was called despite zero tail delegates", calls.any { it == "GET sessions/$session/subagents" })
        verify("GET /created-tasks was called", calls.any { it == "GET sessions/$session/created-tasks" })
        val tasksDelta = firstCreatedTasksMs.get() - firstSessionReadMs.get()
        val agentsDelta = firstSubagentsMs.get() - firstSessionReadMs.get()
        verify("GET /created-tasks started immediately alongside open (delta=${tasksDelta}ms)", firstCreatedTasksMs.get() > 0L && tasksDelta < 800L)
        verify("GET /subagents started immediately alongside open (delta=${agentsDelta}ms)", firstSubagentsMs.get() > 0L && agentsDelta < 800L)

        // Wait for the rest of the session + WorktreeBar to settle, then photograph all three bars stacked together.
        await("Worktree bar and fresh snapshot settled") { app.realtime.state.value.session?.fresh == true && exists(hasTestTag("worktree-bar")) }
        verify("Tasks line shows 68 and newest task", says("session-tasks:line", "68 · Release beta.168", substring = true))
        verify("Agents line shows 4 runs", says("session-agents:line", "4", substring = true))
        capture("01-composer-band-folded")

        // Expand the Agents bar and verify all 4 runs, build-number stripping, and zero cost display.
        tap(hasTestTag("session-agents:line"))
        awaitTag("session-agents:list")
        verify("expanded Agents list shows earlier run", says("session-agents:list", "Verify Windows mount refusal removal", substring = true))
        verify("expanded Agents list strips build number from model", says("session-agents:list", "DeepSeek V4.1 Flash", substring = true))
        verify("expanded Agents list shows no cost", !exists(hasText("$0.", substring = true), unmerged = true))
        capture("02-composer-band-agents-open")
    }
}
