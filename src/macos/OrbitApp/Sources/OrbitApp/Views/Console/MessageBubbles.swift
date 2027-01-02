import SwiftUI
import OrbitKit

// The transcript's message rows: the user turn (bubble + attachments + hover meta), the assistant
// turn (full-width Markdown document), the collapsible thinking block, and the streaming dots.
// Split out of ConsoleView.swift; the attachment thumbnails/chips live in AttachmentViews.swift and
// the full-screen viewer they open in ImageViewer.swift.

/// Right-aligned user turn, mirroring web's `.chat-user-wrap`: any attachments (image thumbnails /
/// file chips) above a tinted text bubble, then — revealed on hover — a meta row with a copy button
/// and a relative timestamp. The meta row always occupies its height (only its opacity changes) so
/// revealing it never shifts the message below.
struct UserBubbleView: View {
    @Environment(\.l10n) private var l10n
    let bubble: UserBubble
    /// Who sent it when it was somebody outside Orbit (`UserBubble.externalSender`), drawn as one line over
    /// the bubble; nil for the owner's own words. `UserTurnRow` decides it, as it decides every card.
    var sender: ExternalMessageFrom? = nil
    /// Provided only for the queued tail (`ConsoleView`): withdraws this still-waiting message.
    /// Nil for every settled/inline bubble, so the Cancel affordance shows on queued turns alone.
    var onCancelQueued: (() -> Void)? = nil
    /// Provided by the console's rows (`UserTurnRow`): takes back a steer nothing has read yet, and
    /// says when that has been asked. Nil where there is no console to act through.
    var steer: SteerControls? = nil
    /// Provided by the console's rows where `SteerDelivery.offersPutBack` says so: the words of a
    /// message that never reached the engine, back in the composer (`ConsoleModel.putBack`).
    var onPutBack: (() -> Void)? = nil
    @State private var expanded = false
    @State private var hovering = false
    @State private var copied = false
    /// Settings › Translation: this message flipped to the English the agent got. Per message and
    /// never persisted (board frame 5).
    @State private var flipped = false
    /// "Show both languages": this message's English hidden ("Hide original"). Per message, not kept.
    @State private var originalHidden = false
    @Environment(\.translationActions) private var translationActions
    // Collapse a giant pasted bubble: one huge Text lays out synchronously and stalls the UI.
    private let truncateAt = 6000
    // The meta row reserves its height even when hidden (so hover-reveal never shifts the bubble);
    // scale that reservation with the orbitMeta text it holds or large Dynamic Type clips it.
    @ScaledMetric(relativeTo: .caption2) private var metaHeight: CGFloat = 16

    @Environment(AttachmentImageStore.self) private var store
    /// The app's one card store: what a link in this message stands for, and where the bubble
    /// stretches to hold it.
    @Environment(AppModel.self) private var appModel: AppModel?
    @Namespace private var previewNS
    // Tapped image → full-screen pager (iOS): the console's, over the whole session, or this bubble's
    // own where there's no console. Unused on macOS, where thumbnails aren't tappable.
    @State private var previewTarget: ImagePreviewTarget?
    @Environment(\.sessionImagePreview) private var sessionPreview
    /// Set while the session is held by its runner's update, naming the bubble whose foot row says so.
    @Environment(\.runnerUpdatingFoot) private var runnerUpdatingFoot
    /// Set while a turn its owner started over the runner's limit runs, naming the message that opened it.
    @Environment(\.runningOverLimitFoot) private var runningOverLimitFoot
    /// The held tag's Cancel, offered where `HeldCancel.offers` says this message can still be taken back.
    @Environment(\.heldCancel) private var heldCancel
    /// A `Not sent` bubble's Retry and Put back, set by the console's transcript.
    @Environment(\.notSentActions) private var notSentActions
    /// This bubble's `Queued · runner updating` (or `· runner full`), where it is the one held. That
    /// includes a message the server has accepted but no runner has taken yet: it is not on its way
    /// anywhere while the runner is full, so it says so in place of "Sending…" (web parity: the
    /// accepted placeholder carries the tag). A message on the queue or written into a turn has its
    /// own line for that.
    private var heldFoot: RunnerUpdatingFoot? {
        guard let foot = runnerUpdatingFoot, foot.bubbleID == bubble.id,
              !bubble.pending || (!bubble.queued && !bubble.steer && !bubble.undelivered) else { return nil }
        return foot
    }

    /// This bubble's `Running  over limit · 17/16`, where its turn is the one over the limit.
    private var overLimit: RunningOverLimit? {
        guard let foot = runningOverLimitFoot, foot.bubbleID == bubble.id else { return nil }
        return foot.overflow
    }

    private var images: [TurnAttachment] { bubble.attachments.filter(\.isImage) }
    /// This bubble's images as viewer pages, keyed the way `SessionPreviewImages` keys them.
    private var pages: [PreviewImage] {
        images.map { .attachment(id: pageID($0), attachmentID: $0.id) }
    }
    private func pageID(_ attachment: TurnAttachment) -> String {
        SessionPreviewImages.attachmentKey(itemID: bubble.id, attachmentID: attachment.id)
    }
    private var videos: [TurnAttachment] { bubble.attachments.filter(\.isVideo) }
    private var driveVideos: [DriveLogic.SentVideo] { DriveLogic.sentVideos(in: bubble.text).videos }
    private var files: [TurnAttachment] { bubble.attachments.filter { !$0.isImage && !$0.isVideo } }

    /// The words on screen: what the owner wrote, or — a delivered message flipped — the English the
    /// agent got. Copy hands back the same (`SessionTranslation.shownUserText`).
    private var words: String {
        DriveLogic.sentVideos(
            in: SessionTranslation.shownUserText(bubble.text, bubble.translation, flipped: flipped && !bilingual)
        ).text
    }
    /// "Show both languages" is on (02-bilingual.png): a delivered message also shows its English.
    private var bilingual: Bool { translationActions?.bilingual == true }
    /// "Agents work in": the language the agent got the message in.
    private var agentLanguage: TranslationLanguage { translationActions?.agentLanguage ?? .agentDefault }
    /// The English under the owner's words, when both languages are shown (mark C).
    private var english: String? {
        guard let raw = SessionTranslation.userEnglish(bubble.text, bubble.translation, bilingual: bilingual && !originalHidden) else { return nil }
        let stripped = DriveLogic.sentVideos(in: raw).text
        return stripped.isEmpty ? nil : stripped
    }

