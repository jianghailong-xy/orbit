package io.orbitd.android.reader

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.RunEvent
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * Main checkout Git on Android (docs/main-checkout-git-contract.md): the transcript rows the two notices become, when the bar shows and
 * what it offers, the request bodies, the result lines and the isolation dialogs — held to `src/shared/src/main-checkout-git.fixture.json`
 * and the copy in `src/shared/src/mainCheckoutGit.ts`, which web and the runner are held to as well.
 */
class MainCheckoutTest {
    private fun shared(name: String) = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .map { File(it, "src/shared/src/$name") }.first { it.isFile }
    private val fixture by lazy { Wire.json.parseToJsonElement(shared("main-checkout-git.fixture.json").readText()).jsonObject }
    private val source by lazy { shared("mainCheckoutGit.ts").readText() }
    private fun json(text: String) = Wire.json.parseToJsonElement(text).jsonObject
    private fun event(seq: Long, type: String, payload: JsonObject) = RunEvent(type, seq, payload)

    // ---- Row mapping ----------------------------------------------------------------------------------------

    @Test fun theChangedNoticeIsACardRowAndAResultNoticeAResultRow() {
        val changed = fixture["changedNotice"]!!.jsonObject
        val result = buildJsonObject {
            put("noticeKind", MainCheckout.NOTICE_RESULT); put("notice", "Pushed main to origin (62325fb..8d41e0c).")
            put("result", fixture["results"]!!.jsonArray[2].jsonObject["result"]!!)
        }
        val rows = transcriptRows(listOf(
            event(1, "user", json("""{"text":"Fix the retry loop"}""")),
            event(2, "assistant", json("""{"text":"Done."}""")),
            event(3, "system", changed),
            event(4, "system", result),
            event(5, "system", json("""{"notice":"Something else to know"}""")),
        ))
        assertEquals(listOf("user", "assistant", MainCheckout.ROW_CARD, MainCheckout.ROW_RESULT, "notice"), rows.map { it.event.type })
        // Each keeps its own sequence (a link to the record lands on it) and its payload, which the row reads.
        assertEquals(listOf("event:3", "event:4"), rows.subList(2, 4).map { it.key })
        val card = MainCheckout.changedNotice(rows[2].event.fields)!!
        assertEquals(3, card.fileCount)
        assertEquals(listOf("src/api/client.ts", "src/api/retry.test.ts", "src/api/retry.ts"), card.files.map { it.path })
        assertEquals(MainCheckout.File("src/api/client.ts", "M", 12, 3), card.files[0])
        assertEquals("push", MainCheckout.resultNotice(rows[3].event.fields)!!.kind)
    }

    @Test fun aNoticeTheClientCannotReadStaysItsTextLine() {
        // A result notice without its result, or a card without its root, is still the sentence it carries.
        val rows = transcriptRows(listOf(
            event(1, "system", json("""{"noticeKind":"main-checkout-action-result","notice":"Cancelled: nothing was changed."}""")),
            event(2, "system", json("""{"noticeKind":"main-checkout-changed","notice":"3 files changed"}""")),
        ))
        assertEquals(listOf("notice" to "Cancelled: nothing was changed.", "notice" to "3 files changed"), rows.map { it.event.type to it.event.body() })
    }

    @Test fun theCardsNoticeIsItsTitleAndSubtitle() {
        val notice = fixture["changedNotice"]!!.jsonObject
        val card = MainCheckout.changedNotice(notice)!!
        assertEquals(notice["notice"]!!.jsonPrimitive.content,
            MainCheckout.cardTitle(card.fileCount, card.truncated) + " " + MainCheckout.cardSubtitle(card.root, card.branch))
        assertEquals("At least 200 files changed in the main checkout during this turn", MainCheckout.cardTitle(200, true))
        assertEquals("and 14 more", MainCheckout.moreFiles(14))
        assertEquals("Orbit stopped counting at 200 files.", MainCheckout.truncatedNote())
        assertEquals("Copies them onto orbit/fix-retry-backoff, then clears them from the main checkout. A recovery branch is saved first.",
            MainCheckout.moveHint("orbit/fix-retry-backoff"))
    }

    // ---- Bar visibility ---------------------------------------------------------------------------------------

    @Test fun theBarReadsTheHeartbeatCounts() {
        val repo = fixture["heartbeatRepo"]!!.jsonObject
        val bar = MainCheckout.bar(repo, actionsSupported = true)!!
        assertEquals("7 uncommitted files · 1 commit not pushed", bar.status)
        assertEquals(MainCheckout.Button.REVIEW, bar.button)
        assertEquals("main", bar.branch)
        assertEquals(repo["fingerprint"]!!.jsonPrimitive.content, bar.fingerprint)
    }

