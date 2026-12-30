import SwiftUI
import OrbitKit
#if os(macOS)
import AppKit
import QuartzCore
#endif

/// A list row's badge for the tasks its session created, while any is running, queued or still open:
/// a progress ring and `done/total` (`SessionCreatedTasksActive.progress`;
/// docs/mocks/session-row-task-progress), in the running blue while a task is in flight and grey
/// while none is (docs/mocks/session-row-task-idle), its tip saying how many are done, run, wait,
/// are open and failed. From a control plane that sends no tallies, the Tasks strip's checkbox and
/// the in-flight count (docs/mocks/session-row-running-tasks). Nothing once every task has finished.
struct SessionCreatedTasksBadge: View {
    let active: SessionCreatedTasksActive

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.liveRowCues) private var liveRowCues
    @Environment(\.l10n) private var l10n

    @ViewBuilder var body: some View {
        if let progress = active.progress {
            let idle = progress.inFlight == 0
            HStack(spacing: 3) {
                SessionCreatedTasksRing(progress: progress,
                                        flow: active.animatesFlow(reduceMotion: reduceMotion, liveCues: liveRowCues))
                HStack(spacing: 0) {
                    Text("\(progress.done)")
                        .font(.orbitRowNote.weight(.semibold))
                        .monospacedDigit()
                    Text("/\(progress.total)")
                        .font(.orbitRowNote.weight(.semibold))
                        .monospacedDigit()
                        .opacity(0.55)
                }
                .foregroundStyle(idle ? Color.secondary : Color.blue)
            }
            .fixedSize()
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(active.progressTip(l10n: l10n))
            #if os(macOS)
            .orbitTooltip(active.progressTip(l10n: l10n), delay: OrbitTooltipDefaults.textDelay)
            #endif
        } else if active.count > 0 {
            HStack(spacing: 3) {
                Image(systemName: "checkmark.square")
                    .font(.orbitLabel)
                Text("\(active.count)")
                    .font(.orbitRowNote.weight(.semibold))
                    .monospacedDigit()
            }
            .fixedSize()
            .foregroundStyle(.blue)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(active.tip(l10n: l10n))
            #if os(macOS)
            .orbitTooltip(active.tip(l10n: l10n), delay: OrbitTooltipDefaults.textDelay)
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
    /// Whether the flow segment runs — decided once by the badge (`SessionCreatedTasksActive.animatesFlow`),
    /// so the ring draws only what it is told.
    let flow: Bool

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
    #if !os(macOS)
    private let frameInterval: Double = 1.0 / 30.0
    #endif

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
            if let flight = flight, flow {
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
        #if os(macOS)
        MacRingFlowLayerView(flightStart: flight.start, flightDrawn: flight.drawn,
                             flowFraction: flowFraction, strokeWidth: stroke,
                             ringDiameter: ringDiameter, color: flowColor, period: period)
            .frame(width: 12, height: 12)
        #else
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
        #endif
    }
}

#if os(macOS)
/// GPU-composited CoreAnimation sweep masked to the in-flight arc on macOS (avoids 30Hz `TimelineView`
/// AttributeGraph invalidations across the session list).
private struct MacRingFlowLayerView: NSViewRepresentable {
    let flightStart: Double
    let flightDrawn: Double
    let flowFraction: Double
    let strokeWidth: CGFloat
    let ringDiameter: CGFloat
    let color: Color
    let period: Double

    func makeNSView(context: Context) -> RingFlowNSView {
        RingFlowNSView(flightStart: flightStart, flightDrawn: flightDrawn, flowFraction: flowFraction,
                       strokeWidth: strokeWidth, ringDiameter: ringDiameter, color: color, period: period)
    }

    func updateNSView(_ view: RingFlowNSView, context: Context) {
        view.update(flightStart: flightStart, flightDrawn: flightDrawn, flowFraction: flowFraction,
                    strokeWidth: strokeWidth, ringDiameter: ringDiameter, color: color, period: period)
    }

    final class RingFlowNSView: NSView {
        private let maskArc = CAShapeLayer()
        private let flowArc = CAShapeLayer()
        private var flightStart: Double
        private var flightDrawn: Double
        private var flowFraction: Double
        private var strokeWidth: CGFloat
        private var ringDiameter: CGFloat
        private var currentColor: Color
        private var currentNSColor: NSColor
        private var period: Double

        override var intrinsicContentSize: NSSize { NSSize(width: 12, height: 12) }

        init(flightStart: Double, flightDrawn: Double, flowFraction: Double,
             strokeWidth: CGFloat, ringDiameter: CGFloat, color: Color, period: Double) {
            self.flightStart = flightStart
            self.flightDrawn = flightDrawn
            self.flowFraction = flowFraction
            self.strokeWidth = strokeWidth
            self.ringDiameter = ringDiameter
            self.currentColor = color
            self.currentNSColor = NSColor(color)
            self.period = period
            super.init(frame: CGRect(x: 0, y: 0, width: 12, height: 12))
            wantsLayer = true
            layer?.masksToBounds = false

            maskArc.fillColor = nil
            maskArc.strokeColor = NSColor.black.cgColor
            maskArc.lineCap = .butt
            maskArc.frame = CGRect(x: 0, y: 0, width: 12, height: 12)
            layer?.mask = maskArc

            flowArc.fillColor = nil
            flowArc.lineCap = .butt
            flowArc.bounds = CGRect(x: 0, y: 0, width: 12, height: 12)
            flowArc.position = CGPoint(x: 6, y: 6)
            flowArc.anchorPoint = CGPoint(x: 0.5, y: 0.5)
            layer?.addSublayer(flowArc)

            rebuildGeometry()
            applyStrokeColor()
            ensureAnimation()
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError() }

        override func viewDidChangeEffectiveAppearance() {
            super.viewDidChangeEffectiveAppearance()
            applyStrokeColor()
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil {
                applyStrokeColor()
                ensureAnimation()
            }
        }

        func update(flightStart: Double, flightDrawn: Double, flowFraction: Double,
                    strokeWidth: CGFloat, ringDiameter: CGFloat, color: Color, period: Double) {
            let geomChanged = flightStart != self.flightStart || flightDrawn != self.flightDrawn
                || flowFraction != self.flowFraction || strokeWidth != self.strokeWidth
                || ringDiameter != self.ringDiameter || period != self.period
            if geomChanged {
                self.flightStart = flightStart
                self.flightDrawn = flightDrawn
                self.flowFraction = flowFraction
                self.strokeWidth = strokeWidth
                self.ringDiameter = ringDiameter
                self.period = period
                rebuildGeometry()
                flowArc.removeAnimation(forKey: "flow")
            }
            if color != currentColor {
                currentColor = color
                currentNSColor = NSColor(color)
                applyStrokeColor()
            }
            ensureAnimation()
        }

        private func rebuildGeometry() {
            let center = CGPoint(x: 6, y: 6)
            let radius = ringDiameter / 2
            let twoPi = Double.pi * 2.0
            let top = Double.pi / 2.0

            let maskPath = CGMutablePath()
            maskPath.addArc(center: center, radius: radius,
                            startAngle: top - flightStart * twoPi,
                            endAngle: top - (flightStart + flightDrawn) * twoPi,
                            clockwise: true)
            maskArc.path = maskPath
            maskArc.lineWidth = strokeWidth + 1

            let flowPath = CGMutablePath()
            flowPath.addArc(center: center, radius: radius,
                            startAngle: top,
                            endAngle: top - flowFraction * twoPi,
                            clockwise: true)
            flowArc.path = flowPath
            flowArc.lineWidth = strokeWidth
        }

        private func applyStrokeColor() {
            effectiveAppearance.performAsCurrentDrawingAppearance {
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                self.flowArc.strokeColor = self.currentNSColor.cgColor
                CATransaction.commit()
            }
        }

        private func ensureAnimation() {
            guard flowArc.animation(forKey: "flow") == nil else { return }
            let twoPi = Double.pi * 2.0
            let anim = CABasicAnimation(keyPath: "transform.rotation.z")
            anim.fromValue = -(flightStart - flowFraction) * twoPi
            anim.toValue = -(flightStart + flightDrawn) * twoPi
            anim.duration = period
            anim.repeatCount = .infinity
            anim.timingFunction = CAMediaTimingFunction(controlPoints: 0.45, 0.0, 0.55, 1.0)
            anim.isRemovedOnCompletion = false
            anim.timeOffset = Date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: period)
            flowArc.add(anim, forKey: "flow")
        }
    }
}
#endif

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
