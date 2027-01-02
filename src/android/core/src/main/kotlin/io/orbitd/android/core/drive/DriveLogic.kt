package io.orbitd.android.core.drive

import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Drive
import io.orbitd.android.core.i18n.generated.Notifications
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.formatDate
import io.orbitd.android.core.i18n.formatNumber

import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.roundToLong

/**
 * How the Drive pages read (board docs/mocks/drive/04-android, with 01-ios for what it does not draw): the switch, sizes and
 * dates, who wrote a file, which preview a file gets, Trash's groups, Storage's rows, the uploads sheet's lines and the upload
 * notification. The twin of OrbitKit's DriveLogic.swift (the Mac and the phone), so every client says it the same way; the
 * Android board's own wording (rows, the notification, Trash's lines) is added here.
 */
object DriveLogic {

    // ---- the switch

    /** Whether the drawer has a Drive row. [enabled] is `documents.enabled` once the capabilities read has finished; [failed] the
     * read failed. A server from before the switch omits it, and a failed read says nothing: both read as on. Only a server that says
     * `documents.enabled == false` hides it. Until the read finishes the row stays out ([read] false), rather than flashing in and out. */
    fun shown(read: Boolean, enabled: Boolean?, failed: Boolean = false): Boolean = read && (failed || enabled != false)

    // ---- words

    const val TITLE = "Drive"
    const val TRASH = "Trash"
    const val STORAGE = "Storage"
    const val UPLOAD = "Upload"
    const val UPLOADS = "Uploads"
    const val NEW_FOLDER = "New folder"
    const val SEARCH = "Search Drive"
    /** Rule 6: an agent wrote it and its session could not be checked — no link, since there is none to follow. */
    const val UNCHECKED_AGENT = "An agent on Orbit Cloud"
    const val YOU = "You"

    private fun count(n: Long, l10n: OrbitL10n = enL10n): String = l10n.formatNumber(n)

    /** "1 item", "18 items". */
    fun items(n: Int, l10n: OrbitL10n = enL10n): String = l10n.t(Drive.itemCount, mapOf("count" to n, "formatted" to count(n.toLong(), l10n)))

    /** "1 file", "30 files". */
    fun files(n: Int, l10n: OrbitL10n = enL10n): String = l10n.t(Drive.fileCount, mapOf("count" to n, "formatted" to count(n.toLong(), l10n)))

    /** "1 folder", "3 folders". */
    fun folders(n: Int, l10n: OrbitL10n = enL10n): String = l10n.t(Drive.folderCount, mapOf("count" to n, "formatted" to count(n.toLong(), l10n)))

    // ---- sizes and dates

    private val units = listOf("B", "KB", "MB", "GB", "TB")

    /** "1.2 MB", "18 KB", "212 MB", "3 KB": counted in thousands, one decimal under ten, none above (the web's `formatSize`). */
    fun formatSize(bytes: Long): String {
        var value = bytes.toDouble()
        var unit = 0
        while (value >= 1000 && unit < units.size - 1) { value /= 1000; unit++ }
        if (unit == 0) return "$bytes B"
        if (value < 10) {
            val tenths = Math.round(value * 10) / 10.0
            if (tenths >= 10) return "10 ${units[unit]}"
            val text = String.format(Locale.US, "%.1f", tenths)
            return "${text.removeSuffix(".0")} ${units[unit]}"
        }
        return "${Math.round(value)} ${units[unit]}"
    }

    /** A transfer's speed: "12 MB/s". */
    fun rate(bytesPerSecond: Double): String = "${formatSize(bytesPerSecond.toLong())}/s"

    /** "under a minute left", "about 2 min left". */
    fun timeLeft(bytesLeft: Long, rate: Double?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
        if (rate == null || rate <= 0) return null
        val seconds = maxOf(0L, bytesLeft) / rate
        if (seconds < 60) return l10n.t(Notifications.uploadUnderMinute)
        return l10n.t(Notifications.uploadMinutes, mapOf("count" to (seconds / 60).roundToLong()))
    }

    /** An ISO-8601 time as the server writes it, with or without fractional seconds. */
    fun instant(iso: String?): Instant? = iso?.let { runCatching { Instant.parse(it) }.getOrNull() }

    private enum class Day { TODAY, YESTERDAY, THIS_YEAR, EARLIER }

    private fun day(at: Instant, now: Instant, zone: ZoneId): Day {
        val a = at.atZone(zone).toLocalDate()
        val n = now.atZone(zone).toLocalDate()
        val days = ChronoUnit.DAYS.between(a, n)
        return when {
            days == 0L -> Day.TODAY
            days == 1L -> Day.YESTERDAY
            a.year == n.year -> Day.THIS_YEAR
            else -> Day.EARLIER
        }
    }

    private fun fmt(pattern: String, at: Instant, zone: ZoneId, l10n: OrbitL10n = enL10n) =
        DateTimeFormatter.ofPattern(pattern, Locale.forLanguageTag(l10n.language.tag)).format(at.atZone(zone))

    private fun fmtDay(at: Instant, sameYear: Boolean, zone: ZoneId, l10n: OrbitL10n): String =
        if (l10n.language == UiLanguage.EN) fmt(if (sameYear) "MMM d" else "MMM d, yyyy", at, zone, l10n)
        else l10n.formatDate(Date.from(at), TimeZone.getTimeZone(zone))

    /** A file row's time: "14:02" today, "yesterday", "Nov 16" this year, "Nov 16, 2025" before. */
    fun formatWhen(iso: String?, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = enL10n): String {
        val at = instant(iso) ?: return ""
        return when (day(at, now, zone)) {
            Day.TODAY -> fmt("HH:mm", at, zone)
            Day.YESTERDAY -> l10n.t(Drive.yesterdayLower)
            Day.THIS_YEAR -> fmtDay(at, true, zone, l10n)
            Day.EARLIER -> fmtDay(at, false, zone, l10n)
        }
    }

    /** A folder row's and a Trash group's time: "today 14:02", "yesterday 09:12", "Nov 16", "Nov 16, 2025". */
    fun formatWhenLong(iso: String?, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = enL10n): String {
        val at = instant(iso) ?: return ""
        val clock = fmt("HH:mm", at, zone)
        return when (day(at, now, zone)) {
            Day.TODAY -> l10n.t(Drive.todayAtLower, mapOf("time" to clock))
            Day.YESTERDAY -> l10n.t(Drive.yesterdayAtLower, mapOf("time" to clock))
            Day.THIS_YEAR -> fmtDay(at, true, zone, l10n)
            Day.EARLIER -> fmtDay(at, false, zone, l10n)
        }
    }

    // ---- a folder

    /** Names compared as a file manager orders them: "file2" before "file10", case aside. */
    fun compareNames(a: String, b: String): Int {
        var i = 0
        var j = 0
        while (i < a.length && j < b.length) {
            val ca = a[i]
            val cb = b[j]
            if (ca.isDigit() && cb.isDigit()) {
                var ei = i; while (ei < a.length && a[ei].isDigit()) ei++
                var ej = j; while (ej < b.length && b[ej].isDigit()) ej++
                val na = a.substring(i, ei).trimStart('0')
                val nb = b.substring(j, ej).trimStart('0')
                if (na.length != nb.length) return na.length - nb.length
                val c = na.compareTo(nb)
                if (c != 0) return c
                i = ei; j = ej
            } else {
                val c = ca.lowercaseChar().compareTo(cb.lowercaseChar())
                if (c != 0) return c
                i++; j++
            }
        }
        return (a.length - i) - (b.length - j)
    }

    /** Folders first, then files, each by name as a file manager orders them. */
    fun sorted(entries: List<DriveEntry>): List<DriveEntry> = entries.sortedWith { a, b ->
        if (a.isFolder != b.isFolder) (if (a.isFolder) -1 else 1)
        else compareNames(a.name, b.name).takeIf { it != 0 } ?: a.id.compareTo(b.id)
    }

