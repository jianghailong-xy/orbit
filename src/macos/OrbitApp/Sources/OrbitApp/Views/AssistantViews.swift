import OrbitKit
import SwiftUI

// The Orbit Assistant's body on macOS and iOS (docs/mocks/assistant-native; behaviour docs/guide-in-ask-design.md, the
// web's HelpAsk.tsx): what is unread, then a new conversation or one conversation, the composer, and over them the card of
// past conversations (docs/mocks/assistant-history 02). The Mac's panel and the phone's page each put their own head over `AssistantBody`. Its cards are in AssistantCards.swift.

// MARK: - colours and type

// The web's colours. `OrbitTokens` is the Mac's alone, so iOS carries the same values for the ones used here.
#if os(macOS)
typealias AssistantInk = OrbitTokens.Palette
#else
enum AssistantInk {
    static let bgBase = ink(0xFFFFFF, 0x202023)
    static let bgRaised = ink(0xFFFFFF, 0x2B2B2E)
    static let bgSubtle = ink(0xFAFBFC, 0x252528)
    static let bgHover = ink(0xF5F6F7, 0x343437)
    static let fillMuted = ink(0xF1F1F4, 0x38383C)
    static let border = ink(0xDEE0E3, 0x424246)
    static let borderSubtle = ink(0xECEEF1, 0x343437)
    static let text1 = ink(0x1F2329, 0xC9CED5)
    static let text2 = ink(0x646A73, 0xA7ADB6)
    static let text3 = ink(0x8F959E, 0x9A9FA8)
    static let text4 = ink(0xA8ACB3, 0x858A93)
    static let brand = ink(0x3370FF, 0x5B8CFF)
    static let brandTint = ink(0xEAF1FF, 0x2C3A57)
    static let warning = ink(0xC2710C, 0xE0A23B)
    static let warningSolid = ink(0xFA8C16, 0xE0902B)
    static let warningBg = ink(0xFFF4E6, 0x4A3A28)
    static let warningBorder = ink(0xFFD591, 0x7A5727)
    static let error = ink(0xCF3B35, 0xF0837B)
    static let successSolid = ink(0x2EA121, 0x3FB45B)

    fileprivate static func ink(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(light: AssistantTint.rgb(light), dark: AssistantTint.rgb(dark))
    }
}
#endif

/// The assistant's own purple, and the board's few colours no token has.
enum AssistantTint {
    static let mark = LinearGradient(colors: [rgb(0x7B61FF), rgb(0x3370FF)], startPoint: .topLeading, endPoint: .bottomTrailing)
    /// `--guide-tint-hover`, `--guide-border`.
    static let hover = Color(light: rgb(0xE7E1FF), dark: rgb(0x7B61FF).opacity(0.28))
    static let border = Color(light: rgb(0xD9D0FF), dark: rgb(0x7B61FF).opacity(0.4))
    /// Send with nothing to send.
    static let sendOff = Color(light: rgb(0xC9CDD4), dark: rgb(0x565A62))
    /// Apply and Send: the board's blue, which stays under white words in the dark.
    static let press = rgb(0x3370FF)
    static let answered = rgb(0x52C41A)
    static let withAdmin = rgb(0xFA8C16)

    static func rgb(_ v: UInt32) -> Color {
        Color(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }
}

/// The board's sizes, in each platform's own type.
enum AssistantType {
    #if os(macOS)
    static var hero: Font { .orbitHeading(2).weight(.bold) }
    static var text: Font { .orbitStepLive }
    static var card: Font { .orbitSubtext }
    static var note: Font { .orbitLabel }
    static var tag: Font { .orbitBadge }
    #else
    static let hero: Font = .title3.weight(.bold)
    static let text: Font = .orbitProse
    static let card: Font = .orbitSubtext
    static let note: Font = .orbitLabel
    static let tag: Font = .orbitMeta
    #endif
}

/// ✦ on the assistant's purple and blue.
struct AssistantMark: View {
    var side: CGFloat = 22

