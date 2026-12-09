import SwiftUI
import OrbitKit

/// Content of the runner-manager `Window` (opened from the menu-bar tray). Binds to the app's
/// shared `RunnerControl`; before sign-in there's no instance, so it prompts to sign in.
struct RunnerManagerWindow: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let control = model.runnerControl {
            RunnerControlPane(control: control, accountEmail: model.user?.email)
        } else {
            ContentUnavailableView("Sign in to manage the runner",
                                   systemImage: "desktopcomputer")
                .frame(minWidth: 540, minHeight: 480)
        }
    }
}

/// The local-runner pane: detect → status + Start/Stop/Restart/Unregister + live log, or one-click
/// Start Runner with this Mac's default name (pausing only when that name already exists on the
/// account). Shown in the runner-manager window, opened from the menu-bar tray; drives the shared
/// `RunnerControl` so its state stays in sync with the tray.
struct RunnerControlPane: View {
    let control: RunnerControl
    let accountEmail: String?

    @State private var enrollName: String
    @State private var editingName = false
    @State private var customConflictName = ""
    @State private var editingConflictName = false
    @State private var confirmingUnregister = false
    @Environment(\.dismiss) private var dismiss

    init(control: RunnerControl, accountEmail: String? = nil) {
        self.control = control
        self.accountEmail = accountEmail
        _enrollName = State(initialValue: control.defaultRunnerName)
    }

    var body: some View {
        NavigationStack {
            Group {
                if control.hasLocalRunner {
                    detected(control)
                } else if let conflict = control.nameConflict {
                    nameConflictView(control, conflict: conflict)
                } else {
                    notDetected(control)
                }
            }
            .navigationTitle("Local runner")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .frame(minWidth: 540, minHeight: 480)
        .task { await control.refresh() }
        .onChange(of: control.nameConflict) { _, conflict in
            if let conflict {
                customConflictName = conflict.suggestedName
                editingConflictName = false
            }
        }
        .orbitConfirmation(
            "Unregister “\(control.config?.name ?? "this runner")”?",
            isPresented: $confirmingUnregister
        ) {
            Button("Unregister", role: .destructive) { Task { await control.unregister() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Stops the background service, removes ~/.orbit/config.json, and removes this runner from your Orbit account.")
        }
    }

    @ViewBuilder
    private func detected(_ c: RunnerControl) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 10) {
                    Circle().fill(c.status.running ? .green : .secondary).frame(width: 10, height: 10)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(c.config?.name ?? "runner").font(.headline)
                        Text(c.config?.serverUrl ?? "").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Text(LocalRunnerStatus.line(hasConfig: c.hasLocalRunner, installed: c.serviceInstalled, status: c.status))
                        .font(.callout).foregroundStyle(.secondary)
                }

                if let r = c.serverRunner {
                    HStack(spacing: 16) {
                        Label(r.online == true ? "Online" : "Offline",
                              systemImage: "dot.radiowaves.left.and.right")
                        if let v = r.version { Text("v\(v)").foregroundStyle(.secondary) }
                        if let mc = r.maxConcurrent { Text("\(mc) slots").foregroundStyle(.secondary) }
                        if c.config?.autoInstallEngines == true {
                            Text("Auto-install engines: On").foregroundStyle(.secondary)
                        }
                    }
                    .font(.caption)
                }

                if !c.matchesCurrentServer {
                    warningBanner(
                        title: "Configured for a different Orbit server",
                        detail: "This Mac's runner points at \(c.config?.serverUrl ?? "another server"), not \(c.serverURLString). Unregister it first to connect it here."
                    )
                } else if c.serverRunnerMissing {
                    warningBanner(
                        title: "Runner removed from your account",
                        detail: "Your Orbit server no longer has a record for this runner. Unregister to start fresh."
                    )
                }

                if c.installing {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(c.enrollStage ?? "Downloading and installing the runner…")
                    }
                    .font(.callout).foregroundStyle(.secondary)
                } else if let failure = c.installError {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                        Text(failure).textSelection(.enabled)
                        Spacer(minLength: 8)
                        Button("Try Again") { Task { await c.installService() } }
                    }
                    .font(.callout)
                }

                HStack {
                    Button { Task { await c.start() } } label: { Label("Start", systemImage: "play.fill") }
                        .disabled(c.status.running || c.installing || c.unregistering)
                    Button { Task { await c.stop() } } label: { Label("Stop", systemImage: "stop.fill") }
                        .disabled(!c.status.running || c.unregistering)
                    Button { Task { await c.restart() } } label: { Label("Restart", systemImage: "arrow.clockwise") }
                        .disabled(!c.serviceInstalled || c.unregistering)
                    Spacer()
                    Button { Task { await c.refresh() } } label: { Image(systemName: "arrow.clockwise.circle") }
                        .help("Refresh")
                        .disabled(c.unregistering)
                    Button("Unregister…", role: .destructive) { confirmingUnregister = true }
                        .disabled(c.installing || c.unregistering)
                }

                Divider()
                Text("Log").font(.headline)
                ScrollView {
                    Text(c.logLines.isEmpty ? "(no log yet)" : c.logLines.joined(separator: "\n"))
                        .font(.caption.monospaced())
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(6)
                }
                .frame(maxHeight: 220)
                .background(.gray.opacity(0.06), in: RoundedRectangle(cornerRadius: 6))

