import Foundation

// The Orbit Assistant's wire shapes (src/shared/src/help.ts; apiserver help/help-ask.controller.ts). Read leniently: a
// newer server may add a card kind, a state or a field, and the conversation around it must still open. A state this
// build does not know reads as nil, which offers no button; a card it does not know is `.unknown` and draws nothing.

private extension KeyedDecodingContainer {
    func text(_ key: Key) -> String { (try? decode(String.self, forKey: key)) ?? "" }
    func flag(_ key: Key) -> Bool { (try? decode(Bool.self, forKey: key)) ?? false }
    func maybe<T: Decodable>(_ type: T.Type, _ key: Key) -> T? { try? decode(type, forKey: key) }
    /// The members that decode, in order; none for a field that is missing or not a list.
    func list<T: Decodable>(_ type: T.Type, _ key: Key) -> [T] {
        ((try? decode([LossyDecodable<T>].self, forKey: key)) ?? []).compactMap(\.value)
    }
}

// MARK: - the switch

/// `GET /api/auth/capabilities` → `helpAsk`: whether this server can answer the assistant.
public struct HelpAskCapability: Decodable, Equatable, Sendable {
    public let enabled: Bool

    public init(enabled: Bool) { self.enabled = enabled }

    private enum CodingKeys: String, CodingKey { case enabled }

    public init(from decoder: Decoder) throws {
        enabled = try decoder.container(keyedBy: CodingKeys.self).flag(.enabled)
    }
}

// MARK: - a conversation

/// The page a question was asked from.
public struct HelpAskPage: Codable, Equatable, Sendable {
    public let route: String
    public let label: String
    /// The errors the page shows, such as `runner.offline`; at most ten are sent.
    public let errors: [String]

    public init(route: String, label: String, errors: [String] = []) {
        self.route = route
        self.label = label
        self.errors = Array(errors.prefix(10))
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(route: c.text(.route), label: c.text(.label), errors: c.list(String.self, .errors))
    }
}

/// What a conversation opened by "Why?" on a failure card is about. The apps do not start one yet; they read those
/// started on the web.
public struct GuideFailure: Decodable, Equatable, Sendable {
    public let objectKind: String
    public let objectId: String?
    /// Nil when Orbit could not classify the cause.
    public let failureKind: String?
}

public enum HelpAskStatus: String, Decodable, Sendable { case working, answered, failed }

public struct HelpAskMessage: Decodable, Equatable, Sendable {
    public enum Role: String, Decodable, Sendable { case user, assistant }

    /// Nil for a role this build does not know. The message is kept, as a question is named by its place in the list.
    public let role: Role?
    public let text: String
    public let at: String
    /// On an assistant message: why the question got no answer.
    public let error: String?
    public let attachmentIds: [String]
    public let card: GuideCard?

    public init(role: Role?, text: String, at: String, error: String? = nil, attachmentIds: [String] = [],
                card: GuideCard? = nil) {
        self.role = role
        self.text = text
        self.at = at
        self.error = error
        self.attachmentIds = attachmentIds
        self.card = card
    }

    private enum CodingKeys: String, CodingKey { case role, text, at, error, attachmentIds, card }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(role: c.maybe(Role.self, .role), text: c.text(.text), at: c.text(.at),
                  error: c.maybe(String.self, .error), attachmentIds: c.list(String.self, .attachmentIds),
                  card: c.maybe(GuideCard.self, .card))
    }
}

/// `GET /api/help/ask/:id`, and the answer of every press that changes the conversation.
public struct HelpAskConversation: Decodable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let page: HelpAskPage?
    public let failure: GuideFailure?
    public let status: HelpAskStatus?
    public let messages: [HelpAskMessage]
    /// While `working`: the answer as far as it is written.
    public let draft: String?
    public let createdAt: String
    public let checks: [GuideCheck]
    public let actions: [GuideActionCard]
    public let feedback: [GuideFeedbackCard]
    /// The replies to a report it drafted, oldest first.
    public let replies: [GuideReplyCard]

    private enum CodingKeys: String, CodingKey {
        case id, title, page, failure, status, messages, draft, createdAt, checks, actions, feedback, replies
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = c.text(.title)
        page = c.maybe(HelpAskPage.self, .page)
        failure = c.maybe(GuideFailure.self, .failure)
        status = c.maybe(HelpAskStatus.self, .status)
        messages = c.list(HelpAskMessage.self, .messages)
        draft = c.maybe(String.self, .draft)
        createdAt = c.text(.createdAt)
        checks = c.list(GuideCheck.self, .checks)
        actions = c.list(GuideActionCard.self, .actions)
        feedback = c.list(GuideFeedbackCard.self, .feedback)
        replies = c.list(GuideReplyCard.self, .replies)
    }
}

