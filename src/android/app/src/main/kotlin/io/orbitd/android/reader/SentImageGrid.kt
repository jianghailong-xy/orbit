package io.orbitd.android.reader

/**
 * Layout rules for a user turn's multi-image thumbnail grid (two or more sent images),
 * matching iOS/macOS `SentImageGrid`:
 * - 4 images form a balanced 2×2 grid rather than wrapping into a 3+1 orphan row;
 * - 2 images sit side by side;
 * - 3 and 5+ images use up to 3 columns with trailing-aligned partial rows.
 *
 * Tile sizes fit inside a 360 dp Android phone's user-turn column (268 dp after 32 dp horizontal
 * padding and the 60 dp trailing gutter) without forcing an unplanned wrap.
 */
internal object SentImageGrid {
    const val SPACING_DP = 6
    const val BUBBLE_GAP_DP = 8
    const val CORNER_RADIUS_DP = 10

    fun columns(count: Int): Int = when {
        count <= 1 -> 1
        count == 2 || count == 4 -> 2
        else -> 3
    }

    fun tileSideDp(count: Int): Int = if (columns(count) == 2) 122 else 84

    fun rowWidthDp(count: Int): Int {
        val cols = columns(count)
        return cols * tileSideDp(count) + (cols - 1).coerceAtLeast(0) * SPACING_DP
    }
}