                if let m = c.message { Text(m).font(.caption).foregroundStyle(.secondary) }
            }
            .padding()
        }
    }

    @ViewBuilder
    private func notDetected(_ c: RunnerControl) -> some View {
        let trimmedName = enrollName.trimmingCharacters(in: .whitespacesAndNewlines)
        VStack(spacing: 14) {
            Image(systemName: "desktopcomputer").font(.orbitHeroGlyph).foregroundStyle(.secondary)
            Text("Start runner on this Mac").font(.headline)
            Text("Runs agents for your workspaces using the coding CLIs signed in here. Downloads the "
                 + "verified runner from your Orbit server and starts it as a background service.")
                .font(.callout).foregroundStyle(.secondary)
                .multilineTextAlignment(.center).frame(maxWidth: 420)

            VStack(spacing: 8) {
                HStack(spacing: 8) {
                    Text("Runner name").foregroundStyle(.secondary)
                    Spacer(minLength: 12)
                    if editingName {
                        TextField("Runner name", text: $enrollName)
                            .textFieldStyle(.roundedBorder)
                            .frame(width: 210)
                            .disabled(c.isStarting)
                        Button("OK") { editingName = false }
                            .buttonStyle(.borderless)
                            .disabled(trimmedName.isEmpty)
                    } else {
                        Text(trimmedName.isEmpty ? c.defaultRunnerName : trimmedName)
                            .fontWeight(.medium)
                            .lineLimit(1)
                        Button("Rename") { editingName = true }
                            .buttonStyle(.borderless)
                            .disabled(c.isStarting)
                    }
                }
                metadataRow("Server", value: c.serverURLString, monospaced: true)
                if let accountEmail, !accountEmail.isEmpty {
                    metadataRow("Account", value: accountEmail)
                }
                metadataRow("Machine", value: "\(c.hostName) · \(c.processorCount) cores", monospaced: true)
            }
            .font(.caption)
            .padding(12)
            .frame(maxWidth: 420)
            .background(.gray.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))

            Button {
                let target = trimmedName.isEmpty ? c.defaultRunnerName : trimmedName
                Task { await c.enroll(name: target) }
            } label: {
                HStack(spacing: 6) {
                    if c.isStarting {
                        ProgressView().controlSize(.small)
                        Text(c.enrollStage ?? "Starting…")
                    } else {
                        Label("Start Runner", systemImage: "play.fill")
                    }
                }
                .frame(minWidth: 180)
            }
            .buttonStyle(.borderedProminent)
            .disabled(c.isStarting || trimmedName.isEmpty)

            Text("You can rename or remove this runner any time in Settings → Machines & models.")
                .font(.caption).foregroundStyle(.secondary)
                .multilineTextAlignment(.center).frame(maxWidth: 420)

            if let m = c.message {
                Text(m).font(.caption).foregroundStyle(.red)
                    .multilineTextAlignment(.center).frame(maxWidth: 420)
            }
        }
        .padding(30)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder
    private func nameConflictView(_ c: RunnerControl, conflict: RunnerControl.NameConflict) -> some View {
        let trimmedCustom = customConflictName.trimmingCharacters(in: .whitespacesAndNewlines)
        VStack(spacing: 14) {
            Image(systemName: "desktopcomputer").font(.orbitHeroGlyph).foregroundStyle(.secondary)
            Text(RunnerPageCopy.runnerDeviceNameTaken(name: conflict.requestedName))
                .font(.headline)
                .multilineTextAlignment(.center)
            Text("Another runner on your account already uses this name. Start with a new name or replace the existing credential.")
                .font(.callout).foregroundStyle(.secondary)
                .multilineTextAlignment(.center).frame(maxWidth: 420)

            warningBanner(
                title: "Existing runner: \(conflict.requestedName)",
                detail: RunnerPageFormat.deviceNameTakenDetail(conflict.deviceInfo, now: Date())
            )
            .frame(maxWidth: 420)

            if editingConflictName {
                HStack(spacing: 8) {
                    TextField("Runner name", text: $customConflictName)
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 220)
                        .disabled(c.isStarting)
                    Button("Start") {
                        Task { await c.enrollAfterConflict(name: trimmedCustom) }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(c.isStarting || trimmedCustom.isEmpty)
                }
            } else {
                Button {
                    Task { await c.enrollAfterConflict(name: conflict.suggestedName) }
                } label: {
                    Label("Start as “\(conflict.suggestedName)”", systemImage: "play.fill")
                        .frame(minWidth: 230)
                }
                .buttonStyle(.borderedProminent)
                .disabled(c.isStarting)
            }

            HStack(spacing: 10) {
                Button(editingConflictName ? "Use suggested name" : "Custom name…") {
                    editingConflictName.toggle()
                    if !editingConflictName { customConflictName = conflict.suggestedName }
                }
                .disabled(c.isStarting)

                Button("Re-register existing", role: .destructive) {
                    Task { await c.confirmReRegister() }
                }
                .disabled(c.isStarting)

                Button("Cancel") {
                    Task { await c.cancelNameConflict() }
                }
                .buttonStyle(.borderless)
                .disabled(c.isStarting)
            }

            if let m = c.message {
                Text(m).font(.caption).foregroundStyle(.red)
                    .multilineTextAlignment(.center).frame(maxWidth: 420)
            }
        }
        .padding(30)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder
    private func metadataRow(_ label: String, value: String, monospaced: Bool = false) -> some View {
        HStack {
            Text(label).foregroundStyle(.secondary)
            Spacer(minLength: 12)
            Text(value)
                .font(monospaced ? .caption.monospaced() : .caption)
                .lineLimit(1)
                .truncationMode(.middle)
        }
    }

    @ViewBuilder
    private func warningBanner(title: String, detail: String) -> some View {
        HStack(alignment: .top, spacing: 9) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.callout.weight(.semibold))
                Text(detail).font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(.orange.opacity(0.10), in: RoundedRectangle(cornerRadius: 8))
    }
}
