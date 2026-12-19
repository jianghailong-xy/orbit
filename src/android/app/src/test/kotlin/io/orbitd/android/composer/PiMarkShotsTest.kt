package io.orbitd.android.composer

import android.content.ComponentName
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.ui.OrbitTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import kotlin.math.roundToInt

/** Pi's tile (pi.dev's mark in white on #111111) beside other engines' tiles in light and dark, named from ENGINE_CLI_NAMES.
 * Shots go to src/android/build/evidence/pi-mark. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h200dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PiMarkShotsTest {
    @get:Rule(order = 0)
    val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }

    @get:Rule(order = 1)
    val compose = createComposeRule()

    @Test fun light() = shot(darkTheme = false, name = "pi-mark-light")
    @Test fun dark() = shot(darkTheme = true, name = "pi-mark-dark")

    private fun shot(darkTheme: Boolean, name: String) {
        var rootView: android.view.View? = null
        compose.setContent {
            OrbitTheme(darkTheme = darkTheme) {
                rootView = LocalView.current
                Row(
                    Modifier.background(MaterialTheme.colorScheme.background).padding(16.dp),
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    for (engine in listOf(ProviderEngines.CLAUDE, ProviderEngines.CODEX, ProviderEngines.CURSOR, ProviderEngines.GROK, ProviderEngines.PI)) {
                        val label = ProviderEngines.ENGINE_CLI_NAMES.getValue(engine)
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            ProviderMark(AgentBrand.of(engine), label, 56.dp, Modifier.testTag("mark:$engine"))
                            Text(label, color = MaterialTheme.colorScheme.onBackground, style = MaterialTheme.typography.labelMedium,
                                modifier = Modifier.padding(top = 6.dp))
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        val view = checkNotNull(rootView)
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))

        // The mark's top bar (24-unit box: x 1.5–17.25, y 1.5–6.75) is white; its empty upper-right corner is Pi's dark.
        val pi = compose.onNodeWithTag("mark:${ProviderEngines.PI}").fetchSemanticsNode().boundsInRoot
        val glyph = pi.width * 0.56f
        val gx = pi.center.x - glyph / 2
        val gy = pi.center.y - glyph / 2
        fun px(ux: Float, uy: Float) = bitmap.getPixel((gx + ux / 24f * glyph).roundToInt(), (gy + uy / 24f * glyph).roundToInt())
        val ink = px(8f, 4f)
        val ground = px(20f, 4f)
        assertTrue("Pi's mark is white (${Integer.toHexString(ink)})", android.graphics.Color.red(ink) > 230)
        assertTrue("Pi's tile is #111111 (${Integer.toHexString(ground)})", android.graphics.Color.red(ground) in 0x08..0x20)

        val root = generateSequence(File(System.getProperty("user.dir")!!)) { it.parentFile }.first { File(it, "src/android").isDirectory }
        val output = File(root, "src/android/build/evidence/pi-mark").also { it.mkdirs() }
        val file = File(output, "$name.png")
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        assertTrue("$name: no PNG written", file.length() > 0)
        println("shot $name ${bitmap.width}x${bitmap.height} -> $file")
    }
}
