import SwiftUI
import OrbitKit

/// What the edit form of one of the account's own keys asks of the server and of the app, handed in by the page
/// that opens it: save the edit, test a key before it is saved and the stored one before the key goes back on,
/// and take Fix with an agent's message to a New Session.
struct ProviderKeyEditActions {
    /// Save an edit of the key; why it didn't save, or nil.
    var save: (ProviderKeyEdit) async -> String?
    /// Test a key typed, before it is saved (POST /providers/test).
    var test: (ProviderTestRequest) async -> ProviderTestAnswer
    /// Test the key the server holds (POST /providers/mine/:id/test), for Test and enable.
    var testStored: () async -> ProviderTestAnswer
    /// Fix with an agent: a New Session holding the message (`AppModel.openKeyFix`).
    var fix: (KeyFixHandoff) -> Void
}

extension View {
    /// The edit form of one of the account's own keys, as a sheet while `key` is set. Fix with an agent's New
    /// Session opens once the sheet is gone, so leaving for it never races the sheet's own dismissal.
    func providerKeyEditSheet(_ key: Binding<ConfiguredProvider?>,
                              actions: @escaping (ConfiguredProvider) -> ProviderKeyEditActions?) -> some View {
        modifier(ProviderKeyEditPresenter(key: key, actions: actions))
    }
}

private struct ProviderKeyEditPresenter: ViewModifier {
    @Binding var key: ConfiguredProvider?
    let actions: (ConfiguredProvider) -> ProviderKeyEditActions?
    /// Fix with an agent's New Session, waiting for the sheet to be gone.
    @State private var pendingFix: (() -> Void)?

    func body(content: Content) -> some View {
        content.sheet(item: $key, onDismiss: {
            let open = pendingFix
            pendingFix = nil
            open?()
        }) { key in
            if let edit = actions(key) {
                ProviderKeyEditSheet(key: key, actions: deferringFix(edit))
            }
        }
    }

    private func deferringFix(_ actions: ProviderKeyEditActions) -> ProviderKeyEditActions {
        var deferred = actions
        deferred.fix = { handoff in pendingFix = { actions.fix(handoff) } }
        return deferred
    }
}

/// The edit of one of the account's own keys, from its page: its name, a new key (blank keeps the stored
/// one, which never comes to this device), its endpoint, its default model among the ones it lists, and
/// whether it is on. Only what changed is sent (`ProviderKeyEdit.changes`); the server's refusal — an
/// endpoint or key a running session still needs — stays on the sheet.
///
/// A new key is tested before it is saved, on the model a session would get (web's ProviderConnectPage). A
/// test that fails puts one panel at the foot of the form (docs/mocks/provider-connect-fix-with-agent ②⑥):
/// Fix with an agent — the key saved turned off, and a New Session holding a message about it, for the owner
/// to read and send — or Save anyway. A key that is off goes back on with Test and enable (⑤), which tests
/// the key the server holds first.
struct ProviderKeyEditSheet: View {
    let key: ConfiguredProvider
    let actions: ProviderKeyEditActions
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    @State private var name: String
    @State private var apiKey = ""
    @State private var endpoint: String
    @State private var defaultModel: String?
    @State private var enabled: Bool
    @State private var saving = false
    @State private var failure: String?
    /// A connection test under way: of a new key before it is saved, or of the stored one before it goes on.
    @State private var testing = false
    /// The connection test that failed, which the panel stands for until the form is changed.
    @State private var testFailure: TestFailure?

    private struct TestFailure: Equatable {
        let message: String
        /// The model it asked with, when there was one.
        let model: String?
    }

