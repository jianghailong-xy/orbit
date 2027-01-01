import OrbitKit
import SwiftUI

// What an answer of the assistant's can carry on macOS and iOS (the web's GuideActions, GuideChecks and GuideFeedback):
// a change that waits for the person, a command to copy, a machine to check and what it collected, a report to the
// administrators. Every word but the assistant's own reason is the server's, and nothing leaves a card without a press.

// MARK: - a card's parts

extension View {
    /// The board's card: a hairline and 12pt corners.
    func assistantCard() -> some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        return frame(maxWidth: .infinity, alignment: .leading)
            .clipShape(shape)
            .overlay(shape.strokeBorder(AssistantInk.border))
    }

    fileprivate func assistantCardRow() -> some View {
        padding(.horizontal, 12).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A card's title, with who drafted it beside it.
private struct AssistantCardHead: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    var tag: String? = nil

    var body: some View {
        // At an accessibility size the tag goes under the title: beside it, it is wider than a phone.
        let row = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 8))
        row {
            Text(title)
                .font(AssistantType.card.weight(.semibold))
                .foregroundStyle(AssistantInk.text1)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let tag {
                Text(tag)
                    .font(AssistantType.tag)
                    .foregroundStyle(AssistantInk.text2)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background(AssistantInk.fillMuted, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                    .fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: true)
            }
        }
        .assistantCardRow()
    }
}

private struct AssistantDivider: View {
    var body: some View { AssistantInk.border.frame(height: 1) }
}

/// A card's buttons, at its right.
private struct AssistantCardFoot<Buttons: View>: View {
    @ViewBuilder let buttons: () -> Buttons

    var body: some View {
        // One under another where a large text size leaves no room for a row.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) { buttons() }
            VStack(alignment: .trailing, spacing: 6) { buttons() }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
    }
}

/// The card's one filled button.
private struct AssistantPrimaryButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(AssistantType.card)
            .lineLimit(1)
            .foregroundStyle(.white)
            .padding(.horizontal, 14)
            .padding(.vertical, 5)
            .background(AssistantTint.press, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .opacity(enabled ? (configuration.isPressed ? 0.8 : 1) : 0.5)
            .contentShape(Rectangle())
    }
}

private struct AssistantTextButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(AssistantType.card)
            .lineLimit(1)
            .foregroundStyle(AssistantInk.text2)
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .opacity(enabled ? (configuration.isPressed ? 0.6 : 1) : 0.5)
            .contentShape(Rectangle())
    }
}

/// A pressable word in a card's note.
private struct AssistantLinkButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(AssistantType.note)
            .foregroundStyle(AssistantInk.brand)
            .opacity(enabled ? (configuration.isPressed ? 0.6 : 1) : 0.5)
            .contentShape(Rectangle())
    }
}

private struct AssistantCheckbox: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isOn.toggle() } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: configuration.isOn ? "checkmark.square.fill" : "square")
                    .font(AssistantType.card)
                    .foregroundStyle(configuration.isOn ? AssistantInk.brand : AssistantInk.text3)
                configuration.label
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(configuration.isOn ? .isSelected : [])
    }
}

private struct AssistantNote: View {
    let text: String

    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text).font(AssistantType.note).foregroundStyle(AssistantInk.text2).fixedSize(horizontal: false, vertical: true)
    }
}

/// Lines as they were written, in a well that scrolls.
private struct AssistantLines: View {
    let text: String

