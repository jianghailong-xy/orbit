package io.orbitd.android.wiki

import io.orbitd.android.i18n.LocalOrbitL10n

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.formatNumber
import io.orbitd.android.core.i18n.generated.Wiki
import java.time.ZoneId

internal val wikiEnL10n = OrbitL10n(UiLanguage.EN)

// Every sentence the Wiki pages say, backed by shared catalog keys (`src/shared/locales/*/wiki.json`)
// matching Web and Apple OrbitKit. One place for the words, with `l10n: OrbitL10n = wikiEnL10n` so
// Compose UI passes `LocalOrbitL10n.current` while existing English-default call sites keep working.

internal object WikiCopy {
    fun title(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.title)
    val title: String get() = title(wikiEnL10n)
    fun searchPlaceholder(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.searchPlaceholder)
    val searchPlaceholder: String get() = searchPlaceholder(wikiEnL10n)
    fun reviewTitle(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reviewTitle)
    val reviewTitle: String get() = reviewTitle(wikiEnL10n)
    fun proposalsToReview(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.proposalsToReview, mapOf("count" to count))
    fun proposalsFrom(count: Int, sessions: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(
        Wiki.proposalsFrom,
        mapOf(
            "proposals" to l10n.t(Wiki.proposalCount, mapOf("count" to count)),
            "sessions" to l10n.t(Wiki.sessionCount, mapOf("count" to sessions)),
        ),
    )
    fun oldest(`when`: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.oldest, mapOf("when" to `when`))

    fun activity(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.activity)
    val activity: String get() = activity(wikiEnL10n)
    fun waitingOnYou(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.waitingOnYou, mapOf("count" to count))
    fun newSinceLastLooked(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.newSinceLastLooked, mapOf("count" to count))
    fun spaceWaiting(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.spaceWaiting, mapOf("count" to count))
    fun manageSpaces(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.manageSpaces)
    val manageSpaces: String get() = manageSpaces(wikiEnL10n)
    fun documentCount(count: Int, l10n: OrbitL10n = wikiEnL10n) =
        l10n.t(Wiki.documentCount, mapOf("count" to count, "formatted" to WikiArticleCopy.count(count, l10n)))
    fun noDocuments(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noDocuments)
    val noDocuments: String get() = noDocuments(wikiEnL10n)

    fun principles(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.principles)
    val principles: String get() = principles(wikiEnL10n)
    fun allPrinciples(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.allPrinciples, mapOf("count" to count))
    fun recentDecisions(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.recentDecisions)
    val recentDecisions: String get() = recentDecisions(wikiEnL10n)
    fun recentlyChanged(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.recentlyChanged)
    val recentlyChanged: String get() = recentlyChanged(wikiEnL10n)
    fun agentsUsed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.agentsUsed)
    val agentsUsed: String get() = agentsUsed(wikiEnL10n)
    fun agentsUsedHint(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.agentsUsedHint)
    val agentsUsedHint: String get() = agentsUsedHint(wikiEnL10n)

    fun entryNoun(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.entryNoun, mapOf("count" to count))
    fun anchorsVerified(ref: String, ago: String, l10n: OrbitL10n = wikiEnL10n) =
        if (ago.isEmpty()) l10n.t(Wiki.anchorsVerified, mapOf("ref" to ref))
        else l10n.t(Wiki.anchorsVerifiedAgo, mapOf("ref" to ref, "ago" to ago))