/// `POST /api/help/ask`'s answer.
public struct HelpAskCreated: Decodable, Equatable, Sendable {
    public let id: String
    public init(id: String) { self.id = id }
}

// MARK: - past conversations

public enum HelpAskOutcome: String, Decodable, Sendable {
    case working, answered, failed
    /// Sent to an admin from Still stuck.
    case withAdmin = "with-admin"
}

public struct HelpAskRow: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let title: String
    /// What the page it was asked from is called.
    public let origin: String?
    public let outcome: HelpAskOutcome?
    public let createdAt: String
    /// The admin it was sent to.
    public let sentTo: String?

    private enum CodingKeys: String, CodingKey { case id, title, origin, outcome, createdAt, sentTo }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = c.text(.title)
        origin = c.maybe(String.self, .origin)
        outcome = c.maybe(HelpAskOutcome.self, .outcome)
        createdAt = c.text(.createdAt)
        sentTo = c.maybe(String.self, .sentTo)
    }
}

/// `GET /api/help/ask/conversations`, newest first.
public struct HelpAskList: Decodable, Equatable, Sendable {
    public let questions: [HelpAskRow]

    private enum CodingKeys: String, CodingKey { case questions }

    public init(from decoder: Decoder) throws {
        questions = try decoder.container(keyedBy: CodingKeys.self).list(HelpAskRow.self, .questions)
    }
}

// MARK: - the card an answer proposes

/// The one card an answer carries.
public enum GuideCard: Decodable, Equatable, Sendable {
    case checkMachine(GuideCheckOffer)
    case copyCommand(title: String, command: String, note: String)
    /// Where it stands is in `HelpAskConversation.feedback`, by this id.
    case sendFeedback(feedbackId: String)
    /// A reply to a report. Where it stands is in `HelpAskConversation.replies`, by this id.
    case replyFeedback(replyId: String)
    /// A change that waits for the person's press. Its words and state are in `HelpAskConversation.actions`, by this id.
    case action(actionId: String)
    /// A kind this build does not know, or a card it could not read. Nothing is drawn for it.
    case unknown(kind: String)

    private enum CodingKeys: String, CodingKey { case kind, offer, title, command, note, feedbackId, replyId, actionId }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = c.text(.kind)
        switch kind {
        case "check-machine":
            if let offer = c.maybe(GuideCheckOffer.self, .offer) { self = .checkMachine(offer); return }
        case "copy-command":
            if let command = c.maybe(String.self, .command) {
                self = .copyCommand(title: c.text(.title), command: command, note: c.text(.note))
                return
            }
        case "send-feedback":
            if let id = c.maybe(String.self, .feedbackId) { self = .sendFeedback(feedbackId: id); return }
        case "reply-feedback":
            if let id = c.maybe(String.self, .replyId) { self = .replyFeedback(replyId: id); return }
        case "change-setting", "resend-message":
            if let id = c.maybe(String.self, .actionId) { self = .action(actionId: id); return }
        default: break
        }
        self = .unknown(kind: kind)
    }
}

// MARK: - a proposed change

public enum GuideActionState: String, Decodable, Sendable { case pending, approved, dismissed, stale }

/// A change the assistant proposed, which waits for or had the person's decision.
public struct GuideActionCard: Decodable, Equatable, Identifiable, Sendable {
    public struct Setting: Decodable, Equatable, Sendable {
        public let key: String
        public let title: String
        public let path: String?
        public let link: String?
        public let from: JSONValue
        public let to: JSONValue

