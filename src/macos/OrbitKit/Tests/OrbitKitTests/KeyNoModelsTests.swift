import XCTest
@testable import OrbitKit

/// A key with no models configured (docs/mocks/provider-key-no-models): marked wherever a model would be
/// named, never landed on for anyone, and its own default is no model at all — not the engine's, which its
/// endpoint does not serve. Mirrors web's keyNoModels.test.ts.
final class KeyNoModelsTests: XCTestCase {
    // A custom endpoint saved before its owner added a model.
    private let empty = ConfiguredProvider(slug: "my-endpoint", label: "My endpoint", runtime: "claude", models: [],
                                           defaultModel: nil, presetSlug: nil, runsOnOpenCode: true,
                                           engines: ["claude", "opencode"])
    private let deepseek = ConfiguredProvider(
        slug: "deepseek", label: "DeepSeek", runtime: "claude",
        models: [ConfiguredProviderModel(value: "deepseek-v4-pro", label: "DeepSeek V4 Pro")],
        defaultModel: "deepseek-v4-pro", presetSlug: "deepseek", runsOnOpenCode: true,
        engines: ["claude", "opencode", "dsh"])
    private let catalog = RunnerModelCatalog(claude: [RunnerModelInfo(value: "claude-opus-5", label: "Claude Opus 5")])
    private let claudeSignedOut = RunnerEngineHealth(engine: "claude", installed: true, auth: "no")

    private func sources(_ configured: [ConfiguredProvider], engines: [RunnerEngineHealth]? = nil) -> ChoiceSources {
        ChoiceSources(configured: configured, catalog: catalog, engines: engines)
    }

    func testCountsOnlyAKeyWhoseOwnListIsEmptyWithNoDefaultNamed() {
        XCTAssertTrue(KeyNoModels.applies(to: empty))
        // A row left with blank entries offers none either.
        XCTAssertTrue(KeyNoModels.applies(to: ConfiguredProvider(slug: "a", label: "A", runtime: "claude",
                                                                 models: [ConfiguredProviderModel(value: " ", label: "")])))
        XCTAssertFalse(KeyNoModels.applies(to: ConfiguredProvider(slug: "a", label: "A", runtime: "claude", models: [],
                                                                  defaultModel: "qwen3.8-27b")))
        XCTAssertFalse(KeyNoModels.applies(to: ConfiguredProvider(
            slug: "a", label: "A", runtime: "claude", models: [ConfiguredProviderModel(value: "qwen3.8-27b", label: "Qwen")])))
        // A vendor key, or a pool, reads its models off the runner; a row on the retired `dsh` runtime has none
        // outside DeepSeek Harness, which lists its own.
        XCTAssertFalse(KeyNoModels.applies(to: ConfiguredProvider(slug: "anthropic", label: "Anthropic", runtime: "claude",
                                                                  models: [], presetSlug: "anthropic",
                                                                  modelsFromRuntime: true)))
        XCTAssertFalse(KeyNoModels.applies(to: ConfiguredProvider(slug: "h", label: "H", runtime: "dsh", models: [])))
        XCTAssertNil(KeyNoModels.key(provider: "deepseek", configured: [empty, deepseek]))
        XCTAssertEqual(KeyNoModels.key(provider: "my-endpoint", configured: [empty, deepseek])?.slug, "my-endpoint")
        // An engine's own sign-in is never a key.
        XCTAssertNil(KeyNoModels.key(provider: "claude", configured: [empty]))
    }

    func testTheComposerSaysSoExceptWhereTheEngineListsItsOwnCatalogue() {
        XCTAssertEqual(KeyNoModels.shown(engine: "claude", provider: "my-endpoint", configured: [empty])?.slug, "my-endpoint")
        XCTAssertEqual(KeyNoModels.shown(engine: "opencode", provider: "my-endpoint", configured: [empty])?.slug, "my-endpoint")
        XCTAssertNil(KeyNoModels.shown(engine: "dsh", provider: "my-endpoint", configured: [empty]))
        XCTAssertNil(KeyNoModels.shown(engine: "cursor", provider: "my-endpoint", configured: [empty]))
        XCTAssertNil(KeyNoModels.shown(engine: "claude", provider: "deepseek", configured: [empty, deepseek]))
    }

