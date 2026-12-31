import Foundation

// The Wiki's words and its derivations, for the native pages — the Swift half of the web's
// `src/web/src/lib/wiki.ts`.
//
// ONE PLACE FOR THE WORDS, because the design's rule is that a word means one thing everywhere
// (`docs/wiki-design.md` §12.1): `Changed` is the anchor's word and never a change's, `Amend` covers an
// amend and a supersede, `Superseded` is a decision's normal ending rather than a failure. Every
// sentence here is a public constant, not a literal inside a view, because `WikiCopyParityTests`
// looks each one up in the web source it was ported from: the two clients share no compiler, so a
// sentence reworded at one end would otherwise simply never appear at the other.
//
// Pure, with no SwiftUI, so it is tested on Linux like the rest of this directory.

/// Every sentence the Wiki pages say. The web's constant each one mirrors is named beside it.
public enum WikiCopy {
    public static func title(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.title) }
    public static var title: String { title(OrbitL10n(.en)) }                                       // WIKI_TITLE
    public static func searchPlaceholder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.searchPlaceholder) }
    public static var searchPlaceholder: String { searchPlaceholder(OrbitL10n(.en)) }               // WIKI_SEARCH_PLACEHOLDER
    public static func reviewTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reviewTitle) }
    public static var reviewTitle: String { reviewTitle(OrbitL10n(.en)) }                           // WIKI_REVIEW_TITLE

    /// The proposals waiting in Review: Activity's first banner (`wikiProposalsToReview`).
    public static func proposalsToReview(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.proposalsToReview, ["count": .number(count)])
    }
    /// The same count under Review's own title (`wikiProposalsFrom`).
    public static func proposalsFrom(_ count: Int, sessions: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.proposalsFrom, [
            "proposals": .text(l10n.t(OrbitL10n.Wiki.proposalCount, ["count": .number(count)])),
            "sessions": .text(l10n.t(OrbitL10n.Wiki.sessionCount, ["count": .number(sessions)])),
        ])
    }
    public static func oldest(_ when: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.oldest, ["when": .text(when)])
    }

    /// The Activity page and the number waiting on the owner (design §12.3.2–§12.3.4, §12.3.7). The
    /// drawer's Wiki row counts every space (`WikiSpaceLogic.waiting`), and Activity's badge counts the
    /// space on screen (`WikiSpaceLogic.waitingIn`), both said as "3 waiting on you".
    public static func activity(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.activity) }
    public static var activity: String { activity(OrbitL10n(.en)) }                                 // WIKI_ACTIVITY
    public static func waitingOnYou(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.waitingOnYou, ["count": .number(count)])
    }
    /// Beside Recently changed: how many of its rows came after the reader last looked.
    public static func newSinceLastLooked(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.newSinceLastLooked, ["count": .number(count)])
    }
    /// After a space's name in the picker, what waits on the owner in it: `wikova · 2 waiting`.
    public static func spaceWaiting(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.spaceWaiting, ["count": .number(count)])
    }
    /// The native picker's words (design §12.3.4, mock 31 ④): the way into Wiki settings under the spaces,
    /// and each space's documents under its repository.
    public static func manageSpaces(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.manageSpaces) }
    public static var manageSpaces: String { manageSpaces(OrbitL10n(.en)) }                         // WIKI_MANAGE_SPACES
    public static func documentCount(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.documentCount, ["count": .number(count), "formatted": .text(WikiArticleCopy.count(count, l10n: l10n))])
    }
    public static func noDocuments(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noDocuments) }
    public static var noDocuments: String { noDocuments(OrbitL10n(.en)) }                           // WIKI_NO_DOCUMENTS

    // The home's one band with a heading, and Activity's three.
    public static func principles(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.principles) }
    public static var principles: String { principles(OrbitL10n(.en)) }                             // WIKI_PRINCIPLES
    /// After the home's first three principles, the way to all of them: `All 6 ›` (`wikiAllPrinciples`).
    public static func allPrinciples(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.allPrinciples, ["count": .number(count)])
    }
    public static func recentDecisions(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.recentDecisions) }
    public static var recentDecisions: String { recentDecisions(OrbitL10n(.en)) }                   // WIKI_RECENT_DECISIONS
    public static func recentlyChanged(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.recentlyChanged) }
    public static var recentlyChanged: String { recentlyChanged(OrbitL10n(.en)) }                   // WIKI_RECENTLY_CHANGED
    public static func agentsUsed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.agentsUsed) }
    public static var agentsUsed: String { agentsUsed(OrbitL10n(.en)) }                             // WIKI_AGENTS_USED
    public static func agentsUsedHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.agentsUsedHint) }
    public static var agentsUsedHint: String { agentsUsedHint(OrbitL10n(.en)) }                     // WIKI_AGENTS_USED_HINT

    /// The status line under the title: what the space holds, and how fresh its anchors are.
    public static func entryNoun(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.entryNoun, ["count": .number(count)])
    }
    public static func anchorsVerified(ref: String, ago: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        ago.isEmpty
            ? l10n.t(OrbitL10n.Wiki.anchorsVerified, ["ref": .text(ref)])
            : l10n.t(OrbitL10n.Wiki.anchorsVerifiedAgo, ["ref": .text(ref), "ago": .text(ago)])
    }

    public static func noSpaces(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noSpaces) }
    public static var noSpaces: String { noSpaces(OrbitL10n(.en)) }
    /// What the Wiki section says to an account the server has not switched the wiki on for.
    public static func disabledNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.disabledNote) }
    public static var disabledNote: String { disabledNote(OrbitL10n(.en)) }                         // WIKI_DISABLED_NOTE
    public static func spacePickerHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.spacePickerHint) }
    public static var spacePickerHint: String { spacePickerHint(OrbitL10n(.en)) }                   // WIKI_SPACE_PICKER_HINT

    /// The two numbers of the usage block.
    public static func sessionsReceived(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.sessionsReceived) }
    public static var sessionsReceived: String { sessionsReceived(OrbitL10n(.en)) }                 // WIKI_SESSIONS_RECEIVED
    public static func searches(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.searches) }
    public static var searches: String { searches(OrbitL10n(.en)) }                                 // WIKI_SEARCHES

    public static func noLongerPushed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noLongerPushed) }
    public static var noLongerPushed: String { noLongerPushed(OrbitL10n(.en)) }                     // WIKI_NO_LONGER_PUSHED

    /// The entry page's sections, in the order both clients draw them.
    public static func details(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.sectionDetails) }
    public static var details: String { details(OrbitL10n(.en)) }                                   // WIKI_SECTION_DETAILS
    public static func sources(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.sectionSources) }
    public static var sources: String { sources(OrbitL10n(.en)) }                                   // WIKI_SECTION_SOURCES
    public static func anchors(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.sectionAnchors) }
    public static var anchors: String { anchors(OrbitL10n(.en)) }                                   // WIKI_SECTION_ANCHORS
    public static func whereUsed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.sectionUsed) }
    public static var whereUsed: String { whereUsed(OrbitL10n(.en)) }                               // WIKI_SECTION_USED
    public static func history(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.sectionHistory) }
    public static var history: String { history(OrbitL10n(.en)) }                                   // WIKI_SECTION_HISTORY
    public static func anchorsNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.anchorsNote) }
    public static var anchorsNote: String { anchorsNote(OrbitL10n(.en)) }
    public static func anchorDeferred(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.anchorDeferred) }
    public static var anchorDeferred: String { anchorDeferred(OrbitL10n(.en)) }                     // WIKI_ANCHOR_DEFERRED
    public static func pushedTo(sessions: Int, fetched: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.pushedTo, ["count": .number(sessions), "fetched": .number(fetched)])
    }
    public static func noUseYet(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noUseYet) }
    public static var noUseYet: String { noUseYet(OrbitL10n(.en)) }                                 // WIKI_NO_USE_YET

    /// The entry page's actions. Retire is the one that takes an entry away from agents.
    public static func edit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.actionEdit) }
    public static var edit: String { edit(OrbitL10n(.en)) }                                         // WIKI_ACTION_EDIT
    public static func supersede(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.actionSupersede) }
    public static var supersede: String { supersede(OrbitL10n(.en)) }                               // WIKI_ACTION_SUPERSEDE
    public static func retire(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.actionRetire) }
    public static var retire: String { retire(OrbitL10n(.en)) }                                     // WIKI_ACTION_RETIRE
    public static func copyLink(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.actionCopyLink) }
    public static var copyLink: String { copyLink(OrbitL10n(.en)) }                                 // WIKI_ACTION_COPY_LINK
    public static func linkCopied(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.linkCopied) }
    public static var linkCopied: String { linkCopied(OrbitL10n(.en)) }                             // WIKI_LINK_COPIED

    /// The entry page's header chips beside the trust and the anchor.
    public static func pinned(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.pinned) }
    public static var pinned: String { pinned(OrbitL10n(.en)) }

    /// The three forms the entry page's actions open (`EntryEditor`), and what each says when done.
    public static func editNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.editNote) }
    public static var editNote: String { editNote(OrbitL10n(.en)) }
    public static func supersedeNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.supersedeNote) }
    public static var supersedeNote: String { supersedeNote(OrbitL10n(.en)) }
    /// Retire…'s dialog, on an entry's page and on a challenge's card: what retiring does, and that it is final
    /// (contract `reviewModes.effect.rule`: no revert or Reject brings a retired lineage back).
    public static func retireNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.retireNote) }
    public static var retireNote: String { retireNote(OrbitL10n(.en)) }                             // WIKI_RETIRE_NOTE
    public static func titlePlaceholder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.titlePlaceholder) }
    public static var titlePlaceholder: String { titlePlaceholder(OrbitL10n(.en)) }
    public static func summaryPlaceholder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.summaryPlaceholder) }
    public static var summaryPlaceholder: String { summaryPlaceholder(OrbitL10n(.en)) }
    public static func reasonPlaceholder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reasonPlaceholder) }
    public static var reasonPlaceholder: String { reasonPlaceholder(OrbitL10n(.en)) }               // WIKI_RETIRE_REASON_PLACEHOLDER
    public static func save(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.save) }
    public static var save: String { save(OrbitL10n(.en)) }
    public static func supersedeConfirm(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.supersedeConfirm) }
    public static var supersedeConfirm: String { supersedeConfirm(OrbitL10n(.en)) }
    public static func retireConfirm(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.retireConfirm) }
    public static var retireConfirm: String { retireConfirm(OrbitL10n(.en)) }
    public static func saved(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.saved) }
    public static var saved: String { saved(OrbitL10n(.en)) }
    /// The space's settings, once written (`WIKI_SETTINGS_SAVED`).
    public static func settingsSaved(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.settingsSaved) }
    public static var settingsSaved: String { settingsSaved(OrbitL10n(.en)) }
    public static func superseded(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.superseded) }
    public static var superseded: String { superseded(OrbitL10n(.en)) }
    public static func retired(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.retired) }
    public static var retired: String { retired(OrbitL10n(.en)) }
    /// Failed writes name the action; the server's reason stays on the line below.
    public static func entrySaveFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.entrySaveFailed) }
    public static var entrySaveFailed: String { entrySaveFailed(OrbitL10n(.en)) }
    public static func entrySupersedeFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.entrySupersedeFailed) }
    public static var entrySupersedeFailed: String { entrySupersedeFailed(OrbitL10n(.en)) }
    public static func entryRetireFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.entryRetireFailed) }
    public static var entryRetireFailed: String { entryRetireFailed(OrbitL10n(.en)) }
    public static func entryConfirmFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.entryConfirmFailed) }
    public static var entryConfirmFailed: String { entryConfirmFailed(OrbitL10n(.en)) }
    public static func entryRejectFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.entryRejectFailed) }
    public static var entryRejectFailed: String { entryRejectFailed(OrbitL10n(.en)) }
    public static func settingsSaveFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.settingsSaveFailed) }
    public static var settingsSaveFailed: String { settingsSaveFailed(OrbitL10n(.en)) }
    public static func runRevertFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runRevertFailed) }
    public static var runRevertFailed: String { runRevertFailed(OrbitL10n(.en)) }
    public static func planDraftFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planDraftFailed) }
    public static var planDraftFailed: String { planDraftFailed(OrbitL10n(.en)) }
    public static func planRedraftFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planRedraftWriteFailed) }
    public static var planRedraftFailed: String { planRedraftFailed(OrbitL10n(.en)) }
    public static func planConfirmFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planConfirmFailed) }
    public static var planConfirmFailed: String { planConfirmFailed(OrbitL10n(.en)) }
    public static func changeAcceptFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.changeAcceptFailed) }
    public static var changeAcceptFailed: String { changeAcceptFailed(OrbitL10n(.en)) }
    public static func changeEditFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.changeEditFailed) }
    public static var changeEditFailed: String { changeEditFailed(OrbitL10n(.en)) }
    public static func changeRejectFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.changeRejectFailed) }
    public static var changeRejectFailed: String { changeRejectFailed(OrbitL10n(.en)) }
    /// The rationale an owner's write is recorded with, in the web's words (server-stored English audit text).
    public static func editedRationale(_ title: String) -> String { "the owner edited “\(title)”" }
    public static func replacedRationale(_ title: String) -> String { "the owner replaced “\(title)”" }
    public static func retiredRationale(_ title: String) -> String { "the owner retired “\(title)”" }

    /// The entry page's empty sections.
    public static func noSources(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noSources) }
    public static var noSources: String { noSources(OrbitL10n(.en)) }
    public static func noAnchors(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noAnchors) }
    public static var noAnchors: String { noAnchors(OrbitL10n(.en)) }
    public static func noHistory(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noRevisions) }
    public static var noHistory: String { noHistory(OrbitL10n(.en)) }
    /// A row of Where it's used: how the session was shown the entry.
    public static func pushedAtStart(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.pushedAtStart) }
    public static var pushedAtStart: String { pushedAtStart(OrbitL10n(.en)) }
    public static func pushedBadge(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.pushedBadge) }
    public static var pushedBadge: String { pushedBadge(OrbitL10n(.en)) }
    public static func fetchedBadge(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.fetchedBadge) }
    public static var fetchedBadge: String { fetchedBadge(OrbitL10n(.en)) }

    /// A source's quote, checked or not.
    public static func quoteVerified(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.quoteVerified) }
    public static var quoteVerified: String { quoteVerified(OrbitL10n(.en)) }                       // WIKI_QUOTE_VERIFIED
    public static func quoteUnverified(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.quoteUnverified) }
    public static var quoteUnverified: String { quoteUnverified(OrbitL10n(.en)) }                   // WIKI_QUOTE_UNVERIFIED

    /// The history feed's words, by who wrote the revision.
    public static func historyProposedBy(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.historyProposedBy) }
    public static var historyProposedBy: String { historyProposedBy(OrbitL10n(.en)) }               // WIKI_HISTORY_PROPOSED_BY
    public static func historyConfirmedBy(_ l10n: OrbitL10n, by name: String? = nil) -> String {
        l10n.decided(OrbitL10n.Wiki.historyConfirmedBy, OrbitL10n.Wiki.historyConfirmedByMember, by: name)
    }
    public static var historyConfirmedBy: String { historyConfirmedBy(OrbitL10n(.en)) }             // WIKI_HISTORY_CONFIRMED_BY
    public static func historyMaintenance(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.historyMaintenance) }
    public static var historyMaintenance: String { historyMaintenance(OrbitL10n(.en)) }             // WIKI_HISTORY_MAINTENANCE
    public static func historySystem(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.historySystem) }
    public static var historySystem: String { historySystem(OrbitL10n(.en)) }                       // WIKI_HISTORY_SYSTEM
    public static func revision(_ number: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.revision, ["number": .number(number)])
    }
    public static func compareWith(_ number: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.compareWith, ["number": .number(number)])
    }

    // Review.
    public static func proposedBy(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.proposedBy) }
    public static var proposedBy: String { proposedBy(OrbitL10n(.en)) }
    /// What a card says when it knows neither the kind nor the title yet (`WIKI_ENTRY_WORD`).
    public static func entryWord(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.entryWord) }
    public static var entryWord: String { entryWord(OrbitL10n(.en)) }
    public static func reasonLabel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reasonLabel) }
    public static var reasonLabel: String { reasonLabel(OrbitL10n(.en)) }
    public static func evidenceLabel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.evidenceLabel) }
    public static var evidenceLabel: String { evidenceLabel(OrbitL10n(.en)) }
    public static func afterLabel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.afterLabel) }
    public static var afterLabel: String { afterLabel(OrbitL10n(.en)) }
    /// What the toast says once a Review answer lands (`WIKI_DECIDED_*`, see `WikiLogic.decidedToast`):
    /// the outcome in the words of the answer and the card it was given on, with the entry's title on
    /// the line under it. A bare "Decided" said neither what was decided nor about what.
    public static func decidedAccepted(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.decidedAccepted) }
    public static var decidedAccepted: String { decidedAccepted(OrbitL10n(.en)) }                   // WIKI_DECIDED_ACCEPTED
    public static func decidedEdited(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.decidedEdited) }
    public static var decidedEdited: String { decidedEdited(OrbitL10n(.en)) }                       // WIKI_DECIDED_EDITED
    public static func rejected(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.decidedRejected) }
    public static var rejected: String { rejected(OrbitL10n(.en)) }                                 // WIKI_DECIDED_REJECTED
    public static func decidedKept(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.decidedKept) }
    public static var decidedKept: String { decidedKept(OrbitL10n(.en)) }                           // WIKI_DECIDED_KEPT
    public static func decidedAmended(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.decidedAmended) }
    public static var decidedAmended: String { decidedAmended(OrbitL10n(.en)) }                     // WIKI_DECIDED_AMENDED
    /// A challenge's question answered: the answer goes back to maintenance, which continues from what it found.
    public static func decidedAnswered(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.decidedAnswered) }
    public static var decidedAnswered: String { decidedAnswered(OrbitL10n(.en)) }                   // WIKI_DECIDED_ANSWERED
    /// A Review answer the server refused: what failed, with its reason under it.
    public static func decideFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.decideFailed) }
    public static var decideFailed: String { decideFailed(OrbitL10n(.en)) }                         // WIKI_DECIDE_FAILED
    /// A Review answer the server recorded without applying it (`WikiLogic.decisionRefusal`): the reason
    /// said under `decideFailed`, never the answer's own word. Android's sentences, word for word.
    public static func conflictRefused(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.decideConflict) }
    public static var conflictRefused: String { conflictRefused(OrbitL10n(.en)) }                   // WIKI_DECIDE_CONFLICT
    public static func inactiveRefused(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.decideInactive) }
    public static var inactiveRefused: String { inactiveRefused(OrbitL10n(.en)) }                   // WIKI_DECIDE_INACTIVE
    public static func withdrawnRefused(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.decideWithdrawn) }
    public static var withdrawnRefused: String { withdrawnRefused(OrbitL10n(.en)) }                 // WIKI_DECIDE_WITHDRAWN
    public static func accept(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reviewAccept) }
    public static var accept: String { accept(OrbitL10n(.en)) }                                     // WIKI_REVIEW_ACCEPT
    public static func reviewEdit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reviewEdit) }
    public static var reviewEdit: String { reviewEdit(OrbitL10n(.en)) }                             // WIKI_REVIEW_EDIT
    public static func reject(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reviewReject) }
    public static var reject: String { reject(OrbitL10n(.en)) }                                     // WIKI_REVIEW_REJECT
    public static func keep(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reviewKeep) }
    public static var keep: String { keep(OrbitL10n(.en)) }                                         // WIKI_REVIEW_KEEP
    public static func reviewRetire(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reviewRetire) }
    public static var reviewRetire: String { reviewRetire(OrbitL10n(.en)) }                         // WIKI_REVIEW_RETIRE
    public static func acceptNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.acceptNote) }
    public static var acceptNote: String { acceptNote(OrbitL10n(.en)) }                             // WIKI_ACCEPT_NOTE
    public static func webDerivedNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.webDerivedNote) }
    public static var webDerivedNote: String { webDerivedNote(OrbitL10n(.en)) }                     // WIKI_WEB_DERIVED_NOTE
    /// A spot check: an add or an amend the review mode already applied, drawn into Review to be checked.
    public static func spotCheckLabel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.spotCheckLabel) }
    public static var spotCheckLabel: String { spotCheckLabel(OrbitL10n(.en)) }                     // WIKI_SPOT_CHECK_LABEL
    /// What each answer does to a spot check (`wikiSpotCheckNote`): Reject takes an add's entry out and puts
    /// an amend's entry back as it was.
    public static func spotCheckNote(_ op: WikiOpKind?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        op == .amend ? l10n.t(OrbitL10n.Wiki.spotCheckNoteAmend) : l10n.t(OrbitL10n.Wiki.spotCheckNoteAdd)
    }
    public static func rejectReasonFoot(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.rejectReasonFoot) }
    public static var rejectReasonFoot: String { rejectReasonFoot(OrbitL10n(.en)) }
    public static func similarNone(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.similarNone) }
    public static var similarNone: String { similarNone(OrbitL10n(.en)) }                           // WIKI_SIMILAR_NONE
    public static func similarEntries(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.similarEntries) }
    public static var similarEntries: String { similarEntries(OrbitL10n(.en)) }                     // WIKI_SIMILAR_ENTRIES
    public static func afterRetire(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.afterRetire) }
    public static var afterRetire: String { afterRetire(OrbitL10n(.en)) }
    public static func webDerived(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.webDerived) }
    public static var webDerived: String { webDerived(OrbitL10n(.en)) }                             // WIKI_WEB_DERIVED
    public static func webDerivedWarning(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.webDerivedWarning) }
    public static var webDerivedWarning: String { webDerivedWarning(OrbitL10n(.en)) }
    public static func autoAccept(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.autoAccept) }
    public static var autoAccept: String { autoAccept(OrbitL10n(.en)) }                             // WIKI_AUTO_ACCEPT
    public static func autoAcceptHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.autoAcceptHint) }
    public static var autoAcceptHint: String { autoAcceptHint(OrbitL10n(.en)) }
    public static func reinforce(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reinforce) }
    public static var reinforce: String { reinforce(OrbitL10n(.en)) }                               // WIKI_REINFORCE
    public static func reinforceNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reinforceNote) }
    public static var reinforceNote: String { reinforceNote(OrbitL10n(.en)) }                       // WIKI_REINFORCE_NOTE
    public static func challenge(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.challenge) }
    public static var challenge: String { challenge(OrbitL10n(.en)) }                               // WIKI_CHALLENGE
    public static func challengeNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.challengeNote) }
    public static var challengeNote: String { challengeNote(OrbitL10n(.en)) }
    public static func alwaysAsks(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.alwaysAsks) }
    public static var alwaysAsks: String { alwaysAsks(OrbitL10n(.en)) }                             // WIKI_ALWAYS_ASKS
    public static func alwaysAsksNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.alwaysAsksNote) }
    public static var alwaysAsksNote: String { alwaysAsksNote(OrbitL10n(.en)) }
    public static func alwaysAsksNoteAutomatic(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.alwaysAsksNoteAutomatic) }
    public static var alwaysAsksNoteAutomatic: String { alwaysAsksNoteAutomatic(OrbitL10n(.en)) }   // WIKI_ALWAYS_ASKS_NOTE_AUTOMATIC
    /// The panel's note for the space's review mode (`wikiAlwaysAsksNote`).
    public static func alwaysAsksNoteIn(_ mode: WikiReviewMode, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        mode == .automatic ? alwaysAsksNoteAutomatic(l10n) : alwaysAsksNote(l10n)
    }

    /// The phone's card pager: one card at a time, with its position and two plain buttons.
    public static func previous(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.previous) }
    public static var previous: String { previous(OrbitL10n(.en)) }                                 // WIKI_PREVIOUS
    public static func next(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.next) }
    public static var next: String { next(OrbitL10n(.en)) }                                         // WIKI_NEXT
    public static func ofCount(_ at: Int, _ total: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.ofCount, ["at": .number(at), "total": .number(total)])
    }

    /// Review's tabs. `Amend` covers an amend and a supersede; `Change` stays the anchor's word.
    public static func tabAll(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.tabAll) }
    public static var tabAll: String { tabAll(OrbitL10n(.en)) }                                     // WIKI_TAB_ALL
    public static func tabAdd(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.tabAdd) }
    public static var tabAdd: String { tabAdd(OrbitL10n(.en)) }                                     // WIKI_TAB_ADD
    public static func tabAmend(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.tabAmend) }
    public static var tabAmend: String { tabAmend(OrbitL10n(.en)) }                                 // WIKI_TAB_AMEND
    public static func tabRetire(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.tabRetire) }
    public static var tabRetire: String { tabRetire(OrbitL10n(.en)) }                               // WIKI_TAB_RETIRE

    /// Empty states. The home's principles have none: with no principle the band is not drawn at all.
    public static func noReview(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noReview) }
    public static var noReview: String { noReview(OrbitL10n(.en)) }                                 // WIKI_NO_REVIEW
    public static func noChanges(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noChanges) }
    public static var noChanges: String { noChanges(OrbitL10n(.en)) }                               // WIKI_NO_CHANGES
    public static func noDecisions(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noDecisions) }
    public static var noDecisions: String { noDecisions(OrbitL10n(.en)) }                           // WIKI_NO_DECISIONS
    public static func noAgentsYet(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noAgentsYet) }
    public static var noAgentsYet: String { noAgentsYet(OrbitL10n(.en)) }                           // WIKI_NO_AGENTS_YET
    public static func noEntrySelected(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noEntrySelected) }
    public static var noEntrySelected: String { noEntrySelected(OrbitL10n(.en)) }                   // WIKI_NO_ENTRY_SELECTED

    /// A trust's word (`WIKI_TRUST_LABELS`).
    public static func trustLabel(_ trust: WikiTrust, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch trust {
        case .owner:      return l10n.t(OrbitL10n.Wiki.trustOwner)
        case .confirmed:  return l10n.t(OrbitL10n.Wiki.trustConfirmed)
        case .auto:       return l10n.t(OrbitL10n.Wiki.trustAuto)
        case .unreviewed: return l10n.t(OrbitL10n.Wiki.trustUnreviewed)
        case .proposed:   return l10n.t(OrbitL10n.Wiki.trustProposed)
        case .external:   return l10n.t(OrbitL10n.Wiki.trustExternal)
        case .unknown:    return ""
        }
    }

    /// A kind's own word (`WIKI_KIND_LABELS`). Empty for a kind this build does not know, which the
    /// callers leave out rather than print a word the server never said.
    public static func kindLabel(_ kind: WikiEntryKind, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch kind {
        case .principle:  return l10n.t(OrbitL10n.Wiki.kindPrinciple)
        case .convention: return l10n.t(OrbitL10n.Wiki.kindConvention)
        case .decision:   return l10n.t(OrbitL10n.Wiki.kindDecision)
        case .pitfall:    return l10n.t(OrbitL10n.Wiki.kindPitfall)
        case .recipe:     return l10n.t(OrbitL10n.Wiki.kindRecipe)
        case .concept:    return l10n.t(OrbitL10n.Wiki.kindConcept)
        case .assumption: return l10n.t(OrbitL10n.Wiki.kindAssumption)
        case .unknown:    return ""
        }
    }

    /// The op words Review's chips are built from (`WIKI_OP_LABELS`).
    public static func opLabel(_ op: WikiOpKind, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch op {
        case .add:       return l10n.t(OrbitL10n.Wiki.opAdd)
        case .amend:     return l10n.t(OrbitL10n.Wiki.opAmend)
        case .supersede: return l10n.t(OrbitL10n.Wiki.opSupersede)
        case .retire:    return l10n.t(OrbitL10n.Wiki.opRetire)
        case .reinforce: return l10n.t(OrbitL10n.Wiki.opReinforce)
        case .challenge: return l10n.t(OrbitL10n.Wiki.opChallenge)
        case .unknown:   return ""
        }
    }

    /// A status word, where an entry's own status is the thing being said (`WIKI_STATUS_LABELS`).
    public static func statusLabel(_ status: WikiEntryStatus, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch status {
        case .active:     return l10n.t(OrbitL10n.Wiki.statusActive)
        case .proposed:   return l10n.t(OrbitL10n.Wiki.statusProposed)
        case .superseded: return l10n.t(OrbitL10n.Wiki.statusSuperseded)
        case .retired:    return l10n.t(OrbitL10n.Wiki.statusRetired)
        case .rejected:   return l10n.t(OrbitL10n.Wiki.statusRejected)
        case .unknown:    return ""
        }
    }

    /// The four rejection reasons' words, in the order Review's menu lists them
    /// (`WIKI_REJECT_REASON_LABELS`, in `@orbit/shared`).
    public static func rejectReasonLabel(_ reason: WikiRejectReason, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch reason {
        case .notTrue:     return l10n.t(OrbitL10n.Wiki.rejectNotTrue)
        case .notUseful:   return l10n.t(OrbitL10n.Wiki.rejectNotUseful)
        case .duplicate:   return l10n.t(OrbitL10n.Wiki.rejectDuplicate)
        case .tooSpecific: return l10n.t(OrbitL10n.Wiki.rejectTooSpecific)
        }
    }
}

