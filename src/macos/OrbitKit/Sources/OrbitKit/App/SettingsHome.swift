import Foundation
#if canImport(CoreGraphics)
import CoreGraphics   // CGSize/CGRect's Swift members on Apple platforms; Foundation has them on Linux
#endif

/// A page Settings opens from its list, each one a frame of Settings' own stack
/// (`NavNode.settingsPage`). Change password and Model routing are the ones opened from a page rather than the list:
/// Profile's, and Providers' (Machines & models' on a Mac and an iPad), as the web has Model routing under Providers.
public enum SettingsPage: String, Hashable, Sendable, CaseIterable {
    case general, notifications, appearance, storage, sandboxes, profile, sharedLinks, accessTokens, github, providers, changePassword
    case modelRouting

    /// The page's navigation title — the same words as the row that opens it.
    public func title(l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch self {
        case .general:        return SettingsHome.title(.general, l10n: l10n)
        case .notifications:  return SettingsHome.title(.notifications, l10n: l10n)
        case .appearance:     return SettingsHome.title(.appearance, l10n: l10n)
        case .storage:        return SettingsHome.title(.storage, l10n: l10n)
        case .sandboxes:      return SettingsHome.title(.sandboxes, l10n: l10n)
        case .profile:        return SettingsHome.title(.profile, l10n: l10n)
        case .sharedLinks:    return SettingsHome.title(.sharedLinks, l10n: l10n)
        case .accessTokens:   return SettingsHome.title(.accessTokens, l10n: l10n)
        case .github:         return SettingsHome.title(.github, l10n: l10n)
        case .providers:      return SettingsHome.title(.providers, l10n: l10n)
        case .changePassword: return SettingsCopy.changePassword
        case .modelRouting:   return l10n.t(OrbitL10n.Settings.pageModelRouting)
        }
    }

    public var title: String { title() }
}

/// Settings' own list on iOS, top to bottom: which groups it has, which rows each holds, and what a
/// row says about where things stand. The list is an index — a row names a thing and its current
/// value, and the explanation behind it lives on the page it opens — so the view draws exactly this
/// and nothing of its own.
///
/// The groups and rows are the web Settings nav's (`SettingsLayout.tsx`, `settingsIndex.ts`):
/// Personal — General, Notifications, Appearance, Profile, Shared links, Access tokens — then
/// Resources — Storage, Sandboxes — then Machines, then Integrations' GitHub
/// (docs/github-workspace-design.md §8), then Providers, then Workspaces.
/// Machines comes up to third (owner, 2026-11-25): a machine is what a person opens Settings for
/// most, so the group lists the machines themselves, each opening its own page, and ends in Add
/// machine — as the web nav lists them; it holds no fixed rows, and the view draws it from the
/// machines. Providers stays one row opening its page. Workspaces lists every workspace (most
/// recently used first, no fold), each opening its own Settings page, and ends in New workspace
/// (docs/mocks/mobile-workspace-settings). The web's page the app has no page for yet (Feishu) is
/// left out. Storage is listed only while the server has Drive on, as on the web; it is Drive's
/// Storage page, and Drive's Trash opens from it (docs/mocks/drive-ios-files-native ⑥).
public enum SettingsHome {
    public enum Group: String, CaseIterable, Sendable {
        case personal, resources, machines, integrations, providers, workspaces
    }

    public enum Row: String, CaseIterable, Sendable {
        case general, notifications, appearance, storage, sandboxes, profile, sharedLinks, accessTokens
        /// Settings → GitHub (docs/github-workspace-design.md §8): the web's Integrations group's GitHub page.
        case github
        case providers
    }

    // MARK: The iPad's two columns (docs/mocks/ipad-settings-split)

    /// The narrowest sheet that draws the list beside the page, leaving the page 400 pt; below it
    /// Settings is one column, the list pushing each page, as on a phone.
    public static let twoColumnsFrom = 720.0
    /// The list column beside the page. Narrower, a row's value (Appearance's menu) wraps under its name.
    public static let listColumnWidth = 320.0
    /// The sheet's largest size, and how far it stays from the window's sides and from its top and bottom.
    public static let sheetMaxSize = CGSize(width: 1000, height: 764)
    public static let sheetSideMargin = 48.0
    public static let sheetEndMargin = 36.0

