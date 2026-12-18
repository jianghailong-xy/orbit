import XCTest
@testable import OrbitKit

/// 1:1 Swift parity tests for P1 PI engine (`shared/src/pi-engine.spec.ts`,
/// `shared/src/providerTransport.spec.ts`, `shared/src/permissionSemantics.spec.ts`,
/// and `web/src/lib/piEngine.test.ts`).
final class PiEngineTests: XCTestCase {
    private func key(_ runtime: String?, _ presetSlug: String?, _ baseUrl: String,
                     _ subscriptionToken: Bool = false) -> ProviderEngines.Credential {
        .key(runtime: runtime, presetSlug: presetSlug, baseUrl: baseUrl, subscriptionToken: subscriptionToken)
    }

    func testRegistersPIAsNinthEngineWithDisplayNameAndDefaultModel() {
        XCTAssertEqual(ProviderEngines.all.last, "pi")
        XCTAssertEqual(ProviderEngines.all.count, 9)
        XCTAssertEqual(ProviderEngines.cliName("pi"), "Pi")
        XCTAssertTrue(ProviderEngines.isEngine("pi"))
        for bad in ["PI", "Pi", "pi-cli", "pi-coding-agent", " pi"] {
            XCTAssertFalse(ProviderEngines.isEngine(bad), bad)
        }
        XCTAssertEqual(AgentDefaults.defaultModel(for: "pi"), "")
    }

