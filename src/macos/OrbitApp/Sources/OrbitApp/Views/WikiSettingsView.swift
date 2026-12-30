import SwiftUI
import OrbitKit

// Wiki settings (criterion 8, mock 20): which review mode the space runs in, whether Automatic sends
// spot checks, which workspaces are in the wiki (mock 38), the space's Wiki maintenance run, and moving the wiki to
// Trash, with the way to Trash under it (docs/mocks/wiki-trash) — pushed from the Wiki home's gear.
//
// The app's own settings form, not a new one: inset-grouped sections, a header and a footer each
// (`SettingsSheet.swift`). The sections are `WikiModeLogic.SettingsSection` in its order, which is the
// web page's (`WikiSettingsPage.tsx`); the modes are `WikiModeLogic.modes`; every word is
// `WikiModeCopy`'s. `WikiReviewModeCopyParityTests` holds both ends to that.
//
// The server executes the wiki (mock 35 ①②), so there is no provider to pick: the workspace is where the repository
// is read from, and while `GET /wiki/system-model`'s `executor` says the server executes the account's wiki,
// maintenance names the deployment's System model, read-only with its state, and one sentence says where the wiki's
// material goes. A read that does not say so — still loading, or a control plane from before it — draws neither.
//
// The form is shared (mock 41): Set up maintenance opens from here and from the home's setup card (`WikiSetUpSheet`),
// and Create wiki is the same form with its workspaces under their repositories (`WikiCreateSheet`).

/// Where a press on the settings page goes.
struct WikiSettingsActions {
    var setMode: (WikiReviewMode) -> Void = { _ in }
    /// A workspace, and whether it is to be in the wiki: a row's Toggle, and Add workspace's menu.
    var setWorkspace: (String, Bool) -> Void = { _, _ in }
    /// Set up… when maintenance is off, Edit… when it is on: the same sheet.
    var setUp: () -> Void = {}
    var turnOff: () -> Void = {}
    /// Move to Trash…, which asks first.
    var moveToTrash: () -> Void = {}
    /// The Trash row: Trash's page, pushed over this one.
    var openTrash: () -> Void = {}
    /// Check again and run now or Run now (false), or Use this folder once it was confirmed (true): docs/wiki-repo-tiers-design.md §7.3.
    var runNow: (Bool) -> Void = { _ in }
}

/// The settings page, drawn from the space as the server kept it.
struct WikiSettingsPage: View {
    @Environment(\.l10n) private var l10n
    let space: WikiSpace
    /// Who is in the wiki and who can be added; nil until it has been read.
    var workspaces: WikiSpaceWorkspaces? = nil
    /// A workspace's name and runner, by id, when this client holds the workspace.
    var workspaceLabel: (String) -> String? = { _ in nil }
    /// The System model while the read says the server executes the account's wiki; nil otherwise.
    var server: WikiSystemModelStatus? = nil
    /// How many wikis are in Trash: the Trash row under Move to Trash… while any is.
    var trashed = 0
    /// The space's health: what the maintenance card says of the last run's read (`WikiRepoCardLogic`); nil until read.
    var health: WikiSpaceHealth? = nil
    /// The moment the card's `checked 2h ago` is said from.
    var now = Date()
    var busy = false
    var actions = WikiSettingsActions()

    @State private var confirmingFolder = false

    private var mode: WikiReviewMode { WikiModeLogic.mode(of: space.settings) }
    private var repoCard: WikiRepoCard? { health.flatMap { WikiRepoCardLogic.card($0, now: now, l10n: l10n) } }
    /// Run now, while the card has nothing to set right and so draws no Check again and run now.
    private var runNow: WikiRunNow? { health.flatMap { WikiRepoCardLogic.runNow($0, now: now, l10n: l10n) } }
    private var maintenance: WikiMaintenanceSettings { space.settings?.maintenance ?? .default }

    var body: some View {
        #if os(macOS)
        MacWikiSettingsPage(space: space, workspaces: workspaces, workspaceLabel: workspaceLabel,
                            server: server, trashed: trashed, health: health, now: now, busy: busy, actions: actions)
        #else
        phoneBody
        #endif
    }

