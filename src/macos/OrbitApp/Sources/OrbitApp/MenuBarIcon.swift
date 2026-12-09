import AppKit

/// The menu-bar item's glyph: a multi-agent orbital mark — two orbiting agent satellites along an
/// open circular track around a central control-plane core.
///
/// Drawn in code rather than loaded from an asset: the macOS app ships no compiled asset catalog
/// (see `VectorMark`). The drawing handler re-runs at each backing scale, so it stays sharp on 1x
/// and Retina screens, and `isTemplate` lets the menu bar tint it for light and dark bars.
enum MenuBarIcon {
    static let image: NSImage = {
        // 18 pt canvas (~15.7 pt optical diameter) matches neighbouring macOS menu-bar marks.
        let side: CGFloat = 18
        let image = NSImage(size: NSSize(width: side, height: side), flipped: true) { _ in
            guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
            // Artwork is laid out in a 64-unit box, y down.
            let s = side / 64
            let center = CGPoint(x: 32 * s, y: 32 * s)
            let orbitRadius = 25.5 * s
            let strokeWidth = 4.8 * s

            ctx.setFillColor(NSColor.black.cgColor)
            ctx.setStrokeColor(NSColor.black.cgColor)
            ctx.setLineWidth(strokeWidth)
            ctx.setLineCap(.round)

            // Two symmetric orbital arcs broken cleanly around the two satellites (-42° and 138°).
            // In flipped (y-down) coordinates, `clockwise: false` sweeps toward increasing angles.
            func deg(_ d: CGFloat) -> CGFloat { d * .pi / 180 }

            ctx.beginPath()
            ctx.addArc(center: center, radius: orbitRadius,
                       startAngle: deg(-10), endAngle: deg(108), clockwise: false)
            ctx.strokePath()

            ctx.beginPath()
            ctx.addArc(center: center, radius: orbitRadius,
                       startAngle: deg(170), endAngle: deg(288), clockwise: false)
            ctx.strokePath()

            // Central control-plane core.
            func fillCircle(cx: CGFloat, cy: CGFloat, r: CGFloat) {
                ctx.fillEllipse(in: CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2))
            }
            fillCircle(cx: center.x, cy: center.y, r: 8.8 * s)

            // Two orbiting agent satellites on opposite sides of the track.
            let sat1Angle = deg(-42)
            fillCircle(cx: center.x + orbitRadius * cos(sat1Angle),
                       cy: center.y + orbitRadius * sin(sat1Angle),
                       r: 6.4 * s)

            let sat2Angle = deg(138)
            fillCircle(cx: center.x + orbitRadius * cos(sat2Angle),
                       cy: center.y + orbitRadius * sin(sat2Angle),
                       r: 5.4 * s)

            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = "Orbitd"
        return image
    }()
}