    @Test fun theBarHidesOnACleanPushedCheckoutAndOnARunnerWithoutCounts() {
        val repo = fixture["heartbeatRepo"]!!.jsonObject
        fun with(vararg pairs: Pair<String, JsonElement?>) = JsonObject(repo.toMutableMap().apply {
            pairs.forEach { (k, v) -> if (v == null) remove(k) else put(k, v) }
        })
        assertNull(MainCheckout.bar(with("fileCount" to JsonPrimitive(0), "ahead" to JsonPrimitive(0), "state" to JsonPrimitive("clean")), true))
        assertNull("an older runner reports no counts", MainCheckout.bar(with("fileCount" to null), true))
        assertNull(MainCheckout.bar(null, true))
        // Clean, but a commit not pushed: the bar stays, and offers Push.
        val ahead = MainCheckout.bar(with("fileCount" to JsonPrimitive(0), "state" to JsonPrimitive("clean")), true)!!
        assertEquals("1 not pushed", ahead.status)
        assertEquals(MainCheckout.Button.PUSH, ahead.button)
        assertEquals("Push to origin/main", MainCheckout.pushLabel(ahead.upstream!!))
        // Dirty, nothing ahead.
        assertEquals("1 uncommitted file", MainCheckout.bar(with("fileCount" to JsonPrimitive(1), "ahead" to JsonPrimitive(0)), true)!!.status)
    }

    // ---- Commits not pushed (docs/main-checkout-unpushed-commits-design.md) -----------------------------------

    private fun commit(n: Int) = buildJsonObject {
        put("sha", "%040d".format(n)); put("subject", "commit $n"); put("committedAt", "2026-11-26T10:00:00Z")
        putJsonArray("files") { add(buildJsonObject { put("path", "a$n.ts"); put("status", "M"); put("additions", 2); put("deletions", 1) }) }
        put("filesTruncated", false)
    }
    private fun snapshot(commits: Int?, ahead: Int = commits ?: 0, files: Int = 0, truncated: Boolean = false) = MainCheckout.snapshot(buildJsonObject {
        put("root", "/r"); put("branch", "develop"); put("upstream", "origin/develop"); put("ahead", ahead)
        putJsonArray("files") { repeat(files) { add(buildJsonObject { put("path", "f$it.ts"); put("status", "M") }) } }
        if (commits != null) putJsonArray("commits") { repeat(commits) { add(commit(it + 1)) } }
        if (truncated) put("commitsTruncated", true)
    })!!

    @Test fun aSnapshotReadsItsCommitsInTheWorktreesShapeAndAnOlderRunnerHasNone() {
        val with = snapshot(2)
        assertEquals(listOf("commit 1", "commit 2"), with.commits!!.map { it.subject })
        assertEquals(listOf("a1.ts"), with.commits!![0].files.map { it.path })
        assertFalse(with.commitsTruncated)
        assertNull("absent = an older runner", snapshot(null, ahead = 3).commits)
        assertTrue(snapshot(20, ahead = 25, truncated = true).commitsTruncated)
    }

    /** The runner's real answers (21 commits not pushed, 3 dirty files; one commit's read), as the web task captured them. */
    private val unpushed by lazy { Wire.json.parseToJsonElement(shared("main-checkout-unpushed.fixture.json").readText()).jsonObject }

    @Test fun theRunnersRealSnapshotParsesWithItsTwentyCommitsAndTheTruncationFlag() {
        val snap = MainCheckout.snapshot(unpushed["plain"]!!.jsonObject["snapshot"]!!.jsonObject)!!
        assertEquals(21, snap.ahead)
        assertEquals(20, snap.commits!!.size)
        assertTrue(snap.commitsTruncated)
        assertEquals(3, snap.files.size)
        assertEquals("fix(web): Settings and Admin nav take the sidebar's width, so the page panel doesn't jump", snap.commits!![0].subject)
        assertEquals(listOf("src/web/src/index.css", "src/web/src/pages/SettingsLayout.tsx"), snap.commits!![0].files.map { it.path })
        // The runner's commit files carry no status letter and no filesTruncated: the worktree's shape, read as it reads it.
        assertEquals("", snap.commits!![0].files[0].status)
        assertFalse(snap.commits!![0].filesTruncated)
        val group = MainCheckout.notPushed(snap)!!
        assertEquals("Not pushed · 21", group.heading)
        assertEquals(1, group.shown.size); assertEquals(19, group.hidden); assertEquals(1, group.notListed)
        assertEquals("and 1 more not listed", MainCheckout.notListed(group.notListed))
        assertEquals("a clean checkout lists all twenty", 20, MainCheckout.notPushed(snap.copy(files = emptyList()))!!.shown.size)
    }

    @Test fun aCommitReadAnswersItsOwnPatchesAlongsideTheSnapshot() {
        val view = MainCheckout.view(unpushed["commit"]!!.jsonObject.let { JsonObject(it + ("actionsSupported" to JsonPrimitive(true))) })!!
        assertEquals(20, view.snapshot.commits!!.size)
        assertEquals("src/web/src/index.css", view.diffs.single()["path"]!!.jsonPrimitive.content)
        assertTrue(view.diffs.single()["patch"]!!.jsonPrimitive.content.contains("@@ -1,3 +1,2 @@"))
    }

    @Test fun theBarStatusIsTheShortFormWhenCleanAndKeepsTodaysWordsWhenDirty() {
        assertEquals("4 not pushed", MainCheckout.barStatus(0, 4))
        assertEquals("Clean", MainCheckout.barStatus(0, 0))
        assertEquals("3 uncommitted files · 4 commits not pushed", MainCheckout.barStatus(3, 4))
    }

