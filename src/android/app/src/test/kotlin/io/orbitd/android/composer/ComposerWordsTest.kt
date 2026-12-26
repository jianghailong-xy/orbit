package io.orbitd.android.composer

import io.orbitd.android.core.cards.ClaudeRegionCopy
import io.orbitd.android.core.cards.DshRuntime
import io.orbitd.android.core.cards.ModeCapsule
import io.orbitd.android.core.cards.PermissionModeDisplay
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.Segment
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.protocol.PermissionModeChange
import io.orbitd.android.core.protocol.PermissionModeRefusal
import io.orbitd.android.core.protocol.PermissionModes
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.management.AccountCopy
import io.orbitd.android.management.RunnerCopy
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.UsageRow
import io.orbitd.android.management.usageRows
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

/**
 * [ComposerWords] says in the reader's language what the composer's data and other packages' files write in English. What they can
 * hand it has to be a message it knows: one it does not would reach a Chinese reader in English, and nothing else would say so. Each is
 * read off the code that writes it, comes back unchanged in English, and in Chinese keeps no English but a name's. OrbitKit
 * `ComposerWordsTests`. The composer's own rules that take the reader's language are run in Chinese too: a value a message is not given
 * throws.
 */
class ComposerWordsTest {
    private val zhL10n = OrbitL10n(UiLanguage.ZH_HANS)
    private val en = ComposerWords(ENGLISH)
    private val zh = ComposerWords(zhL10n)
    private val now = Instant.parse("2026-11-22T12:00:10.000Z")

    private fun obj(json: String) = Wire.json.parseToJsonElement(json).jsonObject

    /** [said] is Chinese, and the only words of Latin letters in it are [names]: a product, a device, a person's own. */
    private fun assertChinese(said: String?, names: String = "") {
        val latin = Regex("[A-Za-z]{2,}").findAll(said.orEmpty()).map { it.value }.toSet() - names.split(" ").toSet()
        assertTrue("\"$said\" is not said in Chinese", said.orEmpty().any { it in '\u4e00'..'\u9fff' } && latin.isEmpty())
    }

    /** [english] is itself in English, and Chinese in Chinese. */
    private fun assertSaid(english: String, names: String = "", say: ComposerWords.(String) -> String) {
        assertEquals(english, en.say(english))
        assertChinese(zh.say(english), names)
    }

    // The permission mode

    private val modes = listOf("default", "plan", "acceptEdits", "auto", "dontAsk", "bypassPermissions")
    private fun change(from: String?, to: String, cause: String, client: String? = null, at: String = "2026-11-22T12:00:05.000Z",
        requested: String? = null, reason: String? = null) = PermissionModeChange(from, to, cause, client, at, null, requested, reason)
    private val report = change("auto", "default", "ENGINE_REPORT")
    private fun refusal(words: String) = PermissionModeRefusal(7, "2026-11-22T12:00:06.000Z", "default", "auto", words)
    private fun capsule(intent: String, actual: String?, latest: PermissionModeChange? = null, beforeStart: Boolean = false,
        noAuto: String? = null, root: Boolean = false, scheduled: Boolean = false, at: Instant = now, refusal: PermissionModeRefusal? = null) =
        PermissionModeDisplay.capsule(intent, actual, true, beforeStart, latest, noAuto, root, scheduled, at, refusal)

