import SwiftUI
#if os(macOS)
import AppKit
#endif

/// An SVG path (absolute `M`/`L`/`C`/`Z` only) rendered as a SwiftUI `Shape`, aspect-fit and
/// centered into the target rect from a 24×24 viewBox.
///
/// Brand marks are drawn as vectors rather than asset-catalog images because the agent avatar is
/// shared source compiled into *both* clients, and the macOS app ships no compiled asset catalog
/// (its DMG build makes an `.icns` with `iconutil`, never runs `actool`) — so an `Image("…")`
/// would resolve on iOS yet render blank on macOS. A vector path renders identically on both.
struct VectorMark: Shape {
    /// Path data normalized offline to absolute `M L C Z` (elliptical arcs flattened to cubics).
    /// Numbers are whitespace-separated; a command letter may be glued to its first number
    /// (e.g. `C-0.06 …`). Filled non-zero, matching the source artwork's winding.
    let pathData: String
    var viewBox: CGFloat = 24

    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / viewBox
        let ox = rect.midX - viewBox * scale / 2
        let oy = rect.midY - viewBox * scale / 2
        func map(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: ox + x * scale, y: oy + y * scale) }

        let tokens = Self.tokenize(pathData)
        var path = Path()
        var i = 0
        func num() -> CGFloat {
            defer { i += 1 }
            if i < tokens.count, case let .number(v) = tokens[i] { return v }
            return 0
        }
        var last: Character = "M"
        while i < tokens.count {
            var cmd = last
            if case let .command(c) = tokens[i] { cmd = c; i += 1 }
            last = cmd
            switch cmd {
            case "M": path.move(to: map(num(), num()))
            case "L": path.addLine(to: map(num(), num()))
            case "C":
                let c1 = map(num(), num()), c2 = map(num(), num()), end = map(num(), num())
                path.addCurve(to: end, control1: c1, control2: c2)
            case "Z": path.closeSubpath()
            default: i += 1   // unreachable for normalized data; guards against a stray token
            }
        }
        return path
    }

    private enum Token { case command(Character); case number(CGFloat) }

    private static func tokenize(_ s: String) -> [Token] {
        var tokens: [Token] = []
        var buf = ""
        func flush() {
            if !buf.isEmpty { tokens.append(.number(CGFloat(Double(buf) ?? 0))); buf = "" }
        }
        for ch in s {
            switch ch {
            case "M", "L", "C", "Z": flush(); tokens.append(.command(ch))
            case " ", ",", "\n", "\t": flush()
            case "-", "+":
                // A sign starts a new number. Our data space-separates every number, but split
                // defensively — unless it's an exponent sign (no exponents in the normalized data).
                if !buf.isEmpty, buf.last != "e", buf.last != "E" { flush() }
                buf.append(ch)
            default: buf.append(ch)
            }
        }
        flush()
        return tokens
    }
}

/// Which provider brand a mark should render. Cases are exactly the web preset table
/// (`PROVIDER_PRESETS` in src/shared) that ships an official glyph, plus Pi (web's `ENGINE_BRAND`), so a
/// provider looks the same in the browser and in the native clients. Anything else is `.generic` — the neutral grey
/// tile with a letter monogram, matching web's `NEUTRAL_BRAND`, so a provider we have no artwork
/// for is labelled truthfully rather than wearing another vendor's mark.
///
/// The paths and colours below are generated from the two web sources — `providerGlyphs.ts` and
/// `providerPresets.ts` — with the glyphs normalized offline into the absolute `M L C Z` subset
/// `VectorMark` parses (relative commands, H/V, S/T shorthand and elliptical arcs are all resolved
/// there, and each result was diffed against the browser rendering before being pasted in).
enum AgentBrand: Hashable {
    case claude, codex, gemini, deepseek, kimi, glm, minimax, qwen, cursor, grok, pi, generic

    /// Resolve from a preset key or provider slug. Engine slugs map to the preset they run
    /// (`claude` → Anthropic, `codex` → OpenAI), mirroring web's `ENGINE_PRESET`; the Antigravity CLI
    /// wears Google Gemini's, whose quota it spends (the owner's choice D2, 2026-12-03). DeepSeek
    /// Harness (`dsh`) wears DeepSeek's whale, the keys it runs on, as web's `brandForProvider` gives it.
    static func from(_ provider: String?) -> AgentBrand {
        switch provider?.lowercased() {
        case "codex", "openai":            return .codex
        case "claude", "anthropic", nil:   return .claude
        case "gemini", "google", "antigravity": return .gemini
        case "deepseek", "deepseek-harness", "dsh": return .deepseek
        case "kimi", "moonshot":           return .kimi
        case "glm", "zai", "z.ai":         return .glm
        case "minimax":                    return .minimax
        case "qwen", "qwen-coding-plan", "dashscope": return .qwen
        // Cursor CLI, the engine, and a Cursor key (`cursor-api`) wear Cursor's cube (the owner's D3).
        case "cursor", "cursor-api":       return .cursor
        case "grok", "xai":                return .grok
        // Pi has no vendor preset: the engine wears its own mark (web's ENGINE_BRAND).
        case "pi":                         return .pi
        default:                           return .generic
        }
    }

    /// First letter of the display label (web's `NEUTRAL_BRAND`), falling back to the slug, then "?".
    static func monogram(provider: String?, label: String?) -> String {
        let source = (label?.trimmingCharacters(in: .whitespaces).isEmpty == false ? label : provider) ?? ""
        return source.first.map { String($0).uppercased() } ?? "?"
    }

    /// The official mark, or `nil` for `.generic` (which renders a monogram instead).
    var markPath: String? {
        switch self {
        case .claude:   return Self.claudeMark
        case .codex:    return Self.codexMark
        case .gemini:   return Self.geminiMark
        case .deepseek: return Self.deepseekMark
        case .kimi:     return Self.kimiMark
        case .glm:      return Self.glmMark
        case .minimax:  return Self.minimaxMark
        case .qwen:     return Self.qwenMark
        case .cursor:   return Self.cursorMark
        case .grok:     return Self.grokMark
        case .pi:       return Self.piMark
        case .generic:  return nil
        }
    }

    /// Mark size as a fraction of the tile — web draws every glyph at 0.56 of the tile, and the
    /// marks share one 24×24 viewBox, so a single ratio keeps the set optically even.
    var markScale: CGFloat { self == .generic ? 0 : 0.56 }

