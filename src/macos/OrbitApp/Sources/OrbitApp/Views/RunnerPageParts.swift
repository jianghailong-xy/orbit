import SwiftUI
#if os(iOS)
import UIKit
#endif
import OrbitKit

// The pieces the runner list, a runner's page and its engine page are drawn from (ios-list.png,
// ios-detail.png): the status dot and slot bar, the machine tile, a Needs Attention row, an engine's
// row with its quota windows, a workspace's row. Each draws what it is handed. The words and what
// the page makes of a runner's numbers are OrbitKit's (`RunnerAttention`, `RunnerPageCopy`,
// `RunnerPageFormat`), where they are tested; iOS and macOS draw these same views.

/// The inks the runner pages speak in: the mock's on light — the system green/orange/red read too
/// faint on white — and the system colours on dark. The same inks `PoolTone` (MachinesAndModelsSections)
/// uses; that one lived with the iOS-only pool pages when these were drawn, and these are macOS's too.
enum RunnerInk {
    static let green = Color(light: Color(red: 0.141, green: 0.541, blue: 0.239), dark: .green)   // #248A3D
    static let amber = Color(light: Color(red: 0.702, green: 0.353, blue: 0), dark: .orange)      // #B35A00
    static let red = Color(light: Color(red: 0.788, green: 0.149, blue: 0.106), dark: .red)       // #C9261B
    /// A gauge at or past its limit: the system orange, the mock's #FF9500.
    static let full = Color.orange
    /// A gauge's empty track.
    static let track = Color.primary.opacity(0.08)
    /// Offline's dot: grey, not red — offline is a state, not a fault.
    static let idle = Color(red: 0.659, green: 0.659, blue: 0.678)                                // #A8A8AD

    /// What the page sits on, so the tile's status dot can be ringed in it.
    static var pageBackground: Color {
        #if os(iOS)
        Color(uiColor: .systemGroupedBackground)
        #else
        Color.orbitSurface
        #endif
    }

    static func dot(_ presence: RunnerPageFormat.Presence) -> Color {
        switch presence {
        case .online: return Color.green
        case .offline: return idle
        }
    }

    static func status(_ tone: RunnerPageFormat.Tone) -> Color {
        switch tone {
        case .ok: return green
        case .warn: return amber
        case .muted: return Color.secondary
        }
    }

    static func attention(_ tone: RunnerAttentionTone) -> Color {
        switch tone {
        case .bad: return red
        case .warn: return amber
        case .idle: return Color.secondary
        }
    }

    static func attentionWash(_ tone: RunnerAttentionTone) -> Color {
        switch tone {
        case .bad: return Color.red.opacity(0.12)
        case .warn: return Color.orange.opacity(0.13)
        case .idle: return Color.gray.opacity(0.14)
        }
    }
}

/// A section's heading as the runner pages write it: title case in the secondary colour, and a few
/// words at its far end ("Checked 6m ago", a count).
struct RunnerSectionHeader: View {
    let title: String
    let trailing: String?

    init(_ title: String, trailing: String? = nil) {
        self.title = title
        self.trailing = trailing
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title)
            Spacer(minLength: 8)
            if let trailing {
                Text(trailing)
                    .fontWeight(.regular)
                    .lineLimit(1)
            }
        }
        .font(.orbitLabel.weight(.semibold))
        .foregroundStyle(Color.secondary)
        .textCase(nil)
    }
}

/// Online green, offline grey (the web's `.re-dot`). `ringed` gives it the web card's soft ring of its own
/// colour, 2.5 pt at 20%, so a list's dot reads as a light rather than a speck.
struct RunnerStatusDot: View {
    let presence: RunnerPageFormat.Presence
    var size: CGFloat = 9
    var ringed = false

    var body: some View {
        let colour = RunnerInk.dot(presence)
        Circle()
            .fill(colour)
            .frame(width: size, height: size)
            .padding(ringed ? 2.5 : 0)
            .background(Circle().fill(colour.opacity(ringed ? 0.2 : 0)))
    }
}

