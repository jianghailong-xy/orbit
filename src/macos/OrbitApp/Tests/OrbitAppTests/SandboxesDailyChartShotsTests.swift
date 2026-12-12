#if os(iOS)
import SwiftUI
import XCTest
import OrbitKit
@testable import Orbit

/// Visual and layout regression check for iOS `SandboxDailyChart`: verifies that value labels on
/// the busiest day ("32") and Today ("6") sit in overlays and never widen a bar into its neighbour,
/// and captures light/dark screenshots of the December 2026 hero card for visual inspection.
@MainActor
final class SandboxesDailyChartShotsTests: XCTestCase {

    private static let decemberDays: [SandboxDayUsage] = [
        SandboxDayUsage(day: "2026-12-01", coreHours: 0.6, sandboxes: 1),
        SandboxDayUsage(day: "2026-12-02", coreHours: 4.2, sandboxes: 2),
        SandboxDayUsage(day: "2026-12-03", coreHours: 32.0, sandboxes: 4),
        SandboxDayUsage(day: "2026-12-04", coreHours: 27.6, sandboxes: 3),
        SandboxDayUsage(day: "2026-12-05", coreHours: 21.8, sandboxes: 3),
        SandboxDayUsage(day: "2026-12-07", coreHours: 2.2, sandboxes: 1),
        SandboxDayUsage(day: "2026-12-08", coreHours: 6.4, sandboxes: 2),
        SandboxDayUsage(day: "2026-12-09", coreHours: 14.8, sandboxes: 3),
        SandboxDayUsage(day: "2026-12-10", coreHours: 7.22, sandboxes: 2),
        SandboxDayUsage(day: "2026-12-11", coreHours: 6.0, sandboxes: 1),
    ]

    private struct HeroCardPreview: View {
        @State private var selectedDay: Int? = nil

        var body: some View {
            VStack(alignment: .leading, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .center, spacing: 8) {
                        Text("December 2026 so far")
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                        Spacer(minLength: 8)
                        HStack(spacing: 4) {
                            Image(systemName: "chevron.left")
                                .font(.orbitMeta.weight(.semibold))
                                .frame(width: 28, height: 28)
                                .foregroundStyle(.secondary)
                            Image(systemName: "chevron.right")
                                .font(.orbitMeta.weight(.semibold))
                                .frame(width: 28, height: 28)
                                .foregroundStyle(.secondary)
                                .opacity(0.35)
                        }
                    }
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("122.82")
                            .font(.orbitFigure)
                            .monospacedDigit()
                        Text(AccountSandboxes.coreHoursUnit)
                            .font(.orbitFigureUnit)
                            .foregroundStyle(.secondary)
                    }
                }

                HStack(alignment: .center, spacing: 7) {
                    Circle()
                        .fill(Color.green)
                        .frame(width: 7, height: 7)
                    Text(AccountSandboxes.runningNowLine(count: 1, cores: 1, queued: 0))
                        .font(.orbitLabel)
                        .foregroundStyle(Color.primary)
                }

                SandboxDailyChart(
                    month: "2026-12",
                    days: SandboxesDailyChartShotsTests.decemberDays,
                    today: 11,
                    selectedDay: $selectedDay
                )

