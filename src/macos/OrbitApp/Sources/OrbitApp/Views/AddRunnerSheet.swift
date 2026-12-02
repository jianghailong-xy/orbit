import SwiftUI
import OrbitKit

// Add Runner (ios-detail.png ⑨): a new machine from the phone. The one command that installs a runner
// — the web's RunnerRegisterGuide, built from this instance's own origin — to copy or share over to
// that machine; then a wait on the runner list, as the web's guide waits, until a runner that wasn't
// online comes online, and a way straight to it. Under that, for a machine with no browser: the code
// `orbit register` prints there, looked up so its name and hostname show before it is approved or
// denied from here (the web's /enroll page, the same three routes).

extension View {
    /// Hosts the approve sheet an `/enroll?code=…` link raises (`AppModel.openEnrollLink`), over whichever
    /// shell is showing. Applied at the signed-in root, so a link that arrived before sign-in shows once
    /// the owner is in.
    func enrollSheet(_ model: AppModel) -> some View {
        sheet(isPresented: Binding(get: { model.enrollCode != nil }, set: { if !$0 { model.enrollCode = nil } })) {
            // A second link while the sheet is up starts the sheet over on its code.
            AddRunnerSheet(enrollCode: model.enrollCode).id(model.enrollCode)
        }
    }
}

