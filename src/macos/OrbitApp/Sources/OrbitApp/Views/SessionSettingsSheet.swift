import SwiftUI
import OrbitKit

// A session's Settings (docs/mocks/session-settings native.html ①–④): Session, Environment, Notifications
// and Info in one grouped form. The iPhone and iPad open it from the session's ⋯ menu as a sheet, with Done
// and the Variables page pushed from Environment; the Mac opens it from the conversation's title or ⋯ as a
// column beside the conversation, as the web does (docs/mocks/session-settings-column). Every change saves
// at once (`SessionSettingsModel`); nothing the composer already offers is here.

private enum SessionSettingsRoute: Hashable { case variables, machine }

struct SessionSettingsSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var model: SessionSettingsModel

    init(sessionID: String, api: SessionSettingsAPI) {
        _model = State(initialValue: SessionSettingsModel(sessionID: sessionID, api: api))
    }

    /// For a sheet whose model is already filled in (the evidence probe's fixture).
    init(model: SessionSettingsModel) {
        _model = State(initialValue: model)
    }

    var body: some View {
        NavigationStack {
            SessionSettingsForm(model: model, column: false)
                .navigationTitle(SessionSettingsPanel.title)
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(SessionSettingsPanel.done) { dismiss() }
                    }
                }
                .navigationDestination(for: SessionSettingsRoute.self) { route in
                    switch route {
                    case .variables: SessionVariablesPage(model: model)
                    case .machine: SessionMachinePicker(model: model, column: false)
                    }
                }
        }
        #if os(macOS)
        .frame(minWidth: 480, idealWidth: 520, minHeight: 600, idealHeight: 720)
        #endif
    }
}

#if os(macOS)
/// The Mac's Session settings: a column beside the conversation, in the project column's slot, as the
/// web's (docs/mocks/session-settings-column) — opened from the title or ⋯ Settings…, closed with × or
/// Esc, the conversation readable and live beside it. Over the web's sheet it adds the session's Name.
struct SessionSettingsColumn: View {
    @Environment(AppModel.self) private var app
    /// Docked: the title and × stand on the window bar above the card; floating, they head the card.
    @Environment(\.macRightCardHeadOnBar) private var headOnBar
    let sessionID: String
    /// What the column reads and writes through; nil is the server's (`APIClient`). The evidence shots pass a fixture.
    var api: SessionSettingsAPI? = nil

    var body: some View {
        VStack(spacing: 0) {
            if headOnBar {
                head
                    .padding(.trailing, 12)
                    .macWindowBarHead(leading: 20)
            } else {
                head
                    .padding(.leading, 20).padding(.trailing, 12).padding(.vertical, 12)
                Divider()
            }
            // One model per session: switching conversations reads the new one's settings afresh.
            if let api {
                SessionSettingsColumnBody(sessionID: sessionID, api: api).id(sessionID)
            } else if let baseURL = app.baseURL {
                SessionSettingsColumnBody(sessionID: sessionID,
                                          api: APIClient(baseURL: baseURL, tokenStore: app.tokenStore))
                    .id(sessionID)
            }
        }
    }

