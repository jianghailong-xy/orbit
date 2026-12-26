import SwiftUI
import OrbitKit

/// How a card that asks the owner something is drawn in the Mac's conversation: whole and in place,
/// as web's desktop `.approval-card` is, with no preview and no sheet. A card without a face keeps
/// the preview, which web's desktop keeps for the same ones (start, done, merge into main). The
/// phone reads nothing of this.
struct MacCardFace {
    /// `.approval-card`, `.coordinator-question`, `.criteria-decision` and `.is-tool-call`; `record`
    /// is the neutral frame of something that has ended.
    enum Tone { case brand, question, warning, toolCall, record }
    /// Who composed the card (web's `.criteria-provenance`).
    struct Chip {
        let text: String
        var brand = false
        var help: String? = nil

        static func orbit(_ l10n: OrbitL10n, brand: Bool = false) -> Chip {
            Chip(text: CriteriaDecisions.Words(l10n).provenanceLabel.uppercased(), brand: brand,
                 help: OwnerConfirmations.Words(l10n).authorshipTitle)
        }
    }
    /// Where the matter stands, straight after the title (web's `.exception-tag`).
    struct Tag {
        enum Tint { case brand, success, quiet }
        let text: String
        let tint: Tint
    }

    /// Web's heading, where it is longer than the phone's.
    var title: String? = nil
    var tone: Tone = .brand
    var symbol: String? = nil
    var chip: Chip? = nil
    /// Quiet words before the chip ("submitted 7:59 PM").
    var note: String? = nil
    var tag: Tag? = nil
    /// The line under the body, on a rule of its own (web's `.exception-owner`).
    var footer: String? = nil
    /// The tool's name, or how many wait.
    var badge: String? = nil
    /// The answers one per line at the card's width, with no rule over them (`.decision-ask-actions`).
    var stackedActions = false
    /// False for a record, which has nothing to press.
    var hasActions = true
}

private struct InMacCardKey: EnvironmentKey {
    static let defaultValue = false
}

private struct StackedCardActionsKey: EnvironmentKey {
    static let defaultValue = false
}

private struct AskingSubagentKey: EnvironmentKey {
    static let defaultValue: String? = nil
}

extension EnvironmentValues {
    /// The SubAgent line over the head of a card one asked (`SubagentBlock.askingLine`).
    var askingSubagent: String? {
        get { self[AskingSubagentKey.self] }
        set { self[AskingSubagentKey.self] = newValue }
    }

    /// Inside `MacAskCard`, whose head already names the card and who composed it.
    var inMacCard: Bool {
        get { self[InMacCardKey.self] }
        set { self[InMacCardKey.self] = newValue }
    }

    var stackedCardActions: Bool {
        get { self[StackedCardActionsKey.self] }
        set { self[StackedCardActionsKey.self] = newValue }
    }
}

/// A line the Mac's card says in its head, so the body does not say it again.
struct SaidInMacHead<Content: View>: View {
    @Environment(\.inMacCard) private var inMacCard
    @ViewBuilder let content: () -> Content

    var body: some View {
        if !inMacCard { content() }
    }
}

/// Web's `.card-action` tones.
enum CardActionTone { case primary, secondary, outline, accent }

extension View {
    /// A card's answer: web's button on the Mac, the system's own on the phone.
    @ViewBuilder func cardAction(_ tone: CardActionTone) -> some View {
        #if os(macOS)
        buttonStyle(MacCardActionStyle(tone: tone))
        #else
        if tone == .primary { buttonStyle(.borderedProminent) } else { buttonStyle(.bordered) }
        #endif
    }
}

/// The caption over one part of a card: web's small capitals on the Mac, a quiet label on the phone.
struct CardCaption: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        #if os(macOS)
        Text(text)
            .font(.orbitRowNote).textCase(.uppercase).kerning(0.4)
            .foregroundStyle(OrbitTokens.Palette.text3)
            .frame(maxWidth: .infinity, alignment: .leading)
        #else
        Text(text).font(.orbitLabel).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
        #endif
    }
}

#if os(macOS)
extension View {
    /// An exception card's press in the weight the model gave it (web's `PressButton`).
    @ViewBuilder func exceptionPress(_ tier: ExceptionCards.PressTier, danger: Bool = false) -> some View {
        switch tier {
        case .primary where danger: buttonStyle(.borderedProminent).tint(OrbitTokens.Palette.error)
        case .primary: cardAction(.primary)
        case .secondary: cardAction(.secondary)
        case .link:
            buttonStyle(.plain).font(.orbitLabel).underline()
                .foregroundStyle(danger ? OrbitTokens.Palette.error : OrbitTokens.Palette.text2)
        }
    }
}

