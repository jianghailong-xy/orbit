import Foundation

/// Owner requests: what a session asked the account owner to do, as a card in the conversation that
/// asked, and behind a push's actions. Every word and rule the views draw is here, pure and tested;
/// the web says the same things (`lib/ownerRequests.ts`, `components/OwnerRequestCard.tsx`).
public enum OwnerRequests {
    public static let waitingOnYou = OrbitL10n(.en).t(OrbitL10n.Sessions.ownerRequestWaitingOnYou)

    // MARK: localized display titles for system kinds

    /// Derives a localized display title for system-generated OwnerRequest kinds from `(kind, payload)`
    /// (plus `browserSite` / `repoUrlNorm`) while keeping the stored `owner_request.title` canonical English.
    /// Falls back to `request.title` for agent-authored kinds or incomplete payloads.
    public static func displayTitle(_ request: OwnerRequest, l10n: OrbitL10n, projectTitle: String? = nil) -> String {
        displayTitle(
            kind: request.kind,
            title: request.title,
            payload: request.payload,
            browserSite: request.browserSite,
            repoUrlNorm: request.repoUrlNorm,
            projectTitle: projectTitle,
            l10n: l10n
        )
    }

    public static func displayTitle(
        kind: OwnerRequestKind,
        title: String,
        payload: JSONValue? = nil,
        browserSite: String? = nil,
        repoUrlNorm: String? = nil,
        projectTitle: String? = nil,
        l10n: OrbitL10n
    ) -> String {
        let obj: [String: JSONValue]? = {
            if case .object(let dict)? = payload { return dict }
            return nil
        }()
        func nonEmpty(_ value: String?) -> String? {
            guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
            return trimmed
        }
        func payloadString(_ key: String) -> String? {
            guard case .string(let s)? = obj?[key] else { return nil }
            return nonEmpty(s)
        }
        func lastSegment(_ pathOrRepo: String) -> String {
            pathOrRepo.split(separator: "/").last.map(String.init) ?? pathOrRepo
        }
        func extractQuotedTitle(prefix: String, suffix: String) -> String? {
            guard title.hasPrefix(prefix), title.hasSuffix(suffix),
                  title.count > prefix.count + suffix.count else { return nil }
            let start = title.index(title.startIndex, offsetBy: prefix.count)
            let end = title.index(title.endIndex, offsetBy: -suffix.count)
            return nonEmpty(String(title[start..<end]))
        }

        switch kind {
        case .settingsChange:
            if case .array(let changes)? = obj?["changes"], !changes.isEmpty {
                return l10n.t(OrbitL10n.Server.ownerRequestTitleSettingsChange, ["count": .number(changes.count)])
            }
            return title
        case .browserSignIn:
            guard let site = nonEmpty(browserSite) ?? payloadString("browserSite") ?? payloadString("site") else {
                return title
            }
            return l10n.t(OrbitL10n.Server.ownerRequestTitleBrowserSignIn, ["site": .text(site)])
        case .wikiCreate:
            guard let repo = nonEmpty(repoUrlNorm) ?? payloadString("repoUrlNorm") ?? payloadString("repository") else {
                return title
            }
            return l10n.t(OrbitL10n.Server.ownerRequestTitleWikiCreate, ["repository": .text(lastSegment(repo))])
        case .gitIdentity:
            guard let runner = payloadString("runnerName"), let root = payloadString("root") else { return title }
            return l10n.t(
                OrbitL10n.Server.ownerRequestTitleGitIdentity,
                ["runner": .text(runner), "repository": .text(lastSegment(root))]
            )
        case .projectReopen:
            guard let project = nonEmpty(projectTitle) ?? payloadString("projectTitle")
                ?? extractQuotedTitle(prefix: "Reopen project “", suffix: "”?") else { return title }
            return l10n.t(OrbitL10n.Server.ownerRequestTitleProjectReopen, ["project": .text(project)])
        case .landingPolicyChange:
            guard let project = nonEmpty(projectTitle) ?? payloadString("projectTitle")
                ?? extractQuotedTitle(prefix: "Update landing policy for “", suffix: "”?") else { return title }
            return l10n.t(OrbitL10n.Server.ownerRequestTitleLandingPolicyChange, ["project": .text(project)])
        case .decision, .secret, .manualStep, .confirm, .change, .publicPreview:
            return title
        }
    }

    // MARK: per kind

    /// The tag beside the title.
    public static func kindTag(_ kind: OwnerRequestKind, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch kind {
        case .decision:   return l10n.t(OrbitL10n.Sessions.ownerRequestTagDecision)
        case .secret:     return l10n.t(OrbitL10n.Sessions.ownerRequestTagSecret)
        case .manualStep: return l10n.t(OrbitL10n.Sessions.ownerRequestTagSteps)
        case .confirm:    return l10n.t(OrbitL10n.Sessions.ownerRequestTagConfirm)
        case .wikiCreate: return l10n.t(OrbitL10n.Sessions.ownerRequestTagWiki)
        case .settingsChange: return l10n.t(OrbitL10n.Sessions.ownerRequestTagSettings)
        case .browserSignIn: return l10n.t(OrbitL10n.Sessions.ownerRequestTagSignIn)
        case .change: return l10n.t(OrbitL10n.Sessions.ownerRequestTagSetting)
        case .projectReopen: return l10n.t(OrbitL10n.Sessions.ownerRequestTagReopen)
        case .gitIdentity: return l10n.t(OrbitL10n.Sessions.ownerRequestTagGit)
        case .landingPolicyChange: return l10n.t(OrbitL10n.Sessions.ownerRequestTagLandingPolicy)
        case .publicPreview: return l10n.t(OrbitL10n.Sessions.ownerRequestTagPublicPreview)
        }
    }

