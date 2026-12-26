import SwiftUI
import OrbitKit

// A link to an object in this deployment, drawn as the object instead of as its address.
//
// One skeleton, four contents, and the two states a card can be in with nothing to show — all of it
// decided by `OrbitLinkCardContent` (OrbitKit), which is where every word on this card comes from.
// The view is only the drawing: the type's tile and name, a title, a progress meter, one or two
// lines of status, and — for a project — the row that says who coordinates it.
//
// The design is the owner's chosen mock — panel ② of the link-card effect drawing (iOS, 393×852pt):
// a white card, a hairline border and a 10pt radius in an agent's reply; embedded in the person's
// own bubble it takes the bubble's width, a tinted 20% border and an 8pt radius instead. It is drawn by a link
// that stands for itself — a pasted page URL of this deployment, or a reference on a line of its own
// — and never by a link written inside a sentence (see `OrbitLinkPlacement`).

struct OrbitLinkCardView: View {
    let ref: OrbitLinkRef
    /// Inside the person's bubble: the card fills the bubble at its 5pt inset, and wears the tint.
    var inBubble: Bool = false
    /// A project in the task card's two lines, as under a "Create project" row
    /// (docs/mocks/project-create-card, A). Tasks are always two lines.
    var compact: Bool = false

    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.l10n) private var l10n
    /// In a phone's conversation, what the card opens is pushed over it (see `opensPagesOverConsole`).
    @Environment(\.opensPagesOverConsole) private var overConsole
    /// On a wide shell, a task the card names opens over the page (see `opensTasksOverPage`).
    @Environment(\.opensTasksOverPage) private var overPage

    private var cards: OrbitLinkCards? { app?.linkCards }
    /// Why the last Run press did not start the task, until the next press.
    @State private var runFailure: String?
    private var content: OrbitLinkCardContent {
        cards?.content(for: ref) ?? .loading(ref, host: "")
    }

    var body: some View {
        if content.taskRow?.startable == true, cards?.canRun == true {
            // A card with a Run press inside it opens on a tap of its own rather than being a button:
            // a button inside another button's label does not reliably get its own tap.
            card
                .contentShape(Rectangle())
                .onTapGesture { open() }
                .accessibilityAddTraits(.isButton)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contextMenu { menu }
        } else {
            Button { open() } label: { card }
                .buttonStyle(.plain)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contextMenu { menu }
        }
    }

    // MARK: the card

    @ViewBuilder private var card: some View {
        let content = self.content
        if content.state == .ready, let row = content.taskRow {
            compactTask(row)
        } else if compact, content.state == .ready, let row = content.projectRow {
            compactProject(row)
        } else {
            fullCard(content)
        }
    }

    /// A task that has been read, in two lines (docs/mocks/task-link-card/board.png, A): its state's
    /// glyph where the type's name was, the title on one line, its state's word on the right, and the
    /// project and the facts under it.
    private func compactTask(_ row: OrbitLinkTaskRow) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 8) {
                TaskStateGlyph(pill: row.pill).frame(width: 18)
                Text(row.title)
                    .font(.orbitProse.weight(.medium))
                    .lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 6)
                if row.startable { OrbitLinkRunPress(ref: ref, row: row, failure: $runFailure) }
                Text(row.pill.label)
                    .font(.orbitLabel.weight(.medium))
                    .foregroundStyle(TaskStateGlyph.color(row.pill.kind))
                    .lineLimit(1).fixedSize()
            }
            Text(row.cardLine)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .lineLimit(1).truncationMode(.tail)
                .padding(.leading, 26)
            if let runFailure {
                Text(runFailure).font(.orbitLabel).foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 26)
            }
        }
        .padding(.vertical, 8)
        .padding(.leading, 10)
        .padding(.trailing, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(OrbitLinkCardFrame(inBubble: inBubble))
    }

    /// A project that has been read, in the task card's two lines (docs/mocks/project-create-card, A):
    /// the project glyph and the coordinator's state word in that state's tone, the title between
    /// them, and the counts, the coordinator and the time under it. The stall, when there is one,
    /// is a third line in the warning tone.
    private func compactProject(_ row: OrbitLinkProjectRow) -> some View {
        let tone = row.coordinator.map { SessionStatusPill.color($0.tone) } ?? Color.secondary
        return VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 8) {
                Image(systemName: Self.symbol(OrbitLinkKind.project))
                    .font(.orbitLabel)
                    .foregroundStyle(tone)
                    .frame(width: 18)
                Text(row.title)
                    .font(.orbitProse.weight(.medium))
                    .lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 6)
                if let word = row.coordinator?.label {
                    // A failed coordinator's word is its whole error: past a short word it gives way
                    // to the title, and the rest is kept for the hover.
                    Text(word)
                        .font(.orbitLabel.weight(.medium))
                        .foregroundStyle(tone)
                        .lineLimit(1).truncationMode(.tail)
                        .frame(maxWidth: word.count > 24 ? 140 : nil, alignment: .trailing)
                        .fixedSize(horizontal: word.count <= 24, vertical: false)
                        .help(word)
                }
            }
            Text(row.facts)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .lineLimit(1).truncationMode(.tail)
                .padding(.leading, 26)
            if let stalled = row.stalled {
                Text(stalled)
                    .font(.orbitLabel)
                    .foregroundStyle(Color.orange)
                    .lineLimit(1).truncationMode(.tail)
                    .padding(.leading, 26)
            }
        }
        .padding(.vertical, 8)
        .padding(.leading, 10)
        .padding(.trailing, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(OrbitLinkCardFrame(inBubble: inBubble))
    }

    private func fullCard(_ content: OrbitLinkCardContent) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            head(content)
            if content.state == .ready {
                Text(content.title ?? "")
                    .font(.orbitProse.weight(.semibold))
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                if !content.meter.isEmpty { OrbitLinkMeter(segments: content.meter) }
                ForEach(content.lines.indices, id: \.self) { line(content.lines[$0]) }
                if let foot = content.foot { footRow(foot) }
            } else {
                if content.state == .loading {
                    bar(0.78)
                    bar(0.46)
                } else {
                    Text(content.title ?? OrbitLinkCopy.notAvailable)
                        .font(.orbitProse.weight(.semibold))
                        .foregroundStyle(.secondary)
                    ForEach(content.lines.indices, id: \.self) { line(content.lines[$0]) }
                }
                path(content.path)
            }
        }
        .padding(.top, 9)
        .padding(.bottom, 10)
        .padding(.horizontal, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(OrbitLinkCardFrame(inBubble: inBubble))
    }

    /// What the link is: its type's tile and name — and a wiki entry's kind beside it — and, for a
    /// task or a session, what state the object is in, in the words the app already uses for it
    /// (`TaskStatusPill`, `SessionStatusGlyph`); for a wiki entry, its trust, as the Wiki's own pages
    /// badge it.
    private func head(_ content: OrbitLinkCardContent) -> some View {
        HStack(spacing: 7) {
            tile(content)
            Text(content.typeName)
                .font(.orbitLabel.weight(.semibold)).foregroundStyle(.secondary)
                .lineLimit(1)
                .layoutPriority(1)
            Spacer(minLength: 6)
            if let pill = content.pill {
                TaskStatusPill(pill: pill)
            } else if let glyph = content.sessionGlyph {
                // A failed session's state is its error, which can run to a sentence: the name keeps
                // its width and the pill takes what is left, truncated — held at its full length it
                // pushed the card, and the bubble holding it, off the screen.
                SessionStatusPill(glyph: glyph).layoutPriority(1)
                // The marks after the state (`SessionDisplay`); none from an older server.
                if !content.sessionMarks.isEmpty { SessionMarkPills(marks: content.sessionMarks) }
            } else if let trust = content.wikiTrust, trust != .unknown {
                WikiBadge(text: WikiCopy.trustLabel(trust, l10n: l10n), tone: WikiLogic.trustTone(trust))
            }
        }
        .frame(height: 20)
    }

    private func tile(_ content: OrbitLinkCardContent) -> some View {
        Image(systemName: Self.symbol(content.kind))
            .font(.orbitMeta)
            .foregroundStyle(content.state == .unavailable ? Color.secondary : Color.accentColor)
            .frame(width: 20, height: 20)
            .background(content.state == .unavailable ? Color.primary.opacity(0.06)
                                                      : Color.accentColor.opacity(0.12),
                        in: RoundedRectangle(cornerRadius: 5))
    }

    /// One secondary line: an optional chip in front (the Coordinator badge), the line's own glyph,
    /// and the words. One line, truncated — a card says what it has to say in a glance.
    private func line(_ line: OrbitLinkCardContent.Line) -> some View {
        HStack(spacing: 5) {
            if let badge = line.badge {
                Text(badge)
                    .font(.orbitMeta.weight(.semibold))
                    .padding(.horizontal, 6).padding(.vertical, 1)
                    .background(Color.primary.opacity(0.06), in: Capsule())
                    .lineLimit(1).fixedSize()
            }
            if let glyph = line.glyph {
                Image(systemName: Self.symbol(glyph))
                    .font(.orbitMeta)
                    .foregroundStyle(line.isWarning ? Color.orange : Color.secondary)
                    .fixedSize()
            }
            if let mark = line.anchorMark {
                // A wiki entry's anchor, checked: `✓ 4db4f9f`, or the warning word in its own tone.
                HStack(spacing: 2) {
                    if mark.tone == .green { Image(systemName: "checkmark").font(.orbitMeta.weight(.bold)) }
                    Text(mark.word).font(.orbitMeta.weight(.semibold))
                }
                .foregroundStyle(WikiPalette.color(mark.tone))
                .fixedSize()
            }
            Text(line.text)
                .font(.orbitLabel)
                .foregroundStyle(line.isWarning ? Color.orange : Color.secondary)
                .lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 0)
        }
    }

    /// Where the project is coordinated, and how long ago — under a rule, as the mock draws it.
    private func footRow(_ foot: OrbitLinkCardContent.Foot) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "bubble.left").font(.orbitMeta).foregroundStyle(.secondary)
            Text(foot.text).font(.orbitLabel).lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 6)
            if let time = foot.time {
                Text(time).font(.orbitLabel).foregroundStyle(.secondary).fixedSize()
            }
            Image(systemName: "chevron.right").font(.orbitMeta).foregroundStyle(.secondary).fixedSize()
        }
        .padding(.top, 7)
        // Wrapped in a stack so the rule draws horizontally: a bare `Divider()` in an overlay has no
        // stack axis and renders as a vertical line down the middle.
        .overlay(alignment: .top) { VStack(spacing: 0) { Divider() } }
    }

    /// A skeleton bar, while the first read is out.
    private func bar(_ fraction: CGFloat) -> some View {
        GeometryReader { geometry in
            RoundedRectangle(cornerRadius: 4)
                .fill(Color.primary.opacity(0.07))
                .frame(width: geometry.size.width * fraction)
        }
        .frame(height: 12)
    }

    /// The mono hint under a card with no object to describe: the deployment's own path for it.
    private func path(_ path: String) -> some View {
        Text(path)
            .font(.orbitMonoFine)
            .foregroundStyle(.secondary)
            .lineLimit(1).truncationMode(.middle)
    }

    // MARK: actions

    /// A tap goes where the object lives — and, for a link the server would not describe, out to the
    /// deployment's own page. Both rules are OrbitKit's (`OrbitLinkDestination.tap`).
    private func open() {
        // Nothing to route through means nothing drew the card in the first place; a tap there has
        // nowhere to go and no store to ask.
        guard let app, let cards else { return }
        app.open(cards.destination(for: ref), overConsole: overConsole, overPage: overPage)
        // A pasted session URL that named one record of it (`?at=`) opens at that record.
        if case .session = cards.destination(for: ref), case .pageURL(let text) = ref.source,
           let url = URL(string: text) {
            app.followRecord(in: url)
        }
    }

    @ViewBuilder private var menu: some View {
        if let url = cards?.pageURL(for: ref) {
            Button(l10n.t(OrbitL10n.Common.openInSafari)) { app?.openExternal(url) }
            Button(l10n.t(OrbitL10n.Common.sharedWithMeCopyLink)) { PlatformPasteboard.copyString(url.absoluteString) }
        }
    }

    private static func symbol(_ kind: OrbitLinkKind) -> String {
        switch kind {
        case .project: return "square.stack.3d.up"
        case .task:    return "checkmark.square"
        case .session: return "bubble.left"
        case .list:    return "list.bullet"
        // The Wiki's own glyph — the drawer row's — so the tile says "wiki" whatever the entry's kind.
        case .wiki:    return AppSection.wiki.systemImage
        }
    }

    private static func symbol(_ glyph: OrbitLinkCardContent.Line.Glyph) -> String {
        switch glyph {
        case .project: return "square.stack.3d.up"
        case .warning: return "exclamationmark.triangle.fill"
        }
    }
}