    // ---- the list's order, its end and what goes on in a folder (docs/mocks/drive-mac-android-files-native ⑤-⑦)

    /** What ⋮ → Sort by orders a folder by; folders stay above files whatever the key. */
    enum class SortKey(val title: String, val key: String, val startsAscending: Boolean) {
        NAME("Name", Drive.colName, true),
        TYPE("Type", Drive.sortType, true),
        MODIFIED("Modified", Drive.colModified, false),
        SIZE("Size", Drive.colSize, false);

        fun title(l10n: OrbitL10n = enL10n): String = l10n.t(key)
    }

    /** A sort and its direction; [raw] ("modified.desc") is how the choice is kept between launches. */
    data class Sort(val key: SortKey, val ascending: Boolean) {
        val raw: String get() = "${key.name.lowercase()}.${if (ascending) "asc" else "desc"}"

        /** Picking [key] again flips the order; another key starts in its first direction. */
        fun picking(key: SortKey) = if (key == this.key) Sort(key, !ascending) else Sort(key, key.startsAscending)

        companion object {
            val BY_NAME = Sort(SortKey.NAME, true)

            fun of(raw: String?): Sort {
                val parts = raw?.split(".") ?: return BY_NAME
                val key = SortKey.entries.firstOrNull { it.name.lowercase() == parts.getOrNull(0) } ?: return BY_NAME
                return if (parts.size == 2) Sort(key, parts[1] == "asc") else BY_NAME
            }
        }
    }

    /** A folder's entries in [sort]'s order: folders first, then files; ties by name, then by id. */
    fun sorted(entries: List<DriveEntry>, sort: Sort): List<DriveEntry> {
        if (sort == Sort.BY_NAME) return sorted(entries)
        return entries.sortedWith { a, b ->
            if (a.isFolder != b.isFolder) return@sortedWith if (a.isFolder) -1 else 1
            val order = when (sort.key) {
                SortKey.NAME -> compareNames(a.name, b.name)
                SortKey.TYPE -> if (a.isFolder) 0 else ext(a.name).compareTo(ext(b.name))
                SortKey.MODIFIED -> compareValues(instant(a.mtime), instant(b.mtime))
                SortKey.SIZE -> a.sizeBytes.compareTo(b.sizeBytes)
            }
            if (order != 0) (if (sort.ascending) order else -order)
            else compareNames(a.name, b.name).takeIf { it != 0 } ?: a.id.compareTo(b.id)
        }
    }

    const val SELECT = "Select"
    const val SORT_BY = "Sort by"
    const val SELECT_ALL = "Select all"
    const val REFRESH = "Refresh"

    /** The selection bar's title: "2 selected". */
    fun selectedCount(n: Int, l10n: OrbitL10n = enL10n) = l10n.t(Drive.selectedCount, mapOf("count" to count(n.toLong(), l10n)))

    const val DRIVE_FOOT = "Agents on Orbit Cloud see this drive as ~/Drive. What is here is kept until someone deletes it."

    /** The grey line that ends a folder's list: "22 folders", "3 files", "25 items", and on the top level what the account uses,
     * "22 folders · 2.6 TiB used". The iPhone's words. */
    fun folderSummary(entries: List<DriveEntry>, usage: DriveUsage? = null, l10n: OrbitL10n = enL10n): String {
        val folderCount = entries.count { it.isFolder }
        val counted = when {
            folderCount == entries.size -> folders(folderCount, l10n)
            folderCount == 0 -> files(entries.size, l10n)
            else -> items(entries.size, l10n)
        }
        return if (usage == null) counted else l10n.t(Drive.folderSummaryUsed, mapOf("count" to counted, "size" to storageSize(usage.totalBytes)))
    }

    /** What takes the summary's place from 90% of a limit, as the web's storage pill: amber near the Drive's quota or the store's, red
     * ([full]) at either; null with room to spare. It opens Settings → Storage. */
    data class StorageAlert(val text: String, val full: Boolean)

    fun storageAlert(usage: DriveUsage?, l10n: OrbitL10n = enL10n): StorageAlert? {
        if (usage == null) return null
        val quota = usage.quotaBytes?.takeIf { it > 0 }
        val quotaPercent = quota?.let { usage.driveBytes * 100 / it }
        val quotaFull = quota != null && usage.driveBytes >= quota
        val store = usage.storeQuotaBytes?.takeIf { it > 0 }
        val used = usage.storeUsedBytes
        val storePercent = if (store != null && used != null) used * 100 / store else null
        val storeFull = store != null && used != null && used >= store
        if (quotaFull || storeFull) return StorageAlert(l10n.t(Drive.storageFullPill), true)
        if (quotaPercent != null && quotaPercent >= 90) return StorageAlert(l10n.t(Drive.storageQuotaPercentPill, mapOf("percent" to quotaPercent)), false)
        if (usage.nearQuota == true || (storePercent ?: 0) >= 90) return StorageAlert(l10n.t(Drive.storageStorePercentPill, mapOf("percent" to (storePercent ?: 90))), false)
        return null
    }

    /** What a folder row says while an agent's sync or an upload goes into it, or after a sync into it left files behind. */
    sealed interface FolderActivity {
        /** "Syncing · 12 of 42 files", with how far along it is when the bytes are known. */
        data class Running(val line: String, val fraction: Double?) : FolderActivity
        /** "1 file didn't sync": until it is dealt with. */
        data class Failed(val line: String) : FolderActivity
    }

    /** Whether [path] is the folder at [folder] or under it: "/Books/out" is under "/Books"; "/Bookshelf" is not. */
    fun isIn(path: String, folder: String): Boolean {
        val p = "/" + path.split("/").filter { it.isNotEmpty() }.joinToString("/")
        val f = "/" + folder.split("/").filter { it.isNotEmpty() }.joinToString("/")
        return p == f || p.startsWith(if (f == "/") "/" else "$f/")
    }

    /** The activity of the folder at [folderPath]: the syncs whose destination is in it, and the uploads, each with the folder path it
     * goes into. Running work wins over a failure; with nothing running and nothing failed, null. */
    fun folderActivity(folderPath: String, syncs: List<DriveSync>, uploads: List<Pair<String, DriveUploadItem>>, l10n: OrbitL10n = enL10n): FolderActivity? {
        val here = syncs.filter { isIn(it.destPath, folderPath) }
        val running = here.filter { it.running }
        val sending = uploads.filter { (path, item) -> isIn(path, folderPath) && item.state != DriveUploadState.DONE &&
            item.state != DriveUploadState.FAILED }.map { it.second }
        if (running.isNotEmpty() || sending.isNotEmpty()) {
            val total = running.sumOf { it.bytesTotal ?: 0 } + sending.sumOf { it.size }
            val sent = running.sumOf { it.bytesSent } + sending.sumOf { it.sentBytes }
            val known = running.all { it.bytesTotal != null }
            return FolderActivity.Running(runningLine(running, sending, l10n), if (known && total > 0) minOf(1.0, sent.toDouble() / total) else null)
        }
        val failed = here.filter { it.needsHandling }
        if (failed.isEmpty()) return null
        val failedFiles = failed.sumOf { it.failedCount }
        return FolderActivity.Failed(
            if (failedFiles > 0) l10n.t(Drive.folderActivityFailedFiles, mapOf("files" to files(failedFiles, l10n)))
            else l10n.t(Drive.folderActivitySyncFailed)
        )
    }

