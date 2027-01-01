import Foundation
import XCTest
@testable import OrbitKit

/// SwiftUI doesn't exist on Linux, so nothing here compiles the app shells. These hold Settings to
/// the source it now *is*: **on iOS a sheet over the section you are in, with a stack of its own in
/// `NavState`**, and on macOS the one grouped form it always was.
///
/// Settings used to be a section on iOS — the drawer's gear switched to it, so closing it meant
/// opening the drawer again, and the regular-width iPad split its form into category columns. It is
/// ChatGPT's shape now: a sheet whose list names each thing and where it stands, every page one push
/// deeper. Its stack is still a `NavNode` stack in `NavState` (Settings' own), so the back button and
/// every push read the one value the sheet moves. Each check reads the slice of the file it is
/// about, so a match somewhere else can't pass it.
final class SettingsStackWiringTests: XCTestCase {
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

    /// Every Swift file of the app, unedited — the acceptance grep reads the raw text, comments
    /// included, so this does too.
    private func appSources() throws -> [(path: String, text: String)] {
        let relative = "src/macos/OrbitApp/Sources/OrbitApp"
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let root = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: root.path) {
                let walk = try XCTUnwrap(FileManager.default.enumerator(at: root,
                                                                        includingPropertiesForKeys: nil))
                var files: [(path: String, text: String)] = []
                for case let url as URL in walk where url.pathExtension == "swift" {
                    files.append((url.path, try String(contentsOf: url, encoding: .utf8)))
                }
                XCTAssertFalse(files.isEmpty, "the app source tree listed no Swift files")
                return files
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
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

    /// Photos are picked through `PhotoPicker.swift` alone: the loads behind SwiftUI's picker race
    /// inside PhotosUI and can end the app.
    func testNothingPicksPhotosThroughSwiftUIsPicker() throws {
        for (path, text) in try appSources() {
            let code = code(text)
            for call in [".photosPicker(", "PhotosPicker(", "PhotosPickerItem", "loadTransferable("] {
                XCTAssertFalse(code.contains(call), "\(path) uses \(call)")
            }
        }
        let picker = code(try appSource("Views/PhotoPicker.swift"))
        XCTAssertTrue(picker.contains("provider.loadItem(forTypeIdentifier:"))
        XCTAssertFalse(picker.contains("Representation("), "PhotosUI's own loads are the ones that race")
    }

    /// Choosing Settings on iOS presents it; it never becomes the section. The one way in is the
    /// drawer's gear — on iPhone, and on iPad, whose sidebar is the same drawer — and the section
    /// switch itself stays what it was (`NavigationEntrancesWiringTests` holds it to that).
    func testSettingsIsASheetOverTheSectionOnIOS() throws {
        let root = code(try source("src/ios/Sources/OrbitiOSApp.swift"))
        XCTAssertTrue(root.contains(".settingsSheet(model)"),
                      "the sheet hangs off the signed-in root, so both shells share it")

        let compact = code(try appSource("Views/CompactShell.swift"))
        XCTAssertTrue(compact.contains("model.settingsPresented = true"), "the drawer's gear opens it")
        XCTAssertFalse(compact.contains("model.selectedSection = .settings"), "rather than switching to it")
        let arm = try slice(compact, from: "case .settings:", to: "\n        }\n")
        XCTAssertTrue(arm.contains("EmptyView()"), "and the section has nothing of its own to draw")
        XCTAssertFalse(arm.contains("NavigationStack"), "no second stack for a section that is never shown")

        let main = code(try appSource("Views/MainView.swift"))
        XCTAssertTrue(main.contains("NavigationDrawer(close: closeSidebarOverPortrait, live: true, inSidebarColumn: true)"),
                      "the iPad's sidebar is the drawer, gear and all")
        XCTAssertFalse(main.contains("model.settingsPresented = true"),
                       "no second way in beside the gear: the macOS source list has none to intercept")
        let content = try slice(main, from: "struct SectionContent: View {", to: "struct SectionDetail: View {")
        let contentArm = try slice(content, from: "case .settings:", to: "\n        }\n")
        XCTAssertTrue(contentArm.contains("EmptyView()"),
                      "SectionContent draws nothing for Settings on either platform")
        XCTAssertFalse(contentArm.contains("SettingsView()"),
                       "macOS renders Settings only through SettingsMacShell, not SectionContent")
    }

    /// On the Mac, Machines & models lives in Settings' sidebar (`SettingsMacShell`): the source list
    /// has no row for it, `SettingsView` is retired in favour of the per-page `SettingsMacPages` views,
    /// and the app menu's Settings… (⌘,) opens the same in-window Settings shell.
    func testMachinesAndModelsIsReachedFromSettingsOnTheMac() throws {
        XCTAssertFalse(AppSection.workSections.contains(.runners))
        let pages = code(try appSource("Views/SettingsMacPage.swift"))
        XCTAssertFalse(pages.contains("struct SettingsView"),
                       "legacy grouped SettingsView has been retired in favour of SettingsMacCorePages")
        let app = code(try appSource("OrbitApp.swift"))
        XCTAssertFalse(app.contains("Settings {"),
                       "no separate Settings window scene beside the main window's Settings shell")
        XCTAssertFalse(app.contains("SettingsView("),
                       "Settings… does not host a second SettingsView window")
        let appSettings = try slice(app, from: "CommandGroup(replacing: .appSettings) {",
                                    to: "CommandGroup(replacing: .sidebar)")
        assertOrder(appSettings, ["Button(model.l10n.t(OrbitL10n.Macos.settings))", "model.openSettings(page: .general)",
                                  "summonMainWindow()", ".keyboardShortcut(\",\", modifiers: .command)",
                                  ".disabled(!model.signedIn)"])
        let shell = code(try appSource("Views/SettingsMacShell.swift"))
        XCTAssertTrue(shell.contains("if model.selectedSection == .runners {"),
                      "SettingsMacShell owns Machines & models on macOS")
        XCTAssertTrue(shell.contains("RunnersListView()"))
        for pageView in ["SettingsMacGeneralPage()", "SettingsMacProfilePage()", "SettingsMacGithubPage()",
                         "SettingsMacAccessTokensPage()"] {
            XCTAssertTrue(shell.contains(pageView), "SettingsMacShell routes to \(pageView)")
        }
        // The Mac's own Updates page held only its Receive beta updates switch; the account's Beta updates in
        // General decides the app's channel now (docs/runner-beta-updates-design.md, D2).
        XCTAssertFalse(shell.contains("SettingsMacUpdatesPage"), "the Mac's own Updates page is gone")
        XCTAssertFalse(shell.contains("SettingsView("), "SettingsMacShell no longer falls back to SettingsView")
    }

    private func assertOrder(_ text: String, _ parts: [String], file: StaticString = #filePath, line: UInt = #line) {
        var from = text.startIndex
        for part in parts {
            guard let range = text.range(of: part, range: from..<text.endIndex) else {
                return XCTFail("no `\(part)` in order", file: file, line: line)
            }
            from = range.upperBound
        }
    }

    /// A link or a notification goes somewhere the sheet would cover — and while it is up a push
    /// lands on Settings' stack, not the route's — so the sheet goes down before anything moves.
    func testARouteClosesSettingsBeforeItMoves() throws {
        let app = code(try appSource("AppModel.swift"))
        let route = try slice(app, from: "func route(to route: Route) {", to: "switch route {")
        let close = try XCTUnwrap(route.range(of: "settingsPresented = false"))
        let move = try XCTUnwrap(route.range(of: "selectedSection = AppSection.forRoute(route)"))
        XCTAssertLessThan(close.lowerBound, move.lowerBound)
    }

    /// The sheet moves a `NavigationStack` whose path IS Settings' stack in `NavState`, and registers
    /// every frame that stack carries on its root — the `SettingsPage`s; what Machines & models pushes, a
    /// machine's record and the two pages it pushes (an engine's, its name's) and a pool's page; and an
    /// account's record under Admin.
    func testTheSheetsStackIsSettingsOwnStack() throws {
        let sheet = code(try slice(try appSource("Views/SettingsSheet.swift"),
                                   from: "struct SettingsSheet: View {", to: "/// The page a `SettingsPage` frame names."))
        XCTAssertTrue(sheet.contains("NavigationStack(path: $model.nav.settingsPath)"),
                      "the stack SwiftUI moves is the one NavState keeps for Settings")
        XCTAssertFalse(sheet.contains("navigationDestination(isPresented:"), "no boolean push")
        let destinations = try slice(sheet, from: ".navigationDestination(for: NavNode.self)",
                                     to: "default:                          EmptyView()")
        for frame in ["case .runnerDetail(let runnerID): RunnerDetailView(runnerID: runnerID)",
                      "case .runnerEngine(let runnerID, let engine): RunnerEnginePage(runnerID: runnerID, engine: engine)",
                      "case .runnerName(let runnerID):   RunnerNamePage(runnerID: runnerID)",
                      "case .settingsPage(let page):     SettingsPageView(page: page).navigationBarTitleDisplayMode(.inline)",
                      "case .accountPool(let poolID):    AccountPoolSettingsPage(poolID: poolID)",
                      "case .sharedPool(let poolID):     SharedPoolSettingsPage(poolID: poolID)",
                      "case .workspaceSettings(let workspaceID, let opensAddMachine):"] {
            XCTAssertTrue(destinations.contains(frame), "the sheet renders \(frame)")
        }
        XCTAssertFalse(sheet.contains("settingsRunners"), "the runners list's own frame went with the Providers page")
    }

    /// On an iPad the sheet opens at `SettingsHome.sheetSize` and, measured wide enough, stands the list
    /// beside the page (docs/mocks/ipad-settings-split, owner 2026-12-15: the selection in blue). It is
    /// the same stack: its first frame is the page the list has selected, the rest what that page pushed,
    /// so `NavState.push` and `openSettings(at:)` land in the page column. A row there selects rather
    /// than pushes, and the account is one row.
    func testTheIPadSheetStandsTheListBesideThePage() throws {
        let source = try appSource("Views/SettingsSheet.swift")
        let sizing = code(try slice(source, from: "private struct SettingsSheetSizing: ViewModifier {", to: "private struct SettingsSelectionKey"))
        XCTAssertTrue(code(source).contains("SettingsSheet().modifier(SettingsSheetSizing())"))
        for piece in ["UIDevice.current.userInterfaceIdiom == .pad, room.regular",
                      "SettingsHome.sheetSize(windowWidth: Double(room.size.width), windowHeight: Double(room.size.height))",
                      ".frame(idealWidth: size.width, idealHeight: size.height)", ".presentationSizing(.fitted)"] {
            XCTAssertTrue(sizing.contains(piece), "the sheet's size lost `\(piece)`")
        }
        let sheet = code(try slice(source, from: "struct SettingsSheet: View {", to: "/// The page a `SettingsPage` frame names."))
        XCTAssertTrue(sheet.contains("if UIDevice.current.userInterfaceIdiom == .pad, width >= SettingsHome.twoColumnsFrom {"),
                      "measured: a sheet on an iPad says compact whatever its size")
        for piece in ["let shown = model.nav.settingsPath.first ?? .settingsPage(.general)",
                      "set: { if let node = $0 { model.nav.settingsPath = [node] } })",
                      "get: { Array(model.nav.settingsPath.dropFirst()) },",
                      "set: { model.nav.settingsPath = [shown] + $0 })",
                      ".environment(\\.settingsSelection, selection)",
                      ".frame(width: SettingsHome.listColumnWidth)",
                      "NavigationStack(path: pushed) {", "destination(shown)",
                      "if model.nav.settingsPath.isEmpty { model.nav.settingsPath = [.settingsPage(.general)] }"] {
            XCTAssertTrue(sheet.contains(piece), "the two columns lost `\(piece)`")
        }
        let list = code(try slice(source, from: "struct SettingsHomeView: View {", to: "private struct SettingsLink<Content: View>: View {"))
        XCTAssertTrue(list.contains("if selection == nil { header } else { accountRow }"))
        XCTAssertTrue(list.contains("AccountAvatar(name: displayName, diameter: 44,"))
        XCTAssertFalse(list.contains("NavigationLink(value:"), "every row goes through SettingsLink")
        let link = code(try slice(source, from: "private struct SettingsLink<Content: View>: View {", to: "private struct SettingsRowLabel: View {"))
        for piece in ["Button { selection.wrappedValue = node } label: {",
                      ".listRowBackground(selected ? Color.accentColor : nil)",
                      ".environment(\\.colorScheme, selected ? .dark : colorScheme)",
                      "NavigationLink(value: node) { content }"] {
            XCTAssertTrue(link.contains(piece), "the row lost `\(piece)`")
        }
    }

    /// Every page the list can open has a view. Adding a `SettingsPage` without one would push a
    /// frame onto a blank screen, and nothing but this would say so.
    func testEveryPageHasItsView() throws {
        let pages = code(try slice(try appSource("Views/SettingsSheet.swift"),
                                   from: "private struct SettingsPageView: View {", to: "// MARK: - The list"))
        for page in SettingsPage.allCases {
            XCTAssertTrue(pages.contains("case .\(page.rawValue):"), "no view for .\(page.rawValue)")
        }
        // Providers is the pools half of the page the Machines & models section shows, pushing onto the
        // stack on screen; the machines are the list's own Machines group, with no page of their own.
        XCTAssertTrue(pages.contains("case .providers:      RunnersListView(rowNavigation: .push, part: .providers)"))
        XCTAssertFalse(pages.contains("part: .machines"))
    }

    /// The list draws `SettingsHome` — its groups, in order, and each group's rows — and has a
    /// drawing for every row there is.
    func testTheListDrawsSettingsHome() throws {
        let list = code(try slice(try appSource("Views/SettingsSheet.swift"),
                                  from: "struct SettingsHomeView: View {", to: "private struct SettingsRowLabel: View {"))
        XCTAssertTrue(list.contains("ForEach(SettingsHome.Group.allCases, id: \\.self)"))
        XCTAssertTrue(list.contains("SettingsHome.rows(group)"))
        XCTAssertTrue(list.contains("if let header = SettingsHome.header(group, l10n: l10n) { SettingsHeader(header) }"),
                      "a group without a header draws none")
        XCTAssertFalse(list.contains("versionLine"), "the web's Settings has no build line")
        let rows = try slice(list, from: "@ViewBuilder private func row(_ row: SettingsHome.Row) -> some View {",
                             to: "private var providersValue:")
        for row in SettingsHome.Row.allCases {
            XCTAssertTrue(rows.contains(".\(row.rawValue)"), "the list has no drawing for .\(row.rawValue)")
        }
        // A form row that opens a page is a link, and draws the platform's arrow — the settings
        // shape, where every row that goes somewhere says so; beside the page it selects it instead
        // (`testTheIPadSheetStandsTheListBesideThePage`).
        XCTAssertTrue(rows.contains("SettingsLink(NavNode.settingsPage(.providers))"))
        // The Machines group lists the machines themselves (owner, 2026-11-25): in the page's order, drawn
        // as its rows, each opening its record on Settings' stack — then Add machine, the page's Add sheet.
        XCTAssertTrue(list.contains("if group == .machines {"))
        XCTAssertTrue(list.contains("SettingsMachinesSection()"))
        XCTAssertTrue(list.contains("else if group == .workspaces {"))
        XCTAssertTrue(list.contains("SettingsWorkspacesSection()"))
        let workspaces = try slice(list, from: "private struct SettingsWorkspacesSection: View {",
                                   to: "private struct SettingsWorkspacePage: View {")
        for piece in ["SettingsHome.workspacesByRecentUse(",
                      "SettingsLink(NavNode.workspaceSettings(workspaceID: workspace.id))",
                      "Label(l10n.t(OrbitL10n.Settings.newWorkspace), systemImage: \"plus\")",
                      "SettingsHome.header(.workspaces, l10n: l10n)"] {
            XCTAssertTrue(workspaces.contains(piece), "the Workspaces group draws \(piece)")
        }
        let compact = code(try appSource("Views/CompactShell.swift"))
        XCTAssertTrue(compact.contains(".contextMenu { workspaceContextMenu(agent) }"),
                      "iOS drawer workspace rows offer the shared WorkspaceRowMenuItem context menu")
        XCTAssertTrue(compact.contains("WorkspaceRowMenuItem.items(for: agent"),
                      "iOS drawer workspace menu uses OrbitKit's WorkspaceRowMenuItem")
        let machines = try slice(list, from: "private struct SettingsMachinesSection: View {", to: "private var machinesValue:")
        for piece in ["ManagedRunnerBanner(display: onboarding",
                      "ForEach(RunnerPageFormat.managedFirst(runners?.runners ?? [], managedRunnerID: managedID))",
                      "SettingsLink(NavNode.runnerDetail(runnerID: r.id))", "RunnerRow(runner: r",
                      "Label(MachinesAndModels.addMachine(l10n), systemImage: \"plus\")",
                      ".sheet(isPresented: $addingRunner) { AddRunnerSheet() }",
                      "SettingsHeader(MachinesAndModels.machines(l10n))"] {
            XCTAssertTrue(machines.contains(piece), "the Machines group draws \(piece)")
        }
        XCTAssertTrue(rows.contains("SettingsLink(NavNode.settingsPage(page))"))
        // Machines' and Providers' values are their pages' Needs you, counted the page's own way and split
        // between them, in amber while they hold anything — over lists the list reads for them, pools
        // and their people included.
        XCTAssertTrue(rows.contains(".foregroundStyle(value.needsYou ? RunnerInk.amber : Color.secondary)"))
        // The Machines header counts a machine's own lines; a pool's are Providers'.
        XCTAssertTrue(list.contains("let needsYou = lists.attention(l10n: l10n).filter(\\.isMachine).count"))
        XCTAssertTrue(list.contains("SettingsHome.machinesAndModelsValue(needsYou: needsYou, runners: runners.runners, l10n: l10n)"))
        XCTAssertTrue(list.contains("SettingsHome.needsYouValue(lists.attention.filter { !$0.isMachine }.count, l10n: l10n)"))
        for read in [".task { await model.runners?.load() }", ".task { await model.agents?.reloadPools() }",
                     ".task { await model.agents?.loadOwnKeys() }",
                     ".task { await model.sharedPools?.load() }", "await model.sharedPools?.loadAccess(id)"] {
            XCTAssertTrue(list.contains(read), "the list reads \(read)")
        }
        // The session settings are the General page's (`testTheSessionsPageDrawsSessionSettings`):
        // the list has none of their controls, and its General row is a link like Notifications'.
        for control in ["$permMode", "$orchestration", "$modelRouting", "$promptSuggestions", "$recaps"] {
            XCTAssertFalse(list.contains(control), "the list still draws \(control)")
        }
        XCTAssertTrue(rows.contains("case .general, .notifications, .appearance, .storage, .profile, .sharedLinks, .accessTokens, .github,"))
        // Signing out asks first, in the shape the width calls for — `ConfirmationStyle` asks a phone
        // for an alert and a tablet for the anchored panel, and every confirmation in the app goes
        // through it rather than naming one of the two itself.
        XCTAssertTrue(list.contains("Button(role: .destructive) { confirmingSignOut = true }"))
        XCTAssertTrue(list.contains("Button(l10n.t(OrbitL10n.Auth.signOut), role: .destructive) { model.logout() }"))
        XCTAssertTrue(list.contains(".orbitConfirmation(l10n.t(OrbitL10n.Settings.signOutTitle), isPresented: $confirmingSignOut)"),
                      "the question goes through the width-aware confirmation")
        XCTAssertTrue(list.contains("Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel)"),
                      "with Cancel beside the destructive press")
    }

    /// Sessions is a page of its own (docs/mocks/ios-settings-order, 2A). It draws `SessionSettings` —
    /// every row in a section of its own, the web's hint as its footer, as the Notifications page
    /// draws its switches — and writes what the list used to, the moment a control moves: each guarded
    /// against the account's own value, so seeding writes nothing.
    func testTheSessionsPageDrawsSessionSettings() throws {
        let sheet = try appSource("Views/SettingsSheet.swift")
        let pages = code(try slice(sheet, from: "private struct SettingsPageView: View {", to: "// MARK: - The list"))
        XCTAssertTrue(pages.contains("case .general:        SessionSettingsPage()"))
        let page = code(try slice(sheet, from: "private struct SessionSettingsPage: View {", to: "// MARK: - Notifications"))
        XCTAssertTrue(page.contains("ForEach(SessionSettings.groups, id: \\.self)"),
                      "the page draws its groups in SessionSettings.groups' order")
        XCTAssertTrue(page.contains("case .translation:"), "Translation is drawn where groups puts it")
        XCTAssertEqual(page.components(separatedBy: "translationSection").count - 1, 2,
                       "Translation is drawn once, from the groups, and defined once")
        XCTAssertTrue(page.contains("Text(SessionSettings.footer(row, l10n: l10n))"), "each row's hint is its footer")
        // Route by tier and Optimize For moved to Model routing (`testModelRoutingHoldsTheRoutingSwitchesAndTheModels`).
        for gone in ["$modelRouting", "$optimizeFor", "UpdatePreferencesRequest(modelRouting:", "UpdatePreferencesRequest(optimizeFor:"] {
            XCTAssertFalse(page.contains(gone), "General still draws \(gone)")
        }
        XCTAssertTrue(page.contains(".navigationTitle(SettingsPage.general.title(l10n: l10n))"))
        let controls = try slice(page, from: "@ViewBuilder private func control(_ row: SessionSettings.Row) -> some View {",
                                 to: "private func seed()")
        for row in SessionSettings.Row.allCases {
            XCTAssertTrue(controls.contains("case .\(row.rawValue):"), "the page has no control for .\(row.rawValue)")
        }
        // The mode is a menu on its row, and an unset one reads as the server's floor.
        XCTAssertTrue(controls.contains("Picker(title, selection: $permMode)"))
        XCTAssertTrue(page.contains("UpdatePreferencesRequest(defaultPermissionMode: value.rawValue)"))
        XCTAssertTrue(page.contains("?? AgentDefaults.defaultPermissionMode"))
        // The four switches are the account's, absent reading as each one's default.
        for (toggle, write, seed) in [
            ("Toggle(title, isOn: $orchestration)", "UpdatePreferencesRequest(enableOrchestration: value)",
             "orchestration = p?.enableOrchestration ?? true"),
            ("Toggle(title, isOn: $promptSuggestions)", "UpdatePreferencesRequest(promptSuggestions: value)",
             "promptSuggestions = p?.suggestedReplies ?? true"),
            ("Toggle(title, isOn: $recaps)", "UpdatePreferencesRequest(recaps: value)", "recaps = p?.showRecaps ?? true"),
            // Settings › Translation: absent is off, and a server without a key draws it off.
            ("Toggle(l10n.t(OrbitL10n.Settings.translateConversations), isOn: $translation)",
             "UpdatePreferencesRequest(translationEnabled: value)",
             "translation = !SessionTranslation.unavailable(model.user) && p?.translationEnabled == true"),
            // Settings › Prompt optimizer: absent is on, and a server without a key draws it off.
            ("Toggle(l10n.t(OrbitL10n.Settings.promptOptimizer), isOn: $promptOptimizer)", "UpdatePreferencesRequest(promptOptimizer: value)",
             "promptOptimizer = !PromptOptimizer.unavailable(model.user) && PromptOptimizer.switchedOn(p)"),
            // Show both languages (02-bilingual.png, mark A): absent is off.
            ("Toggle(l10n.t(OrbitL10n.Settings.showBothLanguages), isOn: $bilingual)",
             "UpdatePreferencesRequest(translationBilingual: value)",
             "bilingual = p?.translationBilingual == true"),
        ] {
            XCTAssertTrue(controls.contains(toggle), "the page lost \(toggle)")
            XCTAssertTrue(page.contains(write), "the page no longer writes \(write)")
            XCTAssertTrue(page.contains(seed), "the page no longer seeds \(seed)")
        }
        // Beta updates (docs/runner-beta-updates-design.md) is the sixth, absent reading as off.
        XCTAssertEqual(page.components(separatedBy: "guard (model.user?.preferences?.").count - 1, 6,
                       "every switch's write is guarded against the account's own value")
        XCTAssertTrue(page.contains("PromptOptimizer.switchedOn(model.user?.preferences) != value else { return }"),
                      "the prompt optimizer's write is guarded against the account's own value (absent = on)")
    }

    /// Model routing (the web's Providers → Model routing): Route by tier, Optimize For under it only while it is on,
    /// then the models with their tiers and runs. Each switch is written the moment it moves, guarded against the
    /// account's own value — absent is on, and Balance — so seeding writes nothing. Providers opens it on the phone,
    /// Machines & models on a Mac and an iPad (in the detail pane), and the Mac's Settings form points at it.
    func testModelRoutingHoldsTheRoutingSwitchesAndTheModels() throws {
        let page = code(try slice(try appSource("Views/ModelRoutingViews.swift"),
                                  from: "struct ModelRoutingPage: View {", to: "private enum ModelRoutingColumns {"))
        for line in [
            "Toggle(l10n.t(OrbitL10n.Settings.routeByTier), isOn: $modelRouting)", ".settingRow(\"modelRouting\")",
            "SettingChangedLineView(key: \"modelRouting\")", "Text(l10n.t(OrbitL10n.Settings.routeByTierFull))",
            "if modelRouting {", "Picker(l10n.t(OrbitL10n.Settings.optimizeFor), selection: $optimizeFor)", ".settingRow(\"optimizeFor\")",
            "SettingChangedLineView(key: \"optimizeFor\")", "Text(l10n.t(OrbitL10n.Settings.optimizeForDescription))",
            "guard (model.user?.preferences?.smartModelSelection ?? true) != value else { return }",
            "UpdatePreferencesRequest(modelRouting: value)",
            "guard OptimizeFor(stored: model.user?.preferences?.optimizeFor) != value else { return }",
            "UpdatePreferencesRequest(optimizeFor: value.rawValue)",
            "modelRouting = p?.smartModelSelection ?? true", "optimizeFor = OptimizeFor(stored: p?.optimizeFor)",
            ".navigationTitle(l10n.t(OrbitL10n.Settings.pageModelRouting))", ".settingsAnchorScroll()",
            "ModelRouting.sections(model.agents?.subagentTiers?.providers ?? [], report?.subagents ?? [])",
            ".task(id: period) { await loadReport() }",
            "RunnerSectionHeader(l10n.t(OrbitL10n.Settings.modelRoutingRoutedByTier))", "RunnerSectionHeader(l10n.t(OrbitL10n.Settings.modelRoutingCalledByName))",
            "RunnerSectionHeader(l10n.t(OrbitL10n.Settings.modelRoutingNotRouted))", "ModelRouting.noTierNoRuns(rows.idle.count, open: showsIdle, l10n: l10n)",
            // One row per model, as Model tiers drew it (a12d59ff51); several accounts open, closed at first, to a row each.
            "ModelRoutingBlockRow(agents: agents, block: block, kind: kind, isOpen: isOpen)",
            "if block.single == nil, isOpen {", "ForEach(block.accounts) { ModelRoutingAccountRow(",
        ] {
            XCTAssertTrue(page.contains(line), "the Model routing page lost \(line)")
        }
        let row = code(try slice(try appSource("Views/ModelRoutingViews.swift"),
                                 from: "struct ModelRoutingBlockRow: View {", to: "struct ModelTierCell: View {"))
        XCTAssertTrue(row.contains("if kind == .tiers, let flag = ModelRouting.flag(block, l10n: l10n) {"), "a run outside its tier is flagged")
        XCTAssertTrue(row.contains("if kind == .tiers, let flag = ModelRouting.flag(account, l10n: l10n) {"), "and on each account")
        XCTAssertTrue(row.contains("ModelRoutingFigures(runs: block, kind: kind)"), "a model's runs, summed over its accounts")
        XCTAssertTrue(row.contains("ModelRoutingFigures(runs: account, kind: kind)"), "an account's own runs")
        for cell in ["Text(ModelRouting.accountsText(block, l10n: l10n))", "ModelRouting.blockTierText(block, l10n: l10n)", "ModelRouting.blockPriceText(block, l10n: l10n)",
                     "ModelQualityCell(quality: quality)"] {
            XCTAssertTrue(row.contains(cell), "a model's row lost \(cell)")
        }
        XCTAssertTrue(row.contains(".foregroundStyle(tier.outside ? Color.orange : Color.primary)"))
        // A tier performance set is marked (docs/model-tier-adaptive-design.md §7.6): on a phone on a line of its own under
        // the model's row and an account's, on a Mac beside the Tier cell.
        XCTAssertTrue(row.contains("if let model = block.single?.model {\n                    ModelLearnedMarks(model: model)"))
        XCTAssertTrue(row.contains("if let model = account.model {\n                ModelLearnedMarks(model: model)"))
        let cell = code(try slice(try appSource("Views/ModelRoutingViews.swift"),
                                  from: "struct ModelTierCell: View {", to: "struct ModelLearnedMarks: View {"))
        XCTAssertTrue(cell.contains("#if !os(iOS)\n            ModelLearnedMarks(model: model)\n            #endif"))
        XCTAssertTrue(code(try appSource("Views/ModelRoutingViews.swift")).contains("let texts = SubagentSettings.learnedTexts(model, l10n: l10n)"))

        let pages = code(try slice(try appSource("Views/SettingsSheet.swift"),
                                   from: "private struct SettingsPageView: View {", to: "// MARK: - The list"))
        XCTAssertTrue(pages.contains("case .modelRouting:   ModelRoutingPage()"))
        let runners = try appSource("Views/SkillsRunnersView.swift")
        let list = code(try slice(runners, from: "struct RunnersListView: View {", to: "private var title: String {"))
        XCTAssertTrue(list.contains("modelRoutingSection"), "Providers opens Model routing")
        XCTAssertFalse(list.contains("InfrastructureModelTiersSection"), "the tiers are Model routing's now")
        XCTAssertTrue(list.contains("model.push(.settingsPage(.modelRouting))"))
        XCTAssertTrue(list.contains("model.nav.replaceTop(with: .settingsPage(.modelRouting))"))
        XCTAssertTrue(list.contains("Text(ModelRouting.rowValue(model.user?.preferences, l10n: l10n))"))
        XCTAssertTrue(code(runners).contains("case .settingsPage(.modelRouting)?:\n            ModelRoutingPage()"),
                      "the three-column pane shows the page in place of a record")
        XCTAssertTrue(code(try appSource("Views/CompactShell.swift")).contains("case .settingsPage(.modelRouting): ModelRoutingPage()"))

        let mac = code(try appSource("Views/SettingsMacCorePages.swift"))
        for gone in ["$modelRouting", "$optimizeFor", "UpdatePreferencesRequest(modelRouting:", "UpdatePreferencesRequest(optimizeFor:"] {
            XCTAssertFalse(mac.contains(gone), "the Mac's Settings General page still draws \(gone)")
        }
        XCTAssertTrue(mac.contains("model.openModelRouting()"))
        let app = code(try appSource("AppModel.swift"))
        XCTAssertTrue(app.contains("if place.page == .modelRouting { return openModelRouting() }"),
                      "Open in Settings on a routing card opens Model routing")
    }

    /// The avatar and name are one button, pencilled as ChatGPT's are, that opens the edit-profile
    /// card; the card writes only through `AppModel` — from Save or Return in the field, the steps
    /// `ProfileEdit.steps` names, photo first — and the account it answers with is the one every view
    /// goes on showing. Cancel writes nothing.
    func testTheHeaderOpensTheEditProfileCard() throws {
        let sheet = try appSource("Views/SettingsSheet.swift")
        let header = code(try slice(sheet, from: "private var header: some View {",
                                    to: ".listRowBackground(Color.clear)"))
        XCTAssertTrue(header.contains("Button { editingProfile = true } label: {"))
        XCTAssertTrue(header.contains("AccountAvatar(name: displayName, diameter: 72,"),
                      "the header draws the account's photo when it has one")
        XCTAssertTrue(header.contains(".overlay(alignment: .bottomTrailing) { EditBadge() }"))
        XCTAssertTrue(header.contains(".accessibilityLabel(l10n.t(OrbitL10n.Settings.pageEditProfile))"))
        XCTAssertTrue(code(sheet).contains(".sheet(isPresented: $editingProfile) {"))

        let card = code(try slice(sheet, from: "private struct ProfileEditSheet: View {",
                                  to: "private struct CameraBadge: View {"))
        XCTAssertTrue(card.contains("AvatarMonogram(name: draft,"), "without a photo the card's avatar follows the field")
        XCTAssertTrue(card.contains(".onSubmit(save)"))
        XCTAssertTrue(card.contains("Button(action: save)"))
        XCTAssertTrue(card.contains(".disabled(!ProfileEdit.canSave(draft, saved: model.user?.name, photo: photo))"))
        XCTAssertTrue(card.contains("let steps = ProfileEdit.steps(draft, saved: model.user?.name, photo: photo)"))
        XCTAssertTrue(card.contains("failed = await model.saveAvatar(jpeg)"))
        XCTAssertTrue(card.contains("failed = await model.removeAvatar()"))
        XCTAssertTrue(card.contains("failed = await model.saveName(name)"))
        XCTAssertTrue(card.contains("Button(l10n.t(OrbitL10n.Common.cancel)) { dismiss() }"))

        let saveName = code(try slice(try appSource("AppModel.swift"),
                                      from: "func saveName(_ name: String) async -> String? {",
                                      to: "func saveAvatar("))
        XCTAssertTrue(saveName.contains("user = try await api.updateProfile(UpdateProfileRequest(name: ProfileEdit.name(name)))"))
        XCTAssertTrue(saveName.contains("SettingsCopy.nameNotSaved(APIClient.failureReason(error), l10n: l10n)"))
    }

    /// The photo on iOS, as ChatGPT's card does it: the avatar opens a menu at the avatar — the photo
    /// library, the camera, Files, and Remove when there is a photo — and every new photo goes through
    /// Orbit's own round crop screen before it becomes the card's draft.
    func testTheCardChangesThePhotoFromAMenuThroughARoundCrop() throws {
        let sheet = code(try appSource("Views/SettingsSheet.swift"))
        let card = try slice(sheet, from: "private struct ProfileEditSheet: View {", to: "private struct CameraBadge: View {")
        XCTAssertTrue(card.contains("Menu {"))
        XCTAssertTrue(card.contains("Label(l10n.t(OrbitL10n.Settings.photoLibrary), systemImage: \"photo.on.rectangle\")"))
        XCTAssertTrue(card.contains("Button { photoFlow = .camera } label: {"))
        XCTAssertTrue(card.contains("Label(l10n.t(OrbitL10n.Settings.chooseFile), systemImage: \"folder\")"))
        XCTAssertTrue(card.contains("Label(l10n.t(OrbitL10n.Settings.removePhoto), systemImage: \"trash\")"))
        XCTAssertTrue(card.contains("avatar.overlay(alignment: .bottomTrailing) { CameraBadge() }"))
        XCTAssertFalse(card.contains("confirmationDialog") || card.contains("orbitConfirmation"),
                       "the photo's actions are a menu at the avatar, not a sheet from the bottom")
        XCTAssertTrue(card.contains(".orbitPhotoPicker(isPresented: $showingLibrary) { items in"))
        XCTAssertTrue(card.contains(".fileImporter(isPresented: $choosingFile, allowedContentTypes: [.image])"))
        XCTAssertTrue(card.contains("CameraPicker { taken in photoFlow = taken.map(PhotoFlow.crop) }"))
        XCTAssertTrue(card.contains("AvatarCropView(image: image, cancel: { photoFlow = nil }) { jpeg in"))
        XCTAssertTrue(card.contains("photo = .replaced(jpeg)"))

        let crop = try slice(sheet, from: "private struct AvatarCropView: View {", to: "private struct NotificationSettingsPage: View {")
        XCTAssertTrue(crop.contains("MagnifyGesture()"), "pinched into place")
        XCTAssertTrue(crop.contains("AvatarCrop.clampedOffset("), "and never uncovering the circle")
        XCTAssertTrue(crop.contains("let square = AvatarCrop.cropRect(image: image.size, circle: circle, zoom: zoom, offset: offset)"))
        XCTAssertTrue(crop.contains("image.orbitAvatarJPEG(crop: square)"))
        XCTAssertTrue(crop.contains("Text(SettingsCopy.savePhoto)"))
        let camera = try slice(sheet, from: "private struct CameraPicker: UIViewControllerRepresentable {",
                               to: "func imagePickerControllerDidCancel")
        XCTAssertTrue(camera.contains("picker.sourceType = .camera"))
        XCTAssertFalse(camera.contains("allowsEditing = true"), "the square system crop is not the one used")
    }

    /// The photo is drawn wherever the account's avatar is: Settings' header on iOS, the sidebar's
    /// account row, and macOS Settings — which also sets it, removes it, and renames.
    func testTheAccountsPhotoIsDrawnAndSetEverywhereItsAvatarIs() throws {
        let main = code(try appSource("Views/MainView.swift"))
        let footer = try slice(main, from: "struct AccountFooter: View {", to: "struct AccountAvatar: View {")
        XCTAssertTrue(footer.contains("AccountAvatar(name: person)"))
        XCTAssertFalse(footer.contains("AvatarMonogram("), "the footer draws the photo when there is one")
        // The phone's and the iPad's account row: a person's own account wears their photo.
        let mark = code(try slice(try appSource("Views/AccountViews.swift"), from: "struct AccountMark: View {", to: "struct MemberMark: View {"))
        XCTAssertTrue(mark.contains("AccountAvatar(name: account.name, diameter: size"))
        XCTAssertFalse(mark.contains("AvatarMonogram("), "the row draws the photo when there is one")
        let avatar = try slice(main, from: "struct AccountAvatar: View {", to: "struct AvatarPhoto: View {")
        XCTAssertTrue(avatar.contains("if let photo = model.avatarImage {"))

        let model = code(try appSource("AppModel.swift"))
        let user = try slice(model, from: "var user: User? {", to: "private(set) var avatarImage: PlatformImage?")
        XCTAssertTrue(user.contains("didSet {") && user.contains("AccountReader.userID = user?.id") && user.contains("refreshAvatar()"), "a new account fetches its photo")
        let saveAvatar = try slice(model, from: "func saveAvatar(_ jpeg: Data) async -> String? {", to: "func removeAvatar(")
        XCTAssertTrue(saveAvatar.contains("let account = try await api.setAvatar(jpeg: jpeg)"))
        XCTAssertTrue(saveAvatar.contains("avatarImage = PlatformImage(data: jpeg)"), "what was sent is what is shown")

        let profile = code(try slice(try appSource("Views/SettingsMacCorePages.swift"),
                                     from: "struct SettingsMacProfilePage: View {", to: "// MARK: - GitHub"))
        XCTAssertTrue(profile.contains("AccountAvatar(name: u.name ?? u.email, diameter: 40)"))
        XCTAssertTrue(profile.contains(".fileImporter(isPresented: $choosingPhoto, allowedContentTypes: [.image], onCompletion: photoChosen)"))
        XCTAssertTrue(profile.contains("NSImage(contentsOf: url)?.orbitAvatarJPEG()"))
        XCTAssertTrue(profile.contains("accountMessage = await model.saveAvatar(jpeg)"))
        XCTAssertTrue(profile.contains("accountMessage = await model.removeAvatar()"))
        XCTAssertTrue(profile.contains("accountMessage = await model.saveName(name)"))
    }

    /// Settings' Machines & models page is the Machines & models section's own page, whose rows carry their
    /// destinations and push them by hand through `AppModel.push` — which lands on Settings' stack while
    /// the sheet is up. One page and one frame type, two stacks: the stack on screen is what decides
    /// where a push lands. The same goes for the pages a machine's record pushes, its engine's and its
    /// name's, and for a pool's page.
    func testSettingsMachinesAndModelsIsTheSectionsOwnPage() throws {
        let runners = try appSource("Views/SkillsRunnersView.swift")
        XCTAssertFalse(runners.contains("struct RunnersSettingsList"), "no second runners list beside it")
        let list = code(try slice(runners, from: "struct RunnersListView: View {",
                                  to: "/// How a `RunnersModel` list shows its load outcome"))
        XCTAssertTrue(list.contains("Button { model.push(.runnerDetail(runnerID: r.id)) } label: {"),
                      "a machine's row carries its destination and pushes it by hand")
        XCTAssertFalse(list.contains("NavigationLink"),
                       "and is not a link — a disclosure indicator here would be the odd one out")
        XCTAssertTrue(list.contains(".foregroundStyle(Color.primary)"),
                      "its label is the label colour: inside a button's label even `.primary` is the tint")
        XCTAssertTrue(list.contains("private func push(_ page: NavNode) { model.push(page) }"),
                      "a pool's row pushes its page the same way")

        let shell = code(try slice(try appSource("Views/CompactShell.swift"), from: "case .runners:",
                                   to: "// SKILLS"))
        for frame in ["case .runnerDetail(let runnerID): RunnerDetailView(runnerID: runnerID)",
                      "RunnerEnginePage(runnerID: runnerID, engine: engine)", "RunnerNamePage(runnerID: runnerID)",
                      "case .accountPool(let poolID):    AccountPoolSettingsPage(poolID: poolID)",
                      "case .sharedPool(let poolID):     SharedPoolSettingsPage(poolID: poolID)"] {
            XCTAssertTrue(shell.contains(frame), "the section's stack renders \(frame), as Settings' does")
        }
    }

    /// macOS renders its core Settings pages in `SettingsMacCorePages` (macOS-only, never reached
    /// on iOS), and the legacy grouped `SettingsView` is gone.
    func testMacOSKeepsTheWholeForm() throws {
        let pages = code(try appSource("Views/SettingsMacCorePages.swift"))
        for key in ["sectionNewSessions", "sectionOrchestration", "sectionBasicInfo", "signInMethods"] {
            XCTAssertTrue(pages.contains("SettingsMacSection(title: l10n.t(OrbitL10n.Settings.\(key)))"),
                          "SettingsMacCorePages lost its \(key) section")
        }
        // The Mac's own Release channel went with its switch (docs/runner-beta-updates-design.md, D2): General's
        // Updates section, the account's Beta updates, decides the app's channel.
        XCTAssertFalse(pages.contains("Release channel"), "the Mac's own Release channel is gone")
        XCTAssertTrue(pages.contains("SettingsMacSection(title: l10n.t(OrbitL10n.Settings.updates))"), "General ends in Updates")
        XCTAssertTrue(pages.contains("#if os(macOS)") && pages.contains("#endif"), "the whole file is macOS's")
        XCTAssertFalse(pages.contains("var category:"), "no categories: nothing splits the pages")
    }

    /// The regular-width iPad's category columns went with the section: Settings is the same sheet
    /// there, so nothing may still name them.
    func testNothingNamesTheRetiredColumns() throws {
        for file in try appSources() {
            let text = code(file.text)
            for retired in ["SettingsCategoryList", "SettingsDetail()", "settingsCategory", "SettingsCategory"] {
                XCTAssertFalse(text.contains(retired), "\(file.path) still names \(retired)")
            }
        }
    }

    /// What the acceptance for the stack step greps for: the flag is gone from the whole app, not
    /// just from the two files that used to name it — and Settings' root is still an empty stack.
    func testTheSettingsPushHasNoFlagLeftAnywhereInTheApp() throws {
        for file in try appSources() {
            XCTAssertFalse(file.text.contains("settingsShowingRunners"),
                           "\(file.path) still names the flag Settings' stack replaced")
        }

        let app = try appSource("AppModel.swift")
        let root = code(try slice(app, from: "var sectionAtRoot: Bool {", to: "/// ⌘D: complete the open"))
        XCTAssertTrue(root.contains("case .skills, .runners, .settings: return nav.sectionAtRoot"),
                      "at root is an empty stack for Settings too")
        XCTAssertFalse(root.contains("case .settings:"),
                       "Settings no longer answers from a flag of its own")
    }

    /// Orbit Cloud leads macOS Settings' Machines group — above This Mac and every other machine —
    /// with its brand-coloured cloud icon, regular weight title and managed state, matching Web and iOS.
    func testMacSettingsSidebarPinsOrbitCloudFirstUnderMachines() throws {
        let shell = code(try appSource("Views/SettingsMacShell.swift"))
        let machines = try slice(shell, from: "@ViewBuilder private var machinesGroup: some View {",
                                 to: "@ViewBuilder private var providersGroup: some View {")
        assertOrder(machines, [
            "RunnerPageFormat.managedFirst(model.runners?.runners ?? [], managedRunnerID: managedID)",
            "RunnerPageFormat.isOwnManaged($0, managedRunnerID: managedID)",
            "!(control?.matchesLocalRunner(runner.id) ?? false)",
            "ForEach([cloud, shared].compactMap { $0 }) { cloud in",
            "row(icon: \"cloud\", iconColor: OrbitTokens.Palette.brand,",
            "if showLocalMac {",
            "ForEach(own, id: \\.id) {",
        ])
        XCTAssertFalse(machines.contains("boldTitle") || machines.contains(".semibold"),
                       "Orbit Cloud uses the same weight as other machine rows")
    }
}
