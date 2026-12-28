import Foundation
import CFNetwork
import SystemConfiguration
import OrbitKit

/// Manages this Mac's background Orbit connection — the native-only half. Reads ~/.orbit/config.json
/// and runner.log, drives `launchctl` via `Process`, and connects this Mac in one click (using this
/// Mac's default name, automatically suffixing on any name conflict so existing machines are never
/// silently replaced, writing `0600` config with `autoInstallEngines: true`, then downloading and
/// starting the LaunchAgent). All parsing and path logic lives in OrbitKit and is unit-tested; this
/// is the macOS IO/Process glue.
@MainActor
@Observable
final class RunnerControl {
    private(set) var config: RunnerConfig?
    /// Whether the LaunchAgent plist is on disk. Distinct from `status.running`: an installed but
    /// stopped service still counts as installed (so the UI shows Start, not "Install service").
    /// Stored and refreshed off-main so SwiftUI `body` passes never hit `FileManager.fileExists`.
    private(set) var serviceInstalled: Bool
    private(set) var status: ServiceStatus = .notLoaded
    private(set) var serverRunner: Runner?
    /// True when the local config belongs to this server, yet the server returned 404 for its id.
    private(set) var serverRunnerMissing = false
    private(set) var logLines: [String] = []

    var enrolling = false
    /// Human-readable progress while connecting or starting, shown in both the menu bar and window.
    private(set) var enrollStage: String?
    private(set) var unregistering = false
    var message: String?
    /// An install (download → verify → unpack → LaunchAgent) is under way.
    private(set) var installing = false
    /// Why the last install put nothing in place, said for the window's Try Again row.
    private(set) var installError: String?
    /// Active proxy configuration read from the installed LaunchAgent plist (or pending before install).
    private(set) var proxyConfig: RunnerProxyConfig = .disabled
    /// Applying proxy changes to the LaunchAgent plist and reloading if running.
    private(set) var savingProxy = false
    /// Rotating the runner token and updating ~/.orbit/config.json.
    private(set) var rotatingToken = false
    /// Validation or file error from the last proxy edit.
    private(set) var proxyError: String?

