import SwiftUI
import OrbitKit

// Orbit's own Agents (`mcp__orbit__delegate`) as the conversation draws them — board
// docs/mocks/subagent-ios-highlight: ① the block's second and third lines and its Changed files, ② a
// group of Agents started together, ③ the session's Agents behind one line of the composer band. The
// words are OrbitKit's (`SubagentBlock`, `SubagentGroup`, `SubagentSessionSummary`).

/// An engine's colour, for its chip's mark and wash.
private func engineTint(_ engine: String?) -> Color {
    switch engine {
    case "claude": return Color(red: 0.85, green: 0.47, blue: 0.34)
    case "dsh": return Color(red: 0.30, green: 0.42, blue: 1.0)
    case "kimi": return Color(red: 0.10, green: 0.45, blue: 0.95)
    case "antigravity": return Color(red: 0.26, green: 0.52, blue: 0.96)
    case "cursor", "codex", "opencode", "grok", "pi": return .primary
    default: return .secondary
    }
}

/// `[C] Claude Sonnet 5.5`: the engine's mark and short name, then the model.
struct AgentEngineChip: View {
    let engine: String?
    let name: String?
    let model: String?
    /// The model's name already says the engine's: the mark stands for it alone.
    var modelNamesEngine = false

    var body: some View {
        let tint = engineTint(engine)
        HStack(spacing: 4) {
            if let name {
                Text(String(name.prefix(1)))
                    .font(.orbitSectionLabel.weight(.heavy))
                    .foregroundStyle(Color(white: 1))
                    .frame(width: 14, height: 14)
                    .background(tint, in: RoundedRectangle(cornerRadius: 4))
                if !modelNamesEngine || model == nil { Text(name).fontWeight(.semibold) }
            }
            if let model {
                Text(model).fontWeight(modelNamesEngine ? .semibold : .regular)
                    .lineLimit(1).truncationMode(.middle)
            }
        }
        .font(.orbitLabel)
        .foregroundStyle(engine == nil ? AnyShapeStyle(.secondary) : AnyShapeStyle(.primary))
        .padding(.leading, name == nil ? 6 : 3).padding(.trailing, 6).padding(.vertical, 2)
        .background(tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
    }
}

/// `Read-only`, `on orbit-macos`: a fact about the run, in a grey chip.
struct AgentFact: View {
    let symbol: String
    let text: String

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: symbol).font(.orbitSectionLabel.weight(.semibold))
            Text(text)
        }
        .font(.orbitLabel)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 6).padding(.vertical, 2)
        .background(Color.gray.opacity(0.14), in: RoundedRectangle(cornerRadius: 6))
    }
}

/// Who did the work and where: `Claude →`, the chip, the tier and type, Read-only, the machine.
struct AgentIdentityLine: View {
    let block: SubagentBlock
    var showsMeta = true
    /// What ends the line where a row has no room of its own for it: `22s · <$0.01`.
    var trailing: String? = nil
    @Environment(\.l10n) private var l10n

    var body: some View {
        FlowLayout(spacing: 5) {
            if let from = block.fromEngine {
                Text("\(from) →").font(.orbitLabel).foregroundStyle(.secondary)
            }
            if block.engineName != nil || block.model != nil {
                AgentEngineChip(engine: block.engine, name: block.engineName, model: block.model,
                                modelNamesEngine: block.modelNamesEngine)
            }
            if showsMeta, !block.meta.isEmpty {
                Text(block.meta).font(.orbitLabel).foregroundStyle(.secondary)
            }
            if block.readonly { AgentFact(symbol: "lock.fill", text: l10n.t(OrbitL10n.Sessions.subagentReadOnly)) }
            if let workspace = block.workspace { AgentFact(symbol: "desktopcomputer", text: workspace) }
            if let synced = block.synced { AgentFact(symbol: "arrow.up.circle", text: synced) }
            if let returned = block.returned { AgentFact(symbol: "arrow.down.circle", text: returned) }
            if let trailing {
                Text(trailing).font(.orbitLabel).foregroundStyle(.secondary).monospacedDigit()
            }
        }
    }
}