    /// The size Settings' sheet opens at in an iPad window: as large as `sheetMaxSize`, kept clear of
    /// the window's edges. Nil where that leaves less than `twoColumnsFrom` across, where the system's
    /// own sheet and the one-column list stay.
    public static func sheetSize(windowWidth: Double, windowHeight: Double) -> CGSize? {
        let width = min(sheetMaxSize.width, windowWidth - 2 * sheetSideMargin)
        guard width >= twoColumnsFrom else { return nil }
        return CGSize(width: width, height: min(sheetMaxSize.height, max(0, windowHeight - 2 * sheetEndMargin)))
    }

    /// A group's header. Providers has none: it holds the one row that says that name, and a header over
    /// it would say it twice.
    public static func header(_ group: Group) -> String? { header(group, l10n: OrbitL10n(.en)) }
    public static func header(_ group: Group, l10n: OrbitL10n) -> String? {
        switch group {
        case .personal:     return l10n.t(OrbitL10n.Settings.groupPersonal)
        case .resources:    return l10n.t(OrbitL10n.Settings.groupResources)
        case .integrations: return l10n.t(OrbitL10n.Settings.groupIntegrations)
        case .machines:     return l10n.t(OrbitL10n.Settings.groupMachines)
        case .providers:    return nil
        case .workspaces:   return l10n.t(OrbitL10n.Settings.groupWorkspaces)
        }
    }

    /// The rows a group shows, in order. Machines and Workspaces have none of their own: their rows
    /// are the machines and the workspaces.
    public static func rows(_ group: Group) -> [Row] {
        switch group {
        case .personal:     return [.general, .notifications, .appearance, .profile, .sharedLinks, .accessTokens]
        case .resources:    return [.storage, .sandboxes]
        case .integrations: return [.github]
        case .machines:     return []
        case .providers:    return [.providers]
        case .workspaces:   return []
        }
    }

    /// The web nav's labels.
    public static func title(_ row: Row) -> String { title(row, l10n: OrbitL10n(.en)) }
    public static func title(_ row: Row, l10n: OrbitL10n) -> String {
        switch row {
        case .general:       return l10n.t(OrbitL10n.Settings.pageGeneral)
        case .notifications: return l10n.t(OrbitL10n.Settings.pageNotifications)
        case .appearance:    return l10n.t(OrbitL10n.Settings.appearance)
        case .storage:       return l10n.t(OrbitL10n.Settings.pageStorage)
        case .sandboxes:     return l10n.t(OrbitL10n.Settings.pageSandboxes)
        case .profile:       return l10n.t(OrbitL10n.Settings.groupProfile)
        case .sharedLinks:   return l10n.t(OrbitL10n.Settings.pageSharedLinks)
        case .accessTokens:  return l10n.t(OrbitL10n.Settings.pageAccessTokens)
        case .github:        return l10n.t(OrbitL10n.Settings.pageGithub)
        case .providers:     return l10n.t(OrbitL10n.Settings.groupProviders)
        }
    }

    /// SF Symbol for the row's leading glyph: the web nav's icon, as near as SF Symbols has it.
    public static func systemImage(_ row: Row) -> String {
        switch row {
        case .general:       return "gearshape"
        case .notifications: return "bell"
        case .appearance:    return "sun.max"
        case .storage:       return "chart.pie"
        case .sandboxes:     return "server.rack"
        case .profile:       return "person"
        case .sharedLinks:   return "link"
        case .accessTokens:  return "key.horizontal"
        case .github:        return "chevron.left.forwardslash.chevron.right"
        case .providers:     return "cloud"
        }
    }

    /// The page a row opens.
    public static func page(_ row: Row) -> SettingsPage? {
        switch row {
        case .general:       return .general
        case .notifications: return .notifications
        case .appearance:    return .appearance
        case .storage:       return .storage
        case .sandboxes:     return .sandboxes
        case .profile:       return .profile
        case .sharedLinks:   return .sharedLinks
        case .accessTokens:  return .accessTokens
        case .github:        return .github
        case .providers:     return .providers
        }
    }

