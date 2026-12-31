import SwiftUI
import OrbitKit

extension CGFloat {
    /// The folded composer band's pill (`FoldedBandBar`): small, as Safari's folded address bar is,
    /// and still a capsule a thumb finds.
    static let foldedBandPill: CGFloat = 30
    /// How far the pill stands off the screen's bottom edge — over the home indicator, inside the
    /// strip the screen's own bottom inset keeps, as Safari's folded bar does.
    static let foldedBandPillFoot: CGFloat = 22
}

/// The fold's timings (the owner, 2026-11-30, the plan board fold-plan.html): the glass changes shape
/// over `shape`; what the band shows is gone by 45% of it and back from about 40% on the way open;
/// the pill's marks come in from 50%. A debug build stretches them all by `-orbit.bandFoldSlowdown n`
/// (the argument domain of UserDefaults), so a recording can show every step of the motion.
enum BandFoldMotion {
    static var slowdown: Double {
        #if DEBUG
        let n = UserDefaults.standard.double(forKey: "orbit.bandFoldSlowdown")
        return n > 0 ? n : 1
        #else
        return 1
        #endif
    }

    /// The glass: one smooth curve, no bounce.
    static var shape: Animation { .smooth(duration: 0.35 * slowdown) }
    /// The band's members leaving as it folds, and coming back as it opens.
    static var bandOut: Animation { .easeIn(duration: 0.16 * slowdown) }
    static var bandIn: Animation { .easeOut(duration: 0.21 * slowdown).delay(0.14 * slowdown) }
    /// The pill's marks: in over the second half, out at once.
    static var pillIn: Animation { .easeOut(duration: 0.17 * slowdown).delay(0.18 * slowdown) }
    static var pillOut: Animation { .easeIn(duration: 0.1 * slowdown) }
}

/// The band behind its bar while it is folded (`ConsoleView.foldsBand`): no height, faded, out of
/// reach and out of VoiceOver's — but still there, so an open list, the branch bar's sheet host and
/// the composer's own field keep their state, as the typing fold keeps them (`TypingFold`). Never
/// cut to its frame: folded it is invisible, and glass cut at a frame loses its rim and shadow.
/// Where the composer's glass folds into the pill (`sinks`), the members sink toward it as they fade,
/// on their own quicker timing (`BandFoldMotion`), so they are gone while the glass is still shrinking.
struct ComposerBandFold: ViewModifier {
    let folded: Bool
    var sinks = false

    func body(content: Content) -> some View {
        content
            .frame(height: folded ? 0 : nil, alignment: .bottom)
            .animation(sinks ? (folded ? BandFoldMotion.bandOut : BandFoldMotion.bandIn) : nil) {
                $0.opacity(folded ? 0 : 1)
                    .scaleEffect(sinks && folded ? 0.92 : 1, anchor: .bottom)
                    .offset(y: sinks && folded ? 24 : 0)
            }
            .allowsHitTesting(!folded)
            .accessibilityHidden(folded)
    }
}

