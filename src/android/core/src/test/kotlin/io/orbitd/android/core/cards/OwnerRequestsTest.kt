package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.teams.AccountMember
import io.orbitd.android.core.teams.AccountMembers
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.core.teams.TeamAccounts
import java.time.Instant
import java.time.ZoneOffset
import org.junit.Assert.*
import org.junit.Test

/** What an owner request says about itself, in the web's words (web lib/ownerRequests.ts, components/OwnerRequestCard.tsx). */
class OwnerRequestsTest {
    private val now = Instant.parse("2026-11-10T08:00:00Z")
    private fun request(json: String) = Wire.decode(json.encodeToByteArray(), OwnerRequest.serializer())
    private val secret = request("""{"id":"34sYUuoSpnReXXn6j28WR","kind":"SECRET","state":"PENDING","title":"Stripe key","why":"Tests",
        "blocksTaskIds":["a","b"],"ifUnanswered":null,"options":null,"recommendedOption":null,"steps":null,
        "secretSpec":{"name":"Stripe test key","runnerId":"r","envVar":"STRIPE_API_KEY"},"secretScope":"SESSION","secretGrant":null,
        "verifyHint":null,"expiresAt":"2026-11-13T08:00:00Z","askedBySessionId":"s","projectId":null,"resolvedAt":null,
        "resolvedByUserId":null,"resolvedBySessionId":null,"resolutionNote":null,"answer":null,"createdAt":"2026-11-10T07:58:00Z",
        "clientRequestId":null,"updatedAt":"2026-11-10T07:58:00Z"}""")

    @Test fun theCardsWordsPerKind() {
        assertEquals("STEPS", OwnerRequests.kindTag("MANUAL_STEP"))
        assertEquals(listOf("Send answer", "Provide key", "Mark done", "Confirm"), listOf("DECISION", "SECRET", "MANUAL_STEP", "CONFIRM").map(OwnerRequests::primary))
        assertEquals(listOf("Answer", "Provide key", "Mark done", "Review"), listOf("DECISION", "SECRET", "MANUAL_STEP", "CONFIRM").map(OwnerRequests::pushAction))
        assertEquals("Can’t do this…", OwnerRequests.declineLabel("MANUAL_STEP"))
        assertEquals("Decline…", OwnerRequests.declineLabel("CONFIRM"))
        assertEquals("Asked 2m ago · expires in 3d", OwnerRequests.askedLine(secret, now))
        assertEquals("Runner mini as STRIPE_API_KEY", OwnerRequests.destination(secret.secretSpec!!, "mini"))
        assertEquals("When the session ends, or after 7 days", OwnerRequests.removedFact(secret))
        assertEquals("Goes straight to mini as a file. Orbit keeps it out of this conversation, but any program running as the runner’s user on " +
            "mini can read the file until it is removed. Use a key you can revoke.",
            OwnerRequests.secretNotice(OwnerRequestSecretSpec("k", filePath = "/tmp/k"), "mini"))
        assertFalse(OwnerRequests.ready(secret, " ", false, "", null, null, ""))
        assertTrue(OwnerRequests.ready(secret, "sk", false, "", null, null, ""))
        assertFalse("saving needs a name", OwnerRequests.ready(secret, "sk", true, " ", null, null, ""))
    }

