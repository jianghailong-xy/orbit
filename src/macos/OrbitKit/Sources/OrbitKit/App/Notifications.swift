import Foundation

// Notification *logic* — what to notify, the text/category/actions, and how to interpret a
// tapped action. All pure + tested. The macOS delivery (UNUserNotificationCenter: requesting
// auth, registering categories, scheduling, handling responses) is the app's glue layer.

/// A notification-worthy transition derived from polling the Open list.
public enum NotificationEvent: Equatable, Sendable {
    /// A session's pending-approval count went 0 → >0 — the agent is blocked on you. A project ready
    /// to start is not counted (see `SessionDelta.diff`).
    case needsApproval(sessionID: String, title: String, count: Int)
    /// A run finished or failed (status nil is an unclassified departure on an older server).
    case finished(sessionID: String, title: String, status: RunStatus?)
    /// A NOTIFY_USER watch matched: a condition you asked to be told about held. The generation is
    /// what, with the watch's id, names that one Match.
    case watchMatched(watchID: String, generation: Int, condition: String)
}

public enum SessionDelta {
    /// Diff two Open-list snapshots into notification events. Skips the `focusedSessionID`
    /// (the user is already looking at it) and anything in `filed` — a session that left the Open
    /// list because somebody completed or trashed it, here or on another device, which is not a run
    /// finishing and reports the user's own action back to them. The caller should prime the first
    /// snapshot WITHOUT notifying (otherwise every pre-existing pending session would ping on
    /// launch).
    public static func diff(previous: [Session], current: [Session],
                            focusedSessionID: String? = nil,
                            filed: Set<String> = [],
                            finishedDepartures: Set<String> = [],
                            l10n: OrbitL10n = OrbitL10n(.en)) -> [NotificationEvent] {
        // A row with no title yet is named in the UI language (`notifications.untitledSession`).
        let untitled = l10n.t(OrbitL10n.Notifications.untitledSession)
        let prevByID = Dictionary(previous.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let curByID = Dictionary(current.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let silent = filed.union([focusedSessionID].compactMap { $0 })
        var events: [NotificationEvent] = []

        for s in current where !silent.contains(s.id) {
            // A row whose only wait is its project ready to start is read as nothing here, as the
            // needs-you bar reads it: the start request arriving is no alert, and a blocked tool
            // call landing beside it still is.
            let before = prevByID[s.id].map(announcedCount) ?? 0
            let after = announcedCount(s)
            if before == 0 && after > 0 {
                events.append(.needsApproval(sessionID: s.id, title: s.title ?? untitled, count: after))
            }
            // Settling, not merely reaching a terminal status: a failure the server has armed a
            // retry for is an interruption it is about to undo by itself. `prev.retryAt` is what
            // carries the give-up, which moves no status at all — the row stays FAILED and only the
            // armed retry clearing turns it into the outcome worth announcing.
            if let prev = prevByID[s.id], wasHeld(prev) || prev.retryAt != nil,
               let outcome = settledOutcome(s) {
                events.append(.finished(sessionID: s.id, title: s.title ?? untitled,
                                        status: outcome))
            }
        }
        for p in previous where curByID[p.id] == nil && !silent.contains(p.id) {
            if finishedDepartures.contains(p.id) && (wasHeld(p) || p.retryAt != nil) {
                events.append(.finished(sessionID: p.id, title: p.title ?? untitled, status: .succeeded))
            } else if p.released == nil && p.effectiveRunStatus.isLive {
                events.append(.finished(sessionID: p.id, title: p.title ?? untitled, status: nil))
            }
        }
        return events
    }

    /// The count an approval alert is raised on: `pendingApprovals`, or nothing for a row whose only
    /// wait is a project ready to start (`SessionGrouping.countsOnlyAStart`).
    private static func announcedCount(_ s: Session) -> Int {
        SessionGrouping.countsOnlyAStart(s) ? 0 : (s.pendingApprovals ?? 0)
    }

    /// Whether a `session.ended` control event is worth announcing. That event fires whenever a row
    /// leaves Open, and only the reaper's `task_done` — a task that ran to success, which the server
    /// files for you — is the run finishing on its own. Everything else is somebody completing or
    /// trashing the session by hand, on this device or another.
    ///
    /// An unrecognised reason (or none) counts as filed too, because the field is only trustworthy
    /// in this direction: completing a session that had already ended forwards whatever `endReason`
    /// it was carrying rather than `completed` (see `transitionEnd` in sessions.service.ts), so
    /// "not task_done" is the only read of it that holds.
    public static func announcesFinish(endReason: String?) -> Bool { endReason == "task_done" }

    private static func wasHeld(_ s: Session) -> Bool {
        s.released.map { !$0 } ?? s.effectiveRunStatus.isLive
    }

    /// The run is over AND nothing is going to restart it — the only reading of a row that is an
    /// outcome. A quota-killed or 529'd turn settles as FAILED with `retryAt` armed, and the server
    /// re-sends the same message when the provider is back (`AutoRetryService`), so announcing that
    /// reports a failure the user never had. An older server sends no `retryAt` at all, which reads
    /// as "nothing armed" and keeps the pre-retry behaviour.
    private static func settledOutcome(_ s: Session) -> RunStatus? {
        guard s.retryAt == nil else { return nil }
        if s.released == nil { return s.effectiveRunStatus.isTerminal ? s.effectiveRunStatus : nil }
        switch s.releasedRunState {
        case .succeeded: return .succeeded
        case .failed: return .failed
        default: return nil
        }
    }
}

public enum WatchDelta {
    /// The NOTIFY_USER watches that matched between two fetched lists — how a client with no APNs
    /// path (macOS) tells you. The watch has to have been seen live first: the first fetch only
    /// primes, and a Match from before this client ever saw the watch is history, not news.
    ///
    /// What is read is the Match itself, which is the `generation` (contract §4: a Match is written
    /// with the generation that names it), not the state the watch is left in. A ONE_SHOT watch is
    /// MATCHED by its only Match and raises the generation to 1 in the same write, so it reads the
    /// same as before; a CONTINUOUS watch stays ACTIVE and raises the generation once per coalesced
    /// window, and reading the state alone announced none of those — while the same account's iPhone
    /// heard every one of them, because `PushService.notifyWatchMatched` pushes per Match whatever the
    /// mode. The alert's own identifier is already `watch-<id>-<generation>`, the key the server
    /// collapses its push under, so a device that gets both still shows one alert per Match.
    public static func matched(previous: [Watch], current: [Watch],
                               l10n: OrbitL10n = OrbitL10n(.en)) -> [NotificationEvent] {
        let before = Dictionary(previous.map { (PublicID.storageKey($0.id), $0) },
                                uniquingKeysWith: { a, _ in a })
        return current.compactMap { watch in
            guard watch.action == .notifyUser,
                  let was = before[PublicID.storageKey(watch.id)],
                  WatchStateMachine.isLive(was.state),
                  watch.generation > was.generation
            else { return nil }
            let condition = WatchProjection.condition(watch.predicate,
                                                      targetCount: WatchProgress(watch.targets).live, l10n: l10n)
            return .watchMatched(watchID: watch.id, generation: watch.generation, condition: condition)
        }
    }
}

/// Built notification payload — stable identifier (so re-notifying replaces, not stacks),
/// text, category (which action buttons), thread (grouping), and the tap route.
public struct NotificationContent: Equatable, Sendable {
    public let identifier: String
    public let title: String
    /// The account it is of, for a person in more than one.
    public var subtitle: String? = nil
    public let body: String
    public let categoryIdentifier: String
    public let threadIdentifier: String
    public let route: Route
    public let userInfo: [String: String]
}

/// A user action resolved from a notification response (or a menu/deep-link tap).
public enum AppIntent: Equatable, Sendable {
    case open(Route)
    case approve(sessionID: String, behavior: ApprovalBehavior)   // app resolves which pending approval(s)
    case reply(sessionID: String, text: String)
    /// A derived completion opens its project without needing a coordinator session.
    case openProject(projectID: String)
    /// A merge into main waiting on the owner: answered on the project's sessions page, where its
    /// card is (owner decision 2026-10-06). A client without that page opens the coordinator
    /// conversation, which draws the merge as its line.
    case openProjectMerge(projectID: String, sessionID: String)
    /// An owner request's push action — "Provide key", "Answer", "Mark done", "Review" — and the
    /// plain tap on its alert or its Later reminder: the conversation that asked, landed on that
    /// request's card (`OwnerRequestLink`). It never answers the request: a secret has no reply path
    /// outside its card (secrets design §7.2).
    case openOwnerRequest(requestID: String)
    /// An owner request's "Later": put off for `OwnerRequests.laterSeconds`, on this device only.
    case snoozeOwnerRequest(requestID: String)
    /// A key or pool login that needs action (push kind `account-needs-action` without a `runnerID`): the
    /// Providers page, where the key's and the pool's rows draw the block and Check again (contract §1).
    case openProviders
    /// A scheduled task's alert (push kind `schedule`, apiserver `PushService.notifySchedule`): the run's session when
    /// it names one, else the schedule's detail on the Scheduled page (docs/scheduled-tasks-design.md §7.3).
    case openSchedule(scheduleID: String, sessionID: String?)
    /// Somebody asks to join a team by its link (apiserver `PushService.notifyJoinAsked`): that request, in Waiting on you.
    case openJoinRequest(requestID: String)
    /// The Share Extension's "N files ready … tap to finish": claim that inbox entry and stage its
    /// items in the session it names (docs/share-to-orbit-design.md §3.1).
    case openShare(entryID: String)
    /// An approval in a team session hidden from this member (carries `approvalID`, no `sessionID`):
    /// open the account's Waiting on you view so they can answer it without opening the hidden session.
    case openAccountWaiting
}

public enum Notifications {
    // Category + action identifiers registered with UNUserNotificationCenter.
    public static let approvalCategory = "ORBIT_APPROVAL"
    public static let sessionCategory = "ORBIT_SESSION"
    public static let actionAllow = "ALLOW"
    public static let actionDeny = "DENY"
    public static let actionReply = "REPLY"
    /// An owner request's two actions, under its kind's category (`ownerRequestCategory`).
    public static let actionOwnerRequestOpen = "OWNER_REQUEST_OPEN"
    public static let actionOwnerRequestLater = "OWNER_REQUEST_LATER"
    /// `userInfo` key naming the owner request an alert is about (apiserver `PushService.notifyOwnerRequest`).
    public static let keyOwnerRequest = "ownerRequestID"
    /// A scheduled task's alert: its push kind, and the key naming the schedule.
    public static let scheduleKind = "schedule"
    public static let keySchedule = "scheduleID"

    /// The category the server files an owner request's alert under, one per kind
    /// (apiserver `ownerRequestPushCategory`), so each kind's first action can say what it opens.
    public static func ownerRequestCategory(_ kind: OwnerRequestKind) -> String {
        "ORBIT_OWNER_REQUEST_\(kind.rawValue)"
    }

    /// The first action's title on an owner request's alert. Each opens the card on its input.
    public static func ownerRequestActionTitle(_ kind: OwnerRequestKind) -> String {
        ownerRequestActionTitle(kind, l10n: OrbitL10n(.en))
    }

    public static func ownerRequestActionTitle(_ kind: OwnerRequestKind, l10n: OrbitL10n) -> String {
        switch kind {
        case .secret:     return l10n.t(OrbitL10n.Notifications.provideKey)
        case .decision:   return l10n.t(OrbitL10n.Notifications.answer)
        case .manualStep: return l10n.t(OrbitL10n.Notifications.markDone)
        case .confirm:    return l10n.t(OrbitL10n.Notifications.review)
        case .wikiCreate: return l10n.t(OrbitL10n.Notifications.review)
        case .settingsChange: return l10n.t(OrbitL10n.Notifications.review)
        case .browserSignIn: return l10n.t(OrbitL10n.Notifications.signIn)
        case .change: return l10n.t(OrbitL10n.Notifications.review)
        case .projectReopen: return l10n.t(OrbitL10n.Notifications.review)
        case .gitIdentity: return l10n.t(OrbitL10n.Notifications.review)
        case .landingPolicyChange: return l10n.t(OrbitL10n.Notifications.review)
        case .publicPreview: return l10n.t(OrbitL10n.Notifications.review)
        }
    }

    /// An owner request's Later action (`notifications.later`), in English for existing callers.
    public static var ownerRequestLaterTitle: String { localizedOwnerRequestLaterTitle(OrbitL10n(.en)) }

    public static func localizedOwnerRequestLaterTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Notifications.later) }