    // MARK: - What a row says

    /// "1 needs you" — how many lines the Machines & models page's Needs you holds; with none, how many of
    /// the account's machines can take work right now. Settings' Machines header says it of the machines'
    /// lines alone, the Mac's Machines & models row of them all.
    public static func machinesAndModelsValue(needsYou: Int, runners: [Runner], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        needsYouValue(needsYou, l10n: l10n) ?? runnersValue(runners, l10n: l10n)
    }

    /// "1 needs you", "3 need you" — nil with none.
    public static func needsYouValue(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard count > 0 else { return nil }
        return l10n.t(OrbitL10n.Common.needsYouCount, ["count": .number(count)])
    }

    /// "3 of 4 online" — how many of the account's machines can take work right now.
    public static func runnersValue(_ runners: [Runner], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard !runners.isEmpty else { return l10n.t(OrbitL10n.Common.none) }
        let online = runners.filter { $0.online == true }.count
        return l10n.t(OrbitL10n.Common.onlineOfTotal, ["online": .number(online), "total": .number(runners.count)])
    }

    /// "@ada" — the GitHub account connected, once the connection has been read; nil before, and when none is.
    public static func githubValue(_ integration: GithubIntegration?) -> String? {
        guard let integration, integration.connected, let login = integration.login else { return nil }
        return "@\(login)"
    }

    /// "25 active" — the links that open for anyone who has them.
    public static func sharedLinksValue(active: Int) -> String { sharedLinksValue(active: active, l10n: OrbitL10n(.en)) }
    public static func sharedLinksValue(active: Int, l10n: OrbitL10n) -> String {
        active > 0 ? l10n.t(OrbitL10n.Common.activeCount, ["count": .number(active)]) : l10n.t(OrbitL10n.Common.none)
    }

    /// "3 active" — the tokens that still work.
    public static func accessTokensValue(active: Int) -> String { accessTokensValue(active: active, l10n: OrbitL10n(.en)) }
    public static func accessTokensValue(active: Int, l10n: OrbitL10n) -> String {
        active > 0 ? l10n.t(OrbitL10n.Common.activeCount, ["count": .number(active)]) : l10n.t(OrbitL10n.Common.none)
    }

    /// Whether this device lets Orbit alert at all. Nil while that hasn't been asked yet.
    public static func notificationsValue(allowed: Bool?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        allowed.map { $0 ? l10n.t(OrbitL10n.Common.on) : l10n.t(OrbitL10n.Common.off) }
    }

    // MARK: - Workspaces group (docs/mocks/mobile-workspace-settings)

    /// Link shown at the top of a workspace's Settings page when opened from Settings (closes
    /// Settings and jumps to that workspace's sessions).
    public static var openWorkspace: String { OrbitL10n(.en).t(OrbitL10n.Settings.openWorkspace) }

    /// Most recently used first; never-used (or no `lastActiveAt`) last, keeping the list's own order.
    /// Matches the web's `byRecentUse` (`SettingsLayout.tsx`) and macOS (`SettingsMacSidebar`).
    public static func workspacesByRecentUse(_ workspaces: [Agent]) -> [Agent] {
        let at = { (w: Agent) in w.lastActiveAt.flatMap(RelativeTime.parse)?.timeIntervalSince1970 ?? 0 }
        return workspaces.enumerated()
            .sorted { at($0.element) != at($1.element) ? at($0.element) > at($1.element) : $0.offset < $1.offset }
            .map(\.element)
    }

    /// Trailing muted label on a Workspaces row in Settings: `"N machines"` when multiple machines are
    /// attached, else the primary machine's display name (Orbit Cloud for managed).
    public static func workspaceMachineLabel(_ workspace: Agent, runners: [Runner], managedRunnerID: String?,
                                             l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if let machines = workspace.machines, machines.count > 1 {
            return l10n.t(OrbitL10n.Common.machinesCount, ["count": .number(machines.count)])
        }
        let targetID = workspace.recommendedRunnerID ?? workspace.runnerId
        guard let targetID, let runner = runners.first(where: { $0.id == targetID }) else { return nil }
        return RunnerPageFormat.displayName(runner, managedRunnerID: managedRunnerID)
    }

