import SwiftUI
import OrbitKit

// Prompt optimizer in the composer (board docs/mocks/prompt-optimizer/01-board.png, frames 2–6):
// the ✦ Optimize button, the suggestion (a card above the composer on a Mac, `PromptOptimizationSheet`
// over it on a phone), the failure line and the Undo toast. Every rule is OrbitKit's (`PromptOptimizer`,
// `PromptOptimizerState`); these only draw it, so each takes what it shows and what its presses do.

/// The tint of text the optimizer added from context (frame 4; web `.composer-optimized-added` `--success-bg`).
private var addedTint: Color {
    #if os(macOS)
    OrbitTokens.Menu.successBg
    #else
    Color.green.opacity(0.18)
    #endif
}

#if os(macOS)
/// Web tokens used by the optimizer card and failure strip that are not in the generated palette slice
/// (`src/web/src/index.css`: `--invert-text`, `--fill-inset`, `--error-bg`, `--error-border`).
private enum PromptOptimizerWebPalette {
    static let invertText = Color(
        light: .white,
        dark: Color(red: 0x16 / 255, green: 0x17 / 255, blue: 0x1A / 255)
    )
    static let fillInset = Color(
        light: Color.black.opacity(0.05),
        dark: Color.black.opacity(0.25)
    )
    static let errorBg = Color(
        light: Color(red: 0xFD / 255, green: 0xEC / 255, blue: 0xEB / 255),
        dark: Color(red: 245 / 255, green: 74 / 255, blue: 69 / 255, opacity: 0.16)
    )
    static let errorBorder = Color(
        light: Color(red: 0xFF / 255, green: 0xCC / 255, blue: 0xC7 / 255),
        dark: Color(red: 245 / 255, green: 74 / 255, blue: 69 / 255, opacity: 0.38)
    )
}

/// Web `.composer-optimized-use`, `.composer-optimized-edit`, and `.composer-optimized-retry`:
/// 6pt corners, 13pt label, `3px 12px` padding.
private struct PromptOptimizerActionButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, ghost }
    let kind: Kind

    func makeBody(configuration: Configuration) -> some View {
        BodyView(configuration: configuration, kind: kind)
    }

    private struct BodyView: View {
        let configuration: ButtonStyle.Configuration
        let kind: Kind
        @State private var hovering = false

        var body: some View {
            let shape = RoundedRectangle(cornerRadius: OrbitTextScale.points(6), style: .continuous)
            configuration.label
                .font(.orbitSubtext)
                .lineLimit(1)
                .fixedSize()
                .foregroundStyle(foreground)
                .padding(.horizontal, 12)
                .padding(.vertical, 4)
                .background(background, in: shape)
                .overlay(shape.strokeBorder(border, lineWidth: 1))
                .opacity(configuration.isPressed ? 0.78 : 1)
                .contentShape(shape)
                .onHover { hovering = $0 }
        }

        private var foreground: Color {
            switch kind {
            case .primary: return PromptOptimizerWebPalette.invertText
            case .secondary: return OrbitTokens.Palette.text1
            case .ghost: return hovering ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text2
            }
        }

        private var background: Color {
            switch kind {
            case .primary: return hovering ? OrbitTokens.Palette.brandStrong : OrbitTokens.Palette.brand
            case .secondary: return hovering ? OrbitTokens.Palette.bgHover : OrbitTokens.Palette.bgRaised
            case .ghost: return hovering ? OrbitTokens.Palette.bgHover : .clear
            }
        }

        private var border: Color {
            switch kind {
            case .primary: return hovering ? OrbitTokens.Palette.brandStrong : OrbitTokens.Palette.brand
            case .secondary: return OrbitTokens.Palette.border
            case .ghost: return .clear
            }
        }
    }
}
#endif

/// Frame 2's ✦ Optimize beside Send, and frame 3's busy "Optimizing…", which cancels when pressed.
struct PromptOptimizeButton: View {
    let busy: Bool
    let action: () -> Void
    @Environment(\.l10n) private var l10n
    private var words: PromptOptimizerCopy.Words { .init(l10n) }
    #if os(macOS)
    @FocusState private var isFocused: Bool
    #endif
    private var showsFocus: Bool {
        #if os(macOS)
        isFocused
        #else
        false
        #endif
    }