#if os(iOS)
/// A phone's composer band folded to one small pill while the reader goes back through the history
/// (the owner, 2026-10-16: the parking strip and the composer shrink to a thin row, and a tap brings
/// them back; 2026-11-11: like Safari's address bar, one centred pill that says one thing). It leads
/// with a blue dot while a turn runs, and an orange mark when something in the band waits on the
/// reader; then a draft not yet sent, or else one mark for each of the session's cards
/// (`FoldedBand`), or else the composer's placeholder. It carries no jump: the floating disc is back
/// once the band opens. A tap opens the band where the reader is: no scroll, no keyboard. When the
/// pill stands is `ConsoleView.foldsBand`'s to say.
@available(iOS 26.0, *)
struct FoldedBandBar: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    /// Whether it draws its own capsule of glass: only under Reduce Motion. Otherwise its glass is the
    /// composer card's, shrunk to it (`ConsoleView.bandGlass`), and the pill is only what it says.
    let drawsGlass: Bool
    /// Open the band where the reader is.
    let open: () -> Void

    var body: some View {
        let draft = FoldedBand.draftLine(console.composerText)
        let session = app.session(id: console.sessionID)
        // What holds the branch bar's Merge back, and what the dot says: a turn in flight.
        let turnActive = WorktreeBarLogic.turnActive(status: session?.effectiveRunStatus ?? console.sessionStatus,
                                                     runningSubagents: session?.runningSubagentCount,
                                                     sending: console.sending || console.awaitingReply)
        let tasks = taskCard
        let branch = branchMark(turnActive: turnActive)
        let lead = FoldedBand.lead(draft: draft, hasMarks: watching != nil || processes != nil
                                   || tasks != nil || agents != nil || branch != nil)
        Button(action: open) {
            HStack(spacing: 8) {
                if turnActive {
                    Circle().fill(Color.accentColor).frame(width: 7, height: 7)
                }
                if needsAttention {
                    Image(systemName: "exclamationmark.circle.fill")
                        .font(.orbitLabel)
                        .foregroundStyle(.orange)
                }
                switch lead {
                case .draft(let words):
                    Image(systemName: "pencil").font(.orbitMeta).foregroundStyle(.secondary)
                    Text(words)
                        .font(.orbitLabel)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                case .marks:
                    marks(tasks: tasks, branch: branch)
                case .placeholder:
                    Text(console.replyContext?.placeholder ?? l10n.t(OrbitL10n.Sessions.composerMessagePlaceholder))
                        .font(.orbitLabel)
                        .foregroundStyle(.tertiary)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 13)
            .frame(height: .foldedBandPill)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .modifier(PillGlass(draws: drawsGlass))
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.transcriptBandShow))
        .accessibilityValue(spoken(draft: draft, turnActive: turnActive, tasks: tasks, branch: branch))
    }

    // MARK: - the marks

    private var watching: Int? {
        app.watches?.summary(for: console.sessionID)?.beyondTasks?.watches.count
    }

    /// One mark per card, in the band's order: Watching, Background processes, Tasks, the branch.
    private func marks(tasks: SessionTaskCard?, branch: FoldedBand.Branch?) -> some View {
        HStack(spacing: 10) {
            if let watching {
                mark("eye", "\(watching)")
            }
            if let processes {
                mark("terminal", processes)
            }
            if let tasks {
                let part = FoldedBand.tasks(tasks, l10n: l10n)
                mark("checkmark.square", part.text, tint: part.failed ? .red : nil)
            }
            if let agents {
                // The session's Agents (`AgentsBandRow`): how many, no cost.
                mark("sparkle", agents.capsule, tint: .purple)
            }
            if let branch {
                switch branch {
                case .landed(let words):
                    // The merge slot's own chip (`WTChip`). The one mark that gives way: a long
                    // target ("Merged → scratch/…") is cut at its tail rather than widening the pill.
                    Text(words).font(.orbitLabel.weight(.semibold)).foregroundStyle(.green)
                        .truncationMode(.tail)
                case .merging:
                    Text(l10n.t(OrbitL10n.Sessions.transcriptBandMerging)).font(.orbitLabel).foregroundStyle(.secondary)
                case .changes(let added, let deleted):
                    // The branch bar's own count (`WorktreeBar.statView`). Not fixed: the pill's last
                    // give, cut at its tail only when even the pill's narrow margins can't hold the row.
                    (Text("+\(added)").foregroundStyle(.green) + Text(" −\(deleted)").foregroundStyle(.red))
                        .font(.orbitMono)
                        .truncationMode(.tail)
                }
            }
        }
        // Not `.fixedSize()` on the row: a pill wider than the screen widened the band under it,
        // and the whole conversation slid sideways and stayed there while the band was folded.
        .lineLimit(1)
    }

    /// A card's glyph — the one its own line leads with — and its count.
    private func mark(_ symbol: String, _ count: String, tint: Color? = nil) -> some View {
        HStack(spacing: 4) {
            Image(systemName: symbol).font(.orbitMeta)
            Text(count)
                .font(.orbitLabel)
                .monospacedDigit()
                .foregroundStyle(tint.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.secondary))
        }
        .foregroundStyle(.secondary)
        .fixedSize()
    }

    /// The Background row's own reading (`BackgroundRowRule`): no mark when the row shows nothing.
    private var processes: String? {
        FoldedBand.processes(console.state.backgroundProcesses,
                             clearedAt: BackgroundRowRule.clearedAt(items: console.state.items,
                                                                    lastAgentTurnStartedAt: console.state.agentTurnStartedAt),
                             sessionLive: console.isLive, l10n: l10n)
    }

    /// The Agents line's own reading (`AgentsBandRow`).
    private var agents: SubagentSessionSummary? {
        SubagentSessionSummary.make(Array(console.subagentRuns.values))
    }

    /// The Tasks card's own reading (`CreatedTasksCard`): the tasks created here and those the
    /// session's watches wait on.
    private var taskCard: SessionTaskCard? {
        let watched = app.watches?.summary(for: console.sessionID)?
            .watchedTasks { app.tasks?.item($0.targetResourceId)?.title }
        return SessionTaskCard(created: console.createdTasks.snapshot, watched: watched ?? [])
    }

    /// The branch bar's reading (`WorktreeBar`): shown only where the bar is, and a landing only where
    /// its slot shows the merge control, which carries the landing's chip.
    private func branchMark(turnActive: Bool) -> FoldedBand.Branch? {
        guard let d = console.worktree.detail, let tracked = d.branch else { return nil }
        let files = d.changedFiles ?? []
        guard WorktreeBarLogic.mode(isolationStatus: d.isolationStatus, branch: d.branch,
                                    changedFileCount: files.count, mergeStatus: d.mergeStatus,
                                    commitStatus: d.commitStatus,
                                    hasMergeRecovery: d.mergeRecovery != nil) == .worktree else { return nil }
        let added = files.reduce(0) { $0 + max(0, $1.additions) }
        let deleted = files.reduce(0) { $0 + max(0, $1.deletions) }
        let primary = WorktreeBarLogic.primary(worktreeDirty: d.worktreeDirty,
                                               committed: !console.sessionStatus.isLive, turnActive: turnActive)
        guard primary == .merge else {
            return added + deleted > 0 ? .changes(added: added, deleted: deleted) : nil
        }
        return FoldedBand.branch(mergeStatus: d.mergeStatus, branchMerged: d.branchMerged,
                                 mergeTarget: d.mergeTarget, targets: d.mergeTargets ?? [],
                                 diverged: (d.worktreeBranch.map { !$0.isEmpty && $0 != tracked }) ?? false,
                                 recovering: d.mergeRecovery != nil && d.mergeRecoverySupported == true,
                                 added: added, deleted: deleted, l10n: l10n)
    }

    /// A card the band shows now and then, about the message being sent — the managed runner's
    /// state, a run that never started, an engine to repair, the error line, a hand-off — or the
    /// branch bar's failure or held merge: something is waiting in the band.
    private var needsAttention: Bool {
        if console.managed?.showsBanner == true || console.runStart != nil
            || console.queuedDshRepair != nil || console.queuedAntigravityRepair != nil
            || console.statusMessage != nil || console.handedOverSessionID != nil
            || console.composerRunConflict != nil {
            return true
        }
        guard let d = console.worktree.detail else { return false }
        return d.mergeRecovery != nil
            || WorktreeBarLogic.failureMessage(mergeStatus: d.mergeStatus, mergeError: d.mergeError,
                                               commitStatus: d.commitStatus, commitError: d.commitError, l10n: l10n) != nil
    }

    /// What VoiceOver reads for the bar: the draft, then each card's count.
    private func spoken(draft: String?, turnActive: Bool, tasks: SessionTaskCard?,
                        branch: FoldedBand.Branch?) -> String {
        func counted(_ key: String, _ count: String) -> String { l10n.t(key, ["count": .text(count)]) }
        var parts = [draft ?? l10n.t(OrbitL10n.Sessions.transcriptBandEmpty)]
        if turnActive { parts.append(l10n.t(OrbitL10n.Sessions.transcriptAgentWorking)) }
        if needsAttention { parts.append(l10n.t(OrbitL10n.Sessions.transcriptBandAttention)) }
        if let watching { parts.append(counted(OrbitL10n.Sessions.transcriptBandWatching, "\(watching)")) }
        if let processes { parts.append(counted(OrbitL10n.Sessions.transcriptBandProcesses, processes)) }
        if let tasks { parts.append(counted(OrbitL10n.Sessions.transcriptBandTasks, FoldedBand.tasks(tasks, l10n: l10n).text)) }
        if let agents { parts.append(l10n.t(OrbitL10n.Sessions.subagentSpoken, ["band": .text(agents.capsule)])) }
        switch branch {
        case .landed(let words): parts.append(words)
        case .merging: parts.append(l10n.t(OrbitL10n.Sessions.transcriptBandMerging))
        case .changes(let added, let deleted):
            parts.append(l10n.t(OrbitL10n.Sessions.transcriptBandLines,
                                ["added": .text("\(added)"), "deleted": .text("\(deleted)")]))
        case nil: break
        }
        return parts.joined(separator: l10n.t(OrbitL10n.Sessions.transcriptListSeparator))
    }
}

/// The pill's own capsule of glass, where it draws one (`FoldedBandBar.drawsGlass`).
@available(iOS 26.0, *)
private struct PillGlass: ViewModifier {
    let draws: Bool

    func body(content: Content) -> some View {
        if draws {
            content.glassEffect(.regular.interactive(), in: Capsule())
        } else {
            content
        }
    }
}
#endif
