import SwiftUI

/// The key that presses a card's button, as a quiet mark after its words: Return, or ⌘Return with
/// `chord`. The browser's cards draw the same mark (`CardKey.tsx`). On a button with a `cardKey` it
/// is drawn only while that card holds the keys, so it says which of several cards a press answers.
struct CardKeyMark: View {
    var chord = false
    @Environment(\.cardKeyHeld) private var held

    var body: some View {
        if held {
            HStack(spacing: 1) {
                if chord { Text(verbatim: "⌘") }
                Image(systemName: "return")
            }
            .font(.orbitMeta)
            .opacity(0.7)
            .accessibilityHidden(true)
        }
    }
}

private struct CardKeyHeldKey: EnvironmentKey {
    static let defaultValue = true
}

extension EnvironmentValues {
    /// Whether the card around a `CardKeyMark` holds the keys. True where nothing claims them.
    var cardKeyHeld: Bool {
        get { self[CardKeyHeldKey.self] }
        set { self[CardKeyHeldKey.self] = newValue }
    }
}

extension View {
    /// Return (⌘Return with `chord`) presses this card button on the Mac, by the browser's rules
    /// (`CardHotkey.ts`). Put it before `.disabled`, which takes the key away with the press. `card`
    /// joins the buttons of one card that has both keys.
    @ViewBuilder func cardKey(_ active: Bool = true, chord: Bool = false, card: String? = nil,
                              press: @escaping () -> Void) -> some View {
        #if os(macOS)
        modifier(CardKeyModifier(active: active, chord: chord, card: card, press: press))
        #else
        self
        #endif
    }
}

#if os(macOS)
import AppKit

private struct CardKeyModifier: ViewModifier {
    let active: Bool
    let chord: Bool
    let card: String?
    let press: () -> Void
    @State private var held = false
    @Environment(\.isEnabled) private var enabled
    @Environment(\.reviewRecord) private var record

    private var asking: Bool { active && enabled && record == nil }

    func body(content: Content) -> some View {
        content
            .environment(\.cardKeyHeld, held && asking)
            .background(CardKeyClaim(asking: asking, chord: chord, card: card, press: press) { held = $0 })
    }
}

private struct CardKeyClaim: NSViewRepresentable {
    let asking: Bool
    let chord: Bool
    let card: String?
    let press: () -> Void
    let onHeld: (Bool) -> Void

    func makeNSView(context: Context) -> MacCardKeyClaimView {
        let view = MacCardKeyClaimView()
        updateNSView(view, context: context)
        return view
    }

    func updateNSView(_ view: MacCardKeyClaimView, context: Context) {
        view.chord = chord
        view.card = card
        view.press = press
        view.onHeld = onHeld
        view.asking = asking
        MacCardKeys.shared.refresh()
    }

    static func dismantleNSView(_ view: MacCardKeyClaimView, coordinator: ()) {
        MacCardKeys.shared.remove(view)
    }
}

/// One button's claim on the keys, standing behind the button so the claim knows where it is drawn.
final class MacCardKeyClaimView: NSView {
    var asking = true
    var chord = false
    var card: String?
    var press: () -> Void = {}
    var onHeld: (Bool) -> Void = { _ in }
    /// What the button's mark last said. A press is taken only while it says the key is this card's.
    fileprivate(set) var held = false

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil { MacCardKeys.shared.remove(self) } else { MacCardKeys.shared.add(self) }
    }

    override func layout() {
        super.layout()
        MacCardKeys.shared.refresh()
    }

    fileprivate func sameCard(as other: MacCardKeyClaimView) -> Bool {
        self === other || (card != nil && card == other.card)
    }

    fileprivate func setHeld(_ value: Bool) {
        guard held != value else { return }
        held = value
        onHeld(value)
    }
}

/// Marks the window whose composer would send on Return with no words in it: a reply under way, or
/// files. Return in the box is then the message's, and answers no card.
struct MacCardKeyComposerGuard: NSViewRepresentable {
    let holds: Bool

    final class GuardView: NSView {
        var holds = false
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            MacCardKeys.shared.guards.add(self)
        }
    }

    func makeNSView(context: Context) -> GuardView {
        let view = GuardView()
        view.holds = holds
        return view
    }

    func updateNSView(_ view: GuardView, context: Context) { view.holds = holds }
}

/// Which card Return answers. The keys belong to one card at a time, the one drawn highest in the
/// window, as in the browser: once it is answered they pass to the next one down, and a held key does
/// not pass with them. Words in a text field keep both keys for the field.
@MainActor
final class MacCardKeys {
    static let shared = MacCardKeys()

    private static let returnKeyCodes: Set<UInt16> = [36, 76]

    private let claims = NSHashTable<MacCardKeyClaimView>.weakObjects()
    fileprivate let guards = NSHashTable<MacCardKeyComposerGuard.GuardView>.weakObjects()
    private var monitor: Any?
    private var refreshing = false

    func add(_ claim: MacCardKeyClaimView) {
        claims.add(claim)
        if monitor == nil {
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
                MainActor.assumeIsolated { MacCardKeys.shared.handle(event) } ? nil : event
            }
        }
        refresh()
    }

    func remove(_ claim: MacCardKeyClaimView) {
        claims.remove(claim)
        if claims.allObjects.isEmpty, let monitor {
            NSEvent.removeMonitor(monitor)
            self.monitor = nil
        }
        refresh()
    }

    /// Redraws the marks after the layout and the view update that asked for it are over.
    func refresh() {
        guard !refreshing else { return }
        refreshing = true
        DispatchQueue.main.async { MainActor.assumeIsolated { self.refreshNow() } }
    }

    func refreshNow() {
        refreshing = false
        for claim in claims.allObjects {
            claim.setHeld(claim.window.flatMap(top(in:))?.sameCard(as: claim) ?? false)
        }
    }

    private func top(in window: NSWindow) -> MacCardKeyClaimView? {
        claims.allObjects
            .filter { $0.asking && $0.window === window && !$0.isHiddenOrHasHiddenAncestor }
            .max { $0.convert($0.bounds, to: nil).midY < $1.convert($1.bounds, to: nil).midY }
    }

    /// Whether `event` was a card's answer, which it has then given.
    func handle(_ event: NSEvent, runLoopMode: RunLoop.Mode? = RunLoop.current.currentMode) -> Bool {
        guard event.type == .keyDown, !event.isARepeat,
              Self.returnKeyCodes.contains(event.keyCode),
              let window = event.window,
              !MacEscapeKeyHandling.shouldDeferEscape(in: window, runLoopMode: runLoopMode) else { return false }
        let chord: Bool
        switch event.modifierFlags.intersection(MacArrowKeyHandling.relevantModifiers) {
        case []: chord = false
        case .command, .control: chord = true
        default: return false
        }
        if let field = window.firstResponder as? NSTextView, field.isEditable {
            guard field.string.isEmpty,
                  !guards.allObjects.contains(where: { $0.holds && $0.window === window }) else { return false }
        }
        guard let top = top(in: window),
              let claim = claims.allObjects.first(where: {
                  $0.asking && $0.window === window && $0.chord == chord && $0.sameCard(as: top)
              }) else { return false }
        guard claim.held else {
            refresh()
            return false
        }
        claim.press()
        return true
    }
}
#endif
