package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * A08-5 (iOS 698b707ea): "This run never started" — case for case with OrbitKit's SessionRunStartTests, and the project page's
 * SOURCE_UNRESOLVED blocker lines (ProjectPageSectionsTests).
 */
class SessionRunStartTest {
    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    private fun session(status: String = "FAILED", error: String? = null, sourceState: String? = null, code: String? = null,
        detail: JsonObject? = null, taskId: String? = "task-1") = buildJsonObject {
        put("id", "s"); put("status", status); put("runStatus", status)
        error?.let { put("error", it) }; sourceState?.let { put("sourceState", it) }; code?.let { put("sourceRefusalCode", it) }
        detail?.let { put("sourceRefusalDetail", it) }; taskId?.let { put("taskId", it) }
    }
    private val refusedBaseline = session(sourceState = "REFUSED", code = "BASE_REF_NOT_FOUND", detail = buildJsonObject {
        put("fixAction", "FIX_REF"); put("ref", "refs/heads/project/34bZ3i4AvgJaaow5E9tH")
        put("stderr", "git: fatal: couldn't find remote ref refs/heads/project/34bZ3i4AvgJaaow5E9tH")
    })

    @Test fun nonGitFolderNamesMachineAndFix() {
        val card = SessionRunStart.card(session(sourceState = "REFUSED", code = "SOURCE_WORK_DIR_NOT_GIT",
            detail = buildJsonObject {
                put("fixAction", "CLONE_WORKSPACE_REPO")
                put("reason", "The work folder /repo is not a git checkout.")
            }), runnerName = "Machine A")!!
        val copy = card.toString()
        for (part in listOf("/repo", "Machine A", "Clone the project repository", "remove the project’s codebase binding")) assertTrue(copy.contains(part))
        assertFalse(copy.contains("CLONE_WORKSPACE_REPO"))
        assertFalse(copy.contains("credential", ignoreCase = true))
        assertFalse(copy.contains("again", ignoreCase = true))
    }

    @Test fun aRefusedRunDrawsTheNeverStartedCard() {
        val card = SessionRunStart.card(refusedBaseline)!!
        assertEquals("This run never started", SessionRunStart.title())
        assertEquals("Its baseline is a branch that doesn't exist yet", card.why)
        assertEquals("This project's integration line has not been created.", card.body)
    }

    @Test fun theCardCarriesTheCodeTheRefAndTheRunnersWords() {
        val card = SessionRunStart.card(refusedBaseline)!!
        assertEquals(listOf("BASE_REF_NOT_FOUND", "refs/heads/project/34bZ3i4AvgJaaow5E9tH",
            "git: fatal: couldn't find remote ref refs/heads/project/34bZ3i4AvgJaaow5E9tH"), card.lines)
        assertEquals(listOf("Start it again", "Chat about this"), card.actions.map { it.label })
        assertEquals(SessionRunStart.Kind.START_IT_AGAIN, card.actions.first().kind)
        assertTrue(card.actions.first().primary)
        assertFalse(card.actions.last().primary)
        assertEquals("No engine ran — the task is still open.", card.footer)
    }

    /** The same refusal in Simplified Chinese: every sentence is the catalog's, while the code, the ref and git's own words stay as sent. */
    @Test fun theCardFollowsTheReadersLanguage() {
        val english = SessionRunStart.card(refusedBaseline)!!
        val chinese = SessionRunStart.card(refusedBaseline, l10n = zh)!!
        assertEquals(zh.t(Projects.runnerNeverTitle), SessionRunStart.title(zh))
        assertNotEquals(SessionRunStart.title(), SessionRunStart.title(zh))
        assertNotEquals(english.why, chinese.why)
        assertNotEquals(english.body, chinese.body)
        assertNotEquals(english.footer, chinese.footer)
        assertEquals(english.lines, chinese.lines)
        assertEquals(english.actions.map { it.kind }, chinese.actions.map { it.kind })
        english.actions.zip(chinese.actions).forEach { (en, zh) -> assertNotEquals(en.label, zh.label) }
        assertEquals(zh.t(Sessions.ownerRequestChat), chinese.actions.last().label)
        val offline = session(error = "runner offline")
        assertNotEquals(SessionRunStart.card(offline)!!.why, SessionRunStart.card(offline, l10n = zh)!!.why)
        assertNotEquals(SessionRunStart.nextStep("FIX_REF", null), SessionRunStart.nextStep("FIX_REF", null, zh))
    }

