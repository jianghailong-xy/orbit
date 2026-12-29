import Foundation

/// What a session asked the account owner to do (apiserver `owner-requests`): the wire shapes, read
/// leniently so one field a newer server adds or an older one omits never costs the whole list.
/// The rules over them are `OwnerRequests` (App/OwnerRequests.swift); web parity: `lib/ownerRequests.ts`.
public enum OwnerRequestKind: String, Codable, Sendable, CaseIterable {
    case decision = "DECISION"
    case secret = "SECRET"
    case manualStep = "MANUAL_STEP"
    case confirm = "CONFIRM"
    /// An agent asking the owner to create a wiki for its workspace's repository (docs/wiki-explicit-creation-design.md §3.6).
    case wikiCreate = "WIKI_CREATE"
    /// An agent proposing changes to the owner's own Settings (docs/settings-from-conversation-design.md §5.1).
    case settingsChange = "SETTINGS_CHANGE"
    /// An agent on an Orbit Cloud runner asking the owner to sign in to a site in that runner's browser.
    case browserSignIn = "BROWSER_SIGN_IN"
    /// An agent proposing one setting of a runner (its Max Concurrent), which the owner applies with one press.
    case change = "CHANGE"
    /// An agent asking the owner to reopen a settled project (docs/project-reopen-request-design.md §6).
    case projectReopen = "PROJECT_REOPEN"
    /// The server asking for the git name and email a paused unattended write needs in one repository on one runner.
    case gitIdentity = "GIT_IDENTITY"
    /// A project's coordinator proposing an edit to the sealed ProjectLandingPolicy (§9.3, §10.3).
    case landingPolicyChange = "LANDING_POLICY_CHANGE"
    /// An agent asking the owner to make a sandbox preview or hosted service public for a bounded time.
    case publicPreview = "PUBLIC_PREVIEW"
}

public enum OwnerRequestState: String, Codable, Sendable, CaseIterable {
    case pending = "PENDING"
    case done = "DONE"
    case declined = "DECLINED"
    case expired = "EXPIRED"
    case withdrawn = "WITHDRAWN"
}

public struct OwnerRequestOption: Codable, Equatable, Sendable {
    public var label: String
    public var description: String?
    public init(label: String, description: String? = nil) {
        self.label = label
        self.description = description
    }
}

public struct OwnerRequestStep: Codable, Equatable, Sendable {
    public var text: String
    public let command: String?
    public let link: String?
    public init(text: String, command: String? = nil, link: String? = nil) {
        self.text = text
        self.command = command
        self.link = link
    }
}

public struct OwnerRequestSecretSpec: Codable, Equatable, Sendable {
    public let name: String
    public let runnerId: String
    public let envVar: String?
    public let filePath: String?
    public init(name: String, runnerId: String, envVar: String? = nil, filePath: String? = nil) {
        self.name = name
        self.runnerId = runnerId
        self.envVar = envVar
        self.filePath = filePath
    }
}

/// One key of a SECRET request: its label and where it goes. A request asking for several lists them in
/// `secretSpecs`, the first being `secretSpec`.
public struct OwnerRequestSecretKey: Codable, Equatable, Sendable {
    public var name: String
    public let envVar: String?
    public let filePath: String?
    public init(name: String, envVar: String? = nil, filePath: String? = nil) {
        self.name = name
        self.envVar = envVar
        self.filePath = filePath
    }
}

/// Where the key a SECRET request delivered stands. Never the value or anything derived from it.
public struct OwnerRequestSecretGrant: Codable, Equatable, Sendable {
    public enum State: String, Codable, Sendable {
        case pendingDelivery = "PENDING_DELIVERY"
        case active = "ACTIVE"
        case removing = "REMOVING"
        case removed = "REMOVED"
    }
    public let state: State
    public let endReason: String?
    public let exposure: String
    public let expiresAt: String
    public let deliveredAt: String?
    public let removedAt: String?
    public let removalNote: String?
    public let runnerOnline: Bool
    public let runnerLastSeenAt: String?
    /// How many keys the owner entered: one grant per key, moving together. Absent from an older server.
    public let keyCount: Int?
    /// A multi-key request whose delivery failed: the env var or path of the key that did not arrive.
    public let failedKey: String?