    /// Subtitle shown under a workspace's name on its Settings page: repository without scheme/suffix
    /// when known, else the machine label.
    public static func workspaceSubtitle(_ workspace: Agent, runners: [Runner], managedRunnerID: String?) -> String? {
        if let raw = workspace.repoUrl?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
            var trimmed = raw
            for prefix in ["https://", "http://"] where trimmed.hasPrefix(prefix) {
                trimmed = String(trimmed.dropFirst(prefix.count))
                break
            }
            if trimmed.hasSuffix(".git") { trimmed = String(trimmed.dropLast(4)) }
            if !trimmed.isEmpty { return trimmed }
        }
        return workspaceMachineLabel(workspace, runners: runners, managedRunnerID: managedRunnerID)
    }

    /// Where Settings lands after deleting a workspace from inside Settings: on a phone, back to the
    /// Settings list; on a two-column iPad sheet, the next workspace in recent-use order (else General).
    public static func pathAfterDeletingWorkspace(_ deletedID: String, remaining: [Agent], twoColumns: Bool) -> [NavNode] {
        guard twoColumns else { return [] }
        if let next = workspacesByRecentUse(remaining).first(where: { $0.id != deletedID }) {
            return [.workspaceSettings(workspaceID: next.id)]
        }
        return [.settingsPage(.general)]
    }
}

/// The page Settings' General row opens on iOS, top to bottom: the account's session settings —
/// the web's Session defaults card and its Session orchestration card — each in a section of its own
/// with the web's hint as its footer, as the Notifications page's switches have theirs
/// (docs/mocks/ios-settings-order, 2A). Every one is the whole account's, so it is answered on its
/// row and opens nothing. Route by tier and Optimize For are not here: they are Model routing's, as on the web.
public enum SessionSettings {
    public enum Row: String, CaseIterable, Sendable {
        case defaultPermission, orchestration, promptSuggestions, recaps
    }

    /// One group on the page: a row's section, Settings › Translation's, the Prompt optimizer's, or Updates' Beta updates.
    public enum Group: Hashable, Sendable {
        case row(Row)
        case translation
        case promptOptimizer
        case updates
    }

    /// The page top to bottom: Translation sits right after Default permission and before Session
    /// orchestration, as Android's and the web's pages have it (docs/mocks/session-translation, frame 7);
    /// the Prompt optimizer sits right under Suggested replies (docs/mocks/prompt-optimizer, frame 1);
    /// the rows keep their own order around them; Updates' Beta updates is last, as the web's page ends with it
    /// (docs/runner-beta-updates-design.md).
    public static let groups: [Group] =
        [.row(.defaultPermission), .translation] + Row.allCases.dropFirst().flatMap { row -> [Group] in
            row == .promptSuggestions ? [.row(row), .promptOptimizer] : [.row(row)]
        } + [.updates]

    public static func title(_ row: Row) -> String {
        switch row {
        case .defaultPermission: return "Default permission"
        case .orchestration:     return "Session orchestration"
        case .promptSuggestions: return SettingsCopy.suggestedReplies
        case .recaps:            return SettingsCopy.sessionRecaps
        }
    }

    /// The line under a row: what it does, in the web Settings page's words.
    public static func footer(_ row: Row) -> String {
        switch row {
        case .defaultPermission: return SettingsCopy.defaultPermissionHint
        case .orchestration:     return SettingsCopy.letSessionsOrchestrateHint
        case .promptSuggestions: return SettingsCopy.suggestedRepliesHint
        case .recaps:            return SettingsCopy.sessionRecapsHint
        }
    }
}

/// The card Settings' header opens on iOS — ChatGPT's edit-profile card, with only what an Orbit
/// account has. The avatar is the name's first letter, so the name is the whole profile; the email is
/// the sign-in and is not changed here.
public enum ProfileEdit {
    /// What the card will do to the photo on Save: nothing, put this one in its place, or take it away.
    public enum Photo: Equatable, Sendable {
        case unchanged
        /// A square JPEG, already cropped and scaled.
        case replaced(Data)
        case removed
    }