    var body: some View {
        Text(verbatim: "✦")
            .font(.orbitTag(side * 0.545))
            .foregroundStyle(.white)
            .frame(width: side, height: side)
            .background(AssistantTint.mark, in: RoundedRectangle(cornerRadius: side * 0.31, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// An update the person has not read.
struct AssistantUnreadDot: View {
    var body: some View {
        Circle().fill(AssistantInk.error).frame(width: 8, height: 8).accessibilityHidden(true)
    }
}

// MARK: - the body

struct AssistantBody: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let store: AssistantStore

    var body: some View {
        let panel = store.panel
        VStack(spacing: 0) {
            if !panel.unread.isEmpty { AssistantUnreadReports(store: store) }
            if panel.askID == nil {
                AssistantNewConversation(store: store)
            } else {
                AssistantConversation(store: store).id(panel.askID)
            }
            AssistantComposer(store: store)
        }
        .overlay {
            if panel.showsHistory {
                ZStack(alignment: .topTrailing) {
                    // A press outside the card puts it away.
                    Color.clear
                        .contentShape(Rectangle())
                        .onTapGesture { Task { await panel.showHistory(false) } }
                        .accessibilityHidden(true)
                    AssistantHistoryCard(store: store)
                }
            }
        }
        .sheet(isPresented: Binding(get: { store.sharing }, set: { store.sharing = $0 })) {
            if let ask = panel.askID, let baseURL = model.baseURL {
                ShareSheet(kind: .ask, rootID: ask, baseURL: baseURL, tokenStore: model.tokenStore)
            }
        }
        .environment(store.attachments)
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: panel.pressProblem) { _, problem in
            // A report or a reply that did not go says so on its own card.
            guard let problem, !AssistantStore.saidOnCard(problem) else { return }
            store.onProblem?(problem.text(l10n))
            panel.pressProblem = nil
        }
        .task { await store.loadArticles() }
    }
}

/// The person's reports with something new said on them, above the conversation: a row opens its card.
private struct AssistantUnreadReports: View {
    @Environment(\.l10n) private var l10n
    let store: AssistantStore

    var body: some View {
        VStack(spacing: 8) {
            ForEach(store.panel.unread, id: \.feedbackId) { report in
                Button { Task { await store.show(report) } } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        AssistantUnreadDot()
                        VStack(alignment: .leading, spacing: 2) {
                            Text(title(report)).font(AssistantType.card.weight(.semibold)).foregroundStyle(AssistantInk.text1)
                            if let note = report.note, !note.isEmpty {
                                Text(note).font(AssistantType.note).foregroundStyle(AssistantInk.text2).lineLimit(3)
                            }
                        }
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "chevron.right").font(.orbitMicroLabel).foregroundStyle(AssistantInk.text3)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .background(AssistantInk.brandTint, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(AssistantTint.border))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 12)
    }

    private func title(_ report: FeedbackUnread) -> String {
        guard let status = report.status else { return l10n.t(OrbitL10n.Common.feedbackUnreadUpdate, ["title": .text(report.title)]) }
        return l10n.t(OrbitL10n.Common.feedbackUnreadStatus,
                      ["status": .text(l10n.t(AssistantFeedbackCard.statusKey(status))), "title": .text(report.title)])
    }
}

/// A new conversation: a greeting, what the assistant does, and three questions to start from.
private struct AssistantNewConversation: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let store: AssistantStore

    private var greeting: String {
        guard let first = model.user?.name?.split(whereSeparator: \.isWhitespace).first else {
            return l10n.t(OrbitL10n.Common.helpAskHeroTitle)
        }
        return l10n.t(OrbitL10n.Common.helpAskGreeting, ["name": .text(String(first))])
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text(greeting)
                    .font(AssistantType.hero)
                    .foregroundStyle(AssistantInk.text1)
                    .accessibilityAddTraits(.isHeader)
                Text(l10n.t(OrbitL10n.Common.helpAskHeroDesc))
                    .font(AssistantType.card)
                    .lineSpacing(3)
                    .foregroundStyle(AssistantInk.text2)
                    .padding(.top, 6)
                    .padding(.bottom, 16)
                VStack(spacing: 8) {
                    ForEach(model.assistantSuggestions, id: \.self) { question in
                        AssistantSuggestion(question: question) {
                            Task { await store.panel.ask(question, page: model.assistantPage) }
                        }
                    }
                }
                .disabled(store.panel.sending)
                .accessibilityElement(children: .contain)
                .accessibilityLabel(l10n.t(OrbitL10n.Common.helpAskSuggestionsAria))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14)
            .padding(.top, 32)
            .padding(.bottom, 14)
        }
    }
}