    public init(state: State, endReason: String? = nil, exposure: String = "ENV", expiresAt: String,
                deliveredAt: String? = nil, removedAt: String? = nil, removalNote: String? = nil,
                runnerOnline: Bool = true, runnerLastSeenAt: String? = nil, keyCount: Int? = nil,
                failedKey: String? = nil) {
        self.state = state
        self.endReason = endReason
        self.exposure = exposure
        self.expiresAt = expiresAt
        self.deliveredAt = deliveredAt
        self.removedAt = removedAt
        self.removalNote = removalNote
        self.runnerOnline = runnerOnline
        self.runnerLastSeenAt = runnerLastSeenAt
        self.keyCount = keyCount
        self.failedKey = failedKey
    }
}

/// CHANGE: the runner setting asked for (`change_spec`), and its value when it was asked.
public struct OwnerRequestChangeSpec: Codable, Equatable, Sendable {
    public let runnerId: String
    public let field: String
    public let requested: Int
    public let before: Int
    public init(runnerId: String, field: String = "maxConcurrent", requested: Int, before: Int) {
        self.runnerId = runnerId
        self.field = field
        self.requested = requested
        self.before = before
    }
}

public struct OwnerRequestAnswer: Codable, Equatable, Sendable {
    public let option: Int?
    public let text: String?
    /// WIKI_CREATE once DONE: the wiki made.
    public let spaceId: String?
    public let name: String?
    /// GIT_IDENTITY once DONE: `name` and `email`, the git identity saved to the repository.
    public let email: String?
    /// CHANGE once DONE: the value written, and the value it replaced at that moment.
    public let applied: Int?
    public let actualBefore: Int?
    public init(option: Int? = nil, text: String? = nil, spaceId: String? = nil, name: String? = nil,
                email: String? = nil, applied: Int? = nil, actualBefore: Int? = nil) {
        self.option = option
        self.text = text
        self.spaceId = spaceId
        self.name = name
        self.email = email
        self.applied = applied
        self.actualBefore = actualBefore
    }
}