    /// One write Save makes, in the order it makes them.
    public enum Step: Equatable, Sendable {
        case setPhoto(Data)
        case removePhoto
        case rename(String)
    }

    /// The name as it is sent: without the spaces around it.
    public static func name(_ draft: String) -> String {
        draft.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Save is live once the draft names someone, and it changes something: a name other than the
    /// account's, or the photo.
    public static func canSave(_ draft: String, saved: String?, photo: Photo = .unchanged) -> Bool {
        let name = name(draft)
        return !name.isEmpty && (name != saved || photo != .unchanged)
    }

    /// What Save writes: the photo first, then the name — each only when it changed. A step that
    /// lands is the account's from then on, so a Save that fails part way leaves only the rest to do.
    public static func steps(_ draft: String, saved: String?, photo: Photo) -> [Step] {
        guard canSave(draft, saved: saved, photo: photo) else { return [] }
        var steps: [Step] = []
        switch photo {
        case .unchanged: break
        case .replaced(let jpeg): steps.append(.setPhoto(jpeg))
        case .removed: steps.append(.removePhoto)
        }
        let name = name(draft)
        if name != saved { steps.append(.rename(name)) }
        return steps
    }
}

/// Where a round profile photo is cut from, as the crop screen frames it: the photo covers the circle
/// at least (zoom 1), zooms in to `maxZoom`, and moves only as far as keeps the circle on the photo.
/// Offsets are in screen points, from the circle's centre to the photo's.
public enum AvatarCrop {
    public static let maxZoom: CGFloat = 5

    /// The photo's size on screen at zoom 1: just covering a circle of that diameter.
    public static func fitted(_ image: CGSize, circle: CGFloat) -> CGSize {
        guard image.width > 0, image.height > 0 else { return .zero }
        let k = max(circle / image.width, circle / image.height)
        return CGSize(width: image.width * k, height: image.height * k)
    }

    public static func clampedZoom(_ zoom: CGFloat) -> CGFloat { min(max(zoom, 1), maxZoom) }

    /// The offset, moved back inside what keeps the circle on the photo at that zoom.
    public static func clampedOffset(_ offset: CGSize, fitted: CGSize, circle: CGFloat, zoom: CGFloat) -> CGSize {
        let slackX = max(0, (fitted.width * zoom - circle) / 2)
        let slackY = max(0, (fitted.height * zoom - circle) / 2)
        return CGSize(width: min(max(offset.width, -slackX), slackX),
                      height: min(max(offset.height, -slackY), slackY))
    }

    /// The square of the photo, in the photo's own points, that the circle covers.
    public static func cropRect(image: CGSize, circle: CGFloat, zoom: CGFloat, offset: CGSize) -> CGRect {
        let fitted = fitted(image, circle: circle)
        guard fitted.width > 0 else { return .zero }
        let shown = CGSize(width: fitted.width * zoom, height: fitted.height * zoom)
        let k = shown.width / image.width   // screen points per photo point
        return CGRect(x: (shown.width / 2 - offset.width - circle / 2) / k,
                      y: (shown.height / 2 - offset.height - circle / 2) / k,
                      width: circle / k, height: circle / k)
    }
}

/// The words of Settings' own pages. Wherever the web says the same thing, these are its words byte
/// for byte (`SettingsCopyParityTests` reads them back out of `SettingsPage.tsx` and
/// `ProfilePage.tsx`); the rest are the app's own — what only a phone has to say.
public enum SettingsCopy {
    // MARK: Notifications

