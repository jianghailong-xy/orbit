import Foundation

// The Wiki's documents on the native pages (criterion 10 revised 2026-09-28, mocks 24, 26, 28) — the Swift
// half of the web's `src/web/src/lib/wikiDocs.ts`: the directory by the confirmed plan's categories and
// documents, the home's documents, one document with its sentences' marks and footnotes, and Browse by
// category and the A–Z index by document.
//
// Every sentence is a constant here, not a literal in a view, because `WikiDocsCopyParityTests` looks each
// one up in the web source; every reading is proved against the cases in `src/shared/src/wiki-docs.fixture.json`,
// which the web's `lib/wikiDocs.test.ts` reads too.
//
// Pure, with no SwiftUI, so it is tested on Linux like the rest of this directory.

/// Every sentence the document pages say. The web's constant each one mirrors is named beside it.
public enum WikiDocCopy {
    /// The Contents sheet's fourth row (mock 26 ②).
    public static func plan(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.directoryPlan) }
    public static var plan: String { plan(OrbitL10n(.en)) }                                          // WIKI_DIRECTORY_PLAN
    /// The reader and scope block (mock 24 ①).
    public static func question(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.docQuestion) }
    public static var question: String { question(OrbitL10n(.en)) }                                  // WIKI_DOC_QUESTION
    public static func writtenFor(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.docWrittenFor) }
    public static var writtenFor: String { writtenFor(OrbitL10n(.en)) }                              // WIKI_DOC_WRITTEN_FOR
    public static func covers(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.docCovers) }
    public static var covers: String { covers(OrbitL10n(.en)) }                                      // WIKI_DOC_COVERS
    public static func notCovered(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.docNotCovered) }
    public static var notCovered: String { notCovered(OrbitL10n(.en)) }                              // WIKI_DOC_NOT_COVERED
    public static func scopeFolded(_ l10n: OrbitL10n) -> String {
        "\(writtenFor(l10n)) · \(covers(l10n)) · \(notCovered(l10n))"
    }
    public static var scopeFolded: String { scopeFolded(OrbitL10n(.en)) }                            // WIKI_DOC_SCOPE_FOLDED
    /// The sentence marks, and the section that has a withdrawn sentence (mock 24 ②).
    public static func noSource(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.markNoSource) }
    public static var noSource: String { noSource(OrbitL10n(.en)) }                                  // WIKI_MARK_NO_SOURCE
    public static func notVerified(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.markNotVerified) }
    public static var notVerified: String { notVerified(OrbitL10n(.en)) }                            // WIKI_MARK_NOT_VERIFIED
    public static func withdrawn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.markWithdrawn) }
    public static var withdrawn: String { withdrawn(OrbitL10n(.en)) }                                // WIKI_MARK_WITHDRAWN
    public static func rewritePending(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.rewritePending) }
    public static var rewritePending: String { rewritePending(OrbitL10n(.en)) }                      // WIKI_REWRITE_PENDING
    /// The banner over a document past the threshold.
    public static func needsReview(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.docNeedsReview) }
    public static var needsReview: String { needsReview(OrbitL10n(.en)) }                            // WIKI_DOC_NEEDS_REVIEW
    public static func nextMarked(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.nextMarked) }
    public static var nextMarked: String { nextMarked(OrbitL10n(.en)) }                              // WIKI_NEXT_MARKED
    public static func notWritten(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.docNotWritten) }
    public static var notWritten: String { notWritten(OrbitL10n(.en)) }                              // WIKI_DOC_NOT_WRITTEN
    public static func sectionNotWritten(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.docSectionNotWritten) }
    public static var sectionNotWritten: String { sectionNotWritten(OrbitL10n(.en)) }                // WIKI_DOC_SECTION_NOT_WRITTEN
    /// A section's drawn diagram, as assistive technology names it (the web figure's `aria-label`).
    public static func diagram(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.docDiagram) }
    public static var diagram: String { diagram(OrbitL10n(.en)) }                                    // WIKI_DOC_DIAGRAM
    /// The footnotes under the text, the footnote sheet, and the entries under the document.
    public static func footnotes(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.footnotes) }
    public static var footnotes: String { footnotes(OrbitL10n(.en)) }                                // WIKI_DOC_FOOTNOTES
    public static func viaEntry(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.viaEntry) }
    public static var viaEntry: String { viaEntry(OrbitL10n(.en)) }                                  // WIKI_VIA_ENTRY
    public static func noQuoteGiven(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.noQuoteGiven) }
    public static var noQuoteGiven: String { noQuoteGiven(OrbitL10n(.en)) }                          // WIKI_NO_QUOTE_GIVEN
    public static func entries(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.entriesLabel) }
    public static var entries: String { entries(OrbitL10n(.en)) }                                    // WIKI_DOC_ENTRIES
    public static func openTheEntry(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.openTheEntry) }
    public static var openTheEntry: String { openTheEntry(OrbitL10n(.en)) }                          // WIKI_OPEN_THE_ENTRY
    /// Browse's grey state of a document no run has written.
    public static func notWrittenShort(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.docNotWrittenShort) }
    public static var notWrittenShort: String { notWrittenShort(OrbitL10n(.en)) }                    // WIKI_DOC_NOT_WRITTEN_SHORT

    /// The lines a code footnote's sheet shows of its excerpt before `… N more lines` (`WIKI_EXCERPT_LINES_PHONE`).
    public static let excerptLinesPhone = 6
    /// The footnotes the list shows before `Show N more` (`WIKI_FOOTNOTES_SHOWN`).
    public static let footnotesShown = 15
    /// The entries a kind group shows on a phone before `Show N more` (`WIKI_DOC_GROUP_SHOWN_PHONE`).
    public static let groupShownPhone = 3
    /// The sections Browse shows of an open document on a phone (`WIKI_BROWSE_SECTIONS_SHOWN_PHONE`).
    public static let browseSectionsShownPhone = 6

    /// A section's kind as the pages name it (`WIKI_SECTION_KIND_LABELS`).
    public static func sectionKind(_ kind: WikiPlanSectionKind?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch kind {
        case .overview?: return l10n.t(OrbitL10n.Wiki.sectionKindOverview)
        case .concepts?: return l10n.t(OrbitL10n.Wiki.sectionKindConcepts)
        case .flow?: return l10n.t(OrbitL10n.Wiki.sectionKindFlow)
        case .interface?: return l10n.t(OrbitL10n.Wiki.sectionKindInterface)
        case .data?: return l10n.t(OrbitL10n.Wiki.sectionKindData)
        case .ops?: return l10n.t(OrbitL10n.Wiki.sectionKindOps)
        case .pitfalls?: return l10n.t(OrbitL10n.Wiki.sectionKindPitfalls)
        case .decisions?: return l10n.t(OrbitL10n.Wiki.sectionKindDecisions)
        case .conventions?: return l10n.t(OrbitL10n.Wiki.sectionKindConventions)
        case .other?: return l10n.t(OrbitL10n.Wiki.sectionKindOther)
        case .unknown?, nil: return l10n.t(OrbitL10n.Wiki.sectionKindOther)
        }
    }

    /// A footnote's kind of original (`WIKI_FOOTNOTE_KIND_LABELS`).
    public static func footnoteKind(_ kind: WikiDocFootnoteKind, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch kind {
        case .designDoc: return l10n.t(OrbitL10n.Wiki.fnKindDesignDoc)
        case .code: return l10n.t(OrbitL10n.Wiki.fnKindCode)
        case .contract: return l10n.t(OrbitL10n.Wiki.fnKindContract)
        case .turn, .event, .toolCall: return l10n.t(OrbitL10n.Wiki.fnKindSession)
        case .task: return l10n.t(OrbitL10n.Wiki.fnKindTask)
        case .taskComment: return l10n.t(OrbitL10n.Wiki.fnKindTaskComment)
        case .approval: return l10n.t(OrbitL10n.Wiki.fnKindApproval)
        case .ownerDecision: return l10n.t(OrbitL10n.Wiki.fnKindOwnerDecision)
        case .mergeReceipt: return l10n.t(OrbitL10n.Wiki.fnKindMergeReceipt)
        case .note: return l10n.t(OrbitL10n.Wiki.fnKindNote)
        case .unknown: return l10n.t(OrbitL10n.Wiki.fnKindSource)
        }
    }

    /// The card's verdict, right of its head (`WIKI_VERDICT_CARD`).
    public static func verdictCard(_ verdict: WikiDocVerdict, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch verdict {
        case .verified: return l10n.t(OrbitL10n.Wiki.verdictCardVerified)
        case .notFound: return l10n.t(OrbitL10n.Wiki.verdictCardNotFound)
        case .noQuote: return l10n.t(OrbitL10n.Wiki.verdictCardNoQuote)
        case .unresolved, .unknown: return l10n.t(OrbitL10n.Wiki.verdictCardUnresolved)
        }
    }

    /// The same verdict in the list under the text (`WIKI_VERDICT_LIST`).
    public static func verdictList(_ verdict: WikiDocVerdict, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch verdict {
        case .verified: return l10n.t(OrbitL10n.Wiki.verdictListVerified)
        case .notFound: return l10n.t(OrbitL10n.Wiki.verdictListNotFound)
        case .noQuote: return l10n.t(OrbitL10n.Wiki.verdictListNoQuote)
        case .unresolved, .unknown: return l10n.t(OrbitL10n.Wiki.verdictListUnresolved)
        }
    }

    public static func moreLines(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.moreLines, ["count": .number(n), "formatted": .text(WikiArticleCopy.count(n, l10n: l10n))])
    }
    public static func moreSections(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.moreSections, ["count": .number(n), "formatted": .text(WikiArticleCopy.count(n, l10n: l10n))])
    }
    public static func entriesHint(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.docEntriesHint, ["count": .text(WikiArticleCopy.count(n, l10n: l10n))])
    }
    public static func seeFootnote(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.seeFootnote, ["n": .number(n)])
    }
    /// A footnote marker as the text carries it: `[7]`.
    public static func noteLabel(_ n: Int) -> String { "[\(n)]" }

    /// `§7`, `§3 and §7`, `§3, §5 and §7`: sections named together in a sentence (`wikiSectionList`).
    public static func sectionList(_ numbers: [Int], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let marks = Array(Set(numbers)).sorted().map { "§\($0)" }
        guard marks.count > 1 else { return marks.first ?? "" }
        return l10n.t(OrbitL10n.Wiki.listJoinAnd, [
            "head": .text(marks.dropLast().joined(separator: ", ")),
            "tail": .text(marks[marks.count - 1]),
        ])
    }

    /// `Sep 15, 07:37`: when a record a footnote quotes was made, in the reader's zone (`wikiMonthDayTime`).
    public static func monthDayTime(_ iso: String?, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let iso else { return nil }
        let said = WikiModeLogic.runWhen(iso, timeZone: timeZone, l10n: l10n)
        return said.isEmpty ? nil : said
    }

    // The home, by the confirmed plan (design §12.3.1, mocks 30 ③, 31 ① ⑥).

    /// The line under the home's head once a plan is confirmed: `35 documents · 5 written` (`wikiDocsWritten`).
    public static func docsWritten(total: Int, written: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.docsWritten, [
            "docs": .text(WikiCopy.documentCount(total, l10n: l10n)),
            "written": .text(WikiArticleCopy.count(written, l10n: l10n)),
        ])
    }
    /// A category's documents not written yet, folded into one row under its written ones (`wikiNotWrittenYet`).
    public static func notWrittenYet(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.notWrittenYet, ["count": .text(WikiArticleCopy.count(n, l10n: l10n))])
    }
    /// A category none of whose documents is written yet, as its one row (`wikiDocsNotWrittenYet`).
    public static func docsNotWrittenYet(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.docsNotWrittenYet, ["docs": .text(WikiCopy.documentCount(n, l10n: l10n))])
    }
}