public struct OwnerRequest: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let kind: OwnerRequestKind
    public let state: OwnerRequestState
    public var title: String
    public var why: String
    public let blocksTaskIds: [String]
    public var ifUnanswered: String?
    public var options: [OwnerRequestOption]?
    public let recommendedOption: Int?
    public var steps: [OwnerRequestStep]?
    public let secretSpec: OwnerRequestSecretSpec?
    /// SECRET: every key the request asks for, the first being `secretSpec`. More than one draws the
    /// multi-key card. Absent from an older server.
    public var secretSpecs: [OwnerRequestSecretKey]?
    /// SECRET: what ends the key — `TASK` or `SESSION` (design §6.1).
    public let secretScope: String?
    public let secretGrant: OwnerRequestSecretGrant?
    public var verifyHint: String?
    /// WIKI_CREATE: the repository the wiki is asked for, and the asking session's workspace it would read it from.
    public let repoUrlNorm: String?
    public let workspaceId: String?
    /// BROWSER_SIGN_IN: the site to sign in to, and the Orbit Cloud runner whose browser it is.
    public let browserSite: String?
    public let browserRunnerId: String?
    /// The asking session's title, when the server serves it.
    public let askedBySessionTitle: String?
    public let expiresAt: String?
    public let askedBySessionId: String
    public let projectId: String?
    public let resolvedAt: String?
    public let resolvedByUserId: String?
    public let resolutionNote: String?
    public let answer: OwnerRequestAnswer?
    /// The client that ended it, from `X-Orbit-Client`, when the server serves it.
    public let resolvedClient: String?
    public let createdAt: String
    /// The request's agent-written words in the owner's language (Settings › Translation): title,
    /// why, ifUnanswered, options, the steps' text and verifyHint. Nil until translated.
    public let translation: OwnerCardTranslation?
    /// SETTINGS_CHANGE: `{changes: [{key, from, to, tier}]}`; read with `SettingsFromConversation.entries`.
    public let payload: JSONValue?
    /// CHANGE: the runner setting asked for, and its value when it was asked.
    public let changeSpec: OwnerRequestChangeSpec?
    /// Who answers it, in a team only.
    public private(set) var decider: CardDecider? = nil

    public init(id: String, kind: OwnerRequestKind, state: OwnerRequestState = .pending, title: String,
                why: String, blocksTaskIds: [String] = [], ifUnanswered: String? = nil,
                options: [OwnerRequestOption]? = nil, recommendedOption: Int? = nil,
                steps: [OwnerRequestStep]? = nil, secretSpec: OwnerRequestSecretSpec? = nil,
                secretSpecs: [OwnerRequestSecretKey]? = nil, secretScope: String? = nil, secretGrant: OwnerRequestSecretGrant? = nil,
                verifyHint: String? = nil, repoUrlNorm: String? = nil, workspaceId: String? = nil,
                browserSite: String? = nil, browserRunnerId: String? = nil, askedBySessionTitle: String? = nil,
                expiresAt: String? = nil, askedBySessionId: String,
                projectId: String? = nil, resolvedAt: String? = nil, resolvedByUserId: String? = nil,
                resolutionNote: String? = nil, answer: OwnerRequestAnswer? = nil,
                resolvedClient: String? = nil, createdAt: String,
                translation: OwnerCardTranslation? = nil, payload: JSONValue? = nil,
                changeSpec: OwnerRequestChangeSpec? = nil) {
        self.id = id
        self.kind = kind
        self.state = state
        self.title = title
        self.why = why
        self.blocksTaskIds = blocksTaskIds
        self.ifUnanswered = ifUnanswered
        self.options = options
        self.recommendedOption = recommendedOption
        self.steps = steps
        self.secretSpec = secretSpec
        self.secretSpecs = secretSpecs
        self.secretScope = secretScope
        self.secretGrant = secretGrant
        self.verifyHint = verifyHint
        self.repoUrlNorm = repoUrlNorm
        self.workspaceId = workspaceId
        self.browserSite = browserSite
        self.browserRunnerId = browserRunnerId
        self.askedBySessionTitle = askedBySessionTitle
        self.expiresAt = expiresAt
        self.askedBySessionId = askedBySessionId
        self.projectId = projectId
        self.resolvedAt = resolvedAt
        self.resolvedByUserId = resolvedByUserId
        self.resolutionNote = resolutionNote
        self.answer = answer
        self.resolvedClient = resolvedClient
        self.createdAt = createdAt
        self.translation = translation
        self.payload = payload
        self.changeSpec = changeSpec
    }

    private enum CodingKeys: String, CodingKey {
        case id, kind, state, title, why, blocksTaskIds, ifUnanswered, options, recommendedOption, steps
        case secretSpec, secretSpecs, secretScope, secretGrant, verifyHint, repoUrlNorm, workspaceId, expiresAt, askedBySessionId, projectId
        case browserSite, browserRunnerId, askedBySessionTitle
        case resolvedAt, resolvedByUserId, resolutionNote, answer, resolvedClient, createdAt, translation, payload, changeSpec, decider
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(OwnerRequestKind.self, forKey: .kind)
        state = try c.decode(OwnerRequestState.self, forKey: .state)
        title = try c.decode(String.self, forKey: .title)
        why = (try? c.decodeIfPresent(String.self, forKey: .why)) ?? ""
        blocksTaskIds = (try? c.decodeIfPresent([String].self, forKey: .blocksTaskIds)) ?? []
        ifUnanswered = try? c.decodeIfPresent(String.self, forKey: .ifUnanswered)
        options = try? c.decodeIfPresent([OwnerRequestOption].self, forKey: .options)
        recommendedOption = try? c.decodeIfPresent(Int.self, forKey: .recommendedOption)
        steps = try? c.decodeIfPresent([OwnerRequestStep].self, forKey: .steps)
        secretSpec = try? c.decodeIfPresent(OwnerRequestSecretSpec.self, forKey: .secretSpec)
        secretSpecs = (try? c.decodeIfPresent([OwnerRequestSecretKey].self, forKey: .secretSpecs)) ?? nil
        secretScope = try? c.decodeIfPresent(String.self, forKey: .secretScope)
        secretGrant = try? c.decodeIfPresent(OwnerRequestSecretGrant.self, forKey: .secretGrant)
        verifyHint = try? c.decodeIfPresent(String.self, forKey: .verifyHint)
        repoUrlNorm = try? c.decodeIfPresent(String.self, forKey: .repoUrlNorm)
        workspaceId = try? c.decodeIfPresent(String.self, forKey: .workspaceId)
        browserSite = try? c.decodeIfPresent(String.self, forKey: .browserSite)
        browserRunnerId = try? c.decodeIfPresent(String.self, forKey: .browserRunnerId)
        askedBySessionTitle = try? c.decodeIfPresent(String.self, forKey: .askedBySessionTitle)
        expiresAt = try? c.decodeIfPresent(String.self, forKey: .expiresAt)
        askedBySessionId = try c.decode(String.self, forKey: .askedBySessionId)
        projectId = try? c.decodeIfPresent(String.self, forKey: .projectId)
        resolvedAt = try? c.decodeIfPresent(String.self, forKey: .resolvedAt)
        resolvedByUserId = try? c.decodeIfPresent(String.self, forKey: .resolvedByUserId)
        resolutionNote = try? c.decodeIfPresent(String.self, forKey: .resolutionNote)
        answer = try? c.decodeIfPresent(OwnerRequestAnswer.self, forKey: .answer)
        resolvedClient = try? c.decodeIfPresent(String.self, forKey: .resolvedClient)
        createdAt = try c.decode(String.self, forKey: .createdAt)
        translation = (try? c.decodeIfPresent(OwnerCardTranslation.self, forKey: .translation)) ?? nil
        payload = (try? c.decodeIfPresent(JSONValue.self, forKey: .payload)) ?? nil
        changeSpec = (try? c.decodeIfPresent(OwnerRequestChangeSpec.self, forKey: .changeSpec)) ?? nil
        decider = (try? c.decodeIfPresent(CardDecider.self, forKey: .decider)) ?? nil
    }
}

