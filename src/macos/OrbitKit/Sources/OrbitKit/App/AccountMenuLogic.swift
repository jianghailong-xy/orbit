import Foundation

/// Pure presentation rules for the macOS account menu (`AccountFooter`, mirroring the web's
/// `.tp-account-menu` in `TasksSidePanel.tsx`): the profile header, Appearance choices, Machines
/// summary & list (Orbit Cloud pinned first, OS marks, ready/offline/managed state),
/// and Model routing status. Kept in OrbitKit so every rule is unit-tested independently of SwiftUI.
public enum AccountMenuLogic {

    // MARK: - Profile row

    public struct ProfileRow: Equatable, Sendable {
        public let title: String
        public let subtitle: String
    }

    public static let profileFallbackTitle = OrbitL10n(.en).t(OrbitL10n.Settings.groupProfile)
    public static let viewProfileSubtitle = OrbitL10n(.en).t(OrbitL10n.Common.viewProfile)

    /// What the account menu's leading profile row draws: the account's name and email when both are
    /// present and distinct, otherwise email (or "Profile") over "View profile".
    public static func profile(user: User?, l10n: OrbitL10n = OrbitL10n(.en)) -> ProfileRow {
        let name = user?.name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let email = user?.email.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let title = !name.isEmpty ? name : (!email.isEmpty ? email : l10n.t(OrbitL10n.Settings.groupProfile))
        let subtitle = (!name.isEmpty && !email.isEmpty && name != email) ? email : l10n.t(OrbitL10n.Common.viewProfile)
        return ProfileRow(title: title, subtitle: subtitle)
    }

    // MARK: - Appearance

    public enum ThemeChoice: String, CaseIterable, Identifiable, Sendable {
        case system
        case light
        case dark

        public var id: String { rawValue }

        public func label(l10n: OrbitL10n) -> String {
            switch self {
            case .system: return l10n.t(OrbitL10n.Settings.system)
            case .light: return l10n.t(OrbitL10n.Settings.light)
            case .dark: return l10n.t(OrbitL10n.Settings.dark)
            }
        }

        public var label: String { label(l10n: OrbitL10n(.en)) }

        public var systemImage: String {
            switch self {
            case .system: return "desktopcomputer"
            case .light: return "sun.max"
            case .dark: return "moon"
            }
        }
    }

    public static func currentTheme(_ preferences: UserPreferences?) -> ThemeChoice {
        guard let raw = preferences?.theme else { return .system }
        return ThemeChoice(rawValue: raw) ?? .system
    }

    public static let languageTitle = "Language"

    public static func currentLanguage(_ preferences: UserPreferences?) -> UiLanguagePreference {
        UiLanguagePreference(stored: preferences?.uiLanguage)
    }

    // MARK: - Machines

    public struct MachineRow: Equatable, Identifiable, Sendable {
        public let id: String
        public let name: String
        public let isManaged: Bool
        public let os: String?
        public let ready: Bool
        public let offlineLabel: String?
        /// True for the unified local-Mac entry pinned right below Orbit Cloud on macOS.
        public let isLocalMac: Bool
        /// Server runner ID when this row backs a real runner on the current account, or `nil` for
        /// an unconnected / wrong-server / 404 local-Mac entry.
        public let runnerID: String?
        /// Trailing quiet tag beside the status dot (e.g. `"This Mac"`, `"Off"`, `"Other server"`).
        public let tag: String?
        /// Combined local + server indicator for the unified local-Mac row.
        public let localIndicator: LocalMacSidebarIndicator?
        /// Whose a team's Cloud Machine is (`TeamMachines.listLine`); nil on every other machine.
        public let assignedLine: String?

        public init(
            id: String,
            name: String,
            isManaged: Bool,
            os: String?,
            ready: Bool,
            offlineLabel: String?,
            isLocalMac: Bool = false,
            runnerID: String? = nil,
            tag: String? = nil,
            localIndicator: LocalMacSidebarIndicator? = nil,
            assignedLine: String? = nil
        ) {
            self.id = id
            self.name = name
            self.isManaged = isManaged
            self.os = os
            self.ready = ready
            self.offlineLabel = offlineLabel
            self.isLocalMac = isLocalMac
            self.runnerID = runnerID ?? (isLocalMac ? nil : id)
            self.tag = tag
            self.localIndicator = localIndicator
            self.assignedLine = assignedLine
        }
    }

    public struct MachinesMenu: Equatable, Sendable {
        public let rows: [MachineRow]
        public let onlineCount: Int
        public let summary: String

        public var isEmpty: Bool { rows.isEmpty }

