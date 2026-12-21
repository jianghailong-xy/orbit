import Foundation

/// An image attachment's size in pixels, as it is drawn upright. The apiserver reads it from the
/// image's header at upload and writes it into the transcript events that show the picture — a
/// `user` event's `attachments[]` items and an event's `imageSizes` — so a client can reserve the
/// picture's final box while its bytes load instead of reflowing when they land (web parity:
/// `@orbit/shared` `imageSizes.ts`).
public struct ImageSize: Equatable, Sendable, Codable {
    public let width: Int
    public let height: Int

    public init?(width: Int, height: Int) {
        guard width > 0, height > 0 else { return nil }
        self.width = width
        self.height = height
    }

    /// `value`'s `width` and `height` as a size: two positive whole numbers, or nil.
    init?(_ value: JSONValue?) {
        guard let width = Self.whole(value?["width"]), let height = Self.whole(value?["height"]) else { return nil }
        self.init(width: width, height: height)
    }

    /// A whole number, which a JSON number written as `1200.0` still is; `1.5` or a string is not.
    private static func whole(_ value: JSONValue?) -> Int? {
        switch value {
        case .int(let i)?: return i
        case .double(let d)? where d.rounded() == d && abs(d) < 1e15: return Int(d)
        default: return nil
        }
    }

    /// Every image size an event's payload states, by attachment id: its `attachments[]` and its
    /// `imageSizes` (keyed by the id as the event's text writes it). Values that are not two
    /// positive whole numbers are skipped; an older event states none.
    static func stated(in payload: JSONValue) -> [String: ImageSize] {
        var sizes: [String: ImageSize] = [:]
        if case .array(let refs)? = payload["attachments"] {
            for ref in refs {
                if let id = ref["id"]?.stringValue, let size = ImageSize(ref) { sizes[id] = size }
            }
        }
        if case .object(let stated)? = payload["imageSizes"] {
            for (id, value) in stated {
                if let size = ImageSize(value) { sizes[id] = size }
            }
        }
        return sizes
    }

    public var cgSize: CGSize { CGSize(width: width, height: height) }
}

/// How a transcript picture is sized against its cap. One function for the picture once loaded and
/// for the placeholder it waits in, so a placeholder drawn from a stored `ImageSize` is exactly the
/// frame the picture then takes.
public enum ImageFit {
    /// Scale `src` to touch `cap` while keeping its aspect ratio — up as well as down when
    /// `upscale`, otherwise down only (a picture already inside the cap keeps its size). A
    /// degenerate source answers the cap itself.
    public static func fitted(_ src: CGSize, cap: CGSize, upscale: Bool) -> CGSize {
        guard src.width > 0, src.height > 0 else { return cap }
        var k = min(cap.width / src.width, cap.height / src.height)
        if !upscale { k = min(k, 1) }
        return CGSize(width: src.width * k, height: src.height * k)
    }
}
