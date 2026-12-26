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

    /// One clause holding a change: its marker (`(2)`, or `2` for a line numbered `2.`), or nil for the opening
    /// or a line of a policy without markers.
    public struct Clause: Equatable, Sendable {
        public let label: String?
        public let runs: [Run]
        public init(label: String?, runs: [Run]) { self.label = label; self.runs = runs }
    }

    public static let lcsCellLimit = 1_000_000
    public static let contextTokens = 12
    public static let headingWords = 6
    private static let bullets: Set<String> = ["-", "*", "\u{2022}"]
    private static let gap: [UInt16] = Array("\u{2026} ".utf16)

    private struct Token { let text: [UInt16]; let key: [UInt16]; let lineStart: Bool }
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
            out.append(Token(text: Array(text[0..<i]), key: [], lineStart: false))
        }
        var blanksFrom = -1 // where the blanks before this word begin; -1 before the first word
        while i < n {
            let start = i
            let lineStart = blanksFrom < 0 || text[blanksFrom..<start].contains { $0 == 0x0A || $0 == 0x0D }
            while i < n && !isBlank(text[i]) { i += 1 }
            let wordEnd = i
            while i < n && isBlank(text[i]) { i += 1 }
            var core = wordEnd
            while core - start > 1 && peel.contains(text[core - 1]) && !isMarker(text[start..<core]) { core -= 1 }
            var pieces: [Range<Int>] = [start..<core]
            for k in core..<wordEnd { pieces.append(k..<(k + 1)) }
            for (index, piece) in pieces.enumerated() {
                let shown = index == pieces.count - 1 ? piece.lowerBound..<i : piece
                out.append(Token(text: Array(text[shown]), key: Array(text[piece]), lineStart: lineStart && index == 0))
            }
            blanksFrom = wordEnd
        }
        return out
    }

    /// A kept token as shown: the proposed word with its blanks, or the previous blanks if it has none.
    private static func kept(_ previous: Token, _ proposed: Token) -> Token {
        Token(text: proposed.text.count > proposed.key.count ? proposed.text : previous.text,
              key: proposed.key, lineStart: previous.lineStart || proposed.lineStart)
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

    /// Where an unmarked policy's changes are: each changed line's heading, or its number.
    private enum Place { case heading(String), line(Int) }

    /// An unmarked line's heading: the words before a `:` near its start, or nil.
    private static func heading(_ words: [String]) -> String? {
        let rest = words.first.map(bullets.contains) == true ? Array(words.dropFirst()) : words
        guard let colon = rest.prefix(headingWords + 1).firstIndex(of: ":"), colon >= 1 else { return nil }
        return rest[0..<colon].joined(separator: " ")
    }

    /// `a`, `a and b`, `a, b and c`.
    private static func listed(_ parts: [String], l10n: OrbitL10n) -> String {
        parts.count == 1 ? parts[0] : l10n.t(OrbitL10n.Projects.landingDiffAnd, [
            "first": .text(parts.dropLast().joined(separator: l10n.t(OrbitL10n.Projects.landingDiffComma))),
            "last": .text(parts[parts.count - 1]),
        ])
    }

    private static func unique<T: Hashable>(_ items: [T]) -> [T] {
        var seen = Set<T>()
        return items.filter { seen.insert($0).inserted }
    }

    private static func summary(_ hunks: [[Op]], labels: [String?], hasMarkers: Bool, places: [Place], l10n: OrbitL10n) -> String {
        typealias PK = OrbitL10n.Projects
        let comma = l10n.t(PK.landingDiffComma)
        let what: String
        if hunks.count == 1 {
            let ops = hunks[0]
            what = l10n.t(ops.contains(.inserted) && ops.contains(.removed) ? PK.landingDiffReplacement
                : ops.contains(.inserted) ? PK.landingDiffInsertion : PK.landingDiffRemoval)
        } else {
            what = l10n.t(PK.landingDiffChanges, ["count": .number(hunks.count)])
        }
        guard hasMarkers else {
            if places.isEmpty { return what }
            let headings = unique(places.compactMap { place -> String? in
                if case .heading(let h) = place { return l10n.t(PK.landingDiffHeading, ["heading": .text(h)]) } else { return nil }
            })
            let lines = unique(places.compactMap { if case .line(let n) = $0 { return n } else { return nil } })
            let parts = lines.isEmpty ? headings
                : headings + [l10n.t(lines.count == 1 ? PK.landingDiffLine : PK.landingDiffLines,
                                     ["list": .text(lines.map(String.init).joined(separator: comma))])]
            return l10n.t(PK.landingDiffIn, ["what": .text(what), "where": .text(listed(parts, l10n: l10n))])
        }
        var parts: [String] = []
        if labels.contains(where: { $0 == nil }) { parts.append(l10n.t(PK.landingDiffOpening)) }
        let numbered = labels.compactMap { $0 }
        if !numbered.isEmpty {
            parts.append(l10n.t(numbered.count == 1 ? PK.landingDiffClause : PK.landingDiffClauses,
                                ["list": .text(numbered.joined(separator: comma))]))
        }
        return l10n.t(PK.landingDiffIn, ["what": .text(what), "where": .text(listed(parts, l10n: l10n))])
    }

    /// A clause's steps with each long stretch of kept tokens cut down to the context beside its changes.
    private static func shorten(_ steps: [Step], lead: Int) -> [Step] {
        var out = Array(steps[0..<lead])
        func addGap() {
            let before = out.last?.token.text ?? []
            let text = before.isEmpty || isBlank(before[before.count - 1]) ? gap : [0x20] + gap
            out.append(Step(op: .kept, token: Token(text: text, key: gap, lineStart: false)))
        }
        var k = lead
        while k < steps.count {
            if steps[k].op != .kept { out.append(steps[k]); k += 1; continue }
            var end = k
            while end < steps.count && steps[end].op == .kept { end += 1 }
            let stretch = Array(steps[k..<end])
            let head = k == lead ? 0 : contextTokens
            let tail = end == steps.count ? 0 : contextTokens
            if stretch.count - head - tail >= contextTokens {
                out += stretch[0..<head]
                addGap()
                out += stretch[(stretch.count - tail)...]
            } else {
                out += stretch
            }
            k = end
        }
        return out
    }

    public static func of(previous: String, proposed: String, l10n: OrbitL10n = OrbitL10n(.en)) -> LandingPolicyDiff {
        if previous.utf16.allSatisfy(isBlank) { return .first }
        let steps = script(tokenize(previous), tokenize(proposed))

        // Clauses, cut at markers from either side; with none, at every line.
        func markerAt(_ k: Int) -> Int {
            let token = steps[k].token
            if isMarker(token.key[...]) { return 1 }
            let next = k + 1 < steps.count ? steps[k + 1].token.key : []
            let digits = !token.key.isEmpty && token.key.allSatisfy { $0 >= 0x30 && $0 <= 0x39 }
            return token.lineStart && digits && (next == [0x2E] || next == [0x29]) ? 2 : 0
        }
        let hasMarkers = steps.indices.contains { markerAt($0) > 0 }
        var clauses: [(label: String?, lead: Int, steps: [Step])] = [(nil, 0, [])]
        for (k, step) in steps.enumerated() {
            let lead = hasMarkers ? markerAt(k) : 0
            if lead > 0 {
                clauses.append((String(decoding: step.token.key, as: UTF16.self), lead, []))
            } else if !hasMarkers && step.token.lineStart && !clauses[clauses.count - 1].steps.isEmpty {
                clauses.append((nil, 0, []))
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

        let changedIndices = clauses.indices.filter { clauses[$0].steps.contains { $0.op != .kept } }
        let changed = changedIndices.map { clauses[$0] }
        var places: [Place] = []
        if !hasMarkers {
            var line = 0
            var lineOf: [Int] = []
            for clause in clauses {
                if clause.steps.contains(where: { !$0.token.key.isEmpty }) { line += 1 }
                lineOf.append(line)
            }
            if line > 1 {
                places = changedIndices.map { index in
                    let words = clauses[index].steps.filter { $0.op != .removed && !$0.token.key.isEmpty }
                        .map { String(decoding: $0.token.key, as: UTF16.self) }
                    return heading(words).map(Place.heading) ?? .line(lineOf[index])
                }
            }
        }
        let shown: [Clause] = changed.map { clause in
            var runs: [(op: Op, text: [UInt16])] = []
            for step in shorten(clause.steps, lead: clause.lead) {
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
        return .changed(summary: summary(hunks, labels: changed.map(\.label), hasMarkers: hasMarkers, places: places, l10n: l10n),
                        clauses: shown)
    }
}