    private var phoneBody: some View {
        Form {
            Section {
                Text([space.slug, space.repoUrlNorm].compactMap { $0 }.joined(separator: " · "))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
                // The space sent itself back to a mode the owner did not choose: say when and why.
                if let fallback = WikiModeLogic.modeFallback(space.settings, l10n: l10n) {
                    fallbackBanner(fallback)
                        .listRowInsets(EdgeInsets())
                }
            }
            ForEach(WikiModeLogic.SettingsSection.allCases, id: \.self) { section in
                self.section(section)
            }
        }
        .navigationTitle(WikiModeCopy.settingsTitle(l10n))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .disabled(busy)
    }

    @ViewBuilder
    private func section(_ section: WikiModeLogic.SettingsSection) -> some View {
        switch section {
        case .reviewMode:
            Section {
                ForEach(WikiModeLogic.modes, id: \.self) { value in modeRow(value) }
            } header: {
                Text(section.title(l10n))
            } footer: {
                (Text(WikiModeCopy.floorsLead(l10n)).bold() + Text(" " + WikiModeCopy.floorsNote(l10n)))
            }
        case .workspaces:
            Section {
                if let workspaces {
                    if workspaces.workspaces.isEmpty {
                        Text(WikiModeCopy.workspacesEmpty(l10n)).foregroundStyle(.secondary)
                    }
                    ForEach(workspaces.workspaces) { row in workspaceRow(row) }
                    if !workspaces.addable.isEmpty { addWorkspaceMenu(workspaces.addable) }
                }
            } header: {
                Text(section.title(l10n))
            } footer: {
                VStack(alignment: .leading, spacing: 8) {
                    Text(WikiModeCopy.workspacesLead(l10n))
                    Text(space.repoUrlNorm == nil ? WikiModeCopy.workspacesJoinNoRepository(l10n) : WikiModeCopy.workspacesJoin(l10n))
                }
            }
        case .maintenance:
            Section {
                if maintenance.enabled {
                    if let card = repoCard { repoRows(card) }
                    LabeledContent(WikiModeCopy.status(l10n)) {
                        HStack(spacing: 5) {
                            Circle().fill(.green).frame(width: 7, height: 7)
                            Text(WikiModeCopy.on(l10n))
                        }
                    }
                    let place = maintenance.workspaceId.flatMap(workspaceLabel) ?? maintenance.workspaceId ?? "—"
                    LabeledContent(WikiModeCopy.repoFrom(l10n), value: place)
                    if let server {
                        LabeledContent(WikiModeCopy.model(l10n)) { WikiModelValue(model: server) }
                    }
                    LabeledContent(WikiModeCopy.dailyLimit(l10n), value: WikiModeCopy.runsADay(maintenance.dailyRunLimit, l10n: l10n))
                    LabeledContent(WikiModeCopy.lookback(l10n), value: WikiModeCopy.lookbackLabel(maintenance.lookbackDays, l10n: l10n))
                } else {
                    LabeledContent(WikiModeCopy.maintenanceName(l10n), value: WikiModeCopy.off(l10n))
                    Button(WikiModeCopy.setUp(l10n), action: actions.setUp)
                }
            } header: {
                Text(section.title(l10n))
            } footer: {
                if server != nil {
                    VStack(alignment: .leading, spacing: 8) {
                        if !maintenance.enabled { Text(WikiModeCopy.maintenanceNoteServer(l10n)) }
                        Text(WikiModeCopy.privacyNote(l10n))
                    }
                } else if !maintenance.enabled {
                    Text(WikiModeCopy.maintenanceNoteServer(l10n))
                }
            }
            if maintenance.enabled {
                Section {
                    Button(WikiModeCopy.maintenanceEdit(l10n) + "…", action: actions.setUp)
                    if let runNow {
                        Button(WikiRepoCardCopy.runNow(l10n)) { actions.runNow(false) }
                            .disabled(!runNow.canRun)
                        if let blocked = runNow.blocked {
                            Text(blocked)
                                .font(.orbitLabel)
                                .foregroundStyle(.secondary)
                        }
                    }
                    Button(WikiModeCopy.turnOff(l10n), role: .destructive, action: actions.turnOff)
                }
            }
        case .trash:
            Section {
                Button(WikiModeCopy.trashOpen(l10n), role: .destructive, action: actions.moveToTrash)
            } header: {
                Text(WikiModeLogic.SettingsSection.trash.title(l10n)).foregroundStyle(.red)
            } footer: {
                Text(WikiModeCopy.trashNote(l10n))
            }
            if trashed > 0 { trashRow }
        }
    }

