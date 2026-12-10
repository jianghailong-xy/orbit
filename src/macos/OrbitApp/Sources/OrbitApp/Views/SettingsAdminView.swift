import SwiftUI
import OrbitKit
#if os(macOS)
import UniformTypeIdentifiers
#endif

// Batch E (2/2): Settings (preferences + change password, on the current user) and the Admin
// user-management area (role-gated). SwiftUI is parse-checked only — verify on a Mac.

// MARK: - Settings

#if os(macOS)
/// macOS Settings: account info, theme/default permission preferences, session orchestration,
/// change-password, access tokens and the update channel, as one grouped form — in the Settings
/// window (⌘,) and in the main window's middle column. iOS presents Settings as a sheet with a list
/// and pages of its own instead (`SettingsSheet`), in the same words (`SettingsCopy`).
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @EnvironmentObject private var updater: UpdaterModel   // Sparkle; iOS updates via the App Store
    /// Drawn in the Settings window (⌘,) rather than the main window's middle column: a row that opens
    /// a page of the main window closes this one, so the page is what is left in front.
    var inSettingsWindow = false

    @State private var theme = "system"
    @State private var permMode: PermissionMode = .default
    /// The account's one orchestration switch. Absent on the server means on.
    @State private var orchestration = true
    /// The account's switch for suggested replies. Absent on the server means on.
    @State private var promptSuggestions = true
    /// The account's switch for session recaps. Absent on the server means on.
    @State private var recaps = true
    /// Settings › Translation: the account's switch (absent = off) and Your language.
    @State private var translation = false
    /// Settings › Prompt optimizer: the account's switch. Absent on the server means on.
    @State private var promptOptimizer = true
    @State private var translationLanguage: TranslationLanguage = .default
    @State private var translationAgentLanguage: TranslationLanguage = .agentDefault
    /// "Show both languages" (02-bilingual.png, mark A). Absent = off.
    @State private var bilingual = false
    @State private var loaded = false

    @State private var curPw = ""
    @State private var newPw = ""
    @State private var pwMessage: String?

    /// The account's name as it is being edited; written only by Save.
    @State private var name = ""
    @State private var choosingPhoto = false
    /// What the last photo or name write went wrong with, under the account's rows.
    @State private var accountMessage: String?

    /// The page the Mac's Settings sidebar chose (`SettingsMacSidebar`); nil shows every section, as the Settings window does.
    var macPage: SettingsMacPage? = nil

    var body: some View {
        form
        // The photo is cut to its middle square and scaled down here, then sent at once — a form
        // takes effect as it is used, as the web Profile page's photo does.
        .fileImporter(isPresented: $choosingPhoto, allowedContentTypes: [.image], onCompletion: photoChosen)
        .task { await model.accessTokens?.load() }
        .task { await model.runners?.load() }
        .onAppear(perform: loadPreferences)
        .onChange(of: name) { accountMessage = nil }
    }

    /// The chosen photo, sent as the account's avatar. Apart from `body`, as `loadPreferences` is:
    /// the release build could not type-check `body` with both closures inline.
    private func photoChosen(_ result: Result<URL, Error>) {
        guard case .success(let url) = result else { return }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let jpeg = NSImage(contentsOf: url)?.orbitAvatarJPEG() else {
            accountMessage = SettingsCopy.photoNotSaved("that file isn't an image this Mac can read")
            return
        }
        Task { accountMessage = await model.saveAvatar(jpeg) }
    }

    /// The form's controls, read once from the account's preferences when Settings first appears.
    private func loadPreferences() {
        guard !loaded else { return }
        loaded = true
        let p = model.user?.preferences
        theme = p?.theme ?? "system"
        // An unset preference is the server's floor (Auto), not Default — showing Default here
        // would name a mode the account isn't actually running.
        permMode = PermissionMode(rawValue: p?.defaultPermissionMode ?? "")
            ?? AgentDefaults.defaultPermissionMode
        orchestration = p?.enableOrchestration ?? true
        promptSuggestions = p?.suggestedReplies ?? true
        recaps = p?.showRecaps ?? true
        translation = !SessionTranslation.unavailable(model.user) && p?.translationEnabled == true
        promptOptimizer = !PromptOptimizer.unavailable(model.user) && PromptOptimizer.switchedOn(p)
        translationLanguage = SessionTranslation.language(p)
        translationAgentLanguage = SessionTranslation.agentLanguage(p)
        bilingual = p?.translationBilingual == true
        name = model.user?.name ?? ""
    }

    /// The form, with the account switches it writes the moment they flip. Apart from `body`, and each section a
    /// property of its own: the release build could not type-check `body` as one expression (v0.1.261-beta.10,
    /// run 43775274262).
    private var form: some View {
        Group {
            // The main window's General is the web's page of cards (New sessions, Translation, Orchestration); the
            // Settings window (⌘,) keeps every section in the one grouped form.
            if visiblePage == .general { generalPage } else { groupedForm }
        }
        // Persisted the moment it flips: the Save button lives in another section, and a capability
        // switch that looks set but was never written is the one kind of lie this screen cannot
        // afford.
        .onChange(of: orchestration) { saveOrchestration() }
        .onChange(of: promptSuggestions) { savePromptSuggestions() }
        .onChange(of: recaps) { saveRecaps() }
        .onChange(of: translation) { saveTranslation() }
        .onChange(of: promptOptimizer) { savePromptOptimizer() }
        .onChange(of: translationLanguage) { saveTranslationLanguage() }
        .onChange(of: translationAgentLanguage) { saveTranslationAgentLanguage() }
        .onChange(of: bilingual) { saveBilingual() }
        // Another client changed it: follow the account.
        .onChange(of: model.user?.preferences?.translationBilingual) { bilingual = model.user?.preferences?.translationBilingual == true }
    }

    private var groupedForm: some View {
        Form {
            accountSection.macPage(.profile, shown: visiblePage)
            machinesSection.macPage(.machines, shown: visiblePage)
            // Settings → GitHub (docs/github-workspace-design.md §8): the web's Integrations page, as groups of this form.
            GithubSettingsSections().macPage(.github, shown: visiblePage)
            preferencesSection.macPage(.general, shown: visiblePage)
            translationSection.macPage(.general, shown: visiblePage)
            orchestrationSection.macPage(.general, shown: visiblePage)
            passwordSection.macPage(.profile, shown: visiblePage)
            AccessTokensSection().macPage(.accessTokens, shown: visiblePage)
            updatesSection.macPage(.updates, shown: visiblePage)
        }
        .orbitRevealSurface()   // reveal the unified `orbitSurface` behind the grouped form
        .formStyle(.grouped)
        .settingsAnchorScroll()
        .navigationTitle("Settings")
    }

    // MARK: General, as the web's page (GeneralPage.tsx)

    /// Settings → General in the main window: the web's three cards, each row its title, its one line and its control,
    /// every change written as it is made (the web has no Save button here).
    private var generalPage: some View {
        SettingsMacPageBody {
            newSessionsCard
            translationCard
            orchestrationCard
        }
        .settingsAnchorScroll()
        .onChange(of: permMode) { saveDefaultPermission() }
    }

    private var newSessionsCard: some View {
        SettingsMacSection(title: SettingsMacCopy.newSessions) {
            SettingsMacCard {
                SettingsMacRow(title: SettingsMacCopy.defaultPermissionMode, description: SettingsMacCopy.defaultPermissionModeLine,
                               first: true) {
                    MacWebSelect(label: SettingsMacCopy.defaultPermissionMode,
                                 options: AgentDefaults.permissionModes.map { MacWebSelect<PermissionMode>.Option(value: $0, label: AgentDefaults.label($0)) },
                                 selection: $permMode, width: 200)
                }
                .settingRow("defaultPermissionMode")
                SettingsMacRow(title: SettingsCopy.suggestedReplies, description: SettingsMacCopy.suggestedRepliesLine) {
                    SettingsMacSwitch(label: SettingsCopy.suggestedReplies, isOn: $promptSuggestions)
                }
                .settingRow("promptSuggestions")
                SettingsMacRow(title: PromptOptimizerCopy.title, description: PromptOptimizerCopy.hint) {
                    SettingsMacSwitch(label: PromptOptimizerCopy.title, isOn: $promptOptimizer)
                        .accessibilityIdentifier(PromptOptimizerCopy.toggleIdentifier)
                        .disabled(PromptOptimizer.unavailable(model.user))
                }
                .settingRow("promptOptimizer")
                if PromptOptimizer.unavailable(model.user) {
                    generalNotice(PromptOptimizerCopy.unavailable)
                }
                SettingsMacRow(title: SettingsCopy.sessionRecaps, description: SettingsMacCopy.sessionRecapsLine) {
                    SettingsMacSwitch(label: SettingsCopy.sessionRecaps, isOn: $recaps)
                }
                .settingRow("recaps")
            }
        }
    }

    private var translationCard: some View {
        let unavailable = SessionTranslation.unavailable(model.user)
        let languages = TranslationLanguage.allCases.map { MacWebSelect<TranslationLanguage>.Option(value: $0, label: $0.name) }
        return SettingsMacSection(title: TranslationCopy.title) {
            SettingsMacCard {
                SettingsMacRow(title: TranslationCopy.translateConversations,
                               description: TranslationCopy.translateConversationsHint(translationAgentLanguage), first: true) {
                    SettingsMacSwitch(label: TranslationCopy.translateConversations, isOn: $translation)
                        .accessibilityIdentifier(TranslationCopy.toggleIdentifier)
                        .disabled(unavailable)
                }
                .settingRow("translationEnabled")
                if unavailable {
                    generalNotice(TranslationCopy.unavailable)
                }
                SettingsMacRow(title: TranslationCopy.yourLanguage, description: TranslationCopy.yourLanguageHint) {
                    MacWebSelect(label: TranslationCopy.yourLanguage, options: languages, selection: $translationLanguage, width: 200)
                        .accessibilityIdentifier(TranslationCopy.languageIdentifier)
                        .disabled(unavailable)
                }
                .settingRow("translationLanguage")
                SettingsMacRow(title: TranslationCopy.agentsWorkIn, description: TranslationCopy.agentsWorkInHint) {
                    MacWebSelect(label: TranslationCopy.agentsWorkIn, options: languages, selection: $translationAgentLanguage,
                                 width: 200)
                        .accessibilityIdentifier(TranslationCopy.agentLanguageIdentifier)
                        .disabled(unavailable)
                }
                .settingRow("translationAgentLanguage")
                // Only while translation is on (mark A).
                if !unavailable && translation {
                    SettingsMacRow(title: TranslationCopy.showBothLanguages) {
                        SettingsMacSwitch(label: TranslationCopy.showBothLanguages, isOn: $bilingual)
                            .accessibilityIdentifier(TranslationCopy.bilingualIdentifier)
                    }
                    .settingRow("translationBilingual")
                }
            }
            Text(TranslationCopy.bilingualFootnote + " " + TranslationCopy.footnote)
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var orchestrationCard: some View {
        SettingsMacSection(title: SettingsMacCopy.orchestration) {
            SettingsMacCard {
                SettingsMacRow(title: SettingsCopy.letSessionsOrchestrate, description: SettingsMacCopy.letSessionsOrchestrateLine,
                               first: true) {
                    SettingsMacSwitch(label: SettingsCopy.letSessionsOrchestrate, isOn: $orchestration)
                }
                .settingRow("enableOrchestration")
            }
        }
    }

    /// The web's `.settings-translation-notice`: an amber line inside the card, under the row it is about.
    private func generalNotice(_ text: String) -> some View {
        Text(text)
            .font(.orbitNote)
            .foregroundStyle(ProjectPalette.warningInk)
            .fixedSize(horizontal: false, vertical: true)
            .orbitAmberNotice()
            .padding(.bottom, 12)
    }

    /// General writes the default mode as it is picked, as the web's Select does.
    private func saveDefaultPermission() {
        let stored = PermissionMode(rawValue: model.user?.preferences?.defaultPermissionMode ?? "")
            ?? AgentDefaults.defaultPermissionMode
        guard stored != permMode else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(defaultPermissionMode: permMode.rawValue)) }
    }
    /// The page the main window's Settings shows; nil in the Settings window (⌘,), which lists every section.
    private var visiblePage: SettingsMacPage? { inSettingsWindow ? nil : macPage }

    @ViewBuilder
    private var accountSection: some View {
    // The account as the web Profile page has it: the photo, the name (the two things its
    // owner changes here), the email and the role.
    Section("Account") {
        if let u = model.user {
            LabeledContent("Photo") {
                HStack(spacing: 8) {
                    AccountAvatar(name: u.name ?? u.email, diameter: 40)
                    Button(SettingsCopy.choosePhoto + "…") { choosingPhoto = true }
                    if u.avatarUpdatedAt != nil {
                        Button(SettingsCopy.removePhoto) {
                            Task { accountMessage = await model.removeAvatar() }
                        }
                    }
                }
            }
            LabeledContent(SettingsCopy.nameLabel) {
                HStack(spacing: 8) {
                    TextField(SettingsCopy.nameLabel, text: $name, prompt: Text(SettingsCopy.namePlaceholder))
                        .labelsHidden()
                        .frame(maxWidth: 220)
                        .onSubmit(saveName)
                    Button("Save", action: saveName)
                        .disabled(!ProfileEdit.canSave(name, saved: u.name))
                }
            }
            LabeledContent("Email", value: u.email)
            if let role = u.role { LabeledContent("Role", value: role) }
            Text(accountMessage ?? SettingsCopy.nameCaption)
                .font(.orbitLabel)
                .foregroundStyle(accountMessage == nil ? Color.secondary : Color.red)
        }
    }
    }

    @ViewBuilder
    private var machinesSection: some View {
    // Where agents run and whose quota they spend (docs/mocks/machines-and-models, 02): the page left
    // the sidebar for this row, as the phone reaches it from Settings, and the row says what the
    // phone's says — what needs a person there, or how many machines are online.
    Section {
        Button {
            model.selectedSection = .runners
            if inSettingsWindow { NSApp.keyWindow?.close() }
        } label: {
            LabeledContent {
                HStack(spacing: 6) {
                    if let value = machinesValue {
                        Text(value.text).foregroundStyle(value.needsYou ? RunnerInk.amber : Color.secondary)
                    }
                    Image(systemName: "chevron.right").foregroundStyle(.tertiary)
                }
            } label: {
                Label(AppSection.runners.title, systemImage: AppSection.runners.systemImage)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    } footer: {
        Text(MachinesAndModels.subtitle)
    }
    }

    @ViewBuilder
    private var preferencesSection: some View {
    Section("Preferences") {
        Group {
            // Appearance is a page of its own in the main window's Settings, as on the web; the Settings window (⌘,),
            // which lists every section, keeps the picker here.
            if visiblePage == nil {
                Picker("Theme", selection: $theme) {
                    Text("System").tag("system")
                    Text("Light").tag("light")
                    Text("Dark").tag("dark")
                }
                .settingRow("theme")
                SettingChangedLineView(key: "theme")
            }
        }
        Group {
            Picker("Default permission", selection: $permMode) {
                ForEach(AgentDefaults.permissionModes, id: \.self) { Text(AgentDefaults.label($0)).tag($0) }
            }
            .settingRow("defaultPermissionMode")
            SettingChangedLineView(key: "defaultPermissionMode")
        }
        // Route by tier and Optimize For are Model routing's, on the Machines & models page as the web has them under
        // Providers: this row opens it there.
        Button {
            model.openModelRouting()
            if inSettingsWindow { NSApp.keyWindow?.close() }
        } label: {
            LabeledContent {
                HStack(spacing: 6) {
                    Text(ModelRouting.rowValue(model.user?.preferences)).foregroundStyle(Color.secondary)
                    Image(systemName: "chevron.right").foregroundStyle(.tertiary)
                }
            } label: {
                Text(ModelRouting.title)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        Group {
            Toggle(SettingsCopy.suggestedReplies, isOn: $promptSuggestions)
            .settingRow("promptSuggestions")
            SettingChangedLineView(key: "promptSuggestions")
        }
        Text(SettingsCopy.suggestedRepliesHint)
            .font(.orbitLabel).foregroundStyle(.secondary)
        // Prompt optimizer (board frame 1): under Suggested replies, off by default; a server
        // without a DeepSeek key draws it disabled with frame 1b's notice.
        Group {
            Toggle(PromptOptimizerCopy.title, isOn: $promptOptimizer)
            .accessibilityIdentifier(PromptOptimizerCopy.toggleIdentifier)
            .settingRow("promptOptimizer")
            SettingChangedLineView(key: "promptOptimizer")
            Text(PromptOptimizerCopy.hint)
                .font(.orbitLabel).foregroundStyle(.secondary)
            if PromptOptimizer.unavailable(model.user) {
                Text(PromptOptimizerCopy.unavailable)
                    .font(.orbitLabel).foregroundStyle(.orange)
                    .orbitAmberNotice()
            }
        }
        .disabled(PromptOptimizer.unavailable(model.user))
        Group {
            Toggle(SettingsCopy.sessionRecaps, isOn: $recaps)
            .settingRow("recaps")
            SettingChangedLineView(key: "recaps")
        }
        Text(SettingsCopy.sessionRecapsHint)
            .font(.orbitLabel).foregroundStyle(.secondary)
        Button("Save preferences") {
            Task { await model.savePreferences(preferencesPatch) }
        }
    }
    }

    @ViewBuilder
    private var translationSection: some View {
    // Settings › Translation (board frames 1, 2 and 7): account-wide, written the moment it
    // changes. A server without a DeepSeek key draws it disabled with frame 2's notice.
    Section(TranslationCopy.title) {
        Group {
            Toggle(TranslationCopy.translateConversations, isOn: $translation)
                .accessibilityIdentifier(TranslationCopy.toggleIdentifier)
                .settingRow("translationEnabled")
            SettingChangedLineView(key: "translationEnabled")
        }
        Text(TranslationCopy.translateConversationsHint(translationAgentLanguage))
            .font(.orbitLabel).foregroundStyle(.secondary)
        if SessionTranslation.unavailable(model.user) {
            Text(TranslationCopy.unavailable)
                .font(.orbitLabel).foregroundStyle(.orange)
                .orbitAmberNotice()
        }
        Group {
            Picker(TranslationCopy.yourLanguage, selection: $translationLanguage) {
                ForEach(TranslationLanguage.allCases, id: \.self) { Text($0.name).tag($0) }
            }
            .accessibilityIdentifier(TranslationCopy.languageIdentifier)
            .settingRow("translationLanguage")
            SettingChangedLineView(key: "translationLanguage")
        }
        Text(TranslationCopy.yourLanguageHint)
            .font(.orbitLabel).foregroundStyle(.secondary)
        Group {
            Picker(TranslationCopy.agentsWorkIn, selection: $translationAgentLanguage) {
                ForEach(TranslationLanguage.allCases, id: \.self) { Text($0.name).tag($0) }
            }
            .accessibilityIdentifier(TranslationCopy.agentLanguageIdentifier)
            .settingRow("translationAgentLanguage")
            SettingChangedLineView(key: "translationAgentLanguage")
        }
        Text(TranslationCopy.agentsWorkInHint)
            .font(.orbitLabel).foregroundStyle(.secondary)
        // Only while translation is on (mark A).
        if translation {
            Toggle(TranslationCopy.showBothLanguages, isOn: $bilingual)
                .accessibilityIdentifier(TranslationCopy.bilingualIdentifier)
                .settingRow("translationBilingual")
            SettingChangedLineView(key: "translationBilingual")
        }
        Text(TranslationCopy.bilingualFootnote + " " + TranslationCopy.footnote)
            .font(.orbitLabel).foregroundStyle(.secondary)
    }
    .disabled(SessionTranslation.unavailable(model.user))
    }

    @ViewBuilder
    private var orchestrationSection: some View {
    // One switch for the whole account, not one per workspace: the server reads it live on
    // every claim, spawn and call, so turning it off takes the tools away everywhere at once.
    Section("Session orchestration") {
        Group {
            Toggle(SettingsCopy.letSessionsOrchestrate, isOn: $orchestration)
            .settingRow("enableOrchestration")
            SettingChangedLineView(key: "enableOrchestration")
        }
        Text(SettingsCopy.letSessionsOrchestrateHint)
            .font(.orbitLabel).foregroundStyle(.secondary)
    }
    }

    @ViewBuilder
    private var passwordSection: some View {
    Section("Change password") {
        SecureField("Current password", text: $curPw)
        SecureField("New password (min 6)", text: $newPw)
        Button("Change password") {
            Task {
                let err = await model.changePassword(current: curPw, new: newPw)
                pwMessage = err ?? "Password changed."
                if err == nil { curPw = ""; newPw = "" }
            }
        }
        .disabled(curPw.isEmpty || newPw.count < 6)
        if let m = pwMessage {
            Text(m).font(.orbitLabel).foregroundStyle(.secondary)
        }
    }
    }

    @ViewBuilder
    private var updatesSection: some View {
    Section("Updates") {
        Toggle("Receive beta updates", isOn: $updater.betaChannel)
        Text("Beta releases ship earlier and may be less stable.")
            .font(.orbitLabel).foregroundStyle(.secondary)
    }
    }


    /// What the Machines & models row says, as the phone's does (`SettingsSheet`): how many lines the page's
    /// Needs you holds, or with none how many machines are online — only once the server has answered.
    private var machinesValue: (text: String, needsYou: Bool)? {
        guard let runners = model.runners, runners.loadState.hasLoaded else { return nil }
        let needsYou = MachinesAndModelsLists(model).needsYouCount
        return (SettingsHome.machinesAndModelsValue(needsYou: needsYou, runners: runners.runners), needsYou > 0)
    }

    private func saveName() {
        guard ProfileEdit.canSave(name, saved: model.user?.name) else { return }
        Task {
            accountMessage = await model.saveName(name)
            if accountMessage == nil { name = ProfileEdit.name(name) }
        }
    }

    /// Every preference this form owns, as one partial patch — the server shallow-merges, so the
    /// keys not named here keep their value.
    private var preferencesPatch: UpdatePreferencesRequest {
        // The main window's General has no theme picker (Appearance writes it): sending the value read on appear would
        // undo a pick made there since.
        UpdatePreferencesRequest(theme: visiblePage == nil ? theme : nil, defaultPermissionMode: permMode.rawValue,
                                 enableOrchestration: orchestration)
    }

    /// Write just this one key — the server shallow-merges, so a half-edited theme picker sitting
    /// above (the pickers still wait for Save) is not committed as a side effect. Guarded against
    /// the `onAppear` seed, so opening Settings never writes.
    private func saveOrchestration() {
        guard (model.user?.preferences?.enableOrchestration ?? true) != orchestration else { return }
        Task {
            await model.savePreferences(UpdatePreferencesRequest(enableOrchestration: orchestration))
        }
    }

    /// And for suggested replies.
    private func savePromptSuggestions() {
        guard (model.user?.preferences?.suggestedReplies ?? true) != promptSuggestions else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(promptSuggestions: promptSuggestions)) }
    }

    /// And for session recaps.
    private func saveRecaps() {
        guard (model.user?.preferences?.showRecaps ?? true) != recaps else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(recaps: recaps)) }
    }

    /// And for Settings › Translation's switch and two languages, each its own key.
    private func saveTranslation() {
        guard (model.user?.preferences?.translationEnabled ?? false) != translation else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(translationEnabled: translation)) }
    }

    private func savePromptOptimizer() {
        // A server without a key draws it off; that is not the owner turning it off.
        guard !PromptOptimizer.unavailable(model.user),
              PromptOptimizer.switchedOn(model.user?.preferences) != promptOptimizer else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(promptOptimizer: promptOptimizer)) }
    }

    private func saveBilingual() {
        guard (model.user?.preferences?.translationBilingual ?? false) != bilingual else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(translationBilingual: bilingual)) }
    }

    private func saveTranslationLanguage() {
        guard SessionTranslation.language(model.user?.preferences) != translationLanguage else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(translationLanguage: translationLanguage.rawValue)) }
    }

    private func saveTranslationAgentLanguage() {
        guard SessionTranslation.agentLanguage(model.user?.preferences) != translationAgentLanguage else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(translationAgentLanguage: translationAgentLanguage.rawValue)) }
    }
}

