package io.orbitd.android.directory

import kotlin.math.max
import kotlin.math.min

/**
 * Where a swiped session or project row goes under the finger and when it is let go (exact port of iOS OrbitKit `RowSwipeGeometry`).
 *
 * Offsets are the row's horizontal displacement in dp: positive slides the row right to show the leading actions, negative left to
 * show the trailing ones. A side's width is how far the row slides to show all of its buttons, margins included ([openWidth]); zero
 * when that side has none.
 */
internal data class RowSwipeGeometry(
    val leadingWidth: Double,
    val trailingWidth: Double,
    /** The row's width in dp, which a full swipe is measured against. */
    val rowWidth: Double,
    /** Whether a long swipe right performs the first leading action, as iOS `allowsFullSwipe` does. */
    val leadingFullSwipe: Boolean,
) {
    /** Where a let-go row comes to rest. */
    enum class Rest {
        CLOSED,
        LEADING,
        TRAILING,
        /** Slid all the way across: the first leading action runs. */
        FULL_SWIPE,
    }

    /**
     * The offset for a finger that has moved the row to [raw]: one-to-one up to either side's width, and past it only grudgingly,
     * the way a scroll view gives past its end — except toward a full swipe, which follows the finger. A side with no buttons gives
     * only that little.
     */
    fun dragged(raw: Double): Double {
        if (raw > leadingWidth) {
            if (leadingFullSwipe && leadingWidth > 0.0) return raw
            return leadingWidth + (raw - leadingWidth) * RESISTANCE
        }
        if (raw < -trailingWidth) {
            return -trailingWidth + (raw + trailingWidth) * RESISTANCE
        }
        return raw
    }

    /** Past this, letting go performs the first leading action: over halfway across the row, and never before a slot's width beyond the open buttons. */
    val fullSwipePoint: Double
        get() = max(leadingWidth + SLOT, rowWidth * 0.6)

    fun isFullSwipe(offset: Double): Boolean =
        leadingFullSwipe && leadingWidth > 0.0 && offset >= fullSwipePoint

    /**
     * Where the row settles when the finger lifts at [offset], moving at [velocity] dp/s: open if it was more than half way out or
     * flicked outward, shut if it was flicked back or barely moved.
     */
    fun rest(offset: Double, velocity: Double): Rest {
        if (isFullSwipe(offset)) return Rest.FULL_SWIPE
        if (offset > 0.0 && leadingWidth > 0.0) {
            if (velocity > FLICK) return Rest.LEADING
            if (velocity < -FLICK) return Rest.CLOSED
            return if (offset > leadingWidth / 2.0) Rest.LEADING else Rest.CLOSED
        }
        if (offset < 0.0 && trailingWidth > 0.0) {
            if (velocity < -FLICK) return Rest.TRAILING
            if (velocity > FLICK) return Rest.CLOSED
            return if (-offset > trailingWidth / 2.0) Rest.TRAILING else Rest.CLOSED
        }
        return Rest.CLOSED
    }

    /** The offset a rest is drawn at; a full swipe carries the row off the screen. */
    fun offset(at: Rest): Double = when (at) {
        Rest.CLOSED -> 0.0
        Rest.LEADING -> leadingWidth
        Rest.TRAILING -> -trailingWidth
        Rest.FULL_SWIPE -> rowWidth
    }

    companion object {
        /** Each button sits in a slot at least this wide (wider only for a title that needs it), [GAP] from the screen edge, its neighbour and the slid row. */
        const val SLOT = 60.0
        const val GAP = 10.0

        /** The distance over which a button grows in. */
        const val GROWTH = 30.0

        /** How much of a drag past a side's width still moves the row. */
        private const val RESISTANCE = 0.3

        /** A lift faster than this (dp/s) decides the rest by its direction alone. */
        private const val FLICK = 400.0

        /** How far a row slides to show buttons in slots this wide: the gap at the screen edge, between slots and before the row. */
        fun openWidth(slots: List<Double>): Double {
            if (slots.isEmpty()) return 0.0
            return slots.sum() + GAP * (slots.size + 1)
        }

        /**
         * How far a side's button has grown in, 0 to 1, with the row slid [revealed] dp: button [index], counted from the screen edge
         * inward, grows from a dot over the last [GROWTH] dp before its slot is clear of the row — so the outermost comes first and
         * each next one follows, and the same distance shrinks them away as the row shuts.
         */
        fun reveal(index: Int, slots: List<Double>, revealed: Double): Double {
            if (index < 0 || index >= slots.size) return 0.0
            val clear = openWidth(slots.take(index + 1))
            return min(1.0, max(0.0, (revealed - (clear - GROWTH)) / GROWTH))
        }

        /** How a grown-in fraction shows: the button is drawn at that scale, and fades in a little ahead of it. */
        fun revealOpacity(reveal: Double): Double =
            if (reveal <= 0.0) 0.0 else min(1.0, 0.15 + 0.85 * reveal)
    }
}
