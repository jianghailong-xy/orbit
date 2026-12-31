import SwiftUI
import OrbitKit

/// What this session is waiting on beyond its tasks, in the console above the composer: the live
/// watches that will resume it and wait on something that is not a task (a task it waits on is an
/// eye in `CreatedTasksCard`). This is what a monitoring session shows instead of the "Background process running" a
/// polling shell used to leave behind; the Background processes tray below keeps the real shells and
/// dev servers (contract §9.2). Drawn as the band's other cards are (`BackgroundTrayView`,
/// `CreatedTasksCard`): one line, and opened, a list.
///
/// The line names a lone target with where it stands, in its own list's pill, or states what several
/// need beside Tasks created here's sentence over where they stand. Opened, each watch lists its
/// targets and only adds a freshness reminder when the watch has gone unchecked. Read-only: a wait
/// is changed by talking to the agent, and Pause/Stop live on the Following page. The browser's
/// `SessionWatchStrip` says the same words (`WatchStripCopyParityTests`,
/// `src/shared/src/watch-strip.fixture.json`).
struct WatchingCardStack: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    /// In a phone's conversation, the pages this card opens are pushed over it (see `opensPagesOverConsole`).
    @Environment(\.opensPagesOverConsole) private var overConsole
    /// On a wide shell, a task this card opens opens over the page (see `opensTasksOverPage`).
    @Environment(\.opensTasksOverPage) private var overPage
    let sessionID: String
    @State private var open = false
    /// The open list's rows at their own height; nil until they are first laid out.
    @State private var rowsHeight: CGFloat?

    /// Tasks created here's row: the pill column, so the titles start under each other, and its height.
    private static let statusColumn: CGFloat = 70
    private static let rowHeight: CGFloat = 31
    /// Past about five rows the list stops and scrolls inside, so opening it never
    /// pushes the conversation off…
    private static let listCap: CGFloat = 190
    /// …and however little room the band leaves — a card opened below takes its share too — a row
    /// stays on screen: every scrolling list in the band keeps a floor.
    private static let listFloor: CGFloat = 60

    var body: some View {
        // Only what waits beyond tasks: a task the session waits on is an eye in its Tasks card.
        if let store = model.watches, let summary = store.summary(for: sessionID)?.beyondTasks {
            // The "Not checked for" reminder is relative to now: redraw between fetches so it
            // doesn't freeze.
            TimelineView(.periodic(from: .now, by: 30)) { context in
                VStack(spacing: 0) {
                    header(summary)
                    if open {
                        Divider().opacity(0.5)
                        list(summary, now: context.date)
                    }
                }
            }
            // The tray's floating-card language, so the stack above the composer reads as one system.
            .composerBandCard()
            .padding(.bottom, .composerBandGap)
        }
    }

    // MARK: - the line

    /// The one line the card always reads as; all of it opens and closes the list.
    private func header(_ summary: WatchSessionSummary) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "eye").font(.orbitMeta).foregroundStyle(.secondary)
            if let target = summary.lineTarget {
                Text(l10n.t(WatchProjection.stripLabel))
                    .font(.orbitLabel.weight(.semibold))
                    .lineLimit(1)
                    .layoutPriority(1)
                // Enough of the name to tell which it is; where it stands keeps its size.
                Text(name(target))
                    .font(.orbitMeta)
                    .foregroundStyle(.tint)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: .infinity, alignment: .leading)
                TargetStanding(target: target).fixedSize()
            } else {
                Text(l10n.t(WatchProjection.stripLabel))
                    .font(.orbitLabel.weight(.semibold))
                    .lineLimit(1)
                    .layoutPriority(1)
                Text(summary.lineTargetWord(l10n: l10n))
                    .font(.orbitMeta)
                    .foregroundStyle(.tint)
                    .lineLimit(1)
                    .truncationMode(.tail)
                // The sentence is what the line is for: when it grows, what the wait needs yields.
                countText(summary.lineParts(l10n: l10n))
                    .font(.orbitMeta)
                    .lineLimit(1)
                    .layoutPriority(1)
                Spacer(minLength: 4)
            }
            Image(systemName: open ? "chevron.down" : "chevron.right")
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 10).padding(.vertical, 3).frame(minHeight: 30)
        .contentShape(Rectangle())
        .onTapGesture { withAnimation(.easeOut(duration: 0.12)) { open.toggle() } }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityHint(l10n.t(open ? OrbitL10n.Projects.watchStripHidesHint : OrbitL10n.Projects.watchStripShowsHint))
    }

    /// Tasks created here's sentence, secondary, with its failed part red (`CreatedTasksCard`).
    private func countText(_ parts: [SessionCreatedTasksCopy.CountPart]) -> Text {
        var text = Text(verbatim: "")
        for (index, part) in parts.enumerated() {
            if index > 0 {
                text = text + Text(SessionCreatedTasksCopy.separator).foregroundStyle(.secondary)
            }
            text = text + Text(part.text).foregroundStyle(part.failed ? Color.red : Color.secondary)
        }
        return text
    }

    // MARK: - opened

    /// Each watch's targets, plus a stale reminder when needed: as tall as its rows up to the cap, then
    /// it scrolls inside, and never below its floor. The height is measured, not a `ViewThatFits` choice,
    /// which left a blank strip under the composer (`BackgroundTrayView`).
    private func list(_ summary: WatchSessionSummary, now: Date) -> some View {
        let targets = summary.watches.reduce(0) { $0 + WatchProjection.stripTargets(of: $1).count }
        let height = rowsHeight ?? CGFloat(targets) * Self.rowHeight
        return ScrollView {
            watches(summary, now: now)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { rowsHeight = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(minHeight: min(height, Self.listFloor), maxHeight: min(height, Self.listCap))
    }

    private func watches(_ summary: WatchSessionSummary, now: Date) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(summary.watches.enumerated()), id: \.element.id) { index, watch in
                if index > 0 {
                    Divider().opacity(0.5)
                }
                watchBlock(watch, now: now)
            }
        }
    }

    /// One watch: its stale reminder when nobody is checking it, and its targets.
    private func watchBlock(_ watch: Watch, now: Date) -> some View {
        VStack(spacing: 0) {
            if let stale = WatchProjection.stripStaleLine(for: watch, now: now, l10n: l10n) {
                Text(stale)
                    .font(.orbitMeta)
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
            }
            ForEach(WatchProjection.stripTargets(of: watch), id: \.targetResourceId) { target in
                Divider().opacity(0.5)
                targetRow(target)
            }
        }
    }

    /// One target: where it stands in a column of its own, and its name. A tap opens its page.
    private func targetRow(_ target: WatchTarget) -> some View {
        Button { openTarget(target) } label: {
            HStack(spacing: 8) {
                TargetStanding(target: target)
                    .fixedSize()
                    .frame(minWidth: Self.statusColumn, alignment: .leading)
                // The primary colour — a concrete colour, so a button's tint can't bleed into it.
                Text(name(target))
                    .font(.orbitLabel)
                    .foregroundStyle(Color.primary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.orbitMeta).foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 12)
            .frame(minHeight: Self.rowHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(route(for: target) == nil)
        .accessibilityHint(l10n.t(OrbitL10n.Projects.watchTargetOpensIt))
    }

    // MARK: - the ways out

    private func openTarget(_ target: WatchTarget) {
        guard let destination = route(for: target) else { return }
        model.openFromConversation(destination, overConsole: overConsole, overPage: overPage)
    }

    private func route(for target: WatchTarget) -> Route? {
        guard target.state != .gone else { return nil }
        // A landing has no page of its own any more: it is followed in its project's coordinator.
        if let coordinator = target.targetLanding?.coordinatorSessionId { return .session(coordinator) }
        switch target.targetKind {
        case .session: return .session(target.targetResourceId)
        case .task: return .task(target.targetResourceId)
        case .landingHold, .unknown: return nil
        }
    }

    /// A target by the name the watch carries for it, else the one this client holds, else by kind
    /// and short id: a card that can't name what it waits on leaves several watches looking alike.
    private func name(_ target: WatchTarget) -> String {
        WatchProjection.targetTitle(kind: target.targetKind,
                                    id: target.targetResourceId,
                                    name: target.targetTitle ?? targetName(target, model: model), l10n: l10n)
    }
}

/// A target's name where this model holds it — the session's title or the task's — for a server that
/// sends none with the watch.
@MainActor
private func targetName(_ target: WatchTarget, model: AppModel) -> String? {
    switch target.targetKind {
    case .session: return model.session(id: target.targetResourceId)?.title
    case .task: return model.tasks?.item(target.targetResourceId)?.title
    case .landingHold, .unknown: return nil
    }
}

/// Where a target itself stands, in its own list's pill: a task's `TaskStatusPill` — the word and
/// colour the task list, Tasks created here and the Orbit link card give it — and a session's glyph
/// for its run state, as its header draws it. Nothing when the watch carries no standing for it.
private struct TargetStanding: View {
    @Environment(\.l10n) private var l10n
    let target: WatchTarget

    var body: some View {
        if let pill = WatchProjection.stripPill(target, l10n: l10n) {
            TaskStatusPill(pill: pill)
        } else if let glyph = WatchProjection.stripGlyph(target, l10n: l10n) {
            SessionStatusPill(glyph: glyph)
        }
    }
}
