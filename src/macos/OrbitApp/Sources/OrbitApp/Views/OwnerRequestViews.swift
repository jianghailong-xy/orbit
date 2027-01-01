import SwiftUI
import OrbitKit

// What a session asked the owner to do, drawn in the conversation that asked: pending it is the
// whole request, ended it is one line saying how, who and when. Every word is a catalog key, directly or
// through OrbitKit's `OwnerRequests`; web parity: `components/OwnerRequestCard.tsx`.

/// A request card's colours and spacing: web's tokens on the Mac, the phone's own washes on the phone.
private enum RequestLook {
    #if os(macOS)
    private typealias Palette = OrbitTokens.Palette
    static let dot = Palette.warningSolid
    static let waiting = Palette.warning
    static let head = Palette.warningBg
    static let line = Palette.warningBorder
    static let edge = Palette.warningBorder
    static let fill = Palette.bgRaised
    static let inset = Palette.fillMuted
    static let headPadding: CGFloat = 8
    static let bodySpacing: CGFloat = 10
    static let bodyPadding = EdgeInsets(top: 14, leading: 16, bottom: 14, trailing: 16)
    static let titleFont = Font.orbitProjectCardTitle
    static let waitingFont = Font.orbitProse.weight(.semibold)
    static let unansweredFont = Font.orbitProseAside
    #else
    static let dot = Color.orange
    static let waiting = Color.orange
    static let head = Color.orange.opacity(0.10)
    static let line = Color.orange.opacity(0.35)
    static let edge = Color.orange.opacity(0.45)
    static let fill = Color.orange.opacity(0.03)
    static let inset = Color.secondary.opacity(0.08)
    static let headPadding: CGFloat = 10
    static let bodySpacing: CGFloat = 12
    static let bodyPadding = EdgeInsets(top: 16, leading: 16, bottom: 16, trailing: 16)
    static let titleFont = Font.headline
    static let waitingFont = Font.orbitLabel.weight(.semibold)
    static let unansweredFont = Font.orbitLabel
    #endif
}

extension View {
    /// A request card's quiet way out: web's `.owner-request-link` on the Mac.
    @ViewBuilder func requestLink() -> some View {
        #if os(macOS)
        buttonStyle(.plain).font(.orbitProseAside.weight(.semibold))
            .foregroundStyle(OrbitTokens.Palette.text2).padding(.horizontal, 8)
        #else
        buttonStyle(.borderless)
        #endif
    }

    /// The way back out of a decline form: web's second button on the Mac.
    @ViewBuilder func keepAction() -> some View {
        #if os(macOS)
        cardAction(.secondary)
        #else
        buttonStyle(.borderless)
        #endif
    }

    /// A request that has been answered, as one row: web's `.settings-change-folded` on the Mac.
    @ViewBuilder func foldedRequestRow(done: Bool = false) -> some View {
        #if os(macOS)
        let shape = RoundedRectangle(cornerRadius: 10)
        font(.orbitSubtext)
            .foregroundStyle(done ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text2)
            .padding(.horizontal, 14).padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(OrbitTokens.Palette.bgRaised, in: shape)
            .overlay { shape.strokeBorder(done ? OrbitTokens.Palette.successSolid.opacity(0.4) : OrbitTokens.Palette.border) }
        #else
        font(.orbitSubtext).padding(.vertical, 8)
        #endif
    }

    /// The box the web draws a request's own form in (`.owner-request-change`, `.owner-request-git-identity`).
    @ViewBuilder fileprivate func macRequestBox() -> some View {
        #if os(macOS)
        padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(OrbitTokens.Palette.border) }
        #else
        self
        #endif
    }

    /// A task, or a saved secret, to press inside a request card: web's `.owner-request-chip` on the Mac.
    @ViewBuilder fileprivate func macRequestChip() -> some View {
        #if os(macOS)
        let shape = RoundedRectangle(cornerRadius: 6)
        fontWeight(.medium).foregroundStyle(OrbitTokens.Palette.brand)
            .padding(.horizontal, 8).padding(.vertical, 1)
            .background(OrbitTokens.Palette.brandTint, in: shape)
            .overlay { shape.strokeBorder(OrbitTokens.Palette.brandBorder) }
            .contentShape(shape)
        #else
        self
        #endif
    }
}

extension AppModel {
    /// The team a record is read in, for its sentence to say who decided (`TeamAccounts.Reader.decidedBy`); nil in a personal account.
    var teamReader: TeamAccounts.Reader? { accounts.reader(user) }

    /// " · by you", " · by Mei" or " · by this session", after an answered request's one line.
    func endedBy(_ request: OwnerRequest, _ l10n: OrbitL10n) -> String {
        OwnerRequests.endedBy(request, reader: teamReader, l10n: l10n).map { " · \($0)" } ?? ""
    }
}

/// One request wherever it is drawn: whole, folded for later, or as its summary.
struct OwnerRequestView: View {
    @Environment(AppModel.self) private var appModel
    let requestID: String
    /// Hands a talk about the request to the conversation's composer.
    var onChat: ((OwnerRequest) -> Void)? = nil

    var body: some View {
        if let model = appModel.ownerRequests, let request = model.request(requestID) {
            OwnerRequestContent(model: model, request: request, onChat: onChat)
        }
    }
}

/// The same, given the model and the request: what a probe draws directly.
struct OwnerRequestContent: View {
    @Environment(AppModel.self) private var appModel: AppModel?
    let model: OwnerRequestsModel
    let request: OwnerRequest
    var onChat: ((OwnerRequest) -> Void)? = nil

    var body: some View {
        if request.kind == .projectReopen, [.pending, .done, .declined].contains(request.state) {
            ProjectReopenCardView(model: model, request: request, onChat: onChat)
                .answeredBy(request.state == .pending ? request.decider : nil, work: appModel?.work(of: request.askedBySessionId))
        } else if request.kind == .settingsChange, [.pending, .done, .declined].contains(request.state) {
            SettingsChangeCardView(model: model, request: request)
                .answeredBy(request.state == .pending ? request.decider : nil, work: appModel?.work(of: request.askedBySessionId))
        } else if request.state != .pending {
            OwnerRequestResolvedLine(model: model, request: request)
        } else if let until = model.snoozedUntil(request.id) {
            OwnerRequestSnoozedLine(model: model, request: request, until: until)
        } else {
            OwnerRequestCard(model: model, request: request, onChat: onChat)
                .answeredBy(request.decider, work: appModel?.work(of: request.askedBySessionId))
        }
    }
}