        private enum CodingKeys: String, CodingKey { case key, title, path, link, from, to }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            key = try c.decode(String.self, forKey: .key)
            title = c.text(.title)
            path = c.maybe(String.self, .path)
            link = c.maybe(String.self, .link)
            from = c.maybe(JSONValue.self, .from) ?? .null
            to = c.maybe(JSONValue.self, .to) ?? .null
        }
    }

    public struct Resend: Decodable, Equatable, Sendable {
        public let sessionId: String
        public let sessionTitle: String
        public let text: String
    }

    public let id: String
    /// `change-setting` or `resend-message`.
    public let kind: String
    public let state: GuideActionState?
    public let title: String
    /// The assistant's own reason, shown apart from the server's words.
    public let reason: String
    public let setting: Setting?
    public let resend: Resend?
    public let decidedAt: String?

    /// Whether the person can approve or dismiss it: it is pending, and this build can show what it would change.
    public var canDecide: Bool { state == .pending && (setting != nil || resend != nil) }

    private enum CodingKeys: String, CodingKey { case id, kind, state, title, reason, setting, resend, decidedAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = c.text(.kind)
        state = c.maybe(GuideActionState.self, .state)
        title = c.text(.title)
        reason = c.text(.reason)
        setting = c.maybe(Setting.self, .setting)
        resend = c.maybe(Resend.self, .resend)
        decidedAt = c.maybe(String.self, .decidedAt)
    }
}

// MARK: - machine checks

/// One check, by name: `runner-log`, `engine` (with which engine) or `workspace` (with which workspace).
public struct GuideProbeItem: Codable, Hashable, Sendable {
    public let name: String
    public let engine: String?
    public let workspaceId: String?

    public init(name: String, engine: String? = nil, workspaceId: String? = nil) {
        self.name = name
        self.engine = engine
        self.workspaceId = workspaceId
    }
}

/// The checks the assistant offers to collect on one machine. Nothing is collected until the person presses Collect.
public struct GuideCheckOffer: Decodable, Equatable, Sendable {
    public struct Item: Decodable, Equatable, Sendable {
        public let probe: GuideProbeItem
        public let label: String
        public let note: String
        /// Ticked when the offer opens.
        public let selected: Bool

        private enum CodingKeys: String, CodingKey { case label, note, selected }

        public init(from decoder: Decoder) throws {
            probe = try GuideProbeItem(from: decoder)
            let c = try decoder.container(keyedBy: CodingKeys.self)
            label = c.text(.label)
            note = c.text(.note)
            selected = c.flag(.selected)
        }
    }

    public let machineId: String
    public let machine: String
    public let items: [Item]
    /// Why the machine cannot collect now: `offline`, `outdated`, or a reason this build does not know. Nil when it can.
    public let unavailable: String?

    private enum CodingKeys: String, CodingKey { case machineId, machine, items, unavailable }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        machineId = try c.decode(String.self, forKey: .machineId)
        machine = c.text(.machine)
        items = c.list(Item.self, .items)
        unavailable = c.maybe(String.self, .unavailable)
    }
}

public enum GuideCheckState: String, Decodable, Sendable { case collecting, collected, sent, discarded }

/// One collected check, as the person reads it before sending.
public struct GuideCheckResult: Decodable, Equatable, Sendable {
    public let probe: GuideProbeItem
    public let label: String
    /// Why the machine did not run it.
    public let refused: String?
    /// `runner-log`: the newest log lines, oldest first.
    public let lines: [String]
    /// `engine` and `workspace`: what the machine found.
    public let facts: [String: JSONValue]

    private enum CodingKeys: String, CodingKey { case label, refused, lines, facts }

    public init(from decoder: Decoder) throws {
        probe = try GuideProbeItem(from: decoder)
        let c = try decoder.container(keyedBy: CodingKeys.self)
        label = c.text(.label)
        refused = c.maybe(String.self, .refused)
        lines = c.list(String.self, .lines)
        facts = c.maybe([String: JSONValue].self, .facts) ?? [:]
    }
}

/// One collection of a conversation.
public struct GuideCheck: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let machineId: String
    public let machine: String
    public let state: GuideCheckState?
    public let askedAt: String
    public let collectedAt: String?
    public let results: [GuideCheckResult]

    private enum CodingKeys: String, CodingKey { case id, machineId, machine, state, askedAt, collectedAt, results }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        machineId = c.text(.machineId)
        machine = c.text(.machine)
        state = c.maybe(GuideCheckState.self, .state)
        askedAt = c.text(.askedAt)
        collectedAt = c.maybe(String.self, .collectedAt)
        results = c.list(GuideCheckResult.self, .results)
    }
}

// MARK: - Send feedback

public enum GuideFeedbackKind: String, Codable, CaseIterable, Sendable { case bug, request }

public enum UserFeedbackStatus: String, Decodable, Sendable { case new, planned, resolved, declined }

