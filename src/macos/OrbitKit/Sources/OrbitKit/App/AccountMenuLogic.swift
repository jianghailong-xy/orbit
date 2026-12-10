import Foundation

/// Pure presentation rules for the macOS account menu (`AccountFooter`, mirroring the web's
/// `.tp-account-menu` in `TasksSidePanel.tsx`): the profile header, Appearance choices, Machines
/// summary & list (Orbit Cloud pinned first, OS marks, ready/offline/managed state, separator rule),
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

    // MARK: - Machines

    public struct MachineRow: Equatable, Identifiable, Sendable {
        public let id: String
        public let name: String
        public let isManaged: Bool
        public let os: String?
        public let ready: Bool
        public let offlineLabel: String?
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

        /// Matches web `TasksSidePanel.tsx`: a hairline separates Orbit Cloud from your own machines
        /// only when there is at least one other machine below it.
        public var separatesAfterManaged: Bool {
            managedRow != nil && !ownRows.isEmpty
        }
    }

    public static let machinesTitle = "Machines"
    public static let machinesNone = "None"
    public static let machinesAllOnline = "All online"
    public static let addMachineTitle = "Add a machine"
    public static let appearanceTitle = "Appearance"
    public static let helpCenterTitle = "Help center"

    /// Build the Machines row summary and submenu rows from the live runner snapshot and optional
    /// managed-runner status. Orbit Cloud is pinned first and uses its managed row state (`Asleep`,
    /// `Waking up…`, etc.) in place of heartbeat online/offline; every other machine uses heartbeat
    /// presence (`RunnerPageFormat.isOffline`) and its `os:<goos>` capability.
    public static func machines(
        runners: [Runner],
        managedRunnerID: String?,
        managedStatus: ManagedRunnerStatus?,
        now: Date = Date()
    ) -> MachinesMenu {
        let ordered = RunnerPageFormat.managedFirst(runners, managedRunnerID: managedRunnerID)
        let rows: [MachineRow] = ordered.map { runner in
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
        let onlineCount = rows.filter(\.ready).count
        let summary: String
        if rows.isEmpty {
            summary = machinesNone
        } else if onlineCount == rows.count {
            summary = machinesAllOnline
        } else {
            summary = "\(onlineCount) of \(rows.count) online"
        }
        return MachinesMenu(rows: rows, onlineCount: onlineCount, summary: summary)
    }

    // MARK: - Model routing

    public static func modelRoutingValue(_ preferences: UserPreferences?) -> String {
        ModelRouting.rowValue(preferences)
    }
}
