import Foundation

// How the phone's Drive pages read (board docs/mocks/drive/01-ios.png, frames 1-18): the second line of a
// row, the preview's heading, Trash's rows, the share sheet's outcome, the uploads sheet's notes, the composer's
// From Drive picker and a reply's link to a drive file. The rules shared with the Mac stay in `DriveLogic`;
// what only the phone's layout says is here, so the iOS views hold no sentence of their own.
extension DriveLogic {

    private static let phoneEn = OrbitL10n(.en)

    // MARK: a row's second line (frames 2-3)

    /// When, as a phone row writes it: "today 14:02" (a folder) or "14:02" (a file, after its writer), "yesterday",
    /// "Nov 16", "Nov 16, 2025".
    public static func rowWhen(_ iso: String, folder: Bool, now: Date = Date(), calendar: Calendar = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let when = formatWhen(iso, now: now, calendar: calendar, l10n: l10n)
        if when == l10n.t(OrbitL10n.Drive.yesterday) { return l10n.t(OrbitL10n.Drive.yesterdayLower) }
        if folder, let at = date(iso), calendar.isDate(at, inSameDayAs: now) {
            return l10n.t(OrbitL10n.Drive.todayAtLower, ["time": .text(when)])
        }
        return when
    }

    /// A folder's second line: "14 items · today 14:02"; before its count is read, the time alone.
    public static func folderLine(count: Int?, mtime: String, now: Date = Date(), calendar: Calendar = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let when = rowWhen(mtime, folder: true, now: now, calendar: calendar, l10n: l10n)
        guard let count else { return when }
        return when.isEmpty ? items(count, l10n: l10n) : "\(items(count, l10n: l10n)) · \(when)"
    }

    /// A file's second line after its writer's name (rule 6): " · 14:02".
    public static func fileLineWhen(_ mtime: String, now: Date = Date(), calendar: Calendar = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let when = rowWhen(mtime, folder: false, now: now, calendar: calendar, l10n: l10n)
        return when.isEmpty ? "" : " · \(when)"
    }

    // MARK: a file's page (frames 4-5)

    /// The kind a file's page names: "Markdown", "PNG", "File".
    public static func kindName(_ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let dot = name.lastIndex(of: ".")
        guard let dot, dot > name.startIndex else { return l10n.t(OrbitL10n.Drive.file) }
        let ext = name[name.index(after: dot)...].lowercased()
        if ext == "md" || ext == "markdown" { return "Markdown" }
        return ext.isEmpty ? l10n.t(OrbitL10n.Drive.file) : ext.uppercased()
    }

    /// The line under a file's name: "PNG · 1.2 MB · 1179 × 2556 · Orbit UI migration" (a picture, once drawn, and the
    /// folder it is in), "Markdown · 18 KB".
    public static func fileFacts(_ entry: DriveEntry, pixels: (width: Int, height: Int)? = nil,
                                 folder: String? = nil, position: String? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts = [kindName(entry.name, l10n: l10n), formatSize(entry.sizeBytes)]
        if let pixels { parts.append("\(pixels.width) × \(pixels.height)") }
        if let folder, !folder.isEmpty { parts.append(folder) }
        if let position { parts.append(position) }
        return parts.joined(separator: " · ")
    }

    // MARK: paging through a folder's pictures (05-ios-picture-viewer, frames 2-3)

    /// The pictures a picture's page and its full-screen viewer swipe through: the folder's own pictures, in the
    /// order its page lists them. A file between them that is not a picture is skipped.
    public static func pagedPictures(_ entries: [DriveEntry]) -> [DriveEntry] {
        sorted(entries).filter { $0.isFile && preview(name: $0.name, size: $0.sizeBytes) == .picture }
    }

    /// Where a picture is among those it pages through, "2 of 5"; nil when it is the only one.
    public static func pagePosition(of id: String, in pictures: [DriveEntry], l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard pictures.count > 1, let index = pictures.firstIndex(where: { $0.id == id }) else { return nil }
        return l10n.t(OrbitL10n.Drive.pagePosition, ["index": .number(index + 1), "total": .number(pictures.count)])
    }

