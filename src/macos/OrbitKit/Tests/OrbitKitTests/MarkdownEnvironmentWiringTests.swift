import Foundation
import XCTest

/// Guards `MarkdownView` and the subviews it renders against trapping when shown outside a console.
///
/// `MarkdownView` is embedded in `TaskDetailView` (`FoldableMarkdown`), `ProjectDetailView`,
/// Drive previews, and review sheets where `AttachmentImageStore` is not injected into the SwiftUI
/// environment. A non-optional `@Environment(AttachmentImageStore.self)` (or `@Environment(AppModel.self)`)
/// inside any view reachable from `MarkdownView` triggers SwiftUI's fatal `EnvironmentValues.subscript`
/// trap as soon as a task description, comment, or project goal contains an image or file link.
final class MarkdownEnvironmentWiringTests: XCTestCase {

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("Missing \(relative)")
        throw NSError(domain: "MarkdownEnvironmentWiringTests", code: 1)
    }

    private func section(_ source: String, from: String, to: String) throws -> String {
        let start = try XCTUnwrap(source.range(of: from), "missing `\(from)`")
        let end = try XCTUnwrap(source.range(of: to, range: start.upperBound..<source.endIndex),
                                "missing `\(to)`")
        return String(source[start.lowerBound..<end.lowerBound])
    }

    private func nonOptionalObjectEnvironments(in text: String) -> [String] {
        text.split(separator: "\n", omittingEmptySubsequences: false).compactMap { rawLine in
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            guard line.hasPrefix("@Environment("),
                  !line.hasPrefix("@Environment(\\.") else { return nil }
            // An optional `@Environment(Foo.self) private var foo: Foo?` ends with `?` (or has `?` before `//`).
            let code = line.components(separatedBy: "//").first?.trimmingCharacters(in: .whitespaces) ?? line
            return code.hasSuffix("?") ? nil : line
        }
    }

    func testMarkdownViewNeverRequiresNonOptionalEnvironmentObjects() throws {
        let markdown = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/MarkdownView.swift")
        let offenders = nonOptionalObjectEnvironments(in: markdown)
        XCTAssertTrue(offenders.isEmpty,
                      "MarkdownView.swift must only read optional @Environment object types so it cannot trap outside ConsoleView: \(offenders)")
    }

    func testMarkdownAttachmentViewsFallBackToAppConsoleRegistry() throws {
        let markdown = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/MarkdownView.swift")
        let imageView = try section(markdown, from: "private struct MarkdownImageView: View",
                                    to: "private struct MarkdownFileLinkView: View")
        let fileView = try section(markdown, from: "private struct MarkdownFileLinkView: View",
                                   to: "struct AttachmentFolderCard: View")
        let folderView = try section(markdown, from: "struct AttachmentFolderCard: View",
                                     to: "/// Inline-only Markdown")

        for (name, body) in [("MarkdownImageView", imageView),
                             ("MarkdownFileLinkView", fileView),
                             ("AttachmentFolderCard", folderView)] {
            XCTAssertTrue(body.contains("envStore ?? app?.consoleRegistry?.attachments"),
                          "\(name) must prefer an injected AttachmentImageStore and fall back to AppModel.consoleRegistry?.attachments")
        }

        let selectable = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/SelectableText.swift")
        XCTAssertTrue(selectable.contains("attachments ?? app?.consoleRegistry?.attachments"),
                      "SelectableText must fall back to AppModel.consoleRegistry?.attachments so inline attachment links open outside ConsoleView")
    }

    func testSettingsLinkCardViewReadsOptionalAppModel() throws {
        let settings = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsChangeViews.swift")
        let card = try section(settings, from: "struct SettingsLinkCardView: View",
                               to: "struct SettingChangedLineView: View")
        XCTAssertTrue(nonOptionalObjectEnvironments(in: card).isEmpty,
                      "SettingsLinkCardView is rendered by MarkdownView and must read AppModel optionally")
    }
}