    private fun runningLine(syncs: List<DriveSync>, uploads: List<DriveUploadItem>, l10n: OrbitL10n): String {
        if (uploads.isEmpty() && syncs.size == 1) {
            val sync = syncs.single()
            val total = sync.filesTotal
            if (sync.status != "UPLOADING" || total == null) return l10n.t(Drive.folderActivityChecking)
            return l10n.t(Drive.folderActivitySyncingOf, mapOf("done" to count(sync.filesDone.toLong(), l10n), "total" to files(total, l10n)))
        }
        if (syncs.isEmpty()) return l10n.t(Drive.folderActivityUploading, mapOf("files" to files(uploads.size, l10n)))
        val folderCount = folders(syncs.size, l10n)
        return if (uploads.isEmpty()) l10n.t(Drive.folderActivitySyncingFolders, mapOf("folders" to folderCount))
        else l10n.t(Drive.folderActivitySyncingAndUploading, mapOf("folders" to folderCount, "files" to files(uploads.size, l10n)))
    }

    /** A folder's name in the bar: the drive's root is "Drive". */
    fun folderTitle(folder: DriveEntry?, l10n: OrbitL10n = enL10n): String =
        if (folder == null || folder.parentId == null) l10n.t(Drive.title) else folder.name

    /** "Orbit UI migration": the folder a path ends in; the drive's root (`/`) is "Drive". */
    fun folderLabel(path: String, l10n: OrbitL10n = enL10n): String = path.split("/").lastOrNull { it.isNotEmpty() } ?: l10n.t(Drive.title)

    /** The trail under the bar: "Drive › Orbit UI migration". */
    fun crumb(names: List<String>, l10n: OrbitL10n = enL10n): String = (listOf(l10n.t(Drive.title)) + names).joinToString(" › ")

    /** A search result's folder: "Drive", "Drive/a/b". */
    fun searchFolder(folderPath: String?, l10n: OrbitL10n = enL10n): String {
        val root = l10n.t(Drive.title)
        return if (folderPath.isNullOrEmpty() || folderPath == "/") root else root + (if (folderPath.startsWith("/")) folderPath else "/$folderPath")
    }

    /** A folder row's line: "14 items · today 14:02", or the time alone until its count is read. */
    fun folderLine(entry: DriveEntry, count: Int?, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = enL10n): String =
        listOfNotNull(count?.let { items(it, l10n) }, formatWhenLong(entry.updatedAt.ifEmpty { entry.mtime }, now, zone, l10n).takeIf { it.isNotEmpty() })
            .joinToString(" · ")

    /** A file row's line: "Agent in Redesign the sign-in page · 14:02", "You · Nov 16". */
    fun fileLine(writer: String, entry: DriveEntry, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = enL10n): String =
        listOf(writer, formatWhen(entry.lastWriter.at ?: entry.updatedAt.ifEmpty { entry.mtime }, now, zone, l10n)).filter { it.isNotEmpty() }
            .joinToString(" · ")

    // ---- who wrote it (§3.6, rule 6)

    /** Who last wrote a file: "You"; "Agent in <session title>" where the session was checked (the row links to it); otherwise "An agent
     * on Orbit Cloud". [sessionTitle] is the session's title once read, null before. */
    fun writerText(writer: DriveWriter, sessionTitle: String? = null, l10n: OrbitL10n = enL10n): String {
        if (writer.isOwner) return l10n.t(Drive.you)
        if (writer.sessionId == null) return l10n.t(Drive.uncheckedAgent)
        return sessionTitle?.let(::firstLine)?.let { l10n.t(Drive.agentInSession, mapOf("title" to it)) } ?: l10n.t(Drive.agentInASession)
    }

    /** The session a writer's name opens, or null where there is none to follow. */
    fun writerSession(writer: DriveWriter): String? = if (writer.isOwner) null else writer.sessionId

    /** The part of [writerText] that links: the session's title after "Agent in ". */
    const val AGENT_IN = "Agent in "

    /** A session title's first line, trimmed; null when that leaves nothing. */
    fun firstLine(title: String): String? = title.lineSequence().firstOrNull()?.trim()?.takeIf { it.isNotEmpty() }

    // ---- previews

    enum class Preview { PICTURE, VIDEO, MARKDOWN, TEXT, PDF, NONE }

    /** A Markdown, text or code preview reads at most this much of the file. */
    const val TEXT_PREVIEW_BYTES = 1024 * 1024
    /** A picture is read whole up to this size; a bigger one is downloaded rather than drawn. */
    const val PICTURE_PREVIEW_BYTES = 30L * 1024 * 1024

    fun ext(name: String): String {
        val dot = name.lastIndexOf('.')
        return if (dot <= 0) "" else name.substring(dot + 1).lowercase()
    }

    private val pictures = setOf("png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "bmp", "ico")
    /** The videos the page plays, streamed from a play link (board drive-video-player 02, Q2 A); one the phone can't decode says so. */
    private val videos = setOf("mp4", "m4v", "mov", "webm", "mkv")
    private val sentVideoPrefixes = listOf("/home/orbit/Drive/", "~/Drive/", "/run/orbit-drive/drive/")
    private val sentVideoExts = setOf("mp4", "m4v", "mov", "webm", "mkv", "3gp")

    data class SentVideoRef(val path: String, val name: String)
    data class SentVideosExtract(val videos: List<SentVideoRef>, val text: String)

    /** Extracts Drive video paths from a sent user turn's text and strips trailing ones so the bubble plays them above the words. */
    fun sentVideos(text: String): SentVideosExtract {
        if (text.trimStart().startsWith("!")) return SentVideosExtract(emptyList(), text)
        val found = mutableListOf<SentVideoRef>()
        val seen = mutableSetOf<String>()
        val spans = mutableListOf<IntRange>()
        var inFence = false
        var lineStart = 0
        while (lineStart < text.length) {
            var lineEnd = lineStart
            while (lineEnd < text.length && text[lineEnd] != '\n' && text[lineEnd] != '\r') lineEnd++
            val trimmed = text.substring(lineStart, lineEnd).trimStart(' ', '\t')
            if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
                inFence = !inFence
            } else if (!inFence) {
                var pos = lineStart
                while (pos < lineEnd) {
                    val atBoundary = pos == lineStart || text[pos - 1].isWhitespace()
                    val prefix = if (atBoundary) sentVideoPrefixes.firstOrNull { text.startsWith(it, pos) } else null
                    if (prefix != null) {
                        val bodyStart = pos + prefix.length
                        var limit = lineEnd
                        val backtick = text.indexOf('`', bodyStart)
                        if (backtick in bodyStart until limit) limit = backtick
                        for (nextPrefix in sentVideoPrefixes) {
                            val nextIdx = text.indexOf(nextPrefix, bodyStart)
                            if (nextIdx in bodyStart until limit) limit = nextIdx
                        }
                        var matchedEnd = -1
                        var search = bodyStart
                        while (search < limit) {
                            val dot = text.indexOf('.', search)
                            if (dot < 0 || dot >= limit) break
                            val afterDot = dot + 1
                            var extEnd = afterDot
                            while (extEnd < limit && !text[extEnd].isWhitespace()) extEnd++
                            val candidateExt = text.substring(afterDot, extEnd).lowercase()
                            if (candidateExt.isNotEmpty() && candidateExt in sentVideoExts &&
                                (extEnd == lineEnd || text[extEnd].isWhitespace())
                            ) {
                                val parts = text.substring(bodyStart, extEnd).split('/')
                                if (parts.isNotEmpty() && parts.all { it.isNotEmpty() && it != "." && it != ".." }) {
                                    val drivePath = "/" + parts.joinToString("/")
                                    if (seen.add(drivePath)) {
                                        found += SentVideoRef(drivePath, parts.last())
                                    }
                                    spans += pos until extEnd
                                    matchedEnd = extEnd
                                    break
                                }
                            }
                            search = afterDot
                        }
                        pos = if (matchedEnd >= 0) matchedEnd else bodyStart
                        continue
                    }
                    pos++
                }
            }
            lineStart = lineEnd
            while (lineStart < text.length && (text[lineStart] == '\n' || text[lineStart] == '\r')) lineStart++
        }
        if (spans.isEmpty()) return SentVideosExtract(emptyList(), text)
        var cut = text.length
        var trimmedEnd = cut
        while (trimmedEnd > 0 && text[trimmedEnd - 1].isWhitespace()) trimmedEnd--
        while (spans.isNotEmpty() && spans.last().last + 1 == trimmedEnd) {
            val last = spans.removeAt(spans.lastIndex)
            cut = last.first
            while (cut > 0 && text[cut - 1].isWhitespace()) cut--
            trimmedEnd = cut
        }
        return SentVideosExtract(found, text.substring(0, cut))
    }
    private val texts = ("txt text log csv tsv json jsonl ndjson yaml yml toml ini cfg conf env properties xml sql sh bash zsh ps1 " +
        "py rb go rs ts tsx js jsx mjs cjs css scss less swift kt kts java c h cc cpp hpp cs php lua r pl " +
        "diff patch gitignore dockerfile makefile graphql proto tex rst srt vtt html htm").split(" ").toSet()