// MARK: - marks

/// The tones the Wiki's marks are drawn in (`WikiTone`). What each is as a colour is the view's.
public enum WikiTone: String, Equatable, Sendable {
    case owner, blue, muted, green, amber, red
}

/// An anchor's state as the lists say it: the word, and the tone it carries (`WikiAnchorMark`).
public struct WikiAnchorMark: Equatable, Sendable {
    public let word: String
    public let tone: WikiTone

    public init(word: String, tone: WikiTone) {
        self.word = word
        self.tone = tone
    }
}

/// One labelled row of an entry's Details: a sentence, or the lines of a list (`WikiFieldRow`).
public struct WikiFieldRow: Equatable, Sendable {
    public let label: String
    public let lines: [String]

    public init(label: String, lines: [String]) {
        self.label = label
        self.lines = lines
    }
}

/// One field's before-and-after in a pending amendment: every old line removed, every new one added.
public struct WikiDiffHunk: Equatable, Sendable {
    public struct Line: Equatable, Sendable {
        public enum Sign: String, Sendable { case removed = "-", added = "+" }
        public let sign: Sign
        public let text: String

        public init(sign: Sign, text: String) {
            self.sign = sign
            self.text = text
        }
    }

    public let label: String
    public let lines: [Line]

    public init(label: String, lines: [Line]) {
        self.label = label
        self.lines = lines
    }
}