    @Test fun everyModeAndWhyTheCapsuleDiffersFromTheOneAsked() {
        for (mode in modes) {
            assertEquals(PermissionModes.label(mode), en.mode(mode))
            assertChinese(zh.mode(mode))
        }
        val haiku = mapOf("model" to "Haiku 4.5")
        val asked = mapOf("mode" to zh.mode("auto"))
        val said = listOf(
            capsule("auto", "default", report) to zhL10n.t(Sessions.pickerModeSettledBelow),
            capsule("auto", "default", report, at = now.plusSeconds(90)) to zhL10n.t(Sessions.pickerModePickAuto),
            capsule("auto", "default", noAuto = "Haiku 4.5") to zhL10n.t(Sessions.pickerModeNoAutoAsked, haiku),
            capsule("auto", null, beforeStart = true, noAuto = "Haiku 4.5") to zhL10n.t(Sessions.pickerModeNoAutoKept, haiku),
            capsule("bypassPermissions", "auto", root = true) to zhL10n.t(Sessions.pickerModeRootAsked),
            capsule("default", "auto", scheduled = true) to zhL10n.t(Sessions.pickerModeScheduled),
            capsule("auto", "plan") to zhL10n.t(Sessions.pickerModeAsked, asked),
            capsule("auto", "default", report, refusal = refusal("")) to zhL10n.t(Sessions.pickerModeRefused, asked),
            capsule("auto", "default", report, refusal = refusal("not on this plan.")) to
                zhL10n.t(Sessions.pickerModeRefusedReason, asked + ("reason" to "not on this plan.")),
        )
        for ((capsule, text) in said) {
            val head = capsule.head!!
            assertEquals(head, en.head(head))
            assertEquals(capsule.label, en.label(capsule))
            assertEquals(capsule.spoken, en.spoken(capsule))
            assertEquals(text, zh.head(head).text)
            assertChinese(zh.head(head).lead)
            assertChinese(zh.label(capsule))
            assertChinese(zh.spoken(capsule))
        }
        assertEquals("${zh.mode("default")} → ${zh.mode("auto")}", zh.label(said.first().first))
        // What was asked for, then the change that set the mode running.
        for (cause in listOf("ORBIT_CHANGE", "ENGINE_REPORT", "RESPAWN")) {
            val head = capsule("plan", "default", change("plan", "default", cause)).head!!
            assertEquals(head, en.head(head))
            assertTrue(zh.head(head).text, zh.head(head).text.startsWith(zhL10n.t(Sessions.pickerModeAsked, mapOf("mode" to zh.mode("plan")))))
            assertChinese(zh.head(head).text, "Orbit Claude")
        }
        assertSaid(capsule("auto", null).label) { label(ModeCapsule(it)) }
        for (beforeStart in listOf(true, false)) {
            assertEquals(PermissionModeDisplay.autoNote("Haiku 4.5", beforeStart), en.autoNote("Haiku 4.5", beforeStart))
            assertChinese(zh.autoNote("Haiku 4.5", beforeStart), "Haiku")
        }
    }

    private fun plain(segments: List<Segment>): String = segments.joinToString("") {
        when (it) { is Segment.Text -> it.value; is Segment.Tag -> plain(it.children) }
    }

    @Test fun everyLineTheTranscriptSaysOfAModeChange() {
        val clients = listOf("web", "ios", "macos", "android", "terminal", null)
        val picks = clients.mapIndexed { i, client -> change("auto", if (i % 2 == 0) "plan" else "acceptEdits", "OWNER_PICK", client) }
        fun lines(vararg changes: PermissionModeChange, intent: String = "plan", actual: String? = null, noAuto: String? = null,
            root: Boolean = false, scheduled: Boolean = false, refusals: List<PermissionModeRefusal> = emptyList()) =
            PermissionModeDisplay.lines(changes.toList(), intent, actual ?: changes.last().toMode, noAuto, root, scheduled, refusals)
        val said = lines(*picks.toTypedArray(), change("auto", "default", "ORBIT_CHANGE"), change("default", "plan", "CLAIM"),
            change("plan", "auto", "RESPAWN"), change("auto", "default", "ENGINE_REPORT"), change(null, "dontAsk", "RUNNER_CORRECTION"),
            change("auto", "plan", "SOMETHING_NEW")) +
            lines(report, change("default", "auto", "RUNNER_CORRECTION")) +
            lines(change("auto", "default", "RESPAWN"), change("default", "auto", "RUNNER_CORRECTION")) +
            lines(change(null, "auto", "CLAIM"), intent = "bypassPermissions", root = true) +
            lines(change(null, "auto", "CLAIM", requested = "bypassPermissions", reason = "ROOT_RUNNER"), intent = "bypassPermissions") +
            lines(change("default", "auto", "CLAIM"), intent = "default", scheduled = true) +
            lines(change(null, "default", "CLAIM"), intent = "auto", noAuto = "Haiku 4.5") +
            lines(change("auto", "default", "OWNER_PICK", "android"), intent = "auto", noAuto = "Haiku 4.5") +
            lines(report, intent = "auto", refusals = listOf(refusal(""))) +
            lines(report, intent = "auto", refusals = listOf(refusal("not on this plan")))
        assertEquals(23, said.size)
        for (line in said) {
            assertEquals(line.text, plain(en.line(line)))
            val drawn = zh.line(line)
            assertChinese(plain(drawn).removeSuffix("not on this plan"), "Orbit Claude Haiku iPhone Mac Android root")
            val bold = drawn.filterIsInstance<Segment.Tag>().map { plain(it.children) }
            assertEquals(line.text, listOf(zh.mode(modes.single { PermissionModes.label(it) == line.mode })), bold)
        }
    }

    // The model menu