    var body: some View {
        ViewThatFits(in: .vertical) {
            words
            ScrollView { words }
        }
        .frame(maxHeight: 260)
        .background(AssistantInk.bgHover, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private var words: some View {
        Text(text)
            .font(.orbitMono)
            .foregroundStyle(AssistantInk.text1)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
    }
}

// MARK: - a proposed change

/// A setting to change, or a failed session's last message to send again. It waits for the person: Apply carries it out,
/// Dismiss declines it, and an approved setting can be put back.
struct AssistantActionCard: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let store: AssistantStore
    let action: GuideActionCard

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            switch action.state {
            case .approved: approved
            default: proposed
            }
        }
        .assistantCard()
        .disabled(store.panel.pressing.contains(action.id))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("assistant-change")
    }

    @ViewBuilder private var proposed: some View {
        AssistantCardHead(title: l10n.t(action.setting != nil ? OrbitL10n.Common.guideChangeSetting : OrbitL10n.Common.guideResendLast),
                          tag: l10n.t(OrbitL10n.Common.guideProposed))
        AssistantDivider()
        VStack(alignment: .leading, spacing: 6) {
            if let setting = action.setting {
                line(setting, value: "\(value(setting.key, setting.from)) → \(value(setting.key, setting.to))")
            }
            if let resend = action.resend {
                Text(resend.sessionTitle).font(AssistantType.card).foregroundStyle(AssistantInk.text1)
                AssistantNote(resend.text)
                    .lineLimit(6)
                    .padding(.leading, 10)
                    .overlay(alignment: .leading) { AssistantInk.border.frame(width: 2) }
            }
            if !action.reason.isEmpty { AssistantNote(l10n.t(OrbitL10n.Common.guideReason, ["reason": .text(action.reason)])) }
            switch action.state {
            case .dismissed: AssistantNote(l10n.t(OrbitL10n.Common.guideDismissed))
            case .stale:
                AssistantNote(l10n.t(action.setting != nil ? OrbitL10n.Common.guideSettingStale : OrbitL10n.Common.guideResendStale))
            default: EmptyView()
            }
        }
        .assistantCardRow()
        if action.canDecide {
            AssistantDivider()
            AssistantCardFoot {
                Button(l10n.t(OrbitL10n.Common.dismiss)) { Task { await store.panel.dismiss(action) } }
                    .buttonStyle(AssistantTextButton())
                Button(l10n.t(action.resend != nil ? OrbitL10n.Common.guideResend : OrbitL10n.Sessions.ownerRequestApply)) {
                    Task { await store.approve(action) }
                }
                .buttonStyle(AssistantPrimaryButton())
            }
        }
    }

    @ViewBuilder private var approved: some View {
        AssistantCardHead(title: l10n.t(action.setting != nil ? OrbitL10n.Common.guideChanged : OrbitL10n.Common.guideSentAgain))
        AssistantDivider()
        VStack(alignment: .leading, spacing: 6) {
            if let setting = action.setting { line(setting, value: value(setting.key, setting.to)) }
            if let resend = action.resend {
                Text(resend.sessionTitle).font(AssistantType.card).foregroundStyle(AssistantInk.text1)
            }
            FlowLayout(spacing: 4) {
                AssistantNote(l10n.t(OrbitL10n.Sessions.approvalRecordApproved,
                                     ["time": .text(HelpAskLogic.time(action.decidedAt, l10n: l10n))]))
                if let setting = action.setting {
                    AssistantNote("·")
                    if store.undone.contains(action.id) {
                        AssistantNote(l10n.t(OrbitL10n.Sessions.approvalSettingsUndone))
                    } else {
                        Button(l10n.t(OrbitL10n.Common.undo)) { Task { await store.undo(action) } }
                            .buttonStyle(AssistantLinkButton())
                    }
                    if let place = SettingsFromConversation.place(setting.key) {
                        AssistantNote("·")
                        Button(l10n.t(OrbitL10n.Sessions.approvalSettingsOpen)) { model.openSettings(at: place) }
                            .buttonStyle(AssistantLinkButton())
                    }
                }
            }
        }
        .assistantCardRow()
    }

    private func line(_ setting: GuideActionCard.Setting, value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(SettingsFromConversation.place(setting.key) == nil ? setting.title : SettingsFromConversation.title(setting.key, l10n: l10n))
                .font(AssistantType.card)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(value).font(AssistantType.card.weight(.semibold)).multilineTextAlignment(.trailing)
        }
        .foregroundStyle(AssistantInk.text1)
        .accessibilityElement(children: .combine)
    }

    /// The value as Settings shows it, for a key this build knows; else as the server wrote it.
    private func value(_ key: String, _ value: JSONValue) -> String {
        SettingsFromConversation.valueLabel(key, value, l10n: l10n)
    }
}

