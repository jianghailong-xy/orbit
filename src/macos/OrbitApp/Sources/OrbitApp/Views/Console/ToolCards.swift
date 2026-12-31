import SwiftUI
import Foundation
import OrbitKit
#if os(macOS)
import AppKit
#endif

struct ToolFailureSummary {
    let tool: String?
    let path: String?
    let reason: String

    /// Tool verification failures arrive as engine stderr, sometimes with the file path and
    /// explanation split over several lines. Extract only the stable summary for the folded card;
    /// the original message remains available when the reader expands it.
    static func parse(_ message: String, l10n: OrbitL10n = OrbitL10n(.en)) -> ToolFailureSummary? {
        let clean = message.replacingOccurrences(of: "\r\n", with: "\n")
        guard let marker = clean.range(of: "error=", options: .caseInsensitive) else { return nil }
        let tail = String(clean[marker.lowerBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
        let rest = String(tail.dropFirst("error=".count))
        let lowerRest = rest.lowercased()
        let tool: String?
        let detail: String
        if let verification = lowerRest.range(of: " verification failed:") {
            let toolEnd = rest.index(rest.startIndex, offsetBy: verification.lowerBound.utf16Offset(in: lowerRest))
            let detailStart = rest.index(rest.startIndex, offsetBy: verification.upperBound.utf16Offset(in: lowerRest))
            let parsedTool = String(rest[..<toolEnd])
            guard !parsedTool.isEmpty else { return nil }
            tool = parsedTool
            detail = String(rest[detailStart...]).trimmingCharacters(in: .whitespacesAndNewlines)
        } else if lowerRest.hasPrefix("failed to parse function arguments") {
            tool = nil
            detail = rest.trimmingCharacters(in: .whitespacesAndNewlines)
        } else {
            // Tool-router failures that are not verification failures still carry the tool name
            // immediately after `error=` (for example `view_image.detail ...`). Keep them on the
            // same compact tool row instead of falling back to a raw red log line.
            let token = rest.split(whereSeparator: { $0 == " " || $0 == "\n" || $0 == ":" }).first
            guard let token, !token.isEmpty else { return nil }
            tool = token.split(separator: ".", maxSplits: 1).first.map(String.init)
            detail = rest.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        var path: String?
        if let worktrees = detail.range(of: "/worktrees/") {
            let afterWorktree = detail[worktrees.upperBound...]
            if let slash = afterWorktree.firstIndex(of: "/") {
                let candidate = afterWorktree[afterWorktree.index(after: slash)...]
                let end = candidate.firstIndex(where: { $0 == ":" || $0 == "\n" || $0 == " " }) ?? candidate.endIndex
                let value = String(candidate[..<end])
                if !value.isEmpty { path = value }
            }
        }

        let lower = detail.lowercased()
        let reason: String
        if lower.hasPrefix("invalid patch:") {
            reason = l10n.t(OrbitL10n.Sessions.transcriptInvalidPatch)
        } else if lower.hasPrefix("failed to find expected lines") {
            reason = l10n.t(OrbitL10n.Sessions.transcriptExpectedLinesNotFound)
        } else if lower.hasPrefix("failed to parse function arguments") {
            reason = detail
        } else if lowerRest.contains("verification failed:") {
            reason = l10n.t(OrbitL10n.Sessions.transcriptPatchVerificationFailed)
        } else {
            reason = detail
        }
        return ToolFailureSummary(tool: tool, path: path, reason: reason)
    }
}

struct ToolFailureCardView: View {
    @Environment(\.l10n) private var l10n
    let message: String
    let summary: ToolFailureSummary
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 7) {
                Image(systemName: "chevron.right")
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.tertiary)
                    .rotationEffect(.degrees(expanded ? 90 : 0))
                Image(systemName: "wrench.and.screwdriver")
                    .font(.orbitMeta)
                    .foregroundStyle(.red)
                    .frame(width: 20, height: 20)
                    .background(Color.red.opacity(0.14), in: RoundedRectangle(cornerRadius: 5))
                Text(summary.tool ?? l10n.t(OrbitL10n.Sessions.transcriptToolCall))
                    .font(.orbitMono.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Text(l10n.t(OrbitL10n.Sessions.transcriptFailed))
                    .font(.orbitLabel)
                    .foregroundStyle(.red)
                    .lineLimit(1)
                ToolStatusGlyph(status: .error)
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
            .onTapGesture { expanded.toggle() }
            if let path = summary.path {
                Text(path)
                    .font(.orbitMonoFine)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.head)
                    .padding(.leading, 58)
                    .textSelection(.enabled)
            }
            Text(summary.reason)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .lineLimit(2)
                .truncationMode(.tail)
                .padding(.leading, 58)
            Button {
                expanded.toggle()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "chevron.right")
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                    Text(l10n.t(expanded ? OrbitL10n.Sessions.transcriptHideFullLog : OrbitL10n.Sessions.transcriptShowFullLog))
                }
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .padding(.leading, 56)
            if expanded {
                Text(message)
                    .font(.orbitMonoFine)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(8)
                    .background(Color.gray.opacity(0.08), in: RoundedRectangle(cornerRadius: 6))
                    .padding(.leading, 58)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, 11)
        .padding(.trailing, 10)
        .padding(.vertical, 6)
        .background(Color.clear)
        .overlay(alignment: .leading) {
            Rectangle().fill(Color.red).frame(width: 3)
        }
        .animation(nil, value: expanded)
    }
}

// The transcript's tool-call rendering: the folded/expandable card row, its semantic body (command /
// code / markdown / diff), the red-green diff line views, and the collapsing monospace block. The
// name→display mapping lives in `OrbitKit.ToolDisplay` so it stays in step with web and testable.
// Split out of ConsoleView.swift.

/// A tool call rendered to match the web transcript: a compact folded row (toned icon · name ·
/// abbreviated path/summary · line-range badge · status) that expands to a semantic body (a `$`
/// command, a red/green edit diff, a plan/prompt as prose, otherwise monospace output). The
/// name→display mapping lives in `OrbitKit.ToolDisplay` so it stays in step with web and testable.
private struct QuestionTranslationsKey: EnvironmentKey {
    static let defaultValue: [String: ApprovalTranslation] = [:]
}

extension EnvironmentValues {
    /// The owner-language text of the session's question cards, by tool_use id (ConsoleModel).
    var questionTranslations: [String: ApprovalTranslation] {
        get { self[QuestionTranslationsKey.self] }
        set { self[QuestionTranslationsKey.self] = newValue }
    }
}

private struct CreatedLinkKeysKey: EnvironmentKey {
    static let defaultValue: Set<String> = []
}

private struct NoteCreatedLinksKey: EnvironmentKey {
    static let defaultValue: (@MainActor ([String]) -> Void)? = nil
}

extension EnvironmentValues {
    /// The objects this conversation's create rows draw as cards (`OrbitLinkTarget.key`): a reply's lone
    /// link to one stays a link rather than drawing the card twice. Empty where no console sets it.
    var createdLinkKeys: Set<String> {
        get { self[CreatedLinkKeysKey.self] }
        set { self[CreatedLinkKeysKey.self] = newValue }
    }

    /// Where a create row adds what it read off a result it had to fetch whole (`ConsoleModel.noteCreatedLinks`).
    var noteCreatedLinks: (@MainActor ([String]) -> Void)? {
        get { self[NoteCreatedLinksKey.self] }
        set { self[NoteCreatedLinksKey.self] = newValue }
    }
}

