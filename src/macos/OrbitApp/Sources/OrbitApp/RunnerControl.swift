import Foundation
import OrbitKit

/// Manages the local runner this Mac may host — the native-only half. Reads ~/.orbit/config.json
/// and runner.log, drives `launchctl` via `Process`, and can enroll + start this Mac in one click
/// (using the Mac's default name, checking for account name conflicts first, writing `0600` config
/// with `autoInstallEngines: true`, then downloading and starting the LaunchAgent). All parsing and
/// path logic lives in OrbitKit and is unit-tested; this is the macOS IO/Process glue.
@MainActor
@Observable
final class RunnerControl {
    /// A pending enrollment whose requested name already exists on the signed-in account.
    /// Kept open so the owner can either confirm re-registration or switch to a safe name.
    struct NameConflict: Equatable {
        let requestedName: String
        let suggestedName: String
        let deviceInfo: DeviceInfo
        let userCode: String
        let deviceCode: String
        let interval: Int
        let expiresIn: Int
    }

    private(set) var config: RunnerConfig?
    private(set) var status: ServiceStatus = .notLoaded
    private(set) var serverRunner: Runner?
    /// True when the local config belongs to this server, yet the server returned 404 for its id.
    private(set) var serverRunnerMissing = false
    private(set) var logLines: [String] = []

    var enrolling = false
    /// Human-readable progress while enrolling or installing, shown in both the menu bar and manager.
    private(set) var enrollStage: String?
    /// Non-nil when the chosen name is already on the account and awaits an explicit decision.
    private(set) var nameConflict: NameConflict?
    private(set) var unregistering = false
    var message: String?
    /// An install (download → verify → unpack → LaunchAgent) is under way.
    private(set) var installing = false
    /// Why the last install put nothing in place, said for the runner manager's Try Again row.
    private(set) var installError: String?

    /// Fired after enrollment, install, or unregister so the main app's runner list stays fresh.
    var onRunnerChanged: (() -> Void)?

    let defaultRunnerName: String
    let hostName: String
    let processorCount: Int

    private let paths: RunnerPaths
    private let uid: Int
    private let api: APIClient
    private let baseURL: URL

    init(baseURL: URL, tokenStore: TokenStore) {
        self.baseURL = baseURL
        self.api = APIClient(baseURL: baseURL, tokenStore: tokenStore)
        self.paths = RunnerEnvironment.paths(environment: ProcessInfo.processInfo.environment,
                                             userHome: NSHomeDirectory())
        self.uid = Int(getuid())
        self.defaultRunnerName = LocalRunnerName.defaultName(localizedHostName: Host.current().localizedName)
        let rawHost = ProcessInfo.processInfo.hostName.trimmingCharacters(in: .whitespacesAndNewlines)
        self.hostName = rawHost.isEmpty ? self.defaultRunnerName : rawHost
        self.processorCount = max(1, ProcessInfo.processInfo.processorCount)
        // Read the local config up front (a tiny file read) so `hasLocalRunner` is correct on the
        // first render — the tray shows the runner's name immediately and the manager doesn't flash
        // its setup screen before the async `refresh()` lands.
        self.config = RunnerEnvironment.readConfig(at: paths)
    }

    var hasLocalRunner: Bool { config != nil }
    var serverURLString: String { baseURL.absoluteString }
    var isStarting: Bool { enrolling || installing }

    /// Whether the local `config.json` points at the Orbit server this app is currently signed into.
    var matchesCurrentServer: Bool {
        guard let config else { return true }
        return LocalRunnerServerMatch.matches(configServerURL: config.serverUrl, appBaseURL: baseURL)
    }

    /// Whether the LaunchAgent plist is on disk. Distinct from `status.running`: an installed but
    /// stopped service still counts as installed (so the UI shows Start, not "Install service").
    var serviceInstalled: Bool { FileManager.default.fileExists(atPath: paths.plistFile.path) }

    /// Where launchd has the agent on disk: its plist says (`LaunchdPlist.domain`).
    private var domain: String {
        LaunchdPlist.domain(installed: try? String(contentsOf: paths.plistFile, encoding: .utf8), uid: uid)
    }