/// A pending request, whole: panel 1 of the owner-action board.
struct OwnerRequestCard: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var appModel
    let model: OwnerRequestsModel
    /// The request as it was filed; `request` below is what the card draws.
    let source: OwnerRequest
    /// Settings › Translation: the whole card flips back to the asking session's words.
    @State private var showOriginal = false
    private var owner: TranslationLanguage? { OwnerCardTranslations.ownerLanguage(appModel.user) }
    /// The request as drawn: title, why, ifUnanswered, options, steps and verifyHint in the owner's
    /// language where they were translated. Same id, kind and option order, so every press is the same.
    private var request: OwnerRequest { source.shown(owner: owner, showOriginal: showOriginal) }
    /// The answer the server refused with 422 TRANSLATION_FAILED, to send again — as typed when
    /// `true` (Send as written). Nil while nothing was refused.
    @State private var resend: ((Bool) -> Void)?
    var onChat: ((OwnerRequest) -> Void)? = nil

    private enum Field: Hashable { case secret, key(Int), answer, reason, gitName, gitEmail }

    /// The key being typed lives here and nowhere else: not in the model, not on disk, not in a URL.
    /// SwiftUI drops it with the card, and a press empties it before the request goes out.
    @State private var draft: OwnerRequests.SecretDraft
    /// A request asking for several keys: one draft per key, held the same way.
    @State private var keyDrafts: [OwnerRequests.SecretDraft]
    @State private var chosen: Int?
    @State private var text = ""
    /// CHANGE: the Max Concurrent the stepper holds, prefilled with the requested value.
    @State private var maxValue: Int
    /// GIT_IDENTITY: the name and email typed. The request carries none git already has, so both start empty.
    @State private var gitName = ""
    @State private var gitEmail = ""
    @State private var declining = false
    @State private var reason = ""
    @State private var busy = false
    @State private var failure: String?
    /// WIKI_CREATE's Change settings…: the Create wiki form on the asking session's workspace.
    @State private var changingSettings = false
    @FocusState private var field: Field?
    /// Closes the review sheet this card may be drawn in, so the composer it arms is in view.
    @Environment(\.dismissApprovalReview) private var dismissReview
    @Environment(\.cardAnswerer) private var answerer
    @Environment(\.openURL) private var openURL

    /// `keyDrafts` starts a multi-key card part-filled: the shots draw the board's states with it.
    init(model: OwnerRequestsModel, request: OwnerRequest, onChat: ((OwnerRequest) -> Void)? = nil,
         keyDrafts: [OwnerRequests.SecretDraft]? = nil) {
        self.model = model
        self.source = request
        self.onChat = onChat
        _draft = State(initialValue: OwnerRequests.SecretDraft(spec: request.secretSpec))
        _keyDrafts = State(initialValue: keyDrafts ?? (OwnerRequests.multiSecretKeys(request) ?? []).map {
            OwnerRequests.SecretDraft(name: $0.name)
        })
        _chosen = State(initialValue: request.recommendedOption)
        _maxValue = State(initialValue: max(1, request.changeSpec?.requested ?? 1))
    }

    private var runner: String { request.secretSpec.map { model.runnerName($0.runnerId) } ?? l10n.t(OrbitL10n.Sessions.ownerRequestThisRunner) }
    private var changeRunner: String {
        request.changeSpec.map { model.runnerName($0.runnerId) } ?? l10n.t(OrbitL10n.Sessions.ownerRequestThisRunner)
    }
    private var grant: OwnerRequestSecretGrant? { request.kind == .secret ? request.secretGrant : nil }
    /// The keys of a request asking for several, as drawn (labels translated); nil for a single-key one.
    private var keys: [OwnerRequestSecretKey]? { OwnerRequests.multiSecretKeys(request) }
    private var closed: Bool { OwnerRequests.pastDeadline(request) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            Divider().overlay(RequestLook.line)
            VStack(alignment: .leading, spacing: RequestLook.bodySpacing) {
                if request.kind == .browserSignIn {
                    Text(l10n.t(OrbitL10n.Sessions.ownerRequestSignInEyebrow)).font(.orbitLabel.weight(.semibold)).foregroundStyle(.secondary)
                }
                titleRow
                // A landing policy change shows the change first and the coordinator's reason after it.
                if !request.why.isEmpty && request.kind != .landingPolicyChange {
                    OwnerRequestWhy(request: request)
                }
                TranslationFootView(parts: source.translationFoot(owner: owner, showOriginal: showOriginal)) { _ in
                    showOriginal.toggle()
                }
                OwnerRequestFacts(model: model, request: request, runner: runner)
                kindContent.disabled(answerer != nil)
                if let hint = request.verifyHint { OwnerRequestVerifyHint(hint: hint) }
                if let failure {
                    Label { Text(l10n.t(OrbitL10n.Sessions.ownerRequestNotRecordedDetail, ["error": .text(failure)])) } icon: {
                        Image(systemName: "exclamationmark.triangle.fill")
                    }
                    .font(.orbitLabel).foregroundStyle(.red)
                }
                if let resend {
                    TranslationFootView(parts: OwnerCardTranslations.refusedFoot) { action in
                        resend(action == .sendAsWritten)
                    }
                }
                CardAnswer { if declining { declineForm } else { actions } }
                if let unanswered = request.ifUnanswered {
                    OwnerRequestUnanswered(text: unanswered)
                }
            }
            .padding(RequestLook.bodyPadding)
        }
        .background(RequestLook.fill, in: RoundedRectangle(cornerRadius: 12))
        #if os(macOS)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        #endif
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(RequestLook.edge))
        .accessibilityIdentifier("owner-request-\(request.id)")
        .task(id: request.id) {
            if request.kind == .secret { await model.loadSavedSecrets() }
            await model.loadTaskTitles(request.blocksTaskIds)
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Circle().fill(RequestLook.dot).frame(width: 8, height: 8)
            Text(answerer?.waitingOn ?? l10n.t(OrbitL10n.Sessions.ownerRequestWaitingOnYou)).font(RequestLook.waitingFont)
                .foregroundStyle(RequestLook.waiting)
            Spacer(minLength: 8)
            Text(OwnerRequests.askedLine(request, l10n: l10n)).font(.orbitLabel).foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .padding(.horizontal, 16).padding(.vertical, RequestLook.headPadding)
        .background(RequestLook.head)
    }

    private var titleRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(OwnerRequests.displayTitle(request, l10n: l10n)).font(RequestLook.titleFont).fixedSize(horizontal: false, vertical: true)
            OwnerRequestKindTag(kind: request.kind)
        }
    }

    @ViewBuilder private var kindContent: some View {
        switch request.kind {
        case .manualStep:
            OwnerRequestSteps(steps: request.steps ?? [])
        case .decision:
            decision
        case .secret:
            secret
        case .confirm:
            EmptyView()
        case .wikiCreate:
            OwnerRequestWikiCreateFacts(request: request)
        case .settingsChange, .projectReopen, .publicPreview:
            EmptyView()
        case .change:
            if let spec = request.changeSpec { changeSetting(spec) }
        case .gitIdentity:
            if let facts = GitIdentityRequest(request) { gitIdentity(facts) }
        case .landingPolicyChange:
            if let change = LandingPolicyChangePayload.parse(request.payload) {
                OwnerRequestLandingPolicyDiffView(payload: change, fallbackReason: request.why)
            }
        case .browserSignIn:
            OwnerRequestSignInFacts(request: request)
        }
    }

    /// A GIT_IDENTITY card's form (web `GitIdentityForm`): name and email, where they are saved, and how many paused
    /// writes run again.
    private func gitIdentity(_ facts: GitIdentityRequest) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Text(l10n.t(OrbitL10n.Sessions.ownerRequestGitName)).font(.orbitSubtext.weight(.semibold))
                TextField("", text: $gitName)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textContentType(.name)
                    #endif
                    .focused($field, equals: .gitName)
                    .accessibilityLabel(l10n.t(OrbitL10n.Sessions.ownerRequestGitName))
                    .accessibilityIdentifier("owner-request-git-name")
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(l10n.t(OrbitL10n.Sessions.ownerRequestGitEmail)).font(.orbitSubtext.weight(.semibold))
                TextField("", text: $gitEmail)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textContentType(.emailAddress)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    #endif
                    .focused($field, equals: .gitEmail)
                    .accessibilityLabel(l10n.t(OrbitL10n.Sessions.ownerRequestGitEmail))
                    .accessibilityIdentifier("owner-request-git-email")
            }
            Text(facts.whereSaved(l10n: l10n)).font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let paused = facts.pausedLine(l10n: l10n) {
                Text(paused).font(.orbitLabel).foregroundStyle(.secondary)
            }
        }
        .macRequestBox()
        .disabled(busy || closed)
    }

    /// A CHANGE card's setting block: live value → stepper, what is running, and what the number would do.
    private func changeSetting(_ spec: OwnerRequestChangeSpec) -> some View {
        let row = model.runnerRow(spec.runnerId)
        let live = row?.maxConcurrent ?? spec.before
        return VStack(alignment: .leading, spacing: 8) {
            Text(ChangeCopy.setting(changeRunner, l10n: l10n)).font(.orbitSubtext.weight(.semibold))
            HStack(spacing: 10) {
                Text("\(live)").font(.orbitControl).foregroundStyle(.secondary)
                Text("→").foregroundStyle(.secondary)
                changeStepper
                if let running = row?.activeSessions {
                    Text(ChangeCopy.runningNow(running, l10n: l10n)).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
            if live != spec.before {
                Text(ChangeCopy.wasWhenAsked(spec.before, l10n: l10n)).font(.orbitLabel).foregroundStyle(.secondary)
            }
            if let effect = ChangeCopy.effect(value: maxValue, live: live, l10n: l10n) {
                Text(effect).font(.orbitLabel).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
        .macRequestBox()
    }

    @ViewBuilder private var changeStepper: some View {
        #if os(macOS)
        Stepper(value: $maxValue, in: 1...999) {
            Text("\(maxValue)").font(.orbitControl.monospacedDigit()).frame(minWidth: 28, alignment: .trailing)
        }
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.ownerRequestMaxConcurrent))
        .accessibilityIdentifier("owner-request-change-stepper")
        #else
        // A − / + stepper with no keyboard.
        HStack(spacing: 0) {
            Button { maxValue = max(1, maxValue - 1) } label: {
                Image(systemName: "minus").frame(width: 40, height: 36)
            }
            .disabled(maxValue <= 1)
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.ownerRequestChangeDecrease))
            Text("\(maxValue)").font(.orbitControl.monospacedDigit()).frame(minWidth: 36)
                .accessibilityIdentifier("owner-request-change-value")
            Button { maxValue = min(999, maxValue + 1) } label: {
                Image(systemName: "plus").frame(width: 40, height: 36)
            }
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.ownerRequestChangeIncrease))
        }
        .buttonStyle(.plain)
        .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
        .accessibilityIdentifier("owner-request-change-stepper")
        #endif
    }

    private var decision: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array((request.options ?? []).enumerated()), id: \.offset) { index, option in
                Button { chosen = chosen == index ? nil : index } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Image(systemName: chosen == index ? "largecircle.fill.circle" : "circle")
                            .foregroundStyle(chosen == index ? Color.accentColor : .secondary)
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(option.label).font(.orbitControl)
                                if request.recommendedOption == index {
                                    Text(l10n.t(OrbitL10n.Sessions.ownerRequestRecommended)).font(.orbitMeta).foregroundStyle(.secondary)
                                }
                            }
                            if let description = option.description {
                                Text(description).font(.orbitLabel).foregroundStyle(.secondary)
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            TextField(placeholder, text: $text, axis: .vertical)
                .lineLimit(2...8)
                .textFieldStyle(.roundedBorder)
                .focused($field, equals: .answer)
                .accessibilityIdentifier("owner-request-answer")
        }
    }

    private var placeholder: String {
        if (request.options ?? []).isEmpty { return l10n.t(OrbitL10n.Sessions.ownerRequestYourAnswer) }
        return l10n.t(chosen != nil ? OrbitL10n.Sessions.ownerRequestAddNote : OrbitL10n.Sessions.ownerRequestOwnAnswer)
    }

    @ViewBuilder private var secret: some View {
        if let keys { secretKeys(keys) } else { singleSecret }
    }

    /// A request asking for several keys (docs/mocks/owner-request-multi-secret): every key in one box, one
    /// notice for all of them, and the keys delivered together or not at all.
    /// The red box of a multi-key delivery that failed: which key did not reach the runner, then the reason and what to do.
    private func keysFailed(_ grant: OwnerRequestSecretGrant, _ count: Int, detail: String) -> some View {
        failed(OwnerRequests.keysDeliveryFailed(grant.failedKey, runner: runner, count: count, l10n: l10n), detail: detail)
    }

    private func failed(_ title: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).bold()
            Text(detail)
        }
        .font(.orbitLabel).foregroundStyle(.red)
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
    }

    @ViewBuilder private func secretKeys(_ keys: [OwnerRequestSecretKey]) -> some View {
        if let grant, grant.state == .pendingDelivery {
            VStack(alignment: .leading, spacing: 4) {
                Label(OwnerRequests.keysOnItsWay(keys.count, runner: runner, l10n: l10n), systemImage: "clock").font(.orbitSubtext)
                if !grant.runnerOnline {
                    Text(l10n.t(OrbitL10n.Sessions.ownerRequestOfflineKeys, ["runner": .text(runner)])).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
        } else if let grant, grant.state == .removing, grant.endReason == "DELIVERY_FAILED" {
            // A key that did not reach the runner ends them all; the one it fetched is removed first (board frame 6).
            keysFailed(grant, keys.count, detail: OwnerRequests.keysDeliveryFailedWhileRemoving(
                grant, runner: runner, count: keys.count, l10n: l10n))
        } else if let grant, grant.state == .removing {
            VStack(alignment: .leading, spacing: 4) {
                Label(OwnerRequests.grantLine(grant, runner: runner, l10n: l10n, reader: appModel.teamReader) ?? "", systemImage: "clock").font(.orbitSubtext)
                Text(l10n.t(OrbitL10n.Sessions.ownerRequestReenterKeys, ["runner": .text(runner)])).font(.orbitLabel).foregroundStyle(.secondary)
            }
        } else {
            VStack(alignment: .leading, spacing: 8) {
                if let grant, grant.state == .removed, grant.endReason == "DELIVERY_FAILED" {
                    keysFailed(grant, keys.count, detail: OwnerRequests.keysDeliveryFailedDetail(
                        grant, count: keys.count, l10n: l10n))
                } else if OwnerRequests.removalToTell(grant), let grant {
                    Text(OwnerRequests.grantLine(grant, runner: runner, l10n: l10n, reader: appModel.teamReader) ?? "").font(.orbitLabel).foregroundStyle(.secondary)
                }
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(keys.enumerated()), id: \.offset) { index, key in
                        if index > 0 { Divider() }
                        keyEntry(index, key)
                    }
                }
                .background(Color.secondary.opacity(0.05), in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.25)))
                Label { Text(OwnerRequests.secretKeysNotice(keys, runner: runner, l10n: l10n)) } icon: {
                    Image(systemName: "lock.fill")
                }
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// "Using saved “DeepSeek”": the saved secret a key's field is filled from.
    private func usingSaved(_ savedID: String) -> String {
        let label = model.savedSecrets.first { $0.id == savedID }?.label ?? l10n.t(OrbitL10n.Sessions.ownerRequestSavedFallback)
        return l10n.t(OrbitL10n.Sessions.ownerRequestUsingSaved, ["label": .text(label)])
    }

    /// One key's draft, read and written by index; a draft the card does not hold yet starts empty.
    private func keyDraft(_ index: Int, _ key: OwnerRequestSecretKey) -> Binding<OwnerRequests.SecretDraft> {
        Binding {
            keyDrafts.indices.contains(index) ? keyDrafts[index] : OwnerRequests.SecretDraft(name: key.name)
        } set: { value in
            while keyDrafts.count <= index { keyDrafts.append(OwnerRequests.SecretDraft(name: key.name)) }
            keyDrafts[index] = value
        }
    }

    /// One key: its label and env var (a tick once filled), its field or the saved secret used, the saved
    /// secrets to choose from, and whether to keep the typed one.
    private func keyEntry(_ index: Int, _ key: OwnerRequestSecretKey) -> some View {
        let draft = keyDraft(index, key)
        return VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(key.name).font(.orbitSubtext.weight(.semibold))
                // One line: an identifier hyphenated mid-word reads as two names. Shrinks a little, then elides its middle.
                Text(key.envVar ?? key.filePath ?? "").font(.orbitMono).foregroundStyle(.secondary)
                    .lineLimit(1).minimumScaleFactor(0.8).truncationMode(.middle)
                Spacer(minLength: 0)
                if draft.wrappedValue.body != nil {
                    Image(systemName: "checkmark").font(.orbitLabel.weight(.semibold)).foregroundStyle(.green)
                        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.ownerRequestKeyFilled))
                }
            }
            if let savedID = draft.wrappedValue.savedID {
                let using = Text(usingSaved(savedID))
                    .font(.orbitSubtext)
                let instead = Button(l10n.t(OrbitL10n.Sessions.ownerRequestEnterKeyInstead)) { draft.wrappedValue.savedID = nil }
                    .buttonStyle(.borderless)
                // One line when it fits; on a narrow phone the link goes under rather than breaking the saved name.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { using.lineLimit(1); instead }
                    VStack(alignment: .leading, spacing: 4) { using; instead }
                }
            } else {
                SecureField(l10n.t(OrbitL10n.Sessions.ownerRequestKeyPlaceholder), text: draft.value)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                    .focused($field, equals: .key(index))
                    .accessibilityIdentifier("owner-request-secret-\(index)")
                savedChips(draft)
                Toggle(l10n.t(OrbitL10n.Sessions.ownerRequestSaveToAccount), isOn: draft.save)
                    .font(.orbitLabel)
                    #if os(macOS)
                    .toggleStyle(.checkbox)
                    #endif
                if draft.wrappedValue.save {
                    TextField(l10n.t(OrbitL10n.Sessions.ownerRequestSaveAs), text: draft.saveAs)
                        .textFieldStyle(.roundedBorder)
                        .autocorrectionDisabled()
                }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
    }

    /// The saved secrets to choose from, under a key's field.
    @ViewBuilder private func savedChips(_ draft: Binding<OwnerRequests.SecretDraft>) -> some View {
        if !model.savedSecrets.isEmpty {
            FlowLayout(spacing: 6) {
                Text(l10n.t(OrbitL10n.Sessions.ownerRequestUseSavedPrefix)).font(.orbitLabel).foregroundStyle(.secondary)
                ForEach(model.savedSecrets) { saved in
                    Button {
                        draft.wrappedValue.value = ""
                        draft.wrappedValue.save = false
                        draft.wrappedValue.savedID = saved.id
                    } label: {
                        Text(saved.label).font(.orbitLabel)
                            #if os(macOS)
                            .macRequestChip()
                            #else
                            .padding(.horizontal, 9).padding(.vertical, 2)
                            .overlay(Capsule().strokeBorder(Color.secondary.opacity(0.35)))
                            #endif
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(Color.accentColor)
                }
            }
        }
    }

    @ViewBuilder private var singleSecret: some View {
        if let spec = request.secretSpec, let grant, grant.state == .pendingDelivery {
            VStack(alignment: .leading, spacing: 4) {
                Label(l10n.t(OrbitL10n.Sessions.ownerRequestKeyOnItsWay, ["runner": .text(runner)]), systemImage: "clock").font(.orbitSubtext)
                if !grant.runnerOnline {
                    Text(l10n.t(OrbitL10n.Sessions.ownerRequestOfflineKey, ["runner": .text(runner)])).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
            .accessibilityLabel(spec.name)
        } else if let grant, grant.state == .removing {
            VStack(alignment: .leading, spacing: 4) {
                Label(OwnerRequests.grantLine(grant, runner: runner, l10n: l10n, reader: appModel.teamReader) ?? "", systemImage: "clock").font(.orbitSubtext)
                Text(l10n.t(OrbitL10n.Sessions.ownerRequestReenterKey, ["runner": .text(runner)])).font(.orbitLabel).foregroundStyle(.secondary)
            }
        } else if let spec = request.secretSpec {
            VStack(alignment: .leading, spacing: 8) {
                if let grant, grant.state == .removed, grant.endReason == "DELIVERY_FAILED" {
                    #if os(macOS)
                    failed(l10n.t(OrbitL10n.Sessions.ownerRequestKeyDidNotReach, ["runner": .text(runner)]),
                           detail: grant.removalNote ?? l10n.t(OrbitL10n.Sessions.ownerRequestEnterItAgain))
                    #else
                    Label(l10n.t(OrbitL10n.Sessions.ownerRequestKeyDidNotReach, ["runner": .text(runner)]), systemImage: "exclamationmark.triangle.fill")
                        .font(.orbitLabel).foregroundStyle(.red)
                    #endif
                } else if OwnerRequests.removalToTell(grant), let grant {
                    Text(OwnerRequests.grantLine(grant, runner: runner, l10n: l10n, reader: appModel.teamReader) ?? "").font(.orbitLabel).foregroundStyle(.secondary)
                }
                Text(spec.name).font(.orbitSubtext.weight(.semibold))
                if let savedID = draft.savedID {
                    HStack(spacing: 8) {
                        Text(usingSaved(savedID))
                            .font(.orbitSubtext)
                        Button(l10n.t(OrbitL10n.Sessions.ownerRequestEnterKeyInstead)) { draft.savedID = nil }
                            .buttonStyle(.borderless)
                    }
                } else {
                    SecureField(l10n.t(OrbitL10n.Sessions.ownerRequestKeyPlaceholder), text: $draft.value)
                        .textFieldStyle(.roundedBorder)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        .focused($field, equals: .secret)
                        .accessibilityIdentifier("owner-request-secret")
                    #if os(macOS)
                    savedChips($draft)
                    #endif
                    Toggle(l10n.t(OrbitL10n.Sessions.ownerRequestSaveToAccount), isOn: $draft.save)
                        .font(.orbitLabel)
                        #if os(macOS)
                        .toggleStyle(.checkbox)
                        #endif
                    if draft.save {
                        TextField(l10n.t(OrbitL10n.Sessions.ownerRequestSaveAs), text: $draft.saveAs)
                            .textFieldStyle(.roundedBorder)
                            .autocorrectionDisabled()
                    }
                }
                Label { Text(OwnerRequests.secretNotice(spec, runner: runner, l10n: l10n)) } icon: {
                    Image(systemName: "lock.fill")
                }
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// The buttons as every other card draws them (`ApprovalActions`: stacked full width on a phone,
    /// one row on a Mac), Chat about this after the press; then the ways out, as links. A WIKI_CREATE card's
    /// are its own three (design §3.6): Create wiki, Change settings…, Not for this repository.
    @ViewBuilder private var actions: some View {
        if request.kind == .browserSignIn { browserSignInActions }
        else if request.kind == .wikiCreate { wikiCreateActions } else { kindActions }
    }

    private var kindActions: some View {
        actionRows {
            doors
            chat
        } exits: {
            Button(OwnerRequests.declineLabel(request.kind)) {
                declining = true
                field = .reason
            }
            .requestLink().disabled(closed)
            Spacer(minLength: 0)
            remindMenu
        }
    }

    /// The answers, then the ways out: one row on the Mac while it fits, as the web's is, and two elsewhere.
    private func actionRows(@ViewBuilder answers: @escaping () -> some View,
                            @ViewBuilder exits: @escaping () -> some View) -> some View {
        let stacked = VStack(alignment: .leading, spacing: 10) {
            ApprovalActions(content: answers)
            HStack(spacing: 12) { exits() }
        }
        #if os(macOS)
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                answers()
                exits()
            }
            stacked
        }
        .lineLimit(1)
        #else
        return stacked.lineLimit(1)
        #endif
    }

    /// Chat about this: on any pending card in its conversation (an `onChat` to hand it to), none past the deadline.
    @ViewBuilder private var chat: some View {
        if let onChat, !closed {
            Button {
                PlatformHaptics.tap()
                dismissReview()
                onChat(request)
            } label: {
                Text(l10n.t(OrbitL10n.Sessions.ownerRequestChat)).approvalActionLabel()
            }
            .cardAction(.secondary)
            .accessibilityIdentifier("owner-request-chat")
        }
    }

    @ViewBuilder private var doors: some View {
            if grant?.state == .pendingDelivery {
                Button { run { try await model.cancelSecret(request) } } label: {
                    Text(l10n.t(OrbitL10n.Sessions.ownerRequestCancel)).approvalActionLabel()
                }
                .cardAction(.secondary).disabled(busy)
            } else {
                let dead = busy || grant?.state == .removing
                    || !OwnerRequests.canSubmit(request, draft: draft, option: chosen, text: text,
                                                identity: GitIdentityCopy.body(name: gitName, email: gitEmail),
                                                keyDrafts: keyDrafts)
                Button { pressPrimary() } label: {
                    primaryLabel(keys.map { OwnerRequests.provideKeys($0.count, l10n: l10n) }
                                 ?? OwnerRequests.primaryLabel(request.kind, l10n: l10n), dead: dead)
                }
                .cardAction(.primary)
                .cardKey { pressPrimary() }
                .disabled(dead)
                .accessibilityIdentifier("owner-request-primary")
                #if os(iOS)
                if request.kind == .secret, keys == nil, draft.savedID == nil, let saved = model.savedSecrets.first {
                    Button {
                        draft.value = ""
                        draft.save = false
                        draft.savedID = saved.id
                    } label: {
                        Text(l10n.t(OrbitL10n.Sessions.ownerRequestUseSaved, ["label": .text(saved.label)])).approvalActionLabel()
                    }
                    .buttonStyle(.bordered)
                }
                #endif
            }
    }

    private var remindMenu: some View {
            OrbitMenu(align: .trailing, minWidth: 180) {
                for choice in OwnerRequests.snoozeChoices(request, l10n: l10n) {
                    OrbitMenuAction(choice.label, systemImage: "clock") {
                        model.snooze(request.id, for: choice.seconds)
                    }
                }
            } label: { isOpen in
                HStack(spacing: 4) {
                    Text(l10n.t(OrbitL10n.Sessions.ownerRequestRemindLater))
                    Image(systemName: "chevron.down").font(.orbitMeta.weight(.semibold))
                }
                .font(.orbitLabel)
                #if os(macOS)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(isOpen ? OrbitTokens.Palette.bgHover : Color.clear,
                            in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
                #else
                .foregroundStyle(Color.accentColor)
                #endif
            }
            .fixedSize()
            .disabled(OwnerRequests.snoozeChoices(request).isEmpty)
    }

    /// The words on the button Return presses, with the key's mark while it can be pressed.
    private func primaryLabel(_ words: String, dead: Bool) -> some View {
        HStack(spacing: 6) {
            Text(words).bold().approvalActionLabel()
            #if os(macOS)
            if !dead { CardKeyMark() }
            #endif
        }
    }

    private var wikiCreateActions: some View {
        actionRows {
            let create: () -> Void = {
                run {
                    try await model.createWiki(request)
                    await appModel.wiki?.loadSpaces()
                }
            }
            Button(action: create) {
                primaryLabel(OwnerRequests.primaryLabel(request.kind, l10n: l10n), dead: busy || closed)
            }
            .cardAction(.primary)
            .cardKey(press: create)
            .disabled(busy || closed)
            .accessibilityIdentifier("owner-request-primary")
            Button { changingSettings = true } label: {
                Text(l10n.t(OrbitL10n.Sessions.ownerRequestWikiChangeSettings)).approvalActionLabel()
            }
            .cardAction(.secondary)
            .disabled(busy || closed || appModel.wiki == nil)
            .accessibilityIdentifier("owner-request-wiki-settings")
            chat
        } exits: {
            #if os(macOS)
            Spacer(minLength: 0)
            #endif
            // The reason goes to the agent in English whatever language the button is in.
            Button(l10n.t(request.repoUrlNorm == nil ? OrbitL10n.Sessions.ownerRequestWikiNotThisWorkspace : OrbitL10n.Sessions.ownerRequestWikiNotHere)) {
                run { try await model.decline(request, reason: request.repoUrlNorm == nil ? WikiStartCopy.notThisWorkspace : WikiStartCopy.notHere) }
            }
                .requestLink()
                .disabled(busy || closed)
                .accessibilityIdentifier("owner-request-not-here")
            #if os(iOS)
            Spacer(minLength: 0)
            remindMenu
            #endif
        }
        .sheet(isPresented: $changingSettings) {
            if let wiki = appModel.wiki {
                WikiCreateSheet(wiki: wiki, workspaceID: request.workspaceId, created: { await model.load() })
            }
        }
    }

    /// A BROWSER_SIGN_IN card's (Orbit Cloud browser board): Open browser opens the runner's browser tab on the web and
    /// answers nothing; I'm signed in answers the card as the tab's banner does; Not now declines.
    private var browserSignInActions: some View {
        VStack(alignment: .leading, spacing: 10) {
            ApprovalActions {
                let open: () -> Void = {
                    if let base = appModel.baseURL,
                       let url = BrowserSignInCopy.browserURL(baseURL: base, runnerId: request.browserRunnerId) {
                        openURL(url)
                    }
                }
                Button(action: open) {
                    primaryLabel(l10n.t(OrbitL10n.Sessions.ownerRequestOpenBrowser),
                                 dead: busy || closed || request.browserRunnerId == nil)
                }
                .cardAction(.primary)
                .cardKey(press: open)
                .disabled(busy || closed || request.browserRunnerId == nil)
                .accessibilityIdentifier("owner-request-primary")
                Button { run { try await model.complete(request, OwnerRequestDoneBody()) } } label: {
                    Text(l10n.t(OrbitL10n.Sessions.ownerRequestImSignedIn)).approvalActionLabel()
                }
                .cardAction(.secondary)
                .disabled(busy || closed)
                .accessibilityIdentifier("owner-request-signed-in")
                Button { run { try await model.decline(request, reason: BrowserSignInCopy.notNow) } } label: {
                    Text(l10n.t(OrbitL10n.Sessions.ownerRequestNotNow)).approvalActionLabel()
                }
                .cardAction(.secondary)
                .disabled(busy || closed)
                .accessibilityIdentifier("owner-request-not-now")
                chat
            }
        }
        .lineLimit(1)
    }

    private var declineForm: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField(l10n.t(OrbitL10n.Sessions.ownerRequestDeclinePrompt), text: $reason, axis: .vertical)
                .lineLimit(2...6)
                .textFieldStyle(.roundedBorder)
                .focused($field, equals: .reason)
            HStack(spacing: 12) {
                Button(l10n.t(OrbitL10n.Sessions.ownerRequestDecline)) {
                    let why = reason.trimmingCharacters(in: .whitespacesAndNewlines)
                    func decline(asWritten: Bool) {
                        run(resend: decline) { try await model.decline(request, reason: why, sendAsWritten: asWritten) }
                    }
                    decline(asWritten: false)
                }
                .cardAction(.primary)
                .disabled(busy || closed || reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button(l10n.t(OrbitL10n.Sessions.ownerRequestKeepIt)) { declining = false }.keepAction()
            }
        }
    }

    private func pressPrimary() {
        if request.kind == .gitIdentity {
            guard let body = GitIdentityCopy.body(name: gitName, email: gitEmail) else { return }
            field = nil
            run(failureText: GitIdentityCopy.refusal) { try await model.answerGitIdentity(request, body) }
            return
        }
        if request.kind == .change {
            let value = maxValue
            run { try await model.applyChange(request, maxConcurrent: value) }
            return
        }
        if request.kind == .landingPolicyChange {
            run { try await model.applyLandingPolicy(request) }
            return
        }
        if request.kind == .publicPreview {
            run { try await model.confirmPublicPreview(request) }
            return
        }
        if let filed = OwnerRequests.multiSecretKeys(source) {
            // Each key by the name the agent filed it under, not the translated label the card draws.
            guard let body = OwnerRequests.keysBody(filed, drafts: keyDrafts) else { return }
            keyDrafts = filed.map { OwnerRequests.SecretDraft(name: $0.name) }
            field = nil
            run { try await model.submitSecret(request, body) }
            return
        }
        if request.kind == .secret {
            guard let body = draft.body else { return }
            // Emptied before the request goes out: nothing typed outlives the press.
            draft = OwnerRequests.SecretDraft(spec: request.secretSpec)
            field = nil
            run { try await model.submitSecret(request, body) }
            return
        }
        let body = OwnerRequests.doneBody(request, option: chosen, text: text)
        func complete(asWritten: Bool) {
            let sent = OwnerRequestDoneBody(option: body.option, text: body.text, sendAsWritten: asWritten)
            run(resend: complete) { try await model.complete(request, sent) }
        }
        complete(asWritten: false)
    }

    /// `resend` is the press again, for an answer whose words could not be translated (Retry with
    /// `false`, Send as written with `true`).
    private func run(resend: ((Bool) -> Void)? = nil,
                     failureText: @escaping (Error) -> String = { $0.localizedDescription },
                     _ work: @escaping @MainActor () async throws -> Void) {
        busy = true
        failure = nil
        self.resend = nil
        Task { @MainActor in
            do { try await work() } catch {
                if let resend, OwnerCardTranslations.refused(error) {
                    self.resend = { asWritten in resend(asWritten) }
                } else {
                    failure = failureText(error)
                }
            }
            busy = false
        }
    }

    static func markdown(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(text)
    }
}

struct OwnerRequestWhy: View {
    @Environment(\.l10n) private var l10n
    let request: OwnerRequest

    /// The asking session's reason, with its Markdown drawn whole on the Mac as the web draws it. A sign-in's is quoted.
    @ViewBuilder var body: some View {
        #if os(macOS)
        if request.kind == .browserSignIn {
            whyLine
        } else {
            MarkdownView(source: request.why, ink: .aside).font(.orbitProse)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        #else
        whyLine
        #endif
    }

    private var whyLine: some View {
        Text(OwnerRequestCard.markdown(request.kind == .browserSignIn
                           ? l10n.t(OrbitL10n.Sessions.ownerRequestQuoted, ["text": .text(request.why)]) : request.why))
            .font(.orbitProse)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

private struct OwnerRequestVerifyHint: View {
    @Environment(\.l10n) private var l10n
    let hint: String

    var body: some View {
        Text(l10n.t(OrbitL10n.Sessions.ownerRequestHowToCheck, ["hint": .text(hint)])).font(.orbitLabel).foregroundStyle(.secondary)
            #if os(macOS)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 10).padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RequestLook.inset, in: RoundedRectangle(cornerRadius: 6))
            #endif
    }
}

/// What happens if nobody answers.
private struct OwnerRequestUnanswered: View {
    @Environment(\.l10n) private var l10n
    let text: String

    var body: some View {
        Text("\(Text(l10n.t(OrbitL10n.Sessions.ownerRequestIfNobodyAnswers)).bold()) \(text)")
            .font(RequestLook.unansweredFont).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RequestLook.inset, in: RoundedRectangle(cornerRadius: 8))
    }
}

/// A sign-in's asking session, and what signing in there means.
private struct OwnerRequestSignInFacts: View {
    @Environment(\.l10n) private var l10n
    let request: OwnerRequest

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let from = BrowserSignInCopy.fromSessionLine(request, l10n: l10n) {
                Text(from).font(.orbitSubtext).foregroundStyle(.secondary)
            }
            Label { Text(l10n.t(OrbitL10n.Sessions.ownerRequestSignInNote)) } icon: { Image(systemName: "lock.fill") }
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// What the request holds up, and where a key goes and when it is removed.
private struct OwnerRequestFacts: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var appModel
    @Environment(\.dismissApprovalReview) private var dismissReview
    @Environment(\.opensPagesOverConsole) private var overConsole
    @Environment(\.opensTasksOverPage) private var opensTasksOverPage
    let model: OwnerRequestsModel
    let request: OwnerRequest
    let runner: String

    private var keys: [OwnerRequestSecretKey]? { OwnerRequests.multiSecretKeys(request) }

    @ViewBuilder var body: some View {
        if !request.blocksTaskIds.isEmpty || request.secretSpec != nil {
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 16, verticalSpacing: 6) {
                if !request.blocksTaskIds.isEmpty {
                    GridRow {
                        Text(l10n.t(OrbitL10n.Sessions.ownerRequestHoldingUp)).foregroundStyle(.secondary)
                        HStack(spacing: 6) {
                            ForEach(request.blocksTaskIds, id: \.self) { id in
                                // Borderless/plain button rather than SwiftUI `Link`: inside the
                                // transcript `List`, default-styled `Link`s bind to the whole row, so
                                // tapping a step's `Open` fired every blocked-task link alongside it.
                                Button {
                                    dismissReview()
                                    appModel.openFromConversation(.task(PublicID.toPublic(id)),
                                                                  overConsole: overConsole,
                                                                  overPage: opensTasksOverPage)
                                } label: {
                                    Text(model.taskTitle(id) ?? l10n.t(OrbitL10n.Sessions.ownerRequestTask))
                                        #if os(macOS)
                                        .lineLimit(1).truncationMode(.tail)
                                        .macRequestChip()
                                        #else
                                        .padding(.horizontal, 8).padding(.vertical, 2)
                                        .background(Color.accentColor.opacity(0.10), in: Capsule())
                                        #endif
                                }
                                .buttonStyle(.plain)
                                .foregroundStyle(Color.accentColor)
                            }
                        }
                    }
                }
                if let spec = request.secretSpec {
                    GridRow {
                        Text(l10n.t(OrbitL10n.Sessions.ownerRequestDeliveredTo)).foregroundStyle(.secondary)
                        Text(keys.map { OwnerRequests.keysDestination($0, runner: runner, l10n: l10n) }
                             ?? OwnerRequests.destination(spec, runner: runner, l10n: l10n)).textSelection(.enabled)
                    }
                    GridRow {
                        Text(l10n.t(OrbitL10n.Sessions.ownerRequestRemoved)).foregroundStyle(.secondary)
                        Text(OwnerRequests.removedText(request, l10n: l10n))
                    }
                }
            }
            .font(.orbitSubtext)
        }
    }
}

/// What an ended request asked, folded under its line and built only once opened (web `OwnerRequestDetails`):
/// answering a card must not be the moment its content becomes unreadable.
struct OwnerRequestDetails<Content: View>: View {
    @Environment(\.l10n) private var l10n
    @Binding var open: Bool
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // Borderless: inside the transcript List a default button takes the whole row's taps.
            Button { open.toggle() } label: {
                HStack(spacing: 4) {
                    Text(l10n.t(open ? OrbitL10n.Sessions.approvalCoordinatorHideDetails : OrbitL10n.Sessions.approvalCoordinatorViewDetails))
                    Image(systemName: open ? "chevron.up" : "chevron.down").imageScale(.small)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless).font(.orbitLabel).foregroundStyle(Color.accentColor)
            .accessibilityIdentifier("owner-request-details-toggle")
            if open {
                VStack(alignment: .leading, spacing: 10) { content() }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("owner-request-details")
            }
        }
    }
}

/// An ended request's own parts to read again (web `RequestAsked`): nothing left to press but a step's Copy and Open.
struct OwnerRequestAsked: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var appModel
    let model: OwnerRequestsModel
    /// The request as it was filed; `request` below is what is drawn.
    let source: OwnerRequest
    let runner: String
    @State private var showOriginal = false

    private var owner: TranslationLanguage? { OwnerCardTranslations.ownerLanguage(appModel.user) }

    var body: some View {
        let request = source.shown(owner: owner, showOriginal: showOriginal)
        Group {
            if request.kind == .landingPolicyChange, let change = LandingPolicyChangePayload.parse(request.payload) {
                OwnerRequestLandingPolicyDiffView(payload: change, fallbackReason: request.why)
            } else if !request.why.isEmpty {
                OwnerRequestWhy(request: request)
            }
            if request.kind == .browserSignIn { OwnerRequestSignInFacts(request: request) }
            if let spec = request.changeSpec {
                Text("\(ChangeCopy.setting(runner, l10n: l10n)): \(spec.before) → \(spec.requested)").font(.orbitSubtext)
            }
            if request.kind == .gitIdentity, let facts = GitIdentityRequest(request) {
                Text(facts.whereSaved(l10n: l10n)).font(.orbitLabel).foregroundStyle(.secondary)
            }
            OwnerRequestFacts(model: model, request: request, runner: runner)
            if request.kind == .wikiCreate { OwnerRequestWikiCreateFacts(request: request) }
            if let steps = request.steps, !steps.isEmpty { OwnerRequestSteps(steps: steps) }
            options(request)
            if let hint = request.verifyHint { OwnerRequestVerifyHint(hint: hint) }
            if let unanswered = request.ifUnanswered { OwnerRequestUnanswered(text: unanswered) }
            TranslationFootView(parts: source.translationFoot(owner: owner, showOriginal: showOriginal)) { _ in
                showOriginal.toggle()
            }
        }
        .task(id: source.id) { await model.loadTaskTitles(source.blocksTaskIds) }
    }

    /// Every option as it was offered, the one picked ticked.
    private func options(_ request: OwnerRequest) -> some View {
        ForEach(Array((request.options ?? []).enumerated()), id: \.offset) { index, option in
            let picked = request.answer?.option == index
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: picked ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(picked ? Color.green : Color.secondary)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(option.label).font(.orbitProse.weight(.semibold))
                        if request.recommendedOption == index {
                            Text(l10n.t(OrbitL10n.Sessions.ownerRequestRecommended)).font(.orbitLabel).foregroundStyle(Color.accentColor)
                        }
                    }
                    if let description = option.description {
                        Text(description).font(.orbitLabel).foregroundStyle(.secondary)
                    }
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(picked ? .isSelected : [])
        }
    }
}

