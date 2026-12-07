package io.orbitd.android.navigation

import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Android Settings buttons match iOS (`CompactShell.swift` `DrawerCircleGlyph` + SF Symbol `gearshape`):
 * `ic_settings` draws a closed gear outline with a center ring (not sun rays), and the drawer's raised Settings disc
 * stays lighter than the drawer in both themes (white in light, `surfaceVariant` in dark). */
class SettingsIconTest {
    private fun source(path: String): String {
        var dir: File? = File("").absoluteFile
        while (dir != null) {
            File(dir, path).takeIf { it.isFile }?.let { return it.readText() }
            dir = dir.parentFile
        }
        error("$path not found")
    }

    @Test fun settingsIconIsAGearOutlineWithCenterRing() {
        val xml = source("app/src/main/res/drawable/ic_settings.xml")
        assertTrue("ic_settings should have an outer gear contour and an inner ring", "<path ".toRegex().findAll(xml).count() == 2)
        assertTrue("inner ring should be centered at (12, 12)", xml.contains("M12,9A3,3 0,1 0,12,15A3,3 0,1 0,12,9Z"))
        assertFalse("old sun rays must not remain", xml.contains("M12,2V5"))
    }

    @Test fun raisedDrawerDiscStaysLighterThanDrawerInBothThemes() {
        val chrome = source("app/src/main/kotlin/io/orbitd/android/navigation/DrawerChrome.kt")
        assertTrue(chrome.contains("colors.surface.luminance() < 0.5f -> colors.surfaceVariant"))
        assertTrue(chrome.contains("else -> Color.White"))
    }
}