    /// sRGB gradient stops (`from` → `to`), straight from the web preset's `brand.from`/`brand.to`.
    var gradientRGB: (from: (CGFloat, CGFloat, CGFloat), to: (CGFloat, CGFloat, CGFloat)) {
        switch self {
        case .claude:   return ((0.851, 0.467, 0.341), (0.757, 0.373, 0.235)) // #d97757 → #c15f3c
        case .codex:    return ((0.294, 0.318, 0.345), (0.122, 0.133, 0.149)) // #4b5158 → #1f2226
        case .gemini:   return ((0.259, 0.522, 0.957), (0.608, 0.447, 0.796)) // #4285f4 → #9b72cb
        case .deepseek: return ((0.357, 0.486, 1.000), (0.227, 0.341, 0.910)) // #5b7cff → #3a57e8
        case .kimi:     return ((0.227, 0.227, 0.227), (0.067, 0.067, 0.067)) // #3a3a3a → #111111
        case .glm:      return ((0.200, 0.714, 0.690), (0.118, 0.557, 0.557)) // #33b6b0 → #1e8e8e
        case .minimax:  return ((1.000, 0.357, 0.463), (0.882, 0.114, 0.282)) // #ff5b76 → #e11d48
        case .qwen:     return ((0.478, 0.447, 1.000), (0.310, 0.275, 0.898)) // #7a72ff → #4f46e5
        case .cursor:   return ((0.169, 0.169, 0.169), (0.000, 0.000, 0.000)) // #2b2b2b → #000000
        case .grok:     return ((0.153, 0.153, 0.153), (0.000, 0.000, 0.000)) // #272727 → #000000
        case .pi:       return ((0.067, 0.067, 0.067), (0.067, 0.067, 0.067)) // #111111, Pi's official dark
        case .generic:  return ((0.604, 0.627, 0.659), (0.420, 0.443, 0.471)) // #9aa0a8 → #6b7178
        }
    }

    /// The tile's gradient stops, straight from the web preset's `brand.from`/`brand.to`.
    var gradient: (from: Color, to: Color) {
        let rgb = gradientRGB
        return (Color(red: rgb.from.0, green: rgb.from.1, blue: rgb.from.2),
                Color(red: rgb.to.0, green: rgb.to.1, blue: rgb.to.2))
    }