    /// The card's primary button.
    public static func primaryLabel(_ kind: OwnerRequestKind, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch kind {
        case .decision:   return l10n.t(OrbitL10n.Sessions.ownerRequestSendAnswer)
        case .secret:     return l10n.t(OrbitL10n.Sessions.ownerRequestProvideKey)
        case .manualStep: return l10n.t(OrbitL10n.Sessions.ownerRequestMarkDone)
        case .confirm:    return l10n.t(OrbitL10n.Sessions.ownerRequestConfirm)
        case .wikiCreate: return l10n.t(OrbitL10n.Sessions.ownerRequestCreateWiki)
        case .settingsChange: return l10n.t(OrbitL10n.Sessions.ownerRequestSaveChanges)
        case .browserSignIn: return l10n.t(OrbitL10n.Sessions.ownerRequestOpenBrowser)
        case .change: return l10n.t(OrbitL10n.Sessions.ownerRequestApply)
        case .projectReopen: return l10n.t(OrbitL10n.Sessions.ownerRequestReopen)
        case .gitIdentity: return l10n.t(OrbitL10n.Sessions.ownerRequestSaveAndContinue)
        case .landingPolicyChange: return l10n.t(OrbitL10n.Sessions.ownerRequestConfirmPolicy)
        case .publicPreview: return l10n.t(OrbitL10n.Sessions.ownerRequestMakePublic)
        }
    }

    /// The way out of doing it, which always asks why.
    public static func declineLabel(_ kind: OwnerRequestKind, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(kind == .manualStep ? OrbitL10n.Sessions.ownerRequestCantDoThis : OrbitL10n.Sessions.ownerRequestDeclineEllipsis)
    }

    // MARK: the pending card

    /// A pending request whose deadline has passed. The door refuses it; the sweep writes EXPIRED.
    public static func pastDeadline(_ request: OwnerRequest, now: Date = Date()) -> Bool {
        guard let at = request.expiresAt.flatMap(RelativeTime.parse) else { return false }
        return at <= now
    }

    /// The open owner requests Complete would withdraw. Schedule and condition cards decode
    /// separately from `OwnerRequest` and so never appear in this list.
    public static func questionsCompleteEnds(_ requests: [OwnerRequest], sessionID: String,
                                             now: Date = Date()) -> [OwnerRequest] {
        let key = PublicID.storageKey(sessionID)
        return requests.filter {
            PublicID.storageKey($0.askedBySessionId) == key && $0.state == .pending && !pastDeadline($0, now: now)
        }
    }

    /// "expires in 3d", "expired", or nil when there is no deadline.
    public static func expiryText(_ request: OwnerRequest, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let at = request.expiresAt.flatMap(RelativeTime.parse) else { return nil }
        let left = at.timeIntervalSince(now)
        return left <= 0 ? l10n.t(OrbitL10n.Sessions.ownerRequestExpired)
            : l10n.t(OrbitL10n.Sessions.ownerRequestExpiresIn, ["span": .text(span(left, l10n: l10n))])
    }

    /// The header's right half: "Asked 2m ago · expires in 3d".
    public static func askedLine(_ request: OwnerRequest, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let since = RelativeTime.parse(request.createdAt).map { now.timeIntervalSince($0) } ?? 0
        let ago = since < 10 ? l10n.t(OrbitL10n.Sessions.ownerRequestJustNow)
            : l10n.t(OrbitL10n.Sessions.ownerRequestAgo, ["span": .text(span(since, l10n: l10n))])
        let asked = l10n.t(OrbitL10n.Sessions.ownerRequestAsked, ["ago": .text(ago)])
        return expiryText(request, now: now, l10n: l10n).map { "\(asked) · \($0)" } ?? asked
    }

    /// A span on the card's header, rounded as `RelativeTime.span` rounds it: "12m", "3h 20m", "2d 4h".
    private static func span(_ seconds: TimeInterval, l10n: OrbitL10n) -> String {
        let whole = Int(max(0, seconds))
        func one(_ key: String, _ count: Int) -> String { l10n.t(key, ["count": .number(count)]) }
        if whole < 60 { return one(OrbitL10n.Sessions.ownerRequestSpanSeconds, max(1, whole)) }
        if whole < 3_600 { return one(OrbitL10n.Sessions.ownerRequestSpanMinutes, whole / 60) }
        if whole < 86_400 {
            let hours = whole / 3_600, minutes = whole % 3_600 / 60
            return hours < 6 && minutes > 0
                ? l10n.t(OrbitL10n.Sessions.ownerRequestSpanHoursMinutes, ["hours": .number(hours), "minutes": .number(minutes)])
                : one(OrbitL10n.Sessions.ownerRequestSpanHours, hours)
        }
        let days = whole / 86_400, hours = whole % 86_400 / 3_600
        return days < 3 && hours > 0
            ? l10n.t(OrbitL10n.Sessions.ownerRequestSpanDaysHours, ["days": .number(days), "hours": .number(hours)])
            : one(OrbitL10n.Sessions.ownerRequestSpanDays, days)
    }

    /// "When the task ends, or after 7 days" — what ends a delivered key (design §6.1).
    public static func removedText(_ request: OwnerRequest, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(request.secretScope == "SESSION" ? OrbitL10n.Sessions.ownerRequestRemovedWithSession
            : OrbitL10n.Sessions.ownerRequestRemovedWithTask)
    }

    /// "as DEEPSEEK_API_KEY", or "at ~/.config/key" for a file.
    private static func target(envVar: String, filePath: String?, l10n: OrbitL10n) -> String {
        filePath.map { l10n.t(OrbitL10n.Sessions.ownerRequestTargetFile, ["path": .text($0)]) }
            ?? l10n.t(OrbitL10n.Sessions.ownerRequestTargetEnv, ["name": .text(envVar)])
    }