    fun noSpaces(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noSpaces)
    val noSpaces: String get() = noSpaces(wikiEnL10n)
    fun disabledNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.disabledNote)
    val disabledNote: String get() = disabledNote(wikiEnL10n)
    fun spacePickerHint(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.spacePickerHint)
    val spacePickerHint: String get() = spacePickerHint(wikiEnL10n)
    fun sessionsReceived(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.sessionsReceived)
    val sessionsReceived: String get() = sessionsReceived(wikiEnL10n)
    fun searches(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.searches)
    val searches: String get() = searches(wikiEnL10n)
    fun noLongerPushed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noLongerPushed)
    val noLongerPushed: String get() = noLongerPushed(wikiEnL10n)

    fun details(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.sectionDetails)
    val details: String get() = details(wikiEnL10n)
    fun sources(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.sectionSources)
    val sources: String get() = sources(wikiEnL10n)
    fun anchors(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.sectionAnchors)
    val anchors: String get() = anchors(wikiEnL10n)
    fun whereUsed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.sectionUsed)
    val whereUsed: String get() = whereUsed(wikiEnL10n)
    fun history(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.sectionHistory)
    val history: String get() = history(wikiEnL10n)
    fun anchorsNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.anchorsNote)
    val anchorsNote: String get() = anchorsNote(wikiEnL10n)
    fun anchorDeferred(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.anchorDeferred)
    val anchorDeferred: String get() = anchorDeferred(wikiEnL10n)
    fun pushedTo(sessions: Int, fetched: Int, l10n: OrbitL10n = wikiEnL10n) =
        l10n.t(Wiki.pushedTo, mapOf("count" to sessions, "fetched" to fetched))
    fun noUseYet(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noUseYet)
    val noUseYet: String get() = noUseYet(wikiEnL10n)

    fun edit(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.actionEdit)
    val edit: String get() = edit(wikiEnL10n)
    fun supersede(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.actionSupersede)
    val supersede: String get() = supersede(wikiEnL10n)
    fun retire(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.actionRetire)
    val retire: String get() = retire(wikiEnL10n)
    fun copyLink(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.actionCopyLink)
    val copyLink: String get() = copyLink(wikiEnL10n)
    fun linkCopied(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.linkCopied)
    val linkCopied: String get() = linkCopied(wikiEnL10n)
    fun pinned(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.pinned)
    val pinned: String get() = pinned(wikiEnL10n)

    fun editNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.editNote)
    val editNote: String get() = editNote(wikiEnL10n)
    fun supersedeNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.supersedeNote)
    val supersedeNote: String get() = supersedeNote(wikiEnL10n)
    fun retireNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.retireNote)
    val retireNote: String get() = retireNote(wikiEnL10n)
    fun titlePlaceholder(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.titlePlaceholder)
    val titlePlaceholder: String get() = titlePlaceholder(wikiEnL10n)
    fun summaryPlaceholder(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.summaryPlaceholder)
    val summaryPlaceholder: String get() = summaryPlaceholder(wikiEnL10n)
    fun reasonPlaceholder(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reasonPlaceholder)
    val reasonPlaceholder: String get() = reasonPlaceholder(wikiEnL10n)
    fun save(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.save)
    val save: String get() = save(wikiEnL10n)
    fun supersedeConfirm(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.supersedeConfirm)
    val supersedeConfirm: String get() = supersedeConfirm(wikiEnL10n)
    fun retireConfirm(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.retireConfirm)
    val retireConfirm: String get() = retireConfirm(wikiEnL10n)
    fun saved(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.saved)
    val saved: String get() = saved(wikiEnL10n)
    fun settingsSaved(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.settingsSaved)
    val settingsSaved: String get() = settingsSaved(wikiEnL10n)
    fun superseded(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.superseded)
    val superseded: String get() = superseded(wikiEnL10n)
    fun retired(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.retired)
    val retired: String get() = retired(wikiEnL10n)

    fun entrySaveFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.entrySaveFailed)
    val entrySaveFailed: String get() = entrySaveFailed(wikiEnL10n)
    fun entrySupersedeFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.entrySupersedeFailed)
    val entrySupersedeFailed: String get() = entrySupersedeFailed(wikiEnL10n)
    fun entryRetireFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.entryRetireFailed)
    val entryRetireFailed: String get() = entryRetireFailed(wikiEnL10n)
    fun entryConfirmFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.entryConfirmFailed)
    val entryConfirmFailed: String get() = entryConfirmFailed(wikiEnL10n)
    fun entryRejectFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.entryRejectFailed)
    val entryRejectFailed: String get() = entryRejectFailed(wikiEnL10n)
    fun settingsSaveFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.settingsSaveFailed)
    val settingsSaveFailed: String get() = settingsSaveFailed(wikiEnL10n)
    fun runRevertFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runRevertFailed)
    val runRevertFailed: String get() = runRevertFailed(wikiEnL10n)
    fun planDraftFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planDraftFailed)
    val planDraftFailed: String get() = planDraftFailed(wikiEnL10n)
    fun planRedraftFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planRedraftWriteFailed)
    val planRedraftFailed: String get() = planRedraftFailed(wikiEnL10n)
    fun planConfirmFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planConfirmFailed)
    val planConfirmFailed: String get() = planConfirmFailed(wikiEnL10n)
    fun changeAcceptFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.changeAcceptFailed)
    val changeAcceptFailed: String get() = changeAcceptFailed(wikiEnL10n)
    fun changeEditFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.changeEditFailed)
    val changeEditFailed: String get() = changeEditFailed(wikiEnL10n)
    fun changeRejectFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.changeRejectFailed)
    val changeRejectFailed: String get() = changeRejectFailed(wikiEnL10n)

    fun conflictRefused(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.decideConflict)
    val conflictRefused: String get() = conflictRefused(wikiEnL10n)
    fun inactiveRefused(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.decideInactive)
    val inactiveRefused: String get() = inactiveRefused(wikiEnL10n)
    fun withdrawnRefused(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.decideWithdrawn)
    val withdrawnRefused: String get() = withdrawnRefused(wikiEnL10n)
    fun landed(done: String, subject: String?) = if (subject.isNullOrBlank()) done else "$done — $subject"
    fun refusedFor(subject: String?, why: String) = if (subject.isNullOrBlank()) why else "$subject: $why"
    fun dismiss(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.dismiss)
    val dismiss: String get() = dismiss(wikiEnL10n)
    fun spaceUnavailable(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.spaceUnavailable)
    val spaceUnavailable: String get() = spaceUnavailable(wikiEnL10n)
    fun spaceUnavailableNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.spaceUnavailableNote)
    val spaceUnavailableNote: String get() = spaceUnavailableNote(wikiEnL10n)
    // Server-stored owner audit rationales stay English.
    fun editedRationale(title: String) = "the owner edited “$title”"
    fun replacedRationale(title: String) = "the owner replaced “$title”"
    fun retiredRationale(title: String) = "the owner retired “$title”"

    fun noSources(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noSources)
    val noSources: String get() = noSources(wikiEnL10n)
    fun noAnchors(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noAnchors)
    val noAnchors: String get() = noAnchors(wikiEnL10n)
    fun noHistory(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noRevisions)
    val noHistory: String get() = noHistory(wikiEnL10n)
    fun pushedAtStart(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.pushedAtStart)
    val pushedAtStart: String get() = pushedAtStart(wikiEnL10n)
    fun pushedBadge(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.pushedBadge)
    val pushedBadge: String get() = pushedBadge(wikiEnL10n)
    fun fetchedBadge(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.fetchedBadge)
    val fetchedBadge: String get() = fetchedBadge(wikiEnL10n)
    fun quoteVerified(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.quoteVerified)
    val quoteVerified: String get() = quoteVerified(wikiEnL10n)
    fun quoteUnverified(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.quoteUnverified)
    val quoteUnverified: String get() = quoteUnverified(wikiEnL10n)

    fun historyProposedBy(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.historyProposedBy)
    val historyProposedBy: String get() = historyProposedBy(wikiEnL10n)
    /** [name] is the member of a team who confirmed, where that is not the reader. */
    fun historyConfirmedBy(l10n: OrbitL10n = wikiEnL10n, name: String? = null) =
        if (name != null) l10n.t(Wiki.historyConfirmedByMember, mapOf("name" to name)) else l10n.t(Wiki.historyConfirmedBy)
    val historyConfirmedBy: String get() = historyConfirmedBy(wikiEnL10n)
    fun historyMaintenance(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.historyMaintenance)
    val historyMaintenance: String get() = historyMaintenance(wikiEnL10n)
    fun historySystem(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.historySystem)
    val historySystem: String get() = historySystem(wikiEnL10n)
    fun revision(number: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.revision, mapOf("number" to number))
    fun compareWith(number: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.compareWith, mapOf("number" to number))

    fun proposedBy(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.proposedBy)
    val proposedBy: String get() = proposedBy(wikiEnL10n)
    fun entryWord(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.entryWord)
    val entryWord: String get() = entryWord(wikiEnL10n)
    fun reasonLabel(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reasonLabel)
    val reasonLabel: String get() = reasonLabel(wikiEnL10n)
    fun evidenceLabel(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.evidenceLabel)
    val evidenceLabel: String get() = evidenceLabel(wikiEnL10n)
    fun afterLabel(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.afterLabel)
    val afterLabel: String get() = afterLabel(wikiEnL10n)
    fun decidedAccepted(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.decidedAccepted)
    val decidedAccepted: String get() = decidedAccepted(wikiEnL10n)
    fun decidedEdited(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.decidedEdited)
    val decidedEdited: String get() = decidedEdited(wikiEnL10n)
    fun rejected(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.decidedRejected)
    val rejected: String get() = rejected(wikiEnL10n)
    fun decidedKept(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.decidedKept)
    val decidedKept: String get() = decidedKept(wikiEnL10n)
    fun decidedAmended(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.decidedAmended)
    val decidedAmended: String get() = decidedAmended(wikiEnL10n)
    fun decideFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.decideFailed)
    val decideFailed: String get() = decideFailed(wikiEnL10n)
    fun accept(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reviewAccept)
    val accept: String get() = accept(wikiEnL10n)
    fun reviewEdit(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reviewEdit)
    val reviewEdit: String get() = reviewEdit(wikiEnL10n)
    fun reject(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reviewReject)
    val reject: String get() = reject(wikiEnL10n)
    fun keep(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reviewKeep)
    val keep: String get() = keep(wikiEnL10n)
    fun reviewRetire(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reviewRetire)
    val reviewRetire: String get() = reviewRetire(wikiEnL10n)
    fun acceptNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.acceptNote)
    val acceptNote: String get() = acceptNote(wikiEnL10n)
    fun webDerivedNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.webDerivedNote)
    val webDerivedNote: String get() = webDerivedNote(wikiEnL10n)
    fun spotCheckLabel(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.spotCheckLabel)
    val spotCheckLabel: String get() = spotCheckLabel(wikiEnL10n)
    fun spotCheckNote(op: String?, l10n: OrbitL10n = wikiEnL10n): String =
        if (op == "amend") l10n.t(Wiki.spotCheckNoteAmend) else l10n.t(Wiki.spotCheckNoteAdd)
    fun rejectReasonFoot(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.rejectReasonFoot)
    val rejectReasonFoot: String get() = rejectReasonFoot(wikiEnL10n)
    fun similarNone(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.similarNone)
    val similarNone: String get() = similarNone(wikiEnL10n)
    fun similarEntries(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.similarEntries)
    val similarEntries: String get() = similarEntries(wikiEnL10n)
    fun afterRetire(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.afterRetire)
    val afterRetire: String get() = afterRetire(wikiEnL10n)
    fun webDerived(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.webDerived)
    val webDerived: String get() = webDerived(wikiEnL10n)
    fun webDerivedWarning(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.webDerivedWarning)
    val webDerivedWarning: String get() = webDerivedWarning(wikiEnL10n)
    fun autoAccept(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.autoAccept)
    val autoAccept: String get() = autoAccept(wikiEnL10n)
    fun autoAcceptHint(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.autoAcceptHint)
    val autoAcceptHint: String get() = autoAcceptHint(wikiEnL10n)
    fun reinforce(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reinforce)
    val reinforce: String get() = reinforce(wikiEnL10n)
    fun reinforceNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reinforceNote)
    val reinforceNote: String get() = reinforceNote(wikiEnL10n)
    fun challenge(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.challenge)
    val challenge: String get() = challenge(wikiEnL10n)
    fun challengeNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.challengeNote)
    val challengeNote: String get() = challengeNote(wikiEnL10n)
    fun alwaysAsks(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.alwaysAsks)
    val alwaysAsks: String get() = alwaysAsks(wikiEnL10n)
    fun alwaysAsksNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.alwaysAsksNote)
    val alwaysAsksNote: String get() = alwaysAsksNote(wikiEnL10n)
    fun alwaysAsksNoteAutomatic(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.alwaysAsksNoteAutomatic)
    val alwaysAsksNoteAutomatic: String get() = alwaysAsksNoteAutomatic(wikiEnL10n)
    fun alwaysAsksNote(mode: String, l10n: OrbitL10n = wikiEnL10n): String =
        if (mode == "automatic") alwaysAsksNoteAutomatic(l10n) else alwaysAsksNote(l10n)

    fun previous(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.previous)
    val previous: String get() = previous(wikiEnL10n)
    fun next(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.next)
    val next: String get() = next(wikiEnL10n)
    fun ofCount(at: Int, total: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.ofCount, mapOf("at" to at, "total" to total))

    fun tabAll(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.tabAll)
    val tabAll: String get() = tabAll(wikiEnL10n)
    fun tabAdd(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.tabAdd)
    val tabAdd: String get() = tabAdd(wikiEnL10n)
    fun tabAmend(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.tabAmend)
    val tabAmend: String get() = tabAmend(wikiEnL10n)
    fun tabRetire(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.tabRetire)
    val tabRetire: String get() = tabRetire(wikiEnL10n)

    fun noReview(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noReview)
    val noReview: String get() = noReview(wikiEnL10n)
    fun noChanges(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noChanges)
    val noChanges: String get() = noChanges(wikiEnL10n)
    fun noDecisions(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noDecisions)
    val noDecisions: String get() = noDecisions(wikiEnL10n)
    fun noAgentsYet(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noAgentsYet)
    val noAgentsYet: String get() = noAgentsYet(wikiEnL10n)
    fun noEntrySelected(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noEntrySelected)
    val noEntrySelected: String get() = noEntrySelected(wikiEnL10n)

    fun trustLabel(trust: String?, l10n: OrbitL10n = wikiEnL10n) = when (trust) {
        "owner" -> l10n.t(Wiki.trustOwner); "confirmed" -> l10n.t(Wiki.trustConfirmed)
        "auto" -> l10n.t(Wiki.trustAuto); "unreviewed" -> l10n.t(Wiki.trustUnreviewed)
        "proposed" -> l10n.t(Wiki.trustProposed); "external" -> l10n.t(Wiki.trustExternal); else -> ""
    }
    fun kindLabel(kind: String?, l10n: OrbitL10n = wikiEnL10n) = when (kind) {
        "principle" -> l10n.t(Wiki.kindPrinciple); "convention" -> l10n.t(Wiki.kindConvention)
        "decision" -> l10n.t(Wiki.kindDecision); "pitfall" -> l10n.t(Wiki.kindPitfall)
        "recipe" -> l10n.t(Wiki.kindRecipe); "concept" -> l10n.t(Wiki.kindConcept)
        "assumption" -> l10n.t(Wiki.kindAssumption); else -> ""
    }
    fun opLabel(op: String?, l10n: OrbitL10n = wikiEnL10n) = when (op) {
        "add" -> l10n.t(Wiki.opAdd); "amend" -> l10n.t(Wiki.opAmend)
        "supersede" -> l10n.t(Wiki.opSupersede); "retire" -> l10n.t(Wiki.opRetire)
        "reinforce" -> l10n.t(Wiki.opReinforce); "challenge" -> l10n.t(Wiki.opChallenge); else -> ""
    }
    fun statusLabel(status: String?, l10n: OrbitL10n = wikiEnL10n) = when (status) {
        "active" -> l10n.t(Wiki.statusActive); "proposed" -> l10n.t(Wiki.statusProposed)
        "superseded" -> l10n.t(Wiki.statusSuperseded); "retired" -> l10n.t(Wiki.statusRetired)
        "rejected" -> l10n.t(Wiki.statusRejected); else -> ""
    }
    val rejectReasons = listOf("not_true", "not_useful", "duplicate", "too_specific")
    fun rejectReasonLabel(reason: String, l10n: OrbitL10n = wikiEnL10n) = when (reason) {
        "not_true" -> l10n.t(Wiki.rejectNotTrue); "not_useful" -> l10n.t(Wiki.rejectNotUseful)
        "duplicate" -> l10n.t(Wiki.rejectDuplicate); "too_specific" -> l10n.t(Wiki.rejectTooSpecific); else -> reason
    }
}