    var body: some View {
        let words = self.words
        let long = words.count > truncateAt
        let shown = long && !expanded ? String(words.prefix(truncateAt)) : words
        let showsCard = self.showsCard(shown)
        HStack(spacing: 0) {
            // web's `.chat-user-wrap` margin-left: 60 — the gutter the person's turn never crosses.
            // A message holding a card asks for the whole row (below), and two flexible children
            // would divide the row between them; the gutter is then a fixed 60, which is exactly
            // what the mock measures (a 361pt column and a 301pt bubble).
            if showsCard { Spacer().frame(width: 60) } else { Spacer(minLength: 60) }
            VStack(alignment: .trailing, spacing: 3) {
                // Who sent it when it was not the owner — `From Feishu · <name>` (`ExternalSender`):
                // one muted line over the bubble, on its trailing edge like the bubble itself (web's
                // `.chat-user-from`).
                if let from = sender {
                    Text(ExternalSender.label(from, l10n: l10n))
                        .font(.orbitMeta).foregroundStyle(.secondary)
                }
                if !images.isEmpty {
                    imageBlock
                        .padding(.bottom, words.isEmpty && files.isEmpty && videos.isEmpty && driveVideos.isEmpty ? 0 : SentImageGrid.bubbleGap - 3)
                        .opacity(bubble.strength)
                }
                if !videos.isEmpty || !driveVideos.isEmpty {
                    VStack(alignment: .trailing, spacing: 3) {
                        ForEach(videos) { ChatAttachmentVideo(attachment: $0) }
                        ForEach(driveVideos) { ChatDriveVideo(video: $0) }
                    }
                    .opacity(bubble.strength)
                }
                if !files.isEmpty {
                    attachmentRow { ForEach(files) { ChatAttachmentFile(attachment: $0) } }.opacity(bubble.strength)
                }
                // The bubble is the person's words; the note delivery appended stays out of it.
                // A Feishu reply opens with the message it answers, which a reply of pictures alone has too.
                if !words.isEmpty || bubble.repliedTo != nil {
                    VStack(alignment: .leading, spacing: 8) {
                        if let quote = bubble.repliedTo { RepliedToQuoteView(text: RepliedTo.shown(quote)) }
                        if !words.isEmpty { typedText(shown, showsCard: showsCard) }
                        if let english { BilingualEnglishView(english: english, agentLanguage: agentLanguage) }
                    }
                        // The English under the words fills what it is offered, divider and all; the
                        // bubble still hugs the wider of its two lines rather than taking the row.
                        .hugWidth(!showsCard)
                        .padding(.horizontal, bubbleInset(showsCard))
                        #if os(macOS)
                        // The web's bubble holds its words in 22.5px line boxes: 3pt more above and below than
                        // SwiftUI's lines leave (a one-line bubble 39pt tall, not 33; board row A8).
                        .padding(.vertical, showsCard ? 5 : 11)
                        #else
                        .padding(.vertical, showsCard ? 5 : 8)
                        #endif
                        .background(.tint.opacity(0.15), in: RoundedRectangle(cornerRadius: 12))
                        // A card takes the bubble's whole width (the owner's mock ②: the card sits in
                        // the bubble where the address was), so the bubble grows to the row for it —
                        // where every other message still sizes to its own words.
                        .frame(maxWidth: showsCard ? .infinity : nil, alignment: .leading)
                        .opacity(bubble.strength)
                }
                if long {
                    Button(l10n.t(expanded ? OrbitL10n.Common.showLess : OrbitL10n.Sessions.messageShowMore)) { expanded.toggle() }
                        .buttonStyle(.plain).font(.orbitLabel).foregroundStyle(.secondary)
                }
                meta
                why
                notSentWhy
                if !delivered { translationFoot }
            }
            // Hover over the bubble column (not the full-width row) reveals the meta — web parity.
            // contentShape makes the WHOLE column rect (incl. the 3pt spacing gaps and the meta's
            // reserved height) one contiguous hover region; without it `.onHover` only fires over
            // the children's drawn glyphs, so moving the cursor down toward the copy button crosses
            // a dead gap, drops hover, and dismisses the row before the click can land.
            .contentShape(Rectangle())
            .onHover { hovering = $0 }
        }
        .imagePreview($previewTarget, images: pages, ns: previewNS, store: store)
    }

    // Markdown-rendered by the same renderer as the assistant turn (web parity): the messages sent
    // here are mostly long structured prompts — headings, lists, fenced commands — and reading them as
    // raw '#'/'*' source is what this replaces. The copy button still hands back the original source.
    // `fillWidth: false` keeps the tinted background hugging the text instead of stretching across the
    // row; `.body`/`.primary` are the bubble's own prose token and ink (the reply's reading size,
    // system label). Partial selection still works: iOS selects inside the renderer's own text views,
    // macOS through `.textSelection`.
    private func typedText(_ shown: String, showsCard: Bool = false) -> some View {
        MarkdownView(source: shown, base: .body, ink: .primary,
                     fillWidth: showsCard, inBubble: showsCard)
            .equatable()
            .font(.orbitProse)
            .textSelection(.enabled)
            .environment(\.previewOwnerID, bubble.id)
    }

    /// Whether this message draws an Orbit link as a card. The renderer decides that itself
    /// (`orbitRenderBlocks`) and the bubble has to know the same answer twice over: a card is the
    /// width of the bubble, so the bubble stops hugging and takes the row.
    private func showsCard(_ shown: String) -> Bool {
        guard let cards = appModel?.linkCards else { return false }
        return orbitRenderBlocks(shown, cards: cards).hasOrbitCard
    }

    /// The bubble's own horizontal inset. Holding a card it is 5pt — that is the card's inset, and
    /// the words take the rest of theirs back inside the renderer — and 12pt otherwise, as always.
    private func bubbleInset(_ showsCard: Bool) -> CGFloat { showsCard ? 5 : 12 }

