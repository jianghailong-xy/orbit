import Foundation
import XCTest

/// Guards that macOS menus that display providers and engines carry their brand icons (web parity
/// with `WorkspaceView.tsx` and `TaskDetailPanel.tsx`), while keeping iOS menus icon-free so iOS 26
/// does not reserve a leading icon column across every row.
final class MacProviderMenuIconWiringTests: XCTestCase {

    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "MacProviderMenuIconWiringTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "Could not locate repository root"])
    }

    private func source(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        return try String(contentsOf: url, encoding: .utf8)
    }

    private func slice(_ text: String, from start: String, to end: String) throws -> Substring {
        guard let lo = text.range(of: start) else {
            throw NSError(domain: "MacProviderMenuIconWiringTests", code: 2,
                          userInfo: [NSLocalizedDescriptionKey: "Missing start marker: \(start)"])
        }
        guard let hi = text.range(of: end, range: lo.upperBound..<text.endIndex) else {
            throw NSError(domain: "MacProviderMenuIconWiringTests", code: 3,
                          userInfo: [NSLocalizedDescriptionKey: "Missing end marker: \(end)"])
        }
        return text[lo.lowerBound..<hi.lowerBound]
    }

    func testBrandMarksProvidesMacOSMenuIconsAndGrok() throws {
        let marks = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/BrandMarks.swift")
        XCTAssertTrue(marks.contains("case \"grok\", \"xai\":"))
        XCTAssertTrue(marks.contains("static let grokMark"))
        XCTAssertTrue(marks.contains("case \"pi\":"))
        XCTAssertTrue(marks.contains("static let piMark"))
        XCTAssertTrue(marks.contains("enum ProviderMenuIcon"))
        XCTAssertTrue(marks.contains("static func tile("))
        XCTAssertTrue(marks.contains("static func engineTitleGlyph("))
        XCTAssertTrue(marks.contains("image.isTemplate = false"))
    }

    func testComposerMenuDrawsMacOSProviderAndEngineIcons() throws {
        let composer = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")

        let modelMenu = try slice(composer, from: "private var modelMenu: some View {", to: "private var modelDisplayName")
        XCTAssertTrue(modelMenu.contains("ProviderMenuIcon.engineTitleImage(engine: console.engine, label: engineTitleLabel)"),
                      "the model menu's engine title row must draw the engine's brand glyph on macOS")

        let providerItems = try slice(composer, from: "private func providerItems(", to: "private func engineAccountItems(")
        XCTAssertTrue(providerItems.contains("Toggle(isOn: Binding(get: { choice.slug == console.provider }"),
                      "selectable provider rows on macOS must use Toggle so NSMenuItem keeps both checkmark and icon")
        XCTAssertTrue(providerItems.contains("if forceMark || choice.kind == .pool || choice.kind == .key"),
                      "provider submenu icons must cover pools, keys, and forced session keys (web parity)")
        XCTAssertTrue(providerItems.contains("ProviderMenuIcon.tileImage(provider: choice.slug, brandKey: choice.brandKey, label: choice.label)"),
                      "provider submenu rows must draw the provider brand tile on macOS")
        XCTAssertTrue(providerItems.contains("macProviderRowLabel(choice, title: title, forceMark: true)"),
                      "sessionKeyItem must always draw its provider brand tile on macOS")
        XCTAssertTrue(providerItems.contains("accountRowLabel(words.name(choice), detail: choice.labelDetail.map(words.word), selected: selected)"),
                      "iOS must keep its icon-free accountRowLabel layout")
    }

    func testTaskDetailPickersDrawMacOSProviderAndEngineIcons() throws {
        let tasks = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/TasksView.swift")
        let enginePicker = try slice(tasks, from: "private func enginePicker(", to: "private func providerPicker(")
        XCTAssertTrue(enginePicker.contains("ProviderMenuIcon.tileImage(provider: engine, brandKey: SessionProviderChoices.enginePreset[engine]"),
                      "task engine picker must draw engine icons on macOS")

        let providerPicker = try slice(tasks, from: "private func providerPicker(", to: "private func modelPicker(")
        XCTAssertTrue(providerPicker.contains("ProviderMenuIcon.tileImage(provider: row.slug, brandKey: row.brandKey, label: row.label)"),
                      "task provider picker must draw pool and key icons on macOS")
    }
}
