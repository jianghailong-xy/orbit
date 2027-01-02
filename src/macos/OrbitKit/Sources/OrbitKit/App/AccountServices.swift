import Foundation

// Settings → Apps (docs/cloud-services-design.md §6; web `ServicesPage.tsx`, `AppPanel.tsx`, `AppConfiguration.tsx`,
// `AppDialogs.tsx`, `appStatus.tsx`, `appFacts.tsx`, `restoreUndoCopy.ts`).

public struct ServiceSecretStatus: Decodable, Equatable, Sendable {
    public let component: String
    public let name: String
    public let set: Bool

    public init(component: String, name: String, set: Bool) {
        self.component = component
        self.name = name
        self.set = set
    }
}

public struct ServiceSecretMetadata: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let component: String
    public let name: String
    public let createdAt: String
    public let updatedAt: String
}

public struct ServiceComponentSecret: Decodable, Equatable, Sendable {
    public let name: String
    public let required: Bool
    public let set: Bool

    public init(name: String, required: Bool, set: Bool) {
        self.name = name
        self.required = required
        self.set = set
    }
}

public struct ServiceNotKeptPath: Decodable, Equatable, Sendable {
    public let path: String
    public let reason: String

    public init(path: String, reason: String) {
        self.path = path
        self.reason = reason
    }
}

public struct ServiceComponent: Decodable, Identifiable, Equatable, Sendable {
    public let name: String
    public let preset: String? // "postgres" | nil
    public let hasUrl: Bool
    public let sourceKind: String // "SANDBOX" | "IMAGE"
    public let imageRef: String?
    public let port: Int
    public let environment: [String: String]
    public let secrets: [ServiceComponentSecret]
    public let setByOrbit: [String]
    public let notKept: [ServiceNotKeptPath]
    public let health: String? // "HEALTHY" | "UNHEALTHY" | nil
    public let healthDetail: String?
    public var id: String { name }

    public init(name: String, preset: String? = nil, hasUrl: Bool = true, sourceKind: String = "SANDBOX",
                imageRef: String? = nil, port: Int = 3000, environment: [String: String] = [:],
                secrets: [ServiceComponentSecret] = [], setByOrbit: [String] = [], notKept: [ServiceNotKeptPath] = [],
                health: String? = nil, healthDetail: String? = nil) {
        self.name = name
        self.preset = preset
        self.hasUrl = hasUrl
        self.sourceKind = sourceKind
        self.imageRef = imageRef
        self.port = port
        self.environment = environment
        self.secrets = secrets
        self.setByOrbit = setByOrbit
        self.notKept = notKept
        self.health = health
        self.healthDetail = healthDetail
    }

    private enum CodingKeys: String, CodingKey {
        case name, preset, hasUrl, sourceKind, imageRef, port, environment, secrets, setByOrbit, notKept, health, healthDetail
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        preset = try c.decodeIfPresent(String.self, forKey: .preset)
        hasUrl = try c.decodeIfPresent(Bool.self, forKey: .hasUrl) ?? false
        sourceKind = try c.decodeIfPresent(String.self, forKey: .sourceKind) ?? "SANDBOX"
        imageRef = try c.decodeIfPresent(String.self, forKey: .imageRef)
        port = try c.decodeIfPresent(Int.self, forKey: .port) ?? 0
        environment = try c.decodeIfPresent([String: String].self, forKey: .environment) ?? [:]
        secrets = try c.decodeIfPresent([ServiceComponentSecret].self, forKey: .secrets) ?? []
        setByOrbit = try c.decodeIfPresent([String].self, forKey: .setByOrbit) ?? []
        notKept = try c.decodeIfPresent([ServiceNotKeptPath].self, forKey: .notKept) ?? []
        health = try c.decodeIfPresent(String.self, forKey: .health)
        healthDetail = try c.decodeIfPresent(String.self, forKey: .healthDetail)
    }
}

public struct ServiceRestoreView: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let kind: String // "RESTORE" | "TEST"
    public let state: String // "RUNNING" | "DONE" | "FAILED"
    public let backupId: String
    public let targetAt: String?
    public let undoBackupId: String?
    public let failure: String?
    public let startedAt: String
    public let endedAt: String?
}

public struct ServiceBackupFailure: Decodable, Equatable, Sendable {
    public let at: String
    public let reason: String
}

public struct ServiceDatabaseBackup: Decodable, Equatable, Sendable {
    public let state: String // "WAITING" | "OK" | "LATE"
    public let completeUntil: String?
    public let lastFailure: ServiceBackupFailure?
}

