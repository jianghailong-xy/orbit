import SwiftUI
import OrbitKit

/// A landing check's row. A shell check opens on a press to why it was planned, what it ran and what it printed,
/// as in the web's landing details.
struct LandingStepOpener<Row: View>: View {
    let step: ProjectLandingPlanStep
    let landingSessionId: String?
    /// Behind the whole row, its chevron included.
    var fill = Color.clear
    /// Set, with `initialOutput`, only by the tests that draw an opened row without a server.
    @State var open = false
    var initialOutput = LandingStepOutput()
    @ViewBuilder let row: Row

    @Environment(\.l10n) private var l10n

    var body: some View {
        if step.kind == .shell, let command = step.spec?.command, !command.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    withAnimation(.easeInOut(duration: 0.15)) { open.toggle() }
                } label: {
                    HStack(spacing: 0) {
                        row
                        Image(systemName: open ? "chevron.up" : "chevron.down")
                            .font(.orbitMicro.weight(.semibold))
                            .foregroundStyle(.tertiary)
                            .padding(.trailing, 10)
                            .accessibilityHidden(true)
                    }
                    .background(fill)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("landing-step-toggle-\(step.id)")
                if open {
                    VStack(alignment: .leading, spacing: 6) {
                        if !step.why.isEmpty {
                            Text(l10n.t(OrbitL10n.Projects.landingDetailsWhy, ["why": .text(step.why)]))
                                .font(.orbitLabel)
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        LandingStepTerminal(command: command) {
                            if let jobId = step.integrationJobId, let landingSessionId, step.startedAt != nil {
                                LandingStepOutputView(sessionId: landingSessionId, jobId: jobId,
                                                      running: step.status == .running,
                                                      failed: step.status == .failed || step.status == .preexisting,
                                                      exitCode: step.exitCode, output: initialOutput)
                            }
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.top, 6)
                    .padding(.bottom, 10)
                }
            }
        } else {
            row.background(fill)
        }
    }
}

/// A shell check as one terminal block: its command on one line, which opens to the whole script, over what it printed.
private struct LandingStepTerminal<Output: View>: View {
    let command: String
    @ViewBuilder let output: Output

    /// How many lines of an opened command show before "Show all".
    private static var firstLines: Int { 10 }

    @Environment(\.l10n) private var l10n
    @State private var open = false
    @State private var all = false

    var body: some View {
        let lines = command.trimmingCharacters(in: .whitespacesAndNewlines).components(separatedBy: .newlines)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 7) {
                Button { open.toggle() } label: {
                    HStack(spacing: 7) {
                        Text(verbatim: "$").font(.orbitMono).foregroundStyle(.green)
                        Text(LandingStepOutput.commandPreview(command))
                            .font(.orbitMono)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if lines.count > 1 {
                            Text(l10n.t(OrbitL10n.Sessions.approvalToolLines, ["count": .number(lines.count)]))
                                .font(.orbitMeta).foregroundStyle(.secondary).fixedSize()
                        }
                        Image(systemName: open ? "chevron.down" : "chevron.right")
                            .font(.orbitMicro.weight(.semibold)).foregroundStyle(.tertiary)
                    }
                    .frame(minHeight: 34)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                LandingCopyButton(text: command, label: l10n.t(OrbitL10n.Common.guideCopyCommand))
            }
            .padding(.leading, 10)
            .padding(.trailing, 4)
            if open {
                Divider()
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array((all ? lines : Array(lines.prefix(Self.firstLines))).enumerated()), id: \.offset) { index, line in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text(verbatim: "\(index + 1)").foregroundStyle(.tertiary)
                                .frame(width: 24, alignment: .trailing)
                                .accessibilityHidden(true)
                            Text(verbatim: line).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .font(.orbitMono)
                    if !all, lines.count > Self.firstLines {
                        Button(l10n.t(OrbitL10n.Sessions.transcriptJobShowAll, ["count": .text(String(lines.count))])) { all = true }
                            .buttonStyle(.borderless)
                            .font(.orbitMeta.weight(.semibold))
                            .padding(.leading, 34)
                    }
                }
                .padding(.vertical, 8)
                .padding(.trailing, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.primary.opacity(0.03))
            }
            output
        }
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.22), lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }
}

