package io.orbitd.android.reader

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.orbitd.android.attachments.ConclusionToggle
import io.orbitd.android.attachments.ImageViewer
import io.orbitd.android.attachments.ImageViewerCaption
import io.orbitd.android.attachments.ImageViewerPage
import io.orbitd.android.attachments.decodeAttachmentImage
import io.orbitd.android.core.auth.AuthSession
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Drive
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.landing.LandingEvidenceCheck
import io.orbitd.android.core.landing.LandingEvidenceMark
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.AttachmentHeaders
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.ui.LocalOrbitColors
import java.io.ByteArrayInputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

/** One stored evidence picture and the name it was stored under: [image] is scaled down for the card, [bytes] is the stored file. */
internal class LandingEvidencePicture(val image: ImageBitmap, val name: String, val mime: String, val bytes: ByteArray)

/** Reads an evidence file as a stored picture; null when the stored file is not an image, and an [ApiError] when the server refuses it. */
internal suspend fun readLandingEvidence(auth: AuthSession, handle: SessionHandle, attachmentId: String): LandingEvidencePicture? {
    val response = auth.request(handle, ApiRequest(listOf("attachments", attachmentId), maxResponseBytes = 25L * 1024 * 1024)).requireSuccess()
    val mime = response.header("content-type")?.substringBefore(';')?.trim()?.lowercase()
    if (mime?.startsWith("image/") != true) return null
    val bitmap = withContext(Dispatchers.Default) { decodeAttachmentImage({ ByteArrayInputStream(response.body) }, maxDimension = 1024) }
    val name = AttachmentHeaders.contentDispositionFileName(response.header("content-disposition")).orEmpty()
    return LandingEvidencePicture(bitmap.asImageBitmap(), name, mime, response.body)
}

/**
 * What a card knows of its evidence files. A file that is not a picture, or that was never stored (404), is [dropped]: neither drawn
 * nor counted. Any other failure keeps its place until a retry reads it. The rows and the viewer read through here, so each file is
 * downloaded once and a retry in either shows in both.
 */
private class LandingEvidencePictures(private val load: suspend (String) -> LandingEvidencePicture?) {
    val loaded = mutableStateMapOf<String, LandingEvidencePicture>()
    var failed by mutableStateOf(emptySet<String>())
        private set
    var dropped by mutableStateOf(emptySet<String>())
        private set
    private val turns = mutableMapOf<String, Mutex>()

    /** The picture, or null once it is dropped; throws what failed. */
    suspend fun open(fileId: String): LandingEvidencePicture? = turns.getOrPut(fileId) { Mutex() }.withLock {
        loaded[fileId]?.let { return it }
        if (fileId in dropped) return null
        val hadFailed = fileId in failed
        failed = failed - fileId
        try {
            load(fileId).also { if (it == null) dropped = dropped + fileId else loaded[fileId] = it }
        } catch (cancel: CancellationException) {
            if (hadFailed) failed = failed + fileId
            throw cancel
        } catch (failure: Exception) {
            if ((failure as? ApiError)?.status == 404) { dropped = dropped + fileId; return null }
            failed = failed + fileId
            throw failure
        }
    }

