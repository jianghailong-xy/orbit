import SwiftUI
import OrbitKit
#if os(iOS)
import UIKit
#endif

/// Stores an address, so the review continues to read live state after its transcript row moves.
enum ApprovalReviewTarget: Identifiable {
    case approval(id: String)
    case delivered(DeliveredDecisionCard)

    var id: String {
        switch self {
        case .approval(let id): return "approval-\(id)"
        case .delivered(let card): return card.id
        }
    }
}

private struct OpenApprovalReviewKey: EnvironmentKey {
    static let defaultValue = EquatableAction<ApprovalReviewTarget>(id: "default") { _ in }
}

private struct ApprovalReviewTargetKey: EnvironmentKey {
    static let defaultValue: ApprovalReviewTarget? = nil
}

private struct InApprovalReviewKey: EnvironmentKey {
    static let defaultValue = false
}

private struct DismissApprovalReviewKey: EnvironmentKey {
    static let defaultValue: () -> Void = {}
}

/// A card answered in THIS review, drawn as its record: the title the sheet takes, the line where
/// its buttons were, and what the card needs to show the answer it was given.
struct ReviewRecord {
    let title: String
    let footer: ReviewRecordFooter
    /// The labels an AskUserQuestion sent, by question — what its record ticks.
    var answers: [String: [String]]? = nil
    /// Dimmed, so the record does not read as something still to press. A question's record is
    /// not: it greys what was not picked instead, the coordinator question's way.
    var dimsContent = true
}

private struct ReviewRecordKey: EnvironmentKey {
    static let defaultValue: ReviewRecord? = nil
}

extension EnvironmentValues {
    var openApprovalReview: EquatableAction<ApprovalReviewTarget> {
        get { self[OpenApprovalReviewKey.self] }
        set { self[OpenApprovalReviewKey.self] = newValue }
    }

    var approvalReviewTarget: ApprovalReviewTarget? {
        get { self[ApprovalReviewTargetKey.self] }
        set { self[ApprovalReviewTargetKey.self] = newValue }
    }

    var inApprovalReview: Bool {
        get { self[InApprovalReviewKey.self] }
        set { self[InApprovalReviewKey.self] = newValue }
    }

    var dismissApprovalReview: () -> Void {
        get { self[DismissApprovalReviewKey.self] }
        set { self[DismissApprovalReviewKey.self] = newValue }
    }

    /// Set on a card the review answered: the card draws itself as its record, read-only.
    var reviewRecord: ReviewRecord? {
        get { self[ReviewRecordKey.self] }
        set { self[ReviewRecordKey.self] = newValue }
    }
}

