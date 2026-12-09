import SwiftUI
import OrbitKit

// The Machines & models page's own sections (docs/mocks/infrastructure-page/03-ios.png) — Needs you, Account
// pools and API keys — around the machines `RunnersListView` lists between them. Each draws what it is
// handed and says what a press means through the closure it is given, so the page a phone pushes from
// Settings and the Mac's section column share them. What the block at the top says, and when, is
// OrbitKit's (`MachinesAndModels`), tested there.

/// The lists the page is read from, as `AppModel` holds them: the machines, the pools the account is in
/// and its own — a Codex one with its people and keys read beside its accounts, once they are — and the
/// account's own keys.
struct MachinesAndModelsLists {
    let runners: [Runner]
    /// The account's workspaces, read with the machines: whether one runs on a key decides whether a machine
    /// with no coding CLI signed in can run anything.
    let workspaces: [Agent]
    let memberPools: [SharedPool]
    let ownPools: [ProviderPool]
    let keys: [ConfiguredProvider]
    /// Every list has had its answer, a failed one included: Needs you at the top waits for that, so it
    /// doesn't change under the reader as each list arrives.
    let settled: Bool
    /// The terminals asking to be approved, read by the owner-requests model — all machines' for the
    /// page's Needs you section, one machine's for its own page.
    let terminalRequests: [TerminalRequest]

    @MainActor init(_ model: AppModel) {
        runners = model.runners?.runners ?? []
        workspaces = model.runners?.agents ?? []
        memberPools = model.sharedPools?.pools ?? []
        ownPools = (model.agents?.providerPools ?? []).map { pool -> ProviderPool in
            guard CodexLoginPool.isLoginPool(pool),
                  let access = model.sharedPools?.access(pool.id) else { return pool }
            return SharedPools.ownPoolWithAccess(pool, access)
        }
        keys = model.agents?.ownKeys ?? []
        terminalRequests = model.ownerRequests?.terminalRequests ?? []
        let states = [model.runners?.loadState, model.agents?.poolsState, model.agents?.ownKeysState,
                      model.sharedPools?.loadState]
        settled = states.allSatisfy { state in state.map { $0.hasLoaded || $0.lastLoadFailed } ?? false }
    }

    var attention: [MachinesAndModels.Attention] {
        MachinesAndModels.attention(runners: runners, workspaces: workspaces,
                                 memberPools: memberPools.map(SharedPools.asProviderPool), ownPools: ownPools)
    }

    /// What Settings' row counts: the page's Needs you holds the waiting terminals beside the
    /// machines and pools that need a person.
    var needsYouCount: Int {
        attention.count + Terminals.liveRequests(terminalRequests).count
    }

    /// The account's own Codex pools, whose people and keys are read one by one.
    @MainActor static func codexPoolIDs(_ model: AppModel) -> [String] {
        (model.agents?.providerPools ?? []).filter(CodexLoginPool.isLoginPool).map(\.id)
    }
}

// MARK: - Needs you

/// A line for each thing that waits on a person, in the web's words, each with its way out: a machine's
/// record, a pool's page — and the terminals asking to be approved above them, as their cards
/// (docs/mocks/waiting-on-you-removal/02 ①).
struct MachinesAndModelsNeedsYouSection: View {
    let items: [MachinesAndModels.Attention]
    /// Every machine's waiting terminals, oldest first; empty draws no cards.
    var terminals: [TerminalRequest] = []
    /// The owner-requests model the cards approve and deny through.
    var ownerRequests: OwnerRequestsModel? = nil
    /// The card a push or the needs-you line opened.
    var lit: String? = nil
    var onSaid: (String) -> Void = { _ in }
    /// Whether a pool's line opens its page — the Mac has no pool pages, so there the line only says why.
    var opensPools = true
    let open: (MachinesAndModels.Attention) -> Void

    var body: some View {
        Section {
            if let ownerRequests, !terminals.isEmpty {
                TerminalRequestCards(model: ownerRequests, requests: terminals, lit: lit, onSaid: onSaid)
            }
            ForEach(items) { item in
                MachinesAndModelsAttentionRow(item: item, open: opens(item) ? open : nil)
            }
        } header: {
            RunnerSectionHeader(MachinesAndModels.needsYou)
        }
    }

    private func opens(_ item: MachinesAndModels.Attention) -> Bool {
        if case .poolUnavailable = item.kind { return opensPools }
        return true
    }
}

/// One line: a dot, what happened with its names in bold, what it means under it, and its press.
private struct MachinesAndModelsAttentionRow: View {
    let item: MachinesAndModels.Attention
    let open: ((MachinesAndModels.Attention) -> Void)?

    var body: some View {
        HStack(spacing: 12) {
            Circle()
                .fill(dot)
                .frame(width: 8, height: 8)
            VStack(alignment: .leading, spacing: 2) {
                Text(machinesAndModelsBold(item.line, item.names))
                Text(item.detail)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(Color.secondary)
            }
            Spacer(minLength: 8)
            if let open {
                press { open(item) }
                    .buttonBorderShape(.capsule)
                    .controlSize(.small)
            }
        }
        .padding(.vertical, 2)
    }