/// A command to copy and run by hand. Copying is all this card does.
struct AssistantCommandCard: View {
    @Environment(\.l10n) private var l10n
    let title: String
    let command: String
    let note: String
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            AssistantCardHead(title: title)
            AssistantDivider()
            VStack(alignment: .leading, spacing: 8) {
                AssistantLines(text: command)
                if !note.isEmpty { AssistantNote(note) }
            }
            .assistantCardRow()
            AssistantDivider()
            AssistantCardFoot {
                Button(l10n.t(copied ? OrbitL10n.Common.guideCopied : OrbitL10n.Common.guideCopyCommand)) {
                    PlatformPasteboard.copyString(command)
                    PlatformHaptics.success()
                    copied = true
                }
                .buttonStyle(AssistantPrimaryButton())
            }
        }
        .assistantCard()
    }
}

// MARK: - machine checks

/// The checks the assistant offers to collect on one machine. The person ticks the ones they want; Collect asks the
/// machine, Cancel puts the offer away.
struct AssistantCheckOfferCard: View {
    @Environment(\.l10n) private var l10n
    let store: AssistantStore
    /// Names this offer among those put away.
    let card: String
    let offer: GuideCheckOffer
    /// What the person ticked or unticked; the server's own choice until then.
    @State private var changed: [GuideProbeItem: Bool] = [:]

    private var chosen: [GuideProbeItem] {
        offer.items.filter { changed[$0.probe] ?? $0.selected }.map(\.probe)
    }

    var body: some View {
        let machine: [String: OrbitL10n.Argument] = ["machine": .text(offer.machine)]
        let asking = store.panel.pressing.contains(offer.machineId)
        if store.putAway.contains(card) {
            EmptyView()
        } else if let unavailable = offer.unavailable {
            let offline = unavailable == "offline"
            VStack(alignment: .leading, spacing: 2) {
                Text(l10n.t(offline ? OrbitL10n.Common.guideMachineOffline : OrbitL10n.Common.guideMachineOutdated, machine))
                    .font(AssistantType.card).foregroundStyle(AssistantInk.text1)
                AssistantNote(l10n.t(offline ? OrbitL10n.Common.guideMachineOfflineDetail : OrbitL10n.Common.guideMachineOutdatedDetail))
            }
            .assistantCardRow()
            .background(AssistantInk.warningBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(AssistantInk.warningBorder))
        } else {
            VStack(alignment: .leading, spacing: 0) {
                AssistantCardHead(title: l10n.t(OrbitL10n.Common.guideCheckMachine, machine))
                AssistantDivider()
                VStack(alignment: .leading, spacing: 10) {
                    AssistantNote(l10n.t(OrbitL10n.Common.guideCheckMachineDesc, machine))
                    ForEach(offer.items, id: \.probe) { item in
                        Toggle(isOn: Binding(get: { changed[item.probe] ?? item.selected }, set: { changed[item.probe] = $0 })) {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(item.label).font(AssistantType.card).foregroundStyle(AssistantInk.text1)
                                AssistantNote(item.note)
                            }
                            .multilineTextAlignment(.leading)
                        }
                        .toggleStyle(AssistantCheckbox())
                    }
                    AssistantNote(l10n.t(OrbitL10n.Common.guideCollectPrivacy))
                }
                .assistantCardRow()
                AssistantDivider()
                AssistantCardFoot {
                    Button(l10n.t(OrbitL10n.Common.cancel)) { store.putAway.insert(card) }
                        .buttonStyle(AssistantTextButton())
                    Button(l10n.t(asking ? OrbitL10n.Common.guideAsking : OrbitL10n.Common.guideCollect)) {
                        let probes = chosen
                        Task { await store.panel.collect(probes, from: offer) }
                    }
                    .buttonStyle(AssistantPrimaryButton())
                    .disabled(chosen.isEmpty)
                }
            }
            .assistantCard()
            .disabled(asking)
        }
    }
}

