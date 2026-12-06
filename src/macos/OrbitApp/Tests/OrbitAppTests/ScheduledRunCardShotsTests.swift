import SwiftUI
import XCTest
import OrbitKit
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

/// The scheduled run's opening card (docs/mocks/scheduled-run-opening-card, boards 02–04) rendered
/// from the production view over the web suite's own fixture (`ScheduledRunCard.test.tsx`): folded
/// and expanded, light and dark, on both platforms. macOS PNGs land in
/// `src/macos/build/evidence/scheduled-run-card/` (gitignored); iOS frames ride the result bundle as
/// attachments, as `SessionSandboxShotsTests` keeps its own.
@MainActor
final class ScheduledRunCardShotsTests: XCTestCase {

    /// The block as apiserver schedules/schedule-run-block.ts writes it — the web test's fixture.
    private static let text = """
        <scheduled-run>
          Run 17 of "[EU-TTP] app_id=55 就绪日 18:00 专检", planned 2026-12-04T10:00:00Z (18:00 Asia/Singapore), started 10:00:02Z.
          The person asked: "Create scheduled tasks separately for US_TTP, EU_TTP, and SG with app_id = 55 — EU_TTP one"
          Last run: NO_CHANGE on 2026-12-03.
          Already reported (do not report again; link these instead of opening new ones):
            olap-ready:euttp:app55:2026-11-17  baseline
            olap-ready:euttp:app55:2026-11-21  first reported 2026-11-22
            olap-ready:euttp:app55:2026-11-20  first reported 2026-11-22
            olap-ready:euttp:app55:20261125  first reported 2026-11-26
          Note from the last run: 读数来源与时刻：
        1) EU 的 olap_info 直读 @10:03Z。
        小结：本轮正常。
          Access: OPEN_PR.
          When you are done, call mcp__orbit__schedule_run_report exactly once.
          Ending your turn without it fails this run (NO_REPORT) unless something is set to wake you: a bg_run job, a SubAgent, schedule_wakeup, task_await or session_await.
        </scheduled-run>
        【定时专检：EU-TTP 机房 app_id=55 就绪日】
        只查 EU-TTP（euttp）的 app_id=55。
        """

    /// The card the apiserver records beside that turn's echo (`scheduledRun`), as the web test
    /// derives it from the same text.
    private static let card = ScheduledRunCard(
        scheduleId: "01a24080-0000-7000-8000-000000000055",
        runNumber: 17,
        title: "[EU-TTP] app_id=55 就绪日 18:00 专检",
        trigger: .scheduled,
        plannedLocal: "18:00 Asia/Singapore",
        intent: "Create scheduled tasks separately for US_TTP, EU_TTP, and SG with app_id = 55 — EU_TTP one",
        lastRun: ScheduledRunCard.LastRun(state: .noChange, date: "2026-12-03"),
        reported: [
            ScheduledRunCard.ReportedKey(key: "olap-ready:euttp:app55:2026-11-17"),
            ScheduledRunCard.ReportedKey(key: "olap-ready:euttp:app55:2026-11-21", firstReported: "2026-11-22"),
            ScheduledRunCard.ReportedKey(key: "olap-ready:euttp:app55:2026-11-20", firstReported: "2026-11-22"),
            ScheduledRunCard.ReportedKey(key: "olap-ready:euttp:app55:20261125", firstReported: "2026-11-26"),
        ],
        reportedMore: 0,
        note: "读数来源与时刻：\n1) EU 的 olap_info 直读 @10:03Z。\n小结：本轮正常。",
        accessLevel: .openPR,
        prompt: "【定时专检：EU-TTP 机房 app_id=55 就绪日】\n只查 EU-TTP（euttp）的 app_id=55。")

    /// The same card as a condition run, with what fired it (the web test's firing).
    private static let fired = ScheduledRunCard(
        scheduleId: card.scheduleId, runNumber: 17, title: card.title, trigger: .condition,
        plannedLocal: card.plannedLocal, intent: card.intent, lastRun: card.lastRun,
        reported: card.reported, reportedMore: card.reportedMore, note: card.note,
        accessLevel: card.accessLevel,
        firing: ScheduledRunCard.Firing(condition: "Raw used above 90%", reading: "90.4%", held: "10 min"),
        prompt: card.prompt)