    @Test fun cleanListsEveryCommitDirtyFoldsToOneRowAndMore() {
        val clean = MainCheckout.notPushed(snapshot(4))!!
        assertEquals("Not pushed · 4", clean.heading)
        assertEquals(4, clean.shown.size); assertEquals(0, clean.hidden)
        assertEquals("On develop, not on origin/develop.", clean.footer)
        val dirty = MainCheckout.notPushed(snapshot(4, files = 3))!!
        assertEquals(listOf("commit 1"), dirty.shown.map { it.subject })
        assertEquals(3, dirty.hidden)
        assertEquals("3 more", MainCheckout.moreCommits(dirty.hidden))
        assertEquals("expanding shows them all", 4, MainCheckout.notPushed(snapshot(4, files = 3), expanded = true)!!.shown.size)
        assertNull("no list, no group", MainCheckout.notPushed(snapshot(null, ahead = 4)))
    }

    @Test fun pastTheCapTheLastLineCountsTheCommitsNotListed() {
        val capped = MainCheckout.notPushed(snapshot(20, ahead = 25, truncated = true))!!
        assertEquals("Not pushed · 25", capped.heading)
        assertEquals("and 5 more not listed", MainCheckout.notListed(capped.notListed))
        assertEquals(0, MainCheckout.notPushed(snapshot(4))!!.notListed)
    }

    @Test fun withoutTheCapabilityTheBarSaysItsStateAndOffersNothing() {
        val bar = MainCheckout.bar(fixture["heartbeatRepo"]!!.jsonObject, actionsSupported = false)!!
        assertEquals("7 uncommitted files · 1 commit not pushed", bar.status)
        assertNull(bar.button)
    }

    @Test fun aWorktreeSessionReviewsAndASharedOneReviewsAndCommits() {
        assertEquals("Review", MainCheckout.reviewLabel(isolated = true))
        assertEquals("Review and commit…", MainCheckout.reviewLabel(isolated = false))
    }

    // ---- Request encoding -------------------------------------------------------------------------------------

    @Test fun eachKindSendsExactlyTheContractsFieldsInItsOrder() {
        val expected = fixture["requests"]!!.jsonArray.map { it.jsonObject }
        val fp = expected[0]["fingerprint"]!!.jsonPrimitive.content
        val built = listOf(
            MainCheckout.move("/root/orbit", fp, listOf("src/api/client.ts", "src/api/retry.ts"), "sess-1", "req-move", null),
            MainCheckout.commit("/root/orbit", fp, listOf("src/api/client.ts"), "  Add retry backoff\n", "req-commit", null),
            MainCheckout.push("/root/orbit", fp, "req-push", null),
            MainCheckout.rescue("/root/orbit", fp, "req-rescue", null),
            MainCheckout.discard("/root/orbit", fp, listOf("src/api/retry.ts"), "req-discard", null),
            MainCheckout.setIdentity("/root/orbit", fp, " Ada Lovelace ", "ada@example.com\n", "req-set-identity", null),
        ).map(MainCheckout::encode)
        assertEquals(expected, built)
        // Byte for byte, field order included.
        assertEquals(expected.map { it.toString() }, built.map { it.toString() })
    }

    @Test fun theSessionPressedInRidesAlongAndFieldsOfOtherKindsNeverDo() {
        val stray = MainCheckout.Request("push", "/r", "mc1:a:b", "req", files = listOf("x"), message = "m", targetSessionId = "s",
            initiatedFromSessionId = "sess-9")
        assertEquals("""{"kind":"push","root":"/r","fingerprint":"mc1:a:b","requestId":"req","initiatedFromSessionId":"sess-9"}""",
            MainCheckout.encode(stray).toString())
        val rescue = MainCheckout.encode(MainCheckout.rescue("/r", "mc1:a:b", "req", "sess-9"))
        assertFalse("files" in rescue)
        assertEquals("sess-9", rescue["initiatedFromSessionId"]!!.jsonPrimitive.content)
    }

    // ---- Result lines (board 03) ------------------------------------------------------------------------------

    @Test fun everyFixtureResultSaysItsExactLine() {
        fixture["results"]!!.jsonArray.map { it.jsonObject }.forEach { case ->
            val name = case["name"]!!.jsonPrimitive.content
            val result = MainCheckout.result(case["result"]!!.jsonObject)!!
            val view = case["view"] as? JsonObject
            val line = MainCheckout.resultLine(result, sessionId = view?.get("sessionId")?.jsonPrimitive?.content,
                targetTitle = view?.get("targetTitle")?.jsonPrimitive?.content, isolated = view?.get("isolated")?.jsonPrimitive?.booleanOrNull ?: true)
            assertEquals(name, case["lead"]!!.jsonPrimitive.content, line.lead)
            assertEquals(name, case["text"]!!.jsonPrimitive.content, line.text)
            val link = case["link"] as? JsonObject
            assertEquals(name, link?.let { MainCheckout.Link(it["action"]!!.jsonPrimitive.content, it["label"]!!.jsonPrimitive.content) }, line.link)
        }
    }

