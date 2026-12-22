import Foundation

// The review mode's words and readings for the native pages (criterion 8) — the Swift half of the
// web's `src/web/src/lib/wikiReviewMode.ts`: the Wiki settings page, the Auto / Unreviewed /
// Web-derived marks an entry wears, the owner's Confirm and Reject, one run's page with its Revert,
// and the answers a challenge card offers.
//
// ONE SET OF SENTENCES FOR BOTH CLIENTS. `WikiReviewModeCopyParityTests` looks every constant below
// up in the web source it mirrors, and proves the readings against the cases in
// `src/shared/src/wiki-review-mode.fixture.json`, which the web's own test reads too — the two ends
// share no compiler, so this is what keeps a sentence reworded at one end from simply never
// appearing at the other. The words are the owner-confirmed mocks' (docs/mocks/wiki 17–20).
//
// Pure, with no SwiftUI, so it is tested on Linux like the rest of this directory.

/// Every sentence the review mode's pages say. The web constant each one mirrors is named beside it.
public enum WikiModeCopy {
    // MARK: Wiki settings (mocks 19–20)

    public static func settings(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.settings) }
    public static var settings: String { settings(OrbitL10n(.en)) }                                       // WIKI_SETTINGS
    public static func settingsTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.settingsTitle) }
    public static var settingsTitle: String { settingsTitle(OrbitL10n(.en)) }                             // WIKI_SETTINGS_TITLE
    public static func reviewMode(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reviewMode) }
    public static var reviewMode: String { reviewMode(OrbitL10n(.en)) }                                   // WIKI_REVIEW_MODE
    public static func reviewModeHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reviewModeHint) }
    public static var reviewModeHint: String { reviewModeHint(OrbitL10n(.en)) }                           // WIKI_REVIEW_MODE_HINT
    public static func reviewModeLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reviewModeLead) }
    public static var reviewModeLead: String { reviewModeLead(OrbitL10n(.en)) }                           // WIKI_REVIEW_MODE_LEAD
    public static func modeDefault(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.modeDefault) }
    public static var modeDefault: String { modeDefault(OrbitL10n(.en)) }                                 // WIKI_MODE_DEFAULT

    // The Workspaces section (mock 38).
    public static func workspaces(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.workspaces) }
    public static var workspaces: String { workspaces(OrbitL10n(.en)) }                                   // WIKI_WORKSPACES
    public static func workspacesLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.workspacesLead) }
    public static var workspacesLead: String { workspacesLead(OrbitL10n(.en)) }                           // WIKI_WORKSPACES_LEAD
    public static func workspaceLeftOut(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.workspaceLeftOut) }
    public static var workspaceLeftOut: String { workspaceLeftOut(OrbitL10n(.en)) }                       // WIKI_WORKSPACE_LEFT_OUT
    public static func workspacesJoin(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.workspacesJoin) }
    public static var workspacesJoin: String { workspacesJoin(OrbitL10n(.en)) }                           // WIKI_WORKSPACES_JOIN
    public static func workspacesJoinNoRepository(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.workspacesJoinNoRepository) }
    public static var workspacesJoinNoRepository: String { workspacesJoinNoRepository(OrbitL10n(.en)) }   // WIKI_WORKSPACES_JOIN_NO_REPOSITORY
    public static func workspacesEmpty(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.workspacesEmpty) }
    public static var workspacesEmpty: String { workspacesEmpty(OrbitL10n(.en)) }                         // WIKI_WORKSPACES_EMPTY
    public static func addWorkspace(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.addWorkspace) }
    public static var addWorkspace: String { addWorkspace(OrbitL10n(.en)) }                               // WIKI_ADD_WORKSPACE
    public static func addWorkspaceGroup(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.addWorkspaceGroup) }
    public static var addWorkspaceGroup: String { addWorkspaceGroup(OrbitL10n(.en)) }                     // WIKI_ADD_WORKSPACE_GROUP

    // MARK: Trash (docs/mocks/wiki-trash): the foot of the page, the question Move to Trash asks, and Trash itself

    public static func dangerZone(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.dangerZone) }
    public static var dangerZone: String { dangerZone(OrbitL10n(.en)) }                                   // WIKI_DANGER_ZONE
    public static func trashTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashTitle) }
    public static var trashTitle: String { trashTitle(OrbitL10n(.en)) }                                   // WIKI_TRASH_TITLE
    public static func trashOpen(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashOpen) }
    public static var trashOpen: String { trashOpen(OrbitL10n(.en)) }                                     // WIKI_TRASH_OPEN
    public static func trashConfirm(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashConfirm) }
    public static var trashConfirm: String { trashConfirm(OrbitL10n(.en)) }                               // WIKI_TRASH_CONFIRM
    public static func trashNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashNote) }
    public static var trashNote: String { trashNote(OrbitL10n(.en)) }                                     // WIKI_TRASH_NOTE
    public static func trashLeaves(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashLeaves) }
    public static var trashLeaves: String { trashLeaves(OrbitL10n(.en)) }                                 // WIKI_TRASH_LEAVES
    public static func trashKept(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashKept) }
    public static var trashKept: String { trashKept(OrbitL10n(.en)) }                                     // WIKI_TRASH_KEPT
    /// What an alert titles a refusal; the web says one inside its dialog, with no title.
    public static func trashFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashFailed) }
    public static var trashFailed: String { trashFailed(OrbitL10n(.en)) }
    public static func trashQuestion(_ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.trashQuestion, ["name": .text(name)])
    }
    public static func movedToTrash(_ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.movedToTrash, ["name": .text(name)])
    }
    /// What a wiki with a repository does while it is in Trash: the next session on the repository makes a new one.
    public static func trashComesBack(_ repository: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.trashComesBack, ["repository": .text(repository)])
    }
    /// What the question says Trash keeps (`wikiTrashBody`). `entries` is nil when the health read has not answered:
    /// the sentence still says what stays, with no number in it.
    public static func trashBody(entries: Int?, documents: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let hasDocs = documents > 0
        let docs = hasDocs ? WikiCopy.documentCount(documents, l10n: l10n) : ""
        guard let entries else {
            return hasDocs
                ? l10n.t(OrbitL10n.Wiki.trashBodyUnknownEntriesAndDocs, ["docs": .text(docs)])
                : l10n.t(OrbitL10n.Wiki.trashBodyUnknownEntries)
        }
        if entries > 0 {
            if hasDocs {
                return l10n.t(OrbitL10n.Wiki.trashBodyEntriesAndDocs, [
                    "entries": .text(WikiArticleCopy.entryCount(entries, l10n: l10n)),
                    "docs": .text(docs),
                ])
            }
            return l10n.t(OrbitL10n.Wiki.trashBodyEntries, [
                "count": .number(entries),
                "formatted": .text(WikiArticleCopy.count(entries, l10n: l10n)),
            ])
        }
        if hasDocs {
            return l10n.t(OrbitL10n.Wiki.trashBodyDocs, [
                "count": .number(documents),
                "formatted": .text(WikiArticleCopy.count(documents, l10n: l10n)),
            ])
        }
        return l10n.t(OrbitL10n.Wiki.trashBodyEmpty)
    }
    /// The question's whole message: that it leaves at once, what Trash keeps, what a repository's wiki does meanwhile,
    /// and what stays.
    public static func trashMessage(entries: Int?, documents: Int, repository: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        [trashLeaves(l10n), trashBody(entries: entries, documents: documents, l10n: l10n),
         repository.map { trashComesBack($0, l10n: l10n) }, trashKept(l10n)]
            .compactMap { $0 }
            .joined(separator: "\n\n")
    }

    // The ways to Trash: Wiki settings' row, the space menu's item, and the empty Wiki's line.
    public static func trashOpenTrash(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashOpenTrash) }
    public static var trashOpenTrash: String { trashOpenTrash(OrbitL10n(.en)) }                           // WIKI_TRASH_OPEN_TRASH
    /// `1 wiki is in Trash.`, where the Wiki says it has none (`wikiTrashHoldsWhenEmpty`).
    public static func trashHoldsWhenEmpty(_ wikis: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.trashHoldsWhenEmpty, ["count": .number(wikis), "formatted": .text(WikiArticleCopy.count(wikis, l10n: l10n))])
    }
    /// `1 wiki`, beside the word Trash on Wiki settings' row (`wikiTrashRowCount`).
    public static func trashRowCount(_ wikis: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.trashRowCount, ["count": .number(wikis), "formatted": .text(WikiArticleCopy.count(wikis, l10n: l10n))])
    }

    // Trash itself.
    public static func trashPageTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashPageTitle) }
    public static var trashPageTitle: String { trashPageTitle(OrbitL10n(.en)) }                           // WIKI_TRASH_PAGE_TITLE
    public static func trashPageLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashPageLead) }
    public static var trashPageLead: String { trashPageLead(OrbitL10n(.en)) }                             // WIKI_TRASH_PAGE_LEAD
    public static func trashPageEmpty(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashPageEmpty) }
    public static var trashPageEmpty: String { trashPageEmpty(OrbitL10n(.en)) }                           // WIKI_TRASH_PAGE_EMPTY
    public static func trashRestore(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashRestore) }
    public static var trashRestore: String { trashRestore(OrbitL10n(.en)) }                               // WIKI_TRASH_RESTORE
    public static func trashDeletePermanently(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashDeletePermanently) }
    public static var trashDeletePermanently: String { trashDeletePermanently(OrbitL10n(.en)) }           // WIKI_TRASH_DELETE_PERMANENTLY
    /// A row's swipe on iOS: the same press as the Mac menu's Delete permanently…, which asks first.
    public static func trashDeleteSwipe(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashDeleteSwipe) }
    public static var trashDeleteSwipe: String { trashDeleteSwipe(OrbitL10n(.en)) }
    public static func restored(_ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.restored, ["name": .text(name)])
    }
    /// What an alert titles a refused restore; its message is the server's own sentence.
    public static func trashRestoreFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.restoreFailed) }
    public static var trashRestoreFailed: String { trashRestoreFailed(OrbitL10n(.en)) }
    /// One wiki's line in Trash (`wikiTrashRowLine`): when it was moved, what it holds, and when it goes.
    public static func trashRowLine(deletedAt: String, purgeAt: String, entries: Int, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let moved = WikiModeLogic.monthDayYear(deletedAt, timeZone: timeZone, l10n: l10n) ?? ""
        let purged = WikiModeLogic.monthDayYear(purgeAt, timeZone: timeZone, l10n: l10n) ?? ""
        return l10n.t(OrbitL10n.Wiki.trashRowLine, [
            "deleted": .text(moved),
            "entries": .text(WikiArticleCopy.entryCount(entries, l10n: l10n)),
            "purge": .text(purged),
        ])
    }
    public static func trashPurgeQuestion(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashPurgeQuestion) }
    public static var trashPurgeQuestion: String { trashPurgeQuestion(OrbitL10n(.en)) }                   // WIKI_TRASH_PURGE_QUESTION
    public static func trashPurgeConfirm(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.trashPurgeConfirm) }
    public static var trashPurgeConfirm: String { trashPurgeConfirm(OrbitL10n(.en)) }                     // WIKI_TRASH_PURGE_CONFIRM
    /// What an alert titles a refused permanent delete.
    public static func trashPurgeFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.purgeFailed) }
    public static var trashPurgeFailed: String { trashPurgeFailed(OrbitL10n(.en)) }
    /// What Delete permanently says it takes (`wikiTrashPurgeBody`), as the session Trash's own question does.
    public static func trashPurgeBody(entries: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if entries == 0 { return l10n.t(OrbitL10n.Wiki.trashPurgeBodyEmpty) }
        return l10n.t(OrbitL10n.Wiki.trashPurgeBodyEntries, [
            "count": .number(entries),
            "formatted": .text(WikiArticleCopy.count(entries, l10n: l10n)),
        ])
    }

    /// A mode's name (`WIKI_MODE_LABELS`). Empty for one this build does not know.
    public static func modeLabel(_ mode: WikiReviewMode, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch mode {
        case .manual:    return l10n.t(OrbitL10n.Wiki.modeManual)
        case .tiered:    return l10n.t(OrbitL10n.Wiki.modeTiered)
        case .automatic: return l10n.t(OrbitL10n.Wiki.modeAutomatic)
        case .unknown:   return ""
        }
    }

    /// A mode's one sentence (`WIKI_MODE_NOTES`).
    public static func modeNote(_ mode: WikiReviewMode, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch mode {
        case .manual:    return l10n.t(OrbitL10n.Wiki.modeNoteManual)
        case .tiered:    return l10n.t(OrbitL10n.Wiki.modeNoteTiered)
        case .automatic: return l10n.t(OrbitL10n.Wiki.modeNoteAutomatic)
        case .unknown:   return ""
        }
    }

    public static func floorsLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.floorsLead) }
    public static var floorsLead: String { floorsLead(OrbitL10n(.en)) }                                   // WIKI_FLOORS_LEAD
    public static func floorsNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.floorsNote) }
    public static var floorsNote: String { floorsNote(OrbitL10n(.en)) }

    public static func maintenance(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.maintenance) }
    public static var maintenance: String { maintenance(OrbitL10n(.en)) }                                 // WIKI_MAINTENANCE
    public static func maintenanceName(_ l10n: OrbitL10n) -> String { WikiCopy.historyMaintenance(l10n) }
    public static var maintenanceName: String { maintenanceName(OrbitL10n(.en)) }                         // WIKI_MAINTENANCE_NAME
    public static func off(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.off) }
    public static var off: String { off(OrbitL10n(.en)) }                                                 // WIKI_OFF
    public static func on(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.on) }
    public static var on: String { on(OrbitL10n(.en)) }                                                   // WIKI_ON
    public static func setUp(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.setUp) }
    public static var setUp: String { setUp(OrbitL10n(.en)) }                                             // WIKI_SET_UP
    public static func setUpTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.setUpTitle) }
    public static var setUpTitle: String { setUpTitle(OrbitL10n(.en)) }                                   // WIKI_SET_UP_TITLE
    public static func status(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.status) }
    public static var status: String { status(OrbitL10n(.en)) }                                           // WIKI_STATUS
    public static func dailyLimit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.dailyLimit) }
    public static var dailyLimit: String { dailyLimit(OrbitL10n(.en)) }                                   // WIKI_DAILY_LIMIT
    public static func runsADayUnit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runsADayUnit) }
    public static var runsADayUnit: String { runsADayUnit(OrbitL10n(.en)) }                               // WIKI_RUNS_A_DAY
    public static func dailyLimitNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.dailyLimitNote) }
    public static var dailyLimitNote: String { dailyLimitNote(OrbitL10n(.en)) }
    public static func lookback(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.lookback) }
    public static var lookback: String { lookback(OrbitL10n(.en)) }                                       // WIKI_LOOKBACK
    public static func lookbackNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.lookbackNote) }
    public static var lookbackNote: String { lookbackNote(OrbitL10n(.en)) }
    public static func lookbackNow(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.lookbackNow) }
    public static var lookbackNow: String { lookbackNow(OrbitL10n(.en)) }                                 // WIKI_LOOKBACK_NOW
    public static func lookbackAll(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.lookbackAll) }
    public static var lookbackAll: String { lookbackAll(OrbitL10n(.en)) }                                 // WIKI_LOOKBACK_ALL
    public static func lookbackUnit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.lookbackUnit) }
    public static var lookbackUnit: String { lookbackUnit(OrbitL10n(.en)) }                               // WIKI_LOOKBACK_UNIT
    public static func cancel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.cancel) }
    public static var cancel: String { cancel(OrbitL10n(.en)) }                                           // WIKI_CANCEL
    public static func turnOn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.turnOn) }
    public static var turnOn: String { turnOn(OrbitL10n(.en)) }                                           // WIKI_TURN_ON
    public static func turnOff(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.turnOff) }
    public static var turnOff: String { turnOff(OrbitL10n(.en)) }                                         // WIKI_TURN_OFF
    /// Edit on the maintenance card. iOS opens a sheet from it, so its row says `Edit…` (mock 20 ③).
    public static func maintenanceEdit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.maintenanceEdit) }
    public static var maintenanceEdit: String { maintenanceEdit(OrbitL10n(.en)) }                         // WIKI_MAINTENANCE_EDIT
    public static func save(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.save) }
    public static var save: String { save(OrbitL10n(.en)) }                                               // WIKI_SAVE
    public static func noWorkspace(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noWorkspace) }
    public static var noWorkspace: String { noWorkspace(OrbitL10n(.en)) }                                 // WIKI_NO_WORKSPACE

    // MARK: maintenance as the server executes the wiki (mock 35 ①②, P9)

    public static func repoFrom(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.repoFrom) }
    public static var repoFrom: String { repoFrom(OrbitL10n(.en)) }                                       // WIKI_REPO_FROM
    public static func repoFromNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.repoFromNote) }
    public static var repoFromNote: String { repoFromNote(OrbitL10n(.en)) }
    public static func model(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.model) }
    public static var model: String { model(OrbitL10n(.en)) }                                             // WIKI_MODEL
    public static func modelNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.modelNote) }
    public static var modelNote: String { modelNote(OrbitL10n(.en)) }                                     // WIKI_MODEL_NOTE
    public static func maintenanceNoteServer(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.maintenanceNoteServer) }
    public static var maintenanceNoteServer: String { maintenanceNoteServer(OrbitL10n(.en)) }
    public static func privacyNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.privacyNote) }
    public static var privacyNote: String { privacyNote(OrbitL10n(.en)) }

    /// `8 runs a day` (`wikiRunsADay`).
    public static func runsADay(_ runs: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.runsADay, ["count": .number(runs)])
    }

    /// `Last 14 days`, `From now on`, `All history`: a look-back as its row and its picker say it (`wikiLookbackLabel`).
    public static func lookbackLabel(_ days: Int?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let days else { return lookbackAll(l10n) }
        if days == 0 { return lookbackNow(l10n) }
        return l10n.t(OrbitL10n.Wiki.lookbackDays, ["count": .number(days)])
    }

    // MARK: an entry's marks and the owner's answers (mocks 17–18)

    public static func confirm(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.confirm) }
    public static var confirm: String { confirm(OrbitL10n(.en)) }                                         // WIKI_CONFIRM
    public static func confirmed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.confirmed) }
    public static var confirmed: String { confirmed(OrbitL10n(.en)) }                                     // WIKI_CONFIRMED
    public static func rejected(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.rejected) }
    public static var rejected: String { rejected(OrbitL10n(.en)) }                                       // WIKI_REJECTED
    public static func rejectOnRecord(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.rejectOnRecord) }
    public static var rejectOnRecord: String { rejectOnRecord(OrbitL10n(.en)) }                           // WIKI_REJECT_ON_RECORD
    public static func notSentUnreviewed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.notSentUnreviewed) }
    public static var notSentUnreviewed: String { notSentUnreviewed(OrbitL10n(.en)) }                     // WIKI_NOT_SENT_UNREVIEWED
    public static func bannerAuto(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.bannerAuto) }
    public static var bannerAuto: String { bannerAuto(OrbitL10n(.en)) }
    public static func bannerUnreviewed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.bannerUnreviewed) }
    public static var bannerUnreviewed: String { bannerUnreviewed(OrbitL10n(.en)) }
    public static func bannerWebDerived(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.bannerWebDerived) }
    public static var bannerWebDerived: String { bannerWebDerived(OrbitL10n(.en)) }
    public static func cappedAtUnreviewed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.cappedAtUnreviewed) }
    public static var cappedAtUnreviewed: String { cappedAtUnreviewed(OrbitL10n(.en)) }                   // WIKI_CAPPED_AT_UNREVIEWED

    /// A verdict as the bar's second line says it (`WIKI_VERDICT_WORDS`).
    public static func verdictWord(_ verdict: WikiVerificationVerdict, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch verdict {
        case .supported:   return l10n.t(OrbitL10n.Wiki.verdictSupported)
        case .partial:     return l10n.t(OrbitL10n.Wiki.verdictPartial)
        case .unsupported: return l10n.t(OrbitL10n.Wiki.verdictUnsupported)
        case .duplicate:   return l10n.t(OrbitL10n.Wiki.verdictDuplicate)
        case .unknown:     return ""
        }
    }

    // MARK: one run (mocks 17 ⑧, 18 ④⑤)

    public static func run(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runWord) }
    public static var run: String { run(OrbitL10n(.en)) }                                                 // WIKI_RUN
    public static func viewRun(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.viewRun) }
    public static var viewRun: String { viewRun(OrbitL10n(.en)) }                                         // WIKI_VIEW_RUN
    public static func revertRun(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.revertRun) }
    public static var revertRun: String { revertRun(OrbitL10n(.en)) }                                     // WIKI_REVERT_RUN
    public static func revertRunConfirm(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.revertRunConfirm) }
    public static var revertRunConfirm: String { revertRunConfirm(OrbitL10n(.en)) }                       // WIKI_REVERT_RUN_CONFIRM
    public static func revertTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.revertTitle) }
    public static var revertTitle: String { revertTitle(OrbitL10n(.en)) }                                 // WIKI_REVERT_TITLE
    public static func revertKeeps(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.revertKeeps) }
    public static var revertKeeps: String { revertKeeps(OrbitL10n(.en)) }
    public static func reverted(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reverted) }
    public static var reverted: String { reverted(OrbitL10n(.en)) }                                       // WIKI_REVERTED
    public static func openSession(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.openSession) }
    public static var openSession: String { openSession(OrbitL10n(.en)) }                                 // WIKI_OPEN_SESSION
    public static func runAdded(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runAdded) }
    public static var runAdded: String { runAdded(OrbitL10n(.en)) }                                       // WIKI_RUN_ADDED
    public static func runAmended(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runAmended) }
    public static var runAmended: String { runAmended(OrbitL10n(.en)) }                                   // WIKI_RUN_AMENDED
    public static func runReinforced(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runReinforced) }
    public static var runReinforced: String { runReinforced(OrbitL10n(.en)) }                             // WIKI_RUN_REINFORCED
    /// A group's rows past the first few (`wikiShowMore`, `WIKI_SHOW_LESS`).
    public static func showMore(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.showMore, ["count": .number(count)])
    }
    public static func showLess(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.showLess) }
    public static var showLess: String { showLess(OrbitL10n(.en)) }

    /// Who a run was (`WIKI_ORIGIN_WORDS`).
    public static func originWord(_ origin: WikiChangesetOrigin?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch origin {
        case .maintenance?: return WikiCopy.historyMaintenance(l10n)
        case .`import`?:    return l10n.t(OrbitL10n.Wiki.originImport)
        case .agent?:       return l10n.t(OrbitL10n.Wiki.originAgent)
        case .watch?:       return l10n.t(OrbitL10n.Wiki.originWatch)
        case .owner?:       return l10n.t(OrbitL10n.Wiki.originOwner)
        default:            return ""
        }
    }

    /// `Wiki maintenance · run` (`wikiRunKicker`).
    public static func runKicker(_ origin: WikiChangesetOrigin?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.runKicker, ["origin": .text(originWord(origin, l10n: l10n))])
    }
    /// `Applied 24 changes` (`wikiAppliedChanges`).
    public static func appliedChanges(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.appliedChanges, ["count": .number(count)])
    }
    public static func rejectedByCheck(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.rejectedByCheck, ["count": .number(count)])
    }
    public static func toReview(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.toReviewCount, ["count": .number(count)])
    }

    // MARK: a challenge's answers

    // The answers say what becomes of the entry (owner, 2026-11-07, docs/mocks/wiki-challenge-answers): Keep is
    // `reconfirm`, and the two that ask first end in an ellipsis. None of them is the card's filled answer. `amend`
    // and `retire` stay the words of the form and the dialog those two open, and of the After row.
    public static func reconfirm(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.reconfirm) }
    public static var reconfirm: String { reconfirm(OrbitL10n(.en)) }                                     // WIKI_RECONFIRM
    public static func amend(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.amend) }
    public static var amend: String { amend(OrbitL10n(.en)) }                                             // WIKI_AMEND
    public static func amendAnswer(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.amendAnswer) }
    public static var amendAnswer: String { amendAnswer(OrbitL10n(.en)) }                                 // WIKI_AMEND_ANSWER
    public static func retire(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.retire) }
    public static var retire: String { retire(OrbitL10n(.en)) }                                           // WIKI_RETIRE
    public static func retireAnswer(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.retireAnswer) }
    public static var retireAnswer: String { retireAnswer(OrbitL10n(.en)) }                               // WIKI_RETIRE_ANSWER
    /// The After row above the answers: what each one does to the entry.
    public static func afterKeep(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.challengeAfterKeep) }
    public static var afterKeep: String { afterKeep(OrbitL10n(.en)) }                                     // WIKI_CHALLENGE_AFTER_KEEP
    public static func afterAmend(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.challengeAfterAmend) }
    public static var afterAmend: String { afterAmend(OrbitL10n(.en)) }                                   // WIKI_CHALLENGE_AFTER_AMEND
    public static func afterRetire(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.challengeAfterRetire) }
    public static var afterRetire: String { afterRetire(OrbitL10n(.en)) }                                 // WIKI_CHALLENGE_AFTER_RETIRE
    public static func challengeWaits(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.challengeWaits) }
    public static var challengeWaits: String { challengeWaits(OrbitL10n(.en)) }                           // WIKI_CHALLENGE_WAITS
    public static func challenged(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.challenged) }
    public static var challenged: String { challenged(OrbitL10n(.en)) }                                   // WIKI_CHALLENGED
    public static func amendNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.amendNote) }
    public static var amendNote: String { amendNote(OrbitL10n(.en)) }
    /// `checked on main at 1588c3b` (`wikiCheckedOnMain`).
    public static func checkedOnMain(_ ref: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.checkedOnMain, ["ref": .text(WikiLogic.shortSha(ref))])
    }
}

