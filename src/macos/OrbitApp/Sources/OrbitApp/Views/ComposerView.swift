import SwiftUI
import UniformTypeIdentifiers
import OrbitKit
#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
#endif

#if os(macOS)
/// Bridges the composer's live focus + current-session attach action to the long-lived ⌘V paste
/// monitor. A monitor closure captures its values once at install, but the `console` swaps under
/// this view when the user switches sessions (ConsoleView carries no `.id`), so the monitor reads
/// the *current* console through this reference instead of a stale captured one. macOS-only: the
/// ⌘V key monitor is an AppKit `NSEvent` API; iOS paste is Phase D.
private final class ComposerPasteState {
    var focused = false
    var attach: ((Data) -> Void)?
    var attachFiles: (([URL]) -> Void)?
}
#endif

/// The composer band: everything below the transcript that belongs to the message you're about to
/// send — the error strip, staged attachments, the background tray, the git bar, and the composer
/// itself. ONE place owns the band's 16pt gutter and the 8pt rhythm between its members (web
/// parity: `.workspace-composer` — a container with no surface and no rule whose children each
/// carry `margin-bottom: 8px`). Before this existed every member padded itself and the
/// stack drifted: the git bar had picked up a stray 4pt top padding nobody else had, so the gap
/// above it was 12 where the tray's was 8, and the whole stack's top edge jumped 4pt whenever a
/// background process appeared.
///
/// Members carry their own `.padding(.bottom, .composerBandGap)` INSIDE their `if`, rather than the
/// band using `VStack(spacing:)`: a hidden member is not always an `EmptyView` — `WorktreeBar` keeps
/// a concrete container even when it renders nothing, as a stable `.sheet` host — and a zero-height
/// subview would still collect stack spacing on both sides. The composer itself is always visible
/// and is the last member, so it adds no bottom gap; the band's own bottom padding closes the stack.
struct ComposerBand<Content: View>: View {
    /// The band's side and foot room: the session page's, or the wiki chat panel's tighter 12 (`.wk-chat-composer`).
    var side: CGFloat = 16
    var foot: CGFloat = .composerBandFoot
    @ViewBuilder var content: Content

    var body: some View {
        VStack(spacing: 0) { content }
            .padding(.horizontal, side)
            .padding(.bottom, foot)
            // NO surface of its own (web parity: `.workspace-composer` has none). A `.bar` fill here
            // reads as a grey panel behind the tray and the git bar, which web has nowhere; the two
            // cards and the composer box each already carry their own fill + border, so they stand on
            // the content backdrop exactly as they do on the web. (`.bar` used to sit on
            // `ComposerView`, covering only the field and its footer — hoisting it to the band is what
            // spread it.)
            //
            // No top rule and no clearance above the first member either: what scrolls above the band
            // fades out into it (`fadesIntoComposerBand`), and keeps that room under its own last row.
    }
}

/// Whether a page this conversation opens — a link in it, a row of its Watching or Tasks created here
/// card — is pushed over it. True only on the console the phone's Agents stack pushes (`CompactShell`),
/// so the back swipe returns to the conversation; the wide shells leave it false and those pages go to
/// the section they belong to, whose sidebar is the way back. The view knows its shell; the model is
/// handed the answer (`AppModel.openFromConversation(_:overConsole:)`), never told which shell it is in.
private struct OpensPagesOverConsoleKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var opensPagesOverConsole: Bool {
        get { self[OpensPagesOverConsoleKey.self] }
        set { self[OpensPagesOverConsoleKey.self] = newValue }
    }
}

/// Whether a page this view is on is one of the wide shells' pages (macOS, and the iPad's split
/// view), where a task link opens the task detail over the page it was pressed on rather than
/// switching to the Tasks section (owner decision 2026-11-12). Set once by `MainView`, so every
/// conversation, wiki page and watch card inside it says the same thing; the phone's shell leaves it
/// false, where a task link keeps its own way out. The view knows its shell; the model is handed the
/// answer (`AppModel.openFromConversation(_:overConsole:overPage:)`), never told which shell it is in.
private struct OpensTasksOverPageKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var opensTasksOverPage: Bool {
        get { self[OpensTasksOverPageKey.self] }
        set { self[OpensTasksOverPageKey.self] = newValue }
    }
}

/// Whether a view stands in a composer band that floats over the transcript (iOS 26,
/// `ConsoleView.transcriptAndBand`), with the rows passing behind it — where a card washed with a
/// faint tint has to be glass instead (`composerBandWash`).
private struct FloatsOverTranscriptKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var floatsOverTranscript: Bool {
        get { self[FloatsOverTranscriptKey.self] }
        set { self[FloatsOverTranscriptKey.self] = newValue }
    }
}

private struct ComposerBandWash: ViewModifier {
    @Environment(\.floatsOverTranscript) private var floats
    let tint: Color
    let opacity: Double

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 10)
        #if os(iOS)
        if #available(iOS 26.0, *), floats {
            content.glassEffect(.regular.tint(tint.opacity(0.22)), in: shape)
        } else {
            content.background(tint.opacity(opacity), in: shape)
        }
        #else
        content.background(tint.opacity(opacity), in: shape)
        #endif
    }
}

extension CGFloat {
    /// The one vertical gap between `ComposerBand` members. Read it, don't retype it — the drift it
    /// replaces was four hand-written literals that stopped agreeing.
    static let composerBandGap: CGFloat = 8
    /// How far a scroll view fades out above the composer band — and the room it keeps clear under
    /// its last row, so at rest nothing sits in the fade. See `fadesIntoComposerBand`.
    static let composerBandFade: CGFloat = 20
    /// The band's foot: the room it keeps under its last member, the composer or its folded bar.
    static let composerBandFoot: CGFloat = 10
    /// Extra horizontal inset added to `ComposerBand`'s 16pt gutter in the macOS conversation pane
    /// (`ConsoleView` and `NewSessionView`) so both stand 21pt in from the panel's edges.
    static let sessionComposerExtraSide: CGFloat = 5
}

extension View {
    /// The web's side room in the conversation pane: its composer card stands 21pt in from the
    /// conversation's edges, 5pt more than `ComposerBand`'s 16 (449pt wide in a 1100pt window, not
    /// 458; parity run 48909308269, board row A34). Shared by `ConsoleView` and `NewSessionView` so
    /// switching between an open session and a new-session draft never shifts the composer.
    @ViewBuilder func sessionComposerSideRoom() -> some View {
        #if os(macOS)
        padding(.horizontal, .sessionComposerExtraSide)
        #else
        self
        #endif
    }

    /// The bottom edge of a scroll view that ends at the composer band (web: the conversation's
    /// `.workspace-sessions` mask). The band draws no rule, so a row cut off at the edge dissolves
    /// into it instead of being sliced through. The scroll view keeps `composerBandFade` of room
    /// under its last row, so the fade only covers rows on their way out of view. The trailing 16pt
    /// — the rows' own inset, where the scroller runs — stays out of it, so a scroller resting at
    /// the bottom keeps its whole knob (web keeps its scrollbar gutter out the same way).
    @ViewBuilder func fadesIntoComposerBand() -> some View {
        #if os(macOS)
        // Overlay a 20pt fade onto the panel's own backdrop instead of `.mask`ing the whole
        // scrolling `List`: masking an `NSTableView` forces full-viewport offscreen alpha
        // compositing on every scroll frame and streaming publish. Leave the trailing 16pt clear
        // so the scrollbar knob stays unobscured.
        overlay(alignment: .bottom) {
            LinearGradient(colors: [OrbitTokens.Palette.bgBase.opacity(0), OrbitTokens.Palette.bgBase],
                           startPoint: .top, endPoint: .bottom)
                .frame(height: .composerBandFade)
                .padding(.trailing, 16)
                .allowsHitTesting(false)
        }
        #else
        mask {
            HStack(spacing: 0) {
                VStack(spacing: 0) {
                    Color.black
                    LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                        .frame(height: .composerBandFade)
                }
                Color.black.frame(width: 16)
            }
            // On up behind the nav bar. The scroll view runs on up there — its frame starts at the top
            // of the screen, its content inset by the bar — and what passes behind the bar is the
            // bar's to soften (iOS 26's scroll-edge effect), not this mask's to cut. Sized to the
            // layout frame alone, which stops at the bar, it sliced every row off at the bar's lower
            // edge and left a blank strip behind the glass (the owner, 2026-10-16).
            .ignoresSafeArea(.container, edges: .top)
        }
        #endif
    }

    /// The surface of a card that stands in the composer band: the tray, the git bar, Tasks created
    /// here, Watching. On iOS 26 the console's band floats over the transcript, which runs on under it
    /// (`ConsoleView.transcriptAndBand`), so the card is Liquid Glass — the faint fill would let the
    /// rows passing behind read straight through it. Elsewhere it stands on the bare content backdrop
    /// as it always has: a faint fill and a hairline.
    @ViewBuilder func composerBandCard(cornerRadius: CGFloat = 8) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius)
        #if os(iOS)
        if #available(iOS 26.0, *) {
            clipShape(shape).glassEffect(.regular, in: shape)
        } else {
            background(Color.primary.opacity(0.04), in: shape).clipShape(shape)
                .overlay(shape.strokeBorder(Color.primary.opacity(0.1)))
        }
        #else
        // Web's `--bg-subtle` fill and `--border-subtle` edge (`.bg-tray`, `.wt-bar`), not a grey wash.
        background(OrbitTokens.Palette.bgSubtle, in: shape).clipShape(shape)
            .overlay(shape.strokeBorder(OrbitTokens.Palette.borderSubtle))
        #endif
    }

    /// A card the composer band shows now and then, washed with what it says — a run that never
    /// started, an engine to repair, a hand-off, the managed runner's state. Where the band floats over
    /// the transcript (`floatsOverTranscript`) it is glass tinted that colour, as the toasts are
    /// (`ToastHost`), for the reason `composerBandCard` gives (the owner, 2026-10-16: these too).
    /// Anywhere else — the Runners and Tasks pages, an error row in the transcript — it keeps the faint
    /// wash it always had.
    func composerBandWash(_ tint: Color, opacity: Double) -> some View {
        modifier(ComposerBandWash(tint: tint, opacity: opacity))
    }

    /// The composer card's own surface, under its hairline: an elevated fill with a soft drop shadow,
    /// the same focused or not — or, on iOS 26, glass, for the reason `composerBandCard` gives.
    @ViewBuilder fileprivate func composerCardSurface(cornerRadius: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        #if os(iOS)
        if #available(iOS 26.0, *) {
            modifier(ComposerGlassSurface(cornerRadius: cornerRadius))
        } else {
            background(shape.fill(Color.editorSurface)
                .shadow(color: .black.opacity(0.06), radius: 4, y: 1.5))
        }
        #else
        // Web parity (`.composer-box`, board docs/mocks/composer-shadow option 3): `--bg-raised`
        // fill and `--panel-shadow` (`0 1px 2px rgba(0, 0, 0, 0.04)`), constant across focus.
        background(shape.fill(OrbitTokens.Palette.bgRaised)
            .shadow(color: .black.opacity(0.04), radius: 1, y: 1))
        #endif
    }
}

#if os(iOS)
/// Whether the composer card's glass is the band's to draw (`ConsoleView.bandGlass`): in the console's
/// band on iOS 26, where that one glass shrinks into the folded pill and grows back out of it, as
/// Safari's address bar does. Off anywhere else, and under Reduce Motion.
private struct ComposerGlassByBandKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var composerGlassByBand: Bool {
        get { self[ComposerGlassByBandKey.self] }
        set { self[ComposerGlassByBandKey.self] = newValue }
    }
}

/// Where the composer card stands and how round it is.
struct ComposerGlassFrame {
    let bounds: Anchor<CGRect>
    let cornerRadius: CGFloat
}

/// The two frames the band's one glass moves between (`ConsoleView.bandGlass`): the composer card's,
/// and the folded pill's while it stands.
struct BandGlassFrames {
    var card: ComposerGlassFrame?
    var pill: Anchor<CGRect>?
}

struct BandGlassFramesKey: PreferenceKey {
    static let defaultValue = BandGlassFrames()
    static func reduce(value: inout BandGlassFrames, nextValue: () -> BandGlassFrames) {
        let next = nextValue()
        value.card = value.card ?? next.card
        value.pill = value.pill ?? next.pill
    }
}

/// The composer card's glass. In a band that draws it (`composerGlassByBand`) the card draws none of
/// its own: it says where it stands, and the band draws the glass behind it, out of the fade the
/// folded band goes under (`ComposerBandFold`), so the glass is seen whole as it shrinks into the
/// pill. The card itself stays in the tree, its field keeping its text and focus state.
@available(iOS 26.0, *)
private struct ComposerGlassSurface: ViewModifier {
    @Environment(\.composerGlassByBand) private var byBand
    let cornerRadius: CGFloat

    func body(content: Content) -> some View {
        if byBand {
            content.anchorPreference(key: BandGlassFramesKey.self, value: .bounds) {
                BandGlassFrames(card: ComposerGlassFrame(bounds: $0, cornerRadius: cornerRadius))
            }
        } else {
            content.glassEffect(.regular, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        }
    }
}
#endif

/// What a mode's row says under its name (board ①b, ②, ④ C1): Bypass on a root runner is unavailable; Auto on a
/// model with no Auto says what the session does instead; a mode DeepSeek Harness or Cursor CLI cannot run says so.
@MainActor private func permissionModeNote(_ mode: PermissionMode, console: ConsoleModel, l10n: OrbitL10n) -> String? {
    if console.engine == CursorRuntime.engine { return CursorRuntime.modeNote(mode, l10n: l10n) }
    if !AgentDefaults.isSupported(mode, engine: console.engine) { return l10n.t(OrbitL10n.Sessions.pickerDshMode) }
    if !AgentDefaults.isRunnable(mode, runsAsRoot: console.runnerRunsAsRoot) {
        return l10n.t(OrbitL10n.Sessions.pickerRootRunner)
    }
    if mode == .auto { return ComposerWords(l10n).autoMenuNote(console.modeFacts, started: console.modeStarted) }
    return nil
}

#if os(macOS)
/// Standalone macOS permission-mode menu extracted from `ComposerView.toolbar` so its `OrbitMenu`
/// tree is a single leaf type in `ComposerView`'s generic SwiftUI body. The capsule is the mode the engine runs in
/// (`ModeCapsule`): a switch under way reads "Default → Auto" with a spinner, a gap that lasts "• Default", both in
/// amber; the menu's head says why and its ✓ stays on the intent.
private struct MacComposerModeMenuView: View {
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    /// Bumped when a switch under way stops counting as one, so the capsule is read again.
    @State private var modeTick = 0
    @State private var hovering = false
    @FocusState private var isFocused: Bool

    private func modeRunnable(_ mode: PermissionMode) -> Bool {
        AgentDefaults.isRunnable(mode, runsAsRoot: console.runnerRunsAsRoot)
            && AgentDefaults.isSupported(mode, engine: console.engine)
    }

    var body: some View {
        _ = modeTick
        let capsule = console.modeCapsule()
        let words = ComposerWords(l10n)
        let label = words.label(capsule)
        let reason = capsule.reason.map { words.reason($0, facts: console.modeFacts).text }
        return OrbitMenu(side: .top, align: .leading, minWidth: 210, maxWidth: 320, wrapLabels: true) {
            OrbitMenuSection(reason) {
                for mode in AgentDefaults.permissionModes {
                    OrbitMenuAction(
                        words.mode(mode),
                        subtitle: permissionModeNote(mode, console: console, l10n: l10n),
                        disabled: !modeRunnable(mode) || console.permissionModeUpdating,
                        selected: mode == console.permissionMode
                    ) {
                        Task { await console.selectPermissionMode(mode) }
                    }
                }
            }
        } label: { isOpen in
            HStack(spacing: 5) {
                switch capsule.gap {
                case .switching:
                    ProgressView()
                        .controlSize(.mini)
                        .tint(PermissionModeLineView.gapAmber)
                        .accessibilityHidden(true)
                case .lasting:
                    Circle()
                        .fill(PermissionModeLineView.gapAmber)
                        .frame(width: 6, height: 6)
                        .accessibilityHidden(true)
                case .none:
                    EmptyView()
                }
                Text(label)
                    .lineLimit(1)
                    .foregroundStyle(capsule.gap != .none ? PermissionModeLineView.gapAmber
                                     : OrbitTokens.Palette.text2)
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 4)
            .background(
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(isOpen ? OrbitTokens.Palette.fillMuted
                          : ((hovering || isFocused) ? OrbitTokens.Palette.bgHover : Color.clear))
            )
            .contentShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
            .onHover { hovering = $0 }
        }
        .focused($isFocused)
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.pickerModeAria, ["mode": .text(label)]))
        .accessibilityHint(reason ?? "")
        .help(reason ?? l10n.t(OrbitL10n.Sessions.pickerMode))
        .layoutPriority(2)
        .task(id: capsule.switchingUntil) {
            guard let until = capsule.switchingUntil else { return }
            try? await Task.sleep(for: .seconds(max(0, until.timeIntervalSinceNow) + 0.1))
            modeTick &+= 1
        }
    }
}
#endif

