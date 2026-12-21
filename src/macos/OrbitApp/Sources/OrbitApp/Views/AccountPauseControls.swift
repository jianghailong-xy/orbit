import SwiftUI
import OrbitKit

/// A pause's end, in the reader's language.
private func pauseTime(_ date: Date, _ l10n: OrbitL10n) -> String {
    let style = Date.FormatStyle(date: .abbreviated, time: .shortened)
    return date.formatted(l10n.language == .en ? style : style.locale(Locale(identifier: l10n.language.rawValue)))
}

/// The same pause controls on runner accounts and pool members. The owning model refreshes after writes.
struct AccountPauseControls: View {
    @Environment(\.l10n) private var l10n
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
            Button(l10n.t(OrbitL10n.Settings.accountCopySignInAgain), action: signedInAction).disabled(signInDisabled)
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
                } label: { Label(l10n.t(OrbitL10n.Settings.accountCopyResumeNow), systemImage: "play.fill") }
                Button(l10n.t(OrbitL10n.Settings.accountCopyChangeDuration)) { choosing = true }
                    .buttonStyle(.borderless)
            } else {
                Button { choosing = true } label: { Label(l10n.t(OrbitL10n.Settings.accountCopyPause), systemImage: "pause.fill") }
                    .tint(.secondary)
            }
        }
    }
}

/// An account's pause as a line of its row: Paused, and until when, in the pause's orange. A state,
/// not a control — what resumes the account or changes the pause is the row's to offer — and nothing
/// at all once the pause has run out.
struct AccountPauseLine: View {
    @Environment(\.l10n) private var l10n
    let pausedUntil: String?

    var body: some View {
        if let pausedUntil, let date = RelativeTime.parse(pausedUntil), date > Date() {
            TimelineView(.explicit([date])) { context in
                if AccountPause.isPaused(pausedUntil, now: context.date) {
                    HStack(alignment: .firstTextBaseline) {
                        Label(l10n.t(OrbitL10n.Projects.projectPaused), systemImage: "pause.fill")
                            .font(.orbitLabel.weight(.semibold))
                        Spacer(minLength: 8)
                        Text(l10n.t(OrbitL10n.Settings.shareUntilDate, ["date": .text(pauseTime(date, l10n))]))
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
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss
    let name: String
    let scope: String
    let save: (Int?) async -> String?

    init(name: String, scope: String, save: @escaping (Int?) async -> String?) {
        self.name = name
        self.scope = scope
        self.save = save
    }

    @State private var hours = 2
    @State private var custom = false
    @State private var customHours = "2"
    @State private var saving = false
    @State private var failure: String?

    private var minutes: Int? { custom ? AccountPause.minutes(hours: customHours) : hours * 60 }
    private var confirmTitle: String {
        custom ? l10n.t(OrbitL10n.Projects.runnerPauseConfirm) : l10n.t(OrbitL10n.Projects.runnerPauseForHours, ["count": .number(hours)])
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(name).font(.headline)
                    Text(scope).font(.orbitListSubtitle).foregroundStyle(.secondary)
                }
                Section(l10n.t(OrbitL10n.Projects.runnerPauseFor)) {
                    Picker(l10n.t(OrbitL10n.Projects.runnerPauseDuration), selection: $hours) {
                        ForEach([1, 2, 4, 8], id: \.self) { Text(l10n.t(OrbitL10n.Projects.runnerPauseHoursShort, ["hours": .number($0)])).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: hours) { _, _ in custom = false }
                    Toggle(l10n.t(OrbitL10n.Projects.runnerPauseCustom), isOn: $custom)
                    if custom {
                        TextField(l10n.t(OrbitL10n.Projects.runnerPauseHours), text: $customHours)
                            #if os(iOS)
                            .keyboardType(.decimalPad)
                            #endif
                        Text(l10n.t(OrbitL10n.Projects.runnerPauseRange)).font(.orbitMeta).foregroundStyle(.secondary)
                    }
                }
                Section {
                    TimelineView(.periodic(from: .now, by: 30)) { context in
                        if let minutes {
                            let resumes = context.date.addingTimeInterval(Double(minutes) * 60)
                            Label(l10n.t(OrbitL10n.Projects.runnerPauseResumesAtTime, ["time": .text(pauseTime(resumes, l10n))]),
                                  systemImage: "clock")
                                .font(.orbitListSubtitle)
                        }
                    }
                    Text(l10n.t(OrbitL10n.Projects.runnerPauseSkips))
                        .font(.orbitListSubtitle).foregroundStyle(.secondary)
                    if let failure {
                        Text(failure).font(.orbitLabel).foregroundStyle(Color.red)
                    }
                    Button(saving ? l10n.t(OrbitL10n.Sessions.listSaving) : confirmTitle) {
                        guard let minutes else { return }
                        saving = true
                        failure = nil
                        Task {
                            failure = await save(minutes)
                            saving = false
                            if failure == nil { dismiss() }
                        }
                    }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    .disabled(minutes == nil || saving)
                }
            }
            .formStyle(.grouped)
            .navigationTitle(l10n.t(OrbitL10n.Projects.runnerPauseConfirm))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(l10n.t(OrbitL10n.Common.cancel)) { dismiss() }.disabled(saving)
                }
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving)
        }
        #if os(macOS)
        .frame(minWidth: 440, minHeight: 440)
        #endif
        .presentationDetents([.medium, .large])
    }
}