public enum WikiModeLogic {
    // MARK: the settings page

    /// The settings page's sections, top to bottom — the web's order (`WIKI_SETTINGS_SECTIONS`).
    public enum SettingsSection: String, CaseIterable, Sendable {
        case reviewMode, workspaces, maintenance, trash

        public var title: String { title(OrbitL10n(.en)) }

        public func title(_ l10n: OrbitL10n) -> String {
            switch self {
            case .reviewMode:  return WikiModeCopy.reviewMode(l10n)
            case .workspaces:  return WikiModeCopy.workspaces(l10n)
            case .maintenance: return WikiModeCopy.maintenance(l10n)
            case .trash:       return WikiModeCopy.dangerZone(l10n)
            }
        }
    }

    /// The three modes, in the order both clients list them (`WIKI_MODE_ORDER`).
    public static let modes: [WikiReviewMode] = [.manual, .tiered, .automatic]
    /// The mode a space is made with, which the list tags `default` (`WIKI_DEFAULT_REVIEW_MODE`).
    public static let defaultMode: WikiReviewMode = .automatic

    /// The mode a space runs in: the one its settings name, and `manual` for one that names none — a
    /// space made before review modes existed (contract `space.settings.reviewMode.unset`).
    public static func mode(of settings: WikiSpaceSettings?) -> WikiReviewMode {
        guard let mode = settings?.reviewMode, mode != .unknown else { return .manual }
        return mode
    }