/// A card's surface: a white panel, a hairline border and a 10pt radius in an agent's reply, lifted
/// by a faint shadow; embedded in the person's bubble, an 8pt radius and the bubble's tint as the
/// border, with nothing to be lifted off. The task list wears it too.
struct OrbitLinkCardFrame: ViewModifier {
    let inBubble: Bool
    var radius: CGFloat? = nil

    func body(content: Content) -> some View {
        let corner = radius ?? (inBubble ? 8 : 10)
        content
            .background(Color.editorSurface, in: RoundedRectangle(cornerRadius: corner))
            .overlay {
                RoundedRectangle(cornerRadius: corner)
                    .strokeBorder(inBubble ? Color.accentColor.opacity(0.20) : Color.primary.opacity(0.16), lineWidth: 1)
            }
            .shadow(color: inBubble ? .clear : .black.opacity(0.04), radius: 1, y: 1)
    }
}

/// A task card's start press: the Tasks list's Run, or Retry for a task that failed, drawn only where
/// the server says the task would start now (`OrbitLinkTaskRow.startable`) and the app can start one.
/// Busy while the run is being asked for; a refusal is handed back to the card to say under itself.
struct OrbitLinkRunPress: View {
    let ref: OrbitLinkRef
    let row: OrbitLinkTaskRow
    @Binding var failure: String?

    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.l10n) private var l10n

    var body: some View {
        if let cards = app?.linkCards, cards.canRun {
            let busy = cards.starting.contains(ref.target.key)
            Button {
                failure = nil
                Task { failure = await cards.run(ref, l10n: l10n) }
            } label: {
                HStack(spacing: 4) {
                    if busy {
                        ProgressView().controlSize(.mini)
                    } else {
                        Image(systemName: row.retry ? "arrow.clockwise" : "play.circle")
                    }
                    Text(row.runLabel)
                }
                .font(.orbitLabel.weight(.medium))
                .foregroundStyle(Color.accentColor)
                .padding(.horizontal, 6).padding(.vertical, 3)
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .disabled(busy)
            .fixedSize()
            .accessibilityIdentifier("orbit-link-run")
        }
    }
}