struct AddRunnerSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    @State private var platform = RunnerPageFormat.Platform.macOS
    /// The runners online when the wait began; nil until the list has been read once.
    @State private var baseline: Set<String>?
    /// The first runner to come online since — latched, like the web guide's.
    @State private var arrived: Runner?

    @State private var code = ""
    /// The code the machine below was looked up by.
    @State private var lookedUp: String?
    @State private var device: DeviceInfo?
    @State private var looking = false
    /// Approve's or Deny's press is in flight: both wait for it.
    @State private var deciding = false
    @State private var approved = false
    @State private var denied = false
    /// Why the last lookup, approval or denial didn't go through (`APIClient.failureReason`).
    @State private var message: String?

    /// The code an `/enroll?code=…` link carried (`AppModel.enrollCode`): the sheet is then that one
    /// machine's approval — the web's /enroll page — and none of the ways to set up a new one.
    private let enrollCode: String?

    init(enrollCode: String? = nil) {
        self.enrollCode = enrollCode
        _code = State(initialValue: enrollCode ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                if enrollCode == nil {
                    agentSection
                    commandSection
                    waitSection
                }
                deviceSection
            }
            .formStyle(.grouped)
            .orbitRevealSurface()   // macOS: reveal the unified `orbitSurface` behind the grouped form
            .navigationTitle(enrollCode == nil ? RunnerPageCopy.RUNNER_ADD : "Approve this machine")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel("Close")
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 460, idealWidth: 500, minHeight: 560, idealHeight: 640)
        #endif
        .task {
            // A link's code is whole already: read it at once, as typing the last character would.
            if let enrollCode { lookUp(enrollCode) } else { await wait() }
        }
        .onChange(of: code) { _, typed in
            // The whole code is in: read it, once — lookups are rate-limited per account.
            guard let complete = RunnerPageFormat.deviceCode(typed), complete != lookedUp else { return }
            lookUp(complete)
        }
    }

    // MARK: sections

    /// The agent already on the new machine does the setup: what to paste there, first (the web's Add a
    /// machine page). Clear row, inset like the command section below, for the same corners.
    private var agentSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 8) {
                Text(RunnerPageCopy.RUNNER_ASK_AGENT)
                    .fontWeight(.semibold)
                    .padding(.horizontal, 16)
                Text(RunnerPageCopy.RUNNER_ASK_AGENT_HELP)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 16)
                AgentSetupPromptBox()
                    .padding(.top, 4)
            }
            .padding(.top, 4)
            .padding(.bottom, 10)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
        }
    }

    /// What to run on the new machine, for the platform it is. The row is clear, but a list still
    /// clips it to its own rounded corners, which are larger than anything drawn in it: the lead
    /// stands in from the edge (flush, its first letter sat under the top corner and was cut), and
    /// the command card stops short of the bottom so it keeps corners of its own.
    private var commandSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(RunnerPageCopy.RUNNER_RUN_YOURSELF)
                        .fontWeight(.semibold)
                    // The same small, secondary help as the agent section's above, so neither way in outweighs the other.
                    Text(RunnerPageCopy.RUNNER_ADD_LEAD)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 16)
                Picker(RunnerPageCopy.RUNNER_ADD, selection: $platform) {
                    ForEach(RunnerPageFormat.Platform.allCases) { platform in
                        Text(platform.label).tag(platform)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                commandBox
            }
            .padding(.top, 4)
            .padding(.bottom, 10)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
        }
    }

    /// The command on a dark card, with Copy and Share (to the machine it has to be typed on).
    private var commandBox: some View {
        RunnerInstallCommandBox(platform: platform)
    }

    /// Waiting for the new runner — or the one that came.
    @ViewBuilder private var waitSection: some View {
        Section {
            if let arrived {
                HStack(spacing: 10) {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(RunnerInk.green)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Runner online — “\(RunnerPageFormat.displayName(arrived))” is ready")
                            .fixedSize(horizontal: false, vertical: true)
                        Text(MachineSetupCopy.REGISTER_NEXT)
                            .font(.orbitLabel)
                            .foregroundStyle(Color.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 8)
                    // The next step is a session, which asks for the folder and the sign-in as it goes
                    // (board rule 12).
                    Button(MachineSetupCopy.START_A_SESSION) { start(arrived) }
                        .buttonStyle(.borderedProminent)
                        .buttonBorderShape(.capsule)
                        .controlSize(.small)
                }
            } else {
                HStack(spacing: 10) {
                    ProgressView()
                        .controlSize(.small)
                    Text(RunnerPageCopy.RUNNER_WAITING_FOR_NEW)
                }
            }
        }
    }

    /// A machine with no browser: its code, what it asked to register as, and Approve or Deny.
    @ViewBuilder private var deviceSection: some View {
        Section {
            LabeledContent(RunnerPageCopy.RUNNER_DEVICE_CODE) {
                TextField(RunnerPageCopy.RUNNER_DEVICE_CODE_PLACEHOLDER, text: $code)
                    .font(.orbitMono)
                    .multilineTextAlignment(.trailing)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.characters)
                    #endif
                    .submitLabel(.go)
                    .onSubmit(submitCode)
            }
            if looking {
                ProgressView()
                    .controlSize(.small)
            }
            if let device {
                deviceRows(device)
            }
            if let message {
                Text(message)
                    .font(.orbitLabel)
                    .foregroundStyle(RunnerInk.red)
            }
        } header: {
            if enrollCode == nil { RunnerSectionHeader(RunnerPageCopy.RUNNER_NO_BROWSER) }
        } footer: {
            if enrollCode == nil {
                Text(runnerStyledText(RunnerPageCopy.RUNNER_DEVICE_CODE_FOOTER, code: ["orbit register"]))
            }
        }
    }

    /// The machine a code belongs to — its name, and its hostname when that says something else — and
    /// the presses that decide it, or what became of it (the web's /enroll page, in its words).
    @ViewBuilder private func deviceRows(_ device: DeviceInfo) -> some View {
        let name = device.name ?? ""
        LabeledContent("Runner", value: name)
        if let host = device.hostname, !host.isEmpty, host != name {
            LabeledContent(RunnerPageCopy.RUNNER_ABOUT_HOSTNAME, value: host)
        }
        if let labels = device.labels, !labels.isEmpty {
            LabeledContent("Labels", value: labels.joined(separator: ", "))
        }
        if approved {
            VStack(alignment: .leading, spacing: 3) {
                Label(RunnerPageCopy.RUNNER_DEVICE_APPROVED, systemImage: "checkmark.circle.fill")
                    .font(.orbitListSubtitle.weight(.semibold))
                Text(RunnerPageCopy.runnerDeviceApprovedDetail(name: name))
                    .font(.orbitLabel)
            }
            .foregroundStyle(RunnerInk.green)
        } else if denied {
            VStack(alignment: .leading, spacing: 3) {
                Label(RunnerPageCopy.RUNNER_DEVICE_DENIED, systemImage: "xmark.circle.fill")
                    .font(.orbitListSubtitle.weight(.semibold))
                Text(runnerStyledText(RunnerPageCopy.RUNNER_DEVICE_DENIED_DETAIL, code: ["orbit register"]))
                    .font(.orbitLabel)
            }
            .foregroundStyle(.secondary)
        } else {
            if device.nameConflict == true {
                VStack(alignment: .leading, spacing: 3) {
                    Text(RunnerPageCopy.runnerDeviceNameTaken(name: name))
                        .font(.orbitListSubtitle.weight(.semibold))
                    Text(runnerStyledText(RunnerPageFormat.deviceNameTakenDetail(device, now: Date()),
                                          code: ["orbit register --name <new-name>"]))
                        .font(.orbitLabel)
                }
                .foregroundStyle(RunnerInk.amber)
            }
            Button(role: device.nameConflict == true ? .destructive : nil) {
                decide(approve: true)
            } label: {
                Text(device.nameConflict == true ? RunnerPageCopy.RUNNER_REREGISTER : RunnerPageCopy.RUNNER_APPROVE)
            }
            .disabled(deciding)
            Button(RunnerPageCopy.RUNNER_DENY) { decide(approve: false) }
                .disabled(deciding)
        }
    }

    // MARK: the wait

    /// Read the runner list every 5s — the web guide's pace — until a runner that wasn't online when
    /// the sheet opened comes online. The list the sheet opened over is the baseline when it has been
    /// read; otherwise the first read that succeeds is.
    private func wait() async {
        guard let runners = model.runners else { return }
        if runners.loadState.hasLoaded { baseline = RunnerPageFormat.onlineIDs(runners.runners) }
        while !Task.isCancelled {
            await runners.load()
            if let baseline {
                if arrived == nil {
                    arrived = RunnerPageFormat.newlyOnline(runners.runners, baseline: baseline)
                }
            } else if runners.loadState.hasLoaded, !runners.loadState.lastLoadFailed {
                baseline = RunnerPageFormat.onlineIDs(runners.runners)
            }
            await VisibilityGate.app.pause(5)   // not while the app cannot be seen (§4 R3)
        }
    }

    // MARK: presses

    /// Return on a code that isn't all there yet reads it as typed; the server says if it's wrong.
    private func submitCode() {
        let typed = code.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !typed.isEmpty else { return }
        lookUp(RunnerPageFormat.deviceCode(typed) ?? typed)
    }

    private func lookUp(_ userCode: String) {
        guard let runners = model.runners else { return }
        lookedUp = userCode
        device = nil
        approved = false
        denied = false
        message = nil
        looking = true
        Task {
            let result = await runners.device(userCode)
            looking = false
            guard lookedUp == userCode else { return }
            switch result {
            case .success(let info):
                device = info
                approved = info.status == "APPROVED"
                denied = info.status == "DENIED"
            case .failure(let failure):
                message = failure.reason
            }
        }
    }

    /// Approve (or Re-register) or Deny. A refusal — the request decided the other way already — is
    /// said in the server's words, and the request stays to decide.
    private func decide(approve: Bool) {
        guard let runners = model.runners, let userCode = lookedUp else { return }
        deciding = true
        message = nil
        Task {
            let failure: String?
            if approve {
                failure = await runners.approveDevice(userCode)
            } else {
                failure = await runners.denyDevice(userCode)
            }
            deciding = false
            guard lookedUp == userCode else { return }
            if let failure {
                message = failure
            } else if approve {
                approved = true
            } else {
                denied = true
            }
        }
    }

    /// The new runner's first session, on its own new session page, with Settings out of its way.
    private func start(_ runner: Runner) {
        dismiss()
        model.settingsPresented = false
        model.startSession(onMachine: runner.id)
    }
}