/// A thin gauge across whatever width it is given, 0…1, with an optional trailing 35%-opacity amber queued band.
struct RunnerGauge: View {
    let fraction: Double
    let tint: Color
    var queuedFraction: Double = 0
    var height: CGFloat = 5

    var body: some View {
        Capsule()
            .fill(RunnerInk.track)
            .frame(height: height)
            .overlay(alignment: .leading) {
                GeometryReader { geo in
                    let active = min(1, max(0, fraction))
                    let queued = min(max(0, 1 - active), max(0, queuedFraction))
                    HStack(spacing: 0) {
                        if active > 0 {
                            Rectangle()
                                .fill(tint)
                                .frame(width: geo.size.width * CGFloat(active), height: height)
                        }
                        if queued > 0 {
                            Rectangle()
                                .fill(RunnerInk.amber.opacity(0.35))
                                .frame(width: geo.size.width * CGFloat(queued), height: height)
                        }
                    }
                    .clipShape(Capsule())
                }
            }
    }
}

/// A list row's slot bar, the web card's runner-util: 44×5, amber once every slot is taken.
struct RunnerSlotBar: View {
    let slots: RunnerPageFormat.Slots

    var body: some View {
        // Blue even when every slot is taken: a busy machine is not a fault in the list
        // (docs/mocks/machines-list-quiet-attention). The machine's own page still turns its gauge amber.
        RunnerGauge(fraction: slots.fraction, tint: Color.accentColor)
            .frame(width: 44)
    }
}

/// The disclosure a pushing row draws by hand — a `Button` row has none of its own, and a
/// `NavigationLink`'s cannot be moved or matched on iOS 17/18 (see `AppModel.push`).
struct RunnerChevron: View {
    var body: some View {
        Image(systemName: "chevron.forward")
            .font(.orbitLabel.weight(.semibold))
            .foregroundStyle(Color.secondary.opacity(0.6))
            .accessibilityHidden(true)
    }
}

/// The machine in the page head: a grey tile, and its status dot in the corner ringed in the page's
/// own colour (the Codex pool page's head, with a machine for a mark).
struct RunnerMachineTile: View {
    let presence: RunnerPageFormat.Presence
    /// A Cloud Machine wears the cloud its row in the list does.
    var cloud = false

    var body: some View {
        RoundedRectangle(cornerRadius: 15, style: .continuous)
            .fill(LinearGradient(colors: [Color(red: 0.557, green: 0.573, blue: 0.604),
                                          Color(red: 0.373, green: 0.388, blue: 0.420)],
                                 startPoint: .topLeading, endPoint: .bottomTrailing))
            .frame(width: 56, height: 56)
            .overlay {
                Image(systemName: cloud ? "cloud" : "desktopcomputer")
                    .font(.title2)
                    .foregroundStyle(Color.white)
            }
            .overlay(alignment: .bottomTrailing) {
                RunnerStatusDot(presence: presence, size: 16)
                    .overlay { Circle().strokeBorder(RunnerInk.pageBackground, lineWidth: 3) }
                    .offset(x: 3, y: 3)
            }
            .accessibilityHidden(true)
    }
}

/// One quota window: its name and how much is used, the gauge, and when it resets — the Codex pool
/// page's `CodexWindowRow`, amber from 90% (`PlanUsageRow.nearLimit`), and a full red gauge once spent
/// (`PlanUsageRow.spent`), which an Antigravity bucket at 0% remaining would otherwise leave empty.
struct RunnerWindowRow: View {
    @Environment(\.l10n) private var l10n
    let row: PlanUsageRow
    let resets: String?

