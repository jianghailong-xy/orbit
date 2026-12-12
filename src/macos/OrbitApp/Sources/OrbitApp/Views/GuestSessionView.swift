import SwiftUI
import UniformTypeIdentifiers
import OrbitKit
#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
import PhotosUI
#endif

/// One shared session as its guest reads it (docs/session-guests-design.md §4): the guest door's
/// head and transcript, followed the way the public page follows a conversation (`GuestFollow`), and
/// the guest's messages: text, images, or both. Web parity: `GuestConversation` in GuestSessionPage.tsx.
@MainActor
@Observable
final class GuestConversationModel: SessionFindHost {
    enum Phase: Equatable {
        case loading
        case ready
        /// The door's one 404: removed, left, Trash or deleted all read the same.
        case notShared
    }

    let sessionID: String
    @ObservationIgnored private let api: APIClient
    /// The guest door's stream: how the view follows the conversation while it can be open.
    @ObservationIgnored private let stream: GuestStreaming
    @ObservationIgnored private let myName: () -> String?
    /// This account's id: what this device sent is kept under it, per session, for ↑ recall.
    @ObservationIgnored private let myID: () -> String?
    /// The view's guest-door image store: a finished upload seeds it, so the sent bubble needs no fetch.
    @ObservationIgnored let attachments: AttachmentImageStore

    private(set) var phase: Phase = .loading
    private(set) var title = ""
    private(set) var owner = ""
    private(set) var state = GuestSessionState(runState: nil, runStatus: nil, sessionState: nil,
                                               lifecycleState: nil, waitingOnOwner: false)
    private(set) var reducer = TranscriptReducer()
    /// Bumped when the newest end of the transcript grew, so the list follows it down.
    private(set) var tailRevision = 0
    var draft = ""
    private(set) var sending = false
    /// The images staged for the next message, each uploading through the guest door the moment
    /// it is picked (the owner's composer chips, `PendingAttachment`).
    private(set) var images: [PendingAttachment] = []
    @ObservationIgnored private var uploads: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var stagedUploadingImages: [String: PlatformImage] = [:]
    private(set) var sendError: String?
    private(set) var loadingOlder = false

    /// Stream or poll, and the newest seq held: what the next connection or poll asks after.
    @ObservationIgnored private var streamFollow = GuestStreamFollow()
    /// Whether the app is in the foreground (the scene's phase): in the background the stream is closed.
    @ObservationIgnored private var foreground = true
    /// A message was just sent; until its run is seen the conversation is asked as if it worked.
    @ObservationIgnored private var expecting = false
    /// Set by a send: the follow loop asks at once instead of finishing its wait.
    @ObservationIgnored private var kicked = false
    /// What this view sent, drawn below the transcript until the runner's echo of each turn is read.
    private(set) var sent = GuestSentTurns()
    /// The guest's own messages the door lists as not delivered yet (`GET :id/turns`): the held ones
    /// are drawn in the conversation with their translation state, and refreshed by the stream's
    /// `guest_turns_changed`.
    private(set) var ownTurns: [GuestQueuedTurn] = []
    /// A Retry or Send as written on a held message, so a second tap does not ask twice.
    private(set) var turnActionInFlight: Set<String> = []

    // The composer's guest role (project 3504qZwKVUy7ccEQYo3HR, D1–D5; web `SessionComposer role="guest"`).

    /// The session's permission mode for the read-only limits line (D3): a head that does not say keeps the last known.
    private(set) var permissionMode: String?
    /// The guest's ✦ Optimize: the owner composer's own state, run through the guest door.
    var promptOptimizer = PromptOptimizerState()
    @ObservationIgnored private var optimizeTask: Task<Void, Never>?
    /// The message quoted above the box (Reply on a transcript row); sent as a blockquote ahead of the reply.
    private(set) var replyQuote: String?
    /// Bumped by Reply and by Edit, then use, so the field takes focus.
    private(set) var focusRequests = 0
    /// ↑/↓ through the guest's own earlier messages.
    @ObservationIgnored private var recall = GuestComposerRecall()
    /// A Steer on one of the guest's own queued messages, so a second tap does not ask twice.
    private(set) var steeringTurns: Set<String> = []

    init(sessionID: String, api: APIClient, stream: GuestStreaming, attachments: AttachmentImageStore,
         myName: @escaping () -> String?, myID: @escaping () -> String? = { nil }) {
        self.sessionID = sessionID
        self.api = api
        self.stream = stream
        self.attachments = attachments
        self.myName = myName
        self.myID = myID
    }

    /// "<Owner>'s agent · <mode> · <Owner> approves risky steps" — the only word about the owner's limits.
    var limitsLine: String { GuestComposerRole.limitsLine(owner: owner, permissionMode: permissionMode) }

    /// A turn is running: Send goes into it, and Queue (held / right-click) waits for the next one.
    var sendsIntoRunningTurn: Bool { GuestComposerRole.sendsIntoRunningTurn(state) }

    /// Words, or at least one image on its own; never while a message is going.
    var canSend: Bool { !sending && GuestComposer.canSend(text: draft, imageCount: images.count) }

    var items: [TranscriptItem] {
        let held = GuestHeldTurns.held(ownTurns)
        let heldIDs = Set(held.map(\.turnId))
        // A message the listing now holds is drawn from the listing, with its translation state,
        // rather than from the send's own drawing (which carries no state until the echo comes).
        let drawn = sent.events.filter { event in
            event.turnId.map { !heldIDs.contains($0) } ?? true
        }
        let extra = held.map(GuestHeldTurns.event) + drawn
        guard !extra.isEmpty else { return reducer.state.items }
        // Folded by a copy of the reducer, so a drawn message reads as the echo will, and the real window is never touched.
        var copy = reducer
        copy.appendNewer(EventPage(events: extra, hasMore: false))
        var items = copy.state.items
        guard !heldIDs.isEmpty else { return items }
        // A held message is not delivered yet, so its bubble is pending exactly as the owner's held
        // one is: the time stays out of its foot row, which carries the chip or the failure line.
        for i in items.indices {
            guard case .user(var bubble) = items[i], let id = bubble.turnId, heldIDs.contains(id) else { continue }
            bubble.pending = true
            items[i] = .user(bubble)
        }
        return items
    }
    var hasMoreOlder: Bool { reducer.state.hasMoreOlder }

    /// The first read: the head, the newest page, and the guest's own held messages.
    func load() async {
        do {
            let session = try await api.guestSession(sessionID, limit: GuestFollow.tailPage)
            owner = session.ownerName
            seed(session)
            phase = .ready
            await readOwnTurns()
        } catch {
            phase = .notShared
        }
    }

    /// The window from a tail read: the first one, or again when the stream says it is too far behind.
    private func seed(_ session: GuestSession) {
        title = session.title
        adopt(session.state)
        var fresh = TranscriptReducer()
        fresh.applyTailPage(EventPage(events: own(session.events), hasMore: session.hasMore))
        reducer = fresh
        sent.read(session.events)
        streamFollow.reseeded(after: session.events.last?.seq ?? 0)
        tailRevision &+= 1
    }