// MARK: - derivations

public enum WikiLogic {
    // MARK: the home page's bands

    /// The home's bands under its head (the title and the space), top to bottom (design §12.3.1, mocks 30 ③,
    /// 31 ① ③): the line that says what the space holds, the search, the principles — only when there are
    /// any — the documents by category, then Browse by category · A–Z index. The web phone's order:
    /// `WikiPage.tsx`'s head, `WikiHome.tsx` and the phone rules in index.css, which `WikiCopyParityTests`
    /// holds to this, and the order `WikiHomePage` lays its sections out in. Nothing here says how the wiki is
    /// kept: that is Activity's (`ActivityBand`).
    public enum HomeBand: String, CaseIterable, Sendable {
        case state, search, principles, documents, more

        /// The band's heading, for the one that has one.
        public var title: String? { title(OrbitL10n(.en)) }
        public func title(_ l10n: OrbitL10n) -> String? { self == .principles ? WikiCopy.principles(l10n) : nil }
    }

    /// How many principles the home reads: the most one read answers, far above any space's own rules
    /// (`PRINCIPLES_READ`).
    public static let principlesRead = 200
    /// The principles the home lists before `All N ›` (`PRINCIPLES_SHOWN`, mock 31 ③).
    public static let principlesShown = 3

    /// The home's principles, from their own read (`?kind=principle`): every one, of any status, oldest
    /// recorded first — the owner's rules do not reshuffle as the space fills up, and a new one appends to the
    /// bottom; its blue dot says it is new. Never picked out of the newest 200 entries of every kind: a space
    /// holds thousands, and its principles are among the oldest of them.
    public static func principles(_ entries: [WikiEntry]) -> [WikiEntry] {
        entries.filter { $0.kind == .principle }.enumerated().sorted { a, b in
            let at = RelativeTime.parse(a.element.recordedAt ?? "") ?? .distantPast
            let bt = RelativeTime.parse(b.element.recordedAt ?? "") ?? .distantPast
            return at != bt ? at < bt : a.offset < b.offset
        }.map(\.element)
    }