/// `GET /owner-requests?state=…`. A row this build cannot read is dropped, not the list.
public struct OwnerRequestList: Decodable, Sendable {
    public let requests: [OwnerRequest]
    /// The scheduled tasks' four kinds (SCHEDULE_FAILED, _HELD, _APPROVAL, _WIDEN), which `OwnerRequest` does not
    /// read: they are answered at the schedule's own doors, and drawn by `ScheduleWaitingCards`.
    public let scheduleItems: [ScheduleWaitingItem]
    /// A condition's two kinds (CONDITION_UNKNOWN, CONDITION_STILL_WAITING), drawn by `ConditionWaitingCardView`.
    public let conditionItems: [ConditionWaitingItem]

    public init(requests: [OwnerRequest], scheduleItems: [ScheduleWaitingItem] = [],
                conditionItems: [ConditionWaitingItem] = []) {
        self.requests = requests
        self.scheduleItems = scheduleItems
        self.conditionItems = conditionItems
    }

    private enum CodingKeys: String, CodingKey { case requests }
    private struct Lenient: Decodable {
        let value: OwnerRequest?
        init(from decoder: Decoder) throws { value = try? OwnerRequest(from: decoder) }
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        requests = try c.decode([Lenient].self, forKey: .requests).compactMap(\.value)
        scheduleItems = ((try? c.decode([ScheduleLenient<ScheduleWaitingItem>].self, forKey: .requests)) ?? [])
            .compactMap(\.value)
        conditionItems = ((try? c.decode([ScheduleLenient<ConditionWaitingItem>].self, forKey: .requests)) ?? [])
            .compactMap(\.value)
    }
}