/// Unified create-tool card (docs/mocks/task-create-card-polish, Option A): replaces the stacked
/// tool row + indented card with one purple-railed card for Create task, Create project and Create
/// tasks. The top bar toggles the call's prompt/goal/graph detail inline; the title row(s) open
/// the created object(s) directly, with zero duplicate title or conflicting green check.
private struct UnifiedCreateCardView<Detail: View>: View {
    let display: ToolDisplay
    let fallbackTitle: String?
    let batchSummary: String?
    let refs: [OrbitLinkRef]
    let hasDetail: Bool
    let expanded: Bool
    let isOpen: Bool
    let onToggle: () -> Void
    let detail: () -> Detail

    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.opensPagesOverConsole) private var overConsole
    @Environment(\.opensTasksOverPage) private var overPage
    @State private var runFailure: String?

    private var cards: OrbitLinkCards? { app?.linkCards }
    private var isBatch: Bool { refs.count > 1 && refs.allSatisfy { $0.kind == .task } }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if isBatch {
                batchBody
            } else if let ref = refs.first {
                singleBody(ref)
            }
            if isOpen {
                Divider().opacity(0.6)
                detail()
                    .padding(.leading, 14)
                    .padding(.trailing, 12)
                    .padding(.vertical, 8)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.editorSurface)
        .overlay(alignment: .leading) {
            Rectangle()
                .fill(display.tone.color)
                .frame(width: 3)
        }
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay {
            RoundedRectangle(cornerRadius: 8)
                .strokeBorder(Color.primary.opacity(0.14), lineWidth: 1)
        }
        .animation(nil, value: isOpen)
        #if os(macOS)
        .background { RowHeightNudge(open: isOpen) }
        #endif
        .task(id: refs.map(\.target.key)) { app?.linkCards?.note(refs) }
    }

    @ViewBuilder
    private func header<Meta: View, Trailing: View>(
        @ViewBuilder meta: () -> Meta,
        @ViewBuilder trailing: () -> Trailing
    ) -> some View {
        HStack(spacing: 7) {
            if hasDetail {
                Image(systemName: "chevron.right")
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.tertiary)
                    .rotationEffect(.degrees(expanded ? 90 : 0))
            }
            Image(systemName: display.symbol)
                .font(.orbitMeta)
                .foregroundStyle(display.tone.color)
                .frame(width: 20, height: 20)
                .background(display.tone.color.opacity(0.14), in: RoundedRectangle(cornerRadius: 5))
            Text(display.label)
                .font(.orbitMono.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
                .fixedSize()
            Text("·")
                .font(.orbitLabel)
                .foregroundStyle(.tertiary)
                .fixedSize()
            meta()
                .frame(maxWidth: .infinity, alignment: .leading)
            trailing()
        }
        .padding(.leading, 11)
        .padding(.trailing, 12)
        .padding(.vertical, 6)
        .background(Color.primary.opacity(0.035))
        .overlay(alignment: .bottom) { VStack(spacing: 0) { Divider().opacity(0.6) } }
        .contentShape(Rectangle())
        .onTapGesture { if hasDetail { onToggle() } }
    }

    @ViewBuilder
    private func singleBody(_ ref: OrbitLinkRef) -> some View {
        let content = cards?.content(for: ref) ?? .loading(ref, host: "")
        if ref.kind == .project {
            singleProjectBody(ref, content: content)
        } else {
            singleTaskBody(ref, content: content)
        }
    }

    @ViewBuilder
    private func singleTaskBody(_ ref: OrbitLinkRef, content: OrbitLinkCardContent) -> some View {
        let task = content.state == .ready ? content.taskRow : nil
        let loading = content.state == .loading
        let shownTitle = task?.title ?? fallbackTitle ?? OrbitLinkCopy.notAvailable
        let clickable = task != nil || loading

        header {
            if loading {
                RoundedRectangle(cornerRadius: 4)
                    .fill(Color.primary.opacity(0.07))
                    .frame(width: 120, height: 9)
            } else if let task {
                Text(task.cardLine)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            } else {
                Text(OrbitLinkCopy.unavailableReason)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
        } trailing: {
            HStack(spacing: 6) {
                if let task, task.startable {
                    OrbitLinkRunPress(ref: ref, row: task, failure: $runFailure)
                }
                if let task {
                    HStack(spacing: 4) {
                        TaskStateGlyph(pill: task.pill)
                        Text(task.pill.label)
                            .font(.orbitLabel.weight(.medium))
                            .foregroundStyle(TaskStateGlyph.color(task.pill.kind))
                    }
                    .lineLimit(1)
                    .fixedSize()
                } else if !loading {
                    Text(OrbitLinkCopy.notAvailable)
                        .font(.orbitLabel.weight(.medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .fixedSize()
                }
            }
        }

        titleRow(title: shownTitle, clickable: clickable) { open(ref) }

        if let runFailure {
            Text(runFailure)
                .font(.orbitLabel)
                .foregroundStyle(.red)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 14)
                .padding(.bottom, 8)
        }
    }

    @ViewBuilder
    private func singleProjectBody(_ ref: OrbitLinkRef, content: OrbitLinkCardContent) -> some View {
        let project = content.state == .ready ? content.projectRow : nil
        let loading = content.state == .loading
        let shownTitle = project?.title ?? fallbackTitle ?? OrbitLinkCopy.notAvailable
        let clickable = project != nil || loading

        header {
            if loading {
                RoundedRectangle(cornerRadius: 4)
                    .fill(Color.primary.opacity(0.07))
                    .frame(width: 120, height: 9)
            } else if let project {
                Text(project.headerFacts)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            } else {
                Text(OrbitLinkCopy.unavailableReason)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
        } trailing: {
            if let coord = project?.coordinator {
                let tone = SessionStatusPill.color(coord.tone)
                HStack(spacing: 4) {
                    switch coord.shape {
                    case .spinner:
                        SpinnerGlyph(color: tone).frame(width: 12, height: 12)
                    case .symbol(let name):
                        Image(systemName: name).font(.orbitMeta).foregroundStyle(tone)
                    }
                    Text(coord.label)
                        .font(.orbitLabel.weight(.medium))
                        .foregroundStyle(tone)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .frame(maxWidth: coord.label.count > 24 ? 140 : nil, alignment: .trailing)
                        .fixedSize(horizontal: coord.label.count <= 24, vertical: false)
                }
                .help(coord.label)
            } else if !loading, project == nil {
                Text(OrbitLinkCopy.notAvailable)
                    .font(.orbitLabel.weight(.medium))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .fixedSize()
            }
        }

        titleRow(title: shownTitle, clickable: clickable) { open(ref) }

        if let stalled = project?.stalled {
            HStack(spacing: 5) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.orbitMeta)
                    .foregroundStyle(Color.orange)
                Text(stalled)
                    .font(.orbitLabel)
                    .foregroundStyle(Color.orange)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 8)
        }
    }

    @ViewBuilder
    private var batchBody: some View {
        let contents = refs.map { cards?.content(for: $0) ?? .loading($0, host: "") }
        let list = OrbitLinkTaskList.make(contents)
        let metaText: String = {
            var parts: [String] = []
            if let project = list.sharedProject { parts.append(project) }
            parts.append(list.count)
            if let done = list.aggregate?.doneSummary {
                parts.append(done)
            } else if list.aggregate == nil, let batchSummary, !batchSummary.isEmpty {
                parts.append(batchSummary)
            }
            return parts.joined(separator: OrbitLinkCopy.separator)
        }()

        header {
            Text(metaText)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
        } trailing: {
            if let agg = list.aggregate, !agg.label.isEmpty {
                HStack(spacing: 4) {
                    TaskStateGlyph(pill: agg.pill)
                    Text(agg.label)
                        .font(.orbitLabel.weight(.medium))
                        .foregroundStyle(TaskStateGlyph.color(agg.kind))
                }
                .lineLimit(1)
                .fixedSize()
            }
        }

        ForEach(refs.indices, id: \.self) { index in
            if index > 0 { Divider().opacity(0.6) }
            OrbitLinkTaskListRow(
                ref: refs[index],
                content: contents[index],
                sharedProject: list.sharedProject != nil,
                showChevron: true,
                open: { open(refs[index]) }
            )
        }
    }

    @ViewBuilder
    private func titleRow(title: String, clickable: Bool, action: @escaping () -> Void) -> some View {
        let rowContent = HStack(spacing: 8) {
            Text(title)
                .font(.orbitProse.weight(clickable ? .medium : .regular))
                .foregroundStyle(clickable ? .primary : .secondary)
                .lineLimit(1)
                .truncationMode(.tail)
            Spacer(minLength: 6)
            if clickable {
                Image(systemName: "chevron.right")
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 12)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())

        if clickable {
            Button(action: action) { rowContent }
                .buttonStyle(.plain)
        } else {
            rowContent
        }
    }

    private func open(_ ref: OrbitLinkRef) {
        guard let app, let cards else { return }
        app.open(cards.destination(for: ref), overConsole: overConsole, overPage: overPage)
    }
}