private struct AssistantSuggestion: View {
    let question: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        Button(action: action) {
            Text(question)
                .font(AssistantType.text)
                .foregroundStyle(AssistantInk.text1)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(shape.fill(hovering ? AssistantInk.bgHover : Color.clear))
                .overlay(shape.strokeBorder(AssistantInk.border))
                .contentShape(shape)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

// MARK: - past conversations

/// ◷'s card (docs/mocks/assistant-history 02 ①): the account's earlier conversations, newest first, over the one shown.
/// One picked goes on in the panel, and ＋ starts a new one. Eight rows, then it scrolls.
private struct AssistantHistoryCard: View {
    @Environment(\.l10n) private var l10n
    let store: AssistantStore
    #if os(macOS)
    private let rowSide: CGFloat = 36
    #else
    @ScaledMetric(relativeTo: .body) private var rowSide: CGFloat = 44
    #endif

    var body: some View {
        let panel = store.panel
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        let rowHeight = OrbitTextScale.points(rowSide)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(l10n.t(OrbitL10n.Common.guideHistory))
                    .font(AssistantType.card)
                    .foregroundStyle(AssistantInk.text2)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)
                Button { store.newConversation() } label: {
                    Image(systemName: "plus")
                        .font(.orbitBarGlyph)
                        .foregroundStyle(AssistantInk.text2)
                        .frame(width: rowHeight, height: rowHeight)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(l10n.t(OrbitL10n.Common.guideNewConversation))
                .accessibilityLabel(l10n.t(OrbitL10n.Common.guideNewConversation))
            }
            .padding(.leading, 10)
            if let problem = panel.historyProblem {
                Text(problem.text(l10n)).font(AssistantType.note).foregroundStyle(AssistantInk.error).padding(10)
            }
            if let rows = panel.history {
                if rows.isEmpty {
                    Text(l10n.t(OrbitL10n.Common.guideNoConversations))
                        .font(AssistantType.card)
                        .foregroundStyle(AssistantInk.text3)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                }
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(rows) { row in
                            AssistantHistoryRow(row: row, current: row.id == panel.askID,
                                                unread: panel.unread.contains { $0.askId == row.id }, height: rowHeight) {
                                Task { await panel.pick(row.id) }
                            }
                        }
                    }
                }
                .frame(maxHeight: rowHeight * CGFloat(min(rows.count, 8)))
            } else if panel.historyProblem == nil {
                ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(.vertical, 12)
            }
        }
        .padding(8)
        .background { shape.fill(AssistantInk.bgRaised).shadow(color: .black.opacity(0.14), radius: 16, y: 6) }
        .overlay(shape.strokeBorder(AssistantInk.border))
        .frame(maxWidth: OrbitTextScale.points(340))
        .padding(.horizontal, 10)
        .padding(.top, 2)
        .padding(.bottom, 10)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("assistant-history")
    }
}

