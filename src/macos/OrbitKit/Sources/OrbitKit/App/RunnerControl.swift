import Foundation

// The "two-in-one" half: managing the local runner this Mac (optionally) hosts. The runner is
// already macOS-native (launchd `com.orbit.runner`, config at ~/.orbit/config.json, logs at
// $ORBIT_HOME/runner.log). Everything here is pure/IO-light and unit-tested; running launchctl
// via Process is the app's macOS glue.

/// Canonical on-disk locations for the local runner.
public struct RunnerPaths: Equatable, Sendable {
    /// $ORBIT_HOME, else ~/.orbit.
    public let home: URL
    /// ~/Library/LaunchAgents/com.orbit.runner.plist
    public let plistFile: URL

    public init(home: URL, plistFile: URL) {
        self.home = home
        self.plistFile = plistFile
    }

    public var configFile: URL { home.appendingPathComponent("config.json") }
    public var logFile: URL { home.appendingPathComponent("runner.log") }
    /// `<ORBIT_HOME>/bin/orbit` — where the app installs the runner it downloads from /dl, so the
    /// launchd service runs a stable, user-writable copy the runner can self-update.
    public var binFile: URL { home.appendingPathComponent("bin/orbit") }

    public static let launchdLabel = "com.orbit.runner"

    /// Resolve from `$ORBIT_HOME` (nil/empty → `<userHome>/.orbit`) and the user's home dir.
    public static func resolve(orbitHome: String?, userHome: String) -> RunnerPaths {
        let home: URL
        if let h = orbitHome, !h.isEmpty {
            home = URL(fileURLWithPath: h)
        } else {
            home = URL(fileURLWithPath: userHome).appendingPathComponent(".orbit")
        }
        let plist = URL(fileURLWithPath: userHome)
            .appendingPathComponent("Library/LaunchAgents/\(launchdLabel).plist")
        return RunnerPaths(home: home, plistFile: plist)
    }
}

/// The runner's `config.json` (written by `orbit register`).
public struct RunnerConfig: Codable, Equatable, Sendable {
    public let serverUrl: String
    public let runnerId: String
    public let runnerToken: String
    public let name: String
    public let labels: [String]?
    public let maxConcurrent: Int?
    public let workDir: String?
    /// Consent to install a missing coding CLI (and Orbit's managed ripgrep) on demand.
    /// `orbit register` turns this on by default; absent in older configs reads as false.
    public let autoInstallEngines: Bool?
    public init(serverUrl: String, runnerId: String, runnerToken: String, name: String,
                labels: [String]? = nil, maxConcurrent: Int? = nil, workDir: String? = nil,
                autoInstallEngines: Bool? = nil) {
        self.serverUrl = serverUrl
        self.runnerId = runnerId
        self.runnerToken = runnerToken
        self.name = name
        self.labels = labels
        self.maxConcurrent = maxConcurrent
        self.workDir = workDir
        self.autoInstallEngines = autoInstallEngines
    }

    public func updating(name: String? = nil, runnerToken: String? = nil) -> RunnerConfig {
        RunnerConfig(
            serverUrl: serverUrl,
            runnerId: runnerId,
            runnerToken: runnerToken ?? self.runnerToken,
            name: name ?? self.name,
            labels: labels,
            maxConcurrent: maxConcurrent,
            workDir: workDir,
            autoInstallEngines: autoInstallEngines
        )
    }
}

/// Reads and writes the local runner's config + logs. Cross-platform Foundation, so this is
/// testable off a temp directory (a missing config file simply reads as nil).
public enum RunnerEnvironment {
    public static func paths(environment: [String: String], userHome: String) -> RunnerPaths {
        RunnerPaths.resolve(orbitHome: environment["ORBIT_HOME"], userHome: userHome)
    }

    public static func readConfig(at paths: RunnerPaths) -> RunnerConfig? {
        guard let data = try? Data(contentsOf: paths.configFile) else { return nil }
        return try? JSONDecoder().decode(RunnerConfig.self, from: data)
    }