/// An Agent's second and third lines under its row: who and where, then what came of it — or, while it
/// runs, what it is on, how long it has run and how many steps it has taken.
struct AgentBlockLines: View {
    let block: SubagentBlock
    /// What the running Agent is on right now (`ToolCardView.liveActivity`); nil once it is open.
    let live: String?
    let steps: Int
    /// A background run that has ended: the card draws its ending under these lines
    /// (`SubagentFoldedEnd`), so the third line is not drawn and the time ends the second.
    var endsOnCard = false
    @Environment(\.l10n) private var l10n

    var body: some View {
        #if os(macOS)
        // Web parity (`subagentMeta` + `SubagentLiveLine`): no live elapsed timer while running;
        // once ended, the duration sits inline at the end of the identity line rather than floating
        // on the far right of a third row.
        VStack(alignment: .leading, spacing: 4) {
            AgentIdentityLine(block: block, trailing: block.running ? nil : block.numbers)
            if endsOnCard {
            } else if let wait = block.slotWait, block.running {
                SubagentQueuedLine(slotWait: wait)
            } else if block.running {
                if let live {
                    outcomeRow(text: live, italic: true, numbers: nil)
                }
            } else if let outcome = block.outcome {
                outcomeRow(text: outcome, italic: false, numbers: nil)
            }
        }
        #else
        VStack(alignment: .leading, spacing: 4) {
            AgentIdentityLine(block: block, trailing: endsOnCard ? block.numbers : nil)
            if endsOnCard {
            } else if let wait = block.slotWait, block.running {
                SubagentQueuedLine(slotWait: wait)
            } else if block.running {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let elapsed = block.startedAt.map { context.date.timeIntervalSince($0) }
                    outcomeRow(text: live, italic: true,
                               numbers: SubagentBlock.runningNumbers(elapsed: elapsed, steps: steps, l10n: l10n))
                }
            } else if block.outcome != nil || block.numbers != nil {
                outcomeRow(text: block.outcome, italic: false, numbers: block.numbers)
            }
        }
        #endif
    }

    @ViewBuilder
    private func outcomeRow(text: String?, italic: Bool, numbers: String?) -> some View {
        if text != nil || numbers != nil {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if let text {
                    if !italic {
                        Image(systemName: "arrow.turn.down.right").font(.orbitMeta).foregroundStyle(.tertiary)
                    }
                    Text(text)
                        .font(italic ? .orbitMonoFine.italic() : .orbitLabel.weight(block.outcomeIsFiles ? .semibold : .regular))
                        .foregroundStyle(block.outcomeIsFailure ? AnyShapeStyle(Color.red)
                                         : italic ? AnyShapeStyle(.secondary) : AnyShapeStyle(.primary))
                        .lineLimit(1).truncationMode(.tail)
                }
                Spacer(minLength: 4)
                if let numbers {
                    Text(numbers).font(.orbitMonoFine).foregroundStyle(.secondary).monospacedDigit().fixedSize()
                }
            }
        }
    }
}

/// The paths an Agent wrote, in the opened block: still in the working tree, not committed.
struct AgentChangedFiles: View {
    let paths: [String]
    @Environment(\.l10n) private var l10n

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(l10n.t(OrbitL10n.Sessions.subagentChangedFiles)).fontWeight(.semibold)
                Spacer()
                Text(l10n.t(OrbitL10n.Sessions.subagentNotCommitted)).foregroundStyle(.secondary)
            }
            .font(.orbitLabel)
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(Color.primary.opacity(0.04))
            ForEach(paths, id: \.self) { path in
                Divider()
                Text(path)
                    .font(.orbitMonoFine)
                    .lineLimit(1).truncationMode(.head)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .textSelection(.enabled)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.primary.opacity(0.1)))
    }
}

/// Agents started together (`TranscriptRow.agents`), as one group: a head that adds them up and a bar
/// of how far they have got, then a two-line row for each. A row opens in place to the member's Why,
/// steps, changed files and result — one at a time; the others stay as they are.
struct AgentGroupView: View {
    let cards: [ToolCard]
    var fullPayload: (@MainActor (Int) async -> JSONValue?)? = nil
    @Environment(\.taskActivity) private var taskActivity
    @Environment(\.l10n) private var l10n
    @State private var openID: String?