    /// The reminder a push's Later brings back an hour on: the request's own words, its card one tap away.
    public static func ownerRequestReminder(requestID: String, kind: OwnerRequestKind, title: String,
                                            sessionID: String, l10n: OrbitL10n = OrbitL10n(.en)) -> NotificationContent {
        let key = PublicID.storageKey(requestID)
        return NotificationContent(
            identifier: "owner-request-\(key)",
            title: l10n.t(OrbitL10n.Notifications.reminderTitle, ["title": .text(title)]),
            body: l10n.t(OrbitL10n.Notifications.reminded),
            categoryIdentifier: ownerRequestCategory(kind),
            threadIdentifier: "owner-request-\(sessionID)",
            route: .session(sessionID),
            userInfo: [keySession: sessionID, keyKind: "owner-request", keyOwnerRequest: requestID,
                       "ownerRequestKind": kind.rawValue])
    }

    /// `userInfo` key naming the session an alert is about — set by both the locally posted
    /// notifications below and the server's APNs payload, so the delivery layer can tell which
    /// session a push (from either source) belongs to.
    public static let keySession = "sessionID"
    /// `userInfo` key naming the approval an alert is about when its team session is hidden from
    /// this member (apiserver `PushService.notifyApprovalRequest`): carries `approvalID` and no `sessionID`.
    public static let keyApproval = "approvalID"
    /// `userInfo` key naming the watch a match alert is about — the server's APNs payload
    /// (apiserver `PushService.notifyWatchMatched`) and the local alert below both set it.
    public static let keyWatch = "watchID"
    static let keyKind = "kind"
    /// `userInfo` key naming the project an owner-item alert is about (apiserver
    /// `PushService.notifyOwnerItem`).
    public static let keyProject = "projectID"
    /// The account an alert is of (apiserver `PushService`), where the person is in more than one: the app switches to
    /// it before it opens anything.
    public static let keyAccount = "accountID"
    /// The task a `project-orphan` alert is about.
    public static let keyTask = "taskID"
    /// `userInfo` key naming the runner a machine alert is about (apiserver `PushService.notifyRunnerDrainWaiting`).
    public static let keyRunner = "runnerID"
    /// A runner draining for its update with the owner's work waiting on it (D3): a tap opens its page,
    /// where Later and Update Now are.
    public static let runnerUpdatingKind = "runner-updating"
    /// The server's runner pushes that name a `runnerID` and no session; a tap opens that runner.
    static let runnerKinds: Set<String> = [runnerUpdatingKind, "engine-signed-out", "claude-region-blocked",
                                       "runner-offline", "runner-online",
                                       AccountHealth.pushKind]
    /// `userInfo` key naming the request to join a team an alert is about. Its kind is an agent's message, as every app knows that one.
    public static let keyJoinRequest = "joinRequestID"
    /// The owner-item alert kind of a merge into main waiting on the owner (`OWNER_ITEM_PUSH_KINDS`).
    static let approveMergeKind = "approve-merge-to-main"
    /// An agent asking to take a task out of its project. A tap opens the conversation that draws
    /// the decision card when the payload names one, and the project otherwise.
    public static let crossingRequestKind = "crossing-request"
    /// A decision card that became the owner's (apiserver `PushService.notifyDecisionCards`): an evidence card, an owner
    /// confirmation, a project's criteria, standard-set, done or Record as done… card. `cardKind` says which; a tap opens
    /// the conversation the card is drawn in, and naming none it opens nothing.
    public static let decisionCardKind = "decision-card"