    /// A principle's day at the end of its row: `9/6`, in the reader's zone (`wikiShortDay`).
    public static func shortDay(_ iso: String?, timeZone: TimeZone = .current) -> String? {
        guard let iso, let date = RelativeTime.parse(iso) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = calendar.dateComponents([.month, .day], from: date)
        guard let month = parts.month, let day = parts.day else { return nil }
        return "\(month)/\(day)"
    }

    /// What the home's documents band draws (`WikiHome.tsx`'s branches; design §12.3.1).
    public enum HomeDocuments: Equatable, Sendable {
        /// The first read is out: grey bars in the rows' shape (mock 31 ⑦).
        case loading
        /// The confirmed plan's documents, a category a group (mock 30 ③). `start`: none is written yet, so the
        /// setup card stands above them (mock 41 ⑦).
        case categories([WikiDocLogic.HomeCategory], start: Bool)
        /// Before a plan is confirmed: the topic articles, as the directory groups them, a title a row.
        case topics([WikiArticleLogic.DirectoryGroup])
        /// Neither: the setup card alone (mock 41), which says how the wiki comes to have something to read.
        case start

        /// Whether the home ends on Browse by category · A–Z index: once its first read is in, with
        /// something listed.
        public var listed: Bool {
            switch self {
            case .categories, .topics: return true
            case .loading, .start: return false
            }
        }
    }

