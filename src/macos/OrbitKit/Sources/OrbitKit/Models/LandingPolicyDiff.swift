import Foundation

/// What a `LANDING_POLICY_CHANGE` proposal changes, word by word (docs/mocks/landing-policy-diff).
///
/// The same rule as the web's `src/web/src/lib/landingPolicyDiff.ts` (whose header states it) and
/// Android's `LandingPolicyDiff`; `src/shared/src/landing-policy-diff.fixture.json` is the set of cases
/// all three are proved against. Text is walked in UTF-16 units and cut only at ASCII characters, so
/// every client splits the same text at the same places.
public enum LandingPolicyDiff: Equatable, Sendable {
    /// No policy was sealed before: nothing to compare.
    case first
    /// The words are the same (blanks may differ).
    case unchanged
    case changed(summary: String, clauses: [Clause])

    public enum Op: String, Sendable { case kept = "=", inserted = "+", removed = "-" }

    public struct Run: Equatable, Sendable {
        public let op: Op
        public var text: String
        public init(op: Op, text: String) { self.op = op; self.text = text }
    }

    /// One clause holding a change: its marker (`(2)`), or nil for the text before the first marker.
    public struct Clause: Equatable, Sendable {
        public let label: String?
        public let runs: [Run]
        public init(label: String?, runs: [Run]) { self.label = label; self.runs = runs }
    }

    public static let lcsCellLimit = 1_000_000

    private struct Token { let text: [UInt16]; let key: [UInt16] }
    private struct Step { let op: Op; let token: Token }

    private static func isBlank(_ unit: UInt16) -> Bool { unit == 0x20 || unit == 0x09 || unit == 0x0A || unit == 0x0D }
    private static let peel: Set<UInt16> = Set(",;:.!?)".utf16)

    /// `(` digits `)`.
    private static func isMarker(_ word: ArraySlice<UInt16>) -> Bool {
        guard word.count >= 3, word.first == 0x28, word.last == 0x29 else { return false }
        return word.dropFirst().dropLast().allSatisfy { $0 >= 0x30 && $0 <= 0x39 }
    }

    private static func tokenize(_ string: String) -> [Token] {
        let text = Array(string.utf16)
        var out: [Token] = []
        var i = 0
        let n = text.count
        if i < n && isBlank(text[i]) {
            while i < n && isBlank(text[i]) { i += 1 }
            out.append(Token(text: Array(text[0..<i]), key: []))
        }
        while i < n {
            let start = i
            while i < n && !isBlank(text[i]) { i += 1 }
            let wordEnd = i
            while i < n && isBlank(text[i]) { i += 1 }
            var core = wordEnd
            while core - start > 1 && peel.contains(text[core - 1]) && !isMarker(text[start..<core]) { core -= 1 }
            var pieces: [Range<Int>] = [start..<core]
            for k in core..<wordEnd { pieces.append(k..<(k + 1)) }
            for (index, piece) in pieces.enumerated() {
                let shown = index == pieces.count - 1 ? piece.lowerBound..<i : piece
                out.append(Token(text: Array(text[shown]), key: Array(text[piece])))
            }
        }
        return out
    }

    /// A kept token as shown: the proposed word with its blanks, or the previous blanks if it has none.
    private static func kept(_ previous: Token, _ proposed: Token) -> Token {
        proposed.text.count > proposed.key.count ? proposed : Token(text: previous.text, key: proposed.key)
    }

