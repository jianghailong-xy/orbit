package io.orbitd.android.core.net

import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.Serializable

/** One file of a folder bundle (`GET /attachments/:id/folder`), by path, its id public. */
@Serializable
data class AttachmentFolderFile(
    val id: String,
    val path: String,
    val mimeType: String,
    val sizeBytes: Long,
    /** Set once the file's bytes have gone; an expired picture leaves the grid and joins the chips. */
    val expiredAt: String? = null,
)

/**
 * A folder bundle a transcript link opens. A link to one downloads only its manifest, so a reply
 * that links a bundle draws its pictures where the link is — the card web draws as
 * `AttachmentFolderView` and iOS/macOS as `AttachmentFolderCard`; this is the same reading of it.
 */
@Serializable
data class AttachmentFolder(
    val id: String,
    val name: String? = null,
    val label: String? = null,
    val files: List<AttachmentFolderFile> = emptyList(),
) {
    /** The pictures the grid draws: a raster type the client can decode, and not expired. SVG is
     * deliberately out (web's `isRasterImage`): no native client decodes it. PDF is a document. */
    val pictures: List<AttachmentFolderFile>
        get() = files.filter { it.expiredAt == null && isRasterImage(it.mimeType) }

    /** Everything the grid does not draw — the documents and the pictures whose bytes have gone. */
    val others: List<AttachmentFolderFile>
        get() = files.filter { !(it.expiredAt == null && isRasterImage(it.mimeType)) }

    /** The first [SHOWN] pictures, or all of them once the reader asked. */
    fun shownPictures(all: Boolean): List<AttachmentFolderFile> = if (all) pictures else pictures.take(SHOWN)

    /** "1 file" / "N files" — the head's count, over every file in the bundle. */
    val countLine: String
        get() = if (files.size == 1) "1 file" else "${files.size} files"

    /** "Show all N pictures" — only when some are still hidden. */
    val showAllLine: String?
        get() = if (pictures.size > SHOWN) "Show all ${pictures.size} pictures" else null

    /** The card's title: the link's own words first, then the bundle's label, its name, "Folder". */
    fun title(linkText: String?): String =
        listOf(linkText, label, name).firstOrNull { !it.isNullOrBlank() } ?: "Folder"

    companion object {
        /** How many of the grid's pictures show before "Show all": two rows at the grid's widest. */
        const val SHOWN = 8

        /** The types a native client draws inline (web's OPENS_IN_BROWSER, image types only). */
        private val rasterTypes = setOf(
            "image/avif", "image/bmp", "image/gif", "image/heic", "image/heif", "image/jpeg",
            "image/png", "image/tiff", "image/vnd.microsoft.icon", "image/webp", "image/x-icon",
        )

        /** A picture a client may draw inline: a raster image on the list. Never an SVG, a PDF or a page. */
        fun isRasterImage(mimeType: String): Boolean {
            val bare = mimeType.substringBefore(';').trim().lowercase()
            return bare.startsWith("image/") && bare in rasterTypes
        }
    }
}

@Serializable
private data class AttachmentFolderEnvelope(val folder: AttachmentFolder? = null)

/**
 * The folder bundle a link to [id] opens (`GET /attachments/:id/folder`), or null when the id is
 * one file. Owner-only: another account's id (or an unknown one) is a 404, which the caller treats
 * as "not a folder" — the link stays a chip, as on web.
 */
suspend fun OrbitApi.attachmentFolder(handle: SessionHandle, id: String): AttachmentFolder? =
    Wire.decode(request(handle, ApiRequest(listOf("attachments", id, "folder"))).body,
        AttachmentFolderEnvelope.serializer()).folder