struct ComposerView: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL
    @Environment(AppModel.self) private var app
    @Bindable var console: ConsoleModel
    /// On the phone's console a page this conversation opens is pushed over it (`OpensPagesOverConsoleKey`).
    @Environment(\.opensPagesOverConsole) private var opensPagesOverConsole
    /// On a wide shell a task this conversation opens opens over it (`OpensTasksOverPageKey`).
    @Environment(\.opensTasksOverPage) private var opensTasksOverPage
    /// Focus the field as soon as it appears — used by the draft "new session" composer, where the
    /// user came here to type. A live console leaves it false so opening a session doesn't grab focus.
    /// Turning it on later focuses too: an iPad's draft appears unasked with it off, and ✎ turns it on.
    var autoFocus = false
    /// What the empty box says when no reply or machine has its own words: a wiki chat's panel says what to ask.
    var emptyPlaceholder: String? = nil
    /// The toolbar is `+` and Send alone, with no mode, model, account, gauges or Optimize, and no translation tag
    /// unless the translator fails: Drive's chat panel (board drive-chat 03 ② ③, the web's SessionComposer `bare`).
    var bare = false
    /// Chips that lead the attachment row, before the staged files: a wiki chat's page and selection (board 43).
    var leadingAttachments: AnyView? = nil
    /// Where a new session runs, drawn after the mode (the web's `machinePicker`): the Mac's `ComposerMachinePill`.
    var machinePicker: AnyView? = nil
    @State private var slashIndex = 0
    @State private var slashDismissed: String?
    /// Measured height of the `/` menu's rows — the floating card is sized from this (see slashMenu).
    @State private var slashHeight: CGFloat = 0
    /// The translation tag's drawn width, which the text keeps clear of: "Portuguese → Indonesian" is
    /// wider than "Chinese → English".
    @State private var translationTagWidth: CGFloat = 104
    /// The + menu's Drive: Add from Drive (web `DriveFilePicker`, iOS `DrivePickerSheet`).
    @State private var showDrivePicker = false
    #if os(macOS)
    private enum ToolbarFocus: Hashable { case add, model, stop, interruptAndSend, send }
    @FocusState private var inputFocused: Bool
    @FocusState private var toolbarFocus: ToolbarFocus?
    @State private var pasteMonitor: Any?
    @State private var pasteState = ComposerPasteState()
    #endif
    #if os(iOS)
    // The iOS editor is a UITextView (GrowingTextEditor), not a @FocusState-bound SwiftUI field, so
    // its first-responder state rides the console's `composerEditing`: set it to focus, read it for
    // the box's focus ring. It lives on the console because a phone's console folds its chrome on it,
    // and it changes under this animation so the bars move with the keyboard.
    private static let editingChange = Animation.easeInOut(duration: 0.25)
    @State private var showPhotoPicker = false
    @State private var showFileImporter = false
    /// iOS: the `+` button's popover is open.
    @State private var showAddMenu = false
    /// iOS: a modal `+` action (File, Image, Drive) deferred until the popover finishes dismissing,
    /// so UIKit never drops the sheet/picker presentation while the popover controller is still up.
    @State private var pendingAddMenuAction: ComposerAddMenuRow.Kind?
    /// iOS: the Mode capsule's menu is open.
    @State private var showModeMenu = false
    /// Bumped when a switch under way stops counting as one, so the capsule is read again.
    @State private var modeTick = 0
    /// iOS: the composer's global top Y, for the `@` card's clearance under the navigation bar.
    @State private var composerMinY: CGFloat = 0
    #endif
    /// `@` reference popup state: dismissed token, measured card height, active IME composition
    /// (iOS reports it; the Mac field doesn't), and the row the Mac's keyboard acts on.
    @State private var mentionDismissed: String?
    @State private var mentionCardHeight: CGFloat = 0
    @State private var mentionComposingIME = false
    @State private var mentionIndex = 0

    /// What OrbitKit's pure files write in English, in the reader's language.
    private var words: ComposerWords { ComposerWords(l10n) }

    // The models of the current engine and provider, in catalog order (Opus → Haiku). The model control's
    // menu is `.menuOrder(.fixed)`, so they read top to bottom in this order on both platforms —
    // the web menu's order — rather than being reversed when iOS opens the menu upward.
    var modelMenuItems: [ModelOption] {
        if !console.providerCapabilitiesResolved {
            return [ModelOption(
                id: console.modelID,
                name: console.isDraft ? l10n.t(OrbitL10n.Sessions.pickerRuntimeDefault) : console.modelID)]
        }
        // The pair's model space: a key brings its own table to every engine that runs it, OpenCode
        // included, and DeepSeek Harness lists its runner's catalogue whichever key it spends.
        var models = AgentDefaults.models(engine: console.engine, provider: console.provider,
                                          catalog: console.modelCatalog,
                                          configured: console.configuredProviders)
        // A Runtime may report a valid default that has not appeared in its catalog yet. Preserve
        // it as a selectable row so choosing another model does not make the original unreachable.
        if !models.contains(where: { $0.id == menuModelID }) {
            models.insert(ModelOption(
                id: menuModelID,
                name: AgentDefaults.friendlyName(menuModelID, engine: console.engine,
                                                  provider: console.provider,
                                                  catalog: console.modelCatalog,
                                                  configured: console.configuredProviders)), at: 0)
        }
        return models
    }

    /// The model row the session is on: its model value, except that a Cursor CLI variant carries its
    /// settings beside the model (`claude-opus-5-5[context=1m]`), which the Context and Speed rows say.
    private var menuModelID: String {
        console.engine == CursorRuntime.engine
            ? CursorRuntime.pick(console.modelID, catalog: console.modelCatalog).model : console.modelID
    }

    /// Every mode, on every engine. A mode this engine cannot honor is still the user's stored
    /// intent and starts applying the moment the session moves to one that can; the server
    /// degrades it toward asking in the meantime (normalizeBuiltinPermissionMode). Dropping the
    /// row here also made the menu disagree with web, which offers it.
    private var permissionModeMenuItems: [PermissionMode] { AgentDefaults.permissionModes }

    /// A mode this RUNNER cannot run is the one exception to the rule above, because that rule's
    /// premise — the mode starts applying once the session moves somewhere that honors it — does not
    /// hold here: a session cannot move machines. Bypass on a root runner is not awaiting its moment,
    /// it is a session claude refuses to start. Shown but not selectable (web parity: the option
    /// carries `disabled` rather than being filtered out), so the reason stays visible.
    ///
    /// A mode the RUNTIME refuses outright is disabled for the same reason: DeepSeek Harness runs only
    /// Default, Auto and Don't Ask, and the server rejects a session configured with any other.
    private func modeRunnable(_ mode: PermissionMode) -> Bool {
        AgentDefaults.isRunnable(mode, runsAsRoot: console.runnerRunsAsRoot)
            && modeSupported(mode)
    }

    private func modeSupported(_ mode: PermissionMode) -> Bool {
        AgentDefaults.isSupported(mode, engine: console.engine)
    }

    /// Keep a stored project-defined OpenCode variant visible until a catalog explicitly says it
    /// is incompatible. This mirrors the model picker's preservation of non-catalog values. The
    /// engine's vocabulary, never the provider slug's: a key on Codex's protocol offers Codex's levels.
    private var effortMenuItems: [Effort] {
        let options = AgentDefaults.efforts(for: console.engine, provider: console.provider,
                                            model: console.modelID, catalog: console.modelCatalog,
                                            configured: console.configuredProviders)
        let current = AgentDefaults.normalizedEffort(
            console.effort, for: console.engine, provider: console.provider, model: console.modelID,
            catalog: console.modelCatalog, configured: console.configuredProviders)
        return options.contains(current) ? options : [current] + options
    }

    // Show the `/` hint menu while the cursor sits on a `/token` that hasn't been Escape-dismissed.
    private var showSlash: Bool {
        guard let t = console.slashToken else { return false }
        return t != slashDismissed && !console.slashMatches.isEmpty
    }

    private var placeholder: String {
        // An offered suggestion takes the placeholder's line (`PromptSuggestionLine`).
        if offeredSuggestion != nil { return "" }
        // Cursor CLI takes no message mid-turn: one written now waits for the turn to end (contract §3.2).
        if cursorTurnRunning, console.replyContext == nil { return CursorRuntime.Words(l10n).runningPlaceholder }
        // A new account's welcome card above: what to write (docs/mocks/new-user-onboarding).
        if console.welcomes, console.replyContext == nil { return WelcomeCopy.Words(l10n).placeholder }
        // A wiki chat's panel says what to ask, unless a reply has its own words.
        if console.replyContext == nil, let emptyPlaceholder { return emptyPlaceholder }
        // A person in several accounts is told which one they are asking in (docs/mocks/team-accounts ⑬).
        if console.replyContext == nil, app.accounts.several, let account = app.accounts.current { return TeamAccounts.ask(account) }
        return console.replyContext.map { words.word($0.placeholder) } ?? l10n.t(Self.idlePlaceholder)
    }

    /// What an idle composer asks for: the web's "Reply…" on the Mac (board docs/mocks/macos-web-alignment, session
    /// row "Composer"); the iPhone keeps its own.
    #if os(macOS)
    static let idlePlaceholder = OrbitL10n.Sessions.composerReplyPlaceholder
    #else
    static let idlePlaceholder = OrbitL10n.Sessions.composerMessagePlaceholder
    #endif

    /// A turn of a Cursor CLI session is running now, read off the authoritative record the Stop morph
    /// reads, or the stream before that record catches up.
    private var cursorTurnRunning: Bool {
        guard console.engine == CursorRuntime.engine, !console.isDraft else { return false }
        return (app.session(id: console.sessionID)?.isGenerating ?? false) || console.sessionStatus == .running
    }

    private var showsCompletedResumeNotice: Bool {
        guard let session = app.session(id: console.sessionID) else { return false }
        return ComposerLogic.showsCompletedResumeNotice(
            lifecycleState: session.effectiveLifecycleState,
            capabilities: session.capabilities
        )
    }

    /// The "Chinese → English" tag shows while the account translates and the box is empty.
    /// A suggestion on offer takes the line instead (docs/mocks/prompt-suggestion-room): the tag is about
    /// words typed, and the guess needs the width. Its "unavailable" warning still shows over a guess.
    private var showsTranslationTag: Bool {
        guard SessionTranslation.isOn(app.user), console.composerText.isEmpty else { return false }
        if offeredSuggestion == nil && !bare { return true }
        return (SessionTranslation.temporarilyUnavailableUntil(app.user) ?? .distantPast) > Date()
    }

    /// The engine's guess at the next message, when the empty box offers it (`ComposerLogic`,
    /// docs/prompt-suggestions-design.md §4): the transcript's own `promptSuggestion`, held to the
    /// same authoritative record the Stop morph reads.
    private var offeredSuggestion: String? {
        guard !console.isDraft else { return nil }
        let session = app.session(id: console.sessionID)
        return ComposerLogic.offeredPromptSuggestion(
            console.state.shownPromptSuggestion,
            session: session?.effectiveRunState,
            // A message on its way is a turn in flight before the record or the stream says so: the
            // suggestion it answered must not come back into the box it just left.
            generating: (session?.isGenerating ?? false) || console.sending || console.awaitingReply,
            stream: console.state.status,
            hasText: !console.composerText.isEmpty,
            hasAttachments: !console.pendingAttachments.isEmpty,
            replying: console.replyContext != nil,
            waitingOnReader: !console.state.pendingApprovals.isEmpty
                || (session?.pendingApprovals ?? 0) > 0 || session?.waitingKind != nil,
            sendable: console.sendBlockedMessage == nil && console.runnerOnline != false
                && session?.effectiveLifecycleState == .open,
            // A message sent and still waiting for its turn (a full runner) has said something already.
            heldTurns: !console.state.accepted.isEmpty || !console.state.queued.isEmpty)
    }

    /// Frame 2's ✦ Optimize: the account has it on and the box holds a draft it can improve (the
    /// web's rules, `PromptOptimizer.showsButton`); while a press is out it stays, as the busy button.
    private var showsOptimize: Bool {
        console.promptOptimizer.isOptimizing
            || PromptOptimizer.showsButton(on: PromptOptimizer.isOn(app.user), text: console.composerText)
    }

    /// Frame 4's card above the composer on a Mac.
    private func optimizationCard(_ optimization: PromptOptimization) -> some View {
        PromptOptimizationCard(
            optimization: optimization,
            basedOnEarlierDraft: console.promptOptimizer.basedOnEarlierDraft(current: console.composerText),
            showingPrompt: $console.promptOptimizer.showingPrompt,
            glossLanguage: SessionTranslation.language(app.user?.preferences),
            use: { console.useOptimization(edit: false) },
            editThenUse: editThenUseOptimization,
            tryAgain: { console.retryOptimizePrompt() },
            dismiss: { console.dismissOptimization() })
    }

    /// Edit, then use: Use, with the caret in the box. On a phone the sheet goes first, so the box
    /// takes focus once it has.
    private func editThenUseOptimization() {
        #if os(iOS)
        console.useOptimization(edit: false)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { requestFocus() }
        #else
        console.useOptimization(edit: true)
        #endif
    }

    #if os(iOS)
    /// The phone's sheet is up while there is a suggestion; swiped down, it is dismissed (draft kept).
    private var optimizationSheetShown: Binding<Bool> {
        Binding(get: { console.promptOptimizer.suggestion != nil },
                set: { if !$0 { console.dismissOptimization() } })
    }
    #endif

    /// The composer's translation tag: Settings › General, where Translation is.
    private func openTranslationSettings() {
        #if os(iOS)
        app.nav.openSettings(at: .general)
        #else
        app.selectedSection = .settings
        #endif
    }

    /// Into the box, and the box focused: a guess is where the message starts, not a message sent.
    /// The person reads it, edits it if they like, and sends it themselves.
    private func acceptSuggestion() {
        guard let suggestion = offeredSuggestion else { return }
        console.composerText = suggestion
        console.resetComposerHistoryNavigation()
        requestFocus()
    }

    #if os(iOS)
    /// A touch screen's way to take it: a double-tap on the field's line (`GrowingTextEditor`), or
    /// VoiceOver's "Use suggestion". A light tap says it landed.
    private func useSuggestionByTouch() {
        guard offeredSuggestion != nil else { return }
        PlatformHaptics.tap()
        acceptSuggestion()
    }
    #endif

    // Whether the composer's field has focus. macOS keys off the field's
    // @FocusState; iOS off the UITextView editor's begin/end-editing (mirrored into `composerEditing`).
    private var boxFocused: Bool {
        #if os(iOS)
        console.composerEditing
        #else
        inputFocused
        #endif
    }

    /// Focus the input — from autofocus, a reply, or a slash pick. macOS drives @FocusState; iOS
    /// sets the flag the UITextView editor observes to become first responder.
    private func requestFocus() {
        #if os(iOS)
        withAnimation(Self.editingChange) { console.composerEditing = true }
        #else
        inputFocused = true
        #endif
    }

    /// Docked header strip inside the top of the composer card: Completed reopen and blocked-send
    /// notices share the card's rounded border instead of floating between the worktree bar and box.
    @ViewBuilder
    private var dockedNotice: some View {
        if let blocked = console.sendBlockedMessage {
            dockedNoticeStrip(
                icon: "exclamationmark.circle",
                text: words.word(blocked),
                accessibilityID: "composer-blocked-notice",
                actionTitle: console.canRefreshBlockedSend ? l10n.t(OrbitL10n.Sessions.composerCheckAgain) : nil
            ) {
                Task { await console.refreshCapabilities() }
            }
        } else if showsCompletedResumeNotice {
            dockedNoticeStrip(
                icon: "checkmark.circle",
                text: l10n.t(OrbitL10n.Sessions.composerCompletedNotice),
                accessibilityID: "composer-completed-resume-notice"
            )
        }
    }

    private func dockedNoticeStrip(
        icon: String,
        text: String,
        accessibilityID: String,
        actionTitle: String? = nil,
        action: (() -> Void)? = nil
    ) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 7) {
                Image(systemName: icon)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                Text(text)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if let actionTitle, let action {
                    Button(actionTitle, action: action)
                        .buttonStyle(.plain)
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                        .lineLimit(1)
                        .fixedSize()
                        .accessibilityIdentifier("composer-check-again")
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .background(
                UnevenRoundedRectangle(
                    topLeadingRadius: Self.cardRadius,
                    topTrailingRadius: Self.cardRadius,
                    style: .continuous
                )
                .fill(Color.primary.opacity(0.04))
            )
            Rectangle()
                .fill(Color.primary.opacity(0.08))
                .frame(height: 1)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(accessibilityID)
    }

    private var showsInterrupt: Bool {
        ComposerLogic.showsInterrupt(
            session: app.session(id: console.sessionID),
            stream: console.state.status,
            hasText: !console.composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            hasAttachments: !console.pendingAttachments.isEmpty,
            replying: console.replyContext != nil)
    }

    var body: some View {
        VStack(spacing: 6) {
            if let reply = console.replyContext {
                HStack(spacing: 6) {
                    Image(systemName: "bubble.left.and.bubble.right.fill").foregroundStyle(.blue)
                    Text(words.replyBanner(reply.banner))
                        .font(.orbitLabel).lineLimit(1)
                    Spacer()
                    Button { console.cancelChatReply() } label: { Image(systemName: "xmark.circle.fill") }
                        .buttonStyle(.plain).foregroundStyle(.secondary)
                }
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(.blue.opacity(0.1), in: Capsule())
            }

            // Frame 6: the press failed; the draft below is untouched.
            if console.promptOptimizer.failed {
                PromptOptimizationFailureLine(retry: { console.retryOptimizePrompt() },
                                              dismiss: { console.dismissOptimization() })
            }

            // Frame 4 on a Mac: the suggestion is a card above the composer; the box is untouched
            // until Use. A phone shows the same card as a sheet (below).
            #if os(macOS)
            if let optimization = console.promptOptimizer.suggestion {
                optimizationCard(optimization)
            }
            #endif

            // The composer card: optional docked notice strip, staged attachments, the text across
            // its whole width, and a toolbar pinned to its foot — `+` and the mode on the left; the
            // model control, the usage gauges and Send on the right (web parity: `.composer-box` /
            // `.composer-toolbar`). The text grows upward and the toolbar never moves, so `+` and
            // Send stay where the thumb left them however long the message gets. Shell mode is
            // reached by a `!` prefix (the + menu's Shell item inserts it), not a toggle.
            VStack(alignment: .leading, spacing: 0) {
                dockedNotice
                ComposerAttachmentsView(console: console, leading: leadingAttachments)

                inputField
                    #if os(macOS)
                    // AppKit's NSTextField draws unfocused prompt text in darker system
                    // placeholderTextColor, ignoring prompt.foregroundStyle until focused. Draw
                    // the placeholder in web's exact quiet grey while unfocused (where no IME is
                    // active), then hand off to TextField's native prompt once focused — same 24pt
                    // x-position, zero jump.
                    .overlay(alignment: .topLeading) {
                        if !boxFocused, console.composerText.isEmpty, !placeholder.isEmpty {
                            Text(placeholder)
                                .font(.orbitComposer)
                                .foregroundStyle(OrbitTokens.Palette.composerPlaceholder)
                                .lineLimit(1)
                                .truncationMode(.tail)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
                    #endif
                    // The guess sits on the empty field's first line, where the placeholder would.
                    .overlay(alignment: .topLeading) {
                        if let suggestion = offeredSuggestion {
                            PromptSuggestionLine(text: suggestion)
                        }
                    }
                    // Settings › Translation (6A): "Chinese → English" on the box's right while the
                    // account translates; tapping it focuses the box instead of jumping away, and
                    // holding opens the setting. Like the placeholder, it shows only while the box is
                    // empty, so typed text gets the whole width.
                    .padding(.trailing, showsTranslationTag ? translationTagWidth + 8 : 0)
                    .overlay(alignment: .topTrailing) {
                        if showsTranslationTag {
                            ComposerTranslationTag(language: SessionTranslation.language(app.user?.preferences),
                                                   agentLanguage: SessionTranslation.agentLanguage(app.user?.preferences),
                                                   unavailableUntil: SessionTranslation.temporarilyUnavailableUntil(app.user),
                                                   focus: requestFocus,
                                                   open: openTranslationSettings)
                            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { translationTagWidth = $0 }
                        }
                    }
                    .onChange(of: console.slashToken) { _, new in
                        slashIndex = 0
                        if new == nil { console.slashScope = nil }
                    }
                    .onChange(of: console.replyContext) { if console.replyContext != nil { requestFocus() } }
                    // Clamp input length: an oversized prompt freezes SwiftUI's synchronous
                    // text layout. Pasting past the cap truncates; big content is a file upload.
                    .onChange(of: console.composerText) { _, text in
                        if text.count > ComposerLogic.maxPromptChars {
                            console.composerText = String(text.prefix(ComposerLogic.maxPromptChars))
                        }
                        console.noteComposerTextChanged(console.composerText)
                    }
                    #if os(macOS)
                    // Web parity (`.composer-field textarea.orbit-textarea`): 23pt + AppKit
                    // TextField's 1pt internal inset aligns text to the 24pt corner stop, keeping
                    // web's compact 83pt resting card height.
                    .padding(.horizontal, 23)
                    .padding(.top, 15)
                    .padding(.bottom, 5)
                    #else
                    .padding(.horizontal, 16)
                    .padding(.top, 15)
                    .padding(.bottom, 8)
                    #endif

                toolbar
                    .opacity(console.sendBlockedMessage != nil && !showsInterrupt ? 0.55 : 1)
            }
            #if os(macOS)
            // A click anywhere on the card's empty space (the padding around the text, the gaps in
            // the toolbar) focuses the field, as on the web. It sits behind the content, so the
            // field, `+`, the menus and Send still take their own clicks first.
            .background {
                RoundedRectangle(cornerRadius: Self.cardRadius, style: .continuous)
                    .fill(Color.clear)
                    .contentShape(RoundedRectangle(cornerRadius: Self.cardRadius, style: .continuous))
                    .onTapGesture { requestFocus() }
            }
            #endif
            // Elevated, softly-rounded surface so the card reads as a premium floating surface rather
            // than a hairline box: a `.continuous` (squircle) curve, an own fill, and a soft drop
            // shadow. As on the web, focus leaves both as they are. The corner is `cardRadius` because
            // the toolbar's two round ends sit 8pt in from the edges with their centres 24pt from both
            // — on the corner's own centre. On iOS 26 the surface is glass instead
            // (`composerCardSurface`).
            .composerCardSurface(cornerRadius: Self.cardRadius)
            .overlay {
                #if os(macOS)
                RoundedRectangle(cornerRadius: Self.cardRadius, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
                #else
                RoundedRectangle(cornerRadius: Self.cardRadius, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.10), lineWidth: 1)
                #endif
            }
            .animation(.easeOut(duration: 0.15), value: boxFocused)
            // The `/` menu FLOATS above the card instead of sitting in the band's stack (web parity:
            // `.composer-slash-menu` is absolutely positioned at `bottom: 100% + 6px`). In flow it
            // pushed the git bar and the transcript upward the moment a `/` was typed and dropped
            // them back on every keystroke that emptied the match list; as an overlay it covers the
            // content above and nothing under it moves.
            //
            // The lift is an explicit `.offset` of the card's own measured height, NOT an
            // `.alignmentGuide(.top) { $0[.bottom] + 6 }`: that guide left the card top-aligned with
            // the box on iOS, so it sat ON the field and the footer row instead of above them. An
            // offset is measured from the same number the card is sized with, so the two can't
            // disagree.
            .overlay(alignment: .top) {
                if showSlash {
                    slashMenu.offset(y: -(slashCardHeight + 6))
                }
                if let menu = openMention {
                    let token = menu.token, rows = menu.rows
                    ComposerRefMenuView(
                        heading: ComposerReferences.mentionHeading(query: token, rows: rows),
                        query: token,
                        rows: rows,
                        sessionsLoading: mentionSessionsLoading,
                        maxListHeight: mentionMaxListHeight,
                        onPick: { row in pickMention(row) },
                        onDismiss: {
                            mentionDismissed = token
                        },
                        onHeightChange: { height in
                            mentionCardHeight = height
                        },
                        highlightedID: highlightedMentionID(in: rows),
                        onHover: { row in
                            if let i = rows.firstIndex(of: row) { mentionIndex = i }
                        }
                    )
                    .offset(y: -(mentionCardHeight + 8))
                }
            }
            #if os(iOS)
            .background {
                GeometryReader { geo in
                    Color.clear.onChange(of: geo.frame(in: .global).minY, initial: true) { _, y in
                        composerMinY = y
                    }
                }
            }
            #endif
            .task(id: mentionSearchTaskID) {
                guard let q = mentionSearchTaskID else { return }
                if !q.isEmpty {
                    try? await Task.sleep(for: .milliseconds(180))
                }
                guard !Task.isCancelled else { return }
                await console.searchMentionSessions(query: q)
            }
            .onChange(of: mentionToken == nil) { _, closed in
                if closed {
                    mentionDismissed = nil
                    console.resetMentionSearchCache()
                }
            }
            // A new query starts its list from the top row, as the web's does.
            .onChange(of: mentionToken) { _, _ in mentionIndex = 0 }
            // Raise the card (and with it the floating `/` card) above the notices stacked over it,
            // so nothing in this stack paints across the menu.
            .zIndex(1)

            if let key = console.noModelsKey {
                noModelsNote(key)
            }

            // Frame 5: after Use, Undo puts the owner's own draft back, for as long as the box still
            // holds what Use put there, and for a few seconds.
            if console.promptOptimizer.offersUndo(current: console.composerText) {
                PromptOptimizationUndoToast { console.undoOptimization() }
                    .task {
                        try? await Task.sleep(nanoseconds: 8_000_000_000)
                        console.promptOptimizer.forgetUndo()
                    }
            }
        }
        #if os(iOS)
        // Frame 4 on a phone: the suggestion is a sheet over the composer, with the same actions.
        .sheet(isPresented: optimizationSheetShown) {
            if let optimization = console.promptOptimizer.suggestion {
                PromptOptimizationSheet(
                    optimization: optimization,
                    basedOnEarlierDraft: console.promptOptimizer.basedOnEarlierDraft(current: console.composerText),
                    showingPrompt: $console.promptOptimizer.showingPrompt,
                    use: { console.useOptimization(edit: false) },
                    edit: editThenUseOptimization,
                    tryAgain: { console.retryOptimizePrompt() },
                    dismiss: { console.dismissOptimization() })
            }
        }
        #endif
        // No gutter, surface or vertical padding of its own: the enclosing `ComposerBand` owns all
        // three for every member of the stack, so this can't drift away from the bars above it.
        //
        // A focused field editor consumes ⌘V before any SwiftUI .onPasteCommand fires, so intercept
        // the keystroke here: when the composer is focused and the clipboard holds files or an
        // image, attach them and swallow the paste; anything else falls through to normal text paste.
        .onAppear {
            #if os(macOS)
            // A field just inserted is not in the window yet, and a focus set now is dropped (⌘N
            // from a session opened a draft whose box never took the caret): ask on the next turn.
            if autoFocus { DispatchQueue.main.async { requestFocus() } }
            guard pasteMonitor == nil else { return }
            // The box alone, not this view: a closure over `self` holds its focus and state storage.
            let pasteState = pasteState
            pasteMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
                guard pasteState.focused,
                      event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
                      event.charactersIgnoringModifiers?.lowercased() == "v"
                else { return event }
                let files = NSPasteboard.general.orbitPastedFiles()
                if !files.isEmpty, let attachFiles = pasteState.attachFiles {
                    attachFiles(files)
                    return nil
                }
                guard let attach = pasteState.attach,
                      NSPasteboard.general.canReadObject(forClasses: [NSImage.self], options: nil),
                      let image = NSImage(pasteboard: NSPasteboard.general),
                      let png = image.orbitPNGData()
                else { return event }
                attach(png)
                return nil
            }
            #else
            if autoFocus { requestFocus() }
            #endif
        }
        .onChange(of: autoFocus) { _, now in
            if now { requestFocus() }
        }
        // A first message picked on the welcome card (`ConsoleModel.fillFromWelcome`).
        .onChange(of: console.focusRequests) { _, _ in requestFocus() }
        // The app-level session list refreshes from control-plane activity and carries capability
        // changes (including runner heartbeat recovery). Feed that newer snapshot into the open
        // console; a direct send still re-fetches immediately before a terminal /resume.
        .onChange(of: app.session(id: console.sessionID), initial: true) { _, session in
            console.adoptServerSnapshot(session)
        }
        #if os(macOS)
        .onDisappear {
            if let monitor = pasteMonitor { NSEvent.removeMonitor(monitor); pasteMonitor = nil }
        }
        .onChange(of: inputFocused, initial: true) { _, focused in pasteState.focused = focused }
        // Rebind the attach action to the *current* console — it swaps under this view on a session
        // switch; `initial` seeds it on first appearance.
        .onChange(of: console.sessionID, initial: true) { _, _ in
            console.resetComposerHistoryNavigation()
            // Weakly, and the console alone: capturing `self` made the box and this view's state
            // storage hold each other, and `leaks` found the pair alive after the composer closed.
            let console = console
            let app = app
            pasteState.attach = { [weak console] png in
                Task { @MainActor in await console?.attachPastedImage(pngData: png) }
            }
            pasteState.attachFiles = { [weak console, weak app] urls in
                Task { @MainActor in
                    await console?.attachPastedFiles(urls, toDrive: Self.driveUpload(app?.drive))
                }
            }
            mentionDismissed = nil
        }
        #else
        .onChange(of: console.sessionID) { _, _ in
            mentionDismissed = nil
            mentionComposingIME = false
        }
        #endif
    }

    // The growing multiline input. iOS uses a UITextView-backed editor (`GrowingTextEditor`) because
    // SwiftUI's `TextField(axis: .vertical)` grows only intermittently as text soft-wraps — the box
    // stays a line tall while wrapped (most visibly CJK) text spills. macOS keeps the native vertical
    // TextField: its AppKit backing grows reliably and carries the hardware-keyboard slash navigation.
    @ViewBuilder
    private var inputField: some View {
        #if os(iOS)
        GrowingTextEditor(text: $console.composerText, placeholder: placeholder,
                          maxLines: 6, isEditing: $console.composerEditing.animation(Self.editingChange),
                          refs: console.composerRefs,
                          pendingCaretUTF16: console.composerPendingCaretUTF16,
                          onConsumePendingCaret: { console.composerPendingCaretUTF16 = nil },
                          onCaretChange: { caret, composing in
                              if console.composerCaretUTF16 != caret {
                                  console.composerCaretUTF16 = caret
                              }
                              if mentionComposingIME != composing {
                                  mentionComposingIME = composing
                              }
                          },
                          onPasteText: { pasted in
                              if let host = app.baseURL?.absoluteString {
                                  console.chipPastedURL(pasted, host: host)
                              }
                          },
                          suggestion: offeredSuggestion, useSuggestion: useSuggestionByTouch, l10n: l10n)
            .frame(maxWidth: .infinity)
        #else
        TextField(placeholder, text: $console.composerText,
                  prompt: Text(boxFocused ? placeholder : "").foregroundStyle(OrbitTokens.Palette.composerPlaceholder),
                  axis: .vertical)
            .textFieldStyle(.plain)
            .font(.orbitComposer)
            .lineLimit(1...6)
            // Fill the card's width: the text runs across the whole card, above the toolbar.
            .frame(maxWidth: .infinity, alignment: .leading)
            .focused($inputFocused)
            .onSubmit { onReturn() }
            .background(MacCardKeyComposerGuard(
                holds: console.canSend || console.replyContext != nil || !console.pendingAttachments.isEmpty))
            .onKeyPress(.upArrow) { showMention ? moveMention(-1) : moveSlash(-1) }
            .onKeyPress(.downArrow) { showMention ? moveMention(1) : moveSlash(1) }
            .onMacComposerHistoryArrow(
                isFocused: { inputFocused },
                isSuppressed: { showSlash || showMention },
                onStep: { direction, caret in
                    console.stepComposerHistory(direction, caret: caret)
                }
            )
            // Tab takes the offered suggestion, as on the web; with none on offer it moves focus as
            // it always has. The box is empty whenever one is offered, so no `/` menu is open.
            .onKeyPress(keys: [.tab]) { press in
                guard press.modifiers.isEmpty else { return .ignored }
                if pickHighlightedMention() { return .handled }
                // Tab is the optimizer's key in the box: Use on its card, Optimize on a draft it
                // can take, and a no-op while a press is out so a second Tab keeps focus in the
                // box for Use once the card arrives. On a spent draft, Tab moves focus.
                if console.promptOptimizer.suggestion != nil, !showSlash {
                    console.useOptimization(edit: false)
                    return .handled
                }
                if console.promptOptimizer.isOptimizing, !showSlash {
                    return .handled
                }
                if !showSlash,
                   console.promptOptimizer.tabOptimizes(on: PromptOptimizer.isOn(app.user), text: console.composerText) {
                    console.optimizePrompt()
                    return .handled
                }
                guard offeredSuggestion != nil else { return .ignored }
                acceptSuggestion()
                return .handled
            }
            .onKeyPress(.escape) {
                // Esc dismisses the optimizer's card (or its failure line); the draft is kept.
                if console.promptOptimizer.suggestion != nil || console.promptOptimizer.failed {
                    console.dismissOptimization()
                    return .handled
                }
                if showSlash {
                    slashDismissed = console.slashToken
                    return .handled
                }
                if showMention {
                    mentionDismissed = mentionToken
                    return .handled
                }
                // No slash menu open: blur the field and hand ↑/↓ back to the session list, so the
                // user can keep switching sessions from the keyboard without clicking the list first.
                inputFocused = false
                app.focusSessionList()
                return .handled
            }
        #endif
    }

    // MARK: the toolbar (web parity: `.composer-toolbar`)

    /// The composer card's radius: the toolbar's two round ends are 32pt controls 8pt in from the
    /// card's edges, so their centres sit 24pt from both — on the corner radius's own centre.
    private static let cardRadius: CGFloat = 24

    /// The card's foot: `+` and the permission mode on the left; the model control, the two usage
    /// gauges and Send on the right. Everything on it keeps its natural width except the model's
    /// name, which is the one thing that gives way when a phone runs out of room.
    private var toolbar: some View {
        HStack(spacing: 8) {
            addMenu
            if bare {
                Spacer(minLength: 8)
            } else {
                fullControls
            }
            sendControls
        }
        #if os(macOS)
        // Composer toolbar controls show keyboard focus as a subtle hover tint instead of the
        // system accent-blue ring, keeping rounded controls like `+` free of a blue edge.
        .focusEffectDisabled()
        // Web parity (`.composer-toolbar` `padding: 4px 13.43px 7px` + 1px border): places `+`'s
        // left ink edge on the 24pt corner stop aligned with the text, and mirrors Send on the right.
        .padding(.horizontal, 14.5)
        .padding(.top, 4)
        .padding(.bottom, 8)
        #else
        .padding(.horizontal, 8)
        .padding(.top, 6)
        // 5, not 8: the row sits 3pt lower so the 32pt Send disc does not leave it floating (owner, 12-17).
        .padding(.bottom, 5)
        #endif
        // The toolbar's words are tappable controls, not metadata — list-subtitle size on iOS (15pt)
        // for comfortable targets; macOS keeps the dense web-parity caption.
        .font(.orbitListSubtitle)
    }

    /// Everything between `+` and Send: the mode, the model, the account, the gauges and Optimize.
    @ViewBuilder
    private var fullControls: some View {
        modeMenu
        if let machinePicker { machinePicker }
        // Lowest priority, so it is the first thing to give way when the row is full: an
        // HStack offers every child an equal share of what is left, and a Spacer at the
        // default priority took one of those shares while the labels beside it truncated.
        // With room to spare it still takes everything left over.
        Spacer(minLength: 8).layoutPriority(-1)
        // No model to show where a first session cannot start yet: the managed default workspace
        // before its runner was ever ready (`ConsoleModel.managed`), as on the web.
        modelMenu
        // A session on an account pool spends one of its accounts at a time: name that account
        // beside the quota, which is that account's own (web parity — the pool's name is the
        // model control's provider row, and says nothing about whose quota this is). Beside
        // the gauge rather than inside the model control's menu: the two read as one pair.
        if let pool = console.currentPool, let account = console.poolAccount {
            let help = ProviderPools.accountHelp(pool: pool, account: account)
            Text(account.member.label)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .frame(maxWidth: 140)
                .help(help)
                .accessibilityLabel(help)
        }
        // Which of the runner's Codex or Claude accounts this quota is, named in the gauge's
        // detail rather than beside it, where a phone's footer has no room for an email (web
        // parity).
        let plan = console.planUsage.map { usage in
            FooterPlanUsage(usage: usage, model: console.modelID,
                            account: (console.accountLabel ?? console.poolAccountLabel).map {
                                PlanUsageAccount(label: $0, note: console.accountNote)
                            }, resetConsole: console,
                            onSignIn: {
                                if let rid = console.runnerID { app.route(to: .runner(rid)) }
                            })
        }
        let showsContext = !((console.engine == "opencode" || console.engine == "pi") && console.modelID.isEmpty)
        if let plan {
            // On a phone the context gauge carries this bar in its own button (below).
            PlanUsageIndicator(plan: plan, foldsIntoContext: showsContext)
        }
        // Context stays visible even before the first turn reports tokens — a New Session
        // reads 0%. Rightmost gauge, next to Send.
        if showsContext {
            ContextWindowIndicator(tokens: console.state.contextTokens ?? 0,
                                   reportedWindow: console.state.contextWindow,
                                   model: console.modelID, provider: console.provider,
                                   modelCatalog: console.modelCatalog,
                                   configured: console.configuredProviders,
                                   unavailable: console.engine == CursorRuntime.engine
                                       ? CursorRuntime.Words(l10n).contextUnavailable : nil,
                                   modelLine: console.engine == CursorRuntime.engine ? cursorModelLine : nil,
                                   actions: contextActions, plan: plan)
            #if os(macOS)
            // The Mac gauge carries the web's own 6pt chip padding, so the toolbar's 8pt
            // spacing would leave it 4pt further from Send than the web's 4px gap.
            .padding(.trailing, -4)
            // The web's model chip keeps 8px of its own padding after the effort, then the 4px
            // gap and the gauge's 6: 18pt from "Default" to the ring. The Mac's chip draws no
            // padding, so the toolbar's 8 and the gauge's 6 left 13; the 5 it lacks go here.
            .padding(.leading, 5)
            #endif
        }
        // Frame 2: ✦ Optimize beside Send once there is a draft; frame 3: busy, it cancels.
        if showsOptimize {
            PromptOptimizeButton(busy: console.promptOptimizer.isOptimizing) { console.optimizePrompt() }
                #if os(macOS)
                .keyboardShortcut("o", modifiers: [.command, .shift])
                #endif
                // Below the model control's 1: the model is offered its room first, so on a full
                // phone footer Optimize folds to ✦ before the model gives up its effort or name.
                .layoutPriority(0.5)
        }
    }

    /// What the context panel offers this session (boards 01 and 03): Compact where the engine has
    /// it, Start a new coordinator on the project's current, open coordinator. A draft offers neither.
    private var contextActions: ContextActions {
        guard !console.isDraft, let session = app.session(id: console.sessionID) else { return ContextActions() }
        let running = session.isGenerating || console.state.status == .running
        let projectID = session.projectId
        let offersNewCoordinator = CoordinatorContextActions.offersNewCoordinator(session)
        return ContextActions(
            offersCompact: CoordinatorContextActions.offersCompact(slashItems: console.composerSlashItems,
                                                                   engine: console.engine),
            compactEnabled: CoordinatorContextActions.compactEnabled(running: running,
                                                                     handoff: session.coordinatorHandoff),
            offersNewCoordinator: offersNewCoordinator,
            running: running,
            projectTitle: session.projectTitle ?? l10n.t(OrbitL10n.Sessions.approvalBlockerTheProject),
            successorEngines: offersNewCoordinator ? SessionProviderChoices.engines(sources: console.choiceSources) : [],
            compact: { Task { await console.compactConversation() } },
            pendingWaits: {
                guard let projectID else { return [] }
                return await console.coordinatorPendingWaits(projectID: projectID)
            },
            handOver: { successor in
                guard let projectID else { return }
                Task { await console.coordinatorHandoff(projectID: projectID, .start, successor: successor) }
            })
    }

    /// Send's mark: a 32pt disc with a white arrow, grey until there is something to send. On the Mac the web's
    /// (`.composer-send`, `--border` then the brand); on iOS the card board's (docs/mocks/composer-card-ios.html,
    /// systemGray4 then the tint; board docs/mocks/composer-send-size B), not the ~28pt arrow.up.circle.fill symbol.
    @ViewBuilder private var sendGlyph: some View {
        #if os(macOS)
        Image(systemName: "arrow.up")
            .font(.orbitSendGlyph)
            .foregroundStyle(.white)
            .frame(width: 32, height: 32)
            .background(Circle().fill(console.canSend ? OrbitTokens.Palette.brand : OrbitTokens.Palette.border))
        #else
        Image(systemName: "arrow.up")
            .font(.orbitSendGlyph)
            .foregroundStyle(.white)
            .frame(width: 32, height: 32)
            .background(Circle().fill(console.canSend ? Color.accentColor : Color(uiColor: .systemGray4)))
        #endif
    }

    /// Stop's mark — what Send turns into while a turn runs: the same 32pt disc as Send with a white
    /// rounded square (web `.composer-send` with `StopSquareIcon`), in the brand on the Mac, the tint on iOS.
    @ViewBuilder private var stopGlyph: some View {
        #if os(macOS)
        RoundedRectangle(cornerRadius: 2.4, style: .continuous)
            .fill(.white)
            .frame(width: 10, height: 10)
            .frame(width: 32, height: 32)
            .background(Circle().fill(OrbitTokens.Palette.brand))
        #else
        RoundedRectangle(cornerRadius: 2.4, style: .continuous)
            .fill(.white)
            .frame(width: 10, height: 10)
            .frame(width: 32, height: 32)
            .background(Circle().fill(Color.accentColor))
        #endif
    }

    /// Send, or Stop while a turn runs — the toolbar's right end, a 32pt disc whose centre sits on the
    /// card's corner centre. On iOS its tap area reaches 44pt around that disc without moving it.
    @ViewBuilder
    private var sendControls: some View {
        // One primary button that morphs between Send and Stop, mirroring the web composer
        // (`showStop`): while a turn is generating — or the session still has work it left
        // running — and there's nothing staged to send, it's a Stop (interrupt); the moment the
        // user types a follow-up it becomes Send again so the message can queue mid-turn. The
        // check reads the session's AUTHORITATIVE record (the live control-plane row the nav-bar
        // title and status glyph use), not the stream-derived `console.state.status` — that never
        // reaches `.running` on a cold open of an already-running session, so the stop affordance
        // used to never appear.
        if showsInterrupt {
            Button { Task { await console.interrupt() } } label: {
                stopGlyph
                    .frame(width: 32, height: 32)
                    #if os(macOS)
                    .overlay {
                        if toolbarFocus == .stop {
                            Circle().stroke(OrbitTokens.Palette.bgHover, lineWidth: 3)
                        }
                    }
                    #else
                    .frame(width: 44, height: 44)
                    #endif
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            #if os(macOS)
            .focused($toolbarFocus, equals: .stop)
            #else
            .padding(-6)   // a 44pt target that lays out at the disc's 32pt, so the row does not move
            #endif
            .help(l10n.t(OrbitL10n.Sessions.composerStopTurn))
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerStop))
        } else {
            // With something typed while a turn generates, Send steers — the message joins
            // the turn that is running. "Stop this and do THIS instead" is the other intent
            // people have at that moment and cannot be expressed by typing, so on the desktop
            // it gets its own control, beside Send rather than instead of it (web parity).
            //
            // Not on iOS: a phone composer has room for exactly one primary action, and two
            // same-weight circles with no hover tooltip to tell them apart read as a duplicate
            // Send. There, Send is the only button while a turn runs — and its meaning is
            // steer/queue into THAT turn, not stop it; Stop stays the empty-draft morph
            // (`showsInterrupt`).
            #if os(macOS)
            if ComposerLogic.offersInterruptAndSend(
                session: app.session(id: console.sessionID),
                stream: console.state.status,
                canSend: console.canSend,
                ordinaryDraft: !ComposerLogic.parseShell(console.composerText).shell
                    && !(ComposerHostCommand.commandName(in: console.composerText).map { ComposerHostCommand.isLocal($0) } ?? false),
                replying: console.replyContext != nil,
                busy: console.sending) {
                Button { Task { await console.interruptAndSend() } } label: {
                    RoundedRectangle(cornerRadius: 2.4, style: .continuous)
                        .fill(OrbitTokens.Palette.text2)
                        .frame(width: 10, height: 10)
                        .frame(width: 32, height: 32)
                        .background(
                            Circle().fill(toolbarFocus == .interruptAndSend ? OrbitTokens.Palette.bgHover : Color.clear)
                        )
                        .overlay(Circle().strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .focused($toolbarFocus, equals: .interruptAndSend)
                .help(l10n.t(OrbitL10n.Sessions.composerStopAndSendHelp))
                .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerStopAndSend))
            }
            #endif
            Button {
                // Capture the authoritative status at tap time so a mid-turn send is labeled
                // "Queued" (the Stop button reads the same source) — see ComposerLogic.willQueue.
                let status = app.session(id: console.sessionID)?.effectiveRunStatus
                Task { await console.send(authoritative: status) }
            } label: {
                // A send that arrives while an attachment is still uploading waits for the
                // bytes (ConsoleModel.send) rather than dropping it. Spin in place — same
                // footprint, so nothing reflows — so that wait doesn't read as a dead tap.
                #if os(macOS)
                // The web's loading Send (`.composer-send` with `loading`): the grey disc, the
                // arrow swapped for LoadingOutlined's white arc, the whole button at 65%.
                if console.sending || console.waitingForUploads {
                    SpinnerGlyph(color: .white, size: 14)
                        .frame(width: 32, height: 32)
                        .background(Circle().fill(OrbitTokens.Palette.border))
                        .opacity(0.65)
                        .contentShape(Rectangle())
                } else {
                    sendGlyph
                        .frame(width: 32, height: 32)
                        .overlay {
                            if toolbarFocus == .send {
                                Circle().stroke(OrbitTokens.Palette.bgHover, lineWidth: 3)
                            }
                        }
                        .contentShape(Rectangle())
                }
                #else
                sendGlyph
                    .opacity(console.waitingForUploads ? 0 : 1)
                    .overlay {
                        if console.waitingForUploads { ProgressView().controlSize(.small) }
                    }
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                #endif
            }
            .buttonStyle(.plain)
            #if os(macOS)
            .focused($toolbarFocus, equals: .send)
            #else
            // A 44pt target (HIG minimum) that lays out at the disc's 32pt, so nothing in the row moves; Send is
            // the toolbar's last view, so it is hit-tested above ✦ Optimize where the two meet.
            .padding(-6)
            #endif
            .disabled(!console.canSend)
            // Held on a phone, right-clicked on a Mac: the other way to send it while a turn runs —
            // queued for the next turn instead of into this one (decided 2026-10-16,
            // docs/mocks/steer-tray). The web's ⌥Enter; here ⌥Return is the system's line break.
            .contextMenu {
                if queueOffered {
                    Button {
                        let status = app.session(id: console.sessionID)?.effectiveRunStatus
                        Task { await console.send(authoritative: status, queueForNextTurn: true) }
                    } label: {
                        Label(l10n.t(OrbitL10n.Sessions.trayQueueForNextTurn),
                              systemImage: "text.line.last.and.arrowtriangle.forward")
                    }
                }
            }
            .help(console.noModelsKey.map { KeyNoModels.sendHint($0.label, l10n: l10n) }
                  ?? l10n.t(queueOffered ? OrbitL10n.Sessions.composerSendTipMac : OrbitL10n.Sessions.composerSend))
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerSend))
        }
    }

    /// Whether Send can also queue the message for the next turn: a turn is running on an engine that
    /// would otherwise send it into that turn, and an ordinary message is typed (a `!cmd` always waits).
    private var queueOffered: Bool {
        (app.session(id: console.sessionID)?.effectiveRunStatus ?? console.state.status) == .running
            && SteerDelivery.runtimeTakesMidTurnSteer(console.engine)
            && console.canSend && console.replyContext == nil
            && !ComposerLogic.parseShell(console.composerText).shell
    }

    /// The permission mode, on the toolbar's left where the web composer has it. It outranks the
    /// model control for room (`layoutPriority(2)` over the chrome's 1), so a long model name is
    /// what truncates — never the mode, which says how much the agent may do on its own.
    ///
    /// The capsule is the mode the engine runs in (`ModeCapsule`, board docs/mocks/permission-mode-actual A1): a switch
    /// under way reads "Default → Auto" with a spinner, a gap that lasts "• Default", both in amber; the menu's head says
    /// why, its lead bold amber, and the menu's ✓ stays on the intent. iOS draws the board's menu in a popover — a system
    /// menu can neither colour its head nor hold a check column beside subtitles; macOS keeps its own menu.
    private var modeMenu: some View {
        #if os(macOS)
        MacComposerModeMenuView(console: console)
        #else
        _ = modeTick   // read so the capsule is drawn again when a switch under way stops counting as one
        let capsule = console.modeCapsule()
        let reason = capsule.reason.map { words.reason($0, facts: console.modeFacts).text }
        return Button { showModeMenu = true } label: { modeCapsuleLabel(capsule) }
            .buttonStyle(.plain)
            .keepsKeyboardOpen()
            .popover(isPresented: $showModeMenu, arrowEdge: .bottom) {
                modeMenuPopover(capsule).presentationCompactAdaptation(.popover)
            }
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.pickerModeAria, ["mode": .text(words.label(capsule))]))
            .accessibilityHint(reason ?? "")
            .layoutPriority(2)
            .task(id: capsule.switchingUntil) {
                guard let until = capsule.switchingUntil else { return }
                try? await Task.sleep(for: .seconds(max(0, until.timeIntervalSinceNow) + 0.1))
                modeTick &+= 1
            }
        #endif
    }

    #if os(iOS)
    /// The capsule: the spinner of a switch under way or the amber dot of a gap that lasts, then the mode's word.
    private func modeCapsuleLabel(_ capsule: ModeCapsule) -> some View {
        HStack(spacing: 5) {
            switch capsule.gap {
            case .switching:
                ProgressView()
                    .controlSize(.mini)
                    .tint(PermissionModeLineView.gapAmber)
                    .accessibilityHidden(true)
            case .lasting:
                Circle()
                    .fill(PermissionModeLineView.gapAmber)
                    .frame(width: 6, height: 6)
                    .accessibilityHidden(true)
            case .none:
                EmptyView()
            }
            menuLabel(words.label(capsule), highlighted: capsule.gap != .none)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 4)
        .background(showModeMenu ? Color(.tertiarySystemFill) : Color.clear,
                    in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .contentShape(Rectangle())
    }
    #endif

    #if os(iOS)
    /// The board's iPhone mode menu: the reason for a gap at its head, its lead bold amber; then every mode in the
    /// board's order, the intent ticked in a column of its own and a row's note under its name.
    private func modeMenuPopover(_ capsule: ModeCapsule) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let reason = capsule.reason.map({ words.reason($0, facts: console.modeFacts) }) {
                Text("\(Text(reason.lead).fontWeight(.semibold).foregroundStyle(PermissionModeLineView.gapAmber)) \(reason.rest)")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                Divider()
            }
            ForEach(Array(permissionModeMenuItems.enumerated()), id: \.element) { index, mode in
                if index > 0 { Divider().padding(.leading, 16) }
                modeMenuRow(mode)
            }
        }
        .frame(width: 286)
    }

    private func modeMenuRow(_ mode: PermissionMode) -> some View {
        let enabled = modeRunnable(mode) && !console.permissionModeUpdating
        let note = permissionModeNote(mode, console: console, l10n: l10n)
        return Button {
            showModeMenu = false
            Task { await console.selectPermissionMode(mode) }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "checkmark")
                    .font(.body.weight(.semibold))
                    .opacity(mode == console.permissionMode ? 1 : 0)
                    .frame(width: 16)
                    .accessibilityHidden(mode != console.permissionMode)
                VStack(alignment: .leading, spacing: 1) {
                    Text(words.mode(mode))
                    if let note {
                        Text(note)
                            .font(.footnote)
                            .foregroundStyle(enabled ? Color.secondary : Color(.tertiaryLabel))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 0)
            }
            .foregroundStyle(enabled ? Color.primary : Color(.tertiaryLabel))
            .padding(.horizontal, 16)
            .padding(.vertical, 11)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .accessibilityAddTraits(mode == console.permissionMode ? .isSelected : [])
    }
    #endif

    /// The session's Cursor CLI model read against the runner's catalogue, Auto aside: the model, its row
    /// and the settings its value names (`CursorRuntime.pick`).
    private var cursorPick: CursorRuntime.Pick? {
        guard console.engine == CursorRuntime.engine, !cursorAuto else { return nil }
        return CursorRuntime.pick(console.modelID, catalog: console.modelCatalog)
    }

    /// Cursor CLI's Context and Speed (board iOS 5 ②, web `cursorSettingRows`): settings of the model in the
    /// runner's catalogue, carried in the session's model value — `claude-opus-5-5[context=1m,fast=true]`,
    /// shared `cursorModels.ts` — while its effort stays in the effort field. Only the settings the model
    /// takes.
    @ViewBuilder private func cursorSettingMenus(_ pick: CursorRuntime.Pick) -> some View {
        ForEach(CursorRuntime.settingRows(pick, l10n: l10n), id: \.id) { row in
            Menu {
                ForEach(row.values, id: \.value) { option in
                    Button { pickCursorSetting(row.id, option.value, pick: pick) } label: {
                        menuItemLabel(option.label ?? option.value, selected: option.value == row.value)
                    }
                }
            } label: {
                menuSubmenuLabel(row.title, value: row.label)
            }
        }
    }

    /// A Cursor CLI model's setting picked: the session's model value carries it — one back at the model's
    /// own default is taken out of it — applied as a model pick is.
    private func pickCursorSetting(_ id: String, _ value: String, pick: CursorRuntime.Pick) {
        var settings: [String: String?] = pick.parameters.mapValues { Optional($0) }
        settings[id] = value
        let model = CursorRuntime.encodeModel(pick.model, settings, row: pick.row)
        console.selectModel(model)
        Task { await console.applyConfig(model: model) }
    }

    /// The model a Cursor CLI session runs as the chip says it — "Auto", "Claude Opus 5.5 High · 1M · Fast" —
    /// for the context sheet's Model row (board iOS 5 ④), never the bracketed value.
    private var cursorModelLine: String {
        chipEffortLabel.isEmpty ? modelDisplayName : "\(modelDisplayName) \(chipEffortLabel)"
    }

    /// The chip's words for a Cursor CLI model's settings — "1M", "Fast" — after its effort.
    private var cursorChipSettings: [String] {
        CursorRuntime.chipSettings(CursorRuntime.settingRows(cursorPick, l10n: l10n))
    }

    /// Cursor CLI on Auto — its catalogue's `default`, or no model named at all, which runs as Auto: it
    /// takes no parameters (contract §10), so the menu has no Effort to offer and the chip none to name.
    private var cursorAuto: Bool {
        console.engine == CursorRuntime.engine && CursorRuntime.isAuto(console.modelID)
    }

    /// The model menu's title: the engine this session runs on — its own, recorded when it started and
    /// never changed, so no pick below can move it (board iOS 5 ③); a draft's is the one the hero
    /// picked (`SessionProviderChoices.engineTitle`, web `engineTitleFor`).
    private var engineTitleLabel: String {
        SessionProviderChoices.engineTitle(console.engine)
    }

    /// What the Provider row says the session is on: an engine's own sign-in by the account in use —
    /// Automatic while Orbit picks it — OpenCode's own configuration as its own sign-in, anything else by
    /// its own name; and what became of the session's key when its engine no longer lists it.
    private var providerValue: String {
        if let gone = console.keyGone { return words.word(gone.status) }
        return words.providerValue(
            console.providerSwitchChoices.first { $0.slug == console.provider }, provider: console.provider,
            automatic: console.accountRowsOffered && console.sessionAutomatic, accountLabel: console.accountLabel)
    }

    /// Whether the model menu has a Provider row: when there is somewhere to go — another credential the
    /// session's engine runs (a key, a pool, its own sign-in) or another of the runner's accounts. A lone
    /// sign-in is left out rather than shown inert; a lone key is named, since nothing else here says which
    /// key the session spends (DeepSeek Harness has no sign-in, so one DeepSeek key is all it lists). Web
    /// parity: `providerRowShown`.
    private var providerRowShown: Bool {
        guard !console.isDriveDraft else { return false }
        let choices = console.providerSwitchChoices
        return choices.count > 1 || console.accountRowsOffered || choices.first?.kind == .key || choices.first?.kind == .orbit
    }

    /// Provider, model and effort are one control, written the way the reference composer writes
    /// "model · effort": "Opus 5.5 Max" (web parity: `.composer-model-chip` and `modelMenuItems`).
    /// The menu lists the current provider's models, and puts the rarer choices — the provider and
    /// the effort — one level down, each captioned with its current value. A change on a live
    /// session is pushed immediately in the item's action (applyConfig → PATCH /config); doing it
    /// there instead of via .onChange means a server config sync writing these values back doesn't
    /// echo a redundant PATCH. `.menuOrder(.fixed)` keeps it reading top to bottom the way the web
    /// menu does, whichever way the system opens it.
    private var modelMenu: some View {
        #if os(macOS)
        OrbitMenu(side: .top, align: .trailing, minWidth: 230, maxWidth: 340) {
            OrbitMenuSection(
                engineTitleLabel,
                headerImage: ProviderMenuIcon.engineTitleImage(engine: console.engine, label: engineTitleLabel)
            ) {
                if let route = smartRoute {
                    let noteText = [route.reasons.first, l10n.t(OrbitL10n.Sessions.pickerSmartNote)]
                        .compactMap { $0 }
                        .joined(separator: " ")
                    OrbitMenuAction(
                        "✦ " + l10n.t(OrbitL10n.Sessions.pickerSmartTier, ["level": .text(route.level ?? "")]),
                        subtitle: noteText,
                        disabled: true
                    ) {}
                }
            }
            if providerRowShown {
                OrbitMenuSection {
                    OrbitMenuSubmenu(
                        l10n.t(OrbitL10n.Sessions.pickerProvider),
                        trailing: .text(providerValue, tone: console.keyGone != nil ? .warning : .quiet),
                        maxWidth: 340,
                        wrapLabels: true
                    ) {
                        macProviderSubmenuNodes()
                    }
                }
            }
            OrbitMenuSection {
                // A key with no model lists none to pick (docs/mocks/provider-key-no-models ④): a line saying
                // so, and the way to add one.
                if console.noModelsKey != nil {
                    OrbitMenuAction(KeyNoModels.menuNote(l10n), disabled: true) {}
                    OrbitMenuAction(KeyNoModels.menuAddModel(l10n)) { addModel() }
                } else {
                    for m in modelMenuItems {
                        OrbitMenuAction(
                            words.model(m.name),
                            disabled: !console.providerCapabilitiesResolved,
                            selected: m.id == menuModelID
                        ) {
                            let nextEffort = AgentDefaults.normalizedEffort(
                                console.effort, for: console.engine, provider: console.provider, model: m.id,
                                catalog: console.modelCatalog, configured: console.configuredProviders)
                            let resetEffort = nextEffort != console.effort
                            console.selectModel(m.id)
                            if resetEffort { console.effort = nextEffort }
                            Task {
                                await console.applyConfig(
                                    model: m.id,
                                    effort: resetEffort ? nextEffort.rawValue : nil)
                            }
                        }
                    }
                }
            }
            OrbitMenuSection {
                if cursorAuto {
                    OrbitMenuAction(CursorRuntime.Words(l10n).autoNote, disabled: true) {}
                } else {
                    OrbitMenuSubmenu(l10n.t(OrbitL10n.Sessions.pickerEffort),
                                     trailing: .text(words.effort(console.effort))) {
                        for e in effortMenuItems {
                            OrbitMenuAction(words.effort(e), selected: e == console.effort) {
                                console.selectEffort(e)
                                Task { await console.applyConfig(effort: e.rawValue) }
                                app.rememberDefaultEffort(e.rawValue)
                            }
                        }
                    }
                    if let pick = cursorPick {
                        for row in CursorRuntime.settingRows(pick, l10n: l10n) {
                            OrbitMenuSubmenu(row.title, trailing: .text(row.label)) {
                                for option in row.values {
                                    OrbitMenuAction(option.label ?? option.value, selected: option.value == row.value) {
                                        pickCursorSetting(row.id, option.value, pick: pick)
                                    }
                                }
                            }
                        }
                    }
                }
                if fastModeUsable {
                    OrbitMenuSubmenu(l10n.t(OrbitL10n.Sessions.pickerSpeed), trailing: .text(speedName(console.fastMode))) {
                        for on in [false, true] {
                            OrbitMenuAction(speedName(on), selected: on == console.fastMode) {
                                console.fastMode = on
                                Task { await console.applyConfig(fastMode: on) }
                            }
                        }
                    }
                }
            }
            if smartRoute != nil, let taskID = console.taskID {
                OrbitMenuSection {
                    OrbitMenuAction(l10n.t(OrbitL10n.Sessions.pickerOpenTask), systemImage: "arrow.up.right") {
                        app.openFromConversation(.task(taskID), overConsole: opensPagesOverConsole,
                                                 overPage: opensTasksOverPage)
                    }
                }
            }
        } label: { _ in
            modelChipLabel
        }
        .focused($toolbarFocus, equals: .model)
        .padding(.horizontal, smartRoute != nil ? 6 : 0)
        .padding(.vertical, smartRoute != nil ? 2 : 0)
        .background {
            if smartRoute != nil {
                Capsule().fill(Color.accentColor.opacity(toolbarFocus == .model ? 0.18 : 0.12))
            } else if toolbarFocus == .model {
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(OrbitTokens.Palette.bgHover)
                    .padding(.horizontal, -6)
                    .padding(.vertical, -4)
            }
        }
        .accessibilityLabel(chipAccessibilityLabel)
        #else
        Menu {
            // The menu's own title: the engine this session runs on (web parity:
            // `.composer-engine-title`). A bare `Text` picks nothing, and the Section's own rule is
            // what the web draws as the title's border — `→ Codex` appears only while a held pick
            // will carry the next turn to another engine.
            Section {
                Text(engineTitleLabel)
                    .lineLimit(1)
            }
            // A task run on smart selection's pick opens on why it is this model, and on where to fix
            // the model for every run (model routing §9; web parity: the `smart-route` group).
            if let route = smartRoute {
                Section {
                    Text("✦ " + l10n.t(OrbitL10n.Sessions.pickerSmartTier, ["level": .text(route.level ?? "")]))
                    if let reason = route.reasons.first {
                        Text(reason)
                    }
                    // An iOS menu item ends at its third line: the note's two sentences are two items.
                    ForEach(ComposerWords.sentences(l10n.t(OrbitL10n.Sessions.pickerSmartNote)), id: \.self) {
                        Text($0)
                    }
                }
                Divider()
            }
            // Grouped by where a credential comes from (board iOS 4 ④): the runner's own sign-in, the
            // account pools, the keys — only what the session's engine runs.
            if providerRowShown {
                Menu {
                    providerMenuItems
                } label: {
                    menuSubmenuLabel(l10n.t(OrbitL10n.Sessions.pickerProvider), value: providerValue)
                }
                Divider()
            }
            // A key with no model lists none to pick (docs/mocks/provider-key-no-models ④): a line saying so,
            // and the way to add one.
            if console.noModelsKey != nil {
                Section {
                    // An iOS menu item ends at its third line: the note's two sentences are two items.
                    ForEach(ComposerWords.sentences(KeyNoModels.menuNote(l10n)), id: \.self) { Text($0) }
                }
                Button(KeyNoModels.menuAddModel(l10n)) { addModel() }
            } else {
                ForEach(modelMenuItems) { m in
                    Button {
                        // An OpenCode variant is model-defined: a model switch can strip it. A model
                        // that declares its levels moves the effort onto them instead (web parity).
                        let nextEffort = AgentDefaults.normalizedEffort(
                            console.effort, for: console.engine, provider: console.provider, model: m.id,
                            catalog: console.modelCatalog, configured: console.configuredProviders)
                        let resetEffort = nextEffort != console.effort
                        console.selectModel(m.id)
                        // The pick is this session's alone: no account-wide model memory is written
                        // (docs/workspace-default-model-design.md).
                        if resetEffort { console.effort = nextEffort }
                        Task {
                            await console.applyConfig(
                                model: m.id,
                                effort: resetEffort ? nextEffort.rawValue : nil)
                        }
                    } label: {
                        menuItemLabel(words.model(m.name), selected: m.id == menuModelID)
                    }
                    // No model space until the provider identity resolves: the row shows the value it
                    // will run with, and cannot be switched yet.
                    .disabled(!console.providerCapabilitiesResolved)
                }
            }
            Divider()
            // Cursor CLI's Auto takes no parameters: a line on what it does instead of an Effort row.
            if cursorAuto {
                Section {
                    // An iOS menu item ends at its third line: the note's two sentences are two items.
                    ForEach(ComposerWords.clauses(CursorRuntime.Words(l10n).autoNote), id: \.self) { Text($0) }
                }
            } else {
                Menu {
                    ForEach(effortMenuItems) { e in
                        Button {
                            console.selectEffort(e)
                            Task { await console.applyConfig(effort: e.rawValue) }
                            // Remember this as the account default so the next new session (here or
                            // on web) starts at it — the cross-device port of web's localStorage write.
                            app.rememberDefaultEffort(e.rawValue)
                        } label: {
                            menuItemLabel(words.effort(e), selected: e == console.effort)
                        }
                    }
                } label: {
                    menuSubmenuLabel(l10n.t(OrbitL10n.Sessions.pickerEffort), value: words.effort(console.effort))
                }
                if let pick = cursorPick {
                    cursorSettingMenus(pick)
                }
            }
            // Fast mode, and only where there is one to offer: Claude's `/fast` and Codex's "Fast"
            // tier both exist on some models and not others, so a row drawn regardless would be a
            // control whose only outcome is being ignored — the server clamps it at dispatch either
            // way. A session that stored `true` and then moved to a model without a lane keeps the
            // stored value while the row is away, so going back to a model that has one restores
            // what was asked for rather than silently dropping it. Web parity: same gate, same two
            // rows (Standard / Fast), same `fastMode` field on the config.
            if fastModeUsable {
                Menu {
                    ForEach([false, true], id: \.self) { on in
                        Button {
                            console.fastMode = on
                            Task { await console.applyConfig(fastMode: on) }
                        } label: {
                            menuItemLabel(speedName(on), selected: on == console.fastMode)
                        }
                    }
                } label: {
                    menuSubmenuLabel(l10n.t(OrbitL10n.Sessions.pickerSpeed), value: speedName(console.fastMode))
                }
            }
            if smartRoute != nil, let taskID = console.taskID {
                Divider()
                Button(l10n.t(OrbitL10n.Sessions.pickerOpenTask)) {
                    app.openFromConversation(.task(taskID), overConsole: opensPagesOverConsole,
                                             overPage: opensTasksOverPage)
                }
            }
        } label: {
            modelChipLabel
        }
        .menuOrder(.fixed)
        .footerMenuChrome()
        .keepsKeyboardOpen()
        .accessibilityLabel(chipAccessibilityLabel)
        #endif
    }

    /// Speed's two values (web parity: Standard, Fast).
    private func speedName(_ fast: Bool) -> String {
        l10n.t(fast ? OrbitL10n.Sessions.pickerFast : OrbitL10n.Sessions.pickerStandard)
    }

    #if os(iOS)
    /// The Provider submenu's rows on iOS: in the model menu, and behind Use another provider under the
    /// composer on a key with no model.
    @ViewBuilder
    private var providerMenuItems: some View {
        let choices = console.providerSwitchChoices
        ForEach(SessionProviderChoices.menuGroups(choices, listed: console.providerListed,
                                                  runnerName: console.runnerName)) { group in
            Section(words.title(group, runnerName: console.runnerName)) {
                ForEach(group.choices) { choice in
                    if group.id == "session" {
                        sessionKeyItem(choice)
                    } else {
                        providerItems(choice)
                    }
                }
                // What a pool's row risks (`ProviderChoice.notice`), said once under the
                // pools (web parity).
                if group.id == "pools" {
                    ForEach(SessionProviderChoices.notices(group.choices), id: \.self) { notice in
                        ForEach(ComposerWords.sentences(words.word(notice)), id: \.self) { Text($0) }
                    }
                }
            }
        }
        // A Claude subscription token is the one key on Anthropic's protocol OpenCode does
        // not run, so its absence under OpenCode is said rather than left to be wondered
        // about (board iOS 4 ⑤).
        if let note = words.subscriptionOnlyNote(engine: console.engine, configured: console.configuredProviders) {
            Section {
                Text(note)
            }
        }
        // A Cursor CLI session that has talked: why its other accounts and keys are listed
        // but greyed (board iOS 6 ⑤, D5).
        if console.cursorMoveBlocked {
            Section {
                ForEach(ComposerWords.sentences(CursorRuntime.Words(l10n).moveBlockedNote), id: \.self) { Text($0) }
            }
        }
    }
    #endif

    /// Under the composer on a key with no model (docs/mocks/provider-key-no-models ③): why nothing starts on
    /// it, Add a model →, and Use another provider — the Provider menu's own rows, as a menu here since a
    /// menu can't be opened from a link. In the composer's stack, so on a phone it rides above the keyboard.
    private func noModelsNote(_ key: ConfiguredProvider) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("⚠ " + KeyNoModels.composerNote(key.label, l10n: l10n))
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 4) {
                Button(KeyNoModels.addModel(l10n)) { addModel() }
                    .buttonStyle(.plain)
                    .underline()
                if console.providerSwitchChoices.count > 1 || console.accountRowsOffered {
                    Text("·")
                    #if os(macOS)
                    OrbitMenu(side: .top, align: .leading, minWidth: 230, maxWidth: 340, wrapLabels: true) {
                        macProviderSubmenuNodes()
                    } label: { _ in
                        Text(KeyNoModels.useAnotherProvider(l10n)).underline()
                    }
                    #else
                    Menu {
                        providerMenuItems
                    } label: {
                        Text(KeyNoModels.useAnotherProvider(l10n)).underline()
                    }
                    .menuOrder(.fixed)
                    #endif
                }
            }
        }
        .font(.orbitMeta)
        #if os(macOS)
        .foregroundStyle(OrbitTokens.Palette.warning)
        #else
        .foregroundStyle(Color.orange)
        #endif
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("composer-no-models-note")
    }

    #if os(macOS)
    @OrbitMenuBuilder
    private func macProviderSubmenuNodes() -> [OrbitMenuNode] {
        let choices = console.providerSwitchChoices
        for group in SessionProviderChoices.menuGroups(choices, listed: console.providerListed,
                                                       runnerName: console.runnerName) {
            OrbitMenuSection(words.title(group, runnerName: console.runnerName)) {
                for choice in group.choices {
                    if group.id == "session" {
                        macSessionKeyNode(choice)
                    } else {
                        macProviderChoiceNodes(choice)
                    }
                }
                if group.id == "pools" {
                    for notice in SessionProviderChoices.notices(group.choices) {
                        OrbitMenuAction(words.word(notice), disabled: true) {}
                    }
                }
            }
        }
        if let note = words.subscriptionOnlyNote(engine: console.engine, configured: console.configuredProviders) {
            OrbitMenuSection {
                OrbitMenuAction(note, disabled: true) {}
            }
        }
        if console.cursorMoveBlocked {
            OrbitMenuSection {
                OrbitMenuAction(CursorRuntime.Words(l10n).moveBlockedNote, disabled: true) {}
            }
        }
    }

    private func macSessionKeyNode(_ choice: ProviderChoice) -> OrbitMenuNode {
        let gone = console.keyGone
        let trailing: OrbitMenuTrailing? = (gone?.rowStatus ?? choice.labelDetail).map {
            .text(words.word($0), tone: gone != nil ? .warning : .quiet)
        }
        return .action(OrbitMenuAction(
            words.name(choice),
            icon: .image(ProviderMenuIcon.tileImage(provider: choice.slug, brandKey: choice.brandKey, label: choice.label)),
            disabled: gone == .deleted,
            selected: gone == nil,
            trailing: trailing
        ) {
            if case .turnedOff(let id?) = gone { openURL(console.webKeyURL(id)) }
        })
    }

    @OrbitMenuBuilder
    private func macProviderChoiceNodes(_ choice: ProviderChoice) -> [OrbitMenuNode] {
        let blocked = choice.unavailable != nil && choice.slug != console.provider
        let here = choice.slug == console.accountEngine
        let elsewhere = here || blocked ? [] : console.accountChoices(for: choice.slug)
        let listsAccounts = (here && console.accountRowsOffered) || !elsewhere.isEmpty
        let fixable = blocked && choice.fixEngine != nil

        if listsAccounts {
            if here && console.accountRowsOffered {
                if console.automaticOffered(choice.slug) {
                    OrbitMenuAction(
                        l10n.t(OrbitL10n.Sessions.pickerAutomatic),
                        subtitle: console.sessionAutomatic ? nil : l10n.t(OrbitL10n.Sessions.pickerSoonestReset),
                        disabled: console.cursorMoveBlocked,
                        selected: console.sessionAutomatic
                    ) {
                        Task { await console.switchAccount(CodexAccounts.automaticID) }
                    }
                }
                for account in console.accountChoices {
                    let isSelected = !console.sessionAutomatic && account.id == console.account(for: choice.slug)
                    OrbitMenuAction(
                        words.word(account.label),
                        subtitle: account.unavailable.map(words.signInReason),
                        disabled: console.cursorMoveBlocked,
                        selected: isSelected,
                        trailing: account.unavailable == nil ? account.quota.map { .text(words.quota($0)) } : nil
                    ) {
                        if account.unavailable != nil {
                            if let rid = console.runnerID { app.route(to: .runner(rid)) }
                        } else {
                            Task { await console.switchAccount(account.id) }
                        }
                    }
                }
            } else if !elsewhere.isEmpty {
                if console.automaticOffered(choice.slug) {
                    OrbitMenuAction(
                        l10n.t(OrbitL10n.Sessions.pickerAutomatic),
                        subtitle: l10n.t(OrbitL10n.Sessions.pickerSoonestReset),
                        disabled: console.cursorMoveBlocked
                    ) {
                        Task { await console.selectProvider(choice.slug, account: CodexAccounts.automaticID) }
                    }
                }
                for account in elsewhere {
                    OrbitMenuAction(
                        words.word(account.label),
                        subtitle: account.unavailable.map(words.signInReason),
                        disabled: console.cursorMoveBlocked,
                        trailing: account.unavailable == nil ? account.quota.map { .text(words.quota($0)) } : nil
                    ) {
                        if account.unavailable != nil {
                            if let rid = console.runnerID { app.route(to: .runner(rid)) }
                        } else {
                            Task { await console.selectProvider(choice.slug, account: account.id) }
                        }
                    }
                }
            }
        } else {
            let selected = choice.slug == console.provider
            let fix = fixable && !choice.regionBlocked ? SessionProviderChoices.fixSuffix(choice.fixEngine) : ""
            let icon: OrbitMenuIcon? = (choice.kind == .pool || choice.kind == .key || choice.kind == .orbit)
                ? .image(ProviderMenuIcon.tileImage(provider: choice.slug, brandKey: choice.brandKey, label: choice.label))
                : nil
            // A key with no model is still a pick, saying so under its name (docs/mocks/provider-key-no-models ②).
            let noModels = !blocked && choice.noModels
            OrbitMenuAction(
                blocked ? words.name(choice, on: console.engine) : words.name(choice),
                subtitle: blocked ? words.reason(choice.unavailable ?? "", fix: fix)
                    : noModels ? "⚠ \(KeyNoModels.configured(l10n))" : nil,
                subtitleTone: noModels ? .warning : .quiet,
                icon: icon,
                disabled: (blocked && !fixable) || (console.cursorMoveBlocked && choice.slug != console.provider),
                selected: !blocked && selected,
                trailing: !blocked ? choice.labelDetail.map { .text(words.word($0)) } : nil
            ) {
                if fixable {
                    let engine = choice.fixEngine ?? ""
                    if let url = console.webFixURL(engine: engine) { openURL(url) }
                    else if let rid = console.runnerID { app.openRunnerEngine(rid, engine: engine) }
                } else if !blocked {
                    Task { await console.selectProvider(choice.slug) }
                }
            }
        }
    }
    #endif

    /// What the chip is called aloud — web parity, the chip's `aria-label`.
    private var chipAccessibilityLabel: String {
        let base = cursorAuto ? l10n.t(OrbitL10n.Sessions.pickerModelNamed, ["model": .text(modelDisplayName)])
            : l10n.t(OrbitL10n.Sessions.pickerModelEffort,
                     ["model": .text(modelDisplayName), "effort": .text(words.effort(console.effort))])
                + cursorChipSettings.map { ", \($0)" }.joined()
        return smartRoute == nil ? base : base + l10n.t(OrbitL10n.Sessions.pickerPickedBySmart)
    }

    /// The decision behind this task run, while the chip still shows the model it picked
    /// (`ComposerLogic.smartRoute`); nil on a session opened by hand, on a shadow-only run, and on
    /// every run while the account's switch for smart model selection is off.
    private var smartRoute: TaskRunRoute? {
        ComposerLogic.smartRoute(taskID: console.taskID, route: console.worktree.detail?.route,
                                 modelID: console.modelID,
                                 smartSelection: app.user?.preferences?.smartModelSelection ?? false)
    }

    /// The model's name as the chip shows it: "Runtime default" for a draft whose provider has not
    /// resolved yet, "No models configured" on a key that offers none — not an engine default its endpoint
    /// does not serve (docs/mocks/provider-key-no-models ③) — else the catalog's friendly name.
    private var modelDisplayName: String {
        if console.noModelsKey != nil { return KeyNoModels.configured(l10n) }
        if !console.providerCapabilitiesResolved && console.isDraft { return l10n.t(OrbitL10n.Sessions.pickerRuntimeDefault) }
        let name = words.model(AgentDefaults.friendlyName(
            console.modelID, engine: console.engine, provider: console.provider,
            catalog: console.modelCatalog,
            configured: console.configuredProviders))
        // Orbit's own model says so once it is what runs; while it is only offered, the card does (web parity).
        return console.provider == OrbitModels.provider && console.orbitOffer == nil
            ? OrbitModels.label(console.modelID, fallback: name, l10n: l10n) : name
    }

    /// The chip's model, with the warning a key with no model carries in front of it (in the warning colour).
    private var chipModelName: String {
        console.noModelsKey != nil ? "⚠ \(modelDisplayName)" : modelDisplayName
    }

    /// Add a model → (docs/mocks/provider-key-no-models ③④): the key's page in the web app, where its models
    /// are kept — these clients edit no model list.
    private func addModel() {
        guard let key = console.noModelsKey else { return }
        Task { openURL(await console.addModelURL(key)) }
    }

    /// "Opus 5.5 Max": the model in the label colour, the effort after it in the secondary one.
    /// Explicit `Color`s rather than the hierarchical `.primary` / `.secondary`, which inside an
    /// iOS menu label resolve against the control's tint. On iOS the name truncates and the effort
    /// never does; macOS draws a borderless menu's label as one title, so it gets one `Text`.
    /// A model smart selection picked for this task run carries a ✦ on a light blue ground.
    @ViewBuilder
    private var modelChipLabel: some View {
        let smart = smartRoute != nil
        #if os(iOS)
        // Where the name and the effort don't both fit, the effort leaves the footer (it stays in
        // the menu) before the name truncates (board composer-usage-tap 04).
        ViewThatFits(in: .horizontal) {
            chipRow(smart: smart, effort: !chipEffortLabel.isEmpty)
            if !chipEffortLabel.isEmpty { chipRow(smart: smart, effort: false) }
        }
        .padding(.horizontal, smart ? 7 : 0)
        .padding(.vertical, smart ? 2 : 0)
        .background(smart ? Color.accentColor.opacity(0.12) : Color.clear, in: Capsule())
        .contentShape(Rectangle())
        #else
        let nameInk = console.noModelsKey != nil ? OrbitTokens.Palette.warning : OrbitTokens.Palette.text1
        (Text(smart ? "✦ " : "").foregroundStyle(Color.accentColor)
            + Text(chipModelName).fontWeight(.semibold).foregroundStyle(nameInk)
            + Text(chipEffortLabel.isEmpty ? "" : " ")
            + Text(chipEffortLabel).foregroundStyle(OrbitTokens.Palette.text2))
            .lineLimit(1)
            .truncationMode(.tail)
        #endif
    }

    #if os(iOS)
    /// One of the phone chip's two widths: the name with the effort after it, or the name alone.
    private func chipRow(smart: Bool, effort: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            if smart {
                Text("✦")
                    .foregroundStyle(Color.accentColor)
                    .accessibilityHidden(true)
            }
            Text(chipModelName)
                .fontWeight(.semibold)
                .foregroundStyle(console.noModelsKey != nil ? Color.orange : Color.primary)
                .lineLimit(1)
                .truncationMode(.tail)
            if effort {
                Text(chipEffortLabel)
                    .foregroundStyle(Color.secondary)
                    .lineLimit(1)
                    .fixedSize()
            }
        }
    }
    #endif

    /// The effort half of the chip, with the fast lane appended while the session is in one —
    /// "Max · Fast". Web parity (`.composer-model-effort`); the lane is named there too rather than
    /// given a pill of its own, so the chip keeps saying one thing about the model.
    private var chipEffortLabel: String {
        // Auto on Cursor CLI has no effort to name; another Cursor CLI model names its settings after it.
        if cursorAuto { return "" }
        let effort = words.effort(console.effort)
        if !cursorChipSettings.isEmpty { return ([effort] + cursorChipSettings).joined(separator: " · ") }
        return fastModeUsable && console.fastMode ? "\(effort) · \(speedName(true))" : effort
    }

    /// Whether this session has a fast lane to offer at all — Claude Code's `/fast` on the models
    /// that carry it, Codex's "Fast" service tier on a model whose row in this runner's catalogue
    /// advertises it. Asked of the session's ENGINE, never the provider slug: a key runs on whichever
    /// engine the session has. Unresolved means no, which is the safe direction — a row that appears
    /// and then vanishes is worse than one that appears a moment late, and the server polices the same
    /// fact at dispatch. Web parity (`fastModeUsable`).
    private var fastModeUsable: Bool {
        console.providerCapabilitiesResolved
            && AgentDefaults.fastModeAvailable(runtime: console.engine, model: console.modelID,
                                               catalog: console.modelCatalog)
    }

    // MARK: + menu (mirrors the web composer's `+` dropdown)

    private var addMenuRows: [ComposerAddMenuRow] {
        let pasteImage: Bool
        #if os(iOS)
        // Read from a cache: asking UIPasteboard.general.hasImages directly blocks the main thread (ClipboardImages).
        pasteImage = ClipboardImages.shared.hasImages
        #else
        pasteImage = false
        #endif
        let runnerOnline = console.runnerOnline != false
        return ComposerAddMenu.rows(
            driveShown: app.drive?.shown == true,
            pasteImageShown: pasteImage,
            shellUnavailable: console.availability == .blocked,
            skillsEnabled: runnerOnline && console.hasSkills,
            commandsEnabled: runnerOnline && console.hasCommands
        )
    }

    private func performAddMenuAction(_ kind: ComposerAddMenuRow.Kind) {
        switch kind {
        case .file:
            #if os(iOS)
            showFileImporter = true
            #else
            pickFiles(images: false)
            #endif
        case .image:
            #if os(iOS)
            showPhotoPicker = true
            #else
            pickFiles(images: true)
            #endif
        case .drive:
            showDrivePicker = true
        case .pasteImage:
            #if os(iOS)
            if let img = UIPasteboard.general.image {
                Task { await attachClipboardImage(img) }
            }
            #endif
        case .shell:
            console.insertShell()
            requestFocus()
        case .skill:
            console.openSlash(scope: "skill")
            requestFocus()
        case .command:
            console.openSlash(scope: "command")
            requestFocus()
        case .separator:
            break
        }
    }

    private func insertDrivePaths(_ paths: [String]) {
        guard !paths.isEmpty else { return }
        let text = console.composerText
        let lead = text.isEmpty || text.hasSuffix(" ") || text.hasSuffix("\n") ? "" : " "
        console.composerText = text + lead + paths.joined(separator: " ") + " "
        requestFocus()
    }

    private var sessionProjectForDrivePicker: (id: String, title: String)? {
        app.session(id: console.sessionID)?.projectMembership
            .map { (id: $0.projectId, title: $0.projectTitle) }
    }

    private var addMenu: some View {
        #if os(macOS)
        OrbitMenu(side: .top, align: .leading, minWidth: 180) {
            for row in addMenuRows {
                if row.kind == .separator {
                    OrbitMenuDivider()
                } else {
                    OrbitMenuAction(words.title(row), systemImage: row.systemImage, disabled: row.disabled) {
                        performAddMenuAction(row.kind)
                    }
                }
            }
        } label: { isOpen in
            MacMenuIconTrigger(systemImage: "plus", isOpen: isOpen, size: 32, cornerRadius: 16,
                               font: addGlyphFont, foreground: OrbitTokens.Palette.text1,
                               focused: toolbarFocus == .add)
        }
        .focused($toolbarFocus, equals: .add)
        .help(l10n.t(OrbitL10n.Sessions.composerAddHelp))
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerAddAttachment))
        .popover(isPresented: $showDrivePicker, arrowEdge: .top) {
            DrivePickerPopover(project: sessionProjectForDrivePicker,
                               onClose: { showDrivePicker = false },
                               onPick: insertDrivePaths)
                .environment(app)
        }
        #else
        Button { showAddMenu = true } label: {
            Image(systemName: "plus")
                .font(addGlyphFont)
                .foregroundStyle(.secondary)
                // The toolbar's left end: a 32pt square, the same frame Send has on the right, so
                // the glyph's centre sits on the card's corner centre (8pt of toolbar padding + 16).
                .frame(width: 32, height: 32)
                .background(showAddMenu ? Color(.tertiarySystemFill) : Color.clear, in: Circle())
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .keepsKeyboardOpen()
        .popover(isPresented: $showAddMenu, attachmentAnchor: .rect(.bounds), arrowEdge: .bottom) {
            addMenuPopover
                .presentationCompactAdaptation(.popover)
        }
        .help(l10n.t(OrbitL10n.Sessions.composerAddHelp))
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerAddAttachment))
        .orbitPhotoPicker(isPresented: $showPhotoPicker, limit: 5, videos: true) { items in
            Task { await attachPhotos(items) }
        }
        .fileImporter(isPresented: $showFileImporter, allowedContentTypes: [.item],
                      allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { Task { await attachFiles(urls) } }
        }
        // The picked files go into the draft as their paths on the agent's mount; nothing is uploaded again.
        .sheet(isPresented: $showDrivePicker) {
            DrivePickerSheet(project: sessionProjectForDrivePicker, pick: insertDrivePaths)
                .environment(app)
        }
        #endif
    }

    #if os(iOS)
    /// The iOS `+` popover: Liquid Glass card anchored above `+` with circular icon badges and
    /// spacious rows, preserving the exact top-to-bottom order of `ComposerAddMenu.rows`.
    private var addMenuPopover: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(Array(addMenuRows.enumerated()), id: \.offset) { _, row in
                if row.kind == .separator {
                    Divider()
                        .padding(.horizontal, 12)
                        .padding(.vertical, 4)
                } else {
                    addMenuRowButton(row)
                }
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 8)
        .frame(width: 236)
        .onDisappear {
            guard let pending = pendingAddMenuAction else { return }
            pendingAddMenuAction = nil
            DispatchQueue.main.async { performAddMenuAction(pending) }
        }
    }

    private func addMenuRowButton(_ row: ComposerAddMenuRow) -> some View {
        Button {
            triggerAddMenuAction(row.kind)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: row.systemImage)
                    .font(.orbitControl)
                    .frame(width: 34, height: 34)
                    .background(Circle().fill(Color.primary.opacity(row.disabled ? 0.04 : 0.08)))
                Text(words.title(row))
                    .font(.orbitControl)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .foregroundStyle(row.disabled ? Color(.tertiaryLabel) : Color.primary)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(row.disabled)
    }

    /// Modal pickers (File, Image, Drive) wait until the popover finishes dismissing so UIKit never
    /// drops the second presentation; inline actions (Paste image, Shell, Skill, Command) fire right away.
    private func triggerAddMenuAction(_ kind: ComposerAddMenuRow.Kind) {
        switch kind {
        case .file, .image, .drive:
            pendingAddMenuAction = kind
            showAddMenu = false
        default:
            showAddMenu = false
            performAddMenuAction(kind)
        }
    }
    #endif

    // MARK: borderless footer menus (mirror the web composer's plain dropdowns)

    /// The text trigger for a footer menu, styled like the reference composer's "Auto" instead of
    /// macOS's default bordered popup button. No dropdown chevron — the footer is tight on iPhone, so
    /// the labels stand alone (on iOS a medium weight marks them as the set, tappable values).
    private func menuLabel(_ text: String, highlighted: Bool = false) -> some View {
        Text(text)
            #if os(iOS)
            // The current value now carries the emphasis on its own — the trigger is neutral (no
            // accent color), so a medium weight reads as "this is the set value" against the
            // regular-weight agent name without reintroducing a second color. macOS keeps the
            // lighter secondary label its `.borderlessButton` chrome already draws.
            .fontWeight(.medium)
            #endif
            .lineLimit(1)
            #if os(macOS)
            .foregroundStyle(highlighted ? PermissionModeLineView.gapAmber : OrbitTokens.Palette.text2)
            #else
            .foregroundStyle(highlighted ? PermissionModeLineView.gapAmber : Color.secondary)
            #endif
            .contentShape(Rectangle())
    }

    /// One credential of the Provider submenu — or, for an engine's own sign-in with more than one
    /// account on this runner, its accounts in its place (web `providerRows`): the sign-in row would name
    /// nothing they do not. On the sign-in the session is on, they are the ones it moves between; on a
    /// session spending a key or a pool of the same engine, the ones a switch onto the sign-in lands on.
    @ViewBuilder
    private func providerItems(_ choice: ProviderChoice) -> some View {
        // A choice this runner can't run stays listed and carries its reason (web parity): hiding it
        // turns "not signed in on this machine" into "Orbit lost my provider". The running one is
        // exempt — it is the row's own caption, and a parenthetical there would sit under every turn.
        let blocked = choice.unavailable != nil && choice.slug != console.provider
        let here = choice.slug == console.accountEngine
        let elsewhere = here || blocked ? [] : console.accountChoices(for: choice.slug)
        let listsAccounts = (here && console.accountRowsOffered) || !elsewhere.isEmpty
        // An account pool the server says cannot run at all: no runner fixes that, so it is greyed out
        // with its reason instead.
        let fixable = blocked && choice.fixEngine != nil
        if listsAccounts {
            engineAccountItems(choice.slug, here: here, elsewhere: elsewhere)
        } else {
            #if os(macOS)
            if blocked {
                let fix = fixable && !choice.regionBlocked ? SessionProviderChoices.fixSuffix(choice.fixEngine) : ""
                let title = l10n.t(OrbitL10n.Sessions.pickerUnavailable,
                                   ["name": .text(words.name(choice, on: console.engine)),
                                    "reason": .text(words.reason(choice.unavailable ?? "", fix: fix))])
                Button {
                    // Picking a blocked row isn't a switch — it's a request for the sign-in (or install)
                    // that would make it one, so go to that engine's page on the runner rather than doing
                    // nothing.
                    if fixable {
                        let engine = choice.fixEngine ?? ""
                        if let url = console.webFixURL(engine: engine) { openURL(url) }
                        else if let rid = console.runnerID { app.openRunnerEngine(rid, engine: engine) }
                    }
                } label: {
                    macProviderRowLabel(choice, title: title)
                }
                .disabled(!fixable || (console.cursorMoveBlocked && choice.slug != console.provider))
            } else {
                // Native Toggle so NSMenuItem keeps both its checkmark state and its brand icon image.
                let title = [words.name(choice), choice.labelDetail.map(words.word)].compactMap { $0 }.joined(separator: " · ")
                Toggle(isOn: Binding(get: { choice.slug == console.provider },
                                     set: { if $0 { Task { await console.selectProvider(choice.slug) } } })) {
                    macProviderRowLabel(choice, title: title)
                }
                .disabled(console.cursorMoveBlocked && choice.slug != console.provider)
            }
            #else
            Button {
                // Picking a blocked row isn't a switch — it's a request for the sign-in (or install)
                // that would make it one, so go to that engine's page on the runner rather than doing
                // nothing.
                if fixable {
                    let engine = choice.fixEngine ?? ""
                    if let url = console.webFixURL(engine: engine) { openURL(url) }
                    else if let rid = console.runnerID { app.openRunnerEngine(rid, engine: engine) }
                } else if !blocked {
                    Task { await console.selectProvider(choice.slug) }
                }
            } label: {
                providerRowLabel(choice, blocked: blocked, fixable: fixable)
            }
            .disabled((blocked && !fixable) || (console.cursorMoveBlocked && choice.slug != console.provider))
            #endif
        }
    }

    #if os(macOS)
    /// A Provider submenu row on macOS: pools and keys carry their 16pt vendor tile (web parity with
    /// `BrandMark`), while an engine's own sign-in carries text alone.
    @ViewBuilder
    private func macProviderRowLabel(_ choice: ProviderChoice, title: String, forceMark: Bool = false) -> some View {
        if forceMark || choice.kind == .pool || choice.kind == .key || choice.kind == .orbit {
            Label {
                Text(title).lineLimit(1)
            } icon: {
                ProviderMenuIcon.tileImage(provider: choice.slug, brandKey: choice.brandKey, label: choice.label)
            }
        } else {
            Text(title).lineLimit(1)
        }
    }
    #endif

    #if os(iOS)
    /// A credential's row on iOS: its own name — an engine's sign-in by the engine where it says why it
    /// can't run — and underneath, how it signs in (`labelDetail`) and "Current" on the one in use.
    @ViewBuilder
    private func providerRowLabel(_ choice: ProviderChoice, blocked: Bool, fixable: Bool) -> some View {
        let selected = choice.slug == console.provider
        if blocked {
            // The runner's Claude region is a reason nothing here fixes: the row names no fix, and its
            // press still opens the machine's Claude Code page, which explains (web parity).
            let fix = fixable && !choice.regionBlocked ? SessionProviderChoices.fixSuffix(choice.fixEngine) : ""
            menuItemLabel(l10n.t(OrbitL10n.Sessions.pickerUnavailable,
                                 ["name": .text(words.name(choice, on: console.engine)),
                                  "reason": .text(words.reason(choice.unavailable ?? "", fix: fix))]),
                          selected: false)
        } else if choice.noModels {
            // Still a pick, saying so in its model's place (docs/mocks/provider-key-no-models ②).
            accountRowLabel(words.name(choice), detail: "⚠ \(KeyNoModels.configured(l10n))", selected: selected)
        } else {
            accountRowLabel(words.name(choice), detail: choice.labelDetail.map(words.word), selected: selected)
        }
    }
    #endif

    /// The session's own provider when its engine's menu no longer lists it — a key turned off or
    /// deleted, the legacy built-in `dsh` — under its own heading, saying what became of it: a
    /// turned-off key opens its page on the web, where it is turned back on; a deleted one is no choice
    /// at all, and a credential of the same engine below is what fixes the session (board iOS 5 ④).
    @ViewBuilder
    private func sessionKeyItem(_ choice: ProviderChoice) -> some View {
        let gone = console.keyGone
        #if os(macOS)
        let title = [words.name(choice), (gone?.rowStatus ?? choice.labelDetail).map(words.word)].compactMap { $0 }
            .joined(separator: " · ")
        if gone == nil {
            Toggle(isOn: .constant(true)) {
                macProviderRowLabel(choice, title: title, forceMark: true)
            }
        } else {
            Button {
                if case .turnedOff(let id?) = gone { openURL(console.webKeyURL(id)) }
            } label: {
                macProviderRowLabel(choice, title: title, forceMark: true)
            }
            .disabled(gone == .deleted)
        }
        #else
        Button {
            if case .turnedOff(let id?) = gone { openURL(console.webKeyURL(id)) }
        } label: {
            accountRowLabel(words.name(choice), detail: (gone?.rowStatus ?? choice.labelDetail).map(words.word),
                            selected: gone == nil)
        }
        .disabled(gone == .deleted)
        #endif
    }

    /// An engine's accounts in the Provider submenu: on the engine the session is on, the ones it moves
    /// between; under another, the ones a switch onto that engine lands on.
    @ViewBuilder
    private func engineAccountItems(_ engine: String, here: Bool, elsewhere: [AccountChoice]) -> some View {
        if here && console.accountRowsOffered {
            accountItems(engine)
        } else if !elsewhere.isEmpty {
            switchAccountItems(engine, elsewhere)
        }
    }

    /// The runner's accounts of the session's engine, right under it in the Provider submenu (web
    /// parity): Automatic first where its workspace leaves the account to Orbit, then each account with
    /// its own quota. A pick moves the session there (`ConsoleModel.switchAccount`); a signed-out
    /// account is a request for its sign-in, as a provider row in that state is.
    @ViewBuilder
    private func accountItems(_ engine: String) -> some View {
        if console.automaticOffered(engine) {
            Button {
                Task { await console.switchAccount(CodexAccounts.automaticID) }
            } label: {
                #if os(iOS)
                // Once it is the pick, "Current" says all there is: what Automatic does is why
                // someone picks it, not news to the session already on it.
                accountRowLabel(l10n.t(OrbitL10n.Sessions.pickerAutomatic),
                                detail: console.sessionAutomatic ? nil : l10n.t(OrbitL10n.Sessions.pickerSoonestReset),
                                selected: console.sessionAutomatic)
                #else
                menuItemLabel(l10n.t(OrbitL10n.Sessions.pickerAutomaticSoonest), selected: console.sessionAutomatic)
                #endif
            }
            .disabled(console.cursorMoveBlocked)
        }
        ForEach(console.accountChoices) { account in
            Button {
                if account.unavailable != nil {
                    if let rid = console.runnerID { app.route(to: .runner(rid)) }
                } else {
                    Task { await console.switchAccount(account.id) }
                }
            } label: {
                #if os(iOS)
                accountRowLabel(words.word(account.label),
                                detail: account.unavailable.map(words.signInReason) ?? account.quota.map(words.quota),
                                selected: !console.sessionAutomatic && account.id == console.account(for: engine))
                #else
                menuItemLabel(
                    macAccountTitle(account),
                    selected: !console.sessionAutomatic && account.id == console.account(for: engine))
                #endif
            }
            .disabled(console.cursorMoveBlocked)
        }
    }

    /// Another built-in engine's accounts under it in the Provider submenu (web parity): Automatic where
    /// the workspace leaves the account to Orbit, then each account with its own quota. A pick moves the
    /// session onto that engine and lands it there (`ConsoleModel.selectProvider(_:account:)`); nothing
    /// is ticked, because the session is not on this engine. A signed-out account is a request for its
    /// sign-in, as in `accountItems`.
    @ViewBuilder
    private func switchAccountItems(_ engine: String, _ rows: [AccountChoice]) -> some View {
        if console.automaticOffered(engine) {
            Button {
                Task { await console.selectProvider(engine, account: CodexAccounts.automaticID) }
            } label: {
                #if os(iOS)
                accountRowLabel(l10n.t(OrbitL10n.Sessions.pickerAutomatic),
                                detail: l10n.t(OrbitL10n.Sessions.pickerSoonestReset), selected: false)
                #else
                menuItemLabel(l10n.t(OrbitL10n.Sessions.pickerAutomaticSoonest), selected: false)
                #endif
            }
            .disabled(console.cursorMoveBlocked)
        }
        ForEach(rows) { account in
            Button {
                if account.unavailable != nil {
                    if let rid = console.runnerID { app.route(to: .runner(rid)) }
                } else {
                    Task { await console.selectProvider(engine, account: account.id) }
                }
            } label: {
                #if os(iOS)
                accountRowLabel(words.word(account.label),
                                detail: account.unavailable.map(words.signInReason) ?? account.quota.map(words.quota),
                                selected: false)
                #else
                menuItemLabel(
                    macAccountTitle(account),
                    selected: false)
                #endif
            }
            .disabled(console.cursorMoveBlocked)
        }
    }

    #if os(macOS)
    /// An account's row on one line: its name, and its quota or why it can't run.
    private func macAccountTitle(_ account: AccountChoice) -> String {
        let name = words.word(account.label)
        if let reason = account.unavailable {
            return l10n.t(OrbitL10n.Sessions.pickerUnavailableSignIn,
                          ["name": .text(name), "reason": .text(words.word(reason))])
        }
        return account.quota.map { "\(name) · \(words.quota($0))" } ?? name
    }
    #endif

    /// One option of the menu. Web draws the chosen one's check at the row's trailing end; an iOS 26
    /// menu can only draw an image before the title, and a row that has one starts its title past the
    /// image column while a row without one starts at the margin — a check on the chosen row alone put
    /// the menu on two edges. So on iOS no row carries an image: every title starts at the margin, and
    /// the chosen one says "Current" underneath (the label's second Text, which the menu draws as the
    /// row's subtitle). macOS keeps the trailing check, a clear one on every other row.
    @ViewBuilder
    private func menuItemLabel(_ text: String, selected: Bool) -> some View {
        #if os(iOS)
        Text(Self.menuBreakable(text))
        if selected { Text(l10n.t(OrbitL10n.Sessions.pickerCurrent)) }
        #else
        // A macOS menu turns this row into a title and an image and draws the image in the menu's
        // own colour — a clear checkmark rendered as a tick on every row (seen in the P5 Mac shots:
        // both DeepSeek models and every mode ticked). So the image exists only on the selected row.
        HStack(spacing: 8) {
            Text(text).lineLimit(1)
            Spacer(minLength: 8)
            if selected {
                Image(systemName: "checkmark")
                    .foregroundStyle(Color.accentColor)
                    .frame(width: 20, alignment: .trailing)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        #endif
    }

    #if os(iOS)
    /// A row of the Provider submenu — an account under its machine's heading, or a credential — on the
    /// margin like every other row: iOS 26 gives every row of a menu the image column once any row has an
    /// image, so nothing here is drawn one level in. Its quota, what Automatic does or how it signs in
    /// goes underneath; the one the session is on says "Current" there first.
    @ViewBuilder
    private func accountRowLabel(_ name: String, detail: String?, selected: Bool) -> some View {
        Text(Self.menuBreakable(name))
        if selected {
            Text(detail.map { l10n.t(OrbitL10n.Sessions.pickerCurrentDetail, ["detail": .text($0)]) }
                 ?? l10n.t(OrbitL10n.Sessions.pickerCurrent))
        } else if let detail {
            Text(detail)
        }
    }

    /// A name the menu has to wrap — an email, a "name@Provider" — breaks before its "@" or after a
    /// dot, where a zero-width space marks the line's break opportunities, rather than where the
    /// system's hyphenator puts it ("mail.-com").
    private static func menuBreakable(_ text: String) -> String {
        text.replacingOccurrences(of: "@", with: "\u{200B}@")
            .replacingOccurrences(of: #"\.(?=[A-Za-z])"#, with: ".\u{200B}", options: .regularExpression)
    }
    #endif

    /// The two-level settings rows: the title owns the left edge, and the nested Menu supplies its
    /// disclosure chevron. iOS draws the current value as the row's subtitle — the label's second
    /// Text — under the title, so the values of Provider, Effort and Speed share the titles' edge
    /// instead of starting wherever each title happens to end. macOS keeps it in a muted trailing run.
    @ViewBuilder
    private func menuSubmenuLabel(_ title: String, value: String) -> some View {
        #if os(iOS)
        Text(title)
        Text(value)
        #else
        HStack(spacing: 8) {
            Text(title)
            Spacer(minLength: 12)
            Text(value)
                .foregroundStyle(Color.secondary)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        #endif
    }

    // MARK: `/` autocomplete menu

    // The `/` menu was tuned as a macOS pointer menu (dense rows, 4pt gutters). On iOS those same
    // rows land well under a comfortable touch target, so give each a 44pt minimum and looser
    // vertical padding — this is the one composer surface that never got the iOS density pass that
    // Typography/ProseLayout applied everywhere else. macOS keeps its native menu density
    // (minHeight 0 is a no-op there, so its rows are pixel-identical).
    #if os(iOS)
    private static let slashRowVPad: CGFloat = 8
    private static let slashRowMinHeight: CGFloat = 44
    #else
    private static let slashRowVPad: CGFloat = 4
    private static let slashRowMinHeight: CGFloat = 0
    #endif

    /// Web parity (`max-height: 260px; overflow-y: auto`). Matches run to 50, and a card that tall
    /// would leave the screen through the top with its first rows unreachable now that it floats.
    private static let slashMenuMaxHeight: CGFloat = 260
    private static let slashMenuPadding: CGFloat = 4

    /// On-screen height of the whole floating card — the scroller the rows are sized into plus its
    /// own padding. The lift above the composer box is measured from this, so a card that grows a
    /// row still lands with its bottom edge on the same line.
    private var slashCardHeight: CGFloat {
        min(slashHeight, Self.slashMenuMaxHeight) + Self.slashMenuPadding * 2
    }

    // MARK: `@` reference menu

    private var mentionToken: String? {
        guard !showSlash, console.sendBlockedMessage == nil else { return nil }
        return console.mentionToken
    }

    private var mentionRunners: [Runner] {
        let rows = app.agents?.runnerRows ?? []
        return rows.isEmpty ? (app.runners?.runners ?? []) : rows
    }

    private func mentionRows(for token: String) -> [ComposerRefMenuRow] {
        ComposerReferences.mentionRows(
            query: token,
            workspaces: app.orderedAgents,
            runners: mentionRunners,
            sessionCounts: app.runners?.sessionCounts ?? [],
            sessions: console.mentionSessions(for: token),
            currentSessionID: console.isDraft ? nil : console.sessionID
        )
    }

    private var mentionSessionsLoading: Bool {
        guard let token = mentionToken else { return false }
        return console.isMentionSessionsLoading(for: token)
    }

    private var showMention: Bool { openMention != nil }

    /// The `@` menu's query and rows while it shows, nil while it doesn't. One read builds the rows
    /// once: they filter every workspace, machine and session hit, and the body asked for them four
    /// times over (open check, rows, highlight, search task) on every keystroke.
    private var openMention: (token: String, rows: [ComposerRefMenuRow])? {
        guard boxFocused,
              let token = mentionToken,
              token != mentionDismissed else { return nil }
        let rows = mentionRows(for: token)
        guard !rows.isEmpty || console.isMentionSessionsLoading(for: token)
                || ComposerReferences.showsEmpty(query: token) else { return nil }
        return (token, rows)
    }

    /// Drives the debounced `/sessions/search` task while the `@` popup is open and no CJK / Pinyin
    /// IME composition is in flight.
    private var mentionSearchTaskID: String? {
        guard !mentionComposingIME, let token = openMention?.token else { return nil }
        return token.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Dynamic max height for the scrollable list inside `ComposerRefMenuView` so it stays clear of
    /// the top navigation bar even when the keyboard is open and the draft grows to multiple lines.
    private var mentionMaxListHeight: CGFloat {
        #if os(iOS)
        guard composerMinY > 0 else { return 260 }
        // Reserve room for status bar + navigation bar (~116pt), popup header (~36pt) and 8pt gap.
        let available = composerMinY - 116 - 52
        return min(260, max(120, available))
        #else
        return 260
        #endif
    }

    /// The row Return and Tab pick on the Mac. iOS has no hardware-key path through its editor, so
    /// it draws no highlight.
    private func highlightedMentionID(in rows: [ComposerRefMenuRow]) -> String? {
        #if os(macOS)
        return rows.isEmpty ? nil : rows[min(mentionIndex, rows.count - 1)].id
        #else
        return nil
        #endif
    }

    private func pickMention(_ row: ComposerRefMenuRow) {
        console.pickMention(row)
        #if os(macOS)
        // The Mac field reports no caret, so the `@` token is always read at the end of the text;
        // a caret left behind by the pick would pin later reads to the old length.
        console.composerCaretUTF16 = nil
        console.composerPendingCaretUTF16 = nil
        #endif
        mentionDismissed = nil
        mentionIndex = 0
        requestFocus()
    }

    /// ↑/↓ while the `@` menu shows rows: move the highlight, wrapping, as the web's menu does.
    private func moveMention(_ delta: Int) -> KeyPress.Result {
        guard let count = openMention?.rows.count else { return .ignored }
        guard count > 0 else { return .ignored }
        mentionIndex = (min(mentionIndex, count - 1) + delta + count) % count
        return .handled
    }

    /// Return or Tab while the `@` menu shows rows: pick the highlighted one.
    private func pickHighlightedMention() -> Bool {
        guard let rows = openMention?.rows else { return false }
        guard !rows.isEmpty else { return false }
        pickMention(rows[min(mentionIndex, rows.count - 1)])
        return true
    }

    private var slashMenu: some View {
        let matches = console.slashMatches
        let highlightID = matches.indices.contains(slashIndex) ? matches[slashIndex].id : matches.first?.id
        return ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(matches) { item in
                    Button {
                        console.pickSlash(item.name)
                        slashDismissed = nil
                        requestFocus()
                    } label: {
                        HStack(spacing: 6) {
                            // Name and kind never give way (web: `.composer-slash-name` and
                            // `-type` are `flex: none`); the description truncates. Left to the
                            // stack's even split, `/security-review` wrapped on a phone.
                            Text("/\(item.name)").font(.callout.monospaced())
                                .lineLimit(1).layoutPriority(1)
                            Text(l10n.t(item.type == "skill" ? OrbitL10n.Sessions.composerSlashSkill
                                        : item.type == "local" ? OrbitL10n.Sessions.composerSlashLocal
                                        : OrbitL10n.Sessions.composerSlashCommand))
                                .font(.orbitMeta).foregroundStyle(.secondary)
                                .fixedSize()
                            if let d = item.description, !d.isEmpty {
                                Text(d).font(.orbitLabel).foregroundStyle(.secondary).lineLimit(1)
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 8).padding(.vertical, Self.slashRowVPad)
                        .frame(maxWidth: .infinity, minHeight: Self.slashRowMinHeight, alignment: .leading)
                        .background(item.id == highlightID ? Color.accentColor.opacity(0.18) : .clear)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            // A ScrollView takes every point it is offered, and an overlay is offered the composer
            // box's own height — so the card is sized from its measured rows instead of the
            // proposal. (`onGeometryChange` is iOS 18+; this is the version-agnostic reader, same
            // as MarkdownView's pane measurement.)
            .background {
                GeometryReader { geo in
                    Color.clear.onChange(of: geo.size.height, initial: true) { _, h in slashHeight = h }
                }
            }
        }
        .frame(height: min(slashHeight, Self.slashMenuMaxHeight))
        .scrollBounceBehavior(.basedOnSize)
        .padding(Self.slashMenuPadding)
        .background(.background, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(.gray.opacity(0.25)))
        // It stands on the transcript now, not in the band's stack: lift it off with the same soft
        // drop shadow web gives the floating menu.
        .shadow(color: .black.opacity(0.12), radius: 12, y: 8)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: keyboard + pickers

    private func onReturn() {
        if pickHighlightedMention() { return }
        if showSlash {
            let matches = console.slashMatches
            guard !matches.isEmpty else { return }
            console.pickSlash(matches[min(slashIndex, matches.count - 1)].name)
            slashDismissed = nil
        } else {
            let status = app.session(id: console.sessionID)?.effectiveRunStatus
            Task { await console.send(authoritative: status) }
        }
    }

    private func moveSlash(_ delta: Int) -> KeyPress.Result {
        guard showSlash else { return .ignored }
        let count = console.slashMatches.count
        guard count > 0 else { return .ignored }
        slashIndex = (min(slashIndex, count - 1) + delta + count) % count
        return .handled
    }

    /// Uploads a file past the attachments' cap to the drive's root and answers its path on the agent's
    /// mount (`ConsoleModel.attachFile`); nil on a server without Drive, where such a file is refused.
    private static func driveUpload(_ drive: DriveModel?) -> ((URL) async -> String?)? {
        guard let drive, drive.shown else { return nil }
        return { url in
            await drive.uploadToRoot(url).map { DriveLogic.agentPath(entryPath: $0.path, name: $0.name) }
        }
    }

    private func pickFiles(images: Bool) {
        #if os(macOS)
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        if images { panel.allowedContentTypes = [.png, .jpeg, .webP, .gif] }
        guard panel.runModal() == .OK else { return }
        let toDrive = Self.driveUpload(app.drive)
        for url in panel.urls { Task { await console.attachFile(url: url, toDrive: toDrive) } }
        #endif
        // iOS uses `.orbitPhotoPicker` / `.fileImporter` on the + menu (see addMenu) rather
        // than an imperative panel — the pick is handled by attachPhotos / attachFiles below.
    }

    #if os(iOS)
    /// Photos-library picks: PhotosUI hands back the original bytes (often HEIC/JPEG);
    /// `orbitPhotoUpload` turns them into an inline image under the cap before the shared attach path.
    /// Videos within the 25 MB attachment cap go out as turn attachments (`attachFile`) so every runner
    /// and bubble receives them directly; larger ones fall back to Drive (`attachDriveVideo`).
    private func attachPhotos(_ items: [PickedMedia]) async {
        for item in items {
            if item.isVideo {
                Task { await attachVideo(item) }
                continue
            }
            guard let data = try? await item.data() else { continue }
            guard let photo = orbitPhotoUpload(data) else {
                console.statusMessage = l10n.t(OrbitL10n.Sessions.composerPhotoUnreadable)
                continue
            }
            if let reason = Attachments.rejectReason(mimeType: photo.mimeType, byteCount: photo.data.count) {
                console.statusMessage = words.word(reason)
                continue
            }
            console.attach(filename: photo.filename, mimeType: photo.mimeType, data: photo.data)
        }
    }

    /// A video from Photos: within the 25 MB attachment cap it attaches directly to the turn like Files
    /// and macOS picks; past the cap it uploads to Drive's root through Drive's resumable queue and
    /// carries its Drive path in the message (`ConsoleModel.attachDriveVideo`).
    private func attachVideo(_ item: PickedMedia) async {
        guard let file = try? await item.stagedForDrive() else {
            console.statusMessage = l10n.t(OrbitL10n.Sessions.composerVideoUnreadable)
            return
        }
        let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        if size > 0, size <= Attachments.maxFileBytes {
            defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
            await console.attachFile(url: file)
            return
        }
        guard let toDrive = Self.driveUpload(app.drive) else {
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            console.statusMessage = l10n.t(OrbitL10n.Sessions.composerVideoNeedsDrive)
            return
        }
        console.attachDriveVideo(file: file, upload: toDrive)
    }

    /// Document-picker files: the URLs are security-scoped, so hold access across the read that
    /// `attachFile` does (it derives the MIME from the extension and enforces the size cap). Files past
    /// the 25 MB cap are copied into Drive's staging folder while scoped access is active and uploaded to Drive.
    private func attachFiles(_ urls: [URL]) async {
        let toDrive = Self.driveUpload(app.drive)
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            if let toDrive,
               let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
               size > Attachments.maxFileBytes,
               let copy = try? DriveModel.stagingSlot().appendingPathComponent(url.lastPathComponent),
               (try? FileManager.default.copyItem(at: url, to: copy)) != nil {
                if scoped { url.stopAccessingSecurityScopedResource() }
                console.attachDriveVideo(file: copy, upload: toDrive)
                continue
            }
            await console.attachFile(url: url)
            if scoped { url.stopAccessingSecurityScopedResource() }
        }
    }

    /// Clipboard image → PNG (the server's inline-image type) → the shared paste path, which
    /// shrinks one past the cap and enforces it.
    private func attachClipboardImage(_ image: UIImage) async {
        guard let png = image.orbitPNGData() else { return }
        await console.attachPastedImage(pngData: png)
    }
    #endif
}

/// The engine's guess at the next message, drawn on the empty field's first line where the
/// placeholder would be (docs/prompt-suggestions-design.md §4.1). Neither platform draws a button:
/// the words are followed by how to take them. On a Mac that is a Tab key, shown whether or not the
/// caret is in the box, as iOS always shows its hint. A touch screen has no Tab: a
/// double-tap on the line takes it (`GrowingTextEditor`), and the words are followed by
/// "Double-tap". Either way a tap anywhere on the line lands in the field, to type something else.
private struct PromptSuggestionLine: View {
    @Environment(\.l10n) private var l10n
    let text: String

    var body: some View {
        // The words give way before the hint does, and the hint is smaller, so the line keeps the
        // field's own line height and the words sit exactly where typed ones would.
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            words
            #if os(iOS)
            Text(l10n.t(OrbitL10n.Sessions.composerSuggestionDoubleTap))
                .font(.orbitLabel)
                .foregroundStyle(Self.placeholderColor)
                .fixedSize()
            #else
            // The key the sidebar's Search row draws for ⌘K (`AgentsView`), as the web does.
            Text("Tab")
                .font(.orbitMeta)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .padding(.horizontal, 5)
                .frame(height: 18)
                .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(OrbitTokens.Palette.border))
                .fixedSize()
            #endif
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .allowsHitTesting(false)
        #if os(iOS)
        // VoiceOver hears the guess from the field itself, with its "Use suggestion" action.
        .accessibilityHidden(true)
        #else
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerSuggestionReply, ["text": .text(text)])
                            + " " + l10n.t(OrbitL10n.Sessions.composerSuggestionTab))
        #endif
    }

    private var words: some View {
        Text(text)
            .font(.orbitControl)
            .foregroundStyle(Self.placeholderColor)
            .lineLimit(1)
            .truncationMode(.tail)
    }

    /// The field's own placeholder colour, so the guess reads as the box's grey line and not as text.
    private static var placeholderColor: Color {
        #if os(iOS)
        Color(uiColor: .placeholderText)
        #else
        OrbitTokens.Palette.composerPlaceholder
        #endif
    }
}

/// The staged attachments a message is about to carry: 48² thumbnails for images and videos, cards as
/// tall for other files (docs/mocks/composer-attachment-consistency, option A), wrapping onto new rows. It sits at the top of the composer card, above the text it goes out with
/// (web parity: `.composer-attachments` is the first row of `.composer-box`), so a screenshot you
/// just added reads as part of the message you're sending — not as one more strip of the band,
/// separated from the text by the watching card, the tray and the git bar.
struct ComposerAttachmentsView: View {
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    /// Chips drawn first in the row, the composer's own files after them (`ComposerView.leadingAttachments`).
    var leading: AnyView? = nil
    @Namespace private var previewNS
    /// Clicked/tapped staged image → image viewer (full-screen pager on iOS, dark preview sheet on macOS).
    @State private var previewTarget: ImagePreviewTarget?
    /// Tapped staged video → its player (full screen on iOS, a sheet on macOS).
    @State private var playingVideo: StagedVideo?

    /// The staged images, in chip order, at the best resolution on hand: the full-size bytes from
    /// the in-flight upload or the shared attachment store, falling back to a store fetch if evicted
    /// or the downsampled thumbnail otherwise. Non-image attachments drop out, so a position here
    /// counts image chips alone.
    private var previewImages: [PreviewImage] {
        console.pendingAttachments.compactMap { att in
            guard let data = att.previewImageData, let thumb = PlatformImage(data: data) else { return nil }
            if let full = console.stagedPreviewImage(for: att) {
                return PreviewImage.inline(id: att.id, image: full, title: att.filename)
            }
            if let remoteID = att.remoteID {
                return PreviewImage.attachment(id: att.id, attachmentID: remoteID, title: att.filename)
            }
            return PreviewImage.inline(id: att.id, image: thumb, title: att.filename)
        }
    }

    var body: some View {
        if !console.pendingAttachments.isEmpty || leading != nil {
            let previews = previewImages
            FlowLayout(spacing: 8) {
                if let leading { leading }
                ForEach(console.pendingAttachments) { attachmentChip($0, previews: previews) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            // Inset from the card's edges; the text below brings its own top padding, so this
            // row owns no gap beneath it.
            #if os(macOS)
            // Web parity (`.composer-attachments` `padding: 12px 23px 0` + 1px border): thumbnails
            // share the 24pt left edge with the text and `+`.
            .padding(.horizontal, 24)
            #else
            .padding(.horizontal, 12)
            #endif
            .padding(.top, 12)
            // The staged images are one group: clicking/tapping any of them opens a viewer over all
            // of them, the same way this turn's attachments will page together once the message lands.
            .imagePreview($previewTarget, images: previews, ns: previewNS, store: console.attachments)
            .stagedVideoPlayer($playingVideo)
        }
    }

    @ViewBuilder
    private func attachmentChip(_ att: PendingAttachment, previews: [PreviewImage]) -> some View {
        if let data = att.previewImageData, let image = PlatformImage(data: data) {
            ComposerImageChip(
                att: att,
                image: image,
                previewNS: previewNS,
                onPreview: tapAction(att, in: previews),
                onRemove: { console.removeAttachment(att) }
            )
        } else if let data = att.videoPosterData, let poster = PlatformImage(data: data) {
            ComposerVideoChip(
                att: att,
                poster: poster,
                onPlay: { if let url = att.localVideoURL { playingVideo = StagedVideo(id: att.id, url: url, title: att.filename) } },
                onRemove: { console.removeAttachment(att) }
            )
        } else {
            ComposerFileCard(att: att, onRemove: { console.removeAttachment(att) })
        }
    }

    /// Opens the pager at this chip's image. Its page number counts image chips alone, which is why
    /// it's looked up in `previews` rather than taken from the enclosing `ForEach` over every
    /// staged attachment — a file chip in front of it would otherwise shift the page by one.
    private func tapAction(_ att: PendingAttachment, in previews: [PreviewImage]) -> () -> Void {
        let index = previews.firstIndex { $0.id == att.id } ?? 0
        return { previewTarget = ImagePreviewTarget(index: index, id: att.id) }
    }
}

private extension PendingAttachment {
    /// Its size, and Drive when that is where it goes; nil for one handed back with no size known.
    func sizeLine(_ l10n: OrbitL10n) -> String? {
        guard byteCount > 0 else { return nil }
        let size = ByteCountFormatter.string(fromByteCount: Int64(byteCount), countStyle: .file)
        return inDrive ? l10n.t(OrbitL10n.Sessions.composerSizeInDrive, ["size": .text(size)]) : size
    }
}

/// A staged file that is no picture or video: a card as tall as their thumbnails, with the icon a sent
/// file has, its name, and its size or what is happening to it (web `.composer-file.is-card`).
private struct ComposerFileCard: View {
    @Environment(\.l10n) private var l10n
    let att: PendingAttachment
    let onRemove: () -> Void

    private var kind: FileKind { FileKind(name: att.filename, mime: att.mimeType) }

    var body: some View {
        HStack(spacing: 9) {
            FileKindIcon(kind: kind, scale: 0.8)
            VStack(alignment: .leading, spacing: 1) {
                Text(att.filename).font(.orbitLabel.weight(.semibold)).truncationMode(.middle)
                HStack(spacing: 5) {
                    if att.isUploading {
                        ProgressView().controlSize(.mini)
                        Text(l10n.t(att.inDrive ? OrbitL10n.Sessions.composerUploadingDrive : OrbitL10n.Sessions.composerUploading))
                    } else {
                        Text(att.sizeLine(l10n) ?? kind.kind)
                    }
                }
                .font(.orbitMeta).foregroundStyle(.secondary)
            }
            .lineLimit(1)
        }
        .padding(.leading, 8).padding(.trailing, 24)
        .frame(maxWidth: 220, alignment: .leading)
        .frame(height: 48)
        // Dark: a step lighter than the box (web `--fill-muted`), so the ✕ shows.
        .background(Color(light: .white, dark: Color(red: 0.22, green: 0.22, blue: 0.235)), in: RoundedRectangle(cornerRadius: 8))
        .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.primary.opacity(0.12)) }
        #if os(macOS)
        .help(att.filename)
        #endif
        .overlay(alignment: .topTrailing) {
            Button(action: onRemove) {
                Image(systemName: "xmark.circle.fill")
                    .font(removeGlyphFont)
                    .foregroundStyle(.white, .black.opacity(0.55))
                    #if os(iOS)
                    // The image chip's enlarged touch target (see `ComposerImageChip`).
                    .frame(width: 30, height: 30)
                    .contentShape(Rectangle())
                    .offset(x: 7, y: -7)
                    #endif
            }
            .buttonStyle(.plain)
            #if os(macOS)
            .padding(2)
            #endif
            .help(l10n.t(OrbitL10n.Sessions.composerRemoveFile))
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerRemoveNamed, ["name": .text(att.filename)]))
        }
    }
}

/// One staged inline image chip in the composer: a 48×48 thumbnail with upload spinner, hover
/// preview affordance on macOS (web parity: `.composer-attach-eye`), click/tap-to-preview, and a
/// corner remove button. Isolated so pointer hover only re-evaluates this chip.
private struct ComposerImageChip: View {
    @Environment(\.l10n) private var l10n
    let att: PendingAttachment
    let image: PlatformImage
    let previewNS: Namespace.ID
    let onPreview: () -> Void
    let onRemove: () -> Void
    #if os(macOS)
    @State private var hovering = false
    #endif

    var body: some View {
        Image(platformImage: image)
            .resizable()
            .scaledToFill()
            .frame(width: 48, height: 48)
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.primary.opacity(0.08)) }
            // While the background upload runs, dim the thumbnail and show a spinner (web
            // parity: the `composer-attach-spin` badge). It clears the instant the id lands.
            .overlay {
                if att.isUploading {
                    RoundedRectangle(cornerRadius: 8).fill(.black.opacity(0.35))
                    #if os(macOS)
                    SpinnerGlyph(color: .white, size: 16) // a Mac's ProgressView takes no tint
                    #else
                    ProgressView().controlSize(.small).tint(.white)
                    #endif
                } else {
                    #if os(macOS)
                    if hovering {
                        RoundedRectangle(cornerRadius: 8).fill(.black.opacity(0.30))
                        Image(systemName: "eye")
                            .font(.orbitSubtext.weight(.semibold))
                            .foregroundStyle(.white)
                    }
                    #endif
                }
            }
            // Click/tap the staged thumbnail to open the viewer before sending (the tiny 48² chip
            // is hard to read otherwise). The remove button is overlaid *after* this, so it stays
            // on top and its clicks aren't captured by the preview.
            .imageTap({
                #if os(macOS)
                hovering = false
                #endif
                onPreview()
            }, sourceID: att.id, ns: previewNS)
            #if os(macOS)
            .onHover { hovering = $0 }
            .help(l10n.t(OrbitL10n.Sessions.composerPreviewImage))
            #endif
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerPreviewNamed, ["name": .text(att.filename)]))
            .accessibilityAddTraits(.isButton)
            .overlay(alignment: .topTrailing) {
                Button(action: onRemove) {
                    Image(systemName: "xmark.circle.fill")
                        .font(removeGlyphFont)
                        .foregroundStyle(.white, .black.opacity(0.55))
                        #if os(iOS)
                        // A .plain button's hit area is only its glyph, so the 11pt caption2 ✕ gave
                        // a ~13pt target — under a third of HIG's 44pt and the composer's hardest
                        // control to tap. Enlarge the *touchable* area to 30pt (glyph stays a small
                        // corner badge) and nudge it up/right so that area reaches into empty space
                        // past the 48pt thumb instead of blanketing the image — a full 44pt box would
                        // cover it and steal its tap-to-preview. macOS (pointer) keeps the tight badge.
                        .frame(width: 30, height: 30)
                        .contentShape(Rectangle())
                        .offset(x: 7, y: -7)
                        #endif
                }
                .buttonStyle(.plain)
                #if os(macOS)
                .padding(2)
                #endif
                .help(l10n.t(OrbitL10n.Sessions.composerRemoveImage))
            }
    }
}

