package io.orbitd.android.core.attachments

import kotlin.math.max
import kotlin.math.min

/**
 * Geometry for the full-screen image viewer (OrbitKit `ImageViewerGeometry`).
 *
 * At zoom 1 an image is aspect-fit — except a long one, a screenshot of a whole page, which fills the
 * width instead: fitted whole it would be a sliver down the middle of the screen. What overflows is
 * scrolled through, starting at the top.
 *
 * Offsets are the image centre's displacement from the viewport centre in pixels. The viewer draws the
 * current page at [restOffsetY] plus a pan, so a pan of zero is where the page rests: centred, or top
 * edge at the top for a long image.
 */
data class ImageViewerGeometry(
    val imageWidth: Double,
    val imageHeight: Double,
    val viewportWidth: Double,
    val viewportHeight: Double,
    /** Height over width past which an image counts as long, for a viewport that is not the screen. */
    val longerThan: Double? = null,
) {
    /**
     * Longer, for its width, than the screen is — measured against the screen's long side over its
     * short side rather than the viewport as it stands, because turned to landscape an ordinary photo
     * is taller than the viewport's shape too, and should still just fit.
     */
    val fillsWidth: Boolean
        get() {
            if (imageWidth <= 0 || imageHeight <= 0 || viewportWidth <= 0 || viewportHeight <= 0) return false
            if (longerThan != null) return imageHeight > longerThan * imageWidth
            return imageHeight * min(viewportWidth, viewportHeight) > max(viewportWidth, viewportHeight) * imageWidth
        }

    /** The image's size at zoom 1. Zero until both sizes are known. */
    val restWidth: Double get() = imageWidth * restScale
    val restHeight: Double get() = imageHeight * restScale

    /** How far a long image scrolls: its rest height past the viewport. Zero when it fits (including < 1px rounding). */
    val travel: Double
        get() {
            val overflow = restHeight - viewportHeight
            return if (overflow >= 1.0) overflow else 0.0
        }

    /** The offset that puts the image's top edge at the top of the viewport; zero (centred) when it fits. */
    val restOffsetY: Double get() = travel / 2.0

    /** A scroll pan held to the image: 0 shows its top, `-travel` its bottom. */
    fun clampedScroll(y: Double): Double = min(0.0, max(-travel, y))

    /** A scroll pan under the finger, giving a little past either end instead of stopping dead. */
    fun rubberBanded(y: Double): Double = when {
        y > 0.0 -> y * RESISTANCE
        y < -travel -> -travel + (y + travel) * RESISTANCE
        else -> y
    }

    /**
     * The pan once zoom goes from [rescaledFrom] to [to], keeping the point at the centre of the
     * viewport where it is. Back at zoom 1 there is nothing to pan sideways, and a long image stays
     * inside its scroll range.
     */
    fun pan(x: Double, y: Double, rescaledFrom: Double, to: Double): PanOffset {
        if (rescaledFrom <= 0.0) return PanOffset(0.0, 0.0)
        val k = to / rescaledFrom
        val rescaledY = (restOffsetY + y) * k - restOffsetY
        return if (to > 1.0) PanOffset(x * k, rescaledY) else PanOffset(0.0, clampedScroll(rescaledY))
    }

    private val restScale: Double
        get() {
            if (imageWidth <= 0 || imageHeight <= 0 || viewportWidth <= 0 || viewportHeight <= 0) return 0.0
            val widthScale = viewportWidth / imageWidth
            return if (fillsWidth) widthScale else min(widthScale, viewportHeight / imageHeight)
        }

    data class PanOffset(val x: Double, val y: Double)

    companion object {
        /** How much of a drag past an end still moves the image; the viewer's paging edge uses the same. */
        const val RESISTANCE = 0.35
    }
}
