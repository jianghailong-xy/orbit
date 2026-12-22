#if os(macOS)
import SwiftUI
import OrbitKit

/// The macOS desktop Wiki home page, matching `src/web/src/components/WikiHome.tsx` and the desktop
/// `@media (min-width: 961px)` `.wk-home` rules in `src/web/src/index.css`:
///
/// - No inline search bar (`.wk-page--railed > .wk-search { display: none; }` — ⌘K searches the wiki globally).
/// - Starts with the content state line (`31 documents · 31 written`), then bordered cards with 16pt gaps.
/// - Switches from 1 column to 2 columns when the main column reaches 1100pt, with Principles and Setup spanning full width.
/// - Document leads are rendered as plain text (`WikiArticleLogic.plainWords`), stripping raw markdown backticks and bold markers.
struct MacWikiHomePage: View {
    @Environment(\.l10n) private var l10n
    let principles: [WikiEntry]
    let line: String?
    let documents: WikiLogic.HomeDocuments
    let start: WikiStartLogic.Card?
    let busy: Bool
    let seen: Double?
    let failed: Bool
    let actions: WikiHomeActions

    @State private var allPrinciples = false
    @State private var unfolded: Set<String> = []
    @State private var twoColumns = false

    private var columns: [GridItem] {
        if twoColumns {
            return [
                GridItem(.flexible(), spacing: 16, alignment: .top),
                GridItem(.flexible(), spacing: 16, alignment: .top),
            ]
        }
        return [GridItem(.flexible(), spacing: 16, alignment: .top)]
    }

    var body: some View {
        ScrollView {
            // The line starts 16 pt under the card's top edge (the window bar above holds the directory's head), and
            // its first card 6 pt under it; the cards keep their 16 pt gaps (parity run 48233256689).
            VStack(alignment: .leading, spacing: 6) {
                stateLine
                VStack(alignment: .leading, spacing: 16) {
                    if !principles.isEmpty {
                        principlesCard
                    }
                    documentsContent
                }
            }
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            .padding(.top, 16)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        // Not into the top safe area: windowed, that is the window bar's band above the card.
        .background(OrbitTokens.Palette.bgBase, ignoresSafeAreaEdges: [])
        .onGeometryChange(for: Bool.self) { proxy in
            let contentWidth = proxy.size.width
            return contentWidth >= 1100
        } action: { twoColumns = $0 }
    }

    // MARK: state line

    @ViewBuilder
    private var stateLine: some View {
        if let line {
            Text(line)
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text2)
        } else {
            Text(l10n.t(OrbitL10n.Wiki.docsOnTheirWay))
                .font(.orbitNote)
                .redacted(reason: .placeholder)
                .accessibilityHidden(true)
        }
    }

    // MARK: principles card

