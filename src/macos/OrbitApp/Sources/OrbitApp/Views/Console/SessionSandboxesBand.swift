import SwiftUI
import OrbitKit

/// One press of a notice's `Open in Sandboxes ›` (`ConsoleModel.revealSandbox`).
struct SandboxReveal: Equatable {
    let id: String
    let token = UUID()
}

struct SessionSandboxesBand: View {
    let sessionID: String
    let api: APIClient
    let paused: Bool
    var reveal: SandboxReveal? = nil
    var onRows: (([SessionSandbox]) -> Void)? = nil
    @State private var rows: [SessionSandbox] = []
    @State private var now = Date()
    @State private var refresh = 0
    @State private var disabled = false
    @State private var errorMessage: String?

    var body: some View {
        VStack(spacing: 0) {
            SandboxListCard(rows: rows, now: now, paused: paused, stop: { row in
                do {
                    try await api.stopSandbox(row.id)
                    refresh += 1
                } catch { errorMessage = error.localizedDescription }
            }, reveal: reveal)
        }
        .task(id: refresh) {
            while !Task.isCancelled && !disabled {
                do {
                    let answer = try await api.sessionSandboxes(sessionID)
                    guard !Task.isCancelled else { return }
                    rows = answer ?? []
                    onRows?(rows)
                    if answer == nil { disabled = true; return }
                } catch {
                    if Task.isCancelled { return }
                }
                now = Date()
                try? await Task.sleep(for: .seconds(rows.contains(where: \.transitioning) ? 3 : 30))
            }
        }
        .alert("Sandbox action failed", isPresented: Binding(get: { errorMessage != nil },
                                                           set: { if !$0 { errorMessage = nil } })) {
            Button("OK") { errorMessage = nil }
        } message: { Text(errorMessage ?? "") }
    }
}

struct SandboxListCard: View {
    let rows: [SessionSandbox]
    let now: Date
    let paused: Bool
    var stop: (SessionSandbox) async -> Void
    @State var open = false
    @State private var turn = 0
    /// The running sandbox whose Stop asks first; set from outside only by the shots, to draw the question.
    @State var question: SessionSandbox? = nil
    /// A notice's `Open in Sandboxes ›`: the card opens and marks that row for a moment.
    var reveal: SandboxReveal? = nil
    @State private var marked: String?

    var body: some View {
        if let folded = SessionSandbox.fold(rows) {
            VStack(spacing: 0) {
                if open {
                    Button { open = false } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "server.rack")
                            Text("Sandboxes").font(.orbitLabel.weight(.semibold))
                            if let count = folded.countLine { Text(count).foregroundStyle(.secondary) }
                            Spacer()
                            Image(systemName: "chevron.down")
                        }
                        .font(.orbitMeta).padding(.horizontal, 10).frame(minHeight: 30)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityLabel("Hide sandboxes")
                    ViewThatFits(in: .vertical) {
                        list.fixedSize(horizontal: false, vertical: true)
                        ScrollView { list }.frame(maxHeight: 320)
                    }
                    .frame(maxHeight: 320, alignment: .top)
                    .fixedSize(horizontal: false, vertical: true)
                } else {
                    FoldedBandRowHeader(row: folded, icon: "server.rack", paused: paused, showSettledMark: false,
                                        open: $open, turn: $turn)
                }
            }
            .composerBandCard().padding(.bottom, .composerBandGap)
            .onChange(of: reveal) { _, asked in
                guard let asked else { return }
                withAnimation(.easeOut(duration: 0.15)) { open = true; marked = asked.id }
                Task { @MainActor in
                    try? await Task.sleep(for: .seconds(2))
                    if marked == asked.id { withAnimation(.easeOut(duration: 0.4)) { marked = nil } }
                }
            }
            .alert(item: $question) { row in
                Alert(title: Text("Stop this sandbox?"),
                      message: Text(row.stopMessage),
                      primaryButton: .destructive(Text("Stop")) { Task { await stop(row) } },
                      secondaryButton: .cancel())
            }
        }
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(rows) { row in
                Divider()
                let below = Self.stateBelow(row)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        SandboxOSIcon(kind: row.kind, size: 14)
                            .foregroundStyle(Color.secondary)
                            .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
                        Text(row.purposeLine ?? row.machineLabel).font(.orbitLabel.weight(.semibold))
                        Spacer(minLength: 0)
                        if below {
                            EmptyView()
                        } else if let detail = row.deletionDetail {
                            Text(row.stateLine(now: now)).foregroundStyle(Color.secondary).layoutPriority(1).help(detail)
                        } else {
                            Text(row.stateLine(now: now)).foregroundStyle(Color.secondary).layoutPriority(1)
                        }
                        if row.state == "RUNNING" { stopButton(row).layoutPriority(1) }
                        if row.state == "QUEUED" { stopWaitingButton(row).layoutPriority(1) }
                    }
                    facts(row, below: below).foregroundStyle(.secondary)
                }
                .foregroundStyle(row.deleted ? Color.secondary : Color.primary)
                .font(.orbitMeta).padding(.horizontal, 10).padding(.vertical, 5)
                .background(marked == row.id ? Color.secondary.opacity(0.12) : Color.clear)
            }
        }
    }

    /// Its system and image (a row with no purpose is headed by them), its disk, and the time left or how long it is kept.
    private func facts(_ row: SessionSandbox, below: Bool) -> Text {
        let said = [row.diskLine, row.timeLine(now: now), below ? row.stateLine(now: now) : nil]
            .compactMap { $0 }.joined(separator: " · ")
        guard row.purposeLine != nil else { return Text(said) }
        // With nothing after it, the machine stands alone, without its separator.
        guard !said.isEmpty else { return Text(row.machineLabel) }
        return sandboxMachineLead(kind: row.kind, detail: row.machineDetail, strong: row.deleted ? .secondary : .primary) + Text(said)
    }

    /// A discarded Windows sandbox or Android device reads "Stopped: <reason> · Files deleted 45m ago": too long to
    /// share a phone's line with the title, which it squeezed into a narrow column. On iOS it follows the machine on
    /// the second line instead (owner, W10 board Q4); the Mac has the room and keeps it beside the title.
    static func stateBelow(_ row: SessionSandbox) -> Bool {
        #if os(iOS)
        row.deleted && row.isEphemeral
        #else
        false
        #endif
    }

    private func stopButton(_ row: SessionSandbox) -> some View {
        Button("Stop") { question = row }
            .buttonStyle(.borderless).foregroundStyle(.tint).fixedSize()
    }

    /// A queued sandbox's Stop (§16.8): the same stop, with nothing running to ask about.
    private func stopWaitingButton(_ row: SessionSandbox) -> some View {
        Button("Stop waiting") { Task { await stop(row) } }
            .buttonStyle(.borderless).foregroundStyle(.tint).fixedSize()
    }
}