    /// Re-read config + log, query the service state, and (if enrolled for this server) the server record.
    func refresh() async {
        config = RunnerEnvironment.readConfig(at: paths)
        logLines = RunnerEnvironment.readLogTail(at: paths, lines: 200)
        let result = await Self.launchctl(Launchctl.list())
        status = Launchctl.parseList(result.output)
        if let cfg = config, matchesCurrentServer {
            do {
                serverRunner = try await api.runner(cfg.runnerId)
                serverRunnerMissing = false
            } catch APIError.http(404, _) {
                serverRunner = nil
                serverRunnerMissing = true
            } catch {
                serverRunner = nil
                serverRunnerMissing = false
            }
        } else {
            serverRunner = nil
            serverRunnerMissing = false
        }
    }

    /// One-click start: if this Mac isn't enrolled yet, enroll with the default name (pausing only
    /// on a name conflict); if the service isn't installed yet, download + install it; otherwise
    /// enable and bootstrap the LaunchAgent.
    func start() async {
        if !hasLocalRunner {
            await enroll(name: defaultRunnerName, allowReplace: false)
            return
        }
        if !serviceInstalled {
            await installService()
            return
        }
        _ = await Self.launchctl(Launchctl.enable(domain: domain))
        _ = await Self.launchctl(Launchctl.bootstrap(domain: domain, plistPath: paths.plistFile.path))
        await refresh()
    }

    // bootout and kickstart wait for the runner to leave, and with work in flight it first finishes
    // what it can: up to a minute (`LaunchdPlist.exitTimeOut`).
    func stop() async {
        message = "Stopping. A runner with work in flight can take up to a minute."
        _ = await Self.launchctl(Launchctl.bootout(domain: domain, plistPath: paths.plistFile.path))
        message = nil
        await refresh()
    }

    func restart() async {
        message = "Restarting. A runner with work in flight can take up to a minute."
        _ = await Self.launchctl(Launchctl.kickstartRestart(domain: domain))
        message = nil
        await refresh()
    }

    /// Remove this Mac's local runner: stop and delete the LaunchAgent, best-effort delete the
    /// server record (when pointing at this server), and remove `~/.orbit/config.json`.
    func unregister() async {
        guard let cfg = config, !unregistering else { return }
        unregistering = true
        message = "Unregistering runner…"
        defer { unregistering = false }

        let targetDomain = domain
        _ = await Self.launchctl(Launchctl.bootoutService(domain: targetDomain))
        _ = await Self.launchctl(Launchctl.bootout(domain: targetDomain, plistPath: paths.plistFile.path))
        try? FileManager.default.removeItem(at: paths.plistFile)
        if matchesCurrentServer {
            try? await api.deleteRunner(cfg.runnerId)
        }
        try? FileManager.default.removeItem(at: paths.configFile)

        config = nil
        serverRunner = nil
        serverRunnerMissing = false
        status = .notLoaded
        logLines = []
        installError = nil
        nameConflict = nil
        message = nil
        onRunnerChanged?()
    }