/// What a WIKI_CREATE card will make (docs/wiki-explicit-creation-design.md §3.6, board 46 part 3): the repository,
/// the asking session's workspace it reads it from — offline when its runner is — and the maintenance it starts with.
struct OwnerRequestWikiCreateFacts: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var appModel
    let request: OwnerRequest

    var body: some View {
        let facts = WikiStartLogic.cardFacts(repoUrlNorm: request.repoUrlNorm, workspaceId: request.workspaceId,
                                             choices: appModel.wikiWorkspaceChoices)
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 16, verticalSpacing: 6) {
            if let repository = facts.repository {
                GridRow {
                    Text(l10n.t(OrbitL10n.Sessions.ownerRequestWikiRepository)).foregroundStyle(.secondary)
                    Text(repository).textSelection(.enabled)
                }
            }
            GridRow {
                Text(l10n.t(OrbitL10n.Sessions.ownerRequestWikiReadsFrom)).foregroundStyle(.secondary)
                HStack(spacing: 6) {
                    Text(facts.readsFrom ?? "—")
                    if facts.offline {
                        Text(l10n.t(OrbitL10n.Sessions.ownerRequestWikiOffline)).font(.orbitMeta).foregroundStyle(.secondary)
                    }
                }
            }
            GridRow {
                Text(l10n.t(OrbitL10n.Sessions.ownerRequestWikiMaintenance)).foregroundStyle(.secondary)
                Text(l10n.t(OrbitL10n.Sessions.ownerRequestWikiMaintenanceOn, [
                    "runs": .number(WikiMaintenanceSettings.default.dailyRunLimit),
                    "days": .number(WikiMaintenanceSettings.default.lookbackDays ?? 0),
                ]))
            }
        }
        .font(.orbitSubtext)
    }
}

