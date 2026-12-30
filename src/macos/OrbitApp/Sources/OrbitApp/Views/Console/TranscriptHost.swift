import SwiftUI
import OrbitKit

// What a console's transcript asks the view around it for: the values its rows read, and the sheets its cards open.
// One modifier, so every view that hosts a transcript gives it the same — the session page (`ConsoleView`, over the
// transcript and its composer band, whose background tray draws tool cards too) and the panels (a
// schedule's run, a wiki, Drive or Scheduled chat). Before it, each built its own list and the panels' fell behind.

extension View {
    /// The transcript's environment and sheets for `console` (see `TranscriptHost`).
    func transcriptHost(_ console: ConsoleModel) -> some View {
        modifier(TranscriptHost(console: console))
    }
}

/// Whether a card's review sheet is open over the transcript: it keeps its place rather than following the tail.
private struct TranscriptReviewingCardKey: EnvironmentKey {
    static let defaultValue = false
}

/// The pixel size of every image attachment the transcript's events state, by id (`ConsoleModel.imageSizes`): what a
/// picture's placeholder takes while its bytes load. Empty outside a console, where placeholders keep their fixed size.
private struct AttachmentImageSizesKey: EnvironmentKey {
    static let defaultValue: [String: ImageSize] = [:]
}

extension EnvironmentValues {
    var transcriptReviewingCard: Bool {
        get { self[TranscriptReviewingCardKey.self] }
        set { self[TranscriptReviewingCardKey.self] = newValue }
    }

    var attachmentImageSizes: [String: ImageSize] {
        get { self[AttachmentImageSizesKey.self] }
        set { self[AttachmentImageSizesKey.self] = newValue }
    }
}

/// Its state lives here, outside the transcript's `List`, for the reason each sheet says: a recycled row cannot
/// dismiss what it opened. The chain keeps the session page's order: a sheet sees only what is applied after it.
private struct TranscriptHost: ViewModifier {
    let console: ConsoleModel
    @Environment(AppModel.self) private var appModel
    /// A wide shell: a task this conversation opens opens over it, not in the Tasks section
    /// (owner decision 2026-11-12).
    @Environment(\.opensTasksOverPage) private var opensTasksOverPage
    /// A phone: a task link in plain `Text` pushes over the conversation rather than switching tabs.
    @Environment(\.opensPagesOverConsole) private var opensPagesOverConsole
    /// The transcript's one full-screen image viewer (see `SessionImagePreview`): the image it's open
    /// on, and the pages it was opened over.
    @Namespace private var imagePreviewNS
    @State private var imagePreviewTarget: ImagePreviewTarget?
    @State private var imagePreviewPages: [PreviewImage] = []
    @State private var fetchedToolImages = FetchedToolImages()
    @State private var promotionReview: PromotionReviewTarget?
    @State private var promotionReceipt: PromotionReceiptTarget?
    @State private var ownerAnswerTold: OwnerAnswerTold?
    @State private var coordinatorDeliveryTold: CoordinatorDeliveryTold?
    @State private var approvalReview: ApprovalReviewTarget?
    @State private var evidenceFiles: EvidenceFilesTarget?
    @State private var filePreview: TextFilePreviewTarget?
    @State private var approvalReviewDrafts = ApprovalReviewDrafts()

    // Split in four so no one expression is the whole chain: a chain this long timed out the type-checker.
    func body(content: Content) -> some View {
        files(reviews(records(values(content))))
            // The owner requests this conversation filed, each drawn where it was asked.
            .onChange(of: appModel.ownerRequests?.forSession(console.sessionID), initial: true) { _, requests in
                console.adoptOwnerRequests(requests ?? [])
            }
            .task(id: console.sessionID) {
                await appModel.ensureOwnerRequestsLoaded(for: console.sessionID)
            }
            // A host reused for another session (a schedule's pane picking another run) closes what the last one opened.
            .onChange(of: console.sessionID) { _, _ in
                promotionReview = nil
                promotionReceipt = nil
                ownerAnswerTold = nil
                coordinatorDeliveryTold = nil
                approvalReview = nil
                evidenceFiles = nil
                filePreview = nil
                approvalReviewDrafts = ApprovalReviewDrafts()
                imagePreviewTarget = nil
                imagePreviewPages = []
                fetchedToolImages.byCard.removeAll()
            }
    }

