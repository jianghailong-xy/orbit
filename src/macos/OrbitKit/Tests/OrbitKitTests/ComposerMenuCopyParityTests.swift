import Foundation
import XCTest
@testable import OrbitKit

/// The composer's `+` menu says the same words in the same top-to-bottom order on both ends, and
/// this is the tripwire that keeps it doing so.
///
/// The web composer (`WorkspaceView.tsx`'s `menu.items`) and the native one (`ComposerAddMenu.rows`
/// rendered by `ComposerView.swift`'s `addMenu` on both macOS and iOS) draw the same items in the
/// same top-to-bottom order: `File`, `Image`, optional `Drive`, divider, `Shell`, `Skill`,
/// `Command`. Nothing in a build catches a label or order changed at one end only — the Swift
/// client and the browser bundle share no compiler — so this check reads the web source and
/// compares it against `ComposerAddMenu` and `ComposerView.swift`.
final class ComposerMenuCopyParityTests: XCTestCase {

    private static let webComposer = "src/web/src/components/WorkspaceView.tsx"
    private static let nativeComposer = "src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift"

    /// The shared items in top-to-bottom order, spelled the way the web's `menu.items` keys spell them.
    private static let orderedKeys = ["file", "image", "drive", "divider", "shell", "skill", "command"]

    /// The two that hand the runner a file.
    private static let attachKeys = ["file", "image"]

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case missing(String)
        case unparsed(String)

