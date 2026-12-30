package io.orbitd.android.teams

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.teams.AccountMember
import io.orbitd.android.core.teams.AccountMembers
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.core.teams.TeamAccounts.Reader
import io.orbitd.android.projects.DoneFollowUpsWords
import io.orbitd.android.projects.ProjectDoneWords
import io.orbitd.android.projects.ProjectPage
import io.orbitd.android.tasks.TaskActivityItem
import io.orbitd.android.tasks.TaskDetailLogic
import io.orbitd.android.tasks.activityText
import io.orbitd.android.tasks.evidenceDecidedLine
import io.orbitd.android.tasks.evidenceMeta
import io.orbitd.android.wiki.*
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Test

/** The records the app words itself (core's own are `core.teams.DecidedByTest`): "you" is only ever the person who decided, and the
 * responsible person who did not decide reads what any other member reads. */
class DecidedByTest {
    private val members = AccountMembers(listOf(AccountMember("mei", AccountRole.MEMBER, name = "Mei"),
        AccountMember("lee", AccountRole.MEMBER, name = "Lee"), AccountMember("ana", AccountRole.OWNER, name = "Ana")))
    private fun reader(id: String, known: AccountMembers? = members) = Reader(id, "Acme", known)
    private val en = OrbitL10n(UiLanguage.EN)
    private val utc = ZoneOffset.UTC
    private val at = "2026-10-01T01:40:00Z"
    private fun json(text: String): JsonObject = Wire.json.parseToJsonElement(text).jsonObject
    private fun id(id: String?) = id?.let { "\"$it\"" } ?: "null"

    /** One record decided by whoever [read] is given: what it says to them ([you]) and to another member ([member], naming them "%s"). */
    private class Kind(val name: String, val you: String, val member: String, val read: (String?, Reader?) -> String?)

    private fun project(by: String?) = json("""{"id":"p","title":"P","status":"DONE","responsibleId":"lee","doneBy":"OWNER","doneById":${id(by)},"doneAt":"$at"}""")
    private fun criterion(by: String?, state: String) = json("""{"satisfied":${state == "CONFIRMED"},"completion":"CONFIRMATION","satisfiedBy":"CONFIRMATION",
        "confirmation":{"state":"$state","current":{"confirmerKind":"OWNER","decidedById":${id(by)},"revision":1,"at":"$at"}}}""")
    private fun evidence(by: String?, what: String) =
        json("""{"revision":"2","decision":{"decision":"$what","decidedByType":"USER","decidedById":${id(by)},"decidedAt":"$at"}}""")
    private fun task(name: String, accepted: Boolean, by: String?) = TaskActivityItem.EvidenceDecided(name, accepted, true, at, by)
    private fun edit(by: String?, op: String, decision: String?) = WikiTimelineItem("o", op = op, decision = decision, origin = "owner", authorUserId = by)