    /// How the session stands now; a head without the permission mode keeps the one last read.
    private func adopt(_ head: GuestSessionState) {
        state = head
        permissionMode = GuestComposerRole.permissionMode(after: head, known: permissionMode)
    }

    /// The app came to the foreground or left it (the scene's phase): in the background the stream is
    /// closed, and back in the foreground it is opened again from the newest seq held.
    func setForeground(_ isForeground: Bool) {
        guard isForeground != foreground else { return }
        foreground = isForeground
        if isForeground { streamFollow.foreground() }
    }

    /// Whether the app can be seen: in the foreground, and on macOS not hidden or minimized.
    private var visible: Bool { foreground && VisibilityGate.app.isVisible }

    /// Follow the conversation for as long as the view is up: over the guest stream as it is written,
    /// or — when the stream cannot open — by polling, every few seconds while it works, every half
    /// minute while it waits, and not at all once it is over, until a send asks again.
    func follow() async {
        while !Task.isCancelled, phase == .ready {
            await untilVisible()
            guard !Task.isCancelled, phase == .ready else { return }
            switch streamFollow.mode {
            case .stream:
                let end = await streamOnce()
                guard !Task.isCancelled, phase == .ready else { return }
                if end == .resync { await reseed() }
                switch streamFollow.next(after: end) {
                case .stop: return
                case .reconnect(let ms): await pause(TimeInterval(ReconnectPolicy.jittered(ms, unit: .random(in: 0..<1))) / 1000)
                case .poll:
                    // Fallen back: catch up at once, then the polling cadence.
                    await readNewer()
                case .waitForeground: break
                }
            case .polling:
                await pause(sent.delay(GuestFollow.delay(state, moved: false, expecting: expecting)))
                guard !Task.isCancelled, phase == .ready else { return }
                await readNewer()
                _ = streamFollow.retryStream()
            }
        }
    }

    /// One connection of the guest stream, read until it ends, the view goes, or the app leaves the foreground.
    private func streamOnce() async -> GuestStreamFollow.End {
        await withTaskGroup(of: GuestStreamFollow.End.self) { group in
            group.addTask { @MainActor [self] in
                do {
                    for try await frame in stream.guestFrames(sessionID: sessionID, sinceSeq: streamFollow.cursor) {
                        switch streamFollow.read(frame) {
                        case .apply(let event): draw(event)
                        case .head(let head):
                            if let newTitle = head.title, !newTitle.isEmpty { title = newTitle }
                            adopt(head.state)
                            if head.state.live { expecting = false }
                        case .gone:
                            phase = .notShared
                            return .cancelled
                        case .turnsChanged:
                            await readOwnTurns()
                        case .reseed: return .resync
                        case .skip: break
                        }
                    }
                    return .ended
                } catch {
                    return GuestStreamFollow.end(of: error)
                }
            }
            // Closed in the background: wins the race, so the read above is cancelled.
            group.addTask { @MainActor [self] in
                while !Task.isCancelled {
                    if !visible { return .background }
                    try? await Task.sleep(nanoseconds: 250_000_000)
                }
                return .cancelled
            }
            let first = await group.next() ?? .cancelled
            group.cancelAll()
            return Task.isCancelled ? .cancelled : first
        }
    }

    /// One stream event drawn as the owner's console draws it: a delta grows the reply being written, a
    /// stored event folds in and replaces a drawn message it echoes.
    private func draw(_ event: RunEvent) {
        sent.read([event])
        for shown in own([event]) { reducer.apply(shown) }
        tailRevision &+= 1
    }

    /// The stream said this window is too far behind to replay: read the tail page again.
    private func reseed() async {
        do {
            seed(try await api.guestSession(sessionID, limit: GuestFollow.tailPage))
        } catch APIError.http(let status, _) where status == 404 {
            phase = .notShared
        } catch {
            // Transient: the reconnect asks from the cursor held.
        }
    }

    /// Returns once the app can be seen, or the view goes.
    private func untilVisible() async {
        while !Task.isCancelled, !visible {
            await VisibilityGate.app.waitUntilVisible()
            if !foreground { try? await Task.sleep(nanoseconds: 250_000_000) }
        }
    }

    /// Wait `seconds` (nil: until a send), cut short by a send; never while the app cannot be seen.
    private func pause(_ seconds: TimeInterval?) async {
        let deadline = seconds.map { Date().addingTimeInterval($0) }
        while !Task.isCancelled, !kicked, deadline.map({ Date() < $0 }) ?? true {
            try? await Task.sleep(nanoseconds: 500_000_000)
        }
        kicked = false
        await untilVisible()
    }

    /// Ask what the conversation added since the newest event held, until it is caught up.
    private func readNewer() async {
        do {
            var more = true
            while more {
                let after = streamFollow.cursor
                let now = try await api.guestEventsAfter(sessionID, after: after, limit: GuestFollow.pageSize)
                let added = now.events.filter { $0.seq > after }
                sent.read(added)
                if !added.isEmpty {
                    reducer.appendNewer(EventPage(events: own(added), hasMore: false))
                    streamFollow.held(added.last?.seq ?? after)
                    tailRevision &+= 1
                }
                if let newTitle = now.title, !newTitle.isEmpty { title = newTitle }
                adopt(now.state)
                if now.state.live { expecting = false }
                more = now.after != nil && !added.isEmpty
            }
        } catch APIError.http(let status, _) where status == 404 {
            phase = .notShared
        } catch {
            // Transient: the next turn of the loop asks again.
        }
        // Polling is also how a guest without the stream hears that a held message moved: the same
        // cadence reads the caller's own not-delivered messages.
        await readOwnTurns()
    }

    /// The page just older than the oldest event held.
    func loadOlder() async {
        guard !loadingOlder, reducer.state.hasMoreOlder, let oldest = reducer.state.oldestSeq else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        do {
            let page = try await api.guestEventsBefore(sessionID, before: oldest, limit: GuestFollow.pageSize)
            reducer.prependOlder(EventPage(events: own(page.events), hasMore: page.hasMore))
        } catch APIError.http(let status, _) where status == 404 {
            phase = .notShared
        } catch {}
    }

