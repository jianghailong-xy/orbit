import Foundation

/// Room around a link drawn as an icon and a name (an Orbit reference, an inline file), only on a side where it would
/// otherwise touch a word (web `rehypeReferenceGaps`). Chinese prose has no spaces, so such a link runs into the words
/// on either side; beside a space or punctuation the gap is already there, and adding one would double it.
public enum LinkGap {
    /// The room, as a share of the type size: the web's `margin: 0 0.3em` on the Mac, whose type follows the web's; the
    /// phones' larger type keeps 0.2.
    #if os(macOS)
    public static let em: Double = 0.3
    #else
    public static let em: Double = 0.2
    #endif

    /// Whether `neighbour`, the character beside the link, is a letter, digit or ideograph.
    public static func isNeeded(beside neighbour: Character?) -> Bool {
        guard let neighbour else { return false }
        return neighbour.isLetter || neighbour.isNumber
    }
}
