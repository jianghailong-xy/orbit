import XCTest
@testable import OrbitKit

final class ProviderKeyEditTests: XCTestCase {
    private let key = ConfiguredProvider(slug: "deepseek", label: "DeepSeek", runtime: "claude",
                                         models: [ConfiguredProviderModel(value: "deepseek-v4-pro", label: "DeepSeek V4 Pro"),
                                                  ConfiguredProviderModel(value: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash")],
                                         defaultModel: "deepseek-v4-pro", presetSlug: "deepseek",
                                         baseUrl: "https://api.deepseek.com/anthropic", hasApiKey: true, enabled: true)

    private func changes(name: String? = nil, apiKey: String = "", endpoint: String? = nil,
                         defaultModel: String? = "deepseek-v4-pro", enabled: Bool = true) -> ProviderKeyEdit? {
        ProviderKeyEdit.changes(from: key, name: name ?? key.label, apiKey: apiKey, endpoint: endpoint ?? key.baseUrl!,
                                defaultModel: defaultModel, enabled: enabled)
    }

    func testNothingChangedSendsNothing() {
        XCTAssertNil(changes())
        XCTAssertNil(changes(name: " DeepSeek ", apiKey: "   "))
        XCTAssertFalse(ProviderKeyEdit.canSave(from: key, name: "DeepSeek", apiKey: "", endpoint: key.baseUrl!,
                                               defaultModel: "deepseek-v4-pro", enabled: true))
    }

    func testOnlyWhatChangedIsSent() {
        XCTAssertEqual(changes(name: "Work DeepSeek "), ProviderKeyEdit(label: "Work DeepSeek"))
        XCTAssertEqual(changes(apiKey: " sk-new "), ProviderKeyEdit(apiKey: "sk-new"))
        XCTAssertEqual(changes(endpoint: "https://proxy.example/anthropic"), ProviderKeyEdit(baseUrl: "https://proxy.example/anthropic"))
        XCTAssertEqual(changes(defaultModel: "deepseek-v4.1-flash"), ProviderKeyEdit(defaultModel: "deepseek-v4.1-flash"))
        XCTAssertEqual(changes(enabled: false), ProviderKeyEdit(enabled: false))
    }

    func testAnEmptyNameOrEndpointCannotBeSaved() {
        XCTAssertFalse(ProviderKeyEdit.canSave(from: key, name: "  ", apiKey: "", endpoint: key.baseUrl!,
                                               defaultModel: "deepseek-v4-pro", enabled: true))
        XCTAssertFalse(ProviderKeyEdit.canSave(from: key, name: "DeepSeek", apiKey: "", endpoint: " ",
                                               defaultModel: "deepseek-v4-pro", enabled: true))
        XCTAssertTrue(ProviderKeyEdit.canSave(from: key, name: "DeepSeek", apiKey: "", endpoint: key.baseUrl!,
                                              defaultModel: "deepseek-v4-pro", enabled: false))
    }

    func testTheBodyLeavesOutWhatDidNotChange() throws {
        let data = try JSONEncoder().encode(ProviderKeyEdit(label: "Work"))
        XCTAssertEqual(String(data: data, encoding: .utf8), #"{"label":"Work"}"#)
    }

    func testTheDeleteConfirmationNamesTheKey() {
        XCTAssertEqual(ProviderKeyEdit.deleteTitle(key), "Delete “DeepSeek”?")
    }
}
