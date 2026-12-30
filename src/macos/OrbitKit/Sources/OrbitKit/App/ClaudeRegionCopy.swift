import Foundation

/// The Claude region check's words — a hand-copy of the web's `src/web/src/lib/claudeRegionCopy.ts`
/// (docs/claude-region-check-contract.md, "Copy of record"; boards 02–04 of
/// docs/mocks/claude-region-check), held to it by `ClaudeRegionCopyParityTests`. Names match the
/// web's, for the words these apps draw. Kept apart from `RunnerPageCopy`, whose names correspond one
/// to one with runnerCopy.ts. `machine` is the runner's name and `region` is `Runner.region.name`,
/// never a place read out of a sentence.
public enum ClaudeRegionCopy {
    /// The code every region refusal carries (`CLAUDE_REGION_UNSUPPORTED`, src/shared/src/dto.ts): the
    /// start of a held session's `error`, and the session card's subject.
    public static let CLAUDE_REGION_UNSUPPORTED = "CLAUDE_REGION_UNSUPPORTED"

    /// Anthropic's own page (`CLAUDE_REGIONS_SOURCE_URL`, src/shared/src/claude-regions.ts), linked
    /// wherever a sentence says Anthropic doesn't offer Claude somewhere.
    public static func supportedRegions(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.claudeRegionSupportedRegions) }
    public static let CLAUDE_REGION_SUPPORTED_REGIONS = supportedRegions(OrbitL10n(.en))
    public static let CLAUDE_REGION_SUPPORTED_REGIONS_URL = "https://www.anthropic.com/legal/supported-regions"

    /// The session card's why.
    public static func claudeRegionCantUseAnthropicOn(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.claudeRegionCantUseOn, ["machine": .text(machine)])
    }

    /// The session card's body: the refusal sentence behind its code (contract §9, the shared
    /// `claudeRegionRefusedError`).
    public static func claudeRegionConnectionIsIn(machine: String, region: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.claudeRegionConnectionIsIn, ["machine": .text(machine), "region": .text(region)])
    }

    /// The session card's subject line: the code and the place's ISO code.
    public static func claudeRegionSubject(code: String?) -> String {
        code.map { "\(CLAUDE_REGION_UNSUPPORTED) · \($0)" } ?? CLAUDE_REGION_UNSUPPORTED
    }

    /// When the region was last checked, and where Claude's connection came out: the session card's
    /// machine words, and the second line under the machine page's note.
    public static func claudeRegionChecked(when: String, region: String, viaProxy: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(viaProxy ? OrbitL10n.Settings.claudeRegionCheckedProxy : OrbitL10n.Settings.claudeRegionCheckedNoProxy,
               ["when": .text(when), "region": .text(region)])
    }

    /// The session card's three ways out.
    public static func useAnotherProvider(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.claudeRegionUseAnotherProvider) }
    public static func moveToAnotherMachine(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.claudeRegionMoveToAnotherMachine) }
    public static func checkAgain(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.claudeRegionCheckAgain) }
    public static let CLAUDE_REGION_USE_ANOTHER_PROVIDER = useAnotherProvider(OrbitL10n(.en))
    public static let CLAUDE_REGION_MOVE_TO_ANOTHER_MACHINE = moveToAnotherMachine(OrbitL10n(.en))
    public static let CLAUDE_REGION_CHECK_AGAIN = checkAgain(OrbitL10n(.en))

    /// Check again where a runner page draws it: that page's presses are title case (`RunnerPageCopy`'s
    /// Sign In, Update Engines Now), and board 03 draws its capsule `Check Again`.
    public static func checkAgainTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.claudeRegionCheckAgainTitle) }
    public static let CLAUDE_REGION_CHECK_AGAIN_TITLE = checkAgainTitle(OrbitL10n(.en))

    /// A held session's status words, in the session list and the header.
    public static func anthropicUnavailableOn(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.claudeRegionAnthropicUnavailableOn, ["machine": .text(machine)])
    }

    /// The machine page's attention line, and its Needs Attention card's title.
    public static func attention(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.claudeRegionAttention) }
    public static let CLAUDE_REGION_ATTENTION = attention(OrbitL10n(.en))

    /// The Claude Code row's state, and an Anthropic credential's reason in the pickers.
    public static func notSupported(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.claudeRegionNotSupported) }
    public static let CLAUDE_REGION_NOT_SUPPORTED = notSupported(OrbitL10n(.en))

    /// The note under the machine page's Claude Code row.
    public static func claudeRegionMachineNote(region: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.claudeRegionMachineNote, ["region": .text(region)])
    }

    /// The attention item's detail, as a machine page's Needs Attention card says it (board 03).
    public static func claudeRegionAttentionDetail(region: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.claudeRegionAttentionDetail, ["region": .text(region)])
    }

    /// A grouped Claude Code head's count of its accounts on a blocked machine.
    public static func claudeRegionAccounts(count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.claudeRegionAccountsCount, ["count": .number(count)])
    }

    /// The new session hero's link where nothing on the page fixes the reason: it explains instead.
    public static func details(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.claudeRegionDetails) }
    public static let CLAUDE_REGION_DETAILS = details(OrbitL10n(.en))

    /// Check again could not be asked for (the runner went offline, or is too old to check).
    public static func checkFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.claudeRegionCheckFailed) }
    public static let CLAUDE_REGION_CHECK_FAILED = checkFailed(OrbitL10n(.en))
}
