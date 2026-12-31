import Foundation

/// What a landing's shell check printed, as lines to draw. Web parity: `landingStepLines` and `isFailureLine`
/// (`components/LandingStepOutput.tsx`), `commandPreview` (`components/LandingStepTerminal.tsx`), `foldRuns`
/// (`lib/jobOutput.ts`) and `ansiSpans` (`lib/ansi.ts`).
public struct LandingStepOutput: Equatable, Sendable {
    /// The most lines drawn at once; the server keeps up to 256 KiB of a check's output.
    static let maxLines = 1000
    /// How long a running check may print nothing before the foot says when its last line came.
    static let quietFrom: TimeInterval = 60

    public let lines: [String]
    /// Older lines exist that are not among `lines`.
    public let earlier: Bool
    /// The line that takes the most columns as drawn: what the output is as wide as, whichever lines are on screen.
    public let widestLine: String

    public init(lines: [String] = [], earlier: Bool = false) {
        self.lines = lines
        self.earlier = earlier
        widestLine = Self.stripAnsi(lines.joined(separator: "\n")).replacingPattern(Self.worktree, with: "…")
            .components(separatedBy: "\n")
            .map { (line: $0, columns: $0.unicodeScalars.reduce(0) { $0 + ($1.value >= 0x1100 ? 2 : 1) }) }
            .max { $0.columns < $1.columns }?.line ?? ""
    }

