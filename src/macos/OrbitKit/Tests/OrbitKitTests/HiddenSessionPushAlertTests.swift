import Foundation
import XCTest
@testable import OrbitKit

/// Regression tests for hidden-session team approval alerts on iOS (and shared Apple code):
/// - Fault 3: silent `clearSessions` must match hidden-session alerts carrying `approvalID` (no `sessionID` / no `ORBIT_APPROVAL` category).
/// - Fault 4: opening the app must keep an alert whose session became hidden while its approval still waits in `GET /account/approvals`.
/// - Tapping a hidden-session approval alert must open something the member can see, never nil or an error page.
final class HiddenSessionPushAlertTests: XCTestCase {
    private let sidUUID = "019a0000-0000-7000-8000-000000000002"
    private let sidOtherUUID = "019a0000-0000-7000-8000-000000000003"
    private let aidUUID = "019a0000-0000-7000-8000-000000000011"
    private let aidOtherUUID = "019a0000-0000-7000-8000-000000000012"
    private let teamUUID = "019a0000-0000-7000-8000-00000000000a"
    private let userUUID = "019a0000-0000-7000-8000-00000000000b"

    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String { "\(path) wasn't found above this test." }
    }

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

    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    private func decodeWaitingApproval(id: String, sessionId: String?, sessionTitle: String? = nil) throws -> WaitingApproval {
        var object: [String: Any] = [
            "id": id,
            "toolName": "orbit_provider_create",
            "status": "PENDING",
            "createdAt": "2027-01-01T00:00:00Z",
        ]
        if let sessionId { object["sessionId"] = sessionId }
        if let sessionTitle { object["sessionTitle"] = sessionTitle }
        let data = try JSONSerialization.data(withJSONObject: object)
        return try JSONDecoder().decode(WaitingApproval.self, from: data)
    }

    // MARK: Fault 3 — clearSessions matches hidden-session approvalID alerts

    func testClearSessionsRemovesHiddenApprovalAlertByApprovalIDWithoutTouchingUnrelatedOrSettledAlerts() {
        let hiddenAlert = Notifications.DeliveredNotification(
            identifier: "apns-hidden-1",
            categoryIdentifier: "",
            threadIdentifier: "",
            userInfo: ["kind": "approval", "approvalID": aidUUID, "accountID": teamUUID]
        )
        let otherHiddenAlert = Notifications.DeliveredNotification(
            identifier: "apns-hidden-2",
            categoryIdentifier: "",
            threadIdentifier: "",
            userInfo: ["kind": "approval", "approvalID": aidOtherUUID, "accountID": teamUUID]
        )
        let visibleAlert = Notifications.DeliveredNotification(
            identifier: "apns-visible-1",
            categoryIdentifier: Notifications.approvalCategory,
            threadIdentifier: sidUUID,
            userInfo: ["kind": "approval", "sessionID": sidUUID, "accountID": teamUUID]
        )
        let finishedAlert = Notifications.DeliveredNotification(
            identifier: "apns-finished-1",
            categoryIdentifier: Notifications.sessionCategory,
            threadIdentifier: sidUUID,
            userInfo: ["kind": "finished", "sessionID": sidUUID, "accountID": teamUUID]
        )
        let messageAlert = Notifications.DeliveredNotification(
            identifier: "apns-message-1",
            categoryIdentifier: Notifications.sessionCategory,
            threadIdentifier: sidUUID,
            userInfo: ["kind": "agent-message", "sessionID": sidUUID, "accountID": teamUUID]
        )
        let all = [hiddenAlert, otherHiddenAlert, visibleAlert, finishedAlert, messageAlert]

        // Answering the hidden approval sends its approvalID in clearSessions.
        XCTAssertEqual(
            Notifications.approvalIdentifiersToClear(delivered: all, clearIDs: [aidUUID]),
            ["apns-hidden-1"]
        )
        // Public-id spelling matches UUID spelling too.
        XCTAssertEqual(
            Notifications.approvalIdentifiersToClear(delivered: all, clearIDs: [PublicID.toPublic(aidUUID)]),
            ["apns-hidden-1"]
        )
        // Session switched visibility then answered: server sends both sessionID and approvalID.
        XCTAssertEqual(
            Notifications.approvalIdentifiersToClear(delivered: all, clearIDs: [sidUUID, aidUUID]),
            ["apns-hidden-1", "apns-visible-1"]
        )
        // Settled runs and agent messages are never removed even when their sessionID is in clearSessions.
        XCTAssertEqual(
            Notifications.approvalIdentifiersToClear(delivered: [finishedAlert, messageAlert], clearIDs: [sidUUID]),
            []
        )
    }

    // MARK: Fault 4 — opening the app keeps alerts of hidden sessions while their approval still waits

    func testForegroundReconcileKeepsVisibleTurnedHiddenAndAlreadyHiddenAlertsWhileWaitingAndClearsWhenAnswered() throws {
        let visibleTurnedHidden = Notifications.DeliveredNotification(
            identifier: "apns-was-visible",
            categoryIdentifier: Notifications.approvalCategory,
            threadIdentifier: sidUUID,
            userInfo: ["kind": "approval", "sessionID": sidUUID, "accountID": teamUUID]
        )
        let alreadyHidden = Notifications.DeliveredNotification(
            identifier: "apns-already-hidden",
            categoryIdentifier: "",
            threadIdentifier: "",
            userInfo: ["kind": "approval", "approvalID": aidUUID, "accountID": teamUUID]
        )
        let otherAccountAlert = Notifications.DeliveredNotification(
            identifier: "apns-personal",
            categoryIdentifier: Notifications.approvalCategory,
            threadIdentifier: sidOtherUUID,
            userInfo: ["kind": "approval", "sessionID": sidOtherUUID, "accountID": userUUID]
        )
        let finishedAlert = Notifications.DeliveredNotification(
            identifier: "apns-finished",
            categoryIdentifier: Notifications.sessionCategory,
            threadIdentifier: sidUUID,
            userInfo: ["kind": "finished", "sessionID": sidUUID, "accountID": teamUUID]
        )
        let delivered = [visibleTurnedHidden, alreadyHidden, otherAccountAlert, finishedAlert]

        // Session is hidden so Open list needsYou is empty, while GET /account/approvals returns the waiting card
        // (with public-id spellings and nil sessionTitle).
        let waiting = [try decodeWaitingApproval(
            id: PublicID.toPublic(aidUUID),
            sessionId: PublicID.toPublic(sidUUID),
            sessionTitle: nil
        )]

        // Opening the app in the team keeps both alerts while the approval waits.
        XCTAssertEqual(
            Notifications.staleApprovalIdentifiers(
                delivered: delivered,
                needsYouSessionIDs: [],
                waitingApprovals: waiting,
                currentAccountID: PublicID.toPublic(teamUUID)
            ),
            []
        )

        // Once answered (or member demoted so GET /account/approvals no longer lists it), both team approval alerts
        // are removed; the personal account's alert and the settled run stay untouched.
        XCTAssertEqual(
            Notifications.staleApprovalIdentifiers(
                delivered: delivered,
                needsYouSessionIDs: [],
                waitingApprovals: [],
                currentAccountID: PublicID.toPublic(teamUUID)
            ),
            ["apns-was-visible", "apns-already-hidden"]
        )

        // Before the current account is known (nil), named-account alerts are never dropped blindly.
        XCTAssertEqual(
            Notifications.staleApprovalIdentifiers(
                delivered: delivered,
                needsYouSessionIDs: [],
                waitingApprovals: [],
                currentAccountID: nil
            ),
            []
        )
    }

    func testPersonalAccountAndVisibleSessionsKeepExistingReconcileBehaviour() {
        let personalPending = Notifications.DeliveredNotification(
            identifier: "apns-s1",
            categoryIdentifier: Notifications.approvalCategory,
            threadIdentifier: sidUUID,
            userInfo: ["kind": "approval", "sessionID": sidUUID]
        )
        let personalAnswered = Notifications.DeliveredNotification(
            identifier: "apns-s2",
            categoryIdentifier: Notifications.approvalCategory,
            threadIdentifier: sidOtherUUID,
            userInfo: ["kind": "approval", "sessionID": sidOtherUUID]
        )
        let settled = Notifications.DeliveredNotification(
            identifier: "apns-finished",
            categoryIdentifier: Notifications.sessionCategory,
            threadIdentifier: sidOtherUUID,
            userInfo: ["kind": "finished", "sessionID": sidOtherUUID]
        )

        XCTAssertEqual(
            Notifications.staleApprovalIdentifiers(
                delivered: [personalPending, personalAnswered, settled],
                needsYouSessionIDs: [PublicID.toPublic(sidUUID)],
                waitingApprovals: [],
                currentAccountID: userUUID
            ),
            ["apns-s2"]
        )
    }

    // MARK: Tapping and foreground presentation

    func testTappingHiddenSessionApprovalAlertOpensSomethingMemberCanSee() {
        let intent = Notifications.intent(
            actionId: "com.apple.UNNotificationDefaultActionIdentifier",
            userInfo: ["kind": "approval", "approvalID": aidUUID, "accountID": teamUUID]
        )
        XCTAssertEqual(intent, .openAccountWaiting)

        // Visible approval alert still opens its session.
        XCTAssertEqual(
            Notifications.intent(
                actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                userInfo: ["kind": "approval", "sessionID": sidUUID, "accountID": teamUUID]
            ),
            .open(.session(sidUUID))
        )
        // Approval with neither sessionID nor approvalID still returns nil.
        XCTAssertNil(
            Notifications.intent(
                actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                userInfo: ["kind": "approval", "accountID": teamUUID]
            )
        )
    }

    func testForegroundSoundPlaysForHiddenApprovalAndUnfocusedVisibleApprovalOnly() {
        let hidden = Notifications.DeliveredNotification(
            identifier: "h1",
            categoryIdentifier: "",
            threadIdentifier: "",
            userInfo: ["kind": "approval", "approvalID": aidUUID]
        )
        let visible = Notifications.DeliveredNotification(
            identifier: "v1",
            categoryIdentifier: Notifications.approvalCategory,
            threadIdentifier: sidUUID,
            userInfo: ["kind": "approval", "sessionID": sidUUID]
        )
        let finished = Notifications.DeliveredNotification(
            identifier: "f1",
            categoryIdentifier: Notifications.sessionCategory,
            threadIdentifier: sidUUID,
            userInfo: ["kind": "finished", "sessionID": sidUUID]
        )

        XCTAssertTrue(Notifications.shouldSoundInForeground(hidden, focusedSessionID: PublicID.toPublic(sidUUID)))
        XCTAssertFalse(Notifications.shouldSoundInForeground(visible, focusedSessionID: PublicID.toPublic(sidUUID)))
        XCTAssertTrue(Notifications.shouldSoundInForeground(visible, focusedSessionID: PublicID.toPublic(sidOtherUUID)))
        XCTAssertFalse(Notifications.shouldSoundInForeground(finished, focusedSessionID: nil))
    }

    // MARK: App wiring guards

    func testFault3ClearSessionsMatchesHiddenApprovalAlert() throws {
        let push = code(try source("src/ios/Sources/Push.swift"))
        let didReceive = try slice(push, from: "didReceiveRemoteNotification", to: "extension AppModel")
        XCTAssertTrue(didReceive.contains("Notifications.approvalIdentifiersToClear"),
                      "PushDelegate must delegate clearSessions matching to OrbitKit so approvalID alerts are cleared too")

        let manager = code(try source("src/macos/OrbitApp/Sources/OrbitApp/NotificationManager.swift"))
        let remove = try slice(manager, from: "nonisolated static func removeDeliveredApprovals",
                               to: "nonisolated static func runOnMain(")
        XCTAssertFalse(remove.contains("categoryIdentifier == Notifications.approvalCategory"),
                       "removeDeliveredApprovals must not require ORBIT_APPROVAL category alone (hidden-session alerts omit it)")
        XCTAssertTrue(remove.contains("DeliveredNotification"),
                      "removeDeliveredApprovals must pass full notification metadata including userInfo to OrbitKit")
    }

    func testFault4OpeningAppKeepsHiddenSessionApprovalAlertWhileWaiting() throws {
        let app = code(try source("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift"))
        let reconcile = try slice(app, from: "private func reconcileDeliveredApprovals(_ needsYou: Set<String>) {",
                                  to: "#endif")
        XCTAssertTrue(reconcile.contains("approvalsWaitingOnYou()"),
                      "reconcileDeliveredApprovals must consult GET /account/approvals in a team before dropping alerts")
        XCTAssertTrue(reconcile.contains("Notifications.staleApprovalIdentifiers"),
                      "reconcileDeliveredApprovals must use OrbitKit's staleApprovalIdentifiers")

        let unlisted = try slice(app, from: "private func refreshUnlistedSession(",
                                 to: "func loadAgentsThenLand()")
        XCTAssertTrue(unlisted.contains("approvalsWaitingOnYou()") && unlisted.contains("openWaiting()"),
                      "tapping an alert whose session became hidden opens Waiting on you instead of an error page")
    }
}
