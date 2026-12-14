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

    public var name: String { runner.map { RunnerPageFormat.displayName($0) } ?? runnerId }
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
    }

    public let machineId: String?
    public let machines: [Candidate]?
    public let message: String?
}