    /// The home's documents: the confirmed plan's, by category; before one, the topic articles; else the setup
    /// card, which also stands above a plan's categories while none of them is written (`wikiStartShown`).
    /// `loading` is the first read alone — a read the page already has stays drawn while it is read again.
    public static func homeDocuments(docs: WikiDocsDirectory?, articles: WikiArticleDirectory?, loading: Bool,
                                     seen: Double?, l10n: OrbitL10n = OrbitL10n(.en)) -> HomeDocuments {
        if loading { return .loading }
        if let docs, WikiDocLogic.readsByDocs(docs) {
            return .categories(WikiDocLogic.homeCategories(docs, seen: seen),
                               start: WikiStartLogic.shown(written: docs.docs?.written ?? 0, topics: 0))
        }
        let groups = articles.map { WikiArticleLogic.directoryGroups($0, l10n: l10n) } ?? []
        if groups.contains(where: { !$0.topics.isEmpty }) { return .topics(groups) }
        return .start
    }

    /// The line under the home's head (`WikiHomeState`): what `WikiDocLogic.homeLine` says of the reads the
    /// documents band lists — the topics before a plan — or nil, a grey bar, while the first read is out.
    public static func homeLine(docs: WikiDocsDirectory?, articles: WikiArticleDirectory?, loading: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard !loading else { return nil }
        let topics = (articles.map { WikiArticleLogic.directoryGroups($0, l10n: l10n) } ?? []).reduce(0) { $0 + $1.topics.count }
        return WikiDocLogic.homeLine(WikiDocLogic.readsByDocs(docs) ? docs : nil, articles: topics, l10n: l10n)
    }

    public enum ActivityBand: String, CaseIterable, Sendable {
        /// `runs` is the server's runs (mock 35 ④, P9): drawn only while the server executes the account's wiki
        /// or has run something for the space — the web's `WikiRunsCard`, after Review and Plan.
        case status, reviewBanner, planBanners, runs, recentDecisions, recentlyChanged, agentsUsed

        /// The band's heading, for the four that have one.
        public var title: String? { title(OrbitL10n(.en)) }
        public func title(_ l10n: OrbitL10n) -> String? {
            switch self {
            case .status, .reviewBanner, .planBanners: return nil
            case .runs: return WikiRunsCopy.runs(l10n)
            case .recentDecisions: return WikiCopy.recentDecisions(l10n)
            case .recentlyChanged: return WikiCopy.recentlyChanged(l10n)
            case .agentsUsed:      return WikiCopy.agentsUsed(l10n)
            }
        }
    }

    /// The entry page's sections, in the order both clients draw them (`WikiEntryDrawer.tsx`), and
    /// the order `WikiView` lays them out in.
    public enum EntrySection: String, CaseIterable, Sendable {
        case details, sources, anchors, whereUsed, history

        public var title: String { title(OrbitL10n(.en)) }
        public func title(_ l10n: OrbitL10n) -> String {
            switch self {
            case .details:   return WikiCopy.details(l10n)
            case .sources:   return WikiCopy.sources(l10n)
            case .anchors:   return WikiCopy.anchors(l10n)
            case .whereUsed: return WikiCopy.whereUsed(l10n)
            case .history:   return WikiCopy.history(l10n)
            }
        }
    }

    public static var entrySections: [String] { EntrySection.allCases.map(\.title) }
    public static func entrySections(_ l10n: OrbitL10n) -> [String] { EntrySection.allCases.map { $0.title(l10n) } }

    // MARK: whether the account has the wiki

    /// The refusal every wiki route answers an account the server has not switched the wiki on for —
    /// the apiserver's ORBIT_WIKI (`WIKI_DISABLED`).
    public static let disabledCode = "WIKI_DISABLED"

    /// Whether an error is that answer: a 404 carrying WIKI_DISABLED, which says the wiki is off, not
    /// that a read failed (`isWikiDisabled`).
    public static func isDisabled(_ error: Error) -> Bool {
        guard case APIError.http(let status, _) = error, status == 404 else { return false }
        return APIClient.refusalCode(error) == disabledCode
    }

    /// Whether the wiki's entry points are drawn — the drawer's Wiki row, which is the iPad sidebar's
    /// too (`wikiShown`): once the spaces read has answered anything but WIKI_DISABLED, and when it
    /// failed for any other reason, since a read that failed is not the server saying there is no wiki.
    /// Not while it is on its way, so an account the wiki is off for is never offered a row to press.
    public static func shown(_ spaces: ListLoadState, disabled: Bool) -> Bool {
        spaces.hasLoaded ? !disabled : spaces.lastLoadFailed
    }

    // MARK: marks

    /// A 40-character sha as its short form; any other ref as it is.
    public static func shortSha(_ ref: String) -> String {
        let hex = ref.allSatisfy { ("0"..."9").contains($0) || ("a"..."f").contains($0) }
        return ref.count == 40 && hex ? String(ref.prefix(7)) : ref
    }