internal object WikiModeCopy {
    fun settings(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.settings)
    val settings: String get() = settings(wikiEnL10n)
    fun settingsTitle(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.settingsTitle)
    val settingsTitle: String get() = settingsTitle(wikiEnL10n)
    fun reviewMode(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reviewMode)
    val reviewMode: String get() = reviewMode(wikiEnL10n)
    fun reviewModeHint(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reviewModeHint)
    val reviewModeHint: String get() = reviewModeHint(wikiEnL10n)
    fun reviewModeLead(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reviewModeLead)
    val reviewModeLead: String get() = reviewModeLead(wikiEnL10n)
    fun modeDefault(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.modeDefault)
    val modeDefault: String get() = modeDefault(wikiEnL10n)
    fun workspaces(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.workspaces)
    val workspaces: String get() = workspaces(wikiEnL10n)
    fun workspacesLead(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.workspacesLead)
    val workspacesLead: String get() = workspacesLead(wikiEnL10n)
    fun workspaceLeftOut(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.workspaceLeftOut)
    val workspaceLeftOut: String get() = workspaceLeftOut(wikiEnL10n)
    fun workspacesJoin(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.workspacesJoin)
    val workspacesJoin: String get() = workspacesJoin(wikiEnL10n)
    fun workspacesJoinNoRepository(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.workspacesJoinNoRepository)
    val workspacesJoinNoRepository: String get() = workspacesJoinNoRepository(wikiEnL10n)
    fun workspacesEmpty(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.workspacesEmpty)
    val workspacesEmpty: String get() = workspacesEmpty(wikiEnL10n)
    fun addWorkspace(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.addWorkspace)
    val addWorkspace: String get() = addWorkspace(wikiEnL10n)
    fun addWorkspaceGroup(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.addWorkspaceGroup)
    val addWorkspaceGroup: String get() = addWorkspaceGroup(wikiEnL10n)

