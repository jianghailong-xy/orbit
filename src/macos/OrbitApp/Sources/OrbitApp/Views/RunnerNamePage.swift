import SwiftUI
import OrbitKit

// A runner's name, one push from About This Runner › Name (ios-detail.png ⑥) — a page of its own, as a
// device's name is in Settings, in place of the text field and Rename button the record used to
// carry. What is typed is saved on Return and on the way back; left empty, the runner goes back to
// its machine's own name (the web's Rename dialog, in its words).

/// The name page for the runner `runnerID` — the frame `NavNode.runnerName` names.
struct RunnerNamePage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let runnerID: String

    var body: some View {
        if let runners = model.runners, let runner = runners.runner(runnerID) {
            RunnerNameForm(runners: runners, runner: runner)
        } else {
            ContentUnavailableView(RunnerPageCopy.aboutName(l10n), systemImage: "desktopcomputer",
                                   description: Text(l10n.t(OrbitL10n.Sessions.composerRunnerGone)))
        }
    }
}

private struct RunnerNameForm: View {
    @Environment(\.l10n) private var l10n
    let runners: RunnersModel
    let runner: Runner
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    @State private var name = ""
    @State private var seeded = false
    /// Saved once, whether by Return or by leaving.
    @State private var saved = false
    @FocusState private var focused: Bool

    var body: some View {
        TeamForm {
            Section {
                TextField(RunnerPageFormat.defaultName(runner, l10n: l10n), text: $name)
                    .focused($focused)
                    .autocorrectionDisabled()
                    .submitLabel(.done)
                    .onSubmit {
                        save()
                        #if os(macOS)
                        if !model.settingsPresented, model.nav.path.last == .runnerName(runnerID: runner.id) {
                            model.nav.pop()
                        } else {
                            dismiss()
                        }
                        #else
                        dismiss()
                        #endif
                    }
            } footer: {
                Text(l10n.t(OrbitL10n.Projects.machineRenameHint, ["machine": .text(RunnerPageFormat.defaultName(runner, l10n: l10n))]))
            }
        }
        .formStyle(.grouped)
        .orbitRevealSurface()   // macOS: reveal the unified `orbitSurface` behind the grouped form
        .navigationTitle(RunnerPageCopy.aboutName(l10n))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .onAppear {
            guard !seeded else { return }
            seeded = true
            name = RunnerPageFormat.displayName(runner, l10n: l10n)
            focused = true
        }
        .onDisappear(perform: save)
    }

    /// Only a name that changed is sent; an empty one clears the alias.
    private func save() {
        let typed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard seeded, !saved, typed != RunnerPageFormat.displayName(runner, l10n: l10n) else { return }
        saved = true
        let id = runner.id
        let fallback = RunnerPageFormat.defaultName(runner, l10n: l10n)
        Task {
            await runners.rename(id, typed)
            #if os(macOS)
            if let control = model.runnerControl, control.matchesLocalRunner(id) {
                control.syncLocalConfigName(typed.isEmpty ? fallback : typed)
            }
            #endif
        }
    }
}