/// One compact transcript preview and a scrolling review with its decisions always in reach.
struct ApprovalReviewLayout<Content: View, Actions: View>: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.inApprovalReview) private var inReview
    @Environment(\.dismissApprovalReview) private var dismissReview
    @Environment(\.reviewRecord) private var record
    @Environment(\.approvalReviewTarget) private var target
    @Environment(\.openApprovalReview) private var openReview
    @Environment(\.cardAnswerer) private var answerer
    let title: String
    let subtitle: String?
    let symbol: String
    let tone: Color
    let summary: String
    let dimmed: Bool
    /// The card's edge drawn solid and heavier (`approvalChrome`'s `emphasized`).
    let emphasized: Bool
    let badge: String?
    /// The review drawn as a grouped page: cards on the grouped backdrop. The batch card's review
    /// draws its content as cards, and the other reviews keep the plain sheet they were built on.
    let grouped: Bool
    /// The card drawn whole in the Mac's conversation, as web's desktop draws it; nil keeps the preview.
    let mac: MacCardFace?
    private let content: Content
    private let actions: Actions

    init(title: String, subtitle: String? = nil, symbol: String, tone: Color, summary: String,
         dimmed: Bool = false, emphasized: Bool = false, badge: String? = nil, grouped: Bool = false, mac: MacCardFace? = nil,
         @ViewBuilder content: () -> Content, @ViewBuilder actions: () -> Actions) {
        self.title = title
        self.subtitle = subtitle
        self.symbol = symbol
        self.tone = tone
        self.summary = summary
        self.dimmed = dimmed
        self.emphasized = emphasized
        self.badge = badge
        self.grouped = grouped
        self.mac = mac
        self.content = content()
        self.actions = actions()
    }

    var body: some View {
        #if os(macOS)
        if let mac, !inReview {
            MacAskCard(title: title, face: mac, dimmed: dimmed) { content } actions: { actions }
        } else {
            layout
        }
        #else
        layout
        #endif
    }

    @ViewBuilder private var layout: some View {
        if inReview {
            ScrollView {
                VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                    if let badge {
                        Text(badge).font(.orbitLabel.weight(.semibold)).foregroundStyle(tone)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    content
                }
                .opacity(record?.dimsContent == true ? 0.6 : 1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
            }
            .background {
                if grouped { Color.reviewBackdrop.ignoresSafeArea() }
            }
            .scrollDismissesKeyboard(.interactively)
            #if os(macOS)
            // The sheet's own header, as web's dialog has: the card's title with a plain ✕ at its
            // right, in place of the window's title bar and the filled ✕ bar under the footer
            // (board docs/mocks/macos-question-card, ③).
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                    HStack(spacing: 8) {
                        ApprovalHeader(symbol: symbol, title: record?.title ?? title, tone: tone)
                        Spacer(minLength: 8)
                        Button(l10n.t(OrbitL10n.Common.close), systemImage: "xmark") { dismissReview() }
                            .labelStyle(.iconOnly)
                            .buttonStyle(.borderless)
                            .keyboardShortcut(.cancelAction)
                    }
                    .padding(.horizontal).padding(.vertical, 12)
                    Divider()
                }
                .background(.bar)
            }
            .toolbar(.hidden, for: .windowToolbar)
            .preference(key: ApprovalReviewOwnHeaderKey.self, value: true)
            #endif
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(alignment: ApprovalMetrics.footerAlignment, spacing: ApprovalMetrics.spacing) {
                    Divider()
                    // Answered here: where the buttons were, who answered and when.
                    if let record {
                        ReviewRecordFooterView(footer: record.footer)
                    } else {
                        CardAnswer { actions }
                    }
                }
                .padding(.horizontal).padding(.bottom)
                .background(.bar)
            }
            .navigationTitle(record?.title ?? title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let subtitle, !subtitle.isEmpty {
                    ToolbarItem(placement: .principal) {
                        VStack(spacing: 1) {
                            Text(record?.title ?? title)
                                .font(.orbitSubtext.weight(.semibold))
                                .lineLimit(1)
                            Text(subtitle)
                                .font(.orbitMeta)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }
                }
            }
            #endif
        } else if let target {
            Button { openReview(target) } label: {
                VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                    ApprovalHeader(symbol: symbol, title: title, tone: tone, badge: badge)
                    Text(summary)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .lineLimit(3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let answerer { AnswersToStrip(answerer: answerer) }
                    Divider()
                    HStack {
                        Text(l10n.t(dimmed || answerer != nil ? OrbitL10n.Sessions.approvalCoordinatorViewDetails
                                           : OrbitL10n.Sessions.approvalViewAndAct))
                        Spacer(minLength: 8)
                        Image(systemName: "chevron.right")
                    }
                    .font(.orbitLabel.weight(.semibold)).foregroundStyle(Color.accentColor)
                }
                .approvalChrome(tone, dimmed: dimmed, emphasized: emphasized)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        } else {
            // The shared start form also appears directly on the project page.
            VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                ApprovalHeader(symbol: symbol, title: title, tone: tone, badge: badge)
                content
                CardAnswer { actions }
            }
            .approvalChrome(tone, dimmed: dimmed, emphasized: emphasized)
        }
    }
}

/// The beat between the press and the door's answer: the card is optimistically gone, and nothing
/// is decided yet. A state of its own rather than the fallback below, because the answer has NOT
/// gone away — it is on its way, and a refusal has to leave the reader here with the card back.
private struct ApprovalAnswerUnderWay: View {
    @Environment(\.l10n) private var l10n