/// One collection: waiting on the machine, collected and read before it is sent, or sent. Only Send to the assistant
/// puts it in front of the model.
struct AssistantCheckCard: View {
    @Environment(\.l10n) private var l10n
    let panel: HelpAskPanelModel
    let check: GuideCheck

    var body: some View {
        if check.state == .collecting {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    AssistantNote(l10n.t(OrbitL10n.Common.guideCollecting, ["machine": .text(check.machine)]))
                    Spacer(minLength: 0)
                    Button(l10n.t(OrbitL10n.Common.cancel)) { Task { await panel.discard(check) } }
                        .buttonStyle(AssistantTextButton())
                }
                .assistantCardRow()
            }
            .assistantCard()
            .disabled(panel.pressing.contains(check.id))
        } else {
            VStack(alignment: .leading, spacing: 8) {
                AssistantNote(l10n.t(check.state == .sent ? OrbitL10n.Common.guideChecksSent : OrbitL10n.Common.guideChecksCollected,
                                     ["machine": .text(check.machine), "time": .text(HelpAskLogic.time(check.collectedAt, l10n: l10n))]))
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(check.results.enumerated()), id: \.offset) { index, result in
                        if index > 0 { AssistantDivider() }
                        AssistantCheckResult(result: result)
                    }
                    if check.state == .collected {
                        AssistantDivider()
                        AssistantCardFoot {
                            Button(l10n.t(OrbitL10n.Common.guideDiscard)) { Task { await panel.discard(check) } }
                                .buttonStyle(AssistantTextButton())
                            Button(l10n.t(OrbitL10n.Common.guideSendChecks)) { Task { await panel.send(check) } }
                                .buttonStyle(AssistantPrimaryButton())
                                .disabled(panel.working)
                        }
                    }
                }
                .assistantCard()
                .disabled(panel.pressing.contains(check.id))
            }
        }
    }
}

/// One collected check: its name, the line that says most, and the whole of it under View.
private struct AssistantCheckResult: View {
    @Environment(\.l10n) private var l10n
    let result: GuideCheckResult
    @State private var open = false

    var body: some View {
        let log = result.probe.name == "runner-log"
        let lines = result.refused != nil ? [] : log ? result.lines : HelpAskLogic.factLines(result.facts)
        let title = log && result.refused == nil
            ? l10n.t(OrbitL10n.Common.guideLogLines, ["label": .text(result.label), "count": .text(String(lines.count))]) : result.label
        let summary = result.refused
            ?? (log ? lines.last ?? l10n.t(OrbitL10n.Common.guideNoLines)
                : lines.isEmpty ? l10n.t(OrbitL10n.Common.guideNothingFound) : lines.joined(separator: " · "))
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).font(AssistantType.card).foregroundStyle(AssistantInk.text1)
                    AssistantNote(summary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if !lines.isEmpty {
                    Button(l10n.t(open ? OrbitL10n.Common.guideHide : OrbitL10n.Common.guideView)) { open.toggle() }
                        .buttonStyle(AssistantLinkButton())
                }
            }
            if open { AssistantLines(text: lines.joined(separator: "\n")) }
        }
        .assistantCardRow()
    }
}

// MARK: - a report to the administrators