    /// Grey for a machine that is away, amber for the rest — the web's two dots.
    private var dot: Color {
        if case .offline = item.kind { return RunnerInk.idle }
        return Color.orange
    }

    @ViewBuilder private func press(_ action: @escaping () -> Void) -> some View {
        switch item.kind {
        case .offline, .noCliSignedIn, .updating:
            Button(MachinesAndModels.details, action: action)
                .buttonStyle(.bordered)
        case .poolUnavailable:
            Button(MachinesAndModels.manage, action: action)
                .buttonStyle(.bordered)
        }
    }
}

/// `text` with each of `names` set in bold, the way the web's lines set them.
func machinesAndModelsBold(_ text: String, _ names: [String]) -> AttributedString {
    var out = AttributedString(text)
    var from = out.startIndex
    for name in names where !name.isEmpty {
        guard let range = out[from...].range(of: name) else { continue }
        out[range].inlinePresentationIntent = .stronglyEmphasized
        from = range.upperBound
    }
    return out
}

// MARK: - Account pools

/// The pools the account is in, then its own: a row each, saying where it stands. A row opens the pool's
/// page where there is one to open (`open` set) — not on the Mac, which has no pool pages.
struct MachinesAndModelsPoolsSection: View {
    let memberPools: [SharedPool]
    let ownPools: [ProviderPool]
    let open: ((NavNode) -> Void)?

    var body: some View {
        if !memberPools.isEmpty || !ownPools.isEmpty {
            Section {
                ForEach(memberPools) { pool in
                    row(NavNode.sharedPool(poolID: pool.id)) {
                        CodexPoolRowLabel(pool: SharedPools.asProviderPool(pool))
                    }
                }
                ForEach(ownPools) { pool in
                    row(NavNode.accountPool(poolID: pool.id)) {
                        if ProviderPools.runsCodex(pool) {
                            CodexPoolRowLabel(pool: pool)
                        } else {
                            PoolRowLabel(engine: "claude", title: pool.label, line: nil,
                                         value: ProvidersOverview.poolSummary(pool))
                        }
                    }
                }
            } header: {
                RunnerSectionHeader(ProvidersOverview.accountPools)
            } footer: {
                Text(ProvidersOverview.accountPoolsDetail)
            }
        }
    }

    /// A row that pushes its pool's page — a `Button`, as every row the page pushes is — or only says.
    @ViewBuilder private func row<Label: View>(_ page: NavNode, @ViewBuilder label: () -> Label) -> some View {
        if let open {
            Button { open(page) } label: {
                HStack(spacing: 8) {
                    label()
                    RunnerChevron()
                }
                .foregroundStyle(Color.primary)
                .contentShape(Rectangle())
            }
            .runnerRowButtonStyle()
        } else {
            label()
        }
    }
}

/// A Codex pool's row, by who reads it (web's `PoolCard` head): its name — Shared once anybody but its
/// owner can use it — then whose it is and how many keys the reader can run on, or "Just me" and how many
/// of its accounts can run, and at its end the head's gauge, where the reader has one.
struct CodexPoolRowLabel: View {
    let pool: ProviderPool

    var body: some View {
        let value = ProvidersOverview.codexPoolValue(pool)
        PoolRowLabel(engine: "codex", title: pool.label, shared: ProvidersOverview.isShared(pool),
                     line: ProvidersOverview.codexPoolLine(pool), value: value?.label, valueTone: value?.tone)
    }
}

/// A pool's row: its engine's mark and its name — and a line under it, where it has one — and at its
/// end how many of its accounts a session could start on now, or the gauge a Codex pool's head reads, in
/// that gauge's tone.
struct PoolRowLabel: View {
    let engine: String
    let title: String
    var shared = false
    let line: String?
    let value: String?
    var valueTone: PoolStatus.Tone? = nil

    var body: some View {
        LabeledContent {
            if let value {
                if let valueTone {
                    Text(value)
                        .foregroundStyle(PoolTone.color(valueTone))
                } else {
                    Text(value)
                }
            }
        } label: {
            HStack(spacing: 12) {
                ProviderMark(provider: engine, size: 26)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        Text(title)
                            .lineLimit(1)
                        if shared {
                            PoolChip(text: CodexPoolPage.sharedChip, brand: true)
                        }
                    }
                    if let line {
                        Text(line)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(.secondary)
                    }
                }
            }
        }
    }
}

/// The colours a pool's status words and people are drawn in: web's tag colours, in the effect mock's
/// inks on light (system green/orange/red on their own washes read too faint) and the system colours on
/// dark.
enum PoolTone {
    private static let successColor = Color(light: Color(red: 0.141, green: 0.541, blue: 0.239), dark: .green)   // #248A3D
    private static let warningColor = Color(light: Color(red: 0.702, green: 0.353, blue: 0), dark: .orange)      // #B35A00
    private static let dangerColor  = Color(light: Color(red: 0.788, green: 0.149, blue: 0.106), dark: .red)     // #C9261B

