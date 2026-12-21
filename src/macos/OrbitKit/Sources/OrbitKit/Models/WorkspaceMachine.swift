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

    public var machineCountLabel: String? {
        guard source == "GITHUB", let machines, machines.count != 1 else { return nil }
        return machines.isEmpty ? "No machines attached" : "\(machines.count) machines"
    }

    public func machineRoutingWarning(wakeableRunnerID: String?) -> String? {
        guard source == "GITHUB", let machines else { return nil }
        guard !machines.isEmpty else { return "No machines attached" }
        let available = machines.contains {
            $0.schedulingMode != "MANUAL" && $0.cloneState != "FAILED"
                && ($0.runner?.online != false || $0.runnerId == wakeableRunnerID)
        }
        return available && recommendedMachineId != nil ? nil : "No machine available for Auto routing"
    }

    public var deleteMessage: String {
        let keep = "Its sessions and tasks are kept and stay linked to it."
        guard source == "GITHUB", let count = machines?.count, count > 0 else {
            return "The workspace leaves your list. " + keep
        }
        let attachments = count == 1 ? "its machine is detached" : "all \(count) machines are detached"
        return "The workspace leaves your list and \(attachments). Files stay on each machine. " + keep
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
    public let machines: [Candidate]?
    public let message: String?
    public let full: SlotUse?

    public init(machineId: String?, machines: [Candidate]? = nil, message: String? = nil, full: SlotUse? = nil) {
        self.machineId = machineId
        self.machines = machines
        self.message = message
        self.full = full
    }
}

/// Pure formatting helpers for the new-session machine picker (shared by iOS trigger/sheet and macOS menu).
public enum WorkspaceMachinePickerCopy {
    public static let pickForMe = "Pick for me"
    public static let fullBadge = "Full"
    public static let noMachineReady = "No machine ready"

    /// Full only describes the automatic pick: a pinned session waits on the machine its owner chose.
    public static func activeFull(explicit: WorkspaceMachine?, automatic: WorkspaceMachine?,
                                  preview: WorkspaceMachinePreview?) -> WorkspaceMachinePreview.SlotUse? {
        guard explicit == nil, automatic != nil, preview?.message == nil else { return nil }
        return preview?.full
    }

    /// iOS trigger label: names "Pick for me · <machine>" when automatic, "<machine>" when pinned, or warns when none ready.
    public static func iosLabel(explicit: WorkspaceMachine?, automatic: WorkspaceMachine?) -> String {
        if let explicit { return explicit.name }
        if let automatic { return "\(pickForMe) · \(automatic.name)" }
        return noMachineReady
    }

    public static func accessibility(explicit: WorkspaceMachine?, automatic: WorkspaceMachine?,
                                     full: WorkspaceMachinePreview.SlotUse?) -> String {
        if let explicit { return "Runs on \(explicit.name), pinned" }
        if let automatic {
            return "Runs on \(automatic.name), picked automatically\(full != nil ? ", all slots busy" : "")"
        }
        return "No machine ready. Choose a machine"
    }

    public static func autoDetail(automatic: WorkspaceMachine?, preview: WorkspaceMachinePreview?,
                                  full: WorkspaceMachinePreview.SlotUse?) -> String? {
        if let refusal = preview?.message { return refusal }
        guard let automatic else { return nil }
        if let full {
            return "Now: \(automatic.name) · all \(full.total) slots busy, so it waits for one. No other machine can take it."
        }
        return "Now: \(automatic.name) · first ready machine in priority order"
    }

    public static func machineDetail(machine: WorkspaceMachine, presence: String,
                                     automatic: WorkspaceMachine?, preview: WorkspaceMachinePreview?,
                                     full: WorkspaceMachinePreview.SlotUse?) -> String {
        let clone = machine.cloneState == "FAILED" ? "Clone failed" : machine.cloneState == "CLONING" ? "Cloning" : nil
        let reason: String? = if let full, machine.id == automatic?.id {
            ["All \(full.total) slots busy", full.waiting > 0 ? "\(full.waiting) waiting" : nil]
                .compactMap { $0 }.joined(separator: " · ")
        } else {
            preview?.machines?.first { $0.machineId == machine.id }?.reason
        }
        let tail = machine.schedulingMode == "MANUAL" ? "Manual only" : reason
        return [presence, clone, tail].compactMap { $0 }.joined(separator: " · ")
    }
}