    /// The writer card's first line: "Last written today 14:02 by", "Last written Nov 16 by".
    public static func lastWrittenBy(_ iso: String, now: Date = Date(), calendar: Calendar = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let when = formatWhenLong(iso, now: now, calendar: calendar, l10n: l10n)
        guard !when.isEmpty else { return l10n.t(OrbitL10n.Drive.lastWrittenBy) }
        let lowered = l10n.language == .en && (when.hasPrefix("Today") || when.hasPrefix("Yesterday"))
            ? when.prefix(1).lowercased() + when.dropFirst()
            : when
        return l10n.t(OrbitL10n.Drive.lastWrittenAtBy, ["when": .text(lowered)])
    }

    public static func earlierVersionsTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.earlierVersions) }
    public static var earlierVersionsTitle: String { earlierVersionsTitle(OrbitL10n(.en)) }

    /// The Earlier versions row's count: "2 in Trash"; nothing when there are none.
    public static func earlierVersionsCount(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        count == 0 ? nil : l10n.t(OrbitL10n.Drive.earlierVersionsInTrash, ["count": .text(l10n.formatNumber(Double(count)))])
    }

    /// One earlier version in the list: "Nov 18 · 1.1 MB · You".
    public static func versionLine(_ version: DriveVersion, writer: String, now: Date = Date(),
                                   calendar: Calendar = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(formatWhenLong(version.createdAt, now: now, calendar: calendar, l10n: l10n)) · \(formatSize(version.sizeBytes)) · \(writer)"
    }

    /// Frame 12's question over an earlier version: "“sign-in-v3.png” is in Orbit UI migration now."
    public static func versionWhereNow(_ name: String, folder: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.versionWhereNow, ["name": .text(name), "folder": .text(folder)])
    }

    public static func restoreAsCurrent(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.restoredAsCurrent) }
    public static var restoreAsCurrent: String { restoreAsCurrent(OrbitL10n(.en)) }
    public static func restoreAsCopy(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.restoreAsCopy) }
    public static var restoreAsCopy: String { restoreAsCopy(OrbitL10n(.en)) }
    public static func deleteForGood(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.deleteForGood) }
    public static var deleteForGood: String { deleteForGood(OrbitL10n(.en)) }

    // MARK: rename, new folder, move (frames 6-7)

    public static func renameTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.rename) }
    public static var renameTitle: String { renameTitle(OrbitL10n(.en)) }
    public static func newFolderTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.newFolder) }
    public static var newFolderTitle: String { newFolderTitle(OrbitL10n(.en)) }

    /// The Move sheet's title: `Move "migration-notes.md"`, or `Move 3 items`.
    public static func moveTitle(_ names: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        names.count == 1
            ? l10n.t(OrbitL10n.Drive.moveSingleTitle, ["name": .text(names[0])])
            : l10n.t(OrbitL10n.Drive.moveMultipleTitle, ["items": .text(items(names.count, l10n: l10n))])
    }

    /// The Move sheet's button: "Move to Notes", "Move to Drive".
    public static func moveHere(_ folder: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.moveToFolder, ["folder": .text(folder)])
    }

    public static func moveFoot(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.moveFoot) }
    public static var moveFoot: String { moveFoot(OrbitL10n(.en)) }

    /// The Move sheet's trail: "Drive › Drive service".
    public static func trail(_ names: [String]) -> String { names.joined(separator: " › ") }

    // MARK: the drive's top level (frame 2; docs/mocks/drive-ios-files-native ②-⑤)

    public static func driveFoot(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.driveFoot) }
    public static var driveFoot: String { driveFoot(OrbitL10n(.en)) }
    public static func searchPrompt(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.searchDrive) }
    public static var searchPrompt: String { searchPrompt(OrbitL10n(.en)) }

    /// The grey line at the end of a folder's list, as Files ends its own: "22 folders", "3 files", "25 items", and on the
    /// top level what the account uses, "22 folders · 2.6 TiB used".
    public static func folderSummary(_ entries: [DriveEntry], usage: DriveUsage? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let folderCount = entries.filter(\.isFolder).count
        let count: String
        if folderCount == entries.count {
            count = folders(folderCount, l10n: l10n)
        } else if folderCount == 0 {
            count = files(entries.count, l10n: l10n)
        } else {
            count = items(entries.count, l10n: l10n)
        }
        guard let usage else { return count }
        return l10n.t(OrbitL10n.Drive.folderSummaryUsed, ["count": .text(count), "size": .text(storageSize(usage.totalBytes))])
    }

    /// What takes the summary's place from 90% of a limit, as the web's storage pill beside its Drive title: amber near
    /// the Drive's quota or the store's, red at either. Nil with room to spare. It opens Settings → Storage.
    public struct StorageAlert: Equatable, Sendable {
        public let text: String
        public let full: Bool
    }

    public static func storageAlert(_ usage: DriveUsage?, l10n: OrbitL10n = OrbitL10n(.en)) -> StorageAlert? {
        guard let usage else { return nil }
        let quotaPercent = usage.quotaBytes.flatMap { $0 > 0 ? usage.driveBytes * 100 / $0 : nil }
        let quotaFull = usage.quotaBytes.map { $0 > 0 && usage.driveBytes >= $0 } ?? false
        var storePercent: Int?
        var storeFull = false
        if let used = usage.storeUsedBytes, let quota = usage.storeQuotaBytes, quota > 0 {
            storePercent = used * 100 / quota
            storeFull = used >= quota
        }
        if quotaFull || storeFull { return StorageAlert(text: l10n.t(OrbitL10n.Drive.storageFullPill), full: true) }
        if let quotaPercent, quotaPercent >= 90 {
            return StorageAlert(text: l10n.t(OrbitL10n.Drive.storageQuotaPercentPill, ["percent": .number(quotaPercent)]), full: false)
        }
        if usage.nearQuota == true || (storePercent ?? 0) >= 90 {
            return StorageAlert(text: l10n.t(OrbitL10n.Drive.storageStorePercentPill, ["percent": .number(storePercent ?? 90)]), full: false)
        }
        return nil
    }

    // MARK: the ⋯ menu's sort (docs/mocks/drive-ios-files-native ⑤)

    /// What a folder's list is sorted by, as Files' ⋯ menu offers it. Folders stay above files whatever the key.
    public enum SortKey: String, CaseIterable, Sendable {
        case name, kind, date, size

        public func title(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String {
            switch self {
            case .name: return l10n.t(OrbitL10n.Drive.colName)
            case .kind: return l10n.t(OrbitL10n.Drive.sortKind)
            case .date: return l10n.t(OrbitL10n.Drive.sortDate)
            case .size: return l10n.t(OrbitL10n.Drive.colSize)
            }
        }

        public var title: String { title(OrbitL10n(.en)) }

        /// Files' first direction: A to Z by name and kind, the newest and the largest first by date and size.
        public var startsAscending: Bool { self == .name || self == .kind }
    }

    public struct Sort: Equatable, Sendable {
        public var key: SortKey
        public var ascending: Bool

        public init(key: SortKey, ascending: Bool) {
            self.key = key
            self.ascending = ascending
        }

        public static let byName = Sort(key: .name, ascending: true)

        /// "date.desc": how the choice is kept between launches.
        public var rawValue: String { "\(key.rawValue).\(ascending ? "asc" : "desc")" }

        public init(rawValue: String) {
            let parts = rawValue.split(separator: ".")
            guard parts.count == 2, let key = SortKey(rawValue: String(parts[0])) else {
                self = .byName
                return
            }
            self.init(key: key, ascending: parts[1] == "asc")
        }

        /// The menu's answer to picking `key`: the same key again flips the order, another starts in its first direction.
        public func picking(_ key: SortKey) -> Sort {
            key == self.key ? Sort(key: key, ascending: !ascending) : Sort(key: key, ascending: key.startsAscending)
        }
    }

    /// A folder's entries in `sort`'s order: folders first, then files; ties by name, then by id.
    public static func sorted(_ entries: [DriveEntry], by sort: Sort) -> [DriveEntry] {
        guard sort != .byName else { return sorted(entries) }
        return entries.sorted { a, b in
            if a.isFolder != b.isFolder { return a.isFolder }
            let order: ComparisonResult
            switch sort.key {
            case .name:
                order = a.name.localizedStandardCompare(b.name)
            case .kind:
                order = a.isFolder ? .orderedSame : kindName(a.name).localizedStandardCompare(kindName(b.name))
            case .date:
                let x = date(a.mtime) ?? .distantPast, y = date(b.mtime) ?? .distantPast
                order = x == y ? .orderedSame : (x < y ? .orderedAscending : .orderedDescending)
            case .size:
                order = a.sizeBytes == b.sizeBytes ? .orderedSame
                    : (a.sizeBytes < b.sizeBytes ? .orderedAscending : .orderedDescending)
            }
            if order != .orderedSame { return sort.ascending ? order == .orderedAscending : order == .orderedDescending }
            let byName = a.name.localizedStandardCompare(b.name)
            return byName == .orderedSame ? a.id < b.id : byName == .orderedAscending
        }
    }

    public static func select(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.select) }
    public static var select: String { select(OrbitL10n(.en)) }
    public static func sortBy(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.sortByTitleCase) }
    public static var sortBy: String { sortBy(OrbitL10n(.en)) }

    /// The Select bar's middle: "Select Items", "3 Selected".
    public static func selectedCount(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        n == 0 ? l10n.t(OrbitL10n.Drive.selectItems) : l10n.t(OrbitL10n.Drive.selectedCountTitleCase, ["count": .text(l10n.formatNumber(Double(n)))])
    }

    // MARK: what goes on in a folder, on its row (docs/mocks/drive-ios-files-native ③)

    /// What a folder row says while an agent's sync or an upload of the owner's goes into it, or after a sync into it left
    /// files behind. It takes the place of the row's count and time.
    public enum FolderActivity: Equatable, Sendable {
        /// "Syncing · 12 of 42 files", with how far along it is when the bytes are known.
        case running(line: String, fraction: Double?)
        /// "1 file didn't sync": until it is dealt with.
        case failed(line: String)
    }

    /// Whether `path` is the folder at `folder` or under it: "/Books/out" is under "/Books"; "/Bookshelf" is not.
    public static func path(_ path: String, isIn folder: String) -> Bool {
        let trimmed = "/" + path.split(separator: "/").joined(separator: "/")
        let base = "/" + folder.split(separator: "/").joined(separator: "/")
        return trimmed == base || trimmed.hasPrefix(base == "/" ? "/" : base + "/")
    }

    /// The activity of the folder at `folderPath`: the syncs whose destination is in it, and the uploads, each given with
    /// the folder path it goes into. Running work wins over a failure; with nothing running and nothing failed, nil.
    public static func folderActivity(folderPath: String, syncs: [DriveSync],
                                      uploads: [(path: String, item: DriveUploadItem)],
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> FolderActivity? {
        let here = syncs.filter { path($0.destPath, isIn: folderPath) }
        let running = here.filter(\.running)
        let sending = uploads.filter { path($0.path, isIn: folderPath) && $0.item.state != .done && $0.item.state != .failed }
            .map(\.item)
        if !running.isEmpty || !sending.isEmpty {
            let total = running.reduce(0) { $0 + ($1.bytesTotal ?? 0) } + sending.reduce(0) { $0 + $1.size }
            let sent = running.reduce(0) { $0 + $1.bytesSent } + sending.reduce(0) { $0 + $1.sentBytes }
            let known = running.allSatisfy { $0.bytesTotal != nil }
            let fraction = known && total > 0 ? min(1, Double(sent) / Double(total)) : nil
            return .running(line: runningLine(running, sending, l10n: l10n), fraction: fraction)
        }
        let failed = here.filter(\.needsHandling)
        guard !failed.isEmpty else { return nil }
        let failedFiles = failed.reduce(0) { $0 + $1.failedCount }
        let line = failedFiles > 0
            ? l10n.t(OrbitL10n.Drive.folderActivityFailedFiles, ["files": .text(files(failedFiles, l10n: l10n))])
            : l10n.t(OrbitL10n.Drive.folderActivitySyncFailed)
        return .failed(line: line)
    }

    private static func runningLine(_ syncs: [DriveSync], _ uploads: [DriveUploadItem], l10n: OrbitL10n) -> String {
        if uploads.isEmpty, syncs.count == 1, let sync = syncs.first {
            guard sync.status == "UPLOADING", let total = sync.filesTotal else {
                return l10n.t(OrbitL10n.Drive.folderActivityChecking)
            }
            return l10n.t(OrbitL10n.Drive.folderActivitySyncingOf, [
                "done": .text(l10n.formatNumber(Double(sync.filesDone))),
                "total": .text(files(total, l10n: l10n)),
            ])
        }
        if syncs.isEmpty { return l10n.t(OrbitL10n.Drive.folderActivityUploading, ["files": .text(files(uploads.count, l10n: l10n))]) }
        let folderCount = folders(syncs.count, l10n: l10n)
        return uploads.isEmpty
            ? l10n.t(OrbitL10n.Drive.folderActivitySyncingFolders, ["folders": .text(folderCount)])
            : l10n.t(OrbitL10n.Drive.folderActivitySyncingAndUploading, [
                "folders": .text(folderCount),
                "files": .text(files(uploads.count, l10n: l10n)),
            ])
    }

    public static func activityDetails(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.details) }
    public static var activityDetails: String { activityDetails(OrbitL10n(.en)) }
    public static func emptyFolder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.emptyFolder) }
    public static var emptyFolder: String { emptyFolder(OrbitL10n(.en)) }
    public static func emptyFolderNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.emptyFolderIosNote) }
    public static var emptyFolderNote: String { emptyFolderNote(OrbitL10n(.en)) }

    // MARK: share link (frames 9-10)

    public static func nothingFound(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.shareNothingFound) }
    public static var nothingFound: String { nothingFound(OrbitL10n(.en)) }
    public static func shareSecretsLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.shareSecretsLead) }
    public static var shareSecretsLead: String { shareSecretsLead(OrbitL10n(.en)) }
    public static func shareSecretsFoot(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.shareSecretsRemoveFoot) }
    public static var shareSecretsFoot: String { shareSecretsFoot(OrbitL10n(.en)) }
    public static func shareDescriptionLong(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.shareDescriptionLong) }
    public static var shareDescriptionLong: String { shareDescriptionLong(OrbitL10n(.en)) }
    public static func sharedLinksFoot(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.sharedLinksFoot) }
    public static var sharedLinksFoot: String { sharedLinksFoot(OrbitL10n(.en)) }

    /// A warning's place: "line 14".
    public static func warningLine(_ warning: DriveShareWarning, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.shareWarningLine, ["line": .number(warning.line)])
    }

    // MARK: Trash (frames 11-12): sizes in binary units, as the Drive page that opens it

    /// A group's heading: "Orbit UI migration · Today 14:20" (the phone draws it in capitals).
    public static func trashHeading(_ group: DriveTrashGroup, now: Date = Date(), calendar: Calendar = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(groupTitle(group, l10n: l10n)) · \(formatWhenLong(group.createdAt, now: now, calendar: calendar, l10n: l10n))"
    }

    /// An item's second line in Trash: a folder "Folder · 18 items · 43.9 MiB · by an agent on Orbit Cloud", a file
    /// "Deleted by you", an earlier version "Earlier version · replaced 09:12 by Agent in Redesign".
    public static func trashLine(_ item: DriveEntry, in group: DriveTrashGroup, writer: String,
                                 folderCount: Int? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let who = writer == l10n.t(OrbitL10n.Drive.you) ? l10n.t(OrbitL10n.Drive.youLower)
            : writer == l10n.t(OrbitL10n.Drive.uncheckedAgent) ? l10n.t(OrbitL10n.Drive.uncheckedAgentLower)
            : writer
        if item.isFolder {
            let count = folderCount.map { " · \(items($0, l10n: l10n))" } ?? ""
            return "\(l10n.t(OrbitL10n.Drive.folder))\(count) · \(storageSize(group.sizeBytes)) · \(l10n.t(OrbitL10n.Drive.trashBy, ["who": .text(who)]))"
        }
        return l10n.t(OrbitL10n.Drive.trashDeletedBy, ["who": .text(who)])
    }

    public static func trashVersionLine(_ group: DriveTrashGroup, writer: String, now: Date = Date(),
                                        calendar: Calendar = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let when = formatWhen(group.createdAt, now: now, calendar: calendar, l10n: l10n)
        let who = writer == l10n.t(OrbitL10n.Drive.you) ? l10n.t(OrbitL10n.Drive.youLower)
            : writer == l10n.t(OrbitL10n.Drive.uncheckedAgent) ? l10n.t(OrbitL10n.Drive.uncheckedAgentLower)
            : writer
        return l10n.t(OrbitL10n.Drive.trashVersionReplaced, ["when": .text(when), "who": .text(who)])
    }

    public static func restoreAll(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.restoreAll) }
    public static var restoreAll: String { restoreAll(OrbitL10n(.en)) }
    public static func emptyTrash(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.empty) }
    public static var emptyTrash: String { emptyTrash(OrbitL10n(.en)) }

    // MARK: Storage (frame 13)

    public static var used: String { phoneEn.t(OrbitL10n.Drive.spaceUsed) }
    public static var spaceFoot: String { phoneEn.t(OrbitL10n.Drive.spaceFoot) }

    /// The parts of the Drive's bar, 0 to 1: its live files and its Trash, against the quota, or against what the Drive
    /// keeps where it has no quota or is past it.
    public struct SpaceBar: Equatable, Sendable {
        public let files: Double
        public let trash: Double
    }

    public static func spaceBar(_ usage: DriveUsage) -> SpaceBar {
        let whole = Double(max(usage.quotaBytes ?? 0, usage.driveBytes, 1))
        let trash = min(usage.trashBytes, usage.driveBytes)
        return SpaceBar(files: Double(usage.driveBytes - trash) / whole, trash: Double(trash) / whole)
    }

    /// The Drive's live files: "2.6 TiB". Older versions live in Trash.
    public static func filesSize(_ usage: DriveUsage) -> String {
        storageSize(max(0, usage.driveBytes - usage.trashBytes))
    }

    /// "of 10 TiB", or nil when the account has no Drive quota.
    public static func capacity(_ usage: DriveUsage, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let limit = usage.quotaBytes, limit > 0 else { return nil }
        return l10n.t(OrbitL10n.Drive.spaceCapacity, ["size": .text(storageSize(limit))])
    }

    /// Trash's row: "822 items · 93.4 GiB", the size alone until Trash is read.
    public static func trashValue(count: Int?, usage: DriveUsage?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        [count.map { items($0, l10n: l10n) }, usage.map { storageSize($0.trashBytes) }].compactMap { $0 }.joined(separator: " · ")
    }

    // MARK: uploads (frames 8, 16-18)

    public static func uploadsTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.uploads) }
    public static var uploadsTitle: String { uploadsTitle(OrbitL10n(.en)) }
    public static func clearFinishedPhone(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.clearFinished) }
    public static var clearFinishedPhone: String { clearFinishedPhone(OrbitL10n(.en)) }
    public static func uploadsFoot(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.uploadsFoot) }
    public static var uploadsFoot: String { uploadsFoot(OrbitL10n(.en)) }
    public static func syncFoot(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.syncFoot) }
    public static var syncFoot: String { syncFoot(OrbitL10n(.en)) }
    public static func didntUpload(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.didntUpload) }
    public static var didntUpload: String { didntUpload(OrbitL10n(.en)) }
    public static func uploadFiles(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.uploadFiles) }
    public static var uploadFiles: String { uploadFiles(OrbitL10n(.en)) }
    public static func uploadPhotos(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.uploadPhotos) }
    public static var uploadPhotos: String { uploadPhotos(OrbitL10n(.en)) }
    public static func uploadFolder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.uploadFolder) }
    public static var uploadFolder: String { uploadFolder(OrbitL10n(.en)) }

    // MARK: the composer's picker (frame 14, D21, D22)

    /// Where the drive is mounted for an agent (design §4.5): a picked file's path in a message starts here.
    public static let agentMount = "/home/orbit/Drive"

    public static func pickerTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.addFromDrive) }
    public static var pickerTitle: String { pickerTitle(OrbitL10n(.en)) }
    public static func pickerFoot(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.pickerFootIos) }
    public static var pickerFoot: String { pickerFoot(OrbitL10n(.en)) }
    public static func fromDrive(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.title) }
    public static var fromDrive: String { fromDrive(OrbitL10n(.en)) }

    /// "Add", "Add 1", "Add 3".
    public static func pickerAdd(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        count == 0 ? l10n.t(OrbitL10n.Drive.pickerAdd) : l10n.t(OrbitL10n.Drive.pickerAddCount, ["count": .number(count)])
    }

    /// A picked file's path for an agent: the mount, the folders opened below the root, the name.
    public static func agentPath(folders: [String], name: String) -> String {
        ([agentMount] + folders + [name]).joined(separator: "/")
    }

    /// A search result's path for an agent, from the entry's own path (`/a/b/name`).
    public static func agentPath(entryPath: String?, name: String) -> String {
        guard let entryPath, !entryPath.isEmpty else { return "\(agentMount)/\(name)" }
        return agentMount + (entryPath.hasPrefix("/") ? entryPath : "/" + entryPath)
    }

    /// The project's folder name at the drive's top (D22): no `/`, at most 60 characters (the web's
    /// `projectFolderName`).
    public static func projectFolderName(_ title: String) -> String {
        String(title.replacingOccurrences(of: "/", with: "-").trimmingCharacters(in: .whitespaces).prefix(60))
    }

    /// The session's project folder among the drive's top folders: its name, or its name with the short id suffix a
    /// clash adds; nil when there is none, and the picker opens on the root.
    public static func projectFolder(_ entries: [DriveEntry], projectID: String, title: String) -> DriveEntry? {
        let wanted = projectFolderName(title)
        let folders = entries.filter(\.isFolder)
        if let exact = folders.first(where: { $0.name == wanted }) { return exact }
        return folders.first { folder in
            folder.name.hasPrefix("\(wanted)-") && projectID.hasPrefix(String(folder.name.dropFirst(wanted.count + 1)))
        }
    }

    // MARK: a reply's link to a drive file (frame 15, D21)

    /// The entry id in an `orbit-document:<id>` link, or the `orbit-drive:<id>` stored transcripts still carry; nil for
    /// any other link (the web's `driveIdFromHref`).
    public static func linkedEntryID(_ href: String) -> String? {
        let trimmed = href.trimmingCharacters(in: .whitespaces)
        for prefix in ["orbit-document:", "orbit-drive:"] where trimmed.lowercased().hasPrefix(prefix) {
            let id = trimmed.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces)
                .split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
            return id.isEmpty ? nil : id
        }
        return nil
    }

    /// A Markdown link to a drive file in a paragraph: where it is, the entry it names and the words it shows.
    public struct LinkMatch: Equatable, Sendable {
        public let range: Range<String.Index>
        public let entryID: String
        public let label: String
    }

    private static let markdownLink = try! NSRegularExpression(pattern: #"(!?)\[([^\]\n]*)\]\(([^)\s]+)[^)]*\)"#)

    /// Every `[label](orbit-document:<id>)` (or `orbit-drive:`) link in a paragraph, in order: a reply draws each as
    /// the file it names (frame 15). Image syntax and other links are left as they are.
    public static func linkMatches(in text: String) -> [LinkMatch] {
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return markdownLink.matches(in: text, range: range).compactMap { match in
            guard let whole = Range(match.range(at: 0), in: text),
                  let bang = Range(match.range(at: 1), in: text), text[bang].isEmpty,
                  let label = Range(match.range(at: 2), in: text),
                  let href = Range(match.range(at: 3), in: text),
                  let id = linkedEntryID(String(text[href])) else { return nil }
            return LinkMatch(range: whole, entryID: id, label: String(text[label]).trimmingCharacters(in: .whitespaces))
        }
    }

    /// The folder a linked file sits in: "Drive › Orbit UI migration".
    public static func cardTrail(_ path: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let parts = (path ?? "").split(separator: "/").map(String.init)
        return trail([l10n.t(OrbitL10n.Drive.title)] + parts.dropLast())
    }

    /// A linked file's second line: "Drive › Orbit UI migration · 1.2 MB"; a folder's trail alone.
    public static func cardLine(_ entry: DriveEntry, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        entry.isFolder ? cardTrail(entry.path, l10n: l10n) : "\(cardTrail(entry.path, l10n: l10n)) · \(formatSize(entry.sizeBytes))"
    }

    /// What a link to a file that has gone says instead of breaking.
    public static func cardGone(trashed: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(trashed ? OrbitL10n.Drive.cardGoneTrashed : OrbitL10n.Drive.cardGoneDeleted)
    }
}
