import Foundation
import XCTest
@testable import OrbitKit

final class HorizontalScrollWheelRoutingTests: XCTestCase {

    // MARK: - HorizontalScrollWheelRouter

    func testDiscreteWheelOverNonOverflowingBlockAlwaysGoesToOuterVertical() {
        var router = HorizontalScrollWheelRouter()
        XCTAssertEqual(
            router.route(kind: .discrete, deltaX: 0, deltaY: -3, canScrollHorizontally: false),
            .outerVertical
        )
        XCTAssertEqual(
            router.route(kind: .discrete, deltaX: -12, deltaY: 0, canScrollHorizontally: false),
            .outerVertical
        )
        XCTAssertNil(router.locked)
    }

    func testDiscreteWheelOverOverflowingBlockRoutesByDominantAxis() {
        var router = HorizontalScrollWheelRouter()
        XCTAssertEqual(
            router.route(kind: .discrete, deltaX: 0, deltaY: -3, canScrollHorizontally: true),
            .outerVertical
        )
        // Shift+wheel or tilt wheel carries deltaX with deltaY == 0.
        XCTAssertEqual(
            router.route(kind: .discrete, deltaX: -5, deltaY: 0, canScrollHorizontally: true),
            .innerHorizontal
        )
        XCTAssertEqual(
            router.route(kind: .discrete, deltaX: 2, deltaY: -2, canScrollHorizontally: true),
            .outerVertical
        )
        XCTAssertNil(router.locked)
    }

    func testZeroDeltaTrackpadBeganDefersUntilHorizontalSwipeDecidesAxis() {
        var router = HorizontalScrollWheelRouter()
        // Both .mayBegin and .began often arrive with (0, 0) on macOS trackpads.
        XCTAssertEqual(
            router.route(kind: .began, deltaX: 0, deltaY: 0, canScrollHorizontally: true),
            .pending
        )
        XCTAssertEqual(
            router.route(kind: .began, deltaX: 0, deltaY: 0, canScrollHorizontally: true),
            .pending
        )
        // First non-zero horizontal delta locks the entire gesture + momentum to innerHorizontal.
        XCTAssertEqual(
            router.route(kind: .active, deltaX: -6, deltaY: -1, canScrollHorizontally: true),
            .innerHorizontal
        )
        // A later slanted vertical tick in the same swipe must stay on innerHorizontal.
        XCTAssertEqual(
            router.route(kind: .active, deltaX: -1, deltaY: -4, canScrollHorizontally: true),
            .innerHorizontal
        )
        // Finger lift keeps the lock for trailing momentum.
        XCTAssertEqual(
            router.route(kind: .gestureEnded, deltaX: 0, deltaY: 0, canScrollHorizontally: true),
            .innerHorizontal
        )
        XCTAssertEqual(
            router.route(kind: .active, deltaX: -2, deltaY: 0, canScrollHorizontally: true),
            .innerHorizontal
        )
        // Momentum end delivers and clears the lock.
        XCTAssertEqual(
            router.route(kind: .ended, deltaX: 0, deltaY: 0, canScrollHorizontally: true),
            .innerHorizontal
        )
        XCTAssertNil(router.locked)
    }

    func testZeroDeltaTrackpadBeganFollowedByVerticalSwipeLocksOuterVertical() {
        var router = HorizontalScrollWheelRouter()
        XCTAssertEqual(
            router.route(kind: .began, deltaX: 0, deltaY: 0, canScrollHorizontally: true),
            .pending
        )
        XCTAssertEqual(
            router.route(kind: .active, deltaX: -1, deltaY: -5, canScrollHorizontally: true),
            .outerVertical
        )
        XCTAssertEqual(
            router.route(kind: .active, deltaX: -8, deltaY: 0, canScrollHorizontally: true),
            .outerVertical
        )
        XCTAssertEqual(
            router.route(kind: .ended, deltaX: 0, deltaY: 0, canScrollHorizontally: true),
            .outerVertical
        )
        XCTAssertNil(router.locked)
    }

    func testZeroDeltaGestureEndedWithoutMovementDropsBufferedStarts() {
        var router = HorizontalScrollWheelRouter()
        XCTAssertEqual(
            router.route(kind: .began, deltaX: 0, deltaY: 0, canScrollHorizontally: true),
            .pending
        )
        XCTAssertEqual(
            router.route(kind: .gestureEnded, deltaX: 0, deltaY: 0, canScrollHorizontally: true),
            .drop
        )
        XCTAssertEqual(
            router.route(kind: .ended, deltaX: 0, deltaY: 0, canScrollHorizontally: true),
            .drop
        )
        XCTAssertNil(router.locked)
    }