/// One entry of a report's discussion: what an admin, or an agent of theirs, told its sender (words, a change of status,
/// or both), or a reply of the sender's.
public struct FeedbackUpdate: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let note: String?
    /// The status it moved the report to.
    public let status: UserFeedbackStatus?
    /// The person who sent the report wrote it.
    public let sender: Bool
    public let by: String?
    public let agent: Bool
    public let at: String
    /// Whether the other side has read it: the sender, or for the sender's own reply an admin.
    public let read: Bool

    /// Whether it is news to the sender. Their own reply never is: its `read` is the admins'.
    public var unread: Bool { !sender && !read }

    private enum CodingKeys: String, CodingKey { case id, note, status, sender, by, agent, at, read }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        note = c.maybe(String.self, .note)
        status = c.maybe(UserFeedbackStatus.self, .status)
        sender = c.flag(.sender)
        by = c.maybe(String.self, .by)
        agent = c.flag(.agent)
        at = c.text(.at)
        read = c.flag(.read)
    }
}

/// A report the assistant drafted: the draft while it is offered, the words as they were sent afterwards.
public struct GuideFeedbackCard: Decodable, Equatable, Identifiable, Sendable {
    public enum State: String, Decodable, Sendable { case offered, sent }

    public static let titleLimit = 120
    public static let reportLimit = 4_000

    public let id: String
    public let state: State?
    public let feedback: GuideFeedbackKind?
    public let title: String
    public let report: String
    public let attachmentIds: [String]
    /// Whether this Orbit has an admin who can read it.
    public let receivable: Bool
    public let sentAt: String?
    public let status: UserFeedbackStatus?
    /// Oldest first.
    public let updates: [FeedbackUpdate]

    private enum CodingKeys: String, CodingKey {
        case id, state, feedback, title, report, attachmentIds, receivable, sentAt, status, updates
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        state = c.maybe(State.self, .state)
        feedback = c.maybe(GuideFeedbackKind.self, .feedback)
        title = c.text(.title)
        report = c.text(.report)
        attachmentIds = c.list(String.self, .attachmentIds)
        receivable = c.flag(.receivable)
        sentAt = c.maybe(String.self, .sentAt)
        status = c.maybe(UserFeedbackStatus.self, .status)
        updates = c.list(FeedbackUpdate.self, .updates)
    }
}

/// One report of the person's, as a drafted reply names it.
public struct GuideReplyReport: Decodable, Equatable, Sendable {
    /// The conversation its card is in.
    public let askId: String
    public let feedbackId: String
    public let title: String
    public let status: UserFeedbackStatus?

    private enum CodingKeys: String, CodingKey { case askId, feedbackId, title, status }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        askId = try c.decode(String.self, forKey: .askId)
        feedbackId = try c.decode(String.self, forKey: .feedbackId)
        title = c.text(.title)
        status = c.maybe(UserFeedbackStatus.self, .status)
    }
}

/// A reply to a report that the assistant drafted: `offered` until the person sends it.
public struct GuideReplyCard: Decodable, Equatable, Identifiable, Sendable {
    public typealias State = GuideFeedbackCard.State

    public let id: String
    public let state: State?
    /// The draft, or the words as they were sent.
    public let note: String
    /// The report it goes to; nil while the person has to pick one of `choices`.
    public let report: GuideReplyReport?
    public let choices: [GuideReplyReport]
    public let sentAt: String?

    private enum CodingKeys: String, CodingKey { case id, state, note, report, choices, sentAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        state = c.maybe(State.self, .state)
        note = c.text(.note)
        report = c.maybe(GuideReplyReport.self, .report)
        choices = c.list(GuideReplyReport.self, .choices)
        sentAt = c.maybe(String.self, .sentAt)
    }
}

/// A report with updates its sender has not read.
public struct FeedbackUnread: Decodable, Equatable, Sendable {
    public let askId: String
    public let feedbackId: String
    public let title: String
    public let count: Int
    public let status: UserFeedbackStatus?
    public let note: String?

    private enum CodingKeys: String, CodingKey { case askId, feedbackId, title, count, status, note }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        askId = try c.decode(String.self, forKey: .askId)
        feedbackId = try c.decode(String.self, forKey: .feedbackId)
        title = c.text(.title)
        count = c.maybe(Int.self, .count) ?? 0
        status = c.maybe(UserFeedbackStatus.self, .status)
        note = c.maybe(String.self, .note)
    }
}

/// `GET /api/help/ask/updates`, newest first.
public struct FeedbackUnreadList: Decodable, Equatable, Sendable {
    public let reports: [FeedbackUnread]

    private enum CodingKeys: String, CodingKey { case reports }

    public init(from decoder: Decoder) throws {
        reports = try decoder.container(keyedBy: CodingKeys.self).list(FeedbackUnread.self, .reports)
    }
}