    @Test fun theNextStepIsTheServersSentenceForThatAction() {
        val step = SessionRunStart.nextStep("FIX_REF", "refs/heads/project/34bZ3i4AvgJaaow5E9tH")
        assertTrue(step.startsWith("The repository had no `refs/heads/project/34bZ3i4AvgJaaow5E9tH` when it was resolved:"))
        assertTrue(step.endsWith("Until then, a new start meets the same refusal."))
    }

    @Test fun theNextStepNamesTheLineWhenThereIsOne() {
        assertTrue(SessionRunStart.nextStep("SYNC_INTEGRATION_LINE", "refs/heads/project/x")
            .contains("what is missing is its landed commit on the integration line project/x:"))
        assertTrue(SessionRunStart.nextStep("SYNC_INTEGRATION_LINE", null).contains("what is missing is its landed commit on the line this run starts from:"))
        assertTrue(SessionRunStart.nextStep("FIX_REF", null).contains("The repository had no ref for this run to start from when it was resolved:"))
        assertTrue(SessionRunStart.nextStep("FIX_RUNNER_CHECKOUT", null)
            .startsWith("The runner could not create or restore this run's checkout:"))
        assertTrue(SessionRunStart.nextStep("ENABLE_ISOLATION", null).contains("worktree isolation is not turned off, then start it."))
        assertEquals("Check the refusal details above, fix the repository or workspace setup, then start it. Until then, a new start meets the same refusal.",
            SessionRunStart.nextStep("SOMETHING_NEW", null))
    }

    @Test fun theProseFollowsTheActionTheServerSent() {
        val synced = SessionRunStart.card(session(sourceState = "REFUSED", code = "DEPENDENCY_BASE_NOT_LANDED",
            detail = buildJsonObject { put("fixAction", "SYNC_INTEGRATION_LINE") }))!!
        assertEquals("The line hasn't absorbed what the prerequisite landed", synced.why)
        assertFalse(synced.footer.isNullOrEmpty())
        val later = SessionRunStart.card(session(sourceState = "REFUSED", code = "BASE_SHA_UNAVAILABLE",
            detail = buildJsonObject { put("fixAction", "INVENTED_LATER") }))!!
        assertEquals("This run's baseline couldn't be resolved", later.why)
        assertEquals(listOf("BASE_SHA_UNAVAILABLE"), later.lines)
    }

    @Test fun aRefusalWithNoDetailStillDraws() {
        val card = SessionRunStart.card(session(sourceState = "REFUSED"))!!
        assertEquals("This run's baseline couldn't be resolved", card.why)
        assertEquals(emptyList<String>(), card.lines)
    }

    @Test fun onlyARefusedSessionGetsTheRefusalCard() {
        listOf("UNBOUND", "SELECTED", "PINNED", null).forEach { state ->
            assertNull("$state", SessionRunStart.card(session(status = "RUNNING", sourceState = state, code = "BASE_REF_NOT_FOUND")))
        }
    }

    @Test fun aRunnerThatWentOfflineSaysSoAndOffersAResend() {
        val card = SessionRunStart.card(session(error = "runner offline"), runnerName = "longdeMac-mini.local")!!
        assertEquals("The runner holding this session went offline", card.why)
        assertEquals("longdeMac-mini.local stopped reporting while this run was starting. Nothing was produced, and nothing was sent anywhere.", card.body)
        assertEquals(listOf("Disconnected — runner went offline"), card.lines)
        assertEquals(listOf(SessionRunStart.Kind.START_IT_AGAIN, SessionRunStart.Kind.CHAT_ABOUT_THIS), card.actions.map { it.kind })
        val ordinary = SessionRunStart.card(session(error = "runner offline", taskId = null))!!
        assertEquals(listOf(SessionRunStart.Kind.SEND_IT_AGAIN, SessionRunStart.Kind.CHAT_ABOUT_THIS), ordinary.actions.map { it.kind })
    }

