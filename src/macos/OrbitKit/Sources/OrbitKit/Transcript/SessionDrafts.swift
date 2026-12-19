import Foundation

/// One-line summary of a session's unsent Composer draft for its row in the session list
/// (Option B + P1: neutral Draft pill beside flattened single-line text or attachment count,
/// leaving live status spinners and Needs you pills intact).
public struct SessionDraftPreview: Equatable, Sendable {
    public let text: String
    public let attachmentOnly: Bool
    public var hint: String { "Draft: \(text)" }

    public init(text: String, attachmentOnly: Bool) {
        self.text = text
        self.attachmentOnly = attachmentOnly
    }

    public static func format(text: String?, attachmentMimeTypes: [String] = []) -> SessionDraftPreview? {
        if let raw = text {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                let flat = trimmed
                    .components(separatedBy: .whitespacesAndNewlines)
                    .filter { !$0.isEmpty }
                    .joined(separator: " ")
                return SessionDraftPreview(text: flat, attachmentOnly: false)
            }
        }
        guard !attachmentMimeTypes.isEmpty else { return nil }
        let imageCount = attachmentMimeTypes.filter { $0.lowercased().hasPrefix("image/") }.count
        let count = attachmentMimeTypes.count
        let label: String
        if imageCount == count {
            label = count == 1 ? "1 image" : "\(count) images"
        } else if imageCount == 0 {
            label = count == 1 ? "1 file" : "\(count) files"
        } else {
            label = "\(count) attachments"
        }
        return SessionDraftPreview(text: label, attachmentOnly: true)
    }
}

/// Local per-device persistence for existing-session Composer text drafts.
public protocol SessionDraftStoring {
    func loadAll() -> [String: String]
    func save(_ drafts: [String: String])
}

public extension SessionDraftStoring {
    func text(for sessionID: String) -> String? {
        loadAll()[PublicID.storageKey(sessionID)]
    }

    func setText(_ text: String, for sessionID: String) {
        let key = PublicID.storageKey(sessionID)
        var all = loadAll()
        let keep = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if !keep {
            guard all.removeValue(forKey: key) != nil else { return }
        } else {
            guard all[key] != text else { return }
            all[key] = text
        }
        save(all)
    }
}

/// Per-session Composer drafts in UserDefaults, scoped per server URL.
public final class SessionDraftDefaultsStore: SessionDraftStoring {
    private let defaults: UserDefaults
    private let key: String
    private static let maxStoredDrafts = 200

    public init(baseURL: URL, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        self.key = "composer.sessionDrafts.\(baseURL.absoluteString)"
    }

    public func loadAll() -> [String: String] {
        guard let data = defaults.data(forKey: key),
              let decoded = try? JSONDecoder().decode([String: String].self, from: data) else { return [:] }
        var out: [String: String] = [:]
        for (sessionKey, text) in decoded where !sessionKey.isEmpty && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            out[sessionKey] = text
        }
        return out
    }

    public func save(_ drafts: [String: String]) {
        var cleaned: [String: String] = [:]
        for (sessionKey, text) in drafts where !sessionKey.isEmpty && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            cleaned[sessionKey] = text
        }
        if cleaned.count > Self.maxStoredDrafts {
            for stale in cleaned.keys.sorted().prefix(cleaned.count - Self.maxStoredDrafts) {
                cleaned.removeValue(forKey: stale)
            }
        }
        if cleaned.isEmpty {
            defaults.removeObject(forKey: key)
        } else if let data = try? JSONEncoder().encode(cleaned) {
            defaults.set(data, forKey: key)
        }
    }
}

/// In-memory Composer draft store for tests and previews.
public final class SessionDraftMemoryStore: SessionDraftStoring {
    private var drafts: [String: String]
    public init(_ drafts: [String: String] = [:]) { self.drafts = drafts }
    public func loadAll() -> [String: String] { drafts }
    public func save(_ drafts: [String: String]) { self.drafts = drafts }
}