    // ---- Missing git identity ---------------------------------------------------------------------------------

    @Test fun theMissingIdentityLineIsTheFixturesForMoveRescueDiscardAndCommit() {
        val results = fixture["results"]!!.jsonArray.map { it.jsonObject }
        assertEquals(32, results.size)
        for (kind in listOf("move", "rescue", "discard", "commit")) {
            val case = results.first { it["name"]!!.jsonPrimitive.content == "GIT_IDENTITY_MISSING $kind" }
            val result = MainCheckout.result(case["result"]!!.jsonObject)!!
            assertEquals("GIT_IDENTITY_MISSING", result.code)
            val line = MainCheckout.resultLine(result)
            assertEquals(kind, case["text"]!!.jsonPrimitive.content, line.text)
            assertEquals(kind, case["lead"]!!.jsonPrimitive.content, line.lead)
            assertEquals(kind, MainCheckout.Tone.REFUSED, line.tone)
            assertNull(kind, line.link)
        }
        val commit = results.first { it["name"]!!.jsonPrimitive.content == "GIT_IDENTITY_MISSING commit" }
        val read = MainCheckout.result(commit["result"]!!.jsonObject)!!
        assertEquals("Ada Lovelace", read.identityName)
        assertNull(read.identityEmail)
    }

    @Test fun theFormsCopyAndValidationAreTheSharedOnes() {
        assertEquals("Name", MainCheckout.COPY_IDENTITY_NAME)
        assertEquals("Email", MainCheckout.COPY_IDENTITY_EMAIL)
        assertEquals("Save and try again", MainCheckout.COPY_IDENTITY_SUBMIT)
        assertEquals("Saving…", MainCheckout.COPY_IDENTITY_SAVING)
        assertEquals("Saved as user.name and user.email in /root/orbit/.git/config only, not your global git config.",
            MainCheckout.identityNote("/root/orbit"))
        assertEquals("Enter a name.", MainCheckout.identityFieldError("name", "  "))
        assertEquals("Enter an email.", MainCheckout.identityFieldError("email", ""))
        assertEquals("The name must be one line.", MainCheckout.identityFieldError("name", "Ada\nLovelace"))
        assertEquals("The email must be one line.", MainCheckout.identityFieldError("email", "a@b\r.c"))
        assertNull(MainCheckout.identityFieldError("name", "Ada Lovelace"))
        assertNull(MainCheckout.identityFieldError("email", "ada@example.com"))
    }

    @Test fun aLaterSavedIdentityOnTheSameCheckoutAnswersTheRefusal() {
        val results = fixture["results"]!!.jsonArray.map { it.jsonObject }
        fun result(name: String) = MainCheckout.result(results.first { it["name"]!!.jsonPrimitive.content == name }["result"]!!.jsonObject)!!
        val refusal = result("GIT_IDENTITY_MISSING move")
        assertFalse(MainCheckout.identityAnswered(refusal, emptyList()))
        assertFalse(MainCheckout.identityAnswered(refusal, listOf(result("set_identity ACTION_FAILED"))))
        assertTrue(MainCheckout.identityAnswered(refusal, listOf(result("set_identity ACTION_FAILED"), result("set_identity done"))))
        assertFalse(MainCheckout.identityAnswered(refusal, listOf(result("set_identity done").copy(root = "/elsewhere"))))
    }

    @Test fun submitSendsSetIdentityThenTheRefusedActionAgainUnderANewRequestId() {
        val case = fixture["results"]!!.jsonArray.map { it.jsonObject }.first { it["name"]!!.jsonPrimitive.content == "GIT_IDENTITY_MISSING move" }
        val notice = buildJsonObject {
            put("noticeKind", MainCheckout.NOTICE_RESULT); put("notice", case["text"]!!)
            put("result", case["result"]!!)
            put("retry", buildJsonObject {
                put("kind", "move"); put("root", "/root/orbit"); put("fingerprint", "mc1:abc:def")
                put("files", JsonArray(listOf(JsonPrimitive("src/a.ts")))); put("targetSessionId", "sess-1")
            })
        }
        val retry = MainCheckout.retryOf(notice)!!
        assertEquals("""{"kind":"set_identity","root":"/root/orbit","fingerprint":"mc1:abc:def","name":"Ada","email":"ada@example.com",""" +
            """"requestId":"a","initiatedFromSessionId":"s1"}""",
            MainCheckout.encode(MainCheckout.setIdentity(retry.root, retry.fingerprint, "Ada", "ada@example.com", "a", "s1")).toString())
        assertEquals("""{"kind":"move","root":"/root/orbit","fingerprint":"mc1:abc:def","files":["src/a.ts"],"targetSessionId":"sess-1",""" +
            """"requestId":"b","initiatedFromSessionId":"s1"}""",
            MainCheckout.encode(MainCheckout.retrying(retry, "b", "s1")).toString())
        // A line from an older server carries no retry, so nothing asks.
        assertNull(MainCheckout.retryOf(buildJsonObject { put("result", case["result"]!!) }))
    }

