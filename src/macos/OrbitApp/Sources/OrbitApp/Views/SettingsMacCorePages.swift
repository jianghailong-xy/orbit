#if os(macOS)
import SwiftUI
import AppKit
import UniformTypeIdentifiers
import OrbitKit

// The five macOS Settings pages migrated from the legacy grouped `SettingsView` form into the
// web-aligned `SettingsMacPages` card layout (`SettingsMacPageBody`, `SettingsMacSection`,
// `SettingsMacCard`, `SettingsMacRow`, `SettingsMacSwitch`, `SettingsMacTabs`):
// General, Profile, GitHub, Access tokens, and Updates.

// MARK: - General

/// Settings → General (web `GeneralPage.tsx`): how new sessions start, conversation translation,
/// and session orchestration. Every control writes the moment it changes, guarded against the
/// account's own value so seeding on appear writes nothing.
struct SettingsMacGeneralPage: View {
    @Environment(AppModel.self) private var model

    @State private var permMode: PermissionMode = .default
    /// The account's one orchestration switch. Absent on the server means on.
    @State private var orchestration = true
    /// The account's switch for suggested replies. Absent on the server means on.
    @State private var promptSuggestions = true
    /// The account's switch for session recaps. Absent on the server means on.
    @State private var recaps = true
    /// Settings › Translation: the account's switch (absent = off) and language choices.
    @State private var translation = false
    /// Settings › Prompt optimizer: the account's switch. Absent on the server means on.
    @State private var promptOptimizer = true
    @State private var translationLanguage: TranslationLanguage = .default
    @State private var translationAgentLanguage: TranslationLanguage = .agentDefault
    /// "Show both languages" (02-bilingual.png, mark A). Absent = off.
    @State private var bilingual = false
    /// Settings › Orchestration (`cardFreeTaskCreates`, 0–50; absent = 8).
    @State private var cardFreeTaskCreates = 8
    /// Updates › Beta updates (docs/runner-beta-updates-design.md, D2). Absent on the server means off.
    @State private var betaUpdates = false
    @State private var loaded = false

    var body: some View {
        SettingsMacPageBody {
            LaunchAtLoginMacSection()
            newSessionsSection
            translationSection
            orchestrationSection
            updatesSection
        }
        .settingsAnchorScroll()
        .onAppear(perform: loadPreferences)
        .onChange(of: permMode) { savePermissionMode() }
        .onChange(of: orchestration) { saveOrchestration() }
        .onChange(of: promptSuggestions) { savePromptSuggestions() }
        .onChange(of: recaps) { saveRecaps() }
        .onChange(of: translation) { saveTranslation() }
        .onChange(of: promptOptimizer) { savePromptOptimizer() }
        .onChange(of: translationLanguage) { saveTranslationLanguage() }
        .onChange(of: translationAgentLanguage) { saveTranslationAgentLanguage() }
        .onChange(of: bilingual) { saveBilingual() }
        .onChange(of: betaUpdates) { saveBetaUpdates() }
        // Another client changed it: follow the account.
        .onChange(of: model.user?.preferences?.translationBilingual) {
            bilingual = model.user?.preferences?.translationBilingual == true
        }
        .onChange(of: model.user?.preferences?.cardFreeTaskCreates) {
            cardFreeTaskCreates = model.user?.preferences?.cardFreeTaskAllowance ?? 8
        }
        .onChange(of: model.user?.preferences?.acceptBetaUpdates) {
            betaUpdates = model.user?.preferences?.betaUpdatesOn ?? false
        }
    }

    /// The controls, read once from the account's preferences when General first appears.
    private func loadPreferences() {
        guard !loaded else { return }
        loaded = true
        let p = model.user?.preferences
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
        cardFreeTaskCreates = p?.cardFreeTaskAllowance ?? 8
        betaUpdates = p?.betaUpdatesOn ?? false
    }