    @Test fun aRuntimeThatNeverInitializedOffersAResend() {
        val card = SessionRunStart.card(session(error = "antigravity runtime not initialized", taskId = null), runnerName = "Orbit Cloud")!!
        assertEquals("The engine died before it could read your message", card.why)
        assertEquals(listOf("antigravity runtime not initialized"), card.lines)
        assertEquals(listOf(SessionRunStart.Kind.SEND_IT_AGAIN, SessionRunStart.Kind.OPEN_RUNNER), card.actions.map { it.kind })
    }

    @Test fun anEngineThatNeedsANewerRunnerWaitsForTheRunnersOwnUpdate() {
        val card = SessionRunStart.card(session(error = "OpenCode requires Orbit runner 0.1.82 or newer; update this runner first"),
            runnerName = "longdeMac-mini.local", runnerVersion = "0.1.120")!!
        assertEquals("Waiting for a newer runner", card.why)
        assertEquals("longdeMac-mini.local runs Orbit runner 0.1.120; OpenCode needs 0.1.82 or newer. " +
            "The runner updates itself when no session is running on it, and this run starts then.", card.body)
        assertEquals(listOf(SessionRunStart.Kind.OPEN_RUNNER), card.actions.map { it.kind })
        assertFalse(card.actions.single().primary)
    }

    @Test fun anUnversionedUpgradeSentenceDrawsWithoutInventingAVersion() {
        val card = SessionRunStart.card(session(error = "Gemini requires a newer Orbit runner; update this runner first"))!!
        assertTrue(card.body.startsWith("this runner runs Orbit runner an unknown version; Gemini needs a newer release. The runner updates itself"))
    }

    @Test fun anEngineThatIsNotInstalledNamesTheEngineAndTheMachine() {
        val card = SessionRunStart.card(session(error = "OpenCode isn't installed on this runner and installing it failed (exit 1)"),
            runnerName = "longdeMac-mini.local")!!
        assertEquals("OpenCode isn't installed on longdeMac-mini.local", card.why)
        assertEquals("Install it from the Machines & models page, then send your message again.", card.body)
        assertEquals(listOf(SessionRunStart.Kind.OPEN_RUNNER), card.actions.map { it.kind })
    }

    private fun source(relative: String) = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .map { File(it, relative) }.first { it.isFile }.readText()

    /** The runner's sentence out of its source, with its holes filled, so a rewording there fails here. */
    private fun runnerSays(start: String, vararg values: String): String {
        val go = source("src/runner-go/antigravity_home.go")
        val from = go.indexOf("fmt.Errorf(\"$start").also { assertTrue("antigravity_home.go no longer says $start", it >= 0) }
        val format = go.substring(from + "fmt.Errorf(\"".length).substringBefore('"')
        val holes = values.iterator()
        return Regex("%[sw]").replace(format) { Regex.escapeReplacement(holes.next()) }
    }

    @Test fun anAntigravityProjectConfigRefusalNamesTheFileAndOffersNoResend() {
        listOf(Triple("/srv/repo/.agents/mcp_config.json", "MCP servers", "the file"), Triple("/srv/repo/.agents/hooks.json", "hooks", "the file"),
            Triple("/srv/repo/.agents/plugins", "plugins", "the directory"),
            // Words other reasons are read by, in the path.
            Triple("/srv/offline/.agents/mcp_config.json", "MCP servers", "the file")).forEach { (path, noun, removal) ->
            val error = runnerSays("Antigravity didn't start. ", path, noun, removal)
            val card = SessionRunStart.card(session(error = error))!!
            assertEquals("Orbit refused to start Antigravity because of $path", card.why)
            assertEquals(error, card.body)
            assertEquals(listOf(SessionRunStart.Kind.OPEN_RUNNER), card.actions.map { it.kind })
            assertEquals("No engine ran · your message is still here", card.footer)
        }
        // The web card reads the same catalog key.
        assertTrue(source("src/web/src/components/RunNeverStartedCard.tsx").contains("t('projects.runnerNeverProjectConfig', { name: named })"))
    }

