package io.orbitd.android.attachments

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.drawable.ColorDrawable
import android.text.format.Formatter
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.MultiContentMeasurePolicy
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import io.orbitd.android.R
import io.orbitd.android.cards.ExpiredAttachmentFace
import io.orbitd.android.core.cards.EvidenceFiles
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.net.AttachmentHeaders
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.reader.FileKind
import io.orbitd.android.reader.FileKindIcon
import io.orbitd.android.text.ExpiredRead
import io.orbitd.android.text.FetchedResource
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider
import io.orbitd.android.ui.OrbitMenuItem
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

/** Only these private handoff files are exposed, through expiring Android URI grants. */
class AttachmentProvider : FileProvider()

fun clearAttachmentHandoffs(context: Context) {
    val clipboard = context.getSystemService(ClipboardManager::class.java)
    if (clipboard.primaryClip?.let { it.itemCount > 0 && it.getItemAt(0).uri?.authority == "${context.packageName}.attachments" } == true) clipboard.clearPrimaryClip()
    val root = File(context.cacheDir, "handoff")
    root.walkTopDown().filter { it.isFile }.forEach { file ->
        runCatching { context.revokeUriPermission(FileProvider.getUriForFile(context, "${context.packageName}.attachments", file), Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    }
    root.deleteRecursively()
}

/** [action]: `Intent.ACTION_SEND`, `Intent.ACTION_VIEW` or "copy": the bytes reach another app or the clipboard only as one of these
 * private handoff files. */
internal suspend fun handOffFile(context: Context, name: String, mime: String, data: ByteArray, action: String,
    l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)) {
    val file = withContext(Dispatchers.IO) {
        val directory = File(context.cacheDir, "handoff/${UUID.randomUUID()}").apply { check(mkdirs()) }
        File(directory, name.substringAfterLast('/').substringAfterLast('\\').ifBlank { "attachment" }).apply { writeBytes(data) }
    }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.attachments", file)
    val clip = ClipData.newUri(context.contentResolver, name, uri)
    if (action == "copy") {
        context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
    } else {
        val intent = Intent(action).apply {
            if (action == Intent.ACTION_SEND) { type = mime; putExtra(Intent.EXTRA_STREAM, uri) }
            else setDataAndType(uri, mime)
            clipData = clip
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(intent, l10n.t(if (action == Intent.ACTION_SEND) Sessions.attachmentShareFile else Sessions.transcriptFileOpen)))
    }
}

private sealed interface AttachmentLoadState {
    data object Loading : AttachmentLoadState
    data class Text(val preview: TextFilePreview, val data: ByteArray, val name: String, val mime: String) : AttachmentLoadState
    data class Binary(val data: ByteArray, val name: String, val mime: String) : AttachmentLoadState
    data class Expired(val at: String?) : AttachmentLoadState
    data class Failed(val message: String) : AttachmentLoadState
}

/** [open]: where a link inside a previewed Markdown file goes. Images open in the full-screen [ImageViewer]. */
@Composable
fun AttachmentActions(
    name: String,
    mime: String,
    bytes: suspend () -> ByteArray,
    closeLabel: String = LocalOrbitL10n.current.t(Common.done),
    contentKey: String = name,
    open: (String) -> Unit = {},
    fetch: (suspend () -> FetchedResource)? = null,
    close: () -> Unit,
) {
    var detectedImage by remember(contentKey) { mutableStateOf<Triple<String, String, ByteArray>?>(null) }
    if (mime.startsWith("image/") && mime != "image/svg+xml") {
        ImageViewer(listOf(ImageViewerPage(contentKey, name, mime, bytes = bytes)), startIndex = 0, close = close)
        return
    }
    detectedImage?.let { (imgName, imgMime, imgBytes) ->
        ImageViewer(listOf(ImageViewerPage(contentKey, imgName, imgMime) { imgBytes }), startIndex = 0, close = close)
        return
    }
    Dialog(
        onDismissRequest = close,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        val view = LocalView.current
        val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
        DisposableEffect(view, dark) {
            val window = (view.parent as? DialogWindowProvider)?.window
            val controller = window?.let { WindowCompat.getInsetsController(it, view) }
            if (window != null) {
                window.setDimAmount(0f)
                window.setBackgroundDrawable(ColorDrawable(android.graphics.Color.TRANSPARENT))
                WindowCompat.setDecorFitsSystemWindows(window, false)
            }
            if (controller != null) {
                controller.isAppearanceLightStatusBars = !dark
                controller.isAppearanceLightNavigationBars = !dark
            }
            onDispose { }
        }
        key(contentKey) {
            AttachmentContent(
                name = name,
                mime = mime,
                bytes = bytes,
                fetch = fetch,
                closeLabel = closeLabel,
                open = open,
                onImageDetected = { imgName, imgMime, imgBytes ->
                    detectedImage = Triple(imgName, imgMime, imgBytes)
                },
                close = close,
            )
        }
    }
}

@Suppress("ProduceStateDoesNotAssignValue")
@Composable
private fun AttachmentContent(
    name: String,
    mime: String,
    bytes: suspend () -> ByteArray,
    fetch: (suspend () -> FetchedResource)?,
    closeLabel: String,
    open: (String) -> Unit,
    onImageDetected: (name: String, mime: String, data: ByteArray) -> Unit,
    close: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()

    var retry by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var actionError by remember { mutableStateOf<String?>(null) }
    var copied by remember { mutableStateOf(false) }
    var shareMenuOpen by remember { mutableStateOf(false) }

    LaunchedEffect(copied) {
        if (copied) {
            delay(1_800L)
            copied = false
        }
    }

    val loadState by produceState<AttachmentLoadState>(AttachmentLoadState.Loading, retry) {
        val producer = this
        // Dispatch through Main.immediate so snapshot notifications never fire on a worker thread under Compose tests.
        withContext(Dispatchers.Main.immediate) {
            producer.value = AttachmentLoadState.Loading
            producer.value = try {
                val resource = fetch?.invoke() ?: FetchedResource(bytes())
                val resolvedName = AttachmentHeaders.resolveAttachmentName(name, resource.fileName)
                val resolvedMime = resource.mime?.takeIf { it.isNotBlank() } ?: mime
                val isRasterImage = (resolvedMime.startsWith("image/") && resolvedMime != "image/svg+xml") ||
                    TextFilePreview.isRasterImageBytes(resource.bytes)
                if (isRasterImage) {
                    onImageDetected(resolvedName, if (resolvedMime.startsWith("image/")) resolvedMime else "image/png", resource.bytes)
                    return@withContext
                }
                val preview = withContext(Dispatchers.Default) {
                    TextFilePreview.of(resource.bytes, resolvedName, resolvedMime)
                }
                if (preview != null) AttachmentLoadState.Text(preview, resource.bytes, resolvedName, resolvedMime)
                else AttachmentLoadState.Binary(resource.bytes, resolvedName, resolvedMime)
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (failure: Exception) {
                if (EvidenceFiles.isExpiredRead(failure)) {
                    AttachmentLoadState.Expired(EvidenceFiles.expiredAtOf(failure))
                } else {
                    AttachmentLoadState.Failed(l10n.t(Sessions.attachmentOpenFailed))
                }
            }
        }
    }

    val loadedData: ByteArray? = when (val s = loadState) {
        is AttachmentLoadState.Text -> s.data
        is AttachmentLoadState.Binary -> s.data
        else -> null
    }
    val effectiveName: String = when (val s = loadState) {
        is AttachmentLoadState.Text -> s.name
        is AttachmentLoadState.Binary -> s.name
        else -> name
    }
    val effectiveMime: String = when (val s = loadState) {
        is AttachmentLoadState.Text -> s.mime
        is AttachmentLoadState.Binary -> s.mime
        else -> mime
    }
    val textPreview: TextFilePreview? = (loadState as? AttachmentLoadState.Text)?.preview
    val isExpired = loadState is AttachmentLoadState.Expired

    fun runHandoff(action: suspend (ByteArray) -> Unit) {
        if (busy) return
        busy = true
        actionError = null
        scope.launch {
            try {
                val data = loadedData ?: bytes()
                action(data)
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (_: Exception) {
                actionError = l10n.t(Sessions.attachmentActionFailed)
            } finally {
                busy = false
            }
        }
    }

    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(effectiveMime)) { uri ->
        if (uri != null) {
            runHandoff { data ->
                withContext(Dispatchers.IO) {
                    context.contentResolver.openOutputStream(uri)?.use { it.write(data) }
                        ?: error("Unavailable destination")
                }
            }
        }
    }

    Surface(
        Modifier
            .fillMaxSize()
            .testTag("attachment-viewer"),
        color = MaterialTheme.colorScheme.background,
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .imePadding(),
        ) {
            AttachmentTopBar(
                title = effectiveName,
                closeLabel = closeLabel,
                showCopy = textPreview != null,
                copied = copied,
                showShare = !isExpired && loadState !is AttachmentLoadState.Loading && loadState !is AttachmentLoadState.Failed,
                busy = busy,
                shareMenuOpen = shareMenuOpen,
                onShareMenuOpenChange = { shareMenuOpen = it },
                onCopyText = {
                    val text = textPreview?.text ?: return@AttachmentTopBar
                    context.getSystemService(ClipboardManager::class.java)
                        .setPrimaryClip(ClipData.newPlainText(effectiveName, text))
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    copied = true
                },
                onShare = {
                    shareMenuOpen = false
                    runHandoff { handOffFile(context, effectiveName, effectiveMime, it, Intent.ACTION_SEND, l10n) }
                },
                onSave = {
                    shareMenuOpen = false
                    save.launch(effectiveName)
                },
                onOpenInApp = {
                    shareMenuOpen = false
                    runHandoff { handOffFile(context, effectiveName, effectiveMime, it, Intent.ACTION_VIEW, l10n) }
                },
                onCopyFile = {
                    shareMenuOpen = false
                    runHandoff {
                        handOffFile(context, effectiveName, effectiveMime, it, "copy")
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        copied = true
                    }
                },
                onClose = close,
            )

            if (busy) {
                LinearProgressIndicator(Modifier.fillMaxWidth())
            }
            actionError?.let { message ->
                Text(
                    message,
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }

            when (val state = loadState) {
                AttachmentLoadState.Loading -> {
                    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f))
                    Column(
                        Modifier.weight(1f).fillMaxWidth().navigationBarsPadding(),
                        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        CircularProgressIndicator()
                        Text(
                            l10n.t(Sessions.attachmentLoading),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                is AttachmentLoadState.Text -> {
                    MonospaceFileViewerBody(
                        preview = state.preview,
                        open = open,
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                    )
                }
                is AttachmentLoadState.Binary -> {
                    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f))
                    BinaryFileFallback(
                        name = state.name,
                        mime = state.mime,
                        byteCount = state.data.size,
                        busy = busy,
                        onSave = { save.launch(state.name) },
                        onOpen = { runHandoff { handOffFile(context, state.name, state.mime, it, Intent.ACTION_VIEW, l10n) } },
                        onShare = { runHandoff { handOffFile(context, state.name, state.mime, it, Intent.ACTION_SEND, l10n) } },
                        modifier = Modifier.weight(1f).fillMaxWidth().navigationBarsPadding(),
                    )
                }
                is AttachmentLoadState.Expired -> {
                    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f))
                    Box(
                        Modifier.weight(1f).fillMaxWidth().navigationBarsPadding(),
                        contentAlignment = Alignment.Center,
                    ) {
                        val gone = ExpiredRead(state.at)
                        ExpiredAttachmentFace(
                            gone.at,
                            Modifier.size(120.dp, 90.dp).testTag("attachment-expired"),
                        )
                    }
                }
                is AttachmentLoadState.Failed -> {
                    HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f))
                    Column(
                        Modifier
                            .weight(1f)
                            .fillMaxWidth()
                            .navigationBarsPadding()
                            .padding(28.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(
                            state.message,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            textAlign = TextAlign.Center,
                        )
                        OutlinedButton(onClick = { retry++ }) {
                            Text(l10n.t(Common.retry))
                        }
                    }
                }
            }
        }
    }
}