    private var head: some View {
        HStack(spacing: 8) {
            Text(SessionSettingsPanel.columnTitle)
                .font(.orbitHeader)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .accessibilityAddTraits(.isHeader)
            Spacer()
            Button { app.closeMacSessionSettings() } label: {
                Image(systemName: "xmark").font(.orbitLabel).frame(width: 28, height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
            .accessibilityLabel(SessionSettingsPanel.close)
        }
    }
}

private struct SessionSettingsColumnBody: View {
    @State private var model: SessionSettingsModel

    init(sessionID: String, api: SessionSettingsAPI) {
        _model = State(initialValue: SessionSettingsModel(sessionID: sessionID, api: api))
    }

    var body: some View { SessionSettingsForm(model: model, column: true) }
}
#endif

/// Session, Environment, Notifications and Info, which the phone's sheet and the Mac's column share.
/// The column (`column`) reads as the web's does: the session's Name first, a hint under the rows the web
/// explains, and the variables listed and edited in place rather than on a page of their own.
struct SessionSettingsForm: View {
    @Environment(AppModel.self) private var app
    let model: SessionSettingsModel
    let column: Bool
    @State private var tagging: Session?
    @State private var confirmTurnOff = false
    @State private var addingVariable = false
    @State private var showingMachines = false

    private var sessionID: String { model.sessionID }
    private var session: Session? { app.session(id: sessionID) }

    var body: some View {
        Form {
            sessionSection
            environmentSection
            notificationsSection
            infoSection
        }
        .formStyle(.grouped)
        .task {
            model.turnRunning = session?.isGenerating ?? false
            if model.settings == nil { await model.load() }
        }
        .onChange(of: session?.isGenerating ?? false) { _, running in model.turnRunning = running }
        .sheet(item: $tagging) { session in
            SessionTagSheet(session: session)
                .environment(app)
                .task { await app.loadSessionTags() }
        }
        .alert("Couldn't save", isPresented: Binding(get: { model.saveError != nil },
                                                      set: { if !$0 { model.saveError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.saveError ?? "")
        }
    }

    // MARK: Session

    private var sessionSection: some View {
        Section(SessionSettingsPanel.sessionGroup) {
            #if os(macOS)
            if column { SessionNameField(sessionID: sessionID) }
            #endif
            VStack(alignment: .leading, spacing: 8) {
                Text(SessionSettingsPanel.labels)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(session?.tags ?? []) { tag in labelChip(tag) }
                        if column {
                            addLabelMenu
                        } else {
                            Button {
                                tagging = session
                            } label: {
                                addLabelChip
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(.secondary)
                            .disabled(session == nil)
                        }
                    }
                }
            }
            Toggle(isOn: Binding(get: { model.publicLinkOn }, set: { on in
                if on { Task { await model.setPublicLink(true) } } else { confirmTurnOff = true }
            })) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(SessionSettingsPanel.publicLink)
                    Text(model.publicLinkOn ? SessionSettingsPanel.publicLinkLive : SessionSettingsPanel.publicLinkOff)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(model.publicLinkOn ? Color.green : Color.secondary)
                }
            }
            .orbitConfirmation(SessionSettingsPanel.turnOffTitle, isPresented: $confirmTurnOff) {
                Button(SessionSettingsPanel.turnOff, role: .destructive) { Task { await model.setPublicLink(false) } }
                Button(SessionSettingsPanel.cancel, role: .cancel) {}
            } message: {
                Text(SessionSettingsPanel.turnOffMessage)
            }
            if model.publicLinkOn, let url = publicURL {
                HStack {
                    Text(url.absoluteString)
                        .font(.orbitMono)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Spacer()
                    Button(SessionSettingsPanel.copy) { copy(url.absoluteString, toast: SessionSettingsPanel.linkCopied) }
                        .buttonStyle(.borderless)
                }
            }
        }
    }

    private var addLabelChip: some View {
        Label(SessionSettingsPanel.addLabel, systemImage: "plus")
            .font(.orbitLabel)
            .padding(.horizontal, 10).padding(.vertical, 4)
            .overlay(Capsule().strokeBorder(Color.secondary.opacity(0.4),
                                            style: StrokeStyle(lineWidth: 1, dash: [3])))
    }

    /// The column's + Add: the owner's labels this session doesn't carry, picked from a menu as on the web.
    private var addLabelMenu: some View {
        let carried = Set((session?.tags ?? []).map(\.id))
        let addable = app.sessionTags.filter { !carried.contains($0.id) }
        return Menu {
            ForEach(addable) { tag in
                Button(tag.name) {
                    guard let session else { return }
                    app.setSessionTags(session, tagIDs: (session.tags ?? []).map(\.id) + [tag.id])
                }
            }
        } label: {
            addLabelChip
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .foregroundStyle(.secondary)
        .disabled(session == nil || addable.isEmpty)
        .task { if app.sessionTags.isEmpty { await app.loadSessionTags() } }
    }

    private func labelChip(_ tag: SessionTag) -> some View {
        HStack(spacing: 4) {
            Circle().fill(Color(tagHex: tag.color)).frame(width: 7, height: 7)
            Text(tag.name).font(.orbitLabel)
            Button {
                guard let session else { return }
                app.setSessionTags(session, tagIDs: (session.tags ?? []).map(\.id).filter { $0 != tag.id })
            } label: {
                Image(systemName: "xmark").font(.orbitMeta)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Remove \(tag.name)")
        }
        .padding(.horizontal, 10).padding(.vertical, 4)
        .overlay(Capsule().strokeBorder(Color.secondary.opacity(0.3)))
    }

    private var publicURL: URL? {
        guard let token = model.shareLink?.token, let base = app.baseURL else { return nil }
        return base.appendingPathComponent("s").appendingPathComponent(token)
    }

    // MARK: Environment

    private var environmentSection: some View {
        Section {
            machineRow
            if let dir = SessionSettingsPanel.workingDirectory(sessionID: sessionID, branch: session?.branch,
                                                               workspaceDir: model.currentMachine?.workDir ?? model.detail?.workspace?.workDir) {
                LabeledContent {
                    Text(dir.path)
                        .font(.orbitMono)
                        .lineLimit(1)
                        .truncationMode(.head)
                        .help(dir.path)
                } label: {
                    Text(SessionSettingsPanel.workingDirectory)
                    Text(dir.hint)
                }
                .contextMenu { copyButton(dir.path) }
            }
            if let settings = model.settings {
                Picker(selection: Binding(
                    get: { model.compactAt },
                    set: { size in Task { await model.setCompactAt(size) } })) {
                    ForEach(SessionSettingsPanel.compactOptions(current: model.compactAt)) { option in
                        Text(option.label).tag(option.value)
                    }
                } label: {
                    Text(SessionSettingsPanel.compactAt)
                    if column { Text(SessionSettingsPanel.compactAtHint) }
                }
                .pickerStyle(.menu)
                if column {
                    columnVariables(settings)
                } else {
                    NavigationLink(value: SessionSettingsRoute.variables) {
                        LabeledContent(SessionSettingsPanel.variables,
                                       value: SessionSettingsPanel.variablesCount(settings))
                    }
                }
                if model.restartBanner != nil {
                    SessionRestartBanner(model: model)
                }
            } else if let error = model.loadError {
                Text(error).foregroundStyle(.secondary)
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        } header: {
            groupHeader(SessionSettingsPanel.environmentGroup, note: SessionSettingsPanel.environmentNote)
        }
    }

    // MARK: Notifications

    @ViewBuilder private var notificationsSection: some View {
        if let settings = model.settings {
            Section {
                // What following Settings means: the account's switch for a finished session (absent is on);
                // there is no account switch for being needed, so following Settings notifies.
                notifyPicker(SessionSettingsPanel.whenSessionFinishes, hint: nil, settings.notifyTurnFinished,
                             inherited: app.user?.preferences?.notifySessionFinished != false) { value in
                    Task { await model.setNotifyTurnFinished(value) }
                }
                notifyPicker(SessionSettingsPanel.whenItNeedsYou, hint: SessionSettingsPanel.whenItNeedsYouHint,
                             settings.notifyNeedsYou, inherited: true) { value in
                    Task { await model.setNotifyNeedsYou(value) }
                }
                Toggle(isOn: Binding(get: { settings.muted }, set: { on in Task { await model.setMuted(on) } })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(SessionSettingsPanel.mute)
                        Text(SessionSettingsPanel.muteNote)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(.secondary)
                    }
                }
            } header: {
                groupHeader(SessionSettingsPanel.notificationsGroup, note: SessionSettingsPanel.notificationsNote)
            }
        }
    }

    private func notifyPicker(_ title: String, hint: String?, _ value: SessionNotifyOverride, inherited: Bool,
                              set: @escaping (SessionNotifyOverride) -> Void) -> some View {
        Picker(selection: Binding(get: { value }, set: set)) {
            ForEach(SessionNotifyOverride.allCases, id: \.self) { option in
                Text(column ? SessionSettingsPanel.notifyLabel(option, inherited: inherited)
                            : SessionSettingsPanel.notifyLabel(option)).tag(option)
            }
        } label: {
            Text(title)
            if column, let hint { Text(hint) }
        }
        .pickerStyle(.menu)
    }

    // MARK: the column's variables, in place (web `.ss-env`)

    @ViewBuilder private func columnVariables(_ settings: SessionSettingsValues) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(SessionSettingsPanel.variables)
            ForEach(SessionSettingsPanel.inheritedRows(settings)) { row in
                HStack(spacing: 8) {
                    Text(row.key).font(.orbitMono).foregroundStyle(.secondary)
                    Text(row.value)
                        .font(.orbitMono)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .help(row.value)
                    Spacer(minLength: 4)
                    Text(SessionSettingsPanel.workspaceTag).font(.orbitMeta).foregroundStyle(.tertiary)
                }
            }
            ForEach(SessionSettingsPanel.ownRows(settings)) { row in
                SessionVariableField(model: model, name: row.key, value: row.value)
            }
            if addingVariable {
                SessionNewVariableRow(model: model) { addingVariable = false }
            } else {
                Button { addingVariable = true } label: {
                    Label(SessionSettingsPanel.addVariableRow, systemImage: "plus").font(.orbitLabel)
                }
                .buttonStyle(.borderless)
            }
        }
    }

    @ViewBuilder private var machineRow: some View {
        if let runnerName {
            if model.offersMachinePicker && !model.moving && !column {
                NavigationLink(value: SessionSettingsRoute.machine) {
                    LabeledContent {
                        machineValue(runnerName)
                    } label: {
                        machineLabel
                    }
                }
            } else {
                LabeledContent {
                    if model.moving {
                        HStack {
                            ProgressView().controlSize(.small)
                            Text(SessionSettingsPanel.moving)
                        }
                    } else if model.offersMachinePicker {
                        Button { showingMachines = true } label: {
                            machineValue(runnerName, chevron: "chevron.down")
                        }
                        .popover(isPresented: $showingMachines, arrowEdge: .bottom) {
                            SessionMachinePicker(model: model, column: true)
                                .frame(width: 300)
                        }
                    } else {
                        machineValue(runnerName)
                    }
                } label: {
                    machineLabel
                }
            }
            if let error = model.moveError {
                Text(error).foregroundStyle(.red)
            }
        }
    }

    @ViewBuilder private var machineLabel: some View {
        Text(SessionSettingsPanel.machine)
        if let destination = model.movingTo {
            Text(SessionSettingsPanel.movingTo(destination))
        } else if let source = model.movedFrom {
            Text(SessionSettingsPanel.movedFrom(source))
        } else {
            Text(model.moveTargets?.machines.count == 1
                 ? SessionSettingsPanel.onlyMachine : SessionSettingsPanel.machineHint)
        }
    }

    private func machineValue(_ name: String, chevron: String? = nil) -> some View {
        HStack(spacing: 6) {
            MachineStatusDot(online: model.currentMachine?.runnerOnline)
            Text(name)
            if let chevron { Image(systemName: chevron).font(.orbitLabel) }
        }
    }

    // MARK: Info

    private var runnerName: String? {
        if let current = model.currentMachine { return current.runnerName }
        guard let ref = model.detail?.assignedRunner, let name = ref.name else { return nil }
        return RunnerPageFormat.isManaged(ref.id, managedRunnerID: ManagedRunnerIdentity.runnerID)
            ? RunnerPageCopy.MANAGED_RUNNER_LABEL : name
    }

    private var infoSection: some View {
        Section {
            let engine = session?.engine
            if let label = SessionSettingsPanel.engineLabel(engine, version: model.detail?.engineVersion) {
                LabeledContent(SessionSettingsPanel.engine, value: label)
            }
            if let account = accountLabel {
                LabeledContent(SessionSettingsPanel.account, value: account)
            }
            if let branch = session?.branch, !branch.isEmpty {
                LabeledContent(SessionSettingsPanel.branch) {
                    Text(branch).font(.orbitMono).lineLimit(1).truncationMode(.tail)
                }
                .contextMenu { copyButton(branch) }
            }
            if let created = SessionSettingsPanel.created(session?.createdAt) {
                LabeledContent(SessionSettingsPanel.created, value: created)
            }
            if let usage = model.detail?.usage {
                LabeledContent {
                    Text(SessionSettingsPanel.tokensTotal(usage))
                } label: {
                    Text(SessionSettingsPanel.tokens)
                    Text(SessionSettingsPanel.tokensSplit(usage))
                }
                LabeledContent {
                    Text(SessionSettingsPanel.cost(usage))
                } label: {
                    Text(SessionSettingsPanel.cost)
                    Text(SessionSettingsPanel.turns(usage))
                }
            }
            idRow(SessionSettingsPanel.sessionID, PublicID.toPublic(sessionID))
            if let runtime = session?.runtimeSessionId, !runtime.isEmpty {
                idRow(SessionSettingsPanel.engineSession, runtime, keep: 8)
            }
        } header: {
            Text(SessionSettingsPanel.infoGroup)
        } footer: {
            Text(SessionSettingsPanel.copyHint)
        }
    }

    private var accountLabel: String? {
        guard let session else { return nil }
        let engine = session.engine
        let accountID: String? = switch engine {
        case "claude": session.claudeAccount
        case "codex": session.codexAccount
        case "kimi": session.kimiAccount
        case "antigravity": session.antigravityAccount
        case "cursor": session.cursorAccount
        default: nil
        }
        let accounts = model.detail?.assignedRunner?.engines?.first { $0.engine == engine }?.accounts
        return SessionSettingsPanel.accountLabel(engine: engine, provider: session.provider, accountID: accountID,
                                                 accounts: accounts, poolLogin: session.poolCodexLogin?.email)
    }

    private func idRow(_ title: String, _ id: String, keep: Int = 12) -> some View {
        LabeledContent(title) {
            Text(SessionSettingsPanel.shortID(id, keep: keep)).font(.orbitMono)
        }
        .contentShape(Rectangle())
        .contextMenu { copyButton(id) }
    }

    private func copyButton(_ value: String) -> some View {
        Button { copy(value, toast: SessionSettingsPanel.idCopied) } label: {
            Label(SessionSettingsPanel.copyID, systemImage: "doc.on.doc")
        }
    }

    private func copy(_ value: String, toast: String) {
        PlatformPasteboard.copyString(value)
        app.showToast(toast)
    }

    private func groupHeader(_ title: String, note: String) -> some View {
        HStack {
            Text(title)
            Spacer()
            Text(note).textCase(nil)
        }
    }
}

/// The yellow banner a pending restart puts under Environment and on the Variables page (③): Restart
/// on an idle engine, Restart after this turn while one runs, nothing to press once it is queued.
struct SessionRestartBanner: View {
    let model: SessionSettingsModel