    var body: some View {
        let warn = row.nearLimit
        VStack(alignment: .leading, spacing: 4) {
            if let group = row.groupLabel {
                Text(ComposerWords(l10n).windowGroup(group))
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(Color.secondary)
            }
            HStack(alignment: .firstTextBaseline) {
                Text(ComposerWords(l10n).window(row.label))
                    .font(.orbitLabel.weight(.semibold))
                Spacer(minLength: 8)
                Text(verbatim: row.remaining ? l10n.t(OrbitL10n.Sessions.composerPercentRemaining, ["percent": .number(row.percent)]) : "\(row.percent)%")
                    .font(.orbitLabel)
                    .foregroundStyle(Color.secondary)
                    .monospacedDigit()
            }
            RunnerGauge(fraction: row.spent ? 1 : Double(row.percent) / 100,
                        tint: row.spent ? RunnerInk.red : warn ? RunnerInk.full : Color.accentColor)
            if let resets {
                Text(resets)
                    .font(.orbitMeta)
                    .foregroundStyle(warn ? RunnerInk.amber : Color.secondary)
            }
        }
    }
}

/// The glyph a Needs Attention item is drawn with.
private func runnerAttentionGlyph(_ kind: RunnerAttentionKind) -> String {
    switch kind {
    case .offline: return "power"
    case .noCliSignedIn, .engineSignedOut: return "person.crop.circle.badge.exclamationmark"
    // The machine's Claude connection is where Anthropic doesn't offer Claude: a warning, as the web
    // draws it (docs/claude-region-check-contract.md).
    case .claudeRegionUnsupported: return "exclamationmark.triangle"
    case .checkoutStuck: return "arrow.triangle.branch"
    case .quotaNearLimit: return "gauge.with.dots.needle.67percent"
    case .diskLow: return "internaldrive"
    case .cannotSelfUpdate: return "arrow.up.circle"
    case .engineNotUpdating: return "arrow.triangle.2.circlepath"
    }
}

/// One Needs Attention item: what happened, why it matters, and — under the words — what to do.
struct RunnerAttentionRow<Action: View>: View {
    let item: RunnerAttentionItem
    let detail: AttributedString
    let action: Action

    init(item: RunnerAttentionItem, detail: AttributedString, @ViewBuilder action: () -> Action) {
        self.item = item
        self.detail = detail
        self.action = action()
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: runnerAttentionGlyph(item.kind))
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(RunnerInk.attention(item.tone))
                .frame(width: 28, height: 28)
                .background(RunnerInk.attentionWash(item.tone),
                            in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            VStack(alignment: .leading, spacing: 3) {
                Text(item.title)
                    .font(.headline)
                Text(detail)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(Color.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                action
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 4)
    }
}

/// Fix with an agent's button: gone while an agent is fixing the warning, greyed while it is blocked.
struct RunnerAgentFixButton: View {
    @Environment(\.l10n) private var l10n
    let state: RunnerAgentFixState
    let pressing: Bool
    let press: () -> Void

    var body: some View {
        switch state {
        case .fixing:
            EmptyView()
        case .ready, .blocked:
            Button(RunnerPageCopy.agentFixButton(l10n), action: press)
                .buttonStyle(RunnerCapsuleButtonStyle())
                .disabled(pressing || blocked)
        }
    }

    private var blocked: Bool {
        if case .blocked = state { return true }
        return false
    }
}

/// The line under Fix with an agent's row: why it is greyed, where its session would start, or — while an
/// agent is at it — "An agent is fixing this in <workspace> · " with a blue dot and Open session.
struct RunnerAgentFixLine: View {
    @Environment(\.l10n) private var l10n
    let state: RunnerAgentFixState
    let openSession: (String) -> Void

