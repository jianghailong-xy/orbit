import Foundation

/// The wiki chat's pure logic on iOS and macOS (docs/wiki-chat-design.md §3–§9, board 42 ⑤), on Linux-testable
/// values: what a card is and offers, what waits on the owner, the round button's look, the line under an applied
/// card, the attachment lines, the Docs rows — the client half of `@orbit/shared`'s `wikiChat.ts`, held to
/// `src/shared/src/wiki-chat.fixture.json` by `WikiChatContractTests` — and what the web's
/// `src/web/src/lib/wikiChat.ts` works out for its panel: which chat the button opens, where a new one runs, and the
/// composer's attachments. Nothing here is stored that the server already says (design §3: derived on read).
public enum WikiChatLogic {
    // MARK: the chat's numbers (contract `chat.rules`)

    /// The most sentences one selection attaches (design §4.2).
    public static let selectionSentencesMax = 20
    /// The most sections one card rewrites (design §8.2).
    public static let rewritesMax = 5
    /// The most chats one read of a space lists.
    public static let chatsListed = 50
    /// The most sections a space's rewrite cards write without a press in one UTC day (design §7.2, option A).
    public static let chatAutoSectionsPerDay = 20
    /// What stands for a chat not started yet where a chat's session id would (the web's `?chat=new`).
    public static let newChat = "new"

    /// The round button (design §3, contract `chat.fab.where`): 56 across and 16 from the edges plus the safe area
    /// on a phone, 52 and 24 on a wider window; the page's foot keeps 88 clear for it.
    public enum Fab {
        public static let phoneDiameter: Double = 56
        public static let phoneInset: Double = 16
        public static let wideDiameter: Double = 52
        public static let wideInset: Double = 24
        public static let footClearance: Double = 88
    }

    /// `{name}` filled from `values`; a name it has no value for stays as it was, as the shared `fill` leaves it.
    public static func fill(_ template: String, _ values: [String: String]) -> String {
        var out = ""
        var rest = Substring(template)
        while let open = rest.firstIndex(of: "{") {
            out += rest[..<open]
            let after = rest[rest.index(after: open)...]
            if let close = after.firstIndex(of: "}") {
                let name = String(after[..<close])
                let isName = !name.isEmpty && name.allSatisfy { $0.isLetter || $0.isNumber || $0 == "_" }
                if isName, let value = values[name] {
                    out += value
                } else {
                    out += rest[open...close]
                }
                rest = after[after.index(after: close)...]
            } else {
                out += rest[open...]
                rest = ""
            }
        }
        return out + rest
    }

    // MARK: cards (contract `chat.drafts`)

    /// Design §7.3, read top to bottom: the first that holds is the card's state (`wikiChatDraftState`).
    public static func draftState(_ facts: WikiChatDraftFacts) -> WikiChatDraftState {
        if facts.decision == .applied || facts.decision == .edited { return facts.undone ? .undone : .applied }
        if facts.autoQueued { return facts.undone ? .undone : .rewritten }
        if facts.decision == .discarded { return .discarded }
        if facts.replaced { return .replaced }
        if !facts.chatOpen { return .notApplied }
        if facts.baseMoved { return .changed }
        return .draft
    }

    private static func kindWord(_ rawKind: String?, l10n: OrbitL10n) -> String {
        guard let rawKind else { return l10n.t(OrbitL10n.Wiki.entryWord) }
        if l10n.language == .en { return rawKind }
        switch rawKind {
        case "principle":  return l10n.t(OrbitL10n.Wiki.kindPrinciple)
        case "convention": return l10n.t(OrbitL10n.Wiki.kindConvention)
        case "decision":   return l10n.t(OrbitL10n.Wiki.kindDecision)
        case "pitfall":    return l10n.t(OrbitL10n.Wiki.kindPitfall)
        case "recipe":     return l10n.t(OrbitL10n.Wiki.kindRecipe)
        case "concept":    return l10n.t(OrbitL10n.Wiki.kindConcept)
        case "assumption": return l10n.t(OrbitL10n.Wiki.kindAssumption)
        default:           return rawKind
        }
    }

    /// The card's name after `Draft · ` (`wikiChatDraftLabel`).
    public static func draftLabel(_ kind: WikiChatDraftKind, ops: [WikiChatDraftOp] = [], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if kind == .rewrite { return WikiChatCopy.cardRewrite(l10n) }
        if kind == .plan { return WikiChatCopy.cardPlan(l10n) }
        guard ops.count == 1, let only = ops.first else {
            return l10n.t(OrbitL10n.Wiki.chatCardChanges, ["n": .text("\(ops.count)")])
        }
        switch only.op {
        case .add:       return l10n.t(OrbitL10n.Wiki.chatCardAddKind, ["kind": .text(kindWord(only.kind, l10n: l10n))])
        case .amend:     return WikiChatCopy.cardAmend(l10n)
        case .supersede: return WikiChatCopy.cardSupersede(l10n)
        case .retire:    return WikiChatCopy.cardRetire(l10n)
        case .reinforce: return WikiChatCopy.cardReinforce(l10n)
        case .challenge: return WikiChatCopy.cardChallenge(l10n)
        case .unknown:   return l10n.t(OrbitL10n.Wiki.chatCardChanges, ["n": .text("1")])
        }
    }

    /// The card's status line: `Draft · <label>` while it is open, its state after (`wikiChatCardTitle`) — an applied
    /// card still waiting in Review (`appliedInReview`) says so rather than that it is confirmed. `name` is who
    /// confirmed it, nil where the reader did.
    public static func cardTitle(_ state: WikiChatDraftState, label: String, inReview: Bool = false, l10n: OrbitL10n = OrbitL10n(.en),
                                 by name: String? = nil) -> String {
        switch state {
        case .draft:      return l10n.t(OrbitL10n.Wiki.chatCardDraft, ["label": .text(label)])
        case .replaced:   return WikiChatCopy.cardReplaced(l10n)
        case .changed:    return WikiChatCopy.cardChanged(l10n)
        case .applied:    return inReview ? WikiChatCopy.cardAppliedInReview(l10n) : WikiChatCopy.cardApplied(l10n, by: name)
        case .rewritten:  return WikiChatCopy.cardRewritten(l10n)
        case .discarded:  return WikiChatCopy.cardDiscarded(l10n)
        case .notApplied: return WikiChatCopy.cardNotApplied(l10n)
        case .undone:     return WikiChatCopy.cardUndone(l10n)
        case .unknown:    return label
        }
    }

    /// Whether an applied card still waits in Review (contract `chat.drafts.states.applied`, `wikiChatAppliedInReview`):
    /// it holds a challenge whose decision is pending. Its press raised the flag on the entry, which the owner answers
    /// in Review — re-confirms, amends or retires the entry — so nothing of it is confirmed yet.
    public static func appliedInReview(_ state: WikiChatDraftState, ops: [WikiChatDraftOp]) -> Bool {
        state == .applied && ops.contains { $0.op == .challenge && $0.decision == "pending" }
    }

    public static func appliedInReview(_ card: WikiChatDraftView) -> Bool {
        appliedInReview(card.state, ops: card.ops.map { WikiChatDraftOp(op: $0.op, decision: $0.decision) })
    }

    /// The challenge an In Review card's note opens in Review (`wikiChatInReviewOp`).
    public static func inReviewOp(_ card: WikiChatDraftView) -> WikiChatDraftOpView? {
        guard appliedInReview(card) else { return nil }
        return card.ops.first { $0.op == .challenge && $0.decision == "pending" }
    }

    /// The waiting reasons the owner fixes in Wiki settings, beside which a card offers Settings.
    public static let settingsReasons: Set<WikiDocsFollowWaiting> = [.noWorkspace, .runnerMissing]

    /// The buttons a card shows, in the order it shows them (`wikiChatCardActions`).
    public static func cardActions(_ card: WikiChatCard) -> [WikiChatAction] {
        switch card.state {
        case .draft:
            // A rewrite card held out of option A's bounds is applied as any other (design §7.2): Apply, not Rewrite.
            if card.kind == .rewrite { return [.apply, .discard] }
            if card.kind == .plan { return [.applyRebuild, .openInPlan, .discard] }
            return [.apply, .edit, .discard]
        case .changed:
            return [.redo, .discard]
        case .applied, .rewritten:
            var actions: [WikiChatAction] = []
            if card.undoable { actions.append(.undo) }
            if card.kind == .entry { actions.append(.openEntry) }
            // The plan page holds every version: where the owner changes the plan again, or sees why Undo is off (C17).
            if card.kind == .plan { actions.append(.openInPlan) }
            if let rewrite = card.rewrite {
                if rewrite.result == .waiting, let reason = rewrite.reason, settingsReasons.contains(reason) { actions.append(.settings) }
                if rewrite.result == .failed { actions.append(.tryAgain) }
                if rewrite.result == .updated || rewrite.result == .same { actions.append(.seeChanges) }
            }
            return actions
        default:
            return []
        }
    }