private struct AssistantHistoryRow: View {
    @Environment(\.l10n) private var l10n
    let row: HelpAskRow
    let current: Bool
    let unread: Bool
    let height: CGFloat
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 9, style: .continuous)
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: "bubble.left")
                    .font(AssistantType.card)
                    .foregroundStyle(AssistantInk.text2)
                    .accessibilityHidden(true)
                Text(row.title)
                    .font(AssistantType.text)
                    .foregroundStyle(AssistantInk.text1)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if unread { AssistantUnreadDot() }
                Text(HelpAskLogic.rowWhen(row, l10n: l10n))
                    .font(AssistantType.note)
                    .foregroundStyle(AssistantInk.text3)
                    .fixedSize()
            }
            .padding(.horizontal, 10)
            .frame(height: height)
            .background(shape.fill(hovering || current ? AssistantInk.fillMuted : Color.clear))
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityAddTraits(current ? .isSelected : [])
        .accessibilityValue(unread ? l10n.t(OrbitL10n.Common.feedbackNew) : "")
    }
}

// MARK: - one conversation

private struct AssistantConversation: View {
    @Environment(\.l10n) private var l10n
    let store: AssistantStore

    /// Where the person is in the conversation. Kept off the view's state: it moves on every frame of a scroll.
    private final class Place {
        var top: CGFloat = 0
        var height: CGFloat = 0
        var viewport: CGFloat = 0
        var atEnd = true
        /// New words take a moment to be laid out: until then the end is followed as it moves.
        var followUntil = Date.distantPast
    }

    @State private var place = Place()
    private static let end = "assistant-end"

    private struct Extent: Equatable { var top: CGFloat; var height: CGFloat }

    var body: some View {
        let panel = store.panel
        let exchanges = panel.exchanges
        ScrollViewReader { scroll in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(exchanges, id: \.index) { exchange in
                        AssistantExchange(store: store, exchanges: exchanges, exchange: exchange)
                            .padding(.bottom, 16)
                    }
                    if let problem = panel.readProblem {
                        Text(problem.text(l10n)).font(AssistantType.note).foregroundStyle(AssistantInk.error)
                    } else if panel.conversation == nil {
                        ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(.top, 32)
                    }
                    Color.clear.frame(height: 1).id(Self.end)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(14)
                .onGeometryChange(for: Extent.self) {
                    let frame = $0.frame(in: .scrollView)
                    return Extent(top: frame.minY, height: frame.height)
                } action: { extent in
                    let grew = extent.height != place.height
                    if extent.top != place.top { place.atEnd = extent.top + extent.height - place.viewport < 40 }
                    place.top = extent.top
                    place.height = extent.height
                    if grew, Date() < place.followUntil { scroll.scrollTo(Self.end, anchor: .bottom) }
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                place.viewport = height
                // The keyboard came up over the newest words, or went.
                #if os(iOS)
                if store.answering != nil { reveal(scroll) } else if place.atEnd { follow(scroll) }
                #endif
            }
            .onAppear { follow(scroll) }
            .onChange(of: exchanges.count) { _, _ in follow(scroll) }
            .onChange(of: panel.conversation?.checks.count) { _, _ in follow(scroll) }
            // Down to the newest words, and once more when the answer ends and "Did this answer it?" appears under it.
            .onChange(of: panel.conversation?.draft) { _, _ in if place.atEnd { follow(scroll) } }
            .onChange(of: panel.working) { _, _ in if place.atEnd { follow(scroll) } }
            .onChange(of: store.answering) { _, _ in reveal(scroll) }
            .onChange(of: wantedCard, initial: true) { _, card in
                guard let card else { return }
                store.wantedReport = nil
                place.followUntil = .distantPast
                // After the conversation has scrolled to its end, which it does as it opens.
                DispatchQueue.main.async { scroll.scrollTo(card, anchor: .center) }
            }
        }
    }

    /// The report the panel was asked to show, once its card is drawn.
    private var wantedCard: String? {
        store.panel.conversation?.feedback.first { $0.id == store.wantedReport }?.id
    }

    /// The whole reply box the person is writing in, its button too.
    private func reveal(_ scroll: ScrollViewProxy) {
        guard let box = store.answering else { return }
        DispatchQueue.main.async { withAnimation { scroll.scrollTo(box) } }
    }