    fun dangerZone(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.dangerZone)
    val dangerZone: String get() = dangerZone(wikiEnL10n)
    fun trashTitle(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashTitle)
    val trashTitle: String get() = trashTitle(wikiEnL10n)
    fun trashNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashNote)
    val trashNote: String get() = trashNote(wikiEnL10n)
    fun trashOpen(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashOpen)
    val trashOpen: String get() = trashOpen(wikiEnL10n)
    fun trashConfirm(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashConfirm)
    val trashConfirm: String get() = trashConfirm(wikiEnL10n)
    fun trashLeaves(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashLeaves)
    val trashLeaves: String get() = trashLeaves(wikiEnL10n)
    fun trashKept(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashKept)
    val trashKept: String get() = trashKept(wikiEnL10n)
    fun trashFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashFailed)
    val trashFailed: String get() = trashFailed(wikiEnL10n)
    fun trashQuestion(name: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashQuestion, mapOf("name" to name))
    fun movedToTrash(name: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.movedToTrash, mapOf("name" to name))
    fun trashComesBack(repository: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashComesBack, mapOf("repository" to repository))
    fun trashBody(entries: Int?, documents: Int, l10n: OrbitL10n = wikiEnL10n): String {
        val hasDocs = documents > 0
        val docs = if (hasDocs) WikiCopy.documentCount(documents, l10n) else ""
        if (entries == null) {
            return if (hasDocs) l10n.t(Wiki.trashBodyUnknownEntriesAndDocs, mapOf("docs" to docs))
            else l10n.t(Wiki.trashBodyUnknownEntries)
        }
        if (entries > 0) {
            if (hasDocs) {
                return l10n.t(Wiki.trashBodyEntriesAndDocs, mapOf(
                    "entries" to WikiArticleCopy.entryCount(entries, l10n),
                    "docs" to docs,
                ))
            }
            return l10n.t(Wiki.trashBodyEntries, mapOf("count" to entries, "formatted" to WikiArticleCopy.count(entries, l10n)))
        }
        if (hasDocs) {
            return l10n.t(Wiki.trashBodyDocs, mapOf("count" to documents, "formatted" to WikiArticleCopy.count(documents, l10n)))
        }
        return l10n.t(Wiki.trashBodyEmpty)
    }
    fun trashMessage(entries: Int?, documents: Int, repository: String?, l10n: OrbitL10n = wikiEnL10n) =
        listOfNotNull(trashLeaves(l10n), trashBody(entries, documents, l10n), repository?.let { trashComesBack(it, l10n) }, trashKept(l10n)).joinToString("\n\n")
    fun openTrash(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashOpenTrash)
    val openTrash: String get() = openTrash(wikiEnL10n)
    fun trashHoldsWhenEmpty(wikis: Int, l10n: OrbitL10n = wikiEnL10n) =
        l10n.t(Wiki.trashHoldsWhenEmpty, mapOf("count" to wikis, "formatted" to WikiArticleCopy.count(wikis, l10n)))
    fun trashRowCount(wikis: Int, l10n: OrbitL10n = wikiEnL10n) =
        l10n.t(Wiki.trashRowCount, mapOf("count" to wikis, "formatted" to WikiArticleCopy.count(wikis, l10n)))
    fun trash(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashPageTitle)
    val trash: String get() = trash(wikiEnL10n)
    fun trashLead(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashPageLead)
    val trashLead: String get() = trashLead(wikiEnL10n)
    fun trashEmpty(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashPageEmpty)
    val trashEmpty: String get() = trashEmpty(wikiEnL10n)
    fun restore(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashRestore)
    val restore: String get() = restore(wikiEnL10n)
    fun deletePermanently(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashDeletePermanently)
    val deletePermanently: String get() = deletePermanently(wikiEnL10n)
    fun restored(name: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.restored, mapOf("name" to name))
    fun restoreFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.restoreFailed)
    val restoreFailed: String get() = restoreFailed(wikiEnL10n)
    fun trashRowLine(deletedAt: String?, purgeAt: String?, entries: Int, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n): String {
        fun day(iso: String?) = iso?.let { WikiModeLogic.monthDayYear(it, zone, l10n) }.orEmpty()
        return l10n.t(Wiki.trashRowLine, mapOf(
            "deleted" to day(deletedAt),
            "entries" to WikiArticleCopy.entryCount(entries, l10n),
            "purge" to day(purgeAt),
        ))
    }
    fun purgeQuestion(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashPurgeQuestion)
    val purgeQuestion: String get() = purgeQuestion(wikiEnL10n)
    fun purgeConfirm(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.trashPurgeConfirm)
    val purgeConfirm: String get() = purgeConfirm(wikiEnL10n)
    fun purgeFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.purgeFailed)
    val purgeFailed: String get() = purgeFailed(wikiEnL10n)
    fun purgeBody(entries: Int, l10n: OrbitL10n = wikiEnL10n): String {
        if (entries == 0) return l10n.t(Wiki.trashPurgeBodyEmpty)
        return l10n.t(Wiki.trashPurgeBodyEntries, mapOf("count" to entries, "formatted" to WikiArticleCopy.count(entries, l10n)))
    }
    fun modeLabel(mode: String?, l10n: OrbitL10n = wikiEnL10n) = when (mode) {
        "manual" -> l10n.t(Wiki.modeManual); "tiered" -> l10n.t(Wiki.modeTiered); "automatic" -> l10n.t(Wiki.modeAutomatic); else -> ""
    }
    fun modeNote(mode: String?, l10n: OrbitL10n = wikiEnL10n) = when (mode) {
        "manual" -> l10n.t(Wiki.modeNoteManual); "tiered" -> l10n.t(Wiki.modeNoteTiered); "automatic" -> l10n.t(Wiki.modeNoteAutomatic); else -> ""
    }
    fun floorsLead(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.floorsLead)
    val floorsLead: String get() = floorsLead(wikiEnL10n)
    fun floorsNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.floorsNote)
    val floorsNote: String get() = floorsNote(wikiEnL10n)
    fun maintenance(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.maintenance)
    val maintenance: String get() = maintenance(wikiEnL10n)
    fun maintenanceName(l10n: OrbitL10n = wikiEnL10n) = WikiCopy.historyMaintenance(l10n)
    val maintenanceName: String get() = maintenanceName(wikiEnL10n)
    fun off(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.off)
    val off: String get() = off(wikiEnL10n)
    fun on(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.on)
    val on: String get() = on(wikiEnL10n)
    fun setUp(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.setUp)
    val setUp: String get() = setUp(wikiEnL10n)
    fun setUpTitle(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.setUpTitle)
    val setUpTitle: String get() = setUpTitle(wikiEnL10n)
    fun status(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.status)
    val status: String get() = status(wikiEnL10n)
    fun dailyLimit(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.dailyLimit)
    val dailyLimit: String get() = dailyLimit(wikiEnL10n)
    fun runsADayUnit(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runsADayUnit)
    val runsADayUnit: String get() = runsADayUnit(wikiEnL10n)
    fun dailyLimitNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.dailyLimitNote)
    val dailyLimitNote: String get() = dailyLimitNote(wikiEnL10n)
    fun lookback(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.lookback)
    val lookback: String get() = lookback(wikiEnL10n)
    fun lookbackNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.lookbackNote)
    val lookbackNote: String get() = lookbackNote(wikiEnL10n)
    fun lookbackNow(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.lookbackNow)
    val lookbackNow: String get() = lookbackNow(wikiEnL10n)
    fun lookbackAll(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.lookbackAll)
    val lookbackAll: String get() = lookbackAll(wikiEnL10n)
    fun lookbackUnit(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.lookbackUnit)
    val lookbackUnit: String get() = lookbackUnit(wikiEnL10n)
    fun cancel(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.cancel)
    val cancel: String get() = cancel(wikiEnL10n)
    fun turnOn(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.turnOn)
    val turnOn: String get() = turnOn(wikiEnL10n)
    fun turnOff(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.turnOff)
    val turnOff: String get() = turnOff(wikiEnL10n)
    fun maintenanceEdit(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.actionEdit)
    val maintenanceEdit: String get() = maintenanceEdit(wikiEnL10n)
    fun save(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.save)
    val save: String get() = save(wikiEnL10n)
    fun noWorkspace(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noWorkspace)
    val noWorkspace: String get() = noWorkspace(wikiEnL10n)
    fun runsADay(runs: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runsADay, mapOf("count" to runs))
    fun lookbackLabel(days: Int?, l10n: OrbitL10n = wikiEnL10n) = when {
        days == null -> lookbackAll(l10n)
        days == 0 -> lookbackNow(l10n)
        else -> l10n.t(Wiki.lookbackDays, mapOf("count" to days))
    }

    fun repoFrom(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.repoFrom)
    val repoFrom: String get() = repoFrom(wikiEnL10n)
    fun repoFromNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.repoFromNote)
    val repoFromNote: String get() = repoFromNote(wikiEnL10n)
    fun model(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.model)
    val model: String get() = model(wikiEnL10n)
    fun modelNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.modelNote)
    val modelNote: String get() = modelNote(wikiEnL10n)
    fun maintenanceNoteServer(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.maintenanceNoteServer)
    val maintenanceNoteServer: String get() = maintenanceNoteServer(wikiEnL10n)
    fun privacyNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.privacyNote)
    val privacyNote: String get() = privacyNote(wikiEnL10n)

    fun confirm(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.confirm)
    val confirm: String get() = confirm(wikiEnL10n)
    fun confirmed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.confirmed)
    val confirmed: String get() = confirmed(wikiEnL10n)
    fun rejected(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.decidedRejected)
    val rejected: String get() = rejected(wikiEnL10n)
    fun rejectOnRecord(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.rejectOnRecord)
    val rejectOnRecord: String get() = rejectOnRecord(wikiEnL10n)
    fun notSentUnreviewed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.notSentUnreviewed)
    val notSentUnreviewed: String get() = notSentUnreviewed(wikiEnL10n)
    fun bannerAuto(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.bannerAuto)
    val bannerAuto: String get() = bannerAuto(wikiEnL10n)
    fun bannerUnreviewed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.bannerUnreviewed)
    val bannerUnreviewed: String get() = bannerUnreviewed(wikiEnL10n)
    fun bannerWebDerived(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.bannerWebDerived)
    val bannerWebDerived: String get() = bannerWebDerived(wikiEnL10n)
    fun cappedAtUnreviewed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.cappedAtUnreviewed)
    val cappedAtUnreviewed: String get() = cappedAtUnreviewed(wikiEnL10n)
    fun verdictWord(verdict: String?, l10n: OrbitL10n = wikiEnL10n) = when (verdict) {
        "supported" -> l10n.t(Wiki.verdictSupported); "partial" -> l10n.t(Wiki.verdictPartial)
        "unsupported" -> l10n.t(Wiki.verdictUnsupported); "duplicate" -> l10n.t(Wiki.verdictDuplicate); else -> ""
    }

    fun run(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runWord)
    val run: String get() = run(wikiEnL10n)
    fun viewRun(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.viewRun)
    val viewRun: String get() = viewRun(wikiEnL10n)
    fun revertRun(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.revertRun)
    val revertRun: String get() = revertRun(wikiEnL10n)
    fun revertRunConfirm(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.revertRunConfirm)
    val revertRunConfirm: String get() = revertRunConfirm(wikiEnL10n)
    fun revertTitle(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.revertTitle)
    val revertTitle: String get() = revertTitle(wikiEnL10n)
    fun revertKeeps(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.revertKeeps)
    val revertKeeps: String get() = revertKeeps(wikiEnL10n)
    fun reverted(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reverted)
    val reverted: String get() = reverted(wikiEnL10n)
    fun openSession(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.openSession)
    val openSession: String get() = openSession(wikiEnL10n)
    fun runAdded(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runAdded)
    val runAdded: String get() = runAdded(wikiEnL10n)
    fun runAmended(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runAmended)
    val runAmended: String get() = runAmended(wikiEnL10n)
    fun runReinforced(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runReinforced)
    val runReinforced: String get() = runReinforced(wikiEnL10n)
    fun showMore(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.showMore, mapOf("count" to count))
    fun showLess(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.showLess)
    val showLess: String get() = showLess(wikiEnL10n)
    fun originWord(origin: String?, l10n: OrbitL10n = wikiEnL10n) = when (origin) {
        "maintenance" -> WikiCopy.historyMaintenance(l10n); "import" -> l10n.t(Wiki.originImport)
        "agent" -> l10n.t(Wiki.originAgent); "watch" -> l10n.t(Wiki.originWatch); "owner" -> l10n.t(Wiki.originOwner)
        else -> ""
    }
    fun runKicker(origin: String?, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runKicker, mapOf("origin" to originWord(origin, l10n)))
    fun appliedChanges(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.appliedChanges, mapOf("count" to count))
    fun rejectedByCheck(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.rejectedByCheck, mapOf("count" to count))
    fun toReview(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.toReviewCount, mapOf("count" to count))

    fun reconfirm(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reconfirm)
    val reconfirm: String get() = reconfirm(wikiEnL10n)
    fun amend(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.amend)
    val amend: String get() = amend(wikiEnL10n)
    fun amendAnswer(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.amendAnswer)
    val amendAnswer: String get() = amendAnswer(wikiEnL10n)
    fun retire(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.retire)
    val retire: String get() = retire(wikiEnL10n)
    fun retireAnswer(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.retireAnswer)
    val retireAnswer: String get() = retireAnswer(wikiEnL10n)
    fun afterKeep(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.challengeAfterKeep)
    val afterKeep: String get() = afterKeep(wikiEnL10n)
    fun afterAmend(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.challengeAfterAmend)
    val afterAmend: String get() = afterAmend(wikiEnL10n)
    fun afterRetire(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.challengeAfterRetire)
    val afterRetire: String get() = afterRetire(wikiEnL10n)
    fun challengeWaits(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.challengeWaits)
    val challengeWaits: String get() = challengeWaits(wikiEnL10n)
    fun challenged(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.challenged)
    val challenged: String get() = challenged(wikiEnL10n)
    fun amendNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.amendNote)
    val amendNote: String get() = amendNote(wikiEnL10n)
    fun checkedOnMain(ref: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.checkedOnMain, mapOf("ref" to WikiLogic.shortSha(ref)))
}