/// What a landing's shell check printed, followed while it runs.
private struct LandingStepOutputView: View {
    let sessionId: String
    let jobId: String
    let running: Bool
    let failed: Bool
    let exitCode: Int?

    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.l10n) private var l10n
    @State var output = LandingStepOutput()
    @State private var lastAt: Date?
    @State private var loaded = false
    @State private var unreadable = false
    @State private var opened: Set<String> = []
    /// Held at the newest line's start until the reader scrolls up or sideways.
    @State private var following = true
    @State private var scrollToEnd = 0

    private static let height: CGFloat = 300

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Divider()
            Group {
                if output.lines.isEmpty {
                    Text(emptyWords)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 10)
                } else if output.lines.count <= 12, output.lines.reduce(0, { $0 + $1.count }) <= 800 {
                    HorizontalScrollView(showsIndicators: false) {
                        VStack(alignment: .leading, spacing: 2) { lineRows }
                            .padding(.horizontal, 10)
                    }
                } else {
                    window
                }
            }
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.primary.opacity(0.04))
            foot
        }
        .task(id: "\(sessionId)|\(jobId)|\(running)") { await follow() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("landing-step-output")
    }

    private var emptyWords: String {
        if unreadable { return l10n.t(OrbitL10n.Sessions.jobOutputError) }
        if !loaded { return l10n.t(OrbitL10n.Sessions.jobOutputReading) }
        return l10n.t(running ? OrbitL10n.Sessions.jobOutputNoneYet : OrbitL10n.Sessions.jobOutputNone)
    }

    private var window: some View {
        GeometryReader { viewport in
            ScrollViewReader { proxy in
                ScrollView([.vertical, .horizontal]) {
                    VStack(alignment: .leading, spacing: 0) {
                        // The lines are drawn as they come into view: the widest holds the width they scroll across.
                        Text(verbatim: output.widestLine).font(.orbitMono).fixedSize().frame(height: 0).hidden()
                            .padding(.horizontal, 10)
                        LazyVStack(alignment: .leading, spacing: 2) { lineRows }
                            .padding(.horizontal, 10)
                        // Outside the padding: scrolling to its leading edge is scrolling to 0, which `FollowsEnd` counts as the start.
                        Color.clear.frame(height: 1).id("end")
                    }
                    .frame(minWidth: viewport.size.width, alignment: .leading)
                    .background(GeometryReader { content in
                        Color.clear.preference(key: ContentBottom.self,
                                               value: content.frame(in: .named("landing-step-output")).maxY)
                    })
                }
                .coordinateSpace(name: "landing-step-output")
                .defaultScrollAnchor(.bottomLeading)
                .frame(height: Self.height)
                .modifier(FollowsEnd(following: $following, height: Self.height))
                .onChange(of: scrollToEnd) { proxy.scrollTo("end", anchor: .bottomLeading) }
                .overlay(alignment: .bottomTrailing) {
                    if !following {
                        Button(l10n.t(OrbitL10n.Sessions.jobOutputNewest)) { scrollToEnd += 1 }
                            .buttonStyle(.plain)
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(Color.accentColor)
                            .padding(.horizontal, 9).padding(.vertical, 4)
                            .background(.regularMaterial, in: Capsule())
                            .overlay(Capsule().strokeBorder(Color.secondary.opacity(0.25), lineWidth: 1))
                            .padding(8)
                    }
                }
            }
        }
        .frame(height: Self.height)
    }

    @ViewBuilder private var lineRows: some View {
        let lines = LandingStepOutput.fold(output.lines, opened: opened)
        if output.earlier {
            Text(l10n.t(OrbitL10n.Sessions.jobOutputEarlier)).font(.orbitMeta).foregroundStyle(.secondary)
        }
        ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
            VStack(alignment: .leading, spacing: 0) {
                Text(Self.attributed(line.text))
                    .font(.orbitMono)
                    .foregroundStyle(failed && LandingStepOutput.isFailureLine(line.text) ? Color.red
                                     : index == lines.count - 1 ? Color.primary : Color.secondary)
                    // A line stays whole, as a terminal prints it: a long one scrolls sideways (web `.job-out-line`).
                    .fixedSize()
                if line.hidden > 0 || line.foldable {
                    Button(line.hidden > 0
                           ? l10n.t(OrbitL10n.Sessions.jobOutputAlike, ["count": .text(String(line.hidden))])
                           : l10n.t(OrbitL10n.Sessions.jobOutputFold)) {
                        if opened.remove(line.shape) == nil { opened.insert(line.shape) }
                    }
                    .buttonStyle(.plain)
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                }
            }
        }
    }

    private var foot: some View {
        VStack(spacing: 0) {
            Divider()
            HStack(spacing: 7) {
                if unreadable {
                    if !output.lines.isEmpty {
                        Text(l10n.t(OrbitL10n.Sessions.jobOutputError)).foregroundStyle(.orange)
                    }
                } else if running {
                    Circle().fill(Color.accentColor).frame(width: 7, height: 7).accessibilityHidden(true)
                    TimelineView(.periodic(from: .now, by: 5)) { timeline in
                        Text(LandingStepOutput.liveFoot(lastAt: lastAt, now: timeline.date, l10n: l10n))
                    }
                } else {
                    if let exitCode {
                        Text(l10n.t(OrbitL10n.Sessions.transcriptJobExit, ["code": .text(String(exitCode))]))
                    }
                    if failed, output.failureCount > 0 {
                        Text(l10n.t(OrbitL10n.Projects.landingDetailsFailureLines, ["count": .number(output.failureCount)]))
                            .foregroundStyle(.red)
                    }
                }
                Spacer(minLength: 6)
                if !output.lines.isEmpty {
                    LandingCopyButton(text: output.plainText, label: l10n.t(OrbitL10n.Projects.landingDetailsCopyOutput))
                }
            }
            .font(.orbitMeta)
            .foregroundStyle(.secondary)
            .frame(minHeight: 34)
            .padding(.leading, 10)
            .padding(.trailing, 4)
        }
    }

    /// Reads every page, then follows from the last one, so a long check's whole output is not fetched each time.
    /// A check that ended is read once more, whole.
    private func follow() async {
        guard let app, let baseURL = app.baseURL else { return }
        let api = APIClient(baseURL: baseURL, tokenStore: app.tokenStore)
        var kept: [LandingLogEntry] = []
        var cursor: String?
        while !Task.isCancelled {
            if app.appVisible {
                do {
                    while true {
                        let page = try await api.landingLog(sessionID: sessionId, LandingLogSelectors(jobId: jobId), cursor: cursor)
                        guard let next = page.nextCursor, !next.isEmpty else {
                            show(kept + page.entries)
                            break
                        }
                        kept += page.entries
                        cursor = next
                    }
                    if !running { return }
                } catch {
                    if Task.isCancelled { return }
                    unreadable = true
                }
            }
            try? await Task.sleep(nanoseconds: unreadable ? 30_000_000_000 : 5_000_000_000)
        }
    }

    private func show(_ entries: [LandingLogEntry]) {
        guard !Task.isCancelled else { return }
        loaded = true
        unreadable = false
        lastAt = entries.last.flatMap { RelativeTime.parse($0.at) }
        let next = LandingStepOutput(entries: entries)
        guard next != output else { return }
        output = next
        if following { scrollToEnd += 1 }
    }

    private static func attributed(_ line: String) -> AttributedString {
        // A blank line keeps its height.
        guard !line.isEmpty else { return AttributedString(" ") }
        return LandingStepOutput.spans(line).reduce(into: AttributedString()) { out, span in
            var piece = AttributedString(span.text)
            if let background = span.background {
                piece.backgroundColor = colour(background)
                piece.foregroundColor = Color(light: .white, dark: .black)
            } else if let foreground = span.foreground {
                piece.foregroundColor = colour(foreground)
            }
            if span.dim { piece.foregroundColor = (piece.foregroundColor ?? .secondary).opacity(0.7) }
            if span.bold { piece.inlinePresentationIntent = .stronglyEmphasized }
            out += piece
        }
    }

    /// The terminal's eight, and grey, in the system's own colours.
    private static func colour(_ code: Int) -> Color {
        switch code {
        case 1: return .red
        case 2: return .green
        case 3: return .orange
        case 4: return .accentColor
        case 5: return .purple
        case 6: return .teal
        case 8: return .secondary
        default: return .primary
        }
    }
}

