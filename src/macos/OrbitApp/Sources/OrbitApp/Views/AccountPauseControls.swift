import SwiftUI
import OrbitKit

/// The same pause controls on runner accounts and pool members. The owning model refreshes after writes.
struct AccountPauseControls: View {
    let name: String
    let pausedUntil: String?
    let scope: String
    /// The account's quota windows, whose reset a pause can wait for.
    var windows: [PlanUsageRow] = []
    var canManage = true
    var signedInAction: (() -> Void)? = nil
    var signInDisabled = false
    let save: (Int?) async -> String?

    @State private var choosing = false
    @State private var saving = false
    @State private var failure: String?

    var body: some View {
        Group {
            if let until = pausedUntil.flatMap(RelativeTime.parse), until > Date() {
                TimelineView(.explicit([until])) { context in
                    content(paused: AccountPause.isPaused(pausedUntil, now: context.date))
                }
            } else {
                content(paused: false)
            }
        }
        .sheet(isPresented: $choosing) {
            AccountPauseSheet(name: name, scope: scope, windows: windows, save: save)
        }
    }

    private func content(paused: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            AccountPauseLine(pausedUntil: pausedUntil)
            if canManage || signedInAction != nil {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { buttons(paused: paused) }
                    VStack(alignment: .leading, spacing: 8) { buttons(paused: paused) }
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .controlSize(.small)
                .disabled(saving)
            }
            if let failure {
                Text(failure).font(.orbitLabel).foregroundStyle(Color.red)
            }
        }
    }

    @ViewBuilder private func buttons(paused: Bool) -> some View {
        if let signedInAction {
            Button("Sign In Again", action: signedInAction).disabled(signInDisabled)
        }
        if canManage {
            if paused {
                Button {
                    saving = true
                    failure = nil
                    Task {
                        failure = await save(nil)
                        saving = false
                    }
                } label: { Label("Resume Now", systemImage: "play.fill") }
                Button("Change Duration…") { choosing = true }
                    .buttonStyle(.borderless)
            } else {
                Button { choosing = true } label: { Label("Pause…", systemImage: "pause.fill") }
                    .tint(.secondary)
            }
        }
    }
}

/// An account's pause as a line of its row: Paused, and until when, in the pause's orange. A state,
/// not a control — what resumes the account or changes the pause is the row's to offer — and nothing
/// at all once the pause has run out.
struct AccountPauseLine: View {
    let pausedUntil: String?

    var body: some View {
        if let pausedUntil, let date = RelativeTime.parse(pausedUntil), date > Date() {
            TimelineView(.explicit([date])) { context in
                if AccountPause.isPaused(pausedUntil, now: context.date) {
                    HStack(alignment: .firstTextBaseline) {
                        Label("Paused", systemImage: "pause.fill")
                            .font(.orbitLabel.weight(.semibold))
                        Spacer(minLength: 8)
                        Text("Until \(date.formatted(date: .abbreviated, time: .shortened))")
                            .font(.orbitMeta)
                            .multilineTextAlignment(.trailing)
                    }
                    .foregroundStyle(Color.orange)
                }
            }
        }
    }
}

/// How long to pause an account for, and the press that does it. Raised by the account's own
/// Pause… — a row's press, its swipe, or its long-press menu.
struct AccountPauseSheet: View {
    @Environment(\.dismiss) private var dismiss
    let name: String
    let scope: String
    /// When the account's quota resets, as the sheet opened; nil offers no such choice.
    let reset: AccountPause.Reset?
    let save: (Int?) async -> String?

    init(name: String, scope: String, windows: [PlanUsageRow], save: @escaping (Int?) async -> String?) {
        self.name = name
        self.scope = scope
        self.save = save
        let reset = AccountPause.reset(windows)
        self.reset = reset
        _choice = State(initialValue: reset == nil ? .preset(minutes: 8 * 60) : .reset)
    }

    @State private var choice: AccountPause.Choice
    @State private var customUntil = Date().addingTimeInterval(24 * 3600)
    @State private var saving = false
    @State private var failure: String?

    private func minutes(now: Date) -> Int? {
        switch choice {
        case .reset: return reset.flatMap { AccountPause.minutes(until: $0.at, now: now) }
        case .preset(let minutes): return minutes
        case .custom: return AccountPause.minutes(until: customUntil, now: now)
        }
    }

    private func when(_ date: Date, now: Date) -> String {
        RunnerPageFormat.resetsWhen(ISO8601DateFormatter().string(from: date), now: now) ?? ""
    }

    var body: some View {
        NavigationStack {
            TimelineView(.periodic(from: .now, by: 30)) { context in form(now: context.date) }
            .formStyle(.grouped)
            .navigationTitle("Pause Account")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                // In the bar, not the form, whose last row can be below the fold.
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Pause", action: pause)
                        .disabled(minutes(now: Date()) == nil || saving)
                }
            }
            .alert("Couldn’t Pause Account", isPresented: failed, presenting: failure) { _ in
                Button("OK", role: .cancel) {}
            } message: { Text($0) }
            .disabled(saving)
            .interactiveDismissDisabled(saving)
        }
        #if os(macOS)
        .frame(minWidth: 440, minHeight: 480)
        #endif
        // Full height: at half height the last choices and the time it resumes are below the fold.
        .presentationDetents([.large])
    }

    private func form(now: Date) -> some View {
        Form {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text(name).font(.headline)
                    Text(scope).font(.orbitListSubtitle).foregroundStyle(.secondary)
                }
            }
            Section {
                Picker("Pause for", selection: $choice) {
                    if let reset {
                        Text("Until quota resets\n\(Text("\(reset.label) · \(when(reset.at, now: now))").font(.orbitMeta).foregroundStyle(.secondary))")
                            .tag(AccountPause.Choice.reset)
                    }
                    ForEach(AccountPause.presets, id: \.minutes) { preset in
                        Text(preset.title).tag(AccountPause.Choice.preset(minutes: preset.minutes))
                    }
                    Text("Custom").tag(AccountPause.Choice.custom)
                }
                .pickerStyle(.inline)
                .labelsHidden()
                if choice == .custom {
                    DatePicker("Resume at", selection: $customUntil,
                               in: now...now.addingTimeInterval(Double(AccountPause.maxMinutes) * 60))
                }
            } header: {
                Text("Pause for")
            } footer: {
                VStack(alignment: .leading, spacing: 4) {
                    if let minutes = minutes(now: now) {
                        Text("Automatically resumes at \(when(now.addingTimeInterval(Double(minutes) * 60), now: now)).")
                    } else {
                        Text("Choose a time within the next 7 days.").foregroundStyle(Color.red)
                    }
                    Text("Skip this account for new turns. Any running turn will finish normally.")
                }
            }
        }
    }

    private var failed: Binding<Bool> {
        Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
    }

    private func pause() {
        guard let minutes = minutes(now: Date()) else { return }
        saving = true
        failure = nil
        Task {
            failure = await save(minutes)
            saving = false
            if failure == nil { dismiss() }
        }
    }
}