    /** The notice the apiserver itself wrote (`identityNotice.payload`, asserted equal to the service's stored line by
     *  main-checkout.pg.spec.ts), read through the session rows; the bodies the form then sends, field by field. */
    @Test fun theApiserversIdentityNoticeDecodesAndDrivesSetIdentityThenRetry() {
        val fx = fixture["identityNotice"]!!.jsonObject
        val payload = fx["payload"]!!.jsonObject
        val row = transcriptRows(listOf(event(11, "system", payload))).single()
        assertEquals(MainCheckout.ROW_RESULT, row.event.type)
        val result = MainCheckout.resultNotice(row.event.fields)!!
        assertEquals("GIT_IDENTITY_MISSING", result.code)
        assertEquals("orbit-hpc", result.runnerName)
        assertEquals("Ada Lovelace", result.identityName)
        assertEquals("ada@old.example", result.identityEmail)
        assertEquals(payload["notice"]!!.jsonPrimitive.content, MainCheckout.resultLine(result).text)
        val retry = MainCheckout.retryOf(row.event.fields)!!
        val expected = payload["retry"]!!.jsonObject
        assertEquals(expected["kind"]!!.jsonPrimitive.content, retry.kind)
        assertEquals(expected["root"]!!.jsonPrimitive.content, retry.root)
        assertEquals(expected["fingerprint"]!!.jsonPrimitive.content, retry.fingerprint)
        assertEquals(expected["files"]!!.jsonArray.map { it.jsonPrimitive.content }, retry.files)
        assertEquals(expected["message"]!!.jsonPrimitive.content, retry.message)
        assertNull(retry.targetSessionId)

        val submit = fx["submit"]!!.jsonObject
        val session = fx["sessionId"]!!.jsonPrimitive.content
        val identity = MainCheckout.setIdentity(retry.root, retry.fingerprint, submit["name"]!!.jsonPrimitive.content,
            submit["email"]!!.jsonPrimitive.content, fx["setIdentityRequestId"]!!.jsonPrimitive.content, session)
        assertEquals(fx["setIdentityBody"]!!.jsonObject, MainCheckout.encode(identity))
        assertEquals(fx["setIdentityBody"]!!.jsonObject.toString(), MainCheckout.encode(identity).toString())
        val again = MainCheckout.retrying(retry, fx["retryRequestId"]!!.jsonPrimitive.content, session)
        assertEquals(fx["retryBody"]!!.jsonObject, MainCheckout.encode(again))
        assertEquals(fx["retryBody"]!!.jsonObject.toString(), MainCheckout.encode(again).toString())
        assertNotEquals(identity.requestId, again.requestId)
        assertEquals(identity.fingerprint, again.fingerprint)
    }

    @Test fun openInANewSessionAsksAboutTheRescueBranchInTheMacOSClientsWords() {
        assertEquals("The main checkout's uncommitted changes were saved to orbit/rescue-8c9454aa. " +
            "Look at what that branch holds compared with its parent and tell me what it contains.",
            MainCheckout.rescuePrompt("orbit/rescue-8c9454aa"))
    }

    @Test fun theSuccessVariantsReadAsTheContractSays() {
        val move = MainCheckout.Result("r", "move", "/root/orbit", "done", branch = "main", fileCount = 2, remaining = 1,
            rescueBranch = "orbit/rescue-5f2c1a9", targetSessionId = "sess-2")
        assertEquals("Moved 2 files into the worktree of “Bump eslint to 9”. The main checkout still has 1 other uncommitted file. " +
            "A copy of what it held is on orbit/rescue-5f2c1a9.", MainCheckout.resultLine(move, "sess-1", "Bump eslint to 9").text)
        val commit = MainCheckout.Result("r", "commit", "/root/orbit", "done", branch = "main", fileCount = 3, head = "8d41e0c1234",
            subject = "Add retry backoff", upstream = "origin/main")
        assertEquals("Committed 3 files to main in the main checkout as 8d41e0c “Add retry backoff”. Not pushed yet.",
            MainCheckout.resultLine(commit, isolated = false).text)
        val push = MainCheckout.Result("r", "push", "/root/orbit", "done", branch = "b", remoteAfter = "8d41e0c999", upstream = "origin/b")
        assertEquals("Pushed b to origin as a new branch (8d41e0c).", MainCheckout.resultLine(push).text)
        assertEquals(MainCheckout.Tone.WAITING, MainCheckout.resultLine(MainCheckout.Result("r", "push", "/r", "waiting", "RUNNER_OFFLINE")).tone)
    }

    // ---- Board 04 isolation dialogs -----------------------------------------------------------------------------

    @Test fun turningOnAsksOnlyWhenTheCheckoutIsDirtyStuckOrUnseen() {
        val repo = fixture["heartbeatRepo"]!!.jsonObject
        assertEquals(MainCheckout.IsolationDialog.Dirty("The main checkout /root/orbit has 7 uncommitted files. New sessions start from the last " +
            "commit on main (62325fb), so they won't see those files."), MainCheckout.turnOnDialog(repo))
        assertNull(MainCheckout.turnOnDialog(json("""{"root":"/root/orbit","state":"clean","fileCount":0}""")))
        assertEquals(MainCheckout.IsolationDialog.Stuck("The main checkout /root/orbit is stuck in a rebase — new sessions can be created, " +
            "but merges stay blocked until it's cleaned up."), MainCheckout.turnOnDialog(json("""{"root":"/root/orbit","state":"rebase"}""")))
        assertEquals(MainCheckout.IsolationDialog.Unseen, MainCheckout.turnOnDialog(null))
        // An older runner says dirty but not how much: Orbit can't see it, and says so rather than guess.
        assertEquals(MainCheckout.IsolationDialog.Unseen, MainCheckout.turnOnDialog(json("""{"root":"/root/orbit","state":"dirty"}""")))
    }