    @Test fun theEffortsAndTheModelsNames() {
        for (effort in listOf(null, "off", "minimal", "low", "medium", "high", "xhigh", "max")) {
            assertEquals(effortLabel(effort), en.effort(effort))
            assertChinese(zh.effort(effort))
        }
        for (own in listOf("ultra", "turbo")) assertEquals(effortLabel(own), zh.effort(own))
        val catalog = EngineFixture.catalog(keys = """[{"slug":"empty","label":"Empty","runtime":"claude","engines":["claude"],"models":[]}]""")
        assertSaid(catalog.modelLabel("codex", "codex", "")) { model(it) }
        assertSaid(catalog.modelLabel("opencode", "opencode", ""), "OpenCode") { model(it) }
        assertSaid(catalog.modelLabel("claude", "empty", "")) { model(it) }
        assertSaid(DshRuntime.PICKED_BY, "DeepSeek Harness") { model(it) }
        assertEquals("a model keeps its name", "Opus 5.5", zh.model(catalog.modelLabel("claude", "claude", "claude-opus-5-5")))
    }

    /** Why a credential can't run, and what its row is called. */
    @Test fun theCredentialsAreSaidAndNamedOnesAreNot() {
        val reasons = CursorRuntime.RunnerState.entries.mapNotNull { it.label } + listOf(ProviderChoices.UPDATE_RUNNER,
            ProviderChoices.NOT_SIGNED_IN, RunnerCopy.NOT_INSTALLED, EngineCopy.PI_NO_KEY, EngineCopy.CONNECT_DEEPSEEK_KEY,
            EngineCopy.KEY_DELETED, EngineCopy.TURNED_OFF, ClaudeRegionCopy.CLAUDE_REGION_NOT_SUPPORTED)
        for (reason in reasons) assertSaid(reason, "API DeepSeek Claude Code") { reason(it) }
        for (reason in listOf(ProviderChoices.NOT_SIGNED_IN, RunnerCopy.NOT_INSTALLED)) {
            val fix = ProviderChoices.fixSuffix("claude", reason)
            assertEquals(reason + fix, en.reason(reason, fix))
            assertChinese(zh.reason(reason, fix))
            assertTrue(zh.reason(reason, fix).endsWith("→"))
        }
        for (word in listOf(EngineCopy.AUTOMATIC, EngineCopy.OWN_SIGN_IN_VALUE, EngineCopy.CODEX_POOL_ON_CLAUDE_NOTICE))
            assertSaid(word, "ChatGPT Codex CLI OpenAI OpenCode Claude Code") { word(it) }

        val catalog = ComposerCatalog(obj(EngineFixture.RUNNER), emptyList())
        for (own in listOf(catalog.current("codex", "codex"), catalog.current("opencode", "opencode"), catalog.current("pi", "pi"),
            catalog.current("dsh", "dsh"), catalog.current("antigravity", "antigravity"))) {
            assertEquals(own.label, en.name(own))
            assertChinese(zh.name(own), "OpenCode Pi")
        }
        assertSaid(catalog.current("antigravity", "antigravity").detail!!, "Google") { word(it) }
        // A key or a pool somebody called by one of Orbit's words keeps its name, and so does an account.
        for (kind in listOf(CredentialKind.KEY, CredentialKind.POOL))
            assertEquals("Default", zh.name(ProviderOption("k", "Default", kind, emptyList())))
        assertEquals("Work", zh.name(ProviderOption("claude", "Work", CredentialKind.LOGIN, emptyList())))
        assertEquals("Something the server wrote.", zh.word("Something the server wrote."))
    }

    // Plan usage