/// One staged video in the composer: its first frame as a 48×48 thumbnail like an image's, with a
/// play badge so it doesn't read as a photo, the upload spinner and the same corner remove button.
/// Tapping it plays the video, as tapping an image opens it.
private struct ComposerVideoChip: View {
    @Environment(\.l10n) private var l10n
    let att: PendingAttachment
    let poster: PlatformImage
    let onPlay: () -> Void
    let onRemove: () -> Void

    var body: some View {
        Image(platformImage: poster)
            .resizable()
            .scaledToFill()
            .frame(width: 48, height: 48)
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.primary.opacity(0.08)) }
            .overlay {
                if att.isUploading {
                    RoundedRectangle(cornerRadius: 8).fill(.black.opacity(0.35))
                    #if os(macOS)
                    SpinnerGlyph(color: .white, size: 16) // a Mac's ProgressView takes no tint
                    #else
                    ProgressView().controlSize(.small).tint(.white)
                    #endif
                } else {
                    Image(systemName: "play.fill")
                        .font(.orbitMeta)
                        .foregroundStyle(.white)
                        .padding(5)
                        .background(.black.opacity(0.45), in: Circle())
                }
            }
            // The remove button is overlaid after this, so its taps aren't taken by the play.
            .contentShape(Rectangle())
            .onTapGesture(perform: onPlay)
            #if os(macOS)
            .help([l10n.t(OrbitL10n.Sessions.composerPlayVideo), att.sizeLine(l10n)].compactMap { $0 }.joined(separator: " · "))
            #endif
            .accessibilityElement()
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerPlayNamed, ["name": .text(att.filename)]))
            .accessibilityAddTraits(.isButton)
            .overlay(alignment: .topTrailing) {
                Button(action: onRemove) {
                    Image(systemName: "xmark.circle.fill")
                        .font(removeGlyphFont)
                        .foregroundStyle(.white, .black.opacity(0.55))
                        #if os(iOS)
                        // The image chip's enlarged touch target (see `ComposerImageChip`).
                        .frame(width: 30, height: 30)
                        .contentShape(Rectangle())
                        .offset(x: 7, y: -7)
                        #endif
                }
                .buttonStyle(.plain)
                #if os(macOS)
                .padding(2)
                #endif
                .help(l10n.t(OrbitL10n.Sessions.composerRemoveVideo))
                .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerRemoveNamed, ["name": .text(att.filename)]))
            }
    }
}