    /// Send the draft and the staged images: a turn of the owner's session, which restarts it when it
    /// has ended. An image still uploading is waited for, so a message sent in that window keeps it.
    /// While a turn runs it goes into that turn; `nextTurn` (Queue) waits for the next one instead. A
    /// quoted message goes ahead as a blockquote, and an unedited ✦ result carries its translation (D2).
    func send(nextTurn: Bool = false) async {
        guard canSend else { return }
        sending = true
        sendError = nil
        defer { sending = false }
        // Drawn the moment it is sent: the composer empties and the words sit in the conversation while the send is on its way.
        let typed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let quote = replyQuote
        let content = quote.map { GuestComposerRole.quoted($0, body: typed) } ?? typed
        let skipTranslation = promptOptimizer.skipTranslation(sending: typed)
        let optimizedTranslation = promptOptimizer.optimizedTranslation(sending: typed).map { translation in
            quote.map { GuestComposerRole.quoted($0, body: translation) } ?? translation
        }
        let key = content.isEmpty ? nil : sent.draw(content)
        GuestComposerRole.pushHistory(.standard, userID: myID(), sessionID: sessionID, entry: typed)
        recall.reset()
        draft = ""
        replyQuote = nil
        tailRevision &+= 1
        do {
            while let upload = images.compactMap({ uploads[$0.id] }).first {
                await upload.value
            }
            let staged = images
            let attachmentIds = staged.compactMap(\.remoteID)
            guard phase == .ready, GuestComposer.canSend(text: content, imageCount: attachmentIds.count) else {
                if let key { sent.refused(key) }
                putBack(typed, quote: quote)
                return
            }
            let accepted = try await api.sendGuestTurn(sessionID, clientTurnId: PublicID.newToken(), content: content,
                                                       attachmentIds: attachmentIds, nextTurn: nextTurn,
                                                       skipTranslation: skipTranslation,
                                                       optimizedTranslation: optimizedTranslation)
            if let key { sent.accepted(key, turnId: accepted.turnId, placement: accepted.placement) }
            promptOptimizer.sent()
            images.removeAll { chip in staged.contains { $0.id == chip.id } }
            expecting = true
            kicked = true
            // The door's own answer does not say how the translation is going: the list does, and a
            // held message must wear its chip from the moment it is known.
            await readOwnTurns()
        } catch {
            // Not sent: the drawing goes, and the words go back to the composer unless something new was typed meanwhile.
            if let key { sent.refused(key) }
            putBack(typed, quote: quote)
            switch error {
            case APIError.http(let status, _) where status == 404:
                phase = .notShared
            case APIError.http(_, let body):
                sendError = Self.message(body) ?? "Couldn\u{2019}t send your message."
            default:
                sendError = "Couldn\u{2019}t send your message."
            }
        }
    }

    /// A send that did not go: its words and its quote go back, unless something new was typed meanwhile.
    private func putBack(_ typed: String, quote: String?) {
        if draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { draft = typed }
        if replyQuote == nil { replyQuote = quote }
    }

    /// Steer: one of the guest's own queued messages goes into the turn running now (web `steerQueued`).
    /// With no turn left to join it stays queued, and the line under the box says why.
    func steerQueued(_ turnId: String) async {
        guard !steeringTurns.contains(turnId) else { return }
        steeringTurns.insert(turnId)
        defer { steeringTurns.remove(turnId) }
        sendError = nil
        do {
            let answer = try await api.steerGuestTurn(sessionID, turnId: turnId)
            sent.steered(turnId: turnId, placement: answer.placement)
            tailRevision &+= 1
            expecting = true
            kicked = true
            await readOwnTurns()
        } catch APIError.http(let status, _) where status == 404 {
            phase = .notShared
        } catch {
            sendError = GuestComposerRole.steerRefusal(error)
        }
    }

    // MARK: reply-to

    /// Reply on a transcript row: the message is quoted above the box, and the box takes focus.
    func reply(to quote: String) {
        replyQuote = quote
        focusRequests &+= 1
    }

    func cancelReply() { replyQuote = nil }

    // MARK: ↑ recall

    /// The guest's own earlier messages, oldest first: those in the conversation, then what this device sent.
    private var recallHistory: [String] {
        GuestComposerRole.recallHistory(
            items: reducer.state.items,
            sentHere: GuestComposerRole.loadHistory(.standard, userID: myID(), sessionID: sessionID))
    }

    /// ↑ in a one-line box: the previous own message; false leaves the key to the field.
    func recallOlder() -> Bool {
        guard !draft.contains("\n"), let text = recall.up(recallHistory, current: draft) else { return false }
        draft = text
        return true
    }

    /// ↓ while recalling: the next newer own message, or the draft that was being written.
    func recallNewer() -> Bool {
        guard let text = recall.down(recallHistory) else { return false }
        draft = text
        return true
    }

    /// The box changed: typing leaves recall.
    func draftChanged(_ text: String) { recall.typed(text) }

    // MARK: ✦ Optimize through the guest door

    /// ✦ pressed: the draft goes to `POST /guest-sessions/:id/prompt-optimizations`, which reads only
    /// the shared turns. Pressed while busy, it cancels. A 404 closes the card and the page says the
    /// conversation is no longer shared; a 429 shows the daily-limit line (web PromptOptimizer.tsx).
    func optimizePrompt() {
        if promptOptimizer.isOptimizing { cancelOptimizePrompt(); return }
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        promptOptimizer.start(draft: draft)
        let api = self.api
        let sessionID = self.sessionID
        let request = String(trimmed.prefix(ComposerLogic.maxPromptChars))
        optimizeTask?.cancel()
        optimizeTask = Task { [weak self] in
            do {
                let result = try await api.optimizeGuestPrompt(sessionID, draft: request)
                guard !Task.isCancelled, let self else { return }
                self.promptOptimizer.succeeded(result)
            } catch {
                guard !Task.isCancelled, let self else { return }
                switch GuestComposerRole.optimizeFailure(error) {
                case .gone:
                    self.promptOptimizer.cancel()
                    self.phase = .notShared
                case .limited(let message):
                    self.promptOptimizer.limitedNow(message: message)
                case .failed:
                    self.promptOptimizer.failedNow()
                }
            }
        }
    }

    func cancelOptimizePrompt() {
        optimizeTask?.cancel()
        optimizeTask = nil
        promptOptimizer.cancel()
    }

    func retryOptimizePrompt() {
        promptOptimizer.dismiss()
        optimizePrompt()
    }

    func dismissOptimization() { promptOptimizer.dismiss(current: draft) }

    /// Use, or Edit, then use: the suggestion replaces the draft (images and the quote stay).
    func useOptimization(edit: Bool) {
        guard let text = promptOptimizer.use(current: draft) else { return }
        draft = text
        if edit { focusRequests &+= 1 }
    }

    func undoOptimization() {
        guard let text = promptOptimizer.undo(current: draft) else { return }
        draft = text
    }

    /// Take back a message still on the queue: it leaves the conversation and its words go back to the
    /// composer, unless something new was typed meanwhile. One the runner took first stays, with the
    /// server's word why under the box (web `cancelQueued`).
    func cancelQueued(_ turnId: String) async {
        sendError = nil
        do {
            try await api.cancelGuestTurn(sessionID, turnId: turnId)
            let held = ownTurns.first { $0.turnId == turnId }
            ownTurns.removeAll { $0.turnId == turnId }
            let words = sent.cancelled(turnId: turnId) ?? held.map(GuestHeldTurns.cancelWords)
            if let words, draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { draft = words }
            tailRevision &+= 1
        } catch APIError.http(let status, _) where status == 404 {
            phase = .notShared
        } catch APIError.http(_, let body) {
            sendError = Self.message(body) ?? GuestQueuedCopy.couldNotCancel
        } catch {
            sendError = GuestQueuedCopy.couldNotCancel
        }
    }

    /// Retry a held message whose translation failed (FAILED → TRANSLATING), through the guest door.
    func retryHeldTurn(_ turnId: String) async {
        await actOnHeldTurn(turnId, verbs: "Retry") {
            try await api.retryGuestTurnTranslation(sessionID, turnId: turnId)
        }
    }

