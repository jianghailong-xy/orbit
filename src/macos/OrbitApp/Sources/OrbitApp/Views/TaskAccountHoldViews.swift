import SwiftUI
import OrbitKit

/// A held task on a list or project row (contract §3; web `TaskAccountHoldLine`): ONE quiet line under the
/// title, never a chip that takes the title's room. `Held · <provider's words> · Next try <time>` truncates;
/// an account hold's Open account stays pressable at its end, and the whole sentence is the line's accessible name.
struct TaskAccountHoldLine: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let hold: TaskAccountHold
    var workspaceID: String? = nil

    /// The task's workspace, whose machine Connect your own signs in on.
    func workspace(_ id: String?) -> Self {
        var copy = self
        copy.workspaceID = id
        return copy
    }

    var body: some View {
        HStack(spacing: 4) {
            Text(TaskAccountHoldCopy.line(hold, l10n: l10n))
                .lineLimit(1)
                .truncationMode(.tail)
                .foregroundStyle(.secondary)
            if hold.offersAccount {
                Button(TaskAccountHoldCopy.Words(l10n).openAccount) { app.openAccounts() }
                    .buttonStyle(.borderless)
                    .foregroundStyle(Color.accentColor)
                    .fixedSize()
            }
            if hold.connectsModel {
                ConnectHeldModelButton(workspaceID: workspaceID)
                    .fixedSize()
            }
        }
        .font(.orbitRowNote)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(TaskAccountHoldCopy.accessibilityLine(hold, l10n: l10n))
        .accessibilityIdentifier("task-account-hold-line")
        .help(TaskAccountHoldCopy.accessibilityLine(hold, l10n: l10n))
    }
}

/// The fuller hold on the task view (web `TaskAccountHoldNote`): Held, the server's sentence, for an account
/// hold Open account, and for a pinned task held with relaxation off, Run elsewhere (Model routing on the web).
struct TaskAccountHoldNote: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    let hold: TaskAccountHold
    var workspaceID: String? = nil

    func workspace(_ id: String?) -> Self {
        var copy = self
        copy.workspaceID = id
        return copy
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(TaskAccountHoldCopy.Words(l10n).held)
                    .font(.orbitMeta.weight(.semibold))
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .foregroundStyle(Color.orange)
                    .background(Color.orange.opacity(0.13), in: Capsule())
                Text(hold.reason)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if hold.offersAccount {
                HStack(spacing: 14) {
                    Button(TaskAccountHoldCopy.Words(l10n).openAccount) { app.openAccounts() }
                    if hold.setting != nil {
                        Button(TaskAccountHoldCopy.Words(l10n).runElsewhere) {
                            if let place = TaskAccountHoldCopy.relaxSettingPlace {
                                app.openSettings(at: place)
                            } else {
                                app.openModelRouting()
                            }
                        }
                    }
                }
                .buttonStyle(.borderless)
                .font(.orbitLabel)
            }
            if hold.connectsModel {
                ConnectHeldModelButton(workspaceID: workspaceID)
                    .font(.orbitLabel)
            }
        }
        .accessibilityIdentifier("task-account-hold")
    }
}

/// A held task's Connect your own: the stop card's words and ways to a model (`ConnectOwnModel`), in a sheet, on
/// the task's machine. With no machine to sign in on, the web page an API key is added on.
private struct ConnectHeldModelButton: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL
    let workspaceID: String?
    @State private var connecting = false

    private var machine: Runner? {
        TaskAccountHoldCopy.connectMachine(workspaceID: workspaceID, workspaces: app.agents?.items ?? [],
                                           runners: app.agents?.runnerRows ?? [])
    }

    private var keyPage: URL? { app.baseURL?.appendingPathComponent("settings/providers/new") }

    var body: some View {
        Button(TaskAccountHoldCopy.Words(l10n).connectModel) {
            if machine != nil {
                connecting = true
            } else if let keyPage {
                openURL(keyPage)
            }
        }
        .buttonStyle(.borderless)
        .foregroundStyle(Color.accentColor)
        .accessibilityIdentifier("task-hold-connect-model")
        .sheet(isPresented: $connecting) {
            if let machine, let keyPage {
                VStack(alignment: .leading, spacing: 8) {
                    ConnectOwnModel(runnerID: machine.id, engines: machine.engines, keyPage: keyPage,
                                    back: l10n.t(OrbitL10n.Common.close), onBack: { connecting = false },
                                    onSignedIn: { _ in connecting = false })
                }
                .padding(16)
                .frame(minWidth: 320, idealWidth: 420, maxWidth: .infinity, alignment: .leading)
                .presentationDetents([.medium, .large])
                .environment(app)
                .environment(\.l10n, l10n)
            }
        }
    }
}

/// A pinned run that went elsewhere: which pin, where it ran and why, in the server's sentence, under the run's row.
struct RelaxedRunNote: View {
    let sentence: String

    var body: some View {
        Text(sentence)
            .font(.orbitMeta)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("relaxed-run")
    }
}