/// Whether the window sits at its newest line's start. A scroll on the Mac moves the clip view without laying its content out
/// again, so `ContentBottom` misses it; it is read only where `onScrollGeometryChange` is not there.
private struct FollowsEnd: ViewModifier {
    @Binding var following: Bool
    let height: CGFloat

    func body(content: Content) -> some View {
        if #available(macOS 15, iOS 18, *) {
            content.onScrollGeometryChange(for: Bool.self) {
                $0.contentSize.height - $0.visibleRect.maxY < 8 && $0.visibleRect.minX < 8
            } action: { _, atEnd in
                following = atEnd
            }
        } else {
            content.onPreferenceChange(ContentBottom.self) { bottom in
                let atEnd = bottom - height < 8
                if following != atEnd { following = atEnd }
            }
        }
    }
}

private struct ContentBottom: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

private struct LandingCopyButton: View {
    let text: String
    let label: String

    @Environment(\.l10n) private var l10n
    /// What was copied, so output that has grown since can be copied again.
    @State private var copiedText: String?

    var body: some View {
        let copied = copiedText == text
        Button {
            PlatformPasteboard.copyString(text)
            copiedText = text
        } label: {
            Image(systemName: copied ? "checkmark" : "doc.on.doc")
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .frame(width: 34, height: 34)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(copied ? l10n.t(OrbitL10n.Common.guideCopied) : label)
        .accessibilityLabel(copied ? l10n.t(OrbitL10n.Common.guideCopied) : label)
    }
}