    var body: some View {
        VStack(spacing: 10) {
            ProgressView()
            Text(l10n.t(OrbitL10n.Sessions.approvalSending))
                .font(.orbitProse).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding()
        .navigationTitle(l10n.t(OrbitL10n.Sessions.approvalSendingTitle))
    }
}

/// Where a review's buttons were, once its own answer was taken: who answered and when, then what
/// became of it — the coordinator question's record footer, for every card (`ReviewRecords`).
struct ReviewRecordFooterView: View {
    let footer: ReviewRecordFooter

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: symbol).foregroundStyle(footer.mark == .done ? Color.green : Color.secondary)
                Text(footer.line).font(.orbitProse.weight(.semibold))
            }
            if let detail = footer.detail {
                Text(detail)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .padding(.leading, 22)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var symbol: String {
        switch footer.mark {
        case .done:     return "checkmark.circle.fill"
        case .keptOpen: return "arrow.uturn.backward.circle.fill"
        case .refused:  return "xmark.circle.fill"
        }
    }
}

/// A card this window answered whose record it has no copy of: nothing to show, so the sheet leaves
/// at once. Every card the review presses keeps one, so this is a guard, not a path.
private struct ReviewAnswered: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Color.clear.task { dismiss() }
    }
}

/// The review's ✕, on its first page and on every page pushed onto it. On iOS it sits where the
/// share sheet's Done does (`.topBarTrailing`): iOS 26 draws `.confirmationAction` as the prominent
/// filled button, which made a second blue yes beside the card's own. The Mac draws that placement
/// plainly, so it keeps it.
struct ApprovalReviewCloseButton: ToolbarContent {
    @Environment(\.l10n) private var l10n
    let close: () -> Void

    var body: some ToolbarContent {
        #if os(iOS)
        ToolbarItem(placement: .topBarTrailing) {
            Button(l10n.t(OrbitL10n.Common.close), systemImage: "xmark", action: close)
                .labelStyle(.iconOnly)
        }
        #else
        ToolbarItem(placement: .confirmationAction) {
            Button(l10n.t(OrbitL10n.Common.close), systemImage: "xmark", action: close)
                .labelStyle(.iconOnly)
        }
        #endif
    }
}

/// Set by a review page that draws its own header and ✕ (`ApprovalReviewLayout` on macOS), so the
/// sheet adds no toolbar ✕ of its own.
struct ApprovalReviewOwnHeaderKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