    /** A SECRET request asking for several keys (docs/mocks/owner-request-multi-secret): the server's row read, the card's words, Provide
     * waiting for every key, and the translated labels drawn while a press sends the filed names. */
    @Test fun aKeyPairIsOneCardInThePlural() {
        val pair = request("""{"id":"p1","kind":"SECRET","state":"PENDING","title":"R2 keys","why":"backup",
            "secretSpec":{"name":"Access key ID","runnerId":"r","envVar":"R2_ACCESS_KEY_ID"},
            "secretSpecs":[{"name":"Access key ID","envVar":"R2_ACCESS_KEY_ID"},{"name":"Secret access key","envVar":"R2_SECRET_ACCESS_KEY"}],
            "secretGrant":{"state":"REMOVED","endReason":"DELIVERY_FAILED","exposure":"ENV","expiresAt":"2026-11-17T08:00:00Z",
              "removalNote":"The runner could not hold the key.","runnerOnline":true,"taskScoped":true,"keyCount":2,"failedKey":"R2_SECRET_ACCESS_KEY"},
            "translation":{"lang":"fr","secretKeys":[{"name":"ID de clé"},{"name":"Clé secrète"}]},
            "createdAt":"2026-11-10T07:58:00Z"}""")
        val keys = OwnerRequests.multiSecretKeys(pair)!!
        assertNull("a single-key request keeps its own card", OwnerRequests.multiSecretKeys(secret))
        assertEquals("Provide 2 keys", OwnerRequests.provideKeys(keys.size))
        assertEquals("Runner HPC as R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY", OwnerRequests.keysDestination(keys, "HPC"))
        assertEquals("Goes straight to HPC. Orbit keeps these keys out of this conversation and away from the agent; only commands the agent " +
            "runs with them can use them. Use keys you can revoke.", OwnerRequests.secretKeysNotice(keys, "HPC"))
        assertEquals("2 keys are on their way to HPC.", OwnerRequests.keysOnItsWay(2, "HPC"))
        assertEquals("R2_SECRET_ACCESS_KEY did not reach HPC, so neither key was delivered", OwnerRequests.keysDidNotReach(pair.secretGrant!!.failedKey, "HPC", 2))
        assertEquals("The runner could not hold the key. Enter both again.", OwnerRequests.keysFailedDetail(pair.secretGrant!!, 2))
        assertEquals("The runner could not hold the key. You can enter both again once HPC confirms the one it received is gone.",
            OwnerRequests.keysFailedWhileRemoving(pair.secretGrant!!, "HPC", 2))
        assertEquals("Delivered to HPC as R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY", OwnerRequests.outcomeLine(pair.copy(state = "DONE"), "HPC"))
        assertEquals("Delivered to HPC as R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and at ~/r2/ca.pem",
            OwnerRequests.keysDelivered(keys + OwnerRequestSecretKey("CA", filePath = "~/r2/ca.pem"), "HPC"))
        assertTrue(OwnerRequests.grantLine(pair.secretGrant!!.copy(state = "ACTIVE"), "HPC", now, ZoneOffset.UTC)!!.startsWith("Keys are in · expires"))

        val drafts = keys.map { OwnerRequests.SecretKeyDraft(saveAs = it.name) }
        assertFalse(OwnerRequests.keysReady(drafts, 2))
        assertFalse("one key is not enough", OwnerRequests.keysReady(listOf(drafts[0].copy(value = "AKIA"), drafts[1]), 2))
        assertTrue(OwnerRequests.keysReady(listOf(drafts[0].copy(value = "AKIA"), drafts[1].copy(savedId = "a2")), 2))
        assertFalse("saving needs a name", OwnerRequests.keysReady(listOf(drafts[0].copy(value = "AKIA"), drafts[1].copy(value = "s", save = true, saveAs = " ")), 2))

        val shown = OwnerCardTranslation.ownerRequest(pair, "fr")!!
        assertEquals(listOf("ID de clé", "Clé secrète"), shown.secretSpecs!!.map { it.name })
        assertEquals(listOf("Access key ID", "Secret access key"), pair.secretSpecs!!.map { it.name })
    }

