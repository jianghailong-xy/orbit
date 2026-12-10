import XCTest
@testable import OrbitKit

final class Phase4LogicTests: XCTestCase {

    // MARK: paths

    func testRunnerPathsResolution() {
        let def = RunnerPaths.resolve(orbitHome: nil, userHome: "/Users/me")
        XCTAssertEqual(def.home.path, "/Users/me/.orbit")
        XCTAssertEqual(def.configFile.lastPathComponent, "config.json")
        XCTAssertEqual(def.logFile.lastPathComponent, "runner.log")
        XCTAssertEqual(def.plistFile.path, "/Users/me/Library/LaunchAgents/com.orbit.runner.plist")

        let custom = RunnerPaths.resolve(orbitHome: "/opt/orbit", userHome: "/Users/me")
        XCTAssertEqual(custom.configFile.path, "/opt/orbit/config.json")
    }

    // MARK: config read (off a temp file — verifies the real parse path)

    func testReadConfigFromDisk() throws {
        let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("orbit-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let json = #"{"serverUrl":"https://orbit.example.com","runnerId":"r1","runnerToken":"tok","name":"wikova","labels":["mac"],"maxConcurrent":4}"#
        try Data(json.utf8).write(to: dir.appendingPathComponent("config.json"))

        let paths = RunnerPaths(home: dir, plistFile: dir.appendingPathComponent("x.plist"))
        let cfg = RunnerEnvironment.readConfig(at: paths)
        XCTAssertEqual(cfg?.runnerId, "r1")
        XCTAssertEqual(cfg?.name, "wikova")
        XCTAssertEqual(cfg?.maxConcurrent, 4)
        XCTAssertEqual(cfg?.serverUrl, "https://orbit.example.com")
        XCTAssertNil(cfg?.autoInstallEngines)

        // Missing file → nil, not a throw.
        let empty = RunnerPaths(home: dir.appendingPathComponent("nope"), plistFile: paths.plistFile)
        XCTAssertNil(RunnerEnvironment.readConfig(at: empty))
    }

    func testWritePrivateConfigPermissionsAndAutoInstall() throws {
        let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("orbit-priv-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }

        let paths = RunnerPaths(home: dir, plistFile: dir.appendingPathComponent("x.plist"))
        try RunnerEnvironment.checkConfigStorageWritable(at: paths)

        let cfg = RunnerConfig(
            serverUrl: "https://orbit.example.com",
            runnerId: "r2",
            runnerToken: "secret-tok",
            name: "My Mac",
            labels: nil,
            maxConcurrent: 10,
            workDir: nil,
            autoInstallEngines: true
        )
        try RunnerEnvironment.writePrivateConfig(cfg, to: paths)

        let readBack = RunnerEnvironment.readConfig(at: paths)
        XCTAssertEqual(readBack, cfg)
        XCTAssertEqual(readBack?.autoInstallEngines, true)

        let dirAttrs = try FileManager.default.attributesOfItem(atPath: dir.path)
        let fileAttrs = try FileManager.default.attributesOfItem(atPath: paths.configFile.path)
        XCTAssertEqual((dirAttrs[.posixPermissions] as? NSNumber)?.intValue, 0o700)
        XCTAssertEqual((fileAttrs[.posixPermissions] as? NSNumber)?.intValue, 0o600)
    }

    func testDefaultRunnerNameAndCollisionDisambiguation() {
        XCTAssertEqual(LocalRunnerName.defaultName(localizedHostName: "  long's Mac mini M4 \n"), "long's Mac mini M4")
        XCTAssertEqual(LocalRunnerName.defaultName(localizedHostName: "   "), "My Mac")
        XCTAssertEqual(LocalRunnerName.defaultName(localizedHostName: nil), "My Mac")

        XCTAssertEqual(LocalRunnerName.nextAvailable(base: "Mac mini", existingNames: ["Other"]), "Mac mini")
        XCTAssertEqual(LocalRunnerName.nextAvailable(base: "Mac mini", existingNames: ["mac mini"]), "Mac mini 2")
        XCTAssertEqual(
            LocalRunnerName.nextAvailable(base: "Mac mini", existingNames: ["Mac mini", "Mac mini 2", "MAC MINI 3"]),
            "Mac mini 4"
        )
    }

    func testLocalRunnerServerMatch() {
        let appURL = URL(string: "https://orbitd.io")!
        XCTAssertTrue(LocalRunnerServerMatch.matches(configServerURL: "https://orbitd.io", appBaseURL: appURL))
        XCTAssertTrue(LocalRunnerServerMatch.matches(configServerURL: "https://ORBITD.IO:443/", appBaseURL: appURL))
        XCTAssertFalse(LocalRunnerServerMatch.matches(configServerURL: "https://staging.orbitd.io", appBaseURL: appURL))
        XCTAssertFalse(LocalRunnerServerMatch.matches(configServerURL: "http://orbitd.io", appBaseURL: appURL))
        XCTAssertFalse(LocalRunnerServerMatch.matches(configServerURL: "https://orbitd.io:8443", appBaseURL: appURL))
    }

    // MARK: launchctl list parsing

    func testParseLaunchctlList() {
        let running = "PID\tStatus\tLabel\n832\t0\tcom.orbit.runner\n12\t0\tcom.apple.foo\n"
        let s1 = Launchctl.parseList(running)
        XCTAssertTrue(s1.loaded)
        XCTAssertEqual(s1.pid, 832)
        XCTAssertTrue(s1.running)

        let loadedNotRunning = "-\t0\tcom.orbit.runner\n"
        let s2 = Launchctl.parseList(loadedNotRunning)
        XCTAssertTrue(s2.loaded)
        XCTAssertNil(s2.pid)
        XCTAssertFalse(s2.running)

        let absent = "99\t0\tcom.apple.bar\n"
        XCTAssertFalse(Launchctl.parseList(absent).loaded)
    }

    func testLaunchctlCommands() {
        XCTAssertEqual(Launchctl.bootstrap(domain: "gui/501", plistPath: "/p.plist"), ["bootstrap", "gui/501", "/p.plist"])
        XCTAssertEqual(Launchctl.bootout(domain: "user/502", plistPath: "/p.plist"), ["bootout", "user/502", "/p.plist"])
        XCTAssertEqual(Launchctl.bootoutService(domain: "gui/501"), ["bootout", "gui/501/com.orbit.runner"])
        XCTAssertEqual(Launchctl.enable(domain: "gui/501"), ["enable", "gui/501/com.orbit.runner"])
        XCTAssertEqual(Launchctl.kickstartRestart(domain: "gui/501"), ["kickstart", "-k", "gui/501/com.orbit.runner"])
        XCTAssertEqual(Launchctl.kickstartRestart(domain: "user/502"), ["kickstart", "-k", "user/502/com.orbit.runner"])
        XCTAssertEqual(Launchctl.terminate(domain: "gui/501"), ["kill", "SIGTERM", "gui/501/com.orbit.runner"])
    }

    // MARK: where the agent is

    /// `renderLaunchdPlist` for an account with no desktop session (runner-go/service.go), which
    /// `orbit register` writes over SSH: the app has to act on it in the domain it is really in.
    private static let backgroundPlist = """
    <?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
    <plist version="1.0">
    <dict>
      <key>Label</key><string>com.orbit.runner</string>
      <key>LimitLoadToSessionType</key><string>Background</string>
      <key>ProgramArguments</key>
      <array>
        <string>/Users/austin/.orbit/bin/orbit</string>
        <string>run</string>
      </array>
      <key>RunAtLoad</key><true/>
      <key>KeepAlive</key><true/>
    </dict>
    </plist>
    """

    func testAnAgentLimitedToTheBackgroundSessionIsInTheUserDomain() {
        XCTAssertEqual(LaunchdPlist.domain(installed: Self.backgroundPlist, uid: 502), "user/502")
    }

    func testEveryOtherAgentIsInTheGUIDomain() {
        let aqua = LaunchdPlist.make(label: "com.orbit.runner", programPath: "/o/bin/orbit", orbitHome: "/o",
                                     home: "/h", path: "/usr/bin", logPath: "/o/runner.log")
        XCTAssertEqual(LaunchdPlist.domain(installed: aqua, uid: 501), "gui/501")
        XCTAssertEqual(LaunchdPlist.domain(installed: nil, uid: 501), "gui/501", "no service installed")
        XCTAssertEqual(LaunchdPlist.domain(installed: "not a plist", uid: 501), "gui/501")
    }

    func testRunnerStatusLine() {
        XCTAssertEqual(LocalRunnerStatus.line(hasConfig: false, installed: false, status: .notLoaded),
                       "Not set up on this Mac")
        // Enrolled but no plist on disk → genuinely not installed.
        XCTAssertEqual(LocalRunnerStatus.line(hasConfig: true, installed: false, status: .notLoaded),
                       "Service not installed")
        // Installed (plist exists) but not running → "Stopped", not "not installed".
        XCTAssertEqual(LocalRunnerStatus.line(hasConfig: true, installed: true, status: .notLoaded), "Stopped")
        XCTAssertEqual(LocalRunnerStatus.line(hasConfig: true, installed: false,
                       status: ServiceStatus(loaded: true, pid: nil, lastExitCode: 0)), "Stopped")
        XCTAssertEqual(LocalRunnerStatus.line(hasConfig: true, installed: true,
                       status: ServiceStatus(loaded: true, pid: 832, lastExitCode: 0)), "Running · pid 832")
    }

    // MARK: bin path + launchd plist builder + PATH assembly

    func testRunnerBinPath() {
        let p = RunnerPaths.resolve(orbitHome: nil, userHome: "/Users/me")
        XCTAssertEqual(p.binFile.path, "/Users/me/.orbit/bin/orbit")
    }

    func testLaunchdPlistContents() {
        let plist = LaunchdPlist.make(label: "com.orbit.runner", programPath: "/Users/me/.orbit/bin/orbit",
                                      orbitHome: "/Users/me/.orbit", home: "/Users/me",
                                      path: "/usr/local/bin:/usr/bin:/bin", logPath: "/Users/me/.orbit/runner.log")
        XCTAssertTrue(plist.contains("<key>Label</key><string>com.orbit.runner</string>"))
        XCTAssertTrue(plist.contains("<string>/Users/me/.orbit/bin/orbit</string>"))
        XCTAssertTrue(plist.contains("<string>run</string>"))
        XCTAssertTrue(plist.contains("<key>ORBIT_HOME</key><string>/Users/me/.orbit</string>"))
        // Self-update on: the app downloads the runner once at enrollment, the runner keeps it current.
        XCTAssertFalse(plist.contains("ORBIT_NO_SELFUPDATE"))
        XCTAssertTrue(plist.contains("<key>RunAtLoad</key><true/>"))
        XCTAssertTrue(plist.contains("<key>KeepAlive</key><true/>"))
        XCTAssertTrue(plist.contains("<key>ExitTimeOut</key><integer>60</integer>"))
        XCTAssertTrue(plist.contains("<key>StandardOutPath</key><string>/Users/me/.orbit/runner.log</string>"))
    }

    func testLoginPathAssembly() {
        // Empty login PATH → sane default with engine installer & Homebrew dirs prepended.
        let a = LoginPath.assemble(loginPath: nil, home: "/Users/me")
        XCTAssertTrue(a.hasPrefix("/Users/me/.local/bin:/Users/me/.opencode/bin:/Users/me/.kimi-code/bin:/opt/homebrew/bin:/usr/local/bin:"))
        XCTAssertTrue(a.contains("/usr/bin"))
        // Dirs already on the login PATH aren't duplicated; the missing preferred ones are prepended.
        let b = LoginPath.assemble(loginPath: "/opt/homebrew/bin:/usr/bin:/bin", home: "/Users/me")
        XCTAssertEqual(b, "/Users/me/.local/bin:/Users/me/.opencode/bin:/Users/me/.kimi-code/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin")
    }

    // MARK: log tail

    func testLogTail() {
        let text = "l1\nl2\nl3\nl4\n"
        XCTAssertEqual(LogTail.lastLines(text, 2), ["l3", "l4"])
        XCTAssertEqual(LogTail.lastLines(text, 10), ["l1", "l2", "l3", "l4"])
        XCTAssertEqual(LogTail.lastLines("", 5), [])
    }

    func testReadLogTailSeeksFromEndAcrossChunksAndPreservesUTF8() throws {
        let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("orbit-log-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let paths = RunnerPaths(home: dir, plistFile: dir.appendingPathComponent("x.plist"))

        // Missing and empty files both return [].
        XCTAssertEqual(RunnerEnvironment.readLogTail(at: paths, lines: 200), [])
        try Data().write(to: paths.logFile)
        XCTAssertEqual(RunnerEnvironment.readLogTail(at: paths, lines: 200), [])

        // Multi-chunk log (> 200 KiB) returns the exact last 200 lines without dropping or splitting line 0.
        let totalLines = 3_000
        let payload = (1...totalLines).map { i in
            String(format: "2026-12-10T10:00:00Z [runner] line-%05d heartbeat ok payload=0123456789abcdef0123456789abcdef", i)
        }.joined(separator: "\n") + "\n"
        try Data(payload.utf8).write(to: paths.logFile)

        let last200 = RunnerEnvironment.readLogTail(at: paths, lines: 200)
        XCTAssertEqual(last200.count, 200)
        XCTAssertEqual(last200.first, "2026-12-10T10:00:00Z [runner] line-02801 heartbeat ok payload=0123456789abcdef0123456789abcdef")
        XCTAssertEqual(last200.last, "2026-12-10T10:00:00Z [runner] line-03000 heartbeat ok payload=0123456789abcdef0123456789abcdef")

        // CRLF and trailing empty line match LogTail.lastLines.
        let crlf = "first\r\nsecond\r\nthird\r\n\r\n"
        try Data(crlf.utf8).write(to: paths.logFile)
        XCTAssertEqual(RunnerEnvironment.readLogTail(at: paths, lines: 2), LogTail.lastLines(crlf, 2))
        XCTAssertEqual(RunnerEnvironment.readLogTail(at: paths, lines: 2), ["third", ""])

        // Multi-byte UTF-8 (2-byte and 4-byte sequences) split across a tight maxBytes boundary
        // decodes cleanly without returning [].
        let multibyte = String(repeating: "log-café-😀\n", count: 50)
        try Data(multibyte.utf8).write(to: paths.logFile)
        let bounded = RunnerEnvironment.readLogTail(at: paths, lines: 3, maxBytes: 40)
        XCTAssertEqual(bounded.last, "log-café-😀")
        XCTAssertFalse(bounded.isEmpty)

        // Stray invalid UTF-8 byte in runner output must not blank out the entire log tail.
        var dirty = Data([0xFF, 0xFE, 0x0A])
        dirty.append(Data("clean-line-1\nclean-line-2\n".utf8))
        try dirty.write(to: paths.logFile)
        XCTAssertEqual(RunnerEnvironment.readLogTail(at: paths, lines: 2), ["clean-line-1", "clean-line-2"])

        // A single giant line without newlines is bounded by maxBytes.
        let giant = Data(repeating: UInt8(ascii: "x"), count: 100_000)
        try giant.write(to: paths.logFile)
        let capped = RunnerEnvironment.readLogTail(at: paths, lines: 200, maxBytes: 1_024)
        XCTAssertEqual(capped.count, 1)
        XCTAssertEqual(capped[0].count, 1_024)
    }

    // MARK: device enrollment DTOs

    func testDeviceResponsesDecode() throws {
        let start = try JSONDecoder().decode(DeviceStartResponse.self,
            from: Data(#"{"deviceCode":"d1","userCode":"WXYZ","interval":3,"expiresIn":600}"#.utf8))
        XCTAssertEqual(start.userCode, "WXYZ")
        XCTAssertEqual(start.interval, 3)

        let pending = try JSONDecoder().decode(DevicePollResponse.self,
            from: Data(#"{"status":"pending"}"#.utf8))
        XCTAssertEqual(pending.deviceStatus, .pending)
        XCTAssertNil(pending.runnerToken)

        let approved = try JSONDecoder().decode(DevicePollResponse.self,
            from: Data(#"{"status":"approved","runnerId":"r9","runnerToken":"secret","name":"mac"}"#.utf8))
        XCTAssertEqual(approved.deviceStatus, .approved)
        XCTAssertEqual(approved.runnerToken, "secret")

        let denied = try JSONDecoder().decode(DevicePollResponse.self,
            from: Data(#"{"status":"denied"}"#.utf8))
        XCTAssertEqual(denied.deviceStatus, .denied)
        XCTAssertNil(denied.runnerToken)
    }
}