    /// What the last run read and the ways to set it right (docs/wiki-repo-tiers-design.md §7.3, mock 44 ⑤): the tag and
    /// the sentence with when it was checked, then Check again and run now — off with its reason when the day is used up
    /// or a run is under way — Change workspace…, which opens the same sheet as Edit…, and Use this folder, asked once.
    @ViewBuilder
    private func repoRows(_ card: WikiRepoCard) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(card.tag)
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(repoTint(card.tone))
            Text(card.line)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        Button(WikiRepoCardCopy.checkAndRun(l10n)) { actions.runNow(false) }
            .disabled(!card.canRun)
        Button(WikiRepoCardCopy.changeWorkspace(l10n), action: actions.setUp)
        if card.useFolder {
            Button(WikiRepoCardCopy.useFolder(l10n)) { confirmingFolder = true }
                .disabled(!card.canRun)
                .orbitConfirmation(WikiRepoCardCopy.useFolderTitle(l10n), isPresented: $confirmingFolder) {
                    Button(WikiRepoCardCopy.useFolder(l10n)) { actions.runNow(true) }
                    Button(WikiModeCopy.cancel(l10n), role: .cancel) {}
                } message: {
                    Text(WikiRepoCardCopy.useFolderNote(l10n))
                }
        }
        if let blocked = card.blocked {
            Text(blocked)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
        }
    }

    private func repoTint(_ tone: WikiRepoCard.Tone) -> Color {
        switch tone {
        case .muted: return .secondary
        case .warn: return .orange
        case .error: return .red
        }
    }

    /// Trash, with how many wikis it holds, the way a row that opens a page reads: a press pushes it over this one.
    private var trashRow: some View {
        Section {
            Button(action: actions.openTrash) {
                LabeledContent {
                    HStack(spacing: 6) {
                        Text(WikiModeCopy.trashRowCount(trashed, l10n: l10n))
                        Image(systemName: "chevron.forward")
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(.tertiary)
                    }
                } label: {
                    Text(WikiModeCopy.trashPageTitle(l10n))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    /// One mode: its name (Tiered tagged default) and its sentence, ticked on the right when it is the
    /// space's — the system's own single-choice list.
    private func modeRow(_ value: WikiReviewMode) -> some View {
        Button {
            if value != mode { actions.setMode(value) }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(WikiModeCopy.modeLabel(value, l10n: l10n)).foregroundStyle(Color.primary)
                        if value == WikiModeLogic.defaultMode {
                            Text(WikiModeCopy.modeDefault(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
                        }
                    }
                    Text(WikiModeCopy.modeNote(value, l10n: l10n))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                if value == mode {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(value == mode ? .isSelected : [])
    }

    /// One workspace: its name over its machine, and the switch that says whether it is in the wiki. One left
    /// out stays on the list, greyed, and says it will not come back by itself.
    private func workspaceRow(_ row: WikiSpaceWorkspaceRow) -> some View {
        Toggle(isOn: Binding(get: { row.inWiki }, set: { actions.setWorkspace(row.id, $0) })) {
            VStack(alignment: .leading, spacing: 3) {
                Text(row.name).foregroundStyle(row.inWiki ? Color.primary : Color.secondary)
                if let runner = row.runner {
                    Text(runner).font(.orbitLabel).foregroundStyle(.secondary)
                }
                if !row.inWiki {
                    Text(WikiModeCopy.workspaceLeftOut(l10n))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    /// The workspaces with no repository, in the system's menu: a press adds the one picked, at once. A Button with
    /// two Texts is how a menu row gets a grey subtitle.
    private func addWorkspaceMenu(_ addable: [WikiSpaceWorkspaceRow]) -> some View {
        OrbitMenu(align: .leading, minWidth: 240) {
            OrbitMenuSection(WikiModeCopy.addWorkspaceGroup(l10n)) {
                for row in addable {
                    OrbitMenuAction(row.name, subtitle: row.runner) {
                        actions.setWorkspace(row.id, true)
                    }
                }
            }
        } label: { _ in
            Text(WikiModeCopy.addWorkspace(l10n))
                #if os(iOS)
                // A menu in a form takes a press on its label alone: the label is the whole row, as a Button row is.
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                #else
                .font(.orbitListTitle)
                .foregroundStyle(OrbitTokens.Palette.brand)
                #endif
        }
    }

    private func fallbackBanner(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
            Text(text)
                .font(.orbitLabel)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(wikiAmberWash)
    }
}

/// The System model as the settings page names it, read-only: its name over its state in its colour.
struct WikiModelValue: View {
    @Environment(\.l10n) private var l10n
    let model: WikiSystemModelStatus

    var body: some View {
        VStack(alignment: .trailing, spacing: 2) {
            Text(WikiRunsCopy.systemModelLabel(model.model, l10n: l10n))
            WikiModelStateText(model: model).font(.orbitLabel)
        }
    }
}

/// What the form writes: where the repository is read from, how many runs a day, and how far back the first one reads —
/// a pick, and the days `Last … days` reads. `workspaceID` is the workspace picked, nil until one is.
struct WikiMaintenanceChoice: Equatable {
    var workspaceID: String?
    var dailyRunLimit: Int
    var lookback: WikiModeLogic.LookbackChoice
    var lookbackDays: Int
}

extension WikiMaintenanceChoice {
    /// The form's fields as a space's settings hold them, with no workspace picked yet.
    init(_ settings: WikiMaintenanceSettings) {
        self.init(workspaceID: nil, dailyRunLimit: settings.dailyRunLimit,
                  lookback: WikiModeLogic.lookbackChoice(settings.lookbackDays),
                  lookbackDays: WikiModeLogic.lookbackDaysOffered(settings.lookbackDays))
    }

    /// What it sends, maintenance on. `.some`: all of history is sent as null, which is a value, not a key left out.
    var maintenance: WikiMaintenanceUpdate {
        WikiMaintenanceUpdate(enabled: true, workspaceId: workspaceID, dailyRunLimit: dailyRunLimit,
                              lookbackDays: .some(WikiModeLogic.lookbackDays(lookback, days: lookbackDays)))
    }
}

/// The form of Set up maintenance and Create wiki (mock 20 ②, 35 ②, 39): the workspace the repository is read from, the
/// System model read-only, the daily limit and the look-back — then the answer. A sheet form: Cancel on the left, the
/// answer on the right; it ends on where the wiki's material goes, and a refusal stays here and says why.
struct WikiMaintenanceForm: View {
    @Environment(\.l10n) private var l10n
    let title: String
    /// The sentence over the fields.
    let note: String
    /// The answer: Turn on, Save or Create.
    let submitLabel: String
    /// The workspaces offered: one group with no name, a group a repository, or the folder workspaces under No repository.
    let groups: [WikiStartLogic.WorkspaceGroup]
    /// The workspace the form stands on until one is picked (`WikiStartLogic.opensOn`), which moves as the reads come in.
    let opensOn: String?
    let initial: WikiMaintenanceChoice
    /// The System model while the read says the server executes the account's wiki; nil otherwise.
    let server: WikiSystemModelStatus?
    /// The line under the picker, for the workspace it stands on.
    let workspaceNote: (WikiStartLogic.WorkspaceChoice?) -> String
    /// The write: nil once it landed and the sheet can close, else the refusal, which stays here.
    let submit: (WikiMaintenanceChoice) async -> String?
    /// The settings' probe of the workspace the form stands on (§7.3); nil where nothing is asked (Create wiki).
    let probe: ((String) async -> WikiRepoProbeAnswer?)?

    @Environment(\.dismiss) private var dismiss
    @State private var choice: WikiMaintenanceChoice
    @State private var saving = false
    @State private var refusal: String?
    @State private var probed: WikiRepoProbeAnswer?
    @State private var probing = false

    init(title: String, note: String, submitLabel: String, groups: [WikiStartLogic.WorkspaceGroup], opensOn: String?,
         initial: WikiMaintenanceChoice, server: WikiSystemModelStatus? = nil,
         workspaceNote: @escaping (WikiStartLogic.WorkspaceChoice?) -> String,
         probe: ((String) async -> WikiRepoProbeAnswer?)? = nil,
         submit: @escaping (WikiMaintenanceChoice) async -> String?) {
        self.title = title
        self.note = note
        self.submitLabel = submitLabel
        self.groups = groups
        self.opensOn = opensOn
        self.initial = initial
        self.server = server
        self.workspaceNote = workspaceNote
        self.probe = probe
        self.submit = submit
        _choice = State(initialValue: initial)
    }

    /// The workspace the form stands on: the one picked, else the one it opens on.
    private var chosen: String? { choice.workspaceID ?? opensOn }

    /// What may be picked: a repository that has a wiki is listed, greyed, and not offered (design §3.4), and so is a
    /// folder workspace already in a wiki in use.
    private var offeredIDs: Set<String> {
        Set(groups.filter { !$0.hasWiki }.flatMap { group in
            group.choices.filter { !group.greyedIDs.contains($0.id) }.map(\.id)
        })
    }

    private var chosenChoice: WikiStartLogic.WorkspaceChoice? {
        groups.flatMap(\.choices).first { $0.id == chosen }
    }

    /// A workspace a row: a menu holds one line, so `offline` is said in it.
    private func options(_ choices: [WikiStartLogic.WorkspaceChoice]) -> some View {
        ForEach(choices) { workspace in
            Text(WikiStartLogic.optionLabel(workspace, l10n: l10n)).tag(Optional(workspace.id))
        }
    }

    /// A repository that has a wiki in use: its workspaces greyed under the repository and `Has a wiki`, none of
    /// them pickable.
    private func greyed(_ choices: [WikiStartLogic.WorkspaceChoice]) -> some View {
        ForEach(choices) { workspace in
            Text(WikiStartLogic.optionLabel(workspace, l10n: l10n))
                .foregroundStyle(.secondary)
                .tag(Optional(workspace.id))
                .selectionDisabled()
                .disabled(true)
        }
    }

    /// Folder workspaces: one already in a wiki in use is greyed and cannot be picked; the rest are offered.
    private func folderOptions(_ group: WikiStartLogic.WorkspaceGroup) -> some View {
        ForEach(group.choices) { workspace in
            if group.greyedIDs.contains(workspace.id) {
                Text(WikiStartLogic.optionLabel(workspace, l10n: l10n))
                    .foregroundStyle(.secondary)
                    .tag(Optional(workspace.id))
                    .selectionDisabled()
                    .disabled(true)
            } else {
                Text(WikiStartLogic.optionLabel(workspace, l10n: l10n)).tag(Optional(workspace.id))
            }
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker(WikiModeCopy.repoFrom(l10n), selection: Binding(get: { chosen }, set: { id in
                        if let id, offeredIDs.contains(id) { choice.workspaceID = id }
                    })) {
                        if chosen == nil { Text(WikiModeCopy.noWorkspace(l10n)).tag(String?.none) }
                        ForEach(groups) { group in
                            if let repository = group.repository, group.hasWiki {
                                Section("\(repository) · \(WikiStartCopy.hasAWiki(l10n))") { greyed(group.choices) }
                            } else if let repository = group.repository {
                                Section(repository) { options(group.choices) }
                            } else if group.noRepository {
                                Section(WikiStartCopy.createNoRepository(l10n)) { folderOptions(group) }
                            } else {
                                options(group.choices)
                            }
                        }
                    }
                    .pickerStyle(.menu)
                } header: {
                    VStack(alignment: .leading, spacing: 12) {
                        #if os(macOS)
                        // A Mac sheet draws no navigation title.
                        Text(title)
                            .font(.headline)
                            .textCase(nil)
                        #endif
                        Text(note)
                            .font(.orbitLabel)
                            .textCase(nil)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(WikiModeCopy.repoFrom(l10n))
                    }
                } footer: {
                    VStack(alignment: .leading, spacing: 8) {
                        if probe != nil, chosen != nil {
                            WikiProbeAnswerView(answer: probed, checking: probing)
                        }
                        Text(workspaceNote(chosenChoice))
                    }
                }
                .task(id: chosen) {
                    guard let probe, let chosen else { return }
                    probed = nil
                    probing = true
                    let answer = await probe(chosen)
                    guard !Task.isCancelled else { return }
                    probed = answer
                    probing = false
                }
                if let server {
                    // Set by the deployment: shown, never picked, and nothing here writes a provider.
                    Section {
                        LabeledContent(WikiModeCopy.model(l10n)) { WikiModelValue(model: server) }
                    } header: {
                        Text(WikiModeCopy.model(l10n))
                    } footer: {
                        Text(WikiModeCopy.modelNote(l10n))
                    }
                }
                Section {
                    Stepper(value: $choice.dailyRunLimit, in: WikiMaintenanceSettings.dailyRunLimitRange) {
                        Text(WikiModeCopy.runsADay(choice.dailyRunLimit, l10n: l10n))
                    }
                } header: {
                    Text(WikiModeCopy.dailyLimit(l10n))
                } footer: {
                    Text(WikiModeCopy.dailyLimitNote(l10n))
                }
                Section {
                    Picker(WikiModeCopy.lookback(l10n), selection: $choice.lookback) {
                        ForEach(WikiModeLogic.LookbackChoice.allCases, id: \.self) { pick in
                            Text(WikiModeCopy.lookbackLabel(WikiModeLogic.lookbackDays(pick, days: choice.lookbackDays), l10n: l10n)).tag(pick)
                        }
                    }
                    .pickerStyle(.menu)
                    if choice.lookback == .days {
                        Stepper(value: $choice.lookbackDays, in: 1...WikiMaintenanceSettings.lookbackDaysRange.upperBound) {
                            Text(WikiModeCopy.lookbackLabel(choice.lookbackDays, l10n: l10n))
                        }
                    }
                } header: {
                    Text(WikiModeCopy.lookback(l10n))
                } footer: {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(WikiModeCopy.lookbackNote(l10n))
                        if server != nil { Text(WikiModeCopy.privacyNote(l10n)) }
                    }
                }
                if let refusal {
                    Section { Text(refusal).foregroundStyle(.red) }
                }
            }
            // A Mac form lays its rows out in columns unless told otherwise.
            .formStyle(.grouped)
            .navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(WikiModeCopy.cancel(l10n)) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(submitLabel) {
                        saving = true
                        var answer = choice
                        answer.workspaceID = chosen
                        Task {
                            refusal = await submit(answer)
                            saving = false
                            if refusal == nil { dismiss() }
                        }
                    }
                    .disabled(saving || chosen == nil || probed?.canTurnOn == false)
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 560)
        #endif
    }
}

/// Set up maintenance, wherever it opens: Wiki settings' Set up… and Edit…, and the first step of the home's setup card
/// (mock 41 ⑤).
///
/// THE WORKSPACES ARE THIS WIKI'S: a wiki describes one repository, so only its own are offered — the Workspaces
/// section's read — the one the reader came from picked for them when its runner is up (`WikiStartLogic.opensOn`). The
/// plan is read again after the write: turning maintenance on is what moves the card to its second step.
struct WikiSetUpSheet: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let wiki: WikiModel
    let space: WikiSpace

    var body: some View {
        let current = space.settings?.maintenance ?? .default
        let offered = WikiStartLogic.setUpOffered(model.wikiWorkspaceChoices, members: wiki.spaceWorkspaces[space.id],
                                                  current: current.workspaceId)
        WikiMaintenanceForm(title: WikiModeCopy.setUpTitle(l10n), note: WikiModeCopy.maintenanceNoteServer(l10n),
                            submitLabel: current.enabled ? WikiModeCopy.save(l10n) : WikiModeCopy.turnOn(l10n),
                            groups: [WikiStartLogic.WorkspaceGroup(repository: nil, choices: offered)],
                            opensOn: WikiStartLogic.opensOn(offered, current: current.workspaceId, from: wiki.fromWorkspaceID),
                            initial: WikiMaintenanceChoice(current), server: wiki.serverModel,
                            workspaceNote: { _ in WikiModeCopy.repoFromNote(l10n) },
                            probe: { workspaceID in await wiki.probeWorkspace(space, workspaceID: workspaceID) }) { choice in
            let answer = await wiki.updateSpace(space, WikiSpaceUpdate(maintenance: choice.maintenance))
            if answer == nil {
                await wiki.loadPlan()
                await wiki.loadSettingsHealth(space)
                model.showToast(WikiCopy.settingsSaved(l10n))
            }
            return answer
        }
        .task {
            await wiki.loadSystemModel()
            await wiki.loadSpaceWorkspaces(space)
        }
    }
}

/// Create wiki (mock 41 ⑨): the same form, its workspaces under their repositories, and those with none under
/// `No repository`. Choosing the workspace chooses what the wiki describes, so there is no second field. The server
/// makes the space, turns maintenance on and asks for the plan's first draft in the one request, which is what the
/// home then shows.
///
/// A REPOSITORY HAS ONE WIKI (docs/wiki-explicit-creation-design.md §3.4, board 46 part 5): one with a wiki in use stays
/// in the list, greyed as a group under `Has a wiki`, and cannot be picked; a folder workspace already in a wiki in
/// use is greyed the same way. A wiki made meanwhile elsewhere is the server's 409 WIKI_SPACE_EXISTS, whose message
/// the form shows. `workspaceID` opens it on that workspace (a WIKI_CREATE card's Change settings…) when it can be picked.
struct WikiCreateSheet: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let wiki: WikiModel
    var workspaceID: String? = nil
    /// After a wiki is made: a WIKI_CREATE card reads its requests again, which the server now answers DONE.
    var created: () async -> Void = {}

    var body: some View {
        let groups = WikiStartLogic.repositoryGroups(model.wikiWorkspaceChoices, wikis: wiki.spaces.map(\.repoUrlNorm))
        let inWiki = wiki.spaces.flatMap { $0.workspaceIds ?? [] }
        let folders = WikiStartLogic.folderChoices(model.wikiWorkspaceChoices, inWiki: inWiki)
        let offered = WikiStartLogic.createOffered(groups, folders: folders)
        WikiMaintenanceForm(title: WikiStartCopy.create(l10n), note: WikiStartCopy.createNote(l10n), submitLabel: WikiStartCopy.createAnswer(l10n),
                            groups: WikiStartLogic.createMenuGroups(groups, folders: folders),
                            opensOn: WikiStartLogic.opensOn(offered, current: WikiStartLogic.asked(offered, workspaceId: workspaceID),
                                                            from: wiki.fromWorkspaceID),
                            initial: WikiMaintenanceChoice(.default), server: wiki.serverModel,
                            workspaceNote: { WikiStartLogic.createWorkspaceNote($0, l10n: l10n) }) { choice in
            let picked = offered.first { $0.id == choice.workspaceID }
            guard let request = picked.flatMap({ WikiStartLogic.createRequest($0, maintenance: choice.maintenance) }) else { return nil }
            let refusal = await wiki.createSpace(request)
            if refusal == nil { await created() }
            return refusal
        }
        // The spaces are read again so a repository whose wiki was made elsewhere is greyed.
        .task {
            await wiki.loadSystemModel()
            await wiki.loadSpaces()
        }
    }
}

/// New wiki…'s form over whichever shell is showing, raised by the head picker's item.
struct WikiCreateHost: ViewModifier {
    let model: AppModel
    func body(content: Content) -> some View {
        content.sheet(isPresented: Binding(get: { model.wiki?.creating ?? false },
                                           set: { model.wiki?.creating = $0 })) {
            if let wiki = model.wiki { WikiCreateSheet(wiki: wiki) }
        }
    }
}

extension View {
    func wikiCreateHost(_ model: AppModel) -> some View { modifier(WikiCreateHost(model: model)) }
}

/// The screen: the space on the Wiki home, its settings page, and the Set up sheet.
struct WikiSettingsView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model

    @State private var settingUp = false
    @State private var notice: String?
    @State private var confirmingMove = false
    /// What Move to Trash's question counts, read with the page; nil until then, or when the read fails.
    @State private var trashEntries: Int?
    @State private var moveRefusal: String?

    var body: some View {
        if let wiki = model.wiki, let space = wiki.currentSpace {
            WikiSettingsPage(space: space, workspaces: wiki.spaceWorkspaces[space.id], workspaceLabel: { id in workspaceLabel(id) },
                             server: wiki.serverModel, trashed: wiki.trash.count, health: wiki.settingsHealth[space.id],
                             busy: wiki.busy, actions: actions(wiki, space))
                .task {
                    await wiki.loadSettingsHealth(space)
                    await wiki.loadSpaces()
                    await wiki.loadSystemModel()
                    await wiki.loadSpaceWorkspaces(space)
                }
                .task(id: space.id) { trashEntries = await wiki.entryCount(space) }
                .orbitConfirmation(WikiModeCopy.trashQuestion(name(of: space, in: wiki), l10n: l10n), isPresented: $confirmingMove) {
                    Button(WikiModeCopy.trashConfirm(l10n), role: .destructive) { moveToTrash(space, from: wiki) }
                    Button(WikiModeCopy.cancel(l10n), role: .cancel) {}
                } message: {
                    Text(WikiModeCopy.trashMessage(entries: trashEntries, documents: space.docs?.written ?? 0,
                                                   repository: space.repoUrlNorm, l10n: l10n))
                }
                .alert(WikiModeCopy.trashFailed(l10n), isPresented: Binding(get: { moveRefusal != nil }, set: { if !$0 { moveRefusal = nil } })) {
                    Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) { moveRefusal = nil }
                } message: {
                    Text(moveRefusal ?? "")
                }
                .sheet(isPresented: $settingUp) { WikiSetUpSheet(wiki: wiki, space: space) }
                .alert(WikiCopy.settingsSaveFailed(l10n), isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) {
                    Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) { notice = nil }
                } message: {
                    Text(notice ?? "")
                }
        } else {
            ProgressView()
        }
    }

    private func actions(_ wiki: WikiModel, _ space: WikiSpace) -> WikiSettingsActions {
        WikiSettingsActions(
            setMode: { mode in Task { finish(await wiki.updateSpace(space, WikiSpaceUpdate(reviewMode: mode))) } },
            setWorkspace: { id, inWiki in Task { finish(await wiki.setWorkspace(space, workspaceID: id, inWiki: inWiki)) } },
            setUp: { settingUp = true },
            turnOff: {
                Task { finish(await wiki.updateSpace(space, WikiSpaceUpdate(maintenance: WikiMaintenanceUpdate(enabled: false)))) }
            },
            moveToTrash: { confirmingMove = true },
            openTrash: { model.push(.wikiTrash) },
            runNow: { acceptFolder in
                Task {
                    if let refused = await wiki.runMaintenanceNow(space, acceptFolder: acceptFolder) {
                        notice = refused
                    } else {
                        model.showToast(WikiRepoCardCopy.runStarted(l10n))
                    }
                }
            })
    }

    private func name(of space: WikiSpace, in wiki: WikiModel) -> String {
        WikiSpaceLogic.names(wiki.spaces)[space.id] ?? space.title ?? space.slug
    }

    /// The page goes as soon as the wiki does, back to the one the Wiki opens now, or to its empty state.
    private func moveToTrash(_ space: WikiSpace, from wiki: WikiModel) {
        let said = WikiModeCopy.movedToTrash(name(of: space, in: wiki), l10n: l10n)
        Task {
            moveRefusal = await wiki.moveSpaceToTrash(space) {
                model.nav.pop()
                model.showToast(said)
            }
        }
    }

    private func workspaceLabel(_ id: String) -> String? {
        model.wikiWorkspaceLabel(id)
    }

    private func finish(_ answer: String?) {
        if let answer { notice = answer } else { model.showToast(WikiCopy.settingsSaved(l10n)) }
    }
}

/// The probe's answer under the workspace picker (mock 44 ⑤): green for git, purple for a folder, amber for a folder that
/// is not there, red for another repository's — Turn on is off then — grey when the runner could not be asked.
struct WikiProbeAnswerView: View {
    @Environment(\.l10n) private var l10n
    let answer: WikiRepoProbeAnswer?
    let checking: Bool

    private var tint: Color {
        switch answer?.tone {
        case "ok": return .green
        case "folder": return .purple
        case "paused": return .orange
        case "wrong": return .red
        default: return .secondary
        }
    }

    private var glyph: String {
        switch answer?.tone {
        case "ok": return "checkmark"
        case "folder": return "folder"
        case "paused", "wrong": return "exclamationmark.triangle"
        default: return "questionmark.circle"
        }
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: glyph)
            VStack(alignment: .leading, spacing: 2) {
                Text(answer?.title ?? (checking ? WikiRepoCardCopy.probeChecking(l10n) : WikiRepoCardCopy.probeFailed(l10n)))
                    .fontWeight(answer == nil ? .regular : .semibold)
                if let note = answer?.note { Text(note) }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .font(.orbitLabel)
        .foregroundStyle(tint)
        .padding(.vertical, 8)
        .padding(.horizontal, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
        .textCase(nil)
    }
}
