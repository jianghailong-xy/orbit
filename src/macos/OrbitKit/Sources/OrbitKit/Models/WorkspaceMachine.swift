import Foundation

/// An active attachment. The server returns these in priority order, with a presence snapshot
/// of the runner. The attachment ID and the runner ID address different resources.
public struct WorkspaceMachine: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let runnerId: String
    public let runner: Runner?
    public let schedulingMode: String
    public let workDir: String?
    public let cloneState: String?
    public let cloneError: String?
    /// BIGINT columns serialized as strings by the control plane; numbers are accepted too.
    public let workDirFreeBytes: Int64?
    public let workDirTotalBytes: Int64?

    public var name: String { runner.map { RunnerPageFormat.displayName($0) } ?? runnerId }

    public init(id: String, runnerId: String, runner: Runner? = nil, schedulingMode: String,
                workDir: String? = nil, cloneState: String? = nil, cloneError: String? = nil,
                workDirFreeBytes: Int64? = nil, workDirTotalBytes: Int64? = nil) {
        self.id = id
        self.runnerId = runnerId
        self.runner = runner
        self.schedulingMode = schedulingMode
        self.workDir = workDir
        self.cloneState = cloneState
        self.cloneError = cloneError
        self.workDirFreeBytes = workDirFreeBytes
        self.workDirTotalBytes = workDirTotalBytes
    }

    private enum CodingKeys: String, CodingKey {
        case id, runnerId, runner, schedulingMode, workDir, cloneState, cloneError
        case workDirFreeBytes, workDirTotalBytes
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        runnerId = try c.decode(String.self, forKey: .runnerId)
        runner = try c.decodeIfPresent(Runner.self, forKey: .runner)
        schedulingMode = try c.decode(String.self, forKey: .schedulingMode)
        workDir = try c.decodeIfPresent(String.self, forKey: .workDir)
        cloneState = try c.decodeIfPresent(String.self, forKey: .cloneState)
        cloneError = try c.decodeIfPresent(String.self, forKey: .cloneError)
        workDirFreeBytes = c.flexibleInt64(forKey: .workDirFreeBytes)
        workDirTotalBytes = c.flexibleInt64(forKey: .workDirTotalBytes)
    }
}

public enum WorkspaceMachineChange: Sendable {
    case attach(runnerID: String, workDir: String?)
    case detach(machineID: String)
    case reorder(machineIDs: [String])
    case scheduling(machineID: String, automatic: Bool)
    case retryClone(machineID: String)
}

extension Agent {
    public var hasNoMachines: Bool { source == "GITHUB" && machines?.isEmpty == true }

    public var recommendedMachine: WorkspaceMachine? { machines?.first { $0.id == recommendedMachineId } }

    public var recommendedRunnerID: String? {
        if hasNoMachines { return nil }
        return recommendedMachine?.runnerId ?? machines?.first?.runnerId ?? runnerId
    }

    /// Older workspace rows and cached launch snapshots only identify the primary runner.
    public var attachedRunnerIDs: [String] {
        machines?.map(\.runnerId) ?? [runnerId].compactMap { $0 }
    }

    /// The attachment for `runnerID`, compared canonically across UUID / public-ID spellings.
    public func attachedMachine(forRunner runnerID: String) -> WorkspaceMachine? {
        let key = PublicID.storageKey(runnerID)
        return machines?.first { PublicID.storageKey($0.runnerId) == key }
    }

    public var machineCountLabel: String? { machineCountLabel(OrbitL10n(.en)) }
    public func machineCountLabel(_ l10n: OrbitL10n) -> String? {
        guard source == "GITHUB", let machines, machines.count != 1 else { return nil }
        return machines.isEmpty ? l10n.t(OrbitL10n.Projects.listNoMachines)
            : l10n.t(OrbitL10n.Common.machinesCount, ["count": .number(machines.count)])
    }

    public func machineRoutingWarning(wakeableRunnerID: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard source == "GITHUB", let machines else { return nil }
        guard !machines.isEmpty else { return l10n.t(OrbitL10n.Projects.listNoMachines) }
        let available = machines.contains {
            $0.schedulingMode != "MANUAL" && $0.cloneState != "FAILED"
                && ($0.runner?.online != false || $0.runnerId == wakeableRunnerID)
        }
        return available && recommendedMachineId != nil ? nil : l10n.t(OrbitL10n.Projects.listNoAutoMachine)
    }

    public var deleteMessage: String { deleteMessage(OrbitL10n(.en)) }
    public func deleteMessage(_ l10n: OrbitL10n) -> String {
        guard source == "GITHUB", let count = machines?.count, count > 0 else {
            return l10n.t(OrbitL10n.Projects.machineDeleteWorkspace)
        }
        return l10n.t(OrbitL10n.Projects.machineDeleteWorkspaceMachines, ["count": .number(count)])
    }
}

/// The dry-run placement response. A refusal can still explain each machine in the picker.
public struct WorkspaceMachinePreview: Decodable, Equatable, Sendable {
    public struct Candidate: Decodable, Equatable, Sendable {
        public let machineId: String
        public let reason: String

        public init(machineId: String, reason: String) {
            self.machineId = machineId
            self.reason = reason
        }
    }

    /// The automatic pick's slot counts when every one is taken and the session would wait for one.
    public struct SlotUse: Decodable, Equatable, Sendable {
        public let busy: Int
        public let waiting: Int
        public let total: Int

        public init(busy: Int, waiting: Int, total: Int) {
            self.busy = busy
            self.waiting = waiting
            self.total = total
        }
    }