    /// What an applied plan card that can no longer be undone says under its title (`wikiChatPlanMovedNote`, contract
    /// `chat.drafts.states.applied`, C17): the plan moved on since its press, so Undo is off and Open in Plan is where
    /// the plan changes again. Nil for any other card: an applied plan card is undoable exactly while the plan stands
    /// where its press left it.
    public static func planMovedNote(_ card: WikiChatCard, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        card.kind == .plan && card.state == .applied && !card.undoable ? WikiChatCopy.cardPlanMovedNote(l10n) : nil
    }

    /// The line under a rewrite card held for a press (`wikiChatHeldLine`, contract `chat.drafts.auto`): `Apply to
    /// write: …`, or the wait for the other draft that rewrites the same section. Nil for a card that is not held.
    public static func heldLine(_ held: WikiChatRewriteHeld?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch held {
        case .web?:    return WikiChatCopy.cardHeldWeb(l10n)
        case .budget?: return WikiChatCopy.cardHeldBudget(l10n)
        case .draft?:  return WikiChatCopy.cardHeldDraft(l10n)
        default:       return nil
        }
    }

    /// Whether an applied card's rewrite waits on the owner — what it adds to the Wiki's waiting count W (contract
    /// `chat.waiting`, `wikiChatRewriteWaits`): held up until it is not; read the same or failed until seen.
    public static func rewriteWaits(_ card: WikiChatCard) -> Bool {
        guard card.state == .applied || card.state == .rewritten, let rewrite = card.rewrite else { return false }
        if rewrite.result == .waiting { return true }
        return (rewrite.result == .same || rewrite.result == .failed) && !rewrite.seen
    }

    /// Whether the round button counts a card as needing the owner: an open draft, or a rewrite that waits.
    public static func cardNeedsYou(_ card: WikiChatCard) -> Bool {
        card.state == .draft || card.state == .changed || rewriteWaits(card)
    }

    /// A space's cards that add to W, one each (`wikiChatWaiting`, contract `space.list.chatWaiting`).
    public static func waiting(_ cards: [WikiChatCard]) -> Int {
        cards.filter(rewriteWaits).count
    }

    // MARK: the round button (contract `chat.fab`)

    /// The three counts over a space's chats (`wikiChatFabCounts`).
    public static func fabCounts(_ chats: [WikiChatFabChat]) -> WikiChatFabCounts {
        var counts = WikiChatFabCounts()
        for chat in chats {
            if chat.open {
                counts.needsYou += chat.approvals
                if chat.turnActive { counts.working = true }
            }
            for card in chat.cards {
                if cardNeedsYou(card) { counts.needsYou += 1 }
                guard card.state == .applied || card.state == .rewritten, let rewrite = card.rewrite else { continue }
                if rewrite.result == .rewriting { counts.working = true }
                if rewrite.result == .updated && !rewrite.seen { counts.updated += 1 }
            }
        }
        return counts
    }

    /// The button's look and its hover words (`wikiChatFabState`): needs you, then working, then updated, then idle.
    public static func fabState(_ counts: WikiChatFabCounts, l10n: OrbitL10n = OrbitL10n(.en)) -> (state: WikiChatFabState, label: String) {
        if counts.needsYou > 0 {
            return (.needsYou, WikiChatCopy.fabNeedsYou(counts.needsYou, l10n: l10n))
        }
        if counts.working { return (.working, WikiChatCopy.fabWorking(l10n)) }
        if counts.updated > 0 { return (.updated, WikiChatCopy.fabUpdated(l10n)) }
        return (.idle, WikiChatCopy.fabIdle(l10n))
    }

    /// The button as it is drawn (the web's `wikiChatFab`): its look, its words, and the amber number it carries.
    public struct FabLook: Equatable, Sendable {
        public let state: WikiChatFabState
        public let label: String
        /// The amber number: the needs-you count while it needs the owner, else 0 (nothing drawn).
        public let count: Int
    }

    /// From the chats read's counts; none read yet, or a server without chats, is at rest.
    public static func fab(_ counts: WikiChatFabCounts?, l10n: OrbitL10n = OrbitL10n(.en)) -> FabLook {
        let read = counts ?? WikiChatFabCounts()
        let (state, label) = fabState(read, l10n: l10n)
        return FabLook(state: state, label: label, count: state == .needsYou ? read.needsYou : 0)
    }

    /// The pages of the Wiki that wear the button (design §3): every one but the space's Settings — a share link
    /// is not a page of this app — and only once a space is open, since a chat belongs to one.
    public static func fabShown(settingsOnTop: Bool, hasSpace: Bool) -> Bool {
        hasSpace && !settingsOnTop
    }

    /// Activity's one amber line for W's chat part (`wikiChatWaitingBanner`), nil with nothing waiting.
    public static func waitingBanner(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard n > 0 else { return nil }
        return l10n.t(OrbitL10n.Wiki.chatWaitingBanner, ["count": .number(n)])
    }

    // MARK: where, and the line under an applied card (contract `chat.drafts.results`)

    /// "3.1 §3": the document's number and the section's (`wikiChatWhere`).
    public static func place(doc: String, section: String) -> String {
        "\(doc) §\(section)"
    }

    /// "A", "A and B", "A, B and C".
    static func listed(_ items: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard items.count > 1, let last = items.last else { return items.joined() }
        return l10n.t(OrbitL10n.Wiki.listJoinAnd, [
            "head": .text(items.dropLast().joined(separator: ", ")),
            "tail": .text(last),
        ])
    }

    /// The line under an applied card (`wikiChatResultLine`, board 42 ③).
    public static func resultLine(_ rewrite: WikiChatCardRewrite, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let place = listed(rewrite.sections.map(\.place), l10n: l10n)
        switch rewrite.result {
        case .rewriting:
            if let sha = rewrite.sha {
                return l10n.t(OrbitL10n.Wiki.chatResultRewritingFrom, ["where": .text(place), "sha": .text(String(sha.prefix(7)))])
            }
            return l10n.t(OrbitL10n.Wiki.chatResultRewriting, ["where": .text(place)])
        case .waiting:
            return l10n.t(OrbitL10n.Wiki.chatResultWaiting, ["reason": .text(rewrite.reason.map { WikiChatCopy.waitingReason($0, l10n: l10n) } ?? "")])
        case .failed:
            return WikiChatCopy.resultFailed(l10n)
        default:
            let parts = rewrite.sections.map { section -> String in
                switch section.result {
                case .updated?:
                    return l10n.t(OrbitL10n.Wiki.chatResultSentences, ["where": .text(section.place), "count": .number(section.changed ?? 0)])
                case .gone?:
                    return l10n.t(OrbitL10n.Wiki.chatResultGone, ["where": .text(section.place)])
                default:
                    return l10n.t(OrbitL10n.Wiki.chatResultSame, ["where": .text(section.place)])
                }
            }
            let lead = rewrite.sections.contains { $0.result == .updated } ? [WikiChatCopy.resultUpdatedLead(l10n)] : []
            return (lead + parts).joined(separator: " · ")
        }
    }

    /// The line that floats over the page once the chat is folded away and a rewrite came out updated (board 42 ⑤,
    /// third phone): `Wiki updated · 3.1 §3`, naming the sections whose sentences changed.
    public static func updatedPill(_ rewrite: WikiChatCardRewrite, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard rewrite.result == .updated else { return nil }
        let changed = rewrite.sections.filter { $0.result == .updated }.map(\.place)
        guard !changed.isEmpty else { return nil }
        return ([WikiChatCopy.resultUpdatedLead(l10n)] + changed).joined(separator: " · ")
    }

    // MARK: versions: See changes and the Docs rows (contract `docs.versions`)

    /// "after maintenance", "after <title> merged" … (`wikiDocVersionReason`).
    /// `restorer`: the team's word for who restored it, nil when that is the reader.
    public static func versionReason(_ reason: WikiDocVersionReason, l10n: OrbitL10n = OrbitL10n(.en), restorer: String? = nil) -> String {
        switch reason.kind {
        case .maintenance: return l10n.t(OrbitL10n.Wiki.chatReasonMaintenance)
        case .build:       return l10n.t(OrbitL10n.Wiki.chatReasonBuild, ["version": .text(reason.planVersion.map(String.init) ?? "")])
        case .merge:       return l10n.t(OrbitL10n.Wiki.chatReasonMerge, ["title": .text(reason.title ?? "")])
        case .landing:     return l10n.t(OrbitL10n.Wiki.chatReasonLanding, ["title": .text(reason.title ?? "")])
        case .chat:        return l10n.t(OrbitL10n.Wiki.chatReasonChat, ["title": .text(reason.title ?? "")])
        case .restore:     return l10n.decided(OrbitL10n.Wiki.chatReasonRestore, OrbitL10n.Wiki.chatReasonRestoreByMember, by: restorer)
        case .unknown:     return ""
        }
    }

