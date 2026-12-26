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

    private static func vendorName(_ key: ConfiguredProvider, l10n: OrbitL10n) -> String {
        let vendor: String
        if let preset = key.presetSlug, !preset.isEmpty {
            vendor = preset == DshRuntime.presetSlug ? "deepseek" : preset
        } else {
            vendor = "custom"
        }
        if vendor == "custom" { return l10n.t(OrbitL10n.Settings.providersCustom) }
        return vendorNames[vendor] ?? vendor
    }

    private static func list(_ items: [String], l10n: OrbitL10n) -> String {
        items.count <= 1 ? (items.first ?? "") : RunnerPageCopy.runnerNamesTwo(
            first: items.dropLast().joined(separator: RunnerPageCopy.namesComma(l10n)), second: items[items.count - 1], l10n: l10n)
    }

    public static func make(keys: [ConfiguredProvider], runner: Runner, l10n: OrbitL10n = OrbitL10n(.en)) -> EngineKeysFooter {
        let enabled = keys.filter { $0.enabled != false }
        guard !enabled.isEmpty else {
            return EngineKeysFooter(tag: RunnerPageCopy.engineKeysOr(l10n), lead: RunnerPageCopy.engineKeysLead(l10n),
                                    rest: RunnerPageCopy.engineKeysRest(l10n), button: RunnerPageCopy.engineKeysConnect(l10n),
                                    hasKeys: false)
        }
        var vendors: [String] = []
        for key in enabled where !vendors.contains(vendorName(key, l10n: l10n)) { vendors.append(vendorName(key, l10n: l10n)) }
        let installed = Set((runner.engines ?? []).filter { $0.installed == true }.map(\.engine))
        let runs = ProviderEngines.all
            .filter { engine in installed.contains(engine) && enabled.contains { ProviderEngines.of($0).contains(engine) } }
            .map(ProviderEngines.cliName)
        let count = enabled.count
        let whose = vendors.joined(separator: RunnerPageCopy.namesComma(l10n))
        let rest = runs.isEmpty
            ? l10n.t(count == 1 ? OrbitL10n.Projects.runnerKeysNoneOne : OrbitL10n.Projects.runnerKeysNoneMany,
                     ["vendors": .text(whose)])
            : l10n.t(count == 1 ? OrbitL10n.Projects.runnerKeysAlsoRunOne : OrbitL10n.Projects.runnerKeysAlsoRunMany,
                     ["vendors": .text(whose), "engines": .text(list(runs, l10n: l10n))])
        return EngineKeysFooter(tag: RunnerPageCopy.engineKeysTag(l10n),
                                lead: l10n.t(OrbitL10n.Projects.runnerKeysCount, ["count": .number(count)]), rest: rest,
                                button: RunnerPageCopy.engineKeysManage(l10n), hasKeys: true)
    }
}
