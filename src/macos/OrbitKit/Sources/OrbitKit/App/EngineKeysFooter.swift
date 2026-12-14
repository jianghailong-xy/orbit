import Foundation

/// The foot of a machine's Engines card, in the web's words (`EngineKeysFooter.tsx`): the account's API
/// keys as the other way to run every engine above. With no key it says what a key is and offers
/// Connect a provider; with keys, how many, whose, and which of the engines installed here they run.
public struct EngineKeysFooter: Equatable, Sendable {
    public let tag: String
    /// The bold lead: "Run any engine above on an API key", or "3 API keys".
    public let lead: String
    public let rest: String
    public let button: String
    public let hasKeys: Bool

    private static let vendorNames = [
        "anthropic": "Anthropic", "openai": "OpenAI", "gemini": "Google Gemini", "deepseek": "DeepSeek",
        "moonshot": "Moonshot (Kimi)", "glm": "Z.AI (GLM)", "minimax": "MiniMax", "qwen": "Qwen", "custom": "Custom",
    ]

    private static func vendorName(_ key: ConfiguredProvider) -> String {
        let vendor: String
        if let preset = key.presetSlug, !preset.isEmpty {
            vendor = preset == DshRuntime.presetSlug ? "deepseek" : preset
        } else {
            vendor = "custom"
        }
        return vendorNames[vendor] ?? vendor
    }

    private static func list(_ items: [String]) -> String {
        items.count <= 1 ? (items.first ?? "") : "\(items.dropLast().joined(separator: ", ")) and \(items[items.count - 1])"
    }

    public static func make(keys: [ConfiguredProvider], runner: Runner) -> EngineKeysFooter {
        let enabled = keys.filter { $0.enabled != false }
        guard !enabled.isEmpty else {
            return EngineKeysFooter(tag: RunnerPageCopy.ENGINE_KEYS_OR, lead: RunnerPageCopy.ENGINE_KEYS_LEAD,
                                    rest: RunnerPageCopy.ENGINE_KEYS_REST, button: RunnerPageCopy.ENGINE_KEYS_CONNECT,
                                    hasKeys: false)
        }
        var vendors: [String] = []
        for key in enabled where !vendors.contains(vendorName(key)) { vendors.append(vendorName(key)) }
        let installed = Set((runner.engines ?? []).filter { $0.installed == true }.map(\.engine))
        let runs = ProviderEngines.all
            .filter { engine in installed.contains(engine) && enabled.contains { ProviderEngines.of($0).contains(engine) } }
            .map(ProviderEngines.cliName)
        let count = enabled.count
        let whose = "(\(vendors.joined(separator: ", ")))"
        let rest = runs.isEmpty
            ? "\(whose) — none of the engines installed here \(count == 1 ? "runs it" : "runs them")."
            : "\(whose) also \(count == 1 ? "runs" : "run") \(list(runs)) here."
        return EngineKeysFooter(tag: RunnerPageCopy.ENGINE_KEYS_TAG,
                                lead: count == 1 ? "1 API key" : "\(count) API keys", rest: rest,
                                button: RunnerPageCopy.ENGINE_KEYS_MANAGE, hasKeys: true)
    }
}