    suspend fun tryOpen(fileId: String) {
        try { open(fileId) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { }
    }
}

/**
 * The card's screenshots (board docs/mocks/landing-card-screenshots): one full-width row per check, places held while they load, and
 * one viewer over every picture of every row, opened at the one that was tapped.
 */
@Composable
internal fun LandingEvidenceRows(
    checks: List<LandingEvidenceCheck>,
    load: (suspend (String) -> LandingEvidencePicture?)?,
    tag: String,
    modifier: Modifier = Modifier,
) {
    if (load == null || checks.isEmpty()) return
    val pictures = remember(load) { LandingEvidencePictures(load) }
    val fileIds = remember(checks) { checks.flatMap { it.fileIds }.distinct() }
    LaunchedEffect(fileIds, pictures) {
        // Side by side, so a slow picture holds up no other; not all at once, as the client sends the server five requests at a time
        // and the card's own buttons need one.
        val slots = Semaphore(3)
        fileIds.forEach { launch { slots.withPermit { pictures.tryOpen(it) } } }
    }
    val shown = checks.mapNotNull { it.without(pictures.dropped) }
    if (shown.isEmpty()) return
    val scope = rememberCoroutineScope()
    val l10n = LocalOrbitL10n.current
    var viewing by remember { mutableStateOf<String?>(null) }
    fun pageKey(check: LandingEvidenceCheck, fileId: String) = "${check.stepId}/$fileId"

    Column(modifier.fillMaxWidth().testTag(tag), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        shown.forEach { check ->
            key(check.stepId) {
                LandingEvidenceRow(check, pictures, "$tag:${check.stepId}",
                    onOpen = { viewing = pageKey(check, it) }, onRetry = { scope.launch { pictures.tryOpen(it) } })
            }
        }
    }
    viewing?.let { opened ->
        val pages = shown.flatMap { check ->
            check.fileIds.map { fileId ->
                val picture = pictures.loaded[fileId]
                ImageViewerPage(
                    key = pageKey(check, fileId),
                    name = picture?.name.orEmpty().ifEmpty { l10n.t(Projects.landingCardScreenshot) },
                    mime = picture?.mime ?: "image/*",
                    description = check.pictureLabel(fileId, l10n),
                    caption = ImageViewerCaption(check.viewerName(fileId), check.conclusion, check.name) { EvidenceMark(check.mark) },
                ) { pictures.open(fileId)?.bytes ?: error("Not a stored picture") }
            }
        }
        ImageViewer(pages, startIndex = pages.indexOfFirst { it.key == opened }.coerceAtLeast(0)) { viewing = null }
    }
}

@Composable
private fun LandingEvidenceRow(
    check: LandingEvidenceCheck,
    pictures: LandingEvidencePictures,
    tag: String,
    onOpen: (String) -> Unit,
    onRetry: (String) -> Unit,
) {
    val l10n = LocalOrbitL10n.current
    val failed = check.mark == LandingEvidenceMark.FAILED
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val tint = if (failed) MaterialTheme.colorScheme.error else muted
    val shape = RoundedCornerShape(10.dp)
    val total = check.total(l10n)
    Column(
        Modifier
            .fillMaxWidth()
            .background(tint.copy(alpha = if (failed) 0.06f else 0.04f), shape)
            .border(1.dp, tint.copy(alpha = if (failed) 0.28f else 0.24f), shape)
            .padding(ROW_PADDING)
            .testTag(tag),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // Read as one: "Failed, Settings page matches the board, 3 screenshots".
        val heading = listOfNotNull(markWord(check.mark, l10n), check.name, total).joinToString(", ")
        Row(
            Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = heading; testTag = "$tag:head" },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            EvidenceMark(check.mark)
            Text(
                check.name ?: total,
                Modifier.weight(1f),
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (check.name != null) Text(total, style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 1)
        }
        Row(
            Modifier.fillMaxWidth().placesHeight(alone = check.fileIds.size == 1).testTag("$tag:pictures"),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            check.placed.forEachIndexed { index, fileId ->
                EvidencePlace(
                    picture = pictures.loaded[fileId],
                    failed = fileId in pictures.failed,
                    alone = check.fileIds.size == 1,
                    more = if (index == check.placed.lastIndex) check.hidden else 0,
                    label = check.pictureLabel(fileId, l10n),
                    onOpen = { onOpen(fileId) },
                    onRetry = { onRetry(fileId) },
                    tag = "$tag:picture:$index",
                    modifier = Modifier.weight(1f).fillMaxHeight(),
                )
            }
        }
        check.conclusion?.takeIf { check.conclusionInRow }?.let { conclusion ->
            var open by rememberSaveable(tag) { mutableStateOf(false) }
            var cut by remember(conclusion) { mutableStateOf(false) }
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    conclusion,
                    Modifier.testTag("$tag:conclusion"),
                    style = MaterialTheme.typography.bodySmall,
                    color = muted,
                    maxLines = if (open) Int.MAX_VALUE else 2,
                    overflow = TextOverflow.Ellipsis,
                    onTextLayout = { if (!open) cut = it.hasVisualOverflow },
                )
                if (open || cut) {
                    ConclusionToggle(open, check.name, MaterialTheme.colorScheme.primary, Modifier.testTag("$tag:toggle")) { open = !open }
                }
            }
        }
    }
}

