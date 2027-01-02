import Foundation

/// Where and how large the macOS image preview draws a picture, by the web lightbox's rules
/// (src/web/src/components/ui/ImagePreview.tsx), kept out of the view because only this package builds and
/// tests on Linux.
///
/// Scale 1 is the picture's actual size: one of its pixels on one of the screen's, so a screenshot's words
/// read at the size they were written. A picture opens at its actual size or at the fit, whichever is
/// larger: one larger than the area opens from its top-left corner and is scrolled or dragged through; a
/// small one is enlarged to the fit, never past two screen pixels to one of its own.
///
/// Sizes are in points; offsets are the picture centre's displacement from the area's centre, as SwiftUI's
/// `.offset` takes them.
public struct LightboxGeometry: Equatable, Sendable {
    /// The picture at scale 1: its pixels over the screen's backing scale.
    public let imageWidth: Double
    public let imageHeight: Double
    public let areaWidth: Double
    public let areaHeight: Double
    /// Where the visible part of the area ends at the bottom: the top of the controls bar under the
    /// picture, less a gap. A picture that fits is lifted clear of it.
    public let visibleBottom: Double
    public let backingScale: Double
    /// When true, the picture opens scaled down if needed so the whole picture fits above
    /// `visibleBottom` (used for landing card screenshots on Mac).
    public let fitsWhole: Bool

    public static let maxScale = 50.0
    /// A zoom button's step: the scale times or over 1.5.
    public static let step = 1.5

    public init(imageWidth: Double, imageHeight: Double, areaWidth: Double, areaHeight: Double,
                visibleBottom: Double? = nil, backingScale: Double, fitsWhole: Bool = false) {
        self.imageWidth = imageWidth
        self.imageHeight = imageHeight
        self.areaWidth = areaWidth
        self.areaHeight = areaHeight
        self.visibleBottom = min(areaHeight, visibleBottom ?? areaHeight)
        self.backingScale = max(1, backingScale)
        self.fitsWhole = fitsWhole
    }

    /// The whole picture in the area's width and 70% of its height (or `visibleBottom` when
    /// `fitsWhole` is set, if tighter), never above `backingScale`.
    public var fit: Double {
        guard imageWidth > 0, imageHeight > 0, areaWidth > 0, areaHeight > 0 else { return 1 }
        let maxHeight = fitsWhole && visibleBottom > 0 ? min(areaHeight * 0.7, visibleBottom) : areaHeight * 0.7
        return min(backingScale, areaWidth / imageWidth, maxHeight / imageHeight)
    }

    /// The scale a picture opens at: whole when `fitsWhole` is set, else at least its actual size.
    public var openingScale: Double { fitsWhole ? fit : max(1, fit) }

    /// The smallest a zoom out goes: the fit, or the actual size when that is smaller still.
    public var minScale: Double { min(1, fit) }

    public func clampedScale(_ scale: Double) -> Double {
        min(Self.maxScale, max(minScale, scale))
    }

    /// Where a picture opens: centred when it fits, else from its top-left corner.
    public var openingOffset: (x: Double, y: Double) {
        rested(scale: openingScale, x: .infinity, y: .infinity)
    }

    /// The offset a picture at `scale` comes to rest at from `x`, `y`: centred on an axis it fits (lifted
    /// clear of the controls bar), else held so it covers the area with no gap at either edge.
    public func rested(scale: Double, x: Double, y: Double) -> (x: Double, y: Double) {
        (Self.rest(size: imageWidth * scale, start: 0, end: areaWidth, visibleEnd: areaWidth, offset: x),
         Self.rest(size: imageHeight * scale, start: 0, end: areaHeight, visibleEnd: visibleBottom, offset: y))
    }

    /// The offset once the scale goes from `scale` to `newScale` around the area's centre, at rest.
    public func zoomed(from scale: Double, to newScale: Double, x: Double, y: Double) -> (x: Double, y: Double) {
        guard scale > 0 else { return rested(scale: newScale, x: 0, y: 0) }
        let k = newScale / scale
        return rested(scale: newScale, x: x * k, y: y * k)
    }

    /// The web's `rest` on one axis of the area from `start` to `end`, whose visible part ends at `visibleEnd`.
    static func rest(size: Double, start: Double, end: Double, visibleEnd: Double, offset: Double) -> Double {
        let center = (start + end) / 2
        if size <= visibleEnd - start { return min(0, visibleEnd - center - size / 2) }
        return min(start - center + size / 2, max(visibleEnd - center - size / 2, offset))
    }
}