    @Test fun everyWindowAndReading() {
        val used = """{"utilization":40}"""
        fun codex(minutes: Int) = """{"utilization":40,"windowDurationMins":$minutes}"""
        val rows = (listOf(
            """{"provider":"claude","fiveHour":$used,"sevenDay":$used,"sevenDayOpus":$used,"sevenDaySonnet":$used}""",
            """{"provider":"kimi","fiveHour":$used,"sevenDay":$used,"month":$used}""",
            """{"provider":"codex","primary":$used,"secondary":$used}""",
            """{"provider":"cursor","includedUsage":{"period":"weekly","percentUsed":40}}""",
            """{"provider":"cursor","includedUsage":{"period":"monthly","percentUsed":40}}""",
            """{"provider":"cursor","includedUsage":{"percentUsed":40}}""",
            """{"provider":"codex","rateLimits":[{"limitId":"other","limitName":"codex_other","primary":${codex(300)}},
                {"limitId":"wide","limitName":"codex_wide","primary":${codex(300)},"secondary":${codex(10_080)}}]}""",
            """{"provider":"antigravity","buckets":[{"id":"gemini-weekly","window":"weekly","remainingFraction":0.5},
                {"id":"gemini-5h","window":"5h","remainingFraction":0.5}]}""",
        ) + listOf(5 * 60, 24 * 60, 7 * 24 * 60, 30 * 24 * 60, 365 * 24 * 60).map { """{"provider":"codex","primary":${codex(it)}}""" })
            .flatMap { usageRows(obj(it)) }
        assertEquals(22, rows.size)
        for (row in rows) {
            assertSaid(row.label, "Opus Sonnet codex other") { window(it) }
            assertSaid(quotaText(row), "Opus Sonnet codex other") { quota(it) }
            assertEquals(row.reading, en.reading(row))
            row.groupLabel?.takeIf { it.endsWith(" limit") }?.let { bucket -> assertSaid(bucket, "codex wide") { windowGroup(it) } }
        }
        assertSaid(ENGLISH.t(Sessions.composerThirdPartyModels)) { windowGroup(it) }
        assertEquals("a bucket keeps its name", "gemini-5h 50%", zh.quota(quotaText(rows.single { it.key == "gemini-5h" }, "antigravity")))

        fun row(json: String, remaining: Boolean = false) = UsageRow("k", "Monthly limit", null, obj(json), remaining)
        val left = row("""{"utilization":96}""", remaining = true)
        assertEquals("4% remaining", en.reading(left))
        assertEquals(zhL10n.t(Sessions.composerPercentRemaining, mapOf("percent" to 4)), zh.reading(left))
        assertSaid(quotaText(left)) { quota(it) }
        val dollars = left.copy(headline = "\$12.34 left")
        assertEquals("\$12.34 left", en.reading(dollars))
        assertEquals(zhL10n.t(Sessions.pickerCursorCentsLeft, mapOf("amount" to "\$12.34")), zh.reading(dollars))
        assertEquals("40%", zh.reading(row(used)))
        for (quota in listOf(AccountCopy.ENV_KEY, ENGLISH.t(Settings.poolStatusSpent))) assertSaid(quota) { quota(it) }

        for (ahead in listOf(3_600L, 3 * 86_400L)) {
            val window = row("""{"utilization":1,"resetsAt":"${now.plusSeconds(ahead)}"}""")
            assertEquals(RunnerPage.resetsLine(window, now.toEpochMilli(), ZoneOffset.UTC), en.resetsLine(window, now.toEpochMilli(), ZoneOffset.UTC))
            assertChinese(zh.resetsLine(window, now.toEpochMilli(), ZoneOffset.UTC))
        }
        assertNull(zh.resetsLine(row(used), now.toEpochMilli()))
    }

    // The composer's rules that take the reader's language

    @Test fun whyTheBoxCannotSendAndWhatIsInADraft() {
        for (status in listOf("RUNNING", "CANCELLED"))
            for (reason in listOf("TRASHED", "ENDING", "NOT_TERMINAL", "NOT_STARTED", "MISSING_CONTEXT", "NO_RUNNER", "RUNNER_OFFLINE", "NEWER")) {
                val capabilities = obj("""{"canSend":false,"canResume":false,"resumeBlockedReason":"$reason"}""")
                assertChinese(composerBlockedMessage(obj("""{"status":"$status"}"""), capabilities, zhL10n))
            }
        for (mimes in listOf(listOf("image/png"), listOf("text/plain", "application/json"), listOf("image/png", "application/pdf"))) {
            val draft = SessionDrafts.format("", mimes)!!
            assertEquals(draft.text, draft.shown(ENGLISH))
            assertChinese(draft.shown(zhL10n))
        }
        assertEquals("a draft's own words", "2 files", SessionDrafts.format("2 files")!!.shown(zhL10n))
        for (ago in listOf(10L, 20 * 60L, 5 * 3_600L, 86_400L, 3 * 86_400L, 40 * 86_400L))
            assertChinese(ComposerRefs.rowTime("${now.minusSeconds(ago)}", now.toEpochMilli(), zhL10n))
    }