    var body: some View {
        let runs = cards.map { taskActivity?.subagentRun($0.id) }
        let blocks = zip(cards, runs).map { card, run in
            SubagentBlock.describe(input: card.input, run: run, status: card.status,
                                   parentEngine: taskActivity?.parentEngine,
                                   result: SubagentResult.text(callResult: card.result, run: run),
                                   l10n: l10n)
        }
        let group = SubagentGroup.describe(blocks, runs: runs, parentEngine: taskActivity?.parentEngine, l10n: l10n)
        VStack(alignment: .leading, spacing: 0) {
            head(group)
            ForEach(Array(cards.enumerated()), id: \.element.id) { i, card in
                Divider().padding(.leading, 27)
                member(card, blocks[i])
            }
        }
        .padding(.leading, 12).padding(.trailing, 10).padding(.top, 8).padding(.bottom, 2)
        .background(Color.purple.opacity(0.035), in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.purple.opacity(0.28)))
        .overlay(alignment: .leading) {
            RoundedRectangle(cornerRadius: 1.5).fill(Color.purple).frame(width: 3).padding(.vertical, 8)
        }
        .animation(nil, value: openID)
    }

    private func head(_ group: SubagentGroup) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 7) {
                Image(systemName: "sparkle")
                    .font(.orbitMeta).foregroundStyle(.purple)
                    .frame(width: 20, height: 20)
                    .background(Color.purple.opacity(0.14), in: RoundedRectangle(cornerRadius: 5))
                Text(group.title).font(.orbitMono.weight(.semibold))
                Text(group.progress).font(.orbitLabel).foregroundStyle(.secondary).lineLimit(1)
                Spacer(minLength: 0)
                if group.running > 0 {
                    ToolStatusGlyph(status: .running)
                } else if group.queued > 0 {
                    Image(systemName: "clock").font(.orbitLabel).foregroundStyle(.secondary)
                } else {
                    ToolStatusGlyph(status: group.failed > 0 ? .error : .ok)
                }
            }
            let facts = [group.engines, group.machines].compactMap { $0 }
            if !facts.isEmpty {
                Text(facts.joined(separator: " · "))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .padding(.leading, 27)
            }
            // One segment per Agent, as far as it has got: ended well, failed, actively running, queued.
            HStack(spacing: 3) {
                ForEach(0..<(group.done + group.failed + group.running + group.queued), id: \.self) { i in
                    Capsule()
                        .fill(i < group.done ? Color.green
                              : i < group.done + group.failed ? Color.red
                              : i < group.done + group.failed + group.running ? Color.purple.opacity(0.45)
                              : Color.gray.opacity(0.32))
                        .frame(maxWidth: .infinity)
                        .frame(height: 4)
                }
            }
            .padding(.leading, 27).padding(.bottom, 6)
        }
    }

    @ViewBuilder
    private func member(_ card: ToolCard, _ block: SubagentBlock) -> some View {
        let open = openID == card.id
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 7) {
                Group {
                    if block.queued {
                        Image(systemName: "clock").font(.orbitLabel).foregroundStyle(.secondary)
                    } else if !block.running, let run = taskActivity?.subagentRun(card.id) {
                        SubagentEndGlyph(status: run.status)
                    } else {
                        ToolStatusGlyph(status: block.running ? .running : card.status)
                    }
                }
                .frame(width: 20)
                Text(card.input["description"]?.stringValue ?? l10n.t(OrbitL10n.Sessions.approvalAgent))
                    .font(.orbitLabel.weight(open ? .semibold : .regular))
                    .foregroundStyle(block.queued ? .secondary : .primary)
                    .lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 0)
                if let wait = block.slotWait, block.queued {
                    Text(SubagentBlock.queuePosition(wait, l10n: l10n) ?? l10n.t(OrbitL10n.Sessions.subagentQueued))
                        .font(.orbitMonoFine).foregroundStyle(.secondary)
                        .padding(.horizontal, 5).padding(.vertical, 1)
                        .background(Color.gray.opacity(0.14), in: RoundedRectangle(cornerRadius: 4))
                }
                Image(systemName: "chevron.right")
                    .font(.orbitMeta.weight(.semibold)).foregroundStyle(.tertiary)
                    .rotationEffect(.degrees(open ? 90 : 0))
            }
            if let wait = block.slotWait, block.queued, !open {
                SubagentQueuedLine(slotWait: wait)
                    .padding(.leading, 27)
            } else {
                AgentIdentityLine(block: block, showsMeta: open, trailing: block.numbers)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.leading, 27)
            }
            if open {
                ToolCardView(card: card, fullPayload: fullPayload, showsHeader: false, l10n: l10n)
                    .padding(.leading, 27).padding(.top, 4)
            }
        }
        .padding(.vertical, 7)
        .contentShape(Rectangle())
        .onTapGesture { openID = open ? nil : card.id }
        .accessibilityAddTraits(.isButton)
    }
}