    /// What the page says when the space changed its own mode, while that is still its mode
    /// (`wikiModeFallback`).
    public static func modeFallback(_ settings: WikiSpaceSettings?, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let mode = mode(of: settings)
        let on = settings?.reviewModeChangedAt.flatMap { monthDay($0, timeZone: timeZone, l10n: l10n) }
        switch settings?.reviewModeChangedBy {
        case .verification? where mode == .tiered:
            return on.map { l10n.t(OrbitL10n.Wiki.modeFallbackVerificationOn, ["day": .text($0)]) }
                ?? l10n.t(OrbitL10n.Wiki.modeFallbackVerification)
        case .spotChecks? where mode == .manual:
            return on.map { l10n.t(OrbitL10n.Wiki.modeFallbackSpotChecksOn, ["day": .text($0)]) }
                ?? l10n.t(OrbitL10n.Wiki.modeFallbackSpotChecks)
        default:
            return nil
        }
    }

    private static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    private static func components(_ iso: String, timeZone: TimeZone) -> DateComponents? {
        guard let date = RelativeTime.parse(iso) else { return nil }
        return Calendar(identifier: .gregorian).dateComponents(in: timeZone, from: date)
    }

    private static func formattedDate(_ iso: String, timeZone: TimeZone, l10n: OrbitL10n, template: String) -> String? {
        guard let date = RelativeTime.parse(iso) else { return nil }
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = timeZone
        f.locale = Locale(identifier: l10n.language == .zhHans ? "zh_Hans" : "en_US")
        f.setLocalizedDateFormatFromTemplate(template)
        return f.string(from: date)
    }