    var body: some View {
        if let banner = model.restartBanner {
            VStack(alignment: .leading, spacing: 6) {
                Text(banner.title).fontWeight(.semibold)
                Text(banner.body).font(.orbitSubtext)
                if let button = banner.button {
                    Button {
                        Task { await model.restart() }
                    } label: {
                        Text(button).frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(model.restarting)
                    .padding(.top, 4)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.yellow.opacity(0.15), in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.yellow.opacity(0.45)))
        }
    }
}

/// Variables (③): the session's own, editable — tap to edit, swipe left (or right-click) to delete,
/// Add — then the restart banner, then the workspace's, grey and read-only.
struct SessionVariablesPage: View {
    let model: SessionSettingsModel
    @State private var editing: VariableEdit?

    var body: some View {
        let settings = model.settings ?? SessionSettingsValues()
        List {
            Section(SessionSettingsPanel.thisSession) {
                let rows = SessionSettingsPanel.sessionRows(settings)
                if rows.isEmpty {
                    Text(SessionSettingsPanel.noSessionVariables).foregroundStyle(.secondary)
                }
                ForEach(rows) { row in
                    Button { editing = VariableEdit(original: row.key, value: row.value) } label: {
                        variableRow(row, dim: false)
                    }
                    .buttonStyle(.plain)
                    .contextMenu {
                        Button(role: .destructive) { Task { await model.removeVariable(row.key) } } label: {
                            Label(SessionSettingsPanel.delete, systemImage: "trash")
                        }
                    }
                }
                .onDelete { offsets in
                    let keys = offsets.map { rows[$0].key }
                    Task { for key in keys { await model.removeVariable(key) } }
                }
            }
            if model.restartBanner != nil {
                Section { SessionRestartBanner(model: model) }
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
            }
            Section {
                ForEach(SessionSettingsPanel.workspaceRows(settings)) { row in
                    variableRow(row, dim: true)
                }
            } header: {
                Text(SessionSettingsPanel.fromWorkspace)
            } footer: {
                Text(SessionSettingsPanel.variablesFootnote)
            }
        }
        #if os(macOS)
        .listStyle(.inset)
        #else
        .listStyle(.insetGrouped)
        #endif
        .navigationTitle(SessionSettingsPanel.variables)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button(SessionSettingsPanel.addVariable) { editing = VariableEdit(original: nil, value: "") }
            }
        }
        .sheet(item: $editing) { edit in
            SessionVariableEditor(model: model, edit: edit)
        }
    }

