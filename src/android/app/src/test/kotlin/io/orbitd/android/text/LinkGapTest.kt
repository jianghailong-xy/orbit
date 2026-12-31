package io.orbitd.android.text

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.ui.OrbitTheme
import org.commonmark.node.AbstractVisitor
import org.commonmark.node.Link
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** The room beside an inline reference or file, only where it touches a word (web `rehypeReferenceGaps`). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h900dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LinkGapTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val task = "orbit-task:34TqaiSUMbQfgTGgyTuNK"

    private fun gaps(source: String): Pair<Boolean, Boolean> {
        var link: Link? = null
        markdownParser.parse(source).accept(object : AbstractVisitor() {
            override fun visit(node: Link) { link = node }
        })
        return linkGaps(link!!)
    }

    @Test fun aLinkNeedsRoomOnlyWhereItTouchesAWord() {
        assertEquals(true to true, gaps("修复已经合入[存储驱动]($task)仍然显示"))
        assertEquals(true to true, gaps("改了[LoginPage.tsx](src/pages/LoginPage.tsx)里的跳转"))
        assertEquals(false to false, gaps("修复已经合入，[存储驱动]($task)。"))
        assertEquals(false to false, gaps("Merged; [Storage driver]($task) still runs."))
        assertEquals(false to false, gaps("[存储驱动]($task)"))
    }

    @Test fun aNeighbourIsReadThroughBold() {
        assertEquals(true to false, gaps("**合入**[存储驱动]($task)"))
    }

    @Test fun aLinkAloneInBoldReadsTheWordsOutsideIt() {
        assertEquals(true to true, gaps("合入**[存储驱动]($task)**上线"))
        assertEquals(false to false, gaps("合入，**[存储驱动]($task)**。"))
    }

    @Test fun theRoomIsDrawnOnBothSides() {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Surface(color = MaterialTheme.colorScheme.background) {
                        Column(Modifier.padding(16.dp)) {
                            MarkdownText(source = SAMPLE.replace("TASK", task), open = {})
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        capture("link-gap")

        val layouts = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText("合入", substring = true).fetchSemanticsNode()
            .config[SemanticsActions.GetTextLayoutResult].action!!(layouts)
        val layout = layouts.single()
        val text = layout.layoutInput.text.text
        val em = with(layout.layoutInput.density) { layout.layoutInput.style.fontSize.toPx() }
        val gaps = text.indices.filter { text[it] == '\u200B' }
        assertEquals(2, gaps.size)
        for (at in gaps) assertEquals(0.2f * em, layout.getBoundingBox(at).width, 1f)
    }

    private fun capture(name: String) {
        val root = generateSequence(File(System.getProperty("user.dir") ?: ".")) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        val output = File(root, "src/android/build/evidence/android-link-gap-shots").also { it.mkdirs() }
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    private companion object {
        val SAMPLE = """
            修复已合入[存储驱动](TASK)仍然显示。

            修复已完成，[存储驱动](TASK)。

            改了[LoginPage.tsx](src/pages/LoginPage.tsx)里的跳转。

            Merged; [Storage driver](TASK) still runs.

            这次失败已经处理好了，这个[放开池 slug 的写入口任务](TASK)在重启后已经跑起来了。
        """.trimIndent()
    }
}