public struct ServiceBackupView: Decodable, Equatable, Sendable {
    public let state: String // "OFF" | "NOTHING_TO_BACK_UP" | "WAITING" | "OK" | "LATE"
    public let lastGoodAt: String?
    public let lastFailure: ServiceBackupFailure?
    public let database: ServiceDatabaseBackup?
    public let restore: ServiceRestoreView?
    public let restoreTest: ServiceRestoreView?

    public init(state: String = "OK", lastGoodAt: String? = nil, lastFailure: ServiceBackupFailure? = nil,
                database: ServiceDatabaseBackup? = nil, restore: ServiceRestoreView? = nil, restoreTest: ServiceRestoreView? = nil) {
        self.state = state
        self.lastGoodAt = lastGoodAt
        self.lastFailure = lastFailure
        self.database = database
        self.restore = restore
        self.restoreTest = restoreTest
    }
}

public struct ServiceBackupMoment: Decodable, Equatable, Sendable {
    public let from: String
    public let to: String
}

public struct ServiceBackupFolderSize: Decodable, Equatable, Sendable {
    public let name: String
    public let files: Int
    public let bytes: Int
}

public struct ServiceBackupCopy: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let kind: String // "HOURLY" | "BEFORE_RESTORE"
    public let dataAt: String
    public let folders: [ServiceBackupFolderSize]
}

public struct ServiceBackupList: Decodable, Equatable, Sendable {
    public let moments: [ServiceBackupMoment]
    public let backups: [ServiceBackupCopy]
    public let restoreUndoOffer: String? // "offers" | "withholds" | "unknown"
}

public struct ServicePendingChange: Decodable, Equatable, Sendable {
    public let component: String
    public let kind: String
    public let name: String
}

public struct ServiceDiskReading: Decodable, Equatable, Sendable {
    public let totalBytes: Int
    public let usedBytes: Int
    public let freeBytes: Int
    public let low: Bool
    public let largestFolder: String?
    public let measuredAt: String
}

public struct ServiceFolderView: Decodable, Identifiable, Equatable, Sendable {
    public let name: String
    public let path: String
    public let component: String
    public let mounted: Bool
    public let fromImage: Bool
    public let usedBytes: Int?
    public var id: String { name }
}

public struct ServiceReleaseSummary: Decodable, Equatable, Sendable {
    public let sequence: Int
    public let liveAt: String?
    public let changed: [String]

    private enum CodingKeys: String, CodingKey { case sequence, liveAt, changed }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sequence = try c.decode(Int.self, forKey: .sequence)
        liveAt = try c.decodeIfPresent(String.self, forKey: .liveAt)
        changed = try c.decodeIfPresent([String].self, forKey: .changed) ?? []
    }
}

public struct ServiceNextRelease: Decodable, Equatable, Sendable {
    public let sequence: Int
}

public struct ServiceDeployFailure: Decodable, Equatable, Sendable {
    public let sequence: Int
    public let failure: String?
    public let at: String?
    public let changed: [String]

    private enum CodingKeys: String, CodingKey { case sequence, failure, at, changed }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sequence = try c.decode(Int.self, forKey: .sequence)
        failure = try c.decodeIfPresent(String.self, forKey: .failure)
        at = try c.decodeIfPresent(String.self, forKey: .at)
        changed = try c.decodeIfPresent([String].self, forKey: .changed) ?? []
    }
}