    /// Send a held message as the guest wrote it, untranslated, through the guest door.
    func sendHeldTurnAsWritten(_ turnId: String) async {
        await actOnHeldTurn(turnId, verbs: "Send as written") {
            try await api.sendGuestTurnAsWritten(sessionID, turnId: turnId)
        }
    }

    /// One press on a held message: once at a time, the door's answer read back into the list so the
    /// bubble's state is the server's, and a refusal said under the composer.
    private func actOnHeldTurn(_ turnId: String, verbs: String,
                               _ action: () async throws -> TranslationActionResponse) async {
        guard !turnActionInFlight.contains(turnId) else { return }
        turnActionInFlight.insert(turnId)
        defer { turnActionInFlight.remove(turnId) }
        sendError = nil
        do {
            let answer = try await action()
            if let i = ownTurns.firstIndex(where: { $0.turnId == turnId }) {
                ownTurns[i] = GuestQueuedTurn(turnId: answer.turnId, kind: ownTurns[i].kind,
                                              content: ownTurns[i].content,
                                              attachments: ownTurns[i].attachments,
                                              translation: answer.translation,
                                              createdAt: ownTurns[i].createdAt)
                tailRevision &+= 1
            }
            await readOwnTurns()
        } catch APIError.http(let status, _) where status == 404 {
            phase = .notShared
        } catch {
            sendError = "\(verbs) failed \u{2014} \(APIClient.failureReason(error))."
        }
    }

    /// The caller's own messages not delivered yet: a held one is drawn with its state, and the list
    /// is what `guest_turns_changed`, a send and either translation press read again.
    private func readOwnTurns() async {
        do {
            let turns = try await api.guestTurns(sessionID)
            guard turns != ownTurns else { return }
            ownTurns = turns
            tailRevision &+= 1
        } catch APIError.http(let status, _) where status == 404 {
            phase = .notShared
        } catch {
            // Transient: the stream's next nudge, or the next poll, asks again.
        }
    }

    /// Stage one image: the chip (with its thumbnail) shows at once and the bytes go up through the
    /// guest door in the background; a refusal or a failed upload drops the chip and says why.
    func attachImage(filename: String, mimeType: String, data: Data) {
        if let reason = GuestComposer.rejectReason(mimeType: mimeType, byteCount: data.count) {
            sendError = reason
            return
        }
        sendError = nil
        let uid = UUID().uuidString
        if let fullImage = PlatformImage(data: data) {
            stagedUploadingImages[uid] = fullImage
        }
        images.append(PendingAttachment(id: uid, remoteID: nil, filename: filename, mimeType: mimeType,
                                        byteCount: data.count, previewImageData: composerThumbnail(from: data)))
        uploads[uid] = Task {
            defer {
                uploads[uid] = nil
                stagedUploadingImages[uid] = nil
            }
            do {
                let id = try await api.uploadGuestAttachment(sessionID, filename: filename,
                                                             mimeType: mimeType, data: data)
                // Removed while it went up: nothing to reconcile.
                guard let index = images.firstIndex(where: { $0.id == uid }) else { return }
                attachments.seed(id, data: data)
                images[index].remoteID = id
            } catch APIError.http(let status, _) where status == 404 {
                images.removeAll { $0.id == uid }
                phase = .notShared
            } catch APIError.http(_, let body) {
                images.removeAll { $0.id == uid }
                sendError = Self.message(body) ?? "Upload failed \u{2014} \(filename)"
            } catch {
                images.removeAll { $0.id == uid }
                sendError = "Upload failed \u{2014} \(filename)"
            }
        }
    }

    /// Stage bytes that were pasted, dropped or picked: one of the four image types as it is, any
    /// other image (HEIC, TIFF…) re-encoded by `orbitPhotoUpload`, and anything else on to be refused.
    func stage(_ data: Data, type: UTType?, filename: String) {
        let mime = type?.preferredMIMEType ?? "application/octet-stream"
        let stem = (filename as NSString).deletingPathExtension
        if !Attachments.isInlineImage(mimeType: mime),
           let image = orbitPhotoUpload(data, name: stem.isEmpty ? "image" : stem) {
            attachImage(filename: image.filename, mimeType: image.mimeType, data: image.data)
        } else {
            attachImage(filename: filename, mimeType: mime, data: data)
        }
    }

    func removeImage(_ image: PendingAttachment) {
        images.removeAll { $0.id == image.id }
        stagedUploadingImages[image.id] = nil
    }

    func stagedPreviewImage(for att: PendingAttachment) -> PlatformImage? {
        if let id = att.remoteID, let cached = attachments.image(for: id) {
            return cached
        }
        return stagedUploadingImages[att.id]
    }

    // MARK: Find in session (SessionFindHost)

    /// The row the find bar last jumped to, with a tick so a second jump to the same row scrolls again.
    private(set) var findScroll: ConsoleModel.ScrollRequest?

    /// Find through the guest door (`GET /guest-sessions/:id/events/search`): only what the guest's pages show.
    func searchEvents(query: String) async throws -> EventSearchResponse {
        try await api.searchGuestSessionEvents(sessionID: sessionID, q: query, limit: SessionFindLogic.searchLimit)
    }

    /// Page back through the guest door (`loadOlder`) until `seq` is loaded, then scroll to the row that
    /// shows it. Returns that row's id, which the find bar paints as the current match.
    func jumpToSeq(_ seq: Int) async -> String? {
        for _ in 0..<SessionFindLogic.maxLoadPages {
            // A tap on Load earlier messages may already be reading the next page: wait for it.
            while loadingOlder { try? await Task.sleep(for: .milliseconds(50)) }
            let oldest = reducer.state.oldestSeq
            guard SessionFindLogic.needsOlderPage(seq: seq, oldestSeq: oldest,
                                                  hasMoreOlder: reducer.state.hasMoreOlder) else { break }
            await loadOlder()
            if reducer.state.oldestSeq == oldest { break }
        }
        guard let itemID = TranscriptRecordAnchor.itemID(forSeq: seq, in: items) else { return nil }
        let rowID = GuestTranscriptListRow.itemRowID(itemID)
        findScroll = ConsoleModel.ScrollRequest(rowID: rowID, tick: (findScroll?.tick ?? 0) + 1)
        return rowID
    }

    var findOldestSeq: Int? { reducer.state.oldestSeq }
    var findUserHitLabel: String { SessionFindCopy.guestMessageHit }

    /// A tool card the door clipped, fetched whole when it is opened.
    func fullPayload(_ seq: Int) async -> JSONValue? {
        try? await api.guestEventFull(sessionID, seq: seq).payload
    }

    private func own(_ events: [RunEvent]) -> [RunEvent] {
        GuestTranscript.ownMessages(events, myName: myName())
    }

    /// The server's own sentence from an error body (`{"message": …}`), when it has one.
    private static func message(_ body: String?) -> String? {
        guard let body, let data = body.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        if let text = object["message"] as? String, !text.isEmpty { return text }
        if let list = object["message"] as? [String], let first = list.first { return first }
        return nil
    }
}

