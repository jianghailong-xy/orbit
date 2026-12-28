import SwiftUI
import OrbitKit

// A session held by its runner's self-update (queuedReason `runner_updating`), drawn as board 5 of
// docs/mocks/runner-update-drain draws it on a phone: the queued page — why, the turns it waits for
// and how long — while the conversation is empty, and otherwise `Queued · runner updating` on the
// foot row of the reader's last message. The words are `RunnerUpdating`'s, which are the web's
// (`runnerSlots.ts`). Both offer Later (`RunnerUpdateLaterControl`) and, for a runner that declares
// `self-update-now/v1`, Update Now… (`RunnerUpdateNowControl`) for the session's runner (board 5).
// A runner that is stopping rather than updating (docs/mocks/runner-stopping) says "stopping" and
// offers neither: it has no release to postpone or install.

/// What the foot-row tag needs: which bubble carries it, the session it explains and its runner.
struct RunnerUpdatingFoot: Equatable {
    let bubbleID: String
    let session: Session
    let machine: String?
    /// The runner Later postpones; nil until the console has read it, which draws no Later.
    var runnerID: String? = nil
    /// The runner's sessions at work and its limit, which Run now's line counts beside a full run or batch.
    var runnerActive: Int? = nil
    var runnerLimit: Int? = nil
}

private struct RunnerUpdatingFootKey: EnvironmentKey {
    static let defaultValue: RunnerUpdatingFoot? = nil
}

/// Wraps a callback injected through SwiftUI's `Environment` with an explicit identity key so
/// rebuilding the host view does not fail `EnvironmentValues` equality and invalidate every
/// descendant reading the key.
struct EquatableAction<Input>: Equatable {
    private let id: AnyHashable
    private let perform: (Input) -> Void

    init(id: some Hashable, _ perform: @escaping (Input) -> Void) {
        self.id = AnyHashable(id)
        self.perform = perform
    }

    func callAsFunction(_ input: Input) { perform(input) }

    static func == (lhs: EquatableAction<Input>, rhs: EquatableAction<Input>) -> Bool {
        lhs.id == rhs.id
    }
}

private struct HeldCancelKey: EnvironmentKey {
    static let defaultValue: EquatableAction<UserBubble>? = nil
}

private struct RunnerUpdatingQueuedKey: EnvironmentKey {
    static let defaultValue: RunnerUpdatingFoot? = nil
}

/// The message whose turn its owner started over the runner's limit, and by how much.
struct RunningOverLimitFoot: Equatable {
    let bubbleID: String
    let overflow: RunningOverLimit
}

private struct RunningOverLimitFootKey: EnvironmentKey {
    static let defaultValue: RunningOverLimitFoot? = nil
}

extension EnvironmentValues {
    /// Set by `TranscriptView`: the held tag's Cancel under a message no runner has taken yet
    /// (`HeldCancel.offers`). Nil where there is no console to act through.
    var heldCancel: EquatableAction<UserBubble>? {
        get { self[HeldCancelKey.self] }
        set { self[HeldCancelKey.self] = newValue }
    }
    /// Set by `TranscriptView` while the session is held by its runner's update.
    var runnerUpdatingFoot: RunnerUpdatingFoot? {
        get { self[RunnerUpdatingFootKey.self] }
        set { self[RunnerUpdatingFootKey.self] = newValue }
    }
    /// Set by `TranscriptView` while a turn started over its runner's limit runs (Run now).
    var runningOverLimitFoot: RunningOverLimitFoot? {
        get { self[RunningOverLimitFootKey.self] }
        set { self[RunningOverLimitFootKey.self] = newValue }
    }
    /// Set on a queued-tail row the update holds (`RunnerUpdating.holdsQueued`): its queued line reads
    /// `Queued · runner updating` (docs/mocks/queued-card-runner-updating ②⑤).
    var runnerUpdatingQueued: RunnerUpdatingFoot? {
        get { self[RunnerUpdatingQueuedKey.self] }
        set { self[RunnerUpdatingQueuedKey.self] = newValue }
    }
}