    /// An alert this app raises itself, as a person in more than one account hears it: named for its account, as the
    /// server's are, and opening there.
    public static func content(for event: NotificationEvent, account: AccountSummary?, l10n: OrbitL10n = OrbitL10n(.en)) -> NotificationContent {
        let plain = content(for: event, l10n: l10n)
        guard let account else { return plain }
        return NotificationContent(
            identifier: plain.identifier, title: plain.title, subtitle: account.name, body: plain.body,
            categoryIdentifier: plain.categoryIdentifier, threadIdentifier: plain.threadIdentifier, route: plain.route,
            userInfo: plain.userInfo.merging([keyAccount: account.id]) { _, new in new })
    }

    public static func content(for event: NotificationEvent, l10n: OrbitL10n = OrbitL10n(.en)) -> NotificationContent {
        switch event {
        case let .needsApproval(sid, title, count):
            return NotificationContent(
                identifier: "approval-\(sid)",
                title: l10n.t(OrbitL10n.Notifications.needsApproval),
                body: count > 1 ? l10n.t(OrbitL10n.Notifications.pending, ["title": .text(title), "count": .number(count)]) : title,
                categoryIdentifier: approvalCategory,
                threadIdentifier: sid,
                route: .session(sid),
                userInfo: [keySession: sid, keyKind: "approval"])
        case let .finished(sid, title, status):
            let failed = status == .failed
            return NotificationContent(
                identifier: "finished-\(sid)",
                title: l10n.t(failed ? OrbitL10n.Notifications.sessionFailed : OrbitL10n.Notifications.sessionFinished),
                body: title,
                categoryIdentifier: sessionCategory,
                threadIdentifier: sid,
                route: .session(sid),
                userInfo: [keySession: sid, keyKind: failed ? "failed" : "finished"])
        case let .watchMatched(wid, generation, condition):
            // Keyed the way the server collapses its push (`watch-<uuid>-<generation>`), so one Match
            // can't stack two alerts on a device that got both. No category: its only action is a tap,
            // which opens the app — a watch has no page of its own.
            let key = PublicID.storageKey(wid)
            return NotificationContent(
                identifier: "watch-\(key)-\(generation)",
                title: l10n.t(OrbitL10n.Notifications.watchMatched),
                body: condition,
                categoryIdentifier: "",
                threadIdentifier: "watch-\(key)",
                route: .active,
                userInfo: [keyWatch: wid, keyKind: "watch-matched"])
        }
    }

