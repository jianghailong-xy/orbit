import Foundation

/// The landing's pull request states (docs/mocks/protected-branch-landing 02, owner 2026-11-23; design §11.2),
/// drawn from the `pullRequest` block the landing read models carry. A port of the web's `pullRequestCard`
/// (`src/web/src/components/LandingPullRequest.tsx`): one function reads the block into the card's words, so a
/// test can pin every state, and the apps only draw it. Its words are held to that file by
/// `LandingPullRequestCopyParityTests`.
public enum LandingPullRequestWords {
    /// The words in one UI language, read from the shared catalog; the static members below are the English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var view: String { l10n.t(OrbitL10n.Projects.landingPrView) }
        public var review: String { l10n.t(OrbitL10n.Projects.landingPrReview) }
        public var log: String { l10n.t(OrbitL10n.Projects.landingPrLog) }
        public var settings: String { l10n.t(OrbitL10n.Projects.landingPrSettings) }
        public var tip: String { l10n.t(OrbitL10n.Projects.landingPrTip) }
        public var tipLink: String { l10n.t(OrbitL10n.Projects.landingPrTipLink) }
        public var dismiss: String { l10n.t(OrbitL10n.Projects.landingPrDismiss) }
        public var openSession: String { l10n.t(OrbitL10n.Projects.landingFixOpenSessionLink) }
    }

    static let en = Words(OrbitL10n(.en))

    public static var view: String { en.view }
    public static var review: String { en.review }
    public static var log: String { en.log }
    public static var settings: String { en.settings }
    public static var tip: String { en.tip }
    public static var tipLink: String { en.tipLink }
    public static var dismiss: String { en.dismiss }
    public static var openSession: String { en.openSession }
}

public struct LandingPullRequestCard: Equatable, Sendable {
    public enum Stage: String, Sendable {
        case opened = "OPENED", waitingForReview = "WAITING_FOR_REVIEW", checkFailed = "CHECK_FAILED"
        case catchingUp = "CATCHING_UP", merged = "MERGED", closed = "CLOSED", fellBack = "FELL_BACK"
    }
    public enum Tone: String, Sendable { case blue, green, red, amber }
    public enum Segment: String, Sendable { case passed, failed, pending }
    public enum Destination: Equatable, Sendable {
        /// A page on GitHub.
        case web(String)
        /// The workspace's settings, at its Landing section.
        case workspaceLanding(String?)
    }
    public struct Action: Equatable, Sendable {
        public let label: String
        public let destination: Destination
    }

    public let stage: Stage
    public let head: String
    /// "2 of 6", "6 of 6 ✓", or nil when the card keeps nothing at the right.
    public let right: String?
    public let detail: String
    public let tone: Tone
    /// One segment per required check.
    public let segments: [Segment]
    public let actions: [Action]

