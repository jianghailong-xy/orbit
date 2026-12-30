import Foundation
import XCTest
@testable import OrbitKit

/// A workspace's machine rows (board docs/mocks/workspace-settings-redesign): rank, OS, providers and the one merged
/// status, and the words held to the web's `WorkspaceMachinesPanel.tsx`.
final class WorkspaceMachineRowTests: XCTestCase {
    func testProvidersAreNamedInWordsAndEverythingElseIsLeftOut() {
        let caps = ["codex-rate-limit-reset-v2", "provider:claude", "provider:dsh", "provider:opencode", "os:linux",
                    "provider:newone"]
        XCTAssertEqual(WorkspaceMachineRow.providers(caps), ["Claude", "DeepSeek Harness", "OpenCode", "Newone"])
        XCTAssertEqual(WorkspaceMachineRow.os(caps), "Linux")
        XCTAssertEqual(WorkspaceMachineRow.os(["os:darwin"]), "macOS")
        XCTAssertNil(WorkspaceMachineRow.os(["provider:claude"]))
    }

    func testOnlyAutoMachinesAreRanked() {
        XCTAssertEqual(WorkspaceMachineRow.ranks(["AUTO", "MANUAL", "AUTO"]), [1, nil, 2])
        XCTAssertEqual(WorkspaceMachineRow.ranks([]), [])
    }

    func testOneStatusFromPresenceAndClone() {
        typealias Row = WorkspaceMachineRow
        XCTAssertEqual(Row.status(online: true, presence: "Online", cloneState: "READY", clones: true),
                       .init(label: "Ready", tone: .ready))
        XCTAssertEqual(Row.status(online: false, presence: "Offline", cloneState: "FAILED", clones: true),
                       .init(label: "Offline", tone: .off))
        XCTAssertEqual(Row.status(online: true, presence: "Online", cloneState: "FAILED", clones: true),
                       .init(label: "Clone failed", tone: .error))
        XCTAssertEqual(Row.status(online: true, presence: "Online", cloneState: "CLONING", clones: true, progress: 40),
                       .init(label: "Cloning 40%", tone: .busy))
        XCTAssertEqual(Row.status(online: true, presence: "Online", cloneState: "CLONING", clones: true),
                       .init(label: "Cloning…", tone: .busy))
        XCTAssertEqual(Row.status(online: true, presence: "Online", cloneState: "PENDING", clones: true),
                       .init(label: "Waiting to clone", tone: .busy))
        // A local-folder workspace does not clone: its machine is Ready whatever the state says.
        XCTAssertEqual(Row.status(online: true, presence: "Online", cloneState: "FAILED", clones: false),
                       .init(label: "Ready", tone: .ready))
        // A managed runner says its own word in place of Online.
        XCTAssertEqual(Row.status(online: true, presence: "Ready", cloneState: nil, clones: true),
                       .init(label: "Ready", tone: .ready))
        XCTAssertEqual(Row.cloneFailure("permission denied"), "Couldn't clone: permission denied")
        XCTAssertEqual(Row.cloneFailure(nil), "Couldn't clone the repository.")
    }

    // MARK: held to the web's own words

    private func web() throws -> String {
        let relative = "src/web/src/components/settings/WorkspaceMachinesPanel.tsx"
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(relative) was not found above this test file")
        throw CocoaError(.fileNoSuchFile)
    }

    func testTheWordsAreTheWebs() throws {
        let web = try web()
        typealias Row = WorkspaceMachineRow
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        // Each word is the catalog key the web draws, rendered in the UI language.
        let words: [(String, (OrbitL10n) -> String)] = [
            (OrbitL10n.Projects.machinePanelLastMachine, Row.lastNote),
            (OrbitL10n.Projects.machinePanelDragHint, Row.reorderLead),
            (OrbitL10n.Projects.machinePanelManageHint, Row.localLead),
            (OrbitL10n.Projects.machinePanelLocalOne, Row.localNote),
            (OrbitL10n.Sessions.consoleMachinesNone, Row.none),
            (OrbitL10n.Projects.machinePanelAdd, Row.addMachine),
            (OrbitL10n.Projects.machinePanelRemove, Row.remove),
            (OrbitL10n.Common.retry, Row.retry),
            (OrbitL10n.Projects.machinePanelAutoHint, Row.autoTip),
            (OrbitL10n.Projects.machinePanelManualHint, Row.manualTip),
            (OrbitL10n.Projects.machinePanelManualNever, Row.manualRankTip),
        ]
        for (key, words) in words {
            XCTAssertTrue(web.contains("'\(key)'"), "WorkspaceMachinesPanel.tsx no longer draws \(key)")
            XCTAssertEqual(words(en), en.t(key))
            XCTAssertEqual(words(zh), zh.t(key))
            XCTAssertNotEqual(words(zh), words(en), "\(key) has no Chinese of its own")
        }
        XCTAssertEqual(Row.lastNote, "Cannot remove the last machine. Delete the workspace instead.")
        XCTAssertEqual(Row.remove(zh), "从工作区移除")
        XCTAssertEqual(Row.manualRankTip(zh), "仅手动：自动分配从不选择它")
        // The clone's words: the same keys on both, and the same sentence in each language.
        for key in [OrbitL10n.Sessions.pickerMachineCloneFailed, OrbitL10n.Settings.machineSetupCloneWaiting,
                    OrbitL10n.Projects.machinePanelCloneFailedWhy, OrbitL10n.Projects.machinePanelCloneFailed] {
            XCTAssertTrue(web.contains("t('\(key)'"), "WorkspaceMachinesPanel.tsx no longer draws \(key)")
        }
        XCTAssertEqual(Row.status(online: true, presence: "在线", cloneState: "FAILED", clones: true, l10n: zh).label, "克隆失败")
        XCTAssertEqual(Row.status(online: true, presence: "在线", cloneState: "PENDING", clones: true, l10n: zh).label, "等待克隆")
        XCTAssertEqual(Row.cloneFailure("permission denied", l10n: zh), "无法克隆：permission denied")
        XCTAssertEqual(Row.cloneFailure(nil, l10n: zh), "无法克隆代码仓库。")
        for (slug, name) in Row.providerNames {
            XCTAssertTrue(web.contains("\(slug): '\(name)'"), "the web names provider:\(slug) differently")
        }
    }

    func testAChoiceSaysOnlineOrOfflineUntilItIsAttached() {
        typealias Row = WorkspaceMachineRow
        XCTAssertEqual(Row.choiceStatus(online: true, managed: nil), .init(label: "Online", tone: .ready))
        XCTAssertEqual(Row.choiceStatus(online: false, managed: nil), .init(label: "Offline", tone: .off))
    }
}