        var description: String {
            switch self {
            case .noRepo:
                return "\(ComposerMenuCopyParityTests.webComposer) was not found above this test "
                    + "file. The web composer is one half of a pair; if it moved, move this check "
                    + "with it rather than deleting it."
            case .missing(let relative):
                return "\(relative) was not found. The composer's `+` menu is written at both ends; "
                    + "if one moved, move this check with it rather than deleting it."
            case .unparsed(let what):
                return "the composer menu could not be read out of the source: \(what). Fix the "
                    + "parse — a check that cannot read its subject reports green on nothing."
            }
        }
    }

    /// The repo root, found by walking up from this file until the web composer is under foot.
    /// Not a fixed number of `..` hops: the depth of this file is not the thing being asserted.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(
                atPath: dir.appendingPathComponent(Self.webComposer).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`, for the reason in the type's note above.
        throw ParityError.noRepo
    }

    private func source(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw ParityError.missing(relative)
        }
        return try String(contentsOf: url, encoding: .utf8)
    }

    // MARK: reading the web end

    /// Each web menu item's own source, keyed by the item's key. An item is read from its `key:`
    /// line to its closing `},` — the one two spaces left of the `key:`, wherever the JSX around
    /// the menu happens to indent it; an item that no longer ends that way fails the parse rather
    /// than quietly matching nothing.
    private func webItems(_ keys: [String]) throws -> [String: Substring] {
        let source = try source(Self.webComposer)
        var items: [String: Substring] = [:]
        for key in keys {
            let marker = "key: '\(key)',"
            let hits = source.components(separatedBy: marker).count - 1
            guard hits == 1, let start = source.range(of: marker) else {
                throw ParityError.unparsed(
                    "the web composer has \(hits) `menu.items` entries keyed '\(key)'")
            }
            let lineStart = source[..<start.lowerBound].lastIndex(of: "\n")
                .map { source.index(after: $0) } ?? source.startIndex
            let indent = source[lineStart..<start.lowerBound]
            guard indent.count >= 2, indent.allSatisfy({ $0 == " " }) else {
                throw ParityError.unparsed("the web item '\(key)' does not open its own line")
            }
            let closer = "\n" + String(repeating: " ", count: indent.count - 2) + "},"
            guard let end = source.range(of: closer, range: start.upperBound..<source.endIndex)
            else {
                throw ParityError.unparsed("the web item '\(key)' has no `\(closer.debugDescription)`")
            }
            items[key] = source[start.upperBound..<end.lowerBound]
        }
        return items
    }

    /// Every single-quoted string in each item's `label:` expression, in order. The web writes its
    /// labels inline (no constant to anchor on), so the quoted literals are the contract.
    private func webLabels(_ keys: [String]) throws -> [String: [String]] {
        var labels: [String: [String]] = [:]
        for (key, item) in try webItems(keys) {
            guard let label = item.range(of: "label:") else {
                throw ParityError.unparsed("the web item '\(key)' has no `label:`")
            }
            labels[key] = quotedLiterals(in: item[label.upperBound...])
        }
        return labels
    }

    private func quotedLiterals(in text: Substring) -> [String] {
        var literals: [String] = []
        var rest = text
        while let open = rest.firstIndex(of: "'") {
            let after = rest[rest.index(after: open)...]
            guard let close = after.firstIndex(of: "'") else { break }
            literals.append(String(after[after.startIndex..<close]))
            rest = after[after.index(after: close)...]
        }
        return literals
    }

    // MARK: order, copy, icons and gating

    /// Both ends draw the same actions in the same top-to-bottom order under the same words.
    func testTheMenuMatchesWebOrderAndCopy() throws {
        let web = try source(Self.webComposer)
        guard let menuStart = web.range(of: "popupClassName=\"composer-attach-menu\""),
              let menuEnd = web.range(of: "aria-label=\"Add attachment\"", range: menuStart.upperBound..<web.endIndex)
        else {
            throw ParityError.unparsed("the web composer has no `composer-attach-menu` block")
        }
        let attachMenu = web[menuStart.upperBound..<menuEnd.lowerBound]
        let positions = try Self.orderedKeys.map { key -> String.Index in
            let marker = "key: '\(key)',"
            guard let range = attachMenu.range(of: marker) else {
                throw ParityError.unparsed("the web composer `+` menu has no `\(marker)`")
            }
            return range.lowerBound
        }
        XCTAssertEqual(positions, positions.sorted(),
                       "the web composer's `+` menu order changed from \(Self.orderedKeys)")

        let rows = ComposerAddMenu.rows(driveShown: true)
        XCTAssertEqual(rows.map(\.kind), [.file, .image, .drive, .separator, .shell, .skill, .command])
        XCTAssertEqual(rows.map { $0.kind == .separator ? "─" : $0.title },
                       ["File", "Image", "Drive", "─", "Shell", "Skill", "Command"])

        let actionKeys = Self.orderedKeys.filter { $0 != "divider" }
        let labels = try webLabels(actionKeys)
        let actionRows = rows.filter { $0.kind != .separator }
        for (key, row) in zip(actionKeys, actionRows) {
            let literals = labels[key] ?? []
            XCTAssertTrue(
                literals.contains(row.title),
                "the web composer's '\(key)' item says \(literals) where ComposerAddMenu says "
                    + "\(row.title.debugDescription)")
            XCTAssertFalse(row.systemImage.isEmpty, "row '\(key)' must carry an SF Symbol icon")
        }

        // Shell's unavailable copy matches the web's exact wording too.
        let blocked = ComposerAddMenu.rows(driveShown: false, shellUnavailable: true)
        XCTAssertEqual(blocked.map { $0.kind == .separator ? "─" : $0.title },
                       ["File", "Image", "─", "Shell (session unavailable)", "Skill", "Command"])
        let blockedShell = try XCTUnwrap(blocked.first { $0.kind == .shell })
        XCTAssertTrue(blockedShell.disabled)
        XCTAssertTrue((labels["shell"] ?? []).contains(blockedShell.title),
                      "unavailable Shell copy drifted from the web composer's '\(labels["shell"] ?? [])'")
    }

    /// The attach items read one word and nothing else, and are offered unconditionally — even
    /// while Shell, Skill and Command are disabled.
    func testTheAttachItemsCarryOneWordAndNoGate() throws {
        let labels = try webLabels(Self.attachKeys)
        let items = try webItems(Self.attachKeys)
        let gated = ComposerAddMenu.rows(
            driveShown: true,
            pasteImageShown: true,
            shellUnavailable: true,
            skillsEnabled: false,
            commandsEnabled: false
        )

        for key in Self.attachKeys {
            let row = try XCTUnwrap(gated.first { $0.kind.rawValue == key })
            XCTAssertEqual(labels[key], [row.title],
                           "the web composer's '\(key)' item labels itself \(labels[key] ?? []) rather than \(row.title.debugDescription)")
            XCTAssertFalse((items[key] ?? "").contains("disabled"),
                           "the web composer gates its '\(key)' item again")
            XCTAssertFalse(row.disabled, "ComposerAddMenu must never gate '\(key)'")
        }
        XCTAssertFalse(try XCTUnwrap(gated.first { $0.kind == .drive }).disabled)
        XCTAssertFalse(try XCTUnwrap(gated.first { $0.kind == .pasteImage }).disabled)
        XCTAssertTrue(try XCTUnwrap(gated.first { $0.kind == .shell }).disabled)
        XCTAssertTrue(try XCTUnwrap(gated.first { $0.kind == .skill }).disabled)
        XCTAssertTrue(try XCTUnwrap(gated.first { $0.kind == .command }).disabled)
    }

    /// ComposerView wires the shared menu on both macOS (`OrbitMenu` with icons and the Drive
    /// picker popover) and iOS (with `.menuOrder(.fixed)` and `DrivePickerSheet`).
    func testComposerViewWiresAddMenuWithIconsAndDriveOnMacOS() throws {
        let native = try source(Self.nativeComposer)
            .split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")

        XCTAssertTrue(native.contains("ComposerAddMenu.rows("))
        XCTAssertTrue(native.contains("driveShown: app.drive?.shown == true"))
        XCTAssertTrue(native.contains("shellUnavailable: console.availability == .blocked"))
        XCTAssertTrue(native.contains("OrbitMenu(side: .top, align: .leading, minWidth: 180)"))
        XCTAssertTrue(native.contains("OrbitMenuAction(row.title, systemImage: row.systemImage, disabled: row.disabled)"))
        XCTAssertTrue(native.contains("DrivePickerPopover(project: sessionProjectForDrivePicker"))
        XCTAssertTrue(native.contains("DrivePickerSheet(project: sessionProjectForDrivePicker, pick: insertDrivePaths)"))
        XCTAssertTrue(native.contains(".menuOrder(.fixed)"))
    }
    // MARK: the model menu's Provider level (boards iOS 4 ④⑤, iOS 5)

    /// The Provider level groups a session's credentials by where they come from, under the web's
    /// headings, and says what became of a key its engine no longer lists in the web's words. Read off
    /// OrbitKit's own answers (`SessionProviderChoices.menuGroups`, `keyGone`, `subscriptionOnlyNote`), so
    /// a heading re-worded at one end reddens here.
    func testTheProviderLevelSaysWhatTheWebsSays() throws {
        let web = try source(Self.webComposer)
        func says(_ piece: String) {
            XCTAssertTrue(web.contains(piece), "the web composer no longer says `\(piece)`")
        }
        let login = ProviderChoice(slug: "claude", label: "Default", kind: .login, brandKey: "anthropic", modelLabel: "Opus 5")
        let pool = ProviderChoice(slug: "pool", label: "Claude accounts", kind: .pool, brandKey: "anthropic", modelLabel: "Opus 5")
        let key = ProviderChoice(slug: "deepseek", label: "DeepSeek", kind: .key, brandKey: "deepseek", modelLabel: "DeepSeek V4 Pro")
        let groups = SessionProviderChoices.menuGroups([login, pool, key], listed: true, runnerName: "hpc")
        XCTAssertEqual(groups.map(\.title), ["Signed in on hpc", "Account pools", "API keys"])
        says("? `Signed in on ${runnerLabel}` : `On ${runnerLabel}`")
        says("...providerGroup('pools', 'Account pools', listedChoices.filter((c) => c.kind === 'pool')),")
        says("...providerGroup('keys', 'API keys', listedChoices.filter((c) => c.kind === 'key')),")
        // OpenCode's own configuration is "on" the machine rather than signed in there.
        let own = ProviderChoice(slug: "opencode", label: "OpenCode's own sign-in", kind: .opencode, brandKey: nil,
                                 modelLabel: "Managed by OpenCode")
        XCTAssertEqual(SessionProviderChoices.menuGroups([own, key], listed: true, runnerName: "hpc").first?.title, "On hpc")
        // The session's own key, when its engine no longer lists it, leads under its own heading.
        let gone = ProviderChoice(slug: "gone", label: "gone", kind: .key, brandKey: nil, modelLabel: "")
        XCTAssertEqual(SessionProviderChoices.menuGroups([gone, key], listed: false, runnerName: "hpc").map(\.title),
                       ["This session's key", "API keys"])
        says("label: \"This session's key\", children: [sessionKeyRow(providerSwitchChoices[0])]")
        // What became of it: turned off, or deleted.
        let deleted = SessionProviderChoices.KeyGone.deleted
        let off = SessionProviderChoices.KeyGone.turnedOff(providerID: "p1")
        says("return row.enabled ? null : { status: '\(off.status)', href: `/settings/providers/keys/${encodeId(row.id)}` };")
        says("return shownProvider === AgentProvider.DSH ? null : { status: '\(deleted.status)' };")
        says("{shownKeyGone.status === 'Key deleted' ? '\(deleted.rowStatus)' : shownKeyGone.status}")
        XCTAssertEqual(off.rowStatus, off.status)
        // What the Provider row says it is on.
        says("? 'Automatic'")
        says("? '\(SessionProviderChoices.providerValue(own, provider: "opencode", automatic: false, accountLabel: nil))'")
        // A subscription token's absence under OpenCode, said rather than left to be wondered about.
        let max = ConfiguredProvider(slug: "claude-max", label: "Claude Max", runtime: "claude", engines: ["claude"])
        XCTAssertEqual(SessionProviderChoices.subscriptionOnlyNote(engine: "opencode", configured: [max]),
                       "Claude Max isn’t here: a subscription token runs on Claude Code only.")
        XCTAssertNil(SessionProviderChoices.subscriptionOnlyNote(engine: "claude", configured: [max]))
        says("{subscriptionOnly.map((p) => p.label).join(', ')} {subscriptionOnly.length === 1 ? 'isn’t' : 'aren’t'} here: a")
        says("subscription token runs on Claude Code only.")
        // The menu's title is the session's own engine, never "A → B".
        says("const engineTitle = useMemo(() => engineTitleFor(shownEngine), [shownEngine]);")
        let native = try source(Self.nativeComposer)
        XCTAssertTrue(native.contains("SessionProviderChoices.engineTitle(console.engine)"))
        XCTAssertFalse(native.contains("nextProvider:"), "the title no longer says where a held pick goes")
    }
}