/// Presented by ConsoleView, outside the transcript's recyclable rows.
struct ApprovalReviewSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    let console: ConsoleModel
    let target: ApprovalReviewTarget
    @State private var reviewStatusMessage: String?
    @State private var evidenceFiles: EvidenceFilesTarget?
    /// A crossing batch stays in the conversation once answered, so its record can be opened again:
    /// whether it was already answered here when this sheet opened, which is not a press to confirm.
    #if os(macOS)
    /// The page on show draws its own header and ✕ (`ApprovalReviewOwnHeaderKey`).
    @State private var ownHeader = false
    #endif

    /// Whether a press in THIS window answered what the sheet shows, which is what takes the sheet
    /// away. Neither a request that went away underneath the reader nor a record opened from the
    /// conversation to be read has a press to confirm, so both stay until they are closed.
    private var answeredHere: Bool {
        switch target {
        case .approval(let id):
            if case .sent = console.approvalAnswers[id] { return true }
            return false
        case .delivered(let card):
            if case .coordinatorQuestion(let itemID) = card.kind {
                return console.questionsAnsweredHere.contains(itemID)
            }
            return console.answeredHere(card)
        }
    }

    var body: some View {
        NavigationStack {
            Group {
                switch target {
                case .approval(let id):
                    if let approval = console.state.pendingApprovals.first(where: { $0.id == id }) {
                        ApprovalCard(console: console, approval: approval)
                    } else if let answer = console.approvalAnswers[id] {
                        // Gone because the reader answered it. The fallback below is for the OTHER
                        // way a request goes away, and saying it here would read the reader's own
                        // press back to them as somebody else's news.
                        switch answer {
                        case .sending: ApprovalAnswerUnderWay()
                        // The card as it was asked, as its record: the answer it was given ticked,
                        // and who gave it where its buttons were.
                        case .sent(let answered):
                            ApprovalCard(console: console, approval: answered.approval)
                                .environment(\.reviewRecord, answered.record(l10n))
                        }
                    } else {
                        Text(l10n.t(OrbitL10n.Sessions.approvalRequestNotWaiting))
                            .font(.orbitProse).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .padding()
                            .navigationTitle(l10n.t(OrbitL10n.Sessions.approvalRequestClosed))
                    }
                case .delivered(let card):
                    if console.answeredHere(card) {
                        // Closed HERE (`close(_:)`): the card as it was asked, as its record. The
                        // live card would read its own answer back as somebody else's.
                        if let answered = console.answeredDecision(card) {
                            AnsweredDecisionView(console: console, answered: answered)
                        } else {
                            ReviewAnswered()
                        }
                    } else {
                        DeliveredDecisionCardView(console: console, card: card)
                    }
                }
            }
            .environment(\.inApprovalReview, true)
            .environment(\.dismissApprovalReview, { dismiss() })
            // Over this sheet rather than the console's: a view presents one sheet at a time.
            .environment(\.openEvidenceFiles, EquatableAction(id: ObjectIdentifier(console)) { evidenceFiles = $0 })
            .sheet(item: $evidenceFiles) { target in
                EvidenceFilesPage(console: console, target: target)
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                if let reviewStatusMessage {
                    Text(reviewStatusMessage)
                        .font(.orbitLabel).foregroundStyle(.orange).lineLimit(4)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding()
                        .background(.bar)
                }
            }
            // Existing composer notices do not belong to a newly opened review. New failures
            // must remain visible here even if an optimistic answer briefly removed its card.
            .onChange(of: console.statusMessageRevision) { _, _ in
                reviewStatusMessage = console.statusMessage
            }
            #if os(macOS)
            // A page that draws its own header holds its Close (`StartProjectCard`, and every
            // `ApprovalReviewLayout`), so the sheet adds no ✕ bar under the footer; the pages
            // without one (a record, "Request closed") keep it.
            .toolbar { if !isStartReview && !ownHeader { ApprovalReviewCloseButton { dismiss() } } }
            .onPreferenceChange(ApprovalReviewOwnHeaderKey.self) { ownHeader = $0 }
            #else
            .toolbar { ApprovalReviewCloseButton { dismiss() } }
            #endif
        }
        // A sheet sits outside the transcript's environment, and a card's Markdown file link or image requires
        // the store (TestFlight 0.1.261 (18940), 2026-12-05). On the stack, so its pushed pages and the evidence
        // sheet above have it too.
        .environment(console.attachments)
        // A file opens over this sheet: the transcript's own viewer is under it.
        .environment(\.openTextFilePreview, nil)
        .task {
            await console.refreshRulerQuestions(force: true)
            await console.refreshOwnerConfirmation()
        }
        // The record confirms the press, and then the sheet gets out of the way (the owner's call of
        // 2026-11-02). Long enough to see what was ticked, short enough not to be a thing to dismiss.
        // The ✕ stays live throughout, and a sheet closed by hand cancels this with the view.
        .task(id: answeredHere) {
            guard answeredHere else { return }
            try? await Task.sleep(for: .seconds(2))
            if !Task.isCancelled { dismiss() }
        }
        #if os(iOS)
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        #else
        .frame(minWidth: 520, minHeight: 560)
        #endif
        .startReviewSheetSizing(isStartReview)
    }

    /// Whether the sheet holds "Start this project?", whose layout its width chooses.
    private var isStartReview: Bool {
        if case .delivered(let card) = target, case .startProject = card.kind { return true }
        return false
    }
}

