import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Attachment bytes together with server-sent `Content-Type` and `Content-Disposition` filename
/// headers (mirrors web `FetchedAttachment`).
public struct FetchedAttachment: Equatable, Sendable {
    public let data: Data
    public let mime: String?
    public let fileName: String?

    public init(data: Data, mime: String? = nil, fileName: String? = nil) {
        self.data = data
        self.mime = mime
        self.fileName = fileName
    }

    public init(data: Data, response: HTTPURLResponse) {
        let rawMime = response.value(forHTTPHeaderField: "Content-Type")?
            .split(separator: ";", maxSplits: 1).first?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        let mime = (rawMime?.isEmpty == false) ? rawMime : nil
        let fileName = FilePreviewLogic.contentDispositionFileName(
            response.value(forHTTPHeaderField: "Content-Disposition")
        )
        self.init(data: data, mime: mime, fileName: fileName)
    }
}

/// How a file in a conversation or question card is previewed in-app on desktop (mirrors web `HtmlFileView.tsx`
/// `FilePreviewKind`). Covers HTML, Markdown, PDF, text/code, and raster images (never SVG).
public enum FilePreviewKind: String, Equatable, Sendable {
    case html
    case markdown
    case pdf
    case text
    case image
}

/// HTML preview zoom mode (mirrors web `HtmlFileView.tsx` `Zoom`):
/// `fit` lays out at `FilePreviewLogic.fitPageWidth` (1440pt) and scales to the panel width;
/// `actual` draws at the panel's own width (1:1).
public enum FilePreviewZoom: String, Equatable, Sendable {
    case fit
    case actual
}

/// Where the preview panel reads the file's bytes from.
public enum FilePreviewSource: Equatable, Sendable {
    case attachment(id: String)
    case artifact(sessionID: String, path: String)
}

/// A file opened in the desktop right-hand preview panel (mirrors web `lib/htmlFilePanel.ts` `HtmlFileRequest`).
public struct FilePreviewRequest: Equatable, Identifiable, Sendable {
    /// Stable identity so the chip of the open file can show an active state and toggle closed on a second click:
    /// `attachment:<id>` or `artifact:<path>`.
    public let key: String
    public let name: String
    /// Path the reply named the file by, or `nil` for an attachment. Drives the panel header subtitle.
    public let path: String?
    /// Optional MIME type carried by attachment metadata.
    public let mime: String?
    public let source: FilePreviewSource
    public let kind: FilePreviewKind

    public var id: String { key }

    public init(
        key: String,
        name: String,
        path: String?,
        mime: String? = nil,
        source: FilePreviewSource,
        kind: FilePreviewKind
    ) {
        self.key = key
        self.name = name
        self.path = path
        self.mime = mime
        self.source = source
        self.kind = kind
    }
}

/// Pure rules for the desktop file preview panel (mirrors web `HtmlFileView.tsx`, `drive.ts`, and `WorkspaceView.tsx`).
public enum FilePreviewLogic {

    /// A Markdown, text, or code preview reads at most this much of the file (web `TEXT_PREVIEW_BYTES`).
    public static let textPreviewBytes = 1024 * 1024
    /// A PDF preview is rendered up to this size; larger files offer Download (web `PDF_PREVIEW_BYTES`).
    public static let pdfPreviewBytes = 30 * 1024 * 1024
    /// A raster image preview is rendered up to this size; larger files offer Download (web `PICTURE_PREVIEW_BYTES`).
    public static let imagePreviewBytes = 30 * 1024 * 1024
    /// Code longer than this is shown uncoloured so highlighting never stalls the UI (web `COLOUR_CHARS`).
    public static let colourCharLimit = 200_000
    /// Desktop viewport width HTML pages lay out at before `fit` scales them down (web `FIT_PAGE_WIDTH`).
    public static let fitPageWidth: Double = 1440

    /// UserDefaults / AppStorage key matching web `HTML_COL_KEY`.
    public static let columnWidthKey = "orbit.htmlColWidth"
    /// Default right-panel width when docked (web `HTML_COL_DEFAULT`).
    public static let columnDefaultWidth: Double = 700
    /// Minimum right-panel width (web `HTML_COL_MIN`).
    public static let columnMinWidth: Double = 360
    /// Minimum conversation width kept beside the docked panel before it floats over (web `HTML_MIN_CONVERSATION`).
    public static let minConversationWidth: Double = 360