struct ToolCardView: View {
    @Environment(\.l10n) private var l10n
    let card: ToolCard
    /// Workflow rows provide their own labeled disclosure and reuse this card's full detail.
    private let showsHeader: Bool
    /// Pulls back one event's untrimmed payload (ConsoleModel.fullPayload) for a card the server
    /// clipped to a preview. nil where no console owns the transcript (previews, tests).
    var fullPayload: (@MainActor (Int) async -> JSONValue?)? = nil
    private let previewDisplay: ToolDisplay
    /// The user's own fold decision, once they've made one. nil until then, so the card follows
    /// `defaultOpen` — which is what lets a result that lands mid-turn open the card it belongs to.
    /// A `@State` seeded in `init` could not: the seed is read once, when the row first appears,
    /// and a tool card appears when the *call* does, before any result exists. Web keeps the same
    /// pair (`manualOpen ?? defaultOpen`) for the same reason.
    @State private var manualOpen: Bool?
    @State private var scriptExpanded = false
    /// A SubAgent's Why opened to every reason and every removed candidate (web's `Details`).
    @State private var whyExpanded = false
    // Filled once, off the render path, when the untrimmed call/result lands. `fullDisplay` is
    // recomputed there rather than per-render because `describe` runs an LCS diff for Edit cards.
    @State private var fullDisplay: ToolDisplay?
    @State private var fullResult: String?
    /// Images decoded from the untrimmed result. Distinct from `fullResult`: an oversized screenshot
    /// arrives as an image block with no `data`, so the preview has the block and none of the bytes.
    @State private var fullImages: [Data]?
    /// Whether the untrimmed result has been fetched. Tracked apart from the two fields it fills so
    /// a result that yields neither (a picture whose bytes failed to decode) still resolves once.
    @State private var resultResolved = false
    @Namespace private var previewNS
    /// Tapped result image → full-screen pager (iOS): the console's, over the whole session, or this
    /// card's own where there's no console. Unused on macOS, where thumbnails aren't tappable.
    @State private var previewTarget: ImagePreviewTarget?
    @Environment(\.sessionImagePreview) private var sessionPreview
    /// The console's background agents and workflows — read only by an Agent or Workflow card, so a
    /// progress frame re-renders those and no other row.
    @Environment(\.taskActivity) private var taskActivity
    /// Settings › Translation: the question cards' owner-language text, by call (ConsoleModel).
    @Environment(\.questionTranslations) private var questionTranslations
    @Environment(\.translationActions) private var translationActions
    /// A SubAgent's end turns, joined to their cards by run id (`SubagentCardEnd`).
    @Environment(\.subagentWakes) private var subagentWakes
    @Environment(\.subagentQueuedWakes) private var subagentQueuedWakes
    @Environment(\.noteCreatedLinks) private var noteCreatedLinks
    @Environment(AppModel.self) private var app: AppModel?

    /// `l10n`: the reader's language, handed in because the display is made here, before the environment is read.
    init(card: ToolCard, fullPayload: (@MainActor (Int) async -> JSONValue?)? = nil, showsHeader: Bool = true,
         l10n: OrbitL10n = OrbitL10n(.en)) {
        self.card = card
        self.fullPayload = fullPayload
        self.showsHeader = showsHeader
        self.previewDisplay = ToolDisplay.describe(name: card.name, input: card.input, status: card.status, id: card.id, l10n: l10n)
    }

    private var d: ToolDisplay { fullDisplay ?? previewDisplay }
    private var result: String? { fullResult ?? card.result }
    /// `fullImages` is this view's own fetch; the console's copy is what it falls back to first,
    /// because a row the List recycled comes back with no view state at all — reading it here draws
    /// the picture in that first frame instead of flashing the placeholder it already left behind.
    private var images: [Data] {
        fullImages ?? sessionPreview?.toolImages(card.id) ?? card.resultImages
    }
    /// `images` decoded and keyed for the viewer. Bytes that aren't a renderable image drop out here,
    /// which is what keeps a page index aligned with the thumbnail it was tapped from.
    private var previewImages: [PreviewImage] {
        images.indices.compactMap { i in
            guard let img = PlatformImage(data: images[i]) else { return nil }
            return PreviewImage.inline(id: SessionPreviewImages.toolKey(cardID: card.id, index: i), image: img)
        }
    }
    private var hasResult: Bool { card.result?.isEmpty == false || !card.resultImages.isEmpty || card.resultHasImage }
    private var hasDetail: Bool {
        if isDelegate {
            return subagentResultText != nil || !nestedItems.isEmpty || subagent?.why != nil || endedRun != nil || subagent?.queued == true
        }
        return d.hasBody || hasResult || !nestedItems.isEmpty || taskProgress != nil
    }

    // MARK: background agents and workflows

    /// The runtime's calls whose work outlives them: a sub-agent (Agent; Task before 2.x), a Workflow.
    private var isBackgroundTask: Bool { ["Agent", "Task", "Workflow"].contains(card.name) }
    /// Orbit's own SubAgent (`mcp__orbit__delegate`), drawn as the same purple block as Agent
    /// (docs/subagent-design.md §6.4) with the run's tier, model, duration and Why.
    private var isDelegate: Bool { card.name == SubagentBlock.toolName }
    private var subagentRun: SubagentRunView? { isDelegate ? taskActivity?.subagentRun(card.id) : nil }
    private var subagent: SubagentBlock? {
        guard isDelegate else { return nil }
        return SubagentBlock.describe(input: card.input, run: subagentRun, status: card.status,
                                      parentEngine: taskActivity?.parentEngine,
                                      result: SubagentResult.text(callResult: result, run: subagentRun), l10n: l10n)
    }
    /// A background SubAgent that has ended: its card draws the end (`SubagentCardEnd`), joined to its end
    /// turn by the run its call's receipt names.
    private var endedRun: SubagentRunView? { isDelegate ? SubagentCardEnd.ended(subagentRun) : nil }
    private var subagentRunId: String? { isDelegate ? (subagentRun?.runId ?? SubagentFinishedText.delegateRunId(result)) : nil }
    /// Its end turn still on the queue: the agent has not read it, and the reader can keep it back.
    private var dontSend: (@MainActor () -> Void)? {
        guard endedRun != nil, let runId = subagentRunId else { return nil }
        return subagentQueuedWakes?.dontSend[runId]
    }
    private var taskProgress: TaskProgress? { isBackgroundTask ? taskActivity?.progress(card.id) : nil }
    /// The call returned the moment its work started, so its own ✓ would sit on work just begun.
    private var taskRunning: Bool {
        if isDelegate { return subagent?.running ?? false }
        return isBackgroundTask && (taskActivity?.isRunning(card.id) ?? false)
    }
    /// A sub-agent's own transcript, nested under this call (TranscriptState.subagentItems).
    private var nestedItems: [TranscriptItem] {
        guard isBackgroundTask || isDelegate else { return [] }
        let items = taskActivity?.subagentItems(card.id) ?? []
        // Workflow progress rows open these same agents. Keep the ordinary Agent cards as a
        // fallback when replay has their calls but no progress snapshot yet.
        let shown = Set(taskProgress?.agents.compactMap(\.transcriptKey) ?? [])
        return items.filter {
            if case .toolCall(let child) = $0 { return !shown.contains(child.id) }
            return true
        }
    }
    /// What the opened block ends with: the text the SubAgent handed back. A background call's own
    /// result is only its receipt, so its result comes from the run once that has ended — and it is
    /// left out when the child's last message already says it (web parity: `DelegateResult`).
    private var subagentResultText: String? {
        guard isDelegate else { return nil }
        guard let text = SubagentResult.text(callResult: result, run: subagentRun) else { return nil }
        if case .assistant(let last)? = nestedItems.last,
           last.text.trimmingCharacters(in: .whitespacesAndNewlines) == text.trimmingCharacters(in: .whitespacesAndNewlines) {
            return nil
        }
        return text
    }
    /// What the opened card's result panel draws: a SubAgent's resolved hand-back, anything else's
    /// own result as it came.
    private var displayResult: String? { isDelegate ? subagentResultText : result }
    /// A result that only says the work STARTED: an async agent's ack (internal metadata it is told
    /// never to quote) or a workflow's receipt. What the work did is drawn instead.
    private var isLaunchReceipt: Bool {
        guard let result, card.status == .ok else { return false }
        if card.name == "Workflow" { return BackgroundSummary.workflow(result) != nil }
        return isBackgroundTask && BackgroundSummary.agentID(result) != nil
    }
    /// The folded row of a background task still running says what it is on right now: the last
    /// thing the sub-agent's transcript relayed. Web parity: Transcript.tsx's ToolCard live line.
    private var liveActivity: String? {
        guard (isBackgroundTask || isDelegate), !isOpen else { return nil }
        guard taskRunning || card.status == .running else { return nil }
        return Self.liveActivity(in: nestedItems, l10n: l10n)
    }
    /// The last thing a sub-agent's transcript relayed, as one line; the Agents sheet's running row
    /// says the same.
    static func liveActivity(in items: [TranscriptItem], l10n: OrbitL10n) -> String? {
        for item in items.reversed() {
            switch item {
            case .toolCall(let child):
                let last = ToolDisplay.describe(name: child.name, input: child.input, status: child.status, id: child.id, l10n: l10n)
                if let path = last.path { return "\(last.label) \(path.base)" }
                if let summary = last.summary, !summary.isEmpty { return "\(last.label) \(summary)" }
                return last.label
            case .thinking:
                return l10n.t(OrbitL10n.Sessions.transcriptThinking)
            case .assistant(let bubble):
                let text = bubble.text.isEmpty ? bubble.streamingText : bubble.text
                if let line = text.split(separator: "\n").first, !line.isEmpty { return String(line) }
            default:
                continue
            }
        }
        return nil
    }
    /// A workflow is named by its receipt once that lands (a resumed run carries no script).
    private var summaryText: String? {
        if !questions.isEmpty {
            // A question's row names its headers, as its card showed them.
            let headers = shownQuestions.compactMap(\.header).filter { !$0.isEmpty }
            return headers.isEmpty ? d.summary : headers.joined(separator: "  ·  ")
        }
        guard card.name == "Workflow" else { return d.summary }
        return TaskProgressCopy.workflowTitle(input: card.input, result: result, progress: taskProgress) ?? d.summary
    }
    /// A workflow's agents done out of all, an agent's tool calls; otherwise the display's own badge.
    private var badgeText: String? { taskProgress.flatMap(TaskProgressCopy.badge) ?? d.meta }

