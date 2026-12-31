#if os(iOS)
import SwiftUI
import UIKit
import XCTest
import OrbitKit
@testable import Orbit

/// Real iOS Simulator captures of the Option A reading typography ramp (`SelectableText` +
/// `ChipLayoutManager` + `InterleavedReplyView` + `MarkdownView`) at 393pt iPhone width in both
/// light and dark modes, using the same bilingual and pure-Chinese samples as Android's
/// `ReadingTypographyShotsDeviceTest`.
@MainActor
final class iOSTypographyShotsTests: XCTestCase {
    private let bilingualZh = """
    ### Android 工具卡片改动

    - [ToolDisplay.kt](src/android/app/src/main/kotlin/io/orbitd/android/reader/ToolDisplay.kt)：移植了 OrbitKit 的 `ToolDisplay` 和 `MonospaceOutputLayout` —— 色调映射（`read`/`exec`/`write`/`agent`/`plain`）、图标、两段式路径拆分（`base` + `…/dir/`）、行范围徽标（`L1–121`）、Bash 描述 / 不换行的命令摘要、带上下文折叠和行号的 LCS 行差异，以及可折叠的输出边界。
    - [ToolCardView.kt](src/android/app/src/main/kotlin/io/orbitd/android/reader/ToolCardView.kt)：构建了紧凑的单行可点击工具行（▸ 箭头、`20×20 dp` 着色图标徽标、等宽标签、保留优先级的文件名/目录或摘要、可选的元信息胶囊、填充式 `✓`/`✕`/加载指示器状态图标、`3 dp` 色调侧栏）和就地 `8 dp` 圆角展开（`$ command` 框、带行号的红色/绿色编辑差异、着色的 `OUTPUT`/`ERROR` 面板、内联图片，以及懒加载完整事件获取）。移除了占位 `Copy message` 按钮、独立的 `Complete` 行和 `Show input and output` 按钮（保留 TalkBack 的 `Copy message` 自定义操作和原生选择 / `LongTextDialog` 复制）。

    ### 验证与间距同步

    - **已验证通过：**`StepsRows.kt`、`TranscriptRowView.kt` 和 `SubagentLiveLine.kt` 将 `steps-detail` 间距更新为对齐 iOS，`verify.sh` 全部通过。
    """

    private let bilingualEn = """
    ### Android tool card changes

    - [ToolDisplay.kt](src/android/app/src/main/kotlin/io/orbitd/android/reader/ToolDisplay.kt): Ported OrbitKit's `ToolDisplay` and `MonospaceOutputLayout` — tone mapping (`read/exec/write/agent/plain`), icons, two-part path splitting (`base + .../dir/`), line-range badges (`L1–121`), Bash description / unwrapped command summaries, LCS line diff with context collapsing and line numbers, and collapsible output bounds.
    - [ToolCardView.kt](src/android/app/src/main/kotlin/io/orbitd/android/reader/ToolCardView.kt): Built the compact single-line tappable tool row (▸ chevron, `20×20 dp` tinted icon badge, monospace label, priority-preserving filename/directory or summary, optional meta pill, filled `✓/✕`/spinner status glyph, `3 dp` tone rail) and in-place `8 dp` rounded expansion (`$ command` box, red/green line-numbered edit diff, tinted `OUTPUT/ERROR` panels, inline images, and lazy full-event fetch). Removed the placeholder `Copy message` button, standalone `Complete` line, and `Show input and output` button (keeping TalkBack's `Copy message` custom action and native selection / `LongTextDialog` copy).

    ### Verification & spacing sync

    - **Verified:** `StepsRows.kt`, `TranscriptRowView.kt`, and `SubagentLiveLine.kt` updated `steps-detail` spacing to match iOS; `verify.sh` passed.
    """

    private let pureChinese = """
    巡检与修复完成。总结如下（数据日期 2026-12-06，region=sg）：

    ### 结果总览

    - **初始：**199 个 APP / 208 行未就绪（10:07 扫描）
    - 修复后复扫（11:25）：**74 个 APP / 83 行**，其中 33 个实例运行中、26 个已跑完等导入落账、1 个排队、2 个失败
    - 任务清单：201 个任务，**127 已完成 / 74 保留**

    ### 根因与修复

    1. **真正卡点：**`dm_tea_ml_app_launch_event_daily_topbuzz_v2`（task **305580960**）12-06 实例连续 4 次失败 → 下游 `dm_tea_ml_app_launch_event_daily_alisg_to_va` 一直等待上游依赖完成。授权后重跑，**10:55 成功**。
    2. **工具修复：**`dorado task rerun` 新增 `--yes` 确认门，已加 `importer debug --yes` 透传（默认关闭，需人工确认）—— commit `40a5bd51`，45 个相关单测通过。
    """

    func testRenderOptionATypographyLightAndDark() throws {
        let pairs = try XCTUnwrap(BilingualPairs.pairs(bilingualZh, bilingualEn))
        for scheme in [ColorScheme.light, .dark] {
            let suffix = scheme == .dark ? "dark" : "light"
            try render("ios-bilingual-\(suffix)", scheme: scheme) {
                InterleavedReplyView(pairs: pairs)
                    .font(.orbitProse)
                    .foregroundStyle(Color.transcriptInk)
            }
            try render("ios-chinese-\(suffix)", scheme: scheme) {
                MarkdownView(source: pureChinese)
                    .font(.orbitProse)
                    .foregroundStyle(Color.transcriptInk)
            }
        }
    }

