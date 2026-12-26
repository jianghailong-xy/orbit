import SwiftUI
import OrbitKit

/// The provider's brand tile — the native port of web's `ProviderMark` (the same mark the
/// /providers gallery and the web new-session hero draw). A rounded square carrying the vendor's
/// official glyph knocked out in white over that vendor's gradient, with a letter monogram on the
/// neutral grey tile when a provider has no official mark (web's `NEUTRAL_BRAND`). Geometry follows
/// web: corner radius and glyph are fixed fractions of the tile, so one `size` drives the whole mark.
///
/// The data model carries no per-agent avatar, so identity reads from the provider alone. Used as
/// the hero of the new-session empty state, in the engine picker, and in the agent switcher.
struct ProviderMark: View {
    let provider: String?
    var size: CGFloat = 64
    /// Vendor preset to brand by, when the provider slug alone doesn't say. A configured provider
    /// can be called anything ("deepseek-2"), so the picker passes the preset it was created from;
    /// nil keeps the historical behaviour of branding by the slug itself.
    var brandKey: String? = nil
    /// Display name, used only for the neutral monogram — web takes the same first letter of the
    /// label when a provider has no preset. Falls back to the slug, then "?".
    var label: String? = nil

    /// What the mark and gradient resolve from — the preset when one is known, else the raw slug.
    private var identity: String? { brandKey ?? provider }
    private var brand: AgentBrand { AgentBrand.from(identity) }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.26, style: .continuous)
        let stops = brand.gradient
        shape
            .fill(LinearGradient(colors: [stops.from, stops.to],
                                 startPoint: .topLeading, endPoint: .bottomTrailing))
            .overlay { mark }
            .overlay { shape.strokeBorder(.white.opacity(0.16), lineWidth: 1) }
            .frame(width: size, height: size)
            // Web lifts the hero-sized tile on a shadow in its own brand colour; a small row chip
            // gets none, since at 20–28pt it only muddies the edge.
            .shadow(color: size >= 40 ? stops.to.opacity(0.34) : .clear,
                    radius: size * 0.16, y: size * 0.10)
    }

    /// The official mark knocked out in white, or the neutral monogram.
    @ViewBuilder private var mark: some View {
        if let path = brand.markPath {
            VectorMark(pathData: path)
                .fill(.white)
                .frame(width: size * brand.markScale, height: size * brand.markScale)
        } else {
            Text(monogram)
                .font(.orbitAgentGlyph(size))
                .foregroundStyle(.white)
        }
    }

    /// First letter of the label (web's `NEUTRAL_BRAND`), falling back to the slug.
    private var monogram: String {
        let source = (label?.trimmingCharacters(in: .whitespaces).isEmpty == false ? label : provider) ?? ""
        return source.first.map { String($0).uppercased() } ?? "?"
    }
}

/// Adaptive presentation for the new-session engine picker: macOS and regular-width iPad layouts
/// open a compact, content-sized anchored `.popover` directly below the hero (web parity with
/// `NewSessionProviderHero`), while compact iOS layouts present a fitted bottom `.sheet`.
struct EnginePickerPresentation: ViewModifier {
    @Binding var isPresented: Bool
    let engines: [EngineChoice]
    let current: EngineChoice
    let agentName: String
    let onSelect: (_ engine: String, _ provider: String) -> Void
    var onFixRunner: ((String) -> Void)?
    var onConnectProvider: (() -> Void)?
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    func body(content: Content) -> some View {
        #if os(macOS)
        content.popover(isPresented: $isPresented, arrowEdge: .bottom) {
            EngineSwitchPopover(
                engines: engines, current: current,
                onSelect: onSelect, onFixRunner: onFixRunner,
                onConnectProvider: onConnectProvider)
        }
        #else
        if horizontalSizeClass == .regular {
            content.popover(isPresented: $isPresented, arrowEdge: .bottom) {
                EngineSwitchPopover(
                    engines: engines, current: current,
                    onSelect: onSelect, onFixRunner: onFixRunner,
                    onConnectProvider: onConnectProvider)
            }
        } else {
            content.sheet(isPresented: $isPresented) {
                EngineSwitchSheet(
                    engines: engines, current: current, agentName: agentName,
                    onSelect: onSelect, onFixRunner: onFixRunner,
                    onConnectProvider: onConnectProvider)
            }
        }
        #endif
    }
}