    private func variableRow(_ row: SessionSettingsPanel.VariableRow, dim: Bool) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.key).font(.orbitMono).foregroundStyle(dim ? .secondary : .primary)
                Text(row.replaced ? SessionSettingsPanel.replacedByThisSession : row.value)
                    .font(.orbitMonoFine)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            Spacer()
            if !dim, model.changedKeys.contains(row.key), model.settings?.envPendingRestart == true {
                Circle().fill(Color.orange).frame(width: 7, height: 7)
                    .accessibilityLabel("Waiting for a restart")
            }
        }
        .contentShape(Rectangle())
    }
}

struct VariableEdit: Identifiable {
    /// The name being edited; nil adds a new one.
    let original: String?
    let value: String
    var id: String { original ?? "__new__" }
}

private struct SessionVariableEditor: View {
    let model: SessionSettingsModel
    let edit: VariableEdit
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var value: String

    init(model: SessionSettingsModel, edit: VariableEdit) {
        self.model = model
        self.edit = edit
        _name = State(initialValue: edit.original ?? "")
        _value = State(initialValue: edit.value)
    }

    private var problem: String? { SessionSettingsPanel.nameProblem(name) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(SessionSettingsPanel.name, text: $name)
                        .font(.orbitMono)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.characters)
                        #endif
                    TextField(SessionSettingsPanel.value, text: $value, axis: .vertical)
                        .font(.orbitMono)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                } footer: {
                    if !name.isEmpty, let problem { Text(problem).foregroundStyle(.red) }
                }
            }
            .formStyle(.grouped)
            .navigationTitle(edit.original == nil ? SessionSettingsPanel.newVariable : SessionSettingsPanel.editVariable)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(SessionSettingsPanel.cancel) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(SessionSettingsPanel.save) {
                        Task {
                            await model.setVariable(name, value: value, replacing: edit.original)
                            dismiss()
                        }
                    }
                    .disabled(problem != nil)
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 380, minHeight: 220)
        #else
        .presentationDetents([.medium])
        #endif
    }
}

