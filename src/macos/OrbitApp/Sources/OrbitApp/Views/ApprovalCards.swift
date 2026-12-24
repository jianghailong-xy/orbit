import SwiftUI
import OrbitKit

/// One pending approval, dispatched to the right card by kind (tool permission / AskUserQuestion
/// form / ExitPlanMode). Rendered inline in the transcript as the agent's latest turn — mirroring
/// web, whose AgentView places the ApprovalPanel right after the messages. So the card scrolls with
/// the conversation and a long AskUserQuestion form wraps in full (the transcript's own scroll gives
/// it unbounded height) instead of being crushed into the fixed, non-scrolling panel that used to sit
/// above the composer and truncated every line.
///
/// All three share one shape — `ApprovalHeader` on top, `ApprovalActions` at the bottom, the toned
/// surface of `approvalChrome` around them — so the one row in the transcript that *stops the turn*
/// is recognizable as a family at a glance. The metrics inside that shape fork by platform
/// (`ApprovalMetrics`): on iPhone these controls are the only way to answer, so every target is a
/// real one, where macOS keeps the denser layout a pointer is fine with.
struct ApprovalCard: View {
    let console: ConsoleModel
    let approval: PendingApproval

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            switch approval.kind {
            case .question: QuestionCard(console: console, approval: approval)
            case .plan:     PlanCard(console: console, approval: approval)
            case .tool:     ToolApprovalCard(console: console, approval: approval)
            }
            // Settings › Translation (1A): the last answer was refused untranslated.
            UntranslatedDecisionRow(console: console, approval: approval)
        }
        .environment(\.approvalReviewTarget, .approval(id: approval.id))
        #if os(macOS)
        .environment(\.askingSubagent, SubagentBlock.askingLine(approval, state: console.state,
                                                                runs: console.subagentRuns))
        #endif
    }
}

// MARK: - shared card language

/// Card metrics, forked because the two clients are answered with different instruments: a phone
/// card is roomier and its answer rows meet the 44pt touch minimum (a tap has no hover to aim with,
/// and a mis-tap here runs a command), while macOS keeps the compact sizing that suits a pointer in
/// a much wider transcript column.
///
/// The action buttons deliberately do NOT run at `.controlSize(.large)`: 50pt-tall bars read as
/// bulky stacked three-deep on a phone. They keep the system's default height and take their target
/// from spanning the card instead — a full-width 34pt bar is far easier to hit than the
/// content-width pill it replaced, even though it's under 44pt.
enum ApprovalMetrics {
    #if os(iOS)
    static let padding: CGFloat = 14
    static let radius: CGFloat = 14
    static let spacing: CGFloat = 12
    static let rowRadius: CGFloat = 10
    static let rowMinHeight: CGFloat = 44
    #else
    static let padding: CGFloat = 10
    static let radius: CGFloat = 10
    static let spacing: CGFloat = 8
    static let rowRadius: CGFloat = 8
    static let rowMinHeight: CGFloat = 0
    #endif
    /// A review sheet's footer: full-width bars on a phone; on macOS the buttons sit left, as web's.
    #if os(iOS)
    static let footerAlignment: HorizontalAlignment = .center
    #else
    static let footerAlignment: HorizontalAlignment = .leading
    #endif
}

extension View {
    /// The card surface: the same toned wash as before — it says "this one is waiting on you"
    /// without shouting — now closed by a hairline in the same tone. The wash alone is 7% of a
    /// colour, which on the dark transcript left the card with no edge at all: it read as loose text
    /// with buttons under it rather than as one object to answer.
    ///
    /// `dimmed` takes the whole card down to 72% — content, wash and hairline together, the mock's
    /// `opacity: .72` — for a delivered card that is no longer a question (the owner's call,
    /// 2026-09-11). It is set here and nowhere else, so no card is dimmed twice.
    ///
    /// `dashed` draws the hairline dashed, as every card still waiting on the queue is.
    ///
    /// `emphasized` draws the edge solid and heavier, for the one card that must not be scrolled
    /// past: a coordinator question still waiting on the owner (the owner's pick, 2026-11-13).
    ///
    /// `mac` is the head and frame the Mac draws instead, as web does (`MacAskCard`): the card's own
    /// `ApprovalHeader` and `SaidInMacHead` lines step aside for that head.
    @ViewBuilder func approvalChrome(_ tone: Color, dimmed: Bool = false, dashed: Bool = false,
                                     emphasized: Bool = false, mac face: MacCardFace?) -> some View {
        #if os(macOS)
        if let face {
            MacAskCard(title: "", face: face, dimmed: dimmed) { self } actions: { EmptyView() }
        } else {
            approvalChrome(tone, dimmed: dimmed, dashed: dashed, emphasized: emphasized)
        }
        #else
        approvalChrome(tone, dimmed: dimmed, dashed: dashed, emphasized: emphasized)
        #endif
    }

