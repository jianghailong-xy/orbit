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
    @Environment(\.l10n) private var l10n

    @State private var platform = RunnerPageFormat.Platform.linux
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
    /// The link's request no longer exists: past its ten minutes, used, or decided by another account.
    @State private var gone = false
    /// Why the last lookup, approval or denial didn't go through (`APIClient.failureReason`).
    @State private var message: String?

    /// The code an `/enroll?code=…` link carried (`AppModel.enrollCode`): the sheet is then that one
    /// machine's approval — the web's /enroll page — and none of the ways to set up a new one.
    private let enrollCode: String?

    /// An iPhone's welcome opens the sheet for the ways its page does not draw: the command, the code and the help
    /// article. The page behind it does the waiting.
    private let otherWays: Bool

    init(enrollCode: String? = nil, otherWays: Bool = false) {
        self.enrollCode = enrollCode
        self.otherWays = otherWays
        _code = State(initialValue: enrollCode ?? "")
    }

    var body: some View {
        NavigationStack {
            Group {
                if enrollCode != nil {
                    linkPage
                } else {
                    Form {
                        if !otherWays { agentSection }
                        commandSection
                        if !otherWays { waitSection }
                        deviceSection
                        if otherWays { helpSection }
                    }
                    .formStyle(.grouped)
                    .orbitRevealSurface()   // macOS: reveal the unified `orbitSurface` behind the grouped form
                }
            }
            // A link's page carries its own title, large, under the mark (the web /enroll page).
            .navigationTitle(otherWays ? l10n.t(OrbitL10n.Sessions.phoneWelcomeOtherWays) : enrollCode == nil ? RunnerPageCopy.add(l10n) : "")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 460, idealWidth: 500, minHeight: 560, idealHeight: 640)
        #endif
        .task {
            // A link's code is whole already: read it at once, as typing the last character would.
            if let enrollCode { lookUp(enrollCode) } else if !otherWays { await wait() }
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
                Text(RunnerPageCopy.askAgent(l10n))
                    .fontWeight(.semibold)
                    .padding(.horizontal, 16)
                Text(RunnerPageCopy.askAgentHelp(l10n))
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
                    Text(otherWays ? l10n.t(OrbitL10n.Sessions.phoneWelcomeCommand) : RunnerPageCopy.runYourself(l10n))
                        .fontWeight(.semibold)
                    // The same small, secondary help as the agent section's above, so neither way in outweighs the other.
                    Text(RunnerPageCopy.addLead(l10n))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 16)
                Picker(RunnerPageCopy.add(l10n), selection: $platform) {
                    ForEach(RunnerPageFormat.Platform.allCases) { platform in
                        Text(platform.label(l10n)).tag(platform)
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
                        Text(l10n.t(OrbitL10n.Projects.machineRunnerOnlineReady,
                                    ["machine": .text(RunnerPageFormat.displayName(arrived, l10n: l10n))]))
                            .fixedSize(horizontal: false, vertical: true)
                        Text(MachineSetupCopy.registerNext(l10n))
                            .font(.orbitLabel)
                            .foregroundStyle(Color.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 8)
                    // The next step is a session, which asks for the folder and the sign-in as it goes
                    // (board rule 12).
                    Button(MachineSetupCopy.startASession(l10n)) { start(arrived) }
                        .buttonStyle(.borderedProminent)
                        .buttonBorderShape(.capsule)
                        .controlSize(.small)
                }
            } else {
                HStack(spacing: 10) {
                    ProgressView()
                        .controlSize(.small)
                    Text(RunnerPageCopy.waitingForNew(l10n))
                }
            }
        }
    }

    /// A machine with no browser: its code, what it asked to register as, and Approve or Deny.
    @ViewBuilder private var deviceSection: some View {
        Section {
            LabeledContent(RunnerPageCopy.deviceCode(l10n)) {
                TextField(RunnerPageCopy.deviceCodePlaceholder(l10n), text: $code)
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
            RunnerSectionHeader(RunnerPageCopy.noBrowser(l10n))
        } footer: {
            Text(runnerStyledText(RunnerPageCopy.deviceCodeFooter(l10n), code: ["orbit register"]))
        }
    }

    @ViewBuilder private var helpSection: some View {
        if let base = model.baseURL, let url = URL(string: RunnerPageFormat.origin(base) + "/help/add-your-first-machine") {
            Section {
                Link(l10n.t(OrbitL10n.Sessions.phoneWelcomeHelp), destination: url)
            } header: {
                RunnerSectionHeader(WelcomeCopy.Words(l10n).havingTrouble)
            }
        }
    }

    /// The machine a code belongs to — its name, and its hostname when that says something else — and
    /// the presses that decide it, or what became of it (the web's /enroll page, in its words).
    @ViewBuilder private func deviceRows(_ device: DeviceInfo) -> some View {
        let name = device.name ?? ""
        LabeledContent(l10n.t(OrbitL10n.Sessions.approvalWorkspaceRunner), value: name)
        if let host = device.hostname, !host.isEmpty, host != name {
            LabeledContent(RunnerPageCopy.aboutHostname(l10n), value: host)
        }
        if let labels = device.labels, !labels.isEmpty {
            LabeledContent(l10n.t(OrbitL10n.Auth.enrollLabels), value: labels.joined(separator: ", "))
        }
        if approved {
            VStack(alignment: .leading, spacing: 3) {
                Label(RunnerPageCopy.deviceApproved(l10n), systemImage: "checkmark.circle.fill")
                    .font(.orbitListSubtitle.weight(.semibold))
                Text(RunnerPageCopy.runnerDeviceApprovedDetail(name: name, l10n: l10n))
                    .font(.orbitLabel)
            }
            .foregroundStyle(RunnerInk.green)
        } else if denied {
            VStack(alignment: .leading, spacing: 3) {
                Label(RunnerPageCopy.deviceDenied(l10n), systemImage: "xmark.circle.fill")
                    .font(.orbitListSubtitle.weight(.semibold))
                Text(runnerStyledText(RunnerPageCopy.deviceDeniedDetail(l10n), code: ["orbit register"]))
                    .font(.orbitLabel)
            }
            .foregroundStyle(.secondary)
        } else {
            if device.nameConflict == true {
                VStack(alignment: .leading, spacing: 3) {
                    Text(RunnerPageCopy.runnerDeviceNameTaken(name: name, l10n: l10n))
                        .font(.orbitListSubtitle.weight(.semibold))
                    Text(runnerStyledText(RunnerPageFormat.deviceNameTakenDetail(device, now: Date(), l10n: l10n),
                                          code: ["orbit register --name <new-name>"]))
                        .font(.orbitLabel)
                }
                .foregroundStyle(RunnerInk.amber)
            }
            Button(role: device.nameConflict == true ? .destructive : nil) {
                decide(approve: true)
            } label: {
                Text(device.nameConflict == true ? RunnerPageCopy.reregister(l10n) : RunnerPageCopy.approve(l10n))
            }
            .disabled(deciding)
            Button(RunnerPageCopy.deny(l10n)) { decide(approve: false) }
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
        gone = false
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
                if failure.gone, enrollCode != nil { gone = true } else { message = failure.reason }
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
            let failure: RunnerPressFailure?
            if approve {
                failure = await runners.approveDevice(userCode)
            } else {
                failure = await runners.denyDevice(userCode)
            }
            deciding = false
            guard lookedUp == userCode else { return }
            if let failure {
                // Gone while the sheet sat open: the link's page says so in place of the request.
                if failure.gone, enrollCode != nil { gone = true } else { message = failure.reason }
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

    // MARK: the page a link opens

    /// The request an `/enroll?code=…` link carried, drawn as the web /enroll page draws it
    /// (EnrollPage.tsx): the machine and the account it joins with a line between them that says how
    /// it went, a title, the lines under it, and what to press — centred, not in form rows.
    private var linkPage: some View {
        ScrollView {
            VStack(spacing: 0) {
                EnrollMark(state: linkMark)
                    .padding(.top, 72)
                    .padding(.bottom, 40)
                linkContent
            }
            .frame(maxWidth: 440)
            .padding(.horizontal, 24)
            .padding(.bottom, 32)
            .frame(maxWidth: .infinity)
        }
        .background(alignment: .top) {
            // The login's faint wash of blue, from the top (the web page's background).
            LinearGradient(colors: [Color.accentColor.opacity(0.07), Color.accentColor.opacity(0)],
                           startPoint: .top, endPoint: .center)
                .ignoresSafeArea()
        }
    }

    private var linkMark: EnrollMark.Mark {
        if gone { return .expired }
        if approved { return .approved }
        if denied { return .denied }
        return .pending
    }

    @ViewBuilder private var linkContent: some View {
        if gone {
            linkTitle(RunnerPageCopy.enrollExpired(l10n))
            linkLead(runnerStyledText(RunnerPageCopy.enrollExpiredDetail(l10n), code: ["orbit register"]))
            RegisterCommandButton()
                .padding(.top, 28)
        } else if let device {
            let name = device.name ?? ""
            if approved {
                linkTitle(RunnerPageCopy.deviceApproved(l10n))
                linkLead(runnerStyledText(RunnerPageCopy.runnerDeviceApprovedDetail(name: name, l10n: l10n), strong: [name]))
                Text(MachineSetupCopy.registerNext(l10n))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(14)
                    .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .padding(.top, 24)
                // The runner the approval minted, once the list the press reloaded has it.
                if let runner = model.runners?.runners.first(where: { $0.id == device.runnerId || $0.name == name }) {
                    Button { start(runner) } label: {
                        Text(MachineSetupCopy.startASession(l10n)).frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    .controlSize(.large)
                    .padding(.top, 20)
                }
            } else if denied {
                linkTitle(RunnerPageCopy.deviceDenied(l10n))
                linkLead(runnerStyledText(RunnerPageCopy.deviceDeniedDetail(l10n), code: ["orbit register"]))
            } else {
                pendingRequest(device, name: name)
            }
        } else if looking {
            ProgressView()
        } else if let message {
            Text(message)
                .font(.orbitLabel)
                .foregroundStyle(RunnerInk.red)
                .multilineTextAlignment(.center)
            if let lookedUp {
                Button(l10n.t(OrbitL10n.Sessions.transcriptTryAgain)) { lookUp(lookedUp) }
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.capsule)
                    .padding(.top, 16)
            }
        }
    }

    /// A request still to decide: the code to compare with the terminal's, the machine it names, a
    /// runner already of that name, and Approve (or Re-register) over Deny.
    @ViewBuilder private func pendingRequest(_ device: DeviceInfo, name: String) -> some View {
        let conflict = device.nameConflict == true
        linkTitle(conflict ? RunnerPageCopy.enrollReregisterTitle(l10n) : RunnerPageCopy.enrollTitle(l10n))
        linkLead(runnerStyledText(RunnerPageCopy.enrollLead(l10n), code: ["orbit register"]))
        Text(device.userCode ?? lookedUp ?? "")
            .font(.orbitCode)
            .tracking(2)
            .textSelection(.enabled)
            .padding(.horizontal, 22)
            .padding(.vertical, 12)
            .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .padding(.top, 24)
            .accessibilityLabel("\(l10n.t(OrbitL10n.Auth.enrollVerificationCode)) \(device.userCode ?? lookedUp ?? "")")
        Text(RunnerPageCopy.enrollCodeHint(l10n))
            .font(.orbitLabel)
            .foregroundStyle(.secondary)
            .padding(.top, 8)
        VStack(spacing: 0) {
            linkFact(l10n.t(OrbitL10n.Auth.enrollMachine), name, strong: true)
            if let host = device.hostname, !host.isEmpty, host != name {
                Divider()
                linkFact(RunnerPageCopy.aboutHostname(l10n), host)
            }
            if let labels = device.labels, !labels.isEmpty {
                Divider()
                linkFact(l10n.t(OrbitL10n.Auth.enrollLabels), labels.joined(separator: ", "))
            }
        }
        .padding(.horizontal, 14)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.top, 24)
        if conflict {
            VStack(alignment: .leading, spacing: 3) {
                Text(RunnerPageCopy.runnerDeviceNameTaken(name: name, l10n: l10n))
                    .font(.orbitListSubtitle.weight(.semibold))
                Text(runnerStyledText(RunnerPageFormat.deviceNameTakenDetail(device, now: Date(), l10n: l10n),
                                      code: ["orbit register --name <new-name>"]))
                    .font(.orbitLabel)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(RunnerInk.amber)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
            .background(RunnerInk.amber.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .padding(.top, 16)
        }
        if let message {
            Text(message)
                .font(.orbitLabel)
                .foregroundStyle(RunnerInk.red)
                .multilineTextAlignment(.center)
                .padding(.top, 16)
        }
        VStack(spacing: 10) {
            Button(role: conflict ? .destructive : nil) { decide(approve: true) } label: {
                Text(conflict ? RunnerPageCopy.reregister(l10n) : RunnerPageCopy.approve(l10n))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            Button { decide(approve: false) } label: {
                Text(RunnerPageCopy.deny(l10n)).frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
        }
        .buttonBorderShape(.capsule)
        .controlSize(.large)
        .disabled(deciding)
        .padding(.top, 24)
        Text(RunnerPageCopy.enrollNote(l10n))
            .font(.orbitLabel)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 20)
    }

    private func linkTitle(_ title: String) -> some View {
        Text(title)
            .font(.title2.weight(.bold))
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func linkLead(_ text: AttributedString) -> some View {
        Text(text)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 10)
    }

    private func linkFact(_ label: String, _ value: String, strong: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label)
                .foregroundStyle(.secondary)
            Spacer(minLength: 8)
            Text(value)
                .fontWeight(strong ? .semibold : .regular)
                .multilineTextAlignment(.trailing)
                .textSelection(.enabled)
        }
        .font(.orbitListSubtitle)
        .padding(.vertical, 11)
    }
}

/// The machine and the account it joins, and a dashed line between them whose badge says how it went:
/// none while it waits, a check once approved, a cross once denied, a clock once the link is gone
/// (the web /enroll page's `EnrollMark`, with the login's rings behind it).
private struct EnrollMark: View {
    enum Mark { case pending, approved, denied, expired }
    let state: Mark

    var body: some View {
        HStack(spacing: 0) {
            Image(systemName: "desktopcomputer")
                .font(.orbitTileGlyph)
                .foregroundStyle(.secondary)
                .frame(width: 60, height: 60)
                .background(Color.machineTile, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(Color.secondary.opacity(0.22)))
                .shadow(color: .black.opacity(0.06), radius: 8, y: 3)
            link
            OrbitAppIcon(size: 60)
                .shadow(color: Color(red: 0.20, green: 0.44, blue: 1).opacity(0.3), radius: 10, y: 4)
        }
        .background {
            ZStack {
                ForEach([310.0, 236.0], id: \.self) { diameter in
                    Circle()
                        .strokeBorder(Color.accentColor.opacity(0.13), lineWidth: 1)
                        .frame(width: diameter, height: diameter)
                }
            }
        }
        .accessibilityHidden(true)
    }

    private var link: some View {
        ZStack {
            Path { line in
                line.move(to: CGPoint(x: 4, y: 14))
                line.addLine(to: CGPoint(x: 60, y: 14))
            }
            .stroke(Color.secondary.opacity(0.45), style: StrokeStyle(lineWidth: 2, lineCap: .round, dash: [5, 6]))
            if let badge {
                Image(systemName: badge.symbol)
                    .font(.orbitBarGlyph.bold())
                    .foregroundStyle(.white)
                    .frame(width: 28, height: 28)
                    .background(badge.colour, in: Circle())
                    .padding(3)
                    .background(Color.machineTile, in: Circle())
            }
        }
        .frame(width: 64, height: 28)
    }

    private var badge: (symbol: String, colour: Color)? {
        switch state {
        case .pending: return nil
        case .approved: return ("checkmark", RunnerInk.green)
        case .denied: return ("xmark", RunnerInk.red)
        case .expired: return ("clock", Color.orange)
        }
    }
}

/// `$ orbit register` on a faint chip, copied on a press: what a link past its ten minutes asks for.
private struct RegisterCommandButton: View {
    @Environment(\.l10n) private var l10n
    @State private var copied = false

    var body: some View {
        Button(action: copy) {
            HStack(spacing: 12) {
                Text("$").foregroundStyle(.secondary)
                Text("orbit register")
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                    .foregroundStyle(.secondary)
            }
            .font(.system(.body, design: .monospaced))
            .padding(.horizontal, 22)
            .padding(.vertical, 14)
            .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(copied ? l10n.t(OrbitL10n.Settings.shareCopied) : l10n.t(OrbitL10n.Auth.enrollCopyCommand))
    }

    private func copy() {
        PlatformPasteboard.copyString("orbit register")
        PlatformHaptics.success()
        copied = true
        Task {
            try? await Task.sleep(for: .seconds(1.6))
            copied = false
        }
    }
}

private extension Color {
    /// The machine's tile and the badge's ring: white on light, a raised grey on dark.
    static var machineTile: Color {
        #if os(iOS)
        Color(uiColor: .secondarySystemGroupedBackground)
        #else
        Color(nsColor: .controlBackgroundColor)
        #endif
    }
}

/// The one command that installs a runner and registers it, built from this instance's own origin, on a
/// dark card with Copy and Share: Add Runner's, and a new account's welcome card's first step.
struct RunnerInstallCommandBox: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let platform: RunnerPageFormat.Platform
    @State private var copied = false
    #if os(iOS)
    /// A sheet's own dark page is as dark as the card: there the card is lighter, to stand out from it.
    @Environment(\.colorScheme) private var colorScheme
    private var cardFill: Color { Color(white: colorScheme == .dark ? 0.23 : 0.11) }
    #else
    private let cardFill = Color(white: 0.11)
    #endif

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if platform == .windows {
                Text(RunnerPageCopy.windowsNote(l10n))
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
                    Label(copied ? l10n.t(OrbitL10n.Settings.shareCopied) : RunnerPageCopy.copy(l10n),
                          systemImage: copied ? "checkmark" : "doc.on.doc")
                        .modifier(RunnerCommandButton())
                }
                .buttonStyle(.plain)
                SwiftUI.ShareLink(item: command) {
                    Label(RunnerPageCopy.share(l10n), systemImage: "square.and.arrow.up")
                        .modifier(RunnerCommandButton())
                }
                .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(cardFill, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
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
    @Environment(\.l10n) private var l10n
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(prompt)
                .font(.orbitLabel)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Button(action: copyPrompt) {
                    Label {
                        Text(copied ? l10n.t(OrbitL10n.Settings.shareCopied) : WelcomeCopy.Words(l10n).copyPrompt)
                    } icon: {
                        Image(systemName: copied ? "checkmark" : "doc.on.doc")
                            #if os(iOS)
                            // A form's row tints a label's icon, which on this blue button hides it.
                            .foregroundStyle(Color.white)
                            #endif
                    }
                }
                .buttonStyle(.borderedProminent)
                SwiftUI.ShareLink(item: prompt) {
                    Label(RunnerPageCopy.share(l10n), systemImage: "square.and.arrow.up")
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