struct OwnerRequestKindTag: View {
    @Environment(\.l10n) private var l10n
    let kind: OwnerRequestKind
    var body: some View {
        Text(OwnerRequests.kindTag(kind, l10n: l10n))
            #if os(macOS)
            .font(.orbitCaps)
            .foregroundStyle(OrbitTokens.Palette.text2)
            .fixedSize()
            .padding(.horizontal, 6).padding(.vertical, 1)
            .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(OrbitTokens.Palette.border))
            #else
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Color.secondary.opacity(0.4)))
            #endif
    }
}

/// Diff preview inside a `LANDING_POLICY_CHANGE` owner request card (§9.3, §10.3;
/// docs/mocks/landing-policy-diff): a summary line and only the clauses that change, marked, with the
/// exact proposed and previous texts one switch away; then the proposed settings and the reason.
private struct OwnerRequestLandingPolicyDiffView: View {
    let payload: LandingPolicyChangePayload
    let fallbackReason: String
    @Environment(\.l10n) private var l10n
    @State private var view: PolicyView = .changes
    /// A long policy and a long reason are folded under Show more, so the card's buttons stay near its
    /// title on a phone instead of a few screens down.
    @State private var policyOpen = false
    @State private var reasonOpen = false

    private var change: LandingPolicyChangeCopy.Words { LandingPolicyChangeCopy.Words(l10n) }