/// The guest view: a session somebody shared with this account, opened from Shared with me or from a
/// session id the owner's read found nothing of yours at (boards docs/mocks/share-links/10-session-guests-3
/// and 11-guest-one-link-2). Its head — title, `Shared by <owner>`, the status and a Guest badge — over
/// the transcript the guest door projects, drawn by the console's own rows, and a composer that takes
/// text and images (PNG, JPEG, WebP or GIF — pasted, dropped or picked): no mode, model or effort, no
/// `!` shell, no other files.
struct GuestSessionView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    let sessionID: String
    @State private var conversation: GuestConversationModel?
    /// The console's rows read attachment images through the store in the environment; a guest's is
    /// this session's own, which reads them through the guest door.
    @State private var attachments: AttachmentImageStore?

    var body: some View {
        Group {
            if let conversation, let attachments {
                GuestConversationPage(conversation: conversation)
                    .environment(attachments)
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: sessionID) {
            guard let api = app.guestDoor, let registry = app.consoleRegistry else { return }
            let store = registry.guestAttachments(sessionID)
            attachments = store
            let account = app
            let tokens = app.tokenStore
            let baseURL = api.baseURL
            let stream = URLSessionEventStream(baseURL: baseURL, token: { await tokens.tokenAsync(for: baseURL) })
            let model = GuestConversationModel(sessionID: sessionID, api: api, stream: stream,
                                               attachments: store,
                                               myName: { [weak account] in account?.user?.name },
                                               myID: { [weak account] in account?.user?.id })
            model.setForeground(scenePhase != .background)
            conversation = model
            await model.load()
            await model.follow()
        }
        // In the background the guest stream is closed; back in the foreground it is opened again.
        .onChange(of: scenePhase) { _, phase in
            conversation?.setForeground(phase != .background)
        }
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }
}

#if os(macOS)
/// Whether the guest's field has focus, read by the long-lived ⌘V monitor (the owner composer's
/// `ComposerPasteState`): a focused field editor takes ⌘V before any SwiftUI paste handler sees it.
private final class GuestPasteFocus {
    var focused = false
}
#endif

private struct GuestConversationPage: View {
    @Environment(AppModel.self) private var app
    @Bindable var conversation: GuestConversationModel
    @FocusState private var composerFocused: Bool
    /// Find in session (board docs/mocks/guest-session-find): the owner's find bar over the guest door.
    @State private var findState = SessionFindState()
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var hSize
    #endif
    private let bottomID = "guest-bottom"
    @Namespace private var composerPreviewNS
    @State private var composerPreviewTarget: ImagePreviewTarget?
    #if os(macOS)
    @State private var pasteMonitor: Any?
    @State private var pasteFocus = GuestPasteFocus()
    #elseif os(iOS)
    @State private var showPhotoPicker = false
    @State private var pickedPhotos: [PhotosPickerItem] = []
    #endif

