import SwiftUI
import OrbitKit

/// A list row's badge for the tasks its session created, while any is running, queued or still open:
/// a progress ring and `done/total` (`SessionCreatedTasksActive.progress`;
/// docs/mocks/session-row-task-progress), in the running blue while a task is in flight and grey
/// while none is (docs/mocks/session-row-task-idle), its tip saying how many are done, run, wait,
/// are open and failed. From a control plane that sends no tallies, the Tasks strip's checkbox and
/// the in-flight count (docs/mocks/session-row-running-tasks). Nothing once every task has finished.
struct SessionCreatedTasksBadge: View {
    let active: SessionCreatedTasksActive

    @ViewBuilder var body: some View {
        if let progress = active.progress {
            let idle = progress.inFlight == 0
            HStack(spacing: 3) {
                SessionCreatedTasksRing(progress: progress, running: active.running > 0)
                HStack(spacing: 0) {
                    Text("\(progress.done)")
                        .font(.system(size: 11, weight: .semibold))
                        .monospacedDigit()
                    Text("/\(progress.total)")
                        .font(.system(size: 11, weight: .semibold))
                        .monospacedDigit()
                        .opacity(0.55)
                }
                .foregroundStyle(idle ? Color.secondary : Color.blue)
            }
            .fixedSize()
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(active.progressTip)
            #if os(macOS)
            .help(active.progressTip)
            #endif
        } else if active.count > 0 {
            HStack(spacing: 3) {
                Image(systemName: "checkmark.square")
                    .font(.system(size: 12))
                Text("\(active.count)")
                    .font(.system(size: 11, weight: .semibold))
                    .monospacedDigit()
            }
            .fixedSize()
            .foregroundStyle(.blue)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(active.tip)
            #if os(macOS)
            .help(active.tip)
            #endif
        }
    }
}

/// A 12pt ring on a grey track: an arc each for done (green), failed (red) and in flight (blue),
/// clockwise from the top in that order; what is left of the track is the tasks not started. While a
/// task is running, a light segment runs along the blue arc, masked to it, so only the work in
/// progress moves (docs/mocks/session-row-task-motion, option A); a batch whose only in-flight tasks
/// are queued stays still.
struct SessionCreatedTasksRing: View {
    let progress: SessionCreatedTasksProgress
    /// Whether a task is running now — the flow runs only then; a queued-only or idle batch is still.
    let running: Bool