    /// `Sep 27` (`wikiMonthDay`).
    public static func monthDay(_ iso: String, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let parts = components(iso, timeZone: timeZone), let month = parts.month, let day = parts.day else { return nil }
        if l10n.language == .zhHans {
            return formattedDate(iso, timeZone: timeZone, l10n: l10n, template: "MMMd") ?? "\(month)/\(day)"
        }
        return "\(months[month - 1]) \(day)"
    }

    /// `Nov 7, 2026`: a day in Trash (`trashDate`), formatted for `l10n.language` in the reader's time zone.
    public static func monthDayYear(_ iso: String, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let parts = components(iso, timeZone: timeZone), let month = parts.month, let day = parts.day,
              let year = parts.year else { return nil }
        if l10n.language == .zhHans {
            return formattedDate(iso, timeZone: timeZone, l10n: l10n, template: "yMMMd") ?? "\(year)-\(month)-\(day)"
        }
        return "\(months[month - 1]) \(day), \(year)"
    }

    /// `Sep 28, 07:41`: when a run was recorded (`wikiRunWhen`).
    public static func runWhen(_ iso: String, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let parts = components(iso, timeZone: timeZone), let month = parts.month, let day = parts.day,
              let hour = parts.hour, let minute = parts.minute else { return "" }
        let md = monthDay(iso, timeZone: timeZone, l10n: l10n) ?? "\(months[month - 1]) \(day)"
        return "\(md), \(String(format: "%02d", hour)):\(String(format: "%02d", minute))"
    }