/// The word a queued turn's line opens with — `Queued`, or the label a card names — and, where its
/// runner's update holds the turn, `Queued · runner updating` in its place, opening to why. Every
/// card's queued line draws it, so a card says what holds it exactly as a message does.
struct QueuedWord: View {
    var label: String? = nil
    @Environment(\.l10n) private var l10n
    @Environment(\.runnerUpdatingQueued) private var held

    var body: some View {
        if let held {
            RunnerUpdatingTagView(foot: held)
        } else {
            Text(label ?? RunnerUpdating.queued(l10n)).font(.orbitMeta).foregroundStyle(.secondary)
        }
    }
}

/// The queued page (web `RunnerUpdatingQueued`): the title, the explanation with the turns it waits
/// for as links, and the wait, which moves once a minute.
struct RunnerUpdatingQueuedView: View {
    let session: Session
    let machine: String?
    var runnerID: String? = nil
    var onOpenSession: (String) -> Void = { _ in }
    @Environment(\.l10n) private var l10n
    /// The turns' links, which the page opens in place rather than handing to the system.
    private static let turnScheme = "orbit-turn:"

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            VStack(spacing: 10) {
                Text(RunnerUpdating.title(session, l10n: l10n))
                    .font(.headline)
                Text(description)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .environment(\.openURL, OpenURLAction { url in
                        let link = url.absoluteString
                        // The only links in this text are the turns: nothing here leaves the app.
                        guard link.hasPrefix(Self.turnScheme) else { return .discarded }
                        onOpenSession(String(link.dropFirst(Self.turnScheme.count)))
                        return .handled
                    })
                if let waited = RunnerUpdating.waited(session, now: context.date, l10n: l10n) {
                    Text(waited).font(.footnote).foregroundStyle(.tertiary)
                }
                if let runnerID, !RunnerUpdating.stopping(session) {
                    RunnerUpdateLaterControl(runnerID: runnerID, version: session.queuedRunnerUpdate?.targetVersion,
                                             machine: machine)
                        .padding(.top, 8)
                    RunnerUpdateNowControl(runnerID: runnerID, machine: machine)
                }
            }
            .padding(.horizontal, 32)
            .frame(maxWidth: 420)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("runner-updating-queued")
    }

    /// The parts as one text, each turn a link the page opens in place.
    private var description: AttributedString {
        var out = AttributedString()
        for part in RunnerUpdating.description(session, machine: machine, l10n: l10n) {
            switch part {
            case .text(let words):
                out += AttributedString(words)
            case .turn(let id, let title):
                var link = AttributedString(title)
                link.link = URL(string: Self.turnScheme + id)
                out += link
            }
        }
        return out
    }
}

/// The foot-row tag under the message the update holds (web `RunnerUpdatingTag`): `Queued · runner
/// updating`, the reason underlined because a press opens why. A session a full runner, run or batch
/// holds is drawn the same way with `QueuedCapacity`'s words (`Queued · runner full`, web
/// `CapacityHeldTag`, docs/mocks/queued-card-runner-full), and its popover ends in Run now where the
/// server offers it (`RunNowControl`, docs/mocks/queued-run-now ①).
/// Keep Free's hold has no tag: its card above the composer says it (`DiskLowCardView`).
struct RunnerUpdatingTagView: View {
    let foot: RunnerUpdatingFoot
    /// ` · Cancel` after the tag, under a message no runner has taken yet (`HeldCancel`): in the
    /// tint, the tag staying muted. Nil draws the tag alone.
    var onCancel: (() -> Void)? = nil
    @Environment(\.l10n) private var l10n
    @State private var open = false

    private var full: Bool { QueuedCapacity.holds(foot.session) }