    /** Which preview a file gets, by its name and size (the store answers every file as bytes). */
    fun preview(name: String, size: Long): Preview {
        val e = ext(name)
        return when {
            e in pictures -> if (size <= PICTURE_PREVIEW_BYTES) Preview.PICTURE else Preview.NONE
            e in videos -> Preview.VIDEO
            e == "pdf" -> Preview.PDF
            e == "md" || e == "markdown" -> Preview.MARKDOWN
            e in texts || name.lowercase() in texts -> Preview.TEXT
            else -> Preview.NONE
        }
    }

    /**
     * The words a text preview shows: a whole JSON file laid out one value per line, indented two spaces, its keys in
     * their own order (a minified file is otherwise one line too wide to read); any other text, or JSON that doesn't
     * parse (one cut at the preview's limit), as it is written.
     */
    fun previewText(name: String, text: String): String {
        if (ext(name) != "json") return text
        runCatching { kotlinx.serialization.json.Json.parseToJsonElement(text) }.getOrElse { return text }
        return indentedJson(text)
    }

    /** Re-lays valid JSON out; strings, numbers and key order stay exactly as written, and `{}` / `[]` stay empty. */
    internal fun indentedJson(text: String): String {
        val out = StringBuilder(text.length * 2)
        var depth = 0
        var inString = false
        var escaped = false
        fun newline() { out.append('\n'); repeat(depth * 2) { out.append(' ') } }
        var i = 0
        while (i < text.length) {
            val c = text[i++]
            if (inString) {
                out.append(c)
                if (escaped) escaped = false else if (c == '\\') escaped = true else if (c == '"') inString = false
                continue
            }
            when (c) {
                ' ', '\t', '\n', '\r' -> {}
                '"' -> { inString = true; out.append(c) }
                '{', '[' -> {
                    out.append(c)
                    var j = i
                    while (j < text.length && text[j] in " \t\n\r") j++
                    if (j < text.length && text[j] == (if (c == '{') '}' else ']')) { out.append(text[j]); i = j + 1 }
                    else { depth++; newline() }
                }
                '}', ']' -> { depth--; newline(); out.append(c) }
                ',' -> { out.append(c); newline() }
                ':' -> out.append(": ")
                else -> out.append(c)
            }
        }
        return out.toString()
    }

    /** How many bytes a preview reads: all of a picture, the start of a text. */
    fun previewBytes(preview: Preview, size: Long): Int? = when (preview) {
        Preview.MARKDOWN, Preview.TEXT -> if (size > TEXT_PREVIEW_BYTES) TEXT_PREVIEW_BYTES else null
        else -> null
    }

    /** The icon a row draws for an entry. */
    enum class Icon { FOLDER, PICTURE, MARKDOWN, TEXT, TABLE, PDF, ARCHIVE, VIDEO, AUDIO, FILE }

    fun icon(entry: DriveEntry): Icon = if (entry.isFolder) Icon.FOLDER else icon(entry.name)

    fun icon(name: String): Icon {
        val e = ext(name)
        return when {
            e in pictures -> Icon.PICTURE
            e == "md" || e == "markdown" -> Icon.MARKDOWN
            e == "csv" || e == "tsv" || e == "xlsx" || e == "xls" -> Icon.TABLE
            e == "pdf" -> Icon.PDF
            e in setOf("zip", "gz", "tgz", "tar", "7z", "rar") -> Icon.ARCHIVE
            e in setOf("mov", "mp4", "m4v", "webm", "avi", "mkv") -> Icon.VIDEO
            e in setOf("mp3", "wav", "m4a", "aac", "flac") -> Icon.AUDIO
            e in texts -> Icon.TEXT
            else -> Icon.FILE
        }
    }

    /** A picture preview's line: "PNG · 1.2 MB · 1179 × 2556 · Orbit UI migration". */
    fun infoLine(entry: DriveEntry, folder: String?, width: Int? = null, height: Int? = null): String {
        val e = ext(entry.name)
        return listOfNotNull(e.uppercase().takeIf { it.isNotEmpty() }, formatSize(entry.sizeBytes),
            if (width != null && height != null && width > 0 && height > 0) "$width × $height" else null, folder).joinToString(" · ")
    }

    /** The preview's writer card: "Last written today 14:02". */
    fun lastWritten(entry: DriveEntry, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = enL10n): String =
        l10n.t(Drive.lastWritten, mapOf("when" to formatWhenLong(entry.lastWriter.at ?: entry.updatedAt, now, zone, l10n)))

    const val EARLIER_VERSIONS = "Earlier versions"

    /** The Earlier versions row's count: "None", "1 in Trash", "2 in Trash". */
    fun earlierVersions(count: Int, l10n: OrbitL10n = enL10n): String =
        if (count == 0) l10n.t(Drive.earlierVersionsNone) else l10n.t(Drive.earlierVersionsInTrash, mapOf("count" to count(count.toLong(), l10n)))

    const val RESTORED_AS_CURRENT = "Restored as the current version"
    const val RESTORED_AS_COPY = "Restored as a copy"
    const val NO_PREVIEW = "No preview for this kind of file."
    const val VIDEO_UNPLAYABLE = "This phone can't play this video"
    const val VIDEO_UNPLAYABLE_NOTE = "Open it in a player app such as VLC, or download it."
    const val VIDEO_FAILED = "Couldn't load the video"
    const val VIDEO_FAILED_NOTE = "Try again, or open it in a player app such as VLC."
    const val PREVIEW_FAILED = "Couldn't read this file."
    const val OPEN_WITH = "Open with…"
    const val DOWNLOAD = "Download"
    const val SEND_A_COPY = "Send a copy…"
    const val SHARE_LINK = "Share link…"
    const val RENAME = "Rename"
    const val MOVE_TO = "Move to…"
    /** The selection bar's button (⋮ → Select). */
    const val MOVE = "Move"
    const val MOVE_TO_TRASH = "Move to Trash"
    /** Only the start of a long text is shown. */
    fun previewCut(bytes: Int, l10n: OrbitL10n = enL10n) = l10n.t(Drive.viewerCutNoteShort, mapOf("shown" to formatSize(bytes.toLong())))

    // ---- rename, new folder, move

    /** A name the server will take: not empty, no slash, not "." or "..". Null when it is fine, else why not. */
    fun nameProblem(name: String, l10n: OrbitL10n = enL10n): String? {
        val trimmed = name.trim()
        return when {
            trimmed.isEmpty() -> l10n.t(Drive.nameEmpty)
            "/" in trimmed -> l10n.t(Drive.nameSlash)
            trimmed == "." || trimmed == ".." -> l10n.t(Drive.nameSystem)
            else -> null
        }
    }