    /** A checkout the runner could not read is the transcript's auto-retry card's; one it read and refused is this card's. */
    @Test fun aConfigurationTheRunnerCouldNotReadIsLeftToTheAutoRetryCard() {
        listOf(runnerSays("cannot safely inspect the checkout's .agents configuration: ", "input/output error"),
            runnerSays("cannot safely inspect %s: ", "/srv/repo/.agents/hooks.json", "input/output error"),
            // Words other reasons are read by, in the path.
            runnerSays("cannot safely inspect %s: ", "/srv/offline/.agents/plugins", "input/output error")).forEach { error ->
            assertNull(error, SessionRunStart.card(session(error = error)))
        }
        assertNotNull(SessionRunStart.card(session(error = runnerSays("Antigravity didn't start. ", "/srv/repo/.agents/hooks.json", "hooks", "the file"))))
    }

    /** A run whose engine spoke before the refusal did start, a queued row can carry the last run's, and an Antigravity that really
     * failed to start was not refused: that is the engine-died card's (web parity). */
    @Test fun onlyARunTheRefusalKeptFromStartingDrawsIt() {
        val error = runnerSays("Antigravity didn't start. ", "/srv/repo/.agents/mcp_config.json", "MCP servers", "the file")
        assertNull(SessionRunStart.card(JsonObject(session(error = error) + ("engineStartedAt" to JsonPrimitive("2026-12-18T10:00:00.000Z")))))
        assertNull(SessionRunStart.card(session(status = "PENDING", error = error)))
        val died = SessionRunStart.card(session(error = "failed to start Antigravity: exit status 1"))!!
        assertEquals("The engine died before it could read your message", died.why)
        assertEquals(listOf(SessionRunStart.Kind.START_IT_AGAIN, SessionRunStart.Kind.OPEN_RUNNER), died.actions.map { it.kind })
    }

    @Test fun theTwoEnginesThatAlreadyHaveACardKeepIt() {
        assertNull(SessionRunStart.card(session(status = "PENDING", error = "Antigravity CLI isn't installed on workstation")))
        assertNull(SessionRunStart.card(session(status = "PENDING", error = "DSH_NOT_INSTALLED: DeepSeek Harness is not installed on this runner")))
    }

    @Test fun aSessionWithNoRecognizableReasonDrawsNothing() {
        assertNull(SessionRunStart.card(session(status = "RUNNING")))
        assertNull(SessionRunStart.card(buildJsonObject { put("id", "s"); put("status", "FAILED"); put("runStatus", "FAILED"); put("error", "  "); put("numTurns", 4) }))
        assertNull(SessionRunStart.card(session(status = "RUNNING", error = "rate limit exceeded")))
        assertNull("a machine reason on a running session is old news", SessionRunStart.card(session(status = "RUNNING", error = "runner offline")))
    }

    @Test fun aCheckoutTimeSourceRefusalOnPinnedOrSelectedDrawsTheRefusalCard() {
        for (state in listOf("PINNED", "SELECTED")) {
            val detail = buildJsonObject {
                put("id", "s"); put("taskId", "task-1"); put("status", "FAILED"); put("runStatus", "FAILED")
                put("sourceState", state); put("sourceRef", "refs/heads/project/p1")
                put("error", "DEPENDENCY_BASE_NOT_LANDED: commit decda058 is not in the pinned commit")
            }
            val card = SessionRunStart.card(detail)!!
            assertEquals("The line hasn't absorbed what the prerequisite landed", card.why)
            assertEquals(listOf("DEPENDENCY_BASE_NOT_LANDED", "refs/heads/project/p1", "commit decda058 is not in the pinned commit"), card.lines)
            assertEquals(listOf(SessionRunStart.Kind.START_IT_AGAIN, SessionRunStart.Kind.CHAT_ABOUT_THIS), card.actions.map { it.kind })
        }
        // Unbound/legacy sessions are never read as SOURCE refusals.
        val unbound = buildJsonObject {
            put("id", "s"); put("status", "FAILED"); put("runStatus", "FAILED"); put("numTurns", 0)
            put("sourceState", "UNBOUND"); put("error", "BASE_REF_NOT_FOUND: not actually a source refusal")
        }
        assertEquals("The engine died before it could read your message", SessionRunStart.card(unbound)!!.why)
    }