    private static let foldedPolicyHeight: CGFloat = 132
    private static let foldedReasonLines = 4

    private enum PolicyView: Hashable { case changes, proposed, previous }

    var body: some View {
        let diff = LandingPolicyDiff.of(previous: payload.previousPolicyText, proposed: payload.proposedPolicyText, l10n: l10n)
        VStack(alignment: .leading, spacing: 10) {
            switch diff {
            case .first, .unchanged:
                VStack(alignment: .leading, spacing: 4) {
                    Text(diff == .first ? change.proposedPolicy : change.textUnchanged)
                        .font(.orbitMeta.weight(.semibold))
                    if diff == .first {
                        Text(change.noPreviousPolicy).font(.orbitMeta).foregroundStyle(.secondary)
                    }
                    policyBox(Text(payload.proposedPolicyText), proposed: true, text: payload.proposedPolicyText)
                }
            case .changed(let summary, let clauses):
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .center, spacing: 12) {
                        Text(summary).font(.orbitSubtext.weight(.semibold))
                        Spacer(minLength: 0)
                        Picker(change.proposedPolicy, selection: $view) {
                            Text(change.viewChanges).tag(PolicyView.changes)
                            Text(change.viewProposed).tag(PolicyView.proposed)
                            Text(change.viewPrevious).tag(PolicyView.previous)
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                        .fixedSize()
                        .accessibilityIdentifier("landing-policy-change-view")
                    }
                    switch view {
                    case .changes:
                        policyBox(VStack(alignment: .leading, spacing: 6) {
                            ForEach(Array(clauses.enumerated()), id: \.offset) { _, clause in
                                Text(Self.marked(clause))
                            }
                        }, proposed: true, text: nil)
                    case .proposed:
                        policyBox(Text(payload.proposedPolicyText), proposed: true, text: payload.proposedPolicyText)
                    case .previous:
                        policyBox(Text(payload.previousPolicyText).foregroundStyle(.secondary), proposed: false,
                                  text: payload.previousPolicyText)
                    }
                }
            }
            if let authority = payload.proposedAuthority {
                HStack(spacing: 6) {
                    Text(change.proposedAuthority)
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(authority == .automatic ? LandingSettingsCopy.Words(l10n).authorityAutomatic : LandingSettingsCopy.Words(l10n).authorityAskMe)
                        .font(.orbitMeta.weight(.semibold))
                        .padding(.horizontal, 8).padding(.vertical, 2)
                        .background(Color.accentColor.opacity(0.12), in: Capsule())
                }
            }
            let reason = payload.reason.isEmpty ? fallbackReason : payload.reason
            if !reason.isEmpty {
                let folds = TaskDetailLogic.folds(reason, lines: Self.foldedReasonLines, characters: 240)
                VStack(alignment: .leading, spacing: 4) {
                    Text(change.reasonQuote(reason))
                        .font(.orbitProse)
                        .foregroundStyle(.secondary)
                        .lineLimit(folds && !reasonOpen ? Self.foldedReasonLines : nil)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                    if folds { foldButton($reasonOpen).accessibilityIdentifier("landing-policy-change-reason-fold") }
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("landing-policy-change-diff")
    }

    /// `text` is what the box draws, unmarked: a long one is folded to a few lines with a fade. Changes passes nil:
    /// its marked stretch is what the owner approves, already cut to the changed words (docs/mocks/landing-policy-diff).
    private func policyBox(_ content: some View, proposed: Bool, text: String?) -> some View {
        let folds = text.map { TaskDetailLogic.folds($0, lines: 6, characters: 320) } ?? false
        let folded = folds && !policyOpen
        return VStack(alignment: .leading, spacing: 4) {
            framedPolicy(content
                .font(.orbitSubtext)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .frame(maxHeight: folded ? Self.foldedPolicyHeight : nil, alignment: .top)
                .clipped()
                .mask {
                    if folded {
                        LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.7),
                                               .init(color: .clear, location: 1)],
                                       startPoint: .top, endPoint: .bottom)
                    } else {
                        Rectangle()
                    }
                }, proposed: proposed)
            if folds { foldButton($policyOpen).accessibilityIdentifier("landing-policy-change-policy-fold") }
        }
    }

    private func foldButton(_ open: Binding<Bool>) -> some View {
        Button(open.wrappedValue ? TaskDetailCopy.Words(l10n).showLess : TaskDetailCopy.Words(l10n).showMore) {
            withAnimation(.easeOut(duration: 0.2)) { open.wrappedValue.toggle() }
        }
        .font(.orbitSubtext.weight(.semibold))
        .buttonStyle(.borderless)
    }

    private func framedPolicy(_ content: some View, proposed: Bool) -> some View {
        content
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(proposed ? Color.accentColor.opacity(0.08) : Color.secondary.opacity(0.06),
                        in: RoundedRectangle(cornerRadius: 8))
            .overlay {
                if proposed {
                    RoundedRectangle(cornerRadius: 8).strokeBorder(Color.accentColor.opacity(0.28), lineWidth: 1)
                }
            }
    }

    /// A changed clause with insertions in green and removals struck through in red.
    private static func marked(_ clause: LandingPolicyDiff.Clause) -> AttributedString {
        var out = AttributedString()
        for run in clause.runs {
            var piece = AttributedString(run.text)
            switch run.op {
            case .kept:
                break
            case .inserted:
                piece.backgroundColor = Color.green.opacity(0.2)
                piece.underlineStyle = Text.LineStyle(pattern: .solid, color: .green)
            case .removed:
                piece.foregroundColor = .secondary
                piece.backgroundColor = Color.red.opacity(0.12)
                piece.strikethroughStyle = Text.LineStyle(pattern: .solid, color: .red)
            }
            out += piece
        }
        return out
    }
}

