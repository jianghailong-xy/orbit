import Foundation

/// How a file sent in the conversation is labelled (docs/mocks/chat-file-attachment, option A): the
/// badge on its icon, the kind under its name, and the icon's tone. The extension decides first — a
/// `.log` arrives as text/plain, and "Log file" says more — then the MIME type. The same table is web
/// `fileKind.ts` and Android `FileKind`; `src/shared/src/file-kind.fixture.json` holds all three to it.
public struct FileKind: Equatable, Sendable {
    public enum Tone: String, Sendable { case grey, red, brown, green, blue }

    public let badge: String
    public let kind: String
    public let tone: Tone

    public static let untitled = "Untitled file"

    public init(badge: String, kind: String, tone: Tone) {
        self.badge = badge
        self.kind = kind
        self.tone = tone
    }

    public init(name: String?, mime: String?) {
        let ext = Self.extensionOf(name)
        let type = mime.map { $0.split(separator: ";").first.map(String.init) ?? $0 }?
            .trimmingCharacters(in: .whitespaces).lowercased() ?? ""
        let byMime = Self.byMime[type]
        let badge = ext.flatMap { $0.count <= 5 ? $0.uppercased() : nil } ?? byMime?.badge ?? "FILE"
        if let known = ext.flatMap({ Self.byExtension[$0] }) {
            self.init(badge: badge, kind: known.kind, tone: known.tone)
        } else if let byMime {
            self.init(badge: badge, kind: byMime.kind, tone: byMime.tone)
        } else {
            let family = String(type.split(separator: "/").first ?? "")
            self.init(badge: badge, kind: Self.byMimeFamily[family] ?? "File", tone: .grey)
        }
    }

    /// The extension a name ends in, lower-cased: none for a dotfile like `.env` or a name without one.
    private static func extensionOf(_ name: String?) -> String? {
        guard let name, let dot = name.lastIndex(of: "."), dot != name.startIndex else { return nil }
        let ext = name[name.index(after: dot)...].lowercased()
        guard (1...8).contains(ext.count), ext.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else { return nil }
        return ext
    }

    private static let kinds: [(kind: String, tone: Tone, extensions: [String])] = [
        ("Text file", .grey, ["txt", "text"]),
        ("Log file", .grey, ["log"]),
        ("Markdown", .grey, ["md", "markdown", "mdown", "mkd"]),
        ("PDF document", .red, ["pdf"]),
        ("Archive", .brown, ["zip", "gz", "tgz", "tar", "bz2", "xz", "7z", "rar"]),
        ("Spreadsheet", .green, ["csv", "tsv", "xls", "xlsx", "numbers", "ods"]),
        ("Document", .grey, ["doc", "docx", "pages", "rtf", "odt"]),
        ("Presentation", .grey, ["ppt", "pptx", "key", "odp"]),
        ("JSON", .blue, ["json", "jsonl"]),
        ("YAML", .blue, ["yaml", "yml"]),
        ("TOML", .blue, ["toml"]),
        ("XML", .blue, ["xml"]),
        ("HTML", .blue, ["html", "htm"]),
        ("CSS", .blue, ["css"]),
        ("JavaScript", .blue, ["js", "mjs", "cjs", "jsx"]),
        ("TypeScript", .blue, ["ts", "tsx"]),
        ("Python", .blue, ["py"]),
        ("Go", .blue, ["go"]),
        ("Rust", .blue, ["rs"]),
        ("Swift", .blue, ["swift"]),
        ("Kotlin", .blue, ["kt", "kts"]),
        ("Java", .blue, ["java"]),
        ("C", .blue, ["c", "h"]),
        ("C++", .blue, ["cpp", "cc", "hpp"]),
        ("Ruby", .blue, ["rb"]),
        ("Shell script", .blue, ["sh", "bash", "zsh"]),
        ("SQL", .blue, ["sql"]),
        ("Patch", .blue, ["patch", "diff"]),
    ]

    private static let byExtension: [String: (kind: String, tone: Tone)] = Dictionary(
        kinds.flatMap { entry in entry.extensions.map { ($0, (entry.kind, entry.tone)) } },
        uniquingKeysWith: { first, _ in first })

    private static let byMime: [String: (badge: String, kind: String, tone: Tone)] = [
        "application/pdf": ("PDF", "PDF document", .red),
        "application/zip": ("ZIP", "Archive", .brown),
        "application/gzip": ("GZ", "Archive", .brown),
        "application/json": ("JSON", "JSON", .blue),
        "text/csv": ("CSV", "Spreadsheet", .green),
        "text/markdown": ("MD", "Markdown", .grey),
        "text/plain": ("TXT", "Text file", .grey),
    ]

    private static let byMimeFamily = ["text": "Text file", "image": "Image", "audio": "Audio", "video": "Video"]
}