    /// Verify `~/.orbit` can be secured (`0700`) and written before asking the control plane to
    /// mint or rotate a one-time runner credential (mirrors `runner-go`'s `checkConfigStorage`).
    public static func checkConfigStorageWritable(at paths: RunnerPaths) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: paths.home, withIntermediateDirectories: true,
                               attributes: [.posixPermissions: 0o700])
        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: paths.home.path)
        let probe = paths.home.appendingPathComponent(".config-check-\(UUID().uuidString)")
        guard fm.createFile(atPath: probe.path, contents: Data(),
                            attributes: [.posixPermissions: 0o600]) else {
            throw CocoaError(.fileWriteNoPermission)
        }
        try? fm.removeItem(at: probe)
        if fm.fileExists(atPath: paths.configFile.path),
           !fm.isWritableFile(atPath: paths.configFile.path) {
            throw CocoaError(.fileWriteNoPermission)
        }
    }

    /// Write `config.json` with private permissions (`0700` dir, `0600` file) via atomic rename so
    /// the runner token is never world-readable or half-written (mirrors `runner-go`'s `saveConfig`).
    public static func writePrivateConfig(_ cfg: RunnerConfig, to paths: RunnerPaths) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: paths.home, withIntermediateDirectories: true,
                               attributes: [.posixPermissions: 0o700])
        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: paths.home.path)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(cfg)
        let staged = paths.home.appendingPathComponent(".config.json.tmp-\(UUID().uuidString)")
        defer { try? fm.removeItem(at: staged) }
        guard fm.createFile(atPath: staged.path, contents: data,
                            attributes: [.posixPermissions: 0o600]) else {
            throw CocoaError(.fileWriteNoPermission)
        }
        try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: staged.path)
        guard rename(staged.path, paths.configFile.path) == 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EACCES)
        }
    }

    /// Reads only the trailing slice of `runner.log` needed for the last `lines` lines.
    /// Launchd appends stdout/stderr to `runner.log` without rotation, so reading the entire file
    /// into memory scales with runner uptime and stalls the UI on long-lived machines.
    public static func readLogTail(at paths: RunnerPaths, lines: Int = 200, maxBytes: Int = 512 * 1024) -> [String] {
        guard lines > 0, maxBytes > 0,
              let handle = try? FileHandle(forReadingFrom: paths.logFile) else { return [] }
        defer { try? handle.close() }
        guard let fileSize = try? handle.seekToEnd(), fileSize > 0 else { return [] }

        let chunkSize: UInt64 = 64 * 1024
        let byteCap = UInt64(maxBytes)
        var offset = fileSize
        var totalRead: UInt64 = 0
        var chunks: [Data] = []
        var lineBreaks = 0
        var checkedTrailingBreak = false
        var prevByteWasLF = false

        while offset > 0 && totalRead < byteCap {
            let step = min(chunkSize, offset, byteCap - totalRead)
            offset -= step
            guard (try? handle.seek(toOffset: offset)) != nil,
                  let chunk = try? handle.read(upToCount: Int(step)),
                  !chunk.isEmpty else { break }

            chunks.append(chunk)
            totalRead += UInt64(chunk.count)

            var idx = chunk.count
            if !checkedTrailingBreak {
                checkedTrailingBreak = true
                if chunk[idx - 1] == 0x0A {
                    idx -= 1
                    prevByteWasLF = true
                } else if chunk[idx - 1] == 0x0D {
                    idx -= 1
                }
            }

            while idx > 0 {
                idx -= 1
                let b = chunk[idx]
                if b == 0x0A {
                    lineBreaks += 1
                    prevByteWasLF = true
                } else if b == 0x0D {
                    if !prevByteWasLF {
                        lineBreaks += 1
                    }
                    prevByteWasLF = false
                } else {
                    prevByteWasLF = false
                }
            }
            if lineBreaks >= lines {
                break
            }
        }

        guard !chunks.isEmpty else { return [] }
        var tail = Data()
        tail.reserveCapacity(Int(totalRead))
        for chunk in chunks.reversed() {
            tail.append(chunk)
        }

        var start = tail.startIndex
        if offset > 0 {
            while start < tail.endIndex && (tail[start] & 0xC0) == 0x80 {
                start = tail.index(after: start)
            }
        }
        let text = String(decoding: tail[start...], as: UTF8.self)
        return LogTail.lastLines(text, lines)
    }
}

/// Default runner naming and collision disambiguation for one-click macOS local-runner launch.
public enum LocalRunnerName {
    public static func defaultName(localizedHostName: String?) -> String {
        let trimmed = (localizedHostName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "My Mac" : trimmed
    }

    /// Pick the first unused name derived from `base` (`"My Mac"`, `"My Mac 2"`, `"My Mac 3"`, …).
    public static func nextAvailable(base: String, existingNames: [String]) -> String {
        let trimmed = base.trimmingCharacters(in: .whitespacesAndNewlines)
        let root = trimmed.isEmpty ? "My Mac" : trimmed
        let taken = Set(existingNames.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() })
        if !taken.contains(root.lowercased()) { return root }
        var n = 2
        while taken.contains("\(root) \(n)".lowercased()) {
            n += 1
        }
        return "\(root) \(n)"
    }
}

/// Checks whether a local `~/.orbit/config.json` points at the same Orbit server the app is signed into.
public enum LocalRunnerServerMatch {
    public static func matches(configServerURL: String, appBaseURL: URL) -> Bool {
        guard let cfgURL = URL(string: configServerURL.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            return false
        }
        return normalizedOriginAndPath(cfgURL) == normalizedOriginAndPath(appBaseURL)
    }

