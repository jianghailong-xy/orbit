import Foundation
import Observation

/// What the assistant's panel reads and writes through: `APIClient` in the app, a fake in tests.
public protocol HelpAskAPI: Sendable {
    func createHelpAsk(_ body: HelpAskCreateBody) async throws -> HelpAskCreated
    func helpAskConversations() async throws -> HelpAskList
    func helpAsk(_ id: String) async throws -> HelpAskConversation
    func followUpHelpAsk(_ id: String, content: String, attachmentIds: [String]) async throws -> HelpAskConversation
    func approveGuideAction(askID: String, actionID: String) async throws -> HelpAskConversation
    func dismissGuideAction(askID: String, actionID: String) async throws -> HelpAskConversation
    func collectGuideChecks(askID: String, _ body: GuideCheckCollectBody) async throws -> GuideCheck
    func sendGuideChecks(askID: String, checkID: String) async throws -> HelpAskConversation
    func discardGuideChecks(askID: String, checkID: String) async throws -> GuideCheck
    func sendGuideFeedback(askID: String, feedbackID: String, _ body: GuideFeedbackSendBody) async throws -> HelpAskConversation
    func replyToFeedback(askID: String, feedbackID: String, note: String) async throws -> HelpAskConversation
    func sendGuideReply(askID: String, replyID: String, _ body: GuideReplySendBody) async throws -> HelpAskConversation
    func helpAskStuck(_ id: String) async throws -> HelpAskStuck
    func recordHelpAskRetry(_ id: String) async throws
    func askAdmin(helpAskID id: String) async throws -> HelpAskAdminResult
    func unreadFeedbackUpdates() async throws -> FeedbackUnreadList
    func readFeedbackUpdates(askID: String, feedbackID: String, updateID: String) async throws
    func voteHelpAnswer(_ answerID: String, helpful: Bool) async throws
}

extension APIClient: HelpAskAPI {}

/// Why a read or a press did not go through: the server's own sentence, which it writes in the person's language, else
/// this app's line for what failed.
public struct HelpAskProblem: Equatable, Sendable {
    public let message: String?
    /// The `OrbitL10n` key said when the server gave no sentence, and what fills it.
    public let fallback: String
    public let machine: String?

    init(_ error: Error, fallback: String, machine: String? = nil) {
        if case APIError.http(_, let body)? = error as? APIError { message = ComposerLogic.serverMessage(body) } else { message = nil }
        self.fallback = fallback
        self.machine = machine
    }

    public func text(_ l10n: OrbitL10n) -> String {
        message ?? l10n.t(fallback, machine.map { ["machine": .text($0)] } ?? [:])
    }
}

/// One assistant panel: the conversation it shows, the past ones, what is typed, and every press in it. It reads the
/// conversation again only while the server is answering or a machine is collecting checks, and only while the panel is
/// open and on screen. Nothing the assistant proposes is carried out but by `approve`, the person's own press.
@available(macOS 14.0, *)
@MainActor
@Observable
public final class HelpAskPanelModel {
    public private(set) var isOpen = false
    /// The past conversations are up, in a card over the one shown.
    public private(set) var showsHistory = false
    /// The conversation shown; nil for a new one.
    public private(set) var askID: String?
    /// Nil while it is first read, and for a new one.
    public private(set) var conversation: HelpAskConversation?
    /// The past conversations, newest first; nil until they are read.
    public private(set) var history: [HelpAskRow]?
    /// Reports with updates the person has not read.
    public private(set) var unread: [FeedbackUnread] = []
    /// What Still stuck offers in this conversation, once `loadStuck` has read it.
    public private(set) var stuck: HelpAskStuck?

    /// Why the conversation, or the list, could not be read. Cleared by the next read that gets through.
    public private(set) var readProblem: HelpAskProblem?
    public private(set) var historyProblem: HelpAskProblem?
    /// Why the last press did not go through. The view clears it once it is shown.
    public var pressProblem: HelpAskProblem?