    /// The web's geometry (docs/mocks/session-row-task-progress): radius 5 in a 16-unit box, stroke
    /// 2.2. The badge renders the box at 12pt, so every length scales by 12/16.
    private let radius: Double = 5
    private let strokeWidth: Double = 2.2
    /// The hairline gap between arcs, in the ring's own arc-length units (radius 5), and the length
    /// of the light flow segment, in the same units.
    private let gap: Double = 0.9
    private let flowLength: Double = 3.4
    /// Seconds per flow cycle — the house period the breathing terminal uses.
    private let period: Double = 2.4
    private let frameInterval: Double = 1.0 / 30.0

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.liveRowCues) private var liveRowCues
    @Environment(\.colorScheme) private var colorScheme

    private var ringLength: Double { 2 * .pi * radius }
    private var gapFraction: Double { gap / ringLength }
    private var flowFraction: Double { flowLength / ringLength }

    var body: some View {
        ZStack {
            // The bare track: the tasks not started.
            Circle()
                .stroke(trackColor, style: StrokeStyle(lineWidth: stroke))
                .frame(width: ringDiameter, height: ringDiameter)
            // The arcs, clockwise from the top: done, failed, in flight.
            ForEach(segments) { segment in
                arc(segment)
            }
            if let flight = flight, running, shouldFlow {
                flow(flight)
            }
        }
        .frame(width: 12, height: 12)
    }

    /// One arc's trim, in fractions of the circle, clockwise from the top.
    private struct Segment: Identifiable {
        let key: String
        let start: Double
        let drawn: Double
        var id: String { key }
        var color: Color {
            switch key {
            case "done": return .green
            case "failed": return .red
            default: return .blue
            }
        }
    }

    private var segments: [Segment] {
        let parts: [(String, Int)] = [("done", progress.done), ("failed", progress.failed),
                                      ("inFlight", progress.inFlight)]
        var at = 0.0
        var out: [Segment] = []
        for (key, n) in parts where n > 0 {
            let length = Double(n) / Double(progress.total)
            // A hairline gap between arcs, so 1/2 reads as two halves; none on a ring that is one arc.
            let drawn = n == progress.total ? length : max(length - gapFraction, 0.01 / ringLength)
            out.append(Segment(key: key, start: at, drawn: drawn))
            at += length
        }
        return out
    }

    private var flight: Segment? { segments.first { $0.key == "inFlight" } }

    /// Whether the flow is drawn at all: off under Reduce Motion, and held still on a list that is
    /// not the page showing (see `liveRowCues`), exactly like the other ambient row motion.
    private var shouldFlow: Bool { !reduceMotion && liveRowCues }

    private var trackColor: Color { .secondary.opacity(0.4) }

    private var flowColor: Color {
        colorScheme == .dark
            ? Color(red: 11 / 255.0, green: 21 / 255.0, blue: 48 / 255.0).opacity(0.55)
            : Color.white.opacity(0.9)
    }

    private var stroke: CGFloat { strokeWidth * 12 / 16 }
    private var ringDiameter: CGFloat { radius * 2 * 12 / 16 }

    private func arc(_ segment: Segment) -> some View {
        Circle()
            .trim(from: segment.start, to: segment.start + segment.drawn)
            .stroke(segment.color, style: StrokeStyle(lineWidth: stroke, lineCap: .butt))
            .rotationEffect(.degrees(-90))
            .frame(width: ringDiameter, height: ringDiameter)
            .frame(width: 12, height: 12)
    }

    /// The light segment that runs along the blue arc, masked to it. Its phase is a pure function of
    /// wall-clock time (like `SpinnerGlyph`), so re-rendering a neighbour can never change its speed
    /// or restart it; the eased sweep runs from just before the blue arc's start to its end.
    private func flow(_ flight: Segment) -> some View {
        TimelineView(.animation(minimumInterval: frameInterval)) { context in
            let linear = context.date.timeIntervalSinceReferenceDate
                .truncatingRemainder(dividingBy: period) / period
            let eased = flowEase(linear)
            // From just before the blue arc's start to its end, one cycle.
            let start = flight.start - flowFraction + eased * (flight.drawn + flowFraction)
            // Masked to the blue arc: only the overlap is visible.
            let visibleStart = max(start, flight.start)
            let visibleEnd = min(start + flowFraction, flight.start + flight.drawn)
            if visibleEnd > visibleStart {
                Circle()
                    .trim(from: visibleStart, to: visibleEnd)
                    .stroke(flowColor, style: StrokeStyle(lineWidth: stroke, lineCap: .butt))
                    .rotationEffect(.degrees(-90))
                    .frame(width: ringDiameter, height: ringDiameter)
                    .frame(width: 12, height: 12)
            }
        }
    }
}

/// CSS `cubic-bezier(0.45, 0, 0.55, 1)` — the web's ease-in-out — solved for y at the given x in [0, 1].
private func flowEase(_ x: Double) -> Double {
    let c1x = 0.45, c1y = 0.0, c2x = 0.55, c2y = 1.0
    var t = x
    for _ in 0..<8 {
        let xErr = bezier(t, c1x, c2x) - x
        if abs(xErr) < 1e-7 { break }
        let d = bezierDerivative(t, c1x, c2x)
        if abs(d) < 1e-6 { break }
        t -= xErr / d
    }
    return bezier(t, c1y, c2y)
}

private func bezier(_ t: Double, _ c1: Double, _ c2: Double) -> Double {
    let mt = 1 - t
    return 3 * mt * mt * t * c1 + 3 * mt * t * t * c2 + t * t * t
}

private func bezierDerivative(_ t: Double, _ c1: Double, _ c2: Double) -> Double {
    let mt = 1 - t
    return 3 * mt * mt * c1 + 6 * mt * t * (c2 - c1) + 3 * t * t * (1 - c2)
}
