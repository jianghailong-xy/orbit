import Foundation

/// Every sentence the wiki chat draws on iOS and macOS (docs/wiki-chat-design.md §3–§9, board 42 ⑤): the contract's
/// `chat.copy` — the shared `WIKI_CHAT_COPY` the server writes with, which the web's `src/web/src/lib/wikiChat.ts`
/// takes its words from — and the panel's own names the web lib defines beside them.
///
/// `WikiChatCopyParityTests` holds both halves, each a failure when its counterpart goes missing: every key of the
/// contract's `chat.copy` has its sentence in `contract` and every key there is one of the contract's; every
/// `WIKI_*` constant the web lib exports has its catalog key in `webKeys`.
public enum WikiChatCopy {
    // MARK: the round button (contract `chat.copy.fab`)

    public static func fabIdle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatFabIdle) }
    public static var fabIdle: String { fabIdle(OrbitL10n(.en)) }
    public static func fabWorking(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatFabWorking) }
    public static var fabWorking: String { fabWorking(OrbitL10n(.en)) }
    public static var fabNeedsYouOne: String { OrbitL10n(.en).t(OrbitL10n.Wiki.chatFabNeedsYou, ["count": .number(1)]) }
    public static let fabNeedsYouMany = "{n} need you"
    public static func fabNeedsYou(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.chatFabNeedsYou, ["count": .number(count)])
    }
    public static func fabUpdated(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatFabUpdated) }
    public static var fabUpdated: String { fabUpdated(OrbitL10n(.en)) }

    // MARK: the panel (contract `chat.copy.panel`)

    public static func newChat(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatNew) }
    public static var newChat: String { newChat(OrbitL10n(.en)) }
    public static func runsIn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatRunsIn) }
    public static var runsIn: String { runsIn(OrbitL10n(.en)) }
    public static func fromWiki(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatFromWiki) }
    public static var fromWiki: String { fromWiki(OrbitL10n(.en)) }
    public static func ask(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatAsk) }
    public static var ask: String { ask(OrbitL10n(.en)) }
    public static func emptyHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatEmptyHint) }
    public static var emptyHint: String { emptyHint(OrbitL10n(.en)) }
    public static func emptyNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatEmptyNote) }
    public static var emptyNote: String { emptyNote(OrbitL10n(.en)) }
    public static func placeholder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatPlaceholder) }
    public static var placeholder: String { placeholder(OrbitL10n(.en)) }
    public static func placeholderDraft(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatPlaceholderDraft) }
    public static var placeholderDraft: String { placeholderDraft(OrbitL10n(.en)) }
    public static func noWorktree(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatNoWorktree) }
    public static var noWorktree: String { noWorktree(OrbitL10n(.en)) }
    public static func chooseWorkspace(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatChooseWorkspace) }
    public static var chooseWorkspace: String { chooseWorkspace(OrbitL10n(.en)) }
    public static let offlineTemplate = "{machine} is offline. The chat waits for it to come back."
    public static func mergeNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatMergeNote) }
    public static var mergeNote: String { mergeNote(OrbitL10n(.en)) }

    // MARK: the card (contract `chat.copy.card`)

    public static let cardDraft = "Draft · {label}"
    public static let cardAddKind = "Add {kind}"
    public static func cardAmend(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardAmend) }
    public static var cardAmend: String { cardAmend(OrbitL10n(.en)) }
    public static func cardSupersede(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardSupersede) }
    public static var cardSupersede: String { cardSupersede(OrbitL10n(.en)) }
    public static func cardRetire(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardRetire) }
    public static var cardRetire: String { cardRetire(OrbitL10n(.en)) }
    public static func cardReinforce(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardReinforce) }
    public static var cardReinforce: String { cardReinforce(OrbitL10n(.en)) }
    public static func cardChallenge(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardChallenge) }
    public static var cardChallenge: String { cardChallenge(OrbitL10n(.en)) }
    public static let cardChanges = "{n} changes"
    public static func cardRewrite(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardRewrite) }
    public static var cardRewrite: String { cardRewrite(OrbitL10n(.en)) }
    public static func cardPlan(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardPlan) }
    public static var cardPlan: String { cardPlan(OrbitL10n(.en)) }
    public static func cardRewrites(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardRewrites) }
    public static var cardRewrites: String { cardRewrites(OrbitL10n(.en)) }
    public static func cardSources(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardSources) }
    public static var cardSources: String { cardSources(OrbitL10n(.en)) }
    public static func cardYourMessage(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardYourMessage) }
    public static var cardYourMessage: String { cardYourMessage(OrbitL10n(.en)) }
    public static func cardFootnote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardFootnote) }
    public static var cardFootnote: String { cardFootnote(OrbitL10n(.en)) }
    public static func cardWouldRewrite(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardWouldRewrite) }
    public static var cardWouldRewrite: String { cardWouldRewrite(OrbitL10n(.en)) }
    public static func sectionUpdated(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardSectionUpdated) }
    public static var sectionUpdated: String { sectionUpdated(OrbitL10n(.en)) }
    public static func cardReplaced(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardReplaced) }
    public static var cardReplaced: String { cardReplaced(OrbitL10n(.en)) }
    public static func cardReplacedNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardReplacedNote) }
    public static var cardReplacedNote: String { cardReplacedNote(OrbitL10n(.en)) }
    public static func cardChanged(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardChanged) }
    public static var cardChanged: String { cardChanged(OrbitL10n(.en)) }
    public static func cardWeb(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardWeb) }
    public static var cardWeb: String { cardWeb(OrbitL10n(.en)) }
    public static func cardWebNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardWebNote) }
    public static var cardWebNote: String { cardWebNote(OrbitL10n(.en)) }
    public static func cardApplied(_ l10n: OrbitL10n, by name: String? = nil) -> String {
        l10n.decided(OrbitL10n.Wiki.chatCardApplied, OrbitL10n.Wiki.chatCardAppliedByMember, by: name)
    }
    public static var cardApplied: String { cardApplied(OrbitL10n(.en)) }
    /// A rewrite card written from main without a press (design §7.2, option A): never `Confirmed by you`.
    public static func cardRewritten(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardRewritten) }
    public static var cardRewritten: String { cardRewritten(OrbitL10n(.en)) }
    /// The line under a rewrite card held for a press (`wikiChatHeldLine`).
    public static func cardHeldWeb(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardHeldWeb) }
    public static var cardHeldWeb: String { cardHeldWeb(OrbitL10n(.en)) }
    public static func cardHeldBudget(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardHeldBudget) }
    public static var cardHeldBudget: String { cardHeldBudget(OrbitL10n(.en)) }
    public static func cardHeldDraft(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardHeldDraft) }
    public static var cardHeldDraft: String { cardHeldDraft(OrbitL10n(.en)) }
    /// An applied card whose challenge still waits in Review (`wikiChatAppliedInReview`): not confirmed yet.
    public static func cardAppliedInReview(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardAppliedInReview) }
    public static var cardAppliedInReview: String { cardAppliedInReview(OrbitL10n(.en)) }
    public static func cardAppliedInReviewNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardAppliedInReviewNote) }
    public static var cardAppliedInReviewNote: String { cardAppliedInReviewNote(OrbitL10n(.en)) }
    public static func cardDiscarded(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardDiscarded) }
    public static var cardDiscarded: String { cardDiscarded(OrbitL10n(.en)) }
    public static func cardNotApplied(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardNotApplied) }
    public static var cardNotApplied: String { cardNotApplied(OrbitL10n(.en)) }
    public static func cardUndone(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardUndone) }
    public static var cardUndone: String { cardUndone(OrbitL10n(.en)) }
    public static func cardRedoMessage(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardRedoMessage) }
    public static var cardRedoMessage: String { cardRedoMessage(OrbitL10n(.en)) }

    // MARK: a plan card's face (contract `chat.copy.card.plan*`, `chat.copy.planFields`; C12)

    public static func cardPlanDocument(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardPlanDocument) }
    public static var cardPlanDocument: String { cardPlanDocument(OrbitL10n(.en)) }
    public static let cardPlanNewDoc = "New document in {category}"
    public static let cardPlanNewCategory = "New document in a new category, {category}"
    public static let cardPlanDocFields = "Changes its {fields}"
    public static func cardPlanAdds(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardPlanAdds) }
    public static var cardPlanAdds: String { cardPlanAdds(OrbitL10n(.en)) }
    public static func cardPlanChanges(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardPlanChanges) }
    public static var cardPlanChanges: String { cardPlanChanges(OrbitL10n(.en)) }
    public static func cardPlanRemoves(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardPlanRemoves) }
    public static var cardPlanRemoves: String { cardPlanRemoves(OrbitL10n(.en)) }
    public static func cardPlanCovers(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardPlanCovers) }
    public static var cardPlanCovers: String { cardPlanCovers(OrbitL10n(.en)) }
    public static let cardPlanSectionFields = "{section} ({fields})"
    public static let cardPlanSectionCovers = "{section}: {covers}"
    /// The sections a plan card moves between its documents (C17): `3.1 §3 Delivery and heartbeats → new document 3.5`.
    public static func cardPlanMoves(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardPlanMoves) }
    public static var cardPlanMoves: String { cardPlanMoves(OrbitL10n(.en)) }
    public static let cardPlanMove = "{section} → {doc}"
    public static let cardPlanNewDocRef = "new document {doc}"
    /// Under an applied plan card's title once the plan moved on since its press (`wikiChatPlanMovedNote`, C17).
    public static func cardPlanMovedNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardPlanMovedNote) }
    public static var cardPlanMovedNote: String { cardPlanMovedNote(OrbitL10n(.en)) }
    /// The words a plan card says a document's or a section's field by (`chat.copy.planFields`).
    public static func planField(_ key: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch key {
        case "category": return l10n.t(OrbitL10n.Wiki.chatPlanFieldCategory)
        case "title": return l10n.t(OrbitL10n.Wiki.chatPlanFieldTitle)
        case "question": return l10n.t(OrbitL10n.Wiki.chatPlanFieldQuestion)
        case "audience": return l10n.t(OrbitL10n.Wiki.chatPlanFieldAudience)
        case "scopeIn": return l10n.t(OrbitL10n.Wiki.chatPlanFieldScopeIn)
        case "scopeOut": return l10n.t(OrbitL10n.Wiki.chatPlanFieldScopeOut)
        case "length": return l10n.t(OrbitL10n.Wiki.chatPlanFieldLength)
        case "kind": return l10n.t(OrbitL10n.Wiki.chatPlanFieldKind)
        case "covers": return l10n.t(OrbitL10n.Wiki.chatPlanFieldCovers)
        case "sources": return l10n.t(OrbitL10n.Wiki.chatPlanFieldSources)
        default: return key
        }
    }
    public static var planFields: [String: String] {
        [
            "category": planField("category"), "title": planField("title"), "question": planField("question"),
            "audience": planField("audience"), "scopeIn": planField("scopeIn"), "scopeOut": planField("scopeOut"),
            "length": planField("length"), "kind": planField("kind"), "covers": planField("covers"),
            "sources": planField("sources"),
        ]
    }

    // MARK: what a card offers (contract `chat.copy.actions`)

    public static func actionApply(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActionApply) }
    public static var actionApply: String { actionApply(OrbitL10n(.en)) }
    public static func actionEdit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActionEdit) }
    public static var actionEdit: String { actionEdit(OrbitL10n(.en)) }
    public static func actionDiscard(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActionDiscard) }
    public static var actionDiscard: String { actionDiscard(OrbitL10n(.en)) }
    public static func actionRewrite(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActionRewrite) }
    public static var actionRewrite: String { actionRewrite(OrbitL10n(.en)) }
    public static func actionApplyRebuild(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActionApplyRebuild) }
    public static var actionApplyRebuild: String { actionApplyRebuild(OrbitL10n(.en)) }
    public static func actionOpenInPlan(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActionOpenInPlan) }
    public static var actionOpenInPlan: String { actionOpenInPlan(OrbitL10n(.en)) }
    public static func actionRedo(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActionRedo) }
    public static var actionRedo: String { actionRedo(OrbitL10n(.en)) }
    public static func actionUndo(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActionUndo) }
    public static var actionUndo: String { actionUndo(OrbitL10n(.en)) }
    public static func actionOpenEntry(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActionOpenEntry) }
    public static var actionOpenEntry: String { actionOpenEntry(OrbitL10n(.en)) }
    public static func actionTryAgain(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActionTryAgain) }
    public static var actionTryAgain: String { actionTryAgain(OrbitL10n(.en)) }
    public static func actionSeeChanges(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActionSeeChanges) }
    public static var actionSeeChanges: String { actionSeeChanges(OrbitL10n(.en)) }
    public static func actionSettings(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActionSettings) }
    public static var actionSettings: String { actionSettings(OrbitL10n(.en)) }

    /// A card's button, by what it does.
    public static func action(_ action: WikiChatAction, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch action {
        case .apply:        return actionApply(l10n)
        case .edit:         return actionEdit(l10n)
        case .discard:      return actionDiscard(l10n)
        case .rewrite:      return actionRewrite(l10n)
        case .applyRebuild: return actionApplyRebuild(l10n)
        case .openInPlan:   return actionOpenInPlan(l10n)
        case .redo:         return actionRedo(l10n)
        case .undo:         return actionUndo(l10n)
        case .openEntry:    return actionOpenEntry(l10n)
        case .tryAgain:     return actionTryAgain(l10n)
        case .seeChanges:   return actionSeeChanges(l10n)
        case .settings:     return actionSettings(l10n)
        }
    }

    // MARK: the line under an applied card (contract `chat.copy.result`)

    public static let resultRewriting = "Rewriting {where}…"
    public static let resultRewritingFrom = "Rewriting {where} from main@{sha}…"
    public static let resultWaiting = "Rewrite waiting · {reason}"
    public static func resultFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatResultFailed) }
    public static var resultFailed: String { resultFailed(OrbitL10n(.en)) }
    public static func resultUpdatedLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatResultUpdatedLead) }
    public static var resultUpdatedLead: String { resultUpdatedLead(OrbitL10n(.en)) }
    public static let resultSentenceOne = "{where} — 1 sentence"
    public static let resultSentenceMany = "{where} — {n} sentences"
    public static let resultSame = "{where} — reads the same"
    public static let resultGone = "{where} — no longer in the plan"

    // MARK: why a rewrite waits (contract `chat.copy.waiting`, `docs.follow.waiting`)

    public static func waitingReason(_ reason: WikiDocsFollowWaiting, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch reason {
        case .maintenanceRunning: return l10n.t(OrbitL10n.Wiki.chatWaitingMaintenanceRunning)
        case .buildRunning:       return l10n.t(OrbitL10n.Wiki.chatWaitingBuildRunning)
        case .planRunning:        return l10n.t(OrbitL10n.Wiki.chatWaitingPlanRunning)
        case .rewriteRunning:     return l10n.t(OrbitL10n.Wiki.chatWaitingRewriteRunning)
        case .workerNotRunning:   return l10n.t(OrbitL10n.Wiki.chatWaitingWorkerNotRunning)
        case .modelUnconfigured:  return l10n.t(OrbitL10n.Wiki.chatWaitingModelUnconfigured)
        case .modelAuthFailed:    return l10n.t(OrbitL10n.Wiki.chatWaitingModelAuthFailed)
        case .modelDown:          return l10n.t(OrbitL10n.Wiki.chatWaitingModelDown)
        case .noWorkspace:        return l10n.t(OrbitL10n.Wiki.chatWaitingNoWorkspace)
        case .runnerMissing:      return l10n.t(OrbitL10n.Wiki.chatWaitingRunnerMissing)
        case .runnerOffline:      return l10n.t(OrbitL10n.Wiki.chatWaitingRunnerOffline)
        case .runnerUpgrade:      return l10n.t(OrbitL10n.Wiki.chatWaitingRunnerUpgrade)
        case .unknown:            return ""
        }
    }

    // MARK: the attachment lines (contract `chat.copy.notes`)

    public static func noteChat(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatNoteChat) }
    public static var noteChat: String { noteChat(OrbitL10n(.en)) }
    public static func noteContents(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatNoteContents) }
    public static var noteContents: String { noteContents(OrbitL10n(.en)) }
    public static let notePageDoc = "Wiki page · {where}"
    public static let notePageEntry = "Wiki entry · {title}"
    public static let notePagePlan = "Wiki plan · {doc}"
    public static let noteSelection = "Wiki selection · {where} · {sentences} · {sources}"
    public static var noteSentenceOne: String { OrbitL10n(.en).t(OrbitL10n.Wiki.chatNoteSentences, ["count": .number(1)]) }
    public static let noteSentenceMany = "{n} sentences"
    public static var noteSourceOne: String { OrbitL10n(.en).t(OrbitL10n.Wiki.chatNoteSources, ["count": .number(1)]) }
    public static let noteSourceMany = "{n} sources"
    public static let noteDrafts = "Wiki drafts · {counts}"
    public static let noteApplied = "{n} applied"
    public static let noteEdited = "{n} edited"
    public static let noteDiscarded = "{n} discarded"
    public static let noteUndone = "{n} undone"
    public static let noteRewritten = "{n} rewritten"
    public static let noteSettled = "{n} finished"
    public static func noteOutdated(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatNoteOutdated) }
    public static var noteOutdated: String { noteOutdated(OrbitL10n(.en)) }

    // MARK: Activity's banner for W's chat part (contract `chat.copy.waitingBanner`)

    public static var waitingBannerOne: String { OrbitL10n(.en).t(OrbitL10n.Wiki.chatWaitingBanner, ["count": .number(1)]) }
    public static let waitingBannerMany = "{n} rewrites need you"

    // MARK: the Docs rows and See changes (contract `chat.copy.changes`, `chat.copy.reasons`)

    public static let changesRewritten = "{where} rewritten · {reason} · {changed}"
    public static let changesRestored = "{where} restored · {changed}"
    public static var changedOne: String { OrbitL10n(.en).t(OrbitL10n.Wiki.chatChangesSentences, ["count": .number(1)]) }
    public static let changedMany = "{n} sentences changed"
    public static func changedSame(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatChangesSame) }
    public static var changedSame: String { changedSame(OrbitL10n(.en)) }
    public static var leftOne: String { OrbitL10n(.en).t(OrbitL10n.Wiki.chatChangesLeft, ["count": .number(1)]) }
    public static let leftMany = "{n} sections left for the next maintenance run"

    public static func reasonMaintenance(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatReasonMaintenance) }
    public static var reasonMaintenance: String { reasonMaintenance(OrbitL10n(.en)) }
    public static let reasonBuild = "after the build of plan version {version}"
    public static let reasonMerge = "after {title} merged"
    public static let reasonLanding = "after {title} landed"
    public static let reasonChat = "after chat {title}"
    public static func reasonRestore(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatReasonRestore) }
    public static var reasonRestore: String { reasonRestore(OrbitL10n(.en)) }

    // MARK: the panel's own names (src/web/src/lib/wikiChat.ts, which neither the design nor the contract words)

    public static func history(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatHistory) }
    public static var history: String { history(OrbitL10n(.en)) }
    public static func noHistory(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatNoHistory) }
    public static var noHistory: String { noHistory(OrbitL10n(.en)) }
    // The history the title opens (board 45 ④, owner 11-11).
    public static func historyTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatHistoryTitle) }
    public static var historyTitle: String { historyTitle(OrbitL10n(.en)) }
    public static func search(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatSearch) }
    public static var search: String { search(OrbitL10n(.en)) }
    public static func noMatch(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatNoMatch) }
    public static var noMatch: String { noMatch(OrbitL10n(.en)) }
    public static func groupOpen(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatGroupOpen) }
    public static var groupOpen: String { groupOpen(OrbitL10n(.en)) }
    public static func groupCompleted(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatGroupCompleted) }
    public static var groupCompleted: String { groupCompleted(OrbitL10n(.en)) }
    public static func showMore(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatShowMore) }
    public static var showMore: String { showMore(OrbitL10n(.en)) }
    public static func trashNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatTrashNote) }
    public static var trashNote: String { trashNote(OrbitL10n(.en)) }
    public static func rowActions(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatRowActions) }
    public static var rowActions: String { rowActions(OrbitL10n(.en)) }
    public static func rename(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatRename) }
    public static var rename: String { rename(OrbitL10n(.en)) }
    public static func renameField(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatRenameField) }
    public static var renameField: String { renameField(OrbitL10n(.en)) }
    public static func complete(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatComplete) }
    public static var complete: String { complete(OrbitL10n(.en)) }
    public static func moveToTrash(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatMoveToTrash) }
    public static var moveToTrash: String { moveToTrash(OrbitL10n(.en)) }
    public static func actionFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActionFailed) }
    public static var actionFailed: String { actionFailed(OrbitL10n(.en)) }
    public static func openSession(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatOpenSession) }
    public static var openSession: String { openSession(OrbitL10n(.en)) }
    public static func close(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatClose) }
    public static var close: String { close(OrbitL10n(.en)) }
    public static func resize(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatResize) }
    public static var resize: String { resize(OrbitL10n(.en)) }
    public static func workspace(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatWorkspace) }
    public static var workspace: String { workspace(OrbitL10n(.en)) }
    public static func sendFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatSendFailed) }
    public static var sendFailed: String { sendFailed(OrbitL10n(.en)) }
    /// The phone's Ask sheet, over the paragraph's sentences (docs/wiki-comment-to-session-design.md §5).
    public static func pickSentences(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatPickSentences) }
    public static var pickSentences: String { pickSentences(OrbitL10n(.en)) }
    /// The composer's line once its chat takes no more messages (C8 review): why, and the way on.
    public static func ended(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatEnded) }
    public static var ended: String { ended(OrbitL10n(.en)) }
    public static func trashed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatTrashed) }
    public static var trashed: String { trashed(OrbitL10n(.en)) }

    // MARK: the card's own words (src/web/src/lib/wikiChat.ts, C9)

    /// The label of the entries a draft may duplicate (board 42 ②).
    public static func similar(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatSimilar) }
    public static var similar: String { similar(OrbitL10n(.en)) }
    /// The rows of a card's face beside its kind's first field (`wikiChatCardFace`).
    public static func faceSummary(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatFaceSummary) }
    public static var faceSummary: String { faceSummary(OrbitL10n(.en)) }
    public static func faceWhy(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatFaceWhy) }
    public static var faceWhy: String { faceWhy(OrbitL10n(.en)) }
    /// Said when a press is refused, with the server's reason after it.
    public static func pressFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatPressFailed) }
    public static var pressFailed: String { pressFailed(OrbitL10n(.en)) }
    /// The card's read failing: the call stands, its card cannot be read now.
    public static func cardUnread(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatCardUnread) }
    public static var cardUnread: String { cardUnread(OrbitL10n(.en)) }
    /// The note on an undone Rewrite from main card (design §8.4, owner 11-07, C15): the Undo holds until main moves
    /// what the section draws on.
    public static func cardUndoneRewriteNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatUndoneRewriteNote) }
    public static var cardUndoneRewriteNote: String { cardUndoneRewriteNote(OrbitL10n(.en)) }
    /// Edit's sheet (design §7.2: as Review's Edit, the owner's own version of the ops).
    public static func editTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatEditTitle) }
    public static var editTitle: String { editTitle(OrbitL10n(.en)) }
    public static func editNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatEditNote) }
    public static var editNote: String { editNote(OrbitL10n(.en)) }
    public static func editTitleField(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatEditTitleField) }
    public static var editTitleField: String { editTitleField(OrbitL10n(.en)) }
    public static func editLine(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatEditLine) }
    public static var editLine: String { editLine(OrbitL10n(.en)) }
    public static func cancel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.cancel) }
    public static var cancel: String { cancel(OrbitL10n(.en)) }

    /// A press refused, lost, or failed at the server (`wikiChatPressError`).
    public static func pressRefused(_ reason: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.chatPressRefused, ["reason": .text(reason)])
    }
    public static func pressServerFailed(_ status: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.chatPressServerFailed, ["status": .text("\(status)")])
    }
    public static func pressUnsent(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatPressUnsent) }
    public static var pressUnsent: String { pressUnsent(OrbitL10n(.en)) }

    // MARK: See changes and Activity's Docs rows (src/web/src/lib/wikiChat.ts, C9)

    public static func seeChangesSame(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatSeeChangesSame) }
    public static var seeChangesSame: String { seeChangesSame(OrbitL10n(.en)) }
    public static func seeChangesNone(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatSeeChangesNone) }
    public static var seeChangesNone: String { seeChangesNone(OrbitL10n(.en)) }
    public static func seeChangesFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatSeeChangesFailed) }
    public static var seeChangesFailed: String { seeChangesFailed(OrbitL10n(.en)) }
    public static func activityDocs(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.chatActivityDocs) }
    public static var activityDocs: String { activityDocs(OrbitL10n(.en)) }

    /// See changes' title for one section: `See changes · 3.1 §3` (`wikiSeeChangesTitle`).
    public static func seeChangesTitle(_ place: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.chatSeeChangesTitle, ["where": .text(place)])
    }
    /// The fold for the versions before the one it opens on (`wikiEarlierChanges`).
    public static func earlierChanges(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.chatEarlierChanges, ["count": .text("\(n)")])
    }

    /// The cross on an attachment chip: `Remove 3.1 §3`.
    public static func remove(_ what: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.chatRemove, ["what": .text(what)])
    }

    /// Said on the quote chip when a selection ran past the cap (design §4.2: at most 20).
    public static func capped(_ selected: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.chatCapped, [
            "max": .text("\(WikiChatLogic.selectionSentencesMax)"),
            "selected": .text("\(selected)"),
        ])
    }

    /// `HPC is offline. The chat waits for it to come back.`
    public static func offline(_ machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.chatOffline, ["machine": .text(machine)])
    }

    // MARK: the tables the parity test reads

    /// Every sentence of the contract's `chat.copy`, keyed `<group>.<key>` as the contract nests them.
    public static let contract: [String: String] = {
        var table: [String: String] = [
            "fab.idle": fabIdle, "fab.working": fabWorking, "fab.needsYouOne": fabNeedsYouOne,
            "fab.needsYouMany": fabNeedsYouMany, "fab.updated": fabUpdated,
            "panel.newChat": newChat, "panel.runsIn": runsIn, "panel.fromWiki": fromWiki, "panel.ask": ask,
            "panel.emptyHint": emptyHint, "panel.emptyNote": emptyNote, "panel.placeholder": placeholder,
            "panel.placeholderDraft": placeholderDraft, "panel.noWorktree": noWorktree,
            "panel.chooseWorkspace": chooseWorkspace, "panel.offline": offlineTemplate, "panel.mergeNote": mergeNote,
            "card.draft": cardDraft, "card.addKind": cardAddKind, "card.amend": cardAmend, "card.supersede": cardSupersede,
            "card.retire": cardRetire, "card.reinforce": cardReinforce, "card.challenge": cardChallenge,
            "card.changes": cardChanges, "card.rewrite": cardRewrite, "card.plan": cardPlan, "card.rewrites": cardRewrites,
            "card.sources": cardSources, "card.yourMessage": cardYourMessage, "card.footnote": cardFootnote,
            "card.wouldRewrite": cardWouldRewrite, "card.sectionUpdated": sectionUpdated, "card.replaced": cardReplaced,
            "card.replacedNote": cardReplacedNote, "card.changed": cardChanged, "card.web": cardWeb,
            "card.webNote": cardWebNote, "card.applied": cardApplied, "card.rewritten": cardRewritten,
            "card.heldWeb": cardHeldWeb, "card.heldBudget": cardHeldBudget, "card.heldDraft": cardHeldDraft, "card.appliedInReview": cardAppliedInReview,
            "card.appliedInReviewNote": cardAppliedInReviewNote, "card.discarded": cardDiscarded,
            "card.notApplied": cardNotApplied, "card.undone": cardUndone, "card.redoMessage": cardRedoMessage,
            "card.planDocument": cardPlanDocument, "card.planNewDoc": cardPlanNewDoc, "card.planNewCategory": cardPlanNewCategory,
            "card.planDocFields": cardPlanDocFields, "card.planAdds": cardPlanAdds, "card.planChanges": cardPlanChanges,
            "card.planRemoves": cardPlanRemoves, "card.planCovers": cardPlanCovers, "card.planSectionFields": cardPlanSectionFields,
            "card.planSectionCovers": cardPlanSectionCovers, "card.planMoves": cardPlanMoves, "card.planMove": cardPlanMove,
            "card.planNewDocRef": cardPlanNewDocRef, "card.planMovedNote": cardPlanMovedNote,
            "result.rewriting": resultRewriting, "result.rewritingFrom": resultRewritingFrom,
            "result.waiting": resultWaiting, "result.failed": resultFailed, "result.updatedLead": resultUpdatedLead,
            "result.sentenceOne": resultSentenceOne, "result.sentenceMany": resultSentenceMany,
            "result.same": resultSame, "result.gone": resultGone,
            "notes.chat": noteChat, "notes.contents": noteContents, "notes.pageDoc": notePageDoc, "notes.pageEntry": notePageEntry,
            "notes.pagePlan": notePagePlan, "notes.selection": noteSelection, "notes.sentenceOne": noteSentenceOne,
            "notes.sentenceMany": noteSentenceMany, "notes.sourceOne": noteSourceOne, "notes.sourceMany": noteSourceMany,
            "notes.drafts": noteDrafts, "notes.applied": noteApplied, "notes.edited": noteEdited,
            "notes.discarded": noteDiscarded, "notes.undone": noteUndone,
            "notes.rewritten": noteRewritten, "notes.settled": noteSettled, "notes.outdated": noteOutdated,
            "waitingBanner.one": waitingBannerOne, "waitingBanner.many": waitingBannerMany,
            "changes.rewritten": changesRewritten, "changes.restored": changesRestored, "changes.changedOne": changedOne,
            "changes.changedMany": changedMany, "changes.same": changedSame, "changes.leftOne": leftOne,
            "changes.leftMany": leftMany,
            "reasons.maintenance": reasonMaintenance, "reasons.build": reasonBuild, "reasons.merge": reasonMerge,
            "reasons.landing": reasonLanding, "reasons.chat": reasonChat, "reasons.restore": reasonRestore,
        ]
        for (field, word) in planFields { table["planFields.\(field)"] = word }
        for action in WikiChatAction.allCases { table["actions.\(action.rawValue)"] = Self.action(action) }
        for reason in WikiDocsFollowWaiting.allCases where reason != .unknown {
            table["waiting.\(reason.rawValue)"] = waitingReason(reason)
        }
        return table
    }()

    /// Every `WIKI_*` string constant the web lib exports, mapped to its shared catalog key.
    public static let webKeys: [String: String] = [
        "WIKI_CHAT_LABEL": OrbitL10n.Wiki.chatFabIdle,
        "WIKI_CHAT_NEW": OrbitL10n.Wiki.chatNew,
        "WIKI_CHAT_RUNS_IN": OrbitL10n.Wiki.chatRunsIn,
        "WIKI_CHAT_ASK": OrbitL10n.Wiki.chatAsk,
        "WIKI_CHAT_EMPTY_HINT": OrbitL10n.Wiki.chatEmptyHint,
        "WIKI_CHAT_EMPTY_NOTE": OrbitL10n.Wiki.chatEmptyNote,
        "WIKI_CHAT_PLACEHOLDER": OrbitL10n.Wiki.chatPlaceholder,
        "WIKI_CHAT_PLACEHOLDER_DRAFT": OrbitL10n.Wiki.chatPlaceholderDraft,
        "WIKI_CHAT_NO_WORKTREE": OrbitL10n.Wiki.chatNoWorktree,
        "WIKI_CHAT_CHOOSE_WORKSPACE": OrbitL10n.Wiki.chatChooseWorkspace,
        "WIKI_CHAT_HISTORY": OrbitL10n.Wiki.chatHistory,
        "WIKI_CHAT_NO_HISTORY": OrbitL10n.Wiki.chatNoHistory,
        "WIKI_CHAT_HISTORY_TITLE": OrbitL10n.Wiki.chatHistoryTitle,
        "WIKI_CHAT_SEARCH": OrbitL10n.Wiki.chatSearch,
        "WIKI_CHAT_NO_MATCH": OrbitL10n.Wiki.chatNoMatch,
        "WIKI_CHAT_GROUP_OPEN": OrbitL10n.Wiki.chatGroupOpen,
        "WIKI_CHAT_GROUP_COMPLETED": OrbitL10n.Wiki.chatGroupCompleted,
        "WIKI_CHAT_SHOW_MORE": OrbitL10n.Wiki.chatShowMore,
        "WIKI_CHAT_TRASH_NOTE": OrbitL10n.Wiki.chatTrashNote,
        "WIKI_CHAT_ROW_ACTIONS": OrbitL10n.Wiki.chatRowActions,
        "WIKI_CHAT_RENAME": OrbitL10n.Wiki.chatRename,
        "WIKI_CHAT_RENAME_FIELD": OrbitL10n.Wiki.chatRenameField,
        "WIKI_CHAT_COMPLETE": OrbitL10n.Wiki.chatComplete,
        "WIKI_CHAT_MOVE_TO_TRASH": OrbitL10n.Wiki.chatMoveToTrash,
        "WIKI_CHAT_ACTION_FAILED": OrbitL10n.Wiki.chatActionFailed,
        "WIKI_CHAT_OPEN_SESSION": OrbitL10n.Wiki.chatOpenSession,
        "WIKI_CHAT_CLOSE": OrbitL10n.Wiki.chatClose,
        "WIKI_CHAT_RESIZE": OrbitL10n.Wiki.chatResize,
        "WIKI_CHAT_WORKSPACE": OrbitL10n.Wiki.chatWorkspace,
        "WIKI_CHAT_SEND_FAILED": OrbitL10n.Wiki.chatSendFailed,
        "WIKI_CHAT_PICK_SENTENCES": OrbitL10n.Wiki.chatPickSentences,
        "WIKI_CHAT_ENDED": OrbitL10n.Wiki.chatEnded,
        "WIKI_CHAT_TRASHED": OrbitL10n.Wiki.chatTrashed,
        "WIKI_CHAT_SOURCES": OrbitL10n.Wiki.chatCardSources,
        "WIKI_CHAT_REWRITES": OrbitL10n.Wiki.chatCardRewrites,
        "WIKI_CHAT_SIMILAR": OrbitL10n.Wiki.chatSimilar,
        "WIKI_CHAT_WEB": OrbitL10n.Wiki.chatCardWeb,
        "WIKI_CHAT_WEB_NOTE": OrbitL10n.Wiki.chatCardWebNote,
        "WIKI_CHAT_WOULD_REWRITE": OrbitL10n.Wiki.chatCardWouldRewrite,
        "WIKI_CHAT_SECTION_UPDATED": OrbitL10n.Wiki.chatCardSectionUpdated,
        "WIKI_CHAT_REDO_MESSAGE": OrbitL10n.Wiki.chatCardRedoMessage,
        "WIKI_CHAT_PRESS_FAILED": OrbitL10n.Wiki.chatPressFailed,
        "WIKI_CHAT_CARD_UNREAD": OrbitL10n.Wiki.chatCardUnread,
        "WIKI_CHAT_UNDONE_REWRITE_NOTE": OrbitL10n.Wiki.chatUndoneRewriteNote,
        "WIKI_CHAT_EDIT_TITLE": OrbitL10n.Wiki.chatEditTitle,
        "WIKI_CHAT_EDIT_NOTE": OrbitL10n.Wiki.chatEditNote,
        "WIKI_CHAT_EDIT_TITLE_FIELD": OrbitL10n.Wiki.chatEditTitleField,
        "WIKI_CHAT_EDIT_LINE": OrbitL10n.Wiki.chatEditLine,
        "WIKI_CHAT_CANCEL": OrbitL10n.Wiki.cancel,
        "WIKI_SEE_CHANGES_SAME": OrbitL10n.Wiki.chatSeeChangesSame,
        "WIKI_SEE_CHANGES_NONE": OrbitL10n.Wiki.chatSeeChangesNone,
        "WIKI_SEE_CHANGES_FAILED": OrbitL10n.Wiki.chatSeeChangesFailed,
        "WIKI_ACTIVITY_DOCS": OrbitL10n.Wiki.chatActivityDocs,
    ]

    /// Every `WIKI_*` string the web lib exports, by its name: the contract's it takes and its own.
    public static var web: [String: String] {
        webKeys.mapValues { OrbitL10n(.en).t($0) }
    }
}
