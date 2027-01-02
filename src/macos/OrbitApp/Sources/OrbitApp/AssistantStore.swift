import Foundation
import Observation
import OrbitKit
import SwiftUI
import UniformTypeIdentifiers

/// The Orbit Assistant in this app: the panel's model from OrbitKit, and what the views keep beside it — the images
/// staged for a question, a report as the person has edited it, the help index behind the suggested questions. One per
/// signed-in instance, shared by the Mac's panel and the phone's page.
@MainActor
@Observable
final class AssistantStore {
    /// What the person has done to a drafted report. It outlives the views: a closed panel's edits are there again when
    /// it opens.
    struct ReportEdits: Equatable {
        var kind: GuideFeedbackKind
        var title: String
        var report: String
        var includePage = true
        var leftOut: Set<String> = []
        var editing = false
        /// An earlier draft the person opened again.
        var opened = false
        /// Why the last send did not go through.
        var problem: String?

        init(_ card: GuideFeedbackCard) {
            kind = card.feedback ?? .bug
            title = card.title
            report = card.report
        }
    }

    /// What the person is writing on a report they sent, kept as `ReportEdits` are.
    struct Reply: Equatable {
        var text = ""
        /// Why the last send did not go through.
        var problem: String?
    }

    /// What the person has done to a drafted reply, kept as `ReportEdits` are.
    struct ReplyEdits: Equatable {
        var note: String
        /// The report they picked, where the assistant could not tell.
        var picked: GuideReplyReport?
        var editing = false
        var opened = false
        var problem: String?
    }

    let panel: HelpAskPanelModel
    /// The images of its questions and reports, which are in the person's own account.
    @ObservationIgnored let attachments: AttachmentImageStore

    /// The images staged for each conversation's next message, by `HelpAskPanelModel.draftKey`.
    private var staged: [String: [PendingAttachment]] = [:]
    var reports: [String: ReportEdits] = [:]
    /// By report.
    var replies: [String: Reply] = [:]
    /// By card.
    var replyDrafts: [String: ReplyEdits] = [:]
    /// The offers, by card, the person has put away.
    var putAway: Set<String> = []
    /// The approved settings the person has put back.
    private(set) var undone: Set<String> = []
    private(set) var articles: [HelpArticleMeta] = []
    /// The composer should take the cursor: set by opening the panel or starting a conversation, cleared once it has.
    var wantsFocus = false
    /// The conversation's Share panel is up.
    var sharing = false
    /// The report an unread row was pressed for, until its card has been scrolled to.
    var wantedReport: String?
    /// The reply box the person is writing in, by what the conversation scrolls to.
    var answering: String?

    /// Says why something did not go through.
    @ObservationIgnored var onProblem: ((String) -> Void)?
    @ObservationIgnored var l10nProvider: () -> OrbitL10n = { OrbitL10n(.en) }
    /// An approved setting is the account's now: read it again.
    @ObservationIgnored var onSettingApproved: (() async -> Void)?
    /// Puts a setting back to what the card replaced.
    @ObservationIgnored var undoSetting: (([String: JSONValue]) async throws -> Void)?

    @ObservationIgnored private let api: APIClient

    init(api: APIClient, attachments: AttachmentImageStore) {
        self.api = api
        self.attachments = attachments
        panel = HelpAskPanelModel(api: api)
    }

    func newConversation() {
        panel.newConversation()
        // A phone's keyboard would cover the questions a new conversation offers.
        #if os(macOS)
        wantsFocus = true
        #endif
    }

    /// The help index, for the suggested questions; the three anybody starts with stand in until it is read.
    func loadArticles() async {
        guard articles.isEmpty else { return }
        articles = (try? await api.helpIndex(language: l10nProvider().language).articles) ?? []
    }

    /// Open the conversation an unread report belongs to, on its card.
    func show(_ report: FeedbackUnread) async { await show(report: report.feedbackId, in: report.askId) }