    /** WIKI_CREATE (docs/wiki-explicit-creation-design.md §3.6): its repository and workspace are read off the card, and a DONE one names
     * the wiki it made. */
    @Test fun aWikiCreateCardReadsItsRepositoryAndNamesTheWikiItMade() {
        val asked = request("""{"id":"w1","kind":"WIKI_CREATE","state":"PENDING","title":"Create a wiki for lfs-builder?","why":"You asked",
            "repoUrlNorm":"github.com/sample/lfs-builder","workspaceId":"ws1","answer":null,"createdAt":"2026-11-10T07:58:00Z"}""")
        assertEquals("github.com/sample/lfs-builder", asked.repoUrlNorm)
        assertEquals("ws1", asked.workspaceId)
        assertTrue(OwnerRequests.WIKI_CREATE in OwnerRequests.kinds)
        assertEquals(listOf("WIKI", "Create wiki", "Review"), listOf(OwnerRequests.kindTag("WIKI_CREATE"), OwnerRequests.primary("WIKI_CREATE"),
            OwnerRequests.pushAction("WIKI_CREATE")))
        val made = request("""{"id":"w1","kind":"WIKI_CREATE","state":"DONE","title":"Create a wiki for lfs-builder?",
            "answer":{"spaceId":"sp1","name":"lfs-builder"},"resolvedByUserId":"u","createdAt":"2026-11-10T07:58:00Z"}""")
        assertEquals("sp1", made.answer?.spaceId)
        assertEquals("Created the wiki lfs-builder", OwnerRequests.outcomeLine(made, "mini"))
        assertEquals("Wiki created", OwnerRequests.outcomeLine(made.copy(answer = null), "mini"))
        assertEquals("Declined: “Not for this repository”",
            OwnerRequests.outcomeLine(made.copy(state = "DECLINED", answer = null, resolutionNote = "Not for this repository"), "mini"))
    }

    /** PUBLIC_PREVIEW: the card, its push and its ended line say what the web's say. */
    @Test fun aPublicPreviewCardSaysWhatTheWebSays() {
        val asked = request("""{"id":"p1","kind":"PUBLIC_PREVIEW","state":"PENDING","title":"Make preview port 3000 public?","why":"w",
            "payload":{"routeId":"rt1","host":"demo.preview.test","publicMinutes":60},"createdAt":"2026-12-29T00:00:00Z"}""")
        assertTrue(asked.kind in OwnerRequests.kinds)
        assertEquals(listOf("PUBLIC PREVIEW", "Make public", "Review"),
            listOf(OwnerRequests.kindTag(asked.kind), OwnerRequests.primary(asked.kind), OwnerRequests.pushAction(asked.kind)))
        assertEquals("Make preview port 3000 public?", OwnerRequests.displayTitle(asked, OrbitL10n(UiLanguage.EN)))
        val done = request("""{"id":"p1","kind":"PUBLIC_PREVIEW","state":"DONE","title":"t",
            "answer":{"publicUntil":"2026-12-29T01:00:00.000Z"},"createdAt":"2026-12-29T00:00:00Z"}""")
        assertEquals("Public preview approved", OwnerRequests.outcomeLine(done, "mini"))
    }

    private val change = request("""{"id":"c1","kind":"CHANGE","state":"PENDING","title":"Raise Max Concurrent on mini","why":"Queue is long",
        "changeSpec":{"runnerId":"r1","field":"maxConcurrent","requested":6,"before":4},"answer":null,"createdAt":"2026-11-10T07:58:00Z"}""")

    /** CHANGE: change_spec is parsed off the server's row, and an applied card reads what was written. */
    @Test fun aChangeCardParsesItsSpecAndSaysWhatWasApplied() {
        assertEquals(OwnerRequestChangeSpec("r1", "maxConcurrent", 6, 4), change.changeSpec)
        assertTrue(OwnerRequests.CHANGE in OwnerRequests.kinds)
        assertEquals(listOf("SETTING", "Apply", "Review"), listOf(OwnerRequests.kindTag("CHANGE"), OwnerRequests.primary("CHANGE"), OwnerRequests.pushAction("CHANGE")))
        assertEquals(ChangeCopy.lowering(2), OwnerRequests.changeEffect(2, 4))
        assertEquals(ChangeCopy.raising(6), OwnerRequests.changeEffect(6, 4))
        assertNull(OwnerRequests.changeEffect(4, 4))
        val done = request("""{"id":"c1","kind":"CHANGE","state":"DONE","title":"t","changeSpec":{"runnerId":"r1","field":"maxConcurrent","requested":6,"before":4},
            "answer":{"applied":5,"actualBefore":3},"createdAt":"2026-11-10T07:58:00Z"}""")
        assertEquals("Applied: mini Max Concurrent 3 → 5 (asked for 6)", OwnerRequests.outcomeLine(done, "mini"))
        assertEquals("Applied: mini Max Concurrent 4 → 6", OwnerRequests.outcomeLine(done.copy(answer = null), "mini"))
    }

