package io.orbitd.android.core.teams

import io.orbitd.android.core.cards.*
import io.orbitd.android.core.landing.LandingOwnerReviewWords
import io.orbitd.android.core.landing.ProjectLandingCandidate
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.schedule.ConditionCompare
import io.orbitd.android.core.schedule.ConditionDisplay
import io.orbitd.android.core.schedule.ConditionView
import io.orbitd.android.core.schedule.ScheduleChangeRecord
import io.orbitd.android.core.schedule.ScheduleDisplay
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

private typealias Reader = TeamAccounts.Reader

/** What each record of a decision says to whoever made it, to the rest of the team and in a personal account: "you" is only ever the
 * person who decided, and the responsible person who did not decide reads what any other member reads. */
class DecidedByTest {
    private val members = AccountMembers(listOf(AccountMember("mei", AccountRole.MEMBER, name = "Mei"),
        AccountMember("lee", AccountRole.MEMBER, name = "Lee"), AccountMember("ana", AccountRole.OWNER, name = "Ana")))
    private fun reader(id: String, known: AccountMembers? = members) = Reader(id, "Acme", known)
    private val now = Instant.parse("2026-11-10T08:00:00Z")
    private val en = OrbitL10n(UiLanguage.EN)
    private fun json(text: String): JsonObject = Wire.json.parseToJsonElement(text).jsonObject
    private fun id(id: String?) = id?.let { "\"$it\"" } ?: "null"

    /** One record decided by whoever [read] is given: what it says to them ([you]) and to another member ([member], naming them "%s"). */
    private class Kind(val name: String, val you: String, val member: String, val read: (String?, Reader?) -> String?)

    private fun question(by: String?, resolution: String) = json("""{"id":"q","responsibleId":"lee","resolution":"$resolution","resolvedBy":"USER",
        "resolvedByUserId":${id(by)}}""")
    private fun confirmation(by: String?, start: Boolean) = json("""{"confirmedAt":"2026-11-10T07:59:00Z","criteriaDigest":"d1","confirmedById":${id(by)},
        "wordingRecorded":true,"criteriaMaterial":[{},{}],"startedWith":${if (start) "{}" else "null"},
        "criteria":[{"key":"a","ordinal":1,"text":"A","since":"EDITED"},{"key":"b","ordinal":2,"text":"B"}]}""")
    private fun started(by: String?, how: String, count: Int?) =
        ProjectStarted.parse(json("""{"by":"$how","projectId":"p","projectTitle":"P","criteriaCount":$count,"confirmedById":${id(by)}}"""))!!
    private fun merged(by: String?) = json("""{"sourceRef":"refs/heads/work","taskIds":["t"],"merged":{"sha":"abcdef123","automatic":false,"byUserId":${id(by)}}}""")
    private fun decision(by: String?, what: String) = json("""{"decision":"$what","decidedAt":"2026-11-10T07:59:00Z","decidedById":${id(by)}}""")
    private fun change(changedBy: String, more: String = "") = ScheduleChangeRecord.parse(json("""{"id":"c","scheduleId":"s","title":"Nightly","revision":3,
        "changedBy":"$changedBy","createdAt":"2026-11-10T07:59:00Z","before":{"envelope":{"workspaceId":"w","accessLevel":"READ_ONLY","runsPerWeek":1}},
        "after":{"envelope":{"workspaceId":"w","accessLevel":"READ_ONLY","runsPerWeek":9}}$more}"""))!!