/// Compact anchored popover for the new-session engine hero on macOS and regular-width iPad.
/// Mirrors web's `NewSessionProviderHero` list: content-sized rows with rounded hover/active
/// pills, no header bar, no modal Done button, and `+ Connect a provider…` below a divider.
struct EngineSwitchPopover: View {
    let engines: [EngineChoice]
    let current: EngineChoice
    let onSelect: (_ engine: String, _ provider: String) -> Void
    var onFixRunner: ((String) -> Void)?
    var onConnectProvider: (() -> Void)?
    @Environment(\.dismiss) private var dismiss

    private var displayed: [EngineChoice] {
        engines.contains { $0.slug == current.slug } ? engines : [current] + engines
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(displayed) { engine in
                EnginePopoverRow(
                    engine: engine,
                    selected: engine.slug == current.slug,
                    onTap: { select(engine) }
                )
            }
            if let onConnectProvider {
                Divider()
                    .padding(.vertical, 4)
                    .padding(.horizontal, 6)
                EngineConnectRow {
                    dismiss()
                    onConnectProvider()
                }
            }
        }
        .padding(6)
        .frame(width: 336)
        .accessibilityIdentifier("engine-switch-popover")
    }

    private func select(_ engine: EngineChoice) {
        let greyed = engine.unavailable != nil && engine.fixEngine == nil
        dismiss()
        if engine.unavailable != nil {
            if !greyed { onFixRunner?(engine.fixEngine ?? engine.slug) }
        } else if let provider = engine.provider,
                  engine.slug != current.slug || provider.slug != current.provider?.slug {
            onSelect(engine.slug, provider.slug)
        }
    }
}

/// One hoverable row inside `EngineSwitchPopover`, isolated so pointer hover updates only this row.
private struct EnginePopoverRow: View {
    @Environment(\.l10n) private var l10n
    let engine: EngineChoice
    let selected: Bool
    let onTap: () -> Void
    @State private var hovering = false

    private var greyed: Bool { engine.unavailable != nil && engine.fixEngine == nil }
    private var reasonBelow: Bool { SessionProviderChoices.engineReasonBelowName(engine) }
    private var trailingText: String {
        guard let provider = engine.provider, !reasonBelow else { return "" }
        if let reason = SessionProviderChoices.engineReasonText(engine, l10n: l10n) { return reason }
        return provider.note.map(ComposerWords(l10n).word) ?? ComposerWords(l10n).model(provider.modelLabel)
    }

    private var rowFill: Color {
        #if os(macOS)
        if selected { return OrbitTokens.Palette.brandTint }
        if hovering && !(greyed && !selected) { return OrbitTokens.Palette.bgHover }
        return .clear
        #else
        return selected ? Color.accentColor.opacity(0.12) : .clear
        #endif
    }

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 10) {
                Group {
                    ProviderMark(provider: engine.slug, size: 22, brandKey: engine.brandKey, label: engine.label)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(engine.label)
                            .font(.orbitSubtext.weight(selected ? .semibold : .regular))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                        if reasonBelow, let text = SessionProviderChoices.engineReasonText(engine, l10n: l10n) {
                            Text(text)
                                .font(.orbitLabel)
                                .foregroundStyle(greyed ? AnyShapeStyle(.secondary) : AnyShapeStyle(Color.accentColor))
                                .lineLimit(1)
                        }
                    }
                    .layoutPriority(1)
                }
                .opacity(engine.unavailable != nil ? 0.5 : 1)
                Spacer(minLength: 8)
                if !trailingText.isEmpty {
                    Text(trailingText)
                        .font(.orbitLabel)
                        .foregroundStyle(engine.unavailable == nil || greyed ? AnyShapeStyle(.secondary)
                                                                             : AnyShapeStyle(Color.accentColor))
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                if selected {
                    Image(systemName: "checkmark")
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                }
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 7)
            .background(rowFill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(greyed && !selected)
        #if os(macOS)
        .onHover { hovering = $0 }
        #endif
    }
}

/// `+ Connect a provider…` action row at the bottom of the engine popover (web `.np-connect`).
private struct EngineConnectRow: View {
    @Environment(\.l10n) private var l10n
    let action: () -> Void
    @State private var hovering = false

    private var rowFill: Color {
        #if os(macOS)
        hovering ? OrbitTokens.Palette.bgHover : .clear
        #else
        .clear
        #endif
    }

    private var badgeFill: Color {
        #if os(macOS)
        OrbitTokens.Palette.fillMuted
        #else
        Color.secondary.opacity(0.10)
        #endif
    }