    var body: some View {
        switch state {
        case .ready(let hint):
            if let hint {
                Text(hint)
                    .font(.orbitLabel)
                    .foregroundStyle(Color.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        case .blocked(let reason):
            Text(reason)
                .font(.orbitLabel)
                .foregroundStyle(Color.secondary)
                .fixedSize(horizontal: false, vertical: true)
        case .fixing(let entry):
            HStack(spacing: 6) {
                Circle()
                    .fill(Color.accentColor)
                    .frame(width: 6, height: 6)
                Text(RunnerPageCopy.agentFixFixing(workspace: entry.workspaceName, l10n: l10n))
                    .foregroundStyle(Color.secondary)
                Button(RunnerPageCopy.agentFixOpenSession(l10n)) { openSession(entry.sessionId) }
                    .linkButtonStyle()
            }
            .font(.orbitLabel)
        }
    }
}

/// An in-row press drawn as a tinted capsule — Set a Reserve…, Copy Command. Its own style, so a
/// list row that holds one doesn't hand the whole row's tap to it.
struct RunnerCapsuleButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        RunnerCapsule(pressed: configuration.isPressed) { configuration.label }
    }
}

/// The capsule itself: tinted, or grey while it can't be pressed. Also drawn on its own where the
/// press belongs to the whole row (an engine row's Sign In, which opens the engine's page).
struct RunnerCapsule<Label: View>: View {
    var pressed = false
    /// Nil follows the environment; a value says it outright, for a capsule that isn't a button.
    var enabled: Bool? = nil
    let label: Label
    @Environment(\.isEnabled) private var isEnabled

    init(pressed: Bool = false, enabled: Bool? = nil, @ViewBuilder label: () -> Label) {
        self.pressed = pressed
        self.enabled = enabled
        self.label = label()
    }

    var body: some View {
        let on = enabled ?? isEnabled
        label
            .font(.orbitListSubtitle.weight(.semibold))
            .foregroundStyle(on ? Color.accentColor : Color.secondary)
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .background(on ? Color.accentColor.opacity(pressed ? 0.2 : 0.12) : Color.primary.opacity(0.06),
                        in: Capsule())
            .padding(.top, 7)
    }
}

/// One engine on the runner's page: its mark and name, its version and where its sign-ins stand, a
/// failed update that has become its problem, Sign In when a login it needs is out, and the quota
/// window closest to its limit — with several accounts, that of the one a new session starts on, named.
struct RunnerEngineRow: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.machineAccess) private var access
    let health: RunnerEngineHealth
    let runner: Runner
    let offline: Bool
    let now: Date

    var body: some View {
        let windows = RunnerPageFormat.engineWindows(runner, engine: health.engine)
        let next = RunnerPageFormat.engineNextAccount(runner, engine: health.engine, l10n: l10n)
        HStack(spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                ProviderMark(provider: health.engine, size: 28, label: RunnerPageFormat.engineName(health.engine))
                    .padding(.top, 2)
                VStack(alignment: .leading, spacing: 2) {
                    Text(RunnerPageFormat.engineName(health.engine))
                    Text(statusLine)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(Color.secondary)
                    let dismissed = runner.engineUpdateDismissals?[health.engine]
                    if let failed = RunnerPageFormat.updateFailedLine(health, now: now, dismissed: dismissed, l10n: l10n) {
                        Text(failed)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(RunnerInk.amber)
                    }
                    // An Antigravity that can't sign in with Google here says why instead; one that can is
                    // signed in like every other engine, on its page.
                    if let hint = RunnerPageFormat.signInHint(runner, engine: health.engine, l10n: l10n) {
                        Text(hint)
                            .font(.orbitLabel)
                            .foregroundStyle(Color.secondary)
                    } else if RunnerPageFormat.needsSignIn(health) {
                        // On a machine blocked for the Claude region no Claude sign-in starts: the page
                        // draws Check Again under this row instead, a press of its own.
                        if !RunnerPageFormat.claudeRegionBlocked(runner, engine: health.engine) {
                            RunnerCapsule(enabled: !offline && access.signsIn) { Text(RunnerPageCopy.signIn(l10n)) }
                        }
                    } else if !RunnerPageFormat.claudeRegionBlocked(runner, engine: health.engine),
                              !(health.engine == CursorRuntime.engine
                                && CursorRuntime.state(of: runner).blocks),
                              let note = RunnerPageFormat.couldntCheckNote(health, engine: health.engine, l10n: l10n) {
                        // A check that got no answer: said where Sign In would be, because signing in
                        // is not its fix (web's note under the group head).
                        Text(note)
                            .font(.orbitLabel)
                            .foregroundStyle(Color.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    // Several accounts: whose window this is — the account a new session starts on.
                    if let next {
                        Text(RunnerPageCopy.runnerEngineNext(account: next, l10n: l10n))
                            .font(.orbitLabel)
                            .foregroundStyle(Color.secondary)
                            .padding(.top, 8)
                    }
                    if !windows.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(PlanUsageDisplayGroup.headed(windows, provider: health.engine)) { row in
                                RunnerWindowRow(row: row, resets: RunnerPageFormat.resetsLine(row, now: now, l10n: l10n))
                            }
                        }
                        .padding(.top, next == nil ? 8 : 4)
                    }
                }
            }
            Spacer(minLength: 0)
            if Self.opensPage(health, runner: runner) {
                RunnerChevron()
            }
        }
        .padding(.vertical, 2)
    }

    /// Where the row's words start: past the engine's mark and the gap after it — where a press drawn
    /// under the row lines up with them.
    static let textInset: CGFloat = 28 + 12

    /// Whether the row opens the engine's page: an engine the machine has, one it lacks whose page installs
    /// it (`MachinesAndModels.installsFromPage`) — and Cursor CLI where the fix is on its page, its Install
    /// (board iOS 2, the four states).
    static func opensPage(_ health: RunnerEngineHealth, runner: Runner) -> Bool {
        if health.installed == true { return true }
        if health.engine == CursorRuntime.engine { return CursorRuntime.state(of: runner) == .notInstalled }
        return MachinesAndModels.installsFromPage(runner, engine: health.engine)
    }

    /// `2.1.284 · Signed in`, the state in its colour — and Kimi's site after its version,
    /// `2.1.1 · kimi.ai · Signed in`, as the web's row says it.
    private var statusLine: AttributedString {
        typealias Colour = AttributeScopes.SwiftUIAttributes.ForegroundColorAttribute
        let status = RunnerPageFormat.engineStatus(health, runner: runner, l10n: l10n)
        let version = health.installed == true ? RunnerPageFormat.engineVersion(health.version) : nil
        let head = [version, health.installed == true ? RunnerPageFormat.engineSite(health) : nil].compactMap { $0 }
        var line = AttributedString(head.joined(separator: RunnerPageCopy.lineSeparator(l10n)))
        if let status {
            if !head.isEmpty { line += AttributedString(RunnerPageCopy.lineSeparator(l10n)) }
            var words = AttributedString(status.text)
            if status.tone != .muted { words[Colour.self] = RunnerInk.status(status.tone) }
            line += words
        }
        return line
    }
}