    var body: some View {
        Button(action: action) {
            // A full footer folds the word away first (board composer-usage-tap 04): ✦ alone, or the
            // spinner alone while busy, in a 32pt pill, so the model name keeps its room.
            ViewThatFits(in: .horizontal) {
                pill(compact: false)
                pill(compact: true)
            }
        }
        .buttonStyle(.plain)
        #if os(macOS)
        .focused($isFocused)
        #endif
        .help(busy ? words.cancelHelp : words.optimizeHelpWithKeys)
        .accessibilityIdentifier(PromptOptimizerCopy.buttonIdentifier)
        .accessibilityLabel(busy ? words.optimizing : words.optimize)
    }

    private func pill(compact: Bool) -> some View {
        HStack(spacing: 4) {
            if busy {
                ProgressView().controlSize(.mini)
                if !compact { Text(words.optimizing) }
            } else {
                Text("✦")
                if !compact { Text(words.optimize) }
            }
        }
        .font(.orbitLabel.weight(.medium))
        .foregroundStyle(busy ? Color.secondary : Color.accentColor)
        .lineLimit(1)
        .fixedSize()
        .padding(.horizontal, compact ? 0 : 9)
        .frame(width: compact ? 32 : nil, height: 26)
        .background(busy ? Color.primary.opacity(showsFocus ? 0.09 : 0.05)
                         : Color.accentColor.opacity(showsFocus ? 0.16 : 0.10), in: Capsule())
        .overlay(Capsule().strokeBorder(busy ? Color.primary.opacity(0.12) : Color.accentColor.opacity(0.25),
                                        lineWidth: 1))
        .contentShape(Capsule())
    }
}

/// Frame 4: the suggestion. Matches web `.composer-optimized` (`src/web/src/components/PromptOptimizer.tsx`
/// + `index.css`): brand-tinted header carrying title, optional "Based on an earlier draft", optional
/// "Show in <language>" flip link and `×`; scrollable 14pt body sized to its text up to `maxTextHeight`;
/// "Used:" chips; optional "The agent receives the <language> version." note; and the actions bar with
/// Use (`Tab`), Edit, then use, Try again, and the keyboard hint. A Mac's; a phone shows `PromptOptimizationSheet`.
struct PromptOptimizationCard: View {
    let optimization: PromptOptimization
    let basedOnEarlierDraft: Bool
    @Binding var showingPrompt: Bool
    let glossLanguage: TranslationLanguage
    let use: () -> Void
    let editThenUse: () -> Void
    let tryAgain: () -> Void
    let dismiss: () -> Void
    @Environment(\.l10n) private var l10n
    private var words: PromptOptimizerCopy.Words { .init(l10n) }

    @State private var textHeight: CGFloat = 0
    @State private var hoveringFlip = false
    @State private var hoveringClose = false

    private var maxTextHeight: CGFloat {
        #if os(macOS)
        OrbitTextScale.points(260)
        #else
        260
        #endif
    }

