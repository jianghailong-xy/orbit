import Foundation

/// Room around a link drawn as an icon and a name (an Orbit reference, an inline file), only on a side where it would
/// otherwise touch a word (web `rehypeReferenceGaps`). Chinese prose has no spaces, so such a link runs into the words
/// on either side; beside a space or punctuation the gap is already there, and adding one would double it.
public enum LinkGap {
    /// The room, as a share of the type size (web `margin: 0 0.2em`).
    public static let em: Double = 0.2

    /// Whether `neighbour`, the character beside the link, is a letter, digit or ideograph.
    public static func isNeeded(beside neighbour: Character?) -> Bool {
        guard let neighbour else { return false }
        return neighbour.isLetter || neighbour.isNumber
    }
}