    // MARK: an agent's question

    /// The questions an AskUserQuestion asked — from the untrimmed call once `resolveFull` has it.
    private var questions: [AskQuestion] {
        if case .question(let asked) = d.body { return asked }
        return []
    }
    /// The questions as their card showed them — in the owner's language where the server translated
    /// them, while translation is on. The answer is still read off `questions`, the engine's English.
    private var shownQuestions: [AskQuestion] {
        guard translationActions?.on == true else { return questions }
        return ApprovalTranslation.shownQuestions(questions, questionTranslations[card.id])
    }
    /// How they ended, read off the result: the folded card's record, the replay's ticks.
    private var questionOutcome: QuestionOutcome? {
        questions.isEmpty ? nil : QuestionRecords.outcome(questions: questions, result: result,
                                                          isError: card.status == .error)
    }
    /// The folded card is the record, so it reads the whole call and result while folded: a clipped
    /// one would lose the questions' text, or the answers after the cut.
    private var readsWholeQuestion: Bool { !questions.isEmpty }
    /// A result this client cannot read, once it is whole: its own words are then the only answer
    /// there is, so the card opens on them, as it always did.
    private var questionUnread: Bool {
        questionOutcome == nil && card.status == .ok && hasResult && (!card.resultTruncated || resultResolved)
    }

    /// A result carrying an image no longer opens by itself (owner, 11-11): an agent reading a
    /// screenshot is a step, and the picture waits for a click like any other output; opening is
    /// what fetches back bytes the server clipped (web parity). An answered question opens only
    /// when its answer cannot be read.
    private var unifiedCreate: Bool {
        showsHeader && !createdRefs.isEmpty && app?.linkCards != nil
    }

    private var defaultOpen: Bool {
        if !showsHeader { return true }
        if !questions.isEmpty { return questionUnread }
        if unifiedCreate && card.name == "mcp__orbit__task_create_batch" { return false }
        return d.autoOpen && hasDetail
    }
    private var expanded: Bool { manualOpen ?? defaultOpen }
    private var isOpen: Bool { expanded && hasDetail }

    /// A successful `mcp__orbit__session_create` whose JSON result parsed — rendered as a tappable
    /// "jump to child session" card instead of the folded JSON (web parity: SessionCreateCard).
    /// Parses even while folded, which is why `resolveFull` fetches this card's result regardless
    /// of the fold: a clipped copy is truncated JSON and would never decode.
    private var sessionCreate: SessionCreatePayload? {
        guard card.name == "mcp__orbit__session_create", card.status == .ok,
              let result, let data = result.data(using: .utf8),
              let p = try? JSONDecoder().decode(SessionCreatePayload.self, from: data),
              !p.id.isEmpty else { return nil }
        return p
    }
    /// A wiki chat's drafting call — `wiki_propose`, `wiki_draft` or `wiki_note`, or the CLI door to them in
    /// a shell — whose answer names its card (wiki contract `chat.drafts.toolResult`): drawn as that card,
    /// read off the answer and never off the conversation's words, here as on the web and in the wiki
    /// chat's panel. An answer naming none (a dry run, a refusal) draws as any call.
    private var wikiDraftID: String? {
        guard card.status == .ok else { return nil }
        return WikiChatLogic.draftID(toolName: card.name, command: card.input["command"]?.stringValue, result: result)
    }
    private var landingCandidateCall: LandingCandidateCall? {
        guard LandingCandidateCall.isToolName(card.name) else { return nil }
        return LandingCandidateCall.parse(name: card.name, input: card.input, result: result)
    }
    /// What an Orbit create wrote, read off its receipt even while folded: drawn under the row
    /// (`CreatedCardsView`, docs/mocks/task-create-card A; web `OrbitLinkCreated`).
    private var createdRefs: [OrbitLinkRef] {
        guard ToolReceiptLinks.createTools.contains(card.name), card.status == .ok else { return [] }
        return ToolReceiptLinks.refs(result)
    }
    private var needsWholeResult: Bool {
        card.name == "mcp__orbit__session_create"
            || ToolReceiptLinks.createTools.contains(card.name)
            || LandingCandidateCall.isToolName(card.name)
            || WikiChatLogic.isDraftingCall(card.name, command: card.input["command"]?.stringValue)
    }
    private var resolutionKey: ToolPayloadResolutionKey {
        ToolPayloadResolutionKey(card: card, expanded: expanded, needsWholeInput: readsWholeQuestion,
                                 needsWholeResult: needsWholeResult || readsWholeQuestion)
    }

    var body: some View {
        Group {
            if let payload = sessionCreate {
                SessionCreateCardView(payload: payload).orbitCardWidth()
            } else if let landingCall = landingCandidateCall {
                InlineLandingCandidateCardView(call: landingCall, rowID: card.id)
            } else if let draft = wikiDraftID {
                WikiDraftCardSlot(draftID: draft)
            } else if card.resultTruncated, needsWholeResult, fullResult == nil {
                EmptyView()   // nothing to show until the untrimmed JSON lands
            } else if unifiedCreate {
                UnifiedCreateCardView(
                    display: d,
                    fallbackTitle: summaryText,
                    batchSummary: card.name == "mcp__orbit__task_create_batch" ? summaryText : nil,
                    refs: createdRefs,
                    hasDetail: hasDetail,
                    expanded: expanded,
                    isOpen: isOpen,
                    onToggle: { manualOpen = !expanded },
                    detail: { detail }
                )
                .task(id: createdRefs.map(\.target.key)) { noteCreatedLinks?(createdRefs.map(\.target.key)) }
            } else if showsHeader {
                // An answered question is a card (its record), so it ends where the cards end;
                // every other tool call is tool output and keeps the column.
                if questions.isEmpty { defaultBody } else { defaultBody.orbitCardWidth() }
            } else {
                detail
            }
        }
        .task(id: resolutionKey) { await resolveFull() }
    }

    /// Refetch whatever this card had clipped, once it's open (or immediately for a card that
    /// parses its result while folded). Runs at most once per payload: each guard re-checks the
    /// state it fills, so re-opening a resolved card is a no-op — and so is a card whose bytes the
    /// console still holds, whichever view it now lives in.
    @MainActor private func resolveFull() async {
        guard let fullPayload else { return }
        if expanded || readsWholeQuestion, card.inputTruncated, fullDisplay == nil,
           let p = await fullPayload(card.inputSeq) {
            let input = p["input"] ?? .null
            fullDisplay = ToolDisplay.describe(name: card.name, input: input, status: card.status, id: card.id, l10n: l10n)
        }
        guard expanded || needsWholeResult || readsWholeQuestion, card.resultTruncated, !resultResolved,
              let seq = card.resultSeq else { return }
        // This view's state is not the only copy: the console keeps the bytes a card fetched back,
        // and a recycled row is a NEW view that would otherwise ask the server again for a
        // byte-identical answer — one phone was measured pulling the same two ~400KB screenshots
        // eight times in fifteen seconds while its reader scrolled. The bytes already render from
        // there (see `images`), so a hit means there is nothing to wait for.
        if let cached = sessionPreview?.toolImages(card.id), !cached.isEmpty {
            resultResolved = true
            return
        }
        guard let p = await fullPayload(seq) else { return }
        // Set before the payload is read: an image-only result yields no text, and keying the
        // guard on `fullResult` would refetch the whole screenshot on every re-open.
        resultResolved = true
        fullResult = ToolResultContent.text(p["content"])
        fullImages = ToolResultContent.images(p["content"])
        if let fullImages, !fullImages.isEmpty { sessionPreview?.rememberToolImages(card.id, fullImages) }
    }

