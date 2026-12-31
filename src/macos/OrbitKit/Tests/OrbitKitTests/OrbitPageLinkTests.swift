import Foundation
import XCTest
@testable import OrbitKit

/// Which orbitd.io pages a tapped link opens in the app (an owner request's step linking
/// `https://orbitd.io/runners` left for Safari, 2026-12-04), and which still leave.
final class OrbitPageLinkTests: XCTestCase {
    private let host = "https://orbitd.io"
    private let taskID = "34TcwNgAIo6tGUiIKjqnQ"
    private let projectID = "34Tcl0kralZrY8opuLJU4"

    private func page(_ path: String, host: String? = nil) -> OrbitPage? {
        OrbitPageLink.page(forPageURL: "https://orbitd.io\(path)", host: host ?? self.host)
    }

    func testSectionsOpenHere() {
        XCTAssertEqual(page(""), .home)
        XCTAssertEqual(page("/"), .home)
        XCTAssertEqual(page("/runners"), .section(.runners))
        XCTAssertEqual(page("/infrastructure"), .section(.runners))
        XCTAssertEqual(page("/runners/register"), .section(.runners))
        XCTAssertEqual(page("/projects"), .section(.projects))
        XCTAssertEqual(page("/tasks"), .section(.tasks))
        XCTAssertEqual(page("/wiki"), .section(.wiki))
        XCTAssertEqual(page("/scheduled"), .section(.scheduled))
        XCTAssertEqual(page("/drive"), .section(.drive))
    }

    func testOnePageOfASection() {
        XCTAssertEqual(page("/runners/HPC1"), .machine("HPC1"))
        XCTAssertEqual(page("/settings/machines/HPC1"), .machine("HPC1"))
        XCTAssertEqual(page("/settings/machines"), .section(.runners))
        XCTAssertEqual(page("/runners/HPC1/new"), .newSessionOnMachine("HPC1"))
        XCTAssertEqual(page("/projects/\(projectID)/tasks/\(taskID)"), .task(taskID))
        XCTAssertEqual(page("/wiki/orbit/e/34UDFnrgM4q5oGQloG3uq"), .wikiEntry("34UDFnrgM4q5oGQloG3uq"))
        // Watches have no page of their own here any more: the old Following address leaves for the browser.
        XCTAssertNil(page("/following"))
        XCTAssertNil(page("/following?watch=w1"))
        XCTAssertEqual(page("/scheduled?id=s1"), .schedule("s1"))
    }

    func testSettingsPages() {
        XCTAssertEqual(page("/settings"), .settings(nil))
        XCTAssertEqual(page("/settings/appearance"), .settings(nil))
        XCTAssertEqual(page("/settings/general"), .settings(.general))
        XCTAssertEqual(page("/settings/notifications"), .settings(.notifications))
        XCTAssertEqual(page("/settings/storage"), .settings(.storage))
        XCTAssertEqual(page("/settings/profile"), .settings(.profile))
        XCTAssertEqual(page("/settings/account"), .settings(.profile))
        XCTAssertEqual(page("/settings/shared-links"), .settings(.sharedLinks))
        XCTAssertEqual(page("/settings/access-tokens"), .settings(.accessTokens))
        XCTAssertEqual(page("/settings/integrations/github"), .settings(.github))
        XCTAssertEqual(page("/settings/providers"), .settings(.providers))
        XCTAssertEqual(page("/settings/providers/routing"), .settings(.modelRouting))
    }

    /// Pages with no screen here, and other servers, still leave for the browser.
    func testEverythingElseLeaves() {
        for path in ["/help", "/help/runners/install", "/privacy", "/admin", "/s/tok", "/dl/x", "/install",
                     "/api/runner/tasks/\(taskID)", "/runners/HPC1/browser", "/settings/secrets",
                     "/settings/machines/new", "/settings/machines/managed", "/settings/integrations/feishu",
                     "/cli-login", "/login", "/wiki/orbit", "/projects/not-an-id/tasks/\(taskID)",
                     "/projects/\(projectID)/landings"] {
            XCTAssertNil(page(path), path)
        }
        XCTAssertNil(page("/runners", host: "https://other.example.com"))
        XCTAssertNil(OrbitPageLink.page(forPageURL: "https://orbitd.io:8443/runners", host: host))
        XCTAssertEqual(page("/runners", host: "orbitd.io"), .section(.runners))
    }
}