    /// The group about this device's own switch — "This iPhone", "This iPad".
    public static func deviceHeader(_ model: String) -> String { "This \(model)" }
    public static let allowNotifications = "Allow notifications"
    public static let deviceFooter = "Set in iOS Settings — tap to open."
    /// Over the two switches the web page has: they are the account's, so every device follows them.
    public static let accountHeader = "Sent to all your devices"
    public static let sessionFinished = "When a session finishes"
    public static let sessionFinishedHint = "Alert your devices when a session you started finishes on its own or fails for good. Task, coordinator and agent-started sessions stay quiet; Project done still rings."
    public static let agentMessage = "When an agent asks for you"
    public static let agentMessageHint = "Let a running agent alert your devices itself — to ask something only you can answer, or to report what you were waiting for. At most one per session per minute."
    /// What alerts whatever the two switches say — the server gates only those two
    /// (`push.service.ts`), and a list that left these out would answer "I turned it all off, why
    /// does it still ring?" with nothing.
    public static let alwaysHeader = "Always sent"
    public static let alwaysSent = ["Tool approvals", "Projects waiting on you", "Engine sign-outs", "Watch matches"]
    public static let always = "Always"
    public static let alwaysFooter = "Each one waits on you, or is a watch you set up."

    /// The card at the top of Settings while this device won't show Orbit's alerts at all.
    public static let notificationsOffTitle = "Notifications are off"
    public static let notificationsOffDetail = "Hear when a session finishes or an agent asks for you."
    public static let turnOn = "Turn on"

    // MARK: Appearance (the web's Appearance page)

    public static let theme = "Theme"
    public static let themeDescription = "Synced to your account across devices."
    public static let language = "Language"
    public static let languageDescription = "Language used by Orbit."

    // MARK: Default permission (the web page's Session defaults card)

    /// What the mode is for, as the web says it under its "Default permission mode" — the footer of
    /// the row on iOS' Sessions page.
    public static let defaultPermissionHint = "The mode a new session starts in, unless the composer picks another. Account-wide: the mode is a property of the run, not of the workspace it runs in."

    // MARK: Card-free task creates (the web page's Orchestration card)

    public static let cardFreeTaskCreatesTitle = "Tasks a session files without asking"
    public static let cardFreeTaskCreatesShortHint = "After this many, each task a session creates waits for your OK on a card. 0 asks for every one."
    public static let cardFreeTaskCreatesFullHint = "A session's first tasks are created without a confirmation card; the one after, and every one after that, waits for you. Every task the session created counts, including ones you approved. A session in a narrower mode than your default always asks. 8 unless you set another number, up to 50."

    // MARK: Session orchestration (the web page's card)

    /// The account's one switch, where a form has room to label and explain it (macOS). On iOS' Sessions
    /// page the row is the switch, under the row's own name, and the hint is its footer.
    public static let letSessionsOrchestrate = "Let sessions orchestrate"
    public static let letSessionsOrchestrateHint = "Sessions in every workspace can start and manage other sessions, and manage your agents and runners, through the orbit MCP tools and CLI: create, change and delete agents, install engines on runners and delete them. Off → those tools are hidden and refused."

    // MARK: Route by tier (the web's Model routing page)

    /// The account's master switch for routing by tier, on unless turned off. On the Model routing
    /// page the row is the switch and the hint its footer.
    public static let smartModelSelection = "Route by tier"
    public static let smartModelSelectionHint = "Coordinators suggest a tier for each task, and a SubAgent's size sets its own. Task runs and SubAgents run on a model of that tier from your providers. Off: tasks keep their Agent's model and SubAgents their parent session's."

    // MARK: Optimize For (board docs/mocks/routing-mode-account, approved 2026-11-19)

    /// The account's one routing pick, directly under Route by tier (Smart model selection until 2026-11-22), and
    /// drawn only while that is on, the one thing that reads it (owner, 2026-11-20); its saved value is kept meanwhile.
    public static let optimizeFor = "Optimize For"
    public static let optimizeForHint = "What to favour when a model is picked at a tier."

    // MARK: Suggested replies (the web page's Session defaults card)

    /// The account's switch for the engine's guess at the next message, on unless turned off. On iOS'
    /// Sessions page the row is the switch and the hint its footer, as smart model selection's is.
    public static let suggestedReplies = "Suggested replies"
    public static let suggestedRepliesHint = "When a Claude turn ends, the empty message box offers what you'd probably type next. Each suggestion is one more request on that session's Claude account."

    // MARK: Session recaps (the web page's Session defaults card)

