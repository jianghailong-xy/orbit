import Foundation

/// Approved landing-check baseline/hold & legacy confirmation copy, mirrored by the native clients.
public enum LandingCheckCopy {
    /// The words in one UI language, read from the shared catalog; the static members below are the English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func w(_ key: String) -> String { l10n.t(key) }

        public var label: String { w(OrbitL10n.Projects.landingCheckLabel) }
        public var confirmTitle: String { w(OrbitL10n.Projects.landingCheckConfirmTitle) }
        public var confirmAction: String { w(OrbitL10n.Common.confirm) }
        public var applies: String { w(OrbitL10n.Projects.landingCheckApplies) }
        public var waiting: String { w(OrbitL10n.Projects.landingCheckWaiting) }
        public var resumes: String { w(OrbitL10n.Projects.landingCheckResumes) }
        public var baselineBody: String { w(OrbitL10n.Projects.landingCheckBaselineBody) }
        public var held: String { w(OrbitL10n.Projects.landingCheckHeld) }
        public var upstream: String { w(OrbitL10n.Projects.landingCheckUpstream) }
        public var tip: String { w(OrbitL10n.Projects.landingCheckTip) }
        public var baseline: String { w(OrbitL10n.Projects.landingCheckBaseline) }
        public var viewHeld: String { w(OrbitL10n.Projects.landingCheckViewHeld) }
        public func attribution(_ passed: Bool) -> String {
            w(passed ? OrbitL10n.Projects.landingBaselinePasses : OrbitL10n.Projects.landingBaselineAlsoFails)
        }
        public func title(_ branch: String) -> String {
            l10n.t(OrbitL10n.Projects.landingBaselineTitle, ["branch": .text(branch)])
        }
    }

    static let en = Words(OrbitL10n(.en))

    public static var label: String { en.label }
    public static var confirmTitle: String { en.confirmTitle }
    public static var confirmAction: String { en.confirmAction }
    public static var applies: String { en.applies }
    public static var waiting: String { en.waiting }
    public static var resumes: String { en.resumes }
    public static var baselineBody: String { en.baselineBody }
    public static var held: String { en.held }
    public static var upstream: String { en.upstream }
    public static var tip: String { en.tip }
    public static var baseline: String { en.baseline }
    public static var viewHeld: String { en.viewHeld }

    public static func attribution(_ passed: Bool) -> String { en.attribution(passed) }

    public static func timelineText(_ entry: IntegrationTimelineEntry, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        entry.kind == "CHECK_FINISHED" && entry.data?["scope"]?.stringValue == "BASELINE"
            ? Words(l10n).attribution(entry.checkPassed) : entry.text
    }

    /// Older result events omit scope; only the newest claim/round has matching recorded results.
    public static func scopedEntries(_ entries: [IntegrationTimelineEntry], landing: SessionLandingView,
                                     jobID: String) -> [IntegrationTimelineEntry] {
        guard let attempt = landing.currentAttempt, attempt.jobId == jobID else { return entries }
        return entries.map { entry in
            if entry.data?["scope"]?.stringValue != nil { return entry }
            guard entry.claim == attempt.claim, entry.round == attempt.round,
                  let check = entry.check, check.name == "LANDING_CHECK", check.index > 0,
                  landing.checks.indices.contains(check.index - 1),
                  landing.checks[check.index - 1].scope == "BASELINE" else { return entry }
            var data = entry.data ?? [:]
            data["scope"] = .string("BASELINE")
            return IntegrationTimelineEntry(id: entry.id, seq: entry.seq, kind: entry.kind, at: entry.at,
                claim: entry.claim, round: entry.round, check: entry.check, phase: entry.phase,
                step: entry.step, reason: entry.reason, data: data, text: entry.text, derived: entry.derived)
        }
    }

    public static func title(_ branch: String) -> String { en.title(branch) }
}