/**
 * Single-row inline navigation bar matching iOS `MonospaceOutputViewer`:
 * leading Copy + Share icon buttons, centered inline title (shrinking cleanly when long without overlapping
 * either side), and trailing `Done` confirmation button.
 */
@Composable
private fun AttachmentTopBar(
    title: String,
    closeLabel: String,
    showCopy: Boolean,
    copied: Boolean,
    showShare: Boolean,
    busy: Boolean,
    shareMenuOpen: Boolean,
    onShareMenuOpenChange: (Boolean) -> Unit,
    onCopyText: () -> Unit,
    onShare: () -> Unit,
    onSave: () -> Unit,
    onOpenInApp: () -> Unit,
    onCopyFile: () -> Unit,
    onClose: () -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val primary = MaterialTheme.colorScheme.primary
    val onSurface = MaterialTheme.colorScheme.onSurface
    Layout(
        contents = listOf<@Composable () -> Unit>(
            {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (showCopy) {
                        IconButton(
                            onClick = onCopyText,
                            modifier = Modifier.size(40.dp).testTag("attachment-copy"),
                        ) {
                            Icon(
                                painterResource(if (copied) R.drawable.ic_check else R.drawable.ic_copy),
                                contentDescription = l10n.t(if (copied) Sessions.transcriptCopied else Sessions.transcriptCopyAll),
                                modifier = Modifier.size(18.dp),
                                tint = if (copied) primary else onSurface,
                            )
                        }
                    }
                    if (showShare) {
                        Box {
                            IconButton(
                                onClick = { onShareMenuOpenChange(true) },
                                enabled = !busy,
                                modifier = Modifier.size(40.dp).testTag("attachment-share"),
                            ) {
                                Icon(
                                    painterResource(R.drawable.ic_share),
                                    contentDescription = l10n.t(Sessions.listShareEllipsis),
                                    modifier = Modifier.size(18.dp),
                                    tint = if (busy) onSurface.copy(alpha = 0.38f) else onSurface,
                                )
                            }
                            OrbitDropdownMenu(
                                expanded = shareMenuOpen,
                                onDismissRequest = { onShareMenuOpenChange(false) },
                            ) {
                                OrbitMenuItem(
                                    label = l10n.t(Sessions.listShare),
                                    icon = R.drawable.ic_share,
                                    enabled = !busy,
                                    onClick = onShare,
                                )
                                OrbitMenuItem(
                                    label = l10n.t(Sessions.attachmentSaveToFiles),
                                    icon = R.drawable.ic_download,
                                    enabled = !busy,
                                    onClick = onSave,
                                )
                                OrbitMenuItem(
                                    label = l10n.t(Sessions.attachmentOpenElsewhere),
                                    icon = R.drawable.ic_arrow_up_right,
                                    enabled = !busy,
                                    onClick = onOpenInApp,
                                )
                                OrbitMenuDivider()
                                OrbitMenuItem(
                                    label = l10n.t(Sessions.attachmentCopyFile),
                                    icon = R.drawable.ic_doc,
                                    enabled = !busy,
                                    onClick = onCopyFile,
                                )
                            }
                        }
                    }
                }
            },
            {
                Text(
                    title,
                    modifier = Modifier.testTag("attachment-title"),
                    style = MaterialTheme.typography.titleMedium,
                    color = onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.MiddleEllipsis,
                )
            },
            {
                TextButton(
                    onClick = onClose,
                    modifier = Modifier.testTag("attachment-done"),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                ) {
                    Text(
                        closeLabel,
                        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                        color = primary,
                        maxLines = 1,
                    )
                }
            },
        ),
        modifier = Modifier
            .fillMaxWidth()
            .height(52.dp)
            .padding(horizontal = 6.dp),
        measurePolicy = MultiContentMeasurePolicy { (leadingMeasurables, titleMeasurables, trailingMeasurables), constraints ->
            val loose = constraints.copy(minWidth = 0, minHeight = 0)
            val gap = 8.dp.roundToPx()
            val leading = leadingMeasurables.firstOrNull()?.measure(loose)
            val trailing = trailingMeasurables.firstOrNull()?.measure(loose)
            val leadingW = leading?.width ?: 0
            val trailingW = trailing?.width ?: 0
            val availableTitleW = (constraints.maxWidth - leadingW - trailingW - gap * 2).coerceAtLeast(0)
            val titlePlaceable = titleMeasurables.firstOrNull()?.measure(
                loose.copy(maxWidth = availableTitleW),
            )
            val height = constraints.maxHeight
            layout(constraints.maxWidth, height) {
                leading?.placeRelative(0, (height - leading.height) / 2)
                trailing?.placeRelative(constraints.maxWidth - trailingW, (height - trailing.height) / 2)
                if (titlePlaceable != null) {
                    val centeredX = (constraints.maxWidth - titlePlaceable.width) / 2
                    val minX = leadingW + gap
                    val maxX = (constraints.maxWidth - trailingW - gap - titlePlaceable.width).coerceAtLeast(minX)
                    val titleX = centeredX.coerceIn(minX, maxX)
                    titlePlaceable.placeRelative(titleX, (height - titlePlaceable.height) / 2)
                }
            }
        },
    )
}

