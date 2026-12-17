package io.orbitd.android.reader

import android.graphics.Bitmap
import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.text.MarkdownText
import io.orbitd.android.translation.InterleavedReply
import io.orbitd.android.ui.OrbitTheme
import org.junit.Rule
import org.junit.Test
import java.io.File

/**
 * Real-device emulator screenshots of the Option A reading typography ramp (16sp/25.5sp prose,
 * 0.88em inline code chips, SemiBold/Medium weights, asymmetric heading spacing, and 13sp/20sp
 * bilingual English originals with 5dp/14dp rhythm) in both light and dark modes.
 */
class ReadingTypographyShotsDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    private val bilingualPairs: List<Translation.BilingualPair> by lazy {
        val zh = """
            ### Android 工具卡片改动

            - [ToolDisplay.kt](src/android/app/src/main/kotlin/io/orbitd/android/reader/ToolDisplay.kt)：移植了 OrbitKit 的 `ToolDisplay` 和 `MonospaceOutputLayout` —— 色调映射（`read`/`exec`/`write`/`agent`/`plain`）、图标、两段式路径拆分（`base` + `…/dir/`）、行范围徽标（`L1–121`）、Bash 描述 / 不换行的命令摘要、带上下文折叠和行号的 LCS 行差异，以及可折叠的输出边界。
            - [ToolCardView.kt](src/android/app/src/main/kotlin/io/orbitd/android/reader/ToolCardView.kt)：构建了紧凑的单行可点击工具行（▸ 箭头、`20×20 dp` 着色图标徽标、等宽标签、保留优先级的文件名/目录或摘要、可选的元信息胶囊、填充式 `✓`/`✕`/加载指示器状态图标、`3 dp` 色调侧栏）和就地 `8 dp` 圆角展开（`$ command` 框、带行号的红色/绿色编辑差异、着色的 `OUTPUT`/`ERROR` 面板、内联图片，以及懒加载完整事件获取）。移除了占位 `Copy message` 按钮、独立的 `Complete` 行和 `Show input and output` 按钮（保留 TalkBack 的 `Copy message` 自定义操作和原生选择 / `LongTextDialog` 复制）。

            ### 验证与间距同步

            - **已验证通过：**`StepsRows.kt`、`TranscriptRowView.kt` 和 `SubagentLiveLine.kt` 将 `steps-detail` 间距更新为对齐 iOS，`verify.sh` 全部通过。
        """.trimIndent()

        val en = """
            ### Android tool card changes

            - [ToolDisplay.kt](src/android/app/src/main/kotlin/io/orbitd/android/reader/ToolDisplay.kt): Ported OrbitKit's `ToolDisplay` and `MonospaceOutputLayout` — tone mapping (`read/exec/write/agent/plain`), icons, two-part path splitting (`base + .../dir/`), line-range badges (`L1–121`), Bash description / unwrapped command summaries, LCS line diff with context collapsing and line numbers, and collapsible output bounds.
            - [ToolCardView.kt](src/android/app/src/main/kotlin/io/orbitd/android/reader/ToolCardView.kt): Built the compact single-line tappable tool row (▸ chevron, `20×20 dp` tinted icon badge, monospace label, priority-preserving filename/directory or summary, optional meta pill, filled `✓/✕`/spinner status glyph, `3 dp` tone rail) and in-place `8 dp` rounded expansion (`$ command` box, red/green line-numbered edit diff, tinted `OUTPUT/ERROR` panels, inline images, and lazy full-event fetch). Removed the placeholder `Copy message` button, standalone `Complete` line, and `Show input and output` button (keeping TalkBack's `Copy message` custom action and native selection / `LongTextDialog` copy).

            ### Verification & spacing sync

            - **Verified:** `StepsRows.kt`, `TranscriptRowView.kt`, and `SubagentLiveLine.kt` updated `steps-detail` spacing to match iOS; `verify.sh` passed.
        """.trimIndent()

