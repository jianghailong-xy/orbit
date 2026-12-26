import SwiftUI
import OrbitKit

/// The one Share panel — a session's, a task's and a project's alike: web's `ShareModal` as the
/// contract draws it for the apps (docs/share-links-design.md §8; docs/mocks/share-links/07-mobile ③).
/// From the top: Access (Only you / Anyone with the link), the public link with Copy Link and Share
/// Link…, the layers the link includes with how much each holds, the Live line, Expires, and how
/// often it was opened. Every change is saved as it is made — Done only closes — and turning the link
/// off asks first, since whoever has it loses it at once. The same view on iOS and macOS, presented
/// as a sheet: from the session's nav bar or window toolbar, and from the task's and the project's ⋯
/// menus.
///
/// A session's panel, given where and how the agent runs a guest's message (`guests`), also carries
/// People who can reply (docs/session-guests-design.md §3): under Access, or under the link's sections
/// while one is open, as web's `ShareModal` places it.
///
/// What it says and what each press sends is `SharePanel` (OrbitKit), where it is tested; this view
/// draws it and runs the requests, with a fresh `APIClient` built from the app's baseURL + tokenStore
/// (as `ConsoleModel` does). `onChange` hands every read and save back to whoever opened it, so a
/// menu's "Live link" follows what was done here without asking the server again.
struct ShareSheet: View {
    let kind: ShareRootKind
    let rootID: String
    let baseURL: URL
    let tokenStore: TokenStore
    var onChange: (ShareLinkRead) -> Void = { _ in }
    /// A session's public link or its people changed: the list row's globe and two-person icon read them.
    var onAccessChange: () -> Void = {}
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n

    @State private var panel: SharePanel
    @State private var busy = false
    @State private var confirmingTurnOff = false
    @State private var copied = false
    @State private var errorText: String?
    @State private var people: SessionGuestsPanel?
    @State private var removing = false
    @FocusState private var emailFocused: Bool

    init(kind: ShareRootKind, rootID: String, baseURL: URL, tokenStore: TokenStore,
         guests: SessionGuestContext? = nil,
         onAccessChange: @escaping () -> Void = {},
         onChange: @escaping (ShareLinkRead) -> Void = { _ in }) {
        self.kind = kind
        self.rootID = rootID
        self.baseURL = baseURL
        self.tokenStore = tokenStore
        self.onChange = onChange
        self.onAccessChange = onAccessChange
        _panel = State(initialValue: SharePanel(kind: kind, invitesPeople: guests != nil))
        _people = State(initialValue: kind == .session ? guests.map(SessionGuestsPanel.init(context:)) : nil)
    }

    private var api: APIClient { APIClient(baseURL: baseURL, tokenStore: tokenStore) }