    /// Bring a report's card into view, in the conversation it is in.
    func show(report feedbackID: String, in askID: String) async {
        wantedReport = feedbackID
        if panel.askID != askID || panel.showsHistory { await panel.pick(askID) }
    }

    // MARK: asking

    var images: [PendingAttachment] { staged[panel.draftKey] ?? [] }
    var canSend: Bool { panel.canSend && !images.contains(where: \.isUploading) }

    func send(from page: HelpAskPage?) async {
        guard canSend else { return }
        let key = panel.draftKey
        let sent = images
        guard await panel.send(page: page, attachmentIds: sent.compactMap(\.remoteID)) else { return }
        staged[key]?.removeAll { image in sent.contains { $0.id == image.id } }
    }

    /// Stage an image that was picked, pasted or dropped: its chip shows at once and the bytes go up behind it. One of
    /// the four image types goes as it is, any other image is re-encoded, and what is no image is refused in words.
    func stage(_ data: Data, type: UTType?, filename: String) {
        let mime = type?.preferredMIMEType ?? "application/octet-stream"
        let stem = (filename as NSString).deletingPathExtension
        if !Attachments.isInlineImage(mimeType: mime), let image = orbitPhotoUpload(data, name: stem.isEmpty ? "image" : stem) {
            attach(filename: image.filename, mimeType: image.mimeType, data: image.data)
        } else {
            attach(filename: filename, mimeType: mime, data: data)
        }
    }

    private func attach(filename: String, mimeType: String, data: Data) {
        let key = panel.draftKey
        guard images.count < HelpAskLogic.maxImages else {
            onProblem?(l10nProvider().t(OrbitL10n.Common.helpAskTooManyImages, ["count": .text(String(HelpAskLogic.maxImages))]))
            return
        }
        if let reason = GuestComposer.rejectReason(mimeType: mimeType, byteCount: data.count) {
            onProblem?(reason)
            return
        }
        let id = UUID().uuidString
        staged[key, default: []].append(PendingAttachment(id: id, remoteID: nil, filename: filename, mimeType: mimeType,
                                                          byteCount: data.count, previewImageData: composerThumbnail(from: data)))
        Task {
            do {
                let remote = try await api.uploadHelpAskImage(filename: filename, mimeType: mimeType, data: data)
                attachments.seed(remote, data: data)
                // Taken out while it went up: nothing to keep.
                guard let i = staged[key]?.firstIndex(where: { $0.id == id }) else { return }
                staged[key]?[i].remoteID = remote
            } catch {
                staged[key]?.removeAll { $0.id == id }
                onProblem?(l10nProvider().t(OrbitL10n.Sessions.composerUploadFailed,
                                             ["name": .text(filename), "reason": .text(APIClient.failureReason(error))]))
            }
        }
    }

    func removeImage(_ image: PendingAttachment) {
        staged[panel.draftKey]?.removeAll { $0.id == image.id }
    }

    // MARK: cards

    /// The person pressed Apply (or Re-send): the one way a proposed change is carried out.
    func approve(_ action: GuideActionCard) async {
        if await panel.approve(action), action.setting != nil { await onSettingApproved?() }
    }

    func undo(_ action: GuideActionCard) async {
        guard let setting = action.setting, !undone.contains(action.id) else { return }
        do {
            try await undoSetting?([setting.key: setting.from])
            undone.insert(action.id)
        } catch {
            onProblem?(l10nProvider().t(OrbitL10n.Sessions.approvalSettingsSaveFailed))
        }
    }

    func edits(of card: GuideFeedbackCard) -> ReportEdits { reports[card.id] ?? ReportEdits(card) }

    func sendReport(_ card: GuideFeedbackCard, page: String?) async {
        let edits = edits(of: card)
        let body = GuideFeedbackSendBody(feedback: edits.kind, title: edits.title, report: edits.report,
                                         includePage: edits.includePage && page != nil,
                                         attachmentIds: card.attachmentIds.filter { !edits.leftOut.contains($0) })
        if await panel.sendFeedback(card, body) {
            reports[card.id] = nil
        } else if let problem = takeProblem() {
            reports[card.id] = edits
            reports[card.id]?.problem = problem
        }
    }