/// A manual step's list: each step's words, the address to open and the command to copy.
struct OwnerRequestSteps: View {
    @Environment(\.l10n) private var l10n
    let steps: [OwnerRequestStep]
    @State private var copied: Int?
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text("\(index + 1)")
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .frame(width: 20, height: 20)
                        .background(Color.secondary.opacity(0.12), in: Circle())
                    VStack(alignment: .leading, spacing: 4) {
                        Text(step.text).font(.orbitProse)
                        if let link = step.link {
                            valueRow(link) {
                                if let url = OwnerRequests.openableLink(link) {
                                    Button(l10n.t(OrbitL10n.Sessions.ownerRequestStepOpen)) { openURL(url) }
                                        .buttonStyle(.borderless).font(.orbitLabel.weight(.semibold))
                                }
                            }
                        }
                        if let command = step.command {
                            valueRow(command) {
                                Button(l10n.t(copied == index ? OrbitL10n.Sessions.ownerRequestStepCopied : OrbitL10n.Sessions.ownerRequestStepCopy)) {
                                    PlatformPasteboard.copyString(command)
                                    copied = index
                                }
                                .buttonStyle(.borderless).font(.orbitLabel.weight(.semibold))
                            }
                        }
                    }
                }
            }
        }
    }

    private func valueRow(_ value: String, @ViewBuilder action: () -> some View) -> some View {
        HStack(spacing: 8) {
            Text(value).font(.orbitMono).textSelection(.enabled).lineLimit(3)
            action()
        }
        .padding(.horizontal, 8).padding(.vertical, 4)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 6))
    }
}