public struct HostedService: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let purpose: String?
    public let state: String
    public let components: [ServiceComponent]
    public let pendingChanges: [ServicePendingChange]
    public let url: String?
    public let port: Int
    public let visibility: String // "owner" | "public"
    public let publicUntil: String?
    public let publicUntilTurnedOff: Bool
    public let publicBlocked: Bool
    public let pendingPublicApproval: Bool
    public let backup: ServiceBackupView
    public let cpuMillis: Int
    public let memoryMiB: Int
    public let diskGiB: Int
    public let disk: ServiceDiskReading?
    public let secrets: [ServiceSecretStatus]
    public let folders: [ServiceFolderView]
    public let currentRelease: ServiceReleaseSummary?
    public let nextRelease: ServiceNextRelease?
    public let previousRelease: ServiceReleaseSummary?
    public let lastDeployFailure: ServiceDeployFailure?
    public let health: String?
    public let healthDetail: String?
    public let unhealthySince: String?
    public let nextRetryAt: String?
    public let recovering: Bool
    public let canRestore: Bool
    public let stopReason: String?
    public let planEnded: Bool?
    public let failure: String?

    private enum CodingKeys: String, CodingKey {
        case id, name, purpose, state, components, pendingChanges, url, port, visibility, publicUntil
        case publicUntilTurnedOff, publicBlocked, pendingPublicApproval, backup, cpuMillis, memoryMiB, diskGiB, disk
        case secrets, folders, currentRelease, nextRelease, previousRelease, lastDeployFailure
        case health, healthDetail, unhealthySince, nextRetryAt, recovering, canRestore, stopReason, planEnded, failure
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        purpose = try c.decodeIfPresent(String.self, forKey: .purpose)
        state = try c.decode(String.self, forKey: .state)
        components = try c.decodeIfPresent([ServiceComponent].self, forKey: .components) ?? []
        pendingChanges = try c.decodeIfPresent([ServicePendingChange].self, forKey: .pendingChanges) ?? []
        url = try c.decodeIfPresent(String.self, forKey: .url)
        port = try c.decodeIfPresent(Int.self, forKey: .port) ?? 0
        visibility = try c.decodeIfPresent(String.self, forKey: .visibility) ?? "owner"
        publicUntil = try c.decodeIfPresent(String.self, forKey: .publicUntil)
        publicUntilTurnedOff = try c.decodeIfPresent(Bool.self, forKey: .publicUntilTurnedOff) ?? false
        publicBlocked = try c.decodeIfPresent(Bool.self, forKey: .publicBlocked) ?? false
        pendingPublicApproval = try c.decodeIfPresent(Bool.self, forKey: .pendingPublicApproval) ?? false
        backup = try c.decodeIfPresent(ServiceBackupView.self, forKey: .backup) ?? ServiceBackupView()
        cpuMillis = try c.decodeIfPresent(Int.self, forKey: .cpuMillis) ?? 1000
        memoryMiB = try c.decodeIfPresent(Int.self, forKey: .memoryMiB) ?? 1024
        diskGiB = try c.decodeIfPresent(Int.self, forKey: .diskGiB) ?? 8
        disk = try c.decodeIfPresent(ServiceDiskReading.self, forKey: .disk)
        secrets = try c.decodeIfPresent([ServiceSecretStatus].self, forKey: .secrets) ?? []
        folders = try c.decodeIfPresent([ServiceFolderView].self, forKey: .folders) ?? []
        currentRelease = try c.decodeIfPresent(ServiceReleaseSummary.self, forKey: .currentRelease)
        nextRelease = try c.decodeIfPresent(ServiceNextRelease.self, forKey: .nextRelease)
        previousRelease = try c.decodeIfPresent(ServiceReleaseSummary.self, forKey: .previousRelease)
        lastDeployFailure = try c.decodeIfPresent(ServiceDeployFailure.self, forKey: .lastDeployFailure)
        health = try c.decodeIfPresent(String.self, forKey: .health)
        healthDetail = try c.decodeIfPresent(String.self, forKey: .healthDetail)
        unhealthySince = try c.decodeIfPresent(String.self, forKey: .unhealthySince)
        nextRetryAt = try c.decodeIfPresent(String.self, forKey: .nextRetryAt)
        recovering = try c.decodeIfPresent(Bool.self, forKey: .recovering) ?? false
        canRestore = try c.decodeIfPresent(Bool.self, forKey: .canRestore) ?? false
        stopReason = try c.decodeIfPresent(String.self, forKey: .stopReason)
        planEnded = try c.decodeIfPresent(Bool.self, forKey: .planEnded)
        failure = try c.decodeIfPresent(String.self, forKey: .failure)
    }
}

public struct ServiceLogsResult: Decodable, Equatable, Sendable {
    public let data: String
}

public enum AccountServices {
    public enum Tone: String, Equatable, Sendable {
        case healthy, deploying, warning, danger, stopped
    }

    public static let activePollStates: Set<String> = ["PROVISIONING", "DEPLOYING", "STOPPING", "QUEUED"]
    public static let liveLogStates: Set<String> = ["PROVISIONING", "DEPLOYING", "RUNNING", "CRASH_LOOP"]
    public static let settledStates: Set<String> = ["RUNNING", "STOPPED", "FAILED", "CRASH_LOOP"]
    public static let volumeMissingDetail = "The hosted service volume is missing."

    public static func when(_ iso: String, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        AccountSandboxes.formatPublicUntil(iso, timeZone: timeZone, l10n: l10n)
    }