    var body: some View {
        // The tag's words are muted one by one, not the row: a popover inherits the environment of the
        // view it hangs from, and a muted row greyed the popover's title and Run now's label with it.
        HStack(spacing: 4) {
            Group {
                Text(RunnerUpdating.queued(l10n))
                Text("·")
            }
            .font(.orbitMeta).foregroundStyle(.secondary)
            Button { open = true } label: {
                Text(full ? QueuedCapacity.tag(foot.session, l10n: l10n) : RunnerUpdating.tag(foot.session, l10n: l10n))
                    .underline(pattern: .dot)
                    .font(.orbitMeta).foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .popover(isPresented: $open) { pop }
            if let onCancel {
                Text("·").font(.orbitMeta).foregroundStyle(.secondary)
                Button { onCancel() } label: {
                    Text(l10n.t(OrbitL10n.Common.cancel)).font(.orbitMeta)
                }
                .buttonStyle(.plain).foregroundStyle(.tint)
                .contentShape(Rectangle())
                .accessibilityIdentifier("held-cancel")
            }
        }
        .accessibilityIdentifier("runner-updating-tag")
    }

    private var pop: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            VStack(alignment: .leading, spacing: 6) {
                Text(full ? QueuedCapacity.title(foot.session, l10n: l10n) : RunnerUpdating.title(foot.session, l10n: l10n))
                    .font(.headline)
                if full {
                    CapacityHeldPopBody(pop: QueuedCapacity.pop(foot.session, machine: foot.machine, l10n: l10n),
                                        waited: QueuedCapacity.waited(foot.session, now: context.date, l10n: l10n))
                    if let note = QueuedCapacity.runNowNote(foot.session, machine: foot.machine,
                                                            runnerActive: foot.runnerActive,
                                                            runnerLimit: foot.runnerLimit, l10n: l10n) {
                        RunNowControl(session: foot.session, note: note) { open = false }
                            .padding(.top, 6)
                    }
                } else {
                    Text(RunnerUpdating.messageText(foot.session, machine: foot.machine, l10n: l10n))
                        .font(.callout)
                    if let waited = RunnerUpdating.waited(foot.session, now: context.date, l10n: l10n) {
                        Text(l10n.t(OrbitL10n.Sessions.transcriptCapacityWaitedSentence, ["waited": .text(waited)])).font(.callout).foregroundStyle(.secondary)
                    }
                }
                if let runnerID = foot.runnerID, !full, !RunnerUpdating.stopping(foot.session) {
                    RunnerUpdateLaterControl(runnerID: runnerID,
                                             version: foot.session.queuedRunnerUpdate?.targetVersion,
                                             machine: foot.machine)
                        .padding(.top, 4)
                    RunnerUpdateNowControl(runnerID: runnerID, machine: foot.machine)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(idealWidth: 300, maxWidth: 320, alignment: .leading)
            .padding(14)
        }
        .presentationCompactAdaptation(.popover)
    }
}

/// Run now at the end of a full runner's, run's or batch's popover (docs/mocks/queued-run-now ①; web
/// `CapacityHeldTag`, Android's `RunNowAction`): the button at the trailing edge, and under it what
/// pressing does, or the server's sentence beside a disabled one. A press starts the held turn over the
/// limit, this turn only, and closes the popover; a refused one says why in an alert.
private struct RunNowControl: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let session: Session
    let note: String
    let done: () -> Void
    @State private var busy = false
    @State private var failure: String?

    private var pressable: Bool {
        session.runNowAvailable == true && (session.runNowRefusal ?? "").isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Spacer(minLength: 0)
                Button {
                    busy = true
                    Task {
                        failure = await app.runNow(session.id)
                        busy = false
                        if failure == nil { done() }
                    }
                } label: {
                    // The words stay to hold the width while the spinner covers them, so the button
                    // does not shrink and jump under the finger.
                    Text(l10n.t(OrbitL10n.Sessions.transcriptCapacityRunNow))
                        .opacity(busy ? 0 : 1)
                        .overlay { if busy { ProgressView().controlSize(.small).tint(.white) } }
                }
                .buttonStyle(RunNowButtonStyle(faded: !pressable))
                .disabled(busy || !pressable)
                .accessibilityIdentifier("run-now")
            }
            Text(note)
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("run-now-note")
        }
        .alert(l10n.t(OrbitL10n.Sessions.transcriptCapacityRunNowFailed), isPresented: Binding(
            get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) { failure = nil }
        } message: {
            Text(failure ?? "")
        }
    }
}

