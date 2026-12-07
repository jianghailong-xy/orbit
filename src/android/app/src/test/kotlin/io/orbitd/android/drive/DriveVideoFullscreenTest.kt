package io.orbitd.android.drive

import androidx.media3.common.VideoSize
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure unit tests for Drive video fullscreen orientation selection. */
class DriveVideoFullscreenTest {
    @Test fun portraitVideoDetectionAccountsForAspectRatio() {
        assertFalse(isPortraitVideo(VideoSize.UNKNOWN))
        assertFalse(isPortraitVideo(VideoSize(1920, 1080)))
        assertTrue(isPortraitVideo(VideoSize(1080, 1920)))
        assertFalse(isPortraitVideo(VideoSize(1080, 1080)))
        // Non-square pixels: 1000x1200 with pixel aspect ratio 1.5 displays as 1500x1200 (landscape).
        assertFalse(isPortraitVideo(VideoSize(1000, 1200, 1.5f)))
        // Non-square pixels: 1200x1000 with pixel aspect ratio 0.5 displays as 600x1000 (portrait).
        assertTrue(isPortraitVideo(VideoSize(1200, 1000, 0.5f)))
    }
}