    private var defaultBody: some View {
        // Folded rows read as a flowing, rail-marked list; once expanded the card regains a
        // border + surface so its detail body stays visually grouped (mirrors web `.is-open`).
        VStack(alignment: .leading, spacing: 6) {
            row
            if let subagent {
                // An Agent's second and third lines (board docs/mocks/subagent-ios-highlight ①): who did
                // the work and where, then what came of it — or, while it runs, what it is on.
                AgentBlockLines(block: subagent, live: liveActivity,
                                steps: SubagentBlock.steps(taskActivity?.subagentItems(card.id) ?? []),
                                endsOnCard: endedRun != nil)
                    .padding(.leading, 42)
                // Ended: the ending, where the live line was, until the card is opened on its end block.
                if let endedRun, !isOpen {
                    SubagentFoldedEnd(run: endedRun) { manualOpen = true }
                        .padding(.leading, 42)
                }
            } else if let liveActivity {
                // Indented to the row's label; folded BackgroundTaskViews draw this same line.
                Text(liveActivity)
                    .font(.orbitMonoFine).italic().foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.tail)
                    .padding(.leading, 42)
            }
            if isOpen {
                detail
            } else if !questions.isEmpty {
                // Folded, a question is still its record: what was asked and how it was answered.
                // The lines open the card like its row does.
                QuestionFoldedLines(questions: shownQuestions, outcome: questionOutcome)
                    .contentShape(Rectangle())
                    .onTapGesture { manualOpen = !expanded }
            }
            // Folded and opened alike, until a runner takes the end turn.
            if let dontSend {
                SubagentWakeQueuedLine(onDontSend: dontSend).padding(.leading, 42)
            }
        }
        .padding(.leading, 11)
        .padding(.trailing, 10)
        .padding(.vertical, 6)
        .background(isOpen ? Color.gray.opacity(0.06) : Color.clear)
        .overlay(alignment: .leading) {
            Rectangle()
                .fill(subagent?.queued == true ? d.tone.color.opacity(0.45) : d.tone.color)
                .frame(width: 3)
        }
        .clipShape(RoundedRectangle(cornerRadius: isOpen ? 8 : 0))
        .overlay {
            // Faded, not inserted: a view appearing is a structural change,
            // and structural changes are what the List animates.
            RoundedRectangle(cornerRadius: 8)
                .stroke(Color.primary.opacity(0.12), lineWidth: 1)
                .opacity(isOpen ? 1 : 0)
        }
        // Instant, for the same reason the folded run of them is: animating a row's height means
        // SwiftUI interpolating its contents while the UICollectionView behind the List re-measures
        // and animates the same cell. One body's worth of delta hid that for a long time; it was
        // the same defect, below the threshold of notice.
        .animation(nil, value: isOpen)
        #if os(macOS)
        .background { RowHeightNudge(open: isOpen) }
        #endif
    }

    private var row: some View {
        HStack(spacing: 7) {
            if hasDetail {
                // One glyph turned, never two swapped: `chevron.down` is wider and shorter than
                // `chevron.right`, so exchanging them resizes the first item in the row and shoves
                // everything after it up and to the right — the whole line appearing to jump on a
                // tap. A rotation is drawn, not laid out, so the box stays put at any Dynamic Type
                // size (these are caption2, so they scale).
                Image(systemName: "chevron.right")
                    .font(.orbitMeta.weight(.semibold)).foregroundStyle(.tertiary)
                    .rotationEffect(.degrees(expanded ? 90 : 0))
            }
            Image(systemName: d.symbol)
                .font(.orbitMeta).foregroundStyle(d.tone.color)
                .frame(width: 20, height: 20)
                .background(d.tone.color.opacity(0.14), in: RoundedRectangle(cornerRadius: 5))
            // One line, and first claim on the width (web: `.chat-tool-name` is `flex: none`). Left
            // to the stack's even split, `Agent · general-purpose` wrapped to three lines on a phone
            // while the summary — the part built to truncate — kept its room.
            Text(d.label)
                .font(.orbitMono.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1).layoutPriority(1)
            summary
            if let meta = badgeText {
                // Never squeezed (web: `.chat-tool-meta` is `flex: none`): once the label takes its
                // width first, a long one would otherwise leave this its minimum — `10` on two lines.
                Text(meta)
                    .font(.orbitMonoFine).foregroundStyle(.secondary)
                    .fixedSize()
                    .padding(.horizontal, 5).padding(.vertical, 1)
                    .background(Color.gray.opacity(0.14), in: RoundedRectangle(cornerRadius: 4))
            }
            status
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
        .onTapGesture {
            guard hasDetail else { return }
            manualOpen = !expanded
        }
    }

    @ViewBuilder private var summary: some View {
        if let p = d.path {
            // Two Texts, not one concatenation: `.middle` truncation on the joined string eats the
            // seam between them — the end of the filename and the start of the parent dir — which
            // is how `task_cli.go  …/runner-go/` rendered as `task_cli…unner-go/`, extension gone
            // and the two run together (the dir already carries its own leading `…/`). Split, the
            // leaf keeps the space it needs and the dir is what gives way, from its head.
            HStack(spacing: 6) {
                Text(p.base).fontWeight(.semibold).foregroundColor(.primary)
                    .lineLimit(1).truncationMode(.tail).layoutPriority(1)
                if !p.dir.isEmpty {
                    Text(p.dir).foregroundColor(.secondary)
                        .lineLimit(1).truncationMode(.head)
                }
            }
            .font(.orbitMono)
        } else if let s = summaryText, !s.isEmpty {
            Text(s)
                .font(summaryFont)
                .foregroundStyle(.secondary).lineLimit(1).truncationMode(.tail)
        }
    }

    private var summaryFont: Font {
        #if os(macOS)
        d.summaryMono ? .orbitMonoCompact : .orbitNote
        #else
        d.summaryMono ? .orbitMono : .orbitLabel
        #endif
    }

    @ViewBuilder private var status: some View {
        if case .replied? = questionOutcome {
            // The engine files "Chat about this" as the call's error; it is the person's reply.
            Image(systemName: "bubble.left.fill").font(.orbitLabel).foregroundStyle(.secondary)
        } else if isDelegate, let run = subagentRun, run.isQueued {
            SubagentQueuedStatus()
        } else if isDelegate, let run = subagentRun, !run.isRunning {
            // A SubAgent's end is its run's, not its call's: a background call's receipt is ✓ the moment it
            // starts. ✓ alone for DONE; the mark and a word for every other end, grey for a stop.
            SubagentEndStatus(status: run.status)
        } else {
            ToolStatusGlyph(status: taskRunning ? .running : card.status)
        }
    }

    private var detail: some View {
        ToolCardDetailView(
            card: card,
            d: d,
            subagent: subagent,
            taskProgress: taskProgress,
            isDelegate: isDelegate,
            questions: questions,
            shownQuestions: shownQuestions,
            questionOutcome: questionOutcome,
            nestedItems: nestedItems,
            endedRun: endedRun,
            subagentRunId: subagentRunId,
            displayResult: displayResult,
            isLaunchReceipt: isLaunchReceipt,
            previews: previewImages,
            fullPayload: fullPayload,
            whyExpanded: $whyExpanded,
            scriptExpanded: $scriptExpanded,
            previewTarget: $previewTarget,
            previewNS: previewNS
        )
    }
}