    private val kinds = listOf(
        Kind("project done, receipt", "You recorded this project done · Oct 1, 01:40", "Project recorded done by %s · Oct 1, 01:40") { by, reader ->
            ProjectDoneWords(en, reader).receiptLine(project(by), null, utc) },
        Kind("project done, details", "P · recorded by you · 0 gaps accepted · Oct 1", "P · recorded by %s · 0 gaps accepted · Oct 1") { by, reader ->
            ProjectDoneWords(en, reader).receiptMeta(project(by), null, utc) },
        Kind("project done, its page", "recorded by you · 0 gaps accepted", "recorded by %s · 0 gaps accepted") { by, reader ->
            ProjectDoneWords(en, reader).provenance(project(by)) },
        Kind("project done, settled", "recorded by you", "recorded by %s") { by, reader -> ProjectDoneWords(en, reader).settledBadge("OWNER", by) },
        Kind("project done by Orbit, from the criteria confirmed", "From the criteria you confirmed on Oct 1.", "From the criteria %s confirmed on Oct 1.") { by, reader ->
            ProjectDoneWords(en, reader).derivedLine(at, utc, by)?.removeSuffix(" " + ProjectDoneWords(en).derivedReopenHint) },
        Kind("done card, criteria confirmed", "criteria confirmed by you on Oct 1", "criteria confirmed by %s on Oct 1") { by, reader ->
            ProjectDoneWords(en, reader).orbitCheckedLine(null, at, 0, 0, utc, by).let { Regex("criteria confirmed by .* on Oct 1").find(it)?.value } },
        Kind("not yet", "You said not yet", "Answered “not yet” by %s") { by, reader ->
            ProjectDoneWords(en, reader).declineHeading(json("""{"decidedByUserId":${id(by)}}""")) },
        Kind("criterion moved out", "by you · Oct 1", "by %s · Oct 1") { by, reader -> DoneFollowUpsWords(en, reader).let { words ->
            words.movedBy(at, by) { ProjectDoneWords(en).date(it, utc) } } },
        Kind("criterion on the done card", "by you", "by %s") { by, reader ->
            DoneFollowUpsWords(en, reader).rowState(criterion(by, "CONFIRMED"), "main").text.substringAfterLast(" · ") },
        Kind("criterion's confirmation", "Confirmed by you · Oct 1", "Confirmed by %s · Oct 1") { by, reader ->
            DoneFollowUpsWords(en, reader).confirmationLine(json("""{"confirmerKind":"OWNER","decidedById":${id(by)},"at":"$at"}"""), utc) },
        Kind("criterion on the criteria card", "Met · confirmed by you", "Met · confirmed by %s") { by, reader ->
            DoneFollowUpsWords(en, reader).confirmationWork(criterion(by, "CONFIRMED"), Instant.parse(at), utc).sentence },
        Kind("landing job retried", "Generation 2 · retried by you", "Generation 2 · retried by %s") { by, reader ->
            ProjectPage.landingJobLines(json("""{"inFlightJobs":[{"jobId":"j","kind":"LAND_TASK","state":"QUEUED","generation":2,"queuedAt":"$at",
                "retriedBy":"OWNER","retryRequestedByUserId":${id(by)}}]}"""), Instant.parse(at), Instant.parse(at), false, utc, reader = reader)
                .single().detail?.substringBefore(" at ") },
        Kind("blocker resolved", "Resolved by you — fixed", "Resolved by %s — fixed") { by, reader ->
            ProjectPage.blockerResolution(json("""{"id":"b","kind":"K","resolvedBy":"USER","resolutionNote":"fixed","resolvedByUserId":${id(by)}}"""), utc, reader = reader) },
        Kind("evidence accepted", "Evidence r2 · accepted by you · then", "Evidence r2 · accepted by %s · then") { by, reader ->
            TaskDetailLogic.evidenceMeta(evidence(by, "CONFIRM"), { "then" }, reader = reader) },
        Kind("evidence sent back", "Evidence r2 · sent back by you · then", "Evidence r2 · sent back by %s · then") { by, reader ->
            TaskDetailLogic.evidenceMeta(evidence(by, "SEND_BACK"), { "then" }, reader = reader) },
        Kind("evidence row", "by you · then", "by %s · then") { by, reader ->
            TaskDetailLogic.evidenceDecidedLine(evidence(by, "CONFIRM"), { "then" }, reader = reader) },
        Kind("activity, accepted", "Evidence r2 accepted by you", "Evidence r2 accepted by %s") { by, reader ->
            TaskDetailLogic.activityText(task("2", true, by), reader = reader)?.replace(Regex("</?0>"), "") },
        Kind("activity, sent back", "Evidence r2 sent back by you", "Evidence r2 sent back by %s") { by, reader ->
            TaskDetailLogic.activityText(task("2", false, by), reader = reader)?.replace(Regex("</?0>"), "") },
        Kind("wiki, accepted", "Confirmed by you", "Confirmed by %s") { by, reader -> WikiLogic.changeVerb(edit(by, "add", "accepted"), en, reader) },
        Kind("wiki, edited", "Edited by you", "Edited by %s") { by, reader -> WikiLogic.changeVerb(edit(by, "add", "edited"), en, reader) },
        Kind("wiki, added", "Added by you", "Added by %s") { by, reader -> WikiLogic.changeVerb(edit(by, "add", null), en, reader) },
        Kind("wiki, amended", "Amended by you", "Amended by %s") { by, reader -> WikiLogic.changeVerb(edit(by, "amend", null), en, reader) },
        Kind("wiki entry's history", "Confirmed by you", "Confirmed by %s") { by, reader ->
            historyWord(WikiRevision("r", authorKind = "owner", authorUserId = by), en, reader) },
        Kind("wiki plan", "Confirmed Oct 1 by you", "Confirmed Oct 1 by %s") { by, reader -> WikiPlanLogic.meta(
            WikiPlanLogic.fromVersion(WikiPlanVersion("v", version = 1, status = "confirmed", confirmedAt = at, confirmedByUserId = by)), null, null, utc, en, reader).first() },
        Kind("wiki plan's versions", "confirmed by you", "confirmed by %s") { by, reader -> WikiPlanLogic.versionRows(
            listOf(WikiPlanVersionSummary("v", 1, "confirmed", confirmedAt = at, confirmedByUserId = by)), utc, en, reader).single().note.substringAfterLast(" · ") },
    )