/// The composer band's card for the session's Agents (docs/mocks/agents-band-models): what the running one
/// is doing and where, or with none running where the work went — the machines first, then each model with
/// how many runs took it. No cost, and no failure count: the owner can do nothing about a failed run (the
/// agent that started it was told), and its row in the list keeps its red mark. Always one line: what does
/// not fit gives way in order (the title, the models after the first, then the words, then the models), the
/// machines last. It opens in place, as the Sandboxes card does, to every run (`AgentsList`); a row folds the
/// list and scrolls the conversation to its block, as the web's strip does. Absent until the session has
/// started one.
struct AgentsBandRow: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    @State private var open = false

    var body: some View {
        let session = app.session(id: console.sessionID)
        if let summary = SubagentSessionSummary.make(Array(console.subagentRuns.values),
                                                     parentEngine: session?.engine, parentModel: session?.model) {
            VStack(spacing: 0) {
                Button { withAnimation(.easeOut(duration: 0.12)) { open.toggle() } } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "sparkle").font(.orbitMeta).foregroundStyle(.purple)
                        // One line, as the Background row's label: never broken into "Ag / ent / s".
                        Text(l10n.t(OrbitL10n.Sessions.subagentAgents)).font(.orbitLabel.weight(.semibold)).lineLimit(1).fixedSize()
                        if summary.running > 0 || summary.queued > 0 {
                            AgentsBandRunning(summary: summary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        } else {
                            Text(summary.bandWords(l10n)).font(.orbitMeta).monospacedDigit().foregroundStyle(.secondary)
                                .fixedSize()
                            if summary.spread { AgentsBandSpread(summary: summary) }
                            Spacer(minLength: 4)
                        }
                        // The app's one running mark, as the Background row draws it (`BackgroundRowMarkView`).
                        if summary.running > 0 {
                            SpinnerGlyph(color: .accentColor)
                        } else if summary.queued > 0 {
                            Image(systemName: "clock").font(.orbitMeta).foregroundStyle(.secondary)
                        }
                        Image(systemName: open ? "chevron.down" : "chevron.right")
                            .font(.orbitMeta.weight(.semibold)).foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 3).frame(minHeight: 30)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(summary.spokenWords(l10n))
                .accessibilityHint(l10n.t(open ? OrbitL10n.Sessions.subagentHidesAgents : OrbitL10n.Sessions.subagentShowsAgents))
                if open {
                    // As the Sandboxes card's list: its own height while it fits, else it scrolls.
                    let list = AgentsList(summary: summary, parentEngine: session?.engine,
                                          items: { console.state.subagentItems[$0] ?? [] }) { id in
                        open = false
                        console.revealAgent(id)
                    }
                    ViewThatFits(in: .vertical) {
                        list.fixedSize(horizontal: false, vertical: true)
                        ScrollView { list }.frame(maxHeight: 320)
                    }
                    .frame(maxHeight: 320, alignment: .top)
                    .fixedSize(horizontal: false, vertical: true)
                }
            }
            .composerBandCard()
            .padding(.bottom, .composerBandGap)
        }
    }
}

/// The running Agent's title, then where it runs (board ④): the whole title and the model's name when
/// both fit; else the title is cut first, down to a readable stub, and the name stays; else the name
/// gives way to the mark, beside the whole title or after a cut one. A cut title fills the line up to
/// the chip, so no gap sits before the failures.
private struct AgentsBandRunning: View {
    let summary: SubagentSessionSummary
    @Environment(\.l10n) private var l10n

    var body: some View {
        let title = Text(summary.bandWords(l10n)).font(.orbitMeta).foregroundStyle(.secondary).lineLimit(1)
        // Measured at its stub (idealWidth), laid out over all the room the chip leaves.
        let cut = title.frame(minWidth: 80, idealWidth: 80, maxWidth: .infinity, alignment: .leading)
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { title.fixedSize(); AgentsBandCurrent(summary: summary, named: true) }
            HStack(spacing: 8) { cut; AgentsBandCurrent(summary: summary, named: true) }
            HStack(spacing: 8) { title.fixedSize(); AgentsBandCurrent(summary: summary, named: false) }
            HStack(spacing: 8) { cut; AgentsBandCurrent(summary: summary, named: false) }
        }
    }
}