/// One of the runner's workspaces: where it works, and how many of its sessions are running.
struct RunnerWorkspaceRow: View {
    @Environment(\.l10n) private var l10n
    let workspace: Agent
    var runnerID: String? = nil
    let running: Int

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "folder")
                .font(.orbitListSubtitle)
                .foregroundStyle(Color.secondary)
                .frame(width: 28, height: 28)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            #if os(macOS)
            // The folder on the name's line, or under it where the two don't fit, as the web's row.
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 12) { words }
                VStack(alignment: .leading, spacing: 1) { words }
            }
            #else
            VStack(alignment: .leading, spacing: 1) { words }
            #endif
            Spacer(minLength: 8)
            if running > 0 {
                Text(RunnerPageCopy.runnerWorkspaceRunning(count: running, l10n: l10n))
                    .font(.orbitListSubtitle.weight(.medium))
                    .foregroundStyle(Color.accentColor)
            }
            RunnerChevron()
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder private var words: some View {
        Text(workspace.name)
            .lineLimit(1)
        let line = RunnerPageFormat.workspaceLine(workspace, runnerID: runnerID, l10n: l10n)
        if !line.isEmpty {
            Text(line)
                .font(.orbitListSubtitle)
                .foregroundStyle(Color.secondary)
                .lineLimit(1)
        }
    }
}