    var body: some View {
        NavigationStack {
            Form {
                switch panel.phase {
                case .loading:
                    HStack { Spacer(); ProgressView(); Spacer() }
                case .failed(let reason):
                    Section {
                        Text(l10n.t(OrbitL10n.Settings.shareCouldNotLoad) + " " + reason)
                        Button(l10n.t(OrbitL10n.Common.retry)) { Task { await load() } }
                    }
                case .ready:
                    accessSection
                    if let url = panel.publicURL(base: baseURL) {
                        linkSection(url)
                        includesSection
                        updatesSection
                    }
                    if people != nil { peopleSection }
                }
                if let errorText {
                    Section { Text(errorText).font(.footnote).foregroundStyle(.red) }
                }
            }
            // A Mac form lays its rows out in columns unless told otherwise; grouped reads as the
            // phone's sections do (and is already the phone's default).
            .formStyle(.grouped)
            .navigationTitle(panel.title(l10n: l10n))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                #if os(iOS)
                ToolbarItem(placement: .topBarTrailing) {
                    Button(l10n.t(OrbitL10n.Common.done)) { dismiss() }
                }
                #else
                ToolbarItem(placement: .confirmationAction) {
                    Button(l10n.t(OrbitL10n.Common.done)) { dismiss() }
                }
                #endif
            }
        }
        .task { await load() }
        .task { await loadPeople() }
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 560)
        #endif
    }

    // MARK: the sections, top to bottom

    /// Choosing Only you while a link is open does not turn it off: it asks, and the picker keeps
    /// showing the link as it is until the answer is yes.
    private var accessSection: some View {
        Section {
            Picker(selection: Binding(get: { panel.access }, set: { choose($0) })) {
                ForEach(SharePanel.Access.allCases) { access in
                    Text(access.label(l10n: l10n)).tag(access)
                }
            } label: {
                Label(l10n.t(OrbitL10n.Settings.shareAccess), systemImage: panel.access == .onlyYou ? "lock" : "globe")
            }
            .disabled(busy)
            // On the picker that asks, so the panel opens against it rather than at the top of the
            // form.
            .orbitConfirmation(l10n.t(OrbitL10n.Settings.sharedLinksTurnOffTitle), isPresented: $confirmingTurnOff) {
                Button(l10n.t(OrbitL10n.Settings.sharedLinksTurnOff), role: .destructive) { Task { await turnOff() } }
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
            } message: {
                Text(l10n.t(OrbitL10n.Settings.sharedLinksTurnOffDetail))
            }
        } footer: {
            Text(panel.accessDetail(l10n: l10n))
        }
    }

    private func linkSection(_ url: URL) -> some View {
        Section {
            Text(url.absoluteString)
                .font(.footnote.monospaced())
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .textSelection(.enabled)
            Button {
                PlatformPasteboard.copyString(url.absoluteString)
                PlatformHaptics.success()
                copied = true
                Task { @MainActor in
                    try? await Task.sleep(nanoseconds: 1_500_000_000)
                    copied = false
                }
            } label: {
                Label(copied ? l10n.t(OrbitL10n.Settings.shareCopied) : l10n.t(OrbitL10n.Settings.sharedLinksCopyLinkTitle),
                      systemImage: copied ? "checkmark" : "link")
            }
            ShareLink(item: url) {
                Label(l10n.t(OrbitL10n.Settings.sharedLinksShareLinkTitle), systemImage: "square.and.arrow.up")
            }
        }
    }

    /// One switch per layer, with what it is and how much it holds. The root's own content is always
    /// on; a layer under Task pages sits indented beneath it and cannot be pressed while it is off.
    private var includesSection: some View {
        Section {
            ForEach(panel.layers(l10n: l10n)) { row in
                Toggle(isOn: Binding(get: { row.isOn }, set: { on in toggle(row, on: on) })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.name)
                        Text(row.detail)
                            .font(.footnote)
                            .foregroundStyle(row.warns ? Color.orange : Color.secondary)
                        if let count = row.count {
                            Text(count).font(.footnote).monospacedDigit().foregroundStyle(.secondary)
                        }
                    }
                    .padding(.leading, row.isNested ? 16 : 0)
                }
                .disabled(!row.isEditable || busy)
            }
        } header: {
            Text(l10n.t(OrbitL10n.Settings.shareIncludes))
        }
    }

    /// Live, said as the fact it is (§2), then Expires; under them how long the link has left and
    /// how often it was opened.
    private var updatesSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 2) {
                Text(l10n.t(OrbitL10n.Settings.shareUpdates))
                HStack(spacing: 6) {
                    Circle().fill(Color.green).frame(width: 7, height: 7)
                    Text(l10n.t(OrbitL10n.Settings.shareLiveLine))
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Picker(l10n.t(OrbitL10n.Settings.shareExpires), selection: Binding(get: { panel.expirySelection },
                                                                              set: { chooseExpiry($0) })) {
                ForEach(panel.expiryOptions(l10n: l10n)) { option in
                    Text(option.label).tag(option.value)
                }
            }
            .disabled(busy)
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if let hint = panel.expiryHint(l10n: l10n) { Text(hint) }
                if let views = panel.viewsLine(now: Date(), l10n: l10n) { Text(views) }
            }
        }
    }

    /// People who can reply: the email and Invite, one row per guest, then what inviting means — in
    /// amber in a mode that does not ask, with the tick the first invite there needs.
    @ViewBuilder
    private var peopleSection: some View {
        if let people {
            Section {
                HStack(spacing: 8) {
                    TextField(SessionGuestsCopy.emailPlaceholder,
                              text: Binding(get: { people.email }, set: { self.people?.editEmail($0) }))
                        .textContentType(.emailAddress)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        #endif
                        .focused($emailFocused)
                        // Return picks the suggestion ↑/↓ highlighted, and otherwise invites
                        // what was typed, as before.
                        .onSubmit {
                            if self.people?.pickHighlighted() == true { emailFocused = true; return }
                            Task { await invite() }
                        }
                        .onKeyPress(.upArrow) { moveHighlight(-1) }
                        .onKeyPress(.downArrow) { moveHighlight(1) }
                        #if os(macOS)
                        .onExitCommand { self.people?.closeSuggestions() }
                        #endif
                    Button(SessionGuestsCopy.invite) { Task { await invite() } }
                        .buttonStyle(.borderedProminent)
                        .disabled(!people.canInvite)
                }
                if emailFocused, !people.shownSuggestions.isEmpty {
                    suggestionList(people)
                }
                if let error = people.error {
                    Text(error).font(.footnote).foregroundStyle(.red)
                }
                ForEach(people.guests ?? []) { guest in
                    HStack(spacing: 10) {
                        Text(String(guest.name.trimmingCharacters(in: .whitespaces).prefix(1)).uppercased())
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.white)
                            .frame(width: 28, height: 28)
                            .background(Circle().fill(Color.accentColor))
                        // Name, email and today's messages stacked, one line each: a phone's row has no
                        // room for the web's columns beside Remove.
                        VStack(alignment: .leading, spacing: 1) {
                            Text(guest.name).lineLimit(1)
                            Text(guest.email).font(.footnote).foregroundStyle(.secondary)
                                .lineLimit(1).truncationMode(.middle)
                            Text(SessionGuestsCopy.activity(guest))
                                .font(.footnote).monospacedDigit().foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer(minLength: 6)
                        Button(SessionGuestsCopy.remove) { Task { await remove(guest) } }
                            .buttonStyle(.bordered)
                            .disabled(removing)
                            .accessibilityLabel(SessionGuestsCopy.remove + " " + guest.name)
                    }
                }
                if people.needsAcknowledge {
                    Toggle(SessionGuestsCopy.acknowledge,
                           isOn: Binding(get: { people.acknowledged }, set: { self.people?.acknowledged = $0 }))
                        #if os(macOS)
                        .toggleStyle(.checkbox)
                        #endif
                }
            } header: {
                Text(SessionGuestsCopy.peopleWhoCanReply)
            } footer: {
                Text(people.consequence.text)
                    .foregroundStyle(people.consequence.warns ? Color.orange : Color.secondary)
            }
        }
    }

    /// The people the owner has invited before, under the focused email field (board
    /// docs/mocks/share-links/14-guest-suggestions): a press fills the email in, and never invites.
    @ViewBuilder
    private func suggestionList(_ people: SessionGuestsPanel) -> some View {
        let shown = people.shownSuggestions
        VStack(alignment: .leading, spacing: 2) {
            if people.trimmedEmail.isEmpty {
                Text(SessionGuestsCopy.invitedBefore).font(.caption).foregroundStyle(.secondary)
            }
            ForEach(Array(shown.enumerated()), id: \.element.id) { index, person in
                Button {
                    self.people?.pick(person)
                    emailFocused = true
                } label: {
                    HStack(spacing: 8) {
                        Text(String(person.name.trimmingCharacters(in: .whitespaces).prefix(1)).uppercased())
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.white)
                            .frame(width: 24, height: 24)
                            .background(Circle().fill(Color.accentColor))
                        VStack(alignment: .leading, spacing: 1) {
                            highlighted(person.name, people.email).lineLimit(1)
                            highlighted(person.email, people.email)
                                .font(.footnote).foregroundStyle(.secondary)
                                .lineLimit(1).truncationMode(.middle)
                        }
                        Spacer(minLength: 6)
                        Text(SessionGuestSuggestions.date(person.lastInvitedAt))
                            .font(.footnote).foregroundStyle(.tertiary)
                    }
                    .padding(.vertical, 3)
                    .padding(.horizontal, 6)
                    .background(RoundedRectangle(cornerRadius: 5)
                        .fill(index == people.highlighted ? Color.secondary.opacity(0.12) : Color.clear))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(person.name + ", " + person.email)
            }
        }
    }

    /// A name or email with the typed query bold where it starts a word.
    private func highlighted(_ text: String, _ query: String) -> Text {
        var out = AttributedString()
        for run in SessionGuestSuggestions.runs(text, query: query) {
            var piece = AttributedString(run.text)
            if run.bold { piece.inlinePresentationIntent = .stronglyEmphasized }
            out.append(piece)
        }
        return Text(out)
    }

    private func moveHighlight(_ step: Int) -> KeyPress.Result {
        guard let people, !people.shownSuggestions.isEmpty else { return .ignored }
        self.people?.moveHighlight(by: step)
        return .handled
    }

    // MARK: presses

    private func choose(_ access: SharePanel.Access) {
        switch panel.step(to: access) {
        case .open(let request): Task { await save(request) }
        case .confirmTurnOff: confirmingTurnOff = true
        case .nothing: break
        }
    }

    private func toggle(_ row: ShareLayerRow, on: Bool) {
        guard let layer = row.layer else { return }
        let request = panel.toggle(layer, on: on)
        Task { await save(request) }
    }

    private func chooseExpiry(_ value: String) {
        guard let request = panel.chooseExpiry(value, now: Date()) else { return }
        Task { await save(request) }
    }

    // MARK: the server

    @MainActor
    private func load() async {
        errorText = nil
        do {
            let read = try await api.shareLink(kind, rootID)
            panel.loaded(read)
            onChange(read)
        } catch {
            panel.loadFailed(APIClient.failureReason(error))
        }
    }

    @MainActor
    private func loadPeople() async {
        guard people != nil else { return }
        do {
            people?.loaded(try await api.sessionGuests(rootID))
        } catch {
            errorText = APIClient.failureReason(error)
        }
        await loadSuggestions()
    }

    /// The people the owner has invited before. A failure leaves the field as it was without them:
    /// they only save typing, so nothing is said.
    @MainActor
    private func loadSuggestions() async {
        guard people != nil, let found = try? await api.sessionGuestSuggestions(rootID) else { return }
        people?.suggestionsLoaded(found)
    }

    @MainActor
    private func invite() async {
        guard let email = people?.beginInvite() else { return }
        do {
            people?.invited(try await api.inviteSessionGuest(rootID, email: email))
        } catch {
            people?.inviteFailed(APIClient.failureReason(error))
            return
        }
        onAccessChange()
        await loadSuggestions()
    }

    @MainActor
    private func remove(_ guest: SessionGuestPerson) async {
        removing = true
        errorText = nil
        do {
            people?.loaded(try await api.removeSessionGuest(rootID, userID: guest.userId))
        } catch {
            errorText = SessionGuestsCopy.couldNotRemove + ": " + APIClient.failureReason(error)
            removing = false
            return
        }
        removing = false
        onAccessChange()
        await loadSuggestions()
    }

    @MainActor
    private func save(_ request: PutShareLinkRequest) async {
        busy = true
        errorText = nil
        do {
            let link = try await api.putShareLink(kind, rootID, request)
            panel.saved(link)
            onChange(ShareLinkRead(link: link, counts: panel.counts))
            onAccessChange()
        } catch {
            panel.saveFailed()
            errorText = APIClient.failureReason(error)
        }
        busy = false
    }

    @MainActor
    private func turnOff() async {
        busy = true
        errorText = nil
        do {
            try await api.turnOffShareLink(kind, rootID)
            panel.turnedOff()
            copied = false
            onChange(ShareLinkRead(link: nil, counts: panel.counts))
            onAccessChange()
        } catch {
            errorText = APIClient.failureReason(error)
        }
        busy = false
    }
}

extension SessionGuestContext {
    /// Where and how the agent runs a guest's message in this session, for People who can reply: the
    /// machine its page names, else its runner's or its workspace's label, and its permission mode.
    @MainActor
    static func of(_ session: Session, agents: AgentsModel?, accountDefault: String? = nil) -> SessionGuestContext {
        let workspace = session.agent?.id ?? session.agentId
        let runnerID = session.assignedRunnerId ?? workspace.flatMap { agents?.agent($0)?.runnerId }
        let name = agents?.machineName(for: session) ?? agents?.runnerLabel(runnerID) ?? runnerID ?? "Shared"
        return SessionGuestContext(runnerName: name, permissionMode: session.permissionMode, accountDefault: accountDefault)
    }
}