    /// Install + start the background runner service entirely from the app — no Terminal. Downloads
    /// the runner from this server's /dl (`APIClient.downloadRunner`: version.json, then this Mac's
    /// `orbit-darwin-<arch>.gz`, checked against the manifest's sha256), unpacks it to the
    /// user-writable `~/.orbit/bin/orbit` that the runner then updates itself, writes the LaunchAgent
    /// plist (the Swift port of `orbit register`'s `installLaunchd`), then enables + bootstraps it
    /// (RunAtLoad starts it). A failed download or check installs nothing and leaves `installError`,
    /// which the runner manager shows beside Try Again.
    func installService() async {
        guard !installing else { return }
        installing = true
        installError = nil
        message = nil
        enrollStage = "Downloading and verifying runner…"
        defer {
            installing = false
            if !enrolling { enrollStage = nil }
        }
        let staleDomain = domain   // the plist below replaces the record of where the old agent is
        do {
            let machine = Self.machineArchitecture()
            guard let platformKey = RunnerDownload.platformKey(machine: machine) else {
                throw RunnerDownloadError.unsupportedMachine(machine)
            }
            let gzip = try await api.downloadRunner(platformKey: platformKey)
            let binFile = paths.binFile
            try await Task.detached { try RunnerDownload.unpack(gzip, to: binFile) }.value

            enrollStage = "Installing background service…"
            let path = LoginPath.assemble(loginPath: await Self.loginShellPath(), home: NSHomeDirectory())
            let plist = LaunchdPlist.make(label: RunnerPaths.launchdLabel, programPath: paths.binFile.path,
                                          orbitHome: paths.home.path, home: NSHomeDirectory(),
                                          path: path, logPath: paths.logFile.path)
            try FileManager.default.createDirectory(at: paths.plistFile.deletingLastPathComponent(),
                                                    withIntermediateDirectories: true)
            try Data(plist.utf8).write(to: paths.plistFile)
        } catch let error as RunnerDownloadError {
            installError = error.errorDescription
            return
        } catch {
            installError = "Install failed — \(error.localizedDescription)"
            return
        }
        // bootout any stale instance first so a reinstall replaces it cleanly; enable clears any
        // prior disabled state, and bootstrap retries briefly while an old instance finishes draining.
        let bootedByLabel = await Self.launchctl(Launchctl.bootoutService(domain: staleDomain)).status == 0
        let bootedByPath = bootedByLabel
            ? false
            : await Self.launchctl(Launchctl.bootout(domain: staleDomain, plistPath: paths.plistFile.path)).status == 0
        _ = await Self.launchctl(Launchctl.enable(domain: domain))

        let maxAttempts = (bootedByLabel || bootedByPath) ? 30 : 3
        var lastBootstrap: (status: Int32, output: String) = (Int32(-1), "")
        for attempt in 0..<maxAttempts {
            lastBootstrap = await Self.launchctl(Launchctl.bootstrap(domain: domain, plistPath: paths.plistFile.path))
            if lastBootstrap.status == 0 { break }
            if attempt + 1 < maxAttempts {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
        await refresh()
        if status.running {
            message = "Runner service installed and started."
        } else {
            let detail = lastBootstrap.output.trimmingCharacters(in: .whitespacesAndNewlines)
            message = detail.isEmpty ? "Runner service installed." : "Service installed; launchctl: \(detail)"
        }
        enrollStage = "Waiting for runner heartbeat…"
        await refreshUntilOnline()
        onRunnerChanged?()
    }

    /// The server reads this machine online from its first heartbeat, a moment after the service
    /// starts, and nothing else refreshes this pane: look again until it has, but not for long.
    private func refreshUntilOnline() async {
        for _ in 0..<10 where status.running && serverRunner?.online != true {
            try? await Task.sleep(nanoseconds: 1_000_000_000)
            await refresh()
        }
    }

    /// Launch-time upkeep for a Mac an older app enrolled. That app either bundled the runner, so its
    /// LaunchAgent set ORBIT_NO_SELFUPDATE and the app put its own runner back whenever the versions
    /// differed, or wrote a plist with no ExitTimeOut, so launchd kills the runner 5 s into any stop.
    /// This rewrites the plist (`LaunchdPlist.migrated`) and reloads the service if it's loaded. The
    /// binary isn't replaced: the runner updates it at its next check. No-op when no service is
    /// installed, once rewritten, and for the CLI's plist. A stopped service picks the new plist up at
    /// its next start.
    ///
    /// The plist is written once the runner has drained, so an app that quits during the drain has
    /// changed nothing and the next launch starts over.
    func migrateLaunchAgent() async {
        let installed = try? String(contentsOf: paths.plistFile, encoding: .utf8)   // nil: no service
        guard let plist = LaunchdPlist.migrated(from: installed) else { return }
        let list = await Self.launchctl(Launchctl.list())
        let service = Launchctl.parseList(list.output)
        guard service.loaded else {
            try? Data(plist.utf8).write(to: paths.plistFile)
            return
        }
        let plistPath = paths.plistFile.path
        let domain = self.domain
        let bootedOut = await Self.drainAndBootOut(domain: domain, plistPath: plistPath, pid: service.pid)
        try? Data(plist.utf8).write(to: paths.plistFile)
        // Nothing to boot out: the owner stopped the runner while it drained, and it stays stopped.
        guard bootedOut else { return }
        // bootout can return while the runner is still draining, and bootstrap fails until it has
        // exited, so keep trying a little longer.
        for _ in 0..<30 {
            if await Self.launchctl(Launchctl.bootstrap(domain: domain, plistPath: plistPath)).status == 0 { break }
            try? await Task.sleep(nanoseconds: 1_000_000_000)
        }
        await refresh()
    }

    /// The reload is launchd's own stop, which the plist being replaced may limit to 5 s. A SIGTERM from
    /// here starts no clock, so the runner finishes what it can and leaves: within 3 minutes, for a runner
    /// from before Macs had a stop budget of their own. launchd then starts it again at once (KeepAlive),
    /// and that one heartbeats and is handed work within half a second (measured), so the bootout has to
    /// go the moment the first has left, before there is anything to cut off. Off the main actor, which
    /// is busy while the app launches. Returns whether there was a service to boot out.
    nonisolated private static func drainAndBootOut(domain: String, plistPath: String, pid: Int?) async -> Bool {
        await Task.detached {
            if let pid, await launchctl(Launchctl.terminate(domain: domain)).status == 0 {
                let giveUp = Date().addingTimeInterval(180)
                while kill(pid_t(pid), 0) == 0, Date() < giveUp {
                    try? await Task.sleep(nanoseconds: 50_000_000)
                }
            }
            return await launchctl(Launchctl.bootout(domain: domain, plistPath: plistPath)).status == 0
        }.value
    }

    /// One-app enrollment: verify `~/.orbit` is writable, open a device session, check for a name
    /// conflict (pausing for explicit confirmation unless `allowReplace` is true), self-approve as
    /// the signed-in user, poll immediately for the credential, write `0600` config with
    /// `autoInstallEngines: true`, then download, install, and start the LaunchAgent.
    func enroll(name: String, allowReplace: Bool = false) async {
        guard !enrolling, !installing else { return }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            message = "Runner name can't be empty."
            return
        }

        enrolling = true
        nameConflict = nil
        message = nil
        installError = nil
        enrollStage = "Checking local storage…"
        defer {
            enrolling = false
            enrollStage = nil
        }

        do {
            try RunnerEnvironment.checkConfigStorageWritable(at: paths)
            enrollStage = "Authorizing this Mac…"
            let start = try await api.deviceStart(
                DeviceStartRequest(name: trimmed, hostname: hostName,
                                   maxConcurrent: processorCount, version: "macos-client"))

            if !allowReplace {
                let info = try await api.deviceEnrollment(userCode: start.userCode)
                if info.nameConflict == true {
                    let existingNames = (try? await api.runners().map(\.name)) ?? [trimmed]
                    let suggested = LocalRunnerName.nextAvailable(base: trimmed, existingNames: existingNames)
                    nameConflict = NameConflict(
                        requestedName: trimmed,
                        suggestedName: suggested,
                        deviceInfo: info,
                        userCode: start.userCode,
                        deviceCode: start.deviceCode,
                        interval: start.interval,
                        expiresIn: start.expiresIn
                    )
                    return
                }
            }

            try await approveAndFinish(
                userCode: start.userCode,
                deviceCode: start.deviceCode,
                interval: start.interval,
                expiresIn: start.expiresIn,
                requestedName: trimmed
            )
        } catch {
            message = "Setup failed — \(APIClient.failureReason(error))"
        }
    }

    /// Confirm replacing the existing runner credential when `nameConflict` was surfaced.
    func confirmReRegister() async {
        guard let conflict = nameConflict, !enrolling, !installing else { return }
        nameConflict = nil
        enrolling = true
        message = nil
        installError = nil
        enrollStage = "Re-registering this Mac…"
        var retryFresh = false
        do {
            try await approveAndFinish(
                userCode: conflict.userCode,
                deviceCode: conflict.deviceCode,
                interval: conflict.interval,
                expiresIn: conflict.expiresIn,
                requestedName: conflict.requestedName
            )
        } catch APIError.http(404, _) {
            // The pending code expired while waiting for confirmation; start a fresh replace.
            retryFresh = true
        } catch {
            message = "Re-registration failed — \(APIClient.failureReason(error))"
        }
        enrolling = false
        enrollStage = nil
        if retryFresh {
            await enroll(name: conflict.requestedName, allowReplace: true)
        }
    }

    /// Resolve a name conflict by picking a different name (either the suggested suffix or custom).
    func enrollAfterConflict(name: String) async {
        await dismissPendingConflict()
        await enroll(name: name, allowReplace: false)
    }

    /// Abandon a pending name-conflict prompt and deny its open device code on the server.
    func cancelNameConflict() async {
        await dismissPendingConflict()
    }

    private func dismissPendingConflict() async {
        guard let pending = nameConflict else { return }
        nameConflict = nil
        try? await api.denyDevice(userCode: pending.userCode)
    }

    private func approveAndFinish(userCode: String, deviceCode: String, interval: Int,
                                  expiresIn: Int, requestedName: String) async throws {
        try await api.approveDevice(userCode: userCode)

        let step = max(1, interval)
        let rounds = max(1, expiresIn / step)
        for round in 0..<rounds {
            // First poll runs immediately since approveDevice just succeeded synchronously.
            if round > 0 {
                try await Task.sleep(nanoseconds: UInt64(step) * 1_000_000_000)
            }
            let poll = try await api.devicePoll(deviceCode: deviceCode)
            switch poll.deviceStatus {
            case .approved:
                guard let rid = poll.runnerId, let token = poll.runnerToken else { continue }
                let cfg = RunnerConfig(
                    serverUrl: baseURL.absoluteString,
                    runnerId: rid,
                    runnerToken: token,
                    name: poll.name ?? requestedName,
                    labels: nil,
                    maxConcurrent: processorCount,
                    workDir: nil,
                    autoInstallEngines: true
                )
                try RunnerEnvironment.writePrivateConfig(cfg, to: paths)
                config = cfg
                serverRunnerMissing = false
                await installService()   // download + verify the runner, write + load the LaunchAgent
                return
            case .denied:
                message = "Enrollment was denied."
                return
            case .expired:
                message = "Enrollment expired — try again."
                return
            case .pending, .none:
                continue
            }
        }
        message = "Enrollment timed out."
    }

    /// The user's login-shell PATH (`$SHELL -lc 'printf %s "$PATH"'`), so the launchd service can
    /// find `claude`/Homebrew tools the Finder-launched app's bare PATH lacks. Nil if it can't be
    /// read; `LoginPath.assemble` then falls back to a sane default.
    nonisolated private static func loginShellPath() async -> String? {
        await Task.detached {
            let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
            let process = Process()
            process.executableURL = URL(fileURLWithPath: shell)
            process.arguments = ["-lc", "printf %s \"$PATH\""]
            let pipe = Pipe()
            process.standardOutput = pipe
            process.standardError = Pipe()
            do { try process.run() } catch { return nil }
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            let s = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
            return (s?.isEmpty ?? true) ? nil : s
        }.value
    }

    /// This Mac's CPU as `uname -m` names it, asked of the hardware (`hw.optional.arm64`) rather
    /// than of this process, which under Rosetta says x86_64 on an Apple-silicon Mac.
    nonisolated private static func machineArchitecture() -> String {
        var arm64: Int32 = 0
        var size = MemoryLayout<Int32>.size
        guard sysctlbyname("hw.optional.arm64", &arm64, &size, nil, 0) == 0, arm64 == 1 else { return "x86_64" }
        return "arm64"
    }

    /// Run `/bin/launchctl` off the main actor; returns (exit code, combined output).
    nonisolated private static func launchctl(_ args: [String]) async -> (status: Int32, output: String) {
        await Task.detached {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
            process.arguments = args
            let pipe = Pipe()
            process.standardOutput = pipe
            process.standardError = pipe
            do { try process.run() } catch { return (Int32(-1), "") }
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            return (process.terminationStatus, String(data: data, encoding: .utf8) ?? "")
        }.value
    }
}
