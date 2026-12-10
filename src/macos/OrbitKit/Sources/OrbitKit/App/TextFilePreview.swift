import Foundation

/// Decoded file contents shared by the native attachment and source-file viewers.
public struct TextFilePreview: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case plain
        case markdown
        case html
    }

    public let text: String
    public let kind: Kind

    public var isMarkdown: Bool { kind == .markdown }
    public var isHTML: Bool { kind == .html }

    public var lineCount: Int {
        guard !text.isEmpty else { return 0 }
        let separators = text.reduce(0) { $0 + ($1.isNewline ? 1 : 0) }
        return separators + (text.last?.isNewline == true ? 0 : 1)
    }

    public init?(data: Data, fileName: String, mime: String? = nil) {
        let name = AttachmentLink.fileName(inPath: fileName)
        let ext = (name as NSString).pathExtension.lowercased()
        guard !Self.nonTextExtensions.contains(ext),
              AttachmentLink.fileExtension(sniffing: data) == nil else { return nil }

        let decoded: String?
        if data.starts(with: [0xEF, 0xBB, 0xBF]) {
            decoded = String(data: data.dropFirst(3), encoding: .utf8)
        } else if data.starts(with: [0xFF, 0xFE]) {
            guard data.count.isMultiple(of: 2) else { return nil }
            decoded = String(data: data.dropFirst(2), encoding: .utf16LittleEndian)
        } else if data.starts(with: [0xFE, 0xFF]) {
            guard data.count.isMultiple(of: 2) else { return nil }
            decoded = String(data: data.dropFirst(2), encoding: .utf16BigEndian)
        } else {
            decoded = String(data: data, encoding: .utf8)
        }
        guard let decoded, !decoded.unicodeScalars.contains(where: { scalar in
            switch scalar.value {
            case 0x00...0x08, 0x0E...0x1F, 0x7F...0x84, 0x86...0x9F: true
            default: false
            }
        }) else { return nil }

        text = decoded
        let bareMime = mime?.split(separator: ";", maxSplits: 1).first?
            .trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if Self.htmlExtensions.contains(ext) {
            kind = .html
        } else if Self.markdownExtensions.contains(ext) {
            kind = .markdown
        } else if bareMime == "text/html" {
            kind = .html
        } else if bareMime == "text/markdown" {
            kind = .markdown
        } else {
            kind = .plain
        }
    }

    private static let htmlExtensions: Set<String> = ["html", "htm"]
    private static let markdownExtensions: Set<String> = ["md", "markdown", "mdown", "mkd", "mkdn"]

    // Some binary containers have an ASCII header, so UTF-8 decoding alone is not enough.
    private static let nonTextExtensions: Set<String> = [
        "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "pages", "numbers", "key",
        "odt", "ods", "odp", "rtf", "rtfd", "epub",
        "zip", "gz", "tgz", "bz2", "xz", "7z", "rar", "tar", "dmg", "iso",
        "png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff", "ico", "avif",
        "mp3", "m4a", "aac", "wav", "aiff", "flac", "ogg", "mp4", "m4v", "mov", "avi", "mkv", "webm",
        "woff", "woff2", "ttf", "otf", "exe", "dll", "so", "dylib", "sqlite", "db",
    ]
}

/// Pure navigation policy for sandboxed in-app HTML previews (`HTMLPreviewWebView`).
/// Mirrors web's `sandbox="allow-scripts"` (conversations) and `sandbox=""` (Drive): renders the
/// loaded HTML document (including same-page `#fragment` jumps and inline `srcdoc` frames) while
/// cancelling external navigations, redirects, form submissions, and popups.
public enum HTMLPreviewPolicy {
    public static func allowsNavigation(
        url: URL?,
        isMainFrame: Bool,
        isFormSubmission: Bool,
        initialLoadAllowed: Bool
    ) -> Bool {
        guard !isFormSubmission, let url else { return false }
        guard url.scheme?.lowercased() == "about" else { return false }
        let spec = url.absoluteString.lowercased()
        if isMainFrame {
            if !initialLoadAllowed, spec == "about:blank" {
                return true
            }
            return url.fragment != nil && (spec.hasPrefix("about:blank#") || spec.hasPrefix("about:#"))
        }
        return spec == "about:srcdoc" || spec == "about:blank"
    }
}
