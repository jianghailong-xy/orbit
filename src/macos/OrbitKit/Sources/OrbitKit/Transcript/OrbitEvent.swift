import Foundation

/// A turn Orbit opened whose note is a block no dedicated line knows, drawn as one generic line in the
/// agent's stream rather than as the reader's bubble (owner rule 2026-11-16: the right side of a
/// conversation is only for words the person typed). Before this, such a turn fell through to an empty
/// bubble on the reader's side carrying only "Orbit attached: context" and the raw block — which is how
/// a SubAgent's end first reached the owner.
///
/// Web parity: `OrbitEventLine.tsx` and `Transcript.tsx`'s `orbitOnlyTurn`, whose words
/// `OrbitEventCopyParityTests` holds these to.
public enum OrbitEvent {
    /// The line's title.
    public static let title = "From Orbit"
    /// Its mark: neutral, Orbit's own, neither a success nor a failure.
    public static let mark = "⊕"
    /// What its fold opens on.
    public static let details = "Details"
    /// The raw blocks, under this name in the fold.
    public static let whatTheAgentRead = "What the agent read"
    /// The name the line gives a note describeNote names nothing in.
    public static let unnamed = "context"

    /// What the line names after its title: the blocks as `describeNote` names them, `context` when it
    /// names none.
    public static func name(_ note: String) -> String {
        let named = describeNote(note)
        return named.isEmpty ? unnamed : named
    }

    /// Whether a delivered turn is Orbit's alone: nothing typed, nothing attached, and a recorded note.
    /// The dedicated lines (a watch's wake, a job's news, a SubAgent's end, the control plane's cards)
    /// are asked first; this is what is left of a turn that would otherwise draw as the reader's bubble.
    public static func draws(text: String, note: String?, hasAttachments: Bool = false) -> Bool {
        guard let note, !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        return !hasAttachments && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// The same, for a transcript's bubble.
    public static func draws(_ bubble: UserBubble) -> Bool {
        draws(text: bubble.text, note: bubble.note, hasAttachments: !bubble.attachments.isEmpty)
    }

    /// Whether a delivered turn is one Orbit wrote in words of its own (`authoredByOrbit`, recorded beside
    /// the echo by the turn's key) with nothing attached: when no card or line of its own knows it, it is
    /// still nobody's message (owner 2026-12-05), so this line, never the reader's bubble. Web parity:
    /// `Transcript.tsx`'s `orbitWrittenTurn`.
    public static func drawsWritten(_ bubble: UserBubble) -> Bool {
        bubble.authoredByOrbit && bubble.attachments.isEmpty
            && !bubble.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// What the line names for such a turn: its first line, less the frame Orbit's words open with —
    /// `[…]`, `From Orbit · `, `[Orbit] ` (web `orbitWrittenName`).
    public static func writtenName(_ text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var name = String(trimmed.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).first ?? "")
            .trimmingCharacters(in: .whitespaces)
        if name.hasPrefix("[Orbit]") { name = String(name.dropFirst("[Orbit]".count)).trimmingCharacters(in: .whitespaces) }
        if name.hasPrefix("From Orbit · ") { name = String(name.dropFirst("From Orbit · ".count)) }
        if name.hasPrefix("[") {
            name = String(name.dropFirst())
            if name.hasPrefix("Orbit:") { name = String(name.dropFirst("Orbit:".count)).trimmingCharacters(in: .whitespaces) }
            if name.hasSuffix("]") { name = String(name.dropLast()) }
        }
        name = name.trimmingCharacters(in: .whitespaces)
        return name.isEmpty ? unnamed : name
    }
}
