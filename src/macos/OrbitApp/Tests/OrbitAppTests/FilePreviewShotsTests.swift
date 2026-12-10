#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Renders realistic macOS `FilePreviewPanel` screenshots (side-by-side Swift code in light & dark,
/// Markdown preview, and HTML Fit preview) when `FILE_PREVIEW_SHOTS_DIR` is set.
@MainActor
final class FilePreviewShotsTests: XCTestCase {

    private static let sampleSwift = """
    import SwiftUI
    import OrbitKit

    // A session's Settings (docs/mocks/session-settings-native.html), opened from the session
    // menu (iPhone/iPad) or the window toolbar (Mac): Session, Environment, Notifications and Permissions.
    private enum SessionSettingsRoute: Hashable { case variables }

    struct SessionSettingsSheet: View {
        @Environment(AppModel.self) private var app
        @Environment(\\.dismiss) private var dismiss
        let sessionID: String
        @State private var model: SessionSettingsModel
        @State private var tagging: Session?
        @State private var confirmTurnOff = false

        init(sessionID: String, api: SessionSettingsAPI) {
            self.sessionID = sessionID
            _model = State(initialValue: SessionSettingsModel(sessionID: sessionID, api: api))
        }

        /// For a sheet whose model is already filled in (the evidence probe's fixture).
        init(model: SessionSettingsModel) {
            self.sessionID = model.sessionID
            _model = State(initialValue: model)
        }

        var body: some View {
            NavigationStack {
                Form {
                    Section("Session") {
                        LabeledContent("Session ID", value: sessionID)
                        Toggle("Notifications", isOn: .constant(true))
                    }
                }
                .navigationTitle("Session Settings")
            }
        }
    }
    """

    private static let sampleMarkdown = """
    # macOS File Preview Alignment

    File links and attachments in a macOS conversation now open in a **right-hand preview panel** beside the transcript, matching web `HtmlFilePanel`.

    ## Supported Formats

    - **Code & Text**: pinned line-number gutter, syntax highlighting (`DiffSyntax`), 4-space tab stops, native `⌘F` Find bar, and 1 MB truncation guard.
    - **Markdown**: rendered prose with selection and inline code styling.
    - **HTML**: sandboxed non-persistent `WKWebView` with **Fit** (`1440px`) and **100%** zoom modes.
    - **PDF**: native `PDFKit` continuous page viewer with a 30 MB size guard.

    ```swift
    let layout = FilePreviewLogic.panelLayout(
        availableDetailWidth: 1200,
        savedWidth: 700,
        gap: 8
    )
    ```
    """

    private static let sampleHTML = """
    <!doctype html>
    <html>
    <head>
    <meta charset="utf-8">
    <style>
      body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #f6f7f9; color: #1f2329; padding: 36px 48px; }
      .header { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 24px; }
      h1 { margin: 0; font-size: 28px; }
      .tag { background: #eaf1ff; color: #3370ff; border: 1px solid #bcd3ff; padding: 4px 12px; border-radius: 999px; font-size: 13px; font-weight: 600; }
      .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; }
      .card { background: #fff; border: 1px solid #e5e6eb; border-radius: 12px; padding: 20px; box-shadow: 0 1px 2px rgba(0,0,0,0.04); }
      .card h2 { margin: 0 0 8px; font-size: 17px; }
      .card p { margin: 0; color: #646a73; font-size: 14px; line-height: 1.5; }
      .metric { font-size: 32px; font-weight: 700; color: #3370ff; margin: 12px 0 4px; }
    </style>
    </head>
    <body>
      <div class="header">
        <h1>File Preview Mock Board (1440px Desktop Layout)</h1>
        <span class="tag">Fit to Panel</span>
      </div>
      <div class="grid">
        <div class="card">
          <h2>Docked Right Column</h2>
          <div class="metric">700 pt</div>
          <p>Default width beside the conversation, resizable down to 360 pt and floating over narrow windows.</p>
        </div>
        <div class="card">
          <h2>Syntax &amp; Gutter</h2>
          <div class="metric">13 pt / 1.6</div>
          <p>Pinned line numbers stay fixed while horizontally scrolling wide code lines with zero clipping.</p>
        </div>
        <div class="card">
          <h2>Quarantined Save</h2>
          <div class="metric">100%</div>
          <p>Every downloaded file passes through DownloadMark.write with macOS quarantine metadata intact.</p>
        </div>
      </div>
    </body>
    </html>
    """

