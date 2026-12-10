import Foundation

/// Per-session persistent store of recently sent composer prompts, oldest first and newest last.
/// Mirrors web's `localStorage` history (`orbit.composerHistory:<sessionId>`, cap 100, consecutive
/// duplicates skipped, shell sends prefixed with `!`).
public struct ComposerHistoryStore: @unchecked Sendable {
    public static let keyPrefix = "orbit.composerHistory:"
    public static let maxEntries = 100

    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    public static func key(sessionID: String) -> String {
        "\(keyPrefix)\(PublicID.storageKey(sessionID))"
    }

    public func load(sessionID: String) -> [String] {
        guard !sessionID.isEmpty else { return [] }
        return defaults.stringArray(forKey: Self.key(sessionID: sessionID)) ?? []
    }

    public func push(sessionID: String, entry: String) {
        guard !sessionID.isEmpty else { return }
        let trimmed = entry.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        var list = load(sessionID: sessionID)
        if list.last == trimmed { return }
        list.append(trimmed)
        if list.count > Self.maxEntries {
            list.removeFirst(list.count - Self.maxEntries)
        }
        defaults.set(list, forKey: Self.key(sessionID: sessionID))
    }

    public func push(sessionID: String, text: String, shell: Bool) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let entry = shell && !trimmed.hasPrefix("!") ? "!\(trimmed)" : trimmed
        push(sessionID: sessionID, entry: entry)
    }
}

/// Combines locally recorded composer prompts with user-authored turns already loaded in the
/// session's transcript so `↑` recall works even on sessions whose previous messages were sent on
/// another client or before local history existed.
public enum ComposerHistory {
    /// Extracts human-authored prompts from `items` (oldest first, consecutive duplicates skipped),
    /// excluding Orbit-authored cards, system wakes, and unsent failed bubbles.
    public static func transcriptEntries(from items: [TranscriptItem]) -> [String] {
        var entries: [String] = []
        for item in items {
            guard case .user(let bubble) = item,
                  let entry = recallableText(of: bubble) else { continue }
            if entries.last != entry {
                entries.append(entry)
            }
        }
        return entries
    }

    /// The prompt a `UserBubble` contributes to composer history, or `nil` for Orbit/system cards
    /// and messages that never sent.
    public static func recallableText(of bubble: UserBubble) -> String? {
        guard bubble.notSentReason == nil,
              !bubble.authoredByOrbit,
              !StickySummary.isOrbits(bubble),
              bubble.ownerAnswer == nil,
              bubble.externalSender == nil,
              let typed = ComposerLogic.withdrawnText(of: bubble) else { return nil }
        return bubble.shell && !typed.hasPrefix("!") ? "!\(typed)" : typed
    }

    /// Merges per-session locally stored prompts with human-authored prompts from the loaded
    /// transcript, preserving chronological order and capping to `ComposerHistoryStore.maxEntries`.
    public static func entries(stored: [String], transcriptItems: [TranscriptItem]) -> [String] {
        merge(stored: stored, transcript: transcriptEntries(from: transcriptItems))
    }

    public static func merge(stored: [String], transcript: [String]) -> [String] {
        let combined: [String]
        if stored.isEmpty {
            combined = transcript
        } else if transcript.isEmpty {
            combined = stored
        } else if stored.count >= transcript.count,
                  stored.suffix(transcript.count).elementsEqual(transcript) {
            // Transcript holds only the tail page of what local history already recorded.
            combined = stored
        } else if transcript.count >= stored.count,
                  transcript.suffix(stored.count).elementsEqual(stored) {
            // Transcript includes older prompts (e.g. sent on web) ahead of local history.
            combined = transcript
        } else {
            // Find the longest boundary overlap in either direction:
            //   k1: suffix of `stored` == prefix of `transcript` (older local + newer transcript)
            //   k2: suffix of `transcript` == prefix of `stored` (older transcript + newer local)
            let maxOverlap = min(stored.count, transcript.count)
            var storedBeforeTranscript = 0
            for k in stride(from: maxOverlap, through: 1, by: -1) {
                if stored.suffix(k).elementsEqual(transcript.prefix(k)) {
                    storedBeforeTranscript = k
                    break
                }
            }
            var transcriptBeforeStored = 0
            for k in stride(from: maxOverlap, through: 1, by: -1) {
                if transcript.suffix(k).elementsEqual(stored.prefix(k)) {
                    transcriptBeforeStored = k
                    break
                }
            }
            if transcriptBeforeStored > storedBeforeTranscript {
                var merged = transcript
                for entry in stored.dropFirst(transcriptBeforeStored) where merged.last != entry {
                    merged.append(entry)
                }
                combined = merged
            } else {
                var merged = stored
                for entry in transcript.dropFirst(storedBeforeTranscript) where merged.last != entry {
                    merged.append(entry)
                }
                combined = merged
            }
        }
        if combined.count > ComposerHistoryStore.maxEntries {
            return Array(combined.suffix(ComposerHistoryStore.maxEntries))
        }
        return combined
    }
}