internal object WikiHealthCopy {
    fun maintenanceOff(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.maintenanceOff)
    val maintenanceOff: String get() = maintenanceOff(wikiEnL10n)
    fun setUp(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.maintenanceSetUp)
    val setUp: String get() = setUp(wikiEnL10n)
    fun maintenanceOn(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.maintenanceOn)
    val maintenanceOn: String get() = maintenanceOn(wikiEnL10n)
    fun maintenanceBehind(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.maintenanceBehind)
    val maintenanceBehind: String get() = maintenanceBehind(wikiEnL10n)
    fun dailyLimitReached(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.dailyLimitReached)
    val dailyLimitReached: String get() = dailyLimitReached(wikiEnL10n)
    fun reviewQueueFull(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reviewQueueFull)
    val reviewQueueFull: String get() = reviewQueueFull(wikiEnL10n)
    fun maintained(ago: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.maintained, mapOf("ago" to ago))
    fun maintainingNow(ago: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.maintainingNow, mapOf("ago" to ago))
    fun toCatchUp(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.toCatchUp, mapOf("count" to WikiArticleCopy.count(count, l10n)))
    fun behindBy(count: Int, lag: String, l10n: OrbitL10n = wikiEnL10n) =
        l10n.t(Wiki.behindBy, mapOf("count" to WikiArticleCopy.count(count, l10n), "lag" to lag))
    fun lastRun(ago: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.lastRun, mapOf("ago" to ago))
    fun lastSuccess(ago: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.lastSuccess, mapOf("ago" to ago))
    fun failed(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.maintenanceFailed, mapOf("count" to count))

