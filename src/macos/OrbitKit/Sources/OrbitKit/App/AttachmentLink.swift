import Foundation

/// How a transcript link that doesn't point at a web page should be read. Two shapes turn up:
///
///   • `orbit-attachment:<id>` — what the runner rewrites an uploaded file to (`[label](orbit-attachment:id "name")`).
///     The bytes are bearer-guarded, so a client fetches them through the API rather than opening a URL.
///   • an absolute path on the runner's disk (`/root/…`, `/home/…`, `/tmp/…`, `/Users/…`, and a Mac's
///     `/private/…` and `/var/…`) — a file the runner never uploaded. No client can reach it; web draws an
///     inert file chip instead of a link.
///
/// Pure parsing so both clients (and the tests) share one reading of a link; the view layer decides
/// what to draw. Mirrors web's `attachmentIdFromSrc` / `isLocalFileSrc` in Transcript.tsx.
public enum AttachmentLink {
    public static let scheme = "orbit-attachment"

    /// Source references often add a location after the file name (`:line` or `:line-line`).
    /// The location is useful to a reader, but it is not part of the path the artifact endpoint
    /// reads. Keep this in the shared parser so web, iOS and macOS agree on the file name and type.
    private static let sourceLineSuffix = try! NSRegularExpression(
        pattern: #":\d+(?::\d+)?(?:-\d+(?::\d+)?)?$"#
    )

    public static func pathWithoutSourceLocation(_ path: String) -> String {
        let range = NSRange(path.startIndex..<path.endIndex, in: path)
        return sourceLineSuffix.stringByReplacingMatches(in: path, range: range, withTemplate: "")
    }

    /// The attachment id in an `orbit-attachment:<id>` link, or nil for any other URL. Strips the
    /// scheme, trims, and keeps the leading non-whitespace run (web's parse).
    public static func attachmentID(_ url: URL) -> String? {
        guard url.scheme?.lowercased() == scheme else { return nil }
        let rest = url.absoluteString.dropFirst(scheme.count + 1).trimmingCharacters(in: .whitespaces)
        let id = rest.prefix { !$0.isWhitespace }
        return id.isEmpty ? nil : String(id)
    }

    /// The same reading on the raw source a Markdown image carries (`![alt](orbit-attachment:<id>)`),
    /// which is a string rather than a URL. Nil for any other source.
    public static func attachmentID(source: String) -> String? {
        let prefix = scheme + ":"
        guard source.hasPrefix(prefix) else { return nil }
        let rest = source.dropFirst(prefix.count).trimmingCharacters(in: .whitespacesAndNewlines)
        let id = rest.prefix { !$0.isWhitespace }
        return id.isEmpty ? nil : String(id)
    }

    /// True for a link that names a file on the runner's disk rather than something a client can
    /// open. Deliberately limited to the roots web chips (`/root`, `/home`, `/tmp`, `/Users`, `/private`,
    /// `/var`), so an ordinary site-relative link isn't mistaken for one. `/private` and `/var` are a Mac
    /// runner's temp files: `/tmp` resolves to `/private/tmp` and `$TMPDIR` sits under `/var/folders`.
    public static func isRunnerLocalPath(_ url: URL) -> Bool {
        let scheme = url.scheme?.lowercased()
        guard scheme == nil || scheme == "file" else { return false }
        let raw = url.absoluteString
        guard !raw.contains("?"), !raw.contains("#") else { return false }
        let path = url.path.isEmpty ? raw : url.path
        return ["/root/", "/home/", "/tmp/", "/Users/", "/private/", "/var/"].contains { path.hasPrefix($0) }
    }

    /// True for a Markdown destination that represents a file rather than a web page. In addition
    /// to runner-local paths and bearer-protected attachments, accept the relative source paths
    /// agents commonly cite (`src/web/.../Transcript.tsx`). Those links cannot be fetched unless the
    /// server gives us an absolute session artifact path, but they still deserve a file affordance
    /// instead of looking like a dead blue web link.
    public static func isFileReference(_ url: URL) -> Bool {
        if attachmentID(url) != nil || isRunnerLocalPath(url) { return true }
        guard url.scheme == nil, url.host == nil, !url.absoluteString.contains("?"),
              !url.absoluteString.contains("#") else { return false }
        let path = pathWithoutSourceLocation(url.path.isEmpty ? url.absoluteString : url.path)
        guard !path.hasPrefix("/") else { return false }
        let ext = path.split(separator: ".").last.map(String.init)?.lowercased() ?? ""
        return [
            "bmp", "c", "cc", "cpp", "csv", "css", "doc", "docx", "gif", "go", "h", "heic", "heif",
            "hpp", "htm", "html", "java", "jpeg", "jpg", "js", "json", "jsx", "kt", "markdown", "md", "mdown",
            "mkd", "mkdn", "mjs", "pdf",
            "png", "ppt", "pptx", "py", "rs", "sh", "sql", "svg", "swift", "tif", "tiff", "ts", "tsx",
            "txt", "vue", "webp", "xls", "xlsx", "xml", "yaml", "yml", "zip",
        ].contains(ext)
    }