#if os(iOS)
private extension NSAttributedString.Key {
    static let orbitComposerRef = NSAttributedString.Key("io.orbitd.composerRef")
}

/// TextKit 1 layout manager that draws each picked `@` / `#` reference's kind icon over its
/// unpainted sigil inside `GrowingTextEditor` — blue text after its kind's icon, with no pill
/// (web `.composer-chip` parity) — without altering caret alignment or IME composition.
private final class ComposerChipLayoutManager: NSLayoutManager {
    var chipColor: UIColor = .systemBlue
    /// Gap between the kind's icon and the first letter of the reference's title (web: 2–3px).
    static let iconGap: CGFloat = 3

    static func symbolImage(for kind: ComposerReferenceKind, font: UIFont, color: UIColor) -> UIImage? {
        let symbolFont = UIFont.systemFont(ofSize: max(11, round(font.pointSize * 0.85)), weight: .regular)
        let config = UIImage.SymbolConfiguration(font: symbolFont)
        return UIImage(systemName: kind.symbolName, withConfiguration: config)?
            .withTintColor(color, renderingMode: .alwaysOriginal)
    }

    static func iconWidth(for kind: ComposerReferenceKind, font: UIFont) -> CGFloat {
        let symbolFont = UIFont.systemFont(ofSize: max(11, round(font.pointSize * 0.85)), weight: .regular)
        let config = UIImage.SymbolConfiguration(font: symbolFont)
        return UIImage(systemName: kind.symbolName, withConfiguration: config)?.size.width ?? symbolFont.pointSize
    }