/// What a machine blocked for the Claude region says under its Claude Code row, on its page and on the
/// engine's (board 03's group footnote, the web's note): why, and what still runs there, with
/// Anthropic's Supported regions after it; then when it was checked and where Claude's connection came
/// out — and, offline, that nothing here can be pressed until it is back.
struct ClaudeRegionNoteView: View {
    @Environment(\.l10n) private var l10n
    let region: RunnerPageFormat.RegionNote
    let offline: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(noteText)
            if let checked = region.checked {
                Text(checked)
            }
            if offline {
                Text(RunnerPageCopy.enginesOfflineFooter(l10n))
            }
        }
    }

    private var noteText: AttributedString {
        typealias Colour = AttributeScopes.SwiftUIAttributes.ForegroundColorAttribute
        var text = AttributedString(region.note + " ")
        var link = AttributedString(ClaudeRegionCopy.supportedRegions(l10n))
        link.link = URL(string: ClaudeRegionCopy.CLAUDE_REGION_SUPPORTED_REGIONS_URL)
        link[Colour.self] = Color.accentColor
        text += link
        return text
    }
}

/// A sentence with some of its words set apart: the names it names in the weight of a title, and a
/// command or a path in monospace on a faint chip — the mock's inline `code`.
func runnerStyledText(_ text: String, strong: [String] = [], code: [String] = []) -> AttributedString {
    typealias FontKey = AttributeScopes.SwiftUIAttributes.FontAttribute
    var out = AttributedString(text)
    for word in strong where !word.isEmpty {
        if let range = out.range(of: word) {
            out[range][FontKey.self] = Font.orbitListSubtitle.weight(.semibold)
        }
    }
    for word in code where !word.isEmpty {
        if let range = out.range(of: word) {
            out[range][FontKey.self] = Font.orbitMono
            out[range].backgroundColor = Color.secondary.opacity(0.12)
        }
    }
    return out
}

/// A line whose first word is drawn in its own colour and weight: `Online` in green, `Offline` grey.
func runnerLeadingWord(_ line: String, word: String, colour: Color) -> AttributedString {
    typealias Colour = AttributeScopes.SwiftUIAttributes.ForegroundColorAttribute
    typealias FontKey = AttributeScopes.SwiftUIAttributes.FontAttribute
    var out = AttributedString(line)
    if line.hasPrefix(word), let range = out.range(of: word) {
        out[range][Colour.self] = colour
        out[range][FontKey.self] = Font.orbitListSubtitle.weight(.medium)
    }
    return out
}

extension View {
    /// A row that pushes or opens something: on iOS the list's own row press; on macOS — where a
    /// form's button is a bordered push button — the row as drawn, clickable across its width.
    @ViewBuilder func runnerRowButtonStyle() -> some View {
        #if os(macOS)
        self.buttonStyle(.plain)
        #else
        self
        #endif
    }

    /// A line over the page's foot for a moment: why a press didn't go through, or what one did that
    /// isn't on screen by itself.
    func runnerNotice(_ text: String?) -> some View {
        overlay(alignment: .bottom) {
            if let text {
                Text(text)
                    .font(.orbitListSubtitle.weight(.semibold))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(.regularMaterial, in: Capsule())
                    .padding(.horizontal, 24)
                    .padding(.bottom, 24)
                    .transition(.opacity)
            }
        }
        .animation(.default, value: text)
    }
}

// MARK: Resources (docs/mocks/runner-resource-monitor)

/// Resources' header: the title, and on its right where the readings come from — a green dot while
/// live, a grey one offline, none for a runner that reads only its workspaces' disk.
struct RunnerResourcesHeader: View {
    @Environment(\.l10n) private var l10n
    let note: String
    let dot: MachineResources.Dot?

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(RunnerPageCopy.resources(l10n))
            Spacer(minLength: 8)
            HStack(spacing: 6) {
                if let dot {
                    Circle()
                        .fill(dot == .live ? Color.green : RunnerInk.idle)
                        .frame(width: 7, height: 7)
                }
                Text(note)
                    .fontWeight(.regular)
                    .lineLimit(1)
            }
        }
        .font(.orbitLabel.weight(.semibold))
        .foregroundStyle(Color.secondary)
        .textCase(nil)
    }
}