    /// Fired after connect, install, or disconnect so the main app's machine list stays fresh.
    var onRunnerChanged: (() -> Void)?
    /// The reader's language, which the app sets: what this says of its own work is written as it happens.
    @ObservationIgnored var l10n: @MainActor () -> OrbitL10n = { OrbitL10n(.en) }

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
        self.defaultRunnerName = LocalRunnerName.defaultName(localizedHostName: Self.localComputerName())
        let rawHost = Self.localHostName()
        self.hostName = rawHost.isEmpty ? self.defaultRunnerName : rawHost
        self.processorCount = max(1, ProcessInfo.processInfo.processorCount)
        // Read the local config up front (a tiny file read) so `hasLocalRunner` is correct on the
        // first render — the tray shows this Mac's name immediately and the window doesn't flash
        // its connect screen before the async `refresh()` lands.
        let initialConfig = RunnerEnvironment.readConfig(at: paths)
        self.config = initialConfig
        let installedPlist = try? String(contentsOf: paths.plistFile, encoding: .utf8)
        self.serviceInstalled = installedPlist != nil || FileManager.default.fileExists(atPath: paths.plistFile.path)
        self.proxyConfig = LaunchdPlist.readProxy(
            from: installedPlist,
            serverURL: initialConfig?.serverUrl ?? baseURL.absoluteString
        )
    }

    /// Reads the user-visible Computer Name from SystemConfiguration without instantiating
    /// `NSHost.currentHost` (which can trigger blocking reverse DNS / mDNS lookups on launch).
    private static func localComputerName() -> String? {
        SCDynamicStoreCopyComputerName(nil, nil) as String?
    }

    /// Reads the kernel's BSD hostname via `gethostname(2)` without DNS or mDNS.
    /// Avoids Foundation's `NSHost`-backed hostname lookup, which invokes
    /// `-[NSHost blockingResolveUntil:]` and can stall the main thread for ~38s on startup.
    private static func localHostName() -> String {
        var buffer = [CChar](repeating: 0, count: 256)
        guard gethostname(&buffer, buffer.count - 1) == 0 else { return "" }
        buffer[buffer.count - 1] = 0
        let bytes = buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }
        return String(decoding: bytes, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var hasLocalRunner: Bool { config != nil }
    var serverURLString: String { baseURL.absoluteString }
    var isStarting: Bool { enrolling || installing }
    var isBusy: Bool { enrolling || installing || unregistering || savingProxy || rotatingToken }

    /// The Orbit server host name for display beside the "Bypass proxy for Orbit server" toggle.
    var orbitServerHost: String? {
        RunnerProxyConfig.serverHost(from: config?.serverUrl ?? baseURL.absoluteString)
    }

    /// Whether `runnerID` is the server record for this Mac's local runner on the current server.
    func matchesLocalRunner(_ runnerID: String) -> Bool {
        guard let cfg = config, matchesCurrentServer else { return false }
        return PublicID.storageKey(cfg.runnerId) == PublicID.storageKey(runnerID)
    }

    /// The server runner record belonging to this Mac on the current server, if loaded.
    func localRunner(in runners: [Runner]) -> Runner? {
        runners.first { matchesLocalRunner($0.id) }
    }

    /// User-visible name for this Mac, preferring the live server display name over the cached
    /// `~/.orbit/config.json` name (which can lag after a rename via `RunnerNamePage`).
    func resolvedDisplayName(in runners: [Runner]) -> String {
        if let runner = localRunner(in: runners) ?? (matchesCurrentServer ? serverRunner : nil) {
            return RunnerPageFormat.displayName(runner)
        }
        if let name = config?.name.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            return name
        }
        return defaultRunnerName
    }

    /// Keep `~/.orbit/config.json`'s `name` aligned after the machine is renamed on the server.
    func syncLocalConfigName(_ newName: String) {
        let trimmed = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let cfg = config, matchesCurrentServer, cfg.name != trimmed else { return }
        let updated = cfg.updating(name: trimmed)
        config = updated
        let targetPaths = paths
        Task.detached(priority: .utility) {
            try? RunnerEnvironment.writePrivateConfig(updated, to: targetPaths)
        }
    }

    /// Reads the Mac's currently enabled manual system proxy (HTTP, HTTPS, or SOCKS5) if any.
    func detectSystemProxy() -> RunnerProxyConfig? {
        guard let raw = CFNetworkCopySystemProxySettings()?.takeRetainedValue() as? [String: Any] else {
            return nil
        }
        return RunnerProxyConfig.fromSystemProxySettings(raw)
    }

    func clearProxyError() {
        proxyError = nil
    }

    /// Whether the local `config.json` points at the Orbit server this app is currently signed into.
    var matchesCurrentServer: Bool {
        guard let config else { return true }
        return LocalRunnerServerMatch.matches(configServerURL: config.serverUrl, appBaseURL: baseURL)
    }

    private struct LocalSnapshot: Sendable {
        let config: RunnerConfig?
        let serviceInstalled: Bool
        let logLines: [String]?
        let proxyConfig: RunnerProxyConfig?
        let status: ServiceStatus
    }

    nonisolated private static func readLocalSnapshot(
        paths: RunnerPaths,
        baseURLString: String,
        includeLogsAndProxy: Bool
    ) async -> LocalSnapshot {
        await Task.detached(priority: .userInitiated) {
            let cfg = RunnerEnvironment.readConfig(at: paths)
            let installed = FileManager.default.fileExists(atPath: paths.plistFile.path)
            let logs: [String]?
            let proxy: RunnerProxyConfig?
            if includeLogsAndProxy {
                logs = RunnerEnvironment.readLogTail(at: paths, lines: 200)
                if installed, let plist = try? String(contentsOf: paths.plistFile, encoding: .utf8) {
                    proxy = LaunchdPlist.readProxy(from: plist, serverURL: cfg?.serverUrl ?? baseURLString)
                } else {
                    proxy = nil
                }
            } else {
                logs = nil
                proxy = nil
            }
            let result = runLaunchctl(Launchctl.list())
            let status = Launchctl.parseList(result.output)
            return LocalSnapshot(
                config: cfg,
                serviceInstalled: installed,
                logLines: logs,
                proxyConfig: proxy,
                status: status
            )
        }.value
    }

    nonisolated private static func checkServiceInstalled(at paths: RunnerPaths) async -> Bool {
        await Task.detached(priority: .userInitiated) {
            FileManager.default.fileExists(atPath: paths.plistFile.path)
        }.value
    }

    /// Where launchd has the agent on disk: its plist says (`LaunchdPlist.domain`).
    nonisolated private static func readDomain(paths: RunnerPaths, uid: Int) async -> String {
        await Task.detached(priority: .userInitiated) {
            LaunchdPlist.domain(installed: try? String(contentsOf: paths.plistFile, encoding: .utf8), uid: uid)
        }.value
    }

    private func applyLocalSnapshot(_ snapshot: LocalSnapshot) {
        if config != snapshot.config { config = snapshot.config }
        if serviceInstalled != snapshot.serviceInstalled { serviceInstalled = snapshot.serviceInstalled }
        if let logs = snapshot.logLines, logLines != logs { logLines = logs }
        if let proxy = snapshot.proxyConfig, proxyConfig != proxy { proxyConfig = proxy }
        if status != snapshot.status { status = snapshot.status }
    }

    /// Lightweight refresh for the menu-bar popover: reads local config, plist presence, and
    /// launchd state entirely off the main actor without touching `runner.log`, parsing the plist,
    /// or fetching the server record.
    func refreshTrayStatus() async {
        let snapshot = await Self.readLocalSnapshot(
            paths: paths,
            baseURLString: baseURL.absoluteString,
            includeLogsAndProxy: false
        )
        applyLocalSnapshot(snapshot)
    }

    /// Re-read config + log tail + plist proxy, query the service state, and (if connected to this
    /// server) the server record. All disk I/O and `launchctl` run off the main actor.
    func refresh() async {
        let snapshot = await Self.readLocalSnapshot(
            paths: paths,
            baseURLString: baseURL.absoluteString,
            includeLogsAndProxy: true
        )
        applyLocalSnapshot(snapshot)
        if let cfg = config, matchesCurrentServer {
            do {
                let runner = try await api.runner(cfg.runnerId)
                if serverRunner != runner { serverRunner = runner }
                if serverRunnerMissing { serverRunnerMissing = false }
                syncLocalConfigName(RunnerPageFormat.displayName(runner))
            } catch APIError.http(404, _) {
                if serverRunner != nil { serverRunner = nil }
                if !serverRunnerMissing { serverRunnerMissing = true }
            } catch {
                if serverRunner != nil { serverRunner = nil }
                if serverRunnerMissing { serverRunnerMissing = false }
            }
        } else {
            if serverRunner != nil { serverRunner = nil }
            if serverRunnerMissing { serverRunnerMissing = false }
        }
    }

    /// One-click connect / start: if this Mac isn't connected yet, connect with its default name
    /// (automatically adding a numeric suffix if that name is already taken on the account); if the
    /// background service isn't installed yet, download + install it; otherwise enable and bootstrap
    /// the LaunchAgent.
    func start() async {
        if !hasLocalRunner {
            await enroll(name: defaultRunnerName)
            return
        }
        let installed = await Self.checkServiceInstalled(at: paths)
        if serviceInstalled != installed { serviceInstalled = installed }
        if !installed {
            await installService()
            return
        }
        let targetDomain = await Self.readDomain(paths: paths, uid: uid)
        _ = await Self.launchctl(Launchctl.enable(domain: targetDomain))
        _ = await Self.launchctl(Launchctl.bootstrap(domain: targetDomain, plistPath: paths.plistFile.path))
        await refresh()
    }

    // bootout and kickstart wait for the service to leave, and with work in flight it first finishes
    // what it can: up to a minute (`LaunchdPlist.exitTimeOut`).
    func stop() async {
        message = l10n().t(OrbitL10n.Projects.runnerLocalStopping)
        let targetDomain = await Self.readDomain(paths: paths, uid: uid)
        _ = await Self.launchctl(Launchctl.bootout(domain: targetDomain, plistPath: paths.plistFile.path))
        message = nil
        await refresh()
    }

    func restart() async {
        message = l10n().t(OrbitL10n.Projects.runnerLocalRestarting)
        let targetDomain = await Self.readDomain(paths: paths, uid: uid)
        _ = await Self.launchctl(Launchctl.kickstartRestart(domain: targetDomain))
        message = nil
        await refresh()
    }

    /// Disconnect this Mac: stop and delete the LaunchAgent, best-effort remove the server record
    /// (when pointing at this server), and remove `~/.orbit/config.json`.
    func unregister() async {
        guard let cfg = config, !unregistering else { return }
        unregistering = true
        message = l10n().t(OrbitL10n.Projects.runnerLocalDisconnecting)
        defer { unregistering = false }

        let targetDomain = await Self.readDomain(paths: paths, uid: uid)
        _ = await Self.launchctl(Launchctl.bootoutService(domain: targetDomain))
        _ = await Self.launchctl(Launchctl.bootout(domain: targetDomain, plistPath: paths.plistFile.path))
        try? FileManager.default.removeItem(at: paths.plistFile)
        if matchesCurrentServer {
            try? await api.deleteRunner(cfg.runnerId)
        }
        try? FileManager.default.removeItem(at: paths.configFile)

        config = nil
        serviceInstalled = false
        serverRunner = nil
        serverRunnerMissing = false
        status = .notLoaded
        logLines = []
        proxyConfig = .disabled
        proxyError = nil
        installError = nil
        message = nil
        onRunnerChanged?()
    }

    enum LocalTokenRotationOutcome {
        case updatedAndRestarted
        case updatedNotRunning
        case writeFailed(token: String, reason: String)
        case failed(String)
    }

    /// Rotate this Mac's runner token on the server, persist the new token to `~/.orbit/config.json`,
    /// and restart `com.orbit.runner` if loaded so the local runner stays online.
    func rotateLocalToken(using runners: RunnersModel, runnerID: String) async -> LocalTokenRotationOutcome {
        guard let cfg = config, matchesLocalRunner(runnerID) else {
            return .failed(l10n().t(OrbitL10n.Projects.runnerLocalNotThisServer))
        }
        guard !isBusy else {
            return .failed(l10n().t(OrbitL10n.Projects.runnerLocalActionBusy))
        }
        rotatingToken = true
        defer { rotatingToken = false }

        do {
            try RunnerEnvironment.checkConfigStorageWritable(at: paths)
        } catch {
            return .failed(l10n().t(OrbitL10n.Projects.runnerLocalConfigUnwritable, ["reason": .text(error.localizedDescription)]))
        }

        switch await runners.rotateToken(runnerID) {
        case .failure(let failure):
            return .failed(failure.reason)
        case .success(let token):
            let updated = cfg.updating(runnerToken: token)
            do {
                try RunnerEnvironment.writePrivateConfig(updated, to: paths)
                config = updated
            } catch {
                return .writeFailed(token: token, reason: error.localizedDescription)
            }
            let installed = await Self.checkServiceInstalled(at: paths)
            if serviceInstalled != installed { serviceInstalled = installed }
            if installed && status.loaded {
                let targetDomain = await Self.readDomain(paths: paths, uid: uid)
                _ = await Self.launchctl(Launchctl.kickstartRestart(domain: targetDomain))
                await refresh()
                return .updatedAndRestarted
            }
            await refresh()
            return .updatedNotRunning
        }
    }

    /// Persist proxy settings to the LaunchAgent plist (non-destructively) and reload launchd if
    /// the service is currently loaded (`launchctl kickstart -k` does not re-read plist env vars).
    @discardableResult
    func saveProxy(_ proxy: RunnerProxyConfig) async -> Bool {
        guard !isBusy else { return false }
        if let validation = proxy.validationError(l10n: l10n()) {
            proxyError = validation
            return false
        }

        savingProxy = true
        proxyError = nil
        message = nil
        defer { savingProxy = false }

        let serverURL = config?.serverUrl ?? baseURL.absoluteString
        let installed = await Self.checkServiceInstalled(at: paths)
        if serviceInstalled != installed { serviceInstalled = installed }
        guard installed else {
            proxyConfig = proxy
            message = proxy.isEnabled
                ? l10n().t(OrbitL10n.Projects.runnerLocalProxySavedWhenStarts)
                : l10n().t(OrbitL10n.Projects.runnerLocalProxyDisabled)
            return true
        }

        do {
            let installed = try String(contentsOf: paths.plistFile, encoding: .utf8)
            guard let updated = LaunchdPlist.updatingProxy(in: installed, proxy: proxy, serverURL: serverURL) else {
                proxyError = l10n().t(OrbitL10n.Projects.runnerLocalPlistUnreadable)
                return false
            }
            try Data(updated.utf8).write(to: paths.plistFile, options: .atomic)
        } catch {
            proxyError = l10n().t(OrbitL10n.Projects.runnerLocalProxySaveFailed, ["reason": .text(error.localizedDescription)])
            return false
        }

        proxyConfig = proxy
        let currentStatus = Launchctl.parseList(await Self.launchctl(Launchctl.list()).output)
        guard currentStatus.loaded else {
            status = currentStatus
            message = proxy.isEnabled
                ? l10n().t(OrbitL10n.Projects.runnerLocalProxySavedNextStart)
                : l10n().t(OrbitL10n.Projects.runnerLocalProxyCleared)
            return true
        }

        message = l10n().t(OrbitL10n.Projects.runnerLocalProxyApplyingWait)
        let targetDomain = await Self.readDomain(paths: paths, uid: uid)
        let bootedByLabel = await Self.launchctl(Launchctl.bootoutService(domain: targetDomain)).status == 0
        let bootedByPath = bootedByLabel
            ? false
            : await Self.launchctl(Launchctl.bootout(domain: targetDomain, plistPath: paths.plistFile.path)).status == 0
        _ = await Self.launchctl(Launchctl.enable(domain: targetDomain))

        let maxAttempts = (bootedByLabel || bootedByPath) ? 65 : 3
        var lastBootstrap: (status: Int32, output: String) = (Int32(-1), "")
        for attempt in 0..<maxAttempts {
            lastBootstrap = await Self.launchctl(Launchctl.bootstrap(domain: targetDomain, plistPath: paths.plistFile.path))
            if lastBootstrap.status == 0 { break }
            if attempt + 1 < maxAttempts {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
        await refresh()
        if status.running {
            message = proxy.isEnabled ? l10n().t(OrbitL10n.Projects.runnerLocalProxyApplied) : l10n().t(OrbitL10n.Projects.runnerLocalProxyClearedRestarted)
            await refreshUntilOnline()
            onRunnerChanged?()
            return true
        } else {
            let detail = lastBootstrap.output.trimmingCharacters(in: .whitespacesAndNewlines)
            proxyError = detail.isEmpty
                ? l10n().t(OrbitL10n.Projects.runnerLocalProxyNotRestarted)
                : l10n().t(OrbitL10n.Projects.runnerLocalProxyLaunchctlFailed, ["detail": .text(detail)])
            message = nil
            return false
        }
    }

    /// Install + start the background service entirely from the app — no Terminal. Downloads the
    /// binary from this server's /dl (`APIClient.downloadRunner`: version.json, then this Mac's
    /// `orbit-darwin-<arch>.gz`, checked against the manifest's sha256), unpacks it to the
    /// user-writable `~/.orbit/bin/orbit` that updates itself afterwards, writes the LaunchAgent
    /// plist, then enables + bootstraps it (RunAtLoad starts it). A failed download or check
    /// installs nothing and leaves `installError`, which the window shows beside Try Again.
    func installService(proxy: RunnerProxyConfig? = nil) async {
        guard !installing else { return }
        installing = true
        installError = nil
        message = nil
        enrollStage = l10n().t(OrbitL10n.Projects.runnerLocalSettingUp)
        defer {
            installing = false
            if !enrolling { enrollStage = nil }
        }
        let existingPlist = try? String(contentsOf: paths.plistFile, encoding: .utf8)
        let staleDomain = LaunchdPlist.domain(installed: existingPlist, uid: uid)
        let serverURL = config?.serverUrl ?? baseURL.absoluteString
        let effectiveProxy: RunnerProxyConfig
        if let proxy {
            effectiveProxy = proxy
        } else if let existingPlist {
            effectiveProxy = LaunchdPlist.readProxy(from: existingPlist, serverURL: serverURL)
        } else {
            effectiveProxy = proxyConfig
        }
        do {
            let machine = Self.machineArchitecture()
            guard let platformKey = RunnerDownload.platformKey(machine: machine) else {
                throw RunnerDownloadError.unsupportedMachine(machine)
            }
            let gzip = try await api.downloadRunner(platformKey: platformKey)
            let binFile = paths.binFile
            try await Task.detached { try RunnerDownload.unpack(gzip, to: binFile) }.value

            enrollStage = l10n().t(OrbitL10n.Projects.runnerLocalStartingService)
            let path = LoginPath.assemble(loginPath: await Self.loginShellPath(), home: NSHomeDirectory())
            let plist = LaunchdPlist.make(label: RunnerPaths.launchdLabel, programPath: paths.binFile.path,
                                          orbitHome: paths.home.path, home: NSHomeDirectory(),
                                          path: path, logPath: paths.logFile.path,
                                          proxyEnv: effectiveProxy.serviceEnvironment(serverURL: serverURL))
            try FileManager.default.createDirectory(at: paths.plistFile.deletingLastPathComponent(),
                                                    withIntermediateDirectories: true)
            try Data(plist.utf8).write(to: paths.plistFile, options: .atomic)
            if !serviceInstalled { serviceInstalled = true }
            proxyConfig = effectiveProxy
        } catch let error as RunnerDownloadError {
            installError = error.description(l10n())
            return
        } catch {
            installError = l10n().t(OrbitL10n.Projects.runnerLocalSetupFailed, ["reason": .text(error.localizedDescription)])
            return
        }
        // bootout any stale instance first so a reinstall replaces it cleanly; enable clears any
        // prior disabled state, and bootstrap retries briefly while an old instance finishes draining.
        let bootedByLabel = await Self.launchctl(Launchctl.bootoutService(domain: staleDomain)).status == 0
        let bootedByPath = bootedByLabel
            ? false
            : await Self.launchctl(Launchctl.bootout(domain: staleDomain, plistPath: paths.plistFile.path)).status == 0
        let targetDomain = await Self.readDomain(paths: paths, uid: uid)
        _ = await Self.launchctl(Launchctl.enable(domain: targetDomain))

        let maxAttempts = (bootedByLabel || bootedByPath) ? 30 : 3
        var lastBootstrap: (status: Int32, output: String) = (Int32(-1), "")
        for attempt in 0..<maxAttempts {
            lastBootstrap = await Self.launchctl(Launchctl.bootstrap(domain: targetDomain, plistPath: paths.plistFile.path))
            if lastBootstrap.status == 0 { break }
            if attempt + 1 < maxAttempts {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
        await refresh()
        if status.running {
            message = l10n().t(OrbitL10n.Projects.runnerLocalConnectedRunning)
        } else {
            let detail = lastBootstrap.output.trimmingCharacters(in: .whitespacesAndNewlines)
            message = detail.isEmpty ? l10n().t(OrbitL10n.Projects.runnerLocalServiceInstalled) : l10n().t(OrbitL10n.Projects.runnerLocalServiceInstalledDetail, ["detail": .text(detail)])
        }
        enrollStage = l10n().t(OrbitL10n.Projects.runnerLocalWaitingConnection)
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
        let paths = self.paths
        let installed = await Task.detached(priority: .utility) {
            try? String(contentsOf: paths.plistFile, encoding: .utf8)
        }.value   // nil: no service
        guard let plist = LaunchdPlist.migrated(from: installed) else {
            await refreshTrayStatus()
            return
        }
        let list = await Self.launchctl(Launchctl.list())
        let service = Launchctl.parseList(list.output)
        guard service.loaded else {
            try? Data(plist.utf8).write(to: paths.plistFile)
            await refreshTrayStatus()
            return
        }
        let plistPath = paths.plistFile.path
        let targetDomain = LaunchdPlist.domain(installed: installed, uid: uid)
        let bootedOut = await Self.drainAndBootOut(domain: targetDomain, plistPath: plistPath, pid: service.pid)
        try? Data(plist.utf8).write(to: paths.plistFile)
        // Nothing to boot out: the owner stopped the runner while it drained, and it stays stopped.
        guard bootedOut else {
            await refreshTrayStatus()
            return
        }
        // bootout can return while the runner is still draining, and bootstrap fails until it has
        // exited, so keep trying a little longer.
        for _ in 0..<30 {
            if await Self.launchctl(Launchctl.bootstrap(domain: targetDomain, plistPath: plistPath)).status == 0 { break }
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

    /// One-click connect: verify `~/.orbit` is writable, pick an unused name (automatically adding
    /// a numeric suffix on conflict without interrupting the user or replacing another machine),
    /// self-approve as the signed-in user, poll immediately for the credential, write `0600` config
    /// with `autoInstallEngines: true`, then download and start the background service.
    func enroll(name: String, proxy: RunnerProxyConfig? = nil) async {
        guard !enrolling, !installing else { return }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            message = l10n().t(OrbitL10n.Projects.runnerLocalNameEmpty)
            return
        }
        if let proxy {
            if !proxy.isEnabled {
                proxyError = l10n().t(OrbitL10n.Projects.runnerLocalEnterProxy)
                return
            }
            if let validation = proxy.validationError(l10n: l10n()) {
                proxyError = validation
                return
            }
        }

        enrolling = true
        message = nil
        proxyError = nil
        installError = nil
        enrollStage = l10n().t(OrbitL10n.Projects.runnerLocalCheckingStorage)
        defer {
            enrolling = false
            enrollStage = nil
        }

        do {
            try RunnerEnvironment.checkConfigStorageWritable(at: paths)
            enrollStage = l10n().t(OrbitL10n.Projects.runnerLocalConnectingMac)
            var knownNames = (try? await api.runners().map(\.name)) ?? []

            for _ in 0..<5 {
                let candidate = LocalRunnerName.nextAvailable(base: trimmed, existingNames: knownNames)
                let start = try await api.deviceStart(
                    DeviceStartRequest(name: candidate, hostname: hostName,
                                       maxConcurrent: processorCount, version: "macos-client"))

                // Double-check against the server in case another machine registered concurrently.
                let info = try await api.deviceEnrollment(userCode: start.userCode)
                if info.nameConflict == true {
                    try? await api.denyDevice(userCode: start.userCode)
                    knownNames.append(candidate)
                    continue
                }

                try await approveAndFinish(
                    userCode: start.userCode,
                    deviceCode: start.deviceCode,
                    interval: start.interval,
                    expiresIn: start.expiresIn,
                    requestedName: candidate,
                    proxy: proxy
                )
                return
            }

            message = l10n().t(OrbitL10n.Projects.runnerLocalNoUnusedName)
        } catch {
            message = l10n().t(OrbitL10n.Projects.runnerLocalConnectFailed, ["reason": .text(APIClient.failureReason(error))])
        }
    }

    private func approveAndFinish(userCode: String, deviceCode: String, interval: Int,
                                  expiresIn: Int, requestedName: String,
                                  proxy: RunnerProxyConfig?) async throws {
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
                await installService(proxy: proxy)   // download + verify the binary, write + load the LaunchAgent
                return
            case .denied:
                message = l10n().t(OrbitL10n.Projects.runnerLocalConnectDenied)
                return
            case .expired:
                message = l10n().t(OrbitL10n.Projects.runnerLocalConnectExpired)
                return
            case .pending, .none:
                continue
            }
        }
        message = l10n().t(OrbitL10n.Projects.runnerLocalConnectTimedOut)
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
        await Task.detached { runLaunchctl(args) }.value
    }

    nonisolated private static func runLaunchctl(_ args: [String]) -> (status: Int32, output: String) {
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
    }
}
