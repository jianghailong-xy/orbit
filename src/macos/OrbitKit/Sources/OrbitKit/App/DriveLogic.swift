import Foundation

/// How the Drive page reads (board docs/mocks/drive, 03-mac with 01-ios for what the Mac board does not draw):
/// the switch, sizes and dates, who wrote a file, which preview a file gets, Trash's groups, Storage's rows, and the
/// uploads popover's lines. Mirrors the web's src/web/src/lib/drive.ts, driveSwitch.ts, the upload tray and
/// Trash (src/web/src/components/drive). Shared by the Mac and the phone; every sentence is here so both say it
/// the same way.
public enum DriveLogic {

    // MARK: the switch

    /// Whether the sidebar has a Drive row. `read` is the capabilities read once it has finished: nil while it has
    /// not. A server from before the switch omits `documents`, and a failed read (`.failure`) says nothing: both read as
    /// on. Only a server that says `documents.enabled == false` hides it. Until the read finishes the row stays out,
    /// rather than flashing in and out.
    public static func shown(_ read: Result<ServerCapabilities?, Error>?) -> Bool {
        guard let read else { return false }
        switch read {
        case .success(let capabilities): return capabilities?.documents?.enabled != false
        case .failure: return true
        }
    }

    // MARK: words

    private static let en = OrbitL10n(.en)