/// A bug report or a feature request the assistant filled in. The person reads it, who gets it and what goes with it;
/// nothing is sent before they confirm. What the administrators say afterwards is on the same card.
struct AssistantFeedbackCard: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.dynamicTypeSize) private var typeSize
    let store: AssistantStore
    let card: GuideFeedbackCard
    /// Every report of the conversation: an unsent one before the last of them folds.
    let cards: [GuideFeedbackCard]
    /// What the page this conversation was opened from is called.
    let page: String?
    @State private var showsSent = false
    @State private var showsAll = false
    /// The middle of an update's first line, where its dot stands: measured, as a line grows faster than a scaled metric.
    @State private var firstLine: CGFloat = 8.5
    /// The updates that were unread when the card was drawn: their dots stay while the person reads.
    @State private var fresh: Set<String> = []
    /// The updates that stand on screen now.
    @State private var onScreen: Set<String> = []

    static func statusKey(_ status: UserFeedbackStatus) -> String {
        switch status {
        case .new: return OrbitL10n.Common.feedbackStatusNew
        case .planned: return OrbitL10n.Common.feedbackStatusPlanned
        case .resolved: return OrbitL10n.Common.feedbackStatusResolved
        case .declined: return OrbitL10n.Common.feedbackStatusDeclined
        }
    }

    var body: some View {
        if card.state == .sent {
            sent
        } else if !store.putAway.contains(card.id) {
            if HelpAskLogic.foldsDraft(card, in: cards, opened: store.edits(of: card).opened) { earlierDraft } else { drafted }
        }
    }

    private func kindName(_ kind: GuideFeedbackKind?) -> String {
        l10n.t(kind == .request ? OrbitL10n.Common.feedbackRequest : OrbitL10n.Common.feedbackBug)
    }

    // MARK: before it is sent

    private var draft: Binding<AssistantStore.ReportEdits> {
        Binding(get: { store.edits(of: card) }, set: { store.reports[card.id] = $0 })
    }

    /// Words, and what stands at their right: under them at an accessibility size, as in `AssistantCardHead`.
    private func row(spacing: CGFloat, @ViewBuilder _ content: () -> some View) -> some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(alignment: .top, spacing: spacing))
        return layout { content() }
    }

    /// One line in place of a draft the conversation has a later card for.
    private var earlierDraft: some View {
        row(spacing: 8) {
            AssistantNote(l10n.t(OrbitL10n.Common.feedbackEarlierDraft)).frame(maxWidth: .infinity, alignment: .leading)
            Button(l10n.t(OrbitL10n.Common.feedbackEarlierShow)) { draft.wrappedValue.opened = true }
                .buttonStyle(AssistantLinkButton())
        }
        .assistantCardRow()
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(AssistantInk.border, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
    }

    @ViewBuilder private var drafted: some View {
        let edits = store.edits(of: card)
        let images = card.attachmentIds.filter { !edits.leftOut.contains($0) }
        let empty = edits.title.allSatisfy(\.isWhitespace) || edits.report.allSatisfy(\.isWhitespace)
        VStack(alignment: .leading, spacing: 0) {
            AssistantCardHead(title: l10n.t(OrbitL10n.Common.feedbackHead), tag: l10n.t(OrbitL10n.Common.feedbackDrafted))
            AssistantDivider()
            VStack(alignment: .leading, spacing: 8) {
                if edits.editing {
                    Picker(l10n.t(OrbitL10n.Common.feedbackKindAria), selection: draft.kind) {
                        ForEach(GuideFeedbackKind.allCases, id: \.self) { Text(kindName($0)).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .fixedSize()
                    field(OrbitL10n.Common.feedbackTitleAria, text: draft.title, limit: GuideFeedbackCard.titleLimit, lines: 1...3)
                    field(OrbitL10n.Common.feedbackReportAria, text: draft.report, limit: GuideFeedbackCard.reportLimit, lines: 4...16)
                } else {
                    Text(l10n.t(OrbitL10n.Common.feedbackSentLine, ["kind": .text(kindName(edits.kind)), "title": .text(edits.title)]))
                        .font(AssistantType.card.weight(.semibold))
                        .foregroundStyle(AssistantInk.text1)
                    report(edits.report)
                }
                if !images.isEmpty { AssistantImages(ids: images) { draft.wrappedValue.leftOut.insert($0) } }
            }
            .assistantCardRow()
            AssistantDivider()
            VStack(alignment: .leading, spacing: 4) {
                Text(l10n.t(card.receivable ? OrbitL10n.Common.feedbackGoesToAdmins : OrbitL10n.Common.feedbackNoAdmin))
                    .font(AssistantType.card.weight(.semibold)).foregroundStyle(AssistantInk.text1)
                AssistantNote(l10n.t(OrbitL10n.Common.feedbackSendsYou))
                if let page {
                    Toggle(isOn: draft.includePage) {
                        AssistantNote(l10n.t(OrbitL10n.Common.feedbackSendsPage, ["page": .text(page)]))
                    }
                    .toggleStyle(AssistantCheckbox())
                }
                AssistantNote(l10n.t(images.isEmpty ? OrbitL10n.Common.feedbackSendsOnly : OrbitL10n.Common.feedbackSendsOnlyImages))
                if let problem = edits.problem {
                    Text(problem)
                        .font(AssistantType.note)
                        .foregroundStyle(AssistantInk.warning)
                        .assistantCardRow()
                        .background(AssistantInk.warningBg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
            }
            .assistantCardRow()
            AssistantDivider()
            AssistantCardFoot {
                Button(l10n.t(OrbitL10n.Common.dismiss)) { store.putAway.insert(card.id) }
                    .buttonStyle(AssistantTextButton())
                Button(l10n.t(edits.editing ? OrbitL10n.Common.done : OrbitL10n.Common.edit)) { draft.wrappedValue.editing.toggle() }
                    .buttonStyle(AssistantTextButton())
                    .disabled(edits.editing && empty)
                Button(l10n.t(edits.problem != nil ? OrbitL10n.Common.feedbackTryAgain : OrbitL10n.Common.feedbackSend)) {
                    Task { await store.sendReport(card, page: page) }
                }
                .buttonStyle(AssistantPrimaryButton())
                .disabled(!card.receivable || empty)
            }
        }
        .assistantCard()
        .disabled(store.panel.pressing.contains(card.id))
    }

    private func field(_ label: String, text: Binding<String>, limit: Int, lines: ClosedRange<Int>) -> some View {
        TextField(l10n.t(label), text: Binding(get: { text.wrappedValue }, set: { text.wrappedValue = String($0.prefix(limit)) }), axis: .vertical)
            .textFieldStyle(.plain)
            .labelsHidden()
            .font(AssistantType.card)
            .foregroundStyle(AssistantInk.text1)
            .lineLimit(lines)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(AssistantInk.border))
            .accessibilityLabel(l10n.t(label))
    }

    /// The report as plain text, the headings the server writes in it small grey labels, with a short gap for the empty
    /// line between two sections (the web's layout). The sender's language may be another one than the reader's.
    private func report(_ text: String) -> some View {
        let keys = [OrbitL10n.Server.feedbackDid, OrbitL10n.Server.feedbackHappened, OrbitL10n.Server.feedbackExpected,
                    OrbitL10n.Server.feedbackWhere, OrbitL10n.Server.feedbackOften, OrbitL10n.Server.feedbackDifficulty,
                    OrbitL10n.Server.feedbackWish]
        let english = OrbitL10n(.en)
        let headings = Set(keys.flatMap { [l10n.t($0), english.t($0)] })
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(text.components(separatedBy: "\n").enumerated()), id: \.offset) { _, line in
                if line.isEmpty {
                    Color.clear.frame(height: 6)
                } else if headings.contains(line) {
                    Text(line).font(AssistantType.note.weight(.semibold)).foregroundStyle(AssistantInk.text2)
                } else {
                    Text(line).font(AssistantType.card).foregroundStyle(AssistantInk.text1)
                }
            }
        }
        .textSelection(.enabled)
    }

    // MARK: once it is sent

    private var sent: some View {
        let updates = HelpAskLogic.updates(of: card, fresh: fresh, all: showsAll)
        return VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 10) {
                row(spacing: 10) {
                    VStack(alignment: .leading, spacing: 1) {
                        AssistantNote(l10n.t(card.feedback == .request ? OrbitL10n.Common.feedbackYourRequest : OrbitL10n.Common.feedbackYourBug))
                        Text(card.title).font(AssistantType.card.weight(.semibold)).foregroundStyle(AssistantInk.text1).textSelection(.enabled)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if let status = card.status { statusTag(status) }
                }
                ForEach(updates.shown) { update in
                    self.update(update, last: update.id == updates.shown.last?.id, earlier: updates.earlier)
                }
            }
            .assistantCardRow()
            AssistantDivider()
            VStack(alignment: .leading, spacing: 8) {
                row(spacing: 8) {
                    AssistantNote(l10n.t(OrbitL10n.Common.feedbackSentAt, ["time": .text(HelpAskLogic.time(card.sentAt, l10n: l10n))]))
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button(l10n.t(showsSent ? OrbitL10n.Common.feedbackHideSent : OrbitL10n.Common.feedbackShowSent)) { showsSent.toggle() }
                        .buttonStyle(AssistantLinkButton())
                }
                if showsSent {
                    AssistantLines(text: card.report)
                    if !card.attachmentIds.isEmpty { AssistantImages(ids: card.attachmentIds) }
                }
            }
            .assistantCardRow()
        }
        .assistantCard()
        .background {
            Text(verbatim: " ").font(AssistantType.card).hidden()
                .onGeometryChange(for: CGFloat.self) { $0.size.height / 2 } action: { firstLine = $0 }
        }
        .onChange(of: card.updates, initial: true) { _, updates in
            fresh.formUnion(updates.filter { !$0.read }.map(\.id))
        }
        // Not in passing: a conversation is drawn at its top before it scrolls to its end.
        .task(id: seen) {
            guard seen != nil else { return }
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            // On its own: reading them changes `seen`, which ends this task.
            Task { await store.panel.markUpdatesRead(card) }
        }
    }

    /// The update whose being on screen makes the unread ones read, while it is.
    private var seen: String? {
        HelpAskLogic.updateToSee(on: card).flatMap { onScreen.contains($0.id) ? $0.id : nil }
    }

    /// Where the report stands. While nobody has decided on it, that it was sent.
    private func statusTag(_ status: UserFeedbackStatus) -> some View {
        let ink: Color
        switch status {
        case .new, .declined: ink = AssistantInk.text2
        case .planned: ink = AssistantInk.warning
        case .resolved: ink = AssistantInk.successSolid
        }
        return Text(l10n.t(status == .new ? OrbitL10n.Common.feedbackSent : Self.statusKey(status)))
            .font(AssistantType.tag)
            .foregroundStyle(ink)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(ink.opacity(0.13), in: Capsule())
            .fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: true)
    }

    private func update(_ update: FeedbackUpdate, last: Bool, earlier: Int) -> some View {
        let unread = !update.read || fresh.contains(update.id)
        let marked = update.status.map { l10n.t(OrbitL10n.Common.feedbackMarked, ["status": .text(l10n.t(Self.statusKey($0)))]) }
        let note = update.note.flatMap { $0.isEmpty ? nil : $0 }
        return VStack(alignment: .leading, spacing: 1) {
            if let text = note ?? marked {
                Text(text).font(AssistantType.card).foregroundStyle(AssistantInk.text1).textSelection(.enabled)
            }
            FlowLayout(spacing: 4) {
                AssistantNote([HelpAskLogic.time(update.at, l10n: l10n), note == nil ? nil : marked].compactMap { $0 }.joined(separator: " · "))
                if last, earlier > 0 {
                    AssistantNote("·")
                    Button(l10n.t(OrbitL10n.Common.feedbackEarlier, ["count": .number(earlier)])) { showsAll = true }
                        .buttonStyle(AssistantLinkButton())
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, 16)
        .overlay(alignment: .topLeading) {
            Circle().fill(unread ? AssistantInk.error : AssistantInk.border)
                .frame(width: 7, height: 7)
                .padding(.top, firstLine - 3.5)
                .accessibilityElement()
                .accessibilityLabel(l10n.t(OrbitL10n.Common.feedbackNew))
                .accessibilityHidden(!unread)
        }
        .overlay(alignment: .topLeading) {
            // Down to the next dot, across the gap between the two.
            if !last { AssistantInk.borderSubtle.frame(width: 1).padding(.top, firstLine + 7.5).padding(.leading, 3).padding(.bottom, -firstLine - 2.5) }
        }
        .onGeometryChange(for: Bool.self) { geometry in
            guard let shown = geometry.bounds(of: .scrollView) else { return false }
            return shown.contains(CGPoint(x: geometry.size.width / 2, y: geometry.size.height / 2))
        } action: { visible in
            if visible { onScreen.insert(update.id) } else { onScreen.remove(update.id) }
        }
    }
}
