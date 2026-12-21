import Foundation

/// How a workspace's settings draw one attached machine (board docs/mocks/workspace-settings-redesign, web
/// `WorkspaceMachinesPanel.tsx`): its rank among the Auto machines, its OS and providers in words, and one status
/// merged from its presence and its clone. Shared by the Mac's Settings page and the workspace form on both platforms.
public enum WorkspaceMachineRow {
    public enum Tone: Equatable, Sendable { case ready, off, busy, error }

    public struct Status: Equatable, Sendable {
        public let label: String
        public let tone: Tone
        public init(label: String, tone: Tone) {
            self.label = label
            self.tone = tone
        }
    }

    private static let en = OrbitL10n(.en)

    // The workspace machines panel's words (the web's `WorkspaceMachinesPanel.tsx`), in the UI language;
    // the English-only statics stay for tests.
    public static func lastNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.machinePanelLastMachine) }
    public static var lastNote: String { lastNote(en) }
    public static func reorderLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.machinePanelDragHint) }
    public static var reorderLead: String { reorderLead(en) }
    public static func localLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.machinePanelManageHint) }
    public static var localLead: String { localLead(en) }
    public static func localNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.machinePanelLocalOne) }
    public static var localNote: String { localNote(en) }
    public static func none(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.consoleMachinesNone) }
    public static var none: String { none(en) }
    public static func addMachine(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.machinePanelAdd) }
    public static var addMachine: String { addMachine(en) }
    public static func remove(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.machinePanelRemove) }
    public static var remove: String { remove(en) }
    public static func retry(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.retry) }
    public static var retry: String { retry(en) }
    public static func autoTip(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.machinePanelAutoHint) }
    public static var autoTip: String { autoTip(en) }
    public static func manualTip(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.machinePanelManualHint) }
    public static var manualTip: String { manualTip(en) }
    public static func manualRankTip(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.machinePanelManualNever) }
    public static var manualRankTip: String { manualRankTip(en) }
    /// `Priority 2`: a machine's rank among the Auto ones.
    public static func priority(_ rank: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.machinePanelPriority, ["rank": .text("\(rank)")])
    }

    /// The web's `PROVIDER_NAMES`: a runner's `provider:` capability as people read it.
    static let providerNames: [String: String] = [
        "claude": "Claude", "codex": "Codex", "opencode": "OpenCode", "antigravity": "Antigravity",
        "dsh": "DeepSeek Harness", "cursor": "Cursor", "grok": "Grok", "kimi": "Kimi",
    ]

    /// "Claude", "OpenCode": each `provider:` capability, in the order the runner lists them.
    public static func providers(_ capabilities: [String]) -> [String] {
        capabilities.compactMap { capability in
            guard capability.hasPrefix("provider:") else { return nil }
            let slug = String(capability.dropFirst("provider:".count))
            return providerNames[slug] ?? (slug.prefix(1).uppercased() + slug.dropFirst())
        }
    }

    /// "macOS", "Linux": the runner's `os:` capability, or nil when it reports none.
    public static func os(_ capabilities: [String]) -> String? {
        guard let capability = capabilities.first(where: { $0.hasPrefix("os:") }) else { return nil }
        switch capability {
        case "os:darwin": return "macOS"
        case "os:linux": return "Linux"
        case "os:windows": return "Windows"
        default: return String(capability.dropFirst(3))
        }
    }

    /// Each machine's priority: 1, 2… down the list for the Auto ones; nil for a Manual only one, which Auto never picks.
    public static func ranks(_ schedulingModes: [String]) -> [Int?] {
        var next = 0
        return schedulingModes.map { mode in
            guard mode != "MANUAL" else { return nil }
            next += 1
            return next
        }
    }

    /// One status: the presence when the machine is not up, the clone while it is not done (only where the workspace
    /// clones, from GitHub), else Ready. `presence` is what the machine reads as elsewhere ("Online", "Offline", or a
    /// managed runner's own word, which stands in for Online).
    /// `presence` is in the UI language of `l10n`: its Online is what reads as Ready.
    public static func status(online: Bool, presence: String, cloneState: String?, clones: Bool,
                              progress: Int? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> Status {
        if !online { return Status(label: presence, tone: .off) }
        if clones {
            switch cloneState {
            case "FAILED": return Status(label: l10n.t(OrbitL10n.Sessions.pickerMachineCloneFailed), tone: .error)
            case "CLONING":
                return Status(label: progress.map { l10n.t(OrbitL10n.Projects.machinePanelCloningPercent, ["progress": .text("\($0)")]) }
                    ?? l10n.t(OrbitL10n.Projects.machinePanelCloning), tone: .busy)
            case "PENDING": return Status(label: l10n.t(OrbitL10n.Settings.machineSetupCloneWaiting), tone: .busy)
            default: break
            }
        }
        return Status(label: presence == l10n.t(OrbitL10n.Settings.runnerOnline) ? l10n.t(OrbitL10n.Projects.landingPageReady) : presence,
                      tone: .ready)
    }

    /// A machine in Add a machine's list, before it is attached (web `MachineChoice`): a managed runner's own word and
    /// tone, else Online or Offline. Ready waits for the clone, which only attaching starts.
    public static func choiceStatus(online: Bool, managed: ManagedRunnerRow?, l10n: OrbitL10n = OrbitL10n(.en)) -> Status {
        if let managed {
            switch managed.tone {
            case .ready: return Status(label: managed.label, tone: .ready)
            case .progress: return Status(label: managed.label, tone: .busy)
            case .idle: return Status(label: managed.label, tone: .off)
            case .attention: return Status(label: managed.label, tone: .error)
            }
        }
        return online ? Status(label: l10n.t(OrbitL10n.Settings.runnerOnline), tone: .ready)
            : Status(label: l10n.t(OrbitL10n.Settings.runnerOffline), tone: .off)
    }

    /// The line under a failed clone: the runner's reason when it gave one.
    public static func cloneFailure(_ error: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let error, !error.isEmpty else { return l10n.t(OrbitL10n.Projects.machinePanelCloneFailed) }
        return l10n.t(OrbitL10n.Projects.machinePanelCloneFailedWhy, ["error": .text(error)])
    }
}