    /// The newest run's lines, from the last gap on: the server drops the middle of a long output.
    public init(entries: [LandingLogEntry]) {
        guard let last = entries.last else { self.init(); return }
        let run = entries.filter { $0.claim == last.claim && $0.round == last.round && $0.check.index == last.check.index }
        var from = run.count - 1
        while from > 0, run[from - 1].seq + 1 == run[from].seq { from -= 1 }
        // The escape local-ci's progress lines lost before 2026-12-29 is put back, leaving `[33m` no text.
        let text = run[from...].map(\.text).joined()
            .replacingPattern(#"\x1B?\[([0-9]{1,3}(?:;[0-9]{1,3})*m)(?!\])"#, with: "\u{1B}[$1")
            .replacingPattern(#"\r+\n"#, with: "\n")
        guard !Self.stripAnsi(text).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { self.init(); return }
        var lines = text.components(separatedBy: "\n")
        if lines.last == "" { lines.removeLast() }
        // A progress line redraws itself after a carriage return: what it last said is what a terminal shows.
        lines = lines.map { $0.components(separatedBy: "\r").last ?? "" }
        self.init(lines: Array(lines.suffix(Self.maxLines)), earlier: from > 0 || lines.count > Self.maxLines)
    }

    /// What the copy button copies.
    public var plainText: String { Self.stripAnsi(lines.joined(separator: "\n")) }
    public var failureCount: Int { lines.filter(Self.isFailureLine).count }

    /// The folder a landing's checks run in (`integrateScratchPrefix` in src/runner-go/integrate.go).
    private static let worktree = #"(?:/[^\s/'"=:()]+)*/_integrate-[0-9A-Za-z-]+"#

    static func stripAnsi(_ text: String) -> String {
        text.replacingPattern(#"\x1B\[[0-9;?]*[ -/]*[@-~]"#, with: "")
    }

    /// A line that names a failure: a test runner's FAIL or "not ok", or an error with its message.
    public static func isFailureLine(_ line: String) -> Bool {
        stripAnsi(line).range(
            of: #"^\s*(?:FAIL\b|--- FAIL\b|not ok\b|[✕✗×] |(?:[A-Za-z]*Error|error)\b.{0,12}: )"#,
            options: .regularExpression) != nil
    }

    /// The line a closed command is known by: the first that does work, else its first.
    public static func commandPreview(_ command: String) -> String {
        let setup = #"^(#|set\s|cd\s+\S+$|(export\s+)?\w+=(\S*|"[^"]*"|'[^']*'|\$\([^()]*\))$)"#
        let lines = command.components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        return lines.first { $0.range(of: setup, options: .regularExpression) == nil } ?? lines.first ?? ""
    }

    /// The foot of a running check: live, and when its last line came once it has been silent for a minute.
    public static func liveFoot(lastAt: Date?, now: Date, l10n: OrbitL10n) -> String {
        let quiet = lastAt.map { now.timeIntervalSince($0) } ?? 0
        guard quiet >= quietFrom else { return l10n.t(OrbitL10n.Projects.landingDetailsLive) }
        return l10n.t(OrbitL10n.Projects.landingDetailsLastLine,
                      ["span": .text(l10n.spanWords(WatchProjection.duration(quiet)))])
    }

    // MARK: Lines alike

    /// One drawn line: the newest of a run of `hidden` + 1 lines alike, or a line of its own.
    public struct Line: Equatable, Sendable {
        public let text: String
        public let hidden: Int
        /// What the run's lines share, their numbers taken out: what an opened run is remembered by.
        public let shape: String
        /// The last line of a run the reader opened: where it folds again.
        public let foldable: Bool
    }

    /// Three or more lines in a row that differ only in their numbers, folded to the newest, unless their shape is
    /// in `opened`. `src/shared/src/job-output-fold.fixture.json` holds this, the web and the runner to the same cases.
    public static func fold(_ lines: [String], opened: Set<String>) -> [Line] {
        // JavaScript's `\s`: this engine's own takes a next-line character and leaves a vertical tab and a byte order mark.
        let spacing = #"[\t-\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+"#
        let shapes = lines.map {
            $0.replacingPattern(#"[0-9]+(?:[.,:][0-9]+)*"#, with: "#").replacingPattern(spacing, with: " ")
                .trimmingCharacters(in: CharacterSet(charactersIn: " "))
        }
        var out: [Line] = []
        var start = 0
        while start < lines.count {
            let shape = shapes[start]
            var end = start + 1
            while end < lines.count, shapes[end] == shape { end += 1 }
            let isRun = !shape.isEmpty && end - start >= 3
            if isRun && !opened.contains(shape) {
                out.append(Line(text: lines[end - 1], hidden: end - start - 1, shape: shape, foldable: false))
            } else {
                for n in start..<end {
                    out.append(Line(text: lines[n], hidden: 0, shape: shape, foldable: isRun && n == end - 1))
                }
            }
            start = end
        }
        return out
    }

    // MARK: Colours

    /// A piece of a line in one style. Colours are the terminal's eight (0–7) and grey (8).
    public struct Span: Equatable, Sendable {
        public var text: String
        public var foreground: Int?
        public var background: Int?
        public var bold = false
        public var dim = false
    }

    /// A line in the styles its colour codes set; every other code is dropped, and the landing's own folder reads "…".
    public static func spans(_ line: String) -> [Span] {
        let line = line.replacingPattern(#"\x1B(?:\[[0-9;?]*)?$"#, with: "") as NSString
        var out: [Span] = []
        var style = Span(text: "")
        var inverse = false
        func push(_ range: NSRange) {
            guard range.length > 0 else { return }
            var span = style
            span.background = inverse ? style.foreground ?? 7 : style.background
            if span.background != nil { span.foreground = nil }
            span.text = line.substring(with: range).replacingPattern(worktree, with: "…")
            out.append(span)
        }
        var from = 0
        let codes = try? NSRegularExpression(pattern: #"\x1B\[[0-9;?]*[ -/]*[@-~]"#)
        for match in codes?.matches(in: line as String, range: NSRange(location: 0, length: line.length)) ?? [] {
            push(NSRange(location: from, length: match.range.location - from))
            from = match.range.location + match.range.length
            let code = line.substring(with: match.range)
            guard code.hasSuffix("m") else { continue }
            let numbers = code.dropFirst(2).dropLast().split(separator: ";", omittingEmptySubsequences: false)
                .map { $0.isEmpty ? 0 : Int($0) ?? -1 }
            var i = 0
            while i < numbers.count {
                let n = numbers[i]
                switch n {
                case 0: style = Span(text: ""); inverse = false
                case 1: style.bold = true
                case 2: style.dim = true
                case 7: inverse = true
                case 22: style.bold = false; style.dim = false
                case 27: inverse = false
                case 39: style.foreground = nil
                case 49: style.background = nil
                case 38, 48:
                    // 256-colour and true-colour codes are read past, not drawn.
                    if n == 38 { style.foreground = nil } else { style.background = nil }
                    i += i + 1 < numbers.count && numbers[i + 1] == 2 ? 4 : 2
                case 30...37: style.foreground = n - 30
                case 40...47: style.background = n - 40
                case 90...97: style.foreground = n == 90 ? 8 : n - 90
                case 100...107: style.background = n == 100 ? 8 : n - 100
                default: break
                }
                i += 1
            }
        }
        push(NSRange(location: from, length: line.length - from))
        return out
    }
}

private extension String {
    func replacingPattern(_ pattern: String, with template: String) -> String {
        replacingOccurrences(of: pattern, with: template, options: .regularExpression)
    }
}