    @Test fun turningOffAsksOnlyWhileSessionsKeepUnmergedWorktrees() {
        assertNull(MainCheckout.turnOffDialog("/root/orbit", 0))
        assertEquals(MainCheckout.IsolationDialog.Off("New sessions will work directly in /root/orbit. The 2 sessions with unmerged worktrees keep " +
            "them — merge or discard them from each session as before."), MainCheckout.turnOffDialog("/root/orbit", 2))
        val sessions = listOf(
            """{"id":"a","isolationStatus":"worktree","branch":"orbit/a","mergeStatus":null}""",
            """{"id":"b","isolationStatus":"worktree","branch":"orbit/b","mergeStatus":"merged"}""",
            """{"id":"c","isolationStatus":"worktree","branch":"orbit/c","branchMerged":true}""",
            """{"id":"d","isolationStatus":"shared","branch":null}""",
            """{"id":"e","isolationStatus":"worktree","branch":"orbit/e","mergeStatus":"conflict"}""",
        ).map(::json)
        assertEquals(listOf("a", "e"), sessions.filter(MainCheckout::holdsUnmergedWorktree).map { it["id"]!!.jsonPrimitive.content })
    }

    @Test fun moveTargetsAreWorktreeSessionsThisOneFirstARunningOneShownNotOffered() {
        val rows = listOf(
            """{"id":"x","title":"Bump eslint to 9","isolationStatus":"worktree","branch":"orbit/bump-eslint","status":"COMPLETED"}""",
            """{"id":"me","title":"Fix retry backoff","isolationStatus":"worktree","branch":"orbit/fix-retry-backoff","runStatus":"AWAITING_INPUT"}""",
            """{"id":"y","title":"Migrate settings table","isolationStatus":"worktree","branch":"orbit/settings-v2","runStatus":"RUNNING"}""",
            """{"id":"z","title":"Shared","isolationStatus":"shared"}""",
        ).map(::json)
        assertEquals(listOf(MoveTarget("me", "Fix retry backoff", "orbit/fix-retry-backoff", false),
            MoveTarget("x", "Bump eslint to 9", "orbit/bump-eslint", false), MoveTarget("y", "Migrate settings table", "orbit/settings-v2", true)),
            MainCheckoutModel.moveTargets(rows, "me"))
    }

