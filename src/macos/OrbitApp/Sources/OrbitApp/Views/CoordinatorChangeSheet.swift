import SwiftUI
import OrbitKit

/// Change workspace (docs/mocks/coordinator-move-workspace/04-change; web `CoordinatorChangeDialog`):
/// where a project is coordinated from. With a coordinator conversation that exists and is not in
/// Trash, the rows are the server's `move-targets` — each other workspace saying whether the
/// conversation comes along or a new one opens there, or greyed with why not; with none, the owner's
/// workspaces in the sidebar's order, each taking a new one. The current workspace leads, marked
/// Current. A tap hands the row (and the targets it was read from) to the project page, which asks
/// before anything happens.
struct CoordinatorChangeSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    let projectTitle: String
    /// The conversation that can come along; nil when it is in Trash or was never opened.
    let sessionID: String?
    let currentWorkspaceID: String?
    let currentWorkspaceName: String?
    let onPick: (CoordinatorChangeRow, SessionMoveTargets?) -> Void

    @State private var targets: SessionMoveTargets?
    @State private var targetsFailure: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(CoordinatorChangeLogic.listRows(rows, failure: targetsFailure, l10n: l10n)) { item in
                        switch item {
                        case .pick(let row):
                            Button { onPick(row, targets) } label: { label(row) }
                                .buttonStyle(.plain)
                                .disabled(row.way == nil)
                        case .note(let text):
                            Text(text).foregroundStyle(.secondary)
                        }
                    }
                } header: {
                    Text(words.sub(projectTitle, from: currentWorkspaceName))
                } footer: {
                    Text(words.foot)
                }
            }
            .navigationTitle(words.title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(words.cancel) { dismiss() }
                }
            }
        }
        .task { await loadTargets() }
        #if os(iOS)
        .presentationDetents([.medium, .large])
        #else
        .frame(minWidth: 420, minHeight: 360)
        #endif
    }

    private var words: CoordinatorChangeCopy.Words { CoordinatorChangeCopy.Words(l10n) }

    /// Nil while the server's targets are being read (or couldn't be).
    private var rows: [CoordinatorChangeRow]? {
        let agents = app.agents
        guard sessionID != nil else {
            return CoordinatorChangeLogic.rows(
                agents?.orderedItems ?? [], currentWorkspaceID: currentWorkspaceID,
                runnerName: { agents?.runnerNames[$0] },
                runnerOnline: { agents?.runnerOnline[$0] },
                providerName: providerName, l10n: l10n)
        }
        guard let targets, let currentWorkspaceID else { return nil }
        return CoordinatorChangeLogic.rows(
            targets, currentID: currentWorkspaceID, currentName: currentWorkspaceName ?? "",
            currentProvider: agents?.agent(currentWorkspaceID)?.defaultProvider ?? "claude",
            providerName: providerName)
    }

    private func providerName(_ slug: String) -> String {
        ProviderEngines.isEngine(slug) ? ProviderEngines.cliName(slug)
            : AgentDefaults.providerName(slug, configured: app.agents?.configuredProviders)
    }

    private func loadTargets() async {
        guard let sessionID else { return }
        do {
            targets = try await app.sessionMoveTargets(sessionID)
        } catch {
            targetsFailure = SessionMoveCopy.targetsFailed(error, l10n: l10n)
        }
    }

    private func label(_ row: CoordinatorChangeRow) -> some View {
        let managed = managedRunner(row)
        return HStack(spacing: 12) {
            ProviderMark(provider: row.provider, size: 30)
                .opacity(row.way == nil ? 0.45 : 1)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(row.name)
                    .foregroundStyle(row.way == nil ? .secondary : .primary)
                    .lineLimit(1)
                if !row.subtitle(l10n).isEmpty {
                    Text(row.subtitle(l10n))
                        .font(.orbitListSubtitle)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: 8)
            if row.isCurrent {
                Text(words.current).foregroundStyle(.secondary)
            }
            if let managed, row.runnerOffline {
                // The managed runner's shared state, never "Runner offline": asleep is Asleep, and
                // a message wakes it (D4).
                Text(managed.label).font(.orbitLabel).foregroundStyle(managed.ink)
            } else if row.runnerOffline {
                Text(words.runnerOffline).font(.orbitLabel).foregroundStyle(.secondary)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    /// The account's managed runner, when this row's workspace runs on it.
    private func managedRunner(_ row: CoordinatorChangeRow) -> ManagedRunnerRow? {
        guard let workspace = app.agents?.items.first(where: { $0.id == row.workspaceId }),
              let runnerID = workspace.runnerId else { return nil }
        return ManagedRunnerLogic.row(runnerID: runnerID, status: app.managedRunner?.status(for: runnerID), l10n: l10n)
    }
}