    // Wrapping row of attachment chips (web's flex-wrap `.chat-files`): flows onto multiple lines so
    // several chips never overflow the bubble column off the edge of a narrow screen, trailing-aligned
    // above the user's bubble.
    @ViewBuilder
    private func attachmentRow<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        FlowLayout(spacing: SentImageGrid.spacing, alignment: .trailing) { content() }
    }

    // A single sent image stays a large fitted thumbnail; two or more become a trailing-aligned grid
    // of uniform square thumbnails (2×2 for four images, up to 3 columns otherwise) so partial rows
    // never leave a left-aligned orphan above the bubble. Tapping any thumbnail opens the full-screen
    // pager at that image (iOS).
    @ViewBuilder
    private var imageBlock: some View {
        let ns = sessionPreview?.ns ?? previewNS
        if images.count == 1 {
            ChatAttachmentImage(attachment: images[0], onTap: tapAction(0),
                                sourceID: pageID(images[0]), ns: ns)
        } else {
            #if os(iOS)
            let isIOS = true
            #else
            let isIOS = false
            #endif
            let columns = SentImageGrid.columns(for: images.count)
            let side = SentImageGrid.tileSide(for: images.count, isIOS: isIOS)
            FlowLayout(spacing: SentImageGrid.spacing, alignment: .trailing, maxPerRow: columns) {
                ForEach(Array(images.enumerated()), id: \.element.id) { i, att in
                    ChatAttachmentThumb(attachment: att, side: side, onTap: tapAction(i),
                                        sourceID: pageID(att), ns: ns)
                }
            }
        }
    }

    private func tapAction(_ i: Int) -> () -> Void {
        {
            let id = pageID(images[i])
            if let sessionPreview {
                sessionPreview.open(id, pages, i)
            } else {
                previewTarget = ImagePreviewTarget(index: i, id: id)
            }
        }
    }

    /// Anything not yet (or never) confirmed keeps its label on screen permanently; a settled turn
    /// shows its timestamp on hover alone.
    /// A steer keeps its line up after it settles too: unlike a message, whose reply is its
    /// receipt, "Read in this turn" is the only thing that ever says the engine took it.
    private var unconfirmed: Bool { awaitingServer || bubble.undelivered || bubble.steer }

    /// Still on its way to the server: sent from here with no answer yet, or on the queue behind
    /// another turn. A message the server has accepted is sent, whether or not a runner has picked it
    /// up, and reads as one — its time, not "Sending…" (web parity: the accepted placeholder
    /// `acceptedUserTurnEvent` draws the time `acceptedAt`).
    private var awaitingServer: Bool { bubble.pending && (bubble.queued || bubble.turnId == nil) }

    /// Touch has no hover, so a hover-gated copy button can never be reached on iOS: the only user
    /// turns copyable from a phone were the ones whose row is pinned up anyway (a steer, a send in
    /// flight), which is why "Read in this turn" carried a copy button and the message above it
    /// didn't. On iOS it is simply always shown.
    private var copyShown: Bool {
        #if os(iOS)
        true
        #else
        unconfirmed || hovering
        #endif
    }

    /// The same hover problem, on the other half of the row. That slot holds a delivery state when
    /// there is one to report ("Queued", "Sending…", a steer's line) and the send time otherwise —
    /// so on iOS, where the copy button is always up, a hover-gated time left the space beside it
    /// permanently blank. Showing it at rest fills only that otherwise-empty slot. macOS still has
    /// a cursor, and keeps revealing copy and time together.
    private var timeShown: Bool {
        #if os(iOS)
        true
        #else
        hovering
        #endif
    }

    /// Touch has no cursor to aim with, so on iOS the ~12pt glyph gets a wider (invisible) hit area.
    /// Trailing-aligned where it's used, so the extra width falls in the empty space to the glyph's
    /// left and nothing moves. nil on macOS — a mouse doesn't need it, and `.frame(width: nil)`
    /// leaves the row exactly as it was.
    #if os(iOS)
    private let copyHitWidth: CGFloat? = 28
    #else
    private let copyHitWidth: CGFloat? = nil
    #endif

    // Copy + relative time (web's `.chat-user-meta`). While the turn is unconfirmed this shows
    // "Queued" (a turn was already in flight) or "Sending…" in place of the time, and "Not
    // delivered" once the run has ended without ever taking it. A message written into the running
    // turn instead of queued behind it (a steer) shows how far it got there instead — see
    // SteerDelivery. Always laid out so revealing it doesn't move the bubble. An image-only turn
    // (empty text) has nothing to copy, so the row is suppressed unless it has a state to show.
    @ViewBuilder
    private var meta: some View {
        if !words.isEmpty || unconfirmed || heldFoot != nil || overLimit != nil || acceptedCancelPress != nil {
            if delivered {
                // A phone's column is too narrow for copy, time and "Sent to the agent in English ·
                // Hide original" together: rather than wrap the foot into two lines beside the time,
                // it drops to a line of its own under them, still one row.
                ViewThatFits(in: .horizontal) {
                    metaRow(footInline: true)
                    VStack(alignment: .trailing, spacing: 3) {
                        metaRow(footInline: false)
                        translationFoot
                    }
                }
            } else {
                metaRow(footInline: false)
            }
        }
    }

    /// The meta row itself; `footInline` ends it with a delivered translation's foot.
    private func metaRow(footInline: Bool) -> some View {
        HStack(spacing: 6) {
            if !words.isEmpty {
                Button { copy() } label: {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc").font(.orbitMeta)
                        .frame(width: copyHitWidth, alignment: .trailing)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(.secondary).help(l10n.t(OrbitL10n.Sessions.messageCopy))
                // A click leaves the button key-focused; without this macOS rings it in the accent blue.
                .focusEffectDisabled()
                .opacity(copyShown ? 1 : 0)
                .allowsHitTesting(copyShown)
            }
            if bubble.isNotSent {
                notSentFoot
            } else if bubble.undelivered {
                // Amber, not red: nothing broke on this message — the run ended before its turn
                // came — and the auth/error card above already says why. Re-sending is the fix,
                // and the composer (or that card's Retry) is where it happens.
                Label(SteerDelivery.state("failed", l10n: l10n).label, systemImage: "exclamationmark.circle")
                    .font(.orbitMeta).foregroundStyle(.orange)
                putBackButton
            } else if bubble.steer {
                // A steer is not waiting its turn — it is on its way into the one already
                // running — and the turn it joined answers something else, so this line is the
                // only report it gets. Shown whether or not it is still pending: "Read in this
                // turn" is what says the engine took it, and it arrives after the durable
                // `user` event has already settled the bubble. While nothing has read it, the
                // way to take it back sits beside the state it would undo, styled as the queued
                // Cancel is (web parity: `SteerState`); once asked, the line says so in place of
                // both, so it cannot be pressed twice.
                if steer?.withdrawing == true {
                    Text(l10n.t(OrbitL10n.Sessions.trayWithdrawing)).font(.orbitMeta).foregroundStyle(.secondary)
                } else if SteerDelivery.state(bubble.delivery).tone == .failed {
                    // Nobody can say the engine read it ("Couldn't confirm it was read"): said in
                    // the warning tone, as web's and Android's are. Put back only where all there
                    // is of it is the receipt (`offersPutBack`).
                    Label(SteerDelivery.state(bubble.delivery, l10n: l10n).label, systemImage: "exclamationmark.circle")
                        .font(.orbitMeta).foregroundStyle(.orange)
                    putBackButton
                } else {
                    Text(SteerDelivery.state(bubble.delivery, l10n: l10n).label)
                        .font(.orbitMeta).foregroundStyle(.secondary)
                    if let onWithdraw = steer?.onWithdraw {
                        Button { onWithdraw() } label: {
                            Text(l10n.t(OrbitL10n.Sessions.trayWithdraw)).font(.orbitMeta)
                        }
                        .buttonStyle(.plain).foregroundStyle(.tint)
                        .padding(.leading, 2).contentShape(Rectangle())
                    }
                }
            } else if bubble.pending, bubble.translation?.held == true {
                // Held for its translation: the line under the meta says where it is (1A / 4A).
                EmptyView()
            } else if bubble.pending, heldFoot != nil {
                // Accepted, and held by a full runner or its update: the tag below says so.
                EmptyView()
            } else if awaitingServer {
                if bubble.queued, !bubble.isSending {
                    QueuedWord(label: l10n.t(OrbitL10n.Sessions.trayQueued))
                } else if bubble.awaitingModel {
                    Text(l10n.t(OrbitL10n.Sessions.freeTrialNotSentYet)).font(.orbitMeta).foregroundStyle(.secondary)
                } else {
                    Text(UserBubble.sendingLabel(l10n)).font(.orbitMeta).foregroundStyle(.secondary)
                }
                // A queued message can be withdrawn until the runner leases it (web parity). Offered
                // only once the server `turnId` is known — the DELETE keys on it — which lands a tick
                // after send. `contentShape` widens the small hit target for touch.
                if bubble.queued, bubble.turnId != nil, let onCancel = onCancelQueued {
                    Button { onCancel() } label: {
                        Text(l10n.t(OrbitL10n.Common.cancel)).font(.orbitMeta)
                    }
                    .buttonStyle(.plain).foregroundStyle(.tint)
                    .padding(.leading, 2).contentShape(Rectangle())
                }
            } else if let ts = bubble.ts, let rel = RelativeTime.format(ts) {
                // Reached on a settled turn, and on one the server accepted that no runner has
                // echoed yet (stamped with when it was accepted) — every other branch above is a
                // state that stays on screen. Gated here rather than on the row so the copy button beside it
                // can be shown on its own (see `copyShown` / `timeShown`).
                Text(l10n.agoWords(rel)).font(.orbitMeta).foregroundStyle(.secondary)
                    .opacity(timeShown ? 1 : 0)
            }
            // Accepted and not taken by a runner yet, with nothing holding it: Cancel rides with
            // copy and the time (hover on the Mac, always on iPhone), before any always-shown
            // translation foot so the foot stays flush with the bubble's trailing edge at rest.
            if let acceptedCancelPress {
                if stateOrTimeDrawn {
                    Text("·").font(.orbitMeta).foregroundStyle(.tertiary).opacity(timeShown ? 1 : 0)
                }
                Button { acceptedCancelPress() } label: {
                    Text(l10n.t(OrbitL10n.Common.cancel)).font(.orbitMeta)
                }
                .buttonStyle(.plain).foregroundStyle(.tint)
                .contentShape(Rectangle())
                .opacity(timeShown ? 1 : 0)
                .allowsHitTesting(timeShown)
            }
            // A delivered translation's Show original / Show translation ends the copy/time line
            // rather than taking one of its own (docs/mocks/translation-foot-one-line, B). The dot
            // goes with the time, so on macOS at rest the press keeps its place at the edge. With
            // nothing in that slot (no time, or a hold drawing its tag instead) there is no dot to
            // hang off the copy button (web parity: its separator needs `node.ts`).
            if delivered, footInline {
                if stateOrTimeDrawn || acceptedCancelPress != nil {
                    Text("·").font(.orbitMeta).foregroundStyle(.tertiary).opacity(timeShown ? 1 : 0)
                }
                // Held to one line here, so a row that has no room for it doesn't fit and `meta`
                // moves the foot under the time instead of letting it wrap beside it.
                translationFoot.fixedSize(horizontal: true, vertical: false)
            }
            // What holds this message (web `QueuedFootCtx`): always shown, unlike the time.
            if let heldFoot {
                RunnerUpdatingTagView(foot: heldFoot, onCancel: heldCancelPress)
            }
            // A turn started over the runner's limit, at the end of its message's own row (web parity), not
            // on a row of its own under it.
            if let overLimit {
                RunningOverLimitTagView(overflow: overLimit)
            }
        }
        // Reserve at least one line for the meta row.
        .frame(minHeight: metaHeight)
        .animation(.easeOut(duration: 0.12), value: hovering)
    }

    /// Cancel beside the held tag: the message no runner has taken yet, not the opening prompt, and
    /// with the turn id the DELETE keys on (`HeldCancel.offers`; web `cancellableHeldTurn`).
    private var heldCancelPress: (() -> Void)? {
        guard let heldCancel, HeldCancel.offers(bubble) else { return nil }
        let bubble = self.bubble
        return { heldCancel(bubble) }
    }

    /// The same Cancel on an accepted message nothing holds: the server still takes it back until a
    /// runner has it (web parity: `AcceptedTurnCancelCtx`). Not while its translation holds it, whose
    /// line has its own presses.
    private var acceptedCancelPress: (() -> Void)? {
        guard heldFoot == nil, bubble.translation?.held != true else { return nil }
        return heldCancelPress
    }

    /// The words of a message that never reached the engine, back in the composer — beside the state
    /// that says so, styled as Withdraw and Cancel are (web parity: `UserBubble`'s and
    /// `QueuedTurnMeta`'s "Put back in the composer").
    @ViewBuilder
    private var putBackButton: some View {
        if let onPutBack {
            Button { onPutBack() } label: {
                Text(UserBubble.putBackLabel(l10n)).font(.orbitMeta)
            }
            .buttonStyle(.plain).foregroundStyle(.tint)
            .padding(.leading, 2).contentShape(Rectangle())
        }
    }

    /// `⚠ Not sent · Retry · Put back in the composer` (web copy): the server refused this send, or did
    /// not answer in time. Retry is off while another send is on its way. On the Mac the reason is the
    /// foot's tooltip, as on web; a touch screen has no hover, so on iPhone it is printed under the foot
    /// instead (`notSentWhy`) — board 04-native-parity, decision 8.
    private var notSentFoot: some View {
        HStack(spacing: 4) {
            Text(UserBubble.notSentLabel(l10n)).font(.orbitMeta.weight(.semibold)).foregroundStyle(.red)
            if let actions = notSentActions {
                let bubble = self.bubble
                Text("·").font(.orbitMeta).foregroundStyle(.secondary)
                Button { actions.retry(bubble) } label: {
                    Text(UserBubble.retryLabel(l10n)).font(.orbitMeta)
                }
                .buttonStyle(.plain).foregroundStyle(.tint)
                .disabled(!actions.retryEnabled).contentShape(Rectangle())
                Text("·").font(.orbitMeta).foregroundStyle(.secondary)
                Button { actions.putBack(bubble) } label: {
                    Text(UserBubble.putBackLabel(l10n)).font(.orbitMeta)
                }
                .buttonStyle(.plain).foregroundStyle(.tint).contentShape(Rectangle())
            }
        }
        #if os(macOS)
        .help(bubble.notSentReason.map(l10n.storedLine) ?? "")
        #endif
    }

    /// A `Not sent` bubble's reason as one red line under its foot: iPhone only, which has no hover
    /// for the tooltip the Mac shows (decision 8).
    @ViewBuilder
    private var notSentWhy: some View {
        #if os(iOS)
        if bubble.isNotSent, let reason = bubble.notSentReason, !reason.isEmpty {
            Text(l10n.storedLine(reason)).font(.orbitMeta).foregroundStyle(.red)
                .multilineTextAlignment(.trailing)
        }
        #endif
    }

    /// Why a message only the server's receipt speaks for did not land, in the sender's words, under
    /// the line that says it did not (web parity: `QueuedTurnMeta`'s `chat-queued-why`).
    @ViewBuilder
    private var why: some View {
        if bubble.receipt,
           let words = SteerDelivery.failureExplanation(code: bubble.deliveryCode, reason: bubble.deliveryReason, l10n: l10n),
           !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            Text(words).font(.orbitMeta).foregroundStyle(.secondary)
                .multilineTextAlignment(.trailing)
        }
    }

    /// A delivered translation, whose press rides in the meta row.
    private var delivered: Bool { bubble.translation?.state == .done }

    /// Whether `meta`'s state-or-time slot draws anything — the same branches, in the same order.
    private var stateOrTimeDrawn: Bool {
        if bubble.undelivered || bubble.steer { return true }
        if bubble.pending, bubble.translation?.held == true || heldFoot != nil { return false }
        if awaitingServer { return true }
        guard let ts = bubble.ts else { return false }
        return RelativeTime.format(ts) != nil
    }

    /// Settings › Translation: "Show original" and its flip (in the meta row, `delivered`), or on a line
    /// of its own the "Translating…" chip or "Couldn't translate, so it wasn't sent · Retry · Send as
    /// written · Cancel" (`SessionTranslation.userFoot`).
    @ViewBuilder
    private var translationFoot: some View {
        let parts = SessionTranslation.userFoot(bubble.translation, flipped: flipped, bilingual: bilingual, agentLanguage: agentLanguage,
                                                originalHidden: originalHidden,
                                                cancellable: translationActions != nil && SessionTranslation.offersCancel(bubble),
                                                l10n: l10n)
        if !parts.isEmpty {
            TranslationFootView(parts: parts, alignment: .trailing) { action in
                switch action {
                case .flip: flipped.toggle()
                case .hideOriginal: originalHidden.toggle()
                case .retryTurn: if let id = bubble.turnId { translationActions?.retryTurn(id) }
                case .sendAsWritten: if let id = bubble.turnId { translationActions?.sendAsWritten(id) }
                case .cancelTurn: translationActions?.cancelTurn(bubble)
                case .retryReply: break
                }
            }
        }
    }

    private func copy() {
        PlatformPasteboard.copyString(words)
        copied = true
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_600_000_000)
            copied = false
        }
    }
}

