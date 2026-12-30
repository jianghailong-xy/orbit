import Foundation
import XCTest
@testable import OrbitKit

/// Unit and wiring tests for macOS local runner proxy configuration (`RunnerProxyConfig`,
/// `LaunchdPlist` proxy read/update/escaping/migration, and Main Settings → This Mac integration).
final class RunnerProxyTests: XCTestCase {

    // MARK: - Validation

    func testValidationAcceptsEmptyAndSupportedSchemes() {
        XCTAssertNil(RunnerProxyConfig.disabled.validationError())
        XCTAssertNil(RunnerProxyConfig(url: "   ").validationError())
        for valid in [
            "http://127.0.0.1:7890",
            "https://proxy.example.com:8443",
            "http://alice:s3cr&t@proxy.corp:3128",
            "socks5://127.0.0.1:1080",
            "socks5h://[::1]:1080",
        ] {
            XCTAssertNil(RunnerProxyConfig(url: valid, noProxy: "*.corp.local, 10.0.0.0/8").validationError(),
                         "expected \(valid) to be valid")
        }
    }

    func testValidationRejectsMalformedURLsAndNewlines() {
        for invalid in [
            "127.0.0.1:7890",
            "ftp://proxy.example:21",
            "http://",
            "http://proxy host:7890",
            "http://127.0.0.1:7890\nEXTRA=1",
        ] {
            XCTAssertNotNil(RunnerProxyConfig(url: invalid).validationError(),
                            "expected \(invalid) to fail validation")
        }
        XCTAssertNotNil(
            RunnerProxyConfig(url: "http://127.0.0.1:7890", noProxy: "corp.local\nother.local").validationError()
        )
    }

    // MARK: - Service environment assembly & round-trip

    func testServiceEnvironmentMatchesRunnerGoAndDedupesNoProxy() {
        let cfg = RunnerProxyConfig(
            url: "http://127.0.0.1:7890",
            noProxy: "corp.local, localhost, 10.0.0.0/8, CORP.LOCAL",
            bypassOrbitServer: true
        )
        let vars = cfg.serviceEnvironment(serverURL: "https://orbitd.io:443/api")
        let map = Dictionary(uniqueKeysWithValues: vars.map { ($0.key, $0.value) })

        for key in ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY"] {
            XCTAssertEqual(map[key], "http://127.0.0.1:7890")
        }
        XCTAssertNil(map["all_proxy"])
        XCTAssertNil(map["ALL_PROXY"])
        XCTAssertEqual(map["no_proxy"], "localhost,127.0.0.1,::1,orbitd.io,corp.local,10.0.0.0/8")
        XCTAssertEqual(map["NO_PROXY"], map["no_proxy"])