    override func drawBackground(forGlyphRange glyphsToShow: NSRange, at origin: CGPoint) {
        super.drawBackground(forGlyphRange: glyphsToShow, at: origin)
        guard let storage = textStorage, UIGraphicsGetCurrentContext() != nil else { return }
        let charRange = characterRange(forGlyphRange: glyphsToShow, actualGlyphRange: nil)
        guard charRange.length > 0 else { return }

        storage.enumerateAttribute(.orbitComposerRef, in: charRange, options: []) { value, attrRange, _ in
            guard let raw = value as? String,
                  let kind = ComposerReferenceKind(rawValue: raw),
                  attrRange.length > 0 else { return }
            let sigilGlyph = glyphIndexForCharacter(at: attrRange.location)
            guard sigilGlyph < numberOfGlyphs,
                  let container = textContainer(forGlyphAt: sigilGlyph, effectiveRange: nil) else { return }
            let font = (storage.attribute(.font, at: attrRange.location, effectiveRange: nil) as? UIFont)
                ?? UIFont.preferredFont(forTextStyle: .body)
            guard let icon = Self.symbolImage(for: kind, font: font, color: chipColor) else { return }

            let lineFrag = lineFragmentRect(forGlyphAt: sigilGlyph, effectiveRange: nil)
            let sigilLoc = location(forGlyphAt: sigilGlyph)
            let sigilStartX = lineFrag.origin.x + sigilLoc.x
            let slotRightX: CGFloat
            if sigilGlyph + 1 < numberOfGlyphs {
                let nextLine = lineFragmentRect(forGlyphAt: sigilGlyph + 1, effectiveRange: nil)
                if abs(nextLine.origin.y - lineFrag.origin.y) < 1 {
                    slotRightX = nextLine.origin.x + location(forGlyphAt: sigilGlyph + 1).x
                } else {
                    slotRightX = boundingRect(forGlyphRange: NSRange(location: sigilGlyph, length: 1), in: container).maxX
                }
            } else {
                slotRightX = boundingRect(forGlyphRange: NSRange(location: sigilGlyph, length: 1), in: container).maxX
            }

            let iconX = max(origin.x + sigilStartX, origin.x + slotRightX - Self.iconGap - icon.size.width)
            let baselineY = origin.y + lineFrag.origin.y + sigilLoc.y
            let iconY = baselineY - (font.capHeight + icon.size.height) / 2
            icon.draw(in: CGRect(origin: CGPoint(x: iconX, y: iconY), size: icon.size))
        }
    }
}