// MARK: - Still stuck

/// `GET /api/help/ask/:id/stuck`.
public struct HelpAskStuck: Decodable, Equatable, Sendable {
    public struct Admin: Decodable, Equatable, Sendable { public let name: String }
    public struct Sent: Decodable, Equatable, Sendable {
        public let adminName: String
        public let at: String
    }

    /// The admin "Ask your admin" sends to; nil when the caller is an admin, or there is no other one.
    public let admin: Admin?
    public let sentToAdmin: Sent?

    public init(admin: Admin?, sentToAdmin: Sent?) {
        self.admin = admin
        self.sentToAdmin = sentToAdmin
    }

    private enum CodingKeys: String, CodingKey { case admin, sentToAdmin }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(admin: c.maybe(Admin.self, .admin), sentToAdmin: c.maybe(Sent.self, .sentToAdmin))
    }
}

/// `POST /api/help/ask/:id/admin`: the task the admin was given.
public struct HelpAskAdminResult: Decodable, Equatable, Sendable {
    public let taskId: String
    public let adminName: String
    public let at: String
}

// MARK: - help articles, for the suggested questions

/// An article's front matter, as far as the suggested questions read it.
public struct HelpArticleMeta: Decodable, Equatable, Sendable {
    public let slug: String
    public let title: String
    public let category: String
    /// The web routes it is about.
    public let routes: [String]
    /// The errors it explains, such as `runner.offline`.
    public let errors: [String]

    private enum CodingKeys: String, CodingKey { case slug, title, category, routes, errors }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        slug = c.text(.slug)
        title = try c.decode(String.self, forKey: .title)
        category = c.text(.category)
        routes = c.list(String.self, .routes)
        errors = c.list(String.self, .errors)
    }
}

/// `GET /api/help`.
public struct HelpIndex: Decodable, Equatable, Sendable {
    public let articles: [HelpArticleMeta]

    private enum CodingKeys: String, CodingKey { case articles }

    public init(from decoder: Decoder) throws {
        articles = try decoder.container(keyedBy: CodingKeys.self).list(HelpArticleMeta.self, .articles)
    }
}

// MARK: - request bodies

/// `POST /api/help/ask`.
public struct HelpAskCreateBody: Encodable, Equatable, Sendable {
    public let content: String
    public let page: HelpAskPage?
    /// The entrance it was asked from; the assistant's panel is `drawer`, as on the web.
    public let surface: String
    public let attachmentIds: [String]?

    /// No images leaves `attachmentIds` out.
    public init(content: String, page: HelpAskPage? = nil, surface: String = "drawer", attachmentIds: [String] = []) {
        self.content = content
        self.page = page
        self.surface = surface
        self.attachmentIds = attachmentIds.isEmpty ? nil : attachmentIds
    }
}

/// `POST /api/help/ask/:id/checks`.
public struct GuideCheckCollectBody: Encodable, Equatable, Sendable {
    public let machineId: String
    public let probes: [GuideProbeItem]

    public init(machineId: String, probes: [GuideProbeItem]) {
        self.machineId = machineId
        self.probes = probes
    }
}

/// `POST /api/help/ask/:id/feedback/:feedbackId`: the report as the person edited it.
public struct GuideFeedbackSendBody: Encodable, Equatable, Sendable {
    public let feedback: GuideFeedbackKind
    public let title: String
    public let report: String
    /// Whether it names the page the conversation was opened from.
    public let includePage: Bool
    public let attachmentIds: [String]?

    /// No images leaves `attachmentIds` out.
    public init(feedback: GuideFeedbackKind, title: String, report: String, includePage: Bool, attachmentIds: [String] = []) {
        self.feedback = feedback
        self.title = title
        self.report = report
        self.includePage = includePage
        self.attachmentIds = attachmentIds.isEmpty ? nil : attachmentIds
    }
}

/// `POST /api/help/ask/:id/feedback/:feedbackId/replies`: the sender's reply, on the report's card.
public struct FeedbackReplyBody: Encodable, Equatable, Sendable {
    public let note: String

    public init(note: String) { self.note = note }
}

/// `POST /api/help/ask/:id/replies/:replyId`: the person's Send of a drafted reply, to the report it is about.
public struct GuideReplySendBody: Encodable, Equatable, Sendable {
    public let note: String
    public let feedbackId: String

    public init(note: String, feedbackId: String) {
        self.note = note
        self.feedbackId = feedbackId
    }
}