    /// "Runner HPC as DEEPSEEK_API_KEY", or "… at ~/.config/key" for a file.
    public static func destination(_ spec: OwnerRequestSecretSpec, runner: String,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.ownerRequestDestination, [
            "runner": .text(runner),
            "targets": .text(target(envVar: spec.envVar ?? spec.name, filePath: spec.filePath, l10n: l10n)),
        ])
    }

    /// The line under the key's field, in the secrets design's wording (§7.3), not the mockup's.
    public static func secretNotice(_ spec: OwnerRequestSecretSpec, runner: String,
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(spec.filePath != nil ? OrbitL10n.Sessions.ownerRequestSecretNoticeFile : OrbitL10n.Sessions.ownerRequestSecretNotice,
               ["runner": .text(runner)])
    }

    // MARK: a request asking for several keys (docs/mocks/owner-request-multi-secret)

    /// The keys of a SECRET request asking for several; nil for a single-key one, which keeps its own card.
    public static func multiSecretKeys(_ request: OwnerRequest) -> [OwnerRequestSecretKey]? {
        guard request.kind == .secret, let keys = request.secretSpecs, keys.count > 1 else { return nil }
        return keys
    }

    /// "Provide 2 keys".
    public static func provideKeys(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.ownerRequestProvideKeys, ["count": .number(count)])
    }

    /// Where every key goes, "as" once for a run of env vars: "as A and B", "as A, at ~/k and as C".
    static func keysTargets(_ keys: [OwnerRequestSecretKey], l10n: OrbitL10n, separator: (Int) -> String) -> String {
        var out = ""
        for (index, key) in keys.enumerated() {
            if index > 0 { out += separator(index) }
            let afterEnv = index > 0 && keys[index - 1].filePath == nil
            if key.filePath == nil, afterEnv {
                out += key.envVar ?? key.name
            } else {
                out += target(envVar: key.envVar ?? key.name, filePath: key.filePath, l10n: l10n)
            }
        }
        return out
    }

    /// The Delivered to fact: "Runner HPC as R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY".
    public static func keysDestination(_ keys: [OwnerRequestSecretKey], runner: String,
                                       l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let targets = keysTargets(keys, l10n: l10n) { _ in l10n.t(OrbitL10n.Sessions.ownerRequestListSeparator) }
        return l10n.t(OrbitL10n.Sessions.ownerRequestDestination, ["runner": .text(runner), "targets": .text(targets)])
    }

    /// The outcome line: "Delivered to HPC as R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY".
    public static func keysDelivered(_ keys: [OwnerRequestSecretKey], runner: String,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let targets = keysTargets(keys, l10n: l10n) {
            l10n.t($0 == keys.count - 1 ? OrbitL10n.Sessions.ownerRequestListLast : OrbitL10n.Sessions.ownerRequestListSeparator)
        }
        return l10n.t(OrbitL10n.Sessions.ownerRequestDelivered, ["runner": .text(runner), "targets": .text(targets)])
    }

    /// The one notice under a multi-key card's keys.
    public static func secretKeysNotice(_ keys: [OwnerRequestSecretKey], runner: String,
                                        l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(keys.contains { $0.filePath != nil } ? OrbitL10n.Sessions.ownerRequestKeysNoticeFile
            : OrbitL10n.Sessions.ownerRequestKeysNotice, ["runner": .text(runner)])
    }

    public static func keysOnItsWay(_ count: Int, runner: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.ownerRequestKeysOnTheirWay, ["count": .number(count), "runner": .text(runner)])
    }
    /// "R2_SECRET_ACCESS_KEY did not reach HPC, so neither key was delivered".
    public static func keysDeliveryFailed(_ failedKey: String?, runner: String, count: Int,
                                          l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(count == 2 ? OrbitL10n.Sessions.ownerRequestTwoKeysDidNotReach
            : OrbitL10n.Sessions.ownerRequestManyKeysDidNotReach,
               ["key": .text(failedKey ?? l10n.t(OrbitL10n.Sessions.ownerRequestAKey)), "runner": .text(runner)])
    }
    /// The server's note on a key not delivered only because another key of its request failed.
    static let siblingNotDelivered = "Not delivered: another key of this request did not reach the runner."
    /// The line under that: the failed key's own reason, then what to do.
    public static func keysDeliveryFailedDetail(_ grant: OwnerRequestSecretGrant, count: Int,
                                                l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        failureNote(grant) + l10n.t(count == 2 ? OrbitL10n.Sessions.ownerRequestEnterBothAgain
            : OrbitL10n.Sessions.ownerRequestEnterAllAgain)
    }
    /// The same line while the runner still drops the key it did receive (REMOVING): the keys can be entered again once
    /// it confirms.
    public static func keysDeliveryFailedWhileRemoving(_ grant: OwnerRequestSecretGrant, runner: String, count: Int,
                                                       l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        failureNote(grant) + l10n.t(count == 2 ? OrbitL10n.Sessions.ownerRequestEnterBothAgainOnce
            : OrbitL10n.Sessions.ownerRequestEnterAllAgainOnce, ["runner": .text(runner)])
    }
    /// The runner's reason and a space, when it gave one (a sibling's own note says only that another key failed).
    private static func failureNote(_ grant: OwnerRequestSecretGrant) -> String {
        guard let note = grant.removalNote?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty,
              note != siblingNotDelivered else { return "" }
        return "\(note) "
    }

    /// A multi-key Provide's body, by the names the agent filed the keys under, or nil until every key is filled.
    public static func keysBody(_ keys: [OwnerRequestSecretKey], drafts: [SecretDraft]) -> OwnerRequestSecretBody? {
        guard drafts.count == keys.count else { return nil }
        var parts: [OwnerRequestSecretKeyBody] = []
        for (key, draft) in zip(keys, drafts) {
            switch draft.body {
            case let .value(value, saveAs): parts.append(OwnerRequestSecretKeyBody(name: key.name, value: value, saveAs: saveAs))
            case let .saved(id): parts.append(OwnerRequestSecretKeyBody(name: key.name, savedSecretId: id))
            case .keys, nil: return nil
            }
        }
        return .keys(parts)
    }

    public static let notRecorded = OrbitL10n(.en).t(OrbitL10n.Sessions.ownerRequestNotRecorded)

    // MARK: Chat about this

    /// A request talked about rather than answered: the next send is an ordinary turn to the session
    /// that asked, with the request named in front of the typed words. Nothing is resolved. The web's
    /// `OWNER_REQUEST_CHAT_PREFIX`, `OWNER_REQUEST_CHAT_PLACEHOLDER` and `ownerRequestChatContext`.
    public static let chatPrefix = "About your request: "
    public static let chatPlaceholder = OrbitL10n(.en).t(OrbitL10n.Sessions.ownerRequestChatPlaceholder)

    /// What rides in front of the owner's words: which request, and that it is still open.
    public static func chatContext(_ request: OwnerRequest) -> String {
        "The owner pressed Chat about this on your request “\(request.title)” (owner request \(request.id)). "
            + "It is still open: not marked done and not declined. Their message:"
    }

    // MARK: How a resolution turn reads

    /// Orbit's mark on the turn it queues when a request ends (`ownerRequestResolutionTurn` on the server).
    static let resolutionMark = "This turn was queued by Orbit when the request ended, not typed by a person."
    private static let resolutionHead =
        try? NSRegularExpression(pattern: #"^Orbit owner request (\S+) \([A-Z_]+\) ended (DONE|DECLINED|EXPIRED|WITHDRAWN)[:.] "#)
    private static let resolutionLabels: [String: String] = [
        "DONE": OrbitL10n.Sessions.ownerRequestTurnDone,
        "DECLINED": OrbitL10n.Sessions.ownerRequestTurnDeclined,
        "EXPIRED": OrbitL10n.Sessions.ownerRequestTurnExpired,
        "WITHDRAWN": OrbitL10n.Sessions.ownerRequestTurnWithdrawn,
    ]

    /// The divider drawn for the turn Orbit starts when a request ends, or nil for any other turn
    /// (web parity: `resolutionTurnLabel`). Nobody typed it, so it is not the owner's bubble.
    public static func resolutionTurnLabel(_ text: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard text.contains(resolutionMark), let head = resolutionHead,
              let match = head.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let range = Range(match.range(at: 2), in: text),
              let label = resolutionLabels[String(text[range])] else { return nil }
        return l10n.t(label)
    }

    /// The request a resolution turn tells its session about, in its public spelling (the server writes
    /// the row's UUID into the turn), or nil for any other turn. Nobody typed it, so it never waits in the
    /// reader's tray or the queued tail: the request's own card says where it stands
    /// (docs/mocks/owner-request-ended-turn, option A). Web parity: `resolutionTurnRequestId`.
    public static func resolutionTurnRequestId(_ text: String) -> String? {
        guard text.contains(resolutionMark), let head = resolutionHead,
              let match = head.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let range = Range(match.range(at: 1), in: text) else { return nil }
        return PublicID.toPublic(String(text[range]))
    }

    /// Where each request's ending turn stands, by the request's public id: read once its echo is in the
    /// transcript, else as it waits on the queue — sent into the running turn, or queued, with Send now
    /// while `steerOffered` (a turn runs on an engine that takes one) and no press is out for it
    /// (`steering`). One that settled undelivered keeps its line in the tail instead. Web parity:
    /// `WorkspaceView`'s `resolutionTurns`.
    public static func resolutionTurns(state: TranscriptState, steering: Set<String>,
                                       steerOffered: Bool) -> [String: ResolutionProgress] {
        var out: [String: ResolutionProgress] = [:]
        for item in state.items {
            guard case .user(let bubble) = item, let id = resolutionTurnRequestId(bubble.text) else { continue }
            out[id] = .read(at: bubble.ts)
        }
        for bubble in state.queued where !bubble.undelivered {
            guard let id = resolutionTurnRequestId(bubble.text), out[id] == nil else { continue }
            if bubble.steer { out[id] = .steered; continue }
            let sending = bubble.turnId.map(steering.contains) ?? false
            out[id] = .queued(turnId: bubble.turnId, sending: sending,
                              offersSendNow: steerOffered && !sending && bubble.turnId != nil)
        }
        return out
    }


    /// The secret the owner is typing: held by the card's own state only, never stored, never in a
    /// URL, and emptied the moment it is handed to the request (design §7.2).
    public struct SecretDraft: Equatable, Sendable {
        public var value: String = ""
        public var save: Bool = false
        public var saveAs: String
        public var savedID: String?
        public init(spec: OwnerRequestSecretSpec?) { saveAs = spec?.name ?? "" }
        public init(name: String) { saveAs = name }

        /// The body a press sends, or nil while there is nothing to send.
        public var body: OwnerRequestSecretBody? {
            if let savedID { return .saved(id: savedID) }
            guard !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            let label = saveAs.trimmingCharacters(in: .whitespacesAndNewlines)
            if save && label.isEmpty { return nil }
            return .value(value, saveAs: save ? label : nil)
        }
    }

    /// Whether the primary button may be pressed: a secret needs a key (or a saved one), a decision
    /// an option or words, a git identity a usable name and email; the rest only need to be pending and
    /// inside their deadline.
    public static func canSubmit(_ request: OwnerRequest, draft: SecretDraft, option: Int?, text: String,
                                 identity: OwnerRequestGitIdentityBody? = nil, keyDrafts: [SecretDraft] = [],
                                 now: Date = Date()) -> Bool {
        guard request.state == .pending, !pastDeadline(request, now: now) else { return false }
        switch request.kind {
        case .secret:
            if let keys = multiSecretKeys(request) { return keysBody(keys, drafts: keyDrafts) != nil }
            return draft.body != nil
        case .decision: return option != nil || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .manualStep, .confirm, .wikiCreate, .settingsChange, .browserSignIn, .change, .projectReopen, .landingPolicyChange, .publicPreview: return true
        case .gitIdentity: return identity != nil
        }
    }

    /// The done door's body for a decision, or an empty one for the kinds that only say "done".
    public static func doneBody(_ request: OwnerRequest, option: Int?, text: String) -> OwnerRequestDoneBody {
        guard request.kind == .decision else { return OwnerRequestDoneBody() }
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return OwnerRequestDoneBody(option: option, text: words.isEmpty ? nil : words)
    }

    /// A step's link the card may open: only a web page, because the address is an agent's words.
    public static func openableLink(_ link: String) -> URL? {
        guard let url = URL(string: link), let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else { return nil }
        return url
    }

    // MARK: the resolved line

    /// What came of it: the summary's second line.
    public static func outcomeLine(_ request: OwnerRequest, runner: String,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let note = request.resolutionNote?.trimmingCharacters(in: .whitespacesAndNewlines)
        if request.kind == .projectReopen { return ProjectReopenCopy.outcomeLine(request, l10n: l10n) }
        if request.kind == .landingPolicyChange { return LandingPolicyChangeCopy.outcomeLine(request, l10n: l10n) }
        if request.kind == .browserSignIn, request.state == .declined { return l10n.t(OrbitL10n.Sessions.ownerRequestNotNow) }
        let said = note?.isEmpty == false ? note : nil
        switch request.state {
        case .declined:
            return said.map { l10n.t(OrbitL10n.Sessions.ownerRequestDeclinedNote, ["note": .text($0)]) }
                ?? l10n.t(OrbitL10n.Sessions.ownerRequestDeclined)
        case .expired: return l10n.t(OrbitL10n.Sessions.ownerRequestExpiredUnanswered)
        case .withdrawn:
            return said.map { l10n.t(OrbitL10n.Sessions.ownerRequestWithdrawnNote, ["note": .text($0)]) }
                ?? l10n.t(OrbitL10n.Sessions.ownerRequestWithdrawn)
        case .pending, .done: break
        }
        if let keys = multiSecretKeys(request) { return keysDelivered(keys, runner: runner, l10n: l10n) }
        if request.kind == .secret, let spec = request.secretSpec {
            return l10n.t(OrbitL10n.Sessions.ownerRequestDelivered, [
                "runner": .text(runner),
                "targets": .text(target(envVar: spec.envVar ?? spec.name, filePath: spec.filePath, l10n: l10n)),
            ])
        }
        if request.kind == .decision {
            let label = request.answer?.option.flatMap { index in
                request.options.flatMap { $0.indices.contains(index) ? $0[index].label : nil }
            }
            let said = request.answer?.text?.trimmingCharacters(in: .whitespacesAndNewlines)
            let words = (said?.isEmpty == false) ? said : nil
            if let label {
                return words.map { l10n.t(OrbitL10n.Sessions.ownerRequestAnsweredWith, ["option": .text(label), "text": .text($0)]) } ?? label
            }
            return words.map { l10n.t(OrbitL10n.Sessions.ownerRequestQuoted, ["text": .text($0)]) }
                ?? l10n.t(OrbitL10n.Sessions.ownerRequestAnswered)
        }
        if request.kind == .publicPreview { return l10n.t(OrbitL10n.Sessions.ownerRequestPublicPreviewApproved) }
        if request.kind == .wikiCreate {
            return request.answer?.name.map { l10n.t(OrbitL10n.Sessions.ownerRequestWikiCreatedNamed, ["name": .text($0)]) }
                ?? l10n.t(OrbitL10n.Sessions.ownerRequestWikiCreated)
        }
        if request.kind == .settingsChange {
            return SettingsChangeCopy.changed(SettingsFromConversation.entries(request.payload).count, l10n: l10n)
        }
        if request.kind == .change, let spec = request.changeSpec {
            return ChangeCopy.applied(runner: runner, from: request.answer?.actualBefore ?? spec.before,
                                      to: request.answer?.applied ?? spec.requested, requested: spec.requested, l10n: l10n)
        }
        if request.kind == .browserSignIn {
            return request.browserSite.map { BrowserSignInCopy.signedIn($0, l10n: l10n) }
                ?? l10n.t(OrbitL10n.Sessions.ownerRequestSignedIn)
        }
        if request.kind == .gitIdentity {
            guard let name = request.answer?.name, !name.isEmpty,
                  let email = request.answer?.email, !email.isEmpty else { return l10n.t(OrbitL10n.Sessions.ownerRequestSaved) }
            return GitIdentityCopy.saved(name, email, l10n: l10n)
        }
        return l10n.t(request.kind == .confirm ? OrbitL10n.Sessions.ownerRequestConfirmed : OrbitL10n.Sessions.ownerRequestMarkedDone)
    }

    /// "by Mei": the member who ended it, where that is not the reader. `reader` is nil in a person's own account, where
    /// every answer is theirs.
    public static func byAnother(_ request: OwnerRequest, reader: TeamAccounts.Reader?,
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard request.state != .expired, let id = request.resolvedByUserId,
              let name = reader?.decidedBy(id, l10n: l10n) else { return nil }
        return l10n.t(OrbitL10n.Sessions.ownerRequestByMember, ["name": .text(name)])
    }

    /// "by you", "by Mei" or "by this session": who ended it; nil for an expiry, which names nobody.
    public static func endedBy(_ request: OwnerRequest, reader: TeamAccounts.Reader?,
                               l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard request.state != .expired else { return nil }
        return byAnother(request, reader: reader, l10n: l10n)
            ?? l10n.t(request.resolvedByUserId != nil ? OrbitL10n.Sessions.ownerRequestByYou : OrbitL10n.Sessions.ownerRequestBySession)
    }

    /// "by you · 10:58" — who ended it and when; an expiry names nobody.
    public static func byLine(_ request: OwnerRequest, reader: TeamAccounts.Reader?, now: Date = Date(),
                              l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let who = endedBy(request, reader: reader, l10n: l10n)
        let when = request.resolvedAt.map { EvidenceDecisions.receiptTime($0, now: now) }
        return [who, when].compactMap { $0 }.joined(separator: " · ")
    }

    /// "via iPhone": the device a request was ended from, when the server said.
    public static func deviceLabel(_ client: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let device: String
        switch client {
        case "web": device = l10n.t(OrbitL10n.Sessions.ownerRequestDeviceWeb)
        case "ios": device = "iPhone"
        case "macos": device = "Mac"
        case "android": device = "Android"
        default: return nil
        }
        return l10n.t(OrbitL10n.Sessions.ownerRequestVia, ["device": .text(device)])
    }

    /// A removal the card must state on any request, not only a DONE one (design §6.1, §6.3, §6.4).
    public static func removalToTell(_ grant: OwnerRequestSecretGrant?) -> Bool {
        guard let grant else { return false }
        if grant.state == .removing { return true }
        guard grant.state == .removed, grant.endReason != "DELIVERY_FAILED" else { return false }
        return grant.endReason == "RUNNER_DELETED"
            || !(grant.removalNote?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    }

    private static let grantEndings: [String: String] = [
        "TASK_ENDED": OrbitL10n.Sessions.ownerRequestGrantTaskEnded,
        "SESSION_ENDED": OrbitL10n.Sessions.ownerRequestGrantSessionEnded,
        "EXPIRED": OrbitL10n.Sessions.ownerRequestGrantExpired,
        "WITHDRAWN": OrbitL10n.Sessions.ownerRequestGrantWithdrawn,
        "MOVED": OrbitL10n.Sessions.ownerRequestGrantMoved,
        "RUNNER_DELETED": OrbitL10n.Sessions.ownerRequestGrantRunnerDeleted,
        "KEY_UNREADABLE": OrbitL10n.Sessions.ownerRequestGrantKeyUnreadable,
        "DELIVERY_FAILED": OrbitL10n.Sessions.ownerRequestGrantDeliveryFailed,
    ]

    /// Where a delivered key stands now (design §6): in, being removed, or gone and why.
    /// The grant keeps nobody, so a revoked one says "a member" in a team.
    public static func grantLine(_ grant: OwnerRequestSecretGrant, runner: String, now: Date = Date(),
                                 l10n: OrbitL10n = OrbitL10n(.en), reader: TeamAccounts.Reader? = nil) -> String? {
        let at = { (iso: String) in EvidenceDecisions.receiptTime(iso, now: now) }
        switch grant.state {
        case .active:
            return l10n.t((grant.keyCount ?? 1) > 1 ? OrbitL10n.Sessions.ownerRequestGrantKeysIn
                : OrbitL10n.Sessions.ownerRequestGrantKeyIn, ["time": .text(at(grant.expiresAt))])
        case .removing:
            if !grant.runnerOnline, let seen = grant.runnerLastSeenAt {
                return l10n.t(OrbitL10n.Sessions.ownerRequestRemovalPendingOffline,
                              ["runner": .text(runner), "time": .text(at(seen))])
            }
            return l10n.t(OrbitL10n.Sessions.ownerRequestRemovalPending, ["runner": .text(runner)])
        case .removed:
            if let note = grant.removalNote, note.hasPrefix("Removal unconfirmed") { return note }
            let why = grant.endReason == "REVOKED"
                ? l10n.decided(OrbitL10n.Sessions.ownerRequestGrantRevoked, OrbitL10n.Sessions.ownerRequestGrantRevokedByMember,
                               by: reader?.decidedBy(nil, l10n: l10n))
                : l10n.t(grant.endReason.flatMap { grantEndings[$0] } ?? OrbitL10n.Sessions.ownerRequestGrantRemoved)
            return grant.removalNote.map {
                l10n.t(OrbitL10n.Sessions.ownerRequestGrantRemovedNote, ["reason": .text(why), "note": .text($0)])
            } ?? why
        case .pendingDelivery:
            return nil
        }
    }

    /// The grant a resolved line shows: the whole story on a DONE secret, else only a removal to tell.
    public static func resolvedGrant(_ request: OwnerRequest) -> OwnerRequestSecretGrant? {
        guard request.kind == .secret, let grant = request.secretGrant else { return nil }
        return request.state == .done || removalToTell(grant) ? grant : nil
    }

    // MARK: the account's reads

    /// One session's requests, oldest first: the order they were asked in its conversation.
    public static func forSession(_ requests: [OwnerRequest], sessionID: String) -> [OwnerRequest] {
        let key = PublicID.storageKey(sessionID)
        return requests
            .filter { PublicID.storageKey($0.askedBySessionId) == key }
            .sorted { (RelativeTime.parse($0.createdAt) ?? .distantPast) < (RelativeTime.parse($1.createdAt) ?? .distantPast) }
    }

    /// The request a press on a session's needs-you notice opens: the oldest one it asked that is still
    /// pending, or nil when this device holds none of them yet.
    public static func oldestPending(_ requests: [OwnerRequest], sessionID: String) -> OwnerRequest? {
        forSession(requests, sessionID: sessionID).first { $0.state == .pending }
    }

    /// Two reads (open, and every state) as one list by id, the newer read of a request winning.
    public static func merged(_ lists: [OwnerRequest]...) -> [OwnerRequest] {
        var byID: [String: OwnerRequest] = [:]
        var order: [String] = []
        for list in lists {
            for request in list {
                let key = PublicID.storageKey(request.id)
                if byID[key] == nil { order.append(key) }
                byID[key] = request
            }
        }
        return order.compactMap { byID[$0] }
    }

    /// The request with this id, in either spelling (a push names the UUID).
    public static func find(_ id: String, in requests: [OwnerRequest]) -> OwnerRequest? {
        let key = PublicID.storageKey(id)
        return requests.first { PublicID.storageKey($0.id) == key }
    }

    /// "Remind me later" choices that come back before the deadline.
    public struct SnoozeChoice: Equatable, Sendable, Identifiable {
        public let id: String
        public let label: String
        public let seconds: TimeInterval
    }

    private static let allSnoozeChoices: [SnoozeChoice] = [
        SnoozeChoice(id: "1h", label: OrbitL10n.Sessions.ownerRequestInOneHour, seconds: 3_600),
        SnoozeChoice(id: "4h", label: OrbitL10n.Sessions.ownerRequestInFourHours, seconds: 4 * 3_600),
        SnoozeChoice(id: "1d", label: OrbitL10n.Sessions.ownerRequestTomorrow, seconds: 86_400),
    ]

    public static func snoozeChoices(_ request: OwnerRequest, now: Date = Date(),
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> [SnoozeChoice] {
        let deadline = request.expiresAt.flatMap(RelativeTime.parse) ?? .distantFuture
        return allSnoozeChoices.filter { now.addingTimeInterval($0.seconds) < deadline }
            .map { SnoozeChoice(id: $0.id, label: l10n.t($0.label), seconds: $0.seconds) }
    }

    /// A push's Later: an hour, as the card's first choice.
    public static let laterSeconds: TimeInterval = 3_600

    /// "Reminder 11:58" on a folded card.
    public static func reminderLine(_ until: Date, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.ownerRequestReminder,
               ["time": .text(EvidenceDecisions.receiptTime(RelativeTime.isoString(from: until), now: now))])
    }
}

/// Reminders the owner set with "Remind me later" or a push's Later. The server has no snooze, so a
/// reminder belongs to this device, as the web's belongs to its browser: it folds the card until it
/// comes back, and changes nothing about the request itself.
public struct OwnerRequestSnoozes {
    public static let defaultsKey = "orbit.ownerRequestSnoozes"
    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    /// Live reminders only; an elapsed one is forgotten on the next write.
    public func all(now: Date = Date()) -> [String: Date] {
        let raw = defaults.dictionary(forKey: Self.defaultsKey) as? [String: Double] ?? [:]
        return raw.compactMapValues { $0 > now.timeIntervalSince1970 ? Date(timeIntervalSince1970: $0) : nil }
    }

    public func snooze(_ id: String, until: Date, now: Date = Date()) {
        var next = all(now: now).mapValues(\.timeIntervalSince1970)
        next[PublicID.storageKey(id)] = until.timeIntervalSince1970
        defaults.set(next, forKey: Self.defaultsKey)
    }

    public func wake(_ id: String, now: Date = Date()) {
        var next = all(now: now).mapValues(\.timeIntervalSince1970)
        next[PublicID.storageKey(id)] = nil
        defaults.set(next, forKey: Self.defaultsKey)
    }
}

/// `orbit://owner-request/<id>`: the conversation that asked, landed on that request's card — where
/// a push's "Provide key", "Answer" or "Mark done" leads. It names the request only; the app reads
/// it for `askedBySessionId`. It rides beside `Route` rather than in it, as `SessionRecordLink`
/// does: this names no page of its own.
public enum OwnerRequestLink {
    public static let host = "owner-request"

    public static func url(_ id: String) -> URL {
        URL(string: "\(DeepLink.scheme)://\(host)/\(PublicID.toPublic(id))")!
    }

    /// The request a link names, in its public spelling, or nil for any other link.
    public static func parse(_ url: URL) -> String? {
        guard url.scheme?.lowercased() == DeepLink.scheme, url.host?.lowercased() == host,
              let id = url.pathComponents.first(where: { $0 != "/" && !$0.isEmpty }),
              PublicID.toUUID(id) != nil else { return nil }
        return PublicID.toPublic(id)
    }
}

/// The BROWSER_SIGN_IN card's words (web `BROWSER_SIGN_IN_COPY`). The card opens the runner's browser tab on the web,
/// answers I'm signed in (as the tab's banner does), or says Not now: a command-line login ends on a page that says to
/// close the window, and the owner comes back to the card.
public enum BrowserSignInCopy {
    /// The reason Not now sends the agent, in English whatever language the button is in.
    public static let notNow = OrbitL10n(.en).t(OrbitL10n.Sessions.ownerRequestNotNow)
    public static func signedIn(_ site: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.ownerRequestSignedInTo, ["site": .text(site)])
    }

    /// The "From session …" line, or nil when the server named no session title.
    public static func fromSessionLine(_ request: OwnerRequest, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let title = request.askedBySessionTitle?.trimmingCharacters(in: .whitespacesAndNewlines),
              !title.isEmpty else { return nil }
        return l10n.t(OrbitL10n.Sessions.ownerRequestSignInFrom, ["title": .text(title)])
    }

    /// The runner's browser tab, which only the web draws: `<baseURL>/runners/<id>/browser?control=1`. Nil without a
    /// runner to open it on.
    public static func browserURL(baseURL: URL, runnerId: String?) -> URL? {
        guard let runnerId, !runnerId.isEmpty else { return nil }
        var base = baseURL.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        return URL(string: "\(base)/runners/\(PublicID.toPublic(runnerId))/browser?control=1")
    }
}