    private var badgeStroke: Color {
        #if os(macOS)
        OrbitTokens.Palette.border
        #else
        Color.secondary.opacity(0.35)
        #endif
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: "plus")
                    .font(.orbitSmallGlyph.weight(.medium))
                    .foregroundStyle(.secondary)
                    .frame(width: 22, height: 22)
                    .background(badgeFill, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .strokeBorder(badgeStroke, style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
                    )
                Text(l10n.t(OrbitL10n.Sessions.listConnectProvider))
                    .font(.orbitSubtext.weight(.medium))
                    .foregroundStyle(Color.accentColor)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 7)
            .background(rowFill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("engine-connect-provider")
        #if os(macOS)
        .onHover { hovering = $0 }
        #endif
    }
}

/// Engine picker sheet opened from the new-session hero on compact iOS — which CLI runs this session,
/// as opposed to the agent switcher (where it runs). One row per engine, by its CLI's name (board iOS 4 ①),
/// landing on the credential of it the draft would spend (`SessionProviderChoices.engines`), which it does not
/// name: which provider and which account is the composer's Provider menu's question, as on a session
/// already running. Each row previews the model it would switch to, so the consequence is visible
/// before the tap (web's `NewSessionProviderHero`).
struct EngineSwitchSheet: View {
    @Environment(\.l10n) private var l10n
    let engines: [EngineChoice]
    let current: EngineChoice
    let agentName: String
    /// An engine was picked: the engine, and the credential of it to start on (`EngineChoice.provider`).
    let onSelect: (_ engine: String, _ provider: String) -> Void
    /// Where to send a row this machine can't run: the runner whose Engines section holds its
    /// install / Sign in. Nil leaves such a row inert, which is all an unknown runner allows.
    var onFixRunner: ((String) -> Void)?
    /// Opens the web provider picker (`+ Connect a provider…`).
    var onConnectProvider: (() -> Void)?
    @Environment(\.dismiss) private var dismiss

    private var displayed: [EngineChoice] {
        engines.contains { $0.slug == current.slug } ? engines : [current] + engines
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(displayed) { row($0) }
                }
                if let onConnectProvider {
                    Section {
                        Button {
                            dismiss()
                            onConnectProvider()
                        } label: {
                            HStack(spacing: 12) {
                                Image(systemName: "plus")
                                    .font(.footnote.weight(.medium))
                                    .foregroundStyle(.secondary)
                                    .frame(width: 28, height: 28)
                                    .background(Color.secondary.opacity(0.10),
                                                in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                                            .strokeBorder(Color.secondary.opacity(0.35),
                                                          style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
                                    )
                                Text(l10n.t(OrbitL10n.Sessions.listConnectProvider))
                                    .foregroundStyle(Color.accentColor)
                                Spacer(minLength: 0)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("engine-connect-provider")
                    }
                }
            }
            .navigationTitle(l10n.t(OrbitL10n.Sessions.listEngine))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(l10n.t(OrbitL10n.Common.done)) { dismiss() }
                }
            }
            #else
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(l10n.t(OrbitL10n.Common.done)) { dismiss() }
                }
            }
            #endif
        }
        #if os(iOS)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #endif
    }

    @ViewBuilder
    private func row(_ engine: EngineChoice) -> some View {
        // A pool the server says cannot run at all is greyed out: no machine gives it an account that
        // can, so unlike a row a runner can fix it goes nowhere, and says why instead.
        let greyed = engine.unavailable != nil && engine.fixEngine == nil
        let reasonBelow = SessionProviderChoices.engineReasonBelowName(engine)
        Button {
            // Dismiss first, then switch, so the sheet
            // never tears down through a view the switch has already rebuilt.
            dismiss()
            // A row this machine can't run isn't a pick — it's a request for the sign-in
            // (or install) that would make it one, so go where that lives instead.
            if engine.unavailable != nil {
                if !greyed { onFixRunner?(engine.fixEngine ?? engine.slug) }
            } else if let provider = engine.provider,
                      engine.slug != current.slug || provider.slug != current.provider?.slug {
                onSelect(engine.slug, provider.slug)
            }
        } label: {
            HStack(spacing: 12) {
                Group {
                    ProviderMark(provider: engine.slug, size: 28, brandKey: engine.brandKey, label: engine.label)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(engine.label).foregroundStyle(.primary).lineLimit(1)
                        // DeepSeek Harness with no DeepSeek key to run on, or Cursor CLI with a long
                        // reason ("Not signed in, sign in →"): the way there goes under the name,
                        // while short reasons ("Not installed →") stay inline with sibling rows.
                        if reasonBelow, let text = SessionProviderChoices.engineReasonText(engine, l10n: l10n) {
                            Text(text)
                                .font(.orbitListSubtitle)
                                .foregroundStyle(greyed ? AnyShapeStyle(.secondary) : AnyShapeStyle(Color.accentColor))
                                .lineLimit(1)
                        }
                    }
                    // The engine's name is the row: "DeepSeek Harness" keeps its width, and the model
                    // beside it gives way first (board iOS 4 ①).
                    .layoutPriority(1)
                }
                .opacity(engine.unavailable != nil ? 0.5 : 1)
                Spacer(minLength: 8)
                // The reason replaces the model on a row that can't run, and doubles as the row's call
                // to action, so it takes the accent the way web's does — except on a greyed row, where
                // there is nothing to do. A spent pool's note takes the model's place too, in its grey.
                Text(trailing(engine))
                    .font(.orbitListSubtitle)
                    .foregroundStyle(engine.unavailable == nil || greyed ? AnyShapeStyle(.secondary)
                                                                         : AnyShapeStyle(Color.accentColor))
                    .lineLimit(1)
                    .truncationMode(.tail)
                if engine.slug == current.slug {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.semibold)).foregroundStyle(Color.accentColor)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(greyed && engine.slug != current.slug)
    }

    private func trailing(_ engine: EngineChoice) -> String {
        guard let provider = engine.provider, !SessionProviderChoices.engineReasonBelowName(engine) else { return "" }
        if let reason = SessionProviderChoices.engineReasonText(engine, l10n: l10n) { return reason }
        return provider.note.map(ComposerWords(l10n).word) ?? ComposerWords(l10n).model(provider.modelLabel)
    }
}

