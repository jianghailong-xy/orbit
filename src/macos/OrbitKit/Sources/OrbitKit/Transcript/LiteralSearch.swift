import Foundation

extension String {
    /// Whether the string's UTF-8 holds `needle`'s bytes: a byte-wise `memmem`, for the ASCII markers a
    /// transcript note is screened for before it is parsed (`<orbit-subagent-finished>`, …). Foundation's
    /// `contains` compares character by character, Unicode-aware, which a long note pays for on every
    /// build of the rows; a marker's bytes need none of that. A hit only lets the parse run, which still
    /// decides. A bridged or non-contiguous string is read through a contiguous copy, so it is never missed.
    public func containsLiteral(_ needle: StaticString) -> Bool {
        needle.withUTF8Buffer { n in
            guard n.count > 0 else { return true }
            if let hit = utf8.withContiguousStorageIfAvailable({ Self.bytes($0, n) }) { return hit }
            var copy = self
            return copy.withUTF8 { Self.bytes($0, n) }
        }
    }

    private static func bytes(_ h: UnsafeBufferPointer<UInt8>, _ n: UnsafeBufferPointer<UInt8>) -> Bool {
        guard h.count >= n.count, let hb = h.baseAddress, let nb = n.baseAddress else { return false }
        return memmem(hb, h.count, nb, n.count) != nil
    }
}