    /// Path data for each mark, normalized offline from the web glyph table to the absolute
    /// `M L C Z` subset `VectorMark` parses (see the generator note in the type doc).
    static let claudeMark = "M4.709 15.955 L9.429 13.308 L9.509 13.078 L9.429 12.95 L9.2 12.95 L8.41 12.902 L5.712 12.829 L3.373 12.732 L1.107 12.61 L0.536 12.489 L0 11.784 L0.055 11.432 L0.535 11.111 L1.221 11.171 L2.741 11.274 L5.019 11.432 L6.671 11.529 L9.12 11.784 L9.509 11.784 L9.564 11.627 L9.43 11.529 L9.327 11.432 L6.969 9.836 L4.417 8.148 L3.081 7.176 L2.357 6.685 L1.993 6.223 L1.835 5.215 L2.491 4.493 L3.372 4.553 L3.597 4.614 L4.49 5.3 L6.398 6.776 L8.889 8.609 L9.254 8.913 L9.399 8.81 L9.418 8.737 L9.254 8.463 L7.899 6.017 L6.453 3.527 L5.809 2.495 L5.639 1.876 C5.5742 1.6383 5.5393 1.3934 5.535 1.147 L6.283 0.134 L6.696 0 L7.692 0.134 L8.112 0.498 L8.732 1.912 L9.734 4.141 L11.289 7.171 L11.745 8.069 L11.988 8.901 L12.079 9.156 L12.237 9.156 L12.237 9.01 L12.365 7.304 L12.602 5.209 L12.832 2.514 L12.912 1.754 L13.288 0.844 L14.035 0.352 L14.619 0.632 L15.099 1.317 L15.032 1.761 L14.746 3.612 L14.187 6.515 L13.823 8.457 L14.035 8.457 L14.278 8.215 L15.263 6.909 L16.915 4.845 L17.645 4.025 L18.495 3.121 L19.042 2.69 L20.075 2.69 L20.835 3.819 L20.495 4.985 L19.431 6.332 L18.55 7.474 L17.286 9.174 L16.496 10.534 L16.569 10.644 L16.757 10.624 L19.613 10.018 L21.156 9.738 L22.997 9.423 L23.83 9.811 L23.921 10.206 L23.593 11.013 L21.624 11.499 L19.315 11.961 L15.876 12.774 L15.834 12.804 L15.883 12.865 L17.432 13.011 L18.094 13.047 L19.716 13.047 L22.736 13.272 L23.526 13.794 L24 14.432 L23.921 14.917 L22.706 15.537 L21.066 15.148 L17.237 14.238 L15.925 13.909 L15.743 13.909 L15.743 14.019 L16.836 15.087 L18.842 16.897 L21.351 19.227 L21.478 19.805 L21.156 20.26 L20.816 20.211 L18.611 18.554 L17.76 17.807 L15.834 16.187 L15.706 16.187 L15.706 16.357 L16.15 17.006 L18.495 20.527 L18.617 21.607 L18.447 21.96 L17.839 22.173 L17.171 22.051 L15.797 20.126 L14.382 17.959 L13.239 16.016 L13.099 16.096 L12.425 23.35 L12.109 23.72 L11.38 24 L10.773 23.539 L10.451 22.792 L10.773 21.316 L11.162 19.392 L11.477 17.862 L11.763 15.962 L11.933 15.33 L11.921 15.288 L11.781 15.306 L10.347 17.273 L8.167 20.218 L6.441 22.063 L6.027 22.227 L5.31 21.857 L5.377 21.195 L5.778 20.606 L8.166 17.57 L9.606 15.688 L10.536 14.602 L10.53 14.444 L10.475 14.444 L4.132 18.56 L3.002 18.706 L2.515 18.25 L2.576 17.504 L2.807 17.261 L4.715 15.949 L4.709 15.955 Z"
    static let codexMark = "M9.205 8.658 L9.205 6.398 C9.205 6.208 9.277 6.065 9.443 5.97 L13.986 3.354 C14.605 2.997 15.342 2.831 16.103 2.831 C18.957 2.831 20.765 5.043 20.765 7.397 C20.765 7.564 20.765 7.754 20.741 7.944 L16.031 5.185 C15.7699 5.0188 15.4361 5.0188 15.175 5.185 L9.205 8.658 Z M19.814 17.458 L19.814 12.06 C19.814 11.727 19.671 11.49 19.385 11.323 L13.415 7.85 L15.365 6.732 C15.5094 6.637 15.6966 6.637 15.841 6.732 L20.384 9.349 C21.693 10.109 22.573 11.727 22.573 13.297 C22.573 15.105 21.503 16.77 19.813 17.46 Z M7.802 12.703 L5.852 11.561 C5.685 11.466 5.613 11.323 5.613 11.133 L5.613 5.899 C5.613 3.354 7.563 1.427 10.204 1.427 C11.204 1.427 12.131 1.76 12.916 2.355 L8.23 5.067 C7.945 5.233 7.802 5.471 7.802 5.804 L7.802 12.702 Z M12 15.128 L9.205 13.558 L9.205 10.228 L12 8.658 L14.795 10.228 L14.795 13.558 L12 15.128 Z M13.796 22.358 C12.796 22.358 11.869 22.026 11.084 21.431 L15.77 18.719 C16.055 18.553 16.198 18.315 16.198 17.982 L16.198 11.084 L18.172 12.226 C18.339 12.321 18.41 12.464 18.41 12.654 L18.41 17.887 C18.41 20.432 16.436 22.359 13.796 22.359 Z M8.159 17.055 L3.615 14.438 C2.307 13.677 1.427 12.06 1.427 10.49 C1.4207 8.6652 2.5214 7.0187 4.21 6.327 L4.21 11.75 C4.21 12.083 4.353 12.321 4.638 12.488 L10.585 15.937 L8.635 17.055 C8.4906 17.1503 8.3034 17.1503 8.159 17.055 Z M7.897 20.955 C5.209 20.955 3.235 18.934 3.235 16.436 C3.235 16.246 3.259 16.056 3.282 15.866 L7.968 18.576 C8.254 18.743 8.539 18.743 8.824 18.576 L14.794 15.128 L14.794 17.388 C14.794 17.578 14.724 17.721 14.557 17.816 L10.014 20.432 C9.395 20.789 8.658 20.955 7.897 20.955 Z M13.796 23.785 C16.6215 23.7852 19.0571 21.7973 19.623 19.029 C22.287 18.339 24 15.84 24 13.296 C24 11.631 23.287 10.014 22.002 8.848 C22.121 8.348 22.192 7.849 22.192 7.35 C22.192 3.949 19.433 1.403 16.246 1.403 C15.604 1.403 14.986 1.498 14.366 1.713 C13.256 0.6204 11.7625 0.0056 10.205 0 C7.3792 -0.0001 4.9435 1.9883 4.378 4.757 C1.713 5.447 0 7.945 0 10.49 C0 12.156 0.713 13.773 1.998 14.938 C1.879 15.438 1.808 15.938 1.808 16.437 C1.808 19.838 4.567 22.383 7.754 22.383 C8.396 22.383 9.014 22.288 9.634 22.074 C10.7441 23.167 12.2381 23.7819 13.796 23.787 Z"
    static let geminiMark = "M20.616 10.835 C18.9548 10.1278 17.4442 9.1091 16.166 7.834 C14.3859 6.0503 13.1159 3.8225 12.488 1.382 C12.4313 1.159 12.2306 1.0029 12.0005 1.0029 C11.7704 1.0029 11.5697 1.159 11.513 1.382 C10.8838 3.8222 9.6136 6.0498 7.834 7.834 C6.5556 9.109 5.0451 10.1276 3.384 10.835 C2.734 11.115 2.066 11.34 1.382 11.513 C1.1576 11.5681 0.9998 11.7694 0.9998 12.0005 C0.9998 12.2316 1.1576 12.4329 1.382 12.488 C2.066 12.66 2.732 12.885 3.384 13.165 C5.0452 13.8722 6.5558 14.8909 7.834 16.166 C9.6146 17.9499 10.8849 20.1781 11.513 22.619 C11.5681 22.8434 11.7694 23.0012 12.0005 23.0012 C12.2316 23.0012 12.4329 22.8434 12.488 22.619 C12.66 21.934 12.885 21.268 13.165 20.616 C13.8722 18.9547 14.8908 17.4442 16.166 16.166 C17.95 14.3858 20.1782 13.1158 22.619 12.488 C22.842 12.4313 22.9981 12.2306 22.9981 12.0005 C22.9981 11.7704 22.842 11.5697 22.619 11.513 C21.9343 11.3407 21.2645 11.114 20.616 10.835 Z"
    static let deepseekMark = "M23.748 4.482 C23.494 4.358 23.384 4.595 23.236 4.716 C23.185 4.755 23.142 4.806 23.099 4.852 C22.727 5.249 22.293 5.509 21.726 5.478 C20.897 5.432 20.189 5.692 19.563 6.326 C19.43 5.544 18.988 5.078 18.316 4.778 C17.964 4.622 17.608 4.467 17.361 4.128 C17.189 3.887 17.142 3.618 17.056 3.354 C17.001 3.194 16.946 3.031 16.763 3.004 C16.563 2.973 16.485 3.14 16.407 3.28 C16.094 3.852 15.973 4.482 15.985 5.12 C16.012 6.556 16.618 7.7 17.823 8.513 C17.96 8.606 17.995 8.7 17.952 8.836 C17.87 9.116 17.772 9.388 17.686 9.669 C17.631 9.848 17.549 9.886 17.357 9.809 C16.7083 9.5302 16.119 9.1296 15.621 8.629 C14.764 7.801 13.99 6.887 13.024 6.171 C12.8002 6.0056 12.5704 5.8485 12.335 5.7 C11.35 4.743 12.465 3.957 12.723 3.864 C12.993 3.766 12.816 3.432 11.944 3.436 C11.072 3.44 10.274 3.731 9.257 4.12 C9.1059 4.1779 8.9504 4.2237 8.792 4.257 C7.8416 4.0779 6.8697 4.0435 5.909 4.155 C4.024 4.365 2.519 5.257 1.412 6.778 C0.082 8.606 -0.231 10.684 0.152 12.85 C0.555 15.134 1.721 17.025 3.512 18.503 C5.37 20.036 7.509 20.787 9.95 20.643 C11.432 20.558 13.083 20.359 14.944 18.783 C15.414 19.017 15.906 19.11 16.724 19.18 C17.354 19.239 17.96 19.15 18.429 19.052 C19.164 18.896 19.113 18.215 18.848 18.091 C16.693 17.087 17.166 17.496 16.735 17.165 C17.831 15.869 19.481 14.523 20.127 10.162 C20.177 9.815 20.134 9.597 20.127 9.317 C20.123 9.147 20.162 9.08 20.357 9.061 C20.898 9.0049 21.4229 8.8435 21.902 8.586 C23.298 7.823 23.862 6.571 23.995 5.069 C24.015 4.839 23.991 4.602 23.748 4.481 Z M11.581 18 C9.492 16.358 8.479 15.817 8.061 15.84 C7.669 15.864 7.74 16.311 7.826 16.603 C7.916 16.891 8.033 17.089 8.197 17.342 C8.311 17.509 8.389 17.758 8.084 17.945 C7.411 18.361 6.242 17.805 6.187 17.778 C4.826 16.976 3.687 15.918 2.886 14.471 C2.112 13.078 1.662 11.584 1.588 9.989 C1.568 9.603 1.681 9.467 2.065 9.397 C2.5691 9.3005 3.0856 9.2874 3.594 9.358 C5.726 9.67 7.54 10.623 9.062 12.132 C9.93 12.992 10.587 14.019 11.264 15.023 C11.984 16.089 12.758 17.105 13.744 17.937 C14.092 18.229 14.369 18.451 14.635 18.614 C13.833 18.704 12.495 18.724 11.581 18 Z M12.581 11.56 C12.5806 11.4592 12.63 11.3646 12.7129 11.3072 C12.7959 11.2499 12.9018 11.2371 12.996 11.273 C13.1173 11.3165 13.1976 11.4322 13.196 11.561 C13.1963 11.643 13.1636 11.7217 13.1053 11.7795 C13.047 11.8372 12.968 11.8691 12.886 11.868 C12.8046 11.8683 12.7265 11.8358 12.6693 11.7779 C12.6121 11.7199 12.5807 11.6414 12.582 11.56 Z M15.691 13.156 C15.491 13.237 15.292 13.307 15.101 13.316 C14.8137 13.326 14.5317 13.2363 14.303 13.062 C14.029 12.832 13.833 12.704 13.751 12.304 C13.7227 12.1085 13.7281 11.9096 13.767 11.716 C13.837 11.389 13.759 11.179 13.528 10.989 C13.341 10.833 13.102 10.79 12.84 10.79 C12.7503 10.7848 12.6632 10.758 12.586 10.712 C12.476 10.658 12.386 10.522 12.472 10.354 C12.5 10.3 12.632 10.168 12.664 10.144 C13.02 9.942 13.431 10.008 13.81 10.16 C14.162 10.304 14.428 10.568 14.811 10.942 C15.202 11.393 15.273 11.518 15.496 11.856 C15.672 12.121 15.832 12.393 15.941 12.704 C16.008 12.899 15.922 13.058 15.691 13.156 Z"
    static let kimiMark = "M21.846 0 C22.908 0 23.769 0.861 23.769 1.923 C23.769 2.985 22.908 3.846 21.846 3.846 L20.15 3.846 C20.0899 3.8463 20.0321 3.8226 19.9895 3.7802 C19.9469 3.7377 19.923 3.6801 19.923 3.62 L19.923 1.923 C19.923 0.861 20.784 0 21.846 0 Z M11.065 11.199 L18.322 3.999 C18.459 3.863 18.382 3.589 18.206 3.589 L14.3 3.589 C14.2557 3.5895 14.2135 3.6079 14.183 3.64 L6.363 11.396 C6.241 11.516 6.061 11.409 6.061 11.217 L6.061 3.82 C6.061 3.693 5.978 3.59 5.876 3.59 L3.186 3.59 C3.083 3.59 3 3.693 3 3.82 L3 19.77 C3 19.898 3.083 20 3.186 20 L5.876 20 C5.979 20 6.062 19.898 6.062 19.77 L6.062 16.52 C6.062 16.451 6.087 16.385 6.131 16.342 L8.555 13.936 C8.6082 13.8786 8.6954 13.8688 8.76 13.913 L15.244 18.685 C16.2738 19.3866 17.4589 19.8269 18.697 19.968 C18.805 19.98 18.897 19.873 18.897 19.738 L18.897 16.678 C18.897 16.561 18.827 16.466 18.733 16.451 C18.0064 16.3336 17.3145 16.0581 16.706 15.644 L11.093 11.58 C10.976 11.502 10.961 11.301 11.065 11.199 Z"
    static let glmMark = "M11.991 23.503 C11.9252 23.5019 11.8619 23.5278 11.8158 23.5746 C11.7697 23.6215 11.7448 23.6853 11.747 23.751 C11.7445 23.8169 11.7693 23.8809 11.8154 23.928 C11.8616 23.9751 11.9251 24.0011 11.991 24 C12.0571 24.0014 12.1209 23.9755 12.1672 23.9284 C12.2136 23.8813 12.2385 23.8171 12.236 23.751 C12.2402 23.6232 12.1434 23.5146 12.016 23.504 L11.991 23.503 Z M9.671 5.365 C10.5629 5.6507 11.0547 6.6048 10.77 7.497 L10.699 7.669 L10.683 7.709 L10.665 7.763 C10.595 7.923 10.561 8.083 10.561 8.261 C10.526 8.971 11.031 9.54 11.747 9.575 L12.113 9.575 C13.422 9.628 14.451 10.748 14.399 12.098 C14.347 13.43 13.247 14.478 11.921 14.425 L11.747 14.425 C11.032 14.443 10.473 15.065 10.508 15.793 C10.508 15.917 10.526 16.023 10.561 16.13 C10.77 16.503 11.101 16.788 11.521 16.93 C12.271 17.16 13.038 16.805 13.421 16.148 L13.439 16.113 C13.841 15.473 14.609 15.153 15.359 15.402 C16.213 15.686 16.737 16.628 16.458 17.569 C16.3291 17.9908 16.0377 18.344 15.648 18.5507 C15.2584 18.7575 14.8026 18.8007 14.381 18.671 C14.0055 18.546 13.685 18.2948 13.474 17.96 L13.457 17.925 C13.257 17.602 12.994 17.345 12.606 17.214 L12.55 17.196 C11.8041 16.9457 10.9853 17.2583 10.596 17.942 C10.3608 18.332 9.9758 18.6082 9.531 18.706 C8.6291 18.8992 7.7404 18.3278 7.542 17.427 C7.333 16.521 7.874 15.597 8.799 15.384 C8.8963 15.3626 8.9954 15.3509 9.095 15.349 L9.113 15.349 C9.793 15.278 10.264 14.727 10.229 14.016 C10.2206 13.7681 10.1419 13.5278 10.002 13.323 C9.7449 12.9014 9.6176 12.4135 9.636 11.92 C9.6475 11.4918 9.774 11.0746 10.002 10.712 C10.142 10.517 10.212 10.268 10.229 10.019 C10.247 9.309 9.723 8.758 9.043 8.687 L8.973 8.669 C8.8711 8.6565 8.7709 8.633 8.674 8.599 L8.624 8.58 C7.7633 8.2715 7.3007 7.3376 7.577 6.466 C7.8545 5.5864 8.7891 5.095 9.671 5.365 Z M4.096 15.475 C4.356 15.211 4.735 15.108 5.09 15.205 C5.445 15.301 5.723 15.584 5.818 15.945 C5.913 16.307 5.811 16.693 5.551 16.958 C5.149 17.368 4.498 17.368 4.096 16.958 C3.6944 16.5456 3.6944 15.8884 4.096 15.476 Z M18.941 15.181 C19.3 15.091 19.679 15.205 19.933 15.478 C20.187 15.752 20.277 16.143 20.17 16.503 C20.063 16.863 19.774 17.137 19.414 17.221 C18.863 17.349 18.314 17.001 18.184 16.44 C18.0513 15.884 18.3877 15.3239 18.941 15.18 Z M18.877 10.791 C19.191 11.111 19.367 11.544 19.367 11.997 C19.367 12.449 19.191 12.883 18.877 13.203 C18.562 13.523 18.137 13.703 17.692 13.703 C17.248 13.703 16.822 13.523 16.508 13.203 C15.8535 12.5322 15.8535 11.4618 16.508 10.791 C16.8193 10.4716 17.2465 10.2914 17.6925 10.2914 C18.1385 10.2914 18.5657 10.4716 18.877 10.791 Z M7.634 10.954 C7.998 11.438 8.081 12.082 7.852 12.645 C7.6874 13.0601 7.3629 13.3916 6.9515 13.5651 C6.5401 13.7387 6.0762 13.7397 5.664 13.568 C4.809 13.208 4.404 12.21 4.757 11.34 C4.9819 10.7803 5.4895 10.3842 6.087 10.302 C6.68 10.222 7.27 10.471 7.634 10.954 Z M19.179 6.733 C19.547 6.733 19.887 6.933 20.071 7.257 C20.255 7.581 20.255 7.981 20.071 8.305 C19.8899 8.6278 19.5491 8.828 19.179 8.829 C18.611 8.829 18.149 8.359 18.149 7.781 C18.149 7.202 18.611 6.733 19.179 6.733 Z M4.821 6.733 C5.189 6.733 5.528 6.933 5.712 7.257 C5.896 7.581 5.896 7.981 5.712 8.305 C5.5311 8.6274 5.1907 8.8276 4.821 8.829 C4.252 8.829 3.791 8.359 3.791 7.781 C3.791 7.202 4.252 6.733 4.821 6.733 Z M14.852 5.258 C15.777 5.258 16.527 6.022 16.527 6.964 C16.527 7.906 15.777 8.669 14.852 8.669 C13.927 8.669 13.178 7.906 13.178 6.964 C13.178 6.022 13.928 5.258 14.852 5.258 Z M12.226 4.574 C12.588 4.492 12.879 4.218 12.987 3.856 C13.0956 3.4954 13.005 3.1042 12.749 2.828 C12.4958 2.5551 12.1138 2.4423 11.753 2.534 C11.206 2.674 10.872 3.234 11.001 3.791 C11.131 4.349 11.676 4.698 12.226 4.574 Z M12.226 21.45 C12.585 21.363 12.87 21.09 12.976 20.73 C13.0814 20.3723 12.9914 19.9855 12.739 19.711 C12.4894 19.4397 12.1126 19.3246 11.754 19.41 C11.3892 19.494 11.098 19.768 10.992 20.127 C10.884 20.488 10.975 20.881 11.231 21.155 C11.476 21.418 11.837 21.532 12.184 21.46 L12.227 21.45 Z M17.19 3.5 C17.3584 3.4992 17.5195 3.4311 17.6375 3.3109 C17.7554 3.1907 17.8204 3.0284 17.818 2.86 C17.818 2.505 17.539 2.22 17.19 2.22 C17.0216 2.2208 16.8605 2.2889 16.7425 2.4091 C16.6246 2.5293 16.5596 2.6916 16.562 2.86 C16.562 3.215 16.842 3.5 17.19 3.5 Z M6.81 3.5 C6.9784 3.4992 7.1395 3.4311 7.2575 3.3109 C7.3754 3.1907 7.4404 3.0284 7.438 2.86 C7.438 2.505 7.158 2.22 6.81 2.22 C6.6416 2.2208 6.4805 2.2889 6.3625 2.4091 C6.2446 2.5293 6.1796 2.6916 6.182 2.86 C6.182 3.215 6.461 3.5 6.81 3.5 Z M1.628 11.352 C1.4596 11.3528 1.2985 11.4209 1.1805 11.5411 C1.0626 11.6613 0.9976 11.8236 1 11.992 C1 12.346 1.28 12.631 1.628 12.631 C1.9656 12.6296 2.2421 12.3624 2.255 12.025 L2.256 11.991 C2.2615 11.8217 2.1975 11.6576 2.0789 11.5367 C1.9602 11.4158 1.7973 11.3487 1.628 11.351 Z M6.81 20.482 C6.6416 20.4828 6.4805 20.5509 6.3625 20.6711 C6.2446 20.7913 6.1796 20.9536 6.182 21.122 C6.182 21.477 6.461 21.762 6.81 21.762 C6.9784 21.7612 7.1395 21.6931 7.2575 21.5729 C7.3754 21.4527 7.4404 21.2904 7.438 21.122 C7.438 20.767 7.158 20.482 6.81 20.482 Z M17.19 20.5 C17.0216 20.5008 16.8605 20.5689 16.7425 20.6891 C16.6246 20.8093 16.5596 20.9716 16.562 21.14 C16.562 21.495 16.842 21.78 17.19 21.78 C17.3584 21.7792 17.5195 21.7111 17.6375 21.5909 C17.7554 21.4707 17.8204 21.3084 17.818 21.14 C17.818 20.785 17.539 20.5 17.19 20.5 Z M22.372 11.352 C22.2036 11.3528 22.0425 11.4209 21.9245 11.5411 C21.8066 11.6613 21.7416 11.8236 21.744 11.992 C21.744 12.346 22.023 12.631 22.372 12.631 C22.5404 12.6302 22.7015 12.5621 22.8195 12.4419 C22.9374 12.3217 23.0024 12.1594 23 11.991 C23 11.636 22.72 11.351 22.372 11.351 Z M21.988 6.36 C22.0539 6.3611 22.1174 6.3351 22.1636 6.288 C22.2097 6.2409 22.2345 6.1769 22.232 6.111 C22.2345 6.0451 22.2097 5.9811 22.1636 5.934 C22.1174 5.8869 22.0539 5.8609 21.988 5.862 C21.9221 5.8609 21.8586 5.8869 21.8124 5.934 C21.7663 5.9811 21.7415 6.0451 21.744 6.111 C21.744 6.253 21.866 6.36 21.988 6.36 Z M11.991 0.497 C12.0569 0.4984 12.1205 0.4726 12.1669 0.4257 C12.2132 0.3788 12.2382 0.3149 12.236 0.249 C12.2385 0.1827 12.2135 0.1184 12.1669 0.0712 C12.1203 0.0241 12.0563 -0.0017 11.99 0 C11.9241 -0.0011 11.8606 0.0249 11.8144 0.072 C11.7683 0.1191 11.7435 0.1831 11.746 0.249 C11.746 0.382 11.854 0.485 11.969 0.496 L11.99 0.497 Z M2.011 6.36 C2.0771 6.3614 2.1409 6.3355 2.1872 6.2884 C2.2336 6.2413 2.2585 6.1771 2.256 6.111 C2.2585 6.0451 2.2337 5.9811 2.1876 5.934 C2.1414 5.8869 2.0779 5.8609 2.012 5.862 C1.9461 5.8609 1.8826 5.8869 1.8364 5.934 C1.7903 5.9811 1.7655 6.0451 1.768 6.111 C1.7655 6.1769 1.7903 6.2409 1.8364 6.288 C1.8826 6.3351 1.9461 6.3611 2.012 6.36 Z M2.011 17.623 C1.9454 17.6221 1.8823 17.6482 1.8364 17.695 C1.7905 17.7419 1.7658 17.8054 1.768 17.871 C1.7655 17.9369 1.7903 18.0009 1.8364 18.048 C1.8826 18.0951 1.9461 18.1211 2.012 18.12 C2.0779 18.1211 2.1414 18.0951 2.1876 18.048 C2.2337 18.0009 2.2585 17.9369 2.256 17.871 C2.2539 17.7364 2.1465 17.6273 2.012 17.623 Z M22.006 17.605 C21.9401 17.6036 21.8765 17.6294 21.8301 17.6763 C21.7838 17.7232 21.7588 17.7871 21.761 17.853 C21.7582 17.9192 21.783 17.9837 21.8294 18.031 C21.8758 18.0784 21.9397 18.1044 22.006 18.103 C22.0721 18.1042 22.1358 18.078 22.182 18.0307 C22.2281 17.9833 22.2528 17.9191 22.25 17.853 C22.2479 17.7184 22.1405 17.6093 22.006 17.605 Z"
    static let minimaxMark = "M16.278 2 C17.434 2 18.371 2.927 18.371 4.07 L18.371 16.571 C18.3877 16.9691 18.7166 17.2825 19.115 17.28 C19.513 17.282 19.8413 16.9687 19.858 16.571 L19.858 9.099 C19.8609 8.5527 20.0807 8.0298 20.4691 7.6456 C20.8575 7.2613 21.3827 7.0471 21.929 7.05 C22.4755 7.0471 23.0008 7.2614 23.3892 7.6459 C23.7776 8.0304 23.9974 8.5535 24 9.1 L24 15.661 C23.9978 16.019 23.706 16.3077 23.348 16.306 C23.1759 16.3071 23.0104 16.2397 22.8879 16.1187 C22.7655 15.9978 22.6961 15.8331 22.695 15.661 L22.695 9.1 C22.6939 8.8979 22.6126 8.7045 22.469 8.5624 C22.3253 8.4202 22.1311 8.3409 21.929 8.342 C21.7269 8.3409 21.5327 8.4202 21.389 8.5624 C21.2454 8.7045 21.1641 8.8979 21.163 9.1 L21.163 16.572 C21.1601 17.1122 20.9427 17.6292 20.5586 18.0092 C20.1745 18.3891 19.6552 18.6009 19.115 18.598 C18.5748 18.6009 18.0555 18.3891 17.6714 18.0092 C17.2873 17.6292 17.0699 17.1122 17.067 16.572 L17.067 4.072 C17.0498 3.6498 16.7015 3.317 16.279 3.319 C15.8565 3.3165 15.5078 3.6488 15.49 4.071 L15.489 19.975 C15.4824 21.0996 14.5656 22.0061 13.441 22 C12.9008 22.0029 12.3815 21.7911 11.9974 21.4112 C11.6133 21.0312 11.3959 20.5142 11.393 19.974 L11.393 18.04 C11.393 17.684 11.685 17.395 12.045 17.395 C12.405 17.395 12.697 17.684 12.697 18.04 L12.697 19.974 C12.697 20.237 12.839 20.48 13.069 20.612 C13.299 20.743 13.583 20.743 13.813 20.612 C14.0428 20.4817 14.1848 20.2381 14.185 19.974 L14.185 4.07 C14.185 2.927 15.122 2 16.278 2 Z M10.604 2 C11.76 2 12.697 2.927 12.697 4.07 L12.697 15.593 C12.6962 15.765 12.627 15.9297 12.5047 16.0507 C12.3824 16.1717 12.217 16.2391 12.045 16.238 C11.873 16.2391 11.7076 16.1717 11.5853 16.0507 C11.463 15.9297 11.3938 15.765 11.393 15.593 L11.393 4.07 C11.3902 3.6368 11.0372 3.2878 10.604 3.29 C10.1708 3.2878 9.8178 3.6368 9.815 4.07 L9.815 18.083 C9.8084 19.2199 8.8819 20.1365 7.745 20.131 C6.6077 20.1371 5.6806 19.2203 5.674 18.083 L5.674 9.1 C5.6729 8.8979 5.5916 8.7045 5.448 8.5624 C5.3043 8.4202 5.1101 8.3409 4.908 8.342 C4.7059 8.3409 4.5117 8.4202 4.368 8.5624 C4.2244 8.7045 4.1431 8.8979 4.142 9.1 L4.142 12.9 C4.1391 13.4463 3.9193 13.9692 3.5309 14.3534 C3.1425 14.7377 2.6173 14.9519 2.071 14.949 C1.5247 14.9519 0.9995 14.7377 0.6111 14.3534 C0.2227 13.9692 0.0029 13.4463 0 12.9 L0 11.522 C0 11.165 0.292 10.876 0.652 10.876 C1.012 10.876 1.305 11.166 1.305 11.522 L1.305 12.9 C1.305 13.318 1.648 13.657 2.071 13.657 C2.494 13.657 2.837 13.318 2.837 12.9 L2.837 9.099 C2.8436 7.9621 3.7701 7.0455 4.907 7.051 C6.0443 7.0449 6.9714 7.9617 6.978 9.099 L6.978 18.083 C6.978 18.502 7.321 18.841 7.745 18.841 C8.168 18.841 8.511 18.502 8.511 18.083 L8.511 4.07 C8.511 2.927 9.448 2 10.604 2 Z"
    static let qwenMark = "M12.604 1.34 C12.997 2.03 13.388 2.722 13.778 3.415 C13.8101 3.4714 13.8701 3.5062 13.935 3.506 L19.487 3.506 C19.661 3.506 19.809 3.616 19.933 3.833 L21.387 6.403 C21.577 6.74 21.627 6.881 21.411 7.24 C21.151 7.67 20.898 8.104 20.651 8.54 L20.284 9.198 C20.178 9.394 20.061 9.478 20.244 9.71 L22.896 14.347 C23.068 14.648 23.007 14.841 22.853 15.117 C22.416 15.902 21.971 16.681 21.518 17.457 C21.359 17.729 21.166 17.832 20.838 17.827 C20.061 17.811 19.286 17.817 18.511 17.843 C18.4772 17.8447 18.4467 17.8636 18.43 17.893 C17.5358 19.4773 16.6342 21.0573 15.725 22.633 C15.556 22.926 15.345 22.996 15 22.997 C14.003 23 12.998 23.001 11.983 22.999 C11.7907 22.9985 11.6133 22.8951 11.518 22.728 L10.183 20.405 C10.1671 20.374 10.1348 20.3549 10.1 20.356 L4.982 20.356 C4.697 20.386 4.429 20.355 4.177 20.264 L2.574 17.494 C2.4775 17.3271 2.4768 17.1216 2.572 16.954 L3.779 14.834 C3.814 14.773 3.814 14.698 3.779 14.637 C3.1503 13.5485 2.5253 12.4578 1.904 11.365 L1.114 9.97 C0.954 9.66 0.941 9.474 1.209 9.005 C1.674 8.192 2.136 7.38 2.596 6.569 C2.728 6.335 2.9 6.235 3.18 6.234 C4.043 6.2304 4.906 6.23 5.769 6.233 C5.8134 6.2327 5.8542 6.2086 5.876 6.17 L8.682 1.275 C8.7686 1.1234 8.9295 1.0296 9.104 1.029 C9.628 1.028 10.157 1.029 10.687 1.023 L11.704 1 C12.045 0.997 12.428 1.032 12.604 1.34 Z M9.172 1.743 C9.1506 1.743 9.1307 1.7544 9.12 1.773 L6.254 6.788 C6.226 6.8361 6.1746 6.8658 6.119 6.866 L3.253 6.866 C3.197 6.866 3.183 6.891 3.212 6.94 L9.022 17.096 C9.047 17.138 9.035 17.158 8.988 17.159 L6.193 17.174 C6.1096 17.1712 6.032 17.2163 5.993 17.29 L4.673 19.6 C4.629 19.678 4.652 19.718 4.741 19.718 L10.457 19.726 C10.503 19.726 10.537 19.746 10.561 19.787 L11.964 22.241 C12.01 22.322 12.056 22.323 12.103 22.241 L17.109 13.481 L17.892 12.099 C17.9017 12.0816 17.9201 12.0709 17.94 12.0709 C17.9599 12.0709 17.9783 12.0816 17.988 12.099 L19.412 14.629 C19.4338 14.6676 19.4747 14.6913 19.519 14.691 L22.282 14.671 C22.2964 14.6711 22.3098 14.6635 22.317 14.651 C22.3239 14.6386 22.3239 14.6234 22.317 14.611 L19.417 9.525 C19.3957 9.4903 19.3957 9.4467 19.417 9.412 L19.71 8.905 L20.83 6.928 C20.854 6.887 20.842 6.866 20.795 6.866 L9.2 6.866 C9.141 6.866 9.127 6.84 9.157 6.789 L10.591 4.284 C10.6129 4.2492 10.6129 4.2048 10.591 4.17 L9.225 1.774 C9.2144 1.7547 9.194 1.7428 9.172 1.743 Z M15.462 9.763 C15.508 9.763 15.52 9.783 15.496 9.823 L14.664 11.288 L12.051 15.873 C12.041 15.8912 12.0218 15.9023 12.001 15.902 C11.9804 15.9019 11.9613 15.8909 11.951 15.873 L8.498 9.841 C8.478 9.807 8.488 9.789 8.526 9.787 L8.742 9.775 L15.464 9.763 Z"
    /// LobeHub's Cursor icon (src/Cursor/components/Mono.tsx, MIT) — the cube web draws under the
    /// `cursor` and `cursor-api` keys (providerGlyphs.ts). Its facet is the second subpath, wound against
    /// the first, so the non-zero fill leaves it cut out as the source's even-odd rule does.
    static let cursorMark = "M22.106 5.68 L12.5 0.135 C12.1912 -0.0433 11.8108 -0.0433 11.502 0.135 L1.893 5.68 C1.6339 5.83 1.4743 6.1066 1.474 6.406 L1.474 17.592 C1.474 17.892 1.634 18.169 1.894 18.319 L11.501 23.866 C11.8098 24.0441 12.1902 24.0441 12.499 23.866 L22.107 18.319 C22.3668 18.169 22.5268 17.8919 22.527 17.592 L22.527 6.407 C22.5265 6.1074 22.3664 5.8308 22.107 5.681 Z M21.503 6.856 L12.228 22.92 C12.165 23.028 12 22.984 12 22.859 L12 12.34 C11.9997 12.1296 11.8873 11.9352 11.705 11.83 L2.595 6.57 C2.488 6.508 2.532 6.342 2.657 6.342 L21.207 6.342 C21.471 6.342 21.635 6.628 21.503 6.856 Z"
    /// LobeHub's xAI / Grok icon (MIT), normalized from providerGlyphs.ts (`xai`/`grok`).
    static let grokMark = "M14.234 10.162 L22.977 0 L20.905 0 L13.314 8.824 L7.251 0 L0.258 0 L9.426 13.343 L0.258 24 L2.33 24 L10.346 14.682 L16.749 24 L23.742 24 Z M11.397 13.461 L10.468 12.132 L3.076 1.56 L6.258 1.56 L12.223 10.092 L13.152 11.421 L20.906 22.511 L17.724 22.511 Z"
    /// Pi's official mark (pi.dev/favicon.svg, the press kit's "Badge", MIT), the same three paths as
    /// providerGlyphs.ts `pi`: its 560-unit viewBox scaled by 0.0375 and inset 1.5, H/V written as L.
    static let piMark = "M17.25 12 L12 12 L12 6.75 L1.5 6.75 L1.5 1.5 L17.25 1.5 L17.25 12 Z M22.5 22.5 L17.25 22.5 L17.25 12 L22.5 12 L22.5 22.5 Z M6.75 22.5 L1.5 22.5 L1.5 6.75 L6.75 6.75 L6.75 12 L12 12 L12 17.25 L6.75 17.25 L6.75 22.5 Z"
}