    /// What the anchor column says for one entry (`wikiAnchorMark`): the ref a verified anchor was
    /// checked at (`4db4f9f`), or the warning word. Nil for an entry nothing has re-checked yet —
    /// that has not "changed", and dressing it up as a warning would put every new entry in amber.
    public static func anchorMark(state: WikiAnchorState?, checkedRef: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> WikiAnchorMark? {
        switch state {
        case .verified?:
            return WikiAnchorMark(word: checkedRef.map(shortSha) ?? l10n.t(OrbitL10n.Wiki.anchorChecked), tone: .green)
        case .changed?:
            return WikiAnchorMark(word: l10n.t(OrbitL10n.Wiki.anchorChanged), tone: .amber)
        case .missing?:
            return WikiAnchorMark(word: l10n.t(OrbitL10n.Wiki.anchorMissing), tone: .red)
        default:
            return nil
        }
    }

    /// One anchor's own state, in the same words (`wikiAnchorStateOf`). Never nil: an anchor row
    /// always says something, and a new one says `Unchecked`.
    public static func anchorStateMark(_ anchor: WikiAnchor, l10n: OrbitL10n = OrbitL10n(.en)) -> WikiAnchorMark {
        switch anchor.check?.state {
        case .verified?: return WikiAnchorMark(word: anchor.check?.ref.map(shortSha) ?? l10n.t(OrbitL10n.Wiki.anchorChecked), tone: .green)
        case .changed?:  return WikiAnchorMark(word: l10n.t(OrbitL10n.Wiki.anchorChanged), tone: .amber)
        case .missing?:  return WikiAnchorMark(word: l10n.t(OrbitL10n.Wiki.anchorMissing), tone: .red)
        default:         return WikiAnchorMark(word: l10n.t(OrbitL10n.Wiki.anchorUnchecked), tone: .muted)
        }
    }

    /// A code anchor marked deferred and not checked on any tree since (`wikiAnchorDeferred`, contract `anchorRules.deferred`).
    public static func anchorDeferred(_ anchor: WikiAnchor) -> Bool {
        anchor.deferred == true && anchor.check == nil
    }

    /// One anchor's own line (`wikiAnchorLabel`): the path, with its symbol when it has one, or the
    /// commit it names, or the command, or the record.
    public static func anchorLabel(_ anchor: WikiAnchor) -> String {
        if let path = anchor.path {
            return anchor.symbol.map { "\(path) · \($0)" } ?? path
        }
        if let sha = anchor.sha { return shortSha(sha) }
        if let command = anchor.command { return command }
        if let ref = anchor.ref { return ref }
        return "—"
    }

    /// A trust's tone (`WIKI_TRUST_TONE`).
    public static func trustTone(_ trust: WikiTrust) -> WikiTone {
        switch trust {
        case .owner:      return .owner
        case .confirmed:  return .blue
        case .auto:       return .green
        case .unreviewed: return .muted
        case .proposed:   return .muted
        case .external:   return .amber
        case .unknown:    return .muted
        }
    }

    // MARK: an entry's fields

    /// Each phase-1 kind's fields, in `KIND_SPECS`'s own order — the order the Details section draws
    /// them in. Held to the contract's `kinds.<kind>.fields` by `WikiContractTests` and to the shared
    /// registry's order by `WikiCopyParityTests`.
    public static let kindFields: [WikiEntryKind: [String]] = [
        .principle: ["statement", "rationale"],
        .convention: ["rule", "scope", "exceptions"],
        .decision: ["context", "decision", "alternatives", "consequences", "decidedAt"],
        .pitfall: ["trigger", "symptom", "cause", "fix", "detector"],
        .recipe: ["steps", "verify"],
        .concept: ["definition", "boundaries", "notToConfuseWith"],
    ]

    /// The fields inside an object field, in the registry's order.
    public static let nestedFields: [String: [String]] = [
        "trigger": ["paths", "commands", "errorSignature"],
        "verify": ["command", "expectedExit"],
        "alternatives": ["option", "whyRejected"],
    ]

    /// The labels the design writes itself rather than deriving from the key (`FIELD_LABELS`).
    private static let fieldLabelKeys: [String: String] = [
        "whyRejected": OrbitL10n.Wiki.fieldWhyRejected,
        "alternatives": OrbitL10n.Wiki.fieldAlternatives,
        "decidedAt": OrbitL10n.Wiki.fieldDecidedAt,
        "notToConfuseWith": OrbitL10n.Wiki.fieldNotToConfuseWith,
        "expectedExit": OrbitL10n.Wiki.fieldExpectedExit,
        "errorSignature": OrbitL10n.Wiki.fieldErrorSignature,
        "statement": OrbitL10n.Wiki.fieldStatement,
        "rule": OrbitL10n.Wiki.fieldRule,
        "decision": OrbitL10n.Wiki.fieldDecision,
        "symptom": OrbitL10n.Wiki.fieldSymptom,
        "steps": OrbitL10n.Wiki.fieldSteps,
        "definition": OrbitL10n.Wiki.fieldDefinition,
        "rationale": OrbitL10n.Wiki.fieldRationale,
        "cause": OrbitL10n.Wiki.fieldCause,
        "fix": OrbitL10n.Wiki.fieldFix,
        "check": OrbitL10n.Wiki.fieldCheck,
        "summary": OrbitL10n.Wiki.fieldSummary,
        "title": OrbitL10n.Wiki.fieldTitle,
        "context": OrbitL10n.Wiki.fieldContext,
        "consequences": OrbitL10n.Wiki.fieldConsequences,
        "scope": OrbitL10n.Wiki.fieldScope,
        "when": OrbitL10n.Wiki.fieldWhen,
        "example": OrbitL10n.Wiki.fieldExample,
    ]

    /// `errorSignature` → `Error signature`: the key's first letter up, and a space before every
    /// later capital, which is lowered (`labelOf`).
    public static func fieldLabel(_ key: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let catalogKey = fieldLabelKeys[key] { return l10n.t(catalogKey) }
        guard let first = key.first else { return key }
        var out = String(first).uppercased()
        for character in key.dropFirst() {
            if character.isUppercase {
                out += " " + character.lowercased()
            } else {
                out.append(character)
            }
        }
        return out
    }

    /// The order an object's keys arrive in from the server, which is the order the web walks them in
    /// (`Object.entries`): Postgres stores `jsonb` keys shortest first, then bytewise.
    public static func jsonbOrder<S: Sequence>(_ keys: S) -> [String] where S.Element == String {
        keys.sorted { a, b in
            a.utf8.count != b.utf8.count ? a.utf8.count < b.utf8.count : Array(a.utf8).lexicographicallyPrecedes(b.utf8)
        }
    }

    /// The rows the Details section draws for one entry (`wikiFieldRows`): the kind's schema, in the
    /// schema's order, with the values it actually carries. A kind this build has no schema for is
    /// drawn from whatever it carries, in the order it arrives, rather than not at all.
    public static func fieldRows(kind: WikiEntryKind?, fields: JSONValue?, l10n: OrbitL10n = OrbitL10n(.en)) -> [WikiFieldRow] {
        let object: [String: JSONValue]
        if case .object(let values)? = fields { object = values } else { object = [:] }
        let keys = kind.flatMap { kindFields[$0] } ?? jsonbOrder(object.keys)
        return keys.flatMap { rows(key: $0, value: object[$0], l10n: l10n) }
    }

    private static func rows(key: String, value: JSONValue?, l10n: OrbitL10n) -> [WikiFieldRow] {
        let label = fieldLabel(key, l10n: l10n)
        // A decision's alternatives read as the design writes them — the option and why it lost, one
        // line each — rather than as a pair of key–value lines per alternative.
        if key == "alternatives", case .array(let items)? = value {
            let lines = items.compactMap { item -> String? in
                let option = item["option"]?.stringValue
                let why = item["whyRejected"]?.stringValue
                if let option, let why { return "\(option) — \(why)" }
                return option ?? why
            }
            return lines.isEmpty ? [] : [WikiFieldRow(label: label, lines: lines)]
        }
        switch value {
        case nil, .null?:
            return []
        case .string(let text)?:
            return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? [] : [WikiFieldRow(label: label, lines: [text])]
        case .int?, .double?:
            return [WikiFieldRow(label: label, lines: scalarLines(value!, l10n: l10n))]
        case .array?, .object?:
            let lines = scalarLines(value!, parent: key, l10n: l10n)
            return lines.isEmpty ? [] : [WikiFieldRow(label: label, lines: lines)]
        case .bool?:
            return []
        }
    }

    /// Every scalar inside a value, one line each, an object's as `Label: value` (`scalarLines`).
    /// An object's keys go in the registry's order when it has one for them (which is also the order
    /// they arrive in, for every phase-1 kind), and in the order they arrive otherwise.
    private static func scalarLines(_ value: JSONValue, parent: String? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        switch value {
        case .string(let text):
            return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? [] : [text]
        case .int(let number):
            return [String(number)]
        case .double(let number):
            return [number == number.rounded() && abs(number) < 1e15 ? String(Int(number)) : String(number)]
        case .array(let items):
            return items.flatMap { scalarLines($0, parent: parent, l10n: l10n) }
        case .object(let values):
            let known = parent.flatMap { nestedFields[$0] } ?? []
            let keys = known.filter { values[$0] != nil } + jsonbOrder(values.keys.filter { !known.contains($0) })
            return keys.flatMap { key in
                scalarLines(values[key]!, parent: key, l10n: l10n).map { "\(fieldLabel(key, l10n: l10n)): \($0)" }
            }
        case .bool, .null:
            return []
        }
    }

    /// What an amendment would change, as the red and green lines Review draws (`wikiChangesDiff`):
    /// every line of the old value removed and every line of the new one added. A key the op does not
    /// name carries over from the base revision, so it is not drawn at all. The hunks go in the order
    /// the changes arrive, as the web's do.
    public static func changesDiff(before: JSONValue?, changes: JSONValue?, l10n: OrbitL10n = OrbitL10n(.en)) -> [WikiDiffHunk] {
        guard case .object(let changed)? = changes else { return [] }
        let old: [String: JSONValue]
        if case .object(let values)? = before { old = values } else { old = [:] }
        return jsonbOrder(changed.keys).compactMap { key in
            let after = scalarLines(changed[key]!, parent: key, l10n: l10n)
            let was = old[key].map { scalarLines($0, parent: key, l10n: l10n) } ?? []
            guard !(after.isEmpty && was.isEmpty) else { return nil }
            return WikiDiffHunk(label: fieldLabel(key, l10n: l10n),
                                lines: was.map { .init(sign: .removed, text: $0) }
                                    + after.map { .init(sign: .added, text: $0) })
        }
    }

    // MARK: the home page's reads

    /// The entries of one kind, newest change first (`wikiEntriesOfKind`).
    public static func entries(_ entries: [WikiEntry], ofKind kind: WikiEntryKind) -> [WikiEntry] {
        entries.filter { $0.kind == kind }.sorted(by: changedFirst)
    }

    /// Newest change first: when what an entry says became true (`byChangedAtDesc`).
    public static func changedFirst(_ a: WikiEntry, _ b: WikiEntry) -> Bool {
        let at = RelativeTime.parse(a.validFrom ?? "") ?? .distantPast
        let bt = RelativeTime.parse(b.validFrom ?? "") ?? .distantPast
        return at != bt ? at > bt : a.id > b.id
    }

    /// The word a timeline row leads with, from what happened to the op (`wikiChangeVerb`).
    public static func changeVerb(_ item: WikiTimelineItem, l10n: OrbitL10n = OrbitL10n(.en),
                                  reader: TeamAccounts.Reader? = nil) -> String {
        let name = reader?.decidedBy(item.authorUserId, l10n: l10n)
        if item.decision == .accepted { return WikiCopy.historyConfirmedBy(l10n, by: name) }
        if item.decision == .edited { return l10n.decided(OrbitL10n.Wiki.changeEditedByYou, OrbitL10n.Wiki.changeEditedByMember, by: name) }
        switch item.op {
        case .retire?:    return l10n.t(OrbitL10n.Wiki.changeRetired)
        case .supersede?: return l10n.t(OrbitL10n.Wiki.changeSuperseded)
        case .reinforce?: return l10n.t(OrbitL10n.Wiki.changeReinforced)
        case .challenge?: return l10n.t(OrbitL10n.Wiki.changeChallenged)
        // What a review mode applied is in the wiki already — `Added`, and its mark says by whom.
        case .add?:       return item.origin == .owner ? l10n.decided(OrbitL10n.Wiki.changeAddedByYou, OrbitL10n.Wiki.changeAddedByMember, by: name) : (item.appliedByMode != nil ? l10n.t(OrbitL10n.Wiki.changeAdded) : l10n.t(OrbitL10n.Wiki.changeProposed))
        default:          return item.origin == .owner ? l10n.decided(OrbitL10n.Wiki.changeAmendedByYou, OrbitL10n.Wiki.changeAmendedByMember, by: name) : l10n.t(OrbitL10n.Wiki.changeAmended)
        }
    }

    /// The note under a timeline row: why it was retired, or what the amend replaced (`wikiChangeNote`).
    public static func changeNote(_ item: WikiTimelineItem, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if item.op == .retire {
            if let title = item.supersededByTitle { return l10n.t(OrbitL10n.Wiki.changeReplacedBy, ["title": .text(title)]) }
            return item.reason
        }
        if item.op == .supersede, let title = item.supersededByTitle { return l10n.t(OrbitL10n.Wiki.changeReplaces, ["title": .text(title)]) }
        return nil
    }

    /// A source's record, in a word (`wikiSourceWord`): the kind's own name, or the raw kind for one
    /// this build has no word for.
    public static func sourceWord(_ kind: WikiSourceKind?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch kind {
        case .turn?:          return l10n.t(OrbitL10n.Wiki.sourceTurn)
        case .event?:         return l10n.t(OrbitL10n.Wiki.sourceEvent)
        case .toolCall?:      return l10n.t(OrbitL10n.Wiki.sourceToolCall)
        case .task?:          return l10n.t(OrbitL10n.Wiki.fnKindTask)
        case .taskComment?:   return l10n.t(OrbitL10n.Wiki.sourceTaskComment)
        case .approval?:      return l10n.t(OrbitL10n.Wiki.fnKindApproval)
        case .evidence?:      return l10n.t(OrbitL10n.Wiki.evidenceLabel)
        case .ownerDecision?: return l10n.t(OrbitL10n.Wiki.sourceYourDecision)
        case .mergeReceipt?:  return l10n.t(OrbitL10n.Wiki.sourceMergeReceipt)
        case .criterion?:     return l10n.t(OrbitL10n.Wiki.sourceCriterion)
        case .commit?:        return l10n.t(OrbitL10n.Wiki.sourceCommit)
        case .note?:          return l10n.t(OrbitL10n.Wiki.fnKindNote)
        case .url?:           return "url"
        default:              return ""
        }
    }

    /// The mono hint under a source's line: the path or URL its locator names, or the record's id
    /// (a commit's short sha) — `wikiSourceRefText`.
    public static func sourceRef(_ source: WikiSource) -> String {
        if let path = source.locator?["path"]?.stringValue { return path }
        if let url = source.locator?["url"]?.stringValue { return url }
        return shortSha(source.ref ?? "")
    }

    // MARK: Review

    /// Review's tabs, in order.
    public enum ReviewTab: String, CaseIterable, Sendable {
        case all, add, amend, retire

        public var title: String { title(OrbitL10n(.en)) }
        public func title(_ l10n: OrbitL10n) -> String {
            switch self {
            case .all:    return WikiCopy.tabAll(l10n)
            case .add:    return WikiCopy.tabAdd(l10n)
            case .amend:  return WikiCopy.tabAmend(l10n)
            case .retire: return WikiCopy.tabRetire(l10n)
            }
        }

        /// Whether an op falls under this tab (`wikiTabOf`): an amend and a supersede are both Amend.
        public func holds(_ op: WikiOpKind?) -> Bool {
            switch self {
            case .all:    return true
            case .add:    return op == .add
            case .amend:  return op == .amend || op == .supersede
            case .retire: return op == .retire
            }
        }
    }

    /// One pending op, with the changeset it arrived in — what one Review card draws.
    public struct ReviewCard: Equatable, Sendable, Identifiable {
        public let changeset: WikiChangeset
        public let op: WikiChangesetOp
        public var id: String { "\(changeset.id):\(op.seq ?? 0)" }
    }

    /// Every op still waiting for the owner, in the order the server answered the changesets (newest
    /// first) and each changeset's ops in their own order — the queue Review pages through one card
    /// at a time, as the web's phone pager does. Decided ops ride along in a changeset and are left out.
    public static func reviewCards(_ changesets: [WikiChangeset]) -> [ReviewCard] {
        changesets.flatMap { changeset in
            (changeset.ops ?? [])
                .filter { $0.decision == .pending }
                .sorted { ($0.seq ?? 0) < ($1.seq ?? 0) }
                .map { ReviewCard(changeset: changeset, op: $0) }
        }
    }

    /// When the oldest waiting proposal was written — Review's `oldest 2h ago`.
    public static func oldestProposal(_ cards: [ReviewCard]) -> String? {
        cards.compactMap { card in card.changeset.createdAt.flatMap { at in RelativeTime.parse(at).map { (at, $0) } } }
            .min { $0.1 < $1.1 }?.0
    }

    /// The toast for a Review answer once it lands (web `wikiDecidedToast`). Keep on a retire card is a
    /// rejection on the wire, but the owner kept the entry, so it says Kept; Retire there is an accept.
    public static func decidedToast(op: WikiOpKind?, action: WikiDecideAction, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch action {
        case .edit:      return WikiCopy.decidedEdited(l10n)
        // A challenge's Keep: the toast says the button's word, so a press meant as Retire reads as what it did.
        case .reconfirm: return WikiCopy.decidedKept(l10n)
        case .amend:     return WikiCopy.decidedAmended(l10n)
        case .retire:    return WikiCopy.retired(l10n)
        case .reject:    return op == .retire ? WikiCopy.decidedKept(l10n) : WikiCopy.rejected(l10n)
        case .accept:    return op == .retire ? WikiCopy.retired(l10n) : WikiCopy.decidedAccepted(l10n)
        case .answer:    return WikiCopy.decidedAnswered(l10n)
        }
    }

    /// What the server recorded for the op a decide answered: the changeset it answers with lists every
    /// op with its `decision`. Nil when the answer does not hold the op. Either spelling of the id names
    /// the same op.
    public static func recordedDecision(_ answer: WikiChangeset, opID: String) -> WikiOpDecision? {
        let key = PublicID.storageKey(opID)
        return answer.ops?.first { PublicID.storageKey($0.id) == key }?.decision
    }

    /// A decide the server answered 200 but recorded as applying nothing, as the refusal to say in place
    /// of the answer's toast (web `wikiDecisionRefusal`); nil when the answer did what was asked.
    /// `conflict` is an amend, supersede or retire whose entry moved past the revision it was written
    /// against — or, for a challenge, an entry no longer active — and `withdrawn` a proposal that went
    /// with its entry. Except a challenge's Retire: the retire takes every op still waiting on the entry
    /// with it, the challenge it answers included, so `withdrawn` there is the answer done.
    public static func decisionRefusal(_ decision: WikiOpDecision?, op: WikiOpKind?,
                                       action: WikiDecideAction, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch decision {
        case .conflict:  return op == .challenge ? WikiCopy.inactiveRefused(l10n) : WikiCopy.conflictRefused(l10n)
        case .withdrawn: return op == .challenge && action == .retire ? nil : WikiCopy.withdrawnRefused(l10n)
        default:         return nil
        }
    }

    /// What a card is about, as Review's card says it: the title an add's or a supersede's draft
    /// carries, else the title of the entry the op names (an amend's new title is its diff's to say),
    /// else the word `entry`.
    public static func cardTitle(_ card: ReviewCard, entry: WikiEntry?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        knownTitle(card, entry: entry) ?? WikiCopy.entryWord(l10n)
    }

    /// The card's title when one is known — the draft's, else the named entry's: as its own read has it,
    /// or until that read lands, as Review's read carries it (`entryTitle`). Nil rather than the
    /// placeholder word, for a line that is better left out than filled with "entry".
    public static func knownTitle(_ card: ReviewCard, entry: WikiEntry?) -> String? {
        if let title = card.op.payload?["entry"]?["title"]?.stringValue { return title }
        if let title = entry?.title, !title.isEmpty { return title }
        if let title = card.op.entryTitle, !title.isEmpty { return title }
        return nil
    }

    /// The anchor lines a card lists (`anchorsOf`): the draft's own, or the ones the named entry
    /// already has — a path with its symbol, a commit's whole sha, a command, a record.
    public static func reviewAnchorLines(draft: JSONValue?, fallback: [WikiAnchor]?) -> [String] {
        func line(path: String?, symbol: String?, sha: String?, command: String?, ref: String?) -> String? {
            if let path { return symbol.map { "\(path) · \($0)" } ?? path }
            return sha ?? command ?? ref
        }
        if case .array(let anchors)? = draft?["anchors"] {
            return anchors.compactMap {
                line(path: $0["path"]?.stringValue, symbol: $0["symbol"]?.stringValue, sha: $0["sha"]?.stringValue,
                     command: $0["command"]?.stringValue, ref: $0["ref"]?.stringValue)
            }
        }
        return (fallback ?? []).compactMap {
            line(path: $0.path, symbol: $0.symbol, sha: $0.sha, command: $0.command, ref: $0.ref)
        }
    }

    /// The keys an anchor is written with (contract `anchorTypes.<type>.fields`, and `type`). What the
    /// server sends back carries more — its last check, the public-id twin beside a criterion's id —
    /// and a key no anchor type names is refused, so an anchor goes back with these and no others.
    public static let anchorInputKeys: Set<String> = ["type", "path", "symbol", "regionSha256", "sha",
                                                      "criterionId", "semanticHash", "contentHash",
                                                      "command", "expectedExit", "ref"]

    /// An anchor as a proposer writes it, from one the server sent.
    public static func anchorInput(_ anchor: JSONValue) -> JSONValue {
        guard case .object(let values) = anchor else { return anchor }
        return .object(values.filter { anchorInputKeys.contains($0.key) })
    }

    /// The entry a card's content is drawn from: the proposal's own draft for an add or a supersede,
    /// and the named entry otherwise.
    public static func cardKind(_ card: ReviewCard, entry: WikiEntry?) -> WikiEntryKind? {
        if let raw = card.op.payload?["entry"]?["kind"]?.stringValue { return WikiEntryKind(rawValue: raw) ?? .unknown }
        return entry?.kind
    }

    /// The op's chip on a card: a supersede is an Amend on Review, as on its tabs.
    public static func cardChip(_ op: WikiOpKind?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch op {
        case .supersede?: return WikiCopy.opLabel(.amend, l10n: l10n)
        case let op?:     return WikiCopy.opLabel(op, l10n: l10n)
        case nil:         return ""
        }
    }

    /// Who a card's proposal came from: the proposer's own sentence for a session's proposal, cut to
    /// a line (`shortRationale`), else the session, you, or the maintenance run.
    public static func proposedBy(_ changeset: WikiChangeset, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if changeset.sessionId != nil {
            guard let rationale = changeset.rationale?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !rationale.isEmpty else { return l10n.t(OrbitL10n.Wiki.proposedBySession) }
            return rationale.count > 48 ? String(rationale.prefix(47)) + "…" : rationale
        }
        return changeset.origin == .owner ? l10n.t(OrbitL10n.Wiki.proposedByYou) : WikiCopy.historyMaintenance(l10n)
    }

    /// How many sessions the waiting proposals came from — Review's subtitle. Counted as the web
    /// counts it: distinct sessions, so a maintenance run or a headless proposal (no session) adds
    /// a proposal and no session.
    public static func proposingSessions(_ cards: [ReviewCard]) -> Int {
        Set(cards.compactMap(\.changeset.sessionId)).count
    }

    /// The tab's cards, and the count its label carries (`All 3`, `Add 1`).
    public static func cards(_ cards: [ReviewCard], in tab: ReviewTab) -> [ReviewCard] {
        cards.filter { tab.holds($0.op.op) }
    }

    public static func tabLabel(_ tab: ReviewTab, cards all: [ReviewCard], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(tab.title(l10n)) \(cards(all, in: tab).count)"
    }

    /// Where the pager stands once the queue moved under it — a card decided here or elsewhere: the
    /// same position, or the last card when the queue got shorter, or nothing when it is empty.
    public static func clampedIndex(_ index: Int, count: Int) -> Int? {
        guard count > 0 else { return nil }
        return min(max(0, index), count - 1)
    }
}

// MARK: - Activity, as its bands draw it

/// What one space's Activity is drawn from (design §12.3.2): the home's management blocks as they stood until
/// 2026-10-06 — the status line, Recent decisions, Recently changed, Agents used the wiki — and each band's rows
/// derived from them the way the web's `WikiActivityPage.tsx` derives its own (from the blocks it still takes
/// out of `WikiHome.tsx`), so the two clients show the same rows in the same order. The home itself is content
/// (`WikiLogic.HomeBand`).
public struct WikiHomeContent: Equatable, Sendable {
    /// The space on screen, with its usage window.
    public let space: WikiSpace
    /// Every space, for the picker.
    public let spaces: [WikiSpace]
    /// The newest entries of every kind, as many as one read answers (200): what the status line counts
    /// until the health read is in. Never the bands' rows — a space holds thousands of entries, and its
    /// decisions are among the oldest of them.
    public let entries: [WikiEntry]
    /// The space's newest decisions, read on their own (`?kind=decision`, `recentDecisionCount` of them).
    public let decisionEntries: [WikiEntry]
    public let timeline: [WikiTimelineItem]
    /// The runs Recently changed folds, each as its own read answers it (`GET /wiki/changesets/:id`):
    /// what their rows count and whether they offer Revert run….
    public let runs: [WikiChangesetView]
    /// The space's health (`GET /wiki/spaces/:id/health`, criterion 5): every active entry it holds, and
    /// where its maintenance run stands — what the status line says. Nil when that read failed.
    public let health: WikiSpaceHealth?