    func approvalChrome(_ tone: Color, dimmed: Bool = false, dashed: Bool = false,
                        emphasized: Bool = false) -> some View {
        padding(ApprovalMetrics.padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(tone.opacity(0.07), in: RoundedRectangle(cornerRadius: ApprovalMetrics.radius))
            .overlay {
                RoundedRectangle(cornerRadius: ApprovalMetrics.radius)
                    .strokeBorder(tone.opacity(emphasized ? 1 : 0.28),
                                  style: StrokeStyle(lineWidth: emphasized ? 1.5 : 1, dash: dashed ? [4, 3] : []))
            }
            .opacity(dimmed ? 0.72 : 1)
    }

    /// The neutral frame of a record at rest: web's raised surface on the Mac, a grey wash on the phone.
    @ViewBuilder func recordChrome(dashed: Bool = false) -> some View {
        #if os(macOS)
        let shape = RoundedRectangle(cornerRadius: ApprovalMetrics.radius)
        padding(ApprovalMetrics.padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(OrbitTokens.Palette.bgRaised, in: shape)
            .overlay {
                shape.strokeBorder(OrbitTokens.Palette.border,
                                   style: StrokeStyle(lineWidth: 1, dash: dashed ? [4, 3] : []))
            }
        #else
        approvalChrome(.gray, dashed: dashed)
        #endif
    }
}

extension View {
    /// The *label* of a card action, stretched to the card's width on iOS. It has to be the label:
    /// a bordered button draws its capsule around the label, so `.frame(maxWidth: .infinity)` applied
    /// outside `.buttonStyle` widens only the layout frame and leaves the capsule hugging its text,
    /// centred in the gap — which is exactly what shipped in v0.1.2-beta.22 (Submit and "Chat about
    /// this" came out as two centred pills of different widths instead of one stacked column).
    /// macOS keeps its labels hugging, so a row of buttons still reads as buttons.
    @ViewBuilder func approvalActionLabel() -> some View {
        #if os(iOS)
        frame(maxWidth: .infinity)
        #else
        self
        #endif
    }
}

/// A card's identity row: toned icon chip · what is being asked, in words · an optional trailing
/// badge (the tool's name). The chip is the transcript's own tool-row language, so an approval reads
/// as part of the conversation rather than as a dialog dropped into it.
struct ApprovalHeader: View {
    let symbol: String
    let title: String
    let tone: Color
    var badge: String? = nil
    /// A small word drawn straight after the title, in the tone's own chip language — the exception
    /// card's "Fixing" tag while a repair task is live (board card-ui-polish ①).
    var inlineTag: String? = nil
    /// The tag's colour, where it is not the header's: the Handling tag's blue, which the board's
    /// Fixing tag shares, on a card whose own tone is the exception's amber.
    var inlineTagTint: Color? = nil
    /// The title that is a sentence the board draws whole ("Create task that starts on a condition?") wraps.
    var titleLines: Int = 1
    /// The Mac's card names itself in its own head (`MacAskCard`).
    @Environment(\.inMacCard) private var inMacCard

    var body: some View {
        if !inMacCard { row }
    }

    private var row: some View {
        HStack(spacing: 8) {
            Image(systemName: symbol)
                .font(.orbitMeta)
                .foregroundStyle(tone)
                .frame(width: 22, height: 22)
                .background(tone.opacity(0.16), in: RoundedRectangle(cornerRadius: 6))
            Text(title)
                .font(.orbitProse.bold())
                .foregroundStyle(.primary)
                .lineLimit(titleLines)
                .fixedSize(horizontal: false, vertical: titleLines > 1)
                .layoutPriority(1)      // a long MCP tool name truncates; the ask never does
            if let inlineTag {
                Text(inlineTag)
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(inlineTagTint ?? tone)
                    .lineLimit(1)
                    .fixedSize()
                    .padding(.horizontal, 7).padding(.vertical, 2)
                    .background((inlineTagTint ?? tone).opacity(0.16), in: Capsule())
                    .overlay(Capsule().strokeBorder((inlineTagTint ?? tone).opacity(0.35),
                                                    lineWidth: 1))
            }
            Spacer(minLength: 4)
            if let badge {
                Text(badge)
                    .font(.orbitMonoFine)
                    .foregroundStyle(tone)
                    .lineLimit(1)
                    .truncationMode(.middle)   // `mcp__orbit__…_create` keeps both ends
                    .padding(.horizontal, 7).padding(.vertical, 2)
                    .background(tone.opacity(0.16), in: Capsule())
            }
        }
    }
}

/// The card's decisions. Stacked full-width on iOS: three buttons can't share a phone row without
/// the long "remember …" label crushing the others (web's ApprovalPanel does the same under 600px),
/// and stacking keeps a destructive Deny from sitting a thumb-width from Allow. macOS keeps them in
/// a natural row. Wiki Review's cards answer through this same stack (`WikiReviewCard`).
///
/// `stacked` keeps them one per line on macOS too, for a card whose doors each carry their line of
/// consequence beside them (the exception card's `doorRow`), as the browser's door grid stacks them.
/// Side by side, three such doors left each line a sliver of the card, and the window's layout never
/// settled: AppKit ended the app ("needs another Update Constraints in Window pass").
struct ApprovalActions<Content: View>: View {
    private let content: () -> Content
    private let stacked: Bool
    @Environment(\.stackedCardActions) private var stackedInCard

    init(stacked: Bool = false, @ViewBuilder content: @escaping () -> Content) {
        self.stacked = stacked
        self.content = content
    }

    var body: some View {
        #if os(iOS)
        VStack(spacing: 10) { content() }
        #else
        if stacked || stackedInCard {
            VStack(alignment: .leading, spacing: 8) { content() }
        } else {
            HStack(spacing: 8) { content() }
        }
        #endif
    }
}

/// Answer an approval. Every card decides through here so a phone gets the confirmation it
/// otherwise lacks: the card is dropped optimistically the instant it's tapped, so without a haptic
/// a fumbled tap and a deliberate one feel identical. No-op on macOS.
private func decide(_ console: ConsoleModel, _ approval: PendingApproval,
                    _ behavior: ApprovalBehavior,
                    answers: [String: [String]]? = nil, remember: Bool = false,
                    useBypass: Bool = false) {
    PlatformHaptics.tap()
    Task {
        await console.decide(approval, behavior: behavior, answers: answers, remember: remember,
                             useBypass: useBypass)
    }
}

/// Trimmed-non-empty, so a field that is present but blank doesn't render an empty row.
private func nonEmpty(_ s: String?) -> String? {
    guard let s, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    return s
}

// MARK: - cards

struct ToolApprovalCard: View {
    @Environment(\.l10n) private var l10n
    private var words: ApprovalWords { ApprovalWords(l10n) }
    @Environment(\.dismissApprovalReview) private var dismissReview
    let console: ConsoleModel
    let approval: PendingApproval

    /// The two folds a single create draws, and the card's own state: the description is written
    /// for the agent that will execute the task and the criteria is the owner's own ruler, so both
    /// are one press away rather than gone — and a press here must not reopen them on the next read
    /// of the transcript.
    @State private var descriptionOpen = false
    @State private var criteriaOpen = false
    /// A new project's brief, folded for the same reason its goal is.
    @State private var briefOpen = false
    /// Orbit's own cards drawn in the owner's language flip back to what the agent wrote, whole card
    /// at once, from the foot under the body (`Approvals.orbitCardFoot`).
    @State private var showOriginal = false
    /// What the Orbit cards below are built from: translated, unless flipped to the original.
    private var orbitInput: JSONValue? { Approvals.orbitCardInput(approval, showOriginal: showOriginal) }

    private var rememberRules: [PermissionRule] {
        // An engine that drops remember rules (Harness) gets Allow / Deny only — asked of the session's
        // engine, whichever DeepSeek key it runs on.
        guard Approvals.rememberOffered(runtime: console.engine) else { return [] }
        return approval.input.map { Approvals.rememberRules(toolName: approval.toolName ?? "", input: $0) } ?? []
    }
    /// A plain tool call, read as the call it is: the question by tool, the description once, then
    /// the command, the file and its change, the URL — or the fields, with the raw input one press
    /// away (docs/mocks/tool-call-card; web's `ToolCallBody`).
    private var toolCall: ToolCallPreview {
        ToolCallPreview.make(toolName: approval.toolName, input: approval.input,
                             translation: approval.translation)
    }

    /// Orbit's own asks carry a server-computed preview of what would happen. Without rendering it
    /// the card showed a tool name and nothing else — somebody was being asked to approve fifty
    /// tasks they could not see.
    private var batch: BatchApprovalPreview? {
        guard Approvals.isTaskBatch(toolName: approval.toolName ?? ""), let input = orbitInput
        else { return nil }
        return Approvals.batchPreview(from: input)
    }
    private var dag: DagApprovalPreview? {
        guard Approvals.isDagChange(toolName: approval.toolName ?? ""), let input = orbitInput
        else { return nil }
        return Approvals.dagPreview(from: input)
    }
    private var create: CreateApprovalPreview? {
        orbitInput.flatMap { Approvals.createPreview(toolName: approval.toolName ?? "", from: $0, l10n: l10n) }
    }
    /// Ending a project's blocker: the sentence the blocker was filed with — addressed to whoever
    /// reads this — over the agent's argument that it no longer applies. The two sentences are the
    /// decision; web renders the same pair under the same two captions.
    private var blocker: BlockerResolvePreview? {
        orbitInput.flatMap {
            Approvals.blockerResolvePreview(toolName: approval.toolName ?? "", from: $0)
        }
    }
    /// Changing a project's merge check: what it is now and what it would become. Without it the
    /// plain card drew no body at all — a yes to a command nobody could see.
    private func checkLayer(_ preview: MergeCheckChangePreview, layer: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(layer == "landing" ? LandingCheckCopy.Words(l10n).label : l10n.t(OrbitL10n.Sessions.approvalMergeCheck)).font(.orbitSubtext)
            ForEach([false, true], id: \.self) { after in
                CardCaption(l10n.t(after ? OrbitL10n.Sessions.approvalMergeCheckAfter : OrbitL10n.Sessions.approvalMergeCheckNow))
                workspaceWriteBlock(words.commandLine(preview, layer, after: after))
                if let budget = words.budgetLine(preview, layer, after: after) {
                    Text(budget).font(.orbitLabel)
                }
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private var mergeCheck: MergeCheckChangePreview? {
        approval.input.flatMap {
            Approvals.mergeCheckChangePreview(toolName: approval.toolName ?? "", from: $0)
        }
    }
    /// Letting one landing through without its merge check: the command that will not run, what it
    /// said, and why the agent says the red is the check's. Without it the plain card drew no body.
    private var skipCheck: SkipMergeCheckPreview? {
        approval.input.flatMap {
            Approvals.skipMergeCheckPreview(toolName: approval.toolName ?? "", from: $0)
        }
    }
    /// Deleting a runner or a workspace: what the server read about it when it filed the card.
    private var deleting: DeleteApprovalPreview? {
        approval.input.flatMap {
            Approvals.deletePreview(toolName: approval.toolName ?? "", from: $0,
                                    nowMs: Int64(Date().timeIntervalSince1970 * 1_000))
        }
    }

    /// A write of what decides a workspace's next session: what the server read about it when it filed
    /// the card, and the write itself.
    private var writing: WorkspaceWritePreview? {
        approval.input.flatMap { Approvals.workspaceWritePreview(toolName: approval.toolName ?? "", from: $0) }
    }

    /// Adding, changing or deleting one of the owner's providers: the fields by name and the models one
    /// a row. Without it the plain card drew the call's JSON.
    private var provider: ProviderWritePreview? {
        approval.input.flatMap { Approvals.providerWritePreview(toolName: approval.toolName ?? "", from: $0) }
    }

    /// Antigravity `.agents/hooks.json` trust prompt: hooks, pinned executables, and raw file content.
    private var agyHooksTrust: AgyHooksTrustPreview? {
        approval.input.flatMap { Approvals.agyHooksTrustPreview(toolName: approval.toolName ?? "", from: $0) }
    }

    /// The task's name on its card, web's `.create-title` on the Mac.
    #if os(macOS)
    private static var taskTitle: Font { .orbitProse.weight(.semibold) }
    #else
    private static let taskTitle: Font = .orbitProse
    #endif

    /// The field written for the agent that will execute the task, folded to a line that carries its
    /// length. It is the longest thing on the card by an order of magnitude — 1.4k to 3.9k characters
    /// across the last twenty single creates in this deployment — and the one field nobody decides
    /// from: you are agreeing to the task, not reading its prompt.
    @ViewBuilder
    private func proseFold(_ noun: String, _ prose: String, open: Binding<Bool>) -> some View {
        let text = prose.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty {
            DisclosureToggle(open: open.wrappedValue,
                             label: open.wrappedValue
                                 ? l10n.t(noun == "goal" ? OrbitL10n.Sessions.approvalCreateHideGoal : noun == "brief" ? OrbitL10n.Sessions.approvalCreateHideBrief : OrbitL10n.Sessions.approvalCreateHideDescription)
                                 : l10n.t(noun == "goal" ? OrbitL10n.Sessions.approvalCreateFoldGoal : noun == "brief" ? OrbitL10n.Sessions.approvalCreateFoldBrief : OrbitL10n.Sessions.approvalCreateFoldDescription, ["chars": .number(text.count)])) {
                open.wrappedValue.toggle()
            }
            if open.wrappedValue {
                // Opened, it is the Markdown the runner actually sent: headings, lists, fenced
                // commands — folded is a line, open is the document.
                MarkdownView(source: text).font(.orbitProse)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    /// What would settle it: the owner's own standard, so it stays on the card rather than moving
    /// into the same fold the prompt does. Folded at the same ceiling, and by the same helper, as
    /// the report on the owner-confirmation card — the same field deserves the same treatment in
    /// both places, and a criterion the owner cannot finish reading is one they cannot decide from.
    @ViewBuilder
    private func criteriaBlock(_ create: CreateApprovalPreview) -> some View {
        let full = OwnerConfirmations.plainText(create.criteriaText)
        let folded = OwnerConfirmations.foldedBody(create.criteriaText)
        if !full.isEmpty {
            CardCaption(l10n.t(OrbitL10n.Sessions.approvalCreateDoneWhen))
            Text(criteriaOpen ? full : folded.text)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            if folded.folded {
                DisclosureToggle(open: criteriaOpen,
                                 label: criteriaOpen ? l10n.t(OrbitL10n.Common.showLess)
                                                     : l10n.t(OrbitL10n.Sessions.approvalShowAll)) {
                    criteriaOpen.toggle()
                }
            }
            // Approving a new project is not confirming its criteria: the start card asks that,
            // once the coordinator has a plan to start. Said here so this press is not read as it.
            if create.isProject {
                Text(l10n.t(OrbitL10n.Sessions.approvalCreateCriteriaConfirmedAtStart))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    var body: some View {
        if let agyHooksTrust {
            AgyHooksTrustCard(console: console, approval: approval, preview: agyHooksTrust)
        } else {
            toolCard
        }
    }

    @ViewBuilder private var toolCard: some View {
        #if os(macOS)
        MacAskCard(title: toolCall.heading, face: macFace) { details } actions: { macActions }
        #else
        phoneBody
        #endif
    }

    #if os(macOS)
    /// Nil for a plain tool call, whose heading is the call's own (web's `plainCall`).
    private var macHeading: String? {
        if let batch { return DesktopCards.batch(batch.taskCount, l10n: l10n) }
        if let dag { return DesktopCards.dag(dag.listTitle, l10n: l10n) }
        if let create {
            if create.isProject { return DesktopCards.createProject(create.title, l10n: l10n) }
            return create.startWhen != nil ? l10n.t(OrbitL10n.Projects.conditionCreateTaskHeading) : l10n.t(OrbitL10n.Sessions.approvalCreateTaskConfirm)
        }
        if let blocker { return DesktopCards.blocker(blocker.projectTitle, l10n: l10n) }
        if let skipCheck { return DesktopCards.skipCheck(skipCheck.taskTitle, l10n: l10n) }
        if mergeCheck != nil { return l10n.t(OrbitL10n.Projects.landingCheckConfirmTitle) }
        if let deleting { return DesktopCards.delete(deleting.noun, deleting.name, l10n: l10n) }
        if let writing { return DesktopCards.workspace(isCreate: writing.isCreate, writing.name, l10n: l10n) }
        if let provider { return DesktopCards.provider(provider.verb, provider.name, l10n: l10n) }
        return nil
    }

    private var macFace: MacCardFace {
        if let macHeading { return MacCardFace(title: macHeading) }
        return MacCardFace(tone: .toolCall, symbol: macToolSymbol, badge: approval.toolName)
    }

    private var macToolSymbol: String {
        switch approval.toolName {
        case "Bash": return "terminal"
        case "Edit", "MultiEdit", "Write", "NotebookEdit": return "pencil"
        case "Read": return "doc"
        case "WebFetch", "WebSearch": return "globe"
        case "Grep", "Glob": return "magnifyingglass"
        default:
            if case .command = toolCall.body { return "terminal" }
            return "wrench"
        }
    }

    @ViewBuilder private var macActions: some View {
        HStack(spacing: 8) {
            allowButton
            if !rememberRules.isEmpty { rememberButton(rememberRules) }
            // A plain call's no stands apart from its two yeses.
            if macHeading == nil { Spacer(minLength: 0) }
            denyButton
        }
        if !rememberRules.isEmpty { MacRememberScope(names: Approvals.ruleNames(rememberRules)) }
    }
    #endif

    #if os(iOS)
    @ViewBuilder private var phoneBody: some View {
        if batch != nil || dag != nil || blocker != nil {
            ApprovalReviewLayout(title: reviewTitle, symbol: "checklist", tone: .orange,
                                 summary: reviewSummary, grouped: batch != nil) {
                details
            } actions: {
                actions
            }
        } else {
            VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                details
                actions
            }
            .approvalChrome(.orange)
        }
    }

    private var reviewTitle: String {
        if let batch { return words.title(batch) }
        if let dag { return words.title(dag) }
        return l10n.t(OrbitL10n.Sessions.approvalBlockerResolveTitle)
    }

    private var reviewSummary: String {
        if let batch { return words.impactRows(batch).map(\.text).joined(separator: " · ") }
        if let dag { return words.summary(dag) }
        return blocker?.requiredAction ?? ""
    }

    private var actions: some View {
        ApprovalActions {
            allowButton
            if !rememberRules.isEmpty { rememberButton(rememberRules) }
            denyButton
        }
    }
    #endif

    @ViewBuilder private var details: some View {
        cardDetails
        // A translated Orbit card's one foot: "Translated · Show original" flips the whole card.
        TranslationFootView(parts: Approvals.orbitCardFoot(approval, showOriginal: showOriginal)) { _ in
            showOriginal.toggle()
        }
    }

    @ViewBuilder private var cardDetails: some View {
        #if os(macOS)
        if let batch {
            MacBatchBody(batch: batch)
        } else if let dag {
            MacDagBody(dag: dag)
        } else if let blocker {
            MacBlockerBody(blocker: blocker)
        } else {
            sharedDetails
        }
        #else
        sharedDetails
        #endif
    }

    @ViewBuilder private var sharedDetails: some View {
        if let batch {
            // No header of its own: the review's navigation bar already asks "Create 3 tasks?", and
            // the transcript's preview draws its own. The tasks are listed by level, each one push
            // from its page, which reads the full body the runner is about to send.
            BatchCreateReviewBody(batch: batch,
                                  details: orbitInput.map(Approvals.batchTaskDetails) ?? [],
                                  close: dismissReview)
        } else if let dag {
            ApprovalHeader(symbol: "point.3.connected.trianglepath.dotted",
                           title: words.title(dag),
                           tone: .orange, badge: l10n.t(OrbitL10n.Sessions.approvalDagBadge))
            OrbitAskBody(impact: words.impactLines(dag),
                         note: dag.note,
                         detail: words.edges(dag),
                         rows: dag.ops.map(words.row))
        } else if let create {
            // A single create wears the batch card's skeleton — the count, the consequence, where
            // it lands, the name in the tree's own slot — and folds the two fields that made it
            // a wall: the description is written for the agent that will execute it, and the
            // criteria is folded at the ceiling the owner-confirmation card already folds a
            // run's report at. Before this the whole of both fields was the card, and on a phone
            // the buttons sat three screens below the header.
            ApprovalHeader(symbol: create.isProject ? "folder.badge.plus"
                               : create.startWhen != nil ? "gauge.with.dots.needle.33percent" : "checklist",
                           // A project has no count to lead with, so it keeps its name up here —
                           // the same split web draws.
                           title: words.heading(create),
                           tone: .orange,
                           // A condition's card says what it is in its title, which needs the row (board frame 2).
                           badge: words.badge(create),
                           titleLines: create.startWhen != nil ? 2 : 1)
            VStack(alignment: .leading, spacing: 6) {
                #if os(macOS)
                if let preview = create.preview {
                    MacImpactPills(pills: DesktopCards.impact(preview, withZeroStarting: false, l10n: l10n))
                }
                #else
                ForEach(create.preview.map(words.impactRows) ?? []) { BatchImpactRowView(row: $0) }
                #endif
                let detail = words.detail(create)
                if !detail.isEmpty {
                    Text(detail).font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if !create.coordinatorLine.isEmpty {
                    Text(create.coordinatorLine).font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                proseFold("brief", create.brief, open: $briefOpen)
                if !create.titleLine.isEmpty {
                    Text(create.titleLine).font(Self.taskTitle)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                // A task that starts on a condition (condition-triggers board frame 2): what it waits for, how it
                // is checked and the command, what it reads today, and what happens if it never holds.
                if let startWhen = create.startWhen {
                    StartWhenLinesView(lines: startWhen).padding(.vertical, 4)
                }
                proseFold(create.foldNoun, create.descriptionText, open: $descriptionOpen)
                criteriaBlock(create)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else if let blocker {
            // What it asked for is the headline; why the agent says that no longer applies is
            // the evidence under it — the same fork the batch card makes between counts and
            // titles, and the same order web reads these two sentences in.
            ApprovalHeader(symbol: "exclamationmark.octagon.fill",
                           title: words.title(blocker),
                           tone: .orange, badge: l10n.t(OrbitL10n.Sessions.approvalBlockerBadge))
            let about = words.about(blocker)
            if !about.isEmpty {
                Text(about)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            OrbitAskBody(impact: [],
                         note: blocker.requiredAction,
                         detail: l10n.t(OrbitL10n.Sessions.approvalBlockerReason),
                         rows: blocker.reason.isEmpty ? [] : [blocker.reason],
                         markdown: true)
        } else if let skipCheck {
            // The header stays on one line, so the task's name takes the row under it and wraps.
            // The command is whole and selectable: the decision is about that command.
            ApprovalHeader(symbol: "forward.end", title: l10n.t(OrbitL10n.Sessions.approvalSkipTitle),
                           tone: .orange, badge: l10n.t(OrbitL10n.Sessions.approvalMergeCheckBadge))
            VStack(alignment: .leading, spacing: 6) {
                SaidInMacHead {
                    Text(words.taskLine(skipCheck)).font(.orbitProse)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if let project = words.projectLine(skipCheck) {
                    CardCaption(project)
                }
                CardCaption(l10n.t(OrbitL10n.Sessions.approvalSkipCommand))
                workspaceWriteBlock(skipCheck.checkCommand)
                if !skipCheck.failure.isEmpty {
                    Text(skipCheck.failure).font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                CardCaption(l10n.t(OrbitL10n.Sessions.approvalSkipReason))
                if !skipCheck.reason.isEmpty {
                    MarkdownView(source: skipCheck.reason).font(.orbitProse)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                Text(words.note(skipCheck)).font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else if let mergeCheck {
            // Both commands whole and selectable: the write goes through only as this card shows it.
            ApprovalHeader(symbol: "wrench.and.screwdriver", title: l10n.t(OrbitL10n.Projects.landingCheckConfirmTitle),
                           tone: .orange, badge: l10n.t(OrbitL10n.Sessions.approvalMergeCheckBadge))
            VStack(alignment: .leading, spacing: 6) {
                Text(words.projectLine(mergeCheck)).font(.orbitProse)
                    .frame(maxWidth: .infinity, alignment: .leading)
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top, spacing: 16) {
                        checkLayer(mergeCheck, layer: "landing")
                        checkLayer(mergeCheck, layer: "merge")
                    }
                    VStack(alignment: .leading, spacing: 16) {
                        checkLayer(mergeCheck, layer: "landing")
                        checkLayer(mergeCheck, layer: "merge")
                    }
                }
                Text(LandingCheckCopy.Words(l10n).applies).font(.orbitLabel).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else if let deleting {
            // The header stays on one line, so the name takes the row under it and wraps: this is
            // the card where a name must not be cut short. The split a single create makes too.
            ApprovalHeader(symbol: "trash", title: words.heading(deleting), tone: .orange,
                           badge: words.badge(deleting))
            VStack(alignment: .leading, spacing: 6) {
                SaidInMacHead {
                    Text(deleting.name).font(.orbitProse)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                Text(words.deleteStatus(approval.input, isRunner: deleting.isRunner,
                                        nowMs: Int64(Date().timeIntervalSince1970 * 1_000)))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let workDir = deleting.workDir {
                    Text(workDir).font(.orbitMono).foregroundStyle(.secondary)
                        .lineLimit(3).truncationMode(.middle)   // a path keeps its root AND its leaf
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if deleting.isRunner && (deleting.workspaceImpact == nil || !deleting.workspaces.isEmpty) {
                    deletedWithIt(deleting.workspaces)
                }
                Text(words.note(deleting)).font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else if let writing {
            // A value is on its own block in full: a value cut short would be a yes to something nobody read.
            ApprovalHeader(symbol: "gearshape", title: words.heading(writing), tone: .orange, badge: l10n.t(OrbitL10n.Sessions.approvalWorkspaceBadge))
            VStack(alignment: .leading, spacing: 6) {
                SaidInMacHead {
                    Text(writing.name).font(.orbitProse)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                Text(words.workspaceStatus(approval.input)).font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let workDir = writing.workDir {
                    workspaceWriteBlock(workDir)
                }
                if let env = writing.env {
                    CardCaption(l10n.t(OrbitL10n.Sessions.approvalWorkspaceVariables))
                    if env.isEmpty {
                        Text(l10n.t(OrbitL10n.Sessions.approvalWorkspaceNoVariables)).font(.orbitLabel).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    ForEach(env) { workspaceWriteBlock($0.line) }
                }
                if !writing.envRemoved.isEmpty {
                    CardCaption(l10n.t(OrbitL10n.Sessions.approvalWorkspaceVariablesRemoved))
                    ForEach(writing.envRemoved, id: \.self) { workspaceWriteBlock($0) }
                }
                ForEach(words.fields(writing, input: approval.input)) { field in
                    CardCaption(field.caption)
                    workspaceWriteBlock(field.value)
                }
                Text(l10n.t(OrbitL10n.Sessions.approvalWorkspaceNote)).font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else if let provider {
            // The header stays on one line, so the provider's name takes the row under it and wraps.
            ApprovalHeader(symbol: "powerplug", title: words.heading(provider), tone: .orange, badge: l10n.t(OrbitL10n.Sessions.approvalProviderBadge))
            VStack(alignment: .leading, spacing: 6) {
                if !provider.name.isEmpty {
                    SaidInMacHead {
                        Text(provider.name).font(provider.verb == .add ? Font.orbitProse : Font.orbitMono)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                ForEach(words.fields(provider)) { field in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(field.caption).font(.orbitLabel).foregroundStyle(.secondary)
                        Text(field.value).font(field.mono ? Font.orbitMono : Font.orbitProse)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                if let models = provider.models {
                    CardCaption(words.modelsCaption(provider))
                        .padding(.top, 4)
                    ForEach(models) { model in
                        VStack(alignment: .leading, spacing: 2) {
                            (Text(model.value).font(.orbitMono)
                                + Text(model.isDefault ? "  " + l10n.t(OrbitL10n.Sessions.approvalProviderIsDefault) : "").font(.orbitLabel).foregroundColor(.secondary))
                            let detail = words.detail(model)
                            if !detail.isEmpty {
                                Text(detail).font(.orbitLabel).foregroundStyle(.secondary)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                if let note = words.note(provider) {
                    Text(note).font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.top, 4)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            ApprovalHeader(symbol: "hand.raised.fill", title: words.toolHeading(toolName: approval.toolName, input: approval.input),
                           tone: .orange, badge: approval.toolName ?? l10n.t(OrbitL10n.Sessions.approvalTool))
            if let raw = approval.input.flatMap({ Approvals.workspaceWriteRawInput(toolName: approval.toolName ?? "", from: $0) }) {
                workspaceWriteBlock(raw)
            } else {
                ToolCallBodyView(preview: toolCall)
            }
        }
    }

    /// One value of a workspace write, whole and selectable, however long it runs.
    private func workspaceWriteBlock(_ text: String) -> some View {
        Text(text).font(.orbitMono).foregroundStyle(.primary)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// What goes with a runner, by name: the workspaces are what the owner may not have had in mind.
    /// With none, the card says so, because an empty place reads as a list that failed to load.
    @ViewBuilder
    private func deletedWithIt(_ workspaces: [DeleteApprovalPreview.Workspace]) -> some View {
        if workspaces.isEmpty {
            Text(l10n.t(OrbitL10n.Sessions.approvalDeleteNoWorkspaces)).font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            CardCaption(l10n.t(OrbitL10n.Sessions.approvalDeleteGoesWith))
            ForEach(workspaces) { workspace in
                VStack(alignment: .leading, spacing: 2) {
                    Text("− \(workspace.name)").font(.orbitProse)
                    if let workDir = workspace.workDir {
                        Text(workDir).font(.orbitMonoFine).foregroundStyle(.secondary)
                            .lineLimit(2).truncationMode(.middle)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private var allowButton: some View {
        Button { decide(console, approval, .allow) } label: {
            Text(allowLabel)
                .approvalActionLabel()
        }
        .cardAction(.primary)
    }

    /// The yes, in the words of what it does. A batch names its count, because the question above
    /// it scrolls away on a long batch. Web's card says the same.
    private var allowLabel: String {
        if let batch { return words.createAction(batch.taskCount) }
        if create != nil { return l10n.t(OrbitL10n.Sessions.approvalCreateIt) }
        if dag != nil { return l10n.t(OrbitL10n.Sessions.approvalDagApply) }
        if blocker != nil { return l10n.t(OrbitL10n.Sessions.approvalBlockerResolve) }
        if skipCheck != nil { return l10n.t(OrbitL10n.Sessions.approvalSkipAction) }
        if mergeCheck != nil { return MergeCheckChangePreview.action }
        if deleting != nil { return l10n.t(OrbitL10n.Sessions.approvalDeleteIt) }
        if let writing { return words.action(writing) }
        if let provider { return words.action(provider) }
        #if os(macOS)
        return l10n.t(OrbitL10n.Sessions.approvalApprove)
        #else
        return l10n.t(OrbitL10n.Sessions.approvalAllow)
        #endif
    }
    // Secondary "allow": same intent as Allow, so a bordered button (not plain text) that keeps
    // Allow the one filled/prominent action. The exact scope it will remember rides in monospace.
    private func rememberButton(_ rules: [PermissionRule]) -> some View {
        Button {
            decide(console, approval, .allow, remember: true)
        } label: {
            #if os(macOS)
            // What it remembers is on the row under the answers (`MacRememberScope`).
            Text(l10n.t(OrbitL10n.Sessions.approvalAlwaysAllow))
            #else
            (Text(l10n.t(OrbitL10n.Sessions.approvalAllowRemember)) + Text(Approvals.rememberLabel(rules)).font(.orbitMono))
                .approvalActionLabel()
            #endif
        }
        .cardAction(.accent)
    }
    /// Saying no. To a tool call that is one press and done. To one of Orbit's own proposals it is
    /// the press plus what to do instead: the refusal arms the composer and rides back with the
    /// next send as one deny+message, because "not these tasks" without a sentence leaves the agent
    /// knowing only that it was refused.
    private var denyButton: some View {
        // Red for a refusal, plain for a conversation: the words are the question card's own on an
        // Orbit ask, and the same sentence cannot be red on one card and blue on the next.
        Button(role: Approvals.isOrbitAsk(toolName: approval.toolName ?? "") ? nil : .destructive) {
            let tool = approval.toolName ?? ""
            guard Approvals.isOrbitAsk(toolName: tool) else {
                decide(console, approval, .deny)
                return
            }
            PlatformHaptics.tap()
            dismissReview()
            console.startDeclineReply(approvalID: approval.id, toolName: tool,
                                      subject: declineSubject)
        } label: {
            // Orbit's own asks say what the question card says, because the press does what the
            // question card's press does. Only a plain tool call still says Deny: that one is
            // refused where it stands, with nothing to discuss.
            #if os(macOS)
            Text(Approvals.isOrbitAsk(toolName: approval.toolName ?? "") ? l10n.t(OrbitL10n.Sessions.approvalChatEmoji) : l10n.t(OrbitL10n.Sessions.approvalReject))
            #else
            Text(Approvals.isOrbitAsk(toolName: approval.toolName ?? "") ? l10n.t(OrbitL10n.Sessions.ownerRequestChat) : l10n.t(OrbitL10n.Sessions.approvalDeny))
                .approvalActionLabel()
            #endif
        }
        .cardAction(.secondary)
    }

    /// What the composer's bar names as the thing not being done: the proposal's own subject.
    private var declineSubject: String {
        if let create { return create.title }
        if let batch { return "\(batch.taskCount) new task\(batch.taskCount == 1 ? "" : "s")" }
        if let dag { return dag.listTitle }
        if let blocker { return blocker.declineName }
        if let skipCheck { return skipCheck.declineName }
        if let mergeCheck { return mergeCheck.declineName }
        if let deleting { return deleting.declineName }
        if let writing { return writing.declineName }
        return approval.toolName ?? ""
    }
}

/// Antigravity `.agents/hooks.json` trust card (`orbit_agy_hooks_trust`), shared by macOS and iOS.
/// Shows the hooks and pinned programs in full, lets the owner inspect the raw file even after the
/// card can no longer be answered, and offers only Review and trust, Open/Hide file, and Use Bypass.
private struct AgyHooksTrustCard: View {
    @Environment(\.reviewRecord) private var record
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    let approval: PendingApproval
    let preview: AgyHooksTrustPreview
    @State private var fileOpen = false

    private var words: ApprovalWords { ApprovalWords(l10n) }

    private var answerable: Bool {
        record == nil
            && console.approvalAnswers[approval.id] == nil
            && console.state.pendingApprovals.contains { $0.id == approval.id }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
            ApprovalHeader(symbol: "shield.lefthalf.filled",
                           title: words.agyHooksTrustTitle,
                           tone: .orange,
                           titleLines: 2)
            VStack(alignment: .leading, spacing: 8) {
                Text(words.agyHooksTrustLead(preview.path))
                    .font(.orbitProse)
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                ForEach(preview.hooks) { hook in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(words.agyHooksTrustCaption(hook))
                            .font(.orbitLabel).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(hook.command)
                            .font(.orbitMono).foregroundStyle(.primary)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                if !preview.executables.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(words.agyHooksTrustPinned)
                            .font(.orbitLabel).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        ForEach(preview.executables) { executable in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(executable.path)
                                    .font(.orbitMono).foregroundStyle(.primary)
                                    .textSelection(.enabled)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                Text("sha256 \(executable.shortSha)")
                                    .font(.orbitMonoFine).foregroundStyle(.secondary)
                                    .textSelection(.enabled)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                Text(words.agyHooksTrustFootnote)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            ApprovalActions {
                Button {
                    guard answerable else { return }
                    decide(console, approval, .allow)
                } label: {
                    Text(words.agyHooksTrustTrust).approvalActionLabel()
                }
                .buttonStyle(.borderedProminent)
                .disabled(!answerable)

                Button {
                    PlatformHaptics.tap()
                    fileOpen.toggle()
                } label: {
                    Text(fileOpen ? words.agyHooksTrustHideFile : words.agyHooksTrustOpenFile)
                        .approvalActionLabel()
                }
                .buttonStyle(.bordered)

                Button {
                    guard answerable, !preview.bypassUnavailable else { return }
                    decide(console, approval, .deny, useBypass: true)
                } label: {
                    Text(words.agyHooksTrustUseBypass).approvalActionLabel()
                }
                .buttonStyle(.bordered)
                .disabled(!answerable || preview.bypassUnavailable)
                .help(preview.bypassUnavailable
                    ? words.agyHooksTrustBypassUnavailable
                    : words.agyHooksTrustUseBypassHint)
            }
            if answerable {
                Text(preview.bypassUnavailable
                    ? "\(words.agyHooksTrustWaiting) · \(words.agyHooksTrustBypassUnavailable)"
                    : words.agyHooksTrustWaiting)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if fileOpen {
                VStack(alignment: .leading, spacing: 6) {
                    Text(preview.fileCaption)
                        .font(.orbitMonoFine).foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Text(preview.content)
                        .font(.orbitMono).foregroundStyle(.primary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.primary.opacity(0.05),
                            in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
            }
        }
        .approvalChrome(.orange)
    }
}

/// One consequence line of a restructure, in the card's own accent. The batch and single-create
/// cards draw theirs as `BatchImpactRowView`, with a mark per kind of consequence; a restructure's
/// lines carry no kind, so they keep the pill.
private struct ImpactPill: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.orbitLabel).fontWeight(.semibold)
            .padding(.horizontal, 8).padding(.vertical, 4)
            .background(.tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 7))
    }
}

/// The body of the restructure and blocker cards: the consequence first and largest, then the
/// reason, then the rows it is made of.
private struct OrbitAskBody: View {
    let impact: [String]
    let note: String
    let detail: String
    let rows: [String]
    /// The note and rows are the agent's own prose — a create's description and its acceptance
    /// criteria, written as Markdown — so they render as Markdown, the way web draws both with its
    /// Markdown component. The DAG slots are sentences this app generates itself and stay literal
    /// (web draws the DAG note as a plain paragraph too).
    var markdown: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !note.isEmpty {
                if markdown {
                    MarkdownView(source: note).font(.orbitProse)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Text(note).font(.orbitProse).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            ForEach(impact, id: \.self) { line in
                ImpactPill(text: line)
            }
            if !detail.isEmpty {
                Text(detail).font(.orbitLabel).foregroundStyle(.secondary)
            }
            if markdown, !rows.isEmpty {
                // The criteria are one Markdown document, not a row each: a task's acceptance
                // criteria arrive verbatim and a project's stated criteria as a list, which is the
                // same string web hands its Markdown component — so a multi-line criterion reads as
                // its own list instead of as one bullet holding its raw markup. A `- [ ]` item keeps
                // its checked state and draws a checkbox, the way web's remark-gfm does.
                MarkdownView(source: rows.joined(separator: "\n"), base: .label, ink: .secondary)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    Text(verbatim: "• \(row)")
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct QuestionCard: View {
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    let approval: PendingApproval
    @Environment(ApprovalReviewDrafts.self) private var drafts
    @Environment(\.dismissApprovalReview) private var dismissReview
    /// Answered in this review: the question is drawn as its record, with what it sent ticked.
    @Environment(\.reviewRecord) private var record
    @Environment(\.inApprovalReview) private var inReview
    #if os(macOS)
    /// Which question's own-answer field is being typed in: it draws the field's focused edge.
    @FocusState private var focusedField: String?
    @Environment(\.askingSubagent) private var askingSubagent
    #else
    @Environment(\.horizontalSizeClass) private var hSize
    #endif
    private var draft: QuestionReviewDraft { drafts.question(approval.id) }

    #if os(iOS)
    /// A full-width iPad draws the card whole in the conversation and answers it there, as the Mac
    /// does (board docs/mocks/ipad-question-card, ③). Decided by the window's width, not the device:
    /// the iPhone, and an iPad window in a narrow Split View or Slide Over slot, keep the preview and
    /// the review sheet (④).
    private var inlineOnPad: Bool { hSize == .regular && !inReview }
    #endif

    private var questions: [AskQuestion] {
        // Shown in the owner's language where the server translated it (Settings › Translation, 3A);
        // answers keyed by what is shown are mapped back to the English by the server.
        approval.shownInput.map { Approvals.parseQuestions(from: $0) } ?? []
    }
    private var allAnswered: Bool {
        Approvals.allAnswered(questions, selections: draft.selections, custom: draft.custom)
    }

    var body: some View {
        #if os(macOS)
        // Drawn whole in the conversation and answered there, as web's desktop card is: no preview
        // and no sheet (board docs/mocks/macos-question-card, ④). The phone keeps the review sheet.
        if inReview { reviewLayout } else { inlineCard }
        #else
        reviewLayout
            // No review to open: `ApprovalReviewLayout` then draws the card with its content and buttons.
            .transformEnvironment(\.approvalReviewTarget) { target in
                if inlineOnPad { target = nil }
            }
        #endif
    }

    private var reviewLayout: some View {
        ApprovalReviewLayout(title: l10n.t(OrbitL10n.Sessions.approvalQuestionForYou), symbol: "questionmark.circle.fill", tone: .blue,
                             summary: l10n.t(OrbitL10n.Sessions.approvalQuestionCount, ["count": .number(questions.count)])
                                + "\n\(questions.first?.question ?? "")") {
            #if os(macOS)
            // Whole, never in a scroll box of its own: web's `.approval-body.is-questions` lifts the
            // 360px cap so every line stays visible and the transcript does the scrolling.
            questionList
            #else
            if inlineOnPad {
                // One box per question, as the Mac's, so two questions on one card read as two.
                ForEach(questions) { q in
                    questionBlock(q)
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color(uiColor: .systemBackground), in: RoundedRectangle(cornerRadius: 10))
                        .overlay {
                            RoundedRectangle(cornerRadius: 10).strokeBorder(Color.primary.opacity(0.10))
                        }
                }
            } else {
                ForEach(questions) { q in questionBlock(q) }
            }
            #endif
        } actions: {
            #if os(iOS)
            if inlineOnPad {
                // Side by side in a bounded row under the card: full-width bars across an iPad's
                // transcript column would read as banners, not buttons. Not `.fixedSize()`: the
                // labels stretch (`approvalActionLabel`), and asked for their ideal width there
                // "Chat about this" collapsed to a tall pill showing only its icon.
                HStack(spacing: 10) {
                    submitButton
                    chatButton
                }
                .frame(maxWidth: 420)
            } else {
                ApprovalActions {
                    submitButton
                    chatButton
                }
            }
            #else
            ApprovalActions {
                submitButton
                chatButton
            }
            #endif
        }
    }

    #if os(macOS)
    /// Web's desktop `.approval-card`, part for part: a solid edge in the tone; a head strip with a
    /// line under it from edge to edge; the questions; and the buttons under another such line.
    private var inlineCard: some View {
        let shape = RoundedRectangle(cornerRadius: ApprovalMetrics.radius)
        let rule = Rectangle().fill(Color.blue.opacity(0.28)).frame(height: 1)
        return VStack(alignment: .leading, spacing: 0) {
            if let askingSubagent { AskingSubagentLine(text: askingSubagent, inset: 14) }
            // Web's `.approval-head`: the ❓ and its words, on the card's tint.
            Text(l10n.t(OrbitL10n.Sessions.approvalQuestionHead))
                .font(.orbitProse.bold())
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14).padding(.top, askingSubagent == nil ? 12 : 4).padding(.bottom, 12)
            rule
            questionList
                .padding(.horizontal, 14).padding(.vertical, 6)
            rule
            ApprovalActions {
                submitButton
                chatButton
            }
            .padding(.horizontal, 14).padding(.vertical, 10)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // Web's `--brand-tint` (#eaf1ff), light and dark.
        .background(OrbitTokens.Palette.brandTint, in: shape)
        .clipShape(shape)
        .overlay { shape.strokeBorder(Color.blue) }
    }


    /// One box per question, web's `.chat-q`, so two questions on one card read as two.
    private var questionList: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(questions) { q in
                questionBlock(q)
                    .padding(.horizontal, 12).padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    // White on the card's tint (web's `--bg-raised`), dark in dark mode.
                    .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 9))
                    // Web's `--border-subtle`: there, but barely.
                    .overlay {
                        RoundedRectangle(cornerRadius: 9).strokeBorder(OrbitTokens.Palette.borderSubtle)
                    }
            }
        }
    }
    #endif

    /// Where "Multiple choice" goes: a chip beside the label on a phone; on macOS web's grey words under the field.
    #if os(macOS)
    private static let multiInHeader = false
    #else
    private static let multiInHeader = true
    #endif

    /// Between two options: web's `.chat-q-opts` 4px on macOS.
    #if os(macOS)
    private static let optionGap: CGFloat = 4
    #else
    private static let optionGap: CGFloat = 8
    #endif

    private func questionBlock(_ q: AskQuestion) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            // The header line also carries the "Multiple choice" chip: under the options (where it
            // used to sit) the hint arrived after the choice was already made.
            if nonEmpty(q.header) != nil || (q.multiSelect && Self.multiInHeader) {
                HStack(spacing: 6) {
                    if let header = nonEmpty(q.header) {
                        #if os(macOS)
                        // Web's `.chat-q-header`: small, upper case, letter-spaced grey.
                        Text(header.uppercased()).font(.orbitCaps).tracking(0.33)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                        #else
                        Text(header).font(.orbitLabel.bold()).foregroundStyle(.secondary)
                        #endif
                    }
                    if q.multiSelect && Self.multiInHeader { multiChip }
                    Spacer(minLength: 0)
                }
            }
            #if os(macOS)
            // Web's `.chat-q-text`: the question in regular weight; the options carry the bold.
            // 13 at web's 1.55 line height: SwiftUI's own leading alone sets the lines 4.5pt tighter.
            Text(q.question).font(.orbitProseAside).lineSpacing(4.5)
            #else
            Text(q.question).font(.orbitProse.bold())
            #endif
            if let answers = record?.answers {
                answeredOptions(q, answers)
            } else {
                VStack(alignment: .leading, spacing: Self.optionGap) {
                    ForEach(q.options) { opt in
                        OptionRow(option: opt,
                                  picked: isSelected(q, opt.label),
                                  multiSelect: q.multiSelect) { toggle(q, opt.label) }
                    }
                    #if os(macOS)
                    // Web's `.chat-q-custom`: 4px under the last option, as the options are to each other.
                    customField(q)
                    #endif
                }
                #if os(iOS)
                customField(q)
                #endif
                #if os(macOS)
                // Web's `.chat-q-multi`: grey words under the field.
                if q.multiSelect {
                    Text(l10n.t(OrbitL10n.Sessions.approvalQuestionMultiple)).font(.orbitMeta).foregroundStyle(.secondary)
                }
                #endif
            }
        }
    }

    /// The options as they were offered, the ones sent ticked and the rest grey — and the words
    /// typed instead of an option, under their own label (`ReviewRecords.answer`).
    @ViewBuilder
    private func answeredOptions(_ q: AskQuestion, _ answers: [String: [String]]) -> some View {
        let sent = ReviewRecords.answer(to: q, in: answers)
        ForEach(q.options) { opt in
            AnsweredOptionRow(label: opt.label, description: nonEmpty(opt.description),
                              picked: sent.picked.contains(opt.label))
        }
        if let typed = sent.typed {
            Text(l10n.t(OrbitL10n.Sessions.approvalYourAnswerCaps))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            AnsweredOptionRow(label: "“\(typed)”", description: nil, picked: true)
        }
    }

    private var multiChip: some View {
        Text(l10n.t(OrbitL10n.Sessions.approvalQuestionMultiple))
            .font(.orbitMeta).foregroundStyle(.secondary)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(Color.primary.opacity(0.07), in: Capsule())
    }

    /// claude's AskUserQuestion always allows a free-typed answer, not just a listed option. Left on
    /// the stock `.roundedBorder`: it's shorter than the 44pt option rows above it, but a `TextField`
    /// does not grow into an offered height — dressing it in a taller rounded box would draw a
    /// 44pt target whose top and bottom thirds don't actually take the tap.
    private func customField(_ q: AskQuestion) -> some View {
        #if os(macOS)
        // Web's `.chat-q-custom`: 12.5 in a 31pt box with a 6pt radius and an even grey edge, white,
        // tinted with an accent edge while typing. The whole box takes the click, not just the line.
        let shape = RoundedRectangle(cornerRadius: 6)
        let focused = focusedField == q.question
        return TextField(l10n.t(OrbitL10n.Sessions.ownerRequestOwnAnswer), text: customBinding(q))
            .textFieldStyle(.plain)
            .font(.orbitNote)
            .focused($focusedField, equals: q.question)
            .padding(.horizontal, 8).padding(.vertical, 7)
            .background(focused ? Color.accentColor.opacity(0.07) : OrbitTokens.Palette.bgRaised, in: shape)
            .overlay { shape.strokeBorder(focused ? Color.accentColor : OrbitTokens.Palette.border) }
            .contentShape(shape)
            .onTapGesture { focusedField = q.question }
        #else
        TextField(l10n.t(OrbitL10n.Sessions.ownerRequestOwnAnswer), text: customBinding(q))
            .textFieldStyle(.roundedBorder)
            .font(.orbitControl)
        #endif
    }

    @ViewBuilder private var submitButton: some View {
        let button = Button {
            decide(console, approval, .allow,
                   answers: Approvals.buildAnswers(questions, selections: draft.selections, custom: draft.custom))
        } label: {
            Text(l10n.t(OrbitL10n.Sessions.approvalQuestionSubmit)).approvalActionLabel()
        }
        .disabled(!allAnswered)
        #if os(macOS)
        // Until every question is answered it is pale, as web's disabled Submit is, not a faded blue.
        button.cardAction(.primary)
        #else
        button.buttonStyle(.borderedProminent)
        #endif
    }
    // Reply conversationally in the main composer instead of picking an option; the text rides back
    // as a deny+message (handled by ConsoleModel.send).
    private var chatButton: some View {
        Button {
            dismissReview()
            console.startChatReply(approvalID: approval.id,
                                   question: Approvals.chatReplyLabel(questions),
                                   about: Approvals.chatReplyContext(questions))
        } label: {
            #if os(macOS)
            Text(l10n.t(OrbitL10n.Sessions.approvalChatEmoji))
            #else
            Label(l10n.t(OrbitL10n.Sessions.ownerRequestChat), systemImage: "bubble.left.and.bubble.right")
                .approvalActionLabel()
            #endif
        }
        #if os(macOS)
        .cardAction(.outline)
        #else
        .buttonStyle(.bordered)
        #endif
    }

    private func isSelected(_ q: AskQuestion, _ label: String) -> Bool {
        draft.selections[q.question]?.contains(label) ?? false
    }
    private func toggle(_ q: AskQuestion, _ label: String) {
        var set = draft.selections[q.question] ?? []
        if q.multiSelect {
            if set.contains(label) { set.remove(label) } else { set.insert(label) }
        } else {
            set = [label]
            draft.custom[q.question] = ""           // single-select: a listed option and free text are exclusive
        }
        draft.selections[q.question] = set
    }
    /// Binding for a question's free-text field; for single-select, typing clears any picked option.
    private func customBinding(_ q: AskQuestion) -> Binding<String> {
        Binding(
            get: { draft.custom[q.question] ?? "" },
            set: { value in
                draft.custom[q.question] = value
                if !q.multiSelect, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    draft.selections[q.question] = []
                }
            }
        )
    }
}

/// One pickable answer. A real target: the whole row takes the tap, it is 44pt tall on a phone, and
/// being picked is legible from across the room (tinted fill + accented border, web's `.is-picked`).
/// It used to be a bare glyph beside a line of text — text-height, unbounded, with the selection
/// shown only by a small circle swapping to a checkmark. The glyph shape now also says what kind of
/// answer this is: a square where several may be picked, a circle where exactly one may.
private struct OptionRow: View {
    let option: AskOption
    let picked: Bool
    let multiSelect: Bool
    let toggle: () -> Void

    var body: some View {
        Button {
            PlatformHaptics.tap()
            toggle()
        } label: {
            HStack(alignment: .top, spacing: Self.glyphGap) {
                #if os(macOS)
                // Web's `.chat-q-opt-btn`: no mark until picked, then a ✓ before the label.
                #else
                Image(systemName: glyph)
                    .font(.orbitGlyph)
                    .foregroundStyle(picked ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
                #endif
                VStack(alignment: .leading, spacing: Self.titleGap) {
                    #if os(macOS)
                    (picked ? Text("✓ ").foregroundColor(.accentColor) + Text(option.label) : Text(option.label))
                        .font(Self.labelFont).foregroundStyle(.primary)
                    #else
                    Text(option.label).font(Self.labelFont).foregroundStyle(.primary)
                    #endif
                    if let description = nonEmpty(option.description) {
                        Text(description).font(.orbitLabel).foregroundStyle(Self.descriptionColor)
                            .lineSpacing(Self.descriptionLeading)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, Self.padH).padding(.vertical, Self.padV)
            .frame(maxWidth: .infinity, minHeight: ApprovalMetrics.rowMinHeight, alignment: .leading)
            .background(picked ? Color.accentColor.opacity(0.14) : Self.restFill,
                        in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
            .overlay {
                RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius)
                    .strokeBorder(picked ? Color.accentColor.opacity(Self.pickedEdge) : Self.restEdge)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(picked ? [.isButton, .isSelected] : [.isButton])
    }

    // macOS draws web's `.chat-q-opt-btn`: a bold label, a near-white grey row with a grey edge
    // (`--bg-sunken`, `--border`) and tight padding. The phone keeps its 44pt rows.
    // The label is web's 12.5/600 and the description its 12 in `--text-2` at a 1.55 line height.
    #if os(macOS)
    private static var labelFont: Font { .orbitNote.weight(.semibold) }
    private static let padH: CGFloat = 10
    private static let padV: CGFloat = 6
    private static let glyphGap: CGFloat = 8
    private static let titleGap: CGFloat = 4
    private static let descriptionColor = OrbitTokens.Palette.text2
    private static let descriptionLeading: CGFloat = 4
    private static let restFill = OrbitTokens.Palette.bgSunken
    private static let restEdge = OrbitTokens.Palette.border
    private static let pickedEdge = 1.0
    #else
    private static let labelFont: Font = .orbitProse
    private static let padH: CGFloat = 12
    private static let padV: CGFloat = 10
    private static let glyphGap: CGFloat = 10
    private static let titleGap: CGFloat = 2
    private static let descriptionColor = Color.secondary
    private static let descriptionLeading: CGFloat = 0
    private static let restFill = Color.primary.opacity(0.05)
    private static let restEdge = Color.primary.opacity(0.10)
    private static let pickedEdge = 0.55
    #endif

    private var glyph: String {
        if multiSelect { return picked ? "checkmark.square.fill" : "square" }
        return picked ? "checkmark.circle.fill" : "circle"
    }
}

/// One option of an answered question, as the record shows it: ticked on a light wash when it was
/// sent, grey but readable when it was not — the coordinator question's record rows.
private struct AnsweredOptionRow: View {
    let label: String
    let description: String?
    let picked: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: picked ? "checkmark.circle.fill" : "circle")
                .font(.orbitGlyph)
                .foregroundStyle(picked ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
            VStack(alignment: .leading, spacing: 2) {
                Text(label).font(.orbitProse.weight(picked ? .semibold : .regular))
                    .foregroundStyle(picked ? Color.primary : Color.secondary)
                if let description {
                    Text(description).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: ApprovalMetrics.rowMinHeight, alignment: .leading)
        .background(picked ? Color.accentColor.opacity(0.10) : Color.clear,
                    in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(picked ? .isSelected : [])
    }
}

// MARK: - the completion decision

/// The card a person answers "is this work finished" on — drawn by Orbit from the pending read and
/// pressed at the decision door, with no agent between the two: web's `EvidenceDecisionCard`.
///
/// It is delivered like the ruler's cards (`DeliveredDecisionCardView`): no `Approval` stands
/// behind it, nothing stops a turn for it, and it keeps the address and nothing else — the standing
/// is re-derived from the console's read on every body pass, which is what makes a disabled button
/// honest rather than a guess. Every word it shows comes from `EvidenceDecisions`, so macOS, iOS and
/// the browser cannot come apart on it.
private struct EvidenceDecisionCard: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.inApprovalReview) private var inReview
    @Environment(\.dismissApprovalReview) private var dismissReview
    let console: ConsoleModel
    let taskID: String
    let evidenceRevision: String
    @State private var deciding = false

    private var standing: EvidenceDecisionStanding {
        console.evidenceStanding(taskID, evidenceRevision)
    }

    var body: some View {
        let standing = self.standing
        switch standing.state {
        case .sent(let sent) where !inReview:
            SentToCoordinatorLine(sent: sent)
        case .restart(let row):
            EvidenceRestartCard(row: row) { await console.restartFromEvidence(row) }
        default:
            #if os(macOS)
            review(standing)
            #else
            if inReview { review(standing) } else { card(standing) }
            #endif
        }
    }

    #if os(iOS)
    /// The card in the conversation. The Mac's is `review`, which its layout draws whole in place.
    private func card(_ standing: EvidenceDecisionStanding) -> some View {
        VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
            ApprovalHeader(symbol: "checkmark.seal.fill",
                           title: EvidenceDecisions.heading(standing, l10n: l10n), tone: .blue)
            // The ruler card's mark, for its reason: this card is Orbit's rather than the agent's
            // typing, and a press goes to the door rather than into the conversation.
            provenance(standing)
            facts(standing)

            ApprovalActions {
                confirmButton(standing)
                sendBackButton(standing)
            }
            // Under the buttons rather than in the second one's tooltip: a touch screen has no
            // hover, so the one sentence saying the task stays open was unreadable on a phone.
            Text(EvidenceDecisions.Words(l10n).sendBackHint)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .approvalChrome(.blue)
    }
    #endif

    private func review(_ standing: EvidenceDecisionStanding) -> some View {
        ApprovalReviewLayout(title: EvidenceDecisions.heading(standing, l10n: l10n),
                             symbol: "checkmark.seal.fill", tone: .blue,
                             summary: EvidenceDecisions.heading(standing, l10n: l10n),
                             mac: MacCardFace(chip: .orbit(l10n), note: EvidenceDecisions.submittedLine(standing, l10n: l10n),
                                              stackedActions: true)) {
            SaidInMacHead { provenance(standing) }
            facts(standing)
            if case .sent(let sent) = standing.state {
                SentToCoordinatorLine(sent: sent)
            }
        } actions: {
            ApprovalActions {
                confirmButton(standing)
                sendBackButton(standing)
            }
            Text(EvidenceDecisions.Words(l10n).sendBackHint)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// The card's body: the row, or — once the read no longer publishes one — its address and why
    /// it can no longer be answered.
    /// The mark, and when the version was submitted at the line's other end (board
    /// evidence-waits-for-coordinator: `FROM ORBIT … submitted 7:59 PM`).
    private func provenance(_ standing: EvidenceDecisionStanding) -> some View {
        HStack(spacing: 8) {
            Text(l10n.t(OrbitL10n.Sessions.transcriptFromOrbit))
            Spacer(minLength: 0)
            if let submitted = EvidenceDecisions.submittedLine(standing, l10n: l10n) {
                Text(submitted).lineLimit(1)
            }
        }
        .font(.orbitLabel).foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func facts(_ standing: EvidenceDecisionStanding) -> some View {
        if let row = standing.row {
            EvidenceDecisionFacts(console: console, row: row)
        } else {
            // The address and nothing else: a revision that has left the read is not published
            // any more, and this card kept no copy of what it said.
            Text(EvidenceDecisions.addressLine(standing, l10n: l10n))
                .font(.orbitMonoFine).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }

        // Above the dead buttons, so it reads as the reason they are dead.
        if let stale = EvidenceDecisions.staleExplanation(standing, l10n: l10n) {
            Text(stale)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .padding(.horizontal, 10).padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.blue.opacity(0.08),
                            in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
        }
    }

    // MARK: actions
    //
    // The one rule both clients are under: an action that cannot succeed is disabled rather than
    // lit and refused.

    /// 'Confirm done' answers on the press: there is no pick-then-Submit step in between.
    private func confirmButton(_ standing: EvidenceDecisionStanding) -> some View {
        Button { decide(standing, .confirm) } label: {
            Text(EvidenceDecisions.Words(l10n).confirmAction).approvalActionLabel()
        }
        .cardAction(.primary)
        .disabled(deciding || !standing.answerable)
    }

    /// The reason does not get a box here: the press hands it to the main composer, which is where
    /// a message to this conversation is typed anyway, and the door's "no reason, no write" rule is
    /// then the composer's own refusal to send an empty line. The same control, and the same word
    /// for it (`Approvals.chatAction`), as the other four cards that hand a reply to the composer.
    private func sendBackButton(_ standing: EvidenceDecisionStanding) -> some View {
        Button {
            guard let row = standing.row else { return }
            PlatformHaptics.tap()
            // Pressed in the review sheet, the sheet makes way for the composer it arms.
            dismissReview()
            console.startEvidenceSendBackReply(row)
        } label: {
            Text(l10n.t(OrbitL10n.Sessions.ownerRequestChat)).approvalActionLabel()
        }
        .cardAction(.secondary)
        .disabled(deciding || !standing.answerable)
        // The same promise the card prints under these buttons, kept as a pointer's tooltip for a
        // mouse that hovers before it presses.
        .help(EvidenceDecisions.Words(l10n).sendBackHint)
    }

    /// The press re-checks what the buttons were rendered from, so a race between a render and a
    /// tap cannot send an answer the standing says is dead. `Confirm done` is the only answer this
    /// card presses itself: a send-back is finished at the composer, which carries its reason.
    private func decide(_ standing: EvidenceDecisionStanding, _ decision: EvidenceDecisionAnswer) {
        guard let row = standing.row, standing.answerable, !deciding else { return }
        PlatformHaptics.tap()
        deciding = true
        Task {
            await console.decideEvidence(row, decision)
            deciding = false
        }
    }
}

/// Restart the task, on a revision nobody else can move (`EvidenceRestart`): which task and revision,
/// the door's reason it cannot be decided, what the press does, and the press with its busy, refused
/// and started states. Web's `EvidenceRestartAction`, in the same words. The press is handed in
/// (`ConsoleModel.restartFromEvidence`) and answers nil for a start or the refusal.
struct EvidenceRestartCard: View {
    @Environment(\.l10n) private var l10n
    let row: EvidenceDecisionRow
    let restart: () async -> Error?
    @State private var restarting = false
    @State private var started = false
    @State private var refusal: (title: String, reason: String)?

    var body: some View {
        VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
            ApprovalHeader(symbol: "arrow.clockwise.circle.fill",
                           title: EvidenceRestart.Words(l10n).heading, tone: .orange)
            Text(row.title)
                .font(.orbitProse.weight(.semibold))
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(EvidenceDecisions.addressLine(EvidenceDecisionStanding(
                taskId: row.taskId, evidenceRevision: row.evidenceRevision, state: .restart(row)), l10n: l10n))
                .font(.orbitMonoFine).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let reason = row.decidability.refusal {
                Text(reason)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.orange.opacity(0.08),
                                in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
            }
            Text(EvidenceRestart.Words(l10n).explanation)
                .font(.orbitLabel)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let refusal {
                VStack(alignment: .leading, spacing: 2) {
                    Text(refusal.title).font(.orbitLabel.weight(.semibold))
                    Text(refusal.reason).font(.orbitLabel).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if started {
                Text(EvidenceRestart.Words(l10n).started)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                ApprovalActions {
                    Button { press() } label: {
                        Text(EvidenceRestart.Words(l10n).action).approvalActionLabel()
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(restarting)
                }
            }
        }
        .approvalChrome(.orange)
    }

    private func press() {
        guard !restarting, !started else { return }
        PlatformHaptics.tap()
        restarting = true
        refusal = nil
        Task {
            if let error = await restart() {
                refusal = (EvidenceRestart.refusalTitle(error, l10n: l10n), APIClient.failureReason(error))
            } else {
                started = true
            }
            restarting = false
        }
    }
}

/// One row, in the order a person decides in: what is claimed, what is admitted missing, and what
/// was checked for them. Every visible string is a field of the row or a count of one.
private struct EvidenceDecisionFacts: View {
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    /// The row as the read published it; `row` below is what the card draws.
    let source: EvidenceDecisionRow
    @Environment(AppModel.self) private var app: AppModel?
    /// Settings › Translation: the claim and gaps flip back to the submitter's words.
    @State private var showOriginal = false
    private var owner: TranslationLanguage? { OwnerCardTranslations.ownerLanguage(app?.user) }
    private var row: EvidenceDecisionRow { source.shown(owner: owner, showOriginal: showOriginal) }

    init(console: ConsoleModel, row: EvidenceDecisionRow) {
        self.console = console
        self.source = row
    }

    @State private var claimOpen = false
    @State private var gapsOpen = false
    @State private var checksOpen = false

    private var claim: FoldedClaim {
        EvidenceDecisions.foldedClaim(row.claim, clamp: EvidenceDecisions.claimClamp)
    }
    private var fullClaim: String { row.claim.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var gaps: GapPreview { EvidenceDecisions.gapPreview(row) }
    private var checks: [EvidenceDecisionCheck] { EvidenceDecisions.checks(row, l10n: l10n) }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(row.title)
                .font(.orbitLabel.bold()).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            TranslationFootView(parts: source.translationFoot(owner: owner, showOriginal: showOriginal)) { _ in
                showOriginal.toggle()
            }
            // A send-back whose reason could not be translated was not sent (decision 2A).
            if let note = console.evidenceNotesRefusedUntranslated[source.id] {
                TranslationFootView(parts: OwnerCardTranslations.refusedFoot) { action in
                    Task { await console.decideEvidence(source, .sendBack, note: note,
                                                        sendAsWritten: action == .sendAsWritten) }
                }
            }
            standardBlock
            // What the evidence is, right under what it is measured against, and only when the version
            // cites a file: a card with none is the card it has always been, and reads nothing more.
            if EvidenceFiles.citesFiles(row.citations) {
                EvidenceFilesArea(console: console, taskID: row.taskId, revision: row.evidenceRevision,
                                  citations: row.citations)
            }
            gapsBlock
            checksBlock
            accountBlock
            Text(EvidenceDecisions.meta(row, l10n: l10n))
                .font(.orbitMonoFine).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    // MARK: body

    /// The sentence being judged, first and in its own words. A reader asked whether this evidence
    /// settles a criterion cannot answer from the criterion's KEY, which is all the card used to
    /// carry above the fold — the text was two disclosures down, inside a machine check's detail.
    private var standardBlock: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(EvidenceDecisions.Words(l10n).criterionHeading)
                .font(.orbitLabel.bold()).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(row.criterion?.text ?? EvidenceDecisions.Words(l10n).noCriterion)
                .font(.orbitProse)
                .foregroundStyle(row.criterion == nil ? AnyShapeStyle(.secondary)
                                                      : AnyShapeStyle(.primary))
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.blue.opacity(0.08),
                    in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
    }

    /// The submitter's own account, last and folded when it is long.
    ///
    /// It used to lead the card, which put a paragraph of implementation detail between the reader
    /// and the gaps — the part most likely to change the answer — and the actions. Opening it now
    /// REPLACES the fold rather than printing underneath it: the old shape drew the clamped first
    /// 90 characters and then the whole text, so every long account began twice.
    private var accountBlock: some View {
        VStack(alignment: .leading, spacing: 4) {
            if claim.text.isEmpty {
                Text(EvidenceDecisions.Words(l10n).noClaim)
                    .font(.orbitProse).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else if claim.folded {
                DisclosureToggle(open: claimOpen,
                                 label: claimOpen ? EvidenceDecisions.Words(l10n).claimHide
                                                  : EvidenceDecisions.claimFold(fullClaim.count, l10n: l10n)) {
                    claimOpen.toggle()
                }
                if claimOpen {
                    Text(fullClaim)
                        .font(.orbitProse)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                Text(fullClaim)
                    .font(.orbitProse)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    /// The body of the card. What the submitter says they did NOT establish is the part most likely
    /// to change the answer, so a narrow screen gives up the full text and the machine's checks
    /// before it gives up any of this — and what does not fit is COUNTED rather than dropped, one
    /// press from being read.
    private var gapsBlock: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(EvidenceDecisions.gapsHeading(row.gaps.count, l10n: l10n))
                .font(.orbitLabel.bold()).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            ForEach(Array(gaps.shown.enumerated()), id: \.offset) { _, gap in
                gapRow(gap)
            }
            if !gaps.rest.isEmpty {
                DisclosureToggle(open: gapsOpen,
                                 label: gapsOpen ? l10n.t(OrbitL10n.Common.showLess)
                                                 : EvidenceDecisions.gapsMore(gaps.rest.count, l10n: l10n)) {
                    gapsOpen.toggle()
                }
                if gapsOpen {
                    ForEach(Array(gaps.rest.enumerated()), id: \.offset) { _, gap in
                        gapRow(gap)
                    }
                }
            }
        }
    }

    private func gapRow(_ gap: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark").font(.orbitGlyph).foregroundStyle(.orange)
            Text(gap).font(.orbitProse).foregroundStyle(.primary)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.orange.opacity(0.10),
                    in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
    }

    /// The three things nobody has to take on faith, folded into one line: they are a reason to
    /// stop reading, which is exactly why they fold and the gaps above do not.
    private var checksBlock: some View {
        VStack(alignment: .leading, spacing: 6) {
            DisclosureToggle(open: checksOpen,
                             label: EvidenceDecisions.checksHeading(
                                held: checks.filter(\.ok).count, total: checks.count, l10n: l10n),
                             symbol: "checkmark.shield") {
                checksOpen.toggle()
            }
            if checksOpen {
                ForEach(checks) { check in
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: check.ok ? "checkmark" : "exclamationmark.triangle")
                                .font(.orbitGlyph)
                                .foregroundStyle(check.ok ? Color.green : Color.orange)
                            Text(check.text).font(.orbitLabel)
                            Spacer(minLength: 0)
                        }
                        if let detail = check.detail {
                            Text(detail).font(.orbitLabel).foregroundStyle(.secondary)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }
}

/// The plain tool-call card's body (`ToolCallPreview`): one description line, the call in the
/// transcript's own blocks — the `$` command, the diff — folded at 12 lines, and the settings that
/// change the risk as chips under it. Web parity: `ToolCallBody`.
private struct ToolCallBodyView: View {
    @Environment(\.l10n) private var l10n
    let preview: ToolCallPreview
    @State private var rawOpen = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let description = preview.description {
                // The owner's language first, the agent's own words after it in grey — once each.
                (Text(description).foregroundColor(.primary)
                    + Text(preview.originalDescription.map { "  \($0)" } ?? "").foregroundColor(.secondary))
                    .font(.orbitProse)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            content
            if !preview.chips.isEmpty {
                FlowLayout(spacing: 6) {
                    ForEach(preview.chips) { chip in
                        Text(ApprovalWords(l10n).chip(chip.label))
                            .font(.orbitMeta).foregroundStyle(chip.warn ? Color.orange : Color.secondary)
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background((chip.warn ? Color.orange : Color.primary).opacity(chip.warn ? 0.16 : 0.07),
                                        in: Capsule())
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var content: some View {
        switch preview.body {
        case .command(let command):
            ToolBodyView(kind: .command(command), foldLines: ToolCallPreview.foldLines)
        case .edit(let path, let hunks):
            pathLine(path)
            if !hunks.isEmpty { ToolBodyView(kind: .diff(hunks)) }
        case .write(let path, let content):
            pathLine(path)
            if !content.isEmpty { ToolBodyView(kind: .code(content), foldLines: ToolCallPreview.foldLines) }
        case .path(let path):
            pathLine(path)
        case .line(let line):
            Text(line).font(.orbitMono)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .fields(let fields, let raw):
            ForEach(fields) { field in
                if field.block {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(field.key).font(.orbitLabel).foregroundStyle(.secondary)
                        CollapsibleMono(text: field.value, foldLines: ToolCallPreview.foldLines)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(field.key).font(.orbitLabel).foregroundStyle(.secondary)
                        Text(field.value).font(.orbitMono)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            DisclosureToggle(open: rawOpen,
                             label: rawOpen ? l10n.t(OrbitL10n.Sessions.approvalToolHideRaw)
                                 : l10n.t(OrbitL10n.Sessions.approvalToolShowRaw)) {
                rawOpen.toggle()
            }
            if rawOpen {
                Text(raw).font(.orbitMono).foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    /// The path whole — a yes to a file is a yes to that file — its folder in grey, its name in ink.
    @ViewBuilder private func pathLine(_ path: String) -> some View {
        let shown = ToolCallPreview.relPath(path)
        if !shown.isEmpty {
            let cut = shown.lastIndex(of: "/").map { shown.index(after: $0) } ?? shown.startIndex
            (Text(shown[..<cut]).foregroundColor(.secondary) + Text(shown[cut...]).foregroundColor(.primary))
                .font(.orbitMono)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// A fold's own control: the label, a caret that says which way it goes, and the whole row taking
/// the press. Plain-styled so a fold never competes with the card's actual actions.
private struct DisclosureToggle: View {
    let open: Bool
    let label: String
    var symbol: String? = nil
    let toggle: () -> Void

    var body: some View {
        Button {
            PlatformHaptics.tap()
            toggle()
        } label: {
            HStack(spacing: 6) {
                if let symbol {
                    Image(systemName: symbol).font(.orbitGlyph).foregroundStyle(.secondary)
                }
                Text(label).font(.orbitLabel)
                Image(systemName: open ? "chevron.up" : "chevron.down")
                    .font(.orbitMeta).foregroundStyle(.secondary)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, minHeight: ApprovalMetrics.rowMinHeight, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(.isButton)
    }
}

/// A version that waited, once it is handed to the coordinator: one line where its card was, in the
/// pill a merge's record is drawn as (`PromotionReceiptLine`). Nothing to press — the coordinator
/// holds it, and what it decides arrives as the receipt (web's `SentToCoordinatorLine`).
private struct SentToCoordinatorLine: View {
    @Environment(\.l10n) private var l10n
    let sent: SentToCoordinatorRow

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "arrow.right").accessibilityHidden(true)
            Text(EvidenceDecisions.sentLine(sent.deliveredAt, l10n: l10n))
                .lineLimit(2).multilineTextAlignment(.leading)
        }
        .font(.orbitLabel)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(Color.secondary.opacity(0.1), in: Capsule())
        .frame(maxWidth: .infinity)
        .help(sent.title)
    }
}

// MARK: - the owner's confirmation

/// The card the ACCOUNT OWNER confirms an OWNER_CONFIRMED task done on, or sends back with a reason
/// — drawn by Orbit from `GET /tasks/:id/owner-confirmation` and pressed at the same door with the
/// owner's own sign-in, in the run's own session. Web's `OwnerConfirmationCard`.
///
/// It is delivered like the cards above: no `Approval` stands behind it, nothing stops a turn for
/// it, and it keeps the address and nothing else — the standing is re-derived from the console's
/// read on every body pass, which is what makes its buttons' disabled state honest rather than a
/// guess. Every word it shows comes from `OwnerConfirmations`, so macOS, iOS and the browser cannot
/// come apart on it.
private struct OwnerConfirmationCardView: View {
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    let taskID: String
    /// The report this card was drawn for — the door's compare-and-set.
    let requestID: String
    @State private var deciding = false
    /// Whether the refusal behind the lead line is showing. Folded by default: it names a code the
    /// reader acts on only when reporting the problem.
    @State private var staleDetailOpen = false
    /// The owner's answers to the review's questions, and the REVIEW record they answer: a newer
    /// review asks its own questions, and answers chosen for the old one are not carried over.
    @Environment(ApprovalReviewDrafts.self) private var drafts
    @Environment(\.dismissApprovalReview) private var dismissReview
    private var draft: OwnerReviewDraft { drafts.owner(requestID) }

    private var standing: OwnerConfirmationStanding { console.ownerStanding(taskID, requestID) }
    private var staleDetailLabel: String {
        staleDetailOpen ? l10n.t(OrbitL10n.Sessions.approvalCoordinatorHideDetails) : l10n.t(OrbitL10n.Sessions.transcriptDetails)
    }
    @Environment(AppModel.self) private var app: AppModel?
    /// Settings › Translation: the report and the review flip back to what was written, together.
    @State private var showOriginal = false
    private var owner: TranslationLanguage? { OwnerCardTranslations.ownerLanguage(app?.user) }

    /// The answers so far for the review this card draws now, and the way to change one.
    private func answers(_ review: OwnerConfirmationReviewView?) -> Binding<[String: ReviewChoice]> {
        let recordID = review?.review?.recordId
        return Binding(
            get: { draft.choicesFor == recordID ? draft.choices : [:] },
            set: { draft.choices = $0; draft.choicesFor = recordID })
    }

    var body: some View {
        let standing = self.standing
        if let returned = standing.returned {
            returnedRecord(returned)
        } else {
            question(standing)
        }
    }

    /// What the card becomes when its reviewer sent the report back (contract §8 B6): a record,
    /// with nothing to press — the owner was not asked, so the buttons are gone, not disabled.
    private func returnedRecord(_ returned: ReviewerReturnedRequest) -> some View {
        ApprovalReviewLayout(title: OwnerConfirmations.Words(l10n).heading, symbol: "checkmark.seal.fill", tone: .blue,
                             summary: console.ownerConfirmation?.title ?? taskID, dimmed: true,
                             mac: MacCardFace(chip: .orbit(l10n), hasActions: false)) {
            SaidInMacHead { provenance }
            if let view = console.ownerConfirmation {
                lead(view)
            }
            TranslationFootView(parts: OwnerCardTranslations.confirmationFoot(
                report: nil, review: returned.review, owner: owner, showOriginal: showOriginal)) { _ in
                showOriginal.toggle()
            }
            OwnerConfirmationReviewBarView(review: returned.review.shown(owner: owner, showOriginal: showOriginal),
                                           place: .card)
        } actions: {
            EmptyView()
        }
    }

    private func question(_ standing: OwnerConfirmationStanding) -> some View {
        ApprovalReviewLayout(title: OwnerConfirmations.Words(l10n).heading, symbol: "checkmark.seal.fill", tone: .blue,
                             summary: console.ownerConfirmation?.title ?? taskID,
                             dimmed: !OwnerConfirmations.isOpen(standing),
                             mac: MacCardFace(chip: .orbit(l10n), stackedActions: true)) {
            // The ruler card's mark, for its reason: this card is Orbit's rather than the agent's
            // typing, and a press goes to the door rather than into the conversation.
            SaidInMacHead { provenance }

            if let view = console.ownerConfirmation {
                lead(view)
                // Translated · Show original: the run's report and the review flip together.
                TranslationFootView(parts: OwnerCardTranslations.confirmationFoot(
                    report: standing.waiting?.report, review: standing.waiting?.review,
                    owner: owner, showOriginal: showOriginal)) { _ in
                    showOriginal.toggle()
                }
                OwnerConfirmationBoxes(acceptanceCriteria: view.acceptanceCriteria,
                                       report: standing.waiting?.report?.shown(owner: owner, showOriginal: showOriginal),
                                       foldsCriteria: true)
                // The reviewer's box, between what the agent said and what confirming sets off
                // (contract §6 H1): where the review stands, and its questions for the owner.
                // Drawn translated; answers are keyed by the record's own keys, the same either way.
                if let review = standing.waiting?.review {
                    OwnerConfirmationReviewBarView(review: review.shown(owner: owner, showOriginal: showOriginal),
                                                   place: .card, choices: answers(review))
                }
                // The owner's words on that answer could not be translated, so nothing was recorded.
                if let refused = console.ownerDecisionsRefusedUntranslated[requestID] {
                    TranslationFootView(parts: OwnerCardTranslations.refusedFoot) { action in
                        Task {
                            await console.decideOwnerConfirmation(refused.waiting, refused.decision,
                                                                  note: refused.note, review: refused.review,
                                                                  sendAsWritten: action == .sendAsWritten)
                        }
                    }
                }
                // Right above the buttons: the card is taller than a phone's screen, and this is
                // what is in view at the press. Only while this card's report is the one waiting —
                // the read describes the waiting run, and a card for another report must not
                // borrow its consequences.
                ifYouConfirm(view, standing)
            } else {
                // The address and nothing else: a read that has not come back is not a description
                // of anything, and this card kept no copy of an earlier one.
                Text(taskID)
                    .font(.orbitMonoFine).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            // Above the dead buttons, so it reads as the reason they are dead. The lead line is
            // what the reader acts on; the refusal behind it, code and all, is for whoever reports
            // the problem.
            if let stale = OwnerConfirmations.staleExplanation(standing, l10n: l10n) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(stale.lead)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    DisclosureToggle(open: staleDetailOpen, label: staleDetailLabel) {
                        staleDetailOpen.toggle()
                    }
                    if staleDetailOpen {
                        Text(stale.detail)
                            .font(.orbitLabel).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding(.horizontal, 10).padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.blue.opacity(0.08),
                            in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
            }

        } actions: {
            ApprovalActions {
                confirmButton(standing)
                sendBackButton(standing)
            }
            // Under the buttons rather than in the second one's tooltip: a touch screen has no
            // hover, so the one sentence saying the task stays open was unreadable on a phone.
            Text(OwnerConfirmations.Words(l10n).sendBackHint)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var provenance: some View {
        Text(CriteriaDecisions.Words(l10n).provenanceLabel)
            .font(.orbitLabel).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .help(OwnerConfirmations.Words(l10n).authorshipTitle)
    }

    /// What is being confirmed: the task, and whose call it is — in words, with the id beside them.
    /// The line used to read `<id> · OWNER_CONFIRMED`, which spent the card's second line on an
    /// enum nobody outside this system reads.
    private func lead(_ view: OwnerConfirmationView) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(view.title)
                .font(.orbitProse.bold())
                .frame(maxWidth: .infinity, alignment: .leading)
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(OwnerConfirmations.Words(l10n).yours).font(.orbitLabel)
                Text(view.taskId).font(.orbitMonoFine)
                Spacer(minLength: 0)
            }
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// What confirming sets off, or nothing — when the read says nothing, or this card's report is
    /// no longer the one waiting.
    @ViewBuilder
    private func ifYouConfirm(_ view: OwnerConfirmationView,
                              _ standing: OwnerConfirmationStanding) -> some View {
        let rows = standing.waiting == nil ? [] : OwnerConfirmations.ifConfirmedRows(view.ifConfirmed, l10n: l10n)
        if !rows.isEmpty {
            OwnerConfirmationIfYouConfirm(rows: rows)
        }
    }

    // MARK: actions
    //
    // The one rule both clients are under: an action that cannot succeed is disabled rather than
    // lit and refused.

    /// Disabled, besides a press in flight or a card that cannot be answered, only while one of the
    /// review's questions is answered with an Other that has no words yet: the door would refuse it
    /// (contract §6 H4). Nothing about the review's state holds it back.
    private func confirmButton(_ standing: OwnerConfirmationStanding) -> some View {
        let review = standing.waiting?.review
        return Button { decide(standing, .confirm) } label: {
            Text(OwnerConfirmations.Words(l10n).confirmAction).approvalActionLabel()
        }
        .cardAction(.primary)
        .disabled(deciding || !standing.answerable
                  || !OwnerConfirmations.reviewAnswersComplete(review, choices: answers(review).wrappedValue))
    }

    /// The reason does not get a box here: the press hands it to the main composer, which is where
    /// a message to this session is typed anyway, and the door's "no reason, no write" rule is then
    /// the composer's own refusal to send an empty line.
    private func sendBackButton(_ standing: OwnerConfirmationStanding) -> some View {
        Button {
            guard let waiting = standing.waiting else { return }
            PlatformHaptics.tap()
            dismissReview()
            console.startOwnerSendBackReply(waiting,
                                            title: console.ownerConfirmation?.title ?? taskID)
        } label: {
            Text(OwnerConfirmations.Words(l10n).sendBackAction).approvalActionLabel()
        }
        .cardAction(.secondary)
        .disabled(deciding || !standing.answerable)
        // The same promise the card prints under these buttons, kept as a pointer's tooltip for a
        // mouse that hovers before it presses.
        .help(OwnerConfirmations.Words(l10n).sendBackHint)
    }

    /// The press re-checks what the buttons were rendered from, so a race between a render and a tap
    /// cannot send an answer the standing says is dead.
    private func decide(_ standing: OwnerConfirmationStanding, _ decision: OwnerDecision,
                        note: String? = nil) {
        guard let waiting = standing.waiting, standing.answerable, !deciding else { return }
        let chosen = answers(waiting.review).wrappedValue
        if decision == .confirm, !OwnerConfirmations.reviewAnswersComplete(waiting.review, choices: chosen) {
            return
        }
        PlatformHaptics.tap()
        deciding = true
        // What the card drew of the review rides with the press: the record it showed, and an answer
        // to each of its questions (contract §7 Q3).
        let review = OwnerConfirmations.reviewAnswered(waiting.review, choices: chosen)
        Task {
            await console.decideOwnerConfirmation(waiting, decision, note: note, review: review)
            deciding = false
        }
    }
}

/// The two boxes the owner decides from — what settles the task, and what the run reported — in the
/// browser card's order and its own words. Every visible string is a field of the read or the
/// card's copy; nothing is summarised.
private struct OwnerConfirmationBoxes: View {
    @Environment(\.l10n) private var l10n
    let acceptanceCriteria: String?
    let report: OwnerConfirmationReport?
    /// Fold the criteria to one row that opens in place — the card's, whose buttons need the
    /// height. The receipt's own fold already stands in front of them.
    var foldsCriteria = false

    @State private var reportOpen = false
    @State private var criteriaOpen = false

    private var criteria: String { OwnerConfirmations.plainText(acceptanceCriteria) }
    private var said: String { OwnerConfirmations.plainText(report?.text) }
    private var folded: (text: String, folded: Bool) {
        OwnerConfirmations.foldedBody(report?.text)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
            if foldsCriteria, let items = OwnerConfirmations.criteriaItemsLabel(acceptanceCriteria, l10n: l10n) {
                criteriaFold(items)
            } else {
                box(OwnerConfirmations.Words(l10n).whatSettlesIt) {
                    quietOrText(criteria, OwnerConfirmations.Words(l10n).noCriteria)
                }
            }
            // The heading carries the moment the run said it, when it said anything — a report
            // whose time is missing is still a report.
            box(OwnerConfirmations.reportHeading(
                    report, time: report.flatMap { OwnerConfirmations.receiptTime($0.reportedAt) }, l10n: l10n)) {
                quietOrText(reportOpen ? said : folded.text, OwnerConfirmations.Words(l10n).noReport)
                if folded.folded {
                    // The rest of it, one press away — never dropped: a report the owner cannot
                    // finish reading is a report they cannot decide from.
                    DisclosureToggle(open: reportOpen,
                                     label: reportOpen ? l10n.t(OrbitL10n.Common.showLess)
                                                       : l10n.t(OrbitL10n.Sessions.approvalShowAll)) {
                        reportOpen.toggle()
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func box<Content: View>(_ heading: String,
                                    @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(heading)
                .font(.orbitMonoFine).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            content()
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.05),
                    in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
    }

    /// What counts as done, as one row at rest — the box's heading, how many items are behind it, a
    /// caret — that opens in place, in the same box. The whole row is the press, a full row tall on
    /// a phone.
    private func criteriaFold(_ items: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                PlatformHaptics.tap()
                criteriaOpen.toggle()
            } label: {
                HStack(spacing: 6) {
                    Text(OwnerConfirmations.Words(l10n).whatSettlesIt)
                        .font(.orbitMonoFine).foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                    Text(items).font(.orbitLabel).foregroundStyle(.secondary)
                    Image(systemName: criteriaOpen ? "chevron.down" : "chevron.right")
                        .font(.orbitMeta).foregroundStyle(.tertiary)
                }
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity, minHeight: ApprovalMetrics.rowMinHeight,
                       alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isButton)
            if criteriaOpen {
                quietOrText(criteria, OwnerConfirmations.Words(l10n).noCriteria)
                    .padding(.bottom, 8)
            }
        }
        .padding(.horizontal, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.05),
                    in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
    }

    /// A body that may be blank: the card says why rather than rendering an empty box.
    @ViewBuilder
    private func quietOrText(_ text: String, _ whenEmpty: String) -> some View {
        if text.isEmpty {
            Text(whenEmpty).font(.orbitProse).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            Text(text).font(.orbitProse)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// What confirming sets off, right above Confirm done — web's `OwnerConfirmationIfYouConfirm`. Orbit's
/// own facts rather than anybody's words, so it is drawn unlike the two boxes above it: white, a
/// symbol per row, and no author. Every line is a row `OwnerConfirmations.ifConfirmedRows` made.
private struct OwnerConfirmationIfYouConfirm: View {
    @Environment(\.l10n) private var l10n
    let rows: [OwnerConfirmations.IfConfirmedRow]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(OwnerConfirmations.Words(l10n).ifYouConfirm)
                .font(.orbitMonoFine).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Image(systemName: Self.symbol(row.kind))
                        .font(.orbitLabel)
                        .foregroundStyle(row.kind == .start ? Color.accentColor : Color.secondary)
                        .frame(width: 18)
                    VStack(alignment: .leading, spacing: 1) {
                        // Wraps rather than truncates: in the transcript's list a row's first line
                        // was cut to one line (the probe's "Goes onto the integration line; mergin…").
                        lead(row)
                            .font(.orbitSubtext.weight(.semibold))
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if let detail = row.detail {
                            Text(detail)
                                .font(.orbitLabel).foregroundStyle(.secondary)
                                .lineLimit(1).truncationMode(.tail)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Self.fill, in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
        .overlay {
            RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius)
                .strokeBorder(Color.primary.opacity(0.12))
        }
    }

    /// The first line, with the branch's added lines after it in the diff's green.
    private func lead(_ row: OwnerConfirmations.IfConfirmedRow) -> Text {
        guard let added = row.added else { return Text(row.lead) }
        return Text(row.lead) + Text(" · ") + Text(added).foregroundStyle(Color.green)
    }

    private static func symbol(_ kind: OwnerConfirmations.IfConfirmedRow.Kind) -> String {
        switch kind {
        case .start: return "play.fill"
        case .branch: return "arrow.triangle.branch"
        case .landing: return "arrow.triangle.merge"
        case .endsSession: return "power"
        }
    }

    /// White on the blue card in light mode, and a raised grey in dark, where white would glare.
    private static var fill: Color {
        Color(light: .white, dark: Color(red: 0.17, green: 0.17, blue: 0.18))
    }
}

/// What a decision left in the conversation it was made in, drawn at the moment it was made: folded
/// to one line, because it is a record now and not a question. A confirmation opens to what settled
/// it — the task's acceptance criteria and the report the owner confirmed. A send-back needs no
/// fold: its reason is the owner's own message, right below it.
///
/// It is read back from the task's decisions rather than kept from the press, so a reload or another
/// device shows it too — web's `OwnerDecisionReceipt`.
private struct OwnerDecisionReceiptView: View {
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    let taskID: String
    let decisionID: String
    @State private var open = false
    /// Reopen task's question, asked once before the write (the task panel's own).
    @State private var confirmingReopen = false

    /// The Mac's receipt keeps its full ink, as web's does.
    private var phoneDims: Bool {
        #if os(macOS)
        false
        #else
        true
        #endif
    }

    var body: some View {
        if let decided = console.ownerReceipt(taskID, decisionID),
           let view = console.ownerConfirmation {
            let confirmed = decided.decision == .confirm
            VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                ApprovalHeader(symbol: confirmed ? "checkmark.seal.fill" : "arrow.uturn.backward",
                               title: confirmed ? OwnerConfirmations.Words(l10n).confirmedHeading
                                                : OwnerConfirmations.Words(l10n).sentBackHeading,
                               tone: .blue)
                SaidInMacHead {
                    Text(CriteriaDecisions.Words(l10n).provenanceLabel)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .help(OwnerConfirmations.Words(l10n).authorshipTitle)
                }
                Text(view.title)
                    .font(.orbitProse.bold())
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(OwnerConfirmations.receiptLine(
                        decided, time: OwnerConfirmations.receiptTime(decided.decidedAt), l10n: l10n))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if OwnerConfirmations.reviewCameInAfter(decided) {
                    Text(OwnerConfirmations.Words(l10n).beforeReview)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                // The answered report's review as it stands now — including one that came in after
                // the decision — with Reopen task once the task has settled and the review found
                // problems (contract §9 L3–L4).
                if let review = decided.review {
                    OwnerConfirmationReviewBarView(
                        review: review, place: .receipt,
                        reopen: OwnerConfirmations.reopenOffered(view) ? { confirmingReopen = true } : nil)
                }
                OwnerAnswersView(lines: OwnerConfirmations.ownerAnswerLines(decided))
                if confirmed {
                    DisclosureToggle(open: open,
                                     label: open
                                        ? "\(OwnerConfirmations.Words(l10n).hideWhatSettledIt) ▴"
                                        : "\(OwnerConfirmations.Words(l10n).showWhatSettledIt) ▾") {
                        open.toggle()
                    }
                    if open {
                        OwnerConfirmationBoxes(acceptanceCriteria: view.acceptanceCriteria,
                                               report: decided.report)
                    }
                }
            }
            // Dimmed for the reason the criteria card's receipt is: the question is over, and the
                // record should not read as something still waiting to be pressed.
            .approvalChrome(.blue, dimmed: phoneDims,
                            mac: MacCardFace(title: confirmed ? OwnerConfirmations.Words(l10n).confirmedHeading
                                                              : OwnerConfirmations.Words(l10n).sentBackHeading,
                                             chip: .orbit(l10n), hasActions: false))
            // The task panel's own question and write (`TaskReopen`), so this is a second place to
            // press the one door rather than a door of its own.
            .orbitConfirmation(TaskReopenCopy.Words(l10n).modalTitle, isPresented: $confirmingReopen) {
                Button(TaskReopenCopy.Words(l10n).modalOK) {
                    Task { await console.reopenOwnerConfirmedTask() }
                }
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) { }
            } message: {
                Text(TaskReopen.paragraphs(projectId: view.projectId, terminalReason: nil, l10n: l10n)
                        .joined(separator: "\n\n"))
            }
        }
    }
}

// MARK: - the review bar

/// The reviewer's box — web's `OwnerConfirmationReviewBar`: on the card between what the agent said
/// and If you confirm, and under a receipt. Every line is one `OwnerConfirmations.reviewBar` made, the
/// same lines the browser draws (both are proved against the shared fixture). On the card it carries
/// the answer blocks for the reviewer's questions; under a receipt it offers Reopen task.
private struct OwnerConfirmationReviewBarView: View {
    @Environment(\.l10n) private var l10n
    let review: OwnerConfirmationReviewView
    let place: ReviewPlace
    /// The card's answers so far; nil draws no answer controls (a receipt, a record).
    var choices: Binding<[String: ReviewChoice]>? = nil
    /// Reopen task, when the task has settled; the bar draws it only where it offers it.
    var reopen: (() -> Void)? = nil

    @State private var oldOpen = false

    var body: some View {
        let bar = OwnerConfirmations.reviewBar(review, place: place, l10n: l10n) { OwnerConfirmations.receiptTime($0) }
        let items = OwnerConfirmations.reviewItemsByKey(review)
        VStack(alignment: .leading, spacing: 6) {
            head(bar)
            ForEach(Array(bar.lines.enumerated()), id: \.offset) { _, line in
                lineView(line, items: items)
            }
            if !bar.folded.isEmpty {
                DisclosureToggle(open: oldOpen, label: OwnerConfirmations.Words(l10n).showOldReview) {
                    oldOpen.toggle()
                }
                if oldOpen {
                    ForEach(Array(bar.folded.enumerated()), id: \.offset) { _, line in
                        lineView(line, items: items)
                    }
                }
            }
            if bar.reopen, let reopen {
                Button {
                    PlatformHaptics.tap()
                    reopen()
                } label: {
                    Text(TaskReopenCopy.Words(l10n).actionLabel).approvalActionLabel()
                }
                .buttonStyle(.bordered)
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.05),
                    in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
    }

    /// `REVIEW · <reviewer> · <time>`, the reviewer's name giving way before the label or the time,
    /// and the commit the record was written for at the right — struck through once out of date.
    private func head(_ bar: ReviewBar) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            Text("\(OwnerConfirmations.Words(l10n).reviewHeading) · ")
                .font(.orbitMonoFine).foregroundStyle(.secondary)
                .fixedSize()
            Text(bar.reviewer)
                .font(.orbitMonoFine).foregroundStyle(.secondary)
                .lineLimit(1).truncationMode(.tail)
            if let time = bar.time {
                Text(" · \(time)")
                    .font(.orbitMonoFine).foregroundStyle(.secondary)
                    .fixedSize()
            }
            Spacer(minLength: 8)
            if let sha = bar.sha {
                Text(sha)
                    .strikethrough(bar.shaStruck)
                    .font(.orbitMonoFine).foregroundStyle(.secondary)
                    .fixedSize()
            }
        }
    }

    @ViewBuilder
    private func lineView(_ line: ReviewBar.Line, items: [String: ConfirmationReviewItem]) -> some View {
        switch line.kind {
        case .status:
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if let icon = line.icon {
                    Image(systemName: icon == .clock ? "clock" : "minus.circle")
                        .font(.orbitLabel).foregroundStyle(.secondary)
                }
                Text(line.text)
                    .font(.orbitProse.weight(.semibold))
                    .foregroundStyle(line.warn == true ? AnyShapeStyle(Color.orange) : AnyShapeStyle(.primary))
                Spacer(minLength: 0)
            }
        case .note, .footer:
            Text(line.text)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .headline:
            // Orbit's first line: one line, the whole of it in the lines below.
            Text(line.text)
                .font(.orbitProse.weight(.semibold))
                .foregroundStyle(line.warn == true ? AnyShapeStyle(Color.orange) : AnyShapeStyle(.primary))
                .lineLimit(1).truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .answers:
            if let choices {
                ReviewAnswerBlocks(questions: OwnerConfirmations.reviewQuestions(review), choices: choices)
            }
        case .row:
            ReviewRowView(line: line, items: (line.keys ?? []).compactMap { items[$0] })
        case .quote:
            Text("“\(line.text)”")
                .font(.orbitProse)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// One of the reviewer's lists: its lines joined, two lines at most, opening in place to each line
/// with what it rests on (contract §6 H3). The whole row is the press.
private struct ReviewRowView: View {
    let line: ReviewBar.Line
    let items: [ConfirmationReviewItem]
    @State private var open = false

    var body: some View {
        Button {
            PlatformHaptics.tap()
            open.toggle()
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(line.label ?? "")
                    .font(.orbitLabel).foregroundStyle(labelTone)
                    .frame(width: 84, alignment: .leading)
                if open {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(items) { item in
                            VStack(alignment: .leading, spacing: 1) {
                                Text(item.text).font(.orbitSubtext)
                                if let why = item.whyNotProven {
                                    Text(why).font(.orbitLabel).foregroundStyle(.secondary)
                                }
                                if let instead = item.coordinatorChecked {
                                    Text(instead).font(.orbitLabel).foregroundStyle(.secondary)
                                }
                                ForEach(item.evidenceRefs ?? [], id: \.self) { ref in
                                    Text(ref).font(.orbitMonoFine).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Text(line.text)
                        .font(.orbitSubtext)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.primary)
        .accessibilityAddTraits(.isButton)
    }

    private var labelTone: Color {
        switch line.row {
        case .checked?: return .green
        case .notChecked?, .problem?: return .orange
        default: return .secondary
        }
    }
}

/// One block per question only the owner can decide (contract §7 Q2) — web's `ReviewAnswerBlocks`:
/// its options with the recommendation chosen and marked, then a row for the owner's own words. The
/// first question's words are the bar's first line already, so its block starts at its options. The
/// rows are the question card's (`CoordinatorQuestionCardView.choiceRow`), in its words.
private struct ReviewAnswerBlocks: View {
    @Environment(\.l10n) private var l10n
    let questions: [ConfirmationNeedsYouItem]
    @Binding var choices: [String: ReviewChoice]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(questions.enumerated()), id: \.element.key) { index, item in
                VStack(alignment: .leading, spacing: 6) {
                    if index > 0 {
                        Text(item.text)
                            .font(.orbitProse.bold())
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    ReviewEvidenceFold(refs: item.evidenceRefs ?? [])
                    ForEach(Array(item.options.enumerated()), id: \.offset) { optionIndex, option in
                        row(selected: choice(item) == .option(optionIndex), label: option.label,
                            why: option.description, recommended: optionIndex == item.recommendedOption) {
                            choices[item.key] = .option(optionIndex)
                        }
                    }
                    row(selected: isOther(item), label: l10n.t(OrbitL10n.Sessions.approvalCoordinatorOther), why: nil,
                        recommended: false) {
                        if !isOther(item) { choices[item.key] = .other("") }
                    }
                    if isOther(item) {
                        TextField(item.text, text: otherWords(item), axis: .vertical)
                            .lineLimit(2...8)
                            .textFieldStyle(.plain)
                            .font(.orbitProse)
                            .padding(.horizontal, 10).padding(.vertical, 8)
                            .background(Color.blue.opacity(0.08),
                                        in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
                    }
                }
            }
            Text(OwnerConfirmations.Words(l10n).answersSentWithConfirm)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func choice(_ item: ConfirmationNeedsYouItem) -> ReviewChoice {
        OwnerConfirmations.reviewChoice(item, in: choices)
    }

    private func isOther(_ item: ConfirmationNeedsYouItem) -> Bool {
        if case .other = choice(item) { return true }
        return false
    }

    private func otherWords(_ item: ConfirmationNeedsYouItem) -> Binding<String> {
        Binding(
            get: {
                if case .other(let words) = choice(item) { return words }
                return ""
            },
            set: { choices[item.key] = .other($0) })
    }

    private func row(selected: Bool, label: String, why: String?, recommended: Bool,
                     pick: @escaping () -> Void) -> some View {
        Button {
            PlatformHaptics.tap()
            pick()
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .font(.orbitMeta)
                    .foregroundStyle(selected ? Color.blue : Color.secondary)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(label).font(.orbitProse)
                        if recommended {
                            Text(l10n.t(OrbitL10n.Sessions.ownerRequestRecommended))
                                .font(.orbitLabel).foregroundStyle(Color.blue)
                        }
                    }
                    if let why {
                        Text(why).font(.orbitLabel).foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .frame(minHeight: ApprovalMetrics.rowMinHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : [.isButton])
    }
}

/// A question's evidence, folded under it (contract §7 Q2).
private struct ReviewEvidenceFold: View {
    @Environment(\.l10n) private var l10n
    let refs: [String]
    @State private var open = false

    var body: some View {
        if !refs.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                DisclosureToggle(open: open, label: l10n.t(OrbitL10n.Projects.taskEvidenceTitle)) { open.toggle() }
                if open {
                    ForEach(refs, id: \.self) { ref in
                        Text(ref)
                            .font(.orbitMonoFine).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        }
    }
}

/// A receipt's `Your answers` (contract §7 Q5): each question, then what was chosen or said — and,
/// for an answer an older app recorded, that the owner was never shown the question.
private struct OwnerAnswersView: View {
    @Environment(\.l10n) private var l10n
    let lines: [OwnerAnswerLine]

    var body: some View {
        if !lines.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text(OwnerConfirmations.Words(l10n).yourAnswers)
                    .font(.orbitLabel.bold()).foregroundStyle(.secondary)
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    VStack(alignment: .leading, spacing: 1) {
                        Text(line.text).font(.orbitSubtext)
                            .fixedSize(horizontal: false, vertical: true)
                        if line.notShown {
                            Text(OwnerConfirmations.Words(l10n).answerNotShown)
                                .font(.orbitLabel).foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

struct PlanCard: View {
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    let approval: PendingApproval

    private var plan: String { approval.shownInput?["plan"]?.stringValue ?? l10n.t(OrbitL10n.Sessions.approvalPlanReady) }

    var body: some View {
        ApprovalReviewLayout(title: l10n.t(OrbitL10n.Sessions.approvalPlanReview), symbol: "list.bullet.clipboard", tone: .purple,
                             summary: OwnerConfirmations.plainText(plan),
                             mac: MacCardFace(title: l10n.t(OrbitL10n.Sessions.approvalPlanConfirm))) {
            MarkdownView(source: plan).font(.orbitProse).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        } actions: {
            ApprovalActions {
                approveButton
                keepPlanningButton
            }
        }
    }

    // "Approve & run" over a bare "Approve": approving a plan doesn't just accept it, it leaves plan
    // mode and starts the work (web parity).
    private var approveButton: some View {
        Button { decide(console, approval, .allow) } label: {
            Text(l10n.t(OrbitL10n.Sessions.approvalPlanApprove)).approvalActionLabel()
        }
        .cardAction(.primary)
    }
    private var keepPlanningButton: some View {
        Button(role: .cancel) { decide(console, approval, .deny) } label: {
            Text(l10n.t(OrbitL10n.Sessions.approvalPlanKeep)).approvalActionLabel()
        }
        .cardAction(.secondary)
    }
}

// MARK: - the two cards a project's ruler is moved from

/// One question the server delivered into this conversation — about the project's acceptance
/// criteria, or about one revision of its tasks' completion evidence — dispatched by kind.
///
/// These wear the `ApprovalCard` shape — the same toned surface, the same header, the same
/// full-width actions — because they are answered the same way and by the same person, and a
/// second card language for "Orbit is asking you something" would be a second thing to learn. What
/// they are NOT is approvals: no `Approval` row exists behind them, nothing stops a turn waiting
/// for one, and the conversation goes on underneath them. That is why they are a row of their own
/// (`DeliveredDecisionCard`) anchored where they arrived, and why the amber bar at the top of this
/// console now points DOWN at them instead of leaving this session out.
///
/// Nothing here is composed from anything an agent said, and nothing is kept between renders except
/// the address: `console` re-derives the standing from the server's read on every body pass, which
/// is what makes the disabled state honest rather than a guess (OrbitKit `CriteriaDecision.swift`).
struct DeliveredDecisionCardView: View {
    let console: ConsoleModel
    let card: DeliveredDecisionCard

    var body: some View {
        Group {
            switch card.kind {
            case .criteriaDecision(let intentID):
                CriteriaDecisionCard(console: console, intentID: intentID)
            case .criteriaDecisionReceipt(let settled):
                CriteriaDecisionReceiptCard(settled: settled, reply: console.criteriaReplies[settled.intentId])
            case .acceptanceConfirmation:
                AcceptanceConfirmationCard(console: console)
            case .startProject(let itemID):
                StartProjectCardView(console: console, itemID: itemID)
            case .projectDone:
                ProjectDoneCardView(console: console)
            case .projectNotDone:
                ProjectNotDoneCardView(console: console)
            case .criteriaChange:
                CriteriaChangeCardView(console: console)
            case .acceptanceConfirmationReceipt(let confirmed):
                AcceptanceConfirmationReceiptCard(confirmed: confirmed)
            case .evidenceDecision(let taskID, let evidenceRevision):
                EvidenceDecisionCard(console: console, taskID: taskID,
                                     evidenceRevision: evidenceRevision)
            case .ownerConfirmation(let taskID, let requestID):
                OwnerConfirmationCardView(console: console, taskID: taskID, requestID: requestID)
            case .ownerDecisionReceipt(let taskID, let decisionID):
                OwnerDecisionReceiptView(console: console, taskID: taskID, decisionID: decisionID)
            case .evidenceDecisionReceipt(let decided):
                EvidenceDecisionReceiptCard(api: console.api, decided: decided)
            case .coordinatorQuestion(let itemID):
                CoordinatorQuestionCardView(console: console, itemID: itemID)
            case .coordinatorQuestionRecord(let record):
                // The read's newest copy of it, when it has one: a sheet opened on the copy this
                // console drew from its own press goes on to show the server's. The sheet of a card
                // a turn handing the answer over draws (`OwnerAnswerLineView`) folds the words that
                // turn told the coordinator at its foot.
                CoordinatorQuestionRecordView(record: console.questionRecord(record.itemId) ?? record,
                                              told: console.questionTold(record.itemId))
            case .escalatedItem(let itemID):
                OwnerItemCardView(console: console, itemID: itemID, isPause: false)
            case .fusePause(let itemID):
                OwnerItemCardView(console: console, itemID: itemID, isPause: true)
            case .promotionApproval(let promotionID):
                PromotionEventLine(console: console, promotionID: promotionID)
            case .landingCandidate(let projectID, let candidateID):
                InlineLandingCandidateCardView(
                    call: LandingCandidateCall(projectId: projectID, candidateId: candidateID,
                                               initialState: .awaitingOwner),
                    showsToolHeader: false, rowID: card.id)
            case .promotionReceipt(let promotion):
                PromotionReceiptLine(promotion: promotion)
            case .ownerRequest(let requestID):
                OwnerRequestView(requestID: requestID,
                                 onChat: { console.startOwnerRequestReply($0) })
            case .crossingBatch(let batchID):
                CrossingDecisionCard(console: console, batchID: batchID)
            case .scheduleCard, .scheduleRecord, .scheduleChangeOpening, .scheduleRunStrip, .scheduleRunReport:
                ScheduleConsoleCard(console: console, kind: card.kind)
            case .permissionModeLine(let line):
                PermissionModeLineView(line: line)
            }
        }
        .environment(\.approvalReviewTarget, .delivered(card))
        // A card re-derives itself when it comes into view, on top of the reads the console runs
        // when it loads and when the stream reconnects: the question this card is about can be
        // answered in a browser while a phone is asleep, and the phone has to find that out by
        // asking rather than by being told.
        .task {
            if case .permissionModeLine = card.kind { return }
            // Both reads, and each is a no-op where it does not apply: the project's questions
            // belong to a coordinator conversation, the confirmation to a task's run — and a
            // receipt of one of these cards is on screen in the same conversation as the card was.
            await console.refreshRulerQuestions()
            await console.refreshOwnerConfirmation()
        }
    }
}

/// A decision card this review answered, drawn as its record: the card as it was asked when the
/// press went in (`ConsoleModel.answeredDecisions`), read-only, with who answered and when where
/// its buttons were. The owner's boards of 2026-10-15, ④–⑧.
struct AnsweredDecisionView: View {
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    let answered: ConsoleModel.AnsweredDecision

    var body: some View {
        switch answered {
        case .evidence(let row, let at):
            ApprovalReviewLayout(title: EvidenceDecisions.Words(l10n).askHeading, symbol: "checkmark.seal.fill",
                                 tone: .blue, summary: row.title) {
                Text(l10n.t(OrbitL10n.Sessions.transcriptFromOrbit))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                EvidenceDecisionFacts(console: console, row: row)
            } actions: {
                EmptyView()
            }
            .environment(\.reviewRecord, ReviewRecord(
                title: l10n.t(OrbitL10n.Sessions.approvalDecisionRecorded),
                footer: ApprovalWords(l10n).evidenceRecord(revision: row.evidenceRevision, at: at)))

        case .criteria(let row, let answer, let resultingSeal, let at):
            CriteriaDecisionCard(console: console, intentID: row.intentId, asked: row)
                .environment(\.reviewRecord, ReviewRecord(
                    title: l10n.t(OrbitL10n.Sessions.approvalDecisionRecorded),
                    footer: ApprovalWords(l10n).criteriaRecord(approved: answer == .approve,
                                                           baseSeal: row.baselineSeal,
                                                           resultingSeal: resultingSeal, at: at)))

        case .ownerConfirmed(let view, let waiting, let at):
            OwnerConfirmedRecordView(view: view, waiting: waiting)
                .environment(\.reviewRecord, ReviewRecord(
                    title: l10n.t(OrbitL10n.Sessions.approvalConfirmedDone),
                    footer: ApprovalWords(l10n).ownerConfirmedRecord(at: at, reportedAt: waiting.report?.reportedAt)))

        case .acceptance(let standing, let criteria, let started, let at):
            let version = standing.currentVersion
            ApprovalReviewLayout(title: AcceptanceConfirmations.Words(l10n).title, symbol: "checkmark.seal.fill",
                                 tone: .blue, summary: l10n.t(OrbitL10n.Sessions.approvalCriteriaSummary,
                                             ["title": .text(console.projectTitle), "count": .number(criteria.count)])) {
                StartSectionHead(title: StartProject.doneWhenHead(criteria.count, l10n: l10n))
                ForEach(criteria) { item in
                    HStack(alignment: .top, spacing: 8) {
                        Text("\(item.ordinal)")
                            .font(.orbitMonoFine).foregroundStyle(.secondary)
                            .frame(minWidth: 14, alignment: .trailing)
                        Text(item.text).font(.orbitProse)
                        Spacer(minLength: 0)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } actions: {
                EmptyView()
            }
            .environment(\.reviewRecord, ReviewRecord(
                title: l10n.t(OrbitL10n.Sessions.approvalDecisionRecorded),
                footer: started
                    ? ApprovalWords(l10n).startedRecord(criteria: version.material.count, seal: version.digest, at: at)
                    : ApprovalWords(l10n).confirmedRecord(criteria: version.material.count, seal: version.digest,
                                              changes: nil, at: at)))

        case .criteriaChange(let standing, _, let changes, let at):
            CriteriaChangeCardView(console: console, asked: standing)
                .environment(\.reviewRecord, ReviewRecord(
                    title: l10n.t(OrbitL10n.Sessions.approvalDecisionRecorded),
                    footer: ApprovalWords(l10n).confirmedRecord(criteria: standing.currentVersion.material.count,
                                                    seal: standing.currentVersion.digest,
                                                    changes: changes, at: at)))

        case .started(let asked, let at):
            StartProjectCard(
                projectID: console.projectID ?? "",
                projectTitle: asked.projectTitle,
                askedAt: asked.askedAt,
                request: asked.request,
                criteria: asked.criteria,
                plan: asked.plan,
                escalationSeconds: asked.escalationSeconds,
                branches: asked.branches,
                lastMainBranch: asked.lastMainBranch,
                draft: asked.draft,
                standing: .live,
                onDraft: { _ in },
                onStart: {},
                onViewTasks: { _ = console.openCreatedTasks() },
                graph: asked.graph,
                recordSettings: console.acceptanceConfirmation?.confirmation?.startedWith)
                .environment(\.reviewRecord, ReviewRecord(
                    title: l10n.t(OrbitL10n.Sessions.approvalDecisionRecorded),
                    footer: ApprovalWords(l10n).startedRecord(criteria: asked.criteria.count,
                                                  seal: asked.request.criteriaDigest, at: at)))
        }
    }
}

/// A task confirmed done in this review, as its record: what was asked — the task, what counts as
/// done, what the agent said, its review — without what confirming would set off, which it now has.
private struct OwnerConfirmedRecordView: View {
    @Environment(\.l10n) private var l10n
    let view: OwnerConfirmationView?
    let waiting: OwnerConfirmationWaiting

    var body: some View {
        ApprovalReviewLayout(title: OwnerConfirmations.Words(l10n).heading, symbol: "checkmark.seal.fill", tone: .blue,
                             summary: view?.title ?? "") {
            Text(CriteriaDecisions.Words(l10n).provenanceLabel)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let view {
                VStack(alignment: .leading, spacing: 3) {
                    Text(view.title)
                        .font(.orbitProse.bold())
                        .frame(maxWidth: .infinity, alignment: .leading)
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(OwnerConfirmations.Words(l10n).yours).font(.orbitLabel)
                        Text(view.taskId).font(.orbitMonoFine)
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(.secondary)
                }
                OwnerConfirmationBoxes(acceptanceCriteria: view.acceptanceCriteria,
                                       report: waiting.report, foldsCriteria: true)
            }
            if let review = waiting.review {
                OwnerConfirmationReviewBarView(review: review, place: .receipt)
            }
        } actions: {
            EmptyView()
        }
    }
}

/// The held loosening proposal: what an agent asked for, and the two answers only the account
/// owner can give.
///
/// Orange, like the tool-approval card, because it is the same kind of moment — something wants
/// permission to change something — and the badge says which kind of permission. The provenance is
/// on the META line and not in the badge slot: `ApprovalHeader` gives the title `layoutPriority(1)`
/// and truncates the badge in the middle, so `FROM ORBIT` would render as `FR…IT`.
private struct CriteriaDecisionCard: View {
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    let intentID: String
    /// Set when this review answered it: the proposal as it was asked, drawn as its record.
    var asked: PendingCriteriaDecisionRow? = nil
    @State private var deciding = false
    @State private var proposalOpen = false
    @Environment(AppModel.self) private var app: AppModel?
    /// Settings › Translation: the proposed criteria flip back to the proposer's words.
    @State private var showOriginal = false
    private var owner: TranslationLanguage? { OwnerCardTranslations.ownerLanguage(app?.user) }

    private var standing: CriteriaDecisionStanding { console.criteriaStanding(intentID) }

    var body: some View {
        if let asked {
            // What it was while it waited — the badge, the seal it was composed against, "nothing
            // is on hold" — is over; what was proposed is the record.
            ApprovalReviewLayout(title: CriteriaDecisions.Words(l10n).title, symbol: "exclamationmark.triangle.fill",
                                 tone: .orange, summary: CriteriaDecisions.changeSummary(asked.diff, l10n: l10n)) {
                Text(l10n.t(OrbitL10n.Projects.criteriaDecisionMetaMark, [
                    "label": .text(CriteriaDecisions.Words(l10n).provenanceLabel),
                    "note": .text(CriteriaDecisions.Words(l10n).provenanceNote)]))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                proposal(asked)
            } actions: {
                EmptyView()
            }
        } else {
            live
        }
    }

    @ViewBuilder private var live: some View {
        let standing = self.standing
        ApprovalReviewLayout(title: CriteriaDecisions.Words(l10n).title, symbol: "exclamationmark.triangle.fill", tone: .orange,
                             summary: standing.row.map { CriteriaDecisions.changeSummary($0.diff, l10n: l10n) } ?? CriteriaDecisions.heading(standing, l10n: l10n),
                             dimmed: CriteriaDecisions.isDimmed(standing),
                             badge: CriteriaDecisions.badge(standing, l10n: l10n),
                             mac: MacCardFace(title: CriteriaDecisions.heading(standing, l10n: l10n), tone: .warning,
                                              chip: .orbit(l10n))) {
            // The browser's longer heading, kept for the states where it is the VERDICT rather than
            // a restatement: on a live card the title already asked the question, and saying it
            // twice is how a card teaches its reader to skip the top of it.
            if !standing.answerable {
                SaidInMacHead {
                    Text(CriteriaDecisions.heading(standing, l10n: l10n))
                        .font(.orbitProse)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            // The mark, and which ruler this was drafted against — the one line that says this card
            // is the server's rather than the conversation's.
            Text(CriteriaDecisions.meta(standing, l10n: l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)

            if let row = standing.row {
                // Drawn translated; an answer still names the proposal by its own digest.
                proposal(row.shown(owner: owner, showOriginal: showOriginal))
                TranslationFootView(parts: row.translationFoot(owner: owner, showOriginal: showOriginal)) { _ in
                    showOriginal.toggle()
                }
                Text(CriteriaDecisions.Words(l10n).nothingIsOnHold)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else if case .unread = standing.state {
                // Nothing: the explanation below is the whole of what can be said.
                EmptyView()
            } else {
                // Deliberately blank of content. A settled or displaced proposal is not published
                // any more, and this card kept no copy — that is the property being bought.
                Text(CriteriaDecisions.Words(l10n).goneBody)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            // Above the dead buttons, so it reads as the reason they are dead.
            if let stale = CriteriaDecisions.staleExplanation(standing, l10n: l10n) {
                Text(stale)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.orange.opacity(0.10),
                                in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
            }

        } actions: {
            ApprovalActions {
                approveButton(standing)
                refuseButton(standing)
            }
        }
    }

    /// What the proposal would CHANGE — and, in one line, how much of the ruler it leaves alone.
    ///
    /// A criteria edit restates the whole collection, so a proposal that reworded three criteria out
    /// of eight arrives stating all eight. This card used to lay out all eight; the three that moved
    /// were buried in the other five. So the rows are the diff the server derived, and the untouched
    /// ones are folded away behind their count — folded rather than hidden, because "three reworded"
    /// and "the whole set replaced with three" are the same three rows until a reader is told how
    /// many did not move.
    private func proposal(_ row: PendingCriteriaDecisionRow) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            // The legend rides on the summary's line rather than taking one of its own: on a card
            // whose whole problem is height, a row spent saying what a strikethrough means is a row
            // not spent on the criteria — and this is the line a reader is already on when they
            // meet the first mark.
            (Text(CriteriaDecisions.changeSummary(row.diff, l10n: l10n)).bold()
                + Text(CriteriaDecisions.hasRewrite(row.diff)
                       ? "  \(CriteriaDecisions.Words(l10n).inlineDiffLegend)" : ""))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            ForEach(CriteriaDecisions.changeRows(row, l10n: l10n)) { change in
                changeRow(change)
            }
            // The reason the proposer gave, when the edit carried one — quoted, never summarised.
            ForEach(Array(reasons(row).enumerated()), id: \.offset) { _, reason in
                Text("“\(reason)”")
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.primary.opacity(0.05),
                                in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
            }
            unchanged(row)
        }
    }

    /// One criterion the proposal moves: what it would say — with, for a rewrite, the words it
    /// drops struck through IN PLACE inside the sentence they were dropped from — and what it is
    /// called. One paragraph and not two: laid out as the proposal's words followed by the
    /// record's, three rewrites of long Chinese criteria did not fit the card at all.
    private func changeRow(_ change: CriteriaDecisions.ChangeRow) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            (Text("\(change.ordinal). ").foregroundStyle(.secondary) + rewritten(change.words))
                .font(.orbitProse)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(change.badge)
                .font(.orbitLabel).foregroundStyle(.orange)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let method = change.method {
                (Text("\(CriteriaDecisions.Words(l10n).methodLabel): ") + rewritten(method))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    /// The server's cut as one run of text: what stayed, what goes struck through, what arrives
    /// underlined.
    ///
    /// Colour is never the only carrier — the strikethrough and the underline are the marks, and
    /// they survive a monochrome screen, Increase Contrast, and colour-blind vision, which a red
    /// and a green would not.
    private func rewritten(_ runs: [CriterionSegment]) -> Text {
        runs.reduce(Text("")) { line, run in
            switch run.side {
            case .kept:
                return line + Text(run.text)
            case .removed:
                return line + Text(run.text).strikethrough().foregroundStyle(.secondary)
            case .added:
                return line + Text(run.text).underline()
            }
        }
    }

    /// The criteria this proposal leaves word for word alone: their count always on screen, their
    /// words one tap away. Nothing at all when it leaves none alone — a card that said "0 criteria
    /// are unchanged" would be noise on the one card where the reader most needs the rows.
    @ViewBuilder
    private func unchanged(_ row: PendingCriteriaDecisionRow) -> some View {
        let rows = CriteriaDecisions.unchangedRows(row)
        if !rows.isEmpty {
            DisclosureToggle(open: proposalOpen,
                             label: CriteriaDecisions.unchangedLine(rows.count, l10n: l10n)) {
                proposalOpen.toggle()
            }
            if proposalOpen {
                ForEach(Array(rows.enumerated()), id: \.offset) { _, line in
                    Text(line)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    /// The reasons carried by the proposed criteria, in their order. Hoisted out of the view so the
    /// chain is type-checked once rather than inside a `ForEach`.
    private func reasons(_ row: PendingCriteriaDecisionRow) -> [String] {
        row.proposed.compactMap { nonEmpty($0.completionCriterionOverrideReason) }
    }

    /// The one rule both clients are under: an action that cannot succeed is disabled rather than
    /// lit and refused.
    private func approveButton(_ standing: CriteriaDecisionStanding) -> some View {
        Button { decide(standing, .approve) } label: {
            Text(CriteriaDecisions.Words(l10n).approveLabel).approvalActionLabel()
        }
        .cardAction(.primary)
        .disabled(deciding || !standing.answerable)
    }

    private func refuseButton(_ standing: CriteriaDecisionStanding) -> some View {
        Button { decide(standing, .reject) } label: {
            Text(CriteriaDecisions.Words(l10n).refuseLabel).approvalActionLabel()
        }
        .cardAction(.secondary)
        .disabled(deciding || !standing.answerable)
    }

    private func decide(_ standing: CriteriaDecisionStanding, _ answer: CriteriaDecisionAnswer) {
        guard let row = standing.row, standing.answerable, !deciding else { return }
        PlatformHaptics.tap()
        deciding = true
        Task {
            await console.decideCriteria(row, answer)
            deciding = false
        }
    }
}

/// The record of an answer to a held proposal, where the decision was made.
///
/// Orange like the question it answers — web's `.criteria-decision`, frame and head in the warning
/// tone, because what was answered is a ruler getting looser (decision D1 A) — with the verdict and
/// its check mark green, and no actions. It is drawn from the committed answer the read publishes
/// rather than kept by the window that pressed the button, so it is here after a relaunch, on a
/// device that never saw the card, and it says what the browser's receipt says, word for word
/// (`CriteriaDecisions.recordedHeading` / `receiptLine`). Under the line, folded, what the answer
/// was about: web's "What this approved · …" (`CriteriaDecisions.settledFold`).
private struct CriteriaDecisionReceiptCard: View {
    @Environment(\.l10n) private var l10n
    let settled: SettledCriteriaDecision
    /// Where the answer went, which only the window that pressed the button learns.
    var reply: CriteriaDecisionReply? = nil
    @State private var foldOpen = false
    @State private var unchangedOpen = false

    private static func color(_ tone: CriteriaDecisions.ReceiptTone) -> Color {
        switch tone {
        case .warning: return .orange
        case .success: return .green
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
            ApprovalHeader(symbol: "checkmark.circle.fill",
                           title: CriteriaDecisions.Words(l10n).recordedHeading,
                           tone: Self.color(CriteriaDecisions.receiptTone))
            verdict
                .frame(maxWidth: .infinity, alignment: .leading)
            if let fold = CriteriaDecisions.settledFold(settled, l10n: l10n) {
                foldView(fold)
            }
            // Who is speaking, on the line that is standing in for the card's meta row: the browser
            // puts the same mark on its receipt, and a record of a decision the owner made is no
            // more the agent's writing than the question was.
            SaidInMacHead {
                Text(CriteriaDecisions.Words(l10n).provenanceLabel)
                    .font(.orbitMonoFine).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .approvalChrome(Self.color(CriteriaDecisions.receiptTone),
                        mac: MacCardFace(title: CriteriaDecisions.Words(l10n).recordedHeading, tone: .warning,
                                         chip: .orbit(l10n), hasActions: false))
    }

    private var verdict: Text {
        let line = Text(CriteriaDecisions.receiptLine(settled, l10n: l10n))
            .font(.orbitProse.weight(.semibold))
            .foregroundStyle(Self.color(CriteriaDecisions.receiptVerdictTone))
        #if os(macOS)
        guard let reply, let told = CriteriaDecisions.replyClause(reply, l10n: l10n) else { return line }
        return line + Text(" · ") + Text(told.lead).bold() + Text(told.rest)
        #else
        return line
        #endif
    }

    /// Closed by default, like the Project started card's "What the coordinator was told": the
    /// receipt's job is to say the decision was recorded; what it was about is asked second.
    private func foldView(_ fold: CriteriaDecisions.SettledFold) -> some View {
        DisclosureGroup(isExpanded: $foldOpen) {
            VStack(alignment: .leading, spacing: 6) {
                if let legend = fold.legend {
                    Text(legend)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                ForEach(fold.rows) { row in
                    rowView(row)
                }
                if let line = fold.unchangedLine {
                    DisclosureToggle(open: unchangedOpen, label: line) {
                        unchangedOpen.toggle()
                    }
                    if unchangedOpen {
                        ForEach(fold.unchanged) { row in
                            Text("\(row.ordinal.map { "\($0). " } ?? "")\(row.text)")
                                .font(.orbitLabel).foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
                if let note = fold.note {
                    Text(note)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(.top, 4)
        } label: {
            Text(fold.summary)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
        }
    }

    /// One moved criterion, as the live card draws its rows: the server's ordinal (none on a
    /// dropped one), the words — a stored rewrite struck through and underlined in place — and the
    /// badge in the warning tone.
    private func rowView(_ row: CriteriaDecisions.SettledFold.Row) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            (Text(row.ordinal.map { "\($0). " } ?? "• ").foregroundStyle(.secondary)
                + rewritten(row.words))
                .font(.orbitProse)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(row.badge)
                .font(.orbitLabel).foregroundStyle(.orange)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let method = row.method {
                (Text("\(CriteriaDecisions.Words(l10n).methodLabel): ") + rewritten(method))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func rewritten(_ runs: [CriterionSegment]) -> Text {
        runs.reduce(Text("")) { line, run in
            switch run.side {
            case .kept: return line + Text(run.text)
            case .removed: return line + Text(run.text).strikethrough().foregroundStyle(.secondary)
            case .added: return line + Text(run.text).underline()
            }
        }
    }
}

/// The record of an answer to one revision of a task's evidence, where the decision was made.
///
/// Blue like the card it replaces — same question, answered — with no actions, and a green tick in
/// the header: it says which way it went, with which revision, and when, and the send-back's reason
/// under it when there was one. Drawn from the answer the read publishes (`decided`), not from the
/// window that pressed, so it is here after the console is opened again; the words are the
/// browser's, held by `EvidenceDecisionCopyParityTests`.
private struct EvidenceDecisionReceiptCard: View {
    @Environment(\.l10n) private var l10n
    let api: APIClient
    let decided: RecordedEvidenceDecision
    @Environment(\.openEvidenceFiles) private var openFiles
    /// Whether the note is showing. Folded: a record is three lines, and its note can be thirty
    /// (the owner's call, 2026-11-13).
    @State private var noteOpen = false

    var body: some View {
        #if os(macOS)
        MacEvidenceReceipt(api: api, decided: decided)
        #else
        phone
        #endif
    }

    private var phone: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.orbitMeta)
                    .foregroundStyle(Color.blue)
                    .frame(width: 22, height: 22)
                    .background(Color.blue.opacity(0.16), in: RoundedRectangle(cornerRadius: 6))
                Text(decided.recordedByAgent ? EvidenceDecisions.Words(l10n).agentRecordedHeading
                                             : EvidenceDecisions.Words(l10n).recordedHeading)
                    .font(.orbitLabel.weight(.semibold))
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            Text(decided.title)
                .font(.orbitLabel)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(EvidenceDecisions.receiptLine(decided, l10n: l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let note = decided.note, !note.isEmpty {
                // Not `DisclosureToggle`: its 44pt row left the folded record with a blank band
                // under the words, and the record is meant to be three lines.
                Button {
                    PlatformHaptics.tap()
                    noteOpen.toggle()
                } label: {
                    HStack(spacing: 4) {
                        Text(EvidenceDecisions.noteToggle(decided, open: noteOpen, l10n: l10n))
                        Image(systemName: noteOpen ? "chevron.up" : "chevron.down").font(.orbitMeta)
                    }
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if noteOpen {
                    Text(EvidenceDecisions.noteLine(decided, note: note, l10n: l10n))
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            // The one way to an older version's files, and so to where they are seen to expire: the latest
            // version's do not (§2.8), and only the latest is ever a card. Read when it is pressed, not here.
            if decided.citesFiles == true { filesEntry }
        }
        .approvalChrome(.blue)
    }

    private var filesEntry: some View {
        Button {
            PlatformHaptics.tap()
            openFiles(EvidenceFilesTarget(taskID: decided.taskId, revision: decided.evidenceRevision, citations: []))
        } label: {
            HStack(spacing: 6) {
                Text(EvidenceFiles.Words(l10n).title).font(.orbitLabel).foregroundStyle(Color.accentColor)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.orbitMeta).foregroundStyle(.secondary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// The settlement gate: whether this set of criteria, together, is what "done" means here — asked
/// at the moment the answer is still cheap, which is before the project is started rather than
/// after every criterion has been met by its work.
///
/// Blue and question-shaped — the same shape as `A question for you` and `Review this plan`, and
/// with no badge — because that is what it is: a question about meaning, which no machine answers.
///
/// TWO ACTIONS, AND THE READING TOGGLE IS NEITHER OF THEM
/// -----------------------------------------------------
/// Start, and talk about it first. Both go in the same action row every other card uses, at its
/// own sizes, and neither carries a subtitle. The criteria are on the card already, so opening
/// them whole is a reading control and sits with the text it unfolds rather than in that row; it
/// writes nothing and is never disabled, as on the browser's card.
private struct AcceptanceConfirmationCard: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.dismissApprovalReview) private var dismissReview
    let console: ConsoleModel
    @State private var confirming = false
    @State private var criteriaOpen = false

    private var standing: StandardSetConfirmationStanding? { console.acceptanceConfirmation }

    var body: some View {
        let standing = self.standing
        ApprovalReviewLayout(title: AcceptanceConfirmations.Words(l10n).title, symbol: "checkmark.seal.fill", tone: .blue,
                             summary: l10n.t(OrbitL10n.Sessions.approvalCriteriaSummary,
                                             ["title": .text(console.projectTitle), "count": .number(items.count)]),
                             dimmed: AcceptanceConfirmations.isDimmed(standing),
                             mac: MacCardFace(chip: .orbit(l10n))) {
            Text(AcceptanceConfirmations.meta(standing, started: console.projectStarted,
                                              projectTitle: console.projectTitle, l10n: l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)

            if let stale = AcceptanceConfirmations.staleExplanation(standing, l10n: l10n) {
                Text(stale)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.blue.opacity(0.08),
                                in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
            }
            criteria
            // Told in the project's own tense: a project already handing work out is being
            // re-confirmed, not started (`AcceptanceConfirmations.startExplanation`).
            Text(AcceptanceConfirmations.startExplanation(count: items.count, standing: standing,
                                                          started: console.projectStarted, l10n: l10n))
                .font(.orbitProse)
                .frame(maxWidth: .infinity, alignment: .leading)

            // Two stacked actions, at the system's default height. `.controlSize(.large)`'s 50pt
            // bars were turned down on 2026-08-14 for reading as bulky three deep; there are two
            // here now, which is what that note was asking for.
        } actions: {
            ApprovalActions {
                startButton(standing)
                chatButton(standing)
            }
        }
    }

    private var items: [ProjectCriteriaDocument.Item] {
        console.projectCriteria.sorted { $0.ordinal < $1.ordinal }
    }

    /// The set itself, open. Load-bearing rather than decorative: a folded list is an invitation to
    /// sign what was never opened, and the version digest proves only WHICH wording was signed. The
    /// web card is under the project page's own criteria list, which is where its reader reads
    /// them; a phone has to carry them. Each condition is clamped to two lines so N of them stay
    /// one card; the toggle under them takes the clamp off.
    @ViewBuilder private var criteria: some View {
        if !items.isEmpty {
            ForEach(items) { item in
                HStack(alignment: .top, spacing: 8) {
                    Text("\(item.ordinal)")
                        .font(.orbitMonoFine).foregroundStyle(.secondary)
                        .frame(minWidth: 14, alignment: .trailing)
                    Text(item.text).font(.orbitProse).lineLimit(criteriaOpen ? nil : 2)
                    Spacer(minLength: 0)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            // A reading control, not a decision: it writes nothing, is never disabled, and stays
            // out of the action row so the card has the two answers the browser's has.
            Button {
                PlatformHaptics.tap()
                criteriaOpen.toggle()
            } label: {
                Text(criteriaOpen ? AcceptanceConfirmations.Words(l10n).showLessLabel
                                  : AcceptanceConfirmations.readLabel(count: items.count, l10n: l10n))
                    .font(.orbitLabel)
                    .foregroundStyle(Color.blue)
            }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// One press: it records the confirmation AND starts the project, because saying what would
    /// settle a project is what authorises work on it. The word on it follows the project: a project
    /// that is already handing work out is being re-confirmed, and `Start the project` would name an
    /// act that is not available to it (`AcceptanceConfirmations.actionLabel`).
    private func startButton(_ standing: StandardSetConfirmationStanding?) -> some View {
        Button {
            guard AcceptanceConfirmations.answerable(standing), !confirming else { return }
            PlatformHaptics.tap()
            confirming = true
            Task {
                await console.confirmStandardSet()
                confirming = false
            }
        } label: {
            Text(AcceptanceConfirmations.actionLabel(started: console.projectStarted, l10n: l10n))
                .approvalActionLabel()
        }
        .cardAction(.primary)
        .disabled(confirming || !AcceptanceConfirmations.answerable(standing))
    }

    /// Say what should change first. The same control, and the same word for it, as the other three
    /// cards that hand a reply to the composer (`Approvals.chatAction`): the card stays and `Start
    /// the project` stays live. Dead only where there is no version to talk about — a standing that
    /// could not be read names none.
    private func chatButton(_ standing: StandardSetConfirmationStanding?) -> some View {
        Button {
            guard let standing else { return }
            PlatformHaptics.tap()
            dismissReview()
            console.startPlanChangeReply(standing)
        } label: {
            Text(l10n.t(OrbitL10n.Sessions.ownerRequestChat)).approvalActionLabel()
        }
        .cardAction(.secondary)
        .disabled(standing == nil)
    }
}

// MARK: - the record a confirmation leaves

/// The record of a confirmation of a project's standard set, where it was made.
///
/// The fourth receipt, beside `CriteriaDecisionReceiptCard` and `EvidenceDecisionReceiptCard` above
/// it and `OwnerDecisionReceiptView` below, and for their reason: a question leaves the conversation
/// when it is answered, so a record kept by the window that pressed it is a record the next open
/// takes away. Drawn from the door's own read (`AcceptanceConfirmations.receipt`), it names what was
/// signed — the count, and what it changed — by whom, and when.
///
/// WHAT THE CONFIRMATION WAS ABOUT rides in a fold under the record, closed by default
/// (docs/mocks/acceptance-receipt-fold): pressing the button used to be the moment the criteria
/// became unreadable — the card had them, and the receipt that replaced it had a count and a seal
/// (the account owner, 2026-11-19). Opened, it shows what changed in the change card's own rows,
/// the confirmed set in the words that were confirmed, a note when some of it has moved or its
/// words were never kept, and the seal the press locked.
///
/// Blue, like the card it replaces — the same question, answered — with a green tick and no actions,
/// and the provenance mark the other receipts carry: a record of a decision the owner made is no
/// more the agent's writing than the question was. The fold's toggle is a reading control, not an
/// action: it writes nothing and is never disabled, as on the web receipt.
private struct AcceptanceConfirmationReceiptCard: View {
    @Environment(\.l10n) private var l10n
    let confirmed: RecordedStandardSetConfirmation

    var body: some View {
        VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
            ApprovalHeader(symbol: "checkmark.circle.fill",
                           title: AcceptanceConfirmations.Words(l10n).receiptHeading,
                           tone: .blue)
            // A start says it started the project; any other confirmation says it confirmed the
            // criteria (`AcceptanceConfirmations.receiptLine`, off the record's own `startedWith`).
            Text(AcceptanceConfirmations.receiptLine(confirmed, l10n: l10n))
                .font(.orbitProse)
                .frame(maxWidth: .infinity, alignment: .leading)
            // …and a start's record says what the project was started WITH: the settings the owner
            // pressed, as the start recorded them, the ones changed from the coordinator's
            // suggestion in bold. Off the record, not off today's settings.
            if let started = confirmed.startedWith {
                RunSettingsSummaryText(settings: started.settings,
                                       differs: started.differsFromRequest)
                    .font(.orbitLabel).foregroundStyle(.secondary)
            }
            Text(AcceptanceConfirmations.receiptStamp(
                    OwnerConfirmations.receiptTime(confirmed.confirmedAt), l10n: l10n))
                .font(.orbitMonoFine).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            AcceptanceReceiptFold(confirmed: confirmed)
            SaidInMacHead {
                Text(CriteriaDecisions.Words(l10n).provenanceLabel)
                    .font(.orbitMonoFine).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .approvalChrome(.blue, mac: MacCardFace(title: AcceptanceConfirmations.Words(l10n).receiptHeading,
                                                chip: .orbit(l10n), hasActions: false))
    }
}

/// WHAT THE CONFIRMATION WAS ABOUT, folded under its record (docs/mocks/acceptance-receipt-fold).
/// Closed by default — the record's job is to say the answer was recorded, and what it was about
/// is the question a reader asks second. Nothing is drawn for a record that keeps no criteria: a
/// server older than the wording has nothing to fold out.
///
/// In order, as on the web receipt (`AcceptanceReceiptFold`): what this confirmation changed, in
/// the change card's own rows; the set, numbered, in the words that were confirmed, with a tag on
/// what has moved since; a note when some of it has moved or its words were never kept; and the
/// seal.
struct AcceptanceReceiptFold: View {
    @Environment(\.l10n) private var l10n
    let confirmed: RecordedStandardSetConfirmation
    @State private var open = false

    private var criteria: [ConfirmedCriterionReading] { confirmed.criteria }
    /// The keys this confirmation added, for the `new` tag after a criterion's words.
    private var added: Set<String> { Set((confirmed.changes?.added ?? []).map(\.key)) }
    /// The disclosure mark web's `<summary>` leads with.
    private var caret: String {
        #if os(macOS)
        open ? "▾ " : "▸ "
        #else
        ""
        #endif
    }

    var body: some View {
        if !criteria.isEmpty {
            // The same kind of reading control as the question card's "Read all N in full":
            // brand-coloured text, not an action button, and never disabled.
            Button {
                PlatformHaptics.tap()
                open.toggle()
            } label: {
                Text(caret + (open ? AcceptanceConfirmations.Words(l10n).receiptCloseLabel
                                   : AcceptanceConfirmations.receiptOpenLabel(
                                        count: confirmed.criteriaMaterial.count, l10n: l10n)))
                    .font(.orbitLabel)
                    .foregroundStyle(Color.blue)
            }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity, alignment: .leading)

            if open {
                changesPanel
                ForEach(criteria) { item in
                    criterionRow(item)
                }
                if let note = AcceptanceConfirmations.receiptNote(confirmed, l10n: l10n) {
                    Text(note)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                Text(AcceptanceConfirmations.receiptSeal(confirmed, l10n: l10n))
                    .font(.orbitMonoFine).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    /// What this confirmation changed since the one before it — the SAME rows the "Confirm the new
    /// criteria?" card draws, so the question and its record read the same. Only when the record
    /// kept the changes and any criterion was added, made stricter or changed.
    @ViewBuilder private var changesPanel: some View {
        if let changes = confirmed.changes {
            let rows = CriteriaChanges.rows(changes)
            if !rows.isEmpty {
                StartPanel {
                    ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                        if index > 0 { Divider() }
                        CriteriaChangeRowView(row: row)
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel(CriteriaChanges.whatChanged)
            }
        }
    }

    /// One confirmed criterion: its number in the set that was confirmed (left off once it has
    /// none), its words — or, for a record older than keeping them about a criterion that changed
    /// since, that they are not on record — and a tag when it was new here or has moved since.
    private func criterionRow(_ item: ConfirmedCriterionReading) -> some View {
        HStack(alignment: .top, spacing: 8) {
            if let ordinal = item.ordinal {
                Text("\(ordinal)")
                    .font(.orbitMonoFine).foregroundStyle(.secondary)
                    .frame(minWidth: 14, alignment: .trailing)
            }
            if let text = item.text {
                Text(text).font(.orbitProse)
            } else {
                Text(AcceptanceConfirmations.Words(l10n).receiptWordsGone)
                    .font(.orbitProse).italic().foregroundStyle(.secondary)
            }
            if added.contains(item.key) {
                tag(AcceptanceConfirmations.Words(l10n).receiptTagNew, tone: .green)
            }
            if item.since == .edited {
                tag(AcceptanceConfirmations.Words(l10n).receiptTagEdited, tone: .orange)
            }
            if item.since == .removed {
                tag(AcceptanceConfirmations.Words(l10n).receiptTagRemoved, tone: .orange)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// A small tag after a criterion's words: success for `new`, warning for what moved since.
    private func tag(_ text: String, tone: Color) -> some View {
        Text(text)
            .font(.orbitMonoFine)
            .foregroundStyle(tone)
            .padding(.horizontal, 5).padding(.vertical, 2)
            .background(tone.opacity(0.14), in: Capsule())
    }
}

// MARK: - the start card, and the card that asks again once the criteria move

/// "Start this project?" in a coordinator conversation — the one card on which the account owner
/// starts a project: the criteria it will be judged by, the plan its coordinator filed, and how it
/// runs, pressed once.
///
/// ASKED, NEVER INFERRED. It is delivered once the coordinator has asked to start
/// (`project_request_start`) and the plan passed Orbit's ready check — the open `START_REQUEST`
/// (`StartProject.live`) — and never because the project holds a task. The card keeps the address of
/// the request it was drawn for and nothing else: the settings the owner edits live on the console
/// (`startDraft(for:)`), so a row the List recycles comes back with them, and everything else is
/// re-derived from the reads on every render. A request that stops standing leaves the card on
/// screen, dimmed, with Start dead and the reason above it (`StartProject.Standing`).
///
/// What it draws is `StartProjectCard` below, which the project page's own "Start…" opens too.
private struct StartProjectCardView: View {
    let console: ConsoleModel
    let itemID: String
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app: AppModel?
    /// Settings › Translation: the coordinator's why flips back to its own words.
    @State private var showOriginal = false

    var body: some View {
        let standing = console.startStanding(itemID)
        let owner = OwnerCardTranslations.ownerLanguage(app?.user)
        if let row = console.startRequestRow, row.itemId == itemID,
           let request = row.startRequest {
            StartProjectCard(
                projectID: console.projectID ?? "",
                projectTitle: console.projectTitle,
                askedAt: row.waitingSince,
                // Only `why` is translated; the digests a press sends are the request's own.
                request: row.shownStartRequest(owner: owner, showOriginal: showOriginal) ?? request,
                criteria: console.projectCriteria.sorted { $0.ordinal < $1.ordinal },
                plan: StartProject.planView(graph: console.projectGraph,
                                            fallbackCount: console.projectTaskCount),
                escalationSeconds: console.projectEscalationSeconds,
                branches: console.startIntegration?.branches,
                lastMainBranch: console.startIntegration?.lastMainBranch,
                draft: console.startDraft(for: row),
                standing: standing,
                onDraft: { console.setStartDraft($0, for: itemID) },
                onStart: { await console.startProject(itemID: itemID) },
                // The tasks the plan names, in the list this conversation's agent created them in
                // — the same list the tray below the transcript opens.
                onViewTasks: { _ = console.openCreatedTasks() },
                // Say what should change before it starts: the same control, and the same word for
                // it, as the other cards that hand a reply to the composer. The card stays, and
                // Start stays live.
                onChatAbout: {
                    console.startPlanChangeReply(criteriaDigest: request.criteriaDigest, question: .start)
                },
                graph: console.projectGraph,
                translationFoot: row.translationFoot(owner: owner, showOriginal: showOriginal),
                onFlipTranslation: { showOriginal.toggle() })
        } else {
            VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                ApprovalHeader(symbol: "play.fill", title: StartProject.Words(l10n).title, tone: .blue)
                // Nothing left to draw from: the request this card was drawn for is not the one the
                // console holds. Said, rather than drawn blank.
                Text(StartProject.Words(l10n).requestGone)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .approvalChrome(.blue, dimmed: !StartProject.isOpen(standing))
        }
    }
}

/// "Is this project done?" in a coordinator conversation — the card on which the account owner
/// records the project done, once its coordinator asked (`project_request_done`) or its row says
/// Record as done… — and, once it is recorded, that card's receipt, in place.
///
/// Everything is re-derived from the console's reads on every render: the request the card answers
/// is the one standing now (`ProjectDone.live`), so a request the coordinator filed again is this
/// card with the new request in it. What it draws is `ProjectDoneCard`, which the project page's
/// own Review and Record as done… open too.
///
/// In the conversation the question is a small preview — its heading, the project and its tally —
/// and a press opens the whole card in the review sheet, its answers pinned at the sheet's foot
/// (the owner, 2026-11-17: six criteria drawn whole took screens of the transcript). The receipt
/// is short and stays whole where it arrived: it is the answer left in the conversation.
private struct ProjectDoneCardView: View {
    let console: ConsoleModel
    @Environment(AppModel.self) private var model
    /// Settings › Translation: the project's title and criteria, and the coordinator's judgment and
    /// gaps, flip back to the words they were written in.
    @State private var showOriginal = false
    @Environment(\.opensPagesOverConsole) private var overConsole
    @State private var doneCheck: ProjectDoneCheck?
    @State private var checkError: String?

    /// Open, Change, Move to a follow-up… and Confirm…, at this conversation's doors; a write reads
    /// the check again, so the card says where things stand after it.
    private var followUps: ProjectDoneFollowUpActions {
        ProjectDoneFollowUpActions(
            openTask: { model.openFromConversation(.task($0), overConsole: overConsole) },
            move: { key, body in
                let refused = await console.moveCriterion(key, body)
                await rereadCheck()
                return refused
            },
            openProjects: { await console.openProjectsForMove() },
            confirm: { id, body in
                let refused = await console.confirmCriterion(id, body)
                await rereadCheck()
                return refused
            },
            upload: { data, name, mime in try await console.uploadConfirmationShot(data, filename: name, mimeType: mime) })
    }

    private func rereadCheck() async {
        do { doneCheck = try await console.readProjectDoneCheck(); checkError = nil }
        catch { checkError = APIClient.failureReason(error) }
    }

    var body: some View {
        if let subject = console.projectDone {
            let row = console.doneRequestRow
            let escalated = row == nil && (console.openItems?.recordAsDone != nil || console.sessionWaitingKind == .recordAsDone)
            let owner = OwnerCardTranslations.ownerLanguage(model.user)
            ProjectDoneCard(
                // Drawn translated; Record as done sends the console's own request, as written.
                subject: subject.shown(owner: owner, showOriginal: showOriginal),
                request: row?.shownDoneRequest(owner: owner, showOriginal: showOriginal),
                askedAt: row?.waitingSince,
                confirmedAt: console.acceptanceConfirmation?.confirmation?.confirmedAt,
                openItems: ProjectDone.openItemsCount(console.openItems),
                running: ProjectDone.runningCount(subject),
                record: console.doneRecord,
                sealRead: row?.doneRequest != nil
                    || (console.acceptanceConfirmation?.currentVersion.digest != nil && doneCheck != nil),
                error: checkError,
                doneCheck: doneCheck,
                onRecord: { await console.recordProjectDone() },
                onNotYet: (row != nil || escalated) ? { await console.declineDoneRequest(note: $0) } : nil,
                onAskCoordinatorToLand: { await console.declineDoneRequest(note: "") },
                escalated: escalated,
                onReopen: { await console.reopenProject() },
                followUps: followUps,
                translationFoot: OwnerCardTranslations.doneCardFoot(subject: subject, request: row, owner: owner,
                                                                    showOriginal: showOriginal),
                onFlipTranslation: { showOriginal.toggle() },
                notYetRefused: console.doneDeclineRefusedUntranslated,
                onNotYetAsWritten: (row != nil || escalated) ? { await console.declineDoneRequest(note: $0, sendAsWritten: true) } : nil)
                .task(id: row?.itemId) {
                    guard row == nil else { return }
                    await rereadCheck()
                }
        }
    }
}

/// "Why is this project not done?" in a coordinator conversation: the criteria the projection is
/// waiting on, grouped by what they need — and, while the work has nobody on it, the one press that
/// hands the card's facts to the coordinator this conversation is with.
private struct ProjectNotDoneCardView: View {
    let console: ConsoleModel
    @Environment(AppModel.self) private var model

    var body: some View {
        if let subject = console.projectDone {
            ProjectNotDoneCard(
                subject: subject,
                owner: OwnerCardTranslations.ownerLanguage(model.user),
                withCoordinator: console.openItems?.withCoordinator.count ?? 0,
                askedAt: nil,
                onAskCoordinator: { Task { await console.askCoordinatorAboutDone() } })
        }
    }
}

/// The start card itself, drawn from what it is given: the conversation's card above, and the
/// project page's own "Start…" (`ProjectsView`), which opens this same card over the page for a
/// project nobody has asked about — web's `StartProjectCard`, shared the same way by
/// `SessionStartProjectCard` and `OwnerStartProjectCard`.
///
/// It answers three questions, in order (mocks: docs/mocks/start-card-redesign, v2): what done is —
/// the criteria a press confirms, open; how much is delegated and what still comes to the owner —
/// Automatic, on by default, with the list of what it leaves the owner under it; and the plan, by
/// level. Start sits in the review's bottom bar with the line saying what pressing it does. The ready
/// check's warnings are the coordinator's and are not drawn (the owner, 2026-10-07).
///
/// A card no coordinator asked for (`askedAt` nil) carries the default rule's settings rather than a
/// suggestion, quotes nobody, and has no Chat about this, which has no conversation to hand a reply
/// to there. Every word is OrbitKit's `StartProject` / `RunSettings`, held to the browser's
/// `lib/projectStart.ts` by `StartProjectCardCopyParityTests`.
struct StartProjectCard: View {
    @Environment(\.l10n) private var l10n
    let projectID: String
    let projectTitle: String
    /// When the coordinator asked; nil for a card nobody asked for.
    let askedAt: String?
    let request: ProjectStartRequest
    /// The criteria a press confirms, in order.
    let criteria: [ProjectCriteriaDocument.Item]
    let plan: StartPlanView
    /// Whether the project has a coordinator to run it — always, once one asked. A start with
    /// Automatic on opens the first one, and the card says so.
    var hasCoordinator: Bool = true
    /// How long a problem waits on the coordinator before it reaches the owner.
    var escalationSeconds: Int = StartProject.defaultEscalationSeconds
    /// What the Main branch picker offers: the branches the runner reported for the coordination
    /// workspace's checkout, or nil for none.
    var branches: ProjectBranchCandidates? = nil
    /// The branch the owner last chose for this repository, which the picker tags and the row says
    /// it came from.
    var lastMainBranch: ProjectLastMainBranch? = nil
    /// The settings as the owner has left them.
    let draft: StartSettingsDraft
    let standing: StartProject.Standing
    let onDraft: (StartSettingsDraft) -> Void
    let onStart: () async -> Void
    let onViewTasks: () -> Void
    /// Hands a reply to the conversation's composer. Nil where there is no conversation to talk in —
    /// the card opened over the project page — and then the press is not drawn.
    var onChatAbout: (() -> Void)? = nil
    /// A press the door did not take, in its own words.
    var error: String? = nil
    /// The dependency graph `plan` was read off, which the Plan draws while the whole of it fits.
    var graph: ProjectDependencyGraph? = nil
    /// Opens one task of the plan; where there is no such press, a task opens the way View tasks
    /// does.
    var onOpenTask: ((String) -> Void)? = nil
    /// Started in this review: the settings the start recorded, drawn as one line in place of the
    /// rows that chose them (`RunSettingsSummaryText`) — nil until the read that follows has them.
    var recordSettings: ProjectStartRecord? = nil
    /// Settings › Translation: "Translated · Show original" under the coordinator's why, and the
    /// press that flips it. Empty where the request is not translated.
    var translationFoot: [SessionTranslation.FootPart] = []
    var onFlipTranslation: () -> Void = {}
    @Environment(\.dismissApprovalReview) private var dismissReview
    @Environment(\.reviewRecord) private var record
    @Environment(\.inApprovalReview) private var inReview
    @Environment(\.approvalReviewTarget) private var target
    @Environment(\.openApprovalReview) private var openReview
    @State private var starting = false
    @State private var criteriaOpen = false
    @State private var whyOpen = false
    /// Whether the clamps hide anything: More and Read all are drawn only while they do (or once
    /// opened), since a toggle for words already in full would open nothing.
    @State private var whyCut = false
    @State private var cutCriteria: Set<String> = []
    /// The review surface's own width, which picks its layout (`StartProject.reviewLayout`).
    @State private var surfaceWidth: CGFloat = 0
    @State private var planWidth: CGFloat = 0
    @State private var graphOpen = false
    @State private var graphExpanded: Set<String> = []
    /// The one setting whose editor is open in place; opening another closes it.
    @State private var openSetting: StartSettingRow.Key?
    /// What the reader typed in the Main branch editor, filtering the branches it offers.
    @State private var branchQuery = ""

    /// Whether a coordinator asked for this card.
    private var asked: Bool { askedAt != nil }
    /// A start for a project nobody coordinates opens its first coordinator.
    private var opensCoordinator: Bool { !hasCoordinator }
    private var reviewLayout: StartReviewLayout { StartProject.reviewLayout(width: Double(surfaceWidth)) }
    private var compact: Bool { reviewLayout == .compact }

    /// In the conversation, the preview; everywhere else — the review sheet the preview opens, and
    /// the project page's sheets — the one review surface (docs/design/start-card-system.md, 1.2).
    var body: some View {
        if !inReview, let target {
            preview(target)
        } else {
            review
        }
    }

    // MARK: the conversation's preview

    /// Heading, the project and its tally, and the press that opens the review — accented while it
    /// asks; once its request no longer stands, the reason under the tally and the same press, muted,
    /// only to look (docs/design/start-card-system.md, 1.1).
    private func preview(_ target: ApprovalReviewTarget) -> some View {
        let stale = record == nil ? StartProject.staleExplanation(standing, l10n: l10n) : nil
        return Button { openReview(target) } label: {
            VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                ApprovalHeader(symbol: "play.fill", title: StartProject.Words(l10n).title, tone: .blue)
                Text(StartProject.previewSummary(projectTitle, criteria: criteria.count, tasks: plan.count, l10n: l10n))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .lineLimit(3)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let stale {
                    Text(stale)
                        .font(.orbitLabel).foregroundStyle(Color.orange)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                Divider()
                HStack {
                    Text(stale == nil ? StartProject.Words(l10n).viewDetailsAndAct : StartProject.Words(l10n).viewDetails)
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.right")
                }
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(stale == nil ? Color.accentColor : Color.secondary)
            }
            .approvalChrome(.blue, dimmed: !StartProject.isOpen(standing))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // MARK: the review surface

    /// One heading with its badge, zone A pinned under it, zones B and C scrolling, and the footer
    /// pinned to the bottom — never a framed card inside the sheet.
    private var review: some View {
        reviewBody
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 0) {
                titleBar
                header
                    .padding(.horizontal).padding(.top, 10).padding(.bottom, 8)
                // Wide: zone A across the top, its bottom divider over the two columns.
                if reviewLayout == .wide { Divider() }
            }
            .background(Color.orbitSurface)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { footer }
        .background {
            GeometryReader { geo in
                Color.clear.onChange(of: geo.size.width, initial: true) { _, width in surfaceWidth = width }
            }
        }
        .navigationTitle(record?.title ?? StartProject.Words(l10n).title)
        #if os(iOS)
        // The heading is drawn by the surface itself, beside its badge and the phone's Close.
        .toolbar(.hidden, for: .navigationBar)
        #else
        // The same on a desktop sheet: the card's header carries the title and the Close, so no
        // second title here.
        .toolbar(inReview ? .hidden : .automatic, for: .windowToolbar)
        #endif
        #if os(iOS)
        .fullScreenCover(isPresented: $graphOpen) { graphFullScreen }
        #else
        .sheet(isPresented: $graphOpen) { graphFullScreen.frame(minWidth: 720, minHeight: 520) }
        #endif
    }

    /// Under zone A: one column, B then C, scrolling as one in compact and regular; in wide (the
    /// surface `StartProject.reviewWideFrom` or wider, as its own measured width says), C on the left
    /// `StartProject.reviewPlanColumn` wide and B on the right, a divider between, each column
    /// scrolling on its own (docs/design/start-card-system.md, section 3).
    @ViewBuilder
    private var reviewBody: some View {
        if reviewLayout == .wide {
            HStack(alignment: .top, spacing: 0) {
                planColumn
                    .frame(width: CGFloat(StartProject.reviewPlanColumn))
                    .frame(maxHeight: .infinity, alignment: .top)
                Divider()
                ScrollView {
                    VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                        decision
                        failure
                    }
                    .opacity(record?.dimsContent == true ? 0.6 : 1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding()
                }
                .scrollDismissesKeyboard(.interactively)
            }
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                    content
                }
                .opacity(record?.dimsContent == true ? 0.6 : 1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal).padding(.bottom)
            }
            .scrollDismissesKeyboard(.interactively)
        }
    }

    /// The wide layout's left column: a plan that pans fills it, its own drag and pinch being the
    /// column's only movement; any other plan scrolls in it.
    @ViewBuilder
    private var planColumn: some View {
        if planPans {
            VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                planSection
            }
            .opacity(record?.dimsContent == true ? 0.6 : 1)
            .padding()
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                    planSection
                }
                .opacity(record?.dimsContent == true ? 0.6 : 1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
            }
        }
    }

    /// Whether the plan is the wide layout's pannable graph (`StartProject.planOutcome`).
    private var planPans: Bool {
        if case .pannable = StartProject.planOutcome(graph, planWidth: Double(planWidth), layout: reviewLayout) {
            return true
        }
        return false
    }

    /// The surface's own heading: `Start this project?` with `FROM ORBIT` beside it, and on a phone
    /// `Close` at the right (a desktop dialog keeps the sheet's ✕).
    private var titleBar: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Text(record?.title ?? StartProject.Words(l10n).title)
                    .font(.orbitProse.weight(.semibold))
                    .lineLimit(1)
                    .accessibilityAddTraits(.isHeader)
                if record == nil {
                    Text(StartProject.Words(l10n).provenance)
                        .font(.orbitMeta.weight(.bold))
                        .tracking(0.6)
                        .foregroundStyle(Color.blue)
                        .lineLimit(1)
                        .fixedSize()
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Color.blue.opacity(0.5)))
                }
                Spacer(minLength: 8)
                #if os(iOS)
                Button(l10n.t(OrbitL10n.Common.close)) { dismissReview() }
                #else
                // The one header holds the Close, so the sheet's own bar is hidden (`review`); Esc
                // closes the sheet as before.
                if inReview {
                    Button(l10n.t(OrbitL10n.Common.close), systemImage: "xmark") { dismissReview() }
                        .labelStyle(.iconOnly)
                        .keyboardShortcut(.cancelAction)
                }
                #endif
            }
            .padding(.horizontal)
            .padding(.vertical, 12)
            Divider()
        }
    }

    /// The footer: the stale reason, the two buttons — Chat about this left, Start the project
    /// rightmost, equal width on a phone — and the line saying what pressing Start does.
    private var footer: some View {
        VStack(spacing: 8) {
            Divider()
            Group {
                if let record {
                    // Answered here: where the buttons were, who answered and when.
                    ReviewRecordFooterView(footer: record.footer)
                } else {
                    if let stale = StartProject.staleExplanation(standing, l10n: l10n) {
                        Text(stale)
                            .font(.orbitLabel).foregroundStyle(Color.orange)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    HStack(spacing: 10) {
                        if !compact { Spacer(minLength: 0) }
                        if let onChatAbout { chatButton(onChatAbout) }
                        startButton
                    }
                    Text(StartProject.barCaption(opensCoordinator: opensCoordinator, startsNow: plan.startsNow,
                                                 criteria: criteria.count,
                                                 seal: CriteriaDecisions.shortSeal(request.criteriaDigest, l10n: l10n),
                                                 sealsPolicy: draft.usesLandingPolicy, l10n: l10n))
                        .font(.orbitMeta).foregroundStyle(.secondary)
                        .multilineTextAlignment(compact ? .center : .trailing)
                        .frame(maxWidth: .infinity, alignment: compact ? .center : .trailing)
                }
            }
            .padding(.horizontal)
        }
        .padding(.bottom, 8)
        .background(.bar)
    }

    /// One column: zone B, then zone C, then what a press the door did not take said.
    @ViewBuilder
    private var content: some View {
        decision
        planSection
        failure
    }

    /// Zone B: the coordinator's words, how it runs, and what done means.
    @ViewBuilder
    private var decision: some View {
        let editable = standing == .live && !starting && record == nil
        if asked, !request.why.isEmpty { coordinatorQuote }

        if record != nil, let started = recordSettings {
            StartSectionHead(title: StartProject.Words(l10n).howItRuns)
            StartPanel {
                RunSettingsSummaryText(settings: started.settings, differs: started.differsFromRequest)
                    .font(.orbitLabel)
                    .startRow()
            }
        } else {
            howItRunsSection(editable: editable)
        }
        StartSectionHead(title: StartProject.doneWhenHead(criteria.count, l10n: l10n))
        criteriaList
        // What the start would commit the project to — said before the press, not on its record.
        if record == nil {
            Text(StartProject.explanation(criteria.count, l10n: l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder
    private var failure: some View {
        if record == nil, let error {
            Text(error)
                .font(.orbitLabel).foregroundStyle(Color.red)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// Zone A: the project, and who asked and when — or that nobody did.
    private var header: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(projectTitle).font(.orbitProse.weight(.semibold))
            Text(asked ? StartProject.askedLine(askedAt.flatMap { RelativeTime.format($0) }.map(l10n.agoWords), l10n: l10n)
                       : StartProject.nobodyAskedLine(hasCoordinator: hasCoordinator, l10n: l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The coordinator, in its own words, clamped until More.
    @ViewBuilder
    private var coordinatorQuote: some View {
        StartSectionHead(title: StartProject.Words(l10n).coordinator)
        VStack(alignment: .leading, spacing: 4) {
            ClampedText(text: request.why, font: .orbitSubtext, lineLimit: whyOpen ? nil : 3) { whyCut = $0 }
            TranslationFootView(parts: translationFoot) { _ in onFlipTranslation() }
            if whyOpen || whyCut {
                Button {
                    PlatformHaptics.tap()
                    whyOpen.toggle()
                } label: {
                    Text(whyOpen ? StartProject.Words(l10n).less : StartProject.Words(l10n).more)
                        .font(.orbitLabel).foregroundStyle(Color.blue)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
    }

    /// The criteria, open, each clamped to two lines, the toggle taking the clamp off while the clamp
    /// hides anything — the confirmation card's rule, for its reason: a folded list is an invitation
    /// to sign unread.
    @ViewBuilder private var criteriaList: some View {
        if !criteria.isEmpty {
            ForEach(criteria) { item in
                HStack(alignment: .top, spacing: 8) {
                    Text("\(item.ordinal)")
                        .font(.orbitMonoFine).foregroundStyle(.secondary)
                        .frame(minWidth: 14, alignment: .trailing)
                    ClampedText(text: item.text, font: .orbitProse, lineLimit: criteriaOpen ? nil : 2) { cut in
                        cutCriteria = cut ? cutCriteria.union([item.id]) : cutCriteria.subtracting([item.id])
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if criteriaOpen || !cutCriteria.isEmpty {
                Button {
                    PlatformHaptics.tap()
                    criteriaOpen.toggle()
                } label: {
                    Text(criteriaOpen ? AcceptanceConfirmations.Words(l10n).showLessLabel
                                      : AcceptanceConfirmations.readLabel(count: criteria.count, l10n: l10n))
                        .font(.orbitLabel)
                        .foregroundStyle(Color.blue)
                }
                .buttonStyle(.plain)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    // MARK: How it runs — what the coordinator does and what still comes to the owner, then one row per setting

    /// What the coordinator does first, with what still comes to the owner listed under it, then one
    /// row per setting (`StartProject.settingRows`), each opening its editor in place, and
    /// whose settings these are (docs/design/start-card-system.md, section 5).
    @ViewBuilder
    private func howItRunsSection(editable: Bool) -> some View {
        StartSectionHead(title: StartProject.Words(l10n).howItRuns)
        StartPanel {
            coordinatorRow
            if draft.linePending {
                // A request that named no line (P-M2, board D1, D8): one sentence where the line, its
                // main branch, its delivery and its landing check were, and the merge check kept.
                Divider()
                Text(StartProject.Words(l10n).landsWhenCommits)
                    .font(.orbitProse)
                    .fixedSize(horizontal: false, vertical: true)
                    .startRow()
                    .background(Color.accentColor.opacity(0.08))
                    .accessibilityIdentifier("start-lands-when-commits")
            }
            ForEach(StartProject.settingRows(draft, l10n: l10n)) { row in
                Divider()
                settingRow(row, editable: editable)
            }
        }
        Text(StartProject.howItRunsNote(asked: asked, l10n: l10n))
            .font(.orbitLabel).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func update(_ change: (inout StartSettingsDraft) -> Void) {
        var next = draft
        change(&next)
        onDraft(next)
    }

    /// What the coordinator does, the coordinator a start opens when the project has none, and the
    /// list of what still comes to the owner. Every project is Automatic, so the row opens with the
    /// coordinator's sentence and has no switch (docs/mocks/all-projects-automatic ③).
    private var coordinatorRow: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(draft.automaticSays(l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            if opensCoordinator {
                Label(StartProject.Words(l10n).opensCoordinator, systemImage: "sparkle")
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            comesToYou
        }
        .startRow()
    }

    /// What still comes to the owner once the project starts with these settings.
    private var comesToYou: some View {
        let items = StartProject.comesToYou(line: draft.line,
                                            ownerConfirmed: plan.ownerConfirmed,
                                            escalationSeconds: escalationSeconds, main: draft.main,
                                            deliveryMode: draft.agentPushes ? .agentPush : .platform,
                                            linePending: draft.linePending, l10n: l10n)
        return VStack(alignment: .leading, spacing: 5) {
            Text(StartProject.Words(l10n).comesToYou)
                .font(.orbitMeta.weight(.semibold)).foregroundStyle(Color.blue)
                .textCase(.uppercase)
            if draft.usesLandingPolicy {
                Text(StartPolicyCopy.Words(l10n).comesToYouBody)
                    .font(.orbitSubtext)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("start-comes-to-you-policy")
            } else {
                ForEach(items) { item in
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        Image(systemName: "person.fill").font(.orbitMeta).foregroundStyle(Color.blue)
                        (Text(item.text)
                            + Text(verbatim: item.detail.map { " · \($0)" } ?? "").foregroundStyle(.secondary))
                            .font(.orbitSubtext)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.blue.opacity(0.10), in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
    }

    /// One setting: its name, its value and `›`; a press opens its editor in place, under the row,
    /// and closes whichever other one was open. Nothing is written under a closed row.
    private func settingRow(_ row: StartSettingRow, editable: Bool) -> some View {
        let open = openSetting == row.key
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                PlatformHaptics.tap()
                withAnimation(.easeInOut(duration: 0.15)) { openSetting = open ? nil : row.key }
            } label: {
                HStack(spacing: 8) {
                    Text(row.name).font(.orbitProse).foregroundStyle(.primary)
                    Spacer(minLength: 8)
                    Text(row.value)
                        .font(row.key == .mainBranch ? Font.orbitProse.monospaced() : Font.orbitProse)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Image(systemName: open ? "chevron.down" : "chevron.right")
                        .font(.orbitMeta.weight(.semibold)).foregroundStyle(.tertiary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(row.value)
            if open {
                editor(row.key, editable: editable)
            }
        }
        .startRow()
        .background(open ? Color.secondary.opacity(0.06) : Color.clear)
    }

    /// The open row's editor, then its hint.
    @ViewBuilder
    private func editor(_ key: StartSettingRow.Key, editable: Bool) -> some View {
        switch key {
        case .line:
            choice(RunSettings.Words(l10n).lineProjectBranch,
                   hint: "\(StartProject.branch(request, projectID: projectID)) — \(RunSettings.Words(l10n).lineProjectBranchHint)",
                   chosen: draft.line == .projectBranch, editable: editable) { chooseLine(.projectBranch) }
            choice(RunSettings.lineMain(draft.main, l10n: l10n), hint: RunSettings.lineMainHint(draft.main, l10n: l10n),
                   chosen: draft.line == .main, editable: editable) { chooseLine(.main) }
        case .delivery:
            // How the work reaches main (§10.5 O-L1, A-Q21): a row only on a main line.
            choice(RunSettings.Words(l10n).deliveryPlatform, hint: nil, chosen: !draft.agentPushes, editable: editable) {
                update { $0.deliveryMode = .platform }
            }
            choice(RunSettings.Words(l10n).deliveryAgentPush, hint: nil, chosen: draft.agentPushes, editable: editable) {
                update { $0.deliveryMode = .agentPush }
            }
            editorHint(draft.deliveryHint(l10n))
        case .mainBranch:
            mainBranchEditor(editable: editable)
        case .intoMain:
            choice(StartPolicyCopy.Words(l10n).automaticWhenPolicyPasses, hint: LandingSettingsCopy.Words(l10n).authorityAutomaticHint,
                   chosen: draft.landingAuthority == .automatic, editable: editable) {
                update { $0.landingAuthority = .automatic }
            }
            choice(StartPolicyCopy.Words(l10n).askMeBeforeMerging, hint: LandingSettingsCopy.Words(l10n).authorityAskMeHint,
                   chosen: draft.landingAuthority == .askOwner, editable: editable) {
                update { $0.landingAuthority = .askOwner }
            }
        case .landingPolicy:
            // Verified Repo Wiki badge lives strictly inside the expanded in-place editor
            // (docs/design/start-card-system.md §5; agent-first-landing.md §11.2).
            if draft.verifiedWikiCount > 0 {
                HStack(spacing: 4) {
                    Image(systemName: "sparkle")
                        .font(.orbitMeta.weight(.semibold))
                    Text(StartPolicyCopy.Words(l10n).groundedInWiki(draft.verifiedWikiCount))
                        .font(.orbitMeta.weight(.semibold))
                }
                .foregroundStyle(Color.purple)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(Color.purple.opacity(0.10), in: Capsule())
                .overlay(Capsule().strokeBorder(Color.purple.opacity(0.25), lineWidth: 1))
                .accessibilityIdentifier("start-landing-policy-wiki-badge")
            }
            TextEditor(text: Binding(
                get: { draft.landingPolicyText },
                set: { value in update { $0.landingPolicyText = value } }))
                .font(.orbitSubtext)
                .frame(minHeight: 96)
                .padding(6)
                .background(Color.primary.opacity(0.03), in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.25), lineWidth: 1))
                .disabled(!editable)
                .accessibilityIdentifier("start-landing-policy-editor")
            editorHint(draft.landingPolicyIsCustom ? StartPolicyCopy.Words(l10n).customHint : StartPolicyCopy.Words(l10n).proposedHint)
        case .atMost:
            // How many tasks may be in flight at once, within the door's own bounds.
            Stepper(value: Binding(get: { draft.maxConcurrentTasks },
                                   set: { count in update { $0.maxConcurrentTasks = count } }),
                    in: 1...StartProject.maxConcurrentTasks) {
                Text(RunSettings.countAtATime(draft.maxConcurrentTasks, l10n: l10n))
                    .font(.orbitProse)
            }
            .disabled(!editable)
        }
    }

    /// Off a main line the agent cannot push, so the delivery goes back to Orbit's.
    private func chooseLine(_ line: IntegrationLine) {
        update { $0.chooseLine(line) }
    }

    /// One option of an open editor: its words, what choosing it means, and a tick on the one chosen.
    private func choice(_ title: String, hint: String?, chosen: Bool, editable: Bool,
                        pick: @escaping () -> Void) -> some View {
        Button {
            guard !chosen else { return }
            PlatformHaptics.tap()
            pick()
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.orbitProse).foregroundStyle(.primary)
                    if let hint {
                        Text(hint).font(.orbitLabel).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 8)
                if chosen {
                    Image(systemName: "checkmark").font(.orbitLabel.weight(.semibold)).foregroundStyle(Color.accentColor)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!editable)
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }

    /// Which branch "main" is for this project, picked in place: the branches the runner reported,
    /// filtered by what is typed, the last choice tagged and the current one ticked — and, while it
    /// shows the branch the owner chose last for this repository, where it came from.
    @ViewBuilder
    private func mainBranchEditor(editable: Bool) -> some View {
        let upstream = draft.upstream ?? ""
        TextField(RunSettings.Words(l10n).typeABranch, text: $branchQuery)
            .font(.orbitProse.monospaced())
            .autocorrectionDisabled()
            #if os(iOS)
            .textInputAutocapitalization(.never)
            #endif
            .editorField()
            .disabled(!editable)
        ForEach(RunSettings.branchChoices(branches: branches, remembered: lastMainBranch?.branch,
                                          current: upstream, query: branchQuery, l10n: l10n)) { option in
            Button {
                guard !option.current else { return }
                PlatformHaptics.tap()
                let name = option.name
                update { $0.upstream = name }
                branchQuery = ""
            } label: {
                HStack(spacing: 8) {
                    Text(option.label)
                        .font(option.typed ? Font.orbitProse : Font.orbitProse.monospaced())
                        .lineLimit(1).truncationMode(.middle)
                    if option.lastChosen {
                        Text(RunSettings.Words(l10n).lastChosen).font(.orbitLabel).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 8)
                    if option.current {
                        Image(systemName: "checkmark").font(.orbitLabel.weight(.semibold)).foregroundStyle(Color.accentColor)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!editable)
        }
        editorHint(RunSettings.Words(l10n).mainBranchHint)
        if let note = RunSettings.lastChoiceNote(upstream: upstream, lastMainBranch: lastMainBranch, l10n: l10n) {
            editorHint(note)
        }
    }

    private func editorHint(_ text: String) -> some View {
        Text(text)
            .font(.orbitLabel).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: the plan (docs/design/start-card-system.md, section 4)

    /// The plan by OrbitKit's rule: the whole task graph while it fits the plan area at
    /// `StartProject.planGraphMinFit` or better; otherwise, in the wide layout's column, the graph
    /// panned and zoomed in place, and in one column a fixed-height preview opened at the frontier
    /// that a press anywhere on opens full screen; and the level list only when there is no graph
    /// to draw.
    @ViewBuilder
    private var planSection: some View {
        let outcome = StartProject.planOutcome(graph, planWidth: Double(planWidth), layout: reviewLayout)
        StartSectionHead(title: StartProject.planHead(plan.count, levels: outcome == .list ? (plan.levels?.count ?? 1) : 1, l10n: l10n))
        VStack(alignment: .leading, spacing: 8) {
            switch outcome {
            case .fitted(let drawing):
                planArea(drawing, height: CGFloat(drawing.layout.height * drawing.scale), interactive: true)
                    .overlay(alignment: .topTrailing) { fullScreenControl }
            case .pannable(let drawing):
                StartPannablePlan(drawing: drawing,
                                  summary: ProjectGraph.summary(taskCount: plan.count,
                                                                marks: drawing.layout.placements.map(\.mark)),
                                  onOpenTask: openTask,
                                  onFullScreen: { graphOpen = true })
                    .frame(maxHeight: .infinity)
            case .preview(let drawing):
                Button {
                    PlatformHaptics.tap()
                    graphOpen = true
                } label: {
                    planArea(drawing, height: CGFloat(StartProject.planPreviewHeight), interactive: false)
                        .overlay(alignment: .topTrailing) { fullScreenMark }
                        .overlay(alignment: .bottom) { tapToOpen }
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(StartProject.Words(l10n).openWholeGraph)
            case .list:
                if let levels = plan.levels {
                    ForEach(Array(levels.enumerated()), id: \.offset) { at, level in
                        planLevel(at + 1, level)
                    }
                }
            }
            HStack(spacing: 14) {
                Button {
                    PlatformHaptics.tap()
                    dismissReview()
                    onViewTasks()
                } label: {
                    Text(StartProject.Words(l10n).viewTasks).font(.orbitSubtext).foregroundStyle(Color.blue)
                }
                .buttonStyle(.plain)
                if graph != nil, outcome == .list {
                    Button {
                        PlatformHaptics.tap()
                        graphOpen = true
                    } label: {
                        Label(StartProject.Words(l10n).taskGraph, systemImage: "arrow.up.left.and.arrow.down.right")
                            .font(.orbitSubtext).foregroundStyle(Color.blue)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            GeometryReader { geo in
                Color.clear.onChange(of: geo.size.width, initial: true) { _, width in planWidth = width }
            }
        }
    }

    /// The graph in its grey area, `height` tall: drawn at the outcome's scale from its origin, and
    /// clipped to the area — an overlay, so a plan wider than the area never widens the sheet.
    private func planArea(_ drawing: StartPlanDrawing, height: CGFloat, interactive: Bool) -> some View {
        let scale = CGFloat(drawing.scale)
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return Color.secondary.opacity(0.07)
            .frame(maxWidth: .infinity)
            .frame(height: height)
            .overlay(alignment: .topLeading) {
                ProjectGraphCanvas(layout: drawing.layout, edges: drawing.edges) { mark in
                    if mark.kind == .task { openTask(mark.taskId ?? mark.id) }
                }
                .scaleEffect(scale, anchor: .topLeading)
                .frame(width: CGFloat(drawing.layout.width) * scale, height: CGFloat(drawing.layout.height) * scale,
                       alignment: .topLeading)
                .offset(x: CGFloat(drawing.origin.x), y: CGFloat(drawing.origin.y))
                .allowsHitTesting(interactive)
            }
            .clipShape(shape)
    }

    /// `⤢` at the plan's top right: the whole graph, full screen.
    private var fullScreenControl: some View {
        Button {
            PlatformHaptics.tap()
            graphOpen = true
        } label: {
            fullScreenMark
        }
        .buttonStyle(.plain)
        .accessibilityLabel(StartProject.Words(l10n).taskGraph)
    }

    private var fullScreenMark: some View {
        Image(systemName: "arrow.up.left.and.arrow.down.right")
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(.secondary)
            .frame(width: 26, height: 26)
            .background(Color.orbitSurface, in: RoundedRectangle(cornerRadius: 7))
            .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Color.primary.opacity(0.15)))
            .padding(8)
    }

    /// The preview's foot: the graph fades out under `Open the whole graph ⤢`.
    private var tapToOpen: some View {
        Text(StartProject.Words(l10n).openWholeGraph)
        .font(.orbitSubtext.weight(.semibold))
        .foregroundStyle(Color.accentColor)
        .frame(maxWidth: .infinity)
        .padding(.top, 28).padding(.bottom, 10)
        .background(LinearGradient(colors: [Color.orbitSurface.opacity(0), Color.orbitSurface.opacity(0.95)],
                                   startPoint: .top, endPoint: UnitPoint(x: 0.5, y: 0.6)))
    }

    /// The project page's task graph full screen.
    @ViewBuilder private var graphFullScreen: some View {
        if let graph {
            ProjectGraphFullScreen(graph: graph, expanded: $graphExpanded, onOpenTask: openTask)
        }
    }

    /// One task of the plan, opened: by the page's own press where there is one, otherwise the way
    /// View tasks opens the plan's tasks.
    private func openTask(_ taskID: String) {
        dismissReview()
        if let onOpenTask { onOpenTask(taskID) } else { onViewTasks() }
    }

    private func planLevel(_ number: Int, _ level: [StartPlanLevelTask]) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text("\(number)")
                .font(.orbitMeta.weight(.semibold)).foregroundStyle(.secondary)
                .frame(width: 18, height: 18)
                .overlay(Circle().strokeBorder(Color.secondary.opacity(0.4)))
            if let only = level.first, level.count == 1 {
                Text(only.label).font(.orbitSubtext.weight(.semibold))
                Text(StartProject.planTaskRest(only.title, label: only.label))
                    .font(.orbitSubtext).lineLimit(1)
                Spacer(minLength: 4)
                if only.now { StartPlanPill(text: StartProject.Words(l10n).now, tint: .green) }
                if only.you { StartPlanPill(text: StartProject.Words(l10n).you, tint: .blue) }
            } else {
                Text(level.map(\.label).joined(separator: " · ")).font(.orbitSubtext.weight(.semibold))
                Spacer(minLength: 4)
                Text(StartProject.inParallel(level.count, l10n: l10n)).font(.orbitLabel).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: the two answers

    /// One press, one write: the criteria confirmed by the seal the card names, and every setting as
    /// the card shows it (`StartProject.body`). Live only while the request stands and the draft is
    /// one the door would take. Return presses it while the review is open.
    private var startButton: some View {
        Button {
            guard standing == .live, draft.complete, !starting else { return }
            PlatformHaptics.tap()
            starting = true
            Task {
                await onStart()
                starting = false
            }
        } label: {
            HStack(spacing: 6) {
                Text(StartProject.Words(l10n).action)
                // The key hint is drawn on wider surfaces; a phone has no Return to point at.
                if !compact { Image(systemName: "return").font(.orbitMeta) }
            }
            .frame(maxWidth: compact ? .infinity : nil)
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
        .keyboardShortcut(.defaultAction)
        .disabled(starting || standing != .live || !draft.complete)
    }

    /// Chat about this, where there is a conversation to talk in.
    private func chatButton(_ chat: @escaping () -> Void) -> some View {
        Button {
            PlatformHaptics.tap()
            dismissReview()
            chat()
        } label: {
            Text(l10n.t(OrbitL10n.Sessions.ownerRequestChat)).frame(maxWidth: compact ? .infinity : nil)
        }
        .buttonStyle(.bordered)
        .controlSize(.large)
        .disabled(criteria.isEmpty)
    }
}

/// The wide layout's plan when it does not fit its column (docs/design/start-card-system.md, section
/// 4, rule 2): the graph at `StartProject.planGraphReadableScale`, opened with its frontier near the
/// top and across the middle (the drawing's own origin), filling the column's height; dragged to pan,
/// pinched or pressed `+` `−` to zoom, and fit to see the whole of it — never above natural size. Its
/// chip says what it holds and, until it is zoomed out, how to see it whole; `⤢` opens it full screen.
private struct StartPannablePlan: View {
    @Environment(\.l10n) private var l10n
    let drawing: StartPlanDrawing
    let summary: String
    let onOpenTask: (String) -> Void
    let onFullScreen: () -> Void

    /// The zoom the reader chose; nil until they choose one, which is the drawing's own scale.
    @State private var zoom: CGFloat?
    @GestureState private var pinch: CGFloat = 1

    /// Room above the drawing for the chip, so the frontier opens under it rather than behind it.
    private static let chipRoom: CGFloat = 36
    private static let minZoom: CGFloat = 0.2

    var body: some View {
        GeometryReader { geo in
            let scale = clamp((zoom ?? CGFloat(drawing.scale)) * pinch)
            let width = CGFloat(drawing.layout.width) * scale
            let height = CGFloat(drawing.layout.height) * scale
            ScrollView([.horizontal, .vertical]) {
                ProjectGraphCanvas(layout: drawing.layout, edges: drawing.edges) { mark in
                    if mark.kind == .task { onOpenTask(mark.taskId ?? mark.id) }
                }
                .scaleEffect(scale, anchor: .topLeading)
                .frame(width: width, height: height, alignment: .topLeading)
                .padding(.top, Self.chipRoom)
                // At least the area itself, the drawing at its top: a scroll view centres content
                // smaller than itself, which would open a short plan's frontier mid-column.
                .frame(minWidth: geo.size.width, minHeight: geo.size.height, alignment: .top)
            }
            .defaultScrollAnchor(opening(in: geo.size, width: width, height: height + Self.chipRoom))
            .simultaneousGesture(
                MagnifyGesture()
                    .updating($pinch) { value, state, _ in state = value.magnification }
                    .onEnded { value in zoom = clamp((zoom ?? CGFloat(drawing.scale)) * value.magnification) }
            )
            .overlay(alignment: .topLeading) { chip(scale) }
            .overlay(alignment: .topTrailing) { fullScreen }
            .overlay(alignment: .bottomTrailing) { controls(scale, fit: fit(geo.size)) }
        }
        .background(Color.secondary.opacity(0.07))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func clamp(_ value: CGFloat) -> CGFloat { min(1, max(Self.minZoom, value)) }

    /// Where the scroll view opens: the offset the drawing's origin asks for, as a share of how far
    /// the content can scroll each way.
    private func opening(in area: CGSize, width: CGFloat, height: CGFloat) -> UnitPoint {
        func share(_ offset: CGFloat, _ room: CGFloat) -> CGFloat { room > 0 ? min(1, max(0, offset / room)) : 0 }
        return UnitPoint(x: share(-CGFloat(drawing.origin.x), width - area.width),
                         y: share(-CGFloat(drawing.origin.y), height - area.height))
    }

    /// The scale at which the whole plan fits the area.
    private func fit(_ area: CGSize) -> CGFloat {
        guard drawing.layout.width > 0, drawing.layout.height > 0 else { return 1 }
        return clamp(min(area.width / CGFloat(drawing.layout.width),
                         (area.height - Self.chipRoom) / CGFloat(drawing.layout.height)))
    }

    private func chip(_ scale: CGFloat) -> some View {
        Text(StartProject.pannableChip(summary, zoom: Double(scale), l10n: l10n))
            .font(.orbitMeta).foregroundStyle(.secondary)
            .lineLimit(1)
            .padding(.horizontal, 8).padding(.vertical, 4)
            .background(Color.orbitSurface.opacity(0.92), in: RoundedRectangle(cornerRadius: 6))
            .padding(8)
            .padding(.trailing, 36)
    }

    private var fullScreen: some View {
        Button {
            PlatformHaptics.tap()
            onFullScreen()
        } label: {
            Image(systemName: "arrow.up.left.and.arrow.down.right")
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(.secondary)
                .frame(width: 26, height: 26)
                .background(Color.orbitSurface, in: RoundedRectangle(cornerRadius: 7))
                .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Color.primary.opacity(0.15)))
                .padding(8)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(StartProject.Words(l10n).taskGraph)
    }

    /// `+`, `−` and fit.
    private func controls(_ scale: CGFloat, fit: CGFloat) -> some View {
        HStack(spacing: 0) {
            control("plus", l10n.t(OrbitL10n.Settings.zoomIn)) { zoom = clamp(scale * 1.25) }
            Divider().frame(height: 18)
            control("minus", l10n.t(OrbitL10n.Settings.zoomOut)) { zoom = clamp(scale / 1.25) }
            Divider().frame(height: 18)
            control("arrow.down.right.and.arrow.up.left", l10n.t(OrbitL10n.Sessions.approvalPlanFit)) { zoom = fit }
        }
        .background(Color.orbitSurface, in: RoundedRectangle(cornerRadius: 7))
        .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Color.primary.opacity(0.15)))
        .padding(8)
    }

    private func control(_ symbol: String, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button {
            PlatformHaptics.tap()
            withAnimation(.easeInOut(duration: 0.15)) { action() }
        } label: {
            Image(systemName: symbol)
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(.secondary)
                .frame(width: 30, height: 26)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// Text clamped to `lineLimit` lines that says whether the clamp hides any of it: the same words,
/// laid out unclamped at the same width and never shown, measured against what is drawn. The start
/// card draws its More and Read all only while this says so — a toggle for words already shown in
/// full would open nothing (docs/mocks/start-card-web-width, the browser's `useClampHides`).
private struct ClampedText: View {
    let text: String
    let font: Font
    let lineLimit: Int?
    let onCut: (Bool) -> Void

    @State private var drawn: CGFloat = 0
    @State private var whole: CGFloat = 0

    var body: some View {
        Text(text).font(font).lineLimit(lineLimit)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background {
                GeometryReader { geo in
                    Color.clear.onChange(of: geo.size.height, initial: true) { _, height in
                        drawn = height
                        onCut(whole > height + 1)
                    }
                }
            }
            .background(alignment: .topLeading) {
                Text(text).font(font)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .hidden()
                    .background {
                        GeometryReader { geo in
                            Color.clear.onChange(of: geo.size.height, initial: true) { _, height in
                                whole = height
                                onCut(height > drawn + 1)
                            }
                        }
                    }
                    .accessibilityHidden(true)
            }
    }
}

/// "Now" and "You" beside a task of the plan.
private struct StartPlanPill: View {
    let text: String
    let tint: Color

    var body: some View {
        Text(text)
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(tint)
            .padding(.horizontal, 7).padding(.vertical, 1)
            .background(tint.opacity(0.16), in: Capsule())
    }
}

/// "Confirm the new criteria?" — a started project whose criteria moved since the owner confirmed
/// them, asked about what moved and nothing else: the server's list of changes
/// (`changesSinceConfirmed`), the rest numbered, the whole set one toggle away, and the one sentence
/// that says the project keeps running meanwhile.
///
/// Re-derived from the confirmation read on every render, like the card it takes over from: a set
/// confirmed at another end leaves it on screen, dimmed, over that confirmation's own explanation.
/// Every word is OrbitKit's `CriteriaChanges`, held to the browser's by
/// `CriteriaChangeCardCopyParityTests`.
private struct CriteriaChangeCardView: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.dismissApprovalReview) private var dismissReview
    let console: ConsoleModel
    /// Set when this review confirmed it: the change as it was asked, drawn as its record — the read
    /// says only the new seal once the set is confirmed.
    var asked: StandardSetConfirmationStanding? = nil
    @Environment(\.reviewRecord) private var record
    @State private var confirming = false
    @State private var showAll = false

    private var standing: StandardSetConfirmationStanding? { asked ?? console.acceptanceConfirmation }

    var body: some View {
        let standing = self.standing
        ApprovalReviewLayout(title: CriteriaChanges.Words(l10n).title, symbol: "checkmark.seal.fill", tone: .blue,
                             summary: previewSummary,
                             dimmed: !CriteriaChanges.isOpen(standing),
                             mac: MacCardFace(chip: .orbit(l10n, brand: true))) {
            if let standing {
                Text(CriteriaChanges.meta(standing, projectTitle: console.projectTitle, l10n: l10n))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if record == nil, !CriteriaChanges.answerable(standing),
               let stale = AcceptanceConfirmations.staleExplanation(standing, l10n: l10n) {
                Text(stale)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.blue.opacity(0.08),
                                in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
            }
            if let changes = standing?.changesSinceConfirmed {
                changeList(changes)
            }
            // What happens until they are confirmed — over once they are.
            if record == nil {
                Text(CriteriaChanges.Words(l10n).explains)
                    .font(.orbitProse)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        } actions: {
            ApprovalActions {
                confirmButton(standing)
                chatButton(standing)
            }
        }
    }

    private var previewSummary: String {
        guard let changes = standing?.changesSinceConfirmed else { return console.projectTitle }
        return CriteriaChanges.whatChangedHead(CriteriaChanges.rows(changes).count, l10n: l10n)
    }

    private var items: [ProjectCriteriaDocument.Item] {
        console.projectCriteria.sorted { $0.ordinal < $1.ordinal }
    }

    @ViewBuilder
    private func changeList(_ changes: CriteriaChangesSinceConfirmed) -> some View {
        let rows = CriteriaChanges.rows(changes, l10n: l10n)
        if !rows.isEmpty {
            StartSectionHead(title: CriteriaChanges.whatChangedHead(rows.count, l10n: l10n))
            StartPanel {
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                    if index > 0 { Divider() }
                    CriteriaChangeRowView(row: row)
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(CriteriaChanges.Words(l10n).whatChanged)
        }
        // The criteria that read as they were confirmed, by number, and the way to all of them.
        HStack(spacing: 4) {
            let unchanged = CriteriaChanges.unchangedLine(changes, l10n: l10n)
            if !unchanged.isEmpty {
                Text(unchanged).foregroundStyle(.secondary)
                Text("·").foregroundStyle(.secondary)
            }
            if !items.isEmpty {
                Button {
                    PlatformHaptics.tap()
                    showAll.toggle()
                } label: {
                    Text(showAll ? AcceptanceConfirmations.Words(l10n).showLessLabel
                                 : CriteriaChanges.showAll(items.count, l10n: l10n))
                        .foregroundStyle(Color.blue)
                }
                .buttonStyle(.plain)
            }
            Spacer(minLength: 0)
        }
        .font(.orbitLabel)
        if showAll {
            ForEach(items) { item in
                HStack(alignment: .top, spacing: 8) {
                    Text("\(item.ordinal)")
                        .font(.orbitMonoFine).foregroundStyle(.secondary)
                        .frame(minWidth: 14, alignment: .trailing)
                    Text(item.text).font(.orbitProse)
                    Spacer(minLength: 0)
                }
            }
        }
    }

    /// Confirm the version standing now. The project was running the whole time; this press lets it
    /// be marked done against these criteria, and leaves a receipt that says it confirmed them.
    private func confirmButton(_ standing: StandardSetConfirmationStanding?) -> some View {
        let count = standing?.currentVersion.material.count ?? 0
        return Button {
            guard CriteriaChanges.answerable(standing), !confirming else { return }
            PlatformHaptics.tap()
            confirming = true
            Task {
                await console.confirmCriteriaChange()
                confirming = false
            }
        } label: {
            Text(CriteriaChanges.confirmLabel(count, l10n: l10n)).approvalActionLabel()
        }
        .cardAction(.primary)
        .disabled(confirming || !CriteriaChanges.answerable(standing))
    }

    private func chatButton(_ standing: StandardSetConfirmationStanding?) -> some View {
        Button {
            guard let standing else { return }
            PlatformHaptics.tap()
            dismissReview()
            console.startPlanChangeReply(standing, question: .criteriaChange)
        } label: {
            Text(l10n.t(OrbitL10n.Sessions.ownerRequestChat)).approvalActionLabel()
        }
        .cardAction(.secondary)
        .disabled(standing == nil)
    }
}

/// One change row of the "Confirm the new criteria?" card: its mark, which criterion and what
/// happened to it, the words it has now, and — for a stricter check — the check it replaced. The
/// confirmation receipt's fold draws the same rows (`AcceptanceReceiptFold`), so the question and
/// its record read the same (web's `CriteriaChangeList`).
private struct CriteriaChangeRowView: View {
    let row: CriteriaChanges.Row

    var body: some View {
        let tone: Color = row.mark == .new ? .green : (row.mark == .stricter ? .blue : .orange)
        HStack(alignment: .top, spacing: 10) {
            Text(row.mark.rawValue)
                .font(.orbitProse.weight(.bold))
                .foregroundStyle(tone)
                .frame(width: 24, height: 24)
                .background(tone.opacity(0.14), in: RoundedRectangle(cornerRadius: 7))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(row.kind).font(.orbitLabel.weight(.semibold)).foregroundStyle(tone)
                Text(row.text).font(.orbitProse)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let was = row.was {
                    Text(was).font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .startRow()
    }
}

/// A section's head on the start and change cards: small, upper-cased, secondary.
private struct StartSectionHead: View {
    let title: String

    var body: some View {
        Text(title)
            .font(.orbitLabel.weight(.semibold))
            .foregroundStyle(.secondary)
            .textCase(.uppercase)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 4)
    }
}

/// The white grouped panel the start card's Plan and How it runs sit in, rows divided by hairlines.
private struct StartPanel<Content: View>: View {
    private let content: () -> Content

    init(@ViewBuilder content: @escaping () -> Content) { self.content = content }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content() }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(StartPanel.fill, in: RoundedRectangle(cornerRadius: 12))
            .overlay {
                RoundedRectangle(cornerRadius: 12).strokeBorder(Color.primary.opacity(0.05))
            }
    }

    /// White on the blue card in light mode, and a raised grey in dark, where white would glare —
    /// the grouped row's own two tones.
    private static var fill: Color {
        Color(light: .white, dark: Color(red: 0.17, green: 0.17, blue: 0.18))
    }
}

private extension View {
    /// One row of a `StartPanel`: the grouped list's own insets.
    func startRow() -> some View {
        padding(.horizontal, 12).padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// A text box inside an open setting's editor: plain, on its own bordered field.
    func editorField() -> some View {
        textFieldStyle(.plain)
            .padding(.horizontal, 9).padding(.vertical, 7)
            .background(Color.orbitSurface, in: RoundedRectangle(cornerRadius: 7))
            .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Color.primary.opacity(0.18)))
    }
}

/// The settings a start left a project running with, in one line — the receipt of the start and
/// the "Project started" card both carry it — with every setting that is not what the coordinator
/// suggested in bold, and said aloud, so whoever reads it can tell what the owner changed. Web's
/// `RunSettingsSummary`.
struct RunSettingsSummaryText: View {
    let settings: ProjectStartSettings
    var differs: [ProjectStartSettingKey] = []
    @Environment(\.l10n) private var l10n

    var body: some View {
        line
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityLabel(RunSettings.spokenLine(settings, differs: differs, l10n: l10n))
    }

    private var line: Text {
        var text = Text("")
        for (index, part) in RunSettings.parts(settings, differs: differs, l10n: l10n).enumerated() {
            if index > 0 { text = text + Text(" · ") }
            text = text + (part.differs ? Text(part.text).bold() : Text(part.text))
        }
        return text
    }
}

// MARK: - the two cards a project's OWNER answers

/// The question this project's coordinator put to its owner (contract §5.2, mock 5).
///
/// Same shape and same blue as the confirmation card above, because it is the same kind of moment:
/// Orbit is asking, the person reading is the only one who can answer, and nothing an agent typed
/// is on the card. The mark says so out loud — an agent's turn can write anything into a
/// conversation, so a card that asks for a decision has to say the platform filed it.
///
/// Every word here is `CoordinatorQuestions`, which is the browser's own copy
/// (`CoordinatorQuestionCard.tsx`) held to it by `OwnerItemCardsTests`. The card keeps nothing but
/// the address and what this window typed: the standing is re-derived from the read on every body
/// pass, so a question answered in a browser goes stale in place here instead of staying pressable —
/// and once it has ended, the card is the record it became (`CoordinatorQuestionRecordView`).
private struct CoordinatorQuestionCardView: View {
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    let itemID: String
    /// The row this window picked: one of the coordinator's options, or this card's own Other row.
    /// Starts on the coordinator's recommendation, where it made one.
    @Environment(ApprovalReviewDrafts.self) private var drafts
    private var draft: CoordinatorReviewDraft { drafts.coordinator(itemID) }
    @State private var sending = false
    private var standing: CoordinatorQuestionStanding { console.questionStanding(itemID) }
    @Environment(AppModel.self) private var app: AppModel?
    /// Settings › Translation: the whole card flips back to the coordinator's words.
    @State private var showOriginal = false
    private var owner: TranslationLanguage? { OwnerCardTranslations.ownerLanguage(app?.user) }

    var body: some View {
        // Answered — here, which the console draws from the press until the read has it, or at
        // another end — or withdrawn: what is left to show is the record, in the review sheet that
        // stayed open through the answer as much as in the conversation.
        if let record = console.questionRecord(itemID) {
            CoordinatorQuestionRecordView(record: record)
        } else {
            questionCard
        }
    }

    private var questionCard: some View {
        let standing = self.standing
        // The brand tone while it waits on the owner — the product's "somebody is being asked"
        // colour, the same reason its icon and mark are blue — with the heavier edge carrying the
        // emphasis. The answered card is the grey record (`CoordinatorQuestionRecordView`).
        let open = CoordinatorQuestions.isOpen(standing)
        return ApprovalReviewLayout(title: l10n.t(OrbitL10n.Sessions.approvalCoordinatorHeading),
                             symbol: "questionmark.bubble.fill", tone: .blue,
                             summary: previewSummary,
                             dimmed: !open, emphasized: open,
                             mac: MacCardFace(tone: .question,
                                              chip: .init(text: l10n.t(OrbitL10n.Sessions.approvalCoordinatorFrom), brand: true,
                                                          help: l10n.t(OrbitL10n.Sessions.approvalCoordinatorFromTitle)),
                                              hasActions: open)) {
            SaidInMacHead {
                Text(l10n.t(OrbitL10n.Sessions.approvalCoordinatorFrom))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .help(l10n.t(OrbitL10n.Sessions.approvalCoordinatorFromTitle))
            }

            if case .open(let row) = standing, let question = row.question {
                asked(row, row.shownQuestion(owner: owner, showOriginal: showOriginal) ?? question)
            } else if case .unread = standing {
                Text(l10n.t(OrbitL10n.Sessions.approvalCoordinatorUnreadable))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                Text(l10n.t(OrbitL10n.Sessions.approvalCoordinatorGone))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

        } actions: {
            if case .open(let row) = standing, let question = row.question {
                ApprovalActions {
                    Button { send(row, question) } label: {
                        Text(l10n.t(OrbitL10n.Sessions.ownerRequestSendAnswer)).approvalActionLabel()
                    }
                    .cardAction(.primary)
                    .disabled(sending
                              || !CoordinatorQuestions.sendable(question: question,
                                                                chosen: draft.chosen, text: draft.text))
                    #if os(macOS)
                    // At the row's far end, as web has it.
                    Spacer(minLength: 8)
                    Text(ApprovalWords(l10n).askedLine(since: row.waitingSince))
                        .font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                    #endif
                }
                #if os(iOS)
                Text(ApprovalWords(l10n).askedLine(since: row.waitingSince))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                #endif
            }
        }
        // The recommendation is where the choice starts, as it does in the browser — a
        // recommendation nobody can see the shape of is not one.
        .task(id: itemID) {
            if draft.chosen == nil, draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               case .open(let row) = console.questionStanding(itemID) {
                draft.chosen = row.question?.recommendedOption.map { .option($0) }
            }
        }
    }

    private var previewSummary: String {
        // Flattened, as the record's card is: blank lines and table rows of the Markdown would
        // otherwise spend the preview's three lines on nothing.
        if case .open(let row) = standing { return row.question.map { CoordinatorQuestions.lead($0, l10n: l10n) } ?? row.detailLine }
        return l10n.t(OrbitL10n.Sessions.approvalCoordinatorGone)
    }

    /// The question, its options, the row that means "none of these", and a box to answer it in.
    private func asked(_ row: ProjectOpenItemRow, _ question: CoordinatorQuestion) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            // The question as the coordinator wrote it — Markdown, as the browser's card renders
            // it (`CoordinatorQuestionCard`), so bullets and emphasis do not arrive raw. A linked
            // file is a link first (`linkingFiles`): a bare id, or one a translation flattened into
            // prose, draws as the file card it names rather than as an id nobody can open.
            MarkdownView(source: CoordinatorQuestions.linkingFiles(asked: row.question?.question ?? question.question,
                                                                   shown: question.question,
                                                                   l10n: l10n)).font(.orbitProse)
                .frame(maxWidth: .infinity, alignment: .leading)
            // Translated · Show original (board 04 frame 2, mark A): one switch for the whole card.
            TranslationFootView(parts: row.translationFoot(owner: owner, showOriginal: showOriginal)) { _ in
                showOriginal.toggle()
            }
            ForEach(Array(question.options.enumerated()), id: \.offset) { index, option in
                optionRow(index: index, option: option,
                          recommended: index == question.recommendedOption)
            }
            // The last row is this card's own, and it is a row rather than a hint because the owner
            // has to be able to SEE that answering in their own words is allowed before they type
            // them: beside a chosen option the box is a note on it, and that is how a coordinator
            // once received "none of these fits" as agreement with the recommendation.
            if !question.options.isEmpty {
                otherRow()
            }
            // Always there, above: none of the options may be what the owner wants, and one that is
            // may still need a condition said with it.
            TextField(CoordinatorQuestions.answerPrompt(question: question, chosen: draft.chosen, l10n: l10n),
                      text: Binding(get: { draft.text }, set: { draft.text = $0 }), axis: .vertical)
                .lineLimit(2...8)
                .textFieldStyle(.plain)
                .font(.orbitProse)
                .padding(.horizontal, 10).padding(.vertical, 8)
                .background(Color.blue.opacity(0.08),
                            in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
            // Frame 4, mark B: the owner's words could not be translated, so nothing was sent.
            if let refusedFoot = console.answersRefusedUntranslated[row.itemId] {
                TranslationFootView(parts: refusedFoot) { action in
                    if let original = row.question {
                        send(row, original, sendAsWritten: action == .sendAsWritten)
                    }
                }
            }
            // What it holds up and what happens if nobody answers, in the server's own words — the
            // same line the project page's row carries, so the two cannot say different things.
            // Drawn translated, the server's line built from the translated ifUnanswered.
            let detailLine = row.shownDetailLine(owner: owner, showOriginal: showOriginal)
            if !detailLine.isEmpty {
                Text(detailLine)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    /// One of the coordinator's alternatives.
    private func optionRow(index: Int, option: CoordinatorQuestion.Option,
                           recommended: Bool) -> some View {
        choiceRow(selected: CoordinatorQuestions.optionIndex(draft.chosen) == index,
                  label: option.label, why: option.description, recommended: recommended) {
            draft.chosen = .option(index)
        }
    }

    /// The row this card adds after them. Drawn exactly like an option, because it is one: the
    /// alternatives the coordinator offered are not the only answers there are.
    private func otherRow() -> some View {
        choiceRow(selected: CoordinatorQuestions.isOther(draft.chosen),
                  label: l10n.t(OrbitL10n.Sessions.approvalCoordinatorOther), why: nil, recommended: false) {
            draft.chosen = .other
        }
    }

    private func choiceRow(selected: Bool, label: String, why: String?, recommended: Bool,
                           pick: @escaping () -> Void) -> some View {
        ApprovalChoiceRow(selected: selected, label: label, why: why, recommended: recommended, pick: pick)
    }

    /// The press re-reads what the button was rendered from, so a race between a render and a tap
    /// cannot send an answer to a question that is no longer open. A press the door takes leaves the
    /// card as the record of the answer (`ConsoleModel.answerQuestion`); a refusal leaves it
    /// standing, with the reason in the console's status line.
    private func send(_ row: ProjectOpenItemRow, _ question: CoordinatorQuestion, sendAsWritten: Bool = false) {
        guard !sending, CoordinatorQuestions.sendable(question: question, chosen: draft.chosen, text: draft.text)
        else { return }
        PlatformHaptics.tap()
        sending = true
        Task {
            _ = await console.answerQuestion(row, chosen: draft.chosen, text: draft.text,
                                             sendAsWritten: sendAsWritten)
            sending = false
        }
    }
}

/// One row that can be picked: a radio, its label, the recommendation where it was made, and
/// the reason the coordinator gave for it. Pressing anywhere on the row picks it — a 44pt
/// target, not a dot. The question card's rows, and the landing card's bound question (frame D).
struct ApprovalChoiceRow: View {
    @Environment(\.l10n) private var l10n
    let selected: Bool
    let label: String
    let why: String?
    let recommended: Bool
    let pick: () -> Void

    var body: some View {
        Button {
            PlatformHaptics.tap()
            pick()
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .font(.orbitMeta)
                    .foregroundStyle(selected ? Color.blue : Color.secondary)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(label).font(.orbitProse)
                        if recommended {
                            Text(l10n.t(OrbitL10n.Sessions.ownerRequestRecommended))
                                .font(.orbitLabel).foregroundStyle(Color.blue)
                        }
                    }
                    if let why {
                        Text(why).font(.orbitLabel).foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .frame(minHeight: ApprovalMetrics.rowMinHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// What a coordinator's question became once it ended — answered, here or at another end, or
/// withdrawn (contract §5.2 R10, R12; `docs/mocks/coordinator-question-answered/`).
///
/// Drawn from the record the read publishes (`closedQuestions`) rather than from anything this
/// window kept, so it is the same card after a relaunch, on a device that never saw the question
/// open, and in the browser (`AnsweredQuestionCard`). Every word is `CoordinatorQuestions`, the
/// browser's own copy, held to it by `OwnerItemCardsTests`.
///
/// The card in the conversation says what was asked and how it ended, in the neutral frame of a
/// record at rest with the answer ticked green — the blue stays with the open question, still waiting
/// on the owner (docs/mocks/owner-answer-sent-card/tone.html); the sheet replays the question and every
/// option as they were asked, with the answer ticked, and says who answered, when, and where the answer
/// went where Send answer used to be.
///
/// Drawn by the turn that handed the answer to the coordinator, too (`OwnerAnswerLineView`): dashed
/// while that turn waits on the queue, saying so, or saying its delivery went unconfirmed; and the
/// words it told the coordinator fold at the foot of the sheet. Web: `AnsweredQuestionCard`'s
/// `handover`.
struct CoordinatorQuestionRecordView: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.inApprovalReview) private var inReview
    let source: ProjectClosedQuestion
    /// The turn handing the answer over still waits on the queue behind the coordinator's turn.
    var queued = false
    /// What to say when that turn's delivery went unconfirmed.
    var notice: String? = nil
    /// The words that turn told the coordinator, folded at the foot of the unfolded record.
    var told: OwnerAnswerTold? = nil
    @State private var toldOpen = false
    /// Whether the record is unfolded under the card. Tapping the card toggles it in place (board
    /// card-ui-polish ③); no sheet opens here.
    @State private var open = false
    @Environment(AppModel.self) private var app: AppModel?
    /// Settings › Translation: the record flips back to the coordinator's words.
    @State private var showOriginal = false
    private var owner: TranslationLanguage? { OwnerCardTranslations.ownerLanguage(app?.user) }
    /// The record as drawn: the question in the owner's language where it was translated.
    private var record: ProjectClosedQuestion { source.shown(owner: owner, showOriginal: showOriginal) }

    init(record: ProjectClosedQuestion, queued: Bool = false, notice: String? = nil,
         told: OwnerAnswerTold? = nil, initiallyOpen: Bool = false) {
        self.source = record
        self.queued = queued
        self.notice = notice
        self.told = told
        // The evidence probe draws the record already unfolded; the conversation opens it folded.
        _open = State(initialValue: initiallyOpen)
    }

    var body: some View {
        if inReview {
            ApprovalReviewLayout(title: CoordinatorQuestions.recordHeading(record, l10n: l10n),
                                 symbol: "questionmark.bubble.fill", tone: .blue,
                                 summary: CoordinatorQuestions.lead(record.question, l10n: l10n), dimmed: true) {
                details
            } actions: {
                footer
            }
        } else {
            card
        }
    }

    /// The card: what was asked, in its opening lines, and how it ended — the option chosen, or the
    /// owner's own words; the note beside the option; an answer no coordinator has had yet, or one
    /// still on the queue; or who withdrew it and why. Its chip is grey, answered or withdrawn: the
    /// question has ended.
    ///
    /// Tapping it unfolds the full record in place — the question, every option with the chosen one
    /// ticked, the owner's note and the footer — and the last row says `Hide details` while open.
    private var card: some View {
        VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
            Button { open.toggle() } label: {
                VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                    head
                    cardLines
                    if !open {
                        Divider()
                        HStack {
                            Text(l10n.t(OrbitL10n.Sessions.approvalCoordinatorViewDetails))
                            Spacer(minLength: 8)
                            Image(systemName: "chevron.right")
                        }
                        .font(.orbitLabel.weight(.semibold)).foregroundStyle(Color.accentColor)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                details
                footer
                Button { open.toggle() } label: {
                    HStack(spacing: 6) {
                        Text(l10n.t(OrbitL10n.Sessions.approvalCoordinatorHideDetails))
                        Image(systemName: "chevron.up")
                    }
                    .font(.orbitLabel.weight(.semibold)).foregroundStyle(Color.accentColor)
                }
                .buttonStyle(.plain)
            }
        }
        .recordChrome(dashed: queued)
        .contentShape(Rectangle())
    }

    /// The card's identity row: what this record is, and when the answer ended.
    private var head: some View {
        HStack(spacing: 8) {
            Image(systemName: "questionmark.bubble.fill")
                .font(.orbitMeta)
                .foregroundStyle(Color.gray)
                .frame(width: 22, height: 22)
                .background(Color.gray.opacity(0.16), in: RoundedRectangle(cornerRadius: 6))
            Text(CoordinatorQuestions.recordHeading(record, l10n: l10n))
                .font(.orbitProse.bold())
                .foregroundStyle(.primary)
                .lineLimit(1)
            Spacer(minLength: 4)
            if let time = CoordinatorQuestions.time(record) {
                Text(time).font(.orbitLabel).foregroundStyle(.secondary)
            }
        }
    }

    /// The card's lines under its heading: the question's opening, cut at two lines, then how it
    /// ended.
    private var cardLines: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(CoordinatorQuestions.lead(record.question, l10n: l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let answer = CoordinatorQuestions.answerLine(record) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.orbitMeta).foregroundStyle(Color.green)
                    Text(answer).font(.orbitProse)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            if let note = CoordinatorQuestions.noteLine(record) {
                Text(note)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .lineLimit(1)
                    .padding(.leading, 22)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let waiting = CoordinatorQuestions.waitingLine(record, l10n: l10n) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: "clock")
                    Text(waiting)
                }
                .font(.orbitLabel).foregroundStyle(Color.orange)
            }
            if queued {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: "clock")
                    Text(l10n.t(OrbitL10n.Sessions.approvalCoordinatorQueued))
                }
                .font(.orbitLabel).foregroundStyle(Color.orange)
            }
            if let notice {
                Text(notice)
                    .font(.orbitLabel).foregroundStyle(Color.orange)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let withdrew = CoordinatorQuestions.withdrewLine(record, l10n: l10n) {
                Text(withdrew)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let reason = CoordinatorQuestions.withdrawReasonLine(record) {
                Text(reason).font(.orbitProse)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    /// The sheet: the question as it was asked, and every option as it was offered — the one chosen
    /// ticked on a light blue, the rest grey but readable — with the owner's note inside the chosen
    /// one, the Other row ticked over their own words, or a read-only box for a question asked
    /// without options. What the question blocked while it waited is not repeated: it waits no more.
    private var details: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                #if os(macOS)
                MacCardChip(chip: .init(text: l10n.t(OrbitL10n.Sessions.approvalCoordinatorFrom).uppercased(), brand: true,
                                        help: l10n.t(OrbitL10n.Sessions.approvalCoordinatorFromTitle)))
                #else
                Text(l10n.t(OrbitL10n.Sessions.approvalCoordinatorFrom))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .help(l10n.t(OrbitL10n.Sessions.approvalCoordinatorFromTitle))
                #endif
                Spacer(minLength: 8)
                if let asked = CoordinatorQuestions.askedAtLine(record, l10n: l10n) {
                    Text(asked).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
            MarkdownView(source: CoordinatorQuestions.linkingFiles(asked: source.question.question,
                                                                   shown: record.question.question,
                                                                   l10n: l10n)).font(.orbitProse)
                .frame(maxWidth: .infinity, alignment: .leading)
            TranslationFootView(parts: source.translationFoot(owner: owner, showOriginal: showOriginal)) { _ in
                showOriginal.toggle()
            }
            ForEach(Array(record.question.options.enumerated()), id: \.offset) { index, option in
                let chosen = CoordinatorQuestions.chosenOption(record) == index
                optionRow(label: option.label, why: option.description,
                          recommended: index == record.question.recommendedOption, chosen: chosen,
                          words: chosen ? CoordinatorQuestions.note(record) : nil,
                          wordsLabel: l10n.t(OrbitL10n.Sessions.approvalCoordinatorYourNote))
            }
            if CoordinatorQuestions.choseOther(record) {
                optionRow(label: l10n.t(OrbitL10n.Sessions.approvalCoordinatorOther), why: nil, recommended: false,
                          chosen: true, words: CoordinatorQuestions.ownWords(record), wordsLabel: nil)
            }
            if record.question.options.isEmpty, let words = CoordinatorQuestions.ownWords(record) {
                wordsBox(label: l10n.t(OrbitL10n.Sessions.ownerRequestYourAnswer), words: words,
                         background: Color.blue.opacity(0.08))
            }
            if let told { toldFold(told) }
        }
    }

    /// The words the turn handing the answer over told the coordinator, verbatim and folded: there for
    /// whoever wants to check what it read, and out of the way of what was asked and answered.
    private func toldFold(_ told: OwnerAnswerTold) -> some View {
        DisclosureGroup(isExpanded: $toldOpen) {
            VStack(alignment: .leading, spacing: 8) {
                Text(told.text)
                    .font(.orbitMono)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(8)
                    .background(Color.secondary.opacity(0.08),
                                in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
            }
            .padding(.top, 4)
        } label: {
            Text(l10n.t(OrbitL10n.Sessions.ownerAnswerTold))
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
        }
    }

    /// One option as it was offered, ticked when it is the answer.
    private func optionRow(label: String, why: String?, recommended: Bool, chosen: Bool,
                           words: String?, wordsLabel: String?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
                .font(.orbitMeta)
                .foregroundStyle(chosen ? Color.blue : Color.secondary)
            VStack(alignment: .leading, spacing: 2) {
                Text(label).font(.orbitProse)
                    .foregroundStyle(chosen ? Color.primary : Color.secondary)
                if recommended {
                    Text(l10n.t(OrbitL10n.Sessions.ownerRequestRecommended))
                        .font(.orbitLabel).foregroundStyle(Color.blue)
                }
                if let why {
                    Text(why).font(.orbitLabel).foregroundStyle(.secondary)
                }
                if let words {
                    wordsBox(label: wordsLabel, words: words, background: nil)
                        .padding(.top, 4)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(chosen ? Color.blue.opacity(0.08) : Color.clear,
                    in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
    }

    /// The owner's own words, read-only: a note on the chosen option, the Other row's answer, or a
    /// free answer.
    private func wordsBox(label: String?, words: String, background: Color?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            if let label {
                Text(label).font(.orbitLabel).foregroundStyle(.secondary)
            }
            Text(words).font(.orbitProse)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            if let background {
                RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius).fill(background)
            } else {
                RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius).fill(.background)
            }
        }
    }

    /// Where Send answer was: who ended it and when, then where the answer went — or the reason it
    /// was withdrawn with.
    private var footer: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: record.withdrawn ? "arrow.uturn.backward" : "checkmark.circle.fill")
                    .foregroundStyle(record.withdrawn ? Color.secondary : Color.green)
                Text(CoordinatorQuestions.footerLine(record, l10n: l10n)).font(.orbitProse.weight(.semibold))
            }
            if let detail = CoordinatorQuestions.footerDetail(record, l10n: l10n) {
                Text(detail)
                    .font(.orbitLabel)
                    .foregroundStyle(CoordinatorQuestions.waitingLine(record, l10n: l10n) != nil
                                     ? Color.orange : Color.secondary)
                    .padding(.leading, 22)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The exception that became the owner's without anybody asking, and the pause only the owner can
/// lift (§7.5 mock 5's right column, §6.3 F-T4 mock 6 ①).
///
/// One card for two kinds, because it is one situation: something stopped, nobody else can move it,
/// and the person reading is the one the project is waiting for. What differs is the press and the
/// header — a pause has one word of its own and its title says what was paused, while an escalated
/// item's title is the task or check that failed and its first line says how it got here.
///
/// Amber, not blue: the confirmation and question cards ask for a decision, and this one is the
/// project's own failure sitting in somebody's lap. Every word is `ExceptionCards`, the browser's
/// own copy (`ProjectProgressStatus.tsx`) held to it by `ExceptionCardsTests`. The card keeps
/// nothing but the address and the receipt of a press made on THIS screen: the standing is
/// re-derived from the console's read on every body pass, so an item the coordinator closed in the
/// meantime goes dead in place here instead of staying pressable.
private struct OwnerItemCardView: View {
    @Environment(\.l10n) private var l10n
    private var cardWords: ExceptionCards.Words { .init(l10n) }
    let console: ConsoleModel
    let itemID: String
    /// The pause, rather than an exception that became the owner's.
    let isPause: Bool
    @State private var sending = false
    /// What the door took, when the press was made HERE — the receipt, and the only thing this
    /// card remembers. The read then says the item is gone, which is the same fact twice.
    @State private var receipt: String?
    /// The reason a "Mark as handled" press would carry, and whether the field is up. The draft is
    /// kept after a refusal, so a press that was turned down does not cost the reader their words.
    @State private var askingToHandle = false
    @State private var reason = ""
    /// Whether a failed check's log is drawn whole rather than folded to its last lines.
    @State private var expandedTail = false
    @State private var expandedFacts: Set<String> = []
    /// Whether Observe again's question is up (§10.8): it asks for the reason the door requires.
    @State private var observing = false
    /// The kind the item was last read as, so a card whose item went — accepted here or elsewhere —
    /// keeps the header it was drawn with.
    @State private var lastKind: ProjectOpenItemKind?
    /// The head the Mac's card last wore while the item was open, kept once it has gone.
    @State private var lastTitle: String?
    /// The "Who fixes it?" body's live reading, which the Mac's card is headed by.
    @State private var cause: CoordinatorCause?
    /// Whether Cancel task's question is up.
    @State private var cancelling: ProjectOpenItemRow?

    @Environment(\.openURL) private var openURL

    private var standing: OwnerItemStanding { console.ownerItemStanding(itemID) }

    /// The receipt this card draws. On a phone a settled card is drawn again when its fold opens
    /// (board owner-card-ios-text, D1 = A), as a new view: the console's copy of the press keeps
    /// it saying how it ended.
    private var shownReceipt: String? {
        #if os(iOS)
        return receipt ?? console.ownerItemReceipts[itemID]
        #else
        return receipt
        #endif
    }

    /// The kind the header is drawn for: the item as the read publishes it, or as it was last read.
    private var shownKind: ProjectOpenItemKind? {
        if case .open(let row) = standing { return row.kind }
        return lastKind
    }

    /// The item, when it is drawn as the "Who fixes it?" card (board owner-exception-who-fixes):
    /// an exception that became the owner's by escalation, a hand-over, or an ended or missing
    /// coordinator (`ExceptionCards.whoFixesIt`). Every other card keeps the layout below.
    private func whoFixesRow(_ standing: OwnerItemStanding) -> ProjectOpenItemRow? {
        guard !isPause, shownReceipt == nil, case .open(let row) = standing,
              ExceptionCards.whoFixesIt(row) else { return nil }
        return row
    }

    /// The item, when it is drawn as its own card: work that reached the branch without the owner's
    /// confirmation (§10.7), still open and with no repair on it. Once it is accepted or has gone,
    /// the compact receipt below says so.
    private func landedRow(_ standing: OwnerItemStanding) -> ProjectOpenItemRow? {
        guard !isPause, shownReceipt == nil, case .open(let row) = standing,
              ExceptionCards.landedCardHere(row) else { return nil }
        return row
    }

    var body: some View {
        if let landed = landedRow(standing) {
            LandedItemCard(row: landed,
                           sessionLink: ExceptionCards.landedSessionLink(landed),
                           canAccept: ExceptionCards.landedAcceptable(landed),
                           sending: sending,
                           accept: { accept(landed) },
                           chat: {
                               PlatformHaptics.tap()
                               console.startOwnerItemReply(landed, isPause: false)
                           })
                .onChange(of: standing, initial: true) { _, now in
                    if case .open(let row) = now { lastKind = row.kind }
                }
        } else if let settled = settledRow {
            settledCard(settled)
        } else {
            exceptionCard
        }
    }

    /// The item once the coordinator's handling has ended it, which the browser keeps a card for and
    /// the phone folds away.
    private var settledRow: ProjectOpenItemRow? {
        #if os(macOS)
        guard !isPause, shownReceipt == nil, case .gone = standing else { return nil }
        return ExceptionCards.settled(console.openItems).first { $0.itemId == itemID }
        #else
        return nil
        #endif
    }

    private var main: String { console.projectDone?.main ?? RunSettings.defaultMainBranch }

    /// The browser's `SettledItemCard`: what it was about, how it ended and why, with no door left.
    private func settledCard(_ row: ProjectOpenItemRow) -> some View {
        VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
            decisionBox {
                Text(ExceptionCards.requiredAction(row, l10n: l10n))
                    .font(.orbitProse.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
            }
            factBlock(row)
            VStack(alignment: .leading, spacing: 4) {
                let rows = ExceptionCards.outcomeRows(row, main: main, l10n: l10n)
                ForEach(rows, id: \.label) { fact in
                    factRow(fact, newer: fact.label == rows.first?.label ? row.outcome?.supersededByItemId : nil)
                }
            }
            chatRow(row)
        }
        .approvalChrome(.gray, mac: MacCardFace(
            title: ExceptionCards.settledHeading(row, l10n: l10n), tone: .record, chip: chip,
            tag: row.outcome?.superseded == true
                ? .init(text: cardWords.supersededTag, tint: .quiet)
                : .init(text: cardWords.handledTag, tint: .success),
            footer: ExceptionCards.settledLine(row, l10n: l10n), hasActions: false))
    }

    /// The way to talk about it on a row of its own, as the browser draws it — with why, when it cannot be had.
    private func chatRow(_ row: ProjectOpenItemRow) -> some View {
        let refusal = ExceptionCards.chatRefusal(row, l10n: l10n)
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Button { console.startOwnerItemReply(row, isPause: isPause) } label: { Text(l10n.t(OrbitL10n.Sessions.ownerRequestChat)) }
                .cardAction(.secondary)
                .disabled(sending || refusal != nil)
            if let refusal {
                Text(refusal).font(.orbitLabel).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var chip: MacCardFace.Chip {
        MacCardFace.Chip(text: cardWords.provenance, help: cardWords.provenanceTitle)
    }

    /// The Mac's head and footer for the item as it stands: why it is the owner's (or what is
    /// paused), where its handling is, and whose it is.
    private func macFace(whoFixes: ProjectOpenItemRow?, row: ProjectOpenItemRow?) -> MacCardFace {
        guard let row, shownReceipt == nil else {
            return MacCardFace(title: lastTitle ?? ExceptionCards.title(shownKind, isPause: isPause, l10n: l10n),
                               tone: .warning, chip: chip, hasActions: false)
        }
        if let whoFixes {
            return MacCardFace(title: whoFixesTitle(whoFixes), tone: .warning, chip: chip,
                               note: ExceptionCards.whoFixesClock(whoFixes, l10n: l10n), hasActions: false)
        }
        return MacCardFace(title: ExceptionCards.webHeading(row, l10n: l10n), tone: .warning, chip: chip,
                           tag: row.handling != nil ? .init(text: cardWords.handlingLabel, tint: .brand)
                               : ExceptionCards.fixing(row) ? .init(text: cardWords.fixingTag, tint: .brand) : nil,
                           footer: ExceptionCards.ownerLine(row, l10n: l10n), hasActions: false)
    }

    private func whoFixesTitle(_ row: ProjectOpenItemRow) -> String {
        ExceptionCards.whoFixesHeading(
            cause ?? ExceptionCards.readCoordinatorCause(row, status: nil, workspace: nil).cause, l10n: l10n)
    }

    private var exceptionCard: some View {
        let standing = self.standing
        let whoFixes = whoFixesRow(standing)
        let shownRow: ProjectOpenItemRow? = {
            if case .open(let row) = standing { return row }
            return nil
        }()
        return VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
            #if os(iOS)
            if let whoFixes {
                // The iPhone's one heading line (board owner-card-ios-text, rule 1): the kind is a
                // small label, not the card's title — that is the cause under it — with the clock
                // on its right.
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    (Text(Image(systemName: "exclamationmark.triangle.fill"))
                        + Text(" " + ExceptionCards.title(shownKind, isPause: false, l10n: l10n)))
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text(ExceptionCards.whoFixesClock(whoFixes, l10n: l10n))
                        .font(.caption).foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            } else {
                header(whoFixes, row: shownRow)
            }
            #endif
            if whoFixes == nil {
                SaidInMacHead {
                    Text(cardWords.provenance)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .help(cardWords.provenanceTitle)
                }
            }

            if let receipt = shownReceipt {
                Text("✓ \(receipt)")
                    .font(.orbitProse)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else if let whoFixes {
                WhoFixesItBody(console: console, row: whoFixes, sending: sending,
                               askAgain: { press(whoFixes) },
                               chat: { console.startOwnerItemReply(whoFixes, isPause: false) },
                               markHandled: {
                                   PlatformHaptics.tap()
                                   askingToHandle = true
                               },
                               makePress: { makePress($0, row: whoFixes) },
                               onCause: {
                                   cause = $0
                                   lastTitle = ExceptionCards.whoFixesHeading($0, l10n: l10n)
                               })
                if askingToHandle { markHandledPanel() }
                if observing {
                    ObserveAgainPanel(console: console, sending: $sending) { observing = false }
                }
                SaidInMacHead {
                    Text(cardWords.provenance)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .help(cardWords.provenanceTitle)
                }
            } else if case .open(let row) = standing {
                SaidInMacHead { heading(row) }
                // What has to happen next, and the doors that do it — ahead of the facts, because
                // it is the thing the reader came for (§7.5, T9), and in the browser's own order
                // for the same reason.
                nextBlock(row)
                factBlock(row)
                handlingBlock(row)
                // A repair task is live on it: every door is a quiet link in one row with the chat,
                // under the facts (board card-ui-polish ①, D1 = A).
                if ExceptionCards.fixing(row) { quietRow(row) }
                #if os(macOS)
                if !ExceptionCards.fixing(row) { chatRow(row) }
                #endif
                if askingToHandle { markHandledPanel() }
                if observing {
                    ObserveAgainPanel(console: console, sending: $sending) { observing = false }
                }
                SaidInMacHead {
                    Text(ExceptionCards.ownerLine(row, l10n: l10n))
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else if case .unread = standing {
                Text(cardWords.unreadable)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                Text(cardWords.gone)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .approvalChrome(.orange, dimmed: shownReceipt != nil || !ExceptionCards.isOpen(standing),
                        mac: macFace(whoFixes: whoFixes, row: shownRow))
        .onChange(of: standing, initial: true) { _, now in
            if case .open(let row) = now {
                lastKind = row.kind
                lastTitle = whoFixesRow(now).map(whoFixesTitle) ?? ExceptionCards.webHeading(row)
            }
        }
        // The one press here that asks for a yes: a cancelled task starts no further run.
        .orbitConfirmation({ _ in ExceptionCards.cancelTaskTitle },
                           isPresented: Binding(get: { cancelling != nil }, set: { if !$0 { cancelling = nil } }),
                           presenting: cancelling) { row in
            Button(ExceptionCards.cancelTaskOK, role: .destructive) { cancelTask(row) }
            Button("Back", role: .cancel) {}
        } message: { _ in
            Text(ExceptionCards.cancelTaskBody)
        }
    }

    private func cancelTask(_ row: ProjectOpenItemRow) {
        guard !sending else { return }
        sending = true
        Task {
            await console.cancelItemTask(row)
            sending = false
        }
    }

    /// The card's header row: its kind, the "Fixing" tag beside that kind while a repair task is
    /// live on it (board card-ui-polish ①, in the Handling tag's blue), and the "Who fixes it?"
    /// card's one clock.
    @ViewBuilder private func header(_ whoFixes: ProjectOpenItemRow?,
                                     row: ProjectOpenItemRow? = nil) -> some View {
        HStack(alignment: .center, spacing: 8) {
            // Work that reached main without the owner's confirmation is no escalation: it wears
            // its own kind word, the banner's, and the merge's mark (§10.7, as Android draws it).
            ApprovalHeader(symbol: isPause ? "pause.circle.fill"
                               : shownKind == .landedWithoutConfirmation ? "arrow.triangle.merge"
                               : "exclamationmark.triangle.fill",
                           title: ExceptionCards.title(shownKind, isPause: isPause, l10n: l10n),
                           tone: .orange,
                           inlineTag: row.flatMap { ExceptionCards.fixing($0) ? cardWords.fixingTag : nil },
                           inlineTagTint: .accentColor)
            // D3 = A: the "Who fixes it?" card's one clock — the total wait, top right — in
            // place of the footer.
            if let whoFixes {
                Text(ExceptionCards.whoFixesClock(whoFixes, l10n: l10n))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
    }

    /// The decision block a card opens with (§7.5, T9): the server's one sentence about what has to
    /// happen next, who is already fixing it, and the doors — each with the one line that says what
    /// pressing it does. The browser draws the same three in one washed panel at the top of its
    /// body (`project-open-item-next`), and reading order is the whole point of it: the reader knows
    /// what is being asked before they are shown what happened.
    ///
    /// While a repair task is live, that sentence and the handled-by line say the same thing twice
    /// (board card-ui-polish ①): the block becomes the one line naming the task, and the doors wait
    /// under the facts as quiet links (`quietRow`).
    @ViewBuilder private func nextBlock(_ row: ProjectOpenItemRow) -> some View {
        if ExceptionCards.fixing(row) {
            fixingBlock(row)
        } else {
            decisionBox {
                Text(ExceptionCards.requiredAction(row, l10n: l10n))
                    #if os(iOS)
                    // Never a large bold block on a phone (board owner-card-ios-text, rule 2): the doors
                    // under it say the same thing.
                    .font(.subheadline)
                    #else
                    .font(.orbitProse.weight(.semibold))
                    #endif
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let fixing = ExceptionCards.handledByLine(row, l10n: l10n) {
                    Text(fixing)
                        .font(.orbitLabel)
                        .foregroundStyle(.tint)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                ApprovalActions(stacked: true) {
                    // The card's own presses, in the three weights of mock 7 方案 B and the order the
                    // browser draws the same doors in — from the console's own read, which is what says
                    // whether the merge card a `Review` points at is on screen. A pause is a card of its
                    // own on both clients: one press, and not one of these weights.
                    if isPause {
                        if pressable(row) {
                            doorRow(ExceptionCards.actionConsequence(row, .resume, l10n: l10n)) {
                                Button { press(row) } label: {
                                    Text(cardWords.resume).approvalActionLabel()
                                }
                                .cardAction(.primary)
                                .disabled(sending)
                            }
                        }
                    } else {
                        ForEach(ExceptionCards.presses(row, mergeCard: console.mergeCardPromotionID, l10n: l10n),
                                id: \.action) { cardPress in
                            cardPressDoor(cardPress, row: row)
                        }
                    }
                    // And the other way out, which is a sentence rather than a press: the card hands the
                    // item to the composer, and the coordinator is told what to do about it. The same
                    // control — and the same word — as the four other cards that do this
                    // (`Approvals.chatAction`). The Mac draws it under the facts, as the browser does.
                    #if os(iOS)
                    Button {
                        PlatformHaptics.tap()
                        console.startOwnerItemReply(row, isPause: isPause)
                    } label: {
                        Text(l10n.t(OrbitL10n.Sessions.ownerRequestChat)).approvalActionLabel()
                    }
                    .buttonStyle(.bordered)
                    .disabled(sending)
                    #endif
                    // The owner's own ending, drawn last and quietest (方案 B): it is for an exception
                    // nobody has to act on any more, offered to the one reader who knows — and it is a
                    // door like every other one here, so it wears its own line saying what it ends
                    // (the browser draws it inside `CardActions` with the same consequence).
                    if !isPause && ExceptionCards.markable(row) {
                        doorRow(cardWords.markHandledConsequence) {
                            markHandledButton()
                        }
                    }
                }
            }
        }
    }

    /// The washed panel what has to happen next is said in (`project-open-item-next`).
    private func decisionBox<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) { content() }
            .padding(.horizontal, 10).padding(.vertical, 9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.orange.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
            .overlay {
                RoundedRectangle(cornerRadius: 8).strokeBorder(Color.orange.opacity(0.22))
            }
    }

    /// The one line a live repair is drawn as: "Being fixed in <task ↗>", each title a link to the
    /// task, and under it what it asks of the reader — nothing unless it fails.
    private func fixingBlock(_ row: ProjectOpenItemRow) -> some View {
        HStack(alignment: .top, spacing: 10) {
            ProgressView().controlSize(.small).padding(.top, 2)
            VStack(alignment: .leading, spacing: 3) {
                // One attributed line rather than a row of buttons: the title wraps inside the card
                // (a flow of independent views measured it at its full single-line width and stretched
                // the whole card past the phone's edge), and the link is the text itself.
                Text(fixingLine(row))
                    .font(.orbitLabel)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(cardWords.fixingNothingForYou)
                    .font(.orbitMeta).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Self.fixingFill, in: RoundedRectangle(cornerRadius: 8))
        .overlay {
            RoundedRectangle(cornerRadius: 8).strokeBorder(Self.fixingEdge)
        }
    }

    #if os(macOS)
    private static let (fixingInk, fixingFill, fixingEdge) =
        (OrbitTokens.Palette.brand, OrbitTokens.Palette.brandTint, OrbitTokens.Palette.brandBorder)
    #else
    private static let (fixingInk, fixingFill, fixingEdge) =
        (Color.accentColor, Color.accentColor.opacity(0.10), Color.accentColor.opacity(0.35))
    #endif

    /// "Being fixed in <title ↗> · <title ↗>": the first task's title is the link, and the rest
    /// follow after a middot. A task whose id names no task is drawn as plain words rather than as a
    /// link that could only do nothing.
    private func fixingLine(_ row: ProjectOpenItemRow) -> AttributedString {
        var line = AttributedString("\(cardWords.beingFixedIn) ")
        for (index, task) in ExceptionCards.liveRepairs(row).enumerated() {
            if index > 0 { line += AttributedString(" · ") }
            var title = AttributedString("\(task.title) ↗")
            if let url = ExceptionCards.repairLink(task) {
                title.link = url
                title.foregroundColor = Self.fixingInk
                title.font = .orbitLabel.weight(.semibold)
            }
            line += title
        }
        return line
    }

    #if os(macOS)
    /// The height of the button they stand beside, so the row reads as one line.
    private static let quietPressHeight: CGFloat = 30
    #endif

    /// Every door as a quiet link, in one row with Chat about this, while a repair task is live:
    /// nothing here is the reader's next step, so nothing carries a consequence line (board
    /// card-ui-polish ①, D1 = A; web `project-open-item-quiet-row`).
    @ViewBuilder private func quietRow(_ row: ProjectOpenItemRow) -> some View {
        FlowLayout(spacing: 14) {
            if !isPause {
                ForEach(ExceptionCards.presses(row, mergeCard: console.mergeCardPromotionID,
                                               quiet: true, l10n: l10n), id: \.action) { cardPress in
                    if let make = makePress(cardPress, row: row) {
                        Button(action: make) {
                            Text(cardPress.label)
                        }
                        #if os(macOS)
                        .exceptionPress(.link, danger: cardPress.action == .cancelTask)
                        .frame(minHeight: Self.quietPressHeight)
                        #else
                        .buttonStyle(.plain)
                        .font(.orbitLabel)
                        .foregroundStyle(cardPress.action == .cancelTask ? AnyShapeStyle(.red) : AnyShapeStyle(.tint))
                        #endif
                        .disabled(sending)
                    }
                }
            } else if pressable(row) {
                Button { press(row) } label: { Text(cardWords.resume) }
                    .buttonStyle(.plain).font(.orbitLabel).foregroundStyle(.tint)
                    .disabled(sending)
            }
            #if os(macOS)
            // Web's order and weight: the chat is the last press, and the one drawn as a button.
            if !isPause && ExceptionCards.markable(row) {
                markHandledButton().frame(minHeight: Self.quietPressHeight)
            }
            Button { console.startOwnerItemReply(row, isPause: isPause) } label: { Text(Approvals.chatAction) }
                .cardAction(.secondary)
                .disabled(sending || ExceptionCards.chatRefusal(row) != nil)
            if let refusal = ExceptionCards.chatRefusal(row) {
                Text(refusal).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                    .frame(minHeight: Self.quietPressHeight)
            }
            #else
            Button {
                PlatformHaptics.tap()
                console.startOwnerItemReply(row, isPause: isPause)
            } label: {
                Text(l10n.t(OrbitL10n.Sessions.ownerRequestChat))
            }
            .buttonStyle(.plain)
            .font(.orbitLabel)
            .foregroundStyle(.tint)
            .disabled(sending)
            if !isPause && ExceptionCards.markable(row) {
                markHandledButton()
            }
            #endif
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// One door and the line that says what pressing it does. On a phone the line goes UNDER the
    /// press; on a Mac it sits beside it, in the browser's own two shapes for this row (its
    /// `project-open-item-door` grid stacks under 600px and pairs them above it).
    @ViewBuilder private func doorRow<Content: View>(_ consequence: String,
                                                     @ViewBuilder _ button: () -> Content) -> some View {
        #if os(iOS)
        VStack(alignment: .leading, spacing: 3) {
            button()
            // Captions are 12pt on a phone (board owner-card-ios-text, rule 3).
            Text(consequence)
                .font(.caption).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        #else
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            button()
                .layoutPriority(1)
            Text(consequence)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        #endif
    }

    /// The card's heading slot: how it became the owner's, or the item's own title — the line the
    /// browser draws in its head, above everything the body says.
    @ViewBuilder private func heading(_ row: ProjectOpenItemRow) -> some View {
        Text(ExceptionCards.headingLine(row, l10n: l10n))
            .font(.orbitProse)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// What happened, in the rows of mock 5's fact block — or, for an item whose payload this build
    /// cannot read, in the two lines it drew before the rows existed: what escalated, and the fact
    /// that opened it.
    ///
    /// The rows are `ExceptionCards.facts`, which is the browser's `ItemFactRows` field for field,
    /// and the card draws the block INSTEAD of those lines — not above them. The block's first row
    /// is what the item is about, so the title beside it would print the same task twice.
    @ViewBuilder private func factBlock(_ row: ProjectOpenItemRow) -> some View {
        switch ExceptionCards.facts(row, review: Self.drawsReview, l10n: l10n) {
        case .detailLine(let line):
            VStack(alignment: .leading, spacing: 4) {
                if let subject = ExceptionCards.subject(row) {
                    Text(subject)
                        .font(.orbitProse)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if !line.isEmpty {
                    Text(line)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        case .rows(let block):
            VStack(alignment: .leading, spacing: 4) {
                ForEach(block.rows, id: \.label) { fact in
                    factRow(fact)
                    // The failed check's own log, directly under the row it belongs to — the
                    // browser draws it inside the Check row's own fragment, and a block that drew
                    // it after every row put the log under a fact it did not come from.
                    if let tail = fact.logTail { logTail(tail) }
                }
            }
        }
        if row.baseline != nil {
            DisclosureGroup(LandingCheckCopy.Words(l10n).viewHeld) {
                ForEach(row.heldTaskIds, id: \.self) { id in
                    Link(id, destination: URL(string: "orbit-task:\(id)")!).font(.orbitLabel)
                }
            }
        }

    }

    /// The rerun or observation handling the item while it is in flight (§4.7 H1, §10.8) — the
    /// browser's `ItemHandlingRows`: `Handling` and its line, then the reason it was asked with, in
    /// the fact block's own row shape. An observation names the project's main branch, which the
    /// console's read of the project carries.
    @ViewBuilder private func handlingBlock(_ row: ProjectOpenItemRow) -> some View {
        let rows = ExceptionCards.handlingRows(
            row, main: console.projectDone?.main ?? RunSettings.defaultMainBranch, l10n: l10n)
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(rows, id: \.label) { fact in factRow(fact) }
            }
        }
    }

    #if os(macOS)
    /// Wide enough for "Superseded", which only the Mac's settled card draws.
    private static let factLabelWidth: CGFloat = 76
    private static let drawsReview = true
    #else
    private static let drawsReview = false
    private static let factLabelWidth: CGFloat = 62
    #endif

    /// One row of the fact block: the mock's label column and the value beside it, in the faces the
    /// model gave each run — the browser's own two spans (`project-open-item-mono` on a command,
    /// `project-open-item-bad` on a check's verdict). A row of one string could only be all one
    /// font and one colour, which is how the check row used to be drawn.
    ///
    /// `newer` ends the value with the way to the item that took this one's place.
    private func factRow(_ fact: ExceptionCards.FactRow, newer: String? = nil) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(fact.label)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(width: Self.factLabelWidth, alignment: .leading)
            VStack(alignment: .leading, spacing: 4) {
                // Every run wears its own font rather than one font on the joined text: a modifier
                // applied after the concatenation would set one face for the whole row, which is
                // exactly what this row stopped being.
                fact.runs.map { run in
                    switch run.face {
                    case .plain: return Text(run.text).font(.orbitLabel)
                    case .mono:  return Text(run.text).font(.orbitMono)
                    case .bad:   return Text(run.text).font(.orbitLabel).foregroundColor(.red)
                    }
                }.reduce(Text("")) { $0 + $1 }
                    .followed(by: newer == nil ? nil : newItemLink)
                    .environment(\.openURL, OpenURLAction { url in
                        guard let newer, url == Self.newItemURL else { return .discarded }
                        console.revealItem(newer)
                        return .handled
                    })
                    .lineLimit((fact.value.count > 120 || fact.value.contains("\n"))
                               && !expandedFacts.contains(fact.label) ? 3 : nil)
                    // The wrapped prose is the row's whole point — a sentence that ran off the
                    // right edge and ended in "…" says less than the row it replaced did. Without
                    // this the HStack lays the value out at its ideal (single-line) width and
                    // truncates it, which is what the Check row did on the probe's own capture.
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)
                if fact.value.count > 120 || fact.value.contains("\n") {
                    Button(expandedFacts.contains(fact.label) ? l10n.t(OrbitL10n.Common.showLess) : l10n.t(OrbitL10n.Sessions.approvalShowDetails)) {
                        if expandedFacts.contains(fact.label) { expandedFacts.remove(fact.label) }
                        else { expandedFacts.insert(fact.label) }
                    }
                    .buttonStyle(.plain).font(.orbitLabel)
                }
            }
        }
    }

    private static let newItemURL = URL(string: "orbit-open-item:newer")!
    private var newItemLink: Text {
        var link = AttributedString(cardWords.seeTheNewItem)
        link.link = Self.newItemURL
        link.foregroundColor = Self.fixingInk
        return Text(" · ").font(.orbitLabel) + Text(link).font(.orbitLabel)
    }

    /// The tail of a failed check's output, folded from the END — which is where the reason a check
    /// is red always is. Folded in the view rather than in the model: what the block carries is the
    /// lines and how many the fold keeps back, and whether they are on screen yet is this card's.
    private func logTail(_ tail: ExceptionCards.CheckTail) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text((expandedTail ? tail.lines : tail.shown).joined(separator: "\n"))
                .font(.orbitMono)
                .lineLimit((tail.more(l10n) != nil || tail.shown.joined(separator: "\n").count > 120)
                           && !expandedTail ? 6 : nil)
                // A tail is lines: clipped to one, the fold told the reader nothing.
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 8).padding(.vertical, 6)
                .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 6))
            if tail.more(l10n) != nil || tail.shown.joined(separator: "\n").count > 120 {
                Button(expandedTail ? l10n.t(OrbitL10n.Common.showLess)
                                    : (tail.more(l10n) ?? l10n.t(OrbitL10n.Sessions.approvalShowDetails))) {
                    expandedTail.toggle()
                }
                .buttonStyle(.plain).font(.orbitLabel).foregroundStyle(.tint)
            }
        }
    }

    /// One press, in the weight the card gave it (mock 7 方案 B) and under it the line the model
    /// wrote about what pressing it does. A door this client has no press for — `Cancel task` on a
    /// phone — draws nothing at all, consequence line included, which is the rule the card has always
    /// followed: a control that goes nowhere is worse than no control.
    @ViewBuilder private func cardPressDoor(_ cardPress: ExceptionCards.CardPress,
                                            row: ProjectOpenItemRow) -> some View {
        if let make = makePress(cardPress, row: row) {
            doorRow(cardPress.consequence) {
                weighted(cardPress.tier, tint: cardPress.action == .abandon ? .red : nil,
                         danger: cardPress.action == .cancelTask) {
                    Button(action: make) {
                        #if os(iOS)
                        // A link is a link-blue word at the start of its line, never centred grey
                        // words across the card (board owner-card-ios-text, rule 3).
                        if cardPress.tier == .link {
                            Text(cardPress.label)
                        } else {
                            Text(cardPress.label).approvalActionLabel()
                        }
                        #else
                        Text(cardPress.label).approvalActionLabel()
                        #endif
                    }
                }
                .disabled(sending)
            }
        }
    }

    /// What one door's press does, or nil for a door this client cannot make from here — the
    /// row's own addresses, re-read rather than the ones the press was rendered from, so a card
    /// that raced a read cannot hand out an address the row no longer carries.
    private func makePress(_ cardPress: ExceptionCards.CardPress,
                           row: ProjectOpenItemRow) -> (() -> Void)? {
        switch cardPress.action {
        case .askCoordinatorAgain:
            guard pressable(row) else { return nil }
            return { press(row) }
        case .openTaskSession:
            // The way onto the work the item is about — the attempt that opened it, or the task
            // when that attempt has no session left. The app's own door for both ids, the one the
            // delivery card's links open and both shells route.
            guard let url = ExceptionCards.openTaskSessionLink(row) else { return nil }
            return { PlatformHaptics.tap(); openURL(url) }
        case .retry:
            // `Run it again` (§4.7 H1, T5): the owner's own route through the browser's same pair —
            // a candidate's check re-run when the item names one, a failed landing's retry
            // otherwise. The reason the door requires is the item's own sentence about the failure.
            guard ExceptionCards.addressed(row, .retry) else { return nil }
            return { retry(row) }
        case .review:
            // Only where the merge card is HERE: reviewing means reading that card, and a press
            // that scrolled to a card which was never mounted is the dead link the account owner
            // found (2026-10-02). `ExceptionCards.drawn` was told the same thing by the console, so
            // a drawn Review is one whose card is on screen.
            guard let promotionID = row.promotionId,
                  console.mergeCardPromotionID == promotionID else { return nil }
            return { PlatformHaptics.tap(); console.revealPromotionCard(promotionID) }
        case .abandon:
            // §4.6 X-E5's lead: end the attempt whose runner stopped reporting (J-T10).
            guard ExceptionCards.addressed(row, .abandon) else { return nil }
            return { abandon(row) }
        case .accept:
            // §10.8: the owner's one door on work that reached main without their confirmation. No
            // second confirmation — nothing is reverted or re-run, and the line beside the press
            // says what it records.
            guard ExceptionCards.addressed(row, .accept) else { return nil }
            return { accept(row) }
        case .observe:
            // §10.8: look at the line again — after the reason the door requires, asked in place.
            return { PlatformHaptics.tap(); observing = true }
        #if os(macOS)
        case .cancelTask:
            guard ExceptionCards.addressed(row, .cancelTask) else { return nil }
            return { cancelling = row }
        #endif
        default:
            return nil
        }
    }

    /// The Accept press: no second press while it is on its way, and the receipt once the door took
    /// it — the read that follows publishes the item gone.
    private func accept(_ row: ProjectOpenItemRow) {
        guard !sending else { return }
        PlatformHaptics.tap()
        sending = true
        Task {
            if await console.acceptItem(row) { receipt = cardWords.accepted }
            sending = false
        }
    }

    /// The Abandon press: no second press while it is on its way, and the console re-reads what
    /// the card was drawn from.
    private func abandon(_ row: ProjectOpenItemRow) {
        guard !sending else { return }
        PlatformHaptics.tap()
        sending = true
        Task {
            await console.abandonIntegration(row)
            sending = false
        }
    }

    /// The weight a press is drawn in (mock 7 方案 B). Two button styles and one quiet link, and the
    /// style is the only thing the tier decides here: WHICH presses exist, and in what order, is
    /// `ExceptionCards.presses` — the browser's own rule, so the two cards cannot disagree.
    @ViewBuilder private func weighted<V: View>(_ tier: ExceptionCards.PressTier,
                                                tint: Color? = nil, danger: Bool = false,
                                                @ViewBuilder _ button: () -> V) -> some View {
        #if os(macOS)
        button().exceptionPress(tier, danger: danger || tint == .red)
        #else
        if tier == .primary {
            // Abandon leads X-E5 in the board's solid red; every other leading door wears the
            // accent. The tint is the style's, not a second button.
            button().buttonStyle(.borderedProminent).tint(tint ?? .accentColor)
        } else if tier == .link {
            button().buttonStyle(.plain).font(.orbitLabel).foregroundStyle(tint ?? .accentColor)
        } else {
            button().buttonStyle(.bordered)
        }
        #endif
    }

    /// The owner's own ending: the press, and the reason it is not allowed to go without (§4.7).
    ///
    /// Opening the field keeps whatever reason is already in it: a press that was refused, or a
    /// panel the reader closed to look at the card again, must not cost them the sentence they
    /// typed. The draft is cleared where it is spent — on the door taking it — not here.
    private func markHandledButton() -> some View {
        Button {
            PlatformHaptics.tap()
            askingToHandle = true
        } label: {
            #if os(iOS)
            Text(cardWords.markHandled)
            #else
            Text(cardWords.markHandled).approvalActionLabel()
            #endif
        }
        #if os(iOS)
        .buttonStyle(.plain)
        .font(.orbitLabel)
        .foregroundStyle(.tint)
        #else
        .exceptionPress(.link)
        #endif
        .disabled(sending)
    }

    /// The reason the ending requires, asked for in place (§4.7, mock 7 方案 B — the browser's
    /// dialog, drawn here as the panel the sibling record-as-done card asks its own note in).
    ///
    /// The confirm waits for a reason: empty is not a press, and the door would refuse one. That is
    /// a rule about what is sent as much as about the button, so `markHandled` holds the same line
    /// — a disabled control is not a rule.
    @ViewBuilder private func markHandledPanel() -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(cardWords.markHandledTitle)
                .font(.orbitProse.weight(.semibold))
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(cardWords.markHandledBody)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            TextField(cardWords.markHandledReason, text: $reason, axis: .vertical)
                .lineLimit(2...5)
                .font(.orbitProse)
                .textFieldStyle(.roundedBorder)
                .disabled(sending)
                // The door's own ceiling (`markHandledMaxLength`, the browser's `maxLength`): the
                // field stops where the server's validation would, so nothing the reader types is
                // taken and then refused for its length.
                .onChange(of: reason) { _, typed in
                    if typed.count > ExceptionCards.markHandledMaxLength {
                        reason = String(typed.prefix(ExceptionCards.markHandledMaxLength))
                    }
                }
            HStack(spacing: 8) {
                Button {
                    askingToHandle = false
                } label: {
                    Text(l10n.t(OrbitL10n.Common.back)).approvalActionLabel()
                }
                .buttonStyle(.bordered)
                .disabled(sending)
                Button {
                    markHandled()
                } label: {
                    Text(cardWords.markHandled).approvalActionLabel()
                }
                .buttonStyle(.borderedProminent)
                .disabled(sending || ExceptionCards.markHandledRequest(reason) == nil)
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 8))
        .overlay {
            RoundedRectangle(cornerRadius: 8).strokeBorder(Color.primary.opacity(0.12))
        }
    }

    /// Whether the door would take the press from here. Both are the server's own list, so a
    /// button that is drawn is a button whose press lands: a project with no live coordinator
    /// draws no "Ask the coordinator again", and a pause with no episode draws no "Resume".
    private func pressable(_ row: ProjectOpenItemRow) -> Bool {
        isPause ? ExceptionCards.resumable(row) : ExceptionCards.askable(row)
    }

    /// The ending holds the same line the door does: a reason the server would refuse is not a press,
    /// so the field is what is on screen and nothing is sent (`markItemHandled` guards it too).
    ///
    /// The draft is cleared only when the door TOOK it — on success — and the panel closes with it.
    /// A refusal leaves both the panel and the words where they were, which is where the reader can
    /// read what the server said and answer it, rather than losing the sentence with the question.
    private func markHandled() {
        guard case .open(let row) = standing,
              ExceptionCards.markHandledRequest(reason) != nil else { return }
        PlatformHaptics.tap()
        sending = true
        Task {
            if await console.markItemHandled(row, note: reason) != nil {
                receipt = cardWords.handled
                reason = ""
                askingToHandle = false
            }
            sending = false
        }
    }

    /// Run the work the item is about again (§4.7 H1, T5) — through the console, which owns the
    /// credential, chooses the route the row names (a candidate's check or a task's landing) and
    /// re-reads the item list afterwards: what a rerun leaves is the item being handled, which is
    /// that read's to say.
    private func retry(_ row: ProjectOpenItemRow) {
        guard !sending else { return }
        PlatformHaptics.tap()
        sending = true
        Task {
            await console.retryIntegration(row)
            sending = false
        }
    }

    /// The press re-reads what the button was rendered from (`returnEscalatedItem` /
    /// `resumeFuse` re-read the item list), so a race between a render and a tap cannot hand back
    /// an item somebody else already moved.
    private func press(_ row: ProjectOpenItemRow) {
        guard !sending, pressable(row) else { return }
        PlatformHaptics.tap()
        sending = true
        Task {
            if isPause {
                if await console.resumeFuse(row) != nil { receipt = cardWords.resumed }
            } else {
                if await console.returnEscalatedItem(row) != nil { receipt = cardWords.returned }
            }
            sending = false
        }
    }
}

/// The one merge a person is asked to confirm: this project's branch into main (§3.6, mock 4).
///
/// Four states and one card, because they are one thing happening: it is ready and waiting on you,
/// it is landing on its own, it landed, or it cannot land yet. What the card says in each is
/// `PromotionCards` — the same answers `OwnerItemCardsTests` holds to mock 4 — and what it offers
/// is what the door would take: only a READY candidate may be confirmed (§3.3), so every other
/// state's button is disabled rather than lit and refused.
///
/// WHERE IT LIVES (owner decision 2026-10-06). The card is on the project's sessions page, under its
/// progress card (`ProjectMergeCardView`). The coordinator conversation keeps one line where each
/// moment happened (`PromotionEventLine`, `PromotionReceiptLine`), and both places open the same
/// review below, which reads whichever host opened it through `PromotionReviewSource`.
/// Work that reached the branch without the owner's confirmation (§10.7), while it waits on them —
/// the browser's `LandedItemCard`. Nothing failed, so it is not the amber exception chrome: a neutral
/// card with a small amber status, the work's name as its heading, the commit and a way into its
/// session, then one hairline and the decision — Accept beside Chat about this, which is how a revert
/// is asked for — with whose it is and for how long.
struct LandedItemCard: View {
    @Environment(\.l10n) private var l10n
    private var cardWords: ExceptionCards.Words { .init(l10n) }
    let row: ProjectOpenItemRow
    let sessionLink: URL?
    let canAccept: Bool
    let sending: Bool
    let accept: () -> Void
    let chat: () -> Void

    @Environment(\.openURL) private var openURL

    var body: some View {
        let parts = ExceptionCards.landedTitleParts(row.title, l10n: l10n)
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                (Text(Image(systemName: "arrow.triangle.merge")) + Text(" " + parts.status))
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Text(cardWords.provenance)
                    .font(.orbitMicroLabel.weight(.semibold))
                    .tracking(0.6)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 5))
                    .help(cardWords.provenanceTitle)
            }
            Text(parts.subject)
                #if os(iOS)
                .font(.orbitHeading(3))
                #else
                .font(.orbitHeading(1).weight(.semibold))
                #endif
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 10)
            facts.padding(.top, 6)
            Divider().padding(.vertical, 14)
            Text(ExceptionCards.requiredAction(row, l10n: l10n))
                .font(.orbitProse)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            foot.padding(.top, 14)
        }
        .padding(ApprovalMetrics.padding + 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.background, in: RoundedRectangle(cornerRadius: ApprovalMetrics.radius + 2))
        .overlay {
            RoundedRectangle(cornerRadius: ApprovalMetrics.radius + 2)
                .strokeBorder(Color.secondary.opacity(0.25))
        }
    }

    /// The receipt — the commit on the branch and how Orbit knows — and the way into its session:
    /// side by side where there is room, the link under it on a phone.
    @ViewBuilder private var facts: some View {
        #if os(iOS)
        VStack(alignment: .leading, spacing: 4) {
            receipt
            sessionButton
        }
        #else
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            receipt
            Spacer(minLength: 0)
            sessionButton
        }
        #endif
    }

    @ViewBuilder private var receipt: some View {
        if !row.detailLine.isEmpty {
            Text(row.detailLine)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private var sessionButton: some View {
        if let sessionLink {
            Button {
                PlatformHaptics.tap()
                openURL(sessionLink)
            } label: {
                (Text(ExceptionCards.actionLabel(row, .openTaskSession, l10n: l10n) ?? l10n.t(OrbitL10n.Sessions.approvalOpenTaskSession))
                    + Text(" ") + Text(Image(systemName: "arrow.right")))
                    .font(.orbitLabel.weight(.semibold))
            }
            .buttonStyle(.plain)
            .foregroundStyle(.tint)
            #if os(iOS)
            .frame(minHeight: 44, alignment: .leading)
            #endif
        }
    }

    /// Accept and Chat about this, then whose it is: on one row on macOS, the two presses sharing a
    /// row over the owner line on a phone — stacked when the text is too large for two side by side.
    @ViewBuilder private var foot: some View {
        #if os(iOS)
        VStack(alignment: .leading, spacing: 12) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { presses(inRow: true) }
                VStack(spacing: 10) { presses() }
            }
            owner
        }
        #else
        HStack(alignment: .center, spacing: 10) {
            presses()
            Spacer(minLength: 12)
            owner
        }
        #endif
    }

    @ViewBuilder private func presses(inRow: Bool = false) -> some View {
        if canAccept {
            Button(action: accept) {
                Text(ExceptionCards.actionLabel(row, .accept, l10n: l10n) ?? l10n.t(OrbitL10n.Sessions.approvalAccept)).approvalActionLabel()
            }
            .buttonStyle(.borderedProminent)
            #if os(iOS)
            .controlSize(.large)
            #endif
            .disabled(sending)
        }
        Button(action: chat) {
            Label(l10n.t(OrbitL10n.Sessions.ownerRequestChat), systemImage: "bubble.left").approvalActionLabel()
        }
        .buttonStyle(.bordered)
        #if os(iOS)
        .labelStyle(.titleAndIcon)
        .controlSize(.large)
        .fixedSize(horizontal: inRow, vertical: false)
        #endif
        .disabled(sending)
    }

    private var owner: some View {
        Text(ExceptionCards.ownerLine(row, l10n: l10n))
            .font(.orbitLabel).foregroundStyle(.secondary)
            .lineLimit(1)
    }
}

struct PromotionReviewTarget: Identifiable {
    let id: String
}

/// A merge's record, opened from its line in the conversation or its row on the sessions page.
struct PromotionReceiptTarget: Identifiable {
    let promotion: ProjectPromotionView
    var id: String { promotion.promotionId }
}

private struct OpenPromotionReviewKey: EnvironmentKey {
    static let defaultValue = EquatableAction<String>(id: "default") { _ in }
}

private struct OpenPromotionReceiptKey: EnvironmentKey {
    static let defaultValue = EquatableAction<ProjectPromotionView>(id: "default") { _ in }
}

extension EnvironmentValues {
    var openPromotionReview: EquatableAction<String> {
        get { self[OpenPromotionReviewKey.self] }
        set { self[OpenPromotionReviewKey.self] = newValue }
    }

    var openPromotionReceipt: EquatableAction<ProjectPromotionView> {
        get { self[OpenPromotionReceiptKey.self] }
        set { self[OpenPromotionReceiptKey.self] = newValue }
    }
}

/// What the review reads and presses, from whichever host opened it: the coordinator's console, or
/// the project's sessions page (`ProjectMergeModel`). One sheet for both, so the merge is answered
/// the same way wherever the owner meets it.
@MainActor
protocol PromotionReviewSource: AnyObject {
    func promotionStanding(_ promotionID: String) -> ProjectPromotionView?
    /// The project's open items, or nil until the read has come back: a blocked candidate's holder
    /// is one of them, and none is somebody too (`PromotionCards.holder`).
    var promotionOpenItems: ProjectOpenItemsView? { get }
    /// The project's current landings, for the row that names what is in front of a blocked
    /// candidate (`PromotionCards.blockedByLine`). Empty where the host has not read them, and the
    /// row is then absent rather than wrong.
    var promotionLandings: [ProjectLandTask] { get }
    var criteriaMet: (met: Int, total: Int)? { get }
    /// The project's open blockers: the Mac's review names the ones its tasks bring in.
    var promotionBlockers: [ProjectBlocker] { get }
    func refreshPromotion() async
    func confirmMergeToMain(_ view: ProjectPromotionView) async -> String?
    func declineMergeToMain(_ view: ProjectPromotionView) async -> String?
    func cancelMergeToMain(_ view: ProjectPromotionView) async -> String?
}

extension ConsoleModel: PromotionReviewSource {
    var promotionOpenItems: ProjectOpenItemsView? { openItems }
    var promotionBlockers: [ProjectBlocker] { projectBlockers }

    func refreshPromotion() async {
        await refreshRulerQuestions(force: true)
    }
}

/// A candidate's one line in the coordinator conversation, where the card used to be drawn: the
/// card is on the project's sessions page now (owner decision 2026-10-06). The line says the same
/// state in the same words (`PromotionCards.eventLine`) and opens the same review, which is also
/// the way in on the Mac, where there is no sessions page.
private struct PromotionEventLine: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.openPromotionReview) private var openReview
    let console: ConsoleModel
    let promotionID: String

    var body: some View {
        let line = PromotionCards.eventLine(console.promotionStanding(promotionID), l10n: l10n)
        Button { openReview(promotionID) } label: {
            HStack(spacing: 6) {
                Image(systemName: symbol(line.tone))
                Text(line.text).lineLimit(2).multilineTextAlignment(.leading)
                if line.tone == .needsYou {
                    Text("· \(PromotionCards.Words(l10n).review)").foregroundStyle(Color.accentColor)
                }
                Image(systemName: "chevron.right")
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(line.tone == .needsYou ? Color.accentColor : Color.secondary)
            }
            .font(.orbitLabel.weight(line.tone == .quiet ? .regular : .semibold))
            .foregroundStyle(ink(line.tone))
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(ink(line.tone).opacity(line.tone == .quiet ? 0.1 : 0.13), in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity)
        .accessibilityHint(l10n.t(OrbitL10n.Sessions.approvalMergeOpensReview))
    }

    private func symbol(_ tone: PromotionCards.EventTone) -> String {
        switch tone {
        case .needsYou, .quiet: return "arrow.triangle.merge"
        case .working: return "arrow.triangle.2.circlepath"
        case .blocked: return "exclamationmark.triangle.fill"
        }
    }

    private func ink(_ tone: PromotionCards.EventTone) -> Color {
        switch tone {
        case .needsYou, .blocked: return .orange
        case .working: return .accentColor
        case .quiet: return .secondary
        }
    }
}

/// Hosted by the console and by the sessions page, so recycling or removing the row that opened it
/// cannot dismiss the review.
struct PromotionReviewSheet: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss
    let source: any PromotionReviewSource
    let promotionID: String
    #if os(macOS)
    /// Why the candidate asks, and the way to stop it asking: How it runs, on the project's page.
    var askReason: String? = nil
    var onLetAgentPush: (() -> Void)? = nil
    /// What a blocked candidate still offers, as web's card does: a message to the coordinator about it, and the way to
    /// where it is being handled — the item's card in the coordinator's conversation, or that conversation.
    var onChat: ((ProjectPromotionView, ProjectOpenItemRow?) -> Void)? = nil
    var onSeeException: ((ProjectOpenItemRow) -> Void)? = nil
    var onOpenCoordinator: (() -> Void)? = nil
    #endif
    @State private var acting = false
    @State private var actionError: String?

    private var view: ProjectPromotionView? { source.promotionStanding(promotionID) }

    /// Who holds this candidate, off the project's read: the item filed for it — whose problem the
    /// block is, and since when — or nobody, once the read has come back without one. Unread before
    /// that read lands, and the card then says who state D means and stops, which is what it did
    /// before the press carried the sentence at all.
    private var holder: OwnerItemStanding {
        PromotionCards.holder(of: promotionID, in: source.promotionOpenItems)
    }

    #if os(macOS)
    /// Web's review dialog: the question as its title, the rows, then the answers under a rule.
    var body: some View {
        let view = self.view
        let stage = view.flatMap(PromotionCards.stage)
        MacReviewWindow(title: view.map { PromotionCards.title($0, l10n: l10n) } ?? PromotionCards.Words(l10n).supersededTitle) {
            if let view, stage != nil {
                MacPromotionRows(rows: PromotionReviewRows.rows(
                    view, item: held, landings: source.promotionLandings,
                    criteriaMet: source.criteriaMet, blockers: source.promotionBlockers, l10n: l10n))
            } else {
                Text(PromotionCards.Words(l10n).superseded).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2)
            }
        } foot: {
            if let view, let stage, stage != .merged {
                if stage == .askingYou, let askReason { reasonBox(askReason) }
                if let actionError {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(l10n.t(OrbitL10n.Projects.promoteNotMerged,
                                    ["source": .text(PromotionCards.shortRef(view.sourceRef))])).fontWeight(.semibold)
                        Text(actionError)
                    }
                    .font(.orbitNote).foregroundStyle(OrbitTokens.Palette.error)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 14).padding(.bottom, 10)
                }
                Rectangle().fill(OrbitTokens.Palette.warningBorder).frame(height: 1)
                VStack(alignment: .leading, spacing: 8) { actions(view) }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14).padding(.vertical, 10)
            }
        }
        .task { await source.refreshPromotion() }
    }

    /// Why a merge into main asks, and the way to stop it asking.
    private func reasonBox(_ reason: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(reason).foregroundStyle(OrbitTokens.Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
            if let onLetAgentPush {
                Button(PromotionCards.Words(l10n).letAgentPushInstead) { leave(onLetAgentPush) }
                    .buttonStyle(.plain).foregroundStyle(OrbitTokens.Palette.brand)
            }
        }
        .font(.orbitNote)
        .padding(.horizontal, 24).padding(.bottom, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    #else
    var body: some View {
        let view = self.view
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                    Text(PromotionCards.Words(l10n).provenance)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                    if let view, PromotionCards.stage(view) != nil {
                        if PromotionCards.stage(view) != .askingYou {
                            CardRow(label: l10n.t(OrbitL10n.Sessions.approvalMergeBranch), value: PromotionCards.shortRef(view.sourceRef))
                        }
                        switch PromotionCards.stage(view) {
                        case .askingYou:  askingYou(view)
                        case .merging:    merging(view)
                        case .merged:     merged(view)
                        case .blocked:    blocked(view)
                        case .none:       EmptyView()
                        }
                    } else {
                        Text(PromotionCards.Words(l10n).superseded)
                            .font(.orbitProse).foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
                .textSelection(.enabled)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if acting || actionError != nil || PromotionCards.stage(view) == .askingYou
                    || PromotionCards.stage(view) == .merging || PromotionCards.stage(view) == .blocked {
                    VStack(spacing: ApprovalMetrics.spacing) {
                        Divider()
                        if let actionError {
                            Text(actionError).font(.orbitLabel).foregroundStyle(.red)
                                .lineLimit(3)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        if acting { ProgressView(l10n.t(OrbitL10n.Sessions.transcriptWorking)).font(.orbitLabel) }
                        if let view { actions(view) }
                    }
                    .padding(.horizontal).padding(.bottom)
                    .background(.bar)
                }
            }
            .navigationTitle(view.map { PromotionCards.previewTitle($0, l10n: l10n) } ?? PromotionCards.Words(l10n).supersededTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(l10n.t(OrbitL10n.Common.close), systemImage: "xmark") { dismiss() }
                        .labelStyle(.iconOnly)
                }
            }
        }
        .task { await source.refreshPromotion() }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    /// A: what is being merged, what was run on it, and what will land.
    private func askingYou(_ view: ProjectPromotionView) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            CardRow(label: l10n.t(OrbitL10n.Sessions.approvalMergeBranch), value: PromotionCards.branchLine(view, l10n: l10n))
            PromotionTasksRow(label: l10n.t(OrbitL10n.Sessions.approvalBatchTasks), summary: PromotionCards.tasksLine(view, l10n: l10n),
                              titles: view.tasks.map(\.title))
            CardRow(label: l10n.t(OrbitL10n.Sessions.approvalMergeChecks), value: PromotionCards.checksLine(view, l10n: l10n))
            CardRow(label: RunSettings.mainBranchName(view.upstreamRef),
                    value: PromotionCards.upstreamLine(view, l10n: l10n))
            if let met = source.criteriaMet,
               let line = PromotionCards.criteriaLine(met: met.met, of: met.total, l10n: l10n) {
                CardRow(label: l10n.t(OrbitL10n.Sessions.approvalMergeCriteria), value: line)
            }
            CardRow(label: l10n.t(OrbitL10n.Sessions.approvalMergeLands), value: PromotionCards.landsLine(view, l10n: l10n))
            if let files = view.filesChanged {
                // A count rather than a button: this client has no diff view, and a press that
                // opens nothing is worse than a line that says how big the merge is.
                CardRow(label: l10n.t(OrbitL10n.Sessions.approvalMergeChanges), value: l10n.t(OrbitL10n.Common.shareFilesCount, ["count": .number(files)]))
            }
            if let asked = PromotionCards.askedLine(view, l10n: l10n) {
                Text(asked)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
    #endif

    #if os(macOS)
    /// Closes the review before what a press opens is brought into view.
    private func leave(_ action: () -> Void) {
        dismiss()
        action()
    }

    private var held: ProjectOpenItemRow? {
        if case .open(let row) = holder { return row }
        return nil
    }

    @ViewBuilder private func blockedActions(_ view: ProjectPromotionView) -> some View {
        let refusal = held.flatMap { ExceptionCards.chatRefusal($0, l10n: l10n) }
        ApprovalActions {
            if let resolving = PromotionCards.resolvingLine(holder, l10n: l10n) {
                Button {} label: {
                    HStack(spacing: 6) {
                        if PromotionCards.resolvingSpins(holder) { ProgressView().controlSize(.mini) }
                        Text(resolving)
                    }
                }
                .cardAction(.primary).disabled(true)
            }
            if let onChat {
                Button(l10n.t(OrbitL10n.Sessions.ownerRequestChat)) { leave { onChat(view, held) } }
                    .cardAction(.secondary).disabled(refusal != nil)
                    .accessibilityIdentifier("promotion-chat")
            }
            // Only an item that is the owner's has a card in the conversation to go to.
            if let onSeeException, let held, held.assignee == .owner {
                Button(PromotionCards.Words(l10n).seeTheException) { leave { onSeeException(held) } }
                    .buttonStyle(.plain).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.brand)
            } else if let onOpenCoordinator {
                Button(PromotionCards.Words(l10n).openCoordinator) { leave(onOpenCoordinator) }
                    .buttonStyle(.plain).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.brand)
            }
            Spacer(minLength: 0)
        }
        if let refusal {
            Text(refusal).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
    #endif

    #if os(iOS)
    /// B: it is landing, and the reader may walk away.
    private func merging(_ view: ProjectPromotionView) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            CardRow(label: l10n.t(OrbitL10n.Sessions.approvalMergeStatus), value: PromotionCards.mergingStatusLine(view, l10n: l10n))
            CardRow(label: l10n.t(OrbitL10n.Sessions.lineYou), value: PromotionCards.Words(l10n).nothingToDo)
        }
    }

    /// C: the receipt — and, for a merge Orbit made by itself, how to take it back.
    private func merged(_ view: ProjectPromotionView) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            CardRow(label: l10n.t(OrbitL10n.Sessions.approvalMergeCommit), value: PromotionCards.mergedLine(view, l10n: l10n))
            PromotionTasksRow(label: PromotionCards.nowOnLabel(view, l10n: l10n),
                              summary: PromotionCards.nowOnMainLine(view, l10n: l10n),
                              titles: view.tasks.map(\.title))
            if let undo = PromotionCards.revertLine(view) {
                CardRow(label: l10n.t(OrbitL10n.Common.undo), value: undo)
            }
        }
    }

    /// D: it cannot land yet. Who has it is NOT a row here any more: it is on the press
    /// (`PromotionCards.resolvingLine`), which is the thing the reader looks at, and saying it
    /// twice was the whole of what this card got wrong (owner decision 2026-09-24).
    ///
    /// What IS a row is who is in FRONT of it, when the project's own line is busy: the same row the
    /// sessions page's card draws, off the same read.
    private func blocked(_ view: ProjectPromotionView) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            CardRow(label: l10n.t(OrbitL10n.Sessions.subagentWhy), value: PromotionCards.blockedLine(view, l10n: l10n))
            if let inFront = PromotionCards.blockedByLine(view, landings: source.promotionLandings, l10n: l10n) {
                CardRow(label: PromotionCards.Words(l10n).blockedByLabel, value: inFront)
            }
        }
    }
    #endif

    /// The presses, per state: confirm and decline while it is yours, cancel while it is landing,
    /// and nothing at all once it has.
    @ViewBuilder private func actions(_ view: ProjectPromotionView) -> some View {
        switch PromotionCards.stage(view) {
        case .askingYou:
            ApprovalActions {
                Button { act { await source.confirmMergeToMain(view) } } label: {
                    #if os(macOS)
                    HStack(spacing: 6) {
                        Text(PromotionCards.mergeTo(RunSettings.mainBranchName(view.upstreamRef), l10n: l10n))
                        Text("⌘⏎").font(.orbitCardFoot).opacity(0.8)
                    }
                    #else
                    Text(PromotionCards.mergeTo(RunSettings.mainBranchName(view.upstreamRef), l10n: l10n))
                        .approvalActionLabel()
                    #endif
                }
                .cardAction(.primary)
                #if os(macOS)
                // The chord rather than the bare key: this press changes main.
                .keyboardShortcut(.return, modifiers: .command)
                #endif
                .disabled(acting || !PromotionCards.confirmable(view))
                Button(role: .cancel) {
                    act {
                        let failure = await source.declineMergeToMain(view)
                        if failure == nil { dismiss() }
                        return failure
                    }
                } label: {
                    Text(PromotionCards.Words(l10n).notNow).approvalActionLabel()
                }
                .cardAction(.secondary)
                .disabled(acting)
                #if os(macOS)
                Spacer(minLength: 8)
                if let asked = PromotionCards.askedLine(view) {
                    Text(asked).font(.orbitCardFoot).foregroundStyle(OrbitTokens.Palette.text3)
                }
                #endif
            }
        case .blocked:
            // The press reads rather than acts: who has the branch and how long they have had it,
            // over the same mark the merging card's own button carries. It stays disabled — the
            // door would refuse a confirm on a blocked candidate — so it is a state, not a press
            // the reader is being told they may not make. With nobody holding it there is nothing
            // to say, and nothing is drawn.
            #if os(macOS)
            blockedActions(view)
            #else
            if let resolving = PromotionCards.resolvingLine(holder, l10n: l10n) {
                ApprovalActions {
                    Button {} label: {
                        HStack(spacing: 6) {
                            if PromotionCards.resolvingSpins(holder) {
                                ProgressView().controlSize(.mini)
                            }
                            Text(resolving)
                        }
                        .approvalActionLabel()
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(true)
                }
            }
            #endif
        case .merging:
            ApprovalActions {
                Button {} label: { Text(PromotionCards.mergingActionLabel(view, l10n: l10n)).approvalActionLabel() }
                    .cardAction(.primary)
                    .disabled(true)
                Button(role: .cancel) { act { await source.cancelMergeToMain(view) } } label: {
                    Text(PromotionCards.Words(l10n).cancel).approvalActionLabel()
                }
                .cardAction(.secondary)
                .disabled(acting || view.execution?.phase == "PUSH")
            }
        case .merged, .none:
            EmptyView()
        }
    }

    private func act(_ run: @escaping () async -> String?) {
        guard !acting else { return }
        PlatformHaptics.tap()
        acting = true
        actionError = nil
        Task {
            actionError = await run()
            acting = false
        }
    }
}

/// The record a merge leaves in the coordinator conversation, at the moment it HAPPENED (§3.6;
/// web's `PromotionReceiptLine`): one line where a card used to sit between two messages. The record
/// itself — the commit, the tasks, what ran on it — opens from it (`PromotionReceiptSheet`), the
/// same sheet the sessions page's timeline row opens.
///
/// A RECORD IS NOT A QUESTION: its one press opens the record, and nothing on it decides anything.
/// Where it lands is the caller's — the console anchors it at `mergedAt` (`PromotionCards.receipts`),
/// the rule the four receipts beside it are drawn by.
private struct PromotionReceiptLine: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.openPromotionReceipt) private var openReceipt
    let promotion: ProjectPromotionView

    var body: some View {
        Button { openReceipt(promotion) } label: {
            HStack(spacing: 6) {
                Text(PromotionCards.receiptLine(promotion, l10n: l10n)).lineLimit(2).multilineTextAlignment(.leading)
                Image(systemName: "chevron.right").font(.orbitMeta.weight(.semibold))
            }
            .font(.orbitLabel)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(Color.secondary.opacity(0.1), in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity)
        .accessibilityHint(l10n.t(OrbitL10n.Sessions.approvalMergeOpensReceipt))
    }
}

/// What a merge put on main, who merged it and when, and what was run on it — read off the terminal
/// row the record carries, never off the candidate the branch is offering now, and never off the
/// project as it stands today. Hosted by whichever page opened it, so a recycled row cannot dismiss
/// it.
struct PromotionReceiptSheet: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss
    let promotion: ProjectPromotionView

    #if os(macOS)
    var body: some View {
        MacReviewWindow(title: PromotionCards.title(promotion, l10n: l10n)) {
            MacPromotionRows(rows: PromotionReviewRows.rows(promotion, l10n: l10n))
        } foot: {}
    }
    #else
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                    Text(PromotionCards.Words(l10n).provenance)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 6) {
                        CardRow(label: l10n.t(OrbitL10n.Sessions.approvalMergeCommit), value: PromotionCards.mergedLine(promotion, l10n: l10n))
                        PromotionTasksRow(label: PromotionCards.nowOnLabel(promotion, l10n: l10n),
                                          summary: PromotionCards.nowOnMainLine(promotion, l10n: l10n),
                                          titles: promotion.tasks.map(\.title))
                        CardRow(label: l10n.t(OrbitL10n.Sessions.approvalMergeChecks), value: PromotionCards.checksLine(promotion, l10n: l10n))
                        CardRow(label: l10n.t(OrbitL10n.Sessions.approvalMergeLanded), value: PromotionCards.landsLine(promotion, l10n: l10n))
                        if let changes = PromotionCards.changesLine(promotion, l10n: l10n) {
                            CardRow(label: l10n.t(OrbitL10n.Sessions.approvalMergeChanges), value: changes)
                        }
                        if let undo = PromotionCards.revertLine(promotion) {
                            CardRow(label: l10n.t(OrbitL10n.Common.undo), value: undo)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
                .textSelection(.enabled)
            }
            .navigationTitle(PromotionCards.title(promotion, l10n: l10n))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(l10n.t(OrbitL10n.Common.close), systemImage: "xmark") { dismiss() }
                        .labelStyle(.iconOnly)
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
    #endif
}

private extension Text {
    func followed(by more: Text?) -> Text { more.map { self + $0 } ?? self }
}

/// The row that names what a merge carries: the count, then each task by its title — the server's
/// `tasks`; a server older than that field gives the count alone.
private struct PromotionTasksRow: View {
    let label: String
    let summary: String
    let titles: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(label)
                .font(.orbitLabel).foregroundStyle(.secondary)
            Text(summary)
                .font(.orbitProse)
                .frame(maxWidth: .infinity, alignment: .leading)
            ForEach(Array(titles.enumerated()), id: \.offset) { _, title in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("•").foregroundStyle(.secondary)
                    Text(title).frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(.orbitLabel)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One labelled line on an owner card: the label in the card's quiet type, the fact beside it. The
/// browser draws these as a `<dl>`; this is the same two columns with the label above on a phone,
/// where a fixed label column would leave a command or a branch name nowhere to go.
private struct CardRow: View {
    let label: String
    let value: String

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(label)
                .font(.orbitLabel).foregroundStyle(.secondary)
            Text(value)
                .font(.orbitProse)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One recorded change of the session's permission mode (board docs/mocks/permission-mode-actual B1): a quiet line with a
/// shield, the sentence saying who or what made the change with the mode's name bold, amber while it is the change behind
/// the gap the Mode capsule shows.
struct PermissionModeLineView: View {
    let line: PermissionModeLine

    /// The board's amber (`--warning`, `--ios-amber` #C2710C): a mode running short of the intent — the Mode capsule's dot
    /// and label, the menu head's lead and the transcript line behind the gap.
    static let gapAmber = Color(red: 0xC2 / 255, green: 0x71 / 255, blue: 0x0C / 255)

    var body: some View {
        let tone = line.gap ? Self.gapAmber : Color.secondary
        Label {
            Text("\(line.before)\(Text(line.mode).fontWeight(.semibold).foregroundStyle(line.gap ? tone : Color.primary.opacity(0.85)))\(line.after)")
        } icon: {
            Image(systemName: "shield")
        }
        .font(.orbitLabel)
        .foregroundStyle(tone)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(line.text)
    }
}