    /// A workspace as the picker lists it: its name, and the runner it lives on (`wikiWorkspaceLabel`).
    public static func workspaceLabel(name: String?, runner: String?) -> String {
        let named = (name?.isEmpty == false ? name : nil) ?? "—"
        guard let runner, !runner.isEmpty else { return named }
        return "\(named) · \(runner)"
    }

    /// The three ways a look-back is picked, in the order both clients list them: none, some days, all of
    /// history (`WIKI_LOOKBACK_CHOICES`).
    public enum LookbackChoice: String, CaseIterable, Sendable {
        case now, days, all
    }

    /// The pick a look-back setting shows (`wikiLookbackChoice`).
    public static func lookbackChoice(_ days: Int?) -> LookbackChoice {
        guard let days else { return .all }
        return days == 0 ? .now : .days
    }

    /// The setting a pick writes: 0 from now on, nil all of history, and `days` for the days picked
    /// (`wikiLookbackDays`).
    public static func lookbackDays(_ choice: LookbackChoice, days: Int) -> Int? {
        switch choice {
        case .now:  return 0
        case .days: return days
        case .all:  return nil
        }
    }

    /// The days `Last … days` starts on: the setting's own when it looks back some days, else the default's
    /// (`wikiLookbackDaysOffered`).
    public static func lookbackDaysOffered(_ days: Int?) -> Int {
        if let days, days > 0 { return days }
        return WikiMaintenanceSettings.default.lookbackDays!
    }