    /// Resolve a notification response (or menu tap) into an app action. `actionId` is
    /// `UNNotificationDefaultActionIdentifier` (→ open) or one of the action constants above.
    public static func intent(actionId: String, userInfo: [String: String],
                              responseText: String? = nil) -> AppIntent? {
        if let link = userInfo[ShareHandoffLink.userInfoKey].flatMap(URL.init(string:)),
           let entry = ShareHandoffLink.entryID(in: link) {
            return .openShare(entryID: entry)
        }
        // A pending item nobody has (`project-orphan`) opens the quiet run's session, else the task it is
        // about; a push from an older server naming neither opens the project, as project done does.
        if userInfo[keyKind] == "project-orphan" {
            if let sid = userInfo[keySession] { return .open(.session(sid)) }
            if let task = userInfo[keyTask] { return .open(.task(PublicID.toPublic(task))) }
        }
        if userInfo[keyKind] == "project-done" || userInfo[keyKind] == "project-orphan",
           let project = userInfo[keyProject] {
            return .openProject(projectID: project)
        }
        // A crossing request opens the conversation that draws its card; a source with no
        // coordinator conversation leaves only the project itself to open.
        if userInfo[keyKind] == crossingRequestKind {
            if let sid = userInfo[keySession] { return .open(.session(sid)) }
            return userInfo[keyProject].map { .openProject(projectID: $0) }
        }
        if userInfo[keyKind] == decisionCardKind {
            return userInfo[keySession].map { .open(.session($0)) }
        }
        // A scheduled task's alert opens its run's session or the schedule; never the owner-request actions below.
        if userInfo[keyKind] == scheduleKind, let schedule = userInfo[keySchedule] {
            return .openSchedule(scheduleID: schedule, sessionID: userInfo[keySession])
        }
        // An owner request's actions open its card or put it off; a plain tap — the alert itself or
        // its Later reminder — opens the conversation that asked, on the same card. Everything it
        // needs is the request's own id, which the app resolves to `askedBySessionId`.
        if let request = userInfo[keyOwnerRequest] {
            if actionId == actionOwnerRequestLater { return .snoozeOwnerRequest(requestID: request) }
            return .openOwnerRequest(requestID: request)
        }
        if let request = userInfo[keyJoinRequest] { return .openJoinRequest(requestID: PublicID.toPublic(request)) }
        guard let sid = userInfo[keySession] else {
            // An approval in a team session hidden from this member carries `approvalID` and no `sessionID`:
            // open the account's Waiting on you view where they can answer it, never an error page.
            if userInfo[keyKind] == "approval", let aid = userInfo[keyApproval], !aid.isEmpty {
                return .openAccountWaiting
            }
            // The machine's alerts (updating, an engine signed out, Claude blocked in its region, an account needing action) open the runner.
            if let kind = userInfo[keyKind], runnerKinds.contains(kind), let runner = userInfo[keyRunner] {
                return .open(.runner(PublicID.toPublic(runner)))
            }
            // A key or a pool login has no runner: its row is on Providers.
            if userInfo[keyKind] == AccountHealth.pushKind { return .openProviders }
            // A watch's alert names no session and carries no actions; a watch has no page of its
            // own, so tapping it opens the app's home.
            return userInfo[keyWatch].map { _ in .open(.active) }
        }
        switch actionId {
        case actionAllow: return .approve(sessionID: sid, behavior: .allow)
        case actionDeny:  return .approve(sessionID: sid, behavior: .deny)
        case actionReply:
            let text = (responseText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return text.isEmpty ? nil : .reply(sessionID: sid, text: text)
        default:
            // The merge's alert opens the project's page, where the merge is answered.
            if userInfo[keyKind] == approveMergeKind, let project = userInfo[keyProject] {
                return .openProjectMerge(projectID: project, sessionID: sid)
            }
            return .open(.session(sid))   // default tap
        }
    }

    // MARK: Delivered approval matching and reconciliation

    /// The fields of a delivered OS notification that decide whether it is an approval alert and
    /// which session, approval, and account it names. Extracted from `UNNotificationContent` so the
    /// removal rules for silent pushes (`clearSessions`) and foreground reconciliation are unit-tested
    /// directly in OrbitKit.
    public struct DeliveredNotification: Equatable, Sendable {
        public let identifier: String
        public let categoryIdentifier: String
        public let threadIdentifier: String
        public let userInfo: [String: String]

        public init(identifier: String, categoryIdentifier: String = "", threadIdentifier: String = "",
                    userInfo: [String: String] = [:]) {
            self.identifier = identifier
            self.categoryIdentifier = categoryIdentifier
            self.threadIdentifier = threadIdentifier
            self.userInfo = userInfo
        }
    }

    /// Whether a delivered notification is an approval alert. Visible-session pushes and local Mac
    /// alerts set `ORBIT_APPROVAL` as their category; hidden-session pushes omit the category and
    /// `thread-id` and identify themselves via `kind == "approval"` + `approvalID`.
    public static func isApprovalNotification(_ note: DeliveredNotification) -> Bool {
        note.categoryIdentifier == approvalCategory || note.userInfo[keyKind] == "approval"
    }

    /// Canonical (`PublicID.storageKey`) target identifiers carried by an approval alert: its
    /// `sessionID` (or `threadIdentifier`) for a visible session, and/or its `approvalID` for a
    /// hidden session.
    public static func approvalTargetIDs(_ note: DeliveredNotification) -> Set<String> {
        var ids = Set<String>()
        if let sid = note.userInfo[keySession], !sid.isEmpty { ids.insert(PublicID.storageKey(sid)) }
        if let aid = note.userInfo[keyApproval], !aid.isEmpty { ids.insert(PublicID.storageKey(aid)) }
        if !note.threadIdentifier.isEmpty { ids.insert(PublicID.storageKey(note.threadIdentifier)) }
        return ids
    }

    /// Identifiers of delivered approval alerts that a silent badge-sync push's `clearSessions`
    /// should remove. `clearSessions` may contain both session ids and (for hidden team sessions)
    /// approval ids, in UUID or public-id spelling. Settled runs and messages are never touched.
    public static func approvalIdentifiersToClear(
        delivered: [DeliveredNotification],
        clearIDs: [String]
    ) -> [String] {
        let cleared = Set(clearIDs.filter { !$0.isEmpty }.map(PublicID.storageKey))
        guard !cleared.isEmpty else { return [] }
        return delivered.compactMap { note in
            guard isApprovalNotification(note) else { return nil }
            let targets = approvalTargetIDs(note)
            return targets.isDisjoint(with: cleared) ? nil : note.identifier
        }
    }

    /// Identifiers of delivered approval alerts in `currentAccountID` that no longer wait on this
    /// person. `needsYouSessionIDs` comes from the visible Open list; `waitingApprovals` comes from
    /// `GET /account/approvals` so approvals in hidden team sessions (whether alerted by `sessionID`
    /// before being hidden or by `approvalID` after) stay while they still wait on this member and
    /// are removed once answered or no longer theirs.
    public static func staleApprovalIdentifiers(
        delivered: [DeliveredNotification],
        needsYouSessionIDs: Set<String>,
        waitingApprovals: [WaitingApproval] = [],
        currentAccountID: String? = nil
    ) -> [String] {
        let here = currentAccountID.flatMap { $0.isEmpty ? nil : PublicID.storageKey($0) }
        var keep = Set(needsYouSessionIDs.filter { !$0.isEmpty }.map(PublicID.storageKey))
        for card in waitingApprovals {
            if !card.id.isEmpty { keep.insert(PublicID.storageKey(card.id)) }
            if let sid = card.sessionId, !sid.isEmpty { keep.insert(PublicID.storageKey(sid)) }
        }
        return delivered.compactMap { note in
            guard isApprovalNotification(note) else { return nil }
            let noteAccount = note.userInfo[keyAccount].flatMap { $0.isEmpty ? nil : PublicID.storageKey($0) }
            // An alert naming an account belongs only to that account: never remove another account's
            // alert, and never remove a named-account alert before we know which account is open.
            if let noteAccount {
                guard let here, noteAccount == here else { return nil }
            }
            let targets = approvalTargetIDs(note)
            guard !targets.isEmpty else { return nil }
            return targets.isDisjoint(with: keep) ? note.identifier : nil
        }
    }

    /// Whether an alert arriving while the iOS app is in the foreground should play its alert sound
    /// alongside staying in Notification Center (`.list`): any approval alert except one for the
    /// session already filling the screen. A hidden session's approval carries only `approvalID`
    /// (no `sessionID`) and can never be the focused console, so it sounds too.
    public static func shouldSoundInForeground(
        _ note: DeliveredNotification,
        focusedSessionID: String?
    ) -> Bool {
        guard isApprovalNotification(note) else { return false }
        if let session = note.userInfo[keySession], !session.isEmpty {
            return PublicID.storageKey(session) != focusedSessionID.map(PublicID.storageKey)
        }
        return true
    }
}