/// The form's Access tokens section: the account's personal access tokens in the web page's two
/// tabs, each one that still works with a Revoke button that asks first — anything using it stops
/// working at once. Issuing is the web's alone (docs/personal-access-token-design.md §9), which the
/// section says where the web has its New token button.
private struct AccessTokensSection: View {
    @Environment(AppModel.self) private var model

    @State private var tab: AccessTokensList.Tab = .active
    @State private var pendingRevoke: AccessToken?
    /// What the last revoke came to, under the list.
    @State private var outcome: String?

    var body: some View {
        let tokens = model.accessTokens?.tokens ?? []
        let shown = AccessTokensList.tokens(tokens, in: tab)
        Section(AccessTokensList.title) {
            Text(AccessTokensList.subtitle + " " + AccessTokensList.issuedOnTheWeb)
                .font(.orbitLabel).foregroundStyle(.secondary)
            Picker(AccessTokensList.title, selection: $tab) {
                ForEach(AccessTokensList.Tab.allCases) { tab in
                    Text("\(tab.label) \(AccessTokensList.tokens(tokens, in: tab).count)").tag(tab)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            switch LoadFailureLogic.presentation(model.accessTokens?.loadState ?? ListLoadState(),
                                                 isEmpty: tokens.isEmpty) {
            case .loading:
                ProgressView().frame(maxWidth: .infinity)
            case .failed:
                HStack {
                    Text(model.accessTokens?.errorText ?? AccessTokensList.couldNotLoad)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button(SharePanelCopy.retry) { Task { await model.accessTokens?.load() } }
                }
            case .empty, .content:
                if shown.isEmpty {
                    Text(tab.empty).foregroundStyle(.secondary)
                }
                ForEach(shown) { token in
                    row(token)
                }
            }
            if let outcome {
                Text(outcome).font(.orbitLabel).foregroundStyle(.secondary)
            }
        }
    }

    private func row(_ token: AccessToken) -> some View {
        HStack(alignment: .top, spacing: 12) {
            AccessTokenRow(token: token, now: Date())
            if AccessTokensList.canRevoke(token) {
                Button(AccessTokensList.revoke + "…", role: .destructive) { pendingRevoke = token }
                    .disabled(model.accessTokens?.revokingID == token.id)
                    // On the row that asked, so only its own token's question is ever up.
                    .orbitConfirmation(AccessTokensList.revokeTitle(token), isPresented: revokeAsked(token)) {
                        Button(AccessTokensList.revoke, role: .destructive) { Task { await revoke(token) } }
                        Button(SharePanelCopy.cancel, role: .cancel) {}
                    } message: {
                        Text(AccessTokensList.revokeDetail)
                    }
            }
        }
    }

    private func revokeAsked(_ token: AccessToken) -> Binding<Bool> {
        Binding(get: { pendingRevoke?.id == token.id }, set: { if !$0 { pendingRevoke = nil } })
    }

    private func revoke(_ token: AccessToken) async {
        guard let accessTokens = model.accessTokens else { return }
        outcome = await accessTokens.revoke(token).map(AccessTokensList.notRevoked) ?? AccessTokensList.revoked
    }
}
#endif

// MARK: - Admin

struct AdminUsersView: View {
    @Environment(AppModel.self) private var model
    /// How this list's rows navigate. Defaults to the three-column shape; the compact shell, whose
    /// stack knows its own pushes, passes `.push` — which is also what gives the compact section a
    /// user's record to show at all.
    var rowNavigation: SessionRowNavigation = .selection
    @State private var showNew = false

    var body: some View {
        @Bindable var model = model
        if let admin = model.admin {
            // Admin's stack projection — the account on top — and only where there is a detail
            // column to select into.
            List(selection: rowNavigation == .selection ? $model.selectedUserID : nil) {
                ForEach(admin.users) { u in
                    row(u)
                }
            }
            .orbitRevealSurface()   // macOS: reveal the unified `orbitSurface`
            .overlay {
                if admin.users.isEmpty {
                    ContentUnavailableView(admin.loading ? "Loading…" : "No users", systemImage: "person.3")
                }
            }
            .navigationTitle("Admin")
            .toolbar {
                ToolbarItem {
                    Button { showNew = true } label: { Label("New user", systemImage: "person.badge.plus") }
                }
            }
            .task { await admin.load() }
            .sheet(isPresented: $showNew) { NewUserSheet(admin: admin) }
        } else {
            ProgressView()
        }
    }

    /// One row, wrapped for the container it is in — the three-column `List`'s selection, or the
    /// compact row's own destination on Admin's stack.
    @ViewBuilder private func row(_ u: User) -> some View {
        let row = VStack(alignment: .leading, spacing: 2) {
            Text(u.name?.isEmpty == false ? u.name! : u.email).lineLimit(1)
            Text("\(u.email) · \(u.role ?? "MEMBER")")
                .font(.orbitListSubtitle).foregroundStyle(.secondary).lineLimit(1)
        }
        switch rowNavigation {
        case .selection:
            row.tag(u.id)
        case .push:
            // A `Button`, not a `NavigationLink(value:)`: the link's disclosure indicator has no
            // usable hiding place on iOS 17/18 (see `AppModel.push`). `.foregroundStyle(.primary)`:
            // a button's label otherwise inherits the accent tint, and the row is unchanged by
            // design (only the wrapper is new).
            Button { model.push(.userDetail(userID: u.id)) } label: {
                row.foregroundStyle(.primary)
            }
        }
    }
}

struct AdminUserDetailView: View {
    @Environment(AppModel.self) private var model
    /// The account to show. The compact stack hands the page the id its own frame carries; the
    /// three-column detail passes nothing and reads the section's stack instead (the same frame).
    var userID: String? = nil
    var body: some View {
        if let admin = model.admin, let id = userID ?? model.selectedUserID, let u = admin.user(id) {
            Form {
                Section {
                    LabeledContent("Email", value: u.email)
                    if let n = u.name, !n.isEmpty { LabeledContent("Name", value: n) }
                    if let created = u.createdAt { LabeledContent("Created", value: created) }
                }
                Section("Role") {
                    Picker("Role", selection: Binding(
                        get: { u.role ?? "MEMBER" },
                        set: { r in Task { await admin.setRole(u.id, r) } }
                    )) {
                        Text("Member").tag("MEMBER")
                        Text("Admin").tag("ADMIN")
                    }
                    .pickerStyle(.segmented)
                }
                Section {
                    Button("Delete user", role: .destructive) { Task { await admin.delete(u.id) } }
                }
                if let pw = admin.revealedPassword {
                    Section("Generated password — copy now, shown once") {
                        Text(pw).font(.callout).fontDesign(.monospaced).textSelection(.enabled)
                        Button("Dismiss") { admin.revealedPassword = nil }
                    }
                }
            }
            .orbitRevealSurface()   // macOS: reveal the unified `orbitSurface` behind the grouped form
            .formStyle(.grouped)
            .navigationTitle(u.name?.isEmpty == false ? u.name! : u.email)
        } else {
            ContentUnavailableView("Select a user", systemImage: "person",
                                   description: Text("Role and account actions appear here."))
        }
    }
}

struct NewUserSheet: View {
    let admin: AdminModel
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var name = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("New user").font(.headline)
            TextField("Email", text: $email)
            TextField("Name (optional)", text: $name)
            Text("A strong password is generated and shown once after creating.")
                .font(.orbitLabel).foregroundStyle(.secondary)
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }
                Button("Create") {
                    Task { await admin.createUser(email: email, name: name.isEmpty ? nil : name) }
                    dismiss()
                }
                .keyboardShortcut(.return)
                .disabled(email.isEmpty)
            }
        }
        .padding(20)
        .frame(width: 380)
    }
}

