import Foundation

/// A folder bundle a transcript link opens (`GET /attachments/:id/folder`): its files by path, ids
/// public. A link to a bundle downloads only its manifest, so a reply that links one draws the
/// bundle's pictures where the link is — the card web draws as `AttachmentFolderView`, kept in step
/// with it (and with Android, which follows this layout).
public struct AttachmentFolder: Equatable, Sendable, Codable {
    public struct File: Equatable, Sendable, Codable {
        public let id: String
        public let path: String
        public let mimeType: String
        public let sizeBytes: Int
        /// Set once the file's bytes have gone; an expired picture leaves the grid and joins the
        /// chips, as on web.
        public let expiredAt: String?

        public init(id: String, path: String, mimeType: String, sizeBytes: Int, expiredAt: String? = nil) {
            self.id = id
            self.path = path
            self.mimeType = mimeType
            self.sizeBytes = sizeBytes
            self.expiredAt = expiredAt
        }
    }

    public let id: String
    public let name: String?
    public let label: String?
    public let files: [File]

    public init(id: String, name: String?, label: String?, files: [File]) {
        self.id = id
        self.name = name
        self.label = label
        self.files = files
    }

    /// How many of the grid's pictures show before "Show all": two rows at the grid's widest.
    public static let picturesShown = 8

    /// The pictures the grid draws: a raster type the client can decode, and not expired. SVG is
    /// deliberately out (web's `isRasterImage`): no native client decodes it. PDF is a document.
    public var pictures: [File] {
        files.filter { $0.expiredAt == nil && Self.isRasterImage($0.mimeType) }
    }

    /// Everything the grid does not draw — the documents and the pictures whose bytes have gone —
    /// shown as the ordinary file chips under it.
    public var others: [File] {
        files.filter { !($0.expiredAt == nil && Self.isRasterImage($0.mimeType)) }
    }

    /// The first `picturesShown` pictures, or all of them once the reader asked.
    public func shownPictures(all: Bool) -> [File] {
        let pictures = pictures
        return all ? pictures : Array(pictures.prefix(Self.picturesShown))
    }

    /// "1 file" / "N files" — the head's count, over every file in the bundle.
    public var countLine: String {
        files.count == 1 ? "1 file" : "\(files.count) files"
    }

    /// "Show all N pictures" — only when some are still hidden.
    public var showAllLine: String? {
        let hidden = pictures.count - Self.picturesShown
        return hidden > 0 ? "Show all \(pictures.count) pictures" : nil
    }

    /// The card's title: the link's own words first, then the bundle's label, its name, "Folder".
    public func title(linkText: String?) -> String {
        for candidate in [linkText, label, name] {
            if let candidate, !candidate.trimmingCharacters(in: .whitespaces).isEmpty { return candidate }
        }
        return "Folder"
    }

    /// The types a native client draws inline (web's OPENS_IN_BROWSER, image types only).
    private static let rasterTypes: Set<String> = [
        "image/avif", "image/bmp", "image/gif", "image/heic", "image/heif", "image/jpeg",
        "image/png", "image/tiff", "image/vnd.microsoft.icon", "image/webp", "image/x-icon",
    ]

    /// A picture a client may draw inline: a raster image on the list. Never an SVG, a PDF or a page.
    public static func isRasterImage(_ mimeType: String) -> Bool {
        let bare = mimeType.split(separator: ";", maxSplits: 1).first?
            .trimmingCharacters(in: .whitespaces).lowercased() ?? ""
        return bare.hasPrefix("image/") && rasterTypes.contains(bare)
    }
}

/// The route's envelope: `{ "folder": {…} }` for a bundle, `{ "folder": null }` for one file.
struct AttachmentFolderResponse: Decodable {
    let folder: AttachmentFolder?
}
