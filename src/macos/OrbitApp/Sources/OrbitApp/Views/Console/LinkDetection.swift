import Foundation

/// URL detection for prose the Markdown parse leaves plain. CommonMark only linkifies the explicit
/// `[text](url)` / `<url>` forms, so a pasted bare link would render as dead text; web's remark-gfm
/// autolinks those literals, and this is the iOS/macOS half of that parity. Applied to every
/// inline-Markdown parse (see `inlineMarkdown` / `inlineMarkdownAttributed`), so it covers the user
/// bubble — where pasted links are the common case — and the assistant reply alike.
enum LinkDetection {
    // Precompiled regex instead of `NSDataDetector`: `NSDataDetector` invokes `liblangid` and
    // DataDetectorsCore heuristics across the whole paragraph even though we only linkify
    // explicit `http(s)://` URLs. Excludes whitespace, HTML/Markdown delimiters (`<`, `>`, `"`,
    // backtick), smart quotes, and fullwidth/CJK punctuation so surrounding prose terminates cleanly.
    private static let urlRegex = try? NSRegularExpression(
        pattern: #"(?<![A-Za-z0-9])https?://[^\s<>"`\u2018-\u201F\u3000-\u303F\uFF01-\uFF60]+"#,
        options: [.caseInsensitive]
    )
    private static let trailingAlways: Set<Character> = [".", ",", ";", ":", "!", "?", "'"]
    private static let trailingClosers: [Character: Character] = [")": "(", "]": "[", "}": "{"]

    /// Fast, zero-allocation scan for `://` in UTF-8 bytes so prose without any URL scheme skips
    /// both case-insensitive `String.range(of:)` and regex evaluation.
    private static func mayContainScheme(_ text: String) -> Bool {
        var state = 0
        for byte in text.utf8 {
            switch state {
            case 0: state = byte == 0x3A ? 1 : 0       // ':'
            case 1: state = byte == 0x2F ? 2 : (byte == 0x3A ? 1 : 0) // '/'
            default:
                if byte == 0x2F { return true }
                state = byte == 0x3A ? 1 : 0
            }
        }
        return false
    }

    /// Fast, zero-allocation scan for `://` over `AttributedString.unicodeScalars` so paragraphs
    /// without URLs avoid materializing `String(attributed.characters)`.
    private static func mayContainScheme(_ attributed: AttributedString) -> Bool {
        var state = 0
        for scalar in attributed.unicodeScalars {
            switch state {
            case 0: state = scalar == ":" ? 1 : 0
            case 1: state = scalar == "/" ? 2 : (scalar == ":" ? 1 : 0)
            default:
                if scalar == "/" { return true }
                state = scalar == ":" ? 1 : 0
            }
        }
        return false
    }

    /// URL matches in `text` as UTF-16 (`NSString`) ranges. Empty when there are none.
    ///
    /// Restricted to explicit `http(s)://` links: bare `www.` hosts and email addresses are never
    /// auto-linked, matching web's explicit-scheme behavior and avoiding false-positive links.
    static func matches(in text: String) -> [(range: NSRange, url: URL)] {
        guard let urlRegex, !text.isEmpty, mayContainScheme(text),
              text.range(of: "http://", options: .caseInsensitive) != nil
                || text.range(of: "https://", options: .caseInsensitive) != nil else { return [] }
        let ns = text as NSString
        let full = NSRange(location: 0, length: ns.length)
        return urlRegex.matches(in: text, range: full).compactMap { m in
            let raw = ns.substring(with: m.range)
            let trimmed = trimTrailingPunctuation(raw)
            guard !trimmed.isEmpty,
                  let url = URL(string: trimmed),
                  let scheme = url.scheme?.lowercased(),
                  scheme == "http" || scheme == "https",
                  let host = url.host,
                  host.contains(where: { $0.isLetter || $0.isNumber }) else { return nil }
            let range = NSRange(location: m.range.location, length: trimmed.utf16.count)
            return (range, url)
        }
    }

    /// Strips sentence punctuation after a bare URL while keeping balanced closing brackets that
    /// belong to the URL itself (e.g. `https://en.wikipedia.org/wiki/Foo_(bar)`).
    private static func trimTrailingPunctuation(_ raw: String) -> String {
        var slice = raw[...]
        while let last = slice.last {
            if trailingAlways.contains(last) {
                slice = slice.dropLast()
                continue
            }
            if let opener = trailingClosers[last] {
                let closers = slice.reduce(0) { $0 + ($1 == last ? 1 : 0) }
                let openers = slice.reduce(0) { $0 + ($1 == opener ? 1 : 0) }
                if closers > openers {
                    slice = slice.dropLast()
                    continue
                }
            }
            break
        }
        return String(slice)
    }

    /// `attributed` with `.link` overlaid on the bare URLs in its text, so they draw tinted and open
    /// on tap/click. Runs that already carry a link are skipped — a real Markdown link whose *label*
    /// is a URL (`[https://a](https://b)`) must keep pointing at its own href. Text without a bare URL
    /// is returned untouched, so the common case costs one detector pass and no copy.
    static func linkifying(_ attributed: AttributedString) -> AttributedString {
        guard mayContainScheme(attributed) else { return attributed }
        let plain = String(attributed.characters)
        let hits = matches(in: plain)
        guard !hits.isEmpty else { return attributed }
        var out = attributed
        for (nsRange, url) in hits {
            guard let found = Range(nsRange, in: plain) else { continue }
            // NSRange (UTF-16) → character offsets, which is what AttributedString indexes by. The
            // offsets stay valid across the loop: overlaying an attribute never changes the text.
            let lower = plain.distance(from: plain.startIndex, to: found.lowerBound)
            let upper = plain.distance(from: plain.startIndex, to: found.upperBound)
            let start = out.index(out.startIndex, offsetByCharacters: lower)
            let end = out.index(out.startIndex, offsetByCharacters: upper)
            guard out[start..<end].runs.allSatisfy({ $0.link == nil }) else { continue }
            out[start..<end].link = url
        }
        return out
    }
}
