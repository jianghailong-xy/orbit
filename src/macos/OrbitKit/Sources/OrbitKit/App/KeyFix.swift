import Foundation

/// Fix with an agent on a key whose connection test failed (docs/mocks/provider-connect-fix-with-agent): the
/// panel's words, the message a New Session opens with, and the hand-off that carries it there.
///
/// The message holds what an agent can act on and nothing secret: the key's name and slug (an agent changes
/// a key by slug, and a key saved turned off is in no provider list it reads), what kind of key it is, the
/// protocol, the endpoint, the model tested and the error. Never the key — and since an error body or an
/// endpoint can echo a credential back, both are scrubbed before they are put in. Mirrors web's
/// `lib/keyFixPrompt.ts` and the panel on its `ProviderConnectPage`.
public enum KeyFix {
    // The failure panel (board ②): one way forward, and saving without it as a link.
    public static func testFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersTestFailed) }
    public static func fixWithAgent(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersFixWithAgent) }
    public static func saveAnyway(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersSaveAnyway) }
    public static func help(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersFixWithAgentHelp) }
    public static func testing(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersTestingConnection) }
    public static func testAndEnable(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersTestAndEnable) }
    public static func useIt(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.keyFixUseIt) }
    public static func dismiss(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.dismiss) }

    public static let testFailed = testFailed(OrbitL10n(.en))
    public static let fixWithAgent = fixWithAgent(OrbitL10n(.en))
    public static let saveAnyway = saveAnyway(OrbitL10n(.en))
    public static let help = help(OrbitL10n(.en))
    public static let testing = testing(OrbitL10n(.en))
    /// A key that is off (board ⑤): tested with the key it holds, and turned on only if that passes.
    public static let testAndEnable = testAndEnable(OrbitL10n(.en))

    // The New Session that already holds a draft (board ④): the message waits above the composer.
    public static func ready(_ label: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.keyFixReady, ["label": .text(label)])
    }
    public static let useIt = useIt(OrbitL10n(.en))
    public static let dismiss = dismiss(OrbitL10n(.en))

    /// What the message says about a key.
    public struct Facts: Equatable, Sendable {
        public var label: String
        public var slug: String
        /// `custom endpoint`, or the vendor's key ("DeepSeek key") — `kind(presetSlug:)`.
        public var kind: String
        public var runtime: String
        public var baseUrl: String
        /// The model the test asked with, when there was one.
        public var model: String?
        public var error: String
        /// Whether pressing the button saved the key turned off.
        public var savedOff: Bool

        public init(label: String, slug: String, kind: String, runtime: String, baseUrl: String,
                    model: String?, error: String, savedOff: Bool) {
            self.label = label
            self.slug = slug
            self.kind = kind
            self.runtime = runtime
            self.baseUrl = baseUrl
            self.model = model
            self.error = error
            self.savedOff = savedOff
        }
    }

    /// The protocol a key's endpoint speaks, named for a person rather than by the engine that speaks it.
    private static let protocols: [String: String] = [
        "claude": "Anthropic Messages protocol",
        "codex": "OpenAI Responses protocol",
        "kimi": "Moonshot protocol",
        "antigravity": "Gemini protocol",
        "grok": "xAI protocol",
        "cursor": "Cursor protocol",
    ]

    /// Each vendor by the company's own name, as web's `vendorName(vendorOf(preset))` says it.
    private static let vendors: [String: String] = [
        "anthropic": "Anthropic", "openai": "OpenAI", "gemini": "Google Gemini", "deepseek": "DeepSeek",
        DshRuntime.presetSlug: "DeepSeek", "moonshot": "Moonshot (Kimi)", "xai": "xAI",
        CursorRuntime.keyPreset: "Cursor", "glm": "Z.AI (GLM)", "minimax": "MiniMax", "qwen": "Qwen",
        "qwen-coding-plan": "Qwen",
    ]

    /// What kind of key it is: its vendor's ("DeepSeek key"), or a custom endpoint.
    public static func kind(presetSlug: String?) -> String {
        guard let preset = presetSlug, !preset.isEmpty else { return "custom endpoint" }
        return "\(vendors[preset] ?? preset) key"
    }

    /// The model a test of `key` asks with — the one a session would get by default — unless the form
    /// picked another (`picked`). Empty when the key lists none.
    public static func probeModel(_ key: ConfiguredProvider, picked: String? = nil) -> String {
        let candidates = [picked, key.defaultModel] + key.models.map { Optional($0.value) }
        return candidates.lazy
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty } ?? ""
    }

    private static let redacted = "[redacted]"

    /// An endpoint without what a credential could ride in: user info, query string and fragment.
    public static func scrubEndpoint(_ url: String) -> String {
        let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard var parts = URLComponents(string: trimmed), parts.scheme != nil, parts.host != nil else {
            return scrubText(trimmed)
        }
        parts.user = nil
        parts.password = nil
        parts.query = nil
        parts.fragment = nil
        var out = parts.string ?? trimmed
        if out.hasSuffix("/") { out.removeLast() }
        return out
    }

    /// Text with anything shaped like a credential taken out: the key itself, bearer tokens, `sk-…`-style
    /// keys, `key=`/`token=` values and long opaque strings.
    public static func scrubText(_ text: String, secrets: [String] = []) -> String {
        var out = text
        for secret in secrets {
            let s = secret.trimmingCharacters(in: .whitespacesAndNewlines)
            if s.count >= 6 { out = out.replacingOccurrences(of: s, with: redacted) }
        }
        out = replace(#"\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+"#, in: out, with: "$1 \(redacted)", caseInsensitive: true)
        out = replace(#"\b(api[_-]?key|key|token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"'&,;]+"#,
                      in: out, with: "$1$2\(redacted)", caseInsensitive: true)
        out = replace(#"\b(sk|pk|rk|ak)[-_][A-Za-z0-9_-]{8,}"#, in: out, with: redacted)
        out = replace(#"\b[A-Za-z0-9_-]{32,}\b"#, in: out, with: redacted)
        return out
    }

    private static func replace(_ pattern: String, in text: String, with template: String,
                                caseInsensitive: Bool = false) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: caseInsensitive ? [.caseInsensitive] : [])
        else { return text }
        return regex.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: template)
    }

    /// The New Session's first message (board ③).
    public static func prompt(_ facts: Facts, secrets: [String] = []) -> String {
        let proto = protocols[facts.runtime] ?? "\(facts.runtime) protocol"
        let tested = facts.model.map { $0.isEmpty ? "" : " with model \($0)" } ?? ""
        return [
            "The API key “\(facts.label)” (slug \(facts.slug), \(facts.kind), \(proto), base URL \(scrubEndpoint(facts.baseUrl)))",
            "failed its connection test\(tested): \(scrubText(facts.error, secrets: secrets)).",
            facts.savedOff ? "It is saved as disabled." : "",
            "Find out why and fix its settings with provider_update (endpoint, protocol or models).",
            "You cannot see the key itself: if the key is what's wrong, tell me instead.",
        ]
        .filter { !$0.isEmpty }
        .joined(separator: " ")
    }
}

/// The hand-off from a key's form to a New Session (board ④): held by the app until a New Session takes
/// it — filling an empty draft once, or waiting above one already typed to be used or dismissed.
public struct KeyFixHandoff: Equatable, Sendable {
    public let label: String
    public let text: String

    public init(label: String, text: String) {
        self.label = label
        self.text = text
    }
}