    /// The decision log's rows: the newest four.
    public static let recentDecisionCount = 4

    public init(space: WikiSpace, spaces: [WikiSpace], entries: [WikiEntry],
                decisions: [WikiEntry] = [], timeline: [WikiTimelineItem],
                runs: [WikiChangesetView] = [], health: WikiSpaceHealth? = nil) {
        self.space = space
        self.spaces = spaces
        self.entries = entries
        self.decisionEntries = decisions
        self.timeline = timeline
        self.runs = runs
        self.health = health
    }

    /// The four newest decisions, of any status, from their own read.
    public var recentDecisions: [WikiEntry] {
        Array(WikiLogic.entries(decisionEntries, ofKind: .decision).prefix(Self.recentDecisionCount))
    }

    /// The five newest changes.
    public var recentlyChanged: [WikiTimelineItem] { Array(timeline.prefix(5)) }

    /// The five newest rows of Recently changed, every run folded into one row by the changeset its
    /// items name (`wikiRecentRows(...).slice(0, 5)` on the web).
    public var recentRows: [WikiModeLogic.RecentRow] {
        Array(WikiModeLogic.recentRows(timeline).prefix(5))
    }

    /// When one of those rows happened: the change's own time, or the newest of a run's.
    public static func time(of row: WikiModeLogic.RecentRow) -> String? {
        switch row {
        case .op(let item):          return item.at
        case .run(_, _, let at, _):  return at
        }
    }