    /// The cards (by action, check, feedback or reply id) with a press on its way.
    public private(set) var pressing: Set<String> = []
    /// The Yes (true) or No the person gave, by `HelpAskLogic.answerID`.
    public private(set) var votes: [String: Bool] = [:]

    private var texts: [String: String] = [:]
    private var sendingIn: Set<String> = []
    /// Counts the new conversations started, so each has its own draft.
    private var newCount = 0
    private var visible = true

    @ObservationIgnored private let api: HelpAskAPI
    @ObservationIgnored private let sleep: @Sendable (TimeInterval) async throws -> Void
    @ObservationIgnored private var poll: Task<Void, Never>?
    @ObservationIgnored private var historyPoll: Task<Void, Never>?
    /// Reads of the conversation sent, and the newest one whose answer, or a write's, is shown. An answer that left the
    /// server before what is shown must not replace it.
    @ObservationIgnored private var readsSent = 0
    @ObservationIgnored private var readShown = 0
    @ObservationIgnored private var failures = 0
    @ObservationIgnored private var historyFailures = 0

    public init(api: HelpAskAPI,
                sleep: @escaping @Sendable (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) }) {
        self.api = api
        self.sleep = sleep
    }

    // MARK: what is shown

    public var working: Bool { conversation?.status == .working }
    public var exchanges: [AskExchange] { HelpAskLogic.exchanges(conversation?.messages ?? []) }

    /// Names what is being written: a conversation's next question, or this new one. The view keeps its images by it.
    public var draftKey: String { askID.map { "ask:\($0)" } ?? "new:\(newCount)" }

    /// What is typed in the composer. Each conversation, and the new one, keeps its own.
    public var text: String {
        get { texts[draftKey] ?? "" }
        set { texts[draftKey] = newValue }
    }

    public var sending: Bool { sendingIn.contains(draftKey) }

    /// Whether the composer's text can go: a follow-up waits for the answer being written.
    public var canSend: Bool { canSend(text) }

    private func canSend(_ text: String) -> Bool {
        let words = HelpAskLogic.trimmed(text)
        return !words.isEmpty && words.utf16.count <= HelpAskLogic.questionLimit && !sending
            && (askID == nil || (conversation != nil && !working))
    }

    /// Whether Still stuck is under the newest answer: the person said No to it and it is not a report or a reply they sent, or it explains a failure whose cause
    /// Orbit could not name.
    public var showsStillStuck: Bool {
        guard let askID, let conversation, !working, let last = exchanges.last else { return false }
        if let failure = conversation.failure, failure.failureKind == nil, exchanges.count == 1 { return true }
        return votes[HelpAskLogic.answerID(askID: askID, exchange: last)] == false
            && HelpAskLogic.asksVerdict(under: last, in: conversation)
    }

    // MARK: opening and moving

    /// Open the panel where it was left.
    public func open() async {
        setOpen()
        await catchUp()
    }

    /// The panel is open from here on, before anything is read, so a press right after this one finds it open.
    public func setOpen() { isOpen = true }

    /// Read what an opened panel shows.
    public func catchUp() async {
        async let updates: Void = loadUnread()
        await reload()
        await updates
    }

    public func close() {
        isOpen = false
        showsHistory = false
        stopPolling()
    }

    /// The app was hidden or shown again. Nothing is read while it is hidden.
    public func setVisible(_ visible: Bool) async {
        guard visible != self.visible else { return }
        self.visible = visible
        if visible, isOpen { await reload() } else { stopPolling() }
    }

    public func newConversation() {
        newCount += 1
        show(nil)
    }

    /// Continue a past conversation.
    public func pick(_ id: String) async {
        if id != askID { show(id) }
        showsHistory = false
        await reload()
    }

    public func showHistory(_ shown: Bool) async {
        showsHistory = shown
        await reload()
    }

    private func show(_ id: String?) {
        stopPolling()
        askID = id
        conversation = nil
        stuck = nil
        readProblem = nil
        pressProblem = nil
        showsHistory = false
        failures = 0
        readShown = readsSent
    }

    // MARK: reading

    /// Read what the panel shows, and go on reading it while something in it is moving.
    public func reload() async {
        stopPolling()
        await read()
        startPolling()
    }

    private func read() async {
        async let list: Void = showsHistory ? loadHistory() : ()
        await loadConversation()
        await list
    }

    private func loadConversation() async {
        guard let id = askID else { return }
        readsSent += 1
        let ticket = readsSent
        do {
            let fresh = try await api.helpAsk(id)
            guard id == askID, ticket > readShown else { return }
            readShown = ticket
            settle(fresh)
        } catch {
            guard id == askID, ticket > readShown else { return }
            failures += 1
            readProblem = HelpAskProblem(error, fallback: OrbitL10n.Common.helpAskReadError)
        }
    }

    private func loadHistory() async {
        do {
            let rows = try await api.helpAskConversations().questions
            if rows != history { history = rows }
            if historyProblem != nil { historyProblem = nil }
            historyFailures = 0
        } catch {
            historyFailures += 1
            historyProblem = HelpAskProblem(error, fallback: OrbitL10n.Common.helpAskReadError)
        }
    }

    /// Read the unread updates: the dot on the entrance, so the app also asks while the panel is closed. A read that
    /// fails leaves what is known.
    public func loadUnread() async {
        guard let reports = try? await api.unreadFeedbackUpdates().reports, reports != unread else { return }
        unread = reports
    }

    private func settle(_ fresh: HelpAskConversation) {
        failures = 0
        if readProblem != nil { readProblem = nil }
        // Written only when it moved: an equal write redraws the panel, and this is read three times a second.
        if fresh != conversation { conversation = fresh }
    }

    /// Show the conversation a write answered with: newer than any read sent before it.
    private func adopt(_ fresh: HelpAskConversation, of id: String) {
        guard id == askID else { return }
        readShown = readsSent
        settle(fresh)
        stopPolling()
        startPolling()
    }

    // MARK: polling

    /// How soon to read again, or nil to stop. A read that fails waits longer each time; a conversation that has not
    /// been read once is tried three more times.
    var pollInterval: TimeInterval? {
        guard isOpen, visible else { return nil }
        let own: TimeInterval?
        if let conversation {
            own = HelpAskLogic.pollInterval(conversation)
        } else {
            own = askID != nil && (1...3).contains(failures) ? HelpAskLogic.checksPoll : nil
        }
        return own.map { PollSchedule.backoff($0, failures: failures, jitter: 0) }
    }

    /// The same for the past conversations, while their card is up.
    private var historyPollInterval: TimeInterval? {
        guard isOpen, visible, showsHistory else { return nil }
        return HelpAskLogic.pollInterval(history ?? []).map { PollSchedule.backoff($0, failures: historyFailures, jitter: 0) }
    }

    private func startPolling() {
        followHistory()
        guard poll == nil, pollInterval != nil else { return }
        poll = Task { [weak self, sleep] in
            while let wait = self?.pollInterval {
                try? await sleep(wait)
                if Task.isCancelled { return }
                await self?.loadConversation()
                if Task.isCancelled { return }
            }
            self?.poll = nil
        }
    }

    private func followHistory() {
        guard historyPoll == nil, historyPollInterval != nil else { return }
        historyPoll = Task { [weak self, sleep] in
            while let wait = self?.historyPollInterval {
                try? await sleep(wait)
                if Task.isCancelled { return }
                await self?.loadHistory()
                if Task.isCancelled { return }
            }
            self?.historyPoll = nil
        }
    }

    private func stopPolling() {
        poll?.cancel()
        poll = nil
        historyPoll?.cancel()
        historyPoll = nil
    }

    // MARK: asking

    /// Send what is typed: the first question of a new conversation, or a follow-up. True once the server has it; the
    /// text is then cleared, unless it was changed meanwhile.
    @discardableResult
    public func send(page: HelpAskPage? = nil, attachmentIds: [String] = []) async -> Bool {
        let key = draftKey
        let typed = text
        guard await ask(typed, page: page, attachmentIds: attachmentIds) else { return false }
        if texts[key] == typed { texts[key] = nil }
        return true
    }

    /// Ask a question that was not typed, such as a suggested one; what is typed stays.
    @discardableResult
    public func ask(_ question: String, page: HelpAskPage? = nil, attachmentIds: [String] = []) async -> Bool {
        guard canSend(question) else { return false }
        let content = HelpAskLogic.trimmed(question)
        let key = draftKey
        sendingIn.insert(key)
        defer { sendingIn.remove(key) }
        pressProblem = nil
        let id = askID
        do {
            if let id {
                adopt(try await api.followUpHelpAsk(id, content: content, attachmentIds: attachmentIds), of: id)
            } else {
                let made = try await api.createHelpAsk(HelpAskCreateBody(content: content, page: page, attachmentIds: attachmentIds))
                // The person may have started another, or picked a past one, while it was on its way.
                guard key == draftKey else { return true }
                let listed = showsHistory
                show(made.id)
                showsHistory = listed
                if isOpen { await reload() }
            }
            return true
        } catch {
            if key == draftKey {
                pressProblem = HelpAskProblem(error, fallback: id == nil ? OrbitL10n.Common.helpAskSendError : OrbitL10n.Common.helpAskFollowUpError)
            }
            return false
        }
    }

    // MARK: cards

    /// Carry out a proposed change. True once it is; the caller then reads the account's settings again.
    @discardableResult
    public func approve(_ action: GuideActionCard) async -> Bool {
        guard action.canDecide else { return false }
        return await press(action.id, OrbitL10n.Common.guideApproveError) { api, ask in
            try await api.approveGuideAction(askID: ask, actionID: action.id)
        }
    }

    @discardableResult
    public func dismiss(_ action: GuideActionCard) async -> Bool {
        guard action.canDecide else { return false }
        return await press(action.id, OrbitL10n.Common.guideDismissError) { api, ask in
            try await api.dismissGuideAction(askID: ask, actionID: action.id)
        }
    }

    /// Ask the offer's machine for the checks the person ticked.
    @discardableResult
    public func collect(_ probes: [GuideProbeItem], from offer: GuideCheckOffer) async -> Bool {
        guard offer.unavailable == nil, !probes.isEmpty else { return false }
        return await press(offer.machineId, OrbitL10n.Common.guideCollectError, machine: offer.machine) { api, ask in
            _ = try await api.collectGuideChecks(askID: ask, GuideCheckCollectBody(machineId: offer.machineId, probes: probes))
            return nil
        }
    }

    /// Give the assistant what a machine collected. Waits for an answer being written.
    @discardableResult
    public func send(_ check: GuideCheck) async -> Bool {
        guard check.state == .collected, !working else { return false }
        return await press(check.id, OrbitL10n.Common.guideSendError) { api, ask in
            try await api.sendGuideChecks(askID: ask, checkID: check.id)
        }
    }

    /// Drop a collection, unsent, or one the machine has not answered yet.
    @discardableResult
    public func discard(_ check: GuideCheck) async -> Bool {
        guard check.state == .collected || check.state == .collecting else { return false }
        return await press(check.id, OrbitL10n.Common.guideDiscardError) { api, ask in
            _ = try await api.discardGuideChecks(askID: ask, checkID: check.id)
            return nil
        }
    }

    /// Send the admins a drafted report, as the person edited it.
    @discardableResult
    public func sendFeedback(_ card: GuideFeedbackCard, _ body: GuideFeedbackSendBody) async -> Bool {
        guard card.state == .offered, card.receivable else { return false }
        return await press(card.id, OrbitL10n.Common.feedbackSendError) { api, ask in
            try await api.sendGuideFeedback(askID: ask, feedbackID: card.id, body)
        }
    }

    /// Send the admins the person's own words on a report they sent.
    @discardableResult
    public func reply(_ note: String, to card: GuideFeedbackCard) async -> Bool {
        guard card.state == .sent, card.receivable, !HelpAskLogic.trimmed(note).isEmpty else { return false }
        return await press(card.id, OrbitL10n.Common.feedbackReplyError) { api, ask in
            try await api.replyToFeedback(askID: ask, feedbackID: card.id, note: note)
        }
    }

    /// Send the admins a drafted reply, as the person edited it, on the report it is about.
    @discardableResult
    public func sendReply(_ card: GuideReplyCard, note: String, to report: GuideReplyReport) async -> Bool {
        guard card.state == .offered, !HelpAskLogic.trimmed(note).isEmpty else { return false }
        return await press(card.id, OrbitL10n.Common.feedbackReplyError) { api, ask in
            try await api.sendGuideReply(askID: ask, replyID: card.id, GuideReplySendBody(note: note, feedbackId: report.feedbackId))
        }
    }

    /// One press on a card, at most one at a time for each. `work` answers with the conversation, or nil when it has to
    /// be read again. A press that fails reads it again too: the card may have been decided elsewhere.
    private func press(_ card: String, _ fallback: String, machine: String? = nil,
                       _ work: (HelpAskAPI, String) async throws -> HelpAskConversation?) async -> Bool {
        guard let id = askID, !pressing.contains(card) else { return false }
        pressing.insert(card)
        defer { pressing.remove(card) }
        pressProblem = nil
        do {
            if let fresh = try await work(api, id) {
                adopt(fresh, of: id)
            } else if id == askID {
                await reload()
            }
            return true
        } catch {
            guard id == askID else { return false }
            pressProblem = HelpAskProblem(error, fallback: fallback, machine: machine)
            await reload()
            return false
        }
    }

    /// The person has a sent report on screen: its updates are read. One that does not reach the server stays unread.
    public func markUpdatesRead(_ card: GuideFeedbackCard) async {
        guard let id = askID, let last = card.updates.last(where: \.unread) else { return }
        guard (try? await api.readFeedbackUpdates(askID: id, feedbackID: card.id, updateID: last.id)) != nil else { return }
        unread.removeAll { $0.feedbackId == card.id }
        if id == askID { await reload() }
    }

    // MARK: did this answer it?

    /// A vote that does not reach the server is not worth interrupting the person for.
    public func vote(_ exchange: AskExchange, helpful: Bool) async {
        guard let askID else { return }
        let answer = HelpAskLogic.answerID(askID: askID, exchange: exchange)
        votes[answer] = helpful
        try? await api.voteHelpAnswer(answer, helpful: helpful)
    }

    public func loadStuck() async {
        guard let id = askID, let read = try? await api.helpAskStuck(id), id == askID else { return }
        stuck = read
    }

    /// Still stuck → say what is still wrong. The view puts the cursor in the composer without waiting for this.
    public func recordRetry() async {
        guard let askID else { return }
        try? await api.recordHelpAskRetry(askID)
    }

    /// Still stuck → Ask your admin, once.
    @discardableResult
    public func askAdmin() async -> Bool {
        guard let admin = stuck?.admin, stuck?.sentToAdmin == nil else { return false }
        return await press("admin", OrbitL10n.Common.helpStuckAdminError) { api, ask in
            let sent = try await api.askAdmin(helpAskID: ask)
            if ask == self.askID {
                self.stuck = HelpAskStuck(admin: admin, sentToAdmin: .init(adminName: sent.adminName, at: sent.at))
            }
            return nil
        }
    }
}