/// Web's desktop card, part for part: the head on its tint, a rule from edge to edge, the body, and
/// the answers under another rule. The body is never a scroll box of its own: the transcript scrolls.
struct MacAskCard<Content: View, Actions: View>: View {
    let title: String
    let face: MacCardFace
    let dimmed: Bool
    let content: Content
    let actions: Actions

    init(title: String, face: MacCardFace, dimmed: Bool = false,
         @ViewBuilder content: () -> Content, @ViewBuilder actions: () -> Actions) {
        self.title = face.title ?? title
        self.face = face
        self.dimmed = dimmed
        self.content = content()
        self.actions = actions()
    }

    @Environment(\.askingSubagent) private var askingSubagent

    private typealias Palette = OrbitTokens.Palette

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: face.tone == .toolCall ? 12 : 10)
        VStack(alignment: .leading, spacing: 0) {
            if let askingSubagent {
                AskingSubagentLine(text: askingSubagent, inset: inset)
                    .background { Rectangle().fill(headFill) }
            }
            head
            rule
            VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) { content }
                .environment(\.inMacCard, true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, inset).padding(.vertical, 10)
                .background { Rectangle().fill(raised ? Palette.bgRaised : .clear) }
            if face.hasActions {
                if !face.stackedActions { rule }
                VStack(alignment: .leading, spacing: 8) { CardAnswer { actions } }
                    .environment(\.stackedCardActions, face.stackedActions)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, inset)
                    .padding(.top, face.stackedActions ? 0 : 10).padding(.bottom, 10)
                    .background { Rectangle().fill(footFill) }
            }
            if let footer = face.footer {
                rule
                Text(footer)
                    .font(.orbitLabel).foregroundStyle(Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, inset).padding(.vertical, 8)
                    .background { Rectangle().fill(Palette.bgRaised) }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .background(fill, in: shape)
        .clipShape(shape)
        .overlay { shape.strokeBorder(edge, lineWidth: face.tone == .question ? 1.5 : 1) }
        .opacity(dimmed ? 0.72 : 1)
        // A fold opened or a box typed into makes the row taller, which the List does not see.
        .background { GeometryReader { RowHeightNudge(open: $0.size.height.rounded()) } }
    }

    private var head: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if let symbol = face.symbol {
                Image(systemName: symbol).font(.orbitSubtext)
                    .foregroundStyle(face.tone == .warning ? Palette.warning : Palette.brand)
                    .accessibilityHidden(true)
            }
            Text(title)
                .font(.orbitProse.weight(.semibold)).foregroundStyle(Palette.text1)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: face.tag == nil ? .infinity : nil, alignment: .leading)
            if let tag = face.tag {
                stateTag(tag)
                Spacer(minLength: 0)
            }
            if let note = face.note {
                Text(note).font(.orbitLabel).foregroundStyle(Palette.text3).lineLimit(1).fixedSize()
            }
            if let badge = face.badge { self.badge(badge) }
            if let chip = face.chip { MacCardChip(chip: chip, quiet: face.tone == .record) }
        }
        .padding(.horizontal, inset).padding(.top, askingSubagent == nil ? 10 : 4).padding(.bottom, 10)
        .background { Rectangle().fill(headFill) }
    }

    private func badge(_ text: String) -> some View {
        let warning = face.tone == .warning
        return Text(text)
            .font(.orbitCaps.weight(.medium))
            .foregroundStyle(warning ? Palette.warning : Palette.brandStrong)
            .lineLimit(1).truncationMode(.middle)
            .padding(.horizontal, 8).padding(.vertical, 2)
            .background(Palette.bgRaised, in: Capsule(style: .circular))
            // Circular: the default style's border spills a small bar past each end of a pill this short.
            .overlay { Capsule(style: .circular).strokeBorder(warning ? Palette.warningBorder : Palette.brandBorder) }
    }

    private func stateTag(_ tag: MacCardFace.Tag) -> some View {
        let shape = RoundedRectangle(cornerRadius: 4)
        let ink: Color, fill: Color, edge: Color
        switch tag.tint {
        case .brand: (ink, fill, edge) = (Palette.brand, Palette.brandTint, Palette.brandBorder)
        case .success:
            (ink, fill, edge) = (Palette.successSolid, OrbitTokens.Menu.successBg, Palette.successSolid.opacity(0.4))
        case .quiet: (ink, fill, edge) = (Palette.text3, .clear, Palette.border)
        }
        return Text(tag.text)
            .font(.orbitCaps).foregroundStyle(ink)
            .fixedSize()
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(fill, in: shape)
            .overlay { shape.strokeBorder(edge) }
    }

    private var rule: some View {
        Rectangle().fill(line).frame(height: 1)
    }

    private var inset: CGFloat { face.tone == .toolCall ? 16 : 14 }
    /// The bodies web draws on `--bg-raised`; the others sit on the card's tint.
    private var raised: Bool { face.tone != .brand }

    private var line: Color {
        switch face.tone {
        case .brand, .question: return Palette.brandBorder
        case .warning: return Palette.warningBorder
        case .toolCall, .record: return Palette.borderSubtle
        }
    }
    private var edge: Color {
        switch face.tone {
        case .brand, .question: return Palette.brand
        case .warning: return Palette.warningBorder
        case .toolCall: return Palette.brandBorder
        case .record: return Palette.border
        }
    }
    private var fill: Color {
        switch face.tone {
        case .brand, .question: return Palette.brandTint
        case .warning: return Palette.warningBg
        case .toolCall, .record: return Palette.bgRaised
        }
    }
    private var headFill: Color {
        switch face.tone {
        case .toolCall: return Palette.brandTint.opacity(0.55)
        case .record: return Palette.bgSubtle
        case .brand, .question, .warning: return .clear
        }
    }
    private var footFill: Color {
        switch face.tone {
        case .brand, .question: return .clear
        case .warning, .record: return Palette.bgRaised
        case .toolCall: return Palette.bgSubtle
        }
    }
}