/// One of the session's own variables in the column: its value saves on Return or when the field is
/// left, Esc puts it back, the bin removes it (web `OwnVariable`).
private struct SessionVariableField: View {
    let model: SessionSettingsModel
    let name: String
    let value: String
    @State private var draft = ""
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: 8) {
            Text(name).font(.orbitMono)
            TextField(SessionSettingsPanel.value, text: $draft)
                .labelsHidden()
                .textFieldStyle(.roundedBorder)
                .font(.orbitMono)
                .autocorrectionDisabled()
                .focused($focused)
                .onSubmit(commit)
                #if os(macOS)
                .onKeyPress(.escape) {
                    draft = value
                    return .handled
                }
                #endif
                .accessibilityLabel("Value of \(name)")
            Button { Task { await model.removeVariable(name) } } label: {
                Image(systemName: "trash")
            }
            .buttonStyle(.borderless)
            .foregroundStyle(.secondary)
            .accessibilityLabel("Remove \(name)")
        }
        .onAppear { draft = value }
        .onChange(of: value) { _, next in if !focused { draft = next } }
        .onChange(of: focused) { _, isFocused in if !isFocused { commit() } }
    }

    private func commit() {
        guard draft != value else { return }
        Task { await model.setVariable(name, value: draft) }
    }
}