    fun reasonWorker(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reasonWorker)
    val reasonWorker: String get() = reasonWorker(wikiEnL10n)
    fun reasonUnconfigured(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reasonUnconfigured)
    val reasonUnconfigured: String get() = reasonUnconfigured(wikiEnL10n)
    fun reasonKeyRefused(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reasonKeyRefused)
    val reasonKeyRefused: String get() = reasonKeyRefused(wikiEnL10n)
    fun reasonUnreachable(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reasonUnreachable)
    val reasonUnreachable: String get() = reasonUnreachable(wikiEnL10n)
    fun reasonRunnerOffline(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reasonRunnerOffline)
    val reasonRunnerOffline: String get() = reasonRunnerOffline(wikiEnL10n)
    fun reasonRunnerUpgrade(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.reasonRunnerUpgrade)
    val reasonRunnerUpgrade: String get() = reasonRunnerUpgrade(wikiEnL10n)

    fun repoFolder(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.repoFolder)
    val repoFolder: String get() = repoFolder(wikiEnL10n)
    fun repoFolderShort(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.repoFolderShort)
    val repoFolderShort: String get() = repoFolderShort(wikiEnL10n)
    fun repoPaused(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.repoPaused)
    val repoPaused: String get() = repoPaused(wikiEnL10n)
    fun repoWrongShort(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.repoWrongShort)
    val repoWrongShort: String get() = repoWrongShort(wikiEnL10n)
    fun repoFix(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.repoFix)
    val repoFix: String get() = repoFix(wikiEnL10n)
    fun repoCommitAnchors(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.repoCommitAnchors)
    val repoCommitAnchors: String get() = repoCommitAnchors(wikiEnL10n)
    fun repoPaused(detail: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.repoPausedDetail, mapOf("detail" to detail))
    fun repoFolderHint(detail: String?, l10n: OrbitL10n = wikiEnL10n) =
        if (detail.isNullOrEmpty()) l10n.t(Wiki.repoFolderHint) else l10n.t(Wiki.repoFolderHintDetail, mapOf("detail" to detail))
    val repoAttentionReasons = listOf("wrong_repository", "root_mismatch", "path_overlap", "fetch_refused")
    fun repoNeedsAttention(reason: String?) = reason in repoAttentionReasons
}