/// Extracted from `ToolCardView` so the expanded detail subtree is a single concrete leaf type in
/// SwiftUI's type graph instead of being duplicated into every folded `ToolCardView`'s generic body.
private struct ToolCardDetailView: View {
    @Environment(\.l10n) private var l10n
    let card: ToolCard
    let d: ToolDisplay
    let subagent: SubagentBlock?
    let taskProgress: TaskProgress?
    let isDelegate: Bool
    let questions: [AskQuestion]
    let shownQuestions: [AskQuestion]
    let questionOutcome: QuestionOutcome?
    let nestedItems: [TranscriptItem]
    let endedRun: SubagentRunView?
    let subagentRunId: String?
    let displayResult: String?
    let isLaunchReceipt: Bool
    let previews: [PreviewImage]
    let fullPayload: (@MainActor (Int) async -> JSONValue?)?
    @Binding var whyExpanded: Bool
    @Binding var scriptExpanded: Bool
    @Binding var previewTarget: ImagePreviewTarget?
    let previewNS: Namespace.ID
    @Environment(\.sessionImagePreview) private var sessionPreview
    @Environment(\.subagentWakes) private var subagentWakes

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if isDelegate, let wait = subagent?.slotWait, subagent?.running == true {
                SubagentQueuedDetail(slotWait: wait, runId: subagentRunId)
            }
            // A SubAgent opens on its router's reasons, then its steps, then the result (board 03).
            // The server's one-line Why, at most two lines; the full reasons sit behind Details.
            if let why = subagent?.why {
                (Text(l10n.t(OrbitL10n.Sessions.subagentWhy)).fontWeight(.semibold) + Text(" · \(why)"))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .lineLimit(2).truncationMode(.tail)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let details = subagent?.details, !details.isEmpty {
                    DisclosureGroup(l10n.t(OrbitL10n.Sessions.transcriptDetails), isExpanded: $whyExpanded) {
                        VStack(alignment: .leading, spacing: 2) {
                            ForEach(Array(details.enumerated()), id: \.offset) { _, line in
                                Text(line)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    }
                    .font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
            // A failed call is opened to find out why, so the error sits first (web parity).
            if card.status == .error, let result = displayResult, !result.isEmpty,
               !(isLaunchReceipt && (taskProgress != nil || card.name != "Workflow")),
               endedRun?.status != "INTERRUPTED", questionOutcome == nil {
                ToolResultPanelView(text: result, isError: true)
            }
            // A workflow opens to its progress; a sub-agent's totals close its transcript instead.
            if card.name == "Workflow", let taskProgress {
                TaskProgressView(progress: taskProgress, fullPayload: fullPayload)
            }
            if card.name == "Workflow", d.hasBody {
                DisclosureGroup(l10n.t(OrbitL10n.Sessions.transcriptWorkflowScript), isExpanded: $scriptExpanded) {
                    if scriptExpanded { ToolBodyView(kind: d.body) }
                }
                .font(.orbitLabel).foregroundStyle(.secondary)
            } else if isDelegate {
                // The SubAgent opens to its steps and result; the delegate call's own input is the
                // prompt, which web does not draw in this block either.
            } else if !questions.isEmpty {
                QuestionReplayView(questions: shownQuestions, outcome: questionOutcome)
            } else {
                ToolBodyView(kind: d.body)
            }
            if !nestedItems.isEmpty { SubagentTranscriptView(items: nestedItems, fullPayload: fullPayload) }
            // An ended background run lists the files it left in its end block instead.
            if endedRun == nil, let files = subagent?.changedFiles, !files.isEmpty { AgentChangedFiles(paths: files) }
            if card.name != "Workflow", let taskProgress { TaskProgressView(progress: taskProgress) }
            // Inline tool-result images (Read on a .png, an MCP screenshot) — above any text output,
            // mirroring web's `ToolResult`, which renders images before the monospace panel.
            if !previews.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(previews.enumerated()), id: \.element.id) { i, item in
                        ToolResultImageView(item: item, ns: sessionPreview?.ns ?? previewNS, onTap: {
                            if let sessionPreview {
                                sessionPreview.open(item.id, previews, i)
                            } else {
                                previewTarget = ImagePreviewTarget(index: i, id: item.id)
                            }
                        })
                    }
                }
            } else if card.resultHasImage {
                // The other half of that: an oversized image reaches the preview as a block with no
                // bytes at all (`MAX_IMAGE_PAYLOAD`), so once the reader opens this card and until
                // `resolveFull` fetches the payload whole there is a
                // picture-shaped hole here, and a hole reads as a broken card rather than a
                // deferred picture.
                ToolResultImagePlaceholder()
            }
            // A launch receipt says only that the work started: hidden once the progress speaks for
            // the work, and always for an agent's ack. A workflow before any progress keeps it. A
            // question's result, once read, is only the replay above said again. A SubAgent's own
            // receipt is a receipt too; `displayResult` already resolved it to the run's result.
            // An interrupted run's result is only the runner saying it was interrupted: its end says that, once.
            if card.status != .error, let result = displayResult, !result.isEmpty,
               !(isLaunchReceipt && (taskProgress != nil || card.name != "Workflow")),
               endedRun?.status != "INTERRUPTED", questionOutcome == nil {
                ToolResultPanelView(text: result, isError: false)
            }
            // A background SubAgent's end closes the opened card: how it ended, the files it left, what
            // the agent read, the run.
            if let endedRun {
                SubagentEndBlock(run: endedRun, runId: subagentRunId, wake: subagentRunId.flatMap { subagentWakes[$0] })
            }
        }
        // Outside the console only (in it, the session's viewer opens instead): hosted on the detail
        // block, so the pager exists exactly while the open card's thumbnails are on screen, and its
        // pages are this result's images.
        .imagePreview($previewTarget, images: previews, ns: previewNS)
    }
}

/// Mirrors web `.chat-result`: a tinted panel (red on error, neutral otherwise) with a small
/// uppercase label. For a failed Orbit tool receipt (`receiptVersion` + `ok: false`), surfaces the
/// failure reason directly instead of truncating 16 lines of JSON metadata ahead of `"error"`, and
/// tucks the raw JSON receipt behind a toggle.
private struct ToolResultPanelView: View {
    @Environment(\.l10n) private var l10n
    let text: String
    let isError: Bool
    @State private var showRawReceipt = false

    var body: some View {
        let receiptError = ToolReceiptError.parse(text, l10n: l10n)
        VStack(alignment: .leading, spacing: receiptError == nil ? 3 : 4) {
            if let receiptError {
                HStack(spacing: 6) {
                    Text(l10n.t(isError ? OrbitL10n.Sessions.transcriptResultError : OrbitL10n.Sessions.transcriptResultOutput).uppercased())
                        .font(.orbitSectionLabel.weight(.semibold)).tracking(0.4)
                        .foregroundStyle(isError ? Color.red : Color.secondary)
                    if let code = receiptError.code {
                        Text(code)
                            .font(.orbitMonoFine)
                            .foregroundStyle(.secondary)
                            .lineLimit(1).truncationMode(.tail)
                    }
                }
                Text(receiptError.message)
                    .font(.orbitLabel)
                    .foregroundStyle(.primary)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button(l10n.t(showRawReceipt ? OrbitL10n.Sessions.transcriptHideRawReceipt : OrbitL10n.Sessions.transcriptShowRawReceipt)) {
                    showRawReceipt.toggle()
                }
                .buttonStyle(.plain)
                .font(.orbitLabel)
                .foregroundStyle(.blue)
                if showRawReceipt {
                    CollapsibleMono(text: text, viewerTitle: l10n.t(isError ? OrbitL10n.Sessions.transcriptErrorOutput : OrbitL10n.Sessions.transcriptToolOutput))
                }
            } else {
                Text(l10n.t(isError ? OrbitL10n.Sessions.transcriptResultError : OrbitL10n.Sessions.transcriptResultOutput).uppercased())
                    .font(.orbitSectionLabel.weight(.semibold)).tracking(0.4)
                    .foregroundStyle(isError ? Color.red : Color.secondary)
                CollapsibleMono(text: text, viewerTitle: l10n.t(isError ? OrbitL10n.Sessions.transcriptErrorOutput : OrbitL10n.Sessions.transcriptToolOutput))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 9).padding(.vertical, 6)
        .background(isError ? Color.red.opacity(0.10) : Color.secondary.opacity(0.08),
                    in: RoundedRectangle(cornerRadius: 6))
    }
}

#if os(macOS)
/// Asks the table behind the transcript's List to measure this row again when `open` changes.
///
/// SwiftUI's macOS List picks up a row's new height when the transcript's scroll extent changes with
/// it, and not when one row grows while everything still fits: an opened question card kept its folded
/// height, its replay clipped top and bottom under the next row, until the transcript was scrolled (the
/// probe's Mac pass, run 38020631149). This moves nothing: it only says the row's height is stale.
struct RowHeightNudge: NSViewRepresentable {
    let open: AnyHashable

    func makeCoordinator() -> Coordinator { Coordinator(open: open) }
    func makeNSView(context: Context) -> NSView { NSView(frame: .zero) }

    func updateNSView(_ view: NSView, context: Context) {
        guard context.coordinator.open != open else { return }
        context.coordinator.open = open
        // After SwiftUI has laid the new content into the row, so the height asked for is the new one.
        DispatchQueue.main.async { [weak view] in
            guard let view, let table = Self.table(holding: view) else { return }
            let row = table.row(for: view)
            guard row >= 0 else { return }
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0
                table.noteHeightOfRows(withIndexesChanged: IndexSet(integer: row))
            }
        }
    }

    private static func table(holding view: NSView) -> NSTableView? {
        var next = view.superview
        while let current = next {
            if let table = current as? NSTableView { return table }
            next = current.superview
        }
        return nil
    }

    final class Coordinator {
        var open: AnyHashable
        init(open: AnyHashable) { self.open = open }
    }
}
#endif

/// Shape of a `mcp__orbit__session_create` tool result (`{id,title,status,agentName,provider}`).
private struct SessionCreatePayload: Decodable {
    let id: String
    var title: String?
    var status: String?
    var agentName: String?
    var provider: String?
}