    @Test fun onlyWhoeverDecidedReadsYou() {
        for (kind in kinds) {
            assertEquals(kind.name, kind.you, kind.read("mei", reader("mei")))
            assertEquals("${kind.name}: an owner", kind.member.format("Mei"), kind.read("mei", reader("ana")))
            assertEquals("${kind.name}: the responsible person", kind.member.format("Mei"), kind.read("mei", reader("lee")))
            assertEquals("${kind.name}: before the members are read", kind.member.format("another member"), kind.read("mei", reader("ana", null)))
            assertEquals("${kind.name}: who has left", kind.member.format("a former member"), kind.read("gone", reader("ana")))
            assertEquals("${kind.name}: nobody recorded", kind.member.format("a member"), kind.read(null, reader("mei")))
            for (by in listOf("mei", null)) assertEquals("${kind.name}: a personal account", kind.you, kind.read(by, null))
        }
    }

    /** "Who confirmed the earlier wording" opens its sentence, so the words for a member nobody can name start with a capital. */
    @Test fun aStaleConfirmationOpensWithWhoGaveIt() {
        fun note(by: String?, reader: Reader?) =
            DoneFollowUpsWords(en, reader).confirmationWork(criterion(by, "STALE"), Instant.parse(at), utc).note?.substringBefore(" confirmed")
        assertEquals(listOf("You", "Mei", "A member", "Another member", "You"),
            listOf(note("mei", reader("mei")), note("mei", reader("lee")), note(null, reader("mei")), note("mei", reader("ana", null)), note("mei", null)))
    }

    /** These records keep nobody, so a team says a member did it, whoever reads. */
    @Test fun aWikiRecordThatKeepsNobodySaysAMember() {
        val rejected = WikiDocViaEntry("e", title = "E", status = "rejected")
        val doc = WikiDoc(slug = "d", title = "D", written = true, entries = listOf(rejected))
        val sentence = WikiDocSentence("S.", "withdrawn", withdrawn = WikiDocSentence.Withdrawn("rejected", "e", at = at))
        for (who in listOf(null, "mei", "ana")) {
            val reader = who?.let { reader(it) }
            assertEquals(if (who == null) "Rejected by you" else "Rejected by a member", WikiDocLogic.viaEntryStatus(rejected, en, reader))
            val why = WikiDocLogic.markNote(sentence, WikiDocSection("s", 1, "S"), doc, utc, en, reader)!!.text
            assertEquals(why, who != null, "which a member rejected" in why)
            assertEquals(why, who == null, "which you rejected" in why)
        }
    }

    /** What was accepted is the reader's own only where they recorded it, a press here before the read brings it back included. */
    @Test fun whatWasAcceptedIsYoursOnlyWhereYouRecordedIt() {
        fun see(reader: Reader?, record: JsonObject? = null) = ProjectDoneWords(en, reader).seeWhatAccepted(project("mei"), record)
        assertEquals(listOf("See what you accepted", "See what was accepted", "See what you accepted", "See what you accepted"),
            listOf(see(reader("mei")), see(reader("lee")), see(null), see(reader("lee"), json("""{"doneBy":"OWNER","doneAt":"$at"}"""))))
    }
}
