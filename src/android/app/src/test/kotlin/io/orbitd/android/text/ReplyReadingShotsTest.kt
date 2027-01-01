package io.orbitd.android.text

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.ui.OrbitTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** A reply's paragraphs, list, table, heading and links together, whole and while its last paragraph is still being written. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1100dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ReplyReadingShotsTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private fun show(dark: Boolean = false, content: @Composable () -> Unit) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = dark) {
                    Surface(color = MaterialTheme.colorScheme.background) { Column(Modifier.padding(16.dp)) { content() } }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun capture(name: String) {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        val output = File(root, "src/android/build/evidence/android-reply-reading").also { it.mkdirs() }
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    @Test fun aWholeReply() {
        show { MarkdownText(SAMPLE, open = {}) }
        capture("reply-light")
        show(dark = true) { MarkdownText(SAMPLE, open = {}) }
        capture("reply-dark")
    }

    /** The paragraph being written stands where it will stand once it ends. */
    @Test fun aParagraphDoesNotJumpWhenItEnds() {
        show { StreamingText("First one.\n\nSecond one.", open = {}) }
        capture("streaming-light")
        val writing = compose.onNodeWithText("Second one.").getUnclippedBoundsInRoot().top.value
        show { StreamingText("First one.\n\nSecond one.\n\nThird", open = {}) }
        val ended = compose.onNodeWithText("Second one.").getUnclippedBoundsInRoot().top.value
        assertEquals(ended, writing, 0.5f)
    }

    /** A code block is one from its first line: its lines stand where they will stand once it closes. */
    @Test fun aCodeBlockDoesNotJumpWhenItCloses() {
        for (before in listOf("## Before it\n\n", "Before it.\n\n", "Before it:\n", "")) aCodeBlockStays(before)
    }

    private fun aCodeBlockStays(before: String) {
        val open = "$before```text\nZadig\n├── Reforge"
        show { StreamingText(open, open = {}) }
        if (before.startsWith("#")) capture("streaming-fence-open")
        compose.onNodeWithText("```", substring = true).assertDoesNotExist()
        val writing = compose.onNodeWithText("Zadig\n├── Reforge").getUnclippedBoundsInRoot()
        show { StreamingText("$open\n```\n", open = {}) }
        if (before.startsWith("#")) capture("streaming-fence-closed")
        val closed = compose.onNodeWithText("Zadig\n├── Reforge").getUnclippedBoundsInRoot()
        assertEquals(before, closed.top.value, writing.top.value, 0.5f)
        assertEquals(before, closed.bottom.value, writing.bottom.value, 0.5f)
    }

    /** A table too, whatever stands above it. */
    @Test fun aTableDoesNotJumpWhenItCompletes() {
        for (before in listOf("## Before it\n\n", "Before it.\n\n", "Before it:\n", "")) {
            val open = "$before| Step | State |\n|---|---|\n| Build | passed |"
            show { StreamingText("$open\n|", open = {}) }
            if (before.startsWith("#")) capture("streaming-table-open")
            compose.onNodeWithText("|", substring = true).assertDoesNotExist()
            val writing = compose.onNodeWithText("passed").getUnclippedBoundsInRoot()
            show { StreamingText("$open\n\n", open = {}) }
            if (before.startsWith("#")) capture("streaming-table-complete")
            val complete = compose.onNodeWithText("passed").getUnclippedBoundsInRoot()
            assertEquals(before, complete.top.value, writing.top.value, 0.5f)
            assertEquals(before, complete.left.value, writing.left.value, 0.5f)
        }
    }

    private companion object {
        const val TASK = "orbit-task:34TqaiSUMbQfgTGgyTuNK"
        val SAMPLE = """
            可以启动：这 4 个新任务内容都已写清楚，也不依赖正在跑的任务。但我建议分批，不要现在一起启动，因为 orbit-ws01 已经很忙：24 核的负载约 87，内存只剩约 4 GB 可用。

            | 顺序 | 任务 | 原因 |
            |---|---|---|
            | 现在 | [反馈更新的实时提醒]($TASK) | 原因基本清楚，主要改服务端 |
            | 正在跑的 4 个完成后 | 先做[邀请页翻译]($TASK)再说 | 都要跑网页、Mac/iPhone 和 Android 的测试，比较重 |
            | **最后** | 等机器空下来 | 要查偶发失败的原因，机器太忙会干扰判断 |

            ### 后面两批

            我会按顺序启动，不再另外问你：

            1. **之前启动的 4 个任务都完成后**：启动[只读成员的恢复按钮]($TASK)和[邀请页翻译]($TASK)。
            2. **这些都跑完、机器空下来后**：启动[测试脚本和 Go 测试]($TASK)验证。

            如果有任务失败，我会先查原因并告诉你。

            所有改动在合并进 `main` 之前，我都会先问你。
        """.trimIndent()
    }
}