    public static func title(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.title) }
    public static var title: String { title(OrbitL10n(.en)) }
    public static func trash(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.trash) }
    public static var trash: String { trash(OrbitL10n(.en)) }
    public static func storage(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.storage) }
    public static var storage: String { storage(OrbitL10n(.en)) }
    /// Rule 6: an agent wrote it and its session could not be checked — no link, since there is none to follow.
    public static func uncheckedAgent(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.uncheckedAgent) }
    public static var uncheckedAgent: String { uncheckedAgent(OrbitL10n(.en)) }
    public static func you(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.you) }
    public static var you: String { you(OrbitL10n(.en)) }

    /// "1 item", "18 items".
    public static func items(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.itemCount, ["count": .number(n), "formatted": .text(l10n.formatNumber(Double(n)))])
    }

    /// "1 file", "30 files".
    public static func files(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.fileCount, ["count": .number(n), "formatted": .text(l10n.formatNumber(Double(n)))])
    }

    /// "1 folder", "3 folders".
    public static func folders(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.folderCount, ["count": .number(n), "formatted": .text(l10n.formatNumber(Double(n)))])
    }

    // MARK: sizes and dates

    private static let units = ["B", "KB", "MB", "GB", "TB"]

    /// "1.2 MB", "18 KB", "212 MB", "3 KB": counted in thousands, one decimal under ten, none above (the web's
    /// `formatSize`).
    public static func formatSize(_ bytes: Int) -> String {
        var value = Double(bytes)
        var unit = 0
        while value >= 1000 && unit < units.count - 1 {
            value /= 1000
            unit += 1
        }
        if unit == 0 { return "\(bytes) B" }
        if value < 10 {
            let tenths = (value * 10).rounded() / 10
            if tenths >= 10 { return "10 \(units[unit])" }
            let text = String(format: "%.1f", tenths)
            return "\(text.hasSuffix(".0") ? String(text.dropLast(2)) : text) \(units[unit])"
        }
        return "\(Int(value.rounded())) \(units[unit])"
    }

    /// A transfer's speed: "12 MB/s".
    public static func rate(_ bytesPerSecond: Double) -> String { "\(formatSize(Int(bytesPerSecond)))/s" }

    /// "under a minute left", "about 2 min left".
    public static func timeLeft(bytesLeft: Int, rate: Double?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let rate, rate > 0 else { return nil }
        let seconds = Double(max(0, bytesLeft)) / rate
        if seconds < 60 { return l10n.t(OrbitL10n.Drive.timeLeftUnderMinute) }
        return l10n.t(OrbitL10n.Drive.timeLeftMinutes, ["minutes": .number(Int((seconds / 60).rounded()))])
    }

    /// An ISO-8601 time as the server writes it, with or without fractional seconds.
    public static func date(_ iso: String) -> Date? {
        RelativeTime.parse(iso)
    }

    private static func formatDay(_ date: Date, sameYear: Bool, calendar: Calendar, l10n: OrbitL10n) -> String {
        l10n.formatDate(date, template: sameYear ? "MMMd" : "yMMMd", timeZone: calendar.timeZone)
    }

    private enum Day { case today, yesterday, thisYear, earlier }

    private static func day(_ at: Date, now: Date, calendar: Calendar) -> Day {
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: at),
                                           to: calendar.startOfDay(for: now)).day ?? 0
        if days == 0 { return .today }
        if days == 1 { return .yesterday }
        return calendar.component(.year, from: at) == calendar.component(.year, from: now) ? .thisYear : .earlier
    }

    /// The Modified column: "14:02" today, "Yesterday", "Nov 16" this year, "Nov 16, 2025" before.
    public static func formatWhen(_ iso: String, now: Date = Date(), calendar: Calendar = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let at = date(iso) else { return "" }
        switch day(at, now: now, calendar: calendar) {
        case .today: return l10n.formatDate(at, template: "Hm", timeZone: calendar.timeZone)
        case .yesterday: return l10n.t(OrbitL10n.Drive.yesterday)
        case .thisYear: return formatDay(at, sameYear: true, calendar: calendar, l10n: l10n)
        case .earlier: return formatDay(at, sameYear: false, calendar: calendar, l10n: l10n)
        }
    }

    /// The inspector's Last written and a Trash group's time: "Today 14:02", "Yesterday 09:12", "Nov 16",
    /// "Nov 16, 2025".
    public static func formatWhenLong(_ iso: String, now: Date = Date(), calendar: Calendar = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let at = date(iso) else { return "" }
        switch day(at, now: now, calendar: calendar) {
        case .today: return l10n.t(OrbitL10n.Drive.todayAt, ["time": .text(l10n.formatDate(at, template: "Hm", timeZone: calendar.timeZone))])
        case .yesterday: return l10n.t(OrbitL10n.Drive.yesterdayAt, ["time": .text(l10n.formatDate(at, template: "Hm", timeZone: calendar.timeZone))])
        case .thisYear: return formatDay(at, sameYear: true, calendar: calendar, l10n: l10n)
        case .earlier: return formatDay(at, sameYear: false, calendar: calendar, l10n: l10n)
        }
    }

    // MARK: a folder

    /// Folders first, then files, each by name as Finder orders them ("file2" before "file10").
    public static func sorted(_ entries: [DriveEntry]) -> [DriveEntry] {
        entries.sorted { a, b in
            if a.isFolder != b.isFolder { return a.isFolder }
            let order = a.name.localizedStandardCompare(b.name)
            return order == .orderedSame ? a.id < b.id : order == .orderedAscending
        }
    }

    /// A folder's name in the window's title: the drive's root is "Drive".
    public static func folderTitle(_ folder: DriveEntry?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let folder, folder.parentId != nil else { return l10n.t(OrbitL10n.Drive.title) }
        return folder.name
    }

    /// One part of the page title's path, "Drive / Video / MP4" (board drive-mac-web-list ③).
    public struct TitleCrumb: Equatable, Sendable {
        public enum Target: Equatable, Sendable {
            /// Opens the drive's root: "Drive".
            case root
            /// Opens the folder above the one on show.
            case parent
            /// Grey words that open nothing: the folders further up, the "…" of a short title, and the folder on show.
            case none
        }

        public let text: String
        public let target: Target
        /// The folder on show: drawn in the title's own colour, the others grey.
        public let current: Bool

        public init(text: String, target: Target, current: Bool) {
            self.text = text
            self.target = target
            self.current = current
        }
    }

    /// The web's title (DrivePage.tsx `crumbs`): "Drive" at the root; inside, "Drive" and each folder down to the one
    /// on show. Only "Drive" and the folder one up open, as there; the one up is "Drive" itself just under the root.
    /// `path` is the folder's own, `/a/b` (nil or `/` for the root).
    public static func titleCrumbs(_ path: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> [TitleCrumb] {
        let rootName = l10n.t(OrbitL10n.Drive.title)
        let names = (path ?? "").split(separator: "/").map(String.init)
        guard !names.isEmpty else { return [TitleCrumb(text: rootName, target: .none, current: true)] }
        var crumbs = [TitleCrumb(text: rootName, target: .root, current: false)]
        for (i, name) in names.enumerated() {
            let last = i == names.count - 1
            crumbs.append(TitleCrumb(text: name, target: !last && i == names.count - 2 ? .parent : .none, current: last))
        }
        return crumbs
    }

    /// The title where the whole path does not fit: "Drive / … / parent / here", the folders between gone.
    public static func shortTitleCrumbs(_ crumbs: [TitleCrumb]) -> [TitleCrumb] {
        guard crumbs.count > 3 else { return crumbs }
        return [crumbs[0], TitleCrumb(text: "…", target: .none, current: false)] + crumbs.suffix(2)
    }

    /// "Orbit UI migration": the folder a path ends in; the drive's root (`/`) is "Drive".
    public static func folderLabel(_ path: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        path.split(separator: "/").last.map(String.init) ?? l10n.t(OrbitL10n.Drive.title)
    }

    /// A search result's folder: "Drive", "Drive/a/b".
    public static func searchFolder(_ folderPath: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let rootName = l10n.t(OrbitL10n.Drive.title)
        guard let folderPath, folderPath != "/", !folderPath.isEmpty else { return rootName }
        return rootName + (folderPath.hasPrefix("/") ? folderPath : "/" + folderPath)
    }

    /// The Size column: a file's size, and a folder's count once it is known (the board's "9 items"), else "—".
    public static func sizeColumn(_ entry: DriveEntry, folderCount: Int? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if entry.isFile { return formatSize(entry.sizeBytes) }
        return folderCount.map { items($0, l10n: l10n) } ?? "—"
    }

    // MARK: who wrote it (§3.6, rule 6)

    /// Who last wrote a file: "You"; "Agent in <session title>" where the session was checked (the row links to it);
    /// otherwise "An agent on Orbit Cloud". `sessionTitle` is the session's title once read, nil before.
    public static func writerText(_ writer: DriveWriter, sessionTitle: String? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if writer.isOwner { return l10n.t(OrbitL10n.Drive.you) }
        guard writer.sessionId != nil else { return l10n.t(OrbitL10n.Drive.uncheckedAgent) }
        let title = sessionTitle.flatMap(firstLine)
        return title.map { l10n.t(OrbitL10n.Drive.agentInSession, ["title": .text($0)]) } ?? l10n.t(OrbitL10n.Drive.agentInASession)
    }

    /// The list's Last written by cell, as the web's (`DriveWriterName glyph`): "You"; an agent glyph and the session's
    /// title where the session was checked (the cell opens it), "a session" before the title is read; otherwise "An agent
    /// on Orbit Cloud".
    public static func writerCell(_ writer: DriveWriter, sessionTitle: String? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> (agentGlyph: Bool, text: String) {
        if writer.isOwner { return (false, l10n.t(OrbitL10n.Drive.you)) }
        guard writer.sessionId != nil else { return (false, l10n.t(OrbitL10n.Drive.uncheckedAgent)) }
        return (true, sessionTitle.flatMap(firstLine) ?? l10n.t(OrbitL10n.Drive.aSession))
    }

    /// The folder tree's width in a Drive pane this wide: the web's 220 pane, its 196 where the window is 1500 or
    /// narrower, and none where the list would fall under its own minimum (the web drops the tree at 960). A
    /// pane of about 530 is too narrow for a tree and the list's Name, Size, Modified and buttons.
    public static func treeWidth(paneWidth: Double) -> Double {
        if paneWidth >= 760 { return 220 }
        if paneWidth >= 600 { return 196 }
        return 0
    }

    /// Below this list width the Last written by column goes first, as the web's `@container (max-width: 687px)` plus
    /// the Mac table's gaps between columns (about 17 each): at 688 it left Name at its minimum.
    public static let writerColumnMinListWidth: Double = 780

    /// Whether the list shows Last written by: not in a search (its Folder column stands there),
    /// and not in a list too narrow for it.
    public static func showsWriterColumn(listWidth: Double, searching: Bool) -> Bool {
        !searching && listWidth >= writerColumnMinListWidth
    }

    /// What the Modified column reads, as the web's: when it was last written, else the entry's mtime.
    public static func modifiedAt(_ entry: DriveEntry) -> String {
        entry.lastWriter.at ?? entry.mtime
    }

    /// The session a writer's name opens, or nil where there is none to follow.
    public static func writerSession(_ writer: DriveWriter) -> String? {
        writer.isOwner ? nil : writer.sessionId
    }

    /// A session title's first line, trimmed; nil when that leaves nothing.
    public static func firstLine(_ title: String) -> String? {
        let line = title.split(separator: "\n", omittingEmptySubsequences: false).first.map(String.init) ?? ""
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty ? nil : trimmed
    }

    // MARK: previews

    public enum Preview: Equatable, Sendable {
        case picture
        case markdown
        case html
        case text
        case pdf
        /// A video, streamed from a play link (board drive-video-player 02); one Apple's player can't open says so.
        case video
        /// Nothing to draw: the file's icon stands in.
        case none
    }

    /// A Markdown, text or code preview reads at most this much of the file.
    public static let textPreviewBytes = 1024 * 1024
    /// A picture or PDF preview is read whole up to this size; a bigger one is downloaded rather than drawn.
    public static let picturePreviewBytes = 30 * 1024 * 1024
    /// A row draws a picture's own thumbnail up to this size, as Android does; a bigger one keeps its icon.
    public static let thumbnailBytes = 6 * 1024 * 1024

    /// Whether a row draws the file's own thumbnail instead of its icon (board frames 3 and 11); `size` is an earlier
    /// version's, when the row draws that version.
    public static func thumbnailed(_ entry: DriveEntry, size: Int? = nil) -> Bool {
        entry.isFile && pictures.contains(ext(entry.name)) && (size ?? entry.sizeBytes) <= thumbnailBytes
    }

    private static func ext(_ name: String) -> String {
        guard let dot = name.lastIndex(of: "."), dot > name.startIndex else { return "" }
        return name[name.index(after: dot)...].lowercased()
    }

    private static let pictures: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "tif", "tiff", "bmp", "ico"]
    private static let videos: Set<String> = ["mp4", "m4v", "mov", "webm", "mkv"]
    /// The videos AVPlayer opens. It reads no WebM or Matroska, so those show the card at once rather than fail mid-load
    /// (board drive-video-player 02, Q1 A).
    private static let applePlays: Set<String> = ["mp4", "m4v", "mov"]

    /// Whether this file is a video: a click opens it in the full-window viewer (board drive-mac-video-play, Q2 A).
    public static func isVideo(_ name: String) -> Bool { videos.contains(ext(name)) }

    /// A video in Drive named by its mounted path in a sent user message (`/home/orbit/Drive/…`, `~/Drive/…`, or
    /// `/run/orbit-drive/drive/…`), which the bubble plays above the words like an attached video.
    public struct SentVideo: Identifiable, Equatable, Sendable {
        public let path: String
        public let name: String
        public var id: String { path }

        public init(path: String, name: String) {
            self.path = path
            self.name = name
        }
    }

    private static let sentVideoPrefixes = ["/home/orbit/Drive/", "~/Drive/", "/run/orbit-drive/drive/"]
    private static let sentVideoExts: Set<String> = ["mp4", "m4v", "mov", "webm", "mkv", "3gp"]

    /// Extracts Drive video paths from a user turn's text and strips any trailing ones (`ConsoleModel.withDriveVideoPaths`)
    /// from the displayed bubble prose so sent Drive videos render as video players above the bubble rather than raw paths.
    public static func sentVideos(in text: String) -> (videos: [SentVideo], text: String) {
        if text.drop(while: \.isWhitespace).hasPrefix("!") { return ([], text) }
        var videos: [SentVideo] = []
        var seen: Set<String> = []
        var spans: [Range<String.Index>] = []
        var inFence = false
        var lineStart = text.startIndex
        while lineStart < text.endIndex {
            var lineEnd = lineStart
            while lineEnd < text.endIndex, text[lineEnd] != "\n", text[lineEnd] != "\r" {
                lineEnd = text.index(after: lineEnd)
            }
            let trimmed = text[lineStart..<lineEnd].drop(while: { $0 == " " || $0 == "\t" })
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                inFence.toggle()
            } else if !inFence {
                var pos = lineStart
                while pos < lineEnd {
                    let atBoundary = pos == lineStart || text[text.index(before: pos)].isWhitespace
                    if atBoundary, let prefix = sentVideoPrefixes.first(where: { text[pos..<lineEnd].hasPrefix($0) }) {
                        let bodyStart = text.index(pos, offsetBy: prefix.count)
                        var limit = lineEnd
                        if let backtick = text[bodyStart..<limit].firstIndex(of: "`") {
                            limit = backtick
                        }
                        for nextPrefix in sentVideoPrefixes {
                            if let nextRange = text.range(of: nextPrefix, range: bodyStart..<limit),
                               nextRange.lowerBound < limit {
                                limit = nextRange.lowerBound
                            }
                        }
                        var matchedEnd: String.Index? = nil
                        var search = bodyStart
                        while search < limit, let dot = text[search..<limit].firstIndex(of: ".") {
                            let afterDot = text.index(after: dot)
                            var extEnd = afterDot
                            while extEnd < limit, !text[extEnd].isWhitespace {
                                extEnd = text.index(after: extEnd)
                            }
                            let candidateExt = text[afterDot..<extEnd].lowercased()
                            if !candidateExt.isEmpty, sentVideoExts.contains(candidateExt),
                               extEnd == lineEnd || text[extEnd].isWhitespace {
                                let rawRel = String(text[bodyStart..<extEnd])
                                let parts = rawRel.split(separator: "/", omittingEmptySubsequences: false)
                                if !parts.isEmpty, parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }),
                                   let base = parts.last {
                                    let drivePath = "/" + parts.joined(separator: "/")
                                    if seen.insert(drivePath).inserted {
                                        videos.append(SentVideo(path: drivePath, name: String(base)))
                                    }
                                    spans.append(pos..<extEnd)
                                    matchedEnd = extEnd
                                    break
                                }
                            }
                            search = afterDot
                        }
                        pos = matchedEnd ?? bodyStart
                        continue
                    }
                    pos = text.index(after: pos)
                }
            }
            lineStart = lineEnd
            while lineStart < text.endIndex, text[lineStart] == "\n" || text[lineStart] == "\r" {
                lineStart = text.index(after: lineStart)
            }
        }
        guard !spans.isEmpty else { return ([], text) }
        var cut = text.endIndex
        var trimmedEnd = cut
        while trimmedEnd > text.startIndex {
            let prev = text.index(before: trimmedEnd)
            guard text[prev].isWhitespace else { break }
            trimmedEnd = prev
        }
        while let last = spans.last, last.upperBound == trimmedEnd {
            spans.removeLast()
            cut = last.lowerBound
            while cut > text.startIndex {
                let prev = text.index(before: cut)
                guard text[prev].isWhitespace else { break }
                cut = prev
            }
            trimmedEnd = cut
        }
        return (videos, String(text[..<cut]))
    }

    /// The viewer's run, as the web's: the folder's files in the list's order, which the counter counts and ‹ › step
    /// through. One with no preview, or too large to draw, says so in the viewer.
    public static func viewerFiles(_ rows: [DriveEntry]) -> [DriveEntry] {
        rows.filter(\.isFile)
    }

    /// Whether Drive can show this kind of file at all, whatever its size, as the web's `hasPreview`.
    public static func hasPreview(_ name: String) -> Bool { preview(name: name, size: 0) != .none }

    /// What the viewer says of a file with no preview, as the web's `NoPreviewPage`.
    public static func noPreviewLine(_ entry: DriveEntry, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.viewerNoPreviewLine, ["size": .text(formatSize(entry.sizeBytes))])
    }

    /// The viewer's counter, as the web's: "3 / 6".
    public static func viewerCounter(index: Int, total: Int) -> String { "\(index + 1) / \(total)" }

    /// The line under the viewer's title, as the web's: size · who last wrote it · when.
    public static func viewerMeta(_ entry: DriveEntry, writer: String, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        [formatSize(entry.sizeBytes), writer, formatWhen(modifiedAt(entry), now: now, l10n: l10n)].joined(separator: " · ")
    }

    /// Whether Apple's player opens this video at all; one that can't shows "can't play this video" with Open in….
    public static func playsHere(_ name: String) -> Bool { applePlays.contains(ext(name)) }

    /// The "can't play" card's words, for "iPhone", "iPad" or "This Mac".
    public static func videoUnplayable(on device: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.videoUnplayableDevice, ["device": .text(device)])
    }
    public static func videoUnplayableNote(_ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let kind = ext(name) == "webm" ? (l10n.language == .en ? "a WebM" : "WebM") : (l10n.language == .en ? "an .\(ext(name))" : ".\(ext(name))")
        return l10n.t(OrbitL10n.Drive.videoUnplayableDeviceNote, ["kind": .text(kind)])
    }
    public static func videoFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.videoFailed) }
    public static var videoFailed: String { videoFailed(OrbitL10n(.en)) }
    public static func videoFailedNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.videoFailedAppNote) }
    public static var videoFailedNote: String { videoFailedNote(OrbitL10n(.en)) }
    public static func openIn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.openIn) }
    public static var openIn: String { openIn(OrbitL10n(.en)) }
    public static func tryAgain(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.tryAgain) }
    public static var tryAgain: String { tryAgain(OrbitL10n(.en)) }
    public static func downloadSized(_ size: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.downloadSized, ["size": .text(formatSize(size))])
    }
    private static let texts: Set<String> = Set(
        ("txt text log csv tsv json jsonl ndjson yaml yml toml ini cfg conf env properties xml sql sh bash zsh ps1 " +
         "py rb go rs ts tsx js jsx mjs cjs css scss less swift kt kts java c h cc cpp hpp cs php lua r pl " +
         "diff patch gitignore dockerfile makefile graphql proto tex rst srt vtt").split(separator: " ").map(String.init))

    /// Which preview a file gets, by its name and size (the store answers every file as bytes).
    public static func preview(name: String, size: Int) -> Preview {
        let e = ext(name)
        if pictures.contains(e) { return size <= picturePreviewBytes ? .picture : .none }
        if videos.contains(e) { return .video }
        if e == "pdf" { return size <= picturePreviewBytes ? .pdf : .none }
        if e == "md" || e == "markdown" { return .markdown }
        if e == "html" || e == "htm" { return .html }
        if texts.contains(e) || texts.contains(name.lowercased()) { return .text }
        return .none
    }

    /// The words a text preview shows: a whole JSON file laid out one value per line, indented two spaces, its keys in
    /// their own order (a minified file is otherwise one line too wide to read); any other text, or JSON that doesn't
    /// parse (one cut at the preview's limit), as it is written.
    public static func previewText(name: String, data: Data) -> String {
        let text = String(decoding: data, as: UTF8.self)
        guard ext(name) == "json", (try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)) != nil
        else { return text }
        return indentedJSON(text)
    }

    /// Re-lays valid JSON out: whitespace outside strings is dropped and newlines and indents put back; strings,
    /// numbers and key order stay exactly as written. An empty object or array stays `{}` / `[]`.
    static func indentedJSON(_ text: String) -> String {
        let chars = Array(text.unicodeScalars)
        var out = String.UnicodeScalarView()
        var depth = 0
        var inString = false
        var escaped = false
        func newline() {
            out.append("\n")
            for _ in 0..<(depth * 2) { out.append(" ") }
        }
        var i = 0
        while i < chars.count {
            let c = chars[i]
            i += 1
            if inString {
                out.append(c)
                if escaped { escaped = false } else if c == "\\" { escaped = true } else if c == "\"" { inString = false }
                continue
            }
            switch c {
            case " ", "\t", "\n", "\r":
                continue
            case "\"":
                inString = true
                out.append(c)
            case "{", "[":
                out.append(c)
                var j = i
                while j < chars.count, " \t\n\r".unicodeScalars.contains(chars[j]) { j += 1 }
                if j < chars.count, chars[j] == (c == "{" ? "}" : "]") {
                    out.append(chars[j])
                    i = j + 1
                } else {
                    depth += 1
                    newline()
                }
            case "}", "]":
                depth -= 1
                newline()
                out.append(c)
            case ",":
                out.append(c)
                newline()
            case ":":
                out.append(":")
                out.append(" ")
            default:
                out.append(c)
            }
        }
        return String(out)
    }

    /// How many bytes a preview reads: all of a picture or PDF, the start of a text.
    public static func previewBytes(_ preview: Preview, size: Int) -> Int? {
        switch preview {
        case .markdown, .html, .text: return size > textPreviewBytes ? textPreviewBytes : nil
        default: return nil
        }
    }

    /// The SF Symbol a row draws for an entry.
    public static func systemImage(_ entry: DriveEntry) -> String {
        if entry.isFolder { return "folder.fill" }
        switch preview(name: entry.name, size: 0) {
        case .picture: return "photo"
        case .markdown, .text: return "doc.text"
        case .html: return "globe"
        case .pdf: return "doc.richtext"
        case .video: return "film"
        case .none:
            let e = ext(entry.name)
            if ["zip", "gz", "tgz", "tar", "7z", "rar"].contains(e) { return "doc.zipper" }
            if ["mov", "mp4", "m4v", "webm", "avi"].contains(e) { return "film" }
            if ["mp3", "wav", "m4a", "aac", "flac"].contains(e) { return "waveform" }
            return "doc"
        }
    }

    // MARK: a file's share and versions

    /// The Shared row: the link pins this version, or an earlier one.
    public static func sharedLine(_ link: DriveShareLink, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(link.root.pinnedIsCurrent ? OrbitL10n.Drive.sharedThisVersion : OrbitL10n.Drive.sharedEarlierVersion)
    }

    public static func restoredAsCurrent(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.restoredAsCurrent) }
    public static var restoredAsCurrent: String { restoredAsCurrent(OrbitL10n(.en)) }
    public static func restoredAsCopy(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.restoredAsCopy) }
    public static var restoredAsCopy: String { restoredAsCopy(OrbitL10n(.en)) }

    // MARK: rename, new folder, move

    public static func newFolderName(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.newFolder) }
    public static var newFolderName: String { newFolderName(OrbitL10n(.en)) }

    /// A name the server will take: not empty, no slash, not "." or "..". Nil when it is fine, else why not.
    public static func nameProblem(_ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return l10n.t(OrbitL10n.Drive.nameEmpty) }
        if trimmed.contains("/") { return l10n.t(OrbitL10n.Drive.nameSlash) }
        if trimmed == "." || trimmed == ".." { return l10n.t(OrbitL10n.Drive.nameSystem) }
        return nil
    }

    /// Whether `entry` may go into `folderID`: not into itself, not where it already is, and not into a folder under
    /// it (`ancestorsOfTarget` are the target's folders from the root down, as ids).
    public static func canMove(_ entry: DriveEntry, into folderID: String, ancestorsOfTarget: [String]) -> Bool {
        if entry.id == folderID || entry.parentId == folderID { return false }
        if entry.isFolder && ancestorsOfTarget.contains(entry.id) { return false }
        return true
    }

    /// The toast after a move.
    public static func moved(_ name: String, to folder: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.movedNameTo, ["name": .text(name), "folder": .text(folder)])
    }

    public static func movedToTrash(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.movedToTrash) }
    public static var movedToTrash: String { movedToTrash(OrbitL10n(.en)) }

    // MARK: share (D18, §9)

    /// "an AWS access key id" → "An AWS access key id".
    public static func shapeLabel(_ kind: String) -> String {
        kind.prefix(1).uppercased() + kind.dropFirst()
    }

    public static func shareTitle(_ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.shareDialogTitleQuestion, ["name": .text(name)])
    }
    public static func shareDescription(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.shareDescription) }
    public static var shareDescription: String { shareDescription(OrbitL10n(.en)) }
    public static func shareVersionNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.shareVersionNote) }
    public static var shareVersionNote: String { shareVersionNote(OrbitL10n(.en)) }
    public static func secretsHeading(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.shareSecretsHeading) }
    public static var secretsHeading: String { secretsHeading(OrbitL10n(.en)) }
    public static func secretsFoot(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.shareSecretsFoot) }
    public static var secretsFoot: String { secretsFoot(OrbitL10n(.en)) }
    public static func shareAnyway(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.shareAnywayTitleCase) }
    public static var shareAnyway: String { shareAnyway(OrbitL10n(.en)) }
    public static func checking(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.shareChecking) }
    public static var checking: String { checking(OrbitL10n(.en)) }
    public static func making(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.shareMaking) }
    public static var making: String { making(OrbitL10n(.en)) }
    public static func stopSharing(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.stopSharingTitleCase) }
    public static var stopSharing: String { stopSharing(OrbitL10n(.en)) }
    public static func copyLink(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.copyLink) }
    public static var copyLink: String { copyLink(OrbitL10n(.en)) }
    public static func linkCopied(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.linkCopied) }
    public static var linkCopied: String { linkCopied(OrbitL10n(.en)) }

    /// Said whenever the scan stopped before the end of the file (25 MiB or 20 s).
    public static func partialNote(_ checkedBytes: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.sharePartialNote, ["size": .text(formatSize(checkedBytes))])
    }

    /// `<baseURL>/s/<token>`, the address a visitor opens.
    public static func publicURL(_ link: DriveShareLink, base: URL) -> URL {
        base.appendingPathComponent("s").appendingPathComponent(link.token)
    }

    // MARK: Trash (D6, D11, D17, rule 3)

    /// A group's heading: the folder it was deleted from.
    public static func groupTitle(_ group: DriveTrashGroup, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        folderLabel(group.folderPath, l10n: l10n)
    }

    /// The line under a group's heading: "Today 14:20 · an agent on Orbit Cloud · 18 items", "Today 09:12 · earlier
    /// version". `writer` is the actor's name as `writerText` says it.
    public static func groupSubtitle(_ group: DriveTrashGroup, writer: String, now: Date = Date(),
                                     calendar: Calendar = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let when = formatWhenLong(group.createdAt, now: now, calendar: calendar, l10n: l10n)
        if group.version != nil { return "\(when) · \(l10n.t(OrbitL10n.Drive.earlierVersionLower))" }
        let who = writer == l10n.t(OrbitL10n.Drive.you) ? l10n.t(OrbitL10n.Drive.youLower)
            : writer == l10n.t(OrbitL10n.Drive.uncheckedAgent) ? l10n.t(OrbitL10n.Drive.uncheckedAgentLower)
            : writer
        return "\(when) · \(who) · \(items(group.itemCount, l10n: l10n))"
    }

    /// The Trash header: "23 items · 2.6 GB".
    public static func trashSummary(_ groups: [DriveTrashGroup], size: (Int) -> String = formatSize, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let count = groups.reduce(0) { $0 + $1.itemCount }
        let bytes = groups.reduce(0) { $0 + $1.sizeBytes }
        return "\(items(count, l10n: l10n)) · \(size(bytes))"
    }

    public static func trashEmpty(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.trashEmptyPeriod) }
    public static var trashEmpty: String { trashEmpty(OrbitL10n(.en)) }
    public static func trashFoot(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.trashFoot) }
    public static var trashFoot: String { trashFoot(OrbitL10n(.en)) }
    public static func endsAShareLink(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.endsAShareLink) }
    public static var endsAShareLink: String { endsAShareLink(OrbitL10n(.en)) }

    /// The question before deleting a group for good.
    public static func deleteForGoodMessage(_ group: DriveTrashGroup, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let what = group.version.map { l10n.t(OrbitL10n.Drive.deleteVersionMessage, ["name": .text($0.entry.name)]) }
            ?? l10n.t(OrbitL10n.Drive.deleteGroupMessage, [
                "items": .text(items(group.itemCount, l10n: l10n)),
                "folder": .text(folderLabel(group.folderPath, l10n: l10n)),
            ])
        return "\(what) \(l10n.t(OrbitL10n.Drive.cantBeUndone))"
    }

    /// The question before Empty Trash.
    public static func emptyTrashMessage(_ groups: [DriveTrashGroup], size: (Int) -> String = formatSize, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let count = groups.reduce(0) { $0 + $1.itemCount }
        let bytes = groups.reduce(0) { $0 + $1.sizeBytes }
        return l10n.t(OrbitL10n.Drive.emptyTrashMessage, [
            "items": .text(items(count, l10n: l10n)),
            "size": .text(size(bytes)),
        ])
    }

    /// The toast after a restore: "Restored 18 items" / "Restored brief.md", with where to.
    public static func restored(_ what: String, group: DriveTrashGroup, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.restoredWhatTo, [
            "what": .text(what),
            "folder": .text(folderLabel(group.folderPath, l10n: l10n)),
        ])
    }

    /// Whether deleting a group for good ends a file's link (§9). A shared file in Trash has a paused link;
    /// `trashGroupOf` says which group each such file went in.
    public static func groupEndsALink(_ group: DriveTrashGroup, links: [DriveShareLink],
                                      trashGroupOf: [String: String]) -> Bool {
        if let version = group.version {
            return links.contains { $0.root.id == version.entryId && !$0.root.pinnedIsCurrent }
        }
        return links.contains { link in
            trashGroupOf[link.root.id] == group.id || group.items.contains { $0.id == link.root.id }
        }
    }

    // MARK: Storage (D13, D19)

    /// Storage's sizes in binary units, as the web's Storage page writes them (`formatBinarySize`; docs/mocks/drive-account-quota/
    /// 02-storage, D1 A): "52.1 GiB", "50 GiB", "300 MiB": one decimal under 100, none above.
    public static func storageSize(_ bytes: Int) -> String {
        let units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"]
        var value = Double(bytes)
        var unit = 0
        while value >= 1024 && unit < units.count - 1 {
            value /= 1024
            unit += 1
        }
        if unit == 0 { return "\(bytes) B" }
        if value >= 100 { return "\(Int(value.rounded())) \(units[unit])" }
        let tenths = (value * 10).rounded()
        return tenths.truncatingRemainder(dividingBy: 10) == 0
            ? "\(Int(tenths / 10)) \(units[unit])"
            : "\(Int(tenths) / 10).\(Int(tenths) % 10) \(units[unit])"
    }

    /// The legend under the bar: "Files 10.9 GiB", "Trash 1.3 GiB", "Other 6.2 GiB". Older versions live in Trash.
    public static func storageLegend(_ usage: DriveUsage, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        [
            l10n.t(OrbitL10n.Settings.storageLegendFilesShort, ["size": .text(filesSize(usage))]),
            l10n.t(OrbitL10n.Settings.storageLegendTrash, ["size": .text(storageSize(usage.trashBytes))]),
        ]
    }

    /// When the Drive's figures cannot be read and there are none to keep showing.
    public static var storageReadFailed: String { OrbitL10n(.en).t(OrbitL10n.Settings.storageReadFailed) }
    public static var retry: String { OrbitL10n(.en).t(OrbitL10n.Common.retry) }

    /// What is said beside the total (docs/mocks/drive-usage-states): "Updating…" while the figure is `stale`,
    /// "as of 14:02" (with the day when it is not today) once it is over 10 minutes old, or when a refresh failed and
    /// it is being kept; both on one line; nil otherwise.
    public static func storageFreshness(_ usage: DriveUsage, now: Date, refreshFailed: Bool = false,
                                        calendar: Calendar = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        var parts: [String] = []
        if let asOf = usage.asOf, refreshFailed || now.timeIntervalSince(asOf) > 10 * 60 {
            let whenText: String
            let time = l10n.formatDate(asOf, template: "Hm", timeZone: calendar.timeZone)
            if calendar.isDate(asOf, inSameDayAs: now) {
                whenText = time
            } else {
                whenText = "\(l10n.formatDate(asOf, template: "MMMd", timeZone: calendar.timeZone)), \(time)"
            }
            parts.append(l10n.t(OrbitL10n.Settings.storageAsOf, ["when": .text(whenText)]))
        }
        if usage.stale == true { parts.append(l10n.t(OrbitL10n.Settings.storageUpdating)) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// What the drive's store says when it is nearly full, or nil.
    public static func storeWarning(_ usage: DriveUsage, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard usage.nearQuota == true, let used = usage.storeUsedBytes, let quota = usage.storeQuotaBytes, quota > 0 else {
            return nil
        }
        if used >= quota { return l10n.t(OrbitL10n.Settings.storageStoreFull) }
        return l10n.t(OrbitL10n.Settings.storageStoreNear, ["percent": .number(used * 100 / quota)])
    }

    /// The account's Drive against its quota (docs/mocks/drive-account-quota/02-storage): the figures, how full the bar is,
    /// and, from 90%, a tag and what happens. Blue below 90%, amber from 90%, red with Full at or past it, as the web's
    /// Drive gear and Storage page.
    public struct DriveQuotaState: Equatable, Sendable {
        public enum Level: String, Sendable { case under, near, full }
        public let level: Level
        /// How much of the bar is filled, 0 to 1.
        public let fraction: Double
        /// "52.1 GiB of 50 GiB".
        public let value: String
        /// "Full", "92%", or nil below 90%.
        public let tag: String?
        /// What happens and how to make room, from 90%.
        public let note: String?
    }

    /// The Drive's quota state, nil when the account has no Drive quota.
    public static func driveQuota(_ usage: DriveUsage, l10n: OrbitL10n = OrbitL10n(.en)) -> DriveQuotaState? {
        guard let limit = usage.quotaBytes, limit > 0 else { return nil }
        let percent = usage.driveBytes * 100 / limit
        let limitText = storageSize(limit)
        let value = storageSize(usage.driveBytes) + l10n.t(OrbitL10n.Settings.storageOfLimit, ["limit": .text(limitText)])
        if usage.driveBytes >= limit {
            return DriveQuotaState(level: .full, fraction: 1, value: value, tag: l10n.t(OrbitL10n.Settings.storageFull),
                note: l10n.t(OrbitL10n.Settings.storageNoteFull, ["limit": .text(limitText)]))
        }
        if percent >= 90 {
            let note = usage.trashBytes > 0
                ? l10n.t(OrbitL10n.Settings.storageNoteNearWithTrash, ["limit": .text(limitText), "trash": .text(storageSize(usage.trashBytes))])
                : l10n.t(OrbitL10n.Settings.storageNoteNear, ["limit": .text(limitText)])
            return DriveQuotaState(level: .near, fraction: Double(usage.driveBytes) / Double(limit), value: value, tag: "\(percent)%",
                note: note)
        }
        return DriveQuotaState(level: .under, fraction: Double(usage.driveBytes) / Double(limit), value: value, tag: nil, note: nil)
    }

    public static func drive(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.storageDrive) }
    public static var drive: String { drive(OrbitL10n(.en)) }
    public static var everythingElse: String { OrbitL10n(.en).t(OrbitL10n.Settings.storageEverythingElse) }

    // MARK: uploads popover (board 03-mac frame 4, 01-ios frames 16-18)

    /// What the toolbar ring and the popover's heading count: the owner's uploads and the agents' syncs together.
    public struct TrayTotals: Equatable, Sendable {
        public let count: Int
        public let finished: Int
        public let sentBytes: Int
        public let totalBytes: Int

        /// The ring's fill, 0…1.
        public var fraction: Double {
            if totalBytes > 0 { return min(1, Double(sentBytes) / Double(totalBytes)) }
            return count == 0 ? 0 : Double(finished) / Double(count)
        }

        public var allFinished: Bool { finished == count }
    }

    public static func trayTotals(_ uploads: [DriveUploadItem], _ syncs: [DriveSync],
                                  _ downloads: [DriveDownloadItem] = []) -> TrayTotals {
        TrayTotals(
            count: uploads.count + syncs.count + downloads.count,
            finished: uploads.filter { $0.state == .done }.count
                + syncs.filter { !$0.running }.count
                + downloads.filter { $0.state != .downloading }.count,
            sentBytes: uploads.reduce(0) { $0 + ($1.state == .done ? $1.size : $1.sentBytes) }
                + syncs.reduce(0) { $0 + $1.bytesSent }
                + downloads.reduce(0) { $0 + ($1.state == .done ? $1.totalBytes : $1.receivedBytes) },
            totalBytes: uploads.reduce(0) { $0 + $1.size }
                + syncs.reduce(0) { $0 + ($1.bytesTotal ?? 0) }
                + downloads.reduce(0) { $0 + $1.totalBytes })
    }

    /// The popover's heading: "Uploading 2 of 3 · 410 MB of 1.7 GB", "Downloading · 340 MB of 5.6 GB", or once all are
    /// in "Uploaded 3 files", "Downloaded 1 file", "Synced 1 folder", "Finished 3 of 3".
    public static func trayTitle(_ uploads: [DriveUploadItem], _ syncs: [DriveSync],
                                 _ downloads: [DriveDownloadItem] = [],
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let totals = trayTotals(uploads, syncs, downloads)
        if totals.allFinished {
            if downloads.isEmpty {
                if uploads.isEmpty { return l10n.t(OrbitL10n.Drive.traySyncedFolders, ["folders": .text(folders(syncs.count, l10n: l10n))]) }
                if syncs.isEmpty { return l10n.t(OrbitL10n.Drive.trayUploadedFiles, ["files": .text(files(totals.finished, l10n: l10n))]) }
            } else if uploads.isEmpty && syncs.isEmpty && downloads.allSatisfy({ $0.state == .done }) {
                return l10n.t(OrbitL10n.Drive.transferDoneCount, [
                    "went": .text(l10n.t(OrbitL10n.Drive.transferDownloaded)),
                    "files": .text(files(downloads.count, l10n: l10n)),
                ])
            }
            return l10n.t(OrbitL10n.Drive.trayFinishedOf, ["done": .number(totals.finished), "total": .number(totals.count)])
        }
        let position: String
        if uploads.isEmpty && syncs.isEmpty && !downloads.isEmpty {
            let going = l10n.t(OrbitL10n.Drive.transferDownloading)
            position = downloads.count == 1
                ? going
                : l10n.t(OrbitL10n.Drive.transferGoingOf, [
                    "going": .text(going),
                    "position": .text(l10n.formatNumber(Double(min(totals.finished + 1, totals.count)))),
                    "total": .text(l10n.formatNumber(Double(totals.count))),
                ])
        } else {
            position = l10n.t(OrbitL10n.Drive.trayUploadingOf, [
                "current": .number(min(totals.finished + 1, totals.count)),
                "total": .number(totals.count),
            ])
        }
        guard totals.totalBytes > 0 else { return position }
        let bytes = l10n.t(OrbitL10n.Drive.bytesOf, [
            "sent": .text(formatSize(totals.sentBytes)),
            "total": .text(formatSize(totals.totalBytes)),
        ])
        return "\(position) · \(bytes)"
    }

    /// The line under a download's bar in the transfer popover.
    public static func downloadStatus(_ download: DriveDownloadItem, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch download.state {
        case .downloading:
            guard download.totalBytes > 0 else {
                if download.receivedBytes > 0 {
                    return l10n.t(OrbitL10n.Drive.transferSoFar, ["sent": .text(formatSize(download.receivedBytes))])
                }
                return l10n.t(OrbitL10n.Drive.transferDownloading)
            }
            let sent = l10n.t(OrbitL10n.Drive.bytesOf, [
                "sent": .text(formatSize(download.receivedBytes)),
                "total": .text(formatSize(download.totalBytes)),
            ])
            let left = timeLeft(bytesLeft: max(0, download.totalBytes - download.receivedBytes), rate: download.rate, l10n: l10n)
            return [sent, download.rate.map(rate), left].compactMap { $0 }.joined(separator: " · ")
        case .failed:
            return download.error ?? l10n.t(OrbitL10n.Drive.transferCouldntDownload)
        case .done:
            let done = l10n.t(OrbitL10n.Drive.transferDownloaded)
            return download.totalBytes > 0 ? "\(done) · \(formatSize(download.totalBytes))" : done
        }
    }

    /// Label for a viewer Download button, reflecting live progress while downloading.
    public static func downloadButtonLabel(_ download: DriveDownloadItem?, sizeBytes: Int, sized: Bool,
                                           l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let download, download.state == .downloading {
            let lead = l10n.t(OrbitL10n.Drive.transferDownloading)
            if download.totalBytes > 0 && download.receivedBytes > 0 {
                return "\(lead) · \(download.percent)%"
            }
            return "\(lead)…"
        }
        return sized ? downloadSized(sizeBytes, l10n: l10n) : l10n.t(OrbitL10n.Drive.download)
    }

    public static func clearFinished(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.clearFinishedTitleCase) }
    public static var clearFinished: String { clearFinished(OrbitL10n(.en)) }

    /// Where an upload goes, after its arrow: the folder of a dropped folder's file, else the folder it was dropped on.
    public static func uploadDestination(_ upload: DriveUploadItem) -> String {
        if let relative = upload.relativePath, relative.contains("/") {
            return relative.split(separator: "/").dropLast().joined(separator: "/")
        }
        return upload.parentName
    }

    /// The line under an upload's bar: what it is doing.
    public static func uploadStatus(_ upload: DriveUploadItem, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let sent = l10n.t(OrbitL10n.Drive.bytesOf, [
            "sent": .text(formatSize(upload.sentBytes)),
            "total": .text(formatSize(upload.size)),
        ])
        switch upload.state {
        case .queued:
            return l10n.t(OrbitL10n.Drive.uploadStatusWaiting, ["size": .text(formatSize(upload.size))])
        case .uploading:
            return [sent, upload.rate.map(rate), timeLeft(bytesLeft: upload.size - upload.sentBytes, rate: upload.rate, l10n: l10n)]
                .compactMap { $0 }.joined(separator: " · ")
        case .paused:
            if upload.error != nil {
                return l10n.t(OrbitL10n.Drive.uploadStatusConnectionLostKept, [
                    "sent": .text(formatSize(upload.sentBytes)),
                    "total": .text(formatSize(upload.size)),
                ])
            }
            return l10n.t(OrbitL10n.Drive.uploadStatusPaused, ["percent": .number(upload.percent)])
        case .failed:
            return upload.error ?? l10n.t(OrbitL10n.Drive.uploadStatusFailed)
        case .done:
            return l10n.t(OrbitL10n.Drive.uploadStatusUploadedSize, ["size": .text(formatSize(upload.size))])
        }
    }

    /// A sync's row: "out/ → Reports/out".
    public static func syncTitle(_ sync: DriveSync) -> (source: String, destination: String) {
        ("\(sync.sourceName)/", String(sync.destPath.drop { $0 == "/" }))
    }

    public static func agentSync(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Drive.agentSync) }
    public static var agentSync: String { agentSync(OrbitL10n(.en)) }

    /// A sync's bar, 0…1; nil while it is still counting files.
    public static func syncFraction(_ sync: DriveSync) -> Double? {
        if sync.status == "CHECKING" { return nil }
        guard let total = sync.bytesTotal, total > 0 else { return 0 }
        return min(1, Double(sync.bytesSent) / Double(total))
    }

    /// Whether a sync ended with files it could not send, which its row marks and Details lists.
    public static func syncHasFailures(_ sync: DriveSync) -> Bool {
        sync.status == "FAILED" || (sync.status == "DONE" && sync.failedCount > 0)
    }

    /// The line under a sync's bar, or its whole outcome once it ended. `rate` is the bytes a second between the last
    /// two reads. A sync with failures ends in "Details…", which the row draws as a link after this text.
    public static func syncStatus(_ sync: DriveSync, rate: Double? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch sync.status {
        case "CHECKING":
            return l10n.t(OrbitL10n.Drive.syncChecking, ["seen": .text(l10n.formatNumber(Double(sync.filesSeen)))])
        case "UPLOADING":
            let left = sync.bytesTotal.flatMap { timeLeft(bytesLeft: $0 - sync.bytesSent, rate: rate, l10n: l10n) }
            let filesPart = l10n.t(OrbitL10n.Drive.syncFilesOf, [
                "done": .text(l10n.formatNumber(Double(sync.filesDone))),
                "total": .text(l10n.formatNumber(Double(sync.filesTotal ?? 0))),
            ])
            let bytesPart = l10n.t(OrbitL10n.Drive.bytesOf, [
                "sent": .text(formatSize(sync.bytesSent)),
                "total": .text(formatSize(sync.bytesTotal ?? 0)),
            ])
            return ["\(filesPart) · \(bytesPart)", rate.map(Self.rate), left].compactMap { $0 }.joined(separator: " · ")
        case "DONE":
            let trashed = sync.filesDeleted > 0
                ? " · " + l10n.t(OrbitL10n.Drive.syncMovedToTrash, ["count": .text(l10n.formatNumber(Double(sync.filesDeleted)))])
                : ""
            if sync.failedCount > 0 {
                let synced = l10n.t(OrbitL10n.Drive.syncSyncedFiles, ["files": .text(files(sync.filesDone, l10n: l10n))])
                let failed = l10n.t(OrbitL10n.Drive.syncFailedCount, ["count": .text(l10n.formatNumber(Double(sync.failedCount)))])
                return "\(synced) · \(failed)\(trashed)"
            }
            if sync.filesDone == 0 {
                return "\(l10n.t(OrbitL10n.Drive.syncAlreadyUpToDate)) · \(files(sync.filesSame, l10n: l10n))\(trashed)"
            }
            let synced = l10n.t(OrbitL10n.Drive.syncSyncedFiles, ["files": .text(files(sync.filesDone, l10n: l10n))])
            return "\(synced) · \(formatSize(sync.bytesSent))\(trashed)"
        case "FAILED":
            return sync.error ?? l10n.t(OrbitL10n.Drive.syncCouldntSync)
        case "STOPPED":
            return l10n.t(OrbitL10n.Drive.syncStoppedSummary, [
                "done": .text(l10n.formatNumber(Double(sync.filesDone))),
                "total": .text(sync.filesTotal.map { l10n.formatNumber(Double($0)) } ?? "?"),
            ])
        default:
            return sync.status.capitalized
        }
    }

    /// The bytes a second between two reads of the same sync; between two reads that moved nothing the last rate stands.
    public static func syncRate(previous: DriveSync?, previousRate: Double?, now: DriveSync) -> Double? {
        guard now.running, let previous, let was = date(previous.updatedAt), let at = date(now.updatedAt) else { return nil }
        let seconds = at.timeIntervalSince(was)
        if seconds > 0 && now.bytesSent > previous.bytesSent { return Double(now.bytesSent - previous.bytesSent) / seconds }
        return seconds <= 0 ? previousRate : nil
    }

    /// The Details sheet's heading and summary for a sync's failures.
    public static func syncDetailsTitle(_ sync: DriveSync) -> String { "\(sync.sourceName)/ → \(sync.destPath)" }

    public static func syncDetailsSummary(_ sync: DriveSync, now: Date = Date(), calendar: Calendar = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let at = l10n.formatDate(date(sync.endedAt ?? sync.updatedAt) ?? now, template: "Hm", timeZone: calendar.timeZone)
        var text: String
        if let session = sync.session {
            text = l10n.t(OrbitL10n.Drive.syncDetailsFromSession, [
                "files": .text(files(sync.filesDone, l10n: l10n)),
                "session": .text(session.title),
                "time": .text(at),
            ])
        } else {
            text = l10n.t(OrbitL10n.Drive.syncDetailsBase, [
                "files": .text(files(sync.filesDone, l10n: l10n)),
                "time": .text(at),
            ])
        }
        if sync.failedCount > 0 {
            text += " " + l10n.t(OrbitL10n.Drive.syncDetailsFailed, ["files": .text(files(sync.failedCount, l10n: l10n))])
        }
        return text + " " + l10n.t(OrbitL10n.Drive.syncDetailsRetryAdvice)
    }

    /// "and 12 more", when the server listed fewer failures than it counted.
    public static func syncMoreFailures(_ sync: DriveSync, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let more = sync.failedCount - sync.failed.count
        return more > 0 ? l10n.t(OrbitL10n.Drive.syncMoreFailures, ["count": .text(l10n.formatNumber(Double(more)))]) : nil
    }

    /// "Open Datasets": the button that opens the folder a sync wrote to.
    public static func openFolder(_ sync: DriveSync, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Drive.syncOpenNamedFolder, ["folder": .text(folderLabel(sync.destPath, l10n: l10n))])
    }
}
