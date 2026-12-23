import SwiftUI
import OrbitKit

/// The same pause controls on runner accounts and pool members. The owning model refreshes after writes.
struct AccountPauseControls: View {
    let name: String
    let pausedUntil: String?
    let scope: String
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
            AccountPauseSheet(name: name, scope: scope, save: save)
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
    let save: (Int?) async -> String?

    init(name: String, scope: String, save: @escaping (Int?) async -> String?) {
        self.name = name
        self.scope = scope
        self.save = save
    }

    /// The preset picked, in hours; nil is Custom, which reads `customHours`.
    @State private var hours: Int? = 2
    @State private var customHours = "2"
    @FocusState private var editingHours: Bool
    @State private var saving = false
    @State private var failure: String?

    private var minutes: Int? { hours.map { $0 * 60 } ?? AccountPause.minutes(hours: customHours) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(name).font(.headline)
                        Text(scope).font(.orbitListSubtitle).foregroundStyle(.secondary)
                    }
                }
                Section {
                    Picker("Duration", selection: $hours) {
                        ForEach([1, 2, 4, 8], id: \.self) { Text("\($0)h").tag(Int?.some($0)) }
                        Text("Custom").tag(Int?.none)
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .onChange(of: hours) { _, picked in editingHours = picked == nil }
                    if hours == nil {
                        LabeledContent("Hours") {
                            TextField("Hours", text: $customHours)
                                .labelsHidden()
                                .multilineTextAlignment(.trailing)
                                .focused($editingHours)
                                #if os(iOS)
                                .keyboardType(.decimalPad)
                                #endif
                        }
                    }
                } header: {
                    Text("Pause for")
                } footer: {
                    VStack(alignment: .leading, spacing: 4) {
                        if let minutes {
                            TimelineView(.periodic(from: .now, by: 30)) { context in
                                let resumes = context.date.addingTimeInterval(Double(minutes) * 60)
                                Text("Automatically resumes at \(resumes.formatted(date: .abbreviated, time: .shortened)).")
                            }
                        } else {
                            Text("Enter 1 minute to 168 hours, in whole minutes.").foregroundStyle(Color.red)
                        }
                        Text("Skip this account for new turns. Any running turn will finish normally.")
                    }
                }
            }
            .formStyle(.grouped)
            .navigationTitle("Pause Account")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                // In the bar, not the form: at half height the form's last row is below the fold.
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Pause", action: pause)
                        .disabled(minutes == nil || saving)
                }
            }
            .alert("Couldn’t Pause Account", isPresented: failed, presenting: failure) { _ in
                Button("OK", role: .cancel) {}
            } message: { Text($0) }
            .disabled(saving)
            .interactiveDismissDisabled(saving)
        }
        #if os(macOS)
        .frame(minWidth: 440, minHeight: 440)
        #endif
        .presentationDetents([.medium, .large])
        #if os(iOS)
        // Opaque: the iOS 26 glass sheet otherwise shows the account rows through the form.
        .presentationBackground(Color(uiColor: .systemGroupedBackground))
        #endif
    }

    private var failed: Binding<Bool> {
        Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
    }

    private func pause() {
        guard let minutes else { return }
        saving = true
        failure = nil
        Task {
            failure = await save(minutes)
            saving = false
            if failure == nil { dismiss() }
        }
    }
}