/// Run now's button as the board draws it (docs/mocks/queued-run-now ① and ③; web `Button variant=primary
/// size=small`): white words on the accent, and where the server refuses, the same button at 45% rather
/// than the system's grey disabled capsule, which nearly vanished against the popover.
private struct RunNowButtonStyle: ButtonStyle {
    let faded: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.medium))
            .foregroundStyle(.white)
            .padding(.horizontal, 14)
            .padding(.vertical, 6)
            .background(Color.accentColor, in: Capsule())
            .opacity(faded ? 0.45 : configuration.isPressed ? 0.75 : 1)
            .contentShape(Capsule())
    }
}

/// A full runner's, run's or batch's popover as the owner picked it (docs/mocks/runner-full-popover ④;
/// web `CapacityHeldTag`): the count, a meter of its slots — turns, slots background jobs hold (striped),
/// free, and any turn past the limit in the warning colour — with a legend where jobs hold any, then when
/// the message is sent and how long it has waited. The legend says the counts, so the meter is hidden
/// from VoiceOver. `note`, where given, takes the last line's place (the list header's chip says how
/// many sessions wait rather than when one message was sent).
struct CapacityHeldPopBody: View {
    let pop: QueuedCapacity.Pop
    let waited: String?
    var note: String? = nil
    @Environment(\.l10n) private var l10n

    private enum Kind { case turn, job, free, over }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(pop.headline).font(.callout.weight(.medium))
            if let meter = pop.meter {
                let used = meter.turns + meter.jobs
                HStack(spacing: 3) {
                    ForEach(0..<max(used, meter.limit), id: \.self) { i in
                        segment(i >= meter.limit ? .over : i < meter.turns ? .turn : i < used ? .job : .free)
                    }
                }
                .frame(height: 8)
                .accessibilityHidden(true)
            }
            if pop.legend.count == 2 {
                HStack(spacing: 14) {
                    HStack(spacing: 5) { segment(.turn).frame(width: 9, height: 9); Text(pop.legend[0]) }
                    HStack(spacing: 5) { segment(.job).frame(width: 9, height: 9); Text(pop.legend[1]) }
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            Text(note ?? (pop.when + (waited.map { " " + l10n.t(OrbitL10n.Sessions.transcriptCapacityWaitedSentence, ["waited": .text($0)]) } ?? "")))
                .font(.callout).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private func segment(_ kind: Kind) -> some View {
        let shape = RoundedRectangle(cornerRadius: 2)
        switch kind {
        case .turn: shape.fill(Color.accentColor)
        case .free: shape.fill(Color.secondary.opacity(0.18))
        case .over: shape.fill(Color.orange)
        case .job:
            Canvas { ctx, size in
                var x = -size.height
                while x < size.width {
                    var line = Path()
                    line.move(to: CGPoint(x: x, y: size.height))
                    line.addLine(to: CGPoint(x: x + size.height, y: 0))
                    ctx.stroke(line, with: .color(Color.accentColor.opacity(0.45)), lineWidth: 2)
                    x += 6
                }
            }
            .background(Color.accentColor.opacity(0.12))
            .clipShape(shape)
        }
    }
}

/// `Running` and an amber `over limit · 17/16` at the end of the meta row of the message whose turn its
/// owner started over the runner's limit, while it runs (docs/mocks/queued-run-now ②; web
/// `RunningOverLimitFoot`, Android's). The tag is a step smaller than `Running` and nearly flat, as on the
/// board; a press says who started it over whose limit.
struct RunningOverLimitTagView: View {
    let overflow: RunningOverLimit
    @Environment(\.l10n) private var l10n
    @State private var open = false
    #if os(iOS)
    @ScaledMetric(relativeTo: .caption2) private var tagSize: CGFloat = 10
    #else
    @ScaledMetric(relativeTo: .caption2) private var tagSize: CGFloat = 9
    #endif

    // The web's --warning, --warning-bg and --warning-border.
    private static let ink = Color(light: Color(red: 0xC2 / 255, green: 0x71 / 255, blue: 0x0C / 255),
                                   dark: Color(red: 0xE0 / 255, green: 0xA2 / 255, blue: 0x3B / 255))
    private static let fill = Color(light: Color(red: 1, green: 0xF4 / 255, blue: 0xE6 / 255),
                                    dark: Color(red: 0xFA / 255, green: 0x8C / 255, blue: 0x16 / 255).opacity(0.15))
    private static let edge = Color(light: Color(red: 1, green: 0xD5 / 255, blue: 0x91 / 255),
                                    dark: Color(red: 0xFA / 255, green: 0x8C / 255, blue: 0x16 / 255).opacity(0.38))

    var body: some View {
        HStack(spacing: 6) {
            Text(l10n.t(OrbitL10n.Sessions.displayRunning)).font(.orbitMeta).foregroundStyle(.secondary)
            Button { open = true } label: {
                Text(QueuedCapacity.overLimitTag(overflow, l10n: l10n))
                    .font(.orbitTag(tagSize))
                    .foregroundStyle(Self.ink)
                    .padding(.horizontal, 6).padding(.vertical, 1)
                    .background(Self.fill, in: RoundedRectangle(cornerRadius: 5))
                    .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Self.edge, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .help(QueuedCapacity.overLimitHint(overflow, l10n: l10n))
            .popover(isPresented: $open) {
                Text(QueuedCapacity.overLimitHint(overflow, l10n: l10n)).font(.callout)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(12)
                    .presentationCompactAdaptation(.popover)
            }
            .accessibilityIdentifier("over-limit")
        }
        .accessibilityIdentifier("over-limit-foot")
    }
}

/// A session Keep Free holds (`QueuedDiskLow`), as web draws it under a transcript (`.chat-disk-low`): a
/// warning row — the icon, the reason left-aligned, and Start anyway at its end, which starts the session
/// below the floor regardless. A refused press says why in an alert; the row goes once the lists say the
/// hold has lifted.
struct DiskLowCardView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let sessionID: String
    @State private var busy = false
    @State private var failure: String?

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundStyle(.orange)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(QueuedDiskLow.title(l10n)).font(.subheadline.weight(.semibold))
                Text(QueuedDiskLow.wait(l10n)).font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                busy = true
                Task {
                    failure = await app.startAnyway(sessionID)
                    busy = false
                }
            } label: {
                if busy { ProgressView().controlSize(.small) } else { Text(QueuedDiskLow.startAnyway(l10n)) }
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .disabled(busy)
            .accessibilityIdentifier("start-anyway")
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 14)
        .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.orange.opacity(0.35)))
        .accessibilityIdentifier("disk-low-card")
        .alert(QueuedDiskLow.startAnywayFailed(l10n), isPresented: Binding(
            get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) { failure = nil }
        } message: {
            Text(failure ?? "")
        }
    }
}