extension Font {
    /// The name drawn bare on a list's bar (`WorkspaceTitle`, `WorkspaceTitleSwitcher`): body size at
    /// medium weight, one step lighter than `.headline` — the owner's pick on 2026-11-12, after
    /// Gemini's bar (docs/mocks/ios-header-soft-edge/01-board.html, ② and D2).
    static let barTitle = Font.body.weight(.medium)
}

extension View {
    /// The soft iOS 26 scroll-edge effect at the top of a list: rows blur and fade into the page as
    /// they pass under the bar, with no frosted strip and no hairline. Left alone, iOS 26 picks the
    /// hard style for a plain list whose section headers pin. The app's one rule (the owner,
    /// 2026-11-12, docs/mocks/ios-header-soft-edge 01, 04 and 05): every plain list asks for this,
    /// the transcript too since 2026-12-16 (`ConsoleView.transcriptTopEdge`), except the phone
    /// drawer, which draws its own (`SoftEdgeLayer`). `ListHeaderEdgeWiringTests` holds every list
    /// to it.
    @ViewBuilder func softTopEdgeEffect() -> some View {
        #if os(iOS)
        if #available(iOS 26.0, *) { scrollEdgeEffectStyle(.soft, for: .top) } else { self }
        #else
        self
        #endif
    }
}

/// A soft edge drawn by hand, where the system's scroll-edge effect cannot reach: a material blur
/// and a wash of `color`, full at `solidAt` and fading to nothing at the other end, so rows passing
/// under it blur and fade rather than end at a line. Used under the needs-you bar over the Sessions
/// list and under the iPhone drawer's header and action bar (the owner, 2026-11-12;
/// docs/mocks/ios-header-soft-edge 02 and 03). The caller sizes it, extends it into the safe area
/// and turns its hit testing off.
struct SoftEdgeLayer: View {
    var solidAt: VerticalEdge
    var color: Color

    var body: some View {
        let from: UnitPoint = solidAt == .top ? .top : .bottom
        let to: UnitPoint = solidAt == .top ? .bottom : .top
        ZStack {
            Rectangle().fill(.ultraThinMaterial)
                .mask(LinearGradient(stops: [
                    .init(color: .black, location: 0),
                    .init(color: .black, location: 0.6),
                    .init(color: .clear, location: 1),
                ], startPoint: from, endPoint: to))
            LinearGradient(stops: [
                .init(color: color.opacity(0.92), location: 0),
                .init(color: color.opacity(0.7), location: 0.6),
                .init(color: color.opacity(0), location: 1),
            ], startPoint: from, endPoint: to)
        }
    }
}