#if os(macOS)
/// Native `NSImage` provider marks for macOS `Menu` and `Picker(.menu)` items.
///
/// AppKit's `NSMenu` only renders `Image` (never arbitrary SwiftUI views like `ProviderMark`),
/// so menu rows draw their brand tiles and engine glyphs as `NSImage`s backed by the same
/// `VectorMark` paths and `AgentBrand` colours (no asset catalog — see `VectorMark`).
/// Each drawing handler re-runs at the display's backing scale so marks stay sharp on Retina.
@MainActor
enum ProviderMenuIcon {
    private struct TileKey: Hashable {
        let brand: AgentBrand
        let monogram: String
        let size: Int
    }

    private struct GlyphKey: Hashable {
        let brand: AgentBrand
        let monogram: String
        let size: Int
    }

    private static var tileCache: [TileKey: NSImage] = [:]
    private static var glyphCache: [GlyphKey: NSImage] = [:]

    /// The 16pt rounded-square vendor tile — the menu counterpart of `ProviderMark` / web's `BrandMark`.
    /// Marked non-template so AppKit preserves the vendor's gradient and white mark inside menus.
    static func tile(provider: String?, brandKey: String? = nil, label: String? = nil, size: CGFloat = 16) -> NSImage {
        let brand = AgentBrand.from(brandKey ?? provider)
        let monogram = brand == .generic ? AgentBrand.monogram(provider: provider, label: label) : ""
        let key = TileKey(brand: brand, monogram: monogram, size: Int(size.rounded()))
        if let cached = tileCache[key] { return cached }

        let image = NSImage(size: NSSize(width: size, height: size), flipped: true) { rect in
            guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
            let radius = size * 0.26
            let tilePath = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)

            ctx.saveGState()
            tilePath.addClip()
            let rgb = brand.gradientRGB
            let from = NSColor(srgbRed: rgb.from.0, green: rgb.from.1, blue: rgb.from.2, alpha: 1)
            let to = NSColor(srgbRed: rgb.to.0, green: rgb.to.1, blue: rgb.to.2, alpha: 1)
            if let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB),
                                         colors: [from.cgColor, to.cgColor] as CFArray,
                                         locations: [0, 1]) {
                ctx.drawLinearGradient(gradient,
                                       start: CGPoint(x: rect.minX, y: rect.minY),
                                       end: CGPoint(x: rect.maxX, y: rect.maxY),
                                       options: [])
            } else {
                from.setFill()
                rect.fill()
            }
            ctx.restoreGState()

            let borderRect = rect.insetBy(dx: 0.5, dy: 0.5)
            let border = NSBezierPath(roundedRect: borderRect, xRadius: max(0, radius - 0.5), yRadius: max(0, radius - 0.5))
            border.lineWidth = 1
            NSColor.white.withAlphaComponent(0.16).setStroke()
            border.stroke()

            if let pathData = brand.markPath {
                let markSide = size * brand.markScale
                let markRect = CGRect(x: rect.midX - markSide / 2, y: rect.midY - markSide / 2,
                                      width: markSide, height: markSide)
                ctx.saveGState()
                ctx.addPath(VectorMark(pathData: pathData).path(in: markRect).cgPath)
                ctx.setFillColor(NSColor.white.cgColor)
                ctx.fillPath()
                ctx.restoreGState()
            } else {
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: NSFont.monospacedSystemFont(ofSize: size * 0.44, weight: .bold),
                    .foregroundColor: NSColor.white,
                ]
                let text = NSAttributedString(string: monogram, attributes: attrs)
                let textSize = text.size()
                let origin = NSPoint(x: rect.midX - textSize.width / 2, y: rect.midY - textSize.height / 2)
                text.draw(at: origin)
            }
            return true
        }
        image.isTemplate = false
        tileCache[key] = image
        return image
    }

    static func tileImage(provider: String?, brandKey: String? = nil, label: String? = nil, size: CGFloat = 16) -> Image {
        Image(nsImage: tile(provider: provider, brandKey: brandKey, label: label, size: size))
    }

    /// Unboxed engine brand glyph for the model menu's engine title row (web `.composer-engine-title-glyph`).
    /// Vibrant vendor marks keep their brand colour; near-black marks (Codex, Kimi, Cursor, Grok, Pi) and
    /// neutral monograms stay template images so AppKit adapts them to light and dark menus.
    static func engineTitleGlyph(engine: String, label: String, size: CGFloat = 16) -> NSImage {
        let brand = AgentBrand.from(engine)
        let monogram = brand == .generic ? AgentBrand.monogram(provider: engine, label: label) : ""
        let key = GlyphKey(brand: brand, monogram: monogram, size: Int(size.rounded()))
        if let cached = glyphCache[key] { return cached }

        let useTemplate: Bool = switch brand {
        case .codex, .kimi, .cursor, .grok, .pi, .generic: true
        case .claude, .gemini, .deepseek, .glm, .minimax, .qwen: false
        }

        let image = NSImage(size: NSSize(width: size, height: size), flipped: true) { rect in
            guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
            let rgb = brand.gradientRGB
            let color = useTemplate
                ? NSColor.black
                : NSColor(srgbRed: rgb.from.0, green: rgb.from.1, blue: rgb.from.2, alpha: 1)
            if let pathData = brand.markPath {
                let glyphSide = size * 0.875 // 14pt inside a 16pt menu icon box
                let glyphRect = CGRect(x: rect.midX - glyphSide / 2, y: rect.midY - glyphSide / 2,
                                       width: glyphSide, height: glyphSide)
                ctx.saveGState()
                ctx.addPath(VectorMark(pathData: pathData).path(in: glyphRect).cgPath)
                ctx.setFillColor(color.cgColor)
                ctx.fillPath()
                ctx.restoreGState()
            } else {
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: NSFont.monospacedSystemFont(ofSize: size * 0.72, weight: .bold),
                    .foregroundColor: color,
                ]
                let text = NSAttributedString(string: monogram, attributes: attrs)
                let textSize = text.size()
                let origin = NSPoint(x: rect.midX - textSize.width / 2, y: rect.midY - textSize.height / 2)
                text.draw(at: origin)
            }
            return true
        }
        image.isTemplate = useTemplate
        glyphCache[key] = image
        return image
    }

    static func engineTitleImage(engine: String, label: String, size: CGFloat = 16) -> Image {
        Image(nsImage: engineTitleGlyph(engine: engine, label: label, size: size))
    }
}