    /// See changes' heading: the reason with a capital, and the commit when there is one (`wikiDocVersionHeading`).
    public static func versionHeading(_ reason: WikiDocVersionReason, l10n: OrbitL10n = OrbitL10n(.en), restorer: String? = nil) -> String {
        let phrase = versionReason(reason, l10n: l10n, restorer: restorer)
        let head = phrase.prefix(1).uppercased() + phrase.dropFirst()
        guard let sha = reason.sha else { return head }
        return "\(head) · \(sha.prefix(7))"
    }

    /// "1 sentence changed", "3 sentences changed", "reads the same" (`wikiDocChanged`).
    public static func changed(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if n == 0 { return WikiChatCopy.changedSame(l10n) }
        return l10n.t(OrbitL10n.Wiki.chatChangesSentences, ["count": .number(n)])
    }

    /// One Docs row of Activity's Recently changed (contract `docs.versions.reads.changes`).
    public enum DocChange: Equatable, Sendable {
        case section(place: String, reason: WikiDocVersionReason, changed: Int)
        case left(Int)
    }

    /// What a Docs row says (`wikiDocChangeLine`).
    public static func changeLine(_ change: DocChange, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch change {
        case .left(let n):
            return l10n.t(OrbitL10n.Wiki.chatChangesLeft, ["count": .number(n)])
        case .section(let place, let reason, let n):
            if reason.kind == .restore {
                return l10n.t(OrbitL10n.Wiki.chatChangesRestored, ["where": .text(place), "changed": .text(changed(n, l10n: l10n))])
            }
            return l10n.t(OrbitL10n.Wiki.chatChangesRewritten, [
                "where": .text(place),
                "reason": .text(versionReason(reason, l10n: l10n)),
                "changed": .text(changed(n, l10n: l10n)),
            ])
        }
    }

    // MARK: the attachment lines (contract `chat.notes`)

    /// A chat note's attributes, as its block's opening tag carries them.
    public enum Note: Equatable, Sendable {
        case chat
        case contents
        case pageDoc(doc: String, section: String)
        case pageEntry(title: String)
        /// A plan page; `section` when it shows one of its document's sections (C12).
        case pagePlan(doc: String, section: String? = nil)
        case selection(doc: String, section: String, toSection: String?, sentences: Int, sources: Int)
        case drafts(applied: Int, edited: Int, discarded: Int, undone: Int, rewritten: Int = 0, settled: Int = 0)
    }

    /// The four blocks a chat's delivery appends (contract `chat.notes.*.tag`).
    public static let noteTags: [String: String] = [
        "chat": "orbit_wiki_chat", "contents": "orbit_wiki_contents", "page": "orbit_wiki_page", "selection": "orbit_wiki_selection", "drafts": "orbit_wiki_drafts",
    ]

    /// What a chat note is named as where a note is named (`describeNote`; `wikiChatNoteLabel`, board 42 ②).
    public static func noteLabel(_ note: Note, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch note {
        case .chat:
            return WikiChatCopy.noteChat(l10n)
        case .contents:
            return WikiChatCopy.noteContents(l10n)
        case .pageDoc(let doc, let section):
            return l10n.t(OrbitL10n.Wiki.chatNotePageDoc, ["where": .text(place(doc: doc, section: section))])
        case .pageEntry(let title):
            return l10n.t(OrbitL10n.Wiki.chatNotePageEntry, ["title": .text(title)])
        case .pagePlan(let doc, let section):
            return l10n.t(OrbitL10n.Wiki.chatNotePagePlan, ["doc": .text(section.map { place(doc: doc, section: $0) } ?? doc)])
        case .selection(let doc, let section, let to, let sentences, let sources):
            let at = to.map { $0 != section ? "\(place(doc: doc, section: section))–§\($0)" : place(doc: doc, section: section) }
                ?? place(doc: doc, section: section)
            return l10n.t(OrbitL10n.Wiki.chatNoteSelection, [
                "where": .text(at),
                "sentences": .text(l10n.t(OrbitL10n.Wiki.chatNoteSentences, ["count": .number(sentences)])),
                "sources": .text(l10n.t(OrbitL10n.Wiki.chatNoteSources, ["count": .number(sources)])),
            ])
        case .drafts(let applied, let edited, let discarded, let undone, let rewritten, let settled):
            let counts = [
                (applied, OrbitL10n.Wiki.chatNoteApplied),
                (edited, OrbitL10n.Wiki.chatNoteEdited),
                (discarded, OrbitL10n.Wiki.chatNoteDiscarded),
                (undone, OrbitL10n.Wiki.chatNoteUndone),
                (rewritten, OrbitL10n.Wiki.chatNoteRewritten),
                (settled, OrbitL10n.Wiki.chatNoteSettled),
            ]
                .filter { $0.0 > 0 }
                .map { l10n.t($0.1, ["n": .text("\($0.0)")]) }
            return l10n.t(OrbitL10n.Wiki.chatNoteDrafts, ["counts": .text(counts.joined(separator: ", "))])
        }
    }