struct AssistantBubbleView: View {
    @Environment(\.l10n) private var l10n
    let bubble: AssistantBubble
    /// Settings › Translation: this reply flipped to the English the agent wrote (board frame 5). With
    /// both languages on, its translation hidden ("Hide translation", docs/mocks/translation-original-only).
    @State private var flipped = false
    /// "Show both languages": this reply's original hidden ("Hide original"). Per message, not kept.
    @State private var originalHidden = false
    @State private var hovering = false
    /// iOS: a tap on the reply shows its "Translated · Hide original", as hovering does on macOS.
    @State private var revealed = false
    @Environment(\.translationActions) private var translationActions
    /// "Show both languages" is on: a translated reply also shows the words the agent wrote.
    private var bilingual: Bool { translationActions?.bilingual == true }
    /// Both languages on screen: neither hidden for this reply.
    private var bothShown: Bool { bilingual && !originalHidden && !flipped }
    /// "Agents work in": the language the agent wrote the reply in.
    private var agentLanguage: TranslationLanguage { translationActions?.agentLanguage ?? .agentDefault }
    @Environment(\.openURL) private var openURL
    #if os(macOS)
    /// When each finished turn ended, by the id of its last reply (`TurnFoot.feet`).
    @Environment(\.turnFeet) private var turnFeet
    #endif