internal object WikiArticleCopy {
    fun contents(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.contents)
    val contents: String get() = contents(wikiEnL10n)
    fun home(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.directoryHome)
    val home: String get() = home(wikiEnL10n)
    fun browse(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.browse)
    val browse: String get() = browse(wikiEnL10n)
    fun azIndex(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.azIndex)
    val azIndex: String get() = azIndex(wikiEnL10n)
    fun other(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.otherTopics)
    val other: String get() = other(wikiEnL10n)
    fun footnotes(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.footnotes)
    val footnotes: String get() = footnotes(wikiEnL10n)
    fun entries(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.articleEntries)
    val entries: String get() = entries(wikiEnL10n)
    fun footnoteGone(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.footnoteGone)
    val footnoteGone: String get() = footnoteGone(wikiEnL10n)
    fun openEntry(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.actionOpen)
    val openEntry: String get() = openEntry(wikiEnL10n)
    fun topicOverview(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.topicOverview)
    val topicOverview: String get() = topicOverview(wikiEnL10n)
    fun noArticleYet(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noArticleYet)
    val noArticleYet: String get() = noArticleYet(wikiEnL10n)
    fun noArticles(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noArticles)
    val noArticles: String get() = noArticles(wikiEnL10n)
    fun noTopicEntries(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.topicMissing)
    val noTopicEntries: String get() = noTopicEntries(wikiEnL10n)
    fun groupPrinciples(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.groupPrinciples)
    val groupPrinciples: String get() = groupPrinciples(wikiEnL10n)
    fun groupDecisions(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.groupDecisions)
    val groupDecisions: String get() = groupDecisions(wikiEnL10n)
    fun groupPitfalls(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.groupPitfalls)
    val groupPitfalls: String get() = groupPitfalls(wikiEnL10n)
    fun groupRecipes(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.groupRecipes)
    val groupRecipes: String get() = groupRecipes(wikiEnL10n)
    fun groupConcepts(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.groupConcepts)
    val groupConcepts: String get() = groupConcepts(wikiEnL10n)
    fun notePrinciples(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.groupNotePrinciples)
    val notePrinciples: String get() = notePrinciples(wikiEnL10n)
    fun noteDecisions(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.groupNoteDecisions)
    val noteDecisions: String get() = noteDecisions(wikiEnL10n)
    fun notePitfalls(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.groupNotePitfalls)
    val notePitfalls: String get() = notePitfalls(wikiEnL10n)
    fun noteRecipes(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.groupNoteRecipes)
    val noteRecipes: String get() = noteRecipes(wikiEnL10n)
    fun noteConcepts(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.groupNoteConcepts)
    val noteConcepts: String get() = noteConcepts(wikiEnL10n)
    fun showMore(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.showMore, mapOf("count" to count))
    fun showLess(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.showLess)
    val showLess: String get() = showLess(wikiEnL10n)

    /** A count formatted for `l10n.language` (e.g. `11,689`). */
    fun count(value: Int, l10n: OrbitL10n = wikiEnL10n): String = l10n.formatNumber(value)
    fun entriesCited(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.entriesCited, mapOf("count" to count))
    fun entriesHint(n: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.articleEntriesHint, mapOf("count" to count(n, l10n)))
    fun articleCount(n: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.articleCount, mapOf("count" to n, "formatted" to count(n, l10n)))
    fun entryCount(n: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.entryCount, mapOf("count" to n, "formatted" to count(n, l10n)))
    fun topicCount(n: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.topicCount, mapOf("count" to n, "formatted" to count(n, l10n)))
    fun sourcesLine(sources: Int, sessions: Int, l10n: OrbitL10n = wikiEnL10n): String {
        val parts = mutableListOf(l10n.t(Wiki.sourceCount, mapOf("count" to sources)))
        if (sessions > 0) parts += l10n.t(Wiki.sessionCount, mapOf("count" to sessions))
        return parts.joinToString(" · ")
    }
    fun noteLabel(n: Int) = "[$n]"
    fun browseSummary(articles: Int, topics: Int, entries: Int, l10n: OrbitL10n = wikiEnL10n) =
        "${articleCount(articles, l10n)} · ${topicCount(topics, l10n)} · ${entryCount(entries, l10n)}"
    fun categorySummary(topics: Int, articles: Int, entries: Int, l10n: OrbitL10n = wikiEnL10n) =
        "${topicCount(topics, l10n)} · ${articleCount(articles, l10n)} · ${entryCount(entries, l10n)}"
    fun browseTopicLine(entries: Int, articles: Int, l10n: OrbitL10n = wikiEnL10n) =
        "${entryCount(entries, l10n)} · ${articleCount(articles, l10n)}"
    fun moreArticles(n: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.moreArticles, mapOf("count" to n))
    fun indexSummary(n: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.indexSummary, mapOf("articles" to articleCount(n, l10n)))
    fun updated(generatedAt: String?, ref: String?, entryCount: Int, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n): String {
        val day = generatedAt?.let { WikiModeLogic.monthDay(it, zone, l10n) } ?: ""
        val by = WikiCopy.historyMaintenance(l10n)
        val entries = entryCount(entryCount, l10n)
        return if (ref != null) l10n.t(Wiki.articleUpdatedAt, mapOf("day" to day, "ref" to WikiLogic.shortSha(ref), "by" to by, "entries" to entries))
        else l10n.t(Wiki.articleUpdated, mapOf("day" to day, "by" to by, "entries" to entries))
    }
}

