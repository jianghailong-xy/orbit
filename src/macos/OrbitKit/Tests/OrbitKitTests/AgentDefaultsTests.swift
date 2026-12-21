import XCTest
@testable import OrbitKit

/// Provider-aware model and effort data, mirrored from web's src/web/src/lib/agentDefaults.ts.
/// An unknown provider string always behaves like "claude", while each built-in runtime keeps its
/// own model and effort choices.
final class AgentDefaultsTests: XCTestCase {

    private func workspace(engine: String?, provider: String?, model: String?) throws -> Agent {
        var row: [String: Any] = ["id": "w1", "name": "orbit"]
        if let engine { row["lastEngine"] = engine }
        if let provider { row["lastProvider"] = provider }
        if let model { row["lastModel"] = model }
        return try JSONDecoder().decode(Agent.self, from: JSONSerialization.data(withJSONObject: row))
    }

    /// docs/workspace-default-model-design.md: a draft on the workspace's lastEngine/lastProvider starts
    /// on its lastModel; on any other pair, or with no lastModel, on the runner's or the key's default.
    func testNewSessionModelComesFromTheWorkspacesLastModel() throws {
        let catalog = RunnerModelCatalog(claude: nil, codex: [
            RunnerModelInfo(value: "gpt-5.6-sol", label: "GPT-5.6-Sol"),
            RunnerModelInfo(value: "gpt-6.1-sol", label: "GPT-6.1-Sol"),
        ])
        let onCodex = try workspace(engine: "codex", provider: "codex", model: "gpt-6.1-sol")
        XCTAssertEqual(onCodex.lastModel, "gpt-6.1-sol")
        XCTAssertEqual(AgentDefaults.newSessionModel(
            engine: "codex", provider: "codex", workspace: onCodex, fallback: "gpt-5.6-sol",
            catalog: catalog, configured: nil), "gpt-6.1-sol")
        XCTAssertEqual(AgentDefaults.newSessionModel(
            engine: "codex", provider: "codex", workspace: onCodex, fallback: "gpt-5.6-sol",
            catalog: nil, configured: nil), "gpt-6.1-sol")
        // Another engine or provider than the one it last ran on: that pair's default.
        XCTAssertEqual(AgentDefaults.newSessionModel(
            engine: "claude", provider: "claude", workspace: onCodex, fallback: "claude-opus-5",
            catalog: catalog, configured: nil), "claude-opus-5")
        // No lastModel (an older server, or a session on its default), and no workspace: the default.
        XCTAssertEqual(AgentDefaults.newSessionModel(
            engine: "codex", provider: "codex", workspace: try workspace(engine: "codex", provider: "codex", model: nil),
            fallback: "gpt-5.6-sol", catalog: catalog, configured: nil), "gpt-5.6-sol")
        XCTAssertEqual(AgentDefaults.newSessionModel(
            engine: "codex", provider: "codex", workspace: nil, fallback: "gpt-5.6-sol",
            catalog: catalog, configured: nil), "gpt-5.6-sol")
        // A lastModel the runner has retired drops out to the default, as a retired pin does at dispatch.
        XCTAssertEqual(AgentDefaults.newSessionModel(
            engine: "codex", provider: "codex", workspace: try workspace(engine: "codex", provider: "codex", model: "gpt-retired"),
            fallback: "gpt-5.6-sol", catalog: catalog, configured: nil), "gpt-5.6-sol")
        // OpenCode's empty model is a choice, kept.
        XCTAssertEqual(AgentDefaults.newSessionModel(
            engine: "opencode", provider: "opencode", workspace: try workspace(engine: "opencode", provider: "opencode", model: ""),
            fallback: "some/model", catalog: nil, configured: nil), "")
    }

    func testModelsForProvider() {
        // Codex models come exclusively from the runner catalog; no static fallback.
        let codex = AgentDefaults.models(for: "codex").map(\.id)
        XCTAssertEqual(codex, [])
        // With a catalog, codex models are returned.
        let catalog = RunnerModelCatalog(
            claude: nil,
            codex: [RunnerModelInfo(value: "gpt-5.6-sol", label: "GPT-5.6-Sol", priority: nil,
                                    contextWindow: nil, reasoningLevels: nil,
                                    defaultReasoningLevel: nil, serviceTiers: nil)])
        let codexFromCatalog = AgentDefaults.models(for: "codex", catalog: catalog).map(\.id)
        XCTAssertEqual(codexFromCatalog, ["gpt-5.6-sol"])

        // Claude models also come exclusively from the runner catalog; no static fallback.
        let claude = AgentDefaults.models(for: "claude").map(\.id)
        XCTAssertEqual(claude, [])
        let claudeCatalog = RunnerModelCatalog(
            claude: [RunnerModelInfo(value: "claude-opus-5", label: "Opus 5", priority: nil,
                                     contextWindow: nil, reasoningLevels: nil,
                                     defaultReasoningLevel: nil, serviceTiers: nil)],
            codex: nil)
        let claudeFromCatalog = AgentDefaults.models(for: "claude", catalog: claudeCatalog).map(\.id)
        XCTAssertEqual(claudeFromCatalog, ["claude-opus-5"])

        // Managed Kimi is the one provider the catalog never reports, so its list stays static.
        let kimi = AgentDefaults.models(for: "kimi")
        XCTAssertEqual(kimi.map(\.id), ["kimi-code/kimi-for-coding"])
        XCTAssertEqual(kimi.map(\.name), ["Kimi for Coding"])

        XCTAssertEqual(AgentDefaults.models(for: "opencode").map(\.id), [""])
        XCTAssertEqual(AgentDefaults.models(for: "opencode").map(\.name), ["Managed by OpenCode"])

        // Unknown provider returns empty (no static list to fall back to).
        XCTAssertEqual(AgentDefaults.models(for: "gemini").map(\.id), [])
    }

    func testDefaultModelForProvider() {
        XCTAssertEqual(AgentDefaults.defaultModel(for: "codex"), "gpt-5.6-sol")
        XCTAssertEqual(AgentDefaults.defaultModel(for: "claude"), "claude-opus-5")
        XCTAssertEqual(AgentDefaults.defaultModel(for: "kimi"), "kimi-code/kimi-for-coding")
        XCTAssertEqual(AgentDefaults.defaultModel(for: "opencode"), "")
        XCTAssertEqual(AgentDefaults.defaultModel(for: "gemini"), AgentDefaults.defaultModelID)
    }

    func testFriendlyNameSpansProviders() {
        // Claude/Codex ids render as raw ids without a catalog (no static fallback for them);
        // managed Kimi's single model keeps its static label.
        XCTAssertEqual(AgentDefaults.friendlyName("gpt-5.6-sol"), "gpt-5.6-sol")
        XCTAssertEqual(AgentDefaults.friendlyName("claude-opus-5"), "claude-opus-5")
        XCTAssertEqual(AgentDefaults.friendlyName("kimi-code/kimi-for-coding"), "Kimi for Coding")
        // With a catalog, model ids get their friendly names from the catalog.
        let catalog = RunnerModelCatalog(
            claude: [RunnerModelInfo(value: "claude-opus-5", label: "Opus 5", priority: nil,
                                     contextWindow: nil, reasoningLevels: nil,
                                     defaultReasoningLevel: nil, serviceTiers: nil)],
            codex: [RunnerModelInfo(value: "gpt-5.6-sol", label: "GPT-5.6-Sol", priority: nil,
                                    contextWindow: nil, reasoningLevels: nil,
                                    defaultReasoningLevel: nil, serviceTiers: nil)])
        XCTAssertEqual(AgentDefaults.friendlyName("gpt-5.6-sol", catalog: catalog), "GPT-5.6-Sol")
        XCTAssertEqual(AgentDefaults.friendlyName("claude-opus-5", catalog: catalog), "Opus 5")
        XCTAssertEqual(AgentDefaults.friendlyName(""), "Managed by OpenCode")
        // Unknown ids (incl. non-current models like claude-opus-4-8) fall back to the raw string.
        XCTAssertEqual(AgentDefaults.friendlyName("unknown-model"), "unknown-model")
    }

    func testProviderOptions() {
        XCTAssertEqual(AgentDefaults.providers.map(\.id),
                       ["claude", "codex", "kimi", "opencode", "antigravity"])
        XCTAssertEqual(AgentDefaults.providers.map(\.name),
                       ["Claude", "Codex", "Kimi", "OpenCode", "Antigravity"])
    }

    func testEffortsForProvider() {
        XCTAssertEqual(AgentDefaults.efforts(for: "claude"),
                       [.default, .low, .medium, .high, .xhigh, .max, .ultra])
        XCTAssertEqual(AgentDefaults.efforts(for: "codex"),
                       [.default, .minimal, .low, .medium, .high, .xhigh, .max, .ultra])
        XCTAssertEqual(AgentDefaults.efforts(for: "kimi"),
                       [.default, .low, .high, .max])
        XCTAssertEqual(AgentDefaults.efforts(for: "opencode"),
                       [.default, .minimal, .low, .medium, .high, .xhigh, .max])

        // The whole point: neither provider is offered a value it rejects.
        XCTAssertFalse(AgentDefaults.efforts(for: "claude").contains(.minimal))
        XCTAssertTrue(AgentDefaults.efforts(for: "codex").contains(.ultra))
        // Claude Code's ultracode.
        XCTAssertTrue(AgentDefaults.efforts(for: "claude").contains(.ultra))
        XCTAssertFalse(AgentDefaults.efforts(for: "kimi").contains(.minimal))

        XCTAssertEqual(AgentDefaults.efforts(for: "gemini"), AgentDefaults.efforts(for: "claude"))
    }

    func testEffortLabelsAndRawValues() {
        XCTAssertEqual(Effort.minimal.rawValue, "minimal")
        XCTAssertEqual(Effort.minimal.label, "Minimal")
        XCTAssertEqual(Effort.ultra.rawValue, "ultra")
        XCTAssertEqual(Effort.ultra.label, "Ultra")
    }