/// The CHANGE card's words: the web's `CHANGE_COPY` (lib/ownerRequests.ts), said the same way.
public enum ChangeCopy {
    public static func setting(_ runner: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.ownerRequestChangeSetting, ["runner": .text(runner)])
    }
    public static func runningNow(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.ownerRequestChangeRunning, ["count": .number(n)])
    }
    public static func wasWhenAsked(_ before: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.ownerRequestChangeWas, ["before": .number(before)])
    }
    public static func applied(runner: String, from: Int, to: Int, requested: Int,
                               l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var said: [String: OrbitL10n.Argument] = ["runner": .text(runner), "from": .number(from), "to": .number(to)]
        guard to != requested else { return l10n.t(OrbitL10n.Sessions.ownerRequestChangeApplied, said) }
        said["requested"] = .number(requested)
        return l10n.t(OrbitL10n.Sessions.ownerRequestChangeAppliedOther, said)
    }

    /// The line under the number: what it would do against the live value (nil when equal).
    public static func effect(value: Int, live: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard value != live else { return nil }
        return l10n.t(value < live ? OrbitL10n.Sessions.ownerRequestChangeLowering : OrbitL10n.Sessions.ownerRequestChangeRaising,
                      ["count": .number(value)])
    }
}

/// The GIT_IDENTITY card (the web's `GIT_IDENTITY_COPY` and `gitIdentityValueError`, @orbit/shared): an unattended git
/// write is paused because git has no name or email for one repository on one runner. The title and why are the
/// server's own; these are the card's words under them.
public enum GitIdentityCopy {
    /// The longest name or email an answer may carry (`MAX_GIT_IDENTITY_VALUE`).
    public static let maxValue = 256