/// Where this conversation's requests' ending turns stand, and the Send now that sends one into the
/// running turn (`ConsoleModel.resolutionTurns`). Nil where no console sets it.
struct ResolutionTurnsHost: Equatable {
    let progress: [String: ResolutionProgress]
    var consoleID: ObjectIdentifier? = nil
    let sendNow: @MainActor (String) -> Void

    static func == (lhs: ResolutionTurnsHost, rhs: ResolutionTurnsHost) -> Bool {
        lhs.consoleID == rhs.consoleID && lhs.progress == rhs.progress
    }
}

private struct ResolutionTurnsKey: EnvironmentKey {
    static let defaultValue: ResolutionTurnsHost? = nil
}

extension EnvironmentValues {
    var resolutionTurns: ResolutionTurnsHost? {
        get { self[ResolutionTurnsKey.self] }
        set { self[ResolutionTurnsKey.self] = newValue }
    }
}

/// A request that has ended, as one row: how, who, when, and from which device (panel 4). With the turn
/// telling the agent under it — waiting, with Send now, sent in, or read — the device leaves the line
/// (docs/mocks/owner-request-ended-turn, option A).
struct OwnerRequestResolvedLine: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var appModel: AppModel?
    let model: OwnerRequestsModel
    let request: OwnerRequest
    @Environment(\.resolutionTurns) private var resolutionTurns
    @State private var busy = false
    @State private var failure: String?
    @State private var open = false

    private var runner: String {
        (request.secretSpec?.runnerId ?? request.changeSpec?.runnerId).map { model.runnerName($0) } ?? l10n.t(OrbitL10n.Sessions.ownerRequestThisRunner)
    }

    private var icon: (String, Color) {
        #if os(macOS)
        let done = OrbitTokens.Palette.successSolid, declined = OrbitTokens.Palette.error, quiet = OrbitTokens.Palette.text3
        #else
        let done = Color.green, declined = Color.red, quiet = Color.secondary
        #endif
        switch request.state {
        case .done: return ("checkmark.circle.fill", done)
        case .declined: return ("xmark.circle.fill", declined)
        case .expired: return ("clock", quiet)
        case .withdrawn, .pending: return ("arrow.uturn.backward.circle", quiet)
        }
    }

    private var reader: TeamAccounts.Reader? { appModel?.accounts.reader(appModel?.user) }

    private var progress: ResolutionProgress? { resolutionTurns?.progress[PublicID.toPublic(request.id)] }

    private var details: some View {
        OwnerRequestDetails(open: $open) { OwnerRequestAsked(model: model, source: request, runner: runner) }
    }

    var body: some View {
        #if os(macOS)
        macRow
        #else
        phoneRow
        #endif
    }

    #if os(macOS)
    /// What the title and outcome keep beside who and when; with less, as beside a long name, that goes under them.
    private static let titleMinWidth: CGFloat = 90

    /// Web's `.owner-request-resolved`: what was asked and how it ended on the left, who and when at the right.
    private var macRow: some View {
        let shape = RoundedRectangle(cornerRadius: 10)
        return VStack(alignment: .leading, spacing: 4) {
            ViewThatFits(in: .horizontal) {
                macLine(whoBeside: true)
                macLine(whoBeside: false)
            }
            details.padding(.leading, 28)
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .background(OrbitTokens.Palette.bgRaised, in: shape)
        .overlay {
            shape.strokeBorder(request.state == .done ? OrbitTokens.Palette.successSolid.opacity(0.4)
                                                      : OrbitTokens.Palette.border)
        }
        .accessibilityIdentifier("owner-request-\(request.id)")
    }

    private func macLine(whoBeside: Bool) -> some View {
        let grant = OwnerRequests.resolvedGrant(request)
        let device = OwnerRequests.deviceLabel(request.resolvedClient, l10n: l10n)
        let title = OwnerRequests.displayTitle(request, l10n: l10n)
        let outcome = OwnerRequests.outcomeLine(request, runner: runner, l10n: l10n)
        let who = Group {
            // With the turn's progress under it the device moves into the tip, so the column stays two lines.
            Text(OwnerRequests.byLine(request, reader: reader, l10n: l10n)).help(progress == nil ? "" : device ?? "")
            if let progress { progressLine(progress) } else if let device { Text(device) }
        }
        .font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
        let titleMinWidth = OrbitTextScale.points(Self.titleMinWidth)
        return HStack(spacing: 10) {
            Image(systemName: icon.0).foregroundStyle(icon.1).font(.title3)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.orbitProse.weight(.semibold)).foregroundStyle(OrbitTokens.Palette.text1)
                    .help(title)
                Group {
                    Text(outcome)
                        .help(outcome)
                    if let grant, let line = OwnerRequests.grantLine(grant, runner: runner, l10n: l10n, reader: appModel?.teamReader) {
                        // Whole on a narrow card too: when a key goes is not for a tip alone.
                        Text(line).lineLimit(nil).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text2)
                if !whoBeside { who.lineLimit(nil).fixedSize(horizontal: false, vertical: true) }
                if let failure { Text(failure).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.error).help(failure) }
            }
            .lineLimit(open ? nil : 1).truncationMode(.tail)
            .frame(minWidth: titleMinWidth, idealWidth: titleMinWidth, maxWidth: .infinity, alignment: .leading)
            if grant?.state == .active { revokeButton.requestLink() }
            if whoBeside { VStack(alignment: .trailing, spacing: 2) { who }.fixedSize() }
        }
    }
    #endif

    private func progressLine(_ progress: ResolutionProgress) -> some View {
        HStack(spacing: 0) {
            Text(progress.line(time: { OwnerConfirmations.receiptTime($0) }, l10n: l10n))
            if case .queued(let turnId?, _, true) = progress, let host = resolutionTurns {
                Text(" · ")
                Button(l10n.t(OrbitL10n.Sessions.ownerRequestProgressSendNow)) { host.sendNow(turnId) }
                    .buttonStyle(.borderless).foregroundStyle(Color.accentColor)
                    .accessibilityIdentifier("owner-request-\(request.id)-send-now")
            }
        }
    }

    private var revokeButton: some View {
        Button(l10n.t(OrbitL10n.Sessions.ownerRequestRevoke)) {
            busy = true
            Task { @MainActor in
                do { try await model.revokeSecret(request) } catch { failure = error.localizedDescription }
                busy = false
            }
        }
        .disabled(busy)
    }

    #if os(iOS)
    private var phoneRow: some View {
        let grant = OwnerRequests.resolvedGrant(request)
        return HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon.0).foregroundStyle(icon.1).font(.title3)
            VStack(alignment: .leading, spacing: 2) {
                Text(OwnerRequests.displayTitle(request, l10n: l10n)).font(.orbitSubtext.weight(.semibold))
                Text(OwnerRequests.outcomeLine(request, runner: runner, l10n: l10n)).font(.orbitLabel).foregroundStyle(.secondary)
                if let grant, let line = OwnerRequests.grantLine(grant, runner: runner, l10n: l10n, reader: appModel?.teamReader) {
                    Text(line).font(.orbitLabel).foregroundStyle(.secondary)
                }
                Text([OwnerRequests.byLine(request, reader: reader, l10n: l10n), progress == nil ? OwnerRequests.deviceLabel(request.resolvedClient, l10n: l10n) : nil]
                        .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                if let progress {
                    progressLine(progress).font(.orbitLabel).foregroundStyle(.secondary)
                }
                if let failure { Text(failure).font(.orbitLabel).foregroundStyle(.red) }
                details.padding(.top, 4)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if grant?.state == .active {
                revokeButton.buttonStyle(.borderless).font(.orbitLabel)
            }
        }
        .padding(12)
        .overlay(RoundedRectangle(cornerRadius: 10)
            .strokeBorder((request.state == .done ? Color.green : Color.secondary).opacity(0.35)))
        .accessibilityIdentifier("owner-request-\(request.id)")
    }
    #endif
}

/// A request put off with Remind me later, folded until it comes back.
struct OwnerRequestSnoozedLine: View {
    @Environment(\.l10n) private var l10n
    let model: OwnerRequestsModel
    let request: OwnerRequest
    let until: Date

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "clock").foregroundStyle(.secondary)
            Text(OwnerRequests.displayTitle(request, l10n: l10n)).font(.orbitSubtext).lineLimit(1)
            Spacer(minLength: 8)
            Text(OwnerRequests.reminderLine(until, l10n: l10n)).font(.orbitLabel).foregroundStyle(.secondary)
            Button(l10n.t(OrbitL10n.Sessions.ownerRequestShowNow)) { model.wake(request.id) }.buttonStyle(.borderless).font(.orbitLabel)
        }
        #if os(macOS)
        .padding(.horizontal, 14).padding(.vertical, 6)
        .overlay(RoundedRectangle(cornerRadius: 10)
            .strokeBorder(OrbitTokens.Palette.border, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
        #else
        .padding(10)
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.3)))
        #endif
    }
}

