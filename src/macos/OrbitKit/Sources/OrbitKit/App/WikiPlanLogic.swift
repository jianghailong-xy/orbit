import Foundation

// The Wiki's plan on the native pages (criterion 10 revised 2026-09-28 and criterion 11, mocks 22 and 26) —
// the Swift half of the web's `src/web/src/lib/wikiPlan.ts`: the plan page — the version shown and its
// history, the job that drafts it or writes its documents, the gate's report, the categories and documents
// with every section's material, the changes a maintenance run proposed, Redraft… and Edit — and the plan's
// banner on the home.
//
// Every sentence is a constant or a function here, because `WikiPlanCopyParityTests` looks each one up in
// the web source; every reading is proved against the `plan` cases of `src/shared/src/wiki-docs.fixture.json`,
// which the web's `lib/wikiPlan.test.ts` reads too.
//
// TWO SHAPES OF A PLAN, as on the web: a stored version is read back with ids, positions and its projects
// resolved, and read into `Shown` for the page. An owner's edit goes the other way, in the DRAFT's shape (no
// ids or positions, a session condition's projects by id) — never as it was read back.

/// Every sentence the plan pages say. The web's constant each one mirrors is named beside it.
public enum WikiPlanCopy {
    public static func title(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.directoryPlan) }                  // WIKI_PLAN_TITLE
    public static var title: String { title(OrbitL10n(.en)) }
    public static func redraft(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planRedraft) }                  // WIKI_PLAN_REDRAFT
    public static var redraft: String { redraft(OrbitL10n(.en)) }
    public static func confirm(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planConfirm) }                  // WIKI_PLAN_CONFIRM
    public static var confirm: String { confirm(OrbitL10n(.en)) }
    public static func draft(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planDraft) }                      // WIKI_PLAN_DRAFT
    public static var draft: String { draft(OrbitL10n(.en)) }
    public static func open(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planOpen) }                        // WIKI_PLAN_OPEN
    public static var open: String { open(OrbitL10n(.en)) }
    public static func edit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planEdit) }                        // WIKI_PLAN_EDIT
    public static var edit: String { edit(OrbitL10n(.en)) }
    public static func accept(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planAccept) }                    // WIKI_PLAN_ACCEPT
    public static var accept: String { accept(OrbitL10n(.en)) }
    public static func reject(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planReject) }                    // WIKI_PLAN_REJECT
    public static var reject: String { reject(OrbitL10n(.en)) }
    public static func cancel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.cancel) }                        // WIKI_PLAN_CANCEL
    public static var cancel: String { cancel(OrbitL10n(.en)) }
    public static func viewRun(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planViewRun) }                  // WIKI_PLAN_VIEW_RUN
    public static var viewRun: String { viewRun(OrbitL10n(.en)) }
    public static func setUp(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSetUp) }                      // WIKI_PLAN_SET_UP
    public static var setUp: String { setUp(OrbitL10n(.en)) }
    public static func viewRunners(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planViewRunners) }          // WIKI_PLAN_VIEW_RUNNERS
    public static var viewRunners: String { viewRunners(OrbitL10n(.en)) }
    /// The empty page (mock 22 ①).
    public static func none(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planNone) }                        // WIKI_PLAN_NONE
    public static var none: String { none(OrbitL10n(.en)) }
    public static func emptyTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planEmptyTitle) }            // WIKI_PLAN_EMPTY_TITLE
    public static var emptyTitle: String { emptyTitle(OrbitL10n(.en)) }
    public static func documents(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planDocuments) }              // WIKI_PLAN_DOCUMENTS
    public static var documents: String { documents(OrbitL10n(.en)) }
    public static func inForce(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planInForce) }                  // WIKI_PLAN_IN_FORCE
    public static var inForce: String { inForce(OrbitL10n(.en)) }
    /// The job's card (mock 22 ⑩).
    public static func queued(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planQueued) }                    // WIKI_PLAN_QUEUED
    public static var queued: String { queued(OrbitL10n(.en)) }
    public static func drafting(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planDrafting) }                // WIKI_PLAN_DRAFTING
    public static var drafting: String { drafting(OrbitL10n(.en)) }
    public static func held(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planHeld) }                        // WIKI_PLAN_HELD
    public static var held: String { held(OrbitL10n(.en)) }
    public static func ready(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planReady) }                      // WIKI_PLAN_READY
    public static var ready: String { ready(OrbitL10n(.en)) }
    public static func passed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planPassed) }                    // WIKI_PLAN_PASSED
    public static var passed: String { passed(OrbitL10n(.en)) }
    public static func writing(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planWriting) }                  // WIKI_PLAN_WRITING
    public static var writing: String { writing(OrbitL10n(.en)) }
    public static func writingNow(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planWritingNow) }            // WIKI_PLAN_WRITING_NOW
    public static var writingNow: String { writingNow(OrbitL10n(.en)) }
    public static func jobFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planJobFailed) }              // WIKI_PLAN_JOB_FAILED
    public static var jobFailed: String { jobFailed(OrbitL10n(.en)) }
    public static func redraftFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planRedraftFailed) }      // WIKI_PLAN_REDRAFT_FAILED
    public static var redraftFailed: String { redraftFailed(OrbitL10n(.en)) }
    public static func buildFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planBuildFailed) }          // WIKI_PLAN_BUILD_FAILED
    public static var buildFailed: String { buildFailed(OrbitL10n(.en)) }
    public static func queuedText(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planQueuedText) }            // WIKI_PLAN_QUEUED_TEXT
    public static var queuedText: String { queuedText(OrbitL10n(.en)) }
    public static func writingSoon(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planWritingSoon) }          // WIKI_PLAN_WRITING_SOON
    public static var writingSoon: String { writingSoon(OrbitL10n(.en)) }
    /// A document's fields (mock 22 ③).
    public static func question(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.docQuestion) }                 // WIKI_PLAN_QUESTION
    public static var question: String { question(OrbitL10n(.en)) }
    public static func writtenFor(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.docWrittenFor) }             // WIKI_PLAN_WRITTEN_FOR
    public static var writtenFor: String { writtenFor(OrbitL10n(.en)) }
    public static func covers(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.docCovers) }                     // WIKI_PLAN_COVERS
    public static var covers: String { covers(OrbitL10n(.en)) }
    public static func notCovered(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.docNotCovered) }             // WIKI_PLAN_NOT_COVERED
    public static var notCovered: String { notCovered(OrbitL10n(.en)) }
    public static func length(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planLength) }                    // WIKI_PLAN_LENGTH
    public static var length: String { length(OrbitL10n(.en)) }
    public static func protected(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planProtected) }              // WIKI_PLAN_PROTECTED
    public static var protected: String { protected(OrbitL10n(.en)) }
    public static func drawsOn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planDrawsOn) }                  // WIKI_PLAN_DRAWS_ON
    public static var drawsOn: String { drawsOn(OrbitL10n(.en)) }
    public static func sections(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSections) }                // WIKI_PLAN_SECTIONS
    public static var sections: String { sections(OrbitL10n(.en)) }
    public static func protectedNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planProtectedNote) }      // WIKI_PLAN_PROTECTED_NOTE
    public static var protectedNote: String { protectedNote(OrbitL10n(.en)) }
    public static func notProtectedNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planNotProtectedNote) } // WIKI_PLAN_NOT_PROTECTED_NOTE
    public static var notProtectedNote: String { notProtectedNote(OrbitL10n(.en)) }
    /// A section's sources (mock 22 ④⑤).
    public static func sourceDocs(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSourceDocs) }            // WIKI_PLAN_SOURCE_DOCS
    public static var sourceDocs: String { sourceDocs(OrbitL10n(.en)) }
    public static func sourceCode(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSourceCode) }            // WIKI_PLAN_SOURCE_CODE
    public static var sourceCode: String { sourceCode(OrbitL10n(.en)) }
    public static func sourceContracts(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSourceContracts) }  // WIKI_PLAN_SOURCE_CONTRACTS
    public static var sourceContracts: String { sourceContracts(OrbitL10n(.en)) }
    public static func sourceSessions(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSourceSessionsShort) } // WIKI_PLAN_SOURCE_SESSIONS_SHORT
    public static var sourceSessions: String { sourceSessions(OrbitL10n(.en)) }
    public static func sessionProjects(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSessionProjects) }  // WIKI_PLAN_SESSION_PROJECTS
    public static var sessionProjects: String { sessionProjects(OrbitL10n(.en)) }
    public static func sessionTime(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSessionTime) }          // WIKI_PLAN_SESSION_TIME
    public static var sessionTime: String { sessionTime(OrbitL10n(.en)) }
    public static func sessionKeywords(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSessionKeywords) }  // WIKI_PLAN_SESSION_KEYWORDS
    public static var sessionKeywords: String { sessionKeywords(OrbitL10n(.en)) }
    public static func sessionAnchors(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSessionAnchors) }    // WIKI_PLAN_SESSION_ANCHORS
    public static var sessionAnchors: String { sessionAnchors(OrbitL10n(.en)) }
    public static func sessionKinds(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSessionKinds) }        // WIKI_PLAN_SESSION_KINDS
    public static var sessionKinds: String { sessionKinds(OrbitL10n(.en)) }
    public static func sessionTopics(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSessionTopics) }      // WIKI_PLAN_SESSION_TOPICS
    public static var sessionTopics: String { sessionTopics(OrbitL10n(.en)) }
    public static func sessionEvidence(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSessionEvidence) }  // WIKI_PLAN_SESSION_EVIDENCE
    public static var sessionEvidence: String { sessionEvidence(OrbitL10n(.en)) }
    public static func found(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planFound) }                      // WIKI_PLAN_FOUND
    public static var found: String { found(OrbitL10n(.en)) }
    public static func notFound(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planNotFound) }                // WIKI_PLAN_NOT_FOUND
    public static var notFound: String { notFound(OrbitL10n(.en)) }
    /// The changes proposed (mock 22 ⑥⑦).
    public static func changes(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planChanges) }                  // WIKI_PLAN_CHANGES
    public static var changes: String { changes(OrbitL10n(.en)) }
    public static func proposedBy(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planProposedBy) }            // WIKI_PLAN_PROPOSED_BY
    public static var proposedBy: String { proposedBy(OrbitL10n(.en)) }
    public static func why(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planWhy) }                          // WIKI_PLAN_WHY
    public static var why: String { why(OrbitL10n(.en)) }
    public static func change(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planChange) }                    // WIKI_PLAN_CHANGE
    public static var change: String { change(OrbitL10n(.en)) }
    public static func sources(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSources) }                  // WIKI_PLAN_SOURCES
    public static var sources: String { sources(OrbitL10n(.en)) }
    public static func from(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planFrom) }                        // WIKI_PLAN_FROM
    public static var from: String { from(OrbitL10n(.en)) }
    public static func check(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planCheck) }                      // WIKI_PLAN_CHECK
    public static var check: String { check(OrbitL10n(.en)) }
    public static func changeRejected(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planChangeRejected) }    // WIKI_PLAN_CHANGE_REJECTED
    public static var changeRejected: String { changeRejected(OrbitL10n(.en)) }
    public static func redraftAsked(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planRedraftAsked) }        // WIKI_PLAN_REDRAFT_ASKED
    public static var redraftAsked: String { redraftAsked(OrbitL10n(.en)) }
    public static func redraftAlready(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planRedraftAlready) }    // WIKI_PLAN_REDRAFT_ALREADY
    public static var redraftAlready: String { redraftAlready(OrbitL10n(.en)) }
    public static func acceptRefused(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planAcceptRefused) }      // WIKI_PLAN_ACCEPT_REFUSED
    public static var acceptRefused: String { acceptRefused(OrbitL10n(.en)) }
    /// Redraft… (mock 22 ⑧).
    public static func redraftTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planRedraftTitle) }        // WIKI_PLAN_REDRAFT_TITLE
    public static var redraftTitle: String { redraftTitle(OrbitL10n(.en)) }
    public static func redraftGo(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planRedraftGo) }              // WIKI_PLAN_REDRAFT_GO
    public static var redraftGo: String { redraftGo(OrbitL10n(.en)) }
    public static func redraftPlaceholder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planRedraftPlaceholder) } // WIKI_PLAN_REDRAFT_PLACEHOLDER
    public static var redraftPlaceholder: String { redraftPlaceholder(OrbitL10n(.en)) }
    /// Start over…: the ⋯ menu's item, and its confirmation.
    public static func more(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.more) }
    public static var more: String { more(OrbitL10n(.en)) }
    public static func startOver(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planStartOver) }              // WIKI_PLAN_START_OVER
    public static var startOver: String { startOver(OrbitL10n(.en)) }
    public static func startOverTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planStartOverTitle) }    // WIKI_PLAN_START_OVER_TITLE
    public static var startOverTitle: String { startOverTitle(OrbitL10n(.en)) }
    public static func startOverGo(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planStartOverGo) }          // WIKI_PLAN_START_OVER_GO
    public static var startOverGo: String { startOverGo(OrbitL10n(.en)) }
    /// Edit (mock 22 ⑨).
    public static func editTitleField(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planEditTitleField) }    // WIKI_PLAN_EDIT_TITLE_FIELD
    public static var editTitleField: String { editTitleField(OrbitL10n(.en)) }
    public static func editKind(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planEditKind) }                // WIKI_PLAN_EDIT_KIND
    public static var editKind: String { editKind(OrbitL10n(.en)) }
    public static func protectedSwitch(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planProtectedSwitch) }  // WIKI_PLAN_PROTECTED_SWITCH
    public static var protectedSwitch: String { protectedSwitch(OrbitL10n(.en)) }
    public static func addSection(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planAddSection) }            // WIKI_PLAN_ADD_SECTION
    public static var addSection: String { addSection(OrbitL10n(.en)) }
    public static func saveDraft(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planSaveDraft) }              // WIKI_PLAN_SAVE_DRAFT
    public static var saveDraft: String { saveDraft(OrbitL10n(.en)) }

    /// The references not found a draft's report lists on a phone before `Show N more` (`WIKI_PLAN_REFS_SHOWN_PHONE`).
    public static let refsShownPhone = 3
    /// The facts a change's From lists before `and N more` (`WIKI_PLAN_FACTS_SHOWN`).
    public static let factsShown = 2
    /// The length a section added in Edit is written to until the owner says otherwise (`WIKI_PLAN_NEW_SECTION_LENGTH`).
    public static let newSectionLength = 500
    /// What a reference not found was looked for in, by its kind: why the report lists it (`MISS_WHY`).
    public static func missWhy(_ kind: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch kind {
        case "file": return l10n.t(OrbitL10n.Wiki.planMissFile)
        case "docSection": return l10n.t(OrbitL10n.Wiki.planMissDocSection)
        case "symbol": return l10n.t(OrbitL10n.Wiki.planMissSymbol)
        case "contract": return l10n.t(OrbitL10n.Wiki.planMissContract)
        default: return ""
        }
    }
    public static var missWhy: [String: String] {
        [
            "file": missWhy("file"),
            "docSection": missWhy("docSection"),
            "symbol": missWhy("symbol"),
            "contract": missWhy("contract"),
        ]
    }

    /// A version as the head and the version menu name it: `v2` (`wikiPlanVersionLabel`).
    public static func versionLabel(_ version: Int) -> String { "v\(version)" }

    /// Who drafts the plan (`WIKI_PLAN_DRAFTER_SERVER`): the wiki-worker's System model, never the account's provider.
    /// Every sentence that names the drafter takes it (owner's call 2026-10-08).
    public static func drafterServer(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planDrafterServer) }      // WIKI_PLAN_DRAFTER_SERVER
    public static var drafterServer: String { drafterServer(OrbitL10n(.en)) }

    /// The empty page's sentence (`WIKI_PLAN_EMPTY_TEXT`).
    public static func emptyText(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planEmptyText) }              // WIKI_PLAN_EMPTY_TEXT
    public static var emptyText: String { emptyText(OrbitL10n(.en)) }

    /// Where a draft runs and how long it takes, under Draft plan: the plan's empty page says the sentence
    /// (`WIKI_PLAN_EMPTY_NOTE_SERVER`, owner's call 2026-10-08), Activity's Plan card the short one (`noteServer`,
    /// `WIKI_PLAN_NOTE_SERVER`).
    public static func noteServer(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planNoteServer) }            // WIKI_PLAN_NOTE_SERVER
    public static var noteServer: String { noteServer(OrbitL10n(.en)) }
    public static func emptyNoteServer(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.planEmptyNoteServer) }  // WIKI_PLAN_EMPTY_NOTE_SERVER
    public static var emptyNoteServer: String { emptyNoteServer(OrbitL10n(.en)) }

    public static func chars(_ length: WikiPlanRange, l10n: OrbitL10n = OrbitL10n(.en)) -> String {                 // wikiPlanChars
        if length.min == length.max {
            return l10n.t(OrbitL10n.Wiki.planCharsExact, ["count": .text(WikiArticleCopy.count(length.min, l10n: l10n))])
        }
        return l10n.t(OrbitL10n.Wiki.planCharsRange, [
            "min": .text(WikiArticleCopy.count(length.min, l10n: l10n)),
            "max": .text(WikiArticleCopy.count(length.max, l10n: l10n)),
        ])
    }
    public static func sectionChars(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {                         // wikiPlanSectionChars
        l10n.t(OrbitL10n.Wiki.planSectionChars, ["count": .text(WikiArticleCopy.count(n, l10n: l10n))])
    }
    public static func notFoundCount(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {                        // wikiPlanNotFoundCount
        l10n.t(OrbitL10n.Wiki.planNotFoundCount, ["count": .text(WikiArticleCopy.count(n, l10n: l10n))])
    }
    public static func changeCount(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {                          // wikiPlanChangeCount
        l10n.t(OrbitL10n.Wiki.planChangeCount, ["count": .number(n), "formatted": .text(WikiArticleCopy.count(n, l10n: l10n))])
    }
    public static func andMore(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {                              // wikiPlanAndMore
        l10n.t(OrbitL10n.Wiki.planAndMore, ["count": .text(WikiArticleCopy.count(n, l10n: l10n))])
    }
    public static func saveNote(_ next: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {                          // wikiPlanSaveNote
        l10n.t(OrbitL10n.Wiki.planSaveNote, ["next": .text("\(next)")])
    }
    public static func editTitle(_ number: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {                    // wikiPlanEditTitle
        l10n.t(OrbitL10n.Wiki.planEditTitle, ["number": .text(number)])
    }
    public static func confirmed(_ version: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {                      // wikiPlanConfirmed
        l10n.t(OrbitL10n.Wiki.planConfirmed, ["version": .text("\(version)")])
    }
    public static func changeAdded(_ version: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {                    // wikiPlanChangeAdded
        l10n.t(OrbitL10n.Wiki.planChangeAdded, ["version": .text("\(version)")])
    }
    public static func draftSaved(_ version: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {                     // wikiPlanDraftSaved
        l10n.t(OrbitL10n.Wiki.planDraftSaved, ["version": .text("\(version)")])
    }
    public static func protectedKept(_ numbers: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {             // wikiPlanProtectedKept
        l10n.t(OrbitL10n.Wiki.planProtectedKept, ["numbers": .text(numbers.joined(separator: " · "))])
    }

    /// A session condition's window: `2026-08-19 → now` (`wikiPlanTime`).
    public static func time(since: String?, until: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if since == nil && until == nil { return l10n.t(OrbitL10n.Wiki.planTimeAny) }
        return "\(since ?? l10n.t(OrbitL10n.Wiki.planTimeStart)) → \(until ?? l10n.t(OrbitL10n.Wiki.planTimeNow))"
    }

    /// The dialog's sentence (`wikiPlanRedraftNote`): what drafts it again, and from which version.
    public static func redraftNote(from: (version: Int, inForce: Bool)?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let from else { return l10n.t(OrbitL10n.Wiki.planRedraftNote) }
        if from.inForce {
            return l10n.t(OrbitL10n.Wiki.planRedraftNoteInForce, ["version": .text("\(from.version)")])
        }
        return l10n.t(OrbitL10n.Wiki.planRedraftNoteDraft, ["version": .text("\(from.version)")])
    }

    /// What Start over…'s confirmation says of what it costs (`wikiPlanStartOverText`).
    public static func startOverText(_ version: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.planStartOverText, ["version": .text("\(version)")])
    }
}

public enum WikiPlanLogic {
    // MARK: orders

    /// The plan page's blocks, top to bottom — the web phone's order (`WIKI_PLAN_PAGE_SECTIONS`).
    public enum PageSection: String, CaseIterable, Sendable {
        case crumb, title, meta, actions, job, gate, changes, documents
    }

    /// A document's own page (`WIKI_PLAN_DOC_SECTIONS`).
    public enum DocSection: String, CaseIterable, Sendable {
        case crumb, title, meta, fields, sections
    }

    /// A section's own page (`WIKI_PLAN_SECTION_SECTIONS`).
    public enum SectionSection: String, CaseIterable, Sendable {
        case crumb, title, meta, covers, sources
    }

    /// A change's card, top to bottom (`WIKI_PLAN_CHANGE_PARTS`).
    public enum ChangePart: String, CaseIterable, Sendable {
        case head, title, why, change, sources, from, check, actions
    }

    private static func counted(_ key: String, _ n: Int, _ l10n: OrbitL10n) -> String {
        l10n.t(key, ["count": .number(n), "formatted": .text(WikiArticleCopy.count(n, l10n: l10n))])
    }

    // MARK: a plan, as the page draws it

    public struct ShownSessions: Equatable, Sendable {
        public let projects: [(id: String?, title: String)]
        public let since: String?
        public let until: String?
        public let keywords: [String]
        public let anchorPaths: [String]
        public let entryKinds: [String]
        public let topics: [String]
        public let evidence: String

        public static func == (a: ShownSessions, b: ShownSessions) -> Bool {
            a.projects.map(\.id) == b.projects.map(\.id) && a.projects.map(\.title) == b.projects.map(\.title)
                && a.since == b.since && a.until == b.until && a.keywords == b.keywords && a.anchorPaths == b.anchorPaths
                && a.entryKinds == b.entryKinds && a.topics == b.topics && a.evidence == b.evidence
        }
    }

    public struct ShownSources: Equatable, Sendable {
        public let docs: [(path: String, section: String?)]
        public let code: [(path: String, symbols: [String])]
        public let contracts: [String]
        public let sessions: ShownSessions?

        public static func == (a: ShownSources, b: ShownSources) -> Bool {
            a.docs.map(\.path) == b.docs.map(\.path) && a.docs.map(\.section) == b.docs.map(\.section)
                && a.code.map(\.path) == b.code.map(\.path) && a.code.map(\.symbols) == b.code.map(\.symbols)
                && a.contracts == b.contracts && a.sessions == b.sessions
        }
    }

    public struct ShownSection: Equatable, Sendable {
        public let key: String?
        public let title: String
        public let kind: WikiPlanSectionKind
        public let covers: String
        public let length: Int
        public let sources: ShownSources
    }

    public struct ShownDoc: Equatable, Sendable, Identifiable {
        /// Its place in the plan's `docs`: what a gate error's path names it by (`plan.docs[12]`).
        public let index: Int
        public let number: String
        public let slug: String
        public let category: String
        public let title: String
        public let question: String
        public let audience: [String]
        public let scopeIn: [String]
        public let scopeOut: [(text: String, docs: [String])]
        public let length: WikiPlanRange
        public let protected: Bool
        public let sections: [ShownSection]
        /// The stored document, when the version is stored: what an edit starts from.
        public let stored: WikiPlanDoc?
        public var id: String { slug }

        public static func == (a: ShownDoc, b: ShownDoc) -> Bool {
            a.index == b.index && a.number == b.number && a.slug == b.slug && a.category == b.category && a.title == b.title
                && a.question == b.question && a.audience == b.audience && a.scopeIn == b.scopeIn
                && a.scopeOut.map(\.text) == b.scopeOut.map(\.text) && a.scopeOut.map(\.docs) == b.scopeOut.map(\.docs)
                && a.length == b.length && a.protected == b.protected && a.sections == b.sections && a.stored == b.stored
        }
    }

    public struct ShownCategory: Equatable, Sendable, Identifiable {
        public let key: String
        public let number: Int
        public let title: String
        public let question: String
        public let forAgents: Bool
        public let docs: [ShownDoc]
        public var id: String { key }
    }

    /// What the page shows: a stored version's status.
    public enum ShownStatus: String, Equatable, Sendable {
        case draft, confirmed, superseded

        /// The version menu's and the head's word (`WIKI_PLAN_STATUS_LABELS`).
        public func label(_ l10n: OrbitL10n) -> String {
            switch self {
            case .draft: return l10n.t(OrbitL10n.Wiki.planStatusDraft)
            case .confirmed: return l10n.t(OrbitL10n.Wiki.planStatusConfirmed)
            case .superseded: return l10n.t(OrbitL10n.Wiki.planStatusSuperseded)
            }
        }
        public var label: String { label(OrbitL10n(.en)) }
    }

    /// A version, read into the shape the page draws (`WikiPlanShown`).
    public struct Shown: Equatable, Sendable {
        public let version: Int
        public let status: ShownStatus
        public let origin: WikiPlanOrigin
        public let baseVersion: Int?
        public let proposalId: String?
        public let categories: [ShownCategory]
        /// In the plan's order.
        public let docs: [ShownDoc]
        public let target: WikiPlanRange
        public let gate: WikiPlanGateReport?
        public let repoCheck: WikiPlanRepoCheck?
        public let model: String?
        public let createdAt: String?
        public let confirmedAt: String?
        /// Who confirmed it; nil where maintenance did.
        public var confirmedByUserId: String? = nil
    }

    private struct DocRow {
        let index: Int, slug: String, category: String, title: String, question: String, audience: [String], scopeIn: [String]
        let scopeOut: [(text: String, docs: [String])], length: WikiPlanRange, protected: Bool, sections: [ShownSection], stored: WikiPlanDoc?
    }

    /// Number the documents the way the directory does: `<category number>.<place in the category>`.
    private static func numbered(_ categories: [(key: String, title: String, question: String, forAgents: Bool)],
                                 _ rows: [DocRow]) -> (categories: [ShownCategory], docs: [ShownDoc]) {
        var numberOf: [String: Int] = [:]
        for (i, category) in categories.enumerated() where numberOf[category.key] == nil { numberOf[category.key] = i + 1 }
        var placed: [String: Int] = [:]
        var docs: [ShownDoc] = []
        for row in rows {
            var number = "—"
            if let n = numberOf[row.category] {
                placed[row.category, default: 0] += 1
                number = "\(n).\(placed[row.category]!)"
            }
            docs.append(ShownDoc(index: row.index, number: number, slug: row.slug, category: row.category, title: row.title,
                                 question: row.question, audience: row.audience, scopeIn: row.scopeIn, scopeOut: row.scopeOut,
                                 length: row.length, protected: row.protected, sections: row.sections, stored: row.stored))
        }
        let shownCategories = categories.enumerated().map { i, category in
            ShownCategory(key: category.key, number: i + 1, title: category.title.isEmpty ? category.key : category.title,
                          question: category.question, forAgents: category.forAgents,
                          docs: docs.filter { $0.category == category.key && numberOf[category.key] == i + 1 })
        }
        return (shownCategories, docs)
    }

    private static func sessionsOf(_ sessions: WikiPlanSessionCondition?) -> ShownSessions? {
        guard let sessions else { return nil }
        return ShownSessions(projects: (sessions.projects ?? []).map { ($0.id, $0.title ?? $0.id) },
                             since: sessions.since, until: sessions.until, keywords: sessions.keywords ?? [],
                             anchorPaths: sessions.anchorPaths ?? [],
                             entryKinds: (sessions.entryKinds ?? []).map(\.rawValue), topics: sessions.topics ?? [],
                             evidence: sessions.evidence ?? "")
    }

    private static func shownStatus(_ status: WikiPlanStatus) -> ShownStatus {
        switch status {
        case .confirmed: return .confirmed
        case .superseded: return .superseded
        default: return .draft
        }
    }

    /// A stored version, as the page draws it (`wikiPlanFromVersion`).
    public static func fromVersion(_ version: WikiPlanVersion) -> Shown {
        let rows = (version.docs ?? []).enumerated().map { index, doc in
            DocRow(index: index, slug: doc.slug, category: doc.category, title: doc.title, question: doc.question ?? "",
                   audience: doc.audience ?? [], scopeIn: doc.scopeIn ?? [],
                   scopeOut: (doc.scopeOut ?? []).map { ($0.text, $0.docs ?? []) },
                   length: doc.length ?? WikiPlanRange(min: 0, max: 0), protected: doc.protected ?? false,
                   sections: (doc.sections ?? []).map { section in
                       ShownSection(key: section.key, title: section.title, kind: section.kind, covers: section.covers ?? "",
                                    length: section.length ?? 0,
                                    sources: ShownSources(docs: (section.sources?.docs ?? []).map { ($0.path, $0.section) },
                                                          code: (section.sources?.code ?? []).map { ($0.path, $0.symbols ?? []) },
                                                          contracts: (section.sources?.contracts ?? []).map(\.path),
                                                          sessions: sessionsOf(section.sources?.sessions)))
                   },
                   stored: doc)
        }
        let categories = (version.categories ?? []).map { ($0.key, $0.title ?? $0.key, $0.question ?? "", $0.forAgents ?? false) }
        let (shownCategories, docs) = numbered(categories.map { (key: $0.0, title: $0.1, question: $0.2, forAgents: $0.3) }, rows)
        return Shown(version: version.version, status: shownStatus(version.status), origin: version.origin ?? .maintenance,
                     baseVersion: version.baseVersion, proposalId: version.proposalId, categories: shownCategories, docs: docs,
                     target: version.target ?? WikiPlanRange(min: 20, max: 35), gate: version.gate, repoCheck: version.repoCheck,
                     model: version.model, createdAt: version.createdAt, confirmedAt: version.confirmedAt,
                     confirmedByUserId: version.confirmedByUserId)
    }

    /// The newest version the space has stored, draft or confirmed (`wikiPlanNewest`).
    public static func newest(_ state: WikiPlanState) -> WikiPlanVersion? { state.draft ?? state.confirmed }

    /// Whether Redraft can be sent (`wikiPlanRedraftReady`): a redraft reads the version stored, so it needs words;
    /// with none stored, it may go empty.
    public static func redraftReady(_ state: WikiPlanState, words: String) -> Bool {
        newest(state) == nil || !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// What Redraft's box opens holding (`wikiPlanRedraftWords`): the words of the run that failed.
    public static func redraftWords(_ state: WikiPlanState) -> String { failedJob(state)?.instructions ?? "" }

    /// The version Start over… would leave unread, or nil when the menu has no such item (`wikiPlanStartOver`): only
    /// with a version stored, and no draft job open. It sends the redraft with no instructions: a fresh draft.
    public static func startOver(_ state: WikiPlanState) -> Int? { openJob(state) == nil ? newest(state)?.version : nil }

    /// The job whose failure the page and the home still show (`wikiPlanFailedJob`): a draft or a revision
    /// that left no draft, with no version stored since it was asked for.
    public static func failedJob(_ state: WikiPlanState) -> WikiPlanJob? {
        guard let job = state.job, job.state == .failed, job.kind != .build else { return nil }
        if let newest = newest(state), let made = newest.createdAt.flatMap(RelativeTime.parse),
           let asked = job.requestedAt.flatMap(RelativeTime.parse), made > asked { return nil }
        return job
    }

    /// The draft or revision still on its way: queued, held or running (`wikiPlanOpenJob`).
    public static func openJob(_ state: WikiPlanState) -> WikiPlanJob? {
        guard let job = state.job, job.kind != .build, [.queued, .held, .running].contains(job.state) else { return nil }
        return job
    }

    /// Whether the plan's job is queued or running: no event says when one starts, so a page that says where it stands
    /// reads the plan again meanwhile (`wikiPlanQuery`'s `refetchInterval`).
    public static func jobUnderWay(_ state: WikiPlanState?) -> Bool {
        state?.job?.state == .queued || state?.job?.state == .running
    }

    /// The number the next version gets (`wikiPlanNextVersion`).
    public static func nextVersion(_ state: WikiPlanState) -> Int {
        max(state.confirmed?.version ?? 0, state.draft?.version ?? 0) + 1
    }

    /// What the page shows with no version asked for (`wikiPlanDefault`): the draft waiting, the version in
    /// force — or nothing, the empty page.
    public static func defaultShown(_ state: WikiPlanState) -> Shown? {
        if let draft = state.draft { return fromVersion(draft) }
        if let confirmed = state.confirmed { return fromVersion(confirmed) }
        return nil
    }

    /// What the shown version is held against (the plan page's `base`): a draft against the version in force.
    public static func base(of shown: Shown, in state: WikiPlanState) -> Shown? {
        guard shown.status == .draft else { return nil }
        return state.confirmed.map(fromVersion)
    }

    // MARK: the head

    private static func counts(_ shown: Shown, l10n: OrbitL10n) -> String {
        let sections = shown.docs.reduce(0) { $0 + $1.sections.count }
        return "\(counted(OrbitL10n.Wiki.categoryCount, shown.categories.count, l10n)) · "
            + "\(counted(OrbitL10n.Wiki.documentCount, shown.docs.count, l10n)) · "
            + counted(OrbitL10n.Wiki.sectionCount, sections, l10n)
    }

    /// The line under the head (`wikiPlanMeta`): where the version came from, the model and when, what it
    /// holds — and on the version in force, how far its documents are written.
    public static func meta(_ shown: Shown, job: WikiPlanJob?, docs: (written: Int, total: Int)?, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en),
                            reader: TeamAccounts.Reader? = nil) -> [String] {
        switch shown.status {
        case .confirmed:
            let day = shown.confirmedAt.flatMap { WikiModeLogic.monthDay($0, timeZone: timeZone, l10n: l10n) }
            let byMaintenance = shown.origin == .maintenance && shown.proposalId != nil
            let lead: String
            if byMaintenance {
                lead = day.map { l10n.t(OrbitL10n.Wiki.planConfirmedOnByMaintenance, ["day": .text($0)]) }
                    ?? l10n.t(OrbitL10n.Wiki.planConfirmedByMaintenance)
            } else {
                let name = reader?.decidedBy(shown.confirmedByUserId, l10n: l10n)
                lead = day.map { l10n.decided(OrbitL10n.Wiki.planConfirmedOnByYou, OrbitL10n.Wiki.planConfirmedOnByMember, by: name, ["day": .text($0)]) }
                    ?? l10n.decided(OrbitL10n.Wiki.planConfirmedByYou, OrbitL10n.Wiki.planConfirmedByMember, by: name)
            }
            var parts = [lead, counts(shown, l10n: l10n)]
            if let docs, docs.written < docs.total {
                parts.append(l10n.t(OrbitL10n.Wiki.planDocsWrittenProgress, [
                    "written": .text(WikiArticleCopy.count(docs.written, l10n: l10n)),
                    "left": .text(WikiArticleCopy.count(docs.total - docs.written, l10n: l10n)),
                ]))
            }
            return parts
        case .superseded:
            return [
                l10n.t(OrbitL10n.Wiki.planSupersededMade, ["when": .text(WikiDocCopy.monthDayTime(shown.createdAt, timeZone: timeZone, l10n: l10n) ?? "")]),
                counts(shown, l10n: l10n),
            ]
        case .draft:
            var parts: [String] = []
            let asked = job?.trigger == .owner
            if shown.origin == .owner {
                parts.append(shown.proposalId != nil
                    // Who accepted the change is not kept, so a team is not told it was the reader.
                    ? l10n.t(reader == nil ? OrbitL10n.Wiki.planOriginAccepted : OrbitL10n.Wiki.planOriginAcceptedByMember, ["base": .text("\(shown.baseVersion ?? 0)")])
                    : l10n.t(OrbitL10n.Wiki.planOriginEdit, ["base": .text("\(shown.baseVersion ?? 0)")]))
            } else if let base = shown.baseVersion {
                parts.append(asked
                    ? l10n.t(OrbitL10n.Wiki.planOriginRedraftedAsked, ["base": .text("\(base)")])
                    : l10n.t(OrbitL10n.Wiki.planOriginRedrafted, ["base": .text("\(base)")]))
            } else {
                parts.append(asked
                    ? l10n.t(OrbitL10n.Wiki.planOriginFirstDraftAsked)
                    : l10n.t(OrbitL10n.Wiki.planOriginFirstDraft))
            }
            let made = [shown.model, WikiDocCopy.monthDayTime(shown.createdAt, timeZone: timeZone, l10n: l10n)].compactMap { $0 }.joined(separator: " · ")
            if !made.isEmpty { parts.append(made) }
            parts.append(counts(shown, l10n: l10n))
            return parts
        }
    }

    /// A row of the version menu (`WikiPlanVersionRow`).
    public struct VersionRow: Equatable, Sendable, Identifiable {
        public let version: Int
        public let status: ShownStatus
        public let note: String
        public var id: Int { version }
    }

    /// Every stored version, newest first (`wikiPlanVersionRows`).
    public static func versionRows(_ versions: [WikiPlanVersionSummary], timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en),
                                   reader: TeamAccounts.Reader? = nil) -> [VersionRow] {
        let rows = versions.map { row -> VersionRow in
            let at = WikiDocCopy.monthDayTime(row.confirmedAt ?? row.createdAt, timeZone: timeZone, l10n: l10n) ?? ""
            // A version an Automatic space's maintenance made from a proposal and confirmed itself (`wikiPlanByMaintenance`).
            let byMaintenance = row.origin == .maintenance && row.proposalId != nil
            let made = byMaintenance
                ? l10n.t(OrbitL10n.Wiki.planVerMaintenanceAccepted)
                : row.origin == .owner
                    ? (row.proposalId != nil ? l10n.t(OrbitL10n.Wiki.planVerAccepted) : l10n.t(OrbitL10n.Wiki.planVerEdit))
                    : row.baseVersion != nil ? l10n.t(OrbitL10n.Wiki.planVerRedraft) : l10n.t(OrbitL10n.Wiki.planVerFirstDraft)
            let status = shownStatus(row.status)
            let note = status == .confirmed
                ? (byMaintenance
                    ? l10n.t(OrbitL10n.Wiki.planVerConfirmedByMaintenance, ["at": .text(at)])
                    : l10n.decided(OrbitL10n.Wiki.planVerConfirmed, OrbitL10n.Wiki.planVerConfirmedByMember,
                                   by: reader?.decidedBy(row.confirmedByUserId, l10n: l10n), ["at": .text(at)]))
                : status == .draft
                    ? l10n.t(OrbitL10n.Wiki.planVerWaiting, ["made": .text(made), "at": .text(at)])
                    : "\(made) · \(at)"
            return VersionRow(version: row.version, status: status, note: note)
        }
        return rows.sorted { $0.version > $1.version }
    }

    /// The head of a job that has no version to show yet (`wikiPlanJobHead`).
    public static func jobHead(_ job: WikiPlanJob, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let what = job.kind == .revise ? l10n.t(OrbitL10n.Wiki.planVerRedraft) : l10n.t(OrbitL10n.Wiki.planVerFirstDraft)
        if job.trigger == .spaceCreated { return l10n.t(OrbitL10n.Wiki.planJobHeadSpaceCreated, ["what": .text(what)]) }
        return l10n.t(OrbitL10n.Wiki.planJobHeadAsked, ["what": .text(what), "when": .text(WikiDocCopy.monthDayTime(job.requestedAt, timeZone: timeZone, l10n: l10n) ?? "")])
    }

    // MARK: the job

    /// Why a job cannot go on (`WikiPlanHeld`): the server's two held reasons, and the runner that is offline.
    public enum Held: String, CaseIterable, Sendable {
        case noMaintenanceWorkspace = "no_maintenance_workspace"
        case maintenanceProviderUnusable = "maintenance_provider_unusable"
        case runnerOffline = "runner_offline"
    }

    /// Why a draft or a revision is held (`WIKI_PLAN_HELD_TEXT`).
    public static func heldText(_ held: Held, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch held {
        case .noMaintenanceWorkspace: return l10n.t(OrbitL10n.Wiki.planHeldNoWorkspace)
        case .maintenanceProviderUnusable: return l10n.t(OrbitL10n.Wiki.planHeldProvider)
        case .runnerOffline: return l10n.t(OrbitL10n.Wiki.planHeldRunnerOffline)
        }
    }

    /// Why the documents of a confirmed version are held (`WIKI_PLAN_BUILD_HELD_TEXT`).
    public static func buildHeldText(_ held: Held, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch held {
        case .noMaintenanceWorkspace: return l10n.t(OrbitL10n.Wiki.planBuildHeldNoWorkspace)
        case .maintenanceProviderUnusable: return l10n.t(OrbitL10n.Wiki.planBuildHeldProvider)
        case .runnerOffline: return l10n.t(OrbitL10n.Wiki.planBuildHeldRunnerOffline)
        }
    }

    /// A held job's sentence, by what it does (`wikiPlanHeldText`).
    public static func heldText(_ job: WikiPlanJob, _ held: Held, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        job.kind == .build ? buildHeldText(held, l10n: l10n) : heldText(held, l10n: l10n)
    }

    /// Why a job is held, if it is (`wikiPlanHeld`): what the server stored, or a job whose run has not
    /// started while the maintenance runner is offline. Never the daily limit (owner's call 2026-09-29).
    public static func held(_ job: WikiPlanJob?, runnerOnline: Bool?) -> Held? {
        guard let job else { return nil }
        if job.state == .held {
            switch job.held?.reason {
            case .maintenanceProviderUnusable?: return .maintenanceProviderUnusable
            default: return .noMaintenanceWorkspace
            }
        }
        if (job.state == .running || job.state == .queued) && job.startedAt == nil && runnerOnline == false { return .runnerOffline }
        return nil
    }

    /// The space's build while it has not ended (`wikiPlanBuildJob`).
    public static func buildJob(_ state: WikiPlanState) -> WikiPlanJob? {
        guard let job = state.job, job.kind == .build, [.queued, .held, .running].contains(job.state) else { return nil }
        return job
    }

    /// A build of the version in force that ended failed, and nothing asked since: its documents are not all written
    /// (`wikiPlanFailedBuild`).
    public static func failedBuild(_ state: WikiPlanState) -> WikiPlanJob? {
        guard let job = state.job, job.kind == .build, job.state == .failed, let confirmed = state.confirmed,
              job.version == confirmed.version else { return nil }
        return job
    }

    /// How far the writing has got (`wikiPlanBuildCounts`): the build's own count, else the directory's.
    public static func buildCounts(_ build: WikiPlanJob?, docs: (written: Int, total: Int)?) -> (done: Int, total: Int)? {
        if let progress = build?.progress { return (progress.docs.done, progress.docs.total) }
        return docs.map { ($0.written, $0.total) }
    }

    /// The document a build is writing now, as the plan numbers it (`wikiPlanWritingDoc`).
    public static func writingDoc(_ build: WikiPlanJob?, directory: WikiDocsDirectory?) -> String? {
        guard let current = build?.progress?.current else { return nil }
        for category in directory?.categories ?? [] {
            if let doc = (category.docs ?? []).first(where: { $0.slug == current.slug }) {
                return "\(doc.number ?? "") \(current.title.isEmpty ? doc.title : current.title)"
            }
        }
        return current.title.isEmpty ? current.slug : current.title
    }

    /// The job card's look (`WikiPlanJobLook`): grey queued, blue drafting and writing, amber held, red failed.
    public enum JobLook: String, Sendable {
        case queued, drafting, held, failed, writing
    }

    /// The job's card under the head (`WikiPlanJobCard`).
    public struct JobCard: Equatable, Sendable {
        public enum LinkTo: String, Sendable { case run, settings, runners }

        public struct Link: Equatable, Sendable {
            public let label: String
            public let to: LinkTo
            public let sessionId: String?
        }

        public struct Progress: Equatable, Sendable {
            public let done: Int
            public let total: Int
            /// The document being written now.
            public let now: String?
        }

        public let look: JobLook
        public let title: String
        public let text: String
        public let link: Link?
        public let progress: Progress?
    }

    /// Why a job left no draft, and what stands (`wikiPlanFailedText`): its own words, then the version nothing
    /// happened to.
    public static func failedText(_ job: WikiPlanJob, state: WikiPlanState, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let why = job.error ?? l10n.t(OrbitL10n.Wiki.planEndedNoDraft)
        if let draft = state.draft {
            return l10n.t(OrbitL10n.Wiki.planFailedDraftUnchanged, ["why": .text(why), "version": .text("\(draft.version)")])
        }
        if let confirmed = state.confirmed {
            return l10n.t(OrbitL10n.Wiki.planFailedConfirmedStays, ["why": .text(why), "version": .text("\(confirmed.version)")])
        }
        return l10n.t(OrbitL10n.Wiki.planFailedNothingSaved, ["why": .text(why)])
    }

    private static func runLink(_ sessionId: String?, l10n: OrbitL10n) -> JobCard.Link? {
        sessionId.map { JobCard.Link(label: WikiPlanCopy.viewRun(l10n), to: .run, sessionId: $0) }
    }

    /// The job's card (`wikiPlanJobCard`): queued, drafting with its round, held with why, failed with how —
    /// and, on the version in force, its documents being written, or that the writing stopped short. `failed`
    /// is the job that left no draft, if the plan shows one, with the versions it left as they were.
    public static func jobCard(_ job: WikiPlanJob?, now: Date, runnerOnline: Bool?, failed: (job: WikiPlanJob, state: WikiPlanState)?,
                               inForce: Bool, directory: WikiDocsDirectory?, l10n: OrbitL10n = OrbitL10n(.en)) -> JobCard? {
        let open: [WikiPlanJobState] = [.queued, .held, .running]
        let draft = job.flatMap { $0.kind != .build && open.contains($0.state) ? $0 : nil }
        let build = inForce ? job.flatMap { $0.kind == .build && open.contains($0.state) ? $0 : nil } : nil
        let going = draft ?? build
        if let going, let why = held(going, runnerOnline: runnerOnline) {
            let link = why == .runnerOffline ? JobCard.Link(label: WikiPlanCopy.viewRunners(l10n), to: .runners, sessionId: nil)
                : JobCard.Link(label: WikiPlanCopy.setUp(l10n), to: .settings, sessionId: nil)
            return JobCard(look: .held, title: WikiPlanCopy.held(l10n), text: heldText(going, why, l10n: l10n), link: link, progress: nil)
        }
        if let going, going.state == .queued {
            return JobCard(look: .queued, title: WikiPlanCopy.queued(l10n), text: WikiPlanCopy.queuedText(l10n), link: nil, progress: nil)
        }
        if let draft, draft.state == .running {
            let who = WikiPlanCopy.drafterServer(l10n)
            let text = draft.startedAt.map {
                l10n.t(OrbitL10n.Wiki.planDraftingAttempt, [
                    "drafter": .text(who),
                    "attempt": .text("\(draft.attempt ?? 1)"),
                    "max": .text("\(draft.attemptsMax ?? 3)"),
                    "ago": .text(WikiHealthLogic.ago($0, now: now, l10n: l10n)),
                ])
            } ?? l10n.t(OrbitL10n.Wiki.planDraftingWaiting, ["drafter": .text(who)])
            return JobCard(look: .drafting, title: WikiPlanCopy.drafting(l10n), text: text, link: runLink(draft.sessionId, l10n: l10n), progress: nil)
        }
        if let build, build.state == .running {
            var docs: (written: Int, total: Int)?
            if let directory, directory.plan != nil, let written = directory.docs { docs = (written.written, written.total) }
            let counts = buildCounts(build, docs: docs)
            let written = counts.map {
                l10n.t(OrbitL10n.Wiki.planWritingProgress, [
                    "done": .text(WikiArticleCopy.count($0.done, l10n: l10n)),
                    "total": .text(WikiArticleCopy.count($0.total, l10n: l10n)),
                ])
            } ?? WikiPlanCopy.writingSoon(l10n)
            let text = build.startedAt.map {
                l10n.t(OrbitL10n.Wiki.planWritingProgressStarted, [
                    "written": .text(written),
                    "ago": .text(WikiHealthLogic.ago($0, now: now, l10n: l10n)),
                ])
            } ?? written
            return JobCard(look: .writing, title: WikiPlanCopy.writing(l10n), text: text, link: runLink(build.sessionId, l10n: l10n),
                           progress: counts.map { JobCard.Progress(done: $0.done, total: $0.total, now: writingDoc(build, directory: directory)) })
        }
        if let failed {
            let title = failed.state.confirmed != nil || failed.state.draft != nil ? WikiPlanCopy.redraftFailed(l10n) : WikiPlanCopy.jobFailed(l10n)
            return JobCard(look: .failed, title: title, text: failedText(failed.job, state: failed.state, l10n: l10n),
                           link: runLink(failed.job.sessionId, l10n: l10n), progress: nil)
        }
        if inForce, let stopped = job, stopped.kind == .build, stopped.state == .failed {
            return JobCard(look: .failed, title: WikiPlanCopy.buildFailed(l10n), text: buildFailedText(stopped, l10n: l10n), link: runLink(stopped.sessionId, l10n: l10n), progress: nil)
        }
        return nil
    }

    /// Why the writing stopped short, and what writes the rest (`wikiPlanBuildFailedText`).
    public static func buildFailedText(_ job: WikiPlanJob, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let error = job.error {
            return l10n.t(OrbitL10n.Wiki.planBuildFailedWithError, ["error": .text(error)])
        }
        return l10n.t(OrbitL10n.Wiki.planBuildFailedText)
    }

    // MARK: the gate's report

    /// The report's rows in the order the page lists them (`WIKI_PLAN_GATE_ORDER`).
    public static let gateOrder: [WikiPlanGateCheck] = [.docCount, .protected, .references, .schema]

    /// A check's title (`WIKI_PLAN_GATE_TITLES`).
    public static func gateTitle(_ check: WikiPlanGateCheck, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch check {
        case .docCount: return l10n.t(OrbitL10n.Wiki.planGateDocCount)
        case .protected: return l10n.t(OrbitL10n.Wiki.planGateProtected)
        case .references: return l10n.t(OrbitL10n.Wiki.planGateReferences)
        case .schema, .unknown: return l10n.t(OrbitL10n.Wiki.planGateSchema)
        }
    }

    public struct GateRow: Equatable, Sendable {
        public let check: WikiPlanGateCheck
        public let ok: Bool
        public let title: String
        public let text: String
    }

    /// One reference the gate could not find: where, what kind, what, and why.
    public struct RefRow: Equatable, Sendable {
        public let where_: String
        public let kind: String
        public let ref: String
        public let why: String
    }

    public struct Gate: Equatable, Sendable {
        public let passed: Bool
        public let title: String
        public let line: String
        public let aside: String?
        public let rows: [GateRow]
        public let refKinds: [String]
        public let refs: [RefRow]
    }

    private static func firstMatch(_ pattern: String, in text: String) -> [String]? {
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
        return (0..<match.numberOfRanges).map { i in Range(match.range(at: i), in: text).map { String(text[$0]) } ?? "" }
    }

    private enum RefKindKey: Equatable {
        case symbol, codePath, docSection, docPath, contract, project, topic, anchorPath, entryKind, document, category, reference

        var labelKey: String {
            switch self {
            case .symbol: return OrbitL10n.Wiki.planRefSymbol
            case .codePath: return OrbitL10n.Wiki.planRefCodePath
            case .docSection: return OrbitL10n.Wiki.planRefDocSection
            case .docPath: return OrbitL10n.Wiki.planRefDocPath
            case .contract: return OrbitL10n.Wiki.planRefContract
            case .project: return OrbitL10n.Wiki.planRefProject
            case .topic: return OrbitL10n.Wiki.planRefTopic
            case .anchorPath: return OrbitL10n.Wiki.planRefAnchorPath
            case .entryKind: return OrbitL10n.Wiki.planRefEntryKind
            case .document: return OrbitL10n.Wiki.planRefDocument
            case .category: return OrbitL10n.Wiki.planRefCategory
            case .reference: return OrbitL10n.Wiki.planRefReference
            }
        }

        var countKey: String {
            switch self {
            case .symbol: return OrbitL10n.Wiki.planRefCountSymbol
            case .codePath: return OrbitL10n.Wiki.planRefCountCodePath
            case .docSection: return OrbitL10n.Wiki.planRefCountDocSection
            case .docPath: return OrbitL10n.Wiki.planRefCountDocPath
            case .contract: return OrbitL10n.Wiki.planRefCountContract
            case .project: return OrbitL10n.Wiki.planRefCountProject
            case .topic: return OrbitL10n.Wiki.planRefCountTopic
            case .anchorPath: return OrbitL10n.Wiki.planRefCountAnchorPath
            case .entryKind: return OrbitL10n.Wiki.planRefCountEntryKind
            case .document: return OrbitL10n.Wiki.planRefCountDocument
            case .category: return OrbitL10n.Wiki.planRefCountCategory
            case .reference: return OrbitL10n.Wiki.planRefCountReference
            }
        }
    }

    /// The kind of reference a gate error's path points at.
    private static func refKind(_ path: String) -> RefKindKey {
        let kinds: [(String, RefKindKey)] = [
            (#"\.sources\.code\[\d+\]\.symbols\[\d+\]$"#, .symbol),
            (#"\.sources\.code\[\d+\](\.path)?$"#, .codePath),
            (#"\.sources\.docs\[\d+\]\.section$"#, .docSection),
            (#"\.sources\.docs\[\d+\](\.path)?$"#, .docPath),
            (#"\.sources\.contracts\[\d+\]"#, .contract),
            (#"\.sessions\.projects\[\d+\]$"#, .project),
            (#"\.sessions\.topics\[\d+\]$"#, .topic),
            (#"\.sessions\.anchorPaths\[\d+\]$"#, .anchorPath),
            (#"\.sessions\.entryKinds\[\d+\]$"#, .entryKind),
            (#"\.scopeOut\[\d+\]"#, .document),
            (#"\.category$"#, .category),
        ]
        for (pattern, key) in kinds where firstMatch(pattern, in: path) != nil { return key }
        return .reference
    }

    /// The document and section a reference's path names (`wikiPlanErrorWhere`): `plan.docs[12].sections[2]…` is `7.2 §3`.
    public static func errorWhere(_ shown: Shown, path: String) -> (doc: ShownDoc?, where_: String) {
        guard let doc = firstMatch(#"(?:^|\.)docs\[(\d+)\]"#, in: path).flatMap({ Int($0[1]) }), doc < shown.docs.count else { return (nil, "—") }
        let row = shown.docs[doc]
        if let section = firstMatch(#"\.sections\[(\d+)\]"#, in: path).flatMap({ Int($0[1]) }) { return (row, "\(row.number) §\(section + 1)") }
        return (row, row.number)
    }

    /// The sections a protected document of the base lost in the shown draft, and where each went (`wikiPlanLostSections`).
    public static func lostSections(_ shown: Shown, base: Shown?, slug: String) -> [(number: Int, title: String, movedTo: String?)] {
        guard let before = base?.docs.first(where: { $0.slug == slug }), let now = shown.docs.first(where: { $0.slug == slug }),
              before.protected else { return [] }
        let kept = Set(now.sections.map(\.title))
        return before.sections.enumerated().compactMap { i, section in
            if kept.contains(section.title) { return nil }
            let into = shown.docs.first { $0.slug != slug && $0.sections.contains { $0.title == section.title } }
            return (i + 1, section.title, into?.number)
        }
    }

    private static func sameDoc(_ a: ShownDoc, _ b: ShownDoc) -> Bool {
        a.title == b.title && a.question == b.question && a.audience == b.audience && a.scopeIn == b.scopeIn
            && a.scopeOut.map(\.text) == b.scopeOut.map(\.text) && a.scopeOut.map(\.docs) == b.scopeOut.map(\.docs) && a.length == b.length
            && a.sections.map { "\($0.title)|\($0.kind.rawValue)|\($0.covers)|\($0.length)" } == b.sections.map { "\($0.title)|\($0.kind.rawValue)|\($0.covers)|\($0.length)" }
    }

    /// `3.1, 4.2 and 7.1`.
    private static func joinAnd(_ items: [String], l10n: OrbitL10n) -> String {
        guard items.count > 1 else { return items.first ?? "" }
        return l10n.t(OrbitL10n.Wiki.listJoinAnd, [
            "head": .text(items.dropLast().joined(separator: ", ")),
            "tail": .text(items[items.count - 1]),
        ])
    }

    /// The protection row's sentence (`wikiPlanProtectedText`).
    public static func protectedText(_ shown: Shown, base: Shown?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let kept = (base?.docs ?? []).filter(\.protected)
        if kept.isEmpty { return l10n.t(OrbitL10n.Wiki.planGateNoProtected) }
        var changed: [String] = []
        var unchanged: [String] = []
        for doc in kept {
            let now = shown.docs.first { $0.slug == doc.slug }
            let number = now?.number ?? doc.number
            let lost = lostSections(shown, base: base, slug: doc.slug)
            if now == nil {
                changed.append(l10n.t(OrbitL10n.Wiki.planGateProtectedLeftOut, ["number": .text(number)]))
            } else if !lost.isEmpty {
                let sections = lost.map {
                    let moved = $0.movedTo.map { target in l10n.t(OrbitL10n.Wiki.planGateProtectedMovedTo, ["target": .text(target)]) } ?? ""
                    return "§\($0.number) \($0.title)\(moved)"
                }.joined(separator: ", ")
                changed.append(l10n.t(OrbitL10n.Wiki.planGateProtectedLost, ["number": .text(number), "sections": .text(sections)]))
            } else if let now, !sameDoc(doc, now) {
                changed.append(l10n.t(OrbitL10n.Wiki.planGateProtectedChanged, ["number": .text(number)]))
            } else {
                unchanged.append(number)
            }
        }
        if changed.isEmpty {
            return l10n.t(OrbitL10n.Wiki.planGateProtectedUnchanged, ["list": .text(joinAnd(unchanged, l10n: l10n))])
        }
        if !unchanged.isEmpty {
            return l10n.t(OrbitL10n.Wiki.planGateProtectedRestUnchanged, [
                "count": .number(unchanged.count),
                "changed": .text(changed.joined(separator: "; ")),
                "list": .text(joinAnd(unchanged, l10n: l10n)),
            ])
        }
        return "\(changed.joined(separator: "; "))."
    }

    /// How many things a stored draft says to look at (`wikiPlanToLook`): its references not found, a count
    /// outside its target, its notes.
    public static func toLook(_ shown: Shown) -> Int {
        let docs = shown.gate?.docs ?? shown.docs.count
        let target = shown.gate?.target ?? shown.target
        let outside = docs < target.min || docs > target.max
        return (shown.repoCheck?.missing?.count ?? 0) + (shown.gate?.notes?.count ?? 0) + (outside ? 1 : 0)
    }

    /// The gate's report for what the page shows (`wikiPlanGate`): what was checked, and what the draft says to
    /// look at — the references not found, each placed where it stands, a count outside the target, and the
    /// notes of its last round under the check each belongs to. A stored draft can always be confirmed: the
    /// amber look says read this, and nothing here stands in the way.
    public static func gate(_ shown: Shown, base: Shown?, job: WikiPlanJob?, l10n: OrbitL10n = OrbitL10n(.en)) -> Gate {
        let sha = shown.repoCheck.map { WikiLogic.shortSha($0.sha) }
        let at = sha.map { l10n.t(OrbitL10n.Wiki.planGateRefsCheckedAt, ["sha": .text($0)]) } ?? ""
        let gate = shown.gate
        let docs = gate?.docs ?? shown.docs.count
        let target = gate?.target ?? shown.target
        let skipped = gate?.checks?["protected"] == "skipped"
        let newFields = gate?.needsNewFields ?? []
        let notes = gate?.notes ?? []
        let missing = shown.repoCheck?.missing ?? []
        let outside = docs < target.min || docs > target.max
        let look = toLook(shown)
        let attempt = job?.version == shown.version ? job?.attempt.map { l10n.t(OrbitL10n.Wiki.planGateAttempt, ["attempt": .text("\($0)")]) } : nil
        func row(_ check: WikiPlanGateCheck) -> GateRow {
            let title = gateTitle(check, l10n: l10n)
            switch check {
            case .docCount:
                let docsStr = counted(OrbitL10n.Wiki.documentCount, docs, l10n)
                if outside {
                    return GateRow(check: check, ok: false, title: title,
                                   text: l10n.t(OrbitL10n.Wiki.planGateDocsOutside, [
                                       "docs": .text(docsStr),
                                       "min": .text("\(target.min)"),
                                       "max": .text("\(target.max)"),
                                   ]))
                }
                return GateRow(check: check, ok: true, title: title,
                               text: l10n.t(OrbitL10n.Wiki.planGateDocsWithin, [
                                   "docs": .text(docsStr),
                                   "min": .text("\(target.min)"),
                                   "max": .text("\(target.max)"),
                               ]))
            case .protected:
                return GateRow(check: check, ok: true, title: title,
                               text: skipped ? l10n.t(OrbitL10n.Wiki.planGateProtectedSkipped) : protectedText(shown, base: base, l10n: l10n))
            case .references:
                if !missing.isEmpty {
                    let checked = shown.repoCheck?.checked ?? 0
                    return GateRow(check: check, ok: false, title: title,
                                   text: l10n.t(OrbitL10n.Wiki.planGateRefsMissing, [
                                       "found": .text(WikiArticleCopy.count(max(0, checked - missing.count), l10n: l10n)),
                                       "checked": .text(WikiArticleCopy.count(checked, l10n: l10n)),
                                       "sha": .text(sha ?? ""),
                                   ]))
                }
                return GateRow(check: check, ok: true, title: title,
                               text: shown.repoCheck.map {
                                   l10n.t(OrbitL10n.Wiki.planGateRefsAllFound, [
                                       "checked": .text(WikiArticleCopy.count($0.checked ?? 0, l10n: l10n)),
                                       "sha": .text(sha ?? ""),
                                   ])
                               } ?? l10n.t(OrbitL10n.Wiki.planGateRefsLocal))
            default:
                return GateRow(check: check, ok: true, title: title,
                               text: newFields.isEmpty
                                   ? l10n.t(OrbitL10n.Wiki.planGateFieldsOk)
                                   : l10n.t(OrbitL10n.Wiki.planGateFieldsToAdd, [
                                       "count": .number(newFields.count),
                                       "formatted": .text(WikiArticleCopy.count(newFields.count, l10n: l10n)),
                                       "list": .text(newFields.map { "\($0.name) (\($0.at))" }.joined(separator: ", ")),
                                   ]))
            }
        }
        var kinds: [(key: RefKindKey, count: Int)] = []
        let refs = missing.map { miss -> RefRow in
            let path = miss.at ?? ""
            let kind = refKind(path)
            if let i = kinds.firstIndex(where: { $0.key == kind }) { kinds[i].count += 1 } else { kinds.append((kind, 1)) }
            return RefRow(where_: errorWhere(shown, path: path).where_, kind: l10n.t(kind.labelKey), ref: miss.ref, why: WikiPlanCopy.missWhy(miss.kind, l10n: l10n))
        }
        let rows = gateOrder.flatMap { check -> [GateRow] in
            [row(check)] + notes.filter { $0.check == check }.map { GateRow(check: check, ok: false, title: gateTitle(check, l10n: l10n), text: $0.text) }
        }
        let order = kinds.enumerated().sorted { a, b in a.element.count != b.element.count ? a.element.count > b.element.count : a.offset < b.offset }
        return Gate(passed: look == 0, title: look == 0 ? WikiPlanCopy.passed(l10n) : WikiPlanCopy.ready(l10n),
                    line: look == 0
                        ? "\(l10n.t(OrbitL10n.Wiki.planGateChecks, ["count": .text("4")]))\(at)"
                        : "\(l10n.t(OrbitL10n.Wiki.planGateToLookAt, ["count": .text(WikiArticleCopy.count(look, l10n: l10n))]))\(at)",
                    aside: attempt,
                    rows: rows,
                    refKinds: order.map { counted($0.element.key.countKey, $0.element.count, l10n) },
                    refs: refs)
    }

    // MARK: categories, documents and sections

    /// A category's line beside its title: `3 documents` (`wikiPlanCategoryLine`).
    public static func categoryLine(_ category: ShownCategory, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        counted(OrbitL10n.Wiki.documentCount, category.docs.count, l10n)
    }

    /// A document's line: `5 sections · 1,200–2,000 chars` (`wikiPlanDocLine`).
    public static func docLine(_ doc: ShownDoc, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(counted(OrbitL10n.Wiki.sectionCount, doc.sections.count, l10n)) · \(WikiPlanCopy.chars(doc.length, l10n: l10n))"
    }

    /// The references not found in one document (`wikiPlanDocMissing`).
    public static func docMissing(_ shown: Shown, doc: ShownDoc) -> [WikiPlanRepoCheck.Miss] {
        (shown.repoCheck?.missing ?? []).filter { miss in
            // From the path's start: `.sources.docs[1]` further along is a section's source, not the second document.
            miss.at.map { firstMatch("^(?:plan\\.)?docs\\[\(doc.index)\\](?:\\.|$)", in: $0) != nil } ?? false
        }
    }

    /// What a document's sections draw on, together (`wikiPlanDrawsOn`).
    public static func drawsOn(_ doc: ShownDoc, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var docs: [String] = [], code: [String] = [], contracts: [String] = [], topics: [String] = [], projects: [String] = []
        func add(_ value: String, to list: inout [String]) { if !list.contains(value) { list.append(value) } }
        var sessions = false
        for section in doc.sections {
            section.sources.docs.forEach { add($0.path, to: &docs) }
            section.sources.code.forEach { add($0.path, to: &code) }
            section.sources.contracts.forEach { add($0, to: &contracts) }
            if let condition = section.sources.sessions {
                sessions = true
                condition.topics.forEach { add($0, to: &topics) }
                condition.projects.forEach { add($0.id ?? $0.title, to: &projects) }
            }
        }
        var parts: [String] = []
        if !docs.isEmpty { parts.append(counted(OrbitL10n.Wiki.planDesignDocCount, docs.count, l10n)) }
        if !code.isEmpty { parts.append(counted(OrbitL10n.Wiki.planCodePathCount, code.count, l10n)) }
        if !contracts.isEmpty { parts.append(counted(OrbitL10n.Wiki.planContractCount, contracts.count, l10n)) }
        if !topics.isEmpty { parts.append(l10n.t(OrbitL10n.Wiki.planTopicsList, ["topics": .text(topics.joined(separator: ", "))])) } else if sessions { parts.append(l10n.t(OrbitL10n.Wiki.planSessionsWord)) }
        if !projects.isEmpty { parts.append(counted(OrbitL10n.Wiki.planProjectCount, projects.count, l10n)) }
        return parts.isEmpty ? l10n.t(OrbitL10n.Wiki.planNothingYet) : parts.joined(separator: " · ")
    }

    /// A section's sources in one line (`wikiPlanSourcesSummary`).
    public static func sourcesSummary(_ section: ShownSection, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts: [String] = []
        if !section.sources.docs.isEmpty { parts.append(counted(OrbitL10n.Wiki.planDocSectionCount, section.sources.docs.count, l10n)) }
        if !section.sources.code.isEmpty { parts.append(counted(OrbitL10n.Wiki.planCodeFileCount, section.sources.code.count, l10n)) }
        if !section.sources.contracts.isEmpty { parts.append(counted(OrbitL10n.Wiki.planContractCount, section.sources.contracts.count, l10n)) }
        if section.sources.sessions != nil { parts.append(l10n.t(OrbitL10n.Wiki.planSessionsWord)) }
        if !parts.isEmpty { return parts.joined(separator: " · ") }
        return section.kind == .overview ? l10n.t(OrbitL10n.Wiki.planOverviewSumsUp) : l10n.t(OrbitL10n.Wiki.planNoSourcesYet)
    }

    /// A section's second line on a phone (`wikiPlanSectionLine`): `Flow · ~800 chars · 3 doc sections · 3 code files`.
    public static func sectionLine(_ section: ShownSection, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        [WikiDocCopy.sectionKind(section.kind, l10n: l10n), WikiPlanCopy.sectionChars(section.length, l10n: l10n), sourcesSummary(section, l10n: l10n)].joined(separator: " · ")
    }

    /// A section page's line under its title (`wikiPlanSectionMeta`).
    public static func sectionMeta(_ shown: Shown, section: ShownSection, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts = [WikiDocCopy.sectionKind(section.kind, l10n: l10n), WikiPlanCopy.sectionChars(section.length, l10n: l10n)]
        if section.sources.sessions != nil && section.sources.docs.isEmpty && section.sources.code.isEmpty && section.sources.contracts.isEmpty {
            parts.append(l10n.t(OrbitL10n.Wiki.planSessionsWord))
        } else if let check = shown.repoCheck {
            parts.append(l10n.t(OrbitL10n.Wiki.planRefsCheckedAt, ["sha": .text(WikiLogic.shortSha(check.sha))]))
        }
        return parts.joined(separator: " · ")
    }

    /// Whether a section's repository source was found (`wikiPlanSourceFound`); nil for a version no check reached.
    public static func sourceFound(_ shown: Shown, doc: ShownDoc, section: Int, kind: String, at: Int) -> Bool? {
        let tail = "docs[\(doc.index)].sections[\(section)].sources.\(kind)[\(at)]"
        let plain = "docs[\(doc.index)].sections[\(section)].\(kind)[\(at)]"
        let missed = (shown.repoCheck?.missing ?? []).contains { miss in miss.at.map { $0.contains(tail) || $0.contains(plain) } ?? false }
        if missed { return false }
        return shown.repoCheck != nil ? true : nil
    }

    // MARK: the changes proposed

    public enum ChangeOp: String, Sendable {
        case addSection, removeSection, addDocument, changeDocument

        /// The card's chip (`WIKI_PLAN_OP_LABELS`).
        public func label(_ l10n: OrbitL10n) -> String {
            switch self {
            case .addSection: return l10n.t(OrbitL10n.Wiki.planOpAddSection)
            case .removeSection: return l10n.t(OrbitL10n.Wiki.planOpRemoveSection)
            case .addDocument: return l10n.t(OrbitL10n.Wiki.planOpAddDocument)
            case .changeDocument: return l10n.t(OrbitL10n.Wiki.planOpChangeDocument)
            }
        }
        public var label: String { label(OrbitL10n(.en)) }
    }

    /// One row of a change's section list: kept (for context), added or taken out (`WikiPlanChangeRow`).
    public struct ChangeRow: Equatable, Sendable {
        public enum Mark: String, Sendable { case same, add, remove }
        public let mark: Mark
        /// `5`, `+6`, `−3`.
        public let n: String
        public let title: String
        public let note: String
    }

    public typealias ProposedSection = WikiPlanProposal.Change.Doc.Section

    /// What a proposal does to the plan it was proposed against (`WikiPlanChange`).
    public struct Change: Equatable, Sendable {
        public let op: ChangeOp
        public let target: String
        public let title: String
        public let rows: [ChangeRow]
        public let renumber: String?
        /// The sections it adds: whose sources the card lists.
        public let added: [ProposedSection]
    }

    private static func sectionMatch(_ a: (key: String?, title: String), _ b: (key: String?, title: String)) -> Bool {
        if let ak = a.key, let bk = b.key { return ak == bk }
        return a.title == b.title
    }

    private static func fmtRenumber(_ from: Int, _ end: Int, delta: Int, l10n: OrbitL10n) -> String? {
        guard from <= end else { return nil }
        if from == end {
            return l10n.t(OrbitL10n.Wiki.planRenumberSingle, ["from": .text("\(from)"), "to": .text("\(from + delta)")])
        }
        return l10n.t(OrbitL10n.Wiki.planRenumberRange, [
            "fromStart": .text("\(from)"),
            "fromEnd": .text("\(end)"),
            "toStart": .text("\(from + delta)"),
            "toEnd": .text("\(end + delta)"),
        ])
    }

    /// What a proposal does to the version in force (`wikiPlanChange`).
    public static func change(_ proposal: WikiPlanProposal, base: Shown?, l10n: OrbitL10n = OrbitL10n(.en)) -> Change {
        let doc = proposal.change?.doc
        let slug = doc?.slug ?? ""
        let title = doc?.title ?? slug
        let sections = doc?.sections ?? []
        func note(_ section: ProposedSection) -> String {
            "\(WikiDocCopy.sectionKind(section.kind, l10n: l10n)) · \(WikiPlanCopy.sectionChars(section.length ?? 0, l10n: l10n))"
        }
        guard let before = base?.docs.first(where: { $0.slug == slug }) else {
            return Change(op: .addDocument, target: title, title: l10n.t(OrbitL10n.Wiki.planChangeAddDoc, ["title": .text(title)]),
                          rows: sections.enumerated().map { ChangeRow(mark: .add, n: "+\($0.offset + 1)", title: $0.element.title, note: note($0.element)) },
                          renumber: nil, added: sections)
        }
        let target = "\(before.number) \(before.title)"
        let added = sections.enumerated().filter { item in !before.sections.contains { sectionMatch((item.element.key, item.element.title), ($0.key, $0.title)) } }
        let removed = before.sections.enumerated().filter { item in !sections.contains { sectionMatch(($0.key, $0.title), (item.element.key, item.element.title)) } }
        let count = before.sections.count
        if let first = added.first, removed.isEmpty {
            var rows: [ChangeRow] = []
            if first.offset > 0 {
                let prev = sections[first.offset - 1]
                rows.append(ChangeRow(mark: .same, n: "\(first.offset)", title: prev.title, note: WikiDocCopy.sectionKind(prev.kind, l10n: l10n)))
            }
            rows += added.map { ChangeRow(mark: .add, n: "+\($0.offset + 1)", title: $0.element.title, note: note($0.element)) }
            let from = first.offset + 1
            return Change(op: .addSection, target: target,
                          title: added.count == 1
                              ? l10n.t(OrbitL10n.Wiki.planChangeAddSection, ["number": .text("\(from)"), "title": .text(first.element.title)])
                              : l10n.t(OrbitL10n.Wiki.planChangeAddSections, ["count": .text("\(added.count)")]),
                          rows: rows, renumber: fmtRenumber(from, count, delta: added.count, l10n: l10n), added: added.map(\.element))
        }
        if let first = removed.first, added.isEmpty {
            let rows = removed.map { ChangeRow(mark: .remove, n: "−\($0.offset + 1)", title: $0.element.title, note: WikiDocCopy.sectionKind($0.element.kind, l10n: l10n)) }
            let from = first.offset + 2
            return Change(op: .removeSection, target: target,
                          title: removed.count == 1
                              ? l10n.t(OrbitL10n.Wiki.planChangeRemoveSection, ["number": .text("\(first.offset + 1)"), "title": .text(first.element.title)])
                              : l10n.t(OrbitL10n.Wiki.planChangeRemoveSections, ["count": .text("\(removed.count)")]),
                          rows: rows, renumber: fmtRenumber(from, count, delta: -removed.count, l10n: l10n), added: [])
        }
        return Change(op: .changeDocument, target: target, title: l10n.t(OrbitL10n.Wiki.planChangeDoc, ["title": .text(before.title)]),
                      rows: added.map { ChangeRow(mark: .add, n: "+\($0.offset + 1)", title: $0.element.title, note: note($0.element)) }
                          + removed.map { ChangeRow(mark: .remove, n: "−\($0.offset + 1)", title: $0.element.title, note: WikiDocCopy.sectionKind($0.element.kind, l10n: l10n)) },
                      renumber: nil, added: added.map(\.element))
    }

    /// A section's sources as a change's card lists them (`wikiPlanSourceLines`); a proposal names projects by id.
    public static func sourceLines(_ sources: WikiPlanSourcesInput?, projectTitle: (String) -> String? = { _ in nil }, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        guard let sources else { return [] }
        var lines: [String] = []
        for source in sources.docs ?? [] {
            lines.append(l10n.t(OrbitL10n.Wiki.planSourceLineDoc, ["path": .text("\(source.path)\(source.section.map { " § \($0)" } ?? "")")]))
        }
        for source in sources.code ?? [] {
            let symbols = source.symbols ?? []
            lines.append(l10n.t(OrbitL10n.Wiki.planSourceLineCode, ["path": .text("\(source.path)\(symbols.isEmpty ? "" : " · \(symbols.joined(separator: " · "))")")]))
        }
        for source in sources.contracts ?? [] {
            lines.append(l10n.t(OrbitL10n.Wiki.planSourceLineContract, ["path": .text(source.path)]))
        }
        if let sessions = sources.sessions {
            let projects = (sessions.projects ?? []).map { "「\(projectTitle($0) ?? $0)」" }
            let words = sessions.keywords ?? []
            let inClause = projects.isEmpty ? "" : l10n.t(OrbitL10n.Wiki.planSourceLineSessionsIn, ["projects": .text(projects.joined(separator: ", "))])
            let sinceClause = sessions.since.map { l10n.t(OrbitL10n.Wiki.planSourceLineSessionsSince, ["since": .text($0)]) } ?? ""
            lines.append("\(l10n.t(OrbitL10n.Wiki.planSourceLineSessions))\(inClause)\(sinceClause)\(words.isEmpty ? "" : " · \(words.joined(separator: " · "))")")
        }
        return lines
    }

    /// What pressing Accept will do, under the buttons (`wikiPlanAcceptNote`).
    public static func acceptNote(_ state: WikiPlanState, op: ChangeOp, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let next = nextVersion(state)
        if let draft = state.draft {
            return l10n.t(OrbitL10n.Wiki.planAcceptNoteDraft, ["draft": .text("\(draft.version)"), "next": .text("\(next)")])
        }
        if op == .addDocument || op == .changeDocument {
            return l10n.t(OrbitL10n.Wiki.planAcceptNoteConfirmDoc, ["next": .text("\(next)")])
        }
        return l10n.t(OrbitL10n.Wiki.planAcceptNoteConfirmSection, ["next": .text("\(next)")])
    }

    /// Whether Accept confirms too: only with no other unconfirmed draft (`wikiPlanAcceptConfirms`).
    public static func acceptConfirms(_ state: WikiPlanState) -> Bool { state.draft == nil }

    /// The gate's errors a refusal carries (422 `WIKI_PLAN_GATE`), or nil for a failure of any other kind.
    public static func gateErrors(_ error: Error) -> [WikiPlanGateError]? {
        guard APIClient.refusalCode(error) == "WIKI_PLAN_GATE", case APIError.http(_, let body) = error,
              let data = body?.data(using: .utf8) else { return nil }
        struct Refusal: Decodable { let errors: [WikiPlanGateError]? }
        return (try? JSONDecoder().decode(Refusal.self, from: data))?.errors ?? []
    }

    // MARK: Edit — in the draft's shape

    /// A section of the read, in the draft's shape: no id or position, projects by id (`wikiPlanSectionInput`).
    public static func sectionInput(_ section: WikiPlanSection) -> WikiPlanSectionInput {
        let sources = section.sources
        let sessions = sources?.sessions.map { condition in
            WikiPlanSessionConditionInput(projects: (condition.projects ?? []).map(\.id), since: condition.since, until: condition.until,
                                          keywords: condition.keywords ?? [], anchorPaths: condition.anchorPaths ?? [],
                                          entryKinds: (condition.entryKinds ?? []).map(\.rawValue), topics: condition.topics ?? [],
                                          evidence: condition.evidence ?? "")
        }
        return WikiPlanSectionInput(
            key: section.key, title: section.title, kind: section.kind, covers: section.covers ?? "", length: section.length ?? 0,
            sources: WikiPlanSourcesInput(docs: (sources?.docs ?? []).map { .init(path: $0.path, section: $0.section) },
                                          code: (sources?.code ?? []).map { .init(path: $0.path, symbols: $0.symbols ?? []) },
                                          contracts: (sources?.contracts ?? []).map { .init(path: $0.path) },
                                          sessions: sessions),
            extra: (section.extra ?? [:]).isEmpty ? nil : section.extra)
    }

    /// A document of the read, in the draft's shape (`wikiPlanDocInput`).
    public static func docInput(_ doc: WikiPlanDoc) -> WikiPlanDocInput {
        WikiPlanDocInput(category: doc.category, slug: doc.slug, title: doc.title, question: doc.question ?? "",
                         audience: doc.audience ?? [], scopeIn: doc.scopeIn ?? [],
                         scopeOut: (doc.scopeOut ?? []).map { .init(text: $0.text, docs: $0.docs ?? []) },
                         length: doc.length ?? WikiPlanRange(min: 0, max: 0), protected: doc.protected ?? false,
                         sections: (doc.sections ?? []).map(sectionInput), extra: (doc.extra ?? [:]).isEmpty ? nil : doc.extra)
    }

    /// What the Edit sheet holds of a document (`WikiPlanDocForm`).
    public struct DocForm: Equatable, Sendable {
        public struct Section: Equatable, Sendable, Identifiable {
            /// Nil for a section added in the sheet.
            public var key: String?
            public var title: String
            public var kind: WikiPlanSectionKind
            /// A row's identity while the sheet is open: its key, or a fresh one for an added row.
            public let id: String

            public init(key: String?, title: String, kind: WikiPlanSectionKind, id: String? = nil) {
                self.key = key
                self.title = title
                self.kind = kind
                self.id = id ?? key ?? UUID().uuidString
            }

            public static func == (a: Section, b: Section) -> Bool { a.key == b.key && a.title == b.title && a.kind == b.kind }
        }

        public var title: String
        public var question: String
        public var audience: [String]
        public var scopeIn: [String]
        public var length: WikiPlanRange
        public var protected: Bool
        /// In their new order.
        public var sections: [Section]

        public init(title: String, question: String, audience: [String], scopeIn: [String], length: WikiPlanRange, protected: Bool,
                    sections: [Section]) {
            self.title = title
            self.question = question
            self.audience = audience
            self.scopeIn = scopeIn
            self.length = length
            self.protected = protected
            self.sections = sections
        }
    }

    public static func docForm(_ doc: WikiPlanDoc) -> DocForm {
        DocForm(title: doc.title, question: doc.question ?? "", audience: doc.audience ?? [], scopeIn: doc.scopeIn ?? [],
                length: doc.length ?? WikiPlanRange(min: 0, max: 0), protected: doc.protected ?? false,
                sections: (doc.sections ?? []).map { DocForm.Section(key: $0.key, title: $0.title, kind: $0.kind) })
    }

    /// The document the sheet sends (`wikiPlanDocEdit`): the form's fields over the document as it was — every
    /// section it kept with its covers, length and sources, every section added covering what its title says.
    public static func docEdit(_ doc: WikiPlanDoc, form: DocForm) -> WikiPlanDocInput {
        var input = docInput(doc)
        let byKey = Dictionary(input.sections.compactMap { section in section.key.map { ($0, section) } }, uniquingKeysWith: { first, _ in first })
        let lines = { (items: [String]) in items.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty } }
        input.title = form.title.trimmingCharacters(in: .whitespacesAndNewlines)
        input.question = form.question.trimmingCharacters(in: .whitespacesAndNewlines)
        input.audience = lines(form.audience)
        input.scopeIn = lines(form.scopeIn)
        input.length = form.length
        input.protected = form.protected
        input.sections = form.sections.map { row in
            let title = row.title.trimmingCharacters(in: .whitespacesAndNewlines)
            if let key = row.key, var kept = byKey[key] {
                kept.title = title
                kept.kind = row.kind
                return kept
            }
            return WikiPlanSectionInput(title: title, kind: row.kind, covers: title, length: WikiPlanCopy.newSectionLength)
        }
        return input
    }

    /// One section, as its own page edits it (`wikiPlanSectionEditBody`).
    public static func sectionEditBody(version: Int, slug: String, section: WikiPlanSection,
                                       form: (title: String, kind: WikiPlanSectionKind, covers: String, length: Int)) -> WikiPlanEditRequest {
        var input = sectionInput(section)
        input.title = form.title.trimmingCharacters(in: .whitespacesAndNewlines)
        input.kind = form.kind
        input.covers = form.covers.trimmingCharacters(in: .whitespacesAndNewlines)
        input.length = form.length
        return WikiPlanEditRequest(baseVersion: version, docSlug: slug, sectionKey: section.key, section: input)
    }

    // MARK: the plan on the home

    /// What the home says of the plan, in the order the looks win (`WikiPlanLook`).
    public enum Look: String, CaseIterable, Sendable {
        case held, draftFailed, draftReady, changes, drafting, queued, writing, noPlan
    }

    /// The plan's look on the home (`wikiPlanLook`; owner's call 2026-09-29: the phone's second banner).
    public static func look(_ state: WikiPlanState, runnerOnline: Bool?) -> Look? {
        let open = openJob(state)
        let build = buildJob(state)
        if held(open ?? build, runnerOnline: runnerOnline) != nil { return .held }
        if failedJob(state) != nil { return .draftFailed }
        if state.draft != nil { return .draftReady }
        if !(state.proposals ?? []).isEmpty { return .changes }
        if open?.state == .running { return .drafting }
        if open?.state == .queued { return .queued }
        if build != nil && state.confirmed != nil { return .writing }
        if state.confirmed == nil && open == nil { return .noPlan }
        return nil
    }

    /// What the web's Plan card says of a draft that failed the plan check (`wikiPlanCard`'s `draftFailed`), which the
    /// home's setup card says too.
    public static func draftFailedText(_ job: WikiPlanJob, state: WikiPlanState, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(state.confirmed != nil || state.draft != nil ? WikiPlanCopy.redraftFailed(l10n) : WikiPlanCopy.jobFailed(l10n)). \(failedText(job, state: state, l10n: l10n))"
    }

    /// What the web's Plan card says of a draft that waits for the owner (`wikiPlanCard`'s `draftReady`), which the home's
    /// setup card says too: how it went, and how many things to look at.
    public static func draftReadyText(_ draft: WikiPlanVersion, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let look = toLook(fromVersion(draft))
        if look == 0 {
            return l10n.t(OrbitL10n.Wiki.planCardDraftPassed, ["version": .text("\(draft.version)")])
        }
        return l10n.t(OrbitL10n.Wiki.planCardDraftToLook, [
            "version": .text("\(draft.version)"),
            "toLook": .text(WikiArticleCopy.count(look, l10n: l10n)),
        ])
    }

    /// What the web's Plan card notes of a draft that waits for the owner (`wikiPlanCard`'s `draftReady`), which the home's
    /// setup card notes too: `8 categories · 34 documents`.
    public static func draftCounts(_ draft: WikiPlanVersion, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(counted(OrbitL10n.Wiki.categoryCount, draft.categories?.count ?? 0, l10n)) · \(counted(OrbitL10n.Wiki.documentCount, draft.docs?.count ?? 0, l10n))"
    }

    /// How many things of the plan wait on the owner: the Contents sheet's count beside Plan (`wikiPlanPending`).
    public static func pending(_ state: WikiPlanState, runnerOnline: Bool?) -> Int {
        (held(openJob(state) ?? buildJob(state), runnerOnline: runnerOnline) != nil ? 1 : 0) + (failedJob(state) != nil ? 1 : 0)
            + (state.draft != nil ? 1 : 0) + (state.proposals ?? []).count
    }

    /// A phone's banner (`WikiPlanBanner`): one line in the look's colour.
    public struct Banner: Equatable, Sendable {
        public enum Tone: String, Sendable { case amber, blue }
        public enum To: String, Sendable { case plan, settings }
        public let text: String
        public let tone: Tone
        public let to: To
    }

    /// The banner (`wikiPlanBanner`), pressed into the plan — or, held for want of a setting, into Maintenance.
    public static func banner(_ look: Look, state: WikiPlanState, now: Date, docs: (written: Int, total: Int)?, runnerOnline: Bool?, l10n: OrbitL10n = OrbitL10n(.en)) -> Banner {
        let job = openJob(state)
        switch look {
        case .held:
            let why = held(job ?? buildJob(state), runnerOnline: runnerOnline)
            if job != nil {
                return why == .runnerOffline
                    ? Banner(text: l10n.t(OrbitL10n.Wiki.planBannerHeldDraftOffline), tone: .amber, to: .plan)
                    : Banner(text: l10n.t(OrbitL10n.Wiki.planBannerHeldDraftSetup), tone: .amber, to: .settings)
            }
            return why == .runnerOffline
                ? Banner(text: l10n.t(OrbitL10n.Wiki.planBannerHeldWriteOffline), tone: .amber, to: .plan)
                : Banner(text: l10n.t(OrbitL10n.Wiki.planBannerHeldWriteSetup), tone: .amber, to: .settings)
        case .draftFailed: return Banner(text: l10n.t(OrbitL10n.Wiki.planBannerDraftFailed), tone: .amber, to: .plan)
        case .draftReady: return Banner(text: l10n.t(OrbitL10n.Wiki.planBannerDraftReady), tone: .amber, to: .plan)
        case .changes:
            return Banner(text: counted(OrbitL10n.Wiki.planBannerChanges, (state.proposals ?? []).count, l10n), tone: .amber, to: .plan)
        case .drafting:
            let text = job?.startedAt.map { l10n.t(OrbitL10n.Wiki.planBannerDraftingStarted, ["ago": .text(WikiHealthLogic.ago($0, now: now, l10n: l10n))]) }
                ?? l10n.t(OrbitL10n.Wiki.planBannerDrafting)
            return Banner(text: text, tone: .blue, to: .plan)
        case .queued: return Banner(text: l10n.t(OrbitL10n.Wiki.planBannerQueued), tone: .blue, to: .plan)
        case .writing:
            let counts = buildCounts(buildJob(state), docs: docs) ?? (0, 0)
            return Banner(text: l10n.t(OrbitL10n.Wiki.planBannerWriting, [
                "done": .text(WikiArticleCopy.count(counts.done, l10n: l10n)),
                "total": .text(WikiArticleCopy.count(counts.total, l10n: l10n)),
            ]), tone: .blue, to: .plan)
        case .noPlan: return Banner(text: l10n.t(OrbitL10n.Wiki.planBannerNoPlan), tone: .blue, to: .plan)
        }
    }

    /// One of Activity's amber plan banners: the home's banner for one kind of thing that waits, and how
    /// many of `pending` it is.
    public struct WaitingBanner: Equatable, Sendable {
        public let banner: Banner
        public let look: Look
        public let count: Int
    }

    /// Activity's amber plan banners (`wikiPlanWaitingBanners`, design §12.3.3): the home's banner for each
    /// kind of thing of the plan that waits on the owner, in the order the looks win — held, the draft that
    /// failed, the draft to confirm, the changes — each with how many of `pending` it is, so a page's amber
    /// banners add up to the number on the bar's Activity badge. Empty when nothing waits.
    public static func waitingBanners(_ state: WikiPlanState, now: Date, docs: (written: Int, total: Int)?,
                                      runnerOnline: Bool?, l10n: OrbitL10n = OrbitL10n(.en)) -> [WaitingBanner] {
        let held = held(openJob(state) ?? buildJob(state), runnerOnline: runnerOnline) != nil ? 1 : 0
        let waiting: [(Look, Int)] = [
            (.held, held),
            (.draftFailed, failedJob(state) != nil ? 1 : 0),
            (.draftReady, state.draft != nil ? 1 : 0),
            (.changes, (state.proposals ?? []).count),
        ]
        return waiting.filter { $0.1 > 0 }.map { look, count in
            WaitingBanner(banner: banner(look, state: state, now: now, docs: docs, runnerOnline: runnerOnline, l10n: l10n),
                          look: look, count: count)
        }
    }
}