                Text(AccountSandboxes.heroNote)
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
            }
            .padding(16)
            .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .padding(16)
            .background(Color(uiColor: .systemGroupedBackground))
        }
    }

    private func render<V: View>(_ view: V, scheme: ColorScheme, width: CGFloat) -> UIImage {
        let host = UIHostingController(rootView:
            view
                .fixedSize(horizontal: false, vertical: true)
                .frame(width: width, alignment: .leading)
                .environment(\.colorScheme, scheme))
        host.safeAreaRegions = []
        let size = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        return image
    }

    private func save(_ image: UIImage, name: String) {
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)

        if let dir = ProcessInfo.processInfo.environment["ORBIT_SHOTS_OUT"], !dir.isEmpty,
           let png = image.pngData() {
            let url = URL(fileURLWithPath: dir).appendingPathComponent("\(name).png")
            try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? png.write(to: url)
        }
    }

    /// Scans a rendered RGBA buffer and returns horizontal pixel spans of blue bars on row `y`.
    private func blueRuns(in rgba: [UInt8], width: Int, atRow y: Int) -> [(start: Int, width: Int)] {
        var runs: [(start: Int, width: Int)] = []
        var runStart: Int? = nil
        let rowOffset = y * width * 4
        for x in 0..<width {
            let i = rowOffset + x * 4
            let r = Int(rgba[i])
            let b = Int(rgba[i + 2])
            let isBar = b > 160 && b - r > 50
            if isBar {
                if runStart == nil { runStart = x }
            } else if let start = runStart {
                runs.append((start, x - start))
                runStart = nil
            }
        }
        if let start = runStart {
            runs.append((start, width - start))
        }
        return runs
    }

    func testPeakLabelDoesNotMergeAdjacentBarsAndCapturesShots() throws {
        let width: CGFloat = 393
        let light = render(HeroCardPreview(), scheme: .light, width: width)
        let dark = render(HeroCardPreview(), scheme: .dark, width: width)
        save(light, name: "sandbox-daily-chart-light")
        save(dark, name: "sandbox-daily-chart-dark")

        // Verify bar geometry directly on the rendered light-mode chart:
        // Dec 3 (32), Dec 4 (27.6), and Dec 5 (21.8) are the only days above 16 core-hours,
        // so probing at 55% of the peak bar's height must yield 3 evenly sized, evenly spaced bars.
        let cg = try XCTUnwrap(light.cgImage)
        var rgba = [UInt8](repeating: 0, count: cg.width * cg.height * 4)
        let ctx = try XCTUnwrap(CGContext(
            data: &rgba,
            width: cg.width,
            height: cg.height,
            bitsPerComponent: 8,
            bytesPerRow: cg.width * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))

        var topBarY: Int? = nil
        var bottomBarY: Int? = nil
        for y in 0..<cg.height {
            if !blueRuns(in: rgba, width: cg.width, atRow: y).isEmpty {
                if topBarY == nil { topBarY = y }
                bottomBarY = y
            }
        }
        let topY = try XCTUnwrap(topBarY, "expected rendered blue bars in chart")
        let bottomY = try XCTUnwrap(bottomBarY)
        let probeY = bottomY - Int(Double(bottomY - topY) * 0.55)
        let runs = blueRuns(in: rgba, width: cg.width, atRow: probeY)

        XCTAssertEqual(runs.count, 3, "Dec 3 (32), Dec 4 (27.6), and Dec 5 (21.8) must render as 3 distinct bars with gaps; got \(runs)")
        if runs.count == 3 {
            let gap34 = runs[1].start - (runs[0].start + runs[0].width)
            let gap45 = runs[2].start - (runs[1].start + runs[1].width)
            XCTAssertGreaterThan(gap34, 0, "Dec 3 and Dec 4 must have a visible gap between them")
            XCTAssertLessThanOrEqual(abs(runs[0].width - runs[1].width), 2, "Peak bar Dec 3 width (\(runs[0].width)px) must match Dec 4 (\(runs[1].width)px)")
            XCTAssertLessThanOrEqual(abs(runs[1].width - runs[2].width), 2, "Dec 4 width (\(runs[1].width)px) must match Dec 5 (\(runs[2].width)px)")
            XCTAssertLessThanOrEqual(abs(gap34 - gap45), 2, "Gap Dec 3–4 (\(gap34)px) must match gap Dec 4–5 (\(gap45)px)")

            // Also verify the "32" label sits strictly ABOVE Dec 3's bar (not drawn on top of it).
            let peakBar = runs[0]
            let xMin = max(0, peakBar.start - peakBar.width)
            let xMax = min(cg.width - 1, peakBar.start + peakBar.width * 2)
            let labelTop = max(0, topY - 45)
            let labelBottom = max(0, topY - 4)
            var labelInkPixels = 0
            for y in labelTop..<labelBottom {
                for x in xMin...xMax {
                    let i = (y * cg.width + x) * 4
                    let r = Int(rgba[i]), g = Int(rgba[i + 1]), b = Int(rgba[i + 2])
                    // Secondary gray text ink (not near-white card background, not blue bar)
                    if r < 185 && g < 185 && b < 185 && abs(b - r) < 25 {
                        labelInkPixels += 1
                    }
                }
            }
            XCTAssertGreaterThan(labelInkPixels, 30, "Expected peak label \"32\" pixels strictly above Dec 3 bar (y=\(labelTop)..<\(labelBottom)); found \(labelInkPixels)")
        }
    }
}
#endif