/// A `UITextView`-backed multiline input that grows with its content up to `maxLines`, then scrolls
/// internally. The iOS composer needs this because SwiftUI's `TextField(axis: .vertical)` grows only
/// intermittently as text soft-wraps: its reported height lags a layout pass, so a wrapped line —
/// most visibly with CJK text, which wraps mid-run rather than at spaces — often fails to push the box
/// taller until the next keystroke. `UITextView` lays out its text synchronously, so measuring it each
/// change tracks the wrapped height reliably (web-composer parity). Focus is two-way: an external
/// `isEditing = true` (autofocus, a reply, a slash pick) makes it first responder, and begin/end
/// editing report back so the composer box's focus ring follows.
private struct GrowingTextEditor: UIViewRepresentable {
    @Binding var text: String
    let placeholder: String
    let maxLines: Int
    @Binding var isEditing: Bool
    /// Picked inline `@` / `#` references rendered as rounded pills and deleted atomically on Backspace.
    var refs: [String: ComposerPickedReference] = [:]
    /// One-shot caret offset requested after inserting a picked chip from the `@` menu.
    var pendingCaretUTF16: Int? = nil
    var onConsumePendingCaret: () -> Void = {}
    /// Reports `(caretUTF16, isComposingIME)` on text or selection changes.
    var onCaretChange: (Int, Bool) -> Void = { _, _ in }
    /// Reports pasted plain text so Orbit page URLs can resolve into inline chips.
    var onPasteText: (String) -> Void = { _ in }
    /// The guess the empty field offers (`PromptSuggestionLine` draws it), nil when there is none.
    /// While there is one, a double-tap on the field takes it with `useSuggestion`, and so does
    /// VoiceOver's "Use suggestion" action: VoiceOver's own double-tap is its "activate".
    var suggestion: String? = nil
    var useSuggestion: () -> Void = {}
    /// The reader's language, for what VoiceOver says of the suggestion.
    let l10n: OrbitL10n

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> PlaceholderTextView {
        // Explicit TextKit 1 stack (`NSTextStorage` + `ComposerChipLayoutManager` + `NSTextContainer`)
        // so `sizeThatFits` measures wrapped height synchronously AND inline reference chips draw
        // rounded pill underlays without altering glyph metrics.
        let storage = NSTextStorage()
        let layoutManager = ComposerChipLayoutManager()
        let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        container.widthTracksTextView = true
        container.lineFragmentPadding = 0
        layoutManager.addTextContainer(container)
        storage.addLayoutManager(layoutManager)

        let view = PlaceholderTextView(frame: .zero, textContainer: container)
        view.chipLayoutManager = layoutManager
        view.delegate = context.coordinator
        view.font = UIFont.preferredFont(forTextStyle: .body)   // matches Font.orbitControl (.body) on iOS
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = .clear
        view.textColor = .label
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        // Height is driven by `sizeThatFits` (capped at maxLines); scrolling stays on so the text
        // scrolls within that cap once it's exceeded rather than clipping.
        view.isScrollEnabled = true
        view.placeholderLabel.font = view.font
        // Follows the text size as the field does, so a smaller `.dynamicTypeSize` around the composer (the iPad's
        // wiki chat card) shrinks the placeholder with the typed text.
        view.placeholderLabel.adjustsFontForContentSizeCategory = true
        view.onPasteText = { [weak coordinator = context.coordinator] pasted in
            coordinator?.parent.onPasteText(pasted)
        }
        // Off until a suggestion is on offer (`updateUIView`). The field's own taps wait on it then
        // (the coordinator's delegate, below); its touches still reach it as they always have.
        let doubleTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.doubleTapped(_:)))
        doubleTap.numberOfTapsRequired = 2
        doubleTap.delaysTouchesEnded = false
        doubleTap.isEnabled = false
        doubleTap.delegate = context.coordinator
        view.addGestureRecognizer(doubleTap)
        context.coordinator.doubleTap = doubleTap
        return view
    }

    func updateUIView(_ view: PlaceholderTextView, context: Context) {
        context.coordinator.parent = self
        view.onPasteText = { [weak coordinator = context.coordinator] pasted in
            coordinator?.parent.onPasteText(pasted)
        }
        let consumeCaret = context.coordinator.syncTextAndChips(
            in: view,
            text: text,
            refs: refs,
            pendingCaretUTF16: pendingCaretUTF16
        )
        if consumeCaret {
            DispatchQueue.main.async { [weak coordinator = context.coordinator] in
                coordinator?.parent.onConsumePendingCaret()
            }
        }
        view.placeholderLabel.text = placeholder
        view.placeholderLabel.isHidden = !text.isEmpty
        view.setNeedsLayout()
        context.coordinator.doubleTap?.isEnabled = suggestion != nil
        view.accessibilityHint = suggestion.map {
            l10n.t(OrbitL10n.Sessions.composerSuggestionReply, ["text": .text($0)])
        }
        view.accessibilityCustomActions = suggestion == nil ? nil : [context.coordinator.useAction]
        // Drive focus from the binding, but never fight the field's own responder state. Not from
        // inside this update: a responder change runs SwiftUI's own focus bookkeeping, which re-enters
        // the graph mid-update. Called here from a background scene update (device locked with the
        // composer focused), that kept the main thread busy until the watchdog killed the app
        // (0x8BADF00D in -[UITextView becomeFirstResponder]). So it waits for the next turn of the
        // main loop and for a scene in the foreground (a background one is skipped; the next update applies it).
        if isEditing != view.isFirstResponder {
            DispatchQueue.main.async { [weak view, weak coordinator = context.coordinator] in
                guard let view, let coordinator else { return }
                let editing = coordinator.parent.isEditing
                let scene = view.window?.windowScene?.activationState
                if editing, !view.isFirstResponder,
                   scene == .foregroundActive || scene == .foregroundInactive {
                    view.becomeFirstResponder()
                } else if !editing, view.isFirstResponder {
                    view.resignFirstResponder()
                }
            }
        }
    }

    /// Height for the proposed width, capped at `maxLines`. `UITextView.sizeThatFits` measures the
    /// wrapped text from its layout manager, so this is the reliable growth the vertical TextField lacks.
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: PlaceholderTextView, context: Context) -> CGSize? {
        let width = proposal.width ?? uiView.bounds.width
        guard width.isFinite, width > 0 else { return nil }
        let fit = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let line = uiView.font?.lineHeight ?? UIFont.preferredFont(forTextStyle: .body).lineHeight
        return CGSize(width: width, height: ceil(min(fit.height, line * CGFloat(maxLines))))
    }

    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
        var parent: GrowingTextEditor
        weak var doubleTap: UITapGestureRecognizer?
        private var isApplyingStyling = false
        private var lastStyledText = ""
        private var lastStyledRefs: [String: ComposerPickedReference] = [:]
        lazy var useAction = UIAccessibilityCustomAction(
            name: self.parent.l10n.t(OrbitL10n.Sessions.composerSuggestionUseAction)) { [weak self] _ in
            guard let self, self.parent.suggestion != nil else { return false }
            self.parent.useSuggestion()
            return true
        }
        init(_ parent: GrowingTextEditor) { self.parent = parent }

        /// Synchronize external text updates and inline chip attributes while keeping active CJK /
        /// Pinyin IME marked text strictly untouched. Returns `true` when `pendingCaretUTF16` was consumed.
        func syncTextAndChips(
            in view: PlaceholderTextView,
            text: String,
            refs: [String: ComposerPickedReference],
            pendingCaretUTF16: Int?
        ) -> Bool {
            // Never mutate textStorage attributes while an IME composition session has marked text.
            if view.markedTextRange != nil, view.text == text {
                return false
            }
            let textChanged = view.text != text
            let styleChanged = textChanged || lastStyledText != text || lastStyledRefs != refs
            guard styleChanged || pendingCaretUTF16 != nil else { return false }

            isApplyingStyling = true
            defer { isApplyingStyling = false }

            let baseFont = UIFont.preferredFont(forTextStyle: .body, compatibleWith: view.traitCollection)
            let chipColor = view.tintColor ?? .systemBlue
            view.chipLayoutManager?.chipColor = chipColor

            let previousSelection = view.selectedRange
            if textChanged {
                view.text = text
            }
            if styleChanged {
                applyChipAttributes(to: view, text: text, refs: refs, font: baseFont, chipColor: chipColor)
                lastStyledText = text
                lastStyledRefs = refs
                view.invalidateIntrinsicContentSize()
            }

            let maxOffset = (text as NSString).length
            let targetSelection: NSRange
            let consumedCaret: Bool
            if let pendingCaretUTF16 {
                targetSelection = NSRange(location: max(0, min(pendingCaretUTF16, maxOffset)), length: 0)
                consumedCaret = true
            } else if textChanged {
                targetSelection = NSRange(location: maxOffset, length: 0)
                consumedCaret = false
            } else {
                let loc = max(0, min(previousSelection.location, maxOffset))
                let len = max(0, min(previousSelection.length, maxOffset - loc))
                targetSelection = NSRange(location: loc, length: len)
                consumedCaret = false
            }
            if view.selectedRange != targetSelection {
                view.selectedRange = targetSelection
            }
            view.typingAttributes = [.font: baseFont, .foregroundColor: UIColor.label]
            return consumedCaret
        }

        private func applyChipAttributes(
            to view: PlaceholderTextView,
            text: String,
            refs: [String: ComposerPickedReference],
            font: UIFont,
            chipColor: UIColor
        ) {
            let storage = view.textStorage
            let fullRange = NSRange(location: 0, length: storage.length)
            guard fullRange.length > 0 else { return }
            storage.beginEditing()
            storage.setAttributes([.font: font, .foregroundColor: UIColor.label], range: fullRange)
            if !refs.isEmpty {
                for seg in ComposerReferences.segments(in: text, refs: refs) {
                    guard case .ref(_, let kind, let r) = seg,
                          r.length >= 2,
                          NSMaxRange(r) <= storage.length else { continue }
                    // Hide the `@`/`#` sigil and reserve room for the kind's icon via kerning on
                    // that single character; the title renders in the link colour with no pill.
                    let sigilRange = NSRange(location: r.location, length: 1)
                    let titleRange = NSRange(location: r.location + 1, length: r.length - 1)
                    let sigilWidth = (String(kind.sigil) as NSString).size(withAttributes: [.font: font]).width
                    let desiredSlot = ComposerChipLayoutManager.iconWidth(for: kind, font: font)
                        + ComposerChipLayoutManager.iconGap
                    let extraKern = max(0, ceil(desiredSlot - sigilWidth))
                    var sigilAttrs: [NSAttributedString.Key: Any] = [
                        .foregroundColor: UIColor.clear,
                        .orbitComposerRef: kind.rawValue,
                    ]
                    if extraKern > 0 {
                        sigilAttrs[.kern] = extraKern
                    }
                    storage.addAttributes(sigilAttrs, range: sigilRange)
                    storage.addAttributes([.foregroundColor: chipColor], range: titleRange)
                }
            }
            storage.endEditing()
            view.setNeedsDisplay()
        }

        @objc func doubleTapped(_ recognizer: UITapGestureRecognizer) {
            guard recognizer.state == .ended, parent.suggestion != nil else { return }
            parent.useSuggestion()
        }

        // While a guess is on offer, the field's own taps wait to see whether a second one follows. A
        // first tap that raised the keyboard at once would lift the composer with it, and the second
        // would land on the keyboard (typing a key or a candidate) instead of the field; a second tap
        // the field took too would drop the caret into the words just filled in, or open the edit
        // menu. So the keyboard comes up a double-tap interval late then. The field's own taps are not
        // all `UITapGestureRecognizer`s — on iOS 26 its single tap is a `UITextMultiTapRecognizer`,
        // which won the second tap on a CI run — so any of its gestures named for a tap waits too.
        // Held back, the multi-tap still focuses the field but no longer toggles the edit menu: while a
        // guess is on offer, Paste into the empty field is a press and hold (the loupe's, untouched).
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            guard gestureRecognizer === doubleTap, let field = gestureRecognizer.view,
                  other.view?.isDescendant(of: field) == true else { return false }
            return other is UITapGestureRecognizer || NSStringFromClass(type(of: other)).contains("Tap")
        }

        // And whatever of the field's own does begin (its loupe, a scroll) never stops the double-tap.
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            gestureRecognizer === doubleTap
        }

        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText replacement: String) -> Bool {
            // Single-tap atomic Backspace deletion of a picked chip + its trailing space.
            guard replacement.isEmpty,
                  range.length == 1,
                  view.markedTextRange == nil,
                  view.selectedRange.length == 0,
                  !parent.refs.isEmpty,
                  let current = view.text,
                  let delRange = ComposerReferences.chipDeletionRange(
                      in: current,
                      refs: parent.refs,
                      caretUTF16: range.location + 1
                  ),
                  delRange.length > 1,
                  NSMaxRange(delRange) <= (current as NSString).length else {
                return true
            }

            let updated = (current as NSString).replacingCharacters(in: delRange, with: "")
            let placeholderView = view as? PlaceholderTextView
            isApplyingStyling = true
            view.text = updated
            if let placeholderView {
                let baseFont = UIFont.preferredFont(forTextStyle: .body, compatibleWith: view.traitCollection)
                let chipColor = placeholderView.tintColor ?? .systemBlue
                placeholderView.chipLayoutManager?.chipColor = chipColor
                applyChipAttributes(to: placeholderView, text: updated, refs: parent.refs, font: baseFont, chipColor: chipColor)
                lastStyledText = updated
                lastStyledRefs = parent.refs
            }
            view.selectedRange = NSRange(location: delRange.location, length: 0)
            view.typingAttributes = [
                .font: UIFont.preferredFont(forTextStyle: .body, compatibleWith: view.traitCollection),
                .foregroundColor: UIColor.label,
            ]
            isApplyingStyling = false

            parent.text = updated
            placeholderView?.placeholderLabel.isHidden = !updated.isEmpty
            parent.onCaretChange(delRange.location, false)
            view.invalidateIntrinsicContentSize()
            return false
        }

        func textViewDidChange(_ view: UITextView) {
            guard !isApplyingStyling else { return }
            let current = view.text ?? ""
            let composing = view.markedTextRange != nil
            if parent.text != current { parent.text = current }
            if !composing, let placeholderView = view as? PlaceholderTextView, !parent.refs.isEmpty {
                isApplyingStyling = true
                let sel = view.selectedRange
                let baseFont = UIFont.preferredFont(forTextStyle: .body, compatibleWith: view.traitCollection)
                let chipColor = placeholderView.tintColor ?? .systemBlue
                placeholderView.chipLayoutManager?.chipColor = chipColor
                applyChipAttributes(to: placeholderView, text: current, refs: parent.refs, font: baseFont, chipColor: chipColor)
                lastStyledText = current
                lastStyledRefs = parent.refs
                view.selectedRange = sel
                view.typingAttributes = [.font: baseFont, .foregroundColor: UIColor.label]
                isApplyingStyling = false
            }
            (view as? PlaceholderTextView)?.placeholderLabel.isHidden = !current.isEmpty
            parent.onCaretChange(view.selectedRange.location, composing)
            // Nudge SwiftUI to re-run `sizeThatFits` so the box tracks the new line count immediately.
            view.invalidateIntrinsicContentSize()
        }
        func textViewDidChangeSelection(_ view: UITextView) {
            guard !isApplyingStyling else { return }
            parent.onCaretChange(view.selectedRange.location, view.markedTextRange != nil)
        }
        func textViewDidBeginEditing(_ view: UITextView) {
            if !parent.isEditing { parent.isEditing = true }
            parent.onCaretChange(view.selectedRange.location, view.markedTextRange != nil)
        }
        func textViewDidEndEditing(_ view: UITextView) {
            if parent.isEditing { parent.isEditing = false }
        }
    }
}