    /// Send what the person wrote on a report; what they wrote stays until the server has it.
    @discardableResult
    func reply(to card: GuideFeedbackCard) async -> Bool {
        let text = replies[card.id]?.text ?? ""
        replies[card.id]?.problem = nil
        if await panel.reply(text, to: card) {
            replies[card.id] = nil
            return true
        }
        if let problem = takeProblem() { replies[card.id, default: Reply()].problem = problem }
        return false
    }

    func edits(of card: GuideReplyCard) -> ReplyEdits { replyDrafts[card.id] ?? ReplyEdits(note: card.note) }

    /// The person pressed Confirm and send on a drafted reply: the one way it is sent.
    func sendReply(_ card: GuideReplyCard, to report: GuideReplyReport) async {
        let edits = edits(of: card)
        if await panel.sendReply(card, note: edits.note, to: report) {
            replyDrafts[card.id] = nil
        } else if let problem = takeProblem() {
            replyDrafts[card.id] = edits
            replyDrafts[card.id]?.problem = problem
        }
    }

    /// Whether the card that was pressed says itself why it did not go through.
    static func saidOnCard(_ problem: HelpAskProblem) -> Bool {
        [OrbitL10n.Common.feedbackSendError, OrbitL10n.Common.feedbackReplyError].contains(problem.fallback)
    }

    private func takeProblem() -> String? {
        guard let problem = panel.pressProblem, Self.saidOnCard(problem) else { return nil }
        panel.pressProblem = nil
        return problem.text(l10nProvider())
    }
}

extension AppModel {
    /// Whether to show the assistant's entrance: only once the server has said it has one.
    var assistantAvailable: Bool { HelpAskLogic.available((try? drive?.capabilityRead?.get()) ?? nil) }

    /// Keeps the entrance's dot current while the entrance is on screen.
    func followAssistantUpdates() async {
        await assistant?.panel.loadUnread()
        await ViewPoll.run(self, every: 300) { await self.assistant?.panel.loadUnread() }
    }

    /// The page a question is asked from: its web address, what it is called here, and the errors it shows.
    var assistantPage: HelpAskPage {
        func path(_ base: String, _ id: String?) -> String { id.map { "\(base)/\(PublicID.toPublic($0))" } ?? base }
        let route: String
        switch selectedSection {
        case .projects:  route = path("/projects", selectedProjectID)
        case .tasks:     route = path("/tasks", selectedTaskID)
        case .agents:
            if let session = selectedAgentSessionID { route = path("/sessions", session) }
            else { route = selectedAgentID.map { path("/workspaces", $0) } ?? "/" }
        case .runners:   route = path("/settings/machines", selectedRunnerID)
        case .settings:  route = "/settings"
        case .skills:    route = "/skills"
        case .wiki:      route = "/wiki"
        case .scheduled: route = "/scheduled"
        case .drive:     route = "/drive"
        }
        return HelpAskPage(route: route, label: selectedSection.title(l10n: l10n),
                           errors: assistantOfflineMachine == nil ? [] : ["runner.offline"])
    }

    /// The machine the page on screen shows as offline: its workspace's, or the machine's own page.
    private var assistantOfflineMachine: Runner? {
        let id: String?
        switch selectedSection {
        case .agents:  id = selectedAgentID.flatMap { agents?.agent($0) }?.recommendedRunnerID
        case .runners: id = selectedRunnerID
        default:       id = nil
        }
        guard let id, agents?.runnerIsOffline(id) == true else { return nil }
        return agents?.runnerRows.first { PublicID.storageKey($0.id) == PublicID.storageKey(id) }
    }

    /// Three questions to start a conversation from.
    var assistantSuggestions: [String] {
        let page = assistantPage
        let articles = assistant?.articles ?? []
        return HelpAskLogic.suggestedQuestions(
            errors: page.errors, articles: articles,
            pageArticles: HelpAskLogic.articles(about: page.route, in: articles),
            offlineMachine: assistantOfflineMachine.map { RunnerPageFormat.displayName($0) }, l10n: l10n)
    }