/// The row + Add variable opens: a name and a value, saved together on Return; Esc or × drops it.
private struct SessionNewVariableRow: View {
    @Environment(AppModel.self) private var app
    let model: SessionSettingsModel
    let onDone: () -> Void
    @State private var name = ""
    @State private var value = ""
    @FocusState private var nameFocused: Bool

    var body: some View {
        HStack(spacing: 8) {
            TextField("NAME", text: $name)
                .labelsHidden()
                .textFieldStyle(.roundedBorder)
                .font(.orbitMono)
                .autocorrectionDisabled()
                .focused($nameFocused)
                .accessibilityLabel("Variable name")
            TextField("value", text: $value)
                .labelsHidden()
                .textFieldStyle(.roundedBorder)
                .font(.orbitMono)
                .autocorrectionDisabled()
                .accessibilityLabel("Variable value")
            Button(action: onDone) { Image(systemName: "xmark") }
                .buttonStyle(.borderless)
                .foregroundStyle(.secondary)
                .accessibilityLabel(SessionSettingsPanel.cancel)
        }
        .onSubmit(commit)
        #if os(macOS)
        .onKeyPress(.escape) {
            onDone()
            return .handled
        }
        #endif
        .onAppear { nameFocused = true }
    }

    private func commit() {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        if trimmed.isEmpty { return onDone() }
        if let problem = SessionSettingsPanel.nameProblem(trimmed) {
            app.showToast(problem, tone: .error)
            return
        }
        Task { await model.setVariable(trimmed, value: value) }
        onDone()
    }
}