/// Where the running Agent runs: its machine when it went to another one, else its model when that is
/// not the session's own — the chip with its name, or its mark alone (`named` false).
private struct AgentsBandCurrent: View {
    let summary: SubagentSessionSummary
    let named: Bool

    var body: some View {
        if let run = summary.current {
            if let place = run.place {
                AgentFact(symbol: "desktopcomputer", text: place).lineLimit(1).fixedSize()
                    .help(run.placeHelp ?? "")
            } else if !summary.currentIsOwnModel, let label = SubagentSessionSummary.modelLabel(run) {
                AgentBandChip(engine: run.engine, label: named ? label : nil).fixedSize()
            }
        }
    }
}

/// Where the work went, with none running: the machines first, then the models most runs first, each
/// with its count. What does not fit gives way: the models after the first fold into "+n", then the
/// words go and the marks keep their counts; the machines stay.
private struct AgentsBandSpread: View {
    let summary: SubagentSessionSummary
    @Environment(\.l10n) private var l10n

    var body: some View {
        ViewThatFits(in: .horizontal) {
            line(words: true, allModels: true)
            line(words: true, allModels: false)
            line(words: false, allModels: true)
            line(words: false, allModels: false)
            line(words: false, allModels: false, models: false)
        }
    }

    private func line(words: Bool, allModels: Bool, models: Bool = true) -> some View {
        let shown = allModels ? summary.models : Array(summary.models.prefix(1))
        let folded = summary.models.count - shown.count
        return HStack(spacing: 5) {
            if summary.elsewhere {
                AgentFact(symbol: "desktopcomputer",
                          text: words ? l10n.t(OrbitL10n.Sessions.subagentMachines, ["count": .text("\(summary.machines.count)")])
                              : "\(summary.machines.count)")
            }
            if models {
                ForEach(Array(shown.enumerated()), id: \.offset) { _, m in
                    AgentBandChip(engine: m.engine, label: words ? m.label : nil, count: m.count)
                }
                if folded > 0 {
                    Text("+\(folded)").font(.orbitLabel).foregroundStyle(.secondary)
                        .padding(.horizontal, 5).padding(.vertical, 2)
                        .background(Color.gray.opacity(0.14), in: RoundedRectangle(cornerRadius: 6))
                }
            }
        }
        .lineLimit(1)
        .fixedSize()
    }
}

/// `[C] Opus 5.5 ×9` on the band: the coding agent's mark, the model unless there is no room for it, and
/// how many runs took it. `AgentEngineChip`'s look.
struct AgentBandChip: View {
    let engine: String?
    let label: String?
    var count: Int? = nil

    var body: some View {
        let tint = engineTint(engine)
        HStack(spacing: 4) {
            if let engine {
                Text(String(SubagentBlock.shortName(engine).prefix(1)))
                    .font(.orbitSectionLabel.weight(.heavy))
                    .foregroundStyle(Color(white: 1))
                    .frame(width: 14, height: 14)
                    .background(tint, in: RoundedRectangle(cornerRadius: 4))
            }
            if let label { Text(label).lineLimit(1) }
            if let count { Text("×\(count)").foregroundStyle(.secondary).monospacedDigit() }
        }
        .font(.orbitLabel)
        .padding(.leading, engine == nil ? 6 : 3).padding(.trailing, label == nil && count == nil ? 3 : 6)
        .padding(.vertical, 2)
        .background(tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
        .fixedSize()
    }
}

/// Every Agent the session started, the running ones first, in the Agents card opened. No cost is shown,
/// not even a run's own. A row folds the list and scrolls the conversation to its block.
/// Each row has one shape (board docs/mocks/agents-sheet-rows): the title with its time on the right,
/// then the engine's mark, the model and the machine on one line that never wraps; a running row adds
/// what it is on right now.
struct AgentsList: View {
    let summary: SubagentSessionSummary
    let parentEngine: String?
    /// A run's own transcript, by its call: where the running row's current step comes from.
    var items: (String) -> [TranscriptItem] = { _ in [] }
    let reveal: (String) -> Void
    @Environment(\.l10n) private var l10n