    func testNonOverflowingTrackpadGestureCommitsImmediatelyToOuterVertical() {
        var router = HorizontalScrollWheelRouter()
        XCTAssertEqual(
            router.route(kind: .began, deltaX: 0, deltaY: 0, canScrollHorizontally: false),
            .outerVertical
        )
        XCTAssertEqual(
            router.route(kind: .active, deltaX: -10, deltaY: 0, canScrollHorizontally: false),
            .outerVertical
        )
        XCTAssertEqual(
            router.route(kind: .ended, deltaX: 0, deltaY: 0, canScrollHorizontally: false),
            .outerVertical
        )
        XCTAssertNil(router.locked)
    }

    func testNewGestureOrDiscreteWheelClearsLingeringLockAfterGestureEndedWithoutMomentum() {
        var router = HorizontalScrollWheelRouter()
        XCTAssertEqual(
            router.route(kind: .began, deltaX: -8, deltaY: 0, canScrollHorizontally: true),
            .innerHorizontal
        )
        XCTAssertEqual(
            router.route(kind: .gestureEnded, deltaX: 0, deltaY: 0, canScrollHorizontally: true),
            .innerHorizontal
        )
        // No momentum arrived; next discrete vertical wheel tick resets the lock.
        XCTAssertEqual(
            router.route(kind: .discrete, deltaX: 0, deltaY: -3, canScrollHorizontally: true),
            .outerVertical
        )
        XCTAssertNil(router.locked)
    }

    // MARK: - DiscreteWheelActivity

    func testDiscreteWheelActivityExpiresAfterActiveWindow() {
        var activity = DiscreteWheelActivity()
        let t0 = Date(timeIntervalSince1970: 1_000)
        XCTAssertFalse(activity.isActive(at: t0))

        activity.record(at: t0)
        XCTAssertTrue(activity.isActive(at: t0))
        XCTAssertTrue(activity.isActive(at: t0.addingTimeInterval(DiscreteWheelActivity.activeWindow)))
        XCTAssertFalse(activity.isActive(at: t0.addingTimeInterval(DiscreteWheelActivity.activeWindow + 0.01)))
        XCTAssertFalse(activity.isActive(at: t0.addingTimeInterval(-0.01)))

        activity.reset()
        XCTAssertFalse(activity.isActive(at: t0))
    }

    // MARK: - Wiring checks across OrbitApp views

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
        return ""
    }

    func testNestedHorizontalScrollViewsUseVerticalWheelForwardingWrapper() throws {
        let markdown = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/MarkdownView.swift")
        XCTAssertFalse(markdown.contains("ScrollView(.horizontal"),
                       "MarkdownView code blocks and tables must use HorizontalScrollView so vertical mouse wheels do not stall")
        XCTAssertEqual(markdown.components(separatedBy: "HorizontalScrollView(showsIndicators: false)").count - 1, 2)

        for path in [
            "src/macos/OrbitApp/Sources/OrbitApp/Views/LandingCandidateReceiptView.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/ProjectGraphView.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/WikiDiagram.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/MacWikiReadingViews.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/WikiDocView.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacPages.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/JobCardView.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ToolCards.swift",
        ] {
            let text = try source(path)
            XCTAssertTrue(text.contains("HorizontalScrollView"), "\(path) should route vertical wheels via HorizontalScrollView")
        }
    }

    func testPlatformPassthroughAndConsoleWheelObserverWiring() throws {
        let platform = try source("src/macos/OrbitApp/Sources/OrbitApp/Platform.swift")
        XCTAssertTrue(platform.contains("struct HorizontalScrollView<Content: View>: View"))
        XCTAssertTrue(platform.contains("guard NSApp.currentEvent?.type == .scrollWheel else { return nil }"))
        XCTAssertTrue(platform.contains("private var router = HorizontalScrollWheelRouter()"))
        XCTAssertTrue(platform.contains("struct MacTranscriptWheelObserver: NSViewRepresentable"))
        XCTAssertTrue(platform.contains("NSEvent.addLocalMonitorForEvents(matching: .scrollWheel)"))

        let console = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        XCTAssertTrue(console.contains("@State private var wheelActivity = MacWheelActivity()"))
        XCTAssertTrue(console.contains("return wheelActivity.isActive(at: Date())"))
        XCTAssertTrue(console.contains("MacTranscriptWheelObserver(activity: wheelActivity, onWheel: readerScrolled)"))
    }
}