    private func gallery(_ scheme: ColorScheme, width: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            foldedAndExpanded
            rawAndCondition
        }
        .padding(12)
        .frame(width: width, alignment: .leading)
        .background(scheme == .dark ? Color.black : Color.white)
        .environment(\.colorScheme, scheme)
    }

    /// The card as a session draws it (`UserTurnRow`), folded, then opened with Show details.
    private var foldedAndExpanded: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Folded, as the transcript draws it").font(.caption).foregroundStyle(.secondary)
            UserTurnRow(bubble: UserBubble(id: "folded", text: Self.text,
                                           ts: "2026-12-04T10:00:02.000Z",
                                           pending: false, scheduledRun: Self.card))
            Text("Expanded").font(.caption).foregroundStyle(.secondary)
            ScheduledRunCardView(card: Self.card, text: Self.text, ts: "2026-12-04T10:00:02.000Z",
                                 detailsOpen: true)
        }
    }

    /// The verbatim turn behind its disclosure, and a condition run's firing, folded.
    private var rawAndCondition: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("What the agent was handed").font(.caption).foregroundStyle(.secondary)
            ScheduledRunCardView(card: Self.card, text: Self.text, ts: "2026-12-04T10:00:02.000Z",
                                 detailsOpen: true, rawOpen: true)
            Text("A condition run, folded, as the transcript draws it").font(.caption).foregroundStyle(.secondary)
            UserTurnRow(bubble: UserBubble(id: "fired", text: Self.text,
                                           ts: "2026-12-04T10:00:02.000Z",
                                           pending: false, scheduledRun: Self.fired))
        }
    }

    #if os(iOS)
    /// One panel at the screen's width, kept well under the 8192-pixel texture ceiling: one tall
    /// image for every state on a phone renders transparent (the v1 gallery at 8496 px came back
    /// blank), so the states are two images a scheme.
    private func shoot<V: View>(_ name: String, _ content: V, scheme: ColorScheme, width: CGFloat) {
        let host = UIHostingController(rootView:
            content
                .padding(12)
                .frame(width: width, alignment: .leading)
                .background(scheme == .dark ? Color.black : Color.white)
                .environment(\.colorScheme, scheme))
        host.safeAreaRegions = []
        let size = host.sizeThatFits(in: CGSize(width: width, height: 3000))
        XCTAssertLessThan(size.height * 3, 8192, "\(name) is taller than a texture can hold")
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        }
        XCTAssertFalse(image.isTransparent, "\(name) rendered blank")
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        window.isHidden = true
    }
    #endif

    func testFoldedAndExpandedLightAndDark() throws {
        for scheme in [ColorScheme.light, .dark] {
            let name = (scheme == .dark ? "dark" : "light")
            #if os(iOS)
            let width = UIScreen.main.bounds.width
            shoot("scheduled-run-card-" + name, foldedAndExpanded, scheme: scheme, width: width)
            shoot("scheduled-run-card-extra-" + name, rawAndCondition, scheme: scheme, width: width)
            #else
            let width: CGFloat = 620
            let host = NSHostingView(rootView: gallery(scheme, width: width))
            host.frame.size = host.fittingSize
            let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
            window.contentView = host
            window.orderFrontRegardless()
            RunLoop.main.run(until: Date().addingTimeInterval(0.3))
            let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: bitmap)
            var root = URL(fileURLWithPath: #filePath)
            for _ in 0..<5 { root.deleteLastPathComponent() }
            let out = root.appendingPathComponent("macos/build/evidence/scheduled-run-card")
            try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
            try png.write(to: out.appendingPathComponent("mac-" + name + ".png"))
            XCTAssertGreaterThan(png.count, 1_000, "the \(name) frame looks empty")
            window.orderOut(nil)
            #endif
        }
    }
}

#if os(iOS)
private extension UIImage {
    /// Whether every pixel is clear — the signature of hitting the texture ceiling. Unknown pixel
    /// layouts answer false rather than fail a good shot.
    var isTransparent: Bool {
        guard let image = cgImage, image.bitsPerPixel == 32, let raw = image.dataProvider?.data,
              let bytes = CFDataGetBytePtr(raw) else { return false }
        let length = CFDataGetLength(raw)
        var i = 3
        while i < length {
            if bytes[i] != 0 { return false }
            i += 4096
        }
        return true
    }
}
#endif