    private static func script(_ a: [Token], _ b: [Token]) -> [Step] {
        var head = 0
        while head < a.count && head < b.count && a[head].key == b[head].key { head += 1 }
        var tail = 0
        while tail < a.count - head && tail < b.count - head
                && a[a.count - 1 - tail].key == b[b.count - 1 - tail].key { tail += 1 }
        var out: [Step] = []
        for k in 0..<head { out.append(Step(op: .kept, token: kept(a[k], b[k]))) }
        let A = Array(a[head..<(a.count - tail)]), B = Array(b[head..<(b.count - tail)])
        let n = A.count, m = B.count
        if n * m > lcsCellLimit {
            for t in A { out.append(Step(op: .removed, token: t)) }
            for t in B { out.append(Step(op: .inserted, token: t)) }
        } else {
            let w = m + 1
            var lcs = [UInt32](repeating: 0, count: (n + 1) * w)
            var i = n - 1
            while i >= 0 {
                var j = m - 1
                while j >= 0 {
                    lcs[i * w + j] = A[i].key == B[j].key
                        ? lcs[(i + 1) * w + j + 1] + 1
                        : max(lcs[(i + 1) * w + j], lcs[i * w + j + 1])
                    j -= 1
                }
                i -= 1
            }
            i = 0
            var j = 0
            while i < n && j < m {
                if A[i].key == B[j].key {
                    out.append(Step(op: .kept, token: kept(A[i], B[j]))); i += 1; j += 1
                } else if lcs[(i + 1) * w + j] >= lcs[i * w + j + 1] {
                    out.append(Step(op: .removed, token: A[i])); i += 1
                } else {
                    out.append(Step(op: .inserted, token: B[j])); j += 1
                }
            }
            while i < n { out.append(Step(op: .removed, token: A[i])); i += 1 }
            while j < m { out.append(Step(op: .inserted, token: B[j])); j += 1 }
        }
        for k in 0..<tail { out.append(Step(op: .kept, token: kept(a[a.count - tail + k], b[b.count - tail + k]))) }
        return out
    }

    private static func summary(_ hunks: [[Op]], labels: [String?], hasMarkers: Bool) -> String {
        let what: String
        if hunks.count == 1 {
            let ops = hunks[0]
            what = ops.contains(.inserted) && ops.contains(.removed) ? "1 replacement"
                : ops.contains(.inserted) ? "1 insertion" : "1 removal"
        } else {
            what = "\(hunks.count) changes"
        }
        guard hasMarkers else { return what }
        var parts: [String] = []
        if labels.contains(where: { $0 == nil }) { parts.append("the opening") }
        let numbered = labels.compactMap { $0 }
        if !numbered.isEmpty {
            parts.append("\(numbered.count == 1 ? "clause" : "clauses") \(numbered.joined(separator: ", "))")
        }
        return "\(what) in \(parts.joined(separator: " and "))"
    }

    public static func of(previous: String, proposed: String) -> LandingPolicyDiff {
        if previous.utf16.allSatisfy(isBlank) { return .first }
        let steps = script(tokenize(previous), tokenize(proposed))

        var clauses: [(label: String?, steps: [Step])] = [(nil, [])]
        var hasMarkers = false
        for step in steps {
            if isMarker(step.token.key[...]) {
                hasMarkers = true
                clauses.append((String(decoding: step.token.key, as: UTF16.self), []))
            }
            clauses[clauses.count - 1].steps.append(step)
        }

        var hunks: [[Op]] = []
        var open = false
        for step in steps {
            if step.op == .kept { open = false; continue }
            if !open { hunks.append([]); open = true }
            hunks[hunks.count - 1].append(step.op)
        }
        if hunks.isEmpty { return .unchanged }

        let changed = clauses.filter { $0.steps.contains { $0.op != .kept } }
        let shown: [Clause] = changed.map { clause in
            var runs: [(op: Op, text: [UInt16])] = []
            for step in clause.steps {
                if let last = runs.last, last.op == step.op { runs[runs.count - 1].text += step.token.text }
                else { runs.append((step.op, step.token.text)) }
            }
            for k in runs.indices where runs[k].op == .removed && k + 1 < runs.count && runs[k + 1].op == .inserted {
                if let last = runs[k].text.last, !isBlank(last) { runs[k].text.append(0x20) }
            }
            while let last = runs[runs.count - 1].text.last, isBlank(last) { runs[runs.count - 1].text.removeLast() }
            if runs[runs.count - 1].text.isEmpty { runs.removeLast() }
            return Clause(label: clause.label,
                          runs: runs.map { Run(op: $0.op, text: String(decoding: $0.text, as: UTF16.self)) })
        }
        return .changed(summary: summary(hunks, labels: changed.map(\.label), hasMarkers: hasMarkers),
                        clauses: shown)
    }
}
