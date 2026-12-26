package io.orbitd.android.text

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.orbitd.android.attachments.ImageViewer
import io.orbitd.android.attachments.ImageViewerPage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.net.AttachmentFolder
import io.orbitd.android.core.net.AttachmentFolderFile
import io.orbitd.android.i18n.LocalOrbitL10n
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * An `orbit-attachment:` link whose name is not a picture (iOS's `MarkdownFileLinkView`): the file
 * row, until the folder route says the id is a bundle — then the folder card where the link is.
 * A single file, a failed read and a guest page all keep the row, as on web.
 */
@Composable
internal fun AttachmentLinkRow(ref: MarkdownFileRef, open: (String) -> Unit) {
    val resources = LocalReaderResources.current
    var folder by remember(ref, resources) { mutableStateOf<AttachmentFolder?>(null) }
    LaunchedEffect(ref.href, resources) {
        folder = resources?.folder(ref.href)
    }
    val bundle = folder
    if (bundle != null) {
        AttachmentFolderCard(bundle, ref.label, open)
    } else if (ref.shouldLoadImage) {
        // A link whose bytes may be a picture keeps the row that lets the decoder decide.
        ImageFileRow(ref, open)
    } else {
        AttachmentFileRow(ref.label.ifEmpty { ref.fileName }) {
            resources?.rememberFileMetadata(ref.href, ref.fileName)
            open(ref.href)
        }
    }
}

/** The chip a file link draws: the document's name, a tap opening it (iOS's file card row). */
@Composable
internal fun AttachmentFileRow(label: String, onClick: () -> Unit) {
    val l10n = LocalOrbitL10n.current
    val accent = MaterialTheme.colorScheme.primary
    Row(Modifier.widthIn(max = 320.dp).clip(RoundedCornerShape(9.dp))
        .background(MaterialTheme.colorScheme.surfaceContainerLow)
        .border(1.dp, accent.copy(alpha = 0.22f), RoundedCornerShape(9.dp))
        .clickable(onClickLabel = l10n.t(Sessions.attachmentPreviewOrOpen)) { onClick() }
        .padding(horizontal = 10.dp, vertical = 7.dp)
        .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("📄", Modifier.clip(RoundedCornerShape(8.dp)).background(accent.copy(alpha = 0.07f)).padding(5.dp), color = accent)
        Column(Modifier.weight(1f)) {
            Text(label, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, style = MaterialTheme.typography.labelLarge)
            Text(l10n.t(Sessions.attachmentPreviewFile), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text("›", color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/**
 * A link to a folder bundle (web's `.md-folder`, iOS's `AttachmentFolderCard`): its pictures in a
 * grid of 4:3 thumbnails cropped from the top, eight before "Show all N pictures", each opening the
 * shared image viewer; its other files — documents and pictures whose bytes have gone — as the
 * ordinary file rows under the grid.
 */
@Composable
internal fun AttachmentFolderCard(folder: AttachmentFolder, linkText: String, open: (String) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val resources = LocalReaderResources.current
    var all by rememberSaveable(folder.id) { mutableStateOf(false) }
    val shown = folder.shownPictures(all)
    Column(Modifier.fillMaxWidth().widthIn(max = 760.dp).clip(RoundedCornerShape(10.dp))
        .background(MaterialTheme.colorScheme.surfaceContainerLow)
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(10.dp))
        .padding(10.dp).testTag("attachment-folder"),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("📁", color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(listOf(linkText, folder.label, folder.name).firstOrNull { !it.isNullOrBlank() } ?: l10n.t(Sessions.folderFolder), Modifier.weight(1f), maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Medium)
            Text(l10n.t(Sessions.trayFiles, mapOf("count" to folder.files.size)), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (shown.isNotEmpty()) FolderGrid(shown, folder, open)
        folder.showAllLine?.takeIf { !all }?.let {
            val line = l10n.t(Sessions.transcriptShowAllPictures, mapOf("count" to "${folder.pictures.size}"))
            Text(line, Modifier.clickable(onClickLabel = line) { all = true }.testTag("folder-show-all"),
                color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall)
        }
        val others = folder.others
        if (others.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                others.forEach { file ->
                    val href = "orbit-attachment:${file.id}"
                    // A picture whose bytes have gone keeps the image row, which says so; a document
                    // gets the light row, which does not fetch until tapped.
                    if (MarkdownFileRef.looksLikeImage(file.path)) ImageFileRow(MarkdownFileRef(href, file.path, file.path), open)
                    else AttachmentFileRow(file.path) {
                        resources?.rememberFileMetadata(href, file.path.substringAfterLast('/'), file.mimeType)
                        open(href)
                    }
                }
            }
        }
    }
}

/** The grid: as many columns across as 160dp cells fit (web's `minmax(160px, 1fr)`). */
@Composable
private fun FolderGrid(shown: List<AttachmentFolderFile>, folder: AttachmentFolder, open: (String) -> Unit) {
    BoxWithConstraints {
        // N columns of 160dp plus the 8dp between each pair must fit: N*168-8 <= maxWidth.
        val columns = maxOf(1, ((maxWidth + 8.dp) / 168.dp).toInt())
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            shown.chunked(columns).forEach { row ->
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    row.forEach { file -> FolderThumb(file, folder, Modifier.weight(1f), open) }
                    repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
}

/** One grid cell: the picture cropped from the top at 4:3, its path under it; a tap pages the folder. */
@Composable
private fun FolderThumb(file: AttachmentFolderFile, folder: AttachmentFolder, modifier: Modifier, open: (String) -> Unit) {
    val resources = LocalReaderResources.current
    val href = "orbit-attachment:${file.id}"
    var viewer by remember(file.id) { mutableStateOf(false) }
    var bitmap by remember(file.id, resources) { mutableStateOf(resources?.cachedBitmap(href)) }
    LaunchedEffect(file.id, resources) {
        if (bitmap != null) return@LaunchedEffect
        withContext(Dispatchers.Main.immediate) {
            bitmap = try {
                resources?.loadBitmap(href)
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { null }
        }
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Box(Modifier.fillMaxWidth().aspectRatio(4f / 3f).clip(RoundedCornerShape(6.dp))
            .background(MaterialTheme.colorScheme.surface)
            .border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f), RoundedCornerShape(6.dp))
            .clickable(enabled = bitmap != null, onClickLabel = LocalOrbitL10n.current.t(Sessions.composerPreviewImage)) { viewer = true }
            .testTag("folder-thumb")) {
            bitmap?.let { Image(it.asImageBitmap(), file.path, Modifier.fillMaxSize(),
                contentScale = ContentScale.Crop, alignment = Alignment.TopCenter) }
        }
        Text(file.path, maxLines = 1, overflow = TextOverflow.MiddleEllipsis,
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    if (viewer && bitmap != null && resources?.available() == true) {
        // The folder's pictures page together, as the session's do (iOS passes the grid's pages).
        val pages = folder.pictures.map { pic ->
            val picHref = "orbit-attachment:${pic.id}"
            ImageViewerPage(
                key = picHref,
                name = pic.path.substringAfterLast('/'),
                mime = pic.mimeType.takeIf { it.startsWith("image/") } ?: "image/*",
                bytes = { resources.bytes(picHref) },
            )
        }
        val startIndex = folder.pictures.indexOfFirst { it.id == file.id }.coerceAtLeast(0)
        ImageViewer(pages = pages, startIndex = startIndex, close = { viewer = false })
    }
}