    /// The path of a file the control plane can still serve for `sessionID`, when a transcript names
    /// one — the file an agent drew, linked by where it wrote it. Nil for everything else, which is
    /// the great majority of runner-local paths.
    ///
    /// Serving it is the artifact route: the client asks by path, the control plane asks the runner,
    /// and the runner reads the file (only out of that session's own directories). Two directories
    /// are the session's own, and they are why this is worth offering a tap for:
    ///
    ///   `.orbit/uploads/<session>/…`   the scratch older sessions wrote into
    ///   `.orbit/worktrees/<session>/…` the checkout an agent works in — where the mocks it draws
    ///                                  and links actually sit
    ///
    /// Mirrors the server's own gate (`legacy-artifact-path.ts`), so the clients only offer what the
    /// API can answer; whether the file is really there is decided on the runner. Both spellings of
    /// the id are accepted, because a checkout is named after whichever one the claim carried.
    public static func runnerArtifactPath(_ url: URL, sessionID: String) -> String? {
        guard isRunnerLocalPath(url) else { return nil }
        // Compared as UUIDs rather than as strings, because the two spellings meet here and it is
        // whichever spelling each side happens to hold: the client is handed public ids (a session
        // opened from the list is `34THmsocm…`), while a path in a reply was written by the agent
        // under whatever the claim carried — on this deployment, the UUID. Listing both spellings of
        // the session and looking for one of them in the path missed exactly that pair, which is one
        // client fetching nothing while the server, the runner and the web (which never compares
        // ids) all answered fine.
        guard let wanted = PublicID.toUUID(sessionID) else { return nil }
        let path = pathWithoutSourceLocation(url.path.isEmpty ? url.absoluteString : url.path)
        let parts = path.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        for i in parts.indices where i + 3 < parts.count {
            guard parts[i] == ".orbit", parts[i + 1] == "uploads" || parts[i + 1] == "worktrees" else {
                continue
            }
            if PublicID.toUUID(parts[i + 2]) == wanted { return path }
        }
        return nil
    }

    /// The same reading on a raw source string (`![alt](/root/…)`), which is what Markdown hands a
    /// renderer. Nil when the source isn't a URL at all, or isn't one of the session's own files.
    public static func runnerArtifactPath(source: String, sessionID: String) -> String? {
        guard let url = URL(string: source) else { return nil }
        return runnerArtifactPath(url, sessionID: sessionID)
    }