extension View {
    /// iPadOS: the start review's sheet sized over the window it is presented in
    /// (`StartProject.reviewSheetSize`) — page-style where that reaches the wide layout, an iPad in
    /// landscape; form-style otherwise — so that the layout the review takes is its own measured
    /// width's to say (docs/design/start-card-system.md, sections 3 and 8). A window without regular
    /// room both ways (a phone, a narrow split) keeps the system's sheet. macOS: the sheet opens at
    /// that same size over its parent window (up to 1320 x 820), and stays resizable.
    @ViewBuilder
    func startReviewSheetSizing(_ applies: Bool = true) -> some View {
        #if os(iOS)
        if applies { modifier(StartReviewSheetSizing()) } else { self }
        #else
        if applies { modifier(StartReviewSheetSizingMac()) } else { self }
        #endif
    }
}

#if os(macOS)
/// A SwiftUI sheet on macOS sizes its window itself on every layout: by default to the content's
/// minimum width (here 520, the compact layout), not resizable, and undoing any size set on the
/// window. `.presentationSizing(.fitted)` (macOS 15) opens it at the content's ideal size instead
/// and leaves it resizable down to that minimum, but reads that ideal only at its first layout —
/// so the parent window is read as the sheet is built, not once it is on screen.
private struct StartReviewSheetSizingMac: ViewModifier {
    /// The window the sheet opens over: the key one, or with none key (the app not frontmost) the
    /// frontmost ordinary window.
    @State private var parent: CGSize = (NSApp.keyWindow ?? NSApp.mainWindow
        ?? NSApp.orderedWindows.first { $0.isVisible && $0.sheetParent == nil })?.frame.size ?? .zero

    @ViewBuilder
    func body(content: Content) -> some View {
        let size = StartProject.reviewSheetSize(windowWidth: Double(parent.width),
                                                windowHeight: Double(parent.height))
        let width = size.map { CGFloat($0.width) } ?? max(520, parent.width - 2 * CGFloat(StartProject.reviewSheetMargin))
        let height = size.map { CGFloat(min($0.height, StartProject.reviewSheetMaxHeight)) }
            ?? max(560, parent.height - 2 * CGFloat(StartProject.reviewSheetMargin))
        if #available(macOS 15.0, *) {
            content
                .frame(minWidth: 520, idealWidth: parent == .zero ? nil : width, maxWidth: .infinity,
                       minHeight: 560, idealHeight: parent == .zero ? nil : height, maxHeight: .infinity)
                .background(SheetHeightLimit(height: parent == .zero ? 0 : height))
                .presentationSizing(.fitted)
        } else {
            // macOS 14 has no fitted sizing: the sheet takes its minimum, so that is its opening size.
            content
                .frame(minWidth: parent == .zero ? 520 : width, maxWidth: .infinity,
                       minHeight: parent == .zero ? 560 : height, maxHeight: .infinity)
        }
    }
}

/// The sheet's own window bar — its Close while the card loads — is measured into the fitted height,
/// and the window keeps that height once the card's one header hides the bar: then, with the bar
/// gone, the sheet is brought back to the height its window allows. Once, and never after the owner
/// has resized it by hand, so a sheet stays as they leave it.
private struct SheetHeightLimit: NSViewRepresentable {
    let height: CGFloat

    final class Keeper: NSView {
        var height: CGFloat = 0
        private var settled = false

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            settle()
        }

        override func setFrameSize(_ size: NSSize) {
            super.setFrameSize(size)
            settle()
        }

        func settle() {
            guard !settled, height > 0, let window, window.sheetParent != nil else { return }
            if window.inLiveResize { settled = true; return }
            guard window.toolbar?.isVisible != true, window.frame.height > height + 0.5 else { return }
            settled = true
            var frame = window.frame
            frame.origin.y += frame.height - height
            frame.size.height = height
            DispatchQueue.main.async { window.setFrame(frame, display: true) }
        }
    }

    func makeNSView(context: Context) -> Keeper { Keeper() }
    func updateNSView(_ view: Keeper, context: Context) {
        view.height = height
        view.settle()
    }
}
#endif

#if os(iOS)
private struct StartReviewSheetSizing: ViewModifier {
    /// The window as the sheet last saw it; until then, the key window's.
    @State private var window: WindowRoom?