    private func capture<V: View>(
        _ view: V,
        size: CGSize,
        scheme: ColorScheme,
        settle: TimeInterval = 0.6,
        name: String
    ) throws {
        UserDefaults.standard.set(0, forKey: "AppleFontSmoothing")
        let appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        let host = NSHostingView(rootView: view
            .frame(width: size.width, height: size.height)
            .environment(\.colorScheme, scheme))
        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.appearance = appearance
        window.contentView = host
        window.orderFrontRegardless()
        RunLoop.main.run(until: Date().addingTimeInterval(settle))
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.25))

        let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        XCTAssertGreaterThan(png.count, 5_000, "\(name) PNG unexpectedly small")
        if let dir = ProcessInfo.processInfo.environment["FILE_PREVIEW_SHOTS_DIR"] {
            let outDir = URL(fileURLWithPath: dir, isDirectory: true)
            try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
            try png.write(to: outDir.appendingPathComponent("\(name).png"))
        }
        window.orderOut(nil)
    }

    private func mockSideBySide(
        file: FilePreviewRequest,
        data: Data,
        back: FilePreviewBackTarget? = nil
    ) -> some View {
        let radius = OrbitTokens.Radius.panel
        return HStack(spacing: OrbitTokens.Space.panelGap) {
            // Mock conversation column with active highlighted file card
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text("macOS File Preview Parity")
                        .font(.orbitCardTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Spacer()
                }
                .padding(.horizontal, OrbitTokens.Space.paneGutter)
                .padding(.top, 14)
                Divider()
                VStack(alignment: .leading, spacing: 12) {
                    Text("The transcript stays visible beside the file preview so you can read the explanation and inspect the code side by side:")
                        .font(.orbitProse)
                        .foregroundStyle(Color.transcriptInk)
                    // Active file card (matching MarkdownFileLinkView active open state)
                    HStack(spacing: 8) {
                        Image(systemName: "chevron.left.forwardslash.chevron.right")
                            .foregroundStyle(OrbitTokens.Palette.brand)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(file.name)
                                .font(.orbitLabel)
                                .foregroundStyle(OrbitTokens.Palette.brand)
                            Text("Preview file")
                                .font(.orbitMeta)
                                .foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 8)
                        Image(systemName: "chevron.right")
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 7)
                    .padding(.horizontal, 10)
                    .frame(maxWidth: 320, alignment: .leading)
                    .background(OrbitTokens.Palette.brandTint, in: RoundedRectangle(cornerRadius: 9))
                    .overlay {
                        RoundedRectangle(cornerRadius: 9)
                            .strokeBorder(OrbitTokens.Palette.brandBorder, lineWidth: 1)
                    }

                    // Second inactive file card
                    HStack(spacing: 8) {
                        Image(systemName: "chevron.left.forwardslash.chevron.right")
                            .foregroundStyle(Color.accentColor)
                        VStack(alignment: .leading, spacing: 1) {
                            Text("WorktreeReviewSheet.swift")
                                .font(.orbitLabel)
                                .foregroundStyle(.primary)
                            Text("Preview file")
                                .font(.orbitMeta)
                                .foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 8)
                        Image(systemName: "chevron.right")
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 7)
                    .padding(.horizontal, 10)
                    .frame(maxWidth: 320, alignment: .leading)
                    .background(Color.editorSurface, in: RoundedRectangle(cornerRadius: 9))
                    .overlay {
                        RoundedRectangle(cornerRadius: 9)
                            .strokeBorder(Color.accentColor.opacity(0.22), lineWidth: 1)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 24)
                .padding(.top, 12)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
            .background {
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .fill(OrbitTokens.Palette.bgBase)
                    .overlay(
                        RoundedRectangle(cornerRadius: radius, style: .continuous)
                            .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
                    )
            }

            // Live right-hand FilePreviewPanel
            FilePreviewPanel(
                file: file,
                back: back,
                expanded: false,
                onExpandedChange: { _ in },
                onClose: {},
                preloadedData: data
            )
            .frame(width: 700)
            .frame(maxHeight: .infinity)
            .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
            .background {
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .fill(OrbitTokens.Palette.bgBase)
                    .overlay(
                        RoundedRectangle(cornerRadius: radius, style: .continuous)
                            .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
                    )
            }
        }
        .padding(OrbitTokens.Space.panelGap)
        .background(OrbitTokens.Palette.canvas)
    }

    func testCaptureFilePreviewShots() throws {
        let swiftReq = FilePreviewRequest(
            key: "artifact:src/macos/OrbitApp/Sources/OrbitApp/Views/SessionSettingsSheet.swift",
            name: "SessionSettingsSheet.swift",
            path: "src/macos/OrbitApp/Sources/OrbitApp/Views/SessionSettingsSheet.swift",
            source: .artifact(sessionID: "S1", path: "src/macos/OrbitApp/Sources/OrbitApp/Views/SessionSettingsSheet.swift"),
            kind: .text
        )
        let back = FilePreviewBackTarget(label: "macOS Web Alignment", onBack: {})

        try capture(
            mockSideBySide(file: swiftReq, data: Data(Self.sampleSwift.utf8), back: back),
            size: CGSize(width: 1220, height: 760),
            scheme: .light,
            name: "01-swift-side-by-side-light"
        )
        try capture(
            mockSideBySide(file: swiftReq, data: Data(Self.sampleSwift.utf8), back: back),
            size: CGSize(width: 1220, height: 760),
            scheme: .dark,
            name: "02-swift-side-by-side-dark"
        )

        let mdReq = FilePreviewRequest(
            key: "artifact:docs/file-preview.md",
            name: "file-preview.md",
            path: "docs/file-preview.md",
            source: .artifact(sessionID: "S1", path: "docs/file-preview.md"),
            kind: .markdown
        )
        try capture(
            FilePreviewPanel(
                file: mdReq,
                expanded: false,
                onExpandedChange: { _ in },
                onClose: {},
                preloadedData: Data(Self.sampleMarkdown.utf8)
            ),
            size: CGSize(width: 720, height: 640),
            scheme: .light,
            name: "03-markdown-panel-light"
        )

        let htmlReq = FilePreviewRequest(
            key: "artifact:docs/mocks/file-preview/board.html",
            name: "board.html",
            path: "docs/mocks/file-preview/board.html",
            source: .artifact(sessionID: "S1", path: "docs/mocks/file-preview/board.html"),
            kind: .html
        )
        try capture(
            FilePreviewPanel(
                file: htmlReq,
                expanded: false,
                onExpandedChange: { _ in },
                onClose: {},
                preloadedData: Data(Self.sampleHTML.utf8)
            ),
            size: CGSize(width: 720, height: 560),
            scheme: .light,
            settle: 1.4,
            name: "04-html-fit-light"
        )
    }
}
#endif