        // Round-trip back from EnvironmentVariables.
        let readBack = RunnerProxyConfig.fromEnvironment(map, serverURL: "https://orbitd.io")
        XCTAssertEqual(readBack, RunnerProxyConfig(
            url: "http://127.0.0.1:7890",
            noProxy: "corp.local, 10.0.0.0/8",
            bypassOrbitServer: true
        ))
    }

    func testBypassOrbitServerOffExcludesServerHostAndRoundTrips() {
        let cfg = RunnerProxyConfig(
            url: "http://127.0.0.1:7890",
            noProxy: "corp.local",
            bypassOrbitServer: false
        )
        let map = Dictionary(uniqueKeysWithValues: cfg.serviceEnvironment(serverURL: "https://orbitd.io").map { ($0.key, $0.value) })
        XCTAssertEqual(map["no_proxy"], "localhost,127.0.0.1,::1,corp.local")

        let readBack = RunnerProxyConfig.fromEnvironment(map, serverURL: "https://orbitd.io")
        XCTAssertEqual(readBack.bypassOrbitServer, false)
        XCTAssertEqual(readBack.noProxy, "corp.local")
    }

    func testSocks5AlsoSetsAllProxy() {
        let cfg = RunnerProxyConfig(url: "socks5://127.0.0.1:1080", noProxy: "", bypassOrbitServer: true)
        let map = Dictionary(uniqueKeysWithValues: cfg.serviceEnvironment(serverURL: "https://orbitd.io").map { ($0.key, $0.value) })
        XCTAssertEqual(map["all_proxy"], "socks5://127.0.0.1:1080")
        XCTAssertEqual(map["ALL_PROXY"], "socks5://127.0.0.1:1080")
        XCTAssertEqual(map["HTTPS_PROXY"], "socks5://127.0.0.1:1080")
    }

    func testDisabledProxyProducesEmptyEnv() {
        XCTAssertTrue(RunnerProxyConfig.disabled.serviceEnvironment(serverURL: "https://orbitd.io").isEmpty)
        XCTAssertEqual(RunnerProxyConfig.fromEnvironment([:], serverURL: "https://orbitd.io"), .disabled)
    }

    func testRedactedDisplayURLMasksPasswordOnly() {
        XCTAssertEqual(
            RunnerProxyConfig(url: "http://alice:secret@proxy.corp:3128").redactedDisplayURL,
            "http://alice:••••@proxy.corp:3128"
        )
        XCTAssertEqual(
            RunnerProxyConfig(url: "http://127.0.0.1:7890").redactedDisplayURL,
            "http://127.0.0.1:7890"
        )
    }

    // MARK: - System proxy parsing

    func testSystemProxySettingsParsing() {
        let httpsDict: [String: Any] = [
            "HTTPSEnable": 1,
            "HTTPSProxy": "127.0.0.1",
            "HTTPSPort": 7890,
            "HTTPEnable": 1,
            "HTTPProxy": "127.0.0.1",
            "HTTPPort": 7891,
            "ExceptionsList": ["localhost", "127.0.0.1", "*.local", "169.254/16"],
        ]
        XCTAssertEqual(
            RunnerProxyConfig.fromSystemProxySettings(httpsDict),
            RunnerProxyConfig(url: "http://127.0.0.1:7890", noProxy: "*.local, 169.254/16", bypassOrbitServer: true)
        )

        let socksDict: [String: Any] = [
            "SOCKSEnable": 1,
            "SOCKSProxy": "::1",
            "SOCKSPort": 1080,
        ]
        XCTAssertEqual(
            RunnerProxyConfig.fromSystemProxySettings(socksDict),
            RunnerProxyConfig(url: "socks5://[::1]:1080", noProxy: "", bypassOrbitServer: true)
        )

        XCTAssertNil(RunnerProxyConfig.fromSystemProxySettings(["HTTPEnable": 0, "HTTPSEnable": 0]))
    }

    // MARK: - LaunchdPlist XML escaping, non-destructive update & migration

    func testMakeEscapesSpecialCharactersAndReadsBackProxy() throws {
        let cfg = RunnerProxyConfig(url: "http://u:a&b@proxy.corp:3128", noProxy: "corp.local", bypassOrbitServer: true)
        let xml = LaunchdPlist.make(
            label: "com.orbit.runner",
            programPath: "/Users/me/.orbit/bin/orbit",
            orbitHome: "/Users/me/.orbit",
            home: "/Users/me",
            path: "/usr/local/bin:/usr/bin:/bin",
            logPath: "/Users/me/.orbit/runner.log",
            proxyEnv: cfg.serviceEnvironment(serverURL: "https://orbitd.io")
        )
        XCTAssertTrue(xml.contains("a&amp;b"))
        let parsed = LaunchdPlist.readProxy(from: xml, serverURL: "https://orbitd.io")
        XCTAssertEqual(parsed, cfg)
    }

    func testUpdatingProxyPreservesSessionTypeExitTimeOutAndCustomEnv() throws {
        let existing = """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0">
        <dict>
          <key>Label</key><string>com.orbit.runner</string>
          <key>LimitLoadToSessionType</key><string>Background</string>
          <key>ProgramArguments</key>
          <array>
            <string>/Users/me/.orbit/bin/orbit</string>
            <string>run</string>
          </array>
          <key>EnvironmentVariables</key>
          <dict>
            <key>ORBIT_HOME</key><string>/Users/me/.orbit</string>
            <key>HOME</key><string>/Users/me</string>
            <key>PATH</key><string>/opt/homebrew/bin:/usr/bin:/bin</string>
            <key>SSL_CERT_FILE</key><string>/etc/ssl/corp.pem</string>
          </dict>
          <key>RunAtLoad</key><true/>
          <key>KeepAlive</key><true/>
          <key>ExitTimeOut</key><integer>180</integer>
          <key>StandardOutPath</key><string>/Users/me/.orbit/runner.log</string>
          <key>StandardErrorPath</key><string>/Users/me/.orbit/runner.log</string>
        </dict>
        </plist>
        """

        let proxy = RunnerProxyConfig(url: "http://127.0.0.1:7890", noProxy: "corp.local", bypassOrbitServer: true)
        let withProxy = try XCTUnwrap(LaunchdPlist.updatingProxy(in: existing, proxy: proxy, serverURL: "https://orbitd.io"))
        let dict = try XCTUnwrap(
            PropertyListSerialization.propertyList(from: Data(withProxy.utf8), format: nil) as? [String: Any]
        )
        XCTAssertEqual(dict["LimitLoadToSessionType"] as? String, "Background")
        XCTAssertEqual(dict["ExitTimeOut"] as? Int, 180)
        let env = try XCTUnwrap(dict["EnvironmentVariables"] as? [String: String])
        XCTAssertEqual(env["SSL_CERT_FILE"], "/etc/ssl/corp.pem")
        XCTAssertEqual(env["HTTPS_PROXY"], "http://127.0.0.1:7890")
        XCTAssertEqual(env["NO_PROXY"], "localhost,127.0.0.1,::1,orbitd.io,corp.local")

        // Clearing proxy removes all proxy vars while keeping custom env intact.
        let cleared = try XCTUnwrap(LaunchdPlist.updatingProxy(in: withProxy, proxy: .disabled, serverURL: "https://orbitd.io"))
        let clearedDict = try XCTUnwrap(
            PropertyListSerialization.propertyList(from: Data(cleared.utf8), format: nil) as? [String: Any]
        )
        let clearedEnv = try XCTUnwrap(clearedDict["EnvironmentVariables"] as? [String: String])
        XCTAssertEqual(clearedEnv["SSL_CERT_FILE"], "/etc/ssl/corp.pem")
        for key in RunnerProxyConfig.envKeys {
            XCTAssertNil(clearedEnv[key], "\(key) should be removed when proxy is cleared")
        }
        XCTAssertEqual(LaunchdPlist.domain(installed: cleared, uid: 502), "user/502")
    }

    func testMigratingFrozenPlistPreservesExistingProxyVars() throws {
        let frozenWithProxy = """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0">
        <dict>
          <key>Label</key><string>com.orbit.runner</string>
          <key>ProgramArguments</key>
          <array>
            <string>/Users/me/.orbit/bin/orbit</string>
            <string>run</string>
          </array>
          <key>EnvironmentVariables</key>
          <dict>
            <key>ORBIT_HOME</key><string>/Users/me/.orbit</string>
            <key>HOME</key><string>/Users/me</string>
            <key>PATH</key><string>/usr/local/bin:/usr/bin:/bin</string>
            <key>ORBIT_NO_SELFUPDATE</key><string>1</string>
            <key>HTTPS_PROXY</key><string>http://127.0.0.1:7890</string>
            <key>NO_PROXY</key><string>localhost,127.0.0.1,::1,orbitd.io</string>
          </dict>
          <key>RunAtLoad</key><true/>
          <key>KeepAlive</key><true/>
          <key>StandardOutPath</key><string>/Users/me/.orbit/runner.log</string>
          <key>StandardErrorPath</key><string>/Users/me/.orbit/runner.log</string>
        </dict>
        </plist>
        """
        let migrated = try XCTUnwrap(LaunchdPlist.migrated(from: frozenWithProxy))
        XCTAssertFalse(migrated.contains("ORBIT_NO_SELFUPDATE"))
        XCTAssertEqual(
            LaunchdPlist.readProxy(from: migrated, serverURL: "https://orbitd.io"),
            RunnerProxyConfig(url: "http://127.0.0.1:7890", noProxy: "", bypassOrbitServer: true)
        )
    }

    // MARK: - Main Settings integration wiring

    func testSettingsSidebarReplacesMachinesOverviewRowWithThisMac() throws {
        let shell = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacShell.swift")
        XCTAssertTrue(shell.contains("LocalMacSidebarState.resolve("),
                      "SettingsMacSidebar should render a single unified local-Mac row under Machines")
        XCTAssertTrue(shell.contains("!(control?.matchesLocalRunner(runner.id) ?? false)"),
                      "SettingsMacSidebar should exclude the local runner from the server runners list")
        XCTAssertTrue(shell.contains("case .thisMac: SettingsMacThisMacPage()"),
                      "SettingsMacContent should route .thisMac to SettingsMacThisMacPage")
        XCTAssertFalse(shell.contains("row(icon: SettingsMacPage.machines.symbol"),
                       "SettingsMacSidebar should not render the removed Machines & models overview row")

        let menu = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MenuBarContent.swift")
        XCTAssertTrue(menu.contains("model.openSettings(page: .thisMac)"),
                      "Menu bar Manage action should open Settings -> This Mac")

        let detail = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SkillsRunnersView.swift")
        XCTAssertTrue(detail.contains("model.openSettings(page: .thisMac)"),
                      "Local runner detail page should cross-link to Settings -> This Mac")
        XCTAssertTrue(detail.contains("control.rotateLocalToken("),
                      "Local runner detail page should rotate token through RunnerControl")
        XCTAssertTrue(detail.contains("await control.unregister()"),
                      "Local runner detail page should disconnect through RunnerControl")

        let pane = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/RunnerControlPane.swift")
        XCTAssertTrue(pane.contains("SettingsMacSwitch(label: l10n.t(OrbitL10n.Projects.runnerLocalUseProxy), isOn: $proxyEnabled)"),
                      "Network proxy section should be gated by a Use a proxy toggle")
        XCTAssertTrue(pane.contains("if proxyEnabled {"),
                      "Proxy URL/No proxy/Bypass rows should only appear when the proxy toggle is on")
    }

    // MARK: - Unified LocalMacSidebarState & RunnerConfig updates

    private func makeRunner(id: String = "r-local", name: String = "longdeMac-mini.local",
                            displayName: String? = "long’s Mac mini", hostname: String? = "longdeMac-mini.local",
                            online: Bool = true, lastHeartbeatAt: String? = nil) throws -> Runner {
        var obj: [String: Any] = [
            "id": id,
            "name": name,
            "online": online,
        ]
        if let displayName { obj["displayName"] = displayName }
        if let hostname { obj["hostname"] = hostname }
        if let lastHeartbeatAt { obj["lastHeartbeatAt"] = lastHeartbeatAt }
        let data = try JSONSerialization.data(withJSONObject: obj)
        return try JSONDecoder().decode(Runner.self, from: data)
    }

    func testLocalMacSidebarStateCoversAllLifecycleStates() throws {
        let now = Date(timeIntervalSince1970: 1_770_000_000)
        let recentHB = ISO8601DateFormatter().string(from: now.addingTimeInterval(-5))
        let onlineRunner = try makeRunner(online: true, lastHeartbeatAt: recentHB)
        let offlineRunner = try makeRunner(online: false, lastHeartbeatAt: nil)

        // 1. Not connected
        let notConnected = LocalMacSidebarState.resolve(
            hasLocalRunner: false, matchesCurrentServer: true, serverRunnerMissing: false,
            serviceRunning: false, isStarting: false, installError: nil,
            configName: nil, localRunner: nil, serverRunner: nil, hasAttention: false, now: now
        )
        XCTAssertEqual(notConnected, LocalMacSidebarState(
            title: "This Mac", trailingTag: "Off", indicator: .notConnected, runnerID: nil
        ))

        // 2a. Connected, running, online, no attention
        let connected = LocalMacSidebarState.resolve(
            hasLocalRunner: true, matchesCurrentServer: true, serverRunnerMissing: false,
            serviceRunning: true, isStarting: false, installError: nil,
            configName: "stale-name", localRunner: onlineRunner, serverRunner: nil, hasAttention: false, now: now
        )
        XCTAssertEqual(connected, LocalMacSidebarState(
            title: "long’s Mac mini", trailingTag: "This Mac", indicator: .online, runnerID: "r-local"
        ))

        // 2b. Connected, online, with attention items -> amber dot
        let withAttention = LocalMacSidebarState.resolve(
            hasLocalRunner: true, matchesCurrentServer: true, serverRunnerMissing: false,
            serviceRunning: true, isStarting: false, installError: nil,
            configName: "long’s Mac mini", localRunner: onlineRunner, serverRunner: nil, hasAttention: true, now: now
        )
        XCTAssertEqual(withAttention.indicator, .attention)

        // 2c. Connected, stopped locally -> grey offline dot
        let stopped = LocalMacSidebarState.resolve(
            hasLocalRunner: true, matchesCurrentServer: true, serverRunnerMissing: false,
            serviceRunning: false, isStarting: false, installError: nil,
            configName: "long’s Mac mini", localRunner: onlineRunner, serverRunner: nil, hasAttention: false, now: now
        )
        XCTAssertEqual(stopped.indicator, .offline)
        XCTAssertEqual(stopped.runnerID, "r-local")

        // 2d. Connected, running locally, server offline -> amber attention dot
        let runningButOffline = LocalMacSidebarState.resolve(
            hasLocalRunner: true, matchesCurrentServer: true, serverRunnerMissing: false,
            serviceRunning: true, isStarting: false, installError: nil,
            configName: "long’s Mac mini", localRunner: offlineRunner, serverRunner: nil, hasAttention: false, now: now
        )
        XCTAssertEqual(runningButOffline.indicator, .attention)

        // 3. Connected while runners list is still loading -> uses config name, opens .thisMac until loaded
        let loading = LocalMacSidebarState.resolve(
            hasLocalRunner: true, matchesCurrentServer: true, serverRunnerMissing: false,
            serviceRunning: true, isStarting: false, installError: nil,
            configName: "long’s Mac mini", localRunner: nil, serverRunner: nil, hasAttention: false, now: now
        )
        XCTAssertEqual(loading, LocalMacSidebarState(
            title: "long’s Mac mini", trailingTag: "This Mac", indicator: .online, runnerID: nil
        ))

        // 4. Server returned 404 -> amber dot, opens .thisMac
        let missing = LocalMacSidebarState.resolve(
            hasLocalRunner: true, matchesCurrentServer: true, serverRunnerMissing: true,
            serviceRunning: true, isStarting: false, installError: nil,
            configName: "long’s Mac mini", localRunner: nil, serverRunner: nil, hasAttention: false, now: now
        )
        XCTAssertEqual(missing, LocalMacSidebarState(
            title: "long’s Mac mini", trailingTag: "This Mac", indicator: .attention, runnerID: nil
        ))

        // 5. Different server -> never shows green dot; tagged "Other server"
        let otherServer = LocalMacSidebarState.resolve(
            hasLocalRunner: true, matchesCurrentServer: false, serverRunnerMissing: false,
            serviceRunning: true, isStarting: false, installError: nil,
            configName: "long’s Mac mini", localRunner: nil, serverRunner: nil, hasAttention: false, now: now
        )
        XCTAssertEqual(otherServer, LocalMacSidebarState(
            title: "This Mac", trailingTag: "Other server", indicator: .attention, runnerID: nil
        ))

        // 6. Enrolling / installing -> progress spinner
        let starting = LocalMacSidebarState.resolve(
            hasLocalRunner: true, matchesCurrentServer: true, serverRunnerMissing: false,
            serviceRunning: false, isStarting: true, installError: nil,
            configName: "long’s Mac mini", localRunner: onlineRunner, serverRunner: nil, hasAttention: false, now: now
        )
        XCTAssertEqual(starting.indicator, .progress)

        // 7. Avoid duplicating "This Mac" tag when machine is literally named "This Mac"
        let literalThisMac = try makeRunner(name: "This Mac", displayName: "This Mac", online: true, lastHeartbeatAt: recentHB)
        let literalState = LocalMacSidebarState.resolve(
            hasLocalRunner: true, matchesCurrentServer: true, serverRunnerMissing: false,
            serviceRunning: true, isStarting: false, installError: nil,
            configName: "This Mac", localRunner: literalThisMac, serverRunner: nil, hasAttention: false, now: now
        )
        XCTAssertNil(literalState.trailingTag)
    }

    func testLocalMacSidebarSearchAndSubpagePreference() throws {
        XCTAssertTrue(LocalMacSidebarState.matches(query: "long’s Mac mini", title: "long’s Mac mini", hostname: "mac-mini.local"))
        XCTAssertTrue(LocalMacSidebarState.matches(query: "mac-mini", title: "long’s Mac mini", hostname: "mac-mini.local"))
        XCTAssertTrue(LocalMacSidebarState.matches(query: "This Mac", title: "long’s Mac mini", hostname: "mac-mini.local"))
        XCTAssertTrue(LocalMacSidebarState.matches(query: "proxy", title: "long’s Mac mini", hostname: "mac-mini.local"))
        XCTAssertTrue(LocalMacSidebarState.matches(query: LaunchAtLoginCopy.sectionTitle, title: "long’s Mac mini", hostname: "mac-mini.local"))
        XCTAssertTrue(LocalMacSidebarState.matches(query: LaunchAtLoginCopy.toggleTitle, title: "long’s Mac mini", hostname: "mac-mini.local"))
        XCTAssertFalse(LocalMacSidebarState.matches(query: "unrelated-host", title: "long’s Mac mini", hostname: "mac-mini.local"))

        // Local-only search terms jump straight to the local sub-page; machine name / "This Mac" opens machine root.
        XCTAssertTrue(LocalMacSidebarState.prefersLocalSubpage(query: "proxy", title: "long’s Mac mini", hostname: "mac-mini.local"))
        XCTAssertTrue(LocalMacSidebarState.prefersLocalSubpage(query: "at login", title: "long’s Mac mini", hostname: "mac-mini.local"))
        XCTAssertFalse(LocalMacSidebarState.prefersLocalSubpage(query: "long’s Mac mini", title: "long’s Mac mini", hostname: "mac-mini.local"))
        XCTAssertFalse(LocalMacSidebarState.prefersLocalSubpage(query: "This Mac", title: "long’s Mac mini", hostname: "mac-mini.local"))

        let remote = try makeRunner(id: "r-remote", name: "HPC", displayName: "HPC", hostname: "hpc-node-01.internal")
        XCTAssertTrue(LocalMacSidebarState.matchesRunner(remote, query: "hpc-node-01", managedRunnerID: nil))
        XCTAssertFalse(LocalMacSidebarState.matchesRunner(remote, query: "proxy", managedRunnerID: nil))
    }

    func testRunnerConfigUpdatingPreservesFieldsAndRoundTrips() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("orbit-cfg-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let paths = RunnerPaths(home: dir, plistFile: dir.appendingPathComponent("com.orbit.runner.plist"))

        let original = RunnerConfig(
            serverUrl: "https://orbitd.io",
            runnerId: "r-1",
            runnerToken: "tok-old",
            name: "Old Name",
            labels: ["gpu"],
            maxConcurrent: 6,
            workDir: "/tmp/work",
            autoInstallEngines: true
        )
        let rotated = original.updating(name: "New Name", runnerToken: "tok-new")
        try RunnerEnvironment.writePrivateConfig(rotated, to: paths)
        let readBack = try XCTUnwrap(RunnerEnvironment.readConfig(at: paths))
        XCTAssertEqual(readBack, rotated)
        XCTAssertEqual(readBack.name, "New Name")
        XCTAssertEqual(readBack.runnerToken, "tok-new")
        XCTAssertEqual(readBack.labels, ["gpu"])
        XCTAssertEqual(readBack.maxConcurrent, 6)
        XCTAssertEqual(readBack.workDir, "/tmp/work")
        XCTAssertEqual(readBack.autoInstallEngines, true)
    }

    private func repoSource(_ relativePath: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relativePath)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw CocoaError(.fileNoSuchFile)
    }
}
