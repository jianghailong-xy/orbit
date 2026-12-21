package io.orbitd.android.projects

import io.orbitd.android.cards.NeedsYouLogic
import io.orbitd.android.core.cards.ExceptionCards
import io.orbitd.android.core.cards.PromotionCards
import io.orbitd.android.directory.SessionProjectCopy
import io.orbitd.android.push.PushPayload
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant

/** R29-12: the words Android draws for revision 29 of the integration line contract (§10.5, §10.7–§10.9, §7.1 V2, §7.6 V12/V13) — the
 * delivery mode, the two items with Accept and Observe again, the handling line, the task row, the fifth owner item and its push — are
 * the browser's (R29-10), held to the web source the way MainBranchCopyTest holds the main branch's: every constant is the web's
 * literal, and every sentence that names a branch, rendered here with a sentinel put back as the web's interpolation, is one string or
 * template literal there. They are held to the web rather than the Swift because OrbitKit gains them in its own task (R29-11). A
 * missing counterpart is a failure, never a skip. */
class LandingObservationCopyTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src/lib/projectStart.ts").isFile }
    /** A web source with `'a ' + 'b'` (and the template halves of one sentence) put back together. */
    private fun web(path: String) = File(root, "src/web/src/$path").readText().replace(Regex("""['`]\s*\+\s*['`]"""), "")
    private val start = web("lib/projectStart.ts")
    private val status = web("components/ProjectProgressStatus.tsx")

    /** A sentinel no sentence contains, and the web's interpolation of the main branch. */
    private val b = "§1"
    private val main = "\${main}"

    private val en = io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.EN)
    private val zh = io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.ZH_HANS)
    /** How it runs' words are the shared catalog's: the web's [source] draws `projects.[key]`, [said] is its English with [params], and a
     * Simplified Chinese reader gets other words. */
    private fun assertCatalog(source: String, key: String, said: String, params: Map<String, Any> = emptyMap()) {
        assertTrue("the web no longer draws projects.$key", source.contains("'projects.$key'"))
        assertEquals(en.t("projects.$key", params), said)
        assertTrue("projects.$key reads the same in Simplified Chinese", zh.t("projects.$key", params) != said)
    }

    /** The web declares [name] as the English of catalog [key] (`englishT`), and this end's [value] is that English. */
    private fun assertDeclaresKey(source: String, name: String, key: String, value: String) {
        assertTrue("$name drifted: the web no longer declares it as englishT('$key')",
            Regex("export const $name =\\s*englishT\\('" + Regex.escape(key) + "'\\);").containsMatchIn(source))
        assertEquals("$name", en.t(key), value)
    }

    /** [rendered] with each sentinel put back as the web's interpolation is one string or template literal of [source]. */
    private fun assertTemplate(source: String, rendered: String, vararg values: Pair<String, String>) {
        val template = values.fold(rendered) { text, (from, to) -> text.replace(from, to) }
        assertTrue("the web no longer says `$template`", Regex("[`']" + Regex.escape(template) + "[`']").containsMatchIn(source))
    }

    /** O-L1/O-L2: the Delivery row of the start card and How it runs, its two ways and what each means, why the agent's way needs a
     * main line, and the sentences that stop saying a merge into main asks the owner once the agent pushes. */
    @Test fun theDeliveryModesWordsAreTheWebs() {
        val branch = mapOf("main" to b)
        // The row's own words are drawn by the two surfaces that carry the row.
        val settings = web("components/ProjectRunSettings.tsx")
        assertCatalog(settings, "startRunDelivery", RunSettings.delivery)
        assertCatalog(settings, "startRunDeliveryPlatform", RunSettings.deliveryPlatform)
        assertCatalog(settings, "startRunDeliveryAgentPush", RunSettings.deliveryAgentPush)
        assertCatalog(start, "startRunDeliveryPlatformHint", RunSettings.deliveryPlatformHint(b), branch)
        assertCatalog(start, "startRunDeliveryAgentPushHint", RunSettings.deliveryAgentPushHint(b), branch)
        assertCatalog(start, "startRunDeliveryNeedsMainLine", RunSettings.deliveryNeedsMainLine(b), branch)
        assertCatalog(start, "startRunLineMainHintAgentPush", RunSettings.lineMainHintAgentPush(b), branch)
        assertCatalog(start, "startRunAutomaticHintAgentPush", RunSettings.automaticHintAgentPush(b), branch)
        assertEquals(zh.t("projects.startRunDeliveryNeedsMainLine", branch), RunSettings.deliveryNeedsMainLine(b, zh))
        // docs/mocks/agent-push-delivery: the question asked before it takes over while a merge is
        // live, the Automatic sentence with no Delivery row to point at, and why the merge card asks.
        assertCatalog(start, "startRunAgentPushConfirmTitle", RunSettings.agentPushConfirmTitle(b), branch)
        assertCatalog(start, "startRunAgentPushConfirmBody", RunSettings.agentPushConfirmBody(b), branch)
        assertCatalog(start, "startRunAgentPushConfirm", RunSettings.agentPushConfirm)
        assertCatalog(start, "startRunAutomaticHintMainNoDelivery", RunSettings.automaticHint("MAIN", b, hasDelivery = false), branch)
        val card = web("components/ProjectPromotionCard.tsx")
        assertTrue(card.contains("return t('projects.promoteAsksBecauseMain', { branch: main });"))
        assertEquals(en.t("projects.promoteAsksBecauseMain", mapOf("branch" to b)), PromotionCards.askReason(b))
        assertTrue(card.contains("export const LET_THE_AGENT_PUSH_INSTEAD = englishT('projects.promoteLetAgentPush');"))
        assertEquals(en.t("projects.promoteLetAgentPush"), PromotionCards.letAgentPushInstead)
        // Every project is Automatic: the web says only the coordinator's half; "You decide" is this end's until its switch goes.
        assertCatalog(start, "startRunAutomaticOnAgentPush", RunSettings.automaticSaysAgentPush(b), branch)
        // Comes to you drops the merge into main where the agent pushes, as the browser's `startComesToYou` does.
        assertTrue(start.contains("input.line === 'MAIN' && input.deliveryMode !== 'AGENT_PUSH'"))
        assertTrue(start.contains("? [{ text: startEachMergeInto(input.main, t), detail: null }]"))
    }

    /** §10.8's two doors on a card, what each says it does, Observe again's reason, and what a refusal of each says. */
    @Test fun theItemsDoorsAreTheWebs() {
        val row = buildJsonObject { }
        // The labels and what each press does are the web's key tables; the dialog's words its `englishT` declarations.
        assertTrue(status.contains("ACCEPT: 'projects.projectActionAccept',"))
        assertTrue(status.contains("OBSERVE: 'projects.projectActionObserve',"))
        assertTrue(status.contains("ACCEPT: 'projects.projectWhyAccept',"))
        assertTrue(status.contains("OBSERVE: 'projects.projectWhyObserve',"))
        assertEquals(en.t("projects.projectActionAccept"), ExceptionCards.accept)
        assertEquals(en.t("projects.projectActionObserve"), ExceptionCards.observeAgain)
        assertEquals(en.t("projects.projectWhyAccept"), ExceptionCards.actionConsequence(row, "ACCEPT"))
        assertEquals(en.t("projects.projectWhyObserve"), ExceptionCards.actionConsequence(row, "OBSERVE"))
        assertDeclaresKey(status, "OBSERVE_MODAL_TITLE", "projects.projectObserveTitle", ExceptionCards.observeTitle)
        assertDeclaresKey(status, "OBSERVE_MODAL_BODY", "projects.projectObserveBody", ExceptionCards.observeBody)
        assertDeclaresKey(status, "OBSERVE_REASON_LABEL", "projects.projectObserveReason", ExceptionCards.observeReason)
        assertTrue("the field stops where the door does", status.contains("maxLength={${ExceptionCards.observeReasonMaxLength}}"))
        assertDeclaresKey(status, "OBSERVE_FAILED", "projects.projectObserveFailed", ExceptionCards.notObserved)
        assertDeclaresKey(status, "ACCEPT_FAILED", "projects.projectAcceptFailed", ExceptionCards.notAccepted)
        assertTrue("projects.projectObserveTitle reads the same in Simplified Chinese", zh.t("projects.projectObserveTitle") != ExceptionCards.observeTitle)
    }

    /** What a card from birth is headed by, and the handling line (§4.7 H1, §10.8): the observation's own words and the rerun's, in
     * the browser's code, beside this end's output for the same handling. */
    @Test fun theCardsHeadAndHandlingLineAreTheWebs() {
        assertTrue(web("components/WorkspaceView.tsx").contains("LANDED_WITHOUT_CONFIRMATION: t('sessions.lineLandedUnconfirmed'),"))
        assertEquals(ExceptionCards.landedTitle, NeedsYouLogic.kindWord("LANDED_WITHOUT_CONFIRMATION"))
        assertDeclaresKey(status, "HANDLING_TAG", "projects.projectTagHandling", ExceptionCards.handlingLabel)
        assertTrue(status.contains("<FactRow label={t('projects.projectFactReason')}>"))
        assertEquals(en.t("projects.projectFactReason"), ExceptionCards.reasonLabel)
        assertTrue(status.contains("return t('projects.projectObserving', { branch });"))
        assertEquals(en.t("projects.projectObserving", mapOf("branch" to b)), ExceptionCards.observing(b))
        listOf("? t('projects.projectHandlingObservingRunning', { line, ago: asked })",
            ": t('projects.projectHandlingObservingQueued', { line, ago: asked });",
            "? t('projects.projectHandlingRunning', args)", ": t('projects.projectHandlingQueued', args);",
            "return check ? t('projects.projectRerunMerge', { branch: main }) : t('projects.projectRerunLanding');",
        ).forEach { assertTrue("ProjectProgressStatus.tsx no longer says $it", status.contains(it)) }
        assertEquals("the re-check of the merge into $b", en.t("projects.projectRerunMerge", mapOf("branch" to b)))
        assertEquals("the rerun of the landing", en.t("projects.projectRerunLanding"))
        assertTrue(web("lib/watches.ts").contains("return diff < 10 * SECOND ? 'just now' : `\${formatSpan(diff)} ago`;"))
        val now = Instant.parse("2026-10-29T03:00:00Z")
        fun handled(jobKind: String, state: String) = Json.parseToJsonElement("""{"kind":"LANDING_UNOBSERVED","handling":{"reason":"r",
            "startedAt":"2026-10-29T02:58:00Z","jobId":"j","jobKind":"$jobKind","generation":4,"state":"$state"}}""").jsonObject
        assertEquals("Observing $b… — running · asked 2m ago", ExceptionCards.handlingLine(handled("OBSERVE_LANDING", "RUNNING"), now, b))
        assertEquals("Observing $b… — queued · asked 2m ago", ExceptionCards.handlingLine(handled("OBSERVE_LANDING", "QUEUED"), now, b))
        assertEquals("the rerun of the landing — generation 4 is running · asked 2m ago", ExceptionCards.handlingLine(handled("LAND_TASK", "RUNNING"), now, b))
        assertEquals("the re-check of the merge into $b — generation 4 is queued · asked 2m ago",
            ExceptionCards.handlingLine(handled("CHECK_PROMOTION", "QUEUED"), now, b))
    }

    /** §10.9's second segment of a task row, and the lane it waits in. */
    @Test fun theTaskRowsWordsAreTheWebs() {
        val page = web("pages/ProjectsPage.tsx")
        assertTrue(page.contains("const words = t('projects.projectWaitingToBeSeen', { branch });"))
        assertEquals(en.t("projects.projectWaitingToBeSeen", mapOf("branch" to b)), ProjectPage.waitingToBeSeenOn(b, null))
        assertTrue(zh.t("projects.projectWaitingToBeSeen", mapOf("branch" to b)) != ProjectPage.waitingToBeSeenOn(b, null))
        assertTrue(page.contains("return deliveredSha ? `\${words} · \${deliveredSha.slice(0, 7)}` : words;"))
        assertEquals("${ProjectPage.waitingToBeSeenOn(b, null)} · 9f1c2ab", ProjectPage.waitingToBeSeenOn(b, "9f1c2ab7e4d0b5a6c3f8e1d2a7b4c9e0f1a2b3c4"))
        assertTrue(page.contains("'QUEUED', 'RUNNING', 'CONFLICT', 'CHECK_FAILED', 'ERROR', 'FIXING', 'AWAITING_OWNER', 'AWAITING_OBSERVATION',"))
    }

    /** The fifth owner item (owner 2026-10-28): its kind word on the session row and the bar, its chip on the project list and where a
     * tie puts it, the coordinator's words for work not on the line yet, and the push slug the server sends for it. */
    @Test fun theFifthOwnerItemsWordsAreTheWebsAndItsPushTheServers() {
        val attention = web("lib/projectAttention.ts")
        val item = buildJsonObject { put("kind", "LANDED_WITHOUT_CONFIRMATION"); put("count", 1) }
        assertTrue(attention.contains("LANDED_WITHOUT_CONFIRMATION: (_item, _main, t) => t('projects.projectNeedsLandedUnconfirmed'),"))
        assertEquals(en.t("projects.projectNeedsLandedUnconfirmed"), ProjectAttention.ownerItemSays(item))
        assertTrue("a tie puts it last, after the pause", attention.contains("'FUSE_PAUSED',\n  'LANDED_WITHOUT_CONFIRMATION',\n];"))
        assertEquals(ExceptionCards.landedTitle, NeedsYouLogic.kindWord("LANDED_WITHOUT_CONFIRMATION"))
        // What the coordinator is doing with work not seen on its line: the list chip's words, and the session project row's.
        val now = Instant.parse("2026-10-05T00:00:00Z")
        val holding = Json.parseToJsonElement("""{"id":"p","title":"P","status":"OPEN","_count":{"tasks":1},"buckets":{"ready":1},
            "lastActivityAt":"2026-10-04T23:59:00Z","attention":{"coordinatorItems":{"count":1,"leadKind":"LANDING_UNOBSERVED",
            "oldestWaitingSince":"2026-10-04T23:42:00Z"}}}""").jsonObject
        val chip = ProjectAttention.chip(holding, now)!!.text
        val lead = chip.removePrefix("Coordinator · ").removeSuffix(" · 18m")
        assertEquals("Coordinator · $lead · 18m", chip)
        assertTrue(attention.contains("LANDING_UNOBSERVED: 'projects.projectLeadUnobserved',"))
        assertEquals(en.t("projects.projectLeadUnobserved"), lead)
        assertTrue(web("lib/sessionProjects.ts").contains("LANDING_UNOBSERVED: 'sessions.projectLeadUnobserved',"))
        assertEquals("Handling work not on the line yet", SessionProjectCopy.coordinatorLead("LANDING_UNOBSERVED"))
        // Every owner item's push slug the server sends (`OWNER_ITEM_PUSH_KINDS`) is one this build opens, and no other.
        val shared = File(root, "src/shared/src/project-progress.ts").readText()
            .substringAfter("export const OWNER_ITEM_PUSH_KINDS").substringBefore("};")
        assertEquals(Regex(""": '([a-z-]+)',""").findAll(shared).map { it.groupValues[1] }.toSet(), PushPayload.ownerItemKinds)
    }
}
