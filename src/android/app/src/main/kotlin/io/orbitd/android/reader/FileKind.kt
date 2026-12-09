package io.orbitd.android.reader

/**
 * How a file sent in the conversation is labelled (docs/mocks/chat-file-attachment, option A): the badge on its icon, the kind
 * under its name, and the icon's tone. The extension decides first — a `.log` arrives as text/plain, and "Log file" says more —
 * then the MIME type. The same table is web `fileKind.ts` and OrbitKit `FileKind`; `src/shared/src/file-kind.fixture.json`
 * holds all three to it.
 */
internal data class FileKind(val badge: String, val kind: String, val tone: Tone) {
    enum class Tone { GREY, RED, BROWN, GREEN, BLUE }

    companion object {
        const val UNTITLED = "Untitled file"

        private val kinds: List<Triple<String, Tone, List<String>>> = listOf(
            Triple("Text file", Tone.GREY, listOf("txt", "text")),
            Triple("Log file", Tone.GREY, listOf("log")),
            Triple("Markdown", Tone.GREY, listOf("md", "markdown", "mdown", "mkd")),
            Triple("PDF document", Tone.RED, listOf("pdf")),
            Triple("Archive", Tone.BROWN, listOf("zip", "gz", "tgz", "tar", "bz2", "xz", "7z", "rar")),
            Triple("Spreadsheet", Tone.GREEN, listOf("csv", "tsv", "xls", "xlsx", "numbers", "ods")),
            Triple("Document", Tone.GREY, listOf("doc", "docx", "pages", "rtf", "odt")),
            Triple("Presentation", Tone.GREY, listOf("ppt", "pptx", "key", "odp")),
            Triple("JSON", Tone.BLUE, listOf("json", "jsonl")),
            Triple("YAML", Tone.BLUE, listOf("yaml", "yml")),
            Triple("TOML", Tone.BLUE, listOf("toml")),
            Triple("XML", Tone.BLUE, listOf("xml")),
            Triple("HTML", Tone.BLUE, listOf("html", "htm")),
            Triple("CSS", Tone.BLUE, listOf("css")),
            Triple("JavaScript", Tone.BLUE, listOf("js", "mjs", "cjs", "jsx")),
            Triple("TypeScript", Tone.BLUE, listOf("ts", "tsx")),
            Triple("Python", Tone.BLUE, listOf("py")),
            Triple("Go", Tone.BLUE, listOf("go")),
            Triple("Rust", Tone.BLUE, listOf("rs")),
            Triple("Swift", Tone.BLUE, listOf("swift")),
            Triple("Kotlin", Tone.BLUE, listOf("kt", "kts")),
            Triple("Java", Tone.BLUE, listOf("java")),
            Triple("C", Tone.BLUE, listOf("c", "h")),
            Triple("C++", Tone.BLUE, listOf("cpp", "cc", "hpp")),
            Triple("Ruby", Tone.BLUE, listOf("rb")),
            Triple("Shell script", Tone.BLUE, listOf("sh", "bash", "zsh")),
            Triple("SQL", Tone.BLUE, listOf("sql")),
            Triple("Patch", Tone.BLUE, listOf("patch", "diff")),
        )

        private val byExtension: Map<String, Pair<String, Tone>> =
            kinds.flatMap { (kind, tone, exts) -> exts.map { it to (kind to tone) } }.toMap()

        private val byMime: Map<String, FileKind> = mapOf(
            "application/pdf" to FileKind("PDF", "PDF document", Tone.RED),
            "application/zip" to FileKind("ZIP", "Archive", Tone.BROWN),
            "application/gzip" to FileKind("GZ", "Archive", Tone.BROWN),
            "application/json" to FileKind("JSON", "JSON", Tone.BLUE),
            "text/csv" to FileKind("CSV", "Spreadsheet", Tone.GREEN),
            "text/markdown" to FileKind("MD", "Markdown", Tone.GREY),
            "text/plain" to FileKind("TXT", "Text file", Tone.GREY),
        )

        private val byMimeFamily = mapOf("text" to "Text file", "image" to "Image", "audio" to "Audio", "video" to "Video")

        private val extensionChars = Regex("^[a-z0-9]{1,8}$")

        /** The extension a name ends in, lower-cased: none for a dotfile like `.env` or a name without one. */
        private fun extensionOf(name: String?): String? {
            val dot = name?.lastIndexOf('.') ?: return null
            if (dot <= 0) return null
            return name.substring(dot + 1).lowercase().takeIf { extensionChars.matches(it) }
        }

        fun of(name: String?, mime: String?): FileKind {
            val ext = extensionOf(name)
            val type = mime?.substringBefore(';')?.trim()?.lowercase().orEmpty()
            val fromMime = byMime[type]
            val badge = ext?.takeIf { it.length <= 5 }?.uppercase() ?: fromMime?.badge ?: "FILE"
            ext?.let { byExtension[it] }?.let { (kind, tone) -> return FileKind(badge, kind, tone) }
            fromMime?.let { return it.copy(badge = badge) }
            return FileKind(badge, byMimeFamily[type.substringBefore('/')] ?: "File", Tone.GREY)
        }
    }
}