    var body: some View {
        // One list, the running ones first (`summary.rows`' order), with no Running / Done headings:
        // each row's status mark already tells them apart.
        VStack(alignment: .leading, spacing: 0) {
            ForEach(summary.rows) { run in
                Divider()
                row(run)
            }
        }
    }

    private func row(_ run: SubagentRunView) -> some View {
        let block = SubagentBlock.describe(input: .object([:]), run: run, status: .ok,
                                           parentEngine: parentEngine, l10n: l10n)
        return Button { reveal(run.toolUseId) } label: {
            HStack(alignment: .top, spacing: 10) {
                Group {
                    if block.queued {
                        Image(systemName: "clock").font(.orbitLabel).foregroundStyle(.secondary)
                    } else if block.running {
                        SpinnerGlyph(color: .accentColor)
                    } else if SubagentCardEnd.tone(run.status) == .ok {
                        // Grey: a finished run is the usual case, so only a running or failed one stands out.
                        Image(systemName: "checkmark").font(.orbitLabel.weight(.semibold)).foregroundStyle(.tertiary)
                    } else {
                        SubagentEndGlyph(status: run.status)
                    }
                }
                .frame(width: 18)
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(run.description ?? run.type).font(.orbitLabel.weight(.semibold)).lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        time(block, run)
                    }
                    identity(block, run)
                    if let wait = block.slotWait, block.queued {
                        Text(SubagentBlock.queuedLine(wait, l10n: l10n))
                            .font(.orbitMeta).foregroundStyle(.secondary)
                            .lineLimit(1).truncationMode(.tail)
                    } else if block.running, let live = ToolCardView.liveActivity(in: items(run.toolUseId), l10n: l10n) {
                        Text(live).font(.orbitMonoFine.italic()).foregroundStyle(.secondary)
                            .lineLimit(1).truncationMode(.tail)
                    }
                }
                Image(systemName: "chevron.right").font(.orbitMeta.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 10).padding(.vertical, 5)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// How long it took, or — while it runs — how long it has run, in the accent colour.
    @ViewBuilder
    private func time(_ block: SubagentBlock, _ run: SubagentRunView) -> some View {
        if let wait = block.slotWait, block.queued {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                Text(SubagentBlock.waitingElapsed(since: wait.since, now: context.date, l10n: l10n))
                    .font(.orbitMonoFine).monospacedDigit().foregroundStyle(.secondary).fixedSize()
            }
        } else if block.running {
            if let start = block.startedAt {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text(l10n.spanWords(WikiRunsLogic.duration(max(0, context.date.timeIntervalSince(start)))))
                        .font(.orbitMonoFine).monospacedDigit().foregroundStyle(Color.accentColor).fixedSize()
                }
            }
        } else if let duration = SubagentBlock.duration(run) {
            Text(l10n.spanWords(duration)).font(.orbitMonoFine).monospacedDigit().foregroundStyle(.secondary).fixedSize()
        }
    }

    /// `[C] DeepSeek V4.1 Flash · orbit-ws04 · 3 files`: plain words, one line. This machine is not named;
    /// an ending other than done says so (`Failed` in red).
    private func identity(_ block: SubagentBlock, _ run: SubagentRunView) -> some View {
        var parts: [String] = []
        if let model = SubagentSessionSummary.sheetModelLabel(run) { parts.append(model) }
        if let place = run.place { parts.append(place) }
        if block.outcomeIsFiles {
            parts.append(l10n.t(OrbitL10n.Sessions.trayFiles, ["count": .number(block.changedFiles.count)]))
        }
        let ending = SubagentCardEnd.tone(run.status) == .ok || block.running ? nil : block.outcome
        return HStack(spacing: 5) {
            if let engine = block.engine {
                Text(String(SubagentBlock.shortName(engine).prefix(1)))
                    .font(.orbitSectionLabel.weight(.heavy))
                    .foregroundStyle(Color(white: 1))
                    .frame(width: 14, height: 14)
                    .background(engineTint(engine), in: RoundedRectangle(cornerRadius: 4))
            }
            Text(parts.joined(separator: " · ")).foregroundStyle(.secondary)
                .lineLimit(1).truncationMode(.middle)
            if let ending {
                Text("· \(ending)").foregroundStyle(block.outcomeIsFailure ? AnyShapeStyle(Color.red) : AnyShapeStyle(.secondary))
                    .lineLimit(1).fixedSize()
            }
        }
        .font(.orbitLabel)
    }
}