public enum WikiDocLogic {
    // MARK: orders

    /// A document page's blocks, top to bottom — the web phone's order (`WIKI_DOC_SECTIONS`), and the one
    /// the native page iterates.
    public enum Section: String, CaseIterable, Sendable {
        case crumb, title, tags, updated, review, scope, body, footnotes, entries
    }

    /// The footnote card's parts, top to bottom — the sheet's (`WIKI_FOOTNOTE_CARD_PARTS`).
    public enum CardPart: String, CaseIterable, Sendable {
        case head, quote, problem, place, via, open
    }

    // MARK: one document's head

    private static func sectionCountText(_ n: Int, _ l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Wiki.sectionCount, ["count": .number(n), "formatted": .text(WikiArticleCopy.count(n, l10n: l10n))])
    }

    private static func sentenceCountText(_ n: Int, _ l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Wiki.sentenceCount, ["count": .number(n), "formatted": .text(WikiArticleCopy.count(n, l10n: l10n))])
    }

    /// Which kinds of original a document's quotes come from, as its tags and its footnotes' heading count them.
    private static let quoteGroups: [(kinds: [WikiDocFootnoteKind], key: String)] = [
        ([.turn, .event, .toolCall], OrbitL10n.Wiki.quoteSession),
        ([.designDoc, .code, .contract], OrbitL10n.Wiki.quoteCodeDoc),
        ([.task, .taskComment], OrbitL10n.Wiki.quoteTask),
        ([.approval, .ownerDecision, .mergeReceipt], OrbitL10n.Wiki.quoteRecord),
        ([.note], OrbitL10n.Wiki.quoteNote),
    ]

    /// How many of a document's footnotes quote each kind of original (`wikiQuoteCounts`).
    public static func quoteCounts(_ footnotes: [WikiDocFootnote], l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        quoteGroups.compactMap { group in
            let n = footnotes.filter { group.kinds.contains($0.kind) }.count
            return n > 0 ? l10n.t(group.key, ["count": .number(n), "formatted": .text(WikiArticleCopy.count(n, l10n: l10n))]) : nil
        }
    }

    /// The tags after the category (`wikiDocTags`): its sections, its footnotes, and what they quote.
    public static func tags(_ doc: WikiDoc, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        let footnotes = doc.footnotes ?? []
        var tags = [sectionCountText((doc.sections ?? []).count, l10n)]
        if !footnotes.isEmpty {
            let fnCount = l10n.t(OrbitL10n.Wiki.footnoteCount, ["count": .number(footnotes.count), "formatted": .text(WikiArticleCopy.count(footnotes.count, l10n: l10n))])
            tags += [fnCount] + quoteCounts(footnotes, l10n: l10n)
        }
        return tags
    }

    /// The line under the tags (`wikiDocUpdatedParts`): when and at which commit, from which plan version,
    /// how many sentences. None for a document no run has written.
    public static func updatedParts(_ doc: WikiDoc, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        guard doc.written else { return [] }
        let day = doc.updatedAt.flatMap { WikiModeLogic.monthDay($0, timeZone: timeZone, l10n: l10n) } ?? ""
        let updated = doc.repoSha.map { l10n.t(OrbitL10n.Wiki.docUpdatedAt, ["day": .text(day), "ref": .text(WikiLogic.shortSha($0))]) }
            ?? l10n.t(OrbitL10n.Wiki.docUpdated, ["day": .text(day)])
        let version = doc.writtenFromPlanVersion ?? doc.planVersion ?? 0
        return [
            updated,
            l10n.t(OrbitL10n.Wiki.docWrittenByPlan, ["by": .text(WikiCopy.historyMaintenance(l10n)), "version": .number(version)]),
            sentenceCountText(doc.counts?.sentences ?? 0, l10n),
        ]
    }

    /// The amber end of that line on a document under the threshold (`wikiDocUpdatedWarn`).
    public static func updatedWarn(_ doc: WikiDoc, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard doc.written, doc.status != .needsReview else { return nil }
        var parts: [String] = []
        if let n = doc.counts?.unsourced, n > 0 { parts.append(l10n.t(OrbitL10n.Wiki.docWithoutSource, ["count": .text(WikiArticleCopy.count(n, l10n: l10n))])) }
        if let n = doc.counts?.unverified, n > 0 { parts.append(l10n.t(OrbitL10n.Wiki.docNotVerifiedCount, ["count": .text(WikiArticleCopy.count(n, l10n: l10n))])) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// The threshold as the banner says it: `5%` (contract `docs.rules.needsReviewAbove`).
    public static let needsReviewThreshold = "5%"

    /// The banner's sentence after `Needs review ·` (`wikiDocNeedsReviewText`).
    public static func needsReviewText(_ doc: WikiDoc, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let counts = doc.counts
        let marked = (counts?.unsourced ?? 0) + (counts?.unverified ?? 0)
        let share = String(format: "%.1f", ((doc.unsourcedShare ?? 0) * 1000).rounded() / 10)
        return l10n.t(OrbitL10n.Wiki.docNeedsReviewText, [
            "marked": .text(WikiArticleCopy.count(marked, l10n: l10n)),
            "sentences": .text(sentenceCountText(counts?.sentences ?? 0, l10n)),
            "share": .text(share),
            "threshold": .text(needsReviewThreshold),
        ])
    }

    /// The mark a sentence wears (`WikiSentenceMark`).
    public enum Mark: String, CaseIterable, Sendable {
        case unsourced, unverified, withdrawn

        /// Its word (`WIKI_MARK_LABELS`).
        public var label: String { label(OrbitL10n(.en)) }
        public func label(_ l10n: OrbitL10n) -> String {
            switch self {
            case .unsourced: return WikiDocCopy.noSource(l10n)
            case .unverified: return WikiDocCopy.notVerified(l10n)
            case .withdrawn: return WikiDocCopy.withdrawn(l10n)
            }
        }
    }

    /// The mark a sentence wears, or nil for a sourced sentence or a transition (`wikiSentenceMark`).
    public static func mark(_ sentence: WikiDocSentence) -> Mark? {
        switch sentence.status {
        case .unsourced: return .unsourced
        case .unverified: return .unverified
        case .withdrawn: return .withdrawn
        default: return nil
        }
    }

    /// The banner's legend: each mark the document has, with how many sentences wear it (`wikiDocLegend`).
    public static func legend(_ doc: WikiDoc, l10n: OrbitL10n = OrbitL10n(.en)) -> [(mark: Mark, label: String, count: Int)] {
        let counts = doc.counts
        return Mark.allCases.compactMap { mark in
            let n: Int
            switch mark {
            case .unsourced: n = counts?.unsourced ?? 0
            case .unverified: n = counts?.unverified ?? 0
            case .withdrawn: n = counts?.withdrawn ?? 0
            }
            return n > 0 ? (mark, mark.label(l10n), n) : nil
        }
    }

    /// The sections a withdrawal left waiting for the next run (`wikiDocRewriteNote`).
    public static func rewriteNote(_ sections: [WikiDocSection], l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let stale = sections.filter { $0.stale == true }.compactMap(\.number)
        return stale.isEmpty ? nil : l10n.t(OrbitL10n.Wiki.docRewriteNote, ["sections": .text(WikiDocCopy.sectionList(stale, l10n: l10n))])
    }

    /// The sentence under a document no run has written yet (`wikiDocNotWrittenNote`).
    public static func notWrittenNote(written: Int?, total: Int?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let written, let total {
            return l10n.t(OrbitL10n.Wiki.docNotWrittenNoteCount, [
                "written": .text(WikiArticleCopy.count(written, l10n: l10n)),
                "total": .number(total),
                "totalFormatted": .text(WikiArticleCopy.count(total, l10n: l10n)),
            ])
        }
        return l10n.t(OrbitL10n.Wiki.docNotWrittenNote)
    }

    /// The phone's folded reader-and-scope row: how many lines each of its three fields holds (`wikiDocScopeCounts`).
    public static func scopeCounts(_ doc: WikiDoc, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        [doc.audience?.count ?? 0, doc.scopeIn?.count ?? 0, doc.scopeOut?.count ?? 0]
            .map { WikiArticleCopy.count($0, l10n: l10n) }
            .joined(separator: " · ")
    }

    /// Where a «Not covered» line leaves its matter: `→ 3.2`, the document's number, else its title (`wikiScopeTarget`).
    public static func scopeTarget(_ target: WikiDoc.ScopeOut.Target) -> String {
        "→ \(target.number ?? target.title ?? target.slug)"
    }

    // MARK: a marked sentence, explained

    /// What a footnote points at, as the explanations name it.
    private static func originWord(_ note: WikiDocFootnote, _ l10n: OrbitL10n) -> String {
        switch note.kind {
        case .code: return l10n.t(OrbitL10n.Wiki.originCode)
        case .designDoc: return l10n.t(OrbitL10n.Wiki.originDesignDoc)
        case .contract: return l10n.t(OrbitL10n.Wiki.originContract)
        default: return l10n.t(OrbitL10n.Wiki.originRecord)
        }
    }

    /// The record a footnote quotes, as a sentence names it: `event #2703`, `turn #4`, `tool call Bash` (`wikiRecordName`).
    public static func recordName(_ note: WikiDocFootnote, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch note.kind {
        case .turn: return note.seq.map { l10n.t(OrbitL10n.Wiki.recordTurnSeq, ["seq": .number($0)]) } ?? l10n.t(OrbitL10n.Wiki.recordTurn)
        case .event: return note.seq.map { l10n.t(OrbitL10n.Wiki.recordEventSeq, ["seq": .number($0)]) } ?? l10n.t(OrbitL10n.Wiki.recordEvent)
        case .toolCall: return note.label.map { l10n.t(OrbitL10n.Wiki.recordToolCallLabel, ["label": .text($0)]) } ?? l10n.t(OrbitL10n.Wiki.recordToolCall)
        case .task: return l10n.t(OrbitL10n.Wiki.recordTask)
        case .taskComment: return l10n.t(OrbitL10n.Wiki.recordComment)
        case .approval: return note.label.map { l10n.t(OrbitL10n.Wiki.recordApprovalLabel, ["label": .text($0)]) } ?? l10n.t(OrbitL10n.Wiki.recordApproval)
        case .ownerDecision: return l10n.t(OrbitL10n.Wiki.recordDecision)
        case .mergeReceipt: return l10n.t(OrbitL10n.Wiki.recordMergeReceipt)
        case .note: return l10n.t(OrbitL10n.Wiki.recordNote)
        default: return l10n.t(OrbitL10n.Wiki.recordLines)
        }
    }

    /// A rejection keeps nobody, so in a team it says "a member".
    private static func withdrawClause(_ reason: WikiDocWithdrawReason, _ l10n: OrbitL10n, _ reader: TeamAccounts.Reader?) -> String {
        switch reason {
        case .rejected: return l10n.decided(OrbitL10n.Wiki.withdrawRejected, OrbitL10n.Wiki.withdrawRejectedByMember,
                                            by: reader?.decidedBy(nil, l10n: l10n))
        case .retired: return l10n.t(OrbitL10n.Wiki.withdrawRetired)
        case .superseded: return l10n.t(OrbitL10n.Wiki.withdrawSuperseded)
        case .anchorChanged: return l10n.t(OrbitL10n.Wiki.withdrawAnchorChanged)
        case .anchorMissing: return l10n.t(OrbitL10n.Wiki.withdrawAnchorMissing)
        case .outOfScope, .unknown: return l10n.t(OrbitL10n.Wiki.withdrawLeft)
        }
    }

    /// Why a marked sentence wears its mark (`WikiMarkNote`): the tap bubble's words.
    public struct MarkNote: Equatable, Sendable {
        /// Bold, first: `No source.`
        public let title: String
        public let text: String
        /// The footnote a not-verified sentence failed on: `See footnote [10]`.
        public let see: Int?
        /// The entry a withdrawn sentence came through: `Open the entry ›`.
        public let entryId: String?
    }

    /// Why a marked sentence wears its mark (`wikiMarkNote`).
    public static func markNote(_ sentence: WikiDocSentence, section: WikiDocSection, doc: WikiDoc,
                                timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en),
                                reader: TeamAccounts.Reader? = nil) -> MarkNote? {
        let number = section.number ?? 0
        switch mark(sentence) {
        case .unsourced?:
            return MarkNote(title: l10n.t(OrbitL10n.Wiki.markNoSourceTitle),
                            text: l10n.t(OrbitL10n.Wiki.markNoSourceText, ["section": .number(number)]),
                            see: nil, entryId: nil)
        case .unverified?:
            let notes = Dictionary((doc.footnotes ?? []).map { ($0.n, $0) }, uniquingKeysWith: { first, _ in first })
            let failed = (sentence.notes ?? []).compactMap { notes[$0] }.first { $0.verdict != .verified }
            var text = l10n.t(OrbitL10n.Wiki.markNotVerifiedDefault)
            if let failed {
                switch failed.verdict {
                case .noQuote: text = l10n.t(OrbitL10n.Wiki.markNotVerifiedNoQuote, ["origin": .text(originWord(failed, l10n))])
                case .notFound: text = l10n.t(OrbitL10n.Wiki.markNotVerifiedNotFound, ["record": .text(recordName(failed, l10n: l10n))])
                case .unresolved: text = l10n.t(OrbitL10n.Wiki.markNotVerifiedUnresolved)
                default: break
                }
            }
            return MarkNote(title: l10n.t(OrbitL10n.Wiki.markNotVerifiedTitle), text: text, see: failed?.n, entryId: nil)
        case .withdrawn?:
            guard let withdrawn = sentence.withdrawn else { return nil }
            if withdrawn.reason == .outOfScope {
                return MarkNote(title: l10n.t(OrbitL10n.Wiki.markWithdrawnTitle),
                                text: l10n.t(OrbitL10n.Wiki.markWithdrawnOutOfScope, ["section": .number(number)]),
                                see: nil, entryId: nil)
            }
            let entry = (doc.entries ?? []).first { $0.id == withdrawn.entryId }
            let name = entry.map { "「\($0.title)」" } ?? l10n.t(OrbitL10n.Wiki.anEntryQuoteFallback)
            let day = withdrawn.at.flatMap { WikiModeLogic.monthDay($0, timeZone: timeZone, l10n: l10n) }
            let clause = withdrawClause(withdrawn.reason, l10n, reader)
            let text = day.map {
                l10n.t(OrbitL10n.Wiki.markWithdrawnEntryOn, ["name": .text(name), "clause": .text(clause), "day": .text($0), "section": .number(number)])
            } ?? l10n.t(OrbitL10n.Wiki.markWithdrawnEntry, ["name": .text(name), "clause": .text(clause), "section": .number(number)])
            return MarkNote(title: l10n.t(OrbitL10n.Wiki.markWithdrawnTitle), text: text, see: nil, entryId: withdrawn.entryId)
        case nil:
            return nil
        }
    }

    // MARK: a footnote

    /// A repository original: its lines are read on the runner at a sha, not by the server.
    public static func isRepo(_ note: WikiDocFootnote) -> Bool {
        note.kind == .designDoc || note.kind == .code || note.kind == .contract
    }

    private static func eventSubLabel(_ label: String, _ l10n: OrbitL10n) -> String? {
        switch label {
        case "assistant": return l10n.t(OrbitL10n.Wiki.fnSubAgentReply)
        case "user": return l10n.t(OrbitL10n.Wiki.fnSubUserMessage)
        case "tool_use": return l10n.t(OrbitL10n.Wiki.fnSubToolCall)
        case "tool_result": return l10n.t(OrbitL10n.Wiki.fnSubCommandOutput)
        case "error": return l10n.t(OrbitL10n.Wiki.fnSubError)
        case "thinking": return l10n.t(OrbitL10n.Wiki.fnSubThinking)
        case "result": return l10n.t(OrbitL10n.Wiki.fnSubRunResult)
        case "status": return l10n.t(OrbitL10n.Wiki.fnSubStatus)
        default: return nil
        }
    }

    /// Whose words a record footnote quotes, after its kind (`wikiFootnoteSubLabel`).
    public static func subLabel(_ note: WikiDocFootnote, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch note.kind {
        case .turn: return note.label == "steer" ? l10n.t(OrbitL10n.Wiki.fnSubSteer) : l10n.t(OrbitL10n.Wiki.fnSubUserMessage)
        case .event: return note.label.flatMap { eventSubLabel($0, l10n) }
        case .toolCall: return l10n.t(OrbitL10n.Wiki.fnSubCommandOutput)
        case .taskComment: return note.label == "AGENT" ? l10n.t(OrbitL10n.Wiki.fnSubAgentComment) : note.label == "USER" ? l10n.t(OrbitL10n.Wiki.fnSubYourComment) : nil
        default: return nil
        }
    }

    /// `L330–341`, or `L12` for one line (`wikiLineRange`).
    public static func lineRange(_ start: Int?, _ end: Int?) -> String? {
        guard let start else { return nil }
        if let end, end != start { return "L\(start)–\(end)" }
        return "L\(start)"
    }

    /// A repository original's first part: `docs/architecture.md § Execution model`, `src/x.ts · Symbol`.
    private static func repoWhere(_ note: WikiDocFootnote) -> String {
        let path = note.path ?? note.location ?? ""
        if note.kind == .designDoc, let section = note.section { return "\(path) § \(section)" }
        if note.kind == .code, let symbol = note.symbol { return "\(path) · \(symbol)" }
        return path
    }

    /// A record's place: what it belongs to, its own name, and when it was made.
    private static func recordParts(_ note: WikiDocFootnote, withProject: Bool, timeZone: TimeZone, l10n: OrbitL10n) -> [String] {
        var parts: [String] = []
        switch note.kind {
        case .turn, .event, .toolCall, .approval:
            if let title = note.sessionTitle { parts.append(title) }
            if withProject, let project = note.projectTitle { parts.append(project) }
        case .task, .taskComment:
            if let title = note.taskTitle { parts.append(title) }
            if withProject, let project = note.projectTitle { parts.append(project) }
        case .mergeReceipt:
            if let title = note.taskTitle ?? note.sessionTitle { parts.append(title) }
        case .ownerDecision:
            if let project = note.projectTitle { parts.append(project) }
        case .note:
            return [note.notePath ?? note.location ?? ""]
        default:
            break
        }
        parts.append(recordName(note, l10n: l10n))
        if let when = WikiDocCopy.monthDayTime(note.at, timeZone: timeZone, l10n: l10n) { parts.append(when) }
        return parts
    }

    /// Where a footnote's original is, in the list under the text (`wikiFootnoteWhere`).
    public static func footnoteWhere(_ note: WikiDocFootnote, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        isRepo(note) ? repoWhere(note) : recordParts(note, withProject: false, timeZone: timeZone, l10n: l10n).joined(separator: " · ")
    }

    /// The card's place line (`wikiFootnotePlace`): a record with its project, a repository original with its lines.
    public static func footnotePlace(_ note: WikiDocFootnote, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if isRepo(note) {
            let lines = lineRange(note.lineStart, note.lineEnd)
            return lines.map { "\(repoWhere(note)) · \($0)" } ?? repoWhere(note)
        }
        return recordParts(note, withProject: true, timeZone: timeZone, l10n: l10n).joined(separator: " · ")
    }

    /// `https://github.com/<owner>/<repo>` for a space whose repository is on GitHub, else nil (`wikiGithubRepo`).
    public static func githubRepo(_ repoUrlNorm: String?) -> String? {
        guard let text = repoUrlNorm,
              let regex = try? NSRegularExpression(pattern: #"^github\.com/([^/\s]+)/([^/\s]+?)(?:\.git)?/?$"#),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let owner = Range(match.range(at: 1), in: text), let repo = Range(match.range(at: 2), in: text)
        else { return nil }
        return "https://github.com/\(text[owner])/\(text[repo])"
    }

    /// Where a footnote's one button goes (`WikiFootnoteOpen`).
    public enum OpenTarget: Equatable, Sendable {
        /// The session's transcript, opened at the quoted record (`SessionRecordLink`).
        case sessionRecord(session: String, record: String)
        case task(String)
        case session(String)
        case project(String)
        /// The repository's host, in the browser.
        case external(URL)
    }

    public struct FootnoteOpen: Equatable, Sendable {
        public let label: String
        public let target: OpenTarget
    }

    /// The characters `encodeURIComponent` leaves as they are.
    private static let uriComponent = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")

    /// The footnote's way to its original (`wikiFootnoteOpen`; the phone sheet's one button, owner's call
    /// 2026-09-29): a session record opens its session at that record, a comment its task, repository lines
    /// the file on GitHub at the commit the run read it at. Nil where Orbit has nothing to open — a note.
    public static func footnoteOpen(_ note: WikiDocFootnote, github: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> FootnoteOpen? {
        if isRepo(note) {
            guard let github, let path = note.path, let sha = note.sha else { return nil }
            var lines = ""
            if let start = note.lineStart {
                lines = "#L\(start)"
                if let end = note.lineEnd, end != start { lines += "-L\(end)" }
            }
            let encoded = path.split(separator: "/", omittingEmptySubsequences: false)
                .map { $0.addingPercentEncoding(withAllowedCharacters: uriComponent) ?? String($0) }
                .joined(separator: "/")
            guard let url = URL(string: "\(github)/blob/\(sha)/\(encoded)\(lines)") else { return nil }
            return FootnoteOpen(label: l10n.t(OrbitL10n.Wiki.openOnGithub, ["ref": .text(WikiLogic.shortSha(sha))]), target: .external(url))
        }
        let record = note.sessionRecord.map { OpenTarget.sessionRecord(session: $0.session, record: $0.record) }
        switch note.kind {
        case .turn: return record.map { FootnoteOpen(label: l10n.t(OrbitL10n.Wiki.openAtTurn), target: $0) }
        case .event: return record.map { FootnoteOpen(label: l10n.t(OrbitL10n.Wiki.openAtEvent), target: $0) }
        case .toolCall: return record.map { FootnoteOpen(label: l10n.t(OrbitL10n.Wiki.openAtToolCall), target: $0) }
        case .task: return note.taskId.map { FootnoteOpen(label: l10n.t(OrbitL10n.Wiki.openTheTask), target: .task($0)) }
        case .taskComment: return note.taskId.map { FootnoteOpen(label: l10n.t(OrbitL10n.Wiki.openTheComment), target: .task($0)) }
        case .approval, .mergeReceipt: return note.sessionId.map { FootnoteOpen(label: l10n.t(OrbitL10n.Wiki.openTheSession), target: .session($0)) }
        case .ownerDecision: return note.projectId.map { FootnoteOpen(label: l10n.t(OrbitL10n.Wiki.openTheProject), target: .project($0)) }
        default: return nil
        }
    }

    /// The red line of a footnote that did not check (`wikiFootnoteProblem`).
    public static func footnoteProblem(_ note: WikiDocFootnote, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch note.verdict {
        case .notFound:
            return l10n.t(OrbitL10n.Wiki.fnProblemNotFound, ["record": .text(recordName(note, l10n: l10n))])
        case .noQuote:
            let what: String
            if isRepo(note) {
                switch note.kind {
                case .designDoc: what = l10n.t(OrbitL10n.Wiki.fnProblemNoQuoteDesignDoc)
                case .code: what = l10n.t(OrbitL10n.Wiki.fnProblemNoQuoteCode)
                default: what = l10n.t(OrbitL10n.Wiki.fnProblemNoQuoteContract)
                }
            } else {
                what = l10n.t(OrbitL10n.Wiki.fnProblemNoQuoteRecord)
            }
            return l10n.t(OrbitL10n.Wiki.fnProblemNoQuote, ["what": .text(what)])
        case .unresolved:
            return l10n.t(OrbitL10n.Wiki.fnProblemUnresolved)
        default:
            return nil
        }
    }

    /// A quote as the pages print it, in curly quotes (`wikiQuoted`).
    public static func quoted(_ quote: String) -> String { "“\(quote)”" }

    /// One line of a repository footnote's excerpt, and whether the quote is on it (`WikiExcerptLine`).
    public struct ExcerptLine: Equatable, Sendable, Identifiable {
        public let n: Int
        public let text: String
        public let quoted: Bool
        public var id: Int { n }
    }

    private static func replacing(_ text: String, _ pattern: String, with: String) -> String {
        text.replacingOccurrences(of: pattern, with: with, options: .regularExpression)
    }

    /// A line's words without a comment's opening marks, whitespace folded: what a quote is looked for in.
    private static func lineCore(_ text: String) -> String {
        var core = replacing(text, #"^\s*(?:/\*\*?|\*/|\*|//+|#+|--)\s?"#, with: "")
        core = replacing(core, #"\s*\*/\s*$"#, with: "")
        core = replacing(core, #"\s+"#, with: " ")
        return core.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The excerpt's lines, numbered from the first line the runner read, the quoted ones lit, and how many
    /// are left after the first `shown` (`wikiExcerptLines`).
    public static func excerptLines(_ note: WikiDocFootnote, shown: Int) -> (lines: [ExcerptLine], more: Int) {
        guard var excerpt = note.excerpt, !excerpt.isEmpty else { return ([], 0) }
        if excerpt.hasSuffix("\n") { excerpt.removeLast() }
        let all = excerpt.components(separatedBy: "\n")
        let start = note.lineStart ?? 1
        let quote = note.quote.map { replacing($0, #"\s+"#, with: " ").trimmingCharacters(in: .whitespacesAndNewlines) } ?? ""
        let lines = all.enumerated().map { i, text -> ExcerptLine in
            let core = lineCore(text)
            let lit = !quote.isEmpty && !core.isEmpty && (core.contains(quote) || (core.utf16.count >= 8 && quote.contains(core)))
            return ExcerptLine(n: start + i, text: text, quoted: lit)
        }
        return (Array(lines.prefix(shown)), max(0, lines.count - shown))
    }

    /// The footnotes' heading line (`wikiFootnotesSummary`): `45 · 14 session quotes · 30 code & doc quotes · 1 note`.
    public static func footnotesSummary(_ footnotes: [WikiDocFootnote], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        ([WikiArticleCopy.count(footnotes.count, l10n: l10n)] + quoteCounts(footnotes, l10n: l10n)).joined(separator: " · ")
    }

    // MARK: the entries under the document

    /// What happened to a via entry that left the wiki (`wikiViaEntryStatus`).
    public static func viaEntryStatus(_ entry: WikiDocViaEntry, l10n: OrbitL10n = OrbitL10n(.en),
                                      reader: TeamAccounts.Reader? = nil) -> String? {
        switch entry.status {
        case .rejected?: return l10n.decided(OrbitL10n.Wiki.viaRejectedByYou, OrbitL10n.Wiki.viaRejectedByMember,
                                             by: reader?.decidedBy(nil, l10n: l10n))
        case .retired?: return l10n.t(OrbitL10n.Wiki.viaRetired)
        case .superseded?: return l10n.t(OrbitL10n.Wiki.viaSuperseded)
        default: return nil
        }
    }

    /// A via entry that left the wiki, under its title (`wikiViaEntryNote`): what happened, and what that did.
    public static func viaEntryNote(_ entry: WikiDocViaEntry, doc: WikiDoc, l10n: OrbitL10n = OrbitL10n(.en),
                                    reader: TeamAccounts.Reader? = nil) -> String? {
        var withdrawn: [Int] = []
        var count = 0
        for section in doc.sections ?? [] {
            for block in section.blocks ?? [] {
                for sentence in block.sentences ?? [] where sentence.withdrawn?.entryId == entry.id {
                    count += 1
                    withdrawn.append(section.number ?? 0)
                }
            }
        }
        var parts = viaEntryStatus(entry, l10n: l10n, reader: reader).map { [$0] } ?? []
        if count == 1 { parts.append(l10n.t(OrbitL10n.Wiki.viaSentenceWithdrawn, ["sections": .text(WikiDocCopy.sectionList(withdrawn, l10n: l10n))])) }
        else if count > 1 { parts.append(l10n.t(OrbitL10n.Wiki.viaSentencesWithdrawn, ["sections": .text(WikiDocCopy.sectionList(withdrawn, l10n: l10n))])) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// One of the kind groups the entries are drawn in.
    public struct EntryGroup: Equatable, Sendable, Identifiable {
        public let title: String
        public let note: String
        public let entries: [WikiDocViaEntry]
        public var id: String { title }
    }

    /// The entries by kind (`wikiDocEntryGroups`), in the topic page's groups, each in the order its quotes
    /// first appear.
    public static func entryGroups(_ entries: [WikiDocViaEntry], l10n: OrbitL10n = OrbitL10n(.en)) -> [EntryGroup] {
        func first(_ entry: WikiDocViaEntry) -> Int { (entry.notes ?? []).min() ?? Int.max }
        return WikiArticleLogic.entryGroupKinds(l10n).compactMap { group in
            let held = entries.filter { entry in entry.kind.map(group.kinds.contains) ?? false }
                .sorted { a, b in first(a) != first(b) ? first(a) < first(b) : a.id < b.id }
            return held.isEmpty ? nil : EntryGroup(title: group.title, note: group.note, entries: held)
        }
    }

    // MARK: the directory, by the confirmed plan

    public struct DirectorySection: Equatable, Sendable, Identifiable {
        public let key: String
        public let number: Int
        public let title: String
        public let written: Bool
        public let stale: Bool
        public var id: String { key }
    }

    public struct DirectoryDoc: Equatable, Sendable, Identifiable {
        public let slug: String
        public let number: String
        public let title: String
        public let written: Bool
        /// An amber dot: the whole document is marked.
        public let needsReview: Bool
        public let sections: [DirectorySection]
        public var id: String { slug }
    }

    public struct DirectoryGroup: Equatable, Sendable, Identifiable {
        public let key: String
        public let number: Int
        public let title: String
        public let docs: [DirectoryDoc]
        public var id: String { key }
    }

    /// The directory's groups (`wikiDocDirectoryGroups`): the plan's categories in its order, each with its
    /// documents; a category with none left out.
    public static func directoryGroups(_ directory: WikiDocsDirectory) -> [DirectoryGroup] {
        directory.categories.compactMap { category in
            let docs = category.docs ?? []
            guard !docs.isEmpty else { return nil }
            return DirectoryGroup(
                key: category.key, number: category.number ?? 0,
                title: category.title.isEmpty ? category.key : category.title,
                docs: docs.map { doc in
                    DirectoryDoc(slug: doc.slug, number: doc.number ?? "", title: doc.title.isEmpty ? doc.slug : doc.title,
                                 written: doc.written ?? false, needsReview: doc.status == .needsReview,
                                 sections: (doc.sections ?? []).map {
                                     DirectorySection(key: $0.key, number: $0.number ?? 0, title: $0.title,
                                                      written: $0.written ?? false, stale: $0.stale ?? false)
                                 })
                })
        }
    }

    /// Whether a space reads by its documents (a plan is confirmed), or still by topic (`wikiReadsByDocs`).
    public static func readsByDocs(_ directory: WikiDocsDirectory?) -> Bool { directory?.plan != nil }

    // MARK: the home, by the confirmed plan (design §12.3.1, mocks 30 ③, 31 ① ③ ⑥)

    /// The line under the home's head (`wikiHomeLine`): the confirmed plan's documents and how many are written;
    /// before a plan, the topic articles the home lists in its place; with neither, `No documents yet`.
    public static func homeLine(_ directory: WikiDocsDirectory?, articles: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let directory, readsByDocs(directory) {
            let docs = directory.categories.flatMap { $0.docs ?? [] }
            return WikiDocCopy.docsWritten(total: directory.docs?.total ?? docs.count,
                                           written: directory.docs?.written ?? docs.filter { $0.written == true }.count,
                                           l10n: l10n)
        }
        return articles > 0 ? WikiArticleCopy.articleCount(articles, l10n: l10n) : WikiCopy.noDocuments(l10n)
    }

    /// A written document on the home: its number, title and lead, and whether it is new to the reader.
    public struct HomeDoc: Equatable, Sendable, Identifiable {
        public let slug: String
        public let number: String
        public let title: String
        /// Its two lines (contract `docs.lead`); nil when the read carries none.
        public let lead: String?
        /// A blue dot: written after the reader last looked at the home.
        public let fresh: Bool
        public var id: String { slug }
    }

    /// A document not written yet, as its category's folded row opens to it: its number and title, in grey.
    public struct HomeTodo: Equatable, Sendable, Identifiable {
        public let slug: String
        public let number: String
        public let title: String
        public var id: String { slug }
    }

    /// One category of the home: its written documents, then the ones not written yet, which fold into one row.
    public struct HomeCategory: Equatable, Sendable, Identifiable {
        public let key: String
        public let number: Int
        public let title: String
        public let written: [HomeDoc]
        public let notWritten: [HomeTodo]
        public var id: String { key }
    }

    /// The home's documents (`wikiHomeCategories`): the confirmed plan's categories in its order — a category
    /// with no document left out, as the directory leaves it — each with its documents in the plan's order, the
    /// written ones first. `seen` is when the reader last looked at the home (`WikiSeenLog`): a document written
    /// after it is new, and every written one is to a reader who has not looked before; nil, before the stamp
    /// is read, marks none.
    public static func homeCategories(_ directory: WikiDocsDirectory, seen: Double?) -> [HomeCategory] {
        directory.categories.compactMap { category in
            let docs = category.docs ?? []
            guard !docs.isEmpty else { return nil }
            return HomeCategory(
                key: category.key, number: category.number ?? 0,
                title: category.title.isEmpty ? category.key : category.title,
                written: docs.filter { $0.written == true }.map { doc in
                    HomeDoc(slug: doc.slug, number: doc.number ?? "", title: doc.title.isEmpty ? doc.slug : doc.title,
                            lead: doc.lead, fresh: seen.map { WikiSeenLog.isNew(doc.updatedAt, seen: $0) } ?? false)
                },
                notWritten: docs.filter { $0.written != true }.map { doc in
                    HomeTodo(slug: doc.slug, number: doc.number ?? "", title: doc.title.isEmpty ? doc.slug : doc.title)
                })
        }
    }

    /// A category's folded row (`wikiNotWrittenRow`): `+3 not written yet` under written ones, `3 documents · Not
    /// written yet` alone; none when all are written.
    public static func notWrittenRow(_ category: HomeCategory, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard !category.notWritten.isEmpty else { return nil }
        return category.written.isEmpty
            ? WikiDocCopy.docsNotWrittenYet(category.notWritten.count, l10n: l10n)
            : WikiDocCopy.notWrittenYet(category.notWritten.count, l10n: l10n)
    }

    // MARK: Browse by category, by document

    private static func sectionCount(_ docs: [WikiDocsDirectory.Doc]) -> Int {
        docs.reduce(0) { $0 + ($1.sections ?? []).count }
    }

    /// Browse's line under its title (`wikiDocsBrowseSummary`): `49 documents · 10 categories · 371 sections`, `plan v1`.
    public static func browseSummary(_ directory: WikiDocsDirectory, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        let categories = directory.categories.filter { !($0.docs ?? []).isEmpty }
        let docs = directory.categories.flatMap { $0.docs ?? [] }
        let catsText = l10n.t(OrbitL10n.Wiki.categoryCount, ["count": .number(categories.count), "formatted": .text(WikiArticleCopy.count(categories.count, l10n: l10n))])
        var parts = ["\(WikiCopy.documentCount(docs.count, l10n: l10n)) · \(catsText) · \(sectionCountText(sectionCount(docs), l10n))"]
        if let plan = directory.plan { parts.append(l10n.t(OrbitL10n.Wiki.planVersionShort, ["version": .number(plan.version)])) }
        return parts
    }

    /// A category's line beside its title (`wikiDocsCategoryLine`): `3 documents · 20 sections`.
    public static func categoryLine(_ category: WikiDocsDirectory.Category, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let docs = category.docs ?? []
        return "\(WikiCopy.documentCount(docs.count, l10n: l10n)) · \(sectionCountText(sectionCount(docs), l10n))"
    }

    /// A document's state beside its sections' count in Browse (`wikiDocsDocLine`).
    public enum DocState: Equatable, Sendable {
        case needsReview, notWritten

        public var text: String { text(OrbitL10n(.en)) }
        public func text(_ l10n: OrbitL10n) -> String { self == .needsReview ? WikiDocCopy.needsReview(l10n) : WikiDocCopy.notWrittenShort(l10n) }
        /// `warn` (amber) or `muted` (grey), as the web's tones.
        public var tone: String { self == .needsReview ? "warn" : "muted" }
    }

    public static func docLine(_ doc: WikiDocsDirectory.Doc, l10n: OrbitL10n = OrbitL10n(.en)) -> (sections: String, state: DocState?) {
        let sections = sectionCountText((doc.sections ?? []).count, l10n)
        if doc.written != true { return (sections, .notWritten) }
        return (sections, doc.status == .needsReview ? .needsReview : nil)
    }

    // MARK: the A–Z index, by document

    /// The index's line under its title (`wikiDocsIndexSummary`).
    public static func indexSummary(_ items: [WikiDocsIndex.Item], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let docs = items.filter { $0.kind == "doc" }.count
        return l10n.t(OrbitL10n.Wiki.docsIndexSummary, [
            "docs": .text(WikiCopy.documentCount(docs, l10n: l10n)),
            "sections": .text(sectionCountText(items.count - docs, l10n)),
        ])
    }

    /// An index row's second line (`wikiDocsIndexMeta`): `1.3 · 产品概览 · document`, or `§2 in 7.1 Runner 架构与注册`.
    public static func indexMeta(_ item: WikiDocsIndex.Item, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if item.kind == "doc" {
            return l10n.t(OrbitL10n.Wiki.docsIndexMetaDoc, [
                "number": .text(item.docNumber ?? ""),
                "category": .text(item.category?.title ?? item.category?.key ?? ""),
            ])
        }
        return l10n.t(OrbitL10n.Wiki.docsIndexMetaSection, [
            "section": .number(item.sectionNumber ?? 0),
            "docNumber": .text(item.docNumber ?? ""),
            "docTitle": .text(item.docTitle ?? item.docSlug),
        ])
    }

    public struct IndexGroup: Equatable, Sendable, Identifiable {
        public let letter: String
        public let items: [WikiDocsIndex.Item]
        public var id: String { letter }
    }

    /// Every title under its letter (`wikiDocsIndexGroups`), the letters in the bar's order, each group by
    /// pinyin, a document before a section of the same title.
    public static func indexGroups(_ items: [WikiDocsIndex.Item]) -> [IndexGroup] {
        let sorted = items.sorted { a, b in
            switch WikiArticleLogic.pinyinOrder(a.title, b.title) {
            case .orderedAscending: return true
            case .orderedDescending: return false
            case .orderedSame:
                if a.kind != b.kind { return a.kind == "doc" }
                switch WikiArticleLogic.pinyinOrder(a.docNumber ?? "", b.docNumber ?? "") {
                case .orderedAscending: return true
                case .orderedDescending: return false
                case .orderedSame: return (a.sectionNumber ?? 0) < (b.sectionNumber ?? 0)
                }
            }
        }
        var byLetter: [String: [WikiDocsIndex.Item]] = [:]
        for item in sorted { byLetter[WikiArticleLogic.indexInitial(item.title), default: []].append(item) }
        return WikiArticleLogic.indexLetters.compactMap { letter in byLetter[letter].map { IndexGroup(letter: letter, items: $0) } }
    }
}

extension WikiDocsIndex.Item: Identifiable {
    /// A document, or a section of one.
    public var id: String { "\(docSlug):\(sectionKey ?? "")" }
}