    private val kinds = listOf(
        Kind("request answered on this card", "by you", "by %s") { by, reader ->
            OwnerRequests.endedBy(OwnerRequest(id = "r", kind = "PROJECT_REOPEN", state = "DONE", title = "t", createdAt = "2026-11-10T07:58:00Z",
                resolvedByUserId = by), reader) },
        Kind("evidence sent back", "you", "%s") { by, reader -> OrbitTurnCards.sentBackBy(json("""{"by":"OWNER","decidedById":${id(by)}}"""), reader) },
        Kind("run question", "Answered by you.", "Answered by %s.") { by, reader ->
            OrbitTurnCards.runQuestionState(json("""{"answeredBy":"OWNER","decidedById":${id(by)}}"""), now, reader).text },
        Kind("question answered", "Answered by you", "Answered by %s") { by, reader ->
            CoordinatorQuestions.footerLine(question(by, "ANSWERED"), now, ZoneOffset.UTC, reader = reader) },
        Kind("question withdrawn, footer", "Withdrawn by you", "Withdrawn by %s") { by, reader ->
            CoordinatorQuestions.footerLine(question(by, "WITHDRAWN"), now, ZoneOffset.UTC, reader = reader) },
        Kind("question withdrawn", "You withdrew it", "Withdrawn by %s") { by, reader ->
            CoordinatorQuestions.withdrewLine(question(by, "WITHDRAWN"), reader = reader) },
        Kind("question's note", "Your note", "Note from %s") { by, reader -> CoordinatorQuestions.noteLabel(question(by, "ANSWERED"), reader = reader) },
        Kind("question's own words", "Your answer", "Answer from %s") { by, reader ->
            CoordinatorQuestions.ownWordsLabel(question(by, "ANSWERED"), reader = reader) },
        Kind("criteria approved", "✓ Approved by you", "✓ Approved by %s") { by, reader ->
            CriteriaReceiptWords(en, reader).line(decision(by, "APPROVE"), now, ZoneOffset.UTC, Locale.US).substringBefore(" at ") },
        Kind("criteria refused", "✓ Refused by you", "✓ Refused by %s") { by, reader ->
            CriteriaReceiptWords(en, reader).line(decision(by, "REJECT"), now, ZoneOffset.UTC, Locale.US).substringBefore(" at ") },
        Kind("start receipt", "You started the project on 2 criteria", "Project started by %s on 2 criteria") { by, reader ->
            StartReceiptWords(en, reader).line(confirmation(by, start = true)) },
        Kind("confirmation receipt", "You confirmed 2 criteria", "2 criteria confirmed by %s") { by, reader ->
            StartReceiptWords(en, reader).line(confirmation(by, start = false)) },
        Kind("confirmation stamp", "by you at 7:59\u202FAM", "by %s at 7:59\u202FAM") { by, reader ->
            StartReceiptWords(en, reader).stamp(confirmation(by, start = true), now, ZoneOffset.UTC, Locale.US) },
        Kind("confirmation's kept words",
            "These are the words you confirmed. Criterion 1 has changed since; Orbit asks about the criteria standing now on its own card.",
            "These are the words %s confirmed. Criterion 1 has changed since; Orbit asks about the criteria standing now on its own card.") { by, reader ->
            StartReceiptWords(en, reader).fold(confirmation(by, start = true))?.note },
        Kind("project started", "Started by you", "Started by %s") { by, reader -> ProjectStartedWords(en, reader).startedBy(started(by, "CONFIRMATION", null)) },
        Kind("project started on criteria", "Started by you, confirming 2 criteria", "Started by %s, confirming 2 criteria") { by, reader ->
            ProjectStartedWords(en, reader).startedBy(started(by, "CONFIRMATION", 2)) },
        Kind("project switched on", "Switched on by you", "Switched on by %s") { by, reader ->
            ProjectStartedWords(en, reader).startedBy(started(by, "SWITCH", null)) },
        Kind("merge", "abcdef1 · merge of work · by you", "abcdef1 · merge of work · by %s") { by, reader ->
            PromotionWords(en, reader).mergedLine(merged(by), now) },
        Kind("merge on the timeline", "abcdef1 · 1 task · by you", "abcdef1 · 1 task · by %s") { by, reader ->
            PromotionWords(en, reader).timelineDetail(merged(by)) },
        Kind("task confirmed", "Confirmed done by you · 7:59", "Confirmed done by %s · 7:59") { by, reader ->
            OwnerReviewWords(en, reader).receiptLine(decision(by, "CONFIRM"), "7:59") },
        Kind("task sent back", "Asked for more by you · 7:59", "Asked for more by %s · 7:59") { by, reader ->
            OwnerReviewWords(en, reader).receiptLine(decision(by, "SEND_BACK"), "7:59") },
        Kind("task confirmed, then a problem", "You confirmed", "Confirmed by %s") { by, reader ->
            OwnerReviewWords(en, reader).confirmedHeading(decision(by, "CONFIRM")) },
        Kind("problems after the confirmation", "1 problem found after you confirmed", "1 problem found after %s confirmed") { by, reader ->
            OwnerReviewWords(en, reader).bar(json("""{"state":"REVIEWED","problems":{"problems":[{"text":"p"}]}}"""), OwnerReview.Place.RECEIPT,
                decision(by, "CONFIRM")) { it }.lines.first().text },
        Kind("answers on the receipt", "Your answers", "Answers from %s") { by, reader -> OwnerReviewWords(en, reader).answersHeading(decision(by, "CONFIRM")) },
        Kind("answers told to the reviewer", "Your answers, sent to this reviewer", "Answers from %s, sent to this reviewer") { by, reader ->
            OwnerReviewWords(en, reader).answersSentToReviewer(decision(by, "CONFIRM")) },
        Kind("answer nobody was shown", "Not shown to you — the recommended answer was recorded.",
            "Not shown to %s — the recommended answer was recorded.") { by, reader -> OwnerReviewWords(en, reader).answerNotShown(decision(by, "CONFIRM")) },
        Kind("landing declined", "You declined this landing", "Landing declined by %s") { by, reader ->
            LandingOwnerReviewWords(en).declinedBy(ProjectLandingCandidate(decidedById = by), reader) },
        Kind("schedule change allowed", "You allowed", "Allowed by %s") { by, reader ->
            val record = change("SESSION", ""","allowedByUserId":${id(by)}""")
            ScheduleDisplay.historyWho(record.changedBy, record.before, record.after, en, record.allowedByUserId, reader).text },
    )