/// One Resources tile: the figure's name, its reading large, what that is in cores or GB, and its last
/// hour as a line — or, from a runner too old to read it, Update runner and why.
struct RunnerResourceTile: View {
    @Environment(\.l10n) private var l10n
    let tile: MachineResources.Tile
    /// Nil when the runner reads no resources: no line is drawn.
    let line: [[MachineResources.Point]]?

    #if os(macOS)
    /// The web's tile: Update runner 12pt under the name, why 12pt under it, its lines 21pt apart (owner ruling F,
    /// 2026-12-03).
    private static let updateGap: CGFloat = 12
    private static let updateLineSpacing: CGFloat = 5
    #else
    private static let updateGap: CGFloat = 8
    private static let updateLineSpacing: CGFloat = 0
    #endif

    private var ink: Color {
        switch tile.tone {
        case .normal: return Color.accentColor
        case .warn: return RunnerInk.full
        case .off: return RunnerInk.idle
        }
    }

    private var valueInk: Color {
        switch tile.tone {
        case .normal: return Color.primary
        case .warn: return RunnerInk.amber
        case .off: return Color.secondary
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(tile.label)
                .font(.orbitListSubtitle.weight(.medium))
                .foregroundStyle(Color.secondary)
            if let update = tile.update {
                Text(RunnerPageCopy.resourcesUpdate(l10n))
                    .font(.orbitLabel.weight(.medium))
                    .foregroundStyle(RunnerInk.amber)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Capsule().fill(RunnerInk.amber.opacity(0.12)))
                    .padding(.top, Self.updateGap)
                Text(update)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(Color.secondary)
                    .lineSpacing(Self.updateLineSpacing)
                    .padding(.top, Self.updateGap)
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 1) {
                    Text(verbatim: tile.value)
                        .font(.orbitFigure)
                        .foregroundStyle(valueInk)
                    if tile.percent != nil {
                        Text(verbatim: "%")
                            .font(.orbitFigureUnit)
                            .foregroundStyle(Color.secondary)
                    }
                }
                .monospacedDigit()
                if !tile.detail.isEmpty {
                    Text(tile.detail)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(Color.secondary)
                }
                if let line {
                    RunnerResourceLine(runs: line, ink: ink)
                        .frame(height: 44)
                        .padding(.top, 10)
                        .accessibilityHidden(true)
                }
                if let note = tile.note {
                    Text(note)
                        .font(.orbitLabel)
                        .foregroundStyle(RunnerInk.amber)
                        .padding(.top, 4)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// A figure's last hour: a dashed guide near the top, and each run of readings as a line over a faint
/// fill — a lone reading as a dot. Broken wherever the machine went unheard.
struct RunnerResourceLine: View {
    let runs: [[MachineResources.Point]]
    let ink: Color

    var body: some View {
        Canvas { context, size in
            var guide = Path()
            guide.move(to: CGPoint(x: 0, y: size.height * 0.1))
            guide.addLine(to: CGPoint(x: size.width, y: size.height * 0.1))
            context.stroke(guide, with: .color(Color.secondary.opacity(0.4)),
                           style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
            for run in runs {
                let points = run.map { CGPoint(x: $0.x * size.width, y: size.height * (1 - $0.y)) }
                guard let first = points.first, let last = points.last else { continue }
                if points.count == 1 {
                    context.fill(Path(ellipseIn: CGRect(x: first.x - 1.5, y: first.y - 1.5, width: 3, height: 3)),
                                 with: .color(ink))
                    continue
                }
                var line = Path()
                line.addLines(points)
                var area = line
                area.addLine(to: CGPoint(x: last.x, y: size.height))
                area.addLine(to: CGPoint(x: first.x, y: size.height))
                area.closeSubpath()
                context.fill(area, with: .color(ink.opacity(0.12)))
                context.stroke(line, with: .color(ink), style: StrokeStyle(lineWidth: 1.6, lineJoin: .round))
            }
        }
    }
}