    @ViewBuilder
    private var newSessionsSection: some View {
        SettingsMacSection(title: "New sessions") {
            SettingsMacCard {
                settingRowBlock("defaultPermissionMode") {
                    SettingsMacRow(title: "Default permission mode",
                                   description: "How much autonomy new sessions start with.",
                                   first: true) {
                        Picker("Default permission mode", selection: $permMode) {
                            ForEach(AgentDefaults.permissionModes, id: \.self) {
                                Text(AgentDefaults.label($0)).tag($0)
                            }
                        }
                        .labelsHidden()
                        .frame(width: 200)
                    }
                }

                // Route by tier and Optimize For live on Model routing under Providers: this row opens it there.
                Button {
                    model.openModelRouting()
                } label: {
                    SettingsMacRow(title: ModelRouting.title, description: ModelRouting.description) {
                        HStack(spacing: 6) {
                            Text(ModelRouting.rowValue(model.user?.preferences))
                                .font(.orbitTableCell)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                            Image(systemName: "chevron.right")
                                .font(.orbitChevronFine)
                                .foregroundStyle(OrbitTokens.Palette.text3)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                settingRowBlock("promptSuggestions") {
                    SettingsMacRow(title: SettingsCopy.suggestedReplies,
                                   description: SettingsCopy.suggestedRepliesHint) {
                        SettingsMacSwitch(label: SettingsCopy.suggestedReplies, isOn: $promptSuggestions)
                    }
                }

                // Prompt optimizer (board frame 1): under Suggested replies, on by default; a server
                // without a DeepSeek key draws it disabled with frame 1b's notice.
                VStack(alignment: .leading, spacing: 0) {
                    SettingsMacRow(title: PromptOptimizerCopy.title,
                                   description: PromptOptimizerCopy.hint) {
                        SettingsMacSwitch(label: PromptOptimizerCopy.title, isOn: $promptOptimizer)
                            .accessibilityIdentifier(PromptOptimizerCopy.toggleIdentifier)
                    }
                    if PromptOptimizer.unavailable(model.user) {
                        Text(PromptOptimizerCopy.unavailable)
                            .font(.orbitLabel)
                            .foregroundStyle(.orange)
                            .orbitAmberNotice()
                            .padding(.bottom, 12)
                    }
                    if model.user?.changedBy?["promptOptimizer"] != nil {
                        SettingChangedLineView(key: "promptOptimizer")
                            .padding(.bottom, 10)
                    }
                }
                .settingRow("promptOptimizer")
                .disabled(PromptOptimizer.unavailable(model.user))

                settingRowBlock("recaps") {
                    SettingsMacRow(title: SettingsCopy.sessionRecaps,
                                   description: SettingsCopy.sessionRecapsHint) {
                        SettingsMacSwitch(label: SettingsCopy.sessionRecaps, isOn: $recaps)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var translationSection: some View {
        // Settings › Translation (board frames 1, 2 and 7): account-wide, written the moment it
        // changes. A server without a DeepSeek key draws it disabled with frame 2's notice.
        SettingsMacSection(title: TranslationCopy.title) {
            VStack(alignment: .leading, spacing: 10) {
                SettingsMacCard {
                    VStack(alignment: .leading, spacing: 0) {
                        SettingsMacRow(title: TranslationCopy.translateConversations,
                                       description: TranslationCopy.translateConversationsHint(translationAgentLanguage),
                                       first: true) {
                            SettingsMacSwitch(label: TranslationCopy.translateConversations, isOn: $translation)
                                .accessibilityIdentifier(TranslationCopy.toggleIdentifier)
                        }
                        if SessionTranslation.unavailable(model.user) {
                            Text(TranslationCopy.unavailable)
                                .font(.orbitLabel)
                                .foregroundStyle(.orange)
                                .orbitAmberNotice()
                                .padding(.bottom, 12)
                        }
                        if model.user?.changedBy?["translationEnabled"] != nil {
                            SettingChangedLineView(key: "translationEnabled")
                                .padding(.bottom, 10)
                        }
                    }
                    .settingRow("translationEnabled")

                    settingRowBlock("translationLanguage") {
                        SettingsMacRow(title: TranslationCopy.yourLanguage,
                                       description: TranslationCopy.yourLanguageHint) {
                            Picker(TranslationCopy.yourLanguage, selection: $translationLanguage) {
                                ForEach(TranslationLanguage.allCases, id: \.self) { Text($0.name).tag($0) }
                            }
                            .labelsHidden()
                            .frame(width: 200)
                            .accessibilityIdentifier(TranslationCopy.languageIdentifier)
                        }
                    }

                    settingRowBlock("translationAgentLanguage") {
                        SettingsMacRow(title: TranslationCopy.agentsWorkIn,
                                       description: TranslationCopy.agentsWorkInHint) {
                            Picker(TranslationCopy.agentsWorkIn, selection: $translationAgentLanguage) {
                                ForEach(TranslationLanguage.allCases, id: \.self) { Text($0.name).tag($0) }
                            }
                            .labelsHidden()
                            .frame(width: 200)
                            .accessibilityIdentifier(TranslationCopy.agentLanguageIdentifier)
                        }
                    }

                    // Only while translation is on (mark A).
                    if translation {
                        settingRowBlock("translationBilingual") {
                            SettingsMacRow(title: TranslationCopy.showBothLanguages) {
                                SettingsMacSwitch(label: TranslationCopy.showBothLanguages, isOn: $bilingual)
                                    .accessibilityIdentifier(TranslationCopy.bilingualIdentifier)
                            }
                        }
                    }
                }
                .disabled(SessionTranslation.unavailable(model.user))

                Text(TranslationCopy.bilingualFootnote + " " + TranslationCopy.footnote)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    @ViewBuilder
    private var orchestrationSection: some View {
        // One switch for the whole account, not one per workspace: the server reads it live on
        // every claim, spawn and call, so turning it off takes the tools away everywhere at once.
        SettingsMacSection(title: "Orchestration") {
            SettingsMacCard {
                settingRowBlock("enableOrchestration") {
                    SettingsMacRow(title: SettingsCopy.letSessionsOrchestrate,
                                   description: SettingsCopy.letSessionsOrchestrateHint,
                                   first: true) {
                        SettingsMacSwitch(label: SettingsCopy.letSessionsOrchestrate, isOn: $orchestration)
                    }
                }

                settingRowBlock("cardFreeTaskCreates") {
                    SettingsMacRow(title: SettingsCopy.cardFreeTaskCreatesTitle,
                                   description: SettingsCopy.cardFreeTaskCreatesShortHint) {
                        SettingsMacNumberStepper(
                            label: SettingsCopy.cardFreeTaskCreatesTitle,
                            value: cardFreeTaskCreates,
                            range: 0...50
                        ) { next in
                            guard next != cardFreeTaskCreates else { return }
                            cardFreeTaskCreates = next
                            saveCardFreeTaskCreates(next)
                        }
                    }
                    .help(SettingsCopy.cardFreeTaskCreatesFullHint)
                }
            }
        }
    }

    /// Updates (docs/runner-beta-updates-design.md, D2): the account's Beta updates switch, the last section of General as
    /// on the web. It also decides this Mac app's Sparkle channel (`UpdaterModel`), so the app has no switch of its own.
    @ViewBuilder
    private var updatesSection: some View {
        SettingsMacSection(title: SettingsCopy.updates) {
            SettingsMacCard {
                settingRowBlock("acceptBetaUpdates") {
                    SettingsMacRow(title: SettingsCopy.betaUpdates,
                                   description: SettingsCopy.betaUpdatesHint,
                                   first: true) {
                        SettingsMacSwitch(label: SettingsCopy.betaUpdates, isOn: $betaUpdates)
                            .accessibilityIdentifier("settings-beta-updates")
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func settingRowBlock<Content: View>(_ key: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            content()
            if model.user?.changedBy?[key] != nil {
                SettingChangedLineView(key: key)
                    .padding(.bottom, 10)
            }
        }
        .settingRow(key)
    }

    private func savePermissionMode() {
        let current = PermissionMode(rawValue: model.user?.preferences?.defaultPermissionMode ?? "")
            ?? AgentDefaults.defaultPermissionMode
        guard current != permMode else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(defaultPermissionMode: permMode.rawValue)) }
    }

    private func saveOrchestration() {
        guard (model.user?.preferences?.enableOrchestration ?? true) != orchestration else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(enableOrchestration: orchestration)) }
    }

    private func saveBetaUpdates() {
        guard (model.user?.preferences?.betaUpdatesOn ?? false) != betaUpdates else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(acceptBetaUpdates: betaUpdates)) }
    }

    private func savePromptSuggestions() {
        guard (model.user?.preferences?.suggestedReplies ?? true) != promptSuggestions else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(promptSuggestions: promptSuggestions)) }
    }

    private func saveRecaps() {
        guard (model.user?.preferences?.showRecaps ?? true) != recaps else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(recaps: recaps)) }
    }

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

    private func saveCardFreeTaskCreates(_ value: Int) {
        guard (model.user?.preferences?.cardFreeTaskAllowance ?? 8) != value else { return }
        Task { await model.savePreferences(UpdatePreferencesRequest(cardFreeTaskCreates: value)) }
    }
}

/// Web's compact bordered `<NumberInput>` (0–50) with decrement/increment buttons.
private struct SettingsMacNumberStepper: View {
    let label: String
    let value: Int
    let range: ClosedRange<Int>
    let onChange: (Int) -> Void

    var body: some View {
        HStack(spacing: 0) {
            Button {
                let next = max(range.lowerBound, value - 1)
                if next != value { onChange(next) }
            } label: {
                Image(systemName: "minus")
                    .font(.orbitBadge.weight(.medium))
                    .frame(width: 28, height: 30)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(value <= range.lowerBound ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text2)
            .disabled(value <= range.lowerBound)

            Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(width: 1, height: 18)

            Text("\(value)")
                .font(.orbitTableCell.monospacedDigit())
                .foregroundStyle(OrbitTokens.Palette.text1)
                .frame(width: 40, height: 30)

            Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(width: 1, height: 18)

            Button {
                let next = min(range.upperBound, value + 1)
                if next != value { onChange(next) }
            } label: {
                Image(systemName: "plus")
                    .font(.orbitBadge.weight(.medium))
                    .frame(width: 28, height: 30)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(value >= range.upperBound ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text2)
            .disabled(value >= range.upperBound)
        }
        .frame(height: 32)
        .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1)
        )
        .accessibilityElement(children: .combine)
        .accessibilityLabel(label)
        .accessibilityValue("\(value)")
    }
}

/// macOS-only launch-at-login card backed by `SMAppService.mainApp`.
private struct LaunchAtLoginMacSection: View {
    @Environment(LaunchAtLoginModel.self) private var launchAtLogin
    @Environment(\.scenePhase) private var scenePhase

    private var toggleBinding: Binding<Bool> {
        Binding(
            get: { launchAtLogin.isEnabled },
            set: { launchAtLogin.setEnabled($0) }
        )
    }

    var body: some View {
        SettingsMacSection(title: LaunchAtLoginCopy.sectionTitle) {
            SettingsMacCard {
                SettingsMacRow(
                    title: LaunchAtLoginCopy.toggleTitle,
                    description: launchAtLogin.canToggle ? LaunchAtLoginCopy.toggleHint : LaunchAtLoginCopy.unavailableHint,
                    first: true
                ) {
                    SettingsMacSwitch(label: LaunchAtLoginCopy.toggleTitle, isOn: toggleBinding)
                        .accessibilityIdentifier(LaunchAtLoginCopy.toggleIdentifier)
                        .disabled(!launchAtLogin.canToggle)
                }

                if launchAtLogin.showsApprovalNotice {
                    HStack(alignment: .center, spacing: 12) {
                        Text(LaunchAtLoginCopy.requiresApprovalNotice)
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)
                        Button(LaunchAtLoginCopy.openLoginItems) {
                            launchAtLogin.openSystemSettings()
                        }
                        .buttonStyle(MacWebButtonStyle(small: true))
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Color.orange.opacity(0.11), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .strokeBorder(Color.orange.opacity(0.35), lineWidth: 1)
                    )
                    .padding(.bottom, 12)
                }

                if let errorMessage = launchAtLogin.errorMessage {
                    Text(errorMessage)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.errorSolid)
                        .padding(.bottom, 12)
                }
            }
        }
        .onAppear { launchAtLogin.refresh() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                launchAtLogin.refresh()
            }
        }
    }
}

// MARK: - Profile

/// Settings → Profile (web `ProfilePage.tsx`): the account's photo, name, email, role, and password.
struct SettingsMacProfilePage: View {
    @Environment(AppModel.self) private var model

    /// The account's name as it is being edited; written only by Save.
    @State private var name = ""
    @State private var loaded = false
    @State private var choosingPhoto = false
    /// What the last photo or name write went wrong with.
    @State private var accountMessage: String?

    @State private var curPw = ""
    @State private var newPw = ""
    @State private var pwMessage: String?

    var body: some View {
        SettingsMacPageBody {
            basicInformationSection
            securitySection
        }
        // The photo is cut to its middle square and scaled down here, then sent at once,
        // as the web Profile page's photo does.
        .fileImporter(isPresented: $choosingPhoto, allowedContentTypes: [.image], onCompletion: photoChosen)
        .onAppear {
            guard !loaded else { return }
            loaded = true
            name = model.user?.name ?? ""
        }
        .onChange(of: name) { accountMessage = nil }
    }

    @ViewBuilder
    private var basicInformationSection: some View {
        SettingsMacSection(title: "Basic information") {
            SettingsMacCard {
                if let u = model.user {
                    SettingsMacRow(title: "Photo", first: true) {
                        HStack(spacing: 10) {
                            AccountAvatar(name: u.name ?? u.email, diameter: 40)
                            Button(SettingsCopy.choosePhoto) { choosingPhoto = true }
                                .buttonStyle(MacWebButtonStyle())
                            if u.avatarUpdatedAt != nil {
                                Button(SettingsCopy.removePhoto) {
                                    Task { accountMessage = await model.removeAvatar() }
                                }
                                .buttonStyle(MacWebButtonStyle())
                            }
                        }
                    }

                    VStack(alignment: .leading, spacing: 0) {
                        SettingsMacRow(title: SettingsCopy.nameLabel, description: SettingsCopy.nameCaption) {
                            HStack(spacing: 8) {
                                TextField(SettingsCopy.namePlaceholder, text: $name)
                                    .textFieldStyle(.roundedBorder)
                                    .frame(width: 220)
                                    .onSubmit(saveName)
                                Button("Save", action: saveName)
                                    .buttonStyle(MacWebButtonStyle(kind: .primary))
                                    .disabled(!ProfileEdit.canSave(name, saved: u.name))
                            }
                        }
                        if let accountMessage {
                            Text(accountMessage)
                                .font(.orbitNote)
                                .foregroundStyle(OrbitTokens.Palette.errorSolid)
                                .padding(.bottom, 10)
                        }
                    }

                    SettingsMacRow(title: "Email") {
                        Text(u.email)
                            .font(.orbitTableCell)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                    }

                    if let role = u.role {
                        SettingsMacRow(title: "Role") {
                            Text(role)
                                .font(.orbitBadge.weight(.medium))
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(OrbitTokens.Palette.fillMuted,
                                            in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var securitySection: some View {
        SettingsMacSection(title: "Security") {
            SettingsMacCard {
                SettingsMacRow(title: "Current password", first: true) {
                    SecureField("Current password", text: $curPw)
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 240)
                }

                SettingsMacRow(title: "New password", description: "At least 6 characters") {
                    SecureField("New password (min 6)", text: $newPw)
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 240)
                }

                HStack(spacing: 12) {
                    if let pwMessage {
                        Text(pwMessage)
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                    }
                    Spacer(minLength: 0)
                    Button("Change password") {
                        Task {
                            let err = await model.changePassword(current: curPw, new: newPw)
                            pwMessage = err ?? "Password changed."
                            if err == nil { curPw = ""; newPw = "" }
                        }
                    }
                    .buttonStyle(MacWebButtonStyle(kind: .primary))
                    .disabled(curPw.isEmpty || newPw.count < 6)
                }
                .padding(.vertical, 12)
                .overlay(alignment: .top) {
                    Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                }
            }
        }
    }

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

    private func saveName() {
        guard ProfileEdit.canSave(name, saved: model.user?.name) else { return }
        Task {
            accountMessage = await model.saveName(name)
            if accountMessage == nil { name = ProfileEdit.name(name) }
        }
    }
}

// MARK: - GitHub

/// Settings → GitHub (web `GithubIntegrationPage.tsx`): the account's GitHub connection, where
/// Orbit's app is installed, and the workspaces cloned from GitHub.
struct SettingsMacGithubPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    @State private var connecting = false
    @State private var disconnecting = false
    @State private var confirmingDisconnect = false
    /// A sign-in was opened from here: the connection's arrival is said once, as the web's callback page says it.
    @State private var awaitingConnect = false

    var body: some View {
        SettingsMacPageBody {
            if let view = model.github {
                content(view)
            } else if let why = model.githubLoadError {
                SettingsMacCard {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(GithubCopy.LOAD_FAILED)
                                .font(.orbitListTitle)
                                .foregroundStyle(OrbitTokens.Palette.errorSolid)
                            Text(why)
                                .font(.orbitNote)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                        }
                        Spacer(minLength: 0)
                        Button(GithubCopy.RETRY) { Task { await model.loadGithub() } }
                            .buttonStyle(MacWebButtonStyle(small: true))
                    }
                    .padding(.vertical, 12)
                }
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 32)
            }
        }
        .task { await model.loadGithub() }
        // Back from GitHub's sign-in in the browser: what it changed is read again.
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await model.loadGithub() } }
        }
        .onChange(of: model.github?.usable) { _, usable in
            guard awaitingConnect, usable == true else { return }
            awaitingConnect = false
            model.showToast(GithubCopy.CONNECTED_TOAST)
        }
    }