    private var cardCornerRadius: CGFloat {
        #if os(macOS)
        OrbitTextScale.points(12)
        #else
        12
        #endif
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            // A fixed height from the measured text, capped at `maxTextHeight`: a flexible
            // `.frame(maxHeight: 260)` claims all 260pt in the composer band, leaving a 1–2 line
            // prompt floating vertically centered in empty space (`WorktreeBar` hits the same rule).
            ScrollView {
                promptBody
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { textHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: min(textHeight, maxTextHeight))

            if !optimization.chips.isEmpty {
                chips
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 10)
            }
            if optimization.gloss != nil {
                Text(words.agentReceives(optimization.promptLanguage))
                    .font(.orbitLabel)
                    .foregroundStyle(cardText2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 10)
            }
            cardDivider
            actions
        }
        .background(cardFill)
        .clipShape(RoundedRectangle(cornerRadius: cardCornerRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: cardCornerRadius, style: .continuous)
                .strokeBorder(cardBorder, lineWidth: 1)
        }
        #if os(macOS)
        .shadow(color: PromptOptimizerWebPalette.fillInset, radius: 12, y: 8)
        #endif
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("composer.optimization.card")
    }

    private var promptBody: some View {
        promptText
            .font(.orbitProse)
            .lineSpacing(ProseLayout.lineSpacing)
            .foregroundStyle(cardText1)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 12)
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
    }

    private var cardFill: Color {
        #if os(macOS)
        OrbitTokens.Palette.bgRaised
        #else
        Color(uiColor: .systemBackground)
        #endif
    }

    private var cardBorder: Color {
        #if os(macOS)
        OrbitTokens.Palette.brandBorder
        #else
        Color.accentColor.opacity(0.28)
        #endif
    }

    private var headerFill: Color {
        #if os(macOS)
        OrbitTokens.Palette.brandTint
        #else
        Color.accentColor.opacity(0.08)
        #endif
    }

    private var brandInk: Color {
        #if os(macOS)
        OrbitTokens.Palette.brand
        #else
        Color.accentColor
        #endif
    }

    private var brandHoverInk: Color {
        #if os(macOS)
        OrbitTokens.Palette.brandStrong
        #else
        Color.accentColor
        #endif
    }

    private var warningInk: Color {
        #if os(macOS)
        OrbitTokens.Palette.warning
        #else
        Color.orange
        #endif
    }

    private var cardText1: Color {
        #if os(macOS)
        OrbitTokens.Palette.text1
        #else
        Color.primary
        #endif
    }

    private var cardText2: Color {
        #if os(macOS)
        OrbitTokens.Palette.text2
        #else
        Color.secondary
        #endif
    }

    private var cardText3: Color {
        #if os(macOS)
        OrbitTokens.Palette.text3
        #else
        Color.secondary
        #endif
    }

    private var chipBorder: Color {
        #if os(macOS)
        OrbitTokens.Palette.border
        #else
        Color.primary.opacity(0.14)
        #endif
    }

    @ViewBuilder
    private var cardDivider: some View {
        #if os(macOS)
        OrbitTokens.Palette.borderSubtle.frame(height: 1)
        #else
        Divider()
        #endif
    }

    private var header: some View {
        HStack(spacing: 10) {
            Text("✦ \(words.cardTitle)")
                .font(.orbitSubtext.weight(.medium))
                .foregroundStyle(brandInk)
                .lineLimit(1)
            Spacer(minLength: 4)
            if basedOnEarlierDraft {
                Text(words.basedOnEarlierDraft)
                    .font(.orbitLabel)
                    .foregroundStyle(warningInk)
                    .lineLimit(1)
            }
            if optimization.gloss != nil {
                Button(showingPrompt ? words.showIn(glossLanguage)
                                     : words.showPrompt(optimization.promptLanguage)) {
                    showingPrompt.toggle()
                }
                .buttonStyle(.plain)
                .font(.orbitLabel)
                .underline()
                .foregroundStyle(hoveringFlip ? brandHoverInk : brandInk)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
                .onHover { hoveringFlip = $0 }
            }
            Button(action: dismiss) {
                Image(systemName: "xmark")
                    .font(.orbitLabel.weight(.medium))
                    .foregroundStyle(hoveringClose ? cardText1 : cardText3)
                    .padding(.horizontal, 4)
                    .frame(minHeight: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hoveringClose = $0 }
            .help(words.dismiss)
            .accessibilityLabel(words.dismiss)
            #if os(macOS)
            // Esc dismisses wherever focus is; in the box the field's own Esc does the same.
            .keyboardShortcut(.cancelAction)
            #endif
        }
        .padding(.leading, 16)
        .padding(.trailing, 12)
        .padding(.vertical, 8)
        .background(headerFill)
    }

    /// The gloss the card opens on (D2); or, flipped — and always without a gloss — the prompt, its
    /// additions tinted and its `code` spans monospaced.
    private var promptText: Text {
        if !showingPrompt, let gloss = optimization.gloss { return Text(gloss) }
        #if os(macOS)
        return promptRuns(optimization, codeFont: .orbitInlineCode)
        #else
        return promptRuns(optimization, codeStyle: .body)
        #endif
    }

    private var chips: some View {
        FlowLayout(spacing: 6) {
            Text(words.used)
                .font(.orbitLabel)
                .foregroundStyle(cardText3)
                .frame(height: 22)
            ForEach(optimization.chipWords(l10n), id: \.self) { chip in
                Text(chip)
                    .font(.orbitLabel)
                    .foregroundStyle(cardText2)
                    .lineLimit(1)
                    .padding(.horizontal, 8)
                    .frame(height: 22)
                    .overlay(Capsule().strokeBorder(chipBorder, lineWidth: 1))
            }
        }
    }

    private var actions: some View {
        HStack(spacing: 8) {
            #if os(macOS)
            Button(action: use) {
                // The key inside the button, as the web draws it; the box's Tab presses it.
                HStack(spacing: 8) {
                    Text(words.use)
                    Text(PromptOptimizerCopy.useKey).font(.orbitBadge).opacity(0.75)
                }
            }
            .buttonStyle(PromptOptimizerActionButtonStyle(kind: .primary))
            .accessibilityLabel(words.use)
            Button(words.editThenUse, action: editThenUse)
                .buttonStyle(PromptOptimizerActionButtonStyle(kind: .secondary))
            Button(words.tryAgain, action: tryAgain)
                .buttonStyle(PromptOptimizerActionButtonStyle(kind: .ghost))
            Spacer(minLength: 8)
            Text(words.keysHint)
                .font(.orbitFine)
                .foregroundStyle(cardText3)
                .lineLimit(1)
                .truncationMode(.tail)
            #else
            Button(action: use) { Text(words.use) }
                .buttonStyle(.borderedProminent)
                .accessibilityLabel(words.use)
            Button(words.editThenUse, action: editThenUse)
                .buttonStyle(.bordered)
            Button(words.tryAgain, action: tryAgain)
                .buttonStyle(.borderless)
            Spacer(minLength: 4)
            #endif
        }
        #if !os(macOS)
        .controlSize(.small)
        #endif
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }
}