/// Session-list glyphs normalized from `@ant-design/icons-svg` (`viewBox="64 64 896 896"` → 24×24
/// `VectorMark` space) so macOS folder and idle session rows draw the exact icons Web renders.
enum WebSessionListIcon {
    /// `@ant-design/icons-svg` `FolderOutlined`, used by Web's `.session-folder-icon`.
    static let folderOutlined = """
        M21.857 6.279 L12.241 6.279 L9.099 3.273 C9.059 3.236 9.007 3.215 8.952 3.214 L2.143 3.214
        C1.669 3.214 1.286 3.597 1.286 4.071 L1.286 19.929 C1.286 20.403 1.669 20.786 2.143 20.786
        L21.857 20.786 C22.331 20.786 22.714 20.403 22.714 19.929 L22.714 7.136 C22.714 6.662
        22.331 6.279 21.857 6.279 Z M20.786 18.857 L3.214 18.857 L3.214 5.143 L8.263 5.143 L11.467
        8.207 L20.786 8.207 L20.786 18.857 Z
        """

    /// `@ant-design/icons-svg` `MessageOutlined`, used by Web's `SessionStateGlyph` / `StatusIcon` for idle sessions.
    static let messageOutlined = """
        M10.714 12.000 C10.714 12.710 11.290 13.286 12.000 13.286 C12.710 13.286 13.286 12.710
        13.286 12.000 C13.286 11.290 12.710 10.714 12.000 10.714 C11.290 10.714 10.714 11.290
        10.714 12.000 Z M16.071 12.000 C16.071 12.710 16.647 13.286 17.357 13.286 C18.067 13.286
        18.643 12.710 18.643 12.000 C18.643 11.290 18.067 10.714 17.357 10.714 C16.647 10.714
        16.071 11.290 16.071 12.000 Z M5.357 12.000 C5.357 12.710 5.933 13.286 6.643 13.286 C7.353
        13.286 7.929 12.710 7.929 12.000 C7.929 11.290 7.353 10.714 6.643 10.714 C5.933 10.714
        5.357 11.290 5.357 12.000 Z M23.068 7.350 C22.463 5.912 21.595 4.621 20.488 3.512 C19.390
        2.409 18.086 1.533 16.650 0.932 C15.177 0.313 13.613 0.000 12.000 0.000 L11.946 0.000
        C10.323 0.008 8.751 0.329 7.272 0.962 C5.849 1.568 4.557 2.446 3.469 3.546 C2.373 4.653
        1.513 5.938 0.919 7.371 C0.303 8.855 -0.008 10.433 0.000 12.056 C0.009 13.916 0.449 15.749
        1.286 17.411 L1.286 21.482 C1.286 22.163 1.837 22.714 2.518 22.714 L6.592 22.714 C8.253
        23.551 10.086 23.991 11.946 24.000 L12.003 24.000 C13.607 24.000 15.163 23.689 16.629
        23.081 C18.057 22.488 19.356 21.622 20.454 20.531 C21.560 19.436 22.430 18.155 23.038
        16.728 C23.671 15.249 23.992 13.677 24.000 12.054 C24.008 10.422 23.692 8.839 23.068 7.350
        Z M19.021 19.082 C17.143 20.941 14.652 21.964 12.000 21.964 L11.954 21.964 C10.339 21.956
        8.735 21.554 7.318 20.799 L7.093 20.679 L3.321 20.679 L3.321 16.907 L3.201 16.682 C2.446
        15.265 2.044 13.661 2.036 12.046 C2.025 9.375 3.046 6.868 4.918 4.979 C6.787 3.091 9.287
        2.046 11.957 2.036 L12.003 2.036 C13.342 2.036 14.641 2.296 15.865 2.810 C17.060 3.311
        18.131 4.031 19.053 4.953 C19.971 5.871 20.695 6.946 21.196 8.140 C21.715 9.378 21.975
        10.690 21.970 12.046 C21.954 14.713 20.906 17.213 19.021 19.082 Z
        """
}
#endif