    /** The card draws the web card's catalog keys (lib/ownerRequests.ts `changeCopy`), in the same English as before the catalog. */
    @Test fun theChangeCardDrawsTheWebCardsKeys() {
        val root = generateSequence(java.io.File("").absoluteFile) { it.parentFile }.first { java.io.File(it, "src/web/src/lib/ownerRequests.ts").exists() }
        val web = java.io.File(root, "src/web/src/lib/ownerRequests.ts").readText()
        val native = java.io.File(root, "src/android/core/src/main/kotlin/io/orbitd/android/core/cards/OwnerRequests.kt").readText()
        val sharedKeys = listOf("ownerRequestTagSetting", "ownerRequestApply", "ownerRequestChangeSetting", "ownerRequestChangeRunning",
            "ownerRequestChangeWas", "ownerRequestChangeLowering", "ownerRequestChangeRaising", "ownerRequestChangeApplied", "ownerRequestChangeAppliedOther")
        sharedKeys.forEach { key ->
            assertTrue("the web card no longer draws $key", web.contains("'sessions.$key'"))
            assertTrue("this card no longer draws $key", native.contains("Sessions.$key"))
        }
        assertEquals("mini · Max Concurrent", ChangeCopy.setting("mini"))
        assertEquals("3 running now", ChangeCopy.runningNow(3))
        assertEquals("Was 4 when asked.", ChangeCopy.wasWhenAsked(4))
        assertEquals("Nothing running stops. New sessions wait until fewer than 2 run.", ChangeCopy.lowering(2))
        assertEquals("Up to 8 sessions can run at once on this machine.", ChangeCopy.raising(8))
        assertEquals("Applied: mini Max Concurrent 4 → 6", ChangeCopy.applied("mini", 4, 6, 6))
        assertEquals("Applied: mini Max Concurrent 4 → 5 (asked for 6)", ChangeCopy.applied("mini", 4, 5, 6))
    }