    @ViewBuilder
    private func content(_ view: GithubIntegration) -> some View {
        if !view.available {
            Label(GithubCopy.GITHUB_NOT_SET_UP, systemImage: "exclamationmark.triangle.fill")
                .font(.orbitSubtext)
                .foregroundStyle(SetupInk.warn)
                .orbitAmberNotice()
        }

        accountSection(view)

        if view.usable {
            installationsSection(view)
        }

        if let workspaces = view.workspaces, !workspaces.isEmpty {
            workspacesSection(workspaces)
        }
    }

    private func accountSection(_ view: GithubIntegration) -> some View {
        let badge: AnyView? = view.connected ? AnyView(
            Text(view.needsReconnect ? GithubCopy.BADGE_SIGN_IN_AGAIN : GithubCopy.BADGE_CONNECTED)
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(view.needsReconnect ? SetupInk.warn : SetupInk.found)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background((view.needsReconnect ? SetupInk.warn : SetupInk.found).opacity(0.12), in: Capsule())
        ) : nil

        return SettingsMacSection(title: GithubCopy.ACCOUNT, action: badge) {
            SettingsMacCard {
                if view.connected {
                    HStack(alignment: .center, spacing: 12) {
                        Text(verbatim: String((view.login ?? "?").prefix(1)).uppercased())
                            .font(.orbitCardTitle)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .frame(width: 36, height: 36)
                            .background(OrbitTokens.Palette.fillMuted, in: Circle())
                            .accessibilityHidden(true)

                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: "@\(view.login ?? "")")
                                .font(.orbitListTitle)
                                .foregroundStyle(OrbitTokens.Palette.text1)
                            Text(view.needsReconnect ? GithubCopy.needsSignInAgain(login: view.login ?? "")
                                 : GithubCopy.connectedSince(view.connectedAt))
                                .font(.orbitNote)
                                .foregroundStyle(view.needsReconnect ? SetupInk.warn : OrbitTokens.Palette.text2)
                                .fixedSize(horizontal: false, vertical: true)
                        }

                        Spacer(minLength: 12)

                        if view.needsReconnect, view.available {
                            connectButton(GithubCopy.RECONNECT, kind: .primary)
                        }
                        Button { confirmingDisconnect = true } label: {
                            HStack(spacing: 6) {
                                Text(GithubCopy.DISCONNECT)
                                if disconnecting { ProgressView().controlSize(.small) }
                            }
                        }
                        .buttonStyle(MacWebButtonStyle(kind: .danger))
                        .disabled(disconnecting)
                    }
                    .padding(.vertical, 14)
                } else {
                    HStack(alignment: .center, spacing: 16) {
                        Text(GithubCopy.CONNECT_LEAD)
                            .font(.orbitSubtext)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if view.available {
                            connectButton(GithubCopy.CONNECT, kind: .primary)
                        }
                    }
                    .padding(.vertical, 14)
                }
            }
            .orbitConfirmation(GithubCopy.DISCONNECT_TITLE, isPresented: $confirmingDisconnect) {
                Button(GithubCopy.DISCONNECT, role: .destructive) { disconnect() }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(view.workspaceCount > 0 ? GithubCopy.disconnectWarning(workspaceCount: view.workspaceCount)
                     : GithubCopy.DISCONNECT_NO_WORKSPACES)
            }
        }
    }

    private func installationsSection(_ view: GithubIntegration) -> some View {
        SettingsMacSection(title: GithubCopy.INSTALLED_WHERE) {
            SettingsMacCard {
                if let installations = view.installations {
                    ForEach(Array(installations.enumerated()), id: \.element.id) { index, installation in
                        SettingsMacRow(title: installation.account,
                                       description: GithubCopy.installationText(installation),
                                       first: index == 0) {
                            if let url = GithubCopy.installationSettingsURL(installation) {
                                externalLink(GithubCopy.CONFIGURE_ON_GITHUB, url)
                            }
                        }
                    }
                    if let url = view.installUrl.flatMap(URL.init(string:)) {
                        HStack {
                            Spacer(minLength: 0)
                            Button { openURL(url) } label: {
                                HStack(spacing: 5) {
                                    Text(installations.isEmpty ? GithubCopy.INSTALL_ON_GITHUB : GithubCopy.INSTALL_ON_ANOTHER)
                                    Image(systemName: "arrow.up.right.square")
                                        .font(.orbitMeta)
                                }
                            }
                            .buttonStyle(MacWebButtonStyle())
                        }
                        .padding(.vertical, 12)
                        .overlay(alignment: .top) {
                            if !installations.isEmpty {
                                Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                            }
                        }
                    }
                } else {
                    Text(GithubCopy.NO_ANSWER)
                        .font(.orbitSubtext)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 14)
                }
            }
        }
    }

    private func workspacesSection(_ workspaces: [GithubWorkspace]) -> some View {
        SettingsMacSection(title: GithubCopy.WORKSPACES_FROM_GITHUB) {
            SettingsMacCard {
                ForEach(Array(workspaces.enumerated()), id: \.element.id) { index, workspace in
                    HStack(alignment: .center, spacing: 16) {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 5) {
                                Text(workspace.name)
                                    .font(.orbitListTitle)
                                    .foregroundStyle(OrbitTokens.Palette.text1)
                                if let machine = workspace.machine {
                                    Text(GithubCopy.onMachine(machine))
                                        .font(.orbitNote)
                                        .foregroundStyle(OrbitTokens.Palette.text2)
                                }
                            }
                            if let repository = workspace.repository {
                                Text(repository)
                                    .font(.orbitInlineCode)
                                    .foregroundStyle(OrbitTokens.Palette.text2)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)

                        Text(GithubCopy.credentialText(credential: workspace.credential, cloneState: workspace.cloneState))
                            .font(.orbitBadge)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(OrbitTokens.Palette.fillMuted,
                                        in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    }
                    .padding(.vertical, 12)
                    .overlay(alignment: .top) {
                        if index > 0 {
                            Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                        }
                    }
                }
            }
        }
    }

    private func connectButton(_ title: String, kind: MacWebButtonStyle.Kind) -> some View {
        Button {
            connecting = true
            Task {
                do {
                    openURL(try await model.githubSignInURL())
                    awaitingConnect = true
                } catch {
                    model.showToast(GithubCopy.CONNECT_FAILED, detail: APIClient.failureReason(error), tone: .error)
                }
                connecting = false
            }
        } label: {
            HStack(spacing: 6) {
                GithubMark()
                Text(title)
                if connecting { ProgressView().controlSize(.small) }
            }
        }
        .buttonStyle(MacWebButtonStyle(kind: kind))
        .disabled(connecting)
    }

    private func externalLink(_ title: String, _ url: URL) -> some View {
        Link(destination: url) {
            HStack(spacing: 4) {
                Text(title)
                Image(systemName: "arrow.up.right.square")
            }
            .font(.orbitNote)
            .foregroundStyle(OrbitTokens.Palette.brand)
        }
    }

    private func disconnect() {
        disconnecting = true
        Task {
            if let why = await model.disconnectGithub() {
                model.showToast(GithubCopy.DISCONNECT_FAILED, detail: why, tone: .error)
            } else {
                model.showToast(GithubCopy.DISCONNECTED_TOAST)
            }
            disconnecting = false
        }
    }
}

