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

    public static let profileFallbackTitle = "Profile"
    public static let viewProfileSubtitle = "View profile"

    /// What the account menu's leading profile row draws: the account's name and email when both are
    /// present and distinct, otherwise email (or "Profile") over "View profile".
    public static func profile(user: User?) -> ProfileRow {
        let name = user?.name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let email = user?.email.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let title = !name.isEmpty ? name : (!email.isEmpty ? email : profileFallbackTitle)
        let subtitle = (!name.isEmpty && !email.isEmpty && name != email) ? email : viewProfileSubtitle
        return ProfileRow(title: title, subtitle: subtitle)
    }

    // MARK: - Appearance

    public enum ThemeChoice: String, CaseIterable, Identifiable, Sendable {
        case system
        case light
        case dark

        public var id: String { rawValue }

        public var label: String {
            switch self {
            case .system: return "System"
            case .light: return "Light"
            case .dark: return "Dark"
            }
        }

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
            localIndicator: LocalMacSidebarIndicator? = nil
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

    public static let machinesTitle = "Machines"
    public static let machinesNone = "None"
    public static let machinesAllOnline = "All online"
    public static let addMachineTitle = "Add a machine"
    public static let appearanceTitle = "Appearance"
    public static let helpCenterTitle = "Help center"

    /// Build the Machines row summary and submenu rows from the live runner snapshot, optional
    /// managed-runner status, and optional macOS local-Mac state. Orbit Cloud is pinned first,
    /// followed by the unified local Mac row (deduplicated from the server runner list) when
    /// provided; every other machine follows in account order with its `os:<goos>` capability.
    public static func machines(
        runners: [Runner],
        managedRunnerID: String?,
        managedStatus: ManagedRunnerStatus?,
        localMac: LocalMacSidebarState? = nil,
        now: Date = Date()
    ) -> MachinesMenu {
        let ordered = RunnerPageFormat.managedFirst(runners, managedRunnerID: managedRunnerID)
        let localKey = localMac?.runnerID.map(PublicID.storageKey)
        let serverRows: [MachineRow] = ordered.map { runner in
            let isManaged = RunnerPageFormat.isManaged(runner, managedRunnerID: managedRunnerID)
            let managedRow = ManagedRunnerLogic.row(runnerID: runner.id, status: managedStatus)
            let ready = managedRow.map { $0.tone == .ready } ?? !RunnerPageFormat.isOffline(runner, now: now)
            let offlineLabel: String? = ready ? nil : (managedRow?.label ?? RunnerPageCopy.RUNNER_OFFLINE)
            return MachineRow(
                id: runner.id,
                name: RunnerPageFormat.displayName(runner, managedRunnerID: managedRunnerID),
                isManaged: isManaged,
                os: RunnerPageFormat.os(runner),
                ready: ready,
                offlineLabel: offlineLabel
            )
        }

        let onlineCount = serverRows.filter(\.ready).count
        let summary: String
        if serverRows.isEmpty {
            summary = machinesNone
        } else if onlineCount == serverRows.count {
            summary = machinesAllOnline
        } else {
            summary = "\(onlineCount) of \(serverRows.count) online"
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
            offlineLabel: localMac.indicator == .offline ? RunnerPageCopy.RUNNER_OFFLINE : nil,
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

    public static func modelRoutingValue(_ preferences: UserPreferences?) -> String {
        ModelRouting.rowValue(preferences)
    }
}