    /** Whether [entry] may go into [folderId]: not into itself, not where it already is, and not into a folder under it
     * ([ancestorsOfTarget] are the target's folders from the root down, as ids). */
    fun canMove(entry: DriveEntry, folderId: String, ancestorsOfTarget: List<String>, same: (String?, String?) -> Boolean = { a, b -> a == b }): Boolean {
        if (same(entry.id, folderId) || same(entry.parentId, folderId)) return false
        if (entry.isFolder && ancestorsOfTarget.any { same(it, entry.id) }) return false
        return true
    }

    /** The Move dialog's title: Move "migration-notes.md". */
    fun moveTitle(name: String, l10n: OrbitL10n = enL10n) = l10n.t(Drive.moveSingleTitle, mapOf("name" to name))

    /** The same for a selection: Move "notes.md", or Move 3 items. */
    fun moveTitle(names: List<String>, l10n: OrbitL10n = enL10n) =
        if (names.size == 1) moveTitle(names[0], l10n) else l10n.t(Drive.moveMultipleTitle, mapOf("items" to items(names.size, l10n)))
    /** Its button: "Move to Notes", "Move here" at the folder the file already sits in. */
    fun moveButton(folder: String, l10n: OrbitL10n = enL10n) = l10n.t(Drive.moveToFolder, mapOf("folder" to folder))

    /** The snackbar after a move. */
    fun moved(name: String, folder: String, l10n: OrbitL10n = enL10n) = l10n.t(Drive.movedNameTo, mapOf("name" to name, "folder" to folder))

    /** The snackbar after Move to Trash, with Undo (D6). */
    fun movedToTrash(name: String, l10n: OrbitL10n = enL10n) = l10n.t(Drive.movedNameToTrash, mapOf("name" to name))
    const val UNDO = "Undo"
    fun renamed(name: String, l10n: OrbitL10n = enL10n) = l10n.t(Drive.renamedTo, mapOf("name" to name))
    fun downloading(name: String, l10n: OrbitL10n = enL10n) = l10n.t(Drive.downloadingName, mapOf("name" to name))
    fun failedTo(what: String, l10n: OrbitL10n = enL10n) = l10n.t(Drive.failedActionPrefix, mapOf("what" to what))

    // ---- share (D18, §9)

    /** "an AWS access key id" → "An AWS access key id". */
    fun shapeLabel(kind: String): String = kind.replaceFirstChar { it.uppercase() }

    fun shareTitle(name: String, l10n: OrbitL10n = enL10n) = l10n.t(Drive.shareDialogTitleQuestion, mapOf("name" to name))
    const val SHARE_DESCRIPTION = "Anyone with the link can view and download this one file without signing in."
    const val SECRETS_HEADING = "This file looks like it holds secrets"
    const val SECRETS_FOOT = "Anyone with the link could read them. You can still share it."
    const val SHARE_ANYWAY = "Share anyway"
    const val CHECKING = "Checking the file for secrets…"
    const val MAKING = "Making the link…"
    const val STOP_SHARING = "Stop sharing"
    const val COPY_LINK = "Copy"
    const val LINK_COPIED = "Link copied"
    const val SHARED_TITLE = "Anyone with this link can view this file"
    const val SHARED_EARLIER = "The link shows an earlier version. Share again to move it to this one."
    const val LINK_STOPPED = "The link no longer works."

    /** "line 14". */
    fun warningLine(warning: DriveShareWarning, l10n: OrbitL10n = enL10n) =
        if (warning.line > 0) l10n.t(Drive.shareWarningLine, mapOf("line" to warning.line)) else ""

    /** Said whenever the scan stopped before the end of the file (25 MiB or 20 s). */
    fun partialNote(checkedBytes: Long, l10n: OrbitL10n = enL10n) =
        l10n.t(Drive.sharePartialNote, mapOf("size" to formatSize(checkedBytes)))

    /** `<server>/s/<token>`, the address a visitor opens. */
    fun publicUrl(link: DriveShareLink, base: String): String = base.trimEnd('/') + "/s/" + link.token

    // ---- Trash (D6, D11, D17, rule 3)

    /** A group's heading: "Orbit UI migration · today 14:20". */
    fun groupHeading(group: DriveTrashGroup, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = enL10n): String =
        "${folderLabel(group.folderPath, l10n)} · ${formatWhenLong(group.createdAt, now, zone, l10n)}"

    private fun lowerWho(writer: String, l10n: OrbitL10n) = when (writer) {
        l10n.t(Drive.you) -> l10n.t(Drive.youLower)
        l10n.t(Drive.uncheckedAgent) -> l10n.t(Drive.uncheckedAgentLower)
        else -> writer
    }

    /** A Trash row's line: "Folder · 18 items · 46 MB · by an agent on Orbit Cloud", "Deleted by you". [writer] is the actor's name as
     * [writerText] says it. A group's counts take in everything it marked, the folder itself too: a folder deleted alone reads them as
     * its own. */
    fun trashLine(entry: DriveEntry, group: DriveTrashGroup, writer: String, l10n: OrbitL10n = enL10n): String {
        val who = lowerWho(writer, l10n)
        if (!entry.isFolder) return l10n.t(Drive.trashDeletedBy, mapOf("who" to who))
        val alone = group.items.size == 1
        return listOfNotNull(
            l10n.t(Drive.folder),
            if (alone) items(maxOf(0, group.itemCount - 1), l10n) else null,
            if (alone && group.sizeBytes > 0) formatSize(group.sizeBytes) else null,
            l10n.t(Drive.trashBy, mapOf("who" to who)),
        ).joinToString(" · ")
    }

    fun versionLine(group: DriveTrashGroup, writer: String, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = enL10n): String =
        l10n.t(Drive.trashVersionReplaced, mapOf("when" to formatWhen(group.createdAt, now, zone, l10n), "who" to lowerWho(writer, l10n)))

    /** The Trash header: "23 items · 2.6 GB · kept until you empty it". */
    fun trashSummary(groups: List<DriveTrashGroup>, l10n: OrbitL10n = enL10n): String =
        l10n.t(Drive.trashSummaryAndroid, mapOf(
            "items" to items(groups.sumOf { it.itemCount }, l10n),
            "size" to formatSize(groups.sumOf { it.sizeBytes }),
        ))

    const val EMPTY = "Empty"
    const val EMPTY_TRASH = "Empty Trash"
    const val RESTORE = "Restore"
    const val RESTORE_ALL = "Restore all"
    const val RESTORE_AS_COPY = "Restore as a copy"
    const val DELETE_FOR_GOOD = "Delete for good"
    const val TRASH_EMPTY = "Trash is empty."
    const val TRASH_FOOT = "Only you see Trash; agents do not. Everything here counts toward Storage until you empty it. " +
        "A restore whose name is taken gets a suffix."
    const val ENDS_A_SHARE_LINK = "This ends a share link."

    /** The question before deleting a group for good. */
    fun deleteForGoodMessage(group: DriveTrashGroup, l10n: OrbitL10n = enL10n): String {
        val what = group.version?.let { l10n.t(Drive.deleteVersionMessage, mapOf("name" to it.entry.name)) }
            ?: l10n.t(
                if (group.itemCount == 1) Drive.deleteGroupMessageSingle else Drive.deleteGroupMessage,
                mapOf("items" to items(group.itemCount, l10n), "folder" to folderLabel(group.folderPath, l10n)),
            )
        return "$what ${l10n.t(Drive.cantBeUndone)}"
    }