    private static func normalizedOriginAndPath(_ url: URL) -> String {
        let scheme = (url.scheme ?? "").lowercased()
        let host = (url.host ?? "").lowercased()
        let defaultPort = (scheme == "https" && url.port == 443) || (scheme == "http" && url.port == 80)
        let port = (url.port != nil && !defaultPort) ? ":\(url.port!)" : ""
        let path = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return "\(scheme)://\(host)\(port)/\(path)"
    }
}

public enum LogTail {
    public static func lastLines(_ text: String, _ n: Int) -> [String] {
        guard n > 0 else { return [] }
        let lines = text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).map(String.init)
        let trimmed = lines.last == "" ? Array(lines.dropLast()) : lines   // ignore trailing newline
        return Array(trimmed.suffix(n))
    }
}

/// Local launchd service state for the runner.
public struct ServiceStatus: Equatable, Sendable {
    public let loaded: Bool
    public let pid: Int?
    public let lastExitCode: Int?
    public init(loaded: Bool, pid: Int?, lastExitCode: Int?) {
        self.loaded = loaded
        self.pid = pid
        self.lastExitCode = lastExitCode
    }
    public var running: Bool { pid != nil }
    public static let notLoaded = ServiceStatus(loaded: false, pid: nil, lastExitCode: nil)
}

/// Compact, glanceable status text for the local runner. Shared by the menu-bar tray and the
/// runner manager so both phrase the same launchd states identically.
public enum LocalRunnerStatus {
    /// `installed` is whether the LaunchAgent plist exists on disk — distinct from whether it's
    /// currently loaded/running, so a stopped-but-installed service no longer reads as "not
    /// installed" (which it did before the app could install the service itself).
    public static func line(hasConfig: Bool, installed: Bool, status: ServiceStatus,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard hasConfig else { return l10n.t(OrbitL10n.Projects.runnerLocalNotSetUp) }
        if status.running { return l10n.t(OrbitL10n.Projects.runnerLocalRunningPid, ["pid": .text("\(status.pid ?? 0)")]) }
        if installed || status.loaded { return l10n.t(OrbitL10n.Common.menuBarStopped) }
        return l10n.t(OrbitL10n.Projects.runnerLocalServiceNotInstalled)
    }
}

/// `launchctl` output parsing + argument-vector builders. The argv builders capture the exact
/// commands `orbit register`/the app run, so they're verified without a launchd to run them.
public enum Launchctl {
    public static let label = RunnerPaths.launchdLabel

    /// Parse `launchctl list` output. Data lines are `PID<TAB>Status<TAB>Label`; PID is `-`
    /// when the job is loaded but not currently running. A missing label line → not loaded.
    public static func parseList(_ output: String, label: String = label) -> ServiceStatus {
        for line in output.split(omittingEmptySubsequences: true, whereSeparator: \.isNewline) {
            let cols = line.split(whereSeparator: { $0 == "\t" || $0 == " " })
                .map(String.init).filter { !$0.isEmpty }
            guard cols.count >= 3, cols.last == label else { continue }
            return ServiceStatus(loaded: true, pid: Int(cols[0]), lastExitCode: Int(cols[1]))
        }
        return .notLoaded
    }

    // Modern launchctl (macOS 11+). `domain` is where the agent is: `LaunchdPlist.domain`. launchd
    // refuses every one of these in the wrong domain.
    public static func bootstrap(domain: String, plistPath: String) -> [String] { ["bootstrap", domain, plistPath] }
    public static func bootout(domain: String, plistPath: String) -> [String] { ["bootout", domain, plistPath] }
    public static func bootoutService(domain: String) -> [String] { ["bootout", "\(domain)/\(label)"] }
    public static func enable(domain: String) -> [String] { ["enable", "\(domain)/\(label)"] }
    public static func kickstartRestart(domain: String) -> [String] { ["kickstart", "-k", "\(domain)/\(label)"] }
    public static func terminate(domain: String) -> [String] { ["kill", "SIGTERM", "\(domain)/\(label)"] }
    public static func list() -> [String] { ["list"] }
    public static func printService(domain: String) -> [String] { ["print", "\(domain)/\(label)"] }
}

/// Network proxy configuration baked into the macOS runner's LaunchAgent `EnvironmentVariables`.
/// Mirrors `runner-go/service.go`'s `proxyServiceEnv` so settings stay interchangeable with
/// `orbit register --proxy` and every coding CLI spawned by the runner inherits them.
public struct RunnerProxyConfig: Equatable, Sendable {
    /// Proxy URL (e.g. `http://127.0.0.1:7890` or `socks5://127.0.0.1:1080`). Empty disables proxy.
    public var url: String
    /// Optional extra comma-separated hosts, domains, or CIDRs that bypass the proxy.
    public var noProxy: String
    /// When true (default, matching `orbit register --proxy`), the Orbit server host is added to
    /// `no_proxy`/`NO_PROXY` so runner-to-server traffic stays direct.
    public var bypassOrbitServer: Bool