    public static func since(_ iso: String, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let date = RelativeTime.parse(iso) else { return iso }
        let minutes = Int(floor(now.timeIntervalSince(date) / 60))
        if minutes < 1 { return l10n.t(OrbitL10n.Settings.servicesJustNow) }
        if minutes < 60 { return l10n.t(OrbitL10n.Settings.servicesMinutesAgo, ["minutes": .number(minutes)]) }
        if minutes < 24 * 60 { return l10n.t(OrbitL10n.Settings.servicesHoursAgo, ["hours": .number(minutes / 60)]) }
        let days = minutes / (24 * 60)
        return l10n.t(days == 1 ? OrbitL10n.Settings.servicesDayAgo : OrbitL10n.Settings.servicesDaysAgo, ["days": .number(days)])
    }

    public static func coresText(_ cpuMillis: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let cores = Double(cpuMillis) / 1000.0
        let text = AccountSandboxes.coreHoursNumber(cores, l10n: l10n)
        return l10n.t(cpuMillis <= 1000 ? OrbitL10n.Settings.servicesCoreSingle : OrbitL10n.Settings.servicesCorePlural,
                      ["cores": .text(text)])
    }

    public static func listText(_ names: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if names.count < 2 { return names.joined() }
        let comma = l10n.t(OrbitL10n.Settings.servicesListComma)
        let andWord = l10n.t(OrbitL10n.Settings.servicesListAnd)
        return names.dropLast().joined(separator: comma) + andWord + names.last!
    }

    public static func publicLabel(_ service: HostedService, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let until = service.publicUntil {
            return l10n.t(OrbitL10n.Settings.servicesPublicUntil, ["time": .text(when(until, l10n: l10n))])
        }
        return l10n.t(OrbitL10n.Settings.servicesPublicUntilOff)
    }

    public static func postgresName(_ imageRef: String?) -> String {
        if let ref = imageRef, ref.hasPrefix("postgres:") {
            let after = ref.dropFirst("postgres:".count)
            let digits = after.prefix { $0.isNumber }
            if !digits.isEmpty { return "Postgres \(digits)" }
        }
        return "Postgres"
    }

    public static func partLabel(_ component: ServiceComponent) -> String {
        component.preset != nil ? postgresName(component.imageRef) : component.name
    }

    public static func partKind(_ component: ServiceComponent, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if component.preset != nil { return postgresName(component.imageRef) }
        if component.sourceKind == "SANDBOX" { return l10n.t(OrbitL10n.Settings.servicesFromSandbox) }
        return (component.imageRef ?? "").components(separatedBy: "@").first ?? ""
    }

    public static func isRestoring(_ service: HostedService) -> Bool {
        service.state == "DEPLOYING" && service.backup.restore?.state == "RUNNING"
    }