internal object WikiDocCopy {
    fun plan(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.directoryPlan)
    val plan: String get() = plan(wikiEnL10n)
    fun question(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docQuestion)
    val question: String get() = question(wikiEnL10n)
    fun writtenFor(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docWrittenFor)
    val writtenFor: String get() = writtenFor(wikiEnL10n)
    fun covers(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docCovers)
    val covers: String get() = covers(wikiEnL10n)
    fun notCovered(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docNotCovered)
    val notCovered: String get() = notCovered(wikiEnL10n)
    fun scopeFolded(l10n: OrbitL10n = wikiEnL10n) = "${writtenFor(l10n)} · ${covers(l10n)} · ${notCovered(l10n)}"
    val scopeFolded: String get() = scopeFolded(wikiEnL10n)
    fun noSource(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.markNoSource)
    val noSource: String get() = noSource(wikiEnL10n)
    fun notVerified(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.markNotVerified)
    val notVerified: String get() = notVerified(wikiEnL10n)
    fun withdrawn(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.markWithdrawn)
    val withdrawn: String get() = withdrawn(wikiEnL10n)
    fun rewritePending(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.rewritePending)
    val rewritePending: String get() = rewritePending(wikiEnL10n)
    fun needsReview(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docNeedsReview)
    val needsReview: String get() = needsReview(wikiEnL10n)
    fun nextMarked(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.nextMarked)
    val nextMarked: String get() = nextMarked(wikiEnL10n)
    fun notWritten(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docNotWritten)
    val notWritten: String get() = notWritten(wikiEnL10n)
    fun sectionNotWritten(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docSectionNotWritten)
    val sectionNotWritten: String get() = sectionNotWritten(wikiEnL10n)
    fun diagram(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docDiagram)
    val diagram: String get() = diagram(wikiEnL10n)
    fun footnotes(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.footnotes)
    val footnotes: String get() = footnotes(wikiEnL10n)
    fun viaEntry(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.viaEntry)
    val viaEntry: String get() = viaEntry(wikiEnL10n)
    fun noQuoteGiven(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.noQuoteGiven)
    val noQuoteGiven: String get() = noQuoteGiven(wikiEnL10n)
    fun entries(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.entriesLabel)
    val entries: String get() = entries(wikiEnL10n)
    fun openTheEntry(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.openTheEntry)
    val openTheEntry: String get() = openTheEntry(wikiEnL10n)
    fun notWrittenShort(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docNotWrittenShort)
    val notWrittenShort: String get() = notWrittenShort(wikiEnL10n)
    const val excerptLinesPhone = 6
    const val footnotesShown = 15
    const val groupShownPhone = 3
    const val browseSectionsShownPhone = 6

    fun sectionKind(kind: String?, l10n: OrbitL10n = wikiEnL10n) = when (kind) {
        "overview" -> l10n.t(Wiki.sectionKindOverview); "concepts" -> l10n.t(Wiki.sectionKindConcepts)
        "flow" -> l10n.t(Wiki.sectionKindFlow); "interface" -> l10n.t(Wiki.sectionKindInterface)
        "data" -> l10n.t(Wiki.sectionKindData); "ops" -> l10n.t(Wiki.sectionKindOps)
        "pitfalls" -> l10n.t(Wiki.sectionKindPitfalls); "decisions" -> l10n.t(Wiki.sectionKindDecisions)
        "conventions" -> l10n.t(Wiki.sectionKindConventions); else -> l10n.t(Wiki.sectionKindOther)
    }
    fun footnoteKind(kind: String?, l10n: OrbitL10n = wikiEnL10n) = when (kind) {
        "design_doc" -> l10n.t(Wiki.fnKindDesignDoc); "code" -> l10n.t(Wiki.fnKindCode)
        "contract" -> l10n.t(Wiki.fnKindContract); "turn", "event", "tool_call" -> l10n.t(Wiki.fnKindSession)
        "task" -> l10n.t(Wiki.fnKindTask); "task_comment" -> l10n.t(Wiki.fnKindTaskComment)
        "approval" -> l10n.t(Wiki.fnKindApproval); "owner_decision" -> l10n.t(Wiki.fnKindOwnerDecision)
        "merge_receipt" -> l10n.t(Wiki.fnKindMergeReceipt); "note" -> l10n.t(Wiki.fnKindNote)
        else -> l10n.t(Wiki.fnKindSource)
    }
    fun verdictCard(verdict: String?, l10n: OrbitL10n = wikiEnL10n) = when (verdict) {
        "verified" -> l10n.t(Wiki.verdictCardVerified); "not_found" -> l10n.t(Wiki.verdictCardNotFound)
        "no_quote" -> l10n.t(Wiki.verdictCardNoQuote); else -> l10n.t(Wiki.verdictCardUnresolved)
    }
    fun verdictList(verdict: String?, l10n: OrbitL10n = wikiEnL10n) = when (verdict) {
        "verified" -> l10n.t(Wiki.verdictListVerified); "not_found" -> l10n.t(Wiki.verdictListNotFound)
        "no_quote" -> l10n.t(Wiki.verdictListNoQuote); else -> l10n.t(Wiki.verdictListUnresolved)
    }
    fun moreLines(n: Int, l10n: OrbitL10n = wikiEnL10n) =
        l10n.t(Wiki.moreLines, mapOf("count" to n, "formatted" to WikiArticleCopy.count(n, l10n)))
    fun moreSections(n: Int, l10n: OrbitL10n = wikiEnL10n) =
        l10n.t(Wiki.moreSections, mapOf("count" to n, "formatted" to WikiArticleCopy.count(n, l10n)))
    fun entriesHint(n: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docEntriesHint, mapOf("count" to WikiArticleCopy.count(n, l10n)))
    fun seeFootnote(n: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.seeFootnote, mapOf("n" to n))
    fun noteLabel(n: Int) = "[$n]"
    fun sectionList(numbers: List<Int>, l10n: OrbitL10n = wikiEnL10n): String {
        val marks = numbers.toSet().sorted().map { "§$it" }
        if (marks.size <= 1) return marks.firstOrNull() ?: ""
        return l10n.t(Wiki.listJoinAnd, mapOf("head" to marks.dropLast(1).joinToString(", "), "tail" to marks.last()))
    }
    fun monthDayTime(iso: String?, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n): String? =
        iso?.let { WikiModeLogic.runWhen(it, zone, l10n).ifEmpty { null } }

    fun docsWritten(total: Int, written: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docsWritten, mapOf(
        "docs" to WikiCopy.documentCount(total, l10n),
        "written" to WikiArticleCopy.count(written, l10n),
    ))
    fun notWrittenYet(n: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.notWrittenYet, mapOf("count" to WikiArticleCopy.count(n, l10n)))
    fun docsNotWrittenYet(n: Int, l10n: OrbitL10n = wikiEnL10n) =
        l10n.t(Wiki.docsNotWrittenYet, mapOf("docs" to WikiCopy.documentCount(n, l10n)))
}