    public init(url: String = "", noProxy: String = "", bypassOrbitServer: Bool = true) {
        self.url = url
        self.noProxy = noProxy
        self.bypassOrbitServer = bypassOrbitServer
    }

    public static let disabled = RunnerProxyConfig(url: "", noProxy: "", bypassOrbitServer: true)

    /// Every proxy-related environment key Orbit writes or clears in the LaunchAgent plist.
    public static let envKeys: [String] = [
        "http_proxy", "https_proxy",
        "HTTP_PROXY", "HTTPS_PROXY",
        "all_proxy", "ALL_PROXY",
        "no_proxy", "NO_PROXY",
    ]

    private static let supportedSchemes: Set<String> = ["http", "https", "socks5", "socks5h"]
    private static let defaultLoopbackNoProxy = ["localhost", "127.0.0.1", "::1"]

    public var trimmedURL: String { url.trimmingCharacters(in: .whitespacesAndNewlines) }
    public var trimmedNoProxy: String { noProxy.trimmingCharacters(in: .whitespacesAndNewlines) }
    public var isEnabled: Bool { !trimmedURL.isEmpty }

    /// Returns a user-facing validation error, or nil when the configuration is valid.
    public func validationError(l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let raw = trimmedURL
        if raw.isEmpty { return nil }
        if raw.rangeOfCharacter(from: .whitespacesAndNewlines) != nil {
            return l10n.t(OrbitL10n.Projects.runnerLocalProxyNoSpaces)
        }
        guard let comps = URLComponents(string: raw),
              let scheme = comps.scheme?.lowercased(),
              Self.supportedSchemes.contains(scheme)
        else {
            return l10n.t(OrbitL10n.Projects.runnerLocalProxyScheme)
        }
        guard let host = comps.host, !host.isEmpty else {
            return l10n.t(OrbitL10n.Projects.runnerLocalProxyNeedsHost)
        }
        if noProxy.rangeOfCharacter(from: .newlines) != nil {
            return l10n.t(OrbitL10n.Projects.runnerLocalNoProxyLineBreaks)
        }
        return nil
    }