    @Test fun workDirErrorsTakePrecedenceOverWordsInsideThePath() {
        val dir = "/srv/offline-not-installed"
        for (tail in listOf("does not exist", "is not a directory", "is not usable: stat: permission denied")) {
            val card = SessionRunStart.card(
                session(error = "failed to spawn claude: working directory $dir $tail"),
                runnerName = "build-box",
            )!!
            assertEquals("The working directory on build-box can’t be used", card.why)
            assertEquals("", card.body)
            assertEquals(listOf("working directory $dir $tail"), card.lines)
            assertEquals(en.t(SessionRunStart.endedFoot), card.footer)
        }
    }

    @Test fun dshUnsupportedPlatformMapsToEngineUnsupportedCard() {
        for (code in listOf("DSH_PLATFORM_UNSUPPORTED: freebsd", "DSH_NODE_UNSUPPORTED: node 22")) {
            val card = SessionRunStart.card(session(status = "PENDING", error = code), runnerName = "bsd-box", engine = "dsh")!!
            assertEquals("DeepSeek Harness can’t run on bsd-box", card.why)
            assertTrue(card.body.contains("Node 26"))
            assertEquals(listOf(SessionRunStart.Kind.OPEN_RUNNER), card.actions.map { it.kind })
            assertEquals(en.t(SessionRunStart.waitingFoot), card.footer)
        }
    }

    @Test fun signedOutErrorsDrawBothBeforeAndAfterSignInAndDeferAutoRetryErrors() {
        val err = "Failed to authenticate: Claude Code is installed on this runner but not signed in."
        val before = SessionRunStart.card(session(error = err, taskId = null), runnerName = "Orbit Cloud", engine = "claude", signedIn = false)!!
        assertEquals("Claude Code needs authentication", before.why)
        assertEquals(err, before.body)
        assertEquals(listOf(SessionRunStart.Kind.OPEN_PROVIDERS, SessionRunStart.Kind.SEND_IT_AGAIN), before.actions.map { it.kind })

        val after = SessionRunStart.card(session(error = err, taskId = null), runnerName = "Orbit Cloud", engine = "claude", signedIn = true)!!
        assertEquals("Claude Code is signed in on “Orbit Cloud”", after.why)
        assertEquals("This runner is ready. Send your message again to continue.", after.body)
        assertEquals(listOf(SessionRunStart.Kind.SEND_IT_AGAIN, SessionRunStart.Kind.OPEN_PROVIDERS), after.actions.map { it.kind })
        assertEquals("Open Machines & models", after.actions.last().label)
        val task = SessionRunStart.card(session(error = err), engine = "claude", signedIn = true)!!
        assertEquals("This runner is ready. Start it again to run the task.", task.body)
        assertEquals(SessionRunStart.Kind.START_IT_AGAIN, task.actions.first().kind)

        // Connection failures wrapped as "Failed to authenticate" defer to AutoRetryCard.
        assertNull(SessionRunStart.card(session(error = err), engine = "claude", isAutoRetryError = { true }))
    }

