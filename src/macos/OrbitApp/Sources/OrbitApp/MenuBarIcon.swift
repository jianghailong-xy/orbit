import AppKit

/// The menu-bar item's glyph: the monochrome single-color Orbit mark — an open-line rounded
/// terminal (`>_`) encircled by a tilted orbital track and orbiting satellite, matching the
/// homepage mark.
///
/// Drawn in code rather than loaded from an asset: the macOS app ships no compiled asset catalog
/// (see `VectorMark`). The drawing handler re-runs at each backing scale, so it stays sharp on 1x
/// and Retina screens, and `isTemplate` lets the menu bar tint it for light and dark bars.
enum MenuBarIcon {
    static let image: NSImage = {
        // 18 pt canvas (~16.8 pt wide optical span) matches neighbouring macOS menu-bar marks.
        let side: CGFloat = 18
        let image = NSImage(size: NSSize(width: side, height: side), flipped: true) { _ in
            guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
            // Artwork is laid out in a 60-unit optical box centered on (32, 32), y down.
            let s = side / 60
            let center = CGPoint(x: side / 2, y: side / 2)
            func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
                CGPoint(x: center.x + (x - 32) * s, y: center.y + (y - 32) * s)
            }
            func deg(_ d: CGFloat) -> CGFloat { d * .pi / 180 }

            let strokeWidth = 4.0 * s
            let promptStrokeWidth = 3.8 * s

            ctx.setFillColor(NSColor.black.cgColor)
            ctx.setStrokeColor(NSColor.black.cgColor)
            ctx.setLineCap(.round)
            ctx.setLineJoin(.round)

            // Tilted orbital ellipse (-28°) broken cleanly behind the terminal frame and around
            // the orbiting satellite. Transforming the path rather than the CTM keeps the stroke
            // width uniform around the ellipse.
            let rx = 28.4 * s
            let ry = 15.6 * s
            let ellipseTransform = CGAffineTransform(translationX: center.x, y: center.y)
                .rotated(by: deg(-28))
                .scaledBy(x: rx, y: ry)

            ctx.setLineWidth(strokeWidth)
            for (startDeg, endDeg) in [(-72.8, -48.95), (-0.95, 60.85), (107.2, 240.85)] as [(CGFloat, CGFloat)] {
                let arc = CGMutablePath()
                // In flipped (y-down) coordinates, `clockwise: false` sweeps toward increasing angles.
                arc.addArc(center: .zero, radius: 1,
                           startAngle: deg(startDeg), endAngle: deg(endDeg),
                           clockwise: false, transform: ellipseTransform)
                ctx.addPath(arc)
                ctx.strokePath()
            }

            // Orbiting satellite centered on the tilted ellipse at t = -28°.
            let satAngle = deg(-28)
            let satCenter = CGPoint(x: cos(satAngle), y: sin(satAngle)).applying(ellipseTransform)
            let satRadius = 4.8 * s
            ctx.fillEllipse(in: CGRect(x: satCenter.x - satRadius, y: satCenter.y - satRadius,
                                       width: satRadius * 2, height: satRadius * 2))

            // Open-line rounded terminal frame (28×25 centered at 32, 32).
            let frameRect = CGRect(x: pt(18, 19.5).x, y: pt(18, 19.5).y,
                                   width: 28 * s, height: 25 * s)
            let framePath = CGPath(roundedRect: frameRect, cornerWidth: 7 * s, cornerHeight: 7 * s, transform: nil)
            ctx.addPath(framePath)
            ctx.strokePath()

            // Terminal prompt `>_` inside the frame.
            ctx.setLineWidth(promptStrokeWidth)
            ctx.beginPath()
            ctx.move(to: pt(24.8, 27.4))
            ctx.addLine(to: pt(30.0, 32.0))
            ctx.addLine(to: pt(24.8, 36.6))
            ctx.strokePath()

            ctx.beginPath()
            ctx.move(to: pt(33.2, 36.0))
            ctx.addLine(to: pt(39.4, 36.0))
            ctx.strokePath()

            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = "Orbitd"
        return image
    }()
}