    /** The question before Empty Trash. */
    fun emptyTrashMessage(groups: List<DriveTrashGroup>, l10n: OrbitL10n = enL10n): String {
        val n = groups.sumOf { it.itemCount }
        return l10n.t(
            if (n == 1) Drive.emptyTrashMessageSingle else Drive.emptyTrashMessage,
            mapOf("items" to items(n, l10n), "size" to formatSize(groups.sumOf { it.sizeBytes })),
        )
    }

    /** The snackbar after a restore: "Restored 18 items to Orbit UI migration", "Restored brief.md to Drive". */
    fun restored(what: String, group: DriveTrashGroup, l10n: OrbitL10n = enL10n) =
        l10n.t(Drive.restoredWhatTo, mapOf("what" to what, "folder" to folderLabel(group.folderPath, l10n)))

    /** Whether deleting a group for good ends a file's link (§9). */
    fun groupEndsALink(group: DriveTrashGroup, links: List<DriveShareLink>, same: (String?, String?) -> Boolean = { a, b -> a == b }): Boolean {
        group.version?.let { version -> return links.any { same(it.root.id, version.entryId) && !it.root.pinnedIsCurrent } }
        return links.any { link -> group.items.any { same(it.id, link.root.id) } }
    }

    // ---- Storage (D13, D19)

    /** One bar of the Storage total, by what it holds, as fractions of the account's total. */
    data class StorageBar(val drive: Double, val trash: Double, val other: Double)

    fun storageBar(usage: DriveUsage): StorageBar {
        val total = maxOf(usage.totalBytes, 1L).toDouble()
        val trash = minOf(usage.trashBytes, usage.driveBytes).toDouble()
        return StorageBar(usage.driveBytes / total - trash / total, trash / total, usage.otherBytes / total)
    }

    /**
     * Storage's sizes in binary units, as the web's Storage page writes them (`formatBinarySize`; docs/mocks/drive-account-quota/
     * 02-storage, D1 A): "52.1 GiB", "50 GiB", "300 MiB": one decimal under 100, none above.
     */
    fun storageSize(bytes: Long): String {
        val units = listOf("B", "KiB", "MiB", "GiB", "TiB", "PiB")
        var value = bytes.toDouble()
        var unit = 0
        while (value >= 1024 && unit < units.size - 1) { value /= 1024; unit += 1 }
        if (unit == 0) return "$bytes B"
        if (value >= 100) return "${Math.round(value)} ${units[unit]}"
        val tenths = Math.round(value * 10)
        return if (tenths % 10 == 0L) "${tenths / 10} ${units[unit]}" else "${tenths / 10}.${tenths % 10} ${units[unit]}"
    }

    private val enL10n = OrbitL10n(UiLanguage.EN)

    val IN_THIS_ACCOUNT: String get() = enL10n.t(Settings.storageInThisAccount)

    /** The legend under the bar: "Files 10.9 GiB", "Trash 1.3 GiB", "Other 6.2 GiB". Older versions live in Trash. */
    fun storageLegend(usage: DriveUsage, l10n: OrbitL10n = enL10n): List<String> = listOf(
        l10n.t(Settings.storageLegendFilesShort, mapOf("size" to storageSize(maxOf(0L, usage.driveBytes - usage.trashBytes)))),
        l10n.t(Settings.storageLegendTrash, mapOf("size" to storageSize(usage.trashBytes))),
        l10n.t(Settings.storageLegendOtherShort, mapOf("size" to storageSize(usage.otherBytes))),
    )

    val UPDATING: String get() = enL10n.t(Settings.storageUpdating)
    val STORAGE_UNREADABLE: String get() = enL10n.t(Settings.storageReadFailed)
    val RETRY: String get() = enL10n.t(Common.retry)
    private val STORAGE_FRESH_FOR: Duration = Duration.ofMinutes(10)

    /**
     * What Storage says under the total (docs/mocks/drive-usage-states): "Updating…" while the server recomputes; "as of 14:02"
     * (the reader's time, with the day when it is not today) once the figure is over 10 minutes old, or when reading it again
     * failed and it stays on screen; both on one line; null when there is nothing to say.
     */
    fun storageFreshness(usage: DriveUsage, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(),
                         refreshFailed: Boolean = false, l10n: OrbitL10n = enL10n): String? {
        val asOf = instant(usage.asOf)
            ?.takeIf { refreshFailed || Duration.between(it, now) > STORAGE_FRESH_FOR }
            ?.let {
                val whenText = if (day(it, now, zone) == Day.TODAY) fmt("HH:mm", it, zone)
                else if (l10n.language == UiLanguage.EN) fmt("MMM d, HH:mm", it, zone)
                else "${l10n.formatDate(Date.from(it), TimeZone.getTimeZone(zone))}, ${fmt("HH:mm", it, zone)}"
                l10n.t(Settings.storageAsOf, mapOf("when" to whenText))
            }
        return listOfNotNull(asOf, l10n.t(Settings.storageUpdating).takeIf { usage.stale == true }).joinToString(" · ").ifEmpty { null }
    }

    /** What the drive's store says when it is nearly full, or null. */
    fun storeWarning(usage: DriveUsage, l10n: OrbitL10n = enL10n): String? {
        val used = usage.storeUsedBytes ?: return null
        val quota = usage.storeQuotaBytes ?: return null
        if (usage.nearQuota != true || quota <= 0) return null
        if (used >= quota) return l10n.t(Settings.storageStoreFull)
        return l10n.t(Settings.storageStoreNear, mapOf("percent" to (used * 100 / quota)))
    }

    val OTHER_STORAGE: String get() = enL10n.t(Settings.storageOtherStorage)
    val EVERYTHING_ELSE: String get() = enL10n.t(Settings.storageEverythingElse)
    val EVERYTHING_ELSE_NOTE: String get() = enL10n.t(Settings.storageEverythingElseShort)
    val ADDED_EACH_WEEK: String get() = enL10n.t(Settings.storageAddedEachWeek)
    val DRIVE: String get() = enL10n.t(Settings.storageDrive)

    /** Everything kept besides the drive: "1.8 GiB · 1,204 files". Attachments are never limited. */
    fun storedValue(usage: StorageUsage, l10n: OrbitL10n = enL10n): String {
        val countText = l10n.t(Settings.storageFilesCount, mapOf("count" to usage.fileCount, "formatted" to l10n.formatNumber(usage.fileCount)))
        return "${storageSize(usage.totalBytes)} · $countText"
    }

    /** Everything else's note: with a Drive quota it says it is not limited, so no one reads the total against the limit. */
    fun everythingElseNote(usage: DriveUsage?, l10n: OrbitL10n = enL10n): String =
        if (usage?.quotaBytes == null) l10n.t(Settings.storageEverythingElseShort)
        else l10n.t(Settings.storageEverythingElseNotLimited)

    /**
     * The account's Drive against its quota (docs/mocks/drive-account-quota/02-storage): the figures, how full the bar is, and
     * from 90% a tag and what happens. Under 90% the brand colour, from 90% amber, red with Full at or past it, as the web.
     */
    data class DriveQuotaState(val level: Level, val fraction: Double, val value: String, val tag: String?, val note: String?) {
        enum class Level { UNDER, NEAR, FULL }
    }