        Translation.bilingualPairs(zh, en) ?: error("bilingualPairs failed to pair sample blocks")
    }

    private val pureChineseMarkdown = """
        巡检与修复完成。总结如下（数据日期 2026-12-06，region=sg）：

        ### 结果总览

        - **初始：**199 个 APP / 208 行未就绪（10:07 扫描）
        - 修复后复扫（11:25）：**74 个 APP / 83 行**，其中 33 个实例运行中、26 个已跑完等导入落账、1 个排队、2 个失败
        - 任务清单：201 个任务，**127 已完成 / 74 保留**

        ### 根因与修复

        1. **真正卡点：**`dm_tea_ml_app_launch_event_daily_topbuzz_v2`（task **305580960**）12-06 实例连续 4 次失败 → 下游 `dm_tea_ml_app_launch_event_daily_alisg_to_va` 一直等待上游依赖完成。授权后重跑，**10:55 成功**。
        2. **工具修复：**`dorado task rerun` 新增 `--yes` 确认门，已加 `importer debug --yes` 透传（默认关闭，需人工确认）—— commit `40a5bd51`，45 个相关单测通过。
    """.trimIndent()

    private val tableMarkdown = """
        ### 工作流作业结论

        | 作业 | 结论 | 备注 |
        | --- | --- | --- |
        | 发布标识 | **成功** | |
        | Android · 已签名发布 APK | **成功** | 构建顺利 (`44m13s`) |
        | macOS · 已签名并公证的 DMG | **已取消** | 排队 15:56:14Z → 已取消 16:16:53Z（运行 0 个步骤） |
        | iOS · TestFlight | **已取消** | 排队 15:56:14Z → 已取消 16:11:59Z（运行 0 个步骤） |
        | 供应链 · 校验和、SBOM、来源证明 | **已跳过** | 被已取消的 macOS/iOS 作业阻塞 |
        | 将 macOS 更新发布到 Cloudflare R2 | **已跳过** | 被已取消的 macOS/iOS 作业阻塞 |
        | 发布 GitHub Release | **已跳过** | 被已取消的 macOS/iOS 作业阻塞 |

        | Metric | Target | Notes |
        | --- | :---: | ---: |
        | Body | `16sp / 27sp` | `OrbitTheme.kt` |
        | Bilingual | `13sp / 19.5sp` | `TranslationViews.kt` |
    """.trimIndent()

    @Test fun renderTypographyShots() {
        compose.waitForIdle(); SystemClock.sleep(3_500)
        showBilingual(dark = false); capture("bilingual-light")
        showBilingual(dark = true); capture("bilingual-dark")
        showPureChinese(dark = false); capture("chinese-light")
        showPureChinese(dark = true); capture("chinese-dark")
        showTable(dark = false); capture("table-light")
        showTable(dark = true); capture("table-dark")
    }

    private fun showBilingual(dark: Boolean) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = dark) {
                    Surface(Modifier.fillMaxSize().safeDrawingPadding()) {
                        Column(
                            Modifier
                                .fillMaxSize()
                                .verticalScroll(rememberScrollState())
                                .padding(horizontal = 16.dp, vertical = 14.dp)
                                .testTag("typo-shot-root")
                        ) {
                            InterleavedReply(pairs = bilingualPairs, open = {})
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun showPureChinese(dark: Boolean) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = dark) {
                    Surface(Modifier.fillMaxSize().safeDrawingPadding()) {
                        Column(
                            Modifier
                                .fillMaxSize()
                                .verticalScroll(rememberScrollState())
                                .padding(horizontal = 16.dp, vertical = 14.dp)
                                .testTag("typo-shot-root")
                        ) {
                            MarkdownText(source = pureChineseMarkdown, open = {})
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun showTable(dark: Boolean) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = dark) {
                    Surface(Modifier.fillMaxSize().safeDrawingPadding()) {
                        Column(
                            Modifier
                                .fillMaxSize()
                                .verticalScroll(rememberScrollState())
                                .padding(horizontal = 16.dp, vertical = 14.dp)
                                .testTag("typo-shot-root")
                        ) {
                            MarkdownText(source = tableMarkdown, open = {})
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun capture(name: String) {
        compose.waitUntil(20_000) {
            runCatching { compose.onAllNodesWithTag("typo-shot-root").fetchSemanticsNodes().isNotEmpty() }.getOrDefault(false)
        }
        compose.waitForIdle()
        SystemClock.sleep(800)
        var bitmap: Bitmap? = null
        repeat(5) {
            if (bitmap == null) {
                bitmap = instrumentation.uiAutomation.takeScreenshot()
                if (bitmap == null) SystemClock.sleep(600)
            }
        }
        val shot = bitmap ?: error("no screenshot for $name")
        val directory = File(compose.activity.filesDir, "typo-shots").also { it.mkdirs() }
        File(directory, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
        shot.recycle()
    }
}