    /// The in-app link the tail's "Show original" / "Show translation" opens, and with both languages
    /// on "Hide translation" / its "Show both".
    private static let flipURL = URL(string: "orbit-translation:flip")!
    /// The in-app link the tail's "Hide original" / "Show both" opens.
    private static let hideOriginalURL = URL(string: "orbit-translation:hide-original")!

    /// A delivered translation's foot rides at the end of the reply's last line. One language
    /// (macOS): the flip, shown on hover and always while the original is on screen
    /// (docs/mocks/translation-reply-hover). Both languages: "Translated · Hide original", shown on
    /// hover (macOS) or once the reply is tapped (iOS), and always as "Show both" once the original is
    /// hidden (docs/mocks/translation-bilingual-hover). Beside it "Hide translation", and once that is
    /// pressed "Original · Show both", always shown (docs/mocks/translation-original-only).
    private var tail: MarkdownTail? {
        guard let translation = bubble.translation, translation.text != nil, !translation.failed else { return nil }
        let c = TranslationCopy.Words(l10n)
        if bilingual, flipped {
            return MarkdownTail(lead: c.original, action: c.showBoth,
                                url: Self.flipURL, shown: true)
        }
        if bilingual {
            return MarkdownTail(lead: c.translated,
                                action: originalHidden ? c.showBoth : c.hideOriginal,
                                url: Self.hideOriginalURL, shown: hovering || revealed || originalHidden,
                                extra: originalHidden ? nil : .init(action: c.hideTranslation, url: Self.flipURL))
        }
        #if os(macOS)
        return MarkdownTail(lead: flipped ? c.original : c.translated,
                            action: flipped ? c.showTranslation : c.showOriginal,
                            url: Self.flipURL, shown: hovering || flipped)
        #else
        return nil
        #endif
    }

