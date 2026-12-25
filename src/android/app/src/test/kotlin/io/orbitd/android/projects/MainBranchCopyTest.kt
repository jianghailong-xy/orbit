package io.orbitd.android.projects

import io.orbitd.android.cards.NeedsYouLogic
import io.orbitd.android.core.cards.PromotionCards
import io.orbitd.android.core.cards.text
import io.orbitd.android.directory.SessionProjectCopy
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The main branch's words are the browser's (project 34cjQN5ynG6eIH5A0neeu: "behaviour and sentences follow the web"), held to the
 * web source the same way StartProjectCardCopyTest holds the card to the Swift: every new word is declared there with the same
 * literal, and every sentence that names the branch — rendered here with sentinels, which are put back as the web's own
 * interpolations — is one literal there, so the words either side of the branch are held too. They are held to the web rather
 * than the Swift because the iOS half of the project lands on its own schedule; the Swift parity tests hold the iOS words to the
 * same web lines. The order a start opens with, what a press and a pick send, and which names the picker offers are held to the
 * web's code line for line. A missing counterpart is a failure, never a skip. */
class MainBranchCopyTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src/lib/projectStart.ts").isFile }
    /** A web source with `'a ' + 'b'` (and the template halves of one sentence) put back together. */
    private fun web(path: String) = File(root, "src/web/src/$path").readText().replace(Regex("""['`]\s*\+\s*['`]"""), "")
    private val start = web("lib/projectStart.ts")

    /** A sentinel no sentence contains. */
    private val b = "§1"
    private fun j(text: String) = Json.parseToJsonElement(text).jsonObject

    private val en = io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.EN)
    private val zh = io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.ZH_HANS)
    /** How it runs' words are the shared catalog's: the web's [source] draws `projects.[key]`, [said] is its English with [params], and a
     * Simplified Chinese reader gets other words. */
    private fun assertCatalog(source: String, key: String, said: String, params: Map<String, Any> = emptyMap()) {
        assertTrue("the web no longer draws projects.$key", source.contains("'projects.$key'"))
        assertEquals(en.t("projects.$key", params), said)
        assertTrue("projects.$key reads the same in Simplified Chinese", zh.t("projects.$key", params) != said)
    }

    private fun assertDeclares(source: String, name: String, value: String) =
        assertTrue("$name drifted: the web no longer declares it as '$value'", source.contains("export const $name = '$value';"))

    /** [rendered] with each sentinel put back as the web's interpolation is one string or template literal of [source]. */
    private fun assertTemplate(source: String, rendered: String, vararg values: Pair<String, String>) {
        val template = values.fold(rendered) { text, (from, to) -> text.replace(from, to) }
        assertTrue("the web no longer says `$template`", Regex("[`']" + Regex.escape(template) + "[`']").containsMatchIn(source))
    }

    @Test fun theNewWordsAreTheWebsDeclarations() {
        assertDeclares(start, "DEFAULT_MAIN_BRANCH", RunSettings.defaultMainBranch)
        assertCatalog(start, "startRunMainBranch", RunSettings.mainBranch)
        assertCatalog(start, "startRunMainBranchHint", RunSettings.mainBranchHint)
        assertCatalog(start, "startRunLastChosen", RunSettings.lastChosen)
        assertCatalog(start, "startRunTypeABranch", RunSettings.typeABranch)
        assertCatalog(start, "startRunLastChoiceFor", RunSettings.lastChoiceFor(b), mapOf("repository" to b))
        assertCatalog(start, "startRunMainBranchRemembers", RunSettings.mainBranchRemembers(b), mapOf("repository" to b))
        assertCatalog(start, "startRunBranchesIn", RunSettings.branchesIn(b), mapOf("workspace" to b))
        assertCatalog(start, "startRunUseBranch", RunSettings.useBranch(b), mapOf("name" to b))
        assertTemplate(start, RunSettings.mainBranchRef(b), b to "\${name}")
        assertCatalog(start, "startRunMainBranchLockedSince", RunSettings.mainBranchLocked(b, "§2"), mapOf("since" to b, "main" to "§2"))
        assertCatalog(start, "startRunMainBranchLocked", RunSettings.mainBranchLocked(null, "§2"), mapOf("main" to "§2"))
        assertEquals(zh.t("projects.startRunLastChoiceFor", mapOf("repository" to b)), RunSettings.lastChoiceFor(b, zh))
    }

    /** The start card's and How it runs' sentences that name the branch, each beside the constant the Swift parity tests read. */
    @Test fun theSettingsSentencesAreTheWebsFunctionsOfTheBranch() {
        val main = "\${main}"
        val branch = mapOf("main" to b)
        assertCatalog(start, "startRunLineMain", RunSettings.lineMain(b), branch)
        assertCatalog(start, "startRunLineMainHint", RunSettings.lineMainHint(b), branch)
        assertCatalog(start, "startRunPauseHint", RunSettings.pauseHint(b), branch)
        assertCatalog(start, "startRunAutomaticHintProjectBranch", RunSettings.automaticHint("PROJECT_BRANCH", b), branch)
        assertCatalog(start, "startRunAutomaticHintMain", RunSettings.automaticHint("MAIN", b), branch)
        assertEquals(zh.t("projects.startRunLineMain", branch), RunSettings.lineMain(b, zh))
        // Every project is Automatic (docs/mocks/all-projects-automatic ③): the web says only the On sentences; the Off ones, and
        // "Merging into main" under them, are this end's until its switch goes.
        assertCatalog(start, "startRunAutomaticOnMain", RunSettings.automaticSays("MAIN", true, b), branch)
        assertCatalog(start, "startRunAutomaticOnMain", RunSettings.automaticSays("MAIN", false, b), branch)
        assertCatalog(start, "startRunAutomaticOnChecked", RunSettings.automaticSays("PROJECT_BRANCH", true, b), branch)
        assertCatalog(start, "startRunAutomaticOnUnchecked", RunSettings.automaticSays("PROJECT_BRANCH", false, b), branch)
        assertCatalog(start, "startEachMergeInto", StartProjectCopy.eachMergeInto(b), branch)
        assertTrue(start.contains("return t('projects.startEachMergeInto', { main });"))
        assertTrue(start.contains("return line === 'MAIN' ? t('projects.startRunLineInSentenceMain', { main }) : t('projects.startRunLineInSentenceBranch');"))
        assertEquals("directly into $b", RunSettings.lineInSentence("MAIN", b))
        assertEquals("a project branch", RunSettings.lineInSentence("PROJECT_BRANCH", b))
        assertEquals(zh.t("projects.startRunLineInSentenceBranch"), RunSettings.lineInSentence("PROJECT_BRANCH", b, zh))
        // The request's row says the line the way the browser's does, directly into the branch the card opens with.
        assertTrue(start.contains("settings.line ? runLineInSentence(settings.line, main, t) : t('projects.startNoLine'),"))
        assertTrue(web("components/ProjectProgressStatus.tsx").contains("startRequestSummary(settings, startMainBranch(settings.upstreamRef, standing), t)"))
        assertTrue(web("components/ProjectIntegrationLine.tsx").contains("runLineInSentence(suggested, startMainBranch(suggestion?.upstreamRef, view), t)"))
    }

    /** The order a start opens with, what a press sends and what How it runs writes: the web's code, line for line. */
    @Test fun theOrderAndTheWritesAreTheWebsCode() {
        listOf("(standing?.upstreamChosenAt ? standing.upstreamRef : null)", "?? standing?.lastMainBranch?.branch", "?? suggested,",
            "return ref ? ref.replace(/^refs\\/heads\\//u, '') : DEFAULT_MAIN_BRANCH;").forEach {
            assertTrue("projectStart.ts no longer says $it", start.contains(it))
        }
        val card = web("components/StartProjectCard.tsx")
        listOf("? startMainBranch(lp.upstreamRef ?? settings.upstreamRef, standing)",
            ": (settings.line && standing?.repository ? startMainBranch(settings.upstreamRef, standing) : null),",
            "...(draft.upstream ? { upstreamRef: mainBranchRef(draft.upstream) } : {}),",
            "...(view.upstreamRef ? { upstreamRef: mainBranchRef(view.upstreamRef) } : {}),",
            "{lastMainBranch && draft.upstream === lastMainBranch.branch ? (").forEach {
            assertTrue("StartProjectCard.tsx no longer says $it", card.contains(it))
        }
        val settings = web("components/ProjectRunSettings.tsx")
        listOf("return view.repository ? mainBranchName(view.upstreamRef ?? view.lastMainBranch?.branch) : null;",
            "...(!view.locked && draft.upstream !== null && draft.upstream !== storedUpstream(view)",
            "? { upstreamRef: mainBranchRef(draft.upstream) }",
            "? runMainBranchLocked(view.startedAt ? cardAgo(view.startedAt, now, t) : null, main, t)",
            ": `\${t('projects.startRunMainBranchHint')} \${runMainBranchRemembers(repository, t)}`}",
            "{view.locked && repository === null ? (").forEach {
            assertTrue("ProjectRunSettings.tsx no longer says $it", settings.contains(it))
        }
    }

    /** The picker offers what the web's does: the reported branches, the last choice and the value, in that order and once each;
     * a typed name only when it looks like a branch — by the same rule. */
    @Test fun thePickerIsTheWebsMainBranchSelect() {
        val select = web("components/MainBranchSelect.tsx")
        listOf("const BRANCH_NAME = /^(?![-/])(?!.*\\.\\.)(?!.*\\/$)(?!.*\\.lock$)[^\\s~^:?*[\\\\]+$/u;",
            "const names = [...new Set([...(branches?.names ?? []), ...(remembered ? [remembered] : []), value])];",
            "...(typed && !names.includes(typed) && BRANCH_NAME.test(typed)",
            "{branches ? runBranchesIn(branches.workspaceName, t) : t('projects.startRunTypeABranch')}",
            "{option.value === remembered ? <span className=\"main-branch-tag\">{t('projects.startRunLastChosen')}</span> : null}",
            "footer={<div className=\"main-branch-menu-foot\">{t('projects.startRunMainBranchHint')}</div>}").forEach {
            assertTrue("MainBranchSelect.tsx no longer says $it", select.contains(it))
        }
    }

    /** The rest of the project page, where the web names the branch: the overview's lanes, the landing words, where met criteria
     * landed, Copy as Markdown, the done cards, the merge card and what waits on the owner. */
    @Test fun theProjectPagesOtherSentencesAreTheWebs() {
        /** [source] makes the call [call] and this end's [said] is its key's English, branch [b] in [params]. */
        fun assertCall(source: String, call: String, key: String, said: String, params: Map<String, Any>) {
            assertTrue("the web no longer says $call", source.contains(call))
            assertEquals(en.t(key, params), said)
            assertTrue("$key reads the same in Simplified Chinese", zh.t(key, params) != said)
        }
        val branch = mapOf("branch" to b)
        val mainArg = mapOf("main" to b)
        val lanes = ProjectPage.overviewCells(j("""{"running":0,"ready":0,"blocked":0,"integrating":0,"onIntegrationLine":1,"onUpstream":1}"""),
            2, "PROJECT_BRANCH", true, main = b).associateBy { it.key }
        val panorama = web("components/ProjectPanoramaHeader.tsx")
        assertCall(panorama, "t('projects.projectLaneNotOnMain', { branch: main })", "projects.projectLaneNotOnMain",
            lanes.getValue("onIntegrationLine").footnote, branch)
        assertCall(panorama, "t('projects.projectLandedOn',  { branch: main })", "projects.projectLandedOn", lanes.getValue("onUpstream").label, branch)
        assertCall(panorama, "t('projects.projectLaneLandedOn', { branch: main })", "projects.projectLaneLandedOn",
            lanes.getValue("onUpstream").footnote, branch)
        assertCall(panorama, "LAND_PROMOTION: t('projects.projectJobMergeTo', { branch: main }),", "projects.projectJobMergeTo",
            ProjectPage.jobWords(b).getValue("LAND_PROMOTION"), branch)
        assertCall(panorama, "MAIN_SYNC: t('sessions.projectPhaseSyncing', { branch: main }),", "sessions.projectPhaseSyncing",
            ProjectPage.phaseWords(b).getValue("MAIN_SYNC"), branch)
        assertTrue(panorama.contains("LAND_PROMOTION: 'Merge to main',") && panorama.contains("MAIN_SYNC: 'syncing main',"))
        val line = web("components/ProjectIntegrationLine.tsx")
        assertTrue(line.contains("segments('projects.projectCommitsAhead', { count: ahead, main })")
            && line.contains("t('projects.projectSyncedWith', { main, ago: cardAgo(view.lastUpstreamSyncAt, Date.now(), t) })"))

        val acceptance = web("components/ProjectAcceptanceCard.tsx")
        val landed = j("""{"satisfied":true,"landing":"LANDED","unmet":[]}""")
        val onLine = j("""{"satisfied":true,"landing":"ON_INTEGRATION_LINE","unmet":[]}""")
        assertCall(acceptance, "if (landing === 'LANDED') return { text: t('projects.acceptLandingOn', { branch: main }) };",
            "projects.acceptLandingOn", ProjectPage.criterionWork(landed, null, b)!!.landing!!, branch)
        assertCall(acceptance, "tail: t('projects.acceptLandingNotOn', { main }),", "projects.acceptLandingNotOn",
            ProjectPage.criterionWork(onLine, null, b)!!.landingWarning!!, mainArg)
        val share = web("components/ProjectShareControls.tsx")
        assertCall(share, "if (landing === 'LANDED') return t('projects.projectCopyOnMain', { main });", "projects.projectCopyOnMain",
            ProjectMarkdown.landingWords(b).getValue("LANDED"), mainArg)
        assertCall(share, "if (landing === 'ON_INTEGRATION_LINE') return t('projects.projectCopyOnBranch', { main });", "projects.projectCopyOnBranch",
            ProjectMarkdown.landingWords(b).getValue("ON_INTEGRATION_LINE"), mainArg)

        val done = web("lib/projectDone.ts")
        assertCall(done, "onMain: t('projects.doneWhyOnMain', { main: DEFAULT_MAIN_BRANCH }),", "projects.doneWhyOnMain", ProjectDone.on(b), mainArg)
        assertCall(done, "landedOnMain: t('projects.doneLandedOnMain', { main: DEFAULT_MAIN_BRANCH }),", "projects.doneLandedOnMain",
            ProjectDone.landedOn(b), mainArg)
        assertCall(done, "default: return t('projects.doneLandingLandedOn', { main });", "projects.doneLandingLandedOn",
            ProjectDone.landingReasonLabel(null, b), mainArg)
        // The web no longer draws a gap of its own for a card nobody asked for (1a05fa4bc: the done-check's findings
        // stand in for it), so the synthetic gap's sentence has no web twin to compare with; MainBranchTest pins it.

        val promotion = web("components/ProjectPromotionCard.tsx")
        assertCall(promotion, "return t('sessions.approvalMergeTo', { branch: main });", "sessions.approvalMergeTo", PromotionCards.mergeTo(b), branch)
        assertCall(promotion, "return t('projects.mergePageMerged', { branch: main });", "projects.mergePageMerged", PromotionCards.mergedHeading(b), branch)
        assertCall(promotion, "return t('projects.mergePageMergedAuto', { branch: main });", "projects.mergePageMergedAuto",
            PromotionCards.mergedAutomaticallyHeading(b), branch)
        assertCall(promotion, "t('projects.promoteNowOn', { branch: mainBranchName(promotion.upstreamRef) })", "projects.promoteNowOn",
            PromotionCards.nowOn(b), branch)

        assertTrue(web("lib/projectAttention.ts").contains("PROMOTION_APPROVAL: (_item, main, t) => t('projects.projectNeedsMergeApproval', { main }),"))
        assertEquals(en.t("projects.projectNeedsMergeApproval", mapOf("main" to b)),
            ProjectAttention.ownerItemSays(buildJsonObject { put("kind", "PROMOTION_APPROVAL") }, b))
        assertEquals("Needs you · Approve merge to $b", ProjectAttention.ownerItemSays(buildJsonObject { put("kind", "PROMOTION_APPROVAL") }, b))
        assertTrue(web("components/WorkspaceView.tsx").contains("PROMOTION_APPROVAL: t('sessions.lineApproveMerge', { branch: main }),"))
        assertEquals("Approve merge to $b", NeedsYouLogic.kindWord("PROMOTION_APPROVAL", b))
        assertEquals("Approve merge to main", NeedsYouLogic.kindWord("PROMOTION_APPROVAL"))
    }

    /** The session list's start suggestion: directly into the branch the start opens with, as sessionProjects.ts builds it. */
    @Test fun theSessionListsSuggestionIsTheWebs() {
        val sessions = web("lib/sessionProjects.ts")
        fun suggestion(line: String) = SessionProjectCopy.startSuggestion(
            buildJsonObject { put("line", line); put("automatic", true); put("maxConcurrentTasks", 23) }, b)
        assertEquals("Project branch · 23 at a time", suggestion("PROJECT_BRANCH"))
        assertEquals("Directly into $b · 23 at a time", suggestion("MAIN"))
        assertTrue(sessions.contains("t('sessions.projectSuggestMain', { branch: main, count: String(settings.maxConcurrentTasks) })"))
        assertTrue(sessions.contains("t('sessions.projectSuggestBranch', { count: String(settings.maxConcurrentTasks) })"))
        assertTrue(sessions.contains("main: string = mainBranchName(settings.upstreamRef),"))
    }
}
