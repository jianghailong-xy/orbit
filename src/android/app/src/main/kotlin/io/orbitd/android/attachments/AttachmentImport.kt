package io.orbitd.android.attachments

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.provider.OpenableColumns
import io.orbitd.android.composer.ComposerModel
import io.orbitd.android.composer.StagedAttachment
import io.orbitd.android.core.guests.GuestConversation
import io.orbitd.android.core.guests.GuestImages
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.i18n.OrbitL10nStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.util.UUID

object AttachmentLimits {
    const val MAX_FILE = 25 * 1024 * 1024
    const val MAX_IMAGE = 5 * 1024 * 1024
    val inlineTypes = setOf("image/png", "image/jpeg", "image/webp", "image/gif")
    fun rejection(source: String, mime: String, size: Int, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? = when {
        size == 0 -> l10n.t(Sessions.attachmentImportEmpty)
        source == "file" && mime in inlineTypes && size > MAX_IMAGE -> l10n.t(Sessions.composerAttachImageTooLarge)
        size > MAX_FILE -> l10n.t(Sessions.composerAttachFileTooLarge)
        else -> null
    }
}

/** [decodeAttachmentImage]'s own refusal, said in the reader's language. */
private fun readImage(l10n: OrbitL10n, decode: () -> Bitmap): Bitmap = try { decode() } catch (failure: RuntimeException) {
    if (failure.message == OrbitL10n(UiLanguage.EN).t(Sessions.attachmentImportUnreadable)) error(l10n.t(Sessions.attachmentImportUnreadable))
    throw failure
}

/** Grants left by an interrupted import must not survive signing out of its account. */
fun clearAttachmentImports(context: Context) {
    context.contentResolver.persistedUriPermissions.filter { it.isReadPermission }.forEach {
        runCatching { context.contentResolver.releasePersistableUriPermission(it.uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    }
}

/** SAF/Photo Picker grants last until a private durable copy exists, including process recreation. */
fun importAttachment(context: Context, model: ComposerModel, uri: Uri, source: String, existing: StagedAttachment? = null) {
    val resolver = context.contentResolver
    var persisted = false
    try { resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION); persisted = true }
    catch (_: SecurityException) { /* Clipboard and some providers grant only temporary read access. */ }
    val id = existing?.id ?: UUID.randomUUID().toString()
    val placeholder = existing ?: StagedAttachment(id, if (source == "photo") "photo.png" else if (source == "paste") "pasted.png" else "File",
        if (source == "photo" || source == "paste") "image/png" else "application/octet-stream", uri = uri.toString(), source = source)
    val l10n = model.l10n
    model.importAttachment(placeholder, read = {
        withContext(Dispatchers.IO) {
            var name = placeholder.name
            if (source == "file") resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) name = it.getString(0) ?: name
            }
            val mime = if (source == "file") resolver.getType(uri) ?: "application/octet-stream" else "image/png"
            val output = object : ByteArrayOutputStream() {
                override fun write(b: ByteArray, off: Int, len: Int) {
                    require(count.toLong() + len <= AttachmentLimits.MAX_FILE) { l10n.t(Sessions.composerAttachFileTooLarge) }; super.write(b, off, len)
                }
                override fun write(b: Int) { require(count < AttachmentLimits.MAX_FILE) { l10n.t(Sessions.composerAttachFileTooLarge) }; super.write(b) }
            }
            fun open() = resolver.openInputStream(uri) ?: error(l10n.t(Sessions.attachmentImportPermission))
            if (source == "file") open().use { it.copyTo(output) }
            else {
                val bitmap = readImage(l10n) { decodeAttachmentImage(::open) }
                try { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)) { l10n.t(Sessions.attachmentImportConvert) } }
                finally { bitmap.recycle() }
            }
            val bytes = output.toByteArray()
            AttachmentLimits.rejection(source, mime, bytes.size, l10n)?.let { error(it) }
            placeholder.copy(name = name, mime = mime, size = bytes.size) to bytes
        }
    }, release = {
        if (persisted) runCatching { resolver.releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    })
}

/** An image for a guest's message (the guest door takes PNG, JPEG, WebP or GIF up to 5 MB, [GuestImages]): one of those types goes
 * as its own bytes, anything else the picker hands over (HEIC, say) is converted to PNG as the owner's composer converts photos. A
 * file that cannot be read says why under the box. */
fun importGuestImage(context: Context, scope: CoroutineScope, model: GuestConversation, uri: Uri, source: String) =
    importImage(context, scope, uri, source, model::attach, model::refuse)

/** [importGuestImage]'s reading, for any message that takes those images: the Orbit Assistant's composer too. */
fun importImage(context: Context, scope: CoroutineScope, uri: Uri, source: String,
    attach: (name: String, mime: String, bytes: ByteArray) -> Unit, refuse: (String) -> Unit) {
    val resolver = context.contentResolver
    val l10n = OrbitL10nStore.of(context).l10n
    scope.launch {
        try {
            val (name, mime, bytes) = withContext(Dispatchers.IO) {
                fun open() = resolver.openInputStream(uri) ?: error(l10n.t(Sessions.attachmentImportPermission))
                val type = resolver.getType(uri).orEmpty()
                if (type in GuestImages.TYPES) {
                    var name = if (source == "paste") "pasted" else "image"
                    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                        if (it.moveToFirst()) name = it.getString(0) ?: name
                    }
                    // Read no further than past the limit: that is enough to know it is over.
                    val output = ByteArrayOutputStream()
                    open().use { input ->
                        val buffer = ByteArray(64 * 1024)
                        while (output.size() <= GuestImages.MAX_BYTES) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            output.write(buffer, 0, read)
                        }
                    }
                    Triple(name, type, output.toByteArray())
                } else {
                    val output = ByteArrayOutputStream()
                    val bitmap = readImage(l10n) { decodeAttachmentImage(::open) }
                    try { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)) { l10n.t(Sessions.attachmentImportConvert) } }
                    finally { bitmap.recycle() }
                    Triple(if (source == "paste") "pasted.png" else "photo.png", "image/png", output.toByteArray())
                }
            }
            attach(name, mime, bytes)
        } catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { refuse(failure.message ?: l10n.t(Sessions.attachmentImportUnreadable)) }
    }
}