    /// web `piEngine.test.ts`: "marks Pi's own config as having no API key when the runner says so".
    func testPiOwnConfigWithNoKeyIsFixedByConnectingOne() {
        let keyless = [RunnerEngineHealth(engine: "pi", installed: true, auth: "unknown", piNoKey: true)]
        let row = SessionProviderChoices.piOwnChoice(ChoiceSources(configured: [], engines: keyless))
        XCTAssertEqual(row.unavailable, "No API key")
        XCTAssertEqual(row.fixEngine, SessionProviderChoices.piConnectFix)
        XCTAssertEqual(SessionProviderChoices.fixSuffix(row.fixEngine), " →")

        // Not installed outranks it: that is the first thing to fix.
        let missing = [RunnerEngineHealth(engine: "pi", installed: false, auth: "unknown", piNoKey: true)]
        let absent = SessionProviderChoices.piOwnChoice(ChoiceSources(configured: [], engines: missing))
        XCTAssertEqual(absent.unavailable, "Not installed")
        XCTAssertEqual(absent.fixEngine, "pi")

        let configured = [RunnerEngineHealth(engine: "pi", installed: true, auth: "unknown")]
        XCTAssertNil(SessionProviderChoices.piOwnChoice(ChoiceSources(configured: [], engines: configured)).unavailable)

        let decoded = try? JSONDecoder().decode(RunnerEngineHealth.self,
                                                from: Data(#"{"engine":"pi","installed":true,"auth":"unknown","piNoKey":true}"#.utf8))
        XCTAssertEqual(decoded?.piNoKey, true)
    }

    func testSupportsRunnerLocalPiConfigAndAllFourModelApiDialectsExcludingCursorAndSubscriptionTokens() {
        let own = ProviderEngines.Credential.pi
        XCTAssertEqual(ProviderEngines.credentialEngines(own), ["pi"])
        XCTAssertEqual(ProviderEngines.defaultEngine(of: own), "pi")
        XCTAssertTrue(ProviderEngines.isCompatible("pi", own))
        XCTAssertFalse(ProviderEngines.isCompatible("opencode", own))

        let compatibleKeys: [(ProviderEngines.Credential, String)] = [
            (key("claude", "anthropic", "https://api.anthropic.com"), "claude"),
            (key("claude", "deepseek", "https://api.deepseek.com/anthropic"), "claude"),
            (key("codex", "openai", "https://api.openai.com/v1"), "codex"),
            (key("grok", "xai", "https://api.x.ai/v1"), "grok"),
            (key("kimi", "moonshot", "https://api.moonshot.ai/v1"), "kimi"),
            (key("antigravity", "gemini", "https://generativelanguage.googleapis.com"), "antigravity"),
            (key("dsh", "deepseek-harness", "https://api.deepseek.com/anthropic"), "dsh"),
        ]
        for (credential, expectedDefault) in compatibleKeys {
            XCTAssertTrue(ProviderEngines.credentialEngines(credential).contains("pi"))
            XCTAssertEqual(ProviderEngines.defaultEngine(of: credential), expectedDefault)
            XCTAssertTrue(ProviderEngines.isCompatible("pi", credential))
        }

        let cursorKey = key("cursor", "cursor-api", "https://api2.cursor.sh")
        let subToken = key("claude", "anthropic", "https://api.anthropic.com", true)
        XCTAssertEqual(ProviderEngines.credentialEngines(cursorKey), ["cursor"])
        XCTAssertFalse(ProviderEngines.isCompatible("pi", cursorKey))
        XCTAssertEqual(ProviderEngines.credentialEngines(subToken), ["claude"])
        XCTAssertFalse(ProviderEngines.isCompatible("pi", subToken))

        XCTAssertFalse(ProviderEngines.isCompatible("pi", .login(engine: "claude")))
        XCTAssertFalse(ProviderEngines.isCompatible("pi", .pool(engine: "codex")))
        XCTAssertFalse(ProviderEngines.isCompatible("pi", .opencode))
    }

    func testEnforcesAllSixPermissionModesAvoidsRootRefusalAndDescribesAuto() {
        XCTAssertEqual(PermissionSemanticsTable.piPermissionModes, [
            .default, .acceptEdits, .plan, .auto, .dontAsk, .bypass,
        ])
        XCTAssertEqual(PermissionSemanticsTable.runtimeApprovalSupport("pi"), .full)
        XCTAssertTrue(PermissionSemanticsTable.autoAvailable("pi", model: "any-model"))
        XCTAssertTrue(AgentDefaults.supportsAuto("any-model", engine: "pi", provider: "pi"))

        for runsAsRoot in [nil, false, true] as [Bool?] {
            let bypass = PermissionSemanticsTable.derive(
                "pi", permissionMode: PermissionMode.bypass.rawValue, model: "claude-opus-5", runsAsRoot: runsAsRoot)
            XCTAssertEqual(bypass, PermissionSemantics(
                mode: "bypassPermissions", unapproved: .allow, approvalSupport: .full, honored: true))
        }

        let auto = PermissionSemanticsTable.derive(
            "pi", permissionMode: PermissionMode.auto.rawValue, model: "claude-opus-5", runsAsRoot: true)
        XCTAssertEqual(auto.mode, "auto")
        XCTAssertEqual(auto.unapproved, .allow)
        XCTAssertEqual(auto.approvalSupport, .full)
        XCTAssertTrue(auto.honored)
        XCTAssertTrue(auto.note?.lowercased().contains("sandbox") == true)
        XCTAssertTrue(auto.note?.lowercased().contains("routine classifier") == true)
        XCTAssertTrue(auto.note?.lowercased().contains("approval card") == true)

        XCTAssertEqual(PermissionSemanticsTable.derive("pi", permissionMode: PermissionMode.default.rawValue).unapproved, .ask)
        XCTAssertEqual(PermissionSemanticsTable.derive("pi", permissionMode: PermissionMode.acceptEdits.rawValue).unapproved, .ask)
        XCTAssertEqual(PermissionSemanticsTable.derive("pi", permissionMode: PermissionMode.plan.rawValue).unapproved, .deny)
        XCTAssertEqual(PermissionSemanticsTable.derive("pi", permissionMode: PermissionMode.dontAsk.rawValue).unapproved, .deny)

        let invalid = PermissionSemanticsTable.derive("pi", permissionMode: "not-a-mode")
        XCTAssertEqual(invalid.unapproved, .deny)
        XCTAssertEqual(invalid.approvalSupport, .full)
        XCTAssertFalse(invalid.honored)
        XCTAssertTrue(invalid.shortNote?.contains("unsupported on Pi") == true)

        for mode in PermissionSemanticsTable.piPermissionModes {
            XCTAssertTrue(AgentDefaults.isSupported(mode, engine: "pi"))
            XCTAssertEqual(AgentDefaults.clampPermissionMode(mode, for: "any-model", engine: "pi"), mode)
        }
    }

    func testUsesResidentJsonRpcTransportWithSessionPiSteerV1Gating() {
        XCTAssertEqual(ProviderTransport.transport(for: "pi"), .jsonRpc)
        XCTAssertEqual(ProviderTransport.sessionPiSteerV1, "session-pi-steer-v1")
        XCTAssertTrue(ProviderTransport.runtimeTakesMidTurnSteer("pi"))
        XCTAssertTrue(SteerDelivery.runtimeTakesMidTurnSteer("pi"))

        XCTAssertFalse(ProviderTransport.supportsMidTurnSteer("pi"))
        XCTAssertFalse(ProviderTransport.supportsMidTurnSteer("pi", declaredCapabilities: []))
        XCTAssertFalse(ProviderTransport.supportsMidTurnSteer("pi", declaredCapabilities: [ProviderTransport.sessionCodexSteerV1]))
        XCTAssertTrue(ProviderTransport.supportsMidTurnSteer("pi", declaredCapabilities: [ProviderTransport.sessionPiSteerV1]))
        XCTAssertTrue(ProviderTransport.supportsMidTurnSteer(
            "pi", declaredCapabilities: [" \(ProviderTransport.sessionPiSteerV1.uppercased()) "]))

        XCTAssertFalse(ProviderTransport.supportsTargetBoundCurrentWorkSteer(
            "pi", declaredCapabilities: [ProviderTransport.sessionCurrentWorkRoutingV1]))
        XCTAssertTrue(ProviderTransport.supportsTargetBoundCurrentWorkSteer(
            "pi", declaredCapabilities: [ProviderTransport.sessionCurrentWorkRoutingV1, ProviderTransport.sessionPiSteerV1]))
        XCTAssertFalse(ProviderTransport.supportsSteerWithdraw(
            "pi", declaredCapabilities: [ProviderTransport.sessionPiSteerV1]))
    }

    func testUsesRunnerCatalogForBuiltInPiAndKeyVendorCatalogForByokKeys() {
        let deepseekKey = ConfiguredProvider(
            slug: "deepseek", label: "DeepSeek", runtime: "claude",
            models: [ConfiguredProviderModel(value: "deepseek-flash", label: "DeepSeek V4.1 Flash")],
            defaultModel: "deepseek-flash",
            presetSlug: "deepseek",
            engines: ["claude", "opencode", "dsh", "pi"])
        let cursorKey = ConfiguredProvider(
            slug: "cursor-key", label: "Cursor", runtime: "cursor",
            models: [], presetSlug: "cursor-api", engines: ["cursor"])
        let claudeSubKey = ConfiguredProvider(
            slug: "claude-sub", label: "Claude Subscription", runtime: "claude",
            models: [ConfiguredProviderModel(value: "claude-opus-5", label: "Claude Opus 5")],
            engines: ["claude"])

        XCTAssertEqual(ProviderEngines.engines(ofProvider: "pi", configured: []), ["pi"])
        XCTAssertTrue(AgentDefaults.isProviderIdentityResolved("pi", configuredLoaded: false))

        let catalog = RunnerModelCatalog(pi: [
            RunnerModelInfo(value: "custom-local/local-model", label: "Local Model",
                            reasoningLevels: ["off", "medium", "high"]),
        ])
        let sources = ChoiceSources(
            configured: [deepseekKey, cursorKey, claudeSubKey],
            catalog: catalog)
        let choices = SessionProviderChoices.providers(for: "pi", sources: sources)
        XCTAssertEqual(choices.map(\.slug), ["pi", "deepseek"])
        XCTAssertEqual(choices.first?.kind, .pi)
        XCTAssertEqual(choices.first?.label, "Pi's own config")
        XCTAssertEqual(choices.first?.labelDetail, "~/.pi/agent")
        XCTAssertEqual(SessionProviderChoices.providerValue(choices.first, provider: "pi", automatic: false, accountLabel: nil),
                       "Own config")

        XCTAssertEqual(AgentDefaults.models(engine: "pi", provider: "pi", catalog: catalog, configured: [deepseekKey]),
                       [ModelOption(id: "custom-local/local-model", name: "Local Model")])
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "pi", provider: "pi", catalog: catalog, configured: [deepseekKey]),
                       "custom-local/local-model")
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "pi", provider: "pi", catalog: nil, configured: [deepseekKey]),
                       "")

        XCTAssertEqual(AgentDefaults.models(engine: "pi", provider: "deepseek", catalog: catalog, configured: [deepseekKey]),
                       [ModelOption(id: "deepseek-flash", name: "DeepSeek V4.1 Flash")])
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "pi", provider: "deepseek", catalog: catalog, configured: [deepseekKey]),
                       "deepseek-flash")

        XCTAssertEqual(AgentDefaults.efforts(for: "pi", provider: "pi", model: "custom-local/local-model",
                                             catalog: catalog, configured: [deepseekKey]).map(\.rawValue),
                       ["", "off", "medium", "high"])
        XCTAssertEqual(AgentDefaults.efforts(for: "pi").map(\.rawValue),
                       ["", "off", "minimal", "low", "medium", "high"])
    }
}