        /// Orbit Cloud when pinned first, else nil.
        public var managedRow: MachineRow? {
            rows.first?.isManaged == true ? rows.first : nil
        }

        /// The user's own machines (everything after the pinned Orbit Cloud row, if any).
        public var ownRows: [MachineRow] {
            rows.first?.isManaged == true ? Array(rows.dropFirst()) : rows
        }
    }

    public static let machinesTitle = OrbitL10n(.en).t(OrbitL10n.Settings.groupMachines)
    public static let machinesNone = OrbitL10n(.en).t(OrbitL10n.Common.none)
    public static let machinesAllOnline = OrbitL10n(.en).t(OrbitL10n.Common.allOnline)
    public static let addMachineTitle = OrbitL10n(.en).t(OrbitL10n.Settings.addMachine)
    public static let appearanceTitle = OrbitL10n(.en).t(OrbitL10n.Settings.appearance)
    public static let helpCenterTitle = OrbitL10n(.en).t(OrbitL10n.Common.navHelpCenter)

    public static func machinesTitle(l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.groupMachines) }
    public static func addMachineTitle(l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.addMachine) }
    public static func appearanceTitle(l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.appearance) }
    public static func helpCenterTitle(l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.navHelpCenter) }

    /// Build the Machines row summary and submenu rows from the live runner snapshot, optional
    /// managed-runner status, and optional macOS local-Mac state. Orbit Cloud is pinned first,
    /// followed by the unified local Mac row (deduplicated from the server runner list) when
    /// provided; every other machine follows in account order with its `os:<goos>` capability.
    public static func machines(
        runners: [Runner],
        managedRunnerID: String?,
        managedStatus: ManagedRunnerStatus?,
        localMac: LocalMacSidebarState? = nil,
        now: Date = Date(),
        l10n: OrbitL10n = OrbitL10n(.en)
    ) -> MachinesMenu {
        let ordered = RunnerPageFormat.managedFirst(runners, managedRunnerID: managedRunnerID)
        let localKey = localMac?.runnerID.map(PublicID.storageKey)
        let serverRows: [MachineRow] = ordered.map { runner in
            let isManaged = RunnerPageFormat.isOwnManaged(runner, managedRunnerID: managedRunnerID)
            let managedRow = ManagedRunnerLogic.row(runnerID: runner.id, status: managedStatus, l10n: l10n)
            let ready = managedRow.map { $0.tone == .ready } ?? !RunnerPageFormat.isOffline(runner, now: now)
            let offlineLabel: String? = ready ? nil : (managedRow?.label ?? RunnerPageCopy.offline(l10n))
            return MachineRow(
                id: runner.id,
                name: RunnerPageFormat.displayName(runner, managedRunnerID: managedRunnerID),
                isManaged: isManaged,
                os: RunnerPageFormat.os(runner),
                ready: ready,
                offlineLabel: offlineLabel,
                assignedLine: TeamMachines.listLine(runner)
            )
        }

        let onlineCount = serverRows.filter(\.ready).count
        let summary: String
        if serverRows.isEmpty {
            summary = l10n.t(OrbitL10n.Common.none)
        } else if onlineCount == serverRows.count {
            summary = l10n.t(OrbitL10n.Common.allOnline)
        } else {
            summary = l10n.t(OrbitL10n.Common.onlineOfTotal, ["online": .number(onlineCount), "total": .number(serverRows.count)])
        }

        guard let localMac else {
            return MachinesMenu(rows: serverRows, onlineCount: onlineCount, summary: summary)
        }

        let managed = serverRows.first?.isManaged == true ? serverRows.first : nil
        let remainingOwn = (managed == nil ? serverRows : Array(serverRows.dropFirst())).filter { row in
            guard let localKey else { return true }
            return PublicID.storageKey(row.id) != localKey
        }
        let localRow = MachineRow(
            id: localMac.runnerID ?? "this-mac",
            name: localMac.title,
            isManaged: false,
            os: "darwin",
            ready: localMac.indicator == .online,
            offlineLabel: localMac.indicator == .offline ? RunnerPageCopy.offline(l10n) : nil,
            isLocalMac: true,
            runnerID: localMac.runnerID,
            tag: localMac.trailingTag,
            localIndicator: localMac.indicator
        )
        var combined: [MachineRow] = []
        if let managed { combined.append(managed) }
        combined.append(localRow)
        combined.append(contentsOf: remainingOwn)
        return MachinesMenu(rows: combined, onlineCount: onlineCount, summary: summary)
    }

    // MARK: - Model routing

    public static func modelRoutingValue(_ preferences: UserPreferences?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        ModelRouting.rowValue(preferences, l10n: l10n)
    }
}