/** One picture's place, the same size loaded, loading or failed. The whole of a failed one is its Retry. */
@Composable
private fun EvidencePlace(
    picture: LandingEvidencePicture?,
    failed: Boolean,
    alone: Boolean,
    more: Int,
    label: String,
    onOpen: () -> Unit,
    onRetry: () -> Unit,
    tag: String,
    modifier: Modifier,
) {
    val l10n = LocalOrbitL10n.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val shape = RoundedCornerShape(6.dp)
    val veil = Color.Black.copy(alpha = 0.5f)
    Box(
        modifier
            .clip(shape)
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .border(1.dp, muted.copy(alpha = 0.24f), shape)
            .clickable(role = Role.Button, onClick = if (failed) onRetry else onOpen)
            .semantics {
                contentDescription = if (failed) l10n.t(Sessions.transcriptRetryOpening, mapOf("name" to label)) else label
                if (picture == null && !failed) stateDescription = l10n.t(Sessions.transcriptLoadingImage)
            }
            .testTag(tag),
        contentAlignment = Alignment.Center,
    ) {
        when {
            picture != null -> {
                // Filling a full-width place would leave only the status bar of a tall capture: alone, it is shown whole.
                val whole = alone && picture.image.height > picture.image.width
                Image(
                    picture.image,
                    contentDescription = null,
                    modifier = Modifier.fillMaxSize(),
                    alignment = if (whole) Alignment.Center else Alignment.TopCenter,
                    contentScale = if (whole) ContentScale.Fit else ContentScale.Crop,
                )
            }
            failed -> Column(
                Modifier.padding(6.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(l10n.t(Drive.viewerPictureFailed), Modifier.weight(1f, fill = false), style = MaterialTheme.typography.labelSmall,
                    color = muted, textAlign = TextAlign.Center, overflow = TextOverflow.Ellipsis)
                Text(l10n.t(Common.retry), style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.primary, maxLines = 1)
            }
            more == 0 -> CircularProgressIndicator(Modifier.size(18.dp), color = muted, strokeWidth = 2.dp)
        }
        if (more > 0 && failed) {
            Text(
                "+$more",
                Modifier.align(Alignment.TopEnd).padding(6.dp).background(veil, CircleShape).padding(horizontal = 7.dp),
                style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp, fontWeight = FontWeight.SemiBold),
                color = Color.White,
            )
        } else if (more > 0) {
            Box(Modifier.fillMaxSize().background(veil), contentAlignment = Alignment.Center) {
                Text("+$more", style = MaterialTheme.typography.titleMedium.copy(fontSize = 18.sp), color = Color.White)
            }
        }
    }
}

/** The check list's own mark for the check. */
@Composable
private fun EvidenceMark(mark: LandingEvidenceMark) {
    val color = when (mark) {
        LandingEvidenceMark.FAILED -> MaterialTheme.colorScheme.error
        LandingEvidenceMark.NEEDS_DECISION -> LocalOrbitColors.current.needsYou
        LandingEvidenceMark.PASSED -> LocalOrbitColors.current.success
        LandingEvidenceMark.RUNNING -> MaterialTheme.colorScheme.primary
        LandingEvidenceMark.PREEXISTING, LandingEvidenceMark.PENDING -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    val word = markWord(mark, LocalOrbitL10n.current)
    Text(
        mark.glyph,
        Modifier.widthIn(min = 14.dp).semantics { contentDescription = word },
        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
        color = color,
        textAlign = TextAlign.Center,
    )
}

private fun markWord(mark: LandingEvidenceMark, l10n: OrbitL10n) = l10n.t(when (mark) {
    LandingEvidenceMark.FAILED -> Projects.landingCardStepFailed
    LandingEvidenceMark.NEEDS_DECISION -> Projects.landingReviewNeedsADecision
    LandingEvidenceMark.PASSED -> Projects.landingCardStepPassed
    LandingEvidenceMark.RUNNING -> Common.running
    LandingEvidenceMark.PREEXISTING -> Projects.landingReviewAlreadyFailingOnMain
    LandingEvidenceMark.PENDING -> Projects.landingCardStepPending
})

private val ROW_PADDING = 10.dp

/** The places' height: by the row's width and whether there is one, never by the pictures, so nothing moves as they load. */
private fun Modifier.placesHeight(alone: Boolean) = layout { measurable, constraints ->
    val wide = constraints.maxWidth + (ROW_PADDING * 2).roundToPx() >= 480.dp.roundToPx()
    val height = (if (alone) { if (wide) 220.dp else 160.dp } else if (wide) 148.dp else 112.dp).roundToPx()
    val placeable = measurable.measure(constraints.copy(minHeight = height, maxHeight = height))
    layout(placeable.width, height) { placeable.place(0, 0) }
}