/// A `UITextView` with a leading placeholder label (UIKit has none built in), laid out to sit exactly
/// where typed text begins given the zeroed text-container insets.
private final class PlaceholderTextView: UITextView {
    let placeholderLabel = UILabel()
    weak var chipLayoutManager: ComposerChipLayoutManager?
    var onPasteText: ((String) -> Void)?

    override init(frame: CGRect, textContainer: NSTextContainer?) {
        super.init(frame: frame, textContainer: textContainer)
        placeholderLabel.numberOfLines = 0
        placeholderLabel.textColor = .placeholderText
        addSubview(placeholderLabel)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func tintColorDidChange() {
        super.tintColorDidChange()
        chipLayoutManager?.chipColor = tintColor ?? .systemBlue
        setNeedsDisplay()
    }

    override func paste(_ sender: Any?) {
        let pasted = UIPasteboard.general.string
        super.paste(sender)
        if let pasted, !pasted.isEmpty {
            DispatchQueue.main.async { [weak self] in
                self?.onPasteText?(pasted)
            }
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let available = max(bounds.width - textContainerInset.left - textContainerInset.right, 0)
        let size = placeholderLabel.sizeThatFits(CGSize(width: available, height: .greatestFiniteMagnitude))
        placeholderLabel.frame = CGRect(x: textContainerInset.left, y: textContainerInset.top,
                                        width: available, height: size.height)
    }
}
#endif

/// Whose quota the detail's windows are: one of the runner's Codex accounts, where it has several.
/// `note` says how a new session came to it when nothing picked one.
struct PlanUsageAccount {
    let label: String
    let note: String?
}

/// Compact plan-usage pill for the composer footer. Limit items mirror Codex TUI,
/// while percentages retain Orbit's percent-consumed semantics.
/// The footer's plan usage: the runner's snapshot, the model whose quota the gauge reads
/// (`bindingRow(model:)`), whose account it is, and the console that can spend a Codex reset credit.
struct FooterPlanUsage {
    let usage: PlanUsageSnapshot
    let model: String
    let account: PlanUsageAccount?
    let resetConsole: ConsoleModel?
    var onSignIn: () -> Void = {}

    /// The row the footer's bar draws, nil when the snapshot has none for this model.
    var row: PlanUsageRow? { usage.bindingRow(model: model) }
}

/// Pulsing dot on the composer's Plan usage pill while a Codex reset-credit operation is under way
/// (web `.composer-usage-resetting`).
private struct PlanUsageResettingDot: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dimmed = false

    var body: some View {
        Circle()
            .fill(Color.accentColor)
            .frame(width: 6, height: 6)
            .opacity(reduceMotion ? 1 : (dimmed ? 0.35 : 1))
            .accessibilityHidden(true)
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(.easeInOut(duration: 0.6).repeatForever(autoreverses: true)) {
                    dimmed = true
                }
            }
    }
}

#if os(macOS)
/// Shows a pointing hand cursor on macOS 15+ (web `cursor: pointer`).
private struct MacPointingHandCursor: ViewModifier {
    func body(content: Content) -> some View {
        if #available(macOS 15.0, *) {
            content.pointerStyle(.link)
        } else {
            content
        }
    }
}
#endif

struct PlanUsageIndicator: View {
    @Environment(\.l10n) private var l10n
    let plan: FooterPlanUsage
    /// Whether a phone's context gauge draws this bar inside its own button (board
    /// composer-usage-tap): then this one draws nothing there.
    var foldsIntoContext = false
    @State private var showDetail = false
    #if os(macOS)
    @State private var hovering = false
    @FocusState private var isFocused: Bool
    @State private var popoverID = UUID()
    #endif
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    /// See `ComposerFooterDetailLayout.showsGaugeNumbers`.
    private var gaugeShowsNumber: Bool {
        #if os(iOS)
        ComposerFooterDetailLayout.showsGaugeNumbers(horizontalSizeClass: horizontalSizeClass)
        #else
        true
        #endif
    }

    private var resetting: Bool {
        plan.resetConsole?.codexResetBusy == true
            || plan.resetConsole?.codexResetOperation?.isActive == true
    }

    private var pillSpacing: CGFloat {
        #if os(macOS)
        6
        #else
        5
        #endif
    }

    var body: some View {
        if let row = plan.row, !(foldsIntoContext && !gaugeShowsNumber) {
            let reading = ComposerWords(l10n).reading(row)
            Button {
                #if os(macOS)
                OrbitHoverPopoverController.shared.triggerClicked(id: popoverID)
                #else
                showDetail.toggle()
                #endif
            } label: {
                HStack(spacing: pillSpacing) {
                    UsageBar(percent: row.percent, warn: row.remaining ? row.nearLimit : nil, spent: row.spent)
                        .frame(width: gaugeShowsNumber ? 26 : 20, height: 4)
                    if gaugeShowsNumber {
                        // fixedSize keeps the pill at its ideal width: an unbounded Text is the most
                        // flexible view in the toolbar, so without this a tight row wraps "12%" onto
                        // two lines instead of truncating the (lineLimit-1) model name.
                        #if os(macOS)
                        Text(verbatim: reading)
                            .font(.orbitMeta)
                            .monospacedDigit()
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .fixedSize()
                        #else
                        Text(verbatim: reading).foregroundStyle(.secondary).fixedSize()
                        #endif
                    }
                    if resetting {
                        PlanUsageResettingDot()
                    }
                }
                #if os(macOS)
                .padding(.horizontal, 6)
                .frame(minHeight: 24)
                .background(
                    (hovering || showDetail || isFocused) ? OrbitTokens.Palette.bgHover : Color.clear,
                    in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                )
                // A plain button on macOS hit-tests only drawn pixels unless given a contentShape;
                // without this, clicks above/below the 4pt bar or in the gap next to the percent drop.
                .contentShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                #else
                .contentShape(Rectangle())
                #endif
            }
            .buttonStyle(.plain)
            #if os(macOS)
            .focused($isFocused)
            .onHover { hovering = $0 }
            .modifier(MacPointingHandCursor())
            #else
            .help(l10n.t(OrbitL10n.Sessions.composerPlanUsageReading, ["reading": .text(reading)]))
            #endif
            .accessibilityLabel(l10n.t(resetting ? OrbitL10n.Sessions.composerPlanUsageResetting
                                       : OrbitL10n.Sessions.composerPlanUsageReading, ["reading": .text(reading)]))
            #if os(macOS)
            .modifier(PlanUsageDetailPresentation(isPresented: $showDetail, popoverID: popoverID,
                                                   usage: plan.usage, model: plan.model, account: plan.account,
                                                   resetConsole: plan.resetConsole,
                                                   onSignIn: plan.onSignIn))
            #else
            .modifier(PlanUsageDetailPresentation(isPresented: $showDetail, usage: plan.usage, model: plan.model,
                                                   account: plan.account, resetConsole: plan.resetConsole,
                                                   onSignIn: plan.onSignIn))
            #endif
        }
    }
}

/// 94_000 → "94k", 1_000_000 → "1M". Compact token count for the context gauge. Context
/// windows are whole millions and tokens never exceed the window, so integer M suffices.
private func fmtTokens(_ n: Int) -> String {
    if n >= 1_000_000 { return "\(n / 1_000_000)M" }
    if n >= 1000 { return "\(Int((Double(n) / 1000).rounded()))k" }
    return "\(n)"
}

/// Context-window gauge for the composer footer: a mini donut ring (a distinct silhouette from the
/// plan-usage bar) + percent of the model's context window filled by the latest turn; tapping shows the token
/// counts. Distinct from plan usage — that's the subscription rate limit, this is the session's
/// live context occupancy (the figure Claude Code's own gauge shows).
struct ContextWindowIndicator: View {
    @Environment(\.l10n) private var l10n
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    /// See `ComposerFooterDetailLayout.showsGaugeNumbers`.
    private var gaugeShowsNumber: Bool {
        #if os(iOS)
        ComposerFooterDetailLayout.showsGaugeNumbers(horizontalSizeClass: horizontalSizeClass)
        #else
        true
        #endif
    }
    let tokens: Int
    /// The window this session reported alongside its tokens, when it did — the runner reads it
    /// off the CLI that produced the count, so the pair describes one model at one moment.
    let reportedWindow: Int?
    let model: String
    let provider: String
    let modelCatalog: RunnerModelCatalog?
    /// Configured providers' model rows carry their own context windows (from the control plane).
    let configured: [ConfiguredProvider]
    /// Why there will never be a reading: an engine that does not report context use (Cursor CLI over
    /// ACP, contract §4.1), in a sentence. Never a 0% or a token count then — a dashed empty ring.
    var unavailable: String? = nil
    /// The model the session runs, as the chip names it, for a row of its own under the reading — what
    /// the context is of, when there is no number to read (Cursor CLI, board iOS 5 ④).
    var modelLine: String? = nil
    /// Compact and Start a new coordinator, under the reading (boards 01 and 03).
    var actions = ContextActions()
    /// The session's plan usage. A phone's footer has room for neither number, and two gauges a few
    /// points wide are hard to hit, so there this button carries the plan bar beside the ring and its
    /// sheet reads both (board composer-usage-tap); elsewhere the plan has its own gauge.
    var plan: FooterPlanUsage? = nil
    @State private var showDetail = false
    #if os(macOS)
    @State private var hovering = false
    @FocusState private var isFocused: Bool
    @State private var popoverID = UUID()
    #endif

    /// The plan row this button draws, only where it carries the plan (a phone).
    private var foldedPlanRow: PlanUsageRow? { gaugeShowsNumber ? nil : plan?.row }
    /// The waits the confirm names, once read: non-nil is the confirm on screen (board 02 ①; a system
    /// Alert on a phone, board 03 iOS 2).
    @State private var confirmWaits: [CoordinatorPendingWait]?

    private var window: Int? {
        reportedWindow ?? AgentDefaults.contextWindow(for: model, catalog: modelCatalog,
                                                      configured: configured, provider: provider)
    }
    /// No reading until the engine reports occupancy — a fresh session, or a first turn still
    /// running. "0%" would claim the window is empty when it is in fact filling (web parity).
    private var known: Bool { tokens > 0 }
    /// The window can be missing on its own: nobody has reported one for this model. Then there is
    /// no percentage to show — the count is still a fact, dividing it by a guess is not (web
    /// parity).
    private var sized: Bool { (window ?? 0) > 0 }
    private var pct: Int {
        known && sized ? min(100, Int((Double(tokens) / Double(window!) * 100).rounded())) : 0
    }
    private var headline: String { !known ? "—" : sized ? "\(pct)%" : fmtTokens(tokens) }

    var body: some View {
        let planRow = foldedPlanRow
        Button {
            #if os(macOS)
            OrbitHoverPopoverController.shared.triggerClicked(id: popoverID)
            #else
            showDetail.toggle()
            #endif
        } label: {
            #if os(macOS)
            HStack(spacing: 6) {
                UsageRing(percent: pct, unavailable: unavailable != nil)
                    .frame(width: 14, height: 14)
                Text(headline)
                    .font(.orbitMeta)
                    .monospacedDigit()
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize()
            }
            .padding(.horizontal, 6)
            .frame(minHeight: 24)
            .background(
                (hovering || showDetail || isFocused) ? OrbitTokens.Palette.bgHover : Color.clear,
                in: RoundedRectangle(cornerRadius: 6, style: .continuous)
            )
            .fixedSize()
            .contentShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
            #else
            HStack(spacing: gaugeShowsNumber ? 5 : planRow == nil ? 6 : 3) {
                if let planRow {
                    UsageBar(percent: planRow.percent, warn: planRow.remaining ? planRow.nearLimit : nil,
                             spent: planRow.spent)
                        .frame(width: 24, height: 5)
                }
                UsageRing(percent: pct, unavailable: unavailable != nil)
                    .frame(width: gaugeShowsNumber ? 14 : 16, height: gaugeShowsNumber ? 14 : 16)
                if gaugeShowsNumber {
                    // See PlanUsageIndicator: pin the pill to its ideal width so a tight toolbar
                    // never wraps the "%" onto a second line.
                    Text(headline).foregroundStyle(.secondary).fixedSize()
                }
            }
            // With the plan bar in it, the pair sits close inside a hairline capsule, so the two
            // read as one control without a fill no other footer control has (board
            // composer-usage-tap 03, option C).
            .padding(.horizontal, planRow == nil ? 0 : 7)
            .frame(height: planRow == nil ? nil : 26)
            .overlay {
                if planRow != nil { Capsule().strokeBorder(.separator, lineWidth: 0.5) }
            }
            // A phone's gauge is a 32pt-tall target like + and Send beside it, never narrower than
            // it is tall.
            .frame(minWidth: gaugeShowsNumber ? nil : 32, minHeight: gaugeShowsNumber ? nil : 32)
            // A min-only frame lets a full toolbar squeeze it down to 32pt, narrower than the bar,
            // ring and capsule inside it, which then draw over the model name and ✦ Optimize. Pinned
            // to its ideal width, the gauge holds its room and the model name truncates instead.
            .fixedSize()
            // The ring is only a stroke — dashed when there is no reading — and a plain button takes
            // a tap only where it draws: the whole gauge opens the detail, its hollow centre too.
            .contentShape(Rectangle())
            #endif
        }
        .buttonStyle(.plain)
        #if os(macOS)
        .focused($isFocused)
        .onHover { hovering = $0 }
        .modifier(MacPointingHandCursor())
        #else
        .help(accessibilityText)
        #endif
        .accessibilityLabel(accessibilityText)
        #if os(macOS)
        .modifier(ContextWindowDetailPresentation(isPresented: $showDetail, popoverID: popoverID,
                                                  tokens: tokens, window: window, pct: pct,
                                                  known: known, unavailable: unavailable, modelLine: modelLine,
                                                  actions: actions, plan: planRow == nil ? nil : plan,
                                                  startNewCoordinator: startNewCoordinator))
        #else
        .modifier(ContextWindowDetailPresentation(isPresented: $showDetail, tokens: tokens, window: window, pct: pct,
                                                  known: known, unavailable: unavailable, modelLine: modelLine,
                                                  actions: actions, plan: planRow == nil ? nil : plan,
                                                  startNewCoordinator: startNewCoordinator))
        #endif
        .modifier(CoordinatorHandoffConfirmPresentation(waits: $confirmWaits, actions: actions))
    }

    /// Start a new coordinator: the panel goes, the waits are read, and the confirm asks — it never
    /// hands over on the press itself (board 01 ②).
    private func startNewCoordinator() {
        showDetail = false
        Task {
            let waits = await actions.pendingWaits()
            #if os(iOS)
            // An Alert cannot come up while the sheet it replaces is still leaving.
            try? await Task.sleep(for: .milliseconds(450))
            #endif
            confirmWaits = waits
        }
    }

    /// Both readings when the button carries the plan bar, the plan's first as it draws first.
    private var accessibilityText: String {
        guard let planRow = foldedPlanRow else { return helpText }
        return l10n.t(OrbitL10n.Sessions.composerPlanUsageAnd,
                      ["reading": .text(ComposerWords(l10n).reading(planRow)), "context": .text(helpText)])
    }

    private var helpText: String {
        if unavailable != nil { return l10n.t(OrbitL10n.Sessions.composerContextUnavailable) }
        guard known else {
            guard let window, window > 0 else { return l10n.t(OrbitL10n.Sessions.composerContextNotReported) }
            return l10n.t(OrbitL10n.Sessions.composerContextNotReportedWindow, ["window": .text(fmtTokens(window))])
        }
        guard let window, window > 0 else {
            return l10n.t(OrbitL10n.Sessions.composerContextTokensDot, ["tokens": .text(fmtTokens(tokens))])
        }
        return l10n.t(OrbitL10n.Sessions.composerContextUsedOf,
                      ["percent": .number(pct), "tokens": .text(fmtTokens(tokens)), "window": .text(fmtTokens(window))])
    }
}

#if os(iOS)
/// One presentation policy for the composer's two tappable footer metrics. Keeping the breakpoint
/// and width here prevents Context and Plan usage from drifting back to different iPad behaviour.
private enum ComposerFooterDetailLayout {
    static let popoverWidth: CGFloat = 320

    static func usesPopover(horizontalSizeClass: UserInterfaceSizeClass?) -> Bool {
        horizontalSizeClass == .regular
    }

    /// Whether the two gauges print their numbers beside their shapes. A phone's toolbar has room
    /// for the shapes only — the ring and the bar still say how full they are, and the number is a
    /// tap away in their detail and read out by their accessibility label — while a regular-width
    /// iPad (and macOS) keeps it. Web parity: `.composer-usage-pct` is hidden at ≤600px.
    static func showsGaugeNumbers(horizontalSizeClass: UserInterfaceSizeClass?) -> Bool {
        horizontalSizeClass == .regular
    }
}
#endif

/// Presents the context-window detail with the same adaptive rule as plan usage: macOS and
/// regular-width iPad layouts use a content-sized anchored popover, while compact iOS layouts use
/// a fitted bottom sheet. The iPad popover leaves its arrow edge unconstrained because this control
/// sits against the bottom-trailing safe area and the system must place the panel above it.
private struct ContextWindowDetailPresentation: ViewModifier {
    @Environment(\.l10n) private var l10n
    @Binding var isPresented: Bool
    #if os(macOS)
    let popoverID: UUID
    #endif
    let tokens: Int
    let window: Int?
    let pct: Int
    let known: Bool
    /// An engine that never reports a reading, and why (`ContextWindowIndicator.unavailable`).
    var unavailable: String? = nil
    /// The model row under the reading (`ContextWindowIndicator.modelLine`).
    var modelLine: String? = nil
    /// The action rows under the reading, and what Start a new coordinator does.
    var actions = ContextActions()
    /// The plan usage the phone sheet reads between the context and the actions, when the footer's
    /// button carries the plan bar (`ContextWindowIndicator.plan`).
    var plan: FooterPlanUsage? = nil
    var startNewCoordinator: () -> Void = {}
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    private var sized: Bool { (window ?? 0) > 0 }
    private var reading: String {
        unavailable != nil ? l10n.t(OrbitL10n.Common.unavailable) : !known ? "—" : sized ? "\(pct)%" : fmtTokens(tokens)
    }

    private var actionRows: some View {
        ContextActionRows(actions: actions, pct: pct,
                          dismiss: { isPresented = false }, startNewCoordinator: startNewCoordinator)
    }

    private var readingEmphasized: Bool { unavailable == nil && known && sized && pct >= 75 }
    private var readingTint: Color {
        guard readingEmphasized else { return .secondary }
        return pct >= 90 ? .red : .orange
    }

    private var detail: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                #if os(macOS)
                Text(l10n.t(OrbitL10n.Sessions.composerContextWindow))
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                Spacer()
                Text(reading)
                    .font(.orbitListTitle.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(readingEmphasized ? readingTint : OrbitTokens.Palette.text1)
                #else
                Text(l10n.t(OrbitL10n.Sessions.composerContextWindow)).foregroundStyle(.secondary)
                Spacer()
                Text(reading)
                    .monospacedDigit()
                    .fontWeight(readingEmphasized ? .semibold : .regular)
                    .foregroundStyle(readingEmphasized ? readingTint : Color.primary)
                #endif
            }
            if sized && unavailable == nil {
                #if os(macOS)
                UsageBar(percent: pct, warn: pct >= 75, critical: pct >= 90).frame(height: 6)
                #else
                UsageBar(percent: pct, warn: pct >= 75, critical: pct >= 90).frame(height: 4)
                #endif
            }
            #if os(macOS)
            Text(detailCaption)
                .font(.orbitMeta)
                .foregroundStyle(OrbitTokens.Palette.text4)
            #else
            Text(detailCaption).font(.caption).foregroundStyle(.secondary)
            #endif
            if let modelLine {
                Divider().padding(.vertical, 4)
                HStack {
                    #if os(macOS)
                    Text(l10n.t(OrbitL10n.Sessions.pickerModel))
                        .font(.orbitListSubtitle).foregroundStyle(OrbitTokens.Palette.text3)
                    Spacer()
                    Text(modelLine).font(.orbitListSubtitle).foregroundStyle(OrbitTokens.Palette.text1).lineLimit(1)
                    #else
                    Text(l10n.t(OrbitL10n.Sessions.pickerModel)).foregroundStyle(.secondary)
                    Spacer()
                    Text(modelLine).lineLimit(1)
                    #endif
                }
            }
        }
    }

    private var detailCaption: String {
        if let unavailable { return unavailable }
        guard known else {
            guard let window, window > 0 else { return l10n.t(OrbitL10n.Sessions.composerNotReported) }
            return l10n.t(OrbitL10n.Sessions.composerNotReportedWindow, ["window": .text(fmtTokens(window))])
        }
        guard let window, window > 0 else {
            return l10n.t(OrbitL10n.Sessions.composerTokensNoWindow, ["tokens": .text(fmtTokens(tokens))])
        }
        return l10n.t(OrbitL10n.Sessions.composerTokensOf,
                      ["tokens": .text(fmtTokens(tokens)), "window": .text(fmtTokens(window))])
    }

    func body(content: Content) -> some View {
        #if os(macOS)
        content.orbitHoverPopover(id: popoverID, isPresented: $isPresented, side: .top, align: .end) {
            // The Mac's hover panel hosts this in a window of its own, which inherits no environment.
            if actions.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                    Text(l10n.t(OrbitL10n.Sessions.composerContext))
                        .font(.orbitListTitle.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    detail
                }
                .padding(14)
                .frame(width: 280)
                .environment(\.l10n, l10n)
            } else {
                // Board 01: the reading as it was, a rule, then the action rows.
                VStack(alignment: .leading, spacing: 0) {
                    VStack(alignment: .leading, spacing: 12) {
                        Text(l10n.t(OrbitL10n.Sessions.composerContext))
                            .font(.orbitListTitle.weight(.semibold))
                            .foregroundStyle(OrbitTokens.Palette.text1)
                        detail
                    }
                    .padding(14)
                    Divider()
                    actionRows.padding(6)
                }
                .frame(width: 300)
                .environment(\.l10n, l10n)
            }
        }
        #else
        if ComposerFooterDetailLayout.usesPopover(horizontalSizeClass: horizontalSizeClass) {
            content.popover(isPresented: $isPresented) {
                VStack(alignment: .leading, spacing: 16) {
                    Text(l10n.t(OrbitL10n.Sessions.composerContext)).font(.headline)
                    detail
                    if !actions.isEmpty {
                        Divider()
                        actionRows
                    }
                }
                .padding(16)
                .frame(width: ComposerFooterDetailLayout.popoverWidth)
            }
        } else if !actions.isEmpty || plan != nil {
            // Board 03 iOS 1: a medium sheet, the reading in one group and the actions in another;
            // board composer-usage-tap puts the plan usage group between them.
            content.sheet(isPresented: $isPresented) {
                ContextActionsSheet(reading: reading, pct: pct,
                                    showsBar: sized && unavailable == nil,
                                    emphasized: readingEmphasized,
                                    caption: detailCaption,
                                    modelLine: modelLine, actions: actions, plan: plan,
                                    dismiss: { isPresented = false },
                                    startNewCoordinator: startNewCoordinator)
            }
        } else {
            content.sheet(isPresented: $isPresented) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack {
                        Text(l10n.t(OrbitL10n.Sessions.composerContext)).font(.title3.weight(.semibold))
                        Spacer()
                        Button(l10n.t(OrbitL10n.Common.done)) { isPresented = false }
                    }
                    .padding(.bottom, 16)
                    detail
                    Spacer(minLength: 0)
                }
                .padding(20)
                .presentationDetents([.height(modelLine == nil ? 160 : 210)])
                .presentationDragIndicator(.visible)
            }
        }
        #endif
    }
}

/// Presents the plan-usage detail per platform. macOS and regular-width iPad layouts get a tight
/// anchored popover sized to their content. Compact iOS layouts get a fitted bottom sheet — a bare
/// `.popover` there auto-promotes to a full-screen modal that strands two short rows mid-screen, so
/// the phone presentation instead has a grabber, a top-anchored title with Done, and a row-sized
/// detent. Treating iPad as a phone produces a wide floating sheet far away from the usage pill.
private struct PlanUsageDetailPresentation: ViewModifier {
    @Environment(\.l10n) private var l10n
    @Binding var isPresented: Bool
    #if os(macOS)
    let popoverID: UUID
    @State private var resetConfirmationPresented = false
    #endif
    let usage: PlanUsageSnapshot
    let model: String
    let account: PlanUsageAccount?
    let resetConsole: ConsoleModel?
    var onSignIn: () -> Void = {}
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    /// What the account row adds to the phone sheet's height: its line, the rule and the gap after
    /// it, and the note when there is one.
    private var accountHeight: Int {
        guard let account else { return 0 }
        return account.note == nil ? 50 : 70
    }

