import SwiftUI
import OrbitKit

struct SessionSandboxesBand: View {
    let sessionID: String
    let api: APIClient
    let paused: Bool
    @State private var rows: [SessionSandbox] = []
    @State private var now = Date()
    @State private var refresh = 0
    @State private var disabled = false
    @State private var errorMessage: String?

    var body: some View {
        VStack(spacing: 0) {
            SandboxListCard(rows: rows, now: now, paused: paused) { row, action in
                do {
                    switch action {
                    case .stop: try await api.stopSandbox(row.id)
                    case .delete: try await api.deleteSandbox(row.id)
                    }
                    refresh += 1
                } catch { errorMessage = error.localizedDescription }
            }
        }
        .task(id: refresh) {
            while !Task.isCancelled && !disabled {
                do {
                    let answer = try await api.sessionSandboxes(sessionID)
                    guard !Task.isCancelled else { return }
                    rows = answer ?? []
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

enum SandboxAction: String { case stop = "Stop", delete = "Delete" }

struct SandboxListCard: View {
    let rows: [SessionSandbox]
    let now: Date
    let paused: Bool
    var action: (SessionSandbox, SandboxAction) async -> Void
    @State var open = false
    @State private var turn = 0
    @State private var question: Question?

    private struct Question: Identifiable {
        let row: SessionSandbox
        let action: SandboxAction
        var id: String { row.id + action.rawValue }
    }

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
            .alert(item: $question) { q in
                Alert(title: Text(q.action == .stop ? "Stop this sandbox?" : q.row.deleteTitle),
                      message: Text(q.action == .stop ? "Its processes end. Its disk is kept for 30 days, and it can be woken with everything as it was." : q.row.deleteDescription),
                      primaryButton: .destructive(Text(q.action.rawValue)) { Task { await action(q.row, q.action) } },
                      secondaryButton: .cancel())
            }
        }
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(rows) { row in
                Divider()
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(row.purposeLine ?? row.imageLine).font(.orbitLabel.weight(.semibold))
                        Spacer(minLength: 0)
                        if let detail = row.deletionDetail {
                            Text(row.stateLine(now: now)).foregroundStyle(Color.secondary).help(detail)
                        } else {
                            Text(row.stateLine(now: now)).foregroundStyle(Color.secondary)
                        }
                        if row.state == "RUNNING" { actionButton(row, .stop) }
                        if !row.deleted { actionButton(row, .delete) }
                    }
                    Text([row.purposeLine == nil ? nil : row.imageLine, row.diskLine, row.timeLine(now: now)]
                        .compactMap { $0 }.joined(separator: " · ")).foregroundStyle(.secondary)
                }
                .foregroundStyle(row.deleted ? Color.secondary : Color.primary)
                .font(.orbitMeta).padding(.horizontal, 10).padding(.vertical, 5)
            }
        }
    }

    private func actionButton(_ row: SessionSandbox, _ action: SandboxAction) -> some View {
        Button(action.rawValue) { question = Question(row: row, action: action) }
            .buttonStyle(.borderless).foregroundStyle(.tint).fixedSize()
    }
}
