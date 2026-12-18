import Foundation
import XCTest
@testable import OrbitKit

/// Antigravity `.agents/hooks.json` trust card (`orbit_agy_hooks_trust`): preview parsing,
/// matcher-words / short-sha helpers, remember-rule / decision-request invariants, copy parity
/// against `src/shared/src/agyHookTrust.ts`, and SwiftUI card wiring.
final class AgyHooksTrustCardCopyParityTests: XCTestCase {

    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) wasn't found above this test. If it moved, point this check at its new home — "
                + "don't delete the check."
        }
    }

    private func source(_ path: String) throws -> String {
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

    private func json(_ s: String) -> JSONValue {
        try! JSONDecoder().decode(JSONValue.self, from: Data(s.utf8))
    }

    private func slice(_ text: String, from start: String, to end: String? = nil) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        guard let end else { return String(text[lower.lowerBound...]) }
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    // MARK: preview parsing

    func testPreviewParsesTheServerInput() throws {
        let fileSha = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90"
        let exeSha = "99887766554433221100ffeeddccbbaa99887766554433221100ffeeddccbbaa"
        let input = json(#"""
            {
              "path": "/home/orbit/eric/.agents/hooks.json",
              "sha256": "\#(fileSha)",
              "content": "{\"hooks\":[]}\n",
              "hooks": [
                {
                  "group": "rico",
                  "matcher": "delegate|session_create",
                  "command": "/home/orbit/.local/bin/rico-guard-agy --strict",
                  "timeoutSeconds": 10
                },
                {
                  "group": "audit",
                  "matcher": "",
                  "command": "/usr/local/bin/audit-hook"
                }
              ],
              "executables": [
                {
                  "path": "/home/orbit/.local/bin/rico-guard-agy",
                  "sha256": "\#(exeSha)"
                }
              ],
              "runnerId": "11111111-2222-3333-4444-555555555555",
              "runnerName": "instance-1"
            }
            """#)

        let preview = try XCTUnwrap(
            Approvals.agyHooksTrustPreview(toolName: "orbit_agy_hooks_trust", from: input))
        XCTAssertEqual(preview.path, "/home/orbit/eric/.agents/hooks.json")
        XCTAssertEqual(preview.sha256, fileSha)
        XCTAssertEqual(preview.shortSha, "a1b2…8f90")
        XCTAssertEqual(preview.content, "{\"hooks\":[]}\n")
        XCTAssertEqual(preview.lead, "/home/orbit/eric/.agents/hooks.json runs these before the session's tool calls:")
        XCTAssertEqual(preview.fileCaption, "/home/orbit/eric/.agents/hooks.json · sha256 a1b2…8f90")
        XCTAssertEqual(preview.runnerId, "11111111-2222-3333-4444-555555555555")
        XCTAssertEqual(preview.runnerName, "instance-1")
        XCTAssertFalse(preview.bypassUnavailable)

        XCTAssertEqual(preview.hooks.count, 2)
        XCTAssertEqual(preview.hooks[0].group, "rico")
        XCTAssertEqual(preview.hooks[0].matcher, "delegate|session_create")
        XCTAssertEqual(preview.hooks[0].command, "/home/orbit/.local/bin/rico-guard-agy --strict")
        XCTAssertEqual(preview.hooks[0].timeoutSeconds, 10)
        XCTAssertEqual(preview.hooks[0].caption, "Before delegate and session_create calls · timeout 10s")

        XCTAssertEqual(preview.hooks[1].group, "audit")
        XCTAssertEqual(preview.hooks[1].matcher, "")
        XCTAssertEqual(preview.hooks[1].command, "/usr/local/bin/audit-hook")
        XCTAssertNil(preview.hooks[1].timeoutSeconds)
        XCTAssertEqual(preview.hooks[1].caption, "Before every tool call")

        XCTAssertEqual(preview.executables, [
            .init(id: 0, path: "/home/orbit/.local/bin/rico-guard-agy", sha256: exeSha),
        ])
        XCTAssertEqual(preview.executables[0].shortSha, "9988…bbaa")

        XCTAssertNil(Approvals.agyHooksTrustPreview(toolName: "Bash", from: input))

        let rootRunner = try XCTUnwrap(
            Approvals.agyHooksTrustPreview(toolName: "orbit_agy_hooks_trust",
                                           from: json(#"{"path":"/root/.agents/hooks.json","bypassUnavailable":true}"#)))
        XCTAssertTrue(rootRunner.bypassUnavailable)
    }

    // MARK: matcher words & short sha

    func testMatcherWordsCoverEmptyOneNameListAndPattern() {
        // Empty / wildcard
        XCTAssertEqual(Approvals.agyHookMatcherWords(""), "every tool call")
        XCTAssertEqual(Approvals.agyHookMatcherWords("   "), "every tool call")
        XCTAssertEqual(Approvals.agyHookMatcherWords("*"), "every tool call")
        XCTAssertEqual(Approvals.agyHookMatcherWords(".*"), "every tool call")

        // One name
        XCTAssertEqual(Approvals.agyHookMatcherWords("delegate"), "delegate calls")
        XCTAssertEqual(Approvals.agyHookMatcherWords(" mcp:tool-1.0 "), "mcp:tool-1.0 calls")

        // List of names
        XCTAssertEqual(Approvals.agyHookMatcherWords("delegate|session_create"),
                       "delegate and session_create calls")
        XCTAssertEqual(Approvals.agyHookMatcherWords("a | b | c"), "a, b and c calls")

        // Pattern
        XCTAssertEqual(Approvals.agyHookMatcherWords("^mcp__.*"), "tool calls matching ^mcp__.*")
        XCTAssertEqual(Approvals.agyHookMatcherWords("delegate|"), "tool calls matching delegate|")
        XCTAssertEqual(Approvals.agyHookMatcherWords("Bash(git *)"), "tool calls matching Bash(git *)")
    }

    func testShortSha256TruncatesOnlyAboveTwelveCharacters() {
        XCTAssertEqual(
            Approvals.shortSha256("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"),
            "0123…cdef")
        XCTAssertEqual(Approvals.shortSha256("0123456789ab"), "0123456789ab")
        XCTAssertEqual(Approvals.shortSha256("0123456789abc"), "0123…9abc")
        XCTAssertEqual(Approvals.shortSha256(""), "")
    }

    // MARK: remember rules, composer decline, and useBypass body

    func testToolCannotBeRememberedAndDoesNotUseComposerDecline() {
        XCTAssertTrue(Approvals.isAgyHooksTrust(toolName: "orbit_agy_hooks_trust"))
        XCTAssertFalse(Approvals.isAgyHooksTrust(toolName: "Bash"))
        XCTAssertEqual(Approvals.kind(toolName: "orbit_agy_hooks_trust"), .tool)
        XCTAssertEqual(Approvals.rememberRules(toolName: "orbit_agy_hooks_trust", input: json("{}")), [])
        XCTAssertFalse(Approvals.isOrbitAsk(toolName: "orbit_agy_hooks_trust"),
                       "must not enter the composer-decline / Chat about this flow")
    }

    func testUseBypassSendsDenyWithUseBypassAndOtherDecisionsOmitIt() throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        func wire(_ request: ApprovalDecisionRequest) throws -> String {
            String(decoding: try encoder.encode(request), as: UTF8.self)
        }

        XCTAssertEqual(try wire(Approvals.agyHooksTrustUseBypassRequest),
                       #"{"behavior":"deny","useBypass":true}"#)
        XCTAssertEqual(try wire(ApprovalDecisionRequest(behavior: .allow)),
                       #"{"behavior":"allow"}"#)
        XCTAssertEqual(try wire(ApprovalDecisionRequest(behavior: .deny)),
                       #"{"behavior":"deny"}"#)
    }

    // MARK: copy parity with src/shared/src/agyHookTrust.ts

    func testCopyStringsMatchSharedTypeScriptSource() throws {
        let shared = try source("src/shared/src/agyHookTrust.ts")
            .replacingOccurrences(of: "['`]\\s*\\+\\s*\\n?\\s*['`]", with: "", options: .regularExpression)

        for (what, needle) in [
            ("tool name", "'\(Approvals.agyHooksTrustToolName)'"),
            ("title", "'\(Approvals.agyHooksTrustTitle)'"),
            ("lead", "`\(Approvals.agyHooksTrustLead("${path}"))`"),
            ("before", "`Before ${agyHookMatcherWords(matcher)}`"),
            ("timeout", "`timeout ${seconds}s`"),
            ("every tool call", "'\(Approvals.agyHookMatcherWords(""))'"),
            ("pinned", "'\(Approvals.agyHooksTrustPinned)'"),
            ("trust", "'\(Approvals.agyHooksTrustTrust)'"),
            ("openFile", "'\(Approvals.agyHooksTrustOpenFile)'"),
            ("hideFile", "'\(Approvals.agyHooksTrustHideFile)'"),
            ("useBypass", "'\(Approvals.agyHooksTrustUseBypass)'"),
            ("useBypassHint", "'\(Approvals.agyHooksTrustUseBypassHint)'"),
            ("bypassUnavailable", "'\(Approvals.agyHooksTrustBypassUnavailable)'"),
            ("footnote", "'\(Approvals.agyHooksTrustFootnote)'"),
            ("waiting", "'\(Approvals.agyHooksTrustWaiting)'"),
        ] {
            XCTAssertTrue(shared.contains(needle),
                          "\(what) drifted: no \(needle.debugDescription) in src/shared/src/agyHookTrust.ts")
        }
        XCTAssertEqual(Approvals.agyHooksTrustBefore("delegate"), "Before delegate calls")
        XCTAssertEqual(Approvals.agyHooksTrustTimeout(10), "timeout 10s")
    }

    // MARK: SwiftUI & ConsoleModel wiring

    func testCardWiringAndActionOrder() throws {
        let cards = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalCards.swift")
        XCTAssertTrue(cards.contains("Approvals.agyHooksTrustPreview(toolName: approval.toolName ?? \"\", from: $0)"))
        XCTAssertTrue(cards.contains("AgyHooksTrustCard(console: console, approval: approval, preview: agyHooksTrust)"))

        let card = try slice(cards, from: "private struct AgyHooksTrustCard: View {",
                             to: "/// One consequence line of a restructure")
        for wire in [
            "Approvals.agyHooksTrustTitle",
            "preview.lead",
            "hook.caption",
            "hook.command",
            "Approvals.agyHooksTrustPinned",
            "executable.path",
            "sha256 \\(executable.shortSha)",
            "Approvals.agyHooksTrustFootnote",
            "Approvals.agyHooksTrustTrust",
            "Approvals.agyHooksTrustOpenFile",
            "Approvals.agyHooksTrustHideFile",
            "Approvals.agyHooksTrustUseBypass",
            "Approvals.agyHooksTrustUseBypassHint",
            "Approvals.agyHooksTrustBypassUnavailable",
            "preview.bypassUnavailable",
            ".disabled(!answerable || preview.bypassUnavailable)",
            "Approvals.agyHooksTrustWaiting",
            "preview.fileCaption",
            "preview.content",
            "decide(console, approval, .allow)",
            "decide(console, approval, .deny, useBypass: true)",
        ] {
            XCTAssertTrue(card.contains(wire), "AgyHooksTrustCard is missing \(wire.debugDescription)")
        }

        // Exact button order: Review and trust -> Open/Hide file -> Use Bypass for this session.
        let trustPos = try XCTUnwrap(card.range(of: "Approvals.agyHooksTrustTrust")?.lowerBound)
        let openPos = try XCTUnwrap(card.range(of: "Approvals.agyHooksTrustOpenFile")?.lowerBound)
        let bypassPos = try XCTUnwrap(card.range(of: "Approvals.agyHooksTrustUseBypass")?.lowerBound)
        XCTAssertTrue(trustPos < openPos && openPos < bypassPos, "buttons must be in order")

        // No keyboard shortcut approves this card, and no Reject / Always allow / Chat about this.
        XCTAssertFalse(card.contains("keyboardShortcut"), "no keyboard shortcut may approve this card")
        XCTAssertFalse(card.contains("rememberRules"), "must not offer Always allow")
        XCTAssertFalse(card.contains("chatAction"), "must not offer Chat about this")
        XCTAssertFalse(card.contains("startDeclineReply"), "must not use composer decline")

        let console = try source("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift")
        XCTAssertTrue(console.contains("? Approvals.agyHooksTrustUseBypassRequest"))
    }
}
