import SwiftUI
import OrbitKit

/// Content of the "This Mac" `Window` (opened from the menu-bar tray). Binds to the app's shared
/// `RunnerControl`; before sign-in there's no instance, so it prompts to sign in.
struct RunnerManagerWindow: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let control = model.runnerControl {
            RunnerControlPane(control: control, accountEmail: model.user?.email)
        } else {
            ContentUnavailableView("Sign in to manage this Mac",
                                   systemImage: "desktopcomputer")
                .frame(minWidth: 540, minHeight: 480)
        }
    }
}

/// The "This Mac" pane: detect → status + Start/Stop/Restart/Disconnect + live log, or one-click
/// Connect this Mac using this Mac's default name (automatically adding a numeric suffix if that
/// name already exists on the account). Shown in the window opened from the menu-bar tray; drives
/// the shared `RunnerControl` so its state stays in sync with the tray.
struct RunnerControlPane: View {
    let control: RunnerControl
    let accountEmail: String?

    @State private var enrollName: String
    @State private var editingName = false
    @State private var confirmingDisconnect = false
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
                } else {
                    notDetected(control)
                }
            }
            .navigationTitle("This Mac")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .frame(minWidth: 540, minHeight: 480)
        .task { await control.refresh() }
        .orbitConfirmation(
            "Disconnect “\(control.config?.name ?? "this Mac")”?",
            isPresented: $confirmingDisconnect
        ) {
            Button("Disconnect", role: .destructive) { Task { await control.unregister() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Stops the background service, removes ~/.orbit/config.json, and removes this Mac from your Orbit account.")
        }
    }

    @ViewBuilder
    private func detected(_ c: RunnerControl) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 10) {
                    Circle().fill(c.status.running ? .green : .secondary).frame(width: 10, height: 10)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(c.config?.name ?? c.defaultRunnerName).font(.headline)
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
                            Text("Auto-install CLIs: On").foregroundStyle(.secondary)
                        }
                    }
                    .font(.caption)
                }

                if !c.matchesCurrentServer {
                    warningBanner(
                        title: "Connected to a different Orbit server",
                        detail: "This Mac is configured for \(c.config?.serverUrl ?? "another server"), not \(c.serverURLString). Disconnect it first to connect here."
                    )
                } else if c.serverRunnerMissing {
                    warningBanner(
                        title: "Removed from your account",
                        detail: "Your Orbit server no longer has a record for this Mac. Disconnect to connect fresh."
                    )
                }

                if c.installing {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(c.enrollStage ?? "Setting up background service…")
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
                    Button("Disconnect…", role: .destructive) { confirmingDisconnect = true }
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
            Text("Connect this Mac").font(.headline)
            Text("Let Orbit run coding agents on this Mac using the CLIs signed in here. "
                 + "Runs quietly in the background.")
                .font(.callout).foregroundStyle(.secondary)
                .multilineTextAlignment(.center).frame(maxWidth: 420)

            VStack(spacing: 8) {
                HStack(spacing: 8) {
                    Text("Name").foregroundStyle(.secondary)
                    Spacer(minLength: 12)
                    if editingName {
                        TextField("Name", text: $enrollName)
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
                        Text(c.enrollStage ?? "Connecting…")
                    } else {
                        Label("Connect this Mac", systemImage: "power")
                    }
                }
                .frame(minWidth: 180)
            }
            .buttonStyle(.borderedProminent)
            .disabled(c.isStarting || trimmedName.isEmpty)

            Text("Rename or disconnect any time in Settings → Machines & models.")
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