/// Renders a successful `mcp__orbit__session_create` as a tappable card that opens the spawned child
/// session. `payload.id` is the child's raw session id; `route(to:)` is the same entry a notification
/// / deep link uses. Web parity: Transcript.tsx `SessionCreateCard` + `.chat-session-card`.
private struct SessionCreateCardView: View {
    @Environment(\.l10n) private var l10n
    let payload: SessionCreatePayload
    @Environment(AppModel.self) private var app

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "arrow.triangle.branch")
                .font(.orbitMeta).foregroundStyle(Color.purple)
                .frame(width: 26, height: 26)
                .background(Color.purple.opacity(0.14), in: RoundedRectangle(cornerRadius: 6))
            VStack(alignment: .leading, spacing: 2) {
                Text((payload.title?.isEmpty == false) ? payload.title! : l10n.t(OrbitL10n.Sessions.transcriptNewSession))
                    .font(.orbitMono.weight(.semibold)).foregroundStyle(.primary)
                    .lineLimit(1).truncationMode(.tail)
                HStack(spacing: 8) {
                    if let a = payload.agentName, !a.isEmpty {
                        Text(a).font(.orbitMonoFine).foregroundStyle(.secondary)
                    }
                    if let p = payload.provider, !p.isEmpty {
                        Text(p.capitalized).font(.orbitMonoFine).foregroundStyle(.secondary)
                    }
                    if let st = payload.status, !st.isEmpty {
                        Text(st.uppercased()).font(.orbitSectionLabel).tracking(0.4)
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background(Color.purple.opacity(0.14), in: Capsule())
                            .foregroundStyle(Color.purple)
                    }
                }
            }
            Spacer(minLength: 0)
            (Text(l10n.t(OrbitL10n.Sessions.transcriptOpen) + " ") + Text(Image(systemName: "chevron.right")))
                .font(.orbitLabel).foregroundStyle(Color.purple)
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(Color.gray.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
        .overlay(alignment: .leading) { Rectangle().fill(Color.purple).frame(width: 3) }
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay { RoundedRectangle(cornerRadius: 8).stroke(Color.primary.opacity(0.12), lineWidth: 1) }
        .contentShape(Rectangle())
        .onTapGesture { app.route(to: .session(payload.id)) }
    }
}

/// A single image carried by a tool_result (e.g. `Read` on a .png, or an MCP tool returning a
/// screenshot), decoded by the card from the inline bytes the runner delivered. Rendered as a rounded
/// thumbnail fitted to a cap — web parity with the inline preview the web transcript shows. On iOS a
/// tap expands it into the card's full-screen pager (like a sent-image thumbnail); macOS stays static,
/// matching the transcript's attachment thumbnails.
private struct ToolResultImageView: View {
    let item: PreviewImage
    var ns: Namespace.ID
    var onTap: () -> Void
    #if os(iOS)
    static let cap = CGSize(width: 300, height: 360)
    #else
    static let cap = CGSize(width: 240, height: 240)
    #endif

    /// Scale to touch the cap while keeping aspect ratio, never upscaling past native size, so the
    /// rounded border hugs the image (mirrors `ChatAttachmentImage.fitted`).
    private static func fitted(_ src: CGSize) -> CGSize {
        guard src.width > 0, src.height > 0 else { return cap }
        let k = min(cap.width / src.width, cap.height / src.height, 1)
        return CGSize(width: src.width * k, height: src.height * k)
    }

    var body: some View {
        if let img = item.inlineImage {
            let size = Self.fitted(img.size)
            Image(platformImage: img)
                .resizable().scaledToFit()
                .frame(width: size.width, height: size.height)
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.primary.opacity(0.08)) }
                .imageTap(onTap, sourceID: item.id, ns: ns)
        }
    }
}

/// The slot a tool-result image will occupy while its bytes are still being fetched back — the
/// server drops an oversized image's `data` from the preview (`MAX_IMAGE_PAYLOAD`), and a card that
/// opened on that block has nothing to draw until `resolveFull` returns the payload whole.
///
/// Sized to the very cap the picture lands in, so the swap barely moves the transcript, and drawn
/// in the same `.quaternary` fill the sent-image thumbnail waits in (`ChatAttachmentImage`) — the
/// two pending states should not be two different greys. The spinner is what separates "coming"
/// from "gone": a still empty box would read as a card that failed to render. Web parity:
/// `.chat-result-image-loading` in `Transcript.tsx`.
private struct ToolResultImagePlaceholder: View {
    var body: some View {
        RoundedRectangle(cornerRadius: 8)
            .fill(.quaternary)
            .frame(width: ToolResultImageView.cap.width, height: ToolResultImageView.cap.height)
            .overlay { ProgressView().controlSize(.small) }
    }
}

extension Color {
    /// A running tool or job's spinner: the web's brand on the Mac (`OrbitTokens` is macOS-only); the iPhone
    /// keeps the grey its `ProgressView` drew.
    static var toolSpinner: Color {
        #if os(macOS)
        OrbitTokens.Palette.brand
        #else
        .secondary
        #endif
    }
}

/// A tool row's tone, as its rail and icon draw it; the Job card (`JobCardView`) draws the shell's.
extension ToolTone {
    var color: Color {
        switch self {
        case .read:  return .blue
        #if os(macOS)
        case .exec:  return OrbitTokens.Palette.toneExec
        #else
        case .exec:  return .teal
        #endif
        case .write: return .orange
        case .agent: return .purple
        case .plain: return .secondary
        }
    }
}

/// The expandable detail under a tool row: a shell command, file content, a markdown plan/prompt,
/// or a red/green edit diff.
struct ToolBodyView: View {
    @Environment(\.l10n) private var l10n
    let kind: ToolBody
    /// Lines a command or code shows before its fold: the transcript's, or an approval card's 12.
    var foldLines = MonospaceOutputLayout.previewLineLimit
    var body: some View {
        switch kind {
        case .none:
            EmptyView()
        case .command(let cmd):
            CollapsibleMono(text: cmd, showsShellPrompt: true, viewerTitle: l10n.t(OrbitL10n.Sessions.composerMenuCommand), foldLines: foldLines)
                .padding(8)
                .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 6))
                .overlay { RoundedRectangle(cornerRadius: 6).stroke(Color.secondary.opacity(0.18), lineWidth: 1) }
        case .code(let code):
            CollapsibleMono(text: code, foldLines: foldLines)
        case .markdown(let md):
            MarkdownView(source: md, base: .aside)
                .font(.orbitProseAside).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .question(let questions):
            QuestionReplayView(questions: questions, outcome: nil)
        case .diff(let hunks):
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(hunks.enumerated()), id: \.offset) { _, hunk in
                    DiffHunkView(lines: ToolDisplay.numbered(hunk))
                }
            }
        }
    }
}

struct DiffHunkView: View {
    let lines: [ToolDisplay.NumberedDiffLine]
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, nl in
                DiffLineView(nl: nl)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .overlay { RoundedRectangle(cornerRadius: 6).stroke(Color.secondary.opacity(0.2), lineWidth: 1) }
    }
}

struct DiffLineView: View {
    @Environment(\.l10n) private var l10n
    let nl: ToolDisplay.NumberedDiffLine
    private var line: DiffLine { nl.line }
    // Fixed columns sized to their mono tokens: scale them with Dynamic Type or large sizes
    // truncate the line numbers / `+`-`-` signs while the code text grows.
    @ScaledMetric(relativeTo: .caption2) private var gutterWidth: CGFloat = 30
    @ScaledMetric(relativeTo: .caption) private var signWidth: CGFloat = 14
    var body: some View {
        if line.kind == .gap {
            HStack(spacing: 0) {
                gutterText("")
                gutterText("")
                Text(l10n.t(OrbitL10n.Sessions.transcriptDiffUnchanged, ["count": .number(line.gapCount)]))
                    .font(.orbitMonoFine).italic().foregroundStyle(.tertiary)
                    .padding(.leading, 6)
                Spacer(minLength: 0)
            }
            .padding(.vertical, 1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.secondary.opacity(0.06))
        } else {
            HStack(alignment: .top, spacing: 0) {
                gutter(nl.oldNumber)
                gutter(nl.newNumber)
                Text(sign).font(.orbitDiffLine).foregroundStyle(fg)
                    .frame(width: signWidth, alignment: .center)
                Text(line.text.isEmpty ? " " : line.text)
                    .font(.orbitDiffLine).foregroundStyle(fg)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.trailing, 6)
            }
            .padding(.vertical, 1)
            .background(bg)
        }
    }
    private func gutter(_ n: Int?) -> some View { gutterText(n.map(String.init) ?? "") }
    private func gutterText(_ s: String) -> some View {
        Text(s)
            .font(.orbitMonoFine).foregroundStyle(.tertiary)
            .frame(width: gutterWidth, alignment: .trailing)
            .padding(.vertical, 1)
            .background(Color.secondary.opacity(0.06))
    }
    private var sign: String { line.kind == .add ? "+" : line.kind == .del ? "-" : " " }
    private var fg: Color { line.kind == .add ? .green : line.kind == .del ? .red : .secondary }
    private var bg: Color { line.kind == .add ? Color.green.opacity(0.12) : line.kind == .del ? Color.red.opacity(0.12) : .clear }
}

/// Monospace text with line and byte budgets (Read/Bash output, file content). Short results can
/// expand in place; large ones leave the transcript cell capped and open in a dedicated viewer.
struct CollapsibleMono: View {
    @Environment(\.l10n) private var l10n
    let text: String
    var showsShellPrompt = false
    /// The full-size viewer's title; `Tool output` where none is named.
    var viewerTitle: String? = nil
    var foldLines = MonospaceOutputLayout.previewLineLimit
    /// Keeps each line whole and scrolls to a long one's end (a background process's log), instead of wrapping it.
    var scrollsSideways = false
    @State private var open = false
    @State private var showingFullOutput = false