/// A session its Cloud Runner's memory holds (`QueuedMemoryLow`): the wait card above the composer in
/// the Keep Free card's amber warning look.
struct MemoryLowCardView: View {
    @Environment(\.l10n) private var l10n
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundStyle(.orange)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(QueuedMemoryLow.title(l10n)).font(.subheadline.weight(.semibold))
                Text(QueuedMemoryLow.wait(l10n)).font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 14)
        .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.orange.opacity(0.35)))
        .accessibilityIdentifier("memory-low-card")
    }
}

/// A queued session its paused account holds (web `AccountPausedCard`): what happened, in the Keep Free card's
/// warning look, with Switch to <account> for each account that can take it, Resume, or — where neither is on
/// offer — the runner's accounts.
struct AccountPausedCardView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app
    let console: ConsoleModel
    @State private var resuming = false

    var body: some View {
        let choices = console.accountPausedChoices
        Group {
            #if os(iOS)
            // An account's label is often an email: beside the text on a phone it wraps mid-address and crushes both.
            VStack(alignment: .leading, spacing: 10) {
                message(account: choices.account)
                ApprovalActions { actions(choices) }
                    .font(.subheadline)     // an email-long label keeps to one line
            }
            #else
            HStack(spacing: 12) {
                message(account: choices.account)
                VStack(alignment: .trailing, spacing: 6) { actions(choices) }
                    .controlSize(.small)
            }
            #endif
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 14)
        .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.orange.opacity(0.35)))
        .accessibilityIdentifier("account-paused-card")
    }

    private func message(account: String?) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundStyle(.orange)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(QueuedAccountPaused.title(l10n)).font(.subheadline.weight(.semibold))
                Text(QueuedAccountPaused.text(account: account, l10n: l10n)).font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder
    private func actions(_ choices: (account: String?, others: [(id: String, label: String)], canSwitch: Bool, canResume: Bool)) -> some View {
        let switches = choices.canSwitch ? choices.others : []
        ForEach(switches, id: \.id) { other in
            Button {
                Task { await console.switchAccount(other.id) }
            } label: {
                Text(QueuedAccountPaused.switchLabel(other.label, l10n: l10n)).approvalActionLabel()
            }
            .buttonStyle(.borderedProminent)
            .disabled(console.switchingAccountID != nil || resuming)
        }
        if choices.canResume {
            Button {
                resuming = true
                Task {
                    await console.resumePausedAccount()
                    resuming = false
                }
            } label: {
                Group {
                    if resuming { ProgressView().controlSize(.small) } else { Text(QueuedAccountPaused.resume(l10n)) }
                }
                .approvalActionLabel()
            }
            .buttonStyle(.bordered)
            .disabled(console.switchingAccountID != nil || resuming)
        }
        if switches.isEmpty && !choices.canResume, let runnerID = console.runnerID {
            Button { app.route(to: .runner(runnerID)) } label: {
                Text(QueuedAccountPaused.settings(l10n)).approvalActionLabel()
            }
            .buttonStyle(.bordered)
        }
    }
}