#if os(macOS)
/// The column's Name, where the Mac renames a session as the web does (docs/mocks/session-settings-column ④):
/// Return saves — even an unchanged name, which takes a project-managed title out of the project's hands —
/// Esc puts the name back, leaving the field saves a changed one. ⋯ Rename… focuses it.
private struct SessionNameField: View {
    @Environment(AppModel.self) private var app
    let sessionID: String
    @State private var draft = ""
    @State private var skipBlurSave = false
    @FocusState private var focused: Bool

    private var title: String { app.session(id: sessionID)?.title ?? "" }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(SessionSettingsPanel.nameField)
            TextField(SessionSettingsPanel.nameField, text: $draft)
                .labelsHidden()
                .textFieldStyle(.roundedBorder)
                .focused($focused)
                .onSubmit {
                    save(force: true)
                    skipBlurSave = true
                    focused = false
                }
                .onKeyPress(.escape) {
                    draft = title
                    skipBlurSave = true
                    focused = false
                    return .handled
                }
                .onChange(of: draft) { _, next in if next.count > 200 { draft = String(next.prefix(200)) } }
        }
        .onAppear {
            draft = title
            takeFocusIfAsked()
        }
        .onChange(of: title) { _, next in if !focused { draft = next } }
        .onChange(of: app.macSessionSettingsFocusName) { _, _ in takeFocusIfAsked() }
        .onChange(of: focused) { _, isFocused in
            guard !isFocused else { return }
            if skipBlurSave { skipBlurSave = false } else { save(force: false) }
        }
    }

    private func takeFocusIfAsked() {
        guard app.macSessionSettingsFocusName else { return }
        app.macSessionSettingsFocusName = false
        focused = true
    }

    private func save(force: Bool) {
        let next = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !next.isEmpty else { draft = title; return }
        if force || next != title { app.renameSession(sessionID, title: next) }
    }
}
#endif