    #if os(iOS)
    private var resetHeight: Int {
        guard let resetConsole, resetConsole.codexResetCardVisible else { return 0 }

        // The normal card is about 160pt including its top inset. Add room only for the
        // secondary lines that are actually visible; reserving the maximum state here leaves a
        // large empty tail below the button on the common, ready-to-use state.
        var height = 160
        if let operation = resetConsole.codexResetOperation,
           operation.isActive || !operation.status.isEmpty {
            height += 28
        }
        if resetConsole.codexResetEligibilityReason != nil && !resetConsole.codexResetEligible {
            height += 28
        }
        if resetConsole.codexResetError != nil {
            height += 28
        }
        return height
    }
    #endif

    func body(content: Content) -> some View {
        #if os(macOS)
        content
            .orbitHoverPopover(id: popoverID, isPresented: $isPresented, side: .top, align: .end) {
                let otherAccounts = resetConsole?.planUsageOtherAccounts ?? []
                let hasResetCard = resetConsole?.codexResetCardVisible == true
                VStack(alignment: .leading, spacing: 14) {
                    Text(l10n.t(OrbitL10n.Sessions.composerPlanUsage))
                        .font(.orbitListTitle.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    if let account { PlanUsageAccountRow(account: account, compact: true) }
                    PlanUsageDetailRows(rows: usage.currentRows(), provider: usage.provider, compact: true)
                    if let resetConsole, hasResetCard {
                        CodexResetCreditCard(console: resetConsole, onRequestReset: {
                            isPresented = false
                            resetConfirmationPresented = true
                        })
                    }
                    if let resetConsole, !otherAccounts.isEmpty {
                        PlanUsageOtherAccountsSection(
                            accounts: otherAccounts,
                            model: model,
                            canSwitch: resetConsole.canSwitchPlanUsageAccount,
                            switchingID: resetConsole.switchingAccountID,
                            onSwitch: { id in
                                Task { await resetConsole.switchAccount(id) }
                            },
                            onSignIn: {
                                isPresented = false
                                onSignIn()
                            }
                        )
                    }
                }
                .padding(14)
                .frame(width: (hasResetCard || !otherAccounts.isEmpty) ? 320 : 288)
                // The Mac's hover panel hosts this in a window of its own, which inherits no environment.
                .environment(\.l10n, l10n)
            }
            .orbitConfirmation(l10n.t(OrbitL10n.Sessions.composerResetQuestion), isPresented: $resetConfirmationPresented) {
                Button(l10n.t(OrbitL10n.Sessions.composerResetUse)) {
                    if let resetConsole {
                        Task { await resetConsole.useCodexReset() }
                    }
                }
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
            } message: {
                Text(l10n.t(OrbitL10n.Sessions.composerResetBody))
            }
        #else
        if ComposerFooterDetailLayout.usesPopover(horizontalSizeClass: horizontalSizeClass) {
            // Let iPadOS choose the arrow edge. This control lives against the bottom-trailing
            // safe area: forcing `.top` places the popover below the control on current iPadOS,
            // leaving most of the panel outside the screen. The unconstrained overload selects
            // the viable edge (above here) and keeps the fixed-width panel inside the viewport.
            content.popover(isPresented: $isPresented) {
                VStack(alignment: .leading, spacing: 16) {
                    Text(l10n.t(OrbitL10n.Sessions.composerPlanUsage)).font(.headline)
                    if let account { PlanUsageAccountRow(account: account) }
                    PlanUsageDetailRows(rows: usage.currentRows(), provider: usage.provider)
                    if let resetConsole, resetConsole.codexResetCardVisible {
                        CodexResetCreditCard(console: resetConsole)
                    }
                }
                .padding(16)
                .frame(width: ComposerFooterDetailLayout.popoverWidth)
            }
        } else {
            content.sheet(isPresented: $isPresented) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack {
                        Text(l10n.t(OrbitL10n.Sessions.composerPlanUsage)).font(.title3.weight(.semibold))
                        Spacer()
                        Button(l10n.t(OrbitL10n.Common.done)) { isPresented = false }
                    }
                    .padding(.bottom, 16)
                    if let account {
                        PlanUsageAccountRow(account: account).padding(.bottom, 14)
                    }
                    PlanUsageDetailRows(rows: usage.currentRows(), provider: usage.provider)
                    if let resetConsole, resetConsole.codexResetCardVisible {
                        CodexResetCreditCard(console: resetConsole)
                            .padding(.top, 18)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 20)
                .padding(.top, 24)
                .padding(.bottom, 20)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .presentationDetents([.height(CGFloat(120 + PlanUsageSheetLayout.rowsHeight(usage.currentRows())
                                                       + accountHeight + resetHeight))])
                .presentationDragIndicator(.visible)
            }
        }
        #endif
    }
}

/// Whose quota the windows below are, ruled off from them: "Account" and the account's name, which
/// gives way with an ellipsis (names are often emails), and the note under it when there is one.
struct PlanUsageAccountRow: View {
    @Environment(\.l10n) private var l10n
    let account: PlanUsageAccount
    var compact: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 16) {
                #if os(macOS)
                Text(l10n.t(OrbitL10n.Common.account))
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .layoutPriority(1)
                Spacer(minLength: 0)
                Text(ComposerWords(l10n).word(account.label))
                    .fontWeight(.medium)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                    .truncationMode(.tail)
                #else
                Text(l10n.t(OrbitL10n.Common.account)).layoutPriority(1)
                Spacer(minLength: 0)
                Text(ComposerWords(l10n).word(account.label)).foregroundStyle(.secondary).lineLimit(1)
                #endif
            }
            #if os(macOS)
            .font(.orbitListSubtitle)
            #else
            .font(compact ? .caption : .subheadline)
            #endif
            if let note = account.note.map(ComposerWords(l10n).word) {
                #if os(macOS)
                Text(note)
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text4)
                #else
                Text(note)
                    .font(compact ? .caption2 : .caption)
                    .foregroundStyle(.tertiary)
                #endif
            }
            Divider().padding(.top, compact ? 8 : 10)
        }
        .accessibilityElement(children: .combine)
    }
}

#if os(macOS)
/// The runner's other accounts of the session's engine, a line each under the windows (web
/// `PlanUsageIndicator` `.cu-accts`): name, tightest window with short reset time, and Switch or
/// Sign in where the runner can carry the conversation across.
struct PlanUsageOtherAccountsSection: View {
    @Environment(\.l10n) private var l10n
    let accounts: [PlanUsageOtherAccount]
    /// The session's model: of an Antigravity account, only the buckets it spends are weighed.
    var model: String? = nil
    let canSwitch: Bool
    let switchingID: String?
    let onSwitch: (String) -> Void
    let onSignIn: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Divider().padding(.bottom, 4)
            Text(l10n.t(OrbitL10n.Sessions.composerOtherAccounts))
                .font(.orbitMeta)
                .foregroundStyle(OrbitTokens.Palette.text3)
            VStack(alignment: .leading, spacing: 2) {
                ForEach(accounts) { account in
                    row(for: account)
                }
            }
        }
    }

    private func row(for account: PlanUsageOtherAccount) -> some View {
        let binding = account.usage?.bindingRow(model: model)
        let spent = binding?.spent ?? false
        let name = ComposerWords(l10n).word(account.label)
        return HStack(spacing: 8) {
            Text(name)
                .font(.orbitListSubtitle)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: 120, alignment: .leading)
                .help(name)
            Spacer(minLength: 0)
            statusText(account: account, binding: binding)
                .lineLimit(1)
                .truncationMode(.tail)
                .layoutPriority(0.5)
            if switchingID == account.id {
                ProgressView()
                    .controlSize(.small)
                    .frame(width: 24, height: 24)
                    .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerSwitchingTo, ["account": .text(name)]))
                    .layoutPriority(1)
            } else if canSwitch {
                if account.signedOut {
                    Button(l10n.t(OrbitL10n.Sessions.composerSignIn)) { onSignIn() }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(switchingID != nil)
                        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerSignInTo, ["account": .text(name)]))
                        .layoutPriority(1)
                } else {
                    Button { onSwitch(account.id) } label: {
                        Image(systemName: "arrow.left.arrow.right")
                            .font(.orbitMeta)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(spent || switchingID != nil)
                    .help((spent || switchingID != nil) ? "" : l10n.t(OrbitL10n.Sessions.composerSwitchAccount))
                    .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerSwitchTo, ["account": .text(name)]))
                    .layoutPriority(1)
                }
            }
        }
        .frame(minHeight: 28)
    }

    @ViewBuilder
    private func statusText(account: PlanUsageOtherAccount, binding: PlanUsageRow?) -> some View {
        if account.signedOut {
            Text(l10n.t(OrbitL10n.Sessions.composerSignedOut))
                .font(.orbitMeta)
                .foregroundStyle(OrbitTokens.Palette.text3)
        } else if let binding {
            let words = ComposerWords(l10n)
            let label = words.window(SessionProviderChoices.compactWindowLabel(binding.label))
            let reading = words.reading(binding)
            let reset = binding.window.resetsAt.flatMap { words.resetsShort($0, now: Date()) } ?? ""
            (Text("\(label) ").foregroundStyle(OrbitTokens.Palette.text3)
                + Text(reading).fontWeight(.semibold)
                    .foregroundStyle(binding.spent ? OrbitTokens.Palette.errorSolid : OrbitTokens.Palette.text1)
                + Text(reset).foregroundStyle(OrbitTokens.Palette.text3))
                .font(.orbitMeta)
                .monospacedDigit()
        }
    }
}
#endif

/// The per-window rows shared by the popovers and the compact iOS sheet (Option B, board
/// docs/mocks/android-usage-sheet). `compact` shrinks the type and bar for the tighter macOS
/// popover; the touch clients use the roomier sizing.
struct PlanUsageDetailRows: View {
    @Environment(\.l10n) private var l10n
    let rows: [PlanUsageRow]
    var provider: String? = nil
    var compact: Bool = false

    var body: some View {
        let groups = PlanUsageDisplayGroup.group(rows, provider: provider)
        let words = ComposerWords(l10n)
        VStack(alignment: .leading, spacing: compact ? 12 : 14) {
            ForEach(Array(groups.enumerated()), id: \.element.id) { groupIndex, group in
                if groupIndex > 0 { Divider() }
                VStack(alignment: .leading, spacing: compact ? 10 : 12) {
                    if let header = group.header.map(words.windowGroup) {
                        #if os(macOS)
                        Text(header)
                            .font(.orbitListSubtitle.weight(.semibold))
                            .foregroundStyle(OrbitTokens.Palette.text3)
                        #else
                        Text(header)
                            .font(compact ? .caption2.weight(.semibold) : .caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .textCase(.uppercase)
                        #endif
                    }
                    ForEach(group.rows) { row in
                        VStack(alignment: .leading, spacing: compact ? 6 : 4) {
                            HStack(alignment: .firstTextBaseline) {
                                #if os(macOS)
                                Text(words.window(row.label))
                                    .font(.orbitListSubtitle)
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                Spacer()
                                Text(verbatim: words.reading(row, inFull: true))
                                    .font(.orbitListTitle.weight(.semibold))
                                    .monospacedDigit()
                                    .foregroundStyle(row.spent ? OrbitTokens.Palette.errorSolid
                                                     : row.nearLimit ? OrbitTokens.Palette.warningSolid
                                                     : OrbitTokens.Palette.text1)
                                #else
                                Text(words.window(row.label)).fontWeight(.medium)
                                Spacer()
                                Text(verbatim: words.reading(row, inFull: true))
                                    .monospacedDigit()
                                    .fontWeight(row.spent || row.nearLimit ? .semibold : .regular)
                                    .foregroundStyle(row.spent ? Color.red : row.nearLimit ? Color.orange : Color.secondary)
                                #endif
                            }
                            #if !os(macOS)
                            .font(compact ? .caption : .subheadline)
                            #endif
                            UsageBar(percent: row.percent, warn: row.remaining ? row.nearLimit : nil, spent: row.spent)
                                .frame(height: compact ? 6 : 8)
                            // The Engines page's clock (`RunnerPageFormat.resetsLine`), so one reset reads alike in both.
                            if let reset = words.resetsLine(row, now: Date()) {
                                #if os(macOS)
                                Text(verbatim: reset)
                                    .font(.orbitMeta)
                                    .foregroundStyle(OrbitTokens.Palette.text4)
                                #else
                                Text(verbatim: reset)
                                    .font(compact ? .caption2 : .caption)
                                    .foregroundStyle(.tertiary)
                                #endif
                            }
                        }
                    }
                }
            }
        }
    }
}

/// A horizontal utilization gauge that fills its frame; turns amber past 90%, and full red once spent.
private struct UsageBar: View {
    let percent: Int
    /// Whether it is amber, for a reading that counts what is left (an Antigravity bucket), whose
    /// percent says nothing of how near its limit it is. Nil judges `percent` as the share used.
    var warn: Bool? = nil
    /// Nothing left (`PlanUsageRow.spent`): the whole bar red, even where `percent` counts what is
    /// left and is 0.
    var spent: Bool = false
    /// Red short of spent: the context reading from 90%, as its ring is (board 01 ①).
    var critical: Bool = false
    private var fraction: CGFloat { spent ? 1 : CGFloat(min(100, max(0, percent))) / 100 }

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(.quaternary)
                Capsule().fill(spent ? Color.red : critical ? Color.red : (warn ?? (percent >= 90)) ? Color.orange : Color.accentColor)
                    .frame(width: geo.size.width * fraction)
            }
        }
    }
}

/// A circular utilization gauge (donut) for the context pill — a distinct silhouette from the
/// linear plan-usage bar. Accent blue until it fills, then amber (≥75%) → red (≥90%) as the
/// window fills. Mirrors the web `.context-ring`.
private struct UsageRing: View {
    let percent: Int
    /// No reading will ever come (an engine that reports none): a dashed empty ring, apart from the
    /// solid empty ring of a reading still to come.
    var unavailable = false
    private var fraction: CGFloat { CGFloat(min(100, max(0, percent))) / 100 }
    private var tint: Color {
        if percent >= 90 { return .red }
        if percent >= 75 { return .orange }
        return .accentColor
    }

    var body: some View {
        ZStack {
            if unavailable {
                Circle().stroke(Color.secondary.opacity(0.6), style: StrokeStyle(lineWidth: 1.5, dash: [2.2, 2.2]))
            } else {
                Circle().stroke(.quaternary, lineWidth: 2.5)
                Circle()
                    .trim(from: 0, to: fraction)
                    .stroke(tint, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
        }
        .padding(1.25)
    }
}

// The `+` add-menu glyph. On iOS it's bumped up from the 15pt row-scale `.orbitGlyph` to `.title3`
// (20pt) so it reads as a clearly tappable control rather than a faint hairline — but kept a clear step
// below the 32pt send disc so the primary-action hierarchy holds, and stays a semantic style so it tracks
// Dynamic Type (a bare fixed-size font would also fail the font-tokens CI audit). macOS keeps the tight
// `.orbitGlyph` for its pointer-precise bar.
#if os(iOS)
private let addGlyphFont: Font = .title3
#else
private let addGlyphFont: Font = .orbitComposerPlus
#endif

// The staged-attachment remove (✕) badge. On iOS it steps up from the 11pt caption2 metadata size so
// the glyph reads on a phone, staying a clear step under the 20pt + and 28pt send glyphs so the action
// hierarchy holds; the real touch fix is the 30pt hit area it's paired with. macOS keeps the tight
// pointer-precise corner badge at the metadata size.
#if os(iOS)
private let removeGlyphFont: Font = .subheadline
#else
private let removeGlyphFont: Font = .orbitMeta
#endif

/// What the context panel can do for this session (boards 01 and 03): built by the composer from
/// `CoordinatorContextActions`, drawn by `ContextWindowIndicator`. Empty draws the panel as before.
struct ContextActions {
    var offersCompact = false
    var compactEnabled = false
    var offersNewCoordinator = false
    var running = false
    var projectTitle = ""
    var successorEngines: [EngineChoice] = []
    var compact: () -> Void = {}
    var pendingWaits: () async -> [CoordinatorPendingWait] = { [] }
    var handOver: (CoordinatorHandoffSuccessor?) -> Void = { _ in }

    var isEmpty: Bool { !offersCompact && !offersNewCoordinator }

    func compactDetail(_ copy: CoordinatorContextCopy.Words) -> String {
        compactEnabled ? copy.compactDetail : copy.compactWhileRunning
    }
    func newCoordinatorDetail(_ copy: CoordinatorContextCopy.Words) -> String {
        running ? copy.newCoordinatorWhileRunning : copy.newCoordinatorDetail
    }
}

/// The action rows of the Mac's (and an iPad's) context popover, board 01.
private struct ContextActionRows: View {
    @Environment(\.l10n) private var l10n
    let actions: ContextActions
    let pct: Int
    let dismiss: () -> Void
    let startNewCoordinator: () -> Void

    var body: some View {
        let copy = CoordinatorContextCopy.Words(l10n)
        VStack(spacing: 2) {
            if actions.offersCompact {
                ContextActionRow(systemImage: ContextActionSymbol.compact, title: copy.compact,
                                 detail: actions.compactDetail(copy),
                                 emphasized: actions.compactEnabled
                                     && CoordinatorContextActions.emphasizesCompact(percent: pct),
                                 enabled: actions.compactEnabled) {
                    dismiss()
                    actions.compact()
                }
                .accessibilityIdentifier("context-action-compact")
            }
            if actions.offersNewCoordinator {
                ContextActionRow(systemImage: ContextActionSymbol.newCoordinator,
                                 title: copy.newCoordinator,
                                 detail: actions.newCoordinatorDetail(copy), action: startNewCoordinator)
                    .accessibilityIdentifier("context-action-new-coordinator")
            }
        }
    }
}

#if os(iOS)
/// The phone's context panel once it has something to do (board 03 iOS 1): a medium sheet with the
/// reading in one group and the actions in another, the actions in the system's blue.
private struct ContextActionsSheet: View {
    @Environment(\.l10n) private var l10n
    let reading: String
    let pct: Int
    let showsBar: Bool
    let emphasized: Bool
    let caption: String
    let modelLine: String?
    let actions: ContextActions
    /// The plan usage group, when the footer's button carries the plan bar.
    var plan: FooterPlanUsage? = nil
    let dismiss: () -> Void
    let startNewCoordinator: () -> Void

    /// The sheet's groups, in the order they draw. The groups are the List's one row array; each row
    /// draws its section and that section's rows.
    private enum Group: Hashable { case reading, plan, actions }

    private var groups: [Group] {
        var groups: [Group] = [.reading]
        if plan != nil { groups.append(.plan) }
        if !actions.isEmpty { groups.append(.actions) }
        return groups
    }

    var body: some View {
        VStack(spacing: 0) {
            // Android's dialog names both readings the same way (ComposerUsage.kt).
            Text(l10n.t(plan == nil ? OrbitL10n.Sessions.composerContext : OrbitL10n.Sessions.composerContextAndPlan))
                .font(.headline)
                .padding(.top, 22)
                .padding(.bottom, 4)
            List {
                ForEach(groups, id: \.self) { group in
                    switch group {
                    case .reading:
                        ContextReadingSection(reading: reading, pct: pct, showsBar: showsBar,
                                              emphasized: emphasized, caption: caption, modelLine: modelLine)
                    case .plan:
                        PlanUsageSection(plan: plan)
                    case .actions:
                        ContextActionSection(actions: actions, dismiss: dismiss,
                                             startNewCoordinator: startNewCoordinator)
                    }
                }
            }
            .listStyle(.insetGrouped)
        }
        .background(Color(uiColor: .systemGroupedBackground))
        // With the plan's windows (and a Codex reset card) the groups can outgrow half the screen.
        .presentationDetents(plan == nil ? [.medium] : [.medium, .large])
        .presentationDragIndicator(.visible)
    }
}

/// The plan usage group: whose quota it is, each window with its bar and reset, and a Codex reset
/// credit when the runner has one — what the phone's own Plan usage sheet reads. Its rows are one
/// flat array, as `ContextReadingSection`'s are (ListRowShapeTests).
private struct PlanUsageSection: View {
    @Environment(\.l10n) private var l10n
    /// Never nil where the sheet draws this group (`ContextActionsSheet.groups`); nil draws no rows.
    let plan: FooterPlanUsage?

    private enum Row: Hashable { case windows, resetCard }

    private var rows: [Row] {
        guard let plan else { return [] }
        var rows: [Row] = [.windows]
        if plan.resetConsole?.codexResetCardVisible == true { rows.append(.resetCard) }
        return rows
    }

    var body: some View {
        Section(l10n.t(OrbitL10n.Sessions.composerPlanUsage)) {
            ForEach(rows, id: \.self) { row in
                switch row {
                case .windows:
                    VStack(alignment: .leading, spacing: 14) {
                        plan?.account.map { PlanUsageAccountRow(account: $0) }
                        PlanUsageDetailRows(rows: plan?.usage.currentRows() ?? [], provider: plan?.usage.provider)
                    }
                    .padding(.vertical, 6)
                case .resetCard:
                    plan?.resetConsole.map { CodexResetCreditCard(console: $0) }
                }
            }
        }
    }
}

/// The reading group (Option B, board docs/mocks/android-usage-sheet): a compact card holding the
/// context window title, value, bar (when sized) and token caption, plus a Model row when the
/// runtime named one (Cursor CLI). Keeps a flat row array with no `if` inside `ForEach`
/// (`ListRowShapeTests`).
private struct ContextReadingSection: View {
    @Environment(\.l10n) private var l10n
    let reading: String
    let pct: Int
    let showsBar: Bool
    let emphasized: Bool
    let caption: String
    let modelLine: String?

    private enum Row: Hashable { case reading, model(String) }

    private var rows: [Row] {
        var rows: [Row] = [.reading]
        if let modelLine { rows.append(.model(modelLine)) }
        return rows
    }

    var body: some View {
        Section {
            ForEach(rows, id: \.self) { row in
                switch row {
                case .reading:
                    ContextReadingCard(reading: reading, pct: pct, showsBar: showsBar,
                                       emphasized: emphasized, caption: caption)
                case .model(let line):
                    HStack {
                        Text(l10n.t(OrbitL10n.Sessions.pickerModel))
                        Spacer()
                        Text(line).lineLimit(1).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }
}

private struct ContextReadingCard: View {
    @Environment(\.l10n) private var l10n
    let reading: String
    let pct: Int
    let showsBar: Bool
    let emphasized: Bool
    let caption: String

    private var readingColor: Color {
        guard emphasized else { return .secondary }
        return pct >= 90 ? .red : .orange
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(l10n.t(OrbitL10n.Sessions.composerContextWindow))
                Spacer()
                Text(reading)
                    .monospacedDigit()
                    .fontWeight(emphasized ? .semibold : .regular)
                    .foregroundStyle(readingColor)
            }
            if showsBar {
                UsageBar(percent: pct, warn: pct >= 75, critical: pct >= 90).frame(height: 4)
            }
            Text(caption).font(.footnote).foregroundStyle(.secondary)
        }
        .padding(.vertical, 2)
    }
}

/// The actions group, the actions in the system's blue.
private struct ContextActionSection: View {
    @Environment(\.l10n) private var l10n
    let actions: ContextActions
    let dismiss: () -> Void
    let startNewCoordinator: () -> Void

    private enum Row: Hashable { case compact, newCoordinator }

    private var rows: [Row] {
        var rows: [Row] = []
        if actions.offersCompact { rows.append(.compact) }
        if actions.offersNewCoordinator { rows.append(.newCoordinator) }
        return rows
    }

    var body: some View {
        let copy = CoordinatorContextCopy.Words(l10n)
        Section {
            ForEach(rows, id: \.self) { row in
                switch row {
                case .compact:
                    actionRow(ContextActionSymbol.compact, copy.compact,
                              actions.compactDetail(copy), enabled: actions.compactEnabled) {
                        dismiss()
                        actions.compact()
                    }
                    .accessibilityIdentifier("context-action-compact")
                case .newCoordinator:
                    actionRow(ContextActionSymbol.newCoordinator, copy.newCoordinator,
                             actions.newCoordinatorDetail(copy), enabled: true, action: startNewCoordinator)
                        .accessibilityIdentifier("context-action-new-coordinator")
                }
            }
        }
    }

    private func actionRow(_ symbol: String, _ title: String, _ detail: String, enabled: Bool,
                           action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: symbol).foregroundStyle(enabled ? Color.accentColor : Color.secondary)
                    .frame(width: 22)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(enabled ? Color.accentColor : Color.secondary)
                    // The system's grey, not the button's tint at secondary strength (board 03).
                    Text(detail).font(.orbitLabel).foregroundStyle(Color(uiColor: .secondaryLabel))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .disabled(!enabled)
    }
}
#endif

/// The confirm Start a new coordinator asks (board 02 ①): the Mac's own dialog naming the note and
/// each wait; on iOS the system Alert, Hand over bold (the default action) and the waits a count only
/// (board 03 iOS 2). Board 03 ② draws Hand over above Cancel; SwiftUI's `.alert` has no axis to ask
/// for, so the system lays out two buttons that fit side by side, Cancel leading, and that is the
/// accepted reading (docs/coordinator-handoff.md, Phones).
private struct CoordinatorHandoffConfirmPresentation: ViewModifier {
    @Environment(\.l10n) private var l10n
    @Binding var waits: [CoordinatorPendingWait]?
    let actions: ContextActions

    private var shown: Binding<Bool> {
        Binding(get: { waits != nil }, set: { if !$0 { waits = nil } })
    }

    func body(content: Content) -> some View {
        #if os(macOS)
        content.sheet(isPresented: shown) {
            CoordinatorHandoffConfirmView(projectTitle: actions.projectTitle, running: actions.running,
                                          waits: waits ?? [],
                                          successorEngines: actions.successorEngines,
                                          onCancel: { waits = nil },
                                          onHandOver: { successor in
                                              waits = nil
                                              actions.handOver(successor)
                                          })
        }
        #else
        let copy = CoordinatorHandoffCopy.Words(l10n)
        content.alert(copy.confirmTitle, isPresented: shown) {
            Button(copy.handOver) { actions.handOver(nil) }
                .keyboardShortcut(.defaultAction)
            Button(copy.cancel, role: .cancel) {}
        } message: {
            Text(CoordinatorContextCopy.Words(l10n).phoneConfirmMessage(waits: waits ?? [], running: actions.running))
        }
        #endif
    }
}

extension View {
    /// macOS: a menu whose label is drawn as the SwiftUI view it is, in its own colours and weights, rather than as
    /// AppKit's borderless pop-up title, which tinted the composer's `+` and permission mode in the accent colour while
    /// the web draws them in its greys (board docs/mocks/macos-web-alignment, session row "Composer"). No-op on iOS.
    @ViewBuilder func macPlainMenu(truncates: Bool = false) -> some View {
        #if os(macOS)
        self.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
            .fixedSize(horizontal: !truncates, vertical: true)
        #else
        self
        #endif
    }
}