    /// Where an answer's in-app link goes for this account, or nil when it has nothing to open.
    func assistantLink(_ button: AskLinkButton) -> URL? {
        let machines = (agents?.runnerRows ?? []).map {
            HelpLinkAccount.Machine(id: $0.id, offline: agents?.runnerIsOffline($0.id) ?? false)
        }
        let account = HelpLinkAccount(admin: user?.role == "ADMIN", machines: machines, workspaceIDs: orderedAgents.map(\.id))
        return HelpAskLogic.resolve(button.href, account: account).flatMap { HelpAskLogic.webURL($0, server: baseURL) }
    }

    /// Open a page an answer names: here when this app has it, else on the web.
    func openAssistantLink(_ url: URL) {
        if !openOrbitLink(url) { openExternal(url) }
    }

    // MARK: the page's own chat, which the Mac's assistant can cover

    /// Whether a page's chat is the panel on screen.
    func pageChatShowing(_ chat: WikiChatModel) -> Bool {
        #if os(macOS)
        return chat.presented && !macAssistantOpen
        #else
        return chat.presented
        #endif
    }

    /// The page's Chat button: closes the chat on screen, else shows it, from under the assistant too.
    func pressPageChatButton(_ chat: WikiChatModel, scope: String) {
        if pageChatShowing(chat) { return chat.closeByOwner() }
        #if os(macOS)
        closeMacAssistant()
        #endif
        if !chat.presented { chat.openFromButton(spaceID: scope) }
    }

    #if os(macOS)
    // MARK: the Mac's right-hand side

    /// Whether the assistant holds the window's right-hand side. It covers whatever panel is there and leaves that
    /// panel's own state alone, so closing the assistant brings it back; a person's press for another panel closes the
    /// assistant (`closeMacAssistant`). One that only comes along with a page stays underneath. Web: `lib/rightSlot.ts`.
    var macAssistantOpen: Bool { assistantAvailable && assistant?.panel.isOpen == true }

    /// The ✦ beside the avatar.
    func toggleMacAssistant() {
        guard assistantAvailable, let assistant else { return }
        if assistant.panel.isOpen { return assistant.panel.close() }
        assistant.wantsFocus = true
        assistant.panel.setOpen()
        Task { await assistant.panel.catchUp() }
    }

    func closeMacAssistant() {
        if let panel = assistant?.panel, panel.isOpen { panel.close() }
    }

    /// Esc: the past conversations' card first, then the panel.
    func escapeMacAssistant() {
        guard let panel = assistant?.panel, panel.showsHistory else { return closeMacAssistant() }
        Task { await panel.showHistory(false) }
    }
    #else
    // MARK: the phone's and the iPad's sheet

    /// The ✦ in the drawer. The panel opens where it was left, what was typed in it included.
    func openAssistant() {
        guard assistantAvailable, let assistant else { return }
        assistant.panel.setOpen()
        Task { await assistant.panel.catchUp() }
    }

    func closeAssistant() {
        if let panel = assistant?.panel, panel.isOpen { panel.close() }
    }
    #endif
}

extension HelpAskPanelModel {
    /// The entrance's name, with how many reports have something new.
    func entranceLabel(_ l10n: OrbitL10n) -> String {
        let count = HelpAskLogic.unreadCount(unread)
        return count == 0 ? l10n.t(OrbitL10n.Common.guideTitle)
            : l10n.t(OrbitL10n.Common.guideTitleUnread, ["count": .number(count)])
    }

    /// The history button's, in the panel's head.
    func historyLabel(_ l10n: OrbitL10n) -> String {
        let count = HelpAskLogic.unreadCount(unread)
        return count == 0 ? l10n.t(OrbitL10n.Common.guideHistory)
            : l10n.t(OrbitL10n.Common.guideHistoryUnread, ["count": .number(count)])
    }
}