// MARK: - Access tokens

/// Settings → Access tokens (web `AccessTokensPage.tsx`): the account's personal access tokens in
/// Active / Revoked & expired tabs, each working token revocable after asking. Issuing is the web's
/// alone (docs/personal-access-token-design.md §9).
struct SettingsMacAccessTokensPage: View {
    @Environment(AppModel.self) private var model

    @State private var tab: AccessTokensList.Tab = .active
    @State private var pendingRevoke: AccessToken?
    /// What the last revoke came to, under the list.
    @State private var outcome: String?

    var body: some View {
        let tokens = model.accessTokens?.tokens ?? []
        let shown = AccessTokensList.tokens(tokens, in: tab)

        SettingsMacPageBody {
            VStack(alignment: .leading, spacing: 14) {
                SettingsMacTabs(
                    tabs: AccessTokensList.Tab.allCases.map {
                        (value: $0, label: $0.label, count: AccessTokensList.tokens(tokens, in: $0).count)
                    },
                    selection: $tab
                )

                Text(AccessTokensList.issuedOnTheWeb)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(OrbitTokens.Palette.bgSunken,
                                in: RoundedRectangle(cornerRadius: 8, style: .continuous))

                switch LoadFailureLogic.presentation(model.accessTokens?.loadState ?? ListLoadState(),
                                                     isEmpty: tokens.isEmpty) {
                case .loading:
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 32)
                case .failed:
                    HStack(spacing: 8) {
                        Text(model.accessTokens?.errorText ?? AccessTokensList.couldNotLoad)
                        Button(SharePanelCopy.retry) { Task { await model.accessTokens?.load() } }
                            .buttonStyle(MacWebButtonStyle(small: true))
                    }
                    .font(.orbitSubtext)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 32)
                case .empty, .content:
                    if shown.isEmpty {
                        Text(tab.empty)
                            .font(.orbitSubtext)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 32)
                    } else {
                        SettingsMacCard {
                            ForEach(Array(shown.enumerated()), id: \.element.id) { index, token in
                                row(token, first: index == 0)
                            }
                        }
                    }
                }

                if let outcome {
                    Text(outcome)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                }
            }
        }
        .task { await model.accessTokens?.load() }
    }

    private func row(_ token: AccessToken, first: Bool) -> some View {
        HStack(alignment: .top, spacing: 12) {
            AccessTokenRow(token: token, now: Date())
            if AccessTokensList.canRevoke(token) {
                Button(AccessTokensList.revoke) { pendingRevoke = token }
                    .buttonStyle(MacWebButtonStyle(kind: .danger, small: true))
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
        .padding(.vertical, 12)
        .overlay(alignment: .top) {
            if !first {
                Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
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