/// Shell-style composer history cursor for `↑` / `↓` recall (web parity: `WorkspaceView.tsx`).
///
/// `↑` fires only on the first line (with no selection and no active IME composition) and parks the
/// caret at the start so a repeat keeps stepping through multi-line prompts; `↓` fires only while
/// recalling on the last line and parks the caret at the end, restoring the stashed live draft once
/// stepping past the newest entry. Any external text edit exits recall mode.
public struct ComposerHistoryNavigator: Equatable, Sendable {
    public enum CaretPosition: Equatable, Sendable {
        case start
        case end
    }

    public struct StepResult: Equatable, Sendable {
        public let text: String
        public let caretPosition: CaretPosition

        public init(text: String, caretPosition: CaretPosition) {
            self.text = text
            self.caretPosition = caretPosition
        }
    }

    /// `nil` while editing the live draft; otherwise an index into the session's history list.
    public private(set) var index: Int?
    /// What was typed in the composer before recall started, restored when stepping past the newest entry.
    public private(set) var stashedDraft: String = ""
    /// The text placed by the last recall step, used to detect user edits that exit recall mode.
    private var recalledText: String?

    public init() {}

    /// Whether `↑` / `↓` may recall history for `text` given the field editor's UTF-16 `caret`.
    public static func canStep(
        direction: StepDirection,
        text: String,
        caret: EditableTextCaret
    ) -> Bool {
        guard !caret.hasMarkedText, caret.selectionLength == 0 else { return false }
        let utf16 = text.utf16
        let offset = min(max(0, caret.selectionLocation), utf16.count)
        switch direction {
        case .previous:
            return !utf16.prefix(offset).contains(where: { $0 == 0x0A || $0 == 0x0D })
        case .next:
            return !utf16.dropFirst(offset).contains(where: { $0 == 0x0A || $0 == 0x0D })
        }
    }

    /// Attempts to step composer history in `direction`. Returns `nil` when the key belongs to
    /// normal caret navigation (or when there is no history to step to).
    public mutating func step(
        _ direction: StepDirection,
        currentText: String,
        caret: EditableTextCaret,
        history: [String]
    ) -> StepResult? {
        guard Self.canStep(direction: direction, text: currentText, caret: caret) else { return nil }
        switch direction {
        case .previous:
            guard !history.isEmpty else { return nil }
            if index == nil { stashedDraft = currentText }
            let nextIndex: Int
            if let current = index {
                nextIndex = max(0, min(current, history.count) - 1)
            } else {
                nextIndex = history.count - 1
            }
            index = nextIndex
            let entry = history[nextIndex]
            recalledText = entry
            return StepResult(text: entry, caretPosition: .start)

        case .next:
            guard let current = index else { return nil }
            if current < history.count - 1 {
                let nextIndex = current + 1
                index = nextIndex
                let entry = history[nextIndex]
                recalledText = entry
                return StepResult(text: entry, caretPosition: .end)
            }
            let restored = stashedDraft
            index = nil
            recalledText = nil
            stashedDraft = ""
            return StepResult(text: restored, caretPosition: .end)
        }
    }

    /// Exits recall mode when the composer's text diverges from the entry last placed by `step`.
    public mutating func noteTextChanged(_ text: String) {
        guard index != nil, text != recalledText else { return }
        reset()
    }

    public mutating func reset() {
        index = nil
        recalledText = nil
        stashedDraft = ""
    }
}
