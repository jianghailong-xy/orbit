import Foundation

/// What a phone's composer band says once it has folded to its pill, while the reader goes back
/// through the history (`TailPinning.foldsBand`; the owner, 2026-10-16 and 2026-11-11): the draft,
/// or else one mark for each of the session's cards it folded — each card's own line cut to its
/// count — or else the composer's placeholder.
public enum FoldedBand {
    /// The composer's placeholder, read where nothing is drafted.
    public static let placeholder = "Message…"
    /// The merge slot's word while a merge runs (`WorktreeMergeControl`).
    public static let merging = "Merging…"

    /// The draft as the bar shows it: its first line with words on it, or nil for an empty box.
    public static func draftLine(_ text: String) -> String? {
        for line in text.split(whereSeparator: \.isNewline) {
            let words = line.trimmingCharacters(in: .whitespaces)
            if !words.isEmpty { return words }
        }
        return nil
    }

    /// What the folded pill leads with (the owner, 2026-11-11: the pill keeps one thing, as Safari's
    /// folded address bar keeps the site's name): a draft not yet sent, else the cards' marks, and the
    /// placeholder only where there is nothing else to show.
    public enum Lead: Equatable, Sendable {
        case draft(String)
        case marks
        case placeholder
    }

    public static func lead(draft: String?, hasMarks: Bool) -> Lead {
        if let draft { return .draft(draft) }
        return hasMarks ? .marks : .placeholder
    }

    /// The Background row (`BackgroundRowRule`): what still runs, or, once nothing does, how many
    /// it still shows. Nil — no mark — when the rule shows no row.
    public static func processes(_ procs: [BackgroundProc], clearedAt: String?,
                                 sessionLive: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let shown = BackgroundRowRule.shown(BackgroundRowRule.inputs(procs), clearedAt: clearedAt,
                                            sessionLive: sessionLive)
        if !shown.running.isEmpty { return l10n.t(OrbitL10n.Sessions.displayCountRunning, ["count": .text("\(shown.running.count)")]) }
        return shown.ended.isEmpty ? nil : "\(shown.ended.count)"
    }

    /// The Tasks card's sentence cut to one part: what failed, the one part drawn red, or else how
    /// many of them are done.
    public static func tasks(_ card: SessionTaskCard, l10n: OrbitL10n = OrbitL10n(.en)) -> SessionCreatedTasksCopy.CountPart {
        card.failed > 0
            ? SessionCreatedTasksCopy.CountPart(text: l10n.t(OrbitL10n.Sessions.displayCountFailed, ["count": .text("\(card.failed)")]), failed: true)
            : SessionCreatedTasksCopy.CountPart(text: "\(card.done)/\(card.total)", failed: false)
    }

    /// The branch bar cut to one mark.
    public enum Branch: Equatable, Sendable {
        /// Where the work landed, in the merge slot's own words: "✓ Merged", "✓ In main".
        case landed(String)
        /// A merge under way.
        case merging
        /// The size of the change, while it has not landed.
        case changes(added: Int, deleted: Int)
    }

    /// The branch bar's merge slot (`WorktreeMergeControl`), for the states it marks with a chip and
    /// its Merging…; anything else is the change itself. A worktree on a branch Orbit is not tracking
    /// and a merge held for target recovery come first there, and neither is a landing. Nil when there
    /// is nothing to count.
    public static func branch(mergeStatus: String?, branchMerged: Bool?, mergeTarget: String?,
                              targets: [String], diverged: Bool, recovering: Bool,
                              added: Int, deleted: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> Branch? {
        if !diverged && !recovering {
            if mergeStatus == "merged" {
                let elsewhere = mergeTarget != nil && mergeTarget != "main" && mergeTarget != "master"
                return .landed(elsewhere
                               ? l10n.t(OrbitL10n.Sessions.consoleMergedArrow, ["target": .text(mergeTarget!)])
                               : l10n.t(OrbitL10n.Sessions.consoleMerged))
            }
            if branchMerged == true && mergeStatus == nil {
                let landed = mergeTarget
                    ?? (targets.contains("main") ? "main" : targets.contains("master") ? "master" : "main")
                return .landed(l10n.t(OrbitL10n.Sessions.consoleMergeIn, ["target": .text(landed)]))
            }
            if mergeStatus == "pending" { return .merging }
        }
        return added + deleted > 0 ? .changes(added: added, deleted: deleted) : nil
    }
}
