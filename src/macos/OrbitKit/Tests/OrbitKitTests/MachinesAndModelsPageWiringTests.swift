import Foundation
import XCTest
import OrbitKit

/// SwiftUI doesn't exist on Linux, so nothing here compiles the app shells. These hold the
/// Machines & models page and a machine's pages to the effect mocks they were built from
/// (docs/mocks/infrastructure-page/03-ios.png, ios-detail.png) by reading the source they now *are*:
/// the page's blocks in the mock's order, a row whose label is the label colour and which pushes by
/// hand, Add Runner wired under the rows, the record's sections in the mocks' order, the engine and
/// name pages one push away on whichever stack the record rides — and every word and rule taken from
/// OrbitKit (`MachinesAndModels`, `RunnerAttention`, `RunnerPageCopy`, `RunnerPageFormat`), where it is
/// tested. Each check reads the slice of the file it is about, so a match somewhere else can't pass it.
final class MachinesAndModelsPageWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) wasn't found above this test. If it moved, point this check at its new home — "
                + "don't delete the check."
        }
    }

    /// Found by walking up from this file; never a skip, so the check can't go quiet when a file moves.
    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    private func appSource(_ relative: String) throws -> String {
        try source("src/macos/OrbitApp/Sources/OrbitApp/\(relative)")
    }

    /// From the first `start` through the next `end` after it.
    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    /// The text without its comment lines, which are free to talk about what the code must not do.
    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    /// Each of `pieces` is in `text`, in this order.
    private func assertInOrder(_ text: String, _ pieces: [String], _ what: String,
                               file: StaticString = #filePath, line: UInt = #line) throws {
        var from = text.startIndex
        for piece in pieces {
            let found = try XCTUnwrap(text.range(of: piece, range: from..<text.endIndex),
                                      "\(what): `\(piece)` is missing or out of order", file: file, line: line)
            from = found.upperBound
        }
    }

    private static let runnersFile = "Views/SkillsRunnersView.swift"
    private static let sectionsFile = "Views/MachinesAndModelsSections.swift"
    /// Every file the Machines & models page and a machine's pages are drawn from.
    private static let pageFiles = [runnersFile, sectionsFile, "Views/RunnerPageParts.swift",
                                    "Views/RunnerEnginePage.swift", "Views/RunnerNamePage.swift",
                                    "Views/AddRunnerSheet.swift"]

    private func runners() throws -> String { try appSource(Self.runnersFile) }

    /// The Machines & models page: the section's list on every shell, and Settings' page on a phone.
    private func lists() throws -> [(name: String, code: String)] {
        let text = try runners()
        return [
            ("the Machines & models page", code(try slice(text, from: "struct RunnersListView: View {",
                                                       to: "/// How a `RunnersModel` list shows its load outcome"))),
        ]
    }

    // MARK: the page (03-ios.png)

    /// Top to bottom: Needs you — only while something does, once every list has answered; the machines,
    /// Add Runner, the account pools, the API keys. Its title is the section's, and it reads each of its
    /// lists side by side.
    func testThePageHoldsTheMocksBlocksInOrder() throws {
        let page = try XCTUnwrap(try lists().first?.code)
        let body = try slice(page, from: "List(selection:", to: ".orbitRevealSurface()")
        try assertInOrder(body, ["if lists.settled {",
                                 "if !attention.isEmpty {",
                                 "MachinesAndModelsNeedsYouSection(",
                                 "ForEach(movable)", "RunnerSectionHeader(MachinesAndModels.machines(l10n),",
                                 "Text(MachinesAndModels.machinesDetail(l10n))", "RunnerAddSection { addingRunner = true }",
                                 "MachinesAndModelsPoolsSection(memberPools: lists.memberPools, ownPools: lists.ownPools,",
                                 "MachinesAndModelsKeysSection(keys: lists.keys, balances: model.agents?.deepSeekBalances ?? [:],"],
                          "the page's blocks")
        XCTAssertTrue(page.contains(".navigationTitle(title)"))
        XCTAssertTrue(page.contains("case .all:       return AppSection.runners.title"))
        // iOS Settings shows its Providers half, as the web's Settings nav has that group; the machines are
        // Settings' own Machines group.
        XCTAssertTrue(page.contains("enum Part { case all, providers }"))
        try assertInOrder(body, ["if part != .providers {", "ForEach(movable)", "RunnerAddSection { addingRunner = true }",
                                 "MachinesAndModelsPoolsSection("], "the machines, then the pools")
        // The machines are read again while the page is up, so a row's Offline and its "N / M running"
        // never come from two different reads' worth of time.
        try assertInOrder(page, ["await runners.load()",
                                 "await ViewPoll.run(model, every: 15, inFlight: { 15 }) { await runners.load() }"],
                          "the page's machines, read again while it is up — and the app can be seen")
        for read in [".task { await self.model.agents?.reloadPools() }",
                     ".task { await self.model.agents?.loadOwnKeys() }", ".task { await self.model.sharedPools?.load() }",
                     "await self.model.sharedPools?.loadAccess(id)",
                     // A DeepSeek key's row ends with its account's balance (936ebbd3c's Providers rows).
                     ".task { await self.model.agents?.loadDeepSeekBalances() }"] {
            XCTAssertTrue(page.contains(read), "the page reads \(read)")
        }
    }

    /// A DeepSeek key's row ends with its account's balance and, where the page is a stack's (iOS), every key's
    /// row opens the key's page — from Settings' stack and from the Machines & models section's own — as the
    /// row of Settings → Providers did before the two pages became one (936ebbd3c). A Cursor key's page is its
    /// own, with its last check (board iOS 4 ①); any other key's has Edit key, where a key with no model says
    /// so (docs/mocks/provider-key-no-models ⑤).
    func testADeepSeekKeysRowEndsWithItsBalanceAndOpensItsPage() throws {
        let sections = code(try appSource(Self.sectionsFile))
        let keys = try slice(sections, from: "struct MachinesAndModelsKeysSection: View {", to: "\n}\n")
        for piece in ["var balances: [String: ProviderBalanceReading] = [:]",
                      "if let id = key.providerID {",
                      "Button { open(.providerDetail(providerID: id)) } label: {",
                      "} else if let balance, let value = DeepSeekBalance.rowValue(DeepSeekBalance.state(balance, l10n: l10n), l10n: l10n) {"] {
            XCTAssertTrue(keys.contains(piece), "the API keys section lost `\(piece)`")
        }
        for stack in ["Views/SettingsSheet.swift", "Views/CompactShell.swift"] {
            XCTAssertTrue(code(try appSource(stack))
                .contains("case .providerDetail(let providerID): ProviderDetailSettingsPage(providerID: providerID)"),
                          "\(stack) has no destination for a DeepSeek key's page")
        }
    }

    /// Needs you at the top is OrbitKit's rules over the page's own lists — the account's own keys
    /// (GET /providers/mine) among them — and waits for every list's answer.
    func testNeedsYouIsOrbitKitsRulesOverThePagesLists() throws {
        let sections = code(try appSource(Self.sectionsFile))
        let read = try slice(sections, from: "struct MachinesAndModelsLists {", to: "struct MachinesAndModelsNeedsYouSection: View {")
        for piece in ["keys = model.agents?.ownKeys ?? []", "SharedPools.ownPoolWithAccess(pool, access)",
                      "settled = states.allSatisfy { state in state.map { $0.hasLoaded || $0.lastLoadFailed } ?? false }",
                      "workspaces = model.runners?.agents ?? []",
                      "MachinesAndModels.attention(runners: runners, workspaces: workspaces,",
                      "memberPools: memberPools.map(SharedPools.asProviderPool), ownPools: ownPools, l10n: l10n,",
                      "team: team)"] {
            XCTAssertTrue(read.contains(piece), "the page's lists lost \(piece)")
        }
        let agents = code(try appSource("AgentsModel.swift"))
        XCTAssertTrue(agents.contains("assignIfChanged(\\.ownKeys, try await api.personalProviders())"),
                      "the keys are the account's own, as the web page reads them")
        // Every press stays in the app: a machine's record, a pool's page. An engine signed out is no line.
        let page = try XCTUnwrap(try lists().first?.code)
        let presses = try slice(page, from: "private func openAttention(",
                                to: "model.push(own ? .accountPool(poolID: poolID) : .sharedPool(poolID: poolID))")
        for piece in ["model.selectedRunnerID = runnerID",
                      "model.push(.runnerDetail(runnerID: runnerID))",
                      "model.push(own ? .accountPool(poolID: poolID) : .sharedPool(poolID: poolID))"] {
            XCTAssertTrue(presses.contains(piece), "the page's presses lost \(piece)")
        }
        XCTAssertFalse(page.contains("openURL"), "nothing on the page opens the web")
    }

    private func detail() throws -> String {
        code(try slice(try runners(), from: "struct RunnerDetailContent: View {", to: "// MARK: presses"))
    }

    // MARK: the list (ios-list.png)

    /// ① A `Button` row hands its label the tint, and inside one `.primary` resolves to the tint too
    /// (the owner's phone: title in the tint, subtitle at half of it) — so the label says
    /// `Color.primary`, and the row still pushes through `AppModel.push`, never a link.
    func testARowsLabelIsTheLabelColourAndItPushesByHand() throws {
        for list in try lists() {
            XCTAssertTrue(list.code.contains("Button { model.push(.runnerDetail(runnerID: r.id)) } label: {"),
                          "\(list.name): the row carries its destination and pushes it by hand")
            XCTAssertTrue(list.code.contains(".foregroundStyle(Color.primary)"),
                          "\(list.name): the label is the label colour")
            XCTAssertFalse(list.code.contains(".foregroundStyle(.primary)"),
                           "\(list.name): `.primary` in a button's label is the tint")
        }
    }

    /// One push mechanism per stack (scripts/ci/nav-push-gate.sh): nothing a runner's list or pages
    /// draw is a link.
    func testNoRunnerPageDrawsANavigationLink() throws {
        for file in Self.pageFiles {
            XCTAssertFalse(code(try appSource(file)).contains("NavigationLink"),
                           "\(file) draws a NavigationLink — push a NavNode through AppModel.push")
        }
    }

    /// ②–⑤ Dot — the web card's, ringed — name, the slots' bar — or Offline — then "2 / 4 running · 1 of 3
    /// signed in" in grey (03-ios.png, without the count of engines signed out the web's card dropped) — or,
    /// when something needs a person, its first item in place of the summary (machines-list-quiet-attention, A).
    func testTheRowIsTheMocksRow() throws {
        let row = code(try slice(try runners(), from: "struct RunnerRow: View {", to: "struct RunnerDetailView: View {"))
        XCTAssertFalse(row.contains("signedOut"), "a machine's row counts no engine signed out")
        for piece in ["RunnerStatusDot(presence: RunnerPageFormat.presence(runner, now: now), ringed: true)",
                      "if let slots = RunnerPageFormat.slots(runner, now: now) {",
                      "RunnerSlotBar(slots: slots)",
                      "Text(RunnerPageCopy.offline(l10n))",
                      "Text(MachinesAndModels.machineLine(runner, now: now, l10n: l10n))",
                      "} else if let line = MachinesAndModels.attentionLine(runner, items: items, l10n: l10n) {",
                      "RunnerInk.attention(RunnerPageFormat.listTone(items) ?? .warn)",
                      "Text(line.attention).foregroundColor(ink)",
                      "RunnerChevron()"] {
            XCTAssertTrue(row.contains(piece), "the row lost \(piece)")
        }
        XCTAssertFalse(row.contains("exclamationmark.triangle"),
                       "what needs a person is coloured words on the second line, no triangle (machines-list-quiet-attention)")
        let bar = code(try slice(try appSource("Views/RunnerPageParts.swift"),
                                 from: "struct RunnerSlotBar: View {", to: "/// The disclosure a pushing row draws"))
        XCTAssertTrue(bar.contains(".frame(width: 44)"), "the web card's 44pt slot bar")
        XCTAssertTrue(bar.contains("tint: Color.accentColor)"), "blue even when every slot is taken: busy is not a fault")
    }

    /// ⑥ Add Runner is the list's last card, with its footer, and opens the sheet — which is where
    /// adding a machine lives now, not a runner's own page.
    func testAddRunnerIsTheListsLastCardAndOpensItsSheet() throws {
        let text = try runners()
        for list in try lists() {
            XCTAssertTrue(list.code.contains("RunnerAddSection { addingRunner = true }"),
                          "\(list.name) has Add Runner under its rows")
        }
        let card = code(try slice(text, from: "private struct RunnerAddSection: View {",
                                  to: "private struct RunnerListEditing: ViewModifier {"))
        XCTAssertTrue(card.contains("Button(RunnerPageCopy.add(l10n), action: add)"))
        XCTAssertTrue(card.contains("Text(RunnerPageCopy.addFooter(l10n))"))
        let editing = code(try slice(text, from: "private struct RunnerListEditing: ViewModifier {",
                                     to: "/// A drag in Edit"))
        XCTAssertTrue(editing.contains(".sheet(isPresented: $addingRunner) { AddRunnerSheet() }"))

        let everything = code(text) + code(try appSource("RunnersModel.swift"))
        XCTAssertFalse(everything.contains("Create enrollment token"), "the old enrollment button is gone")
        XCTAssertFalse(everything.contains("createEnrollmentToken"), "and so is what it called")
    }

    /// ⑨ The sheet: the web guide's command from this instance's origin, to copy or share; the web
    /// guide's wait on the list; and a machine with no browser approved by its code, after its name
    /// and hostname show.
    func testTheAddRunnerSheetInstallsWaitsAndApproves() throws {
        let sheet = code(try appSource("Views/AddRunnerSheet.swift"))
        for piece in ["RunnerPageFormat.installCommand(platform, origin: model.baseURL.map(RunnerPageFormat.origin)",
                      "ForEach(RunnerPageFormat.Platform.allCases)",
                      ".pickerStyle(.segmented)",
                      "PlatformPasteboard.copyString(command)",
                      "SwiftUI.ShareLink(item: command)",
                      "Text(RunnerPageCopy.waitingForNew(l10n))",
                      "arrived = RunnerPageFormat.newlyOnline(runners.runners, baseline: baseline)",
                      "await VisibilityGate.app.pause(5)",
                      "Text(MachineSetupCopy.registerNext(l10n))",
                      "Button(MachineSetupCopy.startASession(l10n)) { start(arrived) }",
                      "model.startSession(onMachine: runner.id)",
                      "RunnerSectionHeader(RunnerPageCopy.noBrowser(l10n))",
                      "TextField(RunnerPageCopy.deviceCodePlaceholder(l10n), text: $code)",
                      "RunnerPageFormat.deviceCode(typed)",
                      "let result = await runners.device(userCode)",
                      "LabeledContent(RunnerPageCopy.aboutHostname(l10n), value: host)",
                      "if device.nameConflict == true {",
                      "failure = await runners.approveDevice(userCode)"] {
            XCTAssertTrue(sheet.contains(piece), "the sheet lost \(piece)")
        }
        try assertInOrder(sheet, ["commandSection", "waitSection", "deviceSection"], "the sheet's order")
        let model = code(try appSource("RunnersModel.swift"))
        XCTAssertTrue(model.contains("api.deviceEnrollment(userCode: userCode)"))
        XCTAssertTrue(model.contains("self.api.approveDevice(userCode: userCode)"))
    }

    /// The web /enroll page's Deny and its words: a request still to decide offers Deny beside Approve,
    /// both wait while either press is in flight, and a request approved or denied — read so, or decided
    /// here — says what became of it in place of the presses. A refusal is said where failures show.
    func testTheAddRunnerSheetDeniesAndSaysWhatBecameOfTheRequest() throws {
        let sheet = code(try appSource("Views/AddRunnerSheet.swift"))
        let rows = try slice(sheet, from: "@ViewBuilder private func deviceRows(", to: "private var command: String {")
        try assertInOrder(rows, ["if approved {",
                                 "Label(RunnerPageCopy.deviceApproved(l10n), systemImage: \"checkmark.circle.fill\")",
                                 "Text(RunnerPageCopy.runnerDeviceApprovedDetail(name: name, l10n: l10n))",
                                 "} else if denied {",
                                 "Label(RunnerPageCopy.deviceDenied(l10n), systemImage: \"xmark.circle.fill\")",
                                 "runnerStyledText(RunnerPageCopy.deviceDeniedDetail(l10n), code: [\"orbit register\"])",
                                 "} else {",
                                 "Text(RunnerPageCopy.runnerDeviceNameTaken(name: name, l10n: l10n))",
                                 "RunnerPageFormat.deviceNameTakenDetail(device, now: Date(), l10n: l10n)",
                                 "decide(approve: true)",
                                 "RunnerPageCopy.reregister(l10n) : RunnerPageCopy.approve(l10n)",
                                 ".disabled(deciding)",
                                 "Button(RunnerPageCopy.deny(l10n)) { decide(approve: false) }",
                                 ".disabled(deciding)"],
                          "the request's rows")
        for old in ["is now registered", "Re-register machine", "re-issues its credential", "already registered on your account"] {
            XCTAssertFalse(sheet.contains(old), "the sheet still says the old page's \(old)")
        }
        let decide = try slice(sheet, from: "private func decide(approve: Bool) {", to: "private func start(_ runner: Runner) {")
        try assertInOrder(decide, ["deciding = true", "message = nil",
                                   "failure = await runners.approveDevice(userCode)",
                                   "failure = await runners.denyDevice(userCode)",
                                   "deciding = false", "guard lookedUp == userCode else { return }",
                                   "message = failure", "approved = true", "denied = true"],
                          "a press")
        let lookUp = try slice(sheet, from: "private func lookUp(_ userCode: String) {", to: "private func decide(")
        try assertInOrder(lookUp, ["denied = false", "approved = info.status == \"APPROVED\"",
                                   "denied = info.status == \"DENIED\""], "a lookup")
        XCTAssertTrue(code(try appSource("RunnersModel.swift")).contains("self.api.denyDevice(userCode: userCode)"))
    }

    /// The sheet a register link opens is the web /enroll page, not form rows: the mark over a title,
    /// and a request that is gone — a 404 on the lookup or on a press — says the link has expired and
    /// offers `orbit register` to copy, where it used to print the server's "not found or expired".
    func testARegisterLinkOpensTheEnrollPageAndAGoneRequestSaysTheLinkExpired() throws {
        let sheet = code(try appSource("Views/AddRunnerSheet.swift"))
        try assertInOrder(sheet, ["if enrollCode != nil {", "linkPage", "} else {", "Form {"], "a link's page in place of the form")
        let page = try slice(sheet, from: "private var linkPage: some View {", to: "private struct EnrollMark: View {")
        try assertInOrder(page, ["EnrollMark(state: linkMark)", "linkContent",
                                 "if gone { return .expired }",
                                 "if gone {", "linkTitle(RunnerPageCopy.enrollExpired(l10n))",
                                 "RunnerPageCopy.enrollExpiredDetail(l10n)", "RegisterCommandButton()",
                                 "linkTitle(RunnerPageCopy.deviceApproved(l10n))",
                                 "linkTitle(RunnerPageCopy.deviceDenied(l10n))",
                                 "pendingRequest(device, name: name)",
                                 "RunnerPageCopy.enrollReregisterTitle(l10n) : RunnerPageCopy.enrollTitle(l10n)",
                                 "RunnerPageCopy.enrollCodeHint(l10n)",
                                 "decide(approve: true)", "decide(approve: false)",
                                 "RunnerPageCopy.enrollNote(l10n)"],
                          "the link's page")
        XCTAssertTrue(sheet.contains("PlatformPasteboard.copyString(\"orbit register\")"))
        XCTAssertEqual(sheet.components(separatedBy: "if failure.gone, enrollCode != nil { gone = true } else { message = failure.reason }").count - 1,
                       2, "a lookup and a press both turn a gone request into the expired page")
        let model = code(try appSource("RunnersModel.swift"))
        XCTAssertTrue(model.contains("if case APIError.http(status: 404, _) = error { gone = true }"))
    }

    /// The list's own move and delete, a move saved as the web list's drag order is, and a delete
    /// that asks first. The list does not show an Edit button.
    func testListReordersAndRemovesAfterAsking() throws {
        let text = try runners()
        for list in try lists() {
            try assertInOrder(list.code, ["RunnerPageFormat.managedFirst(runners.runners",
                                          "row(pinned, isManaged: true, separates: shared != nil || !movable.isEmpty)",
                                          "row(shared, isManaged: true)", "if model.teamMachineNeedsKey { TeamMachineAddKeyRow() }",
                                          "ForEach(movable)", ".onMove { moveRunners(runners, movable: movable, from: $0, to: $1) }",
                                          ".onDelete { offsets in", "pendingRemoval = movable[index]"],
                              list.name)
            XCTAssertTrue(list.code.contains(".modifier(RunnerListEditing("), list.name)
        }
        let editing = try slice(text, from: "private struct RunnerListEditing: ViewModifier {", to: "/// A drag in Edit")
        XCTAssertFalse(code(text).contains("EditButton("), "Runners lists do not show an Edit button")
        let asked = code(editing)
        XCTAssertTrue(asked.contains(".orbitConfirmation({ _ in removalTitle },"))
        XCTAssertTrue(asked.contains("Text(RunnerPageCopy.removeFooter(l10n))"))
        XCTAssertTrue(asked.contains("await runners.delete(runner.id)"))
        let move = code(try slice(text, from: "@MainActor private func moveRunners(", to: "/// One machine in the list"))
        XCTAssertTrue(move.contains("var order = movable"))
        XCTAssertTrue(move.contains("order.move(fromOffsets: source, toOffset: destination)"))
        XCTAssertTrue(move.contains("await runners.reorder(ids)"))
        let model = code(try appSource("RunnersModel.swift"))
        try assertInOrder(model, ["func reorder(", ".filter { !RunnerPageFormat.leads($0) }",
                                  "runners = pinned + ordered + before.filter", "let ids = runners.map(\\.id)",
                                  "runners = try await api.reorderRunners(ids)"],
                          "Orbit Cloud stays first in the order sent, and the optimistic list keeps every row")
    }

    // MARK: a runner's page (ios-detail.png)

    /// The questions in the order they come: head → Needs Attention (only when there is something)
    /// → Resources → Capacity → Engines → Workspaces → Teams → About → Rotate Token… → Remove Runner.
    func testTheSectionsComeInTheMocksOrder() throws {
        let page = try detail()
        let wholeBody = try slice(page, from: "Form {", to: ".formStyle(.grouped)")
        // The Mac follows the web (Resources, Engines, Capacity); the iPhone keeps the mocks' order.
        let macBlock = try slice(wholeBody, from: "#if os(macOS)\n            if managedWaiting {", to: "#else\n")
        try assertInOrder(macBlock, ["resourcesSection(workspaces, now: now)", "enginesSection(offline: offline, now: now)",
                                     "capacitySection(now: now)"], "the Mac's sections")
        let body = wholeBody.replacingOccurrences(of: macBlock, with: "")
        try assertInOrder(body, ["head(now: now)", "sharedSection", "if !items.isEmpty, !teamShared || access.manages {", "attentionSection(items, now: now)",
                                 "resourcesSection(workspaces, now: now)", "capacitySection(now: now)", "enginesSection(offline: offline, now: now)",
                                 "workspacesSection(workspaces)", "teamsSection", "aboutSection(now: now)", "rotateSection",
                                 "removeSection"], "the page's sections")
        let sections = try slice(page, from: "private func head(now: Date) -> some View {", to: "private func statusLine(")
        try assertInOrder(sections, ["RunnerSectionHeader(RunnerPageCopy.needsAttention(l10n))",
                                     "RunnerResourcesHeader(note: section.note, dot: section.dot)",
                                     "RunnerSectionHeader(RunnerPageCopy.capacity(l10n))",
                                     "RunnerSectionHeader(RunnerPageCopy.engines(l10n),",
                                     "RunnerSectionHeader(RunnerPageCopy.workspaces(l10n),",
                                     "RunnerSectionHeader(RunnerPageCopy.about(l10n))",
                                     "Button(RunnerPageCopy.rotateToken(l10n))",
                                     "Text(RunnerPageCopy.remove(l10n))"], "each section's header")
        XCTAssertTrue(page.contains(".formStyle(.grouped)"), "one grouped form, iOS and macOS alike")
    }

    /// ① The head: the machine with its status dot, the name, `Online · 4 of 12 running`, and the
    /// hostname and version — the Codex pool page's head, with a machine for its mark.
    func testTheHeadSaysWhereTheMachineStands() throws {
        let head = try slice(try detail(), from: "private func head(now: Date) -> some View {",
                             to: "private func attentionSection(")
        for piece in ["RunnerMachineTile(presence: RunnerPageFormat.presence(runner, now: now), cloud: isCloudMachine)",
                      "Text(statusLine(now: now))", "RunnerPageFormat.hostLine(runner, managed: isCloudMachine, l10n: l10n)",
                      ".listRowBackground(Color.clear)"] {
            XCTAssertTrue(head.contains(piece), "the head lost \(piece)")
        }
        // The Mac's head follows the web: no tile, the presence in the status pill beside the name.
        let macHead = try slice(head, from: "#if os(macOS)\n            VStack(alignment: .leading, spacing: 6) {", to: "#else\n")
        XCTAssertFalse(macHead.contains("RunnerMachineTile"), "the Mac's head has no icon tile")
        for piece in ["RunnerStatusDot(presence: RunnerPageFormat.presence(runner, now: now), size: 8)",
                      "Text(statusLine(now: now))", "Text(host)"] {
            XCTAssertTrue(macHead.contains(piece), "the Mac's head lost \(piece)")
        }
    }

    /// Teams (docs/mocks/team-accounts, board 8): only for somebody in a team, each row the team and what the server says the
    /// machine does for it, and its card in the server's words, with Take back once the machine is added. The notice about other
    /// members' agents is the server's too.
    func testATeamsRowOpensTheCardThatAddsTheMachineAndTakesItBack() throws {
        let page = try detail()
        let shared = try slice(page, from: "private var sharedSection: some View {", to: "private var teamsSection: some View {")
        try assertInOrder(shared, ["if let notice = runner.sharedNotice {", "Text(notice)"], "the notice")
        XCTAssertTrue(page.contains("if let answer = runners.teams[runner.id], !answer.teams.isEmpty {"))
        XCTAssertTrue(page.contains("await runners.loadTeams(runner.id)"))
        let teams = code(try appSource("Views/RunnerTeamsSection.swift"))
        try assertInOrder(teams, ["ForEach(answer.teams)", "RunnerSectionHeader(RunnerPageCopy.RUNNER_TEAMS)", "Text(team.name)", "Text(team.line)",
                                  "RunnerPageCopy.runnerTeamAddTitle(team: team.name)", "Text(card.files)", "if !opened {", "Text(card.own)",
                                  "Toggle(isOn: $opened)", "Text(card.open)", "Text(card.openHint)", "Text(card.takeBack)", "Text(failure)"],
                          "a team's row and card")
        for actions in teams.components(separatedBy: "private var actions: some View {").dropFirst() {
            try assertInOrder(actions, ["press("], "the card's presses")
            XCTAssertTrue(actions.contains("RunnerPageCopy.RUNNER_TEAM_TAKE_BACK"))
            XCTAssertTrue(actions.contains("press(opened)") && actions.contains("press(nil)"))
        }
        let model = code(try appSource("RunnersModel.swift"))
        try assertInOrder(model, ["func setTeam(", "self.api.putRunnerTeam(id, team: team, opened: opened)",
                                  "self.api.takeRunnerBack(id, team: team)", "await self.loadTeams(id)"], "the card's write")
    }

    /// ② Needs Attention is `RunnerAttention`'s list, and each item's action is on it.
    func testNeedsAttentionIsTheRulesAndEachItemCarriesItsAction() throws {
        let page = try detail()
        XCTAssertTrue(page.contains("RunnerAttention.runnerAttention(runner: runner, workspaces: workspaces,"))
        let actions = try slice(page, from: "private func attentionButton(", to: "private func engineRow(")
        for action in ["case .signIn:", "case .repair:", "case .setReserve:", "case .copyCommand:", "case .updateEngines:"] {
            XCTAssertTrue(actions.contains(action), "no press for \(action)")
        }
        XCTAssertTrue(actions.contains("Button(RunnerPageCopy.setAReserve(l10n)) { choosingReserve = true }"),
                      "Set a Reserve… opens Keep Free's choices")
        XCTAssertTrue(actions.contains("Label(RunnerPageCopy.copyCommand(l10n), systemImage: \"doc.on.doc\")"))
        XCTAssertTrue(page.contains("RunnerPageFormat.attentionDetail(item, now: now, l10n: l10n)"),
                      "a quota's reset is said in the reader's time zone")
    }

    /// ③ Capacity: Max Concurrent is a meter as Disk is — `3 of 16 running` over a bar — changed from
    /// Edit in a content-fitted hero-stepper sheet that saves automatically; Keep Free saves as it is picked.
    func testCapacitySavesAsItChanges() throws {
        let page = try detail()
        let capacity = try slice(page, from: "private func capacitySection(", to: "private func enginesSection(")
        for piece in ["MaxConcurrentSheet(",
                      "capacityValueLabel(active: slots.active, max: slots.max, queued: slots.queued)",
                      "Button(RunnerPageCopy.edit(l10n)) {",
                      "Picker(RunnerPageCopy.keepFree(l10n), selection: $keepFree)",
                      "RunnerPageFormat.keepFreeChoices(runner.minFreeDiskMb, l10n: l10n)", ".pickerStyle(.menu)",
                      "Text(RunnerPageCopy.capacityFooter(l10n))",
                      "let slots = RunnerPageFormat.slots(runner, now: now)",
                      "let landingJobs = RunnerPageFormat.landingJobs(runner, now: now)",
                      "RunnerGauge(fraction: slots.fraction,",
                      "queuedFraction: slots.queuedFraction,",
                      "if let holdNote = slots.holdNote(l10n) {",
                      "Text(RunnerPageCopy.landingJobs(l10n))"] {
            XCTAssertTrue(capacity.contains(piece), "Capacity lost \(piece)")
        }
        XCTAssertTrue(page.contains(".sheet(isPresented: $editingMax) { maxConcurrentSheet }"),
                      "Edit presents MaxConcurrentSheet from the outer Form")
        XCTAssertFalse(capacity.contains("RUNNER_DISK"), "Disk left Capacity for Resources")
        let text = code(try runners())
        let sheetStart = try XCTUnwrap(text.range(of: "private struct MaxConcurrentSheet: View {"),
                                       "missing MaxConcurrentSheet")
        let sheet = String(text[sheetStart.lowerBound...])
        for piece in [".font(.orbitHeroFigure)",
                      "RunnerPageFormat.maxConcurrentCaption(count: draft, active: activeRunning, l10n: l10n)",
                      "RunnerPageCopy.runnerQueuedCount(queued: queued, l10n: l10n)",
                      "RunnerPageFormat.maxConcurrentNote(limit: draft, active: activeRunning, l10n: l10n)",
                      ".presentationDetents([fitted, .large], selection: $detent)",
                      ".onDisappear(perform: flushSave)"] {
            XCTAssertTrue(sheet.contains(piece), "MaxConcurrentSheet lost \(piece)")
        }
        XCTAssertFalse(sheet.contains(".presentationDetents([.medium])"),
                       "MaxConcurrentSheet must fit its content instead of pinning a half-screen .medium detent")
        XCTAssertTrue(text.contains("saveMaxConcurrent(value)"), "the sheet auto-saves the limit")
        XCTAssertTrue(text.contains("await runners.setMaxConcurrent(id, value)"))
        XCTAssertTrue(text.contains("await runners.setKeepFree(id, value)"))
        XCTAssertTrue(code(try appSource("RunnersModel.swift")).contains("UpdateRunnerRequest(minFreeDiskMb: floor)"))
    }

    /// Resources (docs/mocks/runner-resource-monitor): MachineResources' tiles, the workspaces' disk for
    /// a runner that reads none, a line per tile, read again every heartbeat only while online.
    func testResourcesIsTheMachinesReadingPolledWhileOnline() throws {
        let page = try detail()
        let resources = try slice(page, from: "private func resourcesSection(", to: "private func capacitySection(")
        for piece in ["MachineResources.section(runner: runner, answer: answer,",
                      "workspaceDisk: RunnerAttention.runnerDisk(workspaces, forRunner: runner.id), now: now, l10n: l10n)",
                      "MachineResources.line(answer?.samples ?? [], kind: tile.kind, endMs: section.endMs)",
                      "if hSize == .compact {", "HStack(alignment: .top, spacing: 16) {"] {
            XCTAssertTrue(resources.contains(piece), "Resources lost \(piece)")
        }
        for piece in ["guard MachineResources.reports(runner) else { return }",
                      "await runners.loadResources(runner.id)", "guard !offline else { return }",
                      "await ViewPoll.run(model, every: MachineResources.pollSeconds,"] {
            XCTAssertTrue(page.contains(piece), "Resources' poll lost \(piece)")
        }
        XCTAssertTrue(code(try appSource("RunnersModel.swift")).contains("try? await api.runnerResources(id)"))
    }

    /// ④ Each engine the machine has installed opens its page; Update Engines Now and Refresh Model
    /// Lists act on all of them.
    func testTheEnginePageIsOnePushFromEachEngineRow() throws {
        let page = try detail()
        XCTAssertTrue(page.contains("Button { model.push(.runnerEngine(runnerID: runner.id, engine: health.engine)) } label: {"))
        XCTAssertTrue(page.contains("model.push(.runnerEngine(runnerID: runner.id, engine: action.engine ?? \"\"))"),
                      "a signed-out engine's Sign In goes to its page, where signing in lives")
        XCTAssertTrue(page.contains("Button(RunnerPageCopy.updateEnginesNow(l10n)) { updateEngines() }"))
        XCTAssertTrue(page.contains("Button(RunnerPageCopy.refreshModelLists(l10n)) { refreshModels() }"))
        let model = code(try appSource("RunnersModel.swift"))
        XCTAssertTrue(model.contains("_ = try await self.api.startEngineUpdate(id)"))
        XCTAssertTrue(model.contains("_ = try await self.api.refreshRunnerModels(id)"))

        let row = code(try slice(try appSource("Views/RunnerPageParts.swift"),
                                 from: "struct RunnerEngineRow: View {", to: "struct RunnerWorkspaceRow: View {"))
        for piece in ["ProviderMark(provider: health.engine, size: 28", "RunnerPageFormat.engineStatus(health, runner: runner, l10n: l10n)",
                      "RunnerPageFormat.updateFailedLine(health, now: now, dismissed: dismissed, l10n: l10n)",
                      "RunnerPageFormat.needsSignIn(health)",
                      "RunnerPageFormat.engineWindows(runner, engine: health.engine)",
                      "RunnerPageFormat.engineNextAccount(runner, engine: health.engine, l10n: l10n)",
                      "Text(RunnerPageCopy.runnerEngineNext(account: next, l10n: l10n))",
                      "RunnerWindowRow(row: row, resets: RunnerPageFormat.resetsLine(row, now: now, l10n: l10n))"] {
            XCTAssertTrue(row.contains(piece), "the engine row lost \(piece)")
        }
    }

    /// The engine and name pages are frames of whichever stack the record rides — Settings' on iOS,
    /// the Runners section's in the compact shell — and fill the three-column pane in its place.
    func testTheRecordsOwnPagesAreFramesOnEveryStack() throws {
        let sheet = code(try appSource("Views/SettingsSheet.swift"))
        let compact = code(try slice(try appSource("Views/CompactShell.swift"), from: "case .runners:", to: "// SKILLS"))
        for (name, stack) in [("Settings", sheet), ("the compact Runners stack", compact)] {
            XCTAssertTrue(stack.contains("case .runnerEngine(let runnerID, let engine): RunnerEnginePage(runnerID: runnerID, engine: engine)"),
                          "\(name) renders the engine page")
            XCTAssertTrue(stack.contains("case .runnerName(let runnerID):   RunnerNamePage(runnerID: runnerID)"),
                          "\(name) renders the name page")
        }
        let pane = code(try slice(try runners(), from: "struct RunnerDetailView: View {", to: "struct RunnerDetailContent: View {"))
        XCTAssertTrue(pane.contains("switch runnerID == nil ? model.nav.path.last : nil {"),
                      "the three-column pane reads the page on top of the section's stack")
        XCTAssertTrue(pane.contains("case .runnerEngine(let id, let engine)?:"))
        XCTAssertTrue(pane.contains("case .runnerName(let id)?:"))
        XCTAssertTrue(pane.contains("Button { model.nav.pop() } label: {"), "with its own way back to the record")

        // Selecting a runner — a three-column row, a deep link — takes the old record's own pages off
        // before the record is replaced, so what lands is the new record alone.
        let select = code(try slice(try appSource("AppModel.swift"), from: "var selectedRunnerID: String? {",
                                    to: "/// The project whose page fills the Projects pane"))
        try assertInOrder(select, ["nav.popRunnerPages()", "nav.replaceTop(with: .runnerDetail(runnerID: id))"],
                          "a new selection starts from the record")
    }

    /// The engine page: each account's own sign-in state and quota, signing in with `RunnerSignInView`
    /// for that account, Add Account under a name, an added account swiped off after asking — and
    /// nothing sent to a machine that is offline.
    func testTheEnginePageSignsInEachAccount() throws {
        let page = code(try appSource("Views/RunnerEnginePage.swift"))
        for piece in ["RunnerPageFormat.accountLines(health, usage:",
                      "RunnerPageFormat.accountWindows(runner, engine: engine, account: line.id, now: now)",
                      "RunnerSignInView(runnerID: runner.id, engine: login, account: line.signInAccount, autoStart: true,",
                      "onClose: { closeSignIn() }, onSignedIn: { landed(line.id) })",
                      "Button(l10n.t(OrbitL10n.Settings.accountCopyAddAccount))",
                      // The press starts the sign-in under a name the page picks; the name typed over it
                      // is saved as Rename… saves one, once the runner reports the account — and once
                      // that account is signed in and named, the card folds back into Add Account.
                      "newAccountPicked = RunnerPageFormat.defaultAccountName(accounts, l10n: l10n)",
                      "RunnerSignInView(runnerID: runner.id, engine: login, accountName: newAccountName, autoStart: true,",
                      ".focused($newAccountFocused)",
                      ".onSubmit { newAccountFocused = false }",
                      "if !focused { saveNewAccountName(health) }",
                      ".onDisappear { saveNewAccountName(health) }",
                      "await runners.renameAccount(id, engine: login, account: account.id, name: name)",
                      ".onChange(of: newAccountDone(health)) { _, done in",
                      "if done { closeSignIn() }",
                      "guard let added = newAccount(health), added.auth == \"yes\" else { return false }",
                      "return !newAccountFocused && newAccountWaiting == nil && !newAccountRenaming",
                      ".swipeActions(edge: .trailing, allowsFullSwipe: false) {",
                      "if RunnerPageFormat.offersRemove(line, health: health, runner: runner) {",
                      "Button(role: .destructive) { pendingRemoval = line } label: {",
                      ".orbitConfirmation({ _ in removalTitle },",
                      "await runners.removeAccount(id, engine: login, account: line.id)",
                      ".disabled(offline || !access.signsIn || removal?.pending == true)",
                      "Text(RunnerPageCopy.enginesOfflineFooter(l10n))",
                      "RunnerAttention.updateNoteOf(health.update, nowMs: RunnerPageFormat.nowMs(now),"] {
            XCTAssertTrue(page.contains(piece), "the engine page lost \(piece)")
        }
        // Any account — Default too — is renamed from its long-press menu, never from the swipe, and
        // with the session rename's rules; the row says what a renamed Default still is.
        for piece in [".contextMenu {",
                      "renameDraft = line.name",
                      "Label(l10n.t(OrbitL10n.Settings.accountCopyRename), systemImage: \"pencil\")",
                      ".alert(l10n.t(OrbitL10n.Projects.runnerAccountRenameTitle), isPresented: renameAsked, presenting: renaming) { line in",
                      "TextField(line.isDefault ? l10n.t(OrbitL10n.Projects.runnerAccountDefault) : l10n.t(OrbitL10n.Auth.setupName), text: $renameDraft)",
                      "guard !name.isEmpty, name != line.name else { return }",
                      "await runners.renameAccount(id, engine: login, account: line.id, name: name)",
                      "if let subtitle = line.subtitle {"] {
            XCTAssertTrue(page.contains(piece), "the engine page lost \(piece)")
        }
        try assertInOrder(page, [".contextMenu {", ".swipeActions(edge: .trailing, allowsFullSwipe: false) {"],
                          "Rename is the menu's, not the swipe's")
        let swipe = try slice(page, from: "private func trailingActions(", to: "private func accountMenu(")
        XCTAssertFalse(swipe.contains("Rename"), "a swipe performs; it does not open an editor")
        let runnersModel = code(try appSource("RunnersModel.swift"))
        XCTAssertTrue(runnersModel.contains("api.renameRunnerAccount(id, engine: engine, account: account, name: name)"))

        let signIn = code(try appSource("Views/RunnerSignInView.swift"))
        XCTAssertTrue(signIn.contains("var account: String? = nil"), "the sign-in card takes an account")
        XCTAssertTrue(signIn.contains("var accountName: String? = nil"), "or a new account's name")
        XCTAssertTrue(signIn.contains("Task { await model.begin(accountName: accountName) }"))
        XCTAssertTrue(signIn.contains("var autoStart = false"), "or starts as it appears")
        try assertInOrder(code(signIn), ["let fresh = model == nil", "if autoStart, fresh, engine != .kimi {",
                                         "if accountName == nil { await m.refresh() }",
                                         "if m.status?.inFlight != true { await m.begin(accountName: accountName) }",
                                         "} else {", "await m.refresh()"],
                          "a card its press raised starts its sign-in on its first appearance only — and one for an "
                              + "account the runner has follows a sign-in already under way for it instead")
        let model = code(try appSource("RunnerSignInModel.swift"))
        // …and, for Kimi, the site the card's press picked (KimiSite).
        XCTAssertTrue(model.contains("api.startRunnerLogin(runnerID, engine: engine, account: account, accountName: name, region: site?.rawValue)"))
        XCTAssertTrue(model.contains("if adding { return startedHere }"),
                      "a card adding an account owns only the sign-in it started")
    }

    /// Default removed from Orbit (web `AccountRow` / `RemovedDefault`): its swipe and its long-press menu
    /// offer Remove by `RunnerPageFormat.offersRemove` — Default's while another account is there — and
    /// press it offline by `canRemove`; the question is `removalQuestion`'s; and the accounts end with
    /// Default's line and Use again, which posts the restore route, offline too, and stays busy until the
    /// list read after it.
    func testDefaultIsRemovedFromOrbitAndUsedAgain() throws {
        let page = code(try appSource("Views/RunnerEnginePage.swift"))
        let swipe = try slice(page, from: "private func trailingActions(", to: "private func accountMenu(")
        try assertInOrder(swipe, ["if RunnerPageFormat.offersRemove(line, health: health, runner: runner) {",
                                  "RowSwipeAction(title: l10n.t(OrbitL10n.Settings.poolRemove), systemImage: \"trash\", tint: .red, role: .destructive,",
                                  "isEnabled: RunnerPageFormat.canRemove(line, offline: offline),",
                                  "perform: { pendingRemoval = line }"],
                          "the swipe offers Remove as RunnerPageFormat decides it")
        XCTAssertFalse(swipe.contains("isDefault"), "the swipe leaves who may be removed to RunnerPageFormat")
        let menu = try slice(page, from: "private func accountMenu(", to: "private func addAccountRow(")
        try assertInOrder(menu, ["if RunnerPageFormat.offersRemove(line, health: health, runner: runner) {",
                                 "Label(l10n.t(OrbitL10n.Settings.accountCopyRemove), systemImage: \"trash\")",
                                 ".disabled(!RunnerPageFormat.canRemove(line, offline: offline))"],
                          "the menu offers the same Remove")
        XCTAssertFalse(menu.contains("isDefault"), "the menu leaves who may be removed to RunnerPageFormat")
        let words = try slice(page, from: "private var removalTitle: String {", to: "private func closeSignIn()")
        XCTAssertTrue(words.contains("return removalQuestion(line).title"))
        XCTAssertTrue(words.contains("removalQuestion(line).message"))
        XCTAssertTrue(words.contains("RunnerPageFormat.removalQuestion(line, health: health, runner: runner, inTeam: access.inTeam, l10n: l10n)"))

        let section = try slice(page, from: "@ViewBuilder private func accountsSection(", to: "} header: {")
        try assertInOrder(section, ["RunnerPageFormat.accountLines(health, usage:", "ForEach(lines) { line in",
                                    "if !access.inTeam, let removed = RunnerPageFormat.removedDefaultLine(health, l10n: l10n),",
                                    "removedDefaultRow(removed, name: name, login: login)",
                                    "if RunnerPageFormat.canAddAccount(runner, engine: engine) {"],
                          "the accounts that remain, then Default's line, then Add Account")
        let row = try slice(page, from: "private func removedDefaultRow(", to: "private func cursorUsageUnavailable(")
        try assertInOrder(row, ["Text(line)",
                                "Button(RunnerAccountCopy.defaultUseAgain(l10n)) { restoreDefault(login, name: name) }",
                                ".disabled(restoring)"],
                          "Default's line, then Use again")
        XCTAssertFalse(row.contains("offline"), "Use again is Orbit's own record: offline too")
        let press = try slice(page, from: "private func restoreDefault(", to: "private func updateEngines()")
        try assertInOrder(press, ["restoring = true", "await runners.restoreDefault(id, engine: login)",
                                  "show(RunnerAccountCopy.runnerDefaultUseAgainFailed(name: name, l10n: l10n) + \"\\n\" + failure)",
                                  "restoring = false"],
                          "Use again stays busy until the list is read again, and says when it could not")

        let model = code(try appSource("RunnersModel.swift"))
        XCTAssertTrue(model.contains("await press { try await self.api.restoreRunnerDefault(id, engine: engine) }"),
                      "Use again reads the runners again after the write")
    }

    /// Set as default on an added Claude Code account (web RunnerEngines / Android SetDefaultPageTest):
    /// the long-press menu offers it with what it does under its name, or why it can't be chosen; the
    /// confirmation is the web's and Make default POSTs …/set-default; while the swap waits the account
    /// says how many sessions' turns it waits on; a failed swap shows the machine's reason and that both
    /// logins are as they were.
    func testSetAsDefaultIsOnTheMenuWithItsQuestionWaitingLineAndResult() throws {
        let page = code(try appSource("Views/RunnerEnginePage.swift"))
        let menu = try slice(page, from: "private func accountMenu(", to: "private func addAccountRow(")
        try assertInOrder(menu, ["if RunnerPageFormat.offersSetDefault(line, engine: engine, inTeam: access.inTeam) {",
                                 "RunnerPageFormat.setDefaultBlocked(runner, offline: offline, pressing: swapPressing, l10n: l10n)",
                                 "pendingSetDefault = line",
                                 "RunnerEngineSetDefaultViews.MenuItemLabel(blocked: blocked)",
                                 ".disabled(blocked != nil)"],
                          "Set as default is the menu's, with its hint or why it can't be chosen")
        try assertInOrder(page, [".orbitConfirmation({ _ in setDefaultTitle },",
                                 "Button(RunnerAccountCopy.setDefaultConfirm(l10n)) { setDefault(line) }",
                                 "Text(setDefaultNote(line))"],
                          "Make default asks first")
        let row = try slice(page, from: "private func accountRow(", to: "private func withActions<")
        try assertInOrder(row, ["PoolChip(text: RunnerEngineSetDefaultViews.defaultChip(l10n))",
                                "RunnerEngineSetDefaultViews.SwapStatus(runner: runner, line: line)"],
                          "DEFAULT chip and the waiting/failed chrome sit under the account")
        let chrome = code(try appSource("Views/RunnerEngineSetDefaultViews.swift"))
        for piece in ["struct MenuItemLabel: View", "struct Confirm: View", "struct SwapStatus: View",
                      "struct AccountRow: View", "struct MenuPanel: View",
                      "RunnerAccountCopy.setDefault(l10n)",
                      "RunnerAccountCopy.setDefaultHint(l10n)",
                      "RunnerPageFormat.settingDefaultLine",
                      "RunnerAccountCopy.runnerAccountSetDefaultFailed",
                      "RunnerAccountCopy.setDefaultUnchanged(l10n)"] {
            XCTAssertTrue(chrome.contains(piece), "Set as default chrome lost \(piece)")
        }
        let press = try slice(page, from: "private func setDefault(", to: "private func restoreDefault(")
        try assertInOrder(press, ["swapPressing = true",
                                  "await runners.setDefaultAccount(id, engine: login, account: line.id)",
                                  "RunnerAccountCopy.runnerAccountSetDefaultFailed(name: line.name, l10n: l10n)",
                                  "swapPressing = false"],
                          "a refusal is said over the web's failed title; the menu stays busy until it lands")
        let model = code(try appSource("RunnersModel.swift"))
        XCTAssertTrue(model.contains("api.setDefaultRunnerAccount(id, engine: engine, account: account)"),
                      "Make default POSTs …/set-default and reads the runners again")
    }

    /// On a phone an account's row says only where it stands, and its presses are on its left swipe
    /// and its long-press menu (docs/mocks/account-pause-swipe-ios.html): Pause — Resume while it is
    /// paused — inside Remove on the swipe, drawn as the session list's circles on iOS 26; Rename…,
    /// Sign In Again, the pause and Remove… in the menu. A Mac keeps the presses on the row.
    func testAnAccountsPressesAreOnItsSwipeAndMenu() throws {
        let page = code(try appSource("Views/RunnerEnginePage.swift"))
        let swipe = try slice(page, from: "private func trailingActions(", to: "private func accountMenu(")
        try assertInOrder(swipe, ["RowSwipeAction(title: l10n.t(OrbitL10n.Settings.poolRemove), systemImage: \"trash\", tint: .red, role: .destructive,",
                                  "RowSwipeAction(title: l10n.t(OrbitL10n.Projects.scheduleActionsResume), systemImage: \"play\", tint: .green,",
                                  "RowSwipeAction(title: l10n.t(OrbitL10n.Projects.scheduleActionsPause), systemImage: \"pause\", tint: .orange,"],
                          "Remove outermost on the swipe, then Pause or Resume")
        XCTAssertTrue(swipe.contains("perform: { pausing = line }"), "Pause opens the Pause Account sheet")
        XCTAssertTrue(swipe.contains("perform: { resume(line) }"), "Resume resumes at once")
        XCTAssertFalse(swipe.contains("Sign In Again"), "a swipe performs; signing in again opens a card")
        XCTAssertTrue(page.contains("AccountPauseSheet(name: line.name, scope: pauseScope,"))
        let sheet = try slice(code(try appSource("Views/AccountPauseControls.swift")),
                              from: "struct AccountPauseSheet: View", to: "private func pause()")
        try assertInOrder(sheet, [".toolbar {", "ToolbarItem(placement: .confirmationAction)", "action: pause"],
                          "the sheet's Pause is in its bar, always in reach")

        let actions = try slice(page, from: "private func withActions<", to: "private func systemSwipeActions<")
        XCTAssertTrue(actions.contains("if #available(iOS 26.0, *), horizontalSizeClass == .compact, !trailing.isEmpty {"))
        XCTAssertTrue(actions.contains(".circleSwipeActions(id: id, leading: [], trailing: trailing, leadingFullSwipe: false)"))
        XCTAssertTrue(page.contains("trailing: signingIn == line.id ? []"), "a row whose sign-in card is open has no swipe")

        let menu = try slice(page, from: "private func accountMenu(", to: "private func addAccountRow(")
        try assertInOrder(menu, ["Label(l10n.t(OrbitL10n.Settings.accountCopyRename), systemImage: \"pencil\")",
                                 "Label(line.auth == \"yes\" ? l10n.t(OrbitL10n.Settings.accountCopySignInAgain) : l10n.t(OrbitL10n.Settings.runnerSignIn), systemImage: \"arrow.clockwise\")",
                                 "Label(l10n.t(OrbitL10n.Settings.accountCopyResumeNow), systemImage: \"play.fill\")",
                                 "Label(l10n.t(OrbitL10n.Settings.accountCopyChangeDuration), systemImage: \"clock\")",
                                 "Label(l10n.t(OrbitL10n.Settings.accountCopyPause), systemImage: \"pause.fill\")",
                                 "RunnerPageFormat.offersSetDefault(line, engine: engine, inTeam: access.inTeam)",
                                 "RunnerEngineSetDefaultViews.MenuItemLabel(blocked: blocked)",
                                 "Label(l10n.t(OrbitL10n.Settings.accountCopyRemove), systemImage: \"trash\")"],
                          "the menu holds everything the row and its swipe offer, and Set as default")
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual([OrbitL10n.Settings.accountCopyRename, OrbitL10n.Settings.accountCopyPause, OrbitL10n.Settings.accountCopyRemove].map { en.t($0) },
                       ["Rename…", "Pause…", "Remove…"])
        XCTAssertEqual(zh.t(OrbitL10n.Settings.accountCopyRename), "重命名…")
        XCTAssertEqual(zh.t(OrbitL10n.Settings.accountCopyResumeNow), "立即恢复")

        let row = try slice(page, from: "private func accountRow(", to: "private func withActions<")
        XCTAssertTrue(row.contains("AccountPauseLine(pausedUntil: line.pausedUntil)"), "Paused stays, as a line")
        XCTAssertTrue(row.contains("RunnerPageFormat.loginExpiresLine(line, now: now, l10n: l10n)"))
        XCTAssertTrue(row.contains("Button(RunnerPageCopy.engineRenew(l10n)) { signingIn = line.id }"))
        XCTAssertTrue(row.contains("RunnerPageFormat.signedOutNote(line, alone: alone, engine: engine, l10n: l10n)"))
        XCTAssertTrue(row.contains("&& (line.auth == \"no\" || (Self.pressesOnRow && line.auth == \"yes\")) {"),
                      "a phone's row offers Sign In only where the account is out; an unanswered check gets none")
        XCTAssertTrue(row.contains("} else if Self.pressesOnRow && canPause"), "a Mac keeps the pause on the row")
    }

    /// The sign-in card has one way out at a time — Cancel while a sign-in runs, Close otherwise — so the
    /// page draws none of its own; a pasted code goes at once; a device code comes first, under the one
    /// press that copies it and opens its page; and a card whose sign-in landed folds back once the
    /// runner reports the account signed in (docs/mocks/account-sign-in-ios.html ④–⑧).
    func testTheSignInCardOffersOneWayOutAndPastesInOneTap() throws {
        let signIn = code(try appSource("Views/RunnerSignInView.swift"))
        XCTAssertTrue(signIn.contains("var onClose: (() -> Void)? = nil"))
        let cancel = try slice(signIn, from: "private func cancelButton(", to: "private var closeButton")
        try assertInOrder(cancel, ["await model.cancel()", "if model.errorText == nil { onClose?() }"],
                          "Cancel cancels the sign-in, then puts the card away")
        let paste = try slice(signIn, from: "private struct PasteBackForm: View {", to: "struct AuthErrorCardView: View {")
        XCTAssertTrue(paste.contains("PasteButton(payloadType: String.self) { pasted in"))
        try assertInOrder(paste, ["model.code = code", "await model.submitCode()"], "a pasted code is sent at once")
        XCTAssertTrue(paste.contains("if phase == .active, opened { returned = true }"),
                      "back from the page it opened, Paste is the prominent press")
        let device = try slice(signIn, from: "private func deviceFlow(", to: "private func idle(")
        try assertInOrder(device, ["Text((model.adding ? site?.enterCodeAdding(l10n) : site?.enterCode(l10n)) ?? l10n.t(OrbitL10n.Settings.accountCopyEnterCode))",
                                   "Text(code)",
                                   "PlatformPasteboard.copyString(code)", "openURL(url)",
                                   "Label(site?.copyCodeAndOpen(l10n) ?? l10n.t(OrbitL10n.Settings.accountCopyCopyCodeAndOpen), systemImage: \"doc.on.doc\")"],
                          "the code first, then the press that copies it and opens its page")
        try assertInOrder(device, ["Text(code)", "PlatformPasteboard.copyString(code)", "copiedCode = true",
                                   "Label(copiedCode ? l10n.t(OrbitL10n.Settings.accountCopyCopied) : l10n.t(OrbitL10n.Settings.runnerCopy), systemImage: copiedCode ? \"checkmark\" : \"doc.on.doc\")",
                                   "openURL(url)"],
                          "the code has its own Copy beside it, before the press that opens its page")

        let page = code(try appSource("Views/RunnerEnginePage.swift"))
        XCTAssertFalse(page.contains("Button(\"Close\") { closeSignIn() }"), "the card's own Cancel or Close is the way out")
        XCTAssertFalse(page.contains(") { closeSignIn() }"), "no press of the page's own closes the card")
        try assertInOrder(page, ["private func foldsBack(",
                                 "signingIn == line.id && landedHere == line.id && line.auth == \"yes\"",
                                 "&& RunnerPageFormat.loginExpiresLine(line, now: now, l10n: l10n) == nil"],
                          "a card folds back once the row it folds into says the account is signed in")
    }

    /// An account's row wears NEXT beside its name where Automatic starts the next session — the account
    /// pools' chip, on every engine's page — and its line under the name gives up its middle, never the
    /// site that leads a Kimi account's or the id that ends its directory (docs/mocks/kimi-accounts/02-ios).
    /// The section is Sign-In where the runner keeps one login of the engine.
    func testAnAccountsRowWearsNextAndKeepsBothEndsOfItsLine() throws {
        let page = code(try appSource("Views/RunnerEnginePage.swift"))
        let row = try slice(page, from: "private func accountRow(", to: "private func withActions<")
        try assertInOrder(row, ["Text(line.name)",
                                "if RunnerPageFormat.marksNext(runner, engine: engine, account: line.id, now: now) {",
                                "PoolChip(text: SharedPoolPage.nextChip(l10n))",
                                "if let subtitle = line.subtitle {", ".lineLimit(1)", ".truncationMode(.middle)"],
                          "NEXT beside the name, then the line under it")
        XCTAssertTrue(page.contains("RunnerSectionHeader(RunnerPageFormat.accountsTitle(runner, engine: engine, l10n: l10n))"))
        // The pools' chip is the page's to wear too — on the Mac as well, so not in the pool pages'
        // iOS-only file.
        let chip = code(try appSource("Views/PoolChip.swift"))
        XCTAssertTrue(chip.contains("struct PoolChip: View {"))
        XCTAssertFalse(chip.contains("#if os(iOS)"), "PoolChip is iOS-only")
        XCTAssertFalse(code(try appSource("Views/ProviderPoolViews.swift")).contains("struct PoolChip"))
    }

    /// Kimi's Add Account names the account first and the site second: neither site can be pressed
    /// without a name, the press signs in under it — as does starting over on the other site — and
    /// Current marks only the site of the account being signed in again (02-ios ② ⑫).
    func testKimisAddAccountNamesTheAccountThenItsSite() throws {
        let signIn = code(try appSource("Views/RunnerSignInView.swift"))
        let sites = try slice(signIn, from: "private func kimiSites(", to: "private func signInButton(")
        try assertInOrder(sites, ["Task { await model.begin(accountName: accountName, site: KimiSite.named(site, on: model.runner)) }",
                                  "if model.currentSite == site {",
                                  ".disabled(model.busy || !model.runnerRead || !nameReady)"],
                          "a site press signs the named account in on that site")
        let device = try slice(signIn, from: "private func deviceFlow(", to: "private func idle(")
        XCTAssertTrue(device.contains(
            "Task { await model.begin(accountName: accountName, site: KimiSite.named(site.other, on: model.runner)) }"),
            "the other site starts over under the same name")
        let model = code(try appSource("RunnerSignInModel.swift"))
        XCTAssertTrue(model.contains("var currentSite: KimiSite? { KimiSite.current(on: runner, account: account, adding: adding) }"))
    }

    /// ⑤ A workspace row says how many of its sessions run, and opens them — after the Settings sheet
    /// comes down, the way its drawer row opens it.
    func testAWorkspaceRowOpensItsSessionsAfterSettingsComesDown() throws {
        let page = try detail()
        let section = try slice(page, from: "private func workspacesSection(", to: "private func aboutSection(")
        XCTAssertTrue(section.contains("RunnerPageFormat.runningCount(workspace,"))
        // With none, the way in is a session, and nothing sends anyone to the web (board rule 12).
        try assertInOrder(section, ["if workspaces.isEmpty {",
                                    "MachineSetupCopy.machineEmptyHere(machine: RunnerPageFormat.displayName(runner, l10n: l10n), l10n: l10n)",
                                    "Button(MachineSetupCopy.startASession(l10n)) { startSession() }",
                                    "if !workspaces.isEmpty, model.accounts.manages {", "Text(MachineSetupCopy.runnerWorkspacesTap(l10n))"],
                          "the Workspaces section's empty state and footer")
        XCTAssertFalse(section.contains("RUNNER_WORKSPACES_FOOTER"), "the page no longer says on the web")
        let open = try slice(code(try runners()), from: "private func openWorkspace(_ id: String) {", to: "private func copy(")
        try assertInOrder(open, ["model.settingsPresented = false", "model.openAgent(id)"],
                          "the sheet comes down before the workspace opens")
        try assertInOrder(open, ["private func startSession() {", "model.settingsPresented = false",
                                 "model.startSession(onMachine: runner.id)"],
                          "the sheet comes down before the machine's new session page opens")
        XCTAssertTrue(code(try appSource("RunnersModel.swift")).contains("try? await api.sessionCounts()"))
    }

    /// ⑥ About: Name is a page of its own — no text field and Rename button on the record — and the
    /// read-only facts, with root's note under Runs As.
    func testAboutsNameIsAPageOfItsOwn() throws {
        let page = try detail()
        let about = try slice(page, from: "private func aboutSection(", to: "private var rotateSection: some View {")
        XCTAssertTrue(about.contains("if access.manages {\n                Button { model.push(.runnerName(runnerID: runner.id)) } label: {"))
        XCTAssertTrue(about.contains("} else {\n                aboutRow(RunnerPageCopy.aboutName(l10n), RunnerPageFormat.displayName(runner, l10n: l10n))"),
                      "a member reads the name, with no arrow to a page they cannot use")
        for field in ["aboutHostname", "aboutVersion", "aboutRunsAs", "aboutReposFolder", "aboutLastCheckIn", "aboutRegistered"] {
            XCTAssertTrue(about.contains("aboutRow(RunnerPageCopy.\(field)(l10n),"), "About lost \(field)")
        }
        try assertInOrder(about, ["aboutRow(RunnerPageCopy.aboutRunsAs(l10n),",
                                  "runner.runsAsRoot == true ? l10n.t(OrbitL10n.Settings.runnerRootNoBypassHere) : nil",
                                  "aboutRow(RunnerPageCopy.aboutReposFolder(l10n),", "aboutRow(RunnerPageCopy.aboutHostname(l10n),"],
                          "root's note, on the row it explains")
        let text = code(try runners())
        XCTAssertFalse(text.contains("TextField(\"Display name\""), "the record no longer edits the name in place")
        XCTAssertFalse(text.contains("TextField(RunnerPageFormat.defaultName("), "the name page's field is not on the record")
        XCTAssertFalse(text.contains("Button(\"Rename\")"))
        XCTAssertTrue(code(try appSource("Views/RunnerNamePage.swift")).contains("await runners.rename(id, typed)"))
    }

    /// ⑦ Rotate Token… and Remove Runner: each a card of its own, each asking first; a new token is
    /// shown once, to copy, and gone with the page.
    func testDangerousPressesAskFirstOnCardsOfTheirOwn() throws {
        let page = try detail()
        XCTAssertTrue(page.contains("if !RunnerPageFormat.isManaged(runner), access.manages {\n                rotateSection\n                removeSection\n            }"),
                      "neither is offered to a member, whom the server refuses")
        XCTAssertTrue(page.contains("Button(RunnerPageCopy.rotateToken(l10n)) { confirmingRotate = true }"))
        XCTAssertTrue(page.contains("Button(role: .destructive) { confirmingRemove = true } label: {"))
        XCTAssertTrue(page.contains("orbitConfirmation(l10n.t(OrbitL10n.Projects.runnerTokenRotateTitle"),
                      "the token card asks first, in the shape the width calls for")
        XCTAssertTrue(page.contains("orbitConfirmation(l10n.t(OrbitL10n.Projects.runnerRemoveTitle"),
                      "and so does the remove card")
        XCTAssertTrue(page.contains("if let token = rotatedToken {"))
        XCTAssertTrue(page.contains("Button(RunnerPageCopy.copy(l10n)) { copy(token) }"))
        XCTAssertFalse(code(try appSource("RunnersModel.swift")).contains("revealedToken"),
                       "the token lives on the page that minted it, not on a model every runner shares")
    }
}