/// Who composed what it stands beside, boxed (web's `.criteria-provenance`).
struct MacCardChip: View {
    let chip: MacCardFace.Chip
    /// On a record, which no longer asks (web's `.is-quiet`).
    var quiet = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 4)
        Text(chip.text)
            .font(.orbitCaps).kerning(0.4)
            .foregroundStyle(quiet ? OrbitTokens.Palette.text3
                                   : chip.brand ? OrbitTokens.Palette.brand : OrbitTokens.Palette.warning)
            .fixedSize()
            .padding(.horizontal, quiet ? 6 : 7).padding(.vertical, quiet ? 1 : 2)
            .background(quiet ? OrbitTokens.Palette.bgSubtle : OrbitTokens.Palette.bgRaised, in: shape)
            .overlay {
                shape.strokeBorder(quiet ? OrbitTokens.Palette.border
                                         : chip.brand ? OrbitTokens.Palette.brand : OrbitTokens.Palette.warningBorder)
            }
            .help(chip.help ?? "")
    }
}

/// Which SubAgent asks, over the card's head (web's `.approval-subagent`).
struct AskingSubagentLine: View {
    let text: String
    let inset: CGFloat

    var body: some View {
        Text(text)
            .font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
            .lineLimit(1).truncationMode(.tail)
            .help(text)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, inset).padding(.top, 8)
    }
}

/// Web's `.card-action`: 13/500 in a 31pt box with a 7pt radius. The primary one is the filled one,
/// and pale until it can be pressed.
struct MacCardActionStyle: ButtonStyle {
    let tone: CardActionTone

    func makeBody(configuration: Configuration) -> some View {
        Face(configuration: configuration, tone: tone)
    }

    private struct Face: View {
        let configuration: Configuration
        let tone: CardActionTone
        @Environment(\.isEnabled) private var isEnabled
        @Environment(\.stackedCardActions) private var stacked
        @State private var hovering = false

        private typealias Palette = OrbitTokens.Palette

        var body: some View {
            let shape = RoundedRectangle(cornerRadius: 7)
            configuration.label
                .font(.orbitProseAside.weight(.medium))
                .lineLimit(1)
                .frame(maxWidth: stacked ? .infinity : nil)
                .padding(.horizontal, 14).padding(.vertical, 7)
                .foregroundStyle(ink)
                .background(fill, in: shape)
                .overlay { shape.strokeBorder(edge) }
                .contentShape(shape)
                .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.5)
                .onHover { hovering = $0 }
        }