/// A task's state as a glyph in its tone — the checked square of a task done, the crossed one of a
/// failure, the spinner of a run — in the colours `TaskStatusPill` gives the same states.
struct TaskStateGlyph: View {
    let pill: TaskPill

    var body: some View {
        Group {
            if pill.kind == .running {
                SpinnerGlyph(color: Self.color(pill.kind)).frame(width: 13, height: 13)
            } else {
                Image(systemName: Self.symbol(pill.kind)).font(.orbitLabel)
            }
        }
        .foregroundStyle(Self.color(pill.kind))
    }

    static func symbol(_ kind: TaskPillKind) -> String {
        switch kind {
        case .done:       return "checkmark.square"
        case .failed:     return "xmark.square"
        case .cancelled:  return "minus.square"
        case .queued:     return "clock"
        case .running, .inProgress, .open: return "square"
        }
    }

    /// `TaskStatusPill`'s colours, so a task reads the same in a card and in the Tasks list.
    static func color(_ kind: TaskPillKind) -> Color {
        switch kind {
        case .running, .inProgress: return .blue
        case .queued:               return .orange
        case .done:                 return .green
        case .open:                 return .secondary
        case .failed:               return .red
        case .cancelled:            return .gray
        }
    }
}

/// A session's status, as the card's right-hand capsule: the shape `SessionStatusGlyph` draws
/// everywhere else in the app, in its own tone, with the words it already says.
struct SessionStatusPill: View {
    let glyph: SessionStatusGlyph