    /// Under the form: where the answer goes.
    public static func whereSaved(runner: String, root: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.ownerRequestGitWhere, ["runner": .text(runner), "root": .text(root)])
    }
    public static func pausedCount(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.ownerRequestGitPaused, ["count": .number(n)])
    }
    public static func saved(_ name: String, _ email: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.ownerRequestGitSaved, ["identity": .text("\(name) <\(email)>")])
    }

    /// Why a name or email cannot be saved, as the server says it, or nil when it can. `what` is "name" or "email".
    public static func valueError(_ what: String, _ value: String) -> String? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return "The git \(what) is blank. Enter one." }
        // Scalars, so a CR LF pair, which is one Character, counts too.
        if value.unicodeScalars.contains(where: { $0 == "\r" || $0 == "\n" || $0 == "\0" }) {
            return "The git \(what) must be one line."
        }
        // UTF-16 units, as the server's `value.trim().length` counts them.
        if trimmed.utf16.count > maxValue { return "The git \(what) is longer than \(maxValue) characters." }
        return nil
    }

    /// What a refused answer says after "That was not recorded": the server's own sentence where it sent one.
    public static func refusal(_ error: Error) -> String { ScheduleDisplay.pressFailure(error) }

    /// The body a press sends, or nil while either field cannot be saved.
    public static func body(name: String, email: String) -> OwnerRequestGitIdentityBody? {
        guard valueError("name", name) == nil, valueError("email", email) == nil else { return nil }
        return OwnerRequestGitIdentityBody(name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                                           email: email.trimmingCharacters(in: .whitespacesAndNewlines))
    }
}

