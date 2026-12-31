import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Renders the real macOS session chat typography views (`AssistantBubbleView` with bilingual
/// interleaved replies, headings with inline code, inline code chips at paragraph and list-item
/// starts, inline source-file chips inside prose and bold spans, `TurnHeadRowView`, `StepsRowView`,
/// `TurnFootView`, and `RecapCardView`) to PNGs in `src/macos/build/evidence/chat-typography-macos/`.
@MainActor
final class ChatTypographyShotsTests: XCTestCase {

    private var root: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        return dir
    }

    private var evidenceDir: URL {
        let out = root.appendingPathComponent("src/macos/build/evidence/chat-typography-macos")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func decodeBubble(id: String, seq: Int, english: String, chinese: String) throws -> AssistantBubble {
        let payload: [String: Any] = [
            "id": id,
            "text": english,
            "streamingText": "",
            "seq": seq,
            "translation": [
                "lang": "zh-Hans",
                "text": chinese,
                "failed": false,
            ],
        ]
        let data = try JSONSerialization.data(withJSONObject: payload)
        return try JSONDecoder().decode(AssistantBubble.self, from: data)
    }

    private func write<V: View>(_ name: String, _ view: V, width: CGFloat, scheme: ColorScheme) throws {
        // Render through an offscreen `NSHostingView` sized to its fitted height so `SelectableText`
        // (`NSViewRepresentable` / TextKit 1 `NSTextView`) draws real AppKit typography and chips.
        UserDefaults.standard.set(0, forKey: "AppleFontSmoothing")
        let content = view
            .frame(width: width, alignment: .topLeading)
            .fixedSize(horizontal: false, vertical: true)
            .background(OrbitTokens.Palette.bgBase)
            .environment(\.colorScheme, scheme)
        let host = NSHostingView(rootView: content)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: 1200),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        host.frame = NSRect(x: 0, y: 0, width: width, height: 1200)
        host.layoutSubtreeIfNeeded()
        let fittedHeight = max(200, ceil(host.fittingSize.height))
        window.setContentSize(NSSize(width: width, height: fittedHeight))
        host.frame = NSRect(x: 0, y: 0, width: width, height: fittedHeight)
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: evidenceDir.appendingPathComponent("\(name).png"))
        XCTAssertGreaterThan(png.count, 5_000, "\(name) looks empty")
    }

    func testInlineFileLinksStayInProseWhileStandaloneAndAttachmentsExtractCards() {
        let inlineBold = "**在 [release.yml](.github/workflows/release.yml) 中并行化 / 缓存 `android-build`：**目前它只恢复依赖。"
        let inlineBlocks = orbitRenderBlocks(inlineBold, cards: nil)
        XCTAssertEqual(inlineBlocks.count, 1, "inline source-file link must stay inside its paragraph")
        if case .markdown(.paragraph(let text)) = inlineBlocks.first {
            XCTAssertTrue(text.contains("[release.yml](.github/workflows/release.yml)"))
        } else {
            XCTFail("expected single intact paragraph block")
        }

        let standalone = "[release.yml](.github/workflows/release.yml)"
        let standaloneBlocks = orbitRenderBlocks(standalone, cards: nil)
        XCTAssertEqual(standaloneBlocks.count, 1)
        if case .file(let ref) = standaloneBlocks.first {
            XCTAssertEqual(ref.fileName, "release.yml")
        } else {
            XCTFail("standalone file link should still extract a file card")
        }

        let attachment = #"已验证。[查看截图](orbit-attachment:shot123 "screen.png") 完成。"#
        let attachmentBlocks = orbitRenderBlocks(attachment, cards: nil)
        XCTAssertTrue(attachmentBlocks.contains { if case .file = $0 { return true }; return false },
                      "orbit-attachment links must still extract file cards")
    }

    func testBilingualInlineStripsDeadFileLinks() {
        let parsed = BilingualEnglishView.inline("Supply chain ([release.yml](.github/workflows/release.yml)): Runs `docker build`.")
        let links = parsed.runs.compactMap(\.link)
        XCTAssertTrue(links.isEmpty, "file references in bilingual originals must not render as blue links")
    }

    func testRenderSessionChatTypographyLightAndDark() throws {
        let reply1En = """
        ### Why Orbit Cloud sandboxes don't accelerate `release.yml` directly

        - **macOS (24m) & iOS (26m)** ([release.yml](.github/workflows/release.yml)): Require macOS + Xcode + Apple signing; Orbit Cloud sandboxes are Linux/gVisor.
        - **Supply chain** ([release.yml](.github/workflows/release.yml)): Runs `docker build` for `orbit-apiserver` and `orbit-web` plus GitHub OIDC SLSA attestation (`actions/attest-build-provenance`); sandboxes are Docker-free and don't hold GitHub OIDC tokens.
        - **Android (50m — the main bottleneck)** ([release.yml](.github/workflows/release.yml)): Runs in GitHub Actions' protected `android-internal` environment (for the signing keystore), and the default `orbit-sandbox` image doesn't bundle JDK 21 or Android SDK 36.

        ### What would speed up future releases (especially the 50m Android bottleneck)

        1. **Larger / self-hosted Linux GitHub Actions runner for `android-build` and `supply-chain`** (e.g. 8–16 cores with warm Gradle/Docker caches) — cuts the 50m 4-core `verify.sh` + R8 build substantially while preserving `android-internal` secret isolation and GitHub OIDC attestations.
        2. **Parallelizing / caching `android-build` in [release.yml](.github/workflows/release.yml):** Currently it only restores Gradle dependency downloads (`~/.gradle/caches/modules-2`), not Gradle build cache, and runs `verify.sh` serially on one 4-core VM before `build-release.sh`. Splitting `verify.sh` shards across parallel jobs (or running on a bigger runner) would bring Android down near the ~25m Apple jobs.
        3. **Note on the runner fix itself:** Production (`10.66.0.4`) and `/dl` are already live on `v0.1.261-beta.184` — runner updates do not wait for `release.yml` to finish.
        """

        let reply1Zh = """
        ### 为什么 Orbit Cloud 沙箱不能直接加速 `release.yml`

        - **macOS (24m) 和 iOS (26m)** ([release.yml](.github/workflows/release.yml))：需要 macOS + Xcode + Apple 签名；Orbit Cloud 沙箱是 Linux/gVisor。
        - **供应链** ([release.yml](.github/workflows/release.yml))：为 `orbit-apiserver` 和 `orbit-web` 运行 `docker build`，外加 GitHub OIDC SLSA 证明（`actions/attest-build-provenance`）；沙箱不依赖 Docker，也不持有 GitHub OIDC 令牌。
        - **Android (50m——主要瓶颈)** ([release.yml](.github/workflows/release.yml))：在 GitHub Actions 受保护的 `android-internal` 环境中运行（用于签名密钥库），而默认的 `orbit-sandbox` 镜像不包含 JDK 21 或 Android SDK 36。

        ### 能够加速未来发布的做法（尤其是 50m 的 Android 瓶颈）

        1. **为 `android-build` 和 `supply-chain` 使用更大 / 自托管的 Linux GitHub Actions 运行器**（例如 8–16 核，并带有预热的 Gradle/Docker 缓存）——在保留 `android-internal` 密钥隔离和 GitHub OIDC 证明的同时，大幅缩短 50m 的 4 核 `verify.sh` + R8 构建时间。
        2. **在 [release.yml](.github/workflows/release.yml) 中并行化 / 缓存 `android-build`：**目前它只恢复 Gradle 依赖下载（`~/.gradle/caches/modules-2`），而不恢复 Gradle 构建缓存，并且在 `build-release.sh` 之前于单个 4 核 VM 上串行运行 `verify.sh`。将 `verify.sh` 分片拆分到并行作业中（或在更大的运行器上运行）可使 Android 耗时降至接近约 25m 的 Apple 作业水平。
        3. **关于运行器修复本身的说明：**生产环境（`10.66.0.4`）和 `/dl` 已在 `v0.1.261-beta.184` 上上线——运行器更新不会等待 `release.yml` 完成。
        """

        let reply2En = """
        Release `v0.1.261-beta.184` (`d1b545e784f21d0cbf707b3cafeffbc5561855aa`) is completely finished and published.

        ### `release.yml` summary

        - **Workflow run:** [47737033460](https://github.com/example/orbit/actions/runs/47737033460) — all 7 jobs `success`:
          - `Release identity`
          - `macOS · signed + notarized DMG`
          - `iOS · TestFlight` (upload completed; App Store Connect may still require processing / export compliance)
          - `Android · signed release APK`
          - `Supply chain · checksums, SBOM, provenance`
          - `Publish the GitHub Release`
          - `Android · attach to the GitHub Release`
        - **GitHub Release (`v0.1.261-beta.184`, prerelease):** 20 assets uploaded — macOS DMG + Sparkle `.zip` / `appcast.xml`, signed Android APK + `.sha256` / `android-identity.json` / `android-update.json`, all 8 runner/launcher binaries (`darwin`, `linux`, `windows`), `SHA256SUMS`, SBOM, provenance, `release-manifest.json`, and `version.json`.
        - **Orbit Cloud & production (`10.66.0.4`):** Already running `d1b545e784`, serving `v0.1.261-beta.184` at `/dl`, and configured with `orbit-cloud-runner:0.1.261-beta.184` (`sha256:e3a0c1c4...`).
        """

        let reply2Zh = """
        **`v0.1.261-beta.184` 版本（`d1b545e784f21d0cbf707b3cafeffbc5561855aa`）已完全完成并发布。**

        ### `release.yml` 摘要

        - **工作流运行：**[47737033460](https://github.com/example/orbit/actions/runs/47737033460) — 全部 7 个作业 `success`：
          - `Release identity`
          - `macOS · signed + notarized DMG`
          - `iOS · TestFlight`（上传已完成；App Store Connect 可能仍需要处理 / 出口合规）
          - `Android · signed release APK`
          - `Supply chain · checksums, SBOM, provenance`
          - `Publish the GitHub Release`
          - `Android · attach to the GitHub Release`
        - **GitHub Release（`v0.1.261-beta.184`，预发布）：**已上传 20 个资产 — macOS DMG + Sparkle `.zip` / `appcast.xml`、已签名的 Android APK + `.sha256` / `android-identity.json` / `android-update.json`、全部 8 个 runner/launcher 二进制文件（`darwin`、`linux`、`windows`）、`SHA256SUMS`、SBOM、provenance、`release-manifest.json` 以及 `version.json`。
        - **Orbit Cloud 与生产环境（`10.66.0.4`）：**已在运行 `d1b545e784`，在 `/dl` 提供 `v0.1.261-beta.184`，并已配置 `orbit-cloud-runner:0.1.261-beta.184`（`sha256:e3a0c1c4...`）。
        """

        let b1 = try decodeBubble(id: "b1", seq: 10, english: reply1En, chinese: reply1Zh)
        let b2 = try decodeBubble(id: "b2", seq: 20, english: reply2En, chinese: reply2Zh)

        let iso = ISO8601DateFormatter()
        let now = Date()
        let t1End = iso.string(from: now.addingTimeInterval(-420))
        let t2Start = iso.string(from: now.addingTimeInterval(-25))
        let t2End = iso.string(from: now)

        let toolItem = TranscriptItem.toolCall(ToolCard(
            id: "t1",
            name: "Bash",
            input: .object(["command": .string("gh run view 47737033460")]),
            result: "completed",
            status: .ok,
            inputSeq: 12,
            resultSeq: 13
        ))

        let actions = TranslationActions(
            on: true,
            bilingual: true,
            agentLanguage: .en,
            retryTurn: { _ in },
            sendAsWritten: { _ in },
            cancelTurn: { _ in },
            retryReply: { _ in }
        )

        let view = VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text("会话运行中状态排查")
                    .font(.orbitHeader)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                Spacer(minLength: 8)
                HStack(spacing: 14) {
                    SessionHeaderMoreIcon()
                        .frame(width: 30, height: 30)
                    SessionHeaderShareIcon()
                        .frame(width: 30, height: 30)
                }
                .foregroundStyle(OrbitTokens.Palette.text1)
            }
            .frame(height: 24)
            .padding(.horizontal, OrbitTokens.Space.paneGutter)
            .padding(.top, 12)
            .padding(.bottom, 14)

            VStack(alignment: .leading, spacing: 10) {
                AssistantBubbleView(bubble: b1)
                TurnHeadRowView(line: TurnHeadLine(bubbleID: "u2", startTs: t2Start, endTs: t2End, newest: false))
                StepsRowView(items: [toolItem], live: false)
                AssistantBubbleView(bubble: b2)
                RecapCardView(
                    card: RecapCard(
                        text: "Release v0.1.261-beta.184 published: all 7 jobs green, 20 assets uploaded, tag...",
                        when: "11:48 AM"
                    ),
                    onHide: {}
                )
            }
            .padding(.horizontal, OrbitTokens.Space.paneGutter)
            .padding(.bottom, 20)
        }
        .environment(\.translationActions, actions)
        .environment(\.turnFeet, ["b1": t1End, "b2": t2End])

        try write("chat-typography-light", view, width: 1100, scheme: .light)
        try write("chat-typography-dark", view, width: 1100, scheme: .dark)
    }

    func testRenderPureChineseChatTypographyLightAndDark() throws {
        let pureZh = """
        巡检与修复完成。总结如下 (数据日期 2026-12-06, region=sg)：

        ### 结果总览

        - **初始：**199 个 APP / 208 行未就绪 (10:07 扫描)
        - 修复后复扫 (11:25)：**74 个 APP / 83 行**，其中 33 个实例运行中、26 个已跑完等导入落账、1 个排队、2 个失败、12 个无实例/任务
        - 任务清单：[importer not-ready sg 2026-12-06](https://example.com/tasks/sg-2026-12-06) —— 201 个任务，**127 已完成 / 74 保留**

        ### 根因与修复

        1. **真正卡点：**`dm_tea_ml_app_launch_event_daily_topbuzz_v2` (task **305580960**, owner 你) 12-06 实例连续 4 次失败 → 下游 `dm_tea_ml_app_launch_event_daily_alisg_to_va` (304137295, owner zhouqinglong.cheer) 一直「等待上游依赖完成」→ 大量 app 的 tea-cli 导入实例停在 pending。授权后重跑，**10:55 成功**，304137295 随即成功。
        2. **已提交重跑 20 个 app** 的失败实例 (含 canary 318，已成功；其余 19 个等待产出)。
        3. **110 个 attach 的 pending** 实例随上游解锁自动开跑；**57 个 app** 在 batch 期间复核已就绪；复扫时共 125 个已不在缺数列表，已自动关单。
        4. **就绪日 (5c)：**本机 consul 不可达，改走 `auto-ready --dry-run` + serve 转发核对；1091 个达阈值 app **全部已 ≥20261206，补打 0**。低于阈值 7 个，其中 302504/302975/303502/30305413 不在 not-ready 报告，需人工核对。

        ### 需人工 (13 项，已进【需人工】段并 @ 值班)

        - **270：**producer tea-cli 任务 307070466 已关闭，重跑被拒
        - **682：**无 `DATA-数据平台-rangers-SG` 项目权限 (matcha 308471248)，需申请权限
        - **38038442：**tea-cli 308430053 实例 03:17 失败 (近 7 天 6 次失败)，需下一轮重跑
        - **55000004：**No matcha task registered，需确认生产链路
        - **ANOMALY 3 个** (55/543/270000004)、**纯 AB 5 个** (302138/302388/302396/302507/303498)、**301133 AB 腿：**按规则只诊断未重跑

        ### 工具修复 (已提交)

        bytedcli `dorado task rerun` 新增 `--yes` 确认门，tea-cli 从不透传，导致 `importer debug` 的自动重跑全部在提交阶段失败。已加 `importer debug --yes` 透传 (默认关闭，需人工确认)——commit `40a5bd51`，45 个相关单测通过。

        群消息 (含 @龚永嘉) 已发送到 `tea_batch_monitor`；199 个任务均刷新了四段式修复评论。剩余 74 项会随运行中的实例继续下降，下一轮复扫可继续关单。
        """

        let payload: [String: Any] = [
            "id": "zh1",
            "text": pureZh,
            "streamingText": "",
            "seq": 30,
        ]
        let data = try JSONSerialization.data(withJSONObject: payload)
        let bubble = try JSONDecoder().decode(AssistantBubble.self, from: data)
        let ended = ISO8601DateFormatter().string(from: Date())

        let view = VStack(alignment: .leading, spacing: 0) {
            AssistantBubbleView(bubble: bubble)
        }
        .padding(.horizontal, OrbitTokens.Space.paneGutter)
        .padding(.vertical, 16)
        .environment(\.turnFeet, ["zh1": ended])

        try write("chat-chinese-light", view, width: 1100, scheme: .light)
        try write("chat-chinese-dark", view, width: 1100, scheme: .dark)
    }

    /// Renders a view containing `NSViewRepresentable` children (such as `ToolCardView`'s `RowHeightNudge`)
    /// through an offscreen `NSHostingView` so `ImageRenderer` does not draw a placeholder band.
    private func writeHosted<V: View>(_ name: String, _ view: V, width: CGFloat, height: CGFloat, scheme: ColorScheme) throws {
        UserDefaults.standard.set(0, forKey: "AppleFontSmoothing")
        let content = view
            .frame(width: width, height: height, alignment: .topLeading)
            .background(OrbitTokens.Palette.bgBase)
            .environment(\.colorScheme, scheme)
        let host = NSHostingView(rootView: content)
        host.frame = NSRect(x: 0, y: 0, width: width, height: height)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: evidenceDir.appendingPathComponent("\(name).png"))
        XCTAssertGreaterThan(png.count, 5_000, "\(name) looks empty")
    }

    func testRenderLiveStepsAndToolTypographyLightAndDark() throws {
        let userBubble = UserBubble(
            id: "u-live",
            text: "https://example.com/project/167507/event-analysis/result/abc123\n\ndebug it",
            ts: ISO8601DateFormatter().string(from: Date().addingTimeInterval(-180)),
            turnId: "turn-1",
            pending: false
        )

        let settled = TranscriptItem.toolCall(ToolCard(
            id: "t-done",
            name: "Bash",
            input: .object([
                "description": .string("Inspect failing query"),
                "command": .string("ls -la src/"),
            ]),
            result: "exit status 1",
            status: .error,
            inputSeq: 2,
            resultSeq: 3
        ))
        let running = TranscriptItem.toolCall(ToolCard(
            id: "t-live",
            name: "Bash",
            input: .object([
                "description": .string("Check action values for Editpilot vip_function_details"),
                "command": .string("printf '%s\\n' \"SELECT string_params['action'] AS action, count() AS c FROM events WHERE app_id=167507 GROUP BY action ORDER BY c DESC LIMIT 20\""),
            ]),
            result: nil,
            status: .running,
            inputSeq: 4,
            resultSeq: nil
        ))
        let store = AttachmentImageStore(baseURL: URL(string: "http://127.0.0.1:9")!, tokenStore: InMemoryTokenStore())

        let view = VStack(alignment: .leading, spacing: 12) {
            Text("Debug event analysis result page")
                .font(.orbitHeader)
                .foregroundStyle(OrbitTokens.Palette.text1)
            UserBubbleView(bubble: userBubble)
            StepsRowView(items: [settled, running], live: true)
            ToolCardView(card: ToolCard(
                id: "t-read",
                name: "Read",
                input: .object(["file_path": .string("src/macos/OrbitApp/Sources/OrbitApp/Views/Typography.swift")]),
                result: "static let orbitMono: Font = .system(size: OrbitTokens.TypeSize.mono, design: .monospaced)",
                status: .ok,
                inputSeq: 5,
                resultSeq: 6
            ))
        }
        .padding(.horizontal, OrbitTokens.Space.paneGutter)
        .padding(.vertical, 16)
        .environment(store)

        try writeHosted("chat-steps-live-light", view, width: 1100, height: 260, scheme: .light)
        try writeHosted("chat-steps-live-dark", view, width: 1100, height: 260, scheme: .dark)
    }

    private func writeRetina<V: View>(_ name: String, _ view: V, width: CGFloat, scheme: ColorScheme) throws {
        UserDefaults.standard.set(0, forKey: "AppleFontSmoothing")
        let content = view
            .frame(width: width, alignment: .topLeading)
            .fixedSize(horizontal: false, vertical: true)
            .background(OrbitTokens.Palette.bgBase)
            .environment(\.colorScheme, scheme)
        let host = NSHostingView(rootView: content)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: 1200),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        host.frame = NSRect(x: 0, y: 0, width: width, height: 1200)
        host.layoutSubtreeIfNeeded()
        let fittedHeight = max(120, ceil(host.fittingSize.height))
        window.setContentSize(NSSize(width: width, height: fittedHeight))
        host.frame = NSRect(x: 0, y: 0, width: width, height: fittedHeight)
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        let rep = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: Int(width * 2),
            pixelsHigh: Int(fittedHeight * 2),
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ))
        rep.size = NSSize(width: width, height: fittedHeight)
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: evidenceDir.appendingPathComponent("\(name).png"))
        XCTAssertGreaterThan(png.count, 5_000, "\(name) looks empty")
    }

    func testRenderMarkdownTableAndHeadingsLightAndDark() throws {
        let md = """
        ## app55 半小时同步（15:32 SGT）

        ### 就绪元数据：两个 mapping 腿前进了

        | data_type | 就绪日 | 变化 |
        | --- | --- | --- |
        | event | 20261208 | 无变化 |
        | tea_user_profile | 20261208 | 无变化 |
        | **user_id_mapping** | **20261209** | ⬆️ 07:16Z 自动推进 |
        | **uuid_mapping** | **20261209** | ⬆️ 07:13Z 自动推进 |
        """
        let view = MarkdownView(source: md)
            .font(.orbitProse)
            .foregroundStyle(Color.transcriptInk)
            .textSelection(.enabled)
            .padding(16)

        try writeRetina("chat-table-headings-light", view, width: 460, scheme: .light)
        try writeRetina("chat-table-headings-dark", view, width: 460, scheme: .dark)
    }

    /// A reply's paragraphs, list, table, heading and links together: the gaps of the web's `.chat-assistant .md`.
    func testRenderReplyReading() throws {
        let data = try JSONSerialization.data(withJSONObject: ["id": "reading", "text": Self.replySample, "streamingText": "", "seq": 1])
        let bubble = try JSONDecoder().decode(AssistantBubble.self, from: data)
        let view = AssistantBubbleView(bubble: bubble).padding(20)
        try write("reply-reading-light", view, width: 760, scheme: .light)
        try write("reply-reading-dark", view, width: 760, scheme: .dark)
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
}