    // Mirrors web `src/web/src/lib/drive.ts` `TEXT` set.
    private static let textExtensions: Set<String> = Set(
        (
            "txt text log csv tsv json jsonl ndjson yaml yml toml ini cfg conf env properties xml sql sh bash zsh fish ps1 " +
            "bat cmd py rb go mod sum rs ts tsx js jsx mjs cjs css scss less vue svelte swift kt kts java c h cc cpp hpp cs " +
            "php lua r pl dart ex exs erl hs ml zig tf hcl nix gradle groovy cmake mk mdx plist xcconfig pbxproj podspec " +
            "entitlements lock diff patch gitignore editorconfig npmrc dockerfile makefile graphql proto tex rst srt vtt"
        ).split(separator: " ").map(String.init)
    )

    private static let htmlExtensions: Set<String> = ["html", "htm"]
    private static let markdownExtensions: Set<String> = ["md", "markdown", "mdown", "mkd", "mkdn"]
    private static let rasterImageExtensions: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico"]
    private static let rasterImageMimes: Set<String> = [
        "image/avif", "image/bmp", "image/gif", "image/heic", "image/heif",
        "image/jpeg", "image/png", "image/tiff", "image/vnd.microsoft.icon",
        "image/webp", "image/x-icon",
    ]
    private static let genericAttachmentNames: Set<String> = [
        "attached file", "file", "untitled file", "attachment", "download",
    ]

    /// How a file is previewed in-app, or `nil` when it is download-only (mirrors web `previewFileKind`).
    public static func previewKind(name: String, mime: String? = nil) -> FilePreviewKind? {
        let stripped = name.split(whereSeparator: { $0 == "?" || $0 == "#" }).first.map(String.init) ?? name
        let clean = stripped.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        let ext = fileExtension(clean)

        if htmlExtensions.contains(ext) { return .html }
        if markdownExtensions.contains(ext) { return .markdown }
        if ext == "pdf" { return .pdf }
        if textExtensions.contains(ext) { return .text }
        if rasterImageExtensions.contains(ext) { return .image }

        let dotStripped = clean.drop(while: { $0 == "." }).lowercased()
        if !dotStripped.isEmpty, textExtensions.contains(dotStripped) { return .text }

        let bareMime = mime?
            .split(separator: ";").first
            .map { $0.trimmingCharacters(in: .whitespaces).lowercased() } ?? ""
        if bareMime == "text/html" { return .html }
        if bareMime == "text/markdown" { return .markdown }
        if bareMime == "application/pdf" { return .pdf }
        if bareMime.hasPrefix("text/") || bareMime == "application/json" || bareMime == "application/xml" {
            return .text
        }
        if rasterImageMimes.contains(bareMime) { return .image }
        return nil
    }

    /// True when `name` carries a plausible file extension (1–8 ASCII alphanumerics after a non-leading dot).
    public static func hasFileExtension(_ name: String?) -> Bool {
        guard let name, !name.isEmpty else { return false }
        let stripped = name.split(whereSeparator: { $0 == "?" || $0 == "#" }).first.map(String.init) ?? name
        let clean = stripped.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        let ext = fileExtension(clean)
        guard !ext.isEmpty, ext.count <= 8 else { return false }
        return ext.unicodeScalars.allSatisfy { CharacterSet.alphanumerics.contains($0) && $0.isASCII }
    }