    /// "Show both languages" with a reply whose blocks pair: drawn block by block, each original under
    /// its translation (03-interleaved.png). Nil draws it as before, whole (frame 4).
    private var pairs: [BilingualPairs.Pair]? {
        SessionTranslation.replyPairs(bubble.displayText, bubble.translation, bilingual: bothShown)
    }

    /// "Show both languages" with a reply drawn whole: the English under the divider (frame 4).
    private var english: String? {
        guard bubble.isFinalized else { return nil }
        return SessionTranslation.replyEnglish(bubble.displayText, bubble.translation, bilingual: bothShown)
    }

    /// Waiting for its translation (2A): streaming while the account translates, or settled in a
    /// translated turn before the server's `translation` event has come.
    private var awaiting: Bool {
        guard bubble.translation == nil else { return false }
        return bubble.isFinalized ? bubble.awaitsTranslation == true : translationActions?.on == true
    }
    // Assistant turns are long-form Markdown — render them as a full-width document on the window
    // background (no bubble), mirroring web's `.chat-assistant`. A tinted panel here would sit
    // gray-on-gray behind the code blocks' own surface and box long content into a narrow column;
    // only the short, conversational user turn keeps a bubble. No extra horizontal inset — the text
    // sits flush with the row's 16pt leading edge, sharing one gutter with the tool-card rail and the
    // status bar / composer below (all at 16pt).
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Group {
                if bubble.isFinalized, let pairs {
                    // Both languages, block by block (03-interleaved.png).
                    InterleavedReplyView(pairs: pairs, tail: tail)
                } else if bubble.isFinalized {
                    MarkdownView(source: SessionTranslation.shownReplyText(bubble.displayText, bubble.translation,
                                                                    flipped: flipped),
                                 tail: english == nil ? tail : nil, reply: true)
                        .equatable()
                } else {
                    StreamingProse(text: bubble.displayText, reply: true)
                }
            }
            .font(.orbitProse)
            .foregroundStyle(Color.transcriptInk)
            // The English greyed until its translation replaces it (2A).
            .opacity(awaiting ? 0.5 : 1)
            .textSelection(.enabled)
            .environment(\.previewOwnerID, bubble.id)
            #if os(macOS)
            // The web's reply sits in 22.5px line boxes, which keep room above its first line and under its last;
            // SwiftUI's line spacing only goes between lines. The 4pt is what that room measures against the
            // web's tool rows, time foot and turn head (parity run 48909308269, board row A8).
            .padding(.vertical, 4)
            #endif
            if !bubble.isFinalized { TypingDots() }
            if let english {
                BilingualEnglishView(english: english, agentLanguage: agentLanguage, collapsible: true, tail: tail)
            }
            if tail == nil {
                TranslationFootView(parts: SessionTranslation.replyFoot(bubble.translation, pending: awaiting, flipped: flipped,
                                                                        bilingual: bilingual, originalHidden: originalHidden, l10n: l10n)) { action in
                    switch action {
                    case .flip: flipped.toggle()
                    case .hideOriginal: originalHidden.toggle()
                    case .retryReply: if let seq = bubble.seq { translationActions?.retryReply(seq) }
                    case .retryTurn, .sendAsWritten, .cancelTurn: break
                    }
                }
            }
            #if os(macOS)
            // The foot of a finished turn under its last reply: copy, and the time it ended (web `TurnFoot`).
            if bubble.isFinalized, let ended = turnFeet[bubble.id].flatMap({ ThinkingSummary.date($0) }) {
                TurnFootView(reply: SessionTranslation.shownReplyText(bubble.displayText, bubble.translation,
                                                                      flipped: flipped),
                             endedAt: ended)
            }
            #endif
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .onHover { inside in
            // Only translated replies show hover-revealed tail controls; skip invalidating
            // untranslated messages as the pointer sweeps across the transcript.
            if bubble.translation != nil || hovering { hovering = inside && bubble.translation != nil }
        }
        #if os(iOS)
        // Simultaneous, so a tap still selects text and opens links in the reply.
        .simultaneousGesture(TapGesture().onEnded { if bilingual { revealed.toggle() } })
        #endif
        // The tail's flip arrives as a link; every other link goes on to whoever opened links before.
        .environment(\.openURL, OpenURLAction { url in
            if url == Self.flipURL {
                flipped.toggle()
            } else if url == Self.hideOriginalURL {
                originalHidden.toggle()
            } else {
                openURL(url)
            }
            return .handled
        })
    }
}

/// The streaming counterpart of `MarkdownView`: renders the *completed* blocks (everything up to the
/// last blank line) as Markdown and keeps the still-growing trailing block as plain text, so a
/// paragraph only snaps into formatted Markdown once it ends — the behaviour requested for the live
/// reply. A code fence or a table still being written is drawn as the block it already is. This
/// bounds the Markdown parse to block *completions* (a few per second) rather than
/// re-parsing the whole message on every ~5Hz stream publish, which is the battery/heat reason the
/// finalized swap in `MarkdownView` had degraded to fully-plain streaming. `splitStreamingMarkdown`
/// loses no character between its parts; the fonts (`orbitProse` ↔ SelectableText `.body`) and
/// `ProseLayout.lineSpacing` match across the two halves, so a block snapping from plain to Markdown
/// doesn't shift the layout. `base`/`ink` thread the iOS selectable-leaf styling like `MarkdownView`.
private struct StreamingProse: View {
    let text: String
    var base: ProseRole = .body
    var ink: ProseInk = .transcript
    /// As `MarkdownView.reply`, so a block that completes lands where it was streamed.
    var reply: Bool = false