    @Test fun onlyWhoeverDecidedReadsYou() {
        for (kind in kinds) {
            assertEquals(kind.name, kind.you, kind.read("mei", reader("mei")))
            assertEquals("${kind.name}: an owner", kind.member.format("Mei"), kind.read("mei", reader("ana")))
            assertEquals("${kind.name}: the responsible person", kind.member.format("Mei"), kind.read("mei", reader("lee")))
            assertEquals("${kind.name}: before the members are read", kind.member.format("another member"), kind.read("mei", reader("ana", null)))
            assertEquals("${kind.name}: who has left", kind.member.format("a former member"), kind.read("gone", reader("ana")))
            for (by in listOf("mei", null)) if (by != null || kind !== kinds[0])
                assertEquals("${kind.name}: a personal account", kind.you, kind.read(by, null))
            // A request with nobody on it was closed by the session that asked; any other record of an older server says a member did.
            assertEquals("${kind.name}: nobody recorded", if (kind === kinds[0]) "by the session that asked" else kind.member.format("a member"),
                kind.read(null, reader("mei")))
        }
    }

    /** These records keep nobody, so a team says a member did it, whoever reads. */
    @Test fun aRecordThatKeepsNobodySaysAMember() {
        val condition = ConditionView(id = "c", text = "x", command = "true", compare = ConditionCompare("EXIT_ZERO", null))
        val byHand = change("USER")
        val reads = listOf<Triple<String, String, (Reader?) -> String>>(
            Triple("Read-only. Approved by you on Nov 17.", "Read-only. Approved by a member on Nov 17.") { ConditionDisplay.checksBlock(condition, "UTC", en, it).approved },
            Triple("Removed: you revoked it", "Removed: a member revoked it") {
                OwnerRequests.grantLine(OwnerRequestSecretGrant("REMOVED", endReason = "REVOKED"), "mini", now, reader = it).orEmpty() },
            Triple("Your answer", "Answer from a member") { QuestionRecords.typedAnswerLabel(en, it) },
            Triple("You", "A member") { ScheduleDisplay.historyWho(byHand.changedBy, byHand.before, byHand.after, en, null, it).text },
            Triple("by you", "by a member") { ScheduleDisplay.changeLineText("Nightly", 3, "USER", null,
                json("""{"state":"ENDED","endedReason":"USER"}"""), l10n = en, reader = it).substringAfterLast(" · ") },
        )
        for ((you, member, read) in reads) {
            assertEquals(you, read(null))
            for (who in listOf("mei", "ana")) assertEquals(member, read(reader(who)))
        }
    }

    @Test fun theMembersWordsAreChineseForAChineseReader() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        assertEquals(listOf(null, "Mei", "一位成员", "另一位成员", "一位已离开的成员"), listOf(reader("mei").decidedBy("mei", zh), reader("ana").decidedBy("mei", zh),
            reader("ana").decidedBy(null, zh), reader("ana", null).decidedBy("mei", zh), reader("ana").decidedBy("gone", zh)))
    }

    /** What this window just sent is the reader's own, before the read brings the record back. */
    @Test fun anAnswerSentFromHereIsTheReaders() {
        val sent = CoordinatorQuestions.answeredHere(json("""{"id":"q","question":"Which?"}"""), null, "This one", null, now, readerId = "mei")
        assertEquals("Your answer", CoordinatorQuestions.ownWordsLabel(sent, reader = reader("mei")))
        assertEquals("Answer from Mei", CoordinatorQuestions.ownWordsLabel(sent, reader = reader("ana")))
    }
}
