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

    public static let lastNote = "Cannot remove the last machine. Delete the workspace instead."
    public static let reorderLead = "Drag to reorder. Auto uses the first eligible machine in priority order."
    public static let localLead = "Manage where this workspace runs."
    public static let localNote = "Local-folder workspaces run on one machine."
    public static let none = "No machines attached. Add a machine to start new sessions in this workspace."
    public static let addMachine = "+ Add machine"
    public static let remove = "Remove from workspace"
    public static let retry = "Retry"
    public static let autoTip = "Auto: new sessions can land here, in priority order."
    public static let manualTip = "Manual only: runs sessions only when someone picks this machine."
    public static let manualRankTip = "Manual only: Auto never picks it"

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
    public static func status(online: Bool, presence: String, cloneState: String?, clones: Bool,
                              progress: Int? = nil) -> Status {
        if !online { return Status(label: presence, tone: .off) }
        if clones {
            switch cloneState {
            case "FAILED": return Status(label: "Clone failed", tone: .error)
            case "CLONING": return Status(label: progress.map { "Cloning \($0)%" } ?? "Cloning…", tone: .busy)
            case "PENDING": return Status(label: "Waiting to clone", tone: .busy)
            default: break
            }
        }
        return Status(label: presence == "Online" ? "Ready" : presence, tone: .ready)
    }

    /// A machine in Add a machine's list, before it is attached (web `MachineChoice`): a managed runner's own word and
    /// tone, else Online or Offline. Ready waits for the clone, which only attaching starts.
    public static func choiceStatus(online: Bool, managed: ManagedRunnerRow?) -> Status {
        if let managed {
            switch managed.tone {
            case .ready: return Status(label: managed.label, tone: .ready)
            case .progress: return Status(label: managed.label, tone: .busy)
            case .idle: return Status(label: managed.label, tone: .off)
            case .attention: return Status(label: managed.label, tone: .error)
            }
        }
        return online ? Status(label: "Online", tone: .ready) : Status(label: "Offline", tone: .off)
    }

    /// The line under a failed clone: the runner's reason when it gave one.
    public static func cloneFailure(_ error: String?) -> String {
        guard let error, !error.isEmpty else { return "Couldn't clone the repository." }
        return "Couldn't clone: \(error)"
    }
}