#if os(macOS)
/// The Mac's Settings entries, one page each, in the web's sidebar order (Personal, Integrations, Machines).
enum SettingsMacPage: String, CaseIterable, Identifiable {
    case general, notifications, appearance, storage, sandboxes, profile, sharedLinks, accessTokens, secrets, updates, github, machines
    // Providers (task 357IEEfGVGpReQ3DaE6ob): the web's Providers group.
    case apiKeys, pools, routing
    var id: String { rawValue }

    var title: String {
        switch self {
        case .general: return "General"
        case .notifications: return "Notifications"
        case .appearance: return "Appearance"
        case .storage: return SettingsHome.title(.storage)
        case .sandboxes: return SettingsHome.title(.sandboxes)
        case .sharedLinks: return "Shared links"
        case .secrets: return "Secrets"
        case .apiKeys: return "API keys"
        case .pools: return "Account pools"
        case .routing: return ModelRouting.title
        case .profile: return "Profile"
        case .accessTokens: return "Access tokens"
        case .github: return "GitHub"
        case .machines: return "Machines & models"
        case .updates: return "Updates"
        }
    }

    var symbol: String {
        switch self {
        case .general: return "gearshape"
        case .notifications: return "bell"
        case .appearance: return "sun.max"
        case .storage: return SettingsHome.systemImage(.storage)
        case .sandboxes: return SettingsHome.systemImage(.sandboxes)
        case .sharedLinks: return "link"
        case .secrets: return "lock"
        case .apiKeys: return "cloud"
        case .pools: return "square.stack.3d.up"
        case .routing: return "list.number"
        case .profile: return "person"
        case .accessTokens: return "key"
        case .github: return "chevron.left.forwardslash.chevron.right"
        case .machines: return "desktopcomputer"
        case .updates: return "arrow.down.circle"
        }
    }