    /// A chat note read back from its block's opening tag (`parseWikiChatNoteTag`): nil for any other block, or one
    /// whose tag lacks what its line needs — which a client then names as any block it does not know.
    public static func parseNoteTag(_ block: String) -> Note? {
        let text = block.drop { $0.isWhitespace }
        guard text.first == "<" else { return nil }
        let tag = String(text.dropFirst().prefix { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") })
        guard tag.hasPrefix("orbit_wiki_"), let close = text.firstIndex(of: ">") else { return nil }
        let head = text[text.index(text.startIndex, offsetBy: 1 + tag.count)..<close]
        guard head.isEmpty || head.first?.isWhitespace == true else { return nil }
        let attributes = noteAttributes(String(head))
        guard let attributes else { return nil }
        func value(_ name: String) -> String? { attributes[name] }
        let doc = value("doc") ?? value("slug")
        let section = value("section") ?? value("key")
        func number(_ name: String) -> Int? {
            guard let raw = value(name), !raw.isEmpty, raw.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
            return Int(raw)
        }
        switch tag {
        case "orbit_wiki_chat":
            return .chat
        case "orbit_wiki_contents":
            return .contents
        case "orbit_wiki_page":
            switch value("of") {
            case "doc":
                guard let doc, let section else { return nil }
                return .pageDoc(doc: doc, section: section)
            case "entry":
                guard let title = value("title") ?? value("entry") else { return nil }
                return .pageEntry(title: title)
            case "plan":
                guard let doc else { return nil }
                return .pagePlan(doc: doc, section: section)
            default:
                return nil
            }
        case "orbit_wiki_selection":
            guard let doc, let section, let sentences = number("sentences"), let sources = number("sources") else { return nil }
            let to = value("to").flatMap { $0.isEmpty ? nil : $0 }
            return .selection(doc: doc, section: section, toSection: to, sentences: sentences, sources: sources)
        case "orbit_wiki_drafts":
            return .drafts(applied: number("applied") ?? 0, edited: number("edited") ?? 0,
                           discarded: number("discarded") ?? 0, undone: number("undone") ?? 0,
                           rewritten: number("rewritten") ?? 0, settled: number("settled") ?? 0)
        default:
            return nil
        }
    }

    /// `name="value"` pairs, each value's `&amp;` `&quot;` `&lt;` `&gt;` read back; nil when the head is not only that.
    private static func noteAttributes(_ head: String) -> [String: String]? {
        var out: [String: String] = [:]
        var rest = Substring(head)
        while true {
            rest = rest.drop { $0.isWhitespace }
            if rest.isEmpty { return out }
            let name = rest.prefix { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
            guard !name.isEmpty else { return nil }
            rest = rest.dropFirst(name.count)
            guard rest.hasPrefix("=\"") else { return nil }
            rest = rest.dropFirst(2)
            guard let end = rest.firstIndex(of: "\"") else { return nil }
            out[String(name)] = unescape(String(rest[..<end]))
            rest = rest[rest.index(after: end)...]
        }
    }

    private static func unescape(_ value: String) -> String {
        value.replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&amp;", with: "&")
    }

    // MARK: the chats of a space (src/web/src/lib/wikiChat.ts)

    /// Which chat the button opens (`wikiChatToOpen`, contract `chat.list.chats`): the first holding something that
    /// needs the owner, else the open one last spoken in, else a new one (`newChat`).
    public static func toOpen(_ chats: [WikiChatRow]?) -> String {
        let rows = chats ?? []
        return rows.first { $0.needsYou > 0 }?.sessionId ?? rows.first { $0.open }?.sessionId ?? newChat
    }

    // MARK: open by default and the history (board 45, owner 11-11)

    /// Whether a Wiki page opens with the panel shown (contract `chat.panel.openByDefault`, board 45 ①②): where it is
    /// the third column (an iPad at a regular width, a Mac) — never a phone's sheet, which would cover the page — on
    /// every page but Settings, unless the owner hid it with ✕ in this space.
    public static func opensByDefault(sheet: Bool, settingsOnTop: Bool, hiddenByOwner: Bool) -> Bool {
        !sheet && !settingsOnTop && !hiddenByOwner
    }

    /// The third column's width (the web's `wikiChatPanelWidth`, owner 11-11): a third of the width the Wiki has,
    /// between 400 and 720, as its ideal; dragged between 320 and half of it.
    public enum Column {
        public static let min: Double = 320
        public static let floor: Double = 400
        public static let cap: Double = 720

        public static func ideal(_ available: Double) -> Double {
            Swift.min(cap, Swift.max(floor, (available / 3).rounded()))
        }

        public static func max(_ available: Double) -> Double {
            Swift.max(min, (available / 2).rounded(.down))
        }
    }

    /// The history's two groups (the web's `wikiChatHistoryGroups`, Q4 A): Open — what needs the owner, then what a
    /// turn runs in, then the rest as served, the one last spoken in first — and Completed, as served.
    public static func historyGroups(_ rows: [WikiChatRow]) -> (open: [WikiChatRow], completed: [WikiChatRow]) {
        func rank(_ row: WikiChatRow) -> Int { row.needsYou > 0 ? 0 : row.working ? 1 : 2 }
        let open = rows.enumerated().filter { !$0.element.completed }
            .sorted { rank($0.element) != rank($1.element) ? rank($0.element) < rank($1.element) : $0.offset < $1.offset }
            .map(\.element)
        return (open, rows.filter(\.completed))
    }

    /// A history row's second line (the web's `wikiChatHistoryLine`): what it needs from the owner, else that it is
    /// working, else how long ago it was spoken in.
    public enum HistoryTone: Equatable, Sendable { case needsYou, working, quiet }

    public static func historyLine(_ row: WikiChatRow, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> (tone: HistoryTone, text: String) {
        if row.needsYou > 0 {
            return (.needsYou, WikiChatCopy.fabNeedsYou(row.needsYou, l10n: l10n))
        }
        if row.working { return (.working, WikiChatCopy.fabWorking(l10n)) }
        return (.quiet, ago(row.lastActiveAt ?? row.updatedAt ?? "", now: now, l10n: l10n))
    }

    /// "Just now", "5m ago", "2h ago", "Yesterday", "3d ago", "2w ago" (the web's `wikiChatAgo`).
    public static func ago(_ iso: String, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let at = RelativeTime.parse(iso) else { return l10n.t(OrbitL10n.Wiki.agoJustNowCap) }
        let minutes = Int(now.timeIntervalSince(at) / 60)
        if minutes < 1 { return l10n.t(OrbitL10n.Wiki.agoJustNowCap) }
        if minutes < 60 { return l10n.t(OrbitL10n.Wiki.agoMinutes, ["n": .text("\(minutes)")]) }
        if minutes < 24 * 60 { return l10n.t(OrbitL10n.Wiki.agoHours, ["n": .text("\(minutes / 60)")]) }
        if minutes < 2 * 24 * 60 { return l10n.t(OrbitL10n.Wiki.agoYesterday) }
        if minutes < 7 * 24 * 60 { return l10n.t(OrbitL10n.Wiki.agoDays, ["n": .text("\(minutes / (24 * 60))")]) }
        return l10n.t(OrbitL10n.Wiki.agoWeeks, ["n": .text("\(minutes / (7 * 24 * 60))")])
    }

    /// Where the panel says a new chat will run (`wikiChatRunsIn`, design §5.1).
    public enum RunsIn: Equatable, Sendable {
        /// No workspace of the space runs its sessions in worktrees: nothing to choose, and no composer (the web's
        /// `none`).
        case noWorktree
        /// Neither the account's default nor a remembered one qualifies; `again` when one was remembered.
        case choose(choices: [WikiChatWorkspace], again: Bool)
        /// The owner's pick here, else the account's default workspace when it is one of the choices (owner 12-18: a
        /// new chat starts there), else the remembered one.
        case chosen(workspace: WikiChatWorkspace, remembered: Bool, choices: [WikiChatWorkspace])
    }

    public static func runsIn(_ list: WikiChatList, picked: String?, defaultID: String? = nil) -> RunsIn {
        let choices = list.choices
        if let pick = choices.first(where: { $0.id == picked }) ?? choices.first(where: { $0.id == defaultID }) {
            return .chosen(workspace: pick, remembered: pick.id == list.workspace?.id, choices: choices)
        }
        if let remembered = list.workspace, remembered.eligible == true {
            let workspace = WikiChatWorkspace(id: remembered.id, name: remembered.name, runner: remembered.runner,
                                              online: remembered.online)
            return .chosen(workspace: workspace, remembered: true, choices: choices)
        }
        if choices.isEmpty { return .noWorktree }
        return .choose(choices: choices, again: list.workspace != nil)
    }

    /// The line under the panel's title once the chat runs: `orbit-develop · HPC · Claude Opus 5.5 · Default`.
    public static func runLine(_ parts: [String?]) -> String {
        parts.compactMap { part in
            guard let part, !part.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            return part
        }.joined(separator: " · ")
    }

    /// A workspace as Runs in names it: `orbit-develop · HPC`.
    public static func workspaceName(_ workspace: WikiChatWorkspace) -> String {
        runLine([workspace.name, workspace.runner])
    }

    /// The quote chip's counts, in the attachment line's words: `1 sentence · 2 sources` (`wikiChatQuoteCounts`).
    public static func quoteCounts(sentences: Int, sources: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts = [l10n.t(OrbitL10n.Wiki.chatNoteSentences, ["count": .number(sentences)])]
        if sources > 0 { parts.append(l10n.t(OrbitL10n.Wiki.chatNoteSources, ["count": .number(sources)])) }
        return parts.joined(separator: " · ")
    }

    // MARK: a new chat's first message (board 43: the session page's composer, in the panel)

    /// What the composer holds as a new chat's first message goes: its words as typed, the files its attachment row
    /// staged (uploaded to no session yet), and what its toolbar shows.
    public struct FirstMessage: Equatable, Sendable {
        public var words: String
        public var attachmentIds: [String]
        public var model: String?
        public var permissionMode: String?
        public var effort: String?
        public var assignedRunnerId: String?
        public var fastMode: Bool

        public init(words: String, attachmentIds: [String] = [], model: String? = nil, permissionMode: String? = nil,
                    effort: String? = nil, fastMode: Bool = false, assignedRunnerId: String? = nil) {
            self.assignedRunnerId = assignedRunnerId
            self.words = words
            self.attachmentIds = attachmentIds
            self.model = model
            self.permissionMode = permissionMode
            self.effort = effort
            self.fastMode = fastMode
        }
    }

    /// The create the first message makes (contract `chat.create.body`, the web's `WikiChatNew` send): the words
    /// trimmed, the page and the selection as `wikiContext`, the files as `attachmentIds`, and the toolbar's model,
    /// mode, effort and speed (speed only when it is on). Nil with no words: a chat opens with the owner's words, and
    /// files ride with them, never alone.
    public static func createRequest(_ first: FirstMessage, workspaceId: String, context: WikiChatContext?,
                                     clientTurnId: String) -> WikiChatCreateRequest? {
        let words = first.words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return nil }
        return WikiChatCreateRequest(
            workspaceId: workspaceId, content: words, clientTurnId: clientTurnId, wikiContext: context,
            attachmentIds: first.attachmentIds.isEmpty ? nil : first.attachmentIds,
            model: first.model, permissionMode: first.permissionMode, effort: first.effort,
            fastMode: first.fastMode ? true : nil, assignedRunnerId: first.assignedRunnerId)
    }

    // MARK: the composer's attachments (design §4.2)

    /// The page the reader is on, as the composer's page chip names it: on the Wiki a document's section, an entry or
    /// a plan; on Drive the folder open (nil for the drive's top level, board drive-chat 02 ①).
    public enum Page: Equatable, Sendable {
        case doc(docSlug: String, sectionKey: String, label: String)
        case entry(entryId: String, label: String)
        /// A plan page, at one of its document's sections when it shows one (C12).
        case plan(docSlug: String, label: String, sectionKey: String? = nil)
        /// Drive: the folder open, `Folder · Scans`.
        case folder(folderId: String?, label: String)

        public var label: String {
            switch self {
            case .doc(_, _, let label), .entry(_, let label), .plan(_, let label, _), .folder(_, let label): return label
            }
        }
    }

    /// Drive: the files the chip names beside the folder — the rows selected in a Mac's list, or the file open on an
    /// iPhone's or an iPad's page — their entry ids and names, in list order (the web's `WikiChatFiles`).
    public struct Files: Equatable, Sendable {
        public let ids: [String]
        public let names: [String]

        public init(ids: [String], names: [String]) {
            self.ids = ids
            self.names = names
        }
    }

    /// The sentences an Ask names, as the quote chip shows them and the message sends them.
    public struct Quote: Equatable, Sendable {
        public let docSlug: String
        /// The section the first sentence is in.
        public let sectionKey: String
        public let sentenceIds: [String]
        /// The first sentence's words, which the chip begins with.
        public let first: String
        /// Distinct footnotes across the sentences.
        public let sources: Int
        /// How many sentences were picked; more than `sentenceIds` when the cap cut them.
        public let selected: Int

        public init(docSlug: String, sectionKey: String, sentenceIds: [String], first: String, sources: Int, selected: Int) {
            self.docSlug = docSlug
            self.sectionKey = sectionKey
            self.sentenceIds = sentenceIds
            self.first = first
            self.sources = sources
            self.selected = selected
        }
    }

    /// The composer's attachments: the page, which follows the reader until the message goes, and the quote an Ask
    /// put there. Either can be crossed out; what is not shown is not sent.
    public struct Attachments: Equatable, Sendable {
        public var page: Page?
        public var pageCrossed: Bool
        public var quote: Quote?
        /// Drive: the files, which follow the selection or the file open.
        public var files: Files?
        public var filesCrossed: Bool

        public init(page: Page? = nil, pageCrossed: Bool = false, quote: Quote? = nil, files: Files? = nil,
                    filesCrossed: Bool = false) {
            self.page = page
            self.pageCrossed = pageCrossed
            self.quote = quote
            self.files = files
            self.filesCrossed = filesCrossed
        }
    }

    public enum AttachAction: Equatable, Sendable {
        case follow(Page?)
        case crossPage
        case quote(Quote)
        case crossQuote
        /// Drive: the selection or the file open changed; a new one is shown again even if the last was crossed out.
        case files(Files?)
        case crossFiles
        case sent
    }

    /// One change to the attachments (`wikiChatAttach`): the reader moved (a crossed-out page stays out until the
    /// message goes), an Ask (its quote replaces any before it), a cross, or the message sent — after which the next
    /// one starts with the page attached again and no quote.
    public static func attach(_ state: Attachments, _ action: AttachAction) -> Attachments {
        var next = state
        switch action {
        case .follow(let page):
            if page != state.page { next.page = page }
        case .crossPage:
            next.pageCrossed = true
        case .quote(let quote):
            next.quote = quote
        case .crossQuote:
            next.quote = nil
        case .files(let files):
            if files != state.files {
                next.files = files
                next.filesCrossed = false
            }
        case .crossFiles:
            next.filesCrossed = true
        case .sent:
            next = Attachments(page: state.page, pageCrossed: false, quote: nil, files: state.files, filesCrossed: false)
        }
        return next
    }

    /// The files chip the composer shows (`wikiChatShownFiles`): the files, unless crossed out or none.
    public static func shownFiles(_ state: Attachments) -> Files? {
        guard !state.filesCrossed, let files = state.files, !files.ids.isEmpty else { return nil }
        return files
    }

    /// What the composer shows, which is exactly what the message sends (`wikiChatShown`).
    public static func shown(_ state: Attachments) -> (page: Page?, quote: Quote?) {
        (state.pageCrossed ? nil : state.page, state.quote)
    }

    /// The page a plan page attaches (design §4.2, C12, the web's `useWikiChatPage`): its document, and — at one of its
    /// sections (`index`, 0-based) — that section too, by its key in the plan in force, the one the note is read from.
    public static func planPage(slug: String, index: Int?, number: String?, plan: WikiPlanState?) -> Page {
        let doc = number ?? slug
        guard let index, let sections = plan?.confirmed?.docs?.first(where: { $0.slug == slug })?.sections,
              sections.indices.contains(index) else { return .plan(docSlug: slug, label: doc) }
        return .plan(docSlug: slug, label: place(doc: doc, section: String(index + 1)), sectionKey: sections[index].key)
    }

    /// The message's `wikiContext`, frozen from what the composer shows (`wikiChatContext`); nil when it shows neither.
    public static func context(_ state: Attachments) -> WikiChatContext? {
        let (page, quote) = shown(state)
        var context = WikiChatContext()
        switch page {
        case .doc(let slug, let key, _)?: context.page = .doc(docSlug: slug, sectionKey: key)
        case .entry(let id, _)?:          context.page = .entry(entryId: id)
        case .plan(let slug, _, let key)?: context.page = .plan(docSlug: slug, sectionKey: key)
        case .folder?, nil:               break
        }
        if let quote, !quote.sentenceIds.isEmpty {
            context.selection = WikiChatContext.Selection(docSlug: quote.docSlug, sectionKey: quote.sectionKey,
                                                          sentenceIds: quote.sentenceIds)
        }
        return context.page == nil && context.selection == nil ? nil : context
    }

    // MARK: Ask on a phone: the sentences of one paragraph, tapped (docs/wiki-comment-to-session-design.md §5)

    /// A sentence the Ask sheet lists: its id, its section, its words and its footnotes.
    public struct AskSentence: Equatable, Sendable, Identifiable {
        public let id: String
        public let section: String
        public let text: String
        public let notes: [Int]

        public init(id: String, section: String, text: String, notes: [Int] = []) {
            self.id = id
            self.section = section
            self.text = text
            self.notes = notes
        }
    }

    /// The quote the tapped sentences make, in reading order (`order`) whichever order they were tapped in: a
    /// sentence is picked by tapping it, any of them, at least one; the first `selectionSentencesMax` are taken.
    /// Nil with none picked. A sentence without an id — a server older than the chat — cannot be picked.
    public static func quote(docSlug: String, order: [AskSentence], picked: Set<String>) -> Quote? {
        let run = order.filter { picked.contains($0.id) && !$0.id.isEmpty }
        guard let first = run.first else { return nil }
        let taken = Array(run.prefix(selectionSentencesMax))
        let sources = Set(taken.flatMap(\.notes)).count
        return Quote(docSlug: docSlug, sectionKey: first.section, sentenceIds: taken.map(\.id), first: first.text,
                     sources: sources, selected: run.count)
    }

    // MARK: the section the reader is in (design §4.2)

    /// Where a page's reading line falls, as a share of its height: the section the page chip names is the lowest heading
    /// above it (design §4.2: the nearest section heading by scroll position). Just above a phone's half sheet, which
    /// covers the lower half (board 42 ⑤); higher on a page shown whole — an iPad's or a Mac's, beside the chat's
    /// column — so a short section at the top is the one counted, as the web's directory counts the first section in
    /// the top half, rather than the next heading down.
    public static func readingLine(underSheet: Bool) -> Double {
        underSheet ? 0.45 : 0.3
    }

    // MARK: Updated beside a section (contract `docs.versions.reads.doc`)

    /// Whether a section was written since the reader last looked: its latest change is newer than `seen` (seconds
    /// since 1970) — the stamp the reader's previous visit left, or, on a first visit, when this one began, so a
    /// document read for the first time marks what is rewritten while it is open and not everything before.
    public static func sectionUpdated(_ change: WikiDocSectionChange?, seen: Double) -> Bool {
        guard let change, seen > 0, let at = RelativeTime.parse(change.at) else { return false }
        return at.timeIntervalSince1970 > seen
    }

    /// Where a document's own stamp is kept: when its reader last looked at it.
    public static func seenKey(space slug: String, doc: String) -> String {
        WikiSeenLog.key(space: slug, scope: "doc.\(doc)")
    }

    // MARK: what a card draws (board 42 ② ③ ④ ⑤, `wikiChatCardLook`, `wikiChatCardFace`)

    /// A card's status-line tone: blue while it is open, amber once its base moved, green once applied, grey after.
    public enum Tone: String, Equatable, Sendable {
        case accent, amber, green, grey
    }

    public static func tone(_ state: WikiChatDraftState) -> Tone {
        switch state {
        case .draft:   return .accent
        case .changed: return .amber
        case .applied, .rewritten: return .green
        default:       return .grey
        }
    }

    /// How a card looks (design §7.3, `wikiChatCardLook`): its status line, its tone, its note and its buttons.
    public struct CardLook: Equatable, Sendable {
        /// `Draft · Add decision`, `Applied · Confirmed by you`, `Applied · In Review` …
        public let title: String
        public let tone: Tone
        /// A settled card is drawn flat (board 42 ③ ④'s quiet cards).
        public let quiet: Bool
        /// The line under the title a state carries: `A newer draft took over.`, the In Review note, an undone
        /// rewrite's (`cardUndoneRewriteNote`), or an applied plan card's that can no longer be undone (`planMovedNote`).
        public let note: String?
        /// Applied with a challenge still waiting in Review: its note opens that item.
        public let inReview: Bool
        /// The card's own buttons, in the contract's order.
        public let actions: [WikiChatAction]
        /// The buttons of the line under an applied card: Settings, Try again, See changes.
        public let rewriteActions: [WikiChatAction]
    }

    /// The buttons the line under an applied card carries (board 42 ④'s lower row); the card carries the rest.
    static let rewriteLineActions: Set<WikiChatAction> = [.settings, .tryAgain, .seeChanges]

    public static func cardLook(_ card: WikiChatDraftView, l10n: OrbitL10n = OrbitL10n(.en),
                                reader: TeamAccounts.Reader? = nil) -> CardLook {
        let inReview = appliedInReview(card)
        let all = cardActions(card.card)
        return CardLook(
            title: cardTitle(card.state, label: card.label, inReview: inReview, l10n: l10n,
                             by: reader?.decidedBy(card.decidedById, l10n: l10n)),
            tone: inReview ? .amber : tone(card.state),
            quiet: card.state != .draft && card.state != .changed,
            note: cardNote(card, inReview: inReview, l10n: l10n),
            inReview: inReview,
            actions: all.filter { !rewriteLineActions.contains($0) },
            rewriteActions: all.filter { rewriteLineActions.contains($0) })
    }

    /// The line under a card's title a state carries (design §7.3, §8.4; the web's `cardNote`): an undone Rewrite from
    /// main says the next maintenance run writes the section from main again when main has changed its files, and an
    /// applied plan card the plan moved on from says why it can no longer be undone (`planMovedNote`, C17).
    static func cardNote(_ card: WikiChatDraftView, inReview: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if inReview { return WikiChatCopy.cardAppliedInReviewNote(l10n) }
        if card.state == .replaced { return WikiChatCopy.cardReplacedNote(l10n) }
        if card.state == .undone && card.kind == .rewrite { return WikiChatCopy.cardUndoneRewriteNote(l10n) }
        if card.state == .draft, let line = heldLine(card.held, l10n: l10n) { return line }
        return planMovedNote(card.card, l10n: l10n)
    }

    /// The tone of the line under an applied card (`wikiChatResultLook`).
    public enum ResultTone: String, Equatable, Sendable {
        case run, ok, amber, error, grey
    }

    /// The line under an applied card (design §8.3), its tone, and whether it counts in the Wiki's waiting count.
    public struct ResultLook: Equatable, Sendable {
        public let line: String
        public let tone: ResultTone
        /// It waits on the owner (`rewriteWaits`): held up, or read the same or failed and not seen.
        public let waits: Bool
    }

    public static func resultLook(_ card: WikiChatDraftView, l10n: OrbitL10n = OrbitL10n(.en)) -> ResultLook? {
        guard card.state == .applied || card.state == .rewritten, let rewrite = card.rewrite else { return nil }
        let tone: ResultTone
        switch rewrite.result {
        case .rewriting:       tone = .run
        case .waiting, .same:  tone = .amber
        case .updated:         tone = .ok
        case .failed:          tone = .error
        case .gone, .unknown:  tone = .grey
        }
        return ResultLook(line: resultLine(rewrite.card, l10n: l10n), tone: tone, waits: rewriteWaits(card.card))
    }

    /// The press a settled rewrite the owner has opened makes, once (contract `chat.presses.seen`, `wikiChatNeedsSeen`).
    public static func needsSeen(_ card: WikiChatDraftView) -> Bool {
        guard card.state == .applied || card.state == .rewritten, let rewrite = card.rewrite, !rewrite.seen else { return false }
        return rewrite.result == .updated || rewrite.result == .same || rewrite.result == .failed
    }

    /// A card's sentences on its face (board 42 ②, `wikiChatCardFace`): what its op says, and the agent's why.
    public struct CardFace: Equatable, Sendable {
        public struct Row: Equatable, Sendable {
            public let label: String
            public let value: String
        }

        /// One of an amend's lines: what the entry said, struck red, and what it will say, green (board 42 ④ ①).
        public struct DiffLine: Equatable, Sendable {
            public let added: Bool
            public let text: String
        }

        /// The entry's title, or the sections a rewrite card names.
        public let heading: String?
        public let rows: [Row]
        public let diff: [DiffLine]
        public let sources: [String]
    }

    /// The field a kind's card shows first (board 42 ②: a decision's Decision).
    static let faceField: [String: String] = [
        "principle": "statement", "convention": "rule", "decision": "decision",
        "pitfall": "symptom", "recipe": "steps", "concept": "definition",
    ]

    /// A value's words: a string trimmed, or a list's strings joined with ` · `; nil when there are none.
    static func faceText(_ value: JSONValue?) -> String? {
        switch value {
        case .string(let text)?:
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        case .array(let items)?:
            let words = items.compactMap { item -> String? in
                guard case .string(let text) = item, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
                return text
            }
            return words.isEmpty ? nil : words.joined(separator: " · ")
        default:
            return nil
        }
    }

    /// A field's key as its row's label: `statement` → `Statement`, `whyNot` → `Why not`.
    static func faceLabel(_ key: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch key {
        case "statement":  return l10n.t(OrbitL10n.Wiki.fieldStatement)
        case "rule":       return l10n.t(OrbitL10n.Wiki.fieldRule)
        case "decision":   return l10n.t(OrbitL10n.Wiki.fieldDecision)
        case "symptom":    return l10n.t(OrbitL10n.Wiki.fieldSymptom)
        case "steps":      return l10n.t(OrbitL10n.Wiki.fieldSteps)
        case "definition": return l10n.t(OrbitL10n.Wiki.fieldDefinition)
        default: break
        }
        guard let first = key.first else { return key }
        var rest = ""
        for character in key.dropFirst() {
            if character.isASCII && character.isUppercase { rest += " " }
            rest.append(character)
        }
        return first.uppercased() + rest.lowercased()
    }

    public static func cardFace(_ card: WikiChatDraftView, l10n: OrbitL10n = OrbitL10n(.en)) -> CardFace {
        var rows: [CardFace.Row] = []
        var diff: [CardFace.DiffLine] = []
        var sources: [String] = []
        var heading: String?
        if card.kind == .plan, let change = card.change {
            // A plan card says what its change does to its documents (`wikiChatPlanFace`, board 42 ④ ③), then why.
            let plan = planFace(change, l10n: l10n)
            rows = plan.rows
            if let why = card.rationale?.trimmingCharacters(in: .whitespacesAndNewlines), !why.isEmpty {
                rows.append(.init(label: WikiChatCopy.faceWhy(l10n), value: why))
            }
            return CardFace(heading: plan.heading, rows: rows, diff: [], sources: [])
        }
        func titleOf(_ op: WikiChatDraftOpView) -> String? {
            faceText(op.payload?["entry"]?["title"]) ?? faceText(op.payload?["changes"]?["title"]) ?? faceText(op.entry?["title"])
        }
        if card.kind == .rewrite {
            let named = card.rewrites.map { section in section.title.map { "\(section.place) \($0)" } ?? section.place }
            heading = named.isEmpty ? nil : named.joined(separator: " · ")
        } else if card.ops.count == 1, let op = card.ops.first {
            heading = titleOf(op)
            let draft = op.payload?["entry"]
            let face = draft?["kind"]?.stringValue.flatMap { faceField[$0] }
            let first = face.flatMap { faceText(draft?["fields"]?[$0]) }
            if op.op == .add || op.op == .supersede {
                if let face, let first {
                    rows.append(.init(label: faceLabel(face, l10n: l10n), value: first))
                } else if let summary = faceText(draft?["summary"]) {
                    rows.append(.init(label: WikiChatCopy.faceSummary(l10n), value: summary))
                }
            }
            if op.op == .amend {
                for key in ["title", "summary"] {
                    guard let after = faceText(op.payload?["changes"]?[key]) else { continue }
                    if let was = faceText(op.entry?[key]), was != after { diff.append(.init(added: false, text: was)) }
                    diff.append(.init(added: true, text: after))
                }
            }
        } else {
            for op in card.ops { rows.append(.init(label: faceLabel(op.op.rawValue, l10n: l10n), value: titleOf(op) ?? "—")) }
        }
        if let why = card.rationale?.trimmingCharacters(in: .whitespacesAndNewlines), !why.isEmpty {
            rows.append(.init(label: WikiChatCopy.faceWhy(l10n), value: why))
        }
        for op in card.ops {
            guard case .array(let list)? = op.payload?["sources"] else { continue }
            for source in list {
                guard case .object = source else { continue }
                let line = sourceLine(source, chat: card.sessionId, l10n: l10n)
                if !sources.contains(line) { sources.append(line) }
            }
        }
        return CardFace(heading: heading, rows: rows, diff: diff, sources: sources)
    }

    /// What a plan card says on its face (`wikiChatPlanFace`, board 42 ④ ③; C12, C17): its documents as its heading —
    /// `3.1 Sessions runtime · 3.5 Delivery and heartbeats` — then a row for the sections it moves between them (board
    /// 42 ③'s Move: `3.1 §3 Delivery and heartbeats → new document 3.5`), and then document by document: a row for a new
    /// document or for the document's own fields that change, one each for the sections it adds, changes and removes,
    /// and one for each section whose covers it writes — where a writing requirement goes (design §6, third row). On a
    /// card of one document a section is `§2 Turn delivery`, as the heading names the document; on a card of several it
    /// is `3.1 §2 Turn delivery`, and a document's row starts with its number.
    public static func planFace(_ change: WikiChatPlanChange, l10n: OrbitL10n = OrbitL10n(.en)) -> (heading: String, rows: [CardFace.Row]) {
        func fields(_ names: [String]) -> String { listed(names.map { WikiChatCopy.planField($0, l10n: l10n) }, l10n: l10n) }
        let several = change.docs.count > 1
        func named(_ doc: String, _ n: Int, _ title: String) -> String { (several ? "\(doc) " : "") + "§\(n) \(title)" }
        var rows: [CardFace.Row] = []
        if !change.moves.isEmpty {
            let moves = change.moves.map { move -> String in
                let intoNew = change.docs.first(where: { $0.slug == move.to.doc })?.added == true
                let into = intoNew
                    ? l10n.t(OrbitL10n.Wiki.chatCardPlanNewDocRef, ["doc": .text(move.to.number)])
                    : move.to.number
                let moved = l10n.t(OrbitL10n.Wiki.chatCardPlanMove, [
                    "section": .text("\(move.from.number) §\(move.from.section) \(move.title)"),
                    "doc": .text(into),
                ])
                if move.fields.isEmpty { return moved }
                return l10n.t(OrbitL10n.Wiki.chatCardPlanSectionFields, ["section": .text(moved), "fields": .text(fields(move.fields))])
            }
            rows.append(.init(label: WikiChatCopy.cardPlanMoves(l10n), value: moves.joined(separator: " · ")))
        }
        for doc in change.docs {
            let lead = several ? "\(doc.number) · " : ""
            func section(_ one: WikiChatPlanChange.Section) -> String { named(doc.number, one.number, one.title) }
            if doc.added {
                let key = doc.category.opens ? OrbitL10n.Wiki.chatCardPlanNewCategory : OrbitL10n.Wiki.chatCardPlanNewDoc
                rows.append(.init(label: WikiChatCopy.cardPlanDocument(l10n), value: lead + l10n.t(key, ["category": .text(doc.category.title)])))
            } else if !doc.fields.isEmpty {
                rows.append(.init(label: WikiChatCopy.cardPlanDocument(l10n), value: lead + l10n.t(OrbitL10n.Wiki.chatCardPlanDocFields, ["fields": .text(fields(doc.fields))])))
            }
            func of(_ edit: String) -> [WikiChatPlanChange.Section] { doc.sections.filter { $0.edit == edit } }
            if !of("added").isEmpty {
                rows.append(.init(label: WikiChatCopy.cardPlanAdds(l10n), value: of("added").map(section).joined(separator: " · ")))
            }
            if !of("changed").isEmpty {
                let changed = of("changed").map {
                    l10n.t(OrbitL10n.Wiki.chatCardPlanSectionFields, ["section": .text(section($0)), "fields": .text(fields($0.fields))])
                }
                rows.append(.init(label: WikiChatCopy.cardPlanChanges(l10n), value: changed.joined(separator: " · ")))
            }
            if !of("removed").isEmpty {
                rows.append(.init(label: WikiChatCopy.cardPlanRemoves(l10n), value: of("removed").map(section).joined(separator: " · ")))
            }
            for one in doc.sections where one.edit != "removed" {
                guard let covers = one.covers else { continue }
                rows.append(.init(label: WikiChatCopy.cardPlanCovers(l10n), value: l10n.t(OrbitL10n.Wiki.chatCardPlanSectionCovers, ["section": .text(section(one)), "covers": .text(covers)])))
            }
            // A section moved into this document whose covers the move changes: where a requirement for it goes now.
            for move in change.moves where move.to.doc == doc.slug {
                guard let covers = move.covers else { continue }
                let at = named(doc.number, move.to.section, move.title)
                rows.append(.init(label: WikiChatCopy.cardPlanCovers(l10n), value: l10n.t(OrbitL10n.Wiki.chatCardPlanSectionCovers, ["section": .text(at), "covers": .text(covers)])))
            }
        }
        return (change.docs.map { "\($0.number) \($0.title)" }.joined(separator: " · "), rows)
    }

    /// One link of a card's Rewrites row (`WikiChatRewriteLink`): what it says, and the section it opens beside the chat.
    public struct RewriteLink: Equatable, Sendable {
        public let label: String
        public let doc: String
        public let key: String
    }

    /// A card's Rewrites row (`wikiChatRewriteLinks`, board 42 ② ③ ④): a link each section — `3.1 §3` — save a plan
    /// card whose rebuild spans more than one document, which links each document once by its number — board 42 ③'s
    /// `3.1 · 3.5` — opening its first section: a split writes its new document whole. The order is the card's.
    public static func rewriteLinks(kind: WikiChatDraftKind, rewrites: [WikiChatDraftSection]) -> [RewriteLink] {
        // Each document's first section, in the card's order.
        var firsts: [WikiChatDraftSection] = []
        for section in rewrites where !firsts.contains(where: { $0.doc == section.doc }) { firsts.append(section) }
        guard kind == .plan, firsts.count > 1 else {
            return rewrites.map { RewriteLink(label: $0.place, doc: $0.doc, key: $0.key) }
        }
        return firsts.map { first in
            // `3.1 §1` → `3.1`: the document's number.
            var label = first.place
            if let at = first.place.range(of: " §", options: .backwards)?.lowerBound, at > first.place.startIndex {
                label = String(first.place[..<at])
            }
            return RewriteLink(label: label, doc: first.doc, key: first.key)
        }
    }

    /// A source as the card's Sources row names it: the chat's own words first-hand, else its kind and where it points
    /// (`src/apiserver/src/runners/runner-presence.ts L30-31 · 99cd3c4`).
    static func sourceLine(_ source: JSONValue, chat: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let kind = source["kind"]?.stringValue ?? "source"
        if kind == "turn" {
            let session = source["session"]
            let named = session?.stringValue
            if session == nil || named == "self" || named.map({ PublicID.storageKey($0) == PublicID.storageKey(chat) }) == true {
                return WikiChatCopy.cardYourMessage(l10n)
            }
        }
        let locator = source["locator"]
        let path = locator?["path"]?.stringValue
        var lines = ""
        if let range = locator?["lines"]?.stringValue {
            lines = " L\(range)"
        } else if case .int(let line)? = locator?["line"] {
            lines = " L\(line)"
        } else if case .double(let line)? = locator?["line"] {
            lines = line == line.rounded() ? " L\(Int(line))" : " L\(line)"
        }
        let ref = source["ref"]?.stringValue
        let commit = { (ref: String) in ref.utf8.count == 40 && ref.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) } }
        let shortRef = ref.map { commit($0) ? String($0.prefix(7)) : $0 }
        if let path { return "\(path)\(lines)\(shortRef.map { " · \($0)" } ?? "")" }
        return shortRef.map { "\(kind) \($0)" } ?? kind
    }

    /// `<doc>#<key>` of every section an open card would rewrite, marked on the page beside the chat before the press
    /// (board 42 ②, the web's `wouldRewrite`).
    public static func wouldRewrite(_ cards: [WikiChatDraftView]) -> Set<String> {
        Set(cards.filter { $0.state == .draft }.flatMap { card in card.rewrites.map { sectionID(doc: $0.doc, key: $0.key) } })
    }

    public static func sectionID(doc: String, key: String) -> String { "\(doc)#\(key)" }

    // MARK: a press that did not go (`wikiChatPressError`)

    /// A press refused or lost, said truthfully: the server's reason, a failure of the server, or no connection.
    public static func pressError(_ error: Error, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch error {
        case APIError.http(let status, let body):
            if status >= 500 { return WikiChatCopy.pressServerFailed(status, l10n: l10n) }
            let reason = ComposerLogic.serverMessage(body)?.trimmingCharacters(in: .whitespacesAndNewlines)
            return WikiChatCopy.pressRefused(reason.flatMap { $0.isEmpty ? nil : $0 } ?? "HTTP \(status)", l10n: l10n)
        case APIError.unauthorized:
            return WikiChatCopy.pressRefused("HTTP 401", l10n: l10n)
        default:
            return WikiChatCopy.pressUnsent(l10n)
        }
    }

    /// What a card says of a press that did not go: its reason (`pressError`), then each error the gate found, a line each.
    public static func pressRefusal(_ error: Error, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        ([pressError(error, l10n: l10n)] + pressDetails(error)).joined(separator: "\n")
    }

    /// What a refused press lists under its reason (`wikiChatPressDetails`, C12): each error the plan's gate found in a
    /// plan card's change — or a schema refusal's fields — as the server wrote it, where it is first; nothing else.
    public static func pressDetails(_ error: Error) -> [String] {
        guard case APIError.http(_, let body) = error, let data = body?.data(using: .utf8),
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let code = json["code"] as? String, code == "WIKI_PLAN_GATE" || code == "WIKI_SCHEMA",
              let errors = json["errors"] as? [[String: Any]] else { return [] }
        return errors.compactMap { one in
            guard let message = (one["message"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !message.isEmpty else { return nil }
            if let path = one["path"] as? String, !path.isEmpty { return "\(path): \(message)" }
            return message
        }
    }

    // MARK: Edit (design §7.2, the web's `WikiDraftEditor`)

    /// The two lines an op leaves its entry with, as Edit opens on them: an add's own draft, or an amend's over its entry.
    public struct EditWords: Equatable, Sendable {
        public var title: String
        public var summary: String

        public init(title: String, summary: String) {
            self.title = title
            self.summary = summary
        }
    }

    /// The ops Edit offers: each add, supersede and amend the card holds.
    public static func editable(_ card: WikiChatDraftView) -> [WikiChatDraftOpView] {
        card.ops.filter { $0.op == .add || $0.op == .supersede || $0.op == .amend }
    }

    public static func editWords(_ op: WikiChatDraftOpView) -> EditWords {
        let over = op.payload?["entry"].flatMap { $0 == .null ? nil : $0 } ?? op.payload?["changes"]
        func pick(_ key: String) -> String { over?[key]?.stringValue ?? op.entry?[key]?.stringValue ?? "" }
        return EditWords(title: pick("title"), summary: pick("summary"))
    }

    /// Edit's body: for each op, only what the owner changed, trimmed; an op left as it opened is not sent. Empty
    /// while nothing changed — that would be Apply.
    public static func editOps(_ card: WikiChatDraftView, words: [Int: EditWords]) -> [WikiChatEditRequest.Op] {
        editable(card).compactMap { op in
            let was = editWords(op)
            guard let now = words[op.seq] else { return nil }
            let trim = { (text: String) in text.trimmingCharacters(in: .whitespacesAndNewlines) }
            let title = trim(now.title) != trim(was.title) ? trim(now.title) : nil
            let summary = trim(now.summary) != trim(was.summary) ? trim(now.summary) : nil
            guard title != nil || summary != nil else { return nil }
            return WikiChatEditRequest.Op(seq: op.seq, changes: WikiEntryChanges(title: title, summary: summary))
        }
    }

    // MARK: See changes (design §8.4, board 42 ③, the web's `WikiSeeChanges`)

    /// The versions See changes shows after the one it opens on (comment design §12.2: at most four more).
    public static let earlierShown = 4

    /// What See changes shows for one section.
    public enum SeeChangesRead: Equatable, Sendable {
        /// A write that left the section as it was and kept no version (a card's `same` section): nothing to read.
        case same
        case failed
        case loading
        /// No version of the section is kept, or not the one asked for.
        case none
        case shown(current: WikiDocSectionVersion, earlier: [WikiDocSectionVersion])
    }

    /// `versionID` opens on the write a card's rewrite kept; without one it opens on the newest.
    public static func seeChanges(versions: [WikiDocSectionVersion]?, failed: Bool, versionID: String?,
                                  unchanged: Bool) -> SeeChangesRead {
        if unchanged && versionID == nil { return .same }
        if failed { return .failed }
        guard let versions else { return .loading }
        let at: Int?
        if let versionID { at = versions.firstIndex { $0.id == versionID } } else { at = versions.isEmpty ? nil : 0 }
        guard let at else { return .none }
        return .shown(current: versions[at], earlier: Array(versions[(at + 1)...].prefix(earlierShown)))
    }

    /// The line over one write: why, how many sentences it changed, and when (`After chat … · 1 sentence changed · Nov 6, 10:47`).
    public static func seeChangesCause(_ version: WikiDocSectionVersion, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en),
                                       reader: TeamAccounts.Reader? = nil) -> String {
        // A version keeps nobody with it, so a team reads "a member".
        [version.reason.map { versionHeading($0, l10n: l10n, restorer: reader?.decidedBy(nil, l10n: l10n)) }, changed(version.changed, l10n: l10n), WikiDocCopy.monthDayTime(version.at, timeZone: timeZone, l10n: l10n)]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// The sections See changes opens for a card's rewrite: each it wrote, or read the same.
    public static func seeChangesSections(_ rewrite: WikiChatDraftRewrite) -> [WikiChatDraftRewrite.Section] {
        rewrite.sections.filter { $0.result == .updated || $0.result == .same }
    }

    /// The rows a write changed — removed, then added, in the comparison's order — the ones it kept left out.
    public static func changedRows(_ rows: [WikiDocSentenceRow]) -> [WikiDocSentenceRow] {
        rows.filter { $0.op != .same }
    }

    // MARK: a chat that takes no more messages (C8 review)

    /// The composer's line once its chat takes no more messages, nil while it takes them: in Trash, or no longer live
    /// (queued, running, waiting for input or interrupted) and not about to be retried by the server.
    public static func endedLine(trashed: Bool, status: RunStatus, retryPending: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if trashed { return WikiChatCopy.trashed(l10n) }
        let live = status.isLive || status == .pending
        return live || retryPending ? nil : WikiChatCopy.ended(l10n)
    }

    // MARK: the card a drafting call names (contract `chat.drafts.toolResult`, `wikiChatDraftIdOf`)

    /// The tools a chat drafts with (contract `agentSurface.chat`): each answers with the card it made.
    static let draftingTools: Set<String> = ["wiki_propose", "wiki_draft", "wiki_note"]

    /// Whether a tool call is one of a chat's drafting calls (`wikiChatDraftingCall`): by the name any engine reports an
    /// Orbit MCP tool under (`mcp__orbit__wiki_draft`), or the CLI door the same tools have (`orbit wiki draft …` in a
    /// shell, read off the call's command).
    public static func isDraftingCall(_ name: String, command: String? = nil) -> Bool {
        if let tool = firstMatch(#"^mcp__[^_].*?__(wiki_\w+)$"#, in: name) { return draftingTools.contains(tool) }
        guard let command else { return false }
        return firstMatch(#"(?:^|[\s;&|(])orbit\s+wiki\s+(propose|draft|note)\b"#, in: command) != nil
    }

    /// The card a drafting call made: its answer's `draftId` — the structured answer an engine passes through, or the
    /// JSON text Claude Code records it as — else the id the runner's own sentence names ("Drafted card <id>", which
    /// Orbit writes for an engine that hands the agent text alone). A dry run, a refused request and any other answer
    /// name none, and the call draws as any call. Either spelling of the id names the card: the public one comes back.
    public static func draftID(toolName: String, command: String? = nil, result: String?) -> String? {
        guard isDraftingCall(toolName, command: command), let result else { return nil }
        let trimmed = result.trimmingCharacters(in: .whitespacesAndNewlines)
        // The answer as the transcript holds it: JSON text (an object, or an MCP answer's content blocks), else words.
        if trimmed.hasPrefix("{") || trimmed.hasPrefix("["),
           let value = try? JSONDecoder().decode(JSONValue.self, from: Data(trimmed.utf8)),
           let id = draftID(in: value, depth: 0) {
            return PublicID.toPublic(id)
        }
        let said = #"\b(?:Drafted card|already made card|the flag is card)\s+([0-9A-Za-z]{10,40}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b"#
        return firstMatch(said, in: result).map(PublicID.toPublic)
    }

    /// The id a drafting call's answer names, read from the answer's own fields wherever an engine put them.
    private static func draftID(in value: JSONValue, depth: Int) -> String? {
        guard depth <= 5 else { return nil }
        switch value {
        case .string(let text):
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard trimmed.hasPrefix("{"), let parsed = try? JSONDecoder().decode(JSONValue.self, from: Data(trimmed.utf8)) else {
                return nil
            }
            return draftID(in: parsed, depth: depth + 1)
        case .array(let items):
            for item in items {
                if let id = draftID(in: item, depth: depth + 1) { return id }
            }
            return nil
        case .object:
            if value["status"]?.stringValue == "draft", let id = value["draftId"]?.stringValue, !id.isEmpty { return id }
            for key in ["structuredContent", "challenged", "result", "output", "content", "text"] {
                if let inner = value[key], let id = draftID(in: inner, depth: depth + 1) { return id }
            }
            return nil
        default:
            return nil
        }
    }

    /// The first capture group of a pattern's first match, or nil.
    private static func firstMatch(_ pattern: String, in text: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              match.numberOfRanges > 1, let range = Range(match.range(at: 1), in: text) else { return nil }
        return String(text[range])
    }
}