    /// Extracts the bare host from an Orbit server URL (mirrors `runner-go/service.go`'s `hostOnly`).
    public static func serverHost(from serverURL: String?) -> String? {
        guard let raw = serverURL?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return nil
        }
        if let host = URLComponents(string: raw)?.host, !host.isEmpty {
            return host
        }
        var s = raw
        if let schemeRange = s.range(of: "://") {
            s = String(s[schemeRange.upperBound...])
        }
        if let cut = s.firstIndex(where: { $0 == ":" || $0 == "/" }) {
            s = String(s[..<cut])
        }
        return s.isEmpty ? nil : s
    }

    /// Ordered environment variable pairs to bake into the LaunchAgent plist, or empty when disabled.
    public func serviceEnvironment(serverURL: String?) -> [(key: String, value: String)] {
        let proxy = trimmedURL
        guard !proxy.isEmpty else { return [] }

        var parts = Self.defaultLoopbackNoProxy
        if bypassOrbitServer, let host = Self.serverHost(from: serverURL) {
            parts.append(host)
        }
        for entry in noProxy.split(separator: ",") {
            let trimmed = entry.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { parts.append(trimmed) }
        }
        var seen = Set<String>()
        let deduped = parts.filter { seen.insert($0.lowercased()).inserted }
        let noProxyValue = deduped.joined(separator: ",")

        var vars: [(key: String, value: String)] = [
            ("http_proxy", proxy),
            ("https_proxy", proxy),
            ("HTTP_PROXY", proxy),
            ("HTTPS_PROXY", proxy),
        ]
        if let scheme = URLComponents(string: proxy)?.scheme?.lowercased(),
           scheme == "socks5" || scheme == "socks5h" {
            vars.append(("all_proxy", proxy))
            vars.append(("ALL_PROXY", proxy))
        }
        vars.append(("no_proxy", noProxyValue))
        vars.append(("NO_PROXY", noProxyValue))
        return vars
    }

    /// Summary display string with any embedded password masked.
    public var redactedDisplayURL: String {
        let raw = trimmedURL
        guard !raw.isEmpty, var comps = URLComponents(string: raw),
              let password = comps.password, !password.isEmpty
        else { return raw }
        comps.password = nil
        guard let withoutPass = comps.string else { return raw }
        if let user = comps.percentEncodedUser, !user.isEmpty,
           let range = withoutPass.range(of: "://\(user)@") {
            return withoutPass.replacingCharacters(in: range, with: "://\(user):••••@")
        }
        return withoutPass
    }

    /// Reads the proxy configuration back from a LaunchAgent's `EnvironmentVariables` dictionary.
    public static func fromEnvironment(_ env: [String: String], serverURL: String?) -> RunnerProxyConfig {
        let lookupKeys = ["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"]
        let proxy = lookupKeys
            .compactMap { env[$0]?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first(where: { !$0.isEmpty }) ?? ""
        guard !proxy.isEmpty else { return .disabled }

        let rawNoProxy = ["no_proxy", "NO_PROXY"]
            .compactMap { env[$0]?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first(where: { !$0.isEmpty }) ?? ""
        let entries = rawNoProxy
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }

        let host = serverHost(from: serverURL)?.lowercased()
        let entrySet = Set(entries.map { $0.lowercased() })
        let bypass: Bool
        if let host {
            bypass = entries.isEmpty || entrySet.contains(host)
        } else {
            bypass = true
        }

        var auto = Set(defaultLoopbackNoProxy.map { $0.lowercased() })
        if bypass, let host { auto.insert(host) }
        var seen = Set<String>()
        let extras = entries.filter { entry in
            let lower = entry.lowercased()
            guard !auto.contains(lower) else { return false }
            return seen.insert(lower).inserted
        }
        return RunnerProxyConfig(url: proxy, noProxy: extras.joined(separator: ", "), bypassOrbitServer: bypass)
    }

    /// Parses a macOS `CFNetworkCopySystemProxySettings()` dictionary into a proxy config,
    /// returning nil when no manual HTTP/HTTPS/SOCKS proxy is enabled.
    public static func fromSystemProxySettings(_ settings: [String: Any]) -> RunnerProxyConfig? {
        func intValue(_ key: String) -> Int? {
            if let n = settings[key] as? Int { return n }
            if let n = settings[key] as? NSNumber { return n.intValue }
            return nil
        }
        func hostPort(enableKey: String, hostKey: String, portKey: String, scheme: String) -> String? {
            guard intValue(enableKey) == 1,
                  let rawHost = settings[hostKey] as? String else { return nil }
            let host = rawHost.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !host.isEmpty else { return nil }
            let formattedHost = (host.contains(":") && !host.hasPrefix("[")) ? "[\(host)]" : host
            if let port = intValue(portKey), port > 0 {
                return "\(scheme)://\(formattedHost):\(port)"
            }
            return "\(scheme)://\(formattedHost)"
        }

        let detectedURL =
            hostPort(enableKey: "HTTPSEnable", hostKey: "HTTPSProxy", portKey: "HTTPSPort", scheme: "http")
            ?? hostPort(enableKey: "HTTPEnable", hostKey: "HTTPProxy", portKey: "HTTPPort", scheme: "http")
            ?? hostPort(enableKey: "SOCKSEnable", hostKey: "SOCKSProxy", portKey: "SOCKSPort", scheme: "socks5")
        guard let url = detectedURL else { return nil }

        let loopback = Set(defaultLoopbackNoProxy.map { $0.lowercased() })
        var seen = Set<String>()
        let exceptions = (settings["ExceptionsList"] as? [String] ?? [])
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { entry in
                guard !entry.isEmpty else { return false }
                let lower = entry.lowercased()
                return !loopback.contains(lower) && seen.insert(lower).inserted
            }
        return RunnerProxyConfig(url: url, noProxy: exceptions.joined(separator: ", "), bypassOrbitServer: true)
    }
}

/// Builds the runner's LaunchAgent plist. Like `orbit register`'s `installLaunchd` (runner-go) it
/// runs `<orbit> run` with ORBIT_HOME/HOME/PATH baked in (launchd starts agents with a minimal
/// PATH and no HOME, so the `claude` CLI the runner shells out to wouldn't otherwise be found),
/// RunAtLoad + KeepAlive, logging to runner.log. No ORBIT_NO_SELFUPDATE: the app downloads the
/// runner from the control plane's /dl once, at enrollment, and from then on the runner updates
/// `~/.orbit/bin/orbit` itself. Pure string → unit-tested.
public enum LaunchdPlist {
    /// What launchd gives the runner between SIGTERM and SIGKILL when launchd stops it, on every
    /// macOS: a plist with no such key gets 5 s, and macOS 26 and later read anything above 60 as 60.
    /// The same number as runner-go's `launchdExitTimeOutSeconds`, which has the measurements, and
    /// the runner's whole stop stays inside it.
    public static let exitTimeOut = 60