    @Test fun theResetCreditsCard() {
        fun credit(id: Int, more: String) = """{"id":"c$id","resetType":"weekly","status":"available","grantedAt":"2026-10-01T00:00:00Z"$more}"""
        fun block(available: Int?, credits: List<String> = emptyList(), fetched: String = "2026-11-22T11:58:00Z") = obj(
            """{"protocolVersion":1,"support":"SUPPORTED","accountFingerprint":"cxa1_0123456789abcdef0123456789abcdef","fetchedAt":"$fetched"
                ${if (available == null) "" else ""","rateLimitResetCredits":{"availableCount":$available,"credits":$credits}"""}}""")
        val dated = credit(1, ""","expiresAt":"2026-12-24T09:30:00Z"""")
        for (block in listOf(block(1, listOf(dated)), block(2, listOf(dated, dated)), block(3, listOf(dated)), block(1, listOf(credit(1, ""))),
            block(2, listOf(credit(1, ""))), block(1))) {
            assertChinese(CodexReset.countLabel(block, zhL10n))
            assertChinese(CodexReset.expiryLabel(block, ZoneOffset.UTC, zhL10n))
        }
        assertChinese(CodexReset.countLabel(block(null), zhL10n))
        for (fetched in listOf("2026-11-22T12:00:05Z", "2026-11-22T11:58:00Z", "2026-11-22T11:30:00Z", "2026-11-22T08:00:00Z", "2026-11-22T12:30:00Z"))
            assertChinese(CodexReset.freshnessText(block(1, fetched = fetched), now.toEpochMilli(), zhL10n))

        for (code in listOf("REQUEST_ID_REUSED", "ACCOUNT_OVERRIDE", "OPERATION_IN_FLIGHT", "RUNNER_OFFLINE", "CAPABILITY_MISSING", "NO_ACTIVE_LEASE",
            "RUNNER_DRAINING", "SNAPSHOT_MISSING", "UNSUPPORTED_AUTH", "PROVIDER_UNSUPPORTED", "ACCOUNT_UNIDENTIFIED", "ACCOUNT_MISMATCH",
            "SNAPSHOT_STALE", "CREDITS_UNAVAILABLE", "NO_CREDIT_AVAILABLE")) assertChinese(CodexReset.refusalReason(code, zhL10n), "Codex CLI ChatGPT")
        for (status in listOf("PENDING", "CONSUMING", "REFRESHING", "SOMETHING_NEW"))
            assertChinese(CodexReset.progress(obj("""{"status":"$status"}"""), zhL10n), "Codex")
        for (status in listOf("SUCCEEDED", "NOTHING_TO_RESET", "NO_CREDIT", "REFRESH_FAILED", "NOT_ATTEMPTED", "UNRESOLVED", "SOMETHING_NEW"))
            for (outcome in listOf("reset", "alreadyRedeemed"))
                assertChinese(CodexReset.result(obj("""{"status":"$status","consumeOutcome":"$outcome"}"""), zhL10n), "Codex")
    }

    @Test fun orbitCloudsUpdateCard() {
        val running = ManagedBuild("95884b1aaaa", "2026-11-16T10:00:00Z")
        val current = ManagedBuild("1a2b3c4dddd", "2026-11-22T10:00:00Z")
        fun status(phase: String?) = ManagedRunner.Status(1, true, 3, "READY", "RUNNING", "runner-1", true, null, null, "claude", "claude",
            false, false, false, phase?.let { ManagedUpdate(running, current, it) })
        val at = now.toEpochMilli()
        fun card(phase: String?, updated: ManagedUpdated? = null, turns: Int? = null) =
            ManagedRunnerUpdateLogic.card(status(phase), updated, pendingTurns = turns, nowMs = at, zone = ZoneOffset.UTC, l10n = zhL10n)!!
        for (card in listOf(card("available"), card("updating"), card("updating", turns = 1), card("updating", turns = 2),
            card(null, ManagedUpdated(current, at, 34)), card(null, ManagedUpdated(current, at, 34, 1)), card(null, ManagedUpdated(current, at, 34, 2)))) {
            assertChinese(card.title)
            assertChinese(card.tag)
            assertChinese(card.body)
        }
        for (build in listOf(running, ManagedBuild("95884b1aaaa"))) assertChinese(ManagedRunnerUpdateLogic.buildLine(build, ZoneOffset.UTC, zhL10n))
        for (turns in 0..2) {
            val busy = ManagedBusy(List(turns) { ManagedBusyTurn("s$it", null, "${now.minusSeconds(60L * 65 * (it + 1))}") }, turns)
            val confirmation = ManagedRunnerUpdateLogic.confirmation(busy, current, at, ZoneOffset.UTC, zhL10n)
            for (said in confirmation.turns + listOf(confirmation.title, confirmation.body, confirmation.jobsNote, confirmation.confirm))
                assertChinese(said, "Orbit Cloud")
        }
    }
}