    /// A checkout-relative file path from a reply (`docs/mocks/x/board.html`, `src/web/App.tsx:42`,
    /// `./README.md`), matching web's `checkoutRelativeFilePath` in `Transcript.tsx` and the server's
    /// `isWorktreeArtifactPath`. Strips any `:line` location suffix and leading `./`. Returns `nil`
    /// for URLs, absolute/home paths, query/fragment strings, `..`/`.git` segments, or extensionless names.
    public static func checkoutRelativeFilePath(_ raw: String) -> String? {
        var path = pathWithoutSourceLocation(raw.trimmingCharacters(in: .whitespacesAndNewlines))
        while path.hasPrefix("./") {
            path = String(path.dropFirst(2))
        }
        guard !path.isEmpty,
              !path.contains("?"),
              !path.contains("#"),
              !path.contains("\\"),
              !path.hasPrefix("/"),
              !path.hasPrefix("~") else { return nil }
        // Reject scheme prefixes (http:, mailto:, orbit-attachment:, Windows drive C:).
        if let colon = path.firstIndex(of: ":") {
            let prefix = path[..<colon]
            if !prefix.isEmpty, prefix.first?.isLetter == true,
               prefix.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "+" || $0 == "." || $0 == "-" }) {
                return nil
            }
        }
        let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard !parts.isEmpty,
              parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." && $0.lowercased() != ".git" }) else {
            return nil
        }
        guard let last = parts.last,
              let dot = last.lastIndex(of: "."),
              dot > last.startIndex else { return nil }
        let ext = last[last.index(after: dot)...]
        guard (1...10).contains(ext.count),
              ext.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else {
            return nil
        }
        return path
    }

    /// Whether a path names something the clients can draw as a picture. The extension is all there
    /// is to go on before the bytes are in hand, and it is enough: an agent's mock ends in `.png`
    /// because that is what it wrote.
    ///
    /// What this decides is whether an unreachable-path chip is *worth fetching unprompted* — a
    /// reader who linked an image meant to show it, and one who linked a PDF meant to hand it over.
    /// SVG is deliberately absent: web draws it, but neither native client's `PlatformImage(data:)`
    /// decodes it, so fetching one here would only produce the chip it started as.
    public static func looksLikeImage(path: String) -> Bool {
        let clean = pathWithoutSourceLocation(path)
        let ext = (clean.split(separator: ".").last.map(String.init) ?? "").lowercased()
        return ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff"].contains(ext)
    }

    /// Whether a path or MIME type names an HTML document that renders in the HTML preview panel
    /// (mirrors web's `isHtml` / `previewFileKind`).
    public static func looksLikeHTML(path: String, mime: String? = nil) -> Bool {
        let clean = pathWithoutSourceLocation(path)
        let stripped = clean.split(separator: "?").first.map(String.init) ?? clean
        let barePath = stripped.split(separator: "#").first.map(String.init) ?? stripped
        let ext = (barePath.split(separator: ".").last.map(String.init) ?? "").lowercased()
        if ext == "html" || ext == "htm" { return true }
        let bareMime = mime?.split(separator: ";").first?.trimmingCharacters(in: .whitespaces).lowercased() ?? ""
        return bareMime == "text/html"
    }

    /// Internal scheme used on macOS to make inline HTML file chips clickable inside `Text` without
    /// leaving the app (`ExternalLink.isDead` treats every `orbit-*` scheme as in-app).
    public static let htmlPreviewScheme = "orbit-html-preview"

    /// Encodes an inline HTML file reference into an in-app URL handled by the conversation's `openURL`.
    public static func htmlPreviewLinkURL(href: String, name: String) -> URL? {
        var components = URLComponents()
        components.scheme = htmlPreviewScheme
        components.host = "open"
        components.queryItems = [
            URLQueryItem(name: "href", value: href),
            URLQueryItem(name: "name", value: name),
        ]
        return components.url
    }

    /// Decodes an `orbit-html-preview://open?href=...&name=...` URL back to its original link and name.
    public static func parseHtmlPreviewLink(_ url: URL) -> (href: String, name: String)? {
        guard url.scheme?.lowercased() == htmlPreviewScheme,
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let href = components.queryItems?.first(where: { $0.name == "href" })?.value,
              !href.isEmpty else { return nil }
        let rawName = components.queryItems?.first(where: { $0.name == "name" })?.value ?? ""
        let name = rawName.isEmpty ? fileName(inPath: href) : rawName
        return (href, name)
    }

    /// The file name at the end of a path — what a save or a share sheet should call it, since the
    /// artifact route serves the bytes without one.
    public static func fileName(inPath path: String) -> String {
        let clean = pathWithoutSourceLocation(path)
        let leaf = clean.split(separator: "/").last.map(String.init) ?? ""
        return leaf.isEmpty ? "file" : leaf.removingPercentEncoding ?? leaf
    }

    /// A file name to save a downloaded attachment under. The API serves attachment bytes without a
    /// name, so the id carries the identity and the extension comes from the bytes — without it the
    /// share sheet offers no "Save Image" and Files writes an extension-less blob.
    public static func suggestedFileName(id: String, data: Data) -> String {
        let safe = id.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        let base = "orbit-" + (safe.isEmpty ? "attachment" : safe)
        guard let ext = fileExtension(sniffing: data) else { return base }
        return base + "." + ext
    }

    /// The extension `data`'s magic bytes identify, for the formats an agent actually emits (an
    /// image tool's output, an exported document). nil when unrecognised.
    public static func fileExtension(sniffing data: Data) -> String? {
        let b = [UInt8](data.prefix(12))
        guard b.count >= 4 else { return nil }
        if b.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return "png" }
        if b.starts(with: [0xFF, 0xD8, 0xFF]) { return "jpg" }
        if b.starts(with: [0x47, 0x49, 0x46, 0x38]) { return "gif" }
        if b.starts(with: [0x25, 0x50, 0x44, 0x46]) { return "pdf" }
        if b.count >= 12, b.starts(with: [0x52, 0x49, 0x46, 0x46]), Array(b[8..<12]) == [0x57, 0x45, 0x42, 0x50] {
            return "webp"
        }
        return nil
    }
}