    var body: some View {
        let layout = MonospaceOutputLayout(text: text, foldLines: foldLines)
        return VStack(alignment: .leading, spacing: 4) {
            Group {
                if scrollsSideways {
                    HorizontalScrollView(showsIndicators: false) {
                        transcriptText(layout.transcriptText(expanded: open)).fixedSize()
                    }
                } else {
                    transcriptText(layout.transcriptText(expanded: open))
                }
            }
            .font(.orbitMono)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            if layout.isCollapsible {
                if layout.requiresDedicatedViewer {
                    Button(viewerLabel(layout)) { showingFullOutput = true }
                        .buttonStyle(.plain).font(.orbitLabel).foregroundStyle(.blue)
                } else {
                    Button(inlineToggleLabel(layout)) {
                        open.toggle()
                    }
                    .buttonStyle(.plain).font(.orbitLabel).foregroundStyle(.blue)
                }
            }
        }
        .monospaceOutputViewer(isPresented: $showingFullOutput,
                               text: layout.text,
                               lineCount: layout.lineCount,
                               title: viewerTitle ?? l10n.t(OrbitL10n.Sessions.transcriptToolOutput))
    }

    @ViewBuilder
    private func transcriptText(_ value: String) -> some View {
        if showsShellPrompt {
            Text("$ ").foregroundColor(.blue).fontWeight(.semibold) + Text(value)
        } else {
            Text(value).foregroundStyle(Color.secondary)
        }
    }

    private func inlineToggleLabel(_ layout: MonospaceOutputLayout) -> String {
        if open { return l10n.t(OrbitL10n.Common.showLess) }
        guard layout.hiddenLineCount > 0 else { return l10n.t(OrbitL10n.Sessions.transcriptJobShowFull) }
        return l10n.t(OrbitL10n.Sessions.transcriptOutputShowMore, ["count": .number(layout.hiddenLineCount)])
    }

    private func viewerLabel(_ layout: MonospaceOutputLayout) -> String {
        layout.hiddenLineCount > 0
            ? l10n.t(OrbitL10n.Sessions.transcriptOutputViewAll, ["count": .text(layout.lineCount.formatted())])
            : l10n.t(OrbitL10n.Sessions.transcriptOutputViewFull)
    }
}

/// The one glyph a tool row ends on. Shared by a single call and by a folded run of them, so the
/// two can never drift into saying "done" in two different shapes. The spinner is self-drawn:
/// `ProgressView` renders blank once the transcript detaches and reattaches the row (see `SpinnerGlyph`).
struct ToolStatusGlyph: View {
    @Environment(\.l10n) private var l10n
    let status: ToolStatus
    var body: some View {
        switch status {
        case .running: SpinnerGlyph(color: .toolSpinner).accessibilityLabel(l10n.t(OrbitL10n.Sessions.projectStateRunning))
        case .ok:      Image(systemName: "checkmark.circle.fill").font(.orbitLabel).foregroundStyle(.green)
        case .error:   Image(systemName: "xmark.circle.fill").font(.orbitLabel).foregroundStyle(.red)
        }
    }
}

/// A stretch of work between two replies — its settled thinking and tool calls — folded into one
/// muted line ("Thought for 15s, ran 2 shell commands"; web parity: `StepsLine`). A tap opens the
/// rows it stands for and a second shuts them. A call still in flight is drawn under the line — what
/// it is doing, then its command — and joins the line once it answers.
///
/// Nothing opens it by itself. Opening on "something is running" would guarantee a collapse the
/// moment that call lands — the condition is transient — and a line snapping from N rows back to
/// one, at the live edge, is the transcript jumping under the reader's eyes. A failure doesn't open
/// it either: the line says how many failed, in red, and a tap says which.
struct StepsRowView: View, Equatable {
    @Environment(\.l10n) private var l10n
    let items: [TranscriptItem]
    let live: Bool
    /// Identity of the owning console so `Equatable` can ignore the `fullPayload` closure while
    /// still invalidating if the row moves to another console.
    let consoleID: ObjectIdentifier?
    var fullPayload: (@MainActor (Int) async -> JSONValue?)? = nil
    @State private var expanded = false
    /// macOS: the pointer over the line, which shows its caret (web `.chat-steps-line:hover`).
    @State private var hovering = false
    /// When a record link or an in-session find jump lands inside this steps group, expand so the
    /// matched tool call / thinking block is visible (web parity: `REVEAL_EVENT` on `.chat-steps`).
    @Environment(\.revealedItemID) private var revealedItemID

    /// `live`: whether the turn is still running — only then is a call without its answer drawn under
    /// the line as in flight (`StepsSummary.make`).
    init(items: [TranscriptItem], live: Bool = true, consoleID: ObjectIdentifier? = nil,
         fullPayload: (@MainActor (Int) async -> JSONValue?)? = nil) {
        self.items = items
        self.live = live
        self.consoleID = consoleID
        self.fullPayload = fullPayload
    }

    static func == (lhs: StepsRowView, rhs: StepsRowView) -> Bool {
        lhs.live == rhs.live && lhs.consoleID == rhs.consoleID && lhs.items == rhs.items
    }

    var body: some View {
        // Compute in `body` (gated by `.equatable()`) rather than `init` so unchanged folded runs
        // skip `StepsSummary.make` completely during transcript list diffs.
        let summary = StepsSummary.make(items, live: live, l10n: l10n)
        VStack(alignment: .leading, spacing: 6) {
            if !summary.line.isEmpty { line(summary) }
            if expanded {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(items) { item in
                        TranscriptItemView(item: item, fullPayload: fullPayload)
                    }
                }
                .padding(.leading, 10)
                .overlay(alignment: .leading) { Rectangle().fill(Color.primary.opacity(0.14)).frame(width: 2) }
            } else {
                ForEach(summary.live) { call in liveLine(call) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // Open and close instantly. Animating this row means SwiftUI interpolating its contents
        // while the UICollectionView behind the List re-measures and animates the same cell —
        // both driving one height, which is the flicker. A single card gets away with it because
        // its delta is one body; a stretch of nine rows appearing at once does not. Belt and braces:
        // the tap uses no `withAnimation` AND an animation inherited from an ancestor's
        // transaction is refused here, so nothing off-screen can re-animate the fold.
        .animation(nil, value: expanded)
        .onChange(of: revealedItemID, initial: true) { _, target in
            guard let target, !expanded else { return }
            if items.contains(where: { $0.id == target }) {
                expanded = true
            }
        }
    }

    /// The muted sentence and its failures. Touch has no hover, so the chevron stays, faint, to say
    /// the line opens. The Mac draws the web's line (board docs/mocks/macos-web-alignment, session row "Tool and
    /// card rows"): 13 in `--text-3`, `--text-2` under the pointer, its caret shown only then or while open.
    private func line(_ summary: StepsSummary) -> some View {
        HStack(spacing: 6) {
            (Text(summary.line).foregroundColor(lineInk)
                + Text(summary.failed > 0
                       ? " · " + l10n.t(OrbitL10n.Sessions.displayCountFailed, ["count": .text("\(summary.failed)")])
                       : "").foregroundColor(.red))
                .font(lineFont)
                .lineLimit(2)
            // Turned, not swapped — see ToolCardView: the two chevron symbols are different sizes.
            Image(systemName: "chevron.right")
                .font(.orbitMeta.weight(.semibold)).foregroundStyle(.tertiary)
                .rotationEffect(.degrees(expanded ? 90 : 0))
                .opacity(caretShown ? 1 : 0)
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
        .onTapGesture { expanded.toggle() }
        #if os(macOS)
        .onHover { hovering = $0 }
        #endif
    }

    #if os(macOS)
    private var lineInk: Color { hovering ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text3 }
    private var lineFont: Font { .orbitListSubtitle }
    private var caretShown: Bool { hovering || expanded }
    #else
    private var lineInk: Color { .secondary }
    private var lineFont: Font { .orbitLabel }
    private var caretShown: Bool { true }
    #endif

    /// `● Show prisma datasource config`, then `⎿ $ grep …` for a shell call that said what it does.
    private func liveLine(_ call: StepsSummary.Live) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 8) {
                Circle().fill(Color.secondary).frame(width: 7, height: 7)
                Text(call.text)
                    .font(liveTitleFont(mono: call.mono))
                    .foregroundStyle(.primary)
                    .lineLimit(1).truncationMode(.tail)
            }
            if let command = call.command {
                Text("⎿ $ \(command)")
                    .font(liveCommandFont).foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.tail)
                    .padding(.leading, 4)
            }
        }
    }

    #if os(macOS)
    private func liveTitleFont(mono: Bool) -> Font { mono ? .orbitStepLiveMono : .orbitStepLive }
    private var liveCommandFont: Font { .orbitMonoCompact }
    #else
    private func liveTitleFont(mono: Bool) -> Font { mono ? .orbitMono : .orbitLabel }
    private var liveCommandFont: Font { .orbitMonoFine }
    #endif
}
