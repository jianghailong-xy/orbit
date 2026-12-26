import Foundation

/// UTF-16 line-start index for the large monospace output viewer.
///
/// Built in one linear pass over UTF-16 code units (matching `NSString` / `UITextView` / TextKit 2
/// offsets) so the viewer can:
/// - map any visible TextKit 2 fragment offset to its 1-based line number in O(log N) for the
///   line-number gutter and live header ("Line 248 of 678"),
/// - scrub by exact line position instead of TextKit 2's partial `contentSize` estimate, and
/// - size a non-wrapping horizontal scroll container from the longest line's visual column width.
public struct MonospaceLineIndex: Equatable, Sendable {
    /// UTF-16 offset of the first code unit of each logical line (`lineStarts.count == lineCount`).
    /// Empty for an empty string.
    public let lineStarts: [Int]
    /// Total UTF-16 code-unit length of the indexed string.
    public let utf16Length: Int
    /// Maximum visual column count across all lines (tabs expanded to 4-column stops; CJK/fullwidth
    /// and surrogate pairs counted as 2 columns).
    public let maxLineColumns: Int

    public var lineCount: Int { lineStarts.count }
    public var isEmpty: Bool { lineStarts.isEmpty }

    /// Minimum decimal digits needed to display the highest line number (at least 2 so the gutter
    /// stays visually steady for short files).
    public var gutterDigits: Int {
        guard lineCount > 0 else { return 2 }
        var n = lineCount
        var digits = 0
        while n > 0 {
            digits += 1
            n /= 10
        }
        return max(2, digits)
    }

    public init(text: String) {
        let utf16 = text.utf16
        let length = utf16.count
        self.utf16Length = length
        guard length > 0 else {
            self.lineStarts = []
            self.maxLineColumns = 0
            return
        }

        var starts: [Int] = [0]
        if length > 256 {
            starts.reserveCapacity(min(length / 32, 32_768))
        }

        var maxCols = 0
        var col = 0
        var offset = 0
        var i = utf16.startIndex
        let end = utf16.endIndex

        while i < end {
            let unit = utf16[i]
            switch unit {
            case 0x000A, 0x0085, 0x2028, 0x2029: // LF, NEL, LS, PS
                if col > maxCols { maxCols = col }
                col = 0
                let nextOffset = offset + 1
                if nextOffset < length {
                    starts.append(nextOffset)
                }
                i = utf16.index(after: i)
                offset = nextOffset
            case 0x000D: // CR or CRLF
                if col > maxCols { maxCols = col }
                col = 0
                let nextIdx = utf16.index(after: i)
                if nextIdx < end && utf16[nextIdx] == 0x000A {
                    let afterCRLF = offset + 2
                    if afterCRLF < length {
                        starts.append(afterCRLF)
                    }
                    i = utf16.index(after: nextIdx)
                    offset = afterCRLF
                } else {
                    let afterCR = offset + 1
                    if afterCR < length {
                        starts.append(afterCR)
                    }
                    i = nextIdx
                    offset = afterCR
                }
            case 0x0009: // TAB -> next 4-column tab stop
                col += 4 - (col % 4)
                i = utf16.index(after: i)
                offset += 1
            case 0x2E80...0x9FFF, 0xAC00...0xD7AF, 0xFF00...0xFFEF:
                col += 2
                i = utf16.index(after: i)
                offset += 1
            case 0xD800...0xDBFF: // High surrogate (emoji / supplementary ideographs)
                col += 2
                let nextIdx = utf16.index(after: i)
                if nextIdx < end && (0xDC00...0xDFFF).contains(utf16[nextIdx]) {
                    i = utf16.index(after: nextIdx)
                    offset += 2
                } else {
                    i = nextIdx
                    offset += 1
                }
            default:
                col += 1
                i = utf16.index(after: i)
                offset += 1
            }
        }
        if col > maxCols { maxCols = col }

        self.lineStarts = starts
        self.maxLineColumns = maxCols
    }