    @Test fun genericFailedWithZeroTurnsCatchesUnrecognizedAndBlankErrors() {
        val blank = SessionRunStart.card(buildJsonObject {
            put("id", "s"); put("status", "FAILED"); put("runStatus", "FAILED"); put("numTurns", 0); put("error", "")
        })!!
        assertEquals("The engine died before it could read your message", blank.why)
        assertTrue(blank.body.contains("exited on startup with no output"))
        assertEquals(emptyList<String>(), blank.lines)
        assertEquals(en.t(SessionRunStart.endedFoot), blank.footer)

        val unknown = SessionRunStart.card(buildJsonObject {
            put("id", "s"); put("status", "FAILED"); put("runStatus", "FAILED"); put("numTurns", 0); put("error", "unexpected exec error")
        })!!
        assertEquals("The engine died before it could read your message", unknown.why)
        assertEquals("", unknown.body)
        assertEquals(listOf("unexpected exec error"), unknown.lines)

        // Suppressed when turns > 0, engineStartedAt is set, retry is pending, or AutoRetryCard owns the error.
        assertNull(SessionRunStart.card(buildJsonObject {
            put("id", "s"); put("status", "FAILED"); put("runStatus", "FAILED"); put("numTurns", 2); put("error", "boom")
        }))
        assertNull(SessionRunStart.card(buildJsonObject {
            put("id", "s"); put("status", "FAILED"); put("runStatus", "FAILED"); put("numTurns", 0); put("engineStartedAt", "2026-12-20T00:00:00Z"); put("error", "boom")
        }))
        assertNull(SessionRunStart.card(buildJsonObject {
            put("id", "s"); put("status", "FAILED"); put("runStatus", "FAILED"); put("numTurns", 0); put("retryAt", java.time.Instant.now().plusSeconds(60).toString()); put("error", "runner offline")
        }))
        assertNull(SessionRunStart.card(buildJsonObject {
            put("id", "s"); put("status", "FAILED"); put("runStatus", "FAILED"); put("numTurns", 0); put("error", "API Error: 529 overloaded")
        }, isAutoRetryError = { true }))
    }

    @Test fun queuedWaitGatesSuppressNeverStartedCard() {
        for (reason in listOf("runner_memory_low", "disk_below_floor", "runner_disk_busy", "WORKSPACE_CLONING")) {
            assertNull(reason, SessionRunStart.card(buildJsonObject {
                put("id", "s"); put("status", "PENDING"); put("runStatus", "PENDING"); put("runState", "QUEUED")
                put("queuedReason", reason); put("error", "runner offline")
            }))
        }
    }

    @Test fun aFailedCloneOffersItsRetry() {
        val detail = buildJsonObject {
            put("id", "s"); put("status", "PENDING"); put("runStatus", "PENDING"); put("runState", "QUEUED")
            put("queuedReason", "WORKSPACE_CLONE_FAILED"); putJsonObject("workspace") { put("cloneError", " git clone exited 128 ") }
        }
        val card = SessionRunStart.card(detail, runnerName = "mini", cloneRepository = "acme/api")!!
        assertEquals("mini couldn’t clone acme/api", card.why)
        assertEquals("This run starts once the clone is done. Retry it, and your message goes as soon as the repository is there.", card.body)
        assertEquals(listOf("git clone exited 128"), card.lines)
        assertEquals(listOf("Retry the clone", "Open the runner"), card.actions.map { it.label })
        assertTrue(card.actions.first().primary)
        assertEquals(en.t(SessionRunStart.waitingFoot), card.footer)
        assertEquals("this runner couldn’t clone this workspace’s repository", SessionRunStart.card(detail)!!.why)
    }