/// The waiting card of a session held by its GitHub workspace's clone (web `CloneWaitNotice`, board
/// docs/mocks/clone-progress-wait-card ②): what is cloning and where, then the stage and git's percentage over a bar,
/// under both lines. Before git has said a percentage a segment slides along the bar. `compact` is the one under a
/// transcript; the full-height one stands alone on an empty conversation.
struct CloneWaitCardView: View {
    @Environment(\.l10n) private var l10n
    let card: QueuedClone.Card
    let machine: String?
    var compact = false

    var body: some View {
        VStack(spacing: compact ? 4 : 10) {
            Text(card.title(l10n)).font(compact ? .subheadline.weight(.semibold) : .headline)
                .multilineTextAlignment(.center)
            Text(QueuedClone.sentence(machine: machine, l10n: l10n))
                .font(compact ? .footnote : .callout)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            VStack(spacing: 6) {
                HStack {
                    Text(card.stage(l10n))
                    Spacer(minLength: 8)
                    if let progress = card.progress { Text(verbatim: "\(progress)%").monospacedDigit() }
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
                CloneBar(progress: card.progress)
                    .accessibilityElement()
                    .accessibilityLabel(card.title(l10n))
                    .accessibilityValue(card.progress.map { "\($0)%" } ?? card.stage(l10n))
            }
            .frame(maxWidth: 280)
            .padding(.top, compact ? 4 : 2)
        }
        .padding(.horizontal, compact ? 16 : 32)
        .padding(.vertical, compact ? 10 : 0)
        .frame(maxWidth: compact ? .infinity : 420)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(compact ? "clone-wait-compact" : "clone-wait")
    }
}

/// The clone's bar: filled to git's percentage, or, before there is one, a segment sliding across (still when Reduce
/// Motion is on). Web `.chat-clone-bar-moving`.
private struct CloneBar: View {
    let progress: Int?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var sliding = false

    var body: some View {
        GeometryReader { geo in
            let width = geo.size.width
            ZStack(alignment: .leading) {
                Capsule().fill(.quaternary)
                if let progress {
                    Capsule().fill(Color.accentColor).frame(width: width * CGFloat(progress) / 100)
                        .animation(.easeOut(duration: 0.3), value: progress)
                } else {
                    Capsule().fill(Color.accentColor).frame(width: width * 0.3)
                        .offset(x: reduceMotion ? width * 0.35 : (sliding ? width : -width * 0.3))
                }
            }
            .clipShape(Capsule())
        }
        .frame(height: 6)
        .onAppear { startSliding() }
        .onChange(of: progress == nil) { _, _ in startSliding() }
    }

    private func startSliding() {
        guard progress == nil, !reduceMotion else { return }
        sliding = false
        withAnimation(.easeInOut(duration: 1.4).repeatForever(autoreverses: false)) { sliding = true }
    }
}