    private func follow(_ scroll: ScrollViewProxy) {
        guard store.wantedReport == nil else { return }
        place.followUntil = Date().addingTimeInterval(0.8)
        DispatchQueue.main.async { scroll.scrollTo(Self.end, anchor: .bottom) }
    }
}

/// A question, its answer, and what the answer proposed.
private struct AssistantExchange: View {
    @Environment(\.l10n) private var l10n
    let store: AssistantStore
    let exchanges: [AskExchange]
    let exchange: AskExchange

    var body: some View {
        let panel = store.panel
        let conversation = panel.conversation
        let position = exchanges.firstIndex { $0.index == exchange.index } ?? 0
        let last = position == exchanges.count - 1
        let working = last && panel.working
        VStack(alignment: .leading, spacing: 12) {
            question
            answer(working: working, draft: working ? conversation?.draft : nil)
            if let conversation {
                if let offer = HelpAskLogic.checkOffer(under: position, of: exchanges, in: conversation) {
                    AssistantCheckOfferCard(store: store, card: HelpAskLogic.answerID(askID: conversation.id, exchange: exchange), offer: offer)
                }
                ForEach(HelpAskLogic.checks(under: position, of: exchanges, in: conversation.checks)) { check in
                    AssistantCheckCard(panel: panel, check: check)
                }
                if case .copyCommand(let title, let command, let note)? = exchange.card {
                    AssistantCommandCard(title: title, command: command, note: note)
                }
                if let action = HelpAskLogic.action(under: exchange, in: conversation.actions) {
                    AssistantActionCard(store: store, action: action)
                }
                if let report = HelpAskLogic.feedback(under: exchange, in: conversation.feedback) {
                    AssistantFeedbackCard(store: store, card: report, cards: conversation.feedback, page: conversation.page?.label).id(report.id)
                }
                if let reply = HelpAskLogic.reply(under: exchange, in: conversation.replies) {
                    AssistantReplyCard(store: store, card: reply, cards: conversation.replies)
                }
                if last, !working, HelpAskLogic.asksVerdict(under: exchange, in: conversation) { verdict }
            }
            if last, panel.showsStillStuck { AssistantStillStuck(store: store) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var question: some View {
        HStack(spacing: 0) {
            Spacer(minLength: 36)
            VStack(alignment: .leading, spacing: 6) {
                if !exchange.images.isEmpty { AssistantImages(ids: exchange.images) }
                Text(exchange.question)
                    .font(AssistantType.text)
                    .foregroundStyle(AssistantInk.text1)
                    .textSelection(.enabled)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(AssistantInk.fillMuted, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
    }

    @ViewBuilder
    private func answer(working: Bool, draft: String?) -> some View {
        let parsed = exchange.answer.isEmpty ? HelpAskLogic.parseDraft(draft ?? "") : HelpAskLogic.parseAnswer(exchange.answer)
        if !exchange.answer.isEmpty || !parsed.body.isEmpty {
            AssistantAnswer(parsed: parsed)
        } else if working {
            Text(l10n.t(OrbitL10n.Common.helpAskLooking)).font(AssistantType.note).foregroundStyle(AssistantInk.text3)
        } else if let error = exchange.error {
            Text(error).font(AssistantType.note).foregroundStyle(AssistantInk.error).textSelection(.enabled)
        }
    }

    private var verdict: some View {
        let vote = store.panel.askID.flatMap { store.panel.votes[HelpAskLogic.answerID(askID: $0, exchange: exchange)] }
        return HStack(spacing: 6) {
            Text(l10n.t(OrbitL10n.Common.helpAskDidThisAnswer)).font(AssistantType.note).foregroundStyle(AssistantInk.text2)
            choice(OrbitL10n.Common.helpYes, on: vote == true) { Task { await store.panel.vote(exchange, helpful: true) } }
            choice(OrbitL10n.Common.helpNo, on: vote == false) { Task { await store.panel.vote(exchange, helpful: false) } }
        }
    }

    private func choice(_ key: String, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(l10n.t(key))
                .font(AssistantType.note)
                .foregroundStyle(on ? AssistantInk.brand : AssistantInk.text1)
                .padding(.horizontal, 8)
                .padding(.vertical, 2)
                .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(on ? AssistantInk.brand : AssistantInk.border))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// A source's number on the light blue square, in the list under an answer and where its text cites it.
struct CitationMark: View {
    let n: Int

    var body: some View {
        Text(String(n))
            .font(.orbitMicroLabel)
            .foregroundStyle(AssistantInk.brand)
            .padding(.horizontal, 4)
            .frame(minWidth: 15, minHeight: 15)
            .background(AssistantInk.brandTint, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
    }

    /// The mark as one character of a text view's text, centred on its capitals, with the web's 2pt each side. `scale` is
    /// the screen's: a picture made for another one is blurred there.
    @MainActor static func attachment(_ citation: AskCitation, capHeight: CGFloat, dark: Bool, scale: CGFloat) -> NSTextAttachment {
        let attachment = NSTextAttachment()
        let renderer = ImageRenderer(content: CitationMark(n: citation.n).padding(.horizontal, 2)
            .environment(\.colorScheme, dark ? .dark : .light))
        renderer.scale = scale
        #if os(macOS)
        let image = renderer.nsImage
        image?.accessibilityDescription = citation.label
        #else
        let image = renderer.uiImage
        image?.accessibilityLabel = citation.label
        attachment.accessibilityLabel = citation.label
        #endif
        if let image {
            attachment.image = image
            attachment.bounds = CGRect(x: 0, y: (capHeight - image.size.height) / 2,
                                       width: image.size.width, height: image.size.height)
        }
        return attachment
    }
}

private struct CitationsKey: EnvironmentKey {
    static let defaultValue: [Int: AskCitation] = [:]
}

extension EnvironmentValues {
    /// What the `cite:n` links of the Markdown below stand for; empty outside an assistant's answer.
    var citations: [Int: AskCitation] {
        get { self[CitationsKey.self] }
        set { self[CitationsKey.self] = newValue }
    }
}

/// The answer's words, its sources, which open the web's Help center, and the pages it names.
private struct AssistantAnswer: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let parsed: ParsedAnswer

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            MarkdownView(source: parsed.body)
                .environment(\.citations, HelpAskLogic.citations(parsed, server: model.baseURL, l10n: l10n))
                .foregroundStyle(AssistantInk.text1)
            if !parsed.sources.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(parsed.sources, id: \.n) { source($0) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(AssistantInk.border))
                .accessibilityElement(children: .contain)
                .accessibilityLabel(l10n.t(OrbitL10n.Common.helpAskSourcesAria))
            }
            let links = parsed.buttons.compactMap { button in model.assistantLink(button).map { (button.label, $0) } }
            if !links.isEmpty {
                FlowLayout(spacing: 6) {
                    ForEach(links, id: \.1) { label, url in
                        Button { model.openAssistantLink(url) } label: {
                            Text(verbatim: "\(label) ›")
                                .font(AssistantType.note)
                                .foregroundStyle(AssistantInk.brand)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(AssistantInk.brandTint, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    private func source(_ source: AskSource) -> some View {
        Button {
            if let url = HelpAskLogic.webURL(source.path, server: model.baseURL) { model.openExternal(url) }
        } label: {
            HStack(spacing: 6) {
                CitationMark(n: source.n)
                Text(source.title).font(AssistantType.note).foregroundStyle(AssistantInk.text1).multilineTextAlignment(.leading)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(HelpAskLogic.sourceLabel(source, l10n: l10n))
        .accessibilityAddTraits(.isLink)
    }
}

/// Under an answer the person said No to: say what is still wrong, or hand the conversation to an administrator.
private struct AssistantStillStuck: View {
    @Environment(\.l10n) private var l10n
    let store: AssistantStore

    var body: some View {
        let panel = store.panel
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                Text(l10n.t(OrbitL10n.Common.helpStuckTitle)).font(AssistantType.card.weight(.semibold)).foregroundStyle(AssistantInk.text1)
                Text(l10n.t(OrbitL10n.Common.helpStuckSub)).font(AssistantType.note).foregroundStyle(AssistantInk.text2)
            }
            .padding(.horizontal, 12)
            .padding(.top, 10)
            .padding(.bottom, 6)
            row(OrbitL10n.Common.helpStuckRetry, note: nil, trailing: "chevron.right") {
                Image(systemName: "pencil").font(.orbitSmallGlyph).foregroundStyle(AssistantInk.text2)
                    .frame(width: 22, height: 22)
                    .background(AssistantInk.fillMuted, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            } action: {
                store.wantsFocus = true
                Task { await panel.recordRetry() }
            }
            if let admin = panel.stuck?.admin {
                let sent = panel.stuck?.sentToAdmin
                let sending = panel.pressing.contains("admin")
                AssistantInk.borderSubtle.frame(height: 1)
                row(OrbitL10n.Common.helpStuckAskAdmin,
                    note: sent.map { l10n.t(OrbitL10n.Common.helpStuckSentToAdmin, ["name": .text($0.adminName)]) }
                        ?? l10n.t(sending ? OrbitL10n.Common.helpStuckSendingToAdmin : OrbitL10n.Common.helpStuckAdminHint,
                                  ["name": .text(admin.name)]),
                    trailing: sent == nil ? "chevron.right" : "checkmark") {
                    AvatarMonogram(name: sent?.adminName ?? admin.name, diameter: 22, font: .orbitMicroLabel.weight(.semibold))
                        .accessibilityHidden(true)
                } action: {
                    Task { await panel.askAdmin() }
                }
                .disabled(sending || sent != nil)
            }
        }
        .assistantCard()
        .task { await panel.loadStuck() }
    }

    private func row(_ title: String, note: String?, trailing: String, @ViewBuilder icon: () -> some View,
                     action: @escaping () -> Void) -> some View {
        let icon = icon()
        return Button(action: action) {
            HStack(spacing: 10) {
                icon
                VStack(alignment: .leading, spacing: 1) {
                    Text(l10n.t(title)).font(AssistantType.card).foregroundStyle(AssistantInk.text1)
                    if let note { Text(note).font(AssistantType.note).foregroundStyle(AssistantInk.text3) }
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: trailing).font(.orbitMicroLabel).foregroundStyle(AssistantInk.text3)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - images

/// The images of a question or a report, as small squares that open the app's viewer.
struct AssistantImages: View {
    @Environment(\.l10n) private var l10n
    @Environment(AttachmentImageStore.self) private var attachments
    let ids: [String]
    /// Leaves an image out of a report that has not been sent.
    var onRemove: ((String) -> Void)? = nil
    @Namespace private var ns
    @State private var shown: ImagePreviewTarget?

    var body: some View {
        FlowLayout(spacing: 6) {
            ForEach(Array(ids.enumerated()), id: \.element) { index, id in
                ChatAttachmentThumb(attachment: TurnAttachment(id: id), side: 48,
                                    onTap: { shown = ImagePreviewTarget(index: index, id: id) }, sourceID: id, ns: ns)
                    .overlay(alignment: .topTrailing) {
                        if let onRemove {
                            AssistantRemoveImage(label: l10n.t(OrbitL10n.Common.feedbackRemoveImage)) { onRemove(id) }
                        }
                    }
            }
        }
        .imagePreview($shown, images: ids.map { .attachment(id: $0, attachmentID: $0) }, ns: ns, store: attachments)
    }
}

/// The ✕ on an image's corner.
struct AssistantRemoveImage: View {
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark.circle.fill").foregroundStyle(.white, .black.opacity(0.55))
        }
        .buttonStyle(.plain)
        .padding(2)
        .help(label)
        .accessibilityLabel(label)
    }
}
