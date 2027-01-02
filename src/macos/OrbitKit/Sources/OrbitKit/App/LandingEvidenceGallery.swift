import Foundation

public struct LandingEvidenceGallery: Sendable {
    public enum Status: Int, Sendable {
        case failed, needsDecision, passed
    }

    public struct Check: Equatable, Sendable {
        public let stepId: String
        public let name: String?
        public let fileIds: [String]
        public let caption: String?
        public let status: Status
        public let pictureLabels: [String: String]
        public let showsConclusion: Bool

        public var isFailure: Bool { status == .failed }

        public init(stepId: String, name: String?, fileIds: [String], caption: String?,
                    status: Status, pictureLabels: [String: String] = [:], showsConclusion: Bool = true) {
            self.stepId = stepId
            let trimmedName = name?.trimmingCharacters(in: .whitespacesAndNewlines)
            self.name = trimmedName?.isEmpty == false ? trimmedName : nil
            self.fileIds = fileIds
            self.caption = caption
            self.status = status
            self.pictureLabels = pictureLabels
            self.showsConclusion = showsConclusion
        }
    }

    public struct Caption: Equatable, Sendable {
        public let name: String?
        public let conclusion: String?
        public let status: Status
    }

    public struct Page: Identifiable, Equatable, Sendable {
        public let id: String
        public let fileId: String
        public let caption: Caption
    }

    public struct Row: Identifiable, Sendable {
        public let check: Check
        public let pages: [Page]

        public var id: String { check.stepId }
        public var total: Int { pages.count }
        public var thumbnails: ArraySlice<Page> { pages.prefix(3) }
        public var overflow: Int { total - thumbnails.count }
    }

    public let rows: [Row]
    public let pages: [Page]

    public init(checks: [Check], excluding discarded: Set<String> = []) {
        rows = checks.sorted { $0.status.rawValue < $1.status.rawValue }.compactMap { check in
            var seen: Set<String> = []
            let pages = check.fileIds.compactMap { fileId -> Page? in
                guard !fileId.isEmpty, !discarded.contains(fileId), seen.insert(fileId).inserted else { return nil }
                let name = [check.name, check.pictureLabels[fileId]].compactMap { $0 }.joined(separator: " · ")
                return Page(id: "\(check.stepId.utf8.count):\(check.stepId)\(fileId)", fileId: fileId,
                            caption: Caption(name: name.isEmpty ? nil : name, conclusion: check.caption,
                                             status: check.status))
            }
            return pages.isEmpty ? nil : Row(check: check, pages: pages)
        }
        pages = rows.flatMap(\.pages)
    }

    public func index(of pageID: String) -> Int? {
        pages.firstIndex { $0.id == pageID }
    }

    /// Fix turns can carry both named check files and older attachments without a check.
    public static func fixChecks(for card: LandingFixCard, imageAttachmentIDs: [String],
                                 l10n: OrbitL10n) -> [Check] {
        let files = card.evidenceFiles.filter { $0.mimeType?.lowercased().hasPrefix("image/") ?? true }
        let groups = Dictionary(grouping: files) { $0.stepName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
        var seen: Set<String> = []
        let named = files.compactMap { file -> Check? in
            guard let name = file.stepName?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !name.isEmpty, seen.insert(name).inserted, let group = groups[name] else { return nil }
            let conclusion = card.agentFindings.lazy.compactMap { finding -> String? in
                guard finding.hasPrefix("\(name) (") else { return nil }
                let suffix = finding.dropFirst(name.count)
                guard let end = suffix.range(of: "): ") else { return nil }
                return String(suffix[end.upperBound...])
            }.first
            let labels = group.reduce(into: [String: String]()) { labels, file in labels[file.fileId] = file.label }
            return Check(stepId: "check:\(name)", name: name, fileIds: group.map(\.fileId), caption: conclusion,
                         status: .failed, pictureLabels: labels, showsConclusion: false)
        }
        let known = Set(card.evidenceFiles.map(\.fileId))
        let unnamed = (groups[""] ?? []).map(\.fileId) + imageAttachmentIDs.filter { !known.contains($0) }
        guard !unnamed.isEmpty else { return named }
        return named + [Check(stepId: "attachments", name: nil, fileIds: unnamed,
                              caption: LandingFixCopy.Words(l10n).evidenceAttached, status: .failed)]
    }
}

public enum LandingEvidenceDownload<Image> {
    case loading
    case ready(Image)
    case failed
    case discarded

    public var isDiscarded: Bool {
        if case .discarded = self { return true }
        return false
    }

    public mutating func startRetry() -> Bool {
        guard case .failed = self else { return false }
        self = .loading
        return true
    }

    public init(_ response: Result<FetchedAttachment, Error>, decode: (Data) -> Image?) {
        switch response {
        case .success(let file):
            guard file.mime?.lowercased().hasPrefix("image/") == true else {
                self = .discarded
                return
            }
            self = decode(file.data).map(Self.ready) ?? .failed
        case .failure(let error):
            if case .http(status: 404, body: _)? = error as? APIError {
                self = .discarded
            } else {
                self = .failed
            }
        }
    }
}

extension LandingEvidenceDownload: Equatable where Image: Equatable {}