/// The one command that installs a runner and registers it, built from this instance's own origin, on a
/// dark card with Copy and Share: Add Runner's, and a new account's welcome card's first step.
struct RunnerInstallCommandBox: View {
    @Environment(AppModel.self) private var model
    let platform: RunnerPageFormat.Platform
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if platform == .windows {
                Text(RunnerPageCopy.RUNNER_WINDOWS_NOTE)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            commandCard
        }
    }

    private var commandCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(promptedCommand)
                .font(.orbitMono)
                .foregroundStyle(Color.white)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Button(action: copyCommand) {
                    Label(copied ? "Copied" : RunnerPageCopy.RUNNER_COPY,
                          systemImage: copied ? "checkmark" : "doc.on.doc")
                        .modifier(RunnerCommandButton())
                }
                .buttonStyle(.plain)
                SwiftUI.ShareLink(item: command) {
                    Label(RunnerPageCopy.RUNNER_SHARE, systemImage: "square.and.arrow.up")
                        .modifier(RunnerCommandButton())
                }
                .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(Color(white: 0.11), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private var command: String {
        RunnerPageFormat.installCommand(platform, origin: model.baseURL.map(RunnerPageFormat.origin) ?? "")
    }

    /// `$ curl -fsSL …`, the prompt drawn dim.
    private var promptedCommand: AttributedString {
        typealias Colour = AttributeScopes.SwiftUIAttributes.ForegroundColorAttribute
        var line = AttributedString("$ ")
        line[Colour.self] = Color.gray
        line += AttributedString(command)
        return line
    }

    private func copyCommand() {
        PlatformPasteboard.copyString(command)
        PlatformHaptics.success()
        copied = true
        Task {
            try? await Task.sleep(for: .seconds(1.6))
            copied = false
        }
    }
}

/// Copy and Share on the command's dark card: white on a lighter wash.
private struct RunnerCommandButton: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.orbitListSubtitle.weight(.semibold))
            .foregroundStyle(Color.white)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(Color.white.opacity(0.14), in: Capsule())
    }
}

/// The sentence for the agent already on that computer (docs/mocks/add-runner-with-agent): it installs Orbit,
/// registers in the background and brings the person the approval. Copy, or Share to the computer from a
/// phone. A new account's welcome card's first step, and Add a machine's first section.
struct AgentSetupPromptBox: View {
    @Environment(AppModel.self) private var model
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(prompt)
                .font(.orbitLabel)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Button(action: copyPrompt) {
                    Label(copied ? "Copied" : WelcomeCopy.WELCOME_COPY_PROMPT,
                          systemImage: copied ? "checkmark" : "doc.on.doc")
                }
                .buttonStyle(.borderedProminent)
                SwiftUI.ShareLink(item: prompt) {
                    Label(RunnerPageCopy.RUNNER_SHARE, systemImage: "square.and.arrow.up")
                }
                .buttonStyle(.bordered)
            }
            .controlSize(.small)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private var prompt: String {
        WelcomeCopy.welcomeAgentPrompt(origin: model.baseURL.map(RunnerPageFormat.origin) ?? "")
    }

    private func copyPrompt() {
        PlatformPasteboard.copyString(prompt)
        PlatformHaptics.success()
        copied = true
        Task {
            try? await Task.sleep(for: .seconds(1.6))
            copied = false
        }
    }
}
