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
    @State private var loaded = false

    var body: some View {
        savingPreferences
            .onChange(of: translationLanguage) { saveTranslationLanguage() }
            .onChange(of: translationAgentLanguage) { saveTranslationAgentLanguage() }
            .onChange(of: bilingual) { saveBilingual() }
            // Another client changed it: follow the account.
            .onChange(of: model.user?.preferences?.translationBilingual) {
                bilingual = model.user?.preferences?.translationBilingual == true
            }
            .onChange(of: model.user?.preferences?.cardFreeTaskCreates) {
                cardFreeTaskCreates = model.user?.preferences?.cardFreeTaskAllowance ?? 8
            }
    }

    /// The page and the first half of its saves. Split from `body` so that each chain is short
    /// enough for the release build's type-checker, which timed out on the whole chain.
    private var savingPreferences: some View {
        // The web's three sections in its order, then what only the Mac has: the Model routing row closes
        // Orchestration. Launch at login is per-Mac, not account-wide, so it lives on Updates.
        SettingsMacPageBody {
            newSessionsSection
            translationSection
            orchestrationSection
        }
        .settingsAnchorScroll()
        .onAppear(perform: loadPreferences)
        .onChange(of: permMode) { savePermissionMode() }
        .onChange(of: orchestration) { saveOrchestration() }
        .onChange(of: promptSuggestions) { savePromptSuggestions() }
        .onChange(of: recaps) { saveRecaps() }
        .onChange(of: translation) { saveTranslation() }
        .onChange(of: promptOptimizer) { savePromptOptimizer() }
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
    }

    /// The web's Select options for the default mode, as `MODE_OPTIONS`.
    private static var permissionModeOptions: [MacWebSelect<PermissionMode>.Option] {
        AgentDefaults.permissionModes.map { MacWebSelect<PermissionMode>.Option(value: $0, label: AgentDefaults.label($0)) }
    }

    /// The web's Select options for either language row (`TRANSLATION_LANGUAGE_OPTIONS`).
    private static var translationLanguageOptions: [MacWebSelect<TranslationLanguage>.Option] {
        TranslationLanguage.allCases.map { MacWebSelect<TranslationLanguage>.Option(value: $0, label: $0.name) }
    }

    @ViewBuilder
    private var newSessionsSection: some View {
        SettingsMacSection(title: "New sessions") {
            SettingsMacCard {
                // The web's rows carry its one-line hints (`PERSONAL_SETTINGS`); the longer one is the tooltip.
                settingRowBlock("defaultPermissionMode") {
                    SettingsMacRow(title: "Default permission mode",
                                   description: SettingsMacCopy.defaultPermissionModeLine,
                                   first: true) {
                        MacWebSelect(label: "Default permission mode", options: Self.permissionModeOptions,
                                     selection: $permMode, width: 200)
                    }
                    .help(SettingsMacCopy.defaultPermissionModeFull)
                }

                settingRowBlock("promptSuggestions") {
                    SettingsMacRow(title: SettingsCopy.suggestedReplies,
                                   description: SettingsMacCopy.suggestedRepliesLine) {
                        SettingsMacSwitch(label: SettingsCopy.suggestedReplies, isOn: $promptSuggestions)
                    }
                    .help(SettingsCopy.suggestedRepliesHint)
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
                        SettingsMacGeneralNotice(text: PromptOptimizerCopy.unavailable)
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
                                   description: SettingsMacCopy.sessionRecapsLine) {
                        SettingsMacSwitch(label: SettingsCopy.sessionRecaps, isOn: $recaps)
                    }
                    .help(SettingsCopy.sessionRecapsHint)
                }
            }
        }
    }

    @ViewBuilder
    private var translationSection: some View {
        // Settings › Translation (board frames 1, 2 and 7): account-wide, written the moment it
        // changes. A server without a DeepSeek key draws it disabled with frame 2's notice.
        SettingsMacSection(title: TranslationCopy.title) {
            // The web's footnote is 8 under the card.
            VStack(alignment: .leading, spacing: 8) {
                SettingsMacCard {
                    VStack(alignment: .leading, spacing: 0) {
                        SettingsMacRow(title: TranslationCopy.translateConversations,
                                       description: TranslationCopy.translateConversationsHint(translationAgentLanguage),
                                       first: true) {
                            SettingsMacSwitch(label: TranslationCopy.translateConversations, isOn: $translation)
                                .accessibilityIdentifier(TranslationCopy.toggleIdentifier)
                        }
                        if SessionTranslation.unavailable(model.user) {
                            SettingsMacGeneralNotice(text: TranslationCopy.unavailable)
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
                            MacWebSelect(label: TranslationCopy.yourLanguage,
                                         options: Self.translationLanguageOptions,
                                         selection: $translationLanguage, width: 200)
                                .accessibilityIdentifier(TranslationCopy.languageIdentifier)
                        }
                    }

                    settingRowBlock("translationAgentLanguage") {
                        SettingsMacRow(title: TranslationCopy.agentsWorkIn,
                                       description: TranslationCopy.agentsWorkInHint) {
                            MacWebSelect(label: TranslationCopy.agentsWorkIn,
                                         options: Self.translationLanguageOptions,
                                         selection: $translationAgentLanguage, width: 200)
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

                // The web's `.settings-translation-footnote`: 12 px text-3 at a 19 pt line, 2 in from the card's edge.
                Text(TranslationCopy.bilingualFootnote + " " + TranslationCopy.footnote)
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineSpacing(4)
                    .padding(.vertical, 2.25)
                    .padding(.horizontal, 2)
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
                                   description: SettingsMacCopy.letSessionsOrchestrateLine,
                                   first: true) {
                        SettingsMacSwitch(label: SettingsCopy.letSessionsOrchestrate, isOn: $orchestration)
                    }
                    .help(SettingsCopy.letSessionsOrchestrateHint)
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

                // Mac only, after the web's rows: Route by tier and Optimize For live on Model routing under
                // Providers, and this row opens it there.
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

/// The web's warning colours (`--warning-bg` #FFF4E6, `--warning-border` #FFD591, Alert's warning #FFF7E6 / #FFCE7A and its
/// #FF8800 icon), with the Following cards' dark variants.
private enum SettingsMacNoticeInk {
    static let background = Color(light: Color(red: 1, green: 244 / 255, blue: 230 / 255),
                                  dark: Color(red: 250 / 255, green: 140 / 255, blue: 22 / 255).opacity(0.15))
    static let border = Color(light: Color(red: 1, green: 213 / 255, blue: 145 / 255),
                              dark: Color(red: 250 / 255, green: 140 / 255, blue: 22 / 255).opacity(0.38))
    static let alertBackground = Color(light: Color(red: 1, green: 247 / 255, blue: 230 / 255),
                                       dark: Color(red: 250 / 255, green: 140 / 255, blue: 22 / 255).opacity(0.15))
    static let alertBorder = Color(light: Color(red: 1, green: 206 / 255, blue: 122 / 255),
                                   dark: Color(red: 250 / 255, green: 140 / 255, blue: 22 / 255).opacity(0.38))
    static let alertIcon = Color(red: 1, green: 136 / 255, blue: 0)
}

/// The web's `.settings-translation-notice` inside General's cards: a 12.5 px text-2 line in an amber box with a 1 px
/// edge, 37 pt tall, 12 under it before the next row.
private struct SettingsMacGeneralNotice: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.orbitNote)
            .foregroundStyle(OrbitTokens.Palette.text2)
            .fixedSize(horizontal: false, vertical: true)
            // Its 8 × 12 padding inside the 1 px edge; the Mac's 15 pt line in the web's 18.75.
            .padding(.horizontal, 13)
            .padding(.vertical, 11)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(SettingsMacNoticeInk.background, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous)
                .strokeBorder(SettingsMacNoticeInk.border, lineWidth: 1))
            .padding(.bottom, 12)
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

/// Settings → Profile (web `ProfilePage.tsx`): the account's photo, name and email, and its password.
struct SettingsMacProfilePage: View {
    @Environment(AppModel.self) private var model

    /// The account's name as it is being edited; written only by Save.
    @State private var name = ""
    @State private var loaded = false
    @State private var choosingPhoto = false
    /// What the last photo or name write went wrong with.
    @State private var accountMessage: String?

    @State private var changingPassword = false
    /// `GET /auth/methods` has answered, so whether Google sign-in is on is known.
    @State private var loadedSignInMethods = false

    var body: some View {
        SettingsMacPageBody {
            basicInformationSection
            signInMethodsSection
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

                    // The web's Basic information ends at Email (14 px, text 2): it shows no role.
                    SettingsMacRow(title: "Email") {
                        Text(u.email)
                            .font(.orbitListTitle)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                    }
                }
            }
        }
    }

    /// The web's `SignInMethodsCard`, drawn as a Settings section (`.settings-page .orbit-card`): a Password row (Set
    /// and Change, which opens Change password) and, where Google has something to say, a Google row. A server that
    /// predates Google sign-in says nothing: the account has a password and nothing else.
    @ViewBuilder
    private var signInMethodsSection: some View {
        let signIn = model.user?.signInMethods ?? AccountSignInMethods(password: true, google: nil)
        let googleOn = model.signInMethods.google
        SettingsMacSection(title: "Sign-in methods") {
            SettingsMacCard {
                VStack(alignment: .leading, spacing: 0) {
                    signInMethodRow(
                        "Password",
                        detail: Text(signIn.password
                            ? "You can sign in with your email and password."
                            : "No password is set: you sign in with Google. An administrator can set one for you."),
                        note: nil
                    ) {
                        HStack(spacing: 8) {
                            SettingsMacMachineBadge(text: signIn.password ? "Set" : "Not set",
                                                    tone: signIn.password ? .success : .neutral)
                            if signIn.password {
                                // The web's button is 82 pt here: its words sit 16 in (15 padding, 1 border), 2 more
                                // than MacWebButtonStyle's 14, which would leave the button 78 and the badge 4 right.
                                Button { changingPassword = true } label: { Text("Change").padding(.horizontal, 2) }
                                    .buttonStyle(MacWebButtonStyle())
                            }
                        }
                    }
                    // `.signin-method + .signin-method`: 16 over a 1 px line, 16 under it.
                    if googleOn || signIn.google != nil || !signIn.password {
                        Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                            .padding(.vertical, 16)
                        signInMethodRow("Google", detail: googleDetail(signIn),
                                        note: googleNote(signIn, googleOn: googleOn)) { EmptyView() }
                    }
                }
                // The web card's 16 px padding; the 1 px border is the card's own.
                .padding(.vertical, 16)
            }
        }
        // Whether this server has Google sign-in on (`GET /auth/methods`), as the web's card asks.
        .task { await model.loadSignInMethods(); loadedSignInMethods = true }
        .sheet(isPresented: $changingPassword) {
            SettingsMacChangePasswordSheet { changingPassword = false }
        }
    }

    private func googleDetail(_ signIn: AccountSignInMethods) -> Text {
        guard let google = signIn.google else { return Text("Not connected") }
        return Text("Connected as \(Text(google.email).bold())")
    }

    /// The web's note under the Google row: none until the server has said whether Google sign-in is on.
    private func googleNote(_ signIn: AccountSignInMethods, googleOn: Bool) -> String? {
        guard loadedSignInMethods else { return nil }
        if !googleOn { return "Google sign-in is turned off on this server." }
        if signIn.google != nil && !signIn.password {
            return "Google is the only way you sign in. Ask an administrator to set a password before disconnecting it."
        }
        return nil
    }

    /// `.signin-method`: the method's name (14 medium) over its detail (14, text 2), each on the web's 22 pt line, an
    /// optional 12 pt note under them, and its actions at the far end, centred on the text.
    private func signInMethodRow<Actions: View>(_ name: String, detail: Text, note: String?,
                                                @ViewBuilder actions: () -> Actions) -> some View {
        HStack(alignment: .center, spacing: 16) {
            VStack(alignment: .leading, spacing: 0) {
                Text(name)
                    .font(.orbitListTitle.weight(.medium))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .frame(minHeight: 22)
                detail
                    .font(.orbitListTitle)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .frame(minHeight: 22)
                    .fixedSize(horizontal: false, vertical: true)
                if let note {
                    Text(note)
                        .font(.system(size: 12))
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(.top, 4)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
            actions()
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

/// Profile › Sign-in methods › Password › Change (web `ChangePasswordDialog`): the current password, the new one
/// twice, Cancel and Change password. A refusal is said inside the sheet, which stays open with what was typed.
private struct SettingsMacChangePasswordSheet: View {
    let close: () -> Void

    @Environment(AppModel.self) private var model
    @State private var current = ""
    @State private var fresh = ""
    @State private var confirm = ""
    @State private var failure: String?
    @State private var pending = false

    private var mismatch: Bool { !confirm.isEmpty && confirm != fresh }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Change password")
                .font(.orbitCardTitle)
                .foregroundStyle(OrbitTokens.Palette.text1)
            if let failure {
                Text(failure)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.errorSolid)
                    .fixedSize(horizontal: false, vertical: true)
            }
            field("Current password") { SecureField("", text: $current) }
            field("New password", extra: "At least 6 characters") { SecureField("", text: $fresh) }
            field("Confirm new password", extra: mismatch ? "The two passwords don't match" : nil) {
                SecureField("", text: $confirm)
            }
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button("Cancel", action: close)
                    .buttonStyle(MacWebButtonStyle())
                    .keyboardShortcut(.cancelAction)
                    .disabled(pending)
                Button("Change password", action: submit)
                    .buttonStyle(MacWebButtonStyle(kind: .primary))
                    .keyboardShortcut(.defaultAction)
                    .disabled(pending || current.isEmpty || fresh.count < 6 || confirm != fresh)
            }
        }
        .padding(24)
        .frame(width: 400)
    }

    private func field<Input: View>(_ label: String, extra: String? = nil,
                                    @ViewBuilder input: () -> Input) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.orbitListTitle).foregroundStyle(OrbitTokens.Palette.text1)
            input().textFieldStyle(.roundedBorder).labelsHidden()
            if let extra {
                Text(extra).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
            }
        }
    }

    private func submit() {
        pending = true
        Task {
            failure = await model.changePassword(current: current, new: fresh)
            pending = false
            if failure == nil { close() }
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
        // The web's warning Alert sits right on top of Your GitHub account, with no gap between them.
        VStack(alignment: .leading, spacing: 0) {
            if !view.available {
                notSetUpAlert
            }
            accountSection(view)
        }

        if view.usable {
            installationsSection(view)
        }

        if let workspaces = view.workspaces, !workspaces.isEmpty {
            workspacesSection(workspaces)
        }
    }

    /// The web's `Alert type="warning"`: a 40 pt box on #FFF7E6 with a 1 px #FFCE7A edge and 8 pt corners, its 14 pt
    /// orange ⓘ 13 in and the 14 px words 8 after it.
    private var notSetUpAlert: some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.circle.fill")
                .font(.orbitListTitle)
                .foregroundStyle(SettingsMacNoticeInk.alertIcon)
                .frame(width: 14, height: 14)
            Text(GithubCopy.GITHUB_NOT_SET_UP)
                .font(.orbitListTitle)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 13)
        .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
        .background(SettingsMacNoticeInk.alertBackground, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder(SettingsMacNoticeInk.alertBorder, lineWidth: 1))
        .accessibilityElement(children: .combine)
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
                    // The web's lead: 12 px text 3 on a 19 pt line, 18 over and under it.
                    HStack(alignment: .center, spacing: 16) {
                        Text(GithubCopy.CONNECT_LEAD)
                            .font(.orbitLabel)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .lineSpacing(4.5)
                            .padding(.vertical, 2.25)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if view.available {
                            connectButton(GithubCopy.CONNECT, kind: .primary)
                        }
                    }
                    .padding(.vertical, 18)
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
    @Environment(\.openURL) private var openURL

    @State private var tab: AccessTokensList.Tab = .active
    @State private var pendingRevoke: AccessToken?
    /// What the last revoke came to, under the list.
    @State private var outcome: String?

    /// The web's columns (`AccessTokenTable`) and the share of the table each takes, from the cells' boxes on parity run
    /// 49020469961: at 1100 the table is as wide as its content (140/178/129/109/98/111 pt in 772), and at 1600 it has
    /// the room to widen (168/213/154/132/116/133 in 1032). The Revoke column takes the rest at both sizes.
    private static func columns(for table: CGFloat) -> [(String, CGFloat)] {
        table >= 900
            ? [("Name", 0.1628), ("Access", 0.2064), ("Workspaces", 0.1492), ("Expires", 0.1279), ("Last used", 0.1124), ("Created", 0.1289)]
            : [("Name", 0.1813), ("Access", 0.2306), ("Workspaces", 0.1671), ("Expires", 0.1412), ("Last used", 0.1270), ("Created", 0.1438)]
    }

    var body: some View {
        let tokens = model.accessTokens?.tokens ?? []
        let shown = AccessTokensList.tokens(tokens, in: tab)

        SettingsMacPageBody(head: AnyView(head)) {
            VStack(alignment: .leading, spacing: 14) {
                SettingsMacTabs(
                    tabs: AccessTokensList.Tab.allCases.map {
                        (value: $0, label: $0.label, count: AccessTokensList.tokens(tokens, in: $0).count)
                    },
                    selection: $tab
                )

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
                    table(shown)
                }

                if let outcome {
                    Text(outcome)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                }
            }
            // The web's tabs sit 27 under its two-line head line, where its other pages' first section sits 28 under
            // theirs (parity run 48770795377: +1 at 1600, where the line is one, and +2 at 1100).
            .padding(.top, -1)
        }
        .task { await model.accessTokens?.load() }
    }

    /// The web's head: the title, its line, and New token at its end. Issuing is the web's alone, so New token opens
    /// the web's Access tokens page, and says so.
    private var head: some View {
        SettingsMacHead(title: SettingsMacPage.accessTokens.title, subtitle: SettingsMacPage.accessTokens.subtitle) {
            Button {
                if let url = model.baseURL?.appendingPathComponent("settings/access-tokens") { openURL(url) }
            } label: {
                // The web's 16 px sides (its 15 and the 1 px border): 101 wide.
                Text("New token").padding(.horizontal, 2)
            }
            .buttonStyle(MacWebButtonStyle(kind: .primary))
            .disabled(model.baseURL == nil)
            .help(Text(AccessTokensList.issuedOnTheWeb))
            // The web's button is 101 wide with 16 before it; the line beside it wraps where the web's does.
            .padding(.leading, 4)
        }
    }

    /// The web's token table: a 55 pt row of column heads (14 px semibold, a short rule after each), then one cell
    /// per column for each token, or the tab's empty line, in a 1 pt frame on 12 pt corners. A GeometryReader gives
    /// every cell the same width without feeding its own size back into that width (a loop that stalled the app).
    private func table(_ shown: [AccessToken]) -> some View {
        let contentHeight = 54 + 1 + (shown.isEmpty ? 54 : shown.reduce(CGFloat(0)) { $0 + Self.rowHeight($1) })
        return GeometryReader { geometry in
            let content = max(0, geometry.size.width - 2)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 0) {
                    ForEach(Array(Self.columns(for: content).enumerated()), id: \.offset) { _, column in
                        Text(column.0)
                            .font(.orbitListTitle.weight(.semibold))
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .lineLimit(1)
                            .padding(.leading, 16)
                            .frame(width: Self.width(column.1, of: content), height: 54, alignment: .leading)
                            .overlay(alignment: .trailing) {
                                Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(width: 1, height: 22)
                            }
                    }
                    Spacer(minLength: 0)
                }
                .frame(height: 54)
                Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)

                if shown.isEmpty {
                    Text(tab.empty)
                        .font(.orbitListTitle)
                        .foregroundStyle(Color.primary.opacity(0.25))
                        .frame(maxWidth: .infinity, minHeight: 54)
                } else {
                    ForEach(Array(shown.enumerated()), id: \.element.id) { index, token in
                        row(token, first: index == 0, width: content)
                    }
                }
            }
            .padding(1)
            .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
        }
        .frame(height: contentHeight + 2)
    }

    /// A row's height: the tallest cell — the name (22 pt a line plus its 19 pt hint), the workspaces line(s), or the
    /// 22/19 pt Expires and Created cells — plus the web's 16 pt above and below.
    private static func rowHeight(_ token: AccessToken) -> CGFloat {
        let name = 22 * (token.name.count > 22 ? 2 : 1) + 19
        let workspaces = 22 * (AccessTokensList.workspacesLine(token).count > 24 ? 2 : 1)
        return max(CGFloat(max(name, workspaces)), 41) + 32
    }

    /// One column's width: the share of the table the web's auto layout gives it (`columns`), inside its 1 pt frame.
    private static func width(_ share: CGFloat, of content: CGFloat) -> CGFloat {
        max(0, content) * share
    }

    /// One token as the web's row: a cell per column — Name (with its hint), Access, Workspaces, Expires, Last used,
    /// Created — then Revoke for one that still works.
    private func row(_ token: AccessToken, first: Bool, width: CGFloat) -> some View {
        let ink = token.state == .active ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3
        let cols = Self.columns(for: width)
        return HStack(alignment: .top, spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                Text(token.name)
                    .font(.orbitListTitle.weight(.semibold))
                    .foregroundStyle(ink)
                    .lineLimit(2)
                    .frame(minHeight: 22, alignment: .leading)
                Text(AccessTokensList.hint(token))
                    .font(.orbitMono)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(1)
                    .frame(minHeight: 19, alignment: .leading)
            }
            .padding(.horizontal, 16)
            .frame(width: Self.width(cols[0].1, of: width), alignment: .leading)

            Text(AccessTokensList.scopeSummary(token.scopes))
                .font(.orbitListTitle)
                .foregroundStyle(ink)
                .lineLimit(1)
                .frame(minHeight: 22, alignment: .leading)
                .help(token.scopes.joined(separator: ", "))
                .padding(.horizontal, 16)
                .frame(width: Self.width(cols[1].1, of: width), alignment: .leading)

            Text(AccessTokensList.workspacesLine(token))
                .font(.orbitListTitle)
                .foregroundStyle(ink)
                .lineLimit(2)
                .frame(minHeight: 22, alignment: .leading)
                .padding(.horizontal, 16)
                .frame(width: Self.width(cols[2].1, of: width), alignment: .leading)

            expiryCell(token, ink: ink)
                .frame(width: Self.width(cols[3].1, of: width), alignment: .leading)

            lastUsedCell(token, ink: ink)
                .frame(width: Self.width(cols[4].1, of: width), alignment: .leading)

            createdCell(token, ink: ink)
                .frame(width: Self.width(cols[5].1, of: width), alignment: .leading)

            Spacer(minLength: 8)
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
                    .padding(.trailing, 16)
            }
        }
        .padding(.vertical, 16)
        .overlay(alignment: .top) {
            if !first {
                Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
            }
        }
    }

    /// The web's Expires cell: why an ended token stopped, the never-expires mark, or the day and how far off it is.
    @ViewBuilder private func expiryCell(_ token: AccessToken, ink: Color) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if token.state != .active {
                Text(AccessTokensList.endedLine(token))
                    .font(.orbitListTitle)
                    .foregroundStyle(ink)
                    .lineLimit(2)
                    .frame(minHeight: 22, alignment: .leading)
            } else if let expiresAt = token.expiresAt {
                Text(AccessTokensList.fullDate(expiresAt) ?? expiresAt)
                    .font(.orbitListTitle)
                    .foregroundStyle(ink)
                    .frame(minHeight: 22, alignment: .leading)
                if let until = AccessTokensList.untilLine(expiresAt, now: Date()) {
                    Text(until).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
                        .frame(minHeight: 19, alignment: .leading)
                }
            } else {
                Text(AccessTokensList.neverExpires)
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(Color.orange)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background(Color.orange.opacity(0.14), in: Capsule())
            }
        }
        .padding(.horizontal, 16)
    }

    /// The web's Last used cell: how long ago and from where, or that it never was.
    @ViewBuilder private func lastUsedCell(_ token: AccessToken, ink: Color) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let lastUsedAt = token.lastUsedAt {
                Text(RelativeTime.ago(lastUsedAt, now: Date()) ?? "unknown")
                    .font(.orbitListTitle)
                    .foregroundStyle(ink)
                    .frame(minHeight: 22, alignment: .leading)
                Text(token.lastUsedIp ?? AccessTokensList.addressUnknown)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .frame(minHeight: 19, alignment: .leading)
                    .help(token.lastUsedUserAgent ?? "")
            } else {
                Text(AccessTokensList.neverUsed)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .frame(minHeight: 19, alignment: .leading)
            }
        }
        .padding(.horizontal, 16)
    }

    /// The web's Created cell: the day, and where it was issued (`CREATED_VIA`).
    @ViewBuilder private func createdCell(_ token: AccessToken, ink: Color) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(AccessTokensList.fullDate(token.createdAt) ?? token.createdAt)
                .font(.orbitListTitle)
                .foregroundStyle(ink)
                .frame(minHeight: 22, alignment: .leading)
            Text(token.createdVia == "CLI_DEVICE" ? "by orbit login" : "in Settings")
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .frame(minHeight: 19, alignment: .leading)
        }
        .padding(.horizontal, 16)
    }

    private func revokeAsked(_ token: AccessToken) -> Binding<Bool> {
        Binding(get: { pendingRevoke?.id == token.id }, set: { if !$0 { pendingRevoke = nil } })
    }

    private func revoke(_ token: AccessToken) async {
        guard let accessTokens = model.accessTokens else { return }
        outcome = await accessTokens.revoke(token).map(AccessTokensList.notRevoked) ?? AccessTokensList.revoked
    }
}

// MARK: - Updates
/// Settings → Updates: the Sparkle update channel on macOS.
struct SettingsMacUpdatesPage: View {
    @EnvironmentObject private var updater: UpdaterModel

    var body: some View {
        SettingsMacPageBody {
            LaunchAtLoginMacSection()
            SettingsMacSection(title: "Release channel") {
                SettingsMacCard {
                    SettingsMacRow(title: "Receive beta updates",
                                   description: "Beta releases ship earlier and may be less stable.",
                                   first: true) {
                        SettingsMacSwitch(label: "Receive beta updates", isOn: $updater.betaChannel)
                    }
                }
            }
        }
    }
}
#endif
