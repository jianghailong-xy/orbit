import SwiftUI
import OrbitKit

// MARK: - "Is this project done?", its receipt, and "Why is this project not done?"

/// The closing cards, drawn from what they are given and from nothing else — the coordinator
/// conversation's cards (`ApprovalCards.swift`) and the project page's own Review / Record as done…
/// (`ProjectsView`) both draw these, the way the browser's `ProjectDoneCard` and
/// `ProjectWhyNotDoneCard` are drawn by `SessionProjectSettlementCard` and `ProjectDoneDialog`.
///
/// Every word is OrbitKit's `ProjectDone`, held to the browser's `lib/projectDone.ts` by
/// `ProjectDoneCopyParityTests`; every number is the server's (`derivedDone.counts`), and nothing
/// here counts anything itself.

/// "Is this project done?" — the coordinator's call, Done when, what Orbit can't prove, what Orbit
/// checked, and the two answers — or, once the project is recorded done, its receipt.
///
/// The look is the start card's: the same blue surface and header, the same white grouped panels.
/// In the coordinator conversation it is a preview that opens this whole card in the review sheet
/// (the row hands `ApprovalReviewLayout` its review target); over the project page nobody does, and
/// it is drawn whole.
struct ProjectDoneCard: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app: AppModel?
    private var done: ProjectDone.Words { ProjectDone.Words(l10n) }
    let subject: ProjectDoneSubject
    /// The coordinator's request, or nil for a card nobody asked for — the server's done check then
    /// stands in for gaps.
    let request: DoneRequest?
    /// When the coordinator asked; nil when nobody did.
    let askedAt: String?
    /// When the owner confirmed the criteria, for the Orbit checked line; nil when unread.
    let confirmedAt: String?
    /// Who confirmed them.
    var confirmedById: String? = nil
    /// How many open items, and how many landings, the Orbit checked line counts.
    let openItems: Int
    let running: Int
    /// What a press here recorded, before the reads catch up with it.
    let record: ProjectDoneRecord?
    /// Whether the seal a press would name has been read: the press is dark until it has.
    let sealRead: Bool
    /// A press the door did not take, in its own words.
    var error: String? = nil
    var doneCheck: ProjectDoneCheck? = nil
    let onRecord: () async -> Void
    /// "Not yet…", answered with the owner's note — nil where there is no request or escalation to
    /// answer. Says whether the note went.
    var onNotYet: ((String) async -> Bool)? = nil
    /// 1-tap "Ask coordinator ›" inside ON_PROJECT_BRANCH findings.
    var onAskCoordinatorToLand: (() async -> Bool)? = nil
    /// Cancel on an owner-initiated manual close-out sheet (no badge lit).
    var onCancel: (() -> Void)? = nil
    /// True while Orbit escalated this card (`RECORD_AS_DONE`, no open `DONE_REQUEST`).
    var escalated = false
    /// True when opened manually from the Project page ("Record as done…").
    var ownerInitiated = false
    /// True when no live coordinator conversation is bound.
    var coordinatorEnded = false
    /// Reopen project, on the receipt.
    var onReopen: (() async -> Void)? = nil
    /// Open, Change, Move to a follow-up… and Confirm… (`ProjectDoneFollowUps.swift`).
    var followUps = ProjectDoneFollowUpActions()
    /// Settings › Translation: "Translated · Show original" under the coordinator's call — under the
    /// meta line on a card nobody asked for — and its press, which flips the project's words
    /// (`subject` is given as drawn, `ProjectDoneSubject.shown`) and the request together.
    var translationFoot: [SessionTranslation.FootPart] = []
    var onFlipTranslation: () -> Void = {}
    /// The last Not yet… note could not be translated and was not sent: the line to draw — why ("…, so
    /// your answer wasn't sent", or "Couldn't translate, so it wasn't sent") · Retry · Send as written,
    /// Send as written going through `onNotYetAsWritten`. Nil while nothing was refused.
    var notYetRefused: [SessionTranslation.FootPart]? = nil
    var onNotYetAsWritten: ((String) async -> Bool)? = nil

    @Environment(\.inApprovalReview) private var inReview
    @Environment(\.dismissApprovalReview) private var dismissReview
    @State private var recording = false
    @State private var notYetOpen = false
    @State private var note = ""
    @State private var sending = false
    /// Nil until the reader folds or unfolds Done when: it starts open up to twelve criteria.
    @State private var criteriaOpen: Bool?
    @State private var moving: MoveCriterionSubject?
    @State private var confirming: ConfirmCriterionSubject?
    /// The Done when rows pressed open past their three lines.
    @State private var openCriteria: Set<String> = []

    var body: some View {
        if ProjectDone.recorded(subject, record: record) {
            // Recorded while its review was open: the receipt takes the review's place.
            if inReview {
                ScrollView {
                    ProjectDoneReceiptCard(subject: subject, record: record, onReopen: onReopen).padding()
                }
                .navigationTitle(done.thisProjectIsDone)
            } else {
                ProjectDoneReceiptCard(subject: subject, record: record, onReopen: onReopen)
            }
        } else {
            question
        }
    }

    private var counts: ProjectDoneCounts? { subject.counts }
    private var gaps: [AcceptedGap] { ProjectDone.gaps(subject, request: request) }

    /// How long the coordinator's request has waited ("waiting 25m"); nil for a card nobody asked
    /// for, or a request whose instant this build cannot read.
    private var waiting: String? {
        guard request != nil else { return nil }
        return ProjectDone.requestWaiting(askedAt, l10n: l10n)
    }

    private var isOverride: Bool {
        ProjectDone.recordLabel(counts, asked: request != nil, check: doneCheck) == ProjectDone.en.recordAsDoneAnyway
    }

    private var canNotYet: Bool {
        onNotYet != nil && (request != nil || escalated)
    }

    private var noteRequired: Bool { request != nil }

    private var manualMode: Bool { request == nil && !escalated && ownerInitiated }

    private var question: some View {
        ApprovalReviewLayout(title: manualMode ? done.recordHeading : done.heading,
                             subtitle: subject.title,
                             symbol: "checkmark.circle", tone: .blue,
                             summary: "\(subject.title) · \(ProjectDone.cardTally(subject, l10n: l10n))",
                             badge: doneQuestionBadge(l10n)) {
            content
        } actions: {
            ApprovalActions {
                if notYetOpen, let onNotYet {
                    sendButton(onNotYet)
                    backButton
                } else if escalated && isOverride && canNotYet {
                    notYetPrimaryButton
                    recordOverrideButton
                } else if manualMode {
                    if let onCancel { cancelButton(onCancel) }
                    if isOverride { recordOverrideButton } else { recordButton }
                } else {
                    if isOverride { recordOverrideButton } else { recordButton }
                    if canNotYet { notYetButton }
                }
            }
        }
        .sheet(item: $moving) { moving in
            if let move = followUps.move {
                MoveCriterionSheet(subject: moving, move: move, openProjects: followUps.openProjects)
            }
        }
        .sheet(item: $confirming) { confirming in
            if let confirm = followUps.confirm {
                ConfirmCriterionSheet(subject: confirming, confirm: confirm, upload: followUps.upload)
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        Text(ProjectDone.meta(projectTitle: subject.title, asked: request != nil, waiting: waiting,
                              escalated: escalated, ownerInitiated: ownerInitiated, l10n: l10n))
            .font(.orbitLabel).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        if request == nil {
            TranslationFootView(parts: translationFoot) { _ in onFlipTranslation() }
        }
        if let request {
            DoneSectionHead(title: done.coordinatorCall)
            DonePanel {
                Text(request.judgment)
                    .font(.orbitProse)
                    .fixedSize(horizontal: false, vertical: true)
                    .doneRow()
            }
            TranslationFootView(parts: translationFoot) { _ in onFlipTranslation() }
        }
        doneWhen
        if request != nil { ProjectDoneGapList(subject: subject, gaps: gaps, showNoMergeNotice: true) }
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.green)
            Text(ProjectDone.orbitCheckedLine(counts: counts, confirmedAt: confirmedAt,
                                              openItems: openItems, running: running, l10n: l10n,
                                              confirmedById: confirmedById, reader: app?.teamReader))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(.orbitLabel)
        if request == nil, let findings = doneCheck?.findings, !findings.isEmpty {
            DoneFindingsView(subject: subject, findings: findings, openTask: followUps.openTask,
                             onMove: followUps.move == nil ? nil : { finding in
                                 moving = MoveCriterionSubject(subject: subject, finding: finding)
                             },
                             onAskCoordinatorToLand: (!coordinatorEnded && onAskCoordinatorToLand != nil) ? {
                                 askToLand()
                             } : nil,
                             landBusy: sending || recording)
        } else if request != nil {
            // Wraps rather than truncates: in the transcript's list a Text that may shrink is cut
            // to one line, and the row comes out short enough to leave the card's buttons below
            // the list's end, out of the scroll's reach.
            Text(done.recordingExplanation).font(.orbitProse)
                .fixedSize(horizontal: false, vertical: true)
        }
        if let error {
            Text("\(done.notRecorded) — \(error)")
                .font(.orbitLabel).foregroundStyle(Color.red)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        if notYetOpen {
            VStack(alignment: .leading, spacing: 6) {
                if !noteRequired {
                    Text(done.notYetOptionalLabel)
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                        .fixedSize(horizontal: false, vertical: true)
                }
                TextField(noteRequired ? done.missingBeforeDone : done.notYetOptionalPlaceholder,
                          text: $note, axis: .vertical)
                    .lineLimit(2...5)
                    .font(.orbitProse)
                    .textFieldStyle(.roundedBorder)
                    .disabled(sending)
                Text(noteRequired ? done.notYetHint : done.notYetEscalatedHint)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let refusedFoot = notYetRefused, let onNotYet {
                    TranslationFootView(parts: refusedFoot) { action in
                        decline(action == .sendAsWritten ? (onNotYetAsWritten ?? onNotYet) : onNotYet)
                    }
                }
            }
        }
    }

    /// How many criteria Done when shows open before it folds behind Show all (the browser's
    /// `DONE_WHEN_OPEN_UP_TO`).
    private static let openUpTo = 12

    /// Done when: the counts, and every criterion — open up to twelve, one toggle away beyond.
    @ViewBuilder
    private var doneWhen: some View {
        let criteria = subject.derivedDone?.criteria ?? []
        let count = counts?.criteria ?? criteria.count
        let open = criteriaOpen ?? (count <= Self.openUpTo)
        DoneSectionHead(title: ProjectDone.doneWhenHead(count, l10n: l10n),
                        aside: count > Self.openUpTo ? (open ? done.showLess : ProjectDone.showAll(count, l10n: l10n)) : nil,
                        onAside: { criteriaOpen = !open })
        Text(ProjectDone.cardTally(subject, l10n: l10n))
            .font(.orbitLabel).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        if open, !criteria.isEmpty {
            DonePanel {
                ForEach(Array(criteria.enumerated()), id: \.element.id) { index, criterion in
                    if index > 0 { Divider() }
                    criterionRow(criterion, index: index)
                }
            }
        }
        if !subject.criteriaMovedOut.isEmpty {
            MovedOutLines(movedOut: subject.criteriaMovedOut)
        }
    }

    /// One Done when row: the number, the words, and — at the trailing edge — met or not, with who
    /// confirmed it or where its work is (`criterionRowState`); Confirm… on an unmet criterion met
    /// by confirmation.
    private func criterionRow(_ criterion: ProjectDoneCriterion, index: Int) -> some View {
        let item = subject.criterion(criterion.definitionId)
        let state = ProjectDone.criterionRowState(criterion, main: subject.main, l10n: l10n, reader: app?.teamReader)
        let confirmed = criterion.satisfiedBy == .confirmation && criterion.satisfied
            ? ProjectDone.confirmationLine(criterion.confirmation?.current, l10n: l10n, reader: app?.teamReader) : nil
        let canConfirm = criterion.satisfiedBy == .confirmation && !criterion.satisfied
            && followUps.confirm != nil && item != nil
        let tint = state.warn ? ProjectPalette.warningInk : criterion.satisfied ? Color.green : Color.red
        let expanded = openCriteria.contains(criterion.id)
        // The state goes under the words, not beside them: two wrapping texts side by side
        // squeezed a long criterion into a narrow column, and their heights came out wrong in the
        // transcript's list (a blank band above the row, the card drawn over the row above it).
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text("\(item?.ordinal ?? index + 1)")
                .font(.orbitLabel).monospacedDigit().foregroundStyle(.secondary)
                .frame(minWidth: 14, alignment: .leading)
            VStack(alignment: .leading, spacing: 4) {
                // Three lines until pressed: a criterion can run to a paragraph, and six of them
                // pushed the answers screens below the question.
                Text(item?.text ?? criterion.definitionId).font(.orbitSubtext)
                    .lineLimit(expanded ? nil : 3)
                    .fixedSize(horizontal: false, vertical: true)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        if expanded { openCriteria.remove(criterion.id) } else { openCriteria.insert(criterion.id) }
                    }
                Label {
                    Text(state.text.prefix(1).uppercased() + state.text.dropFirst())
                        .fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Image(systemName: state.warn ? "exclamationmark.circle.fill"
                          : criterion.satisfied ? "checkmark.circle.fill" : "circle")
                }
                .labelStyle(DoneStateLabelStyle())
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(tint)
                if let confirmed {
                    Text(confirmed).font(.orbitLabel).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if canConfirm, let item {
                    Button(ProjectDone.confirmLabel(criterion.confirmation, l10n: l10n)) {
                        confirming = ConfirmCriterionSubject(criterionID: item.id, ordinal: item.ordinal,
                                                             text: item.text,
                                                             verificationMethod: item.verificationMethod,
                                                             revision: item.revision)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .accessibilityIdentifier("done-confirm-\(item.ordinal)")
                }
            }
        }
        .doneRow()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("done-criterion-\(item?.ordinal ?? index + 1)")
    }

    // MARK: the answers

    /// One press, one write: the seal and the gaps the card shows (`ProjectDone.body`).
    private var recordButton: some View {
        Button {
            guard sealRead, !recording else { return }
            PlatformHaptics.tap()
            recording = true
            Task {
                await onRecord()
                recording = false
            }
        } label: {
            Text(ProjectDone.recordLabel(counts, asked: request != nil, check: doneCheck, l10n: l10n)).approvalActionLabel()
        }
        .buttonStyle(.borderedProminent)
        .disabled(recording || !sealRead)
    }

    private var recordOverrideButton: some View {
        Button {
            guard sealRead, !recording else { return }
            PlatformHaptics.tap()
            recording = true
            Task {
                await onRecord()
                recording = false
            }
        } label: {
            Text(ProjectDone.recordLabel(counts, asked: request != nil, check: doneCheck, l10n: l10n)).approvalActionLabel()
        }
        .buttonStyle(.bordered)
        .tint(ProjectPalette.warningInk)
        .disabled(recording || !sealRead)
    }

    private var notYetButton: some View {
        Button {
            PlatformHaptics.tap()
            notYetOpen = true
        } label: {
            Text(done.notYet).approvalActionLabel()
        }
        .buttonStyle(.bordered)
        .disabled(recording || sending)
    }

    private var notYetPrimaryButton: some View {
        Button {
            PlatformHaptics.tap()
            notYetOpen = true
        } label: {
            Text(done.notYet).approvalActionLabel()
        }
        .buttonStyle(.borderedProminent)
        .disabled(recording || sending)
    }

    private func cancelButton(_ onCancel: @escaping () -> Void) -> some View {
        Button {
            PlatformHaptics.tap()
            onCancel()
        } label: {
            Text(done.cancel).approvalActionLabel()
        }
        .buttonStyle(.bordered)
        .disabled(recording || sending)
    }

    private func askToLand() {
        guard let onAskCoordinatorToLand, !sending else { return }
        PlatformHaptics.tap()
        sending = true
        Task {
            let sent = await onAskCoordinatorToLand()
            sending = false
            if sent && inReview { dismissReview() }
        }
    }

    private func decline(_ send: @escaping (String) async -> Bool) {
        let trimmed = ProjectDone.declineNote(note) ?? ""
        guard (!noteRequired || !trimmed.isEmpty), !sending else { return }
        PlatformHaptics.tap()
        sending = true
        Task {
            if await send(trimmed) {
                note = ""
                notYetOpen = false
                if inReview { dismissReview() }
            }
            sending = false
        }
    }

    private func sendButton(_ send: @escaping (String) async -> Bool) -> some View {
        Button {
            decline(send)
        } label: {
            Text(!noteRequired && coordinatorEnded ? done.keepProjectOpen : done.sendToCoordinator)
                .approvalActionLabel()
        }
        .buttonStyle(.borderedProminent)
        .disabled(sending || (noteRequired && ProjectDone.declineNote(note) == nil))
    }

    private var backButton: some View {
        Button {
            notYetOpen = false
        } label: {
            Text(done.back).approvalActionLabel()
        }
        .buttonStyle(.bordered)
        .disabled(sending)
    }
}

/// What Orbit can't prove: each gap under the criterion it names, why Orbit cannot prove it, and
/// what the coordinator checked instead — three at a time, the rest one press away.
struct ProjectDoneGapList: View {
    @Environment(\.l10n) private var l10n
    private var done: ProjectDone.Words { ProjectDone.Words(l10n) }
    let subject: ProjectDoneSubject
    let gaps: [AcceptedGap]
    var showNoMergeNotice: Bool = false
    @State private var expanded = false

    var body: some View {
        DoneSectionHead(title: ProjectDone.gapsHead(gaps.count, l10n: l10n))
        if gaps.isEmpty {
            Text(done.noGaps)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            let shown = expanded ? gaps : Array(gaps.prefix(3))
            DonePanel {
                ForEach(Array(shown.enumerated()), id: \.offset) { index, gap in
                    if index > 0 { Divider() }
                    row(gap, index: index)
                }
            }
            if !expanded, gaps.count > shown.count {
                Button {
                    expanded = true
                } label: {
                    Text(ProjectDone.showAll(gaps.count, l10n: l10n)).font(.orbitLabel).foregroundStyle(Color.blue)
                }
                .buttonStyle(.plain)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if showNoMergeNotice, ProjectDone.hasOnProjectBranchGap(gaps) {
                Text(done.checkOnProjectBranchNoMerge)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func row(_ gap: AcceptedGap, index: Int) -> some View {
        let item = subject.criterion(gap.criterionKey)
        return HStack(alignment: .top, spacing: 8) {
            DoneOrdinal(text: "\(item?.ordinal ?? index + 1)")
            VStack(alignment: .leading, spacing: 3) {
                Text(gap.title ?? item?.text ?? gap.criterionKey)
                    .font(.orbitSubtext.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                if let why = gap.whyNotProven {
                    Text(why).font(.orbitLabel).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let checked = ProjectDone.checkedLine(gap, l10n: l10n) {
                    (Text(l10n.t(OrbitL10n.Projects.doneGapChecked) + " ").bold().foregroundStyle(Color.green)
                        + Text(checked))
                        .font(.orbitLabel)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
        }
        .doneRow()
    }
}

/// The record a press leaves — "This project is done", who recorded it and when, what was accepted,
/// and the way back: Reopen project.
struct ProjectDoneReceiptCard: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app: AppModel?
    private var done: ProjectDone.Words { ProjectDone.Words(l10n) }
    let subject: ProjectDoneSubject
    let record: ProjectDoneRecord?
    var onReopen: (() async -> Void)? = nil
    @State private var reopening = false
    @State private var acceptedOpen = false

    var body: some View {
        let accepted = ProjectDone.accepted(subject, record: record)
        let recorder = ProjectDone.recorder(subject, record: record, reader: app?.teamReader, l10n: l10n)
        VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
            ApprovalHeader(symbol: "checkmark.circle.fill", title: done.thisProjectIsDone,
                           tone: .green, badge: done.provenance)
            Text(ProjectDone.receiptMeta(subject, record: record, l10n: l10n, reader: app?.teamReader))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(ProjectDone.receiptLine(subject, record: record, l10n: l10n, reader: app?.teamReader))
                .font(.orbitProse.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(ProjectDone.receiptTally(subject, record: record, l10n: l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            if !accepted.isEmpty {
                Button {
                    acceptedOpen.toggle()
                } label: {
                    Text(acceptedOpen ? done.showLess : done.seeWhatAccepted(by: recorder))
                        .font(.orbitLabel).foregroundStyle(Color.blue)
                }
                .buttonStyle(.plain)
                if acceptedOpen {
                    ProjectDoneGapList(subject: subject, gaps: accepted)
                }
            }
            if let onReopen {
                ApprovalActions {
                    Button {
                        guard !reopening else { return }
                        PlatformHaptics.tap()
                        reopening = true
                        Task {
                            await onReopen()
                            reopening = false
                        }
                    } label: {
                        Text(done.reopenProject).approvalActionLabel()
                    }
                    .cardAction(.secondary)
                    .disabled(reopening)
                }
            }
        }
        .approvalChrome(.green, mac: MacCardFace(title: done.thisProjectIsDone,
                                                 chip: .init(text: done.provenance), hasActions: false))
    }
}

/// "Why is this project not done?" — the criteria the projection is waiting on, in two groups: the
/// work (and who has it), and the calls only the owner can make. Read off each criterion's own
/// answer (`ProjectDone.WhyNotDone`); nothing here decides what landed.
struct ProjectNotDoneCard: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app: AppModel?
    private var done: ProjectDone.Words { ProjectDone.Words(l10n) }
    let subject: ProjectDoneSubject
    /// Settings › Translation: the language the criteria are drawn in (`OwnerCardTranslations
    /// .ownerLanguage`), nil for as written.
    var owner: TranslationLanguage? = nil
    @State private var showOriginal = false
    var confirmedAt: String? = nil
    var confirmedById: String? = nil
    var onReopen: (() async -> String?)? = nil
    @State private var reopening = false
    @State private var reopenError: String?
    /// How many open items are with the coordinator — somebody is on the work.
    let withCoordinator: Int
    /// When the coordinator asked to record the project done, or nil while nobody has.
    let askedAt: String?
    var onReview: (() -> Void)? = nil
    var onAskCoordinator: (() -> Void)? = nil

    var body: some View {
        let why = ProjectDone.WhyNotDone(subject: subject, withCoordinator: withCoordinator,
                                         requested: askedAt != nil && onReview != nil)
        VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
            if why.settled(subject) {
                ApprovalHeader(symbol: "checkmark.circle.fill", title: done.thisProjectIsDone,
                               tone: .green, badge: ProjectDone.settledBadge(subject.doneBy, l10n: l10n, doneById: subject.doneById,
                                                                               reader: app?.teamReader))
                tally
                if subject.doneBy == .derived {
                    if let line = ProjectDone.derivedLine(confirmedAt, l10n: l10n, confirmedById: confirmedById, reader: app?.teamReader) {
                        Text(line).font(.orbitLabel).foregroundStyle(.secondary)
                    }
                    if let onReopen {
                        Button {
                            guard !reopening else { return }
                            reopening = true
                            Task {
                                reopenError = await onReopen()
                                reopening = false
                            }
                        } label: { Text(done.reopenProject).approvalActionLabel() }
                        .buttonStyle(.borderless)
                        .disabled(reopening)
                    }
                    if let reopenError { Text(reopenError).font(.orbitLabel).foregroundStyle(.red) }
                }
            } else {
                ApprovalHeader(symbol: "questionmark.circle", title: done.whyHeading, tone: .blue,
                               badge: doneQuestionBadge(l10n))
                if !why.waiting.isEmpty {
                    group(done.waitingOnWork, why.waiting, waiting: true,
                          aside: why.coordinatorOnIt ? "● \(done.coordinatorIsOnIt)" : nil)
                }
                if !why.needsCall.isEmpty {
                    group(done.needsYourCall, why.needsCall, waiting: false,
                          aside: askedAt.map { ProjectDone.askedAside(waiting: ProjectDone.requestWaiting($0, l10n: l10n), l10n: l10n) })
                }
                tally
                TranslationFootView(parts: subject.whyNotDoneFoot(why, owner: owner, showOriginal: showOriginal)) { _ in
                    showOriginal.toggle()
                }
                actions(why)
            }
        }
        .approvalChrome(why.settled(subject) ? .green : .blue)
    }

    private var tally: some View {
        Text(ProjectDone.whyNotDoneTally(subject.derivedDone, main: subject.main, l10n: l10n))
            .font(.orbitLabel).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func group(_ title: String, _ rows: [ProjectDoneCriterion], waiting: Bool,
                       aside: String?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(title)
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .textCase(.uppercase)
                Spacer(minLength: 4)
                if let aside {
                    Text(aside).font(.orbitLabel)
                        .foregroundStyle(waiting ? Color.green : Color.secondary)
                        .lineLimit(1)
                }
            }
            DonePanel {
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, criterion in
                    if index > 0 { Divider() }
                    let item = subject.shown(owner: owner, showOriginal: showOriginal)
                        .criterion(criterion.definitionId)
                    HStack(alignment: .top, spacing: 8) {
                        DoneOrdinal(text: item.map { "\($0.ordinal)" } ?? "•")
                        VStack(alignment: .leading, spacing: 3) {
                            Text(item?.text ?? criterion.definitionId)
                                .font(.orbitSubtext.weight(.semibold))
                                .fixedSize(horizontal: false, vertical: true)
                            Text(ProjectDone.rowState(criterion, main: subject.main, l10n: l10n))
                                .font(.orbitLabel).foregroundStyle(.secondary)
                            Text(ProjectDone.rowDetail(criterion, waitingOnWork: waiting, main: subject.main, l10n: l10n))
                                .font(.orbitLabel).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 0)
                    }
                    .doneRow()
                }
            }
        }
    }

    @ViewBuilder
    private func actions(_ why: ProjectDone.WhyNotDone) -> some View {
        let action = why.action
        if action != nil || why.saysCoordinatorIsOnIt {
            ApprovalActions {
                if action == .review, let onReview {
                    Button {
                        PlatformHaptics.tap()
                        onReview()
                    } label: {
                        Text(done.reviewDoneRequest).approvalActionLabel()
                    }
                    .buttonStyle(.borderedProminent)
                } else if action == .askCoordinator, let onAskCoordinator {
                    Button {
                        PlatformHaptics.tap()
                        onAskCoordinator()
                    } label: {
                        Text(done.askCoordinator).approvalActionLabel()
                    }
                    .buttonStyle(.bordered)
                }
                if why.saysCoordinatorIsOnIt {
                    Text(done.coordinatorIsOnIt)
                        .font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
        }
    }
}

// MARK: - the project page's row

/// The coordinator's request in the project page's Open items: Ready to close, the card's question,
/// who asked and how many gaps it could not prove, and Review — which opens the same card.
struct ProjectDoneRequestRow: View {
    @Environment(\.l10n) private var l10n
    private var done: ProjectDone.Words { ProjectDone.Words(l10n) }
    let row: ProjectOpenItemRow
    let now: Date
    var busy = false
    let onReview: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Circle().fill(Color.orange).frame(width: 8, height: 8)
                Text(done.readyToClose)
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(Color.orange)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(done.heading).font(.orbitSubtext.weight(.semibold))
                Text(ProjectDone.requestRowDetail(row, l10n: l10n))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                Text("\(ProjectPage.who(row)) · \(ProjectPage.waitingLabel(row, now: now))")
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            Button(action: onReview) {
                Text(ProjectPage.actionLabel(.review) ?? "").frame(maxWidth: .infinity)
            }
            .font(.orbitLabel.weight(.semibold))
            .buttonStyle(.borderedProminent)
            .tint(Color.accentColor)
            .buttonBorderShape(.capsule)
            .controlSize(.large)
            .disabled(busy)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        .onTapGesture { if !busy { onReview() } }
    }
}

// MARK: - the pieces

/// The provenance badge beside either card's question (`FROM ORBIT`, as the browser's cards carry
/// it). On a phone the question takes the whole row and the badge would be cut to "FRO…BIT", so it
/// is left off there, as the phone mock leaves it off.
private func doneQuestionBadge(_ l10n: OrbitL10n) -> String? {
    #if os(iOS)
    return nil
    #else
    return ProjectDone.Words(l10n).provenance
    #endif
}

/// A section's head on the done cards: small, upper-cased, secondary — with a press at its trailing
/// edge where the section folds.
private struct DoneSectionHead: View {
    let title: String
    var aside: String? = nil
    var onAside: (() -> Void)? = nil

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(title)
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(.secondary)
                .textCase(.uppercase)
            Spacer(minLength: 4)
            if let aside {
                Button {
                    onAside?()
                } label: {
                    Text(aside).font(.orbitLabel).foregroundStyle(Color.blue).lineLimit(1)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.top, 4)
    }
}

/// The white grouped panel the done cards' sections sit in, rows divided by hairlines — the start
/// card's own panel.
private let donePanelSurface = Color(light: .white, dark: Color(red: 0.17, green: 0.17, blue: 0.18))

private struct DonePanel<Content: View>: View {
    private let content: () -> Content

    init(@ViewBuilder content: @escaping () -> Content) { self.content = content }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content() }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(donePanelSurface,
                        in: RoundedRectangle(cornerRadius: 12))
            .overlay {
                RoundedRectangle(cornerRadius: 12).strokeBorder(Color.primary.opacity(0.05))
            }
    }
}

/// A criterion's number, in the dark disc the browser's cards number their rows with.
private struct DoneOrdinal: View {
    private static let ink = Color(light: .white, dark: .black)
    let text: String

    var body: some View {
        Text(text)
            .font(.orbitMeta.weight(.bold))
            .monospacedDigit()
            .foregroundStyle(Self.ink)
            .frame(minWidth: 18, minHeight: 18)
            .background(Color.primary, in: Circle())
    }
}

/// A criterion's state line: the glyph beside the first line of its words, tight to them.
private struct DoneStateLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            configuration.icon
            configuration.title
        }
    }
}

private extension View {
    /// One row of a `DonePanel`: the grouped list's own insets.
    func doneRow() -> some View {
        padding(.horizontal, 12).padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct ProjectDoneDeclineRow: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app: AppModel?
    private var done: ProjectDone.Words { ProjectDone.Words(l10n) }
    let decline: ProjectDoneRequestDecline

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("\(done.declineHeading(by: app?.teamReader?.decidedBy(decline.decidedByUserId, l10n: l10n))) · \(ProjectDone.dateTime(decline.declinedAt, l10n: l10n) ?? "")")
                .font(.orbitLabel.weight(.bold))
            Text("“\(decline.note)” \(done.declineHint)")
                .font(.orbitLabel).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
    }
}

struct ProjectStaleDoneRow: View {
    @Environment(\.l10n) private var l10n
    private var done: ProjectDone.Words { ProjectDone.Words(l10n) }
    let detail: String
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(done.staleHeading).font(.orbitLabel.weight(.bold))
            Text(detail).font(.orbitLabel).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
    }
}