    /// 1-based line number containing `offset` (UTF-16 code units from start of text). Returns 0 for
    /// empty text.
    public func lineNumber(forUTF16Offset offset: Int) -> Int {
        guard !lineStarts.isEmpty else { return 0 }
        let target = max(0, min(offset, utf16Length))
        var lo = 0
        var hi = lineStarts.count - 1
        while lo < hi {
            let mid = (lo + hi + 1) / 2
            if lineStarts[mid] <= target {
                lo = mid
            } else {
                hi = mid - 1
            }
        }
        return lo + 1
    }

    /// UTF-16 offset where 1-based `line` begins. Clamped to `1...lineCount`; returns 0 if empty.
    public func utf16Offset(forLine line: Int) -> Int {
        guard !lineStarts.isEmpty else { return 0 }
        let idx = max(0, min(line - 1, lineStarts.count - 1))
        return lineStarts[idx]
    }

    /// 1-based line number shown in the scrub HUD for a 0…1 rail progress. Runs `1...lineCount`
    /// end-to-end and sits at the same relative vertical fraction in the viewport as the finger.
    public func lineNumber(forProgress progress: Double) -> Int {
        guard !lineStarts.isEmpty else { return 0 }
        let p = Self.clamped(progress)
        guard lineCount > 1 else { return 1 }
        return 1 + Int((Double(lineCount - 1) * p).rounded())
    }

    /// 1-based line to position at the top of the viewport for a 0…1 rail progress, given how many
    /// logical lines currently span the viewport height. Ensures `lineNumber(forProgress: p)` is
    /// always visible on screen and `p == 1` lands smoothly on the final screenful.
    public func targetTopLine(forProgress progress: Double, visibleLineSpan: Int) -> Int {
        guard !lineStarts.isEmpty else { return 0 }
        let p = Self.clamped(progress)
        let span = max(1, min(visibleLineSpan, lineCount))
        let maxTopLine = max(1, lineCount - span + 1)
        return 1 + Int((Double(maxTopLine - 1) * p).rounded())
    }

    /// Drift-free 0…1 scroll progress derived from the visible logical line range rather than
    /// TextKit 2's partial `contentSize` estimate.
    /// Returns `nil` when all lines fit in one screen (or when only one line exists) so the caller
    /// can fall back to pixel offset for a single giant wrapped line.
    public func progress(
        topVisibleLine: Int,
        bottomVisibleLine: Int,
        atTop: Bool,
        atBottom: Bool
    ) -> Double? {
        guard lineCount > 1 else { return nil }
        let top = max(1, min(topVisibleLine, lineCount))
        let bottom = max(top, min(bottomVisibleLine, lineCount))
        let visibleSpan = max(1, bottom - top + 1)
        let scrollableLines = lineCount - visibleSpan
        guard scrollableLines > 0 else { return nil }
        if atTop { return 0 }
        if atBottom { return 1 }
        return Self.clamped(Double(top - 1) / Double(scrollableLines))
    }

    /// Subheader position copy: `"Line 248 of 678"` while scrolled away from the top or actively
    /// scrubbing, otherwise `"678 lines"` (or `"1 line"`).
    public static func headerLabel(
        lineCount: Int,
        activeLine: Int?,
        isScrolledOrScrubbing: Bool,
        l10n: OrbitL10n = OrbitL10n(.en)
    ) -> String {
        let total = max(0, lineCount)
        if isScrolledOrScrubbing, total > 0, let line = activeLine {
            let clampedLine = max(1, min(line, total))
            return l10n.t(OrbitL10n.Sessions.transcriptLineOf,
                          ["line": .text(clampedLine.formatted()), "total": .text(total.formatted())])
        }
        return l10n.t(OrbitL10n.Sessions.transcriptLineCount, ["count": .number(total), "total": .text(total.formatted())])
    }

    /// Compact floating HUD copy while dragging the scrub rail: `"Line 248 / 678"`.
    public static func scrubHUDLabel(line: Int, lineCount: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let total = max(1, lineCount)
        let clampedLine = max(1, min(line, total))
        return l10n.t(OrbitL10n.Sessions.transcriptLineHud,
                      ["line": .text(clampedLine.formatted()), "total": .text(total.formatted())])
    }

    private static func clamped(_ value: Double) -> Double {
        value.isFinite ? min(1, max(0, value)) : 0
    }
}