    var body: some View {
        let parts = splitStreamingMarkdown(text)
        let (stable, tail, open) = (parts.stable, parts.tail, parts.open)
        #if os(macOS)
        let blockSpacing: CGFloat = reply ? 10 : 12
        #else
        let blockSpacing: CGFloat = 8
        #endif
        VStack(alignment: .leading, spacing: blockSpacing) {
            if !stable.isEmpty {
                // `.equatable()`: the tail grows every ~5Hz publish, so this body re-runs constantly —
                // but the completed prefix only changes when a *new* block completes. Comparing the
                // source string lets SwiftUI skip the whole subtree (no re-parse, and crucially no
                // per-frame TextKit re-measure of the finished prose) until then. This is what keeps
                // progressive streaming off the iPhone battery/heat path the plain degrade avoided.
                MarkdownView(source: String(stable), base: base, ink: ink, reply: reply).equatable()
            }
            if !tail.isEmpty {
                // The newline before a block ends the paragraph; drawn, it would be an empty line.
                Text(open.isEmpty || tail.last != "\n" ? tail : tail.dropLast())
                    .lineSpacing(ProseLayout.lineSpacing)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if !open.isEmpty {
                MarkdownView(source: String(open), base: base, ink: ink, reply: reply).equatable()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct ThinkingView: View {
    @Environment(\.l10n) private var l10n
    let block: ThinkingBlock
    /// Nil until the reader says otherwise: folded, whether the stretch is still being written or
    /// settled (owner, 2026-11-11, docs/mocks/thinking-fold-live — a box of reasoning scrolling at
    /// the tail of every turn was the biggest moving thing on screen and the least read). The row's
    /// running clock says it is working. A tap pins it open, and that pin survives the block
    /// settling underneath it.
    @State private var pinnedOpen: Bool?
    private static let tailAnchor = "thinking-tail"

    private var expanded: Bool { pinnedOpen ?? false }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            row
            if expanded { content }
        }
        // StepsRowView's List rule, same row: animating the fold has SwiftUI interpolating
        // the contents while the UICollectionView behind the List re-measures and animates the
        // same cell — both driving one height, which is the flicker. The fold is instant instead.
        .animation(nil, value: expanded)
    }

    /// The tap row. The fold is driven by hand — chevron, contentShape, onTapGesture — the way
    /// every other foldable row in this List does it (ToolCardView, StepsRowView): the
    /// `DisclosureGroup` this row was before would not collapse on tap on iOS (reported on a
    /// streaming Kimi turn, 2026-10-09).
    private var row: some View {
        HStack(spacing: 7) {
            // Turned, not swapped — see ToolCardView: the two chevron symbols are different sizes.
            Image(systemName: "chevron.right")
                .font(.orbitMeta.weight(.semibold)).foregroundStyle(.tertiary)
                .rotationEffect(.degrees(expanded ? 90 : 0))
            // Ticks once a second only while the stretch is still being written; a settled row's
            // words do not move, and a turn stacks many of them.
            if block.isFinalized {
                rowLabel(Date())
            } else {
                TimelineView(.periodic(from: .now, by: 1)) { context in rowLabel(context.date) }
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
        .onTapGesture { pinnedOpen = !expanded }
    }

    private var content: some View {
        // Same progressive streaming as AssistantBubbleView: completed blocks render as Markdown
        // while the block grows, the trailing partial stays plain (this body only runs while
        // expanded). aside/secondary so the iOS selectable leaves read as the muted "thinking"
        // aside, not the assistant reply; macOS ignores these and keeps the inherited font/colour.
        Group {
            if block.isFinalized {
                MarkdownView(source: block.displayText, base: .aside, ink: .secondary)
                    .equatable()
            } else {
                // While it streams, the reasoning is held to about ten lines that keep
                // themselves at the newest one. Unbounded it pushed the answer — and the tool
                // calls on the way to it — out of a transcript pinned to the tail: DeepSeek
                // writes 23k characters of reasoning per turn at the median, 122k at p90.
                ScrollViewReader { proxy in
                    ScrollView {
                        StreamingProse(text: block.displayText, base: .aside, ink: .secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .id(Self.tailAnchor)
                    }
                    .frame(maxHeight: 160)
                    .onChange(of: block.displayText, initial: true) { _, _ in
                        proxy.scrollTo(Self.tailAnchor, anchor: .bottom)
                    }
                }
            }
        }
        .font(.orbitProseAside).foregroundStyle(.secondary)
        .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
        .environment(\.previewOwnerID, block.id)
    }

    /// What the row says while it is shut. A bare "Thinking" told a reader nothing about whether
    /// opening it was worth it; this states how long the stretch took and how much it came to.
    private func rowLabel(_ now: Date) -> some View {
        Label(rowText(now: now), systemImage: "brain")
            .font(rowLabelFont).foregroundStyle(.secondary)
            .lineLimit(1)
            .monospacedDigit()
    }

    #if os(macOS)
    private var rowLabelFont: Font { .orbitNote }
    #else
    private var rowLabelFont: Font { .orbitLabel }
    #endif

    private func rowText(now: Date) -> String {
        block.isFinalized
            ? ThinkingSummary.settledLabel(chars: block.text.count, blocks: block.blocks,
                                           startedTs: block.startedTs, finishedTs: block.finishedTs,
                                           thinkingMs: block.thinkingMs, l10n: l10n)
            : ThinkingSummary.liveLabel(chars: block.displayText.count, startedTs: block.startedTs, now: now, l10n: l10n)
    }
}

struct TypingDots: View {
    @State private var animating = false
    var body: some View {
        HStack(spacing: 3) {
            ForEach(0..<3) { i in
                Circle().frame(width: 5, height: 5)
                    .opacity(animating ? 1 : 0.3)
                    .animation(.easeInOut(duration: 0.6).repeatForever().delay(Double(i) * 0.2), value: animating)
            }
        }
        .foregroundStyle(.secondary)
        .onAppear { animating = true }
    }
}

/// Tail "the agent is working" indicator, shown from the moment a message is sent until the first
/// token streams in (web's "Waiting for the agent…" note). The same `TypingDots` the streaming
/// reply uses, at the assistant gutter — so the wait reads as continuous, ChatGPT-style feedback
/// (dots → dots beneath the growing reply) instead of an inert page. Gated by
/// `ConsoleModel.showWorkingIndicator`.
struct WorkingIndicatorView: View {
    @Environment(\.l10n) private var l10n

    var body: some View {
        TypingDots()
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.transcriptAgentWorking))
    }
}

/// The head of a turn, under the message that opened it: "Worked for 1m 4s", or, while the turn
/// runs, "Working for 12s" counting up once a second (`TurnHead`; web parity: `TurnHead` in
/// Transcript.tsx).
struct TurnHeadRowView: View {
    @Environment(\.l10n) private var l10n
    /// Only drawn when it has something to say (`TranscriptRows.build`): one with no end yet is the
    /// running turn.
    let line: TurnHeadLine

    var body: some View {
        if line.endTs == nil {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                label(at: context.date)
            }
        } else {
            label(at: Date())
        }
    }

    private func label(at now: Date) -> some View {
        Text(TurnHead.label(line, running: true, now: now, l10n: l10n) ?? "")
            .font(.orbitLabel).monospacedDigit()
            #if os(macOS)
            .foregroundStyle(OrbitTokens.Palette.text3)   // web `.chat-turn-head`: 12 in --text-3
            #else
            .foregroundStyle(.secondary)
            #endif
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// What a message the server refused, or did not answer in time, has while its bubble reads
/// `Not sent`: Retry, the same message under the same key (`ConsoleModel.retryUnsent`), and Put back,
/// its words and files back in the composer (`ConsoleModel.putBackUnsent`).
struct NotSentActions: Equatable {
    let retry: (UserBubble) -> Void
    let putBack: (UserBubble) -> Void
    /// Off while another send is on its way: one at a time.
    let retryEnabled: Bool
    var consoleID: ObjectIdentifier? = nil

    static func == (lhs: NotSentActions, rhs: NotSentActions) -> Bool {
        lhs.consoleID == rhs.consoleID && lhs.retryEnabled == rhs.retryEnabled
    }
}

private struct NotSentActionsKey: EnvironmentKey {
    static let defaultValue: NotSentActions? = nil
}

extension EnvironmentValues {
    /// Set by `TranscriptView`: a `Not sent` bubble's Retry and Put back. Nil where there is no console.
    var notSentActions: NotSentActions? {
        get { self[NotSentActionsKey.self] }
        set { self[NotSentActionsKey.self] = newValue }
    }
}

#if os(macOS)
/// The foot of a finished turn (board docs/mocks/macos-web-alignment, session row "Timestamps and copy"; web
/// `TurnFoot`): under the turn's last reply, a copy button that hands back that reply as written, and the time the
/// turn ended — a clock time today, the day before it otherwise. Drawn at rest, as the web's is: it is also what
/// marks where one turn ends.
struct TurnFootView: View {
    @Environment(\.l10n) private var l10n
    let reply: String
    let endedAt: Date
    @State private var copied = false

    var body: some View {
        HStack(spacing: 6) {
            Button {
                PlatformPasteboard.copyString(reply)
                copied = true
                Task { @MainActor in
                    try? await Task.sleep(nanoseconds: 1_600_000_000)
                    copied = false
                }
            } label: {
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                    .font(.orbitMeta)
                    .frame(width: 20, height: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .focusEffectDisabled()
            .help(l10n.t(copied ? OrbitL10n.Sessions.transcriptCopied : OrbitL10n.Sessions.transcriptCopyReply))
            .accessibilityLabel(l10n.t(copied ? OrbitL10n.Sessions.transcriptCopied : OrbitL10n.Sessions.transcriptCopyReply))
            Text(Self.clock(endedAt, l10n: l10n))
                .font(.orbitMeta)
        }
        .foregroundStyle(OrbitTokens.Palette.text3)
        .padding(.leading, -4)
        .padding(.top, 2)
        .padding(.bottom, 16)
    }

    /// "3:51 AM" today; "Mon, Nov 30, 3:51 AM" before (web `formatClock`).
    static func clock(_ at: Date, now: Date = Date(), l10n: OrbitL10n) -> String {
        let english = l10n.language == .en
        let time = english ? at.formatted(date: .omitted, time: .shortened) : l10n.formatTime(at)
        guard !Calendar.current.isDate(at, inSameDayAs: now) else { return time }
        guard english else { return "\(l10n.formatDate(at, template: "MMMdEEE")) \(time)" }
        return "\(at.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())), \(time)"
    }
}

/// When each finished turn ended, keyed by the id of the turn's last reply: the reply a turn foot hangs under.
enum TurnFoot {
    /// Each `turn_end` with a time is given to the last finalized reply between it and the turn end before it.
    static func feet(_ items: [TranscriptItem], ends: [TurnEndMark]) -> [String: String] {
        let replies: [(id: String, seq: Int)] = items.compactMap { item in
            guard case .assistant(let bubble) = item, bubble.isFinalized, let seq = bubble.seq else { return nil }
            return (bubble.id, seq)
        }.sorted { $0.seq < $1.seq }
        var feet: [String: String] = [:]
        var next = 0
        for end in ends.sorted(by: { $0.seq < $1.seq }) {
            var last: String?
            while next < replies.count, replies[next].seq < end.seq {
                last = replies[next].id
                next += 1
            }
            if let last, let ts = end.ts { feet[last] = ts }
        }
        return feet
    }
}

private struct TurnFeetKey: EnvironmentKey {
    static let defaultValue: [String: String] = [:]
}

extension EnvironmentValues {
    var turnFeet: [String: String] {
        get { self[TurnFeetKey.self] }
        set { self[TurnFeetKey.self] = newValue }
    }
}
#endif

/// The message a Feishu reply answers, at the top of the reply's bubble (web `RepliedToQuote`): two lines, and a
/// press shows the rest.
private struct RepliedToQuoteView: View {
    @Environment(\.l10n) private var l10n
    let text: String
    @State private var expanded = false

    var body: some View {
        Button { expanded.toggle() } label: {
            VStack(alignment: .leading, spacing: 1) {
                Text(RepliedTo.heading(l10n)).font(.orbitMeta).foregroundStyle(.tertiary)
                Text(text).font(.orbitLabel).foregroundStyle(.secondary)
                    .lineLimit(expanded ? nil : 2)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.leading, 12)
            .overlay(alignment: .leading) { Rectangle().fill(.tint.opacity(0.35)).frame(width: 3) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
