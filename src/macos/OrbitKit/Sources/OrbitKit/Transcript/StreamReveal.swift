import Foundation

/// Spreads a burst of reply text over about a second of publishes.
///
/// Some model services, and a weak network, deliver a reply as a paragraph every second or two
/// rather than word by word. Drawn whole, each delivery grew the transcript by half a screen in one
/// frame and the pinned tail jumped with it. Text that arrives at a readable pace is drawn as it
/// comes; only a burst is held back, and by no more than about a second.
///
/// The reducer keeps the whole reply: this edits only the snapshot the view is given.
public struct StreamReveal: Sendable {
    /// How long the view waits between two steps of a burst.
    public static let stepNanoseconds: UInt64 = 100_000_000
    /// The most characters that appear at once: about three lines of English on a phone.
    static let burst = 120
    /// Past this it is no burst: a session opened mid-reply, given all it had missed.
    static let catchUp = 2_000
    static let steps = 10
    static let minStep = 20

    private var id: String?
    private var shown = ""
    /// The reply's length when `step` was decided; `step` is 0 while nothing is held back.
    private var length = 0
    private var step = 0

    public init() {}

    /// Cuts the reply at the end of `state` to what should be on screen now, one step further than
    /// the last call and never less than `onScreen`, the snapshot before it, already draws. True while some of it is still held back, so there is another step to publish.
    public mutating func present(_ state: inout TranscriptState, onScreen: TranscriptState) -> Bool {
        guard case .assistant(var bubble)? = state.items.last else { self = StreamReveal(); return false }
        if bubble.id != id {
            self = StreamReveal()
            // A reply first seen finished is history, not something being written.
            guard !bubble.isFinalized else { return false }
            id = bubble.id
            // Restored from the cache, or read from further up: what is drawn already stays drawn.
            for case .assistant(let drawn) in onScreen.items.reversed() where drawn.id == bubble.id {
                shown = drawn.displayText
                break
            }
        }
        let full = bubble.displayText
        let backlog = full.count - shown.count
        // The finished reply can differ from what was streamed, and a translation replaces it.
        guard bubble.translation == nil, full.hasPrefix(shown), backlog <= Self.catchUp,
              step > 0 || backlog > Self.burst else { return showAll(full) }
        if full.count != length {
            length = full.count
            step = max(Self.minStep, (backlog + Self.steps - 1) / Self.steps)
        }
        guard backlog > step else { return showAll(full) }
        shown = String(full.prefix(shown.count + step))
        // Still being written as far as the reader can see, also when its end has already come.
        bubble.text = ""
        bubble.streamingText = shown
        bubble.seq = nil
        state.items[state.items.count - 1] = .assistant(bubble)
        return true
    }

    private mutating func showAll(_ full: String) -> Bool {
        shown = full
        step = 0
        return false
    }
}