/// What a GIT_IDENTITY request's payload holds that the card draws (`GitIdentityPayload`). The payload carries no name
/// or email git already has, so the fields start empty.
public struct GitIdentityRequest: Equatable, Sendable {
    public let runnerName: String
    public let root: String
    public let pausedCount: Int

    /// Nil for a request that is not a GIT_IDENTITY or whose payload names no repository.
    public init?(_ request: OwnerRequest) {
        guard request.kind == .gitIdentity, case .object(let payload)? = request.payload,
              case .string(let runnerName)? = payload["runnerName"],
              case .string(let root)? = payload["root"] else { return nil }
        self.runnerName = runnerName
        self.root = root
        if case .array(let paused)? = payload["paused"] { pausedCount = paused.count } else { pausedCount = 0 }
    }

    public func whereSaved(l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        GitIdentityCopy.whereSaved(runner: runnerName, root: root, l10n: l10n)
    }
    public func pausedLine(l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        pausedCount > 0 ? GitIdentityCopy.pausedCount(pausedCount, l10n: l10n) : nil
    }
}

/// Where the turn telling the asking session one of its requests ended stands (`OwnerRequests.resolutionTurns`).
public enum ResolutionProgress: Equatable, Sendable {
    case queued(turnId: String?, sending: Bool, offersSendNow: Bool)
    case steered
    case read(at: String?)

    /// The card's line, with `time` saying a moment as the card's other times do.
    public func line(time: (String) -> String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch self {
        case .read(let at):
            let read = l10n.t(OrbitL10n.Sessions.ownerRequestProgressRead)
            return at.flatMap(time).map { "\(read) · \($0)" } ?? read
        case .steered:
            return l10n.t(OrbitL10n.Sessions.ownerRequestProgressSteered)
        case .queued(_, let sending, _):
            let queued = l10n.t(OrbitL10n.Sessions.ownerRequestProgressQueued)
            return sending ? "\(queued) · \(l10n.t(OrbitL10n.Sessions.ownerRequestProgressSending))" : queued
        }
    }
}