/** Centered fallback for non-text binary attachments (matching iOS `WorktreeFilePreview` empty state). */
@Composable
private fun BinaryFileFallback(
    name: String,
    mime: String,
    byteCount: Int,
    busy: Boolean,
    onSave: () -> Unit,
    onOpen: () -> Unit,
    onShare: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val l10n = LocalOrbitL10n.current
    val context = LocalContext.current
    val kind = remember(name, mime) { FileKind.of(name, mime) }
    val sizeText = remember(byteCount) { Formatter.formatShortFileSize(context, byteCount.toLong()) }
    Column(
        modifier.padding(horizontal = 28.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        FileKindIcon(kind)
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                l10n.t(Sessions.attachmentNoPreview),
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
            )
            Text(
                "${kind.kind} · $sizeText",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
        }
        Text(
            "${l10n.t(Sessions.attachmentCannotPreview)}\n${l10n.t(Sessions.attachmentCannotPreviewHint)}",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(4.dp))
        Button(
            onClick = onSave,
            enabled = !busy,
            shape = CircleShape,
            contentPadding = PaddingValues(horizontal = 24.dp, vertical = 10.dp),
        ) {
            Text(l10n.t(Sessions.attachmentSaveToFiles))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedButton(onClick = onOpen, enabled = !busy, shape = CircleShape) {
                Text(l10n.t(Sessions.transcriptOpen))
            }
            OutlinedButton(onClick = onShare, enabled = !busy, shape = CircleShape) {
                Text(l10n.t(Sessions.listShare))
            }
        }
    }
}
