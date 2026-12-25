import Foundation
import XCTest
@testable import OrbitKit

/// The Drive chat says on iOS and macOS what it says on the web via shared `drive.*` catalog keys
/// (both `en` and `zh-Hans`). A failure — never a skip — when a web lib or card diverges from the shared keys.
final class DriveChatCopyParityTests: XCTestCase {

    private static let chatLib = "src/web/src/lib/driveChat.ts"
    private static let changesLib = "src/web/src/lib/driveChanges.ts"
    private static let cards = "src/web/src/components/drive/DriveChangeCards.tsx"
    private static let shared = "src/shared/src/driveChat.ts"

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String { "\(file) was not found above this test file: if it moved, move this check with it." }
    }

    private func read(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) { return try String(contentsOf: candidate, encoding: .utf8) }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    /// `export const DRIVE_X = englishTranslator.t('drive.y');`, by name → catalog key.
    private func exportedKeys(_ source: String) -> [String: String] {
        let pattern = try! NSRegularExpression(pattern: #"export const (DRIVE_[A-Z_]+) = englishTranslator\.t\('(drive\.[a-zA-Z0-9]+)'\);"#)
        var found: [String: String] = [:]
        for match in pattern.matches(in: source, range: NSRange(source.startIndex..., in: source)) {
            let name = String(source[Range(match.range(at: 1), in: source)!])
            let key = String(source[Range(match.range(at: 2), in: source)!])
            found[name] = key
        }
        return found
    }

    func testEveryWebKeyIsMirroredInCatalogParity() throws {
        var web = exportedKeys(try read(Self.chatLib))
        web.merge(exportedKeys(try read(Self.changesLib))) { a, _ in a }
        XCTAssertFalse(web.isEmpty, "the web libs' catalog keys could not be read")
        for (name, key) in web {
            XCTAssertEqual(DriveChatCopy.webKeys[name], key, "\(name) uses a different catalog key than DriveChatCopy.webKeys")
            XCTAssertEqual(DriveChatCopy.web[name], OrbitL10n(.en).t(key))
            XCTAssertFalse(OrbitL10n(.zhHans).t(key).isEmpty, "zh-Hans missing for \(key)")
        }
        for name in DriveChatCopy.webKeys.keys {
            XCTAssertNotNil(web[name], "DriveChatCopy.webKeys names \(name), which the web libs no longer export")
        }
    }

    func testTheExamplesScopeAndSharedCopyUseSharedCatalogKeys() throws {
        let chat = try read(Self.chatLib)
        for key in [OrbitL10n.Drive.chatExample1, OrbitL10n.Drive.chatExample2, OrbitL10n.Drive.chatExample3] {
            XCTAssertTrue(chat.contains("'\(key)'"), "driveChat.ts no longer references \(key)")
        }
        XCTAssertEqual(DriveChatCopy.examples.count, 3)
        XCTAssertEqual(DriveChatCopy.examples(OrbitL10n(.zhHans)).count, 3)
        XCTAssertNotEqual(DriveChatCopy.examples(OrbitL10n(.en)), DriveChatCopy.examples(OrbitL10n(.zhHans)))

        for key in [OrbitL10n.Drive.chatScopeInFolder, OrbitL10n.Drive.chatScopeFilesSelected] {
            XCTAssertTrue(chat.contains("'\(key)'"), "driveChat.ts no longer references \(key)")
        }
        XCTAssertNil(DriveChatCopy.scope(folderName: "Drive", topLevel: true, selected: 0))
        XCTAssertEqual(DriveChatCopy.scope(folderName: "Scans", topLevel: false, selected: 1), "In Scans · 1 file selected")
        XCTAssertEqual(DriveChatCopy.scope(folderName: "Drive", topLevel: true, selected: 3), "3 files selected")
        XCTAssertEqual(DriveChatCopy.scope(folderName: nil, topLevel: false, selected: 2), "2 files selected")
        XCTAssertNil(DriveChatCopy.scope(folderName: nil, topLevel: false, selected: 0))
        XCTAssertEqual(
            DriveChatCopy.scope(folderName: "Scans", topLevel: false, selected: 2, l10n: OrbitL10n(.zhHans)),
            "在 Scans 中 · 已选 2 个文件"
        )

        let shared = try read(Self.shared)
        XCTAssertTrue(shared.contains("'\(OrbitL10n.Drive.chatFromDrive)'"), "shared driveChat.ts no longer uses \(OrbitL10n.Drive.chatFromDrive)")
        for (key, value) in DriveChatCopy.shared {
            XCTAssertTrue(shared.contains("\(key): '\(value)'"), "DRIVE_CHAT_COPY.\(key) is not \(value)")
        }
    }

    func testTheCardSentencesUseSharedCatalogKeysInBothLocales() throws {
        let changes = try read(Self.changesLib)
        for key in [
            OrbitL10n.Drive.changesDone,
            OrbitL10n.Drive.changesPending,
            OrbitL10n.Drive.changesMore,
            OrbitL10n.Drive.changesSkipped,
            OrbitL10n.Drive.fileCount,
            OrbitL10n.Drive.you,
            OrbitL10n.Drive.agentInSession,
            OrbitL10n.Drive.anAgent,
            OrbitL10n.Drive.anotherMachine,
            OrbitL10n.Drive.markNew,
            OrbitL10n.Drive.markMoved,
            OrbitL10n.Drive.markRenamed,
        ] {
            XCTAssertTrue(changes.contains("'\(key)'"), "driveChanges.ts no longer references \(key)")
        }
        XCTAssertTrue(changes.contains("export const DRIVE_CHANGES_PREVIEW = 4;"))
        for (kind, key) in DriveChatCopy.kindLabelKeys {
            XCTAssertTrue(changes.contains("\(kind): '\(key)'"), "driveChanges.ts maps \(kind) to a different key than \(key)")
        }

        let cards = try read(Self.cards)
        for key in [
            OrbitL10n.Drive.replaceAlreadyThere,
            OrbitL10n.Drive.replaceIncoming,
            OrbitL10n.Drive.replaceReplaced,
            OrbitL10n.Drive.replaceKeptBoth,
            OrbitL10n.Drive.replaceKeptBothSavedAs,
            OrbitL10n.Drive.replaceStale,
        ] {
            XCTAssertTrue(cards.contains("'\(key)'"), "DriveChangeCards.tsx no longer references \(key)")
        }

        XCTAssertEqual(DriveChatCopy.done(24), "Done · 24 changes")
        XCTAssertEqual(DriveChatCopy.pending(212), "212 changes waiting for Apply")
        XCTAssertEqual(DriveChatCopy.more(20), "and 20 more")
        XCTAssertEqual(DriveChatCopy.skipped(2), "2 left as they are")
        XCTAssertEqual(DriveChatCopy.done(24, l10n: OrbitL10n(.zhHans)), "已完成 · 24 项变更")
        XCTAssertEqual(DriveChatCopy.pending(212, l10n: OrbitL10n(.zhHans)), "212 项变更等待应用")
        XCTAssertEqual(DriveChatCopy.more(20, l10n: OrbitL10n(.zhHans)), "另有 20 项")
        XCTAssertEqual(DriveChatCopy.skipped(2, l10n: OrbitL10n(.zhHans)), "2 项保持原样")
        XCTAssertEqual(DriveChatLogic.preview, 4)
        XCTAssertEqual(DriveChatLogic.panelWidth, 400)
    }
}