    static func color(_ tone: PoolStatus.Tone) -> Color {
        switch tone {
        case .success: return successColor
        case .brand: return .accentColor
        case .warning: return warningColor
        case .danger: return dangerColor
        case .neutral: return .secondary
        }
    }

    static func hex(_ hex: String) -> Color {
        guard let c = TagChipColor.components(hex: hex) else { return .gray }
        return Color(red: c.red, green: c.green, blue: c.blue)
    }
}

// MARK: - API keys

/// The account's own keys, each vendor's together, each with the model a session on it starts on and the
/// engines it runs on (board iOS 1 ③) — and Disabled for one that is switched off. A DeepSeek key's row
/// ends with its account's balance, and opens the key's page where there is one to open (`open` set) —
/// not on the Mac. Keys are added and changed on the web.
struct MachinesAndModelsKeysSection: View {
    let keys: [ConfiguredProvider]
    /// Each DeepSeek key's balance by provider id, as last read.
    var balances: [String: ProviderBalanceReading] = [:]
    /// The model a Cursor key's session starts on: Cursor CLI's Auto, by its catalogue's name
    /// (`MachinesAndModels.cursorModel`) — a Cursor key has no model list of its own.
    var cursorModel = "Auto"
    var open: ((NavNode) -> Void)? = nil
    /// A key an account refused runs on: the provider's words, the next trial and Check again (contract §4).
    var health = AccountHealthRows()

    var body: some View {
        Section {
            if keys.isEmpty {
                Text(ProvidersOverview.noKeys).foregroundStyle(.secondary)
            }
            ForEach(ProvidersOverview.byVendor(keys)) { key in
                if let id = Self.pageID(key, mine: keys) {
                    if let open {
                        Button { open(.providerDetail(providerID: id)) } label: {
                            HStack(spacing: 8) {
                                row(key, balance: balances[id])
                                RunnerChevron()
                            }
                            .foregroundStyle(Color.primary)
                            .contentShape(Rectangle())
                        }
                        .runnerRowButtonStyle()
                    } else {
                        row(key, balance: balances[id])
                    }
                } else {
                    row(key, balance: nil)
                }
                healthRow(key)
            }
        } header: {
            RunnerSectionHeader(ProvidersOverview.apiKeys)
        } footer: {
            Text(ProvidersOverview.apiKeysDetail + " " + ProvidersOverview.editOnWeb)
        }
    }

    /// A key an account refused, on its own list row under the key's: a press on the key's row opens its page,
    /// so Check again can't share that row on iOS.
    @ViewBuilder private func healthRow(_ key: ConfiguredProvider) -> some View {
        if let id = key.providerID, let block = AccountHealth.block(health.blocks, providerID: id) {
            health.row(block)
                .padding(.leading, 38)
                .listRowSeparator(.hidden, edges: .top)
        }
    }

    /// The keys with a page of their own: a DeepSeek key (its account's balance) and a Cursor key (its
    /// last check, board iOS 4 ①).
    private static func pageID(_ key: ConfiguredProvider, mine: [ConfiguredProvider]) -> String? {
        DeepSeekBalance.key(for: key, mine: mine)?.providerID ?? (CursorRuntime.isKey(key) ? key.providerID : nil)
    }

    /// A key's name over its model and the engines it runs on, and at its end Disabled — or, for a
    /// DeepSeek key that is on, its account's balance once one is read, in the tone of what it comes to;
    /// for a Cursor key Cursor refused, Rejected (board iOS 4 ②).
    /// The value keeps the row's end (board iOS 1 ③): the engines line wraps beside it rather than
    /// pushing it under the row, as a `LabeledContent` does once its label runs wide.
    private func row(_ key: ConfiguredProvider, balance: ProviderBalanceReading?) -> some View {
        HStack(spacing: 12) {
            ProviderMark(provider: key.slug, size: 26, brandKey: key.presetSlug, label: key.label)
            VStack(alignment: .leading, spacing: 1) {
                Text(MachinesAndModels.keyLabel(key.label, presetSlug: key.presetSlug))
                    .lineLimit(1)
                if let model = CursorRuntime.isKey(key) ? cursorModel : MachinesAndModels.defaultModel(key) {
                    Text(model)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(.secondary)
                }
                // "Claude Code · OpenCode · DeepSeek Harness" — or a Claude subscription token's
                // "Claude Code · subscription token" (`ProvidersOverview.keyLine`).
                Text(ProvidersOverview.keyLine(key))
                    .font(.orbitListSubtitle)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if key.enabled == false {
                Text(MachinesAndModels.disabled)
                    .foregroundStyle(.secondary)
            } else if CursorRuntime.keyCheck(key) == .rejected {
                Text(CursorRuntime.keyRejectedTag)
                    .foregroundStyle(Color.orange)
            } else if let balance, let value = DeepSeekBalance.rowValue(DeepSeekBalance.state(balance)) {
                Text(value.label)
                    .foregroundStyle(PoolTone.color(value.tone))
                    .monospacedDigit()
            }
        }
    }
}