    private func values<V: View>(_ view: V) -> some View {
        view
            // Image cache for user-turn attachments, read by `UserBubbleView` down the tree.
            .environment(console.attachments)
            // The sizes its events state for those images, so a picture's placeholder is its final box.
            .environment(\.attachmentImageSizes, console.imageSizes)
            // The tasks this conversation filed, which a watch's wake line names its targets by.
            .environment(console.createdTasks)
            // One full-screen viewer for the whole transcript: a thumbnail anywhere in it opens here
            // and pages across every image in the session, in transcript order (web parity).
            .environment(\.sessionImagePreview, sessionImagePreview)
            // The workspace's background agents and workflows, for the cards that draw them.
            .environment(\.taskActivity, taskActivity)
            // Settings › Translation: an answered question keeps the language its card was in, and a translated
            // message's foot can do what frames 4–6 say (see `TranslationViews`).
            .environment(\.questionTranslations, console.questionTranslations)
            .environment(\.translationActions, translationActions)
            .environment(\.transcriptReviewingCard, approvalReview != nil || promotionReview != nil)
            // A task link in this conversation — prose on the Mac, a card's own button —
            // opens over the conversation on a wide shell (owner decision 2026-11-12). With
            // the flag false (every phone) this is the app's own door, word for word.
            .environment(\.openURL, OpenURLAction { [console] url in
                if appModel.openHtmlPreviewLink(url, sessionID: console.sessionID) { return .handled }
                return appModel.openOrbitLink(url, overConsole: opensPagesOverConsole, overPage: opensTasksOverPage) ? .handled : .leaving(url)
            })
            // A landing card under its call says whether it waits on the owner, for the capsule.
            .environment(\.landingCardWaits, EquatableAction(id: ObjectIdentifier(console)) { [console] report in
                console.noteLandingCard(report.0, waitsOnOwner: report.1)
            })
    }

    private func records<V: View>(_ view: V) -> some View {
        view
            .environment(\.openPromotionReview, EquatableAction(id: ObjectIdentifier(console)) { promotionID in
                promotionReview = PromotionReviewTarget(id: promotionID)
            })
            .sheet(item: $promotionReview) { target in
                #if os(macOS)
                PromotionReviewSheet(source: console, promotionID: target.id, askReason: console.promotionAskReason,
                                     onLetAgentPush: console.projectID.map { id in
                                         { appModel.openProjectFromConversation(id, overConsole: opensPagesOverConsole) }
                                     },
                                     onChat: { console.startPromotionReply($0, item: $1) },
                                     onSeeException: { console.revealItem($0.itemId) })
                #else
                PromotionReviewSheet(source: console, promotionID: target.id)
                #endif
            }
            .environment(\.openPromotionReceipt, EquatableAction(id: ObjectIdentifier(console)) { promotion in
                promotionReceipt = PromotionReceiptTarget(promotion: promotion)
            })
            .sheet(item: $promotionReceipt) { target in
                PromotionReceiptSheet(promotion: target.promotion)
            }
            // The words an answer's line stands for (`OwnerAnswerLineView`), hosted here for the
            // reason the receipt is: a recycled row cannot dismiss it.
            .environment(\.openOwnerAnswer, EquatableAction(id: ObjectIdentifier(console)) { told in
                ownerAnswerTold = told
            })
            .sheet(item: $ownerAnswerTold) { told in
                OwnerAnswerSheet(told: told)
            }
            // And the words a fact told to this session stands for (`CoordinatorDeliveryLineView`).
            .environment(\.openCoordinatorDelivery, EquatableAction(id: ObjectIdentifier(console)) { told in
                coordinatorDeliveryTold = told
            })
            .sheet(item: $coordinatorDeliveryTold) { told in
                CoordinatorDeliverySheet(told: told)
            }
    }