    /// The account's switch for the server's rolling recap — the line on a session's list row and the
    /// Recap card its conversation ends with — on unless turned off. On iOS' Sessions page the row is
    /// the switch and the hint its footer, as its two neighbours'.
    public static let sessionRecaps = "Session recaps"
    public static let sessionRecapsHint = "Session lists show the one-line summary the server writes for each conversation, in place of its raw last reply, and the conversation ends with it. Off: the raw last reply, and no summary in the conversation."

    // MARK: Beta updates (the web General page's Updates section, docs/runner-beta-updates-design.md)

    /// The account's switch for beta releases of its runners, Orbit Cloud included, and of the Mac app: off unless
    /// turned on. The last section of General, on iOS and on the Mac; the words are `PERSONAL_SETTINGS.acceptBetaUpdates`.
    public static let updates = "Updates"
    public static let betaUpdates = "Beta updates"
    public static let betaUpdatesHint = "Your runners, Orbit Cloud included, and the Mac app install beta releases as they ship. Off: each stays on its release until a stable release is out."

    // MARK: Change password (the web's Profile page)

    public static let currentPassword = "Current password"
    public static let newPassword = "New password"
    public static let confirmPassword = "Confirm new password"
    public static let passwordRule = "At least 6 characters"
    public static let passwordsDoNotMatch = "Passwords do not match"
    public static let changePassword = "Change password"
    public static let passwordChanged = "Password changed"

    // MARK: Edit profile (the card Settings' header opens)

    /// What the header does, for VoiceOver: the avatar and name are the button.
    public static let editProfile = "Edit profile"
    /// Over the field — the web Profile page's word for it.
    public static let nameLabel = "Name"
    public static let namePlaceholder = "Your name"
    /// Who sees the name besides its owner: the people in their shared pools, on the member list and
    /// beside each key given. A public link never shows it.
    public static let nameCaption = "People in your shared pools see you by this name."
    public static let saveProfile = "Save profile"
    public static func nameNotSaved(_ reason: String) -> String { "Couldn't save your name — \(reason)." }
    /// The photo's actions. On iOS they are the menu the card's avatar opens, as ChatGPT's is: the
    /// library, the camera (a phone's alone) or Files, and — when there is a photo — taking it away.
    /// The web Profile page and macOS Settings choose a file, in `choosePhoto`'s words.
    public static let photoLibrary = "Photo library"
    public static let takePhoto = "Take photo"
    public static let chooseFile = "Choose file"
    public static let choosePhoto = "Choose photo"
    public static let removePhoto = "Remove photo"
    /// The crop screen's button: the circle's square becomes the card's photo, until Save profile.
    public static let savePhoto = "Save"
    public static func photoNotSaved(_ reason: String) -> String { "Couldn't save your photo — \(reason)." }

    // MARK: Sign out

    public static var signOut: String { OrbitL10n(.en).t(OrbitL10n.Auth.signOut) }
    /// The question the confirmation asks. It names nothing: the server (`orbitd.io`) is the app's
    /// business rather than the person's — ChatGPT's own log out names the account, and this screen
    /// already shows that one row up, so the question would only repeat it.
    public static var signOutTitle: String { OrbitL10n(.en).t(OrbitL10n.Settings.signOutTitle) }

    // MARK: Danger Zone (shared heading for destructive settings sections across the system)

    public static var dangerZone: String { OrbitL10n(.en).t(OrbitL10n.Settings.dangerZone) }

    // MARK: Delete account (App Store Review Guideline 5.1.1(v))

    public static var deleteAccount: String { OrbitL10n(.en).t(OrbitL10n.Settings.deleteAccount) }
    public static var deleteAccountTitle: String { OrbitL10n(.en).t(OrbitL10n.Settings.deleteAccountTitle) }
    /// What deleting does, said before it is done: at once, everywhere, and for good.
    public static var deleteAccountMessage: String { OrbitL10n(.en).t(OrbitL10n.Settings.deleteAccountMessage) }
    public static var deleteAccountConfirm: String { OrbitL10n(.en).t(OrbitL10n.Settings.deleteAccount) }
    public static var deletingAccount: String { OrbitL10n(.en).t(OrbitL10n.Settings.deletingAccount) }
    public static var deleteAccountFailed: String { OrbitL10n(.en).t(OrbitL10n.Settings.deleteAccountFailed) }
}
