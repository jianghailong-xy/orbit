import Foundation
import XCTest
@testable import OrbitKit

/// The owner-request doors after "Waiting on you" left the navigation: a link, a push's action and
/// the Later reminder all open the conversation that asked, on the request's row. Source checks
/// cover the SwiftUI/AppKit connections OrbitKit cannot compile; what a door resolves to is tested
/// in `OwnerRequestsTests` and `Notifications`.
final class OwnerRequestDoorsWiringTests: XCTestCase, WiringTestCase {
    // MARK: no entry, row or sheet left

    func testTheNavigationNoLongerDrawsAnOwnerRequestEntryOrSheet() throws {
        let removed = ["OwnerRequestInboxEntry", "OwnerRequestInboxSheet", "OwnerRequestInboxView",
                       "ownerRequestInboxSheet", "inboxPresented", "focusedRequestID",
                       "waitingOnYouRow", "owner-request-inbox-entry", "waitingCount"]
        for relative in ["Views/MainView.swift", "Views/CompactShell.swift", "Views/OwnerRequestViews.swift",
                         "OrbitApp.swift", "OwnerRequestsModel.swift", "AppModel.swift"] {
            let text = try appSource(relative)
            for needle in removed {
                XCTAssertFalse(text.contains(needle), "\(relative) still names `\(needle)`")
            }
        }
        let ios = try repoSource("src/ios/Sources/OrbitiOSApp.swift")
        XCTAssertFalse(ios.contains("ownerRequestInboxSheet"), "the iOS shell still raises the sheet")
        XCTAssertFalse(ios.contains("inboxPresented"), "the iOS shell still raises the sheet")
    }

    // MARK: whose answer a card is

    /// The project page's reopen row says who may answer, as the conversation's cards do (`TeamOwnerRequestCardsTests`).
    func testTheProjectPagesReopenRowSaysWhoAnswers() throws {
        let rows = try slice(try appSource("Views/ProjectsView.swift"), from: "private func projectReopenRows", to: "\n    }")
        XCTAssertTrue(rows.contains(".answeredBy(request.decider, work: model.projectWork(document.id))"))
    }

    // MARK: the link, the push action and the reminder share one door

    func testTheOwnerRequestDoorOpensTheAskingSessionOnItsRow() throws {
        let app = try appSource("AppModel.swift")
        let door = try slice(app, from: "func openOwnerRequest(_ id: String) {", to: "\n    }")
        // Only the id is known: a request the account's lists do not hold is read first.
        XCTAssertTrue(door.contains("await ownerRequests?.read(id)"))
        XCTAssertTrue(door.contains("open(ownerRequest: request)"))

        let open = try slice(app, from: "private func open(ownerRequest: OwnerRequest) {", to: "\n    }")
        XCTAssertTrue(open.contains("let sessionID = PublicID.toPublic(ownerRequest.askedBySessionId)"))
        XCTAssertTrue(open.contains(".focus(ownerRequestID: ownerRequest.id)"))
        XCTAssertTrue(open.contains("route(to: .session(sessionID))"))
    }

    func testTheConsoleHoldsTheRequestUntilItsRowIsDrawn() throws {
        let console = try appSource("ConsoleModel.swift")
        XCTAssertTrue(console.contains("private(set) var ownerRequestRequest: ScrollRequest?"))
        let focus = try slice(console, from: "func focus(ownerRequestID: String) {", to: "\n    }")
        XCTAssertTrue(focus.contains("let publicID = PublicID.toPublic(ownerRequestID)")
                      && focus.contains("DeliveredDecisionCard(kind: .ownerRequest(requestID: publicID)).id"))
        let adopt = try slice(console, from: "func adoptOwnerRequests(_ requests: [OwnerRequest]) {", to: "\n    }")
        XCTAssertTrue(adopt.contains("ownerRequestRequest = ScrollRequest(rowID: request.rowID, tick: scrollTick)"),
                      "the press is re-issued once the request read has drawn its row")

        let view = try appSource("Views/Console/ConsoleView.swift")
        XCTAssertTrue(view.contains(".onChange(of: console.ownerRequestRequest, initial: true) { _, request in"))
        XCTAssertTrue(view.contains("console.ownerRequestRequestFollowed()"))
    }

    func testTheModelReadsARequestItDoesNotHold() throws {
        let model = try appSource("OwnerRequestsModel.swift")
        let read = try slice(model, from: "func read(_ id: String) async -> OwnerRequest? {", to: "\n    }")
        XCTAssertTrue(read.contains("if let known = request(id) { return known }"))
        XCTAssertTrue(read.contains("try? await api.ownerRequest(id)"))
        XCTAssertTrue(read.contains("adopt(read)"))
    }

