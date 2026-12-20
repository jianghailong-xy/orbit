import Foundation
import UserNotifications
import XCTest
@testable import OrbitApp

final class NotificationManagerDelegateTests: XCTestCase {
    @MainActor
    func testRespondsToCompletionHandlerDelegateSelectors() {
        let manager = NotificationManager()
        XCTAssertTrue(
            manager.responds(to: #selector(
                UNUserNotificationCenterDelegate.userNotificationCenter(_:didReceive:withCompletionHandler:)
            )),
            "NotificationManager implements the completion-handler didReceive delegate method"
        )
        XCTAssertTrue(
            manager.responds(to: #selector(
                UNUserNotificationCenterDelegate.userNotificationCenter(_:willPresent:withCompletionHandler:)
            )),
            "NotificationManager implements the completion-handler willPresent delegate method"
        )
    }

    @MainActor
    func testRunOnMainExecutesSynchronouslyWhenAlreadyOnMainThread() {
        var ranSynchronously = false
        var wasMainThread = false
        NotificationManager.runOnMain {
            ranSynchronously = true
            wasMainThread = Thread.isMainThread
        }
        XCTAssertTrue(ranSynchronously)
        XCTAssertTrue(wasMainThread)
    }

    func testRunOnMainHopsToMainThreadFromBackgroundQueue() {
        let done = expectation(description: "ran on main thread")
        var ranOnMain = false
        DispatchQueue.global(qos: .userInitiated).async {
            XCTAssertFalse(Thread.isMainThread)
            NotificationManager.runOnMain {
                ranOnMain = Thread.isMainThread
                done.fulfill()
            }
        }
        wait(for: [done], timeout: 5)
        XCTAssertTrue(ranOnMain)
    }
}