    private var principlesCard: some View {
        let shown = allPrinciples ? principles : Array(principles.prefix(WikiLogic.principlesShown))
        return MacWikiCard {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .center, spacing: 8) {
                    Text(WikiCopy.principles(l10n))
                        .font(.orbitCardTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text("\(principles.count)")
                        .font(.orbitWikiCatNum)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                    WikiBadge(text: WikiCopy.trustLabel(.owner, l10n: l10n), tone: .owner)
                    Spacer(minLength: 8)
                    if !allPrinciples && principles.count > WikiLogic.principlesShown {
                        Button(WikiCopy.allPrinciples(principles.count, l10n: l10n)) { allPrinciples = true }
                            .buttonStyle(MacWebButtonStyle(kind: .link, small: true))
                    }
                }
                .padding(.horizontal, 18)
                .padding(.top, 14)
                .padding(.bottom, 10)
                Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18)
                ForEach(Array(shown.enumerated()), id: \.element.id) { index, entry in
                    if index > 0 {
                        Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18)
                    }
                    let fresh = seen.map { WikiSeenLog.isNew(entry.validFrom, seen: $0) } ?? false
                    MacWikiHoverRow(verticalPadding: 9, horizontalPadding: 18) {
                        actions.openEntry(entry.id)
                    } label: {
                        HStack(alignment: .center, spacing: 8) {
                            Image(systemName: "pin.fill")
                                .font(.orbitLabel)
                                .foregroundStyle(OrbitTokens.Palette.text3)
                                .frame(width: 34, alignment: .leading)
                            if fresh {
                                Circle()
                                    .fill(OrbitTokens.Palette.brand)
                                    .frame(width: 6, height: 6)
                                    .accessibilityHidden(true)
                            }
                            Text(entry.displayTitle)
                                .font(.orbitListTitle.weight(.semibold))
                                .foregroundStyle(OrbitTokens.Palette.text1)
                                .lineLimit(1)
                            Spacer(minLength: 8)
                            if let day = WikiLogic.shortDay(entry.validFrom), !day.isEmpty {
                                Text(day)
                                    .font(.orbitLabel.monospacedDigit())
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                            }
                        }
                    }
                }
            }
            .padding(.bottom, 4)
        }
    }

    // MARK: documents & start

    @ViewBuilder
    private var documentsContent: some View {
        switch documents {
        case .loading:
            if failed { failureCard } else { skeletonGrid }
        case .categories(let categories, let nothingWritten):
            if nothingWritten, let start {
                startCard(start)
            }
            LazyVGrid(columns: columns, alignment: .leading, spacing: 16) {
                ForEach(categories) { category in
                    categoryCard(category)
                }
            }
        case .topics(let groups):
            LazyVGrid(columns: columns, alignment: .leading, spacing: 16) {
                ForEach(groups) { group in
                    topicCard(group)
                }
            }
        case .start:
            if let start { startCard(start) }
        }
    }

    // MARK: category card

    private func categoryCard(_ category: WikiDocLogic.HomeCategory) -> some View {
        let open = unfolded.contains(category.key)
        let foldedLabel = WikiDocLogic.notWrittenRow(category, l10n: l10n)
        return MacWikiCard {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .firstTextBaseline, spacing: 9) {
                    Text("\(category.number)")
                        .font(.orbitWikiCatNum)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                    Text(category.title)
                        .font(.orbitCardTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 18)
                .padding(.top, 14)
                .padding(.bottom, 10)
                Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18)
                ForEach(Array(category.written.enumerated()), id: \.element.id) { index, doc in
                    if index > 0 {
                        Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18)
                    }
                    MacWikiHoverRow(verticalPadding: 10, horizontalPadding: 18) {
                        actions.openDoc(doc.slug)
                    } label: {
                        HStack(alignment: .center, spacing: 8) {
                            HStack(alignment: .top, spacing: 8) {
                                Text(doc.number)
                                    .font(.orbitWikiRowNum)
                                    .foregroundStyle(OrbitTokens.Palette.text2)
                                    .frame(width: 34, alignment: .leading)
                                    .padding(.top, 2)
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(alignment: .center, spacing: 6) {
                                        if doc.fresh {
                                            Circle()
                                                .fill(OrbitTokens.Palette.brand)
                                                .frame(width: 6, height: 6)
                                                .accessibilityHidden(true)
                                        }
                                        Text(doc.title)
                                            .font(.orbitListTitle.weight(.semibold))
                                            .foregroundStyle(OrbitTokens.Palette.text1)
                                            .lineLimit(1)
                                    }
                                    if let lead = doc.lead, !lead.isEmpty {
                                        Text(WikiArticleLogic.plainWords(lead))
                                            .font(.orbitListSubtitle)
                                            .foregroundStyle(OrbitTokens.Palette.text2)
                                            .lineSpacing(3)
                                            .lineLimit(2)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                }
                            }
                            Spacer(minLength: 8)
                            Image(systemName: "chevron.right")
                                .font(.orbitChevron)
                                .foregroundStyle(OrbitTokens.Palette.text4)
                        }
                    }
                }
                if let foldedLabel {
                    if !category.written.isEmpty {
                        Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18)
                    }
                    MacWikiHoverRow(verticalPadding: 9, horizontalPadding: 18) {
                        if unfolded.contains(category.key) {
                            unfolded.remove(category.key)
                        } else {
                            unfolded.insert(category.key)
                        }
                    } label: {
                        HStack(alignment: .center, spacing: 8) {
                            Color.clear.frame(width: 34, height: 1)
                            Text(foldedLabel)
                                .font(.orbitListSubtitle)
                                .foregroundStyle(OrbitTokens.Palette.text3)
                            Spacer(minLength: 8)
                            Image(systemName: "chevron.right")
                                .font(.orbitChevron)
                                .foregroundStyle(OrbitTokens.Palette.text4)
                                .rotationEffect(.degrees(open ? 90 : 0))
                        }
                    }
                    if open {
                        ForEach(category.notWritten) { doc in
                            Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18)
                            MacWikiHoverRow(verticalPadding: 9, horizontalPadding: 18) {
                                actions.openDoc(doc.slug)
                            } label: {
                                HStack(alignment: .center, spacing: 8) {
                                    Text(doc.number)
                                        .font(.orbitWikiRowNum)
                                        .foregroundStyle(OrbitTokens.Palette.text3)
                                        .frame(width: 34, alignment: .leading)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(doc.title)
                                            .font(.orbitListTitle.weight(.medium))
                                            .foregroundStyle(OrbitTokens.Palette.text3)
                                            .lineLimit(1)
                                        Text(WikiDocCopy.notWrittenShort(l10n))
                                            .font(.orbitNote)
                                            .foregroundStyle(OrbitTokens.Palette.text4)
                                    }
                                    Spacer(minLength: 8)
                                    Image(systemName: "chevron.right")
                                        .font(.orbitChevron)
                                        .foregroundStyle(OrbitTokens.Palette.text4)
                                }
                            }
                        }
                    }
                }
            }
            .padding(.bottom, 4)
        }
    }

    // MARK: topic card (before a plan is confirmed)

    private func topicCard(_ group: WikiArticleLogic.DirectoryGroup) -> some View {
        MacWikiCard {
            VStack(alignment: .leading, spacing: 0) {
                Text(group.title)
                    .font(.orbitCardTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .padding(.horizontal, 18)
                    .padding(.top, 14)
                    .padding(.bottom, 11)
                Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18)
                ForEach(Array(group.topics.enumerated()), id: \.element.id) { index, topic in
                    if index > 0 {
                        Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18)
                    }
                    // The web's topic rows are 42 pt apart, hairline included.
                    MacWikiHoverRow(verticalPadding: 12, horizontalPadding: 18) {
                        actions.openArticle(topic.slug)
                    } label: {
                        HStack(spacing: 8) {
                            Text(topic.title)
                                .font(.orbitListTitle.weight(.semibold))
                                .foregroundStyle(OrbitTokens.Palette.text1)
                                .lineLimit(1)
                            Spacer(minLength: 8)
                            Image(systemName: "chevron.right")
                                .font(.orbitChevron)
                                .foregroundStyle(OrbitTokens.Palette.text4)
                        }
                    }
                }
            }
            .padding(.bottom, 4)
        }
    }

    // MARK: setup / start card

    private func startCard(_ card: WikiStartLogic.Card) -> some View {
        MacWikiCard {
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(card.title)
                        .font(.orbitProjectCardTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text(card.lead)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 14)
                Divider().overlay(OrbitTokens.Palette.borderSubtle)
                ForEach(Array(card.steps.enumerated()), id: \.element.id) { index, step in
                    if index > 0 {
                        Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18)
                    }
                    startStepRow(step, number: index + 1)
                }
            }
        }
    }

    private func startStepRow(_ step: WikiStartLogic.Step, number: Int) -> some View {
        let moving = step.state == .wait || step.state == .run
        return HStack(alignment: .top, spacing: 12) {
            startMark(step.state, number: number)
            VStack(alignment: .leading, spacing: 4) {
                Text(step.title)
                    .font(.orbitListTitle.weight(moving ? .semibold : .regular))
                    .foregroundStyle(step.state == .todo ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text1)
                Text(step.text)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(moving ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
                if let progress = step.progress {
                    ProgressView(value: Double(progress.done), total: Double(max(1, progress.total)))
                        .padding(.top, 4)
                    if let now = progress.now {
                        (Text(WikiPlanCopy.writingNow(l10n)) + Text(" ") + Text(now).bold())
                            .font(.orbitLabel)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                    }
                }
                if let note = step.note {
                    Text(note)
                        .font(.orbitLabel)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let action = step.action {
                    Button(action.label) { actions.startAction(action.to) }
                        .buttonStyle(MacWebButtonStyle(kind: action.primary ? .primary : .bordered))
                        .disabled(busy && action.to == .draft)
                        .padding(.top, 6)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 14)
    }

    private func startMark(_ state: WikiStartLogic.StepState, number: Int) -> some View {
        let fill: Color = switch state {
        case .done: OrbitTokens.Palette.successSolid.opacity(0.12)
        case .wait: OrbitTokens.Palette.warningSolid
        case .run:  OrbitTokens.Palette.brand
        case .todo: Color.clear
        }
        let edge: Color = switch state {
        case .done: OrbitTokens.Palette.successSolid.opacity(0.35)
        case .wait, .run: fill
        case .todo: OrbitTokens.Palette.border
        }
        let ink: Color = switch state {
        case .done: OrbitTokens.Palette.successSolid
        case .wait, .run: .white
        case .todo: OrbitTokens.Palette.text3
        }
        return ZStack {
            Circle().fill(fill)
            Circle().strokeBorder(edge, lineWidth: 1)
            if state == .done {
                Image(systemName: "checkmark").font(.orbitBadge.weight(.bold))
            } else {
                Text("\(number)").font(.orbitLabel.weight(.semibold).monospacedDigit())
            }
        }
        .foregroundStyle(ink)
        .frame(width: 24, height: 24)
        .padding(.top, 1)
    }

    // MARK: skeleton & failure

    private var skeletonGrid: some View {
        MacWikiCard {
            VStack(alignment: .leading, spacing: 12) {
                Text("0  Product overview")
                    .font(.orbitCardTitle)
                Divider().overlay(OrbitTokens.Palette.borderSubtle)
                ForEach(0..<4, id: \.self) { _ in
                    HStack(alignment: .top, spacing: 10) {
                        Text("1.1").font(.orbitWikiRowNum).frame(width: 34, alignment: .leading)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("System architecture and data flow").font(.orbitListTitle.weight(.semibold))
                            Text("The server keeps the intent and the history; registered runners run the agents.")
                                .font(.orbitListSubtitle)
                                .lineLimit(2)
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
            .padding(18)
        }
        .redacted(reason: .placeholder)
        .accessibilityHidden(true)
    }

    private var failureCard: some View {
        MacWikiCard {
            VStack(alignment: .leading, spacing: 8) {
                Text(l10n.t(OrbitL10n.Wiki.wikiLoadFailed))
                    .font(.orbitListTitle.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Text(l10n.t(OrbitL10n.Wiki.checkConnection))
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                Button(l10n.t(OrbitL10n.Common.retry), action: actions.retry)
                    .buttonStyle(MacWebButtonStyle(kind: .bordered))
                    .padding(.top, 4)
            }
            .padding(18)
        }
    }
}
#endif