    public static func isGenericAttachmentName(_ name: String) -> Bool {
        genericAttachmentNames.contains(name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
    }

    /// Parse `filename*=UTF-8''…` or `filename="…"` from a `Content-Disposition` header (mirrors web `contentDispositionFileName`).
    public static func contentDispositionFileName(_ header: String?) -> String? {
        guard let header, !header.isEmpty else { return nil }
        let ns = header as NSString
        let range = NSRange(location: 0, length: ns.length)
        if let starRegex = try? NSRegularExpression(pattern: #"filename\*\s*=\s*utf-8''([^;\s]+)"#, options: .caseInsensitive),
           let match = starRegex.firstMatch(in: header, range: range),
           match.range(at: 1).location != NSNotFound {
            let encoded = ns.substring(with: match.range(at: 1)).trimmingCharacters(in: .whitespacesAndNewlines)
            if let decoded = encoded.removingPercentEncoding, !decoded.isEmpty {
                return decoded
            }
        }
        if let plainRegex = try? NSRegularExpression(pattern: #"filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)"#, options: .caseInsensitive),
           let match = plainRegex.firstMatch(in: header, range: range) {
            let captureRange = match.range(at: 1).location != NSNotFound ? match.range(at: 1) : match.range(at: 2)
            if captureRange.location != NSNotFound {
                let raw = ns.substring(with: captureRange).trimmingCharacters(in: .whitespacesAndNewlines)
                if !raw.isEmpty { return raw }
            }
        }
        return nil
    }

    /// Prefer the server's real filename when the chip had a generic fallback or lacked an extension (mirrors web `resolveAttachmentName`).
    public static func resolveAttachmentName(label: String, headerFileName: String?) -> String {
        guard let cleanHeader = headerFileName?.trimmingCharacters(in: .whitespacesAndNewlines),
              !cleanHeader.isEmpty,
              !isGenericAttachmentName(cleanHeader) else { return label }
        if isGenericAttachmentName(label) || hasFileExtension(cleanHeader) {
            return cleanHeader
        }
        return label
    }

    private static func fileExtension(_ baseName: String) -> String {
        guard let dot = baseName.lastIndex(of: "."), dot > baseName.startIndex else { return "" }
        return baseName[baseName.index(after: dot)...].lowercased()
    }

    /// Second line in the panel header: `<Kind> · <path>` or `<Kind> · Attached to this conversation`.
    public static func subtitle(name: String, path: String?, mime: String? = nil) -> String {
        let detected = FileKind(name: name, mime: mime).kind
        let kindLabel = (previewKind(name: name, mime: mime) == .image && detected == "File") ? "Image" : detected
        if let path, !path.isEmpty {
            return "\(kindLabel) · \(path)"
        }
        return "\(kindLabel) · Attached to this conversation"
    }

    public static func loadingMessage(name: String) -> String {
        "Loading \(name)…"
    }

    public static func loadFailedMessage(name: String) -> String {
        "Couldn't load \(name)."
    }

    public static func truncatedNote(totalBytes: Int) -> String {
        "Showing the first \(DriveLogic.formatSize(textPreviewBytes)) of \(DriveLogic.formatSize(totalBytes)). Download it to read all of it."
    }

    public static func pdfTooLargeNote(totalBytes: Int) -> String {
        "Too large to preview (\(DriveLogic.formatSize(totalBytes))). Download it to open."
    }

    /// The stylesheets a page links by a path of its own, which an upload of the page alone does not carry (web
    /// `unattachedStylesheets`). The runner puts such stylesheets inside a page it uploads, so this names what it
    /// could not, and what older uploads still link. A `<base>` naming another site leaves them reachable.
    public static func unattachedStylesheets(html: String) -> [String] {
        let range = NSRange(html.startIndex..., in: html)
        let external = try! NSRegularExpression(pattern: "^([a-z][a-z0-9+.-]*:|//|#)", options: [.caseInsensitive])
        func attribute(_ name: String, in tag: String) -> String? {
            let pattern = "\\s\(name)\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>\"']+))"
            guard let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
                  let m = re.firstMatch(in: tag, range: NSRange(tag.startIndex..., in: tag)) else { return nil }
            for group in 1...3 {
                if let r = Range(m.range(at: group), in: tag) { return String(tag[r]).trimmingCharacters(in: .whitespaces) }
            }
            return nil
        }
        func isExternal(_ ref: String) -> Bool {
            external.firstMatch(in: ref, range: NSRange(ref.startIndex..., in: ref)) != nil
        }
        let comments = try! NSRegularExpression(pattern: "<!--.*?-->|<script\\b.*?</script\\s*>", options: [.dotMatchesLineSeparators, .caseInsensitive])
        let markup = comments.stringByReplacingMatches(in: html, range: range, withTemplate: "")
        let tags = try! NSRegularExpression(pattern: "<(base|link)\\b[^>]*>", options: [.caseInsensitive])
        var names: [String] = []
        for match in tags.matches(in: markup, range: NSRange(markup.startIndex..., in: markup)) {
            guard let r = Range(match.range, in: markup) else { continue }
            let tag = String(markup[r])
            if tag.lowercased().hasPrefix("<base") {
                if let href = attribute("href", in: tag), isExternal(href), !href.hasPrefix("#") { return [] }
                continue
            }
            let rel = (attribute("rel", in: tag) ?? "").lowercased().split(whereSeparator: \.isWhitespace)
            guard rel.contains("stylesheet"), !rel.contains("alternate"),
                  let href = attribute("href", in: tag), !href.isEmpty, !isExternal(href) else { continue }
            let path = href.split(whereSeparator: { $0 == "?" || $0 == "#" }).first.map(String.init) ?? href
            let name = path.split(separator: "/").last.map(String.init) ?? href
            if !names.contains(name) { names.append(name) }
        }
        return names
    }

    /// The line over an HTML preview naming the stylesheets it was not attached with, or nil (web `MissingStylesNote`).
    public static func missingStylesNote(names: [String]) -> String? {
        guard let last = names.last else { return nil }
        let list = names.count == 1 ? last : names.dropLast().joined(separator: ", ") + " and " + last
        return "This page may be missing styles: \(list) \(names.count == 1 ? "wasn't" : "weren't") attached with it."
    }

    /// Decoded preview text for `.text` and `.markdown`, head-truncated at `textPreviewBytes`.
    public struct DecodedText: Equatable, Sendable {
        public let text: String
        public let truncated: Bool
        public let totalBytes: Int
    }

    public static func decodeTextPreview(data: Data) -> DecodedText {
        let truncated = data.count > textPreviewBytes
        let slice = truncated ? data.prefix(textPreviewBytes) : data
        let text = decodeString(Data(slice))
        return DecodedText(text: text, truncated: truncated, totalBytes: data.count)
    }

    public static func decodeString(_ data: Data) -> String {
        if data.starts(with: [0xEF, 0xBB, 0xBF]) {
            return String(decoding: data.dropFirst(3), as: UTF8.self)
        }
        if data.starts(with: [0xFF, 0xFE]), data.count.isMultiple(of: 2),
           let s = String(data: data.dropFirst(2), encoding: .utf16LittleEndian) {
            return s
        }
        if data.starts(with: [0xFE, 0xFF]), data.count.isMultiple(of: 2),
           let s = String(data: data.dropFirst(2), encoding: .utf16BigEndian) {
            return s
        }
        return String(decoding: data, as: UTF8.self)
    }

    public static func shouldColorize(text: String) -> Bool {
        text.count <= colourCharLimit
    }

    /// Scale factor for HTML preview in `Fit` vs `100%` mode (mirrors web `HtmlFileView.tsx`).
    public static func htmlFitScale(panelWidth: Double, zoom: FilePreviewZoom) -> Double {
        guard zoom == .fit, panelWidth > 0, panelWidth < fitPageWidth else { return 1 }
        return panelWidth / fitPageWidth
    }

    /// Computed docked/overlay layout for the right-hand file preview column (mirrors web `WorkspaceView.tsx`).
    public struct PanelLayout: Equatable, Sendable {
        /// True when docking side-by-side would leave the conversation narrower than `minConversationWidth`.
        public let crowds: Bool
        /// Drawn width of the panel (either docked beside or floating over the conversation).
        public let width: Double
        /// Maximum width the panel may be dragged to while docked.
        public let maxDockedWidth: Double
    }

    public static func panelLayout(
        availableDetailWidth: Double?,
        savedWidth: Double,
        gap: Double = 8
    ) -> PanelLayout {
        let clampedSaved = savedWidth >= columnMinWidth ? savedWidth : columnDefaultWidth
        guard let detail = availableDetailWidth, detail > 0 else {
            return PanelLayout(crowds: false, width: clampedSaved, maxDockedWidth: max(columnMinWidth, clampedSaved))
        }
        let maxDocked = detail - minConversationWidth - gap
        let crowds = maxDocked < columnMinWidth
        if crowds {
            let maxOverlay = max(0, detail)
            let overlayWidth = maxOverlay < columnMinWidth ? maxOverlay : min(clampedSaved, maxOverlay)
            return PanelLayout(crowds: true, width: overlayWidth, maxDockedWidth: columnMinWidth)
        }
        let shown = max(columnMinWidth, min(clampedSaved, maxDocked))
        return PanelLayout(crowds: false, width: shown, maxDockedWidth: maxDocked)
    }
}