    /// The card for one pull request block. `main` is the branch the landing targets.
    public static func make(_ pr: LandingPullRequestView, main: String, workspaceId: String? = nil,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> LandingPullRequestCard {
        typealias P = OrbitL10n.Projects
        let words = LandingPullRequestWords.Words(l10n)
        let workspaceId = workspaceId ?? pr.workspaceId
        let number = pr.number.map { "#\($0)" } ?? ""
        let view: [Action] = (pr.url.flatMap { $0.isEmpty ? nil : $0 }).map {
            [Action(label: words.view, destination: .web($0))]
        } ?? []
        let passed = pr.checks.passed, required = pr.checks.required, failed = pr.checks.failed
        let segments: [Segment] = (0..<max(required, 0)).map { i in
            i < passed ? .passed : i < passed + failed.count ? .failed : .pending
        }
        let count = l10n.t(P.landingPrCount, ["passed": .number(passed), "required": .number(required)])
        let url = pr.url.flatMap { $0.isEmpty ? nil : $0 }

        if pr.state == "MERGED" {
            let sha = pr.mergedSha.map { " · \($0.prefix(7))" } ?? ""
            return LandingPullRequestCard(
                stage: .merged,
                head: l10n.t(P.landingPrLandedBy, ["number": .text(number)]).trimmingCharacters(in: .whitespaces),
                right: nil, detail: l10n.t(P.landingPrMergedInto, ["main": .text(main)]) + sha, tone: .green,
                segments: segments, actions: view)
        }
        if pr.state == "CLOSED" {
            return LandingPullRequestCard(
                stage: .closed, head: l10n.t(P.landingPrClosed), right: nil,
                detail: l10n.t(P.landingPrClosedDetail, ["number": .text(number)]).replacingOccurrences(of: "  ", with: " "),
                tone: .red, segments: segments, actions: view)
        }
        if pr.condition == "CHECK_FAILED", let first = failed.first {
            let log = (first.url.flatMap { $0.isEmpty ? nil : $0 }).map {
                [Action(label: words.log, destination: .web($0))]
            } ?? []
            return LandingPullRequestCard(
                stage: .checkFailed, head: l10n.t(P.landingPrCheckFailed, ["check": .text(first.name)]), right: nil,
                detail: l10n.t(P.landingPrCheckFailedDetail),
                tone: .red, segments: segments, actions: log + view)
        }
        if let refusal = pr.refusal, refusal.via == "PUSH_AS_ME" {
            return LandingPullRequestCard(
                stage: .fellBack, head: l10n.t(P.landingPrFellBack), right: l10n.t(P.landingPrPushRefused),
                detail: l10n.t(P.landingPrFellBackDetail,
                               ["main": .text(main), "message": .text(refusal.message), "number": .text(number)]),
                tone: .amber, segments: segments,
                actions: view + [Action(label: words.settings, destination: .workspaceLanding(workspaceId))])
        }
        if pr.condition == "BEHIND" {
            return LandingPullRequestCard(
                stage: .catchingUp, head: l10n.t(P.landingPrCatchingUp, ["main": .text(main)]), right: count,
                detail: l10n.t(P.landingPrCatchingUpDetail, ["main": .text(main)]),
                tone: .blue, segments: segments, actions: view)
        }
        if ["REVIEW_REQUIRED", "CHANGES_REQUESTED", "MERGEABLE"].contains(pr.condition ?? "") {
            return LandingPullRequestCard(
                stage: .waitingForReview, head: l10n.t(P.landingPrWaiting), right: "\(count) ✓",
                detail: l10n.t(P.landingPrWaitingDetail, ["main": .text(main)]),
                tone: .blue, segments: segments,
                actions: url.map { [Action(label: words.review, destination: .web($0))] } ?? [])
        }
        return LandingPullRequestCard(
            stage: .opened, head: l10n.t(P.landingPrOpened), right: count,
            detail: l10n.t(P.landingPrOpenedDetail, ["main": .text(main)]),
            tone: .blue, segments: segments, actions: view)
    }

    /// The Faster tip belongs under a card that waits for review, while the workspace is not on Push as me.
    /// `workspaceMode` is the workspace's own `landingMode`, when the app has it; `pushAsMe` overrides it.
    public func showsTip(workspaceMode: String?, pushAsMe: Bool = false, hidden: Bool) -> Bool {
        stage == .waitingForReview && !pushAsMe && workspaceMode != "PUSH_AS_ME" && !hidden
    }
}

/// The workspace's landing setting (docs/mocks/protected-branch-landing, option A, owner 2026-11-23): a "Landing"
/// section with both choices visible, so "faster" and "needs the right to push" sit side by side. A port of the
/// web's `WorkspaceLandingSetting`.
public enum WorkspaceLandingCopy {
    /// The section's words in one UI language, the web's `landingWords`.
    public struct Words: Sendable {
        private let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n = OrbitL10n(.en)) { self.l10n = l10n }

        private typealias P = OrbitL10n.Projects

        public var section: String { l10n.t(P.landingWorkspaceSection) }
        public var lead: String { l10n.t(P.landingWorkspaceLead) }
        /// The lead as a row's title, without its full stop.
        public var leadTitle: String { String(lead.dropLast([".", "。"].contains(lead.last) ? 1 : 0)) }
        public var pullRequest: String { l10n.t(P.landingWorkspacePullRequest) }
        public var pullRequestBody: String { l10n.t(P.landingWorkspacePullRequestBody) }
        public var pushAsMe: String { l10n.t(P.landingSettingsTransportPushAsMe) }
        public var pushAsMeBody: String { l10n.t(P.landingWorkspacePushAsMeBody) }
        public var defaultBadge: String { l10n.t(P.landingWorkspaceDefault) }
        public var notConnected: String { l10n.t(P.landingWorkspaceNotConnected) }
        public var connect: String { l10n.t(P.landingWorkspaceConnect) }
        public var notGithub: String { l10n.t(P.landingWorkspaceNotGithub) }
        public var refused: String { l10n.t(P.landingWorkspaceRefused) }
        public var connectAgain: String { l10n.t(P.landingWorkspaceConnectAgain) }
        public var review: String { l10n.t(P.landingPrReview) }

        public func permissionsText(account: String) -> String {
            l10n.t(P.landingWorkspacePermissions, ["account": .text(account)])
        }

        public func refusalText(branch: String, repo: String?, message: String) -> String {
            guard let repo else {
                return l10n.t(P.landingWorkspaceRefusal, ["branch": .text(branch), "message": .text(message)])
            }
            return l10n.t(P.landingWorkspaceRefusalOnRepo,
                          ["branch": .text(branch), "repo": .text(repo), "message": .text(message)])
        }
    }

    /// `owner/repo` of a GitHub URL, for the refusal notice.
    public static func repoSlug(_ url: String?) -> String? {
        guard let url,
              let regex = try? NSRegularExpression(pattern: #"github\.com[/:]([^/]+/[^/.]+?)(?:\.git)?/?$"#),
              let match = regex.firstMatch(in: url, range: NSRange(url.startIndex..., in: url)),
              let range = Range(match.range(at: 1), in: url) else { return nil }
        return String(url[range])
    }

    /// Whether the Push as me row can be chosen: GitHub is connected and the workspace came from it.
    public static func pushAsMeEnabled(_ landing: WorkspaceLandingView) -> Bool { landing.pushAsMe.available }

    /// The refusal notice shows only while the workspace is on Push as me.
    public static func refusal(_ landing: WorkspaceLandingView) -> WorkspaceLandingView.Refusal? {
        landing.mode == "PUSH_AS_ME" ? landing.lastRefusal : nil
    }
}
