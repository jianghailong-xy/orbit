import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Renders the real macOS desktop Wiki views (`MacWikiHomePage`, `MacWikiDocPage`, `MacWikiActivityPage`,
/// `MacWikiEntryDrawer`, `MacWikiDocsBrowsePage`, `MacWikiDocsIndexPage`, and the 248pt directory column)
/// inside an off-screen `NSWindow` + `NSHostingView` and writes retina PNG screenshots to
/// `src/macos/build/evidence/wiki-web-parity-macos/` for visual comparison against the web desktop client.
@MainActor
final class MacWikiWebParityShotsTests: XCTestCase {

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/wiki-web-parity-macos")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: "/tmp/wiki-web-parity-macos")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    // MARK: - Fixtures (mirroring the `tea-cli` space)

    private func makeSpaces() throws -> [WikiSpace] {
        try decode([WikiSpace].self, """
        [
          {
            "id": "space-tea-cli",
            "slug": "tea-cli",
            "title": "tea-cli",
            "repoUrlNorm": "github.com/org/tea-cli",
            "pendingOps": 2,
            "usage": { "sessionsPushed": 14, "searches": 38, "reads": 92 }
          },
          {
            "id": "space-orbit",
            "slug": "orbit",
            "title": "orbit",
            "repoUrlNorm": "github.com/org/orbit",
            "pendingOps": 0
          }
        ]
        """)
    }

    private func makeDirectory() throws -> WikiDocsDirectory {
        try decode(WikiDocsDirectory.self, """
        {
          "spaceId": "space-tea-cli",
          "plan": { "version": 3, "confirmedAt": "2026-12-07T08:00:00Z" },
          "docs": { "written": 31, "total": 31 },
          "categories": [
            {
              "key": "getting-started",
              "number": 1,
              "title": "Getting started",
              "question": "How a new contributor sets up tea-cli and ships their first app build.",
              "docs": [
                {
                  "slug": "what-tea-cli-is-and-does",
                  "number": "1.1",
                  "title": "What tea-cli is and does",
                  "question": "What does tea-cli build, deploy, and operate?",
                  "written": true,
                  "status": "ok",
                  "updatedAt": "2026-12-08T10:15:00Z",
                  "lead": "This repository is the source for `tea-cli`, a command-line tool that runs `app-build` to compile and publish Tea applications and operates the **local preview server**.",
                  "sections": [
                    { "key": "overview", "number": 1, "title": "Overview", "kind": "overview", "written": true },
                    { "key": "what-it-builds", "number": 2, "title": "What it builds", "kind": "concepts", "written": true },
                    { "key": "cli-surfaces", "number": 3, "title": "CLI command surfaces", "kind": "interface", "written": true },
                    { "key": "release-cycle", "number": 4, "title": "Release and preview cycle", "kind": "flow", "written": true }
                  ]
                },
                {
                  "slug": "first-run-and-local-setup",
                  "number": "1.2",
                  "title": "First run and local setup",
                  "question": "How do I install dependencies and authenticate locally?",
                  "written": true,
                  "status": "ok",
                  "updatedAt": "2026-12-07T16:30:00Z",
                  "lead": "To run `tea-cli` locally, install Node 20, run `pnpm install`, and sign in with `tea login --app_id` before executing any workspace command.",
                  "sections": [
                    { "key": "prerequisites", "number": 1, "title": "Prerequisites", "kind": "ops", "written": true },
                    { "key": "authentication", "number": 2, "title": "Authentication and tokens", "kind": "flow", "written": true }
                  ]
                },
                {
                  "slug": "project-layout-and-entry-points",
                  "number": "1.3",
                  "title": "Project layout and entry points",
                  "question": "Where do commands, plugins, and build pipelines live?",
                  "written": true,
                  "status": "ok",
                  "updatedAt": "2026-12-06T12:00:00Z",
                  "lead": "Every command registers through `src/commands/index.ts`, which dispatches to isolated task runners under `packages/builder` and `packages/runtime`.",
                  "sections": [
                    { "key": "directory-map", "number": 1, "title": "Directory map", "kind": "concepts", "written": true },
                    { "key": "command-dispatch", "number": 2, "title": "Command dispatch lifecycle", "kind": "flow", "written": true }
                  ]
                }
              ]
            },
            {
              "key": "configuration",
              "number": 2,
              "title": "Configuration",
              "question": "How app manifests, environment flags, and auth profiles are resolved.",
              "docs": [
                {
                  "slug": "config-file-and-cli-flags",
                  "number": "2.1",
                  "title": "Config file, CLI flags, and precedence",
                  "question": "Which settings win when flags, env vars, and tea.config.json disagree?",
                  "written": true,
                  "status": "ok",
                  "updatedAt": "2026-12-08T09:00:00Z",
                  "lead": "The CLI resolves configuration in strict order: **CLI flags** (`--app_id`, `--env`) override environment variables, which override `tea.config.json`.",
                  "sections": [
                    { "key": "precedence", "number": 1, "title": "Resolution precedence", "kind": "conventions", "written": true },
                    { "key": "schema", "number": 2, "title": "tea.config.json schema", "kind": "data", "written": true }
                  ]
                },
                {
                  "slug": "auth-and-session-profiles",
                  "number": "2.2",
                  "title": "Auth and session profiles",
                  "question": "How credentials are cached and rotated across accounts?",
                  "written": true,
                  "status": "ok",
                  "updatedAt": "2026-12-05T19:00:00Z",
                  "lead": "Profiles live in `~/.tea/profiles.json` with 0600 permissions; expired tokens refresh silently unless `--no-refresh` is passed.",
                  "sections": [
                    { "key": "storage", "number": 1, "title": "Credential storage", "kind": "data", "written": true },
                    { "key": "rotation", "number": 2, "title": "Token rotation", "kind": "flow", "written": true }
                  ]
                }
              ]
            },
            {
              "key": "build-and-deploy",
              "number": 3,
              "title": "Build and deploy",
              "question": "How bundles are compiled, validated, and uploaded to staging or production.",
              "docs": [
                {
                  "slug": "app-build-pipeline",
                  "number": "3.1",
                  "title": "The app-build pipeline",
                  "question": "What stages run during tea app-build?",
                  "written": true,
                  "status": "ok",
                  "updatedAt": "2026-12-08T14:20:00Z",
                  "lead": "Running `tea app-build` executes manifest validation, asset bundling, sourcemaps stripping, and deterministic archive hashing before upload.",
                  "sections": [
                    { "key": "stages", "number": 1, "title": "Build stages", "kind": "flow", "written": true },
                    { "key": "caching", "number": 2, "title": "Incremental cache keys", "kind": "ops", "written": true }
                  ]
                },
                {
                  "slug": "release-channels-and-rollback",
                  "number": "3.2",
                  "title": "Release channels and rollback",
                  "question": "How canary promotions and rollbacks work?",
                  "written": true,
                  "status": "ok",
                  "updatedAt": "2026-12-07T11:10:00Z",
                  "lead": "Releases promote through `beta` and `stable` channels using immutable artifact digests so rollbacks swap pointers without rebuilding.",
                  "sections": [
                    { "key": "channels", "number": 1, "title": "Channel promotion", "kind": "flow", "written": true },
                    { "key": "rollback", "number": 2, "title": "Instant rollback", "kind": "ops", "written": true }
                  ]
                }
              ]
            },
            {
              "key": "runtime-and-debugging",
              "number": 4,
              "title": "Runtime and debugging",
              "question": "How local preview servers, diagnostics, and failure logs operate.",
              "docs": [
                {
                  "slug": "local-preview-and-hot-reload",
                  "number": "4.1",
                  "title": "Local preview and hot reload",
                  "question": "How does tea dev serve and reload local changes?",
                  "written": true,
                  "status": "ok",
                  "updatedAt": "2026-12-08T07:45:00Z",
                  "lead": "The preview server binds localhost on a dynamic port, proxies `/api` requests to the selected environment, and pushes incremental module updates over WebSocket.",
                  "sections": [
                    { "key": "proxy", "number": 1, "title": "API proxy rules", "kind": "interface", "written": true },
                    { "key": "hmr", "number": 2, "title": "Hot module updates", "kind": "flow", "written": true }
                  ]
                }
              ]
            }
          ]
        }
        """)
    }

    private func makeDoc() throws -> WikiDoc {
        try decode(WikiDoc.self, """
        {
          "spaceId": "space-tea-cli",
          "slug": "what-tea-cli-is-and-does",
          "number": "1.1",
          "title": "What tea-cli is and does",
          "question": "What does tea-cli build, deploy, and operate across local development and CI?",
          "audience": ["Contributors", "Release engineers"],
          "scopeIn": [
            "Command-line build, preview, and publish workflows",
            "Artifact packaging and manifest verification"
          ],
          "scopeOut": [
            {
              "text": "Flag precedence and profile storage",
              "docs": [{ "slug": "config-file-and-cli-flags", "number": "2.1", "title": "Config file, CLI flags, and precedence" }]
            }
          ],
          "category": { "key": "getting-started", "number": 1, "title": "Getting started" },
          "planVersion": 3,
          "written": true,
          "status": "ok",
          "updatedAt": "2026-12-08T10:15:00Z",
          "sections": [
            {
              "key": "overview",
              "number": 1,
              "title": "Overview",
              "kind": "overview",
              "written": true,
              "blocks": [
                {
                  "kind": "paragraph",
                  "sentences": [
                    {
                      "text": "This repository is the source for `tea-cli`, the single command-line entry point used to develop, bundle, and publish Tea applications.",
                      "status": "sourced",
                      "notes": [1]
                    },
                    {
                      "text": "Both local engineers and CI pipelines invoke the same deterministic build commands so local verification matches production releases.",
                      "status": "sourced",
                      "notes": [2]
                    }
                  ]
                }
              ]
            },
            {
              "key": "what-it-builds",
              "number": 2,
              "title": "What it builds",
              "kind": "concepts",
              "written": true,
              "blocks": [
                {
                  "kind": "paragraph",
                  "sentences": [
                    {
                      "text": "Running `tea app-build` validates `tea.config.json`, compiles TypeScript bundles, strips private sourcemaps, and produces a signed `.tea.tgz` package.",
                      "status": "sourced",
                      "notes": [1, 2]
                    }
                  ]
                },
                {
                  "kind": "code",
                  "text": "tea app-build --app_id tea_prod --channel stable"
                }
              ]
            }
          ],
          "footnotes": [
            {
              "n": 1,
              "kind": "code",
              "path": "src/commands/appBuild.ts",
              "ref": "a1b2c3d4",
              "quote": "registerCommand('app-build', runAppBuildPipeline)",
              "verdict": "verified",
              "checker": "runner",
              "viaEntryId": "entry-1"
            },
            {
              "n": 2,
              "kind": "design_doc",
              "path": "docs/build-pipeline.md",
              "ref": "a1b2c3d4",
              "quote": "Every archive is hashed before upload so beta and stable share identical digests.",
              "verdict": "verified",
              "checker": "server",
              "viaEntryId": "entry-2"
            }
          ],
          "entries": [
            {
              "id": "entry-1",
              "title": "app-build is the single deterministic packaging entry point",
              "kind": "concept",
              "trust": "confirmed",
              "status": "active",
              "notes": [1]
            },
            {
              "id": "entry-2",
              "title": "Archives are promoted by immutable SHA-256 digest",
              "kind": "decision",
              "trust": "owner",
              "status": "active",
              "notes": [2]
            }
          ]
        }
        """)
    }

    private func makeEntryDetail() throws -> WikiEntryDetail {
        let entry = try decode(WikiEntry.self, """
        {
          "id": "entry-1",
          "spaceId": "space-tea-cli",
          "kind": "pitfall",
          "status": "active",
          "trust": "confirmed",
          "currentRevision": 2,
          "title": "Always pass --app_id when building outside a linked checkout",
          "summary": "Running app-build in a detached CI worktree without --app_id falls back to the staging profile and uploads to the wrong bucket.",
          "topics": ["build-and-deploy", "cli-flags"],
          "anchorState": "verified",
          "anchorCheckedRef": "a1b2c3d4e5f6",
          "createdAt": "2026-12-06T09:00:00Z",
          "updatedAt": "2026-12-08T10:15:00Z"
        }
        """)
        let sources = try decode([WikiSource].self, """
        [
          {
            "id": "src-1",
            "kind": "code",
            "ref": "src/commands/appBuild.ts",
            "quote": "const appId = flags.app_id ?? readProfileDefault('staging');"
          }
        ]
        """)
        return WikiEntryDetail(entry: entry, sources: sources, history: [], exposure: [])
    }

    private func makeActivityContent(spaces: [WikiSpace], detail: WikiEntryDetail) throws -> WikiHomeContent {
        let decision = try decode(WikiEntry.self, """
        {
          "id": "entry-dec-1",
          "spaceId": "space-tea-cli",
          "kind": "decision",
          "status": "active",
          "trust": "owner",
          "title": "Promote releases by immutable archive digest instead of rebuilding",
          "summary": "Keeps beta and stable binaries byte-identical and allows instant pointer rollbacks.",
          "updatedAt": "2026-12-08T08:30:00Z"
        }
        """)
        let timeline = try decode([WikiTimelineItem].self, """
        [
          {
            "opId": "tl-1",
            "op": "add",
            "entryId": "entry-1",
            "title": "Always pass --app_id when building outside a linked checkout",
            "kind": "pitfall",
            "trust": "confirmed",
            "status": "active",
            "at": "2026-12-08T14:10:00Z"
          },
          {
            "opId": "tl-2",
            "op": "amend",
            "entryId": "entry-dec-1",
            "title": "Promote releases by immutable archive digest instead of rebuilding",
            "kind": "decision",
            "trust": "owner",
            "status": "active",
            "at": "2026-12-08T09:20:00Z"
          }
        ]
        """)
        let health = try decode(WikiSpaceHealth.self, """
        {
          "spaceId": "space-tea-cli",
          "entries": 48,
          "maintenance": {
            "enabled": true,
            "look": "ok",
            "backlog": 0,
            "lagSeconds": 0,
            "consecutiveFailures": 0,
            "dailyLimitReached": false,
            "lastOkAt": "2026-12-08T15:50:00Z"
          }
        }
        """)
        return WikiHomeContent(
            space: spaces[0],
            spaces: spaces,
            entries: [detail.entry, decision],
            decisions: [decision],
            timeline: timeline,
            runs: [],
            health: health
        )
    }

    private func makeIndexItems(directory: WikiDocsDirectory) throws -> [WikiDocsIndex.Item] {
        var jsonItems: [String] = []
        for cat in directory.categories {
            for doc in cat.docs ?? [] {
                jsonItems.append("""
                {
                  "kind": "doc",
                  "title": "\(doc.title)",
                  "docSlug": "\(doc.slug)",
                  "docNumber": "\(doc.number ?? "")",
                  "docTitle": "\(doc.title)",
                  "category": { "key": "\(cat.key)", "title": "\(cat.title)" },
                  "written": true
                }
                """)
                for sec in doc.sections ?? [] {
                    jsonItems.append("""
                    {
                      "kind": "section",
                      "title": "\(sec.title)",
                      "docSlug": "\(doc.slug)",
                      "docNumber": "\(doc.number ?? "")",
                      "docTitle": "\(doc.title)",
                      "sectionKey": "\(sec.key)",
                      "sectionNumber": \(sec.number ?? 1),
                      "category": { "key": "\(cat.key)", "title": "\(cat.title)" },
                      "written": true
                    }
                    """)
                }
            }
        }
        return try decode([WikiDocsIndex.Item].self, "[\(jsonItems.joined(separator: ","))]")
    }

    // MARK: - Shell wrapper & off-screen rendering

    private func desktopWikiFrame<Detail: View>(
        spaces: [WikiSpace],
        directory: WikiDocsDirectory,
        at: WikiContentsAt?,
        activityLit: Bool = false,
        activeDocSection: (slug: String, key: String)? = nil,
        shareLive: Bool = true,
        @ViewBuilder detail: () -> Detail
    ) -> some View {
        let docGroups = WikiDocLogic.directoryGroups(directory)
        // Mirrors real `MacPagePanel`: ONE unified rounded panel containing the 248pt directory column,
        // a single 1pt `borderSubtle` vertical hairline (`ListColumnDivider`), and the main detail pane.
        return HStack(spacing: 0) {
            // 248pt Wiki directory column (matching `WikiContentsColumn` + `MacPagePanel.listWidth(.wiki)`)
            VStack(spacing: 0) {
                HStack(spacing: 10) {
                    WikiSpacePicker(space: spaces[0], spaces: spaces, title: .orbitPageTitle,
                                    pick: { _ in }, manage: {}, create: {})
                        .padding(.leading, -6)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 16)
                .padding(.top, 16)
                .padding(.bottom, 10)

                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        WikiContentsRows(
                            groups: [],
                            at: at,
                            docGroups: docGroups,
                            planPending: 0,
                            macColumn: true,
                            activityLit: activityLit,
                            activityAlarm: nil,
                            activityAlarmHelp: "",
                            activityWaiting: 2,
                            activeDocSection: activeDocSection,
                            openActivity: {},
                            pick: { _ in }
                        )
                    }
                    .padding(.horizontal, 8)
                    .padding(.bottom, 12)
                }

                VStack(spacing: 0) {
                    Divider().overlay(OrbitTokens.Palette.borderSubtle)
                    HStack(spacing: 6) {
                        MacWikiFootButton(title: WikiModeCopy.settings, glyph: "gearshape") {}
                        if shareLive {
                            MacWikiLiveShareButton(title: "Shared · Live") {}
                        } else {
                            MacWikiFootButton(title: "Share", glyph: "globe") {}
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 10)
                }
                .background(OrbitTokens.Palette.bgBase)
            }
            .frame(width: 248)
            .background(OrbitTokens.Palette.bgBase)

            // 1pt vertical hairline matching `ListColumnDivider` and web `.wk-dir-col` border-right
            Rectangle()
                .fill(OrbitTokens.Palette.borderSubtle)
                .frame(width: 1)

            // Main Wiki detail panel
            detail()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(OrbitTokens.Palette.bgBase)
        }
        .background(OrbitTokens.Palette.bgBase)
        .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
        )
        .padding(OrbitTokens.Space.panelGap)
        .background(OrbitTokens.Palette.canvas)
    }

    private func capture<V: View>(_ name: String, size: NSSize, scheme: ColorScheme, _ view: V) throws {
        _ = NSApplication.shared
        let app = AppModel()
        let root = view
            .environment(app)
            .environment(\.colorScheme, scheme)

        let hosting = NSHostingView(rootView: root)
        hosting.frame = NSRect(origin: .zero, size: size)
        hosting.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.appearance = hosting.appearance
        window.contentView = hosting
        window.orderFrontRegardless()

        // Pump RunLoop twice so GeometryReader width preferences settle (e.g., 2-col home grid >= 1100pt).
        RunLoop.main.run(until: Date().addingTimeInterval(0.35))
        hosting.layoutSubtreeIfNeeded()
        hosting.displayIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.25))
        hosting.layoutSubtreeIfNeeded()
        hosting.displayIfNeeded()

        let rep = try XCTUnwrap(hosting.bitmapImageRepForCachingDisplay(in: hosting.bounds))
        hosting.cacheDisplay(in: hosting.bounds, to: rep)

        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        let url = evidenceDir.appendingPathComponent("\(name).png")
        try png.write(to: url)
        XCTAssertGreaterThan(png.count, 5_000, "\(name).png looks empty")
        window.orderOut(nil)
    }

    // MARK: - Screenshot tests

    func testCaptureMacWikiHomeLightAndDark() throws {
        let spaces = try makeSpaces()
        let directory = try makeDirectory()
        let documents = WikiLogic.homeDocuments(docs: directory, articles: nil, loading: false, seen: nil)
        let line = WikiLogic.homeLine(docs: directory, articles: nil, loading: false)

        for (suffix, scheme) in [("light", ColorScheme.light), ("dark", ColorScheme.dark)] {
            let view = desktopWikiFrame(spaces: spaces, directory: directory, at: .home) {
                MacWikiHomePage(
                    principles: [],
                    line: line,
                    documents: documents,
                    start: nil,
                    busy: false,
                    seen: nil,
                    failed: false,
                    actions: WikiHomeActions()
                )
            }
            // Width 1440 => detail pane ~1168pt (>= 1100pt) so the 2-column category grid activates.
            try capture("macos-wiki-home-\(suffix)", size: NSSize(width: 1440, height: 900), scheme: scheme, view)
        }
    }

    func testCaptureMacWikiDocWithActiveSection() throws {
        let spaces = try makeSpaces()
        let directory = try makeDirectory()
        let doc = try makeDoc()

        let view = desktopWikiFrame(
            spaces: spaces,
            directory: directory,
            at: .doc(slug: doc.slug),
            activeDocSection: (slug: doc.slug, key: "what-it-builds")
        ) {
            MacWikiDocPage(
                doc: doc,
                github: "https://github.com/org/tea-cli",
                written: (31, 31),
                summaries: [
                    PublicID.storageKey("entry-1"): "All packaging flows run through app-build for reproducible artifacts.",
                    PublicID.storageKey("entry-2"): "Beta and stable channels point at identical SHA-256 tarballs.",
                ]
            )
        }
        try capture("macos-wiki-doc-light", size: NSSize(width: 1440, height: 900), scheme: .light, view)
    }

    func testCaptureMacWikiActivityWithEntryDrawer() throws {
        let spaces = try makeSpaces()
        let directory = try makeDirectory()
        let detail = try makeEntryDetail()
        let content = try makeActivityContent(spaces: spaces, detail: detail)

        let view = desktopWikiFrame(spaces: spaces, directory: directory, at: nil, activityLit: true) {
            ZStack(alignment: .trailing) {
                MacWikiActivityPage(
                    content: content,
                    spaceName: "tea-cli",
                    banners: []
                )
                Color.black.opacity(0.18)
                MacWikiEntryDrawer(detail: detail)
                    .frame(maxWidth: 560, maxHeight: .infinity)
                    .background(OrbitTokens.Palette.bgBase)
                    .overlay(alignment: .leading) {
                        Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(width: 1)
                    }
                    .shadow(color: .black.opacity(0.12), radius: 16, x: -4, y: 0)
            }
        }
        try capture("macos-wiki-activity-drawer-light", size: NSSize(width: 1440, height: 900), scheme: .light, view)
    }

    func testCaptureMacWikiBrowseAndIndex() throws {
        let spaces = try makeSpaces()
        let directory = try makeDirectory()
        let items = try makeIndexItems(directory: directory)

        let browseView = desktopWikiFrame(spaces: spaces, directory: directory, at: .browse) {
            MacWikiDocsBrowsePage(directory: directory)
        }
        try capture("macos-wiki-browse-light", size: NSSize(width: 1440, height: 900), scheme: .light, browseView)

        let indexView = desktopWikiFrame(spaces: spaces, directory: directory, at: .index) {
            MacWikiDocsIndexPage(items: items)
        }
        try capture("macos-wiki-index-light", size: NSSize(width: 1440, height: 900), scheme: .light, indexView)
    }
}