        private var ink: Color {
            switch tone {
            case .primary: return isEnabled ? .white : Palette.text3
            case .secondary: return Palette.text2
            case .outline: return Palette.brand
            case .accent: return Palette.brandStrong
            }
        }
        private var fill: Color {
            guard isEnabled else { return tone == .accent ? Palette.brandTint : Palette.bgRaised }
            switch tone {
            case .primary: return hovering ? Palette.brandStrong : Palette.brand
            case .secondary: return hovering ? Palette.bgHover : Palette.bgRaised
            case .outline: return hovering ? Palette.brandTint : Palette.bgRaised
            case .accent: return hovering ? Palette.brandBorder : Palette.brandTint
            }
        }
        private var edge: Color {
            switch tone {
            case .primary: return isEnabled ? .clear : Palette.border
            case .secondary: return Palette.border
            case .outline, .accent: return Palette.brandBorder
            }
        }
    }
}

/// Web's `.dag-impact` pills: what the write does, before anything else.
struct MacImpactPills: View {
    let pills: [DesktopImpact]

    var body: some View {
        FlowLayout(spacing: 8) {
            ForEach(pills) { pill in
                Text(pill.text)
                    .font(.orbitNote.weight(pill.tone == .plain ? .regular : .semibold))
                    .foregroundStyle(ink(pill.tone))
                    .padding(.horizontal, 9).padding(.vertical, 3)
                    .background(fill(pill.tone), in: RoundedRectangle(cornerRadius: 6))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func ink(_ tone: DesktopImpact.Tone) -> Color {
        switch tone {
        case .plain: return OrbitTokens.Palette.text2
        case .run: return OrbitTokens.Palette.successSolid
        case .block: return OrbitTokens.Palette.warning
        }
    }
    private func fill(_ tone: DesktopImpact.Tone) -> Color {
        switch tone {
        case .plain: return OrbitTokens.Palette.bgRaised
        case .run: return OrbitTokens.Palette.successSolid.opacity(0.14)
        case .block: return OrbitTokens.Palette.warning.opacity(0.16)
        }
    }
}

/// One line of web's `.dag-approval-ops`: the mark, the words, and a quiet aside.
private struct MacOpRow: View {
    let mark: String
    var brand = false
    let text: String
    var aside: String? = nil

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            Text(mark).fontWeight(.bold)
                .foregroundStyle(brand ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
                .frame(width: 10, alignment: .leading)
            Text(text).foregroundStyle(OrbitTokens.Palette.text1)
                .fixedSize(horizontal: false, vertical: true)
            if let aside {
                Text(aside).font(.orbitCardFoot)
                    .foregroundStyle(OrbitTokens.Palette.text3).fixedSize()
            }
        }
        .font(.orbitNote)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The quiet line at the foot of a part (web's `.dag-approval-foot`).
private struct MacCardFoot: View {
    let text: String

    var body: some View {
        Text(text).font(.orbitCardFoot)
            .foregroundStyle(OrbitTokens.Palette.text3)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// What a batch would create: web's `BatchCreateBody`.
struct MacBatchBody: View {
    @Environment(\.l10n) private var l10n
    let batch: BatchApprovalPreview

    var body: some View {
        MacImpactPills(pills: DesktopCards.impact(batch, withZeroStarting: true, l10n: l10n))
        if let lands = DesktopCards.batchLands(batch, l10n: l10n) { MacCardFoot(text: lands) }
        VStack(alignment: .leading, spacing: 4) {
            CardCaption(DesktopCards.batchCaption(batch, l10n: l10n))
            MacBatchPicture(tasks: batch.tasks)
            if batch.titlesTruncated > 0 { MacCardFoot(text: ApprovalWords(l10n).more(batch.titlesTruncated)) }
        }
    }
}

/// The batch's shape on the project page's own canvas while that fits legibly, else its titles.
/// Nothing on it opens: no task here exists yet.
private struct MacBatchPicture: View {
    @Environment(\.l10n) private var l10n
    let tasks: [BatchPreviewTask]
    /// The card's inner width at its full 720; a narrower window has the titles.
    private static let width: CGFloat = 690

    var body: some View {
        if let drawing {
            ViewThatFits(in: .horizontal) {
                VStack(alignment: .leading, spacing: 6) {
                    canvas(drawing)
                    if let outside = DesktopCards.waitsOutside(tasks, l10n: l10n) { MacCardFoot(text: outside) }
                }
                titles
            }
        } else {
            titles
        }
    }

    private var drawing: StartPlanDrawing? {
        guard case .fitted(let drawing) = StartProject.planOutcome(DesktopCards.batchGraph(tasks),
                                                                   planWidth: Double(Self.width), layout: .compact)
        else { return nil }
        return drawing
    }

    private func canvas(_ drawing: StartPlanDrawing) -> some View {
        let scale = CGFloat(drawing.scale)
        let shape = RoundedRectangle(cornerRadius: 10)
        return ProjectGraphCanvas(layout: drawing.layout, edges: drawing.edges) { _ in }
            .scaleEffect(scale, anchor: .topLeading)
            .frame(width: CGFloat(drawing.layout.width) * scale, height: CGFloat(drawing.layout.height) * scale,
                   alignment: .topLeading)
            .allowsHitTesting(false)
            .frame(width: Self.width)
            .background(OrbitTokens.Palette.bgRaised, in: shape)
            .overlay { shape.strokeBorder(OrbitTokens.Palette.borderSubtle) }
    }

    private var titles: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(tasks.enumerated()), id: \.offset) { _, task in
                MacOpRow(mark: "+", text: task.title, aside: DesktopCards.waitsOn(task, l10n: l10n))
            }
        }
    }
}

/// What a restructure would do: web's `DagChangeBody`.
struct MacDagBody: View {
    @Environment(\.l10n) private var l10n
    let dag: DagApprovalPreview

    var body: some View {
        if !dag.note.isEmpty {
            Text(dag.note).font(.orbitProse).frame(maxWidth: .infinity, alignment: .leading)
        }
        MacImpactPills(pills: DesktopCards.impact(dag, l10n: l10n))
        if !dag.ops.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                CardCaption(l10n.t(OrbitL10n.Sessions.approvalDagEdgesWritten))
                ForEach(Array(dag.ops.enumerated()), id: \.offset) { _, op in
                    MacOpRow(mark: op.op == "add" ? "+" : "−", brand: op.op == "add", text: ApprovalWords(l10n).sentence(op),
                             aside: op.noop ? l10n.t(OrbitL10n.Sessions.approvalDagAlreadySo) : nil)
                        .opacity(op.noop ? 0.55 : 1)
                }
            }
        }
        if !dag.changes.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                CardCaption(l10n.t(OrbitL10n.Sessions.approvalDagChanges))
                ForEach(Array(dag.changes.enumerated()), id: \.offset) { _, change in
                    Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(change.title).frame(maxWidth: .infinity, alignment: .leading)
                        Text("\(change.from) → \(change.to)")
                            .foregroundStyle(OrbitTokens.Palette.text3).fixedSize()
                    }
                    .font(.orbitNote)
                }
            }
        }
        MacCardFoot(text: ApprovalWords(l10n).edges(dag))
    }
}