    // ---- Copy parity with @orbit/shared -------------------------------------------------------------------------

    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)
    private fun app(name: String) = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .map { File(it, "src/android/app/src/main/kotlin/io/orbitd/android/$name") }.first { it.isFile }.readText()
    /** The Kotlin that draws the main checkout: its copy, its views and the isolation switch. */
    private val kotlin by lazy { listOf("reader/MainCheckout.kt", "reader/MainCheckoutViews.kt", "reader/MainCheckoutModel.kt",
        "management/WorktreeIsolation.kt").joinToString("\n") { app(it) } }

    /** Each `field: t('ns.key')` of a copy builder in mainCheckoutGit.ts: the field's catalog key. */
    private fun keys(builder: String): Map<String, String> {
        val body = source.substringAfter("export function $builder(").substringAfter("return {").substringBefore("};")
        return Regex("""(\w+):\s*t\('([a-z]+\.\w+)'\)""").findAll(body).associate { it.groupValues[1] to it.groupValues[2] }
    }

    /** The shared builder names each field by the same catalog key Android draws it with; the English is the key's, and so is the Chinese. */
    @Test fun theCopyIsTheSharedCopysCatalogKeys() {
        val copy = mapOf("label" to Projects.checkoutLabel, "moveToThisWorktree" to Projects.checkoutMoveToThisWorktree,
            "moveToAWorktree" to Projects.checkoutMoveToAWorktree, "saveAndClean" to Projects.checkoutSaveAndClean,
            "saveAndCleanHint" to Projects.checkoutSaveAndCleanHint, "askAgent" to Projects.checkoutAskAgent,
            "askAgentHint" to Projects.checkoutAskAgentHint, "leaveAsIs" to Projects.checkoutLeaveAsIs, "review" to Projects.checkoutReview,
            "reviewAndCommitShort" to Projects.checkoutReviewAndCommitShort, "reviewMainCheckout" to Projects.checkoutReviewMainCheckout,
            "notShown" to Projects.checkoutNotShown, "targetOpenedFrom" to Projects.checkoutTargetOpenedFrom,
            "targetBusy" to Projects.checkoutTargetBusy, "cleanUpCheckout" to Projects.checkoutCleanUp, "discard" to Projects.checkoutDiscard,
            "chooseFilesFirst" to Projects.checkoutChooseFilesFirst, "moreActions" to Projects.checkoutMoreActions)
        assertEquals(copy, keys("mainCheckoutCopy"))
        val iso = mapOf("turnOnTitle" to Projects.worktreeIsolationOnTitle, "turnOffTitle" to Projects.worktreeIsolationOffTitle,
            "unchanged" to Projects.worktreeIsolationUnchanged, "unseen" to Projects.worktreeIsolationUnseen,
            "reviewFiles" to Projects.worktreeIsolationReviewFiles, "cancel" to Common.cancel, "turnOn" to Projects.worktreeIsolationTurnOn,
            "turnOff" to Projects.worktreeIsolationTurnOff, "cleanUpCheckout" to Projects.checkoutCleanUp)
        assertEquals(iso, keys("worktreeIsolationDialogCopy"))
        val identity = mapOf("name" to Projects.checkoutIdentityName, "email" to Projects.checkoutIdentityEmail,
            "submit" to Projects.checkoutIdentitySubmit, "saving" to Projects.checkoutIdentitySaving)
        assertEquals(identity, keys("mainCheckoutIdentityCopy"))
        (copy.values + iso.values + identity.values).toSet().forEach { key ->
            val name = key.substringAfter('.')
            val owner = if (key.startsWith("common.")) "Common" else "Projects"
            assertTrue("Android no longer draws $key", Regex("\\b$owner\\.$name\\b").containsMatchIn(kotlin))
            assertNotEquals("$key has no Chinese", en.t(key), zh.t(key))
        }
        // English through the defaults, byte for byte as before; the same words in Chinese through the reader's language.
        assertEquals(listOf("Main checkout", "Move to this worktree", "Save to a rescue branch and clean", "Turn on worktree isolation?", "Cancel"),
            listOf(MainCheckout.COPY_LABEL, MainCheckout.COPY_MOVE_TO_THIS_WORKTREE, MainCheckout.COPY_SAVE_AND_CLEAN,
                MainCheckout.ISO_TURN_ON_TITLE, MainCheckout.ISO_CANCEL))
        assertEquals("Choose files to commit · 3 of 3", MainCheckout.chooseFiles(3, 3))
        assertEquals("Commit 3 files to main", MainCheckout.commitButton(3, "main"))
        assertEquals("This skips project Main checkout Git's landing check.", MainCheckout.managedBranchWarning("Main checkout Git"))
        assertEquals(zh.t(Projects.checkoutChooseFiles, mapOf("chosen" to 3, "total" to 3)), MainCheckout.chooseFiles(3, 3, zh))
        assertEquals(zh.t(Projects.checkoutCommitFiles, mapOf("count" to 3, "branch" to "main")), MainCheckout.commitButton(3, "main", zh))
        assertNotEquals(MainCheckout.commitButton(3, "main"), MainCheckout.commitButton(3, "main", zh))
        assertEquals(fixture["capability"]!!.jsonPrimitive.content, MainCheckout.CAPABILITY)
        assertEquals(fixture["fileLimit"]!!.jsonPrimitive.int, MainCheckout.FILE_LIMIT)
        assertEquals(fixture["noticeKinds"]!!.jsonObject.let { listOf(it["changed"]!!.jsonPrimitive.content, it["result"]!!.jsonPrimitive.content) },
            listOf(MainCheckout.NOTICE_CHANGED, MainCheckout.NOTICE_RESULT))
    }

    /** Every result line, card line and bar status in Chinese is the catalog's own sentence, and none of them is left in English. */
    @Test fun theLinesTheCardAndTheBarSpeakChinese() {
        val results = fixture["results"]!!.jsonArray.map { it.jsonObject }
        assertTrue(results.isNotEmpty())
        results.forEach { case ->
            val r = MainCheckout.result(case["result"]!!.jsonObject)!!
            val english = MainCheckout.resultLine(r, "sess-1", "Bump eslint to 9")
            val chinese = MainCheckout.resultLine(r, "sess-1", "Bump eslint to 9", l10n = zh)
            assertNotEquals(case["name"]!!.jsonPrimitive.content, english.text, chinese.text)
            assertEquals(english.tone, chinese.tone)
            assertEquals(english.link?.action, chinese.link?.action)
        }
        assertEquals(zh.t(Projects.checkoutCardTitleAtLeast, mapOf("count" to 200)), MainCheckout.cardTitle(200, true, zh))
        assertEquals(zh.t(Projects.checkoutCardWhere, mapOf("root" to "/root/orbit", "branch" to "main")),
            MainCheckout.cardSubtitle("/root/orbit", "main", zh))
        assertEquals(zh.t(Projects.checkoutMoveHint, mapOf("branch" to "orbit/a")), MainCheckout.moveHint("orbit/a", zh))
        assertEquals(listOf(zh.t(Projects.checkoutUncommittedFiles, mapOf("count" to 7)), zh.t(Projects.checkoutNotPushed, mapOf("count" to 1)))
            .joinToString(" · "), MainCheckout.barStatus(7, 1, zh))
        assertEquals(zh.t(Projects.checkoutNotPushedShort, mapOf("count" to 2)), MainCheckout.barStatus(0, 2, zh))
        assertEquals("2 not pushed", MainCheckout.barStatus(0, 2))
        assertEquals(zh.t(Projects.checkoutIdentityEnterName), MainCheckout.identityFieldError("name", " ", zh))
        assertEquals(zh.t(Projects.checkoutHandledGone), MainCheckout.Handled.GONE.line(zh))
        assertEquals(zh.t(Projects.worktreeIsolationOffBody, mapOf("root" to "/r", "count" to 2)),
            (MainCheckout.turnOffDialog("/r", 2, zh) as MainCheckout.IsolationDialog.Off).body)
        assertEquals("Checked 5 min ago", checkedAgo("2026-11-12T08:00:00Z", java.time.Instant.parse("2026-11-12T08:05:00Z").toEpochMilli(), en))
        assertEquals(zh.t(Projects.checkoutCheckedHours, mapOf("count" to 2)),
            checkedAgo("2026-11-12T08:00:00Z", java.time.Instant.parse("2026-11-12T10:00:00Z").toEpochMilli(), zh))
        // The prompts and the default commit message are the agent's and git's to read: English in either language.
        assertTrue(MainCheckout.rescuePrompt("orbit/rescue-1").startsWith("The main checkout's uncommitted changes were saved"))
    }

    // ---- The commit message, and Discard -----------------------------------------------------------

    @Test fun aCommitIsNamedAfterItsFilesAsTheSharedFixtureSays() {
        val cases = fixture["defaultCommitMessages"]!!.jsonObject["cases"]!!.jsonArray.map { it.jsonObject }
        assertTrue(cases.isNotEmpty())
        cases.forEach { c ->
            val files = c["files"]!!.jsonArray.mapNotNull { MainCheckout.file(it.jsonObject) }
            assertEquals(c["message"]!!.jsonPrimitive.content, MainCheckout.defaultCommitMessage(files))
        }
    }

    /** Board main-checkout-more-menu: the review sheet's ⋯ menu, word for word as mainCheckoutGit.spec.ts asserts. */
    @Test fun theMoreMenuCountsMoveByTheChosenFilesAndSaveByEveryFile() {
        assertEquals("Move 2 files to a worktree", MainCheckout.moveFiles(2))
        assertEquals("Move 1 file to a worktree", MainCheckout.moveFiles(1))
        assertEquals("Move to a worktree", MainCheckout.moveFiles(0))
        assertEquals("Save all 3 files to a rescue branch and clean", MainCheckout.saveAllAndClean(3, false))
        assertEquals("Save 1 file to a rescue branch and clean", MainCheckout.saveAllAndClean(1, false))
        assertEquals("Save to a rescue branch and clean", MainCheckout.saveAllAndClean(200, true))
    }

    @Test fun discardAsksFirstAndSaysWhereTheCopyGoes() {
        assertEquals("Discard 2 files", MainCheckout.discardButton(2))
        assertEquals("Discard 1 file?", MainCheckout.discardTitle(1))
        assertEquals("They go back to the last commit on main; new files are deleted. A copy of the main checkout is saved on orbit/rescue-… first.",
            MainCheckout.discardBody(2, "main"))
    }

    // ---- A handled card --------------------------------------------------------------------------------------

    @Test fun aCardIsHandledAsTheSharedFixtureSays() {
        val block = fixture["cardHandled"]!!.jsonObject
        val copy = block["copy"]!!.jsonObject
        assertEquals(copy["result"]!!.jsonPrimitive.content, MainCheckout.Handled.RESULT.line)
        assertEquals(copy["gone"]!!.jsonPrimitive.content, MainCheckout.Handled.GONE.line)
        assertEquals(block["healthLagSeconds"]!!.jsonPrimitive.double, MainCheckout.CARD_HEALTH_LAG_SECONDS, 0.0)
        assertEquals(30.0, MainCheckout.ageSeconds("2026-11-12T08:00:00.000Z", java.time.Instant.parse("2026-11-12T08:00:30Z").toEpochMilli()))
        assertNull(MainCheckout.ageSeconds(null))
        // The shared module names the same two catalog keys, which say these words.
        assertTrue(source.contains("result: t('${Projects.checkoutHandledResult}')"))
        assertTrue(source.contains("gone: t('${Projects.checkoutHandledGone}')"))
        assertEquals(MainCheckout.Handled.RESULT.line, en.t(MainCheckout.Handled.RESULT.key))
        val notice = MainCheckout.changedNotice(fixture["changedNotice"]!!.jsonObject)!!
        val cases = block["cases"]!!.jsonArray.map { it.jsonObject }
        assertTrue(cases.isNotEmpty())
        cases.forEach { c ->
            val results = c["results"]!!.jsonArray.mapNotNull { MainCheckout.result(it.jsonObject) }
            val age = (c["cardAgeSeconds"] as? JsonPrimitive)?.doubleOrNull
            val got = MainCheckout.handled(notice, results, c["current"] as? JsonObject, age)
            assertEquals(c["name"]!!.jsonPrimitive.content, (c["handled"] as? JsonPrimitive)?.contentOrNull, got?.name?.lowercase())
        }
    }
}