    private func reviews<V: View>(_ view: V) -> some View {
        view
            .environment(approvalReviewDrafts)
            .environment(\.openApprovalReview, EquatableAction(id: ObjectIdentifier(console)) { target in
                approvalReview = target
            })
            .sheet(item: $approvalReview) { target in
                ApprovalReviewSheet(console: console, target: target)
                    .environment(approvalReviewDrafts)
            }
            // What a card's file area opens, here for the reason the receipt's sheet is.
            .environment(\.openEvidenceFiles, EquatableAction(id: ObjectIdentifier(console)) { target in
                evidenceFiles = target
            })
            .sheet(item: $evidenceFiles) { target in
                EvidenceFilesPage(console: console, target: target)
            }
    }

    private func files<V: View>(_ view: V) -> some View {
        let sessionPreview = sessionImagePreview
        return view
            // The viewer is presented out here, past the environment `values` gives, so the file carries its session.
            .environment(\.openTextFilePreview, EquatableAction(id: ObjectIdentifier(console)) { target in
                var target = target
                target.sessionPreview = sessionPreview
                filePreview = target
            })
            .textFilePreview($filePreview, app: appModel)
            .imagePreview($imagePreviewTarget, images: imagePreviewPages, ns: imagePreviewNS,
                          store: console.attachments)
    }

    /// Read through the observed model, so an Agent or Workflow card re-renders when the progress,
    /// the tray or a sub-agent's list moves — and no other row does.
    private var taskActivity: TaskActivityLookup {
        let console = console
        return TaskActivityLookup(
            consoleID: ObjectIdentifier(console),
            progress: { console.state.taskProgress[$0] },
            isRunning: { id in console.state.background.contains { $0.id == id && $0.status == "running" } },
            subagentItems: { console.state.subagentItems[$0] ?? [] },
            subagentRun: { console.subagentRuns[$0] },
            workflowRun: { console.workflowRuns[$0] },
            workflows: { Array(console.workflowRuns.values) },
            reveal: { console.revealAgent($0) },
            parentEngine: appModel.session(id: console.sessionID)?.engine,
            fullPayload: { await console.fullPayload(seq: $0) })
    }

    private var translationActions: TranslationActions {
        let console = console
        let user = appModel.user
        return TranslationActions(
            on: SessionTranslation.isOn(user),
            bilingual: SessionTranslation.bilingual(user?.preferences),
            agentLanguage: SessionTranslation.agentLanguage(user?.preferences),
            retryTurn: { id in Task { await console.retryTurnTranslation(id) } },
            sendAsWritten: { id in Task { await console.sendTurnAsWritten(id) } },
            cancelTurn: { bubble in Task { await console.cancelUntranslated(bubble) } },
            retryReply: { seq in Task { await console.retryReplyTranslation(seq) } },
            consoleID: ObjectIdentifier(console))
    }

    /// Gathers the session's pages when a thumbnail is tapped — never while the transcript renders or
    /// streams — and opens the viewer on the tapped one.
    private var sessionImagePreview: SessionImagePreview {
        let console = console
        let fetched = fetchedToolImages
        return SessionImagePreview(
            consoleID: ObjectIdentifier(console),
            sessionID: console.sessionID,
            ns: imagePreviewNS,
            open: { key, fallback, fallbackIndex in
                let pages = SessionPreviewImages
                    .collect(console.state.items,
                             isAttachmentImage: { console.attachments.image(for: $0) != nil }) {
                        fetched.byCard[$0.id] ?? $0.resultImages
                    }
                    .compactMap { PreviewImage($0) }
                if let index = pages.firstIndex(where: { $0.id == key }) {
                    imagePreviewPages = pages
                    imagePreviewTarget = ImagePreviewTarget(index: index, id: key)
                } else if fallback.indices.contains(fallbackIndex) {
                    imagePreviewPages = fallback
                    imagePreviewTarget = ImagePreviewTarget(index: fallbackIndex, id: key)
                }
            },
            rememberToolImages: { cardID, images in fetched.byCard[cardID] = images },
            toolImages: { fetched.byCard[$0] })
    }

    /// Screenshot bytes that open tool cards fetched back, by card. A reference, not state: filling it
    /// needn't re-render the console, only be there when the viewer next gathers its pages — and for a
    /// card the List has since recycled, to be there in the first place (see `ToolCardView.images`).
    private final class FetchedToolImages {
        var byCard: [String: [Data]] = [:]
    }
}