    public static func stateInfo(state: String, health: String? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> (label: String, tone: Tone) {
        if health == "UNHEALTHY" { return (l10n.t(OrbitL10n.Settings.servicesStateUnhealthy), .warning) }
        switch state {
        case "RUNNING":
            return (l10n.t(OrbitL10n.Settings.servicesStateHealthy), .healthy)
        case "PROVISIONING", "DEPLOYING":
            return (l10n.t(OrbitL10n.Settings.servicesStateDeploying), .deploying)
        case "QUEUED":
            return (l10n.t(OrbitL10n.Settings.servicesStateQueued), .deploying)
        case "AWAITING_SECRETS":
            return (l10n.t(OrbitL10n.Settings.servicesStateAwaitingSecrets), .warning)
        case "CRASH_LOOP":
            return (l10n.t(OrbitL10n.Settings.servicesStateCrashLoop), .danger)
        case "FAILED":
            return (l10n.t(OrbitL10n.Settings.servicesStateFailed), .danger)
        default:
            return (l10n.t(OrbitL10n.Settings.servicesStateStopped), .stopped)
        }
    }

    public static func badgeInfo(_ service: HostedService, l10n: OrbitL10n = OrbitL10n(.en)) -> (label: String, tone: Tone) {
        if isRestoring(service) { return (l10n.t(OrbitL10n.Settings.servicesStateRestoring), .deploying) }
        if service.state == "DEPLOYING" && service.health != "UNHEALTHY" && service.nextRelease == nil {
            return (l10n.t(OrbitL10n.Settings.servicesStateStarting), .deploying)
        }
        return stateInfo(state: service.state, health: service.health, l10n: l10n)
    }

    public static func runningNowLine(runningCount: Int, cores: Double, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if runningCount == 0 { return l10n.t(OrbitL10n.Settings.servicesRunningNone) }
        let coresLabel = coresText(Int((cores * 1000).rounded()), l10n: l10n)
        if runningCount == 1 {
            return l10n.t(OrbitL10n.Settings.servicesRunningOne, ["cores": .text(coresLabel)])
        }
        return l10n.t(OrbitL10n.Settings.servicesRunningMany, ["count": .number(runningCount), "cores": .text(coresLabel)])
    }

    public static func appProblem(_ service: HostedService, l10n: OrbitL10n = OrbitL10n(.en)) -> (tone: Tone, text: String)? {
        if let failure = service.failure, !failure.isEmpty { return (.danger, failure) }
        if service.health == "UNHEALTHY" {
            let detail = service.healthDetail?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if let since = service.unhealthySince {
                let time = when(since, l10n: l10n)
                return (.warning, detail.isEmpty
                    ? l10n.t(OrbitL10n.Settings.servicesProblemUnhealthySinceNoDetail, ["time": .text(time)])
                    : l10n.t(OrbitL10n.Settings.servicesProblemUnhealthySince, ["time": .text(time), "detail": .text(detail)]))
            }
            return (.warning, detail.isEmpty
                ? l10n.t(OrbitL10n.Settings.servicesProblemUnhealthyNoDetail)
                : l10n.t(OrbitL10n.Settings.servicesProblemUnhealthy, ["detail": .text(detail)]))
        }
        if service.state == "CRASH_LOOP", let retryAt = service.nextRetryAt {
            return (.danger, l10n.t(OrbitL10n.Settings.servicesProblemCrashLoopRetry, ["time": .text(when(retryAt, l10n: l10n))]))
        }
        if service.state == "STOPPED" || service.state == "STOPPING" {
            if service.stopReason == "PLAN_LIMIT" { return (.warning, l10n.t(OrbitL10n.Settings.servicesStoppedPlanLimit)) }
            if service.stopReason == "PLAN_NOT_STARTED" {
                return (.warning, l10n.t(service.planEnded == true ? OrbitL10n.Settings.servicesStoppedPlanEnded : OrbitL10n.Settings.servicesStoppedPlanNotStarted))
            }
        }
        return nil
    }

    public static func backupNote(_ service: HostedService, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let backup = service.backup
        let at = backup.database?.completeUntil ?? backup.lastGoodAt
        switch backup.state {
        case "OFF": return l10n.t(OrbitL10n.Settings.servicesBackupOff)
        case "NOTHING_TO_BACK_UP": return l10n.t(OrbitL10n.Settings.servicesBackupNothing)
        case "WAITING": return l10n.t(OrbitL10n.Settings.servicesBackupWaiting)
        case "LATE":
            if let last = backup.lastGoodAt {
                return l10n.t(OrbitL10n.Settings.servicesBackupLateAt, ["ago": .text(since(last, now: now, l10n: l10n))])
            }
            return l10n.t(OrbitL10n.Settings.servicesBackupLate)
        default:
            if let at { return l10n.t(OrbitL10n.Settings.servicesBackupOk, ["ago": .text(since(at, now: now, l10n: l10n))]) }
            return l10n.t(OrbitL10n.Settings.servicesBackupWaiting)
        }
    }

    public static func filePaths(_ service: HostedService) -> [String] {
        let dbs = Set(service.components.filter { $0.preset != nil }.map(\.name))
        return service.folders.filter { $0.mounted && !dbs.contains($0.component) }.map(\.path)
    }

    public static func restoreUndoOffer(for service: HostedService) -> String {
        if service.healthDetail == volumeMissingDetail { return "withholds" }
        if settledStates.contains(service.state) { return "offers" }
        return "unknown"
    }

    public static func restoreUndoDescription(offer: String?, action: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let isRestore = action == "restore"
        if offer == "offers" {
            return l10n.t(isRestore ? OrbitL10n.Settings.servicesRestoreUndoOffers : OrbitL10n.Settings.servicesUndoUndoOffers)
        }
        if offer == "withholds" {
            return l10n.t(isRestore ? OrbitL10n.Settings.servicesRestoreUndoWithholds : OrbitL10n.Settings.servicesUndoUndoWithholds)
        }
        return l10n.t(isRestore ? OrbitL10n.Settings.servicesRestoreOffline : OrbitL10n.Settings.servicesUndoOffline)
    }

    public static func isValidVariableName(_ raw: String) -> Bool {
        guard !raw.isEmpty, raw.count <= 64, let first = raw.first else { return false }
        guard first.isASCII && (first.isLetter || first == "_") else { return false }
        return raw.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }
    }

    public static func isValidSecretName(_ raw: String) -> Bool {
        guard !raw.isEmpty, raw.count <= 64, let first = raw.first else { return false }
        guard first.isASCII && first >= "A" && first <= "Z" else { return false }
        return raw.allSatisfy { $0.isASCII && (($0 >= "A" && $0 <= "Z") || $0.isNumber || $0 == "_") }
    }
}