    func body(content: Content) -> some View {
        let room = window ?? WindowRoom.key
        sized(content, room)
            .background(WindowRoomReader { window = $0 })
    }

    @ViewBuilder
    private func sized(_ content: Content, _ room: WindowRoom) -> some View {
        if #available(iOS 18.0, *), room.regular,
           let size = StartProject.reviewSheetSize(windowWidth: Double(room.size.width),
                                                   windowHeight: Double(room.size.height)) {
            // Its ideal size, which a fitted sheet takes and the review then fills.
            content
                .frame(idealWidth: CGFloat(size.width), idealHeight: CGFloat(size.height))
                .presentationSizing(.fitted)
        } else {
            content
        }
    }
}

/// A window's size, and whether it is regular both ways (an iPad's, or a wide enough split of one).
struct WindowRoom: Equatable {
    var size: CGSize
    var regular: Bool

    init(_ window: UIWindow?) {
        size = window?.bounds.size ?? .zero
        regular = window?.traitCollection.horizontalSizeClass == .regular
            && window?.traitCollection.verticalSizeClass == .regular
    }

    @MainActor static var key: WindowRoom {
        WindowRoom(UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first(where: \.isKeyWindow))
    }
}

/// Says the window the sheet is in each time it lays out, which a turn of the device or a resized
/// window makes it do.
struct WindowRoomReader: UIViewRepresentable {
    let onChange: (WindowRoom) -> Void

    func makeUIView(context: Context) -> Reader {
        let view = Reader()
        view.isUserInteractionEnabled = false
        view.onChange = onChange
        return view
    }

    func updateUIView(_ view: Reader, context: Context) {
        view.onChange = onChange
    }

    final class Reader: UIView {
        var onChange: ((WindowRoom) -> Void)?
        private var last: WindowRoom?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            report()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            report()
        }

        private func report() {
            guard let window else { return }
            let room = WindowRoom(window)
            guard room != last else { return }
            last = room
            let onChange = onChange
            DispatchQueue.main.async { onChange?(room) }
        }
    }
}
#endif

extension ConsoleModel.AnsweredApproval {
    /// The record the review draws this approval as: the sheet's title, and the line where its
    /// buttons were. A question ticks what it sent rather than dimming; the rest dim.
    func record(_ l10n: OrbitL10n) -> ReviewRecord {
        let title = l10n.t(OrbitL10n.Sessions.ownerRequestAnswered)
        switch approval.kind {
        case .question:
            return ReviewRecord(title: title,
                                footer: footer(.done, OrbitL10n.Sessions.approvalRecordAnswered,
                                               OrbitL10n.Sessions.approvalSentToAgent, l10n),
                                answers: answers ?? [:], dimsContent: false)
        case .plan:
            return ReviewRecord(title: title, footer: behavior == .allow
                                ? footer(.done, OrbitL10n.Sessions.approvalRecordApproved,
                                         OrbitL10n.Sessions.approvalRunningPlan, l10n)
                                : footer(.keptOpen, OrbitL10n.Sessions.approvalRecordKept,
                                         OrbitL10n.Sessions.approvalGoesOnPlanning, l10n))
        case .tool:
            // Only Orbit's own asks are answered in a review, and their no goes to the composer.
            return ReviewRecord(title: title, footer: footer(.done, OrbitL10n.Sessions.approvalRecordApproved,
                                                             OrbitL10n.Sessions.approvalSentToAgent, l10n))
        }
    }

    /// `ReviewRecords`' footers from their catalog keys. A time this client cannot say is left out with its separator.
    private func footer(_ mark: ReviewRecordFooter.Mark, _ line: String, _ detail: String,
                        _ l10n: OrbitL10n) -> ReviewRecordFooter {
        let time = ReviewRecords.time(at)
        let said = l10n.t(line, ["time": .text(time ?? "")])
        return ReviewRecordFooter(mark: mark,
                                  line: time == nil ? said.replacingOccurrences(of: " · $", with: "", options: .regularExpression) : said,
                                  detail: l10n.t(detail))
    }
}