    public let machineId: String?
    public let runnerId: String?
    public let machines: [Candidate]?
    public let message: String?
    public let full: SlotUse?
    /// The pick is the Team Cloud Machine, and whether the reader can have one of their own.
    public let teamShared: Bool?
    public let canEnsureOwnMachine: Bool?

    public init(machineId: String?, machines: [Candidate]? = nil, message: String? = nil, full: SlotUse? = nil,
                teamShared: Bool? = nil, canEnsureOwnMachine: Bool? = nil, runnerId: String? = nil) {
        self.machineId = machineId
        self.runnerId = runnerId
        self.machines = machines
        self.message = message
        self.full = full
        self.teamShared = teamShared
        self.canEnsureOwnMachine = canEnsureOwnMachine
    }
}

/// Pure formatting helpers for the new-session machine picker (shared by iOS trigger/sheet and macOS menu), in
/// the UI language (the web's `ComposerMachinePicker`, `sessions.pickerMachine*`); English by default.
public enum WorkspaceMachinePickerCopy {
    private static let en = OrbitL10n(.en)
    public static func pickForMe(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.pickerMachineForMe) }
    public static var pickForMe: String { pickForMe(en) }
    public static func fullBadge(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.pickerMachineFull) }
    public static var fullBadge: String { fullBadge(en) }
    public static func noMachineReady(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.pickerMachineNone) }
    public static var noMachineReady: String { noMachineReady(en) }

    /// Full only describes the automatic pick: a pinned session waits on the machine its owner chose.
    public static func activeFull(explicit: WorkspaceMachine?, automatic: WorkspaceMachine?,
                                  preview: WorkspaceMachinePreview?) -> WorkspaceMachinePreview.SlotUse? {
        guard explicit == nil, automatic != nil, preview?.message == nil else { return nil }
        return preview?.full
    }

    /// iOS trigger label: names "Pick for me · <machine>" when automatic, "<machine>" when pinned, or warns when none ready.
    public static func iosLabel(explicit: WorkspaceMachine?, automatic: WorkspaceMachine?,
                                l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let explicit { return explicit.name }
        if let automatic { return "\(pickForMe(l10n)) · \(automatic.name)" }
        return noMachineReady(l10n)
    }

    public static func accessibility(explicit: WorkspaceMachine?, automatic: WorkspaceMachine?,
                                     full: WorkspaceMachinePreview.SlotUse?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let explicit { return l10n.t(OrbitL10n.Sessions.pickerMachinePinned, ["machine": .text(explicit.name)]) }
        if let automatic {
            return l10n.t(full != nil ? OrbitL10n.Sessions.pickerMachineAutoFull : OrbitL10n.Sessions.pickerMachineAuto,
                          ["machine": .text(automatic.name)])
        }
        return l10n.t(OrbitL10n.Sessions.pickerMachineChoose)
    }

    /// The pill's tooltip (the web's `title`): where the session runs and why, or the server's refusal.
    public static func help(explicit: WorkspaceMachine?, automatic: WorkspaceMachine?, preview: WorkspaceMachinePreview?,
                            full: WorkspaceMachinePreview.SlotUse?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let explicit { return l10n.t(OrbitL10n.Sessions.pickerMachinePinnedTip, ["machine": .text(explicit.name)]) }
        if let automatic {
            if let full {
                return l10n.t(OrbitL10n.Sessions.pickerMachineFullTip,
                              ["machine": .text(automatic.name), "total": .text("\(full.total)")])
            }
            return l10n.t(OrbitL10n.Sessions.pickerMachineAutoTip, ["machine": .text(automatic.name)])
        }
        return preview?.message ?? l10n.t(OrbitL10n.Sessions.pickerMachineNoneTip)
    }

    public static func autoDetail(automatic: WorkspaceMachine?, preview: WorkspaceMachinePreview?,
                                  full: WorkspaceMachinePreview.SlotUse?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if let refusal = preview?.message { return refusal }
        guard let automatic else { return nil }
        if let full {
            return l10n.t(OrbitL10n.Sessions.pickerMachineNowFull,
                          ["machine": .text(automatic.name), "total": .text("\(full.total)")])
        }
        return l10n.t(OrbitL10n.Sessions.pickerMachineNowFirst, ["machine": .text(automatic.name)])
    }

    public static func machineDetail(machine: WorkspaceMachine, presence: String,
                                     automatic: WorkspaceMachine?, preview: WorkspaceMachinePreview?,
                                     full: WorkspaceMachinePreview.SlotUse?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let clone = machine.cloneState == "FAILED" ? l10n.t(OrbitL10n.Sessions.pickerMachineCloneFailed)
            : machine.cloneState == "CLONING" ? l10n.t(OrbitL10n.Sessions.pickerMachineCloning) : nil
        let reason: String? = if let full, machine.id == automatic?.id {
            [l10n.t(OrbitL10n.Sessions.pickerMachineAllBusy, ["total": .text("\(full.total)")]),
             full.waiting > 0 ? l10n.t(OrbitL10n.Sessions.pickerMachineWaiting, ["count": .text("\(full.waiting)")]) : nil]
                .compactMap { $0 }.joined(separator: " · ")
        } else {
            preview?.machines?.first { $0.machineId == machine.id }?.reason
        }
        let tail = machine.schedulingMode == "MANUAL" ? l10n.t(OrbitL10n.Sessions.pickerMachineManual) : reason
        return [presence, clone, tail].compactMap { $0 }.joined(separator: " · ")
    }
}