    /** The card's own words in the owner's language; what goes to the agent stays English. */
    @Test fun theCardSpeaksChinese() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        assertEquals("发送回答", OwnerRequests.primary("DECISION", zh))
        assertEquals("2 分钟前提出 · 3 天后过期", OwnerRequests.askedLine(secret, now, zh))
        assertEquals("运行器 mini，环境变量 STRIPE_API_KEY", OwnerRequests.destination(secret.secretSpec!!, "mini", zh))
        val declined = secret.copy(state = "DECLINED", resolutionNote = "No", resolvedByUserId = "u", resolvedClient = "web")
        assertEquals("已拒绝：“No”", OwnerRequests.outcomeLine(declined, "mini", zh))
        assertEquals("由你处理 · 来自 " + zh.t(io.orbitd.android.core.i18n.generated.Sessions.ownerRequestDeviceWeb), OwnerRequests.byLine(declined, null, now, ZoneOffset.UTC, zh))
        assertTrue(OwnerRequests.chatContext(secret).startsWith("The owner pressed Chat about this"))
        assertEquals("Not now", OwnerRequests.notNow)
    }

    /** The web's `ownerRequestChatContext`, word for word. */
    @Test fun chatAboutThisNamesTheRequestAndSaysItIsStillOpen() {
        assertEquals("Chat about this", OwnerRequests.chatAction)
        assertEquals("The owner pressed Chat about this on your request “Stripe key” (owner request 34sYUuoSpnReXXn6j28WR). " +
            "It is still open: not marked done and not declined. Their message:", OwnerRequests.chatContext(secret))
    }

    /** BROWSER_SIGN_IN: the site, the Orbit Cloud runner and the asking session are read off the card; its words are the web's;
     * Open browser goes to the runner's browser tab on the web; DONE says where it signed in, a decline says Not now. */
    @Test fun aBrowserSignInCardReadsItsSiteAndRunnerAndSaysHowItEnded() {
        val asked = request("""{"id":"b1","kind":"BROWSER_SIGN_IN","state":"PENDING","title":"Sign in to github.com","why":"Needs a token page",
            "browserSite":"github.com","browserRunnerId":"r9","askedBySessionTitle":"Fix CI","answer":null,"createdAt":"2026-11-10T07:58:00Z"}""")
        assertEquals(listOf("github.com", "r9", "Fix CI"), listOf(asked.browserSite, asked.browserRunnerId, asked.askedBySessionTitle))
        assertNull(request("""{"id":"w","kind":"CONFIRM","state":"PENDING","title":"t","createdAt":"2026-11-10T07:58:00Z"}""").browserSite)
        assertTrue(OwnerRequests.BROWSER_SIGN_IN in OwnerRequests.kinds)
        assertEquals(listOf("SIGN IN", "Open browser", "Sign in"), listOf(OwnerRequests.kindTag("BROWSER_SIGN_IN"),
            OwnerRequests.primary("BROWSER_SIGN_IN"), OwnerRequests.pushAction("BROWSER_SIGN_IN")))
        assertEquals("Sign in needed · Orbit Cloud browser", OwnerRequests.browserSignInEyebrow)
        assertEquals("You sign in yourself; Orbit never sees your password. The login stays on this runner, and every agent on it can use it.",
            OwnerRequests.browserSignInNote)
        assertEquals("From session Fix CI", OwnerRequests.fromSession("Fix CI"))
        assertEquals("Not now", OwnerRequests.notNow)
        assertEquals("I’m signed in", OwnerRequests.imSignedIn)
        assertEquals("https://orbit.example/runners/r9/browser?control=1", OwnerRequests.browserTabUrl("https://orbit.example/", "r9"))
        assertEquals("Signed in to github.com", OwnerRequests.outcomeLine(asked.copy(state = "DONE", resolvedByUserId = "u"), "mini"))
        assertEquals("Not now", OwnerRequests.outcomeLine(asked.copy(state = "DECLINED", resolutionNote = "Not now"), "mini"))
        assertEquals("Expired before anyone answered", OwnerRequests.outcomeLine(asked.copy(state = "EXPIRED"), "mini"))
    }

    /** In a team only whoever answered reads "by you"; everybody else reads that member's name (docs/team-design.md §5). */
    @Test fun inATeamTheResolvedLineNamesTheMemberWhoAnswered() {
        val done = secret.copy(state = "DONE", resolvedAt = "2026-11-10T07:59:00Z", resolvedByUserId = "mei", resolvedClient = "android")
        val members = AccountMembers(listOf(AccountMember("me", AccountRole.ADMIN, name = "Hailong"), AccountMember("mei", AccountRole.MEMBER, name = "Mei")))
        fun by(request: OwnerRequest, reader: String?, known: AccountMembers? = members) =
            OwnerRequests.byLine(request, TeamAccounts.Reader(reader, "Acme", known), now, ZoneOffset.UTC)
        assertEquals("by you · 7:59\u202FAM · via Android", by(done, "mei"))
        assertEquals("by Mei · 7:59\u202FAM · via Android", by(done, "me"))
        assertEquals("by a former member · 7:59\u202FAM · via Android", by(done.copy(resolvedByUserId = "gone"), "me"))
        assertEquals("before the members are read", "by another member · 7:59\u202FAM · via Android", by(done, "me", null))
        assertEquals("by the session that asked · 7:59\u202FAM", by(done.copy(resolvedByUserId = null, resolvedClient = null), "me"))
        assertEquals("", by(done.copy(state = "EXPIRED", resolvedAt = null, resolvedClient = null), "me"))
        assertEquals("by Mei", OwnerRequests.byAnother(done, TeamAccounts.Reader("me", "Acme", members)))
        assertNull(OwnerRequests.byAnother(done, TeamAccounts.Reader("mei", "Acme", members)))
        assertNull("a person's own account", OwnerRequests.byAnother(done, null))
    }

    @Test fun theResolvedLineSaysHowWhoAndWhen() {
        val done = secret.copy(state = "DONE", resolvedAt = "2026-11-10T07:59:00Z", resolvedByUserId = "u", resolvedClient = "android")
        assertEquals("Delivered to mini as STRIPE_API_KEY", OwnerRequests.outcomeLine(done, "mini"))
        assertEquals("by you · 7:59\u202FAM · via Android", OwnerRequests.byLine(done, null, now, ZoneOffset.UTC))
        val decision = done.copy(kind = "DECISION", options = listOf(OwnerRequestOption("Ship"), OwnerRequestOption("Wait")),
            answer = OwnerRequestAnswer(1, " soon "))
        assertEquals("Wait: “soon”", OwnerRequests.outcomeLine(decision, "mini"))
        assertEquals("Declined: “no”", OwnerRequests.outcomeLine(done.copy(state = "DECLINED", resolutionNote = "no"), "mini"))
        assertEquals("Expired before anyone answered", OwnerRequests.outcomeLine(done.copy(state = "EXPIRED"), "mini"))
        assertEquals("", OwnerRequests.byLine(done.copy(state = "EXPIRED", resolvedAt = null, resolvedClient = null), null, now))
        val removing = OwnerRequestSecretGrant("REMOVING", runnerOnline = false, runnerLastSeenAt = "2026-11-10T06:00:00Z")
        assertEquals("Removal pending: mini has not been online since 6:00\u202FAM", OwnerRequests.grantLine(removing, "mini", now, ZoneOffset.UTC))
        assertTrue(OwnerRequests.removalToTell(removing))
        assertEquals("Removed: you revoked it", OwnerRequests.grantLine(OwnerRequestSecretGrant("REMOVED", endReason = "REVOKED"), "mini", now))
        assertFalse(OwnerRequests.removalToTell(OwnerRequestSecretGrant("REMOVED", endReason = "REVOKED")))
    }

    @Test fun eachRequestIsPlacedStrictlyByServerMarkerAfterSeq() {
        val rowSeqs = listOf(10L, 20L, 30L)
        val early = secret.copy(id = "a", createdAt = "2026-11-10T06:00:00Z")
        val markers = listOf(
            io.orbitd.android.core.realtime.TimelineMarker(
                id = "owner_request:a",
                kind = io.orbitd.android.core.realtime.TimelineMarkerKind.OWNER_REQUEST,
                afterSeq = io.orbitd.android.core.realtime.TimelineMarkerPlacement.Head,
                at = early.createdAt,
                refId = "a",
            ),
            io.orbitd.android.core.realtime.TimelineMarker(
                id = "owner_request:${secret.id}",
                kind = io.orbitd.android.core.realtime.TimelineMarkerKind.OWNER_REQUEST,
                afterSeq = io.orbitd.android.core.realtime.TimelineMarkerPlacement.Seq(10L),
                at = secret.createdAt,
                refId = secret.id,
            ),
        )
        val placed = OwnerRequests.place(rowSeqs, markers, listOf(early, secret), hasOlder = false)
        assertEquals(listOf(early), placed[-1])
        assertEquals("placed strictly by server afterSeq=10", listOf(secret), placed[0])
        val paged = OwnerRequests.place(rowSeqs, markers, listOf(early, secret), hasOlder = true)
        assertNull("head marker suppressed when older pages remain", paged[-1])
        assertEquals(listOf(secret), paged[0])
        // A deadline in two hours leaves only the hour.
        assertEquals(listOf("In 1 hour"), OwnerRequests.snoozeChoices(secret.copy(expiresAt = "2026-11-10T10:00:00Z"), now).map { it.label })
        assertEquals(3, OwnerRequests.snoozeChoices(secret, now).size)
        // Either spelling of an id is one request.
        assertEquals(OwnerRequests.key("34sYUuoSpnReXXn6j28WR"), OwnerRequests.key(OwnerRequests.key("34sYUuoSpnReXXn6j28WR")))
        assertEquals(listOf(secret), OwnerRequests.forSession("s", listOf(secret), listOf(secret.copy(id = OwnerRequests.key(secret.id)))).map { it.copy(id = secret.id) })
    }

    /** A press on a session's needs-you notice opens the oldest request it asked that is still pending (OrbitKit's twin). */
    @Test fun aNoticeOpensTheSessionsOldestPendingRequest() {
        val asked = OwnerRequest(id = "new", kind = "MANUAL_STEP", state = "PENDING", title = "t", askedBySessionId = "s",
            createdAt = "2026-11-17T22:36:15Z")
        val older = asked.copy(id = "older", createdAt = "2026-11-17T19:07:30Z")
        val ended = asked.copy(id = "ended", state = "WITHDRAWN", createdAt = "2026-11-17T14:12:35Z")
        val elsewhere = asked.copy(id = "other", askedBySessionId = "x", createdAt = "2026-11-17T04:55:08Z")
        assertEquals("older", OwnerRequests.oldestPending("s", listOf(asked, ended, elsewhere), listOf(older))?.id)
        assertNull(OwnerRequests.oldestPending("s", listOf(ended, elsewhere)))
    }

    @Test fun theResolutionTurnIsADividerNotTheOwnersBubble() {
        fun turn(head: String) = listOf(head, "", OwnerRequests.RESOLUTION_MARK + " The request is final and will not wake this session again.",
            "", "```json", "{}", "```").joinToString("\n")
        assertEquals("Owner action resolved · turn started automatically",
            OwnerRequests.resolutionTurnLabel(turn("Orbit owner request 34uabc (MANUAL_STEP) ended DONE: the owner did what was asked.")))
        assertEquals("Owner request expired · turn started automatically",
            OwnerRequests.resolutionTurnLabel(turn("Orbit owner request 34uabc (DECISION) ended EXPIRED: its deadline passed.")))
        assertEquals("Owner action resolved · turn started automatically",
            OwnerRequests.resolutionTurnLabel(turn("Orbit owner request 34uabc (WIKI_CREATE) ended DONE. The owner created the wiki w.")))
        assertNull(OwnerRequests.resolutionTurnLabel("Orbit owner request 34uabc (SECRET) ended DONE: looks wrong to me"))
        assertNull(OwnerRequests.resolutionTurnLabel(null))
        // And which request it tells the session about, as the server wrote it.
        assertEquals("34uabc", OwnerRequests.resolutionTurnRequestId(turn("Orbit owner request 34uabc (MANUAL_STEP) ended DONE: the owner did what was asked.")))
        assertNull(OwnerRequests.resolutionTurnRequestId("Orbit owner request 34uabc (SECRET) ended DONE: looks wrong to me"))
        assertNull(OwnerRequests.resolutionTurnRequestId(null))
    }

    @Test fun localizedDisplayTitleForSystemKinds() {
        val en = io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.EN)
        val zh = io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.ZH_HANS)

        val settingsOne = OwnerRequest(
            id = "1", kind = OwnerRequests.SETTINGS_CHANGE, state = "PENDING", title = "Change 1 setting?",
            payload = kotlinx.serialization.json.buildJsonObject {
                put("changes", kotlinx.serialization.json.buildJsonArray {
                    add(kotlinx.serialization.json.buildJsonObject { put("key", kotlinx.serialization.json.JsonPrimitive("theme")) })
                })
            },
            createdAt = "2026-12-21T00:00:00Z",
        )
        assertEquals("Change 1 setting?", OwnerRequests.displayTitle(settingsOne, en))
        assertEquals("更改 1 项设置？", OwnerRequests.displayTitle(settingsOne, zh))

        val settingsMany = settingsOne.copy(
            id = "2", title = "Change 2 settings?",
            payload = kotlinx.serialization.json.buildJsonObject {
                put("changes", kotlinx.serialization.json.buildJsonArray {
                    add(kotlinx.serialization.json.buildJsonObject { put("key", kotlinx.serialization.json.JsonPrimitive("theme")) })
                    add(kotlinx.serialization.json.buildJsonObject { put("key", kotlinx.serialization.json.JsonPrimitive("recaps")) })
                })
            },
        )
        assertEquals("Change 2 settings?", OwnerRequests.displayTitle(settingsMany, en))
        assertEquals("更改 2 项设置？", OwnerRequests.displayTitle(settingsMany, zh))

        val signIn = OwnerRequest(
            id = "3", kind = OwnerRequests.BROWSER_SIGN_IN, state = "PENDING", title = "Sign in to github.com",
            browserSite = "github.com", createdAt = "2026-12-21T00:00:00Z",
        )
        assertEquals("Sign in to github.com", OwnerRequests.displayTitle(signIn, en))
        assertEquals("登录 github.com", OwnerRequests.displayTitle(signIn, zh))

        val wiki = OwnerRequest(
            id = "4", kind = OwnerRequests.WIKI_CREATE, state = "PENDING", title = "Create a wiki for lfs-builder?",
            repoUrlNorm = "github.com/acme/lfs-builder", createdAt = "2026-12-21T00:00:00Z",
        )
        assertEquals("Create a wiki for lfs-builder?", OwnerRequests.displayTitle(wiki, en))
        assertEquals("要为 lfs-builder 创建 Wiki 吗？", OwnerRequests.displayTitle(wiki, zh))

        val git = OwnerRequest(
            id = "5", kind = OwnerRequests.GIT_IDENTITY, state = "PENDING", title = "Git on build-box needs a name and email for orbit",
            payload = kotlinx.serialization.json.buildJsonObject {
                put("runnerName", kotlinx.serialization.json.JsonPrimitive("build-box"))
                put("root", kotlinx.serialization.json.JsonPrimitive("/root/orbit"))
            },
            createdAt = "2026-12-21T00:00:00Z",
        )
        assertEquals("Git on build-box needs a name and email for orbit", OwnerRequests.displayTitle(git, en))
        assertEquals("build-box 上的 Git 需要为 orbit 设置姓名和邮箱", OwnerRequests.displayTitle(git, zh))

        val reopen = OwnerRequest(
            id = "6", kind = OwnerRequests.PROJECT_REOPEN, state = "PENDING", title = "Reopen project “Language switching”?",
            payload = kotlinx.serialization.json.buildJsonObject {
                put("projectId", kotlinx.serialization.json.JsonPrimitive("p1"))
                put("projectTitle", kotlinx.serialization.json.JsonPrimitive("Language switching"))
            },
            createdAt = "2026-12-21T00:00:00Z",
        )
        assertEquals("Reopen project “Language switching”?", OwnerRequests.displayTitle(reopen, en))
        assertEquals("要重新打开项目“Language switching”吗？", OwnerRequests.displayTitle(reopen, zh))

        val reopenLegacy = reopen.copy(
            id = "6b", title = "Reopen project “Legacy”?",
            payload = kotlinx.serialization.json.buildJsonObject { put("projectId", kotlinx.serialization.json.JsonPrimitive("p1")) },
        )
        assertEquals("要重新打开项目“Legacy”吗？", OwnerRequests.displayTitle(reopenLegacy, zh))

        val landing = OwnerRequest(
            id = "7", kind = OwnerRequests.LANDING_POLICY_CHANGE, state = "PENDING", title = "Update landing policy for “Language switching”?",
            payload = kotlinx.serialization.json.buildJsonObject {
                put("projectId", kotlinx.serialization.json.JsonPrimitive("p1"))
                put("projectTitle", kotlinx.serialization.json.JsonPrimitive("Language switching"))
            },
            createdAt = "2026-12-21T00:00:00Z",
        )
        assertEquals("Update landing policy for “Language switching”?", OwnerRequests.displayTitle(landing, en))
        assertEquals("要更新“Language switching”的合入策略吗？", OwnerRequests.displayTitle(landing, zh))

        val decision = OwnerRequest(
            id = "8", kind = OwnerRequests.DECISION, state = "PENDING", title = "Pick a database",
            createdAt = "2026-12-21T00:00:00Z",
        )
        assertEquals("Pick a database", OwnerRequests.displayTitle(decision, zh))
    }
}
