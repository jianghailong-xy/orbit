import Foundation
import XCTest
@testable import OrbitKit

/// The session Settings' wiring (docs/mocks/session-settings native.html ①–④): the ⋯ menu has Settings…
/// right after Tags…; the phone opens the sheet, which holds Session, Environment, Notifications and Info
/// and pushes the Variables page; the Mac opens the same form as a column beside the conversation, as the
/// web does (docs/mocks/session-settings-column).
///
/// SwiftUI doesn't exist on Linux, so these read the source, as the other wiring tests do.
final class SessionSettingsWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String { "\(path) wasn't found above this test. If it moved, point this check at its new home." }
    }

    private func appSource(_ relative: String) throws -> String {
        let path = "src/macos/OrbitApp/Sources/OrbitApp/\(relative)"
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(path)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: path)
    }

    private func slice(_ text: String, from start: String, to end: String,
                       file: StaticString = #filePath, line: UInt = #line) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`", file: file, line: line)
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`", file: file, line: line)
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    /// The conditional-compilation branches `needle` sits in, outermost first: `os(iOS)` inside an
    /// `#if os(iOS)`, `!os(iOS)` inside its `#else`. Empty means every platform compiles it.
    private func branches(of needle: String, in text: String,
                          file: StaticString = #filePath, line: UInt = #line) throws -> [String] {
        let at = try XCTUnwrap(text.range(of: needle), "no `\(needle)`", file: file, line: line)
        var stack: [String] = []
        for row in text[..<at.lowerBound].split(separator: "\n", omittingEmptySubsequences: false) {
            let directive = row.components(separatedBy: "//")[0].trimmingCharacters(in: .whitespaces)
            if directive.hasPrefix("#if ") {
                stack.append(String(directive.dropFirst(4)))
            } else if directive.hasPrefix("#elseif "), !stack.isEmpty {
                stack[stack.count - 1] = String(directive.dropFirst(8))
            } else if directive == "#else", let open = stack.popLast() {
                stack.append("!" + open)
            } else if directive == "#endif" {
                _ = stack.popLast()
            }
        }
        return stack
    }

    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    func testThePhonesMenuHasSettingsRightAfterTags() throws {
        let console = code(try appSource("Views/Console/ConsoleView.swift"))
        let menu = try slice(console, from: "private func sessionMenu(", to: ".orbitConfirmation(")
        let tags = try XCTUnwrap(menu.range(of: "OrbitMenuAction(l10n.t(OrbitL10n.Sessions.tagTagsEllipsis), systemImage: \"tag\""))
        let settings = try XCTUnwrap(menu.range(of: "OrbitMenuAction(l10n.t(OrbitL10n.Sessions.listSettingsEllipsis), systemImage: \"gearshape\")"))
        XCTAssertLessThan(tags.upperBound, settings.lowerBound)
        let between = String(menu[tags.upperBound..<settings.lowerBound])
        XCTAssertEqual(between.components(separatedBy: "OrbitMenuAction(").count, 1, "nothing between Tags… and Settings…")
        XCTAssertTrue(menu.contains("openSettings(session)"))
        XCTAssertEqual(SessionSettingsPanel.menuItem, "Settings…")
    }

    func testTheMacHeaderOpensTheColumnAndThePhoneTheSheet() throws {
        let console = code(try appSource("Views/Console/ConsoleView.swift"))
        // Settings… is an item of the session's ⋯ menu, which the iPhone's nav bar and the Mac's header both open
        // (docs/mocks/macos-web-alignment, session row "Header"); the Mac's window toolbar keeps none.
        let menu = try slice(console, from: "private func sessionMenu(", to: ".orbitConfirmation(")
        XCTAssertTrue(menu.contains("openSettings(session)"))
        let open = try slice(console, from: "private func openSettings(_ session: Session) {", to: "#endif")
        XCTAssertTrue(open.contains("appModel.toggleMacSessionSettings()"), "the Mac opens the column")
        XCTAssertEqual(try branches(of: "settingsSession = session\n", in: console), ["!os(macOS)"], "the sheet is the phone's")
        XCTAssertEqual(try branches(of: "private func sessionMenu(", in: console), [], "the menu is every platform's")
        let mac = try slice(console, from: "@ViewBuilder private var macHeader: some View {", to: "#endif")
        XCTAssertTrue(mac.contains("sessionMenu(session)"), "the Mac's header opens it")
        XCTAssertFalse(console.contains("ToolbarItem(placement: .primaryAction) {\n                if let session = appModel.session(id: sessionID), session.isLanding != true {"),
                       "no Settings… left in the Mac's window toolbar")
        // The iPhone reaches Rename… and Settings… exactly as before: its nav bar's ⋯ is this menu.
        let phone = try slice(console, from: "ToolbarItem(placement: .topBarTrailing) {", to: ".sessionRenameAlert(")
        XCTAssertEqual(try branches(of: "ToolbarItem(placement: .topBarTrailing) {", in: console), ["os(iOS)"])
        XCTAssertTrue(phone.contains("sessionMenu(session)"))
        XCTAssertTrue(menu.contains("OrbitMenuAction(l10n.t(OrbitL10n.Sessions.listRename), systemImage: \"pencil\")"))
        XCTAssertTrue(menu.contains("renaming = true"))
        XCTAssertTrue(menu.contains("appModel.renameInMacSessionSettings()"), "the Mac renames in the column's Name")
        XCTAssertEqual(console.components(separatedBy: ".sheet(item: $settingsSession)").count, 2, "one sheet")
        let sheet = try slice(console, from: ".sheet(item: $settingsSession)", to: ".environment(appModel)")
        XCTAssertTrue(sheet.contains("SessionSettingsSheet(sessionID: session.id,"))
        // The flags both platforms set are declared outside the iOS-only state.
        let declared = try XCTUnwrap(console.range(of: "@State private var settingsSession: Session?"))
        let renaming = try XCTUnwrap(console.range(of: "@State private var renaming = false"))
        let iosState = try XCTUnwrap(console.range(of: "#if os(iOS)\n    @Environment(\\.horizontalSizeClass) private var hSize"))
        XCTAssertLessThan(declared.lowerBound, iosState.lowerBound)
        XCTAssertLessThan(renaming.lowerBound, iosState.lowerBound)
        XCTAssertEqual(try branches(of: "@State private var renaming = false", in: console), [])
        // Presented outside the platform branches, so both get it.
        let tail = String(console[console.range(of: ".sheet(item: $settingsSession)")!.lowerBound...])
        let before = String(console[..<console.range(of: ".sheet(item: $settingsSession)")!.lowerBound])
        XCTAssertGreaterThan(before.components(separatedBy: "#endif").count, before.components(separatedBy: "#else").count - 1)
        XCTAssertFalse(tail.prefix(400).contains("#if"))
    }

    func testTheMacColumnTakesTheProjectColumnsSlot() throws {
        let main = code(try appSource("Views/MainView.swift"))
        XCTAssertTrue(main.contains("SessionSettingsColumn(sessionID: id)"))
        let docked = try XCTUnwrap(main.range(of: "} else if let id = dockedSettingsID {"))
        let project = try XCTUnwrap(main.range(of: "} else if openFilePreview == nil, let address = dockedProjectAddress {"))
        XCTAssertLessThan(docked.lowerBound, project.lowerBound, "one column at a time, the settings first")
        XCTAssertTrue(main.contains("model.closeMacSessionSettings()"), "Esc and a click off the floating column close it")
        let model = code(try appSource("AppModel.swift"))
        let address = try slice(model, from: "var macProjectColumnAddress: SessionProjectAddress? {", to: "}")
        XCTAssertTrue(address.contains("macSessionSettingsID == nil"), "the project column steps aside, folded state kept")
        let toggle = try slice(model, from: "func toggleMacProjectColumn(", to: "nav.enterProjectSessions(")
        XCTAssertTrue(toggle.contains("closeMacSessionSettings()"), "the Project sessions button takes the slot back")
        let navDidSet = try slice(model, from: "var nav = NavState() {", to: "var selectedSection: AppSection {")
        XCTAssertTrue(navDidSet.contains("closeMacSessionSettings()"), "switching sessions closes the settings column")
        let sheet = code(try appSource("Views/SessionSettingsSheet.swift"))
        let column = try slice(sheet, from: "struct SessionSettingsColumn: View {", to: "private struct SessionSettingsColumnBody")
        XCTAssertTrue(column.contains("words.columnTitle"))
        XCTAssertTrue(column.contains(".id(sessionID)"), "a new model for each session the column follows")
        XCTAssertTrue(sheet.contains("if column { SessionNameField(sessionID: sessionID) }"), "the Name comes first")
        XCTAssertTrue(sheet.contains("columnVariables(settings)"), "variables are edited in place")
    }

    func testTheSheetHoldsTheFourGroupsAndTheVariablesPage() throws {
        let sheet = code(try appSource("Views/SessionSettingsSheet.swift"))
        let form = try slice(sheet, from: "Form {", to: ".formStyle(.grouped)")
        let order = ["sessionSection", "environmentSection", "notificationsSection", "infoSection"]
        let positions = order.map { form.range(of: $0)?.lowerBound }
        XCTAssertFalse(positions.contains(nil), "every group is in the form")
        XCTAssertEqual(positions.compactMap { $0 }, positions.compactMap { $0 }.sorted(), "in the board's order")
        XCTAssertTrue(sheet.contains("Button(words.done) { dismiss() }"))
        XCTAssertTrue(sheet.contains("NavigationLink(value: SessionSettingsRoute.variables)"))
        XCTAssertTrue(sheet.contains("SessionVariablesPage(model: model)"))
        let page = try slice(sheet, from: "struct SessionVariablesPage: View {", to: "struct VariableEdit")
        XCTAssertTrue(page.contains(".onDelete {"), "swipe left deletes a session variable")
        XCTAssertTrue(page.contains("SessionSettingsPanel.workspaceRows(settings)"))
        XCTAssertTrue(page.contains("SessionRestartBanner(model: model)"))
        // Nothing the composer offers.
        for composer in ["permissionMode", "fastMode", ".effort", "model:" + " session.model"] {
            XCTAssertFalse(sheet.contains(composer), "\(composer) belongs to the composer")
        }
    }

    func testBothSettingsSurfacesRefreshMachineTargetsWhenSessionUpdates() throws {
        let sheet = code(try appSource("Views/SessionSettingsSheet.swift"))
        XCTAssertTrue(sheet.contains("SessionSettingsForm(model: model, column: false)"))
        XCTAssertTrue(sheet.contains("SessionSettingsForm(model: model, column: true)"))
        XCTAssertTrue(sheet.contains("model.observeSession(sessionSignal)"))
        XCTAssertTrue(sheet.contains(".onChange(of: sessionSignal)"))
        XCTAssertTrue(sheet.contains("model.handleSessionSignalChange("))

        let appModel = code(try appSource("AppModel.swift"))
        XCTAssertTrue(appModel.contains("noteSessionUpdated(ev.sessionId)"))
        XCTAssertTrue(appModel.contains("sessionUpdateRevisions[id] = (sessionUpdateRevisions[id] ?? 0) &+ 1"))
    }
}