    func testEffortNormalizationForProvider() {
        XCTAssertEqual(AgentDefaults.normalizeEffort(.max, for: "codex"), .max)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.ultra, for: "codex"), .ultra)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.high, for: "codex"), .high)

        XCTAssertEqual(AgentDefaults.normalizeEffort(.minimal, for: "kimi"), .low)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.medium, for: "kimi"), .high)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.xhigh, for: "kimi"), .max)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.default, for: "kimi"), .default)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.low, for: "kimi"), .low)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.high, for: "kimi"), .high)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.max, for: "kimi"), .max)

        XCTAssertEqual(AgentDefaults.normalizeEffort(.xhigh, for: "claude"), .xhigh)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.medium, for: "deepseek"), .medium)
    }

    func testCodexEffortsComeFromSelectedModelCatalog() {
        let catalog = RunnerModelCatalog(codex: [
            RunnerModelInfo(value: "gpt-5.6-sol", label: "GPT-5.6-Sol", priority: nil,
                            contextWindow: nil,
                            reasoningLevels: ["low", "medium", "high", "xhigh", "max", "ultra"],
                            defaultReasoningLevel: "low", serviceTiers: nil),
        ])

        XCTAssertEqual(
            AgentDefaults.efforts(for: "codex", model: "gpt-5.6-sol", catalog: catalog),
            [.default, .low, .medium, .high, .xhigh, .max, .ultra])
        XCTAssertTrue(AgentDefaults.supportsEffort(.ultra, for: "codex",
                                                   model: "gpt-5.6-sol", catalog: catalog))
        XCTAssertFalse(AgentDefaults.supportsEffort(.minimal, for: "codex",
                                                    model: "gpt-5.6-sol", catalog: catalog))
        XCTAssertEqual(AgentDefaults.normalizedEffort(.max, for: "codex",
                                                      model: "gpt-5.6-sol", catalog: catalog), .max)
        XCTAssertEqual(AgentDefaults.normalizedEffort(.minimal, for: "codex",
                                                      model: "gpt-5.6-sol", catalog: catalog), .default)
    }

    func testNewSessionEffortPrefersAccountLastPickOverLegacyWorkspaceDefault() {
        let catalog = RunnerModelCatalog(codex: [
            RunnerModelInfo(value: "gpt-5.6-sol", label: "GPT-5.6-Sol", priority: nil,
                            contextWindow: nil,
                            reasoningLevels: ["low", "medium", "high", "xhigh", "max", "ultra"],
                            defaultReasoningLevel: "low", serviceTiers: nil),
        ])

        XCTAssertEqual(
            AgentDefaults.newSessionEffort(
                accountDefault: "ultra", legacyWorkspaceDefault: "max",
                for: "codex", model: "gpt-5.6-sol", catalog: catalog),
            .ultra)
        XCTAssertEqual(
            AgentDefaults.newSessionEffort(
                accountDefault: "", legacyWorkspaceDefault: "max",
                for: "codex", model: "gpt-5.6-sol", catalog: catalog),
            .default,
            "an explicit account Default must not fall through to the legacy workspace Max")
        XCTAssertEqual(
            AgentDefaults.newSessionEffort(
                accountDefault: nil, legacyWorkspaceDefault: "max",
                for: "codex", model: "gpt-5.6-sol", catalog: catalog),
            .max,
            "accounts without the preference retain the legacy workspace default")
    }

    /// The seed a session runs under when nobody said. Mirrors the server's `resolvePermissionMode`
    /// (apiserver/src/common/permission-mode.ts): session intent, else the ACCOUNT default, else
    /// Auto. Never the workspace — migration 0094 dropped that column, and reading the field the
    /// wire still carries (always nil now) is what pinned every new session to "Don't Ask".
    func testResolvePermissionMode() {
        XCTAssertEqual(AgentDefaults.defaultPermissionMode, .auto)

        // No stored mode anywhere: the floor, not `.default` and not `.dontAsk`.
        XCTAssertEqual(AgentDefaults.resolvePermissionMode(session: nil, accountDefault: nil), .auto)
        // The account default fills in for a session that stores none (task- or MCP-created).
        XCTAssertEqual(
            AgentDefaults.resolvePermissionMode(session: nil, accountDefault: "plan"), .plan)
        // A stored session mode wins over the account default.
        XCTAssertEqual(
            AgentDefaults.resolvePermissionMode(session: "acceptEdits", accountDefault: "plan"),
            .acceptEdits)
        // A value neither side understands falls through rather than reaching a runtime that
        // cannot honour it — the server does the same.
        XCTAssertEqual(
            AgentDefaults.resolvePermissionMode(session: nil, accountDefault: "sudo-everything"),
            .auto)
        XCTAssertEqual(
            AgentDefaults.resolvePermissionMode(session: "sudo-everything", accountDefault: "plan"),
            .plan)
    }

    /// A runner deployed as root cannot run Bypass: claude prints "--dangerously-skip-permissions
    /// cannot be used with root/sudo privileges" and exits inside its own startup, so the session
    /// dies on its first turn having produced nothing. Mirrors `permissionModeAvailableOnRunner`
    /// in shared/permissionSemantics.ts — the composer's Mode menu greys the row out from here.
    func testRootRunnerWithdrawsOnlyBypass() {
        XCTAssertFalse(AgentDefaults.isRunnable(.bypass, runsAsRoot: true))
        XCTAssertTrue(AgentDefaults.isRunnable(.bypass, runsAsRoot: false))
        // Verified against claude 2.1.233 as uid 0: every other mode reaches its system/init
        // message, so withdrawing any of them would remove a mode that works.
        for mode in [PermissionMode.default, .plan, .acceptEdits, .auto, .dontAsk] {
            XCTAssertTrue(AgentDefaults.isRunnable(mode, runsAsRoot: true))
        }
        // Not reported (older server or older runner) claims nothing, so nothing is withdrawn.
        XCTAssertTrue(AgentDefaults.isRunnable(.bypass, runsAsRoot: nil))
    }

    func testAutoPermissionModeCapabilityAndClamp() {
        XCTAssertTrue(AgentDefaults.supportsAuto("claude-opus-5"))
        XCTAssertTrue(AgentDefaults.supportsAuto("claude-fable-5"))
        XCTAssertTrue(AgentDefaults.supportsAuto("claude-sonnet-5"))
        // The current models too: without them a session whose runner had not answered lost Auto to Default.
        for model in ["claude-fable-5-2", "claude-sonnet-5-5", "claude-haiku-5-5"] {
            XCTAssertTrue(AgentDefaults.supportsAuto(model), model)
        }
        XCTAssertTrue(AgentDefaults.supportsAuto(
            "kimi-code/kimi-for-coding", engine: "kimi", provider: "kimi"))
        XCTAssertTrue(AgentDefaults.supportsAuto("local-kimi-alias", engine: "kimi", provider: "kimi"))
        XCTAssertFalse(AgentDefaults.supportsAuto("claude-haiku-4-5"))
        XCTAssertFalse(AgentDefaults.supportsAuto("gpt-5.6-sol"))
        XCTAssertFalse(AgentDefaults.supportsAuto("custom-model"))
        // Only Claude gates Auto per model. Codex has it as `on-request`, so the same model id
        // that is refused on the Claude runtime is accepted on its own.
        XCTAssertTrue(AgentDefaults.supportsAuto("gpt-5.6-sol", engine: "codex", provider: "codex"))
        XCTAssertTrue(AgentDefaults.supportsAuto("", engine: "opencode", provider: "opencode"))

        XCTAssertEqual(AgentDefaults.clampPermissionMode(.auto, for: "claude-haiku-4-5"),
                       .default)
        XCTAssertEqual(AgentDefaults.clampPermissionMode(.auto, for: "gpt-5.6-sol"), .default)
        XCTAssertEqual(
            AgentDefaults.clampPermissionMode(.auto, for: "gpt-5.6-sol", engine: "codex", provider: "codex"), .auto)
        XCTAssertEqual(AgentDefaults.clampPermissionMode(.auto, for: "claude-opus-5"), .auto)
        XCTAssertEqual(AgentDefaults.clampPermissionMode(.plan, for: "gpt-5.6-sol"), .plan)

        // A key on Kimi Code gets Kimi's engine-wide Auto, whatever its model alias is — same as
        // web's supportsAuto parity case: the engine decides, not the key.
        let configured = [ConfiguredProvider(
            slug: "local-kimi", label: "Local Kimi", runtime: "kimi")]
        XCTAssertTrue(AgentDefaults.supportsAuto(
            "any-alias", engine: "kimi", provider: "local-kimi", configured: configured))

        // A configured provider on the Claude runtime owns its model space: the static Claude
        // allow-list can't cover vendor ids (e.g. DeepSeek), so the CLI decides for itself.
        XCTAssertTrue(AgentDefaults.supportsAuto(
            "deepseek-v4-pro", provider: "deepseek", configured: [deepseek]))
        XCTAssertEqual(AgentDefaults.clampPermissionMode(
            .auto, for: "deepseek-v4-pro", engine: "claude", provider: "deepseek", configured: [deepseek]), .auto)
    }

    /// Auto follows the CLI installed on the machine that will run the session, exactly as the
    /// model list, the context window and the effort levels already do. The static set is what
    /// answers only where that machine has not: when Opus 5.5 shipped, its runner reported it and
    /// could run Auto on it, and the composer still offered Default alone — no error, just a mode
    /// that stopped existing. Web parity: workspaceDefaults' supportsAuto case of the same name.
    func testAutoComesFromTheAssignedRunnersCatalog() {
        let catalog = RunnerModelCatalog(claude: [
            RunnerModelInfo(value: "claude-opus-5-5", label: "Opus 5.5",
                            permissionModes: ["default", "auto"]),
            RunnerModelInfo(value: "claude-opus-5", label: "Opus 5",
                            permissionModes: ["default", "plan"]),
        ])
        XCTAssertTrue(AgentDefaults.supportsAuto("claude-opus-5-5", catalog: catalog))
        XCTAssertEqual(
            AgentDefaults.clampPermissionMode(.auto, for: "claude-opus-5-5", catalog: catalog),
            .auto)

        // A row that withholds Auto wins over the fallback set, which still lists Opus 5. The
        // set can fill a silence; it can never contradict an answer.
        XCTAssertFalse(AgentDefaults.supportsAuto("claude-opus-5", catalog: catalog))
        XCTAssertEqual(
            AgentDefaults.clampPermissionMode(.auto, for: "claude-opus-5", catalog: catalog),
            .default)

        // Silence in its shapes — no catalog, no row for this model, a row from a runner too old
        // to report the modes — all keep the fallback answer. "We don't know" is not "no".
        let stale = RunnerModelCatalog(claude: [
            RunnerModelInfo(value: "claude-sonnet-5", label: "Sonnet 5"),
        ])
        for candidate in [nil, stale] as [RunnerModelCatalog?] {
            XCTAssertTrue(AgentDefaults.supportsAuto("claude-sonnet-5", catalog: candidate))
            XCTAssertFalse(AgentDefaults.supportsAuto("claude-haiku-4-5", catalog: candidate))
        }

        // The catalog is keyed by runtime: Codex's row for a same-named model says nothing about
        // what Claude Code would do with it.
        let codexRows = RunnerModelCatalog(codex: [
            RunnerModelInfo(value: "claude-opus-9", label: "x", permissionModes: ["auto"]),
        ])
        XCTAssertFalse(AgentDefaults.supportsAuto("claude-opus-9", catalog: codexRows))

        // A configured provider's model space stays vendor-defined; neither source polices it.
        XCTAssertTrue(AgentDefaults.supportsAuto(
            "claude-opus-5", provider: "deepseek", configured: [deepseek], catalog: catalog))
    }

    /// Fast mode is a lane the runner's CLI either has for a model or does not, and the catalogue
    /// row is what answers: the static table fills a silence the same way the Auto set does, and
    /// can no more contradict a row than that one can. Web parity: `fastModeAvailable` in
    /// `src/shared/src/models.ts`, which is also what the server polices dispatch with.
    func testFastModeComesFromTheAssignedRunnersCatalog() {
        let catalog = RunnerModelCatalog(claude: [
            RunnerModelInfo(value: "claude-opus-5-5", label: "Opus 5.5", fastMode: true),
            RunnerModelInfo(value: "claude-opus-5", label: "Opus 5", fastMode: false),
        ])
        XCTAssertTrue(AgentDefaults.fastModeAvailable(
            runtime: "claude", model: "claude-opus-5-5", catalog: catalog))
        // A row that says no wins over the fallback table, which still lists Opus 5.
        XCTAssertFalse(AgentDefaults.fastModeAvailable(
            runtime: "claude", model: "claude-opus-5", catalog: catalog))

        // Silence in its shapes — no catalog, no row for this model, a row from a runner too old
        // to answer — keeps the table's answer for the models it names, and no for the rest: a
        // lane nobody reported is not a lane this composer may offer.
        let stale = RunnerModelCatalog(claude: [
            RunnerModelInfo(value: "claude-sonnet-5", label: "Sonnet 5"),
        ])
        for candidate in [nil, stale] as [RunnerModelCatalog?] {
            XCTAssertTrue(AgentDefaults.fastModeAvailable(
                runtime: "claude", model: "claude-opus-4-8", catalog: candidate))
            XCTAssertFalse(AgentDefaults.fastModeAvailable(
                runtime: "claude", model: "claude-sonnet-5", catalog: candidate))
        }

        // Codex's lane is its priority service tier, and a catalogue that does not advertise it
        // means no rather than "try anyway": codex drops an unadvertised tier without a word.
        let codex = RunnerModelCatalog(codex: [
            RunnerModelInfo(value: "gpt-5.2-codex", label: "GPT-5.2 Codex", serviceTiers: ["priority"]),
            RunnerModelInfo(value: "gpt-5.1-codex", label: "GPT-5.1 Codex", serviceTiers: ["flex"]),
            RunnerModelInfo(value: "gpt-5-codex", label: "GPT-5 Codex"),
        ])
        XCTAssertTrue(AgentDefaults.fastModeAvailable(
            runtime: "codex", model: "gpt-5.2-codex", catalog: codex))
        XCTAssertFalse(AgentDefaults.fastModeAvailable(
            runtime: "codex", model: "gpt-5.1-codex", catalog: codex))
        XCTAssertFalse(AgentDefaults.fastModeAvailable(
            runtime: "codex", model: "gpt-5-codex", catalog: codex))

        // The catalogue is keyed by runtime, so a Claude row says nothing about a Codex session;
        // and the two runtimes with no fast lane of their own never get one from it.
        XCTAssertFalse(AgentDefaults.fastModeAvailable(
            runtime: "codex", model: "claude-opus-5-5", catalog: catalog))
        XCTAssertFalse(AgentDefaults.fastModeAvailable(
            runtime: "kimi", model: "claude-opus-5-5", catalog: catalog))
        XCTAssertFalse(AgentDefaults.fastModeAvailable(
            runtime: "opencode", model: "claude-opus-5-5", catalog: codex))
    }

    // MARK: configured providers (control-plane custom slugs — GET /api/providers)

    private let deepseek = ConfiguredProvider(
        slug: "deepseek", label: "DeepSeek", runtime: "claude",
        models: [
            ConfiguredProviderModel(value: "deepseek-v4-pro", label: "DeepSeek V4 Pro", contextWindow: 128_000),
            ConfiguredProviderModel(value: "deepseek-v4-lite", label: "DeepSeek V4 Lite"),
        ],
        defaultModel: "deepseek-v4-pro")

    func testModelsForConfiguredProvider() {
        let models = AgentDefaults.models(engine: "claude", provider: "deepseek", catalog: nil, configured: [deepseek])
        XCTAssertEqual(models.map(\.id), ["deepseek-v4-pro", "deepseek-v4-lite"])
        XCTAssertEqual(models.map(\.name), ["DeepSeek V4 Pro", "DeepSeek V4 Lite"])

        // A built-in slug never resolves to a configured provider — returns empty (no static fallback).
        XCTAssertEqual(AgentDefaults.models(engine: "claude", provider: "claude", catalog: nil, configured: [deepseek]).map(\.id), [])
        // An unconfigured slug also returns empty (no static fallback).
        XCTAssertEqual(AgentDefaults.models(engine: "claude", provider: "gemini", catalog: nil, configured: [deepseek]).map(\.id), [])
        // A configured provider with no usable models also returns empty.
        let empty = ConfiguredProvider(slug: "hollow", label: "Hollow")
        XCTAssertEqual(AgentDefaults.models(engine: "claude", provider: "hollow", catalog: nil, configured: [empty]).map(\.id), [])
    }

    func testDefaultModelForConfiguredProvider() {
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "claude", provider: "deepseek", catalog: nil, configured: [deepseek]),
                       "deepseek-v4-pro")
        // No declared default → the provider's first model.
        let noDefault = ConfiguredProvider(slug: "deepseek", label: "DeepSeek",
                                           models: deepseek.models, defaultModel: nil)
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "claude", provider: "deepseek", catalog: nil, configured: [noDefault]),
                       "deepseek-v4-pro")
        // Not configured at all → identical to the existing catalog overload's fallback.
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "claude", provider: "deepseek", catalog: nil, configured: []),
                       AgentDefaults.defaultModel(for: "deepseek", catalog: nil))

        // An empty custom model space names no model at all — not the static default of the runtime it
        // borrows, which its endpoint does not serve: the composer says No models configured instead
        // (docs/mocks/provider-key-no-models).
        let codexBacked = ConfiguredProvider(slug: "internal-codex", label: "Internal Codex",
                                             runtime: "codex", models: [], defaultModel: nil)
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "codex", provider: "internal-codex", catalog: nil, configured: [codexBacked]), "")
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "codex", provider: "internal-codex", catalog: nil, configured: [codexBacked],
            runtimeDefaults: ["codex": "runner-codex-default"]), "")
    }

    // MARK: modelsFromRuntime — a BYOK provider on the runtime CLI's own endpoint (Anthropic key)

    /// The stored `models`/`defaultModel` are the preset fallback the server ships; the runner's
    /// live probe leads. Mirrors the Anthropic preset (stale Opus 4.8 default) so the picker must
    /// resolve to the same live catalog as the built-in Claude engine, not this list.
    private let anthropicKey = ConfiguredProvider(
        slug: "anthropic", label: "Anthropic (Claude)", runtime: "claude",
        models: [
            ConfiguredProviderModel(value: "claude-opus-4-8", label: "Claude Opus 4.8"),
            ConfiguredProviderModel(value: "claude-sonnet-5", label: "Claude Sonnet 5"),
            ConfiguredProviderModel(value: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5"),
        ],
        defaultModel: "claude-opus-4-8", modelsFromRuntime: true)

    private let liveClaudeCatalog = RunnerModelCatalog(
        claude: [
            RunnerModelInfo(value: "claude-opus-5", label: "Opus 5", priority: nil,
                            contextWindow: nil, reasoningLevels: nil,
                            defaultReasoningLevel: nil, serviceTiers: nil),
            RunnerModelInfo(value: "claude-sonnet-5", label: "Sonnet 5", priority: nil,
                            contextWindow: nil, reasoningLevels: nil,
                            defaultReasoningLevel: nil, serviceTiers: nil),
        ],
        codex: nil)

    func testModelsFromRuntimeProviderFollowsLiveCatalog() {
        // The BYOK Claude provider's picker follows the runner catalog, matching the built-in engine
        // exactly — not the stale preset list it was seeded with.
        let models = AgentDefaults.models(engine: "claude", provider: "anthropic", catalog: liveClaudeCatalog,
                                          configured: [anthropicKey])
        XCTAssertEqual(models.map(\.id), ["claude-opus-5", "claude-sonnet-5"])
        XCTAssertEqual(models, AgentDefaults.models(engine: "claude", provider: "claude", catalog: liveClaudeCatalog,
                                                    configured: [anthropicKey]))
        // Its default follows the catalog's first model too, not the stale preset default.
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "claude", provider: "anthropic", catalog: liveClaudeCatalog,
                                                  configured: [anthropicKey]), "claude-opus-5")

        // With no catalog (offline, or the runner's probe hasn't landed) it falls back to the
        // stored preset list and default.
        XCTAssertEqual(
            AgentDefaults.models(engine: "claude", provider: "anthropic", catalog: nil, configured: [anthropicKey]).map(\.id),
            ["claude-opus-4-8", "claude-sonnet-5", "claude-haiku-4-5-20251001"])
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "claude", provider: "anthropic", catalog: nil,
                                                  configured: [anthropicKey]), "claude-opus-4-8")
    }

    /// Both lists can name the same id, differently: the server's preset fallback ships
    /// "Claude Opus 5" while the CLI's own catalogue reports "Opus 5". The pill must read what the
    /// menu it opens offers — the live catalogue for a runtime-led row (web parity).
    func testFriendlyNameFollowsTheProvidersOwnOptionList() {
        let anthropicOpus5 = ConfiguredProvider(
            slug: "anthropic", label: "Anthropic (Claude)", runtime: "claude",
            models: [ConfiguredProviderModel(value: "claude-opus-5", label: "Claude Opus 5")],
            defaultModel: "claude-opus-5", modelsFromRuntime: true)
        XCTAssertEqual(AgentDefaults.friendlyName("claude-opus-5", engine: "claude", provider: "anthropic",
                                                  catalog: liveClaudeCatalog,
                                                  configured: [anthropicOpus5]), "Opus 5")
        // The built-in engine has always read the catalogue; the BYOK row now agrees with it.
        XCTAssertEqual(AgentDefaults.friendlyName("claude-opus-5", engine: "claude", provider: "claude",
                                                  catalog: liveClaudeCatalog,
                                                  configured: [anthropicOpus5]), "Opus 5")
        // No catalogue yet: the row's own list is all there is, so its label stands.
        XCTAssertEqual(AgentDefaults.friendlyName("claude-opus-5", engine: "claude", provider: "anthropic", catalog: nil,
                                                  configured: [anthropicOpus5]), "Claude Opus 5")
        // A third-party vendor is not runtime-led — only its row knows what its endpoint serves.
        XCTAssertEqual(AgentDefaults.friendlyName("deepseek-v4-pro", engine: "claude", provider: "deepseek",
                                                  catalog: liveClaudeCatalog,
                                                  configured: [deepseek]), "DeepSeek V4 Pro")
        // A model the list doesn't offer keeps the id-based lookup rather than rendering raw.
        XCTAssertEqual(AgentDefaults.friendlyName("claude-sonnet-5", engine: "claude", provider: "deepseek",
                                                  catalog: liveClaudeCatalog,
                                                  configured: [deepseek]), "Sonnet 5")
    }

    /// A signed-out Mac mini's runner reported no Claude list, and the chip read `claude-opus-5-5`: a
    /// Claude id nothing lists reads as Claude Code names it (web `claudeModelName`).
    func testFriendlyNameNamesAClaudeIdNothingLists() {
        XCTAssertEqual(AgentDefaults.friendlyName("claude-opus-5-5", engine: "claude", provider: "claude",
                                                  catalog: nil, configured: nil), "Opus 5.5")
        XCTAssertEqual(AgentDefaults.claudeModelName("claude-opus-5"), "Opus 5")
        XCTAssertEqual(AgentDefaults.claudeModelName("claude-haiku-4-5"), "Haiku 4.5")
        for id in ["opus", "opus[1m]", "claude-sonnet-4-5-20250929", "deepseek-flash", ""] {
            XCTAssertEqual(AgentDefaults.claudeModelName(id), id)
        }
        // Another engine's id is not Claude's to name.
        XCTAssertEqual(AgentDefaults.friendlyName("claude-opus-5-5", engine: "codex", provider: "codex",
                                                  catalog: nil, configured: nil), "claude-opus-5-5")
    }

    func testModelsFromRuntimeProviderPrefersHeartbeatDefault() {
        // effectiveDefaultModel precedence: heartbeat default → live catalog first → preset default.
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "claude", provider: "anthropic", catalog: liveClaudeCatalog, configured: [anthropicKey],
            runtimeDefaults: ["claude": "claude-sonnet-5"]), "claude-sonnet-5")
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "claude", provider: "anthropic", catalog: liveClaudeCatalog, configured: [anthropicKey],
            runtimeDefaults: [:]), "claude-opus-5")
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "claude", provider: "anthropic", catalog: nil, configured: [anthropicKey],
            runtimeDefaults: nil), "claude-opus-4-8")
    }

    /// A third-party Anthropic-compatible vendor (DeepSeek) is NOT modelsFromRuntime: the runner's
    /// Claude probe says nothing about what DeepSeek serves, so it keeps its own maintained list.
    func testThirdPartyClaudeVendorKeepsOwnListDespiteCatalog() {
        XCTAssertEqual(
            AgentDefaults.models(engine: "claude", provider: "deepseek", catalog: liveClaudeCatalog,
                                 configured: [deepseek]).map(\.id),
            ["deepseek-v4-pro", "deepseek-v4-lite"])
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "claude", provider: "deepseek", catalog: liveClaudeCatalog,
                                                  configured: [deepseek]), "deepseek-v4-pro")
    }

    // MARK: retired pins — a stored model the Runtime no longer offers

    func testLivePinDropsAModelTheRuntimeNoLongerOffers() {
        // The reported symptom: a session left on last generation's Opus. The catalog no longer
        // lists it, so the pill must re-resolve rather than show an id nobody can select back.
        XCTAssertNil(AgentDefaults.livePin("claude-opus-4-8", engine: "claude", provider: "claude",
                                           catalog: liveClaudeCatalog, configured: nil,
                                           runtimeDefaults: nil))
        XCTAssertEqual(AgentDefaults.livePin("claude-opus-5", engine: "claude", provider: "claude",
                                             catalog: liveClaudeCatalog, configured: nil,
                                             runtimeDefaults: nil), "claude-opus-5")
        // A BYOK vendor on the CLI's own endpoint is judged against the same catalog.
        XCTAssertNil(AgentDefaults.livePin("claude-opus-4-8", engine: "claude", provider: "anthropic",
                                           catalog: liveClaudeCatalog, configured: [anthropicKey],
                                           runtimeDefaults: nil))
    }

    func testLivePinKeepsEveryPinTheCatalogCannotSpeakFor() {
        // No catalog reported → nothing can be retired.
        XCTAssertEqual(AgentDefaults.livePin("claude-opus-4-8", engine: "claude", provider: "claude", catalog: nil,
                                             configured: nil, runtimeDefaults: nil),
                       "claude-opus-4-8")
        // The Runtime's own reported default (an alias, a gateway id) is current by definition.
        XCTAssertEqual(AgentDefaults.livePin("opus", engine: "claude", provider: "claude", catalog: liveClaudeCatalog,
                                             configured: nil, runtimeDefaults: ["claude": "opus"]),
                       "opus")
        // A third-party vendor keeps its own list — the runner's Claude probe says nothing about it.
        XCTAssertEqual(AgentDefaults.livePin("deepseek-v3", engine: "claude", provider: "deepseek",
                                             catalog: liveClaudeCatalog, configured: [deepseek],
                                             runtimeDefaults: nil), "deepseek-v3")
        // OpenCode owns model selection, and its empty sentinel is a choice.
        XCTAssertEqual(AgentDefaults.livePin("anthropic/claude-sonnet-4", engine: "opencode", provider: "opencode",
                                             catalog: liveClaudeCatalog, configured: nil,
                                             runtimeDefaults: nil), "anthropic/claude-sonnet-4")
        XCTAssertEqual(AgentDefaults.livePin("", engine: "opencode", provider: "opencode", catalog: liveClaudeCatalog,
                                             configured: nil, runtimeDefaults: nil), "")
        // A model-less session stays model-less.
        XCTAssertNil(AgentDefaults.livePin(nil, engine: "claude", provider: "claude", catalog: liveClaudeCatalog,
                                           configured: nil, runtimeDefaults: nil))
    }

    func testEffectiveDefaultModelUsesRuntimeThenCatalogThenStatic() {
        let catalog = RunnerModelCatalog(
            claude: [RunnerModelInfo(value: "claude-fable-5", label: "Fable 5", priority: nil,
                                     contextWindow: nil, reasoningLevels: nil,
                                     defaultReasoningLevel: nil, serviceTiers: nil)],
            codex: nil)
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "claude", provider: "claude", catalog: catalog, configured: nil,
            runtimeDefaults: ["claude": "claude-sonnet-5"]),
            "claude-sonnet-5")
        // No directly reported default falls through to the Runtime catalog.
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "claude", provider: "claude", catalog: catalog, configured: nil,
            runtimeDefaults: [:]),
            "claude-fable-5")
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "kimi", provider: "kimi", catalog: nil, configured: nil,
            runtimeDefaults: [:]),
            "kimi-code/kimi-for-coding")
    }

    func testEffectiveDefaultModelKeepsConfiguredProviderInItsOwnModelSpace() {
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "claude", provider: "claude", catalog: nil, configured: nil,
            runtimeDefaults: nil),
            "claude-opus-5")
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "claude", provider: "deepseek", catalog: nil, configured: [deepseek],
            runtimeDefaults: nil),
            "deepseek-v4-pro")
        // A configured provider owns its own default even if the borrowed Claude runtime reports
        // another one.
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "claude", provider: "deepseek", catalog: nil, configured: [deepseek],
            runtimeDefaults: ["claude": "claude-opus-5"]),
            "deepseek-v4-pro")
    }

    func testEffectiveDefaultModelNormalizesUnknownProviderBeforeRuntimeLookup() {
        let catalog = RunnerModelCatalog(
            claude: [RunnerModelInfo(value: "claude-fable-5", label: "Fable 5", priority: nil,
                                     contextWindow: nil, reasoningLevels: nil,
                                     defaultReasoningLevel: nil, serviceTiers: nil)],
            codex: nil)

        // A disabled custom Provider falls back through the Claude Runtime. A stale/forged entry
        // under its old slug is ignored rather than becoming a fourth heartbeat namespace.
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "claude", provider: "retired-provider", catalog: catalog, configured: [],
            runtimeDefaults: [
                "retired-provider": "wrong-custom-default",
                "claude": "runtime-claude-default",
            ]), "runtime-claude-default")
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "claude", provider: "retired-provider", catalog: catalog, configured: [], runtimeDefaults: [:]),
            "claude-fable-5")
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "claude", provider: "retired-provider", catalog: nil, configured: [], runtimeDefaults: [:]),
            "claude-opus-5")

        // An enabled configured Provider still owns its declared model space.
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "claude", provider: "deepseek", catalog: catalog, configured: [deepseek],
            runtimeDefaults: ["claude": "runtime-claude-default"]),
            "deepseek-v4-pro")
    }

    func testRefreshedDefaultModelPreservesAnUnavailableSnapshot() {
        XCTAssertEqual(AgentDefaults.refreshedDefaultModel(
            currentModel: "cached-runtime-default", engine: "claude", provider: "claude", catalog: nil, configured: nil,
            runtimeDefaults: nil, runnerSnapshotLoaded: false, configuredProvidersLoaded: false),
            "cached-runtime-default")
        XCTAssertEqual(AgentDefaults.refreshedDefaultModel(
            currentModel: "cached-runtime-default", engine: "claude", provider: "claude", catalog: nil, configured: nil,
            runtimeDefaults: nil, runnerSnapshotLoaded: true, configuredProvidersLoaded: false),
            "claude-opus-5")
        XCTAssertEqual(AgentDefaults.refreshedDefaultModel(
            currentModel: "cached-custom-default", engine: "claude", provider: "deepseek", catalog: nil, configured: nil,
            runtimeDefaults: [:], runnerSnapshotLoaded: true, configuredProvidersLoaded: false),
            "cached-custom-default")
        XCTAssertEqual(AgentDefaults.refreshedDefaultModel(
            currentModel: "wrong-claude-seed", engine: "claude", provider: "deepseek", catalog: nil,
            configured: [deepseek], runtimeDefaults: nil, runnerSnapshotLoaded: false,
            configuredProvidersLoaded: true),
            "deepseek-v4-pro")
    }

    func testModelSelectionRevisionStaysDirtyAfterReturningToInitialValue() {
        var revision = ModelSelectionRevision()
        XCTAssertTrue(revision.isPristine)
        revision.markUserEdit() // pick another model
        revision.markUserEdit() // pick the original model again
        XCTAssertFalse(revision.isPristine)
        XCTAssertEqual(revision.value, 2)
    }

    func testEffortSelectionRevisionRecordsReselectingTheSeed() {
        var revision = EffortSelectionRevision()
        XCTAssertTrue(revision.isPristine)
        revision.markUserEdit() // explicitly re-select the legacy value already on screen
        XCTAssertFalse(revision.isPristine)
        XCTAssertEqual(revision.value, 1)
    }

    func testFriendlyNameFromConfiguredProvider() {
        XCTAssertEqual(AgentDefaults.friendlyName("deepseek-v4-pro", catalog: nil, configured: [deepseek]),
                       "DeepSeek V4 Pro")
        // Static ids and unknown ids render as raw without a catalog (no static fallback).
        XCTAssertEqual(AgentDefaults.friendlyName("claude-opus-5", catalog: nil, configured: [deepseek]),
                       "claude-opus-5")
        XCTAssertEqual(AgentDefaults.friendlyName("unknown-model", catalog: nil, configured: [deepseek]),
                       "unknown-model")
    }

    func testContextWindowFromConfiguredProvider() {
        XCTAssertEqual(AgentDefaults.contextWindow(for: "deepseek-v4-pro", catalog: nil, configured: [deepseek]),
                       128_000)
        // A row without a window and no other source: nobody knows. The gauge shows the token
        // count rather than a percentage of a made-up denominator.
        XCTAssertNil(AgentDefaults.contextWindow(for: "deepseek-v4-lite", catalog: nil, configured: [deepseek]))
        // Static ids are untouched by the configured list.
        XCTAssertEqual(AgentDefaults.contextWindow(for: "claude-opus-5", catalog: nil, configured: [deepseek]),
                       1_000_000)
        XCTAssertEqual(AgentDefaults.contextWindow(for: "claude-fable-5", catalog: nil, configured: [deepseek]),
                       1_000_000)
        XCTAssertEqual(AgentDefaults.contextWindow(for: "kimi-code/kimi-for-coding", catalog: nil,
                                                   configured: [deepseek]), 262_144)
    }

    /// The runner probes the CLI that will actually run the model; a provider row is a number
    /// someone typed into the control plane. When they disagree the measurement wins — the inverse
    /// of this ordering is how a stale 200k preset shadowed a 1M model on every Claude session.
    func testRunnerProbeOutranksAConfiguredRowThatDisagrees() {
        let catalog = RunnerModelCatalog(
            claude: [RunnerModelInfo(value: "claude-opus-5", label: "Opus 5", priority: nil,
                                     contextWindow: 1_000_000, reasoningLevels: nil,
                                     defaultReasoningLevel: nil, serviceTiers: nil)])
        let anthropic = ConfiguredProvider(
            slug: "anthropic", label: "Anthropic (Claude)", runtime: "claude",
            models: [ConfiguredProviderModel(value: "claude-opus-5", label: "Claude Opus 5",
                                             contextWindow: 200_000)],
            defaultModel: "claude-opus-5", presetSlug: "anthropic", modelsFromRuntime: true)
        XCTAssertEqual(AgentDefaults.contextWindow(for: "claude-opus-5", catalog: catalog,
                                                   configured: [anthropic]), 1_000_000)
    }

    /// A provider row describes its own sessions. Unscoped, any configured vendor could define the
    /// window for a session it has nothing to do with, purely by listing the same model id.
    func testConfiguredWindowIsScopedToTheSessionsProvider() {
        let mine = ConfiguredProvider(
            slug: "mine", label: "Mine", runtime: "claude",
            models: [ConfiguredProviderModel(value: "shared-model", label: "Shared",
                                             contextWindow: 512_000)],
            defaultModel: nil, presetSlug: nil, modelsFromRuntime: false)
        let other = ConfiguredProvider(
            slug: "other", label: "Other", runtime: "claude",
            models: [ConfiguredProviderModel(value: "shared-model", label: "Shared",
                                             contextWindow: 128_000)],
            defaultModel: nil, presetSlug: nil, modelsFromRuntime: false)
        XCTAssertEqual(AgentDefaults.contextWindow(for: "shared-model", catalog: nil,
                                                   configured: [other, mine], provider: "mine"),
                       512_000)
        XCTAssertNil(AgentDefaults.contextWindow(for: "shared-model", catalog: nil,
                                                 configured: [other, mine], provider: "unconfigured"))
    }

    func testCodexContextWindowComesFromRunnerCatalog() {
        let catalog = RunnerModelCatalog(
            claude: [RunnerModelInfo(value: "claude-opus-5", label: "Opus 5", priority: nil,
                                     contextWindow: nil, reasoningLevels: nil,
                                     defaultReasoningLevel: nil, serviceTiers: nil)],
            codex: [RunnerModelInfo(value: "gpt-5.5", label: "GPT-5.5", priority: nil,
                                    contextWindow: 272_000, reasoningLevels: nil,
                                    defaultReasoningLevel: nil, serviceTiers: nil)])
        XCTAssertEqual(AgentDefaults.contextWindow(for: "gpt-5.5", catalog: catalog), 272_000)
        // A catalog row without a window falls through to the shipped table.
        XCTAssertEqual(AgentDefaults.contextWindow(for: "claude-opus-5", catalog: catalog), 1_000_000)
        // No catalog (runner offline / codex missing) and nothing shipped for this id: no reading.
        XCTAssertNil(AgentDefaults.contextWindow(for: "gpt-5.5", catalog: nil))
    }

    func testUnknownModelContextWindowFallsBackToRunnerCatalog() {
        let catalog = RunnerModelCatalog(
            claude: nil,
            codex: [RunnerModelInfo(value: "gpt-new", label: "GPT New", priority: nil,
                                    contextWindow: 512_000, reasoningLevels: nil,
                                    defaultReasoningLevel: nil, serviceTiers: nil)])
        XCTAssertEqual(AgentDefaults.contextWindow(for: "gpt-new", catalog: catalog), 512_000)
    }

    func testKimiRunnerCatalogDecodes() throws {
        let json = #"{"kimi":[{"value":"kimi-code/kimi-for-coding","label":"Kimi for Coding","contextWindow":262144}]}"#
        let catalog = try JSONDecoder().decode(RunnerModelCatalog.self, from: Data(json.utf8))
        XCTAssertEqual(catalog.models(for: "kimi")?.map(\.id), ["kimi-code/kimi-for-coding"])
        XCTAssertEqual(catalog.models(for: "kimi")?.map(\.name), ["Kimi for Coding"])
        XCTAssertEqual(catalog.contextWindow(for: "kimi-code/kimi-for-coding"), 262_144)
    }

    /// What `kimi provider list --json` reports on a signed-in runner: the K2.7 aliases declare no
    /// thinking levels at all, while K3 declares low/high/max.
    private var kimiCatalog: RunnerModelCatalog {
        RunnerModelCatalog(
            kimi: [RunnerModelInfo(value: "kimi-code/kimi-for-coding", label: "K2.7 Coding",
                                   priority: nil, contextWindow: 262_144, reasoningLevels: nil,
                                   defaultReasoningLevel: nil, serviceTiers: nil),
                   RunnerModelInfo(value: "kimi-code/k3", label: "K3", priority: nil,
                                   contextWindow: 1_048_576, reasoningLevels: ["low", "high", "max"],
                                   defaultReasoningLevel: "high", serviceTiers: nil)])
    }

    func testKimiModelsComeFromRunnerCatalog() {
        XCTAssertEqual(AgentDefaults.models(for: "kimi", catalog: kimiCatalog).map(\.id),
                       ["kimi-code/kimi-for-coding", "kimi-code/k3"])
        XCTAssertEqual(AgentDefaults.models(for: "kimi", catalog: kimiCatalog).map(\.name),
                       ["K2.7 Coding", "K3"])
        XCTAssertEqual(AgentDefaults.contextWindow(for: "kimi-code/k3", catalog: kimiCatalog),
                       1_048_576)
        // Without a catalog the managed default is still the fallback.
        XCTAssertEqual(AgentDefaults.models(for: "kimi", catalog: nil).map(\.id),
                       ["kimi-code/kimi-for-coding"])
    }

    func testKimiEffortsAreDeclaredPerModel() {
        // K2.7 Coding declares no levels and answers every one with invalid_params.
        XCTAssertEqual(AgentDefaults.efforts(for: "kimi", model: "kimi-code/kimi-for-coding",
                                             catalog: kimiCatalog), [.default])
        XCTAssertEqual(AgentDefaults.efforts(for: "kimi", model: "kimi-code/k3",
                                             catalog: kimiCatalog), [.default, .low, .high, .max])
        XCTAssertFalse(AgentDefaults.supportsEffort(.max, for: "kimi",
                                                    model: "kimi-code/kimi-for-coding",
                                                    catalog: kimiCatalog))
        XCTAssertEqual(AgentDefaults.normalizedEffort(.max, for: "kimi",
                                                      model: "kimi-code/kimi-for-coding",
                                                      catalog: kimiCatalog), .default)
        XCTAssertEqual(AgentDefaults.normalizedEffort(.max, for: "kimi", model: "kimi-code/k3",
                                                      catalog: kimiCatalog), .max)
        // The closed vocabulary still maps before the model's own list is consulted.
        XCTAssertEqual(AgentDefaults.normalizedEffort(.xhigh, for: "kimi", model: "kimi-code/k3",
                                                      catalog: kimiCatalog), .max)
        XCTAssertEqual(AgentDefaults.normalizedEffort(.medium, for: "kimi", model: "kimi-code/k3",
                                                      catalog: kimiCatalog), .high)
        // A model the catalog does not report (KIMI_MODEL_* alias, or a runner too old to probe
        // its CLI) keeps the runtime-wide list and its stored value.
        XCTAssertEqual(AgentDefaults.efforts(for: "kimi", model: "company/alias",
                                             catalog: kimiCatalog), [.default, .low, .high, .max])
        XCTAssertEqual(AgentDefaults.normalizedEffort(.max, for: "kimi", model: "company/alias",
                                                      catalog: kimiCatalog), .max)
        XCTAssertEqual(AgentDefaults.normalizedEffort(.max, for: "kimi",
                                                      model: "kimi-code/kimi-for-coding",
                                                      catalog: nil), .max)
    }

    func testOpenCodeModelsComeFromRunnerCatalogAfterEmptyDefault() {
        let catalog = RunnerModelCatalog(
            opencode: [RunnerModelInfo(value: "anthropic/claude-sonnet-4",
                                       label: "Claude Sonnet 4", priority: 1,
                                       contextWindow: 200_000,
                                       reasoningLevels: ["low", "high"],
                                       defaultReasoningLevel: "high", serviceTiers: nil)])
        XCTAssertEqual(AgentDefaults.models(for: "opencode", catalog: catalog).map(\.id),
                       ["", "anthropic/claude-sonnet-4"])
        XCTAssertEqual(AgentDefaults.defaultModel(for: "opencode", catalog: catalog), "")
        XCTAssertEqual(AgentDefaults.friendlyName("anthropic/claude-sonnet-4", catalog: catalog),
                       "Claude Sonnet 4")
        XCTAssertEqual(AgentDefaults.contextWindow(for: "anthropic/claude-sonnet-4",
                                                   catalog: catalog), 200_000)
        XCTAssertEqual(AgentDefaults.efforts(for: "opencode",
                                             model: "anthropic/claude-sonnet-4",
                                             catalog: catalog), [.default, .low, .high])
    }

    func testOpenCodePreservesArbitraryCatalogVariants() {
        let catalog = RunnerModelCatalog(
            opencode: [RunnerModelInfo(value: "provider/model", label: "Model", priority: nil,
                                       contextWindow: nil,
                                       reasoningLevels: ["low", "ultra", "low", ""],
                                       defaultReasoningLevel: nil, serviceTiers: nil)])
        let ultra = Effort(rawValue: "ultra")!
        XCTAssertEqual(AgentDefaults.efforts(for: "opencode", model: "provider/model",
                                             catalog: catalog), [.default, .low, ultra])
        XCTAssertEqual(ultra.label, "Ultra")
        XCTAssertTrue(AgentDefaults.supportsEffort(ultra, for: "opencode",
                                                   model: "provider/model", catalog: catalog))
        XCTAssertFalse(AgentDefaults.supportsEffort(.max, for: "opencode",
                                                    model: "provider/model", catalog: catalog))
        XCTAssertTrue(AgentDefaults.supportsEffort(ultra, for: "opencode",
                                                   model: "project/model", catalog: catalog))
    }

    func testOpenCodeKnownModelWithNoVariantsOffersDefaultOnly() {
        let nilLevels = RunnerModelCatalog(
            opencode: [RunnerModelInfo(value: "provider/plain", label: "Plain", priority: nil,
                                       contextWindow: nil, reasoningLevels: nil,
                                       defaultReasoningLevel: nil, serviceTiers: nil)])
        let emptyLevels = RunnerModelCatalog(
            opencode: [RunnerModelInfo(value: "provider/plain", label: "Plain", priority: nil,
                                       contextWindow: nil, reasoningLevels: [],
                                       defaultReasoningLevel: nil, serviceTiers: nil)])

        for catalog in [nilLevels, emptyLevels] {
            XCTAssertEqual(AgentDefaults.efforts(for: "opencode", model: "provider/plain",
                                                 catalog: catalog), [.default])
            XCTAssertFalse(AgentDefaults.supportsEffort(.high, for: "opencode",
                                                        model: "provider/plain", catalog: catalog))
            XCTAssertEqual(AgentDefaults.normalizedEffort(.high, for: "opencode",
                                                          model: "provider/plain", catalog: catalog),
                           .default)
        }
    }

    func testOpenCodeUnknownProjectModelPreservesCustomVariant() {
        let catalog = RunnerModelCatalog(
            opencode: [RunnerModelInfo(value: "provider/global", label: "Global", priority: nil,
                                       contextWindow: nil, reasoningLevels: [],
                                       defaultReasoningLevel: nil, serviceTiers: nil)])
        let ultra = Effort(rawValue: "ultra")!

        XCTAssertEqual(AgentDefaults.efforts(for: "opencode", model: "project/only",
                                             catalog: catalog), AgentDefaults.efforts(for: "opencode"))
        XCTAssertTrue(AgentDefaults.supportsEffort(ultra, for: "opencode",
                                                   model: "project/only", catalog: catalog))
        XCTAssertEqual(AgentDefaults.normalizedEffort(ultra, for: "opencode",
                                                      model: "project/only", catalog: catalog), ultra)
    }

    // MARK: Antigravity (web parity: workspaceDefaults.test.ts "Antigravity defaults")

    /// What a runner reports from `agy models`: one row per model, its levels folded out of the slug.
    private let agyCatalog = RunnerModelCatalog(antigravity: [
        RunnerModelInfo(value: "gemini-3.8-flash", label: "Gemini 3.8 Flash", contextWindow: 1_048_576,
                        reasoningLevels: ["low", "medium", "high"]),
        RunnerModelInfo(value: "gemini-3.1-pro", label: "Gemini 3.1 Pro", reasoningLevels: ["low", "high"]),
    ])

    func testAntigravityIsABuiltInRuntimeOfItsOwn() {
        XCTAssertTrue(AgentDefaults.isBuiltInProvider("antigravity"))
        XCTAssertEqual(AgentDefaults.providerName("antigravity", configured: nil), "Antigravity")
        // Its catalog and Runtime default are keyed on its own name, never Claude's.
        XCTAssertEqual(AgentDefaults.runtime(for: "antigravity"), "antigravity")
        // agy runs Auto as accept-edits plus Orbit's own review on any model, so it is not a per-model question.
        XCTAssertTrue(AgentDefaults.supportsAuto("gemini-3.1-pro", engine: "antigravity", provider: "antigravity"))
        XCTAssertEqual(AgentDefaults.clampPermissionMode(.auto, for: "gemini-3.1-pro",
                                                         engine: "antigravity", provider: "antigravity"), .auto)
        // No fast lane, whatever its catalog row says.
        XCTAssertFalse(AgentDefaults.fastModeAvailable(
            runtime: AgentDefaults.runtime(for: "antigravity"), model: "gemini-3.8-flash",
            catalog: agyCatalog))
    }

    func testAntigravityOffersTheRunnersModelsAndItsOwnPickOnlyUntilThen() {
        XCTAssertEqual(AgentDefaults.models(for: "antigravity", catalog: agyCatalog).map(\.id),
                       ["gemini-3.8-flash", "gemini-3.1-pro"])
        XCTAssertEqual(AgentDefaults.models(for: "antigravity", catalog: agyCatalog).map(\.name),
                       ["Gemini 3.8 Flash", "Gemini 3.1 Pro"])
        // No catalog, or one that reports only other runtimes: the one choice that is true on every
        // agy — no `--model`. Never Claude's rows.
        for catalog in [nil, liveClaudeCatalog] as [RunnerModelCatalog?] {
            XCTAssertEqual(AgentDefaults.models(for: "antigravity", catalog: catalog).map(\.id), [""])
            XCTAssertEqual(AgentDefaults.models(for: "antigravity", catalog: catalog).map(\.name),
                           ["Gemini 3.8 Flash"])
        }
        XCTAssertEqual(AgentDefaults.models(for: "antigravity"), AgentDefaults.antigravityModels)
        XCTAssertEqual(AgentDefaults.friendlyName("gemini-3.1-pro", catalog: agyCatalog), "Gemini 3.1 Pro")
        XCTAssertEqual(AgentDefaults.friendlyName("", engine: "antigravity", provider: "antigravity", catalog: nil, configured: nil),
                       "Gemini 3.8 Flash")
        // Left on "" after the catalog replaced that row, it still reads as agy's own pick — the id
        // alone would find OpenCode's row first.
        XCTAssertEqual(AgentDefaults.friendlyName("", engine: "antigravity", provider: "antigravity", catalog: agyCatalog,
                                                  configured: nil), "Gemini 3.8 Flash")
        XCTAssertEqual(AgentDefaults.friendlyName("", engine: "opencode", provider: "opencode", catalog: agyCatalog,
                                                  configured: nil), "Managed by OpenCode")
    }

    func testAntigravityDefaultsLikeTheOtherBuiltInsAndNeverToAClaudeModel() {
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "antigravity", provider: "antigravity", catalog: agyCatalog, configured: nil,
            runtimeDefaults: ["antigravity": "gemini-3.1-pro"]), "gemini-3.1-pro")
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "antigravity", provider: "antigravity", catalog: agyCatalog, configured: nil, runtimeDefaults: [:]),
            "gemini-3.8-flash")
        XCTAssertEqual(AgentDefaults.defaultModel(for: "antigravity", catalog: agyCatalog), "gemini-3.8-flash")
        // No catalog and no reported default: no `--model`, which is what dispatch sends too —
        // whatever the runner reports for Claude.
        XCTAssertEqual(AgentDefaults.defaultModel(for: "antigravity"), "")
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "antigravity", provider: "antigravity", catalog: nil, configured: nil, runtimeDefaults: nil), "")
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "antigravity", provider: "antigravity", catalog: liveClaudeCatalog, configured: nil,
            runtimeDefaults: ["claude": "claude-sonnet-5"]), "")
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "antigravity", provider: "antigravity", catalog: liveClaudeCatalog,
                                                  configured: nil), "")
        XCTAssertEqual(AgentDefaults.refreshedDefaultModel(
            currentModel: "claude-opus-5", engine: "antigravity", provider: "antigravity", catalog: nil, configured: nil,
            runtimeDefaults: nil, runnerSnapshotLoaded: true, configuredProvidersLoaded: false), "")
    }

    func testAntigravityShowsTheModelAModelLessSessionActuallyRunsOn() throws {
        // "" stood in for a catalog not reported yet, not a pick that outlives one: a model-less
        // session runs on the reported default, so the pin drops out and the caller re-resolves.
        // (OpenCode's "", a choice, is kept — see testLivePinKeepsEveryPinTheCatalogCannotSpeakFor.)
        for catalog in [agyCatalog, nil] as [RunnerModelCatalog?] {
            XCTAssertNil(AgentDefaults.livePin("", engine: "antigravity", provider: "antigravity", catalog: catalog,
                                               configured: nil, runtimeDefaults: nil))
        }
        XCTAssertEqual(AgentDefaults.newSessionModel(
            engine: "antigravity", provider: "antigravity",
            workspace: try workspace(engine: "antigravity", provider: "antigravity", model: ""),
            fallback: "gemini-3.8-flash", catalog: agyCatalog, configured: nil), "gemini-3.8-flash")
        // A pin the runner still lists stays; one it no longer lists falls to the current default.
        XCTAssertEqual(AgentDefaults.livePin("gemini-3.1-pro", engine: "antigravity", provider: "antigravity",
                                             catalog: agyCatalog, configured: nil,
                                             runtimeDefaults: nil), "gemini-3.1-pro")
        XCTAssertNil(AgentDefaults.livePin("gemini-2.9-pro", engine: "antigravity", provider: "antigravity",
                                           catalog: agyCatalog, configured: nil, runtimeDefaults: nil))
        XCTAssertEqual(AgentDefaults.newSessionModel(
            engine: "antigravity", provider: "antigravity",
            workspace: try workspace(engine: "antigravity", provider: "antigravity", model: "gemini-2.9-pro"),
            fallback: "gemini-3.8-flash", catalog: agyCatalog, configured: nil), "gemini-3.8-flash")
        // Judged against agy's own rows: Claude's catalog says nothing about a Gemini pin, and the
        // id agy itself reports as its default is current by definition.
        XCTAssertEqual(AgentDefaults.livePin("gemini-3.1-pro", engine: "antigravity", provider: "antigravity",
                                             catalog: liveClaudeCatalog, configured: nil,
                                             runtimeDefaults: nil), "gemini-3.1-pro")
        XCTAssertEqual(AgentDefaults.livePin("gemini-3.9-pro", engine: "antigravity", provider: "antigravity",
                                             catalog: agyCatalog, configured: nil,
                                             runtimeDefaults: ["antigravity": "gemini-3.9-pro"]),
                       "gemini-3.9-pro")
    }

    func testAntigravityOffersEachModelOnlyTheThinkingLevelsItHas() {
        XCTAssertEqual(AgentDefaults.efforts(for: "antigravity"), [.default, .low, .medium, .high])
        XCTAssertEqual(AgentDefaults.efforts(for: "antigravity", model: "gemini-3.1-pro",
                                             catalog: agyCatalog), [.default, .low, .high])
        XCTAssertEqual(AgentDefaults.efforts(for: "antigravity", model: "gemini-3.8-flash",
                                             catalog: agyCatalog), [.default, .low, .medium, .high])
        // A model the catalog does not report gets agy's whole vocabulary, not Claude's.
        XCTAssertEqual(AgentDefaults.efforts(for: "antigravity", model: "", catalog: agyCatalog),
                       AgentDefaults.efforts(for: "antigravity"))
        XCTAssertEqual(AgentDefaults.efforts(for: "antigravity", model: "gemini-3.1-pro", catalog: nil),
                       AgentDefaults.efforts(for: "antigravity"))
        XCTAssertFalse(AgentDefaults.supportsEffort(.medium, for: "antigravity",
                                                    model: "gemini-3.1-pro", catalog: agyCatalog))
        XCTAssertTrue(AgentDefaults.supportsEffort(.medium, for: "antigravity",
                                                   model: "gemini-3.8-flash", catalog: agyCatalog))
        // A closed vocabulary: an unreported model is held to it rather than trusted like
        // OpenCode's project models.
        XCTAssertFalse(AgentDefaults.supportsEffort(.max, for: "antigravity", model: "", catalog: agyCatalog))
        XCTAssertTrue(AgentDefaults.supportsEffort(.high, for: "antigravity", model: "", catalog: nil))
        XCTAssertEqual(agyCatalog.reasoningLevels(for: "antigravity", model: "gemini-3.1-pro"),
                       ["low", "high"])
    }

    func testAntigravityMovesAnEffortFromAnotherRuntimeOntoItsLevelsThenTheModelsOwn() {
        func shown(_ effort: Effort, _ model: String, _ catalog: RunnerModelCatalog?) -> Effort {
            AgentDefaults.normalizedEffort(effort, for: "antigravity", model: model, catalog: catalog)
        }
        // A Codex level, carried in raw from the server or an account default.
        let noneLevel = Effort(rawValue: "none")!
        // agy starts at Low and tops out at High: what lies outside collapses onto the nearer end.
        XCTAssertEqual(AgentDefaults.normalizeEffort(noneLevel, for: "antigravity"), .low)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.minimal, for: "antigravity"), .low)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.medium, for: "antigravity"), .medium)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.xhigh, for: "antigravity"), .high)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.max, for: "antigravity"), .high)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.ultra, for: "antigravity"), .high)
        XCTAssertEqual(AgentDefaults.normalizeEffort(.default, for: "antigravity"), .default)

        XCTAssertEqual(shown(.max, "gemini-3.8-flash", agyCatalog), .high)
        XCTAssertEqual(shown(.ultra, "gemini-3.8-flash", agyCatalog), .high)
        XCTAssertEqual(shown(.minimal, "gemini-3.8-flash", agyCatalog), .low)
        XCTAssertEqual(shown(noneLevel, "gemini-3.8-flash", agyCatalog), .low)
        // Gemini 3.1 Pro has no Medium: Default rather than a level agy would refuse.
        XCTAssertEqual(shown(.medium, "gemini-3.1-pro", agyCatalog), .default)
        XCTAssertEqual(shown(.xhigh, "gemini-3.1-pro", agyCatalog), .high)
        // No row: agy's closed vocabulary still applies, so an OpenCode variant is dropped.
        XCTAssertEqual(shown(.max, "", agyCatalog), .high)
        XCTAssertEqual(shown(Effort(rawValue: "project-custom")!, "", agyCatalog), .default)
        XCTAssertEqual(shown(.medium, "gemini-3.1-pro", nil), .medium)
        XCTAssertEqual(shown(.default, "gemini-3.1-pro", agyCatalog), .default)
        XCTAssertEqual(
            AgentDefaults.newSessionEffort(accountDefault: "max", legacyWorkspaceDefault: nil,
                                           for: "antigravity", model: "gemini-3.1-pro",
                                           catalog: agyCatalog),
            .high)
    }

    func testAntigravityContextWindowComesFromTheRunnerCatalogOnly() {
        XCTAssertEqual(AgentDefaults.contextWindow(for: "gemini-3.8-flash", catalog: agyCatalog), 1_048_576)
        // A row without a window, or no catalog: nobody knows, and nothing is shipped for agy.
        XCTAssertNil(AgentDefaults.contextWindow(for: "gemini-3.1-pro", catalog: agyCatalog))
        XCTAssertNil(AgentDefaults.contextWindow(for: "gemini-3.8-flash", catalog: nil))
    }

    // MARK: a Gemini key on Antigravity (web parity: "A Gemini key, which runs on Antigravity")

    /// A row connected from the Gemini preset, as GET /providers serves it: the server puts agy's
    /// fallback list and the modelsFromRuntime flag on it.
    private let geminiKey = ConfiguredProvider(
        slug: "gemini", label: "Gemini", runtime: "antigravity",
        models: [
            ConfiguredProviderModel(value: "gemini-3.8-flash", label: "Gemini 3.8 Flash", contextWindow: 1_048_576),
            ConfiguredProviderModel(value: "gemini-3.7-flash", label: "Gemini 3.7 Flash", contextWindow: 1_048_576),
        ],
        defaultModel: "gemini-3.8-flash", presetSlug: "gemini", modelsFromRuntime: true)

    func testAGeminiKeyRunsOnTheAntigravityRuntimeItBorrows() {
        XCTAssertEqual(AgentDefaults.runtime(for: "gemini", configured: [geminiKey]), "antigravity")
        // agy's own models, from the runner — not Claude's, which is where the row used to read.
        XCTAssertEqual(AgentDefaults.models(engine: "antigravity", provider: "gemini", catalog: agyCatalog, configured: [geminiKey]).map(\.id),
                       ["gemini-3.8-flash", "gemini-3.1-pro"])
        XCTAssertEqual(AgentDefaults.models(engine: "antigravity", provider: "gemini", catalog: liveClaudeCatalog,
                                            configured: [geminiKey]).map(\.id),
                       ["gemini-3.8-flash", "gemini-3.7-flash"])
        XCTAssertEqual(AgentDefaults.defaultModel(
            engine: "antigravity", provider: "gemini", catalog: agyCatalog, configured: [geminiKey],
            runtimeDefaults: ["claude": "claude-opus-5", "antigravity": "gemini-3.1-pro"]), "gemini-3.1-pro")
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "antigravity", provider: "gemini", catalog: agyCatalog, configured: [geminiKey]),
                       "gemini-3.8-flash")
        // A pin from when the row ran on Codex is one agy has never listed.
        XCTAssertNil(AgentDefaults.livePin("gemini-2.5-pro", engine: "antigravity", provider: "gemini", catalog: agyCatalog,
                                           configured: [geminiKey], runtimeDefaults: nil))
        XCTAssertEqual(AgentDefaults.livePin("gemini-3.1-pro", engine: "antigravity", provider: "gemini", catalog: agyCatalog,
                                             configured: [geminiKey], runtimeDefaults: nil), "gemini-3.1-pro")
    }

    // MARK: efforts a self-hosted model declares (web parity: "Efforts a self-hosted model declares")

    /// A vLLM endpoint serving Qwen3.8, whose chat template refuses every level but
    /// low/medium/xhigh: dispatch holds the session to what the row declares (apiserver
    /// `effortWithinDeclaredLevels`), so the menu offers that and names the level it runs at.
    private let vllm = ConfiguredProvider(
        slug: "local-vllm", label: "Local vLLM", runtime: "claude",
        models: [
            ConfiguredProviderModel(value: "qwen3.8-27b-fp8", label: "Qwen3.8 27B FP8",
                                    reasoningLevels: ["xhigh", "low", "medium"]),
            ConfiguredProviderModel(value: "qwen3.8-9b", label: "Qwen3.8 9B",
                                    reasoningLevels: ["low", "medium", "high"]),
            ConfiguredProviderModel(value: "qwen3.8-mini", label: "Qwen3.8 Mini", reasoningLevels: []),
            ConfiguredProviderModel(value: "qwen3.8-plain", label: "Qwen3.8 Plain"),
        ])

    func testDeclaredModelOffersOnlyItsLevelsWithUltraWhereXhighIs() {
        func offered(_ model: String) -> [Effort] {
            AgentDefaults.efforts(for: "claude", provider: "local-vllm", model: model, catalog: nil, configured: [vllm])
        }
        XCTAssertEqual(offered("qwen3.8-27b-fp8"), [.default, .low, .medium, .xhigh, .ultra])
        XCTAssertEqual(offered("qwen3.8-9b"), [.default, .low, .medium, .high])
        // `[]` is a model that takes no effort at all.
        XCTAssertEqual(offered("qwen3.8-mini"), [.default])
        // No declaration leaves Claude's list, as before — and so does a provider list not yet read.
        XCTAssertEqual(offered("qwen3.8-plain"), AgentDefaults.efforts(for: "claude"))
        XCTAssertEqual(AgentDefaults.efforts(for: "claude", provider: "local-vllm", model: "qwen3.8-27b-fp8", catalog: nil),
                       AgentDefaults.efforts(for: "claude"))
    }

    func testDeclaredModelNamesTheLevelDispatchRunsAt() {
        func shown(_ effort: Effort, _ model: String) -> Effort {
            AgentDefaults.normalizedEffort(effort, for: "claude", provider: "local-vllm", model: model, catalog: nil,
                                           configured: [vllm])
        }
        // The session that was painted "Max": it runs at xhigh.
        XCTAssertEqual(shown(.max, "qwen3.8-27b-fp8"), .xhigh)
        // Of two equally near levels, the higher.
        XCTAssertEqual(shown(.high, "qwen3.8-27b-fp8"), .xhigh)
        XCTAssertEqual(shown(.medium, "qwen3.8-27b-fp8"), .medium)
        XCTAssertEqual(shown(.ultra, "qwen3.8-27b-fp8"), .ultra)
        XCTAssertEqual(shown(.ultra, "qwen3.8-9b"), .high)
        XCTAssertEqual(shown(.max, "qwen3.8-9b"), .high)
        // Default stays Default (dispatch resolves it), and so does a level outside Claude's vocabulary.
        XCTAssertEqual(shown(.default, "qwen3.8-27b-fp8"), .default)
        XCTAssertEqual(shown(.minimal, "qwen3.8-27b-fp8"), .default)
        XCTAssertEqual(shown(.high, "qwen3.8-mini"), .default)
        XCTAssertEqual(shown(.max, "qwen3.8-plain"), .max)
        XCTAssertEqual(
            AgentDefaults.newSessionEffort(accountDefault: "max", legacyWorkspaceDefault: nil,
                                           for: "claude", provider: "local-vllm", model: "qwen3.8-27b-fp8",
                                           catalog: nil, configured: [vllm]),
            .xhigh)
    }

    func testDeclarationIsReadOnlyOnTheClaudeRuntime() {
        let codexRow = ConfiguredProvider(slug: "gateway", label: "Gateway", runtime: "codex",
                                          models: vllm.models)
        XCTAssertEqual(AgentDefaults.efforts(for: "codex", provider: "gateway", model: "qwen3.8-27b-fp8", catalog: nil,
                                             configured: [codexRow]),
                       AgentDefaults.efforts(for: "codex", provider: "gateway", model: "qwen3.8-27b-fp8", catalog: nil))
        XCTAssertEqual(AgentDefaults.normalizedEffort(.max, for: "codex", provider: "gateway", model: "qwen3.8-27b-fp8",
                                                      catalog: nil, configured: [codexRow]), .max)
        // The same Claude-protocol key on OpenCode is OpenCode's to describe (contract §2.3): its
        // variants, not the declaration Claude Code honours.
        XCTAssertEqual(AgentDefaults.efforts(for: "opencode", provider: "local-vllm", model: "qwen3.8-27b-fp8",
                                             catalog: nil, configured: [vllm]),
                       AgentDefaults.efforts(for: "opencode"))
        XCTAssertEqual(AgentDefaults.normalizedEffort(.max, for: "opencode", provider: "local-vllm",
                                                      model: "qwen3.8-27b-fp8", catalog: nil, configured: [vllm]),
                       .max)
    }

    /// `runtime(for:)` used to answer "claude" for OpenCode's own slug, so a session placed by its
    /// provider landed on Claude Code's models, efforts and slash commands (docs/provider-engine-contract.md
    /// §9.1). It now reads the slug as the compatibility table does: the engine the provider runs on by
    /// default, and Claude Code only for a provider since removed, as dispatch used to read it.
    func testRuntimeForOpenCodeIsOpenCodeNeverClaude() {
        XCTAssertEqual(AgentDefaults.runtime(for: "opencode"), "opencode")
        XCTAssertEqual(AgentDefaults.runtime(for: "opencode", configured: [deepseek]), "opencode")
        for engine in ["claude", "codex", "kimi", "antigravity"] {
            XCTAssertEqual(AgentDefaults.runtime(for: engine), engine)
        }
        // A key runs on its protocol's own engine by default, whichever others it runs on too.
        let served = ConfiguredProvider(slug: "deepseek", label: "DeepSeek", runtime: "claude",
                                        engines: ["claude", "opencode", "dsh"])
        XCTAssertEqual(AgentDefaults.runtime(for: "deepseek", configured: [served]), "claude")
        XCTAssertEqual(AgentDefaults.runtime(for: "deepseek", configured: [deepseek]), "claude")
        // The legacy built-in `dsh` is DeepSeek Harness; a provider since removed reads as Claude Code.
        XCTAssertEqual(AgentDefaults.runtime(for: "dsh"), "dsh")
        XCTAssertEqual(AgentDefaults.runtime(for: "retired-provider", configured: []), "claude")
        // And everything that reads the engine follows: OpenCode's own models and variants, not Claude's.
        let catalog = RunnerModelCatalog(claude: [RunnerModelInfo(value: "claude-opus-5", label: "Opus 5")],
                                         opencode: [RunnerModelInfo(value: "anthropic/claude-sonnet-4",
                                                                    label: "Claude Sonnet 4")])
        let engine = AgentDefaults.runtime(for: "opencode")
        XCTAssertEqual(AgentDefaults.models(engine: engine, provider: "opencode", catalog: catalog, configured: nil)
                        .map(\.id), ["", "anthropic/claude-sonnet-4"])
        XCTAssertEqual(AgentDefaults.efforts(for: engine), [.default, .minimal, .low, .medium, .high, .xhigh, .max])
    }

    func testProviderNameResolution() {
        XCTAssertEqual(AgentDefaults.providerName("claude", configured: [deepseek]), "Claude")
        XCTAssertEqual(AgentDefaults.providerName("codex", configured: nil), "Codex")
        XCTAssertEqual(AgentDefaults.providerName("kimi", configured: nil), "Kimi")
        XCTAssertEqual(AgentDefaults.providerName("opencode", configured: nil), "OpenCode")
        XCTAssertEqual(AgentDefaults.providerName("deepseek", configured: [deepseek]), "DeepSeek")
        // A removed/disabled provider's slug renders verbatim — never mislabels as Claude.
        XCTAssertEqual(AgentDefaults.providerName("deepseek", configured: []), "deepseek")
    }
}