    /// The line under the page's title, as the web's pages have one.
    var subtitle: String {
        switch self {
        case .general: return "How new sessions start, account-wide."
        // The web's Notifications and Appearance pages have a title and no line under it.
        case .notifications, .appearance, .storage: return ""
        case .sandboxes: return AccountSandboxes.pageDescription
        case .sharedLinks: return SharedLinksList.subtitle
        case .secrets: return "Keys you gave your agents. Orbit never shows a value again, not even to you. An agent can only get a key when you approve it on its request, and only on the machine that session runs on."
        case .apiKeys: return "Keys on your account, usable from every machine and billed per token."
        case .pools: return ProvidersOverview.accountPoolsDetail
        case .routing: return ModelRouting.description
        case .profile: return "Your name, photo and password."
        case .accessTokens: return "Tokens that let scripts and other tools use your account."
        case .github: return "Clone your repositories into workspaces, and land work back to them."
        case .machines: return "Where your agents run, and whose model quota they spend."
        case .updates: return "How this app keeps itself up to date."
        }
    }
}

/// The one-line row descriptions the web's Settings pages draw (`PERSONAL_SETTINGS` in shared/src/settingsIndex.ts),
/// where OrbitKit's `SettingsCopy` holds the longer hint the web keeps for the tooltip. Mac only.
enum SettingsMacCopy {
    static let newSessions = "New sessions"
    static let orchestration = "Orchestration"
    static let defaultPermissionMode = "Default permission mode"
    static let defaultPermissionModeLine = "The mode a new session starts in, unless the composer picks another."
    static let suggestedRepliesLine = "When a Claude turn ends, the empty message box offers what you'd probably type next."
    static let sessionRecapsLine = "Session lists show a one-line summary of each conversation instead of its raw last reply."
    static let letSessionsOrchestrateLine = "Sessions can start and manage other sessions, and manage agents and runners, via the orbit MCP tools."
    static let routeByTierLine = "Task runs and SubAgents run on a model of the tier their work needs."
    static let runPinnedElsewhere = "Run pinned tasks elsewhere"
    static let runPinnedElsewhereLine = "When the account a task is pinned to can't run, let it run on another account. Providers you've blocked stay out either way."
}

extension View {
    /// The web's amber notice: the line in a tinted, rounded box.
    func orbitAmberNotice() -> some View {
        padding(.horizontal, 10).padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row))
    }

    /// Draws this section only while its page is the one showing (`shown` nil shows every page).
    @ViewBuilder func macPage(_ own: SettingsMacPage, shown: SettingsMacPage?) -> some View {
        if shown == nil || shown == own { self }
    }
}

#endif
