import Foundation

/// What a steps line says: the settled stretch of work between two replies as one sentence
/// ("Thought for 15s, listed 1 directory, ran 2 shell commands"), how many of its calls failed, and
/// the calls still in flight, which are drawn under the line until they answer.
///
/// Mirrors web's `stepsSummary` / `StepsLine` (src/web/src/components/Transcript.tsx), word for
/// word. Kept out of the view so the wording is unit-testable off-device, which is the only way it
/// gets tested at all before a TestFlight build.
public struct StepsSummary: Equatable, Sendable {
    /// The sentence for everything settled; empty while the only step is a call still in flight.
    public let line: String
    /// Settled calls that failed: the line ends in a red ` · N failed`, and nothing unfolds.
    public let failed: Int
    /// The calls still running, in order.
    public let live: [Live]

    /// A call in flight: what it is doing, then — for a shell call that says what it is doing —
    /// the command it runs.
    public struct Live: Equatable, Sendable, Identifiable {
        public let id: String
        public let text: String
        public let mono: Bool
        public let command: String?

        public init(id: String, text: String, mono: Bool, command: String?) {
            self.id = id
            self.text = text
            self.mono = mono
            self.command = command
        }
    }

    public init(line: String, failed: Int, live: [Live]) {
        self.line = line
        self.failed = failed
        self.live = live
    }

    /// `live` is whether the turn is still running (web's `StepsLine` `live`). Once it is not, a call
    /// that never got its answer is no longer "in flight" — it joins the line like any other, or the
    /// finished turn would go on showing a call at work under it.
    public static func make(_ items: [TranscriptItem], live turnLive: Bool = true,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> StepsSummary {
        var settled: [TranscriptItem] = []
        var live: [Live] = []
        for item in items {
            if turnLive, case .toolCall(let card) = item, card.status == .running {
                live.append(liveLine(card, l10n: l10n))
            } else {
                settled.append(item)
            }
        }
        let failed = settled.filter { if case .toolCall(let c) = $0 { return c.status == .error }; return false }.count
        return StepsSummary(line: sentence(settled, l10n: l10n), failed: failed, live: live)
    }

    /// The thinking first, then each kind of call in the order it first came.
    public static func sentence(_ items: [TranscriptItem], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var thought = false
        var thinkSeconds: TimeInterval = 0
        var order: [Verb] = []
        var calls: [Verb: Int] = [:]
        var files: [Verb: Set<String>] = [:]
        var unnamed: [Verb: Int] = [:]
        for item in items {
            switch item {
            case .thinking(let block):
                thought = true
                if let ms = block.thinkingMs, ms > 0 {
                    thinkSeconds += Double(ms) / 1000
                } else if let seconds = ThinkingSummary.elapsed(from: block.startedTs, to: block.finishedTs) {
                    thinkSeconds += seconds
                }
            case .toolCall(let card):
                let verb = Verb.of(card)
                if calls[verb] == nil { order.append(verb) }
                calls[verb, default: 0] += 1
                if verb.countsFiles, let file = (card.input["file_path"] ?? card.input["path"])?.stringValue, !file.isEmpty {
                    files[verb, default: []].insert(file)
                } else {
                    unnamed[verb, default: 0] += 1
                }
            default:
                continue
            }
        }
        var parts = order.map { verb in
            verb.phrase(verb.countsFiles ? (files[verb]?.count ?? 0) + (unnamed[verb] ?? 0) : (calls[verb] ?? 0), l10n)
        }
        if thought { parts.insert(ThinkingSummary.thought(for: thinkSeconds > 0 ? thinkSeconds : nil, l10n: l10n), at: 0) }
        let line = parts.joined(separator: l10n.t(OrbitL10n.Sessions.transcriptListSeparator))
        return line.prefix(1).uppercased() + line.dropFirst()
    }

    private static func liveLine(_ card: ToolCard, l10n: OrbitL10n) -> Live {
        let d = ToolDisplay.describe(name: card.name, input: card.input, status: card.status, id: card.id, l10n: l10n)
        let description = (card.input["description"]?.stringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let command = card.name == "Bash" && !description.isEmpty
            ? ToolDisplay.shellCommandSummary(card.input["command"]?.stringValue ?? "")
            : nil
        if let path = d.path { return Live(id: card.id, text: path.base, mono: true, command: command) }
        if let summary = d.summary, !summary.isEmpty {
            return Live(id: card.id, text: summary, mono: d.summaryMono, command: command)
        }
        if let meta = d.meta { return Live(id: card.id, text: meta, mono: true, command: command) }
        return Live(id: card.id, text: d.label, mono: false, command: command)
    }

    /// What one kind of call adds to the sentence.
    private enum Verb: Hashable {
        case list, shell, read, search, edit, write, fetch, web, todo, other

        static func of(_ card: ToolCard) -> Verb {
            switch card.name {
            case "Bash":
                let command = ToolDisplay.shellCommandSummary(card.input["command"]?.stringValue ?? "")
                let word = command.split(whereSeparator: { $0.isWhitespace }).first.map(String.init) ?? ""
                return ["ls", "tree", "find"].contains(word) ? .list : .shell
            case "Read": return .read
            case "Grep", "Glob": return .search
            case "Edit", "MultiEdit", "apply_patch": return .edit
            case "Write": return .write
            case "WebFetch": return .fetch
            case "WebSearch": return .web
            case "TodoWrite": return .todo
            default: return .other
            }
        }

        /// Three edits to one file are one file edited.
        var countsFiles: Bool { self == .read || self == .edit || self == .write }

        func phrase(_ n: Int, _ l10n: OrbitL10n) -> String {
            func counted(_ key: String) -> String { l10n.t(key, ["count": .number(n)]) }
            switch self {
            case .list:   return counted(OrbitL10n.Sessions.transcriptStepListed)
            case .shell:  return counted(OrbitL10n.Sessions.transcriptStepRan)
            case .read:   return counted(OrbitL10n.Sessions.transcriptStepRead)
            case .search: return counted(OrbitL10n.Sessions.transcriptStepSearched)
            case .edit:   return counted(OrbitL10n.Sessions.transcriptStepEdited)
            case .write:  return counted(OrbitL10n.Sessions.transcriptStepWrote)
            case .fetch:  return counted(OrbitL10n.Sessions.transcriptStepFetched)
            case .web:    return counted(OrbitL10n.Sessions.transcriptStepWebSearched)
            case .todo:   return l10n.t(OrbitL10n.Sessions.transcriptStepPlan)
            case .other:  return counted(OrbitL10n.Sessions.transcriptStepTools)
            }
        }
    }
}