    var body: some View {
        HStack(spacing: 4) {
            switch glyph.shape {
            case .spinner:
                // `TaskStatusPill`'s spinner, so a running session and a running task look alike
                // side by side (the Watching card lists both).
                SpinnerGlyph(color: color).scaleEffect(0.7).frame(width: 9, height: 9)
            case .symbol(let name):
                Image(systemName: name).font(.orbitMeta)
            }
            Text(glyph.label).font(.orbitMeta).lineLimit(1).truncationMode(.tail)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(color.opacity(0.15), in: Capsule())
        .foregroundStyle(color)
    }

    private var color: Color { Self.color(glyph.tone) }

    /// The same tone mapping the session rows use (`StatusGlyphView`).
    static func color(_ tone: SessionStatusGlyph.Tone) -> Color {
        switch tone {
        case .brand:   return .blue
        case .success: return .green
        case .warning: return .orange
        case .error:   return .red
        case .neutral: return .secondary
        }
    }
}

/// A project's or a task list's progress, as the Tasks page draws it: done green, ready orange,
/// failed red, over the whole. A lane nobody is in draws no segment at all.
private struct OrbitLinkMeter: View {
    let segments: [OrbitLinkCardContent.Segment]

    var body: some View {
        GeometryReader { geometry in
            HStack(spacing: 0) {
                ForEach(segments.indices, id: \.self) { index in
                    color(segments[index].role)
                        .frame(width: geometry.size.width * segments[index].fraction)
                }
            }
        }
        .frame(height: 5)
        .background(Color.primary.opacity(0.08), in: Capsule())
        .clipShape(Capsule())
        .padding(.top, 1)
    }

    private func color(_ role: OrbitLinkCardContent.Segment.Role) -> Color {
        switch role {
        case .done:   return .green
        case .ready:  return .orange
        case .failed: return .red
        }
    }
}