    var body: some View {
        switch conversation.phase {
        case .loading:
            ProgressView(GuestCopy.loading).frame(maxWidth: .infinity, maxHeight: .infinity)
        case .notShared:
            ContentUnavailableView {
                Label(GuestCopy.notShared, systemImage: "person.2.slash")
            } description: {
                Text(GuestCopy.notSharedDetail)
            }
        case .ready:
            VStack(spacing: 0) {
                head
                Divider()
                transcript
                    .overlay(alignment: .top) {
                        if findState.isOpen {
                            SessionFindOverlay(state: findState, console: conversation, compact: findIsCompact)
                        }
                    }
                // On a phone the find list takes the screen, as on the owner's console.
                if !(findIsCompact && findState.isOpen) {
                    composer
                }
            }
            // An image dropped anywhere on the conversation is staged for the next message.
            .onDrop(of: [.fileURL, .image], isTargeted: nil) { providers in dropImages(providers) }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Button(SessionFindCopy.menuItem, systemImage: "magnifyingglass") { findState.open() }
                    } label: {
                        Label("More", systemImage: "ellipsis")
                    }
                }
            }
            .background {
                // ⌘F opens in-session find on macOS and iPadOS hardware keyboards, as on the owner's console.
                Button("") { findState.open() }
                    .keyboardShortcut("f", modifiers: .command)
                    .opacity(0)
                    .frame(width: 0, height: 0)
                    .accessibilityHidden(true)
            }
            .onChange(of: conversation.sessionID) { _, _ in findState.close() }
            #if os(macOS)
            // The window's title; the phone's bar carries the drawer's button only, the head says it.
            .navigationTitle(SharedWithMe.firstLine(conversation.title))
            #endif
        }
    }

    /// The phone's find: a full-screen list collapsing to the top pill; elsewhere the floating card.
    private var findIsCompact: Bool {
        #if os(iOS)
        hSize == .compact
        #else
        false
        #endif
    }

    // MARK: Head

    /// The title and who shared it, then the status; the marks of a narrow window go under the title.
    private var head: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: 10) {
                headTitle.frame(minWidth: 120, idealWidth: 160, maxWidth: .infinity, alignment: .leading)
                headBadges
            }
            VStack(alignment: .leading, spacing: 6) {
                headTitle
                headBadges
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }

    private var headTitle: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(SharedWithMe.firstLine(conversation.title))
                .font(.headline)
                .lineLimit(1)
            Text(GuestCopy.sharedBy(conversation.owner))
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
    }

    /// The status, then, with the session facts, its marks and Completed for a filed session
    /// (web `SharedSessionStatus`), and the Guest badge.
    private var headBadges: some View {
        HStack(spacing: 6) {
            if let state = SessionDisplay.state(conversation.state.displayFacts) {
                statePill(state)
                SessionMarkPills(marks: SessionDisplay.marks(conversation.state.displayFacts) ?? [])
                if conversation.state.completed {
                    Text("Completed")
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .overlay(Capsule().strokeBorder(Color.secondary.opacity(0.35), lineWidth: 0.5))
                }
            } else {
                statusPill
            }
            Text(GuestCopy.guestBadge)
                .font(.orbitMeta.weight(.semibold))
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(Capsule().fill(Color.accentColor.opacity(0.14)))
                .foregroundStyle(Color.accentColor)
        }
    }

    /// The state icon and word from `phase` (`SessionDisplay`), blue while Running only.
    private func statePill(_ state: SessionDisplayState) -> some View {
        HStack(spacing: 5) {
            StatusGlyphView(glyph: state.glyph)
                .accessibilityHidden(true)
            Text(state.word).font(.orbitLabel)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(Capsule().fill((state == .running ? Color.blue : .gray).opacity(0.12)))
        .accessibilityElement(children: .combine)
        .fixedSize()
    }

    /// The pill an older server's session draws.
    private var statusPill: some View {
        let state = conversation.state
        return HStack(spacing: 5) {
            if state.tone == .running {
                ProgressView().controlSize(.mini)
            } else {
                Circle().fill(toneColor(state.tone)).frame(width: 7, height: 7)
            }
            Text(state.word).font(.orbitLabel)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(Capsule().fill(toneColor(state.tone).opacity(0.12)))
        .accessibilityElement(children: .combine)
    }

    private func toneColor(_ tone: GuestTone) -> Color {
        switch tone {
        case .queued: return .secondary
        case .running: return .blue
        case .awaiting: return .orange
        case .done: return .green
        case .failed: return .red
        case .cancelled: return .gray
        }
    }

    // MARK: Transcript

    /// The control that reads the messages before what is loaded.
    private var loadOlderRow: some View {
        Button {
            Task { await conversation.loadOlder() }
        } label: {
            HStack {
                Spacer()
                if conversation.loadingOlder { ProgressView().controlSize(.small) }
                Text("Load earlier messages").font(.orbitLabel)
                Spacer()
            }
        }
        .buttonStyle(.borderless)
        .listRowSeparator(.hidden)
    }

    private var transcript: some View {
        ScrollViewReader { proxy in
            List {
                ForEach(GuestTranscriptListLogic.rows(conversation.items,
                                                      hasMoreOlder: conversation.hasMoreOlder,
                                                      bottomID: bottomID)) { row in
                    switch row {
                    case .loadOlder:
                        loadOlderRow
                    case .item(let item):
                        transcriptItemRow(item)
                            .environment(\.sessionFindHighlight, findState.activeHighlightQuery.map {
                                SessionFindHighlightContext(query: $0, isCurrentRow: row.id == findState.currentRowID)
                            })
                    case .bottom(let id):
                        Color.clear.frame(height: 1).id(id)
                            .listRowSeparator(.hidden)
                            .listRowBackground(Color.clear)
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            // The owner's own foot reader, wired to the guest door: a held message's "Translating…"
            // chip, or its failure line with Retry · Send as written · Cancel.
            .environment(\.translationActions, translationActions)
            .onChange(of: conversation.tailRevision, initial: true) { _, _ in
                // While Find is open the reader is at a match: what the conversation adds does not pull them away.
                guard !findState.isOpen else { return }
                DispatchQueue.main.async { proxy.scrollTo(bottomID, anchor: .bottom) }
            }
            // A find jump: the guest door has paged back to the hit; bring its row into view.
            .onChange(of: conversation.findScroll) { _, request in
                guard let request else { return }
                DispatchQueue.main.async {
                    withAnimation(.easeInOut(duration: 0.25)) { proxy.scrollTo(request.rowID, anchor: .center) }
                }
            }
        }
    }

    /// What the guest view can do about a message held for its translation. The copy is the owner's
    /// (`SessionTranslation.userFoot`); the doors are the guest door's own.
    private var translationActions: TranslationActions {
        TranslationActions(
            on: true,
            bilingual: false,
            agentLanguage: .agentDefault,
            retryTurn: { turnId in Task { await conversation.retryHeldTurn(turnId) } },
            sendAsWritten: { turnId in Task { await conversation.sendHeldTurnAsWritten(turnId) } },
            cancelTurn: { bubble in
                guard let turnId = bubble.turnId else { return }
                Task { await conversation.cancelQueued(turnId) }
            },
            retryReply: { _ in })
    }

    /// One transcript row. A helper rather than the List's closure: the queued line is drawn only for
    /// a message still waiting, and a branch inside a List's ForEach closure is the shape that aborted
    /// the outline list's row reload (ListRowShapeTests).
    private func transcriptItemRow(_ item: TranscriptItem) -> some View {
        VStack(alignment: replyAlignment(item), spacing: 2) {
            TranscriptItemView(item: item, fullPayload: { seq in await conversation.fullPayload(seq) })
            // The guest role's Reply (web `TranscriptReplyCtx`): a person's message or the agent's
            // finished reply can be quoted into the composer. The owner's transcript has none.
            replyButton(GuestComposerRole.quote(of: item))
            // A held message's own line is its translation state, not the queue's: the board draws
            // "Translating…" (or the failure line) there, never "Queued for next turn" as well.
            if case .user(let bubble) = item, bubble.translation?.held != true,
               let queued = conversation.sent.queued(turnId: bubble.turnId) {
                queuedLine(queued)
            }
        }
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
    }

    private func replyAlignment(_ item: TranscriptItem) -> HorizontalAlignment {
        if case .assistant = item { return .leading }
        return .trailing
    }

    /// "↩ Reply" under a message that can be quoted; nothing under anything else.
    @ViewBuilder
    private func replyButton(_ quote: String?) -> some View {
        if let quote {
            Button {
                conversation.reply(to: quote)
            } label: {
                Label(GuestComposerRole.reply, systemImage: "arrowshape.turn.up.left")
                    .labelStyle(.titleAndIcon)
            }
            .buttonStyle(.borderless)
            .font(.caption)
            .foregroundStyle(.secondary)
            .help(GuestComposerRole.reply)
            .accessibilityLabel(GuestComposerRole.replyAccessibility)
            .accessibilityIdentifier("guest-reply")
        }
    }

    /// The queue's line under a message the guest sent that the runner has not taken yet (web
    /// `QueuedTurnMeta`): `Queued for next turn` with Steer (while a turn runs) and Cancel, or
    /// `Sending…` for one on its way into the running turn, which cannot be taken back.
    private func queuedLine(_ queued: GuestSentTurns.Queued) -> some View {
        let steering = conversation.steeringTurns.contains(queued.turnId)
        return HStack(spacing: 6) {
            if queued.steer || steering {
                Text(GuestQueuedCopy.sending)
            } else {
                Text(GuestQueuedCopy.queued)
                if conversation.sendsIntoRunningTurn {
                    Button(GuestComposerRole.steer) { Task { await conversation.steerQueued(queued.turnId) } }
                        .buttonStyle(.borderless)
                        .help(GuestComposerRole.steerHelp)
                        .accessibilityIdentifier("guest-queued-steer")
                }
                Button(GuestQueuedCopy.cancel) { Task { await conversation.cancelQueued(queued.turnId) } }
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("guest-queued-cancel")
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .accessibilityIdentifier("guest-queued")
    }

    // MARK: Composer

    /// The owner's composer in the guest role (project 3504qZwKVUy7ccEQYo3HR, D1–D3; web
    /// `SessionComposer role="guest"`): text, images, ✦ Optimize, the reply quote, ↑ recall of the
    /// guest's own messages and Send — into the running turn, or held / right-clicked, Queue for the
    /// next. In place of the owner's mode, model, effort, shell, `/`, Stop and meters, one read-only
    /// line says whose agent it is and who approves.
    private var composer: some View {
        let state = conversation.state
        let owner = conversation.owner
        return VStack(alignment: .leading, spacing: 6) {
            if state.waiting {
                Label(GuestCopy.waiting(owner), systemImage: "hourglass")
                    .font(.orbitLabel)
                    .foregroundStyle(.orange)
            }
            if let error = conversation.sendError {
                Text(error)
                    .font(.orbitMeta)
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("guest-composer-error")
            }
            if conversation.promptOptimizer.failed {
                PromptOptimizationFailureLine(retry: { conversation.retryOptimizePrompt() },
                                              dismiss: { conversation.dismissOptimization() })
            }
            if let message = conversation.promptOptimizer.limitMessage {
                PromptOptimizationLimitLine(message: message, dismiss: { conversation.dismissOptimization() })
            }
            #if os(macOS)
            if let optimization = conversation.promptOptimizer.suggestion {
                PromptOptimizationCard(
                    optimization: optimization,
                    basedOnEarlierDraft: conversation.promptOptimizer.basedOnEarlierDraft(current: conversation.draft),
                    showingPrompt: $conversation.promptOptimizer.showingPrompt,
                    glossLanguage: SessionTranslation.language(app.user?.preferences),
                    use: { conversation.useOptimization(edit: false) },
                    editThenUse: { conversation.useOptimization(edit: true) },
                    tryAgain: { conversation.retryOptimizePrompt() },
                    dismiss: { conversation.dismissOptimization() })
            }
            #endif
            if let quote = conversation.replyQuote {
                replyBanner(quote)
            }
            VStack(alignment: .leading, spacing: 8) {
                if !conversation.images.isEmpty {
                    let previews = composerPreviewImages
                    HStack(spacing: 8) {
                        ForEach(conversation.images) { imageChip($0, previews: previews) }
                    }
                    .imagePreview($composerPreviewTarget, images: previews, ns: composerPreviewNS,
                                  store: conversation.attachments)
                }
                inputField
                composerToolbar
            }
            .padding(10)
            .background(RoundedRectangle(cornerRadius: 14).fill(.background))
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(.quaternary))
            if conversation.promptOptimizer.offersUndo(current: conversation.draft) {
                PromptOptimizationUndoToast { conversation.undoOptimization() }
                    .task {
                        try? await Task.sleep(nanoseconds: 8_000_000_000)
                        conversation.promptOptimizer.forgetUndo()
                    }
            }
            if !state.live {
                Text(GuestCopy.restarts(owner))
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 10)
        .background(.bar)
        #if os(iOS)
        // On a phone the suggestion is a sheet over the composer, as the owner's is.
        .sheet(isPresented: optimizationSheetShown) {
            if let optimization = conversation.promptOptimizer.suggestion {
                PromptOptimizationSheet(
                    optimization: optimization,
                    basedOnEarlierDraft: conversation.promptOptimizer.basedOnEarlierDraft(current: conversation.draft),
                    showingPrompt: $conversation.promptOptimizer.showingPrompt,
                    use: { conversation.useOptimization(edit: false) },
                    edit: {
                        conversation.useOptimization(edit: false)
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { composerFocused = true }
                    },
                    tryAgain: { conversation.retryOptimizePrompt() },
                    dismiss: { conversation.dismissOptimization() })
            }
        }
        #endif
        .onChange(of: conversation.focusRequests) { _, _ in composerFocused = true }
        .onChange(of: conversation.draft) { _, text in conversation.draftChanged(text) }
        #if os(macOS)
        // ⌘V with an image on the clipboard while the field has focus attaches it and swallows the
        // paste; anything else pastes as text (the owner composer's monitor).
        .onAppear {
            guard pasteMonitor == nil else { return }
            let focus = pasteFocus
            let conversation = self.conversation
            pasteMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
                guard focus.focused,
                      event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
                      event.charactersIgnoringModifiers?.lowercased() == "v",
                      NSPasteboard.general.canReadObject(forClasses: [NSImage.self], options: nil),
                      let image = NSImage(pasteboard: NSPasteboard.general),
                      let png = image.orbitPNGData(),
                      let pasted = orbitPhotoUpload(png, name: "pasted-image")
                else { return event }
                Task { @MainActor in
                    conversation.attachImage(filename: pasted.filename, mimeType: pasted.mimeType, data: pasted.data)
                }
                return nil
            }
        }
        .onDisappear {
            if let monitor = pasteMonitor { NSEvent.removeMonitor(monitor); pasteMonitor = nil }
        }
        .onChange(of: composerFocused) { _, focused in pasteFocus.focused = focused }
        #endif
    }

    #if os(iOS)
    private var optimizationSheetShown: Binding<Bool> {
        Binding(get: { conversation.promptOptimizer.suggestion != nil },
                set: { if !$0 { conversation.dismissOptimization() } })
    }
    #endif

    /// The quoted message above the box, with its ✕ (web `.composer-replyto`).
    private func replyBanner(_ quote: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "arrowshape.turn.up.left.fill").foregroundStyle(.blue)
            Text(GuestComposerRole.replyBanner(quote))
                .font(.orbitLabel).lineLimit(1)
            Spacer()
            Button { conversation.cancelReply() } label: { Image(systemName: "xmark.circle.fill") }
                .buttonStyle(.plain).foregroundStyle(.secondary)
                .accessibilityLabel(GuestComposerRole.cancelReply)
        }
        .padding(.horizontal, 8).padding(.vertical, 4)
        .background(.blue.opacity(0.1), in: Capsule())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("guest-reply-banner")
    }

    /// The box: Return sends, ↑/↓ walk the guest's own earlier messages, Tab and Esc are ✦'s keys and
    /// Esc also drops the quote, as on the owner's composer.
    private var inputField: some View {
        TextField(GuestCopy.placeholder(conversation.owner), text: $conversation.draft, axis: .vertical)
            .textFieldStyle(.plain)
            .lineLimit(1...6)
            .focused($composerFocused)
            .onSubmit { Task { await conversation.send() } }
            .onKeyPress(.upArrow) { conversation.recallOlder() ? .handled : .ignored }
            .onKeyPress(.downArrow) { conversation.recallNewer() ? .handled : .ignored }
            .onKeyPress(keys: [.tab]) { press in
                guard press.modifiers.isEmpty else { return .ignored }
                if conversation.promptOptimizer.suggestion != nil {
                    conversation.useOptimization(edit: false)
                    return .handled
                }
                guard conversation.promptOptimizer.tabOptimizes(on: PromptOptimizer.isOn(app.user),
                                                                text: conversation.draft) else { return .ignored }
                conversation.optimizePrompt()
                return .handled
            }
            .onKeyPress(.escape) {
                let optimizer = conversation.promptOptimizer
                if optimizer.suggestion != nil || optimizer.failed || optimizer.limitMessage != nil {
                    conversation.dismissOptimization()
                    return .handled
                }
                guard conversation.replyQuote != nil else { return .ignored }
                conversation.cancelReply()
                return .handled
            }
            .accessibilityLabel("Message")
    }

    /// The box's foot: `+`, the read-only limits line where the owner's mode and model sit, ✦ Optimize
    /// and Send.
    private var composerToolbar: some View {
        HStack(alignment: .center, spacing: 8) {
            attachButton
            Text(conversation.limitsLine)
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)
                .help(conversation.limitsLine)
                .accessibilityIdentifier("guest-limits-line")
            if showsOptimize {
                PromptOptimizeButton(busy: conversation.promptOptimizer.isOptimizing) { conversation.optimizePrompt() }
                    #if os(macOS)
                    .keyboardShortcut("o", modifiers: [.command, .shift])
                    #endif
                    .layoutPriority(0.5)
            }
            sendButton
        }
    }

    /// ✦ shows when the guest's own switch is on and the box holds a draft (the owner's rule); while a
    /// press is out it stays, as the busy button that cancels.
    private var showsOptimize: Bool {
        conversation.promptOptimizer.isOptimizing
            || PromptOptimizer.showsButton(on: PromptOptimizer.isOn(app.user), text: conversation.draft)
    }

    /// Send — into the running turn while one runs, with Queue for the next turn on a hold or a
    /// right-click, as the owner's Send offers it.
    private var sendButton: some View {
        let intoTurn = conversation.sendsIntoRunningTurn
        return Button {
            Task { await conversation.send() }
        } label: {
            if conversation.sending {
                ProgressView().controlSize(.small)
            } else {
                Image(systemName: "arrow.up.circle.fill").font(.title2)
            }
        }
        .buttonStyle(.borderless)
        .disabled(!conversation.canSend)
        .keyboardShortcut(.return, modifiers: .command)
        .contextMenu {
            if intoTurn && conversation.canSend {
                Button {
                    Task { await conversation.send(nextTurn: true) }
                } label: {
                    Label("Queue for next turn", systemImage: "text.line.last.and.arrowtriangle.forward")
                }
            }
        }
        .help(intoTurn ? "Send into the current turn \u{2014} right-click to queue it for the next turn" : "Send")
        .accessibilityLabel(intoTurn ? GuestComposerRole.sendIntoTurn : "Send")
        .accessibilityIdentifier("guest-send")
    }

    /// The `+` of the guest's composer: images only. A Mac opens the file panel (⌘V and a drop add
    /// them too); a phone offers the photo library, and the clipboard's image when it holds one.
    @ViewBuilder
    private var attachButton: some View {
        #if os(iOS)
        Menu {
            Button { showPhotoPicker = true } label: { Label("Photo Library", systemImage: "photo.on.rectangle") }
            // `hasImages` does not read the clipboard, so no paste banner until the tap. Read from a
            // cache: asking the pasteboard here blocks the main thread (ClipboardImages).
            if ClipboardImages.shared.hasImages {
                Button {
                    if let png = UIPasteboard.general.image?.orbitPNGData(),
                       let pasted = orbitPhotoUpload(png, name: "pasted") {
                        conversation.attachImage(filename: pasted.filename, mimeType: pasted.mimeType, data: pasted.data)
                    }
                } label: { Label("Paste image", systemImage: "doc.on.clipboard") }
            }
        } label: {
            attachGlyph
        }
        .menuIndicator(.hidden)
        .accessibilityLabel("Attach images")
        .photosPicker(isPresented: $showPhotoPicker, selection: $pickedPhotos,
                      maxSelectionCount: 5, matching: .images)
        .onChange(of: pickedPhotos) { _, items in
            guard !items.isEmpty else { return }
            Task { await attachPhotos(items); pickedPhotos = [] }
        }
        #else
        Button { pickImages() } label: { attachGlyph }
            .buttonStyle(.borderless)
            .help("Attach images")
            .accessibilityLabel("Attach images")
        #endif
    }

    private var attachGlyph: some View {
        Image(systemName: "plus.circle")
            .font(.title2)
            .foregroundStyle(.secondary)
    }

    private var composerPreviewImages: [PreviewImage] {
        conversation.images.compactMap { att in
            guard let data = att.previewImageData, let thumb = PlatformImage(data: data) else { return nil }
            if let full = conversation.stagedPreviewImage(for: att) {
                return PreviewImage.inline(id: att.id, image: full, title: att.filename)
            }
            if let remoteID = att.remoteID {
                return PreviewImage.attachment(id: att.id, attachmentID: remoteID, title: att.filename)
            }
            return PreviewImage.inline(id: att.id, image: thumb, title: att.filename)
        }
    }

    /// A staged image: its 48² thumbnail, dimmed with a spinner while it uploads, click-to-preview,
    /// and a corner ✕.
    private func imageChip(_ image: PendingAttachment, previews: [PreviewImage]) -> some View {
        let index = previews.firstIndex { $0.id == image.id } ?? 0
        return Group {
            if let data = image.previewImageData, let thumb = PlatformImage(data: data) {
                Image(platformImage: thumb).resizable().scaledToFill()
            } else {
                Image(systemName: "photo").foregroundStyle(.secondary)
            }
        }
        .frame(width: 48, height: 48)
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.primary.opacity(0.08)) }
        .overlay {
            if image.isUploading {
                RoundedRectangle(cornerRadius: 8).fill(.black.opacity(0.35))
                ProgressView().controlSize(.small).tint(.white)
            }
        }
        .imageTap({
            composerPreviewTarget = ImagePreviewTarget(index: index, id: image.id)
        }, sourceID: image.id, ns: composerPreviewNS)
        #if os(macOS)
        .help("Preview image")
        #endif
        .accessibilityLabel("Preview \(image.filename)")
        .accessibilityAddTraits(.isButton)
        .overlay(alignment: .topTrailing) {
            Button { conversation.removeImage(image) } label: {
                Image(systemName: "xmark.circle.fill")
                    .foregroundStyle(.white, .black.opacity(0.55))
            }
            .buttonStyle(.plain)
            .padding(2)
            .help("Remove image")
            .accessibilityLabel("Remove image")
        }
    }

    /// Files from the Finder (or Files) by their bytes and extension; an image from another app by
    /// the first image type it offers. What is no image is staged anyway, to be refused in words.
    private func dropImages(_ providers: [NSItemProvider]) -> Bool {
        let conversation = self.conversation
        var taken = false
        for provider in providers {
            if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                taken = true
                _ = provider.loadObject(ofClass: URL.self) { url, _ in
                    guard let url, let data = try? Data(contentsOf: url) else { return }
                    let type = UTType(filenameExtension: url.pathExtension)
                    let name = url.lastPathComponent
                    Task { @MainActor in conversation.stage(data, type: type, filename: name) }
                }
            } else if let type = provider.registeredTypeIdentifiers.lazy.compactMap({ UTType($0) })
                        .first(where: { $0.conforms(to: .image) }) {
                taken = true
                let name = "image." + (type.preferredFilenameExtension ?? "png")
                _ = provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, _ in
                    guard let data else { return }
                    Task { @MainActor in conversation.stage(data, type: type, filename: name) }
                }
            }
        }
        return taken
    }

    #if os(macOS)
    private func pickImages() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowedContentTypes = [.png, .jpeg, .webP, .gif]
        guard panel.runModal() == .OK else { return }
        for url in panel.urls {
            guard let data = try? Data(contentsOf: url) else { continue }
            conversation.stage(data, type: UTType(filenameExtension: url.pathExtension), filename: url.lastPathComponent)
        }
    }
    #elseif os(iOS)
    /// Photo-library picks, made an inline image under the cap as the owner composer does.
    private func attachPhotos(_ items: [PhotosPickerItem]) async {
        for item in items {
            guard let data = try? await item.loadTransferable(type: Data.self),
                  let photo = orbitPhotoUpload(data) else { continue }
            conversation.attachImage(filename: photo.filename, mimeType: photo.mimeType, data: photo.data)
        }
    }
    #endif
}