    /** Kotlin cannot import the web card or OrbitKit's, so this reads both: every fixAction is handled in OrbitKit with catalog keys
     * translated in both en and zh-Hans, and every sentence a machine-side card draws shares its catalog key with web's `RunNeverStartedCard.tsx`. */
    @Test fun theCardsWordsAreOrbitKitsAndTheWebs() {
        val root = generateSequence(java.io.File(System.getProperty("user.dir"))) { it.parentFile }
            .first { java.io.File(it, "src/web/src/components/RunNeverStartedCard.tsx").isFile }
        fun source(path: String) = java.io.File(root, path).readText().replace(Regex("\\s+"), " ")
        val swift = source("src/macos/OrbitKit/Sources/OrbitKit/App/SessionRunStart.swift")
        val web = source("src/web/src/components/RunNeverStartedCard.tsx")
        val table = Regex("SOURCE_FIX_ACTIONS\\b[^=]*= \\{(.*?)\\}").find(source("src/shared/src/source.ts"))!!.groupValues[1]
        val actions = Regex("[A-Z_]+: '([A-Z_]+)'").findAll(table).map { it.groupValues[1] }.toSet()
        assertEquals(15, actions.size)
        for (action in actions) {
            val (enWhy, enBody) = SessionRunStart.refusalProse(action, en)
            val (zhWhy, zhBody) = SessionRunStart.refusalProse(action, zh)
            assertTrue(action, swift.contains("case \"$action\":"))
            assertTrue(action, enWhy.isNotEmpty() && enBody.isNotEmpty())
            assertNotEquals(action, enWhy, zhWhy)
            assertNotEquals(action, enBody, zhBody)
            if (action == "CLONE_WORKSPACE_REPO") {
                assertEquals(SessionRunStart.nextStep("CLONE_WORKSPACE_REPO", null, en), enBody)
                assertEquals(SessionRunStart.nextStep("CLONE_WORKSPACE_REPO", null, zh), zhBody)
            }
        }
        val sharedKeys = listOf(
            Projects.runnerNeverTitle, Projects.runnerNeverWaitingFoot, Projects.runnerNeverEndedFoot,
            Sessions.transcriptInstallFromMachines, Projects.runnerNeverInstallWaiting,
            Projects.runnerNeverOffline, Projects.runnerNeverOfflineBody, Projects.runnerNeverDied,
            Projects.runnerNeverDiedBody, Sessions.transcriptDshUnsupportedDesc,
            Projects.runnerNeverReadyStart, Projects.runnerNeverReadySend,
            Projects.runnerNeverStartAgain, Projects.runnerNeverSendAgain,
            Projects.runnerNeverOpenRunner, Sessions.consoleManagedOpenMachines, Sessions.ownerRequestChat,
        )
        val args = mapOf("machine" to "M")
        for (key in sharedKeys) {
            assertTrue("web no longer references $key", web.contains("'$key'"))
            assertNotEquals("missing zh-Hans translation for $key", en.t(key, args), zh.t(key, args))
        }
        assertEquals(en.t(Projects.runnerNeverTitle), SessionRunStart.title(en))
        assertEquals(zh.t(Projects.runnerNeverTitle), SessionRunStart.title(zh))
    }

    @Test fun theSourceColumnsDecodeAndAnOlderPayloadDecodesToo() {
        val full = Wire.json.parseToJsonElement("""{"id":"s","status":"FAILED","sourceState":"REFUSED","sourceRefusalCode":"BASE_REF_NOT_FOUND",
            "sourceRefusalDetail":{"fixAction":"FIX_REF","ref":"refs/heads/project/p","stderr":"fatal: no ref","refAuthority":"origin","remoteName":"origin"}}""").jsonObject
        assertEquals("fatal: no ref", SessionRunStart.said(full.obj("sourceRefusalDetail")))
        assertNotNull(SessionRunStart.card(full))
        assertNull(SessionRunStart.card(Wire.json.parseToJsonElement("""{"id":"s","status":"RUNNING"}""").jsonObject))
    }

    @Test fun theRunnersWordsComeFromStderrThenReason() {
        assertEquals("from stderr", SessionRunStart.said(buildJsonObject { put("stderr", " from stderr "); put("reason", "from reason") }))
        assertEquals("from reason", SessionRunStart.said(buildJsonObject { put("stderr", "  "); put("reason", "from reason") }))
        assertNull(SessionRunStart.said(buildJsonObject { put("stderr", "\n") }))
        assertEquals("project/x", SessionRunStart.branchName("refs/heads/project/x"))
        assertEquals("refs/tags/v1", SessionRunStart.branchName("refs/tags/v1"))
    }