    func testNamesNoModelForItNotTheEngineDefaultTheEndpointDoesNotServe() {
        XCTAssertEqual(AgentDefaults.models(engine: "claude", provider: "my-endpoint", catalog: catalog, configured: [empty]), [])
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "claude", provider: "my-endpoint", catalog: catalog,
                                                  configured: [empty]), "")
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "codex", provider: "my-endpoint", catalog: catalog,
                                                  configured: [empty], runtimeDefaults: ["claude": "claude-opus-5"]), "")
        XCTAssertEqual(SessionProviderChoices.modelLabel(engine: "claude", provider: "my-endpoint", sources: sources([empty])),
                       "No models configured")
    }

    func testStaysPickableUnderEveryEngineThatRunsItMarked() throws {
        for engine in ["claude", "opencode"] {
            let row = try XCTUnwrap(SessionProviderChoices.providers(for: engine, sources: sources([empty]))
                .first { $0.slug == "my-endpoint" })
            XCTAssertNil(row.unavailable)
            XCTAssertTrue(row.noModels)
            XCTAssertEqual(row.modelLabel, KeyNoModels.configured)
        }
        let deepseekRow = try XCTUnwrap(SessionProviderChoices.providers(for: "claude", sources: sources([empty, deepseek]))
            .first { $0.slug == "deepseek" })
        XCTAssertFalse(deepseekRow.noModels)
        XCTAssertEqual(deepseekRow.modelLabel, "DeepSeek V4 Pro")
        XCTAssertTrue(SessionProviderChoices.current(engine: "claude", provider: "my-endpoint", in: [],
                                                     sources: sources([empty])).noModels)
    }

    func testIsNeverLandedOnForAnyoneButKeepsAPickMadeOfIt() {
        let claude = SessionProviderChoices.engines(sources: sources([empty])).first { $0.slug == "claude" }
        XCTAssertEqual(claude?.provider?.slug, "claude")
        let picked = SessionProviderChoices.engines(sources: sources([empty]),
                                                    preferred: [EnginePick(engine: "claude", provider: "my-endpoint")])
            .first { $0.slug == "claude" }
        XCTAssertEqual(picked?.provider?.slug, "my-endpoint")
        // Every other credential signed out: the engine lands on its own sign-in, which says why, rather than
        // on the key that has nothing to run.
        let signedOut = SessionProviderChoices.engines(sources: sources([empty], engines: [claudeSignedOut]))
            .first { $0.slug == "claude" }
        XCTAssertEqual(signedOut?.provider?.slug, "claude")
        XCTAssertNotNil(signedOut?.unavailable)
    }

    func testADraftNeverFallsBackOntoIt() throws {
        let src = sources([empty], engines: [claudeSignedOut])
        let engines = SessionProviderChoices.engines(sources: src, preferred: [EnginePick(engine: "claude", provider: "claude")])
        let remembered = SessionProviderChoices.currentEngine(engine: "claude", provider: "claude", engines: engines, sources: src)
        XCTAssertNotNil(remembered.unavailable)
        XCTAssertNil(SessionProviderChoices.draftFallback(remembered: remembered, engines: engines,
                                                          engineHealth: [claudeSignedOut]))
        // With a key that has a model beside it, that one is where the draft goes.
        let withDeepSeek = sources([empty, deepseek], engines: [claudeSignedOut])
        let both = SessionProviderChoices.engines(sources: withDeepSeek, preferred: [EnginePick(engine: "claude", provider: "claude")])
        let rememberedBoth = SessionProviderChoices.currentEngine(engine: "claude", provider: "claude", engines: both,
                                                                  sources: withDeepSeek)
        XCTAssertEqual(SessionProviderChoices.draftFallback(remembered: rememberedBoth, engines: both,
                                                            engineHealth: [claudeSignedOut]),
                       EnginePick(engine: "claude", provider: "deepseek"))
    }

    /// The new-machine card's Use an API Key lands on a key a session can start on, never on this one.
    func testUseAnApiKeyPassesOverIt() throws {
        let engines = SessionProviderChoices.engines(sources: sources([empty, deepseek]))
        XCTAssertEqual(MachineSetup.firstKey(in: engines, preferring: "claude"),
                       EnginePick(engine: "claude", provider: "deepseek"))
        XCTAssertNil(MachineSetup.firstKey(in: SessionProviderChoices.engines(sources: sources([empty])), preferring: "claude"))
    }

    func testTheWordsAreTheBoards() {
        XCTAssertEqual(KeyNoModels.composerNote("My endpoint"),
                       "“My endpoint” has no models configured, so a session can't start on it.")
        XCTAssertEqual(KeyNoModels.addModel, "Add a model →")
        XCTAssertEqual(KeyNoModels.useAnotherProvider, "Use another provider")
        XCTAssertEqual(KeyNoModels.menuNote, "No models configured on this key. Sessions on it need at least one.")
        XCTAssertEqual(KeyNoModels.menuAddModel, "Add a model in Settings →")
        XCTAssertEqual(KeyNoModels.sendHint("My endpoint"), "Add a model to “My endpoint” first")
        XCTAssertEqual(KeyNoModels.editWarning,
                       "No models configured. You can save this key, but no session can start on it until you add one.")
    }
}
