import XCTest
@testable import OrbitKit

/// Fix with an agent (docs/mocks/provider-connect-fix-with-agent): the message a New Session opens with holds
/// the key's name and slug, its kind, protocol and endpoint, the model tested and the error — scrubbed — and
/// never the key. Mirrors web's lib/keyFixPrompt.ts.
final class KeyFixTests: XCTestCase {
    private let key = "sk-cp-abcdefghijklmnopqrstuvwxyz0123456789"

    private func facts(error: String, model: String? = "qwen3.8-27b",
                       baseUrl: String = "https://llm.example.internal/v1") -> KeyFix.Facts {
        KeyFix.Facts(label: "My endpoint", slug: "my-endpoint", kind: KeyFix.kind(presetSlug: nil), runtime: "claude",
                     baseUrl: baseUrl, model: model, error: error, savedOff: true)
    }

    func testTheMessageIsTheBoards() {
        let error = #"404 Not Found from https://llm.example.internal/v1/messages — model "qwen3.8-27b" does not exist"#
        XCTAssertEqual(KeyFix.prompt(facts(error: error)),
                       "The API key “My endpoint” (slug my-endpoint, custom endpoint, Anthropic Messages protocol, "
                       + "base URL https://llm.example.internal/v1) failed its connection test with model qwen3.8-27b: "
                       + #"404 Not Found from https://llm.example.internal/v1/messages — model "qwen3.8-27b" does not exist. "#
                       + "It is saved as disabled. Find out why and fix its settings with provider_update (endpoint, "
                       + "protocol or models). You cannot see the key itself: if the key is what's wrong, tell me instead.")
    }

    func testTheMessageNeverHoldsTheKey() {
        let text = KeyFix.prompt(facts(error: "401 Unauthorized: invalid api key \(key)"), secrets: [key])
        XCTAssertTrue(text.contains("slug my-endpoint"))
        XCTAssertTrue(text.contains("401 Unauthorized"))
        XCTAssertTrue(text.contains("provider_update"))
        XCTAssertFalse(text.contains(key))
        // Not even when the caller forgot to name it: an `sk-…` key is taken out by its shape.
        XCTAssertFalse(KeyFix.prompt(facts(error: "invalid api key \(key)")).contains(key))
        // No model tested, nothing said about one; a key not saved off says nothing about that either.
        var untested = facts(error: "timeout", model: nil)
        untested.savedOff = false
        let plain = KeyFix.prompt(untested)
        XCTAssertTrue(plain.contains("failed its connection test: timeout."))
        XCTAssertFalse(plain.contains("saved as disabled"))
    }

    func testTheEndpointLosesWhatACredentialCouldRideIn() {
        XCTAssertEqual(KeyFix.scrubEndpoint(" https://user:secret@llm.example.internal/v1/?key=abc#frag "),
                       "https://llm.example.internal/v1")
        XCTAssertEqual(KeyFix.scrubEndpoint("https://api.deepseek.com/anthropic"), "https://api.deepseek.com/anthropic")
        // Not a URL at all: scrubbed as text.
        XCTAssertEqual(KeyFix.scrubEndpoint("token=abcdef"), "token=[redacted]")
    }

    func testTextLosesAnythingShapedLikeACredential() {
        XCTAssertEqual(KeyFix.scrubText("sent Bearer abc.def-ghi back"), "sent Bearer [redacted] back")
        XCTAssertEqual(KeyFix.scrubText(#"{"api_key": "abc123"}"#), #"{"api_key": "[redacted]"}"#)
        XCTAssertEqual(KeyFix.scrubText("used sk-live_1234567890 here"), "used [redacted] here")
        XCTAssertEqual(KeyFix.scrubText("id 0123456789abcdef0123456789abcdef0 refused"), "id [redacted] refused")
        XCTAssertEqual(KeyFix.scrubText("mine is hunter22 ok", secrets: ["hunter22", "  "]), "mine is [redacted] ok")
        // A short secret is not worth hunting: it would take out ordinary words.
        XCTAssertEqual(KeyFix.scrubText("the cat sat", secrets: ["cat"]), "the cat sat")
    }

    func testTheKindAndProtocolNameTheKeyForAPerson() {
        XCTAssertEqual(KeyFix.kind(presetSlug: nil), "custom endpoint")
        XCTAssertEqual(KeyFix.kind(presetSlug: ""), "custom endpoint")
        XCTAssertEqual(KeyFix.kind(presetSlug: "deepseek"), "DeepSeek key")
        XCTAssertEqual(KeyFix.kind(presetSlug: "deepseek-harness"), "DeepSeek key")
        XCTAssertEqual(KeyFix.kind(presetSlug: "moonshot"), "Moonshot (Kimi) key")
        XCTAssertEqual(KeyFix.kind(presetSlug: "qwen-coding-plan"), "Qwen key")
        var codex = facts(error: "x")
        codex.runtime = "codex"
        XCTAssertTrue(KeyFix.prompt(codex).contains("OpenAI Responses protocol"))
        codex.runtime = "next"
        XCTAssertTrue(KeyFix.prompt(codex).contains("next protocol"))
    }

    func testTheTestAsksWithTheModelASessionWouldGet() {
        let key = ConfiguredProvider(slug: "k", label: "K", runtime: "claude",
                                     models: [ConfiguredProviderModel(value: "m-1", label: "M 1"),
                                              ConfiguredProviderModel(value: "m-2", label: "M 2")],
                                     defaultModel: "m-2")
        XCTAssertEqual(KeyFix.probeModel(key), "m-2")
        XCTAssertEqual(KeyFix.probeModel(key, picked: "m-1"), "m-1")
        XCTAssertEqual(KeyFix.probeModel(ConfiguredProvider(slug: "k", label: "K", runtime: "claude",
                                                            models: [ConfiguredProviderModel(value: "m-1", label: "M 1")])),
                       "m-1")
        XCTAssertEqual(KeyFix.probeModel(ConfiguredProvider(slug: "k", label: "K", runtime: "claude", models: [])), "")
    }

    func testThePanelsWords() {
        XCTAssertEqual(KeyFix.testFailed, "Connection test failed")
        XCTAssertEqual(KeyFix.fixWithAgent, "Fix with an agent")
        XCTAssertEqual(KeyFix.saveAnyway, "Save anyway")
        XCTAssertEqual(KeyFix.help, "Saves this key as disabled and prepares a message for you to review and send.")
        XCTAssertEqual(KeyFix.testAndEnable, "Test and enable")
        XCTAssertEqual(KeyFix.ready("My endpoint"), "A message to fix “My endpoint” is ready.")
        XCTAssertEqual(KeyFix.useIt, "Use it")
        XCTAssertEqual(KeyFix.dismiss, "Dismiss")
    }

    func testTheTestsGoToTheServersRoutes() throws {
        let body = try JSONEncoder().encode(ProviderTestRequest(baseUrl: "https://e.example", apiKey: "k", model: nil,
                                                                runtime: "cursor"))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(json, ["baseUrl": "https://e.example", "apiKey": "k", "runtime": "cursor"])
        let answer = try JSONDecoder().decode(ProviderTestAnswer.self, from: Data(
            #"{"ok":false,"status":401,"message":"401 [redacted]","model":"m-1","enabled":false}"#.utf8))
        XCTAssertEqual(answer, ProviderTestAnswer(ok: false, message: "401 [redacted]", model: "m-1", enabled: false))
    }
}