/// The prompt the agent receives: what context added tinted, `code` spans monospaced in `codeFont`.
private func promptRuns(_ optimization: PromptOptimization, codeFont: Font) -> Text {
    var out = AttributedString()
    for run in PromptOptimizer.runs(optimization.segments) {
        var piece = AttributedString(run.text)
        if run.added { piece.backgroundColor = addedTint }
        if run.code { piece.font = codeFont }
        out.append(piece)
    }
    return Text(out)
}

/// The prompt the agent receives: what context added tinted, `code` spans monospaced in `codeStyle`.
private func promptRuns(_ optimization: PromptOptimization, codeStyle: Font.TextStyle) -> Text {
    promptRuns(optimization, codeFont: Font.system(codeStyle, design: .monospaced))
}

#if os(iOS)
/// Frame 4 on a phone: a sheet as tall as what it holds (long, it still drags to full height). A
/// standard header — × to dismiss, the title, ↻ to try again — then the owner's own language first:
/// the gloss, which is what Use inserts, with "Sent to the agent in English · Show" under it opening
/// the prompt the agent gets beneath, smaller and grey. Without a gloss the prompt itself is the text.
/// Then what was used, as one grey line, and Use / Edit full width where the thumb is.
struct PromptOptimizationSheet: View {
    let optimization: PromptOptimization
    let basedOnEarlierDraft: Bool
    /// Here: whether the prompt the agent gets shows under the gloss.
    @Binding var showingPrompt: Bool
    let use: () -> Void
    let edit: () -> Void
    let tryAgain: () -> Void
    let dismiss: () -> Void
    @Environment(\.l10n) private var l10n
    private var words: PromptOptimizerCopy.Words { .init(l10n) }

    @State private var headerHeight: CGFloat = 0
    @State private var contentHeight: CGFloat = 0
    @State private var actionsHeight: CGFloat = 0
    /// Starts on the fitted detent before anything is measured (the floor below).
    @State private var detent: PresentationDetent = .height(200)