    public static func make(label: String, programPath: String, orbitHome: String,
                            home: String, path: String, logPath: String,
                            proxyEnv: [(key: String, value: String)] = []) -> String {
        let proxyLines = proxyEnv.map {
            "    <key>\(xmlEscape($0.key))</key><string>\(xmlEscape($0.value))</string>\n"
        }.joined()
        return """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0">
        <dict>
          <key>Label</key><string>\(xmlEscape(label))</string>
          <key>ProgramArguments</key>
          <array>
            <string>\(xmlEscape(programPath))</string>
            <string>run</string>
          </array>
          <key>EnvironmentVariables</key>
          <dict>
            <key>ORBIT_HOME</key><string>\(xmlEscape(orbitHome))</string>
            <key>HOME</key><string>\(xmlEscape(home))</string>
            <key>PATH</key><string>\(xmlEscape(path))</string>
        \(proxyLines)  </dict>
          <key>RunAtLoad</key><true/>
          <key>KeepAlive</key><true/>
          <key>ExitTimeOut</key><integer>\(exitTimeOut)</integer>
          <key>StandardOutPath</key><string>\(xmlEscape(logPath))</string>
          <key>StandardErrorPath</key><string>\(xmlEscape(logPath))</string>
        </dict>
        </plist>
        """
    }

    /// Reads any proxy configuration currently baked into an installed LaunchAgent plist.
    public static func readProxy(from installed: String?, serverURL: String?) -> RunnerProxyConfig {
        guard let installed,
              let plist = try? PropertyListSerialization.propertyList(from: Data(installed.utf8), format: nil)
                as? [String: Any],
              let env = plist["EnvironmentVariables"] as? [String: String]
        else { return .disabled }
        return RunnerProxyConfig.fromEnvironment(env, serverURL: serverURL)
    }

    /// Non-destructively updates only the proxy keys in an existing LaunchAgent plist, preserving
    /// every other key (such as `LimitLoadToSessionType`, `ExitTimeOut`, `PATH`, and custom env vars).
    /// Returns nil if `installed` cannot be parsed as a plist dictionary.
    public static func updatingProxy(in installed: String, proxy: RunnerProxyConfig, serverURL: String?) -> String? {
        guard var plist = try? PropertyListSerialization.propertyList(from: Data(installed.utf8), format: nil)
            as? [String: Any]
        else { return nil }
        var env = plist["EnvironmentVariables"] as? [String: String] ?? [:]
        for key in RunnerProxyConfig.envKeys {
            env.removeValue(forKey: key)
        }
        for pair in proxy.serviceEnvironment(serverURL: serverURL) {
            env[pair.key] = pair.value
        }
        plist["EnvironmentVariables"] = env
        guard let data = try? PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0),
              let xml = String(data: data, encoding: .utf8)
        else { return nil }
        return xml
    }

    private static func xmlEscape(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;")
         .replacingOccurrences(of: "<", with: "&lt;")
         .replacingOccurrences(of: ">", with: "&gt;")
         .replacingOccurrences(of: "\"", with: "&quot;")
         .replacingOccurrences(of: "'", with: "&apos;")
    }

    /// The launchd domain of the agent `installed` describes, the plist on disk (nil when there is
    /// none). `orbit register` over SSH, on an account with no desktop session, limits the agent to
    /// the Background session, which loads in `user/<uid>` and nowhere else, so it stays there when
    /// that account later opens this app. Every other agent is an Aqua one, in the GUI domain.
    /// The same answer as runner-go's `launchdDomain`, and the same reason to read it from the plist.
    public static func domain(installed: String?, uid: Int) -> String {
        if let installed,
           let plist = try? PropertyListSerialization.propertyList(from: Data(installed.utf8), format: nil)
            as? [String: Any],
           plist["LimitLoadToSessionType"] as? String == "Background" {
            return "user/\(uid)"
        }
        return "gui/\(uid)"
    }

    /// The LaunchAgent an older app left, rewritten. `installed` is the plist on disk, nil when no
    /// service is installed. There are two things to put right:
    ///
    /// Apps that bundled the runner set ORBIT_NO_SELFUPDATE and copied their own runner over
    /// `~/.orbit/bin/orbit` whenever the versions differed; an app with no runner to copy would
    /// leave it on its version for good. Those get `make`'s plist with the installed one's label,
    /// binary, ORBIT_HOME, HOME, PATH, log, and any proxy variables it already carried.
    ///
    /// A plist with no ExitTimeOut has launchd kill its runner 5 s into every stop, so it gets
    /// `exitTimeOut` and otherwise stays as it is.
    ///
    /// Returns nil when there's nothing to rewrite: no service, a plist with neither problem
    /// (already rewritten, or the CLI's, which sets ExitTimeOut and never ORBIT_NO_SELFUPDATE), or
    /// one that doesn't read as a plist with those values.
    public static func migrated(from installed: String?) -> String? {
        guard let installed,
              let plist = try? PropertyListSerialization.propertyList(from: Data(installed.utf8), format: nil)
                as? [String: Any]
        else { return nil }
        if (plist["EnvironmentVariables"] as? [String: String])?["ORBIT_NO_SELFUPDATE"] != nil {
            guard let env = plist["EnvironmentVariables"] as? [String: String],
                  let label = plist["Label"] as? String,
                  let program = (plist["ProgramArguments"] as? [String])?.first,
                  let orbitHome = env["ORBIT_HOME"], let home = env["HOME"], let path = env["PATH"],
                  let logPath = plist["StandardOutPath"] as? String
            else { return nil }
            let carriedProxy = RunnerProxyConfig.envKeys.compactMap { key -> (key: String, value: String)? in
                guard let value = env[key], !value.isEmpty else { return nil }
                return (key, value)
            }
            return make(label: label, programPath: program, orbitHome: orbitHome,
                        home: home, path: path, logPath: logPath, proxyEnv: carriedProxy)
        }
        guard plist["ExitTimeOut"] == nil, let end = installed.range(of: "</dict>", options: .backwards)
        else { return nil }
        return installed.replacingCharacters(
            in: end, with: "  <key>ExitTimeOut</key><integer>\(exitTimeOut)</integer>\n</dict>")
    }
}