private struct MachineStatusDot: View {
    let online: Bool?

    var body: some View {
        if let online {
            Circle()
                .fill(online ? Color.green : Color.secondary)
                .frame(width: 7, height: 7)
                .accessibilityHidden(true)
        }
    }
}

struct SessionMachinePicker: View {
    @Environment(AppModel.self) private var app
    let model: SessionSettingsModel
    let column: Bool
    @State private var destination: SessionMoveMachine?

    var body: some View {
        Group {
            if column {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) { choices }
                        .padding()
                }
                .frame(maxHeight: 420)
                .fixedSize(horizontal: false, vertical: true)
            } else {
                List {
                    Section {
                        choices
                    } header: {
                        if let name = model.detail?.workspace?.name {
                            Text("Machines in \(name)")
                        }
                    } footer: {
                        Text(SessionSettingsPanel.machinePickerFooter)
                    }
                }
                #if os(iOS)
                .listStyle(.insetGrouped)
                #endif
                .navigationTitle(SessionSettingsPanel.machine)
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
            }
        }
        .task { await model.refreshMachineTargets() }
        .alert(destination.map { SessionSettingsPanel.moveTitle($0.runnerName) } ?? "",
               isPresented: Binding(get: { destination != nil }, set: { if !$0 { destination = nil } }),
               presenting: destination) { machine in
            Button(SessionSettingsPanel.cancel, role: .cancel) {}
            Button(SessionSettingsPanel.move) { Task { await model.move(to: machine) } }
                .keyboardShortcut(.defaultAction)
        } message: { machine in
            let session = app.session(id: model.sessionID)
            Text(SessionSettingsPanel.moveMessage(from: model.currentMachine?.runnerName ?? "",
                                                  to: machine.runnerName, branch: model.moveTargets?.branch ?? session?.branch,
                                                  claude: session?.engine == "claude"
                                                      && model.currentMachine?.runnerId != machine.runnerId))
        }
    }

    @ViewBuilder private var choices: some View {
        if let reason = model.moveTargets?.machineReason {
            Text(reason).font(.orbitLabel).foregroundStyle(.secondary)
        }
        if let error = model.moveError {
            Text(error).foregroundStyle(.red)
        }
        if model.moving {
            ProgressView(SessionSettingsPanel.moving)
        }
        ForEach(model.moveTargets?.machines ?? []) { machine in
            machineRow(machine)
        }
    }

    @ViewBuilder private func machineRow(_ machine: SessionMoveMachine) -> some View {
        if machine.current {
            machineLabel(machine)
        } else {
            Button { destination = machine } label: { machineLabel(machine) }
                .buttonStyle(.plain)
                .disabled(!model.canMove(to: machine))
        }
    }

    private func machineLabel(_ machine: SessionMoveMachine) -> some View {
        HStack(spacing: 10) {
            MachineStatusDot(online: machine.runnerOnline)
            VStack(alignment: .leading, spacing: 3) {
                Text(machine.runnerName)
                if let status = SessionSettingsPanel.machineStatus(machine) {
                    Text(status).font(.orbitLabel).foregroundStyle(.secondary)
                }
                if !machine.current, model.moveTargets?.machineReason == nil, let reason = machine.reason {
                    Text(reason).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
            Spacer()
            if machine.current {
                Image(systemName: "checkmark")
                    .foregroundStyle(Color.accentColor)
                    .accessibilityHidden(true)
            }
        }
        .contentShape(Rectangle())
        .foregroundStyle(machine.current || model.canMove(to: machine) ? Color.primary : Color.secondary)
    }
}