/// Static workspace name for the iOS session list and new-session navigation bars.
/// `.fixedSize()` keeps iOS 26's leading toolbar slot from compressing even short names. The list
/// also hides this item's shared background so the drawer button keeps its own glass circle.
///
/// The session list passes `status`: a line under the name while the Open list on screen is not yet
/// known to be the server's (`AppModel.openListStatus`; docs/mocks/ios-launch-updating). `empty`
/// says the list has no rows to be stale yet, and `retry` is what the Offline line's tap does.
/// `scope` is the list's view: anything but Open is named on that line (docs/mocks/ios-folder-page-scope).
struct WorkspaceTitle: View {
    @Environment(\.l10n) private var l10n
    let name: String
    var status: OpenListFreshness.Status? = nil
    var scope: SessionView = .open
    var empty = false
    var retry: () -> Void = {}

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(name)
                .font(.barTitle).foregroundStyle(.primary).lineLimit(1).truncationMode(.tail)
                .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listWorkspaceLabel, ["name": .text(name)]))
            if let status {
                statusLine(status).transition(.opacity)
            } else if scope != .open {
                Text(scope.localizedTitle(l10n))
                    .font(.orbitMeta.weight(.semibold)).foregroundStyle(.secondary)
                    .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listShowing, ["view": .text(scope.localizedTitle(l10n))]))
            }
        }
        .fixedSize()
        .animation(.easeOut(duration: 0.2), value: status)
    }

    @ViewBuilder
    private func statusLine(_ status: OpenListFreshness.Status) -> some View {
        switch status {
        case .updating, .connecting:
            HStack(spacing: 4) {
                ProgressView().controlSize(.mini)
                Text(l10n.t(status == .connecting ? OrbitL10n.Sessions.listConnecting
                            : empty ? OrbitL10n.Sessions.listLoadingSessions : OrbitL10n.Sessions.listUpdating))
            }
            .font(.orbitMeta).foregroundStyle(.secondary)
            .accessibilityElement(children: .combine)
        case .offline:
            Button(action: retry) {
                HStack(spacing: 4) {
                    Circle().fill(Color.orange).frame(width: 6, height: 6)
                    Text(l10n.t(OrbitL10n.Sessions.listOfflineRetry))
                }
                .font(.orbitMeta).foregroundStyle(.orange)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listOfflineLabel))
            .accessibilityHint(l10n.t(OrbitL10n.Sessions.listOfflineHint))
        }
    }
}

/// Clickable title used by the iOS task list.
///
/// `.fixedSize()` is load-bearing, not tidiness. iOS 26 hands a *custom* item in the leading slot a
/// proposal far narrower than the item's own content: measured on an iPhone 17 Pro Max simulator
/// (`.ios-probe` probe, iOS 26 — the same arrangement the shipped bar has), the label drew the name
/// at 14.7pt against an ideal of 37.7pt for `orbit`, and 14.7 against 125.3 for `wikova-develop`
/// — i.e. a two-letter "or" on a bar with ~190pt of empty space beside it. Nothing else in the bar
/// was doing it: removing the two trailing buttons, or the `.navigationBarDrawer` search field,
/// left the name at 14.7. `.fixedSize()` makes the control answer with its ideal width instead, and
/// both names then measure FULL; so does a `Menu`. `.layoutPriority(1)` on the name does not (still
/// 14.7), and neither does dropping the `Button` for a bare `Text` (31.7 of 37.7).
///
/// The one case this does not cover is a name wider than the bar itself, which would be clipped
/// rather than truncated — today's longest workspace name is 125pt against ~250pt of room.
///
/// Its sibling on the task list's bar is the item's *shared background*: iOS 26 would group this
/// control with the drawer button into one glass platter, so `TasksListView` declares the item with
/// `.sharedBackgroundVisibility(.hidden)` and the name draws on the bar instead. iOS 26 only, and
/// measured on an iPhone 17 Pro Max simulator like the widths above: with the system's shared
/// background the two share one 102pt platter, without it the name sits on the bar beside the
/// drawer button's own circle.
struct WorkspaceTitleSwitcher: View {
    @Environment(\.l10n) private var l10n
    let name: String
    /// What the name names, for VoiceOver ("Workspace: orbit. Switch"); nil is a workspace.
    var subject: String?
    /// A cap on the name's width, past which it truncates rather than pushing the bar's trailing
    /// buttons. Nil draws the whole name; a task list's title can be a sentence.
    var maxNameWidth: CGFloat?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(name)
                    .font(.barTitle).foregroundStyle(.primary).lineLimit(1).truncationMode(.tail)
                    .frame(maxWidth: maxNameWidth, alignment: .leading)
                Image(systemName: "chevron.down").font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listSwitchLabel, ["subject": .text(subject ?? l10n.t(OrbitL10n.Common.workspace)), "name": .text(name)]))
    }
}