/// Assembles the PATH baked into the launchd service. A Finder-launched app's PATH is the bare
/// `/usr/bin:/bin:…`, which lacks where `claude`/Homebrew live, so we prepend the common install
/// dirs (and prefer the user's login-shell PATH when we could read it) — same intent as the CLI's
/// install-time PATH capture, but the GUI app has no login shell to inherit from.
public enum LoginPath {
    /// Dirs the official engine installers / Homebrew use that a GUI app's PATH usually misses
    /// (mirrors `runner-go/service.go`'s `runnerEnginePath` order: `~/.local/bin` leads).
    public static func assemble(loginPath: String?, home: String) -> String {
        var base = (loginPath ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if base.isEmpty { base = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" }
        let existing = Set(base.split(separator: ":").map(String.init))
        let prefer = [
            "\(home)/.local/bin",
            "\(home)/.opencode/bin",
            "\(home)/.kimi-code/bin",
            "/opt/homebrew/bin",
            "/usr/local/bin",
        ]
        let missing = prefer.filter { !existing.contains($0) }
        return (missing + [base]).joined(separator: ":")
    }
}

// MARK: - device enrollment DTOs (one-app runner enroll: start → approve → poll → write config)

public struct DeviceStartRequest: Codable, Sendable {
    public let name: String
    public let hostname: String?
    public let labels: [String]?
    public let maxConcurrent: Int?
    public let version: String?
    public let workDir: String?
    public init(name: String, hostname: String? = nil, labels: [String]? = nil,
                maxConcurrent: Int? = nil, version: String? = nil, workDir: String? = nil) {
        self.name = name
        self.hostname = hostname
        self.labels = labels
        self.maxConcurrent = maxConcurrent
        self.version = version
        self.workDir = workDir
    }
}

public struct DeviceStartResponse: Codable, Sendable {
    public let deviceCode: String
    public let userCode: String
    public let interval: Int
    public let expiresIn: Int
}

public enum DeviceStatus: String, Sendable {
    case pending, expired, approved, denied
}

public struct DevicePollResponse: Codable, Sendable {
    public let status: String
    public let runnerId: String?
    public let runnerToken: String?
    public let name: String?

    public var deviceStatus: DeviceStatus? { DeviceStatus(rawValue: status) }
}

// MARK: - Unified "This Mac" sidebar state (macOS Settings → Machines)

/// Visual status indicator for the unified local-Mac row in macOS Settings → Machines.
public enum LocalMacSidebarIndicator: Equatable, Sendable {
    /// No local `~/.orbit/config.json` on this Mac.
    case notConnected
    /// Enrolling or installing the local LaunchAgent.
    case progress
    /// Local launchd service running, server heartbeat online, no attention items.
    case online
    /// Needs attention: different server, 404 on account, install failure, running locally while
    /// offline on the server, or non-empty `RunnerAttention`.
    case attention
    /// Enrolled on this server, local service stopped or not installed.
    case offline
}

/// Pure presentation and search logic for the unified local-Mac entry in macOS Settings → Machines.
/// Combines local `RunnerControl` state (`~/.orbit/config.json` + launchd) with the matching server
/// `Runner` record (when enrolled on the current server) so this Mac renders once instead of twice.
public struct LocalMacSidebarState: Equatable, Sendable {
    public let title: String
    public let trailingTag: String?
    public let indicator: LocalMacSidebarIndicator
    /// Server runner ID to open when the row is selected, or `nil` to open `SettingsMacPage.thisMac`.
    public let runnerID: String?

    public init(title: String, trailingTag: String?, indicator: LocalMacSidebarIndicator, runnerID: String?) {
        self.title = title
        self.trailingTag = trailingTag
        self.indicator = indicator
        self.runnerID = runnerID
    }

    public static func resolve(
        hasLocalRunner: Bool,
        matchesCurrentServer: Bool,
        serverRunnerMissing: Bool,
        serviceRunning: Bool,
        isStarting: Bool,
        installError: String?,
        configName: String?,
        localRunner: Runner?,
        serverRunner: Runner?,
        hasAttention: Bool,
        now: Date,
        l10n: OrbitL10n = OrbitL10n(.en)
    ) -> LocalMacSidebarState {
        let thisMac = l10n.t(OrbitL10n.Macos.thisMac)
        guard hasLocalRunner else {
            return LocalMacSidebarState(
                title: thisMac,
                trailingTag: isStarting ? nil : l10n.t(OrbitL10n.Common.off),
                indicator: isStarting ? .progress : .notConnected,
                runnerID: nil
            )
        }

        if !matchesCurrentServer {
            return LocalMacSidebarState(
                title: thisMac,
                trailingTag: l10n.t(OrbitL10n.Projects.runnerLocalOtherServer),
                indicator: isStarting ? .progress : .attention,
                runnerID: nil
            )
        }

        if serverRunnerMissing {
            let trimmed = configName?.trimmingCharacters(in: .whitespacesAndNewlines)
            let title = (trimmed?.isEmpty == false ? trimmed! : thisMac)
            let tag = title.caseInsensitiveCompare(thisMac) == .orderedSame ? nil : thisMac
            return LocalMacSidebarState(
                title: title,
                trailingTag: tag,
                indicator: isStarting ? .progress : .attention,
                runnerID: nil
            )
        }

        let resolvedRunner = localRunner ?? serverRunner
        let title: String
        if let resolvedRunner {
            title = RunnerPageFormat.displayName(resolvedRunner, l10n: l10n)
        } else if let trimmed = configName?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
            title = trimmed
        } else {
            title = thisMac
        }

        let indicator: LocalMacSidebarIndicator
        if isStarting {
            indicator = .progress
        } else if installError != nil {
            indicator = .attention
        } else if !serviceRunning {
            indicator = .offline
        } else if let resolvedRunner {
            let serverOffline = RunnerPageFormat.isOffline(resolvedRunner, now: now)
            indicator = (serverOffline || hasAttention) ? .attention : .online
        } else {
            indicator = .online
        }

        let tag = title.caseInsensitiveCompare(thisMac) == .orderedSame ? nil : thisMac
        return LocalMacSidebarState(
            title: title,
            trailingTag: tag,
            indicator: indicator,
            runnerID: localRunner?.id
        )
    }

    /// Keywords that match the unified local-Mac row in Settings search.
    public static let localKeywords: [String] = [
        "This Mac",
        "proxy",
        "local runner",
        LaunchAtLoginCopy.sectionTitle,
        LaunchAtLoginCopy.toggleTitle,
        "launch at login",
    ]

    /// The English keywords, which the CLI and the docs use, and what the row and its page say in the reader's language.
    static func localKeywords(_ l10n: OrbitL10n) -> [String] {
        guard l10n.language != .en else { return localKeywords }
        return localKeywords + [
            l10n.t(OrbitL10n.Macos.thisMac), l10n.t(OrbitL10n.Projects.runnerLocalProxyTitle),
            l10n.t(OrbitL10n.Projects.runnerLocalSection), LaunchAtLoginCopy.sectionTitle(l10n),
            LaunchAtLoginCopy.toggleTitle(l10n),
        ]
    }

    public static func matches(query: String, title: String, hostname: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> Bool {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return true }
        if title.localizedCaseInsensitiveContains(trimmed) { return true }
        if let hostname, !hostname.isEmpty, hostname.localizedCaseInsensitiveContains(trimmed) { return true }
        return localKeywords(l10n).contains { $0.localizedCaseInsensitiveContains(trimmed) }
    }

    /// True when the search matched a local-only keyword (such as "proxy" or "at login") rather than
    /// the machine's name or hostname, so clicking the row jumps straight to the local settings sub-page.
    public static func prefersLocalSubpage(query: String, title: String, hostname: String?,
                                           l10n: OrbitL10n = OrbitL10n(.en)) -> Bool {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        if title.localizedCaseInsensitiveContains(trimmed) { return false }
        if let hostname, !hostname.isEmpty, hostname.localizedCaseInsensitiveContains(trimmed) { return false }
        let thisMac = l10n.t(OrbitL10n.Macos.thisMac)
        return localKeywords(l10n).contains {
            $0 != "This Mac" && $0 != thisMac && $0.localizedCaseInsensitiveContains(trimmed)
        }
    }

    /// Whether a runner row matches a sidebar search query (by display name or hostname).
    public static func matchesRunner(_ runner: Runner, query: String, managedRunnerID: String?,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> Bool {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return true }
        if RunnerPageFormat.displayName(runner, managedRunnerID: managedRunnerID, l10n: l10n)
            .localizedCaseInsensitiveContains(trimmed) { return true }
        if let hostname = runner.hostname, !hostname.isEmpty,
           hostname.localizedCaseInsensitiveContains(trimmed) { return true }
        return false
    }
}