    /// The fitted detent: the header, the words and the buttons, plus room for the drag indicator.
    private var fitted: PresentationDetent {
        .height(max(headerHeight + contentHeight + actionsHeight + 12, 200))
    }

    var body: some View {
        VStack(spacing: 0) {
            header
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headerHeight = $0 }
            ScrollView {
                content
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            actions
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { actionsHeight = $0 }
        }
        .padding(.top, 12)
        .presentationDetents([fitted, .large], selection: $detent)
        .presentationDragIndicator(.visible)
        // Follow the words as they change (Show / Hide), unless the owner dragged it to full height.
        .onChange(of: fitted) { _, now in if detent != .large { detent = now } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("composer.optimization.card")
    }

    private var header: some View {
        ZStack {
            Label { Text(words.cardTitle) } icon: { Image(systemName: "sparkles") }
                .font(.headline)
                .labelStyle(.titleAndIcon)
            HStack {
                circleButton("xmark", words.dismiss, action: dismiss)
                Spacer()
                circleButton("arrow.clockwise", words.tryAgain, action: tryAgain)
            }
        }
        .padding(.horizontal, 16)
    }

    private func circleButton(_ symbol: String, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .foregroundStyle(.primary)
                .frame(width: 44, height: 44)
                .background(Circle().fill(Color(uiColor: .tertiarySystemFill)))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 10) {
            if basedOnEarlierDraft {
                Text(words.basedOnEarlierDraft)
                    .font(.footnote).foregroundStyle(.secondary)
            }
            Group {
                if let gloss = optimization.gloss { Text(gloss) } else { promptRuns(optimization, codeStyle: .body) }
            }
            .font(.body)
            .textSelection(.enabled)
            if optimization.gloss != nil {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: "globe")
                    Text(words.sentToAgent(optimization.promptLanguage) + " ·")
                    Button(showingPrompt ? words.hide : words.show) {
                        showingPrompt.toggle()
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(Color.accentColor)
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
                if showingPrompt {
                    promptRuns(optimization, codeStyle: .footnote)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .padding(.leading, 12)
                        .overlay(alignment: .leading) {
                            Rectangle().fill(Color.secondary.opacity(0.35)).frame(width: 2)
                        }
                }
            }
            if !optimization.chips.isEmpty {
                Text(words.usedLine(optimization.chipWords(l10n)))
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.top, 14)
    }

    private var actions: some View {
        VStack(spacing: 10) {
            Button(action: use) {
                Text(words.use).fontWeight(.semibold).frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            Button(action: edit) {
                Text(words.edit).fontWeight(.semibold).frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .tint(.primary)
        }
        .controlSize(.large)
        .buttonBorderShape(.capsule)
        .padding(.horizontal, 20)
        .padding(.top, 16)
        .padding(.bottom, 8)
    }
}
#endif

/// Frame 6: "Couldn't optimize this draft. Try again" over the composer. The draft is untouched.
/// Matches web `.composer-optimize-failed` on macOS.
struct PromptOptimizationFailureLine: View {
    let retry: () -> Void
    let dismiss: () -> Void
    @Environment(\.l10n) private var l10n
    private var words: PromptOptimizerCopy.Words { .init(l10n) }

    @State private var hoveringClose = false

    var body: some View {
        HStack(spacing: 8) {
            Text(words.failed)
                .foregroundStyle(errorInk)
            Button(words.tryAgain, action: retry)
                .buttonStyle(.plain)
                .underline()
                .foregroundStyle(errorInk)
                .fontWeight(.medium)
            Spacer(minLength: 0)
            Button(action: dismiss) {
                Image(systemName: "xmark")
                    .font(.orbitLabel.weight(.medium))
                    .foregroundStyle(closeInk)
                    .padding(.horizontal, 4)
                    .frame(minHeight: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hoveringClose = $0 }
            .accessibilityLabel(words.dismiss)
        }
        #if os(macOS)
        .font(.orbitSubtext)
        .padding(.horizontal, 14).padding(.vertical, 8)
        .background(PromptOptimizerWebPalette.errorBg,
                    in: RoundedRectangle(cornerRadius: OrbitTextScale.points(8), style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OrbitTextScale.points(8), style: .continuous)
            .strokeBorder(PromptOptimizerWebPalette.errorBorder, lineWidth: 1))
        #else
        .font(.orbitLabel)
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Color.red.opacity(0.25)))
        #endif
    }

    private var errorInk: Color {
        #if os(macOS)
        OrbitTokens.Palette.error
        #else
        Color.red
        #endif
    }

    private var closeInk: Color {
        #if os(macOS)
        hoveringClose ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3
        #else
        Color.secondary
        #endif
    }
}

/// A guest's ✦ past the day's cap (project 3504qZwKVUy7ccEQYo3HR, D4): the server's sentence and a ×,
/// in the failure line's place and shape, with no Try again (web `PromptOptimizerCard`'s `limited`).
struct PromptOptimizationLimitLine: View {
    let message: String
    let dismiss: () -> Void
    @Environment(\.l10n) private var l10n
    private var words: PromptOptimizerCopy.Words { .init(l10n) }

    @State private var hoveringClose = false

    var body: some View {
        HStack(spacing: 8) {
            Text(words.dailyLimit(message))
                .foregroundStyle(errorInk)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Button(action: dismiss) {
                Image(systemName: "xmark")
                    .font(.orbitLabel.weight(.medium))
                    .foregroundStyle(closeInk)
                    .padding(.horizontal, 4)
                    .frame(minHeight: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hoveringClose = $0 }
            .accessibilityLabel(words.dismiss)
        }
        #if os(macOS)
        .font(.orbitSubtext)
        .padding(.horizontal, 14).padding(.vertical, 8)
        .background(PromptOptimizerWebPalette.errorBg,
                    in: RoundedRectangle(cornerRadius: OrbitTextScale.points(8), style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OrbitTextScale.points(8), style: .continuous)
            .strokeBorder(PromptOptimizerWebPalette.errorBorder, lineWidth: 1))
        #else
        .font(.orbitLabel)
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Color.red.opacity(0.25)))
        #endif
        .accessibilityIdentifier("guest-optimize-limit")
    }

    private var errorInk: Color {
        #if os(macOS)
        OrbitTokens.Palette.error
        #else
        Color.red
        #endif
    }

    private var closeInk: Color {
        #if os(macOS)
        hoveringClose ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3
        #else
        Color.secondary
        #endif
    }
}

/// Frame 5: "Draft replaced with the optimized prompt · Undo", for a few seconds after Use. On a Mac
/// ⌘Z presses it while it shows.
struct PromptOptimizationUndoToast: View {
    let undo: () -> Void
    @Environment(\.l10n) private var l10n
    private var words: PromptOptimizerCopy.Words { .init(l10n) }

    var body: some View {
        #if os(iOS)
        // A phone's: a centred capsule, Undo in bold accent rather than an underlined link.
        HStack(spacing: 14) {
            Text(words.replaced)
            Button(words.undo, action: undo)
                .buttonStyle(.plain)
                .fontWeight(.semibold)
                .foregroundStyle(Color.accentColor)
        }
        .font(.subheadline)
        .padding(.horizontal, 18).padding(.vertical, 12)
        .background(.regularMaterial, in: Capsule())
        .shadow(color: .black.opacity(0.25), radius: 12, y: 4)
        .frame(maxWidth: .infinity)
        #else
        HStack(spacing: 10) {
            Text(words.replaced)
                .foregroundStyle(Color.white)
            Button(words.undo, action: undo)
                .buttonStyle(.plain)
                .underline()
                .foregroundStyle(Color(red: 0.55, green: 0.70, blue: 1.0))
                .keyboardShortcut("z", modifiers: .command)
        }
        .font(.orbitLabel)
        .padding(.horizontal, 12).padding(.vertical, 7)
        .background(Color.black.opacity(0.85), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .frame(maxWidth: .infinity, alignment: .leading)
        #endif
    }
}