    init(key: ConfiguredProvider, actions: ProviderKeyEditActions) {
        self.key = key
        self.actions = actions
        _name = State(initialValue: key.label)
        _endpoint = State(initialValue: key.baseUrl ?? "")
        _defaultModel = State(initialValue: key.defaultModel ?? key.models.first?.value)
        _enabled = State(initialValue: key.enabled ?? true)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(ProviderKeyEdit.name(l10n), text: $name)
                        .keyFieldLabel()
                        #if os(iOS)
                        .textInputAutocapitalization(.words)
                        #endif
                } header: {
                    header(ProviderKeyEdit.name(l10n))
                }
                Section {
                    SecureField(ProviderKeyEdit.apiKeyPlaceholder(l10n), text: $apiKey)
                        .keyFieldLabel()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        .autocorrectionDisabled()
                } header: {
                    header(ProviderKeyEdit.apiKeyLabel(l10n))
                }
                Section {
                    TextField(ProviderKeyEdit.endpoint(l10n), text: $endpoint)
                        .keyFieldLabel()
                        #if os(iOS)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        #endif
                        .autocorrectionDisabled()
                } header: {
                    header(ProviderKeyEdit.endpoint(l10n))
                }
                Section {
                    if key.models.count > 1 {
                        Picker(ProviderKeyEdit.defaultModelLabel(l10n), selection: $defaultModel) {
                            ForEach(key.models) { model in
                                Text(model.label.isEmpty ? model.value : model.label).tag(Optional(model.value))
                            }
                        }
                    }
                    Toggle(ProviderKeyEdit.on(l10n), isOn: $enabled)
                    // A key that is off goes back on only once the key it holds passes a test (board ⑤).
                    if key.enabled == false && !enabled {
                        Button(l10n.t(OrbitL10n.Settings.providersTestAndEnable)) { testAndEnable() }
                            .disabled(testing || saving)
                    }
                } footer: {
                    if let note = DeepSeekBalance.turnOffNote(key, l10n: l10n) { Text(note) }
                }
                // Saving is allowed; starting a session on it is not (docs/mocks/provider-key-no-models ⑤).
                if KeyNoModels.applies(to: key) {
                    Section {
                        Text("⚠ " + l10n.t(OrbitL10n.Settings.providersNoModelsWarning))
                            #if os(macOS)
                            .foregroundStyle(OrbitTokens.Palette.warning)
                            #else
                            .foregroundStyle(Color.orange)
                            #endif
                    }
                }
                if testing {
                    Section {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text(l10n.t(OrbitL10n.Settings.providersTestingConnection)).foregroundStyle(.secondary)
                        }
                    }
                }
                if let testFailure {
                    failurePanel(testFailure)
                }
                if let failure {
                    Section {
                        Text(failure).foregroundStyle(.red)
                    }
                }
            }
            #if os(macOS)
            .formStyle(.grouped)
            #endif
            .navigationTitle(ProviderKeyEdit.title(l10n))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(ProviderKeyEdit.cancel(l10n)) { dismiss() }
                        .disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving || testing {
                        ProgressView()
                    } else {
                        Button(ProviderKeyEdit.save(l10n)) { submit() }
                            .disabled(!ProviderKeyEdit.canSave(from: key, name: name, apiKey: apiKey, endpoint: endpoint,
                                                               defaultModel: defaultModel, enabled: enabled))
                    }
                }
            }
            .interactiveDismissDisabled(saving || testing)
            // The panel answers the form it was tested with: any change, and it goes.
            .onChange(of: name) { testFailure = nil }
            .onChange(of: apiKey) { testFailure = nil }
            .onChange(of: endpoint) { testFailure = nil }
            .onChange(of: defaultModel) { testFailure = nil }
        }
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 480)
        #endif
    }

    /// A failed connection test (board ②⑥): what failed, then one way forward across the row — Fix with an
    /// agent — and Save anyway as a link under it, with what the button does.
    private func failurePanel(_ failed: TestFailure) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text(l10n.t(OrbitL10n.Settings.providersTestFailed))
                    .fontWeight(.semibold)
                    #if os(macOS)
                    .foregroundStyle(OrbitTokens.Palette.error)
                    #else
                    .foregroundStyle(Color.red)
                    #endif
                Text(failed.message)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button {
                fixWithAgent(failed)
            } label: {
                Text(l10n.t(OrbitL10n.Settings.providersFixWithAgent))
                    .fontWeight(.semibold)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .disabled(saving)
            Button(l10n.t(OrbitL10n.Settings.providersSaveAnyway)) { saveAnyway() }
                .buttonStyle(.borderless)
                .frame(maxWidth: .infinity)
                .disabled(saving)
        } footer: {
            Text(l10n.t(OrbitL10n.Settings.providersFixWithAgentHelp))
        }
    }

    private func header(_ text: String) -> some View {
        #if os(iOS)
        SettingsHeader(text)
        #else
        Text(text)
        #endif
    }

    /// The edit as the form stands, `enabled` as given: nil when nothing would change.
    private func changes(enabled: Bool) -> ProviderKeyEdit? {
        ProviderKeyEdit.changes(from: key, name: name, apiKey: apiKey, endpoint: endpoint,
                                defaultModel: defaultModel, enabled: enabled)
    }

    /// Save: a new key is tested first, on the model a session on it would get — the web's rule, as only a new
    /// key is worth a test. Anything else, or a key with no model to ask, is saved as it stands.
    private func submit() {
        guard let edit = changes(enabled: enabled) else { return }
        let newKey = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        let model = KeyFix.probeModel(key, picked: defaultModel)
        guard !newKey.isEmpty, !model.isEmpty else { return persist(edit) }
        let request = ProviderTestRequest(baseUrl: endpoint.trimmingCharacters(in: .whitespacesAndNewlines),
                                          apiKey: newKey, model: model, runtime: key.runtime)
        failure = nil
        testFailure = nil
        testing = true
        Task {
            let answer = await actions.test(request)
            testing = false
            if answer.ok {
                persist(edit)
            } else {
                testFailure = TestFailure(message: answer.message, model: model)
            }
        }
    }

    private func persist(_ edit: ProviderKeyEdit) {
        saving = true
        failure = nil
        Task {
            if let reason = await actions.save(edit) {
                failure = reason
                saving = false
            } else {
                dismiss()
            }
        }
    }

    /// Save anyway: the form as it stands, as if no test had been asked.
    private func saveAnyway() {
        guard let edit = changes(enabled: enabled) else { return dismiss() }
        persist(edit)
    }

    /// Fix with an agent (board ③): the form saved turned off — a new key in it too, or the agent would be
    /// fixing the old one — then a New Session holding a message about it. The message names the key, never
    /// holds it. Nothing is sent.
    private func fixWithAgent(_ failed: TestFailure) {
        let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let facts = KeyFix.Facts(label: label, slug: key.slug, kind: KeyFix.kind(presetSlug: key.presetSlug),
                                 runtime: key.runtime ?? "claude", baseUrl: endpoint, model: failed.model,
                                 error: failed.message, savedOff: true)
        let handoff = KeyFixHandoff(label: label, text: KeyFix.prompt(facts, secrets: [apiKey]))
        saving = true
        failure = nil
        Task {
            if let edit = changes(enabled: false), let reason = await actions.save(edit) {
                failure = reason
                saving = false
                return
            }
            actions.fix(handoff)
            dismiss()
        }
    }

    /// Test and enable (board ⑤): the key the server holds is tested, and turned on only if that passes; a
    /// failure is the same panel as a failed save's.
    private func testAndEnable() {
        failure = nil
        testFailure = nil
        testing = true
        Task {
            let answer = await actions.testStored()
            guard answer.ok else {
                testing = false
                testFailure = TestFailure(message: answer.message, model: answer.model)
                return
            }
            // The key on, and nothing else: what the form holds is Save's to send.
            var reason: String?
            if let on = ProviderKeyEdit.changes(from: key, name: key.label, apiKey: "", endpoint: key.baseUrl ?? "",
                                                defaultModel: nil, enabled: true) {
                reason = await actions.save(on)
            }
            testing = false
            if let reason { failure = reason } else { dismiss() }
        }
    }
}

private extension View {
    /// A field's name is its section's header: on the Mac, where a form's field draws its label too, once.
    @ViewBuilder func keyFieldLabel() -> some View {
        #if os(macOS)
        labelsHidden()
        #else
        self
        #endif
    }
}