    // MARK: an entry's marks

    /// Whether the owner's two answers apply: live, and applied by a mode with nobody vouching for it
    /// (`wikiEntryAnswerable`).
    public static func answerable(status: WikiEntryStatus?, trust: WikiTrust?) -> Bool {
        status == .active && (trust == .auto || trust == .unreviewed)
    }

    /// Confirm is for what agents are not sent yet; an Auto entry has Reject alone (`wikiCanConfirm`).
    public static func canConfirm(status: WikiEntryStatus?, trust: WikiTrust?) -> Bool {
        answerable(status: status, trust: trust) && trust == .unreviewed
    }

    /// The bar under an entry's head: its tone, its mark's word, and what that means for agents.
    public struct Banner: Equatable, Sendable {
        public let tone: WikiTone
        public let lead: String
        public let text: String

        public init(tone: WikiTone, lead: String, text: String) {
            self.tone = tone
            self.lead = lead
            self.text = text
        }
    }

    /// The bar an entry's page draws, or none for an entry no mode applied (`wikiMarkBanner`).
    public static func banner(status: WikiEntryStatus?, trust: WikiTrust?, tainted: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> Banner? {
        guard answerable(status: status, trust: trust) else { return nil }
        if tainted { return Banner(tone: .amber, lead: WikiCopy.webDerived(l10n), text: WikiModeCopy.bannerWebDerived(l10n)) }
        if trust == .auto { return Banner(tone: .green, lead: WikiCopy.trustLabel(.auto, l10n: l10n), text: WikiModeCopy.bannerAuto(l10n)) }
        return Banner(tone: .muted, lead: WikiCopy.trustLabel(.unreviewed, l10n: l10n), text: WikiModeCopy.bannerUnreviewed(l10n))
    }

    /// What Where it's used says first: an Unreviewed entry is not sent.
    public static func whereUsedNote(status: WikiEntryStatus?, trust: WikiTrust?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        status == .active && trust == .unreviewed ? WikiModeCopy.notSentUnreviewed(l10n) : nil
    }

    /// The bar's second line: who checked it and what they said, when known, then who applied it and
    /// when (`wikiCheckedLine`).
    public static func checkedLine(verdict: WikiVerificationVerdict?, model: String?, evidence: WikiVerificationEvidence? = nil,
                                   tainted: Bool, who: String?, when: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts: [String] = []
        if let verdict, let model {
            parts.append(l10n.t(OrbitL10n.Wiki.checkedBy, ["model": .text(model), "verdict": .text(WikiModeCopy.verdictWord(verdict, l10n: l10n))]))
            if tainted || evidenceCaps(evidence) { parts.append(WikiModeCopy.cappedAtUnreviewed(l10n)) }
        }
        if let who { parts.append(when.map { "\(who), \($0)" } ?? who) }
        return parts.joined(separator: " · ")
    }

    // MARK: one run

    /// Whether an op's effect stands from the run itself (`wikiOpApplied`).
    public static func opApplied(_ op: WikiChangesetOp) -> Bool {
        if op.decision == .autoApplied { return true }
        guard op.appliedByMode != nil else { return false }
        return (op.decision == .pending && op.spotCheck == true) || op.decision == .accepted || op.decision == .edited
    }

    /// Whether a changeset is a run a person can take back: some op of it was applied by its review mode,
    /// which its read says as `appliedByMode` and the timeline as each item's `changesetAppliedByMode`
    /// (`wikiIsRun`).
    public static func isRun(appliedByMode: WikiReviewMode?) -> Bool { appliedByMode != nil }

    public static func isRun(_ run: WikiChangesetView) -> Bool { isRun(appliedByMode: run.appliedByMode) }

    /// One entry a run changed, as its page lists it.
    public struct RunRow: Equatable, Sendable, Identifiable {
        public let op: WikiChangesetOp
        public let entryId: String?
        public let title: String
        public let summary: String
        /// The entry's trust as it stands now — none once it has ended — else what the op's verdict
        /// applied it with.
        public let trust: WikiTrust?
        public var id: String { op.id }
    }

    /// What one run did (`WikiRunSummary`): the server's counts, its entries grouped, and what Revert
    /// run… would undo.
    public struct RunSummary: Equatable, Sendable {
        public var applied = 0
        public var auto = 0
        public var unreviewed = 0
        public var rejectedByCheck = 0
        public var toReview = 0
        public var added: [RunRow] = []
        public var amended: [RunRow] = []
        public var reinforced: [RunRow] = []
        /// Whether the server says Revert run… would take anything back now.
        public var revertible = false
        public var revertAdds = 0
        public var revertAmends = 0
        public var revertRetires = 0
        public var revertSupersedes = 0

        /// How many changes the revert undoes, as its dialog says.
        public var revertTotal: Int { revertAdds + revertAmends + revertRetires + revertSupersedes }
    }

    /// One run as its read answers it: the server's counts and what Revert would undo, and its entries
    /// grouped Added / Amended / Reinforced (`wikiRunSummary`).
    public static func runSummary(_ run: WikiChangesetView) -> RunSummary {
        var byID: [String: WikiEntry] = [:]
        for entry in run.entries { byID[PublicID.storageKey(entry.id)] = entry }
        var summary = RunSummary()
        summary.applied = run.counts.applied
        summary.auto = run.counts.auto
        summary.unreviewed = run.counts.unreviewed
        summary.rejectedByCheck = run.counts.rejectedByCheck
        summary.toReview = run.counts.toReview
        summary.revertible = run.revertible
        summary.revertAdds = run.revert?.adds ?? 0
        summary.revertAmends = run.revert?.amends ?? 0
        summary.revertRetires = run.revert?.retires ?? 0
        summary.revertSupersedes = run.revert?.supersedes ?? 0
        for op in (run.changeset.ops ?? []).sorted(by: { ($0.seq ?? 0) < ($1.seq ?? 0) }) {
            guard opApplied(op) else { continue }
            let row = runRow(op, byID)
            switch op.op {
            case .add?:       summary.added.append(row)
            case .amend?:     summary.amended.append(row)
            case .reinforce?: summary.reinforced.append(row)
            default:          break
            }
        }
        return summary
    }

    /// A verdict that what it could read held at Unreviewed, whatever it said (`wikiEvidenceCaps`).
    private static func evidenceCaps(_ evidence: WikiVerificationEvidence?) -> Bool {
        evidence == .secondHand || evidence == .unreadable
    }

    private static func runRow(_ op: WikiChangesetOp, _ entries: [String: WikiEntry]) -> RunRow {
        let entryId = op.op == .add || op.op == .supersede ? (op.resultEntryId ?? op.entryId) : op.entryId
        let entry = entryId.flatMap { entries[PublicID.storageKey($0)] }
        let draft = op.payload?["entry"] ?? op.payload?["changes"]
        let verdictTrust: WikiTrust?
        switch op.verification?.verdict {
        case .supported?: verdictTrust = .auto
        case .partial?:   verdictTrust = .unreviewed
        default:          verdictTrust = nil
        }
        // An entry that has ended since (retired with its run, rejected) wears no mark.
        let trust: WikiTrust?
        if let entry { trust = entry.status == .active ? entry.trust : nil } else {
            let capped = op.tainted == true || evidenceCaps(op.verification?.evidence)
            trust = capped && verdictTrust != nil ? .unreviewed : verdictTrust
        }
        return RunRow(op: op, entryId: entryId,
                      title: entry?.title ?? draft?["title"]?.stringValue ?? "—",
                      summary: entry?.summary ?? draft?["summary"]?.stringValue ?? "",
                      trust: trust)
    }

    /// The run's counts in a line (`wikiRunCounts`).
    public static func runCounts(_ summary: RunSummary, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        var parts: [String] = []
        if summary.auto > 0 { parts.append(l10n.t(OrbitL10n.Wiki.runCountAuto, ["count": .number(summary.auto)])) }
        if summary.unreviewed > 0 { parts.append(l10n.t(OrbitL10n.Wiki.runCountUnreviewed, ["count": .number(summary.unreviewed)])) }
        if summary.rejectedByCheck > 0 { parts.append(WikiModeCopy.rejectedByCheck(summary.rejectedByCheck, l10n: l10n)) }
        if summary.toReview > 0 { parts.append(WikiModeCopy.toReview(summary.toReview, l10n: l10n)) }
        return parts
    }

    /// What the Revert dialog says it will do (`wikiRevertBody`).
    public static func revertBody(_ summary: RunSummary, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let total = summary.revertTotal
        var clauses: [String] = []
        if summary.revertAdds > 0 {
            clauses.append(l10n.t(OrbitL10n.Wiki.revertClauseAdded, ["count": .number(summary.revertAdds)]))
        }
        if summary.revertAmends > 0 {
            clauses.append(l10n.t(OrbitL10n.Wiki.revertClauseAmended, ["count": .number(summary.revertAmends)]))
        }
        if summary.revertRetires > 0 {
            clauses.append(l10n.t(OrbitL10n.Wiki.revertClauseRetired, ["count": .number(summary.revertRetires)]))
        }
        if summary.revertSupersedes > 0 {
            clauses.append(l10n.t(OrbitL10n.Wiki.revertClauseSuperseded, ["count": .number(summary.revertSupersedes)]))
        }
        if clauses.isEmpty {
            return l10n.t(OrbitL10n.Wiki.revertBodySimple, ["count": .number(total)])
        }
        let joined: String
        if clauses.count == 1 {
            joined = clauses[0]
        } else {
            joined = l10n.t(OrbitL10n.Wiki.listJoinAnd, [
                "head": .text(clauses.dropLast().joined(separator: ", ")),
                "tail": .text(clauses.last!),
            ])
        }
        if (summary.revertRetires > 0 || summary.revertSupersedes > 0) && summary.revertAdds == 0 && summary.revertAmends == 0 {
            return l10n.t(OrbitL10n.Wiki.revertBodyRestored, ["count": .number(total), "clauses": .text(joined)])
        }
        return l10n.t(OrbitL10n.Wiki.revertBodyStandard, ["count": .number(total), "clauses": .text(joined)])
    }

    // MARK: Recently changed

    /// A row of Recently changed: one op, or every op of a run, which opens by its changeset's id
    /// (`WikiRecentRow`).
    public enum RecentRow: Equatable, Sendable, Identifiable {
        case op(WikiTimelineItem)
        case run(changesetId: String, origin: WikiChangesetOrigin?, at: String?, items: [WikiTimelineItem])

        public var id: String {
            switch self {
            case .op(let item):                       return "op:\(item.opId)"
            case .run(let changesetId, _, _, _):      return "run:\(PublicID.storageKey(changesetId))"
            }
        }
    }

    /// The feed with every run folded into one row at the place of its newest change, by the changeset
    /// each item names; an op of no run stays a row of its own (`wikiRecentRows`).
    public static func recentRows(_ items: [WikiTimelineItem]) -> [RecentRow] {
        var rows: [RecentRow] = []
        var at: [String: Int] = [:]
        for item in items {
            guard let changesetId = item.changesetId, isRun(appliedByMode: item.changesetAppliedByMode) else {
                rows.append(.op(item))
                continue
            }
            let key = PublicID.storageKey(changesetId)
            if let index = at[key], case .run(let id, let origin, let when, let held) = rows[index] {
                rows[index] = .run(changesetId: id, origin: origin, at: when, items: held + [item])
                continue
            }
            at[key] = rows.count
            rows.append(.run(changesetId: changesetId, origin: item.origin, at: item.at, items: [item]))
        }
        return rows
    }

    // MARK: a challenge

    /// One anchor that no longer holds, in the words the server's own challenge reason uses.
    public struct BrokenAnchor: Equatable, Sendable {
        public let state: WikiAnchorState
        public let label: String

        public init(state: WikiAnchorState, label: String) {
            self.state = state
            self.label = label
        }
    }

    /// The anchors a challenge is about: every one whose last check found it changed or missing
    /// (`wikiBrokenAnchors`).
    public static func brokenAnchors(_ anchors: [WikiAnchor]?, l10n: OrbitL10n = OrbitL10n(.en)) -> [BrokenAnchor] {
        (anchors ?? []).compactMap { anchor in
            guard let state = anchor.check?.state, state == .changed || state == .missing else { return nil }
            return BrokenAnchor(state: state, label: anchorWords(anchor, l10n: l10n))
        }
    }

    /// `path src/a.ts`, `symbol foo in src/a.ts`, `commit 1588c3b` (`wikiAnchorWords`).
    public static func anchorWords(_ anchor: WikiAnchor, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch anchor.type {
        case .path?:   return l10n.t(OrbitL10n.Wiki.anchorPath, ["path": .text(anchor.path ?? "")])
        case .symbol?: return l10n.t(OrbitL10n.Wiki.anchorSymbolIn, ["symbol": .text(anchor.symbol ?? ""), "path": .text(anchor.path ?? "")])
        case .commit?: return l10n.t(OrbitL10n.Wiki.anchorCommit, ["sha": .text(WikiLogic.shortSha(anchor.sha ?? ""))])
        default:       return l10n.t(OrbitL10n.Wiki.anchorUnknown, ["type": .text(anchor.type?.rawValue ?? "unknown")])
        }
    }

    /// The ref the broken anchors were checked on — the newest check among them (`wikiChallengeRef`).
    public static func challengeRef(_ anchors: [WikiAnchor]?) -> String? {
        (anchors ?? [])
            .compactMap(\.check)
            .filter { $0.state == .changed || $0.state == .missing }
            .sorted { ($0.at ?? "") > ($1.at ?? "") }
            .first?.ref
    }

    /// Whether a challenge can be answered with Amend…: every kind but a decision, which is superseded and never
    /// amended (contract `kinds.decision.amendable`: the server refuses its amend with WIKI_SCHEMA). An entry not
    /// read yet, or of a kind this build does not know, keeps the answer and leaves the refusal to the server.
    public static func amendable(_ kind: WikiEntryKind?) -> Bool {
        kind != .decision
    }

    /// One line of a challenge's After row: an answer's word and what it does to the entry.
    public struct AfterLine: Equatable, Sendable {
        public let answer: String
        public let effect: String
        /// Retire's line, whose word is drawn in the destructive colour.
        public let destructive: Bool

        public init(answer: String, effect: String, destructive: Bool = false) {
            self.answer = answer
            self.effect = effect
            self.destructive = destructive
        }
    }

    /// The After row above a challenge's answers, in their order: Keep, Amend (only when the kind can be amended),
    /// Retire — so a decision's card says two.
    public static func challengeAfter(kind: WikiEntryKind?, l10n: OrbitL10n = OrbitL10n(.en)) -> [AfterLine] {
        var lines = [AfterLine(answer: WikiModeCopy.reconfirm(l10n), effect: WikiModeCopy.afterKeep(l10n))]
        if amendable(kind) { lines.append(AfterLine(answer: WikiModeCopy.amend(l10n), effect: WikiModeCopy.afterAmend(l10n))) }
        lines.append(AfterLine(answer: WikiModeCopy.retire(l10n), effect: WikiModeCopy.afterRetire(l10n), destructive: true))
        return lines
    }
}

/// One row of a run's page: the head, the counts, then one group per change kind that has entries.
/// The page's List draws one row per case through one ForEach, so an empty group is absent from the
/// array rather than an `if` inside it.
public enum WikiRunPageListRow: Equatable, Sendable, Identifiable {
    case head
    case counts
    case group(title: String, rows: [WikiModeLogic.RunRow])

    public var id: String {
        switch self {
        case .head: "head"
        case .counts: "counts"
        case .group(let title, _): "group:\(title)"
        }
    }
}

public enum WikiRunPageListLogic {
    public static func rows(_ summary: WikiModeLogic.RunSummary, l10n: OrbitL10n = OrbitL10n(.en)) -> [WikiRunPageListRow] {
        var rows: [WikiRunPageListRow] = [.head, .counts]
        let groups = [(WikiModeCopy.runAdded(l10n), summary.added),
                      (WikiModeCopy.runAmended(l10n), summary.amended),
                      (WikiModeCopy.runReinforced(l10n), summary.reinforced)]
        for (title, entries) in groups where !entries.isEmpty {
            rows.append(.group(title: title, rows: entries))
        }
        return rows
    }
}