    /// How many of those rows came after the reader last looked (`seen`, `WikiSeenLog`): what Activity
    /// says beside Recently changed (`N new since you last looked`), the rows that wear its blue dot.
    public func newRows(seen: Double) -> Int {
        recentRows.filter { WikiSeenLog.isNew(Self.time(of: $0), seen: seen) }.count
    }

    /// The runs those rows fold, by their changesets' ids — what the home reads for each one.
    public var recentRunIDs: [String] {
        recentRows.compactMap { row in
            if case .run(let changesetId, _, _, _) = row { return changesetId }
            return nil
        }
    }

    /// One run the home read, by either spelling of its id.
    public func run(_ id: String) -> WikiChangesetView? {
        let key = PublicID.storageKey(id)
        return runs.first { PublicID.storageKey($0.id) == key }
    }

    /// The three most used entries this week.
    public var mostUsed: [WikiUsageEntry] {
        Array((space.usage?.entries ?? []).filter { ($0.total ?? 0) > 0 }.prefix(3))
    }

    /// Whether any session used the wiki in the window — the band says so rather than drawing zeros.
    public var usedThisWeek: Bool { (space.usage?.entries ?? []).contains { ($0.total ?? 0) > 0 } }

    /// The line under the title, part by part: how many entries — every active one the health read
    /// counts, else the entries read here — the commit the anchors were last verified at, and where the
    /// maintenance run stands (mock 12 ④), as the web's status row carries them. The count waiting for
    /// review is left out — the banner right below says it (mock 12 ①).
    public func statusParts(now: Date, narrow: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> [WikiStatusPart] {
        let count = health?.entries ?? entries.count
        var parts = [WikiStatusPart("\(WikiArticleCopy.count(count, l10n: l10n)) \(WikiCopy.entryNoun(count, l10n: l10n))")]
        if let sha = space.rootCommitSha, !sha.isEmpty {
            parts.append(WikiStatusPart(WikiCopy.anchorsVerified(ref: String(sha.prefix(7)), ago: "", l10n: l10n)))
        }
        if let health { parts += WikiHealthLogic.parts(health, now: now, narrow: narrow, l10n: l10n) }
        return parts
    }

    /// The same line as one text (`WikiHealthLogic.text`), a phone's — the repository's short words, as the
    /// fixture's `line` says it.
    public func statusLine(now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String { WikiHealthLogic.text(statusParts(now: now, narrow: true, l10n: l10n)) }

    public var statusLine: String { statusLine(now: Date()) }
}