    /** The Drive's quota state, null when the account has no Drive quota. */
    fun driveQuota(usage: DriveUsage, l10n: OrbitL10n = enL10n): DriveQuotaState? {
        val limit = usage.quotaBytes?.takeIf { it > 0 } ?: return null
        val percent = usage.driveBytes * 100 / limit
        val limitText = storageSize(limit)
        val value = storageSize(usage.driveBytes) + l10n.t(Settings.storageOfLimit, mapOf("limit" to limitText))
        if (usage.driveBytes >= limit) return DriveQuotaState(DriveQuotaState.Level.FULL, 1.0, value, l10n.t(Settings.storageFull),
            l10n.t(Settings.storageNoteFull, mapOf("limit" to limitText)))
        val fraction = usage.driveBytes.toDouble() / limit
        if (percent >= 90) {
            val note = if (usage.trashBytes > 0) {
                l10n.t(Settings.storageNoteNearWithTrash, mapOf("limit" to limitText, "trash" to storageSize(usage.trashBytes)))
            } else {
                l10n.t(Settings.storageNoteNear, mapOf("limit" to limitText))
            }
            return DriveQuotaState(DriveQuotaState.Level.NEAR, fraction, value, "$percent%", note)
        }
        return DriveQuotaState(DriveQuotaState.Level.UNDER, fraction, value, null, null)
    }

    /** "Week of Nov 16" from the week's Monday, `YYYY-MM-DD`, read as a day (no zone shift). */
    fun weekLabel(weekStart: String, l10n: OrbitL10n = enL10n): String = runCatching {
        val date = LocalDate.parse(weekStart)
        val formatted = if (l10n.language == UiLanguage.EN) DateTimeFormatter.ofPattern("MMM d", Locale.forLanguageTag(l10n.language.tag)).format(date)
        else l10n.formatDate(Date.from(date.atStartOfDay(ZoneId.of("UTC")).toInstant()), TimeZone.getTimeZone("UTC"))
        l10n.t(Drive.weekOf, mapOf("date" to formatted))
    }.getOrDefault(l10n.t(Drive.weekOf, mapOf("date" to weekStart)))

    // ---- uploads (board 04-android frames 6, 7 and 13; 01-ios frames 16-18)

    /** What the folder's card and the sheet's heading count: the owner's uploads and the agents' syncs together. */
    data class TrayTotals(val count: Int, val finished: Int, val sentBytes: Long, val totalBytes: Long) {
        val fraction: Double get() = when {
            totalBytes > 0 -> minOf(1.0, sentBytes.toDouble() / totalBytes)
            count == 0 -> 0.0
            else -> finished.toDouble() / count
        }
        val allFinished get() = finished == count
    }

    fun trayTotals(uploads: List<DriveUploadItem>, syncs: List<DriveSync>) = TrayTotals(
        count = uploads.size + syncs.size,
        finished = uploads.count { it.state == DriveUploadState.DONE } + syncs.count { !it.running },
        sentBytes = uploads.sumOf { if (it.state == DriveUploadState.DONE) it.size else it.sentBytes } + syncs.sumOf { it.bytesSent },
        totalBytes = uploads.sumOf { it.size } + syncs.sumOf { it.bytesTotal ?: 0 })

    /** The folder card's words: "Uploading 2 of 3" with "410 MB of 1.7 GB" after it, or once all are in "Uploaded 3 files", "Synced 1
     * folder", "Finished 3 of 3" with nothing after. */
    fun trayTitle(uploads: List<DriveUploadItem>, syncs: List<DriveSync>, l10n: OrbitL10n = enL10n): Pair<String, String?> {
        val totals = trayTotals(uploads, syncs)
        if (totals.allFinished) {
            return when {
                uploads.isEmpty() -> l10n.t(Drive.traySyncedFolders, mapOf("folders" to folders(syncs.size, l10n)))
                syncs.isEmpty() -> l10n.t(Drive.trayUploadedFiles, mapOf("files" to files(totals.finished, l10n)))
                else -> l10n.t(Drive.trayFinishedOf, mapOf("done" to totals.finished, "total" to totals.count))
            } to null
        }
        val position = l10n.t(Drive.trayUploadingOf, mapOf("current" to minOf(totals.finished + 1, totals.count), "total" to totals.count))
        return position to (if (totals.totalBytes > 0) l10n.t(Drive.bytesOf, mapOf("sent" to formatSize(totals.sentBytes), "total" to formatSize(totals.totalBytes))) else null)
    }

    const val CLEAR_FINISHED = "Clear finished"
    const val SHOW = "Show"
    const val PAUSE = "Pause"
    const val RESUME = "Resume"
    const val CANCEL = "Cancel"
    const val TRY_AGAIN = "Try again"

    /** Where an upload goes, after its arrow: the folder of a picked folder's file, else the folder it was put in. */
    fun uploadDestination(upload: DriveUploadItem): String {
        val relative = upload.relativePath
        if (relative != null && "/" in relative) return relative.split("/").dropLast(1).joinToString("/")
        return upload.parentName
    }

    /** "holiday.mov → Videos". */
    fun uploadTitle(upload: DriveUploadItem) = "${upload.name} → ${uploadDestination(upload)}"

    /** The line under an upload's bar: what it is doing. */
    fun uploadStatus(upload: DriveUploadItem, l10n: OrbitL10n = enL10n): String {
        val sent = l10n.t(Drive.bytesOf, mapOf("sent" to formatSize(upload.sentBytes), "total" to formatSize(upload.size)))
        return when (upload.state) {
            DriveUploadState.QUEUED -> l10n.t(Drive.uploadStatusWaiting, mapOf("size" to formatSize(upload.size)))
            DriveUploadState.UPLOADING -> listOfNotNull(sent, upload.rate?.let(::rate), timeLeft(upload.size - upload.sentBytes, upload.rate, l10n))
                .joinToString(" · ")
            DriveUploadState.PAUSED -> if (upload.error != null) l10n.t(Drive.uploadStatusConnectionLostKept, mapOf("sent" to formatSize(upload.sentBytes), "total" to formatSize(upload.size)))
                else l10n.t(Drive.uploadStatusPaused, mapOf("percent" to upload.percent))
            DriveUploadState.FAILED -> upload.error ?: l10n.t(Drive.uploadStatusFailed)
            DriveUploadState.DONE -> l10n.t(Drive.uploadStatusUploadedSize, mapOf("size" to formatSize(upload.size)))
        }
    }

    /** A row still going up in its folder (board frame 13): "Uploading · 63%". */
    fun uploadingInFolder(upload: DriveUploadItem, l10n: OrbitL10n = enL10n): String = when (upload.state) {
        DriveUploadState.QUEUED -> l10n.t(Drive.uploadStatusWaitingInFolder)
        DriveUploadState.PAUSED -> l10n.t(Drive.uploadStatusPaused, mapOf("percent" to upload.percent))
        DriveUploadState.FAILED -> upload.error ?: l10n.t(Drive.uploadStatusFailed)
        else -> l10n.t(Drive.uploadStatusUploading, mapOf("percent" to upload.percent))
    }

    /** A sync's row: "out/ → Reports/out". */
    fun syncTitle(sync: DriveSync): String = "${sync.sourceName}/ → ${sync.destPath.trimStart('/')}"

    const val AGENT_SYNC = "Agent sync"
    const val DETAILS = "Details"

    /** A sync's bar, 0…1; null while it is still counting files. */
    fun syncFraction(sync: DriveSync): Double? {
        if (sync.status == "CHECKING") return null
        val total = sync.bytesTotal ?: return 0.0
        return if (total > 0) minOf(1.0, sync.bytesSent.toDouble() / total) else 0.0
    }

    /** Whether a sync ended with files it could not send, which its row marks and Details lists. */
    fun syncHasFailures(sync: DriveSync): Boolean = sync.status == "FAILED" || (sync.status == "DONE" && sync.failedCount > 0)