    /// `OwnerRequestCard` renders inside the transcript's SwiftUI `List`: a bare `Link` inherits
    /// the row's default button style on iOS, so tapping a manual step's `Open` (for example an
    /// `/enroll?code=…` link) fired every blocked-task `Link` in the same row alongside it and
    /// navigated the page behind the sheet to that task. Both controls must be styled `Button`s so
    /// each tap fires only the control pressed, and blocked-task chips go through the conversation's
    /// task door (`openFromConversation`).
    func testOwnerRequestLinksAreIsolatedButtonsInsideTheTranscriptList() throws {
        let views = try appSource("Views/OwnerRequestViews.swift")
        let code = self.code(views)
        XCTAssertNil(code.range(of: #"\bLink\("#, options: .regularExpression),
                     "bare Link inside a List row fires alongside sibling links on iOS")

        let facts = try slice(code, from: "struct OwnerRequestFacts: View {", to: "\n}")
        XCTAssertTrue(facts.contains("appModel.openFromConversation(.task(PublicID.toPublic(id)),"))
        XCTAssertTrue(facts.contains(".buttonStyle(.plain)"))

        let steps = try slice(code, from: "struct OwnerRequestSteps: View {", to: "\n    private func valueRow")
        XCTAssertTrue(steps.contains("Button(l10n.t(OrbitL10n.Sessions.ownerRequestStepOpen)) { openURL(url) }"))
        XCTAssertTrue(steps.contains(".buttonStyle(.borderless)"))
    }

    /// Filing a request reaches the device over `owner_requests.changed` (and via `session.updated`),
    /// and opening a session row, toast, or console whose row says it is waiting on an owner request
    /// fetches missing requests right away and lands on the card rather than waiting for the 60s floor.
    func testOwnerRequestsRefreshLiveAndLandWhenOpenedFromRowOrToast() throws {
        let app = try appSource("AppModel.swift")
        let apply = try slice(app, from: "private func apply(_ ev: ControlEvent) {", to: "\n    }\n")
        XCTAssertTrue(apply.contains("case .ownerRequests(let version):"))
        XCTAssertTrue(apply.contains("ownerRequests?.changed(version: version)"))
        XCTAssertTrue(apply.contains("summary.ownerRequests.flatMap({ $0 })"))

        let focus = try slice(app, from: "private func focusConsoleOnOwnerItem(_ sessionID: String) {", to: "\n    }\n")
        XCTAssertTrue(focus.contains("session.waitingKind == .ownerRequest"))
        XCTAssertTrue(focus.contains("focusConsoleOnOwnerRequest("))

        let toast = try slice(app, from: "func openNeedsYouToast(", to: "\n    }\n")
        XCTAssertTrue(toast.contains("target.waitingKind == .ownerRequest"))
        XCTAssertTrue(toast.contains("focusConsoleOnOwnerRequest("))

        let model = try appSource("OwnerRequestsModel.swift")
        XCTAssertTrue(model.contains("@ObservationIgnored private let changes = ListReads(key: \"owner-requests\", delay: 1)"))
        XCTAssertTrue(model.contains("func changed(version: String? = nil)"))
        XCTAssertTrue(model.contains("func refreshIfDue(now: Date = Date(), live: Bool) async"))

        let view = try appSource("Views/Console/ConsoleView.swift")
        let host = try appSource("Views/Console/TranscriptHost.swift")
        XCTAssertTrue(host.contains(".onChange(of: appModel.ownerRequests?.forSession(console.sessionID), initial: true) { _, requests in"))
        XCTAssertTrue(host.contains("console.adoptOwnerRequests(requests ?? [])"))
        XCTAssertTrue(host.contains(".task(id: console.sessionID) {"))
        XCTAssertTrue(host.contains("await appModel.ensureOwnerRequestsLoaded(for: console.sessionID)"))
        XCTAssertFalse(view.contains("appModel.ownerRequests?.forSession("))
        XCTAssertFalse(view.contains("console.adoptOwnerRequests("))
        XCTAssertFalse(view.contains("appModel.ensureOwnerRequestsLoaded("))
        let scroll = try slice(view, from: ".onChange(of: console.ownerRequestRequest, initial: true) { _, request in",
                               to: "\n        }")
        XCTAssertTrue(scroll.contains("landing = TranscriptLanding(rowID: request.rowID, sessionID: sessionID, place: .top, at: Date())"))
    }
}