    /** The project page's blocker for a refused source names the refusal and whose runs it refuses. */
    @Test fun aSourceUnresolvedBlockerNamesTheRefusalAndWhoseRunsItRefuses() {
        val blocker = buildJsonObject {
            put("kind", "SOURCE_UNRESOLVED"); put("owner", "USER")
            putJsonObject("detail") {
                put("code", "BASE_REF_NOT_FOUND"); put("fixAction", "FIX_REF"); put("ref", "refs/heads/project/34bZ3i4AvgJaaow5E9tH")
                putJsonArray("taskIds") { add("t1"); add("t2") }
            }
        }
        assertEquals(listOf("BASE_REF_NOT_FOUND · refs/heads/project/34bZ3i4AvgJaaow5E9tH", "Wire the drain watchdog", "t2"),
            SessionRunStart.blockerSourceLines(blocker) { if (it == "t1") "Wire the drain watchdog" else null })
        assertEquals(listOf("BASE_REF_NOT_FOUND · refs/heads/project/34bZ3i4AvgJaaow5E9tH", "t1", "t2"),
            SessionRunStart.blockerSourceLines(blocker) { null })
        assertEquals(emptyList<String>(), SessionRunStart.blockerSourceLines(JsonObject(blocker + ("kind" to JsonPrimitive("MERGE_REFUSED")))) { null })
        assertEquals("Its baseline is a branch that doesn't exist yet", SessionRunStart.refusalProse("FIX_REF").first)
    }

    // A team's session that waits for a sign-in of the member who asked for it (docs/team-design.md §6.2).

    private val rule = "Not signed in to Claude Code on this runner. A session runs only on a login of the member who asked for it, "
    private val theirsToEnd = rule + "never on another member's. It starts once they sign in on the runner's page, or with one of the team's keys."
    private fun held(error: String, status: String = "PENDING", taskId: String? = null) =
        JsonObject(session(status, error, taskId = taskId) + ("requestedById" to JsonPrimitive("u1")))

    @Test fun aWaitForTheRequestersSignInIsTheServersWordsAndTheirsAloneToEnd() {
        for (taskId in listOf(null, "task-1")) {
            val mine = SessionRunStart.card(held(theirsToEnd, taskId = taskId), readerId = "u1", engine = "claude")!!
            assertEquals("Waiting for a sign-in", mine.title)
            assertEquals("" to theirsToEnd, mine.why to mine.body)
            assertEquals(listOf(SessionRunStart.Action(SessionRunStart.Kind.OPEN_RUNNER, "Open the runner")), mine.actions)
            assertNull(mine.footer)
            for (reader in listOf("u2", null)) {
                val theirs = SessionRunStart.card(held(theirsToEnd, taskId = taskId), readerId = reader, engine = "claude")!!
                assertEquals(mine.copy(actions = emptyList()), theirs)
            }
        }
    }

    @Test fun aWaitNoSignInEndsOffersNothing() {
        for (end in listOf("and nobody asked for this one. It starts with one of the team's keys.",
            "and this runner is another member's own. It starts with one of the team's keys, or on another machine.")) {
            val card = SessionRunStart.card(held(rule + end), readerId = "u1", engine = "claude")!!
            assertEquals("Waiting for a sign-in", card.title)
            assertEquals(rule + end, card.body)
            assertEquals(emptyList<SessionRunStart.Action>(), card.actions)
        }
    }

    @Test fun anySignedOutRunOfAPersonalAccountReadsAsItDid() {
        val said = "Not signed in to Claude Code on this runner"
        for (status in listOf("PENDING", "FAILED")) {
            val card = SessionRunStart.card(held(said, status), readerId = "u1", engine = "claude")!!
            assertNull(card.title)
            assertEquals(listOf(SessionRunStart.Kind.OPEN_PROVIDERS, SessionRunStart.Kind.SEND_IT_AGAIN), card.actions.map { it.kind })
        }
    }
}
