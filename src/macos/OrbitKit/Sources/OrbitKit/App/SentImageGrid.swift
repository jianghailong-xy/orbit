import CoreGraphics

/// Layout rules for a user turn's multi-image thumbnail grid (two or more sent images).
///
/// Four images form a balanced 2×2 grid rather than wrapping into a 3+1 orphan row; two images sit
/// side by side; three and five or more use three columns with trailing-aligned partial rows. Tile
/// sizes fit inside the narrowest iPhone user-turn column (283pt on a 375pt screen behind the 60pt
/// gutter) without forcing an unplanned wrap.
public enum SentImageGrid {
    public static let spacing: CGFloat = 6
    public static let bubbleGap: CGFloat = 8
    public static let cornerRadius: CGFloat = 10

    /// Maximum tiles per row for `count` sent images (2 for pairs and 2×2 fours; 3 otherwise).
    public static func columns(for count: Int) -> Int {
        switch count {
        case ...1: 1
        case 2, 4: 2
        default: 3
        }
    }

    /// Square tile side length in points for `count` sent images.
    public static func tileSide(for count: Int, isIOS: Bool) -> CGFloat {
        let twoCol = columns(for: count) == 2
        if isIOS {
            return twoCol ? 122 : 90
        } else {
            return twoCol ? 104 : 92
        }
    }

    /// Total width of one full row of `columns(for: count)` tiles, including inter-tile gaps.
    public static func rowWidth(for count: Int, isIOS: Bool) -> CGFloat {
        let cols = columns(for: count)
        let side = tileSide(for: count, isIOS: isIOS)
        return CGFloat(cols) * side + CGFloat(max(0, cols - 1)) * spacing
    }
}