    /** The line under a sync's bar, or its whole outcome once it ended. [rate] is the bytes a second between the last two reads. */
    fun syncStatus(sync: DriveSync, rate: Double? = null, l10n: OrbitL10n = enL10n): String = when (sync.status) {
        "CHECKING" -> l10n.t(Drive.syncChecking, mapOf("seen" to count(sync.filesSeen.toLong(), l10n)))
        "UPLOADING" -> {
            val left = sync.bytesTotal?.let { timeLeft(it - sync.bytesSent, rate, l10n) }
            val filesPart = l10n.t(Drive.syncFilesOf, mapOf("done" to count(sync.filesDone.toLong(), l10n), "total" to count((sync.filesTotal ?: 0).toLong(), l10n)))
            val bytesPart = l10n.t(Drive.bytesOf, mapOf("sent" to formatSize(sync.bytesSent), "total" to formatSize(sync.bytesTotal ?: 0)))
            listOfNotNull("$filesPart · $bytesPart", rate?.let(::rate), left).joinToString(" · ")
        }
        "DONE" -> {
            val trashed = if (sync.filesDeleted > 0) " · ${l10n.t(Drive.syncMovedToTrash, mapOf("count" to count(sync.filesDeleted.toLong(), l10n)))}" else ""
            when {
                sync.failedCount > 0 -> "${l10n.t(Drive.syncSyncedFiles, mapOf("files" to files(sync.filesDone, l10n)))} · ${l10n.t(Drive.syncFailedCount, mapOf("count" to count(sync.failedCount.toLong(), l10n)))}$trashed"
                sync.filesDone == 0 -> "${l10n.t(Drive.syncAlreadyUpToDate)} · ${files(sync.filesSame, l10n)}$trashed"
                else -> "${l10n.t(Drive.syncSyncedFiles, mapOf("files" to files(sync.filesDone, l10n)))} · ${formatSize(sync.bytesSent)}$trashed"
            }
        }
        "FAILED" -> sync.error ?: l10n.t(Drive.syncCouldntSync)
        "STOPPED" -> l10n.t(Drive.syncStoppedSummary, mapOf("done" to count(sync.filesDone.toLong(), l10n), "total" to (sync.filesTotal?.let { count(it.toLong(), l10n) } ?: "?")))
        else -> sync.status.lowercase().replaceFirstChar { it.uppercase() }
    }

    /** The bytes a second between two reads of the same sync; between two reads that moved nothing the last rate stands. */
    fun syncRate(previous: DriveSync?, previousRate: Double?, now: DriveSync): Double? {
        if (!now.running || previous == null) return null
        val was = instant(previous.updatedAt) ?: return null
        val at = instant(now.updatedAt) ?: return null
        val seconds = (at.toEpochMilli() - was.toEpochMilli()) / 1000.0
        if (seconds > 0 && now.bytesSent > previous.bytesSent) return (now.bytesSent - previous.bytesSent) / seconds
        return if (seconds <= 0) previousRate else null
    }

    /** The Details dialog's heading: "data/ → Datasets". */
    fun syncDetailsTitle(sync: DriveSync, l10n: OrbitL10n = enL10n) = "${sync.sourceName}/ → ${folderLabel(sync.destPath, l10n)}"

    /** Its summary; the session's title is the part that links. */
    fun syncDetailsSummary(sync: DriveSync, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = enL10n): String {
        val at = instant(sync.endedAt ?: sync.updatedAt)?.let { fmt("HH:mm", it, zone) }
        val filesText = files(sync.filesDone, l10n)
        val sb = StringBuilder(
            when {
                sync.session != null && at != null -> l10n.t(Drive.syncDetailsFromSession, mapOf("files" to filesText, "session" to sync.session.title, "time" to at))
                sync.session != null -> l10n.t(Drive.syncDetailsFromSessionNoTime, mapOf("files" to filesText, "session" to sync.session.title))
                at != null -> l10n.t(Drive.syncDetailsBase, mapOf("files" to filesText, "time" to at))
                else -> l10n.t(Drive.syncDetailsNoTime, mapOf("files" to filesText))
            }
        )
        if (sync.failedCount > 0) {
            sb.append(" ").append(l10n.t(Drive.syncDetailsFailed, mapOf("files" to files(sync.failedCount, l10n))))
            sb.append(" ").append(l10n.t(Drive.syncDetailsOtherFiles, mapOf("folder" to folderLabel(sync.destPath, l10n))))
        }
        return sb.append(" ").append(l10n.t(Drive.syncDetailsRetryAdvice)).toString()
    }

    const val DIDNT_UPLOAD = "Didn't upload"
    const val DONE = "Done"

    /** "and 12 more", when the server listed fewer failures than it counted. */
    fun syncMoreFailures(sync: DriveSync, l10n: OrbitL10n = enL10n): String? {
        val more = sync.failedCount - sync.failed.size
        return if (more > 0) l10n.t(Drive.syncMoreFailures, mapOf("count" to count(more.toLong(), l10n))) else null
    }

    /** "Open Datasets": the button that opens the folder a sync wrote to. */
    fun openFolder(sync: DriveSync, l10n: OrbitL10n = enL10n) = l10n.t(Drive.syncOpenNamedFolder, mapOf("folder" to folderLabel(sync.destPath, l10n)))

    // ---- the Upload sheet (board frame 5)

    fun uploadTo(folder: String, l10n: OrbitL10n = enL10n) = l10n.t(Drive.uploadTo, mapOf("folder" to folder))
    const val PICK_FILES = "Files"
    const val PICK_PHOTOS = "Photos and videos"
    const val PICK_FOLDER = "A folder"

    // ---- the background-upload notification (board frame 6)

    const val NOTIFICATION_APP = "Orbit · Drive"
    const val CHANNEL_NAME = "Drive uploads"
    const val CHANNEL_DESCRIPTION = "Shows your uploads to Drive while they run in the background."

    /** What the one ongoing notification says, or null when it should go (nothing is going up or waiting). */
    data class Notice(val title: String, val text: String, val progress: Double?, val paused: Boolean)

    fun notice(uploads: List<DriveUploadItem>, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): Notice? {
        val live = uploads.filter { it.state != DriveUploadState.DONE && it.state != DriveUploadState.FAILED }
        if (live.isEmpty()) return null
        val going = live.any { it.state == DriveUploadState.UPLOADING || it.state == DriveUploadState.QUEUED }
        if (!going) {
            val first = live.first()
            val lost = live.any { it.error == DriveUploadQueue.CONNECTION_LOST }
            val title = if (live.size == 1) l10n.t(Notifications.uploadPaused, mapOf("name" to first.name)) else l10n.t(Notifications.uploadsPaused, mapOf("count" to live.size))
            val kept = l10n.t(Notifications.uploadKept, mapOf("sent" to formatSize(live.sumOf { it.sentBytes }), "total" to formatSize(live.sumOf { it.size })))
            val text = l10n.t(if (lost) Notifications.uploadOffline else Notifications.uploadResume, mapOf("kept" to kept))
            return Notice(title, text, null, true)
        }
        // This run's batch: everything not yet cleared, so the count reads "2 of 3" while the third waits.
        val batch = uploads.filter { it.state != DriveUploadState.FAILED }
        val done = batch.count { it.state == DriveUploadState.DONE }
        val folders = batch.map { it.parentName }.distinct()
        val where = if (folders.size == 1) l10n.t(Notifications.uploadTo, mapOf("folder" to folders.single())) else ""
        val sent = batch.sumOf { if (it.state == DriveUploadState.DONE) it.size else it.sentBytes }
        val total = batch.sumOf { it.size }
        val rate = batch.firstOrNull { it.state == DriveUploadState.UPLOADING }?.rate
        val text = listOfNotNull(l10n.t(Notifications.uploadProgress, mapOf("sent" to formatSize(sent), "total" to formatSize(total))), timeLeft(total - sent, rate, l10n)).joinToString(" · ")
        return Notice(l10n.t(Notifications.uploading, mapOf("current" to minOf(done + 1, batch.size), "count" to batch.size, "where" to where)), text,
            if (total > 0) sent.toDouble() / total else null, false)
    }
}
