import Foundation

/// Owner requests: what a session asked the account owner to do, as a card in the conversation that
/// asked, and behind a push's actions. Every word and rule the views draw is here, pure and tested;
/// the web says the same things (`lib/ownerRequests.ts`, `components/OwnerRequestCard.tsx`).
public enum OwnerRequests {
    public static let waitingOnYou = "Waiting on you"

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
        case .decision, .secret, .manualStep, .confirm, .change:
            return title
        }
    }

    // MARK: per kind

    /// The tag beside the title.
    public static func kindTag(_ kind: OwnerRequestKind) -> String {
        switch kind {
        case .decision:   return "DECISION"
        case .secret:     return "SECRET"
        case .manualStep: return "STEPS"
        case .confirm:    return "CONFIRM"
        case .wikiCreate: return "WIKI"
        case .settingsChange: return "SETTINGS"
        case .browserSignIn: return "SIGN IN"
        case .change: return ChangeCopy.tag
        case .projectReopen: return "REOPEN"
        case .gitIdentity: return GitIdentityCopy.tag
        case .landingPolicyChange: return LandingPolicyChangeCopy.tag
        }
    }

    /// The card's primary button.
    public static func primaryLabel(_ kind: OwnerRequestKind) -> String {
        switch kind {
        case .decision:   return "Send answer"
        case .secret:     return "Provide key"
        case .manualStep: return "Mark done"
        case .confirm:    return "Confirm"
        case .wikiCreate: return "Create wiki"
        case .settingsChange: return SettingsChangeCopy.save
        case .browserSignIn: return BrowserSignInCopy.openBrowser
        case .change: return ChangeCopy.primary
        case .projectReopen: return ProjectReopenCopy.reopen
        case .gitIdentity: return GitIdentityCopy.primary
        case .landingPolicyChange: return LandingPolicyChangeCopy.apply
        }
    }

    /// The way out of doing it, which always asks why.
    public static func declineLabel(_ kind: OwnerRequestKind) -> String {
        kind == .manualStep ? "Can’t do this…" : "Decline…"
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
    public static func expiryText(_ request: OwnerRequest, now: Date = Date()) -> String? {
        guard let at = request.expiresAt.flatMap(RelativeTime.parse) else { return nil }
        let left = at.timeIntervalSince(now)
        return left <= 0 ? "expired" : "expires in \(RelativeTime.span(left))"
    }

    /// The header's right half: "Asked 2m ago · expires in 3d".
    public static func askedLine(_ request: OwnerRequest, now: Date = Date()) -> String {
        let asked = "Asked \(RelativeTime.ago(request.createdAt, now: now) ?? "just now")"
        return expiryText(request, now: now).map { "\(asked) · \($0)" } ?? asked
    }

    /// "When the task ends, or after 7 days" — what ends a delivered key (design §6.1).
    public static func removedText(_ request: OwnerRequest) -> String {
        request.secretScope == "SESSION" ? "When the session ends, or after 7 days"
            : "When the task ends, or after 7 days"
    }

    /// "Runner HPC as DEEPSEEK_API_KEY", or "… at ~/.config/key" for a file.
    public static func destination(_ spec: OwnerRequestSecretSpec, runner: String) -> String {
        "Runner \(runner) \(spec.filePath != nil ? "at" : "as") \(spec.filePath ?? spec.envVar ?? spec.name)"
    }

    /// The line under the key's field, in the secrets design's wording (§7.3), not the mockup's.
    public static func secretNotice(_ spec: OwnerRequestSecretSpec, runner: String) -> String {
        let where_ = spec.filePath != nil
            ? "Goes straight to \(runner) as a file. Orbit keeps it out of this conversation, but any program running as the runner’s user on \(runner) can read the file until it is removed."
            : "Goes straight to \(runner). Orbit keeps it out of this conversation and away from the agent; only commands the agent runs with it can use it."
        return "\(where_) Use a key you can revoke."
    }

    // MARK: a request asking for several keys (docs/mocks/owner-request-multi-secret)

    /// The keys of a SECRET request asking for several; nil for a single-key one, which keeps its own card.
    public static func multiSecretKeys(_ request: OwnerRequest) -> [OwnerRequestSecretKey]? {
        guard request.kind == .secret, let keys = request.secretSpecs, keys.count > 1 else { return nil }
        return keys
    }

    /// "Provide 2 keys".
    public static func provideKeys(_ count: Int) -> String { "Provide \(count) keys" }

    /// Where every key goes, "as" once for a run of env vars: "as A and B", "as A, at ~/k and as C".
    static func keysTargets(_ keys: [OwnerRequestSecretKey], separator: (Int) -> String) -> String {
        var out = ""
        for (index, key) in keys.enumerated() {
            if index > 0 { out += separator(index) }
            if let path = key.filePath {
                out += "at \(path)"
            } else {
                let afterEnv = index > 0 && keys[index - 1].filePath == nil
                out += afterEnv ? (key.envVar ?? key.name) : "as \(key.envVar ?? key.name)"
            }
        }
        return out
    }

    /// The Delivered to fact: "Runner HPC as R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY".
    public static func keysDestination(_ keys: [OwnerRequestSecretKey], runner: String) -> String {
        "Runner \(runner) \(keysTargets(keys) { _ in ", " })"
    }

    /// The outcome line: "Delivered to HPC as R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY".
    public static func keysDelivered(_ keys: [OwnerRequestSecretKey], runner: String) -> String {
        "Delivered to \(runner) \(keysTargets(keys) { $0 == keys.count - 1 ? " and " : ", " })"
    }

    /// The one notice under a multi-key card's keys.
    public static func secretKeysNotice(_ keys: [OwnerRequestSecretKey], runner: String) -> String {
        let where_ = keys.contains { $0.filePath != nil }
            ? "Goes straight to \(runner). Orbit keeps these keys out of this conversation, but any program running as the runner’s user on \(runner) can read a key written to a file until it is removed."
            : "Goes straight to \(runner). Orbit keeps these keys out of this conversation and away from the agent; only commands the agent runs with them can use them."
        return "\(where_) Use keys you can revoke."
    }

    public static func keysOnItsWay(_ count: Int, runner: String) -> String { "\(count) keys are on their way to \(runner)." }
    public static func runnerOfflineKeys(_ runner: String) -> String {
        "\(runner) is offline. Orbit will deliver these when it comes back."
    }
    public static func reenterKeysAfterRemoval(_ runner: String) -> String {
        "You can enter the keys again once \(runner) confirms the earlier ones are gone."
    }
    /// "R2_SECRET_ACCESS_KEY did not reach HPC, so neither key was delivered".
    public static func keysDeliveryFailed(_ failedKey: String?, runner: String, count: Int) -> String {
        "\(failedKey ?? "A key") did not reach \(runner), so \(count == 2 ? "neither key was" : "none of the keys were") delivered"
    }
    /// The server's note on a key not delivered only because another key of its request failed.
    static let siblingNotDelivered = "Not delivered: another key of this request did not reach the runner."
    /// The line under that: the failed key's own reason, then what to do.
    public static func keysDeliveryFailedDetail(_ grant: OwnerRequestSecretGrant, count: Int) -> String {
        failureNote(grant) + "Enter \(count == 2 ? "both" : "them all") again."
    }
    /// The same line while the runner still drops the key it did receive (REMOVING): the keys can be entered again once
    /// it confirms.
    public static func keysDeliveryFailedWhileRemoving(_ grant: OwnerRequestSecretGrant, runner: String, count: Int) -> String {
        failureNote(grant) + "You can enter \(count == 2 ? "both" : "them all") again once \(runner) confirms the one it received is gone."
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

    public static let keyPlaceholder = "Paste the key"
    public static let saveToAccount = "Save to my account secrets for later runs"
    public static let saveAsPlaceholder = "Name to save it under"
    public static let enterKeyInstead = "Enter a key instead"
    public static let declinePrompt = "Why? The session that asked reads this."
    public static let declineButton = "Decline"
    public static let keepIt = "Keep it"
    public static let remindLater = "Remind me later"
    public static let ifNobodyAnswers = "If nobody answers:"
    public static let notRecorded = "That was not recorded"
    public static let holdingUp = "Holding up"
    public static let deliveredTo = "Delivered to"
    public static let removed = "Removed"
    public static let revoke = "Revoke"
    public static let cancel = "Cancel"
    public static let showNow = "Show now"
    public static let yourAnswer = "Your answer"
    public static let addNote = "Add a note (optional)"
    public static let ownAnswer = "Or type your own answer…"

    // MARK: Chat about this

    /// A request talked about rather than answered: the next send is an ordinary turn to the session
    /// that asked, with the request named in front of the typed words. Nothing is resolved. The web's
    /// `OWNER_REQUEST_CHAT_PREFIX`, `OWNER_REQUEST_CHAT_PLACEHOLDER` and `ownerRequestChatContext`.
    public static let chatPrefix = "About your request: "
    public static let chatPlaceholder = "Ask about this request…"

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
        "DONE": "Owner action resolved",
        "DECLINED": "Owner declined the request",
        "EXPIRED": "Owner request expired",
        "WITHDRAWN": "Owner request withdrawn",
    ]

    /// The divider drawn for the turn Orbit starts when a request ends, or nil for any other turn
    /// (web parity: `resolutionTurnLabel`). Nobody typed it, so it is not the owner's bubble.
    public static func resolutionTurnLabel(_ text: String) -> String? {
        guard text.contains(resolutionMark), let head = resolutionHead,
              let match = head.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let range = Range(match.range(at: 2), in: text),
              let label = resolutionLabels[String(text[range])] else { return nil }
        return "\(label) · turn started automatically"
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

    /// The card's line for that turn, under who ended it (web `RESOLUTION_PROGRESS_COPY`).
    public static let progressQueued = "Agent reads it next turn"
    public static let progressSendNow = "Send now"
    public static let progressSending = "Sending…"
    public static let progressSteered = "Sent into this turn"
    public static let progressRead = "Agent has it"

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

    public static func usingSaved(_ label: String) -> String { "Using saved “\(label)”" }
    public static func useSaved(_ label: String) -> String { "Use saved “\(label)”" }
    /// The lead before a multi-key card's saved-secret chips under each key.
    public static let useSavedPrefix = "Use saved:"
    public static func verifyHint(_ hint: String) -> String { "How to check: \(hint)" }
    public static func onItsWay(_ runner: String) -> String { "Key is on its way to \(runner)." }
    public static func runnerOffline(_ runner: String) -> String {
        "\(runner) is offline. Orbit will deliver this when it comes back."
    }
    public static func reenterAfterRemoval(_ runner: String) -> String {
        "You can enter a key again once \(runner) confirms the earlier one is gone."
    }
    public static func deliveryFailed(_ runner: String) -> String { "The key did not reach \(runner)" }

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
        case .manualStep, .confirm, .wikiCreate, .settingsChange, .browserSignIn, .change, .projectReopen, .landingPolicyChange: return true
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
    public static func outcomeLine(_ request: OwnerRequest, runner: String) -> String {
        let note = request.resolutionNote?.trimmingCharacters(in: .whitespacesAndNewlines)
        if request.kind == .projectReopen { return ProjectReopenCopy.outcomeLine(request) }
        if request.kind == .landingPolicyChange { return LandingPolicyChangeCopy.outcomeLine(request) }
        if request.kind == .browserSignIn, request.state == .declined { return BrowserSignInCopy.notNow }
        switch request.state {
        case .declined:  return note.map { $0.isEmpty ? "Declined" : "Declined: “\($0)”" } ?? "Declined"
        case .expired:   return "Expired before anyone answered"
        case .withdrawn: return note.map { $0.isEmpty ? "Withdrawn" : "Withdrawn: “\($0)”" } ?? "Withdrawn"
        case .pending, .done: break
        }
        if let keys = multiSecretKeys(request) { return keysDelivered(keys, runner: runner) }
        if request.kind == .secret, let spec = request.secretSpec {
            return "Delivered to \(runner) \(spec.filePath != nil ? "at" : "as") \(spec.filePath ?? spec.envVar ?? spec.name)"
        }
        if request.kind == .decision {
            let label = request.answer?.option.flatMap { index in
                request.options.flatMap { $0.indices.contains(index) ? $0[index].label : nil }
            }
            let said = request.answer?.text?.trimmingCharacters(in: .whitespacesAndNewlines)
            let words = (said?.isEmpty == false) ? said : nil
            if let label { return words.map { "\(label): “\($0)”" } ?? label }
            return words.map { "“\($0)”" } ?? "Answered"
        }
        if request.kind == .wikiCreate { return WikiStartCopy.created(request.answer?.name) }
        if request.kind == .settingsChange {
            return SettingsChangeCopy.changed(SettingsFromConversation.entries(request.payload).count)
        }
        if request.kind == .change, let spec = request.changeSpec {
            return ChangeCopy.applied(runner: runner, from: request.answer?.actualBefore ?? spec.before,
                                      to: request.answer?.applied ?? spec.requested, requested: spec.requested)
        }
        if request.kind == .browserSignIn { return request.browserSite.map(BrowserSignInCopy.signedIn) ?? "Signed in" }
        if request.kind == .gitIdentity {
            guard let name = request.answer?.name, !name.isEmpty,
                  let email = request.answer?.email, !email.isEmpty else { return "Saved" }
            return GitIdentityCopy.saved(name, email)
        }
        return request.kind == .confirm ? "Confirmed" : "Marked done"
    }

    /// "by you · 10:58" — who ended it and when; an expiry names nobody.
    public static func byLine(_ request: OwnerRequest, now: Date = Date()) -> String {
        let who: String? = request.state == .expired ? nil
            : (request.resolvedByUserId != nil ? "by you" : "by the session that asked")
        let when = request.resolvedAt.map { EvidenceDecisions.receiptTime($0, now: now) }
        return [who, when].compactMap { $0 }.joined(separator: " · ")
    }

    /// "via iPhone": the device a request was ended from, when the server said.
    public static func deviceLabel(_ client: String?) -> String? {
        switch client {
        case "web": return "via Web"
        case "ios": return "via iPhone"
        case "macos": return "via Mac"
        case "android": return "via Android"
        default: return nil
        }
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
        "TASK_ENDED": "Removed when the task ended",
        "SESSION_ENDED": "Removed when the session ended",
        "EXPIRED": "Removed when it expired",
        "WITHDRAWN": "Removed: the agent released it",
        "REVOKED": "Removed: you revoked it",
        "MOVED": "Removed when the session moved to another runner",
        "RUNNER_DELETED": "The runner was deleted; removal unconfirmed",
        "KEY_UNREADABLE": "Removed: the stored key could not be read",
        "DELIVERY_FAILED": "Delivery failed",
    ]

    /// Where a delivered key stands now (design §6): in, being removed, or gone and why.
    public static func grantLine(_ grant: OwnerRequestSecretGrant, runner: String, now: Date = Date()) -> String? {
        let at = { (iso: String) in EvidenceDecisions.receiptTime(iso, now: now) }
        switch grant.state {
        case .active:
            return "\((grant.keyCount ?? 1) > 1 ? "Keys are" : "Key is") in · expires \(at(grant.expiresAt))"
        case .removing:
            if !grant.runnerOnline, let seen = grant.runnerLastSeenAt {
                return "Removal pending: \(runner) has not been online since \(at(seen))"
            }
            return "Removal pending: waiting for \(runner) to confirm"
        case .removed:
            if let note = grant.removalNote, note.hasPrefix("Removal unconfirmed") { return note }
            let why = grant.endReason.flatMap { grantEndings[$0] } ?? "Removed"
            return grant.removalNote.map { "\(why). \($0)" } ?? why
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

    public static let snoozeChoices: [SnoozeChoice] = [
        SnoozeChoice(id: "1h", label: "In 1 hour", seconds: 3_600),
        SnoozeChoice(id: "4h", label: "In 4 hours", seconds: 4 * 3_600),
        SnoozeChoice(id: "1d", label: "Tomorrow", seconds: 86_400),
    ]

    public static func snoozeChoices(_ request: OwnerRequest, now: Date = Date()) -> [SnoozeChoice] {
        let deadline = request.expiresAt.flatMap(RelativeTime.parse) ?? .distantFuture
        return snoozeChoices.filter { now.addingTimeInterval($0.seconds) < deadline }
    }

    /// A push's Later: an hour, as the card's first choice.
    public static let laterSeconds: TimeInterval = 3_600

    /// "Reminder 11:58" on a folded card.
    public static func reminderLine(_ until: Date, now: Date = Date()) -> String {
        "Reminder \(EvidenceDecisions.receiptTime(RelativeTime.isoString(from: until), now: now))"
    }
}

/// Reminders the owner set with "Remind me later" or a push's Later. The server has no snooze, so a
/// reminder belongs to this device, as the web's belongs to its browser: it folds the card until it
/// comes back, and changes nothing about the request itself.
public struct OwnerRequestSnoozes: Sendable {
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
    public static let eyebrow = "Sign in needed · Orbit Cloud browser"
    public static func fromSession(_ title: String) -> String { "From session \(title)" }
    public static let note = "You sign in yourself; Orbit never sees your password. The login stays on this runner, and every agent on it can use it."
    public static let openBrowser = "Open browser"
    public static let imSignedIn = "I’m signed in"
    public static let notNow = "Not now"
    public static func signedIn(_ site: String) -> String { "Signed in to \(site)" }
    /// The push's first action.
    public static let action = "Sign in"

    /// The "From session …" line, or nil when the server named no session title.
    public static func fromSessionLine(_ request: OwnerRequest) -> String? {
        guard let title = request.askedBySessionTitle?.trimmingCharacters(in: .whitespacesAndNewlines),
              !title.isEmpty else { return nil }
        return fromSession(title)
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
    public static let tag = "SETTING"
    public static let primary = "Apply"
    public static let numberLabel = "Max Concurrent"
    public static func setting(_ runner: String) -> String { "\(runner) · Max Concurrent" }
    public static func runningNow(_ n: Int) -> String { "\(n) running now" }
    public static func wasWhenAsked(_ before: Int) -> String { "Was \(before) when asked." }
    public static func lowering(_ n: Int) -> String { "Nothing running stops. New sessions wait until fewer than \(n) run." }
    public static func raising(_ n: Int) -> String { "Up to \(n) sessions can run at once on this machine." }
    public static func applied(runner: String, from: Int, to: Int, requested: Int) -> String {
        "Applied: \(runner) Max Concurrent \(from) → \(to)\(to != requested ? " (asked for \(requested))" : "")"
    }

    /// The line under the number: what it would do against the live value (nil when equal).
    public static func effect(value: Int, live: Int) -> String? {
        value < live ? lowering(value) : value > live ? raising(value) : nil
    }
}

/// The GIT_IDENTITY card (the web's `GIT_IDENTITY_COPY` and `gitIdentityValueError`, @orbit/shared): an unattended git
/// write is paused because git has no name or email for one repository on one runner. The title and why are the
/// server's own; these are the card's words under them.
public enum GitIdentityCopy {
    public static let tag = "GIT"
    public static let primary = "Save and continue"
    public static let nameLabel = "Name"
    public static let emailLabel = "Email"
    /// The longest name or email an answer may carry (`MAX_GIT_IDENTITY_VALUE`).
    public static let maxValue = 256

    /// Under the form: where the answer goes.
    public static func whereSaved(runner: String, root: String) -> String {
        "Saved to \(root)/.git/config on \(runner). Your global git config is not changed."
    }
    public static func pausedCount(_ n: Int) -> String { "\(n) paused write\(n == 1 ? "" : "s") will run again." }
    public static func saved(_ name: String, _ email: String) -> String {
        "Saved \(name) <\(email)>; the paused work is running again."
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

    public var whereSaved: String { GitIdentityCopy.whereSaved(runner: runnerName, root: root) }
    public var pausedLine: String? { pausedCount > 0 ? GitIdentityCopy.pausedCount(pausedCount) : nil }
}

/// Where the turn telling the asking session one of its requests ended stands (`OwnerRequests.resolutionTurns`).
public enum ResolutionProgress: Equatable, Sendable {
    case queued(turnId: String?, sending: Bool, offersSendNow: Bool)
    case steered
    case read(at: String?)

    /// The card's line, with `time` saying a moment as the card's other times do.
    public func line(time: (String) -> String?) -> String {
        switch self {
        case .read(let at):
            return at.flatMap(time).map { "\(OwnerRequests.progressRead) · \($0)" } ?? OwnerRequests.progressRead
        case .steered:
            return OwnerRequests.progressSteered
        case .queued(_, let sending, _):
            return sending ? "\(OwnerRequests.progressQueued) · \(OwnerRequests.progressSending)" : OwnerRequests.progressQueued
        }
    }
}