/// A saved account secret, by label only: no route returns a value.
public struct AccountSecret: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let label: String
    public init(id: String, label: String) {
        self.id = id
        self.label = label
    }
}

public struct AccountSecretList: Decodable, Sendable {
    public let secrets: [AccountSecret]
}

/// `POST /owner-requests/:id/done`. A DECISION needs an option or words; the other kinds send nothing.
public struct OwnerRequestDoneBody: Encodable, Equatable, Sendable {
    public let option: Int?
    public let text: String?
    /// `true` delivers `text` untranslated (Send as written); nil is left out of the body.
    public let sendAsWritten: Bool?
    public init(option: Int? = nil, text: String? = nil, sendAsWritten: Bool = false) {
        self.option = option
        self.text = text
        self.sendAsWritten = sendAsWritten ? true : nil
    }
}

/// `POST /owner-requests/:id/git-identity`: the git name and email saved to the request's repository's .git/config.
public struct OwnerRequestGitIdentityBody: Encodable, Equatable, Sendable {
    public let name: String
    public let email: String
    public init(name: String, email: String) {
        self.name = name
        self.email = email
    }
}

/// `POST /owner-requests/:id/apply`: the value the owner applies, the requested one or one they chose.
public struct OwnerRequestApplyBody: Encodable, Equatable, Sendable {
    public let maxConcurrent: Int
    public init(maxConcurrent: Int) { self.maxConcurrent = maxConcurrent }
}

/// `POST /owner-requests/:id/decline`. The reason is required: the asking session acts on it.
public struct OwnerRequestDeclineBody: Encodable, Equatable, Sendable {
    public let reason: String
    /// `true` delivers the reason untranslated (Send as written); nil is left out of the body.
    public let sendAsWritten: Bool?
    public init(reason: String, sendAsWritten: Bool = false) {
        self.reason = reason
        self.sendAsWritten = sendAsWritten ? true : nil
    }
}

/// One key's part of a multi-key Provide: the key by the name the agent filed it under, and its value
/// (optionally saved under a label) or a saved secret's id.
public struct OwnerRequestSecretKeyBody: Encodable, Equatable, Sendable {
    public let name: String
    public let value: String?
    public let saveAs: String?
    public let savedSecretId: String?
    public init(name: String, value: String? = nil, saveAs: String? = nil, savedSecretId: String? = nil) {
        self.name = name
        self.value = value
        self.saveAs = saveAs
        self.savedSecretId = savedSecretId
    }
}

/// `POST /owner-requests/:id/secret`: the key, optionally saved under a label, or a saved secret's id;
/// for a request asking for several keys, every one of them at once (`keys`).
/// Built at the press and handed straight to the request: never stored, logged or put in a URL.
public enum OwnerRequestSecretBody: Encodable, Sendable {
    case value(String, saveAs: String?)
    case saved(id: String)
    case keys([OwnerRequestSecretKeyBody])

    private enum CodingKeys: String, CodingKey { case value, saveAs, savedSecretId, keys }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .value(value, saveAs):
            try c.encode(value, forKey: .value)
            try c.encodeIfPresent(saveAs, forKey: .saveAs)
        case let .saved(id):
            try c.encode(id, forKey: .savedSecretId)
        case let .keys(keys):
            try c.encode(keys, forKey: .keys)
        }
    }
}