    /// An inline reference and an inline file keep room from a word they touch, and none beside a mark or a space (`LinkGap`).
    func testRenderLinkGaps() throws {
        let task = "orbit-task:34TqaiSUMbQfgTGgyTuNK"
        for scheme in [ColorScheme.light, .dark] {
            try render("ios-link-gap-\(scheme == .dark ? "dark" : "light")", scheme: scheme) {
                MarkdownView(source: """
                修复已合入[存储驱动](\(task))仍然显示。

                修复已完成，[存储驱动](\(task))。

                改了[LoginPage.tsx](src/pages/LoginPage.tsx)里的跳转。

                Merged; [Storage driver](\(task)) still runs.

                这次失败已经处理好了，这个[放开池 slug 的写入口任务](\(task))在重启后已经跑起来了。
                """)
                .font(.orbitProse)
                .foregroundStyle(Color.transcriptInk)
            }
        }
    }

    /// A table's file links, drive files and uploads alike, beside cells that are plain text.
    func testRenderTableFileLinks() throws {
        for scheme in [ColorScheme.light, .dark] {
            try render("ios-table-files-\(scheme == .dark ? "dark" : "light")", scheme: scheme) {
                MarkdownView(source: """
                | | English | Size |
                |---|---|---:|
                | PPTX | [talk-v5-en.pptx](orbit-drive:35K1Gjai2F4NkWN41uxfr) | 350 KB |
                | PDF | [talk-v5-en.pdf](orbit-attachment:att-1 "talk-v5-en.pdf") | 1.2 MB |
                | Notes | **Read** [notes.md](orbit-drive:35K1Gi0dna2k0PvXfMbC2) first | [hosts](/tmp/hosts.txt) |
                | Site | [example.com](https://example.com) | `n/a` |
                """)
                .font(.orbitProse)
                .foregroundStyle(Color.transcriptInk)
            }
        }
    }

    /// A reply's paragraphs, list, table, heading and links together.
    func testRenderReplyReading() throws {
        for scheme in [ColorScheme.light, .dark] {
            try render("ios-reply-reading-\(scheme == .dark ? "dark" : "light")", scheme: scheme) {
                MarkdownView(source: Self.replySample)
                    .font(.orbitProse)
                    .foregroundStyle(Color.transcriptInk)
            }
        }
    }

    static let replySample = """
    可以启动：这 4 个新任务内容都已写清楚，也不依赖正在跑的任务。但我建议分批，不要现在一起启动，因为 orbit-ws01 已经很忙：24 核的负载约 87，内存只剩约 4 GB 可用。

    | 顺序 | 任务 | 原因 |
    |---|---|---|
    | 现在 | [反馈更新的实时提醒](orbit-task:34TqaiSUMbQfgTGgyTuNK) | 原因基本清楚，主要改服务端 |
    | 正在跑的 4 个完成后 | 先做[邀请页翻译](orbit-task:34TqaiSUMbQfgTGgyTuNK)再说 | 都要跑网页、Mac/iPhone 和 Android 的测试，比较重 |
    | **最后** | 等机器空下来 | 要查偶发失败的原因，机器太忙会干扰判断 |

    ### 后面两批

    我会按顺序启动，不再另外问你：

    1. **之前启动的 4 个任务都完成后**：启动[只读成员的恢复按钮](orbit-task:34TqaiSUMbQfgTGgyTuNK)和[邀请页翻译](orbit-task:34TqaiSUMbQfgTGgyTuNK)。
    2. **这些都跑完、机器空下来后**：启动**[测试脚本和 Go 测试](orbit-task:34TqaiSUMbQfgTGgyTuNK)**验证。

    如果有任务失败，我会先查原因并告诉你。

    所有改动在合并进 `main` 之前，我都会先问你。
    """

    private func render<V: View>(_ name: String, scheme: ColorScheme, @ViewBuilder content: () -> V) throws {
        let width: CGFloat = 393
        let root = content()
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
            .frame(width: width, alignment: .topLeading)
            .background(scheme == .dark ? Color.black : Color.white)
            .environment(\.colorScheme, scheme)
            .environment(AttachmentImageStore(baseURL: URL(string: "http://127.0.0.1:9")!, tokenStore: InMemoryTokenStore()))

        let host = UIHostingController(rootView: root)
        host.safeAreaRegions = []
        let measured = host.sizeThatFits(in: CGSize(width: width, height: 2400))
        let size = CGSize(width: width, height: max(200, ceil(measured.height)))
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = window.bounds
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.35))
        // Re-measure once after UITextView finishes its first TextKit 1 layout pass.
        let finalSize = CGSize(
            width: width,
            height: max(size.height, ceil(host.sizeThatFits(in: CGSize(width: width, height: 2400)).height))
        )
        if finalSize.height != size.height {
            window.frame = CGRect(origin: .zero, size: finalSize)
            host.view.frame = window.bounds
            host.view.layoutIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.25))
        }
        let image = UIGraphicsImageRenderer(size: finalSize).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        }
        if let dir = ProcessInfo.processInfo.environment["IOS_TYPO_SHOTS_DIR"] {
            let outDir = URL(fileURLWithPath: dir)
            try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
            let png = try XCTUnwrap(image.pngData())
            try png.write(to: outDir.appendingPathComponent("\(name).png"))
            XCTAssertGreaterThan(png.count, 5_000, "\(name) looks empty")
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        window.isHidden = true
    }
}
#endif