/// What a blocker asked for, and why the agent says it no longer applies: web's `BlockerResolveBody`.
struct MacBlockerBody: View {
    @Environment(\.l10n) private var l10n
    let blocker: BlockerResolvePreview

    var body: some View {
        if !blocker.about.isEmpty { CardCaption(ApprovalWords(l10n).about(blocker)) }
        MarkdownView(source: blocker.requiredAction).font(.orbitProse)
            .frame(maxWidth: .infinity, alignment: .leading)
        CardCaption(l10n.t(OrbitL10n.Sessions.approvalBlockerReason))
        MarkdownView(source: blocker.reason).font(.orbitProse)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// What "Always allow" remembers, under the answers (web's `.approval-remember-scope`).
struct MacRememberScope: View {
    @Environment(\.l10n) private var l10n
    let names: [String]

    var body: some View {
        let hidden = names.dropFirst(DesktopCards.maxShownRules)
        FlowLayout(spacing: 6, lineSpacing: 4) {
            Text(l10n.t(OrbitL10n.Sessions.approvalAlwaysAllowRemembers)).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
            ForEach(Array(names.prefix(DesktopCards.maxShownRules).enumerated()), id: \.offset) { _, name in
                chip(name).font(.orbitMonoFine)
            }
            if !hidden.isEmpty {
                chip(ApprovalWords(l10n).more(hidden.count)).font(.orbitCardFoot)
                    .help(hidden.joined(separator: ", "))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func chip(_ text: String) -> some View {
        let shape = RoundedRectangle(cornerRadius: 5)
        return Text(text).foregroundStyle(OrbitTokens.Palette.text1)
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(OrbitTokens.Palette.bgRaised, in: shape)
            .overlay { shape.strokeBorder(OrbitTokens.Palette.border) }
    }
}
#endif
